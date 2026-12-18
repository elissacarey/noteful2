// Finds lines of handwriting, has them read on this device, and stores the words for search.
import * as Store from './store.js';
import { runs, bounds } from './ink.js';

export const SIZE_MB = 79;
export const state = { on: false, phase: 'off', progress: 0, left: 0, error: '' };
const set = patch => { Object.assign(state, patch); Store.emit('handwriting'); };
let worker = null, ready = null, calls = new Map(), seq = 0, timer, busy = false, lastInput = 0, idle, done = {}, gen = 0;
const QUIET = 4000, sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- finding lines ----------
const median = a => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0;
function hash(strokes) {
  let h = 2166136261;
  for (const s of strokes) for (const v of s.p) h = Math.imul(h ^ Math.round(v * 100), 16777619);
  return (h >>> 0).toString(36) + strokes.length.toString(36);
}
/** Group pen strokes into lines of writing, in reading order. Drawings are left out. */
export function findLines(page) {
  const ink = page.items.filter(s => s.t === 's' && !s.sh && (s.tool === 'pen' || s.tool === 'pencil')).map(s => {
    const b = bounds(s), m = s.w; return { s, x: b.x + m, y: b.y + m, w: b.w - 2 * m, h: b.h - 2 * m };
  });
  if (!ink.length) return [];
  const size = Math.max(5, median(ink.filter(i => i.h > 3).map(i => i.h)) || 10);
  const text = ink.filter(i => i.h < size * 4.5 && i.w < Math.max(size * 22, 260)), small = i => i.h < size * 0.45, lines = [];
  const cy = i => i.y + i.h / 2, gapX = (a, b) => Math.max(a.x - b.x - b.w, b.x - a.x - a.w, 0);
  const place = (i, reach, across, make) => {
    let best = null, bd = reach * size;
    for (const l of lines) {
      const near = l.filter(o => gapX(i, o) < across * size && (make || !small(o))); if (!near.length) continue;
      // Compare with neighbours only, so writing that slopes stays on its own line.
      const close = near.sort((a, b) => gapX(i, a) - gapX(i, b)).slice(0, 6), d = Math.abs(cy(i) - close.reduce((t, o) => t + cy(o), 0) / close.length);
      if (d < bd) { bd = d; best = l; }
    }
    if (best) best.push(i); else if (make) lines.push([i]);
  };
  text.filter(i => !small(i)).sort((a, b) => a.x - b.x).forEach(i => place(i, 0.85, 5, true));
  text.filter(small).forEach(i => place(i, 1.6, 3, false)); // dots, crossbars and punctuation
  return lines.map(l => {
    const x = Math.min(...l.map(i => i.x)), y = Math.min(...l.map(i => i.y)), strokes = l.map(i => i.s).sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
    return { strokes, x, y, w: Math.max(...l.map(i => i.x + i.w)) - x, h: Math.max(...l.map(i => i.y + i.h)) - y, size };
  }).filter(l => l.w > size * 0.6).sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2).map(l => ({ ...l, k: hash(l.strokes) }));
}
/** Draw a line as the model expects: dark ink on white, squeezed into a square. */
export function picture(l) {
  const pad = l.size * 0.45, w = l.w + pad * 2, h = Math.max(l.h, l.size) + pad * 2, s = Math.min(96 / h, 2400 / w), c = document.createElement('canvas');
  c.width = Math.ceil(w * s); c.height = Math.ceil(h * s);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.setTransform(s, 0, 0, s, (pad - l.x) * s, (pad - l.y) * s); g.lineCap = g.lineJoin = 'round'; g.strokeStyle = '#222';
  for (const st of l.strokes) for (const r of runs(st)) {
    g.lineWidth = Math.max(r.w, 2.2 / s); g.beginPath(); g.moveTo(r.x, r.y);
    for (let i = 0; i < r.q.length; i += 4) g.quadraticCurveTo(r.q[i], r.q[i + 1], r.q[i + 2], r.q[i + 3]); g.stroke();
  }
  const o = document.createElement('canvas'); o.width = o.height = 384; const q = o.getContext('2d', { willReadFrequently: true });
  q.imageSmoothingQuality = 'high'; q.drawImage(c, 0, 0, 384, 384);
  const d = q.getImageData(0, 0, 384, 384).data, gray = new Uint8Array(384 * 384); for (let i = 0; i < gray.length; i++) gray[i] = d[i * 4];
  c.width = o.width = 0; return gray;
}

