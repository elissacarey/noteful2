// The note editor: viewport, Pencil input, tools and panels.
import * as Store from './store.js';
import * as Ink from './ink.js';
import * as Sync from './sync.js';
import * as Audio from './audio.js';
import { uid, stamp } from './merge.js';
import { importPdf, importImage, renderPdfPage } from './pdf.js';
import { readClipboard, fromEvent } from './clipboard.js';
import { matchLines } from './search.js';
import { h, setKids, btn, icon, toast, dialog, ask, confirmBox, menu, pickFile } from './ui.js';

const GAP = 20, MAX_PX = 9e6, r2 = v => Math.round(v * 100) / 100;
export const COLORS = ['#1b1b1f', '#2458d3', '#d92d3a', '#1d8a4e', '#e07b00', '#7a3fc4', '#f4c20d', '#ff7ab6', '#ffffff'];
const DEFAULTS = {
  tool: 'pen', eraser: 'stroke', eraserSize: 12, snap: true,
  pen: { c: '#1b1b1f', w: 1.8 }, pencil: { c: '#1b1b1f', w: 1.4 }, hl: { c: '#f4c20d', w: 14 }, tape: { c: '#e8b4b8', w: 22 }, text: { c: '#1b1b1f', w: 16, bold: false },
};
// How hard Pencil must press before it leaves ink (0 to 1; ordinary writing is about 0.2 to 0.4).
const TOUCH = { light: [0.025, 'Light: shows the faintest touch'], normal: [0.08, 'Normal'], firm: [0.14, 'Firm: ignores more stray marks'] };
const SIZES = { pen: [1, 1.8, 3, 5], pencil: [1, 1.4, 2.2, 3.5], hl: [8, 14, 22], tape: [14, 22, 34], text: [12, 16, 22, 32] };
let clipboard = [], clipWords = null, placing = false; // placing: the next finger tap puts it there. What was copied in this app, and its words as they went to the iPad's clipboard
const TEXT_SIZES = [6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48], sameWords = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const BULLET = /^\t+(?:[\u2022\u25e6]|\d{1,3}\.) /, hanging = it => it.li || !/^\t/m.test(it.text) ? it : { ...it, li: Math.round(it.size * 18) / 10, tb: 1 };
const rich = it => !!it.rs?.some(r => r.s || r.f); // imported text with its own fonts and sizes
/** Change the lines from a to b, one by one so that bold and italic stay on their words. */
function editLines(it, a, b, change) {
  const { text } = it, from = text.lastIndexOf('\n', a - 1) + 1, end = text.indexOf('\n', Math.max(a, b - (b > a && text[b - 1] === '\n'))), to = end < 0 ? text.length : end, lines = text.slice(from, to).split('\n'), next = change(lines);
  let out = it, at = to;
  for (let k = lines.length - 1; k >= 0; k--) { at -= lines[k].length; if (next[k] !== lines[k]) out = Ink.restyle(out, out.text.slice(0, at) + next[k] + out.text.slice(at + lines[k].length)); at--; }
  return { it: next.some(l => l[0] === '\t') ? { ...hanging(out), tb: 1 } : out, from, to, text: next.join('\n') };
}
/** Put a bullet before each line, or take them away when every line has one. */
function bullets(lines) {
  const full = lines.length > 1 ? lines.filter(l => l.trim()) : lines, off = full.length > 0 && full.every(l => BULLET.test(l));
  return lines.map(l => off ? l.replace(BULLET, '') : !l.trim() && lines.length > 1 || BULLET.test(l) ? l : '\t\u2022 ' + l.replace(/^\s*(?:[-*\u2022\u25e6\u25aa\u25cf\u00b7]\s+)?/, ''));
}
const indent = lines => lines.map(l => !l.trim() && lines.length > 1 || /^\t{6}/.test(l) ? l : '\t' + l);
const outdent = lines => lines.map(l => BULLET.test(l) && !/^\t\t/.test(l) ? l : l.replace(/^\t/, ''));
/** The style buttons, the same on a whole text box and on words being edited. */
const styleButtons = (style, lines) => [
  h('button', { class: 'sq', 'aria-label': 'Bold', onclick: () => style('b') }, h('b', {}, 'B')), h('button', { class: 'sq', 'aria-label': 'Italic', onclick: () => style('i') }, h('i', {}, 'I')),
  h('button', { class: 'sq', 'aria-label': 'Bullets', onclick: () => lines(bullets) }, '\u2022\u2009\u2261'),
  h('button', { class: 'sq', 'aria-label': 'Indent less', onclick: () => lines(outdent) }, '\u21e4'), h('button', { class: 'sq', 'aria-label': 'Indent more', onclick: () => lines(indent) }, '\u21e5')];
function copyItems(items) {
  clipboard = structuredClone(items); clipWords = null; const words = items.filter(x => x.t === 't').map(x => x.text).join('\n\n');
  if (words) navigator.clipboard?.writeText(words).then(() => { clipWords = words; }).catch(() => {}); // so it can be pasted in other apps too
}

