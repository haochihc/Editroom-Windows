'use strict';
/**
 * 打包脚本：用 @electron/packager 生成独立可运行的 Windows 目录版
 * 产物：..\..\outputs\Editroom-win32-x64\Editroom.exe（相对本仓库根目录）
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.resolve(ROOT, '..', '..', 'outputs');
const BIN_DIR = path.join(ROOT, 'bin');
const ICON = path.join(ROOT, 'assets', 'icon.ico');

function findElectronZipDir(version) {
  const zipName = `electron-v${version}-win32-x64.zip`;
  const candidates = [
    process.env.ELECTRON_OVERRIDE_DIST_PATH || '',
    path.join(os.homedir(), 'AppData', 'Local', 'electron', 'Cache'),
    path.join(process.env.LOCALAPPDATA || '', 'electron', 'Cache'),
  ].filter(Boolean);
  for (const base of candidates) {
    if (!fs.existsSync(base)) continue;
    const stack = [base];
    while (stack.length) {
      const cur = stack.pop();
      let entries = [];
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
      for (const e of entries) {
        const p = path.join(cur, e.name);
        if (e.isDirectory()) stack.push(p);
        else if (e.name === zipName) return path.dirname(p);
      }
    }
  }
  return null;
}

(async () => {
  const { packager } = await import('@electron/packager');
  const electronVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  for (const f of ['ffmpeg.exe', 'ffprobe.exe']) {
    if (!fs.existsSync(path.join(BIN_DIR, f))) throw new Error('缺少 ' + path.join(BIN_DIR, f));
  }
  const hasIcon = fs.existsSync(ICON);
  if (!hasIcon) console.warn('[build] 未找到图标', ICON, '→ 将使用 Electron 默认图标');

  const zipDir = findElectronZipDir(electronVersion);
  console.log('[build] Electron', electronVersion, '| 本地 zip 目录:', zipDir || '(无，走在线镜像下载)');

  // ---- 准备语音识别运行时（whisper.cpp：可执行文件 + DLL + ggml-base 模型），扁平化到 asr 目录 ----
  const whSrc = path.resolve(ROOT, '..', 'tools', 'whisper');
  const whBin = fs.existsSync(path.join(whSrc, 'whisper-cli.exe')) ? whSrc : path.join(whSrc, 'bin', 'Release');
  const whModel = path.join(whSrc, 'models', 'ggml-base.bin');
  if (!fs.existsSync(path.join(whBin, 'whisper-cli.exe')) || !fs.existsSync(whModel)) {
    throw new Error('缺少语音识别运行时或模型：' + whSrc + '（需要 bin/Release/whisper-cli.exe 与 models/ggml-base.bin）');
  }
  const asrStage = path.resolve(ROOT, '..', 'build', 'asr');
  fs.rmSync(asrStage, { recursive: true, force: true });
  fs.mkdirSync(path.join(asrStage, 'models'), { recursive: true });
  for (const name of fs.readdirSync(whBin)) {
    if (/^whisper-cli\.exe$/i.test(name) || /\.dll$/i.test(name)) {
      fs.copyFileSync(path.join(whBin, name), path.join(asrStage, name));
    }
  }
  fs.copyFileSync(whModel, path.join(asrStage, 'models', 'ggml-base.bin'));
  console.log('[build] ASR 运行时已准备:', asrStage, fs.readdirSync(asrStage).join(', '));

  const opts = {
    dir: ROOT,
    out: OUT,
    name: 'Editroom',
    executableName: 'Editroom',
    appVersion: pkg.version,
    platform: 'win32',
    arch: 'x64',
    icon: ICON,
    asar: true,
    overwrite: true,
    tmpdir: false,
    prune: false,
    electronVersion,
    extraResource: [BIN_DIR, asrStage],
    ignore: [/^\/(node_modules|bin|scripts|dist|test-output|outputs)(\/|$)/, /^\/package-lock\.json$/, /^\/PROJECT_HANDOFF\.md$/, /^\/docs(\/|$)/, /^\/debug\.log$/],
    win32metadata: {
      CompanyName: 'Editroom',
      FileDescription: 'Editroom - 轻量、本地视频剪辑器',
      ProductName: 'Editroom',
      InternalName: 'Editroom',
      OriginalFilename: 'Editroom.exe',
    },
    quiet: false,
  };
  if (zipDir) opts.electronZipDir = zipDir;
  else opts.download = { mirrorOptions: { mirror: 'https://npmmirror.com/mirrors/electron/' } };
  if (!hasIcon) delete opts.icon;

  const t0 = Date.now();
  const outPaths = await packager(opts);
  console.log('[build] 完成，用时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  for (const p of outPaths) console.log('[build] 输出:', p);
  // 把使用说明一并放进产物目录（packager overwrite 会清空旧目录里的非打包文件）
  const guideSrc = path.join(ROOT, 'docs', '使用说明.md');
  if (outPaths[0] && fs.existsSync(guideSrc)) {
    fs.copyFileSync(guideSrc, path.join(outPaths[0], '使用说明.md'));
    console.log('[build] 已复制使用说明 →', path.join(outPaths[0], '使用说明.md'));
  }
})().catch((e) => {
  console.error('[build] 失败:', e && e.stack || e);
  process.exit(1);
});