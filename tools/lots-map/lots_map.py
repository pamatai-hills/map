#!/usr/bin/env python3
"""Pamatai Hills lot plan: Civil 3D PDF -> calibrated, north-up SVGs, then the plan's map tiles.

  python lots_map.py build      # PDF + calibration.json -> tools/lots-map/*.svg, *.json
  python lots_map.py tiles      # plan SVG -> data/plan/tiles/{z}/{x}/{y}.png (needs Node + Playwright)
  python lots_map.py calibrate  # fit calibration.json against OpenStreetMap roads (needs network)

The calibration is a similarity transform from PDF user space (points, y up, unrotated page) to
Web Mercator (EPSG:3857) metres:  X = a*x - b*y + tx,  Y = b*x + a*y + ty.
Both SVGs use a viewBox linear in Web Mercator (1 unit = 1 dm) over LOTS_PLAN_BOUNDS (printed by `build`).
The PDF itself is not in the repository: put it in tools/lots-map/source/ (ignored by git) or pass --pdf.
Then `node tools/build-data.mjs` makes data/pamatai-hills.json from pamatai-hills-lots.json.
"""
import argparse
import collections
import json
import math
import os
import re
import sys
import urllib.request

import pypdf

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
DEFAULT_PDF = os.path.join(HERE, 'source', '001-VRD-00-T1-T2-Dechets-verts_2026-09-02.pdf')
DEFAULT_CAL = os.path.join(HERE, 'calibration.json')
PLAN_SVG = os.path.join(HERE, 'pamatai-hills-plan.svg')
LOTS_SVG = os.path.join(HERE, 'pamatai-hills-lots.svg')
LOTS_JSON = os.path.join(HERE, 'pamatai-hills-lots.json')
TILES_DIR = os.path.join(ROOT, 'data', 'plan', 'tiles')

R = 6378137.0
U = 10  # SVG units per Web Mercator metre
FRAME = [(14.28, 14.28), (827.4, 14.28), (827.4, 1176.12), (14.28, 1176.12)]  # PDF drawing clip (pt)

# CAD layers (PDF optional content groups), named after the part after '|'
DROP_LAYERS = {'VRD_Cartouche', '0', 'VRD_Cheminement camions'}  # title block, legend, frame, collection points
ZONE_LAYER = 'aaa'  # green-waste zones: fills kept, thick black dashed limits dropped
TICK_LAYERS = {'VRD_T2-Rec-Poils talus', 'VRD_T1-Rec-GUNITAGE', 'VRD_T3-Terr-Poils de talus', 'VRD_T4-Terr-Poils talus'}
MIXED_TICK_LAYERS = {'VRD_T1-Rec-Terrassements': 3.0}  # slope ticks shorter than N metres mixed with edge lines
GLYPH_LAYERS = {'VRD_Texte', 'VRD_T2-Rec-Poste transfo'}  # text drawn as filled outlines -> real <text>
LOT_LINE_LAYERS = {'VRD_T1-CAD-Limite', 'VRD_T2-Rec-Parcellaire', 'VRD_T3-Parcelaire Limite', 'VRD_T4-Parcellaire',
                   'VRD_T5-Parcellaire'}
LOT_TEXT_LAYERS = {'VRD_T1-Proj-N°parcelle et voie', 'VRD_T2-Rec-Numéro de lot', 'VRD_T3-Parcellaire N°lots',
                   'VRD_T4-Numéro de lot'}
LOT_LABEL_RE = re.compile(r'^(Lot\s+\S+|IV-\d+|\d{1,3}-\d+)$')
ROAD_EDGE_LAYERS = {'VRD_Coteaux-Emprise', 'VRD_T3-Voirie Emprise', 'VRD_T4-Voirie-Emprise'}
CADASTRE_LAYER = 'Lim parcelles'  # closes the outer edges of lots along the subdivision limits

# Paths are cut into CELL x CELL chunks (100 m) so browsers only redraw what is on screen: one giant path
# per style made every screen tile replay the whole plan (the Lots view was ~3x slower to rasterize).
CELL = 1000
LOT_GAP_M = 1.0  # CAD lines that stop short of each other by up to this much are joined to close lots
LOT_AREA_M2 = (150, 6000)  # plausible lot sizes; larger faces mean an outline leaked into its surroundings
# Street frontage: lot boundary within this many Web Mercator metres of an OSM road centreline
FRONTAGE_M = {'residential': 8, 'living_street': 8, 'service': 7, 'unclassified': 10, 'tertiary': 11, 'secondary': 12}
ACCESS_INSET_M = 3.0  # default pumpkin: this far inside the lot from the middle of its street frontage


def short(layer):
    return (layer or '').split('|')[-1]


# --------------------------------------------------------------------------------------------------
# PDF content stream -> per-layer paths and texts
# --------------------------------------------------------------------------------------------------

TOKEN_RE = re.compile(rb"\s*(?:(<[0-9A-Fa-f\s]*>)|(/[^\s/<>\[\]()]*)|([-+]?(?:\d+\.?\d*|\.\d+))|([A-Za-z'\"*][A-Za-z0-9*'\"]*))")


def mat_mul(m1, m2):
    a1, b1, c1, d1, e1, f1 = m1
    a2, b2, c2, d2, e2, f2 = m2
    return (a1 * a2 + b1 * c2, a1 * b2 + b1 * d2, c1 * a2 + d1 * c2, c1 * b2 + d1 * d2,
            e1 * a2 + f1 * c2 + e2, e1 * b2 + f1 * d2 + f2)


def apply(m, x, y):
    return (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])


def parse_tounicode(data):
    cmap = {}
    text = data.decode('latin1')
    for block in re.findall(r'beginbfchar(.*?)endbfchar', text, re.S):
        for src, dst in re.findall(r'<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>', block):
            cmap[int(src, 16)] = bytes.fromhex(dst).decode('utf-16-be')
    for block in re.findall(r'beginbfrange(.*?)endbfrange', text, re.S):
        for lo, hi, dst in re.findall(r'<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>', block):
            for i in range(int(lo, 16), int(hi, 16) + 1):
                cmap[i] = chr(int(dst, 16) + i - int(lo, 16))
    return cmap


