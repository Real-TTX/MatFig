// The editor page (/Design/{id}, docs/EDITOR.md "editor.js"): the bar (menus, file name, tools, zoom, undo/redo, save state, Present,
// Share, AI, account), the keyboard, the clipboard, the context menu, drops on the canvas, the banners (offline, conflict, saving
// errors), the versions dialog, the presentation overlay, rulers and the pixel grid, the sheets on phones – and the wiring of the
// modules: store.js (state, saving), canvas.js (the canvas agent's), panels*.js, inspect.js / export.js / prototype.js / comments.js
// (the viewer agent's) and ai.js (the AI agent's). Modules of other agents are loaded with a dynamic import: a missing one disables
// its button instead of breaking the page.
import { createStore } from './store.js';
import { t, language } from './texts.js';
import * as M from './model.js';
import * as L from './layout.js';
import { svgString } from './render.js';
import {
  el, icon, clear, openMenu, closeMenus, openPopover, closeAllPopovers, isTyping, toast, confirm, isMac, menuOpen, popoverOpen,
  switchField,
} from './controls.js';
import { createPanels, createEditing } from './panels.js';
import * as G from './canvas-geom.js';
import { COMPONENT_DRAG_TYPE, IMAGE_DRAG_TYPE } from './panels-assets.js';

const root = document.getElementById('mf-editor');
const data = JSON.parse(document.getElementById('fig-data')?.textContent || '{}');
const fileId = data.file?.id;
const token = document.querySelector('[data-page-token] input[name="__RequestVerificationToken"]')?.value ?? '';
const readonly = !!data.readonly;
const imageUrl = data.imageUrl || '/img/{id}';
const $ = (sel, scope = root) => scope.querySelector(sel);
const $$ = (sel, scope = root) => [...scope.querySelectorAll(sel)];
const stage = $('[data-stage]');
const host = $('[data-canvas]');
let fileName = data.file?.name ?? '';

const store = createStore({ doc: data.doc, fileId, revision: data.file?.revision ?? 0, readonly, saveUrl: `/live/files/${fileId}`, antiforgery: token });
const editing = createEditing(store);
let canvas = null;
let presenting = null;
let commentsApi = null;

// ---- the server ------------------------------------------------------------------------------------------------------------------------

