// Path geometry of the canvas (docs/EDITOR.md "canvas.js"): path data as contours of anchor points with Bézier handles (what the pen
// draws and the point editor changes), back to path data, splitting a segment, the nearest point on a path, flattening for hit tests.
// Pure functions without the DOM (tests/js/canvas-pen.test.mjs).
//
// A contour: { points: [{ x, y, in: { x, y } | null, out: { x, y } | null }], closed }. `in` is the handle of the segment that ends at
// the point, `out` the handle of the segment that starts there; null = a straight side. Coordinates are whatever the caller uses
// (node coordinates in the point editor, page coordinates while the pen draws).
import * as M from './model.js';

const EPS = 1e-6;
const n3 = v => M.round(v, 3);
const same = (a, b) => !!a && !!b && Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4;
const handle = (x, y, ax, ay) => (Math.abs(x - ax) < 1e-4 && Math.abs(y - ay) < 1e-4 ? null : { x, y });

/** Path data → contours (arcs and quadratic curves become cubic handles). */
export function pathToContours(d) {
  const segs = M.parsePath(M.transformPath(String(d ?? ''), (x, y) => [x, y]));
  const contours = [];
  let cur = null;
  let start = { x: 0, y: 0 };
  const last = () => cur.points[cur.points.length - 1];
  const open = (x, y) => {
    cur = { points: [{ x, y, in: null, out: null }], closed: false };
    contours.push(cur);
    start = { x, y };
  };
  for (const s of segs) {
    switch (s.c) {
      case 'M':
        open(s.p[0], s.p[1]);
        break;
      case 'L':
        if (!cur) { open(start.x, start.y); }
        cur.points.push({ x: s.p[0], y: s.p[1], in: null, out: null });
        break;
      case 'Q': {
        if (!cur) { open(start.x, start.y); }
        const a = last();
        const [qx, qy, x, y] = s.p;
        a.out = handle(a.x + (2 / 3) * (qx - a.x), a.y + (2 / 3) * (qy - a.y), a.x, a.y);
        cur.points.push({ x, y, in: handle(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y), out: null });
        break;
      }
      case 'C': {
        if (!cur) { open(start.x, start.y); }
        const a = last();
        const [x1, y1, x2, y2, x, y] = s.p;
        a.out = handle(x1, y1, a.x, a.y);
        cur.points.push({ x, y, in: handle(x2, y2, x, y), out: null });
        break;
      }
      case 'Z':
        if (cur) {
          cur.closed = true;
          // a closing curve that ends on the first point: that point takes the curve's handle
          if (cur.points.length > 1 && same(cur.points[0], last())) {
            const end = cur.points.pop();
            cur.points[0].in = end.in;
          }
        }
        cur = null;
        break;
      default:
        break;
    }
  }
  return contours.filter(c => c.points.length > 0);
}

/** Contours → path data (numbers rounded to 3 decimals). */
export function contoursToPath(contours) {
  let d = '';
  for (const c of contours ?? []) {
    const pts = c.points ?? [];
    if (!pts.length) { continue; }
    d += `M${n3(pts[0].x)} ${n3(pts[0].y)}`;
    const seg = (a, b) => {
      if (a.out || b.in) {
        const c1 = a.out ?? a;
        const c2 = b.in ?? b;
        return `C${n3(c1.x)} ${n3(c1.y)} ${n3(c2.x)} ${n3(c2.y)} ${n3(b.x)} ${n3(b.y)}`;
      }
      return `L${n3(b.x)} ${n3(b.y)}`;
    };
    for (let i = 1; i < pts.length; i++) { d += seg(pts[i - 1], pts[i]); }
    if (c.closed && pts.length > 1) {
      const a = pts[pts.length - 1];
      const b = pts[0];
      if (a.out || b.in) { d += seg(a, b); }
      d += 'Z';
    }
  }
  return d;
}

/** A deep copy of contours. */
export const cloneContours = contours => (contours ?? []).map(c => ({
  closed: !!c.closed,
  points: c.points.map(p => ({ x: p.x, y: p.y, in: p.in ? { ...p.in } : null, out: p.out ? { ...p.out } : null })),
}));

/** The number of segments of a contour (a closed one has one more: back to the first point). */
export const segmentCount = c => (c.points.length < 2 ? 0 : c.points.length - 1 + (c.closed ? 1 : 0));

/** The four control points of segment `i` of a contour: [p0, p1, p2, p3] (a straight side has p1 = p0, p2 = p3). */
export function segmentPoints(c, i) {
  const a = c.points[i];
  const b = c.points[(i + 1) % c.points.length];
  return [{ x: a.x, y: a.y }, a.out ? { ...a.out } : { x: a.x, y: a.y }, b.in ? { ...b.in } : { x: b.x, y: b.y }, { x: b.x, y: b.y }];
}

const isStraight = (c, i) => {
  const a = c.points[i];
  const b = c.points[(i + 1) % c.points.length];
  return !a.out && !b.in;
};

