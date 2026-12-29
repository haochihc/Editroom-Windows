'use strict';
/**
 * 本地语音识别（自动字幕 / 对白搜索的数据来源）
 * 使用 whisper.cpp Windows 预编译版 + ggml 多语言模型，全部在本机离线完成。
 * 注意：whisper.cpp 在 Windows 下用窄字符路径，中文路径会加载失败，
 * 所以运行时、模型、临时 wav 统一复制到纯英文目录（C:\Users\Public\Editroom\asr）。
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const RUNTIME_VERSION = 'whisper.cpp-v1.7.6+ggml-base';

function publicRoot() {
  const base = process.env.PUBLIC && /^[A-Za-z]:\\/.test(process.env.PUBLIC) && !/[^\x00-\x7F]/.test(process.env.PUBLIC)
    ? process.env.PUBLIC : 'C:\\Users\\Public';
  return path.join(base, 'Editroom', 'asr');
}

/** 实际可执行文件所在目录：打包/扁平布局在根目录，开发布局在 bin/Release */
function binDirOf(sourceDir) {
  if (fs.existsSync(path.join(sourceDir, 'whisper-cli.exe'))) return sourceDir;
  const rel = path.join(sourceDir, 'bin', 'Release');
  if (fs.existsSync(path.join(rel, 'whisper-cli.exe'))) return rel;
  return sourceDir;
}

function listRuntimeFiles(sourceDir) {
  const out = [];
  const binDir = binDirOf(sourceDir);
  try {
    for (const name of fs.readdirSync(binDir)) {
      if (/^whisper-cli\.exe$/i.test(name) || /\.dll$/i.test(name)) out.push(name);
    }
  } catch (_) {}
  return out.map(name => ({ name, src: path.join(binDir, name) }));
}

/** 确保运行时和模型已复制到英文目录；返回 { cli, model } */
function ensureRuntime(sourceDir, runtimeDir) {
  const rt = runtimeDir || publicRoot();
  fs.mkdirSync(rt, { recursive: true });
  const marker = path.join(rt, '.ready.json');
  const modelSource = path.join(sourceDir, 'models', 'ggml-base.bin');
  if (!fs.existsSync(modelSource)) {
    throw new Error('缺少语音识别模型（' + modelSource + '）');
  }
  let ready = null;
  try { ready = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch (_) {}
  const needCopy = !ready || ready.version !== RUNTIME_VERSION || !fs.existsSync(path.join(rt, 'whisper-cli.exe')) || !fs.existsSync(path.join(rt, 'ggml-base.bin'));
  if (needCopy) {
    for (const f of listRuntimeFiles(sourceDir)) {
      const dst = path.join(rt, f.name);
      try {
        if (!fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(f.src).size) fs.copyFileSync(f.src, dst);
      } catch (_) {}
      // 确保没有被只读属性卡住
      try { fs.chmodSync(dst, 0o666); } catch (_) {}
    }
    const modelDst = path.join(rt, 'ggml-base.bin');
    let same = false;
    try { same = fs.existsSync(modelDst) && fs.statSync(modelDst).size === fs.statSync(modelSource).size; } catch (_) {}
    if (!same) fs.copyFileSync(modelSource, modelDst);
    fs.writeFileSync(marker, JSON.stringify({ version: RUNTIME_VERSION, at: Date.now() }), 'utf8');
  }
  return { cli: path.join(rt, 'whisper-cli.exe'), model: path.join(rt, 'ggml-base.bin'), dir: rt };
}

function run(cmd, args, opts) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true, cwd: opts && opts.cwd });
    let stdout = '', stderr = '';
    if (opts && opts.onSpawn) opts.onSpawn(p);
    p.stdout.on('data', (d) => { stdout += d.toString(); });
    p.stderr.on('data', (d) => {
      const s = d.toString();
      stderr += s;
      if (opts && opts.onStderr) opts.onStderr(s);
    });
    p.on('error', (err) => resolve({ code: -1, stdout, stderr: stderr + '\n' + err.message }));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * 识别单个媒体文件。
 * @param {object} o { ffmpegPath, sourceDir, mediaPath, language, onProgress, onSpawn }
 * @returns {Promise<{ok, language?, segments?, duration?, error?, logTail?}>}
 */
async function transcribe(o) {
  const progress = o.onProgress || (() => {});
  let rt;
  try {
    progress({ stage: 'prepare', percent: 0 });
    rt = ensureRuntime(o.sourceDir);
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
  const workDir = path.join(rt.dir, `work-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  fs.mkdirSync(workDir, { recursive: true });
  const wav = path.join(workDir, 'audio.wav');
  const outBase = path.join(workDir, 'out');
  const outJson = outBase + '.json';
  try {
    progress({ stage: 'extract', percent: 0 });
    const ex = await run(o.ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error', '-i', o.mediaPath,
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav,
    ], { onSpawn: o.onSpawn });
    if (ex.code !== 0 || !fs.existsSync(wav)) {
      return { ok: false, error: '提取音频失败：' + (ex.stderr || '').trim().slice(-260) };
    }
    const lang = o.language || 'auto';
    const args = ['-m', rt.model, '-f', wav, '-l', lang, '-oj', '-of', outBase, '-pp'];
    if (lang === 'zh') args.push('--prompt', '以下是普通话的句子，请使用简体中文。');
    progress({ stage: 'transcribe', percent: 3 });
    const wr = await run(rt.cli, args, {
      cwd: rt.dir,
      onSpawn: o.onSpawn,
      onStderr: (s) => {
        const m = /progress\s*=\s*(\d+)\s*%/g;
        let hit = null, last = null;
        while ((hit = m.exec(s))) last = hit;
        if (last) {
          const p = Math.max(3, Math.min(99, Number(last[1])));
          progress({ stage: 'transcribe', percent: p });
        }
      },
    });
    if (wr.code !== 0 || !fs.existsSync(outJson)) {
      return { ok: false, error: '语音识别失败：' + (wr.stderr || wr.stdout || '').trim().slice(-400) };
    }
    let data;
    try { data = JSON.parse(fs.readFileSync(outJson, 'utf8')); } catch (e) { return { ok: false, error: '解析识别结果失败：' + e.message }; }
    const segments = [];
    for (const it of (data.transcription || [])) {
      const off = it.offsets || {};
      const start = Number(off.from) / 1000;
      const end = Number(off.to) / 1000;
      const text = String(it.text || '').trim();
      if (!text || !(end > start)) continue;
      segments.push({ start: Math.max(0, Number(start.toFixed(3))), end: Number(end.toFixed(3)), text });
    }
    // 合并 whisper 有时产生的空段/重复片段
    const merged = [];
    for (const s of segments) {
      const prev = merged[merged.length - 1];
      if (prev && prev.text === s.text && Math.abs(prev.start - s.start) < 0.2) { prev.end = Math.max(prev.end, s.end); continue; }
      merged.push(s);
    }
    progress({ stage: 'done', percent: 100 });
    return {
      ok: true,
      language: (data.result && data.result.language) || (lang === 'auto' ? '' : lang),
      segments: merged,
      duration: merged.length ? merged[merged.length - 1].end : 0,
      runtime: rt.dir,
    };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = { ensureRuntime, transcribe, publicRoot, RUNTIME_VERSION };