#!/usr/bin/env node
// Builds the published site into _site/ (run by the GitHub Pages workflow):
//   - every file of the app
//   - one page per lot, lot/<LOT>/index.html: the app itself (same index.html, <base href="../../">) with the lot's
//     own title and link preview (Open Graph), so a shared link shows "Lot 75A · Voie E" and its map
//   - sitemap.xml
//   node tools/build-pages.mjs [outDir]

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SITE = 'https://pamatai-hills.github.io/map/';
const PUBLISH = ['index.html', '404.html', 'manifest.webmanifest', 'sw.js', 'robots.txt', 'css', 'js', 'data', 'icons', 'og', 'vendor', 'LICENSE'];

const data = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'data/pamatai-hills.json'), 'utf8'));
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const lotName = n => n.toUpperCase();

function setMeta(html, attr, key, value) {
    const re = new RegExp(`(<meta ${attr}="${key}" content=")[^"]*(")`);
    if (!re.test(html)) throw new Error(`index.html has no <meta ${attr}="${key}">`);
    return html.replace(re, `$1${esc(value)}$2`);
}

let cache = null;
function lotsByName() {
    if (!cache) cache = new Map(data().lots.map(l => [lotName(l.n), l]));
    return cache;
}

// The page of one lot, or null when there is no such lot (exact name, as GitHub Pages paths are case-sensitive)
export function lotPage(name) {
    const lot = lotsByName().get(name);
    if (!lot || lotName(lot.n) !== name) return null;
    const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const url = `${SITE}lot/${encodeURIComponent(name)}/`;
    const street = lot.s && lot.s[0];
    const title = `Lot ${name}${street ? ` · ${street}` : ''} — Pamatai Hills`;
    const desc = `Lot ${name}${street ? `, ${street}` : ''}, lotissement Pamatai Hills, Faaʻa (Tahiti). Plan, itinéraire jusqu’au portail et partage.`;
    const og = fs.existsSync(path.join(ROOT, 'og/lot', `${name}.jpg`)) ? `${SITE}og/lot/${encodeURIComponent(name)}.jpg` : `${SITE}og/default.jpg`;
    let html = index
        .replace('<!--base-->', '<base href="../../">')
        .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
        .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${esc(url)}$2`);
    html = setMeta(html, 'name', 'description', desc);
    html = setMeta(html, 'property', 'og:title', title);
    html = setMeta(html, 'property', 'og:description', desc);
    html = setMeta(html, 'property', 'og:url', url);
    html = setMeta(html, 'property', 'og:image', og);
    return html;
}

function copy(src, dst) {
    const st = fs.statSync(src);
    if (st.isDirectory()) {
        fs.mkdirSync(dst, { recursive: true });
        for (const f of fs.readdirSync(src)) copy(path.join(src, f), path.join(dst, f));
    } else {
        fs.copyFileSync(src, dst);
    }
}

function build(out) {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    for (const f of PUBLISH) if (fs.existsSync(path.join(ROOT, f))) copy(path.join(ROOT, f), path.join(out, f));
    const names = [...lotsByName().keys()];
    for (const name of names) {
        const dir = path.join(out, 'lot', name);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'index.html'), lotPage(name));
    }
    const today = new Date().toISOString().slice(0, 10);
    const urls = [SITE, ...names.map(n => `${SITE}lot/${encodeURIComponent(n)}/`)];
    fs.writeFileSync(path.join(out, 'sitemap.xml'),
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `<url><loc>${esc(u)}</loc><lastmod>${today}</lastmod></url>`).join('\n')}\n</urlset>\n`);
    fs.writeFileSync(path.join(out, '.nojekyll'), '');
    // the service worker's cache name follows the content of the app, so each deployment reaches every visitor once
    // (every file it keeps for offline use counts), and the plan's tiles are fetched again only when they change
    let sw = fs.readFileSync(path.join(out, 'sw.js'), 'utf8');
    const shell = [...sw.match(/const SHELL_FILES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
    const build = crypto.createHash('sha256');
    for (const f of shell) build.update(f).update(fs.readFileSync(path.join(out, f)));
    const plan = crypto.createHash('sha256');
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).forEach(e => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p); else plan.update(path.relative(out, p)).update(fs.readFileSync(p));
    });
    walk(path.join(out, 'data/plan/tiles'));
    for (const [name, value] of [['BUILD', build], ['PLAN', plan]]) {
        const from = `const ${name} = 'dev';`;
        if (!sw.includes(from)) throw new Error(`sw.js: no ${name} to set`);
        sw = sw.replace(from, `const ${name} = '${value.digest('hex').slice(0, 12)}';`);
    }
    fs.writeFileSync(path.join(out, 'sw.js'), sw);
    console.log(`${out}: app + ${names.length} lot pages + sitemap.xml`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    build(path.resolve(process.argv[2] || path.join(ROOT, '_site')));
}