async function api(method, url, body = null, { form = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (method !== 'GET') { headers.RequestVerificationToken = token; }
  // FormData and URLSearchParams bring their own content type (the page handlers bind form fields)
  if (body && !form && !(body instanceof FormData) && !(body instanceof URLSearchParams)) { headers['Content-Type'] = 'application/json'; }
  let res;
  try {
    res = await fetch(url, {
      method, headers, credentials: 'same-origin',
      body: body ? (form || body instanceof FormData || body instanceof URLSearchParams ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    return { ok: false, status: 0, data: { error: t('Js.Editor.Offline.Short') } };
  }
  let json = null;
  try { json = res.status === 204 ? null : await res.json(); } catch { json = null; }
  if (res.status === 401) { location.reload(); }
  return { ok: res.ok, status: res.status, data: json };
}

const handler = name => `/Design/${fileId}?handler=${name}`;

// ---- the modules of other agents (loaded when needed) ----------------------------------------------------------------------------------

const lazy = path => {
  let promise = null;
  return () => {
    if (!promise) { promise = import(path).catch(err => { console.error(err); return null; }); }
    return promise;
  };
};
const modules = {
  inspect: lazy('./inspect.js'),
  export: lazy('./export.js'),
  prototype: lazy('./prototype.js'),
  comments: lazy('./comments.js'),
  ai: lazy('./ai.js'),
};

// ---- images of the file ------------------------------------------------------------------------------------------------------------

const imageListeners = new Set();
const images = {
  cache: null,
  url: id => M.imageHref(imageUrl, id),
  async list(force = false) {
    if (!this.cache || force) {
      const r = await api('GET', `/live/files/${fileId}/images`);
      this.cache = r.ok ? (r.data?.images ?? []) : (this.cache ?? []);
    }
    return this.cache;
  },
  async upload(file) {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('name', file.name ?? '');
    const r = await api('POST', `/live/files/${fileId}/images`, fd, { form: true });
    if (!r.ok) {
      const message = r.status === 413 ? t('Js.Editor.Image.TooLarge') : (r.status === 422 ? t('Js.Editor.Image.NotPicture') : (r.data?.error || t('Js.Editor.Image.Failed')));
      throw new Error(message);
    }
    this.invalidate();
    return r.data;
  },
  invalidate() { this.cache = null; for (const fn of imageListeners) { fn(); } },
  onChange(fn) { imageListeners.add(fn); return () => imageListeners.delete(fn); },
};

// ---- coordinates between the page and the screen ------------------------------------------------------------------------------------

const viewport = () => canvas?.viewport ?? canvas?.vp ?? null;
function pageMatrix() {
  const g = host.querySelector('g.mf-page');
  return g?.getScreenCTM?.() ?? null;
}
function clientToDoc(x, y) {
  const vp = viewport();
  if (vp?.screenToDoc) { return vp.screenToDoc(x, y); }
  const m = pageMatrix();
  if (!m) { return null; }
  const p = new DOMPoint(x, y).matrixTransform(m.inverse());
  return { x: p.x, y: p.y };
}
function docToClient(x, y) {
  const vp = viewport();
  if (vp?.docToScreen) { return vp.docToScreen(x, y); }
  const m = pageMatrix();
  if (!m) { return null; }
  const p = new DOMPoint(x, y).matrixTransform(m);
  return { x: p.x, y: p.y };
}
function viewScale() {
  const vp = viewport();
  if (vp && Number.isFinite(vp.scale)) { return vp.scale; }
  const m = pageMatrix();
  return m ? Math.hypot(m.a, m.b) : 1;
}
function viewCenter() {
  const r = host.getBoundingClientRect();
  return clientToDoc(r.left + r.width / 2, r.top + r.height / 2) ?? { x: 0, y: 0 };
}

// view changes: the viewport's event when there is one, else a cheap check of the page matrix on every frame while somebody listens
const viewListeners = new Set();
let viewPolling = 0;
let lastMatrix = '';
let viewHooked = false;
function emitView() { for (const fn of viewListeners) { try { fn(); } catch (err) { console.error(err); } } }
function hookView() {
  const vp = viewport();
  if (vp?.on && !viewHooked) {
    viewHooked = true;
    vp.on('view', emitView);
    cancelAnimationFrame(viewPolling);
    viewPolling = 0;
    return;
  }
  if (viewHooked || viewPolling) { return; }
  const poll = () => {
    const m = pageMatrix();
    const key = m ? `${m.a},${m.b},${m.c},${m.d},${m.e},${m.f}` : '';
    if (key !== lastMatrix) { lastMatrix = key; emitView(); }
    viewPolling = viewListeners.size ? requestAnimationFrame(poll) : 0;
  };
  viewPolling = requestAnimationFrame(poll);
}
function onView(fn) {
  viewListeners.add(fn);
  hookView();
  return () => viewListeners.delete(fn);
}

// ---- inserting ---------------------------------------------------------------------------------------------------------------------

/**
 * Puts a new node into the document with its centre at a page point (into the frame there: the canvas's rule, canvas-geom.js), selects
 * it. An instance never goes where it would show itself (inside its component, or inside a component its component shows).
 */
function insertNode(node, at = null, label = t('Js.Editor.Step.Insert')) {
  if (readonly) { return null; }
  const point = at ?? viewCenter();
  let id = null;
  store.apply(d => {
    const page = M.findPage(d, store.pageId);
    const accept = node.type === 'instance' ? candidate => !G.wouldCycle(d, node.componentId, candidate.id) : null;
    const parent = G.containerAt(d, page, point, { accept });
    (parent ?? page).children.push(node);
    M.placeAbsolute(d, node, M.translation(M.round(point.x - node.width / 2), M.round(point.y - node.height / 2)), parent?.id ?? null);
    id = node.id;
  }, label);
  if (id) { store.select([id]); }
  return id;
}

function insertInstance(componentId, at = null) {
  const comp = M.findNode(store.doc, componentId);
  if (comp?.type !== 'component') { return null; }
  const inst = M.newInstance(comp, {});
  return insertNode(inst, at, t('Js.Editor.Step.Instance'));
}

function insertImageNode(img, at = null) {
  const max = 1200;
  const f = Math.min(1, max / Math.max(1, img.width ?? 0), max / Math.max(1, img.height ?? 0));
  const node = M.newNode('rect', {
    name: (img.name || t('Js.Editor.Image')).replace(/\.[a-z0-9]+$/i, '').slice(0, M.LIMITS.name) || t('Js.Editor.Image'),
    width: M.round((img.width || 200) * f), height: M.round((img.height || 200) * f),
    fills: [{ type: 'image', imageId: img.id, scaleMode: 'fill', opacity: 1, visible: true }],
  });
  return insertNode(node, at, t('Js.Editor.Step.Image'));
}

/** An image of the assets: fills the selected shapes, or is placed as a picture. */
function useImage(img) {
  const ids = store.selection.filter(id => !M.isVirtualId(id) && ['rect', 'ellipse', 'polygon', 'star', 'path', 'frame', 'component'].includes(M.findNode(store.doc, id)?.type));
  if (ids.length) {
    editing.apply(d => {
      for (const id of ids) {
        const n = M.findNode(d, id);
        if (n) { n.fills = [{ type: 'image', imageId: img.id, scaleMode: 'fill', opacity: 1, visible: true }]; n.fillStyleId = null; }
      }
    }, t('Js.Editor.Step.Image'));
    return;
  }
  insertImageNode(img);
}

async function placeImage(file, at = null) {
  if (!file || readonly) { return; }
  if (!at && typeof canvas?.placeImage === 'function') {
    try {
      await canvas.placeImage(file);
    } catch (err) {
      toast(err?.message || t('Js.Editor.Image.Failed'), 'danger');
    }
    images.invalidate();
    return;
  }
  status(t('Js.Editor.Image.Uploading'));
  try {
    const img = await images.upload(file);
    insertImageNode({ ...img, name: img.name || file.name }, at);
    status('');
  } catch (err) {
    status('');
    toast(err?.message || t('Js.Editor.Image.Failed'), 'danger');
  }
}

const imageInput = $('[data-image-input]');
function chooseImage() {
  if (readonly) { return; }
  imageInput.value = '';
  imageInput.click();
}
imageInput.addEventListener('change', async () => {
  const files = [...(imageInput.files ?? [])];
  imageInput.value = '';
  let at = null;
  for (const f of files) {
    await placeImage(f, at);
    if (files.length > 1) { const c = viewCenter(); at = { x: c.x + 24, y: c.y + 24 }; }
  }
});

function insertFramePreset(preset) {
  if (readonly) { return; }
  let id = null;
  store.apply(d => {
    const page = M.findPage(d, store.pageId);
    const box = M.unionBoxes(page.children.filter(n => n.visible !== false).map(M.rotatedBounds));
    const frame = M.newNode('frame', {
      name: M.presetName(preset), width: preset.width, height: preset.height,
      x: box ? M.round(box.x + box.width + 100) : 0, y: box ? M.round(box.y) : 0,
    });
    page.children.push(frame);
    id = frame.id;
  }, t('Js.Editor.Step.Frame'));
  if (id) {
    store.select([id]);
    setTool('move');
    canvas?.zoomToSelection?.();
  }
}

// ---- tools -------------------------------------------------------------------------------------------------------------------------

const TOOL_ICONS = {
  move: 'mouse-pointer-2', hand: 'hand', frame: 'frame', rect: 'square', ellipse: 'ellipse', line: 'line', arrow: 'arrow-up-right',
  polygon: 'triangle', star: 'star', image: 'image-plus', pen: 'pen-tool', text: 'type', comment: 'message-circle',
};
const TOOL_NAMES = () => ({
  move: t('Js.Editor.Tool.Move'), hand: t('Js.Editor.Tool.Hand'), frame: t('Js.Editor.Tool.Frame'), rect: t('Js.Editor.Tool.Rectangle'),
  ellipse: t('Js.Editor.Tool.Ellipse'), line: t('Js.Editor.Tool.Line'), arrow: t('Js.Editor.Tool.Arrow'), polygon: t('Js.Editor.Tool.Polygon'),
  star: t('Js.Editor.Tool.Star'), image: t('Js.Editor.Tool.Image'), pen: t('Js.Editor.Tool.Pen'), text: t('Js.Editor.Tool.Text'),
  comment: t('Js.Editor.Tool.Comment'),
});
const TOOL_KEYS = { move: 'V', hand: 'H', frame: 'F', rect: 'R', ellipse: 'O', line: 'L', arrow: 'Shift+L', pen: 'P', text: 'T', comment: 'C', image: 'Mod+Shift+K' };
const SHAPE_TOOLS = ['rect', 'ellipse', 'line', 'arrow', 'polygon', 'star'];
const READONLY_TOOLS = ['move', 'hand', 'comment'];
let lastShape = 'rect';

function setTool(name, opts = {}) {
  if (name === 'image') { chooseImage(); return; }
  if (readonly && !READONLY_TOOLS.includes(name)) { return; }
  if (SHAPE_TOOLS.includes(name)) { lastShape = name; }
  if (typeof canvas?.setTool === 'function') { canvas.setTool(name, opts); }
  if (store.tool !== name) { store.setTool(name, opts); }
  showTool(store.tool);
}

function swapIcon(button, name) {
  const svg = button.querySelector('svg.mat-icon');
  const next = icon(name);
  if (svg) { svg.replaceWith(next); } else { button.prepend(next); }
}

function showTool(tool) {
  const names = TOOL_NAMES();
  const moveBtn = $('[data-group="move"] .mf-tool');
  const moveTool = tool === 'hand' ? 'hand' : 'move';
  moveBtn.dataset.tool = moveTool;
  swapIcon(moveBtn, TOOL_ICONS[moveTool]);
  moveBtn.setAttribute('aria-label', names[moveTool]);
  moveBtn.dataset.tip = `${names[moveTool]} · ${TOOL_KEYS[moveTool]}`;
  const shapeBtn = $('[data-group="shape"] .mf-tool');
  const shape = SHAPE_TOOLS.includes(tool) ? tool : lastShape;
  shapeBtn.dataset.tool = shape;
  swapIcon(shapeBtn, TOOL_ICONS[shape]);
  shapeBtn.setAttribute('aria-label', names[shape]);
  shapeBtn.dataset.tip = TOOL_KEYS[shape] ? `${names[shape]} · ${shortcutLabel(TOOL_KEYS[shape])}` : names[shape];
  for (const b of $$('.mf-tool[data-tool]')) {
    b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
    b.closest('.mf-tool-group')?.classList.toggle('is-active', b.dataset.tool === tool);
  }
  root.dataset.tool = tool;
  showComments(tool === 'comment');
}

const shortcutLabel = combo => (isMac ? combo.replace('Mod+', '⌘').replace('Shift+', '⇧') : combo.replace('Mod', 'Ctrl'));

$('[data-tools]').addEventListener('click', e => {
  const caret = e.target.closest('[data-tool-menu]');
  if (caret) { toolMenu(caret.dataset.toolMenu, caret); return; }
  const b = e.target.closest('.mf-tool[data-tool]');
  if (b) { setTool(b.dataset.tool); }
});

function toolMenu(group, anchor) {
  const names = TOOL_NAMES();
  const item = name => ({ label: names[name], icon: TOOL_ICONS[name], shortcut: TOOL_KEYS[name], checked: undefined, action: () => setTool(name), disabled: readonly && !READONLY_TOOLS.includes(name) });
  if (group === 'move') {
    openMenu([item('move'), item('hand')], { anchor });
  } else if (group === 'shape') {
    openMenu([...SHAPE_TOOLS.map(item), 'sep', item('image')], { anchor });
  } else if (group === 'frame') {
    openMenu([
      item('frame'),
      'sep',
      ...M.FRAME_PRESETS.map(g => ({
        label: M.presetName(g), icon: { phone: 'smartphone', tablet: 'tablet', desktop: 'monitor', watch: 'watch', social: 'image', paper: 'file-text', presentation: 'presentation' }[g.group] ?? 'frame',
        items: g.items.map(p => ({ label: M.presetName(p), hint: `${p.width}×${p.height}`, action: () => insertFramePreset(p), disabled: readonly })),
      })),
    ], { anchor, cls: 'mf-menu--presets' });
  }
}

store.on('tool', ({ tool }) => showTool(tool));

// ---- undo, redo, save state ----------------------------------------------------------------------------------------------------------

const undoBtn = $('[data-action="undo"]');
const redoBtn = $('[data-action="redo"]');
function showHistory() {
  undoBtn.disabled = !store.canUndo;
  redoBtn.disabled = !store.canRedo;
  undoBtn.dataset.tip = store.canUndo ? t('Js.Editor.UndoWhat', store.undoLabel) : t('Js.Editor.Undo');
  redoBtn.dataset.tip = store.canRedo ? t('Js.Editor.RedoWhat', store.redoLabel) : t('Js.Editor.Redo');
}
undoBtn.addEventListener('click', () => store.undo());
redoBtn.addEventListener('click', () => store.redo());

const saveEl = $('[data-save-state]');
const SAVE_TEXTS = () => ({
  saved: t('Js.Editor.Save.Saved'), saving: t('Js.Editor.Save.Saving'), dirty: t('Js.Editor.Save.Dirty'),
  offline: t('Js.Editor.Save.Offline'), conflict: t('Js.Editor.Save.Conflict'), error: t('Js.Editor.Save.Error'),
});
function showSave(state = store.saveState) {
  saveEl.dataset.state = state;
  $('.mf-save__text', saveEl).textContent = SAVE_TEXTS()[state] ?? '';
  // on narrow screens only the dot shows: the text is its tooltip
  saveEl.title = state === 'error' && store.saveError?.message ? store.saveError.message : (SAVE_TEXTS()[state] ?? '');
}

store.on('save', ({ state, error }) => {
  showSave(state);
  if (state === 'error') { showSaveError(error); } else if (banner.kind === 'error' && state !== 'dirty') { hideBanner('error'); }
  if (state === 'saved' && banner.kind === 'offline') { hideBanner('offline'); }
});
store.on('change', () => { showHistory(); });

// ---- banners -------------------------------------------------------------------------------------------------------------------------

const bannerEl = $('[data-banner]');
const banner = { kind: null };
function showBanner(kind, tone, text, actions = []) {
  banner.kind = kind;
  bannerEl.hidden = false;
  bannerEl.dataset.tone = tone;
  bannerEl.setAttribute('role', tone === 'danger' ? 'alert' : 'status');
  clear($('[data-banner-icon]', bannerEl)).append(icon(tone === 'danger' ? 'alert' : (tone === 'warning' ? 'cloud-off' : 'info')));
  $('[data-banner-text]', bannerEl).textContent = text;
  const box = clear($('[data-banner-actions]', bannerEl));
  for (const a of actions) {
    box.append(el('button', { type: 'button', class: ['mat-btn', 'mat-btn--sm', a.primary ? 'mat-btn--primary' : 'mat-btn--secondary'], on: { click: a.run } }, a.label));
  }
  root.classList.add('has-banner');
  requestAnimationFrame(() => canvas?.resize?.());
}
function hideBanner(kind = null) {
  if (kind && banner.kind !== kind) { return; }
  banner.kind = null;
  bannerEl.hidden = true;
  root.classList.remove('has-banner');
  requestAnimationFrame(() => canvas?.resize?.());
}

store.on('offline', ({ offline, stored }) => {
  if (offline) {
    showBanner('offline', 'warning', stored ? t('Js.Editor.Offline.Kept') : t('Js.Editor.Offline.NotKept'), [
      { label: t('Js.Editor.TryAgain'), run: () => store.saveNow() },
    ]);
  } else if (banner.kind === 'offline') {
    hideBanner('offline');
    toast(t('Js.Editor.Offline.Back'), 'success');
  }
});

store.on('conflict', c => {
  showBanner('conflict', 'danger', c.pending ? t('Js.Editor.Conflict.Pending') : t('Js.Editor.Conflict.Text'), [
    {
      label: t('Js.Editor.Conflict.Theirs'),
      run: async () => {
        const ok = await c.loadTheirs();
        if (ok) { hideBanner('conflict'); toast(t('Js.Editor.Conflict.Loaded'), 'info'); } else { toast(t('Js.Editor.Conflict.LoadFailed'), 'danger'); }
      },
    },
    {
      label: t('Js.Editor.Conflict.Mine'), primary: true,
      run: async () => {
        hideBanner('conflict');
        const ok = await c.keepMine();
        if (ok) { toast(t('Js.Editor.Conflict.Kept'), 'success'); }
      },
    },
  ]);
});

store.on('restored', () => toast(t('Js.Editor.Restored'), 'info'));
store.on('notice', ({ kind, count }) => {
  if (kind === 'images-dropped') { toast(t('Js.Editor.Paste.ImagesDropped', count), 'warning'); }
});

function showSaveError(error) {
  const status = error?.status;
  const text = status === 413 ? t('Js.Editor.Save.TooLarge') : (status === 404 ? t('Js.Editor.Save.Gone') : (error?.message ? t('Js.Editor.Save.Failed', error.message) : t('Js.Editor.Save.FailedPlain')));
  showBanner('error', 'danger', text, status === 404 ? [] : [{ label: t('Js.Editor.TryAgain'), run: () => store.saveNow() }]);
}

// ---- zoom --------------------------------------------------------------------------------------------------------------------------

const zoomLabel = $('[data-zoom-label]');
function showZoom() {
  const z = Number.isFinite(canvas?.zoomPercent) ? canvas.zoomPercent : viewScale() * 100;
  zoomLabel.textContent = `${Math.round(z)}%`;
}
function zoomTo(scale) {
  const vp = viewport();
  if (vp?.zoomTo) { vp.zoomTo(scale, undefined, { animate: true }); return; }
  const current = viewScale();
  if (current > 0) { canvas?.zoomBy?.(scale / current); }
}
const zoomIn = () => canvas?.zoomBy?.(1.5);
const zoomOut = () => canvas?.zoomBy?.(1 / 1.5);
const zoomFit = () => canvas?.zoomToFit?.();
const zoomSelection = () => { if (store.selection.length) { canvas?.zoomToSelection?.(); } else { canvas?.zoomToFit?.(); } };

// ---- view options: rulers, pixel grid, layout grids --------------------------------------------------------------------------------

const VIEW_KEY = 'matfig:view';
const VIEW_DEFAULTS = { rulers: false, pixelGrid: true, layoutGrids: true, snapping: true, pixelSnap: true };
const view = (() => {
  try { return { ...VIEW_DEFAULTS, ...JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') }; } catch { return { ...VIEW_DEFAULTS }; }
})();
function setView(key, value) {
  view[key] = value;
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* private mode */ }
  applyView();
}

const rulerTop = el('canvas', { class: 'mf-ruler mf-ruler--top', attrs: { 'aria-hidden': 'true' } });
const rulerLeft = el('canvas', { class: 'mf-ruler mf-ruler--left', attrs: { 'aria-hidden': 'true' } });
const rulerCorner = el('div', { class: 'mf-ruler-corner', attrs: { 'aria-hidden': 'true' } });
stage.append(rulerTop, rulerLeft, rulerCorner);
let overlayFrame = 0;
let unView = null;

/** The options of the View menu: rulers (drawn here), the pixel grid (the canvas draws it from 800 %; hidden by a class), layout grids and snapping (the canvas). */
function applyView() {
  root.classList.toggle('has-rulers', !!view.rulers);
  root.classList.toggle('is-no-pixelgrid', !view.pixelGrid);
  rulerTop.hidden = rulerLeft.hidden = rulerCorner.hidden = !view.rulers;
  if (canvas) {
    canvas.showGrids = !!view.layoutGrids;
    canvas.snapping = !!view.snapping;
    canvas.pixelSnap = !!view.pixelSnap;
  }
  if (view.rulers && !unView) { unView = onView(drawOverlaysNow); }
  if (!view.rulers && unView) { unView(); unView = null; }
  scheduleOverlays();
}

function scheduleOverlays() {
  if (!overlayFrame) { overlayFrame = requestAnimationFrame(drawOverlays); }
}

// a view change (often inside the viewport's own animation frame) redraws the rulers at once: a frame scheduled from there would
// trail the canvas by one frame while it glides
function drawOverlaysNow() {
  if (overlayFrame) { cancelAnimationFrame(overlayFrame); }
  drawOverlays();
}

function cssVar(name, fallback) {
  const v = getComputedStyle(root).getPropertyValue(name).trim();
  return v || fallback;
}

function sizeCanvas(c, w, h) {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  c.style.setProperty('width', `${w}px`);
  c.style.setProperty('height', `${h}px`);
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return g;
}

function niceStep(scale) {
  const target = 64 / Math.max(scale, 1e-6);
  const pow = 10 ** Math.floor(Math.log10(target));
  for (const m of [1, 2, 5, 10]) { if (pow * m >= target) { return pow * m; } }
  return pow * 10;
}

/** The rulers along the top and the left of the stage: page coordinates, the selection marked in the accent. */
function drawOverlays() {
  overlayFrame = 0;
  const box = stage.getBoundingClientRect();
  const m = pageMatrix();
  const scale = viewScale();
  if (!view.rulers || !m) { return; }
  const size = 20;
  const bg = cssVar('--mat-surface', '#fff');
  const fg = cssVar('--mat-text-muted', '#666');
  const line = cssVar('--mat-border-strong', 'rgba(0,0,0,.2)');
  const accent = cssVar('--mat-accent', '#8f3fbf');
  const step = niceStep(scale);
  const selBox = M.selectionBox(store.doc, store.selection);
  const font = `10px ${cssVar('--mat-font', 'system-ui')}`;
  // top
  {
    const w = box.width;
    const g = sizeCanvas(rulerTop, w, size);
    g.fillStyle = bg; g.fillRect(0, 0, w, size);
    if (selBox) {
      const a = docToClient(selBox.x, 0).x - box.left;
      const b = docToClient(selBox.x + selBox.width, 0).x - box.left;
      g.fillStyle = accent; g.globalAlpha = 0.16; g.fillRect(a, 0, b - a, size); g.globalAlpha = 1;
    }
    const start = clientToDoc(box.left, box.top).x;
    const end = clientToDoc(box.right, box.top).x;
    g.strokeStyle = line; g.fillStyle = fg; g.font = font; g.textBaseline = 'top';
    g.beginPath();
    for (let v = Math.floor(start / step) * step; v <= end; v += step / 5) {
      const x = Math.round(docToClient(v, 0).x - box.left) + 0.5;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      g.moveTo(x, size); g.lineTo(x, major ? size - 8 : size - 4);
      if (major) { g.fillText(String(Math.round(v)), x + 3, 3); }
    }
    g.moveTo(0, size - 0.5); g.lineTo(w, size - 0.5);
    g.stroke();
    if (selBox) {
      g.fillStyle = accent;
      for (const v of [selBox.x, selBox.x + selBox.width]) {
        const x = docToClient(v, 0).x - box.left;
        const text = String(M.round(v, 1));
        const tw = g.measureText(text).width + 6;
        g.fillRect(x - tw / 2, 2, tw, 13);
        g.fillStyle = '#ffffff'; g.fillText(text, x - tw / 2 + 3, 3); g.fillStyle = accent;
      }
    }
  }
  // left
  {
    const h = box.height;
    const g = sizeCanvas(rulerLeft, size, h);
    g.fillStyle = bg; g.fillRect(0, 0, size, h);
    if (selBox) {
      const a = docToClient(0, selBox.y).y - box.top;
      const b = docToClient(0, selBox.y + selBox.height).y - box.top;
      g.fillStyle = accent; g.globalAlpha = 0.16; g.fillRect(0, a, size, b - a); g.globalAlpha = 1;
    }
    const start = clientToDoc(box.left, box.top).y;
    const end = clientToDoc(box.left, box.bottom).y;
    g.strokeStyle = line; g.fillStyle = fg; g.font = font; g.textBaseline = 'top';
    g.beginPath();
    for (let v = Math.floor(start / step) * step; v <= end; v += step / 5) {
      const y = Math.round(docToClient(0, v).y - box.top) + 0.5;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      g.moveTo(size, y); g.lineTo(major ? size - 8 : size - 4, y);
      if (major) {
        g.save(); g.translate(3, y - 3); g.rotate(-Math.PI / 2); g.fillText(String(Math.round(v)), 0, 0); g.restore();
      }
    }
    g.moveTo(size - 0.5, 0); g.lineTo(size - 0.5, h);
    g.stroke();
  }
}

store.on('selection', () => { if (view.rulers) { scheduleOverlays(); } });
store.on('change', () => { if (view.rulers) { scheduleOverlays(); } });
window.addEventListener('resize', scheduleOverlays);

// ---- the context menu, menus ---------------------------------------------------------------------------------------------------------

const hasSelection = () => store.selection.length > 0;
const storedSelection = () => store.selection.filter(id => !M.isVirtualId(id) && M.findNode(store.doc, id)?.type);
const selectedNodes = () => store.selectedNodes.filter(n => n?.type);

async function copyAs(kind) {
  const id = store.selection.at(-1);
  if (!id) { return; }
  try {
    if (kind === 'css') {
      const mod = await modules.inspect();
      if (!mod?.codeFor) { throw new Error(t('Js.Editor.InspectMissing')); }
      await writeClipboard(mod.codeFor(store.doc, id, 'css', { imageUrl }));
    } else if (kind === 'svg') {
      const svg = await svgString(store.doc, id, { inlineImages: true, imageUrl });
      await writeClipboard(svg);
    } else if (kind === 'png') {
      const mod = await modules.export();
      if (!mod?.exportNode) { throw new Error(t('Js.Editor.ExportMissing')); }
      const blob = await mod.exportNode(store.doc, id, { format: 'png', scale: 2, imageUrl });
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') { throw new Error(t('Js.Editor.ClipboardNoImage')); }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    }
    toast(t('Js.Editor.Copied'), 'success');
  } catch (err) {
    toast(err?.message || t('Js.Editor.CopyFailed'), 'danger');
  }
}

async function writeClipboard(text) {
  if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; }
  const area = el('textarea', { value: text, class: 'mf-offscreen' });
  document.body.append(area);
  area.select();
  document.execCommand('copy');
  area.remove();
}

function toggleVisible() {
  const ids = store.selection;
  if (!ids.length) { return; }
  const nodes = selectedNodes();
  const show = nodes.some(n => n.visible === false);
  editing.apply(d => {
    for (const id of ids) {
      if (M.isVirtualId(id)) { L.setOverride(d, id, { visible: show ? null : false }); continue; }
      const n = M.findNode(d, id);
      if (n) { n.visible = show; }
    }
  }, show ? t('Js.Editor.Step.Show') : t('Js.Editor.Step.Hide'));
}

function toggleLocked() {
  const ids = storedSelection();
  if (!ids.length) { return; }
  const lock = selectedNodes().some(n => !n.locked);
  editing.apply(d => { for (const id of ids) { const n = M.findNode(d, id); if (n) { n.locked = lock; } } }, lock ? t('Js.Editor.Step.Lock') : t('Js.Editor.Step.Unlock'));
  if (lock) { store.select([]); }
}

function swapFillStroke() {
  const ids = storedSelection();
  if (!ids.length) { return; }
  editing.apply(d => {
    for (const id of ids) {
      const n = M.findNode(d, id);
      if (!n || n.type === 'group') { continue; }
      const fills = n.fills ?? [];
      n.fills = n.strokes ?? [];
      n.strokes = fills;
      [n.fillStyleId, n.strokeStyleId] = [n.strokeStyleId ?? null, n.fillStyleId ?? null];
      if (n.strokes.length && !(Number(n.strokeWidth) > 0)) { n.strokeWidth = 1; }
    }
  }, t('Js.Editor.Step.Swap'));
}

function goToComponent() {
  const node = store.find(store.selection.at(-1));
  if (node?.type !== 'instance') { return; }
  const comp = M.findNode(store.doc, node.componentId);
  if (comp) { store.select([comp.id]); canvas?.zoomToSelection?.(); }
}

function selectAll() {
  const first = store.selection[0];
  const parent = first ? M.parentOf(store.doc, first) : null;
  const list = parent?.type && !M.isVirtualId(first) ? parent.children : store.page.children;
  store.select((list ?? []).filter(n => n.visible !== false && !n.locked).map(n => n.id));
}

function selectChildren() {
  const ids = [];
  for (const n of selectedNodes()) {
    const kids = n.type === 'instance' ? L.resolveInstance(store.doc, n) : (n.children ?? []);
    ids.push(...kids.filter(k => k.visible !== false).map(k => k.id));
  }
  if (ids.length) { store.select(ids); }
}

function selectParent() {
  const id = store.selection[0];
  if (!id) { return false; }
  const parent = M.parentOf(store.doc, id);
  if (parent?.type) { store.select([parent.id]); return true; }
  store.select([]);
  return true;
}

function selectSibling(step) {
  const id = store.selection.at(-1);
  if (!id) { return; }
  const parent = M.parentOf(store.doc, id);
  const list = parent?.type === 'instance' ? L.resolveInstance(store.doc, parent) : (parent?.children ?? []);
  if (!list.length) { return; }
  const at = list.findIndex(n => n.id === id);
  // the layer list shows the top first: Tab goes down the list (back in the children)
  const next = list[(at - step + list.length) % list.length];
  if (next) { store.select([next.id]); }
}

function nudge(dx, dy) {
  const ids = storedSelection();
  if (!ids.length) { return; }
  const top = M.topMost(store.doc, ids);
  const inAuto = top.filter(id => M.isAutoLayout(M.parentOf(store.doc, id)));
  const free = top.filter(id => !inAuto.includes(id));
  if (inAuto.length && !free.length) {
    // inside auto layout the arrows move a layer along the flow
    store.reorder(inAuto, dx + dy > 0 ? 'forward' : 'backward');
    return;
  }
  editing.apply(d => {
    for (const id of free) {
      const n = M.findNode(d, id);
      if (!n) { continue; }
      const inv = M.invert(M.parentMatrix(d, id));
      n.x = M.round((Number(n.x) || 0) + inv[0] * dx + inv[2] * dy);
      n.y = M.round((Number(n.y) || 0) + inv[1] * dx + inv[3] * dy);
    }
  }, t('Js.Editor.Step.Nudge'));
}

/** The commands of the menus and the keyboard. */
const commands = {
  // file
  'rename-file': { label: () => t('Js.Editor.Cmd.RenameFile'), icon: 'edit', run: () => renameFile() },
  'duplicate-file': { label: () => t('Js.Editor.Cmd.DuplicateFile'), icon: 'copy-plus', run: () => duplicateFile(), off: () => readonly },
  versions: { label: () => t('Js.Editor.Cmd.Versions'), icon: 'history', run: () => openVersions() },
  'save-version': { label: () => t('Js.Editor.Cmd.SaveVersion'), icon: 'save', shortcut: 'Mod+Alt+S', run: () => openVersions(true), off: () => readonly },
  'save-now': { label: () => t('Js.Editor.Cmd.SaveNow'), icon: 'save', shortcut: 'Mod+S', run: () => saveNow() },
  'export-json': { label: () => t('Js.Editor.Cmd.ExportJson'), icon: 'file-code', run: () => exportJson() },
  'export-frames': { label: () => t('Js.Editor.Cmd.ExportFrames'), icon: 'image-down', run: () => exportFrames() },
  'file-settings': { label: () => t('Js.Editor.Cmd.FileSettings'), icon: 'settings', run: () => { location.href = `/Files/Edit/${fileId}`; } },
  'back-project': { label: () => t('Js.Editor.Cmd.BackToProject'), icon: 'folder-open', run: () => { location.href = `/Projects/${data.file?.projectId}/Files`; } },
  'all-files': { label: () => t('Js.Editor.Cmd.AllFiles'), icon: 'files', run: () => { location.href = '/Files'; } },
  // edit
  undo: { label: () => (store.canUndo ? t('Js.Editor.UndoWhat', store.undoLabel) : t('Js.Editor.Undo')), icon: 'undo', shortcut: 'Mod+Z', run: () => store.undo(), off: () => !store.canUndo },
  redo: { label: () => (store.canRedo ? t('Js.Editor.RedoWhat', store.redoLabel) : t('Js.Editor.Redo')), icon: 'redo', shortcut: 'Mod+Shift+Z', run: () => store.redo(), off: () => !store.canRedo },
  cut: { label: () => t('Js.Editor.Cmd.Cut'), icon: 'cut', shortcut: 'Mod+X', run: () => store.cut(), off: () => readonly || !storedSelection().length },
  copy: { label: () => t('Js.Editor.Cmd.Copy'), icon: 'copy', shortcut: 'Mod+C', run: () => store.copy(), off: () => !hasSelection() },
  paste: { label: () => t('Js.Editor.Cmd.Paste'), icon: 'paste', shortcut: 'Mod+V', run: () => store.paste(), off: () => readonly },
  duplicate: { label: () => t('Js.Editor.Cmd.Duplicate'), icon: 'copy-plus', shortcut: 'Mod+D', run: () => store.duplicate(), off: () => readonly || !storedSelection().length },
  delete: { label: () => t('Js.Editor.Cmd.Delete'), icon: 'trash', shortcut: 'Delete', run: () => store.remove(), off: () => readonly || !storedSelection().length, danger: true },
  'select-all': { label: () => t('Js.Editor.Cmd.SelectAll'), icon: 'mouse-pointer-2', shortcut: 'Mod+A', run: () => selectAll() },
  'select-none': { label: () => t('Js.Editor.Cmd.SelectNone'), icon: 'x', shortcut: 'Esc', run: () => store.select([]), off: () => !hasSelection() },
  'rename-layer': { label: () => t('Js.Editor.Cmd.RenameLayer'), icon: 'type', shortcut: 'F2', run: () => panels.rename(store.selection.at(-1)), off: () => readonly || storedSelection().length !== 1 },
  'copy-css': { label: () => t('Js.Editor.Cmd.CopyCss'), icon: 'code-xml', run: () => copyAs('css'), off: () => !hasSelection() },
  'copy-svg': { label: () => t('Js.Editor.Cmd.CopySvg'), icon: 'file-code', run: () => copyAs('svg'), off: () => !hasSelection() },
  'copy-png': { label: () => t('Js.Editor.Cmd.CopyPng'), icon: 'image', shortcut: 'Mod+Shift+C', run: () => copyAs('png'), off: () => !hasSelection() },
  'swap-fill-stroke': { label: () => t('Js.Editor.Cmd.SwapFillStroke'), icon: 'replace', shortcut: 'Shift+X', run: () => swapFillStroke(), off: () => readonly || !storedSelection().length },
  // view
  'zoom-in': { label: () => t('Js.Editor.Cmd.ZoomIn'), icon: 'zoom-in', shortcut: 'Mod+=', run: zoomIn },
  'zoom-out': { label: () => t('Js.Editor.Cmd.ZoomOut'), icon: 'zoom-out', shortcut: 'Mod+-', run: zoomOut },
  'zoom-fit': { label: () => t('Js.Editor.Cmd.ZoomFit'), icon: 'maximize', shortcut: 'Mod+0', run: zoomFit },
  'zoom-100': { label: () => t('Js.Editor.Cmd.Zoom100'), icon: 'search', shortcut: 'Mod+1', run: () => zoomTo(1) },
  'zoom-selection': { label: () => t('Js.Editor.Cmd.ZoomSelection'), icon: 'focus', shortcut: 'Mod+2', run: zoomSelection, off: () => !hasSelection() },
  'zoom-50': { label: () => t('Js.Editor.Cmd.Zoom50'), run: () => zoomTo(0.5) },
  'zoom-200': { label: () => t('Js.Editor.Cmd.Zoom200'), run: () => zoomTo(2) },
  'pixel-grid': { label: () => t('Js.Editor.Cmd.PixelGrid'), checked: () => !!view.pixelGrid, shortcut: "Shift+'", run: () => setView('pixelGrid', !view.pixelGrid) },
  'layout-grids': { label: () => t('Js.Editor.Cmd.LayoutGrids'), checked: () => !!view.layoutGrids, shortcut: 'Mod+Shift+4', run: () => setView('layoutGrids', !view.layoutGrids) },
  rulers: { label: () => t('Js.Editor.Cmd.Rulers'), checked: () => !!view.rulers, shortcut: 'Shift+R', run: () => setView('rulers', !view.rulers) },
  'snap-objects': { label: () => t('Js.Editor.Cmd.SnapObjects'), checked: () => !!view.snapping, run: () => setView('snapping', !view.snapping) },
  'snap-pixels': { label: () => t('Js.Editor.Cmd.SnapPixels'), checked: () => !!view.pixelSnap, run: () => setView('pixelSnap', !view.pixelSnap) },
  'toggle-ui': { label: () => t('Js.Editor.Cmd.ToggleUi'), icon: 'sidebar', shortcut: 'Mod+\\', run: () => root.classList.toggle('is-ui-hidden') },
  'next-page': { label: () => t('Js.Editor.Cmd.NextPage'), icon: 'chevron-down', shortcut: 'PageDown', run: () => stepPage(1), off: () => store.doc.pages.length < 2 },
  'previous-page': { label: () => t('Js.Editor.Cmd.PreviousPage'), icon: 'chevron-up', shortcut: 'PageUp', run: () => stepPage(-1), off: () => store.doc.pages.length < 2 },
  present: { label: () => t('Js.Editor.Cmd.Present'), icon: 'play', shortcut: 'Mod+Alt+Enter', run: () => present() },
  // object
  group: { label: () => t('Js.Editor.Cmd.Group'), icon: 'group', shortcut: 'Mod+G', run: () => store.group(), off: () => readonly || !storedSelection().length },
  ungroup: { label: () => t('Js.Editor.Cmd.Ungroup'), icon: 'ungroup', shortcut: 'Mod+Shift+G', run: () => store.ungroup(), off: () => readonly || !selectedNodes().some(n => n.type === 'group' || n.type === 'frame') },
  'frame-selection': { label: () => t('Js.Editor.Cmd.FrameSelection'), icon: 'frame', shortcut: 'Mod+Alt+G', run: () => store.frameSelection(), off: () => readonly || !storedSelection().length },
  'auto-layout': { label: () => t('Js.Editor.Cmd.AutoLayout'), icon: 'auto-layout', shortcut: 'Shift+A', run: () => store.addAutoLayout(), off: () => readonly || !storedSelection().length },
  component: { label: () => t('Js.Editor.Cmd.Component'), icon: 'component', shortcut: 'Mod+Alt+K', run: () => store.createComponent(), off: () => readonly || !storedSelection().length },
  detach: { label: () => t('Js.Editor.Cmd.Detach'), icon: 'unlink-2', shortcut: 'Mod+Alt+B', run: () => store.detachInstance(), off: () => readonly || !selectedNodes().some(n => n.type === 'instance' && !M.isVirtualId(n.id)) },
  'go-component': { label: () => t('Js.Editor.GoToComponent'), icon: 'component', run: goToComponent, off: () => store.find(store.selection.at(-1))?.type !== 'instance' },
  'bring-front': { label: () => t('Js.Editor.Cmd.BringFront'), icon: 'bring-to-front', shortcut: 'Mod+Shift+]', run: () => store.reorder(null, 'front'), off: () => readonly || !storedSelection().length },
  'bring-forward': { label: () => t('Js.Editor.Cmd.BringForward'), icon: 'chevron-up', shortcut: 'Mod+]', run: () => store.reorder(null, 'forward'), off: () => readonly || !storedSelection().length },
  'send-backward': { label: () => t('Js.Editor.Cmd.SendBackward'), icon: 'chevron-down', shortcut: 'Mod+[', run: () => store.reorder(null, 'backward'), off: () => readonly || !storedSelection().length },
  'send-back': { label: () => t('Js.Editor.Cmd.SendBack'), icon: 'send-to-back', shortcut: 'Mod+Shift+[', run: () => store.reorder(null, 'back'), off: () => readonly || !storedSelection().length },
  'toggle-visible': { label: () => t('Js.Editor.Cmd.ShowHide'), icon: 'eye', shortcut: 'Mod+Shift+H', run: toggleVisible, off: () => readonly || !hasSelection() },
  'toggle-lock': { label: () => t('Js.Editor.Cmd.LockUnlock'), icon: 'lock', shortcut: 'Mod+Shift+L', run: toggleLocked, off: () => readonly || !storedSelection().length },
  'align-left': { label: () => t('Js.Editor.Align.Left'), icon: 'object-align-left', shortcut: 'Alt+A', run: () => store.align('left'), off: () => readonly || !storedSelection().length },
  'align-center': { label: () => t('Js.Editor.Align.Center'), icon: 'object-align-center', shortcut: 'Alt+H', run: () => store.align('center'), off: () => readonly || !storedSelection().length },
  'align-right': { label: () => t('Js.Editor.Align.Right'), icon: 'object-align-right', shortcut: 'Alt+D', run: () => store.align('right'), off: () => readonly || !storedSelection().length },
  'align-top': { label: () => t('Js.Editor.Align.Top'), icon: 'object-align-top', shortcut: 'Alt+W', run: () => store.align('top'), off: () => readonly || !storedSelection().length },
  'align-middle': { label: () => t('Js.Editor.Align.Middle'), icon: 'object-align-middle', shortcut: 'Alt+V', run: () => store.align('middle'), off: () => readonly || !storedSelection().length },
  'align-bottom': { label: () => t('Js.Editor.Align.Bottom'), icon: 'object-align-bottom', shortcut: 'Alt+S', run: () => store.align('bottom'), off: () => readonly || !storedSelection().length },
  'distribute-h': { label: () => t('Js.Editor.Distribute.Horizontal'), icon: 'distribute-horizontal', shortcut: 'Alt+Shift+H', run: () => store.distribute('horizontal'), off: () => readonly || storedSelection().length < 3 },
  'distribute-v': { label: () => t('Js.Editor.Distribute.Vertical'), icon: 'distribute-vertical', shortcut: 'Alt+Shift+V', run: () => store.distribute('vertical'), off: () => readonly || storedSelection().length < 3 },
  // help
  shortcuts: { label: () => t('Js.Editor.Cmd.Shortcuts'), icon: 'keyboard', shortcut: 'Mod+/', run: () => openShortcuts() },
  about: { label: () => t('Js.Editor.Cmd.About'), icon: 'info', run: () => { location.href = '/About'; } },
};

function item(id, extra = {}) {
  const c = commands[id];
  if (!c) { return null; }
  return {
    label: c.label(), icon: c.checked ? undefined : c.icon, shortcut: c.shortcut, danger: c.danger,
    checked: c.checked ? c.checked() : undefined, disabled: c.off ? c.off() : false, action: c.run, ...extra,
  };
}

function mainMenuItems() {
  return [
    { label: t('Js.Editor.Menu.File'), icon: 'file', items: [
      item('save-now'), item('rename-file'), item('duplicate-file'), 'sep', item('versions'), item('save-version'), 'sep',
      item('export-frames'), item('export-json'), 'sep', item('file-settings'), item('back-project'), item('all-files'),
    ] },
    { label: t('Js.Editor.Menu.Edit'), icon: 'edit', items: [
      item('undo'), item('redo'), 'sep', item('cut'), item('copy'), item('paste'), item('duplicate'), item('delete'), 'sep',
      item('select-all'), item('select-none'), item('rename-layer'), 'sep',
      { label: t('Js.Editor.Menu.CopyAs'), icon: 'clipboard', items: [item('copy-css'), item('copy-svg'), item('copy-png')] },
      item('swap-fill-stroke'),
    ] },
    { label: t('Js.Editor.Menu.View'), icon: 'eye', items: [
      item('zoom-in'), item('zoom-out'), item('zoom-fit'), item('zoom-100'), item('zoom-selection'), 'sep',
      item('pixel-grid'), item('layout-grids'), item('rulers'), 'sep', item('snap-objects'), item('snap-pixels'), 'sep',
      item('toggle-ui'), item('previous-page'), item('next-page'),
    ] },
    { label: t('Js.Editor.Menu.Object'), icon: 'shapes', items: [
      item('group'), item('ungroup'), item('frame-selection'), item('auto-layout'), 'sep', item('component'), item('detach'), item('go-component'), 'sep',
      { label: t('Js.Editor.Menu.Align'), icon: 'object-align-left', items: [item('align-left'), item('align-center'), item('align-right'), 'sep', item('align-top'), item('align-middle'), item('align-bottom'), 'sep', item('distribute-h'), item('distribute-v')] },
      { label: t('Js.Editor.Menu.Arrange'), icon: 'bring-to-front', items: [item('bring-front'), item('bring-forward'), item('send-backward'), item('send-back')] },
      'sep', item('toggle-visible'), item('toggle-lock'),
    ] },
    { label: t('Js.Editor.Menu.Prototype'), icon: 'play', items: [item('present'), { label: t('Js.Editor.Cmd.PrototypeTab'), icon: 'workflow', action: () => { panels.setRightTab('prototype'); openSheet('right'); } }] },
    'sep',
    data.ai ? { label: t('Js.Editor.Cmd.Ai'), icon: 'sparkles', action: () => openAi() } : null,
    data.ai ? { label: t('Js.Editor.Cmd.AiHistory'), icon: 'history', action: () => openAiJournal() } : null,
    data.ai ? 'sep' : null,
    { label: t('Js.Editor.Cmd.Account'), icon: 'user-circle', action: () => { location.href = '/Account'; } },
    item('shortcuts'), item('about'),
  ];
}

$('[data-action="main-menu"]').addEventListener('click', e => openMenu(mainMenuItems(), { anchor: e.currentTarget, label: t('Js.Editor.Menu.Main') }));

$('[data-action="zoom-menu"]').addEventListener('click', e => openMenu([
  item('zoom-in'), item('zoom-out'), 'sep', item('zoom-fit'), item('zoom-selection'), item('zoom-50'), item('zoom-100'), item('zoom-200'), 'sep',
  item('pixel-grid'), item('layout-grids'), item('rulers'), 'sep', item('snap-objects'), item('snap-pixels'),
], { anchor: e.currentTarget, align: 'end' }));

$('[data-action="account-menu"]').addEventListener('click', e => openMenu([
  { heading: data.me?.name ?? '' },
  item('all-files'), item('back-project'),
  { label: t('Js.Editor.Cmd.Account'), icon: 'user-circle', action: () => { location.href = '/Account'; } },
  'sep', item('shortcuts'), item('about'),
], { anchor: e.currentTarget, align: 'end' }));

// phones: what does not fit into the bar (the comment tool is not in the tool bar there either)
$('[data-action="more-menu"]').addEventListener('click', e => openMenu([
  item('present'),
  { label: t('Js.Editor.Share'), icon: 'share-2', action: () => openShare($('[data-action="more-menu"]')) },
  { label: TOOL_NAMES().comment, icon: TOOL_ICONS.comment, checked: store.tool === 'comment' ? true : undefined, action: () => setTool(store.tool === 'comment' ? 'move' : 'comment') },
  data.ai ? { label: t('Js.Editor.Cmd.Ai'), icon: 'sparkles', action: () => openAi() } : null,
  'sep',
  item('zoom-fit'), item('zoom-selection'), item('zoom-100'),
  'sep',
  ...mainMenuItems().filter(x => x && x !== 'sep' && x.items),
], { anchor: e.currentTarget, align: 'end' }));

function stepPage(step) {
  const pages = store.doc.pages;
  const at = pages.findIndex(p => p.id === store.pageId);
  const next = pages[(at + step + pages.length) % pages.length];
  if (next) { store.setPage(next.id); }
}

/** The context menu of the canvas or of a layer row. */
function contextMenu(ev, id = null, source = 'canvas') {
  ev.preventDefault?.();
  if (id && !store.selection.includes(id)) { store.select([id]); }
  // "Paste here" pastes at the pointer on the canvas; from a layer row it pastes next to the selection
  const at = source === 'canvas' ? clientToDoc(ev.clientX, ev.clientY) : null;
  const any = hasSelection();
  const node = any ? store.find(store.selection.at(-1)) : null;
  const items = any ? [
    item('copy'), { label: at ? t('Js.Editor.Cmd.PasteHere') : t('Js.Editor.Cmd.Paste'), icon: 'paste', disabled: readonly, action: () => store.paste({ at }) }, item('duplicate'), item('delete'),
    'sep',
    item('group'), item('ungroup'), item('frame-selection'), item('auto-layout'),
    node?.type === 'instance' ? item('go-component') : item('component'),
    node?.type === 'instance' ? item('detach') : null,
    'sep',
    item('bring-front'), item('bring-forward'), item('send-backward'), item('send-back'),
    'sep',
    item('toggle-visible'), item('toggle-lock'), source === 'layers' ? item('rename-layer') : null,
    'sep',
    { label: t('Js.Editor.Menu.CopyAs'), icon: 'clipboard', items: [item('copy-css'), item('copy-svg'), item('copy-png')] },
    item('zoom-selection'),
  ] : [
    { label: at ? t('Js.Editor.Cmd.PasteHere') : t('Js.Editor.Cmd.Paste'), icon: 'paste', disabled: readonly, action: () => store.paste({ at }) },
    item('select-all'),
    'sep',
    item('zoom-fit'), item('zoom-100'),
    'sep',
    item('pixel-grid'), item('layout-grids'), item('rulers'),
  ];
  openMenu(items, { at: { x: ev.clientX, y: ev.clientY } });
}

// ---- the keyboard ------------------------------------------------------------------------------------------------------------------

const CODE_KEYS = {
  BracketLeft: '[', BracketRight: ']', Equal: '=', Minus: '-', Slash: '/', Backslash: '\\', Quote: "'", Semicolon: ';', Comma: ',', Period: '.',
  NumpadAdd: '=', NumpadSubtract: '-', Digit0: '0', Digit1: '1', Digit2: '2', Digit3: '3', Digit4: '4', Digit5: '5', Digit6: '6', Digit7: '7', Digit8: '8', Digit9: '9',
};

/**
 * The combination of a key event as the commands name it ("Mod+Shift+G"). `byKey`: the character the layout typed (so Ctrl+Z is
 * Ctrl+Z on a German keyboard, where the key sits where Y is elsewhere); otherwise the physical key (Alt+A on a Mac types "å",
 * Shift+] types "}").
 */
function comboOf(e, byKey = true) {
  const parts = [];
  if (isMac ? e.metaKey : e.ctrlKey) { parts.push('Mod'); }
  if (e.altKey) { parts.push('Alt'); }
  if (e.shiftKey) { parts.push('Shift'); }
  let key;
  if (!byKey && /^Key[A-Z]$/.test(e.code)) { key = e.code.slice(3); }
  else if (!byKey && CODE_KEYS[e.code]) { key = CODE_KEYS[e.code]; }
  else { key = e.key.length === 1 ? e.key.toUpperCase() : e.key; }
  if (key === 'Escape') { key = 'Esc'; }
  if (key === 'Backspace') { key = 'Delete'; }
  parts.push(key);
  return parts.join('+');
}

/** Looks a key event up in a table of combinations: by the typed character first, by the physical key when it typed no letter. */
function lookup(table, e) {
  const typed = comboOf(e, true);
  if (table.has(typed)) { return table.get(typed); }
  if (/^[a-z]$/i.test(e.key)) { return null; }
  return table.get(comboOf(e, false)) ?? null;
}

const byShortcut = new Map();
for (const [id, c] of Object.entries(commands)) { if (c.shortcut) { byShortcut.set(c.shortcut, id); } }
// more keys for the same commands
for (const [combo, id] of [
  ['Mod+Y', 'redo'], ['Shift+1', 'zoom-fit'], ['Shift+2', 'zoom-selection'], ['Shift+0', 'zoom-100'], ['=', 'zoom-in'], ['-', 'zoom-out'], ['+', 'zoom-in'],
  ['Mod+Shift+=', 'zoom-in'], ['Mod++', 'zoom-in'], ['Mod+Shift++', 'zoom-in'], ['Shift+?', 'shortcuts'], ['?', 'shortcuts'], ['Mod+Alt+C', 'copy-css'],
]) { byShortcut.set(combo, id); }

const TOOL_BY_KEY = new Map(Object.entries({
  V: 'move', H: 'hand', F: 'frame', R: 'rect', O: 'ellipse', L: 'line', 'Shift+L': 'arrow', P: 'pen', T: 'text', C: 'comment', 'Mod+Shift+K': 'image',
}));

window.addEventListener('keydown', e => {
  if (e.defaultPrevented || presenting || isTyping(e.target) || e.isComposing) { return; }
  if (document.querySelector('dialog[open]')) { return; }
  if (menuOpen()) { return; }
  const combo = comboOf(e);
  // the clipboard keys are left to the copy / cut / paste events
  if (['Mod+C', 'Mod+X', 'Mod+V'].includes(combo) || ['Mod+C', 'Mod+X', 'Mod+V'].includes(comboOf(e, false))) { return; }
  if (combo === 'Esc') {
    if (popoverOpen()) { return; }
    if (store.tool !== 'move' && store.tool !== 'hand') { setTool('move'); e.preventDefault(); return; }
    if (hasSelection()) { selectParent(); e.preventDefault(); }
    return;
  }
  // a key held down (auto repeat) does not switch tools again and again
  const tool = e.repeat ? null : lookup(TOOL_BY_KEY, e);
  if (tool) { e.preventDefault(); setTool(tool); return; }
  const id = lookup(byShortcut, e);
  if (id) {
    const c = commands[id];
    e.preventDefault();
    if (!c.off || !c.off()) { c.run(); }
    return;
  }
  const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  const arrow = arrows[e.key];
  if (arrow && !e.altKey && !(isMac ? e.metaKey : e.ctrlKey) && hasSelection() && !readonly) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    nudge(arrow[0] * step, arrow[1] * step);
    return;
  }
  if (e.key === 'Enter' && hasSelection()) {
    e.preventDefault();
    if (e.shiftKey) { selectParent(); } else { selectChildren(); }
    return;
  }
  if (e.key === 'Tab' && hasSelection() && document.activeElement === document.body) {
    e.preventDefault();
    selectSibling(e.shiftKey ? -1 : 1);
  }
});

// ---- the clipboard -------------------------------------------------------------------------------------------------------------------

const clipboardTarget = e => !presenting && !isTyping(e.target) && !document.querySelector('dialog[open]');
document.addEventListener('copy', e => {
  if (!clipboardTarget(e) || !hasSelection()) { return; }
  const text = store.copy();
  if (text) { e.clipboardData?.setData('text/plain', text); e.preventDefault(); }
});
document.addEventListener('cut', e => {
  if (!clipboardTarget(e) || readonly || !storedSelection().length) { return; }
  const text = store.cut();
  if (text) { e.clipboardData?.setData('text/plain', text); e.preventDefault(); }
});
document.addEventListener('paste', e => {
  if (!clipboardTarget(e) || readonly) { return; }
  e.preventDefault();
  const files = [...(e.clipboardData?.files ?? [])].filter(f => f.type.startsWith('image/'));
  const text = e.clipboardData?.getData('text/plain') ?? '';
  if (files.length && !text.includes('matfig/clipboard')) {
    files.forEach(f => placeImage(f));
    return;
  }
  store.paste({ text });
});

// ---- drops on the canvas -------------------------------------------------------------------------------------------------------------

const dropTypes = e => [...(e.dataTransfer?.types ?? [])];
stage.addEventListener('dragover', e => {
  const types = dropTypes(e);
  if (readonly || !(types.includes(COMPONENT_DRAG_TYPE) || types.includes(IMAGE_DRAG_TYPE) || types.includes('Files'))) { return; }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  stage.classList.add('is-drop');
});
stage.addEventListener('dragleave', e => { if (!stage.contains(e.relatedTarget)) { stage.classList.remove('is-drop'); } });
// the canvas takes drops itself (into the frame under the pointer); this is the fallback for the rest of the stage (rulers, pins)
stage.addEventListener('drop', async e => {
  stage.classList.remove('is-drop');
  if (readonly || e.defaultPrevented) { return; }
  const types = dropTypes(e);
  if (!(types.includes(COMPONENT_DRAG_TYPE) || types.includes(IMAGE_DRAG_TYPE) || types.includes('Files'))) { return; }
  e.preventDefault();
  const at = clientToDoc(e.clientX, e.clientY);
  const comp = e.dataTransfer.getData(COMPONENT_DRAG_TYPE);
  if (comp) { insertInstance(comp, at); return; }
  const image = e.dataTransfer.getData(IMAGE_DRAG_TYPE);
  if (image) {
    let id = null;
    try { id = JSON.parse(image)?.id ?? null; } catch { id = image; }
    const list = await images.list();
    const img = list.find(i => String(i.id) === String(id));
    if (img) { insertImageNode(img, at); }
    return;
  }
  const files = [...(e.dataTransfer.files ?? [])].filter(f => f.type.startsWith('image/'));
  let p = at;
  for (const f of files) {
    await placeImage(f, p);
    p = p ? { x: p.x + 24, y: p.y + 24 } : null;
  }
});

// ---- the status line, the empty page -----------------------------------------------------------------------------------------------

const statusEl = $('[data-status]');
let statusTimer = 0;
function status(text, ms = 0) {
  clearTimeout(statusTimer);
  statusEl.textContent = text || '';
  statusEl.hidden = !text;
  if (text && ms) { statusTimer = setTimeout(() => { statusEl.hidden = true; }, ms); }
}

const emptyHint = $('[data-empty-hint]');
function showEmptyHint() {
  const empty = !store.page.children.length && !readonly && !presenting;
  emptyHint.hidden = !empty;
  if (!empty || emptyHint.childElementCount) { return; }
  const quick = ['iphone-16', 'ipad', 'desktop'].map(id => M.framePreset(id)).filter(Boolean);
  emptyHint.append(
    el('div', { class: 'mf-empty-hint__card' },
      icon('frame', 'mf-empty-hint__icon'),
      el('h2', { text: t('Js.Editor.Empty.Title') }),
      el('p', { text: t('Js.Editor.Empty.Text') }),
      el('div', { class: 'mf-empty-hint__presets' }, quick.map(p => el('button', {
        type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm', on: { click: () => insertFramePreset(p) },
      }, icon(p.group === 'phone' ? 'smartphone' : (p.group === 'tablet' ? 'tablet' : 'monitor')), el('span', { text: `${M.presetName(p)}` })))),
      data.ai ? el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm', on: { click: () => openAi('generate') } }, icon('sparkles'), el('span', { text: t('Js.Editor.Empty.Ai') })) : null));
}
store.on('change', e => { if (e.kind !== 'preview') { showEmptyHint(); } });
store.on('page', showEmptyHint);

// ---- rename and duplicate the file -------------------------------------------------------------------------------------------------

const titleBtn = $('[data-action="rename-file"]');
function renameFile() {
  if (readonly) { return; }
  const input = el('input', { class: 'mf-title__input', type: 'text', value: fileName, spellcheck: false, attrs: { 'aria-label': t('Js.Editor.Cmd.RenameFile'), maxlength: '200' } });
  titleBtn.hidden = true;
  titleBtn.after(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async ok => {
    if (done) { return; }
    done = true;
    const name = input.value.trim();
    input.remove();
    titleBtn.hidden = false;
    if (!ok || !name || name === fileName) { return; }
    titleBtn.textContent = name;
    const r = await api('POST', handler('Rename'), new URLSearchParams({ name }));
    if (r.ok) {
      fileName = r.data?.name ?? name;
      titleBtn.textContent = fileName;
      document.title = document.title.replace(/^[^·]*·/, `${fileName} ·`);
    } else {
      titleBtn.textContent = fileName;
      toast(r.data?.error || t('Js.Editor.RenameFailed'), 'danger');
    }
  };
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}
titleBtn.addEventListener('click', renameFile);

async function duplicateFile() {
  const tab = window.open('about:blank', '_blank');
  await store.saveNow();
  const r = await api('POST', handler('Duplicate'));
  if (!r.ok) {
    tab?.close();
    toast(r.data?.error || t('Js.Editor.DuplicateFailed'), 'danger');
    return;
  }
  toast(t('Js.Editor.Duplicated', r.data.name), 'success');
  if (tab) { tab.location.href = r.data.url; } else { location.href = r.data.url; }
}

async function saveNow() {
  const ok = await store.saveNow();
  if (ok) { status(t('Js.Editor.Save.Saved'), 1500); }
}

// ---- export ------------------------------------------------------------------------------------------------------------------------

function exportJson() {
  const blob = new Blob([JSON.stringify(store.doc, null, 2)], { type: 'application/json' });
  const name = `${(fileName || 'design').replace(/[\\/:*?"<>|]+/g, '-')}.matfig.json`;
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function exportFrames() {
  const mod = await modules.export();
  if (!mod?.exportFrames) { toast(t('Js.Editor.ExportMissing'), 'danger'); return; }
  if (!M.topLevelFrames(store.page).length) { toast(t('Js.Editor.NoFrames'), 'info'); return; }
  status(t('Js.Editor.Exporting'));
  try {
    const file = await mod.exportFrames(store.doc, store.pageId, { format: 'png', scale: 2, imageUrl, name: `${fileName} – ${store.page.name}` });
    mod.downloadBlob(file.blob, file.name);
    status(t('Js.Editor.Exported'), 2000);
  } catch (err) {
    status('');
    toast(err?.message || t('Js.Editor.ExportFailed'), 'danger');
  }
}

async function exportSelection() {
  const mod = await modules.export();
  if (!mod?.exportAll) { toast(t('Js.Editor.ExportMissing'), 'danger'); return; }
  const ids = store.selection.filter(id => M.findNode(store.doc, id)?.type);
  status(t('Js.Editor.Exporting'));
  try {
    for (const id of ids) {
      const file = await mod.exportAll(store.doc, id, { imageUrl });
      mod.downloadBlob(file.blob, file.name);
    }
    status(t('Js.Editor.Exported'), 2000);
  } catch (err) {
    status('');
    toast(err?.message || t('Js.Editor.ExportFailed'), 'danger');
  }
}

// ---- versions ------------------------------------------------------------------------------------------------------------------------

let versionsDialog = null;
const dateText = iso => {
  try { return new Intl.DateTimeFormat(language(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)); } catch { return iso; }
};

async function openVersions(focusSave = false) {
  if (!versionsDialog) {
    versionsDialog = el('dialog', { class: 'mat-dialog mat-dialog--lg mf-versions', attrs: { 'aria-labelledby': 'mf-versions-title' } });
    root.append(versionsDialog);
    versionsDialog.addEventListener('click', e => { if (e.target.closest('[data-versions-close]')) { window.MatUi?.dialog.close(versionsDialog); } });
  }
  const list = el('div', { class: 'mf-versions__list', attrs: { role: 'list' } }, el('div', { class: 'mf-panel-empty' }, el('span', { class: 'mat-spinner mat-spinner--sm' })));
  const name = el('input', { class: 'mat-input', type: 'text', placeholder: t('Js.Editor.Version.NamePlaceholder'), attrs: { maxlength: '200', 'aria-label': t('Js.Editor.Version.Name') } });
  const description = el('input', { class: 'mat-input', type: 'text', placeholder: t('Js.Editor.Version.DescriptionPlaceholder'), attrs: { maxlength: '1000', 'aria-label': t('Js.Editor.Version.Description') } });
  const saveBtn = el('button', { type: 'submit', class: 'mat-btn mat-btn--primary', disabled: readonly }, icon('save'), el('span', { text: t('Js.Editor.Version.Save') }));
  const form = el('form', { class: 'mf-versions__form' },
    el('div', { class: 'mf-versions__fields' }, name, description), saveBtn);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!name.value.trim()) { name.focus(); return; }
    saveBtn.disabled = true;
    await store.saveNow();
    const r = await api('POST', `/live/files/${fileId}/versions`, { name: name.value.trim(), description: description.value.trim() });
    saveBtn.disabled = false;
    if (r.ok) {
      name.value = '';
      description.value = '';
      toast(t('Js.Editor.Version.Saved'), 'success');
      fill();
    } else {
      toast(r.data?.error || t('Js.Editor.Version.Failed'), 'danger');
    }
  });
  clear(versionsDialog).append(
    el('div', { class: 'mat-dialog__head' },
      el('h2', { class: 'mat-dialog__title', id: 'mf-versions-title' }, icon('history'), el('span', { text: t('Js.Editor.Versions') })),
      el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--icon mat-dialog__close', attrs: { 'aria-label': t('Js.Editor.Close'), 'data-versions-close': '' } }, icon('x'))),
    el('div', { class: 'mat-dialog__body' },
      el('p', { class: 'mf-versions__lead', text: t('Js.Editor.Version.Lead') }),
      readonly ? null : form, list),
    el('div', { class: 'mat-dialog__foot' }, el('div', { class: 'mat-btn-row' },
      el('button', { type: 'button', class: 'mat-btn mat-btn--secondary', attrs: { 'data-versions-close': '' } }, t('Js.Editor.Close')),
      el('a', { class: 'mat-btn mat-btn--ghost', href: `/Files/${fileId}/Versions` }, icon('external'), el('span', { text: t('Js.Editor.Version.AllTab') })))));

  async function fill() {
    const r = await api('GET', `/live/files/${fileId}/versions`);
    clear(list);
    const versions = r.ok ? (r.data?.versions ?? []) : [];
    if (!r.ok) { list.append(el('p', { class: 'mf-panel-empty', text: t('Js.Editor.Version.LoadFailed') })); return; }
    if (!versions.length) { list.append(el('div', { class: 'mf-panel-empty' }, icon('history'), el('p', { text: t('Js.Editor.Version.None') }))); return; }
    for (const v of versions) {
      const restore = el('button', {
        type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm', disabled: readonly,
        on: { click: () => restoreVersion(v) },
      }, icon('restore'), el('span', { text: t('Js.Editor.Version.Restore') }));
      const remove = el('button', {
        type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--icon mat-btn--sm', disabled: readonly,
        attrs: { 'aria-label': t('Js.Editor.Version.Delete'), 'data-tip': t('Js.Editor.Version.Delete') },
        on: {
          click: async () => {
            if (!(await confirm(t('Js.Editor.Version.DeleteConfirm', v.name), { danger: true, ok: t('Js.Editor.Delete') }))) { return; }
            const d = await api('DELETE', `/live/files/${fileId}/versions/${v.id}`);
            if (d.ok) { fill(); } else { toast(d.data?.error || t('Js.Editor.Version.Failed'), 'danger'); }
          },
        },
      }, icon('trash'));
      list.append(el('div', { class: ['mf-version', v.isAuto ? 'is-auto' : ''], attrs: { role: 'listitem' } },
        el('img', { class: 'mf-version__thumb', src: `/thumb/versions/${v.id}.svg`, alt: '', loading: 'lazy' }),
        el('div', { class: 'mf-version__text' },
          el('strong', { text: v.isAuto ? t('Js.Editor.Version.Auto') : v.name }),
          v.description ? el('span', { class: 'mf-version__desc', text: v.description }) : null,
          el('small', { text: dateText(v.createDate) })),
        el('div', { class: 'mf-version__actions' }, restore, remove)));
    }
  }

  window.MatUi?.dialog.open(versionsDialog);
  fill();
  if (focusSave && !readonly) { requestAnimationFrame(() => name.focus()); }
}

async function restoreVersion(v) {
  if (!(await confirm(t('Js.Editor.Version.RestoreConfirm', v.isAuto ? t('Js.Editor.Version.Auto') : v.name), { ok: t('Js.Editor.Version.Restore') }))) { return; }
  const saved = await store.saveNow();
  if (!saved && store.dirty) { toast(t('Js.Editor.Version.SaveFirst'), 'danger'); return; }
  const r = await api('POST', `/live/files/${fileId}/versions/${v.id}/restore`);
  if (!r.ok || !r.data?.doc) { toast(r.data?.error || t('Js.Editor.Version.Failed'), 'danger'); return; }
  store.replaceDoc(r.data.doc, r.data.revision, t('Js.Editor.Step.RestoreVersion'));
  window.MatUi?.dialog.close(versionsDialog);
  toast(t('Js.Editor.Version.Restored'), 'success');
}

// ---- shortcuts dialog ----------------------------------------------------------------------------------------------------------------

let shortcutsDialog = null;
function openShortcuts() {
  if (!shortcutsDialog) {
    const groups = [
      [t('Js.Editor.Menu.Tools'), [['move', 'V'], ['hand', 'H'], ['frame', 'F'], ['rect', 'R'], ['ellipse', 'O'], ['line', 'L'], ['arrow', 'Shift+L'], ['pen', 'P'], ['text', 'T'], ['comment', 'C'], ['image', 'Mod+Shift+K']]
        .map(([tool, key]) => [TOOL_NAMES()[tool], key])],
      [t('Js.Editor.Menu.Edit'), [[t('Js.Editor.Undo'), 'Mod+Z'], [t('Js.Editor.Redo'), 'Mod+Shift+Z']]
        .concat(['copy', 'paste', 'cut', 'duplicate', 'delete', 'select-all', 'rename-layer', 'swap-fill-stroke', 'save-now'].map(id => [commands[id].label(), commands[id].shortcut]))
        .concat([[t('Js.Editor.Key.CopyPng'), 'Mod+Shift+C'], [t('Js.Editor.Key.CopyCss'), 'Mod+Alt+C'],[t('Js.Editor.Key.Nudge'), '←↑→↓'], [t('Js.Editor.Key.NudgeBig'), 'Shift+←↑→↓'], [t('Js.Editor.Key.Children'), 'Enter'], [t('Js.Editor.Key.Parent'), 'Shift+Enter'], [t('Js.Editor.Key.Up'), 'Esc']])],
      [t('Js.Editor.Menu.View'), ['zoom-in', 'zoom-out', 'zoom-fit', 'zoom-100', 'zoom-selection', 'rulers', 'pixel-grid', 'layout-grids', 'toggle-ui', 'present'].map(id => [commands[id].label(), commands[id].shortcut])
        .concat([[t('Js.Editor.Key.Pan'), t('Js.Editor.Key.PanKeys')], [t('Js.Editor.Key.Distances'), 'Alt']])],
      [t('Js.Editor.Menu.Object'), ['group', 'ungroup', 'frame-selection', 'auto-layout', 'component', 'detach', 'bring-front', 'bring-forward', 'send-backward', 'send-back', 'toggle-visible', 'toggle-lock'].map(id => [commands[id].label(), commands[id].shortcut])],
    ];
    const key = combo => el('span', { class: 'mf-keys' }, String(combo).split('+').filter(Boolean).map(k => el('kbd', { text: isMac ? ({ Mod: '⌘', Alt: '⌥', Shift: '⇧' }[k] ?? k) : (k === 'Mod' ? 'Ctrl' : k) })));
    shortcutsDialog = el('dialog', { class: 'mat-dialog mat-dialog--xl mf-shortcuts', attrs: { 'aria-labelledby': 'mf-shortcuts-title' } },
      el('div', { class: 'mat-dialog__head' },
        el('h2', { class: 'mat-dialog__title', id: 'mf-shortcuts-title' }, icon('keyboard'), el('span', { text: t('Js.Editor.Cmd.Shortcuts') })),
        el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--icon mat-dialog__close', attrs: { 'aria-label': t('Js.Editor.Close') }, on: { click: () => window.MatUi?.dialog.close(shortcutsDialog) } }, icon('x'))),
      el('div', { class: 'mat-dialog__body' }, el('div', { class: 'mf-shortcuts__grid' }, groups.map(([title, rows]) => el('section', {},
        el('h3', { text: title }),
        el('dl', {}, rows.map(([label, combo]) => [el('dt', { text: label }), el('dd', {}, key(combo))])))))));
    root.append(shortcutsDialog);
  }
  window.MatUi?.dialog.open(shortcutsDialog);
}

// ---- share ---------------------------------------------------------------------------------------------------------------------------

const shareBtn = $('[data-action="share"]');
async function openShare(anchor = shareBtn) {
  if (!data.canShare) { location.href = `/Files/${fileId}/Share`; return; }
  const body = el('div', { class: 'mf-share' }, el('div', { class: 'mf-panel-empty' }, el('span', { class: 'mat-spinner mat-spinner--sm' })));
  const pop = openPopover(anchor, body, { title: t('Js.Editor.Share.Title'), placement: 'bottom', cls: 'mf-pop--share' });
  const draw = state => {
    clear(body);
    const sw = switchField({
      label: state.on ? t('Js.Editor.Share.SwitchOn') : t('Js.Editor.Share.SwitchOff'), checked: state.on,
      onChange: async on => {
        sw.setDisabled(true);
        const r = await api('POST', handler('Share'), new URLSearchParams({ on: String(on) }));
        if (r.ok) { draw(r.data); } else { sw.setDisabled(false); sw.set(!on); toast(r.data?.error || t('Js.Editor.Share.Failed'), 'danger'); }
      },
    });
    const link = el('input', { class: 'mat-input mf-share__link', type: 'text', readOnly: true, value: state.link, attrs: { 'aria-label': t('Js.Editor.Share.Link') } });
    link.addEventListener('focus', () => link.select());
    const copy = el('button', {
      type: 'button', class: 'mat-btn mat-btn--primary mat-btn--sm', disabled: !state.works,
      on: { click: async () => { try { await writeClipboard(state.link); toast(t('Js.Editor.Share.Copied'), 'success'); } catch { link.select(); } } },
    }, icon('copy'), el('span', { text: t('Js.Editor.Share.Copy') }));
    const open = el('a', { class: ['mat-btn', 'mat-btn--ghost', 'mat-btn--sm', state.works ? '' : 'is-disabled'], href: state.link, target: '_blank', rel: 'noopener', attrs: { 'aria-disabled': state.works ? null : 'true' } }, icon('external'), el('span', { text: t('Js.Editor.Share.Open') }));
    const shows = [
      [state.inspect, 'code-xml', t('Js.Editor.Share.Inspect')], [state.prototype, 'play', t('Js.Editor.Share.Prototype')],
      [state.comments, 'message-circle', t('Js.Editor.Share.Comments')], [state.export, 'download', t('Js.Editor.Share.Export')],
    ];
    body.append(...[
      el('p', { class: 'mf-share__lead', text: t('Js.Editor.Share.Lead') }),
      sw.el,
      state.expired ? el('p', { class: 'mf-share__note is-warning' }, icon('alert'), el('span', { text: t('Js.Editor.Share.Expired') })) : null,
      el('div', { class: ['mf-share__box', state.works ? '' : 'is-off'] }, link, el('div', { class: 'mf-share__actions' }, copy, open)),
      el('div', { class: 'mf-share__shows' }, el('span', { class: 'mf-share__label', text: t('Js.Editor.Share.Shows') }),
        el('div', { class: 'mat-chips' }, shows.map(([on, ic, label]) => el('span', { class: ['mat-chip', 'mf-share__chip', on ? 'is-on' : 'is-off'] }, icon(on ? ic : 'x'), el('span', { text: label }))))),
      el('a', { class: 'mf-share__more', href: state.settings ?? `/Files/${fileId}/Share` }, icon('settings'), el('span', { text: t('Js.Editor.Share.More') })),
    ].filter(Boolean));
    pop.place();
  };
  const r = await api('GET', handler('Share'));
  if (!r.ok) { clear(body).append(el('p', { class: 'mf-panel-empty', text: t('Js.Editor.Share.Failed') })); return; }
  draw(r.data);
}
shareBtn.addEventListener('click', () => openShare());

// ---- present -------------------------------------------------------------------------------------------------------------------------

function currentScreen() {
  for (const id of store.selection) {
    const path = M.pathTo(store.doc, id);
    const top = path[1];
    if (top?.type === 'frame' && M.pageOf(store.doc, top.id)?.id === store.pageId) { return top.id; }
  }
  return null;
}

async function present(frameId = null) {
  if (presenting) { return; }
  const mod = await modules.prototype();
  if (!mod?.createPlayer) { toast(t('Js.Editor.PresentMissing'), 'danger'); return; }
  closeMenus();
  closeAllPopovers();
  const body = el('div', { class: 'mf-present__body' });
  const close = el('button', { type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm mf-present__close', on: { click: () => endPresent() } }, icon('x'), el('span', { text: t('Js.Editor.ClosePresentation') }));
  const overlay = el('div', { class: 'mf-present', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Js.Editor.Present') } }, close, body);
  document.body.append(overlay);
  document.documentElement.classList.add('mf-presenting');
  const start = frameId ?? currentScreen() ?? store.page.startFrameId ?? null;
  let player = null;
  try {
    player = mod.createPlayer(body, store.doc, { pageId: store.pageId, startFrameId: start, imageUrl, onExit: () => endPresent() });
  } catch (err) {
    console.error(err);
    overlay.remove();
    document.documentElement.classList.remove('mf-presenting');
    toast(t('Js.Editor.PresentFailed'), 'danger');
    return;
  }
  presenting = { overlay, player };
  requestAnimationFrame(() => (player.element ?? body).focus?.({ preventScroll: true }));
}

function endPresent() {
  if (!presenting) { return; }
  const { overlay, player } = presenting;
  presenting = null;
  try { player.destroy?.(); } catch (err) { console.error(err); }
  overlay.remove();
  document.documentElement.classList.remove('mf-presenting');
  $('[data-action="present"]').focus({ preventScroll: true });
}
$('[data-action="present"]').addEventListener('click', () => present());

// ---- AI ------------------------------------------------------------------------------------------------------------------------------

const aiBtn = $('[data-action="ai"]');
let ai = null;
async function loadAi() {
  if (ai || !data.ai) { return ai; }
  const mod = await modules.ai();
  if (!mod?.createAi || !document.getElementById('mf-ai-dialog')) { aiBtn.disabled = true; aiBtn.dataset.tip = t('Js.Editor.AiMissing'); return null; }
  ai = mod.createAi({
    store, fileId, antiforgery: token, available: !!data.ai,
    onFocus: ids => { if (ids?.length) { store.select(ids); canvas?.zoomToSelection?.(); } },
  });
  ai.on?.('busy', busy => { aiBtn.classList.toggle('is-busy', !!busy); aiBtn.setAttribute('aria-busy', busy ? 'true' : 'false'); });
  return ai;
}
async function openAi(tab) { const a = await loadAi(); a?.open(tab); }
async function openAiJournal() { const a = await loadAi(); a?.openJournal?.(); }
aiBtn?.addEventListener('click', () => openAi());

// ---- comments ------------------------------------------------------------------------------------------------------------------------

const commentLayer = el('div', { class: 'mf-comment-pins', hidden: true });
stage.append(commentLayer);
const commentsPanel = el('div', { class: 'mf-right__body mf-comments-tab', hidden: true });
let commentsLoading = null;

async function ensureComments() {
  if (commentsApi) { return commentsApi; }
  if (!commentsLoading) {
    commentsLoading = modules.comments().then(mod => {
      if (!mod?.createComments) { toast(t('Js.Editor.CommentsMissing'), 'danger'); return null; }
      commentsApi = mod.createComments({
        panel: commentsPanel, source: { fileId }, antiforgery: token, canComment: true, me: { name: data.me?.name ?? '' },
        doc: store.doc, pageId: store.pageId,
        onPage: id => store.setPage(id),
        onFocus: (thread, point) => {
          const vp = viewport();
          if (point && vp?.centerOn) { vp.centerOn(point, { animate: true }); }
        },
      });
      commentsApi.attach(commentLayer, { toLocal: (x, y) => { const p = docToClient(x, y); const b = commentLayer.getBoundingClientRect(); return p ? { x: p.x - b.left, y: p.y - b.top } : { x: -9999, y: -9999 }; } });
      onView(() => commentsApi?.layout());
      store.on('change', e => { if (e.kind !== 'preview') { commentsApi?.setDoc(store.doc); } });
      store.on('page', () => commentsApi?.setPage(store.pageId));
      return commentsApi;
    });
  }
  return commentsLoading;
}

function showComments(on) {
  commentLayer.hidden = !on;
  root.classList.toggle('is-commenting', on);
  const right = $('[data-right]');
  if (on) {
    if (!commentsPanel.isConnected) { right.append(commentsPanel); }
    commentsPanel.hidden = false;
    for (const b of right.querySelectorAll('.mf-right__body:not(.mf-comments-tab)')) { b.hidden = true; }
    right.querySelector('.mf-panel-head')?.classList.add('is-muted');
    ensureComments().then(c => { c?.layout?.(); c?.refresh?.(); });
  } else if (commentsPanel.isConnected && !commentsPanel.hidden) {
    commentsPanel.hidden = true;
    right.querySelector('.mf-panel-head')?.classList.remove('is-muted');
    panels?.setRightTab(panels.rightTab);
  }
}

// a click of the comment tool on the canvas starts a thread there (the canvas reports it with the client point)
function composeAt(point) {
  if (!point) { return; }
  ensureComments().then(c => c?.compose(point));
}

// ---- panels, sheets and resizing ---------------------------------------------------------------------------------------------------

const ctx = {
  store, data, editing, imageUrl, images, stage, onView,
  modules: { inspect: modules.inspect, export: modules.export },
  actions: {
    menu: (items, opts) => openMenu(items, opts),
    contextMenu,
    insertInstance,
    useImage,
    chooseImage,
    exportSelection,
    present: () => present(),
    zoomToSelection: () => canvas?.zoomToSelection?.(),
    docToClient,
    clientToDoc,
    status: text => status(text, 2500),
    closeSheets: () => openSheet(null),
    showGrids: on => { if (on && !view.layoutGrids) { setView('layoutGrids', true); } },
    prototypeMode: on => root.classList.toggle('is-prototyping', on),
  },
};
const panels = createPanels({ store, ctx, left: $('[data-left]'), right: $('[data-right]') });

let sheet = null;
const scrim = $('[data-scrim]');
function openSheet(side) {
  sheet = side === sheet ? null : side;
  root.classList.toggle('is-sheet-left', sheet === 'left');
  root.classList.toggle('is-sheet-right', sheet === 'right');
  scrim.hidden = !sheet;
  for (const b of $$('[data-sheet]')) { b.setAttribute('aria-pressed', String(b.dataset.sheet === sheet)); }
}
for (const b of $$('[data-sheet]')) { b.addEventListener('click', () => openSheet(b.dataset.sheet)); }
scrim.addEventListener('click', () => openSheet(null));

const SIZE_KEY = 'matfig:panel-size';
const sizes = (() => { try { return { left: 248, right: 280, ...JSON.parse(localStorage.getItem(SIZE_KEY) || '{}') }; } catch { return { left: 248, right: 280 }; } })();
function applySizes() {
  root.style.setProperty('--mf-left-w', `${sizes.left}px`);
  root.style.setProperty('--mf-right-w', `${sizes.right}px`);
}
applySizes();
for (const grip of $$('[data-resize]')) {
  const side = grip.dataset.resize;
  const set = w => {
    sizes[side] = Math.round(M.clamp(w, 200, 480));
    applySizes();
    canvas?.resize?.();
    scheduleOverlays();
  };
  grip.addEventListener('pointerdown', e => {
    if (e.button !== 0) { return; }
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const start = e.clientX;
    const w0 = sizes[side];
    grip.classList.add('is-dragging');
    const move = ev => set(side === 'left' ? w0 + ev.clientX - start : w0 - (ev.clientX - start));
    const up = () => {
      grip.classList.remove('is-dragging');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      try { localStorage.setItem(SIZE_KEY, JSON.stringify(sizes)); } catch { /* private mode */ }
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
  });
  grip.addEventListener('keydown', e => {
    const d = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (!d) { return; }
    e.preventDefault();
    set(sizes[side] + (side === 'left' ? d : -d));
    try { localStorage.setItem(SIZE_KEY, JSON.stringify(sizes)); } catch { /* private mode */ }
  });
}

// ---- the colour of the status bar (the editor's bar is a surface of its own) ---------------------------------------------------------

function syncThemeColor() {
  const bar = $('.mf-bar');
  const colour = getComputedStyle(bar).backgroundColor;
  for (const meta of document.querySelectorAll('meta[data-mf-theme-color]')) {
    meta.setAttribute('content', colour);
    meta.removeAttribute('media');
  }
}
for (const name of ['mat:theme', 'mat:scheme', 'mat:accent']) { document.documentElement.addEventListener(name, () => requestAnimationFrame(syncThemeColor)); }
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => requestAnimationFrame(syncThemeColor));

// ---- the canvas ----------------------------------------------------------------------------------------------------------------------

async function startCanvas() {
  let mod = null;
  try {
    mod = await import('./canvas.js');
  } catch (err) {
    console.error(err);
  }
  if (!mod?.createCanvas) {
    host.append(el('div', { class: 'mf-panel-empty mf-canvas-missing' }, icon('alert'), el('p', { text: t('Js.Editor.CanvasMissing') })));
    for (const b of $$('.mf-tool, .mf-tool-caret')) { b.disabled = true; }
    return;
  }
  canvas = mod.createCanvas(host, store, {
    readonly,
    imageUrl: images.url,
    fileId,
    antiforgery: token,
    onStatus: text => status(text, text ? 4000 : 0),
    onOpen: id => {
      const node = store.find(id);
      if (node?.type === 'instance' && !M.isVirtualId(id)) { goToComponent(); }
    },
    onContext: (ev, id) => contextMenu(ev, id ?? null, 'canvas'),
    onComment: at => composeAt(Number.isFinite(at?.clientX) ? clientToDoc(at.clientX, at.clientY) : null),
    onImagePlaced: () => images.invalidate(),
  });
  hookView();
  onView(showZoom);
  applyView();
  showZoom();
  showTool(store.tool);
  requestAnimationFrame(() => {
    if (openFromHash()) { return; }
    if (store.selection.length) { canvas.zoomToSelection?.(); } else { canvas.zoomToFit?.(); }
  });
  new ResizeObserver(() => { canvas?.resize?.(); scheduleOverlays(); }).observe(host);
  window.addEventListener('hashchange', () => openFromHash());
}

// ---- deep links: /Design/{id}#node=<id> (a screen or layer), #page=<id>, #comment=<thread id> ------------------------------------------

function openFromHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  const nodeId = params.get('node');
  const pageId = params.get('page');
  const commentId = Number(params.get('comment'));
  // the link has done its work: a reload opens the file as usual
  if (nodeId || pageId || commentId) { history.replaceState(history.state, '', location.pathname + location.search); }
  if (nodeId && store.find(nodeId)) {
    const page = M.pageOf(store.doc, nodeId);
    if (page && page.id !== store.pageId) { store.setPage(page.id); }
    store.select([nodeId]);
    canvas?.zoomToSelection?.();
    return true;
  }
  if (pageId && M.findPage(store.doc, pageId)) {
    if (pageId !== store.pageId) { store.setPage(pageId); }
    store.select([]);
    canvas?.zoomToFit?.();
    return true;
  }
  if (Number.isInteger(commentId) && commentId > 0) {
    store.setTool('comment');
    ensureComments().then(async c => {
      if (!c) { return; }
      await c.refresh();
      if (c.threads.some(x => x.id === commentId)) {
        c.open(commentId, { reply: false });
      } else {
        toast(t('Js.Editor.CommentGone'), 'warning');
      }
    });
    return true;
  }
  return false;
}

// ---- start -------------------------------------------------------------------------------------------------------------------------

showSave();
showHistory();
showTool(store.tool);
showEmptyHint();
syncThemeColor();
if (readonly) { root.classList.add('is-readonly'); }
startCanvas();
// the AI dialog is wired on first use; when the page has no dialog (AI off) the button stays hidden
if (!data.ai) { aiBtn?.remove(); }

// for checks in the browser console and the end-to-end tests
window.matfig = { store, get canvas() { return canvas; }, get ai() { return ai; }, panels, present, openVersions, openShare };
