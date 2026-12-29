// Tauri 版在线版功能回归脚本（EDITROOM_AUTOTEST_SCRIPT 注入 WebView 执行）
const out = { checks: {}, details: {} };
const FX = 'E:\\豆包的文件夹\\work_editroom\\fixtures\\';
const OUT = 'E:\\豆包的文件夹\\work_editroom\\test-output\\';
try {
  const info = await window.api.info();
  out.details.info = info;
  out.checks.infoOk = !!info && info.variant === 'online' && info.asrMode === 'cloud' && !!info.mediaBase;

  // 1) 默认无配置时给出明确错误提示
  await window.api.setAsrConfig({ baseUrl: '', apiKey: '', model: '' });
  const noCfg = await window.api.transcribe({ mediaPath: FX + 'speech.mp4', language: 'auto' });
  out.details.noCfg = { ok: noCfg.ok, error: noCfg.error || null };
  out.checks.noConfigHint = !noCfg.ok && /配置|接口/.test(noCfg.error || '');

  // 2) 字幕面板的云端设置区渲染
  try { ER.Captions.renderPanel = ER.Captions.renderPanel; ER.Captions.open = true; ER.Captions.renderPanel(); } catch (_) {}
  const hasUi = !!(document.getElementById('capCloud') && document.getElementById('capCloudBase') && document.getElementById('capCloudModel') && document.getElementById('capCloudKey') && document.getElementById('capCloudSave'));
  out.checks.cloudSettingsUi = hasUi;
  try { ER.Captions.closePanel(); } catch (_) {}

  // 3) 配置读写
  const cfg = { baseUrl: 'http://127.0.0.1:18099/v1', apiKey: 'test-key', model: 'whisper-1' };
  await window.api.setAsrConfig(cfg);
  const cfgBack = await window.api.getAsrConfig();
  out.details.cfg = cfgBack;
  out.checks.configSave = cfgBack.baseUrl === cfg.baseUrl && cfgBack.apiKey === cfg.apiKey && cfgBack.model === cfg.model;

  // 4) 云端识别成功 + 进度事件
  let lastPct = 0, progressCount = 0;
  const un = window.api.onAsrProgress((d) => { progressCount++; lastPct = Math.max(lastPct, d.percent || 0); });
  const t0 = Date.now();
  const asr = await window.api.transcribe({ mediaPath: FX + 'speech.mp4', language: 'auto' });
  if (un) un();
  out.details.asr = { ok: asr.ok, error: asr.error || null, ms: Date.now() - t0, language: asr.language, segCount: (asr.segments || []).length, segs: asr.segments || [], lastPct, progressCount };
  const joined = (asr.segments || []).map((s) => s.text).join(' ');
  out.checks.cloudAsrOk = !!asr.ok && /你好世界/.test(joined) && (asr.segments || []).length === 2;
  out.checks.cloudAsrProgress = progressCount >= 2 && lastPct >= 90;

  // 5) Key 错误时的错误提示
  await window.api.setAsrConfig({ baseUrl: cfg.baseUrl, apiKey: 'wrong-key', model: 'whisper-1' });
  const bad = await window.api.transcribe({ mediaPath: FX + 'speech.mp4', language: 'auto' });
  out.details.badKey = { ok: bad.ok, error: bad.error || null };
  out.checks.badKeyError = !bad.ok && /401/.test(bad.error || '');
  await window.api.setAsrConfig(cfg);

  // 6) 云端字幕继续走离线导出链路（烧录 ASS）
  ER.state.project = ER.createProject();
  const added = await ER.Library.importFiles([FX + 'speech.mp4']);
  ER.appendMedia(added[0].id);
  ER.state.project.transcripts[added[0].id] = { language: asr.language || 'zh', segments: asr.segments || [], at: Date.now() };
  ER.state.project.captions.enabled = true;
  ER.state.project.captions.hidden = false;
  ER.state.project.tracks.flatMap((t) => t.clips).forEach((c) => { if (c.duration > 3) c.duration = 3; });
  ER.refreshAll();
  const exp = await window.api.startExport({ project: JSON.parse(JSON.stringify(ER.state.project)), options: { width: 640, height: 360, fps: 30, crf: 28, preset: 'ultrafast', codec: 'h264', loudness: null }, outputPath: OUT + 'tauri-online-captions.mp4', textPngs: {} });
  out.details.captionExport = { ok: exp.ok, error: exp.error || null, size: exp.size || 0 };
  out.checks.captionExportOk = !!exp.ok && (exp.size || 0) > 10000;
} catch (e) {
  out.fatal = (e && e.stack) || String(e);
}
out.ok = Object.keys(out.checks).length > 0 && Object.values(out.checks).every(Boolean) && !out.fatal;
return out;