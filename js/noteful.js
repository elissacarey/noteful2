// Reads exports from the Noteful app: single .noteful files, or the .zip of a whole library.
// Everything happens on this device. Ids come from the export, so importing twice adds nothing twice.
import * as Store from './store.js';
import { uid } from './merge.js';
import { readPdf } from './pdf.js';
import { layout } from './ink.js';

const r2 = v => Math.round(v * 100) / 100, latin = new TextDecoder('latin1'), utf = new TextDecoder();
const unix = us => us / 1000 + 978307200000; // Noteful counts microseconds from 2001
const hex = (c = []) => '#' + [0, 1, 2].map(i => Math.max(0, Math.min(255, Math.round((c[i] || 0) * 255))).toString(16).padStart(2, '0')).join('');

// ---------- zip ----------
export async function readZip(blob) {
  const tail = new DataView(await blob.slice(Math.max(0, blob.size - 66000)).arrayBuffer());
  let e = tail.byteLength - 22; while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('This is not a complete zip file');
  const size = tail.getUint32(e + 12, true), at = tail.getUint32(e + 16, true);
  if (at === 0xffffffff) throw new Error('This zip file is too large. Export fewer folders at a time');
  const dv = new DataView(await blob.slice(at, at + size).arrayBuffer()), files = new Map();
  for (let p = 0; p + 46 <= dv.byteLength && dv.getUint32(p, true) === 0x02014b50;) {
    const n = dv.getUint16(p + 28, true), skip = dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    const name = utf.decode(new Uint8Array(dv.buffer, p + 46, n)).normalize('NFC');
    const f = { method: dv.getUint16(p + 10, true), packed: dv.getUint32(p + 20, true), at: dv.getUint32(p + 42, true) };
    if (!name.endsWith('/')) files.set(name, async () => {
      const head = new DataView(await blob.slice(f.at, f.at + 30).arrayBuffer());
      const from = f.at + 30 + head.getUint16(26, true) + head.getUint16(28, true), data = blob.slice(from, from + f.packed);
      if (f.method === 0) return data.arrayBuffer();
      if (f.method === 8) return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      throw new Error('This zip file uses an unknown compression');
    });
    p += 46 + n + skip;
  }
  return files;
}

// ---------- Noteful's tagged records ----------
/** Read a record as { tag: value }. Repeated values become arrays. */
function record(dv, at, end) {
  let p = at; const out = {};
  const need = n => { if (p + n > end) throw new Error('This note file is damaged or incomplete'); };
  const u32 = () => { need(4); p += 4; return dv.getUint32(p - 4); };
  const f64 = () => { need(8); p += 8; return dv.getFloat64(p - 8); };
  const one = t => {
    switch (t) {
      case 1: need(1); return dv.getUint8(p++);
      case 2: need(8); p += 8; return Number(dv.getBigInt64(p - 8));
      case 3: need(4); p += 4; return dv.getFloat32(p - 4);
      case 4: case 32: return f64();
      case 5: { const n = u32(); need(n); p += n; return utf.decode(new Uint8Array(dv.buffer, p - n, n)); }
      case 6: { const n = u32(); need(n); p += n; return { at: p - n, end: p }; }
      case 7: { const n = u32(); need(n); p += n; return record(dv, p - n, p); }
      case 17: need(2); p += 2; return dv.getUint16(p - 2);
      case 18: return u32();
      case 19: need(8); p += 8; return 0;
      case 20: need(4); p += 4; return dv.getInt32(p - 4);
      case 33: return [f64(), f64()];
      case 35: return [f64(), f64(), f64(), f64()];
      default: throw new Error('This note was made by a newer version of Noteful');
    }
  };
  while (p < end) {
    need(4); const tag = dv.getUint16(p), flags = dv.getUint8(p + 2), t = dv.getUint8(p + 3); p += 4;
    if (flags & 4) { const n = u32(), a = []; for (let i = 0; i < n; i++) a.push(one(t)); out[tag] = a; } else out[tag] = one(t);
    if (flags & 8) { need(8); p += 8; } // when this value last changed
  }
  return out;
}

