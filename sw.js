// Keeps the app itself available offline. Notes live in IndexedDB, not here.
// Change VERSION with every release so installed copies update.
const VERSION = 'noteful2-v25';
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  ...['app', 'audio', 'clipboard', 'editor', 'handwriting', 'ink', 'merge', 'noteful', 'ocr-worker', 'pdf', 'reorder', 'search', 'store', 'sync', 'ui'].map(f => `js/${f}.js`), 'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/pdf-lib.min.js', 'vendor/ocr/ort.wasm.min.mjs', 'vendor/ocr/ort-wasm-simd-threaded.mjs'];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('noteful2-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('message', e => { if (e.data === 'activate') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.href.startsWith(self.registration.scope)) return;
  e.respondWith(caches.open(VERSION).then(async c => await c.match(e.request, { ignoreSearch: true }) || fetch(e.request)));
});
