const CACHE = 'laadkosten-v11';
const SHELL = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'avatars/bent.svg', 'avatars/hannah.webp', 'app.css', 'js/app.js', 'js/split.js', 'js/tessie.js', 'sample.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Alleen eigen bestanden cachen; Tessie-API-calls nooit (bevatten het token).
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => { const copy = res.clone(); if (res.ok) caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./')))
  );
});
