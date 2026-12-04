// Pamatai Hills — the neighbourhood map.
// The page shell is plain HTML; this module wires it up at once (search works before the map is drawn), loads the
// map engine in parallel, then the map.

import { t, lang, setLang, fmtDistance, fmtDuration } from './i18n.js';
import {
    CENTER, TAHITI_BOUNDS, distance, inTahiti, bboxOf, circleRing, plusCode, Locator, watchHeading,
    isInAppBrowser, isApple, externalBrowserUrl, elevation, walkingRoute, routeProfile,
} from './geo.js';
import { loadNeighbourhood, lotKey } from './data.js';
import { buildStyle, diffStyle, lotsHull } from './style.js';

export const VERSION = '1.1.1';
const REPO = 'https://github.com/pamatai-hills/map';

const mapEngine = import('../vendor/maplibre/maplibre-gl.mjs');

// ------------------------------------------------------------------------------------------------ helpers

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const dur = ms => (reducedMotion.matches ? 0 : ms);
const desktopMQ = matchMedia('(min-width: 768px)');
const darkMQ = matchMedia('(prefers-color-scheme: dark)');

const store = {
    get(k, d = null) { try { return localStorage.getItem(`ph.${k}`) ?? d; } catch { return d; } },
    set(k, v) { try { if (v === null) localStorage.removeItem(`ph.${k}`); else localStorage.setItem(`ph.${k}`, v); } catch { /* private mode */ } },
};

// App base: "/map/" (lot pages /map/lot/75A/ carry <base href="../../">)
const BASE = new URL('.', document.baseURI);
const lotUrl = name => new URL(`lot/${encodeURIComponent(name)}/`, BASE).href;
const streetUrl = name => { const u = new URL(BASE); u.searchParams.set('street', name); return u.href; };
const placeUrl = p => { const u = new URL(BASE); u.searchParams.set('place', p.name); u.searchParams.set('at', p.at.map(v => v.toFixed(5)).join(',')); return u.href; };

// ------------------------------------------------------------------------------------------------ state

const S = {
    data: null,
    ml: null,
    map: null,
    mapReady: false,
    base: ['plan', 'lots', 'satellite'].includes(store.get('base')) ? store.get('base') : 'plan',
    terrain: store.get('terrain') === '1',
    lotNumbers: store.get('lotNumbers') !== '0',
    dark: darkMQ.matches,
    hull: null,
    sel: null, // { type: 'lot' | 'street' | 'place', item }
    view: null, // panel without selection: 'streets' | 'places' | 'about' | 'home'
    home: store.get('home'),
    hover: null,
    pin: null,
    homeMarker: null,
    meMarker: null,
    me: null, // last fix
    follow: false,
    compass: false,
    heading: null,
    stopHeading: null,
    dir: null, // directions: { from, to, route, loading, note }, from and to { kind: me | lot | street | place, item }
    pendingSelect: null,
    installPrompt: null,
};

// ------------------------------------------------------------------------------------------------ toast

let toastTimer = 0;
function toast(msg, { action, onAction, ms = 3200 } = {}) {
    const el = $('#toast');
    el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action)}</button>` : ''}`;
    if (action) $('button', el).onclick = () => { onAction(); el.classList.remove('show'); };
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

async function copyText(text, msg = t('copied')) {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        const ta = Object.assign(document.createElement('textarea'), { value: text });
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
    }
    toast(msg);
}

// ------------------------------------------------------------------------------------------------ bottom sheet / side panel

const sheet = $('#sheet');
const scroller = $('#sheet-scroll');
const panel = $('#panel');
let sheetState = 'closed';
let sheetY = 0;

function sheetHeights() {
    const h = sheet.offsetHeight;
    const head = $('.pv-head', panel);
    const grip = $('#grip').offsetHeight;
    const peek = Math.min(h, (head ? head.offsetHeight : h) + grip + 6);
    return { h, peek };
}

function applySheet(y, animate) {
    sheetY = y;
    sheet.classList.toggle('anim', Boolean(animate));
    sheet.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
    const visible = Math.max(0, sheet.offsetHeight - y);
    document.documentElement.style.setProperty('--sheet-visible', `${desktopMQ.matches ? 0 : Math.round(visible)}px`);
    // a sheet that reaches the controls of the top right: the floating buttons step aside
    document.body.classList.toggle('sheet-tall', !desktopMQ.matches && visible > innerHeight - 310);
}

function setSheet(state, animate = true) {
    sheetState = state;
    document.body.dataset.sheet = state;
    sheet.setAttribute('aria-hidden', state === 'closed' ? 'true' : 'false');
    sheet.inert = state === 'closed';
    if (desktopMQ.matches) {
        sheet.style.transform = '';
        document.documentElement.style.setProperty('--sheet-visible', '0px');
        return;
    }
    const { h, peek } = sheetHeights();
    const y = state === 'full' ? 0 : state === 'peek' ? h - peek : h + 24;
    scroller.style.overflowY = state === 'full' ? 'auto' : 'hidden';
    if (state !== 'full') scroller.scrollTop = 0;
    $('#grip').setAttribute('aria-label', state === 'full' ? t('collapse') : t('expand'));
    applySheet(y, animate);
}

function openPanel(html, { full = false } = {}) {
    panel.innerHTML = html;
    sheet.hidden = false;
    if (sheetState === 'closed' && !desktopMQ.matches) {
        // start below the screen, then slide up
        sheet.classList.remove('anim');
        applySheet(sheet.offsetHeight + 24, false);
        void sheet.offsetHeight;
    }
    const { h, peek } = sheetHeights();
    setSheet(full || h - peek < 40 ? 'full' : 'peek');
}

function closePanel() {
    S.view = null;
    setSheet('closed');
    $$('.chip').forEach(c => c.setAttribute('aria-pressed', 'false'));
}

// Sheet drag: on the grip and the head, and from the content when it is scrolled to the top
(function sheetDrag() {
    let start = null;
    const begin = (y, fromContent) => { start = { y, sheetY, t: performance.now(), lastY: y, lastT: performance.now(), fromContent, moved: false }; };
    const move = (y, e) => {
        if (!start) return false;
        const dy = y - start.y;
        if (!start.moved) {
            if (Math.abs(dy) < 6) return false;
            if (start.fromContent && (sheetState !== 'full' ? false : (scroller.scrollTop > 0 || dy < 0))) { start = null; return false; }
            start.moved = true;
        }
        if (e && e.cancelable) e.preventDefault();
        const { h } = sheetHeights();
        let ny = start.sheetY + dy;
        if (ny < 0) ny = ny / 3; // resist above the top
        applySheet(Math.min(h + 24, ny), false);
        start.vy = (y - start.lastY) / Math.max(1, performance.now() - start.lastT);
        start.lastY = y;
        start.lastT = performance.now();
        return true;
    };
    const end = () => {
        if (!start) return;
        const s = start;
        start = null;
        if (!s.moved) return;
        const { h, peek } = sheetHeights();
        const stops = [['full', 0], ['peek', h - peek], ['closed', h]];
        const target = sheetY + (s.vy || 0) * 180; // fling
        let best = stops.reduce((a, b) => (Math.abs(b[1] - target) < Math.abs(a[1] - target) ? b : a));
        if (best[0] === 'closed') {
            clearSelection();
            return;
        }
        setSheet(best[0]);
    };
    const handle = e => !desktopMQ.matches && (e.target.closest('#grip') || (e.target.closest('.pv-head') && !e.target.closest('button, a, input, select, label')));
    sheet.addEventListener('pointerdown', e => {
        if (!handle(e) || e.button > 0) return;
        begin(e.clientY, false);
        start.pointerId = e.pointerId;
    });
    sheet.addEventListener('pointermove', e => {
        if (!start || start.fromContent) return;
        const wasMoving = start.moved;
        // capture only once it is a drag: a capture from the start would turn a tap on the grip into a click on the sheet
        if (move(e.clientY, e) && !wasMoving) sheet.setPointerCapture(start.pointerId);
    });
    sheet.addEventListener('pointerup', () => { if (start && !start.fromContent) end(); });
    sheet.addEventListener('pointercancel', () => { if (start && !start.fromContent) end(); });
    // pulling the content down when it is at the top closes the sheet to its peek
    scroller.addEventListener('touchstart', e => { if (!desktopMQ.matches && !handle(e)) begin(e.touches[0].clientY, true); }, { passive: true });
    scroller.addEventListener('touchmove', e => { if (start && start.fromContent) move(e.touches[0].clientY, e); }, { passive: false });
    scroller.addEventListener('touchend', () => { if (start && start.fromContent) end(); });
    $('#grip').addEventListener('click', () => { if (!desktopMQ.matches) setSheet(sheetState === 'full' ? 'peek' : 'full'); });
})();

