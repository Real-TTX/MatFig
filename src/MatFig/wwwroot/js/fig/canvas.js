// The editor's canvas (docs/EDITOR.md "canvas.js"): the current page drawn by render.js inside a viewport (viewport.js), drawn again
// node by node on every store change (a node that only moved gets a new transform); the overlay in screen pixels (frame titles,
// hover outline, the selection box with 8 handles and rotation zones, the size label, the marquee, smart guides with distance labels,
// equal spacing, Alt measuring lines, the drop target of a drag, the pen and the point editor, the pixel grid at high zoom);
// hit testing and the selection context; every tool; snapping; text editing in place; drops of pictures and components.
//
//   const canvas = createCanvas(host, store, { readonly, imageUrl, onStatus, onOpen, onContext, onComment });
//   canvas.setTool('rect');  canvas.zoomToFit();  canvas.placeImage(file);
//
// Helpers: canvas-geom.js (hit tests, resizing maths), canvas-snap.js (snapping), canvas-pen.js (path contours), canvas-text.js (the
// text editor), canvas-overlay.js (SVG drawing); the Alt measuring lines are inspect.js's measureBoxes (the Inspect panel draws the
// same). Styles: css/canvas.css (linked by the page, else added by createCanvas). Texts: Js.Canvas.* (JsCanvas.json).
import * as M from './model.js';
import { renderPage, renderNode, updatePage, nodeElement } from './render.js';
import { createViewport } from './viewport.js';
import { t, formatNumber } from './texts.js';
import { measureBoxes } from './inspect.js';
import * as G from './canvas-geom.js';
import * as S from './canvas-snap.js';
import * as P from './canvas-pen.js';
import { createTextEditor } from './canvas-text.js';
import { el, px, pill, measureLine, cross, polygon, textWidth, fitText, TITLE_FONT } from './canvas-overlay.js';

export const TOOLS = Object.freeze(['move', 'hand', 'frame', 'rect', 'ellipse', 'line', 'arrow', 'polygon', 'star', 'pen', 'text', 'image', 'comment']);
/** The drag-and-drop types the canvas takes besides files: a component id (assets panel) and an image ({ id, width, height, name }). */
export const COMPONENT_TYPE = 'application/x-matfig-component';
export const IMAGE_TYPE = 'application/x-matfig-image';

const READONLY_TOOLS = ['move', 'hand', 'comment'];
const DRAW_TOOLS = ['frame', 'rect', 'ellipse', 'line', 'arrow', 'polygon', 'star'];
const POINT_TYPES = ['path', 'polygon', 'star', 'ellipse'];
const SNAP_PX = 5;            // snapping reach in screen pixels
const MAX_IMAGE = 15 * 1024 * 1024;

const HINTS = {
  frame: 'Js.Canvas.Hint.Frame', rect: 'Js.Canvas.Hint.Shape', ellipse: 'Js.Canvas.Hint.Shape', polygon: 'Js.Canvas.Hint.Shape',
  star: 'Js.Canvas.Hint.Shape', line: 'Js.Canvas.Hint.Line', arrow: 'Js.Canvas.Hint.Line', pen: 'Js.Canvas.Hint.Pen',
  text: 'Js.Canvas.Hint.Text', comment: 'Js.Canvas.Hint.Comment', image: 'Js.Canvas.Hint.Image', hand: 'Js.Canvas.Hint.Hand',
};
const CURSORS = {
  frame: 'crosshair', rect: 'crosshair', ellipse: 'crosshair', line: 'crosshair', arrow: 'crosshair', polygon: 'crosshair',
  star: 'crosshair', pen: 'pen', text: 'text', comment: 'comment', image: 'copy',
};

const isTyping = node => !!node && (node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName ?? ''));
const fmt = v => formatNumber(M.round(Number(v) || 0, 2), 2);
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Links css/canvas.css (next to this module's folder) when the page does not link it yet. */
function ensureStylesheet() {
  if (typeof document === 'undefined' || document.querySelector('link[rel="stylesheet"][href*="/css/canvas.css"], link[data-mf-canvas-css]')) { return; }
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../../css/canvas.css', import.meta.url).href;
  link.setAttribute('data-mf-canvas-css', '');
  document.head.appendChild(link);
}

/**
 * The canvas of the editor. Options: readonly (select, hover, pan, comment), imageUrl (function id → url or "/img/{id}"), fileId
 * (default store.fileId), uploadUrl (default /live/files/{fileId}/images), imagesUrl (the list of the file's pictures, default
 * /live/files/{fileId}/images), antiforgery (default the page's __RequestVerificationToken), onStatus(text), onOpen(id) (a double
 * click on what cannot be entered or edited), onContext(event, id), onComment({ pageId, nodeId, x, y, frameX, frameY, clientX,
 * clientY }) (x/y page coordinates, frameX/frameY relative to the top-level frame nodeId), onImagePlaced({ id, imageId }) (a picture
 * was uploaded and placed), keyboard (false: the editor calls nudge/remove/enter/escape itself), grids (layout grids, default true),
 * pixelGrid (the pixel grid from 800 %, default true), snapping, pixelSnap (default true).
 */
export function createCanvas(host, store, opts = {}) {
  const readonly = !!(opts.readonly ?? store.readonly);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
  const imageUrl = opts.imageUrl ?? '/img/{id}';
  const fileId = opts.fileId ?? store.fileId ?? null;

  ensureStylesheet();
  host.classList.add('mf-canvas');
  if (typeof getComputedStyle === 'function' && getComputedStyle(host).position === 'static') { host.style.setProperty('position', 'relative'); }
  if (!host.hasAttribute('tabindex')) { host.setAttribute('tabindex', '-1'); }
  if (!host.hasAttribute('aria-label')) { host.setAttribute('aria-label', t('Js.Canvas.Label')); }
  if (readonly) { host.setAttribute('data-readonly', 'true'); }

  const vp = createViewport(host, { touchPan: 'two' });
  vp.svg.classList.add('mf-canvas__svg');
  vp.overlay.classList.add('mf-ov');

  // ---- state ----
  const listeners = new Map();
  let pageGroup = null;
  let renderedDoc = null;
  const backdropCache = new WeakMap();   // page object → ids of its layers with a background blur
  let renderedPageId = null;
  let showGrids = opts.grids !== false;
  let showPixelGrid = opts.pixelGrid !== false;
  let snapping = opts.snapping !== false;
  let pixelSnap = opts.pixelSnap !== false;
  let tool = 'move';
  let toolOptions = {};
  let action = null;          // the running pointer action: pending ({ pending, down, onClick, onDrag }) or a drag ({ update, end, cancel })
  let activePointer = null;
  let latest = null;          // the latest pointer info
  let moveRaf = 0;
  let hoverRaf = 0;
  let overlayRaf = 0;
  let lastViewDraw = -Infinity;  // when a view change drew the overlay last (performance.now)
  let renderRaf = 0;
  let pointerInside = false;
  let ownHover = false;
  let titleRects = [];
  let selGeom = null;         // the selection box as drawn: { corners (screen), info, ends? }
  let feedback = {};
  let measure = null;         // Alt: { id, box }
  let pen = null;             // { points, parentId, cursor, closeHover, closed }
  let pathEdit = null;        // { id, contours, selected: [{ contour, index }], hoverSeg, screen, drawMatrix }
  const marks = { hidden: new Set(), editing: null };
  let lastDown = null;
  let longPress = 0;
  let lastContextAt = -Infinity;
  let rename = null;          // the input of a frame title being renamed
  let fileInput = null;
  let pickerAt = null;
  let ghostCount = 0;
  const views = new Map();    // pageId → { x, y, scale }
  const mods = { shift: false, alt: false, mod: false };
  const unsubscribe = [];

  const emit = (name, payload) => {
    for (const fn of [...(listeners.get(name) ?? [])]) {
      try { fn(payload); } catch (err) { console.error(err); }
    }
  };
  const status = text => { opts.onStatus?.(text ?? ''); emit('status', { text: text ?? '' }); };
  const clearFeedback = () => { feedback = { guides: [], spacing: [], distances: [] }; };
  clearFeedback();

  // ---- helpers on the document ----

  const isLocked = (doc, id) => M.pathTo(doc, id).some(n => n.locked);
  const parentIdOf = (doc, id) => { const p = M.parentOf(doc, id); return p?.type ? p.id : null; };
  /** The nearest ancestor that is not a group (a frame, a component, or null for the page). */
  const homeOf = (doc, id) => {
    let p = M.parentOf(doc, id);
    while (p?.type === 'group') { p = M.parentOf(doc, p.id); }
    return p?.type ? p.id : null;
  };
  /** The stored, unlocked, top-most ids of a list (what a drag moves). */
  const movableIds = (doc, ids) => M.topMost(doc, (ids ?? []).filter(id => !M.isVirtualId(id) && M.findNode(doc, id)?.type && !isLocked(doc, id)));
  const detach = (d, node) => {
    const parent = M.parentOf(d, node.id);
    const at = parent?.children?.indexOf(node) ?? -1;
    if (at >= 0) { parent.children.splice(at, 1); }
  };
  const containerOf = (d, id) => (id ? M.findNode(d, id) : M.findPage(d, store.pageId));
  const tol = info => (info?.pointerType === 'touch' ? 10 : 4) / vp.scale;
  const antiforgery = () => opts.antiforgery ?? (typeof document !== 'undefined' ? document.querySelector('input[name="__RequestVerificationToken"]')?.value : '') ?? '';

  // ---- rendering ----

  const renderOpts = () => ({ imageUrl, grids: showGrids, onImageLoad: () => scheduleRender() });

  function applyBackground() {
    const bg = M.normalizeHex(store.page?.background) ?? M.DEFAULT_PAGE_BACKGROUND;
    host.style.setProperty('--mf-page-bg', bg);
    // titles, handles and the pixel grid need to read on a dark page too
    if (M.luminance(bg) < 0.3) { host.setAttribute('data-page-tone', 'dark'); } else { host.removeAttribute('data-page-tone'); }
  }

  function renderAll() {
    const page = store.page;
    const fresh = renderPage(store.doc, page, renderOpts());
    if (pageGroup?.parentNode) { pageGroup.replaceWith(fresh); } else { vp.content.prepend(fresh); }
    pageGroup = fresh;
    renderedDoc = store.doc;
    renderedPageId = page.id;
    applyBackground();
    applyMarks();
    scheduleOverlay();
  }

  function scheduleRender() {
    if (renderRaf) { return; }
    renderRaf = requestAnimationFrame(() => { renderRaf = 0; renderAll(); });
  }

  /** The ids of the layers of a page with a visible background blur (pages of the store's documents never change: kept per object). */
  function backdropIdsOf(page) {
    let ids = backdropCache.get(page);
    if (!ids) {
      ids = [];
      M.walk(page, node => {
        if (node !== page && M.visibleEffects(node.effects).some(fx => fx.type === 'backgroundBlur')) { ids.push(node.id); }
      });
      backdropCache.set(page, ids);
    }
    return ids;
  }

  /** True when two node objects differ only in x/y (a move: the element just gets a new transform). */
  function samePlaceAside(a, b) {
    for (const k in a) {
      if (k === 'x' || k === 'y') { continue; }
      if (!(k in b)) { return false; }
      if (a[k] !== b[k] && !M.deepEqual(a[k], b[k])) { return false; }
    }
    for (const k in b) { if (!(k in a)) { return false; } }
    return true;
  }

  function onChange(e) {
    const page = store.page;
    if (!pageGroup || renderedPageId !== page.id) { renderAll(); afterChange(); return; }
    // a background blur shows what lies under it where it is now: with one on the page nothing just moves (the blur and its region
    // follow), and the blurred layers are drawn again with every change, since what lies under them may have moved
    const backdrops = backdropIdsOf(page);
    const slow = backdrops.length ? [...backdrops] : [];
    for (const id of e.touched ?? []) {
      if (backdrops.length) { slow.push(id); continue; }
      if (id === page.id) { slow.push(id); continue; }
      const now = M.findNode(store.doc, id);
      const was = renderedDoc ? M.findNode(renderedDoc, id) : null;
      if (!now?.type || !was || now.type === 'instance' || M.pageOf(store.doc, id)?.id !== page.id) { slow.push(id); continue; }
      if (now === was) { continue; }
      if (samePlaceAside(was, now)) {
        const elx = nodeElement(pageGroup, id);
        if (elx) {
          const tr = M.transformAttr(now);
          if (tr) { elx.setAttribute('transform', tr); } else { elx.removeAttribute('transform'); }
          continue;
        }
      }
      slow.push(id);
    }
    if (slow.length || e.removed?.length || e.structure) {
      updatePage(pageGroup, store.doc, page, { touched: slow, removed: e.removed ?? [], structure: !!e.structure }, renderOpts());
    }
    renderedDoc = store.doc;
    applyBackground();
    applyMarks();
    afterChange();
  }

  function afterChange() {
    if (pathEdit && !(action && !action.pending && action.type === 'points')) {
      const node = store.find(pathEdit.id);
      if (!node || !POINT_TYPES.includes(node.type)) { exitPathEdit(); } else { reparsePath(); }
    }
    textEditor.sync();
    scheduleOverlay();
  }

  /** Classes on rendered elements: the text being edited (its glyphs hide under the editor), nodes dragged into an auto layout. */
  function applyMarks() {
    if (!pageGroup) { return; }
    for (const elx of pageGroup.querySelectorAll('.mf-drag-hidden, .mf-text-editing')) { elx.classList.remove('mf-drag-hidden', 'mf-text-editing'); }
    for (const id of marks.hidden) { nodeElement(pageGroup, id)?.classList.add('mf-drag-hidden'); }
    if (marks.editing) { nodeElement(pageGroup, marks.editing)?.classList.add('mf-text-editing'); }
  }

  // ---- the text editor ----

  const textEditor = createTextEditor({
    host, store, viewport: vp,
    onStart: id => {
      marks.editing = id;
      applyMarks();
      emit('editing', { kind: 'text', id });
      status(t('Js.Canvas.Hint.Editing'));
      scheduleOverlay();
    },
    onEnd: (id, { removed }) => {
      marks.editing = null;
      applyMarks();
      if (!removed && store.find(id)) { store.select([id]); }
      emit('editing', { kind: null, id });
      status(hintFor(tool));
      scheduleOverlay();
    },
    onChange: () => scheduleOverlay(),
  });

  // ---- coordinates ----

  const toScreen = (x, y) => vp.docToLocal(x, y);
  const mapPoint = p => vp.docToLocal(p.x, p.y);
  const boxCorners = b => [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height }];
  const screenCorners = (doc, id) => M.absoluteCorners(doc, id).map(mapPoint);

  function infoOf(e) {
    const r = vp.svg.getBoundingClientRect();
    const local = { x: e.clientX - r.left, y: e.clientY - r.top };
    return {
      client: { x: e.clientX, y: e.clientY }, local, doc: vp.localToDoc(local.x, local.y),
      shift: !!e.shiftKey, alt: !!e.altKey, mod: !!(isMac ? e.metaKey : e.ctrlKey), pointerType: e.pointerType || 'mouse',
    };
  }

  /** The pointer info again with the modifier keys as they are now (a key went down or up during a drag). */
  const withMods = info => (info ? { ...info, doc: vp.localToDoc(info.local.x, info.local.y), shift: mods.shift, alt: mods.alt, mod: mods.mod } : null);

  // ---- the selection ----

  function selectionInfo(doc = store.doc) {
    const ids = store.selection.filter(id => M.findNode(doc, id)?.type);
    if (!ids.length) { return null; }
    if (ids.length === 1) {
      const node = M.findNode(doc, ids[0]);
      const matrix = M.absoluteMatrix(doc, ids[0]);
      return { ids, node, matrix, corners: M.cornersOf(matrix, Number(node.width) || 0, Number(node.height) || 0), line: node.type === 'line' };
    }
    const box = M.selectionBox(doc, ids);
    return { ids, corners: boxCorners(box), box, multi: true };
  }

  const editable = info => !readonly && !!info && info.ids.every(id => !M.isVirtualId(id) && !isLocked(store.doc, id));

  function insideSelection(local) {
    return !!selGeom && selGeom.corners.length === 4 && G.insideQuad(selGeom.corners, local);
  }

  // ---- snapping targets ----

  /**
   * The snap targets inside a container (null = the page): its other children (on the page: those near the view), its box and its
   * layout grid; `extra` = more parents whose children count (the group a node is in). null when the container is rotated.
   */
  function snapTargets(doc, containerId, exclude, extra = []) {
    const container = containerId ? M.findNode(doc, containerId) : null;
    if (container && !G.isUpright(M.absoluteRotation(doc, container.id))) { return null; }
    const view = vp.visibleBox();
    const margin = Math.max(view.width, view.height) * 0.5;
    const area = { x: view.x - margin, y: view.y - margin, width: view.width + 2 * margin, height: view.height + 2 * margin };
    const boxes = [];
    const lists = [container ? container.children : store.page.children, ...extra.map(id => M.findNode(doc, id)?.children)];
    for (const list of lists) {
      for (const n of list ?? []) {
        if (!n || n.visible === false || exclude.has(n.id)) { continue; }
        const b = M.absoluteBox(doc, n.id);
        if (b && (container || M.boxesIntersect(b, area))) { boxes.push(b); }
      }
    }
    let parent = null;
    let lines = null;
    if (container?.type) {
      parent = M.absoluteBox(doc, container.id);
      if (container.grid?.length) { lines = S.gridLines(container.grid, parent); }
    }
    return S.buildTargets(boxes, { parent, lines });
  }

  const threshold = () => SNAP_PX / vp.scale;

  // ---- the overlay ----

  function scheduleOverlay() {
    if (overlayRaf) { return; }
    overlayRaf = requestAnimationFrame(drawOverlay);
  }

  function drawOverlay() {
    overlayRaf = 0;
    const root = vp.overlay;
    root.replaceChildren();
    if (!pageGroup) { return; }
    const doc = store.doc;
    if (showPixelGrid && vp.scale >= 8) { drawPixelGrid(root); }
    drawTitles(root, doc);
    drawHover(root, doc);
    drawSelection(root, doc);
    drawFeedback(root, doc);
    drawMeasure(root, doc);
    if (pen) { drawPen(root); }
    if (pathEdit) { drawPathEdit(root, doc); }
  }

  function drawPixelGrid(root) {
    const vb = vp.visibleBox();
    const w = vp.width;
    const h = vp.height;
    let d = '';
    for (let x = Math.ceil(vb.x); x <= vb.x + vb.width; x++) { d += `M${px(toScreen(x, 0).x)} 0V${px(h)}`; }
    for (let y = Math.ceil(vb.y); y <= vb.y + vb.height; y++) { d += `M0 ${px(toScreen(0, y).y)}H${px(w)}`; }
    if (d) { el('path', { d, class: 'mf-ov-pixelgrid' }, root); }
  }

  function drawTitles(root, doc) {
    titleRects = [];
    const g = el('g', { class: 'mf-ov-titles' }, root);
    // the screens and the components on the page carry their names (instances do not: they are content, not artboards)
    const screens = [];
    for (const n of store.page.children ?? []) {
      if (!n || n.visible === false || !G.isScreen(n)) { continue; }
      const c = screenCorners(doc, n.id);
      if (c.length === 4) { screens.push({ n, c }); }
    }
    // a title stops before the title of a screen that starts to its right on the same line (screens that touch or overlap)
    const room = (c, width) => {
      let space = width;
      if (Math.abs(c[1].y - c[0].y) > 0.5) { return space; }
      for (const o of screens) {
        const d = o.c[0].x - c[0].x;
        if (d > 0 && d < space && Math.abs(o.c[0].y - c[0].y) < 14 && Math.abs(o.c[1].y - o.c[0].y) <= 0.5) { space = d - 6; }
      }
      return space;
    };
    for (const { n, c } of screens) {
      const width = Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y);
      if (width < 16) { continue; }
      const angle = (Math.atan2(c[1].y - c[0].y, c[1].x - c[0].x) * 180) / Math.PI;
      const icon = n.type !== 'frame' ? 12 : 0;
      const text = fitText(n.name || M.typeName(n.type), Math.max(0, room(c, width) - icon - 2), TITLE_FONT);
      if (!text && !icon) { continue; }
      const selected = store.selection.includes(n.id);
      const hovered = store.hoverId === n.id;
      const cls = ['mf-ov-title', n.type !== 'frame' && 'is-component', selected && 'is-selected', hovered && 'is-hover'].filter(Boolean).join(' ');
      const tg = el('g', { class: cls, transform: `translate(${px(c[0].x)} ${px(c[0].y)}) rotate(${px(angle)})` }, g);
      if (n.type === 'component') { el('path', { d: 'M4 -14L7 -11L4 -8L1 -11Z', class: 'mf-ov-title__icon' }, tg); }
      const tx = el('text', { x: icon, y: -7 }, tg);
      tx.textContent = text;
      if (rename?.id === n.id) { tg.setAttribute('visibility', 'hidden'); }
      const tw = Math.min(width, icon + textWidth(text, TITLE_FONT) + 2);
      const r = (angle * Math.PI) / 180;
      const along = { x: Math.cos(r), y: Math.sin(r) };
      const up = { x: Math.sin(r), y: -Math.cos(r) };
      const at = (a, u) => ({ x: c[0].x + along.x * a + up.x * u, y: c[0].y + along.y * a + up.y * u });
      titleRects.push({ id: n.id, quad: [at(0, 20), at(tw + 4, 20), at(tw + 4, 1), at(0, 1)], angle, origin: c[0] });
    }
  }

  function drawHover(root, doc) {
    const id = store.hoverId;
    if (!id || store.selection.includes(id) || (action && !action.pending && action.hideHover) || textEditor.active) { return; }
    if (!M.findNode(doc, id)?.type) { return; }
    polygon(root, screenCorners(doc, id), 'mf-ov-hover');
  }

  function drawSelection(root, doc) {
    const info = selectionInfo(doc);
    selGeom = null;
    if (!info) { return; }
    const dragging = action && !action.pending;
    const moving = dragging && action.type === 'move';
    const g = el('g', { class: 'mf-ov-selection' }, root);
    if (info.multi) {
      for (const id of info.ids) { polygon(g, screenCorners(doc, id), 'mf-ov-outline is-thin'); }
    }
    const corners = info.corners.map(mapPoint);
    selGeom = { corners, info };
    if (!info.line) { polygon(g, corners, info.multi ? 'mf-ov-box' : 'mf-ov-outline'); }
    if (moving) { return; }
    const showHandles = editable(info) && !pen && !pathEdit && !textEditor.active && !(dragging && action.type === 'draw');
    if (info.line) {
      const ends = G.lineEnds(info.matrix, Number(info.node.width) || 0).map(mapPoint);
      el('line', { x1: px(ends[0].x), y1: px(ends[0].y), x2: px(ends[1].x), y2: px(ends[1].y), class: 'mf-ov-outline' }, g);
      selGeom.ends = ends;
      if (showHandles) {
        for (const p of ends) { el('circle', { cx: px(p.x), cy: px(p.y), r: 4.5, class: 'mf-ov-handle' }, g); }
      }
    } else if (showHandles) {
      const pos = G.handlePositions(corners);
      const angle = (Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x) * 180) / Math.PI;
      const w = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y);
      const h = Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y);
      const coarse = latest?.pointerType === 'touch';
      const size = coarse ? 10 : 8;
      for (const name of G.HANDLES) {
        if ((name === 'n' || name === 's') && w < 24) { continue; }
        if ((name === 'e' || name === 'w') && h < 24) { continue; }
        const p = pos[name];
        el('rect', {
          x: px(p.x - size / 2), y: px(p.y - size / 2), width: size, height: size, rx: 1.5, class: 'mf-ov-handle',
          transform: angle ? `rotate(${px(angle)} ${px(p.x)} ${px(p.y)})` : null,
        }, g);
      }
    }
    // the size (or the angle while rotating) under the box
    let text = feedback.label ?? null;
    if (!text) {
      if (info.multi) { text = `${fmt(info.box.width)} × ${fmt(info.box.height)}`; }
      else if (info.line) { text = fmt(info.node.width); }
      else { text = `${fmt(info.node.width)} × ${fmt(info.node.height)}`; }
    }
    // (not while Alt measures: its red labels take the place)
    if (text && !textEditor.active && !pathEdit && !measuring()) {
      const xs = corners.map(p => p.x);
      const ys = corners.map(p => p.y);
      pill(g, text, (Math.min(...xs) + Math.max(...xs)) / 2, Math.max(...ys) + 8, { cls: 'mf-ov-label--size', anchor: 'top' });
    }
  }

  function guideLine(parent, guide) {
    const a = guide.axis === 'x' ? toScreen(guide.v, guide.from) : toScreen(guide.from, guide.v);
    const b = guide.axis === 'x' ? toScreen(guide.v, guide.to) : toScreen(guide.to, guide.v);
    el('line', { x1: px(a.x), y1: px(a.y), x2: px(b.x), y2: px(b.y), class: 'mf-ov-guide' }, parent);
    for (const m of guide.marks ?? []) { const p = mapPoint(m); cross(parent, p.x, p.y); }
  }

  function drawFeedback(root, doc) {
    const g = el('g', { class: 'mf-ov-feedback' }, root);
    if (feedback.dropTarget && M.findNode(doc, feedback.dropTarget)?.type) {
      polygon(g, screenCorners(doc, feedback.dropTarget), 'mf-ov-drop');
    }
    if (feedback.slot) { polygon(g, boxCorners(feedback.slot).map(mapPoint), 'mf-ov-slot'); }
    for (const d of feedback.distances ?? []) { measureLine(g, mapPoint(d.from), mapPoint(d.to), fmt(d.distance), { cls: 'mf-ov-distance', labelCls: 'mf-ov-label--measure' }); }
    for (const s of feedback.spacing ?? []) {
      for (const seg of s.segments) { measureLine(g, mapPoint(seg.from), mapPoint(seg.to), fmt(seg.distance), { cls: 'mf-ov-spacing', labelCls: 'mf-ov-label--spacing' }); }
    }
    for (const guide of feedback.guides ?? []) { guideLine(g, guide); }
    if (feedback.marquee) { polygon(g, boxCorners(feedback.marquee).map(mapPoint), 'mf-ov-marquee'); }
    if (feedback.textBox) { polygon(g, boxCorners(feedback.textBox).map(mapPoint), 'mf-ov-textbox'); }
    if (feedback.drawLabel) {
      const p = mapPoint(feedback.drawLabel.at);
      pill(g, feedback.drawLabel.text, p.x, p.y + 14, { cls: 'mf-ov-label--size', anchor: 'top' });
    }
  }

  /** True while Alt shows the distances from the selection to the hovered node. */
  const measuring = () => !!measure && mods.alt && !(action && !action.pending) && store.selection.length > 0;

  function drawMeasure(root, doc) {
    if (!measuring()) { return; }
    const a = M.selectionBox(doc, store.selection);
    const b = measure.id ? M.absoluteBox(doc, measure.id) : measure.box;
    if (!a || !b) { return; }
    const g = el('g', { class: 'mf-ov-measuring' }, root);
    if (measure.id) { polygon(g, screenCorners(doc, measure.id), 'mf-ov-measure-target'); }
    for (const m of measureBoxes(a, b)) {
      for (const gd of m.guides ?? []) {
        const p = mapPoint(gd.from); const q = mapPoint(gd.to);
        el('line', { x1: px(p.x), y1: px(p.y), x2: px(q.x), y2: px(q.y), class: 'mf-ov-measure-guide' }, g);
      }
      measureLine(g, mapPoint(m.from), mapPoint(m.to), fmt(m.distance), { cls: 'mf-ov-measure', labelCls: 'mf-ov-label--measure' });
    }
  }

  function drawPen(root) {
    const g = el('g', { class: 'mf-ov-pen' }, root);
    const pts = pen.points;
    if (pts.length) {
      const screen = P.mapContours([{ points: pts, closed: false }], (x, y) => toScreen(x, y));
      el('path', { d: P.contoursToPath(screen), class: 'mf-ov-pen-path' }, g);
      const last = pts[pts.length - 1];
      const dragging = action && !action.pending && action.type === 'pen-handle';
      if (pen.cursor && !dragging) {
        const a = toScreen(last.x, last.y);
        const target = pen.closeHover ? pts[0] : pen.cursor;
        const b = toScreen(target.x, target.y);
        const c1 = last.out ? toScreen(last.out.x, last.out.y) : a;
        const c2 = pen.closeHover && pts[0].in ? toScreen(pts[0].in.x, pts[0].in.y) : b;
        el('path', { d: `M${px(a.x)} ${px(a.y)}C${px(c1.x)} ${px(c1.y)} ${px(c2.x)} ${px(c2.y)} ${px(b.x)} ${px(b.y)}`, class: 'mf-ov-pen-rubber' }, g);
      }
      for (const which of ['in', 'out']) {
        if (!last[which]) { continue; }
        const a = toScreen(last.x, last.y); const b = toScreen(last[which].x, last[which].y);
        el('line', { x1: px(a.x), y1: px(a.y), x2: px(b.x), y2: px(b.y), class: 'mf-ov-path-handle-line' }, g);
        el('circle', { cx: px(b.x), cy: px(b.y), r: 3.5, class: 'mf-ov-path-handle' }, g);
      }
      pts.forEach((p, i) => {
        const s = toScreen(p.x, p.y);
        const big = i === 0 && pen.closeHover;
        el('rect', { x: px(s.x - (big ? 5 : 3.5)), y: px(s.y - (big ? 5 : 3.5)), width: big ? 10 : 7, height: big ? 10 : 7, class: `mf-ov-anchor${i === pts.length - 1 ? ' is-selected' : ''}${big ? ' is-close' : ''}` }, g);
      });
    }
  }

  function drawPathEdit(root, doc) {
    const node = M.findNode(doc, pathEdit.id);
    if (!node) { return; }
    const A = pathEdit.drawMatrix ?? M.absoluteMatrix(doc, pathEdit.id);
    const map = (x, y) => { const p = M.applyMatrix(A, x, y); return toScreen(p.x, p.y); };
    const sc = P.mapContours(pathEdit.contours, map);
    const g = el('g', { class: 'mf-ov-points' }, root);
    el('path', { d: P.contoursToPath(sc), class: 'mf-ov-path-outline' }, g);
    const selected = new Set(pathEdit.selected.map(s => `${s.contour}:${s.index}`));
    const showHandles = new Set();
    for (const s of pathEdit.selected) {
      const c = sc[s.contour];
      if (!c) { continue; }
      const n = c.points.length;
      showHandles.add(`${s.contour}:${s.index}`);
      if (c.closed || s.index > 0) { showHandles.add(`${s.contour}:${(s.index - 1 + n) % n}`); }
      if (c.closed || s.index < n - 1) { showHandles.add(`${s.contour}:${(s.index + 1) % n}`); }
    }
    const screen = { anchors: [], handles: [] };
    sc.forEach((c, ci) => {
      c.points.forEach((p, i) => {
        if (!showHandles.has(`${ci}:${i}`)) { return; }
        for (const which of ['in', 'out']) {
          if (!p[which]) { continue; }
          el('line', { x1: px(p.x), y1: px(p.y), x2: px(p[which].x), y2: px(p[which].y), class: 'mf-ov-path-handle-line' }, g);
          el('circle', { cx: px(p[which].x), cy: px(p[which].y), r: 3.5, class: 'mf-ov-path-handle' }, g);
          screen.handles.push({ contour: ci, index: i, which, p: p[which] });
        }
      });
    });
    sc.forEach((c, ci) => {
      c.points.forEach((p, i) => {
        const on = selected.has(`${ci}:${i}`);
        el('rect', { x: px(p.x - 3.5), y: px(p.y - 3.5), width: 7, height: 7, class: `mf-ov-anchor${on ? ' is-selected' : ''}` }, g);
        screen.anchors.push({ contour: ci, index: i, p });
      });
    });
    if (pathEdit.hoverSeg) {
      const p = map(pathEdit.hoverSeg.point.x, pathEdit.hoverSeg.point.y);
      el('circle', { cx: px(p.x), cy: px(p.y), r: 3.5, class: 'mf-ov-path-insert' }, g);
    }
    pathEdit.screen = screen;
  }

  // ---- cursor ----

  function setCursor(name) {
    if (name) { host.setAttribute('data-cursor', name); } else { host.removeAttribute('data-cursor'); }
  }
  const toolCursor = () => CURSORS[tool] ?? '';
  const hintFor = name => {
    if (name === 'frame' && toolOptions.preset) {
      const preset = M.framePreset(toolOptions.preset);
      if (preset) { return t('Js.Canvas.Hint.FramePreset', M.presetName(preset)); }
    }
    return HINTS[name] ? t(HINTS[name]) : '';
  };

  // ---- handles, titles ----

  function handleAt(local, pointerType) {
    if (!selGeom || readonly || pen || pathEdit || textEditor.active || !editable(selGeom.info)) { return null; }
    const touch = pointerType === 'touch';
    const radius = touch ? 14 : 7;
    if (selGeom.info.line) {
      const ends = selGeom.ends ?? [];
      for (let i = 0; i < ends.length; i++) {
        if (Math.hypot(local.x - ends[i].x, local.y - ends[i].y) <= radius) { return { kind: 'line-end', which: i, cursor: 'crosshair' }; }
      }
      return null;
    }
    const c = selGeom.corners;
    const w = Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y);
    const h = Math.hypot(c[3].x - c[0].x, c[3].y - c[0].y);
    // a tiny box: its inside moves it
    if ((w < radius * 2.5 || h < radius * 2.5) && G.insideQuad(c, local)) { return null; }
    const hit = G.hitHandle(c, local, { radius, edge: touch ? 8 : 4, rotateZone: touch ? 22 : 16 });
    if (!hit) { return null; }
    hit.cursor = hit.kind === 'resize' ? G.resizeCursor(c, hit.handle) : `rotate-${G.rotateCursorStep(c, hit.handle)}`;
    return hit;
  }

  function titleAt(local) {
    for (let i = titleRects.length - 1; i >= 0; i--) {
      if (G.insideQuad(titleRects[i].quad, local)) { return titleRects[i]; }
    }
    return null;
  }

  // ---- hover ----

  function setHoverOwn(id) {
    if (id) { ownHover = true; store.setHover(id); } else if (ownHover) { ownHover = false; store.setHover(null); }
  }

  function scheduleHover() {
    if (hoverRaf) { return; }
    hoverRaf = requestAnimationFrame(() => { hoverRaf = 0; if (latest && !action) { updateHover(withMods(latest)); } });
  }

  function updateHover(info) {
    if (!pointerInside || !info) { return; }
    if (pen) {
      pen.cursor = penPoint(info);
      const first = pen.points[0];
      pen.closeHover = pen.points.length >= 2 && !!first && Math.hypot(toScreen(first.x, first.y).x - info.local.x, toScreen(first.x, first.y).y - info.local.y) <= 8;
      setCursor(pen.closeHover ? 'pen-close' : 'pen');
      scheduleOverlay();
      return;
    }
    if (pathEdit) {
      pathEdit.hoverSeg = null;
      const node = store.find(pathEdit.id);
      if (node) {
        const local = M.applyMatrix(M.invert(M.absoluteMatrix(store.doc, pathEdit.id)), info.doc.x, info.doc.y);
        const near = P.nearestOnContours(pathEdit.contours, local);
        const onAnchor = pathEdit.screen?.anchors.some(a => Math.hypot(a.p.x - info.local.x, a.p.y - info.local.y) <= 7);
        if (near && !onAnchor && near.distance * vp.scale <= 6) { pathEdit.hoverSeg = near; }
      }
      setCursor(pathEdit.hoverSeg ? 'pen-add' : '');
      scheduleOverlay();
      return;
    }
    if (tool !== 'move' || textEditor.active) {
      setHoverOwn(null);
      measure = null;
      setCursor(toolCursor());
      scheduleOverlay();
      return;
    }
    const h = handleAt(info.local, info.pointerType);
    const title = h ? null : titleAt(info.local);
    let id = title?.id ?? null;
    let screenId = null;
    if (!h && !title) {
      const path = G.hitTest(store.doc, store.page, info.doc, { tolerance: tol(info) });
      const target = G.resolveTarget(store.doc, path, { selection: store.selection, deep: info.mod });
      id = target.id;
      screenId = target.screenId ?? null;
    }
    setHoverOwn(h ? null : id);
    // the empty part of a screen selects nothing, but Alt measures to that screen
    measure = info.alt && store.selection.length ? measureTarget(id ?? screenId) : null;
    setCursor(h?.cursor ?? '');
    scheduleOverlay();
  }

  /** What Alt measures to: the hovered node, else the parent of the selection (or nothing on the page). */
  function measureTarget(id) {
    const doc = store.doc;
    if (id && !store.selection.includes(id) && !store.selection.some(s => M.isAncestor(doc, s, id))) { return { id }; }
    const parent = M.parentOf(doc, store.selection[0]);
    return parent?.type ? { id: parent.id } : null;
  }

  // ---- pointer events ----

  const pressAction = (down, { onClick = null, onDrag = null } = {}) => ({ pending: true, down, onClick, onDrag });

  /** True when this press is the second of a double click: soon after a click (not a drag) at the same place. */
  function isDouble(info) {
    const at = now();
    const touch = info.pointerType === 'touch';
    const double = !!lastDown?.click && at - lastDown.time < (touch ? 450 : 400)
      && Math.hypot(info.client.x - lastDown.x, info.client.y - lastDown.y) < (touch ? 24 : 6);
    lastDown = double ? null : { time: at, x: info.client.x, y: info.client.y, click: false };
    return double;
  }

  function focusHost() {
    const active = document.activeElement;
    if (active !== host && !(active && host.contains(active) && active !== textEditor.element)) {
      try { host.focus({ preventScroll: true }); } catch { /* old browsers */ }
    }
  }

  function onPointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') { return; }
    if (action) { return; }
    pointerInside = true;
    if (textEditor.active) { textEditor.close(); }
    if (rename) { finishRename(true); }
    focusHost();
    e.preventDefault();
    const info = infoOf(e);
    latest = info;
    const double = isDouble(info);
    activePointer = e.pointerId;
    try { host.setPointerCapture(e.pointerId); } catch { /* gone */ }
    if (info.pointerType === 'touch') { startLongPress(info); }
    switch (tool) {
      case 'move': moveToolDown(info, double); break;
      case 'pen': penDown(info, double); break;
      case 'text': textToolDown(info); break;
      case 'comment': action = pressAction(info, { onClick: commentClick }); break;
      case 'image': action = pressAction(info, { onClick: down => openPicker(down.doc) }); break;
      default:
        if (DRAW_TOOLS.includes(tool) && !readonly) {
          action = pressAction(info, { onClick: down => placeDefault(tool, down), onDrag: down => startDraw(tool, down) });
        }
        break;
    }
    scheduleOverlay();
  }

  function onPointerMove(e) {
    // the pointer may have been over the canvas before it existed (no pointerenter then)
    pointerInside = true;
    const info = infoOf(e);
    if (action && e.pointerId === activePointer) {
      latest = info;
      if (!moveRaf) { moveRaf = requestAnimationFrame(runMove); }
      return;
    }
    if (!action && e.pointerType !== 'touch' && !e.buttons) {
      latest = info;
      scheduleHover();
    }
  }

  function runMove() {
    moveRaf = 0;
    if (!action || !latest) { return; }
    if (action.pending) {
      const touch = latest.pointerType === 'touch';
      if (Math.hypot(latest.client.x - action.down.client.x, latest.client.y - action.down.client.y) < (touch ? 8 : 3)) { return; }
      cancelLongPress();
      const next = action.onDrag ? action.onDrag(action.down, latest) : null;
      action = next ?? null;
      if (!action) { return; }
      setHoverOwn(null);
    }
    action.update(latest);
    scheduleOverlay();
  }

  function onPointerUp(e) {
    if (e.pointerId !== activePointer) { return; }
    cancelLongPress();
    const info = infoOf(e);
    latest = info;
    if (moveRaf) { cancelAnimationFrame(moveRaf); runMove(); }
    const a = action;
    action = null;
    activePointer = null;
    try { host.releasePointerCapture(e.pointerId); } catch { /* gone */ }
    // only a press that stayed a click can start a double click
    if (lastDown && a?.pending) { lastDown.click = true; }
    if (a) {
      if (a.pending) { a.onClick?.(a.down, info); } else { a.end?.(info); }
    }
    clearFeedback();
    if (e.pointerType !== 'touch') { updateHover(withMods(info)); }
    scheduleOverlay();
  }

  function onPointerCancel(e) {
    if (e.pointerId !== activePointer) { return; }
    cancelAction();
  }

  function cancelAction() {
    cancelLongPress();
    if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
    const a = action;
    action = null;
    activePointer = null;
    if (a && !a.pending) { a.cancel?.(); }
    clearFeedback();
    scheduleOverlay();
  }

  function startLongPress(info) {
    cancelLongPress();
    longPress = setTimeout(() => {
      longPress = 0;
      if (!action?.pending) { return; }
      action = null;
      activePointer = null;
      const ev = { clientX: info.client.x, clientY: info.client.y, pointerType: 'touch', target: host, preventDefault() {}, stopPropagation() {} };
      openContext(info, ev);
    }, 550);
  }

  function cancelLongPress() {
    if (longPress) { clearTimeout(longPress); longPress = 0; }
  }

  function onContextMenu(e) {
    e.preventDefault();
    // a long press on glass already opened it (browsers send their own contextmenu after it)
    if (textEditor.active || action || now() - lastContextAt < 800) { return; }
    openContext(infoOf(e), e);
  }

  function openContext(info, ev) {
    lastContextAt = now();
    let id = null;
    if (pen) { finishPen(); }
    const title = titleAt(info.local);
    if (title) {
      id = title.id;
    } else {
      const path = G.hitTest(store.doc, store.page, info.doc, { tolerance: tol(info) });
      id = G.resolveTarget(store.doc, path, { selection: store.selection, deep: info.mod }).id;
      if (!id && insideSelection(info.local)) { id = store.selection[0] ?? null; }
    }
    if (id && !store.selection.includes(id)) { store.select([id]); }
    if (!id) { store.select([]); }
    opts.onContext?.(ev, id);
    emit('context', { event: ev, id, x: info.client.x, y: info.client.y });
  }

  // ---- the move tool ----

  function moveToolDown(info, double) {
    const doc = store.doc;
    if (pathEdit) {
      if (pathEditDown(info, double)) { return; }
      exitPathEdit();
    }
    const handle = handleAt(info.local, info.pointerType);
    if (handle) {
      // a double click on an edge of the selection (no drag) opens the node like a double click inside it
      const single = store.selection.length === 1 ? store.selection[0] : null;
      const onClick = double && single && handle.kind !== 'rotate' ? () => openSelected(single) : null;
      action = handle.kind === 'line-end'
        ? pressAction(info, { onClick, onDrag: down => startLineEnd(handle.which, down) })
        : pressAction(info, { onClick, onDrag: down => (handle.kind === 'rotate' ? startRotate(down) : startResize(handle.handle, down)) });
      return;
    }
    const title = titleAt(info.local);
    if (title) {
      if (double && !readonly) { startRename(title.id); return; }
      nodePress(title.id, info);
      return;
    }
    const path = G.hitTest(doc, store.page, info.doc, { tolerance: tol(info) });
    const res = G.resolveTarget(doc, path, { selection: store.selection, deep: info.mod });
    if (double && res.id && doubleClick(path, res.id, info)) { return; }
    if (res.id) { nodePress(res.id, info); return; }
    if (!info.shift && insideSelection(info.local) && store.selection.length) {
      action = pressAction(info, { onClick: () => store.select([]), onDrag: down => startMove(down) });
      return;
    }
    action = pressAction(info, {
      onClick: () => { if (!info.shift) { store.select([]); } },
      onDrag: down => startMarquee(down, res.screenId ?? null),
    });
  }

  /** A press on a node: select it (Shift adds or, on release, removes), a drag moves the selection. */
  function nodePress(id, info) {
    const selected = store.selection.includes(id);
    if (info.shift) {
      if (!selected) { store.select([id], { add: true }); }
      action = pressAction(info, {
        onClick: () => { if (selected) { store.select([id], { toggle: true }); } },
        onDrag: down => startMove(down),
      });
      return;
    }
    if (!selected) { store.select([id]); }
    action = pressAction(info, {
      onClick: () => { if (selected && store.selection.length > 1) { store.select([id]); } },
      onDrag: down => startMove(down),
    });
  }

  /** A double click: into a container (the child under the pointer), a text to edit, a shape to its points, else onOpen. */
  function doubleClick(path, id, info) {
    const i = path.findIndex(n => n.id === id);
    const node = i >= 0 ? path[i] : store.find(id);
    if (!node) { return false; }
    if (M.isContainer(node)) {
      const child = path[i + 1];
      if (child) { store.select([child.id]); action = pressAction(info, { onDrag: down => startMove(down) }); return true; }
      return false;
    }
    // released where it was pressed: edit; dragged: the second press moves like the first
    if (node.type === 'text' && !readonly) {
      store.select([id]);
      action = pressAction(info, { onClick: () => editText(id), onDrag: down => startMove(down) });
      return true;
    }
    if (POINT_TYPES.includes(node.type) && !readonly && !M.isVirtualId(id) && !isLocked(store.doc, id)) {
      if (!store.selection.includes(id)) { store.select([id]); }
      action = pressAction(info, { onClick: () => editPath(id), onDrag: down => startMove(down) });
      return true;
    }
    if (!store.selection.includes(id)) { store.select([id]); }
    action = pressAction(info, { onClick: () => { opts.onOpen?.(id); emit('open', { id }); }, onDrag: down => startMove(down) });
    return true;
  }

  /** Opens a selected node as a double click does: a text to edit, a shape to its points, a container to its first child, else onOpen. */
  function openSelected(id) {
    const node = store.find(id);
    if (!node) { return; }
    if (node.type === 'text') { editText(id); return; }
    if (POINT_TYPES.includes(node.type) && !M.isVirtualId(id) && !isLocked(store.doc, id)) { editPath(id); return; }
    if (M.isContainer(node)) {
      const kids = G.childrenOf(store.doc, node).filter(c => c && c.visible !== false && !c.locked);
      if (kids.length) { store.select([kids[kids.length - 1].id]); return; }
    }
    opts.onOpen?.(id);
    emit('open', { id });
  }

  // ---- moving ----

  function startMove(down) {
    if (readonly) { return null; }
    const base = store.doc;
    const page = store.page;
    const ids = movableIds(base, store.selection);
    if (!ids.length) { return null; }
    const duplicate = down.alt;
    const label = duplicate ? t('Js.Core.Step.Duplicate') : t('Js.Core.Step.Move');
    store.begin(label);
    const items = ids.map(id => ({
      id, node: M.findNode(base, id), matrix: M.absoluteMatrix(base, id), parentId: parentIdOf(base, id), home: homeOf(base, id),
    }));
    const box0 = M.selectionBox(base, ids);
    const exclude = new Set();
    for (const it of items) { M.walk(it.node, n => { exclude.add(n.id); }); }
    const frameLike = items.some(it => it.node.type === 'frame' || it.node.type === 'component');
    const copies = duplicate ? items.map(it => M.cloneWithNewIds(it.node)) : null;
    const groups = [...new Set(items.filter(it => it.parentId && it.parentId !== it.home).map(it => it.parentId))];
    const cache = new Map();
    let ghost = null;
    let box = box0;
    const sharedHome = items.every(it => it.home === items[0].home) ? items[0].home : null;
    const accept = node => {
      for (const it of items) { if (G.subtreeWouldCycle(base, it.node, node.id)) { return false; } }
      // frames land in another frame only when they fit in it whole (screens are dragged around a lot)
      if (frameLike && !items.every(it => it.home === node.id)) { return S.containsBox(M.absoluteBox(base, node.id), box); }
      return true;
    };
    const targetsFor = id => {
      const key = id ?? '#page';
      if (!cache.has(key)) { cache.set(key, snapping ? snapTargets(base, id, exclude, id === sharedHome ? groups : []) : null); }
      return cache.get(key);
    };
    const hideGhost = () => { ghost?.setAttribute('display', 'none'); };
    const finish = () => {
      ghost?.remove();
      ghost = null;
      marks.hidden.clear();
      applyMarks();
    };
    return {
      type: 'move', hideHover: true,
      update(cur) {
        let dx = cur.doc.x - down.doc.x;
        let dy = cur.doc.y - down.doc.y;
        const axes = { x: true, y: true };
        if (cur.shift) { if (Math.abs(dx) >= Math.abs(dy)) { dy = 0; axes.y = false; } else { dx = 0; axes.x = false; } }
        box = S.moveBox(box0, dx, dy);
        const keep = cur.mod;   // Ctrl/Cmd: nothing changes its frame
        const target = keep ? null : G.containerAt(base, page, cur.doc, { exclude, accept });
        const targetId = target?.id ?? null;
        const destOf = it => (keep || targetId === it.home ? it.parentId : targetId);
        const flow = !keep && target && M.isAutoLayout(target) && items.every(it => destOf(it) === targetId) ? target : null;
        feedback = { guides: [], spacing: [], distances: [] };
        if (flow) {
          // into the flow of an auto layout frame: the others make room, a ghost follows the pointer
          const q = M.toLocal(base, flow.id, cur.doc.x, cur.doc.y);
          const { index, flow: list } = G.autoLayoutIndex(flow, q, exclude);
          const movedIds = copies ? copies.map(c => c.id) : items.map(it => it.id);
          marks.hidden = new Set(movedIds);
          store.preview(d => {
            const f = M.findNode(d, flow.id);
            const nodes = items.map((it, i) => (copies ? M.clone(copies[i]) : M.findNode(d, it.id)));
            if (!copies) { nodes.forEach(n => detach(d, n)); }
            const anchor = list[index] ? f.children.findIndex(c => c.id === list[index].id) : -1;
            f.children.splice(anchor >= 0 ? anchor : f.children.length, 0, ...nodes);
            nodes.forEach((n, i) => { M.placeAbsolute(d, n, M.multiply(M.translation(dx, dy), items[i].matrix), f.id); });
          });
          if (!ghost) { ghost = makeGhost(base, items); }
          ghost.setAttribute('transform', `translate(${px(dx)} ${px(dy)})`);
          ghost.removeAttribute('display');
          feedback.slot = M.selectionBox(store.doc, movedIds.filter(id => store.find(id)));
          feedback.dropTarget = flow.id;
          return;
        }
        hideGhost();
        if (marks.hidden.size) { marks.hidden.clear(); }
        const targets = targetsFor(keep ? sharedHome : targetId);
        if (targets) {
          const r = S.snapBox(box, targets, { threshold: threshold(), axes });
          dx += r.dx;
          dy += r.dy;
          if (pixelSnap) {
            if (!r.x && axes.x) { dx = Math.round(box0.x + dx) - box0.x; }
            if (!r.y && axes.y) { dy = Math.round(box0.y + dy) - box0.y; }
          }
          box = S.moveBox(box0, dx, dy);
          feedback.guides = S.alignmentGuides(box, targets);
          feedback.spacing = S.spacingHints(box, targets.boxes);
          feedback.distances = S.neighbourDistances(box, targets.boxes, targets.parent);
        } else if (pixelSnap && G.isUpright(M.matrixRotation(items[0].matrix))) {
          if (axes.x) { dx = Math.round(box0.x + dx) - box0.x; }
          if (axes.y) { dy = Math.round(box0.y + dy) - box0.y; }
        }
        if (!keep && targetId && items.some(it => destOf(it) !== it.parentId)) { feedback.dropTarget = targetId; }
        const scope = items.flatMap(it => [it.id, it.parentId, destOf(it)]);
        store.preview(d => {
          items.forEach((it, i) => {
            const dest = destOf(it);
            let node;
            if (copies) {
              node = M.clone(copies[i]);
              const parent = containerOf(d, dest);
              if (dest === it.parentId) {
                const at = parent.children.findIndex(c => c.id === it.id);
                parent.children.splice(at + 1, 0, node);
              } else {
                parent.children.push(node);
              }
            } else {
              node = M.findNode(d, it.id);
              if (dest !== it.parentId) {
                detach(d, node);
                containerOf(d, dest).children.push(node);
              }
            }
            M.placeAbsolute(d, node, M.multiply(M.translation(dx, dy), it.matrix), dest);
          });
        }, { scope });
      },
      end() {
        finish();
        store.commit(label);
        if (copies) { store.select(copies.map(c => c.id).filter(id => store.find(id))); }
      },
      cancel() {
        finish();
        store.cancel();
      },
    };
  }

  /** The moving nodes drawn on their own (from the document as the drag began), following the pointer over an auto layout frame. */
  function makeGhost(base, items) {
    const g = el('g', { class: 'mf-ghost', display: 'none' });
    for (const it of items) {
      const wrap = el('g', { transform: `matrix(${M.parentMatrix(base, it.id).map(v => px(v * 1000) / 1000).join(' ')})` }, g);
      wrap.appendChild(renderNode(base, it.node, { imageUrl, scope: `mfghost${++ghostCount}` }));
    }
    vp.content.appendChild(g);
    return g;
  }

  // ---- resizing, scaling, rotating ----

  function movingEdges(handle, alt, flipX, flipY) {
    const edges = G.handleEdges(handle, alt);
    const swap = list => list.map(k => (k === 'start' ? 'end' : 'start'));
    if (flipX && !alt) { edges.x = swap(edges.x); }
    if (flipY && !alt) { edges.y = swap(edges.y); }
    return edges;
  }

  /** Snaps the moving edges of a page box and puts the unsnapped ones on whole pixels (changes `abs`); returns the guides. */
  function snapEdges(abs, edges, targets, { keepRatio = false } = {}) {
    let s = { x: null, y: null, dx: 0, dy: 0 };
    if (targets && !keepRatio) {
      s = S.snapBox(abs, targets, { threshold: threshold(), edges, spacing: false });
      for (const axis of ['x', 'y']) {
        const m = s[axis];
        if (!m) { continue; }
        const d = axis === 'x' ? s.dx : s.dy;
        const pos = axis === 'x' ? 'x' : 'y';
        const len = axis === 'x' ? 'width' : 'height';
        if (edges[axis].length === 2) {
          if (m.kind === 'end') { abs[len] += 2 * d; abs[pos] -= d; } else { abs[pos] += d; abs[len] -= 2 * d; }
        } else if (m.kind === 'end') { abs[len] += d; } else { abs[pos] += d; abs[len] -= d; }
        if (abs[len] < 0) { abs[pos] += abs[len]; abs[len] = 0; }
      }
    }
    if (pixelSnap) {
      for (const axis of ['x', 'y']) {
        if (s[axis]) { continue; }
        const pos = axis === 'x' ? 'x' : 'y';
        const len = axis === 'x' ? 'width' : 'height';
        if (edges[axis].includes('start')) { const v = Math.round(abs[pos]); abs[len] += abs[pos] - v; abs[pos] = v; }
        if (edges[axis].includes('end')) { abs[len] = Math.round(abs[pos] + abs[len]) - abs[pos]; }
        if (abs[len] < 0) { abs[len] = 0; }
      }
    }
    return targets ? S.alignmentGuides(abs, targets, { edges }) : [];
  }

  const fillToFixed = (n, handle) => {
    const horizontal = /[ew]/.test(handle);
    const vertical = /[ns]/.test(handle);
    if (n.type === 'text') { return; }
    if (horizontal && n.sizing?.horizontal === 'fill') { n.sizing = { ...n.sizing, horizontal: 'fixed' }; }
    if (vertical && n.sizing?.vertical === 'fill') { n.sizing = { ...n.sizing, vertical: 'fixed' }; }
  };

  function startResize(handle, down) {
    if (readonly) { return null; }
    const base = store.doc;
    const info = selectionInfo(base);
    if (!editable(info)) { return null; }
    if (info.multi) { return startScale(handle, down, info); }
    const id = info.ids[0];
    const node = info.node;
    const A0 = info.matrix;
    const inv0 = M.invert(A0);
    const w0 = Number(node.width) || 0;
    const h0 = Number(node.height) || 0;
    const parentId = parentIdOf(base, id);
    const upright = G.isUpright(M.matrixRotation(A0));
    const exclude = new Set();
    M.walk(node, n => { exclude.add(n.id); });
    const home = homeOf(base, id);
    const targets = snapping && upright ? snapTargets(base, home, exclude, parentId !== home && parentId ? [parentId] : []) : null;
    const label = t('Js.Canvas.Step.Resize');
    let constraints = !down.mod;
    store.begin(label, { constraints });
    return {
      type: 'resize', hideHover: true,
      update(cur) {
        if (!cur.mod !== constraints) {
          // Ctrl/Cmd while resizing a frame: its children stay where they are
          constraints = !cur.mod;
          store.cancel();
          store.begin(label, { constraints });
        }
        const u = M.applyMatrix(inv0, cur.doc.x, cur.doc.y);
        const r = G.resizeLocal(w0, h0, handle, u, { keepRatio: cur.shift, fromCenter: cur.alt });
        if (upright) {
          const tl = M.applyMatrix(A0, r.x, r.y);
          const abs = { x: tl.x, y: tl.y, width: r.width, height: r.height };
          feedback.guides = snapEdges(abs, movingEdges(handle, cur.alt, r.flipX, r.flipY), targets, { keepRatio: cur.shift });
          const back = M.applyMatrix(inv0, abs.x, abs.y);
          r.x = back.x; r.y = back.y; r.width = abs.width; r.height = abs.height;
        } else if (pixelSnap) {
          const w = Math.round(r.width);
          const h = Math.round(r.height);
          if (/w/.test(handle) && !cur.alt) { r.x += r.width - w; }
          if (/n/.test(handle) && !cur.alt) { r.y += r.height - h; }
          r.width = w; r.height = h;
        }
        feedback.label = node.type === 'line' ? fmt(r.width) : `${fmt(r.width)} × ${fmt(r.height)}`;
        store.preview(d => {
          const n = M.findNode(d, id);
          if (!n) { return false; }
          fillToFixed(n, handle);
          n.width = M.round(r.width);
          n.height = n.type === 'line' ? 0 : M.round(r.height);
          if (n.type === 'path' && n.path?.d && (r.flipX || r.flipY)) {
            n.path = { ...n.path, d: M.scalePath(n.path.d, r.flipX ? -1 : 1, r.flipY ? -1 : 1, r.flipX ? n.path.w : 0, r.flipY ? n.path.h : 0) };
          }
          M.placeAbsolute(d, n, M.multiply(A0, M.translation(r.x, r.y)), parentId);
          return true;
        }, { scope: [id] });
      },
      end() { feedback.label = null; store.commit(label); },
      cancel() { feedback.label = null; store.cancel(); },
    };
  }

  function startScale(handle, down, info) {
    const base = store.doc;
    const ids = movableIds(base, info.ids);
    if (!ids.length) { return null; }
    const box0 = M.selectionBox(base, ids);
    const items = ids.map(id => {
      const n = M.findNode(base, id);
      return { id, matrix: M.absoluteMatrix(base, id), width: n.width, height: n.height, parentId: parentIdOf(base, id), type: n.type };
    });
    const exclude = new Set();
    for (const id of ids) { M.walk(M.findNode(base, id), n => { exclude.add(n.id); }); }
    const homes = new Set(ids.map(id => homeOf(base, id)));
    const targets = snapping && homes.size === 1 ? snapTargets(base, [...homes][0], exclude) : null;
    const label = t('Js.Canvas.Step.Resize');
    store.begin(label, { constraints: !down.mod });
    return {
      type: 'resize', hideHover: true,
      update(cur) {
        const u = { x: cur.doc.x - box0.x, y: cur.doc.y - box0.y };
        const r = G.resizeLocal(box0.width, box0.height, handle, u, { keepRatio: cur.shift, fromCenter: cur.alt });
        const abs = { x: box0.x + r.x, y: box0.y + r.y, width: r.width, height: r.height };
        feedback.guides = snapEdges(abs, movingEdges(handle, cur.alt, r.flipX, r.flipY), targets, { keepRatio: cur.shift });
        feedback.label = `${fmt(abs.width)} × ${fmt(abs.height)}`;
        const result = G.scaleNodes(items, box0, abs, { flipX: r.flipX, flipY: r.flipY });
        store.preview(d => {
          result.forEach((res, i) => {
            const n = M.findNode(d, res.id);
            if (!n) { return; }
            fillToFixed(n, handle);
            n.width = M.round(res.width);
            n.height = items[i].type === 'line' ? 0 : M.round(res.height);
            M.placeAbsolute(d, n, res.matrix, items[i].parentId);
          });
        }, { scope: result.map(res => res.id) });
      },
      end() { feedback.label = null; store.commit(label); },
      cancel() { feedback.label = null; store.cancel(); },
    };
  }

  function startRotate(down) {
    if (readonly) { return null; }
    const base = store.doc;
    const ids = movableIds(base, store.selection);
    if (!ids.length) { return null; }
    const items = ids.map(id => ({ id, matrix: M.absoluteMatrix(base, id), parentId: parentIdOf(base, id) }));
    const single = ids.length === 1 ? M.findNode(base, ids[0]) : null;
    const pivot = single
      ? M.applyMatrix(items[0].matrix, (Number(single.width) || 0) / 2, (Number(single.height) || 0) / 2)
      : (b => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 }))(M.selectionBox(base, ids));
    const a0 = G.angleAround(pivot, down.doc);
    const rot0 = single ? M.matrixRotation(items[0].matrix) : 0;
    const label = t('Js.Canvas.Step.Rotate');
    store.begin(label);
    return {
      type: 'rotate', hideHover: true,
      update(cur) {
        let delta = G.angleAround(pivot, cur.doc) - a0;
        if (cur.shift) { delta = single ? G.snapDegrees(rot0 + delta, 15) - rot0 : G.snapDegrees(delta, 15); }
        feedback.label = `${fmt(M.normalizeRotation(single ? rot0 + delta : delta))}°`;
        store.preview(d => {
          for (const it of items) {
            const n = M.findNode(d, it.id);
            if (n) { M.placeAbsolute(d, n, G.rotateMatrixAround(it.matrix, delta, pivot), it.parentId); }
          }
        }, { scope: items.map(it => it.id) });
      },
      end() { feedback.label = null; store.commit(label); },
      cancel() { feedback.label = null; store.cancel(); },
    };
  }

  function startLineEnd(which, down) {
    if (readonly) { return null; }
    const base = store.doc;
    const info = selectionInfo(base);
    if (!info?.line || !editable(info)) { return null; }
    const id = info.ids[0];
    const ends = G.lineEnds(info.matrix, Number(info.node.width) || 0);
    const fixed = ends[1 - which];
    const invP = M.invert(M.parentMatrix(base, id));
    const exclude = new Set([id]);
    const targets = snapping ? snapTargets(base, homeOf(base, id), exclude) : null;
    const label = t('Js.Canvas.Step.Resize');
    store.begin(label);
    return {
      type: 'line', hideHover: true,
      update(cur) {
        let p = cur.doc;
        feedback.guides = [];
        if (cur.shift) {
          p = P.snapAngle(fixed, p, 45);
        } else {
          if (targets) {
            const s = S.snapPoint(p, targets, { threshold: threshold() });
            p = { x: pixelSnap && !s.snapped.x ? Math.round(s.x) : s.x, y: pixelSnap && !s.snapped.y ? Math.round(s.y) : s.y };
            feedback.guides = S.alignmentGuides({ x: p.x, y: p.y, width: 0, height: 0 }, targets, { edges: { x: ['start'], y: ['start'] } });
          } else if (pixelSnap) {
            p = { x: Math.round(p.x), y: Math.round(p.y) };
          }
        }
        const a = M.applyMatrix(invP, ...(which === 0 ? [p.x, p.y] : [fixed.x, fixed.y]));
        const b = M.applyMatrix(invP, ...(which === 0 ? [fixed.x, fixed.y] : [p.x, p.y]));
        const geo = G.lineFromPoints(a, b);
        feedback.label = `${fmt(geo.width)} · ${fmt(geo.rotation)}°`;
        store.preview(d => {
          const n = M.findNode(d, id);
          if (!n) { return false; }
          n.x = M.round(geo.x); n.y = M.round(geo.y); n.width = M.round(geo.width); n.rotation = geo.rotation;
          return true;
        }, { scope: [id] });
      },
      end() { feedback.label = null; store.commit(label); },
      cancel() { feedback.label = null; store.cancel(); },
    };
  }

  // ---- the marquee ----

  function startMarquee(down, screenId) {
    const before = down.shift ? [...store.selection] : [];
    if (!down.shift) { store.select([]); }
    return {
      type: 'marquee', hideHover: true,
      update(cur) {
        const rect = {
          x: Math.min(down.doc.x, cur.doc.x), y: Math.min(down.doc.y, cur.doc.y),
          width: Math.abs(cur.doc.x - down.doc.x), height: Math.abs(cur.doc.y - down.doc.y),
        };
        feedback.marquee = rect;
        const ids = G.marqueeSelect(store.doc, store.page, rect, { screenId });
        store.select(down.shift ? [...new Set([...before, ...ids])] : ids);
      },
      end() { feedback.marquee = null; },
      cancel() { feedback.marquee = null; store.select(before); },
    };
  }

  // ---- drawing shapes, frames, lines, text boxes ----

  function newShape(kind, props) {
    const type = kind === 'arrow' ? 'line' : kind;
    const extra = {};
    if (kind === 'arrow') { extra.endCap = 'arrow'; }
    if (type === 'polygon') { extra.sides = toolOptions.sides ?? 3; }
    if (type === 'star') { extra.points = toolOptions.points ?? 5; extra.innerRatio = toolOptions.innerRatio ?? 0.382; }
    return M.newNode(type, { ...extra, ...props });
  }

  const shapeName = (doc, kind) => {
    const type = kind === 'arrow' ? 'line' : kind;
    return M.nextName(doc, M.typeName(type, kind === 'arrow' ? { endCap: 'arrow' } : null));
  };

  /** What drawing in a container needs: the container, its matrix, snap targets, a point snapper. */
  function drawingContext(down) {
    const base = store.doc;
    const parent = G.containerAt(base, store.page, down.doc);
    const parentId = parent?.id ?? null;
    const Pm = parent ? M.absoluteMatrix(base, parent.id) : [...M.IDENTITY];
    const invP = M.invert(Pm);
    const upright = G.isUpright(M.matrixRotation(Pm));
    const targets = snapping && upright ? snapTargets(base, parentId, new Set()) : null;
    const snapP = p => {
      if (targets) {
        const s = S.snapPoint(p, targets, { threshold: threshold() });
        return { x: pixelSnap && !s.snapped.x ? Math.round(s.x) : s.x, y: pixelSnap && !s.snapped.y ? Math.round(s.y) : s.y };
      }
      return pixelSnap && upright ? { x: Math.round(p.x), y: Math.round(p.y) } : { x: p.x, y: p.y };
    };
    return { base, parent, parentId, invP, targets, snapP };
  }

  function placeDefault(kind, down) {
    if (readonly) { return; }
    const ctx = drawingContext(down);
    const p = ctx.snapP(down.doc);
    let w = 100;
    let h = kind === 'line' || kind === 'arrow' ? 0 : 100;
    if (kind === 'frame' && toolOptions.preset) {
      const preset = M.framePreset(toolOptions.preset);
      if (preset) { w = preset.width; h = preset.height; }
    }
    const local = M.applyMatrix(ctx.invP, p.x, p.y);
    const id = M.newId();
    const name = shapeName(ctx.base, kind);
    store.apply(d => {
      const target = containerOf(d, ctx.parentId);
      if (!target?.children) { return false; }
      target.children.push(newShape(kind, { id, name, x: M.round(local.x), y: M.round(local.y), width: w, height: h }));
      return true;
    }, t('Js.Canvas.Step.Draw', M.typeName(kind === 'arrow' ? 'line' : kind, kind === 'arrow' ? { endCap: 'arrow' } : null)));
    if (store.find(id)) { store.select([id]); }
    if (!toolOptions.keep) { store.setTool('move'); }
  }

  function startDraw(kind, down) {
    if (readonly) { return null; }
    const ctx = drawingContext(down);
    const start = ctx.snapP(down.doc);
    const type = kind === 'arrow' ? 'line' : kind;
    const id = M.newId();
    const name = kind === 'text' ? '' : shapeName(ctx.base, kind);
    const label = t('Js.Canvas.Step.Draw', M.typeName(type, kind === 'arrow' ? { endCap: 'arrow' } : null));
    if (kind !== 'text') { store.begin(label); }
    let last = null;
    let abs = null;
    const write = (d, adopt) => {
      const target = containerOf(d, ctx.parentId);
      if (!target?.children || !last) { return false; }
      const node = newShape(kind, { id, name, ...last });
      if (adopt && type === 'frame' && last.width > 0 && last.height > 0 && !M.isAutoLayout(target)) {
        // drawn around existing objects: they move into the new frame and stay where they are
        const inside = target.children.filter(c => c.visible !== false && !c.locked && M.boxContainsBox(last, M.rotatedBounds(c)));
        const mats = inside.map(c => M.absoluteMatrix(d, c.id));
        for (const c of inside) { target.children.splice(target.children.indexOf(c), 1); }
        target.children.push(node);
        node.children = inside;
        inside.forEach((c, i) => { M.placeAbsolute(d, c, mats[i], node.id); });
        return true;
      }
      target.children.push(node);
      return true;
    };
    return {
      type: 'draw', hideHover: true,
      update(cur) {
        feedback.guides = [];
        if (type === 'line') {
          let p = cur.shift ? P.snapAngle(start, cur.doc, 45) : ctx.snapP(cur.doc);
          if (cur.shift && pixelSnap) { p = { x: M.round(p.x), y: M.round(p.y) }; }
          const a = M.applyMatrix(ctx.invP, start.x, start.y);
          const b = M.applyMatrix(ctx.invP, p.x, p.y);
          const geo = G.lineFromPoints(a, b);
          last = { x: M.round(geo.x), y: M.round(geo.y), width: M.round(geo.width), height: 0, rotation: geo.rotation };
          feedback.drawLabel = { text: fmt(geo.width), at: p };
          if (ctx.targets && !cur.shift) { feedback.guides = S.alignmentGuides({ x: p.x, y: p.y, width: 0, height: 0 }, ctx.targets, { edges: { x: ['start'], y: ['start'] } }); }
        } else {
          const p = ctx.snapP(cur.doc);
          let dx = p.x - start.x;
          let dy = p.y - start.y;
          if (cur.shift) {
            const s = Math.max(Math.abs(dx), Math.abs(dy));
            dx = s * (Math.sign(dx) || 1);
            dy = s * (Math.sign(dy) || 1);
          }
          const x0 = cur.alt ? start.x - dx : start.x;
          const y0 = cur.alt ? start.y - dy : start.y;
          const x1 = start.x + dx;
          const y1 = start.y + dy;
          const a = M.applyMatrix(ctx.invP, x0, y0);
          const b = M.applyMatrix(ctx.invP, x1, y1);
          last = { x: M.round(Math.min(a.x, b.x)), y: M.round(Math.min(a.y, b.y)), width: M.round(Math.abs(b.x - a.x)), height: M.round(Math.abs(b.y - a.y)) };
          abs = { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
          feedback.drawLabel = { text: `${fmt(last.width)} × ${fmt(last.height)}`, at: { x: abs.x + abs.width / 2, y: abs.y + abs.height } };
          if (ctx.targets) { feedback.guides = S.alignmentGuides({ x: p.x, y: p.y, width: 0, height: 0 }, ctx.targets, { edges: { x: ['start'], y: ['start'] } }); }
        }
        if (kind === 'text') { feedback.textBox = abs; return; }
        store.preview(d => write(d, false));
      },
      end() {
        feedback.drawLabel = null;
        if (kind === 'text') {
          feedback.textBox = null;
          if (abs) { createText({ x: abs.x, y: abs.y }, Math.max(8, abs.width), ctx); }
          return;
        }
        if (type === 'frame') { store.preview(d => write(d, true)); }
        store.commit(label);
        if (store.find(id)) { store.select([id]); }
        if (!toolOptions.keep) { store.setTool('move'); }
      },
      cancel() {
        feedback.drawLabel = null;
        feedback.textBox = null;
        if (kind !== 'text') { store.cancel(); }
      },
    };
  }

  // ---- text ----

  function textToolDown(info) {
    if (readonly) { return; }
    // a click on a text edits it
    const path = G.hitTest(store.doc, store.page, info.doc, { tolerance: tol(info) });
    const hit = path[path.length - 1];
    if (hit?.type === 'text' && !isLocked(store.doc, hit.id)) {
      action = pressAction(info, { onClick: () => { editText(hit.id); store.setTool('move'); } });
      return;
    }
    action = pressAction(info, {
      onClick: down => {
        const ctx = drawingContext(down);
        const style = M.textStyleOf({ text: toolOptions.text ?? {} });
        const p = ctx.snapP({ x: down.doc.x, y: down.doc.y - M.lineHeightPx(style) / 2 });
        createText(p, null, ctx);
      },
      onDrag: down => startDraw('text', down),
    });
  }

  function createText(at, width, ctx) {
    const style = { ...M.DEFAULT_TEXT_STYLE, ...(toolOptions.text ?? {}) };
    const local = M.applyMatrix(ctx.invP, at.x, at.y);
    const node = M.newNode('text', {
      name: M.typeName('text'), characters: '', text: style, fills: [M.solid(toolOptions.color ?? '#000000')],
      autoResize: width ? 'height' : 'width', width: width ? M.round(width) : 0, x: M.round(local.x), y: M.round(local.y),
    });
    const parent = containerOf(store.doc, ctx.parentId);
    const index = parent?.children?.length ?? 0;
    if (!toolOptions.keep) { store.setTool('move'); }
    if (textEditor.open(node.id, { create: { node, parentId: ctx.parentId, index }, select: 'end' })) {
      store.select([node.id]);
    }
  }

  /** Starts editing a text (a stored id or a text inside an instance). */
  function editText(id) {
    if (readonly) { return false; }
    const node = store.find(id);
    if (node?.type !== 'text' || (!M.isVirtualId(id) && isLocked(store.doc, id))) { return false; }
    if (pathEdit) { exitPathEdit(); }
    if (store.selection.length !== 1 || store.selection[0] !== id) { store.select([id]); }
    return textEditor.open(id);
  }

  // ---- the pen ----

  function penPoint(info) {
    let p = info.doc;
    const last = pen?.points[pen.points.length - 1];
    if (info.shift && last) { p = P.snapAngle(last, p, 45); }
    if (pixelSnap) { p = { x: Math.round(p.x), y: Math.round(p.y) }; }
    return p;
  }

  function penDown(info, double) {
    if (readonly) { return; }
    if (pathEdit) { exitPathEdit(); }
    if (!pen) {
      const parent = G.containerAt(store.doc, store.page, info.doc);
      pen = { points: [], parentId: parent?.id ?? null, cursor: null, closeHover: false, closed: false };
      store.select([]);
      emit('editing', { kind: 'pen' });
    }
    if (double && pen.points.length >= 2) { finishPen(); return; }
    const first = pen.points[0];
    const fs = first ? toScreen(first.x, first.y) : null;
    if (pen.points.length >= 2 && Math.hypot(fs.x - info.local.x, fs.y - info.local.y) <= (info.pointerType === 'touch' ? 16 : 8)) {
      action = pressAction(info, {
        onClick: () => { pen.closed = true; finishPen(); },
        onDrag: () => penHandleDrag(first, () => { pen.closed = true; finishPen(); }),
      });
      return;
    }
    const p = penPoint(info);
    const point = { x: p.x, y: p.y, in: null, out: null };
    pen.points.push(point);
    pen.cursor = p;
    action = pressAction(info, { onDrag: () => penHandleDrag(point, null) });
  }

  /** Dragging out the handles of a pen point: the out handle follows the pointer, the in handle mirrors it (Alt: only out). */
  function penHandleDrag(point, onEnd) {
    return {
      type: 'pen-handle',
      update(cur) {
        const q = cur.doc;
        point.out = { x: q.x, y: q.y };
        if (!cur.alt) { point.in = { x: 2 * point.x - q.x, y: 2 * point.y - q.y }; }
        if (Math.hypot(q.x - point.x, q.y - point.y) < 0.5) { point.out = null; point.in = null; }
      },
      end() { onEnd?.(); },
      cancel() { point.in = null; point.out = null; },
    };
  }

  /** Ends the pen: two points or more become a path node (closed when it ended on the first point). Returns its id or null. */
  function finishPen() {
    const p = pen;
    pen = null;
    emit('editing', { kind: null });
    scheduleOverlay();
    if (!p || p.points.length < 2) { return null; }
    const doc = store.doc;
    const parent = p.parentId ? M.findNode(doc, p.parentId) : null;
    const inv = parent ? M.invert(M.absoluteMatrix(doc, parent.id)) : [...M.IDENTITY];
    const local = P.mapContours([{ points: p.points, closed: p.closed }], (x, y) => M.applyMatrix(inv, x, y));
    const d = P.contoursToPath(local);
    if (!d) { return null; }
    const g = M.pathNodeGeometry(d);
    let id = null;
    store.apply(dd => {
      const target = containerOf(dd, parent?.id ?? null);
      if (!target?.children) { return false; }
      const node = M.newNode('path', {
        name: M.nextName(dd, M.typeName('path')), x: g.x, y: g.y, width: g.width, height: g.height, path: g.path,
        strokes: [M.solid(toolOptions.color ?? '#000000')], strokeWidth: toolOptions.strokeWidth ?? 1,
      });
      target.children.push(node);
      id = node.id;
      return true;
    }, t('Js.Canvas.Step.Pen'));
    if (id) { store.select([id]); }
    if (tool === 'pen' && !toolOptions.keep) { store.setTool('move'); }
    return id;
  }

  // ---- editing the points of a path ----

  const contoursOf = node => P.pathToContours(node.type === 'path' ? M.nodePathData(node) : M.shapePath(node));

  /** Starts editing the points of a path (polygons, stars and ellipses become paths on the first change). */
  function editPath(id) {
    if (readonly) { return false; }
    const node = store.find(id);
    if (!node || M.isVirtualId(id) || !POINT_TYPES.includes(node.type) || isLocked(store.doc, id)) { return false; }
    if (textEditor.active) { textEditor.close(); }
    if (pen) { finishPen(); }
    if (store.selection.length !== 1 || store.selection[0] !== id) { store.select([id]); }
    pathEdit = { id, contours: contoursOf(node), selected: [], hoverSeg: null, screen: null, drawMatrix: null };
    emit('editing', { kind: 'points', id });
    status(t('Js.Canvas.Hint.Points'));
    scheduleOverlay();
    return true;
  }

  function exitPathEdit() {
    if (!pathEdit) { return; }
    const id = pathEdit.id;
    pathEdit = null;
    emit('editing', { kind: null, id });
    status(hintFor(tool));
    scheduleOverlay();
  }

  function reparsePath() {
    const node = store.find(pathEdit.id);
    if (!node) { return; }
    const contours = contoursOf(node);
    const sameShape = contours.length === pathEdit.contours.length && contours.every((c, i) => c.points.length === pathEdit.contours[i].points.length);
    pathEdit.contours = contours;
    pathEdit.drawMatrix = null;
    if (!sameShape) { pathEdit.selected = []; }
  }

  /** Writes contours (node coordinates of the matrix A0) into the node: its box fits the points, a shape becomes a path. */
  function writeContours(d, id, contours, A0, parentId) {
    const n = M.findNode(d, id);
    const dd = P.contoursToPath(contours);
    if (!n || !dd) { return false; }
    const g = M.pathNodeGeometry(dd);
    if (n.type !== 'path') {
      n.type = 'path';
      for (const k of ['sides', 'points', 'innerRatio', 'cornerRadius', 'startCap', 'endCap']) { delete n[k]; }
    }
    n.path = g.path;
    n.width = g.width;
    n.height = g.height;
    M.placeAbsolute(d, n, M.multiply(A0, M.translation(g.x, g.y)), parentId);
    return true;
  }

  function applyContours(contours, label = t('Js.Canvas.Step.EditPoints')) {
    const id = pathEdit.id;
    const A0 = M.absoluteMatrix(store.doc, id);
    const parentId = parentIdOf(store.doc, id);
    store.apply(d => writeContours(d, id, contours, A0, parentId), label);
  }

  function pathEditDown(info, double) {
    const doc = store.doc;
    const node = store.find(pathEdit.id);
    if (!node) { return false; }
    const touch = info.pointerType === 'touch';
    const radius = touch ? 14 : 7;
    const scr = pathEdit.screen ?? { anchors: [], handles: [] };
    const near = p => Math.hypot(p.x - info.local.x, p.y - info.local.y) <= radius;
    for (const h of scr.handles) {
      if (near(h.p)) { action = pressAction(info, { onDrag: down => startHandleDrag(h, down) }); return true; }
    }
    for (let k = scr.anchors.length - 1; k >= 0; k--) {
      const a = scr.anchors[k];
      if (!near(a.p)) { continue; }
      const key = s => s.contour === a.contour && s.index === a.index;
      const was = pathEdit.selected.some(key);
      if (double) {
        const cs = P.cloneContours(pathEdit.contours);
        const c = cs[a.contour];
        const n = c.points.length;
        const prev = c.closed || a.index > 0 ? c.points[(a.index - 1 + n) % n] : null;
        const next = c.closed || a.index < n - 1 ? c.points[(a.index + 1) % n] : null;
        P.toggleSmooth(c.points[a.index], prev, next);
        applyContours(cs);
        pathEdit.selected = [{ contour: a.contour, index: a.index }];
        return true;
      }
      if (info.shift) {
        pathEdit.selected = was ? pathEdit.selected.filter(s => !key(s)) : [...pathEdit.selected, { contour: a.contour, index: a.index }];
      } else if (!was) {
        pathEdit.selected = [{ contour: a.contour, index: a.index }];
      }
      action = pressAction(info, {
        onClick: () => { if (!info.shift && was) { pathEdit.selected = [{ contour: a.contour, index: a.index }]; scheduleOverlay(); } },
        onDrag: down => startPointsDrag(down),
      });
      scheduleOverlay();
      return true;
    }
    const A = M.absoluteMatrix(doc, pathEdit.id);
    const local = M.applyMatrix(M.invert(A), info.doc.x, info.doc.y);
    const seg = P.nearestOnContours(pathEdit.contours, local);
    if (seg && seg.distance * vp.scale <= (touch ? 10 : 6)) {
      const cs = P.cloneContours(pathEdit.contours);
      const index = P.splitSegment(cs[seg.contour], seg.segment, seg.t);
      applyContours(cs);
      pathEdit.selected = [{ contour: seg.contour, index }];
      action = pressAction(info, { onDrag: down => startPointsDrag(down) });
      return true;
    }
    if (G.hitLeaf(node, local, tol(info))) {
      pathEdit.selected = [];
      scheduleOverlay();
      action = pressAction(info, {});
      return true;
    }
    return false;
  }

  function startPointsDrag(down) {
    if (!pathEdit?.selected.length) { return null; }
    const id = pathEdit.id;
    const base = store.doc;
    const A0 = M.absoluteMatrix(base, id);
    const inv0 = M.invert(A0);
    const parentId = parentIdOf(base, id);
    const contours0 = P.cloneContours(pathEdit.contours);
    const selected = [...pathEdit.selected];
    const start = M.applyMatrix(inv0, down.doc.x, down.doc.y);
    const first = contours0[selected[0].contour]?.points[selected[0].index];
    const upright = G.isUpright(M.matrixRotation(A0));
    const label = t('Js.Canvas.Step.EditPoints');
    store.begin(label);
    pathEdit.drawMatrix = A0;
    return {
      type: 'points', hideHover: true,
      update(cur) {
        let lp = M.applyMatrix(inv0, cur.doc.x, cur.doc.y);
        let dx = lp.x - start.x;
        let dy = lp.y - start.y;
        if (cur.shift) { if (Math.abs(dx) >= Math.abs(dy)) { dy = 0; } else { dx = 0; } }
        if (pixelSnap && upright && first) {
          // the grabbed point lands on whole pixels of the page
          const abs = M.applyMatrix(A0, first.x + dx, first.y + dy);
          lp = M.applyMatrix(inv0, Math.round(abs.x), Math.round(abs.y));
          dx = lp.x - first.x;
          dy = lp.y - first.y;
        }
        const cs = P.cloneContours(contours0);
        for (const s of selected) { const pt = cs[s.contour]?.points[s.index]; if (pt) { P.movePoint(pt, dx, dy); } }
        pathEdit.contours = cs;
        store.preview(d => writeContours(d, id, cs, A0, parentId));
      },
      end() {
        store.commit(label);
        if (pathEdit) { reparsePath(); }
      },
      cancel() {
        store.cancel();
        if (pathEdit) { pathEdit.contours = contours0; pathEdit.drawMatrix = null; }
      },
    };
  }

  function startHandleDrag(h, down) {
    const id = pathEdit.id;
    const base = store.doc;
    const A0 = M.absoluteMatrix(base, id);
    const inv0 = M.invert(A0);
    const parentId = parentIdOf(base, id);
    const contours0 = P.cloneContours(pathEdit.contours);
    const label = t('Js.Canvas.Step.EditPoints');
    store.begin(label);
    pathEdit.drawMatrix = A0;
    pathEdit.selected = [{ contour: h.contour, index: h.index }];
    return {
      type: 'points', hideHover: true,
      update(cur) {
        const lp = M.applyMatrix(inv0, cur.doc.x, cur.doc.y);
        const cs = P.cloneContours(contours0);
        const pt = cs[h.contour]?.points[h.index];
        if (!pt) { return; }
        P.moveHandle(pt, h.which, lp.x, lp.y, { mirror: cur.alt ? false : 'angle' });
        pathEdit.contours = cs;
        store.preview(d => writeContours(d, id, cs, A0, parentId));
      },
      end() {
        store.commit(label);
        if (pathEdit) { reparsePath(); }
      },
      cancel() {
        store.cancel();
        if (pathEdit) { pathEdit.contours = contours0; pathEdit.drawMatrix = null; }
      },
    };
  }

  function deletePoints() {
    if (!pathEdit?.selected.length) { return false; }
    const cs = P.removePoints(pathEdit.contours, pathEdit.selected);
    if (!cs.length) {
      const id = pathEdit.id;
      exitPathEdit();
      store.remove([id]);
      return true;
    }
    applyContours(cs);
    if (pathEdit) { pathEdit.selected = []; reparsePath(); }
    return true;
  }

  function nudgePoints(dx, dy) {
    if (!pathEdit?.selected.length) { return false; }
    const A = M.absoluteMatrix(store.doc, pathEdit.id);
    const inv = M.invert(A);
    const lx = inv[0] * dx + inv[2] * dy;
    const ly = inv[1] * dx + inv[3] * dy;
    const cs = P.cloneContours(pathEdit.contours);
    for (const s of pathEdit.selected) { const pt = cs[s.contour]?.points[s.index]; if (pt) { P.movePoint(pt, lx, ly); } }
    applyContours(cs);
    return true;
  }

  // ---- comments ----

  /** A click of the comment tool: the page point and the screen there (comments.js opens its composer). */
  function commentClick(down) {
    const page = store.page;
    const screen = G.screenAt(page, down.doc);
    const local = screen ? M.toLocal(store.doc, screen.id, down.doc.x, down.doc.y) : down.doc;
    const payload = {
      pageId: page.id, nodeId: screen?.id ?? null, x: M.round(down.doc.x, 2), y: M.round(down.doc.y, 2),
      frameX: M.round(local.x, 2), frameY: M.round(local.y, 2), clientX: down.client.x, clientY: down.client.y,
    };
    opts.onComment?.(payload);
    emit('comment', payload);
  }

  // ---- renaming a frame on its title ----

  function startRename(id) {
    const node = store.find(id);
    const title = titleRects.find(r => r.id === id);
    if (!node || !title || readonly) { return; }
    finishRename(true);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'mf-title-input';
    input.value = node.name ?? '';
    input.maxLength = M.LIMITS.name;
    input.setAttribute('aria-label', t('Js.Canvas.FrameName'));
    input.style.setProperty('left', `${Math.round(title.origin.x)}px`);
    input.style.setProperty('top', `${Math.round(title.origin.y - 21)}px`);
    host.appendChild(input);
    rename = { id, input };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finishRename(true); host.focus({ preventScroll: true }); }
      if (e.key === 'Escape') { e.preventDefault(); finishRename(false); host.focus({ preventScroll: true }); }
    });
    input.addEventListener('blur', () => finishRename(true));
    for (const type of ['pointerdown', 'dblclick']) { input.addEventListener(type, e => e.stopPropagation()); }
    input.focus();
    input.select();
    scheduleOverlay();
  }

  function finishRename(save) {
    if (!rename) { return; }
    const { id, input } = rename;
    rename = null;
    const name = input.value.trim().slice(0, M.LIMITS.name);
    input.remove();
    if (save && name && name !== store.find(id)?.name) {
      store.apply(d => { const n = M.findNode(d, id); if (!n) { return false; } n.name = name; return true; }, t('Js.Canvas.Step.Rename'));
    }
    scheduleOverlay();
  }

  // ---- pictures ----

  function openPicker(at) {
    if (readonly) { return; }
    if (!fileInput) {
      fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif';
      fileInput.multiple = true;
      fileInput.tabIndex = -1;
      fileInput.className = 'mf-canvas__file';
      fileInput.setAttribute('aria-hidden', 'true');
      host.appendChild(fileInput);
      fileInput.addEventListener('change', () => {
        const files = [...(fileInput.files ?? [])];
        fileInput.value = '';
        const where = pickerAt;
        pickerAt = null;
        if (tool === 'image') { store.setTool('move'); }
        placeFiles(files, where);
      });
      fileInput.addEventListener('cancel', () => { if (tool === 'image') { store.setTool('move'); } });
    }
    pickerAt = at;
    try { fileInput.click(); } catch { /* blocked: the next click on the canvas opens it */ }
  }

  async function placeFiles(files, at) {
    const ids = [];
    let k = 0;
    for (const file of files) {
      const where = at ? { x: at.x + k * 24, y: at.y + k * 24 } : null;
      const id = await placeImage(file, { at: where });
      if (id) { ids.push(id); k++; }
    }
    if (ids.length > 1) { store.select(ids); }
    return ids;
  }

  /**
   * Uploads a picture (POST multipart to /live/files/{id}/images) and places it as a rectangle with an image fill: at `at` (its
   * centre, page coordinates) or in the middle of the view, inside the frame there, never larger than 80 % of the view. Returns a
   * Promise of the new node's id (null on failure: the reason goes to onStatus).
   */
  async function placeImage(file, { at = null, parentId } = {}) {
    if (readonly || !file) { return null; }
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type || '')) { status(t('Js.Canvas.ImageInvalid')); return null; }
    if (file.size > MAX_IMAGE) { status(t('Js.Canvas.ImageTooLarge')); return null; }
    const url = opts.uploadUrl ?? (fileId != null ? `/live/files/${fileId}/images` : null);
    if (!url) { return null; }
    status(t('Js.Canvas.Uploading', file.name || t('Js.Canvas.Image')));
    let data;
    try {
      const form = new FormData();
      form.append('file', file, file.name || 'image');
      if (file.name) { form.append('name', file.name); }
      const res = await fetch(url, {
        method: 'POST', body: form, credentials: 'same-origin',
        headers: { RequestVerificationToken: antiforgery(), Accept: 'application/json' },
      });
      if (!res.ok) {
        status(res.status === 413 ? t('Js.Canvas.ImageTooLarge') : (res.status === 422 || res.status === 415) ? t('Js.Canvas.ImageInvalid') : t('Js.Canvas.ImageFailed'));
        return null;
      }
      data = await res.json();
    } catch {
      status(globalThis.navigator?.onLine === false ? t('Js.Canvas.ImageOffline') : t('Js.Canvas.ImageFailed'));
      return null;
    }
    status('');
    const id = insertImage(data, { at, parentId, name: file.name });
    if (id) { opts.onImagePlaced?.({ id, imageId: Number(data.id) }); }
    return id;
  }

  /**
   * The size and name of a picture of the file ({ id, width, height, name }) for a drop from the assets panel, which only hands over
   * the id: from the file's list of pictures, else from the picture itself. null when it cannot be found.
   */
  async function imageInfo(imageId) {
    const listUrl = opts.imagesUrl ?? (fileId != null ? `/live/files/${fileId}/images` : null);
    if (listUrl) {
      try {
        const res = await fetch(listUrl, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
        if (res.ok) {
          const found = ((await res.json())?.images ?? []).find(i => String(i.id) === String(imageId));
          if (found) { return found; }
        }
      } catch { /* offline: the picture itself may be cached */ }
    }
    const src = typeof imageUrl === 'function' ? imageUrl(imageId) : M.imageHref(imageUrl, imageId);
    if (!src) { return null; }
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve({ id: imageId, width: img.naturalWidth, height: img.naturalHeight, name: '' });
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  /** A picture of the assets panel dropped at a page point: its data (JSON { id, width, height, name }) or just its id. */
  async function dropImage(raw, at) {
    let data = null;
    try { data = JSON.parse(raw); } catch { data = raw; }
    if (data && typeof data === 'object' && data.id != null && data.width) { return insertImage(data, { at }); }
    const id = typeof data === 'object' ? data?.id : data;
    if (id == null || !/^\d+$/.test(String(id).trim())) { return null; }
    const info = await imageInfo(String(id).trim());
    if (!info) { status(t('Js.Canvas.ImageFailed')); return null; }
    return insertImage({ ...info, id: Number(String(id).trim()) }, { at });
  }

  /** Places an uploaded picture ({ id, width, height, name }) as a rectangle with an image fill (see placeImage). */
  function insertImage(data, { at = null, parentId, name = null } = {}) {
    if (readonly || data?.id == null) { return null; }
    const imageId = Number(data.id);
    const w0 = Math.max(1, Number(data.width) || 100);
    const h0 = Math.max(1, Number(data.height) || 100);
    const view = vp.visibleBox();
    const centre = at ?? { x: view.x + view.width / 2, y: view.y + view.height / 2 };
    const doc = store.doc;
    const parent = parentId !== undefined ? (parentId ? store.find(parentId) : null) : G.containerAt(doc, store.page, centre);
    let maxW = view.width * 0.8;
    let maxH = view.height * 0.8;
    if (parent?.type) {
      const pb = M.absoluteBox(doc, parent.id);
      maxW = Math.min(maxW, pb.width);
      maxH = Math.min(maxH, pb.height);
    }
    const s = Math.min(1, maxW / w0, maxH / h0);
    const width = Math.max(1, Math.round(w0 * s));
    const height = Math.max(1, Math.round(h0 * s));
    const label = String(name ?? data.name ?? '').replace(/\.[A-Za-z0-9]{2,5}$/, '').trim().slice(0, M.LIMITS.name) || t('Js.Canvas.Image');
    let nodeId = null;
    store.apply(d => {
      const target = containerOf(d, parent?.type ? parent.id : null);
      if (!target?.children) { return false; }
      const node = M.newNode('rect', { name: label, width, height, fills: [{ type: 'image', imageId, scaleMode: 'fill', opacity: 1, visible: true }] });
      target.children.push(node);
      M.placeAbsolute(d, node, M.translation(Math.round(centre.x - width / 2), Math.round(centre.y - height / 2)), parent?.type ? parent.id : null);
      nodeId = node.id;
      return true;
    }, t('Js.Canvas.Step.PlaceImage'));
    if (nodeId) { store.select([nodeId]); }
    return nodeId;
  }

  /** Places an instance of a component centred at a page point (inside the frame there). Returns its id. */
  function placeComponent(componentId, at) {
    if (readonly) { return null; }
    const doc = store.doc;
    const comp = store.find(componentId);
    if (comp?.type !== 'component') { return null; }
    const parent = G.containerAt(doc, store.page, at, { exclude: new Set([comp.id]), accept: n => !G.wouldCycle(doc, comp.id, n.id) });
    let id = null;
    store.apply(d => {
      const c = M.findNode(d, componentId);
      const target = containerOf(d, parent?.id ?? null);
      if (!c || !target?.children) { return false; }
      const inst = M.newInstance(c);
      target.children.push(inst);
      const w = Number(inst.width) || 0;
      const h = Number(inst.height) || 0;
      M.placeAbsolute(d, inst, M.translation(Math.round(at.x - w / 2), Math.round(at.y - h / 2)), parent?.id ?? null);
      id = inst.id;
      return true;
    }, t('Js.Canvas.Step.PlaceComponent'));
    if (id) { store.select([id]); }
    return id;
  }

  // ---- drag and drop ----

  const dropTypes = e => [...(e.dataTransfer?.types ?? [])];
  const acceptsDrop = e => !readonly && dropTypes(e).some(type => type === 'Files' || type === COMPONENT_TYPE || type === IMAGE_TYPE);

  // the canvas takes these drops whole (they stop here: a page that also listens around the canvas places nothing twice)
  function onDragOver(e) {
    if (!acceptsDrop(e)) { return; }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const info = infoOf(e);
    const target = G.containerAt(store.doc, store.page, info.doc);
    const id = target?.id ?? null;
    if (feedback.dropTarget !== id) { feedback.dropTarget = id; scheduleOverlay(); }
  }

  function onDragLeave(e) {
    if (e.relatedTarget && host.contains(e.relatedTarget)) { return; }
    if (feedback.dropTarget) { feedback.dropTarget = null; scheduleOverlay(); }
  }

  function onDrop(e) {
    if (!acceptsDrop(e)) { return; }
    e.preventDefault();
    e.stopPropagation();
    feedback.dropTarget = null;
    scheduleOverlay();
    focusHost();
    const info = infoOf(e);
    const dt = e.dataTransfer;
    if (tool !== 'move') { store.setTool('move'); }
    const component = dt.getData(COMPONENT_TYPE);
    if (component) { placeComponent(component, info.doc); return; }
    const image = dt.getData(IMAGE_TYPE);
    if (image) { dropImage(image, info.doc); return; }
    const files = [...(dt.files ?? [])].filter(f => /^image\//i.test(f.type || ''));
    if (files.length) { placeFiles(files, info.doc); } else if (dt.files?.length) { status(t('Js.Canvas.ImageInvalid')); }
  }

  // ---- keyboard ----

  function ownsKeys(target) {
    if (isTyping(target)) { return false; }
    if (target === textEditor.element || rename?.input === target) { return false; }
    if (target?.closest?.('[role="dialog"], dialog, [role="menu"], [role="menubar"], [role="tree"], [role="listbox"], [role="tablist"], [role="slider"], [role="grid"], [role="toolbar"]')) { return false; }
    // a modal (a dialog, the presentation) has the keys even when the focus fell to the page
    if (document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) { return false; }
    return true;
  }

  /** Tab moves the focus through the page unless the canvas (or nothing) has it. */
  const canvasFocused = target => target === host || target === document.body || target === document.documentElement || !target;

  function trackMods(e) {
    const before = `${mods.shift}${mods.alt}${mods.mod}`;
    mods.shift = !!e.shiftKey;
    mods.alt = !!e.altKey;
    mods.mod = !!(isMac ? e.metaKey : e.ctrlKey);
    if (e.type === 'keydown' && e.key === 'Shift') { mods.shift = true; }
    if (e.type === 'keydown' && e.key === 'Alt') { mods.alt = true; }
    if (e.type === 'keyup' && e.key === 'Shift') { mods.shift = false; }
    if (e.type === 'keyup' && e.key === 'Alt') { mods.alt = false; }
    return before !== `${mods.shift}${mods.alt}${mods.mod}`;
  }

  /** A modifier went down or up: a running drag follows at once, hover and Alt measuring are looked at again. */
  function modsChanged() {
    if (action && !action.pending && latest) {
      action.update(withMods(latest));
      scheduleOverlay();
    } else if (latest && pointerInside) {
      updateHover(withMods(latest));
    }
  }

  function onKeyDown(e) {
    if (['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) {
      if (trackMods(e)) { modsChanged(); }
      if (e.key === 'Alt' && pointerInside) { e.preventDefault(); }
      return;
    }
    trackMods(e);
    if (opts.keyboard === false || e.defaultPrevented || e.isComposing || !ownsKeys(e.target)) { return; }
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod || e.altKey) { return; }
    let done = false;
    switch (e.key) {
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        done = nudge(dx, dy);
        break;
      }
      case 'Delete': case 'Backspace':
        done = removeSelection();
        break;
      case 'Enter':
        done = e.shiftKey ? selectParents() : enter();
        break;
      case 'Escape':
        done = escape();
        break;
      case 'Tab':
        done = canvasFocused(e.target) && store.selection.length > 0 && !pen && !pathEdit && selectSibling(e.shiftKey ? 1 : -1);
        break;
      default:
        break;
    }
    if (done) { e.preventDefault(); e.stopPropagation(); }
  }

  function onKeyUp(e) {
    if (['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) {
      if (trackMods(e)) { modsChanged(); }
      if (e.key === 'Alt' && pointerInside) { e.preventDefault(); }
    }
  }

  function onWindowBlur() {
    mods.shift = mods.alt = mods.mod = false;
    measure = null;
    scheduleOverlay();
  }

  // ---- operations for the editor (keyboard and menus) ----

  /** Moves the selection by (dx, dy) page pixels; children of auto layout frames move in the flow instead. */
  function nudge(dx, dy) {
    if (readonly) { return false; }
    if (pathEdit) { return nudgePoints(dx, dy); }
    if (pen || textEditor.active) { return false; }
    const doc = store.doc;
    const ids = movableIds(doc, store.selection);
    if (!ids.length) { return false; }
    store.apply(d => {
      const flow = [];
      for (const id of ids) {
        const node = M.findNode(d, id);
        const parent = M.parentOf(d, id);
        if (M.isAutoLayout(parent)) { flow.push({ node, parent }); continue; }
        const inv = M.invert(M.parentMatrix(d, id));
        node.x = M.round((Number(node.x) || 0) + inv[0] * dx + inv[2] * dy);
        node.y = M.round((Number(node.y) || 0) + inv[1] * dx + inv[3] * dy);
      }
      for (const { node, parent } of flow) {
        const step = Math.sign(parent.layout.mode === 'horizontal' ? dx : dy);
        if (!step) { continue; }
        const kids = parent.children;
        const i = kids.indexOf(node);
        let j = i + step;
        while (j >= 0 && j < kids.length && kids[j].visible === false) { j += step; }
        if (j < 0 || j >= kids.length) { continue; }
        kids.splice(i, 1);
        kids.splice(j, 0, node);
      }
    }, t('Js.Core.Step.Move'));
    return true;
  }

  /** Deletes what is selected (points while editing a path, the last pen point while drawing). */
  function removeSelection() {
    if (readonly) { return false; }
    if (pen) {
      pen.points.pop();
      if (!pen.points.length) { pen = null; emit('editing', { kind: null }); }
      scheduleOverlay();
      return true;
    }
    if (pathEdit) { return deletePoints(); }
    if (textEditor.active) { return false; }
    return store.remove();
  }

  /** Enter: edit a text, edit the points of a shape, or select the children of a container. */
  function enter() {
    if (pen) { finishPen(); return true; }
    if (pathEdit) { exitPathEdit(); return true; }
    if (store.selection.length !== 1) { return false; }
    const id = store.selection[0];
    const node = store.find(id);
    if (!node) { return false; }
    if (node.type === 'text') { return editText(id); }
    if (POINT_TYPES.includes(node.type) && !M.isVirtualId(id)) { return editPath(id); }
    const kids = G.childrenOf(store.doc, node).filter(c => c && c.visible !== false && !c.locked);
    if (kids.length) { store.select(kids.map(k => k.id)); return true; }
    return false;
  }

  /** Shift+Enter / Esc: the parents of the selection (or nothing). */
  function selectParents() {
    if (!store.selection.length) { return false; }
    const parents = [...new Set(store.selection.map(id => M.parentOf(store.doc, id)).filter(p => p?.type).map(p => p.id))];
    store.select(parents);
    return true;
  }

  /** Esc: cancels a drag, ends the pen or the point editor, goes back to the move tool, then up the tree, then clears. */
  function escape() {
    if (rename) { finishRename(false); return true; }
    if (textEditor.active) { textEditor.close(); return true; }
    if (action && !action.pending) { cancelAction(); return true; }
    if (pen) { finishPen(); return true; }
    if (pathEdit) { exitPathEdit(); return true; }
    if (tool !== 'move' && tool !== 'hand') { store.setTool('move'); return true; }
    return selectParents();
  }

  /** Tab / Shift+Tab: the next sibling down / up the layer list. */
  function selectSibling(step) {
    const doc = store.doc;
    const id = store.selection[store.selection.length - 1];
    const parent = M.parentOf(doc, id);
    const list = (parent?.type ? G.childrenOf(doc, parent) : (parent?.children ?? [])).filter(n => n && n.visible !== false && !n.locked);
    if (list.length < 2) { return false; }
    const i = list.findIndex(n => n.id === id);
    store.select([list[(i + step + list.length) % list.length].id]);
    return true;
  }

  // ---- tools ----

  function applyTool(name, options = {}) {
    if (!TOOLS.includes(name)) { name = 'move'; }
    if (readonly && !READONLY_TOOLS.includes(name)) { store.setTool('move'); return; }
    if (pen && name !== 'pen') { finishPen(); }
    if (pathEdit && name !== 'move') { exitPathEdit(); }
    if (action) { cancelAction(); }
    tool = name;
    toolOptions = options ?? {};
    vp.handTool = name === 'hand';
    host.setAttribute('data-tool', name);
    setCursor(toolCursor());
    if (name !== 'move') { setHoverOwn(null); measure = null; }
    status(hintFor(name));
    emit('tool', { tool: name, options: toolOptions });
    if (name === 'image') { openPicker(null); }
    scheduleOverlay();
  }

  // ---- zoom ----

  function fitPage({ animate = false } = {}) {
    const page = store.page;
    const box = M.absoluteBox(store.doc, page.id);
    if (!box || (!box.width && !box.height && !(page.children ?? []).length)) {
      vp.setView({ x: 80, y: 80, scale: 1 }, { animate });
      return;
    }
    vp.zoomToFit(box, { padding: 64, maxScale: 1, animate });
  }

  // ---- events of the store and the viewport ----

  unsubscribe.push(store.on('change', onChange));
  unsubscribe.push(store.on('page', () => {
    if (renderedPageId) { views.set(renderedPageId, { x: vp.x, y: vp.y, scale: vp.scale }); }
    cancelAction();
    if (pen) { pen = null; emit('editing', { kind: null }); }
    if (pathEdit) { exitPathEdit(); }
    if (textEditor.active) { textEditor.close(); }
    renderAll();
    const view = views.get(store.pageId);
    if (view) { vp.setView(view); } else { fitPage(); }
  }));
  unsubscribe.push(store.on('selection', () => {
    if (pathEdit && !store.selection.includes(pathEdit.id)) { exitPathEdit(); }
    if (textEditor.active && !store.selection.includes(textEditor.id) && store.selection.length) { textEditor.close(); }
    scheduleOverlay();
  }));
  unsubscribe.push(store.on('hover', () => scheduleOverlay()));
  unsubscribe.push(store.on('tool', e => applyTool(e.tool, e.options)));
  unsubscribe.push(vp.on('view', v => {
    // the viewport moved the content now (often inside its own animation frame): the overlay follows in the same frame, else the
    // titles and handles trail the canvas while it glides; several view changes within one frame draw once more at most
    const at = performance.now();
    if (at - lastViewDraw > 4) {
      lastViewDraw = at;
      if (overlayRaf) { cancelAnimationFrame(overlayRaf); overlayRaf = 0; }
      drawOverlay();
    } else {
      scheduleOverlay();
    }
    textEditor.sync();
    if (rename) { finishRename(true); }
    emit('view', { x: v.x, y: v.y, scale: v.scale, zoomPercent: v.scale * 100 });
  }));
  unsubscribe.push(vp.on('gesture', e => { if (e.phase === 'start') { cancelAction(); } }));

  const onEnter = () => { pointerInside = true; };
  const onLeave = () => {
    pointerInside = false;
    setHoverOwn(null);
    measure = null;
    if (pen) { pen.cursor = null; }
    scheduleOverlay();
  };
  const onLostCapture = e => { if (e.pointerId === activePointer && action) { onPointerUp(e); } };

  host.addEventListener('pointerdown', onPointerDown);
  host.addEventListener('pointermove', onPointerMove);
  host.addEventListener('pointerup', onPointerUp);
  host.addEventListener('pointercancel', onPointerCancel);
  host.addEventListener('lostpointercapture', onLostCapture);
  host.addEventListener('pointerenter', onEnter);
  host.addEventListener('pointerleave', onLeave);
  host.addEventListener('contextmenu', onContextMenu);
  host.addEventListener('dragover', onDragOver);
  host.addEventListener('dragleave', onDragLeave);
  host.addEventListener('drop', onDrop);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onWindowBlur);

  // ---- start ----

  renderAll();
  fitPage();
  applyTool(store.tool ?? 'move', store.toolOptions ?? {});

  const canvas = {
    get viewport() { return vp; },
    get tool() { return tool; },
    get toolOptions() { return toolOptions; },
    get zoomPercent() { return vp.zoomPercent; },
    get scale() { return vp.scale; },
    get readonly() { return readonly; },
    /** What is being edited: 'text' | 'points' | 'pen' | null. */
    get editing() { return textEditor.active ? 'text' : pathEdit ? 'points' : pen ? 'pen' : null; },
    get snapping() { return snapping; },
    set snapping(on) { snapping = !!on; },
    get pixelSnap() { return pixelSnap; },
    set pixelSnap(on) { pixelSnap = !!on; },
    get showGrids() { return showGrids; },
    set showGrids(on) { if (showGrids !== !!on) { showGrids = !!on; renderAll(); } },
    get showPixelGrid() { return showPixelGrid; },
    set showPixelGrid(on) { showPixelGrid = !!on; scheduleOverlay(); },
    /** The comment tool is the canvas's: a click calls onComment (the page does not need to catch clicks itself). */
    get handlesComments() { return true; },

    /** View options: { layoutGrids, pixelGrid, snapping, pixelSnap } (booleans; what is left out stays). */
    setOptions(options = {}) {
      if (options.layoutGrids !== undefined) { canvas.showGrids = options.layoutGrids; }
      if (options.pixelGrid !== undefined) { canvas.showPixelGrid = options.pixelGrid; }
      if (options.snapping !== undefined) { snapping = !!options.snapping; }
      if (options.pixelSnap !== undefined) { pixelSnap = !!options.pixelSnap; }
    },
    setGrids(on) { canvas.showGrids = on; },

    /** Listens to 'view' { x, y, scale, zoomPercent }, 'tool' { tool, options }, 'editing' { kind, id }, 'comment', 'context', 'open', 'status'. */
    on(name, fn) {
      if (!listeners.has(name)) { listeners.set(name, new Set()); }
      listeners.get(name).add(fn);
      return () => listeners.get(name)?.delete(fn);
    },

    setTool(name, options = {}) { store.setTool(name, options); },
    zoomToFit(options = {}) { fitPage({ animate: options.animate ?? true }); },
    zoomToSelection(options = {}) {
      const box = store.selection.length ? M.selectionBox(store.doc, store.selection) : null;
      if (!box) { fitPage({ animate: options.animate ?? true }); return; }
      vp.zoomToFit(box, { padding: 80, maxScale: options.maxScale ?? 64, animate: options.animate ?? true });
    },
    /** Centres a node (or the selection) in the view without changing the zoom. */
    centerOn(id = null) {
      const box = id ? M.absoluteBox(store.doc, id) : M.selectionBox(store.doc, store.selection);
      if (box) { vp.centerOn({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, { animate: true }); }
    },
    zoomBy(factor) { vp.zoomBy(factor, null, { animate: true }); },
    zoomTo(scale) { vp.zoomTo(scale, null, { animate: true }); },
    resize() { vp.resize(); scheduleOverlay(); },
    /** Draws the page again from scratch (fonts loaded, an option changed). */
    refresh() { renderAll(); },
    screenToDoc: (x, y) => vp.screenToDoc(x, y),
    docToScreen: (x, y) => vp.docToScreen(x, y),

    placeImage,
    placeFiles,
    insertImage,
    placeComponent,
    editText,
    editPath,
    /** Ends text editing, the point editor and the pen. */
    stopEditing() {
      if (textEditor.active) { textEditor.close(); }
      if (pathEdit) { exitPathEdit(); }
      if (pen) { finishPen(); }
    },
    nudge,
    remove: removeSelection,
    enter,
    escape,
    selectParents,
    selectSibling,

    destroy() {
      cancelAction();
      textEditor.destroy();
      finishRename(false);
      for (const off of unsubscribe) { off(); }
      for (const raf of [moveRaf, hoverRaf, overlayRaf, renderRaf]) { if (raf) { cancelAnimationFrame(raf); } }
      host.removeEventListener('pointerdown', onPointerDown);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerup', onPointerUp);
      host.removeEventListener('pointercancel', onPointerCancel);
      host.removeEventListener('lostpointercapture', onLostCapture);
      host.removeEventListener('pointerenter', onEnter);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('contextmenu', onContextMenu);
      host.removeEventListener('dragover', onDragOver);
      host.removeEventListener('dragleave', onDragLeave);
      host.removeEventListener('drop', onDrop);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onWindowBlur);
      fileInput?.remove();
      vp.destroy();
      if (ownHover) { store.setHover(null); }
      listeners.clear();
    },
  };
  return canvas;
}
