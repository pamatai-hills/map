// Geometry helpers, Plus Codes, device location and heading, terrain elevation, walking routes.

export const CENTER = [-149.5762, -17.5726]; // middle of the lots
export const TAHITI_BOUNDS = [[-150.0, -18.0], [-149.1, -17.4]];

const R = 6371008.8;
const rad = d => d * Math.PI / 180;

export function distance([lng1, lat1], [lng2, lat2]) {
    const dLat = rad(lat2 - lat1);
    const dLng = rad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function lineLength(coords) {
    let d = 0;
    for (let i = 1; i < coords.length; i++) d += distance(coords[i - 1], coords[i]);
    return d;
}

export function inTahiti([lng, lat]) {
    return lng >= TAHITI_BOUNDS[0][0] && lng <= TAHITI_BOUNDS[1][0] && lat >= TAHITI_BOUNDS[0][1] && lat <= TAHITI_BOUNDS[1][1];
}

export function bboxOf(coords) {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const [x, y] of coords) {
        if (x < w) w = x;
        if (x > e) e = x;
        if (y < s) s = y;
        if (y > n) n = y;
    }
    return [[w, s], [e, n]];
}

export function pointInRing([x, y], ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

// Circle as a polygon ring (accuracy halo)
export function circleRing([lng, lat], radiusM, steps = 48) {
    const ring = [];
    const dLat = radiusM / R * 180 / Math.PI;
    const dLng = dLat / Math.cos(rad(lat));
    for (let i = 0; i <= steps; i++) {
        const a = i / steps * 2 * Math.PI;
        ring.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
    }
    return ring;
}

// --------------------------------------------------------------------------------------------------
// Plus Codes (Open Location Code), 11 digits: about 3 x 3 m, enough to name a gate
// --------------------------------------------------------------------------------------------------

const OLC = '23456789CFGHJMPQRVWX';

export function plusCode(lat, lng, length = 11) {
    const LAT_P = 8000 * 5 ** 5;
    const LNG_P = 8000 * 4 ** 5;
    lat = Math.min(90, Math.max(-90, lat));
    while (lng < -180) lng += 360;
    while (lng >= 180) lng -= 360;
    let latV = Math.floor(Math.round((lat + 90) * LAT_P * 1e6) / 1e6);
    let lngV = Math.floor(Math.round((lng + 180) * LNG_P * 1e6) / 1e6);
    if (latV >= 180 * LAT_P) latV = 180 * LAT_P - 1;
    let code = '';
    for (let i = 0; i < 5; i++) {
        code = OLC[(latV % 5) * 4 + (lngV % 4)] + code;
        latV = Math.floor(latV / 5);
        lngV = Math.floor(lngV / 4);
    }
    for (let i = 0; i < 5; i++) {
        code = OLC[lngV % 20] + code;
        code = OLC[latV % 20] + code;
        latV = Math.floor(latV / 20);
        lngV = Math.floor(lngV / 20);
    }
    code = code.slice(0, 8) + '+' + code.slice(8);
    return code.slice(0, length + 1);
}

// --------------------------------------------------------------------------------------------------
// Device location
// --------------------------------------------------------------------------------------------------

export function isInAppBrowser() {
    return /FBAN|FBAV|FB_IAB|FBIOS|Messenger|Instagram|Line\/|MicroMessenger|WhatsApp|Snapchat/i.test(navigator.userAgent || '');
}

export function isApple() {
    return /iPhone|iPad|iPod|Macintosh/i.test(navigator.userAgent || '');
}

// Android in-app browsers: reopen the page in Chrome
export function externalBrowserUrl(url = location.href) {
    if (!/android/i.test(navigator.userAgent || '') || !/^https?:/.test(url)) return null;
    return `intent://${url.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`;
}

// Watches the position: onFix({ lngLat, accuracy, heading, speed }), onError(code) with 'denied' | 'unavailable'.
// Must be started from a user gesture (iOS). A coarse first fix comes quickly, then the GPS refines it.
export class Locator {
    constructor({ onFix, onError }) {
        this.onFix = onFix;
        this.onError = onError;
        this.watchId = null;
        this.last = null;
    }

    get active() {
        return this.watchId !== null;
    }

    start() {
        if (this.active) return;
        if (!('geolocation' in navigator)) {
            this.onError('unavailable');
            return;
        }
        const ok = pos => {
            const c = pos.coords;
            this.last = {
                lngLat: [c.longitude, c.latitude],
                accuracy: c.accuracy || 50,
                heading: Number.isFinite(c.heading) && (c.speed || 0) > 0.5 ? c.heading : null,
                speed: c.speed,
                time: Date.now(),
            };
            this.onFix(this.last);
        };
        let gotFix = false;
        const fail = err => {
            if (err && err.code === 1) {
                this.stop();
                this.onError('denied');
            } else if (!gotFix && !this.last) {
                this.onError('unavailable');
            }
        };
        // Quick, possibly coarse fix (network / cached) so the dot shows at once
        navigator.geolocation.getCurrentPosition(p => { if (!gotFix) ok(p); }, () => {}, { enableHighAccuracy: false, maximumAge: 60000, timeout: 6000 });
        this.watchId = navigator.geolocation.watchPosition(p => { gotFix = true; ok(p); }, fail, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
    }

    stop() {
        if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
        this.watchId = null;
    }
}

// Compass heading (degrees from north) from the device orientation, when the device has a compass.
// iOS asks for permission: call from a user gesture.
export async function watchHeading(onHeading) {
    const DOE = window.DeviceOrientationEvent;
    if (!DOE) return () => {};
    if (typeof DOE.requestPermission === 'function') {
        try {
            if ((await DOE.requestPermission()) !== 'granted') return () => {};
        } catch {
            return () => {};
        }
    }
    let last = null;
    const handler = e => {
        let h = null;
        if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
        else if (e.absolute && typeof e.alpha === 'number') h = (360 - e.alpha) % 360;
        if (h === null) return;
        const angle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
        h = (h + angle + 360) % 360;
        if (last === null || Math.abs(((h - last + 540) % 360) - 180) > 1.5) {
            last = h;
            onHeading(h);
        }
    };
    const event = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
    window.addEventListener(event, handler, true);
    return () => window.removeEventListener(event, handler, true);
}

// --------------------------------------------------------------------------------------------------
// Elevation (Mapzen terrarium tiles on AWS, the same as the 3D relief)
// --------------------------------------------------------------------------------------------------

export const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const DEM_Z = 14;
const demTiles = new Map();

function demTile(x, y) {
    const key = `${x}/${y}`;
    if (!demTiles.has(key)) {
        const url = DEM_URL.replace('{z}', DEM_Z).replace('{x}', x).replace('{y}', y);
        demTiles.set(key, fetch(url, { mode: 'cors' })
            .then(r => (r.ok ? r.blob() : Promise.reject(new Error(r.status))))
            .then(b => createImageBitmap(b))
            .then(img => {
                const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(img, 0, 0);
                return ctx.getImageData(0, 0, 256, 256).data;
            })
            .catch(() => {
                demTiles.delete(key);
                return null;
            }));
    }
    return demTiles.get(key);
}

async function demPixel(x, y) {
    const tx = Math.floor(x / 256), ty = Math.floor(y / 256);
    const data = await demTile(tx, ty);
    if (!data) return null;
    const i = ((Math.floor(y) - ty * 256) * 256 + (Math.floor(x) - tx * 256)) * 4;
    return data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768;
}

export async function elevation([lng, lat]) {
    const n = 2 ** DEM_Z * 256;
    const x = (lng + 180) / 360 * n - 0.5;
    const s = Math.sin(rad(lat));
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const [a, b, c, d] = await Promise.all([demPixel(x0, y0), demPixel(x0 + 1, y0), demPixel(x0, y0 + 1), demPixel(x0 + 1, y0 + 1)]);
    if ([a, b, c, d].some(v => v === null)) return null;
    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

// --------------------------------------------------------------------------------------------------
// Walking route (OSRM foot profile on OpenStreetMap, run by FOSSGIS)
// --------------------------------------------------------------------------------------------------

const ROUTERS = [
    (a, b) => `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${a};${b}?overview=full&geometries=geojson&alternatives=false&steps=false`,
    (a, b) => `https://router.project-osrm.org/route/v1/foot/${a};${b}?overview=full&geometries=geojson&alternatives=false&steps=false`,
];

export async function walkingRoute(from, to) {
    const a = from.map(v => v.toFixed(6)).join(',');
    const b = to.map(v => v.toFixed(6)).join(',');
    for (const [i, url] of ROUTERS.entries()) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 9000);
        try {
            const res = await fetch(url(a, b), { signal: ctrl.signal });
            if (!res.ok) continue;
            const json = await res.json();
            const route = json.code === 'Ok' && json.routes && json.routes[0];
            if (!route || !route.geometry) continue;
            const coords = route.geometry.coordinates;
            // From the end of the street network to the gate itself, and from the user to the network
            if (distance(coords[0], from) > 3) coords.unshift(from);
            if (distance(coords[coords.length - 1], to) > 3) coords.push(to);
            // the fallback server has no walking profile (it answers for cars): walking pace instead
            const length = lineLength(coords);
            return { coords, distance: length, duration: i === 0 ? route.duration : length / 1.3 };
        } catch {
            /* next router */
        } finally {
            clearTimeout(timer);
        }
    }
    return null;
}

// Climb, descent and a hill-aware walking time (Tobler's hiking function) along a route
export async function routeProfile(coords) {
    const pts = [];
    const step = 15;
    for (let i = 1; i < coords.length; i++) {
        const d = distance(coords[i - 1], coords[i]);
        const n = Math.max(1, Math.ceil(d / step));
        for (let k = 0; k < n; k++) {
            const f = k / n;
            pts.push([coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * f, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * f]);
        }
    }
    pts.push(coords[coords.length - 1]);
    const elev = await Promise.all(pts.map(elevation));
    if (elev.some(e => e === null)) return null;
    // light smoothing: the elevation model is coarse (~30 m) and noisy
    const sm = elev.map((_, i) => {
        const w = elev.slice(Math.max(0, i - 1), i + 2);
        return w.reduce((s, v) => s + v, 0) / w.length;
    });
    let up = 0, down = 0, time = 0;
    for (let i = 1; i < pts.length; i++) {
        const dh = sm[i] - sm[i - 1];
        const d = distance(pts[i - 1], pts[i]) || 0.01;
        if (dh > 0) up += dh; else down -= dh;
        const kmh = 6 * Math.exp(-3.5 * Math.abs(dh / d + 0.05));
        time += d / (kmh / 3.6);
    }
    return { up: Math.round(up), down: Math.round(down), duration: time, start: sm[0], end: sm[sm.length - 1] };
}
