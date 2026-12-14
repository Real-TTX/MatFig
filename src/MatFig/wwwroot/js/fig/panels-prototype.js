// The Prototype tab: the interactions of the selected layer (trigger, action, target frame, link, transition, duration, delay), the
// start frame of the page, and — while the tab is open — the connections drawn on the canvas as arrows (an overlay of this module over
// the canvas, placed through the page's screen matrix, so it follows every pan and zoom).
import { t } from './texts.js';
import * as M from './model.js';
import { el, icon, clear, iconButton, numberField, selectField, textField, svgEl, checkField } from './controls.js';

const TRIGGER_LABELS = () => ({ click: t('Js.Editor.Trigger.Click'), hover: t('Js.Editor.Trigger.Hover'), afterDelay: t('Js.Editor.Trigger.AfterDelay') });
const ACTION_LABELS = () => ({
  navigate: t('Js.Editor.Action.Navigate'), back: t('Js.Editor.Action.Back'), overlay: t('Js.Editor.Action.Overlay'),
  close: t('Js.Editor.Action.Close'), url: t('Js.Editor.Action.Url'),
});
const TRANSITION_LABELS = () => ({
  instant: t('Js.Editor.Transition.Instant'), dissolve: t('Js.Editor.Transition.Dissolve'), slideLeft: t('Js.Editor.Transition.SlideLeft'),
  slideRight: t('Js.Editor.Transition.SlideRight'), slideUp: t('Js.Editor.Transition.SlideUp'), slideDown: t('Js.Editor.Transition.SlideDown'),
  push: t('Js.Editor.Transition.Push'),
});

const needsTarget = a => a === 'navigate' || a === 'overlay';

/** The frames an interaction can go to: the top-level frames of every page (the current page first). */
function targetOptions(doc, pageId) {
  const pages = [...doc.pages].sort((a, b) => (a.id === pageId ? -1 : (b.id === pageId ? 1 : 0)));
  const out = [{ value: '', label: t('Js.Editor.NoTarget') }];
  for (const page of pages) {
    const frames = M.topLevelFrames(page);
    if (!frames.length) { continue; }
    out.push({ group: page.name, options: frames.map(f => ({ value: f.id, label: f.name })) });
  }
  return out;
}

