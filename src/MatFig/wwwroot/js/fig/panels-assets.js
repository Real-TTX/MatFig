// The Assets tab of the left panel: the components of the file (a click inserts an instance in the middle of the view, dragging one
// onto the canvas puts it where it is dropped), the colour, text and effect styles (a click applies the style to the selection; edit,
// rename and delete from the menu of a style) and the images of the file (a click fills the selection with the image, or places it).
import { t } from './texts.js';
import * as M from './model.js';
import * as L from './layout.js';
import { renderSvg } from './render.js';
import {
  el, icon, clear, iconButton, openPopover, paintEditor, paintSwatchEl, documentColours, confirm, prompt, colorPicker, numberField,
} from './controls.js';

/**
 * The data types dragged from the assets onto the canvas (canvas.js takes the drop; editor.js catches the rest of the stage): a component
 * id, and an image as JSON { id, width, height, name }.
 */
export const COMPONENT_DRAG_TYPE = 'application/x-matfig-component';
export const IMAGE_DRAG_TYPE = 'application/x-matfig-image';

export function createAssetsPanel(host, ctx) {
  const { store, editing } = ctx;
  let visible = false;
  let frame = 0;
  let query = '';
  const open = { components: true, colors: true, texts: true, effects: true, images: true };
  const thumbs = new WeakMap();   // component node → its thumbnail (documents are immutable: a changed component is a new object)

  const search = el('input', {
    class: 'mf-assets__search', type: 'search', placeholder: t('Js.Editor.SearchAssets'), spellcheck: false,
    attrs: { 'aria-label': t('Js.Editor.SearchAssets') },
  });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); schedule(); });
  search.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { search.value = ''; query = ''; schedule(); } });
  const body = el('div', { class: 'mf-assets__body' });
  host.append(el('div', { class: 'mf-assets__top' }, el('span', { class: 'mf-assets__search-wrap' }, icon('search'), search)), body);

  const matches = name => !query || String(name ?? '').toLowerCase().includes(query);

  function group(key, title, count, actions, content) {
    const toggle = el('button', {
      type: 'button', class: 'mf-section__toggle', attrs: { 'aria-expanded': String(open[key]) },
      on: { click: () => { open[key] = !open[key]; schedule(); } },
    }, icon('chevron-down', 'mf-section__chev'), el('span', { text: title }), el('span', { class: 'mf-count', text: String(count) }));
    return el('section', { class: 'mf-assets__group' }, el('div', { class: 'mf-section__head' }, toggle, el('span', { class: 'mf-sec__actions' }, actions)), open[key] ? content : null);
  }

  // ---- components ----
  function componentThumb(comp) {
    let svg = thumbs.get(comp);
    if (!svg) {
      try {
        svg = renderSvg(store.doc, comp.id, { imageUrl: ctx.imageUrl, padding: 2 });
      } catch {
        svg = null;
      }
      if (svg) {
        svg.removeAttribute('width');
        svg.removeAttribute('height');
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        svg.setAttribute('aria-hidden', 'true');
        thumbs.set(comp, svg);
      }
    }
    return svg ? svg.cloneNode(true) : icon('component');
  }

  function componentsGroup() {
    const doc = store.doc;
    const all = M.allComponents(doc).filter(c => matches(c.name));
    const content = el('div', { class: 'mf-comps' });
    if (!all.length) {
      content.append(el('p', { class: 'mf-assets__empty', text: query ? t('Js.Editor.NothingFound') : t('Js.Editor.NoComponents') }));
    }
    // grouped by page
    for (const page of doc.pages) {
      const list = all.filter(c => M.pageOf(doc, c.id)?.id === page.id);
      if (!list.length) { continue; }
      if (doc.pages.length > 1) { content.append(el('div', { class: 'mf-comps__page', text: page.name })); }
      const grid = el('div', { class: 'mf-comps__grid' });
      for (const comp of list) {
        const tile = el('button', {
          type: 'button', class: 'mf-comp', draggable: true,
          attrs: { 'aria-label': t('Js.Editor.InsertComponent', comp.name), 'data-tip': comp.name },
          on: {
            click: () => ctx.actions.insertInstance(comp.id),
            dblclick: e => { e.preventDefault(); store.select([comp.id]); ctx.actions.zoomToSelection?.(); },
            contextmenu: e => {
              e.preventDefault();
              ctx.actions.menu([
                { label: t('Js.Editor.InsertInstance'), icon: 'instance', action: () => ctx.actions.insertInstance(comp.id) },
                { label: t('Js.Editor.GoToComponent'), icon: 'component', action: () => { store.select([comp.id]); ctx.actions.zoomToSelection?.(); } },
              ], { at: { x: e.clientX, y: e.clientY } });
            },
            dragstart: e => {
              e.dataTransfer.setData(COMPONENT_DRAG_TYPE, comp.id);
              e.dataTransfer.setData('text/plain', comp.name);
              e.dataTransfer.effectAllowed = 'copy';
            },
          },
        }, el('span', { class: 'mf-comp__thumb', style: { '--mf-thumb-bg': M.normalizeHex(page.background) ?? M.DEFAULT_PAGE_BACKGROUND } }, componentThumb(comp)), el('span', { class: 'mf-comp__name', text: comp.name }));
        grid.append(tile);
      }
      content.append(grid);
    }
    return group('components', t('Js.Editor.Components'), all.length, [], content);
  }

  // ---- styles ----
  function applyStyle(kind, style, field = null) {
    const ids = store.selection.filter(id => M.findNode(store.doc, id)?.type);
    if (!ids.length) { ctx.actions.status?.(t('Js.Editor.SelectToApply')); return; }
    const link = kind === 'colors' ? (field ?? 'fill') : (kind === 'texts' ? 'text' : 'effect');
    editing.apply(d => {
      let any = false;
      for (const id of ids) {
        const node = M.findNode(d, id);
        if (!node?.type || (link === 'text' && node.type !== 'text') || (node.type === 'group' && (link === 'fill' || link === 'stroke'))) { continue; }
        if (M.isVirtualId(id)) {
          const copy = M.clone(node);
          M.linkStyle(copy, link, style);
          const patch = {};
          for (const f of M.OVERRIDE_FIELDS) { if (!M.deepEqual(copy[f], node[f])) { patch[f] = copy[f]; } }
          if (Object.keys(patch).length && L.setOverride(d, id, patch)) { any = true; }
        } else {
          M.linkStyle(node, link, style);
          if (link === 'stroke' && (Number(node.strokeWidth) || 0) <= 0) { node.strokeWidth = 1; }
          any = true;
        }
      }
      return any;
    }, t('Js.Editor.Step.ApplyStyle'));
  }

  function styleMenu(e, kind, style) {
    e.preventDefault();
    const anchor = e.currentTarget ?? e.target;
    const items = [];
    if (kind === 'colors') {
      items.push({ label: t('Js.Editor.ApplyAsFill'), icon: 'paint-bucket', action: () => applyStyle(kind, style, 'fill') });
      items.push({ label: t('Js.Editor.ApplyAsStroke'), icon: 'square', action: () => applyStyle(kind, style, 'stroke') });
    } else {
      items.push({ label: t('Js.Editor.ApplyStyle'), icon: 'check', action: () => applyStyle(kind, style) });
    }
    items.push('sep',
      { label: t('Js.Editor.EditStyle'), icon: 'edit', action: () => editStyle(anchor, kind, style) },
      { label: t('Js.Editor.Rename'), icon: 'type', action: () => renameStyle(kind, style) },
      { label: t('Js.Editor.SelectUsers'), icon: 'mouse-pointer-2', action: () => selectUsers(kind, style) },
      'sep',
      { label: t('Js.Editor.DeleteStyle'), icon: 'trash', danger: true, action: () => deleteStyle(kind, style) });
    ctx.actions.menu(items, { at: { x: e.clientX, y: e.clientY } });
  }

  async function renameStyle(kind, style) {
    const name = await prompt(t('Js.Editor.StyleName'), style.name, { title: t('Js.Editor.Rename') });
    if (!name || !name.trim() || name.trim() === style.name) { return; }
    editing.apply(d => { const s = d.styles[kind].find(x => x.id === style.id); if (!s) { return false; } s.name = name.trim().slice(0, M.LIMITS.name); return true; }, t('Js.Editor.Step.RenameStyle'));
  }

  async function deleteStyle(kind, style) {
    if (!(await confirm(t('Js.Editor.DeleteStyleConfirm', style.name), { danger: true, ok: t('Js.Editor.Delete') }))) { return; }
    editing.apply(d => {
      const at = d.styles[kind].findIndex(x => x.id === style.id);
      if (at < 0) { return false; }
      d.styles[kind].splice(at, 1);
      return true;
    }, t('Js.Editor.Step.DeleteStyle'));
  }

  function selectUsers(kind, style) {
    const keys = kind === 'colors' ? ['fillStyleId', 'strokeStyleId'] : (kind === 'texts' ? ['textStyleId'] : ['effectStyleId']);
    const ids = [];
    M.walk(store.page, n => { if (keys.some(k => n[k] === style.id)) { ids.push(n.id); } });
    if (ids.length) { store.select(ids); } else { ctx.actions.status?.(t('Js.Editor.StyleUnused')); }
  }

  function editStyle(anchor, kind, style) {
    const label = t('Js.Editor.Step.EditStyle');
    const live = fn => editing.live(label, d => { const s = d.styles[kind].find(x => x.id === style.id); if (!s) { return false; } fn(s); return true; });
    if (kind === 'colors') {
      const editor = paintEditor({
        paint: style.paint, images: ctx.images, swatches: documentColours(store.doc),
        onInput: p => live(s => { s.paint = p; }),
        onChange: p => { live(s => { s.paint = p; }); editing.end(); },
      });
      openPopover(anchor, editor.el, { title: style.name, placement: 'right', onClose: () => editing.end(), cls: 'mf-pop--paint' });
    } else if (kind === 'texts') {
      const s0 = M.textStyleOf(style.text);
      const f = (labelText, key, opts = {}) => numberField({
        label: labelText, tip: labelText, min: opts.min ?? 0, max: opts.max ?? 1000, step: opts.step ?? 1, digits: 2, value: s0[key] ?? 0,
        onChange: (map, { live: isLive }) => {
          const run = s => { const cur = M.textStyleOf(s.text); s.text = { ...cur, [key]: M.round(M.clamp(map(Number(cur[key] ?? (key === 'lineHeight' ? M.lineHeightPx(cur) : 0))), opts.min ?? 0, opts.max ?? 1000)) }; };
          if (isLive) { live(run); } else { live(run); editing.end(); }
        },
        onLiveEnd: () => editing.end(),
      });
      const family = el('select', { class: 'mf-select__input', attrs: { 'aria-label': t('Js.Editor.Font') } },
        [...new Set([...M.FONT_FAMILIES, s0.fontFamily])].map(fam => el('option', { value: fam, text: fam, selected: fam === s0.fontFamily })));
      family.addEventListener('change', () => { live(s => { s.text = { ...M.textStyleOf(s.text), fontFamily: family.value }; }); editing.end(); });
      const weight = el('select', { class: 'mf-select__input', attrs: { 'aria-label': t('Js.Editor.Weight') } },
        M.FONT_WEIGHTS.map(w => el('option', { value: String(w), text: `${M.fontWeightName(w)} · ${w}`, selected: w === s0.fontWeight })));
      weight.addEventListener('change', () => { live(s => { s.text = { ...M.textStyleOf(s.text), fontWeight: Number(weight.value) }; }); editing.end(); });
      const body2 = el('div', { class: 'mf-textstyle-pop' },
        el('label', { class: 'mf-select' }, family), el('label', { class: 'mf-select' }, weight),
        el('div', { class: 'mf-fields mf-fields--3' }, f(t('Js.Editor.FontSize'), 'fontSize', { min: 1 }).el, f(t('Js.Editor.LineHeight'), 'lineHeight').el, f(t('Js.Editor.LetterSpacing'), 'letterSpacing', { min: -100, max: 100, step: 0.1 }).el));
      openPopover(anchor, body2, { title: style.name, placement: 'right', onClose: () => editing.end() });
    } else {
      const e0 = (style.effects ?? [])[0];
      if (!e0) { return; }
      const picker = colorPicker({
        color: e0.color ?? '#000000', opacity: e0.opacity ?? 0.25,
        onInput: c => live(s => { if (s.effects[0]) { s.effects[0].color = c.color; s.effects[0].opacity = c.opacity; } }),
        onChange: c => { live(s => { if (s.effects[0]) { s.effects[0].color = c.color; s.effects[0].opacity = c.opacity; } }); editing.end(); },
      });
      const f = (labelText, key, opts = {}) => numberField({
        label: labelText, tip: labelText, min: opts.min ?? -1e4, max: opts.max ?? 1e4, step: 1, digits: 2, value: e0[key] ?? 0,
        onChange: (map, { live: isLive }) => { live(s => { if (s.effects[0]) { s.effects[0][key] = M.round(M.clamp(map(s.effects[0][key] ?? 0), opts.min ?? -1e4, opts.max ?? 1e4)); } }); if (!isLive) { editing.end(); } },
        onLiveEnd: () => editing.end(),
      });
      openPopover(anchor, el('div', { class: 'mf-effect-pop' }, el('div', { class: 'mf-fields mf-fields--2' }, f('X', 'x').el, f('Y', 'y').el, f(t('Js.Editor.Blur'), 'blur', { min: 0 }).el, f(t('Js.Editor.Spread'), 'spread').el), picker.el),
        { title: style.name, placement: 'right', onClose: () => editing.end() });
    }
  }

  function styleGroups() {
    const doc = store.doc;
    const out = [];
    const colors = (doc.styles?.colors ?? []).filter(s => matches(s.name));
    const colorList = el('div', { class: 'mf-stylelist mf-stylelist--colors' });
    for (const s of colors) {
      const row = el('button', {
        type: 'button', class: 'mf-style', attrs: { 'data-tip': t('Js.Editor.ApplyToSelection') },
        on: { click: () => applyStyle('colors', s), contextmenu: e => styleMenu(e, 'colors', s), dblclick: e => editStyle(e.currentTarget, 'colors', s) },
      }, paintSwatchEl(s.paint, { imageUrl: ctx.imageUrl }), el('span', { class: 'mf-style__name', text: s.name }));
      colorList.append(row);
    }
    if (!colors.length) { colorList.append(el('p', { class: 'mf-assets__empty', text: query ? t('Js.Editor.NothingFound') : t('Js.Editor.NoColourStyles') })); }
    out.push(group('colors', t('Js.Editor.ColourStyles'), colors.length, [], colorList));

    const texts = (doc.styles?.texts ?? []).filter(s => matches(s.name));
    const textList = el('div', { class: 'mf-stylelist' });
    for (const s of texts) {
      const st = M.textStyleOf(s.text);
      const sample = el('span', { class: 'mf-style__aa', text: 'Ag' });
      sample.style.setProperty('font-family', M.fontStack(st.fontFamily));
      sample.style.setProperty('font-weight', String(st.fontWeight));
      if (st.italic) { sample.style.setProperty('font-style', 'italic'); }
      const row = el('button', {
        type: 'button', class: 'mf-style mf-style--text', attrs: { 'data-tip': t('Js.Editor.ApplyToSelection') },
        on: { click: () => applyStyle('texts', s), contextmenu: e => styleMenu(e, 'texts', s), dblclick: e => editStyle(e.currentTarget, 'texts', s) },
      }, sample, el('span', { class: 'mf-style__text' }, el('span', { class: 'mf-style__name', text: s.name }), el('small', { text: M.textStyleLabel(st) })));
      textList.append(row);
    }
    if (!texts.length) { textList.append(el('p', { class: 'mf-assets__empty', text: query ? t('Js.Editor.NothingFound') : t('Js.Editor.NoTextStyles') })); }
    out.push(group('texts', t('Js.Editor.TextStyles'), texts.length, [], textList));

    const effects = (doc.styles?.effects ?? []).filter(s => matches(s.name));
    const fxList = el('div', { class: 'mf-stylelist' });
    for (const s of effects) {
      const row = el('button', {
        type: 'button', class: 'mf-style', attrs: { 'data-tip': t('Js.Editor.ApplyToSelection') },
        on: { click: () => applyStyle('effects', s), contextmenu: e => styleMenu(e, 'effects', s), dblclick: e => editStyle(e.currentTarget, 'effects', s) },
      }, el('span', { class: 'mf-style__fx' }, icon('shadow')), el('span', { class: 'mf-style__name', text: s.name }));
      fxList.append(row);
    }
    if (!effects.length) { fxList.append(el('p', { class: 'mf-assets__empty', text: query ? t('Js.Editor.NothingFound') : t('Js.Editor.NoEffectStyles') })); }
    out.push(group('effects', t('Js.Editor.EffectStyles'), effects.length, [], fxList));
    return out;
  }

  // ---- images ----
  let images = null;
  let loadingImages = false;
  async function loadImages(force = false) {
    if (loadingImages || (images && !force)) { return; }
    loadingImages = true;
    try { images = await ctx.images.list(force); } catch { images = []; } finally { loadingImages = false; }
    schedule();
  }

  function imagesGroup() {
    const list = (images ?? []).filter(i => matches(i.name));
    const grid = el('div', { class: 'mf-imgs' });
    if (images === null) {
      grid.append(el('p', { class: 'mf-assets__empty' }, el('span', { class: 'mat-spinner mat-spinner--sm' })));
      loadImages();
    } else if (!list.length) {
      grid.append(el('p', { class: 'mf-assets__empty', text: query ? t('Js.Editor.NothingFound') : t('Js.Editor.NoImages') }));
    }
    for (const img of list) {
      const tile = el('button', {
        type: 'button', class: 'mf-img', draggable: true,
        attrs: { 'aria-label': t('Js.Editor.UseImage', img.name || img.id), 'data-tip': `${img.name || ''} · ${img.width}×${img.height}` },
        on: {
          click: () => ctx.actions.useImage(img),
          dragstart: e => {
            e.dataTransfer.setData(IMAGE_DRAG_TYPE, JSON.stringify({ id: img.id, width: img.width, height: img.height, name: img.name ?? '' }));
            e.dataTransfer.effectAllowed = 'copy';
          },
        },
      }, el('img', { src: ctx.images.url(img.id), alt: '', loading: 'lazy' }));
      grid.append(tile);
    }
    const upload = iconButton({ icon: 'upload', label: t('Js.Editor.UploadImage'), onClick: () => ctx.actions.chooseImage() });
    return group('images', t('Js.Editor.Images'), list.length, [upload], grid);
  }

  // ---- drawing ----
  function schedule() {
    if (!frame) { frame = requestAnimationFrame(draw); }
  }

  function draw() {
    frame = 0;
    if (!visible) { return; }
    const scroll = body.scrollTop;
    clear(body).append(componentsGroup(), ...styleGroups(), imagesGroup());
    body.scrollTop = scroll;
  }

  store.on('change', e => { if (e.kind !== 'preview') { schedule(); } });
  ctx.images.onChange?.(() => { images = null; schedule(); });

  return {
    show(on) { visible = on; if (on) { loadImages(true); schedule(); } },
    refresh: schedule,
  };
}