def load_fonts(res):
    fonts = {}
    for k, v in res['/Font'].items():
        v = v.get_object()
        desc = v['/DescendantFonts'][0].get_object()
        widths, warr, i = {}, list(desc.get('/W', [])), 0
        while i < len(warr):
            first, nxt = int(warr[i]), warr[i + 1]
            if isinstance(nxt, list):
                for j, w in enumerate(nxt):
                    widths[first + j] = float(w)
                i += 2
            else:
                for c in range(first, int(nxt) + 1):
                    widths[c] = float(warr[i + 2])
                i += 3
        tu = v.get('/ToUnicode')
        fonts[k[1:]] = {
            'name': str(v.get('/BaseFont'))[1:],
            'cmap': parse_tounicode(tu.get_object().get_data()) if tu else {},
            'widths': widths, 'dw': float(desc.get('/DW', 1000)),
            'cap': float(desc['/FontDescriptor'].get_object().get('/CapHeight', 700)) / 1000.0,
        }
    return fonts


def parse_pdf(path):
    """Interpret the page content stream (the subset of operators AutoCAD's plotter emits)."""
    reader = pypdf.PdfReader(path)
    page = reader.pages[0]
    res = page['/Resources']
    layers = {k[1:]: str(v.get_object().get('/Name')) for k, v in res['/Properties'].items()}
    fonts = load_fonts(res)
    data = page.get_contents().get_data()
    # Declared plot scale: the model-space viewport has the largest units-per-point ratio (paper one is mm/pt)
    scales = [float(vp.get_object()['/Measure']['/X'][0]['/C']) for vp in page.get('/VP', [])
              if '/Measure' in vp.get_object()]
    m_per_pt = max(scales) if scales else None

    items, texts = [], []
    gs = {'ctm': (1, 0, 0, 1, 0, 0), 'stroke': (0, 0, 0), 'fill': (0, 0, 0), 'width': 1.0}
    stack, mc_stack, path, cur, operands = [], [], [], None, []
    ts = {'font': None, 'size': 0, 'tm': (1, 0, 0, 1, 0, 0), 'tr': 0, 'tz': 100, 'tc': 0}

    def layer():
        return next((n for n in reversed(mc_stack) if n is not None), None)

    pos, n = 0, len(data)
    while pos < n:
        m = TOKEN_RE.match(data, pos)
        if not m:
            if data[pos:pos + 1].isspace():
                pos += 1
                continue
            raise ValueError('cannot tokenize at %d: %r' % (pos, data[pos:pos + 40]))
        pos = m.end()
        hexs, name, num, op = m.groups()
        if hexs is not None:
            operands.append(bytes.fromhex(re.sub(rb'\s', b'', hexs[1:-1]).decode()))
            continue
        if name is not None:
            operands.append(name.decode('latin1'))
            continue
        if num is not None:
            operands.append(float(num))
            continue
        op, o, operands = op.decode(), operands, []
        ctm = gs['ctm']
        if op == 'q':
            stack.append(dict(gs))
        elif op == 'Q':
            gs = stack.pop()
        elif op == 'cm':
            gs['ctm'] = mat_mul(tuple(o), ctm)
        elif op == 'w':
            gs['width'] = o[0]
        elif op in ('RG', 'G'):
            gs['stroke'] = tuple(o) * (3 if op == 'G' else 1)
        elif op in ('rg', 'g'):
            gs['fill'] = tuple(o) * (3 if op == 'g' else 1)
        elif op == 'm':
            cur = [('M', apply(ctm, o[0], o[1]))]
            path.append(cur)
        elif op == 'l':
            cur.append(('L', apply(ctm, o[0], o[1])))
        elif op == 'c':
            cur.append(('C', apply(ctm, o[0], o[1]), apply(ctm, o[2], o[3]), apply(ctm, o[4], o[5])))
        elif op == 'v':
            cur.append(('C', cur[-1][-1], apply(ctm, o[0], o[1]), apply(ctm, o[2], o[3])))
        elif op == 'y':
            end = apply(ctm, o[2], o[3])
            cur.append(('C', apply(ctm, o[0], o[1]), end, end))
        elif op == 're':
            x, y, w, h = o
            cur = [('M', apply(ctm, x, y)), ('L', apply(ctm, x + w, y)), ('L', apply(ctm, x + w, y + h)),
                   ('L', apply(ctm, x, y + h)), ('Z',)]
            path.append(cur)
        elif op == 'h':
            if cur:
                cur.append(('Z',))
        elif op in ('S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*'):
            if op in ('s', 'b', 'b*') and cur:
                cur.append(('Z',))
            if path:
                kind = 'stroke' if op in ('S', 's') else 'fill' if op.lower().startswith('f') else 'fillstroke'
                scale = abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]) ** 0.5
                items.append({'layer': short(layer()), 'op': kind, 'stroke': gs['stroke'], 'fill': gs['fill'],
                              'width': gs['width'] * scale, 'segs': path})
            path, cur = [], None
        elif op == 'n':
            path, cur = [], None
        elif op == 'BDC':
            mc_stack.append(layers.get(o[1][1:]) if o[0] == '/OC' and isinstance(o[1], str) else None)
        elif op == 'BMC':
            mc_stack.append(None)
        elif op == 'EMC':
            mc_stack.pop()
        elif op == 'BT':
            ts['tm'] = (1, 0, 0, 1, 0, 0)
        elif op == 'Tf':
            ts['font'], ts['size'] = o[0][1:], o[1]
        elif op == 'Tm':
            ts['tm'] = tuple(o)
        elif op == 'Tr':
            ts['tr'] = int(o[0])
        elif op == 'Tz':
            ts['tz'] = o[0]
        elif op == 'Tc':
            ts['tc'] = o[0]
        elif op == 'Tj':
            f = fonts[ts['font']]
            cids = [int.from_bytes(o[0][i:i + 2], 'big') for i in range(0, len(o[0]), 2)]
            adv = sum((f['widths'].get(c, f['dw']) / 1000.0 * ts['size'] + ts['tc']) * ts['tz'] / 100.0 for c in cids)
            texts.append({'layer': short(layer()), 'text': ''.join(f['cmap'].get(c, '?') for c in cids),
                          'font': f['name'], 'size': ts['size'], 'adv': adv, 'cap': f['cap'], 'tr': ts['tr'],
                          'fill': gs['fill'], 'matrix': mat_mul(ts['tm'], ctm)})
        elif op in ('J', 'j', 'M', 'gs', 'CS', 'cs', 'W', 'W*', 'ET', 'd', 'ri', 'i'):
            pass
        else:
            raise ValueError('unhandled PDF operator %s' % op)
    return {'items': items, 'texts': texts, 'm_per_pt': m_per_pt}


