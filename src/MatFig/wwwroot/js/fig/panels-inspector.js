// The Design tab of the inspector: what is selected (instance and component actions), alignment, frame presets, position and size
// (X/Y relative to the frame, W/H with a ratio lock, rotation, corner radius single or per corner, clip content), auto layout
// (direction, wrap, gap, padding, the 3×3 alignment, stretch), resizing (hug/fill/fixed) and constraints, the layer (opacity, blend),
// text, fills, strokes, effects, layout grids and export settings. Several nodes show "Mixed" where they differ; a change goes to each.
// The children of an instance (virtual nodes) are changed through overrides (fills, strokes, visibility, opacity, text).
import { t } from './texts.js';
import * as M from './model.js';
import * as L from './layout.js';
import {
  el, icon, clear, iconButton, numberField, selectField, segmented, toggleButton, checkField, textField, openPopover, openMenu,
  paintEditor, paintSwatchEl, updateSwatch, paintLabel, documentColours, colorPicker, setPressed, prompt, MIXED, fmt, isScrubbing,
} from './controls.js';
import { nodeIcon } from './panels-layers.js';

// ---- helpers -------------------------------------------------------------------------------------------------------------------------

/** The common value of a list (MIXED when they differ, undefined for an empty list). */
function same(list, get) {
  if (!list.length) { return undefined; }
  const first = get(list[0]);
  for (let i = 1; i < list.length; i++) { if (!M.deepEqual(get(list[i]), first)) { return MIXED; } }
  return first;
}

const BLEND_LABELS = () => ({
  normal: t('Js.Editor.Blend.Normal'), multiply: t('Js.Editor.Blend.Multiply'), screen: t('Js.Editor.Blend.Screen'),
  overlay: t('Js.Editor.Blend.Overlay'), darken: t('Js.Editor.Blend.Darken'), lighten: t('Js.Editor.Blend.Lighten'),
});
const EFFECT_LABELS = () => ({
  dropShadow: t('Js.Editor.Effect.DropShadow'), innerShadow: t('Js.Editor.Effect.InnerShadow'),
  layerBlur: t('Js.Editor.Effect.LayerBlur'), backgroundBlur: t('Js.Editor.Effect.BackgroundBlur'),
});
const GRID_LABELS = () => ({ columns: t('Js.Editor.Grid.Columns'), rows: t('Js.Editor.Grid.Rows'), grid: t('Js.Editor.Grid.Grid') });
const SIZING_LABELS = () => ({ fixed: t('Js.Editor.Sizing.Fixed'), hug: t('Js.Editor.Sizing.Hug'), fill: t('Js.Editor.Sizing.Fill') });
const H_CONSTRAINTS = () => ({
  left: t('Js.Editor.Constraint.Left'), right: t('Js.Editor.Constraint.Right'), stretch: t('Js.Editor.Constraint.LeftRight'),
  center: t('Js.Editor.Constraint.Center'), scale: t('Js.Editor.Constraint.Scale'),
});
const V_CONSTRAINTS = () => ({
  top: t('Js.Editor.Constraint.Top'), bottom: t('Js.Editor.Constraint.Bottom'), stretch: t('Js.Editor.Constraint.TopBottom'),
  center: t('Js.Editor.Constraint.Center'), scale: t('Js.Editor.Constraint.Scale'),
});
const CAP_LABELS = () => ({ none: t('Js.Editor.Cap.None'), arrow: t('Js.Editor.Cap.Arrow'), circle: t('Js.Editor.Cap.Circle') });
const EXPORT_SCALES = [0.5, 0.75, 1, 1.5, 2, 3, 4];

const isFrameish = n => n.type === 'frame' || n.type === 'component';
const radiusOk = n => M.canHaveRadius(n);

/** The offset of a node's parent from the nearest frame (through unrotated groups), so X/Y read relative to the frame. */
function frameOffset(doc, id) {
  let dx = 0;
  let dy = 0;
  let parent = M.parentOf(doc, id);
  while (parent && parent.type === 'group') {
    if (Number(parent.rotation)) { return null; }
    dx += Number(parent.x) || 0;
    dy += Number(parent.y) || 0;
    parent = M.parentOf(doc, parent.id);
  }
  return { dx, dy };
}

// ---- the panel -------------------------------------------------------------------------------------------------------------------------

