// App shell cache, runtime cache for map tiles. Live bus data is never cached.
const VERSION = 'blm-v12';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/gtfsrt.js', 'js/route.js', 'js/timetable.js', 'js/sun.js',
  'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'vendor/three.min.js', 'js/bus3d.js', 'js/landmarks.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/badge-96.png', 'data/T801.json', 'data/landmarks.json'];
const TILE_CACHE = 'blm-tiles', TILE_LIMIT = 1500;

// 'reload' skips the browser's own cache, which may still hold the previous version's files
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== TILE_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - TILE_LIMIT; i++) await cache.delete(keys[i]);
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname === 'api.data.gov.my') return; // live data: network only
  if (url.origin === location.origin) {
    if (url.pathname.includes('/data/')) { // timetable: network first
      e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(VERSION).then(x => x.put(e.request, c)); return r; })
        .catch(() => caches.match(e.request)));
      return;
    }
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
    return;
  }
  if (/openfreemap\.org|fonts\.(googleapis|gstatic)\.com/.test(url.hostname)) { // map tiles, glyphs, fonts
    e.respondWith(caches.open(TILE_CACHE).then(async cache => {
      const hit = await cache.match(e.request);
      const net = fetch(e.request).then(r => { if (r.ok) { cache.put(e.request, r.clone()); trim(cache); } return r; }).catch(() => hit);
      return hit || net;
    }));
  }
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow('./');
  }));
});
