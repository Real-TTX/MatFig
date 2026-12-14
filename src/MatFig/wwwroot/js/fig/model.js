// The design document (docs/FIG-FORMAT.md): the format and its defaults, the node factories, the tree (lookups, paths, absolute
// boxes and matrices), cloning with new ids, groups, paints and colours, path data, polygons and stars, text styles, linked styles
// and the frame presets. Pure functions without the DOM: the editor, the viewer, the exports and the node tests share them.
//
// Coordinates: x to the right, y downwards; a node's x/y is its top-left relative to its parent's top-left (top level: the page);
// rotation in degrees, positive = clockwise (as SVG and CSS), around the node's centre.
// Ids of virtual nodes (the children an instance shows, layout.js resolveInstance) are "<instanceId>/<id inside the component>",
// nested instances add another "/<id>". The tree helpers accept them (read-only: they never exist in the stored document).
import { t } from './texts.js';
import { resolveInstanceTree } from './layout.js';   // circular on purpose: only used inside functions

// ---- the format --------------------------------------------------------------------------------------------------------------------

export const FORMAT_VERSION = 1;
export const NODE_TYPES = Object.freeze(['frame', 'group', 'rect', 'ellipse', 'line', 'polygon', 'star', 'path', 'text', 'component', 'instance']);
export const CONTAINER_TYPES = Object.freeze(['frame', 'group', 'component', 'instance']);
export const SHAPE_TYPES = Object.freeze(['rect', 'ellipse', 'line', 'polygon', 'star', 'path']);
export const RADIUS_TYPES = Object.freeze(['rect', 'frame', 'component', 'instance']);
export const BLEND_MODES = Object.freeze(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten']);
export const STROKE_ALIGNS = Object.freeze(['inside', 'center', 'outside']);
export const PAINT_TYPES = Object.freeze(['solid', 'linear', 'radial', 'image']);
export const SCALE_MODES = Object.freeze(['fill', 'fit', 'tile', 'stretch']);
export const EFFECT_TYPES = Object.freeze(['dropShadow', 'innerShadow', 'layerBlur', 'backgroundBlur']);
export const CONSTRAINTS_HORIZONTAL = Object.freeze(['left', 'right', 'center', 'stretch', 'scale']);
export const CONSTRAINTS_VERTICAL = Object.freeze(['top', 'bottom', 'center', 'stretch', 'scale']);
export const SIZING_MODES = Object.freeze(['fixed', 'hug', 'fill']);
export const LAYOUT_MODES = Object.freeze(['none', 'horizontal', 'vertical']);
export const LAYOUT_ALIGNS = Object.freeze(['start', 'center', 'end', 'space-between']);
export const LAYOUT_CROSS_ALIGNS = Object.freeze(['start', 'center', 'end', 'stretch']);
export const GRID_TYPES = Object.freeze(['columns', 'rows', 'grid']);
export const LINE_CAPS = Object.freeze(['none', 'arrow', 'circle']);
export const TEXT_ALIGNS = Object.freeze(['left', 'center', 'right', 'justify']);
export const TEXT_DECORATIONS = Object.freeze(['none', 'underline', 'strike']);
export const TEXT_CASES = Object.freeze(['none', 'upper', 'lower', 'title']);
export const TEXT_AUTO_RESIZE = Object.freeze(['none', 'height', 'width']);
export const TEXT_VERTICAL_ALIGNS = Object.freeze(['top', 'center', 'bottom']);
export const FONT_FAMILIES = Object.freeze(['Inter', 'system-ui', 'Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana', 'Roboto', 'Segoe UI']);
export const FONT_WEIGHTS = Object.freeze([100, 200, 300, 400, 500, 600, 700, 800, 900]);
export const TRIGGERS = Object.freeze(['click', 'hover', 'afterDelay']);
export const ACTIONS = Object.freeze(['navigate', 'back', 'overlay', 'close', 'url']);
export const TRANSITIONS = Object.freeze(['instant', 'dissolve', 'slideLeft', 'slideRight', 'slideUp', 'slideDown', 'push']);
export const EXPORT_FORMATS = Object.freeze(['png', 'jpg', 'svg']);
export const OVERRIDE_FIELDS = Object.freeze(['characters', 'fills', 'strokes', 'visible', 'text', 'opacity']);
export const LIMITS = Object.freeze({
  pages: 50, nodes: 30000, depth: 64, json: 16 * 1024 * 1024, coordinate: 1e6, size: 1e6, rotation: 360, strokeWidth: 1000, gap: 10000,
  stops: 16, dash: 8, name: 200, characters: 100000, path: 200000, sides: 60, fontSize: 1000, blur: 1000, duration: 5000,
});

export const DEFAULT_PAGE_BACKGROUND = '#f5f5f5';
export const DEFAULT_SHAPE_FILL = '#d9d9d9';
export const DEFAULT_TEXT_STYLE = Object.freeze({
  fontFamily: 'Inter', fontSize: 16, fontWeight: 400, italic: false, lineHeight: null, letterSpacing: 0,
  align: 'left', decoration: 'none', case: 'none',
});
export const DEFAULT_LAYOUT = Object.freeze({ mode: 'none', gap: 0, padding: Object.freeze([0, 0, 0, 0]), align: 'start', crossAlign: 'start', wrap: false });

// ---- small helpers -----------------------------------------------------------------------------------------------------------------

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Rounds to `digits` decimals (default 2) and never returns -0: stored coordinates stay short and stable. */
export function round(v, digits = 2) {
  if (!Number.isFinite(v)) { return 0; }
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;
}

/** A deep copy of plain JSON data (objects, arrays, primitives; several times faster than structuredClone for documents). */
export function clone(value) {
  if (value === null || typeof value !== 'object') { return value; }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) { out[i] = clone(value[i]); }
    return out;
  }
  const out = {};
  for (const key of Object.keys(value)) { out[key] = clone(value[key]); }
  return out;
}

/** Deep equality of plain JSON data (objects, arrays, numbers, strings, booleans, null). */
export function deepEqual(a, b) {
  if (a === b) { return true; }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) { return false; }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) { return false; }
    for (let i = 0; i < a.length; i++) { if (!deepEqual(a[i], b[i])) { return false; } }
    return true;
  }
  if (Array.isArray(b)) { return false; }
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) { return false; }
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) { return false; }
  }
  return true;
}

// ---- ids ---------------------------------------------------------------------------------------------------------------------------

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
export const VIRTUAL_SEPARATOR = '/';

/** A new id: 12 characters of [0-9a-zA-Z] (≈ 71 bits, unique in practice within and across documents). */
export function newId(length = 12) {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) { bytes[i] = Math.floor(Math.random() * 256); }
  }
  let id = '';
  for (const b of bytes) { id += ID_ALPHABET[b % 62]; }
  return id;
}

export const isValidId = id => typeof id === 'string' && ID_PATTERN.test(id);

/** True for the id of a virtual node (inside an instance): "<instanceId>/<id>". */
export const isVirtualId = id => typeof id === 'string' && id.includes(VIRTUAL_SEPARATOR);

/** Where an override for a virtual node is stored: { instanceId (the stored instance), key (the path inside it) } or null. */
export function overrideTarget(id) {
  if (!isVirtualId(id)) { return null; }
  const at = id.indexOf(VIRTUAL_SEPARATOR);
  return { instanceId: id.slice(0, at), key: id.slice(at + 1) };
}

// ---- names -------------------------------------------------------------------------------------------------------------------------

const TYPE_NAMES = {
  frame: 'Js.Core.Node.Frame',
  group: 'Js.Core.Node.Group',
  rect: 'Js.Core.Node.Rectangle',
  ellipse: 'Js.Core.Node.Ellipse',
  line: 'Js.Core.Node.Line',
  polygon: 'Js.Core.Node.Polygon',
  star: 'Js.Core.Node.Star',
  path: 'Js.Core.Node.Vector',
  text: 'Js.Core.Node.Text',
  component: 'Js.Core.Node.Component',
  instance: 'Js.Core.Node.Instance',
};

/** The display name of a node type ("Rectangle"); a line with an arrow end is an "Arrow". */
export function typeName(type, node = null) {
  if (type === 'line' && (node?.endCap === 'arrow' || node?.startCap === 'arrow')) { return t('Js.Core.Node.Arrow'); }
  return t(TYPE_NAMES[type] ?? 'Js.Core.Node.Layer');
}

/** The next free numbered name in the document: nextName(doc, 'Rectangle') → "Rectangle 3". */
export function nextName(doc, base) {
  const prefix = `${base} `;
  let max = 0;
  const scan = node => {
    if (typeof node.name === 'string' && node.name.startsWith(prefix)) {
      const n = Number(node.name.slice(prefix.length));
      if (Number.isInteger(n) && n > max) { max = n; }
    }
  };
  for (const page of doc?.pages ?? []) { scan(page); walk(page, scan); }
  return `${prefix}${max + 1}`;
}

/** "Name copy" for a duplicated page or node name. */
export const copyName = name => t('Js.Core.Copy', name);

// ---- factories ---------------------------------------------------------------------------------------------------------------------

/** A solid paint. */
export function solid(color = '#000000', opacity = 1) {
  return { type: 'solid', color: normalizeHex(color) ?? '#000000', opacity: clamp(Number(opacity) || 0, 0, 1), visible: true };
}

/** A new paint of a type; `from` (a paint) gives the colour of a gradient or keeps the colour when switching types. */
export function newPaint(type = 'solid', from = null) {
  const base = from?.type === 'solid' ? from.color : (from?.stops?.[0]?.color ?? null);
  switch (type) {
    case 'linear':
    case 'radial': {
      const stops = from?.stops?.length >= 2
        ? clone(from.stops)
        : [{ pos: 0, color: base ?? '#000000', opacity: 1 }, { pos: 1, color: base ?? '#ffffff', opacity: base ? 0 : 1 }];
      return { type, angle: from?.angle ?? 180, stops, opacity: from?.opacity ?? 1, visible: true };
    }
    case 'image':
      return { type: 'image', imageId: from?.imageId ?? null, scaleMode: from?.scaleMode ?? 'fill', opacity: from?.opacity ?? 1, visible: true };
    default:
      return solid(base ?? DEFAULT_SHAPE_FILL, from?.opacity ?? 1);
  }
}

