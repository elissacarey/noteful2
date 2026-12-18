// In-memory GitHub for testing sync in a local browser. Not loaded by the app.
// Usage from the console: (await import('./tests/fake-github.js')).install()
const K = 'fake-github';
const sha = async (t, bytes) => { const p = new TextEncoder().encode(`${t} ${bytes.length}\0`), a = new Uint8Array(p.length + bytes.length); a.set(p); a.set(bytes, p.length); return [...new Uint8Array(await crypto.subtle.digest('SHA-1', a))].map(b => b.toString(16).padStart(2, '0')).join(''); };
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const un64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export let db = JSON.parse(sessionStorage.getItem(K) || 'null') || { head: null, blobs: {}, trees: {}, commits: {}, private: true };
export const save = () => { try { sessionStorage.setItem(K, JSON.stringify(db)); } catch { /* too big to keep across reloads */ } };
export const log = []; export const hooks = {};
export async function blob(u) { const s = await sha('blob', u); db.blobs[s] = b64(u); return s; }
export async function commit(tree, parents, message) { const t = await sha('tree', new TextEncoder().encode(JSON.stringify(tree))); db.trees[t] = tree; const c = await sha('commit', new TextEncoder().encode(t + parents + message + Math.random())); db.commits[c] = { tree: t, parents, message }; return c; }
export const files = () => db.head ? db.trees[db.commits[db.head].tree] : {};
export const read = p => un64(db.blobs[files()[p]]);
export const readJson = p => JSON.parse(new TextDecoder().decode(read(p)));
/** Commit as if another device had pushed. */
export async function push(changes, message = 'other device') { const t = { ...files() }; for (const [p, v] of Object.entries(changes)) { if (v === null) delete t[p]; else t[p] = await blob(new TextEncoder().encode(v)); } db.head = await commit(t, [db.head], message); save(); }
const R = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
export function install() {
  const real = window.fetch;
  window.fetch = async (url, o = {}) => {
    if (!String(url).startsWith('https://api.github.com')) return real(url, o);
    const path = new URL(url).pathname.replace(/^\/repos\/[^/]+\/[^/]+/, ''), m = o.method || 'GET', body = o.body && JSON.parse(o.body); log.push(`${m} ${path}`);
    if (hooks.before) { const r = await hooks.before(m, path, body); if (r) return r; }
    if (o.headers.Authorization !== 'Bearer test-token') return R(401, { message: 'Bad credentials' });
    if (path === '') return R(200, { private: db.private, default_branch: 'main', permissions: { push: true } });
    if (path === '/git/ref/heads/main') return db.head ? R(200, { object: { sha: db.head } }) : R(409, { message: 'Git Repository is empty.' });
    if (path === '/contents/README.md' && m === 'PUT') { db.head = await commit({ 'README.md': await blob(un64(body.content)) }, [], body.message); save(); return R(201, { commit: { sha: db.head } }); }
    let x;
    if ((x = path.match(/^\/git\/commits\/(\w+)$/))) return db.commits[x[1]] ? R(200, { tree: { sha: db.commits[x[1]].tree } }) : R(404, {});
    if ((x = path.match(/^\/git\/trees\/(\w+)$/))) return R(200, { truncated: false, tree: Object.entries(db.trees[x[1]]).map(([path, sha]) => ({ path, sha, type: 'blob' })) });
    if ((x = path.match(/^\/git\/blobs\/(\w+)$/))) return db.blobs[x[1]] !== undefined ? new Response(un64(db.blobs[x[1]])) : R(404, {});
    if (path === '/git/blobs') { const s = await blob(un64(body.content)); save(); return R(201, { sha: s }); }
    if (path === '/git/trees') {
      const t = { ...db.trees[body.base_tree] }, seen = new Set();
      for (const e of body.tree) { if (seen.has(e.path)) return R(422, { message: 'duplicate path ' + e.path }); seen.add(e.path); if (e.sha === null) { if (!t[e.path]) return R(422, { message: 'cannot delete ' + e.path }); delete t[e.path]; } else { t[e.path] = e.sha || await blob(new TextEncoder().encode(e.content)); if (!db.blobs[t[e.path]]) return R(422, { message: 'missing blob' }); } }
      const s = await sha('tree', new TextEncoder().encode(JSON.stringify(t))); db.trees[s] = t; save(); return R(201, { sha: s });
    }
    if (path === '/git/commits') { const s = await commit(db.trees[body.tree], body.parents, body.message); save(); return R(201, { sha: s }); }
    if (path === '/git/refs/heads/main') { if (db.commits[body.sha].parents[0] !== db.head) return R(422, { message: 'Update is not a fast forward' }); db.head = body.sha; save(); return R(200, {}); }
    return R(404, { message: 'fake: ' + path });
  };
}
