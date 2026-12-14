// The presentation player (docs/EDITOR.md "prototype.js"): one top-level frame at a time, fitted to the screen (long pages scroll),
// optionally in a device-like rounded frame; hotspots from the prototype interactions (click, hover, after a delay) with the actions
// navigate, back, overlay (centred over a dimmed backdrop), close and url (http, https, mailto in a new tab); transitions instant,
// dissolve, slide (left, right, up, down) and push through the Web Animations API; a back stack; ← → Esc and R on the keyboard; a click
// beside every hotspot flashes them all; a list of the frames; restart.
//
//   const player = createPlayer(host, doc, { pageId, startFrameId, imageUrl: '/s/<token>/img/{id}', onFrame: (id, pageId) => {} });
import * as M from './model.js';
import * as L from './layout.js';
import { renderNode, renderSvg } from './render.js';
import { t } from './texts.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const EASING = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
const URL_PATTERN = /^(https?:\/\/|mailto:)/i;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) { continue; }
    if (k === 'text') { node.textContent = String(v); } else { node.setAttribute(k, v === true ? '' : String(v)); }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) { continue; }
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'mat-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#mat-i-${name}`);
  svg.append(use);
  return svg;
}

function barButton(iconName, label, onClick, extra = {}) {
  const b = el('button', { type: 'button', class: 'mf-proto-bar__btn', 'aria-label': label, 'data-tip': label, 'data-tip-place': 'top', ...extra }, icon(iconName));
  b.addEventListener('click', onClick);
  return b;
}

const isTyping = target => !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName ?? ''));
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The interactions of a node that can run (a navigate/overlay needs its frame, a url an allowed address). */
function usable(doc, node) {
  return (node?.prototype?.interactions ?? []).filter(i => {
    if (!i || !M.TRIGGERS.includes(i.trigger) || !M.ACTIONS.includes(i.action)) { return false; }
    if (i.action === 'navigate' || i.action === 'overlay') { return M.isTopLevelFrame(doc, i.targetId); }
    if (i.action === 'url') { return URL_PATTERN.test(String(i.url ?? '').trim()); }
    return true;
  });
}

/** Every layer of a frame with interactions, bottom to top (instance children included): [{ node, interactions }]. */
export function hotspotsOf(doc, frame) {
  const out = [];
  const visit = node => {
    if (!node || node.visible === false) { return; }
    const interactions = usable(doc, node);
    if (interactions.length) { out.push({ node, interactions }); }
    const kids = node.type === 'instance' ? L.resolveInstanceTree(doc, node).children : (node.children ?? []);
    for (const child of kids) { visit(child); }
  };
  visit(frame);
  return out;
}

/** The frame a prototype starts with: the page's start frame, else its first top-level frame. */
export function startFrameOf(doc, page) {
  const frames = M.topLevelFrames(page).filter(f => f.visible !== false);
  if (page?.startFrameId && frames.some(f => f.id === page.startFrameId)) { return page.startFrameId; }
  return frames[0]?.id ?? null;
}

/**
 * The player in `host`. Options: pageId, startFrameId (default: the page's start frame), imageUrl, device ('auto' | true | false),
 * sidebar (the frame list, default true; it starts open on wide screens), hints (flash the hotspots once when a frame appears; default
 * true), keyboard (default true), onFrame(frameId, pageId) (a navigate may lead to a frame of another page: the player follows it there),
 * onExit() (Esc without an overlay). Returns the player: { go(frameId, { transition,
 * duration }), back(), next(), previous(), restart(), current, canBack, setDoc(doc, pageId), resize(), destroy(), element }.
 */
