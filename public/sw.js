// Service worker sederhana: menyimpan logo/ikon agar cepat; data keuangan TIDAK disimpan di cache.
const CACHE = 'keuangan-tda-v1';
const ASSETS = ['/img/logo-tda.png', '/img/lets.png', '/img/icon-192.png', '/img/icon-512.png', '/manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (ASSETS.includes(u.pathname)) {
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
    return;
  }
  // Halaman & data selalu dari server (aman untuk data keuangan); tampilkan pesan jika offline
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => new Response(
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:sans-serif;padding:40px;text-align:center;color:#0f2350"><h2>Tidak ada koneksi</h2><p>Sambungkan internet lalu buka lagi Laporan Keuangan TDA Bandung.</p></body>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
  }
});