/** A new effect with the defaults of the design tools (25 % black, 0/4, blur 4). */
export function newEffect(type = 'dropShadow') {
  const blur = type === 'layerBlur' || type === 'backgroundBlur' ? 8 : 4;
  return { type, color: '#000000', opacity: 0.25, x: 0, y: type === 'dropShadow' || type === 'innerShadow' ? 4 : 0, blur, spread: 0, visible: true };
}

/** A new prototype interaction. */
export function newInteraction(props = {}) {
  return { trigger: 'click', delay: 0, action: 'navigate', targetId: null, url: '', transition: 'instant', duration: 300, ...props };
}

/** A new export setting. */
export const newExport = (props = {}) => ({ format: 'png', scale: 1, suffix: '', ...props });

/** A new layout grid. */
export function newGrid(type = 'columns') {
  if (type === 'grid') { return { type, count: 0, gutter: 0, margin: 0, size: 8, color: '#ff0000', opacity: 0.1 }; }
  return { type, count: type === 'rows' ? 6 : 12, gutter: 20, margin: type === 'rows' ? 0 : 20, size: 0, color: '#ff0000', opacity: 0.1 };
}

/** A new page. */
export function newPage(name = null, props = {}) {
  return { id: newId(), name: name ?? t('Js.Core.Page', 1), background: DEFAULT_PAGE_BACKGROUND, children: [], startFrameId: null, ...props };
}

/** A new, empty document with one page. */
export function newDocument({ pageName = null } = {}) {
  return { version: FORMAT_VERSION, pages: [newPage(pageName)], styles: { colors: [], texts: [], effects: [] } };
}

const OBJECT_FIELDS = ['text', 'layout', 'constraints', 'sizing', 'prototype', 'path', 'overrides'];

/**
 * A new node of a type with every field of the format at its default, then `props` on top (deep copies; the object fields text,
 * layout, constraints, sizing, prototype and path are merged with their defaults, so `{ text: { fontSize: 24 } }` is enough).
 */
export function newNode(type, props = {}) {
  if (!NODE_TYPES.includes(type)) { throw new Error(`Unknown node type: ${type}`); }
  const node = {
    id: newId(), type, name: typeName(type, props),
    x: 0, y: 0, width: 100, height: 100, rotation: 0,
    visible: true, locked: false, opacity: 1, blendMode: 'normal',
    fills: [], strokes: [], strokeWidth: 1, strokeAlign: 'inside', strokeDash: [], effects: [],
    fillStyleId: null, strokeStyleId: null, textStyleId: null, effectStyleId: null,
    constraints: { horizontal: 'left', vertical: 'top' },
    sizing: { horizontal: 'fixed', vertical: 'fixed' },
    prototype: { interactions: [] },
    exports: [],
  };
  switch (type) {
    case 'frame':
    case 'component':
      Object.assign(node, {
        fills: type === 'frame' ? [solid('#ffffff')] : [], cornerRadius: 0, clipContent: type === 'frame',
        layout: clone(DEFAULT_LAYOUT), children: [],
      });
      if (type === 'frame') { node.grid = []; }
      break;
    case 'group':
      Object.assign(node, { children: [] });
      break;
    case 'rect':
      Object.assign(node, { fills: [solid(DEFAULT_SHAPE_FILL)], cornerRadius: 0 });
      break;
    case 'ellipse':
      Object.assign(node, { fills: [solid(DEFAULT_SHAPE_FILL)] });
      break;
    case 'polygon':
      Object.assign(node, { fills: [solid(DEFAULT_SHAPE_FILL)], sides: 3 });
      break;
    case 'star':
      Object.assign(node, { fills: [solid(DEFAULT_SHAPE_FILL)], points: 5, innerRatio: 0.382 });
      break;
    case 'line':
      Object.assign(node, { height: 0, strokes: [solid('#000000')], strokeAlign: 'center', startCap: 'none', endCap: 'none' });
      break;
    case 'path':
      Object.assign(node, { strokes: [solid('#000000')], strokeAlign: 'center', path: { d: '', w: 100, h: 100 } });
      break;
    case 'text':
      Object.assign(node, {
        width: 0, height: 0, fills: [solid('#000000')], characters: '', text: { ...DEFAULT_TEXT_STYLE },
        autoResize: 'width', verticalAlign: 'top', sizing: { horizontal: 'hug', vertical: 'hug' },
      });
      break;
    case 'instance':
      Object.assign(node, { componentId: null, overrides: {}, cornerRadius: 0, clipContent: true });
      break;
    default:
      break;
  }
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || key === 'type') { continue; }
    if (OBJECT_FIELDS.includes(key) && value && typeof value === 'object' && !Array.isArray(value) && node[key] && typeof node[key] === 'object') {
      node[key] = { ...node[key], ...clone(value) };
    } else {
      node[key] = clone(value);
    }
  }
  if (type === 'text') { node.sizing = textSizing(node); }
  if (type === 'line') { node.height = 0; }
  return node;
}

/** The sizing a text node shows for its autoResize (fill stays where it is). */
export function textSizing(node) {
  const s = node.sizing ?? {};
  const mode = node.autoResize ?? 'none';
  return {
    horizontal: s.horizontal === 'fill' ? 'fill' : (mode === 'width' ? 'hug' : 'fixed'),
    vertical: s.vertical === 'fill' ? 'fill' : (mode !== 'none' ? 'hug' : 'fixed'),
  };
}

/** The visual fields an instance takes from its component (its own copy; overridable on the instance node). */
export const INSTANCE_ROOT_FIELDS = Object.freeze([
  'fills', 'strokes', 'strokeWidth', 'strokeAlign', 'strokeDash', 'cornerRadius', 'effects', 'opacity', 'blendMode', 'clipContent',
  'fillStyleId', 'strokeStyleId', 'effectStyleId', 'exports',
]);

/** A new instance of a component: its size, sizing and look, at props.x/y. */
export function newInstance(component, props = {}) {
  const node = newNode('instance', { name: component.name, width: component.width, height: component.height, sizing: clone(component.sizing) });
  for (const field of INSTANCE_ROOT_FIELDS) {
    if (component[field] !== undefined) { node[field] = clone(component[field]); }
  }
  node.componentId = component.id;
  node.overrides = {};
  for (const [key, value] of Object.entries(props)) { if (value !== undefined) { node[key] = clone(value); } }
  return node;
}

/** A new style: kind 'colors' (value = a paint), 'texts' (a text style) or 'effects' (a list of effects). */
export function newStyle(kind, name, value) {
  const style = { id: newId(), name: String(name ?? '').slice(0, LIMITS.name) };
  if (kind === 'colors') { style.paint = clone(value) ?? solid('#000000'); }
  else if (kind === 'texts') { style.text = { ...DEFAULT_TEXT_STYLE, ...clone(value) }; }
  else if (kind === 'effects') { style.effects = clone(value) ?? []; }
  else { throw new Error(`Unknown style kind: ${kind}`); }
  return style;
}

/**
 * The document with every top-level part present (an old or partial document never breaks a view): version, at least one page,
 * pages with children/background/startFrameId, styles with the three lists. Changes the object in place and returns it.
 */
export function ensureDocument(doc) {
  const d = doc && typeof doc === 'object' ? doc : {};
  d.version = FORMAT_VERSION;
  if (!Array.isArray(d.pages)) { d.pages = []; }
  d.pages = d.pages.filter(p => p && typeof p === 'object');
  if (!d.pages.length) { d.pages.push(newPage()); }
  for (const page of d.pages) {
    if (!page.id) { page.id = newId(); }
    if (typeof page.name !== 'string') { page.name = ''; }
    if (!Array.isArray(page.children)) { page.children = []; }
    if (!page.background) { page.background = DEFAULT_PAGE_BACKGROUND; }
    if (page.startFrameId === undefined) { page.startFrameId = null; }
  }
  if (!d.styles || typeof d.styles !== 'object') { d.styles = {}; }
  for (const kind of ['colors', 'texts', 'effects']) {
    if (!Array.isArray(d.styles[kind])) { d.styles[kind] = []; }
  }
  return d;
}

// ---- kinds of nodes ----------------------------------------------------------------------------------------------------------------

export const isContainer = node => !!node && CONTAINER_TYPES.includes(node.type);
/** A node that holds stored children (an instance shows its component's instead). */
export const hasChildren = node => !!node && Array.isArray(node.children);
export const isAutoLayout = node => !!node && (node.type === 'frame' || node.type === 'component') && !!node.layout && (node.layout.mode === 'horizontal' || node.layout.mode === 'vertical');
export const isFrameLike = node => !!node && (node.type === 'frame' || node.type === 'component' || node.type === 'instance');
export const canHaveRadius = node => !!node && RADIUS_TYPES.includes(node.type);
export const isPage = obj => !!obj && !obj.type && Array.isArray(obj.children);

// ---- the tree ----------------------------------------------------------------------------------------------------------------------

/**
 * Visits nodes depth-first in document order (bottom to top): walk(docOrPageOrNodeOrList, (node, parent, depth) => {}).
 * A document visits the nodes of every page (parent of a top-level node = its page); return false to skip a node's children.
 * Instances are not entered (their children are virtual, see layout.js resolveInstance).
 */
export function walk(root, visit) {
  const visitList = (list, parent, depth) => {
    if (!Array.isArray(list)) { return; }
    for (const node of list) {
      if (!node || typeof node !== 'object') { continue; }
      if (visit(node, parent, depth) !== false && Array.isArray(node.children)) { visitList(node.children, node, depth + 1); }
    }
  };
  if (!root) { return; }
  if (Array.isArray(root)) { visitList(root, null, 0); return; }
  if (Array.isArray(root.pages)) {
    for (const page of root.pages) { visitList(page?.children, page, 0); }
    return;
  }
  if (root.type) {
    if (visit(root, null, 0) !== false && Array.isArray(root.children)) { visitList(root.children, root, 1); }
    return;
  }
  visitList(root.children, root, 0);
}

