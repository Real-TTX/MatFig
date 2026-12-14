// The page of the link of a file (/s/{token}, docs/EDITOR.md "viewer.js"): the shared file read-only on a canvas (render.js in a
// viewport.js), the pages and their frames (and in Inspect the layers of a frame) at the side, and the modes the owner allows:
//   View       pan and zoom; a click on a frame zooms to it
//   Inspect    a click selects a layer (the deepest under the pointer), hovering another one shows the red distance lines; the panel
//              shows sizes, colours, typography, effects, code (CSS, HTML, React, tokens) and the assets to download (if allowed)
//   Prototype  the player (prototype.js)
//   Comments   pins on the canvas, a click places a new one; the thread panel (comments.js)
// On phones the frames are a drawer and the panel a bottom sheet. The state lives in the address (#mode=…&page=…&node=…).
import * as M from './model.js';
import { renderPage } from './render.js';
import { createViewport } from './viewport.js';
import { measure, renderInspectPanel, childrenOf, typeIcon, icon, frameOf } from './inspect.js';
import { t, formatNumber, language } from './texts.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MODES = ['view', 'inspect', 'prototype', 'comments'];
const TREE_LIMIT = 600;
const SIDE_KEY = 'matfig:viewer-side';

function readData() {
  try { return JSON.parse(document.getElementById('fig-view')?.textContent ?? 'null'); } catch { return null; }
}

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

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) { if (v !== null && v !== undefined) { node.setAttribute(k, String(v)); } }
  return node;
}

const isTyping = target => !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName ?? ''));
const narrow = () => matchMedia('(max-width: 759px)').matches;

/** The status bar of a phone takes the colour of the viewer's bar (the layout keeps the theme colour itself: data-theme-color="own"). */
function syncThemeColor() {
  const bar = document.querySelector('.mf-viewer-bar');
  if (!bar) { return; }
  const colour = getComputedStyle(bar).backgroundColor;
  for (const meta of document.querySelectorAll('meta[data-mf-theme-color]')) {
    meta.setAttribute('content', colour);
    meta.removeAttribute('media');
  }
}
document.documentElement.addEventListener('mat:theme', () => requestAnimationFrame(syncThemeColor));
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => requestAnimationFrame(syncThemeColor));

