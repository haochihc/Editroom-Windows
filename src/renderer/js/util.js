/* Editroom for Windows — 通用工具函数 */
window.ER = window.ER || {};

ER.util = {
  uid(prefix) {
    return (prefix || 'id') + '_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  },
  clamp(v, a, b) { return Math.max(a, Math.min(b, v)); },
  num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : (d === undefined ? 0 : d); },
  round(n, d) { const p = Math.pow(10, d === undefined ? 2 : d); return Math.round(n * p) / p; },
  clone(o) { return JSON.parse(JSON.stringify(o)); },
  esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  },
  pad2(n) { n = Math.max(0, Math.floor(n)); return n < 10 ? '0' + n : String(n); },
  /** HH:MM:SS:FF */
  fmtTimecode(sec, fps) {
    fps = fps || 30;
    sec = Math.max(0, Number(sec) || 0);
    const totalFrames = Math.round(sec * fps);
    const f = totalFrames % Math.round(fps);
    const totalSec = Math.floor(totalFrames / fps);
    const s = totalSec % 60, m = Math.floor(totalSec / 60) % 60, h = Math.floor(totalSec / 3600);
    return `${ER.util.pad2(h)}:${ER.util.pad2(m)}:${ER.util.pad2(s)}:${ER.util.pad2(f)}`;
  },
  /** 0:04 / 1:02:03 */
  fmtDur(sec) {
    sec = Math.max(0, Number(sec) || 0);
    const total = Math.round(sec);
    const s = total % 60, m = Math.floor(total / 60) % 60, h = Math.floor(total / 3600);
    if (h > 0) return `${h}:${ER.util.pad2(m)}:${ER.util.pad2(s)}`;
    return `${m}:${ER.util.pad2(s)}`;
  },
  fmtSec(sec) {
    sec = Math.max(0, Number(sec) || 0);
    if (sec < 10) return sec.toFixed(1) + 's';
    const total = Math.round(sec);
    return `${Math.floor(total / 60)}:${ER.util.pad2(total % 60)}`;
  },
  fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  },
  toFileUrl(p) {
    if (!p) return '';
    if (/^(file|https?|data|blob):/i.test(p)) return p;
    if (typeof window !== 'undefined' && typeof window.__erFileUrl === 'function') {
      const u = window.__erFileUrl(p);
      if (u) return u;
    }
    const norm = String(p).replace(/\\/g, '/');
    return 'file:///' + norm.split('/').map((seg, i) => i === 0 ? seg : encodeURIComponent(seg)).join('/');
  },
  hexToRgb(hex) {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || '#000000'));
    if (!m) return { r: 0, g: 0, b: 0 };
    return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16) };
  },
  rgba(hex, a) {
    const c = ER.util.hexToRgb(hex);
    return `rgba(${c.r},${c.g},${c.b},${ER.util.clamp(Number(a), 0, 1)})`;
  },
  debounce(fn, ms) {
    let t = null;
    return function (...args) { clearTimeout(t); t = setTimeout(() => fn.apply(this, args), ms); };
  },
  sanitizeName(name) {
    return String(name || '未命名').replace(/[\\/:*?"<>|]/g, '_').trim() || '未命名';
  },
  baseName(p) {
    const s = String(p || '');
    return s.split(/[\\/]/).pop() || s;
  },
  dirName(p) {
    const s = String(p || '');
    const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    return i >= 0 ? s.slice(0, i) : '';
  },
};