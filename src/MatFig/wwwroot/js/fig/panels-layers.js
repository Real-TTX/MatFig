// The Layers tab of the left panel: the pages of the file (add, rename, duplicate, delete, drag to reorder) and the layer tree of the
// current page: virtualised (only the rows in view are in the DOM), an icon per type, rename on double-click, eye and lock on hover,
// drag to reorder or to move into another frame/group with drop indicators, expand/collapse, selection both ways (Shift = range,
// Ctrl/Cmd = toggle), the children of instances (read-only, their visibility is an override), keyboard (arrows, Enter, F2, Delete).
import { t } from './texts.js';
import * as M from './model.js';
import * as L from './layout.js';
import { el, icon, clear, iconButton, isMac, coarse, confirm } from './controls.js';

const TYPE_ICONS = {
  frame: 'frame', group: 'group', rect: 'square', ellipse: 'ellipse', line: 'line', polygon: 'triangle', star: 'star', path: 'spline',
  text: 'type', component: 'component', instance: 'instance',
};

/** The icon of a node in the layer tree (auto layout frames, arrows and pictures have their own). */
export function nodeIcon(node) {
  if (!node) { return 'square'; }
  if ((node.type === 'frame' || node.type === 'component') && M.isAutoLayout(node) && node.type === 'frame') {
    return node.layout.mode === 'horizontal' ? 'layout-horizontal' : 'layout-vertical';
  }
  if (node.type === 'line' && (node.endCap === 'arrow' || node.startCap === 'arrow')) { return 'arrow-up-right'; }
  if (node.type === 'rect' && (node.fills ?? []).some(p => p?.type === 'image' && p.visible !== false)) { return 'image'; }
  if (node.type === 'polygon' && node.sides === 5) { return 'pentagon'; }
  if (node.type === 'polygon' && node.sides === 6) { return 'hexagon'; }
  return TYPE_ICONS[node.type] ?? 'square';
}

const containerTypes = new Set(['frame', 'group', 'component']);