/** Strokes: { id, color, style, w, layer, z, x:[], y:[], f:[], cut } in page units. */
function readInk(dv, { at, end }) {
  const out = []; let p = at, color = '#000000', style = 0;
  while (p < end) {
    const op = dv.getUint16(p);
    if (op === 0xf102) { color = hex([0, 1, 2].map(i => dv.getFloat64(p + 2 + i * 8))); style = dv.getUint16(p + 34); p += 44; continue; }
    if (op !== 0xf101) throw new Error('This note has ink in a format that is not known');
    const flags = dv.getUint16(p + 10), more = flags & 16 ? 8 : 0; if (flags & ~19) throw new Error('This note has ink in a format that is not known');
    const n = Number(dv.getBigUint64(p + 48 + more)), w = dv.getFloat64(p + 40 + more), dims = flags & 1 ? 3 : 2;
    const s = { id: dv.getBigUint64(p + 2).toString(16).padStart(16, '0'), color, style, w, pressed: !!(flags & 1), layer: dv.getUint32(p + 36), z: unix(Number(dv.getBigInt64(p + 20))), v: [[], [], []] };
    p += 56 + more;
    if (flags & 2) { // parts removed with the eraser: two numbers for each segment
      const m = Number(dv.getBigUint64(p)); p += 8; if (m > 1e7) throw new Error('This note file is damaged or incomplete');
      s.cut = []; for (let i = 0; i < m; i++) s.cut.push([dv.getFloat32(p + i * 8), dv.getFloat32(p + i * 8 + 4)]); p += m * 8;
    }
    if (n > 1e7) throw new Error('This note file is damaged or incomplete');
    if (n <= 4) for (let i = 0; i < n; i++) for (let d = 0; d < dims; d++, p += 4) s.v[d].push(dv.getFloat32(p));
    else { // 16-bit positions inside the stroke's own box
      const lo = [], range = []; for (let d = 0; d < dims; d++, p += 8) { lo.push(dv.getFloat32(p)); range.push(dv.getFloat32(p + 4)); }
      for (let i = 0; i < n; i++) for (let d = 0; d < dims; d++, p += 2) s.v[d].push(lo[d] + dv.getUint16(p) / 65535 * range[d]);
    }
    if (n) out.push(s);
  }
  if (p !== end) throw new Error('This note file is damaged or incomplete');
  return out;
}

/** The pieces of a partly erased stroke that are still visible. */
function pieces([xs, ys, fs], cut) {
  const pts = xs.map((x, i) => [x, ys[i], fs[i] ?? 1]);
  if (!cut) return [pts];
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t), out = []; let cur = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = cut[i] || [0, 0]; let from = 0, to = 1;
    if (a || b) { if (a > b) to = b; else { from = a; to = b < 1 ? Math.max(a, b) : 1; } }
    if (to - from < 0.001) { cur = null; continue; }
    if (!cur || from > 0) out.push(cur = [mix(pts[i], pts[i + 1], from)]);
    cur.push(mix(pts[i], pts[i + 1], to)); if (to < 1) cur = null;
  }
  return out;
}
/** Drop samples closer together than anyone can see. They make up most of a stroke's size. */
function thin(pts, k) {
  const out = [pts[0]], gap = 0.75 / k;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out.at(-1), q = pts[i], d = Math.hypot(q[0] - a[0], q[1] - a[1]);
    if (d < gap * 0.25) continue;
    const n = pts[i + 1], turn = Math.abs((q[0] - a[0]) * (n[1] - q[1]) - (q[1] - a[1]) * (n[0] - q[0])) / (d * Math.hypot(n[0] - q[0], n[1] - q[1]) || 1);
    if (d >= gap || turn > 0.5) out.push(q);
  }
  if (pts.length > 1) out.push(pts.at(-1));
  return out;
}
function inkItems(s, layer, k, ox, oy) {
  const list = pieces(s.v, s.cut);
  return list.map((pts, i) => {
    let len = 0; for (let j = 1; j < pts.length; j++) len += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]);
    const straight = !s.pressed && pts.length > 1 && len / (pts.length - 1) * k > 9, use = straight ? pts : thin(pts, k);
    const it = { id: list.length > 1 ? `${s.id}x${i}` : s.id, t: 's', tool: s.style === 1 ? 'hl' : s.style === 2 ? 'pencil' : 'pen', c: s.color, w: r2(s.w * 2 * k), l: layer(s.layer), z: s.z, u: 1,
      p: use.flatMap(q => [r2(q[0] * k + ox), r2(q[1] * k + oy), s.pressed ? r2(q[2] / (s.w || 1)) : 1]) };
    if (it.tool === 'hl') it.a = 0.5; if (straight) it.sh = 1; return it;
  });
}

