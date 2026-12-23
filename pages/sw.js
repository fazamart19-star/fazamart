/* Service worker Faza Mart (GitHub Pages).
 * - Hanya menangani GET ke origin sendiri (halaman, manifest, ikon).
 * - Panggilan API ke script.google.com, font, dan foto Drive TIDAK disentuh:
 *   data usaha selalu langsung dari server, tidak pernah disimpan di cache SW.
 * - Halaman: network-first (deploy baru langsung terpakai), cadangan cache saat offline.
 * __BUILD_VERSION__ diganti hash build oleh tools/build-pages.js → cache lama dibuang otomatis.
 */
'use strict';

const CACHE = 'fazamart-__BUILD_VERSION__';
const SHELL = [
  './',
  'manifest.webmanifest',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/favicon-32.png',
  'assets/icons/favicon.ico',
  'assets/icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.indexOf('fazamart-') === 0 && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;  // API, font, Drive: biarkan browser

  // Halaman publik (kartu member, kartu owner, toko): selalu dari jaringan. Jangan sampai tersimpan sebagai './' (halaman aplikasi).
  if (/\/(member|owner|toko)\.html$/.test(url.pathname)) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put('./', copy));
          }
          return res;
        })
        .catch(() => caches.match('./').then(hit => hit || Response.error()))
    );
    return;
  }

  // Aset statis: cache dulu, perbarui di belakang layar
  event.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(req, copy));
        }
        return res;
      });
      if (hit) { net.catch(() => {}); return hit; }  // offline: tetap pakai cache, tanpa error
      return net;
    })
  );
});
