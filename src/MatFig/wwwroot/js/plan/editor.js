// The planner page (/Plan/{project}/{floor}): the top bar, the tools, the inspector, the catalog, saving (conflicts, offline), 2D ⇄ 3D, export and the AI.
// The views draw and edit (view2d.js, view3d.js); the store holds the plan (store.js); this file connects them with the page and the server (docs/EDITOR.md).
import { createStore } from './store.js';
import { t, language } from './texts.js';
import * as M from './model.js';
import { createView2d } from './view2d.js';
import { symbolSvg } from './symbols2d.js';
import { preview } from './textures.js';

const root = document.getElementById('editor');
const data = JSON.parse(document.getElementById('plan-data').textContent);
const floorId = data.floor.id;
const projectId = data.project.id;
const store = createStore({ plan: data.plan, floor: { ...data.floor } });
const token = document.querySelector('[data-page-token] input[name="__RequestVerificationToken"]')?.value || '';
const $ = (sel, scope = root) => scope.querySelector(sel);
const $$ = (sel, scope = root) => [...scope.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = name => `<svg class="mat-icon" aria-hidden="true" focusable="false"><use href="#mat-i-${name}"></use></svg>`;
const toast = (message, tone = 'success') => window.MatUi?.toast(message, { tone });

// ---- the server ------------------------------------------------------------------------------------------------------------------------

async function api(method, url, body, { form = false } = {}) {
  const headers = { RequestVerificationToken: token, Accept: 'application/json' };
  if (body && !form) { headers['Content-Type'] = 'application/json'; }
  const res = await fetch(url, { method, headers, body: body ? (form ? body : JSON.stringify(body)) : undefined, credentials: 'same-origin' });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  if (res.status === 401) { location.reload(); }
  return { status: res.status, data: json };
}

// ---- saving: debounced, with the revision; 409 = changed elsewhere; no network = kept on this device -------------------------------------

const PENDING = `mr.pending.${floorId}`;
let revision = data.floor.revision;
let savedVersion = store.version;
let saveTimer = 0;
let saving = null;
let state = 'saved';

function setState(next, detail = '') {
  state = next;
  const el = $('[data-save-state]');
  const text = { saved: t('Js.Editor.Saved'), dirty: t('Js.Editor.Unsaved'), saving: t('Js.Editor.Saving'), offline: t('Js.Editor.OfflineSaved'), error: detail || t('Js.Editor.SaveFailed') }[next];
  el.textContent = text;
  el.dataset.state = next;
  const off = $('[data-offline]');
  off.hidden = next !== 'offline';
  off.querySelector('span').textContent = t('Js.Editor.OfflineNote');
}

function scheduleSave(delay = 700) {
  if (store.version === savedVersion) { return; }
  setState('dirty');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { save(); }, delay);
}

function keepPending(plan) {
  try { localStorage.setItem(PENDING, JSON.stringify({ plan, revision, at: Date.now() })); } catch { /* full */ }
}

function clearPending() {
  try { localStorage.removeItem(PENDING); } catch { /* ignore */ }
}

async function save() {
  clearTimeout(saveTimer);
  if (saving) { await saving; }
  if (store.version === savedVersion) { setState('saved'); return true; }
  const version = store.version;
  const plan = store.plan;
  setState('saving');
  saving = (async () => {
    try {
      const r = await api('PUT', `/live/floors/${floorId}`, { plan, revision });
      if (r.status === 200) {
        revision = r.data.revision;
        savedVersion = version;
        clearPending();
        setState(store.version === version ? 'saved' : 'dirty');
        return true;
      }
      if (r.status === 409 && r.data?.conflict) { return await conflict(r.data); }
      setState('error', r.data?.error);
      return false;
    } catch {
      keepPending(plan);
      setState('offline');
      return false;
    } finally {
      saving = null;
    }
  })();
  const ok = await saving;
  if (ok && store.version !== savedVersion) { scheduleSave(300); }
  return ok;
}

/** Saves now and waits; false when it could not (offline, conflict refused). */
async function flush() {
  if (store.version === savedVersion && !saving) { return true; }
  return save();
}

async function conflict(server) {
  const theirs = await window.MatUi.confirm(t('Js.Editor.Conflict'), { ok: t('Js.Editor.Conflict.Theirs'), cancel: t('Js.Editor.Conflict.Mine') });
  revision = server.revision;
  if (theirs) {
    store.replace(server.plan, { saved: true });
    savedVersion = store.version;
    clearPending();
    setState('saved');
    return true;
  }
  return save();
}

window.addEventListener('online', () => { if (store.version !== savedVersion) { save(); } });
window.addEventListener('beforeunload', e => {
  if (store.version !== savedVersion) { keepPending(store.plan); e.preventDefault(); e.returnValue = ''; }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && store.version !== savedVersion) { keepPending(store.plan); save(); } });

/** A plan this device kept while offline: back into the editor (one step that can be undone), then saved. */
function restorePending() {
  let pending = null;
  try { pending = JSON.parse(localStorage.getItem(PENDING) || 'null'); } catch { pending = null; }
  if (!pending?.plan) { return; }
  if (JSON.stringify(M.normalizePlan(pending.plan)) === JSON.stringify(store.plan)) { clearPending(); return; }
  store.replace(pending.plan, { undoable: true, label: t('Js.Editor.Restored') });
  if (pending.revision !== revision) { revision = pending.revision; }
  toast(t('Js.Editor.Restored'), 'info');
  save();
}

// ---- the views ---------------------------------------------------------------------------------------------------------------------------

let mode = '2d';
const statusEl = $('[data-status]');
let statusTimer = 0;
function onStatus(text) {
  clearTimeout(statusTimer);
  statusEl.classList.remove('is-fading');
  statusEl.textContent = text || '';
  statusEl.hidden = !text;
  if (text) { statusTimer = setTimeout(() => { statusEl.classList.add('is-fading'); statusTimer = setTimeout(() => { statusEl.hidden = true; }, 300); }, 6000); }
}

const view2d = createView2d($('#stage2d'), store, {
  imageUrl: id => `/img/`,
  onStatus: text => { if (mode === '2d') { onStatus(text); } },
  onToolEnd: () => setTool('select'),
  onOpen: () => { $('[data-inspector] input, [data-inspector] select')?.focus(); },
});

let view3d = null;
let view3dLoading = null;
async function ensure3d() {
  if (view3d) { return view3d; }
  if (!view3dLoading) {
    view3dLoading = import('./view3d.js').then(m => m.createView3d($('#stage3d'), store, {
      onSelect: (id, info) => { wallSide = info?.side || null; store.select(id ? [id] : []); },
      onStatus: text => { if (mode === '3d') { onStatus(text); } },
    })).then(v => { view3d = v; return v; });
  }
  return view3dLoading;
}

