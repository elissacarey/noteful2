// Ink geometry and drawing. The same geometry feeds the screen and the PDF.
import * as Store from './store.js';

export const PAPER = { white: '#ffffff', cream: '#fdf6e3', dark: '#1f2125' };
export const FONT = 'Helvetica, Arial, sans-serif';
const runCache = new WeakMap(), boxCache = new WeakMap(), wrapCache = new WeakMap();

/** Split a stroke into runs of equal width. Run: { w, x, y, q:[cx,cy,x,y,…] } */
export function runs(s) {
  let out = runCache.get(s);
  if (out) return out;
  out = [];
  const p = s.p, n = p.length / 3;
  const flat = s.sh || s.tool !== 'pen' && s.tool !== 'pencil';
  const width = i => flat ? s.w : Math.max(0.2, Math.round(p[i * 3 + 2] * 12) / 12 * s.w);
  if (n === 1) out.push({ w: width(0), x: p[0], y: p[1], q: [p[0], p[1], p[0] + 0.01, p[1]] });
  else if (s.sh) {
    const r = { w: s.w, x: p[0], y: p[1], q: [] };
    for (let i = 1; i < n; i++) r.q.push((p[i * 3 - 3] + p[i * 3]) / 2, (p[i * 3 - 2] + p[i * 3 + 1]) / 2, p[i * 3], p[i * 3 + 1]);
    out.push(r);
  } else {
    let x = p[0], y = p[1], run = null;
    for (let i = 1; i <= n; i++) {
      // Each piece runs between midpoints, with the sampled point as its control.
      const j = Math.min(i, n - 1), end = i >= n - 1;
      const nx = end ? p[(n - 1) * 3] : (p[j * 3] + p[j * 3 + 3]) / 2;
      const ny = end ? p[(n - 1) * 3 + 1] : (p[j * 3 + 1] + p[j * 3 + 4]) / 2;
      const cx = end ? (x + nx) / 2 : p[j * 3], cy = end ? (y + ny) / 2 : p[j * 3 + 1], w = width(j);
      if (!run || run.w !== w) out.push(run = { w, x, y, q: [] });
      run.q.push(cx, cy, nx, ny); x = nx; y = ny;
      if (end) break;
    }
  }
  runCache.set(s, out);
  return out;
}

export function bounds(it) {
  let b = boxCache.get(it);
  if (b) return b;
  if (it.t === 's') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < it.p.length; i += 3) {
      x0 = Math.min(x0, it.p[i]); x1 = Math.max(x1, it.p[i]); y0 = Math.min(y0, it.p[i + 1]); y1 = Math.max(y1, it.p[i + 1]);
    }
    const m = it.w; b = { x: x0 - m, y: y0 - m, w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m };
  } else {
    b = { x: it.x, y: it.y, w: it.w, h: it.t === 't' ? layout(it).h : it.h };
    if (it.r) { const c = Math.abs(Math.cos(it.r)), s = Math.abs(Math.sin(it.r)), w = b.w * c + b.h * s, h = b.w * s + b.h * c; b = { x: b.x + (b.w - w) / 2, y: b.y + (b.h - h) / 2, w, h }; }
  }
  boxCache.set(it, b);
  return b;
}
export function unionBounds(items) {
  const bs = items.map(bounds), x = Math.min(...bs.map(b => b.x)), y = Math.min(...bs.map(b => b.y));
  return { x, y, w: Math.max(...bs.map(b => b.x + b.w)) - x, h: Math.max(...bs.map(b => b.y + b.h)) - y };
}

const measure = document.createElement('canvas').getContext('2d');
const css = r => `${r.i ? 'italic ' : ''}${r.b ? 'bold ' : ''}${r.size}px ${r.f ? `"${r.f.replace(/["\\]/g, '')}", ` : ''}${FONT}`;
/**
 * Lay out a text box. Returns { h, lines: [{ y, segs: [{ x, w, text, size, c, b, i, u, f }] }] },
 * where y is the baseline. A paragraph that starts with a tab and a list marker is indented.
 * `it.rs` holds optional style runs: { n: characters, s: size factor, c, b, i, u, f }.
 */