def flatten(sp, nseg=8):
    pts = []
    for seg in sp:
        if seg[0] in ('M', 'L'):
            pts.append(seg[1])
        elif seg[0] == 'C':
            p0 = pts[-1]
            for i in range(1, nseg + 1):
                t = i / nseg
                mt = 1 - t
                pts.append(tuple(mt ** 3 * p0[k] + 3 * mt * mt * t * seg[1][k] + 3 * mt * t * t * seg[2][k] + t ** 3 * seg[3][k]
                                 for k in range(2)))
        elif seg[0] == 'Z' and pts:
            pts.append(pts[0])
    return pts


def item_length(it):
    total = 0.0
    for sp in it['segs']:
        pts = flatten(sp, 2)
        total += sum(math.dist(p, q) for p, q in zip(pts, pts[1:]))
    return total


# --------------------------------------------------------------------------------------------------
# build: SVG writers
# --------------------------------------------------------------------------------------------------

class Xf:
    """PDF points -> Web Mercator metres -> SVG units (origin at the NW corner of the rotated frame)."""

    def __init__(self, cal):
        self.a, self.b, self.tx, self.ty = cal['a'], cal['b'], cal['tx'], cal['ty']
        self.s, self.theta = math.hypot(self.a, self.b), math.atan2(self.b, self.a)
        M = [self.merc(p) for p in FRAME]
        self.xmin = math.floor(min(x for x, _ in M))
        self.ymax = math.ceil(max(y for _, y in M))
        self.W = math.ceil((max(x for x, _ in M) - self.xmin) * U)
        self.H = math.ceil((self.ymax - min(y for _, y in M)) * U)

    def merc(self, q):
        return (self.a * q[0] - self.b * q[1] + self.tx, self.b * q[0] + self.a * q[1] + self.ty)

    def svgf(self, q):
        X, Y = self.merc(q)
        return ((X - self.xmin) * U, (self.ymax - Y) * U)

    def svg(self, q):
        x, y = self.svgf(q)
        return (int(round(x)), int(round(y)))

    def latlng(self, x, y):
        """SVG units -> (lat, lng)"""
        X, Y = self.xmin + x / U, self.ymax - y / U
        return (math.degrees(2 * math.atan(math.exp(Y / R)) - math.pi / 2), math.degrees(X / R))

    def latlng_bounds(self):
        return [self.latlng(0, self.H), self.latlng(self.W, 0)]

    def to_svg(self, geom):
        """shapely geometry PDF points -> SVG units"""
        from shapely.affinity import affine_transform
        return affine_transform(geom, [U * self.a, -U * self.b, -U * self.b, -U * self.a,
                                       U * (self.tx - self.xmin), U * (self.ymax - self.ty)])

    def to_merc(self, geom):
        """shapely geometry PDF points -> Web Mercator metres"""
        from shapely.affinity import affine_transform
        return affine_transform(geom, [self.a, -self.b, self.b, self.a, self.tx, self.ty])

    def merc_latlng(self, X, Y):
        return (math.degrees(2 * math.atan(math.exp(Y / R)) - math.pi / 2), math.degrees(X / R))


def nums(vals):
    return ''.join(('' if i == 0 or v < 0 else ' ') + str(v) for i, v in enumerate(vals))


def simplify_run(xf, run):
    """Douglas-Peucker (1 dm) on a run of straight segments, returned in SVG units."""
    from shapely.geometry import LineString
    pts = [xf.svgf(p) for p in run]
    if len(pts) > 2:
        pts = list(LineString(pts).simplify(1.0, preserve_topology=False).coords)
    return pts[1:]


def path_d(xf, subpaths):
    """Subpaths in PDF space -> compact relative SVG path data (integer decimetres)."""
    out = []
    for sp in subpaths:
        buf, cur, start, start_q, mode, run = [], None, None, None, None, []

        def flush_run():
            nonlocal cur, mode
            for x, y in simplify_run(xf, run):
                p = (int(round(x)), int(round(y)))
                d = (p[0] - cur[0], p[1] - cur[1])
                if d != (0, 0):
                    buf.append(('' if mode == 'l' else 'l') + (' ' if mode == 'l' and d[0] >= 0 else '') + nums(d))
                    mode, cur = 'l', p

        for seg in sp:
            if seg[0] == 'L':
                run.append(seg[1])
                continue
            if len(run) > 1:
                flush_run()
            run = []
            if seg[0] == 'M':
                cur = start = xf.svg(seg[1])
                start_q = seg[1]
                buf.append('M' + nums(cur))
                mode, run = None, [seg[1]]
            elif seg[0] == 'C':
                c1, c2, p = (xf.svg(x) for x in seg[1:])
                d = (c1[0] - cur[0], c1[1] - cur[1], c2[0] - cur[0], c2[1] - cur[1], p[0] - cur[0], p[1] - cur[1])
                if any(d):
                    buf.append(('' if mode == 'c' else 'c') + (' ' if mode == 'c' and d[0] >= 0 else '') + nums(d))
                    mode, cur = 'c', p
                run = [seg[3]]
            elif seg[0] == 'Z':
                buf.append('z')
                mode, cur, run = None, start, [start_q]
        if len(run) > 1:
            flush_run()
        if len(buf) > 1:
            out.append(''.join(buf))
    return ''.join(out)


