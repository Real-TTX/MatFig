// The state of the editor (docs/EDITOR.md): the document, the page, the selection, the tool, the hovered node; undo and redo;
// transactions for drags; the operations of the editor (clipboard, duplicate, delete, group, frame, component, auto layout, align,
// distribute, order, move); saving (debounced PUT with the revision, conflicts, an offline copy in localStorage).
//
//   const store = createStore({ doc, fileId, revision, readonly, saveUrl: `/live/files/${id}`, antiforgery });
//   store.on('change', e => …)   e = { kind, label, touched: [ids], removed: [ids], structure }   (see `on` below for every event)
//   store.apply(doc => { … }, 'Label')                one undo step: the mutator changes a copy of the document
//   store.begin('Move'); store.preview(doc => {}); store.commit(); store.cancel()   a drag: previews from the same base
//
// After every change the store settles the copy before it becomes the document: texts take their size, a resized frame places its
// children by their constraints (a resized group scales them), auto layout frames and groups along the way lay out again (deepest
// first), hugging instances follow their component, instances take over changes of their component's look, linked styles are copied
// into their nodes. Committed documents are never changed in place: undo steps are node-level patches between them.
import * as M from './model.js';
import * as L from './layout.js';
import { t } from './texts.js';

export const MAX_UNDO = 200;
export const CLIPBOARD_MARKER = 'matfig/clipboard';
export const STORAGE_PREFIX = 'matfig:file:';
const ROOT = '#doc';

// ---- flat views, diffs and patches -------------------------------------------------------------------------------------------------
// A flat view of a document: id → { obj, parent (id), children (ids) | undefined }; the document itself is the entry '#doc' whose
// children are the pages. A change of one id: { b: own fields before | null, a: own fields after | null, bc / ac: child ids before /
// after (when they differ, or when the node is added/removed) }. "Own fields" = the object without its children (shared references:
// committed documents are immutable).

const flats = new WeakMap();

function flatten(doc, cache = false) {
  if (cache) {
    const known = flats.get(doc);
    if (known) { return known; }
  }
  const map = new Map();
  const pages = Array.isArray(doc?.pages) ? doc.pages : [];
  map.set(ROOT, { obj: doc, parent: null, children: pages.map(p => p.id) });
  const visit = (list, parentId) => {
    for (const node of list) {
      if (!node || typeof node !== 'object') { continue; }
      const kids = Array.isArray(node.children) ? node.children : undefined;
      map.set(node.id, { obj: node, parent: parentId, children: kids ? kids.map(k => k?.id) : undefined });
      if (kids) { visit(kids, node.id); }
    }
  };
  for (const page of pages) {
    if (!page) { continue; }
    map.set(page.id, { obj: page, parent: ROOT, children: (page.children ?? []).map(k => k?.id) });
    visit(page.children ?? [], page.id);
  }
  if (cache) { flats.set(doc, map); }
  return map;
}

function ownOf(id, obj) {
  const own = { ...obj };
  delete own[id === ROOT ? 'pages' : 'children'];
  return own;
}

function ownEqual(id, a, b) {
  const skip = id === ROOT ? 'pages' : 'children';
  let count = 0;
  for (const k in a) {
    if (k === skip) { continue; }
    count++;
    const va = a[k];
    const vb = b[k];
    if (va === vb) {
      if (va === undefined && !(k in b)) { return false; }
      continue;
    }
    if (!M.deepEqual(va, vb)) { return false; }
  }
  for (const k in b) {
    if (k !== skip) { count--; }
  }
  return count === 0;
}

function sameIds(a, b) {
  if (a === b) { return true; }
  if (!a || !b || a.length !== b.length) { return false; }
  for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) { return false; } }
  return true;
}

/** The changes from one document to another (Map id → change, see above). Objects shared by both are skipped (immutable). */
export function diffDocs(before, after, { cacheBefore = true, cacheAfter = false, afterMap = null } = {}) {
  const B = flatten(before, cacheBefore);
  const A = afterMap ?? flatten(after, cacheAfter);
  const changes = new Map();
  for (const [id, a] of A) {
    const b = B.get(id);
    if (!b) {
      changes.set(id, { b: null, a: ownOf(id, a.obj), bc: undefined, ac: a.children });
      continue;
    }
    if (a.obj === b.obj) { continue; }
    const kidsSame = sameIds(a.children, b.children);
    if (kidsSame && ownEqual(id, a.obj, b.obj)) { continue; }
    changes.set(id, {
      b: ownOf(id, b.obj), a: ownOf(id, a.obj),
      bc: kidsSame ? undefined : b.children, ac: kidsSame ? undefined : a.children,
    });
  }
  for (const [id, b] of B) {
    if (!A.has(id)) { changes.set(id, { b: ownOf(id, b.obj), a: null, bc: b.children, ac: undefined }); }
  }
  return changes;
}

/**
 * Applies changes to a document and returns the new document ('b' = back to the state before, 'a' = forward). Objects that did not
 * change are shared with the given document; ids that cannot be placed are dropped.
 */
export function patchDoc(doc, changes, side) {
  const current = flatten(doc, true);
  const kidsKey = side === 'b' ? 'bc' : 'ac';
  const seen = new Set();
  const build = id => {
    if (id == null || seen.has(id)) { return null; }
    seen.add(id);
    const change = changes.get(id);
    const cur = current.get(id);
    if (change) {
      const own = change[side];
      if (own === null || own === undefined) { return null; }
      const kids = change[kidsKey] !== undefined ? change[kidsKey] : cur?.children;
      const obj = { ...own };
      if (kids !== undefined) {
        const built = kids.map(build).filter(Boolean);
        if (id === ROOT) { obj.pages = built; } else { obj.children = built; }
      }
      return obj;
    }
    if (!cur) { return null; }
    if (cur.children === undefined) { return cur.obj; }
    const built = cur.children.map(build).filter(Boolean);
    const original = id === ROOT ? cur.obj.pages : cur.obj.children;
    if (original.length === built.length && original.every((o, i) => o === built[i])) { return cur.obj; }
    return id === ROOT ? { ...cur.obj, pages: built } : { ...cur.obj, children: built };
  };
  return build(ROOT);
}

/** What a change means for drawing: { touched (ids to draw again), removed (ids gone), structure (a list of children changed) }. */
function describe(doc, changes, side = 'a') {
  const touched = new Set();
  const removed = [];
  let structure = false;
  const kidsKey = side === 'a' ? 'ac' : 'bc';
  for (const [id, c] of changes) {
    if (c[kidsKey] !== undefined || c.a === null || c.b === null) { structure = true; }
    if (id === ROOT) { continue; }
    if (c[side] === null) { removed.push(id); } else { touched.add(id); }
  }
  // instances show their component: a change inside a component touches its instances (and theirs, through nesting)
  const flat = flatten(doc, true);
  const comps = new Set();
  const addComponentsOf = id => {
    for (let e = flat.get(id); e; e = e.parent ? flat.get(e.parent) : null) {
      if (e.obj?.type === 'component') { comps.add(e.obj.id); }
    }
  };
  for (const id of [...touched]) {
    if (flat.has(id)) { addComponentsOf(id); } else { touched.delete(id); }
  }
  if (comps.size) {
    const instances = [];
    for (const e of flat.values()) { if (e.obj?.type === 'instance') { instances.push(e.obj); } }
    const queue = [...comps];
    while (queue.length) {
      const compId = queue.shift();
      for (const inst of instances) {
        if (inst.componentId !== compId || touched.has(inst.id)) { continue; }
        touched.add(inst.id);
        const before = comps.size;
        addComponentsOf(inst.id);
        if (comps.size > before) { for (const c of comps) { if (!queue.includes(c)) { queue.push(c); } } }
      }
    }
  }
  return { touched: [...touched], removed, structure };
}

// ---- settling a changed copy -------------------------------------------------------------------------------------------------------

function syncTextFields(node, prev) {
  const before = `${node.autoResize}|${node.sizing?.horizontal}|${node.sizing?.vertical}`;
  if (!prev) {
    node.sizing = M.textSizing(node);
    return before !== `${node.autoResize}|${node.sizing.horizontal}|${node.sizing.vertical}`;
  }
  const autoChanged = prev.autoResize !== node.autoResize;
  const sizingChanged = !M.deepEqual(prev.sizing, node.sizing);
  const contentSame = prev.characters === node.characters && M.deepEqual(prev.text, node.text);
  if (!autoChanged && sizingChanged) {
    const h = node.sizing?.horizontal;
    const v = node.sizing?.vertical;
    node.autoResize = h === 'hug' ? 'width' : (v === 'hug' || h === 'fill' ? 'height' : 'none');
  } else if (!autoChanged && contentSame) {
    // resized by hand: an auto-width text keeps the width and wraps, a text given a height keeps it
    if (prev.height !== node.height && node.autoResize !== 'none') { node.autoResize = 'none'; }
    else if (prev.width !== node.width && node.autoResize === 'width') { node.autoResize = 'height'; }
  }
  node.sizing = M.textSizing(node);
  return before !== `${node.autoResize}|${node.sizing.horizontal}|${node.sizing.vertical}`;
}

function syncInstanceRoot(instance, change) {
  if (!change?.b || !change?.a) { return false; }
  let changed = false;
  for (const field of [...M.INSTANCE_ROOT_FIELDS, 'width', 'height', 'sizing']) {
    const was = change.b[field];
    const now = change.a[field];
    if (!M.deepEqual(was, now) && M.deepEqual(instance[field], was)) { instance[field] = M.clone(now); changed = true; }
  }
  return changed;
}

function childrenTouched(id, entry, changes) {
  for (const kid of entry.children ?? []) {
    const c = changes.get(kid);
    if (c && c.a && c.b) { return true; }
  }
  return changes.get(id)?.ac !== undefined;
}

/** Settles a changed copy (see the header) and returns the final changes from `base` (the copy is changed in place). */
function settle(base, draft, { constraints = true } = {}) {
  if (base.styles !== draft.styles && !M.deepEqual(base.styles, draft.styles)) { M.syncStyles(draft); }
  const A = flatten(draft);
  const user = diffDocs(base, draft, { afterMap: A });
  if (!user.size) { return user; }
  let mutated = false;              // did settling change the copy? (else the first diff is the final one)
  const dirty = new Map();          // id → node to lay out
  const comps = new Set();          // component ids whose content changed
  const markAncestors = startId => {
    for (let pid = A.get(startId)?.parent; pid && pid !== ROOT; pid = A.get(pid)?.parent) {
      const pe = A.get(pid);
      if (!pe?.obj?.type) { break; }
      if (M.isAutoLayout(pe.obj) || pe.obj.type === 'group') { dirty.set(pe.obj.id, pe.obj); }
      if (pe.obj.type === 'component') { comps.add(pe.obj.id); }
    }
  };
  for (const [id, c] of user) {
    if (id === ROOT || !c.a) { continue; }
    const entry = A.get(id);
    const node = entry?.obj;
    if (!node?.type) { continue; }
    const prev = c.b;
    if (node.type === 'text') {
      if (syncTextFields(node, prev)) { mutated = true; }
      if (L.fitText(node)) { mutated = true; }
    }
    if (prev && (prev.width !== node.width || prev.height !== node.height)) {
      if (node.type !== 'text' && (M.isAutoLayout(node) || node.type === 'instance') && M.deepEqual(prev.sizing, node.sizing)) {
        // a hugging frame resized by hand stops hugging on that axis
        const sizing = { ...(node.sizing ?? {}) };
        if (prev.width !== node.width && sizing.horizontal === 'hug') { sizing.horizontal = 'fixed'; }
        if (prev.height !== node.height && sizing.vertical === 'hug') { sizing.vertical = 'fixed'; }
        if (!M.deepEqual(sizing, node.sizing)) { node.sizing = sizing; mutated = true; }
      }
      if (!childrenTouched(id, entry, user)) {
        if (node.type === 'group') {
          const w = node.width; const h = node.height;
          node.width = prev.width; node.height = prev.height;
          L.resizeNode(node, w, h);
          mutated = true;
        } else if (constraints && !M.isAutoLayout(node) && Array.isArray(node.children)) {
          if (L.applyConstraintsToChildren(node, Number(prev.width) || 0, Number(prev.height) || 0)) { mutated = true; }
        }
      }
    }
    if (M.isAutoLayout(node) || node.type === 'group' || node.type === 'instance') { dirty.set(node.id, node); }
    if (node.type === 'component') { comps.add(node.id); }
    markAncestors(id);
  }
  // instances follow their component (look, hug size) — and instances inside components follow through nesting
  if (comps.size) {
    const instances = [];
    for (const e of A.values()) { if (e.obj?.type === 'instance') { instances.push(e.obj); } }
    const queue = [...comps];
    const seen = new Set(queue);
    while (queue.length) {
      const compId = queue.shift();
      for (const inst of instances) {
        if (inst.componentId !== compId) { continue; }
        if (syncInstanceRoot(inst, user.get(compId))) { mutated = true; }
        dirty.set(inst.id, inst);
        const before = new Set(comps);
        markAncestors(inst.id);
        for (const c of comps) { if (!before.has(c) && !seen.has(c)) { seen.add(c); queue.push(c); } }
      }
    }
  }
  // lay out, deepest first
  const depthCache = new Map();
  const depthOf = id => {
    if (depthCache.has(id)) { return depthCache.get(id); }
    let d = 0;
    for (let pid = A.get(id)?.parent; pid && pid !== ROOT; pid = A.get(pid)?.parent) { d++; }
    depthCache.set(id, d);
    return d;
  };
  while (dirty.size) {
    let best = null;
    let bestDepth = -1;
    for (const [id, node] of dirty) {
      const d = depthOf(id);
      if (d > bestDepth) { best = node; bestDepth = d; }
    }
    dirty.delete(best.id);
    if (best.type === 'group') {
      if (!best.children?.length) {
        // an empty group disappears
        const parentId = A.get(best.id)?.parent;
        const parent = parentId ? A.get(parentId)?.obj : null;
        const list = parent?.children;
        const at = Array.isArray(list) ? list.indexOf(best) : -1;
        if (at >= 0) {
          list.splice(at, 1);
          mutated = true;
          if (parent.type && (M.isAutoLayout(parent) || parent.type === 'group')) { dirty.set(parent.id, parent); }
        }
        continue;
      }
      if (M.fitGroup(best)) { mutated = true; }
    } else if (best.type === 'instance') {
      if (L.fitInstance(draft, best)) { mutated = true; }
    } else if (M.isAutoLayout(best)) {
      if (L.layoutFrame(best)) { mutated = true; }
    }
  }
  if (!mutated) {
    flats.set(draft, A);
    return user;
  }
  M.invalidate(draft);
  return diffDocs(base, draft, { cacheAfter: true });
}

// ---- what a page holds (for previews) -----------------------------------------------------------------------------------------------

const pageFacts = new WeakMap();

/** Whether a page holds components, instances, nodes linked to a style (pages of committed documents never change: kept per object). */
function factsOf(page) {
  const known = pageFacts.get(page);
  if (known) { return known; }
  const facts = { components: false, instances: false, styled: false };
  M.walk(page, node => {
    if (node.type === 'component') { facts.components = true; }
    if (node.type === 'instance') { facts.instances = true; }
    if (node.fillStyleId || node.strokeStyleId || node.textStyleId || node.effectStyleId) { facts.styled = true; }
  });
  pageFacts.set(page, facts);
  return facts;
}

/**
 * A copy of a page for a preview that changes only the nodes `ids` (their own fields, their lists of children, their subtrees): each
 * of them is copied with the subtree of its top-most group or auto layout ancestor (settling lays those out), the nodes on the way
 * up get copies of themselves with a copied list of children, everything else is shared with the page. Null when a node is not
 * on the page.
 */
function scopedPageCopy(doc, page, ids) {
  const flat = flatten(doc, true);
  const roots = new Set();
  for (const id of ids) {
    if (id == null || id === page.id) { continue; }
    const entry = flat.get(id);
    if (!entry) { return null; }
    let root = id;
    let pageId = null;
    for (let pid = entry.parent; pid && pid !== ROOT; pid = flat.get(pid)?.parent) {
      const obj = flat.get(pid)?.obj;
      if (!obj?.type) { pageId = pid; break; }
      if (obj.type === 'group' || M.isAutoLayout(obj)) { root = pid; }
    }
    if (pageId !== page.id) { return null; }
    roots.add(root);
  }
  const insideAnother = id => {
    for (let pid = flat.get(id)?.parent; pid && pid !== ROOT; pid = flat.get(pid)?.parent) { if (roots.has(pid)) { return true; } }
    return false;
  };
  const copy = { ...page, children: [...(page.children ?? [])] };
  const copies = new Map([[page.id, copy]]);
  for (const root of [...roots].filter(id => !insideAnother(id))) {
    const chain = [];
    for (let id = root; id && id !== page.id; id = flat.get(id).parent) { chain.unshift(id); }
    let parent = copy;
    chain.forEach((id, i) => {
      let mine = copies.get(id);
      if (!mine) {
        const orig = flat.get(id).obj;
        mine = i === chain.length - 1 ? M.clone(orig) : { ...orig, children: [...orig.children] };
        copies.set(id, mine);
        parent.children[parent.children.indexOf(orig)] = mine;
      }
      parent = mine;
    });
  }
  return copy;
}

// ---- helpers for the operations ----------------------------------------------------------------------------------------------------

const isStoredNodeId = (doc, id) => !M.isVirtualId(id) && !!M.findNode(doc, id)?.type;

