'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const mediaLib = require('./media');
const renderLib = require('./render');
const asrLib = require('./asr');
const audioLib = require('./audio');
const magicLib = require('./magic');
const captionsLib = require('../shared/captions');

app.setName('Editroom');

const isDev = !app.isPackaged;
const BIN_DIR = isDev ? path.join(__dirname, '..', '..', 'bin') : path.join(process.resourcesPath, 'bin');
const FFMPEG = path.join(BIN_DIR, 'ffmpeg.exe');
const FFPROBE = path.join(BIN_DIR, 'ffprobe.exe');
const ASSETS_DIR = isDev ? path.join(__dirname, '..', '..', 'assets') : path.join(__dirname, '..', '..', 'assets');
const ASR_SRC_DIR = isDev ? path.join(__dirname, '..', '..', '..', 'tools', 'whisper') : path.join(process.resourcesPath, 'asr');

let win = null;
let activeExport = null;
let activeAsr = null;
const CACHE_DIR = () => path.join(app.getPath('userData'), 'cache');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
}

function createWindow() {
  const iconPath = path.join(ASSETS_DIR, 'icon.ico');
  win = new BrowserWindow({
    width: 1520,
    height: 950,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#0a0a0a',
    show: false,
    title: 'Editroom',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0a0a0a', symbolColor: '#f2f2f0', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    if (process.env.EDITROOM_SMOKE === '1') setTimeout(() => runSmoke(win), 900);
    if (process.env.EDITROOM_FEATURE === '1') setTimeout(() => runFeatureTest(win), 900);
    if (process.env.EDITROOM_LIBTEST === '1') setTimeout(() => runLibTest(win), 900);
    if (process.env.EDITROOM_MACTEST === '1') setTimeout(() => runMacTest(win), 900);
    if (process.env.EDITROOM_TRANSTEST === '1') setTimeout(() => runTransTest(win), 900);
    if (process.env.EDITROOM_SCROLLTEST === '1') setTimeout(() => runScrollTest(win), 900);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'deny' };
  });
}

async function runSmoke(w) {
  const mediaPath = process.env.EDITROOM_SMOKE_MEDIA || '';
  const outPng = process.env.EDITROOM_SMOKE_PNG || '';
  const outMp4 = process.env.EDITROOM_SMOKE_EXPORT || '';
  try {
    const res = await w.webContents.executeJavaScript(
      `(async () => { try { return await window.__smoke(${JSON.stringify(mediaPath)}, ${JSON.stringify(outMp4)}); } catch (e) { return { error: (e && e.stack) || String(e) }; } })()`
    );
    await new Promise(r => setTimeout(r, 900));
    if (outPng) {
      const img = await w.webContents.capturePage();
      fs.writeFileSync(outPng, img.toPNG());
    }
    console.log('SMOKE_RESULT:' + JSON.stringify(res));
  } catch (e) {
    console.log('SMOKE_ERROR:' + ((e && e.stack) || String(e)));
  }
  setTimeout(() => app.exit(0), 300);
}

async function runFeatureTest(w) {
  let cfg = {};
  try { cfg = JSON.parse(process.env.EDITROOM_FEATURE_CONFIG || '{}'); } catch (_) {}
  const outPng = process.env.EDITROOM_FEATURE_PNG || '';
  const waitBeforeShot = Number(process.env.EDITROOM_FEATURE_SHOT_DELAY || 700);
  try {
    const res = await w.webContents.executeJavaScript(
      `(async () => { try { return await window.__featureTest(${JSON.stringify(cfg)}); } catch (e) { return { error: (e && e.stack) || String(e) }; } })()`
    );
    await new Promise(r => setTimeout(r, waitBeforeShot));
    if (outPng) {
      const img = await w.webContents.capturePage();
      fs.writeFileSync(outPng, img.toPNG());
    }
    console.log('FEATURE_RESULT:' + JSON.stringify(res));
  } catch (e) {
    console.log('FEATURE_ERROR:' + ((e && e.stack) || String(e)));
  }
  setTimeout(() => app.exit(0), 250);
}

