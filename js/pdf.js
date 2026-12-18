// PDF import, on-screen rendering and export.
import * as Store from './store.js';
import { runs, dashes, ruling, ordered, layout, drawItem, loadImages } from './ink.js';

let lib;
async function pdfjs() {
  if (!lib) {
    lib = await import('../vendor/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return lib;
}
async function pdflib() {
  if (!globalThis.PDFLib) await new Promise((ok, no) => {
    const s = document.createElement('script'); s.src = new URL('../vendor/pdf-lib.min.js', import.meta.url).href;
    s.onload = ok; s.onerror = () => no(new Error('Could not load the PDF writer')); document.head.append(s);
  });
  return globalThis.PDFLib;
}

const docs = new Map();
export function openPdf(asset) {
  if (docs.has(asset)) { const d = docs.get(asset); docs.delete(asset); docs.set(asset, d); return d; }
  const p = (async () => {
    const a = await Store.getAsset(asset);
    if (!a) throw new Error('The original PDF is not on this device yet');
    return (await pdfjs()).getDocument({ data: a.buf.slice(0), isEvalSupported: false }).promise;
  })();
  docs.set(asset, p); p.catch(() => docs.delete(asset));
  if (docs.size > 4) { const [k, old] = docs.entries().next().value; docs.delete(k); old.then(d => d.destroy(), () => {}); }
  return p;
}
/** Render part of an imported PDF page. Region is in page units. */
export async function renderPdfPage(canvas, bg, region, scale) {
  const page = await (await openPdf(bg.asset)).getPage(bg.page);
  const [x, y] = bg.r || [0, 0]; // where the original sits, if the page was made larger or smaller
  const viewport = page.getViewport({ scale, offsetX: (x - region.x) * scale, offsetY: (y - region.y) * scale });
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
}

/** Open a PDF to look up page sizes and text. */
export async function readPdf(buf) {
  const doc = await (await pdfjs()).getDocument({ data: buf.slice(0), isEvalSupported: false }).promise;
  return { close: () => doc.destroy(), async page(i, withText) {
    const page = await doc.getPage(i), v = page.getViewport({ scale: 1 });
    const text = withText ? await page.getTextContent().then(t => t.items.map(x => x.str + (x.hasEOL ? '\n' : '')).join(''), () => '') : '';
    page.cleanup(); return { w: Math.round(v.width * 100) / 100, h: Math.round(v.height * 100) / 100, text };
  } };
}

/** Read a PDF file into new page records. */
export async function importPdf(file, progress) {
  const buf = await file.arrayBuffer();
  let doc;
  try { doc = await (await pdfjs()).getDocument({ data: buf.slice(0), isEvalSupported: false }).promise; }
  catch (e) { throw new Error(e?.name === 'PasswordException' ? `"${file.name}" is password protected` : `"${file.name}" could not be read as a PDF`); }
  const asset = await Store.addAsset(buf, 'application/pdf'), out = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i), v = page.getViewport({ scale: 1 });
      const text = await page.getTextContent().then(t => t.items.map(x => x.str + (x.hasEOL ? '\n' : '')).join(''), () => '');
      out.push(Store.newPage({ w: Math.round(v.width * 100) / 100, h: Math.round(v.height * 100) / 100, tpl: 'blank', bg: { asset, page: i }, txt: text }));
      page.cleanup(); progress?.(i, doc.numPages);
    }
  } finally { doc.destroy(); }
  return out;
}

/** Shrink a photo to a sensible size and store it. */
export async function importImage(file) {
  const url = URL.createObjectURL(file), img = new Image(); img.src = url;
  try { await img.decode(); } catch { throw new Error(`"${file.name}" could not be read as an image`); }
  const s = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const blob = await new Promise(ok => c.toBlob(ok, type, 0.88));
  return { asset: await Store.addAsset(await blob.arrayBuffer(), type), w: c.width, h: c.height };
}

const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255);

/**
 * Write a note as a standalone PDF. Ink stays vector and typed text stays text.
 * `all` includes hidden layers: used for backups, so nothing is left out.
 */
