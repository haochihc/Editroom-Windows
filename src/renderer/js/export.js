/* Editroom for Windows — 导出对话框 */
(function () {
  const U = ER.util;
  const QUALITY = {
    high: { name: '高清（画质优先）', crf: 18, preset: 'medium' },
    balanced: { name: '标准（推荐）', crf: 22, preset: 'fast' },
    small: { name: '压缩（体积优先）', crf: 27, preset: 'veryfast' },
  };
  const RING_C = 2 * Math.PI * 48;

  ER.Export = {
    state: null,
    modalOpen: false,
    timer: null,
    unsub: null,

    init() {
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.modalOpen) { e.preventDefault(); this.close(); }
      });
    },

    async open() {
      if (this.modalOpen) return;
      if (ER.totalClips() === 0) { ER.toast && ER.toast('时间线还是空的，先导入素材并添加到时间线', 'error'); return; }
      if (ER.state.exporting) return;
      const p = ER.state.project;
      const safeName = U.sanitizeName(p.name);
      let defaultPath = '';
      try { defaultPath = await window.api.defaultExportPath(safeName); } catch (_) {}
      if (!defaultPath) defaultPath = 'C:\\Users\\Public\\Videos\\' + safeName + '.mp4';
      this.state = {
        fmt: { ratio: 'original', resolution: '1080', fps: 'source', quality: 'high', codec: 'h264', loudness: '-14', autoLevel: false, exportRange: true },
        outputPath: defaultPath,
        dir: U.dirName(defaultPath),
        fileName: U.baseName(defaultPath),
        busy: false,
        view: 'config',
        progress: { percent: 0, time: 0 },
        options: null,
        result: null,
        error: null,
        logTail: '',
        startedAt: 0,
      };
      this.modalOpen = true;
      this.render();
    },

    close() {
      if (this.state && this.state.busy) {
        window.api.cancelExport();
        return; // 等导出任务结束、主进程清理完再关
      }
      this.cleanup();
    },

    cleanup() {
      clearInterval(this.timer); this.timer = null;
      if (this.unsub) { try { this.unsub(); } catch (_) {} this.unsub = null; }
      const root = document.getElementById('modalRoot');
      if (root) root.innerHTML = '';
      this.modalOpen = false;
      this.state = null;
    },

    dimsFor() {
      const p = ER.state.project;
      const f = this.state.fmt;
      let rw, rh;
      if (f.ratio === 'original') { rw = p.width; rh = p.height; }
      else { const r = ER.RATIOS[f.ratio]; rw = r.w; rh = r.h; }
      let W, H;
      if (f.resolution === 'source') {
        if (f.ratio === 'original') { W = p.width; H = p.height; }
        else {
          const short = Math.min(p.width, p.height);
          if (rw >= rh) { H = short; W = short * rw / rh; } else { W = short; H = short * rh / rw; }
        }
      } else {
        const base = Number(f.resolution);
        if (rw >= rh) { H = base; W = base * rw / rh; } else { W = base; H = base * rh / rw; }
      }
      return { width: Math.max(2, Math.round(W / 2) * 2), height: Math.max(2, Math.round(H / 2) * 2) };
    },
    fpsOut() {
      const p = ER.state.project;
      return this.state.fmt.fps === 'source' ? p.fps : Number(this.state.fmt.fps);
    },
    summaryText() {
      if (!this.state) return '';
      const d = this.dimsFor(), fps = this.fpsOut(), q = QUALITY[this.state.fmt.quality];
      const f = this.state.fmt;
      const codec = f.codec === 'h265' ? 'H.265' : 'H.264';
      const lufs = f.loudness === 'none' ? '原音量' : `${f.loudness} LUFS`;
      const extra = (f.autoLevel ? ' · 自动均衡音量' : '') + (f.exportRange && ER.effectiveRange && ER.effectiveRange().active ? ' · 仅导出选区' : '');
      return `${d.width} × ${d.height} · ${fps} fps · ${codec} · ${q.name.split('（')[0]} · ${lufs}${extra}`;
    },

    render() {
      const root = document.getElementById('modalRoot');
      if (!this.state) return;
      clearInterval(this.timer); this.timer = null;
      if (this.state.view === 'config') root.innerHTML = this.configHtml();
      else if (this.state.view === 'progress') { root.innerHTML = this.progressHtml(); this.startTimer(); }
      else if (this.state.view === 'done') root.innerHTML = this.doneHtml();
      else root.innerHTML = this.errorHtml();
      this.bind();
    },

    configHtml() {
      const st = this.state, p = ER.state.project;
      const f = st.fmt;
      const sel = (val, cur) => val === cur ? 'selected' : '';
      const opt = (val, label, cur) => `<option value="${val}" ${sel(val, cur)}>${label}</option>`;
      const ratioOpts = opt('original', `原始比例（${p.width}×${p.height}）`, f.ratio) +
        Object.keys(ER.RATIOS).filter(k => k !== 'original').map(k => opt(k, ER.RATIOS[k].name, f.ratio)).join('');
      const resOpts = opt('source', `原始尺寸`, f.resolution) + opt('2160', '2160p 4K', f.resolution) + opt('1080', '1080p 全高清', f.resolution) + opt('720', '720p 高清', f.resolution) + opt('480', '480p 省流', f.resolution);
      const fpsOpts = opt('source', `原始帧率（${p.fps} fps）`, f.fps) + opt('24', '24 fps 电影感', f.fps) + opt('30', '30 fps', f.fps) + opt('60', '60 fps 流畅', f.fps);
      const codecOpts = opt('h264', 'H.264（兼容性最好）', f.codec) + opt('h265', 'H.265（体积更小）', f.codec);
      const qOpts = Object.keys(QUALITY).map(k => opt(k, QUALITY[k].name, f.quality)).join('');
      const lOpts = opt('-14', '-14 LUFS（抖音 / B站 / 视频号）', f.loudness) + opt('-16', '-16 LUFS（播客 / 口播稳一点）', f.loudness) + opt('-23', '-23 LUFS（广播标准）', f.loudness) + opt('none', '不处理（保留原始音量）', f.loudness);
      const rng = ER.effectiveRange ? ER.effectiveRange() : { active: false, start: 0, end: 0 };
      const rangeChk = rng.active
        ? `<label class="chk-row" title="只导出时间线上入点（I）到出点（O）之间的内容"><input type="checkbox" id="exRange" ${f.exportRange ? 'checked' : ''}><span>只导出入出点选区（${U.fmtDur(rng.start)} – ${U.fmtDur(rng.end)}，共 ${U.fmtDur(rng.end - rng.start)}）</span></label>`
        : '';
      return `<div class="modal-backdrop" data-backdrop>
        <div class="modal wide">
          <div class="m-head">
            <div><h2>导出视频</h2>
              <div class="m-sub" style="margin:4px 0 0">${U.esc(p.name)} · 时长 ${U.fmtDur(ER.projectDuration())} · ${ER.totalClips()} 个片段</div>
            </div>
            <button class="m-close" data-close title="关闭">${ER.icon('x', 16)}</button>
          </div>
          <div class="m-row" style="margin-top:14px">
            <div class="m-label">保存位置</div>
            <div class="m-path">
              <input id="exPath" value="${U.esc(st.outputPath)}" spellcheck="false" readonly title="点击“更改位置”可修改">
              <button class="btn" id="exChoose">${ER.icon('folder', 13)} 更改位置</button>
            </div>
          </div>
          <div class="m-row">
            <div class="m-label">文件名（保存后扩展名决定 MP4 / MOV）</div>
            <input class="inp" id="exName" value="${U.esc(st.fileName)}" spellcheck="false" maxlength="120">
          </div>
          <div class="m-grid">
            <div class="m-row"><div class="m-label">画面比例</div><select class="inp" id="exRatio">${ratioOpts}</select></div>
            <div class="m-row"><div class="m-label">分辨率</div><select class="inp" id="exRes">${resOpts}</select></div>
            <div class="m-row"><div class="m-label">帧率</div><select class="inp" id="exFps">${fpsOpts}</select></div>
            <div class="m-row"><div class="m-label">视频编码</div><select class="inp" id="exCodec">${codecOpts}</select></div>
            <div class="m-row"><div class="m-label">画质</div><select class="inp" id="exQuality">${qOpts}</select></div>
            <div class="m-row"><div class="m-label">响度标准化</div><select class="inp" id="exLoud">${lOpts}</select></div>
          </div>
          <div class="m-checks">
            ${rangeChk}
            <label class="chk-row" title="导出时用动态音量归一化把忽大忽小的片段拉平（适合多段口播/采访拼接）"><input type="checkbox" id="exAutoLevel" ${f.autoLevel ? 'checked' : ''}><span>自动均衡音量（把各段声音大小拉平）</span></label>
          </div>
          <div class="m-collab"><span>输出规格</span><b id="exSummary">${this.summaryText()}</b></div>
          <div class="m-foot">
            <button class="btn" data-close>取消</button>
            <button class="btn accent" id="exStart">${ER.icon('export', 14)} 开始导出</button>
          </div>
        </div>
      </div>`;
    },

    progressHtml() {
      const st = this.state;
      const pct = U.clamp(st.progress.percent || 0, 0, 100);
      const d = st.options || {};
      return `<div class="modal-backdrop" data-backdrop>
        <div class="modal">
          <div class="ex-center">
            <h2 style="margin-bottom:8px">正在导出视频</h2>
            <div class="ex-ring">
              <svg width="108" height="108" viewBox="0 0 108 108">
                <circle class="bg" cx="54" cy="54" r="48" fill="none" stroke-width="6"></circle>
                <circle class="fg" id="exRingFg" cx="54" cy="54" r="48" fill="none" stroke-width="6"
                  stroke-dasharray="${RING_C.toFixed(1)}" stroke-dashoffset="${(RING_C * (1 - pct / 100)).toFixed(1)}"></circle>
              </svg>
              <div class="ex-pct"><span id="exPct">${Math.floor(pct)}</span><small>%</small></div>
            </div>
            <div class="ex-status" id="exStatus">正在渲染画面与混音…</div>
            <div class="ex-meta" id="exTimeMeta">${d.width} × ${d.height} · ${d.fps} fps · ${U.fmtDur(st.progress.time || 0)} / ${U.fmtDur(ER.projectDuration())}</div>
            <div class="ex-meta" style="margin-top:4px">导出期间请不要关闭窗口，完成后会自动提示。</div>
          </div>
          <div class="m-foot" style="justify-content:center">
            <button class="btn" id="exCancel">取消导出</button>
          </div>
        </div>
      </div>`;
    },

    doneHtml() {
      const st = this.state, r = st.result || {};
      const o = st.options || {};
      return `<div class="modal-backdrop" data-backdrop>
        <div class="modal">
          <div class="ex-center">
            <div class="ex-done-ico">${ER.icon('check', 30)}</div>
            <h2>导出完成</h2>
            <div class="ex-meta" style="margin-top:6px">${o.width || ''} × ${o.height || ''} · ${o.fps || ''} fps · ${U.fmtDur(r.duration || ER.projectDuration())}${r.size ? ' · ' + U.fmtBytes(r.size) : ''}</div>
            <div class="ex-path">${U.esc(r.outputPath || st.outputPath)}</div>
            <div class="ex-btns">
              <button class="btn accent" data-ex="open">${ER.icon('play', 13)} 播放视频</button>
              <button class="btn" data-ex="folder">${ER.icon('folder', 13)} 打开所在文件夹</button>
              <button class="btn" data-ex="close">继续编辑</button>
            </div>
          </div>
        </div>
      </div>`;
    },

    errorHtml() {
      const st = this.state;
      return `<div class="modal-backdrop" data-backdrop>
        <div class="modal">
          <div class="ex-center">
            <div class="ex-done-ico" style="background:rgba(255,74,28,.12)">${ER.icon('x', 26)}</div>
            <h2>导出没有完成</h2>
            <div class="ex-meta" style="margin-top:8px">${U.esc(st.error || '未知错误')}</div>
            ${st.logTail ? `<div class="ex-log">${U.esc(st.logTail)}</div>` : ''}
            <div class="ex-btns">
              <button class="btn" data-ex="back">返回修改</button>
              <button class="btn accent" data-ex="retry">再试一次</button>
            </div>
          </div>
        </div>
      </div>`;
    },

    bind() {
      const root = document.getElementById('modalRoot');
      root.querySelectorAll('[data-close]').forEach(el => el.addEventListener('click', () => this.close()));
      const backdrop = root.querySelector('[data-backdrop]');
      if (backdrop) backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) this.close(); });

      const st = this.state;
      if (st.view === 'config') {
        const nameInp = root.querySelector('#exName');
        const pathInp = root.querySelector('#exPath');
        const syncPath = () => {
          let nm = U.sanitizeName(nameInp.value || U.sanitizeName(ER.state.project.name));
          if (!/\.(mp4|mov)$/i.test(nm)) nm += '.mp4';
          st.fileName = nm;
          st.outputPath = (st.dir ? st.dir + '\\' : '') + nm;
          pathInp.value = st.outputPath;
        };
        nameInp.addEventListener('change', syncPath);
        nameInp.addEventListener('blur', syncPath);
        root.querySelector('#exChoose').addEventListener('click', async () => {
          syncPath();
          const picked = await window.api.chooseExportPath(st.outputPath);
          if (picked) {
            st.outputPath = picked;
            st.dir = U.dirName(picked);
            st.fileName = U.baseName(picked);
            nameInp.value = st.fileName;
            pathInp.value = picked;
          }
        });
        const bindSel = (id, key) => {
          const el = root.querySelector(id);
          el.addEventListener('change', () => { st.fmt[key] = el.value; root.querySelector('#exSummary').textContent = this.summaryText(); });
        };
        bindSel('#exRatio', 'ratio'); bindSel('#exRes', 'resolution'); bindSel('#exFps', 'fps');
        bindSel('#exCodec', 'codec'); bindSel('#exQuality', 'quality'); bindSel('#exLoud', 'loudness');
        const bindChk = (id, key) => {
          const el = root.querySelector(id);
          if (!el) return;
          el.addEventListener('change', () => { st.fmt[key] = !!el.checked; root.querySelector('#exSummary').textContent = this.summaryText(); });
        };
        bindChk('#exRange', 'exportRange');
        bindChk('#exAutoLevel', 'autoLevel');
        root.querySelector('#exStart').addEventListener('click', () => this.start());
      } else if (st.view === 'progress') {
        root.querySelector('#exCancel').addEventListener('click', () => {
          const btn = root.querySelector('#exCancel');
          if (btn) { btn.textContent = '正在取消…'; btn.disabled = true; }
          window.api.cancelExport();
        });
      } else if (st.view === 'done') {
        root.querySelectorAll('[data-ex]').forEach(btn => btn.addEventListener('click', () => {
          const act = btn.dataset.ex;
          if (act === 'open') window.api.openPath(st.outputPath);
          else if (act === 'folder') window.api.showItemInFolder(st.outputPath);
          else if (act === 'close') { this.cleanup(); }
        }));
      } else if (st.view === 'error') {
        root.querySelectorAll('[data-ex]').forEach(btn => btn.addEventListener('click', () => {
          const act = btn.dataset.ex;
          if (act === 'back') { st.view = 'config'; st.error = null; st.logTail = ''; this.render(); }
          else if (act === 'retry') { this.start(); }
        }));
      }
    },

    startTimer() {
      clearInterval(this.timer);
      this.timer = setInterval(() => {
        const st = this.state;
        if (!st || st.view !== 'progress') return;
        const p = st.progress || {};
        const pctEl = document.getElementById('exPct');
        const metaEl = document.getElementById('exTimeMeta');
        const o = st.options || {};
        if (pctEl) pctEl.textContent = String(Math.floor(U.clamp(p.percent || 0, 0, 100)));
        if (metaEl) metaEl.textContent = `${o.width} × ${o.height} · ${o.fps} fps · ${U.fmtDur(p.time || 0)} / ${U.fmtDur(ER.projectDuration())} · 已用 ${U.fmtDur((Date.now() - st.startedAt) / 1000)}`;
      }, 500);
    },

    onProgress(d) {
      const st = this.state;
      if (!st || !st.busy) return;
      st.progress = d;
      const pct = U.clamp(d.percent || 0, 0, 100);
      const fg = document.getElementById('exRingFg');
      if (fg) fg.setAttribute('stroke-dashoffset', (RING_C * (1 - pct / 100)).toFixed(1));
      const pctEl = document.getElementById('exPct');
      if (pctEl) pctEl.textContent = String(Math.floor(pct));
      if (pct > 3 && pct < 99) {
        const s = document.getElementById('exStatus');
        if (s) s.textContent = '正在编码视频与音频…';
      }
    },

    async start() {
      const st = this.state;
      if (!st || st.busy) return;
      const p = ER.state.project;
      // 确保输出路径有效
      let out = st.outputPath;
      if (!/\.(mp4|mov)$/i.test(out)) out += '.mp4';
      const dims = this.dimsFor();
      const fps = this.fpsOut();
      const q = QUALITY[st.fmt.quality];
      const rngNow = ER.effectiveRange ? ER.effectiveRange() : { active: false };
      const options = {
        width: dims.width, height: dims.height, fps,
        crf: q.crf, preset: q.preset, codec: st.fmt.codec,
        loudness: st.fmt.loudness === 'none' ? null : Number(st.fmt.loudness),
        autoLevel: !!st.fmt.autoLevel,
        exportRange: !!(rngNow.active && st.fmt.exportRange),
      };
      // 渲染文字图层 PNG
      let textPngs = {};
      try {
        for (const tr of p.tracks) {
          for (const c of tr.clips) {
            if (c.type !== 'text' || tr.hidden) continue;
            const data = ER.renderTextPng(c, dims.width, dims.height);
            if (data) textPngs[c.id] = data;
          }
        }
      } catch (e) { ER.toast && ER.toast('生成文字图层失败：' + e.message, 'error'); return; }

      st.busy = true; st.view = 'progress';
      st.progress = { percent: 0, time: 0, duration: ER.projectDuration() };
      st.options = options; st.startedAt = Date.now(); st.error = null; st.result = null;
      ER.state.exporting = true;
      this.render();
      if (this.unsub) { try { this.unsub(); } catch (_) {} }
      this.unsub = window.api.onExportProgress((d) => this.onProgress(d));

      let res = null;
      try {
        res = await window.api.startExport({
          project: JSON.parse(JSON.stringify(p)),
          options,
          outputPath: out,
          textPngs,
        });
      } catch (e) {
        res = { ok: false, error: '导出进程异常：' + (e.message || e) };
      }
      if (this.unsub) { try { this.unsub(); } catch (_) {} this.unsub = null; }
      ER.state.exporting = false;
      if (!this.state) return; // 已被强制清理
      st.busy = false;
      if (res && res.ok) {
        st.view = 'done'; st.result = res; st.outputPath = res.outputPath || out;
        this.render();
        ER.toast && ER.toast('导出完成：' + U.baseName(st.outputPath), 'success');
      } else {
        const err = (res && res.error) || '导出失败';
        if (/取消/.test(err)) {
          st.view = 'config';
          this.render();
          ER.toast && ER.toast('已取消导出');
        } else {
          st.view = 'error'; st.error = err; st.logTail = (res && res.logTail) || '';
          this.render();
        }
      }
    },
  };
})();