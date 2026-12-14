// Snapping of the canvas (docs/EDITOR.md "canvas.js"): alignment to the edges and centres of siblings, the parent and its layout
// grid; equal spacing; the pixel grid; the distances to the nearest neighbours while dragging. Pure functions on boxes { x, y, width,
// height } in page coordinates (tests/js/canvas-snap.test.mjs). The red measuring lines between two layers (Alt) are inspect.js's
// measureBoxes: the same lines the Inspect panel and the viewer draw.
//
// Snap targets: { x: [line], y: [line], boxes: [box], parent: box | null } with line = { v, box, center?, grid?, parent? }.
// A match on an axis: { d (what to add to the moving edges), kind ('start' | 'center' | 'end' | 'spacing'), line }.

const EPS = 0.01;

const start = (b, axis) => (axis === 'x' ? b.x : b.y);
const size = (b, axis) => (axis === 'x' ? b.width : b.height);
const end = (b, axis) => start(b, axis) + size(b, axis);
const center = (b, axis) => start(b, axis) + size(b, axis) / 2;
const other = axis => (axis === 'x' ? 'y' : 'x');
const edgeValue = (b, axis, kind) => (kind === 'start' ? start(b, axis) : kind === 'end' ? end(b, axis) : center(b, axis));

/** Rounds to a step (the pixel grid: 1). */
export const roundTo = (v, step = 1) => (step > 0 ? Math.round(v / step) * step : v);

/** The box moved by (dx, dy). */
export const moveBox = (b, dx, dy) => ({ x: b.x + dx, y: b.y + dy, width: b.width, height: b.height });

/** True when two ranges overlap by more than a hair. */
const overlaps = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0) > EPS;

/**
 * The snap targets of boxes (siblings), the parent's box (edges and centre) and extra lines ({ x: [values], y: [values] }, e.g. the
 * columns of a layout grid, drawn across the parent).
 */
export function buildTargets(boxes, { parent = null, lines = null } = {}) {
  const x = [];
  const y = [];
  const add = (b, flags = {}) => {
    x.push({ v: b.x, box: b, ...flags }, { v: b.x + b.width / 2, box: b, center: true, ...flags }, { v: b.x + b.width, box: b, ...flags });
    y.push({ v: b.y, box: b, ...flags }, { v: b.y + b.height / 2, box: b, center: true, ...flags }, { v: b.y + b.height, box: b, ...flags });
  };
  for (const b of boxes ?? []) { if (b) { add(b); } }
  if (parent) { add(parent, { parent: true }); }
  for (const v of lines?.x ?? []) { x.push({ v, box: parent, grid: true }); }
  for (const v of lines?.y ?? []) { y.push({ v, box: parent, grid: true }); }
  return { x, y, boxes: (boxes ?? []).filter(Boolean), parent };
}

/**
 * Where a moving box would place itself at equal distances on an axis: [{ d, gap }] (d = what to add to its position). Candidates:
 * the middle between its neighbours, and the gap to a neighbour equal to a gap already in the row.
 */
export function spacingCandidates(box, boxes, axis) {
  const o = other(axis);
  const row = boxes.filter(b => overlaps(start(b, o), end(b, o), start(box, o), end(box, o)))
    .sort((a, b) => start(a, axis) - start(b, axis));
  if (!row.length) { return []; }
  const s = start(box, axis);
  const e = end(box, axis);
  const w = size(box, axis);
  const before = row.filter(b => end(b, axis) <= s + w / 2 && end(b, axis) <= e).reduce((best, b) => (!best || end(b, axis) > end(best, axis) ? b : best), null);
  const after = row.filter(b => start(b, axis) >= s + w / 2 && start(b, axis) >= s).reduce((best, b) => (!best || start(b, axis) < start(best, axis) ? b : best), null);
  const gaps = rowGaps(row, axis).map(g => g.distance);
  const out = [];
  if (before && after) {
    const free = start(after, axis) - end(before, axis) - w;
    if (free >= 0) { out.push({ d: end(before, axis) + free / 2 - s, gap: free / 2 }); }
  }
  for (const g of gaps) {
    if (before) { out.push({ d: end(before, axis) + g - s, gap: g }); }
    if (after) { out.push({ d: start(after, axis) - g - w - s, gap: g }); }
  }
  return out;
}

/** The gaps between boxes of a row that follow each other without overlapping: [{ a, b, distance }]. */
function rowGaps(row, axis) {
  const sorted = [...row].sort((a, b) => start(a, axis) - start(b, axis));
  const out = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    const d = start(b, axis) - end(a, axis);
    if (d > EPS) { out.push({ a, b, distance: d }); }
  }
  return out;
}