export function createPlayer(host, doc, opts = {}) {
  let currentDoc = doc;
  let page = M.findPage(doc, opts.pageId) ?? doc.pages[0];
  let homePageId = page.id;
  let current = null;              // frame id
  let history = [];                // [{ frameId, transition, duration }]
  let overlays = [];               // [{ frameId, element, box, timers }]
  let timers = [];                 // the "after a delay" timers of the frame shown (an overlay keeps its own)
  let currentLayer = null;         // the layer of the frame shown (a transition may still be bringing it in)
  let device = opts.device ?? 'auto';
  let listOpen = opts.sidebar !== false && (typeof innerWidth === 'number' ? innerWidth >= 900 : true);
  let busy = null;                 // the running transition
  let destroyed = false;
  const imageUrl = opts.imageUrl ?? '/img/{id}';

  // ---- the DOM ----
  const root = el('div', { class: 'mf-proto', tabindex: '-1' });
  const list = el('nav', { class: 'mf-proto-list', 'aria-label': t('Js.Proto.Frames') });
  const listHead = el('div', { class: 'mf-proto-list__head' }, el('span', { text: t('Js.Proto.Frames') }));
  const listItems = el('ol', { class: 'mf-proto-list__items' });
  list.append(listHead, listItems);
  const stage = el('div', { class: 'mf-proto-stage' });
  const scroller = el('div', { class: 'mf-proto-scroll' });
  const deviceBox = el('div', { class: 'mf-proto-device' });
  const screen = el('div', { class: 'mf-proto-screen' });
  deviceBox.append(screen);
  scroller.append(deviceBox);
  const overlayHost = el('div', { class: 'mf-proto-overlays' });
  const empty = el('div', { class: 'mf-proto-empty', hidden: true }, icon('monitor-play'), el('p', { text: t('Js.Proto.NoFrames') }));
  stage.append(scroller, overlayHost, empty);
  const title = el('span', { class: 'mf-proto-bar__title' });
  const counter = el('span', { class: 'mf-proto-bar__count' });
  const backBtn = barButton('corner-up-left', t('Js.Proto.Back'), () => back());
  const prevBtn = barButton('chevron-left', t('Js.Proto.Previous'), () => previous(), { 'data-hide-sm': '' });
  const nextBtn = barButton('chevron-right', t('Js.Proto.Next'), () => next());
  const restartBtn = barButton('rotate-ccw', t('Js.Proto.Restart'), () => restart());
  const hintBtn = barButton('mouse-pointer-click', t('Js.Proto.Hints'), () => flash(true));
  const deviceBtn = barButton('smartphone', t('Js.Proto.Device'), () => { device = !deviceOn(); layout(); deviceBtn.setAttribute('aria-pressed', String(deviceOn())); }, { 'data-hide-sm': '' });
  const listBtn = barButton('panel-left', t('Js.Proto.Frames'), () => setList(!listOpen));
  const fullBtn = barButton('maximize', t('Js.Proto.Fullscreen'), () => toggleFullscreen(), { 'data-hide-sm': '' });
  if (!document.fullscreenEnabled) { fullBtn.hidden = true; }
  const bar = el('div', { class: 'mf-proto-bar', role: 'toolbar', 'aria-label': t('Js.Proto.Controls') },
    listBtn, el('span', { class: 'mf-proto-bar__sep' }), backBtn, prevBtn,
    el('span', { class: 'mf-proto-bar__label' }, title, counter),
    nextBtn, restartBtn, el('span', { class: 'mf-proto-bar__sep' }), hintBtn, deviceBtn, fullBtn);
  root.append(list, stage, bar);
  host.replaceChildren(root);

  // ---- frames ----
  const frames = () => M.topLevelFrames(page).filter(f => f.visible !== false);
  const frameOf = id => (id ? M.findNode(currentDoc, id) : null);

  function deviceOn() {
    if (device === true || device === false) { return device; }
    // on a phone the screen is the device: no bezel around it
    if (stage.getBoundingClientRect().width < 600) { return false; }
    const f = frameOf(current);
    if (!f) { return false; }
    const w = Number(f.width) || 0;
    const h = Number(f.height) || 0;
    return (w <= 500 && h / Math.max(w, 1) >= 1.5) || (w >= 600 && w <= 1100 && h / Math.max(w, 1) >= 1.2);
  }

  /**
   * The scale of a frame in the stage (scaled down to fit, never up: a phone screen on a big monitor keeps its real size) and whether
   * it scrolls: a long page (taller than any phone screen) that would be tiny when it fits is shown at the width of the stage instead.
   */
  function fit(frame, { overlay = false } = {}) {
    const rect = stage.getBoundingClientRect();
    const narrow = rect.width < 600;
    const pad = overlay ? 32 : (narrow ? 12 : 40);
    const bezel = !overlay && deviceOn() ? 2 * 12 : 0;
    const bottom = overlay ? 0 : (narrow ? 64 : 72);
    const availW = Math.max(40, rect.width - 2 * pad - bezel);
    const availH = Math.max(40, rect.height - 2 * pad - bezel - bottom);
    const w = Math.max(1, Number(frame.width) || 1);
    const h = Math.max(1, Number(frame.height) || 1);
    const byWidth = availW / w;
    const both = Math.min(byWidth, availH / h);
    const scroll = !overlay && h / w > 2.4 && both < byWidth * 0.6;
    const scale = Math.min(scroll ? byWidth : both, 1);
    return { scale, scroll, width: w * scale, height: h * scale };
  }

  /** A frame as a layer: its picture and its hotspots (in percent of the frame, so a resize only changes the screen's size). */
  function buildLayer(frameId, { overlay = false } = {}) {
    const frame = frameOf(frameId);
    const w = Math.max(1, Number(frame.width) || 1);
    const h = Math.max(1, Number(frame.height) || 1);
    const layer = el('div', { class: 'mf-proto-layer', 'data-frame': frameId });
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'mf-proto-layer__picture');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', frame.name || t('Js.Core.Node.Frame'));
    svg.append(renderNode(currentDoc, { ...frame, x: 0, y: 0, rotation: 0 }, { imageUrl, placeholders: false }));
    const spots = el('div', { class: 'mf-proto-hotspots' });
    const fx = Number(frame.x) || 0;
    const fy = Number(frame.y) || 0;
    const absFrame = M.absoluteBox(currentDoc, frameId) ?? { x: fx, y: fy };
    for (const { node, interactions } of hotspotsOf(currentDoc, frame)) {
      const isFrame = node.id === frameId;
      const box = isFrame ? { x: absFrame.x, y: absFrame.y, width: w, height: h } : M.absoluteBox(currentDoc, node.id);
      if (!box) { continue; }
      const runnable = interactions.filter(i => i.trigger !== 'afterDelay');
      if (!runnable.length) { continue; }
      const spot = el('button', { type: 'button', class: `mf-proto-hotspot${isFrame ? ' mf-proto-hotspot--frame' : ''}`, 'aria-label': describe(node, runnable[0]), 'data-node': node.id });
      spot.style.setProperty('left', `${((box.x - absFrame.x) / w) * 100}%`);
      spot.style.setProperty('top', `${((box.y - absFrame.y) / h) * 100}%`);
      spot.style.setProperty('width', `${(box.width / w) * 100}%`);
      spot.style.setProperty('height', `${(box.height / h) * 100}%`);
      wireHotspot(spot, runnable, overlay);
      spots.append(spot);
    }
    layer.append(svg, spots);
    layer.addEventListener('click', e => {
      if (!e.target.closest('.mf-proto-hotspot')) { flash(true); }
    });
    return layer;
  }

  function describe(node, interaction) {
    const target = interaction.targetId ? frameOf(interaction.targetId)?.name : null;
    switch (interaction.action) {
      case 'navigate': return t('Js.Proto.GoTo', target ?? '');
      case 'overlay': return t('Js.Proto.OpenOverlay', target ?? '');
      case 'back': return t('Js.Proto.Back');
      case 'close': return t('Js.Proto.Close');
      case 'url': return t('Js.Proto.OpenLink', interaction.url);
      default: return node.name || '';
    }
  }

  function wireHotspot(spot, interactions, inOverlay) {
    const clicks = interactions.filter(i => i.trigger === 'click');
    const hovers = interactions.filter(i => i.trigger === 'hover');
    let hoverOverlay = null;
    spot.addEventListener('click', e => {
      e.stopPropagation();
      const list = clicks.length ? clicks : hovers;   // touch screens have no hover: a tap does it
      if (list.length) { perform(list[0], { inOverlay }); }
    });
    if (hovers.length) {
      spot.addEventListener('pointerenter', e => {
        if (e.pointerType === 'touch') { return; }
        const h = hovers[0];
        if (h.action === 'overlay') {
          hoverOverlay = openOverlay(h.targetId, { transition: h.transition, duration: h.duration, hover: true });
        } else {
          perform(h, { inOverlay });
        }
      });
      spot.addEventListener('pointerleave', e => {
        if (!hoverOverlay) { return; }
        const into = e.relatedTarget && hoverOverlay.element.contains(e.relatedTarget);
        if (into) {
          const leave = () => { closeOverlay(hoverOverlay); hoverOverlay = null; };
          hoverOverlay.element.addEventListener('pointerleave', leave, { once: true });
          return;
        }
        closeOverlay(hoverOverlay);
        hoverOverlay = null;
      });
    }
  }

  function perform(interaction, { inOverlay = false, overlay = null } = {}) {
    const transition = M.TRANSITIONS.includes(interaction.transition) ? interaction.transition : 'instant';
    const duration = M.clamp(Number(interaction.duration ?? 300) || 0, 0, M.LIMITS.duration);
    switch (interaction.action) {
      case 'navigate':
        if (inOverlay || overlays.length) { closeAllOverlays(); }
        go(interaction.targetId, { transition, duration });
        break;
      case 'back':
        if (inOverlay && overlays.length) { closeOverlay(overlay ?? overlays[overlays.length - 1]); } else { back(); }
        break;
      case 'overlay':
        openOverlay(interaction.targetId, { transition, duration });
        break;
      case 'close':
        if (overlays.length) { closeOverlay(overlay ?? overlays[overlays.length - 1]); }
        break;
      case 'url': {
        const url = String(interaction.url ?? '').trim();
        if (URL_PATTERN.test(url)) { window.open(url, '_blank', 'noopener,noreferrer'); }
        break;
      }
      default: break;
    }
  }

  // ---- showing a frame ----
  function sizeScreen() {
    const frame = frameOf(current);
    if (!frame) { return; }
    const f = fit(frame);
    screen.style.setProperty('width', `${f.width}px`);
    screen.style.setProperty('height', `${f.height}px`);
    root.classList.toggle('is-scrolling', f.scroll);
    const on = deviceOn();
    deviceBox.classList.toggle('is-device', on);
    deviceBtn.setAttribute('aria-pressed', String(on));
    const w = Number(frame.width) || 0;
    const radius = on ? (w <= 500 ? 44 : 22) * f.scale : 0;
    screen.style.setProperty('--mf-proto-radius', `${radius}px`);
    for (const o of overlays) { sizeOverlay(o); }
  }

  function layout() { sizeScreen(); }

  function animateIn(next, previous, kind, duration, reverse) {
    if (!previous || kind === 'instant' || duration <= 0 || typeof next.animate !== 'function') {
      previous?.remove();
      return Promise.resolve();
    }
    const d = reducedMotion() ? Math.min(duration, 120) : duration;
    const kindNow = reducedMotion() ? 'dissolve' : kind;
    const opts = { duration: d, easing: EASING, fill: 'both' };
    const anims = [];
    const move = { slideLeft: ['100%', '0'], slideRight: ['-100%', '0'], slideUp: ['0', '100%'], slideDown: ['0', '-100%'] };
    if (kindNow === 'dissolve') {
      if (reverse) {
        screen.insertBefore(next, previous);
        anims.push(previous.animate([{ opacity: 1 }, { opacity: 0 }], opts));
      } else {
        anims.push(next.animate([{ opacity: 0 }, { opacity: 1 }], opts));
      }
    } else if (kindNow === 'push') {
      const dir = reverse ? -1 : 1;
      anims.push(next.animate([{ transform: `translateX(${dir * 100}%)` }, { transform: 'translateX(0)' }], opts));
      anims.push(previous.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-dir * 100}%)` }], opts));
    } else if (move[kindNow]) {
      const [x, y] = move[kindNow];
      const from = `translate(${x === '0' ? '0' : x}, ${y === '0' ? '0' : y})`;
      if (reverse) {
        // the frame that came in slides out the way it came, the previous one is under it
        screen.insertBefore(next, previous);
        anims.push(previous.animate([{ transform: 'translate(0, 0)' }, { transform: from }], opts));
      } else {
        anims.push(next.animate([{ transform: from }, { transform: 'translate(0, 0)' }], opts));
      }
    }
    const done = Promise.all(anims.map(a => a.finished.catch(() => null))).then(() => {
      previous.remove();
      for (const a of anims) { try { a.cancel(); } catch { /* gone */ } }
    });
    return done;
  }

  function clearTimers(list = timers) {
    for (const id of list) { clearTimeout(id); }
    list.length = 0;
  }

  /**
   * The "after a delay" interactions of a frame: the timers of the frame shown, or of an overlay (`overlay`: they are cleared when it
   * closes, and run only while it is open).
   */
  function startTimers(frameId, overlay = null) {
    const frame = frameOf(frameId);
    if (!frame) { return; }
    const list = overlay ? overlay.timers : timers;
    for (const { interactions } of hotspotsOf(currentDoc, frame)) {
      for (const i of interactions) {
        if (i.trigger !== 'afterDelay') { continue; }
        const delay = M.clamp(Number(i.delay) || 0, 0, 600000);
        list.push(setTimeout(() => {
          if (destroyed) { return; }
          if (overlay ? overlays.includes(overlay) : current === frameId) { perform(i, { inOverlay: !!overlay, overlay }); }
        }, delay));
      }
    }
  }

  /** Shows a frame: { transition, duration, reverse, record (push the current frame on the back stack; default true) }. */
  function show(frameId, { transition = 'instant', duration = 300, reverse = false, record = true } = {}) {
    const frame = frameOf(frameId);
    if (!frame || frame.type !== 'frame') { return false; }
    if (record && current && current !== frameId) { history.push({ frameId: current, transition, duration }); }
    if (busy) { busy.finish(); }
    clearTimers();
    // a transition still running is finished: only the layer of the frame shown stays (in a reverse transition the leaving layer
    // lies on top of it, so the order of the elements does not tell which one is shown)
    for (const old of [...screen.querySelectorAll('.mf-proto-layer')]) { if (old !== currentLayer) { old.remove(); } }
    const previous = currentLayer && currentLayer.isConnected ? currentLayer : null;
    // a frame of another page: the player follows it there (its list, the counter, next and previous)
    const framePage = M.pageOf(currentDoc, frameId);
    if (framePage && framePage.id !== page?.id) {
      page = framePage;
      fillList();
    }
    current = frameId;
    sizeScreen();
    const next = buildLayer(frameId);
    currentLayer = next;
    screen.append(next);
    scroller.scrollTop = 0;
    const kind = previous ? transition : 'instant';
    const promise = animateIn(next, previous, kind, duration, reverse);
    const mine = { finish: () => { for (const a of [...screen.querySelectorAll('.mf-proto-layer')].flatMap(x => x.getAnimations?.() ?? [])) { try { a.finish(); } catch { /* gone */ } } } };
    busy = mine;
    // only this transition's end clears it (an earlier one ends later than a newer one starts)
    promise.then(() => { if (busy === mine) { busy = null; } });
    updateChrome();
    startTimers(frameId);
    if (opts.hints !== false) { setTimeout(() => flash(false), Math.max(80, duration)); }
    opts.onFrame?.(frameId, page?.id ?? null);
    return true;
  }

  function go(frameId, options = {}) {
    if (!M.isTopLevelFrame(currentDoc, frameId)) { return false; }
    return show(frameId, { ...options, record: options.record !== false });
  }

  function back() {
    if (overlays.length) { closeOverlay(overlays[overlays.length - 1]); return true; }
    const entry = history.pop();
    if (!entry) { return previous(); }
    return show(entry.frameId, { transition: entry.transition, duration: entry.duration, reverse: true, record: false });
  }

  function step(delta) {
    const list = frames();
    if (!list.length) { return false; }
    const at = list.findIndex(f => f.id === current);
    const target = list[at + delta];
    if (!target) { return false; }
    closeAllOverlays();
    return show(target.id, { transition: 'push', duration: 280, reverse: delta < 0, record: true });
  }
  const next = () => step(1);
  const previous = () => step(-1);

  function restart() {
    closeAllOverlays();
    history = [];
    // back to the page the presentation started on
    const home = M.findPage(currentDoc, homePageId);
    if (home && home.id !== page?.id) {
      page = home;
      fillList();
    }
    const start = opts.startFrameId && frames().some(f => f.id === opts.startFrameId) ? opts.startFrameId : startFrameOf(currentDoc, page);
    if (start) { show(start, { transition: 'dissolve', duration: 220, record: false }); }
    else { showEmpty(); }
  }

  function showEmpty() {
    current = null;
    currentLayer = null;
    clearTimers();
    screen.replaceChildren();
    empty.hidden = false;
    deviceBox.hidden = true;
    updateChrome();
  }

  // ---- overlays ----
  function sizeOverlay(o) {
    const frame = frameOf(o.frameId);
    if (!frame) { return; }
    const f = fit(frame, { overlay: true });
    o.box.style.setProperty('width', `${f.width}px`);
    o.box.style.setProperty('height', `${f.height}px`);
  }

  function openOverlay(frameId, { transition = 'dissolve', duration = 200, hover = false } = {}) {
    if (!M.isTopLevelFrame(currentDoc, frameId)) { return null; }
    const wrap = el('div', { class: `mf-proto-overlay${hover ? ' is-hover' : ''}`, role: 'dialog', 'aria-modal': hover ? null : 'true', 'aria-label': frameOf(frameId)?.name ?? '' });
    const backdrop = el('button', { type: 'button', class: 'mf-proto-overlay__backdrop', 'aria-label': t('Js.Proto.Close'), tabindex: '-1' });
    const box = el('div', { class: 'mf-proto-overlay__box' });
    const layer = buildLayer(frameId, { overlay: true });
    box.append(layer);
    wrap.append(backdrop, box);
    overlayHost.append(wrap);
    const o = { frameId, element: wrap, box, timers: [] };
    overlays.push(o);
    backdrop.addEventListener('click', () => closeOverlay(o));
    sizeOverlay(o);
    const d = reducedMotion() ? Math.min(duration, 120) : duration;
    if (typeof box.animate === 'function' && transition !== 'instant' && d > 0) {
      const move = { slideLeft: 'translateX(40px)', slideRight: 'translateX(-40px)', slideUp: 'translateY(40px)', slideDown: 'translateY(-40px)', push: 'translateX(40px)' }[transition];
      box.animate(move && !reducedMotion() ? [{ opacity: 0, transform: move }, { opacity: 1, transform: 'none' }] : [{ opacity: 0 }, { opacity: 1 }], { duration: d, easing: EASING });
      backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d, easing: EASING });
    }
    startTimers(frameId, o);
    if (!hover) { layer.querySelector('.mf-proto-hotspot')?.focus({ preventScroll: true }); }
    updateChrome();
    return o;
  }

  function closeOverlay(o) {
    const at = overlays.indexOf(o);
    if (at < 0) { return; }
    overlays.splice(at, 1);
    clearTimers(o.timers);
    const elx = o.element;
    if (typeof elx.animate === 'function' && !reducedMotion()) {
      elx.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: EASING }).finished.then(() => elx.remove(), () => elx.remove());
    } else {
      elx.remove();
    }
    updateChrome();
    root.focus({ preventScroll: true });
  }

  function closeAllOverlays() {
    for (const o of [...overlays]) { clearTimers(o.timers); o.element.remove(); }
    overlays = [];
  }

  // ---- hints ----
  let flashTimer = 0;
  function flash(strong) {
    clearTimeout(flashTimer);
    root.classList.remove('is-flashing', 'is-flashing-soft');
    // a reflow restarts the animation of the hints
    void root.offsetWidth;
    root.classList.add(strong ? 'is-flashing' : 'is-flashing-soft');
    flashTimer = setTimeout(() => root.classList.remove('is-flashing', 'is-flashing-soft'), strong ? 900 : 700);
  }

  // ---- the frame list and the bar ----
  let thumbs = false;
  function fillList() {
    listItems.replaceChildren();
    const start = startFrameOf(currentDoc, page);
    frames().forEach((f, i) => {
      const thumb = el('span', { class: 'mf-proto-list__thumb', 'aria-hidden': 'true' });
      const b = el('button', { type: 'button', class: 'mf-proto-list__item', 'data-frame': f.id },
        thumb,
        el('span', { class: 'mf-proto-list__text' },
          el('span', { class: 'mf-proto-list__num', text: String(i + 1) }),
          el('span', { class: 'mf-proto-list__name', text: f.name || t('Js.Core.Node.Frame') }),
          f.id === start ? el('span', { class: 'mf-proto-list__start', title: t('Js.Proto.Start') }, icon('play')) : null));
      b.addEventListener('click', () => {
        closeAllOverlays();
        show(f.id, { transition: 'dissolve', duration: 200, record: true });
        if (stage.getBoundingClientRect().width < 600) { setList(false); }
      });
      listItems.append(el('li', {}, b));
    });
    thumbs = false;
    if (listOpen) { fillThumbs(); }
  }

  function fillThumbs() {
    if (thumbs) { return; }
    thumbs = true;
    for (const b of listItems.querySelectorAll('[data-frame]')) {
      const holder = b.querySelector('.mf-proto-list__thumb');
      try {
        const svg = renderSvg(currentDoc, b.dataset.frame, { imageUrl, width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid meet' });
        if (svg) { holder.replaceChildren(svg); }
      } catch { /* a thumbnail is a nicety */ }
    }
  }

  function setList(open) {
    listOpen = !!open;
    root.classList.toggle('is-list-open', listOpen);
    listBtn.setAttribute('aria-pressed', String(listOpen));
    if (listOpen) { fillThumbs(); }
    requestAnimationFrame(layout);
  }

  function updateChrome() {
    const list = frames();
    const at = list.findIndex(f => f.id === current);
    const frame = frameOf(current);
    title.textContent = frame?.name ?? '';
    counter.textContent = at >= 0 ? t('Js.Proto.Counter', at + 1, list.length) : '';
    backBtn.disabled = !history.length && !overlays.length && at <= 0;
    prevBtn.disabled = at <= 0;
    nextBtn.disabled = at < 0 || at >= list.length - 1;
    restartBtn.disabled = !current;
    for (const b of listItems.querySelectorAll('[data-frame]')) {
      const on = b.dataset.frame === current;
      b.classList.toggle('is-current', on);
      if (on) { b.setAttribute('aria-current', 'true'); } else { b.removeAttribute('aria-current'); }
    }
    empty.hidden = !!current;
    deviceBox.hidden = !current;
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) { document.exitFullscreen?.(); } else { root.requestFullscreen?.().catch(() => null); }
  }

  // ---- keys and size ----
  function onKey(e) {
    if (destroyed || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) { return; }
    if (!root.isConnected || root.closest('[hidden]')) { return; }
    if (e.target?.closest?.('dialog[open], .mat-dialog')) { return; }
    switch (e.key) {
      case 'ArrowRight': case 'PageDown': e.preventDefault(); next(); break;
      case 'ArrowLeft': case 'PageUp': e.preventDefault(); back(); break;
      case 'Escape':
        if (overlays.length) { e.preventDefault(); closeOverlay(overlays[overlays.length - 1]); } else if (document.fullscreenElement) { /* the browser leaves */ } else { opts.onExit?.(); }
        break;
      case 'r': case 'R': e.preventDefault(); restart(); break;
      default: break;
    }
  }
  if (opts.keyboard !== false) { window.addEventListener('keydown', onKey); }
  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => layout()) : null;
  resizeObserver?.observe(stage);
  const onFullscreen = () => { fullBtn.replaceChildren(icon(document.fullscreenElement ? 'minimize' : 'maximize')); requestAnimationFrame(layout); };
  document.addEventListener('fullscreenchange', onFullscreen);

  setList(listOpen);
  fillList();
  const first = opts.startFrameId && M.isTopLevelFrame(doc, opts.startFrameId) && M.pageOf(doc, opts.startFrameId)?.id === page.id ? opts.startFrameId : startFrameOf(doc, page);
  if (first) { show(first, { record: false }); } else { showEmpty(); }
  requestAnimationFrame(() => { if (!destroyed) { layout(); root.focus({ preventScroll: true }); } });

  return {
    element: root,
    get current() { return current; },
    get canBack() { return history.length > 0 || overlays.length > 0; },
    go: (frameId, options = {}) => go(frameId, options),
    back,
    next,
    previous,
    restart,
    flash: () => flash(true),
    /** A new document (or page): the list is drawn again, the player stays on its frame when it still exists. */
    setDoc(nextDoc, pageId = page?.id) {
      currentDoc = nextDoc;
      page = M.findPage(nextDoc, pageId) ?? nextDoc.pages[0];
      homePageId = page.id;
      history = history.filter(h => M.isTopLevelFrame(nextDoc, h.frameId));
      closeAllOverlays();
      fillList();
      if (current && M.isTopLevelFrame(nextDoc, current) && M.pageOf(nextDoc, current)?.id === page.id) {
        show(current, { record: false });
      } else {
        history = [];
        restart();
      }
    },
    resize: layout,
    destroy() {
      destroyed = true;
      clearTimers();
      closeAllOverlays();
      clearTimeout(flashTimer);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFullscreen);
      resizeObserver?.disconnect();
      if (document.fullscreenElement === root) { document.exitFullscreen?.(); }
      root.remove();
    },
  };
}
