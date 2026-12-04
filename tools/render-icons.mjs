#!/usr/bin/env node
// Renders the PNG icons (app, Apple touch, maskable, GitHub avatar) from icons/*.svg.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jobs = [
    ['icons/icon.svg', 'icons/icon-192.png', 192, true],
    ['icons/icon.svg', 'icons/icon-512.png', 512, true],
    ['icons/maskable.svg', 'icons/maskable-512.png', 512, false],
    ['icons/maskable.svg', 'icons/apple-touch-icon.png', 180, false],
    ['icons/maskable.svg', 'icons/avatar-500.png', 500, false],
];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [src, out, size, transparent] of jobs) {
    const svg = fs.readFileSync(path.join(ROOT, src), 'utf8');
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
    await page.screenshot({ path: path.join(ROOT, out), omitBackground: transparent, clip: { x: 0, y: 0, width: size, height: size } });
    console.log(out);
}
await browser.close();
