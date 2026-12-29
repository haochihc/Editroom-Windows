/* Editroom for Windows — 媒体库 v1.2：分类 / 右键菜单 / 排序 / 重命名 / 删除 / 保存副本 / 选中面板 */
(function () {
  const U = ER.util;

  ER.Library = {
    query: '',
    results: [],
    activeCat: 'all', // 'all' | 'none' | 分类 id

    init() {
      const grid = document.getElementById('libGrid');
      const cats = document.getElementById('libCats');
      const search = document.getElementById('libSearch');
      search.addEventListener('input', () => { this.query = search.value.trim().toLowerCase(); this.render(); });
      const resultsEl = document.getElementById('libSearchResults');
      if (resultsEl) {
        resultsEl.addEventListener('click', (e) => {
          const row = e.target.closest('[data-cue-index]');
          if (!row) return;
          const r = this.results[Number(row.dataset.cueIndex)];
          if (r && ER.Captions) ER.Captions.jumpToCue(r);
        });
      }

      // ---- 素材卡片点击 / 双击 / 右键 / 拖拽 ----
      grid.addEventListener('click', (e) => {
        if (this._suppressClick) { this._suppressClick = false; e.preventDefault(); e.stopPropagation(); return; }
        const addBtn = e.target.closest('.lib-add');
        const card = e.target.closest('.lib-card');
        if (e.target.closest('.lib-empty-cat')) { return; }
        if (!card) {
          // 点空白：取消选中
          if (ER.state.selectedMediaId) {
            ER.state.selectedMediaId = null;
            this.updateSelection();
            ER.Inspector && ER.Inspector.render();
          }
          return;
        }
        if (addBtn) { e.stopPropagation(); ER.appendMedia(card.dataset.id); return; }
        this.selectMedia(card.dataset.id);
      });

      grid.addEventListener('dblclick', (e) => {
        if (this._suppressClick) { this._suppressClick = false; e.preventDefault(); e.stopPropagation(); return; }
        const card = e.target.closest('.lib-card');
        if (!card) return;
        if (this.query && this.transcriptTextMatch(card.dataset.id)) {
          const results = ER.Captions ? ER.Captions.searchDialog(this.query) : [];
          const hit = results.find(r => r.mediaId === card.dataset.id && r.time !== null);
          if (hit) { ER.Captions.jumpToCue(hit); return; }
        }
        ER.appendMedia(card.dataset.id);
      });

      grid.addEventListener('contextmenu', (e) => {
        const card = e.target.closest('.lib-card');
        if (card) {
          e.preventDefault();
          e.stopPropagation();
          this.selectMedia(card.dataset.id, true);
          this.openCardMenu(card.dataset.id, e.clientX, e.clientY);
        } else {
          e.preventDefault();
          this.openBlankMenu(e.clientX, e.clientY);
        }
      });

      grid.addEventListener('dragstart', (e) => {
        const card = e.target.closest('.lib-card');
        if (!card) return;
        e.dataTransfer.setData('application/x-editroom-media', card.dataset.id);
        e.dataTransfer.setData('text/plain', card.dataset.id);
        e.dataTransfer.effectAllowed = 'copyMove';
        card.classList.add('dragging');
        this._dragId = card.dataset.id;
      });
      grid.addEventListener('dragend', () => {
        grid.querySelectorAll('.lib-card.dragging').forEach(el => el.classList.remove('dragging'));
        grid.querySelectorAll('.lib-card.drop-before,.lib-card.drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'));
        this._dragId = null;
      });
      grid.addEventListener('dragover', (e) => {
        const card = e.target.closest('.lib-card');
        if (!card || !this._dragId || card.dataset.id === this._dragId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const r = card.getBoundingClientRect();
        const before = e.clientX < r.left + r.width / 2;
        grid.querySelectorAll('.lib-card.drop-before,.lib-card.drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'));
        card.classList.add(before ? 'drop-before' : 'drop-after');
      });
      grid.addEventListener('drop', (e) => {
        const card = e.target.closest('.lib-card');
        if (!card || !this._dragId) return;
        e.preventDefault();
        const dragId = this._dragId;
        if (card.dataset.id === dragId) return;
        const r = card.getBoundingClientRect();
        const before = e.clientX < r.left + r.width / 2;
        this.reorderBefore(dragId, card.dataset.id, before);
      });

      // ---- 分类栏 ----
      if (cats) {
        cats.addEventListener('click', (e) => {
          const chip = e.target.closest('.lib-cat');
          if (!chip) return;
          if (chip.dataset.cat === '__new') { this.promptNewCategory(); return; }
          this.activeCat = chip.dataset.cat;
          this.render();
        });
        cats.addEventListener('contextmenu', (e) => {
          const chip = e.target.closest('.lib-cat');
          if (!chip) return;
          e.preventDefault();
          const catId = chip.dataset.cat;
          if (catId === '__new') { this.promptNewCategory(); return; }
          this.openCatMenu(catId, e.clientX, e.clientY);
        });
        cats.addEventListener('dragover', (e) => {
          const chip = e.target.closest('.lib-cat');
          if (!chip || chip.dataset.cat === '__new') return;
          const hasMedia = this._dragId || (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('application/x-editroom-media'));
          if (!hasMedia) return;
          e.preventDefault();
          cats.querySelectorAll('.lib-cat.drop-over').forEach(el => el.classList.remove('drop-over'));
          chip.classList.add('drop-over');
        });
        cats.addEventListener('dragleave', (e) => {
          const chip = e.target.closest('.lib-cat');
          if (chip) chip.classList.remove('drop-over');
        });
        cats.addEventListener('drop', (e) => {
          const chip = e.target.closest('.lib-cat');
          if (!chip || chip.dataset.cat === '__new') return;
          const id = (e.dataTransfer && e.dataTransfer.getData('application/x-editroom-media')) || this._dragId;
          if (!id) return;
          e.preventDefault();
          e.stopPropagation();
          cats.querySelectorAll('.lib-cat.drop-over').forEach(el => el.classList.remove('drop-over'));
          this.moveToCategory(id, chip.dataset.cat === 'none' ? '' : chip.dataset.cat);
        });
      }

      // 空白处右键菜单：素材网格背景
      const libPanel = document.getElementById('libGrid') && document.getElementById('libGrid').parentElement;
      if (libPanel) {
        libPanel.addEventListener('contextmenu', (e) => {
          if (e.target.closest('.lib-card') || e.target.closest('.lib-cat') || e.target.closest('.lib-search-results') || e.target.closest('.lsr-row')) return;
          e.preventDefault();
          this.openBlankMenu(e.clientX, e.clientY);
        });
      }

      // Tauri / WebView2 在 Windows 上开启了系统文件拖放，会吞掉页面内的 HTML5 drag 事件；
      // 这里改用 Pointer Events 自己实现「卡片拖到时间线 / 拖到分类 / 卡片排序」，Electron 版继续走原生 HTML5 拖放。
      if (window.__ER_VARIANT__) this.bindPointerDrag();
    },

    // ---------- Tauri 内部指针拖拽（替代被 WebView2 拦截的 HTML5 DnD） ----------
    bindPointerDrag() {
      const grid = document.getElementById('libGrid');
      const cats = document.getElementById('libCats');
      if (!grid) return;
      const self = this;
      let st = null;
      const clearHl = () => {
        const sc = document.getElementById('tlScroll');
        if (sc) sc.classList.remove('dragover');
        document.querySelectorAll('.lib-cat.drop-over').forEach(el => el.classList.remove('drop-over'));
        document.querySelectorAll('.lib-card.drop-before,.lib-card.drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'));
      };
      const cleanup = () => {
        if (st) {
          st.card.classList.remove('dragging');
          if (st.ghost && st.ghost.parentNode) st.ghost.parentNode.removeChild(st.ghost);
        }
        document.body.classList.remove('lib-pointer-dragging');
        clearHl();
        st = null;
      };
      const onMove = (e) => {
        if (!st) return;
        if (!st.active) {
          if (Math.hypot(e.clientX - st.x, e.clientY - st.y) < 6) return;
          st.active = true;
          document.body.classList.add('lib-pointer-dragging');
          st.card.classList.add('dragging');
          const rect = st.card.getBoundingClientRect();
          const ghost = st.card.cloneNode(true);
          ghost.querySelectorAll('.lib-add,.lib-used').forEach(x => x.remove());
          ghost.classList.remove('selected', 'dragging', 'drop-before', 'drop-after');
          ghost.classList.add('lib-drag-ghost');
          ghost.style.width = Math.round(rect.width) + 'px';
          document.body.appendChild(ghost);
          st.ghost = ghost;
        }
        e.preventDefault();
        st.ghost.style.left = (e.clientX + 10) + 'px';
        st.ghost.style.top = (e.clientY + 10) + 'px';
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const sc = document.getElementById('tlScroll');
        const overTl = !!(el && el.closest('#tlScroll'));
        if (sc) sc.classList.toggle('dragover', overTl);
        const chip = el && el.closest('.lib-cat');
        cats.querySelectorAll('.lib-cat.drop-over').forEach(x => { if (x !== chip) x.classList.remove('drop-over'); });
        if (chip && chip.dataset.cat !== '__new' && !overTl) chip.classList.add('drop-over');
        const overCard = el && el.closest('#libGrid .lib-card');
        grid.querySelectorAll('.lib-card.drop-before,.lib-card.drop-after').forEach(x => { if (x !== overCard) x.classList.remove('drop-before', 'drop-after'); });
        if (overCard && overCard !== st.card && !overTl) {
          const r = overCard.getBoundingClientRect();
          const before = e.clientX < r.left + r.width / 2;
          overCard.classList.toggle('drop-before', before);
          overCard.classList.toggle('drop-after', !before);
        }
      };
      const finish = (e, cancelled) => {
        if (!st) return;
        const wasActive = st.active;
        const id = st.id;
        const sx = e.clientX, sy = e.clientY;
        const cardEl = st.card;
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onCancel, true);
        if (!wasActive) { st = null; return; }
        cleanup();
        self._suppressClick = true;
        clearTimeout(self._supT);
        self._supT = setTimeout(() => { self._suppressClick = false; }, 120);
        if (cancelled) return;
        const el = document.elementFromPoint(sx, sy);
        if (!el) return;
        const sc = document.getElementById('tlScroll');
        if (sc && el.closest('#tlScroll')) {
          if (ER.addMediaAtDrop) ER.addMediaAtDrop(id, { clientX: sx, clientY: sy, target: el });
        } else if (el.closest('.lib-cat')) {
          const chip = el.closest('.lib-cat');
          if (chip.dataset.cat !== '__new') this.moveToCategory(id, chip.dataset.cat === 'none' ? '' : chip.dataset.cat);
        } else if (el.closest('#libGrid .lib-card')) {
          const target = el.closest('#libGrid .lib-card');
          if (target && target !== cardEl) {
            const r = target.getBoundingClientRect();
            this.reorderBefore(id, target.dataset.id, sx < r.left + r.width / 2);
          }
        }
      };
      const onUp = (e) => finish(e, false);
      const onCancel = (e) => finish(e, true);
      grid.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        if (e.target.closest('.lib-add') || e.target.closest('button')) return;
        const card = e.target.closest('.lib-card');
        if (!card) return;
        st = { id: card.dataset.id, card, x: e.clientX, y: e.clientY, active: false, ghost: null };
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
      });
    },

    // ---------- 选择 ----------
    selectMedia(id, silent) {
      const s = ER.state;
      s.selectedMediaId = id || null;
      if (id) { s.selection = null; ER.timeline && ER.timeline.render(false); }
      this.updateSelection();
      ER.Inspector && ER.Inspector.render();
      if (!silent && ER.updateToolbarState) ER.updateToolbarState && ER.updateToolbarState();
    },

    updateSelection() {
      const sel = ER.state.selectedMediaId;
      document.querySelectorAll('#libGrid .lib-card').forEach(el => {
        el.classList.toggle('selected', !!sel && el.dataset.id === sel);
      });
    },

    // ---------- 数据 ----------
    mediaList() {
      return ER.libMediaList ? ER.libMediaList(ER.state.project) : Object.values(ER.state.project.media || {});
    },

    filteredList() {
      const lib = ER.ensureLibrary ? ER.ensureLibrary(ER.state.project) : { categories: [] };
      const all = this.mediaList();
      const q = this.query;
      if (q) {
        return all.filter(m => String(m.name || '').toLowerCase().includes(q) || this.transcriptTextMatch(m.id));
      }
      if (this.activeCat === 'all') return all;
      if (this.activeCat === 'none') return all.filter(m => !m.categoryId);
      return all.filter(m => m.categoryId === this.activeCat);
    },

    transcriptTextMatch(mediaId) {
      const q = this.query;
      if (!q) return false;
      const tr = ER.state.project.transcripts && ER.state.project.transcripts[mediaId];
      if (!tr || !Array.isArray(tr.segments)) return false;
      return tr.segments.some(s => String(s.text || '').toLowerCase().includes(q));
    },

    // ---------- 渲染 ----------
    render() {
      // 分类失效时回到全部
      const lib = ER.ensureLibrary ? ER.ensureLibrary(ER.state.project) : { categories: [] };
      if (this.activeCat !== 'all' && this.activeCat !== 'none' && !lib.categories.some(c => c.id === this.activeCat)) this.activeCat = 'all';

      const grid = document.getElementById('libGrid');
      const empty = document.getElementById('libEmpty');
      const all = this.mediaList();
      const q = this.query;
      const list = this.filteredList();
      this.renderCats();
      this.renderSearchResults();
      if (!all.length) {
        grid.innerHTML = '';
        empty.classList.remove('hidden');
        grid.classList.add('hidden');
        return;
      }
      empty.classList.add('hidden');
      grid.classList.remove('hidden');
      if (!list.length) {
        let msg = '没有匹配的素材或对白';
        if (!q && this.activeCat === 'none') msg = '所有素材都已经分类啦';
        else if (!q && this.activeCat !== 'all') msg = '这个分类还是空的<br>可以把素材拖到上方分类，或右键素材「移动到分类」';
        grid.innerHTML = `<div class="lib-empty-cat" style="grid-column:1/-1;text-align:center;color:var(--faint);font-size:12px;padding:26px 0;line-height:1.8">${msg}</div>`;
        return;
      }
      const cats = lib.categories || [];
      grid.innerHTML = list.map(m => {
        const dialogHit = q && !String(m.name || '').toLowerCase().includes(q) && this.transcriptTextMatch(m.id);
        const isAudio = m.kind === 'audio';
        const kindLabel = m.kind === 'video' ? '视频' : m.kind === 'audio' ? '音频' : '图片';
        const dur = m.kind === 'image' ? '图片' : U.fmtDur(m.duration || 0);
        const thumbUrl = m.thumbnail || m.strip || '';
        const cat = m.categoryId ? cats.find(c => c.id === m.categoryId) : null;
        const clipCount = ER.mediaClipCount ? ER.mediaClipCount(m.id) : 0;
        const sel = ER.state.selectedMediaId === m.id ? ' selected' : '';
        let thumbInner = '';
        if (isAudio) {
          thumbInner = `<div class="lib-thumb audio">
            <span class="ico" style="opacity:.55">${ER.icon('music', 26)}</span>
            ${m.waveform ? `<div class="mini-wave" style="background-image:url('${m.waveform}')"></div>` : ''}
            <span class="lib-kind">音频</span><span class="lib-dur">${dur}</span>
            <button class="lib-add" title="添加到时间线">${ER.icon('plus', 13)}</button>
          </div>`;
        } else {
          thumbInner = `<div class="lib-thumb" ${thumbUrl ? `style="background-image:url('${thumbUrl}')"` : ''}>
            ${!thumbUrl ? `<span class="ico" style="position:absolute;inset:0;color:var(--faint)">${ER.icon(m.kind === 'image' ? 'image' : 'video', 24)}</span>` : ''}
            <span class="lib-kind">${kindLabel}</span><span class="lib-dur">${dur}</span>
            <button class="lib-add" title="添加到时间线">${ER.icon('plus', 13)}</button>
            ${clipCount > 0 ? `<span class="lib-used" title="时间线上已使用 ${clipCount} 次">×${clipCount}</span>` : ''}
          </div>`;
        }
        return `<div class="lib-card${sel}" draggable="${window.__ER_VARIANT__ ? 'false' : 'true'}" data-id="${U.esc(m.id)}" data-kind="${U.esc(m.kind || '')}" title="${U.esc(m.name)}&#10;单击选中 · 双击添加到时间线 · 右键更多操作">
          ${thumbInner}
          <div class="lib-name">${U.esc(String(m.name || '').replace(/\.[^.]+$/, ''))}</div>
          ${cat ? `<span class="lib-cat-badge" title="分类：${U.esc(cat.name)}">${U.esc(cat.name)}</span>` : ''}
          ${dialogHit ? `<span class="lib-dialog-badge" title="对白命中">对白</span>` : ''}
        </div>`;
      }).join('');
    },

    renderCats() {
      const el = document.getElementById('libCats');
      if (!el) return;
      const lib = ER.ensureLibrary ? ER.ensureLibrary(ER.state.project) : { categories: [] };
      const all = this.mediaList();
      const nAll = all.length;
      const nNone = all.filter(m => !m.categoryId).length;
      const chips = [];
      chips.push(`<button class="lib-cat${this.activeCat === 'all' ? ' active' : ''}" data-cat="all" title="显示全部素材">全部<span class="lib-cat-n">${nAll}</span></button>`);
      if (lib.categories.length || nNone !== nAll) {
        chips.push(`<button class="lib-cat${this.activeCat === 'none' ? ' active' : ''}" data-cat="none" title="还没有分类的素材（右键素材可移动到分类）">未分类<span class="lib-cat-n">${nNone}</span></button>`);
      }
      for (const c of lib.categories) {
        const n = all.filter(m => m.categoryId === c.id).length;
        chips.push(`<button class="lib-cat${this.activeCat === c.id ? ' active' : ''}" data-cat="${U.esc(c.id)}" title="${U.esc(c.name)} · ${n} 个素材&#10;右键：重命名 / 删除 / 导入素材到此分类&#10;可把素材卡片直接拖到分类上">${ER.icon ? ER.icon('tag', 11) : ''}${U.esc(c.name)}<span class="lib-cat-n">${n}</span></button>`);
      }
      chips.push(`<button class="lib-cat lib-cat-new" data-cat="__new" title="新建分类">${ER.icon ? ER.icon('plus', 11) : ''}新建分类</button>`);
      el.innerHTML = chips.join('');
    },

    renderSearchResults() {
      const el = document.getElementById('libSearchResults');
      if (!el) return;
      let results = [];
      if (this.query && ER.Captions) results = ER.Captions.searchDialog(this.query);
      this.results = results;
      document.body.classList.toggle('searching-dialog', !!this.query && results.length > 0);
      if (!this.query) { el.classList.add('hidden'); el.innerHTML = ''; return; }
      if (!results.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
      const fps = ER.state.project.fps || 30;
      const qlen = this.query.length;
      el.classList.remove('hidden');
      el.innerHTML = `<div class="lsr-head">${ER.icon('search', 11)}<span>对白匹配 ${results.length} 条</span></div>` + results.slice(0, 30).map((r, i) => {
        const idx = Math.max(0, r.idx);
        const from = Math.max(0, idx - 12), to = Math.min(r.text.length, idx + qlen + 26);
        const pre = (from > 0 ? '…' : '') + r.text.slice(from, idx);
        const hit = r.text.slice(idx, idx + qlen);
        const post = r.text.slice(idx + qlen, to) + (to < r.text.length ? '…' : '');
        const timeLabel = r.time !== null ? U.fmtTimecode(r.time, fps) : '未上时间线';
        return `<button class="lsr-row" data-cue-index="${i}" title="点击定位到这句对白">
          <span class="lsr-time">${timeLabel}</span>
          <span class="lsr-text">${U.esc(pre)}<mark>${U.esc(hit)}</mark>${U.esc(post)}</span>
          <span class="lsr-media">${U.esc(r.mediaName)}</span>
        </button>`;
      }).join('');
    },

    // ---------- 操作 ----------
    addAtPlayhead(mediaId) {
      const p = ER.state.project;
      const media = p.media[mediaId];
      if (!media) return;
      const t = Math.max(0, ER.state.currentTime || 0);
      ER.pushHistory();
      const track = ER.defaultTrackForMedia ? ER.defaultTrackForMedia(p, media) : undefined;
      const clip = ER.addMediaClip(mediaId, { start: t, trackId: track ? track.id : undefined });
      ER.state.selection = clip ? clip.id : null;
      ER.state.selectedMediaId = null;
      ER.markDirty();
      ER.notifyChanged();
      ER.toast && ER.toast(`已添加到播放头位置：${media.name}`);
      if (clip && ER.followTo) ER.followTo(clip.start);
      else if (ER.timeline && ER.timeline.revealTime) ER.timeline.revealTime(t);
    },

    addAtEnd(mediaId) {
      ER.appendMedia(mediaId);
    },

    moveToCategory(mediaId, categoryId) {
      const p = ER.state.project;
      const m = p.media[mediaId];
      if (!m) return;
      const changed = ER.moveMediaToCategory(mediaId, categoryId);
      if (changed) {
        const name = categoryId ? (ER.ensureLibrary(p).categories.find(c => c.id === categoryId) || {}).name : '未分类';
        ER.toast && ER.toast(`已移动到「${name || '未分类'}」`);
        ER.Inspector && ER.Inspector.render();
      }
    },

    reorderBefore(dragId, targetId, before) {
      const p = ER.state.project;
      const lib = ER.ensureLibrary(p);
      const from = lib.order.indexOf(dragId);
      let to = lib.order.indexOf(targetId);
      if (from < 0 || to < 0 || from === to) return;
      ER.pushHistory();
      lib.order.splice(from, 1);
      to = lib.order.indexOf(targetId);
      lib.order.splice(before ? to : to + 1, 0, dragId);
      ER.markDirty();
      ER.notifyChanged();
      ER.toast && ER.toast('已调整素材顺序');
    },

    // ---------- 对话框 ----------
    async promptNewCategory() {
      if (!ER.UI) return;
      const name = await ER.UI.prompt({ title: '新建分类', value: '', placeholder: '例如：鞋子 / 服装 / 片头素材', confirmText: '创建', maxlength: 40, required: true });
      if (name === null) return;
      const res = ER.addLibCategory(name);
      if (res && res.error) { ER.toast && ER.toast(res.error, 'error'); return; }
      this.activeCat = res.id;
      this.render();
      ER.toast && ER.toast(`已新建分类「${res.name}」`);
    },

    async promptRenameMedia(mediaId) {
      if (!ER.UI) return;
      const m = ER.state.project.media[mediaId];
      if (!m) return;
      const cur = String(m.name || '');
      const base = cur.replace(/\.[^.]+$/, '');
      const name = await ER.UI.prompt({ title: '重命名素材', value: base, placeholder: '素材名称', confirmText: '保存', maxlength: 120, required: true });
      if (name === null || name === base) return;
      if (ER.renameMedia(mediaId, name)) ER.toast && ER.toast('已重命名');
      ER.Inspector && ER.Inspector.render();
    },

    async confirmDeleteMedia(mediaId) {
      if (!ER.UI) return;
      const m = ER.state.project.media[mediaId];
      if (!m) return;
      const count = ER.mediaClipCount ? ER.mediaClipCount(mediaId) : 0;
      const ok = await ER.UI.confirm({
        title: '从媒体库删除素材？',
        message: `「${String(m.name || '').replace(/\.[^.]+$/, '')}」${count ? `在时间线上还有 ${count} 个片段，会一起删除` : '还不在时间线上'}。原文件不会被删除，可以用 Ctrl+Z 撤销。`,
        confirmText: '删除', danger: true,
      });
      if (!ok) return;
      const wasSelected = ER.state.selectedMediaId === mediaId;
      if (ER.removeMedia(mediaId)) {
        if (wasSelected) ER.state.selectedMediaId = null;
        ER.toast && ER.toast('已从媒体库删除（Ctrl+Z 可撤销）');
        ER.Inspector && ER.Inspector.render();
      }
    },

    async saveCopy(mediaId) {
      const m = ER.state.project.media[mediaId];
      if (!m) return;
      if (!m.path) { ER.toast && ER.toast('这个素材没有本地文件路径', 'error'); return; }
      if (!window.api || !window.api.saveMediaCopy) { ER.toast && ER.toast('当前环境不支持保存副本', 'error'); return; }
      const res = await window.api.saveMediaCopy(m.path, m.name || '素材副本');
      if (res && res.ok) ER.toast && ER.toast(`副本已保存：${res.path}`, 'success', 3200);
      else if (res && !res.canceled) ER.toast && ER.toast('保存失败：' + (res.error || '未知错误'), 'error');
    },

    async showInfo(mediaId) {
      const m = ER.state.project.media[mediaId];
      if (!m) return;
      const count = ER.mediaClipCount ? ER.mediaClipCount(mediaId) : 0;
      const cat = m.categoryId ? ((ER.ensureLibrary(ER.state.project).categories.find(c => c.id === m.categoryId) || {}).name || '未分类') : '未分类';
      let sizeText = '';
      try {
        if (window.api && window.api.statMedia && m.path) {
          const st = await window.api.statMedia(m.path);
          if (st && st.exists) sizeText = `文件大小：${(st.size / 1048576).toFixed(2)} MB\n修改时间：${new Date(st.mtimeMs).toLocaleString()}\n`;
          else sizeText = '⚠ 原文件不存在或已移动\n';
        }
      } catch (_) {}
      const msg = [
        `名称：${m.name || ''}`,
        `类型：${m.kind === 'video' ? '视频' : m.kind === 'audio' ? '音频' : '图片'}`,
        m.width && m.height ? `尺寸：${m.width}×${m.height}` : '',
        m.kind !== 'image' ? `时长：${U.fmtDur(m.duration || 0)}（${(m.duration || 0).toFixed(2)} 秒）` : '',
        m.fps ? `帧率：${m.fps} fps` : '',
        `分类：${cat}`,
        `时间线片段：${count} 个`,
        sizeText,
        `路径：${m.path || '（无）'}`,
      ].filter(Boolean).join('\n');
      if (ER.UI) await ER.UI.alert({ title: '素材信息', message: msg });
    },

    async showInFolder(mediaId) {
      const m = ER.state.project.media[mediaId];
      if (!m || !m.path) return;
      if (window.api && window.api.showItemInFolder) await window.api.showItemInFolder(m.path);
    },

    async copyPath(mediaId) {
      const m = ER.state.project.media[mediaId];
      if (!m || !m.path) return;
      try { if (window.api && window.api.writeClipboard) await window.api.writeClipboard(m.path); ER.toast && ER.toast('已复制文件路径'); } catch (_) {}
    },

    removeClipsOf(mediaId) {
      const n = ER.removeMediaClips(mediaId);
      if (n) ER.toast && ER.toast(`已从时间线移除 ${n} 个片段（素材仍保留在媒体库）`);
      else ER.toast && ER.toast('时间线上没有这个素材的片段');
    },

    // ---------- 右键菜单 ----------
    openCardMenu(mediaId, x, y) {
      if (!ER.UI) return;
      const p = ER.state.project;
      const m = p.media[mediaId];
      if (!m) return;
      const lib = ER.ensureLibrary(p);
      const catId = m.categoryId || '';
      const clipCount = ER.mediaClipCount ? ER.mediaClipCount(mediaId) : 0;
      const idx = lib.order.indexOf(mediaId);
      const n = lib.order.length;
      const catSub = [
        { label: '未分类', icon: 'tag', hint: catId === '' ? '当前' : '', disabled: catId === '', onClick: () => this.moveToCategory(mediaId, '') },
      ];
      if (lib.categories.length) catSub.push({ separator: true });
      for (const c of lib.categories) {
        catSub.push({ label: c.name, icon: 'tag', hint: catId === c.id ? '当前' : '', disabled: catId === c.id, onClick: () => this.moveToCategory(mediaId, c.id) });
      }
      catSub.push({ separator: true });
      catSub.push({
        label: '新建分类并移入…', icon: 'plus', onClick: async () => {
          if (!ER.UI) return;
          const name = await ER.UI.prompt({ title: '新建分类并移入', value: '', placeholder: '分类名称', confirmText: '创建并移入', required: true, maxlength: 40 });
          if (name === null) return;
          const res = ER.addLibCategory(name);
          if (res && res.error) { ER.toast && ER.toast(res.error, 'error'); return; }
          this.moveToCategory(mediaId, res.id);
        },
      });

      const orderSub = [
        { label: '移到最前', icon: 'up', disabled: idx <= 0, onClick: () => ER.moveMediaOrder(mediaId, 'top') && ER.toast && ER.toast('已移到最前') },
        { label: '上移一位', icon: 'up', disabled: idx <= 0, onClick: () => ER.moveMediaOrder(mediaId, 'up') && ER.toast && ER.toast('已上移') },
        { label: '下移一位', icon: 'down', disabled: idx < 0 || idx >= n - 1, onClick: () => ER.moveMediaOrder(mediaId, 'down') && ER.toast && ER.toast('已下移') },
        { label: '移到最后', icon: 'down', disabled: idx < 0 || idx >= n - 1, onClick: () => ER.moveMediaOrder(mediaId, 'bottom') && ER.toast && ER.toast('已移到最后') },
      ];

      ER.UI.showMenu(x, y, [
        { label: '添加到时间线末尾', icon: 'plus', onClick: () => this.addAtEnd(mediaId) },
        { label: '添加到播放头位置', icon: 'play', hint: U.fmtTimecode(ER.state.currentTime || 0, p.fps || 30), onClick: () => this.addAtPlayhead(mediaId) },
        { separator: true },
        { label: '移动到分类', icon: 'tag', hint: catId ? (lib.categories.find(c => c.id === catId) || {}).name : '未分类', submenu: catSub },
        { label: '调整顺序', icon: 'sliders', submenu: orderSub },
        { separator: true },
        { label: '重命名…', icon: 'edit', hint: 'F2', onClick: () => this.promptRenameMedia(mediaId) },
        { label: '保存素材副本到…', icon: 'save', onClick: () => this.saveCopy(mediaId) },
        { separator: true },
        { label: '在文件夹中显示', icon: 'folder', onClick: () => this.showInFolder(mediaId) },
        { label: '复制文件路径', icon: 'copy', onClick: () => this.copyPath(mediaId) },
        { label: '素材信息', icon: 'info', onClick: () => this.showInfo(mediaId) },
        { separator: true },
        { label: `从时间线移除片段${clipCount ? `（${clipCount}）` : ''}`, icon: 'razor', disabled: !clipCount, onClick: () => this.removeClipsOf(mediaId) },
        { label: '从媒体库删除', icon: 'trash', danger: true, onClick: () => this.confirmDeleteMedia(mediaId) },
      ]);
    },

    openCatMenu(catId, x, y) {
      if (!ER.UI) return;
      const p = ER.state.project;
      const lib = ER.ensureLibrary(p);
      const cat = lib.categories.find(c => c.id === catId);
      if (!cat) return;
      const items = [];
      if (catId === 'all') {
        items.push({ label: '新建分类…', icon: 'plus', onClick: () => this.promptNewCategory() });
        items.push({ label: '导入素材…', icon: 'import', onClick: () => this.importFromDialog() });
        ER.UI.showMenu(x, y, items);
        return;
      }
      if (catId === 'none') {
        items.push({ label: '新建分类…', icon: 'plus', onClick: () => this.promptNewCategory() });
        items.push({ label: '导入素材…', icon: 'import', onClick: () => this.importFromDialog() });
        ER.UI.showMenu(x, y, items);
        return;
      }
      const count = Object.values(p.media).filter(m => m.categoryId === catId).length;
      items.push(
        { label: '导入素材到此分类…', icon: 'import', onClick: () => this.importFromDialog(catId) },
        { label: '查看此分类', icon: 'tag', onClick: () => { this.activeCat = catId; this.render(); } },
        { separator: true },
        {
          label: '重命名分类…', icon: 'edit', onClick: async () => {
            if (!ER.UI) return;
            const name = await ER.UI.prompt({ title: '重命名分类', value: cat.name, confirmText: '保存', required: true, maxlength: 40 });
            if (name === null) return;
            const res = ER.renameLibCategory(catId, name);
            if (res && res.error) { ER.toast && ER.toast(res.error, 'error'); return; }
            this.render();
            ER.toast && ER.toast('分类已重命名');
          },
        },
        {
          label: '删除分类', icon: 'trash', danger: true, disabled: !count && false, onClick: async () => {
            if (!ER.UI) return;
            const ok = await ER.UI.confirm({ title: '删除分类？', message: `删除分类「${cat.name}」后，里面的 ${count} 个素材会回到「未分类」，素材本身不会删除。`, confirmText: '删除分类', danger: true });
            if (!ok) return;
            ER.deleteLibCategory(catId);
            if (this.activeCat === catId) this.activeCat = 'all';
            this.render();
            ER.toast && ER.toast('分类已删除');
          },
        },
        { separator: true },
        {
          label: `导出此分类素材列表`, icon: 'export', disabled: !count, onClick: () => this.copyCategoryList(catId),
        },
      );
      ER.UI.showMenu(x, y, items);
    },

    copyCategoryList(catId) {
      const p = ER.state.project;
      const lib = ER.ensureLibrary(p);
      const cat = lib.categories.find(c => c.id === catId);
      if (!cat) return;
      const names = lib.order.map(id => p.media[id]).filter(m => m && m.categoryId === catId).map(m => m.name || '');
      if (!names.length) return;
      if (window.api && window.api.writeClipboard) window.api.writeClipboard(names.join('\n'));
      ER.toast && ER.toast(`已复制「${cat.name}」的 ${names.length} 个素材名称`);
    },

    openBlankMenu(x, y) {
      if (!ER.UI) return;
      ER.UI.showMenu(x, y, [
        { label: '导入素材…', icon: 'import', onClick: () => this.importFromDialog(this.activeCat !== 'all' && this.activeCat !== 'none' && this.activeCat !== 'none' ? this.activeCat : '') },
        { label: '新建分类…', icon: 'plus', onClick: () => this.promptNewCategory() },
        { separator: true },
        { label: '显示全部素材', icon: 'image', disabled: this.activeCat === 'all' && !this.query, onClick: () => { this.activeCat = 'all'; this.query = ''; const s = document.getElementById('libSearch'); if (s) s.value = ''; this.render(); } },
      ]);
    },

    // F2 重命名当前选中的素材
    async renameSelected() {
      const id = ER.state.selectedMediaId;
      if (!id) return false;
      await this.promptRenameMedia(id);
      return true;
    },

    // ---------- 导入 ----------
    async importFromDialog(categoryId) {
      const paths = await window.api.importMediaDialog();
      if (!paths || !paths.length) return [];
      return await this.importFiles(paths, categoryId || '');
    },

    async importFiles(paths, categoryId) {
      if (!paths || !paths.length) return [];
      const catId = categoryId || '';
      ER.toast && ER.toast(`正在导入 ${paths.length} 个素材…`);
      let items = [];
      try {
        items = await window.api.probeMedia(paths);
      } catch (e) {
        ER.toast && ER.toast('导入失败：' + (e.message || e), 'error');
        return [];
      }
      const errors = (items || []).filter(m => m && m.error);
      const okItems = (items || []).filter(m => m && !m.error);
      if (!okItems.length) {
        ER.toast && ER.toast('导入失败：' + (errors[0] ? errors[0].error : '无法读取文件'), 'error');
        return [];
      }
      const snapshot = JSON.stringify(ER.state.project);
      const res = ER.addMediaItems(okItems);
      if (catId && res.added.length) {
        const lib = ER.ensureLibrary ? ER.ensureLibrary(ER.state.project) : null;
        if (lib && lib.categories.some(c => c.id === catId)) {
          for (const m of res.added) m.categoryId = catId;
        }
      }
      if (res.added.length) {
        ER.state.history.push(snapshot);
        if (ER.state.history.length > 100) ER.state.history.shift();
        ER.state.future.length = 0;
        ER.markDirty();
        ER.notifyChanged();
      }
      if (errors.length) {
        const e0 = errors[0];
        ER.toast && ER.toast(`有 ${errors.length} 个文件无法导入：${e0.name}（${e0.error}）`, 'error', 3600);
      } else if (res.added.length) {
        ER.toast && ER.toast(`已导入 ${res.added.length} 个素材`, 'success');
      }
      return res.added;
    },

    /** 供自动化测试使用的钩子 */
    debugState() {
      const p = ER.state.project;
      const lib = ER.ensureLibrary(p);
      return {
        categories: lib.categories.map(c => ({ id: c.id, name: c.name })),
        order: lib.order.slice(),
        activeCat: this.activeCat,
        selectedMediaId: ER.state.selectedMediaId,
      };
    },
  };
})();