desktopMQ.addEventListener('change', () => setSheet(sheetState, false));
addEventListener('resize', () => { if (sheetState !== 'closed') setSheet(sheetState, false); });

// What part of the map is not hidden by the search bar or the panel
function viewPadding(extra = 40) {
    const top = $('#top').getBoundingClientRect();
    const mapRect = $('#map').getBoundingClientRect();
    const p = { top: extra, bottom: extra, left: extra, right: extra };
    if (desktopMQ.matches) {
        if (sheetState !== 'closed') p.left = sheet.getBoundingClientRect().right - mapRect.left + extra;
        else p.top = top.bottom - mapRect.top + extra;
        p.right = 72 + extra / 2;
    } else {
        p.top = top.bottom - mapRect.top + extra / 2;
        const { h, peek } = sheet.hidden ? { h: 0, peek: 0 } : sheetHeights();
        p.bottom = (sheetState === 'closed' ? 0 : sheetState === 'peek' ? peek : Math.min(h, mapRect.height * 0.5)) + extra / 2;
        p.right = extra / 2;
        p.left = extra / 2;
    }
    // never more padding than the map can take
    const w = mapRect.width, hh = mapRect.height;
    if (p.left + p.right > w - 60) { const k = (w - 60) / (p.left + p.right); p.left *= k; p.right *= k; }
    if (p.top + p.bottom > hh - 60) { const k = (hh - 60) / (p.top + p.bottom); p.top *= k; p.bottom *= k; }
    return p;
}

// Offset of the visible area's centre from the map's centre (easeTo/flyTo "offset")
function viewOffset() {
    const p = viewPadding(0);
    return [(p.left - p.right) / 2, (p.top - p.bottom) / 2];
}

function fitTo(coords, { maxZoom = 18.2, minZoom = 0, keepIfVisible = true } = {}) {
    const map = S.map;
    if (!map) return;
    const [[w, s], [e, n]] = bboxOf(coords);
    if (keepIfVisible && map.getZoom() >= Math.min(maxZoom, 16.8)) {
        const p = viewPadding(24);
        const a = map.project([w, n]), b = map.project([e, s]);
        const c = map.getContainer();
        if (a.x >= p.left && b.x <= c.clientWidth - p.right && a.y >= p.top && b.y <= c.clientHeight - p.bottom) return;
    }
    const camera = map.cameraForBounds([[w, s], [e, n]], { padding: viewPadding(56), maxZoom });
    if (!camera) return;
    camera.zoom = Math.max(minZoom, camera.zoom);
    const far = map.getZoom() < camera.zoom - 3 || distance(map.getCenter().toArray(), camera.center.toArray ? camera.center.toArray() : [camera.center.lng, camera.center.lat]) > 3000;
    const opts = { ...camera, bearing: map.getBearing(), pitch: map.getPitch(), duration: dur(far ? 1400 : 700), essential: true };
    if (far) map.flyTo({ ...opts, curve: 1.3 }); else map.easeTo(opts);
}

function flyToPoint(lngLat, zoom) {
    if (!S.map) return;
    S.map.easeTo({ center: lngLat, zoom: zoom ?? Math.max(S.map.getZoom(), 17), offset: viewOffset(), duration: dur(700), essential: true });
}

// ------------------------------------------------------------------------------------------------ selection

function selectLot(lot, { fly = true, push = true } = {}) {
    if (!lot) return;
    endDirections(false);
    S.sel = { type: 'lot', item: lot };
    S.view = null;
    renderLot(lot);
    highlight();
    updateUrl(push);
    if (fly) fitTo(lot.ring || [lot.gate, lot.label], { maxZoom: 17.9 });
}

function selectStreet(street, { fly = true, push = true } = {}) {
    if (!street) return;
    endDirections(false);
    S.sel = { type: 'street', item: street };
    S.view = null;
    renderStreet(street);
    highlight();
    updateUrl(push);
    if (fly) fitTo(street.lines.flat(), { maxZoom: 17.6, keepIfVisible: false });
}

function selectPlace(place, { fly = true, push = true } = {}) {
    if (!place) return;
    endDirections(false);
    S.sel = { type: 'place', item: place };
    S.view = null;
    renderPlace(place);
    highlight();
    updateUrl(push);
    if (fly) flyToPoint(place.at, Math.max(S.map ? S.map.getZoom() : 17, 17));
}

function clearSelection({ push = true } = {}) {
    const had = S.sel || S.view;
    endDirections(false);
    S.sel = null;
    closePanel();
    highlight();
    if (!had) return;
    if (push && history.state && history.state.sel) {
        history.back();
        document.title = `Pamatai Hills — ${t('appTagline')}`;
    } else updateUrl(push);
}

// Map highlight of the current selection (feature states, filters, pin)
let highlighted = { lot: null, streetLots: [] };
function highlight() {
    const map = S.map;
    if (!map || !S.mapReady) return;
    if (highlighted.lot !== null) {
        map.setFeatureState({ source: 'lots', id: highlighted.lot }, { selected: false });
        map.setFeatureState({ source: 'lot-labels', id: highlighted.lot }, { selected: false });
    }
    highlighted.streetLots.forEach(id => map.setFeatureState({ source: 'lots', id }, { street: false }));
    highlighted = { lot: null, streetLots: [] };
    const sel = S.sel;
    const lot = sel && sel.type === 'lot' ? sel.item : null;
    const street = sel && sel.type === 'street' ? sel.item : null;
    if (lot) {
        map.setFeatureState({ source: 'lots', id: lot.id }, { selected: true });
        map.setFeatureState({ source: 'lot-labels', id: lot.id }, { selected: true });
        highlighted.lot = lot.id;
    }
    if (street) {
        street.lots.forEach(l => map.setFeatureState({ source: 'lots', id: l.id }, { street: true }));
        highlighted.streetLots = street.lots.map(l => l.id);
    }
    map.setFilter('lot-selected', ['==', ['id'], lot ? lot.id : -1]);
    map.setFilter('lot-selected-casing', ['==', ['id'], lot ? lot.id : -1]);
    map.setFilter('street-highlight', ['==', ['get', 'n'], street ? street.name : '']);
    // pin on the gate (lot) or on the place
    const at = lot ? lot.gate : sel && sel.type === 'place' ? sel.item.at : null;
    if (at) {
        const label = lot ? lot.name : '';
        if (!S.pin) {
            const el = document.createElement('button');
            el.type = 'button';
            el.className = 'pin';
            el.addEventListener('click', e => { e.stopPropagation(); if (!desktopMQ.matches) setSheet('full'); });
            S.pin = new S.ml.Marker({ element: el, anchor: 'bottom' });
        }
        const el = S.pin.getElement();
        el.innerHTML = `<span class="pin-head">${label ? `<span class="pin-label">${esc(label)}</span>` : icon(sel.item.kind === 'shop' ? 'shop' : 'star')}</span><span class="pin-tip"></span>`;
        el.setAttribute('aria-label', lot ? t('lotN', { n: lot.name }) : sel.item.name);
        el.classList.remove('drop');
        void el.offsetWidth;
        el.classList.add('drop');
        S.pin.setLngLat(at).addTo(map);
    } else if (S.pin) {
        S.pin.remove();
    }
    updateHomeMarker();
}

function updateHomeMarker() {
    if (!S.map || !S.mapReady || !S.data) return;
    const home = S.home ? S.data.lot(S.home) : null;
    S.data.lots.forEach(l => { if (l._home) { S.map.setFeatureState({ source: 'lots', id: l.id }, { home: false }); l._home = false; } });
    if (!home) {
        if (S.homeMarker) S.homeMarker.remove();
        return;
    }
    S.map.setFeatureState({ source: 'lots', id: home.id }, { home: true });
    home._home = true;
    const selected = S.sel && S.sel.item === home;
    if (!S.homeMarker) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'home-marker';
        el.innerHTML = icon('home');
        el.setAttribute('aria-label', t('isHome'));
        el.addEventListener('click', e => { e.stopPropagation(); const h = S.data.lot(S.home); if (h) selectLot(h); });
        S.homeMarker = new S.ml.Marker({ element: el, anchor: 'center' });
    }
    if (selected) S.homeMarker.remove();
    else S.homeMarker.setLngLat(home.label).addTo(S.map);
}

// ------------------------------------------------------------------------------------------------ URL

function currentPath() {
    const sel = S.sel;
    if (!sel) return BASE.href + (lang !== 'fr' && new URLSearchParams(location.search).has('lang') ? `?lang=${lang}` : '');
    if (sel.type === 'lot') return lotUrl(sel.item.name);
    if (sel.type === 'street') return streetUrl(sel.item.name);
    return placeUrl(sel.item);
}

