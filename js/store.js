// Local storage. Notes and folders stay in memory; pages load when needed.
// Every local change is written together with a "dirty" marker, so work that has
// not reached GitHub is still known after a crash.
import { stamp, uid, byZ } from './merge.js';

const NAME = 'noteful2', VERSION = 1;
let db;
export const notes = new Map(), folders = new Map(), dirty = new Map();
const pages = new Map(), loading = new Map();
export let device = { id: '', name: '' };
export const events = new EventTarget();
export const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));

const done = tx => new Promise((ok, no) => {
  tx.oncomplete = () => ok();
  tx.onabort = tx.onerror = () => no(tx.error || new Error('Storage failed'));
});
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

async function write(stores, fn) {
  try {
    const tx = db.transaction(stores, 'readwrite');
    const finished = done(tx);
    fn(...stores.map(s => tx.objectStore(s)));
    await finished;
  } catch (e) { emit('save-error', e); throw e; }
}
export const get = (store, key) => req(db.transaction(store).objectStore(store).get(key));
export const all = store => req(db.transaction(store).objectStore(store).getAll());
export const keys = store => req(db.transaction(store).objectStore(store).getAllKeys());
export const put = (store, value, key) => write([store], s => s.put(value, key));
export const del = (store, key) => write([store], s => s.delete(key));
export const kv = (key, fallback) => get('kv', key).then(v => v ?? fallback);
export const setKv = (key, value) => put('kv', value, key);

