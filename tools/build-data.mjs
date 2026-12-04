#!/usr/bin/env node
// Builds data/pamatai-hills.json (what the map loads) and data/pamatai-hills-lots.geojson (open data download)
// from the lot plan (tools/lots-map/*: lots index + plan SVG) and the OpenStreetMap street network.
//
//   node tools/build-data.mjs            uses tools/cache/osm-streets.json when present
//   node tools/build-data.mjs --refresh  downloads the streets from OpenStreetMap (Overpass) again
//
// Street names: the plan names its streets ("Voie A", "Impasse B-4"...), OpenStreetMap has the streets but
// (nearly) no names here. Each plan street label is matched to the OSM street piece it lies along (close and
// parallel), names then spread to the pieces that continue the same street straight on, and each lot gets the
// named street its gate side (lots index "a") faces.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOTS_INDEX = path.join(ROOT, 'tools/lots-map/pamatai-hills-lots.json');
const PLAN_SVG = path.join(ROOT, 'tools/lots-map/pamatai-hills-plan.svg');
const OSM_CACHE = path.join(ROOT, 'tools/cache/osm-streets.json');
const OUT_APP = path.join(ROOT, 'data/pamatai-hills.json');
const OUT_GEOJSON = path.join(ROOT, 'data/pamatai-hills-lots.geojson');