function updateUrl(push) {
    const url = currentPath();
    const title = S.sel ? `${S.sel.type === 'lot' ? t('lotN', { n: S.sel.item.name }) : S.sel.item.name} · Pamatai Hills` : `Pamatai Hills — ${t('appTagline')}`;
    document.title = title;
    if (url === location.href) return;
    const hadSel = history.state && history.state.sel;
    if (push && S.sel && !hadSel) history.pushState({ sel: true }, '', url);
    else history.replaceState({ sel: Boolean(S.sel) }, '', url);
}

// What the address asks for: /lot/75A/, ?lot=, ?street=, ?place=, ?q= (also from 404.html)
function selectionFromUrl() {
    const url = new URL(location.href);
    let rel = url.pathname.slice(BASE.pathname.length);
    try { rel = decodeURIComponent(rel); } catch { /* malformed address: taken as it is */ }
    const m = rel.match(/^lot\/([^/]+)(?:\/(?:index\.html)?)?$/i);
    const q = url.searchParams;
    if (m) return { type: 'lot', key: m[1] };
    if (q.get('lot')) return { type: 'lot', key: q.get('lot') };
    if (q.get('street')) return { type: 'street', key: q.get('street') };
    if (q.get('place')) return { type: 'place', key: q.get('place'), at: q.get('at') };
    if (q.get('q')) return { type: 'query', key: q.get('q') };
    return null;
}

function applyUrl({ fly = true } = {}) {
    if (!S.data) return;
    const want = selectionFromUrl();
    if (!want) {
        if (S.sel) clearSelection({ push: false });
        // Home-screen shortcuts (manifest.webmanifest): ?home=1, ?list=streets|places
        const q = new URL(location.href).searchParams;
        const list = q.get('list');
        if (q.has('home') || list) {
            history.replaceState(null, '', BASE.href);
            const home = S.home ? S.data.lot(S.home) : null;
            if (q.has('home') && home) selectLot(home, { fly, push: false });
            else renderDirectory(q.has('home') ? 'home' : list === 'places' ? 'places' : 'streets');
        }
        return;
    }
    if (want.type === 'lot' || want.type === 'query') {
        const lot = S.data.lot(want.key);
        if (lot) return selectLot(lot, { fly, push: false });
        const st = S.data.street(want.key);
        if (st) return selectStreet(st, { fly, push: false });
        $('#q').value = want.key;
        showResults();
        return;
    }
    if (want.type === 'street') {
        const st = S.data.street(want.key);
        if (st) selectStreet(st, { fly, push: false });
        return;
    }
    if (want.type === 'place') {
        const at = (want.at || '').split(',').map(Number);
        const same = S.data.places.filter(p => p.name === want.key);
        const p = at.length === 2 ? same.sort((a, b) => distance(a.at, at) - distance(b.at, at))[0] : same[0];
        if (p) selectPlace(p, { fly, push: false });
    }
}

addEventListener('popstate', () => applyUrl());

// ------------------------------------------------------------------------------------------------ panels

function streetChips(lots, current) {
    return `<div class="lot-grid">${lots.map(l => `<button type="button" class="lot-chip${l === current ? ' is-current' : ''}${S.home && lotKey(S.home) === l.key ? ' is-home' : ''}" data-lot="${esc(l.name)}">${esc(l.name)}</button>`).join('')}</div>`;
}

function headerButtons() {
    return `<button type="button" class="icon-btn" data-act="close" aria-label="${esc(t('close'))}">${icon('x')}</button>`;
}

function distanceLine(to) {
    if (!S.me || !inTahiti(S.me.lngLat)) return '';
    return `<span class="meta-item">${icon('walk')}${esc(t('distanceFromYou', { d: fmtDistance(distance(S.me.lngLat, to)) }))}</span>`;
}

function renderLot(lot) {
    const isHome = S.home && lotKey(S.home) === lot.key;
    const street = lot.streets[0] ? S.data.street(lot.streets[0]) : null;
    const [lng, lat] = lot.gate;
    const code = plusCode(lat, lng);
    const coords = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    const issue = `${REPO}/issues/new?template=correction.yml&title=${encodeURIComponent(t('lotN', { n: lot.name }))}&lot=${encodeURIComponent(lot.name)}`;
    openPanel(`
        <article class="pv pv-lot" data-lot="${esc(lot.name)}">
          <div class="pv-head">
            <div class="pv-titlebar">
              <h2 class="pv-title"><span class="pv-kicker">${esc(t('lot'))}</span> ${esc(lot.name)}</h2>
              ${headerButtons()}
            </div>
            <p class="pv-sub">${lot.streets[0] ? `<button type="button" class="link" data-street="${esc(lot.streets[0])}">${esc(lot.streets[0])}</button> · ` : ''}${esc(t('locality'))}</p>
            <p class="pv-meta">${distanceLine(lot.gate)}<span class="meta-item meta-elev" hidden>${icon('mountain')}<span></span></span>${isHome ? `<span class="meta-item meta-home">${icon('home')}${esc(t('isHome'))}</span>` : ''}</p>
            <div class="pv-actions">
              <button type="button" class="btn btn-primary" data-act="go">${icon('navigate')}<span>${esc(t('goThere'))}</span></button>
              <button type="button" class="btn" data-act="share">${icon('share')}<span>${esc(t('share'))}</span></button>
              <button type="button" class="btn btn-home${isHome ? ' is-on' : ''}" data-act="home" aria-pressed="${isHome}" aria-label="${esc(t('setHomeLong'))}" title="${esc(t('setHomeLong'))}">${icon(isHome ? 'home-fill' : 'home')}<span>${esc(t('setHome'))}</span></button>
            </div>
          </div>
          <div class="pv-body">
            <dl class="facts">
              <div class="fact">
                <dt>${esc(t('plusCode'))}</dt>
                <dd><code>${esc(code)}</code><button type="button" class="icon-btn sm" data-copy="${esc(code)}" aria-label="${esc(t('copy'))}">${icon('copy')}</button></dd>
                <dd class="hint">${esc(t(lot.hasGate ? 'plusCodeHelp' : 'plusCodeHelpLot'))}</dd>
              </div>
              <div class="fact">
                <dt>${esc(t('coordinates'))}${lot.hasGate ? ` · ${esc(t('gate'))}` : ''}</dt>
                <dd><code>${esc(coords)}</code><button type="button" class="icon-btn sm" data-copy="${esc(coords)}" aria-label="${esc(t('copy'))}">${icon('copy')}</button></dd>
              </div>
              ${lot.streets.length > 1 ? `<div class="fact"><dt>${esc(t('alsoBorders', { s: '' }).trim())}</dt><dd><span>${lot.streets.slice(1).map(s => `<button type="button" class="link" data-street="${esc(s)}">${esc(s)}</button>`).join(', ')}</span></dd></div>` : ''}
            </dl>
            <div class="row-actions">
              <button type="button" class="btn btn-quiet" data-act="copy-link">${icon('link')}<span>${esc(t('copyLink'))}</span></button>
              <button type="button" class="btn btn-quiet" data-act="qr" aria-expanded="false">${icon('qr')}<span>${esc(t('qrCode'))}</span></button>
            </div>
            <div class="qr-box" hidden></div>
            ${street && street.lots.length > 1 ? `<section class="pv-section"><h3>${esc(t('neighbours'))} · ${esc(street.name)}</h3>${streetChips(street.lots, lot)}</section>` : ''}
            <p class="pv-foot"><a href="${issue}" target="_blank" rel="noopener">${icon('flag')}${esc(t('reportIssue'))}</a></p>
          </div>
        </article>`);
    elevation(lot.gate).then(m => {
        const el = $(`.pv-lot[data-lot="${CSS.escape(lot.name)}"] .meta-elev`);
        if (el && m !== null && m > -50) {
            $('span', el).textContent = t('elevationValue', { m: Math.round(m / 5) * 5 });
            el.title = t('elevation');
            el.hidden = false;
        }
    });
}

function renderStreet(street) {
    const nums = street.lots.map(l => l.name);
    openPanel(`
        <article class="pv pv-street">
          <div class="pv-head">
            <div class="pv-titlebar">
              <h2 class="pv-title">${esc(street.name)}</h2>
              ${headerButtons()}
            </div>
            <p class="pv-sub">${esc(nums.length === 1 ? t('oneLot') : t('lotsN', { n: nums.length }))} · ${esc(t('streetLength', { d: fmtDistance(street.length) }))} · ${esc(t('locality'))}</p>
            <div class="pv-actions">
              <button type="button" class="btn btn-primary" data-act="go">${icon('navigate')}<span>${esc(t('goThere'))}</span></button>
              <button type="button" class="btn" data-act="share">${icon('share')}<span>${esc(t('share'))}</span></button>
            </div>
          </div>
          <div class="pv-body">
            ${nums.length ? `<section class="pv-section"><h3>${esc(t('streetLots'))}</h3>${streetChips(street.lots)}</section>` : ''}
          </div>
        </article>`);
}