export async function openEditor(root, note, { pageId, spot, onClose, exportNote, syncBadge }) {
  const prefs = { ...structuredClone(DEFAULTS), ...(await Store.kv('tools', {})) };
  const savePrefs = () => Store.setKv('tools', prefs);
  let pages = await Store.notePages(note);
  if (!pages.length) { await Store.addPages(note, [Store.newPage()], note.pages.length); pages = await Store.notePages(note); }
  Sync.setOpenNote(note.id);

  const view = { x: 0, y: 0, z: 1 }, mounted = new Map(), revealed = new Set();
  let tops = [], docH = 0, docW = 0, layer = (note.layers.findLast(l => !l.hidden) || note.layers.at(-1)).id, undo = [], redo = [], sel = null, play = null, closed = false;
  let touched = false;

  // ---------- layout ----------
  const stage = h('div', { class: 'stage' }), live = h('canvas', { class: 'live' });
  const lg = live.getContext('2d');
  const port = h('div', { class: 'port', tabIndex: 0, 'aria-label': 'Note pages' }, stage, live);
  const bar = h('div', { class: 'tools', role: 'toolbar', 'aria-label': 'Drawing tools' });
  const side = h('aside', { class: 'panel', hidden: true }), player = h('div', { class: 'player', hidden: true });
  const title = h('button', { class: 'title', title: 'Rename', onclick: async () => { const t = await ask('Rename note', note.title); if (t) { await Store.setNote(note, { title: t }); title.textContent = t; } } }, note.title);
  const uBtn = btn('undo', 'Undo', () => step(undo, redo)), rBtn = btn('redo', 'Redo', () => step(redo, undo));
  const recBtn = btn('mic', 'Record audio', toggleRecord), pageNo = h('span', { class: 'pageno' });
  const head = h('header', { class: 'top' }, btn('back', 'Back to library', close), uBtn, rBtn, title, pageNo, syncBadge(),
    recBtn, btn('search', 'Search in note', searchNote), btn('pages', 'Pages', () => panel('pages')), btn('trash', 'Delete this page', () => askDelete(place.cur)), btn('layers', 'Layers', () => panel('layers')),
    btn('share', 'Export PDF', () => exportNote(note)), btn('more', 'More', e => moreMenu(e.currentTarget)));
  const el = h('div', { class: 'editor' }, head, bar, h('div', { class: 'work' }, port, side), player);
  setKids(root, el);

  const dpr = () => Math.min(devicePixelRatio || 1, 3);
  let vw = 0, vh = 0;
  function measure() {
    let y = GAP; tops = [];
    for (const p of pages) { tops.push(y); y += p.h + GAP; }
    docH = y + 70; docW = Math.max(...pages.map(p => p.w));
  }
  const left = p => -p.w / 2;
  /** On lined paper, the top of a text box that puts its first line just above a ruled line. */
  const ruled = p => !p.bg && (p.tpl === 'lined' || p.tpl === 'full');
  const onLines = (p, it) => { const n = (it.lh || 0) * it.size / 24; return ruled(p) && n > 0.9 && Math.abs(n - Math.round(n)) < 0.02; };
  const onRule = (p, it) => { if (!onLines(p, it)) return it.y; const top = p.tpl === 'lined' ? 72 : 24, base = it.size * 0.92 + 3, k = Math.max(0, Math.round((it.y + base - top) / 24)); return r2(top + k * 24 - base); };
  const fitZoom = () => Math.min(2.5, (vw - 24) / docW);
  function clamp() {
    view.z = Math.max(Math.min(0.3, fitZoom()), Math.min(8, view.z));
    const halfW = docW / 2 + GAP, w = vw / view.z, hh = vh / view.z;
    view.x = w >= docW ? -w / 2 : Math.max(-halfW, Math.min(halfW - w, view.x));
    const under = editing ? (vh - keysTop() + 80) / view.z : 0; // room to lift the last lines above the keyboard
    const over = editing ? 70 / view.z : 0; // and to bring the first lines out from under the bar
    view.y = docH + under <= hh ? Math.max(-over, Math.min(0, view.y)) : Math.max(-over, Math.min(docH + under - hh, view.y));
  }
  const addBtn = h('div', { class: 'addpage' }, h('button', { onclick: () => insertPage(pages.length) }, icon('plus', 18), 'Add page'), h('button', { onclick: () => newSection(pages.length) }, icon('note', 18), 'New section'));
  stage.append(addBtn);

  let settleTimer;
  function place(settle = true) {
    clamp();
    const y1 = view.y + vh / view.z, pad = vh / view.z * 0.6, seen = new Set(); let cur = 0;
    pages.forEach((p, i) => {
      if (tops[i] + p.h / 2 < view.y + vh / view.z / 2 + p.h / 2) cur = i;
      if (tops[i] + p.h < view.y - pad || tops[i] > y1 + pad) return;
      seen.add(p.id);
      let v = mounted.get(p.id);
      if (!v) {
        v = { p, el: h('div', { class: 'page' }), bg: h('canvas'), ink: h('canvas'), region: null, scale: 0, job: 0 };
        v.el.append(v.bg, v.ink); stage.append(v.el); mounted.set(p.id, v);
      }
      v.p = p; v.i = i;
      Object.assign(v.el.style, { width: p.w * view.z + 'px', height: p.h * view.z + 'px', transform: `translate(${(left(p) - view.x) * view.z}px,${(tops[i] - view.y) * view.z}px)`, background: Ink.PAPER[p.bg ? 'white' : p.paper] });
      if (!v.region) paint(v); else position(v);
    });
    for (const [id, v] of mounted) if (!seen.has(id)) { v.el.remove(); v.bg.width = v.ink.width = 0; v.job++; mounted.delete(id); }
    addBtn.style.transform = `translate(${-view.x * view.z}px,${(docH - 70 - view.y) * view.z}px) translateX(-50%)`;
    pageNo.textContent = `${cur + 1} / ${pages.length}`; place.cur = cur;
    drawOverlay(); moveText();
    if (settle) { clearTimeout(settleTimer); settleTimer = setTimeout(refine, 110); }
  }
  function position(v) {
    for (const c of [v.bg, v.ink]) {
      const r = c.region || v.region;
      Object.assign(c.style, { left: r.x * view.z + 'px', top: r.y * view.z + 'px', width: r.w * view.z + 'px', height: r.h * view.z + 'px' });
    }
  }
  /** The part of a page to keep rendered: all of it, or the visible part when zoomed in. */
  function regionFor(v) {
    const p = v.p, s = view.z * dpr();
    if (p.w * p.h * s * s <= MAX_PX) return { x: 0, y: 0, w: p.w, h: p.h, full: true };
    const w = vw / view.z, hh = vh / view.z, x = view.x - left(p), y = view.y - tops[v.i];
    const x0 = Math.max(0, x - w * 0.15), y0 = Math.max(0, y - hh * 0.2), x1 = Math.min(p.w, x + w * 1.15), y1 = Math.min(p.h, y + hh * 1.2);
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  }
  function refine() {
    if (closed) return;
    for (const v of mounted.values()) {
      const s = view.z * dpr(), p = v.p, x = view.x - left(p), y = view.y - tops[v.i], r = v.region;
      const need = { x0: Math.max(0, x), y0: Math.max(0, y), x1: Math.min(p.w, x + vw / view.z), y1: Math.min(p.h, y + vh / view.z) };
      const covered = r.full || need.x0 >= r.x - 0.5 && need.y0 >= r.y - 0.5 && need.x1 <= r.x + r.w + 0.5 && need.y1 <= r.y + r.h + 0.5;
      if (Math.abs(v.want - s) > 0.01 || (!covered && need.x1 > need.x0 && need.y1 > need.y0)) paint(v);
    }
  }
  function paint(v) {
    const r = v.region = regionFor(v); v.want = view.z * dpr();
    v.scale = Math.min(v.want, Math.sqrt(MAX_PX * 1.8 / (r.w * r.h)));
    paintInk(v, true); paintBg(v); position(v);
  }
  const sized = (c, r, s) => { c.width = Math.max(1, Math.round(r.w * s)); c.height = Math.max(1, Math.round(r.h * s)); c.region = r; };
  function paintInk(v, resize) {
    const g = v.ink.getContext('2d');
    if (resize) sized(v.ink, v.region, v.scale);
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, v.ink.width, v.ink.height);
    g.setTransform(v.scale, 0, 0, v.scale, -v.region.x * v.scale, -v.region.y * v.scale);
    Ink.drawItems(g, v.p.items, note.layers, { region: v.region, revealed, play, onImage: () => !closed && mounted.get(v.p.id) === v && paintInk(v),
      skip: sel?.pid === v.p.id ? sel.ids : editing?.pid === v.p.id ? new Set([editing.id]) : null });
  }
  async function paintBg(v) {
    const job = ++v.job, c = h('canvas'); sized(c, v.region, v.scale);
    const s = v.scale, r = v.region, g = c.getContext('2d');
    const swap = () => { if (job !== v.job || closed) return; v.bg.replaceWith(c); v.bg.width = 0; v.bg = c; position(v); };
    if (v.p.bg) {
      try { await renderPdfPage(c, v.p.bg, r, s); swap(); }
      catch (e) { if (job !== v.job || closed) return; g.setTransform(s, 0, 0, s, 0, 0); g.fillStyle = '#a33'; g.font = '14px sans-serif'; g.fillText(e.message, 30, 40); swap(); }
    } else { g.setTransform(s, 0, 0, s, -r.x * s, -r.y * s); Ink.drawPaper(g, v.p); swap(); }
  }
  const repaint = pid => { const v = mounted.get(pid); if (v) paintInk(v); };
  const repaintAll = () => mounted.forEach(v => paintInk(v));

  const resize = () => {
    const first = !vw, r = port.getBoundingClientRect(); if (!r.width) return;
    const fit = first || Math.abs(view.z - fitZoom()) < 0.02; vw = r.width; vh = r.height;
    live.width = vw * dpr(); live.height = vh * dpr(); live.style.width = vw + 'px'; live.style.height = vh + 'px';
    if (fit) { view.z = fitZoom(); view.x = -vw / view.z / 2; }
    place();
  };
  const ro = new ResizeObserver(resize);

  // ---------- coordinates ----------
  const local = e => { const r = port.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function pageAt(sx, sy, strict) {
    const wy = sy / view.z + view.y, wx = sx / view.z + view.x; let best = null, bd = Infinity;
    pages.forEach((p, i) => { const d = Math.max(tops[i] - wy, wy - tops[i] - p.h, 0); if (d < bd) { bd = d; best = i; } });
    const p = pages[best]; if (strict && (bd > 0 || Math.abs(wx) > p.w / 2)) return null;
    return best;
  }
  const toPage = (i, sx, sy) => [sx / view.z + view.x - left(pages[i]), sy / view.z + view.y - tops[i]];
  const onPage = i => lg.setTransform(view.z * dpr(), 0, 0, view.z * dpr(), (left(pages[i]) - view.x) * view.z * dpr(), (tops[i] - view.y) * view.z * dpr());
  const clearLive = () => { lg.setTransform(1, 0, 0, 1, 0, 0); lg.clearRect(0, 0, live.width, live.height); };
  function jump(i, y = 0) { if (i < 0) return; view.y = tops[i] - 10 + y; place(); }
  /** Go to a line of handwriting and mark it briefly. */
  function showSpot(i, b) {
    if (i < 0) return; jump(i, Math.max(0, b.y - 120)); const p = pages[i], v = mounted.get(p.id); if (!v) return;
    const pc = (n, of) => n / of * 100 + '%', m = h('div', { class: 'spot', style: { left: pc(b.x - 6, p.w), top: pc(b.y - 5, p.h), width: pc(b.w + 12, p.w), height: pc(b.h + 10, p.h) } });
    v.el.append(m); setTimeout(() => m.remove(), 2600);
  }

  // ---------- changes and undo ----------
  async function apply(op, record = true) {
    if (!op.remove.length && !op.add.length) return;
    const p = pages.find(x => x.id === op.pid); if (!p) return;
    touched = true;
    if (record) { undo.push(op); if (undo.length > 200) undo.shift(); redo = []; }
    const saved = Store.applyItems(p, op.remove, op.add); // memory changes at once; the save follows
    repaint(p.id); updateBar();
    try { await saved; } catch { /* the save-error event already warns */ }
  }
  function step(from, to) {
    if (gesture) return;
    const op = from.pop(); if (!op) return; deselect();
    const flip = o => ({ pid: o.pid, remove: o.add, add: o.remove }), back = flip(op); if (op.also) back.also = op.also.map(flip);
    to.push(back);
    for (const o of [op, ...(op.also || [])]) if (pages.some(x => x.id === o.pid)) apply(flip(o), false); // a move between pages changes two
    if (pages.some(x => x.id === op.pid)) jumpIfHidden((op.also?.[0] || op).pid);
    updateBar();
  }
  function jumpIfHidden(pid) { const i = pages.findIndex(p => p.id === pid); if (tops[i] + pages[i].h < view.y || tops[i] > view.y + vh / view.z) jump(i); }

  // ---------- pointer input ----------
  let gesture = null, penDown = false, ruler = null, inertia = 0;
  const fingers = new Map(); let nav = null;

  const stopTouch = e => { if (!e.target.closest('textarea,button')) e.preventDefault(); };
  port.addEventListener('touchstart', stopTouch, { passive: false }); port.addEventListener('touchmove', stopTouch, { passive: false });
  port.addEventListener('contextmenu', e => { e.preventDefault(); if (e.button === 2 && !e.target.closest('textarea,button')) pasteMenu(e); });
  let press = 0, armed = null; // armed: a hold has finished, and lifting the finger pastes
  const ring = h('div', { class: 'holdring', hidden: true });
  const unpress = () => { clearTimeout(press); clearTimeout(ring.t); press = 0; armed = null; ring.hidden = true; ring.classList.remove('ready'); };
  /** Press and hold without moving: offer to paste there. */
  function startPress(e, pt) {
    unpress(); port.pressAt = pt; // a resting palm never gets here: touches are ignored while the pen is down
    // A ring fills in while the finger stays still, so it is clear that holding works.
    if (!port.contains(ring)) port.append(ring);
    Object.assign(ring.style, { left: pt[0] + 'px', top: pt[1] + 'px' }); ring.t = setTimeout(() => { ring.hidden = false; ring.style.animation = 'none'; void ring.offsetWidth; ring.style.animation = ''; }, 120);
    press = setTimeout(() => {
      press = 0; if (penDown && e.pointerType === 'touch' || gesture?.sel) return unpress();
      if (gesture) cancel(); fingers.clear(); nav = null;
      if (clipboard.length && !clipWords && !placing) { unpress(); return pasteMenu(e); } // copied ink: offer both kinds
      // Paste as the finger lifts: reading the clipboard must happen in a touch, and the iPad then shows its own Paste bubble.
      armed = { id: e.pointerId, e }; ring.hidden = false; ring.classList.add('ready');
    }, 420);
  }
  port.addEventListener('pointerdown', e => {
    if (e.target.closest('textarea,button,.ruler,.selbar,.grip')) return;
    cancelAnimationFrame(inertia); document.activeElement?.blur?.();
    const pt = local(e);
    if (e.pointerType === 'touch') {
      if (penDown) return; // a resting palm
      if (e.isPrimary && fingers.size) { fingers.clear(); nav = null; if (gesture?.type === 'touch') cancel(); } // the iPad kept the end of an earlier touch to itself
      const wasEditing = !!editing; commitText(); // a tap on the page finishes the text box being edited
      fingers.set(e.pointerId, { x: pt[0], y: pt[1], sx: pt[0], sy: pt[1], t: performance.now() });
      port.setPointerCapture(e.pointerId);
      unpress(); if (fingers.size === 1 && sel && beginSelection(e, pt)) return; // fingers never write: they move what is selected, or the paper
      if (fingers.size === 1) startPress(e, pt);
      if (gesture?.type === 'touch') cancel();
      nav = { n: fingers.size, max: Math.max(nav?.max || 0, fingers.size), t: nav?.t || performance.now(), moved: nav?.moved || false, was: nav?.was || wasEditing, vx: 0, vy: 0, last: performance.now() };
      return;
    }
    unpress();
    if (e.pointerType === 'pen') { penDown = true; if (['lasso', 'text'].includes(prefs.tool)) startPress(e, pt); fingers.clear(); nav = null; if (gesture) cancel(); }
    else if (e.button === 1) { fingers.set(e.pointerId, { x: pt[0], y: pt[1], sx: pt[0], sy: pt[1], t: 0 }); nav = { n: 1, max: 1, t: 0, moved: true, vx: 0, vy: 0, last: performance.now() }; port.setPointerCapture(e.pointerId); return; }
    else if (e.button !== 0) return;
    port.setPointerCapture(e.pointerId); begin(e, pt);
  });
  port.addEventListener('pointermove', e => {
    if (press || armed) { const a = local(e); if (Math.hypot(a[0] - port.pressAt[0], a[1] - port.pressAt[1]) > 16) unpress(); } // a held finger drifts a little
    if (gesture?.id === e.pointerId) {
      const list = e.getCoalescedEvents?.(); (list?.length ? list : [e]).forEach(move); return frame();
    }
    const f = fingers.get(e.pointerId); if (!f || !nav) return;
    const pt = local(e), pts = [...fingers.values()];
    const mid = () => [pts.reduce((s, p) => s + p.x, 0) / pts.length, pts.reduce((s, p) => s + p.y, 0) / pts.length];
    const spread = () => pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    const a = mid(), da = spread(); f.x = pt[0]; f.y = pt[1]; const b = mid(), db = spread();
    if (!nav.moved && Math.hypot(f.x - f.sx, f.y - f.sy) < (press ? 16 : 8)) { f.x = f.sx; f.y = f.sy; return; }
    nav.moved = true;
    const wx = a[0] / view.z + view.x, wy = a[1] / view.z + view.y;
    if (da > 20 && db > 20) view.z = Math.max(0.3, Math.min(8, view.z * db / da));
    view.x = wx - b[0] / view.z; view.y = wy - b[1] / view.z;
    const now = performance.now(), dt = Math.max(1, now - nav.last); nav.last = now;
    nav.vx = nav.vx * 0.6 + (b[0] - a[0]) / dt * 0.4; nav.vy = nav.vy * 0.6 + (b[1] - a[1]) / dt * 0.4;
    place();
  });
  const up = e => {
    const a = armed; unpress(); if (e.pointerType === 'pen') penDown = false;
    if (a?.id === e.pointerId) { if (e.type === 'pointerup') pasteAt(a.e); return; }
    if (gesture?.id === e.pointerId) { fingers.delete(e.pointerId); if (e.type === 'pointercancel') cancel(); else { move(e); finish(); } return; }
    if (!fingers.delete(e.pointerId) || !nav) return;
    if (fingers.size) { nav.n = fingers.size; return; }
    const n = nav; nav = null;
    if (!n.moved && performance.now() - n.t < (n.max > 1 ? 350 : 600) && e.type === 'pointerup') {
      if (n.max === 2) step(undo, redo); else if (n.max === 3) step(redo, undo); else tap(local(e), n.was);
    } else if (n.max === 1 && performance.now() - n.last < 60) glide(n.vx, n.vy);
  };
  port.addEventListener('pointerup', up); port.addEventListener('pointercancel', up);
  function glide(vx, vy) {
    let t = performance.now();
    const go = now => {
      const dt = Math.min(40, now - t); t = now; const k = Math.pow(0.997, dt); vx *= k; vy *= k;
      view.x -= vx * dt / view.z; view.y -= vy * dt / view.z; place();
      if (Math.hypot(vx, vy) > 0.02 && !closed) inertia = requestAnimationFrame(go);
    };
    inertia = requestAnimationFrame(go);
  }
  port.addEventListener('wheel', e => {
    e.preventDefault(); const [x, y] = local(e), k = e.deltaMode ? 20 : 1;
    if (e.ctrlKey || e.metaKey) zoomAt(x, y, Math.exp(-e.deltaY * k * 0.01));
    else { view.x += e.deltaX * k / view.z; view.y += e.deltaY * k / view.z; place(); }
  }, { passive: false });
  function zoomAt(x, y, f) { const wx = x / view.z + view.x, wy = y / view.z + view.y; view.z = Math.max(0.3, Math.min(8, view.z * f)); view.x = wx - x / view.z; view.y = wy - y / view.z; place(); }

  function tap(pt, was) { // a finger tap that is not drawing
    const i = pageAt(...pt, true); if (placing && i != null) return placeAt(i, ...toPage(i, ...pt)); if (i == null) return deselect();
    const [x, y] = toPage(i, ...pt), near = visible(pages[i]).filter(s => s.t === 's' && Ink.touches(s, x, y, 5 / view.z));
    const tape = near.findLast(s => s.tool === 'tape');
    if (tape) { revealed.has(tape.id) ? revealed.delete(tape.id) : revealed.add(tape.id); return repaint(pages[i].id); }
    if (play && near.length) return seekTo(near.at(-1).z);
    // A finger picks up text or a picture. Drag it anywhere to move it; tap text again to edit it.
    const over = m => visible(pages[i]).findLast(t => { if (t.t !== 't' && t.t !== 'i') return false; const b = Ink.bounds(t); return x > b.x - m && x < b.x + b.w + m && y > b.y - m && y < b.y + b.h + m; });
    const hit = over(0) || over(12 / view.z); if (hit && !sel?.ids.has(hit.id)) { deselect(); return select(i, [hit]); }
    if (prefs.tool === 'text' && !sel) return was || textAt(i, x, y); // the tap that closes one text box does not open another
    deselect();
  }
  const visible = p => { const hid = new Set(note.layers.filter(l => l.hidden).map(l => l.id)); return p.items.filter(i => !hid.has(i.l)); };
  const factor = (e, tool) => {
    if (e.pointerType !== 'pen' || tool === 'pen') return 1; // the pen lays down an even line, like a gel pen; pencil and highlighter follow pressure
    const pr = 0.35 + 1.3 * Math.pow(e.pressure || 0.01, 0.9);
    if (tool !== 'pencil') return pr;
    const alt = e.altitudeAngle ?? Math.PI / 2 - Math.hypot(e.tiltX || 0, e.tiltY || 0) * Math.PI / 180;
    return pr * (1 + 5 * Math.max(0, 0.95 - alt)); // shading with the side of the tip
  };

  let hasForce = false; // some pens never report pressure, and must still write
  /** Whether the pen presses hard enough to leave ink. Once writing, it may ease to half as hard before the ink stops. */
  function presses(e, g, on) {
    if (e.pointerType !== 'pen') return true;
    if (e.pressure > 0) hasForce = true; if (!hasForce) return true;
    const min = (TOUCH[prefs.touch] || TOUCH.normal)[0] * (g.tool === 'pen' ? 1 : 0.5); // shading and highlighting are lighter work
    return e.pressure >= (on ? min / 2 : min);
  }
  /** The inked pieces of a stroke, without the stretches where the pen barely brushed the page. */
  function pieces(g) {
    const out = []; g.on.forEach((on, i) => { if (!on) return; if (!g.on[i - 1]) out.push([]); out.at(-1).push(...g.s.p.slice(i * 3, i * 3 + 3)); }); return out;
  }

  function begin(e, pt) {
    const was = editing; commitText();
    if (placing && e.pointerType === 'mouse') { const i = pageAt(...pt, true); if (i != null) return placeAt(i, ...toPage(i, ...pt)); }
    const tool = e.buttons & 32 ? 'eraser' : prefs.tool;
    if (was && tool === 'text') return; // this tap only finished the last text box
    if (sel) { if (beginSelection(e, pt)) return; deselect(); if (tool !== 'lasso') { /* carry on drawing */ } }
    const i = pageAt(...pt, true); if (i == null) return;
    const p = pages[i], [x, y] = toPage(i, ...pt);
    gesture = { id: e.pointerId, type: e.pointerType, tool, i, p, start: pt, x, y };
    if (['pen', 'pencil', 'hl', 'tape'].includes(tool)) {
      const o = prefs[tool]; gesture.s = { id: uid(), t: 's', tool, c: o.c, w: o.w, l: layer, z: stamp(), p: [] };
      if (ruler && tool !== 'tape') gesture.edge = rulerEdge(pt);
      gesture.on = []; gesture.drawn = 0; move(e); frame();
    } else if (tool === 'eraser') { gesture.gone = new Map(); gesture.made = new Map(); erase(pt); }
    else if (tool === 'lasso') gesture.poly = [[x, y]];
  }
  function move(e) {
    const g = gesture; if (!g) return; let pt = local(e);
    if (g.sel) return moveSelection(pt);
    if (g.s) {
      if (g.snapped) return;
      if (g.edge) pt = g.edge(pt);
      const [x, y] = toPage(g.i, ...pt), s = g.s.p, n = s.length;
      if (g.tool === 'tape') { g.s.p = [g.x, g.y, 1, r2(x), r2(y), 1]; g.s.sh = 1; return; }
      const f = factor(e, g.tool);
      const k = g.on.length; let was = k > 0 && g.on[k - 1];
      let on = presses(e, g, was);
      // The first reading of a pen's pressure is often a guess, so the next one decides.
      if (!k && on && e.pointerType === 'pen' && hasForce) { g.guess = true; on = false; } else if (k && e.type !== 'pointerup') {
        if (g.guess && on) { g.on[0] = was = true; g.drawn = 0; } // it was right: keep the very start of the stroke
        g.guess = false;
      }
      if (n && Math.hypot(x - s[n - 3], y - s[n - 2]) < 0.7 / view.z) {
        if (on && !was) { g.on[k - 1] = true; s[n - 1] = r2(g.tool === 'pen' ? f : f * 0.8); g.drawn = Math.min(g.drawn, k - 1); }
        return;
      }
      s.push(r2(x), r2(y), r2(was ? s[n - 1] * 0.6 + f * 0.4 : g.tool === 'pen' ? f : f * 0.8)); g.on.push(on);
      if (!g.edge) {
        if (!g.hold || Math.hypot(pt[0] - g.hold[0], pt[1] - g.hold[1]) > 4) { g.hold = pt; clearTimeout(g.timer); g.timer = setTimeout(() => snap(g), 550); }
        // A scribble only needs a short rest, and the tip may drift a little.
        if (!g.rest || Math.hypot(pt[0] - g.rest[0], pt[1] - g.rest[1]) > 9) { g.rest = pt; clearTimeout(g.restTimer); g.restTimer = setTimeout(() => gesture === g && wipe(g), 150); }
      }
    } else if (g.tool === 'eraser') erase(pt);
    else if (g.poly) g.poly.push(toPage(g.i, ...pt));
  }
  function scratched(g) { // what a scribble goes over, if this stroke is one
    if (g.tool === 'hl' || g.edge) return [];
    const s = Ink.scribble(pieces(g).flat()); return s ? Ink.covered(visible(g.p), s) : [];
  }
  function wipe(g) {
    if (g.snapped) return;
    const under = scratched(g); if (!under.length) return;
    // The path is kept, so after a short pause the same scribble can carry on.
    g.wiped = true; clearLive(); apply({ pid: g.p.id, remove: under, add: [] });
  }
  function snap(g) {
    if (gesture !== g || g.wiped) return;
    if (!prefs.snap || g.tool === 'pencil') return;
    const ink = pieces(g).flat(), p = ink.length > 3 && Ink.recognise(ink); if (!p) return;
    g.snapped = true; g.s = { ...g.s, p, sh: 1 }; frame();
  }
  let framed = false;
  function frame() { if (!framed) { framed = true; requestAnimationFrame(() => { framed = false; drawLive(); }); } }
  function drawLive() {
    const g = gesture; if (!g) return drawOverlay();
    if (g.sel) return drawOverlay();
    if (g.wiped) return;
    if (g.s) {
      live.style.opacity = g.tool === 'hl' ? 0.35 : 1;
      if (g.snapped || g.tool === 'tape' || g.tool === 'hl') { // few points or one width: redraw whole
        clearLive(); onPage(g.i); for (const p of g.snapped || g.tool === 'tape' ? [g.s.p] : pieces(g)) if (p.length) Ink.drawStroke(lg, { ...g.s, p, tool: g.tool === 'hl' ? 'marker' : g.tool }); return;
      }
      // Freehand ink: only draw what is new, so long strokes stay as fast as short ones.
      const p = g.s.p, n = p.length / 3; if (!g.drawn) clearLive(); onPage(g.i);
      lg.lineCap = lg.lineJoin = 'round'; lg.strokeStyle = g.s.c;
      for (let i = g.drawn; i < n; i++) {
        if (!g.on[i]) continue;
        const i1 = g.on[i - 1] ? i - 1 : i, a = i1 * 3, o = (g.on[i1 - 1] ? i1 - 1 : i1) * 3, b = i * 3;
        lg.lineWidth = Math.max(0.2, p[b + 2] * g.s.w); lg.beginPath();
        lg.moveTo((p[o] + p[a]) / 2, (p[o + 1] + p[a + 1]) / 2);
        lg.quadraticCurveTo(p[a], p[a + 1], (p[a] + p[b]) / 2, (p[a + 1] + p[b + 1]) / 2); lg.lineTo(p[b] + 0.01, p[b + 1]); lg.stroke();
      }
      g.drawn = n;
    } else if (g.poly) { clearLive(); onPage(g.i); dashed(() => { g.poly.forEach(([x, y], i) => i ? lg.lineTo(x, y) : lg.moveTo(x, y)); }); }
    else if (g.tool === 'eraser') { clearLive(); lg.setTransform(dpr(), 0, 0, dpr(), 0, 0); lg.strokeStyle = '#888'; lg.lineWidth = 1; lg.beginPath(); lg.arc(...g.at, prefs.eraserSize, 0, 7); lg.stroke(); }
  }
  function dashed(path) { lg.strokeStyle = '#2f6fed'; lg.lineWidth = 1.5 / view.z; lg.setLineDash([6 / view.z, 4 / view.z]); lg.beginPath(); path(); lg.stroke(); lg.setLineDash([]); }
  const endLive = () => { live.style.opacity = 1; drawOverlay(); };
  function cancel() {
    const g = gesture; gesture = null; if (!g) return; clearTimeout(g.timer); clearTimeout(g.restTimer);
    if (g.made) { g.p.items = [...g.p.items.filter(i => !g.made.has(i.id)), ...g.gone.values()]; repaint(g.p.id); }
    if (g.sel) { sel.f = { x: 0, y: 0, s: 1 }; } endLive();
  }
  function finish() {
    const g = gesture; gesture = null; clearTimeout(g.timer); clearTimeout(g.restTimer); const moved = Math.hypot(...['x', 'y'].map((k, i) => toPage(g.i, ...g.start)[i] - (g.poly || [[g.x, g.y]]).at(-1)[i]));
    if (g.sel) return endSelection(g);
    if (g.s) {
      if (g.tool === 'tape' && Math.hypot(g.s.p[3] - g.s.p[0], g.s.p[4] - g.s.p[1]) < 5) { endLive(); return tap(g.start); }
      if (g.wiped) { wipe(g); return endLive(); }
      if (g.guess && !g.on.includes(true)) g.on[0] = true; // a dot too quick for a second reading
      const ink = g.snapped || g.tool === 'tape' ? [g.s.p] : pieces(g);
      if (!g.snapped && (prefs.scratchTips || 0) < 3 && scratched(g).length) { // lifted too soon to delete
        prefs.scratchTips = (prefs.scratchTips || 0) + 1; savePrefs(); toast('To delete what you scribbled over, keep the pen down for a moment before lifting.');
      }
      const add = ink.filter(p => p.length).map((p, i) => i ? { ...g.s, id: uid(), z: stamp(), p } : { ...g.s, p });
      if (add.length) apply({ pid: g.p.id, remove: [], add });
    } else if (g.gone) {
      const gone = [...g.gone.values()], made = [...g.made.values()];
      g.p.items = [...g.p.items.filter(i => !g.made.has(i.id)), ...gone];
      apply({ pid: g.p.id, remove: gone, add: made });
    } else if (g.poly) {
      endLive();
      if (moved < 6 / view.z && g.poly.length < 12) { const it = visible(g.p).findLast(i => { const b = Ink.bounds(i); return i.t !== 's' && g.x > b.x && g.x < b.x + b.w && g.y > b.y && g.y < b.y + b.h; }); return it && select(g.i, [it]); }
      return select(g.i, visible(g.p).filter(i => Ink.inLasso(i, g.poly)));
    } else if (g.tool === 'text') textAt(g.i, g.x, g.y);
    endLive();
  }

  // ---------- eraser ----------
  function erase(pt) {
    const g = gesture, from = g.at || pt, n = Math.max(1, Math.ceil(Math.hypot(pt[0] - from[0], pt[1] - from[1]) / (prefs.eraserSize * 0.7))), r = prefs.eraserSize / view.z; let hit = false;
    const hidden = new Set(note.layers.filter(l => l.hidden).map(l => l.id));
    for (let k = 1; k <= n; k++) {
      const [x, y] = toPage(g.i, from[0] + (pt[0] - from[0]) * k / n, from[1] + (pt[1] - from[1]) * k / n), out = [];
      for (const s of g.p.items) {
        if (s.t !== 's' || hidden.has(s.l) || !Ink.touches(s, x, y, r)) { out.push(s); continue; }
        hit = true; const parts = prefs.eraser === 'pixel' && s.tool !== 'tape' ? Ink.cut(s, x, y, r, uid) || [] : [];
        if (!g.made.delete(s.id)) g.gone.set(s.id, s);
        parts.forEach(q => { g.made.set(q.id, q); out.push(q); });
      }
      g.p.items = out;
    }
    g.at = pt; if (hit) repaint(g.p.id); frame();
  }

  // ---------- selection ----------
  const selbar = h('div', { class: 'selbar', hidden: true }); let spacingOpen = false; port.append(selbar);
  function select(i, items) {
    if (!items.length) return; const p = pages[i];
    sel = { i, pid: p.id, items, ids: new Set(items.map(x => x.id)), box: Ink.unionBounds(items), f: { x: 0, y: 0, s: 1 } };
    repaint(p.id); drawOverlay();
    const words = items.some(x => x.t === 't'), act = (name, label, fn) => h('button', { onclick: fn }, words ? '' : icon(name, 18), label), one = items.length === 1 && items[0].t === 't' ? items[0] : null;
    setKids(selbar,
      one ? act('text', 'Edit', () => { const s = sel; deselect(); editText(s.i, s.items[0]); }) : '',
      words ? sizer(() => sel.items.find(x => x.t === 't').size, n => { replace(sel.items.map(x => x.t === 't' ? textSize(pages[sel.i], x, n) : x)); tooLong(sel.i, sel.items); }) : '',
      words ? styleButtons(k => { const on = !sel.items.every(x => x.t !== 't' || Ink.hasStyle(x, 0, x.text.length, k)); replace(sel.items.map(x => x.t === 't' ? Ink.setStyle(x, 0, x.text.length, k, on) : x)); },
        fn => { replace(sel.items.map(x => x.t === 't' ? editLines(x, 0, x.text.length, fn).it : x)); tooLong(sel.i, sel.items); }) : '',
      act('copy', 'Cut', () => { copyItems(sel.items); removeSelection(); updateBar(); setPlacing(true); }),
      items.some(x => x.t !== 'i') && h('button', { onclick: e => { const row = h('div', { class: 'swatches' }, COLORS.map(c => h('button', { class: 'swatch', style: { background: c }, 'aria-label': `Color ${c}`, onclick: () => replace(sel.items.map(x => x.t === 'i' ? x : { ...x, c, ...(x.fill && { fill: c }), ...(x.rs && { rs: x.rs.map(({ c: _, ...r }) => r) }) })) }))); setKids(selbar, row); } }, 'Color'),
      act('copy', 'Copy', () => { copyItems(sel.items); deselect(); updateBar(); setPlacing(true); }),
      !one && act('copy', 'Duplicate', () => { const items = sel.items; const i2 = sel.i; deselect(); paste(i2, items, 14); }),
      note.layers.length > 1 && act('layers', 'Layer', e => menu(e.currentTarget, note.layers.map(l => ['layers', l.name, () => replace(sel.items.map(x => ({ ...x, l: l.id })))]))),
      act('trash', 'Delete', removeSelection));
    const showSpacing = () => {
      spacingOpen = true; const p = pages[sel.i], change = fn => { replace(sel.items.map(x => x.t === 't' ? fn(x) : x)); tooLong(sel.i, sel.items); };
      setKids(selbar, spacingRow({ p, it: sel.items.find(x => x.t === 't') }, v => change(x => spaced(p, x, v)), () => change(paragraphs), () => { spacingOpen = false; select(sel.i, sel.items); })); placeSelbar();
    };
    if (words) { selbar.children[one ? 8 : 7].after(h('button', { onclick: showSpacing }, 'Spacing')); if (spacingOpen) showSpacing(); }
    selbar.hidden = false; placeSelbar();
  }
  /** Smaller and larger buttons with the size between them. */
  function sizer(get, set) {
    const n = h('span', { class: 'sizenow' }, String(Math.round(get() * 10) / 10));
    const step = d => { const s = get(), to = d > 0 ? TEXT_SIZES.find(v => v > s + 0.01) : TEXT_SIZES.findLast(v => v < s - 0.01); if (!to) return; n.textContent = to; set(to); };
    return [h('button', { class: 'less', 'aria-label': 'Smaller text', onclick: () => step(-1) }, 'A\u2212'), n, h('button', { class: 'more', 'aria-label': 'Larger text', onclick: () => step(1) }, 'A+')];
  }
  /** Line spacing that gives each line of text a ruled line, or two for large text. */
  const ruleFor = (p, size) => ruled(p) ? 24 * Math.ceil(size * 1.15 / 24) / size : undefined;
  function textSize(p, it, size) {
    if (rich(it)) return { ...it, size }; // text with sizes of its own keeps its spacing
    const { lh: was, li: __, ...o } = it, lh = onLines(p, it) ? ruleFor(p, size) : was, n = { ...o, size, ...(lh && { lh }) }; return hanging({ ...n, y: Math.max(0, onRule(p, n)) });
  }
  // Line spacing: a multiple of the text size, or one line of text to each ruled line. The last choice is used for the next paste.
  const SPACING = [['1.1', 'Tight'], ['1.3', 'Normal'], ['1.6', 'Wide'], ['2', 'Double'], ['lines', 'On the lines']];
  const lineHeight = (p, size, v) => v === 'lines' ? ruleFor(p, size) : v && v !== '1.3' ? +v : undefined;
  const spacingOf = (p, it) => onLines(p, it) ? 'lines' : String(it.lh || 1.3);
  function spaced(p, it, v) { const { lh: _, ...o } = it, lh = lineHeight(p, it.size, v), n = { ...o, ...(lh && { lh }) }; return { ...n, y: Math.max(0, onRule(p, n)) }; }
  /** Put an empty line between paragraphs, or take the empty lines out when they are already there. */
  function paragraphs(it) {
    const lines = it.text.split('\n'), item = l => /^\t/.test(l), wants = k => k > 0 && lines[k].trim() && lines[k - 1].trim() && !(item(lines[k]) && item(lines[k - 1])), add = lines.some((_, k) => wants(k));
    let out = it, at = it.text.length;
    for (let k = lines.length - 1; k > 0; k--) {
      at -= lines[k].length; const t = out.text;
      if (add ? wants(k) : !lines[k].trim()) out = Ink.restyle(out, add ? t.slice(0, at) + '\n' + t.slice(at) : t.slice(0, at - 1) + t.slice(at + lines[k].length));
      at--;
    }
    return out;
  }
  function spacingRow(cur, set, gap, back) {
    return [h('button', { class: 'sq', 'aria-label': 'Back', onclick: back }, '\u2039'),
      SPACING.filter(([v]) => v !== 'lines' || ruled(cur.p)).map(([v, label]) => h('button', { 'aria-pressed': String(spacingOf(cur.p, cur.it) === v), onclick: () => { prefs.spacing = v; savePrefs(); set(v); } }, label)),
      h('button', { onclick: gap }, 'Paragraph gap')];
  }
  const tooLong = (i, items) => { if (items.some(x => x.t === 't' && Ink.bounds(x).y + Ink.bounds(x).h > pages[i].h + 4)) toast('Some of this text runs past the bottom of the page. Tap Edit, select that part and tap Cut, then tap where it should go.'); };
  function removeSelection() { if (!sel) return; const s = sel; deselect(); apply({ pid: s.pid, remove: s.items, add: [] }); }
  function replace(next) { const s = sel; sel = null; apply({ pid: s.pid, remove: s.items, add: next }); select(s.i, next.map(n => pages[s.i].items.find(x => x.id === n.id))); }
  function deselect() { if (!sel) return; const pid = sel.pid; sel = null; spacingOpen = false; selbar.hidden = true; repaint(pid); drawOverlay(); }
  const selBox = () => { if (sel.wide) return Ink.bounds({ ...sel.items[0], w: sel.wide }); const { box: b, f } = sel; return { x: b.x * f.s + f.x, y: b.y * f.s + f.y, w: b.w * f.s, h: b.h * f.s }; };
  function placeSelbar() {
    if (!sel) return; const b = selBox(), p = pages[sel.i]; const x = (b.x + left(p) - view.x) * view.z, y = (b.y + tops[sel.i] - view.y) * view.z;
    selbar.style.left = Math.max(6, Math.min(vw - selbar.offsetWidth - 6, x)) + 'px'; selbar.style.top = Math.max(6, Math.min(vh - 50, y > 60 ? y - 54 : y + b.h * view.z + 14)) + 'px';
  }
  function beginSelection(e, pt) {
    const [x, y] = toPage(sel.i, ...pt), b = selBox(), m = 18 / view.z;
    // A touch on the item itself moves it; only the corner dot, or just outside it, resizes. (Small text boxes were all corner.)
    const inside = x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h, d = Math.hypot(x - b.x - b.w, y - b.y - b.h);
    const grip = !inside && d < m * 1.3;
    if (!grip && (x < b.x - m / 2 || x > b.x + b.w + m / 2 || y < b.y - m / 2 || y > b.y + b.h + m / 2)) return false;
    gesture = { id: e.pointerId, type: e.pointerType, sel: grip ? 'size' : 'move', i: sel.i, x, y, start: pt }; return true;
  }
  function moveSelection(pt) {
    const [x, y] = toPage(sel.i, ...pt), g = gesture, b = sel.box;
    if (!g.far) { if (Math.hypot(pt[0] - g.start[0], pt[1] - g.start[1]) < (g.type === 'touch' ? 8 : 3)) return; g.far = true; } // a tap is never quite still
    if (g.sel === 'move') { g.last = pt; if (!g.roll) g.roll = setTimeout(function roll() { // near an edge, the page scrolls so it can be carried further
      if (gesture !== g || closed) return; const e = g.last[1] < 70 ? -1 : g.last[1] > vh - 70 ? 1 : 0;
      if (e) { view.y += e * 9 / view.z; place(); const [x2, y2] = toPage(sel.i, ...g.last); sel.f = { x: x2 - g.x, y: y2 - g.y, s: 1 }; drawOverlay(); }
      g.roll = setTimeout(roll, 16); }, 16); }
    if (g.sel === 'move') sel.f = { x: x - g.x, y: y - g.y, s: 1 };
    else if (sel.items.length === 1 && sel.items[0].t === 't') sel.wide = r2(Math.max(40, Math.min(pages[sel.i].w - sel.items[0].x, x - sel.items[0].x))); // the corner sets a text box's width; its size stays
    else { const s = Math.max(0.1, Math.hypot(x - b.x, y - b.y) / Math.hypot(b.w, b.h)); sel.f = { s, x: b.x * (1 - s), y: b.y * (1 - s) }; }
    placeSelbar();
  }
  /** The page at a height in the note, or the closest one. */
  const nearest = y => { let best = 0, d = Infinity; pages.forEach((p, k) => { const e = Math.max(tops[k] - y, y - tops[k] - p.h, 0); if (e < d) { d = e; best = k; } }); return best; };
  /** Shift things together so that none of them ends up out of sight past the edge of the page. */
  function inside(p, items) {
    const b = Ink.unionBounds(items), side = Math.min(b.w, Math.max(...items.map(x => { const q = Ink.bounds(x); return q.x + (x.t === 't' ? Math.min(q.w, snug(x).w) : q.w) - b.x; }))); // only the empty part of a text box may hang over the side
    const x = Math.max(Math.min(0, side - b.w), Math.min(Math.max(0, p.w - side), b.x)), y = Math.max(0, Math.min(p.h - b.h, b.y));
    return x === b.x && y === b.y ? items : items.map(i => Ink.transform(i, { x: x - b.x, y: y - b.y, s: 1 }));
  }
  /** Bring back text and pictures that were dragged off their page before moving between pages worked: they are still saved, but out of sight. */
  function rescue() {
    const on = new Set();
    pages.forEach((p, i) => {
      for (const it of p.items.filter(x => x.t === 't' || x.t === 'i')) {
        const b = Ink.bounds(it), w = Math.min(b.x + b.w, p.w) - Math.max(b.x, 0), hh = Math.min(b.y + b.h, p.h) - Math.max(b.y, 0);
        if (!(b.w > 0 && b.h > 0) || w > 0 && hh > 0 && w * hh > b.w * b.h * 0.1) continue;
        const j = nearest(tops[i] + b.y + b.h / 2), to = pages[j], [back] = inside(to, [Ink.transform(it, { x: left(p) - left(to), y: tops[i] - tops[j], s: 1 })]);
        apply({ pid: p.id, remove: [it], add: [] }, false); apply({ pid: to.id, remove: [], add: [{ ...back, z: stamp() }] }, false); on.add(j + 1);
      }
    });
    const list = [...on].sort((a, b) => a - b); if (list.length) toast(`Brought back what had slipped off the page: see page ${list.join(', ')}.`);
  }
  function endSelection(g) {
    const f = sel.f, one = sel.items.length === 1 ? sel.items[0] : null;
    if (sel.wide) { const w = sel.wide; sel.wide = 0; if (w !== one.w) return replace([{ ...one, w }]); return endLive(); }
    if (!g.far) {
      // A tap on selected text, without moving it, opens it for editing.
      if (g?.sel === 'move' && one?.t === 't' && g.type !== 'mouse') { const i = sel.i; deselect(); endLive(); return editText(i, one, [g.x, g.y]); }
      return endLive();
    }
    let moved = sel.items.map(i => Ink.transform(i, f));
    // Dropped over another page: it goes onto that page.
    const b = selBox(), from = pages[sel.i], top = tops[sel.i] + b.y, under = g.last ? nearest(g.last[1] / view.z + view.y) : sel.i;
    const shown = Math.min(top + b.h, tops[under] + pages[under].h) - Math.max(top, tops[under]), j = g.sel !== 'move' ? sel.i : shown > Math.min(b.h, pages[under].h) / 3 ? under : nearest(top + b.h / 2);
    if (j !== sel.i) {
      const to = pages[j], dx = left(from) - left(to), dy = tops[sel.i] - tops[j], s = sel;
      moved = inside(to, moved.map(i => ({ ...Ink.transform(i, { x: dx, y: dy, s: 1 }), z: stamp() })));
      moved = moved.map(i => i.t === 't' ? { ...i, y: onRule(to, i) } : i);
      sel = null; selbar.hidden = true;
      for (const it of moved) if (it.asset && !note.assets.includes(it.asset)) note.assets.push(it.asset);
      apply({ pid: s.pid, remove: s.items, add: [] }, false); apply({ pid: to.id, remove: [], add: moved }, false);
      undo.push({ pid: s.pid, remove: s.items, add: [], also: [{ pid: to.id, remove: [], add: moved }] }); redo = []; updateBar();
      return select(j, moved.map(n => to.items.find(x => x.id === n.id)));
    }
    if (g.sel === 'move') moved = inside(from, moved);
    replace(moved.map(i => i.t === 't' ? { ...i, y: onRule(from, i) } : i));
  }
  function drawOverlay() {
    clearLive(); if (!sel) return; const { f } = sel; onPage(sel.i); lg.save(); lg.translate(f.x, f.y); lg.scale(f.s, f.s); Ink.drawItems(lg, sel.wide ? [{ ...sel.items[0], w: sel.wide }] : sel.items, note.layers); lg.restore();
    const b = selBox(); dashed(() => lg.rect(b.x, b.y, b.w, b.h)); lg.fillStyle = '#2f6fed'; lg.beginPath(); lg.arc(b.x + b.w, b.y + b.h, 7 / view.z, 0, 7); lg.fill(); placeSelbar();
  }
  function paste(i, items, off = 0, at) {
    const p = pages[i]; let f = { x: off, y: off, s: 1 };
    if (!off) { const b = Ink.unionBounds(items), [cx, cy] = at ? [at[0] + b.w / 2, at[1] + b.h / 2] : toPage(i, vw / 2, vh / 2); f = { s: 1, x: Math.max(0, Math.min(p.w - b.w, cx - b.w / 2)) - b.x, y: Math.max(0, Math.min(p.h - b.h, cy - b.h / 2)) - b.y }; }
    for (const it of items) if (it.asset && !note.assets.includes(it.asset)) note.assets.push(it.asset);
    const add = items.map(x => ({ ...Ink.transform(x, f), id: uid(), z: stamp(), l: note.layers.some(l => l.id === x.l) ? x.l : layer }));
    deselect(); apply({ pid: p.id, remove: [], add }); if (items.some(x => x.t === 's')) setTool('lasso'); select(i, add.map(a => p.items.find(x => x.id === a.id)));
  }

  // ---------- text ----------
  let editing = null;
  function textAt(i, x, y) {
    const hit = visible(pages[i]).findLast(t => { const b = Ink.bounds(t); return t.t === 't' && x > b.x - 4 && x < b.x + b.w + 4 && y > b.y - 4 && y < b.y + b.h + 4; });
    if (hit) return editText(i, hit);
    const o = prefs.text, w = Math.min(320, pages[i].w - x - 8); if (w < 40) x = pages[i].w - 48;
    editText(i, { id: uid(), t: 't', x: r2(x), y: r2(Math.max(0, y - o.w * 0.65)), w: r2(Math.max(40, w)), text: '', size: o.w, c: o.c, bold: o.bold, l: layer, z: stamp(), fresh: true });
  }
  function editText(i, it, at) {
    const area = h('textarea', { value: it.text, spellcheck: true, 'aria-label': 'Text box' });
    // Two handles: one moves the box, one makes it wider or narrower so the text wraps around pictures.
    const grip = (kind, label, sym) => {
      const g = h('div', { class: 'grip ' + kind, role: 'button', 'aria-label': label }, sym);
      g.addEventListener('pointerdown', e => {
        e.preventDefault(); e.stopPropagation(); try { g.setPointerCapture(e.pointerId); } catch {}
        const ed = editing, start = local(e), x0 = ed.it.x, y0 = ed.it.y, w0 = ed.it.w, p = pages[ed.i];
        const mv = ev => { if (editing !== ed) return; const [px, py] = local(ev), dx = (px - start[0]) / view.z, dy = (py - start[1]) / view.z;
          if (kind === 'move') { ed.it.x = r2(Math.max(0, Math.min(p.w - 20, x0 + dx))); ed.it.y = r2(Math.max(0, Math.min(p.h - 10, y0 + dy))); }
          else ed.it.w = r2(Math.max(40, Math.min(p.w - ed.it.x, w0 + dx)));
          moveText(); };
        const end = () => { g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', end); g.removeEventListener('pointercancel', end); };
        g.addEventListener('pointermove', mv); g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
      });
      return g;
    };
    const grips = [grip('move', 'Move text box', '\u2725'), grip('width', 'Change text box width', '\u2194')], bar = editBar(i, it), echo = h('div', { class: 'echo', 'aria-hidden': 'true', hidden: true }); grips.push(bar, echo);
    editing = { i, pid: pages[i].id, id: it.id, it: { ...it }, orig: it, area, grips, echo };
    area.addEventListener('input', () => { moveText(); reveal(); }); area.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') commitText(); else if ((e.metaKey || e.ctrlKey) && /^[bi]$/.test(e.key)) { e.preventDefault(); bar.querySelectorAll('.sq')[+(e.key === 'i')].click(); } });
    area.addEventListener('blur', () => setTimeout(() => { if (editing?.area !== area) return; if (performance.now() - (bar.used || -1e4) < 500) return area.focus({ preventScroll: true }); commitText(); }));
    for (const t of ['copy', 'cut']) area.addEventListener(t, () => { const text = area.value.slice(area.selectionStart, area.selectionEnd); if (text) { clipboard = [part(text)]; clipWords = text; setTimeout(() => { updateBar(); setPlacing(true); }); } }); // the iPad's own menu
    area.addEventListener('paste', e => {
      const got = fromEvent(e.clipboardData); if (!got || got.text && area.value.trim()) return; // words join the words already here
      e.preventDefault(); const { pid, it: b } = editing; commitText(); insert(Promise.resolve(got), pid, b.x, b.y); // the first paste into an empty box, or a picture
    });
    // Return carries a list on, and ends it on an empty bullet. "- " at the start of a line begins one.
    area.addEventListener('beforeinput', e => {
      const a = area.selectionStart, from = area.value.lastIndexOf('\n', a - 1) + 1, line = area.value.slice(from, a), mark = BULLET.exec(line) || /^\t+/.exec(line);
      if (['insertLineBreak', 'insertParagraph'].includes(e.inputType) && mark) {
        e.preventDefault(); const n = mark[0].replace(/\d+/, d => +d + 1);
        if (line === mark[0] && !/^[^\n]/.test(area.value.slice(a))) area.setRangeText('', from, a, 'end'); else area.setRangeText('\n' + n, a, area.selectionEnd, 'end');
      } else if (e.inputType === 'insertText' && e.data === ' ' && /^[-*]$/.test(line)) { e.preventDefault(); area.setRangeText('\t\u2022 ', from, a, 'end'); } else return;
      moveText(); reveal();
    });
    // A quick drag scrolls the paper even when the text box fills the screen. Holding first leaves the caret and selection to the iPad.
    let d = null;
    area.addEventListener('touchstart', e => { d = e.touches.length === 1 && area.selectionStart === area.selectionEnd ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: performance.now(), on: null } : null; }, { passive: true });
    area.addEventListener('touchmove', e => {
      if (!d) return; const { clientX: x, clientY: y } = e.touches[0];
      if (d.on === null) { if (Math.hypot(x - d.x, y - d.y) < 8) return; d.on = performance.now() - d.t < 300; }
      if (!d.on) return; e.preventDefault(); view.x -= (x - d.x) / view.z; view.y -= (y - d.y) / view.z; d.x = x; d.y = y; place();
    }, { passive: false });
    port.append(echo, area, ...grips.slice(0, 3)); repaint(editing.pid); moveText(); area.focus({ preventScroll: true });
    const n = at ? Ink.charAt(it, ...at) : it.text.length; area.setSelectionRange(n, n); reveal();
    const under = seenTop() + 70 - parseFloat(area.style.top); // show the first line below the bar when the whole box fits
    if (under > 0 && parseFloat(area.style.top) + area.offsetHeight + under < keysTop() - 80) { view.y -= under / view.z; place(); }
  }
  /** The words selected in the open text box, as a text box of their own. */
  function part(text, a = editing.area.selectionStart) { const { fresh: _, rs, ...it } = editing.it; return { ...it, id: uid(), text, z: stamp(), ...(rs && { rs: Ink.runsIn(editing.it, a, a + text.length) }) }; }
  function editBar(i, it0) {
    const bar = h('div', { class: 'selbar editbar' });
    const some = fn => () => { const { area } = editing, a = area.selectionStart, b = area.selectionEnd; if (a === b) return toast('Select some words first: double-tap a word, then drag the handles.'); fn(area, a, b, area.value.slice(a, b)); };
    const drop = (area, a, b) => { area.setRangeText('', a, b, 'start'); moveText(); };
    const act = (name, label, fn) => h('button', { onclick: () => editing && fn() }, label);
    const main = [
      sizer(() => (editing?.it || it0).size, n => { if (!editing) return; editing.it = textSize(pages[i], editing.it, n); moveText(); }),
      styleButtons(k => {
        if (!editing) return; const { area, it } = editing, a = area.selectionStart, b = area.selectionEnd;
        if (a === b) { const now = editing.next?.[k] ?? (a > 0 && Ink.hasStyle(it, a - 1, a, k)); editing.next = { ...editing.next, [k]: !now }; } // for what is typed next
        else editing.it = Ink.setStyle(it, a, b, k, !Ink.hasStyle(it, a, b, k));
        moveText();
      }, fn => {
        if (!editing) return; const { area } = editing, a = area.selectionStart, b = area.selectionEnd, n = editLines(editing.it, a, b, fn), grew = n.text.length - (n.to - n.from);
        area.setRangeText(n.text, n.from, n.to, 'end'); editing.it = n.it; if (a === b) area.setSelectionRange(Math.max(n.from, a + grew), Math.max(n.from, a + grew)); else area.setSelectionRange(n.from, n.from + n.text.length); moveText();
      }),
      h('button', { onclick: () => showSpacing() }, 'Spacing'),
      act('copy', 'Cut', some((area, a, b, text) => { copyItems([part(text)]); drop(area, a, b); updateBar(); setPlacing(true); })),
      act('copy', 'Copy', some((area, a, b, text) => { copyItems([part(text)]); updateBar(); setPlacing(true); })),
      act('paste', 'Paste', () => { // words copied in this app go in at the caret
        const text = clipboard.filter(c => c.t === 't').map(c => c.text).join('\n'), { area } = editing; if (!text) return toast('To paste something from another app here, press and hold in the text and tap Paste.');
        area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end'); setPlacing(false); moveText(); reveal();
      }),
      act('text', 'Separate', some((area, a, b, text) => { // into its own box, picked up and ready to drag
        const p = pages[editing.i], now = { ...editing.it, text: area.value }, skip = /^[ \n]*/.exec(text)[0].length, words = text.slice(skip).trimEnd(); if (!words.trim()) return;
        let own = { ...part(words, a + skip), x: r2(Math.min(p.w - 60, now.x + 20)), y: Ink.lineAt(now, a).top }; own = snug(hanging({ ...own, w: r2(Math.min(own.w, p.w - own.x)), y: onRule(p, own) }));
        drop(area, a, b); commitText([own]); select(i, [p.items.find(x => x.id === own.id)]); toast('Drag it where you want it.');
      })),
      act('text', 'Select all', () => { editing.area.focus({ preventScroll: true }); editing.area.setSelectionRange(0, editing.area.value.length); }),
      h('button', { class: 'done', onclick: () => commitText() }, 'Done')];
    const showMain = () => { setKids(bar, main); moveText(); }, showSpacing = () => {
      if (!editing) return; const p = pages[i];
      setKids(bar, spacingRow({ p, it: editing.it }, v => { if (!editing) return; editing.it = spaced(p, editing.it, v); showSpacing(); reveal(); }, () => {
        if (!editing) return; const { area } = editing, a = area.selectionStart, n = paragraphs(editing.it), c = Math.min(a, n.text.length); area.setRangeText(n.text, 0, area.value.length, 'end'); editing.it = n; area.setSelectionRange(c, c); showSpacing(); reveal();
      }, showMain), h('button', { class: 'done', onclick: () => commitText() }, 'Done')); moveText();
    };
    setKids(bar, main);
    const [bold, italic] = bar.querySelectorAll('.sq');
    bar.mark = () => { if (!editing) return; const { area, it, next } = editing, a = area.selectionStart, b = area.selectionEnd; for (const [k, el] of [['b', bold], ['i', italic]]) el.setAttribute('aria-pressed', String(!!(next?.[k] ?? (b > 0 && it.text.length > 0 && Ink.hasStyle(it, a === b ? Math.max(0, a - 1) : a, a === b ? Math.max(1, a) : b, k))))); };
    bar.addEventListener('pointerdown', e => { bar.used = performance.now(); e.preventDefault(); }); bar.addEventListener('click', () => { bar.used = performance.now(); });
    return bar;
  }
  /** A text box no wider than its words. */
  const snug = it => ({ ...it, w: r2(Math.min(it.w, Math.max(60, Math.max(...Ink.layout(it).lines.flatMap(l => l.segs.map(s => s.x + s.w - it.x))) + 12))) });
  /** Where the on-screen keyboard starts, measured down the note. */
  const keysTop = () => { const v = window.visualViewport; return v ? Math.min(vh, v.offsetTop + v.height - port.getBoundingClientRect().top) : vh; };
  /** The top of the visible part of the note: the iPad can slide the page up under the keyboard. */
  const seenTop = () => { const v = window.visualViewport; return v ? Math.max(0, v.offsetTop - port.getBoundingClientRect().top) : 0; };
  /** Scroll so the caret stays clear of the keyboard and the bar above it. */
  function reveal() {
    if (!editing) return; const { i, it, area } = editing, l = Ink.lineAt({ ...it, text: area.value }, area.selectionEnd), y = v => (v + tops[i] - view.y) * view.z, low = y(l.end) - (keysTop() - 80), high = seenTop() + 70 - y(l.top);
    if (low > 0) view.y += low / view.z; else if (high > 0) view.y -= high / view.z; else return; place();
  }
  const onKeys = () => { if (editing) { moveText(); reveal(); } };
  window.visualViewport?.addEventListener('resize', onKeys);
  const onSel = () => editing?.grips[2].mark(); document.addEventListener('selectionchange', onSel);
  function moveText() {
    if (!editing) return; const { i, area, echo } = editing, p = pages[i], z = view.z; if (!p) return;
    if (area.value !== editing.it.text) { // keep bold and italic on their words as the text changes
      const added = area.value.length - editing.it.text.length, end = area.selectionStart; editing.it = Ink.restyle(editing.it, area.value);
      if (editing.next && added > 0) for (const k in editing.next) editing.it = Ink.setStyle(editing.it, end - added, end, k, editing.next[k]);
      editing.next = null;
    }
    const it = editing.it;
    Object.assign(area.style, { left: (it.x + left(p) - view.x) * z + 'px', top: (it.y + tops[i] - view.y) * z + 'px', width: it.w * z + 'px', font: `${it.bold ? 'bold ' : ''}${it.size * z}px/${it.lh || 1.3} ${Ink.FONT}`, textAlign: ['left', 'center', 'right'][it.al || 0], color: it.c, caretColor: it.c, tabSize: (it.li || it.size * 1.8) * z + 'px', height: 'auto' });
    area.style.height = area.scrollHeight + 'px';
    // A plain text field cannot show bold or italic words, so a copy behind it does, letter for letter in the same place.
    echo.hidden = !it.rs; if (it.rs) {
      echo.style.cssText = area.style.cssText; area.style.color = 'transparent';
      if (editing.shown !== it) { editing.shown = it; let at = 0; setKids(echo, Ink.runsIn(it, 0, it.text.length).map(r => h('span', { style: { color: r.c || it.c, fontStyle: r.i ? 'italic' : 'normal', textDecoration: r.u ? 'underline' : 'none', webkitTextStroke: r.b && !it.bold ? '0.06em' : '0' } }, it.text.slice(at, at += r.n)))); }
    }
    editing.grips[2].mark();
    const [mg, wg, bar] = editing.grips, L = parseFloat(area.style.left), T = parseFloat(area.style.top), H = area.offsetHeight;
    Object.assign(mg.style, { left: L - 34 + 'px', top: T - 34 + 'px' }); Object.assign(wg.style, { left: Math.min(vw - 34, L + it.w * z + 8) + 'px', top: Math.max(8, Math.min(vh - 40, T + H / 2 - 14)) + 'px' });
    Object.assign(bar.style, { left: Math.max(6, (vw - bar.offsetWidth) / 2) + 'px', top: seenTop() + 8 + 'px' }); placeBar.style.top = seenTop() + 66 + 'px';
  }
  function commitText(more = []) {
    if (!editing) return; const { pid, it, orig, area, grips } = editing; editing = null; const text = area.value.replace(/\s+$/, ''); area.remove(); grips.forEach(g => g.remove());
    const { fresh, ...old } = orig, { fresh: _, ...now } = hanging({ ...it, text });
    setTimeout(() => closed || editing || place(), 350); // the paper settles once the keyboard has gone
   
    if (!more.length && text === orig.text && ['x', 'y', 'w', 'size', 'bold', 'lh'].every(k => now[k] === old[k]) && JSON.stringify(now.rs) === JSON.stringify(old.rs)) return repaint(pid);
    apply({ pid, remove: fresh ? [] : [old], add: [...(text ? [Ink.restyle({ ...now, text: it.text }, text)] : []), ...more] });
    if (text) tooLong(pages.findIndex(p => p.id === pid), [{ ...now, text }]);
  }

  // ---------- ruler ----------
  function toggleRuler() {
    if (ruler) { ruler.el.remove(); ruler = null; return updateBar(); }
    const knob = h('button', { class: 'knob', 'aria-label': 'Rotate ruler' }, icon('redo', 16)), label = h('span', {}, '0°');
    ruler = { x: vw / 2, y: vh / 2, a: 0, el: h('div', { class: 'ruler' }, label, knob) }; port.append(ruler.el);
    const set = () => { ruler.el.style.transform = `translate(${ruler.x}px,${ruler.y}px) translate(-50%,-50%) rotate(${ruler.a}deg)`; label.textContent = `${Math.round(ruler.a)}°`; };
    let d = null;
    ruler.el.addEventListener('pointerdown', e => { if (penDown) return; const p = local(e); d = { turn: e.target.closest('.knob'), x: p[0] - ruler.x, y: p[1] - ruler.y, a0: ruler.a - Math.atan2(p[1] - ruler.y, p[0] - ruler.x) * 180 / Math.PI }; ruler.el.setPointerCapture(e.pointerId); });
    ruler.el.addEventListener('pointermove', e => { if (!d) return; const p = local(e); if (d.turn) { let a = d.a0 + Math.atan2(p[1] - ruler.y, p[0] - ruler.x) * 180 / Math.PI; a = ((a + 180) % 360 + 360) % 360 - 180; const near = Math.round(a / 45) * 45; ruler.a = Math.abs(a - near) < 3 ? near : a; } else { ruler.x = p[0] - d.x; ruler.y = p[1] - d.y; } set(); });
    for (const t of ['pointerup', 'pointercancel']) ruler.el.addEventListener(t, () => { d = null; });
    set(); updateBar();
  }
  /** If a stroke starts beside the ruler, return a function that pins points to that edge. */
  function rulerEdge([x, y]) {
    const a = ruler.a * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a), d = -(x - ruler.x) * uy + (y - ruler.y) * ux, half = 32;
    if (Math.abs(Math.abs(d) - half) > 26) return null; const off = Math.sign(d) * (half + 1);
    return ([px, py]) => { const t = (px - ruler.x) * ux + (py - ruler.y) * uy; return [ruler.x + t * ux - off * uy, ruler.y + t * uy + off * ux]; };
  }

  // ---------- toolbar ----------
  function setTool(t) { commitText(); if (t !== 'lasso') deselect(); prefs.tool = t; savePrefs(); updateBar(); }
  function updateBar() {
    uBtn.disabled = !undo.length; rBtn.disabled = !redo.length;
    const t = prefs.tool, o = prefs[t], tool = (id, name, label) => btn(name, label, () => setTool(id), { 'aria-pressed': t === id });
    const opts = [];
    if (o?.c) {
      const colors = t === 'tape' ? ['#e8b4b8', '#b9d3f0', '#c5e1c0', '#f2e2a8'] : COLORS, pick = c => { o.c = c; savePrefs(); updateBar(); };
      opts.push(colors.map(c => h('button', { class: 'swatch', style: { background: c }, 'aria-label': `Color ${c}`, 'aria-pressed': o.c === c, onclick: () => pick(c) })),
        h('label', { class: 'swatch any', title: 'Any color', style: { background: colors.includes(o.c) ? '' : o.c } }, h('input', { type: 'color', value: o.c, 'aria-label': 'Choose any color', onchange: e => pick(e.target.value) })), h('i'));
      opts.push(SIZES[t].map(w => h('button', { class: 'size', 'aria-label': `Size ${w}`, 'aria-pressed': o.w === w, onclick: () => { o.w = w; savePrefs(); updateBar(); } }, t === 'text' ? String(w) : h('b', { style: { height: Math.max(1.5, t === 'hl' || t === 'tape' ? w / 2 : w) + 'px' } }))));
      if (t === 'text') opts.push(h('button', { class: 'size', 'aria-label': 'Bold', 'aria-pressed': o.bold, onclick: () => { o.bold = !o.bold; savePrefs(); updateBar(); } }, h('strong', {}, 'B')));
    }
    if (t === 'eraser') opts.push(['stroke', 'pixel'].map(k => h('button', { class: 'chip', 'aria-pressed': prefs.eraser === k, onclick: () => { prefs.eraser = k; savePrefs(); updateBar(); } }, k === 'stroke' ? 'Whole stroke' : 'Precise')),
      [7, 12, 24].map(w => h('button', { class: 'size', 'aria-label': `Eraser size ${w}`, 'aria-pressed': prefs.eraserSize === w, onclick: () => { prefs.eraserSize = w; savePrefs(); updateBar(); } }, h('em', { style: { width: w * 0.8 + 4 + 'px', height: w * 0.8 + 4 + 'px' } }))));
    setKids(bar, h('div', { class: 'group' }, tool('pen', 'pen', 'Pen'), tool('pencil', 'pencil', 'Pencil (tilt to shade)'), tool('hl', 'hl', 'Highlighter'), tool('eraser', 'eraser', 'Eraser'), tool('lasso', 'lasso', 'Select'), tool('text', 'text', 'Text'), tool('tape', 'tape', 'Study tape'),
      btn('image', 'Insert image', addImage), btn('file', 'Insert PDF', () => importInto(place.cur + 1)), btn('ruler', 'Ruler', toggleRuler, { 'aria-pressed': !!ruler })),
      h('div', { class: 'group opts' }, opts.flat()), clipboard.length ? h('button', { class: 'chip again', onclick: () => { commitText(); deselect(); setPlacing(true); } }, 'Paste') : '');
  }
  // ---------- pasting things copied in this app ----------
  // After Copy or Cut, the next tap puts it on the page: no iPad clipboard, bubble or menu in between. Works in another note too.
  const placeBar = h('div', { class: 'placebar', hidden: true }, h('span', {}, 'Tap where you want it'), h('button', { onclick: () => setPlacing(false) }, 'Cancel'));
  port.append(placeBar);
  function setPlacing(on) { placing = on && clipboard.length > 0; placeBar.hidden = !placing; if (!editing) placeBar.style.top = ''; }
  function placeAt(i, x, y) {
    if (i == null || !clipboard.length) return; setPlacing(false); commitText(); const one = clipboard.length === 1 && clipboard[0].t === 't' && !rich(clipboard[0]) ? clipboard[0] : null;
    if (one) return insertCopy(one, pages[i].id, x, y);
    const b = Ink.unionBounds(clipboard), words = clipboard.every(c => c.t === 't'); paste(i, clipboard, 0, words ? [x, y] : [x - b.w / 2, y - b.h / 2]);
  }
  const onHide = () => { if (document.hidden) setPlacing(false); }; // back from another app, a tap is just a tap
  document.addEventListener('visibilitychange', onHide); setPlacing(placing);
  // ---------- pasting from other apps ----------
  function pasteAt(e) { const pt = local(e), i = pageAt(...pt, true); if (i == null) return; if (placing) return placeAt(i, ...toPage(i, ...pt)); insert(readClipboard(), pages[i].id, ...toPage(i, ...pt)); }
  function pasteMenu(e) {
    const pt = local(e), i = pageAt(...pt, true); if (i == null) return;
    const at = [pages[i].id, ...toPage(i, ...pt)], rows = 1 + (clipboard.length > 0);
    menu({ getBoundingClientRect: () => ({ right: e.clientX + 100, bottom: e.clientY - 42 * rows - (e.pointerType === 'mouse' ? 0 : 44) }) }, [
      ['paste', 'Paste', () => insert(readClipboard(), ...at)],
      clipboard.length && ['copy', 'Paste what I cut or copied here', () => placeAt(pages.findIndex(p => p.id === at[0]), ...at.slice(1))]]);
  }
  async function insert(from, pid, x, y) {
    let got, why; try { got = await from; } catch (e) { why = e.name === 'NotAllowedError' ? 'Your iPad did not share what you copied.' : e.message || e.name; }
    if (closed) return; if (!got) got = await pasteBox(why); // the iPad's own Paste always works in a text box
    if (!got || closed) return;
    if (got.text && clipWords && clipboard.length && sameWords(got.text, clipWords)) { // copied here: keep its size and look
      const i = pages.findIndex(p => p.id === pid), one = clipboard.length === 1 && !rich(clipboard[0]) ? clipboard[0] : null; if (i < 0) return;
      if (!one) return paste(i, clipboard, 0, [x, y]); return insertCopy(one, pid, x, y);
    }
    try { await (got.image ? insertImage(got.image, pid, x, y) : insertText(got.text, pid, x, y)); } catch (e) { toast(e.message || 'Could not paste'); }
  }
  function pasteBox(why) {
    return dialog('Paste', close => {
      const hint = h('p', { class: 'hint' }, (why ? why + ' ' : '') + 'Tap the box, then tap Paste in the menu that appears, or the paste button above the keyboard.');
      const box = h('textarea', { rows: 4, placeholder: 'Tap here, then Paste', 'aria-label': 'Paste here', onpaste: e => {
        const got = fromEvent(e.clipboardData); if (!got) return; // let plain text land in the box as usual
        e.preventDefault(); close(got);
      } });
      return [hint, box, h('div', { class: 'row end' }, h('button', { class: 'primary', onclick: () => { const t = box.value.replace(/\s+$/, ''); if (t) close({ text: t }); else hint.textContent = 'The box is empty. Tap it, then tap Paste.'; } }, 'Add to page'))];
    });
  }
  function put(pid, it) { // add one thing and select it, so it can be moved or resized at once
    const i = pages.findIndex(p => p.id === pid); if (i < 0 || closed) return; commitText(); deselect();
    if (it.asset && !note.assets.includes(it.asset)) note.assets.push(it.asset);
    apply({ pid, remove: [], add: [it] }); select(i, [pages[i].items.find(a => a.id === it.id)]);
  }
  async function insertImage(file, pid, x, y) {
    const im = await importImage(file), p = pages.find(q => q.id === pid); if (!p) return;
    const s = Math.min(1, p.w * 0.6 / im.w, p.h * 0.6 / im.h), w = r2(im.w * s), hh = r2(im.h * s), fit = (v, size, max) => r2(Math.max(0, Math.min(max - size, v)));
    put(pid, { id: uid(), t: 'i', asset: im.asset, x: fit(x - w / 2, w, p.w), y: fit(y - hh / 2, hh, p.h), w, h: hh, l: layer, z: stamp() });
  }
  function insertCopy(one, pid, x, y) { const skip = /^[ \n]*/.exec(one.text)[0].length, text = one.text.slice(skip).trimEnd(); if (text) return insertText(text, pid, x, y, { ...one, text, ...(one.rs && { rs: Ink.runsIn(one, skip, skip + text.length) }) }); }
  async function insertText(text, pid, x, y, like) {
    const p = pages.find(q => q.id === pid); if (!p) return; const o = like || prefs.text, M = 36, size = like?.size || 10; // text from elsewhere is always size 10
    const lh = like ? like.lh : lineHeight(p, size, prefs.spacing); // normal spacing unless another was chosen
    const box = (t, bx, by, w, at = 0) => { const it = { id: uid(), t: 't', x: r2(bx), y: r2(by), w: r2(w), text: t, size, ...(like?.rs && { rs: Ink.runsIn(like, at, at + t.length) }), ...(like?.li && { li: like.li, tb: like.tb }), ...(like?.al && { al: like.al }), ...(lh && { lh }), c: o.c, bold: o.bold, l: layer, z: stamp() }; return hanging({ ...it, y: Math.max(0, onRule(p, it)) }); }, tall = it => Ink.bounds(it).h;
    if (!like) text = text.replace(/\r\n?/g, '\n').replace(/^[ \t]*[\u2022\u25aa\u25cf\u2023\u00b7][ \t]+/gm, '\t\u2022 '); // lists from other apps become lists here
    const room = like ? Math.min(snug(box(text, 0, 0, Math.min(like.w, p.w - 16))).w, p.w - 16) : Math.min(260, p.w - 16); // a copy keeps its width
    x = Math.max(8, Math.min(x, p.w - room - 8)); y = Math.max(8, y - size * 0.6);
    let it = snug(box(text, x, y, like ? room : Math.min(440, p.w - x - 8)));
    const over = it.y + tall(it) - (p.h - 8), spare = like && tall(it) <= p.h - 40 ? Infinity : 48;
    if (over > 0 && over <= spare) it = { ...it, y: onRule(p, { ...it, y: Math.max(0, it.y - over - 12) }) }; // just short of room: start a little higher
    if (over <= spare) return put(pid, it);
    // Too long for the space here: it starts where the finger was and carries on over new pages straight after this one.
    x = Math.min(x, Math.max(M, p.w - M - 400)); const parts = [], first = t => box(t, x, y, p.w - x - M, at), full = t => box(t, M, M, p.w - 2 * M, at); let at = 0;
    while (text) {
      const make = parts.length ? full : first; let lo = 1, hi = Math.min(text.length, 12000);
      while (lo < hi) { const m = Math.ceil((lo + hi) / 2), b = make(text.slice(0, m)); b.y + tall(b) <= p.h - (parts.length ? M : 8) ? lo = m : hi = m - 1; }
      if (lo < text.length) { const cut = Math.max(text.lastIndexOf('\n', lo), text.lastIndexOf(' ', lo)); if (cut > lo * 0.6) lo = cut; }
      parts.push(make(text.slice(0, lo).trimEnd())); const gap = /^[ \n]*/.exec(text.slice(lo))[0].length; text = text.slice(lo + gap); at += lo + gap;
    }
    const i = pages.findIndex(q => q.id === pid), blank = p.bg ? { tpl: 'blank' } : { tpl: p.tpl === 'lined' ? 'full' : p.tpl, paper: p.paper };
    const more = parts.slice(1).map(t => Store.newPage({ w: p.w, h: p.h, ...blank, items: [{ ...t, u: stamp() }] }));
    if (more.length) { await Store.addPages(note, more, i + 1); touched = true; await reload(); }
    put(pid, parts[0]); if (more.length) toast(more.length === 1 ? 'The rest is on the next page.' : `The rest is on the next ${more.length} pages.`);
  }

  async function addImage() {
    const [file] = await pickFile('image/*'); if (!file) return;
    try {
      await insertImage(file, pages[place.cur].id, ...toPage(place.cur, vw / 2, vh / 2));
    } catch (e) { toast(e.message); }
  }

  // ---------- pages ----------
  async function reload() { pages = await Store.notePages(note); measure(); if (editing) { editing.i = pages.findIndex(p => p.id === editing.pid); if (editing.i < 0) { editing.area.remove(); editing.grips.forEach(g => g.remove()); editing = null; } } deselect(); place(); repaintAll(); if (!side.hidden) panel(side.kind, true); }
  /** Add a page that is lined from top to bottom, or on the paper given. Grid, dotted and Cornell notes carry on as they are. */
  async function insertPage(at, as, above) { const s = pages[above ? at : Math.max(0, at - 1)]; await Store.addPages(note, [Store.newPage({ w: s.w, h: s.h, tpl: !s.bg && ['grid', 'dotted', 'cornell'].includes(s.tpl) ? s.tpl : 'full', ...(!s.bg && { paper: s.paper }), ...as })], at); touched = true; await reload(); jump(at); }
  /** Lined paper with a clear space at the top for a heading, whatever paper the note uses. */
  const newSection = at => insertPage(at, { tpl: 'lined' });
  /** The delete buttons are easy to hit by accident, so a page with something on it is only deleted after a question. */
  async function askDelete(i) {
    const p = pages[i]; if (!p) return;
    if (pages.length > 1 && (p.items.length || p.bg) && !await confirmBox('Delete page?', `Page ${i + 1} and everything on it will be removed from this note.`, 'Delete', true)) return;
    const at = pages.findIndex(q => q.id === p.id); if (at >= 0 && !closed) await deletePage(at);
  }
  async function deletePage(i) {
    if (pages.length === 1) return toast('A note needs at least one page');
    const p = structuredClone(pages[i]); await Store.removePage(note, p.id); touched = true; await reload();
    toast('Page deleted', { label: 'Undo', run: async () => { await Store.addPages(note, [{ ...p, id: uid(), mu: stamp(), dead: {}, items: p.items.map(x => ({ ...x, id: uid() })) }], i); if (!closed) reload(); } });
  }
  async function setPage(p, patch) { Object.assign(p, patch, { mu: stamp() }); touched = true; await Store.savePage(p); mounted.forEach(v => paint(v)); panel('pages', true); }
  async function movePage(i, d) { const ids = [...note.pages], a = ids.indexOf(pages[i].id); if (a + d < 0 || a + d >= ids.length) return; [ids[a], ids[a + d]] = [ids[a + d], ids[a]]; Store.touch(note); touched = true; await Store.setNote(note, { pages: ids }); await reload(); }
  /** Put the pages of one or more PDFs into this note, from position `at`. */
  async function importInto(at, files) {
    files ||= await pickFile('application/pdf,.pdf', true); if (!files?.length) return;
    let added = 0;
    for (const file of files) {
      try {
        toast(`Adding "${file.name}"…`);
        const got = await importPdf(file); if (closed) return;
        await Store.addPages(note, got, at + added); added += got.length; touched = true;
      } catch (e) { toast(e.message); }
    }
    if (added && !closed) { await reload(); jump(at); toast(added > 1 ? `Added ${added} pages. Write on them like any page.` : 'Added 1 page. Write on it like any page.'); }
  }
  // Files dragged in from the Files app or another app.
  port.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  port.addEventListener('drop', e => {
    const files = [...e.dataTransfer.files]; if (!files.length) return; e.preventDefault();
    const pdfs = files.filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)), pics = files.filter(f => f.type.startsWith('image/'));
    const pt = local(e), i = pageAt(...pt) ?? place.cur;
    (async () => { // pictures first, so the page jump for a PDF comes last
      for (const f of pics) await insertImage(f, pages[i].id, ...toPage(i, ...pt)).catch(err => toast(err.message));
      if (pdfs.length) { deselect(); importInto(i + 1, pdfs); }
    })();
  });
  let listing = 'all', thumbJob = 0;
  async function panel(kind, keep) {
    if (!keep && !side.hidden && side.kind === kind) { side.hidden = true; return; }
    side.kind = kind; side.hidden = false; const top = side.scrollTop;
    if (kind === 'layers') {
      setKids(side, h('h3', {}, 'Layers'), h('p', { class: 'hint' }, 'New ink goes on the selected layer.'), [...note.layers].reverse().map(l => {
        const i = note.layers.indexOf(l), put = list => Store.setNote(note, { layers: list }).then(() => { repaintAll(); panel('layers', true); });
        return h('div', { class: 'layer' + (l.id === layer ? ' on' : '') }, h('button', { class: 'name', onclick: () => { layer = l.id; panel('layers', true); } }, l.name),
          btn('eye', l.hidden ? 'Show layer' : 'Hide layer', () => { deselect(); put(note.layers.map(x => x === l ? { ...x, hidden: !x.hidden } : x)); }, { style: { opacity: l.hidden ? 0.3 : 1 } }),
          btn('more', 'Layer options', e => menu(e.currentTarget, [
            ['text', 'Rename', async () => { const n = await ask('Rename layer', l.name); if (n) put(note.layers.map(x => x === l ? { ...x, name: n } : x)); }],
            i < note.layers.length - 1 && ['up', 'Move up', () => { const a = [...note.layers]; a.splice(i, 1); a.splice(i + 1, 0, l); put(a); }],
            i > 0 && ['down', 'Move down', () => { const a = [...note.layers]; a.splice(i, 1); a.splice(i - 1, 0, l); put(a); }],
            note.layers.length > 1 && ['trash', 'Delete layer and its contents', async () => {
              if (!await confirmBox('Delete layer?', `Everything on "${l.name}" will be removed from all pages.`, 'Delete', true)) return;
              for (const p of pages) await apply({ pid: p.id, remove: p.items.filter(x => x.l === l.id), add: [] });
              const rest = note.layers.filter(x => x !== l); if (layer === l.id) layer = rest.at(-1).id; put(rest);
            }, 'danger']])));
      }), h('button', { onclick: async () => { const l = { id: uid(), name: `Layer ${note.layers.length + 1}` }; layer = l.id; await Store.setNote(note, { layers: [...note.layers, l] }); panel('layers', true); } }, icon('plus', 18), 'Add layer'));
      return;
    }
    const rename = async p => { const t = await ask('Page title', p.ot || ''); if (t != null) setPage(p, { ot: t.trim() || undefined }); };
    const job = ++thumbJob, outline = listing === 'outline', shown = pages.map((p, i) => ({ p, i })).filter(({ p }) => listing === 'all' || (outline ? p.ot : p.bm));
    const cards = outline ? shown.map(({ p, i }) => h('button', { class: 'entry' + (i === place.cur ? ' on' : ''), onclick: () => jump(i) }, h('span', {}, p.ot), h('small', {}, String(i + 1)))) : shown.map(({ p, i }) => {
      const c = h('canvas'); c.width = 220; c.height = Math.round(220 * p.h / p.w);
      const card = h('div', { class: 'thumb' + (i === place.cur ? ' on' : '') }, h('button', { class: 'pic', 'aria-label': `Go to page ${i + 1}`, onclick: () => jump(i) }, c),
        h('div', { class: 'row' }, h('span', { class: 'label' }, p.ot ? `${i + 1}  ${p.ot}` : String(i + 1)), btn('bookmark', p.bm ? 'Remove bookmark' : 'Bookmark', () => setPage(p, { bm: !p.bm }), { class: 'icon' + (p.bm ? ' marked' : '') }), btn('trash', `Delete page ${i + 1}`, () => askDelete(i)),
          btn('more', 'Page options', e => menu(e.currentTarget, [
            ['text', p.ot ? 'Edit title' : 'Add title', () => rename(p)], ['up', 'Move up', () => movePage(i, -1)], ['down', 'Move down', () => movePage(i, 1)], ['up', 'Add page above', () => insertPage(i, {}, true)], ['plus', 'Add page after', () => insertPage(i + 1)], ['file', 'Insert PDF after', () => importInto(i + 1)], ['note', 'Start new section after', () => newSection(i + 1)],
            ['copy', 'Duplicate', async () => { await Store.addPages(note, [{ ...structuredClone(p), id: uid(), mu: stamp(), dead: {}, items: p.items.map(x => ({ ...structuredClone(x), id: uid() })) }], i + 1); touched = true; reload(); }],
            !p.bg && ['note', 'Change paper', () => paperDialog(p)], ['trash', 'Delete page', () => deletePage(i), 'danger']]))));
      card.draw = () => drawThumb(c, p, note); return card;
    });
    setKids(side, h('h3', {}, 'Pages'), h('div', { class: 'chips' }, [['all', 'All'], ['marks', 'Bookmarks'], ['outline', 'Outline']].map(([v, name]) => h('button', { class: 'chip', 'aria-pressed': listing === v, onclick: () => { listing = v; panel('pages', true); } }, name))), cards, cards.length ? '' : h('p', { class: 'hint' }, outline ? 'Pages with a title appear here. Add one from a page\u2019s \u2026 menu.' : 'No bookmarked pages yet.'));
    if (keep) side.scrollTop = top; else side.querySelector('.on')?.scrollIntoView({ block: 'center' });
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting && job === thumbJob) { io.unobserve(e.target); e.target.draw(); } }), { root: side, rootMargin: '300px' });
    if (!outline) cards.forEach(c => io.observe(c));
  }
  async function paperDialog(p) {
    const v = await choosePaper('Change paper', { tpl: p.tpl, paper: p.paper }, true); if (!v) return;
    const { everywhere, ...patch } = v;
    for (const q of everywhere ? pages.filter(x => !x.bg) : [p]) await setPage(q, patch);
  }
  function moreMenu(a) {
    menu(a, [['paste', 'Paste', () => { const i = place.cur; insert(readClipboard(), pages[i].id, ...toPage(i, vw / 2, vh / 3)); }],['up', 'Add page above this one', () => insertPage(place.cur, {}, true)], ['plus', 'Add page after this one', () => insertPage(place.cur + 1)], ['note', 'Start new section', () => newSection(place.cur + 1)], ['file', 'Insert PDF after this page', () => importInto(place.cur + 1)], !pages[place.cur].bg && ['note', 'Change paper', () => paperDialog(pages[place.cur])],
      ['mic', `Recordings (${note.recordings.length})`, recordings], ['pen', prefs.snap ? 'Turn off shape snapping' : 'Turn on shape snapping', () => { prefs.snap = !prefs.snap; savePrefs(); toast(prefs.snap ? 'Draw a shape and hold still to tidy it' : 'Shape snapping is off'); }],
      ['search', 'Fit page width', () => { view.z = fitZoom(); view.x = -vw / view.z / 2; place(); }], ['pen', 'Pencil touch', () => menu(a, Object.entries(TOUCH).map(([k, [, label]]) => ['pen', (prefs.touch || 'normal') === k ? `${label} ✓` : label, () => { prefs.touch = k; savePrefs(); }]))], ['cloud', 'Sync now', () => Sync.config() ? Sync.syncNow() : toast('Connect GitHub in the library settings first')]]);
  }
  async function searchNote() {
    await dialog('Search in note', close => {
      const out = h('div', { class: 'results' }), i = h('input', { type: 'search', placeholder: 'Handwriting, typed and PDF text', 'aria-label': 'Search in note', 'data-focus': true, oninput: () => {
        const q = i.value.trim().toLowerCase(); out.replaceChildren(); if (!q) return; let n = 0;
        pages.forEach((p, k) => { for (const [text, y] of [[p.ot || '', 0], [p.txt || '', 0], ...p.items.filter(x => x.t === 't').map(x => [x.text, x.y])]) { const at = text.toLowerCase().indexOf(q); if (at >= 0 && n++ < 100) out.append(h('button', { onclick: () => { close(); jump(k, Math.max(0, y - 60)); } }, h('b', {}, `Page ${k + 1}`), ' ' + text.slice(Math.max(0, at - 30), at + 70).replace(/\s+/g, ' '))); } });
        pages.forEach((p, k) => matchLines(p.hw?.lines || [], q).forEach(l => { if (n++ < 100) out.append(h('button', { onclick: () => { close(); showSpot(k, l); } }, h('b', {}, `Page ${k + 1}`), ' \u270e ' + l.t)); }));
        if (!n) out.append(h('p', { class: 'hint' }, 'No matches. Handwriting is included once it has been read: see Settings and backup.'));
      } }); return [i, out];
    });
  }

  // ---------- audio ----------
  async function toggleRecord() {
    try {
      if (Audio.recording()) { await Audio.stop(); toast('Recording saved'); touched = true; }
      else { await Audio.start(note); toast('Recording. Keep the app open and the screen unlocked'); }
    } catch (e) { toast(e.name === 'NotAllowedError' ? 'Microphone access was declined' : `Could not record: ${e.message}`); }
  }
  const onRec = () => { const on = !!Audio.recording(); recBtn.classList.toggle('rec', on); recBtn.title = on ? 'Stop recording' : 'Record audio'; recBtn.setAttribute('aria-label', recBtn.title); setKids(recBtn, icon(on ? 'stop' : 'mic')); };
  const time = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function recordings() {
    dialog('Recordings', close => note.recordings.length ? note.recordings.map((r, i) => h('div', { class: 'layer' }, h('button', { class: 'name', onclick: () => { close(); playRec(r); } }, `${i + 1}. ${new Date(r.start).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} (${time(r.dur)})`),
      btn('trash', 'Delete recording', async () => { if (!await confirmBox('Delete recording?', 'Your ink is not affected.', 'Delete', true)) return; if (play?.r.id === r.id) stopPlay(); note.deadRecs[r.id] = stamp(); note.recordings = note.recordings.filter(x => x.id !== r.id); await Store.saveNote(note); close(); }))) : h('p', { class: 'hint' }, 'No recordings yet. Tap the microphone to start one.'));
  }
  let sound = null;
  async function playRec(r) {
    stopPlay(); const a = await Store.getAsset(r.asset); if (!a) return toast('This recording is not on this device yet');
    sound = new window.Audio(URL.createObjectURL(new Blob([a.buf], { type: a.type }))); play = { r, now: r.start, end: r.start + r.dur * 1000 };
    const range = h('input', { type: 'range', min: 0, max: r.dur, step: 0.1, value: 0, 'aria-label': 'Playback position', oninput: () => { sound.currentTime = +range.value; } }), clock = h('span', {}, `0:00 / ${time(r.dur)}`);
    const pb = btn('pause', 'Play or pause', () => sound.paused ? sound.play() : sound.pause()), rate = h('button', { class: 'chip', onclick: () => { sound.playbackRate = sound.playbackRate === 1 ? 1.5 : sound.playbackRate === 1.5 ? 2 : 1; rate.textContent = sound.playbackRate + '×'; } }, '1×');
    sound.onplay = () => setKids(pb, icon('pause')); sound.onpause = () => setKids(pb, icon('play')); sound.onerror = () => { toast('This browser cannot play that recording'); stopPlay(); };
    sound.ontimeupdate = () => { if (!play) return; range.value = sound.currentTime; clock.textContent = `${time(sound.currentTime)} / ${time(r.dur)}`; play.now = r.start + sound.currentTime * 1000; repaintAll(); };
    setKids(player, pb, range, clock, rate, btn('close', 'Close player', stopPlay)); player.hidden = false; sound.play().catch(() => {});
  }
  function seekTo(z) { if (z >= play.r.start && z <= play.end) { sound.currentTime = Math.max(0, (z - play.r.start) / 1000 - 1); sound.play(); } }
  function stopPlay() { if (!sound) return; sound.onerror = null; sound.pause(); URL.revokeObjectURL(sound.src); sound = null; play = null; player.hidden = true; repaintAll(); }

  // ---------- lifecycle ----------
  const onRemote = () => { if (closed) return; if (note.deleted) { toast('This note was deleted on another device'); return close(); } title.textContent = note.title; if (!gesture) reload(); else setTimeout(onRemote, 500); };
  const onKey = e => {
    if (e.target.closest('input,textarea,dialog') || document.querySelector('dialog')) return; const k = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? step(redo, undo) : step(undo, redo); }
    else if (mod && k === 'c' && sel) { copyItems(sel.items); updateBar(); } else if (mod && k === 'v' && clipboard.length && !clipWords) { e.preventDefault(); paste(place.cur, clipboard); }
    else if (!mod && (k === 'backspace' || k === 'delete') && sel) { e.preventDefault(); removeSelection(); }
    else if (!mod && { p: 1, h: 1, e: 1, l: 1, t: 1 }[k]) setTool({ p: 'pen', h: 'hl', e: 'eraser', l: 'lasso', t: 'text' }[k]);
  };
  const onPaste = e => { // a keyboard's Command-V
    if (e.defaultPrevented || e.target.closest?.('input,textarea,dialog') || document.querySelector('dialog')) return;
    e.preventDefault(); const i = place.cur; insert(Promise.resolve(fromEvent(e.clipboardData)), pages[i].id, ...toPage(i, vw / 2, vh / 3));
  };
  document.addEventListener('paste', onPaste); document.addEventListener('keydown', onKey); Store.events.addEventListener('remote-change', onRemote); Store.events.addEventListener('recording', onRec);
  async function close() {
    if (closed) return; if (gesture) cancel(); commitText(); closed = true; stopPlay();
    if (Audio.recording()) await Audio.stop().catch(() => toast('The recording could not be saved'));
    ro.disconnect(); unpress(); document.querySelector('.menu')?.remove(); document.removeEventListener('paste', onPaste); document.removeEventListener('visibilitychange', onHide); document.removeEventListener('selectionchange', onSel); window.visualViewport?.removeEventListener('resize', onKeys); document.removeEventListener('keydown', onKey); Store.events.removeEventListener('remote-change', onRemote); Store.events.removeEventListener('recording', onRec);
    mounted.forEach(v => { v.bg.width = v.ink.width = 0; }); live.width = 0;
    if (touched) await Store.del('thumbs', note.id).catch(() => {});
    Sync.setOpenNote(null); onClose();
  }
  measure(); updateBar(); onRec(); ro.observe(port); resize();
  if (pageId) { const i = pages.findIndex(p => p.id === pageId); spot ? showSpot(i, spot) : jump(i); }
  rescue();
  return { close };
}

