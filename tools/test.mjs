#!/usr/bin/env node
// Checks of the data, the search, the plus codes and the published site. Run before each deployment.
//   node tools/test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lotKey, Neighbourhood } from '../js/data.js';
import { plusCode, distance, pointInRing, TAHITI_BOUNDS } from '../js/geo.js';
import { STRINGS } from '../js/i18n.js';
import { lotPage } from './build-pages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const raw = JSON.parse(read('data/pamatai-hills.json'));
const hood = new Neighbourhood(raw);

test('lot keys: what people type matches the plan', () => {
    for (const [typed, key] of [
        ['75A', '75A'], ['75 a', '75A'], ['Lot n° 75-b', '75B'], ['lot75b', '75B'],
        ['IV-01', 'IV1'], ['iv 1', 'IV1'], ['15-1', '15-1'], ['15.1', '15-1'], ['151', '151'],
        ['355-A', '355A'], ['355a', '355A'], ['007', '7'],
    ]) assert.equal(lotKey(typed), key, typed);
});

test('search finds lots, streets and places', () => {
    const first = q => hood.search(q).lots[0]?.name;
    assert.equal(first('75a'), '75A');
    assert.equal(first('Lot 75 B'), '75B');
    assert.equal(first('15-1'), '15-1');
    assert.equal(first('iv-12'), 'IV-12');
    assert.equal(first('355 c'), '355-C');
    assert.ok(!hood.search('15-1').lots.some(l => l.name === '151'), '15-1 is not 151');
    assert.ok(hood.search('IV').lots.length > 0, '"IV" lists the IV lots');
    assert.equal(hood.search('voie e').streets[0]?.name, 'Voie E');
    assert.equal(hood.search('impasse c 2').streets[0]?.name, 'Impasse C-2');
    assert.equal(hood.search('superette').places[0]?.name, 'Superette');
    assert.equal(hood.search('magasin').places[0]?.name, 'Superette', 'aliases');
    assert.equal(hood.search('espace vert').places.length, 1, 'same-name places appear once');
    assert.equal(hood.lot('75a')?.name, '75A');
    assert.equal(hood.street('voie e')?.name ?? hood.street('Voie E')?.name, 'Voie E');
});

test('plus codes match the reference implementation', () => {
    // test vectors of github.com/google/open-location-code (test_data/encoding.csv)
    assert.equal(plusCode(20.3700625, 2.7821875, 10), '7FG49QCJ+2V');
    assert.equal(plusCode(20.3701125, 2.782234375, 11), '7FG49QCJ+2VX');
    assert.equal(plusCode(47.0000625, 8.0000625, 10), '8FVC2222+22');
    assert.equal(plusCode(-41.2730625, 174.7859375, 10), '4VCPPQGP+Q9');
    // and here: the lots are in 53JG (Faaʻa)
    assert.match(plusCode(-17.5726, -149.5762), /^5[23]\w{6}\+\w{3}$/);
});

test('data: every lot is complete and in place', () => {
    const [[w, s], [e, n]] = TAHITI_BOUNDS;
    const names = new Set(), keys = new Set();
    const streetNames = new Set(raw.streets.map(st => st.n));
    for (const l of hood.lots) {
        assert.ok(!names.has(l.name), `duplicate lot ${l.name}`);
        assert.ok(!keys.has(l.key), `duplicate key ${l.key} (${l.name})`);
        names.add(l.name);
        keys.add(l.key);
        for (const [lng, lat] of [l.label, l.gate]) assert.ok(lng > w && lng < e && lat > s && lat < n, `lot ${l.name} outside Tahiti`);
        if (l.ring) {
            assert.ok(l.ring.length >= 3, `lot ${l.name}: ring of ${l.ring.length} points`);
            assert.ok(pointInRing(l.label, l.ring) || distance(l.label, l.gate) < 60, `lot ${l.name}: label far from its lot`);
            assert.ok(distance(l.gate, l.label) < 120, `lot ${l.name}: gate ${distance(l.gate, l.label).toFixed(0)} m from the lot`);
        }
        for (const st of l.streets) assert.ok(streetNames.has(st), `lot ${l.name}: unknown street ${st}`);
        assert.ok(/^[0-9A-Z][0-9A-Z.-]*$/.test(l.name), `lot name ${l.name} is not safe in a URL path`);
    }
    // the lots of the newest parts (600s, IV) are on lanes the plan does not name
    assert.ok(hood.lots.filter(l => !l.streets.length).length < 0.1 * hood.lots.length, 'most lots have a street');
    assert.ok(hood.lots.length > 550, `${hood.lots.length} lots`);
    assert.ok(hood.lots.filter(l => l.ring).length / hood.lots.length > 0.97, 'nearly every lot has its outline');
    for (const st of hood.streets) {
        assert.ok(st.lines.length && st.lines.every(line => line.length >= 2), `street ${st.name} has no line`);
        assert.ok(st.length > 10 && st.length < 3000, `street ${st.name}: ${st.length} m`);
    }
});

