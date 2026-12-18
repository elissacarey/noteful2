// Audio recording. Chunks are stored every second, so a crash loses almost nothing.
import * as Store from './store.js';
import { uid } from './merge.js';

let rec = null;
export const recording = () => rec;

export async function start(note) {
  if (rec) return;
  if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('This browser cannot record audio');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const type = ['audio/mp4', 'audio/webm'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  const r = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 64000 } : {});
  const me = rec = { id: uid(), note: note.id, start: Date.now(), r, stream, type: r.mimeType || type || 'audio/mp4', writes: [] };
  r.ondataavailable = e => {
    if (e.data.size) me.writes.push(e.data.arrayBuffer().then(buf => Store.put('chunks', { rec: me.id, note: me.note, start: me.start, at: Date.now(), type: me.type, buf })));
  };
  r.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    if (rec === me) rec = null;
    try { await Promise.all(me.writes); await salvage(); me.done?.(); } catch (e) { me.fail?.(e); }
    Store.emit('recording');
  };
  r.start(1000);
  Store.emit('recording');
}
export function stop() {
  const me = rec; if (!me) return Promise.resolve();
  return new Promise((ok, no) => { me.done = ok; me.fail = no; if (me.r.state !== 'inactive') me.r.stop(); else ok(); });
}
/** Join stored chunks into finished recordings. Also runs at launch, after a crash. */
export async function salvage() {
  const list = await Store.all('chunks'), groups = new Map();
  for (const c of list) if (c.rec !== rec?.id) { if (!groups.has(c.rec)) groups.set(c.rec, []); groups.get(c.rec).push(c); }
  for (const [id, cs] of groups) {
    const n = Store.notes.get(cs[0].note);
    if (n && !n.deleted && !n.recordings.some(r => r.id === id)) {
      const buf = await new Blob(cs.map(c => c.buf)).arrayBuffer(), asset = await Store.addAsset(buf, cs[0].type);
      n.recordings = [...n.recordings, { id, asset, start: cs[0].start, dur: Math.max(1, (cs.at(-1).at - cs[0].start) / 1000) }];
      n.assets = [...new Set([...n.assets, asset])];
      await Store.saveNote(n);
    }
  }
  if (groups.size) {
    const ks = await Store.keys('chunks'), vs = await Store.all('chunks');
    for (let i = 0; i < ks.length; i++) if (groups.has(vs[i]?.rec)) await Store.del('chunks', ks[i]);
  }
}
