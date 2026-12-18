// Two-way sync with a private GitHub repository.
// Every push is one commit on top of the current remote head. The branch is never
// force-updated: if another device pushed first, we merge its work and try again.
import * as Store from './store.js';
import { canon, mergeNote, mergePage, mergeFolder, pdfPaths } from './merge.js';
import { buildPdf } from './pdf.js';

const API = 'https://api.github.com', ROOT = '.noteful/', INDEX = ROOT + 'pdf-index.json';
const PAUSE = 4000, GAP = 25000, POLL = 60000, PDF_EVERY = 600000, MAX_FILE = 95e6;
let cfg = null, base = {}, head = null, index = {}, timer = null, running = null, again = false, lastPush = 0, retryAt = 0;
const sent = new Map(), failed = new Set(); // uploads not yet in a commit, and items to skip for the rest of this run
const full = b => b.files >= 40 || b.bytes > 40e6 || b.text > 8e6;
let openNote = null, openedAt = 0; const lastPdf = new Map();
export const state = { phase: 'off', error: '', last: 0, problems: [] };
export const config = () => cfg;
const set = patch => { Object.assign(state, patch); Store.emit('sync'); };
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function api(path, { method = 'GET', body, raw, c = cfg } = {}) {
  let r;
  try {
    r = await fetch(API + path, { method, cache: 'no-store', body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${c.token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', ...(body && { 'Content-Type': 'application/json' }) } });
  } catch { throw new HttpError(0, 'GitHub could not be reached'); }
  if (r.ok) return raw ? r.arrayBuffer() : r.status === 204 ? null : r.json();
  const msg = (await r.json().catch(() => ({}))).message || r.statusText;
  if (r.status === 429 || (r.status === 403 && (r.headers.get('retry-after') || r.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(msg)))) {
    const wait = Number(r.headers.get('retry-after')) || Math.max(60, Number(r.headers.get('x-ratelimit-reset')) - Date.now() / 1000 || 0);
    retryAt = Date.now() + wait * 1000;
    throw new HttpError(429, `GitHub asked us to slow down. Retrying in ${Math.ceil(wait / 60)} min`);
  }
  if (r.status === 401) throw new HttpError(401, 'GitHub rejected the token. It may have expired: reconnect in Settings');
  throw new HttpError(r.status, r.status === 404 ? 'Repository not found, or the token has no access to it' : `GitHub error ${r.status}: ${msg}`);
}
const repo = (c = cfg) => `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`;
const enc = new TextEncoder(), dec = new TextDecoder();
async function blobSha(bytes) {
  const pre = enc.encode(`blob ${bytes.length}\0`), all = new Uint8Array(pre.length + bytes.length);
  all.set(pre); all.set(bytes, pre.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map(b => b.toString(16).padStart(2, '0')).join('');
}
const base64 = bytes => new Promise((ok, no) => {
  const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(new Blob([bytes]));
});
const upload = async bytes => (await api(`${repo()}/git/blobs`, { method: 'POST', body: { content: await base64(bytes), encoding: 'base64' } })).sha;
async function pool(list, n, fn) {
  const q = [...list]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); }));
}

