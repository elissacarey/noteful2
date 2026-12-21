// Start-up, library screen, settings and recovery.
import * as Store from './store.js';
import * as Sync from './sync.js';
import * as Audio from './audio.js';
import * as Hand from './handwriting.js';
import { matchLines } from './search.js';
import { importNoteful, isNoteful } from './noteful.js';
import { uid } from './merge.js';
import { draggable, dragging } from './reorder.js';
import { importPdf, importImage, buildPdf } from './pdf.js';
import { openEditor, choosePaper, drawThumb } from './editor.js';
import { h, setKids, btn, icon, toast, dialog, ask, confirmBox, menu, pickFile } from './ui.js';

const root = document.querySelector('#app');
let where = { kind: 'folder', id: null }, sort = 'updated', query = '', editor = null, expanded = new Set(), drawJob = 0, refill = null, paper = { tpl: 'lined', paper: 'white' };
const live = () => [...Store.notes.values()].filter(n => !n.deleted);
const modified = n => Math.max(n.touched, ...Object.values(n.f));

// ---------- sync badge ----------
function syncBadge() {
  const b = h('button', { class: 'sync', onclick: () => settings() });
  const draw = () => {
    if (!b.isConnected && b.was) return Store.events.removeEventListener('sync', draw), Store.events.removeEventListener('change', draw);
    if (b.isConnected) b.was = true;
    const s = Sync.state, n = Store.dirty.size, p = Sync.config() ? Sync.pendingPdfs() : 0;
    const [cls, text] = s.phase === 'off' ? ['warn', 'Not backed up'] : s.phase === 'error' ? ['bad', 'Sync problem'] : !navigator.onLine ? ['warn', n || p ? 'Offline, not backed up' : 'Offline']
      : s.phase === 'syncing' ? ['', s.get > 40 ? `Downloading, ${s.get} left` : n > 40 ? `Backing up, ${n} left` : 'Syncing…'] : s.problems.length ? ['bad', 'Partly backed up'] : n ? ['warn', 'Waiting to sync'] : p ? ['', `Synced, ${p} PDF${p > 1 ? 's' : ''} pending`] : ['ok', 'Backed up'];
    b.className = 'sync ' + cls; setKids(b, icon('cloud', 18), h('span', {}, text)); b.title = s.error || s.problems[0] || text; b.setAttribute('aria-label', text);
  };
  Store.events.addEventListener('sync', draw); Store.events.addEventListener('change', draw); draw();
  return b;
}

// ---------- library ----------
const NAMES = { all: 'All notes', fav: 'Favorites', recent: 'Recent', trash: 'Trash' };
function visibleNotes() {
  let list = live();
  if (where.kind === 'trash') list = list.filter(n => n.trashed); else list = list.filter(n => !n.trashed);
  if (where.kind === 'folder' && !query) list = list.filter(n => (Store.liveFolder(n.folder)?.id || null) === where.id);
  if (where.kind === 'fav') list = list.filter(n => n.fav);
  if (where.kind === 'tag') list = list.filter(n => n.tags.includes(where.id));
  const by = { updated: (a, b) => modified(b) - modified(a), created: (a, b) => b.created - a.created, title: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }) };
  list.sort(by[where.kind === 'recent' ? 'updated' : sort]);
  return where.kind === 'recent' ? list.slice(0, 30) : list;
}
function go(w) { where = w; query = ''; document.body.classList.remove('nav-open'); library(); }