function renderPlace(place) {
    openPanel(`
        <article class="pv pv-place">
          <div class="pv-head">
            <div class="pv-titlebar">
              <h2 class="pv-title">${esc(place.name)}</h2>
              ${headerButtons()}
            </div>
            <p class="pv-sub">${esc(t('placeKinds')[place.kind] || '')} · ${esc(t('locality'))}</p>
            <p class="pv-meta">${distanceLine(place.at)}</p>
            <div class="pv-actions">
              <button type="button" class="btn btn-primary" data-act="go">${icon('navigate')}<span>${esc(t('goThere'))}</span></button>
              <button type="button" class="btn" data-act="share">${icon('share')}<span>${esc(t('share'))}</span></button>
            </div>
          </div>
        </article>`);
}

function renderDirectory(kind) {
    S.sel = null;
    highlight();
    updateUrl(false);
    S.view = kind;
    $$('.chip').forEach(c => c.setAttribute('aria-pressed', String(c.dataset.act === kind)));
    if (kind === 'streets') {
        const groups = [['Voie', []], ['Bretelle', []], ['Impasse', []]];
        S.data.streets.forEach(s => (groups.find(g => s.name.startsWith(g[0])) || groups[2])[1].push(s));
        openPanel(`
            <article class="pv">
              <div class="pv-head"><div class="pv-titlebar"><h2 class="pv-title">${esc(t('allStreets'))}</h2>${headerButtons()}</div>
              <p class="pv-sub">${esc(t('streetsCount', { n: S.data.streets.length }))} · ${esc(t('locality'))}</p></div>
              <div class="pv-body">${groups.filter(g => g[1].length).map(([, list]) => `
                <ul class="list">${list.map(s => `<li><button type="button" class="list-item" data-street="${esc(s.name)}">${icon('road', 'lead')}<span><b>${esc(s.name)}</b><small>${esc(s.lots.length === 1 ? t('oneLot') : t('lotsN', { n: s.lots.length }))}${s.lots.length ? ` · ${esc(rangeOf(s.lots))}` : ''}</small></span>${icon('chevron', 'trail')}</button></li>`).join('')}</ul>`).join('')}
              </div>
            </article>`, { full: desktopMQ.matches });
    } else if (kind === 'places') {
        const seen = new Map();
        S.data.places.forEach(p => { if (!seen.has(p.name)) seen.set(p.name, []); seen.get(p.name).push(p); });
        openPanel(`
            <article class="pv">
              <div class="pv-head"><div class="pv-titlebar"><h2 class="pv-title">${esc(t('allPlaces'))}</h2>${headerButtons()}</div></div>
              <div class="pv-body"><ul class="list">${[...seen].map(([name, list]) => list.map((p, i) => `<li><button type="button" class="list-item" data-place="${p.id}">${icon(placeIcon(p.kind), `lead k-${p.kind}`)}<span><b>${esc(name)}${list.length > 1 ? ` <i>${i + 1}</i>` : ''}</b><small>${esc(t('placeKinds')[p.kind] || '')}</small></span>${icon('chevron', 'trail')}</button></li>`).join('')).join('')}</ul></div>
            </article>`);
    } else if (kind === 'home') {
        openPanel(`
            <article class="pv">
              <div class="pv-head"><div class="pv-titlebar"><h2 class="pv-title">${esc(t('homeEmptyTitle'))}</h2>${headerButtons()}</div>
              <p class="pv-text">${esc(t('homeEmptyText'))}</p></div>
            </article>`);
    } else if (kind === 'about') {
        renderAbout();
    }
}

const placeIcon = k => ({ shop: 'shop', childcare: 'child', heritage: 'heritage', nature: 'leaf', park: 'tree', water: 'drop' }[k] || 'pin');

function rangeOf(lots) {
    const names = lots.map(l => l.name);
    return names.length > 1 ? `${names[0]} – ${names[names.length - 1]}` : names[0];
}

function renderAbout() {
    const ios = isApple() && /Mobile/.test(navigator.userAgent) && !navigator.standalone;
    const canInstall = S.installPrompt || ios;
    openPanel(`
        <article class="pv pv-about">
          <div class="pv-head">
            <div class="pv-titlebar">
              <h2 class="pv-title pv-brand">${icon('logo', 'logo')}<span>Pamatai Hills<small>${esc(t('appTagline'))}</small></span></h2>
              ${headerButtons()}
            </div>
            <p class="pv-text">${esc(t('aboutText'))}</p>
          </div>
          <div class="pv-body">
            <ul class="list">
              <li><button type="button" class="list-item" data-act="lang">${icon('globe', 'lead')}<span><b>${esc(t('language'))}</b></span><span class="kbd">${esc(t('languageCode'))}</span></button></li>
              ${canInstall ? `<li><button type="button" class="list-item" data-act="install">${icon('install', 'lead')}<span><b>${esc(t('installApp'))}</b><small>${esc(ios && !S.installPrompt ? t('installIOS') : t('installAppSub'))}</small></span></button></li>` : ''}
              <li><a class="list-item" href="data/pamatai-hills-lots.geojson" download>${icon('download', 'lead')}<span><b>${esc(t('downloadData'))}</b><small>GeoJSON · ${S.data ? S.data.lots.length : ''} ${esc(t('lots'))}</small></span></a></li>
              <li><a class="list-item" href="${REPO}" target="_blank" rel="noopener">${icon('github', 'lead')}<span><b>${esc(t('sourceCode'))}</b><small>github.com/pamatai-hills/map</small></span>${icon('external', 'trail')}</a></li>
            </ul>
            <p class="pv-fine">${esc(t('aboutData'))}</p>
            <p class="pv-fine">${esc(t('aboutAccuracy'))}</p>
            <p class="pv-fine">${esc(t('version', { v: VERSION }))}</p>
          </div>
        </article>`, { full: true });
}

