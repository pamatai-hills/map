#!/usr/bin/env node
// Renders the images of the site with the app itself (Playwright + the local server):
//   og/default.jpg          link preview of the site (1200×630): the lotissement in relief
//   og/lot/<LOT>.jpg        link preview of each lot page: its map, the lot in red (1200×630)
//   icons/layer-*.jpg       thumbnails of the layer picker
//   node tools/og-images.mjs [--thumbs] [--default] [--lots [75A 120 ...]]     (no option: everything)
// The lot previews are made at deploy time (GitHub Actions, cached until the data changes), not committed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { serve } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const all = !args.some(a => a.startsWith('--'));
const want = f => all || args.includes(f);
const lotArgs = args.includes('--lots') ? args.slice(args.indexOf('--lots') + 1).filter(a => !a.startsWith('--')) : [];

const W = 1200, H = 630, BAND = 132;
const OSM = '© OpenStreetMap · OpenFreeMap';
const logo = fs.readFileSync(path.join(ROOT, 'icons/icon.svg'), 'utf8').replace(/<\?xml[^>]*>/, '');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const kb = f => `${(fs.statSync(f).size / 1024).toFixed(0)} KB`;

const { server, url } = await serve(0);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ deviceScaleFactor: 1, colorScheme: 'light', locale: 'fr-FR', serviceWorkers: 'block' });
// the app's remembered choices out of the way
await ctx.addInitScript(() => { localStorage.clear(); sessionStorage.clear(); });
const page = await ctx.newPage();
page.on('pageerror', e => console.log(`[pageerror] ${e.message}`));

const CSS = `
    #top, #sheet, .ctrls, #btn-locate, #layers, #toast, .maplibregl-control-container { display: none !important; }
    .pin { transition: none !important; animation: none !important; }
    #og-band {
        position: fixed; left: 0; right: 0; bottom: 0; height: ${BAND}px; z-index: 50;
        display: flex; align-items: center; gap: 26px; padding: 0 44px;
        background: #fff; color: #15181d; box-shadow: 0 -1px 0 rgba(0,0,0,.08), 0 -10px 30px rgba(0,0,0,.08);
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif;
    }
    #og-band svg { width: 84px; height: 84px; flex: none; border-radius: 20px; }
    #og-band .t { display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1; }
    #og-band .h { font-size: 46px; font-weight: 750; letter-spacing: -0.02em; line-height: 1.05; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #og-band .h em { font-style: normal; color: #0b7d74; }
    #og-band .s { font-size: 25px; color: #5b6470; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #og-band .c { align-self: flex-end; margin-bottom: 14px; font-size: 13px; color: #8a929c; white-space: nowrap; }
`;

// A fresh start of the app for each kind of image: hidden controls, a band for the title (unless bare)
async function fresh({ width = W, height = H, base = 'plan', terrain = false, numbers = true, bare = false } = {}) {
    await page.setViewportSize({ width, height });
    await page.addInitScript(([base, terrain, numbers]) => {
        localStorage.setItem('ph.base', base);
        localStorage.setItem('ph.terrain', terrain ? '1' : '0');
        localStorage.setItem('ph.lotNumbers', numbers ? '1' : '0');
    }, [base, terrain, numbers]);
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__map && window.__map.loaded() && window.__app && window.__app.S.data && document.body.classList.contains('map-ready'), null, { timeout: 60000 });
    await page.addStyleTag({ content: CSS });
    if (!bare) {
        await page.evaluate(logo => {
            const band = document.createElement('div');
            band.id = 'og-band';
            band.innerHTML = `${logo}<div class="t"><div class="h"></div><div class="s"></div></div><div class="c"></div>`;
            document.body.append(band);
        }, logo);
    }
}

async function band(title, sub, credit = OSM) {
    await page.evaluate(([title, sub, credit]) => {
        document.querySelector('#og-band .h').innerHTML = title;
        document.querySelector('#og-band .s').textContent = sub;
        document.querySelector('#og-band .c').textContent = credit;
    }, [title, sub, credit]);
}