def chunked_path_d(xf, subpaths):
    """Path data per CELL chunk (by subpath bbox centre), in a stable order."""
    cells = collections.defaultdict(list)
    for sp in subpaths:
        pts = [p for seg in sp if seg[0] != 'Z' for p in seg[1:]]
        if not pts:
            continue
        x, y = xf.svgf(((min(p[0] for p in pts) + max(p[0] for p in pts)) / 2,
                        (min(p[1] for p in pts) + max(p[1] for p in pts)) / 2))
        cells[(int(y // CELL), int(x // CELL))].append(sp)
    return [d for d in (path_d(xf, sps) for _, sps in sorted(cells.items())) if d]


def rings_d(rings):
    """Rings already in SVG units -> relative path data."""
    out = []
    for ring in rings:
        pts = [(int(round(x)), int(round(y))) for x, y in ring]
        buf, cur = ['M' + nums(pts[0])], pts[0]
        for p in pts[1:]:
            d = (p[0] - cur[0], p[1] - cur[1])
            if d != (0, 0):
                buf.append(('l' if len(buf) == 1 else ' ' if d[0] >= 0 else '') + nums(d))
                cur = p
        if len(buf) > 2:
            out.append(''.join(buf) + 'z')
    return ''.join(out)


def hexcol(c):
    return '#%02x%02x%02x' % tuple(int(round(v * 255)) for v in c)


def width_px(w):
    """CAD plot widths (pt) -> on-screen widths (px, non-scaling)."""
    return 0.6 if w <= 0.13 else 0.9 if w <= 0.4 else 1.1 if w <= 0.5 else 1.4


def zone_paths(items, xf):
    """Union the triangulated zone hatches per colour, cut per CELL (cells overlap by 2 dm: no seams)."""
    from shapely.geometry import Polygon, box
    from shapely.ops import unary_union
    by_col = collections.defaultdict(list)
    for it in items:
        if it['layer'] != ZONE_LAYER or it['op'] == 'stroke':
            continue
        for sp in it['segs']:
            pts = [tuple(round(v, 4) for v in s[1]) for s in sp if s[0] in ('M', 'L')]
            poly = Polygon(pts) if len(pts) >= 3 else None
            if poly is not None and poly.is_valid and poly.area > 0:
                by_col[hexcol(it['fill'])].append(poly)
    out = []
    for col, polys in sorted(by_col.items()):
        zone = xf.to_svg(unary_union(polys).buffer(0.02).buffer(-0.02)).simplify(1.0)
        x0, y0, x1, y1 = zone.bounds
        for cy in range(int(y0 // CELL), int(y1 // CELL) + 1):
            for cx in range(int(x0 // CELL), int(x1 // CELL) + 1):
                part = zone.intersection(box(cx * CELL - 2, cy * CELL - 2, (cx + 1) * CELL + 2, (cy + 1) * CELL + 2))
                polys_ = [g for g in getattr(part, 'geoms', [part]) if g.geom_type == 'Polygon' and not g.is_empty]
                d = rings_d([list(r.coords)[:-1] for g in polys_ for r in [g.exterior] + list(g.interiors)])
                if d:
                    out.append((col, d))
    return out


def label(t, xf, horizontal):
    """Centre of a PDF text run in SVG units; rotation kept upright (or horizontal)."""
    a, b, _, _, e, f = t['matrix']
    k = math.hypot(a, b)
    ux, uy = a / k, b / k
    size = t['size'] * k
    cap = t['cap'] * size
    cx = e + ux * t['adv'] * k / 2 - uy * cap / 2
    cy = f + uy * t['adv'] * k / 2 + ux * cap / 2
    x, y = xf.svgf((cx, cy))
    ang = 0.0
    if not horizontal:
        dx = math.cos(xf.theta) * ux - math.sin(xf.theta) * uy
        dy = math.sin(xf.theta) * ux + math.cos(xf.theta) * uy
        ang = math.degrees(math.atan2(-dy, dx))
        ang = ang - 180 if ang > 90 else ang + 180 if ang <= -90 else ang
    return {'x': x, 'y': y, 'q': (cx, cy), 'ang': ang, 'fs': size * xf.s * U, 'cap': cap * xf.s * U}


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def is_lot_label(t):
    return t['layer'] in LOT_TEXT_LAYERS and LOT_LABEL_RE.match(t['text'].strip())


def build_plan(geom, xf):
    groups = collections.OrderedDict()
    for it in geom['items']:
        L = it['layer']
        if (L in DROP_LAYERS or L == ZONE_LAYER or L == 'VRD_Texte Primaire' or L in TICK_LAYERS
                or (L in GLYPH_LAYERS and it['op'] == 'fill')
                or (L in MIXED_TICK_LAYERS and item_length(it) * xf.s < MIXED_TICK_LAYERS[L])):
            continue
        key = (('s', hexcol(it['stroke']), width_px(it['width'])) if it['op'] == 'stroke' else
               ('f', hexcol(it['fill'])) if it['op'] == 'fill' else ('b', hexcol(it['fill']), hexcol(it['stroke'])))
        groups.setdefault(key, []).append(it)

    rules, body = [], ['<path fill="%s" d="%s"/>' % z for z in zone_paths(geom['items'], xf)]
    for i, (key, its) in enumerate(groups.items()):
        chunks = chunked_path_d(xf, [sp for it in its for sp in it['segs']])
        if not chunks:
            continue
        rules.append('.k%d{%s}' % (i, 'fill:none;stroke:%s;stroke-width:%s' % key[1:] if key[0] == 's' else
                                   'fill:%s;stroke:none' % key[1] if key[0] == 'f' else
                                   'fill:%s;stroke:%s;stroke-width:.6' % key[1:]))
        body.extend('<path class="k%d" d="%s"/>' % (i, d) for d in chunks)

    for t in geom['texts']:
        L = t['layer']
        if L in DROP_LAYERS or is_lot_label(t) or t['text'].startswith('TRANCHE'):
            continue
        if t['tr'] == 3 and L not in GLYPH_LAYERS:
            continue
        p = label(t, xf, horizontal=False)
        cls = ' class="i"' if 'Italic' in t['font'] else ' class="t"' if 'Times' in t['font'] else ''
        col = '' if hexcol(t['fill']) == '#000000' else ' fill="%s"' % hexcol(t['fill'])
        pos = ('x="%d" y="%d"' % (round(p['x']), round(p['y'] + p['cap'] / 2)) if abs(p['ang']) < 0.05 else
               'transform="translate(%d %d) rotate(%.1f)" y="%.1f"' % (round(p['x']), round(p['y']), p['ang'], p['cap'] / 2))
        body.append('<text%s %s font-size="%.1f"%s>%s</text>' % (cls, pos, p['fs'], col, esc(t['text'].strip())))

    frame = path_d(xf, [[('M', FRAME[0])] + [('L', p) for p in FRAME[1:]] + [('Z',)]])
    return '\n'.join(
        ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" preserveAspectRatio="none">' % (xf.W, xf.H),
         '<style>path{stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}%s'
         'text{font-family:Arial,Helvetica,sans-serif;text-anchor:middle;paint-order:stroke;stroke:#fff;'
         'stroke-opacity:.75;stroke-width:.14em;stroke-linejoin:round}.i{font-style:italic}'
         '.t{font-family:"Times New Roman",Times,serif}</style>' % ''.join(rules),
         '<clipPath id="f"><path d="%s"/></clipPath>' % frame,
         '<path d="%s" fill="#fff" stroke="none"/>' % frame,
         '<g clip-path="url(#f)">'] + body +
        ['</g>', '<path d="%s" fill="none" stroke="#8a8a8a" stroke-width="1"/>' % frame, '</svg>'])


def lot_name(t):
    return re.sub(r'^Lot\s+', '', t['text'].strip())


def lot_polygons(geom, labels):
    """Lot name -> outline (PDF points). The CAD lines often stop a few cm short of each other, so dangling
    ends are joined to the nearest line within LOT_GAP_M before polygonizing; each face then gets the lot
    number inside it (two numbers in one face are split down the middle)."""
    from shapely.geometry import LineString, MultiPoint, Point
    from shapely.ops import nearest_points, polygonize, unary_union, voronoi_diagram
    from shapely.strtree import STRtree
    m_per_pt = geom['m_per_pt'] or 1.41122
    lines = []
    for it in geom['items']:
        if it['layer'] in LOT_LINE_LAYERS or it['layer'] == CADASTRE_LAYER:
            for sp in it['segs']:
                pts = flatten(sp)
                pts = [p for i, p in enumerate(pts) if i == 0 or p != pts[i - 1]]
                if len(pts) >= 2:
                    lines.append(LineString(pts))
    segs = list(unary_union(lines).geoms)
    ends = collections.Counter(c for g in segs for c in (g.coords[0], g.coords[-1]))
    tree = STRtree(segs)
    gap = LOT_GAP_M / m_per_pt
    bridges = []
    for p, n in ends.items():
        if n != 1:
            continue
        pt = Point(p)
        near = [segs[i] for i in tree.query(pt.buffer(gap)) if p not in (segs[i].coords[0], segs[i].coords[-1])]
        if near:
            g = min(near, key=pt.distance)
            if 0 < g.distance(pt) <= gap:
                bridges.append(LineString([p, nearest_points(g, pt)[0].coords[0]]))
    faces = list(polygonize(unary_union(segs + bridges)))
    ftree = STRtree(faces)
    by_face = collections.defaultdict(list)
    for name, q in labels.items():
        pt = Point(q)
        inside = [i for i in ftree.query(pt) if faces[i].contains(pt)]
        if inside:
            by_face[min(inside, key=lambda i: faces[i].area)].append(name)
    lo, hi = (a / m_per_pt ** 2 for a in LOT_AREA_M2)
    polys = {}
    for i, names in by_face.items():
        face = faces[i]
        if not lo <= face.area <= hi:
            continue
        if len(names) == 1:
            polys[names[0]] = face
            continue
        cells = voronoi_diagram(MultiPoint([labels[n] for n in names]), envelope=face.envelope.buffer(50))
        for n in names:
            cell = next(c for c in cells.geoms if c.contains(Point(labels[n])))
            part = cell.intersection(face)
            if part.geom_type == 'Polygon':
                polys[n] = part
    return polys


def street_frontage(poly, roads, rtree, houses, htree):
    """Default pumpkin spot for a lot (Web Mercator polygon): ACCESS_INSET_M inside the middle of its street
    frontage, on the street nearest the house when the lot borders several streets.
    Returns (point or None, borders_several_streets)."""
    from shapely.geometry import Point
    ring = poly.exterior
    n = max(8, int(ring.length))
    samples = [ring.interpolate(i * ring.length / n) for i in range(n)]
    reach = max(FRONTAGE_M.values()) + 1
    front = [any(roads[j][1].distance(s) <= FRONTAGE_M[roads[j][0]] for j in rtree.query(s.buffer(reach)))
             for s in samples]
    if not any(front):
        return None, False
    runs, cur = [], []
    start = front.index(False) if not all(front) else 0
    for k in [(start + i) % n for i in range(n)]:
        if front[k]:
            cur.append(k)
        elif cur:
            runs.append(cur)
            cur = []
    if cur:
        runs.append(cur)
    runs = [r for r in runs if len(r) * ring.length / n >= 4]  # a corner touching a street is not a frontage
    if not runs:
        return None, False
    best = max(runs, key=len)
    inside = [houses[j] for j in htree.query(poly) if poly.contains(houses[j])] if houses else []
    if len(runs) > 1 and inside:  # the gate is usually on the street closest to the house
        best = min(runs, key=lambda r: min(samples[k].distance(inside[0]) for k in r))
    k = best[len(best) // 2]
    p0, p1, mid = samples[(k - 1) % n], samples[(k + 1) % n], samples[k]
    length = math.hypot(p1.x - p0.x, p1.y - p0.y) or 1
    nx, ny = -(p1.y - p0.y) / length, (p1.x - p0.x) / length
    for sign in (1, -1):
        cand = Point(mid.x + sign * nx * ACCESS_INSET_M, mid.y + sign * ny * ACCESS_INSET_M)
        if poly.contains(cand):
            return cand, len(runs) > 1
    return poly.representative_point(), len(runs) > 1


def build_lots_index(geom, xf, osm):
    """One lot per line: "42":{"c":[lat,lng] number, "a":[lat,lng] default pumpkin on the street side,
    "p":[dx,dy,...] outline in Web Mercator dm relative to "c" (y up), "m":1 if it borders several streets}."""
    from shapely.strtree import STRtree
    labels = {}
    for t in geom['texts']:
        if is_lot_label(t):
            labels[lot_name(t)] = label(t, xf, horizontal=True)['q']
    names = sorted(labels, key=lambda s: [(0, int(p), '') if p.isdigit() else (1, 0, p) for p in re.findall(r'\d+|\D+', s)])
    if len(names) != sum(1 for t in geom['texts'] if is_lot_label(t)):
        raise ValueError('duplicate lot names on the plan')
    polys = {n: xf.to_merc(p).simplify(0.3) for n, p in lot_polygons(geom, labels).items()}
    roads, houses = osm if osm else ([], [])
    rtree, htree = STRtree([g for _, g in roads]), STRtree(houses)
    lines, stats = [], collections.Counter()
    for name in names:
        cx, cy = xf.merc(labels[name])
        entry = {'c': [round(v, 6) for v in xf.merc_latlng(cx, cy)]}
        poly = polys.get(name)
        if poly is not None:
            stats['outline'] += 1
            entry['p'] = [int(round((v - c) * 10)) for x, y in list(poly.exterior.coords)[:-1] for v, c in ((x, cx), (y, cy))]
            if roads:
                access, several = street_frontage(poly, roads, rtree, houses, htree)
                if access is not None:
                    stats['frontage'] += 1
                    entry['a'] = [round(v, 6) for v in xf.merc_latlng(access.x, access.y)]
                    if several:
                        stats['several streets'] += 1
                        entry['m'] = 1
        lines.append('"%s":%s' % (name, json.dumps(entry, separators=(',', ':'))))
    return '{\n%s\n}' % ',\n'.join(lines), len(names), stats


def build_lots(geom, xf):
    """Lot boundaries + lot numbers. Colours, label size and visibility come from the page CSS."""
    chunks = chunked_path_d(xf, [sp for it in geom['items'] if it['layer'] in LOT_LINE_LAYERS for sp in it['segs']])
    labels = [(t, label(t, xf, horizontal=True)) for t in geom['texts'] if is_lot_label(t)]
    base = collections.Counter(round(p['fs'], 1) for _, p in labels).most_common(1)[0][0]
    out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" preserveAspectRatio="none">' % (xf.W, xf.H),
           '<defs><g id="lots-lines">%s</g></defs>' % ''.join(
               '<path vector-effect="non-scaling-stroke" d="%s"/>' % d for d in chunks),
           '<use href="#lots-lines" class="lots-casing" fill="none"/>',
           '<use href="#lots-lines" class="lots-line" fill="none" stroke="#5b2d91" stroke-width="1"/>',
           '<g class="lots-labels" font-family="Arial,Helvetica,sans-serif" font-weight="700" font-size="%d" '
           'text-anchor="middle">' % round(base * 1.5)]
    for t, p in labels:
        em = max(0.8, min(1.0, p['fs'] / base))
        size = '' if em > 0.99 else ' font-size="%.2fem"' % em
        out.append('<text x="%d" y="%d"%s>%s</text>' % (round(p['x']), round(p['y']), size, esc(lot_name(t))))
    return '\n'.join(out + ['</g></svg>']), len(labels)


def cmd_build(args):
    geom = parse_pdf(args.pdf)
    cal = json.load(open(args.calibration))
    xf = Xf(cal)
    plan = build_plan(geom, xf)
    lots, n = build_lots(geom, xf)
    osm = None
    if not args.no_osm:
        try:
            osm = osm_frontage_data(xf, args.osm_cache)
        except OSError as err:
            print('OpenStreetMap unavailable (%s): pumpkins default to the lot numbers' % err)
    index, n_lots, stats = build_lots_index(geom, xf, osm)
    for path, content in ((args.plan_svg, plan), (args.lots_svg, lots), (args.lots_json, index)):
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write(content + '\n')
    (s, w), (n_, e) = xf.latlng_bounds()
    print('%s: %d KB, %s: %d KB (%d lot numbers)' % (os.path.basename(args.plan_svg), len(plan) // 1024,
                                                     os.path.basename(args.lots_svg), len(lots) // 1024, n))
    print('%s: %d KB, %d lots: %s' % (os.path.basename(args.lots_json), len(index) // 1024, n_lots, dict(stats)))
    print('LOTS_PLAN_BOUNDS: [[%.9f, %.9f], [%.9f, %.9f]]' % (s, w, n_, e))


# --------------------------------------------------------------------------------------------------
# tiles: the plan as image tiles for the "Lots" view
# --------------------------------------------------------------------------------------------------
# Drawn as an SVG image, the plan was redrawn from scratch by the browser at every zoom level (its
# rotated street names above all), several times slower than image tiles. The tiles are drawn at 2x
# (512 px for 256 px on screen): sharp on phone screens up to TILE_ZOOMS[1] and on others one level more.
TILE_ZOOMS = (14, 19)
TILE_DPR = 2
TILE_COLORS = 64  # palette PNG: the plan only has a few flat colours plus their anti-aliasing


def cmd_tiles(args):
    import shutil
    import subprocess
    import tempfile
    from PIL import Image

    (s, w), (n, e) = Xf(json.load(open(args.calibration))).latlng_bounds()
    blocks_dir = tempfile.mkdtemp(prefix='lots-tiles-')
    try:
        subprocess.run(['node', os.path.join(HERE, 'render_tiles.cjs'), args.plan_svg, blocks_dir,
                        repr(s), repr(w), repr(n), repr(e), str(TILE_ZOOMS[0]), str(TILE_ZOOMS[1]), str(TILE_DPR)],
                       check=True)
        meta = json.load(open(os.path.join(blocks_dir, 'blocks.json')))
        px = meta['tile'] * meta['dpr']
        if os.path.isdir(args.tiles_dir):
            shutil.rmtree(args.tiles_dir)
        empty = io_png(Image.new('RGBA', (1, 1)))  # outside the drawing: one shared transparent pixel
        stats = collections.Counter()
        for blk in meta['blocks']:
            im = Image.open(blk['file']).convert('RGBA')
            for i in range(blk['nx']):
                for j in range(blk['ny']):
                    tile = im.crop((i * px, j * px, (i + 1) * px, (j + 1) * px))
                    folder = os.path.join(args.tiles_dir, str(blk['z']), str(blk['x'] + i))
                    os.makedirs(folder, exist_ok=True)
                    if tile.getchannel('A').getbbox() is None:
                        data = empty
                    else:
                        data = io_png(tile.quantize(colors=TILE_COLORS, method=Image.Quantize.FASTOCTREE))
                    with open(os.path.join(folder, '%d.png' % (blk['y'] + j)), 'wb') as fh:
                        fh.write(data)
                    stats['tiles'] += 1
                    stats['bytes'] += len(data)
    finally:
        shutil.rmtree(blocks_dir, ignore_errors=True)
    print('%s: %d tiles (zoom %d-%d), %.1f MB' % (os.path.relpath(args.tiles_dir, ROOT), stats['tiles'],
                                                  TILE_ZOOMS[0], TILE_ZOOMS[1], stats['bytes'] / 1048576))


def io_png(img):
    import io
    buf = io.BytesIO()
    img.save(buf, 'PNG', optimize=True)
    return buf.getvalue()


# --------------------------------------------------------------------------------------------------
# calibrate: fit against OpenStreetMap road centrelines
# --------------------------------------------------------------------------------------------------

def merc(lat, lon):
    return (R * math.radians(lon), R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)))


CALIBRATION_ROADS = {'residential', 'tertiary', 'secondary', 'unclassified', 'living_street'}


def osm_ways(bbox, cache):
    """(highway kind, [Web Mercator points]) roads and house polygons from the OSM API for bbox = (w, s, e, n)."""
    import xml.etree.ElementTree as ET
    if cache and os.path.exists(cache):
        data = open(cache, 'rb').read()
    else:
        url = 'https://api.openstreetmap.org/api/0.6/map?bbox=%.5f,%.5f,%.5f,%.5f' % bbox
        req = urllib.request.Request(url, headers={'User-Agent': 'PamataiHillsHalloween-lots-map/1.0'})
        data = urllib.request.urlopen(req, timeout=120).read()
        if cache:
            open(cache, 'wb').write(data)
    root = ET.fromstring(data)
    nodes = {n.get('id'): merc(float(n.get('lat')), float(n.get('lon'))) for n in root.iter('node')}
    roads, buildings = [], []
    for w in root.iter('way'):
        tags = {t.get('k'): t.get('v') for t in w.iter('tag')}
        pts = [nodes[nd.get('ref')] for nd in w.iter('nd') if nd.get('ref') in nodes]
        if tags.get('highway') and len(pts) >= 2:
            roads.append((tags['highway'], pts))
        elif 'building' in tags and len(pts) >= 4:
            buildings.append(pts)
    return roads, buildings


def osm_frontage_data(xf, cache):
    """Road segments (kind, LineString) and house centroids around the plan, for street frontages."""
    from shapely.geometry import LineString, Polygon
    (s, w), (n, e) = xf.latlng_bounds()
    roads, buildings = osm_ways((w, s, e, n), cache)
    segs = [(kind, LineString([p, q])) for kind, pts in roads if kind in FRONTAGE_M for p, q in zip(pts[:-1], pts[1:])]
    houses = [Polygon(b).centroid for b in buildings if Polygon(b).is_valid]
    return segs, houses


def resample(pts, step):
    out = []
    for (x0, y0), (x1, y1) in zip(pts[:-1], pts[1:]):
        n = max(1, int(math.hypot(x1 - x0, y1 - y0) / step))
        out.extend((x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n) for i in range(n))
    return out + pts[-1:]


def cmd_calibrate(args):
    import numpy as np
    from PIL import Image, ImageDraw
    from scipy import fft, ndimage
    from scipy.spatial import cKDTree

    geom = parse_pdf(args.pdf)
    lat0, lon0 = args.center
    fit_layers = LOT_LINE_LAYERS | ROAD_EDGE_LAYERS
    Q = np.array([p for it in geom['items'] if it['layer'] in fit_layers for sp in it['segs']
                  for p in resample(flatten(sp), 0.5)])
    # Initial guess: compass 'N' glyph orientation, declared viewport scale, Mercator scale factor
    north = next(t for t in geom['texts'] if t['layer'] == 'VRD_Cartouche' and t['text'] == 'N')['matrix']
    th0 = math.pi / 2 - math.atan2(north[3], north[2])
    s0 = (geom['m_per_pt'] or 1.41122) / math.cos(math.radians(lat0))
    print('initial: rotation %.2f deg (north arrow), scale %.5f m/pt' % (math.degrees(th0), s0))

    half = 1400.0  # metres around the centre
    cx, cy = merc(lat0, lon0)
    dlat = half / 111320.0
    dlon = dlat / math.cos(math.radians(lat0))
    roads = [pts for kind, pts in osm_ways((lon0 - dlon, lat0 - dlat, lon0 + dlon, lat0 + dlat), args.osm_cache)[0]
             if kind in CALIBRATION_ROADS]
    print('OSM: %d road ways' % len(roads))

    # Coarse: translation by FFT correlation of plan lines with a "road edge ~4 m from centreline" field
    N, C = int(2 * half), 1.0
    im = Image.new('1', (N, N), 1)
    dr = ImageDraw.Draw(im)
    for r in roads:
        dr.line([((x - cx + half) / C, (cy + half - y) / C) for x, y in r], fill=0, width=1)
    D = ndimage.distance_transform_edt(np.array(im)) * C
    F = np.exp(-((D - 4.2) ** 2) / (2 * 2.5 ** 2))
    FF = fft.rfft2(F - F.mean(), s=(2 * N, 2 * N))
    qc = Q.mean(0)
    best = None
    for th in np.radians(np.arange(-2.0, 2.01, 0.25)) + th0:
        a, b = s0 * math.cos(th), s0 * math.sin(th)
        P = np.stack([a * (Q[:, 0] - qc[0]) - b * (Q[:, 1] - qc[1]), b * (Q[:, 0] - qc[0]) + a * (Q[:, 1] - qc[1])], 1)
        cols, rows = np.round(P[:, 0] / C + N / 2).astype(int), np.round(-P[:, 1] / C + N / 2).astype(int)
        ok = (cols >= 0) & (cols < N) & (rows >= 0) & (rows < N)
        img = np.zeros((N, N))
        np.add.at(img, (rows[ok], cols[ok]), 1.0)
        corr = fft.irfft2(FF * np.conj(fft.rfft2(img, s=(2 * N, 2 * N))), s=(2 * N, 2 * N))
        k = int(np.argmax(corr))
        dr_, dc = np.unravel_index(k, corr.shape)
        dr_, dc = (dr_ - 2 * N if dr_ > N else dr_), (dc - 2 * N if dc > N else dc)
        score = corr.flat[k] / ok.sum()
        if best is None or score > best[0]:
            wx, wy = cx - half + (N / 2 + dc) * C, cy + half - (N / 2 + dr_) * C
            best = (score, a, b, wx - (a * qc[0] - b * qc[1]), wy - (b * qc[0] + a * qc[1]))
    p = np.array(best[1:])
    print('coarse: rotation %.2f deg, centre offset found' % math.degrees(math.atan2(p[1], p[0])))

    # Fine: point-to-line ICP between plan corridor midpoints and OSM centrelines
    Qd = np.array([q for it in geom['items'] if it['layer'] in fit_layers for sp in it['segs']
                   for q in resample(flatten(sp), 0.12)])
    Cs, Ns = [], []
    for r in roads:
        for (x0, y0), (x1, y1) in zip(r[:-1], r[1:]):
            L = math.hypot(x1 - x0, y1 - y0)
            if L > 1e-6:
                for i in range(max(1, int(L / 2.0))):
                    t = (i + 0.5) / max(1, int(L / 2.0))
                    Cs.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
                    Ns.append((-(y1 - y0) / L, (x1 - x0) / L))
    Cs, Ns = np.array(Cs), np.array(Ns)

    def T(p, q):
        return np.stack([p[0] * q[:, 0] - p[1] * q[:, 1] + p[2], p[1] * q[:, 0] + p[0] * q[:, 1] + p[3]], 1)

    def first_hit(tree, c, d):
        hit = np.full(len(c), np.nan)
        todo = np.arange(len(c))
        for s in np.arange(0.2, 9.0, 0.1):
            if not len(todo):
                break
            dist, _ = tree.query(c[todo] + d[todo] * s, distance_upper_bound=0.12)
            found = np.isfinite(dist)
            hit[todo[found]] = s
            todo = todo[~found]
        return hit

    corners = np.array(FRAME)
    for it in range(30):
        prev = T(p, corners)
        tree = cKDTree(T(p, Qd))
        near = np.isfinite(tree.query(Cs, distance_upper_bound=12)[0])
        c, nrm = Cs[near], Ns[near]
        dp, dm = first_hit(tree, c, nrm), first_hit(tree, c, -nrm)
        r = (dp - dm) / 2
        ok = np.isfinite(r) & (dp + dm > 4.5) & (dp + dm < 18) & (dp > 1) & (dm > 1) & (np.abs(r) < 3)
        mid = c[ok] + nrm[ok] * r[ok, None]
        s2 = p[0] ** 2 + p[1] ** 2
        mx = (p[0] * (mid[:, 0] - p[2]) + p[1] * (mid[:, 1] - p[3])) / s2
        my = (-p[1] * (mid[:, 0] - p[2]) + p[0] * (mid[:, 1] - p[3])) / s2
        n_ = nrm[ok]
        A = np.stack([n_[:, 0] * mx + n_[:, 1] * my, n_[:, 1] * mx - n_[:, 0] * my, n_[:, 0], n_[:, 1]], 1)
        rhs = n_[:, 0] * c[ok][:, 0] + n_[:, 1] * c[ok][:, 1]
        for _ in range(5):  # Huber reweighting
            w = 1.0 / np.maximum(1.0, np.abs(A @ p - rhs))
            p = np.linalg.lstsq(A * w[:, None], rhs * w, rcond=None)[0]
        res = A @ p - rhs
        moved = np.max(np.hypot(*(T(p, corners) - prev).T))
        print('ICP %d: %d samples, RMS %.2f m, median %.2f m, rotation %.4f deg, scale %.6f, sheet moved %.3f m' % (
            it, ok.sum(), np.sqrt(np.mean(res ** 2)), np.median(np.abs(res)),
            math.degrees(math.atan2(p[1], p[0])), math.hypot(p[0], p[1]), moved))
        if moved < 0.02:
            break

    cal = {
        'transform': 'PDF user space (pt, y up, unrotated page) -> EPSG:3857 metres: '
                     'X = a*x - b*y + tx, Y = b*x + a*y + ty',
        'a': p[0], 'b': p[1], 'tx': p[2], 'ty': p[3],
        'rotation_deg': math.degrees(math.atan2(p[1], p[0])),
        'scale_mercator_m_per_pt': math.hypot(p[0], p[1]),
        'fit': {'reference': 'OpenStreetMap road centrelines (highway=%s)' % '/'.join(sorted(CALIBRATION_ROADS)),
            'samples': int(ok.sum()), 'rms_m': round(float(np.sqrt(np.mean(res ** 2))), 2),
            'median_abs_m': round(float(np.median(np.abs(res))), 2)},
    }
    with open(args.calibration, 'w') as fh:
        json.dump(cal, fh, indent=2)
        fh.write('\n')
    print('wrote', args.calibration)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    b = sub.add_parser('build', help='PDF + calibration -> SVGs')
    t = sub.add_parser('tiles', help='plan SVG -> image tiles of the Lots view (Node + Playwright)')
    c = sub.add_parser('calibrate', help='fit the calibration against OpenStreetMap roads')
    for p in (b, c):
        p.add_argument('--pdf', default=DEFAULT_PDF)
    for p in (b, t, c):
        p.add_argument('--calibration', default=DEFAULT_CAL)
    t.add_argument('--plan-svg', default=PLAN_SVG)
    t.add_argument('--tiles-dir', default=TILES_DIR)
    b.add_argument('--plan-svg', default=PLAN_SVG)
    b.add_argument('--lots-svg', default=LOTS_SVG)
    b.add_argument('--lots-json', default=LOTS_JSON)
    b.add_argument('--osm-cache', help='read/write the downloaded OSM XML here (streets + houses for frontages)')
    b.add_argument('--no-osm', action='store_true', help='skip street frontages (pumpkins default to lot numbers)')
    c.add_argument('--center', type=lambda s: tuple(float(v) for v in s.split(',')), default=(-17.5726, -149.5752),
                   help='approximate lat,lng of the plan centre')
    c.add_argument('--osm-cache', help='read/write the downloaded OSM XML here')
    args = ap.parse_args()
    {'build': cmd_build, 'tiles': cmd_tiles, 'calibrate': cmd_calibrate}[args.cmd](args)


if __name__ == '__main__':
    sys.exit(main())
