/* Editroom for Windows — 转场核心（渲染进程与主进程共用）
 * 转场挂在「后一个片段」的 transitionIn 上（对照 Mac 原版 Clip.transitionIn）：
 *   clip.transitionIn = { kind: 'dissolve' | 'dipToBlack' | 'wipe', duration: 0.5, dir: 'left'|'right'|'up'|'down' }
 * 只对同一轨上首尾相接（cut）的两个视觉片段生效，不改时间线总时长：
 *   - 叠化 / 擦除：优先用后一片段入点前的多余素材（pre-roll，转场发生在接缝前），
 *                  不够再用前一片段出点后的多余素材（post-roll，转场发生在接缝后），
 *                  两段都不够就缩短到能用的时长，完全没有多余素材时不生效。
 *   - 黑场：以接缝为中心，前一片段末尾 d/2 渐黑、后一片段开头 d/2 从黑渐显，不需要多余素材。
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  if (root) root.EditroomTransitions = mod;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function round(v, d) { const k = Math.pow(10, d === undefined ? 2 : d); return Math.round(v * k) / k; }

  /** 两个片段首尾相接的判定容差（秒）：30fps 下一帧多一点 */
  const TOUCH_TOL = 0.035;
  const MIN_DURATION = 0.1;
  const MAX_DURATION = 3;

  const KINDS = {
    dissolve: { name: '叠化', short: '叠', desc: '前一片段渐隐、后一片段渐显' },
    wipe: { name: '擦除', short: '擦', desc: '后一片段从一侧擦入' },
    dipToBlack: { name: '黑场', short: '黑', desc: '先渐黑，再从黑场渐显' },
  };
  const WIPE_DIRS = {
    left: { name: '向左', desc: '从右擦入', xfade: 'wipeleft' },
    right: { name: '向右', desc: '从左擦入', xfade: 'wiperight' },
    up: { name: '向上', desc: '从下擦入', xfade: 'wipeup' },
    down: { name: '向下', desc: '从上擦入', xfade: 'wipedown' },
  };

  function effectiveDuration(clip, media) {
    const dur = Math.max(0, num(clip.duration));
    const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
    if ((clip.type === 'video' || clip.type === 'audio') && media && num(media.duration) > 0) {
      const remain = Math.max(0, num(media.duration) - num(clip.inPoint));
      return Math.max(0, Math.min(dur, remain / speed));
    }
    return dur;
  }

  /** 片段入点前还有多少可用素材（时间线秒）—— 用于 fromHead 转场 */
  function headRoom(clip, media) {
    if (!clip) return 0;
    if (clip.type === 'image' || clip.type === 'text' || clip.type === 'solid') return MAX_DURATION;
    if (clip.type !== 'video') return 0;
    if (clip.reversed) return 0;
    const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
    return Math.max(0, num(clip.inPoint) / speed);
  }

  /** 片段出点后还有多少可用素材（时间线秒）—— 用于 post-roll 转场 */
  function tailRoom(clip, media) {
    if (!clip) return 0;
    if (clip.type === 'image' || clip.type === 'text' || clip.type === 'solid') return MAX_DURATION;
    if (clip.type !== 'video') return 0;
    if (clip.reversed) return 0;
    if (!media || !(num(media.duration) > 0)) return 0;
    const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
    const D = effectiveDuration(clip, media);
    const remainSrc = num(media.duration) - num(clip.inPoint) - D * speed;
    return Math.max(0, remainSrc / speed);
  }

  /** 规范化工程里存的转场字段；无效返回 null */
  function normalizeTransition(t) {
    if (!t || typeof t !== 'object') return null;
    const kind = String(t.kind || '');
    if (!KINDS[kind]) return null;
    const duration = round(clamp(num(t.duration, 0.5), 0.05, MAX_DURATION), 2);
    const dir = WIPE_DIRS[t.dir] ? t.dir : 'left';
    return { kind, duration, dir: kind === 'wipe' ? dir : 'left' };
  }

  /**
   * 解析 A（前一个片段）→ B（后一个片段，携带 transitionIn）之间实际生效的转场。
   * 不生效返回 null。
   * 返回：
   *   { kind, dir, duration, fromHead, extA, extB, cut, spanStart, spanEnd, half }
   *   extA：前一片段要向后延长的秒数（post-roll）；extB：后一片段要向前延长的秒数（pre-roll）；
   *   spanStart/spanEnd：转场在时间线上的起止；cut = B.start。
   */
  function resolve(a, b, mediaA, mediaB, fps) {
    if (!a || !b) return null;
    const t = normalizeTransition(b.transitionIn);
    if (!t) return null;
    const wa = a.type, wb = b.type;
    const visual = (x) => x === 'video' || x === 'image' || x === 'text' || x === 'solid';
    if (!visual(wa) || !visual(wb)) return null;
    const f = clamp(num(fps, 30) || 30, 1, 120);
    const frame = 1 / f;
    const DA = effectiveDuration(a, mediaA);
    const DB = effectiveDuration(b, mediaB);
    const cut = num(b.start);
    if (Math.abs((num(a.start) + DA) - cut) > TOUCH_TOL) return null;
    if (DA <= frame || DB <= frame) return null;
    if (t.kind === 'dipToBlack') {
      const d = Math.min(t.duration, 2 * DA, 2 * DB);
      if (d < frame * 2) return null;
      return {
        kind: t.kind, dir: '', duration: d, fromHead: false, extA: 0, extB: 0, cut,
        spanStart: cut - d / 2, spanEnd: cut + d / 2, half: d / 2,
      };
    }
    // 叠化 / 擦除
    const want = Math.min(t.duration, DA, DB);
    const head = headRoom(b, mediaB);
    const tail = tailRoom(a, mediaA);
    if (head >= want - 1e-6) {
      return { kind: t.kind, dir: t.dir, duration: want, fromHead: true, extA: 0, extB: want, cut, spanStart: cut - want, spanEnd: cut, half: 0 };
    }
    if (tail >= want - 1e-6) {
      return { kind: t.kind, dir: t.dir, duration: want, fromHead: false, extA: want, extB: 0, cut, spanStart: cut, spanEnd: cut + want, half: 0 };
    }
    const d = Math.max(head, tail);
    if (d < frame) return null;
    if (head >= tail) {
      return { kind: t.kind, dir: t.dir, duration: d, fromHead: true, extA: 0, extB: d, cut, spanStart: cut - d, spanEnd: cut, half: 0 };
    }
    return { kind: t.kind, dir: t.dir, duration: d, fromHead: false, extA: d, extB: 0, cut, spanStart: cut, spanEnd: cut + d, half: 0 };
  }

  /** 预览用的每片段过渡计划：{ leadIn, tailOut, reveal:{kind,dir,start,end}, conceal:{kind,dir,start,end} } */
  function planForClip(clip, prev, next, project) {
    const p = project || {};
    const fps = p.fps || 30;
    const mediaOf = (c) => (c && c.mediaId && p.media ? p.media[c.mediaId] : null);
    const plan = { leadIn: 0, tailOut: 0, reveal: null, conceal: null };
    if (!clip || clip.type === 'audio') return plan;
    const r = resolve(prev, clip, mediaOf(prev), mediaOf(clip), fps);
    if (r) {
      if (r.kind === 'dipToBlack') {
        plan.reveal = { kind: r.kind, dir: '', start: r.cut, end: r.cut + r.half };
      } else {
        plan.reveal = { kind: r.kind, dir: r.dir, start: r.spanStart, end: r.spanEnd };
        if (r.fromHead) plan.leadIn = r.duration;
      }
    }
    const r2 = resolve(clip, next, mediaOf(clip), mediaOf(next), fps);
    if (r2) {
      if (r2.kind === 'dipToBlack') {
        plan.conceal = { kind: r2.kind, dir: '', start: r2.cut - r2.half, end: r2.cut };
      } else if (!r2.fromHead) {
        plan.conceal = { kind: r2.kind, dir: r2.dir, start: r2.spanStart, end: r2.spanEnd };
        plan.tailOut = r2.duration;
      }
    }
    return plan;
  }

  /** 某种转场对应的 ffmpeg xfade 名称（只有叠化/擦除走 xfade） */
  function xfadeName(kind, dir) {
    if (kind === 'dissolve') return 'fade';
    if (kind === 'wipe') return (WIPE_DIRS[dir] || WIPE_DIRS.left).xfade;
    return null;
  }

  function labelOf(t) {
    const tt = normalizeTransition(t);
    if (!tt) return '无';
    const k = KINDS[tt.kind];
    if (tt.kind === 'wipe') return `${k.name}·${(WIPE_DIRS[tt.dir] || WIPE_DIRS.left).name}`;
    return k.name;
  }

  return {
    TOUCH_TOL, MIN_DURATION, MAX_DURATION, KINDS, WIPE_DIRS,
    effectiveDuration, headRoom, tailRoom, normalizeTransition, resolve, planForClip, xfadeName, labelOf,
  };
});