// ---------- shapes, text and pictures ----------
const arc = (cx, cy, rx, ry, a, b, n = 24) => Array.from({ length: n + 1 }, (_, i) => { const t = a + (b - a) * i / n; return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)]; });
const poly = (n, turn = -Math.PI / 2, inner) => { // a regular polygon or star that fills the unit square
  const ps = Array.from({ length: inner ? n * 2 : n }, (_, i) => { const t = turn + i * Math.PI * 2 / (inner ? n * 2 : n), r = inner && i % 2 ? inner : 1; return [Math.cos(t) * r, Math.sin(t) * r]; });
  return ps.map(([x, y]) => [0.5 + x / 2, 0.5 + y / 2]);
};
const SHAPES = {
  5: () => [[0.5, 0], [1, 1], [0, 1]], 8: () => [[0, 0.3], [0.65, 0.3], [0.65, 0], [1, 0.5], [0.65, 1], [0.65, 0.7], [0, 0.7]],
  9: () => [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]], 15: () => poly(5, -Math.PI / 2, 0.42),
};
function shapePaths(type, a, w, h) {
  const scale = ps => ps.map(([x, y]) => [x * w, y * h]);
  if (a[13]) { // a drawn path: numbers plus move, line, curve and close commands
    const v = a[13][1], out = []; let i = 0, cur = null; const pt = () => [v[i++], v[i++]];
    for (const op of a[13][2]) {
      if (op === 0) out.push(cur = [pt()]);
      else if (op === 4) cur?.push([...cur[0]]);
      else if (op === 1) cur?.push(pt());
      else if (op === 2 || op === 3) {
        const s = cur.at(-1), c = Array.from({ length: op }, pt);
        for (let n = 1; n <= 24; n++) { const t = n / 24, m = 1 - t; cur.push([0, 1].map(d => op === 3 ? m ** 3 * s[d] + 3 * m * m * t * c[0][d] + 3 * m * t * t * c[1][d] + t ** 3 * c[2][d] : m * m * s[d] + 2 * m * t * c[0][d] + t * t * c[1][d])); }
      }
    }
    const W = a[2][0] || 1, H = a[2][1] || 1; return out.map(l => l.map(([x, y]) => [x / W * w || 0, y / H * h || 0]));
  }
  if (type === 6) return [arc(w / 2, h / 2, w / 2, h / 2, 0, Math.PI * 2, 64)];
  if (SHAPES[type]) { const ps = scale(SHAPES[type]()); return [[...ps, ps[0]]]; }
  const r = type === 4 || type === 3 ? Math.min(a[20] || 0, w / 2, h / 2) : 0, q = Math.PI / 2;
  const ps = r > 0.5 ? [...arc(w - r, r, r, r, -q, 0, 8), ...arc(w - r, h - r, r, r, 0, q, 8), ...arc(r, h - r, r, r, q, 2 * q, 8), ...arc(r, r, r, r, 2 * q, 3 * q, 8)] : [[0, 0], [w, 0], [w, h], [0, h]];
  return [[...ps, ps[0]]];
}
/** A text box's shared style lists, unpacked into one style for each run. */
function textRuns(t) {
  const at = {}, next = k => t[k]?.[at[k] = (at[k] ?? -1) + 1], runs = []; let c = 0;
  t[2].forEach((text, i) => {
    const r = { ...runs.at(-1), text }; // a run lists only what changed
    for (let j = 0; j < t[3][i]; j++) {
      const code = t[4][c++];
      if (code === 10) r.size = next(10);
      else if (code === 1 || code === 13 || code === 14) { const f = next(5); if (code !== 14) { r.family = f.replace(/-.*/, ''); r.b = /bold/i.test(f) ? 1 : 0; r.i = /oblique|italic/i.test(f) ? 1 : 0; } }
      else if (code === 2) r.b = next(6) ? 1 : 0; else if (code === 3) r.i = next(6) ? 1 : 0;
      else if (code === 4) r.u = next(8) ? 1 : 0; else if (code === 5 || code === 11 || code === 12) next(8);
      else if (code === 6) r.c = hex(next(7)?.[0]); else if (code === 7 || code === 8) next(7);
      else if (code === 9) { r.list = (next(9)?.[1] || []).map(l => l[1]); }
    }
    runs.push(r);
  });
  // List markers are a style in Noteful. Here they become part of the text.
  const out = [], count = []; let fresh = true;
  for (const r of runs) {
    if (!r.list?.length) { if (r.text) { out.push(r); fresh = r.text.endsWith('\n'); } if (r.list) count.length = 0; continue; }
    const deep = r.list.length; count.length = Math.min(count.length, deep); let text = '';
    r.text.split('\n').forEach((line, i, all) => {
      if (fresh && line) { count[deep - 1] = (count[deep - 1] || 0) + 1; text += '\t'.repeat(deep) + (r.list[0] === 2 ? `${count[deep - 1]}. ` : deep % 2 ? '\u2022 ' : '\u25e6 '); }
      text += line; if (i < all.length - 1) { text += '\n'; fresh = true; } else fresh = fresh && !line;
    });
    out.push({ ...r, text });
  }
  return out;
}
function textItem(base, a, box, k) {
  const runs = textRuns(a[4]); if (!runs.length) return null; const text = runs.map(r => r.text).join(''); if (!text.trim()) return null;
  const grow = a[2][0] ? box[2] / a[2][0] : 1, main = runs.reduce((m, r) => r.text.length > m.text.length ? r : m, runs[0]), size = (main.size || 16) * grow * k;
  const rs = runs.filter(r => r.text).map(r => {
    const o = { n: r.text.length }; if (r.size && Math.abs(r.size / main.size - 1) > 0.01) o.s = Math.round(r.size / main.size * 1000) / 1000;
    if ((r.c || '#000000') !== (main.c || '#000000')) o.c = r.c || '#000000'; for (const f of ['b', 'i', 'u']) if (r[f]) o[f] = 1;
    if (r.family && !/^helvetica/i.test(r.family)) o.f = r.family; return o;
  });
  const pad = 8 * grow * k, gap = 5 * grow * k;
  const it = { ...base, t: 't', x: r2(base.x + gap), y: r2(base.y + pad), w: r2(Math.max(10, box[2] * k - gap * 2)), text, size: r2(size), c: main.c || '#000000', bold: false, lh: 1.15 };
  if (rs.length > 1 || Object.keys(rs[0]).length > 1) { if (rs.length === 1 && rs[0].b && Object.keys(rs[0]).length === 2) it.bold = true; else it.rs = rs; }
  if (text.includes('\t')) it.li = r2(66 * grow * k);
  const fit = layout({ ...it }), n = fit.lines.length; // the space Noteful leaves between lines, from the height of its box
  if (n > 1) it.lh = Math.round((1.15 + Math.max(0, Math.min(1, (box[3] * k - pad * 2 - fit.h) / (n - 1) / size))) * 100) / 100;
  return it;
}