/** Draw a small preview of a page. */
export async function drawThumb(c, p, note) {
  const s = c.width / p.w, g = c.getContext('2d');
  try { if (p.bg) await renderPdfPage(c, p.bg, { x: 0, y: 0 }, s); else { g.setTransform(s, 0, 0, s, 0, 0); Ink.drawPaper(g, p); } } catch { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
  await Ink.loadImages(p.items); g.setTransform(s, 0, 0, s, 0, 0); Ink.drawItems(g, p.items, note.layers);
}

export function choosePaper(title, cur = { tpl: 'lined', paper: 'white' }, all, suggested) {
  return dialog(title, close => {
    const v = { ...cur }, box = h('div', {}); let everywhere = false;
    const name = suggested && h('input', { placeholder: suggested, 'data-focus': true, 'aria-label': 'Title', enterKeyHint: 'done' });
    const finish = () => close(all ? { ...v, everywhere } : { ...v, title: name?.value.trim() || suggested });
    const draw = () => setKids(box, 
      h('div', { class: 'papers' }, [['blank', 'Blank'], ['lined', 'Lined with heading space'], ['full', 'Lined all over'], ['grid', 'Grid'], ['dotted', 'Dotted'], ['cornell', 'Cornell']].map(([t, label]) => { const c = h('canvas'); c.width = 180; c.height = 233; const g = c.getContext('2d'); g.scale(180 / 612, 180 / 612); Ink.drawPaper(g, { w: 612, h: 792, tpl: t, paper: v.paper }); return h('button', { type: 'button', 'aria-pressed': v.tpl === t, onclick: () => { v.tpl = t; draw(); } }, c, label); })),
      h('div', { class: 'row' }, ['white', 'cream', 'dark'].map(t => h('button', { type: 'button', class: 'chip', 'aria-pressed': v.paper === t, onclick: () => { v.paper = t; draw(); } }, t[0].toUpperCase() + t.slice(1)))),
      h('div', { class: 'row end' }, all && h('label', {}, h('input', { type: 'checkbox', checked: everywhere, onchange: e => { everywhere = e.target.checked; } }), ' All pages'), h('button', { class: 'primary', type: 'button', onclick: finish }, all ? 'Apply' : 'Create')));
    draw(); return name ? h('form', { onsubmit: e => { e.preventDefault(); finish(); } }, h('label', { class: 'field' }, 'Title', name), box) : box;
  });
}
