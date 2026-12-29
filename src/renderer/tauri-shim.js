/* Editroom — Tauri（Rust 壳）桥接层：把原 Electron preload 的 window.api 用 Tauri IPC 实现。
 * 在 Electron 里不会生效（window.__TAURI__ 不存在时直接退出）。
 */
(function () {
  if (!window.__TAURI__ || !window.__TAURI__.core) return;
  const TAURI = window.__TAURI__;
  const invoke = TAURI.core.invoke;
  let mediaBase = '';
  let infoCache = null;

  // 本地媒体 HTTP 服务地址（Rust 启动时监听 127.0.0.1 随机端口），供 video/img/audio 同源外加载
  window.__erFileUrl = function (p) {
    if (!mediaBase || !p) return '';
    return mediaBase + '/f/' + encodeURIComponent(String(p));
  };

  function listenEvent(name, cb) {
    let un = null, dead = false;
    TAURI.event.listen(name, (ev) => { if (!dead) cb(ev.payload); }).then((fn) => {
      if (dead) { try { fn(); } catch (_) {} } else un = fn;
    }).catch(() => {});
    return function () { dead = true; try { if (un) un(); } catch (_) {} };
  }

  window.api = {
    info: async () => {
      if (!infoCache) {
        infoCache = invoke('cmd_info').then((res) => {
          mediaBase = res.mediaBase || '';
          window.__ER_ASR_MODE__ = res.asrMode || 'local';
          window.__ER_VARIANT__ = res.variant || 'offline';
          return res;
        });
      }
      return infoCache;
    },
    importMediaDialog: () => invoke('cmd_import_media_dialog'),
    probeMedia: (paths) => invoke('cmd_media_probe', { files: paths || [] }),
    extractFrame: (filePath, time, width) => invoke('cmd_extract_frame', { payload: { path: filePath, time, width } }),
    saveProject: (json, currentPath, saveAs) => invoke('cmd_save_project', { json, currentPath, saveAs }),
    openProject: () => invoke('cmd_open_project'),
    defaultExportPath: (name) => invoke('cmd_default_export_path', { name }),
    chooseExportPath: (defaultPath) => invoke('cmd_choose_export_path', { defaultPath }),

    // 导出：前端用原 render.js 逻辑算好 ffmpeg 参数，Rust 负责落临时文件 + 跑进程 + 推进度
    startExport: async (payload) => {
      let prepTmp = '';
      try {
        const { project, options, outputPath, textPngs } = payload || {};
        if (!project || !options || !outputPath) return { ok: false, error: '导出参数不完整' };
        if (!/\.(mp4|mov)$/i.test(outputPath)) return { ok: false, error: '目前支持导出为 MP4 或 MOV 文件' };
        const prep = await invoke('cmd_export_prepare', { project, textPngs: textPngs || {} });
        const tmpDir = prep.tmpDir;
        prepTmp = tmpDir;
        const pngMap = prep.pngMap || {};
        let captionsFile = null;
        if (project.captions && project.captions.enabled && !project.captions.hidden && window.EditroomCaptions && window.EditroomCaptions.buildAss) {
          const ass = window.EditroomCaptions.buildAss(project, Math.round(options.width || project.width || 1920), Math.round(options.height || project.height || 1080));
          if (ass) {
            const assPath = tmpDir + '\\captions.ass';
            await invoke('cmd_write_text_file', { path: assPath, text: ass });
            captionsFile = 'captions.ass';
          }
        }
        const existsSet = new Set(prep.existing || []);
        Object.values(pngMap).forEach((p) => existsSet.add(p));
        const built = window.EditroomRenderCore.buildFFmpegArgs(project, options, {
          outputPath,
          textPngs: pngMap,
          captionsFile,
          workDir: captionsFile ? tmpDir : undefined,
          exists: (p) => existsSet.has(p),
        });
        return await invoke('cmd_export_run', {
          args: built.args,
          outputPath,
          duration: built.duration,
          tmpDir,
          workDir: captionsFile ? tmpDir : null,
          filterGraph: built.filterGraph || '',
        });
      } catch (e) {
        if (prepTmp) { try { await invoke('cmd_cleanup_dir', { path: prepTmp }); } catch (_) {} }
        return { ok: false, error: (e && e.message) || String(e) };
      }
    },
    cancelExport: () => invoke('cmd_export_cancel'),
    onExportProgress: (cb) => listenEvent('export:progress', cb),

    transcribe: (payload) => invoke('cmd_asr_transcribe', { payload }),
    cancelTranscribe: () => invoke('cmd_asr_cancel'),
    onAsrProgress: (cb) => listenEvent('asr:progress', cb),
    getAsrConfig: () => invoke('cmd_asr_get_config'),
    setAsrConfig: (cfg) => invoke('cmd_asr_set_config', { config: cfg }),

    detectSilences: (payload) => invoke('cmd_audio_silences', { payload }),
    detectBeats: (payload) => invoke('cmd_audio_beats', { payload }),
    magicPlan: (payload) => invoke('cmd_magic_plan', { payload }),
    showItemInFolder: (p) => invoke('cmd_show_item', { path: p }),
    openPath: (p) => invoke('cmd_open_path', { path: p }),
    writeClipboard: (text) => invoke('cmd_clipboard_write', { text }),
    statMedia: (p) => invoke('cmd_media_stat', { path: p }),
    saveMediaCopy: (p, defaultName) => invoke('cmd_media_save_copy', { path: p, defaultName }),
    reverseMedia: (p, duration) => invoke('cmd_media_reverse', { path: p, duration }),
    getPathForFile: () => '',
    setTitle: (title) => invoke('cmd_set_title', { title }),
  };

  // ---------- 窗口控制按钮（无边框窗口）与拖拽区 ----------
  function installWindowChrome() {
    const top = document.getElementById('topbar');
    if (top) {
      top.setAttribute('data-tauri-drag-region', '');
      top.querySelectorAll('.tb-left, .brand, .brand-logo, .brand-name, .brand-tag, .brand svg, .tb-right').forEach((el) => {
        el.setAttribute('data-tauri-drag-region', '');
      });
      if (!document.getElementById('tauri-win-controls')) {
        const st = document.createElement('style');
        st.textContent = `
          #topbar { padding-right: 140px !important; }
          #tauri-win-controls { position: fixed; top: 0; right: 0; height: 40px; display: flex; z-index: 100000; -webkit-app-region: no-drag; }
          #tauri-win-controls button { width: 46px; height: 40px; border: 0; background: transparent; color: #f2f2f0; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 0; }
          #tauri-win-controls button:hover { background: rgba(255,255,255,0.09); }
          #tauri-win-controls button.close:hover { background: #c42b1c; }
          #tauri-win-controls svg { width: 11px; height: 11px; stroke: currentColor; fill: none; stroke-width: 1.1; }
        `;
        document.head.appendChild(st);
        const box = document.createElement('div');
        box.id = 'tauri-win-controls';
        box.innerHTML = `
          <button id="twMin" title="最小化"><svg viewBox="0 0 11 11"><path d="M1 5.5h9"/></svg></button>
          <button id="twMax" title="最大化 / 还原"><svg viewBox="0 0 11 11"><rect x="1.5" y="1.5" width="8" height="8"/></svg></button>
          <button id="twClose" class="close" title="关闭"><svg viewBox="0 0 11 11"><path d="M1.5 1.5l8 8M9.5 1.5l-8 8"/></svg></button>`;
        document.body.appendChild(box);
        const w = () => (TAURI.window && TAURI.window.getCurrentWindow) ? TAURI.window.getCurrentWindow() : null;
        box.querySelector('#twMin').addEventListener('click', () => { const ww = w(); if (ww) ww.minimize(); else invoke('plugin:window|minimize', { label: 'main' }); });
        box.querySelector('#twMax').addEventListener('click', () => { const ww = w(); if (ww) ww.toggleMaximize(); else invoke('plugin:window|toggle_maximize', { label: 'main' }); });
        box.querySelector('#twClose').addEventListener('click', () => { const ww = w(); if (ww) ww.close(); else invoke('plugin:window|close', { label: 'main' }); });
      }
    }
  }

  // ---------- 系统文件拖入 ----------
  function installDragDrop() {
    const toCss = (pos) => {
      const dpr = window.devicePixelRatio || 1;
      return { x: (pos && pos.x || 0) / dpr, y: (pos && pos.y || 0) / dpr };
    };
    let lastPos = { x: 0, y: 0 };
    const onDrop = (paths, pos) => {
      const p = pos ? toCss(pos) : lastPos;
      if (typeof window.__erHandleDroppedFiles === 'function') window.__erHandleDroppedFiles(paths || [], p.x, p.y);
    };
    try {
      const wv = TAURI.webview && TAURI.webview.getCurrentWebview ? TAURI.webview.getCurrentWebview() : null;
      if (wv && wv.onDragDropEvent) {
        wv.onDragDropEvent((ev) => {
          const p = ev && ev.payload;
          if (!p) return;
          if (p.type === 'over' || p.type === 'enter') { if (p.position) lastPos = toCss(p.position); }
          else if (p.type === 'drop') { onDrop(p.paths, p.position); }
        });
        return;
      }
    } catch (_) {}
    listenEvent('tauri://drag-over', (p) => { if (p && p.position) lastPos = toCss(p.position); });
    listenEvent('tauri://drag-drop', (p) => onDrop(p && p.paths, p && p.position));
  }

  installWindowChrome();
  installDragDrop();
})();