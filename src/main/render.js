'use strict';
/**
 * Editroom for Windows — FFmpeg 渲染器
 * 把项目 JSON 转成一条 ffmpeg -filter_complex 滤镜图并执行导出。
 * 纯 Node 模块，不依赖 Electron，方便命令行集成测试。
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const Transitions = require('../shared/transitions');

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function num(v, d = 0) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function fmt(n, d = 4) { return String(Number(num(n).toFixed(d))); }
function ffColor(hex) {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || '#000000'));
  if (!m) return '0x000000';
  const r = m[1].slice(0, 2), g = m[1].slice(2, 4), b = m[1].slice(4, 6);
  return `0x${r}${g}${b}`;
}
function even(n) { return Math.max(2, Math.round(n / 2) * 2); }

function atempoChain(speed) {
  const parts = [];
  let s = clamp(speed || 1, 0.1, 16);
  while (s > 2) { parts.push('atempo=2'); s /= 2; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-4) parts.push(`atempo=${fmt(s, 5)}`);
  return parts;
}

function equalizerFilters(eq) {
  const out = [];
  if (!eq) return out;
  const b = clamp(num(eq.bass), -24, 24);
  const m = clamp(num(eq.mid), -24, 24);
  const t = clamp(num(eq.treble), -24, 24);
  if (eq.cutRumble) out.push('highpass=f=90');
  if (Math.abs(b) > 0.05) out.push(`bass=g=${fmt(b, 2)}:f=110:w=0.8`);
  if (Math.abs(m) > 0.05) out.push(`equalizer=f=1200:t=q:w=0.9:g=${fmt(m, 2)}`);
  if (Math.abs(t) > 0.05) out.push(`treble=g=${fmt(t, 2)}:f=8000:w=0.8`);
  return out;
}
function fadeCurveFF(curve) {
  if (curve === 'smooth') return 'qsin';
  if (curve === 'exp') return 'exp';
  return 'tri';
}

/** 某个素材剪在时间线上的「有效时长」（考虑源文件剩余长度与变速） */
function effectiveDuration(clip, media) {
  const dur = Math.max(0, num(clip.duration));
  const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
  if (clip.type === 'video' || clip.type === 'audio') {
    if (media && num(media.duration) > 0) {
      const remainSrc = Math.max(0, num(media.duration) - num(clip.inPoint));
      return Math.max(0, Math.min(dur, remainSrc / speed));
    }
  }
  return dur;
}

function resolveClips(project) {
  const out = [];
  const mediaMap = project.media || {};
  let end = 0;
  (project.tracks || []).forEach((track, ti) => {
    (track.clips || []).forEach((clip, ci) => {
      const media = clip.mediaId ? mediaMap[clip.mediaId] : null;
      const D = effectiveDuration(clip, media);
      if (D <= 0.001) return;
      out.push({ track, clip, media, D, ti, ci, trackIndex: ti, clipIndex: ci });
      end = Math.max(end, num(clip.start) + D);
    });
  });
  return { items: out, duration: end };
}

function computeDuration(project) {
  return resolveClips(project).duration;
}

/**
 * 构建 ffmpeg 参数
 * @param {object} project 项目 JSON
 * @param {object} opts { width, height, fps, crf, preset, codec:'h264'|'h265', loudness: null|number }
 * @param {object} paths { outputPath, textPngs: {clipId: pngPath} }
 */