async function runLibTest(w) {
  let cfg = {};
  try { cfg = JSON.parse(process.env.EDITROOM_LIBTEST_CONFIG || '{}'); } catch (_) {}
  const outPng = process.env.EDITROOM_LIBTEST_PNG || '';
  const outPng2 = process.env.EDITROOM_LIBTEST_PNG2 || '';
  const waitBeforeShot = Number(process.env.EDITROOM_LIBTEST_SHOT_DELAY || 700);
  try {
    if (outPng2) {
      // 两段式：先跑交互前段，截图右键菜单，再继续后半段
      let res = await w.webContents.executeJavaScript(
        `(async () => { try { return await window.__v12Test(Object.assign({}, ${JSON.stringify(cfg)}, { phase: 'menu' })); } catch (e) { return { error: (e && e.stack) || String(e) }; } })()`
      );
      await new Promise(r => setTimeout(r, waitBeforeShot));
      const img = await w.webContents.capturePage();
      fs.writeFileSync(outPng, img.toPNG());
      let res2 = await w.webContents.executeJavaScript(
        `(async () => { try { return await window.__v12Test(Object.assign({}, ${JSON.stringify(cfg)}, { phase: 'rest' })); } catch (e) { return { error: (e && e.stack) || String(e) }; } })()`
      );
      await new Promise(r => setTimeout(r, waitBeforeShot));
      const img2 = await w.webContents.capturePage();
      fs.writeFileSync(outPng2, img2.toPNG());
      console.log('LIBTEST_RESULT:' + JSON.stringify({ phase1: res, phase2: res2 }));
    } else {
      const res = await w.webContents.executeJavaScript(
        `(async () => { try { return await window.__v12Test(${JSON.stringify(cfg)}); } catch (e) { return { error: (e && e.stack) || String(e) }; } })()`
      );
      await new Promise(r => setTimeout(r, waitBeforeShot));
      if (outPng) {
        const img = await w.webContents.capturePage();
        fs.writeFileSync(outPng, img.toPNG());
      }
      console.log('LIBTEST_RESULT:' + JSON.stringify(res));
    }
  } catch (e) {
    console.log('LIBTEST_ERROR:' + ((e && e.stack) || String(e)));
  }
  setTimeout(() => app.exit(0), 250);
}

async function runMacTest(w) {
  let cfg = {};
  try { cfg = JSON.parse(process.env.EDITROOM_MACTEST_CONFIG || '{}'); } catch (_) {}
  const outPng = process.env.EDITROOM_MACTEST_PNG || '';
  const waitBeforeShot = Number(process.env.EDITROOM_MACTEST_SHOT_DELAY || 800);
  try {
    const res = await w.webContents.executeJavaScript(
      `(async () => { try { return await window.__macTest(${JSON.stringify(cfg)}); } catch (e) { return { error: (e && e.stack) || String(e) }; } })()`
    );
    await new Promise(r => setTimeout(r, waitBeforeShot));
    if (outPng) {
      const img = await w.webContents.capturePage();
      fs.writeFileSync(outPng, img.toPNG());
    }
    console.log('MACTEST_RESULT:' + JSON.stringify(res));
  } catch (e) {
    console.log('MACTEST_ERROR:' + ((e && e.stack) || String(e)));
  }
  setTimeout(() => app.exit(0), 250);
}

async function runScrollTest(w) {
  let cfg = {};
  try { cfg = JSON.parse(process.env.EDITROOM_SCROLLTEST_CONFIG || '{}'); } catch (_) {}
  const outPng = process.env.EDITROOM_SCROLLTEST_PNG || '';
  const outJson = process.env.EDITROOM_SCROLLTEST_OUT || '';
  try {
    const res = await w.webContents.executeJavaScript(
      `(async () => { try { return await window.__scrollTest(${JSON.stringify(cfg)}); } catch (e) { return { error: (e && e.stack) || String(e) }; } })()`
    );
    if (outPng) {
      const img = await w.webContents.capturePage();
      fs.writeFileSync(outPng, img.toPNG());
    }
    if (outJson) { try { fs.writeFileSync(outJson, JSON.stringify(res, null, 1), 'utf8'); } catch (_) {} }
    console.log('SCROLLTEST_RESULT:' + JSON.stringify(res));
  } catch (e) {
    console.log('SCROLLTEST_ERROR:' + ((e && e.stack) || String(e)));
    if (outJson) { try { fs.writeFileSync(outJson, JSON.stringify({ fatal: (e && e.stack) || String(e) }), 'utf8'); } catch (_) {} }
  }
  setTimeout(() => app.exit(0), 250);
}

