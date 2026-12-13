// The plan of a floor and the geometry around it (docs/PLAN-FORMAT.md). Pure functions, no DOM: the 2D view, the 3D view, the editor and the public viewer share them.
// Units are centimetres; x to the right, y downwards (seen from above).

export const GRID = 10;             // the default snap of the editor, cm
export const MIN_WALL = 5;          // a wall shorter than this is dropped

export function emptyPlan() {
  return { v: 1, walls: [], openings: [], rooms: [], items: [], underlay: null };
}

/** A plan with every list present (an old or partial plan never breaks a view). */
export function normalizePlan(plan) {
  const p = plan && typeof plan === 'object' ? plan : {};
  return {
    v: 1,
    walls: Array.isArray(p.walls) ? p.walls : [],
    openings: Array.isArray(p.openings) ? p.openings : [],
    rooms: Array.isArray(p.rooms) ? p.rooms : [],
    items: Array.isArray(p.items) ? p.items : [],
    underlay: p.underlay && typeof p.underlay === 'object' ? p.underlay : null,
  };
}

export const clonePlan = plan => structuredClone(plan);

/** A new id, unique enough within a plan: `w-k3f9a`. */
export function uid(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 7)}${Date.now().toString(36).slice(-2)}`;
}

/** What an id is: { kind: 'wall' | 'opening' | 'room' | 'item', obj, index } or null. */
export function findById(plan, id) {
  for (const [kind, list] of [['wall', plan.walls], ['opening', plan.openings], ['room', plan.rooms], ['item', plan.items]]) {
    const index = list.findIndex(o => o.id === id);
    if (index >= 0) { return { kind, obj: list[index], index }; }
  }
  return null;
}

/** Removes the objects with these ids; the openings of a removed wall go with it. */
export function removeIds(plan, ids) {
  const set = new Set(ids);
  plan.walls = plan.walls.filter(w => !set.has(w.id));
  const walls = new Set(plan.walls.map(w => w.id));
  plan.openings = plan.openings.filter(o => !set.has(o.id) && walls.has(o.wall));
  plan.rooms = plan.rooms.filter(r => !set.has(r.id));
  plan.items = plan.items.filter(i => !set.has(i.id));
}

// ---- vectors -------------------------------------------------------------------------------------------------------------------------

export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const scale = (a, s) => [a[0] * s, a[1] * s];
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const round1 = v => Math.round(v * 10) / 10;
export const roundPoint = p => [round1(p[0]), round1(p[1])];

export function rotatePoint(p, center, degrees) {
  const r = degrees * Math.PI / 180;
  const c = Math.cos(r), s = Math.sin(r);
  const dx = p[0] - center[0], dy = p[1] - center[1];
  return [center[0] + dx * c - dy * s, center[1] + dx * s + dy * c];
}

/** The closest point of the segment a–b to p: { point, t (0..1), distance }. */
export function projectOnSegment(p, a, b) {
  const d = sub(b, a);
  const len2 = d[0] * d[0] + d[1] * d[1];
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / len2));
  const point = lerp(a, b, t);
  return { point, t, distance: dist(p, point) };
}

/** Where two infinite lines (a1–a2, b1–b2) cross, or null when they are parallel. */
export function lineIntersection(a1, a2, b1, b2) {
  const d = (a1[0] - a2[0]) * (b1[1] - b2[1]) - (a1[1] - a2[1]) * (b1[0] - b2[0]);
  if (Math.abs(d) < 1e-9) { return null; }
  const t = ((a1[0] - b1[0]) * (b1[1] - b2[1]) - (a1[1] - b1[1]) * (b1[0] - b2[0])) / d;
  return lerp(a1, a2, t);
}

// ---- walls ----------------------------------------------------------------------------------------------------------------------------

export const wallLength = w => dist(w.a, w.b);

/** The unit direction from a to b. */
export function wallDir(w) {
  const len = wallLength(w) || 1;
  return [(w.b[0] - w.a[0]) / len, (w.b[1] - w.a[1]) / len];
}

/** The unit normal (−dy, dx): the RIGHT-hand side when you walk from a to b on the screen (y down). A door with flip = false swings to this side. */
export function wallNormal(w) {
  const d = wallDir(w);
  return [-d[1], d[0]];
}

export const wallAngle = w => Math.atan2(w.b[1] - w.a[1], w.b[0] - w.a[0]) * 180 / Math.PI;

export function pointOnWall(w, at) {
  return add(w.a, scale(wallDir(w), at));
}

/** The four corners of the wall as a rectangle (no joints): a+n, b+n, b−n, a−n. */
export function wallCorners(w) {
  const n = scale(wallNormal(w), (w.t || 12) / 2);
  return [add(w.a, n), add(w.b, n), sub(w.b, n), sub(w.a, n)];
}

/** The height of a wall: its own, or the ceiling height of the floor. */
export const wallHeight = (w, ceiling) => (w.h && w.h > 0 ? w.h : ceiling || 250);

/** Start and end of an opening along its wall (cm from a), kept inside the wall. */
export function openingSpan(wall, o) {
  const len = wallLength(wall);
  const width = Math.min(o.w || 90, len);
  const start = Math.max(0, Math.min(len - width, (o.at ?? len / 2) - width / 2));
  return { start, end: start + width, center: start + width / 2 };
}

/** The walls that end (within tolerance) at point p, with which end: [{ wall, end: 'a' | 'b' }]. */
export function wallsAt(plan, p, tolerance = 1) {
  const result = [];
  for (const wall of plan.walls) {
    if (dist(wall.a, p) <= tolerance) { result.push({ wall, end: 'a' }); }
    else if (dist(wall.b, p) <= tolerance) { result.push({ wall, end: 'b' }); }
  }
  return result;
}

/** The nearest end of a wall within radius (cm), or null: { point, wall, end }. */
export function nearestEndpoint(plan, p, radius, excludeIds = []) {
  let best = null;
  for (const wall of plan.walls) {
    if (excludeIds.includes(wall.id)) { continue; }
    for (const end of ['a', 'b']) {
      const d = dist(wall[end], p);
      if (d <= radius && (!best || d < best.distance)) { best = { point: wall[end], wall, end, distance: d }; }
    }
  }
  return best;
}

/** The nearest wall to p within radius (cm): { wall, at (cm from a), point, distance } or null. */
export function nearestWall(plan, p, radius, excludeIds = []) {
  let best = null;
  for (const wall of plan.walls) {
    if (excludeIds.includes(wall.id)) { continue; }
    const hit = projectOnSegment(p, wall.a, wall.b);
    if (hit.distance <= radius + (wall.t || 12) / 2 && (!best || hit.distance < best.distance)) {
      best = { wall, at: hit.t * wallLength(wall), point: hit.point, distance: hit.distance };
    }
  }
  return best;
}

// ---- polygons (rooms) ----------------------------------------------------------------------------------------------------------------

/** The signed area (cm²): positive when the corners run clockwise on the screen (y down). */
export function signedArea(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

export const polygonArea = pts => Math.abs(signedArea(pts));

/** The area in m². */
export const areaM2 = pts => polygonArea(pts) / 10000;

export function polygonPerimeter(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) { sum += dist(pts[i], pts[(i + 1) % pts.length]); }
  return sum;
}

/** The centre of gravity (the mean of the corners for a degenerate polygon). */
export function centroid(pts) {
  const a = signedArea(pts);
  if (Math.abs(a) < 1e-6) {
    const s = pts.reduce((acc, p) => add(acc, p), [0, 0]);
    return scale(s, 1 / Math.max(1, pts.length));
  }
  let cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const f = p[0] * q[1] - q[0] * p[1];
    cx += (p[0] + q[0]) * f;
    cy += (p[1] + q[1]) * f;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

/**
 * A point well inside the polygon for its label: the centroid when it is inside, else the middle of the widest horizontal run through the vertical centre
 * (an L-shaped room keeps its label inside).
 */
export function labelPoint(pts) {
  const c = centroid(pts);
  if (pointInPolygon(c, pts)) { return c; }
  const b = bounds(pts);
  let best = c, bestWidth = -1;
  for (let k = 1; k < 10; k++) {
    const y = b.minY + (b.maxY - b.minY) * k / 10;
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      if ((p[1] <= y && q[1] > y) || (q[1] <= y && p[1] > y)) { xs.push(p[0] + (y - p[1]) / (q[1] - p[1]) * (q[0] - p[0])); }
    }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > bestWidth) { bestWidth = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, y]; }
    }
  }
  return best;
}

export function pointInPolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) { inside = !inside; }
  }
  return inside;
}

export function bounds(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p[0] < minX) { minX = p[0]; }
    if (p[1] < minY) { minY = p[1]; }
    if (p[0] > maxX) { maxX = p[0]; }
    if (p[1] > maxY) { maxY = p[1]; }
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** The rectangle of four corners from two opposite corners (clockwise on the screen). */
export function rectPoints(a, b) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

// ---- items (furniture) ---------------------------------------------------------------------------------------------------------------

/** The four corners of a piece of furniture, rotated about its centre. */
export function itemCorners(item) {
  const hw = item.w / 2, hd = item.d / 2, c = [item.x, item.y];
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(p => rotatePoint(add(c, p), c, item.r || 0));
}

export function itemContains(item, p) {
  const local = rotatePoint(p, [item.x, item.y], -(item.r || 0));
  return Math.abs(local[0] - item.x) <= item.w / 2 && Math.abs(local[1] - item.y) <= item.d / 2;
}

export const normalizeAngle = deg => ((Math.round(deg * 10) / 10) % 360 + 360) % 360;

// ---- the whole plan ------------------------------------------------------------------------------------------------------------------

/** Everything drawn: the walls (with their thickness), the rooms, the items, the underlay is not counted. Null for an empty plan. */
export function planBounds(plan) {
  const pts = [];
  for (const w of plan.walls) { pts.push(...wallCorners(w)); }
  for (const r of plan.rooms) { pts.push(...r.pts); }
  for (const i of plan.items) { pts.push(...itemCorners(i)); }
  return pts.length ? bounds(pts) : null;
}

/** The room a point lies in (the smallest one when rooms overlap), or null. */
export function roomAt(plan, p) {
  let best = null;
  for (const room of plan.rooms) {
    if (room.pts.length >= 3 && pointInPolygon(p, room.pts) && (!best || polygonArea(room.pts) < polygonArea(best.pts))) { best = room; }
  }
  return best;
}

/** The living area of the plan (m²): every room except balcony and garage, balconies counted at a quarter (as the German WoFlV does for most). */
export function livingArea(plan) {
  let sum = 0;
  for (const r of plan.rooms) {
    if (r.pts.length < 3 || r.type === 'garage') { continue; }
    sum += areaM2(r.pts) * (r.type === 'balcony' ? 0.25 : 1);
  }
  return sum;
}

export function totalArea(plan) {
  return plan.rooms.reduce((s, r) => s + (r.pts.length >= 3 ? areaM2(r.pts) : 0), 0);
}

// ---- snapping ------------------------------------------------------------------------------------------------------------------------

export const snapValue = (v, step) => (step > 0 ? Math.round(v / step) * step : v);
export const snapPoint = (p, step) => [snapValue(p[0], step), snapValue(p[1], step)];

/** Point b moved so that the line from a runs at a multiple of stepDeg (Shift in the editor: free). */
export function snapAngle(a, b, stepDeg = 15) {
  const len = dist(a, b);
  if (len === 0) { return b; }
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const step = stepDeg * Math.PI / 180;
  const snapped = Math.round(angle / step) * step;
  return [a[0] + Math.cos(snapped) * len, a[1] + Math.sin(snapped) * len];
}

// ---- formatting ----------------------------------------------------------------------------------------------------------------------

const lang = () => (document.documentElement.getAttribute('lang') || 'en').slice(0, 2);

/** 4,25 m (≥ 1 m) or 85 cm. */
export function formatLength(cm, language = lang()) {
  const abs = Math.abs(cm);
  if (abs >= 100) { return `${(cm / 100).toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`; }
  return `${Math.round(cm).toLocaleString(language)} cm`;
}

/** 18,4 m² from an area in m². */
export function formatArea(m2, language = lang()) {
  return `${m2.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} m²`;
}

// ---- the catalog (the JSON block #plan-catalog, Services/Plans/Catalog.cs) -----------------------------------------------------------

let catalogCache = null;

/** { groups, items, rooms, floorings, openings } with labels in the language of the page. */
export function catalog() {
  if (!catalogCache) {
    const el = document.getElementById('plan-catalog');
    try { catalogCache = el ? JSON.parse(el.textContent) : null; } catch { catalogCache = null; }
    catalogCache = catalogCache || { groups: [], items: [], rooms: [], floorings: [], openings: [] };
  }
  return catalogCache;
}

export const catalogItem = kind => catalog().items.find(i => i.kind === kind) || null;
export const roomType = type => catalog().rooms.find(r => r.type === type) || catalog().rooms.find(r => r.type === 'other') || { type: 'other', label: '', tint: '#f0eeeb', floor: 'oak' };
export const flooring = id => catalog().floorings.find(f => f.id === id) || { id, label: id, color: '#c8a67a' };
export const openingType = type => catalog().openings.find(o => o.type === type) || { type, label: type, door: true };
export const isDoor = type => type === 'door' || type === 'doubleDoor' || type === 'slidingDoor' || type === 'opening';

/** A new item of a kind at a point, with the sizes and colour of the catalog. */
export function newItem(kind, at) {
  const c = catalogItem(kind) || { w: 60, d: 60, h: 80, color: '#b9b4ab', elev: 0 };
  const item = { id: uid('i'), kind, x: round1(at[0]), y: round1(at[1]), r: 0, w: c.w, d: c.d, h: c.h, color: c.color };
  if (c.elev) { item.elev = c.elev; }
  return item;
}

/** A new opening of a type in a wall at a distance from a, with the usual sizes. */
export function newOpening(type, wall, at) {
  const sizes = {
    door: { w: 88, h: 210, sill: 0 }, doubleDoor: { w: 150, h: 210, sill: 0 }, slidingDoor: { w: 120, h: 210, sill: 0 }, opening: { w: 100, h: 210, sill: 0 },
    window: { w: 120, h: 130, sill: 90 }, windowFloor: { w: 120, h: 220, sill: 0 },
  }[type] || { w: 90, h: 210, sill: 0 };
  return { id: uid('o'), wall: wall.id, type, at: round1(at), w: sizes.w, h: sizes.h, sill: sizes.sill, flip: false, side: false };
}

/** A new room from its corners, named after its type. */
export function newRoom(type, pts) {
  const t = roomType(type);
  return { id: uid('r'), name: t.label, type: t.type, pts: pts.map(roundPoint), floor: t.floor, wall: '#f3f0ea' };
}

// ---- wall faces (finishes) -----------------------------------------------------------------------------------------------------------

export const wallFinish = id => catalog().finishes?.find(f => f.id === id) || { id, label: id, color: '#f3f0ea', group: 'paint', ownColor: false };

/** The room on one side of a wall ('n' = towards wallNormal, 'o' = the other side), looked for just beyond the face at the middle of the wall; null outside. */
export function roomBeside(plan, wall, side) {
  const len = wallLength(wall);
  const d = wallDir(wall), n = wallNormal(wall);
  const off = ((wall.t || 12) / 2 + 8) * (side === 'n' ? 1 : -1);
  for (const along of [len / 2, len / 4, len * 3 / 4]) {
    const p = [wall.a[0] + d[0] * along + n[0] * off, wall.a[1] + d[1] * along + n[1] * off];
    const room = roomAt(plan, p);
    if (room) { return room; }
  }
  return null;
}

/** What a wall face shows: its own finish, else the finish and colour of the room beside it, else the outside plaster. { finish, color, own, room } */
export function faceOf(plan, wall, side) {
  const own = wall.sides?.[side];
  const room = roomBeside(plan, wall, side);
  if (own?.finish) { return { finish: own.finish, color: own.color, own: true, room }; }
  if (room) { return { finish: room.finish || 'paint', color: room.wall || '#f3f0ea', own: false, room }; }
  return { finish: 'plaster', color: '#f4f2ee', own: false, room: null };
}
