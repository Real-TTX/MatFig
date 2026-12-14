// The side panels of the editor (docs/EDITOR.md "panels.js"): left = Layers (pages + the layer tree) and Assets (components, styles,
// images); right = the inspector tabs Design, Prototype and Inspect. This file builds the frames and the tabs and wires the parts:
//   panels-layers.js     pages and the virtualised layer tree
//   panels-assets.js     components, colour/text/effect styles, images of the file
//   panels-inspector.js  the Design tab
//   panels-prototype.js  the Prototype tab and the connection arrows on the canvas
//   inspect.js           the Inspect tab (the viewer agent's module, loaded when the tab opens)
//   controls.js          the shared inputs
//
//   const panels = createPanels({ store, ctx, left, right });   panels.setLeftTab('assets'); panels.setRightTab('prototype');
import { t } from './texts.js';
import * as M from './model.js';
import { el, icon, clear, segmented, closeAllPopovers } from './controls.js';
import { createLayersPanel } from './panels-layers.js';
import { createAssetsPanel } from './panels-assets.js';
import { createDesignPanel } from './panels-inspector.js';
import { createPrototypePanel } from './panels-prototype.js';

const LEFT_KEY = 'matfig:panel:left';
const RIGHT_KEY = 'matfig:panel:right';

function remembered(key, fallback, allowed) {
  try {
    const v = localStorage.getItem(key);
    return allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

/**
 * A helper for changes from the panels: `live(label, fn)` previews (a drag of a field or the colour picker: one undo step for the
 * whole gesture), `end()` commits it, `apply(fn, label)` is one step at once. Mutators change the given draft document.
 */
export function createEditing(store) {
  let label = null;
  return {
    live(text, fn) {
      if (store.readonly) { return; }
      if (!store.dragging || label !== text) {
        if (store.dragging) { store.commit(); }
        store.begin(text);
        label = text;
      }
      store.preview(fn);
    },
    end() {
      if (label !== null && store.dragging) { store.commit(); }
      label = null;
    },
    apply(fn, text) {
      if (store.readonly) { return false; }
      if (label !== null && store.dragging) { store.commit(); }
      label = null;
      return store.apply(fn, text);
    },
    get active() { return label !== null && store.dragging; },
  };
}

/** The inspect tab: inspect.js (renderInspectPanel) for the selection, drawn again when the selection, the hover or the document change. */
function createInspectTab(host, ctx) {
  const { store } = ctx;
  let module = null;
  let panel = null;
  let failed = false;
  let loading = false;
  let frame = 0;
  let visible = false;
  const body = el('div', { class: 'mf-itab' });
  host.append(body);

  const draw = () => {
    frame = 0;
    if (!visible) { return; }
    if (failed) {
      clear(body).append(el('div', { class: 'mf-panel-empty' }, icon('code-xml'), el('p', { text: t('Js.Editor.InspectMissing') })));
      return;
    }
    if (!module) {
      clear(body).append(el('div', { class: 'mf-panel-empty' }, el('span', { class: 'mat-spinner mat-spinner--sm' })));
      if (!loading) {
        loading = true;
        ctx.modules.inspect().then(m => {
          loading = false;
          if (!m?.renderInspectPanel) { failed = true; } else { module = m; }
          schedule();
        });
      }
      return;
    }
    const id = store.selection.length ? store.selection[store.selection.length - 1] : null;
    try {
      if (!panel) {
        panel = module.renderInspectPanel(body, store.doc, id, {
          imageUrl: ctx.imageUrl,
          codeImageUrl: id2 => `${location.origin}${M.imageHref(ctx.imageUrl, id2)}`,
          allowExport: true,
          fileName: ctx.data.file?.name,
          hint: t('Js.Editor.InspectHint'),
          onSelect: next => store.select([next]),
        });
      } else {
        panel.update(store.doc, id);
      }
    } catch (err) {
      console.error(err);
      panel = null;
      clear(body).append(el('div', { class: 'mf-panel-empty' }, icon('alert'), el('p', { text: t('Js.Editor.InspectFailed') })));
    }
  };
  const schedule = () => { if (!frame) { frame = requestAnimationFrame(draw); } };
  store.on('selection', schedule);
  store.on('page', schedule);
  store.on('change', e => { if (e.kind !== 'preview') { schedule(); } });
  return {
    show(on) { visible = on; if (on) { schedule(); } },
  };
}

/**
 * Builds both panels. `ctx`: { store, data, imageUrl, images, editing, actions, modules } (see editor.js). Returns { setLeftTab,
 * setRightTab, leftTab, rightTab, layers, design, prototype, assets, revealSelection() }.
 */
export function createPanels({ store, ctx, left, right }) {
  // ---- left: Layers | Assets ----
  let leftTab = remembered(LEFT_KEY, 'layers', ['layers', 'assets']);
  const leftBodies = { layers: el('div', { class: 'mf-left__body', data: { tab: 'layers' } }), assets: el('div', { class: 'mf-left__body', data: { tab: 'assets' } }) };
  const leftSeg = segmented({
    options: [{ value: 'layers', label: t('Js.Editor.Tab.Layers') }, { value: 'assets', label: t('Js.Editor.Tab.Assets') }],
    value: leftTab, labels: true, cls: 'mf-tabs', ariaLabel: t('Js.Editor.LeftPanel'),
    onChange: v => api.setLeftTab(v),
  });
  const sheetClose = side => el('button', {
    type: 'button', class: 'mf-ibtn mf-sheet-close', attrs: { 'aria-label': t('Js.Editor.Close'), 'data-tip': t('Js.Editor.Close') },
    on: { click: () => ctx.actions.closeSheets?.() },
  }, icon('x'));
  clear(left).append(
    el('div', { class: 'mf-sheet-grip', attrs: { 'aria-hidden': 'true' } }),
    el('div', { class: 'mf-panel-head' }, leftSeg.el, sheetClose('left')),
    leftBodies.layers, leftBodies.assets,
  );
  const layers = createLayersPanel(leftBodies.layers, ctx);
  const assets = createAssetsPanel(leftBodies.assets, ctx);

  // ---- right: Design | Prototype | Inspect ----
  let rightTab = remembered(RIGHT_KEY, 'design', ['design', 'prototype', 'inspect']);
  const rightBodies = {
    design: el('div', { class: 'mf-right__body', data: { tab: 'design' } }),
    prototype: el('div', { class: 'mf-right__body', data: { tab: 'prototype' } }),
    inspect: el('div', { class: 'mf-right__body', data: { tab: 'inspect' } }),
  };
  const rightSeg = segmented({
    options: [
      { value: 'design', label: t('Js.Editor.Tab.Design') },
      { value: 'prototype', label: t('Js.Editor.Tab.Prototype') },
      { value: 'inspect', label: t('Js.Editor.Tab.Inspect') },
    ],
    value: rightTab, labels: true, cls: 'mf-tabs', ariaLabel: t('Js.Editor.RightPanel'),
    onChange: v => api.setRightTab(v),
  });
  clear(right).append(
    el('div', { class: 'mf-sheet-grip', attrs: { 'aria-hidden': 'true' } }),
    el('div', { class: 'mf-panel-head' }, rightSeg.el, sheetClose('right')),
    rightBodies.design, rightBodies.prototype, rightBodies.inspect,
  );
  const design = createDesignPanel(rightBodies.design, ctx);
  const prototype = createPrototypePanel(rightBodies.prototype, ctx);
  const inspect = createInspectTab(rightBodies.inspect, ctx);

  const api = {
    layers, assets, design, prototype,
    get leftTab() { return leftTab; },
    get rightTab() { return rightTab; },
    setLeftTab(tab) {
      if (tab !== leftTab) { closeAllPopovers(); }
      leftTab = tab;
      leftSeg.set(tab);
      for (const [k, b] of Object.entries(leftBodies)) { b.hidden = k !== tab; }
      layers.show(tab === 'layers');
      assets.show(tab === 'assets');
      remember(LEFT_KEY, tab);
    },
    setRightTab(tab) {
      if (tab !== rightTab) { closeAllPopovers(); }
      rightTab = tab;
      rightSeg.set(tab);
      for (const [k, b] of Object.entries(rightBodies)) { b.hidden = k !== tab; }
      design.show(tab === 'design');
      prototype.show(tab === 'prototype');
      inspect.show(tab === 'inspect');
      remember(RIGHT_KEY, tab);
    },
    revealSelection() { layers.reveal(); },
    rename(id) {
      if (M.findPage(store.doc, id)) { api.setLeftTab('layers'); layers.renamePage(id); return; }
      api.setLeftTab('layers');
      layers.rename(id);
    },
  };
  api.setLeftTab(leftTab);
  api.setRightTab(rightTab);
  return api;
}
