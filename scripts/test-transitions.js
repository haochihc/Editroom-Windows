'use strict';
/* v1.3 转场模块测试：叠化 / 擦除 / 黑场 / 链式转场 / 音频交叉淡化 / 不生效场景 + 真实导出与抽帧校验 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const render = require('../src/main/render');
const T = require('../src/shared/transitions');

const ROOT = path.join(__dirname, '..');
const FFMPEG = path.join(ROOT, 'bin', 'ffmpeg.exe');
const FFPROBE = path.join(ROOT, 'bin', 'ffprobe.exe');
const FIX = path.join(ROOT, '..', 'fixtures');
const OUT = path.join(ROOT, '..', 'test-output');
fs.mkdirSync(OUT, { recursive: true });

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('PASS  ' + name + (detail ? ' — ' + detail : '')); }
  else { fail++; console.log('FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}

const RED = path.join(OUT, 'trans-red.mp4');
const BLUE = path.join(OUT, 'trans-blue.mp4');
const RED8 = path.join(OUT, 'trans-red8.mp4');
const clipA = path.join(FIX, 'clipA.mp4');
const clipB = path.join(FIX, 'clipB.mp4');

function makeColor(file, color, dur) {
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=30:d=${dur}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', file], { windowsHide: true });
}
function probeDuration(file) {
  return Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim());
}
function framePx(file, t, x, y, w = 320, h = 180) {
  const buf = execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const i = (y * w + x) * 3;
  return [buf[i], buf[i + 1], buf[i + 2]];
}

const vidMedia = (id, file, dur) => ({ id, name: path.basename(file), kind: 'video', path: file, duration: dur, width: 320, height: 180, fps: 30, hasAudio: false });
function clip(id, mediaId, o) {
  return Object.assign({
    id, mediaId, type: 'video', name: id, start: 0, duration: 2, inPoint: 0, speed: 1, volume: 1,
    opacity: 1, fadeIn: 0, fadeOut: 0, audioFadeIn: 0, audioFadeOut: 0, fadeCurve: 'linear',
    reversed: false, voiceIso: false, grade: {}, eq: {}, muted: false, transitionIn: null,
  }, o || {});
}
function proj(media, clips) {
  return {
    width: 320, height: 180, fps: 30, media,
    tracks: [
      { id: 'v2', kind: 'video', name: 'V2', hidden: false, muted: false, solo: false, locked: false, clips: [] },
      { id: 'v1', kind: 'video', name: 'V1', hidden: false, muted: false, solo: false, locked: false, clips },
      { id: 'a1', kind: 'audio', name: 'A1', hidden: false, muted: false, solo: false, locked: false, clips: [] },
    ],
    markers: [], inPoint: null, outPoint: null,
  };
}
const opts = { width: 320, height: 180, fps: 30, crf: 20, preset: 'ultrafast', codec: 'h264', loudness: null };
async function doExport(p, name) {
  const outPath = path.join(OUT, name);
  const res = await render.runExport({ ffmpegPath: FFMPEG, project: p, opts, paths: { outputPath: outPath, textPngs: {} } });
  return { res, outPath };
}

(async () => {
  // ---------- 0. 准备素材 ----------
  if (!fs.existsSync(RED)) makeColor(RED, 'red', 4);
  if (!fs.existsSync(BLUE)) makeColor(BLUE, 'blue', 4);
  if (!fs.existsSync(RED8)) makeColor(RED8, 'red', 8);
  const media = {
    red: vidMedia('red', RED, 4), blue: vidMedia('blue', BLUE, 4), red8: vidMedia('red8', RED8, 8),
    mA: { id: 'mA', name: 'clipA.mp4', kind: 'video', path: clipA, duration: 4, width: 640, height: 360, fps: 30, hasAudio: true },
    mB: { id: 'mB', name: 'clipB.mp4', kind: 'video', path: clipB, duration: 3, width: 640, height: 360, fps: 30, hasAudio: false },
  };

  // ---------- 1. 纯函数：规范化 / 余量 / 解析 ----------
  {
    check('normalizeTransition 合法', T.normalizeTransition({ kind: 'dissolve', duration: 0.55, dir: 'x' }).duration === 0.55 && T.normalizeTransition({ kind: 'wipe', dir: 'up' }).dir === 'up');
    check('normalizeTransition 非法返回 null', T.normalizeTransition({ kind: 'nope' }) === null && T.normalizeTransition(null) === null);
    const a = clip('a', 'red', { start: 0, duration: 2, inPoint: 0 });
    const b = clip('b', 'blue', { start: 2, duration: 2, inPoint: 2, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    check('headRoom 计算（入点前多余素材）', Math.abs(T.headRoom(b, media.blue) - 2) < 1e-6);
    check('tailRoom 计算（出点后多余素材）', Math.abs(T.tailRoom(a, media.red) - 2) < 1e-6);
    let r = T.resolve(a, b, media.red, media.blue, 30);
    check('resolve 叠化优先用后片段头部 pre-roll', !!r && r.fromHead === true && Math.abs(r.duration - 0.5) < 1e-6 && Math.abs(r.extB - 0.5) < 1e-6 && r.extA === 0 && Math.abs(r.spanStart - 1.5) < 1e-6 && Math.abs(r.spanEnd - 2) < 1e-6, JSON.stringify(r));
    const b0 = clip('b0', 'blue', { start: 2, duration: 2, inPoint: 0, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    r = T.resolve(a, b0, media.red, media.blue, 30);
    check('resolve 头部不够时改用前片段尾部 post-roll', !!r && r.fromHead === false && Math.abs(r.extA - 0.5) < 1e-6 && Math.abs(r.spanStart - 2) < 1e-6 && Math.abs(r.spanEnd - 2.5) < 1e-6, JSON.stringify(r));
    const aFull = clip('af', 'red', { start: 0, duration: 4, inPoint: 0 });
    const b0At4 = clip('b0', 'blue', { start: 4, duration: 2, inPoint: 0, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    const rNo = T.resolve(aFull, b0At4, media.red, media.blue, 30);
    check('两边都没有多余素材 → 不生效', rNo === null);
    const gapB = clip('gb', 'blue', { start: 2.4, duration: 2, inPoint: 2, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    check('不相接（有间隙）→ 不生效', T.resolve(a, gapB, media.red, media.blue, 30) === null);
    const dipB = clip('db', 'blue', { start: 4, duration: 2, inPoint: 0, transitionIn: { kind: 'dipToBlack', duration: 0.5 } });
    r = T.resolve(aFull, dipB, media.red, media.blue, 30);
    check('黑场不需要多余素材，跨接缝前后各 d/2', !!r && r.kind === 'dipToBlack' && Math.abs(r.half - 0.25) < 1e-6 && Math.abs(r.spanStart - 3.75) < 1e-6 && Math.abs(r.spanEnd - 4.25) < 1e-6, JSON.stringify(r));
    const wipeB = clip('wb', 'blue', { start: 2, duration: 2, inPoint: 2, transitionIn: { kind: 'wipe', dur: 0.5, duration: 0.5, dir: 'right' } });
    r = T.resolve(a, wipeB, media.red, media.blue, 30);
    check('xfade 名称映射（叠化→fade / 擦除方向）', T.xfadeName('dissolve') === 'fade' && T.xfadeName('wipe', 'right') === 'wiperight' && T.xfadeName('wipe', 'left') === 'wipeleft' && T.xfadeName('wipe', 'up') === 'wipeup' && T.xfadeName('wipe', 'down') === 'wipedown' && T.xfadeName('dipToBlack') === null && !!r);
  }

  // ---------- 2. 叠化（pre-roll）：滤镜图 + 真实导出 ----------
  {
    const a = clip('a', 'red', { start: 0, duration: 2, inPoint: 0 });
    const b = clip('b', 'blue', { start: 2, duration: 2, inPoint: 2, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    const p = proj(media, [a, b]);
    const built = render.buildFFmpegArgs(p, opts, { outputPath: path.join(OUT, 'trans-dissolve.mp4'), textPngs: {} });
    const g = built.filterGraph;
    check('滤镜图含 xfade fade / 0.5s / offset 1.5', /xfade=transition=fade:duration=0\.5:offset=1\.5/.test(g), (g.match(/\[[^\]]+\]\[[^\]]+\]xfade[^\n]*/) || [''])[0]);
    const idx = built.args.findIndex(x => String(x).includes('trans-blue'));
    check('后片段输入提前 0.5s（-ss 1.5 -t 2.5）', idx > 0 && built.args[idx - 5] === '-ss' && Math.abs(Number(built.args[idx - 4]) - 1.5) < 1e-6 && built.args[idx - 3] === '-t' && Math.abs(Number(built.args[idx - 2]) - 2.5) < 0.01, built.args.slice(idx - 5, idx + 1).join(' '));
    const { res, outPath } = await doExport(p, 'trans-dissolve.mp4');
    check('叠化导出成功', !!res.ok, res.error || '');
    if (res.ok) {
      const dur = probeDuration(outPath);
      check('叠化导出总时长保持 4.0s', Math.abs(dur - 4) < 0.15, 'duration=' + dur.toFixed(2));
      const p1 = framePx(outPath, 1.0, 160, 90);
      const pm = framePx(outPath, 1.75, 160, 90);
      const p2 = framePx(outPath, 2.5, 160, 90);
      check('转场前为纯红', p1[0] > 180 && p1[2] < 60, p1.join(','));
      check('转场中点为红蓝混合（叠化中）', pm[0] > 60 && pm[0] < 210 && pm[2] > 60 && pm[2] < 210, pm.join(','));
      check('转场后为纯蓝', p2[2] > 180 && p2[0] < 60, p2.join(','));
    }
  }

  // ---------- 3. 叠化（post-roll） ----------
  {
    const a = clip('a', 'red', { start: 0, duration: 2, inPoint: 0 });
    const b = clip('b', 'blue', { start: 2, duration: 2, inPoint: 0, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    const p = proj(media, [a, b]);
    const built = render.buildFFmpegArgs(p, opts, { outputPath: path.join(OUT, 'trans-dissolve-tail.mp4'), textPngs: {} });
    const g = built.filterGraph;
    check('post-roll 转场 offset=2（接缝处开始）', /xfade=transition=fade:duration=0\.5:offset=2\b/.test(g), (g.match(/\[[^\]]+\]\[[^\]]+\]xfade[^\n]*/) || [''])[0]);
    const idx = built.args.findIndex(x => String(x).includes('trans-red.mp4'));
    check('前片段输入延长到 2.5s（-t 2.5）', idx > 0 && built.args[idx - 3] === '-t' && Math.abs(Number(built.args[idx - 2]) - 2.5) < 0.01, built.args.slice(idx - 5, idx + 1).join(' '));
    const { res, outPath } = await doExport(p, 'trans-dissolve-tail.mp4');
    check('post-roll 叠化导出成功', !!res.ok, res.error || '');
    if (res.ok) {
      const pm = framePx(outPath, 2.25, 160, 90);
      const p2 = framePx(outPath, 3.0, 160, 90);
      check('post-roll 中点混合红蓝', pm[0] > 60 && pm[0] < 210 && pm[2] > 60 && pm[2] < 210, pm.join(','));
      check('post-roll 结束后纯蓝', p2[2] > 180 && p2[0] < 60, p2.join(','));
    }
  }

  // ---------- 4. 黑场 dipToBlack ----------
  {
    const a = clip('a', 'red', { start: 0, duration: 2, inPoint: 0 });
    const b = clip('b', 'blue', { start: 2, duration: 2, inPoint: 0, transitionIn: { kind: 'dipToBlack', duration: 0.5 } });
    const p = proj(media, [a, b]);
    const built = render.buildFFmpegArgs(p, opts, { outputPath: path.join(OUT, 'trans-dip.mp4'), textPngs: {} });
    const g = built.filterGraph;
    check('黑场走非 alpha 的 fade out/in（各 0.25s）', /fade=t=out:st=1\.75:d=0\.25\b(?!:alpha)/.test(g) && /fade=t=in:st=0:d=0\.25\b(?!:alpha)/.test(g) && !/xfade/.test(g), g);
    const { res, outPath } = await doExport(p, 'trans-dip.mp4');
    check('黑场导出成功', !!res.ok, res.error || '');
    if (res.ok) {
      const dur = probeDuration(outPath);
      check('黑场导出总时长保持 4.0s', Math.abs(dur - 4) < 0.15, 'duration=' + dur.toFixed(2));
      const pPre = framePx(outPath, 1.0, 160, 90);
      const pCut = framePx(outPath, 2.0, 160, 90);
      const pPost = framePx(outPath, 3.0, 160, 90);
      check('黑场前纯红', pPre[0] > 180 && pPre[2] < 60, pPre.join(','));
      check('接缝处接近全黑', pCut[0] < 40 && pCut[1] < 40 && pCut[2] < 40, pCut.join(','));
      check('黑场后纯蓝', pPost[2] > 180 && pPost[0] < 60, pPost.join(','));
    }
  }

  // ---------- 5. 擦除 wipe（默认向左：从右往左擦入） ----------
  {
    const a = clip('a', 'red', { start: 0, duration: 2, inPoint: 0 });
    const b = clip('b', 'blue', { start: 2, duration: 2, inPoint: 2, transitionIn: { kind: 'wipe', duration: 0.5, dir: 'left' } });
    const p = proj(media, [a, b]);
    const built = render.buildFFmpegArgs(p, opts, { outputPath: path.join(OUT, 'trans-wipe.mp4'), textPngs: {} });
    check('擦除走 xfade=wipeleft', /xfade=transition=wipeleft:duration=0\.5:offset=1\.5/.test(built.filterGraph), (built.filterGraph.match(/\[[^\]]+\]\[[^\]]+\]xfade[^\n]*/) || [''])[0]);
    const { res, outPath } = await doExport(p, 'trans-wipe.mp4');
    check('擦除导出成功', !!res.ok, res.error || '');
    if (res.ok) {
      const pL = framePx(outPath, 1.75, 40, 90);
      const pR = framePx(outPath, 1.75, 280, 90);
      check('擦除中段：左侧仍是旧画面（红）、右侧已是新画面（蓝）', pL[0] > 180 && pL[2] < 60 && pR[2] > 180 && pR[0] < 60, `L=${pL.join(',')} R=${pR.join(',')}`);
    }
  }

  // ---------- 6. 链式转场：三片段两处叠化 ----------
  {
    const a = clip('a', 'red8', { start: 0, duration: 2, inPoint: 0 });
    const b = clip('b', 'blue', { start: 2, duration: 2, inPoint: 1, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    const c = clip('c', 'red8', { start: 4, duration: 2, inPoint: 4, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    const p = proj(media, [a, b, c]);
    const built = render.buildFFmpegArgs(p, opts, { outputPath: path.join(OUT, 'trans-chain.mp4'), textPngs: {} });
    const xf = built.filterGraph.match(/xfade=transition=fade:duration=0\.5:offset=[0-9.]+/g) || [];
    check('链式两处 xfade 且 offset 为 1.5 / 3.5', xf.length === 2 && /offset=1\.5/.test(xf[0]) && /offset=3\.5/.test(xf[1]), xf.join(' | '));
    const { res, outPath } = await doExport(p, 'trans-chain.mp4');
    check('链式转场导出成功', !!res.ok, res.error || '');
    if (res.ok) {
      const dur = probeDuration(outPath);
      check('链式导出总时长 6.0s', Math.abs(dur - 6) < 0.15, 'duration=' + dur.toFixed(2));
      const m1 = framePx(outPath, 1.75, 160, 90);
      const m2 = framePx(outPath, 3.75, 160, 90);
      const end = framePx(outPath, 5.0, 160, 90);
      check('第一处接缝混合红蓝', m1[0] > 60 && m1[2] > 60, m1.join(','));
      check('第二处接缝从蓝混合回红', m2[0] > 60 && m2[2] > 60, m2.join(','));
      check('结尾回到纯红', end[0] > 180 && end[2] < 60, end.join(','));
    }
  }

  // ---------- 7. 不相接不加转场 ----------
  {
    const a = clip('a', 'red', { start: 0, duration: 2, inPoint: 0 });
    const b = clip('b', 'blue', { start: 2.5, duration: 1.5, inPoint: 2, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    const p = proj(media, [a, b]);
    const built = render.buildFFmpegArgs(p, opts, { outputPath: path.join(OUT, 'trans-gap.mp4'), textPngs: {} });
    check('有间隙不生成 xfade / 不加淡化', !/xfade/.test(built.filterGraph) && !/fade=t=/.test(built.filterGraph));
  }

  // ---------- 8. 音频交叉淡化（视频自带音轨） ----------
  {
    const a = clip('a', 'mA', { start: 0, duration: 2, inPoint: 0 });
    const b = clip('b', 'mB', { start: 2, duration: 2, inPoint: 0, transitionIn: { kind: 'dissolve', duration: 0.5 } });
    const p = proj(media, [a, b]);
    // mA 4s：out 点后还剩 2s → post-roll；mB 3s：inPoint 0 无头部余量 → 后片段来音频淡入（此处 mB 无音轨，只验前片段音频不额外淡出）
    const built = render.buildFFmpegArgs(p, opts, { outputPath: path.join(OUT, 'trans-audio.mp4'), textPngs: {} });
    check('post-roll 叠化：前片段音频不在接缝前淡出', !/afade=t=out:st=1\.5/.test(built.filterGraph));
    const pTail = proj(media, [
      clip('at', 'mA', { start: 0, duration: 2, inPoint: 0 }),
      clip('bt', 'mA', { start: 2, duration: 2, inPoint: 0, transitionIn: { kind: 'dissolve', duration: 0.5 } }),
    ]);
    const gTail = render.buildFFmpegArgs(pTail, opts, { outputPath: path.join(OUT, 'trans-audio-tail.mp4'), textPngs: {} }).filterGraph;
    check('post-roll 叠化：后片段音频开头 0.5s 淡入', /afade=t=in:st=0:d=0\.5:curve=tri/.test(gTail));
    const p2 = proj(media, [
      clip('a2', 'mA', { start: 0, duration: 2, inPoint: 0 }),
      clip('b2', 'mB', { start: 2, duration: 2, inPoint: 1, transitionIn: { kind: 'dissolve', duration: 0.5 } }),
    ]);
    // mB 头部余量 1s（inPoint=1），但 clipB 无音轨；换回有音轨的 mA 做后片段验证 afade in 不会出现（仅确认 head 路径音频淡出在 A 上）
    const g2 = render.buildFFmpegArgs(p2, opts, { outputPath: path.join(OUT, 'trans-audio2.mp4'), textPngs: {} }).filterGraph;
    check('pre-roll 叠化：前片段音频末尾 0.5s 淡出（接缝前）', /afade=t=out:st=1\.5:d=0\.5:curve=tri/.test(g2));
    const p3 = proj(media, [
      clip('a3', 'mA', { start: 0, duration: 2, inPoint: 0 }),
      clip('b3', 'mA', { start: 2, duration: 2, inPoint: 2, transitionIn: { kind: 'dissolve', duration: 0.5 } }),
    ]);
    const g3 = render.buildFFmpegArgs(p3, opts, { outputPath: path.join(OUT, 'trans-audio3.mp4'), textPngs: {} }).filterGraph;
    check('pre-roll 叠化：后片段音频从接缝处 0.5s 淡入不叠加额外淡入（仅前片段淡出）', (g3.match(/afade=t=out:st=1\.5:d=0\.5:curve=tri/g) || []).length === 1 && !/afade=t=in:st=0:d=0\.5:curve=tri/.test(g3));
    const p4 = proj(media, [
      clip('a4', 'mA', { start: 0, duration: 2, inPoint: 0 }),
      clip('b4', 'mA', { start: 2, duration: 2, inPoint: 2, transitionIn: { kind: 'dipToBlack', duration: 0.5 } }),
    ]);
    const g4 = render.buildFFmpegArgs(p4, opts, { outputPath: path.join(OUT, 'trans-audio4.mp4'), textPngs: {} }).filterGraph;
    check('黑场音频：前片段末尾 0.25s 淡出 + 后片段 0.25s 淡入', /afade=t=out:st=1\.75:d=0\.25:curve=tri/.test(g4) && /afade=t=in:st=0:d=0\.25:curve=tri/.test(g4));
  }

  console.log(`\n==== ${pass}/${pass + fail} 通过 ====`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });