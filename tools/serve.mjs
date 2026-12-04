#!/usr/bin/env node
// Local preview, as GitHub Pages serves it: the site under /map/ (lot pages built in memory from index.html,
// like tools/build-pages.mjs does at deploy time), 404.html for unknown paths, gzip.
//   node tools/serve.mjs [port]      then open http://localhost:8080/map/

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { lotPage } from './build-pages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = '/map/';
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.geojson': 'application/geo+json',
    '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.pbf': 'application/x-protobuf', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};

function send(req, res, status, body, type) {
    const headers = { 'Content-Type': type, 'Cache-Control': 'max-age=0' };
    if (/text|json|javascript|svg|xml|protobuf/.test(type) && /gzip/.test(req.headers['accept-encoding'] || '')) {
        body = zlib.gzipSync(body);
        headers['Content-Encoding'] = 'gzip';
    }
    res.writeHead(status, headers);
    res.end(body);
}

function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { return send(req, res, 400, 'Bad request', 'text/plain'); }
    if (p === '/' || p === '/map') { res.writeHead(302, { Location: PREFIX }); return res.end(); }
    if (!p.startsWith(PREFIX)) return send(req, res, 404, 'Not found', 'text/plain');
    p = p.slice(PREFIX.length);
    const lot = p.match(/^lot\/([^/]+)\/(index\.html)?$/);
    if (lot) {
        const html = lotPage(lot[1]);
        if (html) return send(req, res, 200, html, TYPES['.html']);
    }
    if (/^lot\/[^/]+$/.test(p)) { res.writeHead(301, { Location: `${PREFIX}${p}/` }); return res.end(); }
    let file = path.join(ROOT, p);
    if (!file.startsWith(ROOT)) return send(req, res, 403, 'Forbidden', 'text/plain');
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) return send(req, res, 404, fs.readFileSync(path.join(ROOT, '404.html')), TYPES['.html']);
    send(req, res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
}

// Starts the server; resolves with its address once it listens (port 0: any free port)
export function serve(port = 8080) {
    return new Promise(resolve => {
        const server = http.createServer(handle);
        server.listen(port, () => resolve({ server, url: `http://localhost:${server.address().port}${PREFIX}` }));
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    serve(Number(process.argv[2]) || 8080).then(({ url }) => console.log(url));
}