export function layout(it) {
  let out = wrapCache.get(it);
  if (out) return out;
  const runs = [], lh = it.lh || 1.3, base = it.lh ? 0.92 : 1; let at = 0;
  for (const r of it.rs?.length ? it.rs : [{ n: it.text.length }]) { runs.push({ from: at, to: at += r.n, size: it.size * (r.s || 1), c: r.c || it.c, b: r.b || it.bold, i: r.i, u: r.u, f: r.f }); }
  runs.at(-1).to = Infinity;
  /** Split characters a..b into pieces of one style, with their widths. */
  const split = (a, b) => runs.filter(r => r.from < b && r.to > a).map(r => {
    const text = it.text.slice(Math.max(a, r.from), Math.min(b, r.to)); measure.font = css(r); return { ...r, text, w: measure.measureText(text).width };
  });
  const width = (a, b) => split(a, b).reduce((s, p) => s + p.w, 0), trimmed = (a, b) => { while (b > a && /\s/.test(it.text[b - 1])) b--; return b; };
  const lines = []; let y = it.y, pos = 0;
  const push = (a, b, shift = 0) => {
    b = trimmed(a, b); const segs = split(a, b), size = Math.max(...(segs.length ? segs : [runs.find(r => r.to > a)]).map(s => s.size)), w = segs.reduce((s, p) => s + p.w, 0);
    let x = it.x + shift + (it.al === 1 ? (it.w - shift - w) / 2 : it.al === 2 ? it.w - shift - w : 0); for (const s of segs) { s.x = x; x += s.w; }
    lines.push({ y: y + size * base, segs, from: a, top: y, end: y + size * lh }); y += size * lh;
  };
  for (const para of it.text.split('\n')) {
    let from = pos, end = pos, shift = 0, body = para, mark = null;
    const list = /^(\t+)([\u2022\u25e6]|\d{1,3}\.) /.exec(para), step = it.li || it.size * 3.6;
    if (list) {
      shift = Math.min(step * (0.5 + list[1].length / 2), it.w * 0.6); from = end = pos + list[0].length; body = para.slice(list[0].length);
      [mark] = split(pos + list[1].length, from - 1); mark.mark = true; mark.x = it.x + shift - Math.max(step * 0.36, mark.w + step * 0.08);
    }
    const tabs = !list && it.tb && /^\t+/.exec(para); // an indented line
    if (tabs) { shift = Math.min(step * tabs[0].length, it.w * 0.6); from = end = pos + tabs[0].length; body = para.slice(tabs[0].length); }
    const room = it.w - shift, first = lines.length;
    for (const word of body.split(/(?<=\s)/)) {
      const to = end + word.length;
      if (width(from, trimmed(from, to)) <= room + 0.5) { end = to; continue; }
      if (end > from) { push(from, end, shift); from = end; }
      while (to - from > 1 && width(from, trimmed(from, to)) > room + 0.5) { let n = from + 1; while (n < to && width(from, n + 1) <= room) n++; push(from, n, shift); from = n; }
      end = to;
    }
    push(from, end, shift); if (mark) lines[first].segs.unshift(mark); pos += para.length + 1;
  }
  wrapCache.set(it, out = { lines, h: Math.max(it.size, y - it.y) });
  return out;
}
// Bold and italic on part of a text box: style runs that always add up to the text's length.
const same = (a, b) => { const x = ({ n: _, ...o }) => JSON.stringify(Object.entries(o).filter(([, v]) => v).sort()); return x(a) === x(b); };
function runsOf(it) {
  const rs = (it.rs?.length ? it.rs : [{ n: it.text.length }]).map(r => ({ ...r })), n = rs.reduce((s, r) => s + r.n, 0); rs.at(-1).n += it.text.length - n; return rs;
}
/** The style runs of the characters from a to b. */
export function runsIn(it, a, b) { let at = 0; return runsOf(it).map(r => { const from = at; at += r.n; return { ...r, n: Math.min(b, at) - Math.max(a, from) }; }).filter(r => r.n > 0); }
export const hasStyle = (it, a, b, key) => key === 'b' && it.bold || runsIn(it, a, b).every(r => r[key]);
export function setStyle(it, a, b, key, on) {
  const { rs: _, ...o } = it, all = key === 'b' && it.bold; if (all) o.bold = false;
  const set = (rs, v) => rs.map(({ [key]: _, ...r }) => v ? { ...r, [key]: 1 } : r), keep = rs => all ? set(rs, 1) : rs, out = [];
  for (const r of [...keep(runsIn(it, 0, a)), ...set(runsIn(it, a, b), on), ...keep(runsIn(it, b, it.text.length))]) { if (out.length && same(out.at(-1), r)) out.at(-1).n += r.n; else out.push(r); }
  return out.length > 1 || out.length && !same(out[0], {}) ? { ...o, rs: out } : o;
}
/** The place in a text box's words nearest to a point on the page. */
export function charAt(it, x, y) {
  const { lines } = layout(it), l = lines.find(q => y < q.end) || lines.at(-1); let n = l.from;
  for (const s of l.segs) {
    if (s.mark) continue; measure.font = css(s); let at = s.x;
    for (const ch of s.text) { const w = measure.measureText(ch).width; if (x < at + w / 2) return n; at += w; n += ch.length; }
  }
  return n;
}
/** The line of a text box that holds the character at n. */
export const lineAt = (it, n) => { const { lines } = layout(it); return lines.findLast(l => l.from <= n) || lines[0]; };
/** Keep the styles of the text that stayed when a text box is edited. */
export function restyle(it, text) {
  if (!it.rs) return { ...it, text };
  const a = it.text; let p = 0, q = 0; const most = Math.min(a.length, text.length);
  while (p < most && a[p] === text[p]) p++; while (q < most - p && a[a.length - 1 - q] === text[text.length - 1 - q]) q++;
  let at = 0, added = text.length - p - q, rs = it.rs.map(r => { const from = at, to = at += r.n; const keep = Math.max(0, Math.min(to, p) - from) + Math.max(0, to - Math.max(from, a.length - q)); let n = keep; if (added && to >= p) { n += added; added = 0; } return { ...r, n }; });
  rs = rs.filter(r => r.n); if (added && rs.length) rs.at(-1).n += added;
  return { ...it, text, rs };
}

// ---------- images ----------
const images = new Map();
export function image(asset, onload) {
  const hit = images.get(asset);
  if (hit) { hit.used = performance.now(); if (hit.img) return hit.img; if (onload && !hit.bad) hit.wait.push(onload); return null; }
  const e = { img: null, wait: onload ? [onload] : [], used: performance.now() };
  images.set(asset, e); tidy();
  Store.getAsset(asset).then(async a => {
    if (!a) { images.delete(asset); return; }
    const img = new Image(); img.src = URL.createObjectURL(new Blob([a.buf], { type: a.type }));
    await img.decode(); e.img = img; e.wait.forEach(f => f()); e.wait = [];
  }).catch(() => { e.bad = true; e.wait.forEach(f => f()); e.wait = []; });
  return null;
}
/** Forget pictures that have not been drawn lately, so a long library does not fill the memory. */
function tidy() {
  if (images.size < 60) return;
  const old = [...images].filter(([, e]) => performance.now() - e.used > 8000 && !e.wait.length).sort((a, b) => a[1].used - b[1].used);
  for (const [k, e] of old.slice(0, images.size - 40)) { if (e.img) URL.revokeObjectURL(e.img.src); images.delete(k); }
}
export async function loadImages(items) {
  for (const it of items) if (it.t === 'i' && !image(it.asset)) {
    await new Promise(ok => { if (image(it.asset, ok)) ok(); setTimeout(ok, 5000); });
  }
}