export async function open() {
  db = await new Promise((ok, no) => {
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of ['notes', 'folders', 'assets']) d.createObjectStore(s, { keyPath: 'id' });
      for (const s of ['pages', 'text']) d.createObjectStore(s, { keyPath: 'id' }).createIndex('note', 'note');
      for (const s of ['dirty', 'kv', 'thumbs']) d.createObjectStore(s);
      d.createObjectStore('chunks', { autoIncrement: true });
    };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  for (const n of await all('notes')) notes.set(n.id, n);
  for (const f of await all('folders')) folders.set(f.id, f);
  for (const k of await keys('dirty')) dirty.set(k, 1);
  device = await kv('device');
  if (!device) {
    device = { id: uid(), name: /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? 'iPad' : /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Computer' };
    await setKv('device', device);
  }
}

function mark(store, key) { dirty.set(key, (dirty.get(key) || 0) + 1); store.put(1, key); }
const changed = local => { emit('change'); if (local) emit('local-change'); };

/** Clear a dirty marker unless the record changed again since `rev`. */
export async function clean(entries) {
  const ok = entries.filter(([k, rev]) => dirty.get(k) === rev);
  if (!ok.length) return;
  ok.forEach(([k]) => dirty.delete(k));
  await write(['dirty'], d => ok.forEach(([k]) => d.delete(k)));
}

// ---------- notes ----------
export async function saveNote(n, isDirty = true) {
  notes.set(n.id, n);
  await write(['notes', 'dirty'], (s, d) => { s.put(n); if (isDirty) mark(d, 'note:' + n.id); });
  changed(isDirty);
}
export function setNote(n, patch) {
  for (const k in patch) { n[k] = patch[k]; n.f[k] = stamp(); }
  return saveNote(n);
}
export function touch(n) { n.touched = stamp(); n.by = device.id; }

export async function createNote({ title = 'Untitled', folder = null, pages: list = [], tags = [], id = uid(), stamp: t = stamp(), created = t, layers = [{ id: 'base', name: 'Layer 1' }], recordings = [], assets = [] }) {
  const f = {};
  const n = { id, created, title, folder, tags, fav: false, trashed: 0, f,
    layers, pages: list.map(p => p.id),
    deadPages: {}, deadRecs: {}, recordings, assets: [...assets], touched: t, by: device.id };
  for (const k of ['title', 'folder', 'tags', 'fav', 'trashed', 'layers', 'pages']) f[k] = t;
  list.forEach(p => { p.note = id; if (p.bg && !n.assets.includes(p.bg.asset)) n.assets.push(p.bg.asset); });
  notes.set(id, n);
  await write(['notes', 'pages', 'text', 'dirty'], (s, ps, ts, d) => {
    s.put(n); mark(d, 'note:' + id);
    for (const p of list) { pages.set(p.id, p); ps.put(p); putText(ts, p); mark(d, 'page:' + p.id); }
  });
  changed(true);
  return n;
}
export const newPage = (o = {}) => ({ id: uid(), note: '', w: 612, h: 792, tpl: 'lined', paper: 'white', bm: false, mu: stamp(), dead: {}, items: [], ...o });

export async function duplicateNote(n) {
  const list = (await notePages(n)).map(p => ({ ...structuredClone(p), id: uid(), dead: {}, items: p.items.map(i => ({ ...structuredClone(i), id: uid() })) }));
  const c = await createNote({ title: n.title + ' copy', folder: n.folder, pages: list, tags: [...n.tags] });
  c.assets = [...n.assets]; c.recordings = structuredClone(n.recordings);
  return setNote(c, { layers: structuredClone(n.layers) });
}

/** Permanently delete. A small marker stays so other devices delete it too. */
export async function purgeNote(n, isDirty = true) {
  const others = new Set([...notes.values()].filter(x => x.id !== n.id && !x.deleted).flatMap(x => x.assets || []));
  const gone = (n.assets || []).filter(a => !others.has(a));
  const ids = await req(db.transaction('pages').objectStore('pages').index('note').getAllKeys(n.id));
  const tomb = { id: n.id, deleted: true };
  notes.set(n.id, tomb);
  ids.forEach(id => { pages.delete(id); dirty.delete('page:' + id); });
  gone.forEach(a => dirty.delete('asset:' + a));
  await write(['notes', 'pages', 'text', 'assets', 'thumbs', 'dirty'], (s, ps, ts, as, th, d) => {
    s.put(tomb); th.delete(n.id);
    ids.forEach(id => { ps.delete(id); ts.delete(id); d.delete('page:' + id); });
    gone.forEach(a => { as.delete(a); d.delete('asset:' + a); });
    if (isDirty) mark(d, 'note:' + n.id);
  });
  changed(isDirty);
}

// ---------- folders ----------
export async function saveFolder(f, isDirty = true) {
  if (isDirty) f.u = stamp();
  folders.set(f.id, f);
  await write(['folders', 'dirty'], (s, d) => { s.put(f); if (isDirty) mark(d, 'folder:' + f.id); });
  changed(isDirty);
}
export const liveFolder = id => { const f = id && folders.get(id); return f && !f.deleted ? f : null; };
export const childFolders = parent => [...folders.values()]
  .filter(f => !f.deleted && (liveFolder(f.parent)?.id || null) === (parent || null))
  .sort((a, b) => (a.pos ?? Infinity) - (b.pos ?? Infinity) || a.name.localeCompare(b.name, undefined, { numeric: true })); // arranged ones first, the rest by name
/** Put a folder in `parent`, just before the folder `before`, or at the end. Usually only this folder changes. */
export async function placeFolder(id, parent, before = null) {
  const list = childFolders(parent).filter(f => f.id !== id), i = list.findIndex(f => f.id === before), at = i < 0 ? list.length : i;
  const lo = list[at - 1]?.pos, hi = list[at]?.pos, me = { ...folders.get(id), parent: parent || null };
  if (list.every(f => f.pos != null)) {
    me.pos = !list.length ? 1 : at === 0 ? hi - 1 : at === list.length ? lo + 1 : (lo + hi) / 2;
    if ((at === 0 || me.pos > lo) && (at === list.length || me.pos < hi)) return saveFolder(me);
  }
  list.splice(at, 0, me); // first time here, or no room left between two: number them all
  for (const [k, f] of list.entries()) if (f === me || f.pos !== k + 1) await saveFolder({ ...f, pos: k + 1 });
}
export function inFolder(id, root) {
  for (const seen = new Set(); id && !seen.has(id); id = folders.get(id)?.parent) { if (id === root) return true; seen.add(id); }
  return false;
}

// ---------- pages ----------
function putText(store, p) {
  const text = [p.ot, p.txt, ...p.items.filter(i => i.t === 't').map(i => i.text)].filter(Boolean).join('\n');
  const hw = p.hw?.lines?.filter(l => l.t) || [];
  if (text || hw.length) store.put({ id: p.id, note: p.note, text, hw }); else store.delete(p.id);
}
/** Always returns the same object for a page, so edits and merges never diverge. */
export async function getPage(id) {
  if (pages.has(id)) return pages.get(id);
  if (!loading.has(id)) loading.set(id, get('pages', id).then(p => {
    loading.delete(id);
    if (p && !pages.has(id)) pages.set(id, p);
    return pages.get(id);
  }, e => { loading.delete(id); throw e; }));
  return loading.get(id);
}
export async function notePages(n) { return (await Promise.all(n.pages.map(getPage))).filter(Boolean); }

/** Save a page. Local edits also move the note's content stamp forward. */
export async function savePage(p, { isDirty = true, touchNote = isDirty } = {}) {
  pages.set(p.id, p);
  const n = notes.get(p.note);
  const bump = touchNote && n && !n.deleted;
  if (bump) touch(n);
  await write(['pages', 'text', 'notes', 'dirty'], (s, t, ns, d) => {
    s.put(p); putText(t, p);
    if (isDirty) mark(d, 'page:' + p.id);
    if (bump) { ns.put(n); mark(d, 'note:' + n.id); }
  });
  changed(isDirty);
}
export async function addPages(n, list, at) {
  for (const p of list) { p.note = n.id; if (p.bg && !n.assets.includes(p.bg.asset)) n.assets.push(p.bg.asset); }
  list.forEach(p => pages.set(p.id, p));
  const order = [...n.pages]; order.splice(at, 0, ...list.map(p => p.id));
  n.pages = order; n.f.pages = stamp(); touch(n);
  await write(['notes', 'pages', 'text', 'dirty'], (s, ps, t, d) => {
    s.put(n); mark(d, 'note:' + n.id);
    for (const p of list) { ps.put(p); putText(t, p); mark(d, 'page:' + p.id); }
  });
  changed(true);
}
export async function removePage(n, id) {
  n.deadPages[id] = stamp(); n.pages = n.pages.filter(x => x !== id); n.f.pages = stamp(); touch(n);
  pages.delete(id); dirty.delete('page:' + id);
  await write(['notes', 'pages', 'text', 'dirty'], (s, ps, t, d) => {
    s.put(n); ps.delete(id); t.delete(id); d.delete('page:' + id); mark(d, 'note:' + n.id);
  });
  changed(true);
}
export async function dropPageLocal(id) {
  pages.delete(id); dirty.delete('page:' + id);
  await write(['pages', 'text', 'dirty'], (p, t, d) => { p.delete(id); t.delete(id); d.delete('page:' + id); });
}
/** Replace items on a page: the one route for drawing, erasing, undo and redo. */
export function applyItems(p, remove, add) {
  const ids = new Set(remove.map(i => i.id)), now = stamp();
  p.items = p.items.filter(i => !ids.has(i.id));
  ids.forEach(id => { p.dead[id] = now; });
  const added = new Set(add.map(i => i.id));
  p.items = p.items.filter(i => !added.has(i.id));
  for (const i of add) { delete p.dead[i.id]; p.items.push({ ...i, u: stamp() }); }
  p.items.sort(byZ);
  return savePage(p);
}
export function evictPages(keep) { for (const [id, p] of pages) if (p.note !== keep) pages.delete(id); }

// ---------- files (images, original PDFs, audio) ----------
const EXT = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/heic': 'heic', 'audio/mp4': 'm4a', 'audio/webm': 'webm' };
export const TYPES = Object.fromEntries(Object.entries(EXT).map(([t, e]) => [e, t]));
export async function addAsset(buf, type) {
  type = type.split(';')[0];
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('');
  const id = `${hash.slice(0, 40)}.${EXT[type] || 'bin'}`;
  await write(['assets', 'dirty'], (s, d) => { s.put({ id, type, buf }); mark(d, 'asset:' + id); });
  return id;
}
export const putAssetLocal = (id, buf) => put('assets', { id, type: TYPES[id.split('.').pop()] || 'application/octet-stream', buf });
export const getAsset = id => get('assets', id);

export async function wipe() {
  db.close();
  await new Promise((ok, no) => { const r = indexedDB.deleteDatabase(NAME); r.onsuccess = ok; r.onerror = no; r.onblocked = no; });
}