/** The point of a cubic at t. */
export function cubicAt(p, t) {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p[0].x + b * p[1].x + c * p[2].x + d * p[3].x, y: a * p[0].y + b * p[1].y + c * p[2].y + d * p[3].y };
}

const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/**
 * Splits segment `i` of contour `c` at `t` (0…1) by inserting a point there; the curve keeps its shape (de Casteljau).
 * Changes the contour in place and returns the index of the new point.
 */
export function splitSegment(c, i, t) {
  const n = c.points.length;
  const a = c.points[i];
  const b = c.points[(i + 1) % n];
  let point;
  if (isStraight(c, i)) {
    const p = lerp(a, b, t);
    point = { x: p.x, y: p.y, in: null, out: null };
  } else {
    const [p0, p1, p2, p3] = segmentPoints(c, i);
    const p01 = lerp(p0, p1, t); const p12 = lerp(p1, p2, t); const p23 = lerp(p2, p3, t);
    const p012 = lerp(p01, p12, t); const p123 = lerp(p12, p23, t);
    const mid = lerp(p012, p123, t);
    a.out = handle(p01.x, p01.y, a.x, a.y);
    b.in = handle(p23.x, p23.y, b.x, b.y);
    point = { x: mid.x, y: mid.y, in: handle(p012.x, p012.y, mid.x, mid.y), out: handle(p123.x, p123.y, mid.x, mid.y) };
  }
  c.points.splice(i + 1, 0, point);
  return i + 1;
}

function distSq(a, b) { const dx = a.x - b.x; const dy = a.y - b.y; return dx * dx + dy * dy; }

/** The distance from p to the segment a–b. */
export function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  let t = len > EPS ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * The nearest point of the contours to p: { contour, segment, t, point, distance } (null without segments). Curves are sampled and
 * the best sample refined, exact enough for clicks.
 */
export function nearestOnContours(contours, p) {
  let best = null;
  (contours ?? []).forEach((c, ci) => {
    const count = segmentCount(c);
    for (let i = 0; i < count; i++) {
      const pts = segmentPoints(c, i);
      const straight = isStraight(c, i);
      // a straight side is parametrised linearly (t is what splitSegment takes)
      const at = straight ? t => lerp(pts[0], pts[3], t) : t => cubicAt(pts, t);
      const steps = straight ? 1 : 24;
      let bt = 0;
      let bd = Infinity;
      if (steps === 1) {
        const a = pts[0]; const b = pts[3];
        const dx = b.x - a.x; const dy = b.y - a.y;
        const len = dx * dx + dy * dy;
        bt = len > EPS ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
        bd = distSq(at(bt), p);
      } else {
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const dd = distSq(at(t), p);
          if (dd < bd) { bd = dd; bt = t; }
        }
        // refine around the best sample
        let lo = Math.max(0, bt - 1 / steps);
        let hi = Math.min(1, bt + 1 / steps);
        for (let k = 0; k < 30; k++) {
          const m1 = lo + (hi - lo) / 3;
          const m2 = hi - (hi - lo) / 3;
          if (distSq(at(m1), p) < distSq(at(m2), p)) { hi = m2; } else { lo = m1; }
        }
        bt = (lo + hi) / 2;
        bd = distSq(at(bt), p);
      }
      if (!best || bd < best.distance) { best = { contour: ci, segment: i, t: bt, point: at(bt), distance: bd }; }
    }
  });
  if (best) { best.distance = Math.sqrt(best.distance); }
  return best;
}

/** Contours as polylines: [{ points: [{ x, y }], closed }] (curves sampled by their length). */
export function flattenContours(contours, { tolerance = 0.5 } = {}) {
  return (contours ?? []).map(c => {
    const out = c.points.length ? [{ x: c.points[0].x, y: c.points[0].y }] : [];
    const count = segmentCount(c);
    for (let i = 0; i < count; i++) {
      if (isStraight(c, i)) {
        const b = c.points[(i + 1) % c.points.length];
        out.push({ x: b.x, y: b.y });
        continue;
      }
      const pts = segmentPoints(c, i);
      const hull = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) + Math.hypot(pts[2].x - pts[1].x, pts[2].y - pts[1].y)
        + Math.hypot(pts[3].x - pts[2].x, pts[3].y - pts[2].y);
      const steps = Math.max(4, Math.min(64, Math.ceil(Math.sqrt(hull / Math.max(tolerance, 0.01)))));
      for (let k = 1; k <= steps; k++) { out.push(cubicAt(pts, k / steps)); }
    }
    return { points: out, closed: !!c.closed };
  });
}

/** True when p is inside the polylines by the non-zero rule (every contour counts as closed, as SVG fills them). */
export function insidePolylines(polys, p) {
  let winding = 0;
  for (const poly of polys) {
    const pts = poly.points;
    const n = pts.length;
    if (n < 3) { continue; }
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if (a.y <= p.y) {
        if (b.y > p.y && cross(a, b, p) > 0) { winding++; }
      } else if (b.y <= p.y && cross(a, b, p) < 0) {
        winding--;
      }
    }
  }
  return winding !== 0;
}

const cross = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);