/**
 * Snaps a moving box to targets: { dx, dy, x: match | null, y: match | null }. `edges` names the moving edges per axis (default all
 * three: 'start', 'center', 'end'; a resize passes only the edge it drags); `threshold` in page units; `spacing` also tries equal
 * distances (moves only); `axes` switches an axis off ({ x: true, y: false } while Shift keeps a move horizontal). The nearest
 * candidate wins; on a tie an alignment wins over spacing.
 */
export function snapBox(box, targets, { threshold = 4, edges = null, spacing = true, axes = null } = {}) {
  const result = { dx: 0, dy: 0, x: null, y: null };
  for (const axis of ['x', 'y']) {
    if (axes && axes[axis] === false) { continue; }
    const kinds = edges ? (edges[axis] ?? []) : ['start', 'center', 'end'];
    if (!kinds.length) { continue; }
    let best = null;
    for (const kind of kinds) {
      const m = edgeValue(box, axis, kind);
      for (const line of targets?.[axis] ?? []) {
        const d = line.v - m;
        if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.d) - 1e-9)) { best = { d, kind, line }; }
      }
    }
    if (spacing && !edges) {
      for (const c of spacingCandidates(box, targets?.boxes ?? [], axis)) {
        if (Math.abs(c.d) <= threshold && (!best || Math.abs(c.d) < Math.abs(best.d) - 0.25)) { best = { d: c.d, kind: 'spacing', gap: c.gap }; }
      }
    }
    if (best) {
      result[axis] = best;
      if (axis === 'x') { result.dx = best.d; } else { result.dy = best.d; }
    }
  }
  return result;
}

/** Snaps a single point (a corner being drawn, a pen point): { x, y, snapped: { x, y } }. */
export function snapPoint(p, targets, { threshold = 4 } = {}) {
  const r = snapBox({ x: p.x, y: p.y, width: 0, height: 0 }, targets, { threshold, edges: { x: ['start'], y: ['start'] }, spacing: false });
  return { x: p.x + r.dx, y: p.y + r.dy, snapped: { x: !!r.x, y: !!r.y } };
}

/**
 * The alignment guides of a box that sits where it snapped: [{ axis, v, from, to, marks: [{ x, y }] }] – axis 'x' is a vertical line
 * at x = v from y = from to y = to. Every target line within `eps` of an edge of the box is drawn across all boxes sharing it.
 */
export function alignmentGuides(box, targets, { eps = 0.01, edges = null } = {}) {
  const out = [];
  for (const axis of ['x', 'y']) {
    const o = other(axis);
    const kinds = edges ? (edges[axis] ?? []) : ['start', 'center', 'end'];
    const seen = new Map();   // v → guide
    for (const kind of kinds) {
      const v = edgeValue(box, axis, kind);
      for (const line of targets?.[axis] ?? []) {
        if (Math.abs(line.v - v) > eps) { continue; }
        const key = Math.round(v * 100) / 100;
        let g = seen.get(key);
        if (!g) {
          g = { axis, v, from: Infinity, to: -Infinity, marks: [] };
          seen.set(key, g);
          out.push(g);
          addMarks(g, box, axis, kind);
        }
        const b = line.box;
        if (b) {
          g.from = Math.min(g.from, start(b, o));
          g.to = Math.max(g.to, end(b, o));
          if (!line.grid) { addMarks(g, b, axis, line.center ? 'center' : (Math.abs(start(b, axis) - v) <= eps ? 'start' : 'end')); }
        }
        g.from = Math.min(g.from, start(box, o));
        g.to = Math.max(g.to, end(box, o));
      }
    }
  }
  return out;
}

function addMarks(g, b, axis, kind) {
  const o = other(axis);
  const at = (along, across) => (axis === 'x' ? { x: across, y: along } : { x: along, y: across });
  if (kind === 'center') {
    g.marks.push(at(center(b, o), g.v));
  } else {
    g.marks.push(at(start(b, o), g.v), at(end(b, o), g.v));
  }
}

/**
 * Equal spacing around a box on both axes: [{ axis, gap, segments: [{ from, to, distance }] }]: when the gap to a neighbour equals a
 * gap between other boxes of the row (or the gaps on both sides are equal), every gap of that size in the row is drawn.
 */
export function spacingHints(box, boxes, { eps = 0.5 } = {}) {
  const out = [];
  for (const axis of ['x', 'y']) {
    const o = other(axis);
    const row = boxes.filter(b => overlaps(start(b, o), end(b, o), start(box, o), end(box, o)));
    if (!row.length) { continue; }
    const all = rowGaps([...row, box], axis);
    const mine = all.filter(g => g.a === box || g.b === box);
    if (!mine.length) { continue; }
    for (const m of mine) {
      const same = all.filter(g => Math.abs(g.distance - m.distance) <= eps);
      if (same.length < 2) { continue; }
      const segments = same.map(g => segmentBetween(g.a, g.b, axis, g.distance));
      out.push({ axis, gap: m.distance, segments });
      break;
    }
  }
  return out;
}

function segmentBetween(a, b, axis, distance) {
  const o = other(axis);
  const lo = Math.max(start(a, o), start(b, o));
  const hi = Math.min(end(a, o), end(b, o));
  const across = hi > lo ? (lo + hi) / 2 : (center(a, o) + center(b, o)) / 2;
  const from = axis === 'x' ? { x: end(a, axis), y: across } : { x: across, y: end(a, axis) };
  const to = axis === 'x' ? { x: start(b, axis), y: across } : { x: across, y: start(b, axis) };
  return { from, to, distance };
}

/**
 * The distances from a box to its nearest neighbour on each side (boxes overlapping it across), or to the edges of the parent when
 * no neighbour is there: [{ axis, side, from, to, distance }] (axis 'x' = a horizontal line).
 */
export function neighbourDistances(box, boxes, parent = null) {
  const out = [];
  for (const axis of ['x', 'y']) {
    const o = other(axis);
    const row = boxes.filter(b => overlaps(start(b, o), end(b, o), start(box, o), end(box, o)));
    const s = start(box, axis);
    const e = end(box, axis);
    const before = row.filter(b => end(b, axis) <= s + EPS).reduce((best, b) => (!best || end(b, axis) > end(best, axis) ? b : best), null);
    const after = row.filter(b => start(b, axis) >= e - EPS).reduce((best, b) => (!best || start(b, axis) < start(best, axis) ? b : best), null);
    const inParent = parent && start(parent, axis) <= s + EPS && end(parent, axis) >= e - EPS;
    const line = (a, z, b, side) => {
      const distance = z - a;
      if (distance <= EPS) { return; }
      let across = center(box, o);
      if (b) {
        const lo = Math.max(start(b, o), start(box, o));
        const hi = Math.min(end(b, o), end(box, o));
        if (hi > lo) { across = (lo + hi) / 2; }
      }
      const p = v => (axis === 'x' ? { x: v, y: across } : { x: across, y: v });
      out.push({ axis, side, from: p(a), to: p(z), distance });
    };
    if (before) { line(end(before, axis), s, before, 'before'); } else if (inParent) { line(start(parent, axis), s, null, 'before'); }
    if (after) { line(e, start(after, axis), after, 'after'); } else if (inParent) { line(e, end(parent, axis), null, 'after'); }
  }
  return out;
}

/** True when `outer` contains `inner` (edges may touch). */
export const containsBox = (outer, inner) => inner.x >= outer.x - EPS && inner.y >= outer.y - EPS
  && inner.x + inner.width <= outer.x + outer.width + EPS && inner.y + inner.height <= outer.y + outer.height + EPS;

/**
 * The lines of layout grids of a frame in page coordinates (an unrotated frame at `box`): { x: [values], y: [values] } – the edges
 * of columns and rows (render.js draws the same).
 */
export function gridLines(grids, box) {
  const out = { x: [], y: [] };
  for (const g of grids ?? []) {
    if (!g || g.type === 'grid') { continue; }
    const columns = g.type !== 'rows';
    const length = columns ? box.width : box.height;
    const count = Math.max(1, Math.round(Number(g.count) || 1));
    const gutter = Math.max(0, Number(g.gutter) || 0);
    const margin = Math.max(0, Number(g.margin) || 0);
    let cell = Number(g.size) || 0;
    let first = margin;
    if (cell > 0) { first = (length - (count * cell + (count - 1) * gutter)) / 2; } else { cell = Math.max(0, (length - 2 * margin - gutter * (count - 1)) / count); }
    const base = columns ? box.x : box.y;
    for (let i = 0; i < count; i++) {
      const pos = base + first + i * (cell + gutter);
      (columns ? out.x : out.y).push(pos, pos + cell);
    }
  }
  return out;
}