async function runTransTest(w) {
  let cfg = {};
  try { cfg = JSON.parse(process.env.EDITROOM_TRANSTEST_CONFIG || '{}'); } catch (_) {}
  const outPng = process.env.EDITROOM_TRANSTEST_PNG || '';
  const waitBeforeShot = Number(process.env.EDITROOM_TRANSTEST_SHOT_DELAY || 600);
  try {
    const res = await w.webContents.executeJavaScript(
      `(async () => { try { return await window.__transTest(${JSON.stringify(cfg)}); } catch (e) { return { error: (e && e.stack) || String(e) }; } })()`
    );
    await new Promise(r => setTimeout(r, waitBeforeShot));
    if (outPng) {
      const img = await w.webContents.capturePage();
      fs.writeFileSync(outPng, img.toPNG());
    }
    console.log('TRANSTEST_RESULT:' + JSON.stringify(res));
    if (process.env.EDITROOM_TRANSTEST_OUT) {
      try { fs.writeFileSync(process.env.EDITROOM_TRANSTEST_OUT, JSON.stringify(res, null, 1), 'utf8'); } catch (_) {}
    }
  } catch (e) {
    console.log('TRANSTEST_ERROR:' + ((e && e.stack) || String(e)));
    if (process.env.EDITROOM_TRANSTEST_OUT) {
      try { fs.writeFileSync(process.env.EDITROOM_TRANSTEST_OUT, JSON.stringify({ fatal: (e && e.stack) || String(e) }), 'utf8'); } catch (_) {}
    }
  }
  setTimeout(() => app.exit(0), 250);
}

// ---------------- IPC ----------------

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  packaged: app.isPackaged,
  ffmpeg: FFMPEG,
  ffprobe: FFPROBE,
  userData: app.getPath('userData'),
  videos: (() => { try { return app.getPath('videos'); } catch (_) { return app.getPath('documents'); } })(),
  docs: app.getPath('documents'),
  platform: process.platform,
  asrAvailable: fs.existsSync(path.join(ASR_SRC_DIR, 'whisper-cli.exe')) && fs.existsSync(path.join(ASR_SRC_DIR, 'models', 'ggml-base.bin')),
}));

ipcMain.handle('dialog:importMedia', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '导入媒体',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '所有支持的媒体', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'ts', 'mts', 'mxf', 'mpg', 'mpeg', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'gif'] },
      { name: '视频', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'ts', 'mts', 'mxf', 'mpg', 'mpeg', 'gif'] },
      { name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'] },
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (res.canceled) return [];
  return res.filePaths;
});

ipcMain.handle('media:probe', async (_e, files) => {
  if (!Array.isArray(files) || !files.length) return [];
  return mediaLib.inspectFiles({ ffmpeg: FFMPEG, ffprobe: FFPROBE, cacheDir: CACHE_DIR(), files });
});

ipcMain.handle('media:extractFrame', async (_e, { path: filePath, time, width }) => {
  const out = await mediaLib.extractFrame({ ffmpeg: FFMPEG, cacheDir: CACHE_DIR(), filePath, time, width });
  return mediaLib.inspectFile({ ffmpeg: FFMPEG, ffprobe: FFPROBE, cacheDir: CACHE_DIR(), filePath: out });
});