// Panel buttons
panel.addEventListener('click', async e => {
    const b = e.target.closest('button, a');
    if (!b) return;
    if (b.dataset.lot) { const l = S.data.lot(b.dataset.lot); if (l) selectLot(l); return; }
    if (b.dataset.street) { const s = S.data.street(b.dataset.street); if (s) selectStreet(s); return; }
    if (b.dataset.place) { const p = S.data.places[+b.dataset.place]; if (p) selectPlace(p); return; }
    if (b.dataset.copy) { copyText(b.dataset.copy); return; }
    const act = b.dataset.act;
    if (!act) return;
    const sel = S.sel;
    if (act === 'close') {
        if (S.dir) endDirections();
        else clearSelection();
    } else if (act === 'go') {
        openDirections();
    } else if (act === 'dir-swap' && S.dir) {
        const d = S.dir;
        [d.from, d.to] = [d.to, d.from];
        $$('.dir-input', panel).forEach(inp => { inp.value = spotLabel(d[inp.dataset.end]); });
        computeDirections();
    } else if (act === 'share') {
        share();
    } else if (act === 'copy-link') {
        copyText(currentPath(), t('linkCopied'));
    } else if (act === 'home' && sel && sel.type === 'lot') {
        toggleHome(sel.item);
    } else if (act === 'qr') {
        const box = $('.qr-box', panel);
        if (box.hidden) {
            box.innerHTML = await qrSvg(currentPath());
            box.insertAdjacentHTML('beforeend', `<p class="hint">${esc(t('qrHelp'))}</p>`);
        }
        box.hidden = !box.hidden;
        b.setAttribute('aria-expanded', String(!box.hidden));
        if (!box.hidden) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else if (act === 'lang') {
        switchLang();
    } else if (act === 'install') {
        if (S.installPrompt) {
            S.installPrompt.prompt();
            S.installPrompt = null;
        }
    }
});

function toggleHome(lot) {
    const isHome = S.home && lotKey(S.home) === lot.key;
    S.home = isHome ? null : lot.name;
    store.set('home', S.home);
    toast(isHome ? t('homeRemoved') : t('homeSet', { n: lot.name }));
    renderChips();
    renderLot(lot);
    updateHomeMarker();
}

async function share() {
    const sel = S.sel;
    if (!sel) return;
    const url = currentPath();
    const name = sel.type === 'lot' ? t('lotN', { n: sel.item.name }) : sel.item.name;
    const street = sel.type === 'lot' && sel.item.streets[0] ? `, ${sel.item.streets[0]}` : '';
    const text = t('shareText', { x: name + street });
    if (navigator.share) {
        try {
            await navigator.share({ title: name, text, url });
            return;
        } catch (err) {
            if (err && err.name === 'AbortError') return;
        }
    }
    copyText(`${text}\n${url}`, t('linkCopied'));
}

async function qrSvg(text) {
    const { default: qrcode } = await import('../vendor/qrcode.mjs');
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return `<svg class="qr" viewBox="-2 -2 ${n + 4} ${n + 4}" role="img" aria-label="${esc(t('qrCode'))}"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
}

// ------------------------------------------------------------------------------------------------ directions

// As in map apps: a start (your position unless changed: home, any lot, street or place) and a destination (the
// selection unless changed), both editable and swappable; the walking route on the plan, and Google Maps, Plans or
// Waze from that start
const ME = { kind: 'me' };
let dirSeq = 0;
let dirItems = [];
let dirActive = -1;

const isHomeLot = lot => Boolean(S.home && lotKey(S.home) === lot.key);
const sameSpot = (x, y) => x.kind === y.kind && (x.kind === 'me' || x.item === y.item);
const latLng = ([lng, lat]) => `${lat.toFixed(6)},${lng.toFixed(6)}`;
const fold = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

function spotAt(s) {
    if (s.kind === 'me') return S.me ? S.me.lngLat : null;
    if (s.kind === 'lot') return s.item.gate;
    if (s.kind === 'place') return s.item.at;
    const line = s.item.lines[0];
    return line[Math.floor(line.length / 2)];
}

function spotName(s) {
    if (s.kind === 'me') return t('myLocation');
    if (s.kind === 'lot') return t('lotN', { n: s.item.name });
    return s.item.name;
}

// What a field shows
function spotLabel(s) {
    if (s.kind !== 'lot') return spotName(s);
    if (isHomeLot(s.item)) return `${t('dirHome')} · ${spotName(s)}`;
    return s.item.streets[0] ? `${spotName(s)} · ${s.item.streets[0]}` : spotName(s);
}

function openDirections() {
    if (!S.sel) return;
    S.dir = { from: ME, to: { kind: S.sel.type, item: S.sel.item }, route: null, loading: false, note: '' };
    renderDirections();
    computeDirections();
}

function renderDirections() {
    const d = S.dir;
    const field = end => `
                <input id="dir-${end}" class="dir-input" data-end="${end}" type="text" value="${esc(spotLabel(d[end]))}"
                       aria-label="${esc(t(end === 'from' ? 'dirFrom' : 'dirTo'))}" placeholder="${esc(t(end === 'from' ? 'dirFromPh' : 'dirToPh'))}"
                       autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go"
                       role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="dir-suggest">`;
    openPanel(`
        <article class="pv pv-dir">
          <div class="pv-head">
            <div class="pv-titlebar">
              <h2 class="pv-title">${esc(t('dirTitle'))}</h2>
              <button type="button" class="icon-btn" data-act="close" aria-label="${esc(t('close'))}">${icon('x')}</button>
            </div>
            <div class="dir-box">
              <div class="dir-rail" aria-hidden="true"><span class="dir-dot from"></span><span class="dir-line"></span><span class="dir-dot to"></span></div>
              <div class="dir-fields">${field('from')}${field('to')}</div>
              <button type="button" class="icon-btn dir-swap" data-act="dir-swap" aria-label="${esc(t('dirSwap'))}" title="${esc(t('dirSwap'))}">${icon('swap')}</button>
            </div>
            <div class="dir-result" aria-live="polite">${dirResultHtml()}</div>
          </div>
          <div class="pv-body dir-suggest" id="dir-suggest" role="listbox" aria-label="${esc(t('dirSuggestions'))}" hidden></div>
          <div class="pv-body dir-apps">${dirAppsHtml()}</div>
        </article>`);
}

function dirResultHtml() {
    const d = S.dir;
    const summary = (title, sub) => `<div class="dir-summary">${icon('walk', 'lead')}<span><b>${title}</b><small>${sub}</small></span></div>`;
    if (d.loading) return summary('<span class="skeleton"></span>', esc(d.locating ? t('locating') : t('dirWalk')));
    if (d.route) {
        const p = d.route.profile;
        return summary(esc(t('routeSummary', { d: fmtDistance(d.route.distance), t: fmtDuration(p ? p.duration : d.route.duration) })),
            esc(t('dirWalk')) + (p ? ` · ${esc(t('routeClimb', { up: p.up, down: p.down }))}` : ''));
    }
    return d.note ? `<p class="dir-note">${esc(d.note)}</p>` : '';
}

// The same trip in the map apps: from the chosen start (by default, theirs: your position), to the chosen destination
function dirAppsHtml() {
    const d = S.dir;
    const to = spotAt(d.to);
    if (!to) return '';
    const from = d.from.kind === 'me' ? null : spotAt(d.from);
    const q = encodeURIComponent(spotName(d.to));
    const items = [
        ['google', t('googleMaps'), '', `https://www.google.com/maps/dir/?api=1${from ? `&origin=${latLng(from)}` : ''}&destination=${latLng(to)}`],
        ['apple', t('appleMaps'), '', `https://maps.apple.com/?${from ? `saddr=${latLng(from)}&` : ''}daddr=${latLng(to)}&q=${q}`],
        // Waze always starts from where you are
        ['waze', t('waze'), from ? t('dirFromYou') : '', `https://waze.com/ul?ll=${latLng(to)}&navigate=yes`],
    ];
    if (isApple()) items.unshift(items.splice(1, 1)[0]);
    const link = ([ic, title, sub, href]) => `<a class="go-item" href="${href}" target="_blank" rel="noopener">${icon(ic, 'brand')}<span><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${icon('external', 'trail')}</a>`;
    return `<h3 class="r-title">${esc(t('dirOpenIn'))}</h3>${items.map(link).join('')}`;
}

// Refresh the result and the links, not the fields (which may have the focus)
function updateDirections() {
    const res = $('.pv-dir .dir-result', panel);
    if (!S.dir || !res) return;
    res.innerHTML = dirResultHtml();
    $('.pv-dir .dir-apps', panel).innerHTML = dirAppsHtml();
    if (sheetState === 'peek') setSheet('peek');
}

function drawRoute(coords) {
    if (!S.mapReady) return;
    const features = coords ? [
        { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } },
        { type: 'Feature', properties: { end: 'from' }, geometry: { type: 'Point', coordinates: coords[0] } },
        { type: 'Feature', properties: { end: 'to' }, geometry: { type: 'Point', coordinates: coords[coords.length - 1] } },
    ] : [];
    S.map.getSource('route').setData({ type: 'FeatureCollection', features });
}

async function computeDirections() {
    const d = S.dir;
    if (!d) return;
    const seq = ++dirSeq;
    const current = () => seq === dirSeq && S.dir === d;
    Object.assign(d, { route: null, note: '', loading: false, locating: false });
    drawRoute(null);
    if (sameSpot(d.from, d.to)) { d.note = t('dirSame'); updateDirections(); return; }
    if ((d.from.kind === 'me' || d.to.kind === 'me') && !S.me) {
        Object.assign(d, { loading: true, locating: true });
        updateDirections();
        startLocating({ follow: false });
        await waitForFix(12000);
        if (!current()) return;
        Object.assign(d, { loading: false, locating: false });
        if (!S.me) { d.note = t('dirNeedsLocation'); updateDirections(); return; }
    }
    const from = spotAt(d.from), to = spotAt(d.to);
    if (distance(from, to) > 15000) { d.note = t('routeFar'); updateDirections(); return; }
    d.loading = true;
    updateDirections();
    const route = await walkingRoute(from, to);
    if (!current()) return;
    d.loading = false;
    if (!route) { d.note = t('routeFailed'); updateDirections(); return; }
    d.route = route;
    drawRoute(route.coords);
    updateDirections();
    fitTo(route.coords, { maxZoom: 18, keepIfVisible: false });
    routeProfile(route.coords).then(p => {
        if (!p || !current()) return;
        route.profile = p;
        updateDirections();
    });
}

function endDirections(reopen = true) {
    if (!S.dir) return;
    S.dir = null;
    dirSeq++;
    drawRoute(null);
    if (reopen) reopenSelection();
}