/** Every stored node of a document (or page/node) as a list in document order. */
export function allNodes(root) {
  const list = [];
  walk(root, node => { list.push(node); });
  return list;
}

/** The number of stored nodes of a document. */
export function countNodes(doc) {
  let n = 0;
  walk(doc, () => { n++; });
  return n;
}

// The index: id → { node, parent (node or page; null for a page), page, depth, index } per document object, built on demand and
// checked on every lookup (a document changed in place, e.g. inside store.apply, is indexed again when an entry no longer fits).
const indexes = new WeakMap();

function buildIndex(doc) {
  const map = new Map();
  for (const page of doc?.pages ?? []) {
    if (!page) { continue; }
    map.set(page.id, { node: page, parent: null, page, depth: -1, index: doc.pages.indexOf(page) });
    const visit = (list, parent, depth) => {
      if (!Array.isArray(list)) { return; }
      for (let i = 0; i < list.length; i++) {
        const node = list[i];
        if (!node) { continue; }
        map.set(node.id, { node, parent, page, depth, index: i });
        if (Array.isArray(node.children)) { visit(node.children, node, depth + 1); }
      }
    };
    visit(page.children, page, 0);
  }
  indexes.set(doc, map);
  return map;
}

function entryIsCurrent(doc, entry, map) {
  let cur = entry;
  for (let guard = 0; guard < 200; guard++) {
    if (!cur.parent) {
      return cur.node === entry.page && (doc.pages[cur.index] === cur.node || doc.pages.includes(cur.node));
    }
    const list = cur.parent.children;
    if (!Array.isArray(list) || (list[cur.index] !== cur.node && !list.includes(cur.node))) { return false; }
    const up = map.get(cur.parent.id);
    if (!up || up.node !== cur.parent) { return false; }
    cur = up;
  }
  return false;
}

/** The index entry of a stored id (page or node) or null. */
function entryOf(doc, id) {
  if (!doc || id == null) { return null; }
  let map = indexes.get(doc);
  if (map) {
    const entry = map.get(id);
    if (entry && entry.node.id === id && entryIsCurrent(doc, entry, map)) { return entry; }
  }
  map = buildIndex(doc);
  return map.get(id) ?? null;
}

/** Forgets the index of a document (after changing it in place outside the store; lookups re-check anyway). */
export function invalidate(doc) {
  if (doc) { indexes.delete(doc); }
}

// A virtual node: walk the instances of its id ("A/B/C": A stored, A/B an instance inside A's component, A/B/C inside B's).
function virtualEntry(doc, id) {
  const parts = id.split(VIRTUAL_SEPARATOR);
  const host = entryOf(doc, parts[0]);
  if (!host || host.node.type !== 'instance') { return null; }
  let instance = host.node;
  const chain = [];
  for (let i = 1; i < parts.length; i++) {
    const want = parts.slice(0, i + 1).join(VIRTUAL_SEPARATOR);
    const tree = resolveInstanceTree(doc, instance);
    const found = tree.index.get(want);
    if (!found) { return null; }
    const inner = [];
    for (let e = found; e; e = e.parent ? tree.index.get(e.parent.id) : null) { inner.unshift(e.node); }
    chain.push(...inner);
    if (i === parts.length - 1) {
      return { node: found.node, parent: found.parent ?? instance, page: host.page, host: host.node, chain, virtual: true };
    }
    if (found.node.type !== 'instance') { return null; }
    instance = found.node;
  }
  return null;
}

/** A node (or page) by id; virtual ids give the virtual node of an instance (read-only). */
export function findNode(doc, id) {
  if (id == null) { return null; }
  if (isVirtualId(id)) { return virtualEntry(doc, id)?.node ?? null; }
  return entryOf(doc, id)?.node ?? null;
}

/** A page by id (null when it is not a page). */
export function findPage(doc, id) {
  return doc?.pages?.find(p => p?.id === id) ?? null;
}

/** The page a node is on. */
export function pageOf(doc, id) {
  if (isVirtualId(id)) { return virtualEntry(doc, id)?.page ?? null; }
  return entryOf(doc, id)?.page ?? null;
}

/** The parent of a node: a node, its page (top level) or null (a page, unknown). For a virtual node the virtual parent or the instance. */
export function parentOf(doc, id) {
  if (isVirtualId(id)) { return virtualEntry(doc, id)?.parent ?? null; }
  return entryOf(doc, id)?.parent ?? null;
}

/** The index of a stored node in its parent's children (-1 when unknown). */
export function indexOf(doc, id) {
  const parent = parentOf(doc, id);
  if (!parent || !Array.isArray(parent.children)) { return -1; }
  return parent.children.findIndex(n => n.id === id);
}

/** [page, …ancestors, node] of an id (virtual ids include the instance and the virtual ancestors); [] when unknown. */
export function pathTo(doc, id) {
  if (isVirtualId(id)) {
    const entry = virtualEntry(doc, id);
    if (!entry) { return []; }
    return [...pathTo(doc, entry.host.id), ...entry.chain];
  }
  const path = [];
  let entry = entryOf(doc, id);
  if (!entry) { return path; }
  const map = indexes.get(doc);
  while (entry) {
    path.unshift(entry.node);
    entry = entry.parent ? map.get(entry.parent.id) : null;
  }
  return path;
}

/** The depth of a node (0 = top level, -1 = page or unknown). */
export function depthOf(doc, id) {
  const path = pathTo(doc, id);
  return path.length ? path.length - 2 : -1;
}

/** True when `ancestorId` is `id` itself or one of its ancestors. */
export function isAncestor(doc, ancestorId, id) {
  return pathTo(doc, id).some(n => n.id === ancestorId);
}

/** The ids reduced to those that have no ancestor in the list (what moves, copies or deletes as a whole), in document order. */
export function topMost(doc, ids) {
  const set = new Set(ids);
  const result = [];
  for (const id of ids) {
    const path = pathTo(doc, id);
    if (!path.length) { continue; }
    if (path.slice(0, -1).some(n => set.has(n.id))) { continue; }
    if (!result.includes(id)) { result.push(id); }
  }
  return sortByDocumentOrder(doc, result);
}

/** Ids sorted bottom to top as they are drawn (document order). */
export function sortByDocumentOrder(doc, ids) {
  const order = new Map();
  let i = 0;
  for (const page of doc?.pages ?? []) {
    order.set(page.id, i++);
    walk(page, node => { order.set(node.id, i++); });
  }
  const key = id => order.get(id) ?? order.get(String(id).split(VIRTUAL_SEPARATOR)[0]) ?? Number.MAX_SAFE_INTEGER;
  return [...ids].sort((a, b) => key(a) - key(b));
}

/**
 * The top-level frames of a page: the screens (prototype targets, start frames, slides, the frames of the inspect view, comment
 * anchors). Only nodes of type frame directly on the page count (the server's check clears other targets).
 */
export function topLevelFrames(page) {
  return (page?.children ?? []).filter(n => n?.type === 'frame');
}

/** True when an id names a top-level frame of the document (a valid prototype target / start frame). */
export function isTopLevelFrame(doc, id) {
  const entry = id && !isVirtualId(id) ? entryOf(doc, id) : null;
  return !!entry && entry.node.type === 'frame' && entry.parent === entry.page;
}

/** The nearest component a node belongs to (itself or an ancestor), or null. */
export function componentOf(doc, id) {
  const path = pathTo(doc, id);
  for (let i = path.length - 1; i >= 1; i--) {
    if (path[i].type === 'component') { return path[i]; }
  }
  return null;
}

/** All components of a document (stored nodes of type component, every page). */
export function allComponents(doc) {
  const list = [];
  walk(doc, node => { if (node.type === 'component') { list.push(node); } });
  return list;
}

/** The stored instances of a component. */
export function instancesOf(doc, componentId) {
  const list = [];
  walk(doc, node => { if (node.type === 'instance' && node.componentId === componentId) { list.push(node); } });
  return list;
}

// ---- matrices and boxes ------------------------------------------------------------------------------------------------------------
// A 2D affine matrix is [a, b, c, d, e, f] as in SVG: x' = a·x + c·y + e, y' = b·x + d·y + f.

export const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);

/** m1 · m2 (apply m2 first, then m1). */
export function multiply(m1, m2) {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2, b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2, b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1,
  ];
}

