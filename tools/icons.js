#!/usr/bin/env node
/*
 * tools/icons.js — renders the PNG icons of MatFig from the SVG sources.
 *
 * Sources (hand-written SVG, the single source of truth; src/MatFig/wwwroot/):
 *   favicon.svg                    minimal mark, 64 grid, legible at 16/32 px
 *   img/logo/matfig-mark.svg      detailed mark: rounded walnut tile + the white floor plan (64 px and up)
 *   img/icon-maskable.svg          full-bleed PWA icon, glyph inside the 80 % safe zone
 *   (not rendered here: img/logo/matfig-logo.svg, matfig-logo-dark.svg, matfig-mono.svg)
 *
 * Output (src/MatFig/wwwroot/img/):
 *   favicon-32.png          32x32   from favicon.svg (transparent corners)
 *   apple-touch-icon.png    180x180 from img/icon-maskable.svg (full bleed, opaque: iOS
 *                                    rounds the corners itself and shows transparency black)
 *   icon-192.png, icon-512.png       from img/logo/matfig-mark.svg (transparent corners)
 *   icon-maskable-192.png, icon-maskable-512.png   from img/icon-maskable.svg (opaque)
 *
 * How to run (from the repository root). Needs Node and playwright-core, which is NOT a
 * dependency of the repository: install it once into any directory outside the repo and
 * point NODE_PATH at its node_modules, and install Playwright's headless shell once
 * (npx playwright-core install chromium-headless-shell). Never the installed Edge with a fresh
 * profile: every start of it costs one failed Windows sign-in of the account (lock-out).
 *   once:        mkdir <dir> && cd <dir> && npm init -y && npm i playwright-core
 *   Git Bash:    NODE_PATH=<dir>/node_modules node tools/icons.js
 *   PowerShell:  $env:NODE_PATH="<dir>\node_modules"; node tools/icons.js
 *
 * Each SVG is shown as an <img> at exactly the target size and screenshotted, so the PNGs
 * are what a browser rasterises at that size. Re-run after every change to one of the SVG
 * sources and commit the PNGs together with the SVGs.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const web = path.join(root, 'src', 'MatFig', 'wwwroot');
const img = path.join(web, 'img');

const TILE = '#8b5e3c'; // the walnut of MatFig, backdrop of the opaque (full-bleed) icons

const read = (file) => fs.readFileSync(path.join(web, file), 'utf8');
const dataUrl = (svg) => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');

// One page per image: the SVG as <img> at exactly the target size, nothing else.
const svgPage = (file, size, background) => `<!doctype html><html><head><style>
  html,body{margin:0;padding:0;background:${background || 'transparent'};}
  img{display:block;width:${size}px;height:${size}px;}
</style></head><body><img src="${dataUrl(read(file))}" alt=""></body></html>`;

const jobs = [
  { out: 'favicon-32.png', size: 32, src: 'favicon.svg' },
  { out: 'icon-192.png', size: 192, src: 'img/logo/matfig-mark.svg' },
  { out: 'icon-512.png', size: 512, src: 'img/logo/matfig-mark.svg' },
  { out: 'icon-maskable-192.png', size: 192, src: 'img/icon-maskable.svg', background: TILE },
  { out: 'icon-maskable-512.png', size: 512, src: 'img/icon-maskable.svg', background: TILE },
  { out: 'apple-touch-icon.png', size: 180, src: 'img/icon-maskable.svg', background: TILE },
];

async function launch() {
  try {
    return await chromium.launch({ channel: 'msedge', headless: true });
  } catch (err) {
    console.warn('Microsoft Edge not usable (' + err.message.split('\n')[0] + '), trying Google Chrome.');
    return chromium.launch({ channel: 'chrome', headless: true });
  }
}

(async () => {
  fs.mkdirSync(img, { recursive: true });
  const browser = await launch();
  try {
    for (const job of jobs) {
      const page = await browser.newPage({ viewport: { width: job.size, height: job.size }, deviceScaleFactor: 1 });
      await page.setContent(svgPage(job.src, job.size, job.background), { waitUntil: 'load' });
      const file = path.join(img, job.out);
      await page.screenshot({
        path: file,
        omitBackground: !job.background, // transparent only where the tile has rounded corners
        clip: { x: 0, y: 0, width: job.size, height: job.size },
      });
      await page.close();
      console.log('wrote ' + path.relative(root, file) + ' (' + job.size + 'x' + job.size + ', from ' + job.src + ')');
    }
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