// What the start and destination fields offer, as you type
function dirSuggestions(q) {
    const opt = (spot, ic, title, sub, cls = '') => ({ spot, html: `${icon(ic, `lead ${cls}`)}<span><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>` });
    const lotOpt = l => opt({ kind: 'lot', item: l }, isHomeLot(l) ? 'home' : 'lot', t('lotN', { n: l.name }),
        [isHomeLot(l) ? t('dirHome') : '', l.streets[0] || t('noStreet')].filter(Boolean).join(' · '));
    const items = [];
    const words = fold(q);
    const home = S.home ? S.data.lot(S.home) : null;
    if (!words || fold(t('myLocation')).includes(words)) items.push(opt(ME, 'locate', t('myLocation'), t('dirMyLocationSub')));
    if (!words) {
        if (home) items.push(lotOpt(home));
        if (S.sel && S.sel.type === 'lot' && S.sel.item !== home) items.push(lotOpt(S.sel.item));
        return items;
    }
    if (home && fold(t('dirHome')).includes(words)) items.push(lotOpt(home));
    const { lots, streets, places } = S.data.search(q);
    for (const l of lots.slice(0, 6)) if (!items.some(i => i.spot.item === l)) items.push(lotOpt(l));
    for (const s of streets.slice(0, 3)) items.push(opt({ kind: 'street', item: s }, 'road', s.name, s.lots.length === 1 ? t('oneLot') : t('lotsN', { n: s.lots.length })));
    for (const p of places.slice(0, 3)) items.push(opt({ kind: 'place', item: p }, placeIcon(p.kind), p.name, t('placeKinds')[p.kind] || '', `k-${p.kind}`));
    return items;
}

function showDirSuggestions(input) {
    const box = $('#dir-suggest', panel);
    if (!box) return;
    const q = input.value.trim();
    // the field still shows its place: everything it can be changed to
    const typed = q !== spotLabel(S.dir[input.dataset.end]) ? q : '';
    dirItems = dirSuggestions(typed);
    box.innerHTML = dirItems.length
        ? dirItems.map((it, k) => `<button type="button" class="result" role="option" id="dir-opt-${k}" data-i="${k}" tabindex="-1">${it.html}</button>`).join('')
        : `<div class="r-empty"><b>${esc(t('noResults', { q }))}</b><small>${esc(t('noResultsHint'))}</small></div>`;
    box.hidden = false;
    $('.pv-dir', panel).classList.add('suggesting');
    input.setAttribute('aria-expanded', 'true');
    setDirActive(input, dirItems.length && typed ? 0 : -1);
}

function setDirActive(input, i) {
    dirActive = i;
    $$('#dir-suggest .result', panel).forEach((el, k) => el.classList.toggle('active', k === i));
    if (i >= 0) input.setAttribute('aria-activedescendant', `dir-opt-${i}`);
    else input.removeAttribute('aria-activedescendant');
}

function hideDirSuggestions() {
    const box = $('#dir-suggest', panel);
    if (box) box.hidden = true;
    const view = $('.pv-dir', panel);
    if (view) view.classList.remove('suggesting');
    $$('.dir-input', panel).forEach(inp => { inp.setAttribute('aria-expanded', 'false'); inp.removeAttribute('aria-activedescendant'); });
    dirItems = [];
    dirActive = -1;
}

let dirEnd = 'from'; // the field being edited
function pickSpot(spot) {
    S.dir[dirEnd] = spot;
    $$('.dir-input', panel).forEach(inp => { inp.value = spotLabel(S.dir[inp.dataset.end]); inp.blur(); });
    hideDirSuggestions();
    if (!desktopMQ.matches) setSheet('peek');
    computeDirections();
}

panel.addEventListener('focusin', e => {
    const input = e.target.closest('.dir-input');
    if (!input || !S.dir) return;
    dirEnd = input.dataset.end;
    input.select();
    if (!desktopMQ.matches) setSheet('full');
    showDirSuggestions(input);
});
panel.addEventListener('input', e => {
    const input = e.target.closest('.dir-input');
    if (input && S.dir) showDirSuggestions(input);
});
panel.addEventListener('focusout', e => {
    if (!e.target.closest('.dir-input') || !S.dir) return;
    // left without choosing: the field shows its place again
    setTimeout(() => {
        const active = document.activeElement;
        if (!S.dir || (active && active.classList && active.classList.contains('dir-input'))) return;
        hideDirSuggestions();
        $$('.dir-input', panel).forEach(inp => { inp.value = spotLabel(S.dir[inp.dataset.end]); });
    }, 0);
});
panel.addEventListener('keydown', e => {
    const input = e.target.closest('.dir-input');
    if (!input || !S.dir) return;
    const n = dirItems.length;
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); setDirActive(input, (dirActive + 1) % n); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); setDirActive(input, (dirActive - 1 + n) % n); }
    else if (e.key === 'Enter') { e.preventDefault(); const it = dirItems[Math.max(0, dirActive)]; if (it) pickSpot(it.spot); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); input.value = spotLabel(S.dir[input.dataset.end]); input.blur(); }
});
// choosing keeps the keyboard (no blur before the click)
panel.addEventListener('pointerdown', e => { if (e.target.closest('#dir-suggest')) e.preventDefault(); });
panel.addEventListener('click', e => {
    const opt = e.target.closest('#dir-suggest .result');
    const it = opt && S.dir ? dirItems[+opt.dataset.i] : null;
    if (it) pickSpot(it.spot);
});

function reopenSelection() {
    const sel = S.sel;
    if (!sel) return closePanel();
    if (sel.type === 'lot') renderLot(sel.item);
    else if (sel.type === 'street') renderStreet(sel.item);
    else renderPlace(sel.item);
}

// ------------------------------------------------------------------------------------------------ search

const input = $('#q');
const results = $('#results');
let activeResult = -1;

function resultItems() {
    return $$('.result', results);
}

function showResults() {
    const q = input.value.trim();
    $('#btn-clear').hidden = !q;
    activeResult = -1;
    if (!q || !S.data) {
        results.hidden = true;
        document.body.classList.remove('searching');
        return;
    }
    const { lots, streets, places } = S.data.search(q);
    const group = (title, html) => (html ? `<div class="r-group"><div class="r-title">${esc(title)}</div>${html}</div>` : '');
    const lotsHtml = lots.map(l => `<button type="button" class="result" role="option" data-lot="${esc(l.name)}">${icon('lot', 'lead')}<span><b>${esc(t('lotN', { n: l.name }))}</b><small>${esc(l.streets[0] || t('noStreet'))}</small></span>${S.home && lotKey(S.home) === l.key ? icon('home', 'trail') : ''}</button>`).join('');
    const streetsHtml = streets.map(s => `<button type="button" class="result" role="option" data-street="${esc(s.name)}">${icon('road', 'lead')}<span><b>${esc(s.name)}</b><small>${esc(s.lots.length === 1 ? t('oneLot') : t('lotsN', { n: s.lots.length }))}${s.lots.length ? ` · ${esc(rangeOf(s.lots))}` : ''}</small></span></button>`).join('');
    const placesHtml = places.map(p => `<button type="button" class="result" role="option" data-place="${p.id}">${icon(placeIcon(p.kind), `lead k-${p.kind}`)}<span><b>${esc(p.name)}</b><small>${esc(t('placeKinds')[p.kind] || '')}</small></span></button>`).join('');
    const html = group(t('resultsLots'), lotsHtml) + group(t('resultsStreets'), streetsHtml) + group(t('resultsPlaces'), placesHtml);
    results.innerHTML = html || `<div class="r-empty"><b>${esc(t('noResults', { q }))}</b><small>${esc(t('noResultsHint'))}</small></div>`;
    resultItems().forEach((el, k) => { el.id = `result-${k}`; });
    results.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    document.body.classList.add('searching');
    if (resultItems().length) setActive(0);
}

function setActive(i) {
    const items = resultItems();
    items.forEach((el, k) => el.classList.toggle('active', k === i));
    activeResult = i;
    if (items[i]) {
        items[i].scrollIntoView({ block: 'nearest' });
        input.setAttribute('aria-activedescendant', items[i].id);
    }
}

function pickResult(el) {
    if (!el) return;
    hideResults(true);
    if (el.dataset.lot) selectLot(S.data.lot(el.dataset.lot));
    else if (el.dataset.street) selectStreet(S.data.street(el.dataset.street));
    else if (el.dataset.place) selectPlace(S.data.places[+el.dataset.place]);
    // keyboard and screen reader users carry on in the panel
    const title = $('.pv-title', panel);
    if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
}

function hideResults(blur) {
    results.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    document.body.classList.remove('searching');
    if (blur) input.blur();
}

