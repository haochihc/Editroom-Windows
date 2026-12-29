/* Editroom for Windows — 自动字幕与对白搜索（UI + 本地语音识别调度） */
(function () {
  const U = ER.util;
  const $ = (id) => document.getElementById(id);
  const C = () => window.EditroomCaptions;
  const LANG_NAMES = { zh: '中文', en: '英语', ja: '日语', ko: '韩语', fr: '法语', de: '德语', es: '西班牙语', ru: '俄语', auto: '自动', '': '自动' };

  ER.Captions = {
    open: false,
    busyId: null,
    progress: {},
    editMediaId: null,
    unsub: null,

    init() {
      const btn = $('btnCaptions');
      if (btn) btn.addEventListener('click', () => this.togglePanel());
      if (this.unsub) { try { this.unsub(); } catch (_) {} }
      this.unsub = window.api.onAsrProgress((data) => {
        const p = ER.state.project;
        const media = Object.values(p.media || {}).find(m => m.path === data.mediaPath);
        if (!media) return;
        this.progress[media.id] = data;
        this.updateProgressUI(media.id);
      });
      if (window.__ER_ASR_MODE__ === 'cloud' && window.api.getAsrConfig) {
        window.api.getAsrConfig().then((cfg) => {
          this.cloudCfg = Object.assign({ baseUrl: '', apiKey: '', model: '' }, cfg || {});
          if (this.open) this.renderPanel();
        }).catch(() => {});
      }
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.open && !ER.Export.modalOpen) { this.closePanel(); }
      });
    },

    // ---------- 数据 ----------
    buildCues() {
      try { return C().buildCues(ER.state.project); } catch (_) { return []; }
    },
    transcriptsCount() {
      const p = ER.state.project;
      return Object.keys(p.transcripts || {}).length;
    },
    captionableMedia() {
      const p = ER.state.project;
      return Object.values(p.media || {}).filter(m => (m.kind === 'video' && m.hasAudio) || (m.kind === 'audio' && m.hasAudio) || p.transcripts[m.id]);
    },
    langLabel(lang) { return LANG_NAMES[lang] || lang || '自动'; },

    // ---------- 识别调度 ----------
    async transcribeMedia(mediaId, silent) {
      const p = ER.state.project;
      const m = p.media[mediaId];
      if (!m) return false;
      if (this.busyId) {
        if (!silent) ER.toast && ER.toast('正在识别另一个素材，请稍候…');
        return false;
      }
      if (!m.hasAudio && m.kind !== 'audio') {
        ER.toast && ER.toast('这个素材没有声音，无法识别字幕', 'error');
        return false;
      }
      const langEl = $('capLang');
      const language = langEl ? langEl.value : (localStorage.getItem('editroom.asrLang') || 'auto');
      this.busyId = mediaId;
      this.progress[mediaId] = { stage: 'prepare', percent: 0 };
      this.updateProgressUI(mediaId);
      if (!this.open) ER.toast && ER.toast('正在识别语音并生成字幕…');
      let res;
      try { res = await window.api.transcribe({ mediaPath: m.path, language }); }
      catch (e) { res = { ok: false, error: e.message || String(e) }; }
      this.busyId = null;
      delete this.progress[mediaId];
      this.updateProgressUI(mediaId);
      if (!res || !res.ok) {
        ER.toast && ER.toast('字幕识别失败：' + ((res && res.error) || '未知错误'), 'error', 4200);
        return false;
      }
      if (!res.segments || !res.segments.length) {
        ER.toast && ER.toast('没有识别到人声内容', 'error');
        return false;
      }
      ER.pushHistory();
      p.transcripts[mediaId] = { language: res.language || '', segments: res.segments, at: Date.now() };
      p.captions.enabled = true;
      p.captions.hidden = false;
      this.editMediaId = mediaId;
      ER.markDirty();
      ER.notifyChanged();
      ER.toast && ER.toast(`已生成 ${res.segments.length} 段字幕（${this.langLabel(res.language)}）· 可点“字幕”查看和修改文字`, 'success', 3200);
      return true;
    },

    async transcribeAll() {
      const list = this.captionableMedia().filter(m => m.hasAudio || m.kind === 'audio');
      const todo = list.filter(m => !ER.state.project.transcripts[m.id]);
      // 已有部分识别结果的补充，仍需要全部；只是优先未识别的
      if (!todo.length) {
        if (this.transcriptsCount()) {
          const p = ER.state.project;
          if (!p.captions.enabled) { ER.pushHistory(); p.captions.enabled = true; p.captions.hidden = false; ER.markDirty(); ER.notifyChanged(); }
          ER.toast && ER.toast('所有带声音的素材都已识别；字幕已开启');
          if (this.open) this.renderPanel();
          return;
        }
        ER.toast && ER.toast('时间线/媒体库里没有带声音的素材', 'error');
        return;
      }
      let okCount = 0;
      for (const m of todo) {
        // 如果在识别中被打断，继续下一个
        if (this.open && !$('capBackdrop') && ER.Export.modalOpen) break;
        const ok = await this.transcribeMedia(m.id, true);
        if (ok) okCount++;
      }
      if (this.open) this.renderPanel();
      ER.toast && ER.toast(`字幕识别完成：成功 ${okCount} / ${todo.length} 个素材`, okCount ? 'success' : 'error', 3200);
    },

    ensureCaptionsOn() {
      const p = ER.state.project;
      if (!p.captions.enabled) { p.captions.enabled = true; p.captions.hidden = false; ER.notifyChanged(); }
    },

    // ---------- 对白搜索 ----------
    searchDialog(query) {
      const q = String(query || '').trim().toLowerCase();
      if (!q) return [];
      const p = ER.state.project;
      const cues = C().buildCues(Object.assign({}, p, { captions: Object.assign({}, p.captions, { enabled: true, hidden: false }) }));
      const results = [];
      const seen = new Set();
      for (const c of cues) {
        const idx = c.text.toLowerCase().indexOf(q);
        if (idx < 0) continue;
        const key = Math.round(c.start * 20) + '|' + c.text;
        if (seen.has(key)) continue;
        seen.add(key);
        const media = p.media[c.mediaId];
        results.push({
          time: c.start, end: c.end, text: c.text, idx, mediaId: c.mediaId,
          mediaName: media ? String(media.name || '').replace(/\.[^.]+$/, '') : '素材',
        });
      }
      // 如果某些素材已识别但还没放到时间线，也允许搜到并提示
      for (const mid of Object.keys(p.transcripts || {})) {
        const cuesOnTimeline = cues.some(c => c.mediaId === mid);
        if (cuesOnTimeline) continue;
        const media = p.media[mid];
        if (!media) continue;
        for (const u of C().transcriptUnits(p.transcripts[mid])) {
          const idx = u.text.toLowerCase().indexOf(q);
          if (idx < 0) continue;
          results.push({ time: null, end: null, text: u.text, idx, mediaId: mid, sourceTime: u.start, mediaName: String(media.name || '').replace(/\.[^.]+$/, '') });
        }
      }
      return results.slice(0, 40);
    },

    jumpToCue(result) {
      const p = ER.state.project;
      if (typeof ER.pause === 'function') ER.pause();
      if (result.time === null || result.time === undefined) {
        // 素材还没上时间线：添加到 V1 再定位
        ER.pushHistory();
        const clip = ER.addMediaClip(result.mediaId, { start: undefined });
        ER.markDirty(); ER.notifyChanged();
        if (!clip) { ER.toast && ER.toast('该素材还没放到时间线'); return; }
        const srcTime = result.sourceTime || 0;
        ER.selectClip(clip.id);
        ER.seek(clip.start + Math.max(0, (srcTime - (clip.inPoint || 0)) / (clip.speed || 1)));
        ER.toast && ER.toast('素材不在时间线上，已自动添加并定位');
        return;
      }
      // 找到该媒体在时间线上的片段并定位
      let best = null;
      for (const tr of p.tracks) {
        if (tr.hidden && tr.kind === 'video') continue;
        for (const c of tr.clips) {
          if (c.mediaId !== result.mediaId) continue;
          const D = ER.effectiveDuration(c);
          const speed = Number(c.speed) || 1;
          const src = (result.time - c.start) * speed + (c.inPoint || 0);
          if (result.time >= c.start - 0.01 && result.time <= c.start + D + 0.01) { best = { c, t: result.time }; break; }
          if (!best) best = { c, t: c.start + (result.sourceTime || 0) / speed };
        }
        if (best && best.t >= best.c.start && best.t <= best.c.start + ER.effectiveDuration(best.c)) break;
      }
      if (best) {
        ER.selectClip(best.c.id);
        ER.seek(best.t);
      } else {
        ER.seek(result.time);
      }
      ER.toast && ER.toast('已定位到这句对白：' + U.fmtTimecode(result.time, p.fps));
    },

    // ---------- 面板 ----------
    togglePanel() { if (this.open) this.closePanel(); else this.openPanel(); },

    openPanel() {
      if (ER.Export.modalOpen) { ER.toast && ER.toast('先关闭导出窗口'); return; }
      if (ER.Magic && ER.Magic.open) ER.Magic.closePanel();
      this.open = true;
      if (!this.editMediaId) {
        const ids = Object.keys(ER.state.project.transcripts || {});
        this.editMediaId = ids[0] || null;
      }
      this.renderPanel();
    },

    closePanel() {
      this.open = false;
      const root = $('modalRoot');
      if (root && !ER.Export.modalOpen) root.innerHTML = '';
      if (ER.refreshCaptionsBadge) ER.refreshCaptionsBadge();
    },

    updateProgressUI(mediaId) {
      if (!this.open) return;
      const row = $('capRow-' + mediaId);
      const prog = this.progress[mediaId];
      const p = ER.state.project;
      const m = p.media[mediaId];
      if (!row || !m) return;
      const statusEl = row.querySelector('.cap-status');
      const actionEl = row.querySelector('.cap-actions');
      const tr = p.transcripts[mediaId];
      if (prog) {
        const stage = prog.stage === 'extract' ? '正在提取音频…' : prog.stage === 'prepare' ? '正在准备识别环境…' : `正在识别语音… ${Math.round(prog.percent || 0)}%`;
        if (statusEl) { statusEl.textContent = stage; statusEl.className = 'cap-status busy'; }
        if (actionEl) actionEl.innerHTML = `<button class="btn small" data-cap-cancel>取消</button>`;
      } else {
        if (tr) {
          if (statusEl) { statusEl.textContent = `已识别 · ${this.langLabel(tr.language)} · ${tr.segments.length} 段`; statusEl.className = 'cap-status done'; }
          if (actionEl) actionEl.innerHTML = `<button class="btn small" data-cap-show="${mediaId}">编辑文字</button><button class="btn small" data-cap-transcribe="${mediaId}">重新识别</button>`;
        } else {
          if (statusEl) { statusEl.textContent = '未识别'; statusEl.className = 'cap-status'; }
          if (actionEl) actionEl.innerHTML = `<button class="btn small accent" data-cap-transcribe="${mediaId}">识别</button>`;
        }
      }
    },

    renderPanel() {
      if (!this.open) return;
      const p = ER.state.project;
      const st = Object.assign({}, C().DEFAULT_STYLE, p.captions.style || {});
      const cues = this.buildCues();
      const mediaList = this.captionableMedia();
      const busy = !!this.busyId;
      const rows = mediaList.map(m => {
        const tr = p.transcripts[m.id];
        const prog = this.progress[m.id] || (this.busyId === m.id ? { stage: 'prepare', percent: 0 } : null);
        const stage = prog ? (prog.stage === 'extract' ? '正在提取音频…' : prog.stage === 'prepare' ? '正在准备识别环境…' : `正在识别语音… ${Math.round(prog.percent || 0)}%`) : '';
        const status = prog ? stage : (tr ? `已识别 · ${this.langLabel(tr.language)} · ${tr.segments.length} 段` : '未识别');
        const cls = prog ? 'busy' : (tr ? 'done' : '');
        const actions = prog
          ? `<button class="btn small" data-cap-cancel>取消</button>`
          : (tr ? `<button class="btn small" data-cap-show="${m.id}">编辑文字</button><button class="btn small" data-cap-transcribe="${m.id}">重新识别</button>`
                : `<button class="btn small accent" data-cap-transcribe="${m.id}" ${busy ? 'disabled' : ''}>识别</button>`);
        const dur = m.kind === 'image' ? '' : U.fmtDur(m.duration || 0);
        return `<div class="cap-row" id="capRow-${m.id}">
          <span class="cap-ico">${ER.icon(m.kind === 'audio' ? 'music' : 'video', 15)}</span>
          <div class="cap-meta"><div class="cap-name">${U.esc(String(m.name || '').replace(/\.[^.]+$/, ''))}</div>
            <div class="cap-sub">${m.kind === 'audio' ? '音频' : '视频'} · ${dur} · <span class="cap-status ${cls}">${status}</span></div></div>
          <div class="cap-actions">${actions}</div>
        </div>`;
      }).join('') || `<div class="cap-empty">媒体库里还没有带声音的视频或音频素材，先导入素材。</div>`;

      const editIds = Object.keys(p.transcripts || {});
      if (!this.editMediaId || !p.transcripts[this.editMediaId]) this.editMediaId = editIds[0] || null;
      const editMedia = this.editMediaId ? p.media[this.editMediaId] : null;
      const editTr = this.editMediaId ? p.transcripts[this.editMediaId] : null;
      let segHtml = '';
      if (editTr) {
        segHtml = editTr.segments.map((s, i) => `<div class="cap-seg">
          <span class="cap-seg-t">${U.fmtDur(s.start)}</span>
          <input class="inp cap-seg-inp" data-cap-seg="${i}" value="${U.esc(s.text)}" spellcheck="false">
        </div>`).join('');
      } else {
        segHtml = `<div class="cap-empty">先识别一个素材，识别出的文字会显示在这里，可直接修改。</div>`;
      }
      const tabs = editIds.map(id => {
        const m = p.media[id];
        if (!m) return '';
        return `<button class="chip ${id === this.editMediaId ? 'active' : ''}" data-cap-tab="${id}">${U.esc(String(m.name || '').replace(/\.[^.]+$/, ''))}</button>`;
      }).join('');
      const fontOpts = ER.FONTS.map(f => `<option value="${f.id}" ${f.id === st.fontFamily ? 'selected' : ''}>${f.label}</option>`).join('');
      const langSel = (() => { try { return localStorage.getItem('editroom.asrLang') || 'auto'; } catch (_) { return 'auto'; } })();
      const langOpts = [['auto', '自动检测'], ['zh', '中文'], ['en', 'English'], ['ja', '日本語'], ['ko', '한국어']]
        .map(([v, l]) => `<option value="${v}" ${v === langSel ? 'selected' : ''}>${l}</option>`).join('');
      const cloud = window.__ER_ASR_MODE__ === 'cloud';
      const cc = Object.assign({ baseUrl: '', apiKey: '', model: '' }, this.cloudCfg || {});
      const cloudBlock = cloud ? `
          <div class="cap-cloud" id="capCloud">
            <div class="cap-section-title">${ER.icon('sliders', 13)}<span>云端语音识别设置（在线版）</span></div>
            <div class="row3">
              <input class="inp" id="capCloudBase" placeholder="接口地址，如 https://api.openai.com/v1 或 https://api.groq.com/openai/v1" value="${U.esc(cc.baseUrl || '')}" spellcheck="false">
              <input class="inp" id="capCloudModel" placeholder="模型名，如 whisper-1 / whisper-large-v3" value="${U.esc(cc.model || '')}" spellcheck="false">
              <input class="inp" id="capCloudKey" type="password" placeholder="API Key（只保存在本机）" value="${U.esc(cc.apiKey || '')}" spellcheck="false">
            </div>
            <div class="field-hint" style="display:flex;align-items:center;gap:10px">
              <span style="flex:1">识别时会把素材的音频上传到上面填的 OpenAI 兼容 /audio/transcriptions 接口（OpenAI、Groq、硅基流动或自建服务），需要电脑能联网。</span>
              <button class="btn small accent" id="capCloudSave">保存设置</button>
            </div>
          </div>` : '';
      const html = `<div class="modal-backdrop" id="capBackdrop">
        <div class="modal wide cap-modal">
          <div class="m-head">
            <div><h2>自动字幕</h2>
              <div class="m-sub" style="margin:4px 0 0">${cloud ? '云端语音识别（在线版）· 调用你配置的兼容接口 · 字幕会跟着片段裁剪和移动' : '本地语音识别 whisper.cpp · 离线完成，素材不出本机 · 字幕会跟着片段裁剪和移动'}</div></div>
            <button class="m-close" data-cap-close title="关闭">${ER.icon('x', 16)}</button>
          </div>
          <div class="cap-toolbar">
            <button class="btn small accent" id="capTranscribeAll" ${busy ? 'disabled' : ''}>${ER.icon('sparkle', 12)} 一键识别全部素材</button>
            <select class="inp cap-lang" id="capLang" title="识别语言">${langOpts}</select>
            <label class="cap-check"><input type="checkbox" id="capEnabled" ${p.captions.enabled ? 'checked' : ''}> 在预览与导出中显示字幕</label>
            <span class="cap-count">${cues.length ? `当前时间线 ${cues.length} 条字幕` : '还没有可显示的字幕'}</span>
          </div>${cloudBlock}
          <div class="cap-section-title">${ER.icon('video', 13)}<span>素材识别状态</span></div>
          <div class="cap-list">${rows}</div>
          <div class="cap-grid">
            <div class="cap-pane">
              <div class="cap-section-title">${ER.icon('sliders', 13)}<span>字幕样式</span></div>
              <div class="field-row">
                <div class="field-top"><span class="field-label">字号（画面高度占比）</span><span class="field-value" id="capValsize">${Number(st.size).toFixed(1)}%</span></div>
                <input type="range" data-cap-style="size" min="2.5" max="10" step="0.1" value="${st.size}" style="--p:${((st.size - 2.5) / 7.5 * 100).toFixed(1)}%">
              </div>
              <div class="field-row">
                <div class="field-top"><span class="field-label">垂直位置</span><span class="field-value" id="capValy">${Math.round(st.y * 100)}%</span></div>
                <input type="range" data-cap-style="y" min="0.5" max="0.95" step="0.01" value="${st.y}" style="--p:${((st.y - 0.5) / 0.45 * 100).toFixed(1)}%">
              </div>
              <div class="field-row">
                <div class="field-top"><span class="field-label">底框不透明度（0 为纯描边）</span><span class="field-value" id="capValbgOpacity">${Math.round(Number(st.bgOpacity) * 100)}%</span></div>
                <input type="range" data-cap-style="bgOpacity" min="0" max="0.95" step="0.05" value="${st.bgOpacity}" style="--p:${(Number(st.bgOpacity) / 0.95 * 100).toFixed(1)}%">
              </div>
              <div class="row2">
                <div class="field-row"><div class="field-top"><span class="field-label">字体</span></div><select class="inp" data-cap-style="fontFamily">${fontOpts}</select></div>
                <div class="field-row"><div class="field-top"><span class="field-label">文字颜色</span></div><input type="color" class="inp cap-color" data-cap-style="color" value="${U.esc(st.color || '#ffffff')}"></div>
              </div>
              <div class="field-hint">导出时会按这套样式把字幕直接烧录进视频画面。</div>
            </div>
            <div class="cap-pane">
              <div class="cap-section-title">${ER.icon('text', 13)}<span>识别文本（可修改，字幕实时更新）</span></div>
              ${tabs ? `<div class="chips cap-tabs">${tabs}</div>` : ''}
              <div class="cap-segs">${segHtml}</div>
            </div>
          </div>
          <div class="m-foot">
            <button class="btn" data-cap-close>关闭</button>
            <button class="btn accent" data-cap-close>完成</button>
          </div>
        </div>
      </div>`;
      const root = $('modalRoot');
      root.innerHTML = html;
      ER.hydrateIcons(root);
      this.bindPanel(root);
    },

    bindPanel(root) {
      const p = ER.state.project;
      root.querySelectorAll('[data-cap-close]').forEach(el => el.addEventListener('click', () => this.closePanel()));
      const backdrop = root.querySelector('#capBackdrop');
      if (backdrop) backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) this.closePanel(); });

      const allBtn = root.querySelector('#capTranscribeAll');
      if (allBtn) allBtn.addEventListener('click', () => this.transcribeAll());
      const langEl = root.querySelector('#capLang');
      if (langEl) langEl.addEventListener('change', () => { try { localStorage.setItem('editroom.asrLang', langEl.value); } catch (_) {} });
      const cloudSave = root.querySelector('#capCloudSave');
      if (cloudSave) cloudSave.addEventListener('click', async () => {
        const cfg = {
          baseUrl: (root.querySelector('#capCloudBase') || {}).value || '',
          model: (root.querySelector('#capCloudModel') || {}).value || '',
          apiKey: (root.querySelector('#capCloudKey') || {}).value || '',
        };
        try {
          await window.api.setAsrConfig(cfg);
          this.cloudCfg = cfg;
          ER.toast && ER.toast('云端识别设置已保存', 'success');
        } catch (e) {
          ER.toast && ER.toast('保存失败：' + ((e && e.message) || e), 'error');
        }
      });

      const en = root.querySelector('#capEnabled');
      if (en) en.addEventListener('change', () => {
        ER.pushHistory();
        p.captions.enabled = !!en.checked;
        p.captions.hidden = false;
        ER.markDirty(); ER.notifyChanged();
        this.renderPanel();
      });

      root.querySelectorAll('[data-cap-transcribe]').forEach(el => el.addEventListener('click', () => this.transcribeMedia(el.dataset.capTranscribe)));
      root.querySelectorAll('[data-cap-cancel]').forEach(el => el.addEventListener('click', () => { window.api.cancelTranscribe(); }));
      root.querySelectorAll('[data-cap-show]').forEach(el => el.addEventListener('click', () => { this.editMediaId = el.dataset.capShow; this.renderPanel(); }));
      root.querySelectorAll('[data-cap-tab]').forEach(el => el.addEventListener('click', () => { this.editMediaId = el.dataset.capTab; this.renderPanel(); }));

      root.querySelectorAll('[data-cap-style]').forEach(el => {
        const handler = () => {
          const key = el.dataset.capStyle;
          let v = el.type === 'range' ? Number(el.value) : el.value;
          p.captions.style[key] = v;
          if (key === 'size' || key === 'y' || key === 'bgOpacity') {
            el.style.setProperty('--p', (((v - Number(el.min)) / (Number(el.max) - Number(el.min))) * 100).toFixed(1) + '%');
            const valEl = root.querySelector('#capVal' + key);
            if (valEl) valEl.textContent = key === 'size' ? Number(v).toFixed(1) + '%' : Math.round(key === 'y' ? v * 100 : v * 100) + '%';
          }
          ER.markDirty();
          if (ER.notifyLive) ER.notifyLive();
        };
        el.addEventListener('input', handler);
        el.addEventListener('change', handler);
      });

      root.querySelectorAll('[data-cap-seg]').forEach(el => {
        el.addEventListener('change', () => {
          const tr = ER.state.project.transcripts[this.editMediaId];
          const i = Number(el.dataset.capSeg);
          if (!tr || !tr.segments[i]) return;
          const text = String(el.value || '').trim();
          if (!text || text === tr.segments[i].text) return;
          ER.pushHistory();
          tr.segments[i].text = text;
          ER.markDirty();
          if (ER.notifyLive) ER.notifyLive();
          ER.toast && ER.toast('字幕文字已更新');
        });
      });
    },
  };
})();