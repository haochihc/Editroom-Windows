'use strict';
/**
 * 音频分析（AI 剪辑用）：静音检测、节拍检测（卡点）。
 * 全部用内置 FFmpeg 取数据后在本地计算，不联网。
 */
const { spawn } = require('child_process');

function runFFmpeg(ffmpegPath, args, opts) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath, args, { windowsHide: true });
    const chunks = [];
    let stderr = '';
    let killed = false;
    if (opts && opts.onSpawn) opts.onSpawn(p);
    if (opts && opts.onStdout) {
      p.stdout.on('data', (d) => { if (!killed && opts.onStdout(d, () => { killed = true; try { p.kill(); } catch (_) {} })) { /* stop */ } });
    }
    p.stderr.on('data', (d) => { stderr += d.toString(); });
    p.on('error', (err) => resolve({ code: -1, stderr: stderr + '\n' + err.message }));
    p.on('close', (code) => resolve({ code, stderr, killed }));
  });
}

/** 静音检测：返回源素材时间里的静音区间 [{start,end}] */
async function detectSilences({ ffmpegPath, filePath, noiseDb = -35, minSilence = 0.35 }) {
  const args = [
    '-hide_banner', '-nostats', '-i', filePath, '-vn',
    '-af', `silencedetect=noise=${Number(noiseDb)}dB:d=${Number(minSilence)}`, '-f', 'null', '-',
  ];
  const r = await runFFmpeg(ffmpegPath, args);
  const silences = [];
  let curStart = null;
  let duration = 0;
  for (const line of r.stderr.split(/\r?\n/)) {
    const mt = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
    if (mt) duration = Math.max(duration, Number(mt[1]) * 3600 + Number(mt[2]) * 60 + Number(mt[3]));
    const ms = /silence_start:\s*([\d.]+)/.exec(line);
    if (ms) { curStart = Number(ms[1]); continue; }
    const me = /silence_end:\s*([\d.]+)/.exec(line);
    if (me && curStart !== null) {
      const end = Number(me[1]);
      if (end > curStart + 0.05) silences.push({ start: Number(curStart.toFixed(3)), end: Number(end.toFixed(3)) });
      curStart = null;
    }
  }
  if (curStart !== null && duration > curStart + 0.05) silences.push({ start: Number(curStart.toFixed(3)), end: Number(duration.toFixed(3)) });
  return { ok: r.code === 0, silences, duration };
}

/**
 * 节拍检测：解码为单声道 PCM 后计算能量起音包络，自相关估 BPM，再按拍点网格拾取峰值。
 * @returns {{ok:boolean, bpm:number, beats:number[], duration:number, error?:string}}
 */
async function detectBeats({ ffmpegPath, filePath, maxSeconds = 180 }) {
  const sr = 22050;
  const maxSamples = Math.floor(sr * maxSeconds);
  const args = ['-v', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', String(sr), '-f', 's16le', 'pipe:1'];
  const pcmChunks = [];
  let total = 0;
  const r = await runFFmpeg(ffmpegPath, args, {
    onStdout: (buf, stop) => {
      pcmChunks.push(buf);
      total += buf.length;
      if (total >= maxSamples * 2) stop();
    },
  });
  if (!pcmChunks.length) return { ok: false, bpm: 0, beats: [], duration: 0, error: '无法解码音频：' + r.stderr.slice(-200) };
  const buf = Buffer.concat(pcmChunks);
  const n = Math.min(Math.floor(buf.length / 2), maxSamples);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(i * 2) / 32768;
  const duration = n / sr;

  const hop = 256; // 11.6ms
  const win = 1024;
  const frames = Math.max(0, Math.floor((n - win) / hop));
  if (frames < 40) return { ok: false, bpm: 0, beats: [], duration, error: '音频太短，无法检测节拍' };
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const off = f * hop;
    for (let i = 0; i < win; i++) { const v = samples[off + i]; sum += v * v; }
    energy[f] = Math.sqrt(sum / win);
  }
  // 起音包络：正向差分 + 局部均值自适应阈值
  const onset = new Float32Array(frames);
  for (let f = 2; f < frames; f++) {
    const d = energy[f] - energy[f - 1];
    onset[f] = d > 0 ? d : 0;
  }
  let mean = 0;
  for (let f = 0; f < frames; f++) mean += onset[f];
  mean /= frames || 1;
  for (let f = 0; f < frames; f++) onset[f] = onset[f] > mean * 0.35 ? onset[f] - mean * 0.35 : 0;

  // 自相关找 70–180 BPM 的周期（秒）
  const frameDur = hop / sr;
  const minLag = Math.max(2, Math.floor((60 / 185) / frameDur));
  const maxLag = Math.min(frames - 2, Math.ceil(60 / 65 / frameDur));
  let bestLag = 0, bestScore = -1;
  const ac = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let f = 0; f + lag < frames; f++) s += onset[f] * onset[f + lag];
    // 偏好接近 90–140 BPM，压制倍频/半频误判
    const bpm = 60 / (lag * frameDur);
    const w = bpm >= 85 && bpm <= 150 ? 1 : 0.72;
    ac[lag] = s * w;
    if (ac[lag] > bestScore) { bestScore = ac[lag]; bestLag = lag; }
  }
  let bpm = bestLag ? 60 / (bestLag * frameDur) : 0;
  if (!bpm || !Number.isFinite(bpm)) return { ok: false, bpm: 0, beats: [], duration, error: '未检测到明显节拍' };
  while (bpm < 70) bpm *= 2;
  while (bpm > 180) bpm /= 2;
  const period = 60 / bpm;
  const lagFrames = period / frameDur;

  // 找相位：让拍点落在起音能量最大处
  let bestPhase = 0, bestPhaseScore = -1;
  const phaseSteps = Math.max(1, Math.round(lagFrames));
  for (let ph = 0; ph < phaseSteps; ph++) {
    let s = 0;
    for (let k = 0; ; k++) {
      const f = Math.round(ph + k * lagFrames);
      if (f >= frames) break;
      // 拍点 ±1 帧内的最大起音
      s += Math.max(onset[f] || 0, onset[f - 1] || 0, onset[f + 1] || 0);
    }
    if (s > bestPhaseScore) { bestPhaseScore = s; bestPhase = ph; }
  }
  // 逐拍微调到附近起音峰值
  const beats = [];
  let prev = -1;
  for (let k = 0; ; k++) {
    const center = bestPhase + k * lagFrames;
    if (center > frames - 1) break;
    let bi = Math.round(center), bv = -1;
    for (let f = Math.max(1, Math.round(center) - 2); f <= Math.min(frames - 1, Math.round(center) + 2); f++) {
      if (onset[f] >= bv) { bv = onset[f]; bi = f; }
    }
    const t = bi * frameDur;
    if (prev < 0 || t - prev > period * 0.45) { beats.push(Number(t.toFixed(3))); prev = t; }
  }
  // 去掉开头过弱的拍点（比如静音前奏）
  const energies = beats.map((t) => {
    const f = Math.min(frames - 1, Math.round(t / frameDur));
    return energy[f] || 0;
  });
  const maxE = energies.reduce((a, b) => Math.max(a, b), 0) || 1;
  const filtered = beats.filter((_, i) => energies[i] > maxE * 0.18);
  return { ok: true, bpm: Number(bpm.toFixed(1)), beats: filtered, duration, energy: energies.map(e => Number((e / maxE).toFixed(3))) };
}

module.exports = { detectSilences, detectBeats };