function detachNode(doc, node) {
  const parent = M.parentOf(doc, node.id);
  const list = parent?.children;
  const at = Array.isArray(list) ? list.indexOf(node) : -1;
  if (at >= 0) { list.splice(at, 1); }
  return { parent, index: at };
}

/** Moves a node by a delta in its parent's coordinates (`local`) or in page coordinates. */
function moveBy(doc, node, dx, dy, local) {
  if (!local) { moveByAbsolute(doc, node, dx, dy); return; }
  node.x = M.round((Number(node.x) || 0) + dx);
  node.y = M.round((Number(node.y) || 0) + dy);
}

/** Moves a node by a delta in page coordinates (its parent may be rotated). */
function moveByAbsolute(doc, node, dx, dy) {
  const inv = M.invert(M.parentMatrix(doc, node.id));
  node.x = M.round((Number(node.x) || 0) + inv[0] * dx + inv[2] * dy);
  node.y = M.round((Number(node.y) || 0) + inv[1] * dx + inv[3] * dy);
}

/** Removes nodes (and what refers to them: prototype links, start frames; instances of a removed component are detached). */
function removeNodes(doc, ids) {
  const list = M.topMost(doc, ids.filter(id => isStoredNodeId(doc, id)));
  if (!list.length) { return []; }
  const gone = new Set();
  for (const id of list) { M.walk(M.findNode(doc, id), n => { gone.add(n.id); }); }
  for (const id of gone) {
    const node = M.findNode(doc, id);
    if (node?.type !== 'component') { continue; }
    for (const inst of M.instancesOf(doc, id)) {
      if (gone.has(inst.id)) { continue; }
      const parent = M.parentOf(doc, inst.id);
      const at = parent?.children?.indexOf(inst) ?? -1;
      if (at >= 0) { parent.children[at] = L.instanceToFrame(doc, inst); }
    }
  }
  for (const id of list) {
    const node = M.findNode(doc, id);
    if (node) { detachNode(doc, node); }
  }
  for (const page of doc.pages) {
    if (page.startFrameId && gone.has(page.startFrameId)) { page.startFrameId = null; }
  }
  M.walk(doc, node => {
    const interactions = node.prototype?.interactions;
    if (Array.isArray(interactions) && interactions.some(i => i?.targetId && gone.has(i.targetId))) {
      node.prototype.interactions = interactions.filter(i => !(i?.targetId && gone.has(i.targetId) && (i.action === 'navigate' || i.action === 'overlay')));
      for (const i of node.prototype.interactions) { if (i.targetId && gone.has(i.targetId)) { i.targetId = null; } }
    }
  });
  return list;
}

/** Wraps nodes (ids of stored nodes, document order) into a new container at the place of the topmost one; positions are kept. */
function wrapNodes(doc, ids, container) {
  const nodes = ids.map(id => M.findNode(doc, id)).filter(Boolean);
  if (!nodes.length) { return null; }
  const last = nodes[nodes.length - 1];
  const parent = M.parentOf(doc, last.id);
  if (!parent || parent.type === 'instance' || !Array.isArray(parent.children)) { return null; }
  const matrices = nodes.map(n => M.absoluteMatrix(doc, n.id));
  const parentAbs = parent.type ? M.absoluteMatrix(doc, parent.id) : [...M.IDENTITY];
  parent.children.splice(parent.children.indexOf(last) + 1, 0, container);
  for (const n of nodes) { detachNode(doc, n); }
  container.x = 0;
  container.y = 0;
  container.rotation = 0;
  container.children = nodes;
  const inv = M.invert(parentAbs);
  nodes.forEach((n, i) => {
    const local = M.multiply(inv, matrices[i]);
    const w = Number(n.width) || 0; const h = Number(n.height) || 0;
    const c = M.applyMatrix(local, w / 2, h / 2);
    n.rotation = M.matrixRotation(local);
    n.x = M.round(c.x - w / 2);
    n.y = M.round(c.y - h / 2);
  });
  M.fitGroup(container);
  return container;
}

function parseClipboard(text) {
  if (typeof text !== 'string' || !text.includes(CLIPBOARD_MARKER)) { return null; }
  try {
    const data = JSON.parse(text);
    return data?.type === CLIPBOARD_MARKER && Array.isArray(data.items) ? data : null;
  } catch {
    return null;
  }
}

function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

// ---- the store ---------------------------------------------------------------------------------------------------------------------

/**
 * Options: doc, fileId, revision, readonly, saveUrl (PUT/GET of the file), antiforgery (the header token); for tests and special
 * pages: fetch, storage (localStorage-like), target (window-like: online/beforeunload), documentTarget (visibilitychange),
 * clipboard (navigator.clipboard-like), debounce (ms, 800), restore (true: offer a copy kept offline), maxUndo (200).
 */