// ---------- drawing ----------
/** Imported lines can be dashed (1) or dotted (2). */
export const dashes = s => s.dash === 2 ? [0.01, s.w * 2.2] : [s.w * 3, s.w * 3];
export function drawStroke(g, s, opts = {}) {
  g.lineJoin = 'round'; g.strokeStyle = s.c;
  g.lineCap = s.tool === 'tape' ? 'butt' : 'round';
  const base = g.globalAlpha;
  if (s.tool === 'hl') g.globalAlpha = base * (s.a || 0.35);
  if (s.tool === 'tape' && opts.revealed?.has(s.id)) g.globalAlpha = base * 0.15;
  if (s.fill) { g.fillStyle = s.fill; g.beginPath(); for (let i = 0; i < s.p.length; i += 3) g[i ? 'lineTo' : 'moveTo'](s.p[i], s.p[i + 1]); if (s.fa) g.globalAlpha = base * s.fa; g.fill(); if (s.fa) g.globalAlpha = base; }
  if (s.dash) g.setLineDash(dashes(s));
  if (s.w) for (const r of runs(s)) {
    g.lineWidth = r.w; g.beginPath(); g.moveTo(r.x, r.y);
    for (let i = 0; i < r.q.length; i += 4) g.quadraticCurveTo(r.q[i], r.q[i + 1], r.q[i + 2], r.q[i + 3]);
    g.stroke();
  }
  if (s.dash) g.setLineDash([]);
  g.globalAlpha = base;
}
export function drawItem(g, it, opts = {}) {
  if (it.r) { const h = it.t === 't' ? layout(it).h : it.h, cx = it.x + it.w / 2, cy = it.y + h / 2; g.save(); g.translate(cx, cy); g.rotate(it.r); g.translate(-cx, -cy); drawItem(g, { ...it, r: 0 }, opts); g.restore(); return; }
  if (it.t === 's') drawStroke(g, it, opts);
  else if (it.t === 't') {
    g.textBaseline = 'alphabetic';
    for (const l of layout(it).lines) for (const s of l.segs) { g.fillStyle = s.c; g.font = css(s); g.fillText(s.text, s.x, l.y); if (s.u) g.fillRect(s.x, l.y + s.size * 0.1, s.w, Math.max(0.5, s.size * 0.06)); }
  } else if (it.t === 'i') {
    const img = image(it.asset, opts.onImage);
    if (img) g.drawImage(img, it.x, it.y, it.w, it.h);
    else { g.fillStyle = '#8883'; g.fillRect(it.x, it.y, it.w, it.h); }
  }
}
const rank = it => it.t === 'i' ? 0 : it.tool === 'hl' ? 1 : it.tool === 'tape' ? 3 : 2;
/** Items in paint order: by layer, then images, highlighter, ink, tape. */
export function ordered(items, layers, showHidden) {
  const idx = new Map(layers.map((l, i) => [l.id, i]));
  return items.filter(i => showHidden || !layers[idx.get(i.l) ?? 0]?.hidden)
    .map(i => [i, (idx.get(i.l) ?? 0) * 4 + rank(i)]).sort((a, b) => a[1] - b[1]).map(a => a[0]);
}
const hits = (b, r) => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y;
export function drawItems(g, items, layers, opts = {}) {
  for (const it of ordered(items, layers)) {
    if (opts.skip?.has(it.id) || (opts.region && !hits(bounds(it), opts.region))) continue;
    // During audio playback, ink written later than the current moment is faint.
    g.globalAlpha = opts.play && it.z > opts.play.now && it.z <= opts.play.end ? 0.15 : 1;
    drawItem(g, it, opts);
  }
  g.globalAlpha = 1;
}

/** Page ruling, as plain geometry shared by the screen and the PDF. */
export function ruling(p) {
  const lines = [], dots = [], dark = p.paper === 'dark', c = dark ? '#43474f' : '#c9d6e8', red = dark ? '#7a4a4a' : '#eab0b0';
  const step = ['lined', 'full', 'cornell'].includes(p.tpl) ? 24 : 18, { w, h } = p;
  if (p.tpl === 'lined') for (let y = 72; y < h - 20; y += step) lines.push([0, y, w, y, c]); // space for a heading
  if (p.tpl === 'full') for (let y = step; y < h - 6; y += step) lines.push([0, y, w, y, c]);
  if (p.tpl === 'grid') { for (let y = step; y < h; y += step) lines.push([0, y, w, y, c]); for (let x = step; x < w; x += step) lines.push([x, 0, x, h, c]); }
  if (p.tpl === 'dotted') for (let y = step; y < h; y += step) for (let x = step; x < w; x += step) dots.push([x, y]);
  if (p.tpl === 'cornell') {
    for (let y = 96; y < h - 150; y += step) lines.push([170, y, w, y, c]);
    lines.push([170, 72, 170, h - 144, red], [0, 72, w, 72, red], [0, h - 144, w, h - 144, red]);
  }
  return { paper: PAPER[p.paper] || '#ffffff', lines, dots, dot: dark ? '#5a5f69' : '#a9b8cc' };
}
export function drawPaper(g, p) {
  const r = ruling(p);
  g.fillStyle = r.paper; g.fillRect(0, 0, p.w, p.h); g.lineWidth = 0.75; g.lineCap = 'butt';
  for (const [x1, y1, x2, y2, c] of r.lines) { g.strokeStyle = c; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }
  g.fillStyle = r.dot; for (const [x, y] of r.dots) g.fillRect(x - 0.7, y - 0.7, 1.4, 1.4);
}