ipcMain.handle('project:save', async (_e, { json, currentPath, saveAs }) => {
  let target = currentPath;
  if (!target || saveAs) {
    let defaultName = '未命名项目.editroom';
    try { defaultName = (JSON.parse(json).name || '未命名项目').replace(/[\\/:*?"<>|]/g, '_') + '.editroom'; } catch (_) {}
    const res = await dialog.showSaveDialog(win, {
      title: saveAs ? '项目另存为' : '保存项目',
      defaultPath: path.join(app.getPath('documents'), defaultName),
      filters: [{ name: 'Editroom 项目', extensions: ['editroom'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    target = res.filePath;
    if (!/\.editroom$/i.test(target)) target += '.editroom';
  }
  await fs.promises.writeFile(target, json, 'utf8');
  return { path: target };
});

ipcMain.handle('project:open', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '打开项目',
    properties: ['openFile'],
    filters: [{ name: 'Editroom 项目', extensions: ['editroom', 'json'] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const p = res.filePaths[0];
  const json = await fs.promises.readFile(p, 'utf8');
  // 校验
  JSON.parse(json);
  return { path: p, json };
});

ipcMain.handle('export:defaultPath', async (_e, name) => {
  const safe = String(name || '我的视频').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '我的视频';
  let dir;
  try { dir = app.getPath('videos'); } catch (_) { dir = app.getPath('documents'); }
  return path.join(dir, `${safe}.mp4`);
});

ipcMain.handle('export:choosePath', async (_e, defaultPath) => {
  const res = await dialog.showSaveDialog(win, {
    title: '选择导出位置',
    defaultPath: defaultPath || path.join(app.getPath('videos'), '我的视频.mp4'),
    filters: [
      { name: 'MP4 视频', extensions: ['mp4'] },
      { name: 'MOV 视频', extensions: ['mov'] },
    ],
  });
  if (res.canceled || !res.filePath) return null;
  let p = res.filePath;
  if (!/\.(mp4|mov)$/i.test(p)) p += '.mp4';
  return p;
});

ipcMain.handle('export:start', async (_e, payload) => {
  if (activeExport) return { ok: false, error: '已有导出任务正在进行' };
  const { project, options, outputPath, textPngs } = payload || {};
  if (!project || !options || !outputPath) return { ok: false, error: '导出参数不完整' };
  if (!/\.(mp4|mov)$/i.test(outputPath)) return { ok: false, error: '目前支持导出为 MP4 或 MOV 文件' };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'editroom-export-'));
  const pngMap = {};
  let captionsFile = null;
  try {
    if (textPngs && typeof textPngs === 'object') {
      for (const [clipId, dataUrl] of Object.entries(textPngs)) {
        const m = /^data:image\/png;base64,(.+)$/.exec(dataUrl || '');
        if (!m) continue;
        const p = path.join(tmpDir, `${String(clipId).replace(/[^a-zA-Z0-9_-]/g, '')}.png`);
        fs.writeFileSync(p, Buffer.from(m[1], 'base64'));
        pngMap[clipId] = p;
      }
    }
    // 自动字幕：由工程里的转录 + 片段位置实时生成 ASS 并烧录
    if (project && project.captions && project.captions.enabled && !project.captions.hidden) {
      const ass = captionsLib.buildAss(project, Math.round(options.width || project.width || 1920), Math.round(options.height || project.height || 1080));
      if (ass) {
        fs.writeFileSync(path.join(tmpDir, 'captions.ass'), ass, 'utf8');
        captionsFile = 'captions.ass';
      }
    }
  } catch (e) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: '准备文字/字幕图层失败：' + e.message };
  }

  const task = { proc: null, cancelled: false, tmpDir, outputPath };
  activeExport = task;
  const res = await renderLib.runExport({
    ffmpegPath: FFMPEG,
    project,
    opts: options,
    paths: { outputPath, textPngs: pngMap, captionsFile, workDir: captionsFile ? tmpDir : undefined },
    callbacks: {
      onSpawn: (p) => { task.proc = p; if (task.cancelled) { try { p.kill(); } catch (_) {} } },
      onProgress: (p) => { if (!win.isDestroyed()) win.webContents.send('export:progress', p); },
      onLogged: (log) => {
        try {
          const logPath = path.join(app.getPath('userData'), 'last-export.log');
          fs.writeFileSync(logPath, log, 'utf8');
        } catch (_) {}
      },
    },
  }).catch(err => ({ ok: false, error: err.message || String(err) }));
  if (task.cancelled && res.ok) { res.ok = false; res.error = '已取消导出'; }
  if (task.cancelled || !res.ok) {
    // 取消或失败时清掉残缺输出文件
    if (!res.ok && fs.existsSync(outputPath)) { try { fs.unlinkSync(outputPath); } catch (_) {} }
  }
  activeExport = null;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  if (res.ok) { try { res.size = fs.statSync(outputPath).size; } catch (_) {} }
  return res;
});

ipcMain.handle('export:cancel', () => {
  if (!activeExport) return false;
  activeExport.cancelled = true;
  const proc = activeExport.proc || renderLib.runExport.lastProcess;
  if (proc) { try { proc.kill(); } catch (_) {} }
  return true;
});

// ---------------- 自动字幕：本地语音识别 ----------------
ipcMain.handle('asr:transcribe', async (_e, payload) => {
  const { mediaPath, language } = payload || {};
  if (!mediaPath) return { ok: false, error: '缺少媒体路径' };
  if (activeAsr) return { ok: false, error: '正在识别另一个素材，请稍候完成后再试' };
  const task = { proc: null, cancelled: false };
  activeAsr = task;
  const res = await asrLib.transcribe({
    ffmpegPath: FFMPEG, sourceDir: ASR_SRC_DIR, mediaPath, language: language || 'auto',
    onProgress: (p) => { if (win && !win.isDestroyed()) win.webContents.send('asr:progress', Object.assign({ mediaPath }, p)); },
    onSpawn: (p) => { task.proc = p; if (task.cancelled) { try { p.kill(); } catch (_) {} } },
  }).catch(err => ({ ok: false, error: err.message || String(err) }));
  activeAsr = null;
  if (task.cancelled) return { ok: false, error: '已取消识别' };
  return res;
});
ipcMain.handle('asr:cancel', () => {
  if (!activeAsr) return false;
  activeAsr.cancelled = true;
  if (activeAsr.proc) { try { activeAsr.proc.kill(); } catch (_) {} }
  return true;
});

// ---------------- AI 剪辑：音频分析与大模型规划 ----------------
ipcMain.handle('audio:silences', async (_e, { path: filePath, noiseDb, minSilence }) => {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, silences: [], error: '音频文件不存在' };
  return audioLib.detectSilences({ ffmpegPath: FFMPEG, filePath, noiseDb: noiseDb === undefined ? -35 : noiseDb, minSilence: minSilence === undefined ? 0.35 : minSilence });
});
ipcMain.handle('audio:beats', async (_e, { path: filePath, maxSeconds }) => {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, beats: [], error: '音频文件不存在' };
  return audioLib.detectBeats({ ffmpegPath: FFMPEG, filePath, maxSeconds: maxSeconds || 180 });
});
ipcMain.handle('magic:plan', async (_e, payload) => magicLib.requestPlan(payload || {}));

ipcMain.handle('shell:showItem', (_e, p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); return true; });
ipcMain.handle('shell:open', (_e, p) => shell.openPath(p));
ipcMain.handle('clipboard:writeText', (_e, text) => { clipboard.writeText(String(text || '')); return true; });
ipcMain.handle('media:reverseMedia', async (_e, { path: srcPath, duration }) => {
  try {
    if (!srcPath || !fs.existsSync(srcPath)) return { ok: false, error: '源文件不存在' };
    const cacheDir = path.join(app.getPath('userData'), 'cache', 'reversed');
    fs.mkdirSync(cacheDir, { recursive: true });
    const st = fs.statSync(srcPath);
    const key = crypto.createHash('sha1').update(srcPath + '|' + st.size + '|' + Math.round(st.mtimeMs)).digest('hex').slice(0, 20);
    const outPath = path.join(cacheDir, key + '.mp4');
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return { ok: true, path: outPath, cached: true };
    // 探测是否有音频流
    const probe = spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', srcPath], { encoding: 'utf8', windowsHide: true });
    const hasAudio = /\baudio\b/.test((probe && probe.stdout) || '');
    const args = ['-hide_banner', '-y', '-i', srcPath, '-vf', 'reverse'];
    if (hasAudio) args.push('-af', 'areverse');
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p');
    if (hasAudio) args.push('-c:a', 'aac', '-b:a', '160k');
    else args.push('-an');
    args.push('-movflags', '+faststart', outPath);
    const r = spawnSync(FFMPEG, args, { encoding: 'utf8', windowsHide: true, timeout: 180000 });
    if (r.status !== 0 || !fs.existsSync(outPath) || fs.statSync(outPath).size < 1000) {
      try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch (_) {}
      return { ok: false, error: 'ffmpeg 倒放失败：' + String((r.stderr || '').split('\n').slice(-2).join(' ')).slice(0, 240) };
    }
    return { ok: true, path: outPath, cached: false };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
});
ipcMain.handle('media:stat', (_e, p) => {
  try {
    if (!p || !fs.existsSync(p)) return { exists: false };
    const st = fs.statSync(p);
    return { exists: true, size: st.size, mtimeMs: st.mtimeMs, isFile: st.isFile() };
  } catch (e) { return { exists: false, error: String(e.message || e) }; }
});
ipcMain.handle('media:saveCopy', async (_e, { path: srcPath, defaultName }) => {
  try {
    if (!srcPath || !fs.existsSync(srcPath)) return { ok: false, error: '源文件不存在' };
    const ext = path.extname(srcPath);
    const res = await dialog.showSaveDialog(win, {
      title: '保存素材副本',
      defaultPath: path.join(app.getPath('videos'), defaultName || path.basename(srcPath)),
      filters: ext ? [{ name: ext.slice(1).toUpperCase() + ' 文件', extensions: [ext.slice(1)] }, { name: '所有文件', extensions: ['*'] }] : undefined,
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    if (path.resolve(res.filePath).toLowerCase() === path.resolve(srcPath).toLowerCase()) return { ok: false, error: '目标位置和原文件相同，请换个文件名或文件夹' };
    fs.copyFileSync(srcPath, res.filePath);
    return { ok: true, path: res.filePath };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
});
ipcMain.on('window:setTitle', (_e, title) => { if (win) win.setTitle(title ? `${title} — Editroom` : 'Editroom'); });

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { app.quit(); });