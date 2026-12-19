// phone/sw.js: keeps the app (and pdf.js) available offline. Google API calls are never cached.
// VERSION is stamped by tools/build-phone.ps1 on every build, so a new release replaces the old cache.
const VERSION = '20261219234646-4847609';
const CACHE = 'lumen-' + VERSION;
const CORE = [
  './', 'index.html', 'app.css', 'manifest.webmanifest', 'welcome.svg', 'privacy.html',
  'icons/icon-192.png', 'icons/apple-touch-icon.png',
  'js/main.js', 'js/db.js', 'js/auth.js', 'js/ui.js', 'js/library-view.js', 'js/reader.js', 'js/highlights.js', 'js/store.js',
  'js/sync/merge.js', 'js/sync/library.js', 'js/sync/drive.js', 'js/sync/engine.js',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs', 'vendor/pdfjs/pdf_viewer.mjs', 'vendor/pdfjs/pdf_viewer.css',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('lumen-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Google, the Worker: straight to network
  if (url.search && url.searchParams.has('code')) return;                  // the sign-in return
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(res => {
    // Fonts, cmaps and other pdf.js files are cached the first time they're needed.
    if (res.ok && url.pathname.includes('/vendor/')) {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
    }
    return res;
  })));
});