// Both plan SVGs share these bounds (printed by tools/lots-map/lots_map.py build); SVG units are Web Mercator dm
const PLAN_BOUNDS = [[-17.581530335, -149.583418693], [-17.563743003, -149.566942692]];
const R = 6378137;
const merc = ([lng, lat]) => [R * lng * Math.PI / 180, R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
const unmerc = ([x, y]) => [x / R * 180 / Math.PI, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI];
const [X0] = merc([PLAN_BOUNDS[0][1], PLAN_BOUNDS[0][0]]);
const [, Y1] = merc([PLAN_BOUNDS[1][1], PLAN_BOUNDS[1][0]]);
const svgToMerc = (x, y) => [X0 + x / 10, Y1 - y / 10];
// Web Mercator metres are stretched by 1/cos(lat) here (~1.048): true metres = mercator metres * K
const K = Math.cos(-17.5727 * Math.PI / 180);

const LABEL_MATCH_M = 40 / K; // a street label lies on its street, within this distance (mercator m)
const LABEL_ANGLE_DEG = 35; // ... and runs along it
const CONTINUE_ANGLE_DEG = 40; // a street goes on straight through a junction within this turn
const LOT_STREET_M = 30 / K; // a lot's gate is at most this far from its street centreline
const SIDE_STREET_M = 7 / K; // other streets along the lot (corner lots): lot edge this close to the centreline...
const SIDE_MIN_LENGTH_M = 8; // ... over at least this length (metres, 1 m samples)
const VEHICLE_HIGHWAYS = new Set(['residential', 'living_street', 'unclassified', 'service', 'tertiary', 'secondary', 'primary', 'track', 'road']);

const round6 = v => Math.round(v * 1e6) / 1e6;

// --------------------------------------------------------------------------------------------------
// Plan labels: streets and places
// --------------------------------------------------------------------------------------------------

function planTexts() {
    const svg = fs.readFileSync(PLAN_SVG, 'utf8');
    const re = /<text([^>]*)transform="translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)"[^>]*>([^<]*)<\/text>/g;
    const out = [];
    for (let m; (m = re.exec(svg));) {
        const text = m[5].replace(/&amp;/g, '&').replace(/&#039;|&apos;/g, "'").trim();
        if (!text) continue;
        const [x, y] = svgToMerc(+m[2], +m[3]);
        // SVG rotation is clockwise with y down: direction in mercator (y up)
        const a = +m[4] * Math.PI / 180;
        out.push({ text, x, y, dir: [Math.cos(a), -Math.sin(a)], italic: /class="i"/.test(m[1]) });
    }
    return out;
}

function streetName(text) {
    let t = text.replace(/\s+/g, ' ').replace(/\(.*$/, '').trim();
    let m;
    if ((m = t.match(/^voie (des coteaux)$/i))) return 'Voie des Coteaux';
    // lower-case "voie 1" ... "voie 7" on the plan are narrow private strips between lots, not streets
    if ((m = t.match(/^voie ([A-H])$/i))) return `Voie ${m[1].toUpperCase()}`;
    if ((m = t.match(/^(?:impasse|imp\.?) ([A-Z0-9][-A-Z0-9.]*)$/i))) return `Impasse ${m[1].toUpperCase()}`;
    if ((m = t.match(/^bretelle ([A-Z0-9][-A-Z0-9.]*)$/i))) return `Bretelle ${m[1].toUpperCase()}`;
    return null;
}

// Places worth finding on the map (plan names; several labels of one place are merged)
const PLACE_KINDS = [
    { re: /^superette$/i, name: 'Superette', kind: 'shop' },
    { re: /^garderie$/i, name: 'Garderie', kind: 'childcare' },
    { re: /^site arch[ée]ologique$/i, name: 'Site archéologique', kind: 'heritage' },
    { re: /^r[ée]serve naturelle$/i, name: 'Réserve naturelle', kind: 'nature' },
    { re: /^espace vert$/i, name: 'Espace vert', kind: 'park' },
    { re: /^r[ée]servoir (R\d)$/i, name: m => `Réservoir ${m[1]}`, kind: 'water' },
];

function planPlaces(texts) {
    const places = [];
    const add = (name, kind, x, y) => {
        // "Espace" + "vert" on two lines, or the same name twice close by: one place
        const near = places.find(p => p.name === name && Math.hypot(p.x - x, p.y - y) < 60);
        if (!near) places.push({ name, kind, x, y });
    };
    texts.forEach((t, i) => {
        for (const k of PLACE_KINDS) {
            const m = t.text.match(k.re);
            if (m) add(typeof k.name === 'function' ? k.name(m) : k.name, k.kind, t.x, t.y);
        }
        // "Espace" then "vert" on the next line
        if (/^espace$/i.test(t.text) && texts[i + 1] && /^vert$/i.test(texts[i + 1].text)) {
            add('Espace vert', 'park', (t.x + texts[i + 1].x) / 2, (t.y + texts[i + 1].y) / 2);
        }
    });
    return places;
}

// --------------------------------------------------------------------------------------------------
// OpenStreetMap streets
// --------------------------------------------------------------------------------------------------

async function osmStreets(refresh) {
    if (!refresh && fs.existsSync(OSM_CACHE)) return JSON.parse(fs.readFileSync(OSM_CACHE, 'utf8'));
    const [[s, w], [n, e]] = PLAN_BOUNDS;
    const pad = 0.002;
    const query = `[out:json][timeout:60];way["highway"](${s - pad},${w - pad},${n + pad},${e + pad});out body geom;`;
    const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'pamatai-hills-map-build' },
        body: 'data=' + encodeURIComponent(query),
    });
    if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
    const json = await res.json();
    const ways = json.elements.filter(e => e.type === 'way').map(e => ({
        id: e.id,
        highway: e.tags.highway,
        name: e.tags.name || null,
        nodes: e.nodes,
        coords: e.geometry.map(g => [round6(g.lon), round6(g.lat)]),
    }));
    const data = { source: 'OpenStreetMap contributors, ODbL', fetched: new Date().toISOString().slice(0, 10), ways };
    fs.mkdirSync(path.dirname(OSM_CACHE), { recursive: true });
    fs.writeFileSync(OSM_CACHE, JSON.stringify(data));
    return data;
}

