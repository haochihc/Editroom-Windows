/* Editroom for Windows — 内联 SVG 图标 */
(function () {
  const S = 'stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
  const F = 'fill="currentColor" stroke="none"';
  const ICONS = {
    logo: '<rect x="1.5" y="1.5" width="21" height="21" rx="6.5" fill="currentColor"/><path d="M9.8 7.6v8.8l7.4-4.4z" fill="#0a0a0a"/>',
    chevronDown: '<path d="M6 9l6 6 6-6"/>',
    undo: '<path d="M9 7L4 12l5 5"/><path d="M4 12h9.5a5.5 5.5 0 0 1 0 11H10"/>',
    redo: '<path d="M15 7l5 5-5 5"/><path d="M20 12h-9.5a5.5 5.5 0 0 0 0 11H14"/>',
    import: '<path d="M12 3v12"/><path d="M7 8l5-5 5 5"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
    export: '<path d="M12 15V3"/><path d="M7 10l5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v6h8V3"/><rect x="7" y="13" width="8" height="6" rx="1"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 1 1 3.9 2.2c-.9.6-1.4 1.1-1.4 2.3"/><circle cx="12" cy="17.2" r="0.8" fill="currentColor" stroke="none"/>',
    play: '<path d="M7.5 4.2v15.6l12.5-7.8z" ' + F + '/>',
    pause: '<rect x="6" y="4.5" width="4.2" height="15" rx="1" ' + F + '/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1" ' + F + '/>',
    skipStart: '<path d="M6 5v14"/><path d="M19 5.5v13L9.5 12z" ' + F + '/>',
    skipEnd: '<path d="M18 5v14"/><path d="M5 5.5v13L14.5 12z" ' + F + '/>',
    prevFrame: '<path d="M16 6.5v11L8.5 12z" ' + F + '/><path d="M6 6v12"/>',
    nextFrame: '<path d="M8 6.5v11L15.5 12z" ' + F + '/><path d="M18 6v12"/>',
    loop: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
    cursor: '<path d="M5 3l13 8-5.5 1.6L10 18z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/>',
    razor: '<circle cx="6.2" cy="6.2" r="2.6"/><circle cx="6.2" cy="17.8" r="2.6"/><path d="M8.3 7.8L20 19M8.3 16.2L20 5"/>',
    split: '<path d="M12 3v18"/><path d="M5 8l4 4-4 4"/><path d="M19 8l-4 4 4 4"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
    ripple: '<path d="M4 7h9"/><path d="M4 12h6"/><path d="M4 17h9"/><path d="M17 8l4 4-4 4"/><path d="M21 12h-7"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    detach: '<path d="M4 10v4M8 7v10M12 4v16"/><path d="M17 9l4 3-4 3"/><path d="M21 12h-6"/>',
    freeze: '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M12 8v8M8 12h8M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
    magnet: '<path d="M5 4v8a7 7 0 0 0 14 0V4h-4v8a3 3 0 0 1-6 0V4z"/><path d="M5 8h4M15 8h4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    text: '<path d="M5 6h14M12 6v13M9 19h6"/>',
    square: '<rect x="4" y="4" width="16" height="16" rx="2.5"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M3 3l18 18"/><path d="M10.5 6.1A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.7M6.3 6.8A16.6 16.6 0 0 0 2.5 12S6 18 12 18c1.3 0 2.5-.3 3.6-.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7"/>',
    volume: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>',
    volumeX: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
    video: '<rect x="3" y="5" width="13" height="14" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/>',
    chevronRight: '<path d="M9 6l6 6-6 6"/>',
    reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M11 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.8" fill="currentColor" stroke="none"/>',
    sparkle: '<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 2-1.8 0-1.3-1-1.7-1-2.9 0-1 .8-1.8 2-1.8h2.3A4.7 4.7 0 0 0 22 9.8C21.6 5.8 17.3 3 12 3z"/><circle cx="7.5" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="11.5" cy="7.5" r="1" fill="currentColor" stroke="none"/><circle cx="16" cy="9" r="1" fill="currentColor" stroke="none"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
    speed: '<path d="M5 17a8 8 0 1 1 14 0"/><path d="M12 13l3.5-4"/><circle cx="12" cy="14" r="1.4" fill="currentColor" stroke="none"/>',
    shadow: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>',
    edit: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0 0-3L17 5a2.1 2.1 0 0 0-3 0L3.5 15.5V20z"/><path d="M13 6.5l4.5 4.5"/>',
    tag: '<path d="M3.5 11.5V5a1.5 1.5 0 0 1 1.5-1.5h6.5L21 13l-7.5 7.5z"/><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/>',
    up: '<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>',
    down: '<path d="M12 5v14"/><path d="M6 13l6 6 6-6"/>',
    locate: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/><path d="M12 2.5V6M12 18v3.5M2.5 12H6M18 12h3.5"/>',
    transition: '<rect x="3.5" y="5" width="9" height="9" rx="2"/><rect x="11.5" y="10" width="9" height="9" rx="2"/>',
  };

  ER.icon = function (name, size, sw) {
    const s = size || 16;
    const inner = ICONS[name] || ICONS.info;
    const strokeWidth = sw || 1.8;
    let body = inner;
    if (strokeWidth !== 1.8) {
      body = body.replace(/stroke-width="1\.8"/g, `stroke-width="${strokeWidth}"`);
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 24 24" ${S.replace('1.8', String(strokeWidth))} aria-hidden="true">${inner}</svg>`;
  };

  ER.hydrateIcons = function (root) {
    (root || document).querySelectorAll('[data-icon]').forEach(el => {
      if (el.dataset.iconDone) return;
      el.innerHTML = ER.icon(el.dataset.icon, Number(el.dataset.size || 16));
      el.dataset.iconDone = '1';
    });
  };
})();