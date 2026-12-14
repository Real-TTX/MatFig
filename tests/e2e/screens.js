#!/usr/bin/env node
// The screenshots of the README: seeds German demo content through the UI of a running MatFig and shoots the pages.
//
//   NODE_PATH=<folder with playwright-core> node tests/e2e/screens.js [base] [out]
//   base: http://127.0.0.1:9561 (BASE works too); out: the folder of the pictures (default docs/images)
//
// The app must run on an EMPTY database (the first account becomes the administrator); the browser asks for German (de-DE).
// The script registers admin@example.com / Start12345, sets up the fake AI (tests/e2e/fake-ai.js, started here on FAKE_AI_PORT,
// default 9598) as an AI profile, makes three projects: a web file with a landing page drawn through the editor's store, a file from
// the starter template ("Orbit") and the banking app "Lumio" imported from tests/e2e/fixtures/lumio-banking.matfig.json on the project's
// Files tab; it comments as the team and as a guest on the link and takes:
//   landing, files, projects, share, editor, auto-layout, inspect, prototype, comments, ai-dialog, link-inspect, link-prototype,
//   phone-editor, phone-link, editor-dark
// The fixture is a plain .matfig.json (docs/SERVER.md "Export and import"); its auto-layout frames carry the coordinates their layout gives.
//
// Browser: on Windows Playwright's own headless shell (never Edge/Chrome there: their start-up costs a failed Windows logon).
// Screenshots use caret: 'initial' (Playwright does not touch the page's focus or selection); a field is blurred before its picture.
// Exit code 1 when a picture failed.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');

const BASE = (process.argv[2] || process.env.BASE || 'http://127.0.0.1:9561').replace(/\/$/, '');
const OUT = path.resolve(process.argv[3] || process.env.OUT || path.join(__dirname, '..', '..', 'docs', 'images'));
const FAKE_PORT = Number(process.env.FAKE_AI_PORT || 9598);
const FIXTURE = path.join(__dirname, 'fixtures', 'lumio-banking.matfig.json');
const EMAIL = 'admin@example.com';
const PASSWORD = 'Start12345';
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

fs.mkdirSync(OUT, { recursive: true });

const failures = [];
const problems = [];

