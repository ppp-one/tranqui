/* Tranqui service worker: keeps the app and its data on the device, so it works with no connection.
   App files: from the cache, updated in the background. Raise the number in version.js when you publish new app files.
   Data files (data/<city>/*.<hash>.*): names change when the content changes, so a cached copy is always correct.
   The map file is read in parts (HTTP range requests); these come from the full cached copy once it is saved. */
importScripts('version.js');
const VERSION = 'tranqui-' + self.TRANQUI_VERSION, DATA = 'tranqui-data';
const SHELL = ['./', 'index.html', 'version.js', 'app.css', 'app.js', 'cities.js', 'nav.js', 'router.js', 'data.js', 'search.js', 'worker.js', 'manifest.webmanifest',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/protomaps-leaflet.js',
  'fonts/barlow-latin-400-normal.woff2', 'fonts/barlow-latin-500-normal.woff2', 'fonts/barlow-latin-600-normal.woff2', 'fonts/barlow-semi-condensed-latin-600-normal.woff2',
  'icons/icon-192.png', 'icons/apple-touch-icon.png'];

// cache: 'reload' skips the browser's own HTTP cache, so a new version never stores an old file
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== DATA).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (/\/data\/(.+\/)?manifest\.json$/.test(url.pathname)) e.respondWith(manifest(req));
  else if (url.pathname.includes('/data/')) e.respondWith(data(e, req));
  else e.respondWith(caches.open(VERSION).then(async c => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; });
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  }));
});

// The manifest says which data files are current: network first, cached copy when offline.
async function manifest(req) {
  const c = await caches.open(DATA);
  try {
    const r = await fetch(req.url, { cache: 'no-cache' });
    if (r.ok) await c.put(req.url, r.clone());
    return r;
  } catch {
    return (await c.match(req.url)) || Response.error();
  }
}

async function data(e, req) {
  const c = await caches.open(DATA), key = req.url.split(/[?#]/)[0], hit = await c.match(key), range = req.headers.get('range');
  if (hit) return range ? slice(hit, range) : hit;
  if (range) return fetch(req);          // the app saves the full file; until then, read parts from the network
  const r = await fetch(key);
  if (r.ok) e.waitUntil(c.put(key, r.clone()));
  return r;
}

async function slice(res, range) {
  const b = await res.blob(), m = /bytes=(\d*)-(\d*)/.exec(range);
  if (!m) return res;
  let s = m[1] === '' ? b.size - +m[2] : +m[1], end = m[1] !== '' && m[2] !== '' ? +m[2] + 1 : b.size;
  s = Math.max(0, s); end = Math.min(end, b.size);
  if (s >= b.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${b.size}` } });
  return new Response(b.slice(s, end), { status: 206, headers: {
    'Content-Range': `bytes ${s}-${end - 1}/${b.size}`, 'Content-Length': String(end - s), 'Content-Type': 'application/octet-stream',
    ...(res.headers.get('ETag') ? { ETag: res.headers.get('ETag') } : {}) } });
}