// ---------- connecting ----------
export async function init() {
  cfg = await Store.kv('sync-config', null);
  const s = await Store.kv('sync-state', null);
  if (s) ({ base, head, index } = s);
  set({ phase: cfg ? 'idle' : 'off', last: s?.last || 0 });
  Store.events.addEventListener('local-change', () => schedule());
  addEventListener('online', () => schedule(0)); addEventListener('offline', () => set({}));
  document.addEventListener('visibilitychange', () => { lastPush = document.hidden ? 0 : lastPush; schedule(0); });
  setInterval(() => { if (!document.hidden) schedule(0); }, POLL);
  schedule(0);
}
export async function connect(owner, name, token) {
  const c = { owner: owner.trim(), repo: name.trim(), token: token.trim() };
  const r = await api(repo(c), { c });
  if (!r.private) throw new Error('That repository is public, so anyone could read your notes. Make it private first');
  if (r.permissions && !r.permissions.push) throw new Error('The token can read this repository but not write to it. Give it Contents: Read and write');
  c.branch = r.default_branch || 'main';
  const same = cfg && cfg.owner === c.owner && cfg.repo === c.repo;
  if (!same) {
    base = {}; head = null; index = {};
    // A different repository has none of our data, so everything must be sent again.
    for (const n of Store.notes.values()) {
      Store.dirty.set('note:' + n.id, 1); await Store.put('dirty', 1, 'note:' + n.id);
      for (const id of n.pages || []) { Store.dirty.set('page:' + id, 1); await Store.put('dirty', 1, 'page:' + id); }
      for (const a of n.assets || []) if (await Store.getAsset(a)) { Store.dirty.set('asset:' + a, 1); await Store.put('dirty', 1, 'asset:' + a); }
    }
    for (const f of Store.folders.values()) { Store.dirty.set('folder:' + f.id, 1); await Store.put('dirty', 1, 'folder:' + f.id); }
    await saveState();
  }
  await Store.setKv('sync-config', c);
  cfg = c; retryAt = 0; set({ phase: 'idle', error: '' });
  return syncNow();
}
export async function disconnect() { await Store.del('kv', 'sync-config'); cfg = null; clearTimeout(timer); set({ phase: 'off', error: '' }); }
export async function redownload() { base = {}; head = null; await saveState(); return syncNow(); }
const saveState = () => Store.setKv('sync-state', { base, head, index, last: state.last });

// ---------- scheduling ----------
export function setOpenNote(id) { openNote = id; openedAt = Date.now(); if (!id) { lastPush = 0; schedule(300); } }
function schedule(wait = PAUSE) {
  if (!cfg) return;
  if (running) { again = true; return; }
  clearTimeout(timer);
  const pushing = Store.dirty.size || pdfDue().length;
  const at = Math.max(Date.now() + wait, pushing ? lastPush + GAP : 0, retryAt);
  timer = setTimeout(() => run(false), at - Date.now());
}
export function syncNow() { clearTimeout(timer); retryAt = 0; return run(true); }
async function run(force) {
  if (!cfg) return;
  if (running) { await running; if (!force) return; }
  if (!navigator.onLine) return set({});
  running = (async () => {
    set({ phase: 'syncing', get: 0 });
    try {
      state.problems = []; failed.clear();
      for (let i = 0; ; i++) {
        try { if (!await cycle(force)) break; i = 0; await saveState(); set({ last: Date.now() }); }
        catch (e) { if (e.status === 409 && e.moved && i < 5) continue; throw e; }
      }
      set({ phase: 'idle', error: '', last: Date.now() }); await saveState();
    } catch (e) { console.error('Sync failed:', e.message); set({ phase: 'error', error: e.message }); if (e.status !== 429) retryAt = Date.now() + 30000; }
  })();
  await running; running = null;
  if (again || state.phase === 'error') { again = false; schedule(); }
}

/** Notes whose PDF in the repository is older than their content. */
function pdfDue(force) {
  const now = Date.now();
  return [...Store.notes.values()].filter(n => {
    if (n.deleted || index[n.id]?.stamp === n.touched) return false;
    if (force) return true;
    if (n.by !== Store.device.id) return now - n.touched > 900000; // the other device normally does it
    return n.id !== openNote || now - Math.max(openedAt, lastPdf.get(n.id) || 0) > PDF_EVERY;
  });
}
export const pendingPdfs = () => [...Store.notes.values()].filter(n => !n.deleted && index[n.id]?.stamp !== n.touched).length;
export const pdfIsCurrent = n => index[n.id]?.stamp === n.touched;