async function hide(ids) {
    await page.evaluate(ids => {
        const map = window.__map;
        for (const l of map.getStyle().layers) if (ids === 'symbols' ? l.type === 'symbol' || l.id.startsWith('place-') : ids.includes(l.id)) map.setLayoutProperty(l.id, 'visibility', 'none');
    }, ids);
}

async function idle(extra = 60) {
    await page.evaluate(() => new Promise(resolve => {
        const map = window.__map;
        const done = () => (map.loaded() && map.areTilesLoaded() ? resolve() : map.once('idle', () => resolve()));
        requestAnimationFrame(() => requestAnimationFrame(done));
    }));
    await page.waitForTimeout(extra);
}

if (want('--thumbs')) {
    // the same view in each base layer, for the layer picker
    for (const base of ['plan', 'lots', 'satellite']) {
        await fresh({ width: 240, height: 240, base, numbers: false, bare: true });
        await hide('symbols');
        await page.evaluate(() => window.__map.jumpTo({ center: [-149.5737, -17.5703], zoom: 16.4, bearing: 0, pitch: 0 }));
        await idle(600);
        const out = path.join(ROOT, `icons/layer-${base}.jpg`);
        await page.screenshot({ path: out, type: 'jpeg', quality: 78 });
        console.log(`icons/layer-${base}.jpg ${kb(out)}`);
    }
}

if (want('--default')) {
    // the lotissement in relief, looking up the valley from the lagoon
    await fresh({ base: 'satellite', terrain: true });
    await band('Pamatai Hills', 'Le plan du lotissement · Faaʻa, Tahiti', '© Esri, Maxar · OpenStreetMap');
    await hide(['place-dot', 'place-label', 'place-name', 'road-label']);
    await page.evaluate(band => window.__map.jumpTo({ center: [-149.5768, -17.5728], zoom: 15.6, bearing: 160, pitch: 55, padding: { top: 0, bottom: band, left: 0, right: 0 } }), BAND);
    await page.waitForTimeout(1500);
    await idle(600);
    const out = path.join(ROOT, 'og/default.jpg');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await page.screenshot({ path: out, type: 'jpeg', quality: 80 });
    console.log(`og/default.jpg ${kb(out)}`);
}

if (want('--lots')) {
    await fresh({ base: 'plan' });
    const lots = await page.evaluate(names => {
        const d = window.__app.S.data;
        return (names.length ? names.map(n => d.lot(n)).filter(Boolean) : d.lots).map(l => ({ name: l.name, street: l.streets[0] || '' }));
    }, lotArgs);
    fs.mkdirSync(path.join(ROOT, 'og/lot'), { recursive: true });
    const t0 = Date.now();
    let bytes = 0;
    for (const [i, lot] of lots.entries()) {
        await band(`Lot <em>${esc(lot.name)}</em>`, `${lot.street ? `${lot.street} · ` : ''}Pamatai Hills, Faaʻa`);
        await page.evaluate(([name, band]) => {
            const app = window.__app;
            const l = app.S.data.lot(name);
            app.S.sel = { type: 'lot', item: l };
            app.highlight();
            const ring = l.ring || [l.gate];
            const lng = ring.map(p => p[0]), lat = ring.map(p => p[1]);
            const bounds = [[Math.min(...lng), Math.min(...lat)], [Math.max(...lng), Math.max(...lat)]];
            const cam = window.__map.cameraForBounds(bounds, { padding: { top: 150, bottom: band + 110, left: 300, right: 300 }, maxZoom: 18.4 });
            window.__map.jumpTo({ center: cam.center, zoom: Math.max(17.2, cam.zoom), bearing: 0, pitch: 0 });
        }, [lot.name, BAND]);
        await idle();
        const out = path.join(ROOT, 'og/lot', `${lot.name}.jpg`);
        await page.screenshot({ path: out, type: 'jpeg', quality: 72 });
        bytes += fs.statSync(out).size;
        if ((i + 1) % 50 === 0 || i === lots.length - 1) console.log(`og/lot: ${i + 1}/${lots.length} (${((Date.now() - t0) / 1000).toFixed(0)} s, ${(bytes / 1048576).toFixed(1)} MB)`);
    }
}

await browser.close();
server.close();
