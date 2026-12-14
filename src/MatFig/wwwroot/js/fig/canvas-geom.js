// Geometry of the canvas (docs/EDITOR.md "canvas.js"): hit testing in page coordinates (rotation, clipping, hidden and locked nodes,
// the virtual children of instances), which node a click selects (the selection context), the frame a drop lands in, the marquee,
// resizing from a handle (Shift keeps the ratio, Alt from the centre), scaling several nodes, rotating, the handles of a selection
// box and their cursors. Pure functions without the DOM (tests/js/canvas-geom.test.mjs).
import * as M from './model.js';
import * as L from './layout.js';
import { pathToContours, flattenContours, insidePolylines, distanceToPolylines, distanceToSegment } from './canvas-pen.js';

// ---- small helpers -----------------------------------------------------------------------------------------------------------------

const EPS = 1e-6;
const inBox = (q, w, h, pad = 0) => q.x >= -pad && q.y >= -pad && q.x <= w + pad && q.y <= h + pad;

/** A point of the parent's coordinates in a node's own coordinates (0…width, 0…height). */
export function toNodeLocal(node, p) {
  const rot = Number(node.rotation) || 0;
  const x = p.x - (Number(node.x) || 0);
  const y = p.y - (Number(node.y) || 0);
  if (!rot) { return { x, y }; }
  const w = Number(node.width) || 0;
  const h = Number(node.height) || 0;
  const r = (-rot * Math.PI) / 180;
  const cx = x - w / 2;
  const cy = y - h / 2;
  return { x: Math.cos(r) * cx - Math.sin(r) * cy + w / 2, y: Math.sin(r) * cx + Math.cos(r) * cy + h / 2 };
}

/** True for the containers whose children a click selects directly: frames and components on the page (the screens). */
export const isScreen = node => !!node && (node.type === 'frame' || node.type === 'component');

/** True when a node shows children (visible ones). */
export const hasVisibleChildren = node => Array.isArray(node?.children) && node.children.some(c => c && c.visible !== false);

// ---- the virtual children of instances (cached per document: documents never change once the store committed them) ---------------

const instanceCache = new WeakMap();

/** The children an instance shows (virtual nodes, layout.js resolveInstanceTree), cached per document. */
export function instanceChildren(doc, instance) {
  let map = instanceCache.get(doc);
  if (!map) { map = new Map(); instanceCache.set(doc, map); }
  const key = instance.id;
  let entry = map.get(key);
  if (!entry || entry.node !== instance) {
    entry = { node: instance, children: L.resolveInstanceTree(doc, instance).children };
    map.set(key, entry);
  }
  return entry.children;
}

/** The children of a node as the canvas sees them: stored ones, or the virtual ones of an instance. */
export const childrenOf = (doc, node) => (node?.type === 'instance' ? instanceChildren(doc, node) : (node?.children ?? []));

// ---- shapes ------------------------------------------------------------------------------------------------------------------------

const pathCache = new Map();   // d → polylines

function pathPolys(node) {
  const d = M.nodePathData(node);
  if (!d) { return []; }
  let polys = pathCache.get(d);
  if (!polys) {
    polys = flattenContours(pathToContours(d));
    if (pathCache.size > 500) { pathCache.clear(); }
    pathCache.set(d, polys);
  }
  return polys;
}

function polygonPolys(node) {
  const w = Number(node.width) || 0;
  const h = Number(node.height) || 0;
  const pts = node.type === 'star' ? M.starPoints(w, h, node.points, node.innerRatio) : M.polygonPoints(w, h, node.sides);
  return [{ points: pts, closed: true }];
}

const hasFill = node => M.visiblePaints(node.fills).length > 0;
const strokeReach = node => (M.visiblePaints(node.strokes).length && Number(node.strokeWidth) > 0 ? Number(node.strokeWidth) : 0);

/** Is the point (node coordinates) on a leaf node? `tol` = the extra reach in page units (a few screen pixels). */
export function hitLeaf(node, q, tol = 0) {
  const w = Number(node.width) || 0;
  const h = Number(node.height) || 0;
  const reach = tol + strokeReach(node);
  const filled = hasFill(node);
  switch (node.type) {
    case 'text':
      return inBox(q, w, h, tol);
    case 'line':
      return distanceToSegment(q, { x: 0, y: 0 }, { x: w, y: 0 }) <= Math.max(reach, tol + (Number(node.strokeWidth) || 0) / 2);
    case 'ellipse': {
      const rx = w / 2;
      const ry = h / 2;
      if (rx < EPS || ry < EPS) { return distanceToSegment(q, { x: 0, y: 0 }, { x: w, y: h }) <= reach; }
      const nx = (q.x - rx) / rx;
      const ny = (q.y - ry) / ry;
      const r = Math.hypot(nx, ny);
      if (filled && r <= 1) { return true; }
      // the distance to the outline, close enough for clicks
      return Math.abs(r - 1) * Math.min(rx, ry) <= Math.max(reach, tol);
    }
    case 'polygon':
    case 'star': {
      const polys = polygonPolys(node);
      if (filled && insidePolylines(polys, q)) { return true; }
      return distanceToPolylines(polys, q) <= Math.max(reach, tol);
    }
    case 'path': {
      const polys = pathPolys(node);
      if (!polys.length) { return inBox(q, w, h, tol); }
      if (filled && insidePolylines(polys, q)) { return true; }
      return distanceToPolylines(polys, q) <= Math.max(reach, tol);
    }
    default: {
      // rect (and anything box-shaped): the inside when filled, else the outline
      if (filled) {
        if (!inBox(q, w, h)) { return inBox(q, w, h, reach) && reach > 0; }
        const r = M.cornerRadii(node);
        return insideRounded(q, w, h, r);
      }
      if (!inBox(q, w, h, Math.max(reach, tol))) { return false; }
      const edge = Math.min(Math.abs(q.x), Math.abs(q.y), Math.abs(w - q.x), Math.abs(h - q.y));
      return edge <= Math.max(reach, tol);
    }
  }
}

function insideRounded(q, w, h, [tl, tr, br, bl]) {
  const corner = (cx, cy, r) => Math.hypot(q.x - cx, q.y - cy) <= r + 0.5;
  if (tl && q.x < tl && q.y < tl) { return corner(tl, tl, tl); }
  if (tr && q.x > w - tr && q.y < tr) { return corner(w - tr, tr, tr); }
  if (br && q.x > w - br && q.y > h - br) { return corner(w - br, h - br, br); }
  if (bl && q.x < bl && q.y > h - bl) { return corner(bl, h - bl, bl); }
  return true;
}

// ---- hit testing -------------------------------------------------------------------------------------------------------------------

/**
 * The nodes under a page point, from the top-level node down to the deepest one hit: [node, …] (virtual nodes inside instances
 * included), or [] for nothing. Hidden nodes are skipped; locked nodes too (clicks go through them) unless `includeLocked`.
 * Frames, components and instances are hit anywhere in their box; children clipped by their frame only inside it.
 * `tolerance` (page units) widens thin lines and outlines.
 */
export function hitTest(doc, page, point, { tolerance = 0, includeLocked = false, list = null } = {}) {
  const visitList = (nodes, p) => {
    for (let i = (nodes?.length ?? 0) - 1; i >= 0; i--) {
      const node = nodes[i];
      if (!node || node.visible === false || (node.locked && !includeLocked)) { continue; }
      const hit = visitNode(node, toNodeLocal(node, p));
      if (hit) { return hit; }
    }
    return null;
  };
  const visitNode = (node, q) => {
    const w = Number(node.width) || 0;
    const h = Number(node.height) || 0;
    if (M.isContainer(node)) {
      const clips = node.type !== 'group' && (node.clipContent ?? node.type === 'frame');
      const inside = inBox(q, w, h);
      if (clips && !inside) { return null; }
      const sub = visitList(childrenOf(doc, node), q);
      if (sub) { return [node, ...sub]; }
      if (node.type === 'group') { return null; }
      return inside ? [node] : null;
    }
    return hitLeaf(node, q, tolerance) ? [node] : null;
  };
  return visitList(list ?? page?.children ?? [], point) ?? [];
}

/**
 * Which node a click selects from a hit path (hitTest): the deepest node whose parent is a selection context – the page, a screen
 * (a frame or component on the page: its children are selected directly), or the parent of a selected node (siblings of the
 * selection). `deep` (Ctrl/Cmd) selects the deepest node. Returns { id } (null for nothing) and, for a click on the empty part of a
 * screen with children, { id: null, screenId } (the background of that screen: a marquee starts there).
 */
export function resolveTarget(doc, path, { selection = [], deep = false } = {}) {
  if (!path?.length) { return { id: null }; }
  if (deep) { return { id: path[path.length - 1].id }; }
  const contexts = new Set();
  for (const id of selection ?? []) {
    const parent = M.parentOf(doc, id);
    if (parent?.type) { contexts.add(parent.id); }
  }
  for (let i = path.length - 1; i >= 1; i--) {
    const parent = path[i - 1];
    if (contexts.has(parent.id) || (i === 1 && isScreen(parent))) { return { id: path[i].id }; }
  }
  const top = path[0];
  if (isScreen(top) && hasVisibleChildren(top) && !(selection ?? []).includes(top.id)) { return { id: null, screenId: top.id }; }
  return { id: top.id };
}

/**
 * The frame a drop at a page point lands in: the deepest visible, unlocked frame or component under the point (groups are looked
 * into, instances are not), or null for the page. `exclude` (a Set of ids) skips nodes and what is inside them; `accept(node)` may
 * refuse a candidate (its parent is tried next).
 */
export function containerAt(doc, page, point, { exclude = null, accept = null } = {}) {
  const visitList = (nodes, p) => {
    for (let i = (nodes?.length ?? 0) - 1; i >= 0; i--) {
      const node = nodes[i];
      if (!node || node.visible === false || node.locked || exclude?.has(node.id)) { continue; }
      if (!(node.type === 'frame' || node.type === 'component' || node.type === 'group')) { continue; }
      const q = toNodeLocal(node, p);
      if (node.type === 'group') {
        const r = visitList(node.children, q);
        if (r) { return r; }
        continue;
      }
      const inside = inBox(q, Number(node.width) || 0, Number(node.height) || 0);
      const clips = node.clipContent ?? node.type === 'frame';
      if (!inside) {
        if (clips) { continue; }
        const r = visitList(node.children, q);
        if (r) { return r; }
        continue;
      }
      const r = visitList(node.children, q);
      if (r) { return r; }
      if (!accept || accept(node)) { return node; }
      return null;
    }
    return null;
  };
  return visitList(page?.children ?? [], point);
}

/** The screen (frame on the page, any rotation) under a page point, or null: the anchor of a comment. */
export function screenAt(page, point) {
  const list = page?.children ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const n = list[i];
    if (n?.type !== 'frame' || n.visible === false) { continue; }
    if (inBox(toNodeLocal(n, point), Number(n.width) || 0, Number(n.height) || 0)) { return n; }
  }
  return null;
}

/**
 * What a marquee selects (page coordinates): inside a screen (`screenId`) its children it touches; on the page the nodes it touches,
 * a screen only when the marquee holds it whole (else its children the marquee touches). Hidden and locked nodes are skipped.
 */
export function marqueeSelect(doc, page, rect, { screenId = null } = {}) {
  const usable = n => n && n.visible !== false && !n.locked;
  const touches = n => {
    const b = M.absoluteBox(doc, n.id);
    return !!b && M.boxesIntersect(b, rect) && b.width + b.height >= 0;
  };
  if (screenId) {
    const screen = M.findNode(doc, screenId);
    return (screen?.children ?? []).filter(n => usable(n) && touches(n)).map(n => n.id);
  }
  const out = [];
  for (const n of page?.children ?? []) {
    if (!usable(n) || !touches(n)) { continue; }
    if (isScreen(n) && hasVisibleChildren(n) && !M.boxContainsBox(rect, M.absoluteBox(doc, n.id))) {
      for (const c of n.children) { if (usable(c) && touches(c)) { out.push(c.id); } }
      continue;
    }
    out.push(n.id);
  }
  return out;
}

// ---- resizing, scaling, rotating ---------------------------------------------------------------------------------------------------

export const HANDLES = Object.freeze(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);

/**
 * A box resized by dragging a handle ('n', 'ne', 'e', … ) to the point u, all in the box's own coordinates (the box spans 0…w0,
 * 0…h0): { x, y, width, height, flipX, flipY }. keepRatio (Shift) keeps w0 : h0, fromCenter (Alt) keeps the centre. Dragging past the
 * opposite edge flips the box (the result is normalised to positive sizes).
 */
export function resizeLocal(w0, h0, handle, u, { keepRatio = false, fromCenter = false } = {}) {
  const moveL = handle.includes('w');
  const moveR = handle.includes('e');
  const moveT = handle.includes('n');
  const moveB = handle.includes('s');
  let x1 = 0; let x2 = w0; let y1 = 0; let y2 = h0;
  if (moveR) { x2 = u.x; if (fromCenter) { x1 = w0 - u.x; } }
  if (moveL) { x1 = u.x; if (fromCenter) { x2 = w0 - u.x; } }
  if (moveB) { y2 = u.y; if (fromCenter) { y1 = h0 - u.y; } }
  if (moveT) { y1 = u.y; if (fromCenter) { y2 = h0 - u.y; } }
  if (keepRatio && w0 > EPS && h0 > EPS) {
    const sx = (x2 - x1) / w0;
    const sy = (y2 - y1) / h0;
    const horizontal = moveL || moveR;
    const vertical = moveT || moveB;
    let s;
    if (horizontal && vertical) { s = Math.max(Math.abs(sx), Math.abs(sy)); } else if (horizontal) { s = Math.abs(sx); } else { s = Math.abs(sy); }
    const w = w0 * s * (horizontal ? Math.sign(sx) || 1 : 1);
    const h = h0 * s * (vertical ? Math.sign(sy) || 1 : 1);
    if (horizontal) {
      if (fromCenter) { x1 = w0 / 2 - w / 2; x2 = w0 / 2 + w / 2; } else if (moveR) { x2 = x1 + w; } else { x1 = x2 - w; }
    } else {
      x1 = w0 / 2 - w / 2; x2 = w0 / 2 + w / 2;
    }
    if (vertical) {
      if (fromCenter) { y1 = h0 / 2 - h / 2; y2 = h0 / 2 + h / 2; } else if (moveB) { y2 = y1 + h; } else { y1 = y2 - h; }
    } else {
      y1 = h0 / 2 - h / 2; y2 = h0 / 2 + h / 2;
    }
  }
  const flipX = x2 < x1;
  const flipY = y2 < y1;
  if (flipX) { [x1, x2] = [x2, x1]; }
  if (flipY) { [y1, y2] = [y2, y1]; }
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1, flipX, flipY };
}

/** The edges a handle moves, per axis, as snapping names them: { x: ['end'], y: [] } … (fromCenter: both edges). */
export function handleEdges(handle, fromCenter = false) {
  const x = handle.includes('e') ? ['end'] : handle.includes('w') ? ['start'] : [];
  const y = handle.includes('s') ? ['end'] : handle.includes('n') ? ['start'] : [];
  if (fromCenter) {
    if (x.length) { x.splice(0, 1, 'start', 'end'); }
    if (y.length) { y.splice(0, 1, 'start', 'end'); }
  }
  return { x, y };
}

/** The absolute matrix of a box (top-left x, y, rotation in degrees around its centre, size w × h). */
export function boxMatrix(cx, cy, w, h, rotation) {
  return M.multiply(M.multiply(M.translation(cx, cy), M.rotation(rotation)), M.translation(-w / 2, -h / 2));
}

/**
 * Several nodes scaled from the box b0 to the box b1 (page coordinates; flips mirror the positions): for each { id, matrix (absolute,
 * before), width, height } → { id, width, height, matrix (absolute, after) }. A rotated node takes the scale of its own axes.
 */
export function scaleNodes(items, b0, b1, { flipX = false, flipY = false } = {}) {
  const sx = b0.width > EPS ? b1.width / b0.width : 1;
  const sy = b0.height > EPS ? b1.height / b0.height : 1;
  const mapX = x => (flipX ? b1.x + (b0.x + b0.width - x) * sx : b1.x + (x - b0.x) * sx);
  const mapY = y => (flipY ? b1.y + (b0.y + b0.height - y) * sy : b1.y + (y - b0.y) * sy);
  return items.map(item => {
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    const c = M.applyMatrix(item.matrix, w / 2, h / 2);
    const rot = M.matrixRotation(item.matrix);
    const r = (rot * Math.PI) / 180;
    const cos = Math.abs(Math.cos(r));
    const sin = Math.abs(Math.sin(r));
    const w2 = w * Math.sqrt(sx * sx * cos * cos + sy * sy * sin * sin);
    const h2 = h * Math.sqrt(sx * sx * sin * sin + sy * sy * cos * cos);
    const rot2 = flipX !== flipY ? -rot : rot;
    return { id: item.id, width: w2, height: h2, matrix: boxMatrix(mapX(c.x), mapY(c.y), w2, h2, rot2) };
  });
}

/** An absolute matrix rotated by `degrees` around a page point. */
export const rotateMatrixAround = (matrix, degrees, pivot) => M.multiply(M.rotation(degrees, pivot.x, pivot.y), matrix);

/** An angle in degrees snapped to steps (Shift: 15°). */
export const snapDegrees = (deg, step = 15) => Math.round(deg / step) * step;

/** The angle of a point around a centre in degrees (clockwise, 0 = to the right). */
export const angleAround = (c, p) => (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;

/** A line node from two points of its parent's coordinates: { x, y, width, rotation }. */
export function lineFromPoints(a, b) {
  const w = Math.hypot(b.x - a.x, b.y - a.y);
  const rotation = w > EPS ? M.normalizeRotation((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI) : 0;
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  return { x: cx - w / 2, y: cy, width: w, rotation };
}

/** The two ends of a line node in page coordinates (from its absolute matrix). */
export function lineEnds(matrix, width) {
  return [M.applyMatrix(matrix, 0, 0), M.applyMatrix(matrix, width, 0)];
}

// ---- handles of a selection box (screen pixels) ------------------------------------------------------------------------------------

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** The positions of the 8 handles of a box given by its corners [tl, tr, br, bl]: { nw, n, ne, e, se, s, sw, w }. */
export function handlePositions(c) {
  const [tl, tr, br, bl] = c;
  return { nw: tl, n: mid(tl, tr), ne: tr, e: mid(tr, br), se: br, s: mid(br, bl), sw: bl, w: mid(bl, tl) };
}

/** True when p is inside the quad of corners (any orientation). */
export function insideQuad(c, p) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = c[i];
    const b = c[(i + 1) % 4];
    const z = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
    if (Math.abs(z) < EPS) { continue; }
    const s = Math.sign(z);
    if (!sign) { sign = s; } else if (s !== sign) { return false; }
  }
  return true;
}

/**
 * What the pointer is over on a selection box (screen pixels, corners [tl, tr, br, bl]): { kind: 'resize', handle } for a handle or
 * an edge, { kind: 'rotate', handle } just outside a corner, or null. `radius` = the grab radius of a handle; `small` drops the
 * middle handles of a short side (the inside moves instead); `rotate: false` without rotation zones.
 */
export function hitHandle(corners, p, { radius = 6, edge = 4, rotateZone = 18, rotate = true, edges = true } = {}) {
  const pos = handlePositions(corners);
  const width = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y);
  const height = Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y);
  const near = (q, r) => Math.hypot(p.x - q.x, p.y - q.y) <= r;
  for (const h of ['nw', 'ne', 'se', 'sw']) { if (near(pos[h], radius)) { return { kind: 'resize', handle: h }; } }
  if (edges) {
    for (const h of ['n', 's']) { if (width >= 24 && near(pos[h], radius)) { return { kind: 'resize', handle: h }; } }
    for (const h of ['e', 'w']) { if (height >= 24 && near(pos[h], radius)) { return { kind: 'resize', handle: h }; } }
    const inside = insideQuad(corners, p);
    const sides = [['n', corners[0], corners[1], width], ['e', corners[1], corners[2], height], ['s', corners[2], corners[3], width], ['w', corners[3], corners[0], height]];
    for (const [h, a, b, len] of sides) {
      // a short side is not grabbed from inside (the inside moves the node)
      if (len < 12 && inside) { continue; }
      if (distanceToSegment(p, a, b) <= edge) { return { kind: 'resize', handle: h }; }
    }
    if (inside) { return null; }
  } else if (insideQuad(corners, p)) {
    return null;
  }
  if (rotate) {
    for (const h of ['nw', 'ne', 'se', 'sw']) { if (near(pos[h], radius + rotateZone)) { return { kind: 'rotate', handle: h }; } }
  }
  return null;
}

/** The CSS resize cursor for a handle of a box with the corners [tl, tr, br, bl] (screen): 'ew-resize' | 'nwse-resize' | … */
export function resizeCursor(corners, handle) {
  const pos = handlePositions(corners);
  const c = mid(corners[0], corners[2]);
  const p = pos[handle];
  let deg = (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
  deg = ((deg % 180) + 180) % 180;
  if (deg < 22.5 || deg >= 157.5) { return 'ew-resize'; }
  if (deg < 67.5) { return 'nwse-resize'; }
  if (deg < 112.5) { return 'ns-resize'; }
  return 'nesw-resize';
}

/** The rotate cursor's step for a corner (0…7, 45° each, 0 = the top-left corner of an unrotated box). */
export function rotateCursorStep(corners, handle) {
  const pos = handlePositions(corners);
  const c = mid(corners[0], corners[2]);
  const p = pos[handle];
  const deg = (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI + 135;   // the top-left corner points to −135°
  return ((Math.round(deg / 45) % 8) + 8) % 8;
}

/** True when an absolute rotation is a multiple of 360° (the node is upright on the page: its edges can snap). */
export const isUpright = deg => Math.abs(((Number(deg) % 360) + 360) % 360) < 0.01 || Math.abs((((Number(deg) % 360) + 360) % 360) - 360) < 0.01;

// ---- auto layout drops -------------------------------------------------------------------------------------------------------------

/**
 * Where a node dropped into an auto layout frame goes: the index among the frame's visible children that are not moving (`skip`, a
 * Set of ids), by the pointer (frame coordinates) along the main axis (wrapping frames: the nearest child). Returns the index in the
 * flow list and the flow list.
 */
export function autoLayoutIndex(frame, q, skip = new Set()) {
  const flow = (frame.children ?? []).filter(c => c && c.visible !== false && !skip.has(c.id));
  const horizontal = frame.layout?.mode === 'horizontal';
  if (frame.layout?.wrap && flow.length) {
    // the child whose box centre is nearest; before or after it by the main axis
    let best = 0;
    let bd = Infinity;
    flow.forEach((c, i) => {
      const b = M.rotatedBounds(c);
      const d = Math.hypot(q.x - (b.x + b.width / 2), q.y - (b.y + b.height / 2));
      if (d < bd) { bd = d; best = i; }
    });
    const b = M.rotatedBounds(flow[best]);
    const after = horizontal ? q.x > b.x + b.width / 2 : q.y > b.y + b.height / 2;
    return { index: best + (after ? 1 : 0), flow };
  }
  let index = 0;
  for (const c of flow) {
    const b = M.rotatedBounds(c);
    const centre = horizontal ? b.x + b.width / 2 : b.y + b.height / 2;
    if ((horizontal ? q.x : q.y) > centre) { index++; }
  }
  return { index, flow };
}

/** Would an instance of `componentId` inside the container `targetId` show itself (a component cycle)? */
export function wouldCycle(doc, componentId, targetId) {
  if (!componentId || !targetId) { return false; }
  const enclosing = new Set(M.pathTo(doc, targetId).filter(n => n.type === 'component').map(n => n.id));
  if (!enclosing.size) { return false; }
  const seen = new Set();
  const uses = id => {
    if (enclosing.has(id)) { return true; }
    if (seen.has(id)) { return false; }
    seen.add(id);
    const comp = M.findNode(doc, id);
    let found = false;
    M.walk(comp, n => { if (!found && n.type === 'instance' && n.componentId && uses(n.componentId)) { found = true; } });
    return found;
  };
  return uses(componentId);
}

/** True when a node (with its subtree) holds an instance whose component encloses `targetId` (moving it there makes a cycle). */
export function subtreeWouldCycle(doc, node, targetId) {
  let cycle = false;
  M.walk(node, n => { if (!cycle && n.type === 'instance' && wouldCycle(doc, n.componentId, targetId)) { cycle = true; } });
  if (!cycle && node?.type === 'component' && targetId) { cycle = M.pathTo(doc, targetId).some(n => n.id === node.id); }
  return cycle;
}