// ---------- one sync ----------
async function remoteHead() {
  try { return (await api(`${repo()}/git/ref/heads/${encodeURIComponent(cfg.branch)}`)).object.sha; }
  catch (e) {
    if (e.status !== 409 && e.status !== 404) throw e;
    const r = await api(repo()); // tells a missing repository apart from an empty one
    if (!r.private) throw new Error('The notes repository is public. Make it private to keep syncing');
    const text = '# My notes\n\nEvery PDF here is a readable copy of a note. Editable data is in `.noteful/`.\nFor older versions, open a file and choose **History**.\n';
    const made = await api(`${repo()}/contents/README.md`, { method: 'PUT', body: { message: 'Set up notes backup', content: btoa(text), branch: cfg.branch } });
    return made.commit.sha;
  }
}
let checked = 0;
/** Notes must never reach a public repository, even if its visibility changes later. */
async function requirePrivate() {
  if ((await api(repo())).private !== true) throw new Error('Your notes repository is public! Syncing has stopped. Make it private on GitHub to continue');
  checked = Date.now();
}
async function cycle(force) {
  if (Date.now() - checked > 3600000) await requirePrivate();
  const tip = await remoteHead();
  if (tip === head && !Store.dirty.size && !pdfDue(force).length) return;
  await requirePrivate(); // again right before anything is sent
  const commit = await api(`${repo()}/git/commits/${tip}`);
  const tree = await api(`${repo()}/git/trees/${commit.tree.sha}?recursive=1`);
  if (tree.truncated) throw new Error('This repository has too many files to sync safely');
  const remote = new Map(tree.tree.filter(t => t.type === 'blob').map(t => [t.path, t.sha]));

  await pull(remote);
  index = remote.has(INDEX) ? JSON.parse(dec.decode(await api(`${repo()}/git/blobs/${remote.get(INDEX)}`, { raw: true }))) : {};
  const more = await push(tip, commit.tree.sha, remote, force);
  await saveState();
  return more;
}

async function pull(remote) {
  const changed = [...remote].filter(([p, sha]) => p.startsWith(ROOT) && p.endsWith('.json') && p !== INDEX && base[p] !== sha);
  const rank = p => p.startsWith(ROOT + 'folders/') ? 0 : p.endsWith('/note.json') ? 1 : 2;
  // A first download can be thousands of files, so progress is kept as it goes.
  let left = changed.length, done = 0;
  const step = async () => {
    set({ get: --left }); if (++done % 100) return;
    await saveState(); Store.evictPages(openNote); if (done % 500 === 0) Store.emit('remote-change');
  };
  for (const level of [0, 1, 2]) await pool(changed.filter(([p]) => rank(p) === level), 6, async ([path, sha]) => {
    const text = dec.decode(await api(`${repo()}/git/blobs/${sha}`, { raw: true }));
    if (await mergeIn(level, path, JSON.parse(text), text) !== 'later') base[path] = sha;
    await step();
  });
  // Files used by notes but missing here, such as images, recordings and original PDFs.
  const have = new Set(await Store.keys('assets'));
  const want = new Set([...Store.notes.values()].flatMap(n => n.assets || []).filter(a => !have.has(a) && remote.has(ROOT + 'assets/' + a)));
  left = want.size;
  await pool(want, 3, async a => { await Store.putAssetLocal(a, await api(`${repo()}/git/blobs/${remote.get(ROOT + 'assets/' + a)}`, { raw: true })); await step(); });
  if (changed.length || want.size) { await saveState(); Store.evictPages(openNote); Store.emit('remote-change'); }
}
async function mergeIn(level, path, theirs, text) {
  if (level === 0) {
    const out = mergeFolder(Store.folders.get(theirs.id), theirs);
    if (canon(out) === text) return Store.saveFolder(out, false);
    Store.folders.set(out.id, out); return; // ours is newer and already marked to send
  }
  if (level === 1) {
    const mine = Store.notes.get(theirs.id), out = mergeNote(mine, theirs);
    if (out.deleted) { if (mine && !mine.deleted) return Store.purgeNote(mine, false); return Store.saveNote(out, canonDiffers(out, text)); }
    const gone = mine?.pages?.filter(id => out.deadPages[id]) || [];
    const live = mine ? Object.assign(mine, out) : out; // keep the object the editor is using
    for (const id of gone) await Store.dropPageLocal(id);
    return Store.saveNote(live, canonDiffers(live, text));
  }
  const n = Store.notes.get(theirs.note);
  if (!n) return 'later'; // its note is still being uploaded by the other device
  if (n.deleted || n.deadPages[theirs.id]) return;
  const mine = await Store.getPage(theirs.id), out = mergePage(mine, theirs);
  if (mine) { for (const k in mine) delete mine[k]; Object.assign(mine, out); }
  const live = mine || out, differs = canonDiffers(live, text);
  // When both sides had edits, the combined page is new content and needs a new PDF.
  return Store.savePage(live, { isDirty: differs, touchNote: differs });
}
const canonDiffers = (v, text) => canon(v) !== text;

