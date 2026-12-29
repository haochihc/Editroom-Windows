/* Editroom for Windows — 多轨时间线（渲染 + 拖拽 / 裁切 / 剃刀 / 吸附 / 缩放） */
(function () {
  const U = ER.util;
  const ROW_H = 64;
  const RULER_H = 28;

  ER.Timeline = class {
    constructor(refs) {
      this.scroll = refs.scroll;
      this.content = refs.content;
      this.lanes = refs.lanes;
      this.rulerCanvas = refs.rulerCanvas;
      this.playhead = refs.playhead;
      this.headerRows = refs.headerRows;
      this.headersScroll = refs.headersScroll;
      this.width = 0;
      this.height = 0;
      this.rangeLayer = document.createElement('div');
      this.rangeLayer.className = 'tl-range';
      this.rangeLayer.style.display = 'none';
      this.markerLayer = document.createElement('div');
      this.markerLayer.className = 'tl-markers';
      this.content.insertBefore(this.rangeLayer, this.playhead);
      this.content.insertBefore(this.markerLayer, this.playhead);
      this.bind();
    }

    bind() {
      // 标尺、播放头红线与空白处点击/拖动：移动播放头并实时刷新预览
      this.scroll.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const mkEl = e.target.closest('.tl-marker');
        if (mkEl) {
          e.preventDefault(); e.stopPropagation();
          const mk = (ER.state.project.markers || []).find(m => m.id === mkEl.dataset.id);
          if (mk) { ER.pause && ER.pause(true); ER.seek(mk.time); this.revealTime(mk.time); }
          return;
        }
        const onPlayhead = e.target.closest('#playhead');
        if (e.target.closest('.tl-trans')) return; // 转场标记自己处理点击
        if (!onPlayhead && e.target.closest('.clip')) return;
        const lane = e.target.closest('.lane');
        const inRuler = e.target.closest('#ruler');
        if (onPlayhead || lane || inRuler) {
          e.preventDefault();
          if (lane && !onPlayhead && ER.state.selection) ER.selectClip(null);
          else if (!inRuler && !onPlayhead && ER.state.selection) ER.selectClip(null);
          this.startScrub(e);
        }
      });

      // 片段点击 / 拖动 / 裁切 / 剃刀
      this.lanes.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const transEl = e.target.closest('.tl-trans');
        if (transEl) {
          e.stopPropagation(); e.preventDefault();
          ER.selectClip(transEl.dataset.transClip);
          return;
        }
        const clipEl = e.target.closest('.clip');
        if (!clipEl) return;
        e.stopPropagation();
        e.preventDefault();
        const id = clipEl.dataset.id;
        const rec = ER.findClip(id);
        if (!rec) return;
        if (rec.track.locked) { ER.toast && ER.toast('轨道已锁定，先点轨道头的小锁解锁'); return; }
        const time = this.timeFromEvent(e);
        if (ER.state.tool === 'razor') {
          ER.splitClip(id, time);
          return;
        }
        ER.selectClip(id);
        const isLeft = e.target.closest('.trim.l');
        const isRight = e.target.closest('.trim.r');
        if (isLeft) this.startTrim(e, ER.findClip(id), 'l');
        else if (isRight) this.startTrim(e, ER.findClip(id), 'r');
        else this.startMove(e, rec);
      });

      // 标尺 / 标记点 / 转场标记右键菜单
      this.scroll.addEventListener('contextmenu', (e) => {
        const transEl = e.target.closest('.tl-trans');
        if (transEl && ER.UI && ER.Transitions) {
          e.preventDefault(); e.stopPropagation();
          const bId = transEl.dataset.transClip;
          const bRec = ER.findClip(bId);
          if (!bRec) return;
          const T = ER.Transitions;
          const cur = T.normalizeTransition(bRec.clip.transitionIn) || {};
          const items = [
            { label: '无转场', icon: 'x', onClick: () => ER.setClipTransition(bId, { kind: 'none' }) },
            { separator: true },
          ];
          for (const k of Object.keys(T.KINDS)) {
            items.push({ label: `${T.KINDS[k].name}${cur.kind === k ? '  ✓' : ''}`, icon: k === 'dipToBlack' ? 'shadow' : 'transition', onClick: () => ER.setClipTransition(bId, { kind: k }) });
          }
          items.push({ separator: true });
          for (const d of Object.keys(T.WIPE_DIRS)) {
            const wd = T.WIPE_DIRS[d];
            items.push({ label: `擦除·${wd.name}（${wd.desc}）${cur.kind === 'wipe' && cur.dir === d ? '  ✓' : ''}`, onClick: () => ER.setClipTransition(bId, { kind: 'wipe', dir: d }) });
          }
          ER.UI.showMenu(e.clientX, e.clientY, items);
          return;
        }
        const mkEl = e.target.closest('.tl-marker');
        if (mkEl && ER.UI) {
          e.preventDefault(); e.stopPropagation();
          const mk = (ER.state.project.markers || []).find(m => m.id === mkEl.dataset.id);
          if (!mk) return;
          ER.UI.showMenu(e.clientX, e.clientY, [
            { label: '跳到这个标记', icon: 'play', onClick: () => { ER.pause && ER.pause(true); ER.seek(mk.time); this.revealTime(mk.time); } },
            {
              label: '重命名标记…', icon: 'edit', onClick: async () => {
                const v = await ER.UI.prompt({ title: '重命名标记', value: mk.label, confirmText: '保存', required: true, maxlength: 40 });
                if (v !== null && v !== mk.label) ER.renameMarker(mk.id, v);
              },
            },
            { label: '删除标记', icon: 'trash', danger: true, onClick: () => ER.removeMarker(mk.id) },
          ]);
          return;
        }
        if (ER.state.project.tracks.some(t => t.clips.length) && !e.target.closest('.clip') && !e.target.closest('#playhead')) {
          const t = this.timeFromEvent(e);
          if (ER.UI) {
            e.preventDefault();
            ER.UI.showMenu(e.clientX, e.clientY, [
              { label: `在 ${t.toFixed(2)}s 添加标记`, icon: 'tag', onClick: () => ER.addMarker(t) },
              { label: '设此处为入点 (I)', icon: 'up', disabled: false, onClick: () => ER.setInPoint(t) },
              { label: '设此处为出点 (O)', icon: 'down', disabled: false, onClick: () => ER.setOutPoint(t) },
              { separator: true },
              { label: '清除入出点选区', icon: 'x', disabled: ER.state.project.inPoint == null && ER.state.project.outPoint == null, onClick: () => ER.clearInOut() },
              { label: '清除全部标记', icon: 'trash', danger: true, disabled: !(ER.state.project.markers || []).length, onClick: () => ER.clearMarkers() },
            ]);
          }
        }
      });

      // 轨道头按钮（隐藏 / 静音 / 独奏 / 锁定 / 删除空轨）
      this.headerRows.parentElement.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const row = btn.closest('[data-track-id]');
        if (!row) return;
        const tr = ER.state.project.tracks.find(t => t.id === row.dataset.trackId);
        if (!tr) return;
        const act = btn.dataset.action;
        if (act === 'toggle-hide') tr.hidden = !tr.hidden;
        else if (act === 'toggle-mute') tr.muted = !tr.muted;
        else if (act === 'toggle-solo') { ER.setTrackSolo(tr.id); return; }
        else if (act === 'toggle-lock') tr.locked = !tr.locked;
        else if (act === 'remove-track') { ER.removeTrack(tr.id); return; }
        ER.markDirty();
        ER.notifyChanged();
      });

      // Ctrl + 滚轮缩放
      this.scroll.addEventListener('wheel', (e) => {
        if (e.ctrlKey) {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
          ER.zoomBy(factor, e.clientX);
        }
      }, { passive: false });

      // 垂直滚动时轨道头同步
      this.scroll.addEventListener('scroll', () => {
        this.headersScroll.style.transform = `translateY(${-this.scroll.scrollTop}px)`;
      });
    }

    timeFromEvent(e) {
      const rect = this.content.getBoundingClientRect();
      return Math.max(0, (e.clientX - rect.left) / ER.state.zoom);
    }

    startScrub(e) {
      ER.pause && ER.pause(true);
      document.body.style.cursor = 'ew-resize';
      const sc = this.scroll;
      let lastX = e.clientX;
      let lastY = e.clientY;
      let done = false;
      let raf = 0;
      const apply = () => { ER.seek(this.timeFromEvent({ clientX: lastX })); };
      // 红线拖到时间线可视区左右边缘（或拖出可视区）时，轨道自动跟着滚动，越靠边滚得越快
      const tick = () => {
        if (done) return;
        const rect = sc.getBoundingClientRect();
        const edge = 36;      // 触发自动滚动的边缘感应带（像素）
        const maxSpeed = 28;  // 每帧最多滚动像素
        const nearY = lastY >= rect.top - 28 && lastY <= rect.bottom + 28;
        let dx = 0;
        if (nearY && lastX > rect.right - edge) {
          const over = Math.min(edge * 3, lastX - (rect.right - edge));
          dx = 3 + (over / edge) * (maxSpeed - 3);
        } else if (nearY && lastX < rect.left + edge) {
          const over = Math.min(edge * 3, (rect.left + edge) - lastX);
          dx = -(3 + (over / edge) * (maxSpeed - 3));
        }
        if (dx !== 0) {
          const before = sc.scrollLeft;
          sc.scrollLeft = Math.max(0, before + dx);
          if (sc.scrollLeft !== before) apply();
        }
        raf = requestAnimationFrame(tick);
      };
      const move = (ev) => {
        lastX = ev.clientX;
        lastY = ev.clientY;
        apply();
      };
      apply();
      raf = requestAnimationFrame(tick);
      const up = () => {
        done = true;
        cancelAnimationFrame(raf);
        document.body.style.cursor = '';
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    }

    snapPoints(ignoreId) {
      const s = ER.state;
      const pts = [0, s.currentTime];
      for (const tr of s.project.tracks) {
        for (const c of tr.clips) {
          if (c.id === ignoreId) continue;
          pts.push(c.start, c.start + ER.effectiveDuration(c));
        }
      }
      return pts;
    }
    nearestSnap(t, ignoreId, thresh) {
      let best = null;
      for (const c of this.snapPoints(ignoreId)) {
        if (Math.abs(t - c) <= thresh) {
          if (best === null || Math.abs(t - c) < Math.abs(t - best)) best = c;
        }
      }
      return best;
    }

    startMove(e, rec) {
      const s = ER.state;
      const zoom = s.zoom;
      const clipId = rec.clip.id;
      const origStart = rec.clip.start;
      const startX = e.clientX, startY = e.clientY;
      // 鼠标抓住的画面位置（相对片段开头）：拖动时播放头跟着它走，预览实时刷新为手下那一帧
      const grabTime = this.timeFromEvent(e);
      const grabOffset = U.clamp(grabTime - origStart, 0, Math.max(0, ER.effectiveDuration(rec.clip) - 0.001));
      let started = false, snapshot = null;
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        if (!started) {
          if (Math.abs(dx) < 3 && Math.abs(ev.clientY - startY) < 3) return;
          started = true;
          snapshot = JSON.stringify(s.project);
          ER.pause && ER.pause(true);
          document.body.style.cursor = 'grabbing';
        }
        const cur = ER.findClip(clipId);
        if (!cur) return;
        let newStart = Math.max(0, origStart + dx / zoom);
        const dur = ER.effectiveDuration(cur.clip);
        if (s.snap) {
          const thresh = 8 / zoom;
          let best = null;
          for (const c of this.snapPoints(clipId)) {
            if (Math.abs(newStart - c) <= thresh) {
              if (best === null || Math.abs(newStart - c) < Math.abs(newStart - best)) best = c;
            }
            const ns = c - dur;
            if (ns >= 0 && Math.abs(newStart - ns) <= thresh) {
              if (best === null || Math.abs(newStart - ns) < Math.abs(newStart - best)) best = ns;
            }
          }
          if (best !== null) newStart = Math.max(0, best);
        }
        cur.clip.start = U.round(newStart, 3);
        // 跨轨道移动（仅同类型轨道）
        const rect = this.lanes.getBoundingClientRect();
        const ti = Math.floor((ev.clientY - rect.top) / ROW_H);
        if (ti >= 0 && ti < s.project.tracks.length && ti !== cur.ti) {
          const target = s.project.tracks[ti];
          if (target.kind === ER.trackKindForClip(cur.clip) && !target.locked) {
            cur.track.clips.splice(cur.ci, 1);
            target.clips.push(cur.clip);
          }
        }
        this.render(false);
        // 进度（红线 + 时间码 + 预览画面）跟着被拖动的片段一起实时移动
        const durNow = ER.effectiveDuration(cur.clip);
        ER.seek(cur.clip.start + Math.min(grabOffset, Math.max(0, durNow - 0.001)));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        if (started && snapshot) {
          s.history.push(snapshot);
          if (s.history.length > 100) s.history.shift();
          s.future.length = 0;
          ER.markDirty();
          ER.notifyChanged();
        }
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }

    startTrim(e, rec, side) {
      const s = ER.state;
      const zoom = s.zoom;
      const clipId = rec.clip.id;
      const orig = { start: rec.clip.start, duration: rec.clip.duration, inPoint: rec.clip.inPoint, speed: rec.clip.speed };
      const effNow = ER.effectiveDuration(rec.clip);
      const speed = U.clamp(U.num(orig.speed, 1) || 1, 0.1, 16);
      const media = rec.clip.mediaId ? s.project.media[rec.clip.mediaId] : null;
      const minDur = Math.max(1 / (s.project.fps || 30), 1 / 30);
      const startX = e.clientX;
      let started = false, snapshot = null;
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        if (!started) {
          if (Math.abs(dx) < 2) return;
          started = true;
          snapshot = JSON.stringify(s.project);
          ER.pause && ER.pause(true);
          document.body.style.cursor = 'ew-resize';
        }
        const cur = ER.findClip(clipId);
        if (!cur) return;
        const c = cur.clip;
        const type = c.type;
        if (side === 'l') {
          let delta = dx / zoom;
          if (s.snap) {
            const cand = this.nearestSnap(orig.start + delta, clipId, 8 / zoom);
            if (cand !== null) delta = cand - orig.start;
          }
          let maxDelta = orig.duration - minDur;
          if (type === 'video' || type === 'audio') maxDelta = Math.min(maxDelta, orig.inPoint / speed);
          // 向左最多拉回到开始时间 0
          const minDelta = -orig.start;
          delta = U.clamp(delta, minDelta, maxDelta);
          c.start = U.round(orig.start + delta, 4);
          c.duration = U.round(orig.duration - delta, 4);
          if (type === 'video' || type === 'audio') c.inPoint = U.round(Math.max(0, orig.inPoint + delta * speed), 4);
          c.fadeIn = Math.min(U.num(c.fadeIn), c.duration);
          c.audioFadeIn = Math.min(U.num(c.audioFadeIn), c.duration);
        } else {
          let newDur = orig.duration + dx / zoom;
          if (s.snap) {
            const cand = this.nearestSnap(orig.start + newDur, clipId, 8 / zoom);
            if (cand !== null) newDur = cand - orig.start;
          }
          newDur = Math.max(minDur, newDur);
          if (type === 'video' || type === 'audio') {
            const mediaDur = media && U.num(media.duration) > 0 ? U.num(media.duration) : Infinity;
            const maxDur = Math.max(minDur, (mediaDur - orig.inPoint) / speed);
            newDur = Math.min(newDur, maxDur);
          }
          c.duration = U.round(newDur, 4);
          c.fadeOut = Math.min(U.num(c.fadeOut), c.duration);
          c.audioFadeOut = Math.min(U.num(c.audioFadeOut), c.duration);
        }
        this.render(false);
        // 裁剪时播放头贴着正在拖的那条边，预览实时显示裁切后的首帧/末帧
        const durNow = ER.effectiveDuration(c);
        ER.seek(side === 'l' ? c.start : Math.max(c.start, c.start + durNow - 0.02));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        if (started && snapshot) {
          s.history.push(snapshot);
          if (s.history.length > 100) s.history.shift();
          s.future.length = 0;
          ER.markDirty();
          ER.notifyChanged();
        }
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }

    // ---------------- 渲染 ----------------
    render(withChrome = true) {
      const s = ER.state;
      const p = s.project;
      const dur = ER.projectDuration();
      const rows = p.tracks.length;
      const viewW = this.scroll.clientWidth || 800;
      const viewH = this.scroll.clientHeight || 260;
      const minW = Math.max(200, viewW);
      const seconds = Math.max(dur + 6, 16, s.currentTime + 6);
      const width = Math.max(minW, Math.ceil(seconds * s.zoom));
      const minH = Math.max(viewH, RULER_H + rows * ROW_H + 26);
      this.width = width;
      this.height = minH;
      this.content.style.width = width + 'px';
      this.content.style.height = Math.max(minH, RULER_H + rows * ROW_H) + 'px';
      this.playhead.style.height = (RULER_H + rows * ROW_H + 12) + 'px';

      if (withChrome) {
        this.renderHeaders();
        this.drawRuler();
      }
      this.renderLanes();
      this.renderOverlays();
      this.updatePlayhead(false);
    }

    /** 标记点 + 入出点选区覆盖层 */
    renderOverlays() {
      const s = ER.state, p = s.project, zoom = s.zoom;
      const marks = Array.isArray(p.markers) ? p.markers : [];
      if (this.markerLayer) {
        this.markerLayer.style.height = RULER_H + 'px';
        this.markerLayer.innerHTML = marks.map(m =>
          `<div class="tl-marker" data-id="${U.esc(m.id)}" style="left:${(m.time * zoom).toFixed(1)}px" title="${U.esc(m.label)} · ${m.time.toFixed(2)}s&#10;单击跳转 · 右键重命名 / 删除"><span class="tl-marker-pin"></span><span class="tl-marker-t">${U.esc(m.label)}</span></div>`
        ).join('');
      }
      if (this.rangeLayer) {
        const hasIn = p.inPoint !== null && p.inPoint !== undefined;
        const hasOut = p.outPoint !== null && p.outPoint !== undefined;
        if (hasIn || hasOut) {
          const dur = ER.projectDuration();
          const a = hasIn ? Math.max(0, Math.min(Number(p.inPoint), dur)) : 0;
          const b = hasOut ? Math.max(0, Math.min(Number(p.outPoint), dur || Number(p.outPoint))) : dur;
          if (b > a + 0.01) {
            this.rangeLayer.style.display = 'block';
            this.rangeLayer.style.left = (a * zoom) + 'px';
            this.rangeLayer.style.width = Math.max(2, (b - a) * zoom) + 'px';
            this.rangeLayer.style.top = RULER_H + 'px';
            this.rangeLayer.style.height = Math.max(0, this.height - RULER_H) + 'px';
            this.rangeLayer.innerHTML = `<span class="tl-range-tag left">入 ${a.toFixed(2)}s</span><span class="tl-range-tag right">出 ${b.toFixed(2)}s</span>`;
          } else {
            this.rangeLayer.style.display = 'none';
          }
        } else {
          this.rangeLayer.style.display = 'none';
        }
      }
    }

    renderHeaders() {
      const p = ER.state.project;
      let html = '';
      p.tracks.forEach(tr => {
        const isVideo = tr.kind === 'video';
        const off = isVideo ? tr.hidden : tr.muted;
        const icon = isVideo ? (tr.hidden ? 'eyeOff' : 'eye') : (tr.muted ? 'volumeX' : 'volume');
        const sameCount = p.tracks.filter(t => t.kind === tr.kind).length;
        html += `<div class="th-row" data-track-id="${tr.id}">
          <div class="th-top"><span class="th-kind-dot ${tr.kind}"></span><span class="th-name">${U.esc(tr.name)}</span></div>
          <div class="th-btns">
            <button class="th-btn ${off ? 'on' : ''}" data-action="${isVideo ? 'toggle-hide' : 'toggle-mute'}" title="${isVideo ? (tr.hidden ? '显示轨道' : '隐藏轨道（不参与预览和导出）') : (tr.muted ? '取消静音' : '静音整条轨道')}">${ER.icon(icon, 14)}</button>
            <button class="th-btn th-solo ${tr.solo ? 'on' : ''}" data-action="toggle-solo" title="${tr.solo ? '取消独奏（恢复正常播放）' : '独奏：只播放同类型中开启独奏的轨道'}">S</button>
            <button class="th-btn ${tr.locked ? 'on' : ''}" data-action="toggle-lock" title="${tr.locked ? '解锁轨道' : '锁定轨道（防止误拖动）'}">${ER.icon(tr.locked ? 'lock' : 'unlock', 14)}</button>
            ${tr.clips.length === 0 && sameCount > 1 ? `<button class="th-btn" data-action="remove-track" title="删除空轨道">${ER.icon('x', 12)}</button>` : ''}
          </div>
        </div>`;
      });
      this.headerRows.innerHTML = html;
      this.headersScroll.style.transform = `translateY(${-this.scroll.scrollTop}px)`;
    }

    drawRuler() {
      const s = ER.state;
      const zoom = s.zoom;
      const width = this.width, H = RULER_H;
      const dpr = window.devicePixelRatio || 1;
      const cv = this.rulerCanvas;
      cv.width = Math.max(1, Math.floor(width * dpr));
      cv.height = Math.floor(H * dpr);
      cv.style.width = width + 'px';
      cv.style.height = H + 'px';
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, H);
      const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600];
      let step = steps[steps.length - 1];
      for (const st of steps) { if (st * zoom >= 74) { step = st; break; } }
      const minor = step / 5;
      const total = width / zoom;
      const fmt = (t) => {
        if (step >= 1) {
          const total = Math.round(t);
          const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, sec = total % 60;
          return h > 0 ? `${h}:${U.pad2(m)}:${U.pad2(sec)}` : `${m}:${U.pad2(sec)}`;
        }
        const m = Math.floor(t / 60), sec = t - m * 60;
        return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
      };
      ctx.font = '10px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.textBaseline = 'top';
      // 小刻度
      if (width / (minor * zoom) < 5000) {
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        for (let t = 0; t <= total + 1e-6; t += minor) {
          const x = Math.round(t * zoom) + 0.5;
          ctx.fillRect(x, H - 4, 1, 4);
        }
      }
      // 大刻度 + 标签
      for (let t = 0; t <= total + 1e-6; t += step) {
        const tt = Math.round(t * 1000) / 1000;
        const x = Math.round(tt * zoom) + 0.5;
        ctx.fillStyle = 'rgba(255,255,255,0.34)';
        ctx.fillRect(x, H - 8, 1, 8);
        ctx.fillStyle = '#747470';
        ctx.fillText(fmt(tt), x + 5, 5);
      }
    }

    clipHtml(clip, media) {
      const s = ER.state, zoom = s.zoom;
      const eff = ER.effectiveDuration(clip);
      const left = clip.start * zoom;
      const w = Math.max(4, eff * zoom);
      const selected = s.selection === clip.id ? ' selected' : '';
      const razor = s.tool === 'razor' ? ' tool-razor' : '';
      let cls = 'c-video', inner = '', name = clip.name || '';
      if (clip.type === 'video' || clip.type === 'image') {
        cls = 'c-video';
        const url = media && (media.strip || media.thumbnail);
        if (url) inner += `<div class="bg" style="background-image:url('${url.replace(/'/g, '%27')}')"></div>`;
        if (clip.type === 'video' && media && media.waveform) {
          inner += `<div class="wavebg" style="background-image:url('${media.waveform}')"></div>`;
        }
        inner += `<div class="shade"></div>`;
      } else if (clip.type === 'audio') {
        cls = 'c-audio';
        if (media && media.waveform) inner += `<div class="wavebg" style="background-image:url('${media.waveform}')"></div>`;
        else inner += `<div class="shade"></div>`;
      } else if (clip.type === 'solid') {
        cls = 'c-overlay';
        inner += `<div class="solidbg" style="background:${U.esc(clip.solidColor || '#ff4a1c')}"></div>`;
        name = '纯色背景';
      } else if (clip.type === 'text') {
        cls = 'c-overlay';
        inner += `<div class="overlay-badge">T</div><div class="txt-preview">${U.esc((clip.text && clip.text.content) || '文本')}</div>`;
        name = '';
      }
      const fin = Math.min(w, U.num(clip.fadeIn) * zoom);
      const fout = Math.min(w, U.num(clip.fadeOut) * zoom);
      if (fin > 0.5) inner += `<div class="fade in" style="width:${fin}px"></div>`;
      if (fout > 0.5) inner += `<div class="fade out" style="width:${fout}px"></div>`;
      const sp = U.num(clip.speed, 1);
      const speedBadge = (clip.type === 'video' || clip.type === 'audio') && Math.abs(sp - 1) > 0.001
        ? `<span class="speed-badge">${(+sp.toFixed(2))}×</span>` : '';
      const revBadge = clip.reversed ? `<span class="clip-badge-rev" title="已倒放">倒</span>` : '';
      return `<div class="clip ${cls}${selected}${razor}" data-id="${clip.id}" style="left:${left.toFixed(2)}px;width:${w.toFixed(2)}px">
        ${inner}
        ${name ? `<div class="name">${U.esc(name)}</div>` : ''}
        <div class="dur">${U.fmtDur(eff)}</div>
        ${speedBadge}
        ${revBadge}
        <div class="trim l"></div><div class="trim r"></div>
      </div>`;
    }

    renderLanes() {
      const s = ER.state, p = s.project;
      const T = ER.Transitions, fps = p.fps || 30;
      let html = '';
      p.tracks.forEach((tr, ti) => {
        const clips = tr.clips.slice().sort((a, b) => a.start - b.start);
        let inner = clips.map(c => this.clipHtml(c, c.mediaId ? p.media[c.mediaId] : null)).join('');
        // 转场标记：画在后一片段的接缝处（前一片段末尾 / 后一片段开头）
        if (tr.kind === 'video' && T) {
          for (let i = 1; i < clips.length; i++) {
            const a = clips[i - 1], b = clips[i];
            const ti2 = T.normalizeTransition(b.transitionIn);
            if (!ti2) continue;
            const r = T.resolve(a, b, a.mediaId ? p.media[a.mediaId] : null, b.mediaId ? p.media[b.mediaId] : null, fps);
            const label = T.labelOf(ti2);
            const short = T.KINDS[ti2.kind].short + (ti2.kind === 'wipe' ? (T.WIPE_DIRS[ti2.dir] || T.WIPE_DIRS.left).name.slice(1) : '');
            const info = r
              ? `${label} · ${r.duration.toFixed(2)}s${r.duration + 0.005 < ti2.duration ? `（素材余量有限，已从 ${ti2.duration.toFixed(2)}s 缩短）` : ''}`
              : `${label} · 当前不生效（两段素材接缝前后都没有多余画面）`;
            inner += `<div class="tl-trans${r ? '' : ' invalid'}" data-trans-clip="${b.id}" style="left:${(b.start * s.zoom).toFixed(1)}px" title="转场：${U.esc(info)}&#10;单击选中后一个片段 · 右键快速更换">${short}</div>`;
          }
        }
        html += `<div class="lane ${ti % 2 ? 'alt' : ''}${tr.locked ? ' locked' : ''}" data-track-id="${tr.id}" style="top:${ti * ROW_H}px;height:${ROW_H}px">${inner}</div>`;
      });
      if (ER.totalClips() === 0) {
        html += `<div class="tl-empty-hint">${ER.icon('import', 15)} 把素材从左侧拖到这里，或双击素材自动添加到时间线</div>`;
      }
      this.lanes.innerHTML = html;
    }

    updatePlayhead(autoScroll) {
      const s = ER.state;
      const x = s.currentTime * (s.zoom || 60);
      this.playhead.style.transform = `translateX(${x.toFixed(2)}px)`;
      if (autoScroll && s.playing) {
        const left = this.scroll.scrollLeft;
        const view = this.scroll.clientWidth;
        if (x > left + view - 70) this.scroll.scrollLeft = x - 90;
        else if (x < left) this.scroll.scrollLeft = Math.max(0, x - 60);
      }
    }

    /** 把时间线横向滚动到能看见指定时间的位置（操作跟随时用） */
    revealTime(t) {
      const x = (t || 0) * (ER.state.zoom || 60);
      const view = this.scroll.clientWidth || 800;
      const pad = Math.min(120, view * 0.25);
      const left = this.scroll.scrollLeft;
      if (x < left + pad || x > left + view - pad) {
        this.scroll.scrollLeft = Math.max(0, x - view * 0.32);
      }
    }
  };
})();