export function createStore(options = {}) {
  const {
    fileId = null, readonly = false, saveUrl = null, antiforgery = '',
    fetch: fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null,
    storage = defaultStorage(),
    target = typeof window !== 'undefined' ? window : null,
    documentTarget = typeof document !== 'undefined' ? document : null,
    clipboard = globalThis.navigator?.clipboard ?? null,
    debounce = 800, restore = true, maxUndo = MAX_UNDO,
  } = options;

  let doc = M.ensureDocument(M.clone(options.doc ?? M.newDocument()));
  let pageId = doc.pages[0].id;
  let selection = [];
  let tool = 'move';
  let toolOptions = {};
  let hoverId = null;
  const undoStack = [];
  const redoStack = [];
  let tx = null;                 // { base, label, selection, pageId, opts, changes, touched }
  let internalClipboard = null;
  let lastDuplicate = null;      // { sources: [ids], copies: [ids] } for repeated duplicates
  let version = 0;
  let savedVersion = 0;
  let revision = options.revision ?? 0;
  let saveState = 'saved';
  let saveError = null;
  let offline = false;
  let saveTimer = 0;
  let retryTimer = 0;
  let retryDelay = 2000;
  let inflight = null;
  let conflict = null;           // { revision, pending? }
  const listeners = new Map();
  const storageKey = fileId != null ? `${STORAGE_PREFIX}${fileId}` : null;

  // ---- events ----

  function emit(name, payload = {}) {
    const set = listeners.get(name);
    if (!set) { return; }
    for (const fn of [...set]) {
      try { fn(payload); } catch (err) { console.error(err); }
    }
  }

  // ---- page and selection after a change ----

  function fixPageAndSelection() {
    if (!M.findPage(doc, pageId)) {
      pageId = doc.pages[0].id;
      selection = [];
      hoverId = null;
      emit('page', { pageId });
      emit('selection', { selection });
      return;
    }
    const valid = selection.filter(id => {
      const node = M.findNode(doc, id);
      return node?.type && M.pageOf(doc, id)?.id === pageId;
    });
    if (valid.length !== selection.length) {
      selection = valid;
      emit('selection', { selection });
    }
    if (hoverId && !M.findNode(doc, hoverId)) {
      hoverId = null;
      emit('hover', { id: null });
    }
  }

  function setDoc(next, changes, kind, label, side = 'a') {
    doc = next;
    const info = describe(doc, changes, side);
    fixPageAndSelection();
    emit('change', { kind, label, ...info });
  }

  function pushUndo(step) {
    undoStack.push(step);
    while (undoStack.length > maxUndo) { undoStack.shift(); }
    redoStack.length = 0;
  }

  function changed() {
    version++;
    scheduleSave();
  }

  // ---- saving ----

  function setSaveState(next, error = null) {
    if (saveState === next && saveError === error) { return; }
    saveState = next;
    saveError = error;
    emit('save', { state: next, error });
  }

  function setOffline(next, stored = true) {
    if (offline === next) { return; }
    offline = next;
    emit('offline', { offline: next, stored });
  }

  const canSave = () => !readonly && !!saveUrl && !!fetchImpl;

  function keepPending(state = doc) {
    if (!storageKey || !storage || readonly) { return false; }
    try {
      storage.setItem(storageKey, JSON.stringify({ doc: state, revision, at: Date.now() }));
      return true;
    } catch {
      return false;   // full
    }
  }

  function clearPending() {
    if (!storageKey || !storage) { return; }
    try { storage.removeItem(storageKey); } catch { /* ignore */ }
  }

  function scheduleSave(delay = debounce) {
    if (!canSave()) { return; }
    if (version === savedVersion) { return; }
    if (saveState !== 'conflict' && saveState !== 'offline' && saveState !== 'saving') { setSaveState('dirty'); }
    if (saveState === 'conflict') { keepPending(); return; }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { store.saveNow(); }, delay);
  }

  function goOffline(state, status = 0) {
    const stored = keepPending(state);
    setSaveState('offline', status ? { status } : null);
    setOffline(true, stored);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { store.saveNow(); }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30000);
  }

  function backOnline() {
    retryDelay = 2000;
    clearTimeout(retryTimer);
    setOffline(false);
  }

  async function readJson(res) {
    try { return await res.json(); } catch { return null; }
  }

  function takeServerDoc(serverDoc) {
    const next = M.ensureDocument(M.clone(serverDoc));
    const changes = diffDocs(doc, next, { cacheAfter: true });
    if (!changes.size) { return; }
    setDoc(next, changes, 'server', '');
  }

  async function put(state, force) {
    const body = { revision, doc: state };
    if (force) { body.force = true; }
    return fetchImpl(saveUrl, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', RequestVerificationToken: antiforgery },
      body: JSON.stringify(body),
    });
  }

  function raiseConflict(info) {
    conflict = info;
    setSaveState('conflict');
    emit('conflict', {
      revision: info.revision,
      pending: !!info.pending,
      loadTheirs: () => store.loadTheirs(),
      keepMine: () => store.keepMine(),
    });
  }

  // ---- offline copy at the start ----

  function restorePending() {
    if (!storageKey || !storage || readonly) { return 'none'; }
    let pending = null;
    try { pending = JSON.parse(storage.getItem(storageKey) || 'null'); } catch { pending = null; }
    if (!pending?.doc) { return 'none'; }
    const mine = M.ensureDocument(M.clone(pending.doc));
    if (!diffDocs(doc, mine).size) { clearPending(); return 'none'; }
    if (pending.revision === revision) {
      store.replaceDoc(mine, null, t('Js.Core.Step.Restored'));
      emit('restored', { at: pending.at ?? null });
      return 'restored';
    }
    conflict = { revision, pending: mine };
    raiseConflict({ revision, pending: mine });
    return 'conflict';
  }

  // ---- window events ----

  const onOnline = () => { if (version !== savedVersion || offline) { store.saveNow(); } };
  // an open transaction (a text being typed, a colour being scrubbed) is unsaved work too: it is committed before the page may go
  const onBeforeUnload = e => {
    if (canSave() && tx) { store.commit(); }
    if (canSave() && version !== savedVersion) {
      keepPending();
      e.preventDefault();
      e.returnValue = '';
    }
  };
  const onVisibility = () => {
    if (documentTarget?.visibilityState !== 'hidden' || !canSave()) { return; }
    if (tx) { store.commit(); }
    if (version !== savedVersion) {
      keepPending();
      store.saveNow();
    }
  };
  target?.addEventListener?.('online', onOnline);
  target?.addEventListener?.('beforeunload', onBeforeUnload);
  documentTarget?.addEventListener?.('visibilitychange', onVisibility);

  // ---- operations ----

  /** The stored, top-most ids of the selection (or of the given ids). */
  const topSelection = (ids = selection) => M.topMost(doc, (ids ?? []).filter(id => isStoredNodeId(doc, id)));

  /** Where pasted nodes go: { parentId (null = page), index, intoFrame }. */
  function pasteTarget(d, payload, parentId) {
    if (parentId !== undefined && parentId !== null) {
      const p = M.findNode(d, parentId);
      if (p && Array.isArray(p.children) && p.type !== 'instance') { return { parent: p, index: p.children.length, intoFrame: !!p.type }; }
    }
    const page = M.findPage(d, pageId);
    const sources = new Set(payload.items.map(i => i.sourceId));
    const sel = selection.map(id => (M.isVirtualId(id) ? M.overrideTarget(id).instanceId : id)).filter(id => isStoredNodeId(d, id));
    if (sel.length === 1) {
      const node = M.findNode(d, sel[0]);
      if ((node.type === 'frame' || node.type === 'component') && !sources.has(node.id)) {
        return { parent: node, index: node.children.length, intoFrame: true };
      }
    }
    if (sel.length) {
      const top = M.sortByDocumentOrder(d, sel).at(-1);
      const parent = M.parentOf(d, top);
      if (parent && Array.isArray(parent.children)) {
        return { parent, index: parent.children.findIndex(n => n.id === top) + 1, intoFrame: !!parent.type };
      }
    }
    return { parent: page, index: page.children.length, intoFrame: false };
  }

  /**
   * An instance whose component is neither in the document nor pasted with it becomes a frame (from the components the clipboard
   * brought along). `carried`: the ids of the components among the pasted layers (their instances stay instances: the copies point
   * to the pasted component).
   */
  function resolveMissingComponents(d, clipDoc, node, carried) {
    if (node.type === 'instance') {
      const known = M.findNode(d, node.componentId);
      if (known?.type === 'component' || carried.has(node.componentId)) { return node; }
      const frame = L.instanceToFrame(clipDoc, node);
      frame.children = frame.children.map(c => resolveMissingComponents(d, clipDoc, c, carried));
      return frame;
    }
    if (Array.isArray(node.children)) { node.children = node.children.map(c => resolveMissingComponents(d, clipDoc, c, carried)); }
    return node;
  }

  function pasteNodes(payload, { at = null, parentId } = {}) {
    let ids = [];
    store.apply(d => {
      const target = pasteTarget(d, payload, parentId);
      const carried = new Set();
      for (const item of payload.items) { M.walk(item.node, n => { if (n.type === 'component') { carried.add(n.id); } }); }
      const clipDoc = { pages: [{ id: '#clipboard', children: [...M.clone(payload.components ?? []), ...payload.items.map(i => M.clone(i.node))] }] };
      const items = payload.items.map(item => ({
        node: resolveMissingComponents(d, clipDoc, M.clone(item.node), carried),
        matrix: Array.isArray(item.matrix) && item.matrix.length === 6 ? item.matrix : [...M.IDENTITY],
      }));
      const copies = M.cloneWithNewIds(items.map(i => i.node));
      // where they land: at a point, inside the target frame, or where they were
      const boxes = copies.map((c, i) => M.boxOfPoints(M.cornersOf(items[i].matrix, Number(c.width) || 0, Number(c.height) || 0)));
      const box = M.unionBoxes(boxes);
      let dx = 0;
      let dy = 0;
      if (at && box) {
        dx = at.x - box.x;
        dy = at.y - box.y;
      } else if (target.intoFrame && box) {
        const frameBox = M.absoluteBox(d, target.parent.id);
        if (frameBox && !M.boxesIntersect(frameBox, box)) {
          dx = frameBox.x + (frameBox.width - box.width) / 2 - box.x;
          dy = frameBox.y + (frameBox.height - box.height) / 2 - box.y;
        }
      }
      target.parent.children.splice(target.index, 0, ...copies);
      copies.forEach((c, i) => {
        const m = M.multiply(M.translation(dx, dy), items[i].matrix);
        M.placeAbsolute(d, c, m, target.parent.type ? target.parent.id : null);
      });
      ids = copies.map(c => c.id);
    }, t('Js.Core.Step.Paste'));
    if (ids.length) { store.select(ids); }
    return ids;
  }

  /**
   * Layers from another file name images of that file, which this file does not hold (the server drops such paints on the next
   * save): copies of them are made in this file first (POST …/images/import) and the paints point to the copies. A paint whose image
   * cannot be copied (offline, not the person's, the file is full) is left out, and the `notice` event says how many.
   */
  async function bringImages(payload) {
    if (payload.fileId == null || fileId == null || payload.fileId === fileId) { return payload; }
    const nodes = [...payload.items.map(i => i.node), ...(payload.components ?? [])];
    const ids = [...new Set(nodes.flatMap(n => M.imageIdsOf(n)))];
    if (!ids.length) { return payload; }
    let map = {};
    if (canSave()) {
      try {
        const res = await fetchImpl(`${saveUrl}/images/import`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', RequestVerificationToken: antiforgery },
          body: JSON.stringify({ ids }),
        });
        if (res.ok) { map = (await readJson(res))?.map ?? {}; }
      } catch { map = {}; }
    }
    let dropped = 0;
    const remap = paints => {
      if (!Array.isArray(paints)) { return paints; }
      const out = [];
      for (const p of paints) {
        if (p?.type !== 'image' || p.imageId == null) { out.push(p); continue; }
        const copy = map[String(p.imageId)];
        if (copy == null) { dropped++; continue; }
        out.push({ ...p, imageId: copy });
      }
      return out;
    };
    const fix = root => {
      const node = M.clone(root);
      M.walk(node, n => {
        if (n.fills) { n.fills = remap(n.fills); }
        if (n.strokes) { n.strokes = remap(n.strokes); }
        for (const o of Object.values(n.overrides ?? {})) {
          if (o?.fills) { o.fills = remap(o.fills); }
          if (o?.strokes) { o.strokes = remap(o.strokes); }
        }
      });
      return node;
    };
    const next = { ...payload, items: payload.items.map(i => ({ ...i, node: fix(i.node) })), components: (payload.components ?? []).map(fix), fileId };
    if (dropped) { emit('notice', { kind: 'images-dropped', count: dropped }); }
    return next;
  }

  function pasteText(text, { at = null, parentId } = {}) {
    let id = null;
    const characters = String(text).replace(/\r\n?/g, '\n').slice(0, M.LIMITS.characters);
    store.apply(d => {
      const target = pasteTarget(d, { items: [] }, parentId);
      const long = characters.length > 80 && !characters.includes('\n');
      const node = M.newNode('text', { characters, autoResize: long ? 'height' : 'width', width: long ? 400 : 0 });
      L.fitText(node);
      target.parent.children.splice(target.index, 0, node);
      let x = at?.x ?? 0;
      let y = at?.y ?? 0;
      if (!at && target.intoFrame) {
        const fb = M.absoluteBox(d, target.parent.id);
        x = fb.x + (fb.width - node.width) / 2;
        y = fb.y + (fb.height - node.height) / 2;
      }
      M.placeAbsolute(d, node, M.translation(x, y), target.parent.type ? target.parent.id : null);
      id = node.id;
    }, t('Js.Core.Step.Paste'));
    if (id) { store.select([id]); }
    return id ? [id] : [];
  }

  // ---- the public object ----

  const store = {
    get doc() { return doc; },
    get page() { return M.findPage(doc, pageId) ?? doc.pages[0]; },
    get pageId() { return pageId; },
    get selection() { return selection; },
    get selectedNodes() { return selection.map(id => M.findNode(doc, id)).filter(Boolean); },
    get tool() { return tool; },
    get toolOptions() { return toolOptions; },
    get hoverId() { return hoverId; },
    get readonly() { return readonly; },
    get fileId() { return fileId; },
    get revision() { return revision; },
    get version() { return version; },
    get dirty() { return version !== savedVersion; },
    get saveState() { return saveState; },
    get saveError() { return saveError; },
    get offline() { return offline; },
    get dragging() { return tx !== null; },
    get canUndo() { return !readonly && undoStack.length > 0; },
    get canRedo() { return !readonly && redoStack.length > 0; },
    get undoLabel() { return undoStack.at(-1)?.label ?? ''; },
    get redoLabel() { return redoStack.at(-1)?.label ?? ''; },
    get clipboard() { return internalClipboard; },

    /**
     * Listens to an event; returns the function that stops listening. Events and their payload:
     * change { kind: 'apply'|'preview'|'commit'|'cancel'|'undo'|'redo'|'replace'|'server'|'theirs', label, touched, removed, structure },
     * selection { selection }, page { pageId }, tool { tool, options }, hover { id }, save { state, error },
     * conflict { revision, pending, loadTheirs(), keepMine() }, offline { offline, stored }, restored { at }.
     */
    on(name, fn) {
      if (!listeners.has(name)) { listeners.set(name, new Set()); }
      listeners.get(name).add(fn);
      return () => listeners.get(name)?.delete(fn);
    },

    /** A node (or page) by id; virtual ids give the virtual node. */
    find(id) { return M.findNode(doc, id); },
    isSelected(id) { return selection.includes(id); },

    // ---- changes ----

    /**
     * One change that can be undone: `fn(draft)` changes a copy of the document (return false to change nothing). Settles the copy
     * (see the header), records one undo step, schedules a save. `opts.constraints: false` resizes frames without moving children.
     * Returns true when the document changed. A running drag is committed first.
     */
    apply(fn, label = '', opts = {}) {
      if (readonly) { return false; }
      if (tx) { store.commit(); }
      const draft = M.clone(doc);
      if (fn(draft) === false) { return false; }
      const changes = settle(doc, draft, opts);
      if (!changes.size) { return false; }
      // the step is recorded before the listeners hear of it: a listener that changes the document again adds its step above
      const step = { changes, label: label || t('Js.Core.Step.Edit'), selBefore: [...selection], pageBefore: pageId };
      pushUndo(step);
      changed();
      setDoc(draft, changes, 'apply', step.label);
      return true;
    },

    /** Starts a drag: previews start from the document as it is now. `opts` as for apply. */
    begin(label = '', opts = {}) {
      if (readonly) { return false; }
      if (tx) { store.commit(); }
      tx = { base: doc, label, selection: [...selection], pageId, opts, changes: new Map(), touched: new Set() };
      return true;
    },

    /**
     * During a drag: `fn(draft)` changes a copy of the document as it was at begin() (not of the last preview). Only the current
     * page is copied for `fn`: a preview must not change other pages. Settling may reach them (a changed style is copied into every
     * node that uses it, instances follow their component wherever they are): those pages are copied as well, so the document of
     * begin() is never changed. Not an undo step, not saved.
     */
    preview(fn, { scope = null } = {}) {
      if (!tx || readonly) { return false; }
      const base = tx.base;
      // `scope`: the caller changes only these nodes (and what is inside them): only they are copied, the cost follows the drag, not the page
      const basePage = base.pages.find(p => p.id === tx.pageId);
      const scoped = Array.isArray(scope) && basePage && !factsOf(basePage).components ? scopedPageCopy(base, basePage, scope) : null;
      let draft = { ...base, pages: base.pages.map(p => (p.id === tx.pageId ? (scoped ?? M.clone(p)) : p)), styles: M.clone(base.styles) };
      if (fn(draft) === false) { return false; }
      if (scoped && !M.deepEqual(base.styles, draft.styles)) {
        // not what the scope promised: the whole page after all
        draft = { ...base, pages: base.pages.map(p => (p.id === tx.pageId ? M.clone(p) : p)), styles: M.clone(base.styles) };
        if (fn(draft) === false) { return false; }
      }
      const current = draft.pages.find(p => p.id === tx.pageId);
      const stylesChanged = !M.deepEqual(base.styles, draft.styles);
      // (a scoped preview runs only on a page without components: its copies are new components that nothing shows yet)
      let componentsHere = false;
      if (current && !scoped) { M.walk(current, node => { if (node.type === 'component') { componentsHere = true; } }); }
      if (stylesChanged || componentsHere) {
        draft.pages = draft.pages.map(p => {
          if (p === current) { return p; }
          const facts = factsOf(p);
          return (stylesChanged && facts.styled) || (componentsHere && facts.instances) ? M.clone(p) : p;
        });
      }
      const changes = settle(base, draft, tx.opts);
      const info = describe(draft, changes);
      const now = flatten(draft, true);
      const touched = new Set(info.touched);
      const removed = new Set(info.removed);
      for (const id of [...tx.touched, ...(tx.removed ?? [])]) {
        if (now.has(id)) { touched.add(id); } else { removed.add(id); }
      }
      tx.changes = changes;
      tx.touched = new Set(info.touched);
      tx.removed = info.removed;
      doc = draft;
      fixPageAndSelection();
      emit('change', { kind: 'preview', label: tx.label, touched: [...touched], removed: [...removed], structure: info.structure || removed.size > 0 });
      return true;
    },

    /** Ends a drag as one undo step (nothing when nothing changed). */
    commit(label = null) {
      if (!tx) { return false; }
      const { base, selection: selBefore, pageId: pageBefore } = tx;
      const text = label || tx.label || t('Js.Core.Step.Edit');
      const changes = tx.changes;
      tx = null;
      if (!changes.size || doc === base) {
        doc = base;
        emit('change', { kind: 'commit', label: text, touched: [], removed: [], structure: false });
        return false;
      }
      const info = describe(doc, changes);
      pushUndo({ changes, label: text, selBefore, pageBefore, selAfter: [...selection], pageAfter: pageId });
      emit('change', { kind: 'commit', label: text, ...info });
      changed();
      return true;
    },

    /** Ends a drag without a change. */
    cancel() {
      if (!tx) { return false; }
      const { base, touched, removed } = tx;
      const changes = tx.changes;
      tx = null;
      doc = base;
      const back = describe(base, changes, 'b');
      fixPageAndSelection();
      emit('change', {
        kind: 'cancel', label: '', touched: [...new Set([...back.touched, ...touched])].filter(id => M.findNode(base, id)),
        removed: back.removed.concat(removed ?? []).filter(id => !M.findNode(base, id)), structure: back.structure,
      });
      return true;
    },

    undo() {
      if (!store.canUndo) { return false; }
      if (tx) { store.cancel(); }
      const step = undoStack.pop();
      step.selAfter = [...selection];   // what redo brings back
      step.pageAfter = pageId;
      redoStack.push(step);
      const next = patchDoc(doc, step.changes, 'b');
      const pageChanged = step.pageBefore !== pageId && M.findPage(next, step.pageBefore);
      if (pageChanged) { pageId = step.pageBefore; }
      selection = step.selBefore.filter(id => M.findNode(next, id));
      setDoc(next, step.changes, 'undo', step.label, 'b');
      if (pageChanged) { emit('page', { pageId }); }
      emit('selection', { selection });
      changed();
      return true;
    },

    redo() {
      if (!store.canRedo) { return false; }
      if (tx) { store.cancel(); }
      const step = redoStack.pop();
      undoStack.push(step);
      const next = patchDoc(doc, step.changes, 'a');
      const pageChanged = step.pageAfter !== pageId && M.findPage(next, step.pageAfter);
      if (pageChanged) { pageId = step.pageAfter; }
      selection = (step.selAfter ?? []).filter(id => M.findNode(next, id));
      setDoc(next, step.changes, 'redo', step.label, 'a');
      if (pageChanged) { emit('page', { pageId }); }
      emit('selection', { selection });
      changed();
      return true;
    },

    /**
     * A whole new document as one undo step (the AI, a restored version). It is laid out first. With a `revision` the server
     * already has it (no save unless the layout changed it); without one it is saved like any change.
     */
    replaceDoc(next, nextRevision = null, label = '') {
      if (tx) { store.cancel(); }
      const fresh = M.ensureDocument(M.clone(next));
      const laidOut = L.relayoutAll(fresh);
      M.invalidate(fresh);
      const changes = diffDocs(doc, fresh, { cacheAfter: true });
      const text = label || t('Js.Core.Step.Replace');
      if (changes.size) {
        if (!readonly) { pushUndo({ changes, label: text, selBefore: [...selection], pageBefore: pageId }); }
        version++;
        setDoc(fresh, changes, 'replace', text);
      }
      if (nextRevision != null) {
        revision = nextRevision;
        conflict = null;
        if (!laidOut) {
          savedVersion = version;
          clearTimeout(saveTimer);
          clearPending();
          setSaveState('saved');
          return changes.size > 0;
        }
      }
      scheduleSave();
      return changes.size > 0;
    },

    // ---- selection, page, tool, hover ----

    /**
     * Selects nodes (ids of the current page; virtual ids of instance children too). `add`: adds them (one id that is selected
     * already is removed, like Shift+click); `toggle`: switches each. Nodes of another page switch to that page.
     */
    select(ids, { add = false, toggle = false } = {}) {
      let list = (Array.isArray(ids) ? ids : [ids]).filter(id => id != null && M.findNode(doc, id)?.type);
      list = [...new Set(list)];
      if (list.length) {
        const page = M.pageOf(doc, list[0]);
        if (page && page.id !== pageId) {
          store.setPage(page.id);
          add = false;
          toggle = false;
        }
        list = list.filter(id => M.pageOf(doc, id)?.id === pageId);
      }
      let next;
      if (toggle || (add && list.length === 1 && selection.includes(list[0]))) {
        const set = new Set(selection);
        for (const id of list) { if (set.has(id)) { set.delete(id); } else { set.add(id); } }
        next = [...set];
      } else if (add) {
        next = [...new Set([...selection, ...list])];
      } else {
        next = list;
      }
      if (next.length === selection.length && next.every((id, i) => id === selection[i])) { return; }
      selection = next;
      emit('selection', { selection });
    },

    /** Shows another page (the selection is cleared). */
    setPage(id) {
      if (id === pageId || !M.findPage(doc, id)) { return false; }
      if (tx) { store.commit(); }
      pageId = id;
      emit('page', { pageId });
      if (selection.length) { selection = []; emit('selection', { selection }); }
      if (hoverId) { hoverId = null; emit('hover', { id: null }); }
      return true;
    },

    setTool(name, opts = {}) {
      tool = name;
      toolOptions = opts ?? {};
      emit('tool', { tool, options: toolOptions });
    },

    setHover(id) {
      const next = id ?? null;
      if (next === hoverId) { return; }
      hoverId = next;
      emit('hover', { id: hoverId });
    },

    // ---- pages ----

    /** Adds a page after the current one and shows it. Returns its id. */
    addPage(name = null) {
      let id = null;
      store.apply(d => {
        const page = M.newPage(name ?? t('Js.Core.Page', d.pages.length + 1));
        d.pages.splice(d.pages.findIndex(p => p.id === pageId) + 1, 0, page);
        id = page.id;
      }, t('Js.Core.Step.AddPage'));
      if (id) { store.setPage(id); }
      return id;
    },

    /** Duplicates a page (new ids; prototype links and the start frame follow). Returns the new page's id. */
    duplicatePage(id = pageId) {
      let newId = null;
      store.apply(d => {
        const page = M.findPage(d, id);
        if (!page) { return false; }
        const map = new Map();
        const children = M.cloneWithNewIds(page.children, map);
        const copy = { ...M.clone({ ...page, children: [] }), id: M.newId(), name: M.copyName(page.name), children };
        copy.startFrameId = page.startFrameId ? (map.get(page.startFrameId) ?? null) : null;
        d.pages.splice(d.pages.indexOf(page) + 1, 0, copy);
        newId = copy.id;
        return true;
      }, t('Js.Core.Step.DuplicatePage'));
      if (newId) { store.setPage(newId); }
      return newId;
    },

    /** Removes a page (never the last one). */
    removePage(id = pageId) {
      if (doc.pages.length <= 1) { return false; }
      return store.apply(d => {
        const page = M.findPage(d, id);
        if (!page || d.pages.length <= 1) { return false; }
        removeNodes(d, page.children.map(n => n.id));
        d.pages.splice(d.pages.indexOf(page), 1);
        return true;
      }, t('Js.Core.Step.DeletePage'));
    },

    /** Moves a page to another place in the list. */
    movePage(id, index) {
      return store.apply(d => {
        const from = d.pages.findIndex(p => p.id === id);
        if (from < 0) { return false; }
        const [page] = d.pages.splice(from, 1);
        d.pages.splice(M.clamp(index, 0, d.pages.length), 0, page);
        return true;
      }, t('Js.Core.Step.MovePage'));
    },

    // ---- the clipboard ----

    /** Copies the selection (system clipboard as JSON with a marker, and inside the store). Returns the JSON text or null. */
    copy(ids = selection) {
      const list = M.topMost(doc, (ids ?? []).filter(id => M.findNode(doc, id)?.type));
      if (!list.length) { return null; }
      const items = list.map(id => ({ sourceId: id, node: M.stripVirtual(M.clone(M.findNode(doc, id))), matrix: M.absoluteMatrix(doc, id) }));
      const inside = new Set();
      for (const item of items) { M.walk(item.node, n => { inside.add(n.id); }); }
      const components = new Map();
      const need = node => {
        M.walk(node, n => {
          if (n.type === 'instance' && n.componentId && !inside.has(n.componentId) && !components.has(n.componentId)) {
            const comp = M.findNode(doc, n.componentId);
            if (comp?.type === 'component') { components.set(comp.id, M.clone(comp)); need(comp); }
          }
        });
      };
      for (const item of items) { need(item.node); }
      const payload = { type: CLIPBOARD_MARKER, version: 1, fileId, items, components: [...components.values()] };
      internalClipboard = payload;
      const text = JSON.stringify(payload);
      try { clipboard?.writeText?.(text)?.catch?.(() => {}); } catch { /* the internal copy stays */ }
      return text;
    },

    /** Copies and removes the selection. */
    cut() {
      const text = store.copy();
      if (text) { store.remove(); }
      return text;
    },

    /**
     * Pastes: `text` (from a paste event) or the system clipboard, else the internal copy. MatFig nodes keep their place (or the
     * top-left goes to `at`, page coordinates), into the selected frame or next to the selection; other text becomes a text node.
     * Returns a Promise of the new ids.
     */
    async paste({ at = null, text = undefined, parentId = undefined } = {}) {
      if (readonly) { return []; }
      let raw = text;
      if (raw === undefined) {
        try { raw = await clipboard?.readText?.(); } catch { raw = null; }
      }
      let payload = parseClipboard(raw);
      if (!payload && (raw == null || raw === '')) { payload = internalClipboard; }
      if (payload?.items?.length) { return pasteNodes(await bringImages(payload), { at, parentId }); }
      if (typeof raw === 'string' && raw.trim()) { return pasteText(raw, { at, parentId }); }
      return [];
    },

    // ---- nodes ----

    /** Duplicates the selection next to itself; a repeated duplicate repeats the last offset. Returns the new ids. */
    duplicate(ids = selection) {
      const list = topSelection(ids);
      if (!list.length) { return []; }
      let offset = null;
      if (lastDuplicate && lastDuplicate.copies.length === list.length && lastDuplicate.copies.every((id, i) => id === list[i])) {
        const a = M.absoluteBox(doc, lastDuplicate.sources[0]);
        const b = M.absoluteBox(doc, lastDuplicate.copies[0]);
        if (a && b) { offset = { x: b.x - a.x, y: b.y - a.y }; }
      }
      const copies = [];
      store.apply(d => {
        for (const id of list) {
          const node = M.findNode(d, id);
          const parent = M.parentOf(d, id);
          if (!node || !parent?.children) { continue; }
          const copy = M.cloneWithNewIds(node);
          parent.children.splice(parent.children.indexOf(node) + 1, 0, copy);
          if (!M.isAutoLayout(parent)) {
            if (offset) {
              moveByAbsolute(d, copy, offset.x, offset.y);
            } else if (!parent.type && (node.type === 'frame' || node.type === 'component')) {
              // a screen goes to the right of the original, where there is room
              const others = parent.children.filter(n => n !== copy).map(M.rotatedBounds);
              let x = Number(node.x) + Number(node.width) + 80;
              for (let guard = 0; guard < 100; guard++) {
                const box = { x, y: Number(node.y), width: Number(node.width), height: Number(node.height) };
                const hit = others.find(o => M.boxesIntersect(o, box));
                if (!hit) { break; }
                x = hit.x + hit.width + 80;
              }
              copy.x = M.round(x);
            } else {
              moveByAbsolute(d, copy, 10, 10);
            }
          }
          copies.push(copy.id);
        }
      }, t('Js.Core.Step.Duplicate'));
      if (copies.length) {
        lastDuplicate = { sources: list, copies };
        store.select(copies);
      }
      return copies;
    },

    /** Removes nodes (the selection by default; virtual ids are skipped). Instances of a removed component become frames. */
    remove(ids = selection) {
      const list = topSelection(ids);
      if (!list.length) { return false; }
      return store.apply(d => removeNodes(d, list).length > 0, t('Js.Core.Step.Delete'));
    },

    /** Groups the selection (at the place of the topmost node). Returns the group's id. */
    group(ids = selection) {
      const list = topSelection(ids);
      if (!list.length) { return null; }
      let groupId = null;
      store.apply(d => {
        const g = wrapNodes(d, list, M.newNode('group', { name: M.nextName(d, M.typeName('group')) }));
        if (!g) { return false; }
        groupId = g.id;
        return true;
      }, t('Js.Core.Step.Group'));
      if (groupId) { store.select([groupId]); }
      return groupId;
    },

    /** Ungroups the selected groups (frames too): their children take their place. */
    ungroup(ids = selection) {
      const list = topSelection(ids).filter(id => ['group', 'frame'].includes(M.findNode(doc, id)?.type));
      if (!list.length) { return []; }
      const freed = [];
      store.apply(d => {
        for (const id of list) {
          const g = M.findNode(d, id);
          const parent = M.parentOf(d, id);
          if (!g || !parent?.children || !g.children?.length) {
            if (g && parent?.children && !g.children?.length) { parent.children.splice(parent.children.indexOf(g), 1); }
            continue;
          }
          const kids = [...g.children];
          const mats = kids.map(k => M.absoluteMatrix(d, k.id));
          parent.children.splice(parent.children.indexOf(g), 1, ...kids);
          kids.forEach((k, i) => { M.placeAbsolute(d, k, mats[i], parent.type ? parent.id : null); });
          freed.push(...kids.map(k => k.id));
        }
      }, t('Js.Core.Step.Ungroup'));
      if (freed.length) { store.select(freed); }
      return freed;
    },

    /** Wraps the selection into a new frame (Ctrl+Alt+G). Returns its id. */
    frameSelection(ids = selection) {
      const list = topSelection(ids);
      if (!list.length) { return null; }
      let frameId = null;
      store.apply(d => {
        const f = wrapNodes(d, list, M.newNode('frame', { name: M.nextName(d, M.typeName('frame')) }));
        if (!f) { return false; }
        frameId = f.id;
        return true;
      }, t('Js.Core.Step.FrameSelection'));
      if (frameId) { store.select([frameId]); }
      return frameId;
    },

    /** Makes a component of the selection: a selected frame becomes one, anything else is wrapped. Returns its id. */
    createComponent(ids = selection) {
      const list = topSelection(ids);
      if (!list.length) { return null; }
      let compId = null;
      store.apply(d => {
        const single = list.length === 1 ? M.findNode(d, list[0]) : null;
        if (single?.type === 'component') { compId = single.id; return false; }
        if (single?.type === 'frame') {
          single.type = 'component';
          delete single.grid;
          compId = single.id;
          return true;
        }
        const name = single ? single.name : M.nextName(d, M.typeName('component'));
        const c = wrapNodes(d, list, M.newNode('component', { name, fills: [], clipContent: false }));
        if (!c) { return false; }
        compId = c.id;
        return true;
      }, t('Js.Core.Step.CreateComponent'));
      if (compId) { store.select([compId]); }
      return compId;
    },

    /** Turns instances into frames with their content (the selected instances by default). */
    detachInstance(id = null) {
      const list = (id ? [id] : selection).filter(x => isStoredNodeId(doc, x) && M.findNode(doc, x).type === 'instance');
      if (!list.length) { return false; }
      return store.apply(d => {
        for (const x of list) {
          const inst = M.findNode(d, x);
          const parent = M.parentOf(d, x);
          const at = parent?.children?.indexOf(inst) ?? -1;
          if (at >= 0) { parent.children[at] = L.instanceToFrame(d, inst); }
        }
      }, t('Js.Core.Step.Detach'));
    },

    /**
     * Auto layout (Shift+A): a selected frame without it gets it (direction, gap, padding and order read from its children);
     * anything else is wrapped into a new hugging auto layout frame. Returns the frame's id.
     */
    addAutoLayout(ids = selection) {
      const list = topSelection(ids);
      if (!list.length) { return null; }
      let frameId = null;
      store.apply(d => {
        const single = list.length === 1 ? M.findNode(d, list[0]) : null;
        if ((single?.type === 'frame' || single?.type === 'component') && !M.isAutoLayout(single)) {
          const kids = single.children.filter(c => c.visible !== false);
          if (!kids.length) {
            single.layout = { ...M.clone(M.DEFAULT_LAYOUT), mode: 'vertical', padding: [16, 16, 16, 16], gap: 8 };
          } else {
            const guess = L.inferAutoLayout(kids);
            const box = M.unionBoxes(kids.map(M.rotatedBounds));
            const padding = [box.y, single.width - box.x - box.width, single.height - box.y - box.height, box.x].map(v => Math.max(0, M.round(v, 0)));
            const hidden = single.children.filter(c => c.visible === false);
            single.children = [...guess.order, ...hidden];
            single.layout = { ...M.clone(M.DEFAULT_LAYOUT), mode: guess.mode, gap: guess.gap, padding, crossAlign: guess.crossAlign };
            single.sizing = { horizontal: 'hug', vertical: 'hug' };
          }
          frameId = single.id;
          return true;
        }
        const nodes = list.map(id => M.findNode(d, id));
        const guess = L.inferAutoLayout(nodes);
        const frame = M.newNode('frame', {
          name: M.nextName(d, M.typeName('frame')), fills: [], clipContent: false,
          layout: { mode: guess.mode, gap: guess.gap, crossAlign: guess.crossAlign },
          sizing: { horizontal: 'hug', vertical: 'hug' },
        });
        const ordered = guess.order.map(n => n.id);
        if (!wrapNodes(d, M.sortByDocumentOrder(d, list), frame)) { return false; }
        frame.children = ordered.map(id => frame.children.find(c => c.id === id)).filter(Boolean);
        frameId = frame.id;
        return true;
      }, t('Js.Core.Step.AutoLayout'));
      if (frameId) { store.select([frameId]); }
      return frameId;
    },

    /** Aligns the selection to its box (one node: to its parent frame). */
    align(where, ids = selection) {
      const list = topSelection(ids).filter(id => !M.isAutoLayout(M.parentOf(doc, id)));
      if (!list.length) { return false; }
      // layers of one parent are aligned in its own coordinates (a rotated frame: along its edges); layers of several parents on the page
      const parents = new Set(list.map(id => M.parentOf(doc, id)));
      const local = parents.size === 1;
      const parent = [...parents][0];
      let targetBox;
      if (list.length === 1) {
        if (!parent?.type) { return false; }
        targetBox = { x: 0, y: 0, width: Number(parent.width) || 0, height: Number(parent.height) || 0 };
      } else {
        targetBox = local ? M.unionBoxes(list.map(id => M.rotatedBounds(M.findNode(doc, id)))) : M.selectionBox(doc, list);
      }
      const boxes = list.map(id => (local ? M.rotatedBounds(M.findNode(doc, id)) : M.absoluteBox(doc, id)));
      return store.apply(d => {
        list.forEach((id, i) => {
          const b = boxes[i];
          let dx = 0;
          let dy = 0;
          switch (where) {
            case 'left': dx = targetBox.x - b.x; break;
            case 'center': dx = targetBox.x + targetBox.width / 2 - (b.x + b.width / 2); break;
            case 'right': dx = targetBox.x + targetBox.width - (b.x + b.width); break;
            case 'top': dy = targetBox.y - b.y; break;
            case 'middle': dy = targetBox.y + targetBox.height / 2 - (b.y + b.height / 2); break;
            case 'bottom': dy = targetBox.y + targetBox.height - (b.y + b.height); break;
            default: break;
          }
          if (dx || dy) { moveBy(d, M.findNode(d, id), dx, dy, local); }
        });
      }, t('Js.Core.Step.Align'));
    },

    /** Distributes three or more nodes with equal gaps ('horizontal' | 'vertical'). */
    distribute(axis, ids = selection) {
      const list = topSelection(ids).filter(id => !M.isAutoLayout(M.parentOf(doc, id)));
      if (list.length < 3) { return false; }
      const h = axis !== 'vertical';
      const local = new Set(list.map(id => M.parentOf(doc, id))).size === 1;
      const items = list.map(id => ({ id, b: local ? M.rotatedBounds(M.findNode(doc, id)) : M.absoluteBox(doc, id) }))
        .map(x => ({ ...x, start: h ? x.b.x : x.b.y, size: h ? x.b.width : x.b.height }))
        .sort((a, b) => a.start - b.start);
      const first = items[0];
      const last = items.at(-1);
      const span = last.start + last.size - first.start;
      const total = items.reduce((s, x) => s + x.size, 0);
      const gap = (span - total) / (items.length - 1);
      return store.apply(d => {
        let cursor = first.start + first.size + gap;
        for (const x of items.slice(1, -1)) {
          const delta = cursor - x.start;
          if (Math.abs(delta) > 0.001) { moveBy(d, M.findNode(d, x.id), h ? delta : 0, h ? 0 : delta, local); }
          cursor += x.size + gap;
        }
      }, t('Js.Core.Step.Distribute'));
    },

    /** Changes the order inside the parent: 'front' | 'back' | 'forward' | 'backward' (one id, a list, or the selection). */
    reorder(idOrIds = null, where = 'front') {
      const list = (idOrIds == null ? selection : (Array.isArray(idOrIds) ? idOrIds : [idOrIds])).filter(id => isStoredNodeId(doc, id));
      if (!list.length) { return false; }
      return store.apply(d => {
        const byParent = new Map();
        for (const id of list) {
          const parent = M.parentOf(d, id);
          if (!parent?.children) { continue; }
          if (!byParent.has(parent)) { byParent.set(parent, new Set()); }
          byParent.get(parent).add(id);
        }
        for (const [parent, ids] of byParent) {
          const kids = parent.children;
          const chosen = kids.filter(k => ids.has(k.id));
          const rest = kids.filter(k => !ids.has(k.id));
          if (where === 'front') { parent.children = [...rest, ...chosen]; }
          else if (where === 'back') { parent.children = [...chosen, ...rest]; }
          else if (where === 'forward') {
            for (let i = kids.length - 2; i >= 0; i--) {
              if (ids.has(kids[i].id) && !ids.has(kids[i + 1].id)) { [kids[i], kids[i + 1]] = [kids[i + 1], kids[i]]; }
            }
          } else if (where === 'backward') {
            for (let i = 1; i < kids.length; i++) {
              if (ids.has(kids[i].id) && !ids.has(kids[i - 1].id)) { [kids[i], kids[i - 1]] = [kids[i - 1], kids[i]]; }
            }
          }
        }
      }, t('Js.Core.Step.Reorder'));
    },

    /**
     * Moves nodes into another parent (a frame, group, component, a page; null = the current page) at `index` of its children as
     * they are now (null = on top), keeping where they are on screen (an auto layout parent places them itself).
     */
    move(ids, parentId = null, index = null) {
      const list = topSelection(Array.isArray(ids) ? ids : [ids]);
      if (!list.length) { return false; }
      return store.apply(d => {
        const target = parentId == null ? M.findPage(d, pageId) : M.findNode(d, parentId);
        if (!target || M.isVirtualId(parentId) || !Array.isArray(target.children) || target.type === 'instance') { return false; }
        for (const id of list) {
          if (target.type && M.isAncestor(d, id, target.id)) { return false; }
        }
        // an instance must not end up inside its own component
        const enclosing = target.type ? M.pathTo(d, target.id).filter(n => n.type === 'component').map(n => n.id) : [];
        for (const id of list) {
          let cycle = false;
          M.walk(M.findNode(d, id), n => { if (n.type === 'instance' && enclosing.includes(n.componentId)) { cycle = true; } });
          if (cycle) { return false; }
        }
        const nodes = list.map(id => M.findNode(d, id));
        const mats = list.map(id => M.absoluteMatrix(d, id));
        let at = index == null ? target.children.length : M.clamp(Math.round(index), 0, target.children.length);
        for (const n of nodes) {
          const p = M.parentOf(d, n.id);
          const i = p.children.indexOf(n);
          if (p === target && i < at) { at--; }
          p.children.splice(i, 1);
        }
        target.children.splice(at, 0, ...nodes);
        nodes.forEach((n, i) => { M.placeAbsolute(d, n, mats[i], target.type ? target.id : null); });
        return true;
      }, t('Js.Core.Step.Move'));
    },

    // ---- saving ----

    /** Saves now (after the running save) and resolves true when the server has the document. */
    async saveNow({ force = false } = {}) {
      if (!canSave()) { return true; }
      clearTimeout(saveTimer);
      while (inflight) { await inflight; }
      if (saveState === 'conflict' && !force) { return false; }
      if (version === savedVersion && !force) {
        if (saveState !== 'saved') { setSaveState('saved'); }
        return true;
      }
      // during a transaction the document is a preview that may still be cancelled: what is saved is the state it started from
      // (the transaction's own change comes with the next save, after its commit)
      const v = version;
      const state = tx ? tx.base : doc;
      if (globalThis.navigator && globalThis.navigator.onLine === false) {
        goOffline(state);
        return false;
      }
      setSaveState('saving');
      inflight = (async () => {
        let res;
        try {
          res = await put(state, force);
        } catch {
          goOffline(state);
          return false;
        }
        if (res.ok) {
          const data = (await readJson(res)) ?? {};
          if (data.revision != null) { revision = data.revision; }
          savedVersion = v;
          conflict = null;
          clearPending();
          backOnline();
          // the checked document of the server replaces this one only when nothing happened since (no change, no open transaction)
          if (data.doc && version === v && !tx) {
            takeServerDoc(data.doc);
            savedVersion = version;
          }
          setSaveState(version === savedVersion ? 'saved' : 'dirty');
          return true;
        }
        const data = await readJson(res);
        if (res.status === 409) {
          keepPending(state);
          backOnline();
          raiseConflict({ revision: data?.revision ?? null });
          return false;
        }
        if (res.status >= 500 || res.status === 408 || res.status === 429) {
          goOffline(state, res.status);
          return false;
        }
        keepPending(state);
        backOnline();
        setSaveState('error', { status: res.status, message: data?.error ?? data?.title ?? '' });
        return false;
      })();
      let ok = false;
      try { ok = await inflight; } finally { inflight = null; }
      if (ok && version !== savedVersion) { scheduleSave(); }
      return ok;
    },

    /** A conflict: the newest saved document replaces this one (no undo across it). */
    async loadTheirs() {
      if (!conflict) { return false; }
      if (conflict.pending) {
        // the copy kept offline is dropped, the document of the page is the server's – plus what was changed on the page since it
        // opened (kept only on the device while the conflict was open): that is saved now
        conflict = null;
        clearPending();
        if (version === savedVersion) {
          setSaveState('saved');
        } else {
          setSaveState('dirty');
          scheduleSave(0);
        }
        return true;
      }
      let res;
      try {
        res = await fetchImpl(saveUrl, { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } });
      } catch {
        return false;
      }
      if (!res.ok) { return false; }
      const data = (await readJson(res)) ?? {};
      if (!data.doc) { return false; }
      if (tx) { store.cancel(); }
      const next = M.ensureDocument(M.clone(data.doc));
      const changes = diffDocs(doc, next, { cacheAfter: true });
      undoStack.length = 0;
      redoStack.length = 0;
      revision = data.revision ?? revision;
      conflict = null;
      setDoc(next, changes, 'theirs', '');
      version++;
      savedVersion = version;
      clearPending();
      setSaveState('saved');
      return true;
    },

    /** A conflict: this document overwrites the server's (PUT with force). */
    async keepMine() {
      if (!conflict) { return false; }
      const pending = conflict.pending;
      if (pending) {
        conflict = null;
        setSaveState('dirty');
        store.replaceDoc(pending, null, t('Js.Core.Step.Restored'));
      }
      conflict = null;
      setSaveState('dirty');
      return store.saveNow({ force: true });
    },

    /** Offers the copy kept on this device while offline (called once by itself after creation unless restore: false). */
    restorePending,

    /** Stops listening to the window and the timers. */
    destroy() {
      clearTimeout(saveTimer);
      clearTimeout(retryTimer);
      target?.removeEventListener?.('online', onOnline);
      target?.removeEventListener?.('beforeunload', onBeforeUnload);
      documentTarget?.removeEventListener?.('visibilitychange', onVisibility);
      listeners.clear();
    },
  };

  if (restore && storageKey && storage && !readonly) {
    setTimeout(() => { restorePending(); }, 0);
  }
  return store;
}
