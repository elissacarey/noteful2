// Pure data functions: no DOM or database access, so they are easy to test.
let last = 0;
/** Millisecond timestamp that never repeats or goes backwards on this device. */
export function stamp() { last = Math.max(last + 1, Date.now()); return last; }
export const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);

function sorted(v) {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = sorted(v[k]);
    return o;
  }
  return v;
}
/** Stable JSON: equal data always gives equal text. */
export const canon = v => JSON.stringify(sorted(v));

export const NOTE_FIELDS = ['title', 'folder', 'tags', 'fav', 'trashed', 'layers', 'pages'];
export const byZ = (a, b) => a.z - b.z || (a.id < b.id ? -1 : 1);

const maxMap = (a = {}, b = {}) => {
  const o = { ...a };
  for (const k in b) o[k] = Math.max(o[k] || 0, b[k]);
  return o;
};

export function mergeNote(a, b) {
  if (!a) return b;
  if (a.deleted || b.deleted) return { id: a.id, deleted: true };
  const out = { id: a.id, created: Math.min(a.created, b.created), f: {} };
  for (const k of NOTE_FIELDS) {
    const ta = a.f[k] || 0, tb = b.f[k] || 0;
    const win = tb > ta || (tb === ta && canon(b[k] ?? null) > canon(a[k] ?? null)) ? b : a;
    out[k] = win[k]; out.f[k] = win.f[k] || 0;
  }
  out.deadPages = maxMap(a.deadPages, b.deadPages);
  out.deadRecs = maxMap(a.deadRecs, b.deadRecs);
  // Pages the losing side has and the winner lacks go back in after their old neighbour.
  const pages = [...out.pages];
  for (const list of [a.pages, b.pages]) list.forEach((id, i) => {
    if (!pages.includes(id)) pages.splice(i ? pages.indexOf(list[i - 1]) + 1 : 0, 0, id);
  });
  out.pages = pages.filter(id => !out.deadPages[id]);
  const recs = new Map([...(a.recordings || []), ...(b.recordings || [])].map(r => [r.id, r]));
  out.recordings = [...recs.values()].filter(r => !out.deadRecs[r.id]).sort((x, y) => x.start - y.start);
  out.assets = [...new Set([...(a.assets || []), ...(b.assets || [])])].sort();
  const newer = b.touched > a.touched ? b : a;
  out.touched = newer.touched; out.by = newer.by;
  return out;
}

export function mergePage(a, b) {
  if (!a) return b;
  const win = b.mu > a.mu ? b : a;
  const dead = maxMap(a.dead, b.dead), items = new Map();
  for (const it of [...a.items, ...b.items]) {
    const cur = items.get(it.id);
    if (!cur || it.u > cur.u) items.set(it.id, it);
  }
  for (const [id, it] of items) {
    if (dead[id] >= it.u) items.delete(id); else delete dead[id];
  }
  const out = { ...win, dead, items: [...items.values()].sort(byZ) };
  // Recognised handwriting is derived data: keep the latest reading.
  const x = a.hw, y = b.hw, hw = !x || (y && (y.at > x.at || (y.at === x.at && canon(y) > canon(x)))) ? y : x;
  if (hw) out.hw = hw;
  return out;
}

export const mergeFolder = (a, b) => (!a || b.u > a.u ? b : a);

/** Turn a title into a file name that is safe on every system. */
export function safeName(s) {
  s = (s || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 100).trim();
  return s || 'Untitled';
}

/** Where every note's PDF belongs in the repository. */
export function pdfPaths(notes, folders) {
  const dir = id => {
    const parts = [], seen = new Set();
    while (id && folders.get(id) && !folders.get(id).deleted && !seen.has(id)) {
      seen.add(id);
      parts.unshift(safeName(folders.get(id).name).replace(/\.pdf$/i, '_pdf'));
      id = folders.get(id).parent;
    }
    return parts.length ? parts.join('/') + '/' : '';
  };
  const used = new Set(), out = new Map();
  for (const n of [...notes].filter(n => !n.deleted).sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1))) {
    const base = (n.trashed ? '_Trash/' : dir(n.folder)) + safeName(n.title);
    let p = base + '.pdf';
    for (let i = 2; used.has(p.toLowerCase()); i++) p = `${base} (${i}).pdf`;
    used.add(p.toLowerCase()); out.set(n.id, p);
  }
  return out;
}
