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
  } else if (it.t === 't') b = { x: it.x, y: it.y, w: it.w, h: Math.max(1, wrap(it).length) * it.size * 1.3 };
  else b = { x: it.x, y: it.y, w: it.w, h: it.h };
  boxCache.set(it, b);
  return b;
}
export function unionBounds(items) {
  const bs = items.map(bounds), x = Math.min(...bs.map(b => b.x)), y = Math.min(...bs.map(b => b.y));
  return { x, y, w: Math.max(...bs.map(b => b.x + b.w)) - x, h: Math.max(...bs.map(b => b.y + b.h)) - y };
}

const measure = document.createElement('canvas').getContext('2d');
export const fontOf = it => `${it.bold ? 'bold ' : ''}${it.size}px ${FONT}`;
export function wrap(it) {
  let lines = wrapCache.get(it);
  if (lines) return lines;
  measure.font = fontOf(it); lines = [];
  const fits = s => measure.measureText(s).width <= it.w;
  for (const para of it.text.split('\n')) {
    let line = '';
    for (let word of para.split(/(?<=\s)/)) {
      if (fits((line + word).trimEnd())) { line += word; continue; }
      if (line) { lines.push(line.trimEnd()); line = ''; }
      while (!fits(word.trimEnd()) && word.length > 1) {
        let n = 1; while (n < word.length && fits(word.slice(0, n + 1))) n++;
        lines.push(word.slice(0, n)); word = word.slice(n);
      }
      line = word;
    }
    lines.push(line.trimEnd());
  }
  wrapCache.set(it, lines);
  return lines;
}

// ---------- images ----------
const images = new Map();
export function image(asset, onload) {
  const hit = images.get(asset);
  if (hit) { if (hit.img) return hit.img; if (onload) hit.wait.push(onload); return null; }
  const e = { img: null, wait: onload ? [onload] : [] };
  images.set(asset, e);
  Store.getAsset(asset).then(async a => {
    if (!a) { images.delete(asset); return; }
    const img = new Image(); img.src = URL.createObjectURL(new Blob([a.buf], { type: a.type }));
    await img.decode(); e.img = img; e.wait.forEach(f => f()); e.wait = [];
  }).catch(() => images.delete(asset));
  return null;
}
export async function loadImages(items) {
  for (const it of items) if (it.t === 'i' && !image(it.asset)) {
    await new Promise(ok => { if (image(it.asset, ok)) ok(); setTimeout(ok, 5000); });
  }
}

// ---------- drawing ----------
export function drawStroke(g, s, opts = {}) {
  g.lineJoin = 'round'; g.strokeStyle = s.c;
  g.lineCap = s.tool === 'tape' ? 'butt' : 'round';
  const base = g.globalAlpha;
  if (s.tool === 'hl') g.globalAlpha = base * 0.35;
  if (s.tool === 'tape' && opts.revealed?.has(s.id)) g.globalAlpha = base * 0.15;
  for (const r of runs(s)) {
    g.lineWidth = r.w; g.beginPath(); g.moveTo(r.x, r.y);
    for (let i = 0; i < r.q.length; i += 4) g.quadraticCurveTo(r.q[i], r.q[i + 1], r.q[i + 2], r.q[i + 3]);
    g.stroke();
  }
  g.globalAlpha = base;
}
export function drawItem(g, it, opts = {}) {
  if (it.t === 's') drawStroke(g, it, opts);
  else if (it.t === 't') {
    g.fillStyle = it.c; g.font = fontOf(it); g.textBaseline = 'alphabetic';
    wrap(it).forEach((l, i) => g.fillText(l, it.x, it.y + it.size * (1 + i * 1.3)));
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
  const step = p.tpl === 'lined' || p.tpl === 'cornell' ? 24 : 18, { w, h } = p;
  if (p.tpl === 'lined') { for (let y = 72; y < h - 20; y += step) lines.push([0, y, w, y, c]); lines.push([64, 0, 64, h, red]); }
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
