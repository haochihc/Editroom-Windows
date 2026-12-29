'use strict';
/* 新功能主进程模块测试：语音识别 / 静音检测 / 节拍检测 / 字幕推导与 ASS / 字幕烧录导出 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const FFMPEG = path.join(ROOT, 'bin', 'ffmpeg.exe');
const FFPROBE = path.join(ROOT, 'bin', 'ffprobe.exe');
const FX = path.resolve(ROOT, '..', 'fixtures');
const OUT = path.resolve(ROOT, '..', 'test-output');
const ASR_SRC = path.resolve(ROOT, '..', 'tools', 'whisper');
const asr = require('../src/main/asr');
const audio = require('../src/main/audio');
const captions = require('../src/shared/captions');
const render = require('../src/main/render');

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
function probe(p) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], { encoding: 'utf8' });
  return Number((r.stdout || '').trim());
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  // ---------- 1. 静音检测 ----------
  {
    const r = await audio.detectSilences({ ffmpegPath: FFMPEG, filePath: path.join(FX, 'speech-gap.mp4'), noiseDb: -35, minSilence: 0.35 });
    const gap = (r.silences || []).find(s => s.start > 2.5 && s.start < 4.5 && s.end > 5.0 && s.end < 6.5);
    check('静音检测（speech-gap）', r.ok && !!gap, JSON.stringify(r.silences));
  }

  // ---------- 2. 节拍检测 ----------
  {
    const r = await audio.detectBeats({ ffmpegPath: FFMPEG, filePath: path.join(FX, 'music-beats.wav') });
    const near = r.ok && Math.abs(r.bpm - 120) <= 6;
    check('节拍检测（120 BPM 点击轨）', near && r.beats.length >= 10, `bpm=${r.bpm}, beats=${r.beats.length}, first=${(r.beats || []).slice(0, 6).join(',')}`);
    const firstAfter = (r.beats || []).find(b => b > 0.2);
    check('节拍相位对齐（0.5s 倍数）', firstAfter !== undefined && Math.abs(firstAfter - Math.round(firstAfter * 2) / 2) < 0.09, `firstAfter0.2=${firstAfter}`);
  }

  // ---------- 3. 本地语音识别 ----------
  let enSegs = null, zhSegs = null;
  {
    let lastPct = 0;
    const t0 = Date.now();
    const r = await asr.transcribe({ ffmpegPath: FFMPEG, sourceDir: ASR_SRC, mediaPath: path.join(FX, 'speech.mp4'), language: 'auto', onProgress: p => { lastPct = Math.max(lastPct, p.percent || 0); } });
    const text = (r.segments || []).map(s => s.text).join(' ');
    enSegs = r.segments || [];
    check('英文语音识别（speech.mp4）', r.ok && /ask not|country/i.test(text) && r.segments.length >= 1, `lang=${r.language} segs=${(r.segments || []).length} ${Date.now() - t0}ms maxProgress=${lastPct}% text="${text.slice(0, 120)}"`);
  }
  {
    const t0 = Date.now();
    const r = await asr.transcribe({ ffmpegPath: FFMPEG, sourceDir: ASR_SRC, mediaPath: path.join(FX, 'speech-zh.mp4'), language: 'zh' });
    const text = (r.segments || []).map(s => s.text).join(' ');
    zhSegs = r.segments || [];
    check('中文语音识别（speech-zh.mp4）', r.ok && /[\u4e00-\u9fff]{4,}/.test(text), `lang=${r.language} segs=${(r.segments || []).length} ${Date.now() - t0}ms text="${text.slice(0, 120)}"`);
  }

  // ---------- 4. 字幕推导（裁剪/变速跟随） + ASS ----------
  let assText = '';
  {
    const project = {
      width: 640, height: 360, fps: 30, version: 1,
      media: { m1: { id: 'm1', kind: 'video', path: path.join(FX, 'speech.mp4'), duration: 11, hasAudio: true, width: 640, height: 360 } },
      transcripts: { m1: { language: 'en', segments: enSegs || [{ start: 0, end: 4, text: 'Hello world test caption line one and line two' }] } },
      captions: { enabled: true, hidden: false, style: { size: 6, y: 0.82, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.6, bold: true, fontFamily: 'Microsoft YaHei' } },
      tracks: [
        { id: 'v2', kind: 'video', name: 'V2', clips: [] },
        { id: 'v1', kind: 'video', name: 'V1', clips: [{ id: 'c1', type: 'video', mediaId: 'm1', start: 1, inPoint: 0.5, duration: 6, speed: 2, volume: 1, grade: {}, eq: {} }] },
        { id: 'a1', kind: 'audio', name: 'A1', clips: [] },
      ],
    };
    const cues = captions.buildCues(project);
    // speed=2, inPoint=0.5：源 0.5s → 时间线 1.0s；源 12.5s 之后越过；全部有效字幕都应在 [1, 7]
    const inRange = cues.length > 0 && cues.every(c => c.start >= 0.99 && c.end <= 7.02);
    check('字幕由转录+片段实时推导', inRange, `cues=${cues.length} first="${cues[0] && cues[0].text}" @${cues[0] && cues[0].start.toFixed(2)}s`);
    // 关掉字幕轨后应为空
    project.captions.enabled = false;
    check('关闭字幕轨后不生成字幕', captions.buildCues(project).length === 0);
    project.captions.enabled = true;
    assText = captions.buildAss(project, 1280, 720) || '';
    check('ASS 字幕生成', /\[V4\+ Styles\]/.test(assText) && (assText.match(/^Dialogue:/gm) || []).length === cues.length, `dialogues=${(assText.match(/^Dialogue:/gm) || []).length}, PlayRes=1280x720`);
    const long = captions.splitSegmentText('这是一段很长很长的中文口播内容，用来测试字幕会自动按标点切分成多条短句显示在画面下方。', 19);
    check('长句自动切分为多条字幕', long.length >= 2, JSON.stringify(long));

    // ---------- 5. 带字幕导出并抽帧 ----------
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'editroom-cap-'));
    fs.writeFileSync(path.join(workDir, 'captions.ass'), assText, 'utf8');
    const outMp4 = path.join(OUT, 'caption-export.mp4');
    const r = await render.runExport({
      ffmpegPath: FFMPEG, project,
      opts: { width: 640, height: 360, fps: 30, crf: 26, preset: 'ultrafast', codec: 'h264', loudness: null },
      paths: { outputPath: outMp4, textPngs: {}, captionsFile: 'captions.ass', workDir },
    });
    check('带自动字幕烧录导出', r.ok && fs.existsSync(outMp4) && fs.statSync(outMp4).size > 1000, `size=${fs.existsSync(outMp4) ? fs.statSync(outMp4).size : 0}B, err=${r.error || '-'}`);
    // 抽字幕时间点一帧检查
    const frame = path.join(OUT, 'caption-frame.png');
    const ss = cues.length ? Math.max(0.2, (cues[0].start + cues[0].end) / 2) : 1.5;
    spawnSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(ss), '-i', outMp4, '-frames:v', '1', frame]);
    check('字幕成片抽帧', fs.existsSync(frame) && fs.statSync(frame).size > 1000, `frame=${frame} @${Number(ss).toFixed(2)}s`);
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
  }

  const failed = results.filter(r => !r.ok);
  console.log(`\n==== ${results.length - failed.length}/${results.length} 通过 ====`);
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error('TEST ERROR:', e && e.stack || e); process.exit(1); });