// Street pieces between junctions
function streetEdges(ways) {
    const use = new Map();
    ways.forEach(w => w.nodes.forEach((id, i) => {
        const ends = i === 0 || i === w.nodes.length - 1;
        use.set(id, (use.get(id) || 0) + (ends ? 1 : 2));
    }));
    const edges = [];
    for (const w of ways) {
        let start = 0;
        for (let i = 1; i < w.nodes.length; i++) {
            if (i === w.nodes.length - 1 || use.get(w.nodes[i]) > 2) {
                const coords = w.coords.slice(start, i + 1);
                edges.push({
                    id: edges.length, way: w.id, highway: w.highway, osmName: w.name,
                    a: w.nodes[start], b: w.nodes[i], coords, xy: coords.map(merc), votes: new Map(), name: null,
                });
                start = i;
            }
        }
    }
    return edges;
}

function nearestOnLine(p, xy) {
    let best = { d: Infinity, dir: [1, 0], t: 0 };
    let along = 0;
    for (let i = 1; i < xy.length; i++) {
        const [ax, ay] = xy[i - 1];
        const [bx, by] = xy[i];
        const dx = bx - ax, dy = by - ay;
        const len = Math.hypot(dx, dy) || 1e-9;
        const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (len * len)));
        const d = Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy));
        if (d < best.d) best = { d, dir: [dx / len, dy / len], at: along + t * len };
        along += len;
    }
    return best;
}

const axisAngle = (u, v) => Math.acos(Math.min(1, Math.abs(u[0] * v[0] + u[1] * v[1]))) * 180 / Math.PI;

function nameEdges(edges, labels) {
    // 1. Each label votes for the street piece it lies along
    for (const l of labels) {
        let best = null;
        for (const e of edges) {
            if (!VEHICLE_HIGHWAYS.has(e.highway)) continue;
            const n = nearestOnLine([l.x, l.y], e.xy);
            if (n.d > LABEL_MATCH_M || axisAngle(n.dir, l.dir) > LABEL_ANGLE_DEG) continue;
            const score = n.d + axisAngle(n.dir, l.dir) * 0.3;
            if (!best || score < best.score) best = { e, score };
        }
        if (best) best.e.votes.set(l.name, (best.e.votes.get(l.name) || 0) + 1);
        l.matched = Boolean(best);
    }
    for (const e of edges) {
        if (e.votes.size) e.name = [...e.votes].sort((a, b) => b[1] - a[1])[0][0];
        e.seed = Boolean(e.name);
    }
    // 2. Names go on along the street: through each junction, to the piece that continues it most straight
    const byNode = new Map();
    edges.forEach(e => [e.a, e.b].forEach(n => (byNode.get(n) || byNode.set(n, []).get(n)).push(e)));
    const endDir = (e, node) => {
        // direction leaving the junction along e
        const xy = e.a === node ? e.xy : [...e.xy].reverse();
        const [ax, ay] = xy[0];
        const k = Math.min(xy.length - 1, 3);
        const [bx, by] = xy[k];
        const len = Math.hypot(bx - ax, by - ay) || 1;
        return [(bx - ax) / len, (by - ay) / len];
    };
    for (let changed = true, pass = 0; changed && pass < 50; pass++) {
        changed = false;
        for (const e of edges) {
            if (!e.name) continue;
            for (const node of [e.a, e.b]) {
                const others = (byNode.get(node) || []).filter(o => o !== e && VEHICLE_HIGHWAYS.has(o.highway));
                if (!others.length) continue;
                const inDir = endDir(e, node).map(v => -v); // arriving direction
                let best = null;
                for (const o of others) {
                    const out = endDir(o, node);
                    const turn = Math.acos(Math.max(-1, Math.min(1, inDir[0] * out[0] + inDir[1] * out[1]))) * 180 / Math.PI;
                    if (!best || turn < best.turn) best = { o, turn };
                }
                if (best && best.turn <= CONTINUE_ANGLE_DEG && !best.o.name && best.o.inside) {
                    // the straightest way on from the other side must be e itself, else it is another street's
                    best.o.name = e.name;
                    best.o.spread = true;
                    changed = true;
                }
            }
        }
    }
    return edges;
}

