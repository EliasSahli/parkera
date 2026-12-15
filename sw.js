// Service worker: cachar bara appens egna filer så att den startar snabbt.
// All data (adresser, parkeringar, karta) hämtas alltid färskt från nätet.
const CACHE = 'framme-v2.1.0';
const SHELL = ['./', 'index.html', 'tokens.css', 'style.css', 'theme.js', 'icons.js', 'fonts/Figtree.woff2', 'icons/framme-mark.svg', 'icons/apple-touch-icon.png', 'app.js', 'core.js', 'sources.js', 'rules.js', 'config.js', 'geometry.js', 'tiles.js', 'nobil.js', 'logbook.js', 'cluster.js', 'merge.js', 'intro.js', 'panel.js', 'license.js', 'biz.js', 'crm.js', 'vault.js', 'gh.js', 'map.js', 'mapstyle.js', 'manifest.webmanifest', 'icons/icon-192.png',
  'vendor/maplibre-gl-5.24.1/maplibre-gl.js', 'vendor/polygon-clipping.js', 'vendor/maplibre-gl-5.24.1/maplibre-gl.css'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  // Licenser och admin cachas aldrig: en avstängd licens ska inte leva kvar i telefonen
  if (url.pathname.includes('/data/licenses/') || url.pathname.includes('/data/crm') || url.pathname.endsWith('admin.html') || url.pathname.endsWith('admin.js')) return;
  // Nätet först, cache som reserv – så nya versioner syns direkt
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});
