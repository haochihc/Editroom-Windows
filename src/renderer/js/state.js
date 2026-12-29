/* Editroom for Windows — 数据模型、历史记录与编辑操作 */
(function () {
  const U = ER.util;
  ER.hooks = ER.hooks || {};
  ER.Transitions = window.EditroomTransitions || null; // 转场核心（与主进程渲染共用 src/shared/transitions.js）

  ER.LOOKS = {
    none:   { name: '原片', exposure: 0,  contrast: 0,  saturation: 0,   temp: 0 },
    cinema: { name: '电影', exposure: -6, contrast: 18, saturation: -12, temp: -12 },
    warm:   { name: '暖阳', exposure: 6,  contrast: 4,  saturation: 10,  temp: 28 },
    cool:   { name: '冷调', exposure: 0,  contrast: 8,  saturation: -4,  temp: -30 },
    mono:   { name: '黑白', exposure: 0,  contrast: 14, saturation: -100, temp: 0 },
    retro:  { name: '复古', exposure: 4,  contrast: -6, saturation: -28, temp: 16 },
    vivid:  { name: '鲜亮', exposure: 4,  contrast: 10, saturation: 24,  temp: 4 },
  };
  ER.EQ_PRESETS = {
    flat: { name: '原声', bass: 0, mid: 0, treble: 0, cutRumble: false },
    clearerVoice: { name: '清晰人声', bass: -2, mid: 1.5, treble: 2.5, cutRumble: true },
    backgroundMusic: { name: '背景音乐', bass: 1, mid: -4, treble: 1.5, cutRumble: false },
    fuller: { name: '饱满', bass: 3, mid: -1, treble: -3, cutRumble: false },
    crisper: { name: '通透', bass: -1, mid: 1, treble: 4, cutRumble: false },
    phoneCall: { name: '电话', bass: -12, mid: 4, treble: -12, cutRumble: true },
  };
  ER.RATIOS = {
    original: { name: '原始比例', w: 0, h: 0 },
    '16:9': { name: '16:9 横屏', w: 16, h: 9 },
    '9:16': { name: '9:16 竖屏', w: 9, h: 16 },
    '1:1': { name: '1:1 方形', w: 1, h: 1 },
    '4:5': { name: '4:5 竖版', w: 4, h: 5 },
  };
  ER.FONTS = [
    { id: 'Microsoft YaHei', label: '微软雅黑' },
    { id: 'SimHei', label: '黑体' },
    { id: 'SimSun', label: '宋体' },
    { id: 'KaiTi', label: '楷体' },
    { id: 'Arial', label: 'Arial' },
    { id: 'Segoe UI', label: 'Segoe UI' },
    { id: 'Georgia', label: 'Georgia' },
    { id: 'Impact', label: 'Impact' },
  ];
  ER.fontStack = function (family) {
    const f = family || 'Microsoft YaHei';
    if (/^[\x00-\x7F]+$/.test(f)) return `"${f}", "Segoe UI", Arial, sans-serif`;
    return `"${f}", "Microsoft YaHei", "SimHei", sans-serif`;
  };

  ER.newTrack = function (kind, name) {
    return { id: U.uid('tr'), kind, name, muted: false, hidden: false, solo: false, locked: false, clips: [] };
  };
  ER.createProject = function () {
    return {
      version: 1,
      name: '未命名项目',
      width: 1920,
      height: 1080,
      fps: 30,
      media: {},
      library: { categories: [], order: [] },
      transcripts: {},
      markers: [],
      inPoint: null,
      outPoint: null,
      captions: {
        enabled: false, hidden: false,
        style: { size: 5.5, y: 0.84, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.55, bold: true, fontFamily: 'Microsoft YaHei' },
      },
      tracks: [
        ER.newTrack('video', 'V2'),
        ER.newTrack('video', 'V1'),
        ER.newTrack('audio', 'A1'),
        ER.newTrack('audio', 'A2'),
      ],
    };
  };

  ER.defaultClip = function (o) {
    return Object.assign({
      id: U.uid('clip'),
      mediaId: null,
      type: 'video',
      name: '',
      start: 0,
      duration: 3,
      inPoint: 0,
      speed: 1,
      volume: 1,
      muted: false,
      opacity: 1,
      fadeIn: 0,
      fadeOut: 0,
      audioFadeIn: 0,
      audioFadeOut: 0,
      fadeCurve: 'linear', // linear（线性）/ smooth（平滑）/ exp（指数）
      transitionIn: null,  // 转场（接上一片段）：{ kind:'dissolve'|'dipToBlack'|'wipe', duration, dir }
      reversed: false,     // 倒放：使用素材的反向缓存播放
      voiceIso: false,     // 人声隔离（导出时 FFT 降噪）
      grade: { exposure: 0, contrast: 0, saturation: 0, temp: 0 },
      eq: { bass: 0, mid: 0, treble: 0, cutRumble: false },
      solidColor: '#ff4a1c',
      text: {
        content: '输入标题文字', fontSize: 8, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.55,
        bold: true, fontFamily: 'Microsoft YaHei', posX: 0.5, posY: 0.82,
      },
    }, o);
  };

  ER.state = {
    project: ER.createProject(),
    projectPath: null,
    dirty: false,
    history: [],
    future: [],
    selection: null,
    selectedMediaId: null,
    currentTime: 0,
    playing: false,
    zoom: 60,
    loop: false,
    snap: true,
    tool: 'select',
    follow: (function () { try { return localStorage.getItem('editroom.follow.v1') !== '0'; } catch (_) { return true; } })(),
    clipboardGrade: null,
    editSession: false,
    exporting: false,
    previewQuality: (function () { try { return localStorage.getItem('editroom.previewQuality') || 'full'; } catch (_) { return 'full'; } })(),
  };

  ER.notifyChanged = function () { if (ER.hooks.changed) ER.hooks.changed(); };
  ER.notifyLive = function () { if (ER.hooks.live) ER.hooks.live(); };
  ER.markDirty = function () {
    ER.state.dirty = true;
    if (ER.hooks.dirty) ER.hooks.dirty();
    if (ER.scheduleDraft) ER.scheduleDraft();
  };

  // ---------- 历史记录 ----------
  ER.pushHistory = function () {
    const s = ER.state;
    s.history.push(JSON.stringify(s.project));
    if (s.history.length > 100) s.history.shift();
    s.future.length = 0;
  };
  ER.undo = function () {
    const s = ER.state;
    if (!s.history.length) return false;
    s.future.push(JSON.stringify(s.project));
    s.project = JSON.parse(s.history.pop());
    ER.afterRestore();
    return true;
  };
  ER.redo = function () {
    const s = ER.state;
    if (!s.future.length) return false;
    s.history.push(JSON.stringify(s.project));
    s.project = JSON.parse(s.future.pop());
    ER.afterRestore();
    return true;
  };
  ER.afterRestore = function () {
    const s = ER.state;
    if (s.selection && !ER.findClip(s.selection)) s.selection = null;
    s.currentTime = Math.max(0, Math.min(s.currentTime, ER.projectDuration()));
    s.editSession = false;
    ER.markDirty();
    if (ER.hooks.restored) ER.hooks.restored();
  };

  // ---------- 查询 ----------
  ER.findClip = function (id) {
    const tracks = ER.state.project.tracks;
    for (let ti = 0; ti < tracks.length; ti++) {
      const track = tracks[ti];
      for (let ci = 0; ci < track.clips.length; ci++) {
        if (track.clips[ci].id === id) return { clip: track.clips[ci], track, ti, ci };
      }
    }
    return null;
  };
  ER.selected = function () {
    if (!ER.state.selection) return null;
    return ER.findClip(ER.state.selection);
  };
  ER.effectiveDuration = function (clip) {
    const dur = Math.max(0, U.num(clip.duration));
    const speed = U.clamp(U.num(clip.speed, 1) || 1, 0.1, 16);
    const media = clip.mediaId ? ER.state.project.media[clip.mediaId] : null;
    if ((clip.type === 'video' || clip.type === 'audio') && media && U.num(media.duration) > 0) {
      const remain = Math.max(0, U.num(media.duration) - U.num(clip.inPoint));
      return Math.max(0, Math.min(dur, remain / speed));
    }
    return dur;
  };
  ER.projectDuration = function () {
    let end = 0;
    for (const tr of ER.state.project.tracks) {
      for (const c of tr.clips) end = Math.max(end, U.num(c.start) + ER.effectiveDuration(c));
    }
    return end;
  };
  ER.totalClips = function () {
    return ER.state.project.tracks.reduce((n, t) => n + t.clips.length, 0);
  };
  ER.trackOfClip = function (clipId) {
    const f = ER.findClip(clipId);
    return f ? f.track : null;
  };
  ER.trackKindForClip = function (clip) {
    return clip.type === 'audio' ? 'audio' : 'video';
  };
  ER.canHaveAudio = function (clip) {
    if (clip.type === 'audio') return true;
    if (clip.type === 'video' && clip.mediaId) {
      const m = ER.state.project.media[clip.mediaId];
      return !!(m && m.hasAudio);
    }
    return false;
  };

  // ---------- 媒体库 ----------
  /** 确保项目的媒体库数据结构完整：分类列表 + 素材排序（旧项目自动补齐） */
  ER.ensureLibrary = function (p) {
    p = p || ER.state.project;
    if (!p.media || typeof p.media !== 'object') p.media = {};
    if (!p.library || typeof p.library !== 'object') p.library = {};
    if (!Array.isArray(p.library.categories)) p.library.categories = [];
    if (!Array.isArray(p.library.order)) p.library.order = [];
    const seenCat = new Set();
    p.library.categories = p.library.categories
      .filter(c => c && typeof c === 'object' && c.id && !seenCat.has(c.id) && seenCat.add(c.id))
      .map(c => ({ id: String(c.id), name: String(c.name || '未命名分类').slice(0, 40) }));
    const catIds = new Set(p.library.categories.map(c => c.id));
    const ids = Object.keys(p.media);
    const seenId = new Set();
    p.library.order = p.library.order.filter(id => p.media[id] && !seenId.has(id) && seenId.add(id));
    for (const id of ids) if (!seenId.has(id)) { p.library.order.push(id); seenId.add(id); }
    for (const id of ids) {
      const m = p.media[id];
      if (m.categoryId && !catIds.has(m.categoryId)) m.categoryId = '';
      if (!m.categoryId) m.categoryId = '';
    }
    return p.library;
  };

  /** 媒体库中按自定义顺序排列的素材列表 */
  ER.libMediaList = function (p) {
    p = p || ER.state.project;
    ER.ensureLibrary(p);
    return p.library.order.map(id => p.media[id]).filter(Boolean);
  };

  /** 统计某个素材在时间线上被用了多少次 */
  ER.mediaClipCount = function (mediaId) {
    let n = 0;
    for (const tr of ER.state.project.tracks) for (const c of tr.clips) if (c.mediaId === mediaId) n++;
    return n;
  };

  function libText(raw, fallback) {
    const t = String(raw === null || raw === undefined ? '' : raw).replace(/\s+/g, ' ').trim();
    return t || fallback;
  }

  ER.addMediaItems = function (items) {
    const p = ER.state.project;
    const lib = ER.ensureLibrary(p);
    const added = [], errors = [];
    for (const m of items || []) {
      if (!m) continue;
      if (m.error) { errors.push(m); continue; }
      if (p.media[m.id]) { continue; }
      m.categoryId = '';
      p.media[m.id] = m;
      if (!lib.order.includes(m.id)) lib.order.push(m.id);
      added.push(m);
    }
    // 第一个视觉素材决定项目画布
    const isEmpty = ER.totalClips() === 0;
    if (isEmpty && added.length) {
      const firstVisual = added.find(m => m.kind === 'video' || m.kind === 'image');
      if (firstVisual && firstVisual.width && firstVisual.height) {
        p.width = Math.max(2, Math.round(firstVisual.width / 2) * 2);
        p.height = Math.max(2, Math.round(firstVisual.height / 2) * 2);
        if (firstVisual.kind === 'video' && firstVisual.fps) {
          const r = Math.round(firstVisual.fps);
          p.fps = (r >= 1 && r <= 120) ? r : 30;
        }
        if (!p.name || p.name === '未命名项目') {
          p.name = String(firstVisual.name || '').replace(/\.[^.]+$/, '') || '未命名项目';
        }
      }
    }
    return { added, errors };
  };

  function defaultTrackForMedia(p, media) {
    if (media.kind === 'audio') {
      let tr = p.tracks.find(t => t.kind === 'audio');
      if (!tr) { tr = ER.newTrack('audio', 'A1'); p.tracks.push(tr); }
      // 优先最后一根音频轨
      const audios = p.tracks.filter(t => t.kind === 'audio');
      return audios[audios.length - 1];
    }
    const videos = p.tracks.filter(t => t.kind === 'video');
    if (!videos.length) { const tr = ER.newTrack('video', 'V1'); p.tracks.unshift(tr); return tr; }
    return videos[videos.length - 1]; // 最底下的视频轨（V1）
  }
  function trackEnd(track) {
    let end = 0;
    for (const c of track.clips) end = Math.max(end, U.num(c.start) + ER.effectiveDuration(c));
    return end;
  }
  ER.trackEnd = trackEnd;

  ER.addMediaClip = function (mediaId, opts) {
    opts = opts || {};
    const p = ER.state.project;
    const media = p.media[mediaId];
    if (!media) return null;
    let track = opts.trackId ? p.tracks.find(t => t.id === opts.trackId) : null;
    if (!track) track = defaultTrackForMedia(p, media);
    if (track.kind !== (media.kind === 'audio' ? 'audio' : 'video')) track = defaultTrackForMedia(p, media);
    const start = opts.start !== undefined ? Math.max(0, U.round(opts.start, 3)) : U.round(trackEnd(track), 3);
    const dur = media.kind === 'image' ? 5 : Math.max(0.1, Math.min(media.duration || 5, 3600));
    const clip = ER.defaultClip({
      type: media.kind,
      mediaId: media.id,
      name: String(media.name || '').replace(/\.[^.]+$/, ''),
      start,
      duration: U.round(Math.min(dur, opts.duration || dur), 3),
      inPoint: 0,
    });
    if (media.kind === 'image') clip.fadeIn = 0;
    track.clips.push(clip);
    ER.state.selection = clip.id;
    return clip;
  };

  ER.appendMedia = function (mediaId) {
    const p = ER.state.project;
    const media = p.media[mediaId];
    if (!media) return;
    ER.pushHistory();
    const clip = ER.addMediaClip(mediaId);
    ER.markDirty();
    ER.notifyChanged();
    if (clip) {
      ER.toast && ER.toast(`已添加到时间线：${clip.name}`);
      if (ER.followTo) ER.followTo(clip.start);
    }
  };
  ER.defaultTrackForMedia = defaultTrackForMedia;

  // ---------- 媒体库：分类 / 排序 / 重命名 / 删除（均支持 Ctrl+Z 撤销） ----------
  function libChanged() { ER.markDirty(); ER.notifyChanged(); }

  /** 重命名素材；时间线上同名片段跟着改名 */
  ER.renameMedia = function (mediaId, newName) {
    const p = ER.state.project;
    const m = p.media[mediaId];
    if (!m) return false;
    const name = String(newName === null || newName === undefined ? '' : newName).replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
    if (!name || name === m.name) return false;
    const oldBase = String(m.name || '').replace(/\.[^.]+$/, '');
    const oldExt = /\.[^.]+$/.test(String(m.name || '')) ? String(m.name).match(/\.[^.]+$/)[0] : '';
    const newHasExt = /\.[^.]+$/.test(name) && oldExt !== '';
    ER.pushHistory();
    m.name = newHasExt ? name : (oldExt ? name + oldExt : name);
    const newBase = String(m.name).replace(/\.[^.]+$/, '');
    for (const tr of p.tracks) for (const c of tr.clips) {
      if (c.mediaId === mediaId && c.name === oldBase) c.name = newBase;
    }
    libChanged();
    return true;
  };

  ER.addLibCategory = function (name) {
    const p = ER.state.project;
    const lib = ER.ensureLibrary(p);
    const nm = libText(name, '');
    if (!nm) return { error: '分类名称不能为空' };
    if (lib.categories.some(c => c.name.toLowerCase() === nm.toLowerCase())) return { error: '已经有同名分类了' };
    ER.pushHistory();
    const cat = { id: U.uid('cat'), name: nm.slice(0, 40) };
    lib.categories.push(cat);
    libChanged();
    return cat;
  };

  ER.renameLibCategory = function (id, name) {
    const p = ER.state.project;
    const lib = ER.ensureLibrary(p);
    const cat = lib.categories.find(c => c.id === id);
    if (!cat) return { error: '分类不存在' };
    const nm = libText(name, '');
    if (!nm) return { error: '分类名称不能为空' };
    if (lib.categories.some(c => c.id !== id && c.name.toLowerCase() === nm.toLowerCase())) return { error: '已经有同名分类了' };
    if (cat.name === nm) return cat;
    ER.pushHistory();
    cat.name = nm.slice(0, 40);
    libChanged();
    return cat;
  };

  ER.deleteLibCategory = function (id) {
    const p = ER.state.project;
    const lib = ER.ensureLibrary(p);
    if (!lib.categories.some(c => c.id === id)) return false;
    ER.pushHistory();
    lib.categories = lib.categories.filter(c => c.id !== id);
    for (const m of Object.values(p.media)) if (m.categoryId === id) m.categoryId = '';
    libChanged();
    return true;
  };

  /** 移动单个素材到分类；categoryId 为空字符串表示「未分类」 */
  ER.moveMediaToCategory = function (mediaId, categoryId) {
    const p = ER.state.project;
    const lib = ER.ensureLibrary(p);
    const m = p.media[mediaId];
    if (!m) return false;
    const cid = categoryId || '';
    if (cid && !lib.categories.some(c => c.id === cid)) return false;
    if ((m.categoryId || '') === cid) return false;
    ER.pushHistory();
    m.categoryId = cid;
    libChanged();
    return true;
  };

  /** 批量移动素材到分类（如按分类导入），只记一步历史 */
  ER.moveMediaToCategoryBatch = function (mediaIds, categoryId) {
    const p = ER.state.project;
    const lib = ER.ensureLibrary(p);
    const cid = categoryId || '';
    if (cid && !lib.categories.some(c => c.id === cid)) return 0;
    const targets = (mediaIds || []).map(id => p.media[id]).filter(m => m && (m.categoryId || '') !== cid);
    if (!targets.length) return 0;
    ER.pushHistory();
    for (const m of targets) m.categoryId = cid;
    libChanged();
    return targets.length;
  };

  /** 调整素材在媒体库里的顺序：top / up / down / bottom */
  ER.moveMediaOrder = function (mediaId, where) {
    const p = ER.state.project;
    const lib = ER.ensureLibrary(p);
    const i = lib.order.indexOf(mediaId);
    if (i < 0) return false;
    let j = i;
    if (where === 'top') j = 0;
    else if (where === 'bottom') j = lib.order.length - 1;
    else if (where === 'up') j = Math.max(0, i - 1);
    else if (where === 'down') j = Math.min(lib.order.length - 1, i + 1);
    else return false;
    if (j === i) return false;
    ER.pushHistory();
    lib.order.splice(i, 1);
    lib.order.splice(j, 0, mediaId);
    libChanged();
    return true;
  };

  /** 只移除该素材在时间线上的片段，素材仍保留在媒体库 */
  ER.removeMediaClips = function (mediaId) {
    const p = ER.state.project;
    if (!p.media[mediaId]) return 0;
    let n = 0;
    const removedIds = new Set();
    for (const tr of p.tracks) {
      if (tr.locked) continue;
      const keep = [];
      for (const c of tr.clips) {
        if (c.mediaId === mediaId) { removedIds.add(c.id); n++; } else keep.push(c);
      }
      tr.clips = keep;
    }
    if (!n) return 0;
    ER.pushHistory();
    if (removedIds.has(ER.state.selection)) ER.state.selection = null;
    libChanged();
    return n;
  };

  /** 从媒体库删除素材：同时删除它的转录、分类记录与时间线上的片段（可撤销） */
  ER.removeMedia = function (mediaId) {
    const p = ER.state.project;
    if (!p.media[mediaId]) return false;
    ER.pushHistory();
    const removedIds = new Set();
    for (const tr of p.tracks) {
      const keep = [];
      for (const c of tr.clips) {
        if (c.mediaId === mediaId) removedIds.add(c.id); else keep.push(c);
      }
      tr.clips = keep;
    }
    if (removedIds.has(ER.state.selection)) ER.state.selection = null;
    if (p.transcripts) delete p.transcripts[mediaId];
    delete p.media[mediaId];
    const lib = ER.ensureLibrary(p);
    lib.order = lib.order.filter(id => id !== mediaId);
    if (ER.state.selectedMediaId === mediaId) ER.state.selectedMediaId = null;
    libChanged();
    return true;
  };

  ER.addText = function (opts) {
    opts = opts || {};
    const p = ER.state.project;
    ER.pushHistory();
    const videos = p.tracks.filter(t => t.kind === 'video');
    let track = videos[0];
    if (!track) { track = ER.newTrack('video', 'V1'); p.tracks.unshift(track); }
    let start = Math.max(0, U.round(opts.start !== undefined ? opts.start : (ER.state.currentTime || 0), 3));
    // 避免和同一轨上的已有片段重叠：放到最近的空位
    const covering = track.clips.find(c => start >= c.start - 0.001 && start < c.start + ER.effectiveDuration(c) - 0.001);
    if (covering) start = U.round(covering.start + ER.effectiveDuration(covering), 3);
    const clip = ER.defaultClip({
      type: 'text', name: '标题文本', start, duration: opts.duration || 3,
      text: {
        content: opts.content || '输入标题文字', fontSize: 8, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.55,
        bold: true, fontFamily: 'Microsoft YaHei', posX: 0.5, posY: 0.82,
      },
    });
    track.clips.push(clip);
    ER.state.selection = clip.id;
    ER.markDirty();
    ER.notifyChanged();
    if (ER.followTo) ER.followTo(clip.start);
    return clip;
  };

  ER.addSolid = function (opts) {
    opts = opts || {};
    const p = ER.state.project;
    ER.pushHistory();
    const videos = p.tracks.filter(t => t.kind === 'video');
    let track = videos[0];
    if (!track) { track = ER.newTrack('video', 'V1'); p.tracks.unshift(track); }
    let start = Math.max(0, U.round(opts.start !== undefined ? opts.start : (ER.state.currentTime || 0), 3));
    const covering = track.clips.find(c => start >= c.start - 0.001 && start < c.start + ER.effectiveDuration(c) - 0.001);
    if (covering) start = U.round(covering.start + ER.effectiveDuration(covering), 3);
    const clip = ER.defaultClip({ type: 'solid', name: '纯色背景', start, duration: opts.duration || 3, solidColor: '#ff4a1c' });
    track.clips.push(clip);
    ER.state.selection = clip.id;
    ER.markDirty();
    ER.notifyChanged();
    if (ER.followTo) ER.followTo(clip.start);
    return clip;
  };

  ER.addTrack = function (kind) {
    const p = ER.state.project;
    ER.pushHistory();
    const same = p.tracks.filter(t => t.kind === kind);
    let max = 0;
    same.forEach(t => { const m = /(\d+)$/.exec(t.name || ''); if (m) max = Math.max(max, Number(m[1])); });
    max = Math.max(max, same.length);
    const name = (kind === 'video' ? 'V' : 'A') + (max + 1);
    const tr = ER.newTrack(kind, name);
    if (kind === 'video') {
      const firstAudio = p.tracks.findIndex(t => t.kind === 'audio');
      if (firstAudio >= 0) p.tracks.splice(firstAudio, 0, tr); else p.tracks.push(tr);
    } else {
      p.tracks.push(tr);
    }
    ER.markDirty();
    ER.notifyChanged();
  };

  ER.removeTrack = function (trackId) {
    const p = ER.state.project;
    const idx = p.tracks.findIndex(t => t.id === trackId);
    if (idx < 0) return;
    if (p.tracks[idx].clips.length) { ER.toast && ER.toast('轨道上还有片段，先清空再删除轨道'); return; }
    const same = p.tracks.filter(t => t.kind === p.tracks[idx].kind);
    if (same.length <= 1) { ER.toast && ER.toast('至少保留一根' + (p.tracks[idx].kind === 'video' ? '视频' : '音频') + '轨'); return; }
    ER.pushHistory();
    p.tracks.splice(idx, 1);
    ER.markDirty();
    ER.notifyChanged();
  };

  // ---------- 编辑操作 ----------
  function doSplit(clip, t) {
    const fps = ER.state.project.fps || 30;
    const minDur = Math.max(1 / fps, 0.04);
    const eff = ER.effectiveDuration(clip);
    if (t <= clip.start + minDur * 0.9 || t >= clip.start + eff - minDur * 0.9) return false;
    const leftDur = U.round(t - clip.start, 4);
    const orig = U.clone(clip);
    clip.duration = leftDur;
    clip.fadeOut = Math.min(U.num(clip.fadeOut), leftDur);
    clip.audioFadeOut = Math.min(U.num(clip.audioFadeOut), leftDur);
    const right = U.clone(orig);
    right.id = U.uid('clip');
    right.start = U.round(t, 4);
    right.duration = U.round(orig.duration - leftDur, 4);
    right.transitionIn = null; // 入场转场属于原来的开头，分割出的后半段不再带转场
    if (right.type === 'video' || right.type === 'audio') {
      right.inPoint = U.round(U.num(orig.inPoint) + leftDur * (U.num(orig.speed, 1) || 1), 4);
    }
    right.fadeIn = Math.min(U.num(orig.fadeIn), right.duration);
    right.audioFadeIn = Math.min(U.num(orig.audioFadeIn), right.duration);
    // 同一个数组里插入到原片段后面
    const found = ER.findClip(clip.id);
    if (found) found.track.clips.splice(found.ci + 1, 0, right);
    return true;
  }
  ER.splitClip = function (clipId, t) {
    const f = ER.findClip(clipId);
    if (!f || f.track.locked) return false;
    if (t <= f.clip.start || t >= f.clip.start + ER.effectiveDuration(f.clip)) return false;
    const snapshot = JSON.stringify(ER.state.project);
    if (!doSplit(f.clip, t)) return false;
    ER.state.history.push(snapshot);
    if (ER.state.history.length > 100) ER.state.history.shift();
    ER.state.future.length = 0;
    ER.markDirty();
    ER.notifyChanged();
    if (ER.followTo) ER.followTo(t);
    return true;
  };
  ER.splitAtPlayhead = function () {
    const t = ER.state.currentTime;
    const p = ER.state.project;
    const sel = ER.selected();
    let targets = [];
    if (sel && !sel.track.locked && t > sel.clip.start && t < sel.clip.start + ER.effectiveDuration(sel.clip)) {
      targets = [sel.clip];
    } else {
      for (const tr of p.tracks) {
        if (tr.locked) continue;
        for (const c of tr.clips) {
          if (t > c.start + 0.001 && t < c.start + ER.effectiveDuration(c) - 0.001) targets.push(c);
        }
      }
    }
    if (!targets.length) { ER.toast && ER.toast('把播放头放到要分割的片段上，或先选中片段'); return; }
    const snapshot = JSON.stringify(p);
    let n = 0;
    for (const c of targets) { if (doSplit(c, t)) n++; }
    if (!n) return;
    ER.state.history.push(snapshot);
    if (ER.state.history.length > 100) ER.state.history.shift();
    ER.state.future.length = 0;
    ER.markDirty();
    ER.notifyChanged();
    if (ER.followTo) ER.followTo(t);
    ER.toast && ER.toast(`已分割 ${n} 个片段`);
  };

  ER.deleteSelected = function (ripple) {
    const sel = ER.selected();
    if (!sel) { ER.toast && ER.toast('先选中要删除的片段'); return; }
    if (sel.track.locked) { ER.toast && ER.toast('轨道已锁定'); return; }
    ER.pushHistory();
    const { clip, track } = sel;
    const end = clip.start + ER.effectiveDuration(clip);
    const dur = clip.duration;
    track.clips = track.clips.filter(c => c.id !== clip.id);
    if (ripple) {
      for (const c of track.clips) {
        if (c.start >= end - 0.002) c.start = Math.max(0, U.round(c.start - dur, 4));
      }
    }
    ER.state.selection = null;
    ER.markDirty();
    ER.notifyChanged();
  };

  ER.duplicateSelected = function () {
    const sel = ER.selected();
    if (!sel) { ER.toast && ER.toast('先选中要复制的片段'); return; }
    if (sel.track.locked) { ER.toast && ER.toast('轨道已锁定'); return; }
    ER.pushHistory();
    const copy = U.clone(sel.clip);
    copy.id = U.uid('clip');
    copy.transitionIn = null; // 复制出来的片段不要自动带上和原片段之间的转场
    copy.start = U.round(sel.clip.start + ER.effectiveDuration(sel.clip), 4);
    sel.track.clips.splice(sel.ci + 1, 0, copy);
    ER.state.selection = copy.id;
    ER.markDirty();
    ER.notifyChanged();
    if (ER.followTo) ER.followTo(copy.start);
  };

  ER.detachAudio = function () {
    const sel = ER.selected();
    if (!sel) { ER.toast && ER.toast('先选中一个带声音的视频片段'); return; }
    const { clip, track } = sel;
    if (clip.type !== 'video') { ER.toast && ER.toast('只有视频片段可以分离音频'); return; }
    if (!ER.canHaveAudio(clip)) { ER.toast && ER.toast('这个片段没有音频'); return; }
    if (track.locked) return;
    const p = ER.state.project;
    ER.pushHistory();
    let audioTracks = p.tracks.filter(t => t.kind === 'audio');
    let target = audioTracks[0];
    if (!target) { target = ER.newTrack('audio', 'A1'); p.tracks.push(target); }
    // 找一个该时间段空闲的音频轨，否则就放在第一根音频轨
    const free = audioTracks.find(t => !t.clips.some(c => clip.start < c.start + ER.effectiveDuration(c) - 0.001 && clip.start + ER.effectiveDuration(clip) > c.start + 0.001));
    if (free) target = free;
    const nclip = ER.defaultClip({
      type: 'audio', mediaId: clip.mediaId, name: clip.name + '（音频）',
      start: clip.start, duration: clip.duration, inPoint: clip.inPoint, speed: clip.speed,
      volume: clip.volume, audioFadeIn: clip.audioFadeIn, audioFadeOut: clip.audioFadeOut,
      eq: U.clone(clip.eq || { bass: 0, mid: 0, treble: 0 }),
    });
    target.clips.push(nclip);
    clip.muted = true;
    ER.state.selection = nclip.id;
    ER.markDirty();
    ER.notifyChanged();
    if (ER.followTo) ER.followTo(nclip.start);
    ER.toast && ER.toast('已把音频分离到音频轨');
  };

  ER.freezeAtPlayhead = async function () {
    const t = ER.state.currentTime;
    const p = ER.state.project;
    let target = null;
    const sel = ER.selected();
    if (sel && sel.clip.type === 'video' && t >= sel.clip.start && t <= sel.clip.start + ER.effectiveDuration(sel.clip)) {
      target = sel.clip;
    } else {
      for (const tr of p.tracks) {
        if (tr.kind !== 'video') continue;
        for (const c of tr.clips) {
          if (c.type === 'video' && t >= c.start && t < c.start + ER.effectiveDuration(c)) { target = c; break; }
        }
        if (target) break;
      }
    }
    if (!target) { ER.toast && ER.toast('把播放头移到视频片段上再定格'); return; }
    const media = p.media[target.mediaId];
    if (!media) return;
    const srcTime = U.num(target.inPoint) + Math.max(0, t - target.start) * U.num(target.speed, 1);
    try {
      ER.toast && ER.toast('正在截取当前画面…');
      const frame = await window.api.extractFrame(media.path, srcTime, p.width);
      if (frame.error) throw new Error(frame.error);
      ER.pushHistory();
      p.media[frame.id] = frame;
      const videos = p.tracks.filter(tr => tr.kind === 'video');
      const top = videos[0] || p.tracks[0];
      const clip = ER.defaultClip({
        type: 'image', mediaId: frame.id, name: '定格画面', start: U.round(t, 3), duration: 2,
      });
      top.clips.push(clip);
      ER.state.selection = clip.id;
      ER.markDirty();
      ER.notifyChanged();
      if (ER.followTo) ER.followTo(clip.start);
      ER.toast && ER.toast('已插入 2 秒定格画面');
    } catch (e) {
      ER.toast && ER.toast('定格失败：' + (e.message || e), 'error');
    }
  };

  ER.setSpeed = function (clip, speed) {
    speed = U.clamp(Number(speed) || 1, 0.25, 4);
    const p = ER.state.project;
    const media = clip.mediaId ? p.media[clip.mediaId] : null;
    const oldSpeed = U.num(clip.speed, 1) || 1;
    const srcOut = U.num(clip.inPoint) + U.num(clip.duration) * oldSpeed;
    let newDur = (srcOut - U.num(clip.inPoint)) / speed;
    if (media && U.num(media.duration) > 0) {
      newDur = Math.min(newDur, Math.max(0, U.num(media.duration) - U.num(clip.inPoint)) / speed);
    }
    const minDur = Math.max(1 / (p.fps || 30), 0.04);
    newDur = Math.max(minDur, newDur);
    clip.speed = U.round(speed, 3);
    clip.duration = U.round(newDur, 4);
    clip.fadeIn = Math.min(clip.fadeIn, clip.duration);
    clip.fadeOut = Math.min(clip.fadeOut, clip.duration);
    clip.audioFadeIn = Math.min(clip.audioFadeIn, clip.duration);
    clip.audioFadeOut = Math.min(clip.audioFadeOut, clip.duration);
  };

  ER.getLookName = function (grade) {
    for (const key of Object.keys(ER.LOOKS)) {
      const L = ER.LOOKS[key];
      if (L.exposure === grade.exposure && L.contrast === grade.contrast && L.saturation === grade.saturation && L.temp === grade.temp) return key;
    }
    return 'custom';
  };
  ER.applyLook = function (clip, key) {
    const L = ER.LOOKS[key];
    if (!L) return;
    clip.grade = { exposure: L.exposure, contrast: L.contrast, saturation: L.saturation, temp: L.temp };
  };
  ER.copyGrade = function () {
    const sel = ER.selected();
    if (!sel) return;
    ER.state.clipboardGrade = U.clone(sel.clip.grade || {});
    ER.toast && ER.toast('已复制调色');
  };
  ER.pasteGrade = function () {
    const sel = ER.selected();
    if (!sel || !ER.state.clipboardGrade) { ER.toast && ER.toast('还没有复制过调色'); return; }
    ER.pushHistory();
    sel.clip.grade = U.clone(ER.state.clipboardGrade);
    ER.markDirty();
    ER.notifyChanged();
    ER.toast && ER.toast('已粘贴调色');
  };
  ER.setTransition = function (clip, type) {
    ER.pushHistory();
    const d = Math.min(0.5, clip.duration / 2);
    if (type === 'none') {
      clip.fadeIn = 0; clip.fadeOut = 0; clip.audioFadeIn = 0; clip.audioFadeOut = 0;
    } else if (type === 'in') {
      clip.fadeIn = U.round(d, 3); if (ER.canHaveAudio(clip)) clip.audioFadeIn = U.round(d, 3);
    } else if (type === 'out') {
      clip.fadeOut = U.round(d, 3); if (ER.canHaveAudio(clip)) clip.audioFadeOut = U.round(d, 3);
    } else if (type === 'both') {
      clip.fadeIn = U.round(d, 3); clip.fadeOut = U.round(d, 3);
      if (ER.canHaveAudio(clip)) { clip.audioFadeIn = U.round(d, 3); clip.audioFadeOut = U.round(d, 3); }
    }
    ER.markDirty();
    ER.notifyChanged();
  };

  /** 设置片段与「上一片段」之间的转场：patch = { kind:'none'|'dissolve'|'dipToBlack'|'wipe', duration, dir } */
  ER.setClipTransition = function (clipId, patch) {
    const rec = ER.findClip(clipId);
    if (!rec) return false;
    const T = ER.Transitions;
    if (!T) return false;
    patch = patch || {};
    let cur = T.normalizeTransition(rec.clip.transitionIn) || { kind: 'dissolve', duration: 0.5, dir: 'left' };
    if (patch.kind === 'none') cur = null;
    else {
      if (patch.kind !== undefined) cur.kind = patch.kind;
      if (patch.duration !== undefined) cur.duration = patch.duration;
      if (patch.dir !== undefined) cur.dir = patch.dir;
      cur = T.normalizeTransition(cur);
    }
    ER.pushHistory();
    rec.clip.transitionIn = cur;
    ER.markDirty();
    ER.notifyChanged();
    return true;
  };

  ER.applyEqPreset = function (clip, key) {
    const pre = ER.EQ_PRESETS[key];
    if (!clip || !pre) return false;
    ER.pushHistory();
    clip.eq = { bass: pre.bass, mid: pre.mid, treble: pre.treble, cutRumble: !!pre.cutRumble };
    ER.markDirty();
    ER.notifyChanged();
    return true;
  };

  // ---------- 标记点 / 入出点 / 轨道独奏（对照 Mac 版编辑能力） ----------
  ER.addMarker = function (time, label) {
    const p = ER.state.project;
    const t = Math.max(0, U.round(time === undefined ? ER.state.currentTime : time, 3));
    ER.pushHistory();
    if (!Array.isArray(p.markers)) p.markers = [];
    let n = p.markers.length + 1;
    const mk = { id: U.uid('mk'), time: t, label: String(label || '').trim() || `标记 ${n}`, color: '#ffb020' };
    p.markers.push(mk);
    p.markers.sort((a, b) => a.time - b.time);
    ER.markDirty();
    ER.notifyChanged();
    ER.toast && ER.toast(`已添加标记：${mk.label}（${U.fmtTimecode ? U.fmtTimecode(t, p.fps || 30) : t.toFixed(2) + 's'}）`);
    return mk;
  };
  ER.renameMarker = function (id, label) {
    const p = ER.state.project;
    const mk = (p.markers || []).find(m => m.id === id);
    if (!mk) return false;
    const nm = String(label || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!nm) return false;
    ER.pushHistory();
    mk.label = nm;
    ER.markDirty();
    ER.notifyChanged();
    return true;
  };
  ER.removeMarker = function (id) {
    const p = ER.state.project;
    if (!Array.isArray(p.markers) || !p.markers.some(m => m.id === id)) return false;
    ER.pushHistory();
    p.markers = p.markers.filter(m => m.id !== id);
    ER.markDirty();
    ER.notifyChanged();
    return true;
  };
  ER.clearMarkers = function () {
    const p = ER.state.project;
    if (!Array.isArray(p.markers) || !p.markers.length) return false;
    ER.pushHistory();
    p.markers = [];
    ER.markDirty();
    ER.notifyChanged();
    return true;
  };
  ER.setInPoint = function (t) {
    const p = ER.state.project;
    const tt = Math.max(0, U.round(t === undefined ? ER.state.currentTime : t, 3));
    if (p.outPoint !== null && p.outPoint !== undefined && tt >= p.outPoint - 0.01) p.outPoint = null;
    ER.pushHistory();
    p.inPoint = tt;
    ER.markDirty();
    ER.notifyChanged();
    ER.toast && ER.toast('已设置入点：' + tt.toFixed(2) + 's', null, 1400);
    return p.inPoint;
  };
  ER.setOutPoint = function (t) {
    const p = ER.state.project;
    const dur = ER.projectDuration ? ER.projectDuration() : 0;
    let tt = t === undefined ? (ER.state.currentTime || 0) : Number(t);
    if (!Number.isFinite(tt)) return null;
    if (tt <= 0) tt = dur;
    tt = Math.max(0, U.round(Math.min(tt, Math.max(dur, tt)), 3));
    if (p.inPoint !== null && p.inPoint !== undefined && tt <= p.inPoint + 0.01) { ER.toast && ER.toast('出点要在入点之后', 'error'); return null; }
    ER.pushHistory();
    p.outPoint = tt;
    ER.markDirty();
    ER.notifyChanged();
    ER.toast && ER.toast('已设置出点：' + tt.toFixed(2) + 's', null, 1400);
    return p.outPoint;
  };
  ER.clearInOut = function () {
    const p = ER.state.project;
    if ((p.inPoint === null || p.inPoint === undefined) && (p.outPoint === null || p.outPoint === undefined)) return false;
    ER.pushHistory();
    p.inPoint = null; p.outPoint = null;
    ER.markDirty();
    ER.notifyChanged();
    ER.toast && ER.toast('已清除入出点');
    return true;
  };
  /** 当前生效的导出/预览选区 { start, end, active } */
  ER.effectiveRange = function () {
    const p = ER.state.project;
    const hasIn = p.inPoint !== null && p.inPoint !== undefined && Number.isFinite(Number(p.inPoint));
    const hasOut = p.outPoint !== null && p.outPoint !== undefined && Number.isFinite(Number(p.outPoint));
    const dur = ER.projectDuration ? ER.projectDuration() : 0;
    if (!hasIn && !hasOut) return { start: 0, end: dur, active: false };
    let a = hasIn ? Math.max(0, Number(p.inPoint)) : 0;
    let b = hasOut ? Number(p.outPoint) : dur;
    if (b <= a + 0.02) return { start: 0, end: dur, active: false };
    return { start: a, end: b, active: true };
  };
  ER.setTrackSolo = function (trackId, solo) {
    const p = ER.state.project;
    const tr = p.tracks.find(t => t.id === trackId);
    if (!tr) return false;
    const want = solo === undefined ? !tr.solo : !!solo;
    if (!!tr.solo === want) return false;
    ER.pushHistory();
    tr.solo = want;
    ER.markDirty();
    ER.notifyChanged();
    return true;
  };

  /** 倒放片段：首次使用会调 ffmpeg 生成整段素材的反向缓存（带缓存，之后秒切） */
  ER.reverseClip = async function (clipId) {
    const p = ER.state.project;
    const rec = ER.findClip(clipId);
    if (!rec) return false;
    const clip = rec.clip;
    if (clip.type !== 'video' && clip.type !== 'audio') { ER.toast && ER.toast('只有视频或音频片段可以倒放', 'error'); return false; }
    const media = clip.mediaId ? p.media[clip.mediaId] : null;
    if (!media || !media.path) { ER.toast && ER.toast('找不到素材文件', 'error'); return false; }
    if (clip.reversed) {
      ER.pushHistory();
      clip.reversed = false;
      ER.markDirty(); ER.notifyChanged();
      ER.toast && ER.toast('已取消倒放');
      return true;
    }
    if (!media.reversedPath) {
      if (!window.api || !window.api.reverseMedia) { ER.toast && ER.toast('当前环境不支持倒放', 'error'); return false; }
      ER.toast && ER.toast('正在生成倒放缓存，请稍候…', null, 2200);
      let res = null;
      try { res = await window.api.reverseMedia(media.path, media.duration); } catch (e) { res = { ok: false, error: e.message || String(e) }; }
      if (!res || !res.ok) { ER.toast && ER.toast('倒放失败：' + ((res && res.error) || '未知错误'), 'error', 3600); return false; }
      ER.pushHistory();
      media.reversedPath = res.path;
      clip.reversed = true;
    } else {
      ER.pushHistory();
      clip.reversed = true;
    }
    ER.markDirty();
    ER.notifyChanged();
    ER.toast && ER.toast('已倒放：' + (clip.name || '片段'));
    return true;
  };

  ER.setProjectRatio = function (key) {
    const r = ER.RATIOS[key];
    const p = ER.state.project;
    if (!r) return;
    ER.pushHistory();
    if (key === 'original') {
      p.width = 1920; p.height = 1080; p.fps = p.fps || 30;
    } else {
      const short = Math.min(p.width, p.height) || 1080;
      if (r.w >= r.h) { p.height = short; p.width = Math.round(short * r.w / r.h); }
      else { p.width = short; p.height = Math.round(short * r.h / r.w); }
      p.width = Math.round(p.width / 2) * 2; p.height = Math.round(p.height / 2) * 2;
    }
    ER.markDirty();
    ER.notifyChanged();
  };

  /** 按短边设定项目分辨率（保持当前画幅比例）：1080 / 1440(2K) / 2160(4K UHD) */
  ER.setProjectResolution = function (shortSide) {
    const p = ER.state.project;
    const target = Number(shortSide);
    if (!target || !Number.isFinite(target)) return;
    const minSide = Math.min(p.width, p.height) || 1080;
    if (Math.abs(minSide - target) < 2) return;
    ER.pushHistory();
    const scale = target / minSide;
    p.width = Math.max(2, Math.round(p.width * scale / 2) * 2);
    p.height = Math.max(2, Math.round(p.height * scale / 2) * 2);
    ER.markDirty();
    ER.notifyChanged();
    ER.toast && ER.toast(`项目分辨率已设为 ${p.width} × ${p.height}`);
  };

  // ---------- 项目规范化（打开/恢复时容错） ----------
  ER.normalizeProject = function (raw) {
    if (!raw || typeof raw !== 'object') throw new Error('项目文件格式不正确');
    const p = raw;
    p.version = p.version || 1;
    p.name = p.name || '未命名项目';
    p.width = Math.max(2, Math.round(U.num(p.width, 1920) / 2) * 2);
    p.height = Math.max(2, Math.round(U.num(p.height, 1080) / 2) * 2);
    p.fps = U.clamp(U.num(p.fps, 30) || 30, 1, 120);
    p.media = p.media || {};
    // 自动字幕：每个素材的识别结果 + 字幕轨设置
    p.transcripts = (p.transcripts && typeof p.transcripts === 'object' && !Array.isArray(p.transcripts)) ? p.transcripts : {};
    for (const mid of Object.keys(p.transcripts)) {
      const t = p.transcripts[mid];
      if (!t || !Array.isArray(t.segments)) { delete p.transcripts[mid]; continue; }
      t.language = t.language || '';
      t.segments = t.segments
        .map(s => ({ start: Math.max(0, U.num(s.start)), end: Math.max(0, U.num(s.end)), text: String(s.text || '').trim() }))
        .filter(s => s.text && s.end > s.start)
        .sort((a, b) => a.start - b.start);
      if (!t.segments.length) delete p.transcripts[mid];
    }
    const capDef = { enabled: false, hidden: false, style: { size: 5.5, y: 0.84, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.55, bold: true, fontFamily: 'Microsoft YaHei' } };
    const rawCap = (p.captions && typeof p.captions === 'object') ? p.captions : {};
    p.captions = Object.assign(capDef, rawCap, { style: Object.assign(capDef.style, rawCap.style || {}) });
    p.captions.style.size = U.clamp(U.num(p.captions.style.size, 5.5), 2.5, 14);
    p.captions.style.y = U.clamp(U.num(p.captions.style.y, 0.84), 0.05, 0.97);
    p.captions.style.bgOpacity = U.clamp(U.num(p.captions.style.bgOpacity, 0.55), 0, 1);
    p.captions.enabled = !!p.captions.enabled;
    p.captions.hidden = !!p.captions.hidden;
    if (!Array.isArray(p.tracks) || !p.tracks.length) {
      const fresh = ER.createProject();
      p.tracks = fresh.tracks;
    }
    if (!p.tracks.some(t => t.kind === 'video')) p.tracks.unshift(ER.newTrack('video', 'V1'));
    if (!p.tracks.some(t => t.kind === 'audio')) {
      const fresh = ER.createProject();
      p.tracks.push(fresh.tracks[2], fresh.tracks[3]);
    }
    p.tracks.forEach(tr => {
      tr.id = tr.id || U.uid('tr');
      tr.kind = tr.kind === 'audio' ? 'audio' : 'video';
      tr.name = tr.name || (tr.kind === 'video' ? 'V' : 'A');
      tr.muted = !!tr.muted; tr.hidden = !!tr.hidden; tr.locked = !!tr.locked; tr.solo = !!tr.solo;
      tr.clips = Array.isArray(tr.clips) ? tr.clips : [];
      tr.clips = tr.clips.map(c => {
        const d = ER.defaultClip({});
        const merged = Object.assign(d, c);
        merged.id = c.id || U.uid('clip');
        merged.grade = Object.assign({ exposure: 0, contrast: 0, saturation: 0, temp: 0 }, c.grade || {});
        merged.eq = Object.assign({ bass: 0, mid: 0, treble: 0, cutRumble: false }, c.eq || {});
        merged.transitionIn = ER.Transitions ? ER.Transitions.normalizeTransition(c.transitionIn) : null;
        if (!['linear', 'smooth', 'exp'].includes(merged.fadeCurve)) merged.fadeCurve = 'linear';
        merged.reversed = !!merged.reversed;
        merged.voiceIso = !!merged.voiceIso;
        if (merged.type === 'text') merged.text = Object.assign({ content: '', fontSize: 8, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.55, bold: true, fontFamily: 'Microsoft YaHei', posX: 0.5, posY: 0.82 }, c.text || {});
        merged.start = Math.max(0, U.num(merged.start));
        merged.duration = Math.max(0.04, U.num(merged.duration, 1));
        merged.inPoint = Math.max(0, U.num(merged.inPoint));
        merged.speed = U.clamp(U.num(merged.speed, 1) || 1, 0.1, 16);
        return merged;
      });
    });
    // 媒体库：分类与顺序（旧项目没有这两项时自动补齐）
    ER.ensureLibrary(p);
    // 标记点 / 入出点（旧项目自动补齐）
    if (!Array.isArray(p.markers)) p.markers = [];
    p.markers = p.markers
      .filter(m => m && Number.isFinite(Number(m.time)))
      .map((m, i) => ({ id: String(m.id || U.uid('mk')), time: Math.max(0, U.num(m.time)), label: String(m.label || `标记 ${i + 1}`).slice(0, 40), color: m.color || '#ffb020' }))
      .sort((a, b) => a.time - b.time);
    p.inPoint = (p.inPoint === null || p.inPoint === undefined || !Number.isFinite(Number(p.inPoint))) ? null : Math.max(0, Number(p.inPoint));
    p.outPoint = (p.outPoint === null || p.outPoint === undefined || !Number.isFinite(Number(p.outPoint))) ? null : Math.max(0, Number(p.outPoint));
    return p;
  };
})();