// Lots, streets and places of the neighbourhood (data/pamatai-hills.json, built by tools/build-data.mjs),
// the map sources made from them, and search.

import { lineLength } from './geo.js';

export const DATA_URL = 'data/pamatai-hills.json';

/**
 * Key used to match a typed lot number against the plan: only numbers and letters count
 * ("Lot n° 75-b", "75 B" and "75b" all give "75B"), but two numbers stay separated so that
 * sub-lot 15-1 never matches lot 151; leading zeros do not count (IV-01 = iv 1).
 */
export function lotKey(value) {
    const tokens = String(value || '')
        .toUpperCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/\bLOTS?\b|^LOTS?(?=\d)/g, ' ')
        .replace(/N[O°º]\.?\s*(?=\d)/g, ' ')
        .match(/\d+|[A-Z]+/g) || [];
    return tokens.map((token, i) => {
        if (!/^\d/.test(token)) return token;
        const separator = i > 0 && /^\d/.test(tokens[i - 1]) ? '-' : '';
        return separator + String(parseInt(token, 10));
    }).join('');
}

// Lowercase, no accents, words split on anything that is not a letter or a digit
const fold = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[ʻ'’]/g, '');
const words = s => fold(s).split(/[^a-z0-9]+/).filter(Boolean);

const PLACE_ALIASES = {
    shop: ['magasin', 'epicerie', 'commerce', 'shop', 'store', 'superette', 'supermarche'],
    childcare: ['creche', 'garderie', 'ecole', 'childcare', 'nursery', 'daycare'],
    heritage: ['marae', 'patrimoine', 'heritage', 'archeologie', 'archaeological'],
    nature: ['nature', 'foret', 'forest', 'reserve', 'randonnee', 'hike'],
    park: ['parc', 'park', 'jardin', 'garden', 'espace', 'vert', 'green'],
    water: ['eau', 'water', 'tank', 'reservoir'],
};

export const lotSlug = name => name.toUpperCase();

export class Neighbourhood {
    constructor(raw) {
        this.raw = raw;
        this.lots = raw.lots.map((l, i) => ({
            id: i,
            name: lotSlug(l.n),
            key: lotKey(l.n),
            label: l.c,
            gate: l.a || l.c,
            hasGate: Boolean(l.a),
            streets: l.s || [],
            ring: l.p || null,
        }));
        this.byKey = new Map(this.lots.map(l => [l.key, l]));
        this.streets = raw.streets.map((s, i) => {
            const lines = s.l;
            const lots = this.lots.filter(l => l.streets[0] === s.n);
            return {
                id: i,
                name: s.n,
                lines,
                length: lines.reduce((sum, line) => sum + lineLength(line), 0),
                lots,
                tokens: this.nameTokens(s.n),
            };
        });
        this.streetByName = new Map(this.streets.map(s => [fold(s.name), s]));
        this.places = raw.places.map((p, i) => ({
            id: i,
            name: p.n,
            kind: p.k,
            at: p.c,
            tokens: [...this.nameTokens(p.n), ...(PLACE_ALIASES[p.k] || [])],
        }));
        this.bounds = raw.bounds;
    }

    // "Impasse B-4" -> impasse, b, 4, b4 (so "b4" and "b 4" both find it)
    nameTokens(name) {
        const w = words(name);
        const joined = w.slice(1).join('');
        return joined && w.length > 2 ? [...w, joined] : w;
    }

    lot(nameOrKey) {
        return this.byKey.get(lotKey(nameOrKey)) || null;
    }

    street(name) {
        return this.streetByName.get(fold(name)) || null;
    }

    // Exact lot first; then the lettered / sub-lots of a bare number ("75" -> 75A, 75B); then longer numbers
    searchLots(q, limit = 8) {
        const k = lotKey(q);
        if (!k || (!/\d/.test(k) && k !== 'IV')) return [];
        const scored = [];
        for (const lot of this.lots) {
            let score = null;
            if (lot.key === k) score = 0;
            else if (/^\d+$/.test(k) && lot.key.startsWith(k) && /^[-A-Z]/.test(lot.key.slice(k.length))) score = 1;
            else if (/^[A-Z]*\d*$/.test(k) && lot.key.startsWith(k)) score = 2 + lot.key.length - k.length;
            if (score !== null) scored.push([score, lot]);
        }
        return scored.sort((a, b) => a[0] - b[0] || a[1].id - b[1].id).slice(0, limit).map(s => s[1]);
    }

    searchByWords(items, q, limit) {
        const qw = words(q);
        if (!qw.length) return [];
        const out = [];
        for (const it of items) {
            if (qw.every(w => it.tokens.some(t => t.startsWith(w)))) {
                const exact = qw.join(' ') === words(it.name).join(' ');
                out.push([exact ? 0 : 1, it]);
            }
        }
        return out.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name, 'fr', { numeric: true })).slice(0, limit).map(s => s[1]);
    }

    search(q) {
        const lots = this.searchLots(q);
        const streets = this.searchByWords(this.streets, q, 6);
        // places with the same name ("Espace vert") appear once in the results, the nearest to the centre
        const seen = new Set();
        const places = this.searchByWords(this.places, q, 12).filter(p => !seen.has(p.name) && seen.add(p.name)).slice(0, 4);
        return { lots, streets, places };
    }

    // ------------------------------------------------------------------ map sources

    lotsGeoJSON() {
        return {
            type: 'FeatureCollection',
            features: this.lots.filter(l => l.ring).map(l => ({
                type: 'Feature',
                id: l.id,
                properties: { n: l.name },
                geometry: { type: 'Polygon', coordinates: [[...l.ring, l.ring[0]]] },
            })),
        };
    }

    lotLabelsGeoJSON() {
        return {
            type: 'FeatureCollection',
            features: this.lots.map(l => ({
                type: 'Feature',
                id: l.id,
                properties: { n: l.name },
                geometry: { type: 'Point', coordinates: l.label },
            })),
        };
    }

    streetsGeoJSON() {
        return {
            type: 'FeatureCollection',
            features: this.streets.map(s => ({
                type: 'Feature',
                id: s.id,
                properties: { n: s.name, rank: s.name.startsWith('Voie') ? 0 : s.name.startsWith('Bretelle') ? 1 : 2 },
                geometry: { type: 'MultiLineString', coordinates: s.lines },
            })),
        };
    }

    placesGeoJSON() {
        return {
            type: 'FeatureCollection',
            features: this.places.map(p => ({
                type: 'Feature',
                id: p.id,
                properties: { n: p.name, k: p.kind },
                geometry: { type: 'Point', coordinates: p.at },
            })),
        };
    }
}

export async function loadNeighbourhood() {
    const res = await fetch(DATA_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Neighbourhood(await res.json());
}