async function setMode(next) {
  if (next !== '2d' && next !== '3d') { return; }
  mode = next;
  onStatus('');
  // the 2D/3D switch has an attribute of its own: the 3D view writes data-mode (orbit, walk, top) on its host
  $$('[data-view-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.viewMode === next)));
  $('#stage2d').hidden = next !== '2d';
  $('#stage3d').hidden = next !== '3d';
  $('[data-hud="2d"]').hidden = next !== '2d';
  $('[data-hud="3d"]').hidden = next !== '3d';
  root.dataset.editorView = next;
  renderInspector();
  $$('[data-tool]').forEach(b => { b.disabled = next === '3d' && b.dataset.tool !== 'select'; });
  const url = new URL(location.href);
  if (next === '3d') { url.searchParams.set('view', '3d'); } else { url.searchParams.delete('view'); }
  history.replaceState(null, '', url);
  $$('[data-floor-link]').forEach(a => { const u = new URL(a.href); if (next === '3d') { u.searchParams.set('view', '3d'); } else { u.searchParams.delete('view'); } a.href = u.pathname + u.search; });
  if (next === '3d') {
    setTool('select');
    root.classList.add('is-loading3d');
    try {
      const v = await ensure3d();
      v.activate(true);
    } catch (err) {
      console.error(err);
      toast(t('Js.Editor.NoWebGl'), 'danger');
      setMode('2d');
    } finally {
      root.classList.remove('is-loading3d');
    }
  } else {
    view3d?.activate(false);
    view2d.resize();
  }
}

// ---- tools --------------------------------------------------------------------------------------------------------------------------------

let toolOptions = {};
function setTool(name, options = {}) {
  toolOptions = options;
  view2d.setTool(name, options);
  if (name === 'item' && !options.kind) { onStatus(t('Js.Editor.ChooseFurniture')); }
  $$('[data-tool]').forEach(b => {
    const on = b.dataset.tool === name
      && (name !== 'room' || b.dataset.roomMode === (options.mode || 'rect'))
      && (name !== 'opening' || (b.dataset.opening === 'window') === M.isDoor(options.type || 'door') === false || b.dataset.opening === options.type);
    b.setAttribute('aria-pressed', String(on));
  });
  renderInspector();
}

$('[data-tools]').addEventListener('click', e => {
  const b = e.target.closest('[data-tool]');
  if (!b || b.disabled) { return; }
  const tool = b.dataset.tool;
  if (tool === 'room') { setTool('room', { mode: b.dataset.roomMode || 'rect', type: 'living' }); }
  else if (tool === 'opening') { setTool('opening', { type: b.dataset.opening || 'door' }); }
  else if (tool === 'item') { setTool('item', { kind: lastKind }); }
  else { setTool(tool); }
});

const typing = el => el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
document.addEventListener('keydown', e => {
  if (typing(document.activeElement) || document.querySelector('dialog[open]')) { return; }
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) { store.redo(); } else { store.undo(); } return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); store.redo(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
  if (mod || e.altKey || mode !== '2d') { return; }
  const keys = { v: ['select'], h: ['pan'], w: ['wall'], r: ['room', { mode: 'rect', type: 'living' }], p: ['room', { mode: 'poly', type: 'living' }], d: ['opening', { type: 'door' }], f: ['opening', { type: 'window' }], m: ['item', { kind: null }] };
  const hit = keys[e.key.toLowerCase()];
  if (hit && !(e.key.toLowerCase() === 'r' && store.selection.length)) {
    e.preventDefault();
    setTool(hit[0], hit[0] === 'item' ? { kind: lastKind } : hit[1] || {});
  }
});

// ---- the top bar and the HUDs -------------------------------------------------------------------------------------------------------------

root.addEventListener('click', async e => {
  const modeBtn = e.target.closest('[data-view-mode]');
  if (modeBtn) { setMode(modeBtn.dataset.viewMode); return; }
  const cam = e.target.closest('[data-cam]');
  if (cam) {
    $$('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b === cam)));
    (await ensure3d()).setMode(cam.dataset.cam);
    return;
  }
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (!action) { return; }
  switch (action) {
    case 'undo': store.undo(); break;
    case 'redo': store.redo(); break;
    case 'zoom-in': view2d.zoomBy(1.25); updateZoom(); break;
    case 'zoom-out': view2d.zoomBy(0.8); updateZoom(); break;
    case 'zoom-fit': view2d.zoomToFit(); updateZoom(); break;
    case 'snap': {
      const btn = e.target.closest('[data-action]');
      view2d.setSnap(!view2d.snap);
      btn.setAttribute('aria-pressed', String(view2d.snap));
      break;
    }
    case 'cutaway': {
      const btn = e.target.closest('[data-action]');
      const on = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(on));
      (await ensure3d()).setCutaway(on);
      break;
    }
    case 'snapshot': await takePicture(true); break;
    case 'snapshot-download': await takePicture(false); break;
    case 'export-png': download(await view2d.exportPng(2), `${fileName()}.png`); break;
    case 'export-svg': download(new Blob([view2d.exportSvg({ labels: true, dimensions: true })], { type: 'image/svg+xml' }), `${fileName()}.svg`); break;
    case 'underlay': $('[data-underlay-file]').click(); break;
    case 'journal': openJournal(); break;
    case 'ai': openAi(); break;
  }
});