export function invert(m) {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!det) { return [...IDENTITY]; }
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function applyMatrix(m, x, y) {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

export const translation = (x, y) => [1, 0, 0, 1, x, y];

export function rotation(degrees, cx = 0, cy = 0) {
  const r = (degrees * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
}

/** The rotation of a matrix in degrees (−180…180]. */
export function matrixRotation(m) {
  const deg = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
  return normalizeRotation(deg);
}

/** An angle in degrees as −180…180 (stored rounded to 2 decimals). */
export function normalizeRotation(deg) {
  let r = ((deg % 360) + 360) % 360;
  if (r > 180) { r -= 360; }
  r = round(r, 2);
  return r === -180 ? 180 : r;
}

/** The node's own transform: its box in its parent's coordinates (translate, then rotate around the centre). */
export function localMatrix(node) {
  const x = Number(node?.x) || 0;
  const y = Number(node?.y) || 0;
  const rot = Number(node?.rotation) || 0;
  if (!rot) { return [1, 0, 0, 1, x, y]; }
  const w = Number(node.width) || 0;
  const h = Number(node.height) || 0;
  return multiply(translation(x, y), rotation(rot, w / 2, h / 2));
}

/** The SVG transform attribute of a node's own transform ("" for none). */
export function transformAttr(node) {
  const x = round(Number(node?.x) || 0, 3);
  const y = round(Number(node?.y) || 0, 3);
  const rot = Number(node?.rotation) || 0;
  const parts = [];
  if (x || y) { parts.push(`translate(${x} ${y})`); }
  if (rot) { parts.push(`rotate(${round(rot, 3)} ${round((Number(node.width) || 0) / 2, 3)} ${round((Number(node.height) || 0) / 2, 3)})`); }
  return parts.join(' ');
}

/** Node coordinates (0…width, 0…height) → page coordinates. A page or an unknown id gives the identity. */
export function absoluteMatrix(doc, id) {
  const path = pathTo(doc, id);
  let m = [...IDENTITY];
  for (const node of path) {
    if (node.type) { m = multiply(m, localMatrix(node)); }
  }
  return m;
}

/** The matrix of a node's parent (page coordinates of the parent's own coordinates). */
export function parentMatrix(doc, id) {
  const path = pathTo(doc, id);
  let m = [...IDENTITY];
  for (const node of path.slice(0, -1)) {
    if (node.type) { m = multiply(m, localMatrix(node)); }
  }
  return m;
}

/** The sum of the rotations of a node and its ancestors (degrees, −180…180]). */
export function absoluteRotation(doc, id) {
  return matrixRotation(absoluteMatrix(doc, id));
}

/** The four corners of a node box (tl, tr, br, bl) after a matrix. */
export function cornersOf(m, width, height) {
  return [applyMatrix(m, 0, 0), applyMatrix(m, width, 0), applyMatrix(m, width, height), applyMatrix(m, 0, height)];
}

/** The axis-aligned box around points. */
export function boxOfPoints(points) {
  if (!points.length) { return { x: 0, y: 0, width: 0, height: 0 }; }
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) { minX = p.x; }
    if (p.y < minY) { minY = p.y; }
    if (p.x > maxX) { maxX = p.x; }
    if (p.y > maxY) { maxY = p.y; }
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** The four corners of a node in page coordinates. */
export function absoluteCorners(doc, id) {
  const node = findNode(doc, id);
  if (!node || !node.type) { return []; }
  return cornersOf(absoluteMatrix(doc, id), Number(node.width) || 0, Number(node.height) || 0);
}

/**
 * The box of a node in page coordinates: { x, y, width, height } (axis-aligned around the rotated node; for an unrotated node exactly
 * its box) plus `rotation` (the absolute rotation). null for an unknown id; a page gives the box around its content.
 */
export function absoluteBox(doc, id) {
  const node = findNode(doc, id);
  if (!node) { return null; }
  if (!node.type) {
    const box = unionBoxes((node.children ?? []).map(n => absoluteBox(doc, n.id)).filter(Boolean));
    return box ? { ...box, rotation: 0 } : { x: 0, y: 0, width: 0, height: 0, rotation: 0 };
  }
  const m = absoluteMatrix(doc, id);
  const box = boxOfPoints(cornersOf(m, Number(node.width) || 0, Number(node.height) || 0));
  return { x: round(box.x, 4), y: round(box.y, 4), width: round(box.width, 4), height: round(box.height, 4), rotation: matrixRotation(m) };
}

/** The box of a node in its parent's coordinates, around its rotation: { x, y, width, height }. */
export function rotatedBounds(node) {
  const w = Number(node?.width) || 0;
  const h = Number(node?.height) || 0;
  if (!node?.rotation) { return { x: Number(node?.x) || 0, y: Number(node?.y) || 0, width: w, height: h }; }
  return boxOfPoints(cornersOf(localMatrix(node), w, h));
}

/** The box around several boxes (null for none). */
export function unionBoxes(boxes) {
  const list = boxes.filter(Boolean);
  if (!list.length) { return null; }
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const b of list) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** The box around the selected ids in page coordinates (null for none). */
export function selectionBox(doc, ids) {
  return unionBoxes((ids ?? []).map(id => absoluteBox(doc, id)));
}

export const boxContainsPoint = (b, x, y) => x >= b.x && y >= b.y && x <= b.x + b.width && y <= b.y + b.height;
export const boxesIntersect = (a, b) => a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
export const boxContainsBox = (outer, inner) => inner.x >= outer.x && inner.y >= outer.y
  && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/** A page point in the coordinates of a node (or a page: unchanged). */
export function toLocal(doc, id, x, y) {
  return applyMatrix(invert(absoluteMatrix(doc, id)), x, y);
}

/** A point of a node's coordinates in page coordinates. */
export function toAbsolute(doc, id, x, y) {
  return applyMatrix(absoluteMatrix(doc, id), x, y);
}

/**
 * Puts a node where an absolute transform says (a matrix without scale: translate + rotate), in the coordinates of a new parent
 * (`parentId` a node, a page or null): x, y and rotation change, the node looks the same. Returns the node.
 */
export function placeAbsolute(doc, node, absolute, parentId) {
  const parent = parentId ? findNode(doc, parentId) : null;
  const pm = parent?.type ? absoluteMatrix(doc, parentId) : [...IDENTITY];
  const local = multiply(invert(pm), absolute);
  const w = Number(node.width) || 0;
  const h = Number(node.height) || 0;
  const centre = applyMatrix(local, w / 2, h / 2);
  node.rotation = matrixRotation(local);
  node.x = round(centre.x - w / 2);
  node.y = round(centre.y - h / 2);
  return node;
}

/**
 * Makes a group's box fit its children (FIG-FORMAT: "A group … bounds always fit its children"): the group moves and resizes, the
 * children move the other way, nothing changes on screen (rotated groups too). Returns true when something changed.
 */
export function fitGroup(group) {
  if (!group || !Array.isArray(group.children)) { return false; }
  const box = unionBoxes(group.children.filter(c => c).map(rotatedBounds));
  if (!box) { return false; }
  const minX = box.x;
  const minY = box.y;
  const w = Number(group.width) || 0;
  const h = Number(group.height) || 0;
  const w2 = round(box.width);
  const h2 = round(box.height);
  if (Math.abs(minX) < 0.005 && Math.abs(minY) < 0.005 && Math.abs(w2 - w) < 0.005 && Math.abs(h2 - h) < 0.005) { return false; }
  for (const child of group.children) {
    child.x = round((Number(child.x) || 0) - minX);
    child.y = round((Number(child.y) || 0) - minY);
  }
  const rot = Number(group.rotation) || 0;
  let dx = minX;
  let dy = minY;
  if (rot) {
    // x' = x + c − c' + R(m + c' − c): the pivot (the centre) moves with the new box.
    const vx = minX + w2 / 2 - w / 2;
    const vy = minY + h2 / 2 - h / 2;
    const r = (rot * Math.PI) / 180;
    const rx = Math.cos(r) * vx - Math.sin(r) * vy;
    const ry = Math.sin(r) * vx + Math.cos(r) * vy;
    dx = w / 2 - w2 / 2 + rx;
    dy = h / 2 - h2 / 2 + ry;
  }
  group.x = round((Number(group.x) || 0) + dx);
  group.y = round((Number(group.y) || 0) + dy);
  group.width = w2;
  group.height = h2;
  return true;
}

// ---- cloning -----------------------------------------------------------------------------------------------------------------------

const VIRTUAL_FIELDS = ['virtual', 'sourceId', 'instanceId', 'chain'];

/** Removes the marks of a virtual node (and its subtree) so it can be stored. */
export function stripVirtual(node) {
  walk(node, n => { for (const f of VIRTUAL_FIELDS) { delete n[f]; } });
  return node;
}

/**
 * A deep copy of a node (or a list of nodes) with new ids everywhere. References inside the copy follow: an instance of a component
 * that is copied along points to the copy (its override keys too), prototype targets inside the copy are renamed. `idMap` (a Map,
 * optional) receives old id → new id. Virtual marks are dropped.
 */
export function cloneWithNewIds(input, idMap = new Map()) {
  const list = Array.isArray(input) ? input : [input];
  const copies = list.map(n => stripVirtual(clone(n)));
  for (const copy of copies) {
    walk(copy, node => {
      const fresh = newId();
      if (node.id != null) { idMap.set(node.id, fresh); }
      node.id = fresh;
    });
  }
  const mapKey = key => key.split(VIRTUAL_SEPARATOR).map(part => idMap.get(part) ?? part).join(VIRTUAL_SEPARATOR);
  for (const copy of copies) {
    walk(copy, node => {
      if (node.type === 'instance' && node.componentId && idMap.has(node.componentId)) {
        node.componentId = idMap.get(node.componentId);
        if (node.overrides && typeof node.overrides === 'object') {
          node.overrides = Object.fromEntries(Object.entries(node.overrides).map(([k, v]) => [mapKey(k), v]));
        }
      }
      for (const interaction of node.prototype?.interactions ?? []) {
        if (interaction.targetId && idMap.has(interaction.targetId)) { interaction.targetId = idMap.get(interaction.targetId); }
      }
    });
  }
  return Array.isArray(input) ? copies : copies[0];
}

// ---- colours -----------------------------------------------------------------------------------------------------------------------

/** "#abc", "abc", "#AABBCC", "aabbccdd" … → "#aabbcc" (lower case, alpha dropped) or null. */
export function normalizeHex(value) {
  if (typeof value !== 'string') { return null; }
  let v = value.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3,4}$/.test(v)) { v = v.slice(0, 3).split('').map(c => c + c).join(''); }
  if (/^[0-9a-f]{8}$/.test(v)) { v = v.slice(0, 6); }
  return /^[0-9a-f]{6}$/.test(v) ? `#${v}` : null;
}

/** "#rrggbb" → { r, g, b } (0…255) or null. */
export function hexToRgb(hex) {
  const h = normalizeHex(hex);
  if (!h) { return null; }
  const n = parseInt(h.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** { r, g, b } or (r, g, b) → "#rrggbb". */
export function rgbToHex(r, g, b) {
  if (typeof r === 'object' && r) { ({ r, g, b } = r); }
  const part = v => clamp(Math.round(Number(v) || 0), 0, 255).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** A colour with an opacity for CSS: "#rrggbb" when opaque, else "rgba(r, g, b, a)". */
export function rgba(hex, opacity = 1) {
  const rgb = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  const a = clamp(Number(opacity ?? 1), 0, 1);
  if (a >= 1) { return rgbToHex(rgb); }
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${round(a, 3)})`;
}

/** "#rrggbb" → { h (0…360), s, v (0…1) }. */
export function hexToHsv(hex) {
  const { r, g, b } = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  const R = r / 255; const G = g / 255; const B = b / 255;
  const max = Math.max(R, G, B); const min = Math.min(R, G, B); const d = max - min;
  let h = 0;
  if (d) {
    if (max === R) { h = ((G - B) / d) % 6; } else if (max === G) { h = (B - R) / d + 2; } else { h = (R - G) / d + 4; }
    h *= 60;
    if (h < 0) { h += 360; }
  }
  return { h, s: max ? d / max : 0, v: max };
}

/** { h, s, v } → "#rrggbb". */
export function hsvToHex(h, s, v) {
  if (typeof h === 'object' && h) { ({ h, s, v } = h); }
  const c = v * s;
  const x = c * (1 - Math.abs((((h / 60) % 2) + 2) % 2 - 1));
  const m = v - c;
  const sector = Math.floor((((h % 360) + 360) % 360) / 60);
  const [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][sector] ?? [0, 0, 0];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/** "#rrggbb" → { h (0…360), s, l (0…1) }. */
export function hexToHsl(hex) {
  const { r, g, b } = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  const R = r / 255; const G = g / 255; const B = b / 255;
  const max = Math.max(R, G, B); const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  return { h: hexToHsv(hex).h, s, l };
}

/** { h, s, l } → "#rrggbb". */
export function hslToHex(h, s, l) {
  if (typeof h === 'object' && h) { ({ h, s, l } = h); }
  const v = l + s * Math.min(l, 1 - l);
  return hsvToHex(h, v ? 2 * (1 - l / v) : 0, v);
}

/** Relative luminance (WCAG) of "#rrggbb". */
export function luminance(hex) {
  const { r, g, b } = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  const lin = c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** The WCAG contrast ratio of two colours (1…21). */
export function contrastRatio(a, b) {
  const la = luminance(a); const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** A colour between two (t = 0 → a, 1 → b). */
export function mixHex(a, b, amount = 0.5) {
  const x = hexToRgb(a) ?? { r: 0, g: 0, b: 0 };
  const y = hexToRgb(b) ?? { r: 0, g: 0, b: 0 };
  return rgbToHex(x.r + (y.r - x.r) * amount, x.g + (y.g - x.g) * amount, x.b + (y.b - x.b) * amount);
}

// ---- paints ------------------------------------------------------------------------------------------------------------------------
// Gradient angles are CSS angles: 0 = towards the top, 90 = towards the right, 180 (the default) = top to bottom.
// A radial gradient is an ellipse around the centre that touches the sides of the box (CSS `radial-gradient(closest-side, …)`).

export const visiblePaints = paints => (Array.isArray(paints) ? paints.filter(p => p && p.visible !== false) : []);
export const visibleEffects = effects => (Array.isArray(effects) ? effects.filter(e => e && e.visible !== false) : []);

/** The URL of an image: `imageUrl` is a function id → url or a template with "{id}" (e.g. "/img/{id}"). */
export function imageHref(imageUrl, id) {
  if (id == null) { return ''; }
  if (typeof imageUrl === 'function') { return imageUrl(id) ?? ''; }
  if (typeof imageUrl === 'string') { return imageUrl.includes('{id}') ? imageUrl.replace('{id}', encodeURIComponent(id)) : `${imageUrl.replace(/\/$/, '')}/${encodeURIComponent(id)}`; }
  return `/img/${encodeURIComponent(id)}`;
}

/** The stops of a gradient sorted by position, each with { pos, color, opacity }. */
export function sortedStops(paint) {
  return [...(paint?.stops ?? [])]
    .filter(s => s)
    .map(s => ({ pos: clamp(Number(s.pos) || 0, 0, 1), color: normalizeHex(s.color) ?? '#000000', opacity: clamp(Number(s.opacity ?? 1), 0, 1) }))
    .sort((a, b) => a.pos - b.pos);
}

/** The start and end of a linear gradient in a box (CSS geometry: the gradient line through the centre covers the corners). */
export function gradientLine(angle, width, height) {
  const r = (((Number(angle) || 0) % 360) * Math.PI) / 180;
  const dx = Math.sin(r);
  const dy = -Math.cos(r);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  const cx = width / 2;
  const cy = height / 2;
  return { x1: cx - dx * half, y1: cy - dy * half, x2: cx + dx * half, y2: cy + dy * half };
}

/**
 * One paint as a CSS background layer (null when hidden): a colour for solid, `linear-gradient(…)` / `radial-gradient(closest-side, …)`,
 * or `url("…") center / cover no-repeat` for an image (fill = cover, fit = contain, stretch = 100% 100%, tile = repeat).
 */
export function paintCss(paint, { imageUrl = null, layer = false } = {}) {
  if (!paint || paint.visible === false) { return null; }
  const opacity = clamp(Number(paint.opacity ?? 1), 0, 1);
  switch (paint.type) {
    case 'solid': {
      const c = rgba(paint.color, opacity);
      return layer ? `linear-gradient(${c}, ${c})` : c;
    }
    case 'linear':
    case 'radial': {
      const stops = sortedStops(paint).map(s => `${rgba(s.color, s.opacity * opacity)} ${round(s.pos * 100, 2)}%`).join(', ');
      return paint.type === 'linear'
        ? `linear-gradient(${round(Number(paint.angle ?? 180), 2)}deg, ${stops})`
        : `radial-gradient(closest-side, ${stops})`;
    }
    case 'image': {
      const url = `url("${imageHref(imageUrl, paint.imageId)}")`;
      switch (paint.scaleMode) {
        case 'fit': return `${url} center / contain no-repeat`;
        case 'stretch': return `${url} center / 100% 100% no-repeat`;
        case 'tile': return `${url} top left / auto repeat`;
        default: return `${url} center / cover no-repeat`;
      }
    }
    default:
      return null;
  }
}

/**
 * Fills as a CSS `background` value (top paint first as CSS wants it), or null when nothing is visible. A background layer has no
 * opacity of its own: an image paint below 100 % over an opaque solid gets a wash of that colour on top (1 − opacity: exactly what the
 * design shows); over anything else the layer carries a comment that its opacity is not applied.
 */
export function paintsCss(paints, opts = {}) {
  const list = visiblePaints(paints);
  if (!list.length) { return null; }
  const layers = [];
  list.forEach((p, i) => {
    const css = paintCss(p, { ...opts, layer: i > 0 });
    if (!css) { return; }
    const opacity = clamp(Number(p.opacity ?? 1), 0, 1);
    if (p.type !== 'image' || opacity >= 1) { layers.push(css); return; }
    const below = list[i - 1];
    if (below?.type === 'solid' && clamp(Number(below.opacity ?? 1), 0, 1) >= 1) {
      const wash = rgba(below.color, 1 - opacity);
      layers.push(css, `linear-gradient(${wash}, ${wash})`);
      return;
    }
    layers.push(`${css} /* at ${round(opacity * 100, 1)}% opacity: a CSS background layer has no opacity of its own */`);
  });
  return layers.length ? layers.reverse().join(', ') : null;
}

/** The first visible solid colour of paints (or null): what a text colour, a swatch or a border shows. */
export function firstSolid(paints) {
  const p = visiblePaints(paints).reverse().find(x => x.type === 'solid');
  return p ? { color: p.color, opacity: p.opacity ?? 1 } : null;
}

/** A colour that stands for a paint (a swatch): solid → its colour, gradient → its first stop, image → grey. */
export function paintSwatch(paint) {
  if (!paint) { return '#000000'; }
  if (paint.type === 'solid') { return rgba(paint.color, paint.opacity ?? 1); }
  if (paint.type === 'image') { return '#c8c8c8'; }
  const s = sortedStops(paint)[0];
  return s ? rgba(s.color, s.opacity * (paint.opacity ?? 1)) : '#000000';
}

/** The image ids a node (and its stored subtree) uses. */
export function imageIdsOf(root) {
  const ids = new Set();
  walk(root, node => {
    for (const p of [...(node.fills ?? []), ...(node.strokes ?? [])]) {
      if (p?.type === 'image' && p.imageId != null) { ids.add(p.imageId); }
    }
    for (const o of Object.values(node.overrides ?? {})) {
      for (const p of [...(o?.fills ?? []), ...(o?.strokes ?? [])]) {
        if (p?.type === 'image' && p.imageId != null) { ids.add(p.imageId); }
      }
    }
  });
  return [...ids];
}

// ---- corners and shapes ------------------------------------------------------------------------------------------------------------

/** The four corner radii [tl, tr, br, bl] of a node, reduced so that neighbouring corners never overlap. */
export function cornerRadii(node) {
  const w = Math.max(0, Number(node?.width) || 0);
  const h = Math.max(0, Number(node?.height) || 0);
  const raw = node?.cornerRadius;
  let r = Array.isArray(raw) ? [0, 1, 2, 3].map(i => Math.max(0, Number(raw[i]) || 0)) : Array(4).fill(Math.max(0, Number(raw) || 0));
  let f = 1;
  const limit = (sum, side) => { if (sum > side && sum > 0) { f = Math.min(f, side / sum); } };
  limit(r[0] + r[1], w); limit(r[3] + r[2], w); limit(r[0] + r[3], h); limit(r[1] + r[2], h);
  if (f < 1) { r = r.map(v => v * f); }
  return r;
}

/** True when a node has any corner radius. */
export const hasRadius = node => cornerRadii(node).some(r => r > 0);

const n3 = v => round(v, 3);

/** A rectangle with four radii as path data. */
export function roundedRectPath(width, height, radii = [0, 0, 0, 0]) {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const [tl, tr, br, bl] = radii;
  if (!(tl || tr || br || bl)) { return `M0 0H${n3(w)}V${n3(h)}H0Z`; }
  let d = `M${n3(tl)} 0H${n3(w - tr)}`;
  if (tr) { d += `A${n3(tr)} ${n3(tr)} 0 0 1 ${n3(w)} ${n3(tr)}`; }
  d += `V${n3(h - br)}`;
  if (br) { d += `A${n3(br)} ${n3(br)} 0 0 1 ${n3(w - br)} ${n3(h)}`; }
  d += `H${n3(bl)}`;
  if (bl) { d += `A${n3(bl)} ${n3(bl)} 0 0 1 0 ${n3(h - bl)}`; }
  d += `V${n3(tl)}`;
  if (tl) { d += `A${n3(tl)} ${n3(tl)} 0 0 1 ${n3(tl)} 0`; }
  return `${d}Z`;
}

/** An ellipse filling a box as path data. */
export function ellipsePath(width, height) {
  const rx = width / 2;
  const ry = height / 2;
  return `M0 ${n3(ry)}A${n3(rx)} ${n3(ry)} 0 1 0 ${n3(width)} ${n3(ry)}A${n3(rx)} ${n3(ry)} 0 1 0 0 ${n3(ry)}Z`;
}

function fitPoints(points, width, height) {
  const box = boxOfPoints(points);
  const sx = box.width ? width / box.width : 0;
  const sy = box.height ? height / box.height : 0;
  return points.map(p => ({ x: (p.x - box.x) * sx, y: (p.y - box.y) * sy }));
}

/** The corners of a regular polygon (first corner at the top) stretched to fill width × height. */
export function polygonPoints(width, height, sides = 3) {
  const n = clamp(Math.round(Number(sides) || 3), 3, LIMITS.sides);
  const points = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    points.push({ x: Math.cos(a), y: Math.sin(a) });
  }
  return fitPoints(points, width, height);
}

/** The points of a star (outer and inner corners alternating, first at the top) stretched to fill width × height. */
export function starPoints(width, height, count = 5, innerRatio = 0.382) {
  const n = clamp(Math.round(Number(count) || 5), 3, LIMITS.sides);
  const inner = clamp(Number(innerRatio) || 0.382, 0.05, 1);
  const points = [];
  for (let i = 0; i < n * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    const r = i % 2 ? inner : 1;
    points.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  return fitPoints(points, width, height);
}

const pointsPath = points => (points.length ? `M${points.map(p => `${n3(p.x)} ${n3(p.y)}`).join('L')}Z` : '');

/**
 * The outline of a node as path data in its own coordinates (0…width, 0…height): rectangles and frames with their radii, ellipses,
 * polygons, stars, lines (an open segment) and paths (scaled from their reference box). Groups and texts give their box.
 */
export function shapePath(node) {
  const w = Math.max(0, Number(node?.width) || 0);
  const h = Math.max(0, Number(node?.height) || 0);
  switch (node?.type) {
    case 'ellipse': return ellipsePath(w, h);
    case 'polygon': return pointsPath(polygonPoints(w, h, node.sides));
    case 'star': return pointsPath(starPoints(w, h, node.points, node.innerRatio));
    case 'line': return `M0 0L${n3(w)} 0`;
    case 'path': return nodePathData(node);
    case 'rect': case 'frame': case 'component': case 'instance':
      return roundedRectPath(w, h, cornerRadii(node));
    default:
      return roundedRectPath(w, h);
  }
}

const scaledPaths = new Map();

/** The path data of a path node scaled from its reference box to the node's size (cached). */
export function nodePathData(node) {
  const p = node?.path;
  if (!p || typeof p.d !== 'string' || !p.d) { return ''; }
  const w = Math.max(0, Number(node.width) || 0);
  const h = Math.max(0, Number(node.height) || 0);
  const sx = Number(p.w) > 0 ? w / p.w : 1;
  const sy = Number(p.h) > 0 ? h / p.h : 1;
  const key = `${sx}|${sy}|${p.d}`;
  let d = scaledPaths.get(key);
  if (d === undefined) {
    d = sx === 1 && sy === 1 ? p.d : scalePath(p.d, sx, sy);
    if (scaledPaths.size > 2000) { scaledPaths.clear(); }
    scaledPaths.set(key, d);
  }
  return d;
}

/** True when a node's outline is open (strokes are then always centred): lines and paths without a closing Z. */
export function isOpenShape(node) {
  if (node?.type === 'line') { return true; }
  if (node?.type === 'path') { return !/[Zz]\s*$/.test(String(node.path?.d ?? '').trim()); }
  return false;
}

// ---- path data ---------------------------------------------------------------------------------------------------------------------
// parsePath gives absolute segments { c: 'M'|'L'|'C'|'Q'|'A'|'Z', p: [numbers] } (H/V become L, S/T become C/Q).

const PARAMS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** SVG path data → absolute segments. Invalid data ends the parsing where it starts (like browsers do). */
export function parsePath(d) {
  const s = String(d ?? '');
  const segs = [];
  let i = 0;
  const skip = () => { while (i < s.length && /[\s,]/.test(s[i])) { i++; } };
  const number = () => {
    skip();
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(s.slice(i, i + 40));
    if (!m) { return null; }
    i += m[0].length;
    return Number(m[0]);
  };
  const flag = () => {
    skip();
    if (s[i] === '0' || s[i] === '1') { return Number(s[i++]); }
    return null;
  };
  let cx = 0; let cy = 0; let sx = 0; let sy = 0;
  let prev = null;  // { c, p } of the last segment (for S/T reflections)
  let cmd = null;
  for (let guard = 0; guard < 2_000_000; guard++) {
    skip();
    if (i >= s.length) { break; }
    const ch = s[i];
    if (/[A-Za-z]/.test(ch)) {
      if (!(ch.toUpperCase() in PARAMS)) { break; }
      cmd = ch;
      i++;
      if (ch === 'Z' || ch === 'z') {
        segs.push({ c: 'Z', p: [] });
        cx = sx; cy = sy; prev = { c: 'Z', p: [] };
        continue;
      }
    } else if (!cmd || cmd === 'Z' || cmd === 'z') {
      break;
    }
    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;
    const args = [];
    let ok = true;
    for (let k = 0; k < PARAMS[upper]; k++) {
      const v = upper === 'A' && (k === 3 || k === 4) ? flag() : number();
      if (v === null) { ok = false; break; }
      args.push(v);
    }
    if (!ok) { break; }
    switch (upper) {
      case 'M': {
        const x = rel ? cx + args[0] : args[0]; const y = rel ? cy + args[1] : args[1];
        segs.push({ c: 'M', p: [x, y] });
        cx = sx = x; cy = sy = y;
        cmd = rel ? 'l' : 'L';   // further pairs are line-tos
        break;
      }
      case 'L': case 'T': {
        const x = rel ? cx + args[0] : args[0]; const y = rel ? cy + args[1] : args[1];
        if (upper === 'L') {
          segs.push({ c: 'L', p: [x, y] });
        } else {
          const [qx, qy] = prev?.c === 'Q' ? [2 * cx - prev.p[0], 2 * cy - prev.p[1]] : [cx, cy];
          segs.push({ c: 'Q', p: [qx, qy, x, y] });
        }
        cx = x; cy = y;
        break;
      }
      case 'H': { const x = rel ? cx + args[0] : args[0]; segs.push({ c: 'L', p: [x, cy] }); cx = x; break; }
      case 'V': { const y = rel ? cy + args[0] : args[0]; segs.push({ c: 'L', p: [cx, y] }); cy = y; break; }
      case 'C': {
        const p = args.map((v, k) => (rel ? v + (k % 2 ? cy : cx) : v));
        segs.push({ c: 'C', p });
        cx = p[4]; cy = p[5];
        break;
      }
      case 'S': {
        const p = args.map((v, k) => (rel ? v + (k % 2 ? cy : cx) : v));
        const [x1, y1] = prev?.c === 'C' ? [2 * cx - prev.p[2], 2 * cy - prev.p[3]] : [cx, cy];
        segs.push({ c: 'C', p: [x1, y1, ...p] });
        cx = p[2]; cy = p[3];
        break;
      }
      case 'Q': {
        const p = args.map((v, k) => (rel ? v + (k % 2 ? cy : cx) : v));
        segs.push({ c: 'Q', p });
        cx = p[2]; cy = p[3];
        break;
      }
      case 'A': {
        const x = rel ? cx + args[5] : args[5]; const y = rel ? cy + args[6] : args[6];
        segs.push({ c: 'A', p: [Math.abs(args[0]), Math.abs(args[1]), args[2], args[3], args[4], x, y] });
        cx = x; cy = y;
        break;
      }
      default: break;
    }
    prev = segs[segs.length - 1];
  }
  return segs;
}

/** Absolute segments → path data (numbers rounded to 3 decimals). */
export function serializePath(segs) {
  return segs.map(s => (s.c === 'Z' ? 'Z' : `${s.c}${s.p.map(v => n3(v)).join(' ')}`)).join('');
}

/** An elliptical arc as cubic curves (SVG implementation notes F.6.5/F.6.6): a list of [x1, y1, x2, y2, x, y]. */
export function arcToCubics(x1, y1, rx, ry, phiDeg, largeArc, sweep, x2, y2) {
  if ((x1 === x2 && y1 === y2)) { return []; }
  if (!rx || !ry) { return [[x1, y1, x2, y2, x2, y2]]; }
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi); const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2; const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  let rxs = rx * rx; let rys = ry * ry;
  const lambda = (x1p * x1p) / rxs + (y1p * y1p) / rys;
  if (lambda > 1) { const k = Math.sqrt(lambda); rx *= k; ry *= k; rxs = rx * rx; rys = ry * ry; }
  const num = rxs * rys - rxs * y1p * y1p - rys * x1p * x1p;
  const den = rxs * y1p * y1p + rys * x1p * x1p;
  let coef = den ? Math.sqrt(Math.max(0, num / den)) : 0;
  if (largeArc === sweep) { coef = -coef; }
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angle = (ux, uy, vx, vy) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) { delta -= 2 * Math.PI; } else if (sweep && delta < 0) { delta += 2 * Math.PI; }
  const parts = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / parts;
  const k = (4 / 3) * Math.tan(step / 4);
  const out = [];
  let t1 = theta1;
  const point = (a) => {
    const ex = Math.cos(a) * rx; const ey = Math.sin(a) * ry;
    return [cos * ex - sin * ey + cx, sin * ex + cos * ey + cy];
  };
  const deriv = (a) => {
    const ex = -Math.sin(a) * rx; const ey = Math.cos(a) * ry;
    return [cos * ex - sin * ey, sin * ex + cos * ey];
  };
  for (let i = 0; i < parts; i++) {
    const t2 = t1 + step;
    const [px1, py1] = point(t1); const [px2, py2] = point(t2);
    const [dx1, dy1] = deriv(t1); const [dx2, dy2] = deriv(t2);
    out.push([px1 + k * dx1, py1 + k * dy1, px2 - k * dx2, py2 - k * dy2, px2, py2]);
    t1 = t2;
  }
  if (out.length) { out[out.length - 1][4] = x2; out[out.length - 1][5] = y2; }
  return out;
}

/** Path data with every point mapped by fn(x, y) → [x, y] (arcs become curves, so any affine map is exact). */
export function transformPath(d, fn) {
  const segs = parsePath(d);
  const out = [];
  let cx = 0; let cy = 0; let sx = 0; let sy = 0;
  const map = (x, y) => fn(x, y);
  for (const s of segs) {
    switch (s.c) {
      case 'M': out.push({ c: 'M', p: map(s.p[0], s.p[1]) }); cx = sx = s.p[0]; cy = sy = s.p[1]; break;
      case 'L': out.push({ c: 'L', p: map(s.p[0], s.p[1]) }); [cx, cy] = s.p; break;
      case 'C': out.push({ c: 'C', p: [...map(s.p[0], s.p[1]), ...map(s.p[2], s.p[3]), ...map(s.p[4], s.p[5])] }); cx = s.p[4]; cy = s.p[5]; break;
      case 'Q': out.push({ c: 'Q', p: [...map(s.p[0], s.p[1]), ...map(s.p[2], s.p[3])] }); cx = s.p[2]; cy = s.p[3]; break;
      case 'A':
        for (const c of arcToCubics(cx, cy, s.p[0], s.p[1], s.p[2], s.p[3], s.p[4], s.p[5], s.p[6])) {
          out.push({ c: 'C', p: [...map(c[0], c[1]), ...map(c[2], c[3]), ...map(c[4], c[5])] });
        }
        cx = s.p[5]; cy = s.p[6];
        break;
      case 'Z': out.push({ c: 'Z', p: [] }); cx = sx; cy = sy; break;
      default: break;
    }
  }
  return serializePath(out);
}

/** Path data scaled (and moved): every point (x, y) → (x·sx + tx, y·sy + ty). */
export function scalePath(d, sx, sy, tx = 0, ty = 0) {
  return transformPath(d, (x, y) => [x * sx + tx, y * sy + ty]);
}

function cubicExtrema(p0, p1, p2, p3) {
  // derivative of a cubic: a t² + b t + c
  const a = 3 * (-p0 + 3 * p1 - 3 * p2 + p3);
  const b = 6 * (p0 - 2 * p1 + p2);
  const c = 3 * (p1 - p0);
  const ts = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) { ts.push(-c / b); }
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const q = Math.sqrt(disc);
      ts.push((-b + q) / (2 * a), (-b - q) / (2 * a));
    }
  }
  return ts.filter(t => t > 0 && t < 1);
}

const cubicAt = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
};

/** The exact box of path data { x, y, width, height } (curves by their extremes, not their control points). */
export function pathBounds(d) {
  const segs = parsePath(transformPath(d, (x, y) => [x, y]));
  const pts = [];
  let cx = 0; let cy = 0; let sx = 0; let sy = 0;
  for (const s of segs) {
    switch (s.c) {
      case 'M': cx = sx = s.p[0]; cy = sy = s.p[1]; pts.push({ x: cx, y: cy }); break;
      case 'L': cx = s.p[0]; cy = s.p[1]; pts.push({ x: cx, y: cy }); break;
      case 'Q': {
        // as a cubic
        const [qx, qy, x, y] = s.p;
        const c1x = cx + (2 / 3) * (qx - cx); const c1y = cy + (2 / 3) * (qy - cy);
        const c2x = x + (2 / 3) * (qx - x); const c2y = y + (2 / 3) * (qy - y);
        for (const t of cubicExtrema(cx, c1x, c2x, x)) { pts.push({ x: cubicAt(cx, c1x, c2x, x, t), y: cubicAt(cy, c1y, c2y, y, t) }); }
        for (const t of cubicExtrema(cy, c1y, c2y, y)) { pts.push({ x: cubicAt(cx, c1x, c2x, x, t), y: cubicAt(cy, c1y, c2y, y, t) }); }
        cx = x; cy = y; pts.push({ x, y });
        break;
      }
      case 'C': {
        const [x1, y1, x2, y2, x, y] = s.p;
        for (const t of cubicExtrema(cx, x1, x2, x)) { pts.push({ x: cubicAt(cx, x1, x2, x, t), y: cubicAt(cy, y1, y2, y, t) }); }
        for (const t of cubicExtrema(cy, y1, y2, y)) { pts.push({ x: cubicAt(cx, x1, x2, x, t), y: cubicAt(cy, y1, y2, y, t) }); }
        cx = x; cy = y; pts.push({ x, y });
        break;
      }
      case 'Z': cx = sx; cy = sy; break;
      default: break;
    }
  }
  return boxOfPoints(pts);
}

/**
 * Path data drawn in page/parent coordinates as a path node: { x, y, width, height, path: { d, w, h } } with the data moved to its
 * own box (what the pen and "flatten" store). A line without height gets the height 0 and keeps its reference height 1.
 */
export function pathNodeGeometry(d) {
  const b = pathBounds(d);
  const moved = scalePath(d, 1, 1, -b.x, -b.y);
  return {
    x: round(b.x), y: round(b.y), width: round(b.width), height: round(b.height),
    path: { d: moved, w: Math.max(round(b.width, 3), 0.001), h: Math.max(round(b.height, 3), 0.001) },
  };
}

// ---- text styles -------------------------------------------------------------------------------------------------------------------

/** The full text style of a text node (or a partial style): the defaults with the node's values. */
export function textStyleOf(nodeOrStyle) {
  const s = nodeOrStyle?.type === 'text' || nodeOrStyle?.characters !== undefined ? nodeOrStyle.text : nodeOrStyle;
  return { ...DEFAULT_TEXT_STYLE, ...(s && typeof s === 'object' ? s : {}) };
}

const FONT_STACKS = {
  'Inter': "Inter, 'Segoe UI', system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif",
  'system-ui': "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  'Arial': 'Arial, Helvetica, sans-serif',
  'Helvetica': 'Helvetica, Arial, sans-serif',
  'Georgia': "Georgia, 'Times New Roman', Times, serif",
  'Times New Roman': "'Times New Roman', Times, serif",
  'Courier New': "'Courier New', Courier, monospace",
  'Verdana': 'Verdana, Geneva, sans-serif',
  'Roboto': "Roboto, 'Segoe UI', system-ui, Helvetica, Arial, sans-serif",
  'Segoe UI': "'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif",
};

/** The CSS font-family list for a family (system stacks, never a web font). */
export function fontStack(family) {
  const name = String(family || 'Inter').replace(/['"\\;<>]/g, '');
  return FONT_STACKS[name] ?? `'${name}', system-ui, sans-serif`;
}

/** The line height of a style in px (null = auto = 1.2 × the font size). */
export function lineHeightPx(style) {
  const s = textStyleOf(style);
  const lh = Number(s.lineHeight);
  return s.lineHeight != null && lh > 0 ? lh : round(s.fontSize * 1.2, 2);
}

/** The CSS `font` shorthand of a style (canvas measuring, inline editors). */
export function fontCss(style) {
  const s = textStyleOf(style);
  return `${s.italic ? 'italic ' : ''}${clamp(Math.round(s.fontWeight / 100) * 100, 100, 900)} ${s.fontSize}px ${fontStack(s.fontFamily)}`;
}

/** Text as the case of a style shows it (upper, lower, title). */
export function applyTextCase(text, textCase) {
  const s = String(text ?? '');
  switch (textCase) {
    case 'upper': return s.toUpperCase();
    case 'lower': return s.toLowerCase();
    case 'title': return s.replace(/(^|[\s\-–—/(["'])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase());
    default: return s;
  }
}

/** A text style as CSS properties { 'font-family', 'font-size', … } (inspect, inline editing). */
export function textCss(style) {
  const s = textStyleOf(style);
  const css = {
    'font-family': fontStack(s.fontFamily),
    'font-size': `${s.fontSize}px`,
    'font-weight': String(s.fontWeight),
    'line-height': s.lineHeight != null && s.lineHeight > 0 ? `${s.lineHeight}px` : 'normal',
  };
  if (s.italic) { css['font-style'] = 'italic'; }
  if (s.letterSpacing) { css['letter-spacing'] = `${s.letterSpacing}px`; }
  if (s.align && s.align !== 'left') { css['text-align'] = s.align; }
  if (s.decoration === 'underline') { css['text-decoration'] = 'underline'; }
  if (s.decoration === 'strike') { css['text-decoration'] = 'line-through'; }
  if (s.case === 'upper') { css['text-transform'] = 'uppercase'; }
  if (s.case === 'lower') { css['text-transform'] = 'lowercase'; }
  if (s.case === 'title') { css['text-transform'] = 'capitalize'; }
  return css;
}

const WEIGHT_NAMES = {
  100: 'Js.Core.Weight.100', 200: 'Js.Core.Weight.200', 300: 'Js.Core.Weight.300', 400: 'Js.Core.Weight.400', 500: 'Js.Core.Weight.500',
  600: 'Js.Core.Weight.600', 700: 'Js.Core.Weight.700', 800: 'Js.Core.Weight.800', 900: 'Js.Core.Weight.900',
};

/** The name of a font weight ("Regular", "Bold" …). */
export function fontWeightName(weight) {
  const w = clamp(Math.round((Number(weight) || 400) / 100) * 100, 100, 900);
  return t(WEIGHT_NAMES[w]);
}

/** A short description of a text style: "Inter · Bold · 24/32". */
export function textStyleLabel(style) {
  const s = textStyleOf(style);
  const lh = s.lineHeight != null && s.lineHeight > 0 ? `/${round(s.lineHeight, 2)}` : '';
  return `${s.fontFamily} · ${fontWeightName(s.fontWeight)}${s.italic ? ' ' + t('Js.Core.Italic') : ''} · ${round(s.fontSize, 2)}${lh}`;
}

// ---- linked styles -----------------------------------------------------------------------------------------------------------------

export const STYLE_KINDS = Object.freeze(['colors', 'texts', 'effects']);

/** A style by id: { kind: 'colors' | 'texts' | 'effects', style } or null. */
export function findStyle(doc, id) {
  if (!id) { return null; }
  for (const kind of STYLE_KINDS) {
    const style = doc?.styles?.[kind]?.find(s => s?.id === id);
    if (style) { return { kind, style }; }
  }
  return null;
}

/**
 * Links a node to a style and copies the style's values into it (the node keeps the resolved values, FIG-FORMAT):
 * field 'fill' | 'stroke' (a colour style), 'text' (a text style), 'effect' (an effect style); a null style unlinks.
 */
export function linkStyle(node, field, style) {
  const key = { fill: 'fillStyleId', stroke: 'strokeStyleId', text: 'textStyleId', effect: 'effectStyleId' }[field];
  if (!key) { return node; }
  node[key] = style?.id ?? null;
  if (!style) { return node; }
  if (field === 'fill' && style.paint) { node.fills = [clone(style.paint)]; }
  if (field === 'stroke' && style.paint) { node.strokes = [clone(style.paint)]; }
  if (field === 'text' && style.text && node.type === 'text') { node.text = { ...textStyleOf(node), ...clone(style.text) }; }
  if (field === 'effect' && Array.isArray(style.effects)) { node.effects = clone(style.effects); }
  return node;
}

/**
 * Copies the values of the linked styles into every node that uses them (after a style changed); a link to a missing style is
 * cleared. Returns the nodes that changed.
 */
export function syncStyles(doc) {
  const byId = new Map();
  for (const kind of STYLE_KINDS) { for (const s of doc?.styles?.[kind] ?? []) { if (s?.id) { byId.set(s.id, { kind, style: s }); } } }
  const changed = [];
  walk(doc, node => {
    let touched = false;
    // only the field a style sets is compared (never the whole node with its subtree), and written only when it differs
    const check = (key, kind, field, valueOf) => {
      const id = node[key];
      if (!id) { return; }
      const found = byId.get(id);
      if (!found || found.kind !== kind) { node[key] = null; touched = true; return; }
      const value = valueOf(found.style);
      if (value === undefined || deepEqual(node[field], value)) { return; }
      node[field] = value;
      touched = true;
    };
    check('fillStyleId', 'colors', 'fills', s => (s.paint ? [clone(s.paint)] : undefined));
    check('strokeStyleId', 'colors', 'strokes', s => (s.paint ? [clone(s.paint)] : undefined));
    if (node.type === 'text') { check('textStyleId', 'texts', 'text', s => (s.text ? { ...textStyleOf(node), ...clone(s.text) } : undefined)); }
    check('effectStyleId', 'effects', 'effects', s => (Array.isArray(s.effects) ? clone(s.effects) : undefined));
    if (touched) { changed.push(node); }
  });
  return changed;
}

// ---- frame presets -----------------------------------------------------------------------------------------------------------------
// Sizes in px (CSS pixels for devices, 72 dpi points for paper). A preset has a proper `name` (products, paper sizes) or a `key`
// of the text catalog (presetName() reads either).

export const FRAME_PRESETS = Object.freeze([
  {
    group: 'phone', key: 'Js.Core.Preset.Phone', items: [
      { id: 'iphone-16-pro-max', name: 'iPhone 16 Pro Max', width: 440, height: 956 },
      { id: 'iphone-16-pro', name: 'iPhone 16 Pro', width: 402, height: 874 },
      { id: 'iphone-16-plus', name: 'iPhone 16 Plus', width: 430, height: 932 },
      { id: 'iphone-16', name: 'iPhone 16', width: 393, height: 852 },
      { id: 'iphone-15', name: 'iPhone 15', width: 393, height: 852 },
      { id: 'iphone-se', name: 'iPhone SE', width: 375, height: 667 },
      { id: 'iphone-13-mini', name: 'iPhone 13 mini', width: 375, height: 812 },
      { id: 'pixel-9-pro', name: 'Google Pixel 9 Pro', width: 410, height: 914 },
      { id: 'pixel-9', name: 'Google Pixel 9', width: 412, height: 923 },
      { id: 'galaxy-s24', name: 'Samsung Galaxy S24', width: 360, height: 780 },
      { id: 'galaxy-s24-ultra', name: 'Samsung Galaxy S24 Ultra', width: 384, height: 824 },
      { id: 'android-compact', key: 'Js.Core.Preset.AndroidCompact', width: 412, height: 917 },
      { id: 'android-medium', key: 'Js.Core.Preset.AndroidMedium', width: 700, height: 840 },
    ],
  },
  {
    group: 'tablet', key: 'Js.Core.Preset.Tablet', items: [
      { id: 'ipad-mini', name: 'iPad mini 8.3"', width: 744, height: 1133 },
      { id: 'ipad', name: 'iPad 10.9"', width: 820, height: 1180 },
      { id: 'ipad-air-11', name: 'iPad Air 11"', width: 820, height: 1180 },
      { id: 'ipad-air-13', name: 'iPad Air 13"', width: 1024, height: 1366 },
      { id: 'ipad-pro-11', name: 'iPad Pro 11"', width: 834, height: 1210 },
      { id: 'ipad-pro-13', name: 'iPad Pro 13"', width: 1032, height: 1376 },
      { id: 'galaxy-tab-s9', name: 'Samsung Galaxy Tab S9', width: 800, height: 1280 },
      { id: 'surface-pro', name: 'Surface Pro', width: 1440, height: 960 },
      { id: 'android-expanded', key: 'Js.Core.Preset.AndroidExpanded', width: 1280, height: 800 },
    ],
  },
  {
    group: 'desktop', key: 'Js.Core.Preset.Desktop', items: [
      { id: 'desktop', key: 'Js.Core.Preset.DesktopFrame', width: 1440, height: 1024 },
      { id: 'macbook-air', name: 'MacBook Air', width: 1280, height: 832 },
      { id: 'macbook-pro-14', name: 'MacBook Pro 14"', width: 1512, height: 982 },
      { id: 'macbook-pro-16', name: 'MacBook Pro 16"', width: 1728, height: 1117 },
      { id: 'imac', name: 'iMac 24"', width: 2240, height: 1260 },
      { id: 'laptop', key: 'Js.Core.Preset.Laptop', width: 1366, height: 768 },
      { id: 'full-hd', name: 'Full HD 1920 × 1080', width: 1920, height: 1080 },
      { id: 'wide', name: '2560 × 1440', width: 2560, height: 1440 },
      { id: 'tv', key: 'Js.Core.Preset.Tv', width: 1280, height: 720 },
    ],
  },
  {
    group: 'watch', key: 'Js.Core.Preset.Watch', items: [
      { id: 'watch-46', name: 'Apple Watch 46 mm', width: 208, height: 248 },
      { id: 'watch-42', name: 'Apple Watch 42 mm', width: 187, height: 223 },
      { id: 'watch-ultra', name: 'Apple Watch Ultra', width: 205, height: 251 },
      { id: 'wear-os', name: 'Wear OS', width: 227, height: 227 },
    ],
  },
  {
    group: 'social', key: 'Js.Core.Preset.Social', items: [
      { id: 'instagram-post', key: 'Js.Core.Preset.InstagramPost', width: 1080, height: 1080 },
      { id: 'instagram-portrait', key: 'Js.Core.Preset.InstagramPortrait', width: 1080, height: 1350 },
      { id: 'instagram-story', key: 'Js.Core.Preset.InstagramStory', width: 1080, height: 1920 },
      { id: 'facebook-post', key: 'Js.Core.Preset.FacebookPost', width: 1200, height: 630 },
      { id: 'facebook-cover', key: 'Js.Core.Preset.FacebookCover', width: 820, height: 312 },
      { id: 'x-post', key: 'Js.Core.Preset.XPost', width: 1600, height: 900 },
      { id: 'x-header', key: 'Js.Core.Preset.XHeader', width: 1500, height: 500 },
      { id: 'linkedin-post', key: 'Js.Core.Preset.LinkedInPost', width: 1200, height: 627 },
      { id: 'linkedin-banner', key: 'Js.Core.Preset.LinkedInBanner', width: 1584, height: 396 },
      { id: 'youtube-thumbnail', key: 'Js.Core.Preset.YouTubeThumbnail', width: 1280, height: 720 },
      { id: 'youtube-banner', key: 'Js.Core.Preset.YouTubeBanner', width: 2560, height: 1440 },
      { id: 'pinterest-pin', key: 'Js.Core.Preset.PinterestPin', width: 1000, height: 1500 },
      { id: 'open-graph', key: 'Js.Core.Preset.OpenGraph', width: 1200, height: 630 },
    ],
  },
  {
    group: 'paper', key: 'Js.Core.Preset.Paper', items: [
      { id: 'a4', name: 'A4', width: 595, height: 842 },
      { id: 'a5', name: 'A5', width: 420, height: 595 },
      { id: 'a3', name: 'A3', width: 842, height: 1191 },
      { id: 'a6', name: 'A6', width: 298, height: 420 },
      { id: 'letter', name: 'Letter', width: 612, height: 792 },
      { id: 'legal', name: 'Legal', width: 612, height: 1008 },
      { id: 'tabloid', name: 'Tabloid', width: 792, height: 1224 },
      { id: 'din-long', name: 'DIN lang', width: 312, height: 624 },
      { id: 'business-card', key: 'Js.Core.Preset.BusinessCard', width: 241, height: 156 },
    ],
  },
  {
    group: 'presentation', key: 'Js.Core.Preset.Presentation', items: [
      { id: 'slide-16-9', key: 'Js.Core.Preset.Slide169', width: 1920, height: 1080 },
      { id: 'slide-4-3', key: 'Js.Core.Preset.Slide43', width: 1024, height: 768 },
      { id: 'slide-16-10', key: 'Js.Core.Preset.Slide1610', width: 1920, height: 1200 },
    ],
  },
]);

/** The display name of a preset or of a preset group. */
export function presetName(preset) {
  return preset?.key ? t(preset.key) : (preset?.name ?? '');
}

/** A preset by id ({ id, name|key, width, height, group }) or null. */
export function framePreset(id) {
  for (const group of FRAME_PRESETS) {
    const item = group.items.find(i => i.id === id);
    if (item) { return { ...item, group: group.group }; }
  }
  return null;
}
