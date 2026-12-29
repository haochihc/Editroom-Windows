'use strict';
/**
 * FFmpeg 渲染器集成测试：生成测试素材 → 构建项目 → 导出 → 校验画面/时长/音频
 * 运行：node scripts/test-export.js
 */
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const render = require('../src/main/render');

const ROOT = path.join(__dirname, '..');
const FFMPEG = path.join(ROOT, 'bin', 'ffmpeg.exe');
const FFPROBE = path.join(ROOT, 'bin', 'ffprobe.exe');
const FIX = path.join(ROOT, '..', 'fixtures');
const OUT = path.join(ROOT, '..', 'test-output');
fs.mkdirSync(FIX, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

function sh(cmd, args) {
  const r = spawnSync(cmd, args, { windowsHide: true, maxBuffer: 1 << 26 });
  return { code: r.status, stdout: r.stdout ? r.stdout.toString() : '', stderr: r.stderr ? r.stderr.toString() : '' };
}
function run(cmd, args) {
  const r = sh(cmd, args);
  if (r.code !== 0) throw new Error(`${path.basename(cmd)} 失败: ${r.stderr.slice(-800)}`);
  return r;
}

function makeFixtures() {
  const f = (n) => path.join(FIX, n);
  if (!fs.existsSync(f('clipA.mp4'))) {
    run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0xE53935:s=640x360:r=30:d=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4:sample_rate=48000',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-shortest', f('clipA.mp4')]);
  }
  if (!fs.existsSync(f('clipB.mp4'))) {
    run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x43A047:s=640x360:r=30:d=3',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', f('clipB.mp4')]);
  }
  if (!fs.existsSync(f('imgY.png'))) {
    run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0xFFD600:s=320x320:d=1', '-frames:v', '1', f('imgY.png')]);
  }
  if (!fs.existsSync(f('music.wav'))) {
    run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=8:sample_rate=48000', f('music.wav')]);
  }
  return {
    clipA: { path: f('clipA.mp4'), duration: 4, hasAudio: true, hasVideo: true, width: 640, height: 360 },
    clipB: { path: f('clipB.mp4'), duration: 3, hasAudio: false, hasVideo: true, width: 640, height: 360 },
    imgY: { path: f('imgY.png'), duration: 0, hasAudio: false, hasVideo: true, width: 320, height: 320 },
    music: { path: f('music.wav'), duration: 8, hasAudio: true, hasVideo: false, width: 0, height: 0 },
  };
}

function mkMedia(id, m, kind) {
  return { id, path: m.path, name: path.basename(m.path), kind, duration: m.duration, width: m.width, height: m.height, fps: 30, hasAudio: m.hasAudio, hasVideo: m.hasVideo };
}
function defaultClip(o) {
  return Object.assign({
    id: 'c' + Math.random().toString(36).slice(2, 8), mediaId: null, type: 'video', name: '',
    start: 0, duration: 3, inPoint: 0, speed: 1, volume: 1, muted: false, opacity: 1,
    fadeIn: 0, fadeOut: 0, audioFadeIn: 0, audioFadeOut: 0,
    grade: { exposure: 0, contrast: 0, saturation: 0, temp: 0 }, eq: { bass: 0, mid: 0, treble: 0 },
    solidColor: '#000000',
  }, o);
}

function probe(file) {
  const r = run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  return JSON.parse(r.stdout);
}
function pixel(file, t, x, y) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
    '-vf', `crop=1:1:${x}:${y},format=rgb24`, '-f', 'rawvideo', '-'], { windowsHide: true });
  if (!r.stdout || r.stdout.length < 3) throw new Error('pixel sample failed: ' + (r.stderr || '').toString().slice(-300));
  return [r.stdout[0], r.stdout[1], r.stdout[2]];
}
function meanVolume(file, t, dur = 0.4) {
  const r = sh(FFMPEG, ['-hide_banner', '-ss', String(t), '-t', String(dur), '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-']);
  const m = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(r.stderr);
  return m ? Number(m[1]) : NaN;
}
function assert(cond, msg) {
  if (!cond) { console.error('  ✗ FAIL: ' + msg); process.exitCode = 1; } else { console.log('  ✓ ' + msg); }
}
function nearColor(px, r, g, b, tol = 45) {
  return Math.abs(px[0] - r) < tol && Math.abs(px[1] - g) < tol && Math.abs(px[2] - b) < tol;
}

