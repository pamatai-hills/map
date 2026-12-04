// Pamatai Hills — offline support and instant start.
// The app shell is cached per deployment (BUILD is set by tools/build-pages.mjs); every page of the app,
// /map/ and /map/lot/<LOT>/ alike, opens from it at once, even offline. Map tiles are kept as they are viewed.

const BUILD = 'dev';
const SHELL = `ph-shell-${BUILD}`;
const PLAN = 'dev'; // set at deploy time from the plan's tiles
const TILES = `ph-tiles-${PLAN}`;
const EXT = 'ph-ext-v1'; // basemap, imagery and relief tiles
const EXT_MAX = 3000;

const SHELL_FILES = [
    './',
    'index.html',
    'manifest.webmanifest',
    'css/app.css',
    'js/app.js',
    'js/i18n.js',
    'js/geo.js',
    'js/data.js',
    'js/style.js',
    'vendor/maplibre/maplibre-gl.mjs',
    'vendor/maplibre/maplibre-gl-worker.mjs',
    'vendor/maplibre/maplibre-gl.css',
    'vendor/qrcode.mjs',
    'data/pamatai-hills.json',
    'icons/icon.svg',
    'icons/icon-192.png',
    'icons/layer-plan.jpg',
    'icons/layer-lots.jpg',
    'icons/layer-satellite.jpg',
    'vendor/fonts/Noto Sans Regular/0-255.pbf',
    'vendor/fonts/Noto Sans Bold/0-255.pbf',
    'vendor/fonts/Noto Sans Italic/0-255.pbf',
    'vendor/fonts/Noto Sans Regular/256-511.pbf',
    'vendor/fonts/Noto Sans Bold/256-511.pbf',
];

const scope = new URL(self.registration.scope);

self.addEventListener('install', event => {
    // cache: 'no-cache' checks each file with the server (a cheap 304 when unchanged), so a new version is never a mix of old and new files
    event.waitUntil(caches.open(SHELL).then(cache => cache.addAll(SHELL_FILES.map(f => new Request(new URL(f, scope).href, { cache: 'no-cache' })))));
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        for (const key of await caches.keys()) {
            if ((key.startsWith('ph-shell-') && key !== SHELL) || (key.startsWith('ph-tiles-') && key !== TILES)) await caches.delete(key);
        }
        await self.clients.claim();
    })());
});

self.addEventListener('message', event => {
    if (event.data === 'skipWaiting') self.skipWaiting();
});

async function trim(cacheName, max) {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}
let trimTimer = 0;

async function cacheFirst(request, cacheName, max) {
    const cache = await caches.open(cacheName);
    const hit = await cache.match(request);
    if (hit) return hit;
    const res = await fetch(request);
    if (res.ok) {
        cache.put(request, res.clone());
        if (max) {
            clearTimeout(trimTimer);
            trimTimer = setTimeout(() => trim(cacheName, max), 5000);
        }
    }
    return res;
}

async function networkFirst(request, cacheName, timeoutMs) {
    const cache = await caches.open(cacheName);
    try {
        const res = await Promise.race([
            fetch(request),
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
        ]);
        if (res.ok) cache.put(request, res.clone());
        return res;
    } catch (err) {
        const hit = await cache.match(request);
        if (hit) return hit;
        throw err;
    }
}

const lotOf = rel => {
    const m = rel.match(/^lot\/([^/]+)\/(index\.html)?$/);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch { return null; }
};
let LOTS = null;
async function loadLots() {
    try {
        const res = await caches.open(SHELL).then(c => c.match(new URL('data/pamatai-hills.json', scope).href));
        if (res) LOTS = new Set((await res.json()).lots.map(l => l.n.toUpperCase()));
    } catch { /* lot pages then go to the network */ }
}
loadLots();
self.addEventListener('activate', event => event.waitUntil(loadLots()));

// Every page of the app is index.html; a lot page sits two folders down, so it gets <base href="../../">
async function appPage(url) {
    const cache = await caches.open(SHELL);
    const index = await cache.match(new URL('index.html', scope).href);
    if (!index) return fetch(url);
    // folders below the app: lot/75A/ and lot/75A/index.html are both two down
    const depth = url.pathname.slice(scope.pathname.length).replace(/(^|\/)index\.html$/, '$1').split('/').filter(Boolean).length;
    if (!depth) return index;
    const html = (await index.text()).replace('<!--base-->', `<base href="${'../'.repeat(depth)}">`);
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

self.addEventListener('fetch', event => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);

    if (url.origin === scope.origin) {
        if (!url.pathname.startsWith(scope.pathname)) return;
        const rel = url.pathname.slice(scope.pathname.length);
        if (req.mode === 'navigate') {
            // the app, and the page of a lot that exists (others go to the network, then to 404.html)
            if (rel === '' || rel === 'index.html' || (LOTS && LOTS.has(lotOf(rel)))) {
                event.respondWith(appPage(url));
            } else if (lotOf(rel) !== null) {
                // an unknown lot: online, 404.html turns it into a search; offline, the app does
                event.respondWith(fetch(req).catch(() => appPage(url)));
            }
            return;
        }
        if (rel.startsWith('data/plan/tiles/')) {
            event.respondWith(cacheFirst(req, TILES));
            return;
        }
        if (rel === 'data/pamatai-hills.json' || rel === 'data/pamatai-hills-lots.geojson') {
            event.respondWith(caches.open(SHELL).then(c => c.match(req)).then(hit => hit || networkFirst(req, SHELL, 4000)));
            return;
        }
        event.respondWith(caches.open(SHELL).then(c => c.match(req, { ignoreSearch: true })).then(hit => hit || cacheFirst(req, SHELL)));
        return;
    }

    // OpenFreeMap: the TileJSON names this week's tiles, so it is checked first; tiles never change once named
    if (url.hostname === 'tiles.openfreemap.org') {
        if (/\.pbf$/.test(url.pathname)) event.respondWith(cacheFirst(req, EXT, EXT_MAX));
        else event.respondWith(networkFirst(req, EXT, 3000));
        return;
    }
    if (url.hostname === 'server.arcgisonline.com' || url.hostname === 's3.amazonaws.com') {
        event.respondWith(cacheFirst(req, EXT, EXT_MAX));
    }
});