export function createDesignPanel(host, ctx) {
  const { store, editing } = ctx;
  const root = el('div', { class: 'mf-design' });
  host.append(root);
  const ui = { ratio: false, radius: false, padding: false };   // UI choices that are not in the document
  let visible = true;
  let frame = 0;
  let signature = null;
  let sections = [];

  // ---- the selection ----
  function selection() {
    const doc = store.doc;
    const ids = store.selection.filter(id => M.findNode(doc, id)?.type);
    const nodes = ids.map(id => M.findNode(doc, id));
    return {
      doc, ids, nodes,
      single: nodes.length === 1 ? nodes[0] : null,
      virtual: ids.some(id => M.isVirtualId(id)),
      allVirtual: ids.length > 0 && ids.every(id => M.isVirtualId(id)),
      parents: ids.map(id => M.parentOf(doc, id)),
    };
  }

  /**
   * Changes every selected node: fn(node, draft, id). A virtual node gets a copy, and what changed of the overridable fields
   * (fills, strokes, visible, opacity, text, characters) becomes its override. `live`: part of a drag (end with editing.end()).
   */
  function edit(label, fn, { live = false, ids = null } = {}) {
    const list = ids ?? store.selection;
    const run = d => {
      let any = false;
      for (const id of list) {
        const node = M.findNode(d, id);
        if (!node?.type) { continue; }
        if (M.isVirtualId(id)) {
          const copy = M.clone(node);
          fn(copy, d, id);
          const patch = {};
          for (const f of M.OVERRIDE_FIELDS) { if (!M.deepEqual(copy[f], node[f])) { patch[f] = copy[f]; } }
          if (patch.text) {
            // only the text properties that changed: the others keep following the component
            const was = M.textStyleOf(node);
            const changed = {};
            for (const [k, v] of Object.entries(copy.text ?? {})) { if (!M.deepEqual(v, was[k])) { changed[k] = v; } }
            if (Object.keys(changed).length) { patch.text = changed; } else { delete patch.text; }
          }
          if (Object.keys(patch).length && L.setOverride(d, id, patch)) { any = true; }
        } else {
          fn(node, d, id);
          any = true;
        }
      }
      return any;
    };
    if (live) { editing.live(label, run); } else { editing.apply(run, label); }
  }

  /** A field change: map = value → new value (numberField), applied through get/set per node. */
  const numberEdit = (label, get, set) => (map, { live }) => edit(label, (n, d, id) => {
    const v = get(n, d, id);
    if (v === undefined || v === null) { return; }
    set(n, map(Number(v) || 0), d, id);
  }, { live });

  // ---- sections ----
  function section(title, { actions = [], cls = '', id = null } = {}, ...content) {
    // the actions sit at the right edge of the window: their tooltips open towards the left
    for (const a of actions) { if (a?.dataset?.tip) { a.dataset.tipAlign = 'end'; } }
    const head = title ? el('div', { class: 'mf-sec__head' }, el('h3', { class: 'mf-sec__title', text: title }), el('span', { class: 'mf-sec__actions' }, actions)) : null;
    return el('section', { class: ['mf-sec', cls], data: { section: id } }, head, el('div', { class: 'mf-sec__body' }, content));
  }

  const row = (...children) => el('div', { class: 'mf-fields' }, children);

  // -- page (nothing selected) --
  function pageSection() {
    const swatch = paintSwatchEl(M.solid(store.page.background ?? M.DEFAULT_PAGE_BACKGROUND), { cls: 'mf-psw--btn' });
    const button = el('button', { type: 'button', class: 'mf-paint__swatch', attrs: { 'aria-label': t('Js.Editor.PageBackground') } }, swatch);
    const hex = textField({
      value: (store.page.background ?? '').slice(1).toUpperCase(), ariaLabel: t('Js.Editor.PageBackground'), cls: 'mf-paint__hex',
      onChange: v => { const c = M.normalizeHex(v); if (c) { setBackground(c); } else { update(); } },
    });
    const setBackground = (c, live = false) => {
      const run = d => { const p = M.findPage(d, store.pageId); if (!p || p.background === c) { return false; } p.background = c; return true; };
      if (live) { editing.live(t('Js.Editor.Step.PageBackground'), run); } else { editing.apply(run, t('Js.Editor.Step.PageBackground')); }
    };
    button.addEventListener('click', () => {
      const picker = colorPicker({
        color: store.page.background, opacity: 1, showOpacity: false, swatches: documentColours(store.doc),
        onInput: c => setBackground(c.color, true),
        onChange: c => { setBackground(c.color, true); editing.end(); },
      });
      openPopover(button, picker.el, { title: t('Js.Editor.PageBackground'), onClose: () => editing.end() });
    });
    const update = () => {
      updateSwatch(swatch, M.solid(store.page.background ?? M.DEFAULT_PAGE_BACKGROUND));
      hex.set((store.page.background ?? '').slice(1).toUpperCase());
    };
    const stats = el('p', { class: 'mf-sec__note' });
    const updateStats = () => {
      const frames = M.topLevelFrames(store.page).length;
      stats.textContent = t('Js.Editor.PageStats', frames, M.allNodes(store.page).length);
    };
    updateStats();
    const elx = section(t('Js.Editor.Page'), { id: 'page' }, el('div', { class: 'mf-paint mf-paint--page' }, button, hex.el), stats,
      el('p', { class: 'mf-sec__hint' }, icon('mouse-pointer-2'), el('span', { text: t('Js.Editor.NothingSelected') })));
    return { el: elx, update: () => { update(); updateStats(); } };
  }

  // -- the selected node(s) --
  function headerSection(sel) {
    const { single, nodes } = sel;
    const title = el('div', { class: 'mf-selhead' });
    const actions = el('div', { class: 'mf-selhead__actions' });
    const draw = s => {
      clear(title);
      if (s.single) {
        title.append(icon(nodeIcon(s.single), 'mf-selhead__icon'), el('div', { class: 'mf-selhead__text' },
          el('strong', { text: s.single.name || M.typeName(s.single.type, s.single) }),
          el('small', { text: s.allVirtual ? t('Js.Editor.InInstance', M.typeName(s.single.type, s.single)) : M.typeName(s.single.type, s.single) })));
      } else {
        title.append(icon('layers', 'mf-selhead__icon'), el('div', { class: 'mf-selhead__text' }, el('strong', { text: t('Js.Editor.SelectedCount', s.nodes.length) })));
      }
    };
    draw(sel);
    if (single?.type === 'instance') {
      const comp = M.findNode(sel.doc, single.componentId);
      const comps = M.allComponents(sel.doc);
      const swap = selectField({
        tip: t('Js.Editor.SwapInstance'), icon: 'component', cls: 'mf-grow',
        options: comps.map(c => ({ value: c.id, label: c.name })), value: comp?.id ?? '',
        onChange: v => {
          if (v === single.componentId) { return; }
          const target = M.findNode(store.doc, v);
          edit(t('Js.Editor.Step.Swap'), n => { if (n.type !== 'instance') { return; } n.componentId = v; n.overrides = {}; if (target) { n.name = target.name; } });
        },
      });
      if (!sel.allVirtual) { actions.append(row(swap.el)); }
      actions.append(el('div', { class: 'mf-btnrow' },
        comp ? el('button', { type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm', on: { click: () => store.select([comp.id]) } }, icon('component'), el('span', { text: t('Js.Editor.GoToComponent') })) : null,
        !sel.allVirtual ? el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm', on: { click: () => store.detachInstance(single.id) } }, icon('unlink-2'), el('span', { text: t('Js.Editor.Detach') })) : null,
        !sel.allVirtual && Object.keys(single.overrides ?? {}).length ? el('button', {
          type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm',
          on: { click: () => editing.apply(d => L.resetOverrides(d, single.id), t('Js.Editor.Step.ResetOverrides')) },
        }, icon('rotate-ccw'), el('span', { text: t('Js.Editor.ResetOverrides') })) : null));
    } else if (single?.type === 'component') {
      const count = M.instancesOf(sel.doc, single.id).length;
      actions.append(el('div', { class: 'mf-btnrow' },
        el('button', { type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm', on: { click: () => ctx.actions.insertInstance(single.id) } }, icon('instance'), el('span', { text: t('Js.Editor.NewInstance') })),
        count ? el('button', {
          type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm',
          on: { click: () => store.select(M.instancesOf(store.doc, single.id).filter(i => M.pageOf(store.doc, i.id)?.id === store.pageId).map(i => i.id)) },
        }, icon('layers'), el('span', { text: t('Js.Editor.SelectInstances', count) })) : null));
    } else if (nodes.length > 1 && nodes.every(n => n.type === 'instance')) {
      actions.append(el('div', { class: 'mf-btnrow' }, el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm', on: { click: () => store.detachInstance() } }, icon('unlink-2'), el('span', { text: t('Js.Editor.Detach') }))));
    }
    const elx = el('section', { class: 'mf-sec mf-sec--head' }, title, actions.childNodes.length ? actions : null);
    return { el: elx, update: draw };
  }

  // -- align and distribute --
  function alignSection(sel) {
    const can = sel.ids.length >= 2 || (sel.ids.length === 1 && sel.parents[0]?.type && !M.isAutoLayout(sel.parents[0]));
    if (sel.allVirtual || !can) { return null; }
    const b = (name, label, where) => iconButton({ icon: name, label, onClick: () => store.align(where) });
    const dist = (name, label, axis) => iconButton({ icon: name, label, disabled: sel.ids.length < 3, onClick: () => store.distribute(axis) });
    const elx = el('section', { class: 'mf-sec mf-sec--align' }, el('div', { class: 'mf-align' },
      b('object-align-left', t('Js.Editor.Align.Left'), 'left'), b('object-align-center', t('Js.Editor.Align.Center'), 'center'),
      b('object-align-right', t('Js.Editor.Align.Right'), 'right'), b('object-align-top', t('Js.Editor.Align.Top'), 'top'),
      b('object-align-middle', t('Js.Editor.Align.Middle'), 'middle'), b('object-align-bottom', t('Js.Editor.Align.Bottom'), 'bottom'),
      el('span', { class: 'mf-align__sep' }),
      dist('distribute-horizontal', t('Js.Editor.Distribute.Horizontal'), 'horizontal'), dist('distribute-vertical', t('Js.Editor.Distribute.Vertical'), 'vertical')));
    return { el: elx, update() {} };
  }

  // -- frame presets --
  function frameSection(sel) {
    if (sel.virtual || !sel.nodes.length || !sel.nodes.every(isFrameish)) { return null; }
    const options = [{ value: '', label: t('Js.Editor.Preset.Custom') }];
    for (const group of M.FRAME_PRESETS) {
      options.push({ group: M.presetName(group), options: group.items.map(p => ({ value: p.id, label: `${M.presetName(p)} · ${p.width}×${p.height}` })) });
    }
    const current = s => {
      const w = same(s.nodes, n => n.width);
      const h = same(s.nodes, n => n.height);
      if (w === MIXED || h === MIXED) { return MIXED; }
      for (const g of M.FRAME_PRESETS) {
        const hit = g.items.find(p => (p.width === w && p.height === h) || (p.width === h && p.height === w));
        if (hit) { return hit.id; }
      }
      return '';
    };
    const preset = selectField({
      tip: t('Js.Editor.Preset'), icon: 'smartphone', cls: 'mf-grow', options, value: current(sel),
      onChange: id => {
        const p = M.framePreset(id);
        if (!p) { return; }
        edit(t('Js.Editor.Step.Resize'), n => {
          const landscape = n.width > n.height && p.width < p.height;
          n.width = landscape ? p.height : p.width;
          n.height = landscape ? p.width : p.height;
        });
      },
    });
    const orient = segmented({
      options: [{ value: 'portrait', icon: 'smartphone', label: t('Js.Editor.Portrait') }, { value: 'landscape', icon: 'tablet', label: t('Js.Editor.Landscape') }],
      value: same(sel.nodes, n => (n.width > n.height ? 'landscape' : 'portrait')),
      onChange: v => edit(t('Js.Editor.Step.Resize'), n => {
        const isLandscape = n.width > n.height;
        if ((v === 'landscape') !== isLandscape) { const w = n.width; n.width = n.height; n.height = w; }
      }),
    });
    const elx = section(sel.nodes[0].type === 'component' ? t('Js.Editor.Component') : t('Js.Editor.Frame'), { id: 'frame' }, row(preset.el, orient.el));
    return { el: elx, update: s => { preset.set(current(s)); orient.set(same(s.nodes, n => (n.width > n.height ? 'landscape' : 'portrait'))); } };
  }

  // -- position, size, rotation, radius, clip --
  function positionSection(sel) {
    const doc = sel.doc;
    const ro = sel.allVirtual;
    const inAuto = sel.parents.some(p => M.isAutoLayout(p));
    const offsets = new Map(sel.ids.map(id => [id, frameOffset(doc, id) ?? { dx: 0, dy: 0 }]));
    const offOf = id => offsets.get(id) ?? { dx: 0, dy: 0 };
    const x = numberField({
      label: 'X', tip: t('Js.Editor.X'), step: 1, digits: 2,
      onChange: numberEdit(t('Js.Editor.Step.Move'), (n, d, id) => n.x + offOf(id).dx, (n, v, d, id) => { n.x = M.round(v - offOf(id).dx); }),
      onLiveEnd: () => editing.end(),
    });
    const y = numberField({
      label: 'Y', tip: t('Js.Editor.Y'), step: 1, digits: 2,
      onChange: numberEdit(t('Js.Editor.Step.Move'), (n, d, id) => n.y + offOf(id).dy, (n, v, d, id) => { n.y = M.round(v - offOf(id).dy); }),
      onLiveEnd: () => editing.end(),
    });
    const setSize = (axis, v, n) => {
      const value = Math.max(0, M.round(v));
      if (ui.ratio && n.width > 0 && n.height > 0) {
        const f = axis === 'w' ? value / n.width : value / n.height;
        if (axis === 'w') { n.height = n.type === 'line' ? 0 : M.round(n.height * f); n.width = value; } else { n.width = M.round(n.width * f); n.height = value; }
      } else if (axis === 'w') { n.width = value; } else if (n.type !== 'line') { n.height = value; }
    };
    const w = numberField({
      label: 'W', tip: t('Js.Editor.Width'), min: 0, step: 1, digits: 2,
      onChange: numberEdit(t('Js.Editor.Step.Resize'), n => n.width, (n, v) => setSize('w', v, n)), onLiveEnd: () => editing.end(),
    });
    const h = numberField({
      label: 'H', tip: t('Js.Editor.Height'), min: 0, step: 1, digits: 2,
      onChange: numberEdit(t('Js.Editor.Step.Resize'), n => n.height, (n, v) => setSize('h', v, n)), onLiveEnd: () => editing.end(),
    });
    const ratio = toggleButton({ icon: 'link-2', iconOff: 'unlink-2', label: t('Js.Editor.KeepRatio'), pressed: ui.ratio, onChange: on => { ui.ratio = on; ratio.set(on); } });
    const rot = numberField({
      icon: 'rotate', tip: t('Js.Editor.Rotation'), unit: '°', step: 1, digits: 2,
      onChange: numberEdit(t('Js.Editor.Step.Rotate'), n => n.rotation ?? 0, (n, v) => { n.rotation = M.normalizeRotation(v); }), onLiveEnd: () => editing.end(),
    });
    for (const f of [x, y]) { f.setDisabled(ro || inAuto); }
    for (const f of [w, h, rot]) { f.setDisabled(ro); }
    if (sel.nodes.every(n => n.type === 'line')) { h.setDisabled(true); }

    // corner radius
    const withRadius = sel.nodes.filter(radiusOk);
    let radiusBlock = null;
    let updateRadius = () => {};
    if (withRadius.length === sel.nodes.length && sel.nodes.length) {
      const radii = n => (Array.isArray(n.cornerRadius) ? n.cornerRadius : [n.cornerRadius ?? 0, n.cornerRadius ?? 0, n.cornerRadius ?? 0, n.cornerRadius ?? 0]);
      const uniform = s => same(s.nodes, n => { const r = radii(n); return r.every(v => v === r[0]) ? r[0] : MIXED; });
      const all = numberField({
        icon: 'corner-radius', tip: t('Js.Editor.Radius'), min: 0, step: 1, digits: 2,
        onChange: numberEdit(t('Js.Editor.Step.Radius'), n => radii(n)[0], (n, v) => { n.cornerRadius = Math.max(0, M.round(v)); }), onLiveEnd: () => editing.end(),
      });
      const corners = [0, 1, 2, 3].map(i => numberField({
        label: ['↖', '↗', '↘', '↙'][i], tip: [t('Js.Editor.Radius.TopLeft'), t('Js.Editor.Radius.TopRight'), t('Js.Editor.Radius.BottomRight'), t('Js.Editor.Radius.BottomLeft')][i],
        min: 0, step: 1, digits: 2,
        onChange: numberEdit(t('Js.Editor.Step.Radius'), n => radii(n)[i], (n, v) => { const r = [...radii(n)]; r[i] = Math.max(0, M.round(v)); n.cornerRadius = r.every(z => z === r[0]) ? r[0] : r; }),
        onLiveEnd: () => editing.end(),
      }));
      const independent = toggleButton({
        icon: 'scan', label: t('Js.Editor.Radius.Independent'), pressed: ui.radius,
        onChange: on => { ui.radius = on; schedule(true); },
      });
      for (const f of [all, ...corners]) { f.setDisabled(ro); }
      radiusBlock = el('div', { class: 'mf-fields mf-fields--radius' }, ui.radius ? el('div', { class: 'mf-fields mf-fields--4' }, corners.map(c => c.el)) : all.el, independent.el);
      updateRadius = s => {
        const u = uniform(s);
        all.set(u === MIXED ? MIXED : (u ?? 0));
        corners.forEach((c, i) => c.set(same(s.nodes, n => radii(n)[i])));
      };
    }
    // clip content
    const clipNodes = sel.nodes.filter(n => n.type === 'frame' || n.type === 'component' || n.type === 'instance');
    const clip = clipNodes.length === sel.nodes.length && sel.nodes.length ? checkField({
      label: t('Js.Editor.ClipContent'), checked: same(sel.nodes, n => n.clipContent !== false) === true,
      onChange: on => edit(t('Js.Editor.Step.Clip'), n => { n.clipContent = on; }),
    }) : null;
    clip?.setDisabled(ro);

    // shape details
    const extra = [];
    let updateExtra = () => {};
    if (sel.nodes.every(n => n.type === 'polygon')) {
      const sides = numberField({
        icon: 'triangle', tip: t('Js.Editor.Sides'), min: 3, max: M.LIMITS.sides, step: 1, digits: 0,
        onChange: numberEdit(t('Js.Editor.Step.Shape'), n => n.sides ?? 3, (n, v) => { n.sides = Math.round(M.clamp(v, 3, M.LIMITS.sides)); }), onLiveEnd: () => editing.end(),
      });
      extra.push(sides.el);
      updateExtra = s => sides.set(same(s.nodes, n => n.sides ?? 3));
    } else if (sel.nodes.every(n => n.type === 'star')) {
      const points = numberField({
        icon: 'star', tip: t('Js.Editor.Points'), min: 3, max: M.LIMITS.sides, step: 1, digits: 0,
        onChange: numberEdit(t('Js.Editor.Step.Shape'), n => n.points ?? 5, (n, v) => { n.points = Math.round(M.clamp(v, 3, M.LIMITS.sides)); }), onLiveEnd: () => editing.end(),
      });
      const ratioField = numberField({
        icon: 'proportions', tip: t('Js.Editor.InnerRatio'), unit: '%', min: 5, max: 100, step: 1, digits: 0,
        onChange: numberEdit(t('Js.Editor.Step.Shape'), n => (n.innerRatio ?? 0.382) * 100, (n, v) => { n.innerRatio = M.round(M.clamp(v / 100, 0.05, 1), 3); }), onLiveEnd: () => editing.end(),
      });
      extra.push(points.el, ratioField.el);
      updateExtra = s => { points.set(same(s.nodes, n => n.points ?? 5)); ratioField.set(same(s.nodes, n => (n.innerRatio ?? 0.382) * 100)); };
    }
    if (ro) { /* virtual nodes: read-only geometry */ }

    const elx = section(t('Js.Editor.Position'), { id: 'position' },
      el('div', { class: 'mf-fields mf-fields--2' }, x.el, y.el),
      el('div', { class: 'mf-fields mf-fields--wh' }, w.el, h.el, ratio.el),
      el('div', { class: 'mf-fields mf-fields--2' }, rot.el, extra.length ? null : el('span')),
      extra.length ? el('div', { class: 'mf-fields mf-fields--2' }, extra) : null,
      radiusBlock, clip?.el,
      inAuto && !ro ? el('p', { class: 'mf-sec__note' }, t('Js.Editor.PlacedByAutoLayout')) : null);
    const update = s => {
      const offs = new Map(s.ids.map(id => [id, frameOffset(s.doc, id) ?? { dx: 0, dy: 0 }]));
      offsets.clear();
      for (const [k, v] of offs) { offsets.set(k, v); }
      x.set(same(s.ids, id => M.round((M.findNode(s.doc, id).x ?? 0) + offOf(id).dx)));
      y.set(same(s.ids, id => M.round((M.findNode(s.doc, id).y ?? 0) + offOf(id).dy)));
      w.set(same(s.nodes, n => n.width));
      h.set(same(s.nodes, n => n.height));
      rot.set(same(s.nodes, n => n.rotation ?? 0));
      updateRadius(s);
      updateExtra(s);
      clip?.set(same(s.nodes, n => n.clipContent !== false));
    };
    update(sel);
    return { el: elx, update };
  }

  // -- auto layout --
  function autoLayoutSection(sel) {
    if (sel.virtual || !sel.nodes.length || !sel.nodes.every(isFrameish)) { return null; }
    const on = sel.nodes.every(n => M.isAutoLayout(n));
    const some = sel.nodes.some(n => M.isAutoLayout(n));
    const add = iconButton({ icon: 'plus', label: t('Js.Editor.AddAutoLayout'), onClick: () => store.addAutoLayout() });
    const remove = iconButton({
      icon: 'minus', label: t('Js.Editor.RemoveAutoLayout'),
      onClick: () => edit(t('Js.Editor.Step.AutoLayoutOff'), n => { if (n.layout) { n.layout = { ...n.layout, mode: 'none' }; } if (n.sizing) { n.sizing = { horizontal: n.sizing.horizontal === 'hug' ? 'fixed' : n.sizing.horizontal, vertical: n.sizing.vertical === 'hug' ? 'fixed' : n.sizing.vertical }; } }),
    });
    if (!on) {
      const elx = section(t('Js.Editor.AutoLayout'), { actions: [some ? remove : add], id: 'autolayout', cls: 'mf-sec--collapsed' },
        some ? el('p', { class: 'mf-sec__note', text: t('Js.Editor.Mixed') }) : null);
      return { el: elx, update() {} };
    }
    const lay = n => ({ ...M.DEFAULT_LAYOUT, ...(n.layout ?? {}) });
    const setLayout = (label, fn, opts) => edit(label, n => { const l = { ...lay(n), padding: [...L.paddingOf(n.layout)] }; fn(l, n); n.layout = l; }, opts);
    const dir = segmented({
      options: [
        { value: 'horizontal', icon: 'arrow-right', label: t('Js.Editor.Direction.Horizontal') },
        { value: 'vertical', icon: 'arrow-down', label: t('Js.Editor.Direction.Vertical') },
      ],
      value: same(sel.nodes, n => n.layout.mode),
      onChange: v => setLayout(t('Js.Editor.Step.AutoLayout'), l => { l.mode = v; if (v === 'vertical') { l.wrap = false; } }),
    });
    const wrap = toggleButton({
      icon: 'wrap-text', label: t('Js.Editor.Wrap'), pressed: same(sel.nodes, n => !!n.layout.wrap),
      onChange: v => setLayout(t('Js.Editor.Step.AutoLayout'), l => { l.wrap = v; if (v) { l.mode = 'horizontal'; } }),
    });
    const gap = numberField({
      icon: same(sel.nodes, n => n.layout.mode) === 'vertical' ? 'gap-vertical' : 'gap-horizontal', tip: t('Js.Editor.Gap'), min: 0, max: M.LIMITS.gap, step: 1, digits: 2,
      onChange: (map, { live }) => setLayout(t('Js.Editor.Step.Gap'), l => { l.gap = M.round(map(l.gap ?? 0)); if (l.align === 'space-between') { l.align = 'start'; } }, { live }),
      onLiveEnd: () => editing.end(),
    });
    const between = toggleButton({
      icon: 'justify-between', label: t('Js.Editor.SpaceBetween'), pressed: same(sel.nodes, n => n.layout.align === 'space-between'),
      onChange: v => setLayout(t('Js.Editor.Step.AutoLayout'), l => { l.align = v ? 'space-between' : 'start'; }),
    });
    const pad = (label, tip, idx) => numberField({
      label, tip, min: 0, step: 1, digits: 2, icon: label ? null : 'padding',
      onChange: (map, { live }) => setLayout(t('Js.Editor.Step.Padding'), l => { const v = Math.max(0, M.round(map(l.padding[idx[0]]))); for (const i of idx) { l.padding[i] = v; } }, { live }),
      onLiveEnd: () => editing.end(),
    });
    const padH = pad('↔', t('Js.Editor.Padding.Horizontal'), [1, 3]);
    const padV = pad('↕', t('Js.Editor.Padding.Vertical'), [0, 2]);
    const padSides = [
      pad('T', t('Js.Editor.Padding.Top'), [0]), pad('R', t('Js.Editor.Padding.Right'), [1]),
      pad('B', t('Js.Editor.Padding.Bottom'), [2]), pad('L', t('Js.Editor.Padding.Left'), [3]),
    ];
    const padToggle = toggleButton({ icon: 'padding', label: t('Js.Editor.Padding.Each'), pressed: ui.padding, onChange: v => { ui.padding = v; schedule(true); } });

    // the alignment grid: a cell = (main, cross) by the direction
    const grid = el('div', { class: 'mf-algrid', attrs: { role: 'group', 'aria-label': t('Js.Editor.Alignment') } });
    const cells = [];
    const values = ['start', 'center', 'end'];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cell = el('button', {
          type: 'button', class: 'mf-algrid__cell', attrs: { 'aria-label': t('Js.Editor.AlignCell', r + 1, c + 1) },
          on: {
            click: () => setLayout(t('Js.Editor.Step.AutoLayout'), (l) => {
              const horizontal = l.mode !== 'vertical';
              const main = horizontal ? values[c] : values[r];
              const cross = horizontal ? values[r] : values[c];
              if (l.align !== 'space-between') { l.align = main; }
              if (l.crossAlign !== 'stretch') { l.crossAlign = cross; }
            }),
          },
        }, el('span', { class: 'mf-algrid__dot' }));
        cells.push({ cell, r, c });
        grid.append(cell);
      }
    }
    const stretch = checkField({
      label: t('Js.Editor.Stretch'), checked: same(sel.nodes, n => n.layout.crossAlign === 'stretch') === true,
      onChange: v => setLayout(t('Js.Editor.Step.AutoLayout'), l => { l.crossAlign = v ? 'stretch' : 'start'; }),
    });
    const updateGrid = s => {
      const n = s.nodes[0];
      const l = lay(n);
      const horizontal = l.mode !== 'vertical';
      grid.classList.toggle('is-vertical', !horizontal);
      grid.classList.toggle('is-between', l.align === 'space-between');
      grid.classList.toggle('is-stretch', l.crossAlign === 'stretch');
      for (const { cell, r, c } of cells) {
        const main = horizontal ? values[c] : values[r];
        const cross = horizontal ? values[r] : values[c];
        const mainOn = l.align === 'space-between' || l.align === main;
        const crossOn = l.crossAlign === 'stretch' ? (horizontal ? r === 1 : c === 1) : l.crossAlign === cross;
        const active = mainOn && crossOn;
        cell.classList.toggle('is-active', active);
        setPressed(cell, active);
      }
    };
    const elx = section(t('Js.Editor.AutoLayout'), { actions: [remove], id: 'autolayout' },
      el('div', { class: 'mf-fields mf-fields--al' },
        el('div', { class: 'mf-al__left' }, el('div', { class: 'mf-fields' }, dir.el, wrap.el), el('div', { class: 'mf-fields' }, gap.el, between.el)),
        grid),
      ui.padding
        ? el('div', { class: 'mf-fields mf-fields--pad' }, el('div', { class: 'mf-fields mf-fields--4' }, padSides.map(p => p.el)), padToggle.el)
        : el('div', { class: 'mf-fields mf-fields--pad' }, el('div', { class: 'mf-fields mf-fields--2' }, padH.el, padV.el), padToggle.el),
      stretch.el);
    const update = s => {
      dir.set(same(s.nodes, n => n.layout.mode));
      wrap.set(same(s.nodes, n => !!n.layout.wrap));
      const between2 = same(s.nodes, n => n.layout.align === 'space-between');
      between.set(between2);
      gap.set(between2 === true ? MIXED : same(s.nodes, n => n.layout.gap ?? 0));
      if (between2 === true) { gap.input.placeholder = t('Js.Editor.Auto'); }
      const p = i => same(s.nodes, n => L.paddingOf(n.layout)[i]);
      const ph = same(s.nodes, n => { const q = L.paddingOf(n.layout); return q[1] === q[3] ? q[1] : MIXED; });
      const pv = same(s.nodes, n => { const q = L.paddingOf(n.layout); return q[0] === q[2] ? q[0] : MIXED; });
      padH.set(ph);
      padV.set(pv);
      padSides.forEach((f, i) => f.set(p(i)));
      stretch.set(same(s.nodes, n => n.layout.crossAlign === 'stretch'));
      updateGrid(s);
    };
    update(sel);
    return { el: elx, update };
  }

  // -- resizing (hug/fill/fixed) and constraints --
  function layoutSection(sel) {
    if (sel.virtual || !sel.nodes.length) { return null; }
    const doc = sel.doc;
    const parentAuto = sel.parents.every(p => M.isAutoLayout(p));
    const canHug = n => n.type === 'text' || M.isAutoLayout(n) || (n.type === 'instance' && M.isAutoLayout(M.findNode(doc, n.componentId)));
    const hugOk = sel.nodes.every(canHug);
    const sizingOf = (n, axis) => (n.type === 'text' ? M.textSizing(n)[axis] : (n.sizing?.[axis] ?? 'fixed'));
    const options = () => Object.entries(SIZING_LABELS())
      .filter(([v]) => (v !== 'hug' || hugOk) && (v !== 'fill' || parentAuto))
      .map(([value, label]) => ({ value, label }));
    const show = options().length > 1;
    const sizing = axis => selectField({
      tip: axis === 'horizontal' ? t('Js.Editor.Sizing.Width') : t('Js.Editor.Sizing.Height'), icon: axis === 'horizontal' ? 'stretch-horizontal' : 'stretch-vertical',
      cls: 'mf-grow', options: options(), value: same(sel.nodes, n => sizingOf(n, axis)),
      onChange: v => edit(t('Js.Editor.Step.Sizing'), n => {
        n.sizing = { horizontal: sizingOf(n, 'horizontal'), vertical: sizingOf(n, 'vertical'), [axis]: v };
      }),
    });
    const sw = show ? sizing('horizontal') : null;
    const sh = show ? sizing('vertical') : null;

    // constraints: only for children of frames without auto layout
    const constrained = sel.parents.every(p => p?.type && p.type !== 'group' && !M.isAutoLayout(p));
    let constraintsEl = null;
    let updateConstraints = () => {};
    if (constrained) {
      const ch = selectField({
        tip: t('Js.Editor.Constraint.Horizontal'), icon: 'stretch-horizontal', cls: 'mf-grow',
        options: Object.entries(H_CONSTRAINTS()).map(([value, label]) => ({ value, label })), value: same(sel.nodes, n => n.constraints?.horizontal ?? 'left'),
        onChange: v => edit(t('Js.Editor.Step.Constraints'), n => { n.constraints = { ...(n.constraints ?? { vertical: 'top' }), horizontal: v }; }),
      });
      const cv = selectField({
        tip: t('Js.Editor.Constraint.Vertical'), icon: 'stretch-vertical', cls: 'mf-grow',
        options: Object.entries(V_CONSTRAINTS()).map(([value, label]) => ({ value, label })), value: same(sel.nodes, n => n.constraints?.vertical ?? 'top'),
        onChange: v => edit(t('Js.Editor.Step.Constraints'), n => { n.constraints = { ...(n.constraints ?? { horizontal: 'left' }), vertical: v }; }),
      });
      // the widget: click an edge (Shift adds the other side = stretch), the middle lines = centre
      // the line is an element of its own: the toolkit draws the tooltip of [data-tip] with ::after
      const part = (cls, label, axis, value) => el('button', {
        type: 'button', class: ['mf-cons__part', cls], attrs: { 'aria-label': label, 'data-tip': label },
        on: {
          click: e => {
            const current = same(store.selectedNodes, n => n.constraints?.[axis]);
            let next = value;
            const pair = axis === 'horizontal' ? ['left', 'right'] : ['top', 'bottom'];
            if (e.shiftKey && pair.includes(value) && pair.includes(current) && current !== value) { next = 'stretch'; }
            edit(t('Js.Editor.Step.Constraints'), n => { n.constraints = { horizontal: 'left', vertical: 'top', ...(n.constraints ?? {}), [axis]: next }; });
          },
        },
      }, el('span', { class: 'mf-cons__line' }));
      const widget = el('div', { class: 'mf-cons', attrs: { role: 'group', 'aria-label': t('Js.Editor.Constraints') } },
        el('span', { class: 'mf-cons__box' }),
        part('mf-cons__part--top', t('Js.Editor.Constraint.Top'), 'vertical', 'top'),
        part('mf-cons__part--bottom', t('Js.Editor.Constraint.Bottom'), 'vertical', 'bottom'),
        part('mf-cons__part--left', t('Js.Editor.Constraint.Left'), 'horizontal', 'left'),
        part('mf-cons__part--right', t('Js.Editor.Constraint.Right'), 'horizontal', 'right'),
        part('mf-cons__part--hc', t('Js.Editor.Constraint.Center'), 'horizontal', 'center'),
        part('mf-cons__part--vc', t('Js.Editor.Constraint.Center'), 'vertical', 'center'));
      constraintsEl = el('div', { class: 'mf-fields mf-fields--cons' }, widget, el('div', { class: 'mf-cons__selects' }, ch.el, cv.el));
      updateConstraints = s => {
        const hz = same(s.nodes, n => n.constraints?.horizontal ?? 'left');
        const vt = same(s.nodes, n => n.constraints?.vertical ?? 'top');
        ch.set(hz);
        cv.set(vt);
        const on = (cls, yes) => widget.querySelector(`.${cls}`)?.classList.toggle('is-on', yes);
        on('mf-cons__part--left', hz === 'left' || hz === 'stretch');
        on('mf-cons__part--right', hz === 'right' || hz === 'stretch');
        on('mf-cons__part--hc', hz === 'center');
        on('mf-cons__part--top', vt === 'top' || vt === 'stretch');
        on('mf-cons__part--bottom', vt === 'bottom' || vt === 'stretch');
        on('mf-cons__part--vc', vt === 'center');
        widget.classList.toggle('is-scale-h', hz === 'scale');
        widget.classList.toggle('is-scale-v', vt === 'scale');
      };
    }
    if (!show && !constraintsEl) { return null; }
    const elx = section(constraintsEl && !show ? t('Js.Editor.Constraints') : t('Js.Editor.Resizing'), { id: 'layout' },
      show ? el('div', { class: 'mf-fields mf-fields--2' }, sw.el, sh.el) : null, constraintsEl);
    const update = s => {
      sw?.set(same(s.nodes, n => sizingOf(n, 'horizontal')));
      sh?.set(same(s.nodes, n => sizingOf(n, 'vertical')));
      updateConstraints(s);
    };
    update(sel);
    return { el: elx, update };
  }

  // -- layer: opacity, blend mode, visibility --
  function layerSection(sel) {
    const blend = selectField({
      tip: t('Js.Editor.BlendMode'), icon: 'blend', cls: 'mf-grow',
      options: Object.entries(BLEND_LABELS()).map(([value, label]) => ({ value, label })), value: same(sel.nodes, n => n.blendMode ?? 'normal'),
      onChange: v => edit(t('Js.Editor.Step.Blend'), n => { n.blendMode = v; }),
    });
    blend.setDisabled(sel.allVirtual);
    const opacity = numberField({
      icon: 'droplet', tip: t('Js.Editor.Opacity'), unit: '%', min: 0, max: 100, step: 1, digits: 0,
      onChange: numberEdit(t('Js.Editor.Step.Opacity'), n => (n.opacity ?? 1) * 100, (n, v) => { n.opacity = M.round(M.clamp(v / 100, 0, 1), 3); }),
      onLiveEnd: () => editing.end(),
    });
    const eye = toggleButton({
      icon: 'eye', iconOff: 'eye-off', label: t('Js.Editor.Visible'), pressed: same(sel.nodes, n => n.visible !== false),
      onChange: v => edit(v ? t('Js.Editor.Step.Show') : t('Js.Editor.Step.Hide'), n => { n.visible = v; }),
    });
    const elx = section(t('Js.Editor.Layer'), { id: 'layer' }, el('div', { class: 'mf-fields mf-fields--layer' }, blend.el, opacity.el, eye.el));
    const update = s => {
      blend.set(same(s.nodes, n => n.blendMode ?? 'normal'));
      opacity.set(same(s.nodes, n => (n.opacity ?? 1) * 100));
      eye.set(same(s.nodes, n => n.visible !== false));
    };
    update(sel);
    return { el: elx, update };
  }

  // -- styles: a menu of the styles of a kind, create from the selection, detach --
  function styleMenu(anchor, kind, { onPick, onCreate }) {
    const styles = store.doc.styles?.[kind] ?? [];
    const items = styles.map(s => ({
      label: s.name, icon: kind === 'colors' ? 'swatch-book' : (kind === 'texts' ? 'type' : 'shadow'), hint: kind === 'texts' ? M.textStyleLabel(s.text) : null,
      action: () => onPick(s),
    }));
    openMenu([
      items.length ? { heading: { colors: t('Js.Editor.ColourStyles'), texts: t('Js.Editor.TextStyles'), effects: t('Js.Editor.EffectStyles') }[kind] } : null,
      ...items,
      items.length ? 'sep' : null,
      onCreate ? { label: t('Js.Editor.CreateStyle'), icon: 'plus', action: onCreate } : null,
    ], { anchor, align: 'end' });
  }

  async function createStyle(kind, value, link) {
    const fallback = { colors: t('Js.Editor.NewColourStyle'), texts: t('Js.Editor.NewTextStyle'), effects: t('Js.Editor.NewEffectStyle') }[kind];
    const name = await prompt(t('Js.Editor.StyleName'), fallback, { title: t('Js.Editor.CreateStyle') });
    if (!name || !name.trim()) { return; }
    editing.apply(d => {
      const style = M.newStyle(kind, name.trim(), value);
      d.styles[kind].push(style);
      for (const id of store.selection) {
        if (M.isVirtualId(id)) { continue; }
        const n = M.findNode(d, id);
        if (n) { link(n, style); }
      }
    }, t('Js.Editor.Step.CreateStyle'));
  }

  function styleRow(style, kind, swatch, onDetach, onEdit) {
    return el('div', { class: 'mf-stylerow' },
      el('button', { type: 'button', class: 'mf-stylerow__main', on: { click: e => onEdit?.(e.currentTarget) }, attrs: { 'aria-label': style.name } },
        swatch, el('span', { class: 'mf-stylerow__name', text: style.name })),
      iconButton({ icon: 'unlink-2', label: t('Js.Editor.DetachStyle'), onClick: onDetach }));
  }

  // -- text --
  function textSection(sel) {
    if (!sel.nodes.length || !sel.nodes.every(n => n.type === 'text')) { return null; }
    const st = n => M.textStyleOf(n);
    const setText = (label, fn, opts) => edit(label, n => { const s = { ...st(n) }; fn(s, n); n.text = s; n.textStyleId = null; }, opts);
    const styleId = same(sel.nodes, n => n.textStyleId ?? null);
    const style = styleId && styleId !== MIXED ? M.findStyle(sel.doc, styleId)?.style : null;
    const styleBtn = iconButton({
      icon: 'swatch-book', label: t('Js.Editor.TextStyles'),
      onClick: () => styleMenu(styleBtn, 'texts', {
        onPick: s => edit(t('Js.Editor.Step.ApplyStyle'), n => { M.linkStyle(n, 'text', s); }),
        onCreate: sel.allVirtual ? null : () => createStyle('texts', st(sel.nodes[0]), (n, s) => M.linkStyle(n, 'text', s)),
      }),
    });
    const families = [...M.FONT_FAMILIES];
    for (const n of sel.nodes) { const f = st(n).fontFamily; if (f && !families.includes(f)) { families.push(f); } }
    const family = selectField({
      tip: t('Js.Editor.Font'), cls: 'mf-grow', options: families.map(f => ({ value: f, label: f })), value: same(sel.nodes, n => st(n).fontFamily),
      onChange: v => setText(t('Js.Editor.Step.Text'), s => { s.fontFamily = v; }),
    });
    const weight = selectField({
      tip: t('Js.Editor.Weight'), cls: 'mf-grow', options: M.FONT_WEIGHTS.map(w => ({ value: String(w), label: `${M.fontWeightName(w)} · ${w}` })),
      value: (() => { const w = same(sel.nodes, n => st(n).fontWeight); return w === MIXED ? MIXED : String(w); })(),
      onChange: v => setText(t('Js.Editor.Step.Text'), s => { s.fontWeight = Number(v); }),
    });
    const italic = toggleButton({ icon: 'italic', label: t('Js.Editor.Italic'), pressed: same(sel.nodes, n => !!st(n).italic), onChange: v => setText(t('Js.Editor.Step.Text'), s => { s.italic = v; }) });
    const size = numberField({
      icon: 'a-large-small', tip: t('Js.Editor.FontSize'), min: 1, max: M.LIMITS.fontSize, step: 1, digits: 2,
      onChange: (map, { live }) => setText(t('Js.Editor.Step.Text'), s => { s.fontSize = M.round(M.clamp(map(s.fontSize), 1, M.LIMITS.fontSize)); }, { live }),
      onLiveEnd: () => editing.end(),
    });
    const lineHeight = numberField({
      icon: 'line-spacing', tip: t('Js.Editor.LineHeight'), min: 0, step: 1, digits: 2,
      onChange: (map, { live }) => setText(t('Js.Editor.Step.Text'), s => { const v = map(M.lineHeightPx(s)); s.lineHeight = v > 0 ? M.round(v) : null; }, { live }),
      onLiveEnd: () => editing.end(),
    });
    lineHeight.input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && /^a(uto)?$/i.test(lineHeight.input.value.trim())) {
        e.stopImmediatePropagation();
        e.preventDefault();
        setText(t('Js.Editor.Step.Text'), s => { s.lineHeight = null; });
      }
    }, true);
    const spacing = numberField({
      icon: 'baseline', tip: t('Js.Editor.LetterSpacing'), step: 0.1, digits: 2,
      onChange: (map, { live }) => setText(t('Js.Editor.Step.Text'), s => { s.letterSpacing = M.round(map(s.letterSpacing ?? 0)); }, { live }),
      onLiveEnd: () => editing.end(),
    });
    const align = segmented({
      options: [
        { value: 'left', icon: 'text-align-left', label: t('Js.Editor.TextAlign.Left') }, { value: 'center', icon: 'text-align-center', label: t('Js.Editor.TextAlign.Center') },
        { value: 'right', icon: 'text-align-right', label: t('Js.Editor.TextAlign.Right') }, { value: 'justify', icon: 'text-align-justify', label: t('Js.Editor.TextAlign.Justify') },
      ],
      value: same(sel.nodes, n => st(n).align), onChange: v => setText(t('Js.Editor.Step.Text'), s => { s.align = v; }),
    });
    const valign = segmented({
      options: [
        { value: 'top', icon: 'valign-top', label: t('Js.Editor.VAlign.Top') }, { value: 'center', icon: 'valign-middle', label: t('Js.Editor.VAlign.Middle') },
        { value: 'bottom', icon: 'valign-bottom', label: t('Js.Editor.VAlign.Bottom') },
      ],
      value: same(sel.nodes, n => n.verticalAlign ?? 'top'), onChange: v => edit(t('Js.Editor.Step.Text'), n => { n.verticalAlign = v; }),
    });
    valign.setDisabled(sel.allVirtual);
    const decoration = segmented({
      options: [
        { value: 'none', icon: 'x', label: t('Js.Editor.Decoration.None') }, { value: 'underline', icon: 'underline', label: t('Js.Editor.Decoration.Underline') },
        { value: 'strike', icon: 'strikethrough', label: t('Js.Editor.Decoration.Strike') },
      ],
      value: same(sel.nodes, n => st(n).decoration ?? 'none'), onChange: v => setText(t('Js.Editor.Step.Text'), s => { s.decoration = v; }),
    });
    const textCase = segmented({
      options: [
        { value: 'none', icon: 'minus', label: t('Js.Editor.Case.None') }, { value: 'upper', icon: 'case-upper', label: t('Js.Editor.Case.Upper') },
        { value: 'lower', icon: 'case-lower', label: t('Js.Editor.Case.Lower') }, { value: 'title', icon: 'case-sensitive', label: t('Js.Editor.Case.Title') },
      ],
      value: same(sel.nodes, n => st(n).case ?? 'none'), onChange: v => setText(t('Js.Editor.Step.Text'), s => { s.case = v; }),
    });
    const resize = segmented({
      options: [
        { value: 'width', icon: 'stretch-horizontal', label: t('Js.Editor.AutoResize.Width') }, { value: 'height', icon: 'stretch-vertical', label: t('Js.Editor.AutoResize.Height') },
        { value: 'none', icon: 'frame', label: t('Js.Editor.AutoResize.Fixed') },
      ],
      value: same(sel.nodes, n => n.autoResize ?? 'none'), onChange: v => edit(t('Js.Editor.Step.Text'), n => { n.autoResize = v; n.sizing = M.textSizing(n); }),
    });
    resize.setDisabled(sel.allVirtual);
    // the content of a text inside an instance: an override
    const content = sel.allVirtual && sel.single ? textField({
      value: sel.single.characters ?? '', multiline: true, ariaLabel: t('Js.Editor.TextContent'), cls: 'mf-text--content',
      onChange: v => edit(t('Js.Editor.Step.Text'), n => { n.characters = v.slice(0, M.LIMITS.characters); }),
    }) : null;
    const styleBlock = style
      ? styleRow(style, 'texts', el('span', { class: 'mf-stylerow__aa', text: 'Ag' }),
        () => edit(t('Js.Editor.Step.DetachStyle'), n => { n.textStyleId = null; }),
        btn => styleMenu(btn, 'texts', { onPick: s => edit(t('Js.Editor.Step.ApplyStyle'), n => { M.linkStyle(n, 'text', s); }) }))
      : null;
    const elx = section(t('Js.Editor.Text'), { actions: [styleBtn], id: 'text' },
      styleBlock,
      styleBlock ? null : el('div', { class: 'mf-fields' }, family.el),
      styleBlock ? null : el('div', { class: 'mf-fields' }, weight.el, italic.el),
      styleBlock ? null : el('div', { class: 'mf-fields mf-fields--3' }, size.el, lineHeight.el, spacing.el),
      el('div', { class: 'mf-fields mf-fields--spread' }, align.el, valign.el),
      el('div', { class: 'mf-fields mf-fields--spread' }, decoration.el, textCase.el),
      el('div', { class: 'mf-fields mf-fields--spread' }, el('span', { class: 'mf-fields__label', text: t('Js.Editor.AutoResize') }), resize.el),
      content ? el('div', { class: 'mf-fields' }, content.el) : null);
    const update = s => {
      family.set(same(s.nodes, n => st(n).fontFamily));
      const w = same(s.nodes, n => st(n).fontWeight);
      weight.set(w === MIXED ? MIXED : String(w));
      italic.set(same(s.nodes, n => !!st(n).italic));
      size.set(same(s.nodes, n => st(n).fontSize));
      const lh = same(s.nodes, n => st(n).lineHeight ?? null);
      lineHeight.set(lh === null ? same(s.nodes, n => M.lineHeightPx(st(n))) : (lh === MIXED ? MIXED : lh));
      if (lh === null) { lineHeight.input.placeholder = t('Js.Editor.Auto'); }
      spacing.set(same(s.nodes, n => st(n).letterSpacing ?? 0));
      align.set(same(s.nodes, n => st(n).align));
      valign.set(same(s.nodes, n => n.verticalAlign ?? 'top'));
      decoration.set(same(s.nodes, n => st(n).decoration ?? 'none'));
      textCase.set(same(s.nodes, n => st(n).case ?? 'none'));
      resize.set(same(s.nodes, n => n.autoResize ?? 'none'));
      content?.set(s.single?.characters ?? '');
    };
    update(sel);
    return { el: elx, update };
  }

  // -- fills and strokes: a list of paints --
  function paintsSection(sel, field) {
    const isFill = field === 'fills';
    const nodes = sel.nodes.filter(n => n.type !== 'group');
    if (!nodes.length) { return null; }
    if (isFill && nodes.every(n => n.type === 'line')) { return null; }
    const styleKey = isFill ? 'fillStyleId' : 'strokeStyleId';
    const linkField = isFill ? 'fill' : 'stroke';
    const label = isFill ? t('Js.Editor.Fill') : t('Js.Editor.Stroke');
    const stepPaint = isFill ? t('Js.Editor.Step.Fill') : t('Js.Editor.Step.Stroke');
    const list = same(nodes, n => n[field] ?? []);
    const mixed = list === MIXED;
    const paints = mixed ? [] : (list ?? []);
    const styleId = same(nodes, n => n[styleKey] ?? null);
    const style = styleId && styleId !== MIXED ? M.findStyle(sel.doc, styleId)?.style : null;
    const imageUrl = ctx.imageUrl;
    const setPaints = (labelText, fn, opts) => edit(labelText, n => {
      if (n.type === 'group') { return; }
      const next = M.clone(n[field] ?? []);
      fn(next, n);
      n[field] = next;
      n[styleKey] = null;
    }, opts);
    const add = iconButton({
      icon: 'plus', label: isFill ? t('Js.Editor.AddFill') : t('Js.Editor.AddStroke'),
      onClick: () => {
        if (mixed) { edit(stepPaint, n => { n[field] = [isFill ? M.solid(M.DEFAULT_SHAPE_FILL) : M.solid('#000000')]; n[styleKey] = null; }); return; }
        setPaints(stepPaint, (next, n) => {
          const top = next.at(-1);
          next.push(top ? { ...M.clone(top), visible: true } : (isFill ? M.solid(n.type === 'text' ? '#000000' : (n.type === 'frame' ? '#ffffff' : M.DEFAULT_SHAPE_FILL)) : M.solid('#000000')));
          if (!isFill && (Number(n.strokeWidth) || 0) <= 0) { n.strokeWidth = 1; }
        });
      },
    });
    const styleBtn = iconButton({
      icon: 'swatch-book', label: t('Js.Editor.ColourStyles'),
      onClick: () => styleMenu(styleBtn, 'colors', {
        onPick: s => edit(t('Js.Editor.Step.ApplyStyle'), n => { M.linkStyle(n, linkField, s); }),
        onCreate: !mixed && paints.length && !sel.allVirtual ? () => createStyle('colors', paints.at(-1), (n, s) => M.linkStyle(n, linkField, s)) : null,
      }),
    });
    const listEl = el('div', { class: 'mf-paints' });
    const rows = [];

    const openEditor = (anchor, index) => {
      const current = (store.selectedNodes.find(n => n.type !== 'group')?.[field] ?? [])[index];
      if (!current) { return; }
      const editor = paintEditor({
        paint: current, images: ctx.images, swatches: documentColours(store.doc), allowImage: true,
        onInput: p => setPaints(stepPaint, next => { if (next[index]) { next[index] = p; } }, { live: true }),
        onChange: p => { setPaints(stepPaint, next => { if (next[index]) { next[index] = p; } }, { live: true }); editing.end(); },
      });
      openPopover(anchor, editor.el, { title: label, onClose: () => editing.end(), cls: 'mf-pop--paint' });
    };

    const paintRow = (paint, index) => {
      const swatch = paintSwatchEl(paint, { imageUrl });
      const swatchBtn = el('button', { type: 'button', class: 'mf-paint__swatch', attrs: { 'aria-label': t('Js.Editor.EditPaint') }, on: { click: () => openEditor(swatchBtn, index) } }, swatch);
      const hex = paint.type === 'solid'
        ? textField({
          value: paintLabel(paint), ariaLabel: t('Js.Editor.Colour.Hex'), cls: 'mf-paint__hex',
          onChange: v => { const c = M.normalizeHex(v); if (c) { setPaints(stepPaint, next => { if (next[index]) { next[index] = { ...next[index], color: c }; } }); } else { update(selection()); } },
        })
        : null;
      const name = paint.type !== 'solid'
        ? el('button', { type: 'button', class: 'mf-paint__name', text: paintLabel(paint), on: { click: () => openEditor(swatchBtn, index) } })
        : null;
      const opacity = numberField({
        tip: t('Js.Editor.Opacity'), unit: '%', min: 0, max: 100, step: 1, digits: 0, value: (paint.opacity ?? 1) * 100, cls: 'mf-paint__opacity', label: '',
        onChange: (map, { live }) => setPaints(stepPaint, next => { if (next[index]) { next[index].opacity = M.round(M.clamp(map((next[index].opacity ?? 1) * 100) / 100, 0, 1), 3); } }, { live }),
        onLiveEnd: () => editing.end(),
      });
      const eye = toggleButton({
        icon: 'eye', iconOff: 'eye-off', label: t('Js.Editor.Visible'), pressed: paint.visible !== false,
        onChange: v => setPaints(stepPaint, next => { if (next[index]) { next[index].visible = v; } }),
      });
      const remove = iconButton({ icon: 'minus', label: t('Js.Editor.Remove'), onClick: () => setPaints(stepPaint, next => { next.splice(index, 1); }) });
      const handle = el('span', { class: 'mf-paint__handle', attrs: { 'aria-hidden': 'true' } }, icon('chevrons-up-down'));
      const r = el('div', { class: ['mf-paint', paint.visible === false ? 'is-hidden' : ''], data: { index: String(index) } }, handle, swatchBtn, hex?.el ?? name, opacity.el, eye.el, remove);
      reorderable(r, handle, index);
      rows.push({
        el: r,
        update(p) {
          updateSwatch(swatch, p, { imageUrl });
          hex?.set(paintLabel(p));
          if (name) { name.textContent = paintLabel(p); }
          opacity.set((p.opacity ?? 1) * 100);
          eye.set(p.visible !== false);
          r.classList.toggle('is-hidden', p.visible === false);
        },
      });
      return r;
    };

    // reordering by the handle: rows are shown top paint first
    const reorderable = (r, handle, index) => {
      handle.addEventListener('pointerdown', e => {
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        r.classList.add('is-dragging');
        let target = index;
        const move = ev => {
          for (const x of listEl.children) { x.classList.remove('is-drop-before', 'is-drop-after'); }
          const over = [...listEl.children].find(x => { const b = x.getBoundingClientRect(); return ev.clientY >= b.top && ev.clientY < b.bottom; });
          if (!over || over === r) { target = index; return; }
          const b = over.getBoundingClientRect();
          const before = ev.clientY < b.top + b.height / 2;
          over.classList.add(before ? 'is-drop-before' : 'is-drop-after');
          const overIndex = Number(over.dataset.index);
          // shown reversed: "before" (above) = a higher index
          target = before ? overIndex + (overIndex > index ? 0 : 1) : overIndex - (overIndex < index ? 0 : 1);
        };
        const up = () => {
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', up);
          handle.removeEventListener('pointercancel', up);
          r.classList.remove('is-dragging');
          for (const x of listEl.children) { x.classList.remove('is-drop-before', 'is-drop-after'); }
          const to = M.clamp(target, 0, paints.length - 1);
          if (to !== index) { setPaints(stepPaint, next => { const [p] = next.splice(index, 1); next.splice(to, 0, p); }); }
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
      });
    };

    if (mixed) {
      listEl.append(el('p', { class: 'mf-sec__note', text: t('Js.Editor.MixedPaints') }));
    } else if (style) {
      const sw = paintSwatchEl(style.paint, { imageUrl });
      listEl.append(styleRow(style, 'colors', sw, () => edit(t('Js.Editor.Step.DetachStyle'), n => { n[styleKey] = null; }), anchor => {
        // editing a linked colour style changes the style (and every node that uses it)
        const idx = (store.doc.styles.colors ?? []).findIndex(s => s.id === style.id);
        if (idx < 0) { return; }
        const editor = paintEditor({
          paint: style.paint, images: ctx.images, swatches: documentColours(store.doc),
          onInput: p => editing.live(t('Js.Editor.Step.EditStyle'), d => { const s = d.styles.colors.find(x => x.id === style.id); if (s) { s.paint = p; } }),
          onChange: p => { editing.live(t('Js.Editor.Step.EditStyle'), d => { const s = d.styles.colors.find(x => x.id === style.id); if (s) { s.paint = p; } }); editing.end(); },
        });
        openPopover(anchor, editor.el, { title: style.name, onClose: () => editing.end(), cls: 'mf-pop--paint' });
      }));
    } else {
      for (let i = paints.length - 1; i >= 0; i--) { listEl.append(paintRow(paints[i], i)); }
    }

    // stroke details
    let strokeExtra = null;
    let updateStrokeExtra = () => {};
    if (!isFill && !mixed && (paints.length || style) && !sel.allVirtual) {
      const width = numberField({
        icon: 'line', tip: t('Js.Editor.StrokeWidth'), min: 0, max: M.LIMITS.strokeWidth, step: 1, digits: 2,
        onChange: numberEdit(t('Js.Editor.Step.Stroke'), n => n.strokeWidth ?? 1, (n, v) => { n.strokeWidth = M.round(M.clamp(v, 0, M.LIMITS.strokeWidth)); }),
        onLiveEnd: () => editing.end(),
      });
      const alignOk = nodes.every(n => n.type !== 'line' && n.type !== 'path');
      const alignSel = alignOk ? selectField({
        tip: t('Js.Editor.StrokeAlign'), cls: 'mf-grow',
        options: [{ value: 'inside', label: t('Js.Editor.StrokeAlign.Inside') }, { value: 'center', label: t('Js.Editor.StrokeAlign.Center') }, { value: 'outside', label: t('Js.Editor.StrokeAlign.Outside') }],
        value: same(nodes, n => n.strokeAlign ?? 'inside'), onChange: v => edit(t('Js.Editor.Step.Stroke'), n => { n.strokeAlign = v; }),
      }) : null;
      const dashText = n => (Array.isArray(n.strokeDash) && n.strokeDash.length ? n.strokeDash.join(', ') : '');
      const dashKind = n => (!n.strokeDash?.length ? 'solid' : (n.strokeDash.length === 2 && n.strokeDash[0] <= (n.strokeWidth ?? 1) ? 'dotted' : 'dashed'));
      const dashSel = selectField({
        tip: t('Js.Editor.Dash'), cls: 'mf-grow',
        options: [{ value: 'solid', label: t('Js.Editor.Dash.Solid') }, { value: 'dashed', label: t('Js.Editor.Dash.Dashed') }, { value: 'dotted', label: t('Js.Editor.Dash.Dotted') }],
        value: same(nodes, dashKind),
        onChange: v => edit(t('Js.Editor.Step.Stroke'), n => {
          const w = Math.max(1, Number(n.strokeWidth) || 1);
          n.strokeDash = v === 'solid' ? [] : (v === 'dotted' ? [w, w * 2] : [w * 4, w * 4]);
        }),
      });
      const dashField = textField({
        value: same(nodes, dashText), placeholder: '4, 4', ariaLabel: t('Js.Editor.DashPattern'), cls: 'mf-grow',
        onChange: v => {
          const parts = v.split(/[\s,;]+/).map(Number).filter(x => Number.isFinite(x) && x >= 0).slice(0, M.LIMITS.dash);
          edit(t('Js.Editor.Step.Stroke'), n => { n.strokeDash = parts.some(x => x > 0) ? parts : []; });
        },
      });
      const lines = nodes.every(n => n.type === 'line' || n.type === 'path');
      const caps = lines ? ['startCap', 'endCap'].map(key => selectField({
        tip: key === 'startCap' ? t('Js.Editor.StartCap') : t('Js.Editor.EndCap'), icon: key === 'startCap' ? 'chevrons-left' : 'chevrons-right', cls: 'mf-grow',
        options: Object.entries(CAP_LABELS()).map(([value, l]) => ({ value, label: l })), value: same(nodes, n => n[key] ?? 'none'),
        onChange: v => edit(t('Js.Editor.Step.Stroke'), n => { if (n.type === 'line') { n[key] = v; } }),
      })) : null;
      strokeExtra = el('div', { class: 'mf-stroke-extra' },
        el('div', { class: 'mf-fields mf-fields--2' }, width.el, alignSel?.el ?? el('span')),
        el('div', { class: 'mf-fields mf-fields--2' }, dashSel.el, dashField.el),
        caps && nodes.every(n => n.type === 'line') ? el('div', { class: 'mf-fields mf-fields--2' }, caps[0].el, caps[1].el) : null);
      updateStrokeExtra = s => {
        const ns = s.nodes.filter(n => n.type !== 'group');
        width.set(same(ns, n => n.strokeWidth ?? 1));
        alignSel?.set(same(ns, n => n.strokeAlign ?? 'inside'));
        dashSel.set(same(ns, dashKind));
        dashField.set(same(ns, dashText));
        caps?.forEach((c, i) => c.set(same(ns, n => n[i ? 'endCap' : 'startCap'] ?? 'none')));
      };
    }

    const empty = !mixed && !style && !paints.length;
    const elx = section(label, { actions: [styleBtn, add], id: field, cls: empty ? 'mf-sec--collapsed' : '' }, listEl, strokeExtra);
    const update = s => {
      const ns = s.nodes.filter(n => n.type !== 'group');
      const l = same(ns, n => n[field] ?? []);
      if (l === MIXED || !Array.isArray(l)) { return; }
      for (const r of rows) {
        const i = Number(r.el.dataset.index);
        if (l[i]) { r.update(l[i]); }
      }
      updateStrokeExtra(s);
    };
    updateStrokeExtra(sel);
    return { el: elx, update };
  }

  // -- effects --
  function effectsSection(sel) {
    if (sel.allVirtual || !sel.nodes.length) { return null; }
    const list = same(sel.nodes, n => n.effects ?? []);
    const mixed = list === MIXED;
    const effects = mixed ? [] : (list ?? []);
    const styleId = same(sel.nodes, n => n.effectStyleId ?? null);
    const style = styleId && styleId !== MIXED ? M.findStyle(sel.doc, styleId)?.style : null;
    const setEffects = (fn, opts) => edit(t('Js.Editor.Step.Effects'), n => { const next = M.clone(n.effects ?? []); fn(next, n); n.effects = next; n.effectStyleId = null; }, opts);
    const add = iconButton({
      icon: 'plus', label: t('Js.Editor.AddEffect'),
      onClick: () => (mixed ? edit(t('Js.Editor.Step.Effects'), n => { n.effects = [M.newEffect('dropShadow')]; n.effectStyleId = null; }) : setEffects(next => { next.push(M.newEffect('dropShadow')); })),
    });
    const styleBtn = iconButton({
      icon: 'swatch-book', label: t('Js.Editor.EffectStyles'),
      onClick: () => styleMenu(styleBtn, 'effects', {
        onPick: s => edit(t('Js.Editor.Step.ApplyStyle'), n => { M.linkStyle(n, 'effect', s); }),
        onCreate: !mixed && effects.length ? () => createStyle('effects', effects, (n, s) => M.linkStyle(n, 'effect', s)) : null,
      }),
    });
    const listEl = el('div', { class: 'mf-fxlist' });
    const rows = [];
    const openDetails = (anchor, index) => {
      const fx = () => (store.selectedNodes[0]?.effects ?? [])[index];
      const e = fx();
      if (!e) { return; }
      const shadow = e.type === 'dropShadow' || e.type === 'innerShadow';
      const f = (labelText, key, opts = {}) => numberField({
        label: labelText, tip: opts.tip ?? labelText, min: opts.min ?? -Infinity, max: opts.max ?? Infinity, step: 1, digits: 2, value: e[key] ?? 0,
        onChange: (map, { live }) => setEffects(next => { if (next[index]) { next[index][key] = M.round(M.clamp(map(next[index][key] ?? 0), opts.min ?? -1e6, opts.max ?? 1e6)); } }, { live }),
        onLiveEnd: () => editing.end(),
      });
      const fields = shadow
        ? [f('X', 'x'), f('Y', 'y'), f(t('Js.Editor.Blur'), 'blur', { min: 0, max: M.LIMITS.blur }), f(t('Js.Editor.Spread'), 'spread')]
        : [f(t('Js.Editor.Blur'), 'blur', { min: 0, max: M.LIMITS.blur })];
      const picker = shadow ? colorPicker({
        color: e.color ?? '#000000', opacity: e.opacity ?? 0.25, swatches: documentColours(store.doc),
        onInput: c => setEffects(next => { if (next[index]) { next[index].color = c.color; next[index].opacity = c.opacity; } }, { live: true }),
        onChange: c => { setEffects(next => { if (next[index]) { next[index].color = c.color; next[index].opacity = c.opacity; } }, { live: true }); editing.end(); },
      }) : null;
      const body = el('div', { class: 'mf-effect-pop' }, el('div', { class: 'mf-fields mf-fields--2' }, fields.map(x => x.el)), picker?.el);
      openPopover(anchor, body, { title: EFFECT_LABELS()[e.type], onClose: () => editing.end() });
    };
    if (mixed) {
      listEl.append(el('p', { class: 'mf-sec__note', text: t('Js.Editor.MixedEffects') }));
    } else if (style) {
      listEl.append(styleRow(style, 'effects', el('span', { class: 'mf-stylerow__fx' }, icon('shadow')),
        () => edit(t('Js.Editor.Step.DetachStyle'), n => { n.effectStyleId = null; }),
        btn => styleMenu(btn, 'effects', { onPick: s => edit(t('Js.Editor.Step.ApplyStyle'), n => { M.linkStyle(n, 'effect', s); }) })));
    } else {
      effects.forEach((e, index) => {
        const settings = iconButton({ icon: 'sliders', label: t('Js.Editor.EffectSettings'), onClick: () => openDetails(settings, index) });
        const type = selectField({
          tip: t('Js.Editor.EffectType'), cls: 'mf-grow', options: Object.entries(EFFECT_LABELS()).map(([value, label]) => ({ value, label })), value: e.type,
          onChange: v => setEffects(next => { if (next[index]) { const keep = next[index]; next[index] = { ...M.newEffect(v), color: keep.color, opacity: keep.opacity, visible: keep.visible }; } }),
        });
        const eye = toggleButton({ icon: 'eye', iconOff: 'eye-off', label: t('Js.Editor.Visible'), pressed: e.visible !== false, onChange: v => setEffects(next => { if (next[index]) { next[index].visible = v; } }) });
        const remove = iconButton({ icon: 'minus', label: t('Js.Editor.Remove'), onClick: () => setEffects(next => { next.splice(index, 1); }) });
        const r = el('div', { class: ['mf-fxrow', e.visible === false ? 'is-hidden' : ''] }, settings, type.el, eye.el, remove);
        rows.push({ update: x => { type.set(x.type); eye.set(x.visible !== false); r.classList.toggle('is-hidden', x.visible === false); } });
        listEl.append(r);
      });
    }
    const empty = !mixed && !style && !effects.length;
    const elx = section(t('Js.Editor.Effects'), { actions: [styleBtn, add], id: 'effects', cls: empty ? 'mf-sec--collapsed' : '' }, listEl);
    return {
      el: elx,
      update: s => {
        const l = same(s.nodes, n => n.effects ?? []);
        if (l === MIXED) { return; }
        rows.forEach((r, i) => { if (l[i]) { r.update(l[i]); } });
      },
    };
  }

  // -- layout grids (frames) --
  function gridSection(sel) {
    if (sel.virtual || !sel.nodes.length || !sel.nodes.every(n => n.type === 'frame')) { return null; }
    const list = same(sel.nodes, n => n.grid ?? []);
    const mixed = list === MIXED;
    const grids = mixed ? [] : (list ?? []);
    const setGrids = (fn, opts) => edit(t('Js.Editor.Step.Grid'), n => { const next = M.clone(n.grid ?? []); fn(next, n); n.grid = next; }, opts);
    const add = iconButton({
      icon: 'plus', label: t('Js.Editor.AddGrid'),
      onClick: () => (mixed ? edit(t('Js.Editor.Step.Grid'), n => { n.grid = [M.newGrid('columns')]; }) : setGrids(next => { next.push(M.newGrid(next.length ? 'rows' : 'columns')); })),
    });
    const listEl = el('div', { class: 'mf-grids' });
    const summary = g => (g.type === 'grid' ? t('Js.Editor.Grid.Summary.Grid', g.size) : (g.type === 'rows' ? t('Js.Editor.Grid.Summary.Rows', g.count || t('Js.Editor.Auto')) : t('Js.Editor.Grid.Summary.Columns', g.count || t('Js.Editor.Auto'))));
    const openDetails = (anchor, index) => {
      const g = (store.selectedNodes[0]?.grid ?? [])[index];
      if (!g) { return; }
      const f = (labelText, key, opts = {}) => numberField({
        label: labelText, tip: opts.tip ?? labelText, min: opts.min ?? 0, max: opts.max ?? 10000, step: 1, digits: 2, value: g[key] ?? 0,
        onChange: (map, { live }) => setGrids(next => { if (next[index]) { next[index][key] = M.round(M.clamp(map(next[index][key] ?? 0), opts.min ?? 0, opts.max ?? 10000), opts.digits ?? 2); } }, { live }),
        onLiveEnd: () => editing.end(),
      });
      const type = selectField({
        tip: t('Js.Editor.GridType'), cls: 'mf-grow', options: Object.entries(GRID_LABELS()).map(([value, label]) => ({ value, label })), value: g.type,
        onChange: v => { setGrids(next => { if (next[index]) { next[index] = { ...M.newGrid(v), color: next[index].color, opacity: next[index].opacity }; } }); pop.close(); openDetails(anchor, index); },
      });
      const fields = g.type === 'grid'
        ? [f(t('Js.Editor.Grid.Size'), 'size', { min: 1 })]
        : [f(t('Js.Editor.Grid.Count'), 'count', { min: 0, max: 1000, digits: 0 }), f(t('Js.Editor.Grid.Gutter'), 'gutter'), f(t('Js.Editor.Grid.Margin'), 'margin')];
      const picker = colorPicker({
        color: g.color ?? '#ff0000', opacity: g.opacity ?? 0.1,
        onInput: c => setGrids(next => { if (next[index]) { next[index].color = c.color; next[index].opacity = c.opacity; } }, { live: true }),
        onChange: c => { setGrids(next => { if (next[index]) { next[index].color = c.color; next[index].opacity = c.opacity; } }, { live: true }); editing.end(); },
      });
      const pop = openPopover(anchor, el('div', { class: 'mf-grid-pop' }, el('div', { class: 'mf-fields' }, type.el), el('div', { class: 'mf-fields mf-fields--3' }, fields.map(x => x.el)), picker.el),
        { title: t('Js.Editor.LayoutGrid'), onClose: () => editing.end() });
      ctx.actions.showGrids?.(true);
    };
    const rows = [];
    if (mixed) {
      listEl.append(el('p', { class: 'mf-sec__note', text: t('Js.Editor.Mixed') }));
    } else {
      grids.forEach((g, index) => {
        const settings = iconButton({ icon: g.type === 'rows' ? 'rows-3' : (g.type === 'grid' ? 'grid-3x3' : 'columns-3'), label: t('Js.Editor.GridSettings'), onClick: () => openDetails(settings, index) });
        const text = el('button', { type: 'button', class: 'mf-grids__name', text: summary(g), on: { click: () => openDetails(settings, index) } });
        const remove = iconButton({ icon: 'minus', label: t('Js.Editor.Remove'), onClick: () => setGrids(next => { next.splice(index, 1); }) });
        rows.push(x => { text.textContent = summary(x); });
        listEl.append(el('div', { class: 'mf-gridrow' }, settings, text, remove));
      });
    }
    const elx = section(t('Js.Editor.LayoutGrid'), { actions: [add], id: 'grid', cls: !mixed && !grids.length ? 'mf-sec--collapsed' : '' }, listEl);
    return {
      el: elx,
      update: s => { const l = same(s.nodes, n => n.grid ?? []); if (l !== MIXED) { rows.forEach((r, i) => { if (l[i]) { r(l[i]); } }); } },
    };
  }

  // -- export settings --
  function exportSection(sel) {
    if (sel.allVirtual || !sel.nodes.length) { return null; }
    const list = same(sel.nodes, n => n.exports ?? []);
    const mixed = list === MIXED;
    const settings = mixed ? [] : (list ?? []);
    const setExports = fn => edit(t('Js.Editor.Step.Export'), n => { const next = M.clone(n.exports ?? []); fn(next); n.exports = next; });
    const add = iconButton({
      icon: 'plus', label: t('Js.Editor.AddExport'),
      onClick: () => (mixed ? edit(t('Js.Editor.Step.Export'), n => { n.exports = [M.newExport()]; }) : setExports(next => {
        const last = next.at(-1);
        next.push(last ? M.newExport({ format: last.format, scale: Math.min(4, (last.scale ?? 1) + 1), suffix: `@${Math.min(4, (last.scale ?? 1) + 1)}x` }) : M.newExport());
      })),
    });
    const listEl = el('div', { class: 'mf-exports' });
    settings.forEach((x, index) => {
      const scale = selectField({
        tip: t('Js.Editor.ExportScale'), cls: 'mf-export__scale', options: EXPORT_SCALES.map(s => ({ value: String(s), label: `${fmt(s)}×` })), value: String(x.scale ?? 1),
        onChange: v => setExports(next => { if (next[index]) { next[index].scale = Number(v); } }),
      });
      const suffix = textField({
        value: x.suffix ?? '', placeholder: t('Js.Editor.Suffix'), ariaLabel: t('Js.Editor.Suffix'), cls: 'mf-grow',
        onChange: v => setExports(next => { if (next[index]) { next[index].suffix = v.slice(0, 40); } }),
      });
      const format = selectField({
        tip: t('Js.Editor.ExportFormat'), cls: 'mf-export__format', options: M.EXPORT_FORMATS.map(f => ({ value: f, label: f.toUpperCase() })), value: x.format ?? 'png',
        onChange: v => setExports(next => { if (next[index]) { next[index].format = v; } }),
      });
      const remove = iconButton({ icon: 'minus', label: t('Js.Editor.Remove'), onClick: () => setExports(next => { next.splice(index, 1); }) });
      listEl.append(el('div', { class: 'mf-export' }, scale.el, suffix.el, format.el, remove));
    });
    const name = sel.single ? sel.single.name : t('Js.Editor.SelectedCount', sel.nodes.length);
    const run = el('button', {
      type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm mf-export__run',
      on: { click: async () => { run.disabled = true; try { await ctx.actions.exportSelection(); } finally { run.disabled = false; } } },
    }, icon('download'), el('span', { text: t('Js.Editor.ExportNamed', name) }));
    const elx = section(t('Js.Editor.Export'), { actions: [add], id: 'export', cls: !settings.length && !mixed ? 'mf-sec--collapsed' : '' },
      mixed ? el('p', { class: 'mf-sec__note', text: t('Js.Editor.Mixed') }) : listEl,
      settings.length || mixed ? run : null);
    return { el: elx, update() {} };
  }

  // ---- building and updating ----
  function signatureOf(sel) {
    const parts = [store.pageId, sel.ids.join(','), ui.ratio, ui.radius, ui.padding];
    for (let i = 0; i < sel.nodes.length; i++) {
      const n = sel.nodes[i];
      const p = sel.parents[i];
      parts.push([
        n.type, n.name, (n.fills ?? []).map(x => x.type).join('.'), (n.strokes ?? []).map(x => x.type).join('.'), (n.effects ?? []).map(x => x.type).join('.'),
        n.layout?.mode, (n.grid ?? []).length, (n.exports ?? []).map(x => `${x.format}${x.scale}${x.suffix}`).join('.'), n.fillStyleId, n.strokeStyleId, n.textStyleId, n.effectStyleId,
        M.isAutoLayout(p), p?.type, n.componentId, Object.keys(n.overrides ?? {}).length > 0, n.type === 'text' ? n.characters?.length > 0 : '',
        same([n], x => (x.fills ?? []).length), (n.fills ?? []).length, (n.strokes ?? []).length,
      ].join(':'));
    }
    if (sel.nodes.length > 1) {
      parts.push(same(sel.nodes, n => n.fills ?? []) === MIXED, same(sel.nodes, n => n.strokes ?? []) === MIXED, same(sel.nodes, n => n.effects ?? []) === MIXED,
        same(sel.nodes, n => n.grid ?? []) === MIXED, same(sel.nodes, n => n.exports ?? []) === MIXED);
    }
    if (!sel.nodes.length) { parts.push(M.topLevelFrames(store.page).length); }
    parts.push((store.doc.styles?.colors ?? []).length, (store.doc.styles?.texts ?? []).length, (store.doc.styles?.effects ?? []).length, M.allComponents(store.doc).length);
    return parts.join('|');
  }

  let builtFor = null;
  function build(sel) {
    // the same layers drawn again keep their place in the panel; another selection starts at the top
    const key = `${store.pageId}|${sel.ids.join(',')}`;
    const scroll = key === builtFor ? host.scrollTop : 0;
    builtFor = key;
    clear(root);
    sections = [];
    if (!sel.nodes.length) {
      sections.push(pageSection());
    } else {
      sections.push(
        headerSection(sel), alignSection(sel), frameSection(sel), positionSection(sel), autoLayoutSection(sel), layoutSection(sel),
        layerSection(sel), textSection(sel), paintsSection(sel, 'fills'), paintsSection(sel, 'strokes'), effectsSection(sel), gridSection(sel), exportSection(sel),
      );
    }
    sections = sections.filter(Boolean);
    for (const s of sections) { root.append(s.el); }
    host.scrollTop = scroll;
  }

  function draw(force = false) {
    frame = 0;
    if (!visible) { return; }
    const sel = selection();
    const sig = signatureOf(sel);
    if (force || sig !== signature) {
      signature = sig;
      build(sel);
      return;
    }
    for (const s of sections) { s.update(sel); }
  }

  let forceNext = false;
  function schedule(force = false) {
    if (force) { forceNext = true; }
    if (!frame) { frame = requestAnimationFrame(() => { const f = forceNext; forceNext = false; draw(f); }); }
  }

  store.on('selection', () => schedule());
  store.on('page', () => schedule());
  store.on('change', e => {
    // while a field of this panel is scrubbed, only the values change
    if (isScrubbing() && e.kind === 'preview') { schedule(); return; }
    schedule();
  });

  return {
    show(on) { visible = on; if (on) { schedule(true); } },
    refresh() { schedule(true); },
  };
}
