/* Editroom for Windows — 实时预览引擎 / 文字图层导出 */
(function () {
  const U = ER.util;

  function curveVal(x, curve) {
    x = U.clamp(x, 0, 1);
    if (curve === 'smooth') return x * x * (3 - 2 * x);
    if (curve === 'exp') return Math.pow(x, 2.2);
    return x;
  }
  ER.curveVal = curveVal;
  function fadeFactor(clip, t) {
    const D = ER.effectiveDuration(clip);
    const local = t - clip.start;
    if (local < 0) return 1; // 转场预卷（下一片段提前出现的那一小段）不参与片段自身的淡入
    let a = 1;
    const fin = U.num(clip.fadeIn), fout = U.num(clip.fadeOut);
    const cv = clip.fadeCurve || 'linear';
    if (fin > 0.001 && local < fin) a = Math.min(a, curveVal(local / fin, cv));
    if (fout > 0.001 && local > D - fout) a = Math.min(a, 1 - curveVal(1 - (D - local) / fout, cv));
    return U.clamp(a, 0, 1);
  }
  function audioFadeFactor(clip, t) {
    const D = ER.effectiveDuration(clip);
    const local = t - clip.start;
    let a = 1;
    const fin = U.num(clip.audioFadeIn), fout = U.num(clip.audioFadeOut);
    const cv = clip.fadeCurve || 'linear';
    if (fin > 0.001 && local < fin) a = Math.min(a, curveVal(local / fin, cv));
    if (fout > 0.001 && local > D - fout) a = Math.min(a, 1 - curveVal(1 - (D - local) / fout, cv));
    return U.clamp(a, 0, 1);
  }
  ER.fadeFactor = fadeFactor;
  ER.audioFadeFactor = audioFadeFactor;

  /** 擦除转场：后一片段（上层）的剪裁路径。dir 与 ffmpeg xfade 的擦除方向一致 */
  function wipeClipPath(dir, p) {
    const inv = ((1 - U.clamp(p, 0, 1)) * 100).toFixed(2) + '%';
    if (dir === 'left') return `inset(0 0 0 ${inv})`;    // wipeleft：从右往左擦入
    if (dir === 'right') return `inset(0 ${inv} 0 0)`;   // wiperight：从左往右擦入
    if (dir === 'up') return `inset(${inv} 0 0 0)`;      // wipeup：从下往上擦入
    return `inset(0 0 ${inv} 0)`;                        // wipedown：从上往下擦入
  }
  ER.wipeClipPath = wipeClipPath;

  ER.Preview = class {
    constructor(stageEl) {
      this.stage = stageEl;
      this.layers = new Map();   // clipId -> {...}
      this.audios = new Map();   // clipId -> { el }
      this.sig = '';
      this.stageW = 640;
      this.stageH = 360;
      this.lastTime = 0;
      this.cues = [];
      this.capEl = null;
      this.stats = { fps: 0, dropped: 0, frames: 0, res: [640, 360] };
      this._statBase = null;
    }

    collectVisual() {
      const p = ER.state.project;
      const list = [];
      const videoTracks = p.tracks.filter(t => t.kind === 'video');
      // 数组顺序是顶轨在前；预览 DOM 后加的在上面 → 从底轨往顶轨加
      for (let i = videoTracks.length - 1; i >= 0; i--) {
        const tr = videoTracks[i];
        const clips = tr.clips.slice().sort((a, b) => a.start - b.start);
        for (const c of clips) if (c.type !== 'audio') list.push({ clip: c, track: tr });
      }
      return list;
    }
    collectAudio() {
      const p = ER.state.project;
      const list = [];
      for (const tr of p.tracks) {
        if (tr.kind !== 'audio') continue;
        for (const c of tr.clips) if (c.type === 'audio') list.push({ clip: c, track: tr });
      }
      return list;
    }

    refresh() {
      const visual = this.collectVisual();
      const audio = this.collectAudio();
      const p0 = ER.state.project;
      const sig = visual.map(v => {
        const m = v.clip.mediaId ? p0.media[v.clip.mediaId] : null;
        return v.clip.id + ':' + v.clip.type + ':' + (v.clip.mediaId || '') + ':' + (v.clip.reversed ? 'r' : '') + ':' + ((m && m.reversedPath) || '');
      }).join('|') + '#' +
        audio.map(v => {
          const m = v.clip.mediaId ? p0.media[v.clip.mediaId] : null;
          return v.clip.id + ':' + (v.clip.mediaId || '') + ':' + (v.clip.reversed ? 'r' : '') + ':' + ((m && m.reversedPath) || '');
        }).join('|');
      if (sig !== this.sig) this.rebuild(visual, audio);
      // 根据转录与片段实时推导字幕（裁剪/移动/变速后自动跟随）
      try { this.cues = window.EditroomCaptions ? window.EditroomCaptions.buildCues(ER.state.project) : []; } catch (_) { this.cues = []; }
      if (!this.capEl || !this.capEl.parentNode) {
        this.capEl = document.createElement('div');
        this.capEl.className = 'caption-layer';
        this.capEl.style.display = 'none';
        this.stage.appendChild(this.capEl);
      }
      this.sync(ER.state.currentTime, ER.state.playing, true);
    }

    updateCaption(t) {
      const el = this.capEl;
      if (!el) return;
      const cap = ER.state.project.captions;
      const cue = (cap && cap.enabled && !cap.hidden) ? window.EditroomCaptions.cueAt(this.cues, t) : null;
      if (!cue) { if (el.style.display !== 'none') el.style.display = 'none'; return; }
      const st = Object.assign({}, window.EditroomCaptions.DEFAULT_STYLE, (cap && cap.style) || {});
      const fontPx = U.clamp(U.num(st.size, 5.5) / 100 * this.stageH, 7, 500);
      el.style.display = 'block';
      el.style.left = '50%';
      el.style.top = (U.clamp(U.num(st.y, 0.84), 0.05, 0.97) * 100) + '%';
      el.style.transform = 'translate(-50%, -50%)';
      el.style.fontFamily = ER.fontStack(st.fontFamily);
      el.style.fontWeight = st.bold === false ? '400' : '700';
      el.style.fontSize = fontPx + 'px';
      el.style.lineHeight = '1.25';
      el.style.color = st.color || '#ffffff';
      const bgOp = U.num(st.bgOpacity, 0.55);
      if (bgOp > 0.02) {
        el.style.background = U.rgba(st.bgColor || '#000000', bgOp);
        el.style.padding = `${fontPx * 0.28}px ${fontPx * 0.52}px`;
        el.style.borderRadius = `${fontPx * 0.2}px`;
        el.style.textShadow = 'none';
      } else {
        el.style.background = 'transparent';
        el.style.padding = '0';
        el.style.borderRadius = '0';
        el.style.textShadow = `0 ${Math.max(1, fontPx * 0.03).toFixed(1)}px 0 #000, 0 0 ${(fontPx * 0.1).toFixed(1)}px rgba(0,0,0,.85)`;
      }
      const wrapped = window.EditroomCaptions.wrapCueLines(cue.text, 14).join('\n');
      if (el.textContent !== wrapped) el.textContent = wrapped;
    }

    /** 4K 预览性能采样：正在播放的视频帧率与丢帧数 */
    resetStats() {
      this._statBase = null;
      this.stats = { fps: 0, dropped: 0, frames: 0, res: [this.stageW, this.stageH] };
    }
    sampleStats() {
      const now = performance.now();
      let frames = 0, dropped = 0;
      for (const rec of this.layers.values()) {
        if (rec.type !== 'video' || !rec.el || rec.el.paused || !rec.el.getVideoPlaybackQuality) continue;
        try {
          const q = rec.el.getVideoPlaybackQuality();
          frames += q.totalVideoFrames || 0;
          dropped += q.droppedVideoFrames || 0;
        } catch (_) {}
      }
      if (!this._statBase) { this._statBase = { t: now, frames, dropped }; }
      const dt = (now - this._statBase.t) / 1000;
      let fps = 0;
      if (dt > 0.35) {
        fps = Math.max(0, (frames - this._statBase.frames) / dt);
        this.stats = { fps: Math.round(fps * 10) / 10, dropped: Math.max(0, dropped - this._statBase.dropped), frames: Math.max(0, frames - this._statBase.frames), res: [this.stageW, this.stageH] };
      }
      return this.stats;
    }

    rebuild(visual, audio) {
      const p = ER.state.project;
      this.sig = visual.map(v => v.clip.id + ':' + v.clip.type + ':' + (v.clip.mediaId || '')).join('|') + '#' +
        audio.map(v => v.clip.id + ':' + (v.clip.mediaId || '')).join('|');
      this.pauseAll();
      this.stage.innerHTML = '';
      this.layers.clear();
      this.audios.clear();
      const srcOf = (clip, media) => {
        if (clip.reversed && media && media.reversedPath) return media.reversedPath;
        return media ? media.path : '';
      };
      for (const { clip } of visual) {
        const media = clip.mediaId ? p.media[clip.mediaId] : null;
        const layer = document.createElement('div');
        layer.className = 'layer';
        layer.dataset.clipId = clip.id;
        layer.style.visibility = 'hidden';
        layer.style.opacity = '0';
        const rec = { clipId: clip.id, type: clip.type, layer, el: null, tint: null, fill: null, textEl: null };
        if (clip.type === 'video') {
          const el = document.createElement('video');
          el.preload = 'auto';
          el.playsInline = true;
          el.draggable = false;
          el.muted = true;
          if (window.__erFileUrl) el.crossOrigin = 'anonymous';
          const vSrc = srcOf(clip, media);
          if (media && vSrc) el.src = U.toFileUrl(vSrc);
          el.addEventListener('error', () => this.markBroken(layer, media));
          layer.appendChild(el);
          const tint = document.createElement('div');
          tint.className = 'tint';
          tint.style.display = 'none';
          layer.appendChild(tint);
          rec.el = el; rec.tint = tint;
        } else if (clip.type === 'image') {
          const img = document.createElement('img');
          img.draggable = false;
          img.alt = '';
          if (window.__erFileUrl) img.crossOrigin = 'anonymous';
          if (media && media.path) img.src = U.toFileUrl(media.path);
          img.addEventListener('error', () => this.markBroken(layer, media));
          layer.appendChild(img);
          const tint = document.createElement('div');
          tint.className = 'tint';
          tint.style.display = 'none';
          layer.appendChild(tint);
          rec.el = img; rec.tint = tint;
        } else if (clip.type === 'solid') {
          const fill = document.createElement('div');
          fill.className = 'solid-fill';
          layer.appendChild(fill);
          rec.fill = fill;
        } else if (clip.type === 'text') {
          const t = document.createElement('div');
          t.className = 'text-render';
          layer.appendChild(t);
          rec.textEl = t;
        }
        this.stage.appendChild(layer);
        this.layers.set(clip.id, rec);
      }
      for (const { clip } of audio) {
        const media = clip.mediaId ? p.media[clip.mediaId] : null;
        const el = document.createElement('audio');
        el.preload = 'auto';
        if (window.__erFileUrl) el.crossOrigin = 'anonymous';
        const aSrc = srcOf(clip, media);
        if (media && aSrc) el.src = U.toFileUrl(aSrc);
        this.audios.set(clip.id, { el });
      }
    }

    markBroken(layer, media) {
      if (layer.dataset.broken) return;
      layer.dataset.broken = '1';
      const d = document.createElement('div');
      d.className = 'layer-msg';
      d.textContent = media && media.path ? '素材无法加载：' + media.name : '素材缺失';
      layer.appendChild(d);
    }

    setStageSize(w, h) {
      this.stageW = w; this.stageH = h;
      // 文字字号随画面大小缩放
      for (const rec of this.layers.values()) {
        if (rec.type === 'text') {
          const f = ER.findClip(rec.clipId);
          if (f) this.updateText(rec, f.clip);
        }
      }
    }

    updateText(rec, clip) {
      const t = clip.text || {};
      const el = rec.textEl;
      const fontPx = U.clamp(U.num(t.fontSize, 8) / 100 * this.stageH, 5, 600);
      el.style.left = (U.clamp(U.num(t.posX, 0.5), 0, 1) * 100) + '%';
      el.style.top = (U.clamp(U.num(t.posY, 0.82), 0, 1) * 100) + '%';
      el.style.fontFamily = ER.fontStack(t.fontFamily);
      el.style.fontWeight = t.bold ? '700' : '400';
      el.style.fontSize = fontPx + 'px';
      el.style.color = t.color || '#ffffff';
      const bgOp = t.bgOpacity === undefined ? 0.55 : U.num(t.bgOpacity, 0.55);
      el.style.background = U.rgba(t.bgColor || '#000000', bgOp);
      el.style.padding = `${fontPx * 0.32}px ${fontPx * 0.55}px`;
      el.style.borderRadius = `${fontPx * 0.22}px`;
      el.style.textShadow = bgOp > 0.02 ? 'none' : '0 2px 10px rgba(0,0,0,0.55)';
      el.textContent = t.content || '';
    }

    applyGrade(rec, clip) {
      if (!rec.el || !rec.tint) return;
      const g = clip.grade || {};
      const ex = U.num(g.exposure) / 100, co = U.num(g.contrast) / 100, sa = U.num(g.saturation) / 100, te = U.num(g.temp);
      const b = U.clamp(1 + ex * 0.6, 0.2, 2.4);
      const c = U.clamp(1 + co, 0, 2.2);
      const s = U.clamp(1 + sa, 0, 2.2);
      rec.el.style.filter = (Math.abs(ex) > 0.001 || Math.abs(co) > 0.001 || Math.abs(sa) > 0.001)
        ? `brightness(${b.toFixed(3)}) contrast(${c.toFixed(3)}) saturate(${s.toFixed(3)})` : 'none';
      const op = Math.abs(te) / 100 * 0.55;
      if (op > 0.004) {
        rec.tint.style.display = 'block';
        rec.tint.style.opacity = String(op);
        rec.tint.style.background = te > 0 ? 'rgb(255,150,70)' : 'rgb(90,150,255)';
      } else {
        rec.tint.style.display = 'none';
      }
    }

    /**
     * 把预览同步到时间点 t
     * @param {number} t 时间线秒
     * @param {boolean} playing 是否播放中
     * @param {boolean} force 强制精确 seek
     */
    /** 每条视频轨相邻片段的转场计划：clipId -> { leadIn, tailOut, reveal, conceal } */
    transitionPlans() {
      const p = ER.state.project, T = ER.Transitions;
      const map = new Map();
      if (!T) return map;
      for (const tr of p.tracks) {
        if (tr.kind !== 'video') continue;
        const clips = tr.clips.slice().sort((a, b) => a.start - b.start);
        for (let i = 0; i < clips.length; i++) {
          const prev = i > 0 ? clips[i - 1] : null;
          const next = i + 1 < clips.length ? clips[i + 1] : null;
          if (!prev && !next) continue;
          const plan = T.planForClip(clips[i], prev, next, p);
          if (plan.leadIn || plan.tailOut || plan.reveal || plan.conceal) map.set(clips[i].id, plan);
        }
      }
      return map;
    }

    sync(t, playing, force) {
      const p = ER.state.project;
      this.lastTime = t;
      const speedCap = 8;
      const soloV = p.tracks.some(tr => tr.kind === 'video' && tr.solo);
      const soloA = p.tracks.some(tr => tr.kind === 'audio' && tr.solo);
      const plans = this.transitionPlans();
      for (const [id, rec] of this.layers) {
        const found = ER.findClip(id);
        if (!found) continue;
        const { clip, track } = found;
        const D = ER.effectiveDuration(clip);
        const plan = plans.get(clip.id) || null;
        const lead = plan ? plan.leadIn : 0;
        const tail = plan ? plan.tailOut : 0;
        // 转场预卷 / 尾段：片段在自己的起止之外也要显示（下一片段提前出现 / 上一片段多留一会儿）
        const active = !track.hidden && !(soloV && !track.solo) && t >= clip.start - lead - 0.0005 && t < clip.start + D + tail - 0.0005;
        if (!active) {
          if (rec.type === 'video' && rec.el) { if (!rec.el.paused) rec.el.pause(); }
          rec.layer.style.visibility = 'hidden';
          rec.layer.style.opacity = '0';
          rec.layer.style.clipPath = '';
          continue;
        }
        const local = U.clamp(t - clip.start, -lead, Math.max(0, D - 0.001) + tail);
        const fade = fadeFactor(clip, t);
        // 转场求值：叠化 / 黑场按进出边缘线性改变不透明度，擦除按剪裁路径揭开上层
        let transMul = 1;
        let clipPathVal = '';
        if (plan && plan.reveal && t >= plan.reveal.start - 0.0005 && t < plan.reveal.end) {
          const pg = U.clamp((t - plan.reveal.start) / Math.max(1e-6, plan.reveal.end - plan.reveal.start), 0, 1);
          if (plan.reveal.kind === 'wipe') clipPathVal = wipeClipPath(plan.reveal.dir, pg);
          else transMul *= pg;
        }
        if (plan && plan.conceal && t >= plan.conceal.start - 0.0005 && t < plan.conceal.end) {
          const pg = U.clamp((t - plan.conceal.start) / Math.max(1e-6, plan.conceal.end - plan.conceal.start), 0, 1);
          if (plan.conceal.kind !== 'wipe') transMul *= (1 - pg);
        }
        rec.layer.style.visibility = 'visible';
        rec.layer.style.opacity = String(U.clamp(U.num(clip.opacity, 1) * fade * transMul, 0, 1));
        rec.layer.style.clipPath = clipPathVal;

        if (rec.type === 'video') {
          const media = clip.mediaId ? p.media[clip.mediaId] : null;
          const speed = U.clamp(U.num(clip.speed, 1) || 1, 0.1, speedCap);
          let target;
          if (clip.reversed && media && media.reversedPath && U.num(media.duration) > 0) {
            const revStart = Math.max(0, U.num(media.duration) - U.num(clip.inPoint) - D * speed);
            target = revStart + local * speed;
            target = Math.min(target, Math.max(0, U.num(media.duration) - 0.04));
          } else {
            target = U.num(clip.inPoint) + local * speed;
            if (media && U.num(media.duration) > 0) target = Math.min(target, Math.max(0, U.num(media.duration) - 0.04));
            target = Math.max(0, target);
          }
          const el = rec.el;
          try { if (Math.abs(el.playbackRate - speed) > 0.01) el.playbackRate = speed; } catch (_) {}
          let vol = 0;
          if (media && media.hasAudio && !clip.muted && !track.muted && !(soloV && !track.solo)) {
            vol = U.clamp(U.num(clip.volume, 1) * audioFadeFactor(clip, t), 0, 1);
          }
          el.volume = vol;
          el.muted = vol <= 0.0005;
          if (playing) {
            if (force || Math.abs(el.currentTime - target) > 0.16) {
              try { el.currentTime = target; } catch (_) {}
            }
            if (el.paused) { const pr = el.play(); if (pr && pr.catch) pr.catch(() => {}); }
          } else {
            if (!el.paused) el.pause();
            if (force || Math.abs(el.currentTime - target) > 0.025) {
              try { el.currentTime = target; } catch (_) {}
            }
          }
          this.applyGrade(rec, clip);
        } else if (rec.type === 'image') {
          this.applyGrade(rec, clip);
        } else if (rec.type === 'text') {
          this.updateText(rec, clip);
        } else if (rec.type === 'solid') {
          rec.fill.style.background = clip.solidColor || '#ff4a1c';
        }
      }
      this.updateCaption(t);

      for (const [id, rec] of this.audios) {
        const found = ER.findClip(id);
        if (!found) continue;
        const { clip, track } = found;
        const D = ER.effectiveDuration(clip);
        const el = rec.el;
        const active = !track.muted && !(soloA && !track.solo) && !clip.muted && t >= clip.start - 0.0005 && t < clip.start + D - 0.0005;
        if (!active) {
          if (!el.paused) el.pause();
          continue;
        }
        const local = U.clamp(t - clip.start, 0, Math.max(0, D - 0.001));
        const speed = U.clamp(U.num(clip.speed, 1) || 1, 0.1, speedCap);
        const media = clip.mediaId ? p.media[clip.mediaId] : null;
        let target;
        if (clip.reversed && media && media.reversedPath && U.num(media.duration) > 0) {
          const revStart = Math.max(0, U.num(media.duration) - U.num(clip.inPoint) - D * speed);
          target = Math.min(revStart + local * speed, Math.max(0, U.num(media.duration) - 0.04));
        } else {
          target = U.num(clip.inPoint) + local * speed;
          if (media && U.num(media.duration) > 0) target = Math.min(target, Math.max(0, U.num(media.duration) - 0.04));
        }
        try { if (Math.abs(el.playbackRate - speed) > 0.01) el.playbackRate = speed; } catch (_) {}
        el.volume = U.clamp(U.num(clip.volume, 1) * audioFadeFactor(clip, t), 0, 1);
        if (playing) {
          if (force || Math.abs(el.currentTime - target) > 0.2) { try { el.currentTime = target; } catch (_) {} }
          if (el.paused) { const pr = el.play(); if (pr && pr.catch) pr.catch(() => {}); }
        } else {
          if (!el.paused) el.pause();
          if (force || Math.abs(el.currentTime - target) > 0.03) { try { el.currentTime = target; } catch (_) {} }
        }
      }
    }

    /** 当前画面上最上层的可见视频元素（供示波器取帧） */
    activeVideoElement() {
      let pick = null;
      for (const rec of this.layers.values()) {
        if (rec.type !== 'video' || !rec.el) continue;
        if (rec.layer.style.visibility !== 'visible') continue;
        if (rec.el.videoWidth > 0) pick = rec.el;
      }
      return pick;
    }

    /** 播放中每帧调用：只修正正在播放的媒体，不做全量 visibility 计算 */
    tick(t) {
      this.sync(t, true, false);
    }

    pauseAll() {
      for (const rec of this.layers.values()) {
        if (rec.el && rec.el.pause) { try { rec.el.pause(); } catch (_) {} }
      }
      for (const rec of this.audios.values()) {
        if (rec.el) { try { rec.el.pause(); } catch (_) {} }
      }
    }
  };

  // ---------------- 文字图层 → PNG（导出用，保证和预览同一套字体排版） ----------------
  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  ER.renderTextPng = function (clip, W, H) {
    const t = clip.text || {};
    const content = String(t.content === undefined ? '' : t.content);
    if (!content.trim()) return null;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const fontPx = Math.max(6, U.num(t.fontSize, 8) / 100 * H);
    const weight = t.bold ? 700 : 400;
    ctx.font = `${weight} ${fontPx}px ${ER.fontStack(t.fontFamily)}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const maxW = W * 0.86;
    const lines = [];
    const pushLine = (line) => {
      if (ctx.measureText(line).width <= maxW) { lines.push(line); return; }
      let cur = '';
      for (const ch of Array.from(line)) {
        if (cur && ctx.measureText(cur + ch).width > maxW) { lines.push(cur); cur = ch; } else cur += ch;
      }
      if (cur) lines.push(cur);
    };
    for (const raw of content.split('\n')) pushLine(raw);
    if (!lines.length) return null;
    const lineH = fontPx * 1.28;
    let textW = 0;
    for (const l of lines) textW = Math.max(textW, ctx.measureText(l).width);
    const padX = fontPx * 0.55, padY = fontPx * 0.32;
    const blockW = Math.min(W * 0.94, textW + padX * 2);
    const blockH = lines.length * lineH + padY * 2;
    const cx = U.clamp(U.num(t.posX, 0.5), 0, 1) * W;
    const cy = U.clamp(U.num(t.posY, 0.82), 0, 1) * H;
    const bx = U.clamp(cx - blockW / 2, W * 0.015, Math.max(W * 0.015, W * 0.985 - blockW));
    const by = U.clamp(cy - blockH / 2, H * 0.015, Math.max(H * 0.015, H * 0.985 - blockH));
    const bgOp = t.bgOpacity === undefined ? 0.55 : U.num(t.bgOpacity, 0.55);
    if (bgOp > 0.004) {
      ctx.fillStyle = U.rgba(t.bgColor || '#000000', bgOp);
      roundRect(ctx, bx, by, blockW, blockH, fontPx * 0.22);
      ctx.fill();
    }
    ctx.fillStyle = t.color || '#ffffff';
    ctx.shadowColor = bgOp > 0.02 ? 'transparent' : 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = bgOp > 0.02 ? 0 : fontPx * 0.12;
    ctx.shadowOffsetY = bgOp > 0.02 ? 0 : fontPx * 0.03;
    lines.forEach((line, i) => {
      ctx.fillText(line, bx + blockW / 2, by + padY + lineH * (i + 0.5));
    });
    return c.toDataURL('image/png');
  };
})();