const isHeic = b => latin.decode(b.subarray(4, 8)) === 'ftyp' && /hei|mif1|msf1/.test(latin.decode(b.subarray(8, 12)));
const typeOf = b => b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : latin.decode(b.subarray(0, 4)) === '%PDF' ? 'application/pdf' : isHeic(b) ? 'image/heic' : latin.decode(b.subarray(4, 8)) === 'ftyp' ? 'audio/mp4' : '';
/** Photos become JPEG, crops are applied. Files that need neither are kept byte for byte. */
async function picture(bytes, crop) {
  const type = typeOf(bytes); if (!type.startsWith('image/')) throw new Error('unknown picture format');
  if (type !== 'image/heic' && !crop) return { buf: bytes.slice().buffer, type };
  const img = new Image(), url = URL.createObjectURL(new Blob([bytes], { type })); img.src = url;
  try {
    // A browser that cannot show this format keeps the original, so no picture is ever lost.
    try { await img.decode(); } catch (e) { if (crop && type !== 'image/heic') throw e; return { buf: bytes.slice().buffer, type }; }
    const W = img.naturalWidth, H = img.naturalHeight, all = crop?.flat() || [[0, 0], [1, 1]], xs = all.map(p => p[0] * W), ys = all.map(p => p[1] * H);
    const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(1, Math.max(...xs) - x), h = Math.max(1, Math.max(...ys) - y), s = Math.min(1, 2600 / Math.max(w, h));
    const c = document.createElement('canvas'), g = c.getContext('2d'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s)); g.scale(c.width / w, c.height / h); g.translate(-x, -y);
    const box = !crop || crop.length === 1 && crop[0].length <= 5 && crop[0].every(p => [x, x + w].some(v => Math.abs(p[0] * W - v) < 1) && [y, y + h].some(v => Math.abs(p[1] * H - v) < 1));
    if (!box) { g.beginPath(); for (const line of crop) line.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0] * W, p[1] * H)); g.clip('evenodd'); }
    g.drawImage(img, 0, 0); const to = box && type !== 'image/png' ? 'image/jpeg' : 'image/png', blob = await new Promise(ok => c.toBlob(ok, to, 0.9)); c.width = 0;
    return { buf: await blob.arrayBuffer(), type: to };
  } finally { URL.revokeObjectURL(url); }
}