const pagePath = p => `${ROOT}notes/${p.note}/pages/${p.id}.json`;
/** Work in an order that makes every note complete before the next one starts. */
function dirtyInOrder() {
  const keys = new Set([...Store.dirty.keys()].filter(k => k.startsWith('folder:')));
  for (const n of Store.notes.values()) for (const k of [...(n.assets || []).map(a => 'asset:' + a), ...(n.pages || []).map(p => 'page:' + p), 'note:' + n.id]) if (Store.dirty.has(k)) keys.add(k);
  for (const k of Store.dirty.keys()) keys.add(k);
  return [...keys].filter(k => !failed.has(k)).map(k => [k, Store.dirty.get(k)]);
}
/** Sends one batch as one commit. Returns true when there is more to send. */
async function push(tip, treeSha, remote, force) {
  const batch = { files: 0, bytes: 0, text: 0 }; let more = false;
  const send = async (key, bytes) => {
    if (!sent.has(key)) { sent.set(key, await upload(bytes)); batch.files++; batch.bytes += bytes.length; }
    return sent.get(key);
  };
  const entries = [], cleaned = [], newBase = {}, names = new Set();
  const addJson = async (path, value) => {
    const text = canon(value), sha = await blobSha(enc.encode(text));
    newBase[path] = sha; if (remote.get(path) !== sha) { entries.push({ path, mode: '100644', type: 'blob', content: text }); batch.text += text.length; }
  };
  const remove = path => { if (remote.has(path)) entries.push({ path, mode: '100644', type: 'blob', sha: null }); };

  // PDFs: new versions where due, plus moves after a rename or folder change.
  const next = structuredClone(index), want = pdfPaths(Store.notes.values(), Store.folders), handled = new Set(), tried = new Set();
  const waiting = k => Store.dirty.has(k) && !handled.has(k) && !failed.has(k);
  const pdfs = async () => {
    for (const { id } of pdfDue(force)) {
      const n = Store.notes.get(id), mark = n.touched;
      if (tried.has(id) || failed.has('pdf:' + id) || waiting('note:' + id) || (n.pages || []).some(p => waiting('page:' + p))) continue;
      if (full(batch)) { more = true; return; }
      tried.add(id);
      try {
        const key = `pdf:${id}:${mark}`;
        if (!sent.has(key)) {
          const bytes = await buildPdf(n, { all: true });
          if (bytes.length > MAX_FILE) throw new Error('the PDF is larger than GitHub allows');
          await send(key, bytes);
        }
        next[id] = { path: want.get(id), stamp: mark, sha: sent.get(key) }; lastPdf.set(id, Date.now()); names.add(n.title);
      } catch (e) { if ([0, 401, 429].includes(e.status)) throw e; failed.add('pdf:' + id); state.problems.push(`"${n.title}" has no up-to-date PDF: ${e.message}`); }
    }
  };
  await pdfs(); // notes finished by an earlier batch come first

  const queue = dirtyInOrder(); set({ left: queue.length });
  for (const [key, rev] of queue) {
    if (full(batch)) { more = true; break; }
    handled.add(key);
    const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'folder') await addJson(`${ROOT}folders/${id}.json`, Store.folders.get(id));
    else if (kind === 'note') await addJson(`${ROOT}notes/${id}/note.json`, Store.notes.get(id));
    else if (kind === 'page') {
      const p = await Store.getPage(id); if (!p) continue;
      const now = Store.dirty.get(key); await addJson(pagePath(p), p); cleaned.push([key, now]); continue;
    } else if (kind === 'asset') {
      const path = `${ROOT}assets/${id}`, a = await Store.getAsset(id);
      if (a && !remote.has(path)) {
        try {
          if (a.buf.byteLength > MAX_FILE) throw new Error('it is larger than GitHub allows');
          entries.push({ path, mode: '100644', type: 'blob', sha: await send(key, new Uint8Array(a.buf)) });
        } catch (e) { if ([0, 401, 429].includes(e.status)) throw e; failed.add(key); state.problems.push(`An attached ${id.split('.').pop()} file was not backed up: ${e.message}`); continue; }
      }
    }
    cleaned.push([key, rev]);
  }
  // Data files of deleted pages and notes. They stay in the repository's history.
  const used = new Set([...Store.notes.values()].flatMap(n => n.assets || []));
  // Only files this device has seen in use: others may belong to a note that is still on its way.
  for (const a of used) base[`${ROOT}assets/${a}`] = 1;
  for (const path of remote.keys()) {
    const m = path.match(/^\.noteful\/notes\/([^/]+)\/pages\/([^/]+)\.json$/), n = m && Store.notes.get(m[1]);
    if (n && (n.deleted || n.deadPages[m[2]])) remove(path);
    const a = path.match(/^\.noteful\/assets\/(.+)$/);
    if (a && !used.has(a[1]) && base[path]) remove(path);
  }

  if (!more) await pdfs();
  for (const id in next) { if (!want.has(id)) delete next[id]; else next[id].path = want.get(id); }
  const taken = new Set(Object.values(next).map(e => e.path));
  for (const e of Object.values(index)) if (!taken.has(e.path)) remove(e.path);
  for (const e of Object.values(next)) if (remote.get(e.path) !== e.sha) entries.push({ path: e.path, mode: '100644', type: 'blob', sha: e.sha });
  await addJson(INDEX, next); delete newBase[INDEX];

  if (entries.length) {
    for (const [k] of cleaned) if (k.startsWith('note:')) names.add(Store.notes.get(k.slice(5))?.title || 'deleted note');
    let sha = treeSha, part = [], size = 0;
    const flush = async () => { if (part.length) sha = (await api(`${repo()}/git/trees`, { method: 'POST', body: { base_tree: sha, tree: part } })).sha; part = []; size = 0; };
    for (const e of entries) { const s = (e.content?.length || 0) + 200; if (size + s > 3e6 || part.length >= 400) await flush(); part.push(e); size += s; }
    await flush();
    const what = [...names].slice(0, 3).join(', ') + (names.size > 3 ? ` and ${names.size - 3} more` : '');
    const made = await api(`${repo()}/git/commits`, { method: 'POST', body: { message: `Sync from ${Store.device.name}${what ? ': ' + what : ''}`, tree: sha, parents: [tip] } });
    try { await api(`${repo()}/git/refs/heads/${encodeURIComponent(cfg.branch)}`, { method: 'PATCH', body: { sha: made.sha, force: false } }); }
    catch (e) { if (e.status === 422 || e.status === 409) { const m = new HttpError(409, 'Another device keeps syncing at the same time'); m.moved = true; throw m; } throw e; }
    head = made.sha; lastPush = Date.now();
  } else head = tip;
  Object.assign(base, newBase); index = next;
  await Store.clean(cleaned);
  sent.clear(); Store.evictPages(openNote);
  return more;
}
