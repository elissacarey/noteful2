// Reads text or a picture copied in another app, or on a nearby Mac that shares its clipboard.
const FILE_OR_LINK = /^(https?:\/\/\S+|[^\n]+\.(png|jpe?g|gif|heic|webp|tiff?|bmp))$/i;
const plain = html => { const d = new DOMParser().parseFromString(html.replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\b[^>]*>/gi, '$&\n'), 'text/html'); d.querySelectorAll('script,style').forEach(x => x.remove()); return d.body.textContent; };
const tidy = s => s.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/^\n+|\s+$/g, '');

/** Choose what to paste. Copied text often brings a picture of itself, and a copied picture its name or address. */
function choose(text, html, image) {
  text = tidy(text || ''); if (image && (!text || FILE_OR_LINK.test(text))) return { image: new File([image], 'The copied picture', { type: image.type }) };
  text ||= tidy(html ? plain(html) : ''); return text ? { text } : null;
}
/** Must be called straight from a tap: browsers ask, or refuse, otherwise. */
export async function readClipboard() {
  const c = navigator.clipboard; if (!c) throw new Error('This browser does not let the app paste');
  if (!c.read) return choose(await c.readText());
  let text, html, image;
  for (const it of await c.read()) {
    const get = async t => it.types.includes(t) ? (await it.getType(t)) : null, pic = it.types.find(t => t.startsWith('image/') && t !== 'image/svg+xml');
    text ||= await (await get('text/plain'))?.text(); html ||= await (await get('text/html'))?.text(); if (!image && pic) image = await get(pic);
  }
  return choose(text, html, image);
}
/** The same choice for a keyboard paste. */
export const fromEvent = d => choose(d.getData('text/plain'), d.getData('text/html'), [...d.files].find(f => f.type.startsWith('image/')));