async function step(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL ${name}\n${String(err?.stack || err).split('\n').slice(0, 6).join('\n')}`);
  }
}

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

async function context({ phone = false, dark = false, signedIn = true } = {}) {
  const ctx = await browser.newContext({
    viewport: phone ? PHONE : DESKTOP,
    deviceScaleFactor: phone ? 2 : 1,
    isMobile: phone,
    hasTouch: phone,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    colorScheme: dark ? 'dark' : 'light',
    storageState: signedIn && ownerState ? ownerState : undefined,
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => problems.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') { problems.push(`console: ${m.text()} @ ${page.url()}`); } });
  return { ctx, page };
}

const shot = (page, name, opts = {}) => page.screenshot({ path: path.join(OUT, `${name}.png`), caret: 'initial', animations: 'disabled', ...opts });
const pause = (page, ms) => page.waitForTimeout(ms);

const ed = {
  ready: async page => {
    await page.waitForFunction(() => window.matfig?.canvas && window.matfig.store, null, { timeout: 20000 });
    await page.evaluate(() => document.fonts?.ready);
    await pause(page, 600);
  },
  idle: page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))),
  saved: page => page.waitForFunction(() => window.matfig.store.saveState === 'saved' && !window.matfig.store.dirty, null, { timeout: 20000 }),
  select: (page, ids) => page.evaluate(ids => window.matfig.store.select(ids), ids),
  /** Zooms to the boxes of some nodes (page coordinates) with room around them. */
  frame: (page, ids, padding = 64) => page.evaluate(async ([ids, padding]) => {
    const M = await import('/js/fig/model.js');
    const box = M.unionBoxes(ids.map(id => M.absoluteBox(window.matfig.store.doc, id)));
    window.matfig.canvas.viewport.zoomToFit(box, { padding });
  }, [ids, padding]),
  /** A point of a node on the screen (fx/fy: 0…1 of its box). */
  point: (page, id, fx = 0.5, fy = 0.5) => page.evaluate(async ([id, fx, fy]) => {
    const M = await import('/js/fig/model.js');
    const b = M.absoluteBox(window.matfig.store.doc, id);
    return window.matfig.canvas.docToScreen(b.x + b.width * fx, b.y + b.height * fy);
  }, [id, fx, fy]),
};

/** Moves the mouse to an empty place of the top bar (no hover outline of a layer or a layer row in a picture). */
const park = page => page.mouse.move(480, 24);

/** Blurs a focused field (the caret stays as it is in the pictures: caret 'initial'). */
const blur = page => page.evaluate(() => document.activeElement?.blur?.());

/** A landing page of the same bank, drawn into the frame of the web template through the store (one undo step, saved like any edit). */
async function drawWebsite(page) {
  await page.evaluate(async () => {
    const M = await import('/js/fig/model.js');
    const store = window.matfig.store;
    const teal = '#0f766e', ink = '#0f172a', muted = '#64748b', soft = '#ccfbf1', canvas = '#f4f7f9';
    const text = (name, x, y, width, height, characters, size, weight, lineHeight, colour, align = 'left') => M.newNode('text', {
      name, x, y, width, height, characters, autoResize: 'height', fills: [M.solid(colour)],
      text: { fontFamily: 'Inter', fontSize: size, fontWeight: weight, lineHeight, letterSpacing: size >= 40 ? -1.5 : 0, align },
    });
    const rect = (name, x, y, width, height, fill, radius = 0, extra = {}) => M.newNode('rect', { name, x, y, width, height, fills: [fill], cornerRadius: radius, ...extra });
    const gradient = (angle, a, b) => ({ type: 'linear', angle, stops: [{ pos: 0, color: a, opacity: 1 }, { pos: 1, color: b, opacity: 1 }], opacity: 1, visible: true });
    const shadow = { type: 'dropShadow', color: '#0f172a', opacity: 0.18, x: 0, y: 24, blur: 48, spread: -12, visible: true };
    store.apply(doc => {
      const frame = doc.pages[0].children[0];
      frame.name = 'Startseite';
      frame.grid = [];
      const kids = frame.children;
      kids.push(M.newNode('ellipse', { name: 'Logo', x: 120, y: 34, width: 32, height: 32, fills: [M.solid(teal)] }));
      kids.push(text('Marke', 162, 36, 120, 28, 'lumio', 24, 700, 28, ink));
      ['Konto', 'Karten', 'Business', 'Hilfe'].forEach((item, i) => kids.push(text(`Navigation/${item}`, 700 + i * 110, 40, 100, 22, item, 16, 500, 22, muted, 'center')));
      kids.push(rect('Button Konto', 1140, 26, 180, 48, M.solid(teal), 24));
      kids.push(text('Button Konto/Text', 1140, 39, 180, 22, 'Konto eröffnen', 16, 600, 22, '#ffffff', 'center'));
      kids.push(text('Überschrift', 120, 196, 620, 160, 'Banking, das\nmitdenkt.', 76, 700, 80, ink));
      kids.push(text('Unterzeile', 120, 384, 540, 90, 'Ein Konto in acht Minuten, Echtzeit-Überweisungen ohne Gebühr und eine App, die deine Ausgaben versteht.', 20, 400, 30, muted));
      kids.push(rect('Button Start', 120, 500, 200, 56, M.solid(teal), 28));
      kids.push(text('Button Start/Text', 120, 516, 200, 24, 'Jetzt starten', 17, 600, 24, '#ffffff', 'center'));
      kids.push(rect('Button Mehr', 336, 500, 200, 56, M.solid('#ffffff'), 28, { strokes: [M.solid('#e2e8f0')], strokeWidth: 1.5 }));
      kids.push(text('Button Mehr/Text', 336, 516, 200, 24, 'Mehr erfahren', 17, 600, 24, ink, 'center'));
      kids.push(rect('Bühne', 800, 140, 520, 560, gradient(135, '#134e4a', '#14b8a6'), 40));
      kids.push(rect('Telefon', 930, 190, 260, 540, M.solid('#ffffff'), 36, { effects: [shadow] }));
      kids.push(rect('Telefon/Karte', 950, 250, 220, 124, gradient(135, '#134e4a', '#14b8a6'), 18));
      kids.push(text('Telefon/Betrag', 966, 296, 190, 30, '4.218,56 €', 24, 700, 30, '#ffffff'));
      [0, 1, 2, 3].forEach(i => {
        kids.push(M.newNode('ellipse', { name: 'Telefon/Symbol', x: 952, y: 400 + i * 58, width: 36, height: 36, fills: [M.solid(i === 1 ? '#d1fae5' : soft)] }));
        kids.push(rect('Telefon/Zeile', 1000, 406 + i * 58, 110 - i * 12, 10, M.solid('#e2e8f0'), 5));
        kids.push(rect('Telefon/Zeile', 1000, 422 + i * 58, 70, 8, M.solid('#f1f5f9'), 4));
      });
      const features = [
        ['Echtzeit', 'Überweisungen in Sekunden – rund um die Uhr und ohne Aufpreis.'],
        ['Sicher', 'Face ID, Karten-Sperre per Tipp und Einlagensicherung bis 100.000 €.'],
        ['Übersicht', 'Ausgaben nach Kategorien, Budgets und ein Blick auf den Monat.'],
      ];
      features.forEach(([title, body], i) => {
        const x = 120 + i * 413;
        kids.push(rect(`Vorteil/${title}`, x, 790, 373, 170, M.solid(canvas), 24));
        kids.push(M.newNode('ellipse', { name: `Vorteil/${title}/Symbol`, x: x + 28, y: 818, width: 44, height: 44, fills: [M.solid(soft)] }));
        kids.push(text(`Vorteil/${title}/Titel`, x + 28, 878, 317, 26, title, 20, 600, 26, ink));
        kids.push(text(`Vorteil/${title}/Text`, x + 28, 908, 317, 44, body, 15, 400, 22, muted));
      });
    }, 'Startseite');
  });
  await ed.saved(page);
}

(async () => {
  const fake = spawn(process.execPath, [path.join(__dirname, 'fake-ai.js'), String(FAKE_PORT)], { stdio: 'ignore' });
  browser = await chromium.launch({ ...__launchTarget('msedge'), headless: true });

  const owner = await context({ signedIn: false });
  const page = owner.page;
  const files = {};
  let token = null;
  let lumioUrl = null;

  await step('register', async () => {
    await page.goto(BASE + '/Account/Register');
    await page.fill('input[name=DisplayName]', 'Jana Hoffmann');
    await page.fill('input[name=Email]', EMAIL);
    await page.fill('input[name=Password]', PASSWORD);
    await Promise.all([page.waitForURL(u => !u.pathname.startsWith('/Account/Register'), { timeout: 20000 }),
      page.locator('form:has(input[name=Email]) button[type=submit]').first().click()]);
    ownerState = await owner.ctx.storageState();
  });

  await step('the AI: a profile with the fake AI', async () => {
    await page.goto(BASE + '/Admin/Ai/Profiles/Edit');
    await page.fill('input[name=Name]', 'Mistral (EU)');
    await page.selectOption('select[name=Preset]', 'custom').catch(() => {});
    await page.fill('input[name=BaseUrl]', `http://127.0.0.1:${FAKE_PORT}/v1`);
    await page.fill('input[name=ApiKey]', 'fake-key');
    await page.fill('input[name=Model]', 'fake-design');
    await Promise.all([page.waitForNavigation(), page.locator('form button[type=submit].mat-btn--primary').first().click()]);
    const activate = page.locator('button[formaction*="handler=Activate"]');
    const available = await page.evaluate(async () => JSON.stringify(await (await fetch('/live/ai/available')).json()));
    if (!available.includes('true') && await activate.count()) { await Promise.all([page.waitForNavigation(), activate.click()]); }
  });

  async function project(name, description) {
    await page.goto(BASE + '/Projects/Edit');
    await page.fill('input[name=Name]', name);
    await page.fill('textarea[name=Description]', description);
    await Promise.all([page.waitForNavigation(), page.locator('form.mat-form button[type=submit].mat-btn--primary').first().click()]);
    return Number((/\/Projects\/(?:Edit\/)?(\d+)/.exec(page.url()) || [])[1]);
  }

  async function newFile(projectId, template, name) {
    await page.goto(`${BASE}/Files/New?project=${projectId}&template=${template}`);
    await page.fill('input[name=Name]', name);
    await Promise.all([page.waitForURL(/\/Design\/\d+/, { timeout: 20000 }), page.locator('form.mf-new button[type=submit]').click()]);
    await ed.ready(page);
    return Number(/\/Design\/(\d+)/.exec(page.url())[1]);
  }

  await step('projects and files', async () => {
    const web = await project('Lumio Website', 'Neue Startseite der Lumio Bank – Entwurf für den Herbst.');
    const orbit = await project('Orbit Habit-App', 'Gewohnheiten-App: Screens und Designsystem für das Kunden-Review.');
    const lumio = await project('Lumio Banking', 'Mobile-Banking-App der Lumio Bank: Entsperren, Übersicht, Überweisen.');
    files.web = await newFile(web, 'web', 'Startseite Desktop');
    await drawWebsite(page);
    files.orbit = await newFile(orbit, 'starter', 'Orbit – Screens');
    // the banking app: imported on the Files tab of its project
    await page.goto(`${BASE}/Projects/${lumio}/Files`);
    await page.click('[data-dialog-open="import-dialog"]');
    await page.setInputFiles('#import-dialog input[type=file]', FIXTURE);
    await Promise.all([page.waitForNavigation(), page.locator('#import-dialog button[type=submit]').click()]);
    const href = await page.locator('a[href^="/Design/"]').first().getAttribute('href');
    files.lumio = Number(/\/Design\/(\d+)/.exec(href)[1]);
    lumioUrl = `${BASE}/Design/${files.lumio}`;
    // open it once in the editor: the editor lays out the texts and saves
    await page.goto(lumioUrl);
    await ed.ready(page);
  });

  await step('comments of the team', async () => {
    const post = body => page.evaluate(async ([id, body]) => {
      const token = document.querySelector('input[name="__RequestVerificationToken"]').value;
      const res = await fetch(`/live/files/${id}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json', RequestVerificationToken: token }, body: JSON.stringify(body) });
      if (!res.ok) { throw new Error(`comment: HTTP ${res.status}`); }
      return res.json();
    }, [files.lumio, body]);
    const first = await post({ pageId: 'page-screens', nodeId: 'overview', x: 300, y: 150, text: 'Kontostand bitte etwas größer – das ist die wichtigste Zahl auf dem Screen.' });
    await post({ pageId: 'page-screens', nodeId: 'overview', x: 300, y: 150, text: 'Gute Idee, ich teste 38 px und gebe dir Bescheid.', parentId: first.id });
    await post({ pageId: 'page-screens', nodeId: 'transfer', x: 330, y: 560, text: 'Echtzeit standardmäßig an? Kostet uns 0,05 € pro Überweisung.' });
  });

  await step('share the link', async () => {
    const url = `${BASE}/Files/${files.lumio}/Share`;
    await page.goto(url);
    for (const name of ['On', 'Inspect', 'Prototype', 'Comments', 'Export']) {
      const box = page.locator(`input[name=${name}][type=checkbox]`);
      if (await box.count() && !(await box.isChecked())) { await box.check({ force: true }); }
    }
    await Promise.all([page.waitForNavigation(), page.locator('form:has(input[name=On]) button[type=submit]').first().click()]);
    token = (/\/s\/([0-9a-f-]{36})/.exec(await page.inputValue('#share-url')) || [])[1];
    if (!token) { throw new Error('no link'); }
    // once more without the toast of the save
    await page.goto(url);
    await pause(page, 400);
    await shot(page, 'share');
  });

  await step('a guest comments on the link', async () => {
    const guest = await context({ signedIn: false });
    const g = guest.page;
    await g.goto(`${BASE}/s/${token}`);
    await g.waitForSelector('.mf-viewer-stage g.mf-page [data-id]', { timeout: 10000 });
    await g.click('[data-mode-btn=comments]');
    await pause(g, 800);
    const sub = await g.locator('.mf-viewer-stage g[data-id="done-text"]').first().boundingBox();
    await g.mouse.click(sub.x + sub.width * 0.8, sub.y - sub.height * 2.2);
    await g.waitForSelector('.mf-comments-composer', { timeout: 5000 });
    await g.fill('.mf-comments-composer input.mf-comments-name', 'Clara (Lumio Bank)');
    await g.fill('.mf-comments-composer textarea', 'Sehr schön! Können wir hier noch das Konfetti aus dem Pitch zeigen?');
    await g.click('.mf-comments-composer button[type=submit]');
    await g.waitForSelector('.mf-comments-detail:not([hidden]) .mf-comments-entry', { timeout: 8000 });
    await guest.ctx.close();
  });

  await step('landing', async () => {
    const anon = await context({ signedIn: false });
    await anon.page.goto(BASE + '/');
    await pause(anon.page, 500);
    await shot(anon.page, 'landing');
    await anon.ctx.close();
  });

  await step('files and projects', async () => {
    await page.goto(BASE + '/Files');
    await pause(page, 500);
    await shot(page, 'files');
    await page.goto(BASE + '/Projects');
    await pause(page, 500);
    await shot(page, 'projects');
  });

  await step('editor: selection and design panel', async () => {
    await page.goto(lumioUrl);
    await ed.ready(page);
    await ed.frame(page, ['overview', 'transfer'], 56);
    await ed.select(page, ['overview-card']);
    await ed.idle(page);
    await park(page);
    await pause(page, 300);
    await shot(page, 'editor');
  });

  await step('editor: auto layout', async () => {
    await ed.frame(page, ['overview'], 48);
    await ed.select(page, ['overview-list']);
    await ed.idle(page);
    await page.evaluate(() => document.querySelector('.mf-design [data-section="autolayout"]')?.scrollIntoView({ block: 'start' }));
    const p = await ed.point(page, 'overview-tx-2', 0.5, 0.5);
    await page.mouse.move(p.x, p.y);
    await pause(page, 300);
    await shot(page, 'auto-layout');
  });

  await step('editor: inspect with code', async () => {
    await ed.frame(page, ['transfer'], 48);
    await ed.select(page, ['transfer-send']);
    await page.evaluate(() => window.matfig.panels.setRightTab('inspect'));
    await page.waitForSelector('.mf-right [data-tab="inspect"] .mf-inspect-code__pre', { timeout: 8000 });
    await page.evaluate(() => document.querySelector('.mf-right [data-tab="inspect"] .mf-inspect-code')?.scrollIntoView({ block: 'end' }));
    await park(page);
    await pause(page, 300);
    await shot(page, 'inspect');
    await page.evaluate(() => window.matfig.panels.setRightTab('design'));
  });

  await step('editor: prototype connections', async () => {
    await page.evaluate(() => window.matfig.store.select([]));
    await ed.frame(page, ['unlock', 'overview', 'transfer', 'done'], 40);
    await ed.select(page, ['overview-action-send']);
    await page.evaluate(() => window.matfig.panels.setRightTab('prototype'));
    await ed.idle(page);
    await park(page);
    await pause(page, 400);
    await shot(page, 'prototype');
    await page.evaluate(() => window.matfig.panels.setRightTab('design'));
  });

  await step('editor: comments', async () => {
    await page.evaluate(() => window.matfig.store.select([]));
    await ed.frame(page, ['overview', 'transfer', 'done'], 40);
    await page.keyboard.press('c');
    await pause(page, 600);
    await park(page);
    await shot(page, 'comments');
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');
  });

  await step('the AI dialog', async () => {
    await page.goto(lumioUrl);
    await ed.ready(page);
    await ed.frame(page, ['overview', 'transfer'], 56);
    await page.evaluate(() => window.matfig.store.select([]));
    await page.click('[data-action="ai"]');
    await page.waitForSelector('#mf-ai-dialog[open]');
    await page.fill('[name=aiGeneratePrompt]', 'Ein Screen „Karte“ für die Banking-App: die Debitkarte, Limits und Karte sperren – mobil, im Stil der Übersicht');
    await blur(page);
    await park(page);
    await pause(page, 300);
    await shot(page, 'ai-dialog');
    await page.click('[data-ai-close]').catch(() => page.keyboard.press('Escape'));
  });

  await step('the link: inspect with red distances, the prototype', async () => {
    const guest = await context({ signedIn: false });
    const g = guest.page;
    await g.goto(`${BASE}/s/${token}#mode=inspect&node=overview-card-balance`);
    await g.waitForSelector('.mf-viewer-stage g.mf-page [data-id]', { timeout: 10000 });
    await pause(g, 900);
    // hover an empty place of the card (between the IBAN and "this month"): the distances of the amount to the card's edges
    const kind = await g.locator('.mf-viewer-stage g[data-id="overview-card-kind"]').first().boundingBox();
    const scale = kind.width / 200;
    await g.mouse.move(kind.x - 20 * scale + 120 * scale, kind.y - 20 * scale + 117 * scale);
    await pause(g, 400);
    if (!(await g.locator('.mf-viewer-ov-line').count())) { throw new Error('no distance lines'); }
    await shot(g, 'link-inspect');

    await g.goto('about:blank');    // a fresh load: only the hash changing would keep the inspected frame as the start
    await g.goto(`${BASE}/s/${token}#mode=prototype`);
    await g.waitForSelector('.mf-proto-layer', { timeout: 10000 });
    await pause(g, 700);
    // unlock with Face ID → the overview
    await g.locator('.mf-proto-layer:last-child .mf-proto-hotspot:not(.mf-proto-hotspot--frame)').first().click();
    await pause(g, 1200);
    const now = await g.locator('.mf-proto-layer').last().getAttribute('data-frame');
    if (now !== 'overview') { throw new Error(`the prototype shows ${now}`); }
    await g.mouse.move(4, 4);
    await shot(g, 'link-prototype');
    await guest.ctx.close();
  });

  await step('phone: editor and link', async () => {
    const phone = await context({ phone: true });
    const p = phone.page;
    await p.goto(lumioUrl);
    await ed.ready(p);
    await p.evaluate(async () => {
      const M = await import('/js/fig/model.js');
      window.matfig.canvas.viewport.zoomToFit(M.absoluteBox(window.matfig.store.doc, 'overview'), { padding: 24 });
      window.matfig.store.select(['overview-card']);
    });
    await pause(p, 500);
    await shot(p, 'phone-editor');
    await p.goto(`${BASE}/s/${token}#mode=inspect&node=overview-card`);
    await p.waitForSelector('.mf-viewer-stage g.mf-page [data-id]', { timeout: 10000 });
    await pause(p, 5800);           // the hint of the mode fades after five seconds
    await shot(p, 'phone-link');
    await phone.ctx.close();
  });

  await step('dark mode', async () => {
    const dark = await context({ dark: true });
    const p = dark.page;
    await p.goto(lumioUrl);
    await ed.ready(p);
    await ed.frame(p, ['unlock', 'overview', 'transfer'], 48);
    await ed.select(p, ['overview-actions']);
    await ed.idle(p);
    await park(p);
    await pause(p, 300);
    await shot(p, 'editor-dark');
    await dark.ctx.close();
  });

  await owner.ctx.close();
  await browser.close();
  fake.kill();
  if (problems.length) { console.log(`\n${problems.length} problem(s) in the pages:\n${problems.slice(0, 20).join('\n')}`); }
  console.log(failures.length ? `\n${failures.length} step(s) failed: ${failures.join(', ')}` : `\nall pictures in ${OUT}`);
  process.exit(failures.length ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });
