'use strict';
/**
 * 媒体探测：ffprobe 元数据 + ffmpeg 缩略图 / 胶片条 / 波形图
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

function run(cmd, args, timeoutMs = 45000) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', done = false;
    let proc;
    try {
      proc = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e) });
      return;
    }
    const timer = setTimeout(() => { try { proc.kill(); } catch (_) {} }, timeoutMs);
    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(e) }); } });
    proc.on('close', (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, stdout, stderr }); } });
  });
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', '.avif', '.heic']);

function parseFps(str) {
  if (!str) return 0;
  const m = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(String(str));
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    if (b > 0 && a > 0) return a / b;
    return 0;
  }
  const n = Number(str);
  return Number.isFinite(n) ? n : 0;
}

async function probeFile(ffprobe, filePath) {
  const r = await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath]);
  if (r.code !== 0) throw new Error((r.stderr || 'ffprobe 失败').trim().split('\n').pop());
  const data = JSON.parse(r.stdout || '{}');
  const streams = data.streams || [];
  const format = data.format || {};
  const ext = path.extname(filePath).toLowerCase();
  const vStream = streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic === 1));
  const aStream = streams.find(s => s.codec_type === 'audio');
  const formatDur = parseFloat(format.duration);
  const vDur = vStream ? parseFloat(vStream.duration) : NaN;
  let duration = Number.isFinite(formatDur) && formatDur > 0 ? formatDur : (Number.isFinite(vDur) && vDur > 0 ? vDur : 0);

  let kind = 'video';
  if (IMAGE_EXT.has(ext) || (vStream && streams.length === 1 && (!duration || duration < 0.08) && !aStream)) {
    kind = 'image';
  } else if (!vStream && aStream) {
    kind = 'audio';
  } else if (!vStream && !aStream) {
    throw new Error('文件里没有可用的视频或音频流');
  }
  if (kind === 'image') duration = 0;

  let width = vStream ? Number(vStream.width) || 0 : 0;
  let height = vStream ? Number(vStream.height) || 0 : 0;
  // 处理手机竖拍的旋转元数据
  if (vStream) {
    let rot = 0;
    if (vStream.side_data_list) {
      for (const sd of vStream.side_data_list) if (sd.rotation !== undefined) rot = Number(sd.rotation) || 0;
    }
    if (!rot && vStream.tags && vStream.tags.rotate) rot = Number(vStream.tags.rotate) || 0;
    if (Math.abs(rot) % 180 === 90) { const tmp = width; width = height; height = tmp; }
  }
  let fps = vStream ? parseFps(vStream.avg_frame_rate) || parseFps(vStream.r_frame_rate) : 0;
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) fps = kind === 'image' ? 30 : 30;

  return {
    kind,
    duration,
    width,
    height,
    fps: Math.round(fps * 1000) / 1000,
    hasVideo: !!vStream && kind !== 'audio',
    hasAudio: !!aStream,
    fileSize: Number(format.size) || 0,
  };
}

async function makeThumb(ffmpeg, filePath, outPath, kind, duration) {
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return true;
  const seek = kind === 'video' && duration > 0.5 ? Math.min(duration * 0.15, 2.0) : 0;
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  if (kind === 'video' && seek > 0) args.push('-ss', String(seek));
  args.push('-i', filePath, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', outPath);
  const r = await run(ffmpeg, args, 30000);
  if (r.code !== 0 && seek > 0) {
    const r2 = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', filePath, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', outPath], 30000);
    return r2.code === 0 && fs.existsSync(outPath);
  }
  return r.code === 0 && fs.existsSync(outPath);
}

async function makeStrip(ffmpeg, filePath, outPath, kind, duration) {
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return true;
  if (kind === 'image') return false;
  if (kind === 'audio') return false;
  const d = Math.max(duration, 0.2);
  const rate = 8 / d;
  const vf = `fps=${rate.toFixed(6)},scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2:color=black,tile=8x1`;
  const r = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', filePath, '-vf', vf, '-frames:v', '1', '-q:v', '5', outPath], 45000);
  return r.code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0;
}

async function makeWaveform(ffmpeg, filePath, outPath, duration) {
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return true;
  const limit = duration > 0 ? Math.min(duration, 300) : 300;
  const r = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-t', String(limit), '-i', filePath,
    '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=600x96:colors=0xf2f2f0', '-frames:v', '1', outPath], 45000);
  return r.code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0;
}

function toUrl(p) {
  if (!p) return null;
  return pathToFileURL(p).href;
}

async function inspectFile({ ffmpeg, ffprobe, cacheDir, filePath }) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) throw new Error('文件不存在');
  fs.mkdirSync(cacheDir, { recursive: true });
  const st = fs.statSync(abs);
  const name = path.basename(abs);
  const key = crypto.createHash('md5').update(`${abs}|${st.size}|${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 16);
  const info = await probeFile(ffprobe, abs);
  const cache = (suffix) => path.join(cacheDir, `${key}_${suffix}`);

  let thumb = null, strip = null, wave = null;
  if (info.kind === 'video' || info.kind === 'image') {
    const t = cache('thumb.jpg');
    if (await makeThumb(ffmpeg, abs, t, info.kind, info.duration)) thumb = t;
  }
  if (info.kind === 'video') {
    const s = cache('strip.jpg');
    if (await makeStrip(ffmpeg, abs, s, info.kind, info.duration)) strip = s;
  }
  if (info.hasAudio) {
    const w = cache('wave.png');
    if (await makeWaveform(ffmpeg, abs, w, info.duration)) wave = w;
  }
  return {
    id: key,
    path: abs,
    name,
    kind: info.kind,
    duration: info.duration,
    width: info.width,
    height: info.height,
    fps: info.fps,
    hasVideo: info.hasVideo,
    hasAudio: info.hasAudio,
    fileSize: info.fileSize,
    thumbnail: toUrl(thumb),
    strip: toUrl(strip || thumb),
    waveform: toUrl(wave),
    thumbPath: thumb,
    stripPath: strip || thumb,
    wavePath: wave,
  };
}

async function inspectFiles({ ffmpeg, ffprobe, cacheDir, files }) {
  const out = [];
  for (const f of files) {
    try {
      out.push(await inspectFile({ ffmpeg, ffprobe, cacheDir, filePath: f }));
    } catch (e) {
      out.push({ path: path.resolve(f), name: path.basename(f), error: e.message || String(e), kind: 'unknown' });
    }
  }
  return out;
}

async function extractFrame({ ffmpeg, cacheDir, filePath, time, width }) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const abs = path.resolve(filePath);
  const key = crypto.createHash('md5').update(`${abs}|${time}|${width}|${Date.now()}`).digest('hex').slice(0, 12);
  const out = path.join(cacheDir, `frame_${key}.jpg`);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, Number(time) || 0)), '-i', abs, '-frames:v', '1'];
  if (width && Number(width) > 0) args.push('-vf', `scale=${Math.round(width)}:-2`);
  args.push('-q:v', '2', out);
  const r = await run(ffmpeg, args, 30000);
  if (r.code !== 0 || !fs.existsSync(out)) throw new Error('提取画面失败：' + r.stderr.trim().split('\n').pop());
  return out;
}

module.exports = { inspectFile, inspectFiles, extractFrame, probeFile };