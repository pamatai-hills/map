// Renders the plan SVG with Chromium (the browser engine the app is used with) into blocks of 8 x 8
// Web Mercator tiles, for `lots_map.py tiles` to cut and compress. Needs Node and Playwright
// (npm install playwright && npx playwright install chromium).
//
//   node render_tiles.cjs plan.svg outDir south west north east zmin zmax dpr
//
// Writes outDir/z{z}_{x}_{y}.png (x, y: tile coordinates of the block's top-left tile) and outDir/blocks.json.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const [svgPath, outDir, ...rest] = process.argv.slice(2);
const [south, west, north, east, zmin, zmax, dpr] = rest.map(Number);
const TILE = 256; // CSS px; each tile image is TILE * dpr px
const BLOCK = 8; // tiles per block side

// Leaflet's EPSG:3857 pixel coordinates at zoom z
function project(lat, lng, z) {
    const R = 6378137;
    const d = Math.PI / 180;
    const sin = Math.sin(lat * d);
    const x = R * lng * d;
    const y = R * Math.log((1 + sin) / (1 - sin)) / 2;
    const scale = TILE * Math.pow(2, z);
    const k = 0.5 / (Math.PI * R);
    return [scale * (k * x + 0.5), scale * (-k * y + 0.5)];
}

(async () => {
    fs.mkdirSync(outDir, { recursive: true });
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: BLOCK * TILE, height: BLOCK * TILE }, deviceScaleFactor: dpr });
    const svg = 'data:image/svg+xml;base64,' + fs.readFileSync(svgPath).toString('base64');
    await page.setContent(`<body style="margin:0;overflow:hidden;background:transparent"><img id="plan" src="${svg}" style="position:absolute;display:block"></body>`);
    await page.waitForFunction(() => document.getElementById('plan').complete);
    const blocks = [];
    for (let z = zmin; z <= zmax; z++) {
        const [x0, y0] = project(north, west, z);
        const [x1, y1] = project(south, east, z);
        const [tx0, ty0] = [Math.floor(x0 / TILE), Math.floor(y0 / TILE)];
        const [tx1, ty1] = [Math.ceil(x1 / TILE) - 1, Math.ceil(y1 / TILE) - 1];
        for (let bx = tx0; bx <= tx1; bx += BLOCK) {
            for (let by = ty0; by <= ty1; by += BLOCK) {
                // Same placement as Leaflet's image overlay: plan corners at their (fractional) pixel positions
                await page.evaluate(([left, top, width, height]) => {
                    Object.assign(document.getElementById('plan').style, {
                        left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`
                    });
                }, [x0 - bx * TILE, y0 - by * TILE, x1 - x0, y1 - y0]);
                await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
                const file = path.join(outDir, `z${z}_${bx}_${by}.png`);
                await page.screenshot({ path: file, omitBackground: true });
                blocks.push({ z, x: bx, y: by, nx: Math.min(BLOCK, tx1 - bx + 1), ny: Math.min(BLOCK, ty1 - by + 1), file });
            }
        }
    }
    fs.writeFileSync(path.join(outDir, 'blocks.json'), JSON.stringify({ tile: TILE, dpr, blocks }));
    await browser.close();
})().catch(err => {
    console.error(err);
    process.exit(1);
});
