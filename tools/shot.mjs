#!/usr/bin/env node
// Screenshot of the local preview (tools/serve.mjs), for checking the UI and for the README.
//   node tools/shot.mjs <path> <out.png> [--mobile|--desktop] [--dark] [--wait ms] [--eval "js"] [--click "selector"]...
// Prints the page's console warnings and errors.

import { chromium } from 'playwright';

const args = process.argv.slice(2);
const [p = '', out = 'shot.png'] = args.filter(a => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.match(/^--(wait|eval|click|type|port|size|init|settle)$/));
const flag = f => args.includes(f);
const vals = f => args.flatMap((a, i) => (a === f ? [args[i + 1]] : []));
const port = vals('--port')[0] || 8080;
const mobile = !flag('--desktop');
const size = vals('--size')[0];
const [w, h] = size ? size.split('x').map(Number) : mobile ? [390, 844] : [1440, 900];

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: flag('--dark') ? 'dark' : 'light',
    locale: flag('--en') ? 'en-US' : 'fr-FR',
    geolocation: flag('--geo') ? { latitude: -17.5745, longitude: -149.5752, accuracy: 15 } : undefined,
    permissions: flag('--geo') ? ['geolocation'] : [],
    serviceWorkers: 'block',
});
for (const js of vals('--init')) await ctx.addInitScript(js);
const page = await ctx.newPage();
page.on('console', m => { if (['error', 'warning'].includes(m.type())) console.log(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => console.log(`[pageerror] ${e.message}`));
page.on('requestfailed', r => { if (!/openfreemap|arcgis|amazonaws/.test(r.url())) console.log(`[failed] ${r.url()} ${r.failure()?.errorText}`); });
const t0 = Date.now();
await page.goto(`http://localhost:${port}/map/${p}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__map && window.__map.loaded() && document.body.classList.contains('map-ready'), null, { timeout: 30000 }).catch(() => console.log('[warn] map not loaded in 30 s'));
console.log(`ready in ${Date.now() - t0} ms`);
for (let i = 0; i < args.length; i++) {
    const a = args[i], v = args[i + 1];
    if (a === '--click') { await page.click(v); await page.waitForTimeout(500); }
    if (a === '--type') { await page.fill('#q', v); await page.waitForTimeout(300); }
    if (a === '--eval') { const r = await page.evaluate(v); try { if (r !== undefined) console.log('eval:', JSON.stringify(r)); } catch { /* not printable */ } await page.waitForTimeout(300); }
    if (a === '--wait') await page.waitForTimeout(Number(v));
}
await page.waitForFunction(() => !window.__map || window.__map.areTilesLoaded(), null, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(Number(vals('--settle')[0] || 900));
await page.screenshot({ path: out });
await browser.close();