// ---------- arranging folders ----------
const shown = p => Store.liveFolder(p)?.id || null;
function canDrop(id, to, spot) { // never inside itself or one of its own folders
  if (id === to) return false;
  return !Store.inFolder(spot === 'into' ? to : shown(Store.folders.get(to)?.parent), id);
}
async function dropFolder(id, to, spot) {
  const was = Store.folders.get(id); if (!Store.liveFolder(id) || to && !Store.liveFolder(to) || !canDrop(id, to, spot)) return;
  let parent = to;
  if (spot === 'into') { if (shown(was.parent) === to) return; await Store.saveFolder({ ...was, parent: to, pos: undefined }); }
  else {
    parent = shown(Store.folders.get(to).parent); const list = Store.childFolders(parent).filter(f => f.id !== id), i = list.findIndex(f => f.id === to);
    await Store.placeFolder(id, parent, spot === 'before' ? to : list[i + 1]?.id);
  }
  if (parent === shown(was.parent)) return;
  if (parent) expanded.add(parent);
  toast(`Moved "${was.name}" to ${parent ? `"${Store.folders.get(parent).name}"` : 'My notes'}`, { label: 'Undo', run: () => { const now = Store.liveFolder(id); if (now) Store.saveFolder({ ...now, parent: was.parent, pos: was.pos }); } });
}
const handle = (el, f) => draggable(el, { id: f.id, label: [h('span', { style: { color: f.color || '#5b8def' } }, icon('folder', 18)), f.name], can: canDrop, drop: dropFolder, end: () => library() });