// --------------------------------------------------------------------------------------------------
// Lots
// --------------------------------------------------------------------------------------------------

function lotsFromIndex() {
    const index = JSON.parse(fs.readFileSync(LOTS_INDEX, 'utf8'));
    return Object.entries(index).map(([name, e]) => {
        const c = [e.c[1], e.c[0]];
        const [cx, cy] = merc(c);
        const ring = [];
        for (let i = 0; e.p && i < e.p.length; i += 2) ring.push([cx + e.p[i] / 10, cy + e.p[i + 1] / 10]);
        return { name, c, a: e.a ? [e.a[1], e.a[0]] : null, several: Boolean(e.m), ringXY: ring };
    });
}

function pointInRing([x, y], ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

// The lots' area: their convex hull, grown by `margin` (mercator m); street names stay within it
function lotsArea(lots, margin) {
    const pts = lots.flatMap(l => (l.ringXY.length ? l.ringXY : [merc(l.c)])).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = list => {
        const h = [];
        for (const p of list) {
            while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
            h.push(p);
        }
        return h.slice(0, -1);
    };
    const hull = [...half(pts), ...half([...pts].reverse())];
    const cx = hull.reduce((s, p) => s + p[0], 0) / hull.length;
    const cy = hull.reduce((s, p) => s + p[1], 0) / hull.length;
    return hull.map(([x, y]) => {
        const d = Math.hypot(x - cx, y - cy) || 1;
        return [x + (x - cx) / d * margin, y + (y - cy) / d * margin];
    });
}

// Points every `step` (mercator m) along a closed ring
function ringSamples(ring, step) {
    const out = [];
    for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i];
        const [bx, by] = ring[(i + 1) % ring.length];
        const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
        for (let k = 0; k < n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]);
    }
    return out;
}

function assignStreets(lots, edges) {
    const named = edges.filter(e => e.name);
    for (const lot of lots) {
        const gate = merc(lot.a || lot.c);
        let best = null;
        for (const e of named) {
            const n = nearestOnLine(gate, e.xy);
            if (!best || n.d < best.d) best = { d: n.d, name: e.name };
        }
        lot.streets = [];
        if (best && best.d <= LOT_STREET_M) lot.streets.push(best.name);
        if (lot.ringXY.length && lot.streets.length) {
            // corner lots: other named streets running along the lot (not just touching a corner)
            const samples = ringSamples(lot.ringXY, 1 / K);
            const along = new Map();
            for (const e of named) {
                if (lot.streets.includes(e.name)) continue;
                const n = samples.filter(p => nearestOnLine(p, e.xy).d <= SIDE_STREET_M).length;
                if (n) along.set(e.name, (along.get(e.name) || 0) + n);
            }
            lot.streets.push(...[...along].filter(s => s[1] * 1 >= SIDE_MIN_LENGTH_M).sort((a, b) => b[1] - a[1]).map(s => s[0]));
        }
    }
}

// Lot names sort like the plan: 1, 2, 10, 75A, 75B, 176-1, IV-01
const lotSortKey = s => s.match(/\d+|\D+/g).map(p => (/^\d/.test(p) ? p.padStart(5, '0') : p)).join('');

// --------------------------------------------------------------------------------------------------