/** The distance from p to the polylines (closed ones include the closing side). */
export function distanceToPolylines(polys, p) {
  let best = Infinity;
  for (const poly of polys) {
    const pts = poly.points;
    if (pts.length === 1) { best = Math.min(best, Math.hypot(p.x - pts[0].x, p.y - pts[0].y)); }
    for (let i = 1; i < pts.length; i++) { best = Math.min(best, distanceToSegment(p, pts[i - 1], pts[i])); }
    if (poly.closed && pts.length > 2) { best = Math.min(best, distanceToSegment(p, pts[pts.length - 1], pts[0])); }
  }
  return best;
}

/** True when a point's handles are on one line through it (a smooth point). */
export function isSmooth(point) {
  if (!point?.in || !point?.out) { return false; }
  const ax = point.in.x - point.x; const ay = point.in.y - point.y;
  const bx = point.out.x - point.x; const by = point.out.y - point.y;
  const la = Math.hypot(ax, ay); const lb = Math.hypot(bx, by);
  if (la < EPS || lb < EPS) { return false; }
  return (ax * bx + ay * by) / (la * lb) < -0.999;
}

/**
 * Moves one handle of a point ('in' or 'out') to (x, y). A smooth point keeps its other handle on the line (mirrored angle, own
 * length; `mirror: 'length'` mirrors the length too, `mirror: false` breaks the point).
 */
export function moveHandle(point, which, x, y, { mirror = 'angle' } = {}) {
  const other = which === 'in' ? 'out' : 'in';
  const wasSmooth = isSmooth(point);
  point[which] = handle(x, y, point.x, point.y);
  if (!mirror || !point[other] || (!wasSmooth && mirror !== 'length')) { return point; }
  const dx = x - point.x;
  const dy = y - point.y;
  const len = Math.hypot(dx, dy);
  if (len < EPS) { return point; }
  const keep = mirror === 'length' ? len : Math.hypot(point[other].x - point.x, point[other].y - point.y);
  point[other] = { x: point.x - (dx / len) * keep, y: point.y - (dy / len) * keep };
  return point;
}

/** Moves a point with its handles by (dx, dy). */
export function movePoint(point, dx, dy) {
  point.x += dx; point.y += dy;
  if (point.in) { point.in.x += dx; point.in.y += dy; }
  if (point.out) { point.out.x += dx; point.out.y += dy; }
  return point;
}

/**
 * Switches a point between a corner (no handles) and a smooth point (handles along the direction from the previous to the next
 * point, a third of the distance to each). `prev`/`next` may be null at the ends of an open contour.
 */
export function toggleSmooth(point, prev, next) {
  if (point.in || point.out) { point.in = null; point.out = null; return point; }
  const a = prev ?? point;
  const b = next ?? point;
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  let len = Math.hypot(dx, dy);
  if (len < EPS) { dx = 1; dy = 0; len = 1; }
  const ux = dx / len; const uy = dy / len;
  const li = prev ? Math.hypot(point.x - prev.x, point.y - prev.y) / 3 : 0;
  const lo = next ? Math.hypot(next.x - point.x, next.y - point.y) / 3 : 0;
  point.in = li > EPS ? { x: point.x - ux * li, y: point.y - uy * li } : null;
  point.out = lo > EPS ? { x: point.x + ux * lo, y: point.y + uy * lo } : null;
  return point;
}

/**
 * Removes points (a list of { contour, index }) from contours: the neighbours join with a straight or curved side; a contour left
 * with fewer than two points goes. Returns the new contours.
 */
export function removePoints(contours, list) {
  const drop = new Map();
  for (const { contour, index } of list ?? []) {
    if (!drop.has(contour)) { drop.set(contour, new Set()); }
    drop.get(contour).add(index);
  }
  const out = [];
  contours.forEach((c, ci) => {
    const gone = drop.get(ci);
    const points = gone ? c.points.filter((_, i) => !gone.has(i)) : c.points;
    if (points.length >= 2) { out.push({ closed: c.closed && points.length >= 3 ? c.closed : false, points }); }
  });
  return out;
}

/** The point on a ray from `from` through `to` snapped to steps of `step` degrees (Shift while drawing). */
export function snapAngle(from, to, step = 45) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < EPS) { return { x: to.x, y: to.y }; }
  const s = (step * Math.PI) / 180;
  const a = Math.round(Math.atan2(dy, dx) / s) * s;
  // keep the projection of the pointer on the snapped direction
  const proj = dx * Math.cos(a) + dy * Math.sin(a);
  return { x: from.x + Math.cos(a) * proj, y: from.y + Math.sin(a) * proj };
}

/** Maps every point and handle of contours by fn(x, y) → { x, y } (new contours). */
export function mapContours(contours, fn) {
  const map = p => (p ? fn(p.x, p.y) : null);
  return (contours ?? []).map(c => ({
    closed: !!c.closed,
    points: c.points.map(p => { const q = fn(p.x, p.y); return { x: q.x, y: q.y, in: map(p.in), out: map(p.out) }; }),
  }));
}
