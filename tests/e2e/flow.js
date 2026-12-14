#!/usr/bin/env node
// The end-to-end flow of MatFig in a browser: everything a designer and a client do, against a running app on a fresh database.
//
//   NODE_PATH=<folder with playwright-core> node tests/e2e/flow.js [base] [out]
//   base: http://127.0.0.1:9531 (BASE works too); out: the folder for the screenshots and the report (default e2e-out)
//
// The app must run with an empty database (the first account becomes the administrator). The flow starts the fake AI
// (tests/e2e/fake-ai.js) itself on FAKE_AI_PORT (default 9597) and stops it at the end.
//
// Owner: register admin@example.com, a project, a file from the starter, the editor: a rectangle, a frame, a text, moving with
// snapping, resizing, the fill in the inspector, an auto-layout frame and a child added to it, a component and an instance,
// undo/redo, a pen path, an uploaded picture, the Alt distances, rename/hide in the layers, a new page, a prototype link and the
// presentation, a comment, the Inspect tab (CSS), PNG/SVG exports of a frame, a reload (all saved), deep links from the Overview and
// the Comments tab, a conflict between two windows,
// versions (save, restore), the AI (generate, change, undo from the history), the offline banner. Client: the link with inspect,
// prototype and comments as a guest. A phone (390 px) and dark mode for the editor and the viewer.
//
// Browser: on Windows Playwright's own headless shell (never Edge/Chrome there: their start-up costs a failed Windows logon).
// Console errors and warnings (the CSP reports there), page errors, failed requests and HTTP errors are collected: there must be
// none. The exit code is 1 when a check failed or a problem was seen.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');

const BASE = (process.argv[2] || process.env.BASE || 'http://127.0.0.1:9531').replace(/\/$/, '');
const OUT = path.resolve(process.argv[3] || process.env.OUT || 'e2e-out');
const FAKE_PORT = Number(process.env.FAKE_AI_PORT || 9597);
const FAKE = `http://127.0.0.1:${FAKE_PORT}`;
const EMAIL = 'admin@example.com';
const PASSWORD = 'Start12345';
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

fs.mkdirSync(OUT, { recursive: true });

// ---- results ---------------------------------------------------------------------------------------------------------------------

const results = [];
const problems = [];
let expected = [];          // patterns of problems a step causes on purpose (a 409 of the conflict, the requests while offline)

function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  const text = detail === undefined ? '' : ` – ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : text}`);
}

async function scene(name, fn) {
  console.log(`\n# ${name}`);
  try {
    await fn();
  } catch (err) {
    check(`${name}: ran through`, false, String(err?.stack || err).split('\n').slice(0, 6).join('\n'));
  }
}

async function allowing(patterns, fn) {
  const before = expected;
  expected = [...expected, ...patterns];
  try { return await fn(); } finally { expected = before; }
}

function problem(text) {
  if (expected.some(p => p.test(text))) { return; }
  problems.push(text);
}

function watch(page, label) {
  page.on('console', m => {
    if (m.type() === 'error' || m.type() === 'warning') { problem(`[${label}] console ${m.type()}: ${m.text()} @ ${page.url()}`); }
  });
  page.on('pageerror', e => problem(`[${label}] pageerror: ${e.message}\n${(e.stack || '').split('\n').slice(0, 4).join('\n')}`));
  page.on('requestfailed', r => {
    const reason = r.failure()?.errorText ?? '';
    // a download handed to the browser and an image the page replaced end as aborted: not a failure of the app
    if (/ERR_ABORTED/.test(reason)) { return; }
    problem(`[${label}] request failed: ${r.method()} ${r.url()} ${reason}`);
  });
  page.on('response', r => {
    if (r.status() >= 400) { problem(`[${label}] HTTP ${r.status()} ${r.request().method()} ${r.url()}`); }
  });
}

// ---- the browser -----------------------------------------------------------------------------------------------------------------

function __launchTarget(channel) {
  if (process.platform !== 'win32') { return { channel }; }
  const root = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  const shells = fs.existsSync(root) ? fs.readdirSync(root).filter(d => d.startsWith('chromium_headless_shell-')) : [];
  shells.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of shells) {
    const exe = path.join(root, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
    if (fs.existsSync(exe)) { return { executablePath: exe }; }
  }
  // never fall back to the installed Edge/Chrome on Windows: each start with a fresh profile costs the account a failed logon
  throw new Error('Playwright\'s headless shell is missing: npx playwright install chromium-headless-shell');
}

let browser;
let ownerState = null;