async function main() {
    const refresh = process.argv.includes('--refresh');
    const texts = planTexts();
    const labels = texts.map(t => ({ ...t, name: streetName(t.text) })).filter(t => t.name);
    const places = planPlaces(texts);
    const osm = await osmStreets(refresh);
    const lots = lotsFromIndex();
    const area = lotsArea(lots, 40 / K);
    const edges = streetEdges(osm.ways);
    for (const e of edges) {
        const ins = e.xy.map(p => pointInRing(p, area));
        e.inside = ins.some(Boolean);
        // the named street stops at the lots' area: trim the line's outer ends (one point beyond is kept)
        let a = ins.indexOf(true), b = ins.lastIndexOf(true);
        if (a >= 0) {
            a = Math.max(0, a - 1);
            b = Math.min(ins.length - 1, b + 1);
            e.xy = e.xy.slice(a, b + 1);
            e.coords = e.coords.slice(a, b + 1);
        }
    }
    nameEdges(edges, labels);
    assignStreets(lots, edges);
    lots.sort((a, b) => lotSortKey(a.name).localeCompare(lotSortKey(b.name)));

    // Streets: named pieces merged per name (MultiLineString), for the street labels and the street search
    const streets = new Map();
    for (const e of edges) {
        if (!e.name) continue;
        if (!streets.has(e.name)) streets.set(e.name, []);
        streets.get(e.name).push(e.coords);
    }
    const streetList = [...streets].map(([name, lines]) => ({
        name,
        lines,
        lots: lots.filter(l => l.streets[0] === name).map(l => l.name),
    })).sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));

    const app = {
        v: 1,
        generated: new Date().toISOString().slice(0, 10),
        sources: {
            plan: 'Plan du lotissement Pamatai Hills (VRD, 2026-09-02)',
            streets: `© OpenStreetMap contributors, ODbL (${osm.fetched})`,
        },
        bounds: [[PLAN_BOUNDS[0][1], PLAN_BOUNDS[0][0]], [PLAN_BOUNDS[1][1], PLAN_BOUNDS[1][0]]],
        lots: lots.map(l => {
            const o = { n: l.name, c: l.c.map(round6) };
            if (l.a) o.a = l.a.map(round6);
            if (l.streets.length) o.s = l.streets;
            if (l.ringXY.length) o.p = l.ringXY.map(p => unmerc(p).map(round6));
            return o;
        }),
        streets: streetList.map(s => ({ n: s.name, l: s.lines })),
        places: places.map(p => ({ n: p.name, k: p.kind, c: unmerc([p.x, p.y]).map(round6) })),
    };
    fs.mkdirSync(path.dirname(OUT_APP), { recursive: true });
    fs.writeFileSync(OUT_APP, JSON.stringify(app));

    const geojson = {
        type: 'FeatureCollection',
        name: 'pamatai-hills-lots',
        features: lots.map(l => ({
            type: 'Feature',
            properties: {
                lot: l.name,
                street: l.streets[0] || null,
                other_streets: l.streets.slice(1),
                label_lat: round6(l.c[1]), label_lng: round6(l.c[0]),
                gate_lat: l.a ? round6(l.a[1]) : null, gate_lng: l.a ? round6(l.a[0]) : null,
            },
            geometry: l.ringXY.length
                ? { type: 'Polygon', coordinates: [[...l.ringXY, l.ringXY[0]].map(p => unmerc(p).map(round6))] }
                : { type: 'Point', coordinates: l.c.map(round6) },
        })),
    };
    fs.writeFileSync(OUT_GEOJSON, JSON.stringify(geojson));

    // Report
    const unmatched = labels.filter(l => !l.matched).map(l => l.name);
    const noStreet = lots.filter(l => !l.streets.length).map(l => l.name);
    console.log(`${lots.length} lots, ${lots.filter(l => l.ringXY.length).length} outlines, ${places.length} places`);
    console.log(`${labels.length} street labels, ${new Set(labels.map(l => l.name)).size} names, unmatched: ${unmatched.join(', ') || '-'}`);
    console.log(`${edges.length} street pieces, named ${edges.filter(e => e.seed).length} from labels + ${edges.filter(e => e.spread).length} spread`);
    console.log(`streets: ${streetList.map(s => `${s.name} (${s.lots.length})`).join(', ')}`);
    console.log(`lots without a street (${noStreet.length}): ${noStreet.join(' ')}`);
    console.log(`${path.relative(ROOT, OUT_APP)}: ${(fs.statSync(OUT_APP).size / 1024).toFixed(0)} KB, ${path.relative(ROOT, OUT_GEOJSON)}: ${(fs.statSync(OUT_GEOJSON).size / 1024).toFixed(0)} KB`);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