function tree(parent, depth) {
  return Store.childFolders(parent).map(f => {
    const kids = Store.childFolders(f.id), open = expanded.has(f.id);
    return [handle(h('div', { class: 'nav' + (where.kind === 'folder' && where.id === f.id ? ' on' : ''), 'data-drop': f.id, 'data-edges': 'y', 'data-open': open && kids.length > 0, style: { paddingLeft: 6 + depth * 16 + 'px' } },
      h('button', { class: 'twist', style: { visibility: kids.length ? 'visible' : 'hidden', transform: open ? 'rotate(90deg)' : '' }, 'aria-label': open ? 'Collapse' : 'Expand', onclick: () => { open ? expanded.delete(f.id) : expanded.add(f.id); library(); } }, '›'),
      h('button', { class: 'go', onclick: () => go({ kind: 'folder', id: f.id }) }, h('span', { style: { color: f.color || '#5b8def' } }, icon('folder', 18)), f.name)), f), open ? tree(f.id, depth + 1) : ''];
  });
}
function sidebar() {
  const nav = (kind, ic, id = null, label = NAMES[kind]) => h('div', { class: 'nav' + (where.kind === kind && where.id === id ? ' on' : ''), 'data-drop': kind === 'folder' ? '' : null }, h('button', { class: 'go', onclick: () => go({ kind, id }) }, icon(ic, 18), label));
  const tags = [...new Set(live().filter(n => !n.trashed).flatMap(n => n.tags))].sort((a, b) => a.localeCompare(b));
  return h('aside', { class: 'sidebar' }, h('div', { class: 'brand' }, h('h1', {}, 'Noteful2'), btn('cog', 'Settings and backup', () => settings())),
      nav('all', 'note'), nav('recent', 'clock'), nav('fav', 'star'), nav('trash', 'trash'),
      h('div', { class: 'label' }, 'Folders', btn('plus', 'New folder', () => newFolder(null))), nav('folder', 'folder', null, 'My notes'), tree(null, 1),
      tags.length ? h('div', { class: 'label' }, 'Tags') : '', tags.map(t => nav('tag', 'tag', t, t)), syncBadge());
}
/** Draw the library. `soft` is for changes that arrive by themselves: a search box in use is then left alone, or its keyboard would close. */
async function library(soft) {
  if (editor || dragging()) return; // a drag redraws when it ends
  const oldSide = root.querySelector('.sidebar'), sideScroll = oldSide?.scrollTop || 0;
  if (soft && oldSide && document.activeElement?.id === 'search') { const s = sidebar(); oldSide.replaceWith(s); s.scrollTop = sideScroll; return refill(); }
  const job = ++drawJob, focus = document.activeElement?.id === 'search', grid = h('div', { class: 'grid' });
  const here = where.kind === 'folder' ? Store.liveFolder(where.id) : null; if (where.kind === 'folder' && !here) where.id = null;
  const crumbs = []; for (let f = here; f && crumbs.length < 30; f = Store.liveFolder(f.parent)) crumbs.unshift(f);
  const search = h('input', { id: 'search', type: 'search', placeholder: 'Search notes', value: query, 'aria-label': 'Search notes', oninput: e => { query = e.target.value; clearTimeout(search.t); search.t = setTimeout(fill, 200); } });
  const oldScroll = root.querySelector('.main')?.scrollTop || 0;
  setKids(root, h('div', { class: 'library' },
    sidebar(),
    h('div', { class: 'scrim', onclick: () => document.body.classList.remove('nav-open') }),
    h('main', { class: 'main' },
      h('div', { class: 'bar' }, btn('menu', 'Show sidebar', () => document.body.classList.toggle('nav-open'), { class: 'icon burger' }),
        h('nav', { class: 'crumbs' }, where.kind === 'folder' ? [h('button', { 'data-drop': '', onclick: () => go({ kind: 'folder', id: null }) }, 'My notes'), crumbs.map(f => [h('span', {}, '/'), h('button', { 'data-drop': f.id, onclick: () => go({ kind: 'folder', id: f.id }) }, f.name)])] : h('b', {}, where.kind === 'tag' ? `Tag: ${where.id}` : NAMES[where.kind])),
        search),
      h('div', { class: 'bar' },
        where.kind === 'trash' ? h('button', { class: 'danger', onclick: emptyTrash }, 'Empty trash') : [h('button', { class: 'primary', onclick: newNote }, icon('plus', 18), 'New note'), h('button', { onclick: () => newFolder(where.kind === 'folder' ? where.id : null) }, icon('folder', 18), 'New folder'), h('button', { onclick: importFiles }, icon('share', 18), 'Import')],
        here ? btn('more', 'Folder options', e => folderMenu(e.currentTarget, here)) : '',
        h('label', { class: 'sort' }, 'Sort ', h('select', { onchange: e => { sort = e.target.value; Store.setKv('sort', sort); fill(); } }, [['updated', 'Last edited'], ['created', 'Created'], ['title', 'Name']].map(([v, l]) => h('option', { value: v, selected: sort === v }, l))))),
      grid)));
  root.querySelector('.main').scrollTop = oldScroll; root.querySelector('.sidebar').scrollTop = sideScroll; refill = fill; if (focus) { search.focus(); search.setSelectionRange(query.length, query.length); }
  await fill();

  async function fill() {
    const mine = job, q = query.trim().toLowerCase(); let list = visibleNotes(); const found = new Map();
    if (q) {
      for (const t of await Store.all('text')) { const l = !found.has(t.note) && matchLines(t.hw || [], q)[0]; if (l) found.set(t.note, { page: t.id, spot: l, text: '\u270e ' + l.t }); const i = t.text.toLowerCase().indexOf(q); if (i >= 0 && (!found.has(t.note) || found.get(t.note).spot)) found.set(t.note, { page: t.id, text: t.text.slice(Math.max(0, i - 25), i + 60).replace(/\s+/g, ' ') }); }
      list = list.filter(n => found.has(n.id) || n.title.toLowerCase().includes(q) || n.tags.some(t => t.toLowerCase().includes(q)));
    }
    if (mine !== drawJob) return;
    const subs = where.kind === 'folder' ? q ? [...Store.folders.values()].filter(f => !f.deleted && f.name.toLowerCase().includes(q)) : Store.childFolders(where.id) : [];
    setKids(grid, ...subs.map(folderCard), ...list.map(n => noteCard(n, found.get(n.id))));
    if (!subs.length && !list.length) grid.append(h('div', { class: 'empty' }, h('b', {}, q ? 'No matches' : where.kind === 'trash' ? 'Trash is empty' : 'Nothing here yet'), h('p', {}, q ? Hand.state.on ? 'Newly written pages become searchable a little after you stop writing.' : 'Handwriting is not included yet. Turn on handwriting search in Settings and backup.' : where.kind === 'trash' ? '' : 'Create a note or import a PDF to start.')));
  }
}
function folderCard(f) {
  const n = live().filter(x => !x.trashed && x.folder === f.id).length + Store.childFolders(f.id).length;
  return h('div', { class: 'card folder', 'data-drop': f.id, 'data-edges': query ? null : 'x' }, handle(h('button', { class: 'pic', onclick: () => go({ kind: 'folder', id: f.id }), 'aria-label': `Open folder ${f.name}` }, h('span', { style: { color: f.color || '#5b8def' } }, icon('folder', 72))), f),
    h('div', { class: 'meta' }, h('div', {}, h('b', {}, f.name), h('small', {}, `${n} item${n === 1 ? '' : 's'}`)), btn('more', `Options for ${f.name}`, e => folderMenu(e.currentTarget, f))));
}
const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { io.unobserve(e.target); e.target.load(); } }), { rootMargin: '300px' });
function noteCard(n, hit) {
  const img = h('img', { alt: '' }), open = () => n.trashed ? toast('Restore this note to open it') : edit(n, hit?.page, hit?.spot);
  img.load = async () => {
    try {
      let t = await Store.get('thumbs', n.id);
      if (!t || t.stamp !== n.touched) {
        const p = await Store.getPage(n.pages[0]); if (!p) return; const c = h('canvas'); c.width = 320; c.height = Math.round(320 * p.h / p.w); await drawThumb(c, p, n);
        t = { stamp: n.touched, url: c.toDataURL('image/jpeg', 0.8) }; await Store.put('thumbs', t, n.id);
      }
      img.src = t.url;
    } catch { /* A missing preview is harmless. */ }
  };
  io.observe(img);
  return h('div', { class: 'card' }, h('button', { class: 'pic', onclick: open, 'aria-label': `Open ${n.title}` }, img),
    h('div', { class: 'meta' }, h('div', {}, h('b', {}, n.fav ? '★ ' : '', n.title), h('small', {}, hit ? hit.text : `${new Date(modified(n)).toLocaleDateString([], { dateStyle: 'medium' })}, ${n.pages.length} page${n.pages.length === 1 ? '' : 's'}`), n.tags.length ? h('small', { class: 'tags' }, n.tags.map(t => '#' + t).join(' ')) : ''),
      btn('more', `Options for ${n.title}`, e => noteMenu(e.currentTarget, n))));
}