// ---------- hit testing ----------
export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
export function touches(s, x, y, r) {
  const b = bounds(s), p = s.p, m = r + s.w / 2;
  if (x < b.x - r || x > b.x + b.w + r || y < b.y - r || y > b.y + b.h + r) return false;
  if (p.length === 3) return Math.hypot(p[0] - x, p[1] - y) <= m;
  for (let i = 3; i < p.length; i += 3) if (segDist(x, y, p[i - 3], p[i - 2], p[i], p[i + 1]) <= m) return true;
  return false;
}
/** Cut a circle out of a stroke. Returns the pieces left, or null if untouched. */
export function cut(s, x, y, r, makeId) {
  if (!touches(s, x, y, r)) return null;
  const pts = [], p = s.p, gap = Math.max(0.5, r / 3), reach = r + s.w / 2;
  for (let i = 0; i < p.length; i += 3) {
    if (i) {
      const n = Math.ceil(Math.hypot(p[i] - p[i - 3], p[i + 1] - p[i - 2]) / gap);
      for (let k = 1; k < n; k++) pts.push([0, 1, 2].map(j => p[i - 3 + j] + (p[i + j] - p[i - 3 + j]) * k / n));
    }
    pts.push([p[i], p[i + 1], p[i + 2]]);
  }
  const parts = []; let cur = null;
  for (const q of pts) {
    if (Math.hypot(q[0] - x, q[1] - y) <= reach) cur = null;
    else { if (!cur) parts.push(cur = []); cur.push(...q.map(v => Math.round(v * 100) / 100)); }
  }
  return parts.filter(a => a.length > 3).map(a => ({ ...s, id: makeId(), p: a }));
}
export function inside(poly, x, y) {
  let on = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) on = !on;
  }
  return on;
}
export function inLasso(it, poly) {
  if (it.t !== 's') { const b = bounds(it); return inside(poly, b.x + b.w / 2, b.y + b.h / 2); }
  let n = 0; const total = it.p.length / 3;
  for (let i = 0; i < it.p.length; i += 3) if (inside(poly, it.p[i], it.p[i + 1])) n++;
  return n / total > 0.5;
}
export function transform(it, f) {
  const r = v => Math.round(v * 100) / 100;
  if (it.t === 's') return { ...it, w: r(it.w * f.s), p: it.p.map((v, i) => i % 3 === 2 ? v : r(i % 3 ? v * f.s + f.y : v * f.s + f.x)) };
  const o = { ...it, x: r(it.x * f.s + f.x), y: r(it.y * f.s + f.y), w: r(it.w * f.s) };
  if (it.t === 't') o.size = r(it.size * f.s); else o.h = r(it.h * f.s);
  return o;
}