export function createPrototypePanel(host, ctx) {
  const { store, editing } = ctx;
  const root = el('div', { class: 'mf-ptab' });
  host.append(root);
  let visible = false;
  let frame = 0;
  let signature = '';

  // ---- the panel ----
  function setInteractions(id, fn, label = t('Js.Editor.Step.Interaction')) {
    editing.apply(d => {
      const n = M.findNode(d, id);
      if (!n?.type) { return false; }
      const list = M.clone(n.prototype?.interactions ?? []);
      fn(list);
      n.prototype = { ...(n.prototype ?? {}), interactions: list };
      return true;
    }, label);
  }

  function startSection() {
    const page = store.page;
    const frames = M.topLevelFrames(page);
    const select = selectField({
      tip: t('Js.Editor.StartFrame'), icon: 'play', cls: 'mf-grow',
      options: [{ value: '', label: t('Js.Editor.NoStartFrame') }, ...frames.map(f => ({ value: f.id, label: f.name }))],
      value: page.startFrameId ?? '',
      onChange: v => editing.apply(d => { const p = M.findPage(d, store.pageId); if (!p) { return false; } p.startFrameId = v || null; return true; }, t('Js.Editor.Step.StartFrame')),
    });
    const present = el('button', { type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm', on: { click: () => ctx.actions.present() } }, icon('play'), el('span', { text: t('Js.Editor.Present') }));
    return el('section', { class: 'mf-sec' }, el('div', { class: 'mf-sec__head' }, el('h3', { class: 'mf-sec__title', text: t('Js.Editor.Presentation') })),
      el('div', { class: 'mf-sec__body' }, el('div', { class: 'mf-fields' }, select.el), frames.length ? null : el('p', { class: 'mf-sec__note', text: t('Js.Editor.NoFrames') }), el('div', { class: 'mf-btnrow' }, present)));
  }

  function connectionsSection() {
    const list = [];
    M.walk(store.page, n => { for (const i of n.prototype?.interactions ?? []) { list.push({ node: n, i }); } });
    const body = el('div', { class: 'mf-sec__body' });
    if (!list.length) {
      body.append(el('p', { class: 'mf-sec__hint' }, icon('workflow'), el('span', { text: t('Js.Editor.NoInteractions') })));
    }
    for (const { node, i } of list.slice(0, 200)) {
      const target = i.targetId ? M.findNode(store.doc, i.targetId) : null;
      const what = needsTarget(i.action) ? (target?.name ?? t('Js.Editor.NoTarget')) : (i.action === 'url' ? (i.url || '–') : ACTION_LABELS()[i.action]);
      body.append(el('button', {
        type: 'button', class: 'mf-flow', on: { click: () => store.select([node.id]) },
      }, icon('mouse-pointer-click'), el('span', { class: 'mf-flow__from', text: node.name }), icon('arrow-right', 'mf-flow__arrow'), el('span', { class: 'mf-flow__to', text: what })));
    }
    return el('section', { class: 'mf-sec' }, el('div', { class: 'mf-sec__head' }, el('h3', { class: 'mf-sec__title', text: t('Js.Editor.Connections') })), body);
  }

  function interactionCard(id, interaction, index) {
    const update = fn => setInteractions(id, list => { if (list[index]) { fn(list[index]); } });
    const trigger = selectField({
      tip: t('Js.Editor.Trigger'), icon: 'mouse-pointer-click', cls: 'mf-grow',
      options: Object.entries(TRIGGER_LABELS()).map(([value, label]) => ({ value, label })), value: interaction.trigger ?? 'click',
      onChange: v => update(i => { i.trigger = v; if (v === 'afterDelay' && !i.delay) { i.delay = 800; } }),
    });
    const delay = interaction.trigger === 'afterDelay' ? numberField({
      icon: 'timer', tip: t('Js.Editor.Delay'), unit: 'ms', min: 0, max: 60000, step: 100, digits: 0, value: interaction.delay ?? 0,
      onChange: map => update(i => { i.delay = Math.round(M.clamp(map(i.delay ?? 0), 0, 60000)); }),
    }) : null;
    const action = selectField({
      tip: t('Js.Editor.Action'), icon: 'workflow', cls: 'mf-grow',
      options: Object.entries(ACTION_LABELS()).map(([value, label]) => ({ value, label })), value: interaction.action ?? 'navigate',
      onChange: v => update(i => { i.action = v; if (!needsTarget(v)) { i.targetId = null; } if (v !== 'url') { i.url = ''; } }),
    });
    const target = needsTarget(interaction.action) ? selectField({
      tip: t('Js.Editor.Target'), icon: 'frame', cls: 'mf-grow', options: targetOptions(store.doc, store.pageId), value: interaction.targetId ?? '',
      onChange: v => update(i => { i.targetId = v || null; }),
    }) : null;
    const url = interaction.action === 'url' ? textField({
      value: interaction.url ?? '', placeholder: 'https://', ariaLabel: t('Js.Editor.Url'), cls: 'mf-grow',
      onChange: v => {
        const s = v.trim();
        const ok = /^(https?:|mailto:)/i.test(s) ? s : (s && !/^[a-z]+:/i.test(s) ? `https://${s}` : '');
        update(i => { i.url = ok; });
      },
    }) : null;
    const animated = interaction.action !== 'url' && interaction.action !== 'close';
    const transition = animated ? selectField({
      tip: t('Js.Editor.Transition'), icon: 'transition', cls: 'mf-grow',
      options: Object.entries(TRANSITION_LABELS()).map(([value, label]) => ({ value, label })), value: interaction.transition ?? 'instant',
      onChange: v => update(i => { i.transition = v; if (v !== 'instant' && !i.duration) { i.duration = 300; } }),
    }) : null;
    const duration = animated && interaction.transition !== 'instant' ? numberField({
      icon: 'clock', tip: t('Js.Editor.Duration'), unit: 'ms', min: 0, max: M.LIMITS.duration, step: 50, digits: 0, value: interaction.duration ?? 300,
      onChange: map => update(i => { i.duration = Math.round(M.clamp(map(i.duration ?? 300), 0, M.LIMITS.duration)); }),
    }) : null;
    const remove = iconButton({ icon: 'minus', label: t('Js.Editor.RemoveInteraction'), onClick: () => setInteractions(id, list => { list.splice(index, 1); }) });
    const missing = needsTarget(interaction.action) && !interaction.targetId;
    return el('div', { class: ['mf-interaction', missing ? 'is-incomplete' : ''] },
      el('div', { class: 'mf-interaction__head' }, el('span', { class: 'mf-interaction__n', text: String(index + 1) }), trigger.el, remove),
      delay ? el('div', { class: 'mf-fields' }, delay.el) : null,
      el('div', { class: 'mf-fields' }, action.el),
      target ? el('div', { class: 'mf-fields' }, target.el) : null,
      url ? el('div', { class: 'mf-fields' }, url.el) : null,
      transition ? el('div', { class: 'mf-fields mf-fields--2' }, transition.el, duration?.el ?? el('span')) : null);
  }

  function selectionSection() {
    const ids = store.selection.filter(id => !M.isVirtualId(id) && M.findNode(store.doc, id)?.type);
    const virtualOnly = store.selection.length > 0 && !ids.length;
    const body = el('div', { class: 'mf-sec__body' });
    const head = el('div', { class: 'mf-sec__head' }, el('h3', { class: 'mf-sec__title', text: t('Js.Editor.Interactions') }));
    if (virtualOnly) {
      body.append(el('p', { class: 'mf-sec__note', text: t('Js.Editor.InteractionsInInstance') }));
    } else if (ids.length > 1) {
      body.append(el('p', { class: 'mf-sec__note', text: t('Js.Editor.InteractionsOneLayer') }));
    } else {
      const id = ids[0];
      const node = M.findNode(store.doc, id);
      const list = node.prototype?.interactions ?? [];
      const add = iconButton({
        icon: 'plus', label: t('Js.Editor.AddInteraction'),
        onClick: () => setInteractions(id, l => {
          // a sensible first target: the next screen of the page
          const frames = M.topLevelFrames(store.page);
          const own = M.pathTo(store.doc, id)[1];
          const at = frames.findIndex(f => f.id === own?.id);
          const next = frames[at + 1] ?? frames.find(f => f.id !== own?.id) ?? null;
          l.push(M.newInteraction({ targetId: next?.id ?? null, transition: 'dissolve', duration: 300 }));
        }),
      });
      head.querySelector('.mf-sec__title').after(el('span', { class: 'mf-sec__actions' }, add));
      if (M.isTopLevelFrame(store.doc, id)) {
        const start = checkField({
          label: t('Js.Editor.IsStartFrame'), checked: store.page.startFrameId === id,
          onChange: on => editing.apply(d => { const p = M.findPage(d, store.pageId); if (!p) { return false; } p.startFrameId = on ? id : (p.startFrameId === id ? null : p.startFrameId); return true; }, t('Js.Editor.Step.StartFrame')),
        });
        body.append(start.el);
      }
      if (!list.length) {
        body.append(el('p', { class: 'mf-sec__hint' }, icon('mouse-pointer-click'), el('span', { text: t('Js.Editor.AddInteractionHint') })));
      }
      list.forEach((i, index) => body.append(interactionCard(id, i, index)));
    }
    return el('section', { class: 'mf-sec' }, head, body);
  }

  function signatureOf() {
    const ids = store.selection;
    const nodes = ids.map(id => M.findNode(store.doc, id));
    return [
      store.pageId, ids.join(','), store.page.startFrameId,
      JSON.stringify(nodes.map(n => n?.prototype?.interactions ?? null)),
      M.topLevelFrames(store.page).map(f => `${f.id}:${f.name}`).join(','),
      ids.length ? '' : JSON.stringify(M.allNodes(store.page).filter(n => n.prototype?.interactions?.length).map(n => [n.id, n.name, n.prototype.interactions])),
    ].join('|');
  }

  function draw(force = false) {
    frame = 0;
    if (!visible) { return; }
    const sig = signatureOf();
    if (!force && sig === signature) { return; }
    signature = sig;
    const scroll = host.scrollTop;
    clear(root);
    if (!store.selection.length) {
      root.append(startSection(), connectionsSection());
    } else {
      root.append(selectionSection());
    }
    host.scrollTop = scroll;
  }

  const schedule = (force = false) => { if (!frame) { frame = requestAnimationFrame(() => draw(force)); } };

  // ---- the arrows on the canvas ----
  const overlay = svgEl('svg', { class: 'mf-links', 'aria-hidden': 'true' });
  const defs = svgEl('defs', {},
    svgEl('marker', { id: 'mf-proto-head', viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' },
      svgEl('path', { d: 'M0 0 L10 5 L0 10 z', class: 'mf-links__head' })));
  const layer = svgEl('g', {});
  overlay.append(defs, layer);
  overlay.hidden = true;
  ctx.stage.append(overlay);
  let overlayFrame = 0;

  function drawOverlay() {
    overlayFrame = 0;
    while (layer.firstChild) { layer.firstChild.remove(); }
    if (!visible || !ctx.actions.docToClient) { overlay.hidden = true; return; }
    overlay.hidden = false;
    const stageBox = ctx.stage.getBoundingClientRect();
    const toLocal = (x, y) => { const p = ctx.actions.docToClient(x, y); return p ? { x: p.x - stageBox.left, y: p.y - stageBox.top } : null; };
    const doc = store.doc;
    const page = store.page;
    const selected = new Set(store.selection);
    const startId = page.startFrameId;
    // the start frame: a flag above it
    if (startId) {
      const b = M.absoluteBox(doc, startId);
      const p = b ? toLocal(b.x, b.y) : null;
      if (p) {
        const g = svgEl('g', { class: 'mf-links__start', transform: `translate(${Math.round(p.x)} ${Math.round(p.y - 26)})` },
          svgEl('rect', { x: '0', y: '0', width: '64', height: '20', rx: '10' }),
          svgEl('path', { d: 'M9 6 L15 10 L9 14 z', class: 'mf-links__play' }));
        const label = svgEl('text', { x: '20', y: '14' });
        label.textContent = t('Js.Editor.Start');
        g.append(label);
        layer.append(g);
      }
    }
    M.walk(page, node => {
      const interactions = node.prototype?.interactions ?? [];
      if (!interactions.length || node.visible === false) { return; }
      const from = M.absoluteBox(doc, node.id);
      if (!from) { return; }
      const active = selected.has(node.id) || store.selection.some(id => M.isAncestor(doc, id, node.id));
      interactions.forEach((i, k) => {
        let to = null;
        if (needsTarget(i.action) && i.targetId) {
          if (M.pageOf(doc, i.targetId)?.id !== page.id) { return; }
          to = M.absoluteBox(doc, i.targetId);
        }
        const fromCenterX = from.x + from.width / 2;
        let a;
        let b;
        if (to) {
          const right = to.x >= fromCenterX;
          a = toLocal(right ? from.x + from.width : from.x, from.y + from.height / 2);
          b = toLocal(right ? to.x : to.x + to.width, to.y + Math.min(40, to.height / 2) + k * 6);
          if (!a || !b) { return; }
          const dx = Math.max(40, Math.abs(b.x - a.x) / 2) * (right ? 1 : -1);
          const path = svgEl('path', {
            d: `M${a.x} ${a.y} C${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`,
            class: ['mf-links__line', active ? 'is-active' : ''].join(' '), 'marker-end': 'url(#mf-proto-head)',
          });
          layer.append(path);
        } else {
          a = toLocal(from.x + from.width, from.y + from.height / 2);
          if (!a) { return; }
          const tag = svgEl('g', { class: ['mf-links__tag', active ? 'is-active' : ''].join(' '), transform: `translate(${Math.round(a.x + 6)} ${Math.round(a.y - 9)})` });
          tag.append(svgEl('rect', { x: '0', y: '0', width: '18', height: '18', rx: '9' }));
          const txt = svgEl('text', { x: '9', y: '13', 'text-anchor': 'middle' });
          txt.textContent = i.action === 'back' ? '←' : (i.action === 'url' ? '↗' : (i.action === 'close' ? '×' : '?'));
          tag.append(txt);
          layer.append(tag);
        }
        const dot = svgEl('circle', { cx: a.x, cy: a.y, r: active ? 4.5 : 3.5, class: ['mf-links__dot', active ? 'is-active' : ''].join(' ') });
        layer.append(dot);
      });
    });
  }

  const scheduleOverlay = () => { if (!overlayFrame) { overlayFrame = requestAnimationFrame(drawOverlay); } };

  store.on('selection', () => { schedule(); scheduleOverlay(); });
  store.on('page', () => { schedule(true); scheduleOverlay(); });
  store.on('change', () => { schedule(); scheduleOverlay(); });
  ctx.onView?.(scheduleOverlay);

  return {
    show(on) {
      visible = on;
      if (on) { schedule(true); }
      scheduleOverlay();
      ctx.actions.prototypeMode?.(on);
    },
  };
}
