// Drag folders to reorder them or put them inside one another.
// A mouse drags at once; a finger or pen presses for a moment first, so lists still scroll.
import { h } from './ui.js';

const PRESS = 280, SLOP = { mouse: 6, touch: 14, pen: 14 }; // fingers drift a little while pressing
let active = false, pressing = false;
/** True from the first touch, so that a redraw does not take the folder away from under the finger. */
export const dragging = () => active || pressing;

/**
 * Make `el` a drag handle for folder `id`. Drop places are elements with data-drop (a folder id, or '' for the top level)
 * and data-edges ('y' in a list, 'x' in a grid) when something can also go before or after them.
 * `can(id, target, spot)` says whether a drop is allowed; `drop(id, target, spot)` does it; `end()` always runs last.
 */
export function draggable(el, { id, label, can, drop, end }) {
  el.addEventListener('touchmove', e => { if (active && e.cancelable) e.preventDefault(); }, { passive: false }); // no scrolling while dragging
  el.addEventListener('contextmenu', e => e.preventDefault());
  el.addEventListener('dragstart', e => e.preventDefault());
  el.addEventListener('pointerdown', e => {
    if (active || e.button || !e.isPrimary) return;
    const x0 = e.clientX, y0 = e.clientY, mouse = e.pointerType === 'mouse';
    let x = x0, y = y0, ghost = null, over = null, spot = null, raf = 0;
    const timer = mouse ? 0 : setTimeout(() => start(), PRESS); pressing = true; if (!mouse) el.classList.add('pressing');
    const mark = (t, s) => {
      if (t === over && s === spot) return;
      over?.classList.remove('drop-into', 'drop-before', 'drop-after'); over = t; spot = s; over?.classList.add('drop-' + s);
    };
    const start = () => {
      if (!el.isConnected || active) return stop();
      active = true; ghost = h('div', { class: 'ghost' }, label); document.body.append(ghost); el.classList.add('lifted'); aim(); raf = requestAnimationFrame(scroll);
    };
    const aim = () => {
      ghost.style.transform = `translate(${x + 12}px, ${y - 44}px)`;
      const t = document.elementFromPoint(x, y)?.closest('[data-drop]'); if (!t) return mark(null, null);
      const r = t.getBoundingClientRect(), axis = t.dataset.edges, at = axis === 'x' ? (x - r.left) / r.width : (y - r.top) / r.height;
      const edge = axis === 'y' ? 0.35 : 0.28; // list rows are short
      const want = !axis ? 'into' : at < edge ? 'before' : at > 1 - edge && !t.dataset.open ? 'after' : 'into';
      can(id, t.dataset.drop || null, want) ? mark(t, want) : mark(null, null);
    };
    const scroll = () => { // near the top or bottom of a list, keep it moving
      const box = document.elementFromPoint(x, y)?.closest('.sidebar, .main');
      if (box) { const r = box.getBoundingClientRect(), d = y < r.top + 50 ? y - r.top - 50 : y > r.bottom - 50 ? y - r.bottom + 50 : 0; if (d) { box.scrollTop += d / 5; aim(); } }
      raf = requestAnimationFrame(scroll);
    };
    const move = m => {
      if (m.pointerId !== e.pointerId) return; x = m.clientX; y = m.clientY;
      if (ghost) return aim();
      if (Math.hypot(x - x0, y - y0) > (SLOP[e.pointerType] || 8)) mouse ? start() : stop(); // a finger that moves first is scrolling
    };
    const up = u => {
      if (u.pointerId !== e.pointerId) return; const was = ghost, t = over, s = spot; stop(); if (!was) return;
      if (u.type === 'pointerup') {
        const eat = c => { c.stopImmediatePropagation(); c.preventDefault(); }; // letting go must not also open the folder
        for (const w of [window, el]) { w.addEventListener('click', eat, { capture: true, once: true }); setTimeout(() => w.removeEventListener('click', eat, { capture: true }), 250); } // el too: the redraw takes it off the page
        if (t) drop(id, t.dataset.drop || null, s);
      }
      end();
    };
    const key = k => { if (k.key === 'Escape' && ghost) { stop(); end(); } };
    const stop = () => {
      clearTimeout(timer); cancelAnimationFrame(raf); mark(null, null); ghost?.remove(); ghost = null; el.classList.remove('lifted', 'pressing');
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); window.removeEventListener('keydown', key); active = pressing = false;
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up); window.addEventListener('keydown', key);
  });
  return el;
}