export function createLayersPanel(host, ctx) {
  const { store } = ctx;
  const expanded = new Set();
  let rows = [];
  let byId = new Map();
  let anchorId = null;
  let visible = true;
  let renamingId = null;
  let needsFlatten = true;
  let frame = 0;
  let pagesOpen = true;
  let drag = null;

  const rowHeight = () => (coarse() ? 40 : 30);

  // ---- pages ----
  const pageList = el('div', { class: 'mf-pages__list', attrs: { role: 'listbox', 'aria-label': t('Js.Editor.Pages') } });
  const pagesToggle = el('button', {
    type: 'button', class: 'mf-section__toggle', attrs: { 'aria-expanded': 'true' },
    on: { click: () => { pagesOpen = !pagesOpen; pagesToggle.setAttribute('aria-expanded', String(pagesOpen)); pageList.hidden = !pagesOpen; } },
  }, icon('chevron-down', 'mf-section__chev'), el('span', { text: t('Js.Editor.Pages') }));
  const addPage = iconButton({ icon: 'plus', label: t('Js.Editor.AddPage'), onClick: () => { store.addPage(); } });
  const pagesSection = el('section', { class: 'mf-pages' }, el('div', { class: 'mf-section__head' }, pagesToggle, addPage), pageList);

  // ---- the tree ----
  const inner = el('div', { class: 'mf-tree__inner' });
  const indicator = el('div', { class: 'mf-tree__drop', hidden: true });
  const tree = el('div', {
    class: 'mf-tree', attrs: { role: 'tree', tabindex: '0', 'aria-label': t('Js.Editor.Layers'), 'aria-multiselectable': 'true' },
  }, inner, indicator);
  const emptyNote = el('div', { class: 'mf-panel-empty mf-tree__empty', hidden: true }, icon('layers'), el('p', { text: t('Js.Editor.NoLayers') }));
  const layersHead = el('div', { class: 'mf-section__head' }, el('span', { class: 'mf-section__title', text: t('Js.Editor.Layers') }),
    iconButton({ icon: 'chevrons-down-up', label: t('Js.Editor.CollapseAll'), onClick: () => { expanded.clear(); needsFlatten = true; schedule(); } }));
  const layersSection = el('section', { class: 'mf-layers' }, layersHead, tree, emptyNote);
  host.append(pagesSection, layersSection);

  // ---- pages: drawing and actions ----
  function drawPages() {
    clear(pageList);
    const doc = store.doc;
    doc.pages.forEach((page, index) => {
      const current = page.id === store.pageId;
      const name = el('span', { class: 'mf-page__name', text: page.name || t('Js.Editor.Untitled') });
      const row = el('div', {
        class: ['mf-page', current ? 'is-current' : ''], data: { id: page.id },
        attrs: { role: 'option', 'aria-selected': current ? 'true' : 'false', tabindex: current ? '0' : '-1' },
      }, icon(current ? 'check' : 'file', 'mf-page__icon'), name, el('span', { class: 'mf-page__count', text: String(page.children.length || '') }));
      row.addEventListener('click', () => { if (!store.setPage(page.id)) { /* current */ } });
      row.addEventListener('dblclick', () => renamePage(page.id));
      row.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); renamePage(page.id); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const next = doc.pages[index + (e.key === 'ArrowDown' ? 1 : -1)];
          if (next) { store.setPage(next.id); requestAnimationFrame(() => pageList.querySelector('.is-current')?.focus()); }
        }
        e.stopPropagation();
      });
      row.addEventListener('contextmenu', e => { e.preventDefault(); pageMenu(e, page.id); });
      pageDrag(row, page.id);
      pageList.append(row);
    });
  }

  function pageMenu(e, id) {
    const doc = store.doc;
    const index = doc.pages.findIndex(p => p.id === id);
    ctx.actions.menu([
      { label: t('Js.Editor.Rename'), icon: 'edit', action: () => renamePage(id) },
      { label: t('Js.Editor.DuplicatePage'), icon: 'copy-plus', action: () => store.duplicatePage(id) },
      'sep',
      { label: t('Js.Editor.MoveUp'), icon: 'chevron-up', disabled: index <= 0, action: () => store.movePage(id, index - 1) },
      { label: t('Js.Editor.MoveDown'), icon: 'chevron-down', disabled: index >= doc.pages.length - 1, action: () => store.movePage(id, index + 1) },
      'sep',
      { label: t('Js.Editor.DeletePage'), icon: 'trash', danger: true, disabled: doc.pages.length <= 1, action: () => deletePage(id) },
    ], { at: { x: e.clientX, y: e.clientY } });
  }

  async function deletePage(id) {
    const page = M.findPage(store.doc, id);
    if (!page || store.doc.pages.length <= 1) { return; }
    if (page.children.length && !(await confirm(t('Js.Editor.DeletePageConfirm', page.name), { danger: true, ok: t('Js.Editor.Delete') }))) { return; }
    store.removePage(id);
  }

  function renamePage(id) {
    const row = pageList.querySelector(`[data-id="${CSS.escape(id)}"]`);
    const page = M.findPage(store.doc, id);
    if (!row || !page) { return; }
    inlineEdit(row.querySelector('.mf-page__name'), page.name, name => {
      const text = name.trim().slice(0, M.LIMITS.name);
      if (!text || text === page.name) { return; }
      store.apply(d => { const p = M.findPage(d, id); if (!p) { return false; } p.name = text; return true; }, t('Js.Editor.Step.RenamePage'));
    });
  }

  // reordering pages by dragging a row
  function pageDrag(row, id) {
    row.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('input')) { return; }
      const startY = e.clientY;
      let active = false;
      const move = ev => {
        if (!active && Math.abs(ev.clientY - startY) < 5) { return; }
        if (!active) { active = true; row.classList.add('is-dragging'); row.setPointerCapture(ev.pointerId); }
        const rowsEls = [...pageList.children];
        for (const r of rowsEls) { r.classList.remove('is-drop-before', 'is-drop-after'); }
        const target = rowsEls.find(r => { const b = r.getBoundingClientRect(); return ev.clientY >= b.top && ev.clientY < b.bottom; });
        if (target && target !== row) {
          const b = target.getBoundingClientRect();
          target.classList.add(ev.clientY < b.top + b.height / 2 ? 'is-drop-before' : 'is-drop-after');
        }
      };
      const up = ev => {
        row.removeEventListener('pointermove', move);
        row.removeEventListener('pointerup', up);
        row.removeEventListener('pointercancel', up);
        if (!active) { return; }
        row.classList.remove('is-dragging');
        const rowsEls = [...pageList.children];
        const target = rowsEls.find(r => r.classList.contains('is-drop-before') || r.classList.contains('is-drop-after'));
        for (const r of rowsEls) { r.classList.remove('is-drop-before', 'is-drop-after'); }
        if (!target || ev.type === 'pointercancel') { return; }
        const from = store.doc.pages.findIndex(p => p.id === id);
        let to = store.doc.pages.findIndex(p => p.id === target.dataset.id) + (target.classList.contains('is-drop-after') ? 1 : 0);
        if (to > from) { to--; }
        if (to !== from) { store.movePage(id, to); }
      };
      row.addEventListener('pointermove', move);
      row.addEventListener('pointerup', up);
      row.addEventListener('pointercancel', up);
    });
  }

  // ---- the tree: rows ----
  function kidsOf(node) {
    if (node.type === 'instance') {
      try { return L.resolveInstanceTree(store.doc, node).children; } catch { return []; }
    }
    return Array.isArray(node.children) ? node.children : [];
  }

  function flatten() {
    needsFlatten = false;
    rows = [];
    byId = new Map();
    const visit = (list, depth, parentId, hidden, locked, virtual) => {
      for (let i = list.length - 1; i >= 0; i--) {
        const node = list[i];
        if (!node) { continue; }
        const kids = node.type === 'instance' || Array.isArray(node.children) ? kidsOf(node) : [];
        const row = {
          id: node.id, node, depth, parentId, index: i, hasKids: kids.length > 0, open: kids.length > 0 && expanded.has(node.id),
          virtual: virtual || !!node.virtual, hidden: hidden || node.visible === false, locked: locked || !!node.locked,
        };
        rows.push(row);
        byId.set(node.id, row);
        if (row.open) { visit(kids, depth + 1, node.id, row.hidden, row.locked, row.virtual || node.type === 'instance'); }
      }
    };
    visit(store.page.children, 0, null, false, false, false);
  }

  function schedule() {
    if (!frame) { frame = requestAnimationFrame(draw); }
  }

  function draw() {
    frame = 0;
    if (!visible) { return; }
    if (needsFlatten) { flatten(); }
    const h = rowHeight();
    inner.style.setProperty('height', `${rows.length * h}px`);
    emptyNote.hidden = rows.length > 0;
    tree.hidden = rows.length === 0;
    const top = tree.scrollTop;
    const height = tree.clientHeight || 400;
    const first = Math.max(0, Math.floor(top / h) - 8);
    const last = Math.min(rows.length, Math.ceil((top + height) / h) + 8);
    const keep = renamingId ? inner.querySelector('.is-renaming') : null;
    const fragment = document.createDocumentFragment();
    const selected = new Set(store.selection);
    for (let i = first; i < last; i++) {
      const row = rows[i];
      if (keep && row.id === renamingId) { keep.style.setProperty('top', `${i * h}px`); fragment.append(keep); continue; }
      fragment.append(rowElement(row, i, h, selected));
    }
    clear(inner).append(fragment);
  }

  function rowElement(row, i, h, selected) {
    const { node } = row;
    const isSel = selected.has(row.id);
    const parentSelected = !isSel && store.selection.some(id => M.isAncestor(store.doc, id, row.id) && id !== row.id);
    const chevron = row.hasKids
      ? el('button', {
        type: 'button', class: 'mf-row__chev', tabIndex: -1, attrs: { 'aria-label': row.open ? t('Js.Editor.Collapse') : t('Js.Editor.Expand') },
        on: { click: e => { e.stopPropagation(); toggle(row.id, e.altKey); } },
      }, icon('chevron-right'))
      : el('span', { class: 'mf-row__chev mf-row__chev--none' });
    const eye = el('button', {
      type: 'button', class: ['mf-row__act', node.visible === false ? 'is-on' : ''], tabIndex: -1,
      attrs: { 'aria-label': node.visible === false ? t('Js.Editor.Show') : t('Js.Editor.Hide'), 'data-tip': node.visible === false ? t('Js.Editor.Show') : t('Js.Editor.Hide') },
      on: { click: e => { e.stopPropagation(); toggleVisible(row); } },
    }, icon(node.visible === false ? 'eye-off' : 'eye'));
    const lock = row.virtual ? null : el('button', {
      type: 'button', class: ['mf-row__act', node.locked ? 'is-on' : ''], tabIndex: -1,
      attrs: { 'aria-label': node.locked ? t('Js.Editor.Unlock') : t('Js.Editor.Lock'), 'data-tip': node.locked ? t('Js.Editor.Unlock') : t('Js.Editor.Lock') },
      on: { click: e => { e.stopPropagation(); toggleLocked(row); } },
    }, icon(node.locked ? 'lock' : 'unlock'));
    const typeIcon = icon(nodeIcon(node), 'mf-row__icon');
    const name = el('span', { class: 'mf-row__name', text: node.name || M.typeName(node.type, node) });
    const div = el('div', {
      class: [
        'mf-row', isSel ? 'is-selected' : '', parentSelected ? 'is-in-selection' : '', row.hidden ? 'is-hidden' : '', row.locked ? 'is-locked' : '',
        row.virtual ? 'is-virtual' : '', `mf-row--${node.type}`, store.hoverId === row.id ? 'is-hover' : '',
        node.type === 'component' || (node.type === 'instance') ? 'is-component' : '', row.depth === 0 && node.type === 'frame' ? 'is-top' : '', drag?.active && drag.target?.into === row.id ? 'is-drop-into' : '',
      ],
      data: { id: row.id, index: String(i) },
      attrs: {
        role: 'treeitem', 'aria-level': String(row.depth + 1), 'aria-selected': isSel ? 'true' : 'false',
        'aria-expanded': row.hasKids ? String(row.open) : null, id: `mf-layer-${i}`,
      },
      style: { top: `${i * h}px`, '--depth': String(row.depth), height: `${h}px` },
    }, chevron, typeIcon, name, el('span', { class: 'mf-row__acts' }, lock, eye));
    return div;
  }

  function toggle(id, deep = false) {
    const row = byId.get(id);
    if (!row?.hasKids) { return; }
    const open = !expanded.has(id);
    if (open) { expanded.add(id); } else { expanded.delete(id); }
    if (deep) {
      const node = row.node;
      M.walk(node, n => { if (n !== node && Array.isArray(n.children) && n.children.length) { if (open) { expanded.add(n.id); } else { expanded.delete(n.id); } } });
    }
    needsFlatten = true;
    draw();
  }

  function toggleVisible(row) {
    const id = row.id;
    const show = row.node.visible === false;
    if (row.virtual) {
      ctx.editing.apply(d => L.setOverride(d, id, { visible: show ? null : false }), show ? t('Js.Editor.Step.Show') : t('Js.Editor.Step.Hide'));
      return;
    }
    const ids = store.selection.includes(id) ? store.selection.filter(x => !M.isVirtualId(x)) : [id];
    ctx.editing.apply(d => { for (const x of ids) { const n = M.findNode(d, x); if (n) { n.visible = show; } } }, show ? t('Js.Editor.Step.Show') : t('Js.Editor.Step.Hide'));
  }

  function toggleLocked(row) {
    const id = row.id;
    const lock = !row.node.locked;
    const ids = store.selection.includes(id) ? store.selection.filter(x => !M.isVirtualId(x)) : [id];
    ctx.editing.apply(d => { for (const x of ids) { const n = M.findNode(d, x); if (n) { n.locked = lock; } } }, lock ? t('Js.Editor.Step.Lock') : t('Js.Editor.Step.Unlock'));
    if (lock) { store.select(store.selection.filter(x => !ids.includes(x))); }
  }

  // ---- reveal the selection ----
  function reveal() {
    const doc = store.doc;
    let changed = false;
    for (const id of store.selection) {
      const path = M.pathTo(doc, id);
      for (const n of path.slice(1, -1)) {
        const nid = n.id;
        if (!expanded.has(nid)) { expanded.add(nid); changed = true; }
      }
      // a virtual node: the instance and the virtual parents
      if (M.isVirtualId(id)) {
        const parts = id.split(M.VIRTUAL_SEPARATOR);
        for (let k = 1; k < parts.length; k++) {
          const pid = parts.slice(0, k).join(M.VIRTUAL_SEPARATOR);
          if (!expanded.has(pid)) { expanded.add(pid); changed = true; }
        }
        let parent = M.parentOf(doc, id);
        while (parent && parent.virtual) {
          if (!expanded.has(parent.id)) { expanded.add(parent.id); changed = true; }
          parent = M.parentOf(doc, parent.id);
        }
      }
    }
    if (changed) { needsFlatten = true; }
    if (needsFlatten) { flatten(); }
    const last = store.selection.at(-1);
    const row = last ? byId.get(last) : null;
    if (row) {
      const i = rows.indexOf(row);
      const h = rowHeight();
      const top = i * h;
      if (top < tree.scrollTop || top + h > tree.scrollTop + tree.clientHeight) {
        tree.scrollTop = Math.max(0, top - tree.clientHeight / 2 + h / 2);
      }
    }
    draw();
  }

  // ---- clicks, hover, keys ----
  function rowOf(target) {
    const div = target.closest?.('.mf-row');
    return div ? byId.get(div.dataset.id) : null;
  }

  inner.addEventListener('click', e => {
    const row = rowOf(e.target);
    if (!row || drag?.active) { return; }
    tree.focus({ preventScroll: true });
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (e.shiftKey && anchorId && byId.has(anchorId)) {
      const a = rows.indexOf(byId.get(anchorId));
      const b = rows.indexOf(row);
      const range = rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(r => r.id);
      store.select(mod ? [...new Set([...store.selection, ...range])] : range);
      return;
    }
    if (mod) {
      store.select([row.id], { toggle: true });
    } else {
      store.select([row.id]);
    }
    anchorId = row.id;
  });

  inner.addEventListener('dblclick', e => {
    const row = rowOf(e.target);
    if (!row) { return; }
    if (e.target.closest('.mf-row__icon') && row.node.type !== 'text') {
      ctx.actions.zoomToSelection?.();
      return;
    }
    if (!row.virtual) { rename(row.id); } else if (row.node.type === 'text') { ctx.actions.zoomToSelection?.(); }
  });

  inner.addEventListener('pointerover', e => {
    const row = rowOf(e.target);
    store.setHover(row ? row.id : null);
  });
  tree.addEventListener('pointerleave', () => store.setHover(null));

  inner.addEventListener('contextmenu', e => {
    const row = rowOf(e.target);
    if (!row) { return; }
    e.preventDefault();
    if (!store.selection.includes(row.id)) { store.select([row.id]); anchorId = row.id; }
    ctx.actions.contextMenu(e, row.id, 'layers');
  });

  tree.addEventListener('keydown', e => {
    if (e.target !== tree) { return; }
    const current = byId.get(store.selection.at(-1));
    const index = current ? rows.indexOf(current) : -1;
    let handled = true;
    switch (e.key) {
      case 'ArrowDown': if (rows[index + 1]) { selectRow(rows[index + 1], e.shiftKey); } else if (index < 0 && rows[0]) { selectRow(rows[0]); } break;
      case 'ArrowUp': if (index > 0) { selectRow(rows[index - 1], e.shiftKey); } break;
      case 'ArrowRight': if (current?.hasKids && !current.open) { toggle(current.id); } else if (current?.open && rows[index + 1]) { selectRow(rows[index + 1]); } break;
      case 'ArrowLeft':
        if (current?.open) { toggle(current.id); } else if (current?.parentId && byId.get(current.parentId)) { selectRow(byId.get(current.parentId)); }
        break;
      case 'F2': case 'Enter': if (current && !current.virtual) { rename(current.id); } break;
      case 'Home': if (rows[0]) { selectRow(rows[0]); } break;
      case 'End': if (rows.length) { selectRow(rows.at(-1)); } break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  });

  function selectRow(row, add = false) {
    if (add) { store.select([...store.selection, row.id].filter((v, i, a) => a.indexOf(v) === i)); } else { store.select([row.id]); }
    anchorId = add ? anchorId : row.id;
  }

  tree.addEventListener('scroll', () => { if (!renamingId) { schedule(); } }, { passive: true });
  new ResizeObserver(() => schedule()).observe(tree);

  // ---- rename ----
  function rename(id) {
    if (M.isVirtualId(id)) { return; }
    store.select([id]);
    reveal();
    const div = inner.querySelector(`.mf-row[data-id="${CSS.escape(id)}"]`);
    const node = store.find(id);
    if (!div || !node) { return; }
    renamingId = id;
    div.classList.add('is-renaming');
    inlineEdit(div.querySelector('.mf-row__name'), node.name, text => {
      renamingId = null;
      const name = text.trim().slice(0, M.LIMITS.name);
      if (name && name !== node.name) {
        store.apply(d => { const n = M.findNode(d, id); if (!n) { return false; } n.name = name; return true; }, t('Js.Editor.Step.Rename'));
      }
      draw();
      tree.focus({ preventScroll: true });
    }, () => { renamingId = null; draw(); tree.focus({ preventScroll: true }); });
  }

  function inlineEdit(span, value, onDone, onCancel = null) {
    if (!span) { return; }
    const input = el('input', { class: 'mf-inline-edit', type: 'text', value: value ?? '', spellcheck: false, attrs: { 'aria-label': t('Js.Editor.Rename'), maxlength: String(M.LIMITS.name) } });
    span.replaceWith(input);
    let done = false;
    const finish = ok => {
      if (done) { return; }
      done = true;
      input.replaceWith(span);
      if (ok) { onDone(input.value); } else { onCancel?.(); }
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('pointerdown', e => e.stopPropagation());
    input.addEventListener('click', e => e.stopPropagation());
    input.addEventListener('dblclick', e => e.stopPropagation());
    input.focus();
    input.select();
  }

  // ---- drag to reorder and re-parent ----
  inner.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button, input')) { return; }
    const row = rowOf(e.target);
    if (!row || row.virtual || store.readonly) { return; }
    const touch = e.pointerType === 'touch';
    drag = { row, startX: e.clientX, startY: e.clientY, active: false, pointerId: e.pointerId, timer: 0, touch, target: null };
    if (touch) {
      drag.timer = setTimeout(() => { if (drag && !drag.active) { startDrag(e); } }, 380);
    }
  });

  function startDrag() {
    if (!drag) { return; }
    drag.active = true;
    if (!store.selection.includes(drag.row.id)) { store.select([drag.row.id]); }
    drag.ids = M.topMost(store.doc, store.selection.filter(id => !M.isVirtualId(id)));
    tree.classList.add('is-dragging');
    try { tree.setPointerCapture(drag.pointerId); } catch { /* gone */ }
    navigator.vibrate?.(10);
  }

  tree.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.pointerId) { return; }
    if (!drag.active) {
      const far = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 5;
      if (drag.touch) { if (far) { clearTimeout(drag.timer); drag = null; } return; }
      if (!far) { return; }
      startDrag();
    }
    e.preventDefault();
    updateDrop(e.clientY);
    // scroll near the edges
    const box = tree.getBoundingClientRect();
    const edge = 28;
    if (e.clientY < box.top + edge) { tree.scrollTop -= 12; schedule(); }
    else if (e.clientY > box.bottom - edge) { tree.scrollTop += 12; schedule(); }
  });

  const endDrag = e => {
    if (!drag) { return; }
    clearTimeout(drag.timer);
    const d = drag;
    drag = null;
    tree.classList.remove('is-dragging');
    indicator.hidden = true;
    inner.querySelector('.is-drop-into')?.classList.remove('is-drop-into');
    if (!d.active || e.type === 'pointercancel' || !d.target) { return; }
    const { parentId, index } = d.target;
    store.move(d.ids, parentId, index);
    // a click follows the pointerup: keep it from selecting
    const swallow = ev => { ev.stopPropagation(); };
    inner.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => inner.removeEventListener('click', swallow, { capture: true }), 50);
  };
  tree.addEventListener('pointerup', endDrag);
  tree.addEventListener('pointercancel', endDrag);

  function updateDrop(clientY) {
    const h = rowHeight();
    const box = inner.getBoundingClientRect();
    const y = clientY - box.top;
    const i = M.clamp(Math.floor(y / h), 0, Math.max(0, rows.length - 1));
    const row = rows[i];
    inner.querySelector('.is-drop-into')?.classList.remove('is-drop-into');
    drag.target = null;
    indicator.hidden = true;
    if (!row) {
      // below everything: the bottom of the page
      drag.target = { parentId: null, index: 0 };
      return;
    }
    const within = (y - i * h) / h;
    const dragged = new Set(drag.ids);
    const inside = drag.ids.some(id => M.isAncestor(store.doc, id, row.id));
    const canInto = containerTypes.has(row.node.type) && !row.virtual && !inside;
    let where;
    if (row.virtual) {
      return;
    }
    if (canInto && within > 0.25 && within < 0.75) { where = 'into'; }
    else { where = within < 0.5 ? 'before' : 'after'; }
    if (inside && where !== 'into') {
      // between rows inside a dragged node: not possible
      if (!dragged.has(row.id)) { return; }
    }
    const parentRow = row.parentId ? byId.get(row.parentId) : null;
    if (parentRow?.virtual || parentRow?.node.type === 'instance') { return; }
    let parentId;
    let index;
    let depth = row.depth;
    let lineAt = i * h;
    if (where === 'into') {
      parentId = row.id;
      index = null;
      const div = inner.querySelector(`.mf-row[data-id="${CSS.escape(row.id)}"]`);
      div?.classList.add('is-drop-into');
      drag.target = { parentId, index, into: row.id };
      return;
    }
    if (where === 'before') {
      parentId = row.parentId;
      index = row.index + 1;
    } else if (row.open && row.hasKids && !row.virtual && row.node.type !== 'instance') {
      // just below an open container: its top child
      parentId = row.id;
      index = null;
      depth = row.depth + 1;
      lineAt = (i + 1) * h;
    } else {
      parentId = row.parentId;
      index = row.index;
      lineAt = (i + 1) * h;
    }
    if (parentId && drag.ids.some(id => M.isAncestor(store.doc, id, parentId))) { return; }
    drag.target = { parentId: parentId ?? null, index };
    indicator.hidden = false;
    // the indicator lives in the scrolling tree: it scrolls with the rows
    indicator.style.setProperty('top', `${lineAt + inner.offsetTop}px`);
    indicator.style.setProperty('--depth', String(depth));
  }

  // ---- the store ----
  store.on('change', e => {
    if (e.kind === 'preview' && !e.structure) { return; }
    needsFlatten = true;
    drawPages();
    schedule();
  });
  store.on('selection', () => { if (visible) { reveal(); } });
  store.on('page', () => {
    needsFlatten = true;
    tree.scrollTop = 0;
    drawPages();
    schedule();
  });
  store.on('hover', ({ id }) => {
    for (const div of inner.querySelectorAll('.mf-row.is-hover')) { div.classList.remove('is-hover'); }
    if (id) { inner.querySelector(`.mf-row[data-id="${CSS.escape(id)}"]`)?.classList.add('is-hover'); }
  });

  drawPages();
  return {
    show(on) { visible = on; if (on) { needsFlatten = true; reveal(); } },
    reveal,
    rename,
    renamePage,
    focus() { tree.focus({ preventScroll: true }); },
  };
}