// ---------- scribble to delete ----------
function hull(pts) {
  const ps = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]), turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = list => { const out = []; for (const p of list) { while (out.length > 1 && turn(out.at(-2), out.at(-1), p) <= 0) out.pop(); out.push(p); } out.pop(); return out; };
  return [...half(ps), ...half(ps.reverse())];
}
/** If a stroke is a back-and-forth scribble, return the path it took and the outline of the area it covers. */
export function scribble(flat) {
  const pts = []; for (let i = 0; i < flat.length; i += 3) pts.push([flat[i], flat[i + 1]]);
  if (pts.length < 12) return null;
  let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  // Real scratches are uneven, so short sweeps count too. Marks the size of a letter must be clearer, or an m or a w would pass.
  const b = bounds({ t: 's', p: flat, w: 0 }), word = Math.max(b.w, b.h) >= 36, [least, part, ratio] = word ? [4, 0.25, 2.5] : [6, 0.4, 3.5];
  for (let a = 0; a < 8; a++) { // look for repeated sweeps in any direction
    const c = Math.cos(a * Math.PI / 8), s = Math.sin(a * Math.PI / 8), v = pts.map(([x, y]) => x * c + y * s), lo = Math.min(...v), hi = Math.max(...v), size = hi - lo;
    if (size < 12 || len < size * ratio) continue;
    const turn = size * part;
    let sweeps = 0, dir = 0, peak = v[0];
    for (const x of v) {
      if (dir >= 0 && x > peak || dir <= 0 && x < peak) { if (!dir && Math.abs(x - v[0]) > turn) { dir = Math.sign(x - v[0]); sweeps++; } if (dir || !sweeps) peak = dir ? x : peak; }
      else if (dir && Math.abs(x - peak) > turn) { dir = -dir; peak = x; sweeps++; }
    }
    if (sweeps >= least) return { path: pts, hull: hull(pts) };
  }
  return null;
}
const NEAR = 7; // a flat scratch through a word also counts for the parts of letters just above and below it
/** Writing and typed text that a scribble goes over. Pictures and tape are left alone. */
export function covered(items, { path, hull }) {
  const xs = path.map(p => p[0]), ys = path.map(p => p[1]), x0 = Math.min(...xs) - NEAR, x1 = Math.max(...xs) + NEAR, y0 = Math.min(...ys) - NEAR, y1 = Math.max(...ys) + NEAR;
  const hit = (x, y) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    if (hull.length > 2 && inside(hull, x, y)) return true;
    for (let i = 1; i < path.length; i++) if (segDist(x, y, ...path[i - 1], ...path[i]) <= NEAR) return true;
    return false;
  };
  return items.filter(it => {
    if (it.t === 'i' || it.tool === 'tape') return false;
    const b = bounds(it); if (b.x > x1 || b.x + b.w < x0 || b.y > y1 || b.y + b.h < y0) return false;
    let n = 0, all = 0; const test = (x, y) => { all++; if (hit(x, y)) n++; };
    if (it.t === 's') for (let i = 0; i < it.p.length; i += 3) test(it.p[i], it.p[i + 1]);
    else for (let i = 0; i <= 8; i++) for (let j = 0; j <= 2; j++) test(b.x + b.w * i / 8, b.y + b.h * (j + 1) / 4);
    return n / all >= 0.5;
  });
}

// ---------- shape snapping ----------
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  let best = 0, at = 0; const a = pts[0], b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) { const d = segDist(...pts[i], ...a, ...b); if (d > best) { best = d; at = i; } }
  return best > eps ? [...simplify(pts.slice(0, at + 1), eps).slice(0, -1), ...simplify(pts.slice(at), eps)] : [a, b];
}
/** Recognise a hand-drawn line, ellipse, triangle, rectangle or polyline. */
export function recognise(flat) {
  const pts = []; for (let i = 0; i < flat.length; i += 3) pts.push([flat[i], flat[i + 1]]);
  if (pts.length < 3) return null;
  let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (len < 20) return null;
  const a = pts[0], b = pts[pts.length - 1], xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const done = ps => ps.flatMap(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100, 1]);
  const gap = Math.hypot(a[0] - b[0], a[1] - b[1]), diag = Math.hypot(x1 - x0, y1 - y0);
  if (Math.max(...pts.map(p => segDist(...p, ...a, ...b))) < 0.07 * len && gap > 0.8 * len) return done([a, b]);
  if (gap < 0.25 * diag) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2 || 1, ry = (y1 - y0) / 2 || 1;
    const err = pts.reduce((s, [x, y]) => s + Math.abs(Math.hypot((x - cx) / rx, (y - cy) / ry) - 1), 0) / pts.length;
    if (err < 0.07) {
      const round = Math.abs(rx - ry) < 0.12 * Math.max(rx, ry), r = (rx + ry) / 2;
      return done(Array.from({ length: 65 }, (_, i) => { const t = i / 64 * 2 * Math.PI; return [cx + (round ? r : rx) * Math.cos(t), cy + (round ? r : ry) * Math.sin(t)]; }));
    }
    // Start from the point farthest from the centre, which is always a corner.
    let far = 0; pts.forEach((p, i) => { if (Math.hypot(p[0] - cx, p[1] - cy) > Math.hypot(pts[far][0] - cx, pts[far][1] - cy)) far = i; });
    const loop = [...pts.slice(far), ...pts.slice(0, far + 1)], c = simplify(loop, 0.09 * diag);
    if (c.length === 5) {
      const square = c.slice(1).every((p, i) => Math.min(Math.abs(p[0] - c[i][0]), Math.abs(p[1] - c[i][1])) < 0.14 * diag);
      return done(square ? [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] : c);
    }
    return c.length === 4 ? done(c) : null;
  }
  const c = simplify(pts, 0.06 * diag);
  return c.length <= 5 ? done(c) : null;
}
