/* Editroom for Windows — 通用 UI 组件：右键菜单 / 输入对话框 / 确认框 */
(function () {
  const U = ER.util;

  let menuEl = null;
  let menuCleanup = null;
  let openSubEl = null;

  function closeMenu() {
    if (menuCleanup) { try { menuCleanup(); } catch (_) {} menuCleanup = null; }
    if (menuEl) { menuEl.remove(); menuEl = null; }
    openSubEl = null;
  }

  function buildMenu(items, depth) {
    const el = document.createElement('div');
    el.className = 'ctx-menu' + (depth ? ' ctx-submenu' : '');
    el.setAttribute('role', 'menu');
    for (const it of items || []) {
      if (!it) continue;
      if (it.separator) {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        el.appendChild(sep);
        continue;
      }
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ctx-item' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : '') + (it.submenu ? ' has-sub' : '');
      row.disabled = !!it.disabled;
      row.innerHTML = `<span class="ctx-ico">${it.icon && ER.icon ? ER.icon(it.icon, 14) : ''}</span>
        <span class="ctx-label">${U.esc(it.label || '')}</span>
        ${it.hint ? `<span class="ctx-hint">${U.esc(it.hint)}</span>` : ''}
        ${it.submenu ? `<span class="ctx-arrow">${ER.icon ? ER.icon('chevronRight', 12) : ''}</span>` : ''}`;
      if (it.submenu && !it.disabled) {
        row.addEventListener('mouseenter', () => {
          closeSub();
          const sub = buildMenu(it.submenu, depth + 1);
          document.body.appendChild(sub);
          const r = row.getBoundingClientRect();
          const sr = sub.getBoundingClientRect();
          let left = r.right - 2, top = r.top - 5;
          if (left + sr.width > window.innerWidth - 6) left = r.left - sr.width + 2;
          if (top + sr.height > window.innerHeight - 6) top = window.innerHeight - sr.height - 6;
          sub.style.left = Math.max(6, left) + 'px';
          sub.style.top = Math.max(6, top) + 'px';
          openSubEl = sub;
        });
      } else if (!it.submenu) {
        row.addEventListener('mouseenter', closeSub);
        row.addEventListener('click', (e) => {
          e.stopPropagation();
          if (it.disabled) return;
          closeMenu();
          try { it.onClick && it.onClick(); } catch (err) { console.error(err); ER.toast && ER.toast('操作失败：' + (err.message || err), 'error'); }
        });
      }
      el.appendChild(row);
    }
    return el;
  }

  function closeSub() {
    if (openSubEl) { openSubEl.remove(); openSubEl = null; }
  }

  function showMenu(x, y, items) {
    closeMenu();
    if (!items || !items.length) return;
    menuEl = buildMenu(items, 0);
    menuEl.style.visibility = 'hidden';
    document.body.appendChild(menuEl);
    const r = menuEl.getBoundingClientRect();
    let left = x, top = y;
    if (left + r.width > window.innerWidth - 6) left = Math.max(6, x - r.width);
    if (top + r.height > window.innerHeight - 6) top = Math.max(6, window.innerHeight - r.height - 6);
    menuEl.style.left = Math.round(left) + 'px';
    menuEl.style.top = Math.round(top) + 'px';
    menuEl.style.visibility = 'visible';
    const onDown = (e) => {
      if (menuEl && menuEl.contains(e.target)) return;
      if (openSubEl && openSubEl.contains(e.target)) return;
      closeMenu();
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeMenu(); } };
    setTimeout(() => {
      document.addEventListener('mousedown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', closeMenu);
      window.addEventListener('resize', closeMenu);
    }, 0);
    menuCleanup = () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('resize', closeMenu);
    };
  }

  /** 模态对话框：resolve 输入值（确认）或 null（取消） */
  function dialog(opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      const root = document.getElementById('modalRoot') || document.body;
      const back = document.createElement('div');
      back.className = 'modal-backdrop show er-dlg-back';
      const isConfirm = opts.type === 'confirm';
      const isAlert = opts.type === 'alert';
      const iconName = opts.danger ? 'trash' : opts.icon || 'edit';
      back.innerHTML = `<div class="modal er-dlg" role="dialog" aria-modal="true">
        <div class="er-dlg-head">
          ${!isAlert && !isConfirm ? `<span class="er-dlg-ico">${ER.icon ? ER.icon(iconName, 16) : ''}</span>` : ''}
          <span class="er-dlg-title">${U.esc(opts.title || '')}</span>
        </div>
        ${opts.message ? `<div class="er-dlg-msg">${U.esc(opts.message)}</div>` : ''}
        ${(!isConfirm && !isAlert) ? `<input class="er-dlg-input" type="text" spellcheck="false" value="${U.esc(opts.value || '')}" placeholder="${U.esc(opts.placeholder || '')}" maxlength="${opts.maxlength || 120}">` : ''}
        <div class="er-dlg-foot">
          <button type="button" class="btn small er-dlg-cancel">${U.esc(opts.cancelText || '取消')}</button>
          <button type="button" class="btn small ${opts.danger ? 'danger' : 'accent'} er-dlg-ok">${U.esc(opts.confirmText || (isConfirm ? '确定' : '保存'))}</button>
        </div>
      </div>`;
      root.appendChild(back);
      const input = back.querySelector('.er-dlg-input');
      const okBtn = back.querySelector('.er-dlg-ok');
      const cancelBtn = back.querySelector('.er-dlg-cancel');
      let done = false;
      const finish = (val) => {
        if (done) return; done = true;
        document.removeEventListener('keydown', onKey, true);
        back.remove();
        resolve(val);
      };
      const submit = () => {
        if (isConfirm) return finish(true);
        if (isAlert) return finish(true);
        const v = (input.value || '').trim();
        if (opts.required && !v) { input.focus(); input.classList.add('shake'); setTimeout(() => input.classList.remove('shake'), 320); return; }
        finish(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(isConfirm ? false : null); }
        else if (e.key === 'Enter') { e.preventDefault(); submit(); }
      };
      document.addEventListener('keydown', onKey, true);
      okBtn.addEventListener('click', submit);
      cancelBtn.addEventListener('click', () => finish(isConfirm ? false : null));
      back.addEventListener('mousedown', (e) => { if (e.target === back) finish(isConfirm ? false : null); });
      setTimeout(() => {
        if (input) { input.focus(); input.select(); }
        else okBtn.focus();
      }, 20);
    });
  }

  ER.UI = {
    showMenu,
    closeMenu,
    prompt(opts) { return dialog(Object.assign({ type: 'prompt' }, opts || {})); },
    confirm(opts) { return dialog(Object.assign({ type: 'confirm' }, opts || {})); },
    alert(opts) { return dialog(Object.assign({ type: 'alert', confirmText: '知道了' }, opts || {})); },
  };
})();