export async function buildPdf(note, { all = false } = {}) {
  const L = await pdflib(), doc = await L.PDFDocument.create();
  doc.setTitle(note.title); doc.setCreator('Noteful2');
  const fonts = {}, fontFor = s => { const k = 'Helvetica' + (s.b && s.i ? 'BoldOblique' : s.b ? 'Bold' : s.i ? 'Oblique' : ''); return fonts[k] ||= doc.embedFont(L.StandardFonts[k]); };
  const list = await Store.notePages(note);
  if (list.length !== note.pages.length) throw new Error(`Some pages of "${note.title}" are not on this device yet`);

  // Copy original PDF pages in one go per source file, so shared fonts stay shared.
  const originals = new Map();
  for (const asset of new Set(list.filter(p => p.bg).map(p => p.bg.asset))) {
    const a = await Store.getAsset(asset);
    if (!a) throw new Error(`The original PDF for "${note.title}" is not on this device yet`);
    const want = list.filter(p => p.bg?.asset === asset);
    try {
      const src = await L.PDFDocument.load(a.buf.slice(0));
      const copies = await doc.copyPages(src, want.map(p => p.bg.page - 1));
      // A moved and turned page is rare enough to be added as an image instead.
      want.forEach((p, i) => { if (!p.bg.r || copies[i].getRotation().angle % 360 === 0) originals.set(p.id, copies[i]); });
    } catch { /* Encrypted or unusual file: those pages are added as images below. */ }
  }
  const images = new Map();
  const anyImage = async a => { // a format PDFs cannot hold: redraw it if this browser can read it
    const im = await createImageBitmap(new Blob([a.buf], { type: a.type })).catch(() => null); if (!im) return null;
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; c.getContext('2d').drawImage(im, 0, 0);
    const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.9)); return doc.embedJpg(await blob.arrayBuffer());
  };
  const embed = async (asset) => {
    if (!images.has(asset)) {
      const a = await Store.getAsset(asset);
      if (!a) throw new Error(`An image in "${note.title}" is not on this device yet`);
      images.set(asset, a.type === 'image/png' ? await doc.embedPng(a.buf) : a.type === 'image/jpeg' ? await doc.embedJpg(a.buf) : await anyImage(a));
    }
    return images.get(asset);
  };

  for (const p of list) {
    const ops = [], op = (...o) => ops.push(...o);
    let page = originals.get(p.id), m = [1, 0, 0, -1, 0, p.h];
    if (page) {
      doc.addPage(page);
      let c = page.getCropBox(); const r = ((page.getRotation().angle % 360) + 360) % 360;
      if (p.bg.r) { c = { x: c.x - p.bg.r[0], y: c.y + c.height + p.bg.r[1] - p.h, width: p.w, height: p.h }; page.setMediaBox(c.x, c.y, c.width, c.height); page.setCropBox(c.x, c.y, c.width, c.height); }
      m = r === 90 ? [0, 1, 1, 0, c.x, c.y] : r === 180 ? [-1, 0, 0, 1, c.x + c.width, c.y]
        : r === 270 ? [0, -1, -1, 0, c.x + c.width, c.y + c.height] : [1, 0, 0, -1, c.x, c.y + c.height];
    } else page = doc.addPage([p.w, p.h]);
    const state = new Map(), names = new Map();
    const alpha = a => {
      if (!state.has(a)) state.set(a, page.node.newExtGState('NG', doc.context.obj({ Type: 'ExtGState', ca: a, CA: a })));
      op(L.setGraphicsState(state.get(a)));
    };
    const drawImage = (img, x, y, w, h) => {
      const name = page.node.newXObject('NI', img.ref);
      op(L.pushGraphicsState(), L.concatTransformationMatrix(w, 0, 0, -h, x, y + h), L.drawObject(name), L.popGraphicsState());
    };
    op(L.pushGraphicsState(), L.concatTransformationMatrix(...m));
    if (!originals.has(p.id)) {
      if (p.bg) {
        const c = document.createElement('canvas'); c.width = Math.ceil(p.w * 2); c.height = Math.ceil(p.h * 2);
        await renderPdfPage(c, p.bg, { x: 0, y: 0 }, 2);
        const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.88));
        drawImage(await doc.embedJpg(await blob.arrayBuffer()), 0, 0, p.w, p.h); c.width = 0;
      } else {
        const r = ruling(p);
        op(L.setFillingRgbColor(...rgb(r.paper)), L.moveTo(0, 0), L.lineTo(p.w, 0), L.lineTo(p.w, p.h), L.lineTo(0, p.h), L.closePath(), L.fill());
        op(L.setLineWidth(0.75), L.setLineCap(L.LineCapStyle.Butt));
        for (const [x1, y1, x2, y2, c] of r.lines) op(L.setStrokingRgbColor(...rgb(c)), L.moveTo(x1, y1), L.lineTo(x2, y2), L.stroke());
        if (r.dots.length) {
          op(L.setStrokingRgbColor(...rgb(r.dot)), L.setLineCap(L.LineCapStyle.Round), L.setLineWidth(1.4));
          for (const [x, y] of r.dots) op(L.moveTo(x, y), L.lineTo(x, y)); op(L.stroke());
        }
      }
    }
    for (const it of ordered(p.items, note.layers, all)) {
      op(L.pushGraphicsState());
      if (it.r) { const hh = it.t === 't' ? layout(it).h : it.h, cx = it.x + it.w / 2, cy = it.y + hh / 2, co = Math.cos(it.r), si = Math.sin(it.r); op(L.concatTransformationMatrix(co, si, -si, co, cx - cx * co + cy * si, cy - cx * si - cy * co)); }
      if (it.t === 's') {
        // Study tape is see-through here: a backup must never hide what is under it.
        if (it.tool === 'hl' || it.tool === 'tape') alpha(it.tool === 'hl' && it.a || 0.35);
        op(L.setStrokingRgbColor(...rgb(it.c)), L.setLineJoin(L.LineJoinStyle.Round), L.setLineCap(it.tool === 'tape' ? L.LineCapStyle.Butt : L.LineCapStyle.Round));
        if (it.fill) { if (it.fa) alpha(it.fa); op(L.setFillingRgbColor(...rgb(it.fill))); for (let i = 0; i < it.p.length; i += 3) op((i ? L.lineTo : L.moveTo)(it.p[i], it.p[i + 1])); op(L.fill()); if (it.fa) alpha(it.tool === 'hl' ? 0.35 : 1); }
        if (it.dash) op(L.setDashPattern(dashes(it), 0));
        if (it.w) for (const r of runs(it)) {
          op(L.setLineWidth(r.w), L.moveTo(r.x, r.y)); let x = r.x, y = r.y;
          for (let i = 0; i < r.q.length; i += 4) {
            const [cx, cy, ex, ey] = r.q.slice(i, i + 4), t = 2 / 3;
            op(L.appendBezierCurve(x + (cx - x) * t, y + (cy - y) * t, ex + (cx - ex) * t, ey + (cy - ey) * t, ex, ey)); x = ex; y = ey;
          }
          op(L.stroke());
        }
      } else if (it.t === 'i') { const im = await embed(it.asset); if (im) drawImage(im, it.x, it.y, it.w, it.h); }
      else if (it.text.trim()) {
        const { lines, h: high } = layout(it), all = lines.flatMap(l => l.segs.map(s => ({ ...s, y: l.y })));
        let enc; try { if (!all.some(s => s.f)) enc = await Promise.all(all.map(async s => { const font = await fontFor(s); return { s, font, bytes: font.encodeText(s.text.replace(/\t/g, ' ')) }; })); } catch { enc = null; }
        if (enc) {
          for (const { s, font, bytes } of enc) {
            if (!names.has(font)) names.set(font, page.node.newFontDictionary('NF', font.ref));
            op(L.beginText(), L.setFillingRgbColor(...rgb(s.c)), L.setFontAndSize(names.get(font), s.size), L.setTextMatrix(1, 0, 0, -1, s.x, s.y), L.showText(bytes), L.endText());
            if (s.u) op(L.setStrokingRgbColor(...rgb(s.c)), L.setLineWidth(Math.max(0.5, s.size * 0.06)), L.moveTo(s.x, s.y + s.size * 0.12), L.lineTo(s.x + s.w, s.y + s.size * 0.12), L.stroke());
          }
        } else { // Emoji and non-Latin scripts: draw with system fonts, add as a picture.
          const hgt = high + it.size * 0.3, c = document.createElement('canvas'), g = c.getContext('2d');
          c.width = Math.ceil(it.w * 3); c.height = Math.ceil(hgt * 3); g.scale(3, 3); g.translate(-it.x, -it.y); drawItem(g, { ...it, r: 0 });
          const blob = await new Promise(ok => c.toBlob(ok, 'image/png'));
          drawImage(await doc.embedPng(await blob.arrayBuffer()), it.x, it.y, it.w, hgt);
        }
      }
      op(L.popGraphicsState());
    }
    op(L.popGraphicsState());
    // Pushing in slices avoids the argument limit on very dense pages.
    for (let i = 0; i < ops.length; i += 5000) page.pushOperators(...ops.slice(i, i + 5000));
    await new Promise(ok => setTimeout(ok));
  }
  return doc.save();
}
export { loadImages };
