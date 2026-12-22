// Small DOM helpers. User text is only ever inserted as text, never as HTML.
/** Replace what an element shows. Accepts lists and skips empty values, like h(). */
export const setKids = (el, ...kids) => el.replaceChildren(...kids.flat(9).filter(k => k != null && k !== false));
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('aria-') && typeof v === 'boolean') { el.setAttribute(k, String(v)); continue; }
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter(k => k != null && k !== false));
  return el;
}
const P = {
  back: 'M15 5l-7 7 7 7', plus: 'M12 5v14M5 12h14', folder: 'M3 6h6l2 2h10v11H3z', star: 'M12 4l2.5 5.2 5.5.7-4 3.9 1 5.7-5-2.8-5 2.8 1-5.7-4-3.9 5.5-.7z',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', note: 'M6 3h9l4 4v14H6zM9 11h7M9 15h7', clock: 'M12 3a9 9 0 100 18 9 9 0 000-18M12 7v5l3 2', tag: 'M4 4h8l8 8-8 8-8-8zM8 8h.01',
  more: 'M5 12h.01M12 12h.01M19 12h.01', search: 'M11 4a7 7 0 100 14 7 7 0 000-14M16 16l5 5', cog: 'M12 9a3 3 0 100 6 3 3 0 000-6M12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M19 5l-3 3M8 16l-3 3',
  undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 010 10h-3', redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 000 10h3', pen: 'M4 20l1-5L16 4l4 4L9 19zM13 7l4 4', pencil: 'M4 20l2-7L16 3l5 5-10 10zM6 13l5 5M14 5l5 5',
  hl: 'M8 14l8-10 5 4-8 10zM8 14l-3 6h5l3-2', eraser: 'M8 20l-5-5L14 4l7 7-9 9zM8 10l7 7M8 20h12', lasso: 'M12 4c5 0 9 2.5 9 6s-4 6-9 6-9-2.5-9-6 4-6 9-6M7 15c-2 2-1 5 2 5', text: 'M5 6V4h14v2M12 4v16M9 20h6',
  tape: 'M3 9h18v6H3zM7 9v6M17 9v6', image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01', ruler: 'M3 15L15 3l6 6L9 21zM7 11l2 2M10 8l3 3M13 5l2 2', mic: 'M12 3a3 3 0 00-3 3v5a3 3 0 006 0V6a3 3 0 00-3-3M6 11a6 6 0 0012 0M12 17v4',
  stop: 'M7 7h10v10H7z', file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6', paste: 'M9 5H6v16h12V5h-3M9 3h6v4H9zM9 12h6M9 16h4', play: 'M8 5l11 7-11 7z', pause: 'M8 5v14M16 5v14', pages: 'M4 4h6v7H4zM14 4h6v7h-6zM4 14h6v7H4zM14 14h6v7h-6z', layers: 'M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5', share: 'M12 15V3M8 7l4-4 4 4M6 11H5v10h14V11h-1',
  cloud: 'M7 18a4 4 0 010-8 6 6 0 0111-1 4.500 4.500 0 010 9z', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', eye: 'M2 12c4-8 16-8 20 0-4 8-16 8-20 0M12 9a3 3 0 100 6 3 3 0 000-6', check: 'M5 12l5 5L20 6', close: 'M6 6l12 12M18 6L6 18', bookmark: 'M7 3h10v18l-5-4-5 4z', copy: 'M8 8h12v12H8zM16 8V4H4v12h4', menu: 'M4 6h16M4 12h16M4 18h16', hand: 'M8 12V6a1.500 1.500 0 013 0v5V4a1.500 1.500 0 013 0v7V6a1.500 1.500 0 013 0v8c0 4-2 7-6 7-3 0-5-2-7-6l-1-3c1-1 3 0 4 2',
};
export function icon(name, size = 22) {
  const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' ? 3 : 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  p.setAttribute('d', P[name]); s.append(p); return s;
}
export const btn = (name, label, onclick, props = {}) => h('button', { class: 'icon', title: label, 'aria-label': label, type: 'button', onclick, ...props }, icon(name));

export function toast(text, action) {
  const el = h('div', { class: 'toast', role: 'status' }, h('span', {}, text));
  if (action) el.append(h('button', { onclick: () => { el.remove(); action.run(); } }, action.label));
  document.querySelector('#toasts').append(el);
  setTimeout(() => el.remove(), action ? 8000 : 4500);
}
/** Show a modal. `build(close)` returns its body; resolves with the close value. */
export function dialog(title, build) {
  return new Promise(ok => {
    const d = h('dialog', { 'aria-label': title });
    const close = v => { if (!d.isConnected) return; d.close(); d.remove(); ok(v); };
    d.append(h('header', {}, h('h2', {}, title), btn('close', 'Close', () => close())), h('div', { class: 'body' }, build(close)));
    d.addEventListener('cancel', e => { e.preventDefault(); close(); });
    d.addEventListener('click', e => { if (e.target === d) close(); });
    document.body.append(d); d.showModal();
    // Must happen inside the tap itself: iPadOS shows no keyboard for a later focus.
    const first = d.querySelector('[data-focus]'); if (first) { if (document.activeElement === first) first.blur(); first.focus(); first.select?.(); }
  });
}
export const ask = (title, value = '', label = 'Save') => dialog(title, close => {
  const i = h('input', { value, 'data-focus': true, 'aria-label': title });
  return h('form', { onsubmit: e => { e.preventDefault(); if (i.value.trim()) close(i.value.trim()); } }, i, h('div', { class: 'row end' }, h('button', { class: 'primary' }, label)));
});
export const confirmBox = (title, text, label, danger) => dialog(title, close => [h('p', {}, text),
  h('div', { class: 'row end' }, h('button', { onclick: () => close(false) }, 'Cancel'), h('button', { class: danger ? 'danger' : 'primary', onclick: () => close(true) }, label))]);
export function menu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const m = h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map(([name, label, run, cls]) =>
    h('button', { role: 'menuitem', class: cls, onclick: () => { off(); run(); } }, icon(name, 18), label)));
  const away = e => { if (!m.contains(e.target)) off(); };
  const off = () => { m.remove(); document.removeEventListener('pointerdown', away, true); };
  document.body.append(m);
  const r = anchor.getBoundingClientRect(), b = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(r.right - b.width, innerWidth - b.width - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - b.height - 8)) + 'px';
  setTimeout(() => document.addEventListener('pointerdown', away, true));
}
export function pickFile(accept, multiple) {
  return new Promise(ok => {
    const i = h('input', { type: 'file', accept, multiple, style: { display: 'none' } });
    i.onchange = () => { i.remove(); ok([...i.files]); }; i.oncancel = () => { i.remove(); ok([]); };
    document.body.append(i); i.click();
  });
}