function start(root, data) {
  const doc = M.ensureDocument(data.doc);
  const token = String(data.token ?? '');
  const imageUrl = data.imageUrl ?? `/s/${token}/img/{id}`;
  const codeImageUrl = `${location.origin}${imageUrl}`;
  const allowed = { view: true, inspect: !!data.inspect, prototype: !!data.prototype, comments: !!data.comments };
  const antiforgery = document.querySelector('[data-page-token] input[name="__RequestVerificationToken"]')?.value ?? '';

  const q = s => root.querySelector(s);
  const stageHost = q('[data-viewer-stage]');
  const labelsHost = q('[data-viewer-labels]');
  const pinsHost = q('[data-viewer-pins]');
  const canvasHost = q('[data-viewer-canvas]');
  const panel = q('[data-viewer-panel]');
  const panelBody = q('[data-viewer-panel-body]');
  const sheetBtn = q('[data-viewer-sheet]');
  const protoHost = q('[data-viewer-proto]');
  const side = q('[data-viewer-side]');
  const sideToggle = q('[data-viewer-side-toggle]');
  const framesHost = q('[data-viewer-frames]');
  const pageSelect = q('[data-viewer-page]');
  const hintEl = q('[data-viewer-hint]');
  const zoomValue = q('[data-zoom-value]');
  const metaEl = q('[data-viewer-meta]');
  const scrim = q('[data-viewer-scrim]');
  const countBadge = q('[data-viewer-comment-count]');

  let pageId = null;
  let mode = 'view';
  let lastMode = 'view';
  let selection = null;
  let hover = null;
  let focusFrame = null;
  let player = null;
  let inspector = null;
  let comments = null;
  const expanded = new Set();
  const inspectBox = el('div', { class: 'mf-viewer-panel__inspect' });
  const commentsBox = el('div', { class: 'mf-viewer-panel__comments' });

  // ---- the canvas ----
  const vp = createViewport(stageHost, { touchPan: 'one', wheel: 'pan' });
  vp.svg.setAttribute('role', 'img');
  vp.svg.setAttribute('aria-label', data.name ?? '');
  let pageGroup = null;
  let redrawTimer = 0;

  const page = () => M.findPage(doc, pageId) ?? doc.pages[0];

  function drawPage() {
    const p = page();
    pageGroup = renderPage(doc, p, {
      imageUrl,
      onImageLoad: () => { clearTimeout(redrawTimer); redrawTimer = setTimeout(drawPage, 120); },
    });
    vp.content.replaceChildren(pageGroup);
    const bg = M.normalizeHex(p.background) ?? '#f5f5f5';
    canvasHost.style.setProperty('--mf-page-bg', bg);
    canvasHost.classList.toggle('is-dark-page', M.luminance(bg) < 0.3);
    drawLabels();
    drawOverlay();
  }

  // frame titles above the top-level frames (HTML: crisp at any zoom, clickable)
  function drawLabels() {
    labelsHost.replaceChildren();
    if (mode === 'prototype') { return; }
    for (const f of M.topLevelFrames(page())) {
      if (f.visible === false) { continue; }
      const b = el('button', { type: 'button', class: 'mf-viewer-label', 'data-id': f.id, tabindex: '-1', text: f.name || t('Js.Core.Node.Frame') });
      b.addEventListener('click', e => { e.stopPropagation(); onFrameClick(f.id); });
      b.addEventListener('pointerenter', () => setHover(f.id));
      b.addEventListener('pointerleave', () => setHover(null));
      labelsHost.append(b);
    }
    placeLabels();
  }

  function placeLabels() {
    for (const b of labelsHost.children) {
      const f = M.findNode(doc, b.dataset.id);
      if (!f) { continue; }
      const p = vp.docToLocal(Number(f.x) || 0, Number(f.y) || 0);
      const width = (Number(f.width) || 0) * vp.scale;
      b.hidden = width < 36;
      b.style.setProperty('transform', `translate(${Math.round(p.x)}px, ${Math.round(p.y - 22)}px)`);
      b.style.setProperty('max-width', `${Math.max(36, Math.floor(width))}px`);
      b.classList.toggle('is-active', b.dataset.id === focusFrame || (selection && frameOf(doc, selection)?.id === b.dataset.id) || hover === b.dataset.id);
    }
  }

  // ---- the overlay: outlines, the selection, the red lines ----
  const local = (x, y) => vp.docToLocal(x, y);

  function outline(id, cls) {
    const corners = M.absoluteCorners(doc, id);
    if (corners.length !== 4) { return; }
    const pts = corners.map(c => local(c.x, c.y)).map(p => `${round1(p.x)},${round1(p.y)}`).join(' ');
    vp.overlay.append(svgEl('polygon', { points: pts, class: `mf-viewer-ov ${cls}` }));
  }

  const round1 = v => Math.round(v * 10) / 10;

  function label(x, y, text, cls) {
    const g = svgEl('g', { class: `mf-viewer-ov-label ${cls}` });
    const w = Math.max(18, text.length * 6.6 + 10);
    const h = 18;
    const rect = svgEl('rect', { x: round1(x - w / 2), y: round1(y - h / 2), width: round1(w), height: h, rx: 4 });
    const tx = svgEl('text', { x: round1(x), y: round1(y + 4), 'text-anchor': 'middle' });
    tx.textContent = text;
    g.append(rect, tx);
    vp.overlay.append(g);
    return { w, h };
  }

  function sizeBadge(id) {
    const box = M.absoluteBox(doc, id);
    if (!box) { return; }
    const a = local(box.x, box.y);
    const b = local(box.x + box.width, box.y + box.height);
    const node = M.findNode(doc, id);
    const text = `${formatNumber(M.round(Number(node.width) || 0, 2), 2)} × ${formatNumber(M.round(Number(node.height) || 0, 2), 2)}`;
    const below = b.y + 16 < (vp.height || 0) - 8;
    label((a.x + b.x) / 2, below ? b.y + 14 : a.y - 14, text, 'is-size');
  }

  function drawMeasure(m) {
    const from = local(m.from.x, m.from.y);
    const to = local(m.to.x, m.to.y);
    for (const g of m.guides ?? []) {
      const p1 = local(g.from.x, g.from.y);
      const p2 = local(g.to.x, g.to.y);
      vp.overlay.append(svgEl('line', { x1: round1(p1.x), y1: round1(p1.y), x2: round1(p2.x), y2: round1(p2.y), class: 'mf-viewer-ov-guide' }));
    }
    vp.overlay.append(svgEl('line', { x1: round1(from.x), y1: round1(from.y), x2: round1(to.x), y2: round1(to.y), class: 'mf-viewer-ov-line' }));
    const tick = 4;
    for (const p of [from, to]) {
      vp.overlay.append(m.axis === 'x'
        ? svgEl('line', { x1: round1(p.x), y1: round1(p.y - tick), x2: round1(p.x), y2: round1(p.y + tick), class: 'mf-viewer-ov-line' })
        : svgEl('line', { x1: round1(p.x - tick), y1: round1(p.y), x2: round1(p.x + tick), y2: round1(p.y), class: 'mf-viewer-ov-line' }));
    }
    const text = formatNumber(m.distance, 2);
    const length = m.axis === 'x' ? Math.abs(to.x - from.x) : Math.abs(to.y - from.y);
    const mx = (from.x + to.x) / 2;
    const my = (from.y + to.y) / 2;
    const w = text.length * 6.6 + 10;
    // a short line gets its number beside it
    if (m.axis === 'x') { label(mx, length < w + 6 ? my - 14 : my, text, 'is-measure'); }
    else { label(length < 26 ? mx + w / 2 + 6 : mx, my, text, 'is-measure'); }
  }

  function drawOverlay() {
    vp.overlay.replaceChildren();
    if (mode === 'view' && hover) { outline(hover, 'is-hover'); }
    if (mode !== 'inspect') { return; }
    if (hover && hover !== selection) { outline(hover, selection ? 'is-target' : 'is-hover'); }
    if (selection && M.findNode(doc, selection)) {
      outline(selection, 'is-selected');
      if (hover && hover !== selection) {
        for (const m of measure(doc, selection, hover)) { drawMeasure(m); }
      } else {
        sizeBadge(selection);
      }
    }
  }

  // the viewport moved the content now (often inside its own animation frame): labels, lines and pins follow in the same frame, else
  // they trail the screens by one frame while the view glides; several view changes within one frame draw once more at most
  let frameQueued = 0;
  let lastViewDraw = -Infinity;
  function viewChanged() {
    frameQueued = 0;
    placeLabels();
    drawOverlay();
    comments?.layout();
    zoomValue.textContent = `${formatNumber(Math.round(vp.scale * 100), 0)} %`;
  }
  function onView() {
    const at = performance.now();
    if (at - lastViewDraw > 4) {
      lastViewDraw = at;
      if (frameQueued) { cancelAnimationFrame(frameQueued); }
      viewChanged();
    } else if (!frameQueued) {
      frameQueued = requestAnimationFrame(viewChanged);
    }
  }
  vp.on('view', onView);

  // the canvas gets narrower or wider (the panel opens, the side is hidden, the window changes): a view the person has not moved
  // since it was fitted is fitted again; otherwise what was in its middle stays there
  let canvasSize = null;
  let lastFit = null;            // () => the fit again, while the person has not panned or zoomed since
  const userMoved = () => { lastFit = null; };
  vp.on('panstart', userMoved);
  vp.on('gesture', userMoved);
  canvasHost.addEventListener('wheel', userMoved, { capture: true, passive: true });
  new ResizeObserver(() => {
    const r = canvasHost.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) { return; }   // hidden behind the prototype
    const changed = canvasSize && (Math.abs(r.width - canvasSize.w) > 0.5 || Math.abs(r.height - canvasSize.h) > 0.5);
    if (changed && lastFit) {
      canvasSize = { w: r.width, h: r.height };
      lastFit();
      return;
    }
    if (changed) {
      const cx = (canvasSize.w / 2 - vp.x) / vp.scale;
      const cy = (canvasSize.h / 2 - vp.y) / vp.scale;
      vp.setView({ x: r.width / 2 - cx * vp.scale, y: r.height / 2 - cy * vp.scale, scale: vp.scale });
    }
    canvasSize = { w: r.width, h: r.height };
  }).observe(canvasHost);

  // ---- hit testing ----
  // By geometry, top-most first, as design tools do: a frame is hit anywhere inside its bounds (also where it has no fill), a
  // clipping frame hides what lies outside it, a group only through its children, an ellipse by its outline, a line within a few
  // pixels; the deepest layer under the point wins. The document never changes here: the children of instances are kept.
  const instanceChildren = new Map();
  const kidsOf = node => {
    if (node.type !== 'instance') { return node.children ?? []; }
    if (!instanceChildren.has(node.id)) { instanceChildren.set(node.id, childrenOf(doc, node)); }
    return instanceChildren.get(node.id);
  };

  function hitAt(x, y) {
    const tol = 3 / Math.max(vp.scale, 0.0001);
    const visit = (node, parentMatrix) => {
      if (!node || node.visible === false) { return null; }
      const m = M.multiply(parentMatrix, M.localMatrix(node));
      const p = M.applyMatrix(M.invert(m), x, y);
      const w = Number(node.width) || 0;
      const h = Number(node.height) || 0;
      const inside = p.x >= -tol && p.y >= -tol && p.x <= w + tol && p.y <= h + tol;
      const clips = node.type !== 'group' && (node.clipContent ?? node.type === 'frame');
      if (inside || !clips) {
        const kids = node.type === 'text' ? [] : kidsOf(node);
        for (let i = kids.length - 1; i >= 0; i--) {
          const hit = visit(kids[i], m);
          if (hit) { return hit; }
        }
      }
      if (!inside || node.type === 'group') { return null; }
      if (node.type === 'ellipse' && w > 0 && h > 0) {
        const dx = (p.x - w / 2) / (w / 2 + tol);
        const dy = (p.y - h / 2) / (h / 2 + tol);
        if (dx * dx + dy * dy > 1) { return null; }
      }
      return node.id;
    };
    const list = page().children ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const hit = visit(list[i], M.IDENTITY);
      if (hit) { return hit; }
    }
    return null;
  }

  const hitEvent = e => {
    if (e.target?.closest?.('.mf-comments-pin, .mf-comments-composer')) { return null; }
    const p = vp.screenToDoc(e.clientX, e.clientY);
    return hitAt(p.x, p.y);
  };

  const topLevelOf = id => M.pathTo(doc, id)[1]?.id ?? null;

  function setHover(id) {
    const next = id && mode === 'view' ? topLevelOf(id) : id;
    if (next === hover) { return; }
    hover = next;
    drawOverlay();
    placeLabels();
    for (const row of framesHost.querySelectorAll('[data-row]')) { row.classList.toggle('is-hover', row.dataset.row === hover); }
  }

  let down = null;
  stageHost.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, at: Date.now() }; });
  stageHost.addEventListener('pointermove', e => {
    if (vp.panning || e.buttons) { return; }
    if (e.pointerType === 'touch') { return; }
    if (mode === 'view' || mode === 'inspect') { setHover(hitEvent(e)); }
  });
  stageHost.addEventListener('pointerleave', () => setHover(null));
  stageHost.addEventListener('click', e => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { return; }
    const id = hitEvent(e);
    if (mode === 'inspect') {
      select(id);
    } else if (mode === 'view') {
      if (id) { onFrameClick(topLevelOf(id)); }
    } else if (mode === 'comments') {
      comments?.compose(vp.screenToDoc(e.clientX, e.clientY));
    }
  });
  stageHost.addEventListener('dblclick', e => {
    if (mode !== 'inspect') { return; }
    const id = hitEvent(e);
    if (id) { zoomTo(id); }
  });

  function onFrameClick(id) {
    if (!id) { return; }
    if (mode === 'inspect') { select(id); return; }
    focusFrame = id;
    zoomTo(id);
    drawSide();
    writeHash();
  }

  function zoomTo(id, { animate = true } = {}) {
    const box = M.absoluteBox(doc, id);
    if (!box) { return; }
    vp.zoomToFit(box, { padding: narrow() ? 24 : 72, maxScale: 8, animate });
    lastFit = () => { const b = M.absoluteBox(doc, id); if (b) { vp.zoomToFit(b, { padding: narrow() ? 24 : 72, maxScale: 8, animate: false }); } };
  }

  /** Brings a box into view without jumping: nothing when it is visible, else centred at this zoom, zoomed out only when it is too big. */
  function revealBox(box) {
    if (!box) { return; }
    const vis = vp.visibleBox();
    const margin = 24 / Math.max(vp.scale, 0.0001);
    const inside = box.x >= vis.x + margin && box.y >= vis.y + margin && box.x + box.width <= vis.x + vis.width - margin && box.y + box.height <= vis.y + vis.height - margin;
    if (inside) { return; }
    const fits = box.width <= vis.width - 2 * margin && box.height <= vis.height - 2 * margin;
    userMoved();
    if (fits) { vp.centerOn({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, { animate: true }); }
    else { vp.zoomToFit(box, { padding: narrow() ? 24 : 72, maxScale: vp.scale, animate: true }); }
  }

  function fitPage(animate = true) {
    const box = M.absoluteBox(doc, pageId);
    if (box && box.width + box.height > 0) {
      vp.zoomToFit(box, { padding: narrow() ? 24 : 64, maxScale: 2, animate });
      lastFit = () => fitPage(false);
    } else {
      vp.setView({ x: 40, y: 40, scale: 1 });
      lastFit = null;
    }
  }

  // ---- selection ----
  function select(id, { reveal = false } = {}) {
    const next = id && M.findNode(doc, id)?.type ? id : null;
    selection = next;
    if (next) {
      focusFrame = frameOf(doc, next)?.id ?? topLevelOf(next);
      for (const n of M.pathTo(doc, next)) { if (n.id) { expanded.add(n.id); } }
    }
    inspector?.update(doc, selection);
    drawSide();
    drawOverlay();
    placeLabels();
    writeHash();
    if (reveal && next) { revealBox(M.absoluteBox(doc, next)); }
    if (next && narrow() && mode === 'inspect') { setSheet(true); }
  }

  // ---- the side: pages, frames, layers ----
  function fillPages() {
    pageSelect.replaceChildren(...doc.pages.map(p => el('option', { value: p.id, text: p.name || t('Js.Viewer.Untitled') })));
    pageSelect.value = pageId;
    pageSelect.closest('.mf-viewer-side__head').hidden = doc.pages.length < 2;
  }
  pageSelect.addEventListener('change', () => setPage(pageSelect.value));

  function layerRow(node, depth, { top = false } = {}) {
    const kids = mode === 'inspect' ? childrenOf(doc, node).filter(c => c?.visible !== false) : [];
    const open = expanded.has(node.id);
    const row = el('div', { class: `mf-viewer-row${top ? ' mf-viewer-row--top' : ''}${node.id === selection ? ' is-selected' : ''}${node.id === focusFrame && mode !== 'inspect' ? ' is-selected' : ''}`, 'data-row': node.id });
    row.style.setProperty('--mf-depth', String(depth));
    if (kids.length && mode === 'inspect') {
      const chevron = el('button', { type: 'button', class: 'mf-viewer-row__toggle', 'aria-label': open ? t('Js.Viewer.Collapse') : t('Js.Viewer.Expand'), 'aria-expanded': String(open) }, icon(open ? 'chevron-down' : 'chevron-right'));
      chevron.addEventListener('click', e => {
        e.stopPropagation();
        if (expanded.has(node.id)) { expanded.delete(node.id); } else { expanded.add(node.id); }
        drawSide();
      });
      row.append(chevron);
    } else {
      row.append(el('span', { class: 'mf-viewer-row__toggle', 'aria-hidden': 'true' }));
    }
    const main = el('button', { type: 'button', class: 'mf-viewer-row__main', 'aria-current': node.id === selection ? 'true' : null },
      el('span', { class: 'mf-viewer-row__icon' }, icon(typeIcon(node.type, node))),
      el('span', { class: 'mf-viewer-row__name', text: node.name || M.typeName(node.type, node) }),
      top ? el('span', { class: 'mf-viewer-row__size', text: `${formatNumber(Math.round(Number(node.width) || 0), 0)} × ${formatNumber(Math.round(Number(node.height) || 0), 0)}` }) : null);
    main.addEventListener('click', () => {
      if (mode === 'inspect') { select(node.id, { reveal: true }); } else { onFrameClick(node.id); }
      if (narrow()) { setDrawer(false); }
    });
    main.addEventListener('pointerenter', () => setHover(node.id));
    main.addEventListener('pointerleave', () => setHover(null));
    row.append(main);
    return { row, kids, open };
  }

  function drawSide() {
    framesHost.replaceChildren();
    const p = page();
    const tops = (p.children ?? []).filter(n => n?.visible !== false);
    const frames = tops.filter(n => n.type === 'frame');
    const others = tops.filter(n => n.type !== 'frame');
    const list = el('div', { class: 'mf-viewer-tree', role: 'list' });
    let count = 0;
    const addTree = (node, depth) => {
      if (count++ > TREE_LIMIT) { return; }
      const { row, kids, open } = layerRow(node, depth, { top: depth === 0 });
      list.append(row);
      if (mode === 'inspect' && open) {
        for (const child of [...kids].reverse()) { addTree(child, depth + 1); }
      }
    };
    if (!tops.length) {
      framesHost.append(el('p', { class: 'mf-viewer-side__empty', text: t('Js.Viewer.EmptyPage') }));
      return;
    }
    // a page without frames (a page of components): its layers, without a heading of their own
    const total = frames.length || others.length;
    const head = el('h2', { class: 'mf-viewer-side__title' }, el('span', { text: mode === 'inspect' || !frames.length ? t('Js.Viewer.Layers') : t('Js.Viewer.Frames') }), el('span', { class: 'mf-viewer-side__count', text: String(total) }));
    framesHost.append(head);
    for (const f of frames) { addTree(f, 0); }
    if (others.length) {
      if (frames.length) { list.append(el('p', { class: 'mf-viewer-side__group', text: t('Js.Viewer.OtherLayers') })); }
      for (const n of others) { addTree(n, 0); }
    }
    if (count > TREE_LIMIT) { list.append(el('p', { class: 'mf-viewer-side__more', text: t('Js.Viewer.TooMany') })); }
    framesHost.append(list);
    framesHost.querySelector('.is-selected')?.scrollIntoView?.({ block: 'nearest' });
  }

  // ---- pages ----
  function setPage(id, { fit = true } = {}) {
    const next = M.findPage(doc, id) ?? doc.pages[0];
    pageId = next.id;
    selection = null;
    hover = null;
    focusFrame = null;
    pageSelect.value = pageId;
    drawPage();
    drawSide();
    inspector?.update(doc, null);
    comments?.setPage(pageId);
    if (player) { player.setDoc(doc, pageId); }
    if (fit) { requestAnimationFrame(() => fitPage(false)); }
    updateMeta();
    writeHash();
  }

  function updateMeta() {
    const frames = M.topLevelFrames(page()).length;
    const parts = [];
    if (data.updated) {
      try { parts.push(t('Js.Viewer.Updated', new Date(data.updated).toLocaleDateString(language(), { day: 'numeric', month: 'short', year: 'numeric' }))); } catch { /* no date */ }
    }
    if (frames) { parts.push(frames === 1 ? t('Js.Viewer.OneFrame') : t('Js.Viewer.FrameCount', frames)); }
    metaEl.textContent = parts.join(' · ');
  }

  // ---- modes ----
  const hints = {
    view: 'Js.Viewer.Hint.View',
    inspect: 'Js.Viewer.Hint.Inspect',
    comments: 'Js.Viewer.Hint.Comments',
  };
  let hintTimer = 0;
  function showHint(text) {
    clearTimeout(hintTimer);
    hintEl.textContent = text;
    hintEl.classList.toggle('is-shown', !!text);
    if (text) { hintTimer = setTimeout(() => hintEl.classList.remove('is-shown'), 5200); }
  }

  function mountInspector() {
    if (!inspector) {
      inspector = renderInspectPanel(inspectBox, doc, selection, {
        imageUrl,
        codeImageUrl,
        allowExport: !!data.export,
        fileName: data.name,
        hint: t('Js.Viewer.InspectHint'),
        onSelect: id => select(id, { reveal: true }),
      });
    } else {
      inspector.update(doc, selection);
    }
    panelBody.replaceChildren(inspectBox);
  }

  async function mountComments() {
    await ensureComments();
    panelBody.replaceChildren(commentsBox);
    comments.attach(pinsHost, { toLocal: (x, y) => vp.docToLocal(x, y) });
  }

  async function ensureComments() {
    if (comments || !allowed.comments) { return comments; }
    const mod = await import('./comments.js');
    comments = mod.createComments({
      panel: commentsBox,
      source: { token },
      antiforgery,
      canComment: true,
      doc,
      pageId,
      onPage: id => { if (id !== pageId) { setPage(id, { fit: false }); } },
      onFocus: (thread, point) => {
        if (point) {
          const vis = vp.visibleBox();
          const inside = point.x > vis.x + 40 && point.y > vis.y + 40 && point.x < vis.x + vis.width - 40 && point.y < vis.y + vis.height - 40;
          if (!inside) { userMoved(); vp.centerOn(point, { animate: true }); }
        }
        if (narrow()) { setSheet(true); }
      },
      onChange: threads => {
        const open = threads.filter(c => !c.resolvedDate).length;
        if (countBadge) { countBadge.textContent = String(open); countBadge.hidden = !open; }
      },
    });
    return comments;
  }

  async function setMode(next, { quiet = false } = {}) {
    if (!MODES.includes(next) || !allowed[next]) { next = 'view'; }
    if (next !== 'prototype') { lastMode = next; }
    const before = mode;
    mode = next;
    root.dataset.mode = next;
    for (const b of root.querySelectorAll('[data-mode-btn]')) { b.setAttribute('aria-pressed', String(b.dataset.modeBtn === next)); }
    vp.handTool = next === 'view';
    canvasHost.classList.toggle('is-commenting', next === 'comments');
    hover = null;

    // the prototype takes the whole stage
    if (next === 'prototype') {
      protoHost.hidden = false;
      const { createPlayer } = await import('./prototype.js');
      if (mode !== 'prototype') { return; }
      player?.destroy();
      const start = focusFrame && M.isTopLevelFrame(doc, focusFrame) ? focusFrame : (selection ? frameOf(doc, selection)?.id : null);
      player = createPlayer(protoHost, doc, {
        pageId,
        startFrameId: start ?? undefined,
        imageUrl,
        onFrame: (id, framePageId) => {
          // a navigate to a frame of another page: the viewer is on that page now (its picker, its comments, the address)
          if (framePageId && framePageId !== pageId && M.findPage(doc, framePageId)) {
            pageId = framePageId;
            pageSelect.value = pageId;
            selection = null;
            hover = null;
            drawPage();
            drawSide();
            comments?.setPage(pageId);
            updateMeta();
          }
          focusFrame = id;
          writeHash();
        },
        onExit: () => setMode(lastMode === 'prototype' ? 'view' : lastMode),
      });
    } else if (player) {
      player.destroy();
      player = null;
      protoHost.hidden = true;
      protoHost.replaceChildren();
    }

    const panelOn = next === 'inspect' || next === 'comments';
    panel.hidden = !panelOn;
    if (next === 'inspect') { mountInspector(); }
    if (next === 'comments') { await mountComments(); } else { comments?.detach(); }
    if (!panelOn) { panelBody.replaceChildren(); }
    setSheet(next === 'comments' || (next === 'inspect' && !!selection) || !narrow());

    drawSide();
    drawLabels();
    drawOverlay();
    writeHash();
    requestAnimationFrame(() => vp.resize());
    if (!quiet && before !== next && hints[next]) { showHint(t(hints[next])); }
    if (next !== 'inspect' && next !== 'comments') { setDrawer(false); }
  }

  root.querySelectorAll('[data-mode-btn]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.modeBtn)));

  // ---- the drawer (frames) and the sheet (panel) on phones ----
  // On a wide screen the side is a column that its button shows and hides (remembered); on a phone it is a drawer over the canvas.
  function syncSideButton() {
    const open = narrow() ? root.classList.contains('is-drawer-open') : !root.classList.contains('is-side-hidden');
    sideToggle?.setAttribute('aria-expanded', String(open));
  }
  function setDrawer(open) {
    root.classList.toggle('is-drawer-open', !!open && narrow());
    scrim.hidden = !open || !narrow();
    syncSideButton();
  }
  function setSideHidden(hidden) {
    root.classList.toggle('is-side-hidden', !!hidden);
    try { localStorage.setItem(SIDE_KEY, hidden ? 'hidden' : 'shown'); } catch { /* private mode */ }
    syncSideButton();
    requestAnimationFrame(() => { vp.resize(); onView(); });
  }
  try { root.classList.toggle('is-side-hidden', localStorage.getItem(SIDE_KEY) === 'hidden'); } catch { /* private mode */ }
  sideToggle?.addEventListener('click', () => {
    if (narrow()) { setDrawer(!root.classList.contains('is-drawer-open')); return; }
    setSideHidden(!root.classList.contains('is-side-hidden'));
  });
  scrim.addEventListener('click', () => setDrawer(false));

  function setSheet(open) {
    root.classList.toggle('is-sheet-collapsed', !open);
    sheetBtn.setAttribute('aria-expanded', String(!!open));
  }
  sheetBtn.addEventListener('click', () => setSheet(root.classList.contains('is-sheet-collapsed')));

  // ---- zoom buttons ----
  root.querySelectorAll('[data-zoom]').forEach(b => b.addEventListener('click', () => {
    const kind = b.dataset.zoom;
    if (kind === 'in') { userMoved(); vp.zoomBy(1.25, null, { animate: true }); }
    else if (kind === 'out') { userMoved(); vp.zoomBy(0.8, null, { animate: true }); }
    else if (selection && mode === 'inspect') { zoomTo(selection); }
    else { fitPage(); }
  }));

  // ---- pop-overs: downloads and settings ----
  function closePops(except = null) {
    for (const pop of root.querySelectorAll('.mf-viewer-pop')) {
      if (pop === except) { continue; }
      pop.querySelector('[data-pop-panel]').hidden = true;
      pop.querySelector('[data-pop-toggle]').setAttribute('aria-expanded', 'false');
    }
  }
  for (const pop of root.querySelectorAll('.mf-viewer-pop')) {
    const toggle = pop.querySelector('[data-pop-toggle]');
    const panelEl = pop.querySelector('[data-pop-panel]');
    toggle.addEventListener('click', e => {
      e.stopPropagation();
      const open = panelEl.hidden;
      closePops(pop);
      if (open && pop.hasAttribute('data-viewer-downloads')) { fillDownloads(panelEl); }
      panelEl.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) { panelEl.querySelector('button, a, input')?.focus({ preventScroll: true }); }
    });
    panelEl.addEventListener('click', e => e.stopPropagation());
  }
  document.addEventListener('click', () => closePops());

  function downloadButton(label, sub, run) {
    const b = el('button', { type: 'button', class: 'mf-viewer-pop__item', role: 'menuitem' }, icon('download'),
      el('span', { class: 'mf-viewer-pop__text' }, el('span', { text: label }), sub ? el('small', { text: sub }) : null));
    b.addEventListener('click', async () => {
      if (b.disabled) { return; }
      b.disabled = true;
      b.classList.add('is-busy');
      try {
        const ex = await import('./export.js');
        await run(ex);
        closePops();
      } catch (err) {
        console.error(err);
        globalThis.MatUi?.toast?.(t('Js.Export.Failed'), { tone: 'danger' });
      } finally {
        b.disabled = false;
        b.classList.remove('is-busy');
      }
    });
    return b;
  }

  function fillDownloads(panelEl) {
    panelEl.replaceChildren();
    const selected = selection ? M.findNode(doc, selection) : null;
    const frameId = selection ? frameOf(doc, selection)?.id : (focusFrame && M.isTopLevelFrame(doc, focusFrame) ? focusFrame : null);
    const frame = frameId ? M.findNode(doc, frameId) : null;
    const add = (title, ...items) => { panelEl.append(el('p', { class: 'mf-viewer-pop__title', text: title }), ...items); };
    if (selected && selected.id !== frameId) {
      add(selected.name || M.typeName(selected.type, selected),
        downloadButton(t('Js.Viewer.Download.Png2'), null, async ex => ex.downloadBlob(await ex.exportNode(doc, selected.id, { format: 'png', scale: 2, imageUrl }), ex.exportFileName(selected, { format: 'png', scale: 2 }))),
        downloadButton(t('Js.Viewer.Download.Svg'), null, async ex => ex.downloadBlob(await ex.exportNode(doc, selected.id, { format: 'svg', imageUrl }), ex.exportFileName(selected, { format: 'svg' }))));
    }
    if (frame) {
      add(frame.name || t('Js.Core.Node.Frame'),
        downloadButton(t('Js.Viewer.Download.Png2'), null, async ex => ex.downloadBlob(await ex.exportNode(doc, frame.id, { format: 'png', scale: 2, imageUrl }), ex.exportFileName(frame, { format: 'png', scale: 2 }))),
        downloadButton(t('Js.Viewer.Download.Jpg'), null, async ex => ex.downloadBlob(await ex.exportNode(doc, frame.id, { format: 'jpg', scale: 2, imageUrl }), ex.exportFileName(frame, { format: 'jpg', scale: 2 }))),
        downloadButton(t('Js.Viewer.Download.Svg'), null, async ex => ex.downloadBlob(await ex.exportNode(doc, frame.id, { format: 'svg', imageUrl }), ex.exportFileName(frame, { format: 'svg' }))));
      if (Array.isArray(frame.exports) && frame.exports.length) {
        panelEl.append(downloadButton(t('Js.Viewer.Download.Settings'), t('Js.Viewer.Download.SettingsCount', frame.exports.length), async ex => {
          const out = await ex.exportAll(doc, frame.id, { imageUrl });
          ex.downloadBlob(out.blob, out.name);
        }));
      }
    }
    const frames = M.topLevelFrames(page()).filter(f => f.visible !== false);
    if (frames.length) {
      add(page().name || t('Js.Viewer.Untitled'),
        downloadButton(t('Js.Viewer.Download.AllFrames'), frames.length === 1 ? t('Js.Viewer.OneFrame') : t('Js.Viewer.FrameCount', frames.length), async ex => {
          const out = await ex.exportFrames(doc, pageId, { format: 'png', scale: 2, imageUrl, name: `${data.name} - ${page().name}` });
          ex.downloadBlob(out.blob, out.name);
        }));
    }
    if (!panelEl.children.length) { panelEl.append(el('p', { class: 'mf-viewer-pop__title', text: t('Js.Viewer.Download.Nothing') })); }
  }

  // ---- the address ----
  function writeHash() {
    const params = new URLSearchParams();
    if (mode !== 'view') { params.set('mode', mode); }
    if (pageId && pageId !== doc.pages[0]?.id) { params.set('page', pageId); }
    if (selection && mode === 'inspect') { params.set('node', selection); }
    else if (focusFrame) { params.set('frame', focusFrame); }
    const hash = params.toString();
    const url = `${location.pathname}${location.search}${hash ? `#${hash}` : ''}`;
    if (url !== `${location.pathname}${location.search}${location.hash}`) { history.replaceState(null, '', url); }
  }

  function readHash() {
    const params = new URLSearchParams(location.hash.slice(1));
    return { mode: params.get('mode'), page: params.get('page'), node: params.get('node'), frame: params.get('frame') };
  }

  // an address with another #… opened in this tab (a link in a comment, an edited address): the viewer follows it
  window.addEventListener('hashchange', async () => {
    const w = readHash();
    const p = M.findPage(doc, w.page) ?? doc.pages[0];
    if (p.id !== pageId) { setPage(p.id); }
    const target = MODES.includes(w.mode) && allowed[w.mode] ? w.mode : 'view';
    const frameOk = w.frame && M.isTopLevelFrame(doc, w.frame) && M.pageOf(doc, w.frame)?.id === pageId;
    // the frame is known before the mode changes: the prototype starts on it
    if (frameOk) { focusFrame = w.frame; }
    if (target !== mode) { await setMode(target, { quiet: true }); }
    else if (frameOk && mode === 'prototype' && player && player.current !== w.frame) { player.go(w.frame); }
    if (w.node && mode === 'inspect' && M.findNode(doc, w.node)?.type && M.pageOf(doc, w.node)?.id === pageId) {
      select(w.node);
      zoomTo(frameOf(doc, w.node)?.id ?? w.node);
    } else if (frameOk) {
      focusFrame = w.frame;
      zoomTo(w.frame);
      drawSide();
    }
  });

  // ---- keys ----
  window.addEventListener('keydown', e => {
    if (e.defaultPrevented || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) { return; }
    if (e.target?.closest?.('dialog, .mf-comments-composer')) { return; }
    const key = e.key.toLowerCase();
    // the player has its own keys (arrows, Esc, R); the letters of the modes still switch
    if (mode === 'prototype' && !['v', 'i', 'c'].includes(key)) { return; }
    if (key === 'v') { setMode('view'); }
    else if (key === 'i' && allowed.inspect) { setMode('inspect'); }
    else if (key === 'p' && allowed.prototype) { setMode('prototype'); }
    else if (key === 'c' && allowed.comments) { setMode('comments'); }
    else if (e.key === 'Escape') {
      if (root.classList.contains('is-drawer-open')) { setDrawer(false); }
      else if (comments?.composing) { comments.cancelCompose(); }
      else if (selection) { select(null); }
      else { closePops(); }
      return;
    } else if (e.key === '+' || e.key === '=') { userMoved(); vp.zoomBy(1.25, null, { animate: true }); }
    else if (e.key === '-') { userMoved(); vp.zoomBy(0.8, null, { animate: true }); }
    else if (e.shiftKey && e.code === 'Digit1') { fitPage(); }
    else if (e.shiftKey && e.code === 'Digit2' && selection) { zoomTo(selection); }
    else { return; }
    e.preventDefault();
  });

  matchMedia('(max-width: 759px)').addEventListener?.('change', () => {
    setDrawer(false);
    requestAnimationFrame(() => { vp.resize(); onView(); });
  });

  // ---- start ----
  const wanted = readHash();
  const startPage = M.findPage(doc, wanted.page) ?? doc.pages.find(p => M.topLevelFrames(p).length) ?? doc.pages[0];
  pageId = startPage.id;
  fillPages();
  setPage(pageId, { fit: false });
  const nodeOk = wanted.node && M.findNode(doc, wanted.node)?.type && M.pageOf(doc, wanted.node)?.id === pageId;
  const frameOk = wanted.frame && M.isTopLevelFrame(doc, wanted.frame) && M.pageOf(doc, wanted.frame)?.id === pageId;
  // set before the mode: the prototype (#mode=prototype&frame=…) starts on that frame however soon its module arrives
  if (frameOk) { focusFrame = wanted.frame; }
  setMode(MODES.includes(wanted.mode) && allowed[wanted.mode] ? wanted.mode : 'view', { quiet: !!wanted.mode });
  requestAnimationFrame(() => {
    // a layer of a deep link is shown in its frame (the context), not filling the window
    if (nodeOk && mode === 'inspect') { select(wanted.node); zoomTo(frameOf(doc, wanted.node)?.id ?? wanted.node, { animate: false }); }
    else if (frameOk) { focusFrame = wanted.frame; zoomTo(wanted.frame, { animate: false }); drawSide(); }
    else { fitPage(false); }
    if (!wanted.mode) { showHint(t(hints.view)); }
  });
  updateMeta();
  syncSideButton();
  syncThemeColor();
  if (allowed.comments) { ensureComments(); }
}

// ---- the page ----
const root = document.querySelector('[data-viewer]');
const data = readData();
if (root && data?.doc) {
  try {
    start(root, data);
  } catch (err) {
    console.error(err);
    globalThis.MatUi?.toast?.(t('Js.Viewer.Failed'), { tone: 'danger' });
  }
}