test('translations: French and English say the same things', () => {
    const fr = Object.keys(STRINGS.fr).sort(), en = Object.keys(STRINGS.en).sort();
    assert.deepEqual(fr.filter(k => !en.includes(k)), [], 'missing in English');
    assert.deepEqual(en.filter(k => !fr.includes(k)), [], 'missing in French');
    for (const k of fr) {
        const params = s => typeof s === 'string' ? (s.match(/\{\w+\}/g) || []).sort().join() : '';
        assert.equal(params(STRINGS.fr[k]), params(STRINGS.en[k]), `placeholders of "${k}"`);
    }
    // every data-t of the page has a string
    for (const [, k] of read('index.html').matchAll(/data-t(?:-[a-z]+)?="(\w+)"/g)) assert.ok(k in STRINGS.fr, `index.html: no string "${k}"`);
});

test('icons: every icon used is drawn', () => {
    const html = read('index.html');
    const defined = new Set([...html.matchAll(/<symbol id="i-([\w-]+)"/g)].map(m => m[1]));
    const js = read('js/app.js');
    const used = new Set([
        ...[...html.matchAll(/href="#i-([\w-]+)"/g)].map(m => m[1]),
        ...[...js.matchAll(/icon\('([\w-]+)'/g)].map(m => m[1]),
        ...[...js.matchAll(/'#i-([\w-]+)'/g)].map(m => m[1]),
        ...[...js.matchAll(/\[\s*'([\w-]+)',\s*t\(/g)].map(m => m[1]),
    ]);
    for (const k of ['shop', 'star', 'home-fill', 'child', 'heritage', 'leaf', 'tree', 'drop', 'google', 'apple', 'waze']) used.add(k);
    for (const k of used) assert.ok(defined.has(k), `icon #i-${k} is not in index.html`);
});

test('lot pages: own title and preview, exact names only', () => {
    const html = lotPage('75A');
    assert.ok(html.includes('<base href="../../">'));
    assert.match(html, /<title>Lot 75A · [^<]+ — Pamatai Hills<\/title>/);
    assert.ok(html.includes('<meta property="og:url" content="https://pamatai-hills.github.io/map/lot/75A/">'));
    assert.match(html, /<meta property="og:image" content="https:\/\/pamatai-hills\.github\.io\/map\/og\/(lot\/75A|default)\.jpg">/);
    assert.ok(html.includes('<link rel="canonical" href="https://pamatai-hills.github.io/map/lot/75A/">'));
    assert.equal(lotPage('75a'), null);
    assert.equal(lotPage('NOPE'), null);
    assert.ok(lotPage('IV-01'));
});

test('offline: the service worker keeps files that exist', () => {
    const sw = read('sw.js');
    const list = sw.match(/const SHELL_FILES = \[([\s\S]*?)\];/)[1];
    for (const [, f] of list.matchAll(/'([^']+)'/g)) {
        if (f === './') continue;
        assert.ok(fs.existsSync(path.join(ROOT, f)), `sw.js lists ${f}, which does not exist`);
    }
    assert.ok(sw.includes("const BUILD = 'dev';"), 'BUILD is set at deploy time');
    const manifest = JSON.parse(read('manifest.webmanifest'));
    for (const ic of manifest.icons) assert.ok(fs.existsSync(path.join(ROOT, ic.src)), ic.src);
    for (const f of ['og/default.jpg', 'icons/apple-touch-icon.png', 'icons/layer-plan.jpg', 'icons/layer-lots.jpg', 'icons/layer-satellite.jpg']) {
        assert.ok(fs.existsSync(path.join(ROOT, f)), f);
    }
});

test('privacy: nothing personal in the published files', () => {
    const files = ['index.html', 'js/app.js', 'data/pamatai-hills.json', 'README.md'].filter(f => fs.existsSync(path.join(ROOT, f)));
    for (const f of files) {
        const s = read(f);
        assert.ok(!/@gmail\.com|@hotmail|@yahoo/i.test(s), `${f}: an email address`);
        assert.ok(!/\b(?:\+689\s?)?(?:87|89|40)(?:[ .]?\d{2}){3}\b/.test(s), `${f}: a phone number`);
    }
});
