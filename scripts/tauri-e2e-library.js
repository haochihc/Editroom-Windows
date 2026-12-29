// Tauri 媒体库交互验证：指针拖拽到时间线 / 双击添加 / 预览加载
const out = { checks: {}, details: {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const FX = 'E:\\豆包的文件夹\\work_editroom\\fixtures\\clipB.mp4';
  const added = await ER.Library.importFiles([FX]);
  out.details.added = (added || []).map(m => ({ id: m.id, name: m.name, kind: m.kind, duration: m.duration }));
  ER.Library.render();
  await sleep(500);
  const card = document.querySelector('#libGrid .lib-card');
  const sc = document.getElementById('tlScroll');
  out.checks.cardRendered = !!card && !!sc;
  out.details.variant = window.__ER_VARIANT__ || null;
  const count = () => ER.state.project.tracks.reduce((n, t) => n + t.clips.length, 0);
  const c0 = count();

  // 1) 模拟指针拖拽：卡片 → 时间线
  const cr = card.getBoundingClientRect();
  const sr = sc.getBoundingClientRect();
  const sx = cr.left + cr.width / 2, sy = cr.top + cr.height / 2;
  const tx = sr.left + Math.min(240, sr.width / 2), ty = sr.top + Math.min(120, sr.height / 2);
  const pe = (type, el, x, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 7, isPrimary: true, pointerType: 'mouse', view: window }));
  pe('pointerdown', card, sx, sy);
  pe('pointermove', window, sx + 20, sy + 10);
  pe('pointermove', window, (sx + tx) / 2, (sy + ty) / 2);
  pe('pointermove', window, tx, ty);
  await sleep(60);
  out.details.ghostDuringDrag = !!document.querySelector('.lib-drag-ghost');
  pe('pointerup', window, tx, ty);
  await sleep(400);
  const c1 = count();
  out.details.clipsAfterPointerDrag = c1;
  out.checks.pointerDragAdds = c1 === c0 + 1;
  out.details.ghostAfterDrop = !!document.querySelector('.lib-drag-ghost');

  // 2) 双击卡片加到时间线
  const card2 = document.querySelector('#libGrid .lib-card');
  card2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window, detail: 2 }));
  await sleep(400);
  const c2 = count();
  out.details.clipsAfterDblclick = c2;
  out.checks.dblclickAdds = c2 === c1 + 1;

  // 3) 预览是否加载到 http://127.0.0.1 媒体地址
  const pv = document.querySelector('video');
  out.details.preview = { hasVideo: !!pv, src: pv ? (pv.currentSrc || pv.src || '').slice(0, 80) : '', readyState: pv ? pv.readyState : -1 };
  out.checks.previewLoaded = !!pv && (pv.currentSrc || pv.src || '').startsWith('http://127.0.0.1:') && pv.readyState >= 2;
} catch (e) { out.fatal = (e && e.stack) || String(e); }
out.ok = Object.keys(out.checks).length > 0 && Object.values(out.checks).every(Boolean) && !out.fatal;
return out;