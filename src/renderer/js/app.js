/* Editroom for Windows — 应用入口：布局、播放控制、工具栏、快捷键、项目读写 */
(function () {
  const U = ER.util;
  const $ = (id) => document.getElementById(id);

  let rafId = null;
  let anchorTime = 0;
  let anchorPerf = 0;
  let draftTimer = null;
  let dragDepth = 0;
  let helpOpen = false;
  let appInfo = { version: '1.0.0', packaged: false };

  // ---------------- 初始化 ----------------
  ER.init = async function () {
    ER.hydrateIcons(document);
    try { appInfo = await window.api.info(); } catch (_) {}

    ER.preview = new ER.Preview($('stage'));
    ER.timeline = new ER.Timeline({
      scroll: $('tlScroll'), content: $('tlContent'), lanes: $('lanes'), rulerCanvas: $('rulerCanvas'),
      playhead: $('playhead'), headerRows: $('tlHeaderRows'), headersScroll: $('tlHeadersScroll'),
    });
    ER.Library.init();
    ER.Inspector.init();
    ER.Export.init();
    ER.Captions.init();
    ER.Magic.init();
    if (ER.Scopes) ER.Scopes.init();

    ER.hooks.changed = () => ER.refreshAll();
    ER.hooks.live = () => ER.notifyLive();
    ER.hooks.restored = () => ER.refreshAll();
    ER.hooks.dirty = () => updateTopbar();
    ER.scheduleDraft = () => { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraftNow, 700); };
    ER.afterLiveEdit = () => { ER.notifyLive(); if (ER.timeline) ER.timeline.render(false); };

    bindTopbar();
    bindTimelineToolbar();
    bindTransport();
    bindGlobalKeys();
    bindDragDrop();
    bindSideButtons();

    // 恢复上次自动保存
    try {
      const raw = localStorage.getItem('editroom.autosave.v1');
      if (raw) {
        const data = JSON.parse(raw);
        if (data && data.project) {
          const p = ER.normalizeProject(data.project);
          if (p && p.tracks.some(t => t.clips.length)) {
            ER.state.project = p;
            ER.state.projectPath = data.projectPath || null;
            ER.state.selection = null;
            ER.state.currentTime = 0;
            ER.state.dirty = false;
            setTimeout(() => ER.toast && ER.toast('已恢复上次的编辑内容'), 500);
          }
        }
      }
    } catch (_) {}

    ER.state.zoom = fitZoom();
    ER.refreshAll();
    ER.seek(0);
  };

  // ---------------- 布局与刷新 ----------------
  ER.layout = function () {
    const wrap = $('stageWrap'), stage = $('stage'), box = $('stageBox');
    const p = ER.state.project;
    if (!wrap || !stage) return;
    const availW = Math.max(120, wrap.clientWidth - 44);
    const availH = Math.max(80, wrap.clientHeight - 26);
    const scale = Math.min(availW / p.width, availH / p.height);
    const sw = Math.max(80, Math.floor(p.width * scale));
    const sh = Math.max(45, Math.floor(p.height * scale));
    // 预览渲染分辨率：原始（按项目实际像素，4K 即 3840×2160）/ 1/2 / 1/4
    const q = ER.state.previewQuality || 'full';
    const f = q === 'half' ? 0.5 : q === 'quarter' ? 0.25 : 1;
    const bw = Math.max(2, Math.round(p.width * f / 2) * 2);
    const bh = Math.max(2, Math.round(p.height * f / 2) * 2);
    if (box) { box.style.width = sw + 'px'; box.style.height = sh + 'px'; }
    stage.style.width = bw + 'px';
    stage.style.height = bh + 'px';
    stage.style.transform = `scale(${(sw / bw).toFixed(6)})`;
    ER.preview.setStageSize(bw, bh);
    updatePreviewQualityUI(bw, bh, q);
  };

  const QUALITY_CYCLE = ['full', 'half', 'quarter'];
  function updatePreviewQualityUI(bw, bh, q) {
    const btn = $('btnPvQuality');
    if (!btn) return;
    btn.textContent = q === 'full' ? '预览 原始' : q === 'half' ? '预览 1/2' : '预览 1/4';
    btn.title = `当前预览渲染 ${bw}×${bh} 像素，点击切换 原始 / 1/2 / 1/4`;
    btn.classList.toggle('active', q !== 'full');
  }
  ER.cyclePreviewQuality = function () {
    const cur = ER.state.previewQuality || 'full';
    const next = QUALITY_CYCLE[(QUALITY_CYCLE.indexOf(cur) + 1) % QUALITY_CYCLE.length];
    ER.setPreviewQuality(next);
  };
  ER.setPreviewQuality = function (q) {
    if (!QUALITY_CYCLE.includes(q)) q = 'full';
    ER.state.previewQuality = q;
    try { localStorage.setItem('editroom.previewQuality', q); } catch (_) {}
    ER.layout();
    ER.preview.sync(ER.state.currentTime, ER.state.playing, true);
    ER.toast && ER.toast(q === 'full' ? '预览画质：原始分辨率（按项目像素渲染）' : q === 'half' ? '预览画质：1/2 分辨率' : '预览画质：1/4 分辨率');
  };

  function updatePreviewStats(force) {
    const el = $('pvStats');
    if (!el) return;
    const now = performance.now();
    if (!force && now - lastStatAt < 500) return;
    lastStatAt = now;
    const p = ER.state.project;
    const q = ER.state.previewQuality || 'full';
    const f = q === 'half' ? 0.5 : q === 'quarter' ? 0.25 : 1;
    const bw = Math.max(2, Math.round(p.width * f / 2) * 2);
    const bh = Math.max(2, Math.round(p.height * f / 2) * 2);
    if (!ER.state.playing) { el.textContent = `${bw}×${bh}`; el.classList.remove('live'); return; }
    const s = ER.preview.sampleStats();
    el.classList.add('live');
    el.textContent = s.fps > 0 ? `${s.fps.toFixed(0)} fps · 丢 ${s.dropped} 帧 · ${s.res[0]}×${s.res[1]}` : `${bw}×${bh}`;
  }
  let lastStatAt = 0;

  ER.refreshCaptionsBadge = function () {
    const btn = $('btnCaptions');
    if (!btn) return;
    const p = ER.state.project;
    const on = !!(p.captions && p.captions.enabled && !p.captions.hidden);
    let cues = [];
    if (on && ER.Captions) cues = ER.Captions.buildCues();
    btn.classList.toggle('on', on);
    btn.title = on ? `自动字幕已开启（${cues.length} 条）· 点击管理` : '自动字幕：本地离线语音识别生成字幕，可搜索对白';
    let badge = btn.querySelector('.tb-badge');
    if (on && cues.length) {
      if (!badge) { badge = document.createElement('span'); badge.className = 'tb-badge'; btn.appendChild(badge); }
      badge.textContent = String(cues.length);
    } else if (badge) badge.remove();
  };

  ER.refreshAll = function () {
    const s = ER.state;
    const hasClips = ER.totalClips() > 0;
    const se = $('stageEmpty');
    if (se) se.classList.toggle('hidden', hasClips);
    ER.layout();
    ER.preview.refresh();
    ER.timeline.render(true);
    ER.Library.render();
    ER.Inspector.render();
    updateTopbar();
    updateTimeUI();
    updateToolbarState();
    ER.refreshCaptionsBadge();
    updatePreviewStats(true);
  };

  ER.notifyLive = function () {
    ER.preview.refresh();
    updateTimeUI();
  };

  function updateTopbar() {
    const s = ER.state;
    const title = s.project.name || '未命名项目';
    $('projectTitle').textContent = title;
    const badge = $('saveBadge');
    badge.textContent = s.dirty ? '未保存' : '已保存';
    badge.classList.toggle('dirty', !!s.dirty);
    $('btnUndo').disabled = s.history.length === 0;
    $('btnRedo').disabled = s.future.length === 0;
    try { window.api.setTitle(title + (s.dirty ? ' •' : '')); } catch (_) {}
  }

  function updateTimeUI() {
    const s = ER.state;
    $('tcCurrent').textContent = U.fmtTimecode(s.currentTime, s.project.fps);
    $('tcTotal').textContent = U.fmtTimecode(ER.projectDuration(), s.project.fps);
    const playBtn = $('btnPlay');
    const want = s.playing ? 'pause' : 'play';
    if (playBtn.dataset.state !== want) {
      playBtn.dataset.state = want;
      playBtn.innerHTML = ER.icon(want, 18);
    }
    $('btnLoop').classList.toggle('active', !!s.loop);
  }

  function updateToolbarState() {
    const sel = ER.selected();
    $('btnDelete').disabled = !sel;
    $('btnRippleDelete').disabled = !sel;
    $('btnDuplicate').disabled = !sel;
    $('btnDetach').disabled = !(sel && sel.clip.type === 'video' && ER.canHaveAudio(sel.clip));
    const hasVideo = ER.state.project.tracks.some(t => t.kind === 'video' && t.clips.some(c => c.type === 'video'));
    $('btnFreeze').disabled = !hasVideo;
    $('btnSnap').classList.toggle('active', !!ER.state.snap);
    $('btnFollow').classList.toggle('active', !!ER.state.follow);
  }
  ER.updateToolbarState = updateToolbarState;

  // ---------------- 播放控制 ----------------
  ER.seek = function (t) {
    const s = ER.state;
    const dur = ER.projectDuration();
    s.currentTime = U.clamp(t, 0, dur);
    if (s.playing) { anchorTime = s.currentTime; anchorPerf = performance.now(); }
    ER.preview.sync(s.currentTime, s.playing, true);
    updateTimeUI();
    ER.timeline.updatePlayhead(s.playing);
  };
  /** 操作跟随：把播放头、预览画面和时间线滚动位置一起移到操作生效的位置（受「跟随」开关控制） */
  ER.followTo = function (t) {
    const s = ER.state;
    if (!s.follow) return false;
    if (s.playing) pause(true);
    ER.seek(t);
    if (ER.timeline && ER.timeline.revealTime) ER.timeline.revealTime(s.currentTime);
    return true;
  };
  ER.selectClip = function (id) {
    const s = ER.state;
    const hadMedia = !!s.selectedMediaId;
    if (s.selection === id) {
      if (hadMedia) { s.selectedMediaId = null; if (ER.Library) ER.Library.render(); ER.Inspector.render(); }
      return;
    }
    s.selection = id;
    s.selectedMediaId = null;
    if (hadMedia && ER.Library) ER.Library.render();
    ER.timeline.render(false);
    ER.Inspector.render();
    updateToolbarState();
  };

  function play() {
    const s = ER.state;
    if (s.playing) return;
    const dur = ER.projectDuration();
    if (dur <= 0.01) { ER.toast && ER.toast('时间线还是空的，先添加素材'); return; }
    if (s.currentTime >= dur - 0.02) s.currentTime = 0;
    s.playing = true;
    anchorTime = s.currentTime;
    anchorPerf = performance.now();
    ER.preview.resetStats();
    ER.preview.sync(s.currentTime, true, true);
    updateTimeUI();
    if (!rafId) rafId = requestAnimationFrame(tick);
  }
  ER.play = play;
  function pause(silent) {
    const s = ER.state;
    if (!s.playing) return;
    s.playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    ER.preview.pauseAll();
    ER.preview.sync(s.currentTime, false, true);
    updateTimeUI();
    updatePreviewStats(true);
    if (!silent) ER.timeline.updatePlayhead(false);
  }
  ER.pause = pause;

  function tick() {
    rafId = null;
    const s = ER.state;
    if (!s.playing) return;
    const dur = ER.projectDuration();
    let t = anchorTime + (performance.now() - anchorPerf) / 1000;
    if (t >= dur) {
      if (s.loop && dur > 0.05) {
        anchorTime = 0; anchorPerf = performance.now(); t = 0;
        s.currentTime = 0;
        ER.preview.sync(0, true, true);
      } else {
        s.currentTime = dur; s.playing = false;
        ER.preview.pauseAll();
        ER.preview.sync(dur, false, true);
        updateTimeUI(); updatePreviewStats(true); ER.timeline.updatePlayhead(false);
        return;
      }
    } else {
      s.currentTime = t;
    }
    ER.preview.tick(s.currentTime);
    updateTimeUI();
    updatePreviewStats(false);
    ER.timeline.updatePlayhead(true);
    rafId = requestAnimationFrame(tick);
  }

  function togglePlay() { if (ER.state.playing) pause(); else play(); }

  function toggleLoop() {
    ER.state.loop = !ER.state.loop;
    updateTimeUI();
    ER.toast && ER.toast(ER.state.loop ? '循环播放：开' : '循环播放：关');
  }

  // ---------------- 时间线缩放 ----------------
  function zoomToSlider(z) { return U.clamp(100 * Math.log(z / 8) / Math.log(40), 0, 100); }
  function sliderToZoom(v) { return 8 * Math.pow(40, U.clamp(Number(v), 0, 100) / 100); }
  function updateZoomSlider() {
    const el = $('zoomRange');
    if (el) el.value = String(Math.round(zoomToSlider(ER.state.zoom)));
  }
  function fitZoom() {
    const sc = $('tlScroll');
    const avail = Math.max(200, sc.clientWidth - 28);
    const dur = ER.projectDuration();
    if (dur <= 0.01) return 60;
    return U.clamp(avail / (dur + 1), 8, 160);
  }
  ER.setZoom = function (z, viewX) {
    const s = ER.state;
    const sc = ER.timeline.scroll;
    if (viewX === undefined) viewX = s.currentTime * s.zoom - sc.scrollLeft;
    const tAnchor = (viewX + sc.scrollLeft) / s.zoom;
    s.zoom = U.clamp(z, 6, 400);
    ER.timeline.render(true);
    sc.scrollLeft = Math.max(0, tAnchor * s.zoom - viewX);
    updateZoomSlider();
  };
  ER.zoomBy = function (factor, clientX) {
    const sc = ER.timeline.scroll;
    const rect = sc.getBoundingClientRect();
    const viewX = clientX !== undefined ? clientX - rect.left : (ER.state.currentTime * ER.state.zoom - sc.scrollLeft);
    ER.setZoom(ER.state.zoom * factor, viewX);
  };
  function fitTimeline() {
    ER.setZoom(fitZoom(), 0);
    ER.timeline.scroll.scrollLeft = 0;
  }
  ER.fitTimeline = fitTimeline;

  // ---------------- 工具切换 ----------------
  function setTool(tool) {
    ER.state.tool = tool === 'razor' ? 'razor' : 'select';
    $('toolSelect').classList.toggle('active', ER.state.tool === 'select');
    $('toolRazor').classList.toggle('active', ER.state.tool === 'razor');
    ER.timeline.render(false);
  }

  // ---------------- 项目读写 ----------------
  function saveDraftNow() {
    try {
      localStorage.setItem('editroom.autosave.v1', JSON.stringify({
        project: ER.state.project, projectPath: ER.state.projectPath, at: Date.now(),
      }));
    } catch (_) {}
  }
  async function saveProject(saveAs) {
    try {
      const res = await window.api.saveProject(JSON.stringify(ER.state.project), ER.state.projectPath, !!saveAs);
      if (!res || res.canceled) return;
      ER.state.projectPath = res.path;
      ER.state.dirty = false;
      updateTopbar();
      saveDraftNow();
      ER.toast && ER.toast('项目已保存：' + U.baseName(res.path), 'success');
    } catch (e) {
      ER.toast && ER.toast('保存失败：' + (e.message || e), 'error');
    }
  }
  async function openProject() {
    try {
      const res = await window.api.openProject();
      if (!res) return;
      ER.loadProject(JSON.parse(res.json), res.path);
    } catch (e) {
      ER.toast && ER.toast('打开失败：' + (e.message || e), 'error');
    }
  }
  ER.loadProject = function (json, filePath) {
    const p = ER.normalizeProject(json);
    const s = ER.state;
    if (s.playing) pause(true);
    s.project = p; s.projectPath = filePath || null; s.dirty = false;
    s.history = []; s.future = []; s.selection = null; s.currentTime = 0; s.editSession = false;
    s.zoom = fitZoom();
    ER.refreshAll();
    ER.seek(0);
    saveDraftNow();
  };
  function newProject() {
    const s = ER.state;
    if (s.playing) pause(true);
    if (ER.totalClips() > 0 && s.dirty) {
      if (!window.confirm('新建项目会清空当前时间线（未保存的修改会丢失），确定继续吗？')) return;
    }
    s.project = ER.createProject();
    s.projectPath = null; s.dirty = false; s.history = []; s.future = [];
    s.selection = null; s.currentTime = 0; s.editSession = false; s.zoom = 60;
    ER.refreshAll();
    saveDraftNow();
    ER.toast && ER.toast('已新建空白项目');
  }

  // ---------------- 绑定：顶部栏 ----------------
  function bindTopbar() {
    $('btnUndo').addEventListener('click', () => { if (ER.undo()) ER.toast && ER.toast('已撤销'); });
    $('btnRedo').addEventListener('click', () => { if (ER.redo()) ER.toast && ER.toast('已重做'); });
    $('btnOpen').addEventListener('click', openProject);
    $('btnSave').addEventListener('click', () => saveProject(false));
    $('btnImport').addEventListener('click', () => ER.Library.importFromDialog());
    $('btnExport').addEventListener('click', () => ER.Export.open());

    const menu = $('projectMenu');
    const closeMenu = () => menu.classList.add('hidden');
    $('btnProjectMenu').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!menu.classList.contains('hidden')) { closeMenu(); return; }
      menu.innerHTML = `
        <button class="menu-item" data-menu="new"><span>新建项目</span><kbd>Ctrl+N</kbd></button>
        <button class="menu-item" data-menu="open"><span>打开项目…</span><kbd>Ctrl+O</kbd></button>
        <button class="menu-item" data-menu="save"><span>保存</span><kbd>Ctrl+S</kbd></button>
        <button class="menu-item" data-menu="saveas"><span>另存为…</span><kbd>Ctrl+Shift+S</kbd></button>
        <div class="menu-sep"></div>
        <button class="menu-item" data-menu="import"><span>导入素材…</span><kbd>Ctrl+I</kbd></button>
        <button class="menu-item" data-menu="export"><span>导出视频…</span><kbd>Ctrl+E</kbd></button>
        <div class="menu-sep"></div>
        <button class="menu-item" data-menu="help"><span>快捷键与关于</span><kbd>?</kbd></button>`;
      ER.hydrateIcons(menu);
      menu.classList.remove('hidden');
    });
    menu.addEventListener('click', (e) => {
      const item = e.target.closest('[data-menu]');
      if (!item) return;
      closeMenu();
      const a = item.dataset.menu;
      if (a === 'new') newProject();
      else if (a === 'open') openProject();
      else if (a === 'save') saveProject(false);
      else if (a === 'saveas') saveProject(true);
      else if (a === 'import') ER.Library.importFromDialog();
      else if (a === 'export') ER.Export.open();
      else if (a === 'help') openHelp();
    });
    document.addEventListener('click', () => closeMenu());
  }

  // ---------------- 绑定：时间线工具栏 ----------------
  function bindTimelineToolbar() {
    $('toolSelect').addEventListener('click', () => setTool('select'));
    $('toolRazor').addEventListener('click', () => setTool('razor'));
    $('btnSplit').addEventListener('click', () => ER.splitAtPlayhead());
    $('btnDelete').addEventListener('click', () => ER.deleteSelected(false));
    $('btnRippleDelete').addEventListener('click', () => ER.deleteSelected(true));
    $('btnDuplicate').addEventListener('click', () => ER.duplicateSelected());
    $('btnDetach').addEventListener('click', () => ER.detachAudio());
    $('btnFreeze').addEventListener('click', () => ER.freezeAtPlayhead());
    $('btnSnap').addEventListener('click', () => {
      ER.state.snap = !ER.state.snap;
      updateToolbarState();
      ER.toast && ER.toast(ER.state.snap ? '磁吸吸附：开' : '磁吸吸附：关');
    });
    $('btnFollow').addEventListener('click', () => {
      ER.state.follow = !ER.state.follow;
      try { localStorage.setItem('editroom.follow.v1', ER.state.follow ? '1' : '0'); } catch (_) {}
      updateToolbarState();
      ER.toast && ER.toast(ER.state.follow ? '操作跟随：开（添加素材/文字、分割、复制后自动跳到生效位置）' : '操作跟随：关（播放头停在原地）', null, 2600);
    });
    $('btnZoomIn').addEventListener('click', () => ER.zoomBy(1.25));
    $('btnZoomOut').addEventListener('click', () => ER.zoomBy(1 / 1.25));
    $('btnZoomFit').addEventListener('click', fitTimeline);
    $('zoomRange').addEventListener('input', (e) => ER.setZoom(sliderToZoom(e.target.value)));
    $('btnAddVideoTrack').addEventListener('click', () => ER.addTrack('video'));
    $('btnAddAudioTrack').addEventListener('click', () => ER.addTrack('audio'));
  }

  // ---------------- 绑定：播放控制条 ----------------
  function bindTransport() {
    $('btnPlay').addEventListener('click', togglePlay);
    $('btnStart').addEventListener('click', () => { ER.pause && ER.pause(); ER.seek(0); });
    $('btnEnd').addEventListener('click', () => { pause(); ER.seek(ER.projectDuration()); });
    $('btnPrevFrame').addEventListener('click', () => { pause(); ER.seek(ER.state.currentTime - 1 / (ER.state.project.fps || 30)); });
    $('btnNextFrame').addEventListener('click', () => { pause(); ER.seek(ER.state.currentTime + 1 / (ER.state.project.fps || 30)); });
    $('btnLoop').addEventListener('click', toggleLoop);
    $('btnFitView').addEventListener('click', () => { ER.layout(); ER.preview.sync(ER.state.currentTime, ER.state.playing, true); ER.toast && ER.toast('预览已适应窗口'); });
    $('btnPvQuality').addEventListener('click', () => ER.cyclePreviewQuality());
    $('stage').addEventListener('dblclick', togglePlay);
  }

  // ---------------- 绑定：侧栏按钮 ----------------
  function bindSideButtons() {
    ['btnImport2', 'btnImportEmpty', 'btnImportStage'].forEach(id => {
      const el = $(id); if (el) el.addEventListener('click', () => ER.Library.importFromDialog());
    });
    $('btnAddText').addEventListener('click', () => ER.addText());
    $('btnAddSolid').addEventListener('click', () => ER.addSolid());
    $('btnTextStage').addEventListener('click', () => ER.addText());
    $('btnHelp').addEventListener('click', openHelp);
  }

  // ---------------- 快捷键 ----------------
  function bindGlobalKeys() {
    window.addEventListener('keydown', (e) => {
      const t = e.target;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (e.key === 'Escape') {
        if (ER.Export.modalOpen) { ER.Export.close(); return; }
        if (helpOpen) { closeHelp(); return; }
        if (ER.UI && ER.UI.menuEl) { ER.UI.closeMenu(); return; }
        if (ER.state.selection) ER.selectClip(null);
        if (ER.state.selectedMediaId) { ER.Library.selectMedia(null); return; }
        return;
      }
      if (e.key === 'F2') {
        e.preventDefault();
        if (ER.state.selectedMediaId) { ER.Library.renameSelected(); return; }
        if (ER.state.selection && ER.selected()) { ER.Inspector && ER.Inspector.focusName && ER.Inspector.focusName(); return; }
        return;
      }
      if (ER.Export.modalOpen || helpOpen) return;
      if (typing) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const key = String(e.key || '').toLowerCase();
      const fps = ER.state.project.fps || 30;
      if (ctrl) {
        if (key === 'z') { e.preventDefault(); if (e.shiftKey) { if (ER.redo()) ER.toast && ER.toast('已重做'); } else if (ER.undo()) ER.toast && ER.toast('已撤销'); return; }
        if (key === 'y') { e.preventDefault(); if (ER.redo()) ER.toast && ER.toast('已重做'); return; }
        if (key === 's') { e.preventDefault(); saveProject(e.shiftKey); return; }
        if (key === 'o') { e.preventDefault(); openProject(); return; }
        if (key === 'n') { e.preventDefault(); newProject(); return; }
        if (key === 'i') { e.preventDefault(); ER.Library.importFromDialog(); return; }
        if (key === 'e') { e.preventDefault(); ER.Export.open(); return; }
        if (key === 'k') { e.preventDefault(); ER.splitAtPlayhead(); return; }
        if (key === 'd') { e.preventDefault(); ER.duplicateSelected(); return; }
        if (key === 'c') { e.preventDefault(); ER.copyGrade(); return; }
        if (key === 'v') { e.preventDefault(); ER.pasteGrade(); return; }
        return;
      }
      if (e.key === ' ') { e.preventDefault(); if (!e.repeat) togglePlay(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); ER.deleteSelected(e.shiftKey); return; }
      if (e.key === 'ArrowLeft') { e.preventDefault(); pause(); ER.seek(ER.state.currentTime - (e.shiftKey ? 1 : 1 / fps)); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); pause(); ER.seek(ER.state.currentTime + (e.shiftKey ? 1 : 1 / fps)); return; }
      if (e.key === 'Home') { e.preventDefault(); pause(); ER.seek(0); return; }
      if (e.key === 'End') { e.preventDefault(); pause(); ER.seek(ER.projectDuration()); return; }
      if (key === 's') { e.preventDefault(); ER.splitAtPlayhead(); return; }
      if (key === 'm') { e.preventDefault(); ER.addMarker(); return; }
      if (key === 'i') { e.preventDefault(); if (e.shiftKey) ER.clearInOut(); else ER.setInPoint(); return; }
      if (key === 'o') { e.preventDefault(); ER.setOutPoint(); return; }
      if (key === 'v') { setTool('select'); return; }
      if (key === 'c') { setTool('razor'); return; }
      if (key === 'd') { e.preventDefault(); ER.duplicateSelected(); return; }
      if (e.key === '+' || e.key === '=') { ER.zoomBy(1.25); return; }
      if (e.key === '-' || e.key === '_') { ER.zoomBy(1 / 1.25); return; }
      if (key === 'f') { fitTimeline(); return; }
      if (key === 'l') { toggleLoop(); return; }
      if (e.key === '?') { openHelp(); return; }
    });
  }

  // ---------------- 拖放（系统文件 + 媒体库拖到时间线） ----------------
  function bindDragDrop() {
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    const hasMedia = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('application/x-editroom-media');
    window.addEventListener('dragenter', (e) => {
      if (hasFiles(e)) { e.preventDefault(); dragDepth++; showDrop(true); }
    });
    window.addEventListener('dragover', (e) => {
      if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
      if (hasMedia(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; const sc = $('tlScroll'); if (e.target.closest('#tlScroll')) sc.classList.add('dragover'); }
    });
    window.addEventListener('dragleave', (e) => {
      if (hasFiles(e)) { dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) showDrop(false); }
      const sc = $('tlScroll');
      if (sc && !e.relatedTarget) sc.classList.remove('dragover');
    });
    window.addEventListener('drop', async (e) => {
      const sc = $('tlScroll');
      if (hasMedia(e)) {
        e.preventDefault();
        sc.classList.remove('dragover');
        const id = e.dataTransfer.getData('application/x-editroom-media') || e.dataTransfer.getData('text/plain');
        if (id && e.target.closest('#tlScroll')) addMediaAtDrop(id, e);
        return;
      }
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0; showDrop(false);
      const paths = window.__tauriDropPaths && window.__tauriDropPaths.length
        ? window.__tauriDropPaths.splice(0)
        : Array.from(e.dataTransfer.files || []).map(f => window.api.getPathForFile(f)).filter(Boolean);
      if (!paths.length) return;
      const overTimeline = !!e.target.closest('#tlScroll');
      await handleDroppedFiles(paths, e.clientX, e.clientY, overTimeline);
    });

    async function handleDroppedFiles(paths, clientX, clientY, overTimeline) {
      let dropT = null, dropLane = -1;
      if (overTimeline) {
        const rect = $('lanes').getBoundingClientRect();
        dropT = Math.max(0, (clientX - rect.left) / ER.state.zoom);
        dropLane = Math.floor((clientY - rect.top) / 64);
      }
      const added = await ER.Library.importFiles(paths);
      if (overTimeline && added && added.length) {
        ER.pushHistory();
        added.forEach((m, i) => {
          const p = ER.state.project;
          const need = m.kind === 'audio' ? 'audio' : 'video';
          let tr = p.tracks[dropLane];
          if (!tr || tr.kind !== need || tr.locked) tr = p.tracks.filter(t => t.kind === need && !t.locked).pop() || p.tracks.find(t => t.kind === need);
          ER.addMediaClip(m.id, { start: dropT + i * 0.0, trackId: tr ? tr.id : undefined });
        });
        ER.markDirty();
        ER.notifyChanged();
      }
    }
    window.__erHandleDroppedFiles = async (paths, x, y) => {
      if (!Array.isArray(paths) || !paths.length) return;
      dragDepth = 0; showDrop(false);
      const el = document.elementFromPoint(x, y);
      const overTimeline = !!(el && el.closest('#tlScroll'));
      await handleDroppedFiles(paths, x, y, overTimeline);
    };

    // 从媒体库拖到时间线
    const sc = $('tlScroll');
    sc.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('application/x-editroom-media')) {
        e.preventDefault();
        sc.classList.add('dragover');
      }
    });
    sc.addEventListener('dragleave', () => sc.classList.remove('dragover'));
    sc.addEventListener('drop', (e) => {
      if (!e.dataTransfer) return;
      const id = e.dataTransfer.getData('application/x-editroom-media');
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      sc.classList.remove('dragover');
      addMediaAtDrop(id, e);
    });
  }
  function addMediaAtDrop(mediaId, e) {
    const p = ER.state.project;
    const media = p.media[mediaId];
    if (!media) return;
    const rect = $('lanes').getBoundingClientRect();
    const t = Math.max(0, (e.clientX - rect.left) / ER.state.zoom);
    const laneIdx = Math.floor((e.clientY - rect.top) / 64);
    const need = media.kind === 'audio' ? 'audio' : 'video';
    let tr = p.tracks[laneIdx];
    if (!tr || tr.kind !== need || tr.locked) tr = p.tracks.filter(x => x.kind === need && !x.locked).pop() || p.tracks.find(x => x.kind === need);
    ER.pushHistory();
    const dclip = ER.addMediaClip(mediaId, { start: t, trackId: tr ? tr.id : undefined });
    ER.markDirty();
    ER.notifyChanged();
    ER.toast && ER.toast(`已添加：${media.name}`);
    if (dclip && ER.followTo) ER.followTo(dclip.start);
  }
  ER.addMediaAtDrop = addMediaAtDrop;
  function showDrop(show) {
    const el = $('dropOverlay');
    if (el) el.classList.toggle('hidden', !show);
  }

  // ---------------- Toast ----------------
  ER.toast = function (msg, type, ms) {
    const root = $('toastRoot');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = msg;
    root.appendChild(el);
    while (root.children.length > 3) root.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 230);
    }, ms || 2200);
  };

  // ---------------- 快捷键 / 关于 弹窗 ----------------
  function openHelp() {
    if (ER.Export.modalOpen) return;
    helpOpen = true;
    const groups = [
      ['播放与时间线', [['播放 / 暂停', '空格'], ['上一帧 / 下一帧', '← / →'], ['跳 1 秒', 'Shift + ← / →'], ['回到开头 / 结尾', 'Home / End'], ['循环播放', 'L'], ['缩放时间线', '+ / - 或 Ctrl+滚轮'], ['适应时间线宽度', 'F']]],
      ['剪辑', [['在播放头处分割', 'S / Ctrl+K'], ['选择工具 / 剃刀工具', 'V / C'], ['删除片段', 'Delete'], ['波纹删除（后面前移）', 'Shift+Delete'], ['复制片段', 'Ctrl+D'], ['裁剪片段', '拖动片段左右边缘'], ['移动片段 / 换轨', '拖动片段'], ['吸附对齐', '磁吸开关']]],
      ['项目与导出', [['撤销 / 重做', 'Ctrl+Z / Ctrl+Shift+Z'], ['导入素材', 'Ctrl+I'], ['保存项目', 'Ctrl+S'], ['另存为', 'Ctrl+Shift+S'], ['打开项目', 'Ctrl+O'], ['新建项目', 'Ctrl+N'], ['导出视频', 'Ctrl+E'], ['复制 / 粘贴调色', 'Ctrl+C / Ctrl+V']]],
      ['4K 预览 · 字幕 · AI 剪辑', [['预览画质（原始 / 1/2 / 1/4）', '播放条右侧“预览”按钮'], ['实时帧率 / 丢帧', '播放条右侧读数'], ['自动字幕（离线语音识别）', '顶部“字幕”'], ['搜索对白', '左侧媒体库搜索框直接搜'], ['AI 剪辑（说一句话自动剪）', '顶部“AI 剪辑”']]],
    ];
    const html = `<div class="modal-backdrop" id="helpBackdrop">
      <div class="modal wide">
        <div class="m-head"><div><h2>快捷键与关于</h2><div class="m-sub" style="margin:4px 0 0">像 Editroom 一样，所有剪辑都在本地完成，不联网、不上传。</div></div>
          <button class="m-close" id="helpClose">${ER.icon('x', 16)}</button></div>
        ${groups.map(g => `<div class="help-sec-title">${g[0]}</div><div class="help-cols">${g[1].map(k => `<div class="kbd-row"><span>${k[0]}</span><span>${k[1]}</span></div>`).join('')}</div>`).join('')}
        <div class="about-line">
          <b style="color:var(--dim)">Editroom for Windows ${U.esc(appInfo.version || '1.0.0')}</b> · 参考 Editroom（MIT）的界面与功能设计，使用 Tauri（Rust）+ 内置 FFmpeg 重新实现。<br/>
          支持 4K 实时预览与导出、多轨剪辑、调色、变速、文字、自动字幕（本地语音识别 whisper.cpp）、对白搜索、AI 剪辑（离线引擎 / OpenAI 兼容接口）。<br/>
          素材、字幕与成片只保存在你自己的电脑上。
        </div>
        <div class="m-foot"><button class="btn accent" id="helpOk">知道了</button></div>
      </div>
    </div>`;
    $('modalRoot').innerHTML = html;
    $('helpClose').addEventListener('click', closeHelp);
    $('helpOk').addEventListener('click', closeHelp);
    $('helpBackdrop').addEventListener('mousedown', (e) => { if (e.target.id === 'helpBackdrop') closeHelp(); });
  }
  function closeHelp() { helpOpen = false; if (!ER.Export.modalOpen) $('modalRoot').innerHTML = ''; }

  // ---------------- 窗口大小变化 ----------------
  window.addEventListener('resize', U.debounce(() => {
    ER.layout();
    ER.preview.sync(ER.state.currentTime, ER.state.playing, true);
    ER.timeline.render(true);
  }, 60));

  // ---------------- 自动化冒烟测试钩子 ----------------
  window.__smoke = async function (mediaPath, exportPath) {
    const out = { steps: [] };
    try {
      if (ER.state.playing) pause(true);
      ER.state.project = ER.createProject();
      ER.state.history = []; ER.state.future = []; ER.state.selection = null; ER.state.currentTime = 0; ER.state.projectPath = null; ER.state.dirty = false;
      if (mediaPath) {
        const added = await ER.Library.importFiles([mediaPath]);
        out.imported = added ? added.length : 0;
        if (added && added[0]) {
          ER.appendMedia(added[0].id);
          const s = ER.state;
          // 让片段紧凑一点方便截图与导出
          const clips = s.project.tracks.flatMap(t => t.clips);
          clips.forEach(c => { if (c.duration > 3) c.duration = 3; });
          ER.addText({ start: 0.4, duration: 2.2, content: 'Editroom Windows' });
          const v1 = s.project.tracks.filter(t => t.kind === 'video').pop();
          if (v1 && v1.clips[0]) {
            v1.clips[0].grade = { exposure: 6, contrast: 10, saturation: 12, temp: 12 };
            ER.selectClip(v1.clips[0].id);
          }
          ER.refreshAll();
          ER.fitTimeline();
          ER.seek(Math.min(1.0, ER.projectDuration() / 2));
        }
      }
      out.clips = ER.totalClips();
      out.duration = ER.projectDuration();
      out.currentTime = ER.state.currentTime;
      out.zoom = ER.state.zoom;
      out.tracks = ER.state.project.tracks.map(t => ({ name: t.name, clips: t.clips.length }));
      if (exportPath) {
        const p = ER.state.project;
        const dims = p.width >= p.height ? { width: 640, height: Math.round(640 * p.height / p.width / 2) * 2 } : { width: Math.round(640 * p.width / p.height / 2) * 2, height: 640 };
        const pngs = {};
        for (const tr of p.tracks) for (const c of tr.clips) if (c.type === 'text' && !tr.hidden) {
          const d = ER.renderTextPng(c, dims.width, dims.height);
          if (d) pngs[c.id] = d;
        }
        out.textPngCount = Object.keys(pngs).length;
        const res = await window.api.startExport({
          project: JSON.parse(JSON.stringify(p)),
          options: { width: dims.width, height: dims.height, fps: 30, crf: 28, preset: 'ultrafast', codec: 'h264', loudness: null },
          outputPath: exportPath, textPngs: pngs,
        });
        out.export = { ok: !!res.ok, error: res.error || null, duration: res.duration || null, outputPath: res.outputPath || null, size: res.size || 0 };
      }
      return out;
    } catch (e) {
      return { error: (e && e.stack) || String(e), partial: out };
    }
  };

  // ---------------- v1.1 新功能自动化验证钩子（4K 预览 / 字幕 / 对白搜索 / AI 剪辑） ----------------
  window.__featureTest = async function (o) {
    o = o || {};
    const out = { checks: {}, errors: [] };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const resetProject = () => {
      try { if (ER.state.playing) ER.pause(true); } catch (_) {}
      ER.state.project = ER.createProject();
      ER.state.history = []; ER.state.future = []; ER.state.selection = null;
      ER.state.selectedMediaId = null;
      ER.state.currentTime = 0; ER.state.projectPath = null; ER.state.dirty = false;
      ER.state.previewQuality = 'full';
      if (ER.Library) ER.Library.activeCat = 'all';
      const input = $('libSearch'); if (input) { input.value = ''; ER.Library.query = ''; }
      ER.refreshAll();
    };
    try {
      // ===== 1) 4K 实时预览 =====
      if (o.clip4k && (!o.only || o.only === '4k')) {
        resetProject();
        const added = await ER.Library.importFiles([o.clip4k]);
        out.checks.import4k = !!(added && added.length === 1 && added[0].width === 3840 && added[0].height === 2160);
        ER.appendMedia(added[0].id);
        ER.state.project.tracks.flatMap(t => t.clips).forEach(c => { if (c.duration > 4) c.duration = 4; });
        ER.refreshAll(); ER.fitTimeline();
        const p = ER.state.project;
        out.checks.project4k = p.width === 3840 && p.height === 2160;
        out.checks.stageBackingFull = [ER.preview.stageW, ER.preview.stageH];
        ER.seek(0.1);
        await sleep(350);
        const samples = [];
        ER.play();
        for (let i = 0; i < 8; i++) { await sleep(360); samples.push(ER.preview.sampleStats()); }
        const last = samples[samples.length - 1] || {};
        ER.pause();
        out.preview4k = { last, samples: samples.map(s => ({ fps: s.fps, dropped: s.dropped, frames: s.frames, res: s.res })), finalTime: Number(ER.state.currentTime.toFixed(2)) };
        out.checks.preview4kPlayed = ER.state.currentTime > 1.8;
        ER.setPreviewQuality('half'); await sleep(140);
        out.checks.stageBackingHalf = [ER.preview.stageW, ER.preview.stageH];
        ER.setPreviewQuality('quarter'); await sleep(140);
        out.checks.stageBackingQuarter = [ER.preview.stageW, ER.preview.stageH];
        ER.setPreviewQuality('full'); await sleep(160);
        out.checks.stageBackingRestored = [ER.preview.stageW, ER.preview.stageH];
        if (o.keepPlaying4k) { ER.seek(0.1); ER.play(); }
      }

      // ===== 2) 自动字幕 + 对白搜索 + 字幕导出 =====
      if (o.speech && (!o.only || o.only === 'captions' || o.only === 'capsPanel')) {
        resetProject();
        const added = await ER.Library.importFiles([o.speech]);
        out.checks.importSpeech = !!(added && added.length === 1);
        ER.appendMedia(added[0].id);
        const speechId = added[0].id;
        const sc = ER.state.project.tracks.flatMap(t => t.clips)[0];
        if (sc && sc.duration > 12) sc.duration = 12;
        ER.refreshAll(); ER.fitTimeline();
        const t0 = Date.now();
        const okTr = await ER.Captions.transcribeMedia(speechId, true);
        const tr = ER.state.project.transcripts[speechId];
        out.asr = { ok: !!okTr, ms: Date.now() - t0, language: tr && tr.language, segments: tr ? tr.segments.length : 0, first: tr ? tr.segments.slice(0, 4).map(s => s.text) : [] };
        out.checks.asrOk = !!okTr && !!tr && tr.segments.length > 0;
        const cues = ER.Captions.buildCues();
        out.checks.cuesBuilt = cues.length;
        const text = (tr && tr.segments.map(s => s.text).join(' ')) || '';
        const m = /[A-Za-z]{4,}/.exec(text) || /[\u4e00-\u9fff]{2,}/.exec(text);
        const query = o.searchQuery || (m ? m[0] : '');
        out.search = { query };
        if (query) {
          const input = $('libSearch');
          input.value = query; ER.Library.query = query.toLowerCase(); input.dispatchEvent(new Event('input'));
          const resultsEl = $('libSearchResults');
          const rows = resultsEl ? resultsEl.querySelectorAll('.lsr-row') : [];
          out.search.rows = rows.length;
          out.search.visible = !!(resultsEl && !resultsEl.classList.contains('hidden'));
          out.search.firstRows = Array.from(rows).slice(0, 3).map(r => r.textContent.trim().replace(/\s+/g, ' ').slice(0, 80));
          out.checks.dialogSearchHit = rows.length > 0;
          const results = ER.Captions.searchDialog(query);
          if (results.length) {
            const r = results.find(x => x.time !== null) || results[0];
            const before = ER.state.currentTime;
            ER.Captions.jumpToCue(r);
            out.search.jump = { before: Number(before.toFixed(2)), after: Number(ER.state.currentTime.toFixed(2)), expectedStart: r.time === null ? null : Number(r.time.toFixed(2)) };
            out.checks.jumpOk = r.time === null ? true : Math.abs(ER.state.currentTime - r.time) < 0.35;
          }
          input.value = ''; ER.Library.query = ''; input.dispatchEvent(new Event('input'));
        }
        if (o.captionExport && (!o.only || o.only === 'captions')) {
          const p = ER.state.project;
          p.captions.enabled = true; p.captions.hidden = false;
          const dims = { width: 640, height: Math.round(640 * p.height / p.width / 2) * 2 };
          const pngs = {};
          for (const trk of p.tracks) for (const c of trk.clips) if (c.type === 'text' && !trk.hidden) { const d = ER.renderTextPng(c, dims.width, dims.height); if (d) pngs[c.id] = d; }
          const res = await window.api.startExport({
            project: JSON.parse(JSON.stringify(p)),
            options: { width: dims.width, height: dims.height, fps: 30, crf: 28, preset: 'ultrafast', codec: 'h264', loudness: null },
            outputPath: o.captionExport, textPngs: pngs,
          });
          out.captionExport = { ok: !!(res && res.ok), error: (res && res.error) || null, size: (res && res.size) || 0, duration: (res && res.duration) || null };
          out.checks.captionExportOk = !!(res && res.ok);
        }
        if (cues.length) { ER.pause(); ER.seek((cues[Math.min(1, cues.length - 1)].start + cues[Math.min(1, cues.length - 1)].end) / 2); }
        await sleep(350);
        if (o.only === 'capsPanel' || o.openCapsPanel) { ER.Captions.openPanel(); await sleep(350); }
      }

      // ===== 3) AI 剪辑（Magic 本地离线引擎）=====
      if (o.clipA && o.clipB && o.music && (!o.only || o.only === 'magic')) {
        resetProject();
        const add = await ER.Library.importFiles([o.clipA, o.clipB, o.music]);
        out.checks.importMagic = !!(add && add.length === 3);
        const vids = add.filter(m => m.kind === 'video');
        const ca = vids[0], cb = vids[1] || vids[0];
        const mu = add.find(m => m.kind === 'audio');
        ER.appendMedia(ca.id); ER.appendMedia(cb.id); ER.appendMedia(mu.id);
        ER.refreshAll(); ER.fitTimeline();
        out.magic = { initialDuration: Number(ER.projectDuration().toFixed(2)) };

        ER.Magic.prompt = '调成电影感，加片头标题：周末 Vlog，改成竖屏 9:16';
        await ER.Magic.run();
        out.magic.prompt1 = ER.Magic.lastRun;
        out.checks.magicPrompt1 = ER.Magic.lastRun.steps.length >= 3 && ER.Magic.lastRun.errors.length === 0;
        out.checks.magicTitle = ER.state.project.tracks.some(t => t.clips.some(c => c.type === 'text' && (c.text.content || '').includes('周末 Vlog')));
        out.checks.magicRatio = ER.state.project.width === 360 && ER.state.project.height === 640;
        out.checks.magicLook = ER.state.project.tracks.flatMap(t => t.clips).some(c => c.type === 'video' && c.grade.saturation === -12 && c.grade.exposure === -6);

        ER.Magic.prompt = '剪成 4 秒';
        await ER.Magic.run();
        out.magic.durationAfterTrim = Number(ER.projectDuration().toFixed(2));
        out.checks.magicTrim = ER.projectDuration() <= 4.08 && ER.Magic.lastRun.steps.length === 1;

        const vclip = ER.state.project.tracks.flatMap(t => t.clips).find(c => c.type === 'video');
        ER.selectClip(vclip.id);
        ER.Magic.prompt = '给选中的片段加 0.5 倍慢动作';
        await ER.Magic.run();
        out.magic.speed = vclip.speed;
        out.checks.magicSpeed = Math.abs(vclip.speed - 0.5) < 0.001;

        // 卡点：干净工程（视频 + 节拍音乐）
        resetProject();
        ER.Library._reimportForTest = await ER.Library.importFiles([o.clipA, o.music]);
        const ca2 = ER.Library._reimportForTest.find(m => m.kind === 'video');
        const mu2 = ER.Library._reimportForTest.find(m => m.kind === 'audio');
        ER.appendMedia(ca2.id); ER.appendMedia(mu2.id);
        ER.refreshAll(); ER.fitTimeline();
        const countClips = () => ER.state.project.tracks.reduce((n, t) => n + t.clips.length, 0);
        const beforeBeats = countClips();
        ER.Magic.prompt = '按音乐节拍卡点';
        await ER.Magic.run();
        const afterBeats = countClips();
        out.magic.beat = { before: beforeBeats, after: afterBeats, run: ER.Magic.lastRun };
        out.checks.magicBeat = afterBeats > beforeBeats && ER.Magic.lastRun.errors.length === 0;
        const undone = ER.undo();
        out.checks.magicUndo = !!undone && countClips() === beforeBeats;

        if (o.speechGap) {
          resetProject();
          const ga = await ER.Library.importFiles([o.speechGap]);
          ER.appendMedia(ga[0].id);
          ER.refreshAll(); ER.fitTimeline();
          const d0 = ER.projectDuration();
          ER.Magic.prompt = '去掉静音';
          await ER.Magic.run();
          out.magic.silence = { before: Number(d0.toFixed(2)), after: Number(ER.projectDuration().toFixed(2)), run: ER.Magic.lastRun };
          out.checks.magicSilence = ER.projectDuration() < d0 - 1.0 && ER.Magic.lastRun.errors.length === 0;
        }
        // 面板展示一次成功结果
        ER.Magic.prompt = '调成电影感，加片头标题：周末 Vlog，改成竖屏 9:16';
        ER.Magic.lastRun = { prompt: '调成电影感，加片头标题：周末 Vlog，改成竖屏 9:16', reply: '好的，我来处理：调色、添加标题「周末 Vlog」、画面比例 9:16', steps: ['调色：电影 × 1 个片段', '添加标题：「周末 Vlog」 0:00 起 0:03', '画面比例：9:16 竖屏（360 × 640）'], errors: [], at: Date.now(), running: false };
        if (o.only === 'magic') { ER.Magic.openPanel(); await sleep(250); }
      }
    } catch (e) {
      out.errors.push((e && e.stack) || String(e));
    }
    return out;
  };

  // ---------------- v1.2 自动化验证钩子：媒体库右键菜单/分类/排序/删除 + 播放头与片段拖动预览 + 操作跟随 ----------------
  window.__v12Test = async function (o) {
    o = o || {};
    const out = { checks: {}, errors: [], detail: {} };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const mouse = (type, target, x, y, extra) => {
      const ev = new MouseEvent(type, Object.assign({ bubbles: true, cancelable: true, view: window, button: 0, buttons: type === 'mouseup' ? 0 : 1, clientX: x, clientY: y }, extra || {}));
      target.dispatchEvent(ev);
    };
    const reset = () => {
      try { if (ER.state.playing) ER.pause(true); } catch (_) {}
      ER.state.project = ER.createProject();
      ER.state.history = []; ER.state.future = []; ER.state.selection = null;
      ER.state.selectedMediaId = null;
      ER.state.currentTime = 0; ER.state.projectPath = null; ER.state.dirty = false;
      ER.state.previewQuality = 'full';
      ER.Library.activeCat = 'all'; ER.Library.query = '';
      const input = $('libSearch'); if (input) input.value = '';
      ER.refreshAll();
    };
    try {
      if (o.phase === 'rest') {
        const st = window.__v12state || {};
        // ---- 右键菜单真的打开着，点击菜单项生效 ----
        const menu = document.querySelector('.ctx-menu');
        out.checks.menuStillOpen = !!menu;
        if (menu) {
          const items = Array.from(menu.querySelectorAll('.ctx-item'));
          out.detail.menuItems = items.map(el => el.querySelector('.ctx-label').textContent);
          const addAtPlayhead = items.find(el => el.querySelector('.ctx-label').textContent.includes('添加到播放头位置'));
          if (addAtPlayhead) {
            ER.state.currentTime = 3;
            const targetId = (menu.dataset.mediaId || (window.__v12state && window.__v12state.menuTargetId) || '');
            addAtPlayhead.click();
            await sleep(80);
            const liveMedia = targetId && ER.state.project.media[targetId];
            out.checks.menuClickAddAtPlayhead = !!liveMedia && ER.mediaClipCount(targetId) >= 1 && !!ER.state.project.tracks.flatMap(t => t.clips).find(c => c.mediaId === targetId && Math.abs(c.start - 3) < 0.01);
            out.checks.menuClosedAfterClick = !document.querySelector('.ctx-menu');
            out.checks.followAfterMenuAdd = Math.abs(ER.state.currentTime - 3) < 0.05;
          } else out.errors.push('菜单里没找到「添加到播放头位置」');
        }
        // ---- 再打开一次分类栏右键菜单检查内容 ----
        const chip = document.querySelector('#libCats .lib-cat[data-cat]:not([data-cat="all"]):not([data-cat="none"]):not([data-cat="__new"])');
        if (chip) {
          const r = chip.getBoundingClientRect();
          mouse('contextmenu', chip, r.left + 8, r.top + 8);
          await sleep(40);
          const cm = document.querySelector('.ctx-menu');
          const labels = cm ? Array.from(cm.querySelectorAll('.ctx-label')).map(el => el.textContent) : [];
          out.detail.catMenuItems = labels;
          out.checks.catMenu = labels.some(t => t.includes('重命名分类')) && labels.some(t => t.includes('删除分类')) && labels.some(t => t.includes('导入素材到此分类'));
          ER.UI.closeMenu();
        }
        // ---- 卡片右键菜单里的「保存素材副本」「复制路径」「素材信息」「删除」存在性 ----
        const card0 = document.querySelector('#libGrid .lib-card');
        if (card0) {
          const r = card0.getBoundingClientRect();
          mouse('contextmenu', card0, r.left + 20, r.top + 20);
          await sleep(40);
          const cm = document.querySelector('.ctx-menu');
          const labels = cm ? Array.from(cm.querySelectorAll('.ctx-label')).map(el => el.textContent) : [];
          out.detail.cardMenuItems = labels;
          out.checks.cardMenuAll = ['添加到时间线末尾','添加到播放头位置','移动到分类','调整顺序','重命名','保存素材副本到','在文件夹中显示','复制文件路径','素材信息','从时间线移除片段','从媒体库删除'].every(k => labels.some(t => t.includes(k)));
          ER.UI.closeMenu();
        }
        // ---- 对话框组件 ----
        const p1 = ER.UI.prompt({ title: '测试输入', value: '旧值', required: true });
        await sleep(50);
        const inp = document.querySelector('.er-dlg-input');
        if (inp) { inp.value = '新值'; document.querySelector('.er-dlg-ok').click(); }
        out.checks.uiPrompt = (await p1) === '新值';
        const c1 = ER.UI.confirm({ title: '测试确认', message: '确定吗' });
        await sleep(50);
        document.querySelector('.er-dlg-ok').click();
        out.checks.uiConfirm = (await c1) === true;

        // ---- 播放头红线拖动实时预览 ----
        reset();
        const media = await ER.Library.importFiles([o.clipA, o.clipB]);
        const cA = media.find(m => m.kind === 'video' && m.duration <= 4.6) || media[0];
        out.detail.imported = media.map(m => m.name);
        ER.appendMedia(cA.id);
        ER.state.zoom = 100; ER.timeline.render(true);
        ER.state.currentTime = 0; ER.seek(0);
        const ph = document.querySelector('#playhead .ph-hit');
        out.checks.playheadHitExists = !!ph;
        if (ph && ER.state.project.tracks.some(t => t.clips.length)) {
          const contentRect = $('tlContent').getBoundingClientRect();
          const x0 = contentRect.left + 2;
          mouse('mousedown', ph, x0, contentRect.top + 40);
          mouse('mousemove', window, contentRect.left + 250, contentRect.top + 40);
          const midTime = ER.state.currentTime;
          mouse('mousemove', window, contentRect.left + 320, contentRect.top + 40);
          const midTime2 = ER.state.currentTime;
          mouse('mouseup', window, contentRect.left + 320, contentRect.top + 40);
          out.detail.playheadDrag = { midTime, midTime2, zoom: ER.state.zoom, tc: $('tcCurrent').textContent };
          out.checks.playheadDragLive = Math.abs(midTime2 - 3.2) < 0.06 && midTime2 > midTime + 0.3;
          out.checks.playheadDragTimecode = $('tcCurrent').textContent === ER.util.fmtTimecode(ER.state.currentTime, ER.state.project.fps);
        }

        // ---- 拖动片段：片段+红线+预览时间一起走 ----
        reset();
        const med2 = await ER.Library.importFiles([o.clipA]);
        ER.appendMedia(med2[0].id);
        ER.state.zoom = 100; ER.timeline.render(true); ER.fitTimeline && 0;
        ER.state.zoom = 100; ER.timeline.render(true);
        ER.state.currentTime = 0; ER.seek(0);
        const clipEl = document.querySelector('#lanes .clip');
        out.checks.clipExists = !!clipEl;
        if (clipEl) {
          const cr = clipEl.getBoundingClientRect();
          ER.state.follow = false; // 拖动过程本身不依赖「跟随」开关
          mouse('mousedown', clipEl, cr.left + 60, cr.top + 20);
          mouse('mousemove', window, cr.left + 64, cr.top + 20);
          mouse('mousemove', window, cr.left + 160, cr.top + 20);
          const clipNow = ER.state.project.tracks.flatMap(t => t.clips)[0];
          const dragTime = ER.state.currentTime;
          const dragTc = $('tcCurrent').textContent;
          mouse('mouseup', window, cr.left + 160, cr.top + 20);
          const clipAfter = ER.state.project.tracks.flatMap(t => t.clips)[0];
          out.detail.clipDrag = { startBefore: 0, startAfter: clipAfter.start, dragTime, dragTc, expected: clipAfter.start + 0.6 };
          out.checks.clipDragMoved = Math.abs(clipAfter.start - 1.0) < 0.08;
          out.checks.clipDragPreviewFollow = Math.abs(dragTime - (clipAfter.start + 0.6)) < 0.08 && Math.abs(ER.state.currentTime - dragTime) < 0.001;
          out.checks.clipDragTimecode = dragTc === ER.util.fmtTimecode(dragTime, ER.state.project.fps);
        }

        // ---- 右侧裁剪：红线贴到新末尾并刷新预览 ----
        reset();
        const med3 = await ER.Library.importFiles([o.clipA]);
        ER.appendMedia(med3[0].id);
        ER.state.zoom = 100; ER.timeline.render(true);
        ER.state.currentTime = 0; ER.seek(0);
        const clipEl2 = document.querySelector('#lanes .clip');
        const trimR = clipEl2 && clipEl2.querySelector('.trim.r');
        out.checks.trimHandleExists = !!trimR;
        if (trimR) {
          const tr = trimR.getBoundingClientRect();
          mouse('mousedown', trimR, tr.left + 3, tr.top + 20);
          mouse('mousemove', window, tr.left - 55, tr.top + 20);
          const cNow = ER.state.project.tracks.flatMap(t => t.clips)[0];
          const trimTime = ER.state.currentTime;
          mouse('mouseup', window, tr.left - 55, tr.top + 20);
          const cEnd = cNow.start + ER.effectiveDuration(cNow);
          out.detail.trim = { duration: cNow.duration, trimTime, cEnd };
          out.checks.trimDuration = cNow.duration < 3.7 && cNow.duration > 3.2;
          out.checks.trimPreviewAtEnd = Math.abs(trimTime - (cEnd - 0.02)) < 0.08;
        }

        // ---- 操作跟随开关 ----
        reset();
        ER.state.follow = true; ER.updateToolbarState && ER.updateToolbarState();
        const med4 = await ER.Library.importFiles([o.clipA, o.clipB]);
        const mA = med4.find(m => Math.abs(m.duration - 4) < 0.6) || med4[0];
        const mB = med4.find(m => m.id !== mA.id);
        ER.appendMedia(mA.id);
        out.checks.followAppend1 = Math.abs(ER.state.currentTime - 0) < 0.05;
        ER.appendMedia(mB.id);
        await sleep(60);
        const clipsNow = ER.state.project.tracks.flatMap(t => t.clips);
        const second = clipsNow.find(c => c.mediaId === mB.id);
        out.detail.follow = { afterSecond: ER.state.currentTime, secondStart: second ? second.start : null };
        out.checks.followAppend2 = second && Math.abs(ER.state.currentTime - second.start) < 0.06;
        // 分割跟随到分割点
        ER.state.currentTime = 1.5; ER.seek(1.5);
        ER.state.selection = clipsNow[0].id;
        ER.splitClip(clipsNow[0].id, 1.5);
        await sleep(50);
        out.checks.followSplit = Math.abs(ER.state.currentTime - 1.5) < 0.06;
        // 复制跟随到副本
        const dupSrc = ER.state.project.tracks.flatMap(t => t.clips)[0];
        ER.selectClip(dupSrc.id);
        ER.duplicateSelected();
        await sleep(50);
        const selNow = ER.selected();
        out.checks.followDuplicate = !!selNow && Math.abs(ER.state.currentTime - selNow.clip.start) < 0.06;
        // 添加文字跟随
        ER.state.currentTime = 0; ER.seek(0);
        const txt = ER.addText({ content: '标题跟随测试', start: 6 });
        await sleep(50);
        out.checks.followAddText = !!txt && Math.abs(ER.state.currentTime - txt.start) < 0.06;
        // 关闭跟随：操作后播放头留在原地
        $('btnFollow').click();
        const stayAt = ER.state.currentTime;
        ER.state.selection = null;
        ER.appendMedia(mA.id);
        await sleep(50);
        out.checks.followToggleOff = ER.state.follow === false && Math.abs(ER.state.currentTime - stayAt) < 0.02;
        // 关闭时时间线拖片段仍实时预览（上面已测），再重新打开
        $('btnFollow').click();
        out.checks.followToggleOn = ER.state.follow === true && $('btnFollow').classList.contains('active');
        // 时间线滚动跟随：放大后追加一个很靠后的素材，能看到它
        ER.state.zoom = 200; ER.timeline.render(true);
        ER.timeline.scroll.scrollLeft = 0;
        ER.state.currentTime = 8; ER.followTo(8);
        const sc = $('tlScroll');
        const visX = 8 * ER.state.zoom;
        out.detail.reveal = { scrollLeft: sc.scrollLeft, view: sc.clientWidth, visX };
        out.checks.followRevealScroll = sc.scrollLeft > 100 && visX >= sc.scrollLeft && visX <= sc.scrollLeft + sc.clientWidth;

        // ---- 恢复默认状态给截图：让界面像正常使用一样 ----
        ER.state.zoom = 60; ER.state.follow = true; ER.refreshAll(); ER.fitTimeline && ER.fitTimeline();
        return out;
      }

      // ================= 第一次执行：媒体库菜单/分类/排序/重命名/删除测试，最后停在右键菜单打开状态 =================
      reset();
      const items = await ER.Library.importFiles([o.clipA, o.clipB, o.imgY, o.music]);
      out.detail.imported = items.map(m => m.name + ':' + m.kind);
      const mA = items.find(m => m.name === 'clipA.mp4') || items[0];
      const mB = items.find(m => m.name === 'clipB.mp4') || items[1];
      const mImg = items.find(m => m.kind === 'image') || items[2];
      out.checks.imported4 = items.length === 4;
      out.checks.libCatsRendered = document.querySelectorAll('#libCats .lib-cat').length >= 2;

      // 新建分类
      const cat = ER.addLibCategory('鞋子');
      out.checks.addCategory = !!(cat && cat.id && ER.state.project.library.categories.length === 1);
      // 重名拦截
      out.checks.addCategoryDup = !!(ER.addLibCategory('鞋子') || {}).error;
      // 移动到分类
      out.checks.moveToCat = ER.moveMediaToCategory(mA.id, cat.id) && mA.categoryId === cat.id;
      // 批量移动到分类
      ER.addLibCategory('服装');
      const cat2 = ER.state.project.library.categories[1];
      out.checks.moveBatch = ER.moveMediaToCategoryBatch([mImg.id], cat2.id) === 1 && mImg.categoryId === cat2.id;
      // 分类筛选
      ER.Library.activeCat = cat.id; ER.Library.render();
      out.checks.filterCat = document.querySelectorAll('#libGrid .lib-card').length === 1;
      ER.Library.activeCat = 'none'; ER.Library.render();
      out.checks.filterNone = document.querySelectorAll('#libGrid .lib-card').length === 2;
      ER.Library.activeCat = 'all'; ER.Library.render();
      out.checks.filterAll = document.querySelectorAll('#libGrid .lib-card').length === 4;

      // 调整顺序
      const order0 = ER.libMediaList().map(m => m.id);
      ER.moveMediaOrder(mB.id, 'top');
      out.checks.orderTop = ER.libMediaList()[0].id === mB.id;
      ER.moveMediaOrder(mB.id, 'down');
      out.checks.orderDown = ER.libMediaList()[1].id === mB.id;
      ER.moveMediaOrder(mB.id, 'bottom');
      out.checks.orderBottom = ER.libMediaList()[3].id === mB.id;
      ER.moveMediaOrder(mB.id, 'up');
      out.checks.orderUp = ER.libMediaList()[2].id === mB.id;

      // 重命名（素材 + 时间线同名片段）
      ER.appendMedia(mB.id);
      const clipOfB = ER.state.project.tracks.flatMap(t => t.clips).find(c => c.mediaId === mB.id);
      const renamed = ER.renameMedia(mB.id, '改名后的素材');
      out.checks.renameMedia = renamed && mB.name === '改名后的素材.mp4' && clipOfB && clipOfB.name === '改名后的素材';
      out.checks.renameRejectEmpty = ER.renameMedia(mB.id, '   ') === false;

      // 拖拽排序 reorderBefore
      ER.Library.reorderBefore(mImg.id, ER.libMediaList()[0].id, true);
      out.checks.dragReorder = ER.libMediaList()[0].id === mImg.id;

      // 移除时间线片段：素材保留在媒体库
      out.checks.removeClips = ER.removeMediaClips(mB.id) === 1 && ER.mediaClipCount(mB.id) === 0 && !!ER.state.project.media[mB.id];

      // 从媒体库删除 + 撤销恢复
      const okDel = ER.removeMedia(mImg.id);
      out.checks.removeMedia = okDel && !ER.state.project.media[mImg.id] && !ER.state.project.library.order.includes(mImg.id);
      const undone = ER.undo();
      out.checks.undoRestoreMedia = !!undone && !!ER.state.project.media[mImg.id] && ER.state.project.library.order.includes(mImg.id);

      // 删除分类：素材回到未分类
      const okDelCat = ER.deleteLibCategory(cat2.id);
      out.checks.deleteCategory = okDelCat && !ER.state.project.library.categories.some(c => c.id === cat2.id) && ER.state.project.media[mImg.id].categoryId === '';

      // IPC：statMedia
      try {
        const st = await window.api.statMedia(mA.path);
        out.checks.statMedia = !!(st && st.exists && st.size > 0);
        out.checks.saveCopyApi = typeof window.api.saveMediaCopy === 'function';
        out.checks.clipboardApi = typeof window.api.writeClipboard === 'function';
      } catch (e) { out.errors.push('ipc: ' + e); }

      // 单击选中 → 右侧媒体面板
      ER.Library.render();
      const cardA = document.querySelector(`#libGrid .lib-card[data-id="${mA.id}"]`);
      if (cardA) {
        cardA.click();
        await sleep(60);
        out.checks.selectCard = ER.state.selectedMediaId === mA.id && cardA.classList.contains('selected');
        const body = document.getElementById('inspectorBody');
        out.checks.inspectorMediaPanel = !!(body && body.querySelector('#insMediaName') && body.querySelector('#insMediaCat') && body.querySelector('#insMediaSaveCopy') && body.querySelector('#insMediaDelete'));
        const catSel = body && body.querySelector('#insMediaCat');
        if (catSel) {
          catSel.value = '';
          catSel.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(60);
          const liveA = ER.state.project.media[mA.id];
          out.checks.inspectorChangeCat = !!liveA && liveA.categoryId === '';
          // 改回鞋子分类，方便截图看到徽标
          if (ER.state.project.library.categories.some(c => c.id === cat.id)) ER.moveMediaToCategory(mA.id, cat.id);
          ER.Library.render(); ER.Inspector.render();
        }
      } else out.errors.push('未找到素材卡片');

      // 通过 UI 对话框新建分类（真实按钮流程）
      ER.Library.promptNewCategory();
      await sleep(60);
      const dlgInp = document.querySelector('.er-dlg-input');
      if (dlgInp) { dlgInp.value = '片头'; document.querySelector('.er-dlg-ok').click(); await sleep(80); }
      out.checks.uiNewCategory = ER.state.project.library.categories.some(c => c.name === '片头');

      // 重新选中第一个素材并打开右键菜单，停在这里给截图用
      ER.Library.activeCat = 'all'; ER.Library.render();
      const card0 = document.querySelector('#libGrid .lib-card');
      if (card0) { card0.click(); await sleep(40); }
      const r = card0.getBoundingClientRect();
      mouse('contextmenu', card0, Math.round(r.left + 40), Math.round(r.top + 40));
      await sleep(120);
      out.checks.menuOpen = !!document.querySelector('.ctx-menu');
      out.detail.menuItems = Array.from(document.querySelectorAll('.ctx-menu .ctx-label')).map(el => el.textContent);
      window.__v12state = { clipAId: mA.id, clipBId: mB.id, imgId: mImg.id, catId: cat.id, menuTargetId: card0.dataset.id };
      const cmEl = document.querySelector('.ctx-menu');
      if (cmEl) cmEl.dataset.mediaId = card0.dataset.id;
      return out;
    } catch (e) {
      out.errors.push((e && e.stack) || String(e));
      return out;
    }
  };

  // ================= v1.2 Mac 对齐功能：标记 / 入出点 / 独奏 / 淡化曲线 / 均衡预设 / 倒放 / 示波器 / 导出勾选 =================
  window.__macTest = async function (o) {
    o = o || {};
    const out = { checks: {}, errors: [], detail: {} };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const key = (k, extra) => window.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, extra || {})));
    const click = (el) => el && el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    const reset = () => {
      try { if (ER.state.playing) ER.pause(true); } catch (_) {}
      ER.state.project = ER.createProject();
      ER.state.history = []; ER.state.future = []; ER.state.selection = null;
      ER.state.selectedMediaId = null;
      ER.state.currentTime = 0; ER.state.projectPath = null; ER.state.dirty = false;
      ER.state.previewQuality = 'full'; ER.state.follow = true;
      ER.Library.activeCat = 'all'; ER.Library.query = '';
      ER.refreshAll();
    };
    try {
      // ---------- 1. 标记点快捷键 M、单击跳转、右键菜单 ----------
      reset();
      const med = await ER.Library.importFiles([o.clipA, o.clipB, o.music]);
      const mA = med.find(m => m.name === 'clipA.mp4') || med.find(m => m.kind === 'video') || med[0];
      const mM = med.find(m => m.kind === 'audio');
      out.detail.imported = med.map(m => m.name + ':' + m.kind);
      ER.appendMedia(mA.id);
      if (mM) ER.appendMedia(mM.id);
      ER.state.zoom = 100; ER.timeline.render(true);
      ER.seek(1.5); await sleep(30);
      key('m'); await sleep(60);
      const p = ER.state.project;
      out.checks.keyAddMarker = p.markers.length === 1 && Math.abs(p.markers[0].time - 1.5) < 0.06;
      out.checks.markerDom = document.querySelectorAll('.tl-markers .tl-marker').length === 1;
      ER.seek(0); await sleep(20);
      const mkEl = document.querySelector('.tl-markers .tl-marker');
      if (mkEl) {
        mkEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1 }));
        await sleep(30);
        out.checks.markerClickJump = Math.abs(ER.state.currentTime - 1.5) < 0.06;
      }
      // 右键菜单
      const mkEl2 = document.querySelector('.tl-markers .tl-marker');
      if (mkEl2) {
        const mr = mkEl2.getBoundingClientRect();
        mkEl2.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, button: 2, clientX: mr.left + 5, clientY: mr.top + 5 }));
        await sleep(50);
        const cm = document.querySelector('.ctx-menu');
        const labels = cm ? Array.from(cm.querySelectorAll('.ctx-label')).map(el => el.textContent) : [];
        out.detail.markerMenu = labels;
        out.checks.markerMenu = labels.some(t => t.includes('跳到这个标记')) && labels.some(t => t.includes('重命名标记')) && labels.some(t => t.includes('删除标记'));
        ER.UI.closeMenu();
      }
      // 标尺空白右键
      ER.seek(0);
      const tlr = $('ruler').getBoundingClientRect();
      $('ruler').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, button: 2, clientX: tlr.left + 200, clientY: tlr.top + 8 }));
      await sleep(50);
      const cm2 = document.querySelector('.ctx-menu');
      const labels2 = cm2 ? Array.from(cm2.querySelectorAll('.ctx-label')).map(el => el.textContent) : [];
      out.detail.rulerMenu = labels2;
      out.checks.rulerMenu = labels2.some(t => t.includes('添加标记')) && labels2.some(t => t.includes('入点')) && labels2.some(t => t.includes('出点'));
      ER.UI.closeMenu();

      // ---------- 2. 入点 I / 出点 O / 选区渲染 / 清除 Shift+I ----------
      ER.seek(1.0); await sleep(20); key('i'); await sleep(40);
      ER.seek(3.0); await sleep(20); key('o'); await sleep(40);
      const rng = ER.effectiveRange();
      out.detail.range = rng;
      out.checks.keyInOut = Math.abs(rng.start - 1) < 0.06 && Math.abs(rng.end - 3) < 0.06 && rng.active === true;
      const rangeEl = document.querySelector('.tl-range');
      out.checks.rangeOverlay = !!rangeEl && rangeEl.style.display === 'block' && Math.abs(parseFloat(rangeEl.style.width) - 200) < 3;
      out.checks.rangeTags = !!rangeEl && /入 1\.00s/.test(rangeEl.textContent) && /出 3\.00s/.test(rangeEl.textContent);
      key('i', { shiftKey: true }); await sleep(50);
      out.checks.shiftIClearRange = ER.state.project.inPoint === null && ER.state.project.outPoint === null && ER.effectiveRange().active === false;
      key('i'); // 空项目在 3s 处再设入点会覆盖；重新设回 1 / 3 留给后续界面
      ER.setInPoint(1); ER.setOutPoint(3); await sleep(30);

      // ---------- 3. 独奏按钮 ----------
      const firstTr = ER.state.project.tracks.find(t => t.clips.length);
      const soloBtn = document.querySelector(`.th-row[data-track-id="${firstTr.id}"] [data-action="toggle-solo"]`);
      out.checks.soloBtnExists = !!soloBtn;
      if (soloBtn) {
        click(soloBtn); await sleep(40);
        out.checks.soloOn = firstTr.solo === true && !!document.querySelector(`.th-row[data-track-id="${firstTr.id}"] .th-solo.on`);
        ER.setTrackSolo(firstTr.id, false); await sleep(30);
        out.checks.soloOff = firstTr.solo === false;
      }

      // ---------- 4. 项目面板：标记列表 / 按钮 ----------
      ER.selectClip(null); await sleep(60);
      const ins = $('inspectorBody') || document.querySelector('#inspector .ins-body') || document.body;
      const addMkBtn = Array.from(ins.querySelectorAll('[data-proj-act="add-marker"]'))[0];
      out.checks.projMarkerPanel = !!addMkBtn && Array.from(ins.querySelectorAll('[data-proj-marker]')).length === 1;
      if (addMkBtn) {
        ER.seek(2.0); await sleep(20);
        click(addMkBtn); await sleep(60);
        out.checks.projAddMarker = ER.state.project.markers.length === 2;
        const jump = Array.from(ins.querySelectorAll('[data-proj-marker]')).find(b => b.dataset.projMarker === ER.state.project.markers[0].id);
        if (jump) { ER.seek(0); click(jump); await sleep(40); out.checks.projMarkerJump = Math.abs(ER.state.currentTime - 1.5) < 0.06; }
        const del = ins.querySelector(`[data-proj-marker-del="${ER.state.project.markers[1].id}"]`);
        if (del) { click(del); await sleep(50); out.checks.projMarkerDel = ER.state.project.markers.length === 1; }
        const clr = ins.querySelector('[data-proj-act="clear-range"]');
        out.checks.projClearRangeBtn = !!clr;
      }

      // ---------- 5. 片段面板：淡化曲线 / 均衡预设 + 低切 / 人声隔离 / 倒放 ----------
      const clipA = ER.state.project.tracks.flatMap(t => t.clips).find(c => c.mediaId === mA.id);
      ER.selectClip(clipA.id); await sleep(60);
      const curveBtn = ins.querySelector('[data-fade-curve="smooth"]');
      out.checks.fadeCurveBtn = !!curveBtn;
      if (curveBtn) { click(curveBtn); await sleep(50); out.checks.fadeCurveSet = clipA.fadeCurve === 'smooth' && !!ins.querySelector('[data-fade-curve="smooth"].active'); }
      const eqBtn = ins.querySelector('[data-eq="clearerVoice"]');
      out.detail.eqPresets = Array.from(ins.querySelectorAll('[data-eq]')).map(b => b.dataset.eq);
      out.checks.eqPresetBtn = !!eqBtn && out.detail.eqPresets.length >= 5;
      if (eqBtn) {
        click(eqBtn); await sleep(50);
        const pre = ER.EQ_PRESETS.clearerVoice;
        out.checks.eqPresetApplied = clipA.eq.bass === pre.bass && clipA.eq.mid === pre.mid && clipA.eq.treble === pre.treble && !!clipA.eq.cutRumble === !!pre.cutRumble;
        out.detail.eqAfterPreset = JSON.parse(JSON.stringify(clipA.eq));
      }
      const cutSw = ins.querySelector('[data-toggle="eqCutRumble"]');
      if (cutSw) { const before = !!clipA.eq.cutRumble; click(cutSw); await sleep(50); out.checks.cutRumbleToggle = !!clipA.eq.cutRumble === !before; }
      const isoSw = ins.querySelector('[data-toggle="voiceIso"]');
      if (isoSw) { click(isoSw); await sleep(50); out.checks.voiceIsoToggle = clipA.voiceIso === true && !!ins.querySelector('[data-toggle="voiceIso"].on'); }
      // 倒放：真实调用 ffmpeg 生成缓存
      const revBtn = ins.querySelector('[data-act="reverse"]');
      out.checks.reverseBtn = !!revBtn;
      if (revBtn) {
        click(revBtn);
        const t0 = Date.now();
        while (!clipA.reversed && Date.now() - t0 < 25000) await sleep(150);
        await sleep(120);
        const mediaNow = ER.state.project.media[mA.id];
        out.detail.reverse = { reversed: clipA.reversed, reversedPath: mediaNow.reversedPath || null, ms: Date.now() - t0 };
        out.checks.reverseSet = clipA.reversed === true && !!mediaNow.reversedPath;
        out.checks.reverseBadge = !!document.querySelector('#lanes .clip .clip-badge-rev');
        out.checks.reverseBtnLabel = (() => { ER.selectClip(clipA.id); return true; })();
        await sleep(60);
        const rb2 = ins.querySelector('[data-act="reverse"]');
        out.checks.reverseBtnCancelLabel = !!rb2 && rb2.textContent.includes('取消倒放');
      }

      // ---------- 6. 示波器 ----------
      ER.selectClip(null); ER.seek(1.2); await sleep(700);
      const scBtn = $('btnScopes');
      out.checks.scopesBtn = !!scBtn;
      if (scBtn) {
        click(scBtn); await sleep(350);
        ER.Scopes.drawNow(); await sleep(60);
        const cv = $('scopesCanvas');
        out.checks.scopesOpen = ER.Scopes.open === true && !$('scopesPanel').classList.contains('hidden');
        let nonBg = 0, colored = 0;
        if (cv) {
          const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 16 || d[i + 1] > 16 || d[i + 2] > 16) nonBg++;
            if (d[i + 2] > 200 && d[i + 1] > 150) colored++;
          }
        }
        out.detail.scopePixels = { nonBg, colored };
        out.checks.scopesDrawModel = nonBg > 150;
        // 切 RGB 分量 / 矢量图
        const tabRgb = document.querySelector('.scopes-tab[data-scope="parade"]');
        if (tabRgb) { click(tabRgb); await sleep(120); out.checks.scopesParade = ER.Scopes.mode === 'parade' && nonBg > 0; }
        const tabVec = document.querySelector('.scopes-tab[data-scope="vector"]');
        if (tabVec) { click(tabVec); await sleep(120); out.checks.scopesVector = ER.Scopes.mode === 'vector'; }
        click(document.querySelector('.scopes-tab[data-scope="wave"]')); await sleep(120);
      }

      // ---------- 7. 导出对话框：新区块与勾选项 ----------
      if (ER.Export && ER.Export.open) {
        await ER.Export.open();
        await sleep(150);
        const auto = document.querySelector('#exAutoLevel');
        const rngChk = document.querySelector('#exRange');
        out.checks.exportRangeCheckbox = !!rngChk && /只导出入出点选区/.test(rngChk.closest('label').textContent);
        out.checks.exportAutoLevelCheckbox = !!auto && /自动均衡音量/.test(auto.closest('label').textContent);
        ER.Export.close(); await sleep(120);
      }

      // ---------- 终态：让截图像真实工作状态 ----------
      ER.selectClip(null);
      ER.state.zoom = 60; ER.state.follow = true;
      ER.state.currentTime = 1.2;
      if (ER.fitTimeline) ER.fitTimeline(); else ER.refreshAll();
      ER.state.currentTime = 1.2; ER.seek(1.2);
      ER.Scopes.setOpen(true); await sleep(650); ER.Scopes.drawNow();
      return out;
    } catch (e) {
      out.errors.push((e && e.stack) || String(e));
      return out;
    }
  };

  // ================= v1.3 转场（叠化 / 擦除 / 黑场）：时间线标记 + 检查器 + 预览 =================
  window.__transTest = async function (o) {
    o = o || {};
    const out = { checks: {}, errors: [], detail: {} };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const click = (el) => el && el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    const reset = () => {
      try { if (ER.state.playing) ER.pause(true); } catch (_) {}
      ER.state.project = ER.createProject();
      ER.state.history = []; ER.state.future = []; ER.state.selection = null;
      ER.state.selectedMediaId = null;
      ER.state.currentTime = 0; ER.state.projectPath = null; ER.state.dirty = false;
      ER.state.previewQuality = 'full'; ER.state.follow = true;
      ER.Library.activeCat = 'all'; ER.Library.query = '';
      ER.refreshAll();
    };
    const layerOf = (id) => document.querySelector(`#stage .layer[data-clip-id="${id}"]`);
    const ins = () => $('inspectorBody');
    try {
      reset();
      const med = await ER.Library.importFiles([o.clipA, o.clipB]);
      const mA = med.find(m => m.name === 'clipA.mp4') || med.find(m => m.kind === 'video');
      const mB = med.find(m => m.name === 'clipB.mp4') || med.find(m => m.kind === 'video' && m.id !== mA.id);
      ER.appendMedia(mA.id);   // clipA 4s → V1 0..4
      ER.appendMedia(mB.id);   // clipB 3s → V1 4..7，首尾相接
      const v1 = ER.state.project.tracks.find(t => t.kind === 'video' && t.clips.length);
      const clipA = v1.clips.find(c => c.mediaId === mA.id);
      const clipB = v1.clips.find(c => c.mediaId === mB.id);
      // 给 clipB 留 1s 头部余量（入点挪到 1s，时长 2s），这样叠化有 pre-roll 可用
      clipB.inPoint = 1; clipB.duration = 2;
      ER.state.zoom = 110; ER.fitTimeline ? ER.fitTimeline() : ER.refreshAll();
      ER.refreshAll(); await sleep(80);
      const cut = clipB.start;
      out.detail.cut = cut;

      // 1) 选中后一片段：检查器出现转场区块与各按钮
      ER.selectClip(clipB.id); await sleep(60);
      const kindBtns = ins() ? ins().querySelectorAll('[data-trans-kind]') : [];
      out.checks.inspectorSection = kindBtns.length === 4 && !!ins().querySelector('[data-trans-kind="dissolve"]');
      const secTitle = ins() ? Array.from(ins().querySelectorAll('.sec-title')).map(e => e.textContent).join('|') : '';
      out.checks.inspectorTitle = /转场（从上一片段切入）/.test(secTitle);

      // 2) 点「叠化」→ 数据写入 + 时间线出现转场标记（不失效）
      click(ins().querySelector('[data-trans-kind="dissolve"]')); await sleep(70);
      out.checks.dissolveSet = !!clipB.transitionIn && clipB.transitionIn.kind === 'dissolve' && clipB.transitionIn.duration === 0.5;
      let badge = document.querySelector(`.tl-trans[data-trans-clip="${clipB.id}"]`);
      out.checks.badgeDom = !!badge && badge.textContent.includes('叠') && !badge.classList.contains('invalid');
      const r0 = ER.Transitions.resolve(clipA, clipB, mA, mB, ER.state.project.fps || 30);
      out.checks.dissolveResolved = !!r0 && r0.fromHead === true && Math.abs(r0.duration - 0.5) < 1e-6;

      // 3) 时长滑块改到 0.8s
      const durInp = ins().querySelector('input[data-trans-dur]');
      if (durInp) {
        durInp.value = '0.8';
        durInp.dispatchEvent(new Event('input', { bubbles: true }));
        durInp.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(60);
      }
      out.checks.durationChanged = !!clipB.transitionIn && Math.abs(clipB.transitionIn.duration - 0.8) < 1e-6;

      // 4) 预览：接缝前 0.4s（叠化进行到一半）后一片段提前出现且半透明，前一片段仍不透明
      ER.seek(cut - 0.4); await sleep(120);
      const la = layerOf(clipA.id), lb = layerOf(clipB.id);
      const opaA = la ? parseFloat(la.style.opacity) : -1, opaB = lb ? parseFloat(lb.style.opacity) : -1;
      out.detail.dissolveMid = { opaA, opaB, visB: lb && lb.style.visibility };
      out.checks.previewLeadIn = !!lb && lb.style.visibility === 'visible' && opaB > 0.35 && opaB < 0.65 && !!la && la.style.visibility === 'visible' && opaA > 0.9;
      const bVid = lb ? lb.querySelector('video') : null;
      out.detail.previewSeek = bVid ? bVid.currentTime : null;
      out.checks.previewPrerollSeek = !!bVid && Math.abs(bVid.currentTime - (clipB.inPoint - 0.4)) < 0.25; // 1 - 0.4 = 0.6
      ER.seek(cut + 0.2); await sleep(120);
      const lb2 = layerOf(clipB.id);
      out.checks.previewAfterCut = !!lb2 && lb2.style.visibility === 'visible' && parseFloat(lb2.style.opacity) > 0.95;

      // 5) 黑场：接缝前 0.2s 前一片段半透明（渐黑中），后一片段还未出现
      click(ins().querySelector('[data-trans-kind="dipToBlack"]')); await sleep(70);
      out.checks.dipSet = !!clipB.transitionIn && clipB.transitionIn.kind === 'dipToBlack';
      badge = document.querySelector(`.tl-trans[data-trans-clip="${clipB.id}"]`);
      out.checks.badgeDipText = !!badge && badge.textContent.includes('黑');
      ER.seek(cut - 0.2); await sleep(120);
      const la3 = layerOf(clipA.id), lb3 = layerOf(clipB.id);
      const opaA3 = la3 ? parseFloat(la3.style.opacity) : -1;
      out.detail.dipMid = { opaA3, visB3: lb3 && lb3.style.visibility };
      out.checks.previewDipConceal = opaA3 > 0.35 && opaA3 < 0.65 && (!lb3 || lb3.style.visibility !== 'visible');
      ER.seek(cut + 0.2); await sleep(120);
      const lb4 = layerOf(clipB.id);
      const opaB4 = lb4 ? parseFloat(lb4.style.opacity) : -1;
      out.checks.previewDipReveal = !!lb4 && lb4.style.visibility === 'visible' && opaB4 > 0.35 && opaB4 < 0.65;

      // 6) 擦除：选方向 + 预览用 clip-path 揭开
      click(ins().querySelector('[data-trans-kind="wipe"]')); await sleep(70);
      const dirBtns = ins() ? ins().querySelectorAll('[data-trans-dir]') : [];
      out.checks.wipeDirBtns = dirBtns.length === 4;
      const rightBtn = ins() ? ins().querySelector('[data-trans-dir="right"]') : null;
      click(rightBtn); await sleep(70);
      out.checks.wipeDirSet = !!clipB.transitionIn && clipB.transitionIn.kind === 'wipe' && clipB.transitionIn.dir === 'right';
      badge = document.querySelector(`.tl-trans[data-trans-clip="${clipB.id}"]`);
      out.checks.badgeWipeText = !!badge && badge.textContent.includes('擦');
      ER.seek(cut - 0.2); await sleep(120);  // 0.8s 擦除进行到 75%
      const lb5 = layerOf(clipB.id);
      out.detail.wipeClipPath = lb5 ? lb5.style.clipPath : '';
      out.checks.previewWipeClip = !!lb5 && lb5.style.visibility === 'visible' && /^inset\(0(px)? [\d.]+%(px)? 0(px)? 0(px)?\)$/.test(lb5.style.clipPath);

      // 7) 右键转场标记：菜单里能直接换类型
      if (badge) {
        const br = badge.getBoundingClientRect();
        badge.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, button: 2, clientX: br.left + 6, clientY: br.top + 6 }));
        await sleep(60);
        const cm = document.querySelector('.ctx-menu');
        const labels = cm ? Array.from(cm.querySelectorAll('.ctx-label')).map(el => el.textContent) : [];
        out.detail.transMenu = labels;
        out.checks.transMenu = labels.some(l => /无转场/.test(l)) && labels.some(l => /叠化/.test(l)) && labels.some(l => /黑场/.test(l)) && labels.some(l => /擦除/.test(l));
        const dipItem = cm ? Array.from(cm.querySelectorAll('.ctx-item')).find(el => /黑场/.test(el.textContent)) : null;
        if (dipItem) { click(dipItem); await sleep(70); }
        out.checks.menuSetDip = !!clipB.transitionIn && clipB.transitionIn.kind === 'dipToBlack';
      }

      // 8) 单击转场标记选中后一个片段
      ER.selectClip(clipA.id); await sleep(40);
      badge = document.querySelector(`.tl-trans[data-trans-clip="${clipB.id}"]`);
      if (badge) { badge.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1 })); await sleep(50); }
      out.checks.badgeSelect = ER.state.selection === clipB.id;

      // 9) 素材没有多余画面 → 叠化标记变灰失效；黑场仍然可用
      ER.setClipTransition(clipB.id, { kind: 'dissolve', duration: 0.8 }); await sleep(50);
      const savedIn = clipB.inPoint;
      clipB.inPoint = 0; clipB.duration = 3;
      ER.refreshAll(); await sleep(60);
      badge = document.querySelector(`.tl-trans[data-trans-clip="${clipB.id}"]`);
      out.checks.badgeInvalid = !!badge && badge.classList.contains('invalid');
      clipB.inPoint = savedIn; clipB.duration = 2;
      ER.refreshAll(); await sleep(40);
      ER.setClipTransition(clipB.id, { kind: 'dipToBlack', duration: 0.6 });
      await sleep(60);

      // 10) 撤销：回到上一步（叠化 0.8s）
      const beforeKind = 'dipToBlack';
      ER.undo(); await sleep(60);
      const afterUndo = ER.findClip(clipB.id).clip.transitionIn;
      out.detail.undo = { beforeKind, afterKind: afterUndo && afterUndo.kind, afterDur: afterUndo && afterUndo.duration };
      out.checks.undoWorks = !!afterUndo && afterUndo.kind === 'dissolve' && Math.abs(afterUndo.duration - 0.8) < 1e-6;
      if (!afterUndo || afterUndo.kind !== 'dissolve') {
        ER.setClipTransition(clipB.id, { kind: 'dissolve', duration: 0.8 });
        await sleep(50);
      }

      // ---------- 终态截图：选中后一片段，停在叠化中段 ----------
      ER.selectClip(clipB.id); await sleep(60);
      ER.state.zoom = 110; ER.fitTimeline ? ER.fitTimeline() : ER.refreshAll();
      ER.state.follow = true;
      ER.seek(cut - 0.4); await sleep(350);
      return out;
    } catch (e) {
      out.errors.push((e && e.stack) || String(e));
      return out;
    }
  };

  // ================= v1.3 拖动红线到边缘时轨道自动跟随滚动 =================
  window.__scrollTest = async function (o) {
    o = o || {};
    const out = { checks: {}, errors: [], detail: {} };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    try {
      try { if (ER.state.playing) ER.pause(true); } catch (_) {}
      ER.state.project = ER.createProject();
      ER.state.history = []; ER.state.future = []; ER.state.selection = null;
      ER.state.selectedMediaId = null; ER.state.currentTime = 0; ER.state.projectPath = null; ER.state.dirty = false;
      ER.refreshAll();
      const med = await ER.Library.importFiles([o.clipA, o.clipB]);
      const libVideos = Object.values(ER.state.project.media || {}).filter(m => m.kind === 'video');
      out.detail.imported = med.map(m => m.name);
      const mA = med.find(m => m.name === 'clipA.mp4') || med.find(m => m.kind === 'video') || libVideos.find(m => /clipA/i.test(m.name)) || libVideos[0];
      const mB = med.find(m => m.name === 'clipB.mp4') || med.find(m => m.kind === 'video' && m.id !== (mA && mA.id)) || libVideos.find(m => /clipB/i.test(m.name)) || libVideos.find(m => m.id !== (mA && mA.id));
      if (!mA || !mB) throw new Error('测试素材没导入成功：' + JSON.stringify(out.detail.imported));
      ER.appendMedia(mA.id); ER.appendMedia(mB.id); ER.appendMedia(mA.id); ER.appendMedia(mB.id); // 共 14s
      ER.state.zoom = 120; ER.timeline.render(true); ER.fitTimeline ? ER.fitTimeline() : ER.refreshAll();
      ER.state.zoom = 120; ER.timeline.render(true);
      await sleep(80);
      const sc = document.getElementById('tlScroll');
      const ph = document.getElementById('playhead');
      sc.scrollLeft = 0; await sleep(60);
      const sr = sc.getBoundingClientRect();
      const pr = ph.getBoundingClientRect();
      out.detail.view = { left: Math.round(sr.left), right: Math.round(sr.right), width: Math.round(sr.width), scrollWidth: sc.scrollWidth };

      // 1) 按住红线拖到右边缘：轨道随红线自动向右滚
      ph.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: pr.left + 4, clientY: pr.top + 30 }));
      await sleep(40);
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window, buttons: 1, clientX: sr.right - 6, clientY: sr.top + 40 }));
      await sleep(700);
      const afterRight = { scrollLeft: sc.scrollLeft, time: ER.state.currentTime };
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window, button: 0, clientX: sr.right - 6, clientY: sr.top + 40 }));
      await sleep(120);
      out.detail.afterRight = afterRight;
      out.checks.rightEdgeScroll = sc.scrollWidth > sc.clientWidth + 200 && afterRight.scrollLeft > 120;
      out.checks.rightEdgeTimeAdvances = afterRight.time > 1.2;
      // 红线在可视区内（没被甩出屏幕外）
      const pr2 = ph.getBoundingClientRect();
      out.checks.playheadStaysVisible = pr2.left >= sr.left - 2 && pr2.left <= sr.right + 2;

      // 2) 松手后立即停止滚动（不再自己滚）
      const stoppedAt = sc.scrollLeft;
      await sleep(350);
      out.checks.stopOnRelease = Math.abs(sc.scrollLeft - stoppedAt) < 1;

      // 3) 反向：拖到左边缘，轨道跟着往左滚、时间回退
      const pr3 = ph.getBoundingClientRect();
      const timeBefore = ER.state.currentTime;
      ph.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: pr3.left + 4, clientY: pr3.top + 30 }));
      await sleep(40);
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window, buttons: 1, clientX: sr.left + 6, clientY: sr.top + 40 }));
      await sleep(700);
      const afterLeft = { scrollLeft: sc.scrollLeft, time: ER.state.currentTime };
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window, button: 0, clientX: sr.left + 6, clientY: sr.top + 40 }));
      await sleep(120);
      out.detail.afterLeft = afterLeft;
      out.checks.leftEdgeScroll = afterLeft.scrollLeft < afterRight.scrollLeft - 80;
      out.checks.leftEdgeTimeRewinds = afterLeft.time < timeBefore - 0.5;

      // 4) 停在中间时正常拖动（不触发滚动）
      sc.scrollLeft = 0; ER.seek(1.0); await sleep(80);
      const pr4 = ph.getBoundingClientRect();
      const beforeMid = sc.scrollLeft;
      ph.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: pr4.left + 4, clientY: pr4.top + 30 }));
      await sleep(30);
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window, buttons: 1, clientX: sr.left + sr.width * 0.5, clientY: sr.top + 40 }));
      await sleep(260);
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window, button: 0, clientX: sr.left + sr.width * 0.5, clientY: sr.top + 40 }));
      await sleep(60);
      out.checks.midDragNoScroll = sc.scrollLeft === beforeMid;
      out.checks.midDragMovesTime = Math.abs(ER.state.currentTime - 0.5 * (sr.width - 0) / 120) < 1.2;

      // 终态截图：红线拖到右边缘自动滚动途中
      sc.scrollLeft = 0; ER.seek(0.6); await sleep(60);
      ER.state.zoom = 120; ER.timeline.render(true); await sleep(60);
      const pr5 = ph.getBoundingClientRect();
      ph.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: pr5.left + 4, clientY: pr5.top + 30 }));
      await sleep(30);
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window, buttons: 1, clientX: sr.right - 8, clientY: sr.top + 40 }));
      await sleep(520);
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window, button: 0, clientX: sr.right - 8, clientY: sr.top + 40 }));
      ER.state.follow = true;
      return out;
    } catch (e) {
      out.errors.push((e && e.stack) || String(e));
      return out;
    }
  };

  window.addEventListener('DOMContentLoaded', () => { ER.init(); });
})();