/* Editroom for Windows — 视频示波器（波形图 / RGB 分量图 / 矢量图），对照 Mac 版 VideoScopes */
(function () {
  ER.Scopes = {
    open: false,
    mode: 'wave', // wave | parade | vector
    _timer: null,
    _sample: null,

    init() {
      const panel = document.getElementById('scopesPanel');
      const btn = document.getElementById('btnScopes');
      if (!panel || !btn) return;
      btn.addEventListener('click', () => this.toggle());
      const close = document.getElementById('scopesClose');
      if (close) close.addEventListener('click', () => this.setOpen(false));
      panel.querySelectorAll('.scopes-tab').forEach(tab => {
        tab.addEventListener('click', () => {
          this.mode = tab.dataset.scope;
          panel.querySelectorAll('.scopes-tab').forEach(t => t.classList.toggle('active', t === tab));
          this.drawNow();
        });
      });
    },

    toggle() { this.setOpen(!this.open); },

    setOpen(v) {
      this.open = !!v;
      const panel = document.getElementById('scopesPanel');
      const btn = document.getElementById('btnScopes');
      if (panel) panel.classList.toggle('hidden', !this.open);
      if (btn) btn.classList.toggle('active', this.open);
      if (this.open) {
        this.drawNow();
        if (!this._timer) this._timer = setInterval(() => this.drawNow(), 120);
      } else if (this._timer) {
        clearInterval(this._timer); this._timer = null;
      }
    },

    _grab() {
      try {
        const el = ER.preview && ER.preview.activeVideoElement ? ER.preview.activeVideoElement() : null;
        if (el && el.readyState >= 2 && el.videoWidth > 0) return el;
        const img = document.querySelector('#stage .layer[style*="visible"] img');
        if (img && img.naturalWidth > 0) return img;
      } catch (_) {}
      return null;
    },

    drawNow() {
      if (!this.open) return;
      const cv = document.getElementById('scopesCanvas');
      if (!cv) return;
      const src = this._grab();
      const W = cv.width, H = cv.height;
      const ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#0b0b0b';
      ctx.fillRect(0, 0, W, H);
      if (!src) {
        ctx.fillStyle = '#5c5c59';
        ctx.font = '11px "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('播放或拖动时间线查看画面示波器', W / 2, H / 2);
        return;
      }
      try {
        if (!this._sample || this._sample.width !== 160) {
          this._sample = document.createElement('canvas');
          this._sample.width = 160; this._sample.height = 90;
        }
        const sc = this._sample.getContext('2d', { willReadFrequently: true });
        sc.drawImage(src, 0, 0, 160, 90);
        const data = sc.getImageData(0, 0, 160, 90).data;
        if (this.mode === 'wave') this._drawWave(ctx, data, W, H, 160, 90);
        else if (this.mode === 'parade') this._drawParade(ctx, data, W, H, 160, 90);
        else this._drawVector(ctx, data, W, H, 160, 90);
      } catch (e) {
        ctx.fillStyle = '#9a9a96'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('无法读取当前帧', W / 2, H / 2);
      }
    },

    _grid(ctx, W, H, parts) {
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      for (let i = 1; i < parts; i++) {
        const y = Math.round(H * i / parts) + 0.5;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
    },

    _drawWave(ctx, data, W, H, sw, sh) {
      this._grid(ctx, W, H, 4);
      const bins = new Float32Array(W * 128);
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const i = (y * sw + x) * 4;
          const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          const ox = Math.min(W - 1, Math.floor(x / sw * W));
          const oy = Math.max(0, Math.min(127, Math.round((1 - luma / 255) * 127)));
          bins[ox * 128 + oy] += 1;
        }
      }
      const img = ctx.getImageData(0, 0, W, H);
      const out = img.data;
      for (let x = 0; x < W; x++) {
        for (let y = 0; y < 128; y++) {
          const v = bins[x * 128 + y];
          if (!v) continue;
          const py = Math.floor(y / 128 * (H - 12)) + 6;
          const a = Math.min(1, 0.18 + v * 0.06);
          const p = (py * W + x) * 4;
          out[p] = Math.max(out[p], Math.round(120 + 135 * a));
          out[p + 1] = Math.max(out[p + 1], Math.round(220 * a));
          out[p + 2] = Math.max(out[p + 2], Math.round(255 * a));
          out[p + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    },

    _drawParade(ctx, data, W, H, sw, sh) {
      this._grid(ctx, W, H, 4);
      const colW = Math.floor(W / 3);
      const colors = [[255, 80, 70], [90, 230, 120], [90, 150, 255]];
      const bins = [new Float32Array(W * 128), new Float32Array(W * 128), new Float32Array(W * 128)];
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const i = (y * sw + x) * 4;
          const ox = Math.floor(x / sw * colW);
          for (let c = 0; c < 3; c++) {
            const oy = Math.max(0, Math.min(127, Math.round((1 - data[i + c] / 255) * 127)));
            bins[c][ox * 128 + oy] += 1;
          }
        }
      }
      const img = ctx.getImageData(0, 0, W, H);
      const out = img.data;
      for (let c = 0; c < 3; c++) {
        const xoff = c * colW;
        for (let x = 0; x < colW; x++) {
          for (let y = 0; y < 128; y++) {
            const v = bins[c][x * 128 + y];
            if (!v) continue;
            const py = Math.floor(y / 128 * (H - 12)) + 6;
            const a = Math.min(1, 0.22 + v * 0.08);
            const p = (py * W + xoff + x) * 4;
            out[p] = Math.max(out[p], Math.round(colors[c][0] * a));
            out[p + 1] = Math.max(out[p + 1], Math.round(colors[c][1] * a));
            out[p + 2] = Math.max(out[p + 2], Math.round(colors[c][2] * a));
            out[p + 3] = 255;
          }
        }
      }
      ctx.putImageData(img, 0, 0);
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      for (let c = 1; c < 3; c++) { ctx.beginPath(); ctx.moveTo(c * colW + 0.5, 0); ctx.lineTo(c * colW + 0.5, H); ctx.stroke(); }
    },

    _drawVector(ctx, data, W, H, sw, sh) {
      const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.44;
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
      const img = ctx.getImageData(0, 0, W, H);
      const out = img.data;
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const i = (y * sw + x) * 4;
          const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
          const yy = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const cb = (b - yy) * 0.5389;
          const cr = (r - yy) * 0.6350;
          const px = Math.round(cx + cb * 2 * R);
          const py = Math.round(cy - cr * 2 * R);
          if (px < 1 || py < 1 || px >= W - 1 || py >= H - 1) continue;
          const p = (py * W + px) * 4;
          out[p] = Math.min(255, out[p] + 60);
          out[p + 1] = Math.min(255, out[p + 1] + 230);
          out[p + 2] = Math.min(255, out[p + 2] + 150);
          out[p + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.font = '9px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('R', cx + R * 0.72, cy - R * 0.55);
      ctx.fillText('B', cx - R * 0.72, cy + R * 0.5);
    },
  };
})();