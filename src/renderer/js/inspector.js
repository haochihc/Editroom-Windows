/* Editroom for Windows — 右侧属性检查器 */
(function () {
  const U = ER.util;

  function pct(v, min, max) { return U.clamp((v - min) / (max - min) * 100, 0, 100).toFixed(1) + '%'; }

  function rangeRow(o) {
    return `<div class="field-row">
      <div class="field-top">
        <span class="field-label">${o.label}${o.reset ? `<span class="field-reset" data-reset="${o.key}" title="恢复默认值">重置</span>` : ''}</span>
        <span class="field-value" data-v="${o.key}">${o.fmt(o.value)}</span>
      </div>
      <input type="range" data-key="${o.key}" min="${o.min}" max="${o.max}" step="${o.step}" value="${o.value}" style="--p:${pct(o.value, o.min, o.max)}">
    </div>`;
  }
  function secTitle(text, iconName, right) {
    return `<div class="sec-title">${iconName ? ER.icon(iconName, 13) : ''}<span>${text}</span>${right || ''}</div>`;
  }
  function signed(v) { return (v > 0 ? '+' : '') + v; }

  ER.Inspector = {
    init() {
      document.getElementById('inspectorBody').addEventListener('click', (e) => {
        const chip = e.target.closest('[data-look]');
        if (chip) {
          const sel = ER.selected(); if (!sel) return;
          ER.pushHistory();
          ER.applyLook(sel.clip, chip.dataset.look);
          ER.markDirty(); ER.notifyChanged();
        }
      });
    },

    render() {
      const body = document.getElementById('inspectorBody');
      const sel = ER.selected();
      const mid = ER.state.selectedMediaId;
      if (!sel && mid && ER.state.project.media[mid]) {
        body.innerHTML = this.mediaHtml(mid);
        this.bindMedia(body, mid);
        ER.hydrateIcons(body);
        return;
      }
      if (!sel) {
        body.innerHTML = this.projectHtml();
        this.bindProject(body);
      } else {
        body.innerHTML = this.clipHtml(sel.clip, sel.track);
        this.bindClip(body, sel.clip, sel.track);
      }
      ER.hydrateIcons(body);
    },

    // =============== 媒体库选中面板 ===============
    mediaHtml(mediaId) {
      const p = ER.state.project;
      const m = p.media[mediaId];
      if (!m) return this.projectHtml();
      const lib = ER.ensureLibrary(p);
      const kindLabel = m.kind === 'video' ? '视频' : m.kind === 'audio' ? '音频' : '图片';
      const dur = m.kind === 'image' ? '静态图片' : U.fmtDur(m.duration || 0);
      const clipCount = ER.mediaClipCount(mediaId);
      const onTimeline = clipCount > 0;
      const thumbUrl = m.thumbnail || m.strip || m.waveform || '';
      const isAudio = m.kind === 'audio';
      const preview = isAudio
        ? `<div class="ins-media-thumb audio"><span class="ico" style="opacity:.6;color:var(--dim)">${ER.icon('music', 34)}</span></div>`
        : `<div class="ins-media-thumb" ${thumbUrl ? `style="background-image:url('${thumbUrl}')"` : ''}>${!thumbUrl ? `<span class="ico" style="opacity:.5;color:var(--faint)">${ER.icon(m.kind === 'image' ? 'image' : 'video', 34)}</span>` : ''}</div>`;
      const baseName = String(m.name || '').replace(/\.[^.]+$/, '');
      const catOpts = [`<option value="">未分类</option>`].concat(lib.categories.map(c => `<option value="${U.esc(c.id)}" ${c.id === m.categoryId ? 'selected' : ''}>${U.esc(c.name)}</option>`)).join('');
      return `
        <div class="ins-title-row">
          <span class="ins-type-ico">${ER.icon(m.kind === 'audio' ? 'music' : m.kind === 'image' ? 'image' : 'video', 15)}</span>
          <span class="ins-name">${U.esc(baseName || '素材')}</span>
          <button class="ins-mini-btn" id="insMediaDeselect" title="取消选中素材（回到项目概览）">${ER.icon('x', 13)}</button>
        </div>
        <div class="ins-sub">媒体库素材 · ${kindLabel}${m.kind !== 'image' ? ` · ${dur}` : ''}</div>

        <div class="ins-media-preview">${preview}
          <div class="ins-media-meta">
            <div class="stat-grid">
              <div class="stat"><div class="stat-k">类型</div><div class="stat-v">${kindLabel}</div></div>
              <div class="stat"><div class="stat-k">时长</div><div class="stat-v">${dur}</div></div>
              ${m.width && m.height ? `<div class="stat"><div class="stat-k">尺寸</div><div class="stat-v">${m.width}×${m.height}</div></div>` : ''}
              ${m.fps ? `<div class="stat"><div class="stat-k">帧率</div><div class="stat-v">${m.fps} fps</div></div>` : ''}
              <div class="stat"><div class="stat-k">时间线片段</div><div class="stat-v">${clipCount} 个</div></div>
            </div>
          </div>
        </div>

        <div class="sec">
          ${secTitle('素材', 'folder')}
          <div class="field-row">
            <div class="field-top"><span class="field-label">素材名称</span></div>
            <input class="inp" id="insMediaName" value="${U.esc(baseName)}" spellcheck="false" maxlength="120">
          </div>
          <div class="field-row">
            <div class="field-top"><span class="field-label">分类</span></div>
            <select class="inp" id="insMediaCat">${catOpts}</select>
          </div>
          <div class="ins-media-actions">
            <button class="btn small accent" id="insMediaAdd">${ER.icon('plus', 13)}添加到时间线末尾</button>
            <button class="btn small" id="insMediaAddPlayhead">${ER.icon('play', 13)}添加到播放头位置</button>
          </div>
          <div class="ins-media-actions">
            <button class="btn small" id="insMediaRename">${ER.icon('edit', 13)}重命名…</button>
            <button class="btn small" id="insMediaSaveCopy">${ER.icon('save', 13)}保存副本到…</button>
          </div>
          <div class="ins-media-actions">
            <button class="btn small" id="insMediaReveal">${ER.icon('folder', 13)}在文件夹中显示</button>
            <button class="btn small" id="insMediaCopyPath">${ER.icon('copy', 13)}复制路径</button>
          </div>
          <div class="ins-media-actions">
            <button class="btn small" id="insMediaRemoveClips" ${onTimeline ? '' : 'disabled'}>${ER.icon('razor', 13)}移除时间线片段${onTimeline ? `（${clipCount}）` : ''}</button>
            <button class="btn small danger" id="insMediaDelete">${ER.icon('trash', 13)}从媒体库删除</button>
          </div>
          <div class="ins-media-path" title="${U.esc(m.path || '')}">${U.esc(m.path || '（无本地路径）')}</div>
        </div>`;
    },

    bindMedia(body, mediaId) {
      const p = ER.state.project;
      const m = p.media[mediaId];
      if (!m) return;
      const $ = (id) => body.querySelector('#' + id);
      const deselect = $('insMediaDeselect');
      if (deselect) deselect.addEventListener('click', () => { ER.state.selectedMediaId = null; if (ER.Library) ER.Library.updateSelection(); this.render(); });
      const nameInp = $('insMediaName');
      if (nameInp) {
        const commit = () => {
          const v = nameInp.value.trim();
          const curBase = String(m.name || '').replace(/\.[^.]+$/, '');
          if (!v || v === curBase) { nameInp.value = curBase; return; }
          if (ER.renameMedia(mediaId, v)) { ER.toast && ER.toast('已重命名'); if (ER.Library) ER.Library.render(); }
          this.render();
        };
        nameInp.addEventListener('change', commit);
        nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nameInp.blur(); } });
      }
      const catSel = $('insMediaCat');
      if (catSel) {
        catSel.addEventListener('change', () => {
          if (ER.Library) ER.Library.moveToCategory(mediaId, catSel.value);
          else ER.moveMediaToCategory(mediaId, catSel.value);
          if (ER.Library) ER.Library.render();
          this.render();
        });
      }
      const on = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };
      on('insMediaAdd', () => { ER.appendMedia(mediaId); });
      on('insMediaAddPlayhead', () => { if (ER.Library) ER.Library.addAtPlayhead(mediaId); });
      on('insMediaRename', () => { if (ER.Library) ER.Library.promptRenameMedia(mediaId); });
      on('insMediaSaveCopy', () => { if (ER.Library) ER.Library.saveCopy(mediaId); });
      on('insMediaReveal', () => { if (ER.Library) ER.Library.showInFolder(mediaId); });
      on('insMediaCopyPath', () => { if (ER.Library) ER.Library.copyPath(mediaId); });
      on('insMediaRemoveClips', () => { if (ER.Library) ER.Library.removeClipsOf(mediaId); this.render(); });
      on('insMediaDelete', () => { if (ER.Library) ER.Library.confirmDeleteMedia(mediaId); });
    },

    // =============== 项目面板 ===============
    projectHtml() {
      const p = ER.state.project;
      const dur = ER.projectDuration();
      const clipCount = ER.totalClips();
      const ratio = p.width / p.height;
      let activeRatio = '';
      for (const k of Object.keys(ER.RATIOS)) {
        if (k === 'original') continue;
        const r = ER.RATIOS[k];
        if (Math.abs(ratio - r.w / r.h) < 0.012) activeRatio = k;
      }
      const chips = Object.keys(ER.RATIOS).filter(k => k !== 'original').map(k =>
        `<button class="chip ${activeRatio === k ? 'active' : ''}" data-ratio="${k}">${ER.RATIOS[k].name}</button>`).join('');
      const minSide = Math.min(p.width, p.height) || 1080;
      const resChips = [[1080, '1080p'], [1440, '2K'], [2160, '4K UHD']].map(([v, label]) =>
        `<button class="chip ${Math.abs(minSide - v) < 20 ? 'active' : ''}" data-proj-res="${v}" title="短边 ${v}px，按当前画幅比例换算">${label}</button>`).join('');
      const keys = [
        ['播放 / 暂停', '空格'], ['在播放头处分割', 'S / Ctrl+K'], ['删除 / 波纹删除', 'Delete / Shift+Del'],
        ['复制所选片段', 'Ctrl+D'], ['撤销 / 重做', 'Ctrl+Z / Ctrl+Shift+Z'], ['逐帧移动', '← →'],
        ['导入素材', 'Ctrl+I'], ['导出视频', 'Ctrl+E'],
      ];
      const rng = ER.effectiveRange ? ER.effectiveRange() : { active: false };
          const inSet = p.inPoint !== null && p.inPoint !== undefined;
          const outSet = p.outPoint !== null && p.outPoint !== undefined;
          const mkList = (p.markers || []).map(m => `<div class="mk-row" data-mk-row="${U.esc(m.id)}">
            <button class="mk-jump" data-proj-marker="${U.esc(m.id)}" title="点击跳到这个标记">${U.fmtTimecode ? U.fmtTimecode(m.time, p.fps || 30) : m.time.toFixed(2) + 's'}</button>
            <span class="mk-label" title="${U.esc(m.label)}">${U.esc(m.label)}</span>
            <button class="mk-del" data-proj-marker-del="${U.esc(m.id)}" title="删除标记">${ER.icon('x', 11)}</button>
          </div>`).join('');
          return `
        <div class="ins-title-row"><span class="ins-type-ico">${ER.icon('sparkle', 15)}</span><span class="ins-name">项目概览</span></div>
        <div class="ins-sub">还没有选中片段。点击时间线上的片段可以调整速度、调色、文字和声音。</div>
        <div class="sec">
          ${secTitle('项目', 'folder')}
          <div class="field-row">
            <div class="field-top"><span class="field-label">项目名称</span></div>
            <input class="inp proj-name-inp" id="projNameInp" value="${U.esc(p.name)}" spellcheck="false" maxlength="60">
          </div>
          <div class="stat-grid">
            <div class="stat"><div class="stat-k">画布</div><div class="stat-v">${p.width} × ${p.height}</div></div>
            <div class="stat"><div class="stat-k">帧率</div><div class="stat-v">${p.fps} fps</div></div>
            <div class="stat"><div class="stat-k">总时长</div><div class="stat-v">${U.fmtDur(dur)}</div></div>
            <div class="stat"><div class="stat-k">片段 / 轨道</div><div class="stat-v">${clipCount} / ${p.tracks.length}</div></div>
          </div>
        </div>
        <div class="sec">
          ${secTitle('画面比例', 'sliders')}
          <div class="chips">${chips}</div>
          <div class="field-hint">改变画布比例后，素材会等比缩放居中；导出时还可以再单独选择输出比例和尺寸。</div>
        </div>
        <div class="sec">
          ${secTitle('项目分辨率', 'video')}
          <div class="chips">${resChips}</div>
          <div class="field-hint">4K UHD 画布为 3840×2160，预览按实际像素实时解码播放，导出可选原始尺寸或 2160p 4K。</div>
        </div>
        <div class="sec">
          ${secTitle('轨道', 'video')}
          <div class="row2">
            <button class="btn small" data-proj="add-v">${ER.icon('plus', 12)} 视频轨</button>
            <button class="btn small" data-proj="add-a">${ER.icon('plus', 12)} 音频轨</button>
          </div>
        </div>
        <div class="sec">
          ${secTitle('标记与入出点', 'tag')}
          <div class="chips">
            <button class="chip" data-proj-act="add-marker" title="在播放头位置添加标记 (M)">${ER.icon('tag', 11)} 加标记 (M)</button>
            <button class="chip ${inSet ? 'active' : ''}" data-proj-act="set-in" title="把播放头位置设为入点 (I)">入点 (I)</button>
            <button class="chip ${outSet ? 'active' : ''}" data-proj-act="set-out" title="把播放头位置设为出点 (O)">出点 (O)</button>
            ${rng.active ? `<button class="chip" data-proj-act="clear-range" title="清除入出点选区">清除选区</button>` : ''}
          </div>
          <div class="field-hint">${rng.active ? `当前选区：${U.fmtDur(rng.start)} – ${U.fmtDur(rng.end)}（${U.fmtDur(rng.end - rng.start)}）· 导出时可勾选「只导出入出点选区」。` : '设了入点 / 出点后，导出的「只导入选区」会自动出现；时间线标尺下方会高亮选区。'}</div>
          ${mkList ? `<div class="mk-list">${mkList}</div>${(p.markers || []).length > 1 ? `<button class="btn small" data-proj-act="clear-markers" style="margin-top:6px">${ER.icon('trash', 12)} 清除全部标记</button>` : ''}` : '<div class="field-hint" style="margin-top:8px">还没有标记：按 M 或点上面的「加标记」。</div>'}
        </div>
        <div class="sec">
          ${secTitle('常用快捷键', 'help')}
          <div class="kbd-list">${keys.map(k => `<div class="kbd-row"><span>${k[0]}</span><span>${k[1]}</span></div>`).join('')}</div>
        </div>
        <div class="sec">
          ${secTitle('上手提示', 'info')}
          <div class="tip-list">
            <div><b>加素材：</b>双击左侧素材，或直接把它拖进时间线；拖视频到另一根视频轨可以做画中画。</div>
            <div><b>裁剪：</b>把鼠标放到片段左/右边缘，出现双向箭头时拖动即可。</div>
            <div><b>字幕：</b>点顶部“字幕”可本地离线识别语音、自动生成字幕，也可手动输入标题文字。</div>
            <div><b>竖屏：</b>导出时把画面比例改成 9:16，或用顶部“导出”里的分辨率选项。</div>
          </div>
        </div>`;
    },

    bindProject(body) {
      const nameInp = body.querySelector('#projNameInp');
      if (nameInp) {
        nameInp.addEventListener('change', () => {
          const v = nameInp.value.trim() || '未命名项目';
          ER.pushHistory();
          ER.state.project.name = v;
          ER.markDirty();
          ER.notifyChanged();
        });
      }
      body.querySelectorAll('[data-ratio]').forEach(el => {
        el.addEventListener('click', () => ER.setProjectRatio(el.dataset.ratio));
      });
      body.querySelectorAll('[data-proj-res]').forEach(el => {
        el.addEventListener('click', () => ER.setProjectResolution(el.dataset.projRes));
      });
      body.querySelectorAll('[data-proj]').forEach(el => {
        el.addEventListener('click', () => {
          if (el.dataset.proj === 'add-v') ER.addTrack('video');
          else ER.addTrack('audio');
        });
      });
      body.querySelectorAll('[data-proj-act]').forEach(btn => {
        btn.addEventListener('click', () => {
          const act = btn.dataset.projAct;
          if (act === 'add-marker') ER.addMarker();
          else if (act === 'set-in') ER.setInPoint();
          else if (act === 'set-out') ER.setOutPoint();
          else if (act === 'clear-range') ER.clearInOut();
          else if (act === 'clear-markers') ER.clearMarkers();
        });
      });
      body.querySelectorAll('[data-proj-marker]').forEach(btn => {
        btn.addEventListener('click', () => {
          const mk = (ER.state.project.markers || []).find(m => m.id === btn.dataset.projMarker);
          if (!mk) return;
          ER.pause && ER.pause(true);
          ER.seek(mk.time);
          if (ER.timeline && ER.timeline.revealTime) ER.timeline.revealTime(mk.time);
        });
      });
      body.querySelectorAll('[data-proj-marker-del]').forEach(btn => {
        btn.addEventListener('click', () => ER.removeMarker(btn.dataset.projMarkerDel));
      });
    },

    // =============== 片段面板 ===============
    clipHtml(clip, track) {
      const p = ER.state.project;
      const media = clip.mediaId ? p.media[clip.mediaId] : null;
      const typeLabel = { video: '视频片段', image: '图片', audio: '音频片段', text: '文字图层', solid: '纯色背景' }[clip.type] || '片段';
      const iconName = { video: 'video', image: 'image', audio: 'music', text: 'text', solid: 'square' }[clip.type] || 'video';
      let sub = typeLabel;
      if (media) {
        if (clip.type === 'video') sub = `${media.width}×${media.height} · ${media.fps || 30} fps · 原长 ${U.fmtDur(media.duration)} · ${media.hasAudio ? '含音频' : '无声'}`;
        else if (clip.type === 'audio') sub = `原长 ${U.fmtDur(media.duration)}${media.hasAudio ? '' : ' · 无声'}`;
        else if (clip.type === 'image') sub = `${typeLabel} · ${media.width}×${media.height}`;
      } else if (['video', 'audio', 'image'].includes(clip.type)) {
        sub = typeLabel + ' · 素材缺失';
      }
      const isMediaTimed = clip.type === 'video' || clip.type === 'audio';
      const isVisual = clip.type !== 'audio';
      const hasAudio = ER.canHaveAudio(clip);
      const hasGrade = clip.type === 'video' || clip.type === 'image';
      const dur = clip.duration;
      const maxFade = U.round(Math.min(5, Math.max(0.1, dur)), 2);

      let html = `
        <div class="ins-title-row"><span class="ins-type-ico">${ER.icon(iconName, 15)}</span><span class="ins-name">${U.esc(clip.name || typeLabel)}</span></div>
        <div class="ins-sub">${sub}</div>`;

      // ---- 基础 ----
      html += `<div class="sec">${secTitle('基础', 'sliders')}
        <div class="row2">
          <div class="field-row">
            <div class="field-top"><span class="field-label">起始时间</span><span class="field-label">秒</span></div>
            <input class="inp" type="number" data-num="start" min="0" step="0.05" value="${(+clip.start.toFixed(2))}" style="width:100%;text-align:left">
          </div>
          <div class="field-row">
            <div class="field-top"><span class="field-label">片段时长</span><span class="field-label" data-v="dur">${(+dur.toFixed(2))}s</span></div>
            <input class="inp" type="number" data-num="duration" min="0.05" step="0.05" value="${(+dur.toFixed(2))}" style="width:100%;text-align:left">
          </div>
        </div>`;
      if (isMediaTimed) {
        html += rangeRow({
          label: '速度', key: 'speed', value: U.round(ER.speedToSlider(U.num(clip.speed, 1) || 1), 1), min: 0, max: 100, step: 0.5,
          fmt: (v) => ER.sliderToSpeed(v).toFixed(2) + '×', reset: true,
        });
      }
      if (hasAudio && clip.type !== 'audio') {
        html += rangeRow({ label: '原声音量', key: 'volume', value: Math.round(U.num(clip.volume, 1) * 100), min: 0, max: 200, step: 1, fmt: v => v + '%', reset: true });
      } else if (clip.type === 'audio') {
        html += rangeRow({ label: '音量', key: 'volume', value: Math.round(U.num(clip.volume, 1) * 100), min: 0, max: 200, step: 1, fmt: v => v + '%', reset: true });
      }
      if (isVisual) {
        html += rangeRow({ label: '不透明度', key: 'opacity', value: Math.round(U.num(clip.opacity, 1) * 100), min: 0, max: 100, step: 1, fmt: v => v + '%', reset: true });
      }
      html += `</div>`;

      // ---- 文本 ----
      if (clip.type === 'text') {
        const t = clip.text || (clip.text = {});
        const fonts = ER.FONTS.map(f => `<option value="${f.id}" ${t.fontFamily === f.id ? 'selected' : ''}>${f.label}</option>`).join('');
        const presetY = [['顶部', 0.12], ['居中', 0.5], ['底部', 0.84]];
        const isY = (v) => Math.abs(U.num(t.posY, 0.82) - v) < 0.02;
        html += `<div class="sec">${secTitle('文字', 'text')}
          <div class="field-row">
            <div class="field-top"><span class="field-label">文字内容</span><span class="field-label">支持换行</span></div>
            <textarea class="inp" data-text="content" rows="2" spellcheck="false">${U.esc(t.content || '')}</textarea>
          </div>
          <div class="row2">
            <div class="field-row">
              <div class="field-top"><span class="field-label">字体</span></div>
              <select class="inp" data-text-select="fontFamily">${fonts}</select>
            </div>
            <div class="field-row">
              <div class="field-top"><span class="field-label">粗体</span><button class="switch ${t.bold ? 'on' : ''}" data-toggle="bold" title="加粗"></button></div>
            </div>
          </div>
          ${rangeRow({ label: '字号（占画面高度）', key: 'fontSize', value: U.num(t.fontSize, 8), min: 2, max: 20, step: 0.5, fmt: v => v.toFixed(1) + '%', reset: true })}
          ${rangeRow({ label: '背景不透明度', key: 'bgOpacity', value: Math.round(U.num(t.bgOpacity, 0.55) * 100), min: 0, max: 100, step: 1, fmt: v => v + '%', reset: true })}
          <div class="row2">
            <div class="inline-row"><span class="field-label">文字颜色</span><input class="color-inp" type="color" data-color="color" value="${t.color || '#ffffff'}"></div>
            <div class="inline-row"><span class="field-label">背景色</span><input class="color-inp" type="color" data-color="bgColor" value="${t.bgColor || '#000000'}"></div>
          </div>
          <div class="field-row" style="margin-top:10px">
            <div class="field-top"><span class="field-label">位置</span>
              <span class="chips" style="margin:0">${presetY.map(p => `<button class="chip ${isY(p[1]) ? 'active' : ''}" data-posy="${p[1]}" style="height:22px;padding:0 8px">${p[0]}</button>`).join('')}</span>
            </div>
          </div>
          ${rangeRow({ label: '水平位置', key: 'posX', value: Math.round(U.num(t.posX, 0.5) * 100), min: 0, max: 100, step: 1, fmt: v => v + '%', reset: true })}
          ${rangeRow({ label: '垂直位置', key: 'posY', value: Math.round(U.num(t.posY, 0.82) * 100), min: 0, max: 100, step: 1, fmt: v => v + '%', reset: true })}
        </div>`;
      }

      // ---- 纯色 ----
      if (clip.type === 'solid') {
        html += `<div class="sec">${secTitle('纯色', 'square')}
          <div class="inline-row"><span class="field-label">颜色</span><input class="color-inp" type="color" data-color="solidColor" value="${clip.solidColor || '#ff4a1c'}"></div>
        </div>`;
      }

      // ---- 画面淡入淡出 ----
      if (isVisual) {
        const fin = U.num(clip.fadeIn), fout = U.num(clip.fadeOut);
        const mode = (fin > 0 && fout > 0) ? 'both' : fin > 0 ? 'in' : fout > 0 ? 'out' : 'none';
        html += `<div class="sec">${secTitle('画面淡入淡出', 'shadow')}
          <div class="chips">
            <button class="chip ${mode === 'none' ? 'active' : ''}" data-fade="none">无</button>
            <button class="chip ${mode === 'in' ? 'active' : ''}" data-fade="in">淡入</button>
            <button class="chip ${mode === 'out' ? 'active' : ''}" data-fade="out">淡出</button>
            <button class="chip ${mode === 'both' ? 'active' : ''}" data-fade="both">淡入淡出</button>
          </div>
          ${rangeRow({ label: '淡入时长', key: 'fadeIn', value: U.round(fin, 2), min: 0, max: maxFade, step: 0.05, fmt: v => v.toFixed(2) + 's', reset: true })}
          ${rangeRow({ label: '淡出时长', key: 'fadeOut', value: U.round(fout, 2), min: 0, max: maxFade, step: 0.05, fmt: v => v.toFixed(2) + 's', reset: true })}
          <div class="field-row">
            <div class="field-top"><span class="field-label">淡入淡出曲线</span></div>
            <div class="chips">
              ${[['linear', '线性'], ['smooth', '平滑'], ['exp', '指数']].map(([k, n]) => `<button class="chip ${(clip.fadeCurve || 'linear') === k ? 'active' : ''}" data-fade-curve="${k}" title="预览和导出都使用这条淡化曲线">${n}</button>`).join('')}
            </div>
          </div>
        </div>`;
      }

      // ---- 转场（从上一片段切入） ----
      if (isVisual && ER.Transitions) {
        const T = ER.Transitions;
        const fRec = ER.findClip(clip.id);
        let prevClip = null;
        if (fRec && fRec.track) {
          const sorted = fRec.track.clips.slice().sort((a, b) => a.start - b.start);
          const idx = sorted.findIndex(c => c.id === clip.id);
          if (idx > 0) {
            const cand = sorted[idx - 1];
            if (Math.abs((cand.start + ER.effectiveDuration(cand)) - clip.start) <= T.TOUCH_TOL) prevClip = cand;
          }
        }
        const ti = T.normalizeTransition(clip.transitionIn);
        html += `<div class="sec">${secTitle('转场（从上一片段切入）', 'transition')}`;
        if (!prevClip) {
          html += `<div class="field-hint">这个片段前面没有紧挨着的片段。把上一个片段拖到它的开头（首尾相接）后，这里就能加转场。</div>`;
        } else {
          const kinds = [['none', '无'], ['dissolve', '叠化'], ['dipToBlack', '黑场'], ['wipe', '擦除']];
          html += `<div class="chips">${kinds.map(([k, n]) => `<button class="chip ${((ti && ti.kind) || 'none') === k ? 'active' : ''}" data-trans-kind="${k}" title="${k === 'none' ? '取消转场' : T.KINDS[k].desc}">${n}</button>`).join('')}</div>`;
          if (ti) {
            if (ti.kind === 'wipe') {
              html += `<div class="field-row"><div class="field-top"><span class="field-label">擦除方向</span></div><div class="chips">${Object.keys(T.WIPE_DIRS).map(d => `<button class="chip ${ti.dir === d ? 'active' : ''}" data-trans-dir="${d}" title="${T.WIPE_DIRS[d].desc}">${T.WIPE_DIRS[d].name}</button>`).join('')}</div></div>`;
            }
            const maxDur = U.round(Math.max(T.MIN_DURATION, Math.min(T.MAX_DURATION, ER.effectiveDuration(prevClip), ER.effectiveDuration(clip))), 2);
            const durVal = Math.min(ti.duration, maxDur);
            html += `<div class="field-row">
                <div class="field-top"><span class="field-label">转场时长</span><span class="field-value" data-v="transDur">${U.num(ti.duration).toFixed(2)}s</span></div>
                <input type="range" data-trans-dur min="${T.MIN_DURATION}" max="${Math.max(T.MIN_DURATION + 0.05, maxDur)}" step="0.05" value="${durVal}" style="--p:${pct(durVal, T.MIN_DURATION, Math.max(T.MIN_DURATION + 0.05, maxDur))}">
              </div>`;
            const r = T.resolve(prevClip, clip, prevClip.mediaId ? p.media[prevClip.mediaId] : null, media, p.fps || 30);
            let hint;
            if (r) {
              const way = r.kind === 'dipToBlack'
                ? '以接缝为中心：前一片段末尾渐黑，后一片段开头从黑渐显'
                : r.fromHead ? '用后一片段入点前的多余画面，在接缝前完成' : '用前一片段出点后的多余画面，在接缝后完成';
              const shrunk = r.duration + 0.005 < ti.duration ? `（素材余量有限，已从 ${ti.duration.toFixed(2)}s 缩短到 ${r.duration.toFixed(2)}s）` : '';
              hint = `实际生效 ${r.duration.toFixed(2)}s：${way}。时间线总时长不变。${shrunk}`;
            } else {
              hint = '当前不生效：两段素材在接缝前后都没有多余画面。把时长改短，或改用「黑场」（黑场不需要多余画面）。';
            }
            html += `<div class="field-hint">${hint}</div>`;
          } else {
            html += `<div class="field-hint">叠化 / 擦除会用片段入点前或出点后的多余素材，时间线总时长不变；黑场贴着自己首尾画面渐变，不需要多余素材。</div>`;
          }
        }
        html += `</div>`;
      }

      // ---- 音频 ----
      if (hasAudio) {
        html += `<div class="sec">${secTitle('音频淡入淡出', 'volume')}
          <div class="toggle-line"><span class="field-label">静音这个片段</span><button class="switch ${clip.muted ? 'on' : ''}" data-toggle="muted" title="静音"></button></div>
          ${rangeRow({ label: '音频淡入', key: 'audioFadeIn', value: U.round(U.num(clip.audioFadeIn), 2), min: 0, max: maxFade, step: 0.05, fmt: v => v.toFixed(2) + 's', reset: true })}
          ${rangeRow({ label: '音频淡出', key: 'audioFadeOut', value: U.round(U.num(clip.audioFadeOut), 2), min: 0, max: maxFade, step: 0.05, fmt: v => v.toFixed(2) + 's', reset: true })}
        </div>`;
      }

      // ---- 色彩校正 ----
      if (hasGrade) {
        const g = clip.grade || (clip.grade = { exposure: 0, contrast: 0, saturation: 0, temp: 0 });
        const lookKey = ER.getLookName(g);
        html += `<div class="sec">${secTitle('色彩校正', 'palette')}
          <div class="chips">
            ${Object.keys(ER.LOOKS).map(k => `<button class="chip ${lookKey === k ? 'active' : ''}" data-look="${k}">${ER.LOOKS[k].name}</button>`).join('')}
          </div>
          ${rangeRow({ label: '曝光', key: 'exposure', value: U.num(g.exposure), min: -100, max: 100, step: 1, fmt: v => signed(Math.round(v)), reset: true })}
          ${rangeRow({ label: '对比度', key: 'contrast', value: U.num(g.contrast), min: -100, max: 100, step: 1, fmt: v => signed(Math.round(v)), reset: true })}
          ${rangeRow({ label: '饱和度', key: 'saturation', value: U.num(g.saturation), min: -100, max: 100, step: 1, fmt: v => signed(Math.round(v)), reset: true })}
          ${rangeRow({ label: '色温（冷 ↔ 暖）', key: 'temp', value: U.num(g.temp), min: -100, max: 100, step: 1, fmt: v => signed(Math.round(v)), reset: true })}
          <div class="row2">
            <button class="btn small" data-act="copy-grade">${ER.icon('copy', 12)} 复制调色</button>
            <button class="btn small" data-act="paste-grade">${ER.icon('palette', 12)} 粘贴调色</button>
          </div>
        </div>`;
      }

      // ---- 音频均衡 ----
      if (hasAudio) {
        const eq = clip.eq || (clip.eq = { bass: 0, mid: 0, treble: 0 });
        let eqName = 'custom';
        for (const k of Object.keys(ER.EQ_PRESETS)) {
          const e = ER.EQ_PRESETS[k];
          if (e.bass === eq.bass && e.mid === eq.mid && e.treble === eq.treble && !!e.cutRumble === !!eq.cutRumble) { eqName = k; break; }
        }
        html += `<div class="sec">${secTitle('音频均衡', 'music')}
          <div class="chips">
            ${Object.keys(ER.EQ_PRESETS).map(k => `<button class="chip ${eqName === k ? 'active' : ''}" data-eq="${k}">${ER.EQ_PRESETS[k].name}</button>`).join('')}
          </div>
          ${rangeRow({ label: '低音', key: 'bass', value: U.num(eq.bass), min: -20, max: 20, step: 1, fmt: v => signed(Math.round(v)) + ' dB', reset: true })}
          ${rangeRow({ label: '中音', key: 'mid', value: U.num(eq.mid), min: -20, max: 20, step: 1, fmt: v => signed(Math.round(v)) + ' dB', reset: true })}
          ${rangeRow({ label: '高音', key: 'treble', value: U.num(eq.treble), min: -20, max: 20, step: 1, fmt: v => signed(Math.round(v)) + ' dB', reset: true })}
          <div class="toggle-line"><span class="field-label">低切 90Hz（去掉低频轰鸣/风噪）</span><button class="switch ${eq.cutRumble ? 'on' : ''}" data-toggle="eqCutRumble" title="高通滤波"></button></div>
          <div class="toggle-line"><span class="field-label">人声隔离（导出时 FFT 降噪）</span><button class="switch ${clip.voiceIso ? 'on' : ''}" data-toggle="voiceIso" title="导出时用 afftdn 抑制背景噪声，预览保持原声"></button></div>
          <div class="field-hint">均衡和人声隔离在导出的成片里生效；预览为了实时性能保持原声。</div>
        </div>`;
      }

      // ---- 操作 ----
      html += `<div class="sec">${secTitle('操作', 'sparkle')}
        <div class="action-grid">
          <button class="btn small" data-act="split">${ER.icon('split', 13)} 分割</button>
          <button class="btn small" data-act="duplicate">${ER.icon('copy', 13)} 复制片段</button>
          <button class="btn small" data-act="detach" ${clip.type === 'video' && hasAudio ? '' : 'disabled'}>${ER.icon('detach', 13)} 分离音频</button>
          <button class="btn small" data-act="freeze" ${clip.type === 'video' ? '' : 'disabled'}>${ER.icon('freeze', 13)} 定格画面</button>
          <button class="btn small ${clip.reversed ? 'accent' : ''}" data-act="reverse" ${(clip.type === 'video' || clip.type === 'audio') ? '' : 'disabled'} title="倒着播放这个片段（首次会生成倒放缓存）">${ER.icon('reset', 13)} ${clip.reversed ? '取消倒放' : '倒放'}</button>
          <button class="btn small danger" data-act="delete">${ER.icon('trash', 13)} 删除片段</button>
          <button class="btn small danger" data-act="ripple">${ER.icon('ripple', 13)} 波纹删除</button>
        </div>
      </div>`;

      return html;
    },

    bindClip(body, clip, track) {
      const s = ER.state;
      const p = s.project;
      const media = clip.mediaId ? p.media[clip.mediaId] : null;
      const minDur = Math.max(1 / (p.fps || 30), 0.05);
      const maxFade = U.round(Math.min(5, Math.max(0.1, clip.duration)), 2);

      // —— 所有滑杆的配置 ——
      const cfg = {};
      if (clip.type === 'video' || clip.type === 'audio') {
        cfg.speed = {
          def: 50, set: (v) => ER.setSpeed(clip, ER.sliderToSpeed(v)),
          fmt: (v) => ER.sliderToSpeed(v).toFixed(2) + '×',
        };
      }
      if (ER.canHaveAudio(clip)) {
        cfg.volume = { def: 100, set: (v) => { clip.volume = U.round(v / 100, 3); }, fmt: (v) => v + '%' };
      }
      if (clip.type !== 'audio') {
        cfg.opacity = { def: 100, set: (v) => { clip.opacity = U.round(v / 100, 3); }, fmt: (v) => v + '%' };
        cfg.fadeIn = { def: 0, set: (v) => { clip.fadeIn = U.round(Math.min(v, clip.duration), 3); }, fmt: (v) => v.toFixed(2) + 's' };
        cfg.fadeOut = { def: 0, set: (v) => { clip.fadeOut = U.round(Math.min(v, clip.duration), 3); }, fmt: (v) => v.toFixed(2) + 's' };
      }
      if (clip.type === 'text') {
        const t = clip.text;
        cfg.fontSize = { def: 8, set: (v) => { t.fontSize = U.round(v, 2); }, fmt: (v) => v.toFixed(1) + '%' };
        cfg.bgOpacity = { def: 55, set: (v) => { t.bgOpacity = U.round(v / 100, 3); }, fmt: (v) => v + '%' };
        cfg.posX = { def: 50, set: (v) => { t.posX = U.round(v / 100, 3); }, fmt: (v) => v + '%' };
        cfg.posY = { def: 82, set: (v) => { t.posY = U.round(v / 100, 3); }, fmt: (v) => v + '%' };
      }
      if (ER.canHaveAudio(clip)) {
        cfg.audioFadeIn = { def: 0, set: (v) => { clip.audioFadeIn = U.round(Math.min(v, clip.duration), 3); }, fmt: (v) => v.toFixed(2) + 's' };
        cfg.audioFadeOut = { def: 0, set: (v) => { clip.audioFadeOut = U.round(Math.min(v, clip.duration), 3); }, fmt: (v) => v.toFixed(2) + 's' };
      }
      if (clip.type === 'video' || clip.type === 'image') {
        const g = clip.grade;
        cfg.exposure = { def: 0, set: (v) => { g.exposure = Math.round(v); }, fmt: (v) => signed(Math.round(v)) };
        cfg.contrast = { def: 0, set: (v) => { g.contrast = Math.round(v); }, fmt: (v) => signed(Math.round(v)) };
        cfg.saturation = { def: 0, set: (v) => { g.saturation = Math.round(v); }, fmt: (v) => signed(Math.round(v)) };
        cfg.temp = { def: 0, set: (v) => { g.temp = Math.round(v); }, fmt: (v) => signed(Math.round(v)) };
      }
      if (ER.canHaveAudio(clip)) {
        const eq = clip.eq;
        cfg.bass = { def: 0, set: (v) => { eq.bass = Math.round(v); }, fmt: (v) => signed(Math.round(v)) + ' dB' };
        cfg.mid = { def: 0, set: (v) => { eq.mid = Math.round(v); }, fmt: (v) => signed(Math.round(v)) + ' dB' };
        cfg.treble = { def: 0, set: (v) => { eq.treble = Math.round(v); }, fmt: (v) => signed(Math.round(v)) + ' dB' };
      }

      // —— 滑杆事件 ——
      body.querySelectorAll('input[type="range"][data-key]').forEach(inp => {
        const key = inp.dataset.key;
        const c = cfg[key];
        if (!c) return;
        inp.addEventListener('input', () => {
          const v = parseFloat(inp.value);
          if (!s.editSession) { ER.pushHistory(); s.editSession = true; }
          c.set(v);
          const valEl = body.querySelector(`[data-v="${key}"]`);
          if (valEl) valEl.textContent = c.fmt(v);
          inp.style.setProperty('--p', pct(v, Number(inp.min), Number(inp.max)));
          if (ER.afterLiveEdit) ER.afterLiveEdit(clip);
        });
        inp.addEventListener('change', () => {
          s.editSession = false;
          ER.markDirty();
          if (ER.hooks.dirty) ER.hooks.dirty();
        });
      });

      // —— 重置按钮 ——
      body.querySelectorAll('[data-reset]').forEach(el => {
        el.addEventListener('click', () => {
          const c = cfg[el.dataset.reset];
          if (!c) return;
          ER.pushHistory();
          s.editSession = false;
          c.set(c.def);
          ER.markDirty();
          ER.notifyChanged();
        });
      });

      // —— 数字输入：起始 / 时长 ——
      body.querySelectorAll('input[data-num]').forEach(inp => {
        inp.addEventListener('change', () => {
          const f = ER.findClip(clip.id);
          if (!f) return;
          const c = f.clip;
          const v = parseFloat(inp.value);
          if (!Number.isFinite(v)) { ER.Inspector.render(); return; }
          ER.pushHistory();
          if (inp.dataset.num === 'start') {
            c.start = Math.max(0, U.round(v, 3));
          } else {
            let d = Math.max(minDur, v);
            if (c.type === 'video' || c.type === 'audio') {
              const m = c.mediaId ? ER.state.project.media[c.mediaId] : null;
              const maxD = m && U.num(m.duration) > 0 ? Math.max(minDur, (U.num(m.duration) - U.num(c.inPoint)) / (U.num(c.speed, 1) || 1)) : d;
              d = Math.min(d, maxD);
            }
            c.duration = U.round(d, 3);
            c.fadeIn = Math.min(U.num(c.fadeIn), c.duration);
            c.fadeOut = Math.min(U.num(c.fadeOut), c.duration);
            c.audioFadeIn = Math.min(U.num(c.audioFadeIn), c.duration);
            c.audioFadeOut = Math.min(U.num(c.audioFadeOut), c.duration);
          }
          ER.markDirty();
          ER.notifyChanged();
        });
      });

      // —— 文字内容 ——
      const ta = body.querySelector('textarea[data-text="content"]');
      if (ta) {
        ta.addEventListener('input', () => {
          if (!s.editSession) { ER.pushHistory(); s.editSession = true; }
          clip.text.content = ta.value;
          clip.name = '标题：' + (ta.value.split('\n')[0] || '文本').slice(0, 16);
          if (ER.afterLiveEdit) ER.afterLiveEdit(clip);
        });
        ta.addEventListener('blur', () => { if (s.editSession) { s.editSession = false; ER.markDirty(); } });
      }
      const sel = body.querySelector('select[data-text-select]');
      if (sel) {
        sel.addEventListener('change', () => {
          ER.pushHistory();
          clip.text[sel.dataset.textSelect] = sel.value;
          ER.markDirty(); ER.notifyChanged();
        });
      }
      // —— 颜色 ——
      body.querySelectorAll('input[type="color"][data-color]').forEach(inp => {
        inp.addEventListener('input', () => {
          if (!s.editSession) { ER.pushHistory(); s.editSession = true; }
          const k = inp.dataset.color;
          if (k === 'solidColor') clip.solidColor = inp.value; else clip.text[k] = inp.value;
          if (ER.afterLiveEdit) ER.afterLiveEdit(clip);
        });
        inp.addEventListener('change', () => { s.editSession = false; ER.markDirty(); });
      });

      // —— 开关（粗体 / 静音） ——
      body.querySelectorAll('[data-toggle]').forEach(sw => {
        sw.addEventListener('click', () => {
          ER.pushHistory();
          s.editSession = false;
          const k = sw.dataset.toggle;
          if (k === 'bold') clip.text.bold = !clip.text.bold;
          else if (k === 'eqCutRumble') { if (!clip.eq) clip.eq = { bass: 0, mid: 0, treble: 0, cutRumble: false }; clip.eq.cutRumble = !clip.eq.cutRumble; }
          else clip[k] = !clip[k];
          ER.markDirty();
          ER.notifyChanged();
        });
      });

      // —— 文字位置快捷按钮 ——
      body.querySelectorAll('[data-posy]').forEach(btn => {
        btn.addEventListener('click', () => {
          ER.pushHistory();
          clip.text.posY = parseFloat(btn.dataset.posy);
          ER.markDirty(); ER.notifyChanged();
        });
      });

      // —— 淡入淡出预设 ——
      body.querySelectorAll('[data-fade]').forEach(btn => {
        btn.addEventListener('click', () => {
          ER.setTransition(clip, btn.dataset.fade);
          ER.markDirty();
          ER.notifyChanged();
        });
      });

      // —— 均衡预设 ——
      body.querySelectorAll('[data-eq]').forEach(btn => {
        btn.addEventListener('click', () => {
          const e = ER.EQ_PRESETS[btn.dataset.eq];
          if (!e) return;
          ER.pushHistory();
          clip.eq = { bass: e.bass, mid: e.mid, treble: e.treble, cutRumble: !!e.cutRumble };
          ER.markDirty(); ER.notifyChanged();
        });
      });

      // —— 淡入淡出曲线 ——
      body.querySelectorAll('[data-fade-curve]').forEach(btn => {
        btn.addEventListener('click', () => {
          ER.pushHistory();
          clip.fadeCurve = btn.dataset.fadeCurve;
          ER.markDirty(); ER.notifyChanged();
        });
      });

      // —— 转场（从上一片段切入） ——
      body.querySelectorAll('[data-trans-kind]').forEach(btn => {
        btn.addEventListener('click', () => {
          const k = btn.dataset.transKind;
          ER.setClipTransition(clip.id, k === 'none' ? { kind: 'none' } : { kind: k });
        });
      });
      body.querySelectorAll('[data-trans-dir]').forEach(btn => {
        btn.addEventListener('click', () => {
          ER.setClipTransition(clip.id, { dir: btn.dataset.transDir });
        });
      });
      const tdInp = body.querySelector('input[data-trans-dur]');
      if (tdInp) {
        const tdVal = body.querySelector('[data-v="transDur"]');
        tdInp.addEventListener('input', () => {
          const v = parseFloat(tdInp.value);
          if (!Number.isFinite(v)) return;
          if (!s.editSession) { ER.pushHistory(); s.editSession = true; }
          if (!clip.transitionIn) clip.transitionIn = { kind: 'dissolve', duration: v, dir: 'left' };
          clip.transitionIn.duration = U.round(v, 2);
          if (tdVal) tdVal.textContent = v.toFixed(2) + 's';
          tdInp.style.setProperty('--p', pct(v, Number(tdInp.min), Number(tdInp.max)));
          if (ER.afterLiveEdit) ER.afterLiveEdit(clip);
        });
        tdInp.addEventListener('change', () => {
          s.editSession = false;
          ER.markDirty();
          ER.notifyChanged();
        });
      }

      // —— 操作按钮 ——
      body.querySelectorAll('[data-act]').forEach(btn => {
        btn.addEventListener('click', () => {
          const act = btn.dataset.act;
          if (act === 'split') ER.splitAtPlayhead();
          else if (act === 'duplicate') ER.duplicateSelected();
          else if (act === 'delete') ER.deleteSelected(false);
          else if (act === 'ripple') ER.deleteSelected(true);
          else if (act === 'detach') ER.detachAudio();
          else if (act === 'freeze') ER.freezeAtPlayhead();
          else if (act === 'reverse') ER.reverseClip(clip.id);
          else if (act === 'copy-grade') ER.copyGrade();
          else if (act === 'paste-grade') ER.pasteGrade();
        });
      });
    },
  };

  // 速度滑杆（0-100 ↔ 0.25x-4x 指数映射）
  ER.speedToSlider = function (speed) {
    return U.clamp(100 * Math.log(Math.max(0.25, Math.min(4, speed)) / 0.25) / Math.log(16), 0, 100);
  };
  ER.sliderToSpeed = function (v) {
    return U.round(0.25 * Math.pow(16, U.clamp(v, 0, 100) / 100), 2);
  };
})();