// ---------- one note ----------
/** Turn a .noteful file into { note, pages, lost } and store its files. */
/** Pages and layers are stored in any order. Their place comes from a text key, compared character by character. */
const inPlace = (list, key) => [...(list || [])].sort((a, b) => a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

async function convert(buf) {
  const dv = new DataView(buf), end = buf.byteLength;
  if (end < 40 || dv.getUint32(0) !== 0xaabbccde || dv.getUint32(end - 16) !== 0xaabbccde) throw new Error('This is not a complete Noteful file');
  const at = dv.getUint32(end - 8), index = record(dv, at, at + dv.getUint32(end - 4)), parts = new Map();
  index[10].forEach((id, i) => parts.set(id, [index[11][i], index[12][i]]));
  const read = id => { const p = parts.get(id); return p && record(dv, p[0], p[0] + p[1]); }, bytes = id => { const p = parts.get(id); return p && new Uint8Array(buf, p[0], p[1]); };
  const other = new Set([...(index[3] || []), ...(index[4] || [])]);
  const meta = read([...parts.keys()].find(id => parts.get(id)[0] === 4)), doc = read([...parts.keys()].find(id => parts.get(id)[0] !== 4 && !other.has(id)));
  const layers = inPlace(doc[3]?.[0], 3).map(l => ({ id: l[2] ? 'l' + l[2].toString(16) : 'base', name: l[1] || 'Layer', ...(l[4] && { hidden: true }) }));
  if (!layers.length) layers.push({ id: 'base', name: 'Layer 1' });
  const known = new Set(layers.map(l => l.id)), layer = n => { const id = n ? 'l' + n.toString(16) : 'base'; return known.has(id) ? id : layers[0].id; };
  const names = new Map(); for (const o of inPlace(doc[5]?.[0], 5)) if (o[4]?.trim()) names.set(o[2], [...(names.get(o[2]) || []), o[4].trim()]);
  const marks = new Set((doc[4]?.[0] || []).map(m => m[2])), assets = new Set(), lost = [], pages = [], pdfs = new Map(), stored = new Map();
  const keep = async (b, type) => { const id = await Store.addAsset(b, type); assets.add(id); return id; };
  const pdf = id => { if (!pdfs.has(id)) pdfs.set(id, (async () => { const b = bytes(id); if (!b || typeOf(b) !== 'application/pdf') throw new Error('missing'); const copy = b.slice().buffer; return { asset: await keep(copy, 'application/pdf'), doc: await readPdf(copy) }; })()); return pdfs.get(id); };
  const image = (id, crop) => { const key = id + JSON.stringify(crop || ''); if (!stored.has(key)) stored.set(key, (async () => { const b = bytes(id); if (!b) throw new Error('missing'); const p = await picture(b, crop); return keep(p.buf, p.type); })()); return stored.get(key); };

  try {
    for (const p of inPlace(doc[2]?.[0], 5)) {
      const paper = p[4], [W, H] = paper[1], page = Store.newPage({ id: p[1].slice(0, 16).toLowerCase(), tpl: 'blank', bm: !!p[9] || marks.has(p[1]), mu: 1, ...(names.has(p[1]) && { ot: names.get(p[1]).join(' / ') }) });
      let k = 0.75, ox = 0, oy = 0; const n = pages.length + 1;
      try {
        const isPdf = paper[0] === 1, src = await pdf(isPdf ? paper[4] : paper[3]), no = (isPdf ? paper[3] : 0) + 1, v = await src.doc.page(no, isPdf), box = paper[10];
        // Page units are PDF points, so the original page stays exactly as it was.
        k = v.w / (box ? box[2] : W); page.bg = { asset: src.asset, page: no }; if (isPdf) page.txt = v.text;
        if (box) page.bg.r = [r2((box[0]) * k), r2(box[1] * k), v.w, v.h];
        else if (Math.abs(v.h - H * k) > 1.5) page.bg.r = [0, 0, v.w, v.h];
      } catch (e) { if (paper[0] === 1) lost.push(`the PDF behind page ${n}`); delete page.bg; }
      page.w = r2(W * k); page.h = r2(H * k);
      const body = p[2]?.[0] && read(p[2][0]);
      if (body) {
        for (const s of readInk(dv, body[2])) page.items.push(...inkItems(s, layer, k, ox, oy));
        for (const o of body[5]?.[0] || []) {
          const a = o[6], [cx, cy, w, h, turn] = o[2][1], x = cx - w / 2, y = cy - h / 2, base = { id: o[1].slice(0, 16).toLowerCase(), l: layer(o[4]), z: unix(o[5]), u: 1, x: r2(x * k), y: r2(y * k) };
          if (Math.abs(turn) > 0.004 && (a[1] === 1 || a[1] === 2 || a[1] === 19)) base.r = Math.round(turn * 1e4) / 1e4;
          try {
            if (a[1] === 1) {
              const crop = a[12] && shapePaths(1, { 13: a[12], 2: a[2] }, 1, 1);
              page.items.push({ ...base, t: 'i', asset: await image(a[10], crop), w: r2(w * k), h: r2(h * k) });
            } else if (a[1] === 2 || a[1] === 19) { const t = textItem(base, a, o[2][1], k); if (t) page.items.push(t); }
            if (a[1] !== 1 && (a[1] !== 2 || a[5] || a[7])) {
              const c = Math.cos(turn), s = Math.sin(turn), tint = a[5]?.[1]?.[0], clear = tint ? a[5][2] === 1 ? a[5][3] ?? 1 : tint[3] ?? 1 : 0, fill = clear > 0 ? hex(tint) : null, edge = a[7]?.[2] > 0 && (a[7][7]?.[0] || tint), line = edge && edge[3] !== 0 ? edge : null, dash = a[7]?.[3]?.[0];
              if (line || fill) shapePaths(a[1], a, w, h).forEach((ps, i) => page.items.push({ id: base.id + (i || (a[1] === 2 || a[1] === 19 ? 'b' : '')), t: 's', tool: o[9] === 1 ? 'hl' : 'pen', sh: 1, l: base.l, z: a[1] === 2 ? base.z - 0.001 : base.z, u: 1, ...(o[9] === 1 && { a: 0.5 }), c: hex(line || tint), w: line ? r2((a[7][2] || 0) * k) : 0, ...(fill && { fill }), ...(clear > 0 && clear < 1 && { fa: r2(clear) }), ...(dash && { dash }),
                p: ps.flatMap(([px, py]) => { const dx = px - w / 2, dy = py - h / 2; return [r2((x + w / 2 + dx * c - dy * s) * k), r2((y + h / 2 + dx * s + dy * c) * k), 1]; }) }));
            }
          } catch (e) { lost.push(`${a[1] === 1 ? 'a picture' : 'an object'} on page ${n}`); }
        }
        page.items.sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
      }
      pages.push(page);
    }
  } finally { for (const p of pdfs.values()) p.then(x => x.doc.close(), () => {}); }
  const recordings = [];
  for (const r of doc[7]?.[0] || []) { const b = bytes(r[4]) || bytes(r[3]); if (b) recordings.push({ id: r[1].slice(0, 16).toLowerCase(), asset: await keep(b.slice().buffer, 'audio/mp4'), start: unix(r[5]), dur: r[6], ...(r[2] && { name: r[2] }) }); else lost.push('a recording'); }
  return { pages, lost, note: { title: meta[3] || 'Untitled', created: Math.round((meta[12] || meta[5]) * 1000 + 978307200000), stamp: Math.round(meta[5] * 1000 + 978307200000), layers, recordings, assets: [...assets] } };
}

async function importOne(buf, id, folder, title) {
  const have = Store.notes.get(id); if (have && !have.deleted) return { skipped: true };
  const { pages, note, lost } = await convert(buf);
  if (have) { id = uid(); pages.forEach(p => { p.id = uid(); }); } // deleted here before: bring it back as a new note
  await Store.createNote({ ...note, id, folder, title: title || note.title, pages: pages.length ? pages : [Store.newPage()] }); Store.evictPages(null);
  return { lost, title: title || note.title };
}

const COLORS = ['#5b8def', '#e25c5c', '#e59a3c', '#e0c03c', '#4caf7a', '#3fb5b5', '#9a6fe0', '#e07bb0', '#7c8794'];
export const isNoteful = f => /\.(noteful|zip)$/i.test(f.name);
/** Import a file. Returns { added, skipped, folders, problems }. */
export async function importNoteful(file, parent, progress) {
  const out = { added: 0, skipped: 0, folders: 0, problems: [] };
  const one = async (get, id, folder, title) => {
    try { const r = await importOne(await get(), id, folder, title); if (r.skipped) out.skipped++; else { out.added++; if (r.lost.length) out.problems.push(`${r.title}: ${[...new Set(r.lost)].join(', ')}`); } }
    catch (e) { console.error('Import failed', e); out.problems.push(`${title}: ${e.message}`); if (e.name === 'QuotaExceededError') throw new Error('This device is out of storage'); }
  };
  if (!/\.zip$/i.test(file.name)) {
    const buf = await file.arrayBuffer(), n = new DataView(buf); const id = n.byteLength > 44 ? utf.decode(new Uint8Array(buf, 12, 16)).toLowerCase() : '';
    await one(async () => buf, /^[0-9a-f]{16}$/.test(id) ? id : uid(), parent, file.name.replace(/\.noteful$/i, '')); return out;
  }
  const files = await readZip(file), list = files.get('archive.json'); if (!list) throw new Error('This zip file is not a Noteful export');
  const items = JSON.parse(utf.decode(await list())).items, ids = new Map(), key = i => i.id.slice(0, 16).toLowerCase(), byId = new Map(items.map(i => [i.id, i]));
  const folder = async id => {
    const f = byId.get(id); if (!f) return parent; if (ids.has(id)) return ids.get(id);
    const up = await folder(f.parentId); let mine = key(f); const have = Store.folders.get(mine); if (have?.deleted) mine = uid(); ids.set(id, mine);
    if (!have || have.deleted) { out.folders++; await Store.saveFolder({ id: mine, name: f.name, parent: up, color: COLORS[f.colorIndex % COLORS.length], deleted: false }); }
    return mine;
  };
  for (const f of items.filter(i => i.isFolder)) await folder(f.id);
  const notes = items.filter(i => !i.isFolder); let n = 0;
  for (const i of notes) {
    progress?.(++n, notes.length, i.name); const get = files.get(i.relativePath.replace(/^\/+/, '').normalize('NFC'));
    if (!get) { out.problems.push(`${i.name}: missing from the export`); continue; }
    await one(get, key(i), await folder(i.parentId), i.name);
  }
  return out;
}