input.addEventListener('input', showResults);
input.addEventListener('focus', () => { if (input.value.trim()) showResults(); });
input.addEventListener('keydown', e => {
    const items = resultItems();
    if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); setActive((activeResult + 1) % items.length); }
    else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); setActive((activeResult - 1 + items.length) % items.length); }
    else if (e.key === 'Enter') { e.preventDefault(); pickResult(items[Math.max(0, activeResult)]); }
    else if (e.key === 'Escape') { if (input.value) { input.value = ''; showResults(); } else input.blur(); }
});
results.addEventListener('pointerdown', e => e.preventDefault()); // keep the keyboard while picking
results.addEventListener('click', e => pickResult(e.target.closest('.result')));
$('#searchbox').addEventListener('submit', e => { e.preventDefault(); pickResult(resultItems()[Math.max(0, activeResult)]); });
$('#btn-clear').addEventListener('click', () => { input.value = ''; showResults(); input.focus(); });
document.addEventListener('pointerdown', e => {
    if (!results.hidden && !e.target.closest('#top')) hideResults(false);
});
document.addEventListener('keydown', e => {
    if (e.key === '/' && document.activeElement !== input && !e.target.closest('input, textarea')) { e.preventDefault(); input.focus(); input.select(); }
    else if (e.key === 'Escape' && document.activeElement !== input) {
        if (!$('#layers').hidden) closeLayers();
        else if (S.dir) endDirections();
        else if (S.sel || S.view) clearSelection();
    }
});

// ------------------------------------------------------------------------------------------------ chips, menu

function renderChips() {
    const home = S.home && S.data ? S.data.lot(S.home) : null;
    const chip = $('.chip[data-act="home"]');
    chip.classList.toggle('is-set', Boolean(home));
    $('span', chip).textContent = home ? t('lotN', { n: home.name }) : t('chipHome');
    chip.querySelector('use').setAttribute('href', home ? '#i-home-fill' : '#i-home');
}

// French ⇄ English, from the chips or the About panel; the open panel follows
function switchLang() {
    setLang(lang === 'fr' ? 'en' : 'fr');
    translateShell();
    if (sheetState === 'closed') return;
    if (S.dir) renderDirections();
    else if (S.sel) reopenSelection();
    else if (S.view === 'about') renderAbout();
    else if (S.view) renderDirectory(S.view);
}

$('#chips').addEventListener('click', e => {
    const b = e.target.closest('.chip');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'lang') { switchLang(); return; }
    if (!S.data) return;
    if (act === 'home') {
        const home = S.home ? S.data.lot(S.home) : null;
        if (home) selectLot(home); else renderDirectory('home');
        return;
    }
    if (S.view === act) closePanel(); else renderDirectory(act);
});

$('#btn-menu').addEventListener('click', () => {
    if (S.view === 'about') closePanel(); else renderDirectory('about');
});

function translateShell() {
    document.documentElement.lang = lang;
    $('.chip-lang').lang = lang === 'fr' ? 'en' : 'fr';
    $$('[data-t]').forEach(el => { el.textContent = t(el.dataset.t); });
    $$('[data-t-aria]').forEach(el => el.setAttribute('aria-label', t(el.dataset.tAria)));
    $$('[data-t-title]').forEach(el => { el.title = t(el.dataset.tTitle); });
    input.placeholder = t('searchPlaceholder');
    input.setAttribute('aria-label', t('searchLabel'));
    $('#map').setAttribute('aria-label', t('mapLabel'));
    renderChips();
    if (S.data) showResults();
}

// ------------------------------------------------------------------------------------------------ layers

function openLayers() {
    const pop = $('#layers');
    $$('.layer-opt', pop).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.base === S.base)));
    $('#opt-terrain').checked = S.terrain;
    $('#opt-numbers').checked = S.lotNumbers;
    pop.hidden = false;
    $('#btn-layers').setAttribute('aria-expanded', 'true');
}

function closeLayers() {
    $('#layers').hidden = true;
    $('#btn-layers').setAttribute('aria-expanded', 'false');
}

$('#btn-layers').addEventListener('click', e => {
    e.stopPropagation();
    if ($('#layers').hidden) openLayers(); else closeLayers();
});
document.addEventListener('pointerdown', e => {
    if (!$('#layers').hidden && !e.target.closest('#layers, #btn-layers')) closeLayers();
});
$('#layers').addEventListener('click', e => {
    const b = e.target.closest('.layer-opt');
    if (b) {
        S.base = b.dataset.base;
        store.set('base', S.base);
        $$('.layer-opt').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        restyle();
    }
});
$('#opt-terrain').addEventListener('change', e => {
    S.terrain = e.target.checked;
    store.set('terrain', S.terrain ? '1' : '0');
    restyle();
    if (S.map) S.map.easeTo({ pitch: S.terrain ? 60 : 0, duration: dur(900) });
});
$('#opt-numbers').addEventListener('change', e => {
    S.lotNumbers = e.target.checked;
    store.set('lotNumbers', S.lotNumbers ? '1' : '0');
    restyle();
});

function styleOptions() {
    return { base: S.base, dark: S.dark, terrain: S.terrain, lotNumbers: S.lotNumbers, lotsHull: S.hull, planBounds: S.data ? S.data.bounds.flat() : undefined };
}

function restyle() {
    document.body.dataset.base = S.base;
    if (!S.map || !S.mapReady) return;
    diffStyle(S.map, buildStyle(styleOptions()));
    S.map.setTerrain(S.terrain ? { source: 'dem3d', exaggeration: 1.35 } : null);
    S.map.setMaxPitch(S.terrain ? 75 : 60);
}

darkMQ.addEventListener('change', e => { S.dark = e.matches; restyle(); });

// ------------------------------------------------------------------------------------------------ location

const locator = new Locator({
    onFix(fix) {
        const first = !S.me;
        S.me = fix;
        drawMe();
        if (!inTahiti(fix.lngLat)) {
            if (first) {
                toast(t('locationFar', { d: fmtDistance(distance(fix.lngLat, CENTER)) }), { ms: 5000 });
                S.follow = false;
                updateLocateButton();
            }
            return;
        }
        if (S.follow && S.map) {
            const opts = { center: fix.lngLat, offset: viewOffset(), duration: dur(first ? 900 : 650), essential: true };
            if (first) opts.zoom = Math.max(S.map.getZoom(), 17.5);
            if (S.compass && S.heading !== null) opts.bearing = S.heading;
            S.map.easeTo(opts);
        }
        if (first && S.sel && !S.dir) reopenSelection(); // shows the distance
        fixWaiters.splice(0).forEach(r => r(fix));
    },
    onError(code) {
        S.locError = code;
        fixWaiters.splice(0).forEach(r => r(null));
        setTimeout(() => { S.locError = null; }, 1000);
        S.follow = false;
        updateLocateButton();
        if (code === 'denied') {
            if (isInAppBrowser()) {
                const ext = externalBrowserUrl();
                toast(t('locationInApp'), ext ? { action: t('openInBrowser'), onAction: () => { location.href = ext; }, ms: 8000 } : { ms: 8000 });
            } else toast(t('locationDenied'), { ms: 6000 });
        } else toast(t('locationUnavailable'));
    },
});
const fixWaiters = [];
const waitForFix = ms => new Promise(resolve => {
    fixWaiters.push(resolve);
    setTimeout(() => resolve(S.me), ms);
});

function startLocating({ follow = true } = {}) {
    S.follow = follow;
    locator.start();
    if (!S.stopHeading) {
        watchHeading(h => {
            S.heading = h;
            drawMeHeading();
            if (S.compass && S.follow && S.map) S.map.rotateTo(h, { duration: dur(300), offset: viewOffset() });
        }).then(stop => { S.stopHeading = stop; });
    }
    updateLocateButton();
}

function drawMe() {
    if (!S.map || !S.mapReady || !S.me) return;
    if (!S.meMarker) {
        const el = document.createElement('div');
        el.className = 'me';
        el.innerHTML = '<span class="me-heading"></span><span class="me-dot"></span>';
        el.setAttribute('aria-label', t('youAreHere'));
        S.meMarker = new S.ml.Marker({ element: el, anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map' });
    }
    S.meMarker.setLngLat(S.me.lngLat).addTo(S.map);
    S.map.getSource('me').setData({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circleRing(S.me.lngLat, Math.min(S.me.accuracy, 250))] } });
    drawMeHeading();
}

function drawMeHeading() {
    if (!S.meMarker) return;
    const h = S.heading ?? (S.me && S.me.heading);
    const el = S.meMarker.getElement();
    el.classList.toggle('has-heading', h !== null && h !== undefined);
    if (h !== null && h !== undefined) el.style.setProperty('--heading', `${h}deg`);
}

function updateLocateButton() {
    const b = $('#btn-locate');
    b.classList.toggle('is-on', locator.active);
    b.classList.toggle('is-follow', locator.active && S.follow);
    b.classList.toggle('is-compass', locator.active && S.follow && S.compass);
    $('use', b).setAttribute('href', S.compass && S.follow ? '#i-compass-follow' : locator.active && S.follow ? '#i-locate-fill' : '#i-locate');
}