const sun = $('[data-sun]');
sun.addEventListener('input', async () => {
  const h = +sun.value;
  $('[data-sun-label]').textContent = `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
  (await ensure3d()).setSun(h);
});

function updateZoom() { $('[data-zoom-label]').textContent = `${Math.round(view2d.zoomPercent)} %`; }
$('#stage2d').addEventListener('wheel', () => requestAnimationFrame(updateZoom), { passive: true });
$('#stage2d').addEventListener('pointerup', () => requestAnimationFrame(updateZoom));

function updateHistory() {
  const undo = $('[data-action="undo"]');
  const redo = $('[data-action="redo"]');
  undo.disabled = !store.canUndo;
  redo.disabled = !store.canRedo;
  undo.title = store.undoLabel ? `${t('Js.Editor.Undo')}: ${store.undoLabel}` : t('Js.Editor.Undo');
  redo.title = store.redoLabel ? `${t('Js.Editor.Redo')}: ${store.redoLabel}` : t('Js.Editor.Redo');
}

const fileName = () => `${data.project.name} – ${data.floor.name}`.replace(/[\\/:*?"<>|]+/g, ' ').trim();

function download(blob, name) {
  if (!blob) { return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** A picture of the 3D view: into the gallery of the project (keep) or straight to the device. */
async function takePicture(keep) {
  if (mode !== '3d') { await setMode('3d'); }
  const v = await ensure3d();
  const btn = $('[data-action="snapshot"]');
  btn.disabled = true;
  try {
    const blob = await v.snapshot({ width: 2400, height: 1500 });
    if (!keep) { download(blob, `${fileName()}.png`); return; }
    const form = new FormData();
    form.append('file', blob, `${fileName()}.png`);
    form.append('kind', 'render');
    form.append('floorId', String(floorId));
    form.append('name', `${data.floor.name} · ${new Date().toLocaleString(language(), { dateStyle: 'short', timeStyle: 'short' })}`);
    const r = await api('POST', `/live/projects/${projectId}/images`, form, { form: true });
    if (r.status === 200) {
      toast(t('Js.Editor.PictureSaved'));
      flashStage();
    } else {
      toast(r.data?.error || t('Js.Editor.PictureFailed'), 'danger');
    }
  } catch (err) {
    console.error(err);
    toast(t('Js.Editor.PictureFailed'), 'danger');
  } finally {
    btn.disabled = false;
  }
}

function flashStage() {
  const stage = $('[data-stage]');
  stage.classList.remove('is-flash');
  void stage.offsetWidth;
  stage.classList.add('is-flash');
}

// ---- pictures from the device: made smaller first (a photo of a sketch need not be 12 megapixels), HEIC where the browser can read it ----------

async function shrinkImage(file, maxSide = 2000) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
    const scaleBy = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scaleBy);
    canvas.height = Math.round(img.naturalHeight * scaleBy);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    return { blob, width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function uploadSketch(file) {
  const { blob, width, height } = await shrinkImage(file);
  const form = new FormData();
  form.append('file', blob, (file.name || 'sketch').replace(/\.[^.]+$/, '') + '.jpg');
  form.append('kind', 'sketch');
  form.append('floorId', String(floorId));
  const r = await api('POST', `/live/projects/${projectId}/images`, form, { form: true });
  if (r.status !== 200) { throw new Error(r.data?.error || t('Js.Editor.UploadFailed')); }
  return { id: r.data.id, width, height };
}

$('[data-underlay-file]').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) { return; }
  try {
    const img = await uploadSketch(file);
    const b = M.planBounds(store.plan);
    const scaleBy = (b && b.width > 50 ? b.width : 1000) / img.width;
    store.update(p => { p.underlay = { image: img.id, x: b ? b.minX : 0, y: b ? b.minY : 0, scale: Math.round(scaleBy * 1e5) / 1e5, opacity: 0.45, visible: true }; }, t('Js.Editor.Underlay'));
    store.select([]);
    toast(t('Js.Editor.UnderlayAdded'));
  } catch (err) {
    toast(err.message, 'danger');
  }
});

// ---- the inspector ------------------------------------------------------------------------------------------------------------------------

const inspector = $('[data-inspector]');
let lastKind = null;
let wallSide = null;          // the face of the selected wall the inspector shows ('n' | 'o'), set by a click in 3D
let catalogGroup = null;
let catalogSearch = '';

const num = (v, digits = 0) => (Math.round(v * 10 ** digits) / 10 ** digits);
const field = (label, input, hint = '') => `<label class="mr-prop"><span class="mr-prop__label">${esc(label)}</span>${input}${hint ? `<small class="mr-prop__hint">${esc(hint)}</small>` : ''}</label>`;
const numberInput = (name, value, { min = 0, max = 100000, step = 1, unit = 'cm' } = {}) =>
  `<span class="mr-num"><input class="mat-input" type="number" inputmode="decimal" name="${name}" value="${esc(num(value, 1))}" min="${min}" max="${max}" step="${step}" /><span class="mr-num__unit">${esc(unit)}</span></span>`;
const swatches = (name, current, colors) => `<div class="mr-swatches" role="radiogroup">${colors.map(c =>
  `<button type="button" class="mr-swatch-btn${c.toLowerCase() === String(current).toLowerCase() ? ' is-on' : ''}" data-set="${name}" data-value="${c}" data-swatch="${c}" role="radio" aria-checked="${c.toLowerCase() === String(current).toLowerCase()}" aria-label="${c}"></button>`).join('')}
  <label class="mr-swatch-btn mr-swatch-btn--custom" aria-label="${esc(t('Js.Editor.CustomColour'))}">${icon('palette')}<input type="color" name="${name}" value="${esc(current)}" /></label></div>`;

const WALL_COLOURS = ['#f3f0ea', '#ffffff', '#e9edf2', '#eef3f4', '#f3ece4', '#e8eadf', '#efe4e1', '#d9dde3', '#c9d3c5', '#b8c4cf', '#d8c3a5', '#3a3b3e'];
const ITEM_COLOURS = ['#e9e6e1', '#c8a67a', '#7a5539', '#8b8f97', '#3a3b3e', '#1d1d1f', '#9a9187', '#b07a52', '#5f8a4f', '#4f6d8a', '#a0524a', '#d9b44a'];

function renderInspector() {
  if (inspector.contains(document.activeElement) && document.activeElement.matches('input:not([type=color]), textarea')) { return; }
  const plan = store.plan;
  const sel = store.selection.map(id => M.findById(plan, id)).filter(Boolean);
  let html;
  if (view2d.tool === 'item' && mode === '2d') { html = catalogPanel(); }
  else if (sel.length > 1) { html = multiPanel(sel); }
  else if (sel.length === 1) { html = ({ wall: wallPanel, opening: openingPanel, room: roomPanel, item: itemPanel })[sel[0].kind](sel[0].obj); }
  else { html = floorPanel(); }
  inspector.innerHTML = html;
  $$('[data-swatch]', inspector).forEach(el => el.style.setProperty('--swatch', el.dataset.swatch));
  $$('[data-symbol]', inspector).forEach(el => { el.innerHTML = symbolSvg(el.dataset.symbol, { w: +el.dataset.w, d: +el.dataset.d, color: el.dataset.color, size: 56 }); });
  fillPreviews();
  root.classList.toggle('has-selection', sel.length > 0 || view2d.tool === 'item');
}

/** The texture previews of the surface tiles, one per frame (painting a floor takes a moment; the tiles show their colour until then). */
let previewQueue = [];
function fillPreviews() {
  previewQueue = $$('[data-preview]', inspector);
  const next = () => {
    const el = previewQueue.shift();
    if (!el) { return; }
    if (el.isConnected) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = preview(el.dataset.preview, el.dataset.id, el.dataset.color);
      el.appendChild(img);
    }
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}

/** A grid of surface tiles (floorings or wall finishes) with their texture, grouped where the catalog has groups. */
function surfaceTiles(kind, name, current, color) {
  const cat = M.catalog();
  // a finish with a colour of its own (brick, wood) would paint every other tile in that colour: they show their usual colour then
  const tint = kind === 'wall' && color && !M.wallFinish(current).ownColor ? color : null;
  const tile = (id, label, c) => `<button type="button" class="mr-surface${id === current ? ' is-on' : ''}" data-set="${name}" data-value="${id}" aria-pressed="${id === current}" title="${esc(label)}">
      <span class="mr-surface__img" data-swatch="${esc(c)}" data-preview="${kind}" data-id="${id}" data-color="${esc(c)}"></span><span class="mr-surface__label">${esc(label)}</span></button>`;
  if (kind === 'floor') { return `<div class="mr-surfaces">${cat.floorings.map(f => tile(f.id, f.label, f.color)).join('')}</div>`; }
  return (cat.finishGroups || []).map(g => `<div class="mr-surface-group"><span class="mr-surface-group__label">${esc(g.label)}</span><div class="mr-surfaces">${
    cat.finishes.filter(x => x.group === g.id).map(x => tile(x.id, x.label, x.ownColor ? x.color : (tint || x.color))).join('')}</div></div>`).join('');
}

function panel(title, iconName, body, foot = '') {
  return `<div class="mr-panel"><div class="mr-panel__head">${icon(iconName)}<h2>${esc(title)}</h2>${store.selection.length ? `<button type="button" class="mat-btn mat-btn--ghost mat-btn--icon mat-btn--sm mr-panel__close" data-do="deselect" aria-label="${esc(t('Js.Editor.Deselect'))}">${icon('x')}</button>` : ''}</div>
    <div class="mr-panel__body">${body}</div>${foot ? `<div class="mr-panel__foot">${foot}</div>` : ''}</div>`;
}

const deleteButton = () => `<span class="mat-btn-row__spacer"></span><button type="button" class="mat-btn mat-btn--danger mat-btn--sm" data-do="delete">${icon('trash')}<span>${esc(t('Js.Editor.Delete'))}</span></button>`;

function floorPanel() {
  const plan = store.plan;
  const rooms = plan.rooms.filter(r => r.pts.length >= 3);
  const list = rooms.length
    ? `<ul class="mr-roomlist">${rooms.map(r => `<li><button type="button" class="mr-roomlist__row" data-select="${esc(r.id)}"><span class="mr-roomlist__dot" data-swatch="${esc(M.roomType(r.type).tint)}"></span><span class="mr-roomlist__name">${esc(r.name)}</span><span class="mr-roomlist__area">${esc(M.formatArea(M.areaM2(r.pts)))}</span></button></li>`).join('')}</ul>`
    : `<p class="mr-muted">${esc(t('Js.Editor.NoRooms'))}</p>`;
  const u = plan.underlay;
  const underlay = u ? `<div class="mr-subpanel"><h3>${icon('image-up')}${esc(t('Js.Editor.Underlay'))}</h3>
      <label class="mr-prop mr-prop--row"><span class="mr-prop__label">${esc(t('Js.Editor.Visible'))}</span><input type="checkbox" class="mat-switch" name="underlay.visible" ${u.visible !== false ? 'checked' : ''} /></label>
      ${field(t('Js.Editor.Opacity'), `<input type="range" class="mr-range" name="underlay.opacity" min="0.05" max="1" step="0.05" value="${u.opacity ?? 0.45}" />`)}
      ${field(t('Js.Editor.UnderlayScale'), numberInput('underlay.scale', u.scale, { min: 0.001, max: 1000, step: 0.01, unit: 'cm/px' }), t('Js.Editor.UnderlayScale.Hint'))}
      <div class="mr-two">${field('X', numberInput('underlay.x', u.x, { min: -100000, max: 100000 }))}${field('Y', numberInput('underlay.y', u.y, { min: -100000, max: 100000 }))}</div>
      <button type="button" class="mat-btn mat-btn--ghost mat-btn--sm" data-do="underlay-remove">${icon('trash')}<span>${esc(t('Js.Editor.UnderlayRemove'))}</span></button></div>` : '';
  const body = `<div class="mat-stats mr-stats">
      <div class="mat-stat"><span class="mat-stat__label">${esc(t('Js.Editor.LivingArea'))}</span><span class="mat-stat__value">${esc(M.formatArea(M.livingArea(plan)))}</span></div>
      <div class="mat-stat"><span class="mat-stat__label">${esc(t('Js.Editor.Rooms'))}</span><span class="mat-stat__value">${rooms.length}</span></div></div>
    ${list}
    ${plan.walls.length === 0 ? `<div class="mr-start"><p>${esc(t('Js.Editor.StartHint'))}</p>
      <div class="mr-start__actions"><button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-start-tool="room">${icon('room-rect')}<span>${esc(t('Js.Editor.Tool.Room'))}</span></button>
      <button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-start-tool="wall">${icon('wall')}<span>${esc(t('Js.Editor.Tool.Wall'))}</span></button>
      ${data.ai ? `<button type="button" class="mat-btn mat-btn--primary mat-btn--sm" data-do="ai-sketch">${icon('sparkles')}<span>${esc(t('Js.Editor.FromSketch'))}</span></button>` : ''}</div></div>` : ''}
    ${underlay}`;
  return panel(store.floor.name, 'layers', body);
}

function multiPanel(sel) {
  return panel(t('Js.Editor.Selected', sel.length), 'pointer', `<p class="mr-muted">${esc(t('Js.Editor.MultiHint'))}</p>`, deleteButton());
}

function wallPanel(w) {
  const len = M.wallLength(w);
  const body = `${field(t('Js.Editor.Length'), numberInput('wall.length', len, { min: 5, max: 100000 }))}
    <div class="mr-two">${field(t('Js.Editor.Thickness'), numberInput('wall.t', w.t, { min: 1, max: 100 }))}${field(t('Js.Editor.Height'), numberInput('wall.h', w.h || store.floor.ceiling, { min: 1, max: 1000 }))}</div>
    <div class="mr-actions-inline">
      <button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-do="add-opening" data-type="door">${icon('door')}<span>${esc(t('Js.Editor.AddDoor'))}</span></button>
      <button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-do="add-opening" data-type="window">${icon('window')}<span>${esc(t('Js.Editor.AddWindow'))}</span></button>
    </div>`;
  const plan = store.plan;
  const faces = { n: M.faceOf(plan, w, 'n'), o: M.faceOf(plan, w, 'o') };
  if (!wallSide || !faces[wallSide]) { wallSide = faces.n.room || !faces.o.room ? 'n' : 'o'; }
  const face = faces[wallSide];
  const sideLabel = f => (f.room ? f.room.name : t('Js.Editor.Outside'));
  const sides = `<div class="mat-seg mr-sideseg" role="group" aria-label="${esc(t('Js.Editor.WallSide'))}">${['n', 'o'].map(k =>
    `<button type="button" class="mat-seg__btn" data-wall-side="${k}" aria-pressed="${k === wallSide}">${esc(sideLabel(faces[k]))}</button>`).join('')}</div>`;
  const finish = M.wallFinish(face.finish);
  const skin = `<div class="mr-subpanel"><h3>${icon('palette')}${esc(t('Js.Editor.WallFinish'))}</h3>${sides}
    <p class="mr-prop__hint">${esc(face.own ? t('Js.Editor.FaceOwn') : face.room ? t('Js.Editor.FaceFromRoom', face.room.name) : t('Js.Editor.FaceOutside'))}</p>
    ${surfaceTiles('wall', 'side.finish', face.finish, face.color)}
    <div class="mr-prop"><span class="mr-prop__label">${esc(t('Js.Editor.Colour'))} · ${esc(finish.label)}</span>${swatches('side.color', face.color, WALL_COLOURS)}</div>
    <div class="mr-actions-inline">
      ${face.room ? `<button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-do="finish-room">${icon('room-rect')}<span>${esc(t('Js.Editor.FinishWholeRoom', face.room.name))}</span></button>` : ''}
      ${face.own ? `<button type="button" class="mat-btn mat-btn--ghost mat-btn--sm" data-do="finish-reset">${icon('restore')}<span>${esc(t('Js.Editor.FinishReset'))}</span></button>` : ''}
    </div></div>`;
  // in 3D the surfaces come first (that is what a click there is for), in 2D the sizes
  return panel(t('Js.Editor.Wall'), 'wall', mode === '3d' ? skin + body : body + skin, deleteButton());
}

function openingPanel(o) {
  const wall = store.plan.walls.find(w => w.id === o.wall);
  const types = M.catalog().openings.map(x => `<option value="${x.type}"${x.type === o.type ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
  const door = M.isDoor(o.type);
  const body = `${field(t('Js.Editor.Kind'), `<select class="mat-select" name="opening.type">${types}</select>`)}
    <div class="mr-two">${field(t('Js.Editor.Width'), numberInput('opening.w', o.w, { min: 10, max: 1000 }))}${field(t('Js.Editor.Height'), numberInput('opening.h', o.h, { min: 10, max: 1000 }))}</div>
    <div class="mr-two">${!door ? field(t('Js.Editor.Sill'), numberInput('opening.sill', o.sill, { min: 0, max: 500 })) : ''}${wall ? field(t('Js.Editor.FromStart'), numberInput('opening.at', o.at, { min: 0, max: M.wallLength(wall) })) : ''}</div>
    ${door && o.type !== 'opening' ? `<div class="mr-actions-inline">
      <button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-do="flip">${icon('rotate')}<span>${esc(t('Js.Editor.Flip'))}</span></button>
      <button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-do="side">${icon('move')}<span>${esc(t('Js.Editor.Hinge'))}</span></button></div>` : ''}`;
  return panel(M.openingType(o.type).label, door ? 'door' : 'window', body, deleteButton());
}

function roomPanel(r) {
  const types = M.catalog().rooms.map(x => `<option value="${x.type}"${x.type === r.type ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
  const head = `${field(t('Js.Editor.Name'), `<input class="mat-input" type="text" name="room.name" maxlength="80" value="${esc(r.name)}" />`)}
    ${field(t('Js.Editor.RoomType'), `<select class="mat-select" name="room.type">${types}</select>`)}
    <div class="mat-stats mr-stats"><div class="mat-stat"><span class="mat-stat__label">${esc(t('Js.Editor.Area'))}</span><span class="mat-stat__value">${esc(M.formatArea(M.areaM2(r.pts)))}</span></div>
      <div class="mat-stat"><span class="mat-stat__label">${esc(t('Js.Editor.Perimeter'))}</span><span class="mat-stat__value">${esc(M.formatLength(M.polygonPerimeter(r.pts)))}</span></div></div>
`;
  const surfaces = `<div class="mr-subpanel"><h3>${icon('top-view')}${esc(t('Js.Editor.Flooring'))}</h3>${surfaceTiles('floor', 'room.floor', r.floor, null)}</div>
    <div class="mr-subpanel"><h3>${icon('palette')}${esc(t('Js.Editor.RoomWalls'))}</h3>
      <p class="mr-prop__hint">${esc(t('Js.Editor.RoomWallsHint'))}</p>
      ${surfaceTiles('wall', 'room.finish', r.finish || 'paint', r.wall)}
      <div class="mr-prop"><span class="mr-prop__label">${esc(t('Js.Editor.WallColour'))}</span>${swatches('room.wall', r.wall, WALL_COLOURS)}</div></div>
`;
  const ai = `${data.ai ? `<button type="button" class="mat-btn mat-btn--primary mat-btn--sm mr-full" data-do="ai-furnish">${icon('sparkles')}<span>${esc(t('Js.Editor.FurnishAi'))}</span></button>` : ''}`;
  return panel(r.name || t('Js.Editor.Room'), 'room-rect', mode === '3d' ? surfaces + head + ai : head + surfaces + ai, deleteButton());
}

function itemPanel(i) {
  const c = M.catalogItem(i.kind);
  const body = `<div class="mr-item-head"><span class="mr-item-head__symbol" data-symbol="${esc(i.kind)}" data-w="${i.w}" data-d="${i.d}" data-color="${esc(i.color)}"></span><span>${esc(c?.label || i.kind)}</span></div>
    <div class="mr-three">${field(t('Js.Editor.Width'), numberInput('item.w', i.w, { min: 1, max: 2000 }))}${field(t('Js.Editor.Depth'), numberInput('item.d', i.d, { min: 1, max: 2000 }))}${field(t('Js.Editor.Height'), numberInput('item.h', i.h, { min: 1, max: 2000 }))}</div>
    <div class="mr-two">${field(t('Js.Editor.Rotation'), numberInput('item.r', i.r || 0, { min: 0, max: 359, step: 1, unit: '°' }))}${field(t('Js.Editor.Elevation'), numberInput('item.elev', i.elev || 0, { min: 0, max: 500 }))}</div>
    <div class="mr-actions-inline">
      <button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-do="rotate" data-by="-90" aria-label="${esc(t('Js.Editor.RotateLeft'))}">${icon('rotate')}<span>−90°</span></button>
      <button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-do="rotate" data-by="90" aria-label="${esc(t('Js.Editor.RotateRight'))}">${icon('rotate')}<span>+90°</span></button>
      <button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-do="duplicate">${icon('copy')}<span>${esc(t('Js.Editor.Duplicate'))}</span></button>
    </div>
    <div class="mr-prop"><span class="mr-prop__label">${esc(t('Js.Editor.Colour'))}</span>${swatches('item.color', i.color, ITEM_COLOURS)}</div>`;
  return panel(c?.label || i.kind, 'sofa', body, deleteButton());
}

function catalogPanel() {
  const cat = M.catalog();
  const q = catalogSearch.trim().toLowerCase();
  const items = cat.items.filter(i => (q ? i.label.toLowerCase().includes(q) : !catalogGroup || i.group === catalogGroup));
  const groups = `<div class="mr-groups" role="tablist">${[{ id: null, label: t('Js.Editor.All') }, ...cat.groups].map(g =>
    `<button type="button" class="mat-chip${(catalogGroup || null) === g.id && !q ? ' is-active' : ''}" data-group="${g.id ?? ''}" aria-pressed="${(catalogGroup || null) === g.id && !q}">${esc(g.label)}</button>`).join('')}</div>`;
  const tiles = items.map(i => `<button type="button" class="mr-cat${lastKind === i.kind ? ' is-on' : ''}" data-kind="${i.kind}" draggable="true" title="${esc(i.label)} · ${i.w} × ${i.d} cm">
      <span class="mr-cat__symbol" data-symbol="${i.kind}" data-w="${i.w}" data-d="${i.d}" data-color="${esc(i.color)}"></span><span class="mr-cat__label">${esc(i.label)}</span></button>`).join('');
  const body = `<input class="mat-input mr-cat-search" type="search" name="catalog.search" placeholder="${esc(t('Js.Editor.SearchFurniture'))}" value="${esc(catalogSearch)}" autocomplete="off" />
    ${groups}<div class="mr-cats">${tiles || `<p class="mr-muted">${esc(t('Js.Editor.NoFurniture'))}</p>`}</div>
    <p class="mr-prop__hint">${esc(t('Js.Editor.CatalogHint'))}</p>`;
  return `<div class="mr-panel mr-panel--catalog"><div class="mr-panel__head">${icon('sofa')}<h2>${esc(t('Js.Editor.Catalog'))}</h2>
    <button type="button" class="mat-btn mat-btn--ghost mat-btn--icon mat-btn--sm mr-panel__close" data-do="close-catalog" aria-label="${esc(t('Js.Editor.Close'))}">${icon('x')}</button></div><div class="mr-panel__body">${body}</div></div>`;
}

/** One property of the selection changed in the inspector: one step that can be undone. */
function applyProperty(name, raw) {
  const [scope, key] = name.split('.');
  const id = store.selection[0];
  const value = typeof raw === 'string' && raw.trim() !== '' && !Number.isNaN(+raw) && !['name', 'type', 'wall', 'color', 'floor'].includes(key) ? +raw : raw;
  if (scope === 'underlay') {
    store.update(p => { if (!p.underlay) { return false; } p.underlay[key] = key === 'visible' ? !!raw : +raw; }, t('Js.Editor.Underlay'));
    return;
  }
  if (scope === 'catalog') { catalogSearch = String(raw); renderInspector(); $('[name="catalog.search"]', inspector)?.focus(); return; }
  if (scope === 'side') {
    const side = wallSide || 'n';
    store.update(p => {
      const w = p.walls.find(x => x.id === id);
      if (!w) { return false; }
      const now = M.faceOf(p, w, side);
      const next = { finish: now.finish, color: now.color };
      if (key === 'finish') {
        const f = M.wallFinish(raw);
        next.finish = raw;
        // brick, stone, concrete and wood bring their own colour; paint, plaster, wallpaper and tiles keep the colour of the wall
        if (f.ownColor || M.wallFinish(now.finish).ownColor) { next.color = f.color; }
      } else {
        next.color = raw;
      }
      w.sides = { n: w.sides?.n || null, o: w.sides?.o || null, [side]: next };
    }, t('Js.Editor.WallFinish'));
    return;
  }
  if (scope === 'room' && key === 'finish') {
    store.update(p => {
      const r = M.findById(p, id)?.obj;
      if (!r) { return false; }
      const f = M.wallFinish(raw);
      if (f.ownColor || M.wallFinish(r.finish || 'paint').ownColor) { r.wall = f.color; }
      r.finish = raw;
    }, t('Js.Editor.RoomWalls'));
    return;
  }
  store.update(p => {
    const hit = M.findById(p, id);
    if (!hit) { return false; }
    const o = hit.obj;
    if (scope === 'wall' && key === 'length') {
      const len = Math.max(5, +value);
      const dir = M.wallDir(o);
      const oldB = [...o.b];
      o.b = M.roundPoint(M.add(o.a, M.scale(dir, len)));
      for (const other of p.walls) {            // the walls that met the old end follow it
        if (other.id === o.id) { continue; }
        if (M.dist(other.a, oldB) < 1) { other.a = [...o.b]; }
        if (M.dist(other.b, oldB) < 1) { other.b = [...o.b]; }
      }
      for (const op of p.openings.filter(x => x.wall === o.id)) { op.at = Math.min(op.at, len - op.w / 2); }
      return;
    }
    if (scope === 'item' && key === 'r') { o.r = M.normalizeAngle(+value); return; }
    if (scope === 'item' && key === 'elev') { if (+value > 0) { o.elev = +value; } else { delete o.elev; } return; }
    if (scope === 'room' && key === 'type') {
      const before = M.roomType(o.type);
      o.type = value;
      const next = M.roomType(value);
      if (!o.name || o.name === before.label) { o.name = next.label; }
      o.floor = next.floor;
      return;
    }
    o[key] = value;
  }, t('Js.Editor.Change'));
}

inspector.addEventListener('change', e => {
  const el = e.target;
  if (!el.name) { return; }
  applyProperty(el.name, el.type === 'checkbox' ? el.checked : el.value);
});
inspector.addEventListener('input', e => {
  const el = e.target;
  if (el.name === 'catalog.search') { catalogSearch = el.value; const pos = el.selectionStart; renderInspector(); const s = $('[name="catalog.search"]', inspector); s?.focus(); s?.setSelectionRange(pos, pos); }
  if (el.type === 'range' && el.name === 'underlay.opacity') { store.preview?.(() => {}); }
});
inspector.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) { e.target.blur(); } });
inspector.addEventListener('focusout', () => setTimeout(() => { if (!inspector.contains(document.activeElement)) { renderInspector(); } }, 0));

inspector.addEventListener('click', e => {
  const set = e.target.closest('[data-set]');
  if (set) { applyProperty(set.dataset.set, set.dataset.value); return; }
  const select = e.target.closest('[data-select]');
  if (select) { store.select([select.dataset.select]); return; }
  const sideBtn = e.target.closest('[data-wall-side]');
  if (sideBtn) { wallSide = sideBtn.dataset.wallSide; renderInspector(); return; }
  const group = e.target.closest('[data-group]');
  if (group) { catalogGroup = group.dataset.group || null; catalogSearch = ''; renderInspector(); return; }
  const kind = e.target.closest('[data-kind]');
  if (kind) { lastKind = kind.dataset.kind; setTool('item', { kind: lastKind }); onStatus(t('Js.Editor.PlaceHint', M.catalogItem(lastKind)?.label || '')); return; }
  const start = e.target.closest('[data-start-tool]');
  if (start) { setTool(start.dataset.startTool, start.dataset.startTool === 'room' ? { mode: 'rect', type: 'living' } : {}); return; }
  const action = e.target.closest('[data-do]')?.dataset.do;
  const id = store.selection[0];
  switch (action) {
    case 'deselect': store.select([]); break;
    case 'close-catalog': setTool('select'); break;
    case 'delete': store.deleteSelection(); break;
    case 'underlay-remove': store.update(p => { p.underlay = null; }, t('Js.Editor.UnderlayRemove')); break;
    case 'flip': store.update(p => { const o = M.findById(p, id)?.obj; if (!o) { return false; } o.flip = !o.flip; }, t('Js.Editor.Flip')); break;
    case 'side': store.update(p => { const o = M.findById(p, id)?.obj; if (!o) { return false; } o.side = !o.side; }, t('Js.Editor.Hinge')); break;
    case 'rotate': store.update(p => { const o = M.findById(p, id)?.obj; if (!o) { return false; } o.r = M.normalizeAngle((o.r || 0) + +e.target.closest('[data-by]').dataset.by); }, t('Js.Editor.Rotate')); break;
    case 'duplicate': {
      let copyId = null;
      store.update(p => { const o = M.findById(p, id)?.obj; if (!o) { return false; } const c = { ...structuredClone(o), id: M.uid('i'), x: o.x + 30, y: o.y + 30 }; copyId = c.id; p.items.push(c); }, t('Js.Editor.Duplicate'));
      if (copyId) { store.select([copyId]); }
      break;
    }
    case 'add-opening': {
      let newId = null;
      const type = e.target.closest('[data-type]').dataset.type;
      store.update(p => { const w = p.walls.find(x => x.id === id); if (!w) { return false; } const o = M.newOpening(type, w, M.wallLength(w) / 2); newId = o.id; p.openings.push(o); }, t(type === 'door' ? 'Js.Editor.AddDoor' : 'Js.Editor.AddWindow'));
      if (newId) { store.select([newId]); }
      break;
    }
    case 'finish-room': {
      // the finish of this face for every wall of the room: the room takes it, the own finishes of its walls towards it go
      store.update(p => {
        const w = p.walls.find(x => x.id === id);
        if (!w) { return false; }
        const face = M.faceOf(p, w, wallSide || 'n');
        const room = face.room && p.rooms.find(r => r.id === face.room.id);
        if (!room) { return false; }
        room.finish = face.finish;
        room.wall = face.color;
        for (const other of p.walls) {
          for (const k of ['n', 'o']) {
            if (other.sides?.[k] && M.roomBeside(p, other, k)?.id === room.id) { other.sides[k] = null; }
          }
          if (other.sides && !other.sides.n && !other.sides.o) { delete other.sides; }
        }
      }, t('Js.Editor.WallFinish'));
      break;
    }
    case 'finish-reset':
      store.update(p => {
        const w = p.walls.find(x => x.id === id);
        if (!w?.sides) { return false; }
        w.sides[wallSide || 'n'] = null;
        if (!w.sides.n && !w.sides.o) { delete w.sides; }
      }, t('Js.Editor.FinishReset'));
      break;
    case 'ai-furnish': openAi('furnish', id); break;
    case 'ai-sketch': openAi('sketch'); break;
  }
});

inspector.addEventListener('dragstart', e => {
  const kind = e.target.closest('[data-kind]')?.dataset.kind;
  if (!kind) { return; }
  e.dataTransfer.setData('application/x-matfig-item', kind);
  e.dataTransfer.effectAllowed = 'copy';
});

// ---- the store tells everybody --------------------------------------------------------------------------------------------------------------

let inspectorFrame = 0;
store.subscribe(e => {
  if (e.type === 'plan' && !e.unchanged && !e.saved) { scheduleSave(); }
  if (e.type === 'history') { updateHistory(); }
  if (e.type === 'selection' && mode === '2d') { wallSide = null; }
  if (e.type === 'selection' || e.type === 'plan') {
    cancelAnimationFrame(inspectorFrame);
    inspectorFrame = requestAnimationFrame(renderInspector);
  }
});

// ---- the AI ------------------------------------------------------------------------------------------------------------------------------

const aiDialog = document.getElementById('ai-dialog');
const ai = sel => aiDialog.querySelector(sel);
let aiTab = 'sketch';
let aiFile = null;
let aiJournalId = null;
let aiBusy = false;

function setAiTab(tab) {
  aiTab = tab;
  aiDialog.querySelectorAll('[data-ai-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.aiTab === tab)));
  aiDialog.querySelectorAll('[data-ai-panel]').forEach(p => { p.hidden = p.dataset.aiPanel !== tab; });
  ai('[data-ai-instruction-box]').hidden = true;
}

function fillRooms(selectedId) {
  const select = ai('[data-ai-room]');
  const rooms = store.plan.rooms.filter(r => r.pts.length >= 3);
  select.innerHTML = rooms.length
    ? rooms.map(r => `<option value="${esc(r.id)}"${r.id === selectedId ? ' selected' : ''}>${esc(r.name)} · ${esc(M.formatArea(M.areaM2(r.pts)))}</option>`).join('')
    : `<option value="">${esc(t('Js.Editor.NoRooms'))}</option>`;
}

function openAi(tab, roomId) {
  if (!data.ai) { toast(t('Js.Ai.NotAvailable'), 'warning'); return; }
  const sel = store.selection.map(id => M.findById(store.plan, id)).find(x => x?.kind === 'room');
  fillRooms(roomId || sel?.obj.id);
  setAiTab(tab || (sel ? 'furnish' : store.plan.walls.length ? 'edit' : 'sketch'));
  ai('[data-ai-result]').hidden = true;
  ai('[data-ai-undo]').hidden = true;
  window.MatUi.dialog.open(aiDialog);
}

aiDialog.addEventListener('click', e => {
  if (e.target.closest('[data-ai-close]')) { if (!aiBusy) { window.MatUi.dialog.close(aiDialog); } return; }
  const tab = e.target.closest('[data-ai-tab]');
  if (tab) { setAiTab(tab.dataset.aiTab); return; }
  const style = e.target.closest('[data-style]');
  if (style) {
    const box = ai('[name="aiFurnishPrompt"]');
    box.value = box.value.trim() ? `${box.value.trim()}, ${style.dataset.style}` : style.dataset.style;
    style.classList.toggle('is-active', true);
    return;
  }
  if (e.target.closest('[data-ai-start]')) { runAi(); return; }
  if (e.target.closest('[data-ai-undo]')) { undoJournal(aiJournalId); return; }
  if (e.target.closest('[data-ai-preview-instruction]')) { previewInstruction(); }
});

ai('[data-ai-file]').addEventListener('change', e => chooseSketch(e.target.files?.[0]));
const drop = ai('[data-ai-drop]');
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('is-over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('is-over'); chooseSketch(e.dataTransfer.files?.[0]); });

function chooseSketch(file) {
  if (!file) { return; }
  aiFile = file;
  const preview = ai('[data-ai-preview]');
  preview.src = URL.createObjectURL(file);
  preview.hidden = false;
  drop.classList.add('has-file');
}

function aiBody(extra = {}) {
  const action = aiTab;
  const prompt = action === 'sketch' ? ai('[name="aiSketchHint"]').value : action === 'furnish' ? ai('[name="aiFurnishPrompt"]').value : ai('[name="aiEditPrompt"]').value;
  return {
    action,
    prompt,
    roomId: action === 'furnish' ? ai('[data-ai-room]').value : null,
    keepItems: action === 'furnish' && ai('[name="aiKeep"]')?.checked === true,
    language: language(),
    revision,
    ...extra,
  };
}

function setRunning(on, title = '', text = '') {
  aiBusy = on;
  ai('[data-ai-run]').hidden = !on;
  ai('[data-ai-run-title]').textContent = title;
  ai('[data-ai-run-text]').textContent = text;
  aiDialog.querySelectorAll('[data-ai-start], [data-ai-preview-instruction], [data-ai-tab]').forEach(b => { b.disabled = on; });
}

function showResult(text, meta, tone = 'success') {
  const box = ai('[data-ai-result]');
  box.hidden = false;
  box.className = `mat-alert mat-alert--${tone}`;
  ai('[data-ai-result-text]').textContent = text;
  ai('[data-ai-result-meta]').textContent = meta || '';
}

async function runAi() {
  if (aiBusy) { return; }
  ai('[data-ai-result]').hidden = true;
  if (aiTab === 'sketch' && !aiFile) { showResult(t('Js.Ai.ChooseSketch'), '', 'warning'); return; }
  if (aiTab === 'furnish' && !ai('[data-ai-room]').value) { showResult(t('Js.Editor.NoRooms'), '', 'warning'); return; }
  if (aiTab === 'edit' && !ai('[name="aiEditPrompt"]').value.trim()) { showResult(t('Js.Ai.EmptyRequest'), '', 'warning'); return; }
  if (aiTab === 'sketch' && store.plan.walls.length && !await window.MatUi.confirm(t('Js.Ai.ReplaceConfirm'), { ok: t('Js.Ai.Replace') })) { return; }

  setRunning(true, t('Js.Ai.Saving'), '');
  if (!await flush()) { setRunning(false); showResult(t('Js.Ai.SaveFirst'), '', 'warning'); return; }
  try {
    let extra = {};
    if (aiTab === 'sketch') {
      setRunning(true, t('Js.Ai.Uploading'), '');
      const img = await uploadSketch(aiFile);
      extra = { imageId: img.id };
    }
    setRunning(true, t(`Js.Ai.Working.${aiTab}`), t('Js.Ai.Patience'));
    const r = await api('POST', `/live/floors/${floorId}/ai`, aiBody(extra));
    if (r.status === 200) {
      revision = r.data.revision;
      store.replace(r.data.plan, { undoable: true, label: t('Js.Ai.Label'), saved: true });
      savedVersion = store.version;
      setState('saved');
      aiJournalId = r.data.journalId;
      ai('[data-ai-undo]').hidden = false;
      showResult(r.data.message, t('Js.Ai.Meta', r.data.tokens.toLocaleString(language())) + (r.data.dropped ? ' · ' + t('Js.Ai.Dropped', r.data.dropped) : ''));
      if (mode === '2d') { requestAnimationFrame(() => view2d.zoomToFit()); }
      if (aiTab === 'sketch') { aiFile = null; ai('[data-ai-preview]').hidden = true; drop.classList.remove('has-file'); }
    } else if (r.status === 409) {
      showResult(r.data?.error || t('Js.Ai.Stale'), '', 'warning');
    } else {
      const link = r.data?.settingsUrl && data.isAdmin ? ` ${t('Js.Ai.Settings')}` : '';
      showResult((r.data?.error || t('Js.Ai.Failed')) + link, '', 'danger');
      if (r.data?.settingsUrl && data.isAdmin) { ai('[data-ai-result-meta]').innerHTML = `<a href="${esc(r.data.settingsUrl)}">${esc(t('Js.Ai.OpenSettings'))}</a>`; }
    }
  } catch (err) {
    showResult(err.message || t('Js.Ai.Failed'), '', 'danger');
  } finally {
    setRunning(false);
  }
}

async function previewInstruction() {
  const box = ai('[data-ai-instruction-box]');
  const r = await api('POST', `/live/floors/${floorId}/ai/preview`, aiBody({ imageId: null }));
  ai('[data-ai-instruction]').textContent = r.status === 200 ? r.data.instruction : (r.data?.error || t('Js.Ai.Failed'));
  box.hidden = false;
  box.open = true;
}

async function undoJournal(id) {
  if (!id) { return; }
  if (!await flush()) { toast(t('Js.Ai.SaveFirst'), 'warning'); return; }
  const r = await api('POST', `/live/journal/${id}/undo`);
  if (r.status === 200) {
    revision = r.data.revision;
    store.replace(r.data.plan, { undoable: true, label: t('Js.Ai.Undone'), saved: true });
    savedVersion = store.version;
    setState('saved');
    toast(r.data.lostLaterChanges ? t('Js.Ai.UndoneLost') : t('Js.Ai.Undone'), r.data.lostLaterChanges ? 'warning' : 'success');
    if (id === aiJournalId) { ai('[data-ai-undo]').hidden = true; aiJournalId = null; }
    if (document.getElementById('journal-dialog').open) { openJournal(); }
  } else {
    toast(r.data?.error || t('Js.Ai.Failed'), 'danger');
  }
}

// ---- the journal of the AI -----------------------------------------------------------------------------------------------------------------

const journalDialog = document.getElementById('journal-dialog');
async function openJournal() {
  const r = await api('GET', `/live/floors/${floorId}/journal`);
  const list = journalDialog.querySelector('[data-journal-list]');
  const entries = r.data?.entries || [];
  list.innerHTML = entries.length ? entries.map(j => `<li class="mat-item mr-journal__item${j.undoneDate ? ' is-undone' : ''}">
      <div class="mat-item__body"><span class="mat-item__title">${esc(j.title)}</span><span class="mat-item__meta">${esc(new Date(j.createDate).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' }))}${j.undoneDate ? ' · ' + esc(t('Js.Ai.WasUndone')) : ''}</span></div>
      ${j.canUndo ? `<button type="button" class="mat-btn mat-btn--secondary mat-btn--sm" data-journal-undo="${j.id}">${icon('undo')}<span>${esc(t('Js.Ai.UndoThis'))}</span></button>` : ''}</li>`).join('')
    : `<li class="mr-muted">${esc(t('Js.Ai.JournalEmpty'))}</li>`;
  if (!journalDialog.open) { window.MatUi.dialog.open(journalDialog); }
}
journalDialog.addEventListener('click', e => {
  if (e.target.closest('[data-journal-close]')) { window.MatUi.dialog.close(journalDialog); return; }
  const undo = e.target.closest('[data-journal-undo]');
  if (undo) { undoJournal(+undo.dataset.journalUndo); }
});

// ---- start -----------------------------------------------------------------------------------------------------------------------------------

setState('saved');
updateHistory();
renderInspector();
restorePending();
requestAnimationFrame(() => { view2d.zoomToFit(); updateZoom(); });
if (root.dataset.editorView === '3d') { setMode('3d'); }
if (root.dataset.openAi) { openAi(root.dataset.openAi); }
