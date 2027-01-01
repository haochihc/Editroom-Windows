// Tauri 版离线版功能回归脚本（由 EDITROOM_AUTOTEST_SCRIPT 注入 WebView 执行）
const out = { checks: {}, details: {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FX = 'E:\\豆包的文件夹\\work_editroom\\fixtures\\';
const OUT = 'E:\\豆包的文件夹\\work_editroom\\test-output\\';
try {
  const info = await window.api.info();
  out.details.info = info;
  out.checks.infoOk = !!info && info.variant === 'offline' && info.asrMode === 'local' && !!info.mediaBase && /ffmpeg\.exe$/i.test(info.ffmpeg || '') && /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32,}$/.test(info.mediaBase || '');

  // 1) 媒体探测 + 缩略图/胶片条/波形
  const media = await window.api.probeMedia([FX + 'clipA.mp4', FX + 'clipB.mp4', FX + 'imgY.png', FX + 'music.wav', FX + 'speech.mp4']);
  out.details.media = media.map((m) => ({ name: m.name, kind: m.kind, duration: m.duration, hasAudio: m.hasAudio, hasVideo: m.hasVideo, thumbnail: !!m.thumbnail, strip: !!m.strip, waveform: !!m.waveform, error: m.error || null }));
  out.checks.probeAll = media.length === 5 && media.every((m) => !m.error);
  out.checks.probeKinds = media[0].kind === 'video' && media[2].kind === 'image' && media[3].kind === 'audio' && !!media[0].thumbnail && !!media[0].strip && !!media[3].waveform && !!media[4].waveform && media[0].thumbnail.indexOf(info.mediaBase + '/f/') === 0;

  // 1.1) 定格画面缓存：同素材同时间点重复截取必须复用同一个文件
  const f1 = await window.api.extractFrame(FX + 'clipA.mp4', 1.0, 320);
  const f2 = await window.api.extractFrame(FX + 'clipA.mp4', 1.0, 320);
  out.details.frameCache = { p1: f1.path, p2: f2.path };
  out.checks.frameCacheStable = !f1.error && !f2.error && !!f1.path && f1.path === f2.path && f1.kind === 'image';
  const rThumb = await new Promise((resolve) => { const img = new Image(); img.onload = () => resolve({ ok: true, w: img.naturalWidth, h: img.naturalHeight }); img.onerror = () => resolve({ ok: false }); img.src = media[0].thumbnail; });
  out.details.thumbImg = rThumb;
  out.checks.thumbFetch = rThumb.ok && rThumb.w > 0;
  const rStrip = await new Promise((resolve) => { const img = new Image(); img.onload = () => resolve({ ok: true, w: img.naturalWidth }); img.onerror = () => resolve({ ok: false }); img.src = media[0].strip; });
  out.details.stripImg = rStrip;
  out.checks.stripImgOk = rStrip.ok && rStrip.w > 0;

  // 2) 预览加载与播放（媒体走本地 HTTP + CORS）
  ER.state.project = ER.createProject();
  const added = await ER.Library.importFiles([FX + 'speech.mp4']);
  ER.appendMedia(added[0].id);
  ER.refreshAll();
  ER.fitTimeline();
  ER.seek(0.1);
  await sleep(800);
  const vid = ER.preview.activeVideoElement ? ER.preview.activeVideoElement() : document.querySelector('#stage video');
  const vinfo = vid ? { src: (vid.currentSrc || vid.src || '').slice(0, 48), readyState: vid.readyState, vw: vid.videoWidth, paused: vid.paused } : null;
  out.details.videoEl = vinfo;
  const vSrcEarly = vid ? (vid.currentSrc || vid.src || '') : '';
  const vReadyEarly = vid ? vid.readyState : 0;
  const vWideEarly = vid ? vid.videoWidth : 0;
  const before = ER.state.currentTime;
  ER.play();
  await sleep(1300);
  const during = ER.state.currentTime;
  ER.pause();
  out.details.play = { before, during };
  out.checks.previewLoad = !!vid && vReadyEarly >= 2 && vWideEarly > 0 && vSrcEarly.startsWith('http://127.0.0.1:');
  out.checks.previewPlayed = during > before + 0.6;

  // 3) 示波器读像素（画布跨域污染检查）
  ER.Scopes.setOpen(true);
  ER.Scopes.mode = 'wave';
  ER.Scopes.drawNow();
  const cv = document.getElementById('scopesCanvas');
  let scopePixel = null;
  try {
    const ctx2 = cv.getContext('2d');
    const d = ctx2.getImageData(Math.floor(cv.width / 2), Math.floor(cv.height / 2), 1, 1).data;
    scopePixel = Array.from(d);
  } catch (e) { scopePixel = 'ERR:' + e.message; }
  out.details.scopePixel = scopePixel;
  out.checks.scopeReadable = Array.isArray(scopePixel);
  ER.Scopes.setOpen(false);

  // 4) 静音检测 / 节拍检测
  const sil = await window.api.detectSilences({ path: FX + 'speech-gap.mp4', noiseDb: -35, minSilence: 0.35 });
  out.details.silences = sil;
  out.checks.silenceOk = !!sil.ok && Array.isArray(sil.silences) && sil.silences.length >= 1;
  const beats = await window.api.detectBeats({ path: FX + 'music-beats.wav', maxSeconds: 60 });
  out.details.beats = { ok: beats.ok, bpm: beats.bpm, count: (beats.beats || []).length, first: (beats.beats || []).slice(0, 4), error: beats.error || null };
  out.checks.beatsOk = !!beats.ok && Math.abs(beats.bpm - 120) <= 6 && (beats.beats || []).length >= 10;

  // 5) 离线语音识别（进度事件 + 识别文本）
  let lastPct = 0, progressCount = 0;
  const un = window.api.onAsrProgress((d) => { progressCount++; if (d.mediaPath === FX + 'speech.mp4') lastPct = Math.max(lastPct, d.percent || 0); });
  const t0 = Date.now();
  const asr = await window.api.transcribe({ mediaPath: FX + 'speech.mp4', language: 'auto' });
  if (un) un();
  const asrText = (asr.segments || []).map((s) => s.text).join(' ');
  out.details.asr = { ok: asr.ok, error: asr.error || null, ms: Date.now() - t0, language: asr.language, segCount: (asr.segments || []).length, text: asrText.slice(0, 220), lastPct, progressCount };
  out.checks.asrOk = !!asr.ok && /ask|country/i.test(asrText) && (asr.segments || []).length >= 1;
  out.checks.asrProgress = progressCount >= 2 && lastPct >= 90;

  // 6) 字幕烧录导出 + 导出进度事件
  if (asr.ok) {
    ER.state.project.transcripts[added[0].id] = { language: asr.language || '', segments: asr.segments, at: Date.now() };
    ER.state.project.captions.enabled = true;
    ER.state.project.captions.hidden = false;
  }
  ER.state.project.tracks.flatMap((t) => t.clips).forEach((c) => { if (c.duration > 3) c.duration = 3; });
  ER.refreshAll();
  const projSnapshot = JSON.parse(JSON.stringify(ER.state.project));
  let expProgress = 0;
  const un2 = window.api.onExportProgress((p) => { expProgress = Math.max(expProgress, p.percent || 0); });
  const exp = await window.api.startExport({ project: projSnapshot, options: { width: 640, height: 360, fps: 30, crf: 28, preset: 'ultrafast', codec: 'h264', loudness: null }, outputPath: OUT + 'tauri-captions.mp4', textPngs: {} });
  if (un2) un2();
  out.details.captionExport = { ok: exp.ok, error: exp.error || null, size: exp.size || 0, outputPath: exp.outputPath, maxPercent: expProgress };
  out.checks.captionExportOk = !!exp.ok && (exp.size || 0) > 10000 && !!exp.outputPath;
  out.checks.exportProgressEvent = expProgress > 50;

  // 7) 倒放
  const rev = await window.api.reverseMedia(FX + 'clipB.mp4');
  out.details.reverse = { ok: rev.ok, cached: rev.cached, error: rev.error || null };
  out.checks.reverseOk = !!rev.ok && !!rev.path;

  // 8) 其他基础命令
  const stat = await window.api.statMedia(FX + 'clipA.mp4');
  out.checks.statOk = !!stat.exists && stat.size > 1000 && stat.isFile;
  const clipOk = await window.api.writeClipboard('editroom-tauri-test');
  out.checks.clipboardOk = clipOk === true;
  const defp = await window.api.defaultExportPath('测试 视频/标题*');
  out.details.defaultExportPath = defp;
  out.checks.defaultExportPathOk = /测试 视频_标题_\.mp4$/.test(defp) && /^[A-Za-z]:\\/.test(defp);
} catch (e) {
  out.fatal = (e && e.stack) || String(e);
}
out.ok = Object.keys(out.checks).length > 0 && Object.values(out.checks).every(Boolean) && !out.fatal;
return out;