async function context({ label, phone = false, dark = false, signedIn = true, viewport = null } = {}) {
  const ctx = await browser.newContext({
    viewport: viewport ?? (phone ? PHONE : DESKTOP),
    deviceScaleFactor: phone ? 2 : 1,
    isMobile: phone,
    hasTouch: phone,
    locale: 'en-GB',
    timezoneId: 'Europe/Berlin',
    colorScheme: dark ? 'dark' : 'light',
    acceptDownloads: true,
    storageState: signedIn && ownerState ? ownerState : undefined,
  });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const page = await ctx.newPage();
  // CSP violations are reported to the console as errors already; this makes them explicit with the blocked address
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`));
  });
  watch(page, label);
  return { ctx, page };
}

const shot = (page, name, opts = {}) => page.screenshot({ path: path.join(OUT, `${name}.png`), caret: 'initial', ...opts });
const pause = (page, ms) => page.waitForTimeout(ms);

// ---- a picture to upload (a PNG made here) ---------------------------------------------------------------------------------------

function makePng(width, height) {
  const crc = buf => zlib.crc32(buf);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * (width * 3 + 1) + 1 + x * 3;
      raw[o] = Math.round(143 + 80 * x / width); raw[o + 1] = Math.round(63 + 120 * y / height); raw[o + 2] = 191;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---- helpers in the editor -------------------------------------------------------------------------------------------------------

const ed = {
  ready: page => page.waitForFunction(() => window.matfig?.canvas && window.matfig.store, null, { timeout: 20000 }),
  store: (page, fn, arg) => page.evaluate(fn, arg),
  node: (page, id) => page.evaluate(id => { const n = window.matfig.store.find(id); return n ? JSON.parse(JSON.stringify(n)) : null; }, id),
  selection: page => page.evaluate(() => [...window.matfig.store.selection]),
  selected: page => page.evaluate(() => { const s = window.matfig.store.selection; const n = s.length === 1 ? window.matfig.store.find(s[0]) : null; return n ? JSON.parse(JSON.stringify(n)) : null; }),
  abs: (page, id) => page.evaluate(async id => { const M = await import('/js/fig/model.js'); return M.absoluteBox(window.matfig.store.doc, id); }, id),
  screen: (page, x, y) => page.evaluate(([x, y]) => window.matfig.canvas.docToScreen(x, y), [x, y]),
  saved: page => page.waitForFunction(() => window.matfig.store.saveState === 'saved' && !window.matfig.store.dirty, null, { timeout: 20000 }),
  tool: page => page.evaluate(() => window.matfig.canvas.tool),
  idle: page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))),
};

async function drag(page, a, b, { steps = 10, delay = 16, modifiers = [] } = {}) {
  for (const m of modifiers) { await page.keyboard.down(m); }
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(a.x + (b.x - a.x) * i / steps, a.y + (b.y - a.y) * i / steps);
    await pause(page, delay);
  }
  await page.mouse.up();
  for (const m of modifiers) { await page.keyboard.up(m); }
  await ed.idle(page);
}

/** Clicks the OK button of the toolkit's confirm dialog. */
async function confirmOk(page) {
  const ok = page.locator('dialog[open][role=alertdialog] button[value=ok]');
  await ok.waitFor({ timeout: 5000 });
  await ok.click();
}

// ---- the flow --------------------------------------------------------------------------------------------------------------------

(async () => {
  const fake = spawn(process.execPath, [path.join(__dirname, 'fake-ai.js'), String(FAKE_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  fake.stdout.on('data', () => {});
  fake.stderr.on('data', d => problems.push(`fake AI: ${d}`));
  browser = await chromium.launch({ ...__launchTarget('msedge'), headless: true });

  const owner = await context({ label: 'owner', signedIn: false });
  const page = owner.page;
  let projectId = null;
  let fileId = null;
  let fileUrl = null;
  let token = null;
  const ids = {};             // the ids of what the flow made

  await scene('register on the fresh database', async () => {
    await page.goto(BASE + '/');
    await shot(page, '00-landing');
    await page.goto(BASE + '/Account/Register');
    const form = await page.locator('input[name=DisplayName]').count();
    check('the first visit offers the registration of the administrator', form === 1);
    await page.fill('input[name=DisplayName]', 'Ada Admin');
    await page.fill('input[name=Email]', EMAIL);
    await page.fill('input[name=Password]', PASSWORD);
    await Promise.all([page.waitForURL(u => !u.pathname.startsWith('/Account/Register'), { timeout: 20000 }), page.locator('form:has(input[name=Email]) button[type=submit]').first().click()]);
    check('registered and signed in', /\/Files|\/Projects/.test(page.url()), page.url());
    ownerState = await owner.ctx.storageState();
    await shot(page, '01-files-empty');
  });

  await scene('a project', async () => {
    await page.goto(BASE + '/Projects/Edit');
    await page.fill('input[name=Name]', 'Orbit app');
    await page.fill('textarea[name=Description]', 'The habit app – screens for the client review.');
    await Promise.all([page.waitForNavigation(), page.locator('form.mat-form button[type=submit].mat-btn--primary').first().click()]);
    projectId = Number((/\/Projects\/(?:Edit\/)?(\d+)/.exec(page.url()) || [])[1]);
    check('the project is created', Number.isFinite(projectId) && projectId > 0, page.url());
    await page.goto(BASE + '/Projects');
    check('the project is listed', await page.locator('text=Orbit app').count() >= 1);
    await shot(page, '02-projects');
  });

  await scene('a file from the starter template', async () => {
    await page.goto(`${BASE}/Files/New?project=${projectId}&template=starter`);
    await page.fill('input[name=Name]', 'Orbit – screens');
    await shot(page, '03-new-file');
    await Promise.all([page.waitForURL(/\/Design\/\d+/, { timeout: 20000 }), page.locator('form.mf-new button[type=submit]').click()]);
    fileUrl = page.url();
    fileId = Number(/\/Design\/(\d+)/.exec(fileUrl)[1]);
    await ed.ready(page);
    await pause(page, 800);
    const info = await page.evaluate(() => ({ pages: window.matfig.store.doc.pages.map(p => p.name), frames: window.matfig.store.page.children.map(n => n.id) }));
    check('the editor opens the starter (Screens + Components)', info.pages.length === 2 && info.frames.includes('login') && info.frames.includes('home'), info);
    check('frame titles drawn on the canvas', await page.locator('.mf-ov-title').count() >= 2);
    check('the layers list the screens', await page.locator('.mf-row[data-id="login"]').count() === 1);
    await shot(page, '10-editor');
  });

  // the work area: an empty place right of the screens, shown at 100 %
  let W = null;
  const at = (dx, dy) => ed.screen(page, W.x + dx, W.y + dy);
  async function showWorkArea() {
    await page.evaluate(([x, y]) => window.matfig.canvas.viewport.setView({ x: 40 - x, y: 40 - y, scale: 1 }), [W.x, W.y]);
    await ed.idle(page);
  }

  await scene('drawing: rectangle, frame, text', async () => {
    const pageBox = await ed.abs(page, await page.evaluate(() => window.matfig.store.pageId));
    W = { x: Math.round(pageBox.x + pageBox.width + 300), y: Math.round(pageBox.y) };
    await showWorkArea();
    // rectangle (R)
    await page.keyboard.press('r');
    check('R chooses the rectangle tool', (await ed.tool(page)) === 'rect');
    await drag(page, await at(0, 0), await at(160, 100));
    const rect = await ed.selected(page);
    check('a dragged rectangle (160 × 100)', rect?.type === 'rect' && rect.width === 160 && rect.height === 100, rect && [rect.type, rect.width, rect.height]);
    check('the tool goes back to Move', (await ed.tool(page)) === 'move');
    ids.rect = rect?.id;
    // frame (F)
    await page.keyboard.press('f');
    await drag(page, await at(300, 0), await at(700, 400));
    const frame = await ed.selected(page);
    check('a dragged frame (400 × 400) on the page', frame?.type === 'frame' && frame.width === 400 && frame.height === 400, frame && [frame.type, frame.width, frame.height]);
    ids.frame = frame?.id;
    // text (T)
    await page.keyboard.press('t');
    const tp = await at(0, 200);
    await page.mouse.click(tp.x, tp.y);
    await pause(page, 200);
    await page.keyboard.type('Hello MatFig');
    await page.keyboard.press('Escape');
    await pause(page, 200);
    const text = await ed.selected(page);
    check('a typed text', text?.type === 'text' && text.characters === 'Hello MatFig', text && text.characters);
    check('typing did not switch tools', (await ed.tool(page)) === 'move');
    ids.text = text?.id;
    await shot(page, '11-drawn');
  });

  await scene('moving with snapping, resizing', async () => {
    await page.keyboard.press('Escape');
    const r0 = await ed.node(page, ids.rect);
    // drag the rectangle 137 px right and 3 px down: its right edge snaps to the frame's left edge (x + 140), its top to the frame's top
    const a = await at(80, 50);
    const b = await at(80 + 137, 50 + 3);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) { await page.mouse.move(a.x + (b.x - a.x) * i / 10, a.y + (b.y - a.y) * i / 10); await pause(page, 16); }
    await ed.idle(page);
    const guides = await page.locator('.mf-ov-guide').count();
    await shot(page, '12-snapping');
    await page.mouse.up();
    await ed.idle(page);
    const r1 = await ed.node(page, ids.rect);
    check('red snapping guides while moving', guides > 0, guides);
    check('the rectangle snapped to the frame (right edge, top)', r1.x === r0.x + 140 && r1.y === r0.y, { before: [r0.x, r0.y], after: [r1.x, r1.y] });
    // resize from the bottom-right handle
    const box = await ed.abs(page, ids.rect);
    const h = await ed.screen(page, box.x + box.width, box.y + box.height);
    await drag(page, h, { x: h.x + 40, y: h.y + 21 });
    const r2 = await ed.node(page, ids.rect);
    check('resized with the handle (200 × 121)', r2.width === 200 && r2.height === 121, [r2.width, r2.height]);
    // the size label of the selection
    const sizes = await page.locator('.mf-ov-label--size').evaluateAll(list => list.map(e => e.textContent));
    check('the size label shows the new size', sizes.some(s => /200\s*×\s*121/.test(s)), sizes);
  });

  await scene('the fill in the inspector', async () => {
    await page.evaluate(id => window.matfig.store.select([id]), ids.rect);
    await page.evaluate(() => window.matfig.panels.setRightTab('design'));
    await ed.idle(page);
    const hex = page.locator('.mf-design [data-section="fills"] .mf-paint__hex input, .mf-design [data-section="fills"] input.mf-paint__hex').first();
    await hex.click();
    await hex.fill('FF0055');
    await hex.press('Enter');
    await pause(page, 150);
    const r = await ed.node(page, ids.rect);
    check('the fill changed through the hex field', r.fills?.[0]?.color === '#ff0055', r.fills);
    const drawn = await page.evaluate(id => document.querySelector(`.mf-canvas [data-id="${id}"] [fill="#ff0055"]`) !== null, ids.rect);
    check('the canvas draws the new fill', drawn);
    await shot(page, '13-fill');
  });

  await scene('auto layout', async () => {
    await page.keyboard.press('r');
    await drag(page, await at(0, 460), await at(80, 520));
    const a = await ed.selected(page);
    await page.keyboard.press('r');
    await drag(page, await at(110, 460), await at(190, 520));
    const b = await ed.selected(page);
    // select both: a click and a Shift+click
    const pa = await at(40, 490);
    await page.mouse.click(pa.x, pa.y);
    const pb = await at(150, 490);
    await page.keyboard.down('Shift');
    await page.mouse.click(pb.x, pb.y);
    await page.keyboard.up('Shift');
    check('Shift+click selects both', (await ed.selection(page)).length === 2, await ed.selection(page));
    await page.keyboard.press('Shift+A');
    await pause(page, 150);
    const frame = await ed.selected(page);
    check('Shift+A wraps them in an auto-layout frame', frame?.type === 'frame' && ['horizontal', 'vertical'].includes(frame.layout?.mode) && frame.children.length === 2, frame && { mode: frame.layout?.mode, kids: frame.children.length });
    ids.auto = frame?.id;
    ids.autoA = a?.id; ids.autoB = b?.id;
    // a child drawn into it joins the flow
    const fb = await ed.abs(page, ids.auto);
    await page.keyboard.press('r');
    const p0 = await ed.screen(page, fb.x + fb.width - 30, fb.y + 10);
    await drag(page, p0, { x: p0.x + 20, y: p0.y + 40 });
    const after = await ed.node(page, ids.auto);
    const xs = after.children.map(c => c.x);
    check('a child drawn into it joins the flow', after.children.length === 3 && xs[2] > xs[1] && xs[1] > xs[0], { kids: after.children.length, xs, w: after.width });
    ids.autoC = after.children[2]?.id;
    await page.evaluate(id => window.matfig.store.select([id]), ids.auto);
    await ed.idle(page);
    check('the inspector shows the auto layout section', await page.locator('.mf-design [data-section="autolayout"]').count() === 1);
    await shot(page, '14-auto-layout');
  });

  await scene('a component and an instance', async () => {
    await page.evaluate(id => window.matfig.store.select([id]), ids.rect);
    await page.keyboard.press('Control+Alt+k');
    await pause(page, 150);
    const comp = await ed.selected(page);
    check('Ctrl+Alt+K makes a component', comp?.type === 'component', comp && comp.type);
    ids.component = comp?.id;
    await page.evaluate(() => window.matfig.panels.setLeftTab('assets'));
    await ed.idle(page);
    const tile = page.locator('.mf-comp', { hasText: comp.name }).first();
    check('the assets list the component', await tile.count() === 1);
    await shot(page, '15-assets');
    const count = await page.evaluate(cid => JSON.stringify(window.matfig.store.doc).split(`"componentId":"${cid}"`).length - 1, ids.component);
    await tile.click();
    await pause(page, 200);
    const inst = await ed.selected(page);
    check('a click on it places an instance', inst?.type === 'instance' && inst.componentId === ids.component, inst && [inst.type, inst.componentId]);
    const count2 = await page.evaluate(cid => JSON.stringify(window.matfig.store.doc).split(`"componentId":"${cid}"`).length - 1, ids.component);
    check('…exactly one', count2 === count + 1, [count, count2]);
    ids.instance = inst?.id;
    await page.evaluate(() => window.matfig.panels.setLeftTab('layers'));
  });

  await scene('undo and redo', async () => {
    await page.locator('[data-canvas]').focus();
    await page.keyboard.press('Control+z');
    await pause(page, 100);
    check('Ctrl+Z takes the instance away', (await ed.node(page, ids.instance)) === null);
    await page.keyboard.press('Control+Shift+z');
    await pause(page, 100);
    check('Ctrl+Shift+Z brings it back', (await ed.node(page, ids.instance))?.type === 'instance');
    await page.click('[data-action="undo"]');
    await pause(page, 100);
    check('the undo button works', (await ed.node(page, ids.instance)) === null);
    await page.click('[data-action="redo"]');
    await pause(page, 100);
    check('the redo button works', (await ed.node(page, ids.instance))?.type === 'instance');
  });

  await scene('the pen', async () => {
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await showWorkArea();
    await page.keyboard.press('p');
    check('P chooses the pen', (await ed.tool(page)) === 'pen');
    for (const [x, y] of [[0, 620], [140, 620], [70, 720]]) {
      const q = await at(x, y);
      await page.mouse.click(q.x, q.y);
      await pause(page, 120);
    }
    const first = await at(0, 620);
    await page.mouse.move(first.x + 1, first.y + 1);
    await pause(page, 60);
    await page.mouse.click(first.x, first.y);
    await pause(page, 200);
    if (await page.evaluate(() => window.matfig.canvas.editing === 'pen')) { await page.keyboard.press('Enter'); await pause(page, 150); }
    const path_ = await ed.selected(page);
    check('a closed pen path', path_?.type === 'path' && /z/i.test(path_.path?.d ?? '') && Math.round(path_.width) === 140 && Math.round(path_.height) === 100, path_ && { type: path_.type, d: path_.path?.d, w: path_.width, h: path_.height });
    ids.path = path_?.id;
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await shot(page, '16-pen');
  });

  await scene('a picture', async () => {
    const file = path.join(OUT, 'picture.png');
    fs.writeFileSync(file, makePng(320, 200));
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.keyboard.press('Control+Shift+K')]);
    await chooser.setFiles(file);
    await page.waitForFunction(() => {
      const s = window.matfig.store;
      const n = s.selection.length === 1 ? s.find(s.selection[0]) : null;
      return n?.fills?.[0]?.type === 'image' && n.fills[0].imageId;
    }, null, { timeout: 15000 });
    const img = await ed.selected(page);
    check('the picture is uploaded and placed (320 × 200)', img.width === 320 && img.height === 200, [img.width, img.height]);
    ids.image = img.id;
    const loaded = await page.waitForFunction(id => {
      const im = document.querySelector(`.mf-canvas [data-id="${id}"] image`);
      return im && im.getAttribute('href');
    }, img.id, { timeout: 10000 }).then(() => true).catch(() => false);
    check('the canvas shows it', loaded);
    await shot(page, '17-picture');
  });

  await scene('Alt shows the distances', async () => {
    await showWorkArea();
    await page.evaluate(id => window.matfig.store.select([id]), ids.text);
    const fb = await ed.abs(page, ids.frame);
    const hp = await ed.screen(page, fb.x + fb.width - 20, fb.y + fb.height - 20);
    await page.mouse.move(hp.x - 4, hp.y - 4);
    await page.mouse.move(hp.x, hp.y);
    await page.keyboard.down('Alt');
    await pause(page, 200);
    const labels = await page.locator('.mf-ov-measuring text').evaluateAll(list => list.map(e => e.textContent));
    await shot(page, '18-alt-distances');
    await page.keyboard.up('Alt');
    check('red distance lines with labels', labels.length > 0 && labels.every(l => /^\d/.test(l)), labels);
  });

  await scene('layers: rename and hide', async () => {
    await page.evaluate(id => window.matfig.store.select([id]), ids.text);
    await ed.idle(page);
    const row = page.locator(`.mf-row[data-id="${ids.text}"]`);
    await row.scrollIntoViewIfNeeded();
    await row.locator('.mf-row__name').dblclick();
    const input = page.locator('.mf-tree input.mf-inline-edit');
    await input.waitFor({ timeout: 3000 });
    await input.fill('Greeting');
    await input.press('Enter');
    await pause(page, 150);
    check('renamed in the layers', (await ed.node(page, ids.text))?.name === 'Greeting');
    check('the row shows the new name', (await page.locator(`.mf-row[data-id="${ids.text}"] .mf-row__name`).innerText()) === 'Greeting');
    await page.locator(`.mf-row[data-id="${ids.path}"]`).hover();
    await page.locator(`.mf-row[data-id="${ids.path}"] .mf-row__act`).last().click();
    await pause(page, 150);
    check('hidden with the eye', (await ed.node(page, ids.path))?.visible === false);
    check('the canvas leaves it out', await page.evaluate(id => { const g = document.querySelector(`.mf-canvas [data-id="${id}"]`); return !g || g.getAttribute('display') === 'none' || getComputedStyle(g).display === 'none' || g.getAttribute('visibility') === 'hidden'; }, ids.path));
    await shot(page, '19-layers');
  });

  await scene('a new page', async () => {
    const before = await page.evaluate(() => window.matfig.store.doc.pages.map(p => p.id));
    await page.locator('.mf-pages .mf-section__head button[aria-label="Add page"]').click();
    await pause(page, 200);
    const info = await page.evaluate(() => ({ pages: window.matfig.store.doc.pages.map(p => p.id), current: window.matfig.store.pageId }));
    // a new page goes right after the current one
    check('a page is added and opened', info.pages.length === before.length + 1 && !before.includes(info.current) && info.pages[1] === info.current, info);
    ids.page = info.current;
    check('the new page shows the empty hint', await page.locator('[data-empty-hint]:not([hidden])').count() === 1);
    await shot(page, '20-new-page');
    await page.locator('.mf-page[data-id="page-screens"]').click();
    await pause(page, 300);
    check('back on the first page', (await page.evaluate(() => window.matfig.store.pageId)) === 'page-screens');
  });

  await scene('a prototype link and the presentation', async () => {
    await showWorkArea();
    // a button-like rectangle inside the new frame
    await page.keyboard.press('r');
    await drag(page, await at(340, 300), await at(500, 348));
    const btn = await ed.selected(page);
    check('drawn inside the frame', btn && (await page.evaluate(([id, f]) => window.matfig.store.find(f).children.some(c => c.id === id), [btn.id, ids.frame])));
    ids.button = btn?.id;
    await page.evaluate(() => window.matfig.panels.setRightTab('prototype'));
    await ed.idle(page);
    await page.locator('.mf-ptab button[aria-label="Add interaction"]').first().click();
    await pause(page, 150);
    const target = page.locator('.mf-ptab .mf-interaction select[aria-label="Destination"]').first();
    await target.selectOption('login');
    await pause(page, 150);
    const node = await ed.node(page, ids.button);
    const ix = node.prototype?.interactions?.[0];
    check('an interaction: click → navigate → Login', ix?.trigger === 'click' && ix.action === 'navigate' && ix.targetId === 'login', ix);
    check('the canvas draws the connection', await page.locator('.mf-links__line').count() >= 1);
    await shot(page, '21-prototype');
    // present from the selected screen
    await page.evaluate(id => window.matfig.store.select([id]), ids.frame);
    await page.click('[data-action="present"]');
    await page.waitForSelector('.mf-present .mf-proto-layer', { timeout: 10000 });
    await pause(page, 600);
    const start = await page.locator('.mf-present .mf-proto-layer').last().getAttribute('data-frame');
    check('the presentation starts at the selected screen', start === ids.frame, start);
    await shot(page, '22-present');
    const spot = page.locator('.mf-present .mf-proto-layer:last-child .mf-proto-hotspot:not(.mf-proto-hotspot--frame)').first();
    await spot.click();
    await pause(page, 900);
    const now = await page.locator('.mf-present .mf-proto-layer').last().getAttribute('data-frame');
    check('a click on the hotspot goes to Login', now === 'login', now);
    await page.keyboard.press('Escape');
    await pause(page, 300);
    check('Esc ends the presentation', await page.locator('.mf-present').count() === 0);
    await page.evaluate(() => window.matfig.panels.setRightTab('design'));
  });

  await scene('a comment', async () => {
    await showWorkArea();
    await page.keyboard.press('c');
    const cp = await at(360, 60);
    await page.mouse.click(cp.x, cp.y);
    await page.waitForSelector('.mf-comments-composer textarea', { timeout: 5000 });
    await page.fill('.mf-comments-composer textarea', 'Should this frame be a phone screen?');
    await page.click('.mf-comments-composer button[type=submit]');
    await page.waitForFunction(() => document.querySelectorAll('.mf-comment-pins .mf-comments-pin:not(.mf-comments-pin--new)').length >= 1, null, { timeout: 8000 });
    const server = await page.evaluate(async id => (await (await fetch(`/live/files/${id}/comments`)).json()).comments, fileId);
    check('the comment is stored on the new frame', server.length === 1 && server[0].nodeId === ids.frame, server.map(c => [c.nodeId, c.text]));
    await shot(page, '23-comment');
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');
    await pause(page, 150);
    check('the comment tool is left', (await ed.tool(page)) === 'move');
  });

  await scene('the Inspect tab', async () => {
    // the rectangle inside the component (Ctrl+Alt+K wrapped it)
    await page.evaluate(id => window.matfig.store.select([id]), ids.rect);
    await page.evaluate(() => window.matfig.panels.setRightTab('inspect'));
    await page.waitForSelector('.mf-right [data-tab="inspect"] .mf-inspect-code__pre', { timeout: 8000 });
    const code = await page.locator('.mf-right [data-tab="inspect"] .mf-inspect-code__pre').innerText();
    check('the Inspect tab shows CSS of the selection', /width:\s*200px/.test(code) && /#ff0055/i.test(code), code.slice(0, 200));
    await shot(page, '24-inspect');
    await page.evaluate(() => window.matfig.panels.setRightTab('design'));
  });

  await scene('export a frame as PNG and SVG', async () => {
    await page.evaluate(id => window.matfig.store.select([id]), ids.frame);
    await ed.idle(page);
    await page.locator('.mf-design [data-section="export"] .mf-sec__actions button').first().click();
    await pause(page, 150);
    const run = page.locator('.mf-design [data-section="export"] .mf-export__run');
    const [png] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), run.click()]);
    const pngFile = path.join(OUT, `export-${await png.suggestedFilename()}`);
    await png.saveAs(pngFile);
    const pngBytes = fs.readFileSync(pngFile);
    check('a PNG of the frame', pngBytes.slice(1, 4).toString() === 'PNG' && pngBytes.readUInt32BE(16) === 400, `${path.basename(pngFile)} ${pngBytes.length} bytes, width ${pngBytes.readUInt32BE(16)}`);
    await page.locator('.mf-design [data-section="export"] .mf-export__format select').first().selectOption('svg');
    await pause(page, 150);
    const [svg] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.locator('.mf-design [data-section="export"] .mf-export__run').click()]);
    const svgFile = path.join(OUT, `export-${await svg.suggestedFilename()}`);
    await svg.saveAs(svgFile);
    const svgText = fs.readFileSync(svgFile, 'utf8');
    check('an SVG of the frame', /^(<\?xml[^>]*>\s*)?<svg[\s>]/.test(svgText.trim()) && /width="400"/.test(svgText), svgText.slice(0, 120));
  });

  await scene('reload: everything is saved', async () => {
    await ed.saved(page);
    const before = await page.evaluate(() => JSON.stringify(window.matfig.store.doc));
    await page.goto(fileUrl);
    await ed.ready(page);
    await pause(page, 500);
    const after = await page.evaluate(() => JSON.stringify(window.matfig.store.doc));
    const doc = JSON.parse(after);
    const has = id => after.includes(`"id":"${id}"`);
    check('after a reload every new layer is there', Object.values(ids).every(has), Object.entries(ids).filter(([, id]) => !has(id)));
    check('…with its changes (name, hidden, fill, interaction, export)', (() => {
      const find = id => { let hit = null; const walk = l => l.forEach(n => { if (n.id === id) { hit = n; } if (n.children) { walk(n.children); } }); doc.pages.forEach(p => walk(p.children)); return hit; };
      return find(ids.text)?.name === 'Greeting' && find(ids.path)?.visible === false && find(ids.component)?.type === 'component' && find(ids.rect)?.fills?.[0]?.color === '#ff0055'
        && find(ids.button)?.prototype?.interactions?.[0]?.targetId === 'login' && find(ids.frame)?.exports?.length === 1;
    })());
    // PostgreSQL's jsonb keeps the keys in its own order: the values count
    const canonical = text => JSON.stringify(JSON.parse(text), (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v));
    if (canonical(before) !== canonical(after)) { fs.writeFileSync(path.join(OUT, 'reload-before.json'), before); fs.writeFileSync(path.join(OUT, 'reload-after.json'), after); }
    check('the document equals the one before the reload', canonical(before) === canonical(after), before.length + ' / ' + after.length);
    check('three pages', doc.pages.length === 3);
  });

  await scene('deep links from the Overview and the Comments tab', async () => {
    await page.goto(`${BASE}/Files/${fileId}`);
    const screen = page.locator('a.mf-screen[href*="#node=login"]');
    check('the Overview links a screen to the editor', await screen.count() === 1);
    await screen.click();
    await ed.ready(page);
    await page.waitForFunction(() => window.matfig.store.selection[0] === 'login', null, { timeout: 8000 }).catch(() => {});
    check('…which opens with the screen selected', JSON.stringify(await ed.selection(page)) === '["login"]', await ed.selection(page));
    check('…and drops the hash', await page.evaluate(() => location.hash === ''));
    await page.goto(`${BASE}/Files/${fileId}/Comments`);
    await page.locator('a.mf-thread__place').first().click();
    await ed.ready(page);
    const opened = await page.waitForSelector('.mf-comments-detail:not([hidden]) .mf-comment, .mf-comments-detail:not([hidden])', { timeout: 8000 }).then(() => true).catch(() => false);
    check('a thread of the Comments tab opens in the editor', opened && (await ed.tool(page)) === 'comment');
    await shot(page, '24b-comment-link');
    await page.keyboard.press('v');
    await pause(page, 150);
    await page.evaluate(() => window.matfig.store.select([]));
  });

  await scene('a conflict between two windows', async () => {
    const other = await context({ label: 'owner-2' });
    await other.page.goto(fileUrl);
    await ed.ready(other.page);
    await pause(other.page, 400);
    await other.page.evaluate(id => { window.matfig.store.apply(d => { const walk = l => l.forEach(n => { if (n.id === id) { n.name = 'Renamed elsewhere'; } if (n.children) { walk(n.children); } }); d.pages.forEach(p => walk(p.children)); }, 'Rename'); }, ids.frame);
    await ed.saved(other.page);
    await allowing([/HTTP 409 PUT .*\/live\/files\//, /status of 409 \(Conflict\)/], async () => {
      await page.evaluate(id => window.matfig.store.select([id]), ids.text);
      await page.locator('[data-canvas]').focus();
      await page.keyboard.press('Shift+ArrowDown');
      await page.waitForSelector('[data-banner]:not([hidden])[data-tone="danger"]', { timeout: 10000 });
    });
    const banner = await page.locator('[data-banner]').innerText();
    check('the second save shows the conflict banner', /Load theirs|elsewhere/i.test(banner), banner);
    await shot(page, '25-conflict');
    await page.locator('[data-banner] .mat-btn--primary').click();
    await ed.saved(page);
    check('“Keep mine” saves over it', (await page.locator('[data-banner]').isHidden()) && (await page.evaluate(() => window.matfig.store.saveState)) === 'saved');
    const server = await page.evaluate(async id => (await (await fetch(`/live/files/${id}`)).json()), fileId);
    check('…and the server has this window’s state', server.revision === (await page.evaluate(() => window.matfig.store.revision)));
    await other.ctx.close();
  });

  await scene('versions: save and restore', async () => {
    await page.keyboard.press('Control+Alt+s');
    await page.waitForSelector('dialog.mf-versions[open]', { timeout: 5000 });
    await page.locator('dialog.mf-versions .mf-versions__fields input').first().fill('Before the clean-up');
    await page.click('dialog.mf-versions form button[type=submit]');
    const listed = await page.locator('dialog.mf-versions .mf-version', { hasText: 'Before the clean-up' }).first().waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
    check('the version is listed', listed, await page.locator('dialog.mf-versions .mf-version').allInnerTexts());
    await shot(page, '26-versions');
    await page.click('dialog.mf-versions [data-versions-close].mat-dialog__close');
    // a change after the version: the picture goes
    await page.evaluate(id => window.matfig.store.select([id]), ids.image);
    await page.locator('[data-canvas]').focus();
    await page.keyboard.press('Delete');
    await ed.saved(page);
    check('the picture is deleted', (await ed.node(page, ids.image)) === null);
    await page.evaluate(() => window.matfig.openVersions());
    await page.waitForSelector('dialog.mf-versions .mf-version', { timeout: 8000 });
    await page.locator('dialog.mf-versions .mf-version', { hasText: 'Before the clean-up' }).locator('button', { hasText: 'Restore' }).click();
    await confirmOk(page);
    await page.waitForFunction(id => !!window.matfig.store.find(id), ids.image, { timeout: 10000 });
    check('restoring the version brings the picture back', (await ed.node(page, ids.image)) !== null);
    check('the restore is one undo step', /version/i.test(await page.evaluate(() => window.matfig.store.undoLabel)), await page.evaluate(() => window.matfig.store.undoLabel));
    await ed.saved(page);
  });

  await scene('the AI: a profile with the fake AI', async () => {
    await page.goto(BASE + '/Admin/Ai/Profiles/Edit');
    await page.fill('input[name=Name]', 'Fake AI');
    await page.selectOption('select[name=Preset]', 'custom').catch(() => {});
    await page.fill('input[name=BaseUrl]', FAKE + '/v1');
    await page.fill('input[name=ApiKey]', 'fake-key');
    await page.fill('input[name=Model]', 'fake-design');
    // the models of the address typed in (a POST with the antiforgery token and the typed key)
    await page.click('[data-ai-load-models]');
    await page.waitForSelector('[data-ai-models-list] .mf-model', { timeout: 15000 });
    check('load models lists the models of the typed address', /fake-design/.test(await page.textContent('[data-ai-models-list]')));
    await Promise.all([page.waitForNavigation(), page.locator('form button[type=submit].mat-btn--primary').first().click()]);
    const probes = await allowing([/HTTP 40[05] (GET|POST) .*\/live\/ai\/models/, /status of 40[05] /], async () => {
      const r = await page.evaluate(async () => ({
        get: (await fetch('/live/ai/models?provider=OpenAiCompatible&id=1&baseUrl=https://evil.example/v1')).status,
        post: (await fetch('/live/ai/models?provider=OpenAiCompatible&id=1&baseUrl=https://evil.example/v1', { method: 'POST' })).status,
      }));
      await page.waitForTimeout(400);   // the console reports the refused requests a little later
      return r;
    });
    check('the models are no GET (no link can start them) and need the antiforgery token', probes.get === 405 && probes.post === 400, probes);
    let available = await page.evaluate(async () => (await (await fetch('/live/ai/available')).json()));
    const activate = page.locator('button[formaction*="handler=Activate"]');
    if (!JSON.stringify(available).includes('true') && await activate.count()) {
      await Promise.all([page.waitForNavigation(), activate.click()]);
      available = await page.evaluate(async () => (await (await fetch('/live/ai/available')).json()));
    }
    check('the AI is available', JSON.stringify(available).includes('true'), available);
  });

  await scene('the AI in the editor: generate, change, undo', async () => {
    await page.goto(fileUrl);
    await ed.ready(page);
    await page.evaluate(() => window.matfig.store.select([]));
    check('the AI button is shown', await page.locator('[data-action="ai"]:not([hidden])').count() === 1);
    await page.click('[data-action="ai"]');
    await page.waitForSelector('#mf-ai-dialog[open]');
    await page.fill('[name=aiGeneratePrompt]', 'A settings screen for the habit app, mobile');
    await shot(page, '27-ai-dialog');
    const before = await page.evaluate(() => window.matfig.store.page.children.length);
    await page.click('[data-ai-start]');
    await page.waitForFunction(() => !document.getElementById('mf-ai-dialog').open, null, { timeout: 40000 });
    await page.waitForFunction(() => !window.matfig.ai?.busy, null, { timeout: 40000 });
    await ed.saved(page);
    const after = await page.evaluate(() => ({ count: window.matfig.store.page.children.length, label: window.matfig.store.undoLabel, sel: window.matfig.store.selection }));
    check('generate adds a screen (one undo step)', after.count === before + 1 && /AI/.test(after.label), after);
    await pause(page, 400);
    await shot(page, '28-ai-generated');
    // change the login title
    await page.evaluate(() => window.matfig.store.select(['login-title']));
    await page.click('[data-action="ai"]');
    await page.waitForSelector('#mf-ai-dialog[open]');
    check('with a selection the dialog opens on Change', (await page.getAttribute('[data-ai-tab="edit"]', 'aria-pressed')) === 'true');
    await page.fill('[name=aiEditPrompt]', 'Translate to German');
    await page.click('[data-ai-start]');
    await page.waitForFunction(() => !document.getElementById('mf-ai-dialog').open, null, { timeout: 40000 });
    await page.waitForFunction(() => !window.matfig.ai?.busy, null, { timeout: 40000 });
    const title = await page.evaluate(() => window.matfig.store.find('login-title').characters);
    check('the change translates the title', /Willkommen/.test(title), title);
    // undo the newest from the history
    await page.evaluate(() => window.matfig.ai.openJournal());
    await page.waitForSelector('[data-journal-undo]', { timeout: 8000 });
    check('the history lists both changes', (await page.locator('[data-ai-journal] .mat-item').count()) === 2);
    await shot(page, '29-ai-history');
    await page.click('[data-journal-undo]');
    await page.waitForFunction(() => !/Willkommen/.test(window.matfig.store.find('login-title').characters), null, { timeout: 15000 });
    check('undo from the history restores the title', !/Willkommen/.test(await page.evaluate(() => window.matfig.store.find('login-title').characters)));
    await page.click('[data-ai-close]').catch(() => {});
    await ed.saved(page);
  });

  await scene('the log of the AI keeps no design', async () => {
    await page.goto(BASE + '/Admin/Ai/Runs');
    const href = await page.getAttribute('a.mf-name[href*="Runs/Details"]', 'href');
    await page.goto(BASE + href);
    const steps = await page.locator('.mf-pre').allTextContents();
    check('an AI run on a file logs sizes, not the instruction or the answer', steps.length > 0 && steps.some(s => /not kept: design content/.test(s))
      && !steps.some(s => /login-title|"pages"|"children"/.test(s)), steps.map(s => s.slice(0, 80)));
  });

  await scene('share the link with inspect, prototype and comments', async () => {
    await page.goto(`${BASE}/Files/${fileId}/Share`);
    for (const name of ['On', 'Inspect', 'Prototype', 'Comments', 'Export']) {
      const box = page.locator(`input[name=${name}][type=checkbox]`);
      if (await box.count() && !(await box.isChecked())) { await box.check({ force: true }); }
    }
    await Promise.all([page.waitForNavigation(), page.locator('form:has(input[name=On]) button[type=submit]').first().click()]);
    const link = await page.inputValue('#share-url').catch(() => '');
    token = (/\/s\/([0-9a-f-]{36})/.exec(link) || [])[1];
    check('the link is on', !!token, link);
    await shot(page, '30-share');
  });

  await scene('the client: view, inspect, prototype, comment', async () => {
    const guest = await context({ label: 'guest', signedIn: false });
    const g = guest.page;
    const res = await g.goto(`${BASE}/s/${token}`);
    check('the link answers 200 without signing in', res.status() === 200, res.status());
    await g.waitForSelector('.mf-viewer-stage g.mf-page [data-id]', { timeout: 10000 });
    await pause(g, 600);
    check('the screens are labelled', await g.locator('.mf-viewer-label').count() >= 3);
    await shot(g, '40-viewer');
    // inspect: a layer, distances, CSS copied
    await g.click('[data-mode-btn=inspect]');
    await pause(g, 300);
    const title = g.locator('.mf-viewer-stage g[data-id="login"] [data-type=text]').first();
    const tb = await title.boundingBox();
    await g.mouse.click(tb.x + tb.width / 2, tb.y + tb.height / 2);
    await pause(g, 250);
    check('inspect: a click selects a layer', !!(await g.evaluate(() => new URLSearchParams(location.hash.slice(1)).get('node'))));
    const other = g.locator('.mf-viewer-stage g[data-id="login"] [data-type=instance]').first();
    const ob = await other.boundingBox();
    await g.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2);
    await pause(g, 250);
    const lines = await g.locator('.mf-viewer-ov-line').count();
    check('inspect: red distances on hover', lines > 0, lines);
    await shot(g, '41-viewer-inspect');
    await g.locator('.mf-inspect-tab', { hasText: 'CSS' }).click();
    const code = await g.locator('.mf-inspect-code__pre').innerText();
    await g.locator('.mf-inspect-code button[aria-label="Copy code"]').click();
    await pause(g, 200);
    const clip = await g.evaluate(() => navigator.clipboard.readText());
    // the Windows clipboard keeps CRLF line ends
    check('inspect: the CSS is copied', clip.length > 20 && clip.replace(/\r\n/g, '\n').trim() === code.trim(), clip.slice(0, 80));
    // prototype
    await g.click('[data-mode-btn=prototype]');
    await g.waitForSelector('.mf-proto-layer', { timeout: 10000 });
    await pause(g, 700);
    check('prototype: starts at Login', (await g.locator('.mf-proto-layer').last().getAttribute('data-frame')) === 'login');
    await g.locator('.mf-proto-layer:last-child .mf-proto-hotspot:not(.mf-proto-hotspot--frame)').first().click();
    await pause(g, 900);
    check('prototype: the sign-in button leads to Home', (await g.locator('.mf-proto-layer').last().getAttribute('data-frame')) === 'home');
    await shot(g, '42-viewer-prototype');
    await g.keyboard.press('Escape');
    // a guest comment
    await g.click('[data-mode-btn=comments]');
    await pause(g, 800);
    const lb = await g.locator('.mf-viewer-label', { hasText: 'Login' }).first().boundingBox();
    await g.mouse.click(lb.x + 200, lb.y + 150);
    await g.waitForSelector('.mf-comments-composer', { timeout: 5000 });
    await g.fill('.mf-comments-composer input.mf-comments-name', 'Clara Client');
    await g.fill('.mf-comments-composer textarea', 'Could the headline be a bit larger?');
    await g.click('.mf-comments-composer button[type=submit]');
    await g.waitForSelector('.mf-comments-detail:not([hidden]) .mf-comments-entry', { timeout: 8000 });
    await shot(g, '43-viewer-comment');
    const ownerSees = await page.evaluate(async id => (await (await fetch(`/live/files/${id}/comments`)).json()).comments.some(c => c.author === 'Clara Client'), fileId);
    check('the owner sees the guest comment', ownerSees);
    await guest.ctx.close();
  });

  await scene('phone: editor and viewer', async () => {
    const phone = await context({ label: 'phone', phone: true });
    const p = phone.page;
    await p.goto(fileUrl);
    await ed.ready(p);
    await pause(p, 800);
    await shot(p, '50-phone-editor');
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    check('the editor fits 390 px', !overflow);
    check('phone: the dock shows', await p.locator('[data-dock]').isVisible());
    await p.click('[data-sheet="left"]');
    await pause(p, 400);
    await shot(p, '51-phone-layers');
    check('phone: the layers come up as a sheet', await p.locator('.mf-left .mf-sheet-close').isVisible());
    await p.click('.mf-left .mf-sheet-close');
    await p.evaluate(() => window.matfig.store.select(['login-title']));
    await p.click('[data-sheet="right"]');
    await pause(p, 400);
    await shot(p, '52-phone-inspector');
    await p.click('.mf-right .mf-sheet-close');
    await p.goto(`${BASE}/s/${token}`);
    await p.waitForSelector('.mf-viewer-stage g.mf-page [data-id]', { timeout: 10000 });
    await pause(p, 600);
    await shot(p, '53-phone-viewer');
    check('the viewer fits 390 px', !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
    await phone.ctx.close();
  });

  await scene('dark mode', async () => {
    const dark = await context({ label: 'dark', dark: true });
    const p = dark.page;
    await p.goto(fileUrl);
    await ed.ready(p);
    await pause(p, 800);
    await shot(p, '60-dark-editor');
    const bg = await p.evaluate(() => getComputedStyle(document.querySelector('.mf-bar')).backgroundColor);
    check('the editor is dark', (() => { const m = bg.match(/\d+/g).map(Number); return m[0] + m[1] + m[2] < 200; })(), bg);
    await p.goto(`${BASE}/s/${token}`);
    await p.waitForSelector('.mf-viewer-stage g.mf-page [data-id]', { timeout: 10000 });
    await pause(p, 600);
    await shot(p, '61-dark-viewer');
    await dark.ctx.close();
  });

  await scene('offline: the banner, then saved when back', async () => {
    await page.goto(fileUrl);
    await ed.ready(page);
    await pause(page, 400);
    await allowing([/request failed: PUT .*\/live\/files\//, /net::ERR_INTERNET_DISCONNECTED/, /Failed to load resource/], async () => {
      await owner.ctx.setOffline(true);
      await page.evaluate(id => window.matfig.store.select([id]), ids.text);
      await page.locator('[data-canvas]').focus();
      await page.keyboard.press('ArrowRight');
      await page.waitForSelector('[data-banner]:not([hidden])[data-tone="warning"]', { timeout: 15000 });
      await shot(page, '70-offline');
      check('the offline banner shows', /offline|connection/i.test(await page.locator('[data-banner]').innerText()));
      await owner.ctx.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await ed.saved(page);
    });
    check('back online: saved, the banner is gone', await page.locator('[data-banner]').isHidden());
  });

  await owner.ctx.close();
  await browser.close();
  fake.kill();

  const failed = results.filter(r => !r.ok);
  const report = { base: BASE, passed: results.length - failed.length, failed: failed.length, results, problems: [...new Set(problems)] };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n${report.passed}/${results.length} checks passed`);
  if (report.problems.length) { console.log(`\nPROBLEMS (${report.problems.length}):\n${report.problems.join('\n')}`); } else { console.log('no console errors, page errors, CSP violations or failed requests'); }
  process.exit(failed.length || report.problems.length ? 1 : 0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