// ---------- the model ----------
function engine() {
  clearTimeout(idle);
  if (ready) return ready;
  set({ phase: 'loading', progress: 0 });
  worker = new Worker(new URL('./ocr-worker.js', import.meta.url), { type: 'module' });
  const w = worker;
  ready = new Promise((ok, no) => {
    w.onerror = e => { const err = new Error(e.message || 'The handwriting reader could not start'); no(err); calls.forEach(c => c.no(err)); calls.clear(); };
    w.onmessage = ({ data: m }) => {
      if (m.progress != null) return set({ progress: m.progress });
      if (m.ready) return ok();
      const c = calls.get(m.id); calls.delete(m.id);
      if (m.error) (c ? c.no : no)(new Error(m.error)); else c?.ok(m.text);
    };
    w.postMessage({ load: true });
  });
  ready.catch(() => {});
  return ready;
}
function stopEngine() { clearTimeout(idle); worker?.terminate(); worker = null; ready = null; const e = new Error('stopped'); calls.forEach(c => c.no(e)); calls.clear(); }
export async function readLine(line) {
  await engine(); const id = ++seq, gray = picture(line);
  return new Promise((ok, no) => { calls.set(id, { ok, no }); worker.postMessage({ id, gray }, [gray.buffer]); });
}

// ---------- background work ----------
const sigOf = lines => lines.map(l => l.k).join('.');
const pending = () => [...Store.notes.values()].filter(n => !n.deleted && !n.trashed && done[n.id] !== n.touched);
async function work() {
  if (busy || !state.on) return; busy = true; const mine = gen;
  const stop = () => mine !== gen || !state.on;
  const quiet = async () => { while (!stop() && (document.hidden || Date.now() - lastInput < QUIET)) await sleep(500); return !stop(); };
  try {
    for (const n of pending().sort((a, b) => b.touched - a.touched)) {
      const mark = n.touched;
      for (const id of [...n.pages]) {
        if (!await quiet()) return;
        const p = await Store.get('pages', id); if (!p) continue;
        const lines = findLines(p), sig = sigOf(lines); if ((p.hw?.sig || '') === sig) continue;
        const known = new Map((p.hw?.lines || []).map(l => [l.k, l.t])), out = [];
        for (const l of lines) {
          let t = known.get(l.k);
          if (t == null) {
            if (!await quiet()) return;
            // If this crashes the app, the marker tells the next launch not to try again.
            if (!ready) await Store.setKv('hw-trying', Date.now());
            t = await readLine(l); if (stop()) return;
            if (await Store.kv('hw-trying', 0)) await Store.del('kv', 'hw-trying');
          }
          const r = v => Math.round(v); out.push({ k: l.k, t, x: r(l.x), y: r(l.y), w: r(l.w), h: r(l.h) });
          set({ phase: 'reading', left: pending().length });
        }
        const live = await Store.getPage(id); if (!live || n.deleted || n.deadPages[id]) continue;
        live.hw = { at: Date.now(), sig, lines: out };
        await Store.savePage(live, { isDirty: true, touchNote: false });
      }
      // Edits made meanwhile move `touched` on, so the note is simply looked at again.
      done[n.id] = mark; await Store.setKv('hw-done', done);
    }
    set({ phase: 'ready', left: 0, error: '' });
    clearTimeout(idle); idle = setTimeout(stopEngine, 45000); // give the memory back
  } catch (e) {
    if (!stop()) { console.error('Handwriting:', e.message); stopEngine(); await Store.del('kv', 'hw-trying').catch(() => {}); set({ phase: 'error', error: e.message }); }
  } finally { busy = false; if (state.on && state.phase !== 'error' && pending().length) later(); }
}
function later(ms = QUIET) { clearTimeout(timer); if (state.on && state.phase !== 'error') timer = setTimeout(work, ms); }

export async function init() {
  for (const t of ['pointerdown', 'pointermove', 'keydown']) document.addEventListener(t, () => { lastInput = Date.now(); }, { capture: true, passive: true });
  done = await Store.kv('hw-done', {}); state.on = await Store.kv('hw-on', false);
  if (state.on && await Store.kv('hw-trying', 0)) {
    await Store.del('kv', 'hw-trying'); await Store.setKv('hw-on', false);
    set({ on: false, phase: 'error', error: 'Handwriting search was turned off because the app closed while starting it. This device may not have enough memory' });
  }
  for (const e of ['local-change', 'remote-change']) Store.events.addEventListener(e, () => later());
  if (state.on) { set({ phase: 'ready' }); later(); }
}
export async function turnOn() { gen++; await Store.setKv('hw-on', true); set({ on: true, phase: 'loading', progress: 0, error: '' }); later(0); }
export async function turnOff() { gen++; clearTimeout(timer); stopEngine(); await Store.setKv('hw-on', false); await caches.delete('ocr-model-v1').catch(() => {}); set({ on: false, phase: 'off', error: '' }); }
