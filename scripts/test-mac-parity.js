'use strict';
/* v1.2 Mac 功能对齐模块测试：独奏 / 淡化曲线 / 均衡预设+低切 / 人声隔离 / 倒放 / 选段导出 / 自动均衡音量 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const render = require('../src/main/render');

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

const clipA = path.join(FIX, 'clipA.mp4');
const clipB = path.join(FIX, 'clipB.mp4');
const music = path.join(FIX, 'music.wav');

function baseProject() {
  return {
    width: 640, height: 360, fps: 30,
    media: {
      mA: { id: 'mA', name: 'clipA.mp4', kind: 'video', path: clipA, duration: 4, width: 640, height: 360, fps: 30, hasAudio: true },
      mB: { id: 'mB', name: 'clipB.mp4', kind: 'video', path: clipB, duration: 4, width: 640, height: 360, fps: 30, hasAudio: false },
      mM: { id: 'mM', name: 'music.wav', kind: 'audio', path: music, duration: 8, hasAudio: true },
    },
    tracks: [
      { id: 'v2', kind: 'video', name: 'V2', hidden: false, muted: false, solo: false, locked: false, clips: [] },
      { id: 'v1', kind: 'video', name: 'V1', hidden: false, muted: false, solo: false, locked: false, clips: [
        { id: 'c1', mediaId: 'mA', type: 'video', name: 'clipA', start: 0, duration: 4, inPoint: 0, speed: 1, volume: 1, opacity: 1, fadeIn: 0, fadeOut: 0, audioFadeIn: 0, audioFadeOut: 0, fadeCurve: 'linear', reversed: false, voiceIso: false, grade: {}, eq: {}, muted: false },
        { id: 'c2', mediaId: 'mB', type: 'video', name: 'clipB', start: 4, duration: 4, inPoint: 0, speed: 1, volume: 1, opacity: 1, fadeIn: 0, fadeOut: 0, audioFadeIn: 0, audioFadeOut: 0, fadeCurve: 'linear', reversed: false, voiceIso: false, grade: {}, eq: {}, muted: false },
      ] },
      { id: 'a1', kind: 'audio', name: 'A1', hidden: false, muted: false, solo: false, locked: false, clips: [
        { id: 'c3', mediaId: 'mM', type: 'audio', name: 'music', start: 0, duration: 6, inPoint: 0, speed: 1, volume: 1, opacity: 1, fadeIn: 0, fadeOut: 0, audioFadeIn: 0, audioFadeOut: 0, fadeCurve: 'linear', reversed: false, voiceIso: false, grade: {}, eq: {}, muted: false },
      ] },
    ],
    markers: [], inPoint: null, outPoint: null,
  };
}
const opts = { width: 320, height: 180, fps: 30, crf: 28, preset: 'ultrafast', codec: 'h264', loudness: null };
const paths = { outputPath: path.join(OUT, 'mac-parity.mp4'), textPngs: {} };

(async () => {
  // 1) 淡化曲线 + 均衡预设低切 + 人声隔离
  {
    const p = baseProject();
    const c = p.tracks[1].clips[0];
    c.fadeIn = 1; c.fadeOut = 0.5; c.audioFadeIn = 1; c.fadeCurve = 'smooth';
    c.eq = { bass: -2, mid: 1.5, treble: 2.5, cutRumble: true };
    c.voiceIso = true;
    const built = render.buildFFmpegArgs(p, opts, paths);
    const g = built.filterGraph;
    // 说明：ffmpeg 视频 fade 滤镜没有 curve 参数（用了会导出失败），v1.3 起画面淡化固定线性，音频仍走曲线
    check('画面淡化（线性 alpha fade）', /fade=t=in:st=0:d=1:alpha=1(?!:curve)/.test(g));
    check('音频淡化平滑曲线 qsin', /afade=t=in:st=0:d=1:curve=qsin/.test(g));
    check('均衡预设低切 highpass 90Hz', /highpass=f=90/.test(g) && /bass=g=-2/.test(g) && /treble=g=2\.5/.test(g));
    check('人声隔离 afftdn 降噪', /afftdn=nr=12:nf=-25/.test(g));
    p.tracks[1].clips[0].fadeCurve = 'exp';
    const g2 = render.buildFFmpegArgs(p, opts, paths).filterGraph;
    check('指数曲线 exp（音频）', /afade=t=in:st=0:d=1:curve=exp/.test(g2));
  }

  // 2) 轨道独奏：V1 solo → V2 隐藏(无片段)，A1 非同类独奏不互斥；音频轨 solo 时 V1 视频音频应被静音
  {
    const p = baseProject();
    p.tracks[1].solo = true; // V1 solo
    p.tracks[2].solo = false;
    const g = render.buildFFmpegArgs(p, opts, paths).filterGraph;
    // V1 视频仍导出（[2:v]...），A1 音频轨（第4个输入 idx 3? 输入0黑底1静音底2=c1,3=c2,4=audio）不受视频独奏影响: 音频轨 soloA=false → 保留
    check('视频轨独奏：V1 保留', /\[2:v\]/.test(g));
    // 单独给 A1 设 solo，同时把另一个音频轨设非 solo 才能验证；这里验证 video 片段音频在 soloV 下保留
    p.tracks[2].solo = true; // A1 solo
    const g2 = render.buildFFmpegArgs(p, opts, paths).filterGraph;
    check('音频轨独奏：A1 保留', /\[4:a\]/.test(g2));
  }

  // 3) 倒放：用真实反向缓存文件验证入点换算
  {
    const revPath = path.join(OUT, 'mac-parity-rev.mp4');
    execFileSync(FFMPEG, ['-hide_banner', '-y', '-i', clipA, '-vf', 'reverse', '-af', 'areverse', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', revPath], { windowsHide: true, stdio: 'ignore' });
    check('倒放缓存生成', fs.existsSync(revPath) && fs.statSync(revPath).size > 1000);
    const p = baseProject();
    p.media.mA.reversedPath = revPath;
    const c = p.tracks[1].clips[0];
    c.reversed = true; c.inPoint = 0.5; c.duration = 2; c.speed = 1;
    const built = render.buildFFmpegArgs(p, opts, paths);
    const g = built.filterGraph;
    // 反向入点 = 4 - 0.5 - 2 = 1.5
    check('倒放输入改用反向缓存并换算入点', g.includes(revPath.replace(/\\/g, '\\\\')) || built.args.join(' ').includes(revPath) || built.args.some(a => String(a).includes('mac-parity-rev')));
    const idx = built.args.findIndex(a => String(a).includes('mac-parity-rev'));
    check('倒放入点 1.5s', idx > 0 && built.args[idx - 5] === '-ss' && Math.abs(Number(built.args[idx - 4]) - 1.5) < 0.01, idx > 0 ? built.args.slice(idx - 5, idx + 1).join(' ') : 'not found');
  }

  // 4) 入出点选段导出 + 自动均衡音量：真实跑一次导出，验证成片时长 ≈ 2 秒
  {
    const p = baseProject();
    p.inPoint = 1; p.outPoint = 3;
    const outPath = path.join(OUT, 'mac-parity-range.mp4');
    const res = await render.runExport({
      ffmpegPath: FFMPEG, project: p,
      opts: Object.assign({}, opts, { autoLevel: true, exportRange: true }),
      paths: { outputPath: outPath, textPngs: {} },
    });
    check('选段导出成功', !!res.ok, res.error || `${fs.existsSync(outPath) ? fs.statSync(outPath).size : 0}B`);
    if (res.ok) {
      const dur = Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', outPath], { encoding: 'utf8' }).trim());
      check('成片时长 ≈ 2.0s（1s–3s 选区）', Math.abs(dur - 2) < 0.25, 'duration=' + dur.toFixed(2));
      check('自动均衡音量写入滤镜图', /dynaudnorm=f=250:g=15:p=0\.9/.test(res.filterGraph || ''));
    }
    // 不选段时导出完整时长
    p.inPoint = null; p.outPoint = null;
    const outPath2 = path.join(OUT, 'mac-parity-full.mp4');
    const res2 = await render.runExport({
      ffmpegPath: FFMPEG, project: p,
      opts: Object.assign({}, opts, { autoLevel: false, exportRange: true }),
      paths: { outputPath: outPath2, textPngs: {} },
    });
    check('清除选区后导出完整 8s', !!res2.ok && Math.abs((res2.duration || 0) - 8) < 0.1, res2.error || ('duration=' + res2.duration));
  }

  console.log(`\n==== ${pass}/${pass + fail} 通过 ====`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });