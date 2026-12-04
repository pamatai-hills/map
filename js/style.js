// Map style: a calm basemap drawn from OpenStreetMap vector tiles (OpenFreeMap), the official lot plan, Esri
// imagery, and the neighbourhood layers on top. One style holds the three map types; switching type, theme or
// 3D only changes layer visibility and paint (see diffStyle), never the sources, so nothing is downloaded twice.

import { DEM_URL } from './geo.js';

const abs = p => new URL(p, document.baseURI).href;
export const GLYPHS = abs('vendor/fonts/') + '{fontstack}/{range}.pbf';
const PLAN_TILES = abs('data/plan/tiles/') + '{z}/{x}/{y}.png';

const F_REG = ['Noto Sans Regular'];
const F_BOLD = ['Noto Sans Bold'];
const F_IT = ['Noto Sans Italic'];

export const ACCENT = '#0b7d74'; // lagoon
export const SELECT = '#e5484d'; // hibiscus

const THEMES = {
    light: {
        background: '#f4f2ed',
        wood: '#dbe8d1',
        grass: '#e4eedb',
        park: '#d6e8c8',
        residential: '#efebe4',
        water: '#a6d2e6',
        waterLine: '#8cc2db',
        sand: '#f1e8d3',
        building: '#e3ddd3',
        buildingLine: '#d3ccbf',
        building3d: '#ddd6cb',
        roadCasing: '#d6d0c5',
        road: '#ffffff',
        roadMajor: '#fff6dc',
        roadMajorCasing: '#e2cf9e',
        path: '#bfb6a6',
        text: '#4b5563',
        textStrong: '#1f2937',
        halo: 'rgba(255,255,255,0.92)',
        place: '#374151',
        lotLine: '#8d82c4',
        lotLineOpacity: 0.55,
        lotText: '#5b4f96',
        streetText: '#3f4652',
        placeDot: '#2f8f5b',
        hillShadow: '#4a5e4a',
        hillHighlight: '#ffffff',
        hillOpacity: 0.32,
        planBrightness: [0, 1],
        planOpacity: 1,
    },
    dark: {
        background: '#10151c',
        wood: '#132019',
        grass: '#142119',
        park: '#16271c',
        residential: '#141a22',
        water: '#0f2c3c',
        waterLine: '#16405a',
        sand: '#1d1c17',
        building: '#1e2630',
        buildingLine: '#28313d',
        building3d: '#2a3440',
        roadCasing: '#0a0e13',
        road: '#2b3440',
        roadMajor: '#3a3a30',
        roadMajorCasing: '#0a0e13',
        path: '#4a5565',
        text: '#a7b2c0',
        textStrong: '#e5e9f0',
        halo: 'rgba(16,21,28,0.92)',
        place: '#d0d7e1',
        lotLine: '#9a8ff0',
        lotLineOpacity: 0.5,
        lotText: '#c9c2ff',
        streetText: '#d5dbe4',
        placeDot: '#4fbf83',
        hillShadow: '#000000',
        hillHighlight: '#6b7a8c',
        hillOpacity: 0.45,
        planBrightness: [0.92, 0.06], // inverted: a dark plan
        planOpacity: 0.92,
    },
};

// On the photo: white lines and text with a dark halo, whatever the theme
const SAT = {
    lotLine: '#ffffff',
    lotLineOpacity: 0.62,
    lotText: '#ffffff',
    streetText: '#ffffff',
    halo: 'rgba(0,0,0,0.75)',
    text: '#ffffff',
    place: '#ffffff',
};

const zoomInterp = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
const zoomLinear = (...stops) => ['interpolate', ['linear'], ['zoom'], ...stops];
const vis = on => (on ? 'visible' : 'none');

/**
 * @param {{ base: 'plan'|'lots'|'satellite', dark: boolean, terrain: boolean, lotsHull: object|null }} o
 */
export function buildStyle(o) {
    const th = THEMES[o.dark ? 'dark' : 'light'];
    const sat = o.base === 'satellite';
    const plan = o.base === 'plan';
    const lotsView = o.base === 'lots';
    const c = sat ? { ...th, ...SAT } : th;
    const vector = !sat; // basemap drawn under the plan too (outside its frame)
    const insideHull = o.lotsHull ? ['within', o.lotsHull] : false;

    const roadWidth = (base) => ['interpolate', ['exponential', 2], ['zoom'], 12, base * 0.35, 15, base * 1.6, 16, base * 3.2, 20, base * 52];
    const minor = ['match', ['get', 'class'], ['minor', 'service', 'track', 'raceway'], true, false];
    const major = ['match', ['get', 'class'], ['primary', 'secondary', 'tertiary', 'trunk', 'motorway'], true, false];
    const pathF = ['match', ['get', 'class'], ['path', 'pedestrian'], true, false];

    const layers = [
        { id: 'background', type: 'background', paint: { 'background-color': th.background } },
        {
            id: 'landcover-wood', type: 'fill', source: 'omt', 'source-layer': 'landcover',
            filter: ['match', ['get', 'class'], ['wood', 'forest'], true, false],
            layout: { visibility: vis(vector) },
            paint: { 'fill-color': th.wood, 'fill-antialias': false },
        },
        {
            id: 'landcover-grass', type: 'fill', source: 'omt', 'source-layer': 'landcover',
            filter: ['match', ['get', 'class'], ['grass', 'farmland', 'scrub'], true, false],
            layout: { visibility: vis(vector) },
            paint: { 'fill-color': th.grass, 'fill-antialias': false },
        },
        {
            id: 'landcover-sand', type: 'fill', source: 'omt', 'source-layer': 'landcover',
            filter: ['==', ['get', 'class'], 'sand'],
            layout: { visibility: vis(vector) },
            paint: { 'fill-color': th.sand },
        },
        {
            id: 'landuse-residential', type: 'fill', source: 'omt', 'source-layer': 'landuse',
            filter: ['match', ['get', 'class'], ['residential', 'suburb', 'neighbourhood'], true, false],
            layout: { visibility: vis(vector) },
            paint: { 'fill-color': th.residential, 'fill-opacity': zoomLinear(10, 0.8, 16, 0.4) },
        },
        {
            id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park',
            layout: { visibility: vis(vector) },
            paint: { 'fill-color': th.park, 'fill-opacity': 0.8 },
        },
        {
            id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water',
            layout: { visibility: vis(vector) },
            paint: { 'fill-color': th.water },
        },
        {
            id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway',
            layout: { visibility: vis(vector), 'line-cap': 'round' },
            paint: { 'line-color': th.waterLine, 'line-width': zoomInterp(12, 0.5, 18, 3) },
        },
        {
            id: 'hillshade', type: 'hillshade', source: 'dem',
            layout: { visibility: vis(plan) },
            paint: {
                'hillshade-shadow-color': th.hillShadow,
                'hillshade-highlight-color': th.hillHighlight,
                'hillshade-accent-color': th.hillShadow,
                'hillshade-exaggeration': th.hillOpacity,
                'hillshade-illumination-direction': 315,
            },
        },
        {
            id: 'satellite', type: 'raster', source: 'satellite',
            layout: { visibility: vis(sat) },
            paint: { 'raster-fade-duration': 150, 'raster-saturation': o.dark ? -0.1 : 0.05, 'raster-brightness-max': o.dark ? 0.85 : 1 },
        },
        {
            id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14,
            layout: { visibility: vis(vector && !o.terrain) },
            paint: { 'fill-color': th.building, 'fill-outline-color': th.buildingLine, 'fill-opacity': zoomLinear(14, 0, 15, 1) },
        },
        // roads: casings, then fills
        {
            id: 'road-path', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 14,
            filter: pathF,
            layout: { visibility: vis(vector), 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': th.path, 'line-width': zoomInterp(14, 0.6, 20, 2.5), 'line-dasharray': [1.5, 1.5] },
        },
        {
            id: 'road-minor-casing', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12,
            filter: minor,
            layout: { visibility: vis(vector), 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': th.roadCasing, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 12, 0.6, 15, 2.6, 16, 4.6, 20, 58] },
        },
        {
            id: 'road-major-casing', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 9,
            filter: major,
            layout: { visibility: vis(vector), 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': th.roadMajorCasing, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 9, 0.8, 15, 4, 16, 6.5, 20, 84] },
        },
        {
            id: 'road-minor', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12,
            filter: minor,
            layout: { visibility: vis(vector), 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': th.road, 'line-width': roadWidth(1.15) },
        },
        {
            id: 'road-major', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 9,
            filter: major,
            layout: { visibility: vis(vector), 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': th.roadMajor, 'line-width': roadWidth(1.6) },
        },
        {
            id: 'building-3d', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 15,
            layout: { visibility: vis(vector && o.terrain && plan) },
            paint: {
                'fill-extrusion-color': th.building3d,
                'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5],
                'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
                'fill-extrusion-opacity': 0.85,
            },
        },
        {
            id: 'plan', type: 'raster', source: 'plan',
            layout: { visibility: vis(lotsView) },
            paint: {
                'raster-opacity': th.planOpacity,
                'raster-brightness-min': th.planBrightness[0],
                'raster-brightness-max': th.planBrightness[1],
                'raster-hue-rotate': o.dark ? 180 : 0,
                'raster-saturation': o.dark ? -0.35 : -0.1,
                'raster-fade-duration': 100,
                'raster-resampling': 'linear',
            },
        },

        // --- the neighbourhood
        {
            id: 'lot-fill', type: 'fill', source: 'lots',
            paint: {
                'fill-color': ['case',
                    ['boolean', ['feature-state', 'selected'], false], SELECT,
                    ['boolean', ['feature-state', 'home'], false], '#e0a100',
                    ['boolean', ['feature-state', 'street'], false], ACCENT,
                    ACCENT],
                'fill-opacity': ['case',
                    ['boolean', ['feature-state', 'selected'], false], sat ? 0.28 : 0.2,
                    ['boolean', ['feature-state', 'home'], false], 0.2,
                    ['boolean', ['feature-state', 'street'], false], 0.13,
                    ['boolean', ['feature-state', 'hover'], false], 0.1,
                    0],
            },
        },
        {
            id: 'lot-line', type: 'line', source: 'lots', minzoom: 14.5,
            layout: { visibility: vis(!lotsView), 'line-join': 'round' },
            paint: {
                'line-color': c.lotLine,
                'line-opacity': zoomLinear(14.5, 0, 15.5, c.lotLineOpacity),
                'line-width': zoomInterp(15, 0.5, 17, 1, 19, 1.8, 20, 2.4),
            },
        },
        {
            id: 'street-highlight', type: 'line', source: 'streets',
            filter: ['==', ['get', 'n'], ''],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': ACCENT, 'line-opacity': 0.55, 'line-width': zoomInterp(14, 4, 17, 9, 20, 26) },
        },
        {
            // invisible, wide: tapping a street selects it
            id: 'street-hit', type: 'line', source: 'streets', minzoom: 14,
            layout: { 'line-cap': 'round' },
            paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 18 },
        },
        {
            id: 'lot-selected-casing', type: 'line', source: 'lots',
            filter: ['==', ['id'], -1],
            layout: { 'line-join': 'round' },
            paint: { 'line-color': sat ? 'rgba(0,0,0,0.45)' : (o.dark ? '#10151c' : '#ffffff'), 'line-width': zoomInterp(14, 3, 18, 6, 20, 9) },
        },
        {
            id: 'lot-selected', type: 'line', source: 'lots',
            filter: ['==', ['id'], -1],
            layout: { 'line-join': 'round' },
            paint: { 'line-color': SELECT, 'line-width': zoomInterp(14, 1.6, 18, 3, 20, 4.5) },
        },
        {
            id: 'route-casing', type: 'line', source: 'route',
            filter: ['==', ['geometry-type'], 'LineString'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': o.dark ? '#062a27' : '#ffffff', 'line-width': zoomInterp(13, 5, 17, 10, 20, 18) },
        },
        {
            id: 'route', type: 'line', source: 'route',
            filter: ['==', ['geometry-type'], 'LineString'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': o.dark ? '#2dd4bf' : ACCENT, 'line-width': zoomInterp(13, 3, 17, 6, 20, 11) },
        },
        {
            // the start (a ring) and the destination (a dot) of the route
            id: 'route-ends', type: 'circle', source: 'route',
            filter: ['==', ['geometry-type'], 'Point'],
            paint: {
                'circle-radius': zoomInterp(13, 4, 17, 6.5, 20, 10),
                'circle-color': ['match', ['get', 'end'], 'from', o.dark ? '#0d1117' : '#ffffff', SELECT],
                'circle-stroke-color': ['match', ['get', 'end'], 'from', o.dark ? '#2dd4bf' : ACCENT, '#ffffff'],
                'circle-stroke-width': zoomInterp(13, 2, 17, 3, 20, 4),
            },
        },
        {
            id: 'me-accuracy', type: 'fill', source: 'me',
            paint: { 'fill-color': '#1a73e8', 'fill-opacity': 0.12 },
        },
        {
            id: 'me-accuracy-line', type: 'line', source: 'me',
            paint: { 'line-color': '#1a73e8', 'line-opacity': 0.35, 'line-width': 1 },
        },

        // --- labels
        {
            id: 'road-label', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 13,
            filter: insideHull ? ['all', ['has', 'name'], ['!', insideHull]] : ['has', 'name'],
            layout: {
                'symbol-placement': 'line',
                'text-field': ['get', 'name'],
                'text-font': F_REG,
                'text-size': zoomLinear(13, 10, 18, 13),
                'text-max-angle': 30,
                'symbol-spacing': 320,
            },
            paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.4 },
        },
        {
            id: 'street-label', type: 'symbol', source: 'streets', minzoom: 14.6,
            layout: {
                visibility: vis(!lotsView),
                'symbol-placement': 'line',
                'symbol-sort-key': ['get', 'rank'],
                'text-field': ['get', 'n'],
                'text-font': F_BOLD,
                'text-size': zoomLinear(14.6, 9.5, 17, 12, 19, 14.5),
                'text-letter-spacing': 0.02,
                'text-max-angle': 35,
                'symbol-spacing': 260,
                'text-padding': 4,
            },
            paint: {
                'text-color': c.streetText,
                'text-halo-color': c.halo,
                'text-halo-width': 1.6,
                'text-opacity': zoomLinear(14.6, 0, 15, 1),
            },
        },
        {
            id: 'lot-label', type: 'symbol', source: 'lot-labels', minzoom: 15.6,
            layout: {
                visibility: vis(o.lotNumbers !== false),
                'text-field': ['get', 'n'],
                'text-font': F_BOLD,
                'text-size': zoomInterp(15.6, 8.5, 17, 11, 18, 13, 19, 16, 20, 19),
                'text-padding': 1,
                'text-allow-overlap': false,
            },
            paint: {
                'text-color': ['case', ['boolean', ['feature-state', 'selected'], false], SELECT, c.lotText],
                'text-halo-color': c.halo,
                'text-halo-width': 1.3,
                // the selected lot's number is on its pin
                'text-opacity': ['interpolate', ['linear'], ['zoom'], 15.6, 0, 16, ['case', ['boolean', ['feature-state', 'selected'], false], 0, 1]],
            },
        },
        {
            id: 'place-dot', type: 'circle', source: 'places', minzoom: 14,
            paint: {
                'circle-color': ['match', ['get', 'k'], 'shop', '#d9480f', 'childcare', '#c2255c', 'heritage', '#8d5524', 'water', '#1c7ed6', th.placeDot],
                'circle-radius': zoomLinear(14, 3, 18, 6),
                'circle-stroke-color': sat ? '#000' : '#fff',
                'circle-stroke-width': 1.5,
            },
        },
        {
            id: 'place-label', type: 'symbol', source: 'places', minzoom: 15,
            layout: {
                'text-field': ['get', 'n'],
                'text-font': F_IT,
                'text-size': zoomLinear(15, 10, 18, 13),
                'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
                'text-radial-offset': 0.8,
                'text-max-width': 8,
                'text-optional': true,
            },
            paint: { 'text-color': sat ? '#fff' : (o.dark ? '#9fe0b8' : '#2b6b45'), 'text-halo-color': c.halo, 'text-halo-width': 1.4 },
        },
        {
            id: 'place-name', type: 'symbol', source: 'omt', 'source-layer': 'place', maxzoom: 15.5,
            filter: ['match', ['get', 'class'], ['town', 'village', 'suburb', 'quarter', 'neighbourhood', 'city'], true, false],
            layout: {
                'text-field': ['coalesce', ['get', 'name:fr'], ['get', 'name']],
                'text-font': F_BOLD,
                'text-size': ['match', ['get', 'class'], ['city', 'town'], 15, ['village', 'suburb'], 13, 11.5],
                'text-transform': 'uppercase',
                'text-letter-spacing': 0.08,
                'text-max-width': 8,
            },
            paint: { 'text-color': c.place, 'text-halo-color': c.halo, 'text-halo-width': 1.6, 'text-opacity': zoomLinear(14.8, 1, 15.5, 0) },
        },
    ];

    const empty = { type: 'FeatureCollection', features: [] };
    return {
        version: 8,
        name: 'Pamatai Hills',
        glyphs: GLYPHS,
        sources: {
            omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' },
            plan: { type: 'raster', tiles: [PLAN_TILES], tileSize: 256, minzoom: 14, maxzoom: 19, bounds: o.planBounds, attribution: 'Plan du lotissement Pamatai Hills' },
            satellite: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 19, attribution: 'Imagery © <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics' },
            dem: { type: 'raster-dem', tiles: [DEM_URL], tileSize: 256, maxzoom: 14, encoding: 'terrarium', attribution: 'Terrain © Mapzen' },
            dem3d: { type: 'raster-dem', tiles: [DEM_URL], tileSize: 256, maxzoom: 14, encoding: 'terrarium' },
            lots: { type: 'geojson', data: o.data?.lots || empty },
            'lot-labels': { type: 'geojson', data: o.data?.labels || empty },
            streets: { type: 'geojson', data: o.data?.streets || empty },
            places: { type: 'geojson', data: o.data?.places || empty },
            route: { type: 'geojson', data: empty },
            me: { type: 'geojson', data: empty },
        },
        layers,
        sky: o.terrain ? {
            'sky-color': o.dark ? '#0b1220' : '#bfe3f5',
            'horizon-color': o.dark ? '#1b2533' : '#e8f4f8',
            'fog-color': o.dark ? '#10151c' : '#f4f2ed',
            'sky-horizon-blend': 0.6,
            'horizon-fog-blend': 0.6,
            'fog-ground-blend': 0.35,
            'atmosphere-blend': 0,
        } : undefined,
    };
}

// Applies the layer visibility and paint of a new build of the style to the running map
export function diffStyle(map, next) {
    for (const layer of next.layers) {
        if (!map.getLayer(layer.id)) continue;
        for (const [k, v] of Object.entries(layer.paint || {})) {
            if (JSON.stringify(map.getPaintProperty(layer.id, k)) !== JSON.stringify(v)) map.setPaintProperty(layer.id, k, v);
        }
        for (const [k, v] of Object.entries(layer.layout || {})) {
            if (JSON.stringify(map.getLayoutProperty(layer.id, k)) !== JSON.stringify(v)) map.setLayoutProperty(layer.id, k, v);
        }
    }
    if (typeof map.setSky === 'function') map.setSky(next.sky || {});
}

// Convex hull (lots area, a little wider): OpenStreetMap's few street names inside it give way to the plan's
export function lotsHull(lots) {
    const pts = [];
    for (const l of lots) for (const p of (l.ring || [l.label])) pts.push(p);
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of pts) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
        lower.push(p);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
        const p = pts[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
        upper.push(p);
    }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
    // grow by ~25 m from the centroid
    const cx = hull.reduce((s, p) => s + p[0], 0) / hull.length;
    const cy = hull.reduce((s, p) => s + p[1], 0) / hull.length;
    const ring = hull.map(([x, y]) => {
        const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1;
        return [x + dx / d * 0.00025, y + dy / d * 0.00025];
    });
    ring.push(ring[0]);
    return { type: 'Polygon', coordinates: [ring] };
}