// ---------- library actions ----------
const target = () => where.kind === 'folder' ? where.id : null;
async function newNote() {
  // No waiting before the dialog opens, or the keyboard would not come up on iPad.
  const r = await choosePaper('New note', paper, false, `Note ${new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })}`); if (!r) return;
  const { title, ...v } = r; paper = v; Store.setKv('paper', v);
  const n = await Store.createNote({ title, folder: target(), pages: [Store.newPage(v)], tags: where.kind === 'tag' ? [where.id] : [] });
  edit(n);
}
async function newFolder(parent) { const name = await ask('New folder', '', 'Create'); if (!name) return; if (parent) expanded.add(parent); await Store.saveFolder({ id: uid(), name, parent, color: '#5b8def', deleted: false }); }
async function importFiles() {
  const files = await pickFile('application/pdf,.pdf,image/*,.noteful,.zip,application/zip', true); if (!files.length) return; const note = h('div', { class: 'toast' }); document.querySelector('#toasts').append(note);
  for (const f of files) {
    try {
      note.textContent = `Importing ${f.name}…`;
      if (isNoteful(f)) {
        const r = await importNoteful(f, target(), (i, n, name) => { note.textContent = `Importing ${i} of ${n}: ${name}`; });
        await dialog('Import finished', () => [h('p', {}, `${r.added} note${r.added === 1 ? '' : 's'} added.${r.skipped ? ` ${r.skipped} already here.` : ''}`),
          r.problems.length ? [h('p', {}, 'These did not come across completely:'), h('ul', { class: 'status' }, r.problems.map(p => h('li', {}, p)))] : '']);
        continue;
      }
      if (f.size > 50e6) toast(`${f.name} is over 50 MB. GitHub may struggle to back it up`);
      const title = f.name.replace(/\.[^.]+$/, '');
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) await Store.createNote({ title, folder: target(), pages: await importPdf(f, (i, n) => { note.textContent = `Importing ${f.name}: page ${i} of ${n}`; }) });
      else { const im = await importImage(f), s = Math.min(560 / im.w, 740 / im.h), p = Store.newPage({ tpl: 'blank', items: [{ id: uid(), t: 'i', asset: im.asset, x: 26, y: 26, w: im.w * s, h: im.h * s, l: 'base', z: Date.now(), u: Date.now() }] }); const n = await Store.createNote({ title, folder: target(), pages: [p] }); n.assets.push(im.asset); await Store.saveNote(n); }
    } catch (e) { toast(e.message || `Could not import ${f.name}`); }
  }
  note.remove();
}
function folderMenu(a, f) {
  const list = Store.childFolders(f.parent), i = list.findIndex(x => x.id === f.id);
  menu(a, [['text', 'Rename', async () => { const v = await ask('Rename folder', f.name); if (v) Store.saveFolder({ ...f, name: v }); }],
    ['star', 'Color', () => dialog('Folder color', close => h('div', { class: 'swatches' }, ['#5b8def', '#e25c5c', '#e59a3c', '#4caf7a', '#9a6fe0', '#e07bb0', '#7c8794'].map(c => h('button', { class: 'swatch', style: { background: c }, 'aria-label': c, onclick: () => { Store.saveFolder({ ...f, color: c }); close(); } }))))],
    ['folder', 'Move', async () => { const p = await chooseFolder(`Move "${f.name}"`, f.id); if (p !== undefined && p !== shown(f.parent)) Store.saveFolder({ ...f, parent: p, pos: undefined }); }],
    i > 0 && ['up', 'Move up', () => Store.placeFolder(f.id, shown(f.parent), list[i - 1].id)], i < list.length - 1 && ['down', 'Move down', () => Store.placeFolder(f.id, shown(f.parent), list[i + 2]?.id)],
    ['trash', 'Delete', async () => {
      const inside = [...Store.folders.values()].filter(x => !x.deleted && Store.inFolder(x.id, f.id)), ids = new Set(inside.map(x => x.id)), ns = live().filter(n => !n.trashed && ids.has(n.folder));
      if (!await confirmBox(`Delete "${f.name}"?`, `${ns.length} note${ns.length === 1 ? '' : 's'} inside will move to Trash.`, 'Delete', true)) return;
      for (const n of ns) await Store.setNote(n, { trashed: Date.now() }); for (const x of inside) await Store.saveFolder({ ...x, deleted: true }); if (ids.has(where.id)) go({ kind: 'folder', id: Store.liveFolder(f.parent)?.id || null });
    }, 'danger']]);
}
function noteMenu(a, n) {
  if (n.trashed) return menu(a, [['undo', 'Restore', () => Store.setNote(n, { trashed: 0 })], ['trash', 'Delete forever', async () => { if (await confirmBox(`Delete "${n.title}" forever?`, 'It leaves every device. If it was synced, older copies stay in the GitHub history.', 'Delete', true)) Store.purgeNote(n); }, 'danger']]);
  menu(a, [['star', n.fav ? 'Remove favorite' : 'Favorite', () => Store.setNote(n, { fav: !n.fav })], ['text', 'Rename', async () => { const v = await ask('Rename note', n.title); if (v) Store.setNote(n, { title: v }); }],
    ['folder', 'Move', async () => { const p = await chooseFolder(`Move "${n.title}"`); if (p !== undefined) Store.setNote(n, { folder: p }); }],
    ['tag', 'Tags', () => dialog('Tags', close => { const i = h('input', { value: n.tags.join(', '), placeholder: 'biology, exam', 'data-focus': true, 'aria-label': 'Tags, separated by commas' }); return h('form', { onsubmit: e => { e.preventDefault(); Store.setNote(n, { tags: [...new Set(i.value.split(',').map(t => t.trim().replace(/^#/, '')).filter(Boolean))] }); close(); } }, h('p', { class: 'hint' }, 'Separate tags with commas.'), i, h('div', { class: 'row end' }, h('button', { class: 'primary' }, 'Save'))); })],
    ['copy', 'Duplicate', () => Store.duplicateNote(n)], ['share', 'Export PDF', () => exportNote(n)],
    ['trash', 'Move to Trash', async () => { await Store.setNote(n, { trashed: Date.now() }); toast('Moved to Trash', { label: 'Undo', run: () => Store.setNote(n, { trashed: 0 }) }); }, 'danger']]);
}
const chooseFolder = (title, not) => dialog(title, close => {
  const list = (p, d) => Store.childFolders(p).filter(f => f.id !== not).map(f => [h('button', { class: 'pick', style: { paddingLeft: 14 + d * 18 + 'px' }, onclick: () => close(f.id) }, icon('folder', 18), f.name), list(f.id, d + 1)]);
  return h('div', {}, h('button', { class: 'pick', onclick: () => close(null) }, icon('folder', 18), 'My notes'), list(null, 1));
});
async function emptyTrash() { const t = live().filter(n => n.trashed); if (t.length && await confirmBox('Empty trash?', `${t.length} note${t.length === 1 ? '' : 's'} will be deleted from every device. Synced copies stay in the GitHub history.`, 'Delete', true)) for (const n of t) await Store.purgeNote(n); }

async function exportNote(n) {
  const wait = h('div', { class: 'toast' }, 'Making PDF…'); document.querySelector('#toasts').append(wait); await new Promise(r => setTimeout(r, 30));
  let file; try { file = new File([await buildPdf(n)], `${n.title.replace(/[\\/:*?"<>|]/g, '-')}.pdf`, { type: 'application/pdf' }); } catch (e) { return toast(`Could not make the PDF: ${e.message}`); } finally { wait.remove(); }
  const url = URL.createObjectURL(file);
  await dialog('PDF ready', close => [h('p', {}, `${file.name} (${(file.size / 1e6).toFixed(1)} MB)`), h('div', { class: 'row end' }, navigator.canShare?.({ files: [file] }) ? h('button', { class: 'primary', onclick: () => navigator.share({ files: [file] }).then(() => close(), () => {}) }, 'Share') : '', h('a', { class: 'button', href: url, download: file.name }, 'Download'))]);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function edit(n, pageId, spot) {
  if (editor) return; editor = true; document.body.classList.remove('nav-open');
  try { editor = await openEditor(root, n, { pageId, spot, exportNote, syncBadge, onClose: () => { editor = null; library(); setTimeout(applyUpdate, 500); } }); }
  catch (e) { console.error(e); editor = null; toast(`Could not open the note: ${e.message}`); library(); }
}

// ---------- settings ----------
function settings() {
  return dialog('Settings and backup', close => {
    const box = h('div', { class: 'settings' });
    const draw = () => {
      const c = Sync.config(), s = Sync.state, link = (href, t) => h('a', { href, target: '_blank', rel: 'noopener' }, t);
      const name = h('input', { value: Store.device.name, 'aria-label': 'Device name', onchange: () => { Store.device.name = name.value.trim() || 'Device'; Store.setKv('device', Store.device); } });
      if (c) {
        const url = `https://github.com/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`;
        setKids(box, h('h3', {}, 'GitHub backup'), h('p', {}, 'Connected to ', link(url, `${c.owner}/${c.repo}`)),
          h('ul', { class: 'status' }, h('li', {}, s.last ? `Last sync: ${new Date(s.last).toLocaleString()}` : 'Not synced yet'), h('li', {}, Store.dirty.size ? `${Store.dirty.size} change${Store.dirty.size === 1 ? '' : 's'} only on this device` : 'All editable notes are on GitHub'), h('li', {}, Sync.pendingPdfs() ? `${Sync.pendingPdfs()} PDF${Sync.pendingPdfs() === 1 ? '' : 's'} waiting to update` : 'All PDFs are up to date'), s.error ? h('li', { class: 'bad' }, s.error) : '', s.problems.map(p => h('li', { class: 'bad' }, p))),
          h('div', { class: 'row' }, h('button', { class: 'primary', disabled: s.phase === 'syncing', onclick: () => Sync.syncNow() }, s.phase === 'syncing' ? 'Syncing…' : 'Sync everything now'), h('button', { onclick: async () => { if (await confirmBox('Disconnect GitHub?', 'Notes stay on this device and on GitHub, but stop syncing. The token is removed from this device.', 'Disconnect', true)) { await Sync.disconnect(); draw(); } } }, 'Disconnect')),
          h('h3', {}, 'Recovery'), h('p', {}, 'Your PDFs and every older version are in ', link(`${url}/commits`, 'the repository history'), '. You can download them all with Code, then Download ZIP.'),
          h('button', { onclick: async () => { await Sync.redownload(); if (!s.error) toast('Library rebuilt from GitHub'); } }, 'Rebuild library from GitHub'), h('p', { class: 'hint' }, 'Downloads everything again and merges it with what is here. Nothing on this device is removed.'));
      } else {
        const owner = h('input', { placeholder: 'GitHub username', autocapitalize: 'off', autocomplete: 'off', required: true, 'aria-label': 'GitHub username' }), repo = h('input', { value: 'noteful-data', autocapitalize: 'off', required: true, 'aria-label': 'Repository name' }), token = h('input', { type: 'password', placeholder: 'github_pat_…', autocomplete: 'off', required: true, 'aria-label': 'Access token' }), err = h('p', { class: 'bad' }), go = h('button', { class: 'primary' }, 'Connect and sync');
        setKids(box, h('h3', {}, 'Back up to GitHub'), h('p', {}, 'Until you connect, notes exist only on this device.'), h('ol', {}, h('li', {}, link('https://github.com/new?name=noteful-data&visibility=private', 'Create a private repository'), ' named noteful-data.'), h('li', {}, link('https://github.com/settings/personal-access-tokens/new', 'Create a fine-grained token'), '. Choose Only select repositories, pick noteful-data, and set Contents to Read and write.'), h('li', {}, 'Paste the token here. It is stored only on this device.')),
          h('form', { onsubmit: async e => { e.preventDefault(); err.textContent = ''; go.disabled = true; go.textContent = 'Connecting…'; try { await Sync.connect(owner.value, repo.value, token.value); draw(); library(); } catch (x) { err.textContent = x.message; go.disabled = false; go.textContent = 'Connect and sync'; } } }, h('label', {}, 'GitHub username', owner), h('label', {}, 'Repository', repo), h('label', {}, 'Token', token), err, h('div', { class: 'row end' }, go)));
      }
      box.append(h('h3', {}, 'Handwriting search'), handwritingBox(), h('h3', {}, 'This device'), h('label', {}, 'Name shown in the sync history', name), h('p', { class: 'hint' }, matchMedia('(display-mode: standalone)').matches ? 'Installed on this device.' : 'On iPad: tap Share, then Add to Home Screen. Safari may clear notes kept in a normal tab, so install before taking real notes.'));
    };
    const on = () => { if (!box.isConnected) return Store.events.removeEventListener('sync', on); if (Sync.config()) draw(); };
    draw(); setTimeout(() => Store.events.addEventListener('sync', on)); return box;
  });
}

function handwritingBox() {
  const el = h('div', {}), draw = () => {
    if (el.was && !el.isConnected) return Store.events.removeEventListener('handwriting', draw); if (el.isConnected) el.was = true;
    const s = Hand.state, text = s.phase === 'loading' ? `Getting the handwriting reader ready: ${Math.round(s.progress * 100)}%` : s.phase === 'reading' ? `Reading your handwriting: ${s.left} note${s.left === 1 ? '' : 's'} to go` : s.phase === 'ready' ? 'On. New writing is read a few seconds after you stop.' : 'Finds words you wrote by hand. They are read on this device and never sent to a recognition service. Works best with English.';
    setKids(el, h('p', {}, text), s.error ? h('p', { class: 'bad' }, s.error) : '', s.on && s.phase !== 'error' ? h('button', { onclick: () => Hand.turnOff() }, 'Turn off') : h('button', { class: 'primary', onclick: () => Hand.turnOn() }, s.phase === 'error' ? 'Try again' : `Turn on (downloads ${Hand.SIZE_MB} MB once)`));
  };
  Store.events.addEventListener('handwriting', draw); draw(); setTimeout(draw); return el;
}

// ---------- start ----------
async function start() {
  // One tab at a time: two would overwrite each other's copy of a note.
  if (navigator.locks) {
    const got = await new Promise(ok => navigator.locks.request('noteful2', { ifAvailable: true }, l => { ok(!!l); return l ? new Promise(() => {}) : null; }));
    if (!got) { setKids(root, h('div', { class: 'empty full' }, h('b', {}, 'Noteful2 is open in another tab'), h('p', {}, 'Close the other one, then reload here.'), h('button', { class: 'primary', onclick: () => location.reload() }, 'Reload'))); return; }
  }
  await Store.open(); sort = await Store.kv('sort', 'updated'); paper = await Store.kv('paper', paper); navigator.storage?.persist?.().catch(() => {});
  let warned = 0; Store.events.addEventListener('save-error', e => { console.error(e.detail); if (Date.now() - warned > 5000) { warned = Date.now(); toast('Could not save! The device may be out of storage. Export this note before closing it.'); } });
  let t; const refresh = () => { if (!editor) { clearTimeout(t); t = setTimeout(() => { if (dragging()) return refresh(); if (!editor && !document.querySelector('.menu')) library(true); }, dragging() ? 300 : 60); } };
  Store.events.addEventListener('change', refresh); Store.events.addEventListener('remote-change', refresh);
  await Audio.salvage().catch(console.error); await library(); await Sync.init(); Store.emit('sync'); await Hand.init();
  if ('serviceWorker' in navigator && location.protocol === 'https:') offline().catch(e => { console.error('Offline setup failed:', e); toast('Could not set up offline use. The app will try again next time it opens'); });
}
/** A new version of the app waits here until switching to it cannot interrupt anything. */
let update = null;
const calm = () => !editor && !dragging() && !document.querySelector('dialog[open],.menu') && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
function applyUpdate() {
  if (!update || !calm()) return; const w = update; update = null;
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true }); w.postMessage('activate');
}
async function offline() {
  const reg = await navigator.serviceWorker.register('./sw.js'), ready = w => { update = w; applyUpdate(); };
  if (reg.waiting && navigator.serviceWorker.controller) ready(reg.waiting);
  reg.addEventListener('updatefound', () => { const w = reg.installing; w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) ready(w); }); });
  // An app on the Home Screen can stay open for days, so look again whenever it comes back.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { reg.update().catch(() => {}); applyUpdate(); } });
  setInterval(applyUpdate, 3000);
}
start().catch(e => { console.error(e); setKids(root, h('div', { class: 'empty full' }, h('b', {}, 'Noteful2 could not start'), h('p', {}, e.message), h('button', { onclick: () => location.reload() }, 'Try again'))); });