async function main() {
  const fx = makeFixtures();
  const media = {
    A: mkMedia('A', fx.clipA, 'video'),
    B: mkMedia('B', fx.clipB, 'video'),
    Y: mkMedia('Y', fx.imgY, 'image'),
    M: mkMedia('M', fx.music, 'audio'),
  };
  // 场景 1：多轨叠加 + 淡入淡出 + 调色(黑白) + 音频淡入 + 响度关闭
  const project = {
    version: 1, name: 'test', width: 1280, height: 720, fps: 30, media, tracks: [
      { id: 'v2', kind: 'video', name: 'V2', clips: [
        defaultClip({ id: 'img1', mediaId: 'Y', type: 'image', name: 'img', start: 1.0, duration: 1.5, opacity: 0.8, fadeIn: 0.25, fadeOut: 0.25 }),
      ] },
      { id: 'v1', kind: 'video', name: 'V1', clips: [
        defaultClip({ id: 'a1', mediaId: 'A', type: 'video', name: 'red', start: 0, duration: 3, inPoint: 0.5 }),
        defaultClip({ id: 'b1', mediaId: 'B', type: 'video', name: 'green-bw', start: 3, duration: 2, inPoint: 0, fadeIn: 0.5, fadeOut: 0.5, grade: { saturation: -100, contrast: 0, exposure: 0, temp: 0 } }),
      ] },
      { id: 'a1t', kind: 'audio', name: 'A1', clips: [
        defaultClip({ id: 'm1', mediaId: 'M', type: 'audio', name: 'music', start: 0.5, duration: 2.5, inPoint: 1.0, volume: 0.6, audioFadeIn: 0.3, audioFadeOut: 0.3 }),
      ] },
    ],
  };

  const out1 = path.join(OUT, 'test-main.mp4');
  console.log('场景1：多轨/淡入淡出/黑白/音量 →', out1);
  const r1 = await render.runExport({ ffmpegPath: FFMPEG, project, opts: { width: 640, height: 360, fps: 30, crf: 24, preset: 'ultrafast', codec: 'h264', loudness: null }, paths: { outputPath: out1 } });
  if (!r1.ok) { console.error(r1.error, '\n', r1.logTail); process.exit(1); }
  const p1 = probe(out1);
  const vs = p1.streams.find(s => s.codec_type === 'video');
  const as = p1.streams.find(s => s.codec_type === 'audio');
  console.log('  时长', p1.format.duration, '视频', vs.width + 'x' + vs.height, vs.r_frame_rate, '音频', as ? as.codec_name : 'none');
  assert(Math.abs(parseFloat(p1.format.duration) - 5.0) < 0.15, '总时长 ≈ 5.0s');
  assert(vs.width === 640 && vs.height === 360, '输出分辨率 640x360');
  assert(!!as, '包含音频轨');

  const cLeft = pixel(out1, 1.2, 30, 180);           // 红底
  const cCenter = pixel(out1, 1.2, 320, 180);        // 黄色图片(80% 叠加在红上)
  const cCenter2 = pixel(out1, 2.7, 320, 180);       // 图片结束后回到红色
  const cGreen = pixel(out1, 4.0, 320, 180);         // 绿色片段中部
  const cFadeStart = pixel(out1, 3.24, 320, 180);    // 淡入中：偏暗
  const cFadeEnd = pixel(out1, 4.9, 320, 180);       // 淡出尾：接近黑
  console.log('  像素: 左', cLeft, '中(图)', cCenter, '中(红)', cCenter2, '绿', cGreen, '淡入', cFadeStart, '淡出尾', cFadeEnd);
  assert(nearColor(cLeft, 229, 57, 53, 50), 'V1 红底正确（裁剪 inPoint 生效）');
  assert(cCenter[0] > 200 && cCenter[1] > 110 && cCenter[2] < 110, 'V2 黄色图片叠加在红底之上（半透明混合）');
  assert(nearColor(cCenter2, 229, 57, 53, 50), '图片结束后恢复红底');
  const gray = (cGreen[0] + cGreen[1] + cGreen[2]) / 3;
  assert(Math.abs(cGreen[0] - cGreen[1]) < 14 && Math.abs(cGreen[1] - cGreen[2]) < 14 && gray > 70 && gray < 190, 'B 片段黑白调色生效（饱和度 -100）');
  assert(cFadeStart[1] < cGreen[1] - 15, 'B 片段淡入生效（3.24s 画面偏暗）');
  assert(cFadeEnd[0] < 40 && cFadeEnd[1] < 40 && cFadeEnd[2] < 40, 'B 片段淡出生效（4.9s 接近黑）');
  const vEarly = meanVolume(out1, 1.2);
  const vLate = meanVolume(out1, 4.3);
  console.log('  音量: 1.2s =', vEarly, 'dB, 4.3s =', vLate, 'dB');
  assert(vEarly > -35, '1.2s 有音频（A 片段原声 + A1 音乐）');
  assert(vLate < -55, '4.3s 静音（无音频片段的位置）');

  // 场景 2：竖屏 9:16 + 变速 2x + 文字 PNG（用黄色图片模拟） + 响度 -14 LUFS
  const textPng = path.join(OUT, 'text-overlay.png');
  run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black@0.0:s=360x640:r=1,format=rgba',
    '-f', 'lavfi', '-i', 'color=c=0xFF4A1C@0.95:s=240x60:r=1,format=rgba',
    '-filter_complex', '[0:v][1:v]overlay=60:520:format=auto,format=rgba',
    '-frames:v', '1', textPng]);
  const proj2 = {
    version: 1, name: 'test2', width: 640, height: 360, fps: 30, media, tracks: [
      { id: 'v1', kind: 'video', name: 'V1', clips: [
        defaultClip({ id: 'a1', mediaId: 'A', type: 'video', name: 'red2x', start: 0, duration: 1.5, inPoint: 0, speed: 2 }),
        defaultClip({ id: 't1', mediaId: null, type: 'solid', name: 'solid', start: 1.5, duration: 1.0, solidColor: '#1565C0' }),
      ] },
      { id: 'v2', kind: 'video', name: 'V2', clips: [
        defaultClip({ id: 'txt1', mediaId: null, type: 'text', name: 'text', start: 0.2, duration: 2.0 }),
      ] },
      { id: 'a1t', kind: 'audio', name: 'A1', clips: [
        defaultClip({ id: 'm1', mediaId: 'M', type: 'audio', name: 'music', start: 0, duration: 2.5, volume: 1.0 }),
      ] },
    ],
  };
  const out2 = path.join(OUT, 'test-portrait.mp4');
  console.log('场景2：竖屏 360x640 / 2x 变速 / 纯色 / 文字层 / -14 LUFS →', out2);
  const r2 = await render.runExport({ ffmpegPath: FFMPEG, project: proj2, opts: { width: 360, height: 640, fps: 30, crf: 24, preset: 'ultrafast', codec: 'h264', loudness: -14 }, paths: { outputPath: out2, textPngs: { txt1: textPng } } });
  if (!r2.ok) { console.error(r2.error, '\n', r2.logTail); process.exit(1); }
  const p2 = probe(out2);
  const vs2 = p2.streams.find(s => s.codec_type === 'video');
  console.log('  时长', p2.format.duration, '视频', vs2.width + 'x' + vs2.height, vs2.r_frame_rate);
  assert(vs2.width === 360 && vs2.height === 640, '竖屏 360x640 输出');
  assert(Math.abs(parseFloat(p2.format.duration) - 2.5) < 0.15, '2x 变速后总时长 ≈ 2.5s');
  const topBar = pixel(out2, 1.0, 180, 40);        // 横屏视频缩放后在竖屏中应上下黑边
  const midRed = pixel(out2, 0.6, 180, 320);       // 中部红色
  const blueSolid = pixel(out2, 2.0, 180, 320);    // 1.5s 后蓝色纯色
  const badge = pixel(out2, 1.0, 180, 552);        // 文字层 PNG 的橙色块（y 520..580 映射到 640 高）
  console.log('  像素: 顶部黑边', topBar, '中部红', midRed, '蓝色纯色', blueSolid, '文字层橙块', badge);
  assert(topBar[0] < 30 && topBar[1] < 30 && topBar[2] < 30, '竖屏适配：上下黑边');
  assert(nearColor(midRed, 229, 57, 53, 50), '横屏素材等比缩放居中（红）');
  assert(nearColor(blueSolid, 21, 101, 192, 45), '纯色片段 1.5s 起生效（蓝）');
  assert(badge[0] > 180 && badge[1] < 140 && badge[2] < 90, '文字 PNG 图层叠加生效（橙色块）');
  const v2 = meanVolume(out2, 1.0);
  console.log('  -14 LUFS 后 1.0s 平均音量 =', v2, 'dB');
  assert(v2 > -30, '响度标准化后音频存在');

  console.log(process.exitCode ? '\n存在失败项' : '\n全部导出测试通过 ✅');
}
main().catch(e => { console.error(e); process.exit(1); });