$('#btn-locate').addEventListener('click', () => {
    if (!locator.active) {
        S.compass = false;
        startLocating({ follow: true });
        if (S.me) locator.onFix(S.me);
        return;
    }
    if (!S.follow) {
        S.follow = true;
        S.compass = false;
        if (S.me) locator.onFix({ ...S.me });
    } else if (!S.compass && S.heading !== null) {
        S.compass = true;
        if (S.map) S.map.rotateTo(S.heading, { duration: dur(400), offset: viewOffset() });
    } else {
        S.compass = false;
        if (S.map) S.map.rotateTo(0, { duration: dur(400), offset: viewOffset() });
    }
    updateLocateButton();
});

// ------------------------------------------------------------------------------------------------ map

function initMap(ml) {
    S.ml = ml;
    const saved = (() => { try { return JSON.parse(sessionStorage.getItem('ph.view')); } catch { return null; } })();
    const map = new ml.Map({
        container: 'map',
        style: buildStyle(styleOptions()),
        center: saved ? saved.c : CENTER,
        zoom: saved ? saved.z : (desktopMQ.matches ? 15.6 : 14.9),
        bearing: saved ? saved.b : 0,
        pitch: S.terrain ? 55 : 0,
        minZoom: 10,
        maxZoom: 20.5,
        maxPitch: S.terrain ? 75 : 60,
        maxBounds: [[TAHITI_BOUNDS[0][0] - 0.3, TAHITI_BOUNDS[0][1] - 0.3], [TAHITI_BOUNDS[1][0] + 0.3, TAHITI_BOUNDS[1][1] + 0.3]],
        attributionControl: false,
        dragRotate: true,
        pitchWithRotate: true,
        touchPitch: true,
        renderWorldCopies: false,
        fadeDuration: 200,
        cancelPendingTileRequestsWhileZooming: true,
        maxTileCacheZoomLevels: 6,
        localIdeographFontFamily: false,
    });
    S.map = map;
    window.__map = map; // for debugging and tests (tools/shot.mjs, tools/og-images.mjs)
    window.__app = { S, selectLot, clearSelection, highlight, restyle };
    map.addControl(new ml.AttributionControl({ compact: true }), 'bottom-left');
    map.addControl(new ml.ScaleControl({ maxWidth: 110, unit: 'metric' }), 'bottom-left');
    map.on('error', e => {
        // a missing tile or a slow tile server is not worth a message
        if (e && e.error && !/tile|Failed to fetch|AbortError|404/i.test(String(e.error.message || e.error))) console.warn(e.error);
    });
    map.once('load', () => {
        S.mapReady = true;
        document.body.classList.add('map-ready');
        if (S.terrain) map.setTerrain({ source: 'dem3d', exaggeration: 1.35 });
        // attribution folded into its (i) button: the credits stay one tap away without covering the map
        const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
        if (attrib) attrib.classList.remove('maplibregl-compact-show');
        if (S.data) feedMap();
        map.once('idle', () => setTimeout(startServiceWorker, 1500));
    });
    map.on('click', onMapClick);
    map.on('mousemove', onMapHover);
    map.on('mouseout', () => setHover(null));
    map.on('dragstart', () => {
        if (S.follow) { S.follow = false; S.compass = false; updateLocateButton(); }
        if (!$('#layers').hidden) closeLayers();
    });
    map.on('rotate', updateCompass);
    map.on('pitch', updateCompass);
    map.on('moveend', () => {
        try { sessionStorage.setItem('ph.view', JSON.stringify({ c: map.getCenter().toArray(), z: map.getZoom(), b: map.getBearing() })); } catch { /* ignore */ }
    });
    updateCompass();
}

function feedMap() {
    const map = S.map;
    const d = S.data;
    map.getSource('lots').setData(d.lotsGeoJSON());
    map.getSource('lot-labels').setData(d.lotLabelsGeoJSON());
    map.getSource('streets').setData(d.streetsGeoJSON());
    map.getSource('places').setData(d.placesGeoJSON());
    restyle();
    highlight();
    drawMe();
}

function updateCompass() {
    const map = S.map;
    const b = $('#btn-compass');
    const rotated = Math.abs(map.getBearing()) > 0.5 || map.getPitch() > 1;
    b.hidden = !rotated;
    $('.needle', b).style.transform = `rotate(${-map.getBearing()}deg)`;
}

$('#btn-compass').addEventListener('click', () => {
    S.compass = false;
    updateLocateButton();
    S.map.easeTo({ bearing: 0, pitch: S.terrain ? S.map.getPitch() : 0, duration: dur(500) });
});
$('#btn-zoom-in').addEventListener('click', () => S.map && S.map.zoomIn({ duration: dur(250) }));
$('#btn-zoom-out').addEventListener('click', () => S.map && S.map.zoomOut({ duration: dur(250) }));

function onMapClick(e) {
    const map = S.map;
    if (!S.data) return;
    if (!results.hidden) { hideResults(true); return; }
    const box = (r) => [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]];
    const place = map.queryRenderedFeatures(box(10), { layers: ['place-dot'] })[0];
    if (place) return selectPlace(S.data.places[place.id]);
    const lot = map.queryRenderedFeatures(e.point, { layers: ['lot-fill'] })[0];
    if (lot) {
        const l = S.data.lots[lot.id];
        if (S.sel && S.sel.item === l) { if (!desktopMQ.matches) setSheet(sheetState === 'full' ? 'peek' : 'full'); return; }
        return selectLot(l, { fly: false });
    }
    const streets = map.queryRenderedFeatures(box(12), { layers: ['street-hit'] });
    if (streets.length) {
        // the nearest street piece to the tap
        const s = S.data.streets[streets[0].id];
        return selectStreet(s, { fly: false });
    }
    if (S.sel || S.view) clearSelection();
}

let hoverRaf = 0;
function onMapHover(e) {
    if (hoverRaf || !S.data) return;
    hoverRaf = requestAnimationFrame(() => {
        hoverRaf = 0;
        const f = S.map.queryRenderedFeatures(e.point, { layers: ['lot-fill', 'place-dot', 'street-hit'] })[0];
        S.map.getCanvas().style.cursor = f ? 'pointer' : '';
        setHover(f && f.layer.id === 'lot-fill' ? f.id : null);
    });
}

function setHover(id) {
    if (!S.map || !S.mapReady || S.hover === id) return;
    if (S.hover !== null && S.hover !== undefined) S.map.setFeatureState({ source: 'lots', id: S.hover }, { hover: false });
    S.hover = id;
    if (id !== null && id !== undefined) S.map.setFeatureState({ source: 'lots', id }, { hover: true });
}

// ------------------------------------------------------------------------------------------------ start

function showFatal(msg) {
    const el = $('#fatal');
    el.textContent = msg;
    el.hidden = false;
}

async function start() {
    translateShell();
    document.body.dataset.base = S.base;
    const dataP = loadNeighbourhood().then(d => {
        S.data = d;
        S.hull = lotsHull(d.lots);
        renderChips();
        if (input.value.trim()) showResults();
        applyUrl({ fly: false });
        if (S.mapReady) feedMap();
        return d;
    }).catch(err => {
        console.error(err);
        toast(t('dataError'), { action: t('retry'), onAction: () => location.reload(), ms: 600000 });
    });
    try {
        const ml = await mapEngine;
        await dataP;
        initMap(ml);
        if (S.sel && S.map) {
            const sel = S.sel;
            const coords = sel.type === 'lot' ? (sel.item.ring || [sel.item.gate]) : sel.type === 'street' ? sel.item.lines.flat() : [sel.item.at];
            const camera = S.map.cameraForBounds(bboxOf(coords), { padding: viewPadding(56), maxZoom: sel.type === 'lot' ? 17.9 : 17.5 });
            if (camera) S.map.jumpTo(camera);
        }
    } catch (err) {
        console.error(err);
        showFatal(t('mapError'));
    }
}

addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installPrompt = e; });
addEventListener('offline', () => toast(t('offline'), { ms: 5000 }));

// Offline support starts once the map is up, so that its downloads never slow the first visit down
let swStarted = false;
function startServiceWorker() {
    if (swStarted || !('serviceWorker' in navigator) || location.protocol !== 'https:') return;
    swStarted = true;
    let reloading = false;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !reloading) { reloading = true; location.reload(); }
    });
    const offerUpdate = w => toast(t('updateReady'), { action: t('reload'), onAction: () => w.postMessage('skipWaiting'), ms: 10000 });
    navigator.serviceWorker.register(new URL('sw.js', BASE)).then(reg => {
        if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
        reg.addEventListener('updatefound', () => {
            const w = reg.installing;
            w && w.addEventListener('statechange', () => {
                if (w.state === 'installed' && navigator.serviceWorker.controller) {
                    offerUpdate(w);
                }
            });
        });
    }).catch(() => { /* offline support is a bonus */ });
}
setTimeout(startServiceWorker, 20000);

start();