function buildFFmpegArgs(project, opts, paths) {
  const W = even(opts.width), H = even(opts.height);
  const fps = clamp(num(opts.fps, 30) || 30, 1, 120);
  const { items, duration } = resolveClips(project);
  if (!items.length) throw new Error('时间线是空的，没法导出。');
  const T = Math.max(0.1, duration);
  const textPngs = paths.textPngs || {};
  const args = ['-hide_banner', '-y', '-progress', 'pipe:1', '-nostats'];
  const filters = [];
  const visual = [];   // { label, start, end, order }
  const audioLabels = [];

  // 输入 0：黑底画布；输入 1：静音底
  args.push('-f', 'lavfi', '-t', fmt(T, 3), '-i', `color=c=black:s=${W}x${H}:r=${fps}`);
  args.push('-f', 'lavfi', '-t', fmt(T, 3), '-i', 'anullsrc=r=48000:cl=stereo');
  let inputIndex = 2;
  let vcCount = 0, acCount = 0;

  const soloV = (project.tracks || []).some(t => t.kind === 'video' && t.solo);
  const soloA = (project.tracks || []).some(t => t.kind === 'audio' && t.solo);

  /** 给一个视频片段生成音频滤镜链（含转场带来的交叉淡化 / 黑场淡入淡出） */
  function pushAudioChain(it, idx, tp, tn) {
    const { clip, media, D, track } = it;
    const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
    const start = Math.max(0, num(clip.start));
    const af = ['aresample=48000', 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'];
    if (Math.abs(speed - 1) > 1e-4) af.push(...atempoChain(speed));
    const vol = clamp(num(clip.volume, 1) === undefined ? 1 : num(clip.volume, 1), 0, 4);
    if (Math.abs(vol - 1) > 1e-4) af.push(`volume=${fmt(vol, 4)}`);
    af.push(...equalizerFilters(clip.eq));
    if (clip.voiceIso) af.push('afftdn=nr=12:nf=-25');
    const afin = clamp(num(clip.audioFadeIn), 0, D);
    const afout = clamp(num(clip.audioFadeOut), 0, D);
    const aCurve = fadeCurveFF(clip.fadeCurve);
    if (afin > 0.001) af.push(`afade=t=in:st=0:d=${fmt(afin, 3)}:curve=${aCurve}`);
    if (afout > 0.001) af.push(`afade=t=out:st=${fmt(Math.max(0, D - afout), 3)}:d=${fmt(afout, 3)}:curve=${aCurve}`);
    // ---- 转场音频过渡（对照 Mac 原版 audioCrossfade） ----
    if (tp) {
      if (tp.kind === 'dipToBlack') af.push(`afade=t=in:st=0:d=${fmt(tp.half, 3)}:curve=tri`);
      else if (!tp.fromHead) af.push(`afade=t=in:st=0:d=${fmt(tp.duration, 3)}:curve=tri`);
    }
    if (tn) {
      if (tn.kind === 'dipToBlack') af.push(`afade=t=out:st=${fmt(Math.max(0, D - tn.half), 3)}:d=${fmt(tn.half, 3)}:curve=tri`);
      else if (tn.fromHead) af.push(`afade=t=out:st=${fmt(Math.max(0, D - tn.duration), 3)}:d=${fmt(tn.duration, 3)}:curve=tri`);
    }
    const delayMs = Math.round(start * 1000);
    if (delayMs > 0) af.push(`adelay=${delayMs}|${delayMs}`);
    const label = `ac${acCount++}`;
    filters.push(`[${idx}:a]${af.join(',')}[${label}]`);
    audioLabels.push(label);
  }

  // ============ 视频轨（数组里顶轨在前，反转后底轨先画，保证叠放次序正确） ============
  const vTracks = [];
  project.tracks.forEach((tr, ti) => { if (tr.kind === 'video') vTracks.push({ tr, ti }); });
  vTracks.reverse();

  for (const { tr, ti } of vTracks) {
    const list = items.filter(it => it.ti === ti).sort((a, b) => num(a.clip.start) - num(b.clip.start));
    // 1) 先筛出真正能上画面的片段（轨道隐藏/独奏被排除/素材缺失的直接跳过）
    const units = [];
    for (const it of list) {
      const { clip, media } = it;
      const type = clip.type;
      const isVisual = type === 'video' || type === 'image' || type === 'text' || type === 'solid';
      const wantVideo = isVisual && !tr.hidden && !(soloV && !tr.solo);
      if (!wantVideo) continue;
      if (type === 'video') {
        const srcPath = clip.reversed && media && media.reversedPath && fs.existsSync(media.reversedPath) ? media.reversedPath : (media && media.path);
        if (!media || !srcPath || !fs.existsSync(srcPath)) continue;
        if (clip.reversed && media.reversedPath && fs.existsSync(media.reversedPath)) {
          // 倒放可用（缓存文件在位）
        }
      } else if (type === 'image') {
        if (!media || !media.path || !fs.existsSync(media.path)) continue;
      } else if (type === 'text') {
        const png = textPngs[clip.id];
        if (!png || !fs.existsSync(png)) continue;
      }
      units.push(Object.assign({}, it));
    }
    // 2) 解析相邻片段之间的转场
    for (let k = 0; k < units.length; k++) {
      units[k].transPrev = k > 0 ? Transitions.resolve(units[k - 1].clip, units[k].clip, units[k - 1].media, units[k].media, fps) : null;
      units[k].transNext = null;
      if (units[k].transPrev) units[k - 1].transNext = units[k].transPrev;
    }
    // 3) 按转场把片段串成链（叠化/擦除走 xfade；黑场不需要串链，各自首尾渐黑即可）
    let k = 0;
    while (k < units.length) {
      const chain = [units[k]];
      let last = k;
      while (last + 1 < units.length) {
        const tn = units[last + 1].transPrev;
        if (!tn || !Transitions.xfadeName(tn.kind, tn.dir)) break;
        last++;
        chain.push(units[last]);
      }
      const chainStart = Math.max(0, num(chain[0].clip.start));
      let curLabel = null;
      let chainLen = 0;
      let prevUnit = null;

      for (const u of chain) {
        const { clip, media, D } = u;
        const type = clip.type;
        const track = tr;
        const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
        const tp = u.transPrev;
        const tn = u.transNext;
        const extHead = tp ? num(tp.extB) : 0;
        const extTail = tn ? num(tn.extA) : 0;
        const dipIn = !!(tp && tp.kind === 'dipToBlack');
        const dipOut = !!(tn && tn.kind === 'dipToBlack');
        const extDur = D + extHead + extTail;

        // ---- 输入 ----
        let idx = -1;
        if (type === 'video') {
          let srcPath = media && media.path;
          let inPt = num(clip.inPoint);
          if (clip.reversed && media && media.reversedPath && fs.existsSync(media.reversedPath) && num(media.duration) > 0) {
            srcPath = media.reversedPath;
            inPt = Math.max(0, num(media.duration) - num(clip.inPoint) - D * speed);
          }
          idx = inputIndex++;
          const ss = Math.max(0, inPt - extHead * speed);
          args.push('-ss', fmt(ss, 3), '-t', fmt(extDur * speed, 3), '-i', srcPath);
        } else if (type === 'image') {
          idx = inputIndex++;
          args.push('-loop', '1', '-framerate', String(fps), '-t', fmt(extDur, 3), '-i', media.path);
        } else if (type === 'text') {
          idx = inputIndex++;
          args.push('-loop', '1', '-framerate', String(fps), '-t', fmt(extDur, 3), '-i', textPngs[clip.id]);
        } else if (type === 'solid') {
          idx = inputIndex++;
          args.push('-f', 'lavfi', '-t', fmt(extDur, 3), '-r', String(fps), '-i', `color=c=${ffColor(clip.solidColor)}:s=${W}x${H}`);
        }

        // ---- 音频（视频片段自带的声音；转场处交叉淡化） ----
        const wantAudio = type === 'video' && media && media.hasAudio && !track.muted && !clip.muted && !(soloV && !track.solo);
        if (wantAudio) pushAudioChain(u, idx, tp, tn);

        // ---- 视频链（PTS 从 0 开始，时间平移放在整条链末尾） ----
        const vf = [];
        if (type === 'video' || type === 'image') {
          vf.push('format=rgba');
          vf.push(`fps=${fps}`);
          vf.push(`scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos`);
          vf.push(`pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black@0`);
          vf.push('setsar=1');
          if (Math.abs(speed - 1) > 1e-4) vf.push(`setpts=PTS/${fmt(speed, 5)}`);
          const g = clip.grade || {};
          const ex = clamp(num(g.exposure), -100, 100) / 100;
          const co = clamp(num(g.contrast), -100, 100) / 100;
          const sa = clamp(num(g.saturation), -100, 100) / 100;
          const te = clamp(num(g.temp), -100, 100) / 100;
          if (Math.abs(ex) > 0.001 || Math.abs(co) > 0.001 || Math.abs(sa) > 0.001) {
            vf.push(`eq=contrast=${fmt(Math.max(0, 1 + co), 4)}:brightness=${fmt(ex * 0.22, 4)}:saturation=${fmt(Math.max(0, 1 + sa), 4)}`);
          }
          if (Math.abs(te) > 0.001) {
            vf.push(`colorbalance=rs=${fmt(0.20 * te, 4)}:gs=${fmt(0.02 * te, 4)}:bs=${fmt(-0.20 * te, 4)}:rm=${fmt(0.15 * te, 4)}:gm=${fmt(0, 4)}:bm=${fmt(-0.15 * te, 4)}:rh=${fmt(0.08 * te, 4)}:gh=${fmt(0, 4)}:bh=${fmt(-0.08 * te, 4)}`);
          }
        } else if (type === 'text') {
          vf.push('format=rgba', `scale=${W}:${H}`, 'setsar=1', `fps=${fps}`);
        } else if (type === 'solid') {
          vf.push('format=rgba', 'setsar=1', `fps=${fps}`);
        }
        const op = clamp(num(clip.opacity, 1), 0, 1);
        if (op < 0.999) vf.push(`colorchannelmixer=aa=${fmt(op, 4)}`);
        const fin = clamp(num(clip.fadeIn), 0, D);
        const fout = clamp(num(clip.fadeOut), 0, D);
        // 注意：ffmpeg 的 fade（视频）滤镜没有 curve 参数，画面淡入淡出固定线性；音频 afade 仍按 fadeCurve 走曲线
        if (fin > 0.001) vf.push(`fade=t=in:st=${fmt(extHead, 3)}:d=${fmt(fin, 3)}:alpha=1`);
        if (fout > 0.001) vf.push(`fade=t=out:st=${fmt(extHead + D - fout, 3)}:d=${fmt(fout, 3)}:alpha=1`);
        // 黑场转场：前一片段末尾渐黑、后一片段开头从黑渐显（非 alpha 的 fade，即淡化到黑色；ffmpeg 的 fade 滤镜没有 curve 参数）
        if (dipIn && tp) vf.push(`fade=t=in:st=${fmt(extHead, 3)}:d=${fmt(tp.half, 3)}`);
        if (dipOut && tn) vf.push(`fade=t=out:st=${fmt(extHead + D - tn.half, 3)}:d=${fmt(tn.half, 3)}`);
        const ulabel = `u${vcCount++}`;
        filters.push(`[${idx}:v]${vf.join(',')}[${ulabel}]`);

        if (!curLabel) {
          curLabel = ulabel;
          chainLen = extDur;
        } else {
          // 与上一片段 xfade 串接（tp 必然是叠化或擦除）
          const offset = (num(prevUnit.clip.start) + prevUnit.D - chainStart) - (tp.fromHead ? tp.duration : 0);
          const xname = Transitions.xfadeName(tp.kind, tp.dir);
          const padded = `${curLabel}_p`;
          const nextLabel = `x${vcCount++}`;
          filters.push(`[${curLabel}]tpad=stop_mode=clone:stop_duration=0.1[${padded}]`);
          filters.push(`[${padded}][${ulabel}]xfade=transition=${xname}:duration=${fmt(tp.duration, 4)}:offset=${fmt(offset, 4)}[${nextLabel}]`);
          curLabel = nextLabel;
          chainLen = offset + extDur;
        }
        prevUnit = u;
      }
      const outLabel = `vc${vcCount++}`;
      filters.push(`[${curLabel}]setpts=PTS+${fmt(chainStart, 4)}/TB[${outLabel}]`);
      visual.push({ label: outLabel, start: chainStart, end: chainStart + chainLen });
      k = last + 1;
    }
  }

  // ============ 音频轨 ============
  project.tracks.forEach((track, ti) => {
    if (track.kind !== 'audio') return;
    const list = items.filter(it => it.ti === ti).sort((a, b) => num(a.clip.start) - num(b.clip.start));
    for (const it of list) {
      const { clip, media, D } = it;
      if (clip.type !== 'audio') continue;
      const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
      const start = Math.max(0, num(clip.start));
      const soloMuted = soloA && !track.solo;
      const wantAudio = !track.muted && !clip.muted && !soloMuted;
      if (!wantAudio) continue;
      if (!media || !media.path || !fs.existsSync(media.path)) continue;
      let srcPath = media.path;
      let inPt = num(clip.inPoint);
      if (clip.reversed && media.reversedPath && fs.existsSync(media.reversedPath) && num(media.duration) > 0) {
        srcPath = media.reversedPath;
        inPt = Math.max(0, num(media.duration) - num(clip.inPoint) - D * speed);
      }
      const idx = inputIndex++;
      args.push('-ss', fmt(inPt, 3), '-t', fmt(D * speed, 3), '-i', srcPath);
      const af = ['aresample=48000', 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'];
      if (Math.abs(speed - 1) > 1e-4) af.push(...atempoChain(speed));
      const vol = clamp(num(clip.volume, 1) === undefined ? 1 : num(clip.volume, 1), 0, 4);
      if (Math.abs(vol - 1) > 1e-4) af.push(`volume=${fmt(vol, 4)}`);
      af.push(...equalizerFilters(clip.eq));
      if (clip.voiceIso) af.push('afftdn=nr=12:nf=-25');
      const afin = clamp(num(clip.audioFadeIn), 0, D);
      const afout = clamp(num(clip.audioFadeOut), 0, D);
      const aCurve = fadeCurveFF(clip.fadeCurve);
      if (afin > 0.001) af.push(`afade=t=in:st=0:d=${fmt(afin, 3)}:curve=${aCurve}`);
      if (afout > 0.001) af.push(`afade=t=out:st=${fmt(Math.max(0, D - afout), 3)}:d=${fmt(afout, 3)}:curve=${aCurve}`);
      const delayMs = Math.round(start * 1000);
      if (delayMs > 0) af.push(`adelay=${delayMs}|${delayMs}`);
      const label = `ac${acCount++}`;
      filters.push(`[${idx}:a]${af.join(',')}[${label}]`);
      audioLabels.push(label);
    }
  });

  if (!visual.length && !audioLabels.length) throw new Error('时间线上没有可导出的片段。');

  // ---------- 视频叠加 ----------
  filters.push('[0:v]setsar=1[vbase]');
  let curV = 'vbase';
  visual.forEach((v, i) => {
    const next = `vov${i}`;
    filters.push(`[${curV}][${v.label}]overlay=0:0:enable='between(t,${fmt(v.start, 4)},${fmt(v.end, 4)})':eof_action=pass:format=auto[${next}]`);
    curV = next;
  });
  if (paths.captionsFile) {
    filters.push(`[${curV}]format=yuv420p,ass=filename=${paths.captionsFile}[vout]`);
  } else {
    filters.push(`[${curV}]format=yuv420p[vout]`);
  }

  // ---------- 音频混合 ----------
  filters.push('[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[abase]');
  let audioPre = 'abase';
  if (audioLabels.length) {
    const mixInputs = '[abase]' + audioLabels.map(l => `[${l}]`).join('');
    filters.push(`${mixInputs}amix=inputs=${1 + audioLabels.length}:duration=longest:dropout_transition=0:normalize=0,atrim=0:${fmt(T, 3)},asetpts=PTS-STARTPTS[amixout]`);
    audioPre = 'amixout';
  }
  const loudness = opts.loudness ? Number(opts.loudness) : null;
  const aChain = [];
  if (opts.autoLevel) aChain.push('dynaudnorm=f=250:g=15:p=0.9');
  if (loudness && Number.isFinite(loudness) && loudness < 0) aChain.push(`loudnorm=I=${fmt(loudness, 1)}:TP=-1.5:LRA=11,aresample=48000`);
  if (!aChain.length) aChain.push('anull');
  filters.push(`[${audioPre}]${aChain.join(',')}[aout]`);

  // ---------- 入出点选区：只导出选区范围 ----------
  const hasIn = project.inPoint !== null && project.inPoint !== undefined && Number.isFinite(Number(project.inPoint));
  const hasOut = project.outPoint !== null && project.outPoint !== undefined && Number.isFinite(Number(project.outPoint));
  let rStart = 0, rEnd = T;
  if (opts.exportRange !== false && (hasIn || hasOut)) {
    rStart = hasIn ? clamp(num(project.inPoint), 0, T) : 0;
    rEnd = hasOut ? clamp(num(project.outPoint), 0, T) : T;
  }
  const useRange = rEnd > rStart + 0.02;
  let vOutLabel = 'vout', aOutLabel = 'aout', outDur = T;
  if (useRange) {
    filters.push(`[vout]trim=start=${fmt(rStart, 4)}:end=${fmt(rEnd, 4)},setpts=PTS-STARTPTS[voutr]`);
    filters.push(`[aout]atrim=start=${fmt(rStart, 4)}:end=${fmt(rEnd, 4)},asetpts=PTS-STARTPTS[aoutr]`);
    vOutLabel = 'voutr'; aOutLabel = 'aoutr';
    outDur = rEnd - rStart;
  }

  const codec = opts.codec === 'h265' ? 'libx265' : 'libx264';
  const crf = clamp(Math.round(num(opts.crf, 21)), 0, 51);
  const preset = opts.preset || 'fast';
  const out = [
    '-map', `[${vOutLabel}]`, '-map', `[${aOutLabel}]`,
    '-c:v', codec, '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-t', fmt(outDur, 3),
    '-y', paths.outputPath
  ];
  if (opts.codec === 'h265') out.splice(out.indexOf('-movflags'), 0, '-tag:v', 'hvc1');

  return {
    args: [...args, '-filter_complex', filters.join(';'), ...out],
    duration: outDur,
    range: useRange ? { start: rStart, end: rEnd } : null,
    filterGraph: filters.join(';\n'),
  };
}

/**
 * 运行导出。callbacks: { onProgress({percent, time, speed}), onLog(line) }
 * 返回 Promise<{ok, code, outputPath, duration, logTail, error}>
 */
function runExport({ ffmpegPath, project, opts, paths, callbacks = {} }) {
  return new Promise((resolve) => {
    let built;
    try {
      built = buildFFmpegArgs(project, opts, paths);
    } catch (e) {
      resolve({ ok: false, error: e.message || String(e), logTail: '' });
      return;
    }
    const { args, duration } = built;
    const proc = spawn(ffmpegPath, args, { windowsHide: true, cwd: paths.workDir || undefined });
    if (callbacks.onSpawn) callbacks.onSpawn(proc);
    let stderr = '';
    let stdout = '';
    let settled = false;
    let lastPct = -1;
    const finish = (res) => { if (!settled) { settled = true; resolve(res); } };
    const parseProgress = (chunk) => {
      stdout += chunk.toString();
      let idx;
      while ((idx = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, idx).trim();
        stdout = stdout.slice(idx + 1);
        const m = /^out_time_us=(\d+)/.exec(line) || /^out_time_ms=(\d+)/.exec(line);
        if (m) {
          const t = Number(m[1]) / 1e6;
          const pct = clamp((t / duration) * 100, 0, 99.9);
          if (pct - lastPct > 0.15 || pct >= 99.9) {
            lastPct = pct;
            if (callbacks.onProgress) callbacks.onProgress({ percent: pct, time: t, duration });
          }
        } else if (line.startsWith('speed=')) {
          if (callbacks.onSpeed) callbacks.onSpeed(line.slice(6).trim());
        } else if (line === 'progress=end') {
          lastPct = 100;
          if (callbacks.onProgress) callbacks.onProgress({ percent: 100, time: duration, duration });
        }
      }
    };
    proc.stdout.on('data', parseProgress);
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 60000) stderr = stderr.slice(-40000);
    });
    proc.on('error', (err) => {
      finish({ ok: false, error: `无法启动 ffmpeg：${err.message}`, logTail: stderr.slice(-4000), duration });
    });
    proc.on('close', (code, signal) => {
      if (callbacks.onLogged) callbacks.onLogged(stderr);
      const ok = code === 0 && fs.existsSync(paths.outputPath) && fs.statSync(paths.outputPath).size > 0;
      finish({
        ok,
        code,
        signal: signal || null,
        outputPath: paths.outputPath,
        duration,
        error: ok ? null : (signal === 'SIGTERM' || signal === 'SIGKILL' ? '已取消导出' : '导出失败：' + (stderr.trim().split('\n').slice(-1)[0] || `ffmpeg 退出码 ${code}`)),
        logTail: stderr.slice(-4000),
        filterGraph: built.filterGraph,
      });
    });
    // 供取消使用
    runExport.lastProcess = proc;
  });
}

module.exports = { buildFFmpegArgs, computeDuration, resolveClips, effectiveDuration, runExport, atempoChain, ffColor };