// The plan of a floor in SVG and every tool on it (docs/EDITOR.md, view2d.js). The store owns the plan; this view draws it and changes it only through the store.
//
//   const view = createView2d(host, store, { readonly, imageUrl, onStatus, onToolEnd, onOpen });
//   view.setTool('wall'); view.zoomToFit(); const svg = view.exportSvg();
//
// Layers, bottom to top: the grid (screen coordinates), then in plan coordinates: the underlay picture, the rooms, the walls (one dark shape with mitred joints and
// gaps for the openings), the openings, the furniture, the labels, the hover, the selection with its handles, the preview of the tool.
// Plan coordinates are centimetres (x right, y down); view.s is pixels per centimetre. Strokes never scale (vector-effect), labels and handles keep their size on screen.
// No inline style attributes (CSP style-src 'self'): colours come from css/plan2d.css through classes, or from presentation attributes.
import * as M from './model.js';
import { t } from './texts.js';
import { symbol } from './symbols2d.js';

const NS = 'http://www.w3.org/2000/svg';
const MIN_S = 0.03;
const MAX_S = 8;
const HANDLE = 7;            // px, radius of a handle (a mouse)
const HANDLE_TOUCH = 11;     // px, radius of a handle (a finger)
const HIT = 9;               // px, tolerance of a hit (a mouse)
const HIT_TOUCH = 15;        // px, tolerance of a hit (a finger)
const DRAG = 4;              // px a pointer moves before a press becomes a drag
const DOUBLE_MS = 380;
const ITEM_DROP_TYPE = 'application/x-matfig-item';

/** Pieces that do not turn their back to a wall by themselves when they come near one. */
const FREE_STANDING = new Set(['rug', 'rugRound', 'plant', 'floorLamp', 'pendantLamp', 'coffeeTable', 'sideTable', 'diningTable', 'diningTableRound', 'chair', 'barStool',
  'officeChair', 'kitchenIsland', 'column']);

const VE = 'vector-effect="non-scaling-stroke"';
const f = v => Math.round(v * 100) / 100;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ptsAttr = list => list.map(p => `${f(p[0])},${f(p[1])}`).join(' ');
const pathOf = list => (list.length ? `M${list.map(p => `${f(p[0])},${f(p[1])}`).join('L')}Z` : '');
const isColor = c => /^#[0-9a-f]{6}$/i.test(c || '');

// ---- wall geometry (shared by the screen and the export) -------------------------------------------------------------------------------

function endpointIndex(plan) {
  const map = new Map();
  const key = p => `${Math.round(p[0] * 2)}:${Math.round(p[1] * 2)}`;
  for (const w of plan.walls) {
    if (M.wallLength(w) < 0.5) { continue; }
    for (const end of ['a', 'b']) {
      const k = key(w[end]);
      if (!map.has(k)) { map.set(k, []); }
      map.get(k).push({ w, end });
    }
  }
  return { at: p => map.get(key(p)) || [] };
}

function outward(w, end) {
  const p = w[end], q = end === 'a' ? w.b : w.a;
  const len = M.dist(p, q) || 1;
  return [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
}

/**
 * The corners of a wall at one end, seen from that end along the wall: left (on the side of the normal of the outward direction), right, and the joint point
 * itself when other walls meet there (it closes the gap between three or more walls). Two walls meet in a mitre; a free end is square.
 */
function joint(w, end, index) {
  const p = w[end];
  const d = outward(w, end), n = [-d[1], d[0]], h = (w.t || 12) / 2;
  const leftBase = M.add(p, M.scale(n, h)), rightBase = M.sub(p, M.scale(n, h));
  const all = index.at(p);
  if (all.length < 2) { return { left: leftBase, right: rightBase, p: null }; }
  const list = all.map(e => {
    const dd = outward(e.w, e.end);
    return { w: e.w, d: dd, n: [-dd[1], dd[0]], h: (e.w.t || 12) / 2, angle: Math.atan2(dd[1], dd[0]) };
  }).sort((a, b) => a.angle - b.angle);
  const i = list.findIndex(e => e.w === w);
  if (i < 0) { return { left: leftBase, right: rightBase, p: null }; }
  const next = list[(i + 1) % list.length], prev = list[(i - 1 + list.length) % list.length];
  const limit = 4 * Math.max(h, next.h, prev.h);
  const miter = (p1, d1, p2, d2) => {
    const q = M.lineIntersection(p1, M.add(p1, d1), p2, M.add(p2, d2));
    return q && M.dist(q, p1) <= limit ? q : null;
  };
  const left = miter(leftBase, d, M.sub(p, M.scale(next.n, next.h)), next.d) || leftBase;
  const right = miter(rightBase, d, M.add(p, M.scale(prev.n, prev.h)), prev.d) || rightBase;
  return { left, right, p };
}

/** The solid pieces of a wall between its openings, each a polygon with the joints at the real ends of the wall. */
function wallPieces(w, plan, index) {
  const len = M.wallLength(w);
  if (len < 0.5) { return []; }
  const spans = plan.openings.filter(o => o.wall === w.id).map(o => M.openingSpan(w, o)).sort((a, b) => a.start - b.start);
  const ranges = [];
  let cur = 0;
  for (const s of spans) {
    if (s.start > cur + 0.5) { ranges.push([cur, s.start]); }
    cur = Math.max(cur, s.end);
  }
  if (len > cur + 0.5) { ranges.push([cur, len]); }
  const n = M.wallNormal(w), h = (w.t || 12) / 2;
  const jA = joint(w, 'a', index), jB = joint(w, 'b', index);
  return ranges.map(([s0, s1]) => {
    const A = M.pointOnWall(w, s0), B = M.pointOnWall(w, s1);
    const atA = s0 < 0.5, atB = s1 > len - 0.5;
    const poly = [atA ? jA.left : M.add(A, M.scale(n, h)), atB ? jB.right : M.add(B, M.scale(n, h))];
    if (atB && jB.p) { poly.push(jB.p); }
    poly.push(atB ? jB.left : M.sub(B, M.scale(n, h)), atA ? jA.right : M.sub(A, M.scale(n, h)));
    if (atA && jA.p) { poly.push(jA.p); }
    return { poly: M.signedArea(poly) < 0 ? poly.reverse() : poly, s0, s1 };
  });
}

/** The rectangle along a wall from distance s0 to s1, with half the thickness hh on both sides. */
function wallQuad(w, s0, s1, hh) {
  const n = M.wallNormal(w);
  const A = M.pointOnWall(w, s0), B = M.pointOnWall(w, s1);
  return [M.add(A, M.scale(n, hh)), M.add(B, M.scale(n, hh)), M.sub(B, M.scale(n, hh)), M.sub(A, M.scale(n, hh))];
}

function arcPath(center, from, to, r) {
  const u = M.sub(from, center), v = M.sub(to, center);
  const sweep = u[0] * v[1] - u[1] * v[0] > 0 ? 1 : 0;
  return `M${f(from[0])},${f(from[1])}A${f(r)},${f(r)} 0 0 ${sweep} ${f(to[0])},${f(to[1])}`;
}

/** An opening: the threshold or the window frame in the gap, the door leaf with its swing, the sliding panels. */
function openingMarkup(w, o) {
  const len = M.wallLength(w);
  if (len < 1) { return ''; }
  const span = M.openingSpan(w, o);
  const n = M.wallNormal(w), d = M.wallDir(w), h = (w.t || 12) / 2;
  const width = span.end - span.start;
  const J0 = M.pointOnWall(w, span.start), J1 = M.pointOnWall(w, span.end);
  const frame = wallQuad(w, span.start, span.end, h);
  let s = '';
  if (o.type === 'window' || o.type === 'windowFloor') {
    s += `<polygon points="${ptsAttr(frame)}" class="mr-p-window" ${VE}/>`;
    for (const k of o.type === 'windowFloor' ? [-0.32, 0, 0.32] : [-0.22, 0.22]) {
      const a = M.add(J0, M.scale(n, h * k * 2)), b = M.add(J1, M.scale(n, h * k * 2));
      s += `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" class="mr-p-glass" ${VE}/>`;
    }
    return s;
  }
  s += `<polygon points="${ptsAttr(frame)}" class="mr-p-threshold" ${VE}/>`;
  const sv = M.scale(n, o.flip ? -1 : 1);
  const leaf = (hinge, toward, leafW) => {
    const hf = M.add(hinge, M.scale(sv, h));
    const tip = M.add(hf, M.scale(sv, leafW));
    const closed = M.add(M.add(hinge, M.scale(toward, leafW)), M.scale(sv, h));
    const thick = Math.min(4, leafW * 0.06);
    const side = M.scale(toward, thick);
    const body = [hf, tip, M.add(tip, side), M.add(hf, side)];
    return `<path d="${arcPath(hf, tip, closed, leafW)}" class="mr-p-arc" ${VE}/><polygon points="${ptsAttr(body)}" class="mr-p-leaf" ${VE}/>`;
  };
  if (o.type === 'door') {
    s += o.side ? leaf(J1, M.scale(d, -1), width) : leaf(J0, d, width);
  } else if (o.type === 'doubleDoor') {
    s += leaf(J0, d, width / 2) + leaf(J1, M.scale(d, -1), width / 2);
  } else if (o.type === 'slidingDoor') {
    const pw = width * 0.56, th = Math.max(2, h * 0.32);
    const p1 = wallQuad(w, span.start, span.start + pw, th).map(p => M.add(p, M.scale(n, th * 0.6)));
    const p2 = wallQuad(w, span.end - pw, span.end, th).map(p => M.sub(p, M.scale(n, th * 0.6)));
    s += `<polygon points="${ptsAttr(p1)}" class="mr-p-leaf" ${VE}/><polygon points="${ptsAttr(p2)}" class="mr-p-leaf" ${VE}/>`;
    const arrowA = M.add(M.pointOnWall(w, span.start + width * 0.3), M.scale(n, h + 6)), arrowB = M.add(M.pointOnWall(w, span.start + width * 0.7), M.scale(n, h + 6));
    s += `<line x1="${f(arrowA[0])}" y1="${f(arrowA[1])}" x2="${f(arrowB[0])}" y2="${f(arrowB[1])}" class="mr-p-arc" ${VE}/>`;
  } else {
    // a passage: the line of the lintel on both faces
    for (const k of [1, -1]) {
      const a = M.add(J0, M.scale(n, h * k)), b = M.add(J1, M.scale(n, h * k));
      s += `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" class="mr-p-arc" ${VE}/>`;
    }
  }
  return s;
}

function itemMarkup(it, extraClass = '') {
  const color = isColor(it.color) ? it.color : '#b9b4ab';
  const tr = `translate(${f(it.x)} ${f(it.y)})${it.r ? ` rotate(${f(it.r)})` : ''}`;
  return `<g transform="${tr}" class="mr-p-item${it.elev > 0 ? ' mr-p-item--high' : ''}${extraClass}" data-id="${esc(it.id)}">${symbol(it.kind, it.w, it.d, color)}</g>`;
}

function roomFill(room) {
  return M.roomType(room.type).tint || '#f0eeeb';
}

// the static content (rooms, walls, openings, items) as markup strings
function contentMarkup(plan) {
  const index = endpointIndex(plan);
  const walls = new Map(plan.walls.map(w => [w.id, w]));
  let rooms = '';
  for (const r of plan.rooms) {
    if (r.pts.length < 3) { continue; }
    rooms += `<path d="${pathOf(r.pts)}" fill="${roomFill(r)}" class="mr-p-room" data-id="${esc(r.id)}"/>`;
  }
  let body = '';
  for (const w of plan.walls) {
    for (const piece of wallPieces(w, plan, index)) { body += pathOf(piece.poly); }
  }
  const wallsMarkup = body ? `<path d="${body}" class="mr-p-walls" fill-rule="nonzero"/>` : '';
  let openings = '';
  for (const o of plan.openings) {
    const w = walls.get(o.wall);
    if (w) { openings += `<g class="mr-p-opening" data-id="${esc(o.id)}">${openingMarkup(w, o)}</g>`; }
  }
  // low pieces first (a rug under the table), then the rest, then what hangs on the wall
  const order = [...plan.items].sort((a, b) => layerOf(a) - layerOf(b));
  const items = order.map(it => itemMarkup(it)).join('');
  return { rooms, walls: wallsMarkup, openings, items, index };
}

const layerOf = it => (it.kind === 'rug' || it.kind === 'rugRound' ? 0 : it.elev > 0 ? 2 : 1);

/** The length label of every wall inside its body (when it fits), the name and area of every room. Sizes in plan units for a scale of s px/cm. */
function labelsMarkup(plan, s, index, { wallLengths = true } = {}) {
  let out = '';
  for (const r of plan.rooms) {
    if (r.pts.length < 3) { continue; }
    const b = M.bounds(r.pts);
    const minScreen = Math.min(b.width, b.height) * s;
    if (minScreen < 22) { continue; }
    const at = M.labelPoint(r.pts);
    const fs = 12.5 / s, fa = 11 / s;
    const area = M.formatArea(M.areaM2(r.pts));
    const halo = `stroke-width="${f(3 / s)}"`;
    if (minScreen >= 44 && r.name) {
      out += `<text x="${f(at[0])}" y="${f(at[1] - fs * 0.15)}" font-size="${f(fs)}" class="mr-p-label-name" ${halo}>${esc(r.name)}</text>`;
      out += `<text x="${f(at[0])}" y="${f(at[1] + fa * 1.1)}" font-size="${f(fa)}" class="mr-p-label-area" ${halo}>${esc(area)}</text>`;
    } else {
      out += `<text x="${f(at[0])}" y="${f(at[1] + fa * 0.35)}" font-size="${f(fa)}" class="mr-p-label-area" ${halo}>${esc(area)}</text>`;
    }
  }
  if (wallLengths) {
    for (const w of plan.walls) {
      const th = (w.t || 12) * s;
      if (th < 12.5) { continue; }
      const pieces = wallPieces(w, plan, index);
      const longest = pieces.reduce((best, p) => (!best || p.s1 - p.s0 > best.s1 - best.s0 ? p : best), null);
      if (!longest) { continue; }
      const text = M.formatLength(M.wallLength(w));
      const fs = Math.min(10, th * 0.62) / s;
      if ((longest.s1 - longest.s0) * s < text.length * fs * s * 0.62 + 16) { continue; }
      const mid = M.pointOnWall(w, (longest.s0 + longest.s1) / 2);
      let angle = M.wallAngle(w);
      if (angle > 90.01 || angle < -89.99) { angle += 180; }
      out += `<text x="${f(mid[0])}" y="${f(mid[1])}" dy="${f(fs * 0.36)}" font-size="${f(fs)}" transform="rotate(${f(angle)} ${f(mid[0])} ${f(mid[1])})" class="mr-p-wlen">${esc(text)}</text>`;
    }
  }
  return out;
}

/** A label in a rounded box (lengths while drawing, dimensions). quiet: the light box. */
function pill(p, text, s, { quiet = false, fs = 11 } = {}) {
  const size = fs / s;
  const w = (String(text).length * fs * 0.6 + 14) / s, h = (fs + 9) / s;
  return `<g class="mr-p-pill${quiet ? ' mr-p-pill--quiet' : ''}"><rect x="${f(p[0] - w / 2)}" y="${f(p[1] - h / 2)}" width="${f(w)}" height="${f(h)}" rx="${f(h / 2)}"/>`
    + `<text x="${f(p[0])}" y="${f(p[1] + size * 0.36)}" font-size="${f(size)}">${esc(text)}</text></g>`;
}

/** A dimension line from a to b, moved by off (a vector), with extension lines, ticks and the length in a box. */
function dimLine(a, b, off, s, { text = null, quiet = true } = {}) {
  const A = M.add(a, off), B = M.add(b, off);
  const len = M.dist(a, b);
  if (len < 1) { return ''; }
  const d = M.scale(M.sub(b, a), 1 / len);
  const tick = M.scale([d[0] + -d[1], d[1] + d[0]], 4 / s);
  const offLen = Math.hypot(off[0], off[1]) || 1;
  const offDir = M.scale(off, 1 / offLen);
  const ext = (p, P) => { const q = M.add(p, M.scale(offDir, 3 / s)); const Q = M.add(P, M.scale(offDir, 4 / s)); return `<line x1="${f(q[0])}" y1="${f(q[1])}" x2="${f(Q[0])}" y2="${f(Q[1])}" class="mr-p-dim mr-p-dim--ext" ${VE}/>`; };
  let out = `<line x1="${f(A[0])}" y1="${f(A[1])}" x2="${f(B[0])}" y2="${f(B[1])}" class="mr-p-dim" ${VE}/>`;
  out += ext(a, A) + ext(b, B);
  for (const P of [A, B]) {
    out += `<line x1="${f(P[0] - tick[0])}" y1="${f(P[1] - tick[1])}" x2="${f(P[0] + tick[0])}" y2="${f(P[1] + tick[1])}" class="mr-p-dim mr-p-dim--tick" ${VE}/>`;
  }
  return out + pill(M.lerp(A, B, 0.5), text ?? M.formatLength(len), s, { quiet, fs: 10.5 });
}

/** The side of a wall that faces away from the rooms (+1 = the normal), for its dimension line. */
function outerSide(plan, w) {
  const n = M.wallNormal(w), mid = M.lerp(w.a, w.b, 0.5), off = (w.t || 12) / 2 + 25;
  const inPlus = !!M.roomAt(plan, M.add(mid, M.scale(n, off)));
  const inMinus = !!M.roomAt(plan, M.sub(mid, M.scale(n, off)));
  if (inPlus !== inMinus) { return { side: inPlus ? -1 : 1, outer: true }; }
  const b = M.planBounds(plan);
  if (!b) { return { side: 1, outer: false }; }
  const c = [b.minX + b.width / 2, b.minY + b.height / 2];
  const away = (mid[0] - c[0]) * n[0] + (mid[1] - c[1]) * n[1] >= 0 ? 1 : -1;
  return { side: away, outer: !inPlus && !inMinus };
}

// ---- changes of the plan (pure, on a draft) -------------------------------------------------------------------------------------------

/** After a wall changed: its openings keep their place in the room (their centre projected onto the new wall), kept inside it. */
function reprojectOpenings(plan, wallId, oldWall) {
  const w = plan.walls.find(x => x.id === wallId);
  if (!w) { return; }
  const len = M.wallLength(w);
  for (const o of plan.openings) {
    if (o.wall !== wallId) { continue; }
    const center = M.pointOnWall(oldWall, M.openingSpan(oldWall, o).center);
    const hit = M.projectOnSegment(center, w.a, w.b);
    const half = Math.min(o.w || 90, len) / 2;
    o.at = M.round1(clamp(hit.t * len, half, Math.max(half, len - half)));
  }
}

/** The wall (other than the excluded ones) whose body (not an end) a point lies on, or null: a T junction. */
function wallUnder(plan, p, excludeIds) {
  for (const w of plan.walls) {
    if (excludeIds.has(w.id)) { continue; }
    const hit = M.projectOnSegment(p, w.a, w.b);
    if (hit.distance < 0.6 && hit.t > 0.001 && hit.t < 0.999) { return w; }
  }
  return null;
}

/** Whether a wall end meets anything: the end of another wall or the body of one. */
function endConnected(plan, w, end) {
  return plan.walls.some(o => o.id !== w.id && (M.dist(o.a, w[end]) < 0.6 || M.dist(o.b, w[end]) < 0.6))
    || !!wallUnder(plan, w[end], new Set([w.id]));
}

/**
 * Moves the selected objects by delta: walls with their openings, rooms, items. The ends of other walls that met a moved wall follow it: an end at an end moves along,
 * an end on its body (a T) slides along its own wall to the new line; a moved wall's end that sat on another wall's body stays on that wall.
 */
function moveObjects(plan, ids, delta) {
  const set = new Set(ids);
  const moves = [];
  const moved = [];
  for (const w of plan.walls) {
    if (!set.has(w.id)) { continue; }
    const old = { a: [...w.a], b: [...w.b] };
    const anchors = { a: wallUnder(plan, w.a, set), b: wallUnder(plan, w.b, set) };
    moves.push([w.a, M.add(w.a, delta)], [w.b, M.add(w.b, delta)]);
    w.a = M.roundPoint(M.add(w.a, delta));
    w.b = M.roundPoint(M.add(w.b, delta));
    moved.push({ w, old, anchors });
  }
  for (const { w, anchors } of moved) {
    for (const end of ['a', 'b']) {
      const host = anchors[end];
      const q = host ? M.lineIntersection(w.a, w.b, host.a, host.b) : null;
      if (q && M.dist(q, w[end]) < Math.hypot(delta[0], delta[1]) * 4 + 50) { w[end] = M.roundPoint(q); }
    }
  }
  if (moves.length) {
    for (const w of plan.walls) {
      if (set.has(w.id)) { continue; }
      const old = { a: [...w.a], b: [...w.b], t: w.t };
      let changed = false;
      for (const end of ['a', 'b']) {
        const m = moves.find(([from]) => M.dist(from, old[end]) < 0.6);
        if (m) { w[end] = M.roundPoint(m[1]); changed = true; continue; }
        const t = moved.find(mv => {
          const hit = M.projectOnSegment(old[end], mv.old.a, mv.old.b);
          return hit.distance < 0.6 && hit.t > 0.001 && hit.t < 0.999;
        });
        const q = t ? M.lineIntersection(old.a, old.b, t.w.a, t.w.b) : null;
        if (q) { w[end] = M.roundPoint(q); changed = true; }
      }
      if (changed) { reprojectOpenings(plan, w.id, old); }
    }
  }
  for (const r of plan.rooms) {
    if (set.has(r.id)) { r.pts = r.pts.map(p => M.roundPoint(M.add(p, delta))); continue; }
    // a room whose side lies along the face of a moved wall grows or shrinks with it (only across the wall)
    r.pts = r.pts.map(p => {
      let q = p;
      for (const { w: mw, old } of moved) {
        const h = (mw.t || 12) / 2;
        const ow = { a: old.a, b: old.b };
        const hit = M.projectOnSegment(p, ow.a, ow.b);
        const len = M.dist(ow.a, ow.b);
        const along = ((p[0] - ow.a[0]) * (ow.b[0] - ow.a[0]) + (p[1] - ow.a[1]) * (ow.b[1] - ow.a[1])) / (len || 1);
        if (len < 1 || along < -h - 1 || along > len + h + 1 || Math.abs(hit.distance - h) > 1.5) { continue; }
        const n = M.wallNormal(ow);
        q = M.add(q, M.scale(n, delta[0] * n[0] + delta[1] * n[1]));
      }
      return q === p ? p : M.roundPoint(q);
    });
  }
  for (const it of plan.items) {
    if (set.has(it.id)) { it.x = M.round1(it.x + delta[0]); it.y = M.round1(it.y + delta[1]); }
  }
}

/** The parts of the segment a–b that no existing wall covers already (collinear, overlapping): a new wall never doubles an old one. */
function uncoveredParts(plan, a, b) {
  const len = M.dist(a, b);
  if (len < M.MIN_WALL) { return []; }
  const d = M.scale(M.sub(b, a), 1 / len);
  const covered = [];
  for (const w of plan.walls) {
    const wl = M.wallLength(w);
    if (wl < 0.5) { continue; }
    const wd = M.wallDir(w);
    if (Math.abs(wd[0] * d[1] - wd[1] * d[0]) > 0.01) { continue; }
    const off = M.projectOnSegment(a, M.sub(w.a, M.scale(wd, 1e6)), M.add(w.a, M.scale(wd, 1e6))).distance;
    if (off > 1) { continue; }
    const s0 = (w.a[0] - a[0]) * d[0] + (w.a[1] - a[1]) * d[1];
    const s1 = (w.b[0] - a[0]) * d[0] + (w.b[1] - a[1]) * d[1];
    covered.push([Math.min(s0, s1), Math.max(s0, s1)]);
  }
  covered.sort((x, y) => x[0] - y[0]);
  const parts = [];
  let cur = 0;
  for (const [c0, c1] of covered) {
    if (c1 <= cur) { continue; }
    if (c0 > cur) { parts.push([cur, Math.min(c0, len)]); }
    cur = Math.max(cur, c1);
    if (cur >= len) { break; }
  }
  if (cur < len) { parts.push([cur, len]); }
  return parts.filter(([s0, s1]) => s1 - s0 >= M.MIN_WALL).map(([s0, s1]) => [M.roundPoint(M.add(a, M.scale(d, s0))), M.roundPoint(M.add(a, M.scale(d, s1)))]);
}

/** The thickness of the thickest wall that lies on the segment a–b (collinear and overlapping), or fallback. */
function coverThickness(plan, a, b, fallback) {
  const len = M.dist(a, b);
  if (len < 0.5) { return fallback; }
  const d = M.scale(M.sub(b, a), 1 / len);
  let best = 0;
  for (const w of plan.walls) {
    const wd = M.wallDir(w);
    if (Math.abs(wd[0] * d[1] - wd[1] * d[0]) > 0.01) { continue; }
    if (M.projectOnSegment(a, M.sub(w.a, M.scale(wd, 1e6)), M.add(w.a, M.scale(wd, 1e6))).distance > 1) { continue; }
    const s0 = (w.a[0] - a[0]) * d[0] + (w.a[1] - a[1]) * d[1], s1 = (w.b[0] - a[0]) * d[0] + (w.b[1] - a[1]) * d[1];
    if (Math.min(len, Math.max(s0, s1)) - Math.max(0, Math.min(s0, s1)) > len * 0.5) { best = Math.max(best, w.t || 12); }
  }
  return best || fallback;
}

function addWall(plan, a, b, thickness) {
  const added = [];
  for (const [p, q] of uncoveredParts(plan, a, b)) {
    const w = { id: M.uid('w'), a: p, b: q, t: thickness, h: 0 };
    plan.walls.push(w);
    added.push(w.id);
  }
  return added;
}

/** Copies of the selected objects, 20 cm to the right and down; a copied wall takes its openings with it. Returns the new ids. */
function duplicateObjects(plan, ids) {
  const set = new Set(ids), off = [20, 20], fresh = [];
  for (const w of plan.walls.filter(x => set.has(x.id))) {
    const copy = { ...w, id: M.uid('w'), a: M.add(w.a, off), b: M.add(w.b, off) };
    plan.walls.push(copy);
    fresh.push(copy.id);
    for (const o of plan.openings.filter(x => x.wall === w.id)) { plan.openings.push({ ...o, id: M.uid('o'), wall: copy.id }); }
  }
  for (const r of plan.rooms.filter(x => set.has(x.id))) {
    const copy = { ...r, id: M.uid('r'), pts: r.pts.map(p => M.add(p, off)) };
    plan.rooms.push(copy);
    fresh.push(copy.id);
  }
  for (const it of plan.items.filter(x => set.has(x.id))) {
    const copy = { ...it, id: M.uid('i'), x: it.x + off[0], y: it.y + off[1] };
    plan.items.push(copy);
    fresh.push(copy.id);
  }
  return fresh;
}

/** An item near a wall turns its back to it and stands against its face: { x, y, r } or null. tol in cm. */
function snapItemToWall(plan, item, pos, tol) {
  if (FREE_STANDING.has(item.kind)) { return null; }
  let best = null;
  for (const w of plan.walls) {
    const len = M.wallLength(w);
    if (len < 20) { continue; }
    const hit = M.projectOnSegment(pos, w.a, w.b);
    if (hit.t <= 0.001 || hit.t >= 0.999) { continue; }
    const n = M.wallNormal(w);
    const side = (pos[0] - hit.point[0]) * n[0] + (pos[1] - hit.point[1]) * n[1] >= 0 ? 1 : -1;
    const target = (w.t || 12) / 2 + item.d / 2;
    const err = Math.abs(hit.distance - target);
    if (err <= tol && (!best || err < best.err)) {
      const ns = M.scale(n, side);
      const c = M.add(hit.point, M.scale(ns, target));
      best = { err, x: M.round1(c[0]), y: M.round1(c[1]), r: M.normalizeAngle(Math.atan2(-ns[0], ns[1]) * 180 / Math.PI) };
    }
  }
  return best;
}

// ---- the view ------------------------------------------------------------------------------------------------------------------------

export function createView2d(host, store, options = {}) {
  const readonly = !!(options.readonly ?? store.readonly);
  const onStatus = options.onStatus || (() => {});
  const onToolEnd = options.onToolEnd || (() => {});
  const onOpen = options.onOpen || (() => {});

  host.classList.add('mr-plan2d');
  if (!host.hasAttribute('tabindex')) { host.setAttribute('tabindex', '0'); }
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'mr-plan2d__svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', t('Js.Plan2d.Aria'));
  svg.innerHTML = '<g class="mr-p-gridlayer"></g><g class="mr-p-world"><g data-l="underlay"></g><g data-l="rooms"></g><g data-l="walls"></g><g data-l="openings"></g>'
    + '<g data-l="items"></g><g data-l="labels"></g><g data-l="hover"></g><g data-l="sel"></g><g data-l="tool"></g></g>';
  host.appendChild(svg);
  const gridLayer = svg.querySelector('.mr-p-gridlayer');
  const world = svg.querySelector('.mr-p-world');
  const L = {};
  for (const g of world.querySelectorAll('[data-l]')) { L[g.dataset.l] = g; }

  const view = { x: -200, y: -150, s: 1 };
  const size = { w: 0, h: 0 };
  let tool = 'select';
  let toolOpts = {};
  let snapOn = true;
  let fitted = false;
  let action = null;            // the pointer action in progress
  let hoverId = null;
  let hoverHandle = null;
  let chain = null;             // wall tool: { start, last, cursor, typed, count, guides, mark }
  let poly = null;              // room tool, poly mode: { pts, cursor, guides, mark }
  let rectDraft = null;         // room tool, rect mode: { a, b }
  let ghost = null;             // opening / item tool: the object under the pointer
  let measure = null;           // { a, b, guides }
  let band = null;              // rubber band: { a, b }
  let shiftDown = false;
  let spaceDown = false;
  let lastTap = null;
  let content = null;           // the last markup, with the endpoint index
  let lastPointer = window.matchMedia?.('(pointer: coarse)').matches ? 'touch' : 'mouse';
  const handleSize = () => (lastPointer === 'touch' ? HANDLE_TOUCH : HANDLE);
  const pointers = new Map();
  let gesture = null;
  const images = new Map();

  const toWorld = (px, py) => [px / view.s + view.x, py / view.s + view.y];
  const eventPoint = e => {
    const r = svg.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const thickness = () => toolOpts.thickness || store.floor?.wallThickness || 12;
  const plan = () => store.plan;
  const ACTIONS = {
    Wall: 'Js.Plan2d.Action.Wall', Room: 'Js.Plan2d.Action.Room', Opening: 'Js.Plan2d.Action.Opening', Item: 'Js.Plan2d.Action.Item', Move: 'Js.Plan2d.Action.Move',
    Rotate: 'Js.Plan2d.Action.Rotate', Resize: 'Js.Plan2d.Action.Resize', Corner: 'Js.Plan2d.Action.Corner', Duplicate: 'Js.Plan2d.Action.Duplicate',
  };
  const label = key => t(ACTIONS[key]);

  // ---- rendering -------------------------------------------------------------------------------------------------------------------

  const dirty = new Set();
  let raf = 0;
  function invalidate(...parts) {
    for (const p of parts) { dirty.add(p); }
    if (!raf) { raf = requestAnimationFrame(flush); }
  }

  function flush() {
    raf = 0;
    if (dirty.has('transform')) { world.setAttribute('transform', `matrix(${view.s} 0 0 ${view.s} ${f(-view.x * view.s)} ${f(-view.y * view.s)})`); }
    if (dirty.has('grid')) { renderGrid(); }
    if (dirty.has('world')) { renderContent(); }
    if (dirty.has('labels') || dirty.has('world')) { L.labels.innerHTML = labelsMarkup(plan(), view.s, content.index); }
    if (dirty.has('hover') || dirty.has('world')) { renderHover(); }
    if (dirty.has('sel') || dirty.has('world')) { renderSelection(); }
    if (dirty.has('tool') || dirty.has('world')) { renderTool(); }
    dirty.clear();
  }

  function renderContent() {
    content = contentMarkup(plan());
    L.underlay.innerHTML = underlayMarkup();
    L.rooms.innerHTML = content.rooms;
    L.walls.innerHTML = content.walls;
    L.openings.innerHTML = content.openings;
    L.items.innerHTML = content.items;
  }

  function underlayInfo() {
    const u = plan().underlay;
    if (!u || u.visible === false || !u.image || !options.imageUrl) { return null; }
    const url = options.imageUrl(u.image);
    let meta = images.get(url);
    if (!meta) {
      meta = { w: 0, h: 0 };
      images.set(url, meta);
      const img = new Image();
      img.onload = () => { meta.w = img.naturalWidth; meta.h = img.naturalHeight; invalidate('world'); if (!fitted || !M.planBounds(plan())) { zoomToFit(); } };
      img.src = url;
    }
    if (!meta.w) { return null; }
    const sc = u.scale > 0 ? u.scale : 1;
    return { url, x: u.x || 0, y: u.y || 0, w: meta.w * sc, h: meta.h * sc, opacity: u.opacity ?? 0.45 };
  }

  function underlayMarkup() {
    const u = underlayInfo();
    return u ? `<image href="${esc(u.url)}" x="${f(u.x)}" y="${f(u.y)}" width="${f(u.w)}" height="${f(u.h)}" opacity="${f(clamp(u.opacity, 0.05, 1))}" preserveAspectRatio="none" class="mr-p-underlay"/>` : '';
  }

  function renderGrid() {
    if (!size.w || !size.h) { gridLayer.innerHTML = ''; return; }
    const s = view.s;
    const steps = [10, 50, 100, 500, 1000, 5000, 10000];
    const minor = steps.find(v => v * s >= 9) || 10000;
    const major = steps.find(v => v >= minor * 5 && v * s >= 45 && v % minor === 0) || minor * 10;
    const x0 = view.x, y0 = view.y, x1 = view.x + size.w / s, y1 = view.y + size.h / s;
    let dMinor = '', dMajor = '';
    for (let x = Math.ceil(x0 / minor) * minor; x <= x1; x += minor) {
      const px = Math.round((x - x0) * s) + 0.5;
      const seg = `M${px},0V${size.h}`;
      if (Math.abs(x % major) < 1e-6) { dMajor += seg; } else { dMinor += seg; }
    }
    for (let y = Math.ceil(y0 / minor) * minor; y <= y1; y += minor) {
      const py = Math.round((y - y0) * s) + 0.5;
      const seg = `M0,${py}H${size.w}`;
      if (Math.abs(y % major) < 1e-6) { dMajor += seg; } else { dMinor += seg; }
    }
    gridLayer.innerHTML = (readonly ? '' : `<path d="${dMinor}" class="mr-p-grid-minor"/>`) + `<path d="${dMajor}" class="mr-p-grid-major"/>`;
  }

  function outlineOf(found) {
    const p = plan();
    if (!found) { return ''; }
    if (found.kind === 'wall') {
      return wallPieces(found.obj, p, content.index).map(pc => pathOf(pc.poly)).join('') || pathOf(M.wallCorners(found.obj));
    }
    if (found.kind === 'room') { return pathOf(found.obj.pts); }
    if (found.kind === 'item') { return pathOf(M.itemCorners(found.obj)); }
    if (found.kind === 'opening') {
      const w = p.walls.find(x => x.id === found.obj.wall);
      if (!w) { return ''; }
      const sp = M.openingSpan(w, found.obj);
      return pathOf(wallQuad(w, sp.start, sp.end, (w.t || 12) / 2 + 2 / view.s));
    }
    return '';
  }

  function renderHover() {
    if (!hoverId || store.isSelected(hoverId) || action) { L.hover.innerHTML = ''; return; }
    const found = M.findById(plan(), hoverId);
    L.hover.innerHTML = found ? `<path d="${outlineOf(found)}" class="mr-p-hover${found.kind === 'room' ? ' mr-p-hover--room' : ''}" ${VE}/>` : '';
  }

  function handleMarkup(h) {
    const r = handleSize() / view.s;
    const cls = `mr-p-handle mr-p-handle--${h.type}${hoverHandle && hoverHandle.key === h.key ? ' is-hot' : ''}`;
    if (h.type === 'roomMid') { return `<circle cx="${f(h.p[0])}" cy="${f(h.p[1])}" r="${f(r * 0.72)}" class="${cls}" ${VE}/>`; }
    if (h.type === 'itemRotate') {
      return `<circle cx="${f(h.p[0])}" cy="${f(h.p[1])}" r="${f(r * 1.05)}" class="${cls}" ${VE}/>`
        + `<path d="${rotateGlyph(h.p, r * 0.55)}" class="mr-p-handle-glyph" ${VE}/>`;
    }
    if (h.type === 'roomCorner' || h.type === 'itemCorner') {
      const a = r * 0.9;
      return `<rect x="${f(h.p[0] - a)}" y="${f(h.p[1] - a)}" width="${f(2 * a)}" height="${f(2 * a)}" rx="${f(a * 0.35)}" class="${cls}" ${VE}${h.rot ? ` transform="rotate(${f(h.rot)} ${f(h.p[0])} ${f(h.p[1])})"` : ''}/>`;
    }
    return `<circle cx="${f(h.p[0])}" cy="${f(h.p[1])}" r="${f(r)}" class="${cls}" ${VE}/>`;
  }

  function rotateGlyph(c, r) {
    const a0 = -Math.PI * 0.85, a1 = Math.PI * 0.35;
    const p0 = [c[0] + Math.cos(a0) * r, c[1] + Math.sin(a0) * r], p1 = [c[0] + Math.cos(a1) * r, c[1] + Math.sin(a1) * r];
    const tip = [p1[0] + Math.cos(a1 + Math.PI / 2) * r * 0.01, p1[1]];
    const head = r * 0.55;
    return `M${f(p0[0])},${f(p0[1])}A${f(r)},${f(r)} 0 1 1 ${f(p1[0])},${f(p1[1])}M${f(tip[0] - head)},${f(tip[1] - head * 0.2)}L${f(tip[0])},${f(tip[1])}L${f(tip[0] + head * 0.15)},${f(tip[1] - head)}`;
  }

  /** The handles of a single selected object (none while readonly). */
  function handles() {
    if (readonly || store.selection.length !== 1) { return []; }
    const found = M.findById(plan(), store.selection[0]);
    if (!found) { return []; }
    const s = view.s, list = [];
    const o = found.obj;
    if (found.kind === 'wall') {
      list.push({ type: 'wallEnd', key: 'a', end: 'a', id: o.id, p: o.a }, { type: 'wallEnd', key: 'b', end: 'b', id: o.id, p: o.b });
    } else if (found.kind === 'room') {
      o.pts.forEach((p, i) => list.push({ type: 'roomCorner', key: 'c' + i, index: i, id: o.id, p }));
      o.pts.forEach((p, i) => {
        const q = o.pts[(i + 1) % o.pts.length];
        if (M.dist(p, q) * s > 34) { list.push({ type: 'roomMid', key: 'm' + i, index: i, id: o.id, p: M.lerp(p, q, 0.5) }); }
      });
    } else if (found.kind === 'item') {
      // corner handles only when the piece is big enough on screen to grab them apart (zoom in to resize a chair on a phone)
      if (Math.min(o.w, o.d) * s >= handleSize() * 3.2) {
        const corners = M.itemCorners(o);
        const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        corners.forEach((p, i) => list.push({ type: 'itemCorner', key: 'k' + i, sx: signs[i][0], sy: signs[i][1], id: o.id, p, rot: o.r || 0 }));
      }
      const top = M.rotatePoint([o.x, o.y - o.d / 2 - (handleSize() + 19) / s], [o.x, o.y], o.r || 0);
      list.push({ type: 'itemRotate', key: 'rot', id: o.id, p: top });
    } else if (found.kind === 'opening') {
      const w = plan().walls.find(x => x.id === o.wall);
      if (w) {
        const sp = M.openingSpan(w, o);
        list.push({ type: 'openingEnd', key: 's', which: 'start', id: o.id, p: M.pointOnWall(w, sp.start) }, { type: 'openingEnd', key: 'e', which: 'end', id: o.id, p: M.pointOnWall(w, sp.end) });
      }
    }
    return list;
  }

  function openingDistances(w, o) {
    const s = view.s, sp = M.openingSpan(w, o), len = M.wallLength(w);
    const n = M.wallNormal(w), off = M.scale(n, (w.t || 12) / 2 + 16 / s);
    let out = '';
    if (sp.start * s > 30) { out += dimLine(w.a, M.pointOnWall(w, sp.start), off, s); }
    if ((len - sp.end) * s > 30) { out += dimLine(M.pointOnWall(w, sp.end), w.b, off, s); }
    out += pill(M.sub(M.pointOnWall(w, sp.center), off), M.formatLength(sp.end - sp.start), s, { fs: 10.5 });
    return out;
  }

  function renderSelection() {
    const p = plan(), s = view.s;
    let out = '';
    for (const id of store.selection) {
      const found = M.findById(p, id);
      if (!found) { continue; }
      out += `<path d="${outlineOf(found)}" class="mr-p-sel mr-p-sel--${found.kind}" ${VE}/>`;
    }
    if (store.selection.length === 1) {
      const found = M.findById(p, store.selection[0]);
      if (found?.kind === 'wall') {
        const w = found.obj;
        const { side } = outerSide(p, w);
        const off = M.scale(M.wallNormal(w), side * ((w.t || 12) / 2 + 22 / s));
        out += dimLine(w.a, w.b, off, s, { quiet: false });
      } else if (found?.kind === 'room') {
        const pts = found.obj.pts, c = M.centroid(pts);
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          const len = M.dist(a, b);
          if (len * s < 54) { continue; }
          const mid = M.lerp(a, b, 0.5);
          const d = M.scale(M.sub(b, a), 1 / len);
          let n = [-d[1], d[0]];
          if ((c[0] - mid[0]) * n[0] + (c[1] - mid[1]) * n[1] > 0) { n = M.scale(n, -1); }
          out += pill(M.add(mid, M.scale(n, 19 / s)), M.formatLength(len), s, { quiet: true, fs: 10 });
        }
      } else if (found?.kind === 'opening') {
        const w = p.walls.find(x => x.id === found.obj.wall);
        if (w) { out += openingDistances(w, found.obj); }
      } else if (found?.kind === 'item' && action && (action.type === 'handle' || action.type === 'move') && action.moved) {
        const it = found.obj;
        const below = M.rotatePoint([it.x, it.y + it.d / 2 + 18 / s], [it.x, it.y], 0);
        const text = action.handle?.type === 'itemRotate' ? `${Math.round(it.r || 0)}°` : `${Math.round(it.w)} × ${Math.round(it.d)} cm`;
        out += pill([below[0], Math.max(...M.itemCorners(it).map(q => q[1])) + 16 / s], text, s, { fs: 10.5 });
      }
    }
    for (const h of handles()) { out += handleMarkup(h); }
    L.sel.innerHTML = out;
  }

  function guidesMarkup(guides) {
    return (guides || []).map(([a, b]) => `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" class="mr-p-guide" ${VE}/>`).join('');
  }

  function markMarkup(mark) {
    if (!mark) { return ''; }
    const r = 6 / view.s;
    if (mark.type === 'wall') {
      const p = mark.p;
      return `<path d="M${f(p[0])},${f(p[1] - r)}L${f(p[0] + r)},${f(p[1])}L${f(p[0])},${f(p[1] + r)}L${f(p[0] - r)},${f(p[1])}Z" class="mr-p-snap" ${VE}/>`;
    }
    return `<circle cx="${f(mark.p[0])}" cy="${f(mark.p[1])}" r="${f(r)}" class="mr-p-snap" ${VE}/>`;
  }

  function renderTool() {
    const s = view.s;
    let out = '';
    if (chain) {
      const a = chain.last, b = chain.cursor;
      out += guidesMarkup(chain.guides);
      if (b && M.dist(a, b) >= 0.5) {
        const w = { a, b, t: thickness() };
        out += `<polygon points="${ptsAttr(M.wallCorners(w))}" class="mr-p-preview-wall" ${VE}/>`;
        const len = M.dist(a, b);
        const n = M.wallNormal(w);
        const text = chain.typed ? `${chain.typed} cm ↵` : M.formatLength(len);
        out += pill(M.add(M.lerp(a, b, 0.5), M.scale(n, -(thickness() / 2 + 18 / s))), text, s, { fs: 11.5 });
      }
      out += `<circle cx="${f(chain.start[0])}" cy="${f(chain.start[1])}" r="${f(4 / s)}" class="mr-p-chain-start" ${VE}/>`;
      out += markMarkup(chain.mark);
    } else if (tool === 'wall' && ghost?.mark) {
      out += markMarkup(ghost.mark) + guidesMarkup(ghost.guides);
    }
    if (rectDraft) {
      const pts = M.rectPoints(rectDraft.a, rectDraft.b);
      const b = M.bounds(pts);
      out += `<path d="${pathOf(pts)}" class="mr-p-preview-room" ${VE}/>`;
      if (toolOpts.walls !== false) {
        for (let i = 0; i < 4; i++) { out += `<polygon points="${ptsAttr(M.wallCorners({ a: pts[i], b: pts[(i + 1) % 4], t: thickness() }))}" class="mr-p-preview-wall" ${VE}/>`; }
      }
      if (b.width * s > 30) { out += pill([b.minX + b.width / 2, b.minY - 18 / s], M.formatLength(b.width), s, { fs: 11 }); }
      if (b.height * s > 30) { out += pill([b.minX - 30 / s, b.minY + b.height / 2], M.formatLength(b.height), s, { fs: 11 }); }
      if (b.width * s > 70 && b.height * s > 40) {
        const inner = toolOpts.walls !== false ? Math.max(0, b.width - thickness()) * Math.max(0, b.height - thickness()) / 10000 : b.width * b.height / 10000;
        out += pill([b.minX + b.width / 2, b.minY + b.height / 2], M.formatArea(inner), s, { quiet: true, fs: 11 });
      }
      out += guidesMarkup(rectDraft.guides) + markMarkup(rectDraft.mark);
    } else if (tool === 'room' && ghost?.mark) {
      out += markMarkup(ghost.mark) + guidesMarkup(ghost.guides);
    }
    if (poly) {
      const pts = poly.cursor ? [...poly.pts, poly.cursor] : poly.pts;
      if (pts.length >= 2) {
        out += `<path d="M${pts.map(p => `${f(p[0])},${f(p[1])}`).join('L')}${pts.length >= 3 ? 'Z' : ''}" class="mr-p-preview-room" ${VE}/>`;
      }
      for (const p of poly.pts) { out += `<circle cx="${f(p[0])}" cy="${f(p[1])}" r="${f(4 / s)}" class="mr-p-chain-start" ${VE}/>`; }
      if (poly.cursor && poly.pts.length) {
        const a = poly.pts.at(-1);
        if (M.dist(a, poly.cursor) * s > 30) { out += pill(M.lerp(a, poly.cursor, 0.5), M.formatLength(M.dist(a, poly.cursor)), s, { fs: 11 }); }
      }
      if (pts.length >= 3) { out += pill(M.labelPoint(pts), M.formatArea(M.areaM2(pts)), s, { quiet: true, fs: 11 }); }
      out += guidesMarkup(poly.guides) + markMarkup(poly.mark);
    }
    if (ghost && tool === 'opening' && ghost.wall) {
      out += `<g class="mr-p-ghost">${openingMarkup(ghost.wall, ghost.opening)}</g>`;
      out += openingDistances(ghost.wall, ghost.opening);
    }
    if (ghost && tool === 'item' && ghost.item) {
      out += itemMarkup(ghost.item, ' mr-p-ghost');
    }
    if (measure && measure.b && M.dist(measure.a, measure.b) > 0.5) {
      const d = M.sub(measure.b, measure.a), len = Math.hypot(d[0], d[1]);
      out += guidesMarkup(measure.guides);
      out += `<line x1="${f(measure.a[0])}" y1="${f(measure.a[1])}" x2="${f(measure.b[0])}" y2="${f(measure.b[1])}" class="mr-p-measure" ${VE}/>`;
      for (const p of [measure.a, measure.b]) { out += `<circle cx="${f(p[0])}" cy="${f(p[1])}" r="${f(3.5 / s)}" class="mr-p-measure-end" ${VE}/>`; }
      const n = [-d[1] / len, d[0] / len];
      out += pill(M.add(M.lerp(measure.a, measure.b, 0.5), M.scale(n, -16 / s)), M.formatLength(len), s, { fs: 11.5 });
    }
    if (band) {
      const pts = M.rectPoints(band.a, band.b);
      out += `<path d="${pathOf(pts)}" class="mr-p-band" ${VE}/>`;
    }
    L.tool.innerHTML = out;
  }

  // ---- viewport --------------------------------------------------------------------------------------------------------------------

  function setView(x, y, s) {
    view.s = clamp(s, MIN_S, MAX_S);
    view.x = x;
    view.y = y;
    invalidate('transform', 'grid', 'labels', 'sel', 'tool', 'hover');
  }

  function zoomAt(px, py, factor) {
    const before = toWorld(px, py);
    const s = clamp(view.s * factor, MIN_S, MAX_S);
    setView(before[0] - px / s, before[1] - py / s, s);
  }

  function contentBounds() {
    const b = M.planBounds(plan());
    const u = underlayInfo();
    if (!u) { return b; }
    const ub = { minX: u.x, minY: u.y, maxX: u.x + u.w, maxY: u.y + u.h };
    if (!b) { return { ...ub, width: u.w, height: u.h }; }
    const r = { minX: Math.min(b.minX, ub.minX), minY: Math.min(b.minY, ub.minY), maxX: Math.max(b.maxX, ub.maxX), maxY: Math.max(b.maxY, ub.maxY) };
    return { ...r, width: r.maxX - r.minX, height: r.maxY - r.minY };
  }

  function zoomToFit() {
    if (!size.w || !size.h) { fitted = false; return; }
    const b = contentBounds();
    const pad = Math.min(72, Math.max(28, Math.min(size.w, size.h) * 0.08));
    if (!b) {
      const s = clamp(Math.min(size.w, size.h) / 900, 0.3, 1.5);
      setView(-size.w / 2 / s + 250, -size.h / 2 / s + 200, s);
    } else {
      const s = clamp(Math.min((size.w - 2 * pad) / Math.max(b.width, 120), (size.h - 2 * pad) / Math.max(b.height, 120)), MIN_S, 3);
      setView(b.minX + b.width / 2 - size.w / 2 / s, b.minY + b.height / 2 - size.h / 2 / s, s);
    }
    fitted = true;
  }

  function measureSize() {
    const r = host.getBoundingClientRect();
    const w = Math.round(r.width), h = Math.round(r.height);
    if (w === size.w && h === size.h) { return; }
    const center = size.w && size.h ? toWorld(size.w / 2, size.h / 2) : null;
    size.w = w;
    size.h = h;
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
    if (!w || !h) { return; }
    if (!fitted) { zoomToFit(); return; }
    if (center) { setView(center[0] - w / 2 / view.s, center[1] - h / 2 / view.s, view.s); }
    invalidate('grid');
  }

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measureSize()) : null;
  resizeObserver?.observe(host);

  // ---- snapping --------------------------------------------------------------------------------------------------------------------

  function cornersForSnap(excludeWalls, skipRoom) {
    const list = [];
    for (const w of plan().walls) { if (!excludeWalls.includes(w.id)) { list.push(w.a, w.b); } }
    for (const r of plan().rooms) { if (r.id !== skipRoom) { list.push(...r.pts); } }
    return list;
  }

  /** The point the pointer means: a wall end or room corner, a point on a wall, an angle of 15° from `from`, the grid, an alignment; Shift or snap off = as it is. */
  function snap(raw, { from = null, exclude = [], skipRoom = null, free = false } = {}) {
    const res = { p: M.roundPoint(raw), guides: [], mark: null };
    if (free || shiftDown || !snapOn) { return res; }
    const r = 12 / view.s;
    const corners = cornersForSnap(exclude, skipRoom);
    let best = null;
    for (const q of corners) {
      const d = M.dist(q, raw);
      if (d <= r && (!best || d < best.d)) { best = { q, d }; }
    }
    if (best) { res.p = [...best.q]; res.mark = { type: 'end', p: res.p }; return res; }

    const step = view.s > 2.5 ? 1 : view.s > 0.7 ? 5 : 10;
    let p;
    let axis = null;
    if (from) {
      p = M.snapAngle(from, raw, 15);
      const len = M.dist(from, p);
      if (len > 0) {
        const dir = M.scale(M.sub(p, from), 1 / len);
        p = M.add(from, M.scale(dir, Math.max(step, M.snapValue(len, step))));
        if (Math.abs(dir[1]) < 1e-6) { axis = 'h'; } else if (Math.abs(dir[0]) < 1e-6) { axis = 'v'; }
      }
    } else {
      p = M.snapPoint(raw, M.GRID);
    }

    // onto a wall (a T junction)
    const nw = M.nearestWall(plan(), p, r, exclude);
    if (nw && nw.distance <= r) {
      if (from) {
        const q = M.lineIntersection(from, p, nw.wall.a, nw.wall.b);
        if (q && M.dist(q, p) <= r * 1.5 && M.projectOnSegment(q, nw.wall.a, nw.wall.b).distance < 0.5) {
          res.p = M.roundPoint(q); res.mark = { type: 'wall', p: res.p };
          return res;
        }
      } else {
        res.p = M.roundPoint(nw.point); res.mark = { type: 'wall', p: res.p };
        return res;
      }
    }

    // aligned with another corner (a smart guide)
    let bx = null, by = null;
    for (const q of corners) {
      const dx = Math.abs(q[0] - p[0]), dy = Math.abs(q[1] - p[1]);
      if (dx <= r && (!bx || dx < bx.d)) { bx = { q, d: dx }; }
      if (dy <= r && (!by || dy < by.d)) { by = { q, d: dy }; }
    }
    if (bx && (!from || axis === 'h')) { p = [bx.q[0], p[1]]; res.guides.push([bx.q, p]); }
    if (by && (!from || axis === 'v')) { p = [p[0], by.q[1]]; res.guides.push([by.q, p]); }
    res.p = M.roundPoint(p);
    if (res.guides.length) { res.guides = res.guides.map(([q]) => [q, res.p]); }
    return res;
  }

  // ---- hit testing -------------------------------------------------------------------------------------------------------------------

  function hitHandle(px, py) {
    const r = (handleSize() + 5) / view.s;
    const p = toWorld(px, py);
    let best = null;
    for (const h of handles()) {
      const d = M.dist(h.p, p);
      if (d <= r && (!best || d < best.d || (best.h.type === 'roomMid' && h.type !== 'roomMid'))) { best = { h, d }; }
    }
    return best?.h || null;
  }

  /** What lies under a point: an opening, the smallest piece of furniture, a wall, the smallest room; or null. */
  function hitTest(p) {
    const pl = plan(), tol = (lastPointer === 'touch' ? HIT_TOUCH : HIT) / view.s;
    const walls = new Map(pl.walls.map(w => [w.id, w]));
    for (let i = pl.openings.length - 1; i >= 0; i--) {
      const o = pl.openings[i], w = walls.get(o.wall);
      if (!w) { continue; }
      const sp = M.openingSpan(w, o);
      const hit = M.projectOnSegment(p, M.pointOnWall(w, sp.start), M.pointOnWall(w, sp.end));
      if (hit.distance <= (w.t || 12) / 2 + tol * 0.6) { return { kind: 'opening', obj: o }; }
    }
    let item = null;
    for (const it of pl.items) {
      const local = M.rotatePoint(p, [it.x, it.y], -(it.r || 0));
      const pad = Math.min(tol, Math.min(it.w, it.d) * 0.5);
      if (Math.abs(local[0] - it.x) <= it.w / 2 + pad && Math.abs(local[1] - it.y) <= it.d / 2 + pad) {
        if (!item || layerOf(it) > layerOf(item) || (layerOf(it) === layerOf(item) && it.w * it.d < item.w * item.d)) { item = it; }
      }
    }
    if (item) { return { kind: 'item', obj: item }; }
    let wall = null;
    for (const w of pl.walls) {
      const hit = M.projectOnSegment(p, w.a, w.b);
      const reach = (w.t || 12) / 2 + tol * 0.6;
      if (hit.distance <= reach && (!wall || hit.distance < wall.d)) { wall = { w, d: hit.distance }; }
    }
    if (wall) { return { kind: 'wall', obj: wall.w }; }
    const room = M.roomAt(pl, p);
    return room ? { kind: 'room', obj: room } : null;
  }

  function setCursor(name) {
    if (host.dataset.cursor !== name) { host.dataset.cursor = name; }
  }

  function toolCursor() {
    if (spaceDown || tool === 'pan') { return action?.type === 'pan' ? 'grabbing' : 'grab'; }
    return { wall: 'crosshair', room: 'crosshair', measure: 'crosshair', opening: 'copy', item: 'copy' }[tool] || 'default';
  }

  // ---- the tools ---------------------------------------------------------------------------------------------------------------------

  function hint() {
    if (readonly) { return t('Js.Plan2d.Hint.Readonly'); }
    switch (tool) {
      case 'wall': return chain?.typed ? t('Js.Plan2d.Hint.WallTyped', chain.typed) : chain ? t('Js.Plan2d.Hint.WallNext') : t('Js.Plan2d.Hint.Wall');
      case 'room': return toolOpts.mode === 'poly' ? (poly ? t('Js.Plan2d.Hint.RoomPolyNext') : t('Js.Plan2d.Hint.RoomPoly')) : t('Js.Plan2d.Hint.RoomRect');
      case 'opening': return t('Js.Plan2d.Hint.Opening', M.openingType(toolOpts.type || 'door').label);
      case 'item': return t('Js.Plan2d.Hint.Item', M.catalogItem(toolOpts.kind)?.label || '');
      case 'measure': return t('Js.Plan2d.Hint.Measure');
      case 'pan': return t('Js.Plan2d.Hint.Pan');
      default: return store.selection.length ? t('Js.Plan2d.Hint.Selected') : t('Js.Plan2d.Hint.Select');
    }
  }

  const status = () => onStatus(hint());

  function resetTransient() {
    if (action && store.dragging) { store.cancel(); }
    action = null;
    chain = null;
    poly = null;
    rectDraft = null;
    ghost = null;
    measure = null;
    band = null;
    invalidate('tool', 'sel');
  }

  function setTool(name, opts = {}) {
    const allowed = readonly ? ['select', 'pan'] : ['select', 'pan', 'wall', 'room', 'opening', 'item', 'measure'];
    resetTransient();
    tool = allowed.includes(name) ? name : 'select';
    toolOpts = { ...opts };
    hoverId = null;
    setCursor(toolCursor());
    invalidate('hover', 'tool');
    status();
  }

  function finishChain() {
    chain = null;
    invalidate('tool');
    status();
  }

  function addChainWall(b) {
    const a = chain.last;
    if (M.dist(a, b) < M.MIN_WALL) { return false; }
    const th = thickness();
    store.update(p => addWall(p, a, b, th).length > 0 || false, label('Wall'));
    chain.count++;
    if (chain.count >= 2 && M.dist(b, chain.start) < 0.6) { finishChain(); return true; }
    chain.last = b;
    chain.cursor = b;
    chain.typed = '';
    invalidate('tool');
    status();
    return true;
  }

  function placeRoomRect(a, b) {
    const pts = M.rectPoints(a, b);
    const bb = M.bounds(pts);
    if (bb.width < 20 || bb.height < 20) { return; }
    const withWalls = toolOpts.walls !== false;
    const th = thickness();
    const type = toolOpts.type || 'other';
    let roomId = null;
    store.update(p => {
      if (withWalls) {
        for (let i = 0; i < 4; i++) { addWall(p, pts[i], pts[(i + 1) % 4], th); }
      }
      // the room is the clear inside: each side moves in by half the wall that lies on it (an old, thicker wall included)
      const half = i => (withWalls ? coverThickness(p, pts[i], pts[(i + 1) % 4], th) / 2 : 0);
      const inner = M.rectPoints([bb.minX + half(3), bb.minY + half(0)], [bb.maxX - half(1), bb.maxY - half(2)]);
      const room = M.newRoom(type, inner);
      roomId = room.id;
      p.rooms.push(room);
    }, label('Room'));
    if (roomId) { store.select(roomId); }
  }

  function finishPoly() {
    if (!poly || poly.pts.length < 3) { poly = null; invalidate('tool'); status(); return; }
    const pts = poly.pts.map(M.roundPoint);
    const type = toolOpts.type || 'other';
    const th = thickness();
    let roomId = null;
    store.update(p => {
      if (toolOpts.walls === true) {
        for (let i = 0; i < pts.length; i++) { addWall(p, pts[i], pts[(i + 1) % pts.length], th); }
      }
      const room = M.newRoom(type, pts);
      roomId = room.id;
      p.rooms.push(room);
    }, label('Room'));
    poly = null;
    if (roomId) { store.select(roomId); }
    invalidate('tool');
    status();
  }

  function openingGhost(p) {
    const nw = M.nearestWall(plan(), p, 44 / view.s);
    if (!nw) { return null; }
    const type = toolOpts.type || 'door';
    const o = M.newOpening(type, nw.wall, nw.at);
    const len = M.wallLength(nw.wall);
    const half = Math.min(o.w, len) / 2;
    o.at = M.round1(clamp(snapOn && !shiftDown ? M.snapValue(nw.at, 5) : nw.at, half, Math.max(half, len - half)));
    return { wall: nw.wall, opening: o };
  }

  function placeOpening(g) {
    if (!g) { return; }
    const o = { ...g.opening };
    store.update(p => { if (!p.walls.some(w => w.id === o.wall)) { return false; } p.openings.push(o); }, label('Opening'));
    store.select(o.id);
    ghost = null;
    invalidate('tool');
    onToolEnd();
  }

  function itemAt(kind, p) {
    const it = M.newItem(kind, p);
    if (snapOn && !shiftDown) {
      const s = snapItemToWall(plan(), it, p, Math.max(18 / view.s, 6));
      if (s) { it.x = s.x; it.y = s.y; it.r = s.r; } else { it.x = M.snapValue(it.x, 5); it.y = M.snapValue(it.y, 5); }
    }
    return it;
  }

  function placeItem(kind, p) {
    if (!kind) { return; }
    const it = itemAt(kind, p);
    store.update(pl => { pl.items.push(it); }, label('Item'));
    store.select(it.id);
    ghost = null;
    invalidate('tool');
    onToolEnd();
  }

  // ---- dragging in the select tool -------------------------------------------------------------------------------------------------

  function startMove(hit, p) {
    action = { type: 'move', start: p, hit, moved: false, ids: [...store.selection] };
  }

  function dragMove(p) {
    const a = action;
    let delta = M.sub(p, a.start);
    if (!a.moved) {
      store.begin();
      a.moved = true;
      a.base = store.plan;
    }
    const base = a.base;
    const single = a.ids.length === 1 ? M.findById(base, a.ids[0]) : null;
    const free = shiftDown || !snapOn;
    if (single?.kind === 'opening') {
      const o0 = single.obj;
      store.preview(pl => {
        const o = pl.openings.find(x => x.id === o0.id);
        let w = pl.walls.find(x => x.id === o.wall);
        if (!w) { return false; }
        const own = M.projectOnSegment(p, w.a, w.b);
        const other = M.nearestWall(pl, p, 30 / view.s, [w.id]);
        if (other && other.distance + 4 / view.s < own.distance) { o.wall = other.wall.id; w = other.wall; }
        const len = M.wallLength(w);
        const at = M.projectOnSegment(p, w.a, w.b).t * len;
        const half = Math.min(o.w, len) / 2;
        o.at = M.round1(clamp(free ? at : M.snapValue(at, 5), half, Math.max(half, len - half)));
      });
      return;
    }
    if (single?.kind === 'item') {
      const it0 = single.obj;
      const pos = [it0.x + delta[0], it0.y + delta[1]];
      store.preview(pl => {
        const it = pl.items.find(x => x.id === it0.id);
        const snapped = free ? null : snapItemToWall(pl, it, pos, Math.max(16 / view.s, 5));
        if (snapped) { it.x = snapped.x; it.y = snapped.y; it.r = snapped.r; } else {
          it.x = M.round1(free ? pos[0] : M.snapValue(pos[0], 5));
          it.y = M.round1(free ? pos[1] : M.snapValue(pos[1], 5));
          it.r = it0.r;
        }
      });
      return;
    }
    if (single?.kind === 'wall') {
      const w0 = single.obj;
      const connected = endConnected(base, w0, 'a') || endConnected(base, w0, 'b');
      if (connected) {
        const n = M.wallNormal(w0);
        let dn = delta[0] * n[0] + delta[1] * n[1];
        if (!free) { dn = M.snapValue(dn, view.s > 2.5 ? 1 : 5); }
        delta = M.scale(n, dn);
      } else if (!free) {
        delta = M.snapPoint(delta, 5);
      }
    } else if (!free) {
      delta = M.snapPoint(delta, single?.kind === 'room' ? M.GRID : 5);
    }
    store.preview(pl => moveObjects(pl, a.ids, delta));
  }

  function dragHandle(p) {
    const a = action, h = a.handle;
    if (!a.moved) { store.begin(); a.moved = true; a.base = store.plan; }
    const base = a.base;
    const found = M.findById(base, h.id);
    if (!found) { return; }
    const free = shiftDown || !snapOn;
    if (h.type === 'wallEnd') {
      const w0 = found.obj;
      const at = w0[h.end];
      const other = h.end === 'a' ? w0.b : w0.a;
      const touching = endpointIndex(base).at(at).map(e => e.w.id);
      const sp = snap(p, { from: other, exclude: touching });
      a.guides = sp.guides; a.mark = sp.mark;
      if (M.dist(sp.p, other) < M.MIN_WALL) { return; }
      store.preview(pl => {
        for (const w of pl.walls) {
          for (const end of ['a', 'b']) {
            if (M.dist(w[end], at) < 0.6) {
              const old = { a: [...w.a], b: [...w.b] };
              w[end] = sp.p;
              reprojectOpenings(pl, w.id, old);
            }
          }
        }
      });
    } else if (h.type === 'roomCorner' || h.type === 'roomMid') {
      const sp = snap(p, { skipRoom: h.id });
      a.guides = sp.guides; a.mark = sp.mark;
      store.preview(pl => {
        const r = pl.rooms.find(x => x.id === h.id);
        if (h.type === 'roomMid') { r.pts.splice(h.index + 1, 0, sp.p); } else { r.pts[h.index] = sp.p; }
      });
    } else if (h.type === 'itemRotate') {
      const it0 = found.obj;
      let deg = Math.atan2(p[1] - it0.y, p[0] - it0.x) * 180 / Math.PI + 90;
      if (!free) { deg = Math.round(deg / 15) * 15; }
      store.preview(pl => { pl.items.find(x => x.id === h.id).r = M.normalizeAngle(deg); });
    } else if (h.type === 'itemCorner') {
      const it0 = found.obj;
      const c = [it0.x, it0.y];
      const q = M.rotatePoint(p, c, -(it0.r || 0));
      const local = [q[0] - c[0], q[1] - c[1]];
      const opp = [-h.sx * it0.w / 2, -h.sy * it0.d / 2];
      const step = free ? 1 : 5;
      let w = Math.max(5, M.snapValue(Math.abs(local[0] - opp[0]), step));
      let d = Math.max(5, M.snapValue(Math.abs(local[1] - opp[1]), step));
      w = Math.min(2000, w); d = Math.min(2000, d);
      const centerLocal = [opp[0] + h.sx * w / 2, opp[1] + h.sy * d / 2];
      const centerWorld = M.rotatePoint(M.add(c, centerLocal), c, it0.r || 0);
      store.preview(pl => {
        const it = pl.items.find(x => x.id === h.id);
        it.w = w; it.d = d; it.x = M.round1(centerWorld[0]); it.y = M.round1(centerWorld[1]);
      });
    } else if (h.type === 'openingEnd') {
      const o0 = found.obj;
      const w = base.walls.find(x => x.id === o0.wall);
      if (!w) { return; }
      const len = M.wallLength(w);
      const sp0 = M.openingSpan(w, o0);
      let at = M.projectOnSegment(p, w.a, w.b).t * len;
      if (!free) { at = M.snapValue(at, 5); }
      const fixed = h.which === 'start' ? sp0.end : sp0.start;
      const width = clamp(Math.abs(fixed - at), 30, len);
      const start = h.which === 'start' ? fixed - width : fixed;
      store.preview(pl => {
        const o = pl.openings.find(x => x.id === h.id);
        o.w = M.round1(width);
        o.at = M.round1(clamp(start + width / 2, width / 2, len - width / 2));
      });
    }
  }

  function bandSelect(a, b, add) {
    const r = M.bounds([a, b]);
    const inside = q => q[0] >= r.minX && q[0] <= r.maxX && q[1] >= r.minY && q[1] <= r.maxY;
    const pl = plan(), ids = [];
    for (const w of pl.walls) { if (inside(w.a) && inside(w.b)) { ids.push(w.id); } }
    for (const room of pl.rooms) { if (room.pts.length && room.pts.every(inside)) { ids.push(room.id); } }
    for (const it of pl.items) { if (M.itemCorners(it).every(inside)) { ids.push(it.id); } }
    store.select(add ? [...new Set([...store.selection, ...ids])] : ids);
  }

  // ---- pointer events --------------------------------------------------------------------------------------------------------------

  function onPointerDown(e) {
    if (e.button === 2) { return; }
    host.focus({ preventScroll: true });
    if ((e.pointerType === 'touch') !== (lastPointer === 'touch')) { lastPointer = e.pointerType === 'touch' ? 'touch' : 'mouse'; invalidate('sel'); }
    const sp = eventPoint(e);
    pointers.set(e.pointerId, { x: sp[0], y: sp[1], type: e.pointerType });
    try { svg.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    shiftDown = e.shiftKey;
    if (pointers.size === 2) {
      if (action && store.dragging) { store.cancel(); }
      action = null;
      band = null;
      const [p1, p2] = [...pointers.values()];
      gesture = { dist: Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1, mid: [(p1.x + p2.x) / 2, (p1.y + p2.y) / 2], s: view.s, world: toWorld((p1.x + p2.x) / 2, (p1.y + p2.y) / 2) };
      invalidate('tool');
      return;
    }
    if (pointers.size > 2) { return; }
    e.preventDefault();
    const p = toWorld(sp[0], sp[1]);
    if (e.button === 1 || spaceDown || tool === 'pan') {
      action = { type: 'pan', last: sp };
      setCursor('grabbing');
      return;
    }
    const touch = e.pointerType === 'touch';
    switch (tool) {
      case 'wall': {
        const s = snap(p, { from: chain?.last });
        if (!chain) {
          chain = { start: s.p, last: s.p, cursor: s.p, typed: '', count: 0, guides: [], mark: s.mark };
          action = { type: 'wallFirst', down: sp, moved: false };
        } else {
          chain.cursor = s.p; chain.guides = s.guides; chain.mark = s.mark;
          action = { type: 'wallNext', down: sp, moved: false };
        }
        invalidate('tool');
        status();
        return;
      }
      case 'room': {
        if (toolOpts.mode === 'poly') {
          const s = snap(p, { from: poly?.pts.at(-1) || null });
          action = { type: 'polyClick', down: sp, p: s.p };
          if (!poly) { poly = { pts: [], cursor: s.p, guides: s.guides, mark: s.mark }; }
          return;
        }
        const s = snap(p);
        rectDraft = { a: s.p, b: s.p, guides: s.guides, mark: s.mark };
        action = { type: 'roomRect', down: sp };
        invalidate('tool');
        return;
      }
      case 'opening':
        action = { type: 'openingClick', down: sp };
        ghost = openingGhost(p);
        invalidate('tool');
        return;
      case 'item':
        action = { type: 'itemClick', down: sp };
        ghost = { item: itemAt(toolOpts.kind, p) };
        invalidate('tool');
        return;
      case 'measure': {
        const s = snap(p);
        measure = { a: s.p, b: s.p, guides: [] };
        action = { type: 'measure', down: sp };
        invalidate('tool');
        return;
      }
      default: break;
    }
    // select
    const h = hitHandle(sp[0], sp[1]);
    if (h) {
      action = { type: 'handle', handle: h, start: p, down: sp, moved: false };
      return;
    }
    const hit = hitTest(p);
    if (hit) {
      if (e.shiftKey) {
        store.select(hit.obj.id, { add: true });
        action = { type: 'tap', down: sp, hit };
        return;
      }
      if (touch && !store.isSelected(hit.obj.id)) {
        // a finger on something not selected: a drag moves the view (on a phone a room fills the screen), a tap selects it
        action = { type: 'pan', last: sp, down: sp, tapSelect: hit };
        return;
      }
      if (!store.isSelected(hit.obj.id)) { store.select(hit.obj.id); }
      if (readonly) { action = { type: 'tap', down: sp, hit }; return; }
      startMove(hit, p);
      action.down = sp;
      return;
    }
    if (!e.shiftKey && store.selection.length) { store.select([]); }
    if (touch || readonly) {
      action = { type: 'pan', last: sp, tapEmpty: true, down: sp };
    } else {
      action = { type: 'band', down: sp, a: p, add: e.shiftKey };
    }
  }

  function onPointerMove(e) {
    const sp = eventPoint(e);
    if (pointers.has(e.pointerId)) { pointers.set(e.pointerId, { x: sp[0], y: sp[1], type: e.pointerType }); }
    shiftDown = e.shiftKey;
    if (gesture && pointers.size >= 2) {
      const [p1, p2] = [...pointers.values()];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
      const mid = [(p1.x + p2.x) / 2, (p1.y + p2.y) / 2];
      const s = clamp(gesture.s * dist / gesture.dist, MIN_S, MAX_S);
      setView(gesture.world[0] - mid[0] / s, gesture.world[1] - mid[1] / s, s);
      return;
    }
    const p = toWorld(sp[0], sp[1]);
    const moved = action?.down ? Math.hypot(sp[0] - action.down[0], sp[1] - action.down[1]) > DRAG : true;
    if (action) {
      switch (action.type) {
        case 'pan': {
          const dx = sp[0] - action.last[0], dy = sp[1] - action.last[1];
          action.last = sp;
          if (action.tapEmpty && Math.hypot(sp[0] - action.down[0], sp[1] - action.down[1]) > DRAG) { action.tapEmpty = false; }
          setView(view.x - dx / view.s, view.y - dy / view.s, view.s);
          return;
        }
        case 'move':
          if (!action.moved && !moved) { return; }
          dragMove(p);
          return;
        case 'handle':
          if (!action.moved && !moved) { return; }
          dragHandle(p);
          invalidate('tool');
          return;
        case 'band':
          if (!moved && !band) { return; }
          band = { a: action.a, b: p };
          invalidate('tool');
          return;
        case 'wallFirst': case 'wallNext': {
          if (moved) { action.moved = true; }
          const s = snap(p, { from: chain.last });
          chain.cursor = s.p; chain.guides = s.guides; chain.mark = s.mark;
          invalidate('tool');
          return;
        }
        case 'roomRect': {
          const s = snap(p);
          rectDraft.b = s.p; rectDraft.guides = s.guides; rectDraft.mark = s.mark;
          invalidate('tool');
          return;
        }
        case 'openingClick':
          ghost = openingGhost(p);
          invalidate('tool');
          return;
        case 'itemClick':
          ghost = { item: itemAt(toolOpts.kind, p) };
          invalidate('tool');
          return;
        case 'measure': {
          const s = snap(p, { from: measure.a });
          measure.b = s.p; measure.guides = s.guides;
          invalidate('tool');
          return;
        }
        case 'polyClick': {
          const s = snap(p, { from: poly?.pts.at(-1) || null });
          poly.cursor = s.p; poly.guides = s.guides; poly.mark = s.mark;
          invalidate('tool');
          return;
        }
        default: return;
      }
    }
    // hovering (a mouse or a pen without a button)
    if (e.pointerType === 'touch') { return; }
    switch (tool) {
      case 'wall': {
        const s = snap(p, { from: chain?.last || null });
        if (chain) { chain.cursor = s.p; chain.guides = s.guides; chain.mark = s.mark; } else { ghost = { mark: s.mark, guides: s.guides }; }
        invalidate('tool');
        return;
      }
      case 'room': {
        const s = snap(p, { from: poly?.pts.at(-1) || null });
        if (poly) { poly.cursor = s.p; poly.guides = s.guides; poly.mark = s.mark; } else { ghost = { mark: s.mark, guides: s.guides }; }
        invalidate('tool');
        return;
      }
      case 'opening':
        ghost = openingGhost(p);
        invalidate('tool');
        return;
      case 'item':
        ghost = { item: itemAt(toolOpts.kind, p) };
        invalidate('tool');
        return;
      case 'select': {
        const h = hitHandle(sp[0], sp[1]);
        const hit = h ? null : hitTest(p);
        const id = hit?.obj.id || null;
        if ((h?.key || null) !== (hoverHandle?.key || null)) { hoverHandle = h; invalidate('sel'); }
        if (id !== hoverId) { hoverId = id; invalidate('hover'); }
        setCursor(spaceDown ? 'grab' : h ? (h.type === 'itemRotate' ? 'rotate' : h.type === 'roomMid' ? 'copy' : 'grab') : hit && !readonly ? (store.isSelected(id) ? 'move' : 'pointer') : 'default');
        return;
      }
      default: return;
    }
  }

  function isDoubleTap(sp, id) {
    const now = performance.now();
    const double = lastTap && now - lastTap.time < DOUBLE_MS && Math.hypot(sp[0] - lastTap.x, sp[1] - lastTap.y) < 12 && lastTap.id === id;
    lastTap = double ? null : { time: now, x: sp[0], y: sp[1], id };
    return double;
  }

  function onPointerUp(e) {
    const sp = eventPoint(e);
    pointers.delete(e.pointerId);
    try { svg.releasePointerCapture(e.pointerId); } catch { /* released */ }
    if (gesture) {
      if (pointers.size < 2) { gesture = null; }
      action = null;
      return;
    }
    const a = action;
    action = null;
    if (!a) { return; }
    const p = toWorld(sp[0], sp[1]);
    const moved = a.down ? Math.hypot(sp[0] - a.down[0], sp[1] - a.down[1]) > DRAG : false;
    switch (a.type) {
      case 'pan':
        setCursor(toolCursor());
        if (a.tapSelect && !moved) {
          store.select(a.tapSelect.obj.id);
          if (isDoubleTap(sp, a.tapSelect.obj.id)) { onOpen(a.tapSelect.obj.id); }
          return;
        }
        if (a.tapEmpty && isDoubleTap(sp, '')) { zoomAt(sp[0], sp[1], 1.6); }
        return;
      case 'move':
        if (a.moved) {
          store.commit(label('Move'));
        } else if (isDoubleTap(sp, a.hit.obj.id)) {
          onOpen(a.hit.obj.id);
        } else if (store.selection.length > 1 && !e.shiftKey) {
          store.select(a.hit.obj.id);
        }
        invalidate('sel');
        return;
      case 'tap':
        if (isDoubleTap(sp, a.hit.obj.id)) { onOpen(a.hit.obj.id); }
        return;
      case 'handle': {
        const h = a.handle;
        if (a.moved) {
          store.commit(label(h.type === 'itemRotate' ? 'Rotate' : h.type === 'itemCorner' || h.type === 'openingEnd' ? 'Resize' : h.type === 'roomMid' ? 'Corner' : 'Move'));
        } else if (h.type === 'roomCorner' && isDoubleTap(sp, h.id + h.key)) {
          const room = M.findById(plan(), h.id)?.obj;
          if (room && room.pts.length > 3) { store.update(pl => { pl.rooms.find(x => x.id === h.id).pts.splice(h.index, 1); }, label('Corner')); }
        } else if (h.type === 'roomCorner') {
          isDoubleTap(sp, h.id + h.key);
        }
        invalidate('sel', 'tool');
        return;
      }
      case 'band':
        if (band) { bandSelect(band.a, band.b, a.add); }
        band = null;
        invalidate('tool');
        return;
      case 'wallFirst':
        if (a.moved && chain && M.dist(chain.last, chain.cursor) >= M.MIN_WALL) { addChainWall(chain.cursor); }
        return;
      case 'wallNext':
        if (!chain) { return; }
        if (M.dist(chain.cursor, chain.last) * view.s < 4) { finishChain(); return; }
        addChainWall(chain.cursor);
        return;
      case 'roomRect':
        if (rectDraft) { placeRoomRect(rectDraft.a, rectDraft.b); }
        rectDraft = null;
        invalidate('tool');
        return;
      case 'polyClick': {
        if (!poly) { return; }
        const s = snap(p, { from: poly.pts.at(-1) || null });
        const first = poly.pts[0];
        const last = poly.pts.at(-1);
        if (poly.pts.length >= 3 && first && M.dist(s.p, first) * view.s < 12) { finishPoly(); return; }
        if (poly.pts.length >= 3 && last && M.dist(s.p, last) * view.s < 5) { finishPoly(); return; }
        if (!last || M.dist(s.p, last) >= 1) { poly.pts.push(s.p); }
        poly.cursor = s.p;
        invalidate('tool');
        status();
        return;
      }
      case 'openingClick':
        if (!moved || ghost) { placeOpening(openingGhost(p)); }
        return;
      case 'itemClick':
        placeItem(toolOpts.kind, p);
        return;
      case 'measure':
        if (!moved) { measure = null; invalidate('tool'); }
        return;
      default:
    }
  }

  function onPointerCancel(e) {
    pointers.delete(e.pointerId);
    if (gesture && pointers.size < 2) { gesture = null; }
    if (action && store.dragging) { store.cancel(); }
    action = null;
    band = null;
    rectDraft = null;
    invalidate('tool', 'sel');
  }

  function onPointerLeave(e) {
    if (e.pointerType === 'touch' || action) { return; }
    if (hoverId || hoverHandle) { hoverId = null; hoverHandle = null; invalidate('hover', 'sel'); }
    if (tool === 'opening' || tool === 'item' || (tool === 'wall' && !chain) || (tool === 'room' && !poly)) { ghost = null; invalidate('tool'); }
  }

  function onWheel(e) {
    e.preventDefault();
    const sp = eventPoint(e);
    const lines = e.deltaMode === 1;
    const mouseWheel = lines || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
    if (e.ctrlKey || e.metaKey || mouseWheel) {
      const dy = lines ? e.deltaY * 33 : e.deltaY;
      zoomAt(sp[0], sp[1], Math.exp(-dy * (e.ctrlKey && !mouseWheel ? 0.01 : 0.0018)));
    } else {
      setView(view.x + e.deltaX / view.s, view.y + e.deltaY / view.s, view.s);
    }
  }

  // ---- drop from the catalog -------------------------------------------------------------------------------------------------------

  function onDragOver(e) {
    if (readonly || !e.dataTransfer || ![...e.dataTransfer.types].includes(ITEM_DROP_TYPE)) { return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }

  function onDrop(e) {
    if (readonly || !e.dataTransfer) { return; }
    const kind = e.dataTransfer.getData(ITEM_DROP_TYPE);
    if (!kind) { return; }
    e.preventDefault();
    const sp = eventPoint(e);
    shiftDown = e.shiftKey;
    const it = itemAt(kind, toWorld(sp[0], sp[1]));
    store.update(pl => { pl.items.push(it); }, label('Item'));
    store.select(it.id);
    host.focus({ preventScroll: true });
  }

  // ---- keyboard ----------------------------------------------------------------------------------------------------------------------

  function isActive() {
    return host.isConnected && host.offsetWidth > 0 && host.offsetHeight > 0 && !host.closest('[hidden]');
  }

  function editableTarget(e) {
    const el = e.target;
    return el && el !== host && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName));
  }

  function nudge(dx, dy) {
    const ids = [...store.selection];
    if (!ids.length) { return; }
    const only = ids.length === 1 ? M.findById(plan(), ids[0]) : null;
    if (only?.kind === 'opening') {
      store.update(pl => {
        const o = pl.openings.find(x => x.id === ids[0]);
        const w = pl.walls.find(x => x.id === o.wall);
        if (!w) { return false; }
        const d = M.wallDir(w), len = M.wallLength(w), half = Math.min(o.w, len) / 2;
        o.at = M.round1(clamp(o.at + dx * d[0] + dy * d[1], half, Math.max(half, len - half)));
      }, label('Move'));
      return;
    }
    store.update(pl => moveObjects(pl, ids, [dx, dy]), label('Move'));
  }

  function onKeyDown(e) {
    if (!isActive() || editableTarget(e)) { return; }
    shiftDown = e.shiftKey;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === ' ' && !mod) {
      if (!spaceDown) { spaceDown = true; setCursor('grab'); }
      e.preventDefault();
      return;
    }
    if (chain && !mod) {
      if (/^[0-9]$/.test(e.key) || ((e.key === ',' || e.key === '.') && !chain.typed.includes(',') && !chain.typed.includes('.'))) {
        if (chain.typed.length < 7) { chain.typed += e.key; }
        e.preventDefault();
        invalidate('tool');
        status();
        return;
      }
      if (e.key === 'Backspace' && chain.typed) {
        chain.typed = chain.typed.slice(0, -1);
        e.preventDefault();
        invalidate('tool');
        status();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const len = parseFloat(chain.typed.replace(',', '.'));
        if (len >= M.MIN_WALL) {
          let dir = M.sub(chain.cursor, chain.last);
          const dl = Math.hypot(dir[0], dir[1]);
          dir = dl > 0.01 ? M.scale(dir, 1 / dl) : [1, 0];
          addChainWall(M.roundPoint(M.add(chain.last, M.scale(dir, Math.min(len, 100000)))));
        } else if (!chain.typed) {
          finishChain();
        }
        return;
      }
    }
    if (poly && !mod && e.key === 'Backspace') {
      poly.pts.pop();
      if (!poly.pts.length) { poly = null; }
      e.preventDefault();
      invalidate('tool');
      status();
      return;
    }
    if (poly && e.key === 'Enter') { e.preventDefault(); finishPoly(); return; }
    if (e.key === 'Escape') {
      if (action && store.dragging) { store.cancel(); action = null; invalidate('tool', 'sel'); return; }
      if (chain || poly || rectDraft || measure || band) { resetTransient(); status(); return; }
      if (tool !== 'select') { ghost = null; invalidate('tool'); onToolEnd(); return; }
      if (store.selection.length) { store.select([]); }
      return;
    }
    if (readonly) { return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && store.selection.length && !mod) {
      e.preventDefault();
      store.deleteSelection();
      return;
    }
    if (e.key.startsWith('Arrow') && store.selection.length && !mod) {
      e.preventDefault();
      const step = (snapOn ? 10 : 1) * (e.shiftKey ? 10 : 1);
      const v = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      nudge(v[0], v[1]);
      return;
    }
    if (mod && (e.key === 'd' || e.key === 'D') && store.selection.length) {
      e.preventDefault();
      const ids = [...store.selection];
      let fresh = [];
      store.update(pl => { fresh = duplicateObjects(pl, ids); return fresh.length > 0; }, label('Duplicate'));
      if (fresh.length) { store.select(fresh); }
      return;
    }
    if ((e.key === 'r' || e.key === 'R') && !mod && !e.altKey) {
      const items = store.selection.filter(id => M.findById(plan(), id)?.kind === 'item');
      if (!items.length) { return; }
      e.preventDefault();
      const by = e.shiftKey ? -90 : 90;
      store.update(pl => { for (const it of pl.items) { if (items.includes(it.id)) { it.r = M.normalizeAngle((it.r || 0) + by); } } }, label('Rotate'));
    }
  }

  function onKeyUp(e) {
    shiftDown = e.shiftKey;
    if (e.key === ' ') { spaceDown = false; setCursor(toolCursor()); }
  }

  function onBlur() { spaceDown = false; shiftDown = false; }

  svg.addEventListener('pointerdown', onPointerDown);
  svg.addEventListener('pointermove', onPointerMove);
  svg.addEventListener('pointerup', onPointerUp);
  svg.addEventListener('pointercancel', onPointerCancel);
  svg.addEventListener('pointerleave', onPointerLeave);
  svg.addEventListener('wheel', onWheel, { passive: false });
  svg.addEventListener('contextmenu', e => e.preventDefault());
  host.addEventListener('dragover', onDragOver);
  host.addEventListener('drop', onDrop);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  const unsubscribe = store.subscribe(e => {
    if (e.type === 'plan' || e.type === 'preview') {
      invalidate('world');
      if (e.type === 'plan' && e.replaced) {
        const b = contentBounds();
        const visible = b && size.w && !(b.maxX < view.x || b.minX > view.x + size.w / view.s || b.maxY < view.y || b.minY > view.y + size.h / view.s);
        if (!visible) { zoomToFit(); }
      }
    } else if (e.type === 'selection') {
      invalidate('sel', 'hover');
      if (tool === 'select') { status(); }
    } else if (e.type === 'floor') {
      fitted = false;
      zoomToFit();
      invalidate('world');
    }
  });

  // ---- export ------------------------------------------------------------------------------------------------------------------------

  /** The plan as a standalone SVG for a presentation: white paper, rooms, walls, openings, furniture, room labels and the dimensions of the outer walls. */
  function exportSvg({ labels = true, dimensions = true, strokeScale = 1 } = {}) {
    const pl = plan();
    const b = M.planBounds(pl) || { minX: 0, minY: 0, maxX: 500, maxY: 400, width: 500, height: 400 };
    const ppc = clamp(1800 / Math.max(b.width, b.height, 200), 0.5, 3);
    const margin = (dimensions ? 120 : 50) / Math.max(ppc, 0.5) * 1.2 + 30;
    const vb = { x: b.minX - margin, y: b.minY - margin, w: b.width + 2 * margin, h: b.height + 2 * margin + (labels ? 40 / ppc + 20 : 0) };
    const c = contentMarkup(pl);
    let extra = '';
    if (labels) { extra += labelsMarkup(pl, ppc, c.index, { wallLengths: false }); }
    if (dimensions) {
      for (const w of pl.walls) {
        const len = M.wallLength(w);
        if (len * ppc < 40) { continue; }
        const o = outerSide(pl, w);
        if (!o.outer) { continue; }
        extra += dimLine(w.a, w.b, M.scale(M.wallNormal(w), o.side * ((w.t || 12) / 2 + 26 / ppc)), ppc, { quiet: true });
      }
    }
    if (labels && pl.rooms.length) {
      const text = t('Js.Plan2d.Export.Areas', M.formatArea(M.livingArea(pl)), M.formatArea(M.totalArea(pl)));
      extra += `<text x="${f(b.minX)}" y="${f(vb.y + vb.h - 18 / ppc)}" font-size="${f(12 / ppc)}" class="mr-p-foot">${esc(text)}</text>`;
    }
    const W = Math.round(vb.w * ppc * strokeScale), H = Math.round(vb.h * ppc * strokeScale);
    const k = strokeScale;
    const css = `.mr-p-room{stroke:none}.mr-p-walls{fill:#2b2b2e}.mr-p-threshold{fill:#ece9e3;stroke:none}.mr-p-window{fill:#e6f0f5;stroke:#2b2b2e;stroke-width:${k}px}`
      + `.mr-p-glass{stroke:#2b2b2e;stroke-width:${0.8 * k}px}.mr-p-leaf{fill:#fff;stroke:#2b2b2e;stroke-width:${1.1 * k}px}.mr-p-arc{fill:none;stroke:#8e8e93;stroke-width:${0.8 * k}px;stroke-dasharray:${3 * k} ${2.5 * k}}`
      + `.mr-s{stroke:#4a4a4f;stroke-width:${k}px;stroke-linejoin:round;stroke-linecap:round}.mr-s--thin{stroke-width:${0.7 * k}px}.mr-s--faint{stroke:#9a9aa0;stroke-width:${0.6 * k}px}`
      + `.mr-s--dash{stroke-dasharray:${3 * k} ${2 * k}}.mr-s--light{stroke:#c7c7cc;stroke-width:${0.8 * k}px}.mr-s--glass{stroke:#7fb0c7}.mr-s--none{stroke:none}.mr-s--back{stroke-width:${3 * k}px}.mr-s--dot{stroke:none;fill:#4a4a4f}`
      + `text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;text-anchor:middle}.mr-p-label-name{fill:#1d1d1f;font-weight:600;paint-order:stroke;stroke:#fff;stroke-linejoin:round}`
      + `.mr-p-label-area{fill:#6e6e73;paint-order:stroke;stroke:#fff;stroke-linejoin:round}.mr-p-dim{stroke:#8e8e93;stroke-width:${0.8 * k}px}.mr-p-dim--ext{stroke:#c7c7cc}`
      + `.mr-p-pill rect{fill:#fff;stroke:#d1d1d6;stroke-width:${0.6 * k}px}.mr-p-pill text{fill:#3a3a3c;font-weight:500}.mr-p-foot{fill:#6e6e73;text-anchor:start}`
      + `.mr-p-item--high{opacity:.85}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${f(vb.x)} ${f(vb.y)} ${f(vb.w)} ${f(vb.h)}"><style>${css}</style>`
      + `<rect x="${f(vb.x)}" y="${f(vb.y)}" width="${f(vb.w)}" height="${f(vb.h)}" fill="#ffffff"/>`
      + `${c.rooms}${c.walls}${c.openings}${c.items}${extra}</svg>`;
  }

  /** The plan as a PNG (a Blob), scale × the size of exportSvg. */
  function exportPng(scale = 2) {
    const k = clamp(+scale || 2, 0.25, 6);
    const markup = exportSvg({ strokeScale: k });
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('png'))), 'image/png');
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('svg')); };
      img.src = url;
    });
  }

  // ---- start -------------------------------------------------------------------------------------------------------------------------

  setCursor(toolCursor());
  measureSize();
  invalidate('world', 'transform', 'grid');
  status();

  return {
    setTool,
    get tool() { return tool; },
    setSnap(on) { snapOn = !!on; invalidate('tool'); },
    get snap() { return snapOn; },
    zoomToFit() { fitted = false; measureSize(); zoomToFit(); },
    zoomBy(factor) { if (size.w) { zoomAt(size.w / 2, size.h / 2, factor); } },
    get zoomPercent() { return Math.round(view.s * 100); },
    resize() { measureSize(); invalidate('grid', 'world'); },
    exportSvg,
    exportPng,
    destroy() {
      unsubscribe();
      resizeObserver?.disconnect();
      if (raf) { cancelAnimationFrame(raf); }
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      host.removeEventListener('dragover', onDragOver);
      host.removeEventListener('drop', onDrop);
      svg.remove();
      host.classList.remove('mr-plan2d');
      delete host.dataset.cursor;
    },
  };
}
