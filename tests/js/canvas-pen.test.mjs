// canvas-pen.js: path data ↔ contours, splitting, nearest points, flattening and inside tests, handles, smooth points, removing.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../src/MatFig/wwwroot/js/fig/model.js';
import * as P from '../../src/MatFig/wwwroot/js/fig/canvas-pen.js';
import { approx, loadTexts } from './fixtures.mjs';

loadTexts();

const pt = (x, y) => ({ x, y, in: null, out: null });

test('canvas-pen: straight contours read and write', () => {
  const [c] = P.pathToContours('M0 0 L10 0 L10 10 Z');
  assert.equal(c.closed, true);
  assert.deepEqual(c.points.map(p => [p.x, p.y]), [[0, 0], [10, 0], [10, 10]]);
  assert.ok(c.points.every(p => !p.in && !p.out));
  assert.equal(P.contoursToPath([c]), 'M0 0L10 0L10 10Z');
  // relative commands, H/V and several contours
  const two = P.pathToContours('m0 0 h10 v10 z M20 20 l5 5');
  assert.equal(two.length, 2);
  assert.deepEqual(two[0].points.map(p => [p.x, p.y]), [[0, 0], [10, 0], [10, 10]]);
  assert.equal(two[1].closed, false);
  assert.deepEqual(two[1].points.map(p => [p.x, p.y]), [[20, 20], [25, 25]]);
});

test('canvas-pen: curves keep their handles, quadratic curves become cubic ones', () => {
  const [c] = P.pathToContours('M0 0 C0 10 10 10 10 0');
  assert.deepEqual(c.points[0].out, { x: 0, y: 10 });
  assert.deepEqual(c.points[1].in, { x: 10, y: 10 });
  assert.equal(P.contoursToPath([c]), 'M0 0C0 10 10 10 10 0');
  const [q] = P.pathToContours('M0 0 Q5 10 10 0');
  approx(q.points[0].out.x, 10 / 3, 0.002); approx(q.points[0].out.y, 20 / 3, 0.002);
  approx(q.points[1].in.x, 20 / 3, 0.002); approx(q.points[1].in.y, 20 / 3, 0.002);
});

test('canvas-pen: a closing curve that ends on the first point joins it', () => {
  const [c] = P.pathToContours('M0 0 C5 -5 10 -5 10 0 C10 5 0 5 0 0 Z');
  assert.equal(c.closed, true);
  assert.equal(c.points.length, 2);
  assert.deepEqual(c.points[0].in, { x: 0, y: 5 });
  const back = P.contoursToPath([c]);
  assert.equal(back, 'M0 0C5 -5 10 -5 10 0C10 5 0 5 0 0Z');
});

test('canvas-pen: arcs (an ellipse) round-trip to the same shape', () => {
  const d = M.ellipsePath(100, 60);
  const contours = P.pathToContours(d);
  assert.equal(contours.length, 1);
  assert.equal(contours[0].closed, true);
  const back = P.contoursToPath(contours);
  const a = M.pathBounds(d);
  const b = M.pathBounds(back);
  for (const k of ['x', 'y', 'width', 'height']) { approx(b[k], a[k], 0.05, k); }
});

test('canvas-pen: splitting keeps the shape', () => {
  const line = { points: [pt(0, 0), pt(10, 0)], closed: false };
  assert.equal(P.splitSegment(line, 0, 0.5), 1);
  assert.deepEqual(line.points.map(p => [p.x, p.y]), [[0, 0], [5, 0], [10, 0]]);

  const [curve] = P.pathToContours('M0 0 C0 10 10 10 10 0');
  const before = P.segmentPoints(curve, 0);
  const quarter = P.cubicAt(before, 0.25);
  P.splitSegment(curve, 0, 0.5);
  assert.equal(curve.points.length, 3);
  const half = P.cubicAt(P.segmentPoints(curve, 0), 0.5);
  approx(half.x, quarter.x, 1e-9); approx(half.y, quarter.y, 1e-9);
  // the new point lies on the curve with smooth handles
  assert.ok(P.isSmooth(curve.points[1]));

  // the closing side of a closed contour
  const tri = { points: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: true };
  P.splitSegment(tri, 2, 0.5);
  assert.deepEqual(tri.points.map(p => [p.x, p.y]), [[0, 0], [10, 0], [10, 10], [5, 5]]);
});

test('canvas-pen: the nearest point on a path', () => {
  const contours = [{ points: [pt(0, 0), pt(100, 0)], closed: false }];
  const near = P.nearestOnContours(contours, { x: 30, y: 4 });
  approx(near.t, 0.3, 1e-9); approx(near.distance, 4, 1e-9);
  const [curve] = P.pathToContours('M0 0 C0 40 40 40 40 0');
  const top = P.cubicAt(P.segmentPoints(curve, 0), 0.5);
  const hit = P.nearestOnContours([curve], { x: top.x, y: top.y + 3 });
  approx(hit.t, 0.5, 0.01); approx(hit.distance, 3, 0.01);
  assert.equal(P.nearestOnContours([], { x: 0, y: 0 }), null);
});

test('canvas-pen: flattening, inside (non-zero) and distances', () => {
  const square = P.flattenContours(P.pathToContours('M0 0H10V10H0Z'));
  assert.ok(P.insidePolylines(square, { x: 5, y: 5 }));
  assert.ok(!P.insidePolylines(square, { x: 15, y: 5 }));
  approx(P.distanceToPolylines(square, { x: 15, y: 5 }), 5);
  // a hole drawn the other way round is empty; the same way round it is filled (non-zero)
  const holed = P.flattenContours(P.pathToContours('M0 0H30V30H0Z M10 10V20H20V10Z'));
  assert.ok(!P.insidePolylines(holed, { x: 15, y: 15 }));
  assert.ok(P.insidePolylines(holed, { x: 5, y: 5 }));
  const doubled = P.flattenContours(P.pathToContours('M0 0H30V30H0Z M10 10H20V20H10Z'));
  assert.ok(P.insidePolylines(doubled, { x: 15, y: 15 }));
  // an open contour is filled as if closed (as SVG does)
  const open = P.flattenContours(P.pathToContours('M0 0L10 0L10 10'));
  assert.ok(P.insidePolylines(open, { x: 8, y: 2 }));
  // curves are sampled finely
  const circle = P.flattenContours(P.pathToContours(M.ellipsePath(100, 100)));
  approx(P.distanceToPolylines(circle, { x: 50, y: -10 }), 10, 0.2);
});

test('canvas-pen: handles of smooth points mirror, Alt breaks them', () => {
  const p = { x: 0, y: 0, in: { x: -10, y: 0 }, out: { x: 10, y: 0 } };
  assert.ok(P.isSmooth(p));
  P.moveHandle(p, 'out', 0, 20);
  approx(p.in.x, 0, 1e-9); approx(p.in.y, -10, 1e-9);   // the angle follows, the length stays
  P.moveHandle(p, 'out', 30, 0, { mirror: false });
  approx(p.in.x, 0, 1e-9); approx(p.in.y, -10, 1e-9);
  assert.ok(!P.isSmooth(p));
  // a corner's other handle stays unless the length is mirrored too
  const q = { x: 0, y: 0, in: { x: 0, y: -5 }, out: { x: 5, y: 0 } };
  P.moveHandle(q, 'out', 10, 0);
  assert.deepEqual(q.in, { x: 0, y: -5 });
  P.moveHandle(q, 'out', 10, 0, { mirror: 'length' });
  approx(q.in.x, -10, 1e-9); approx(q.in.y, 0, 1e-9);
  // a handle dragged onto its point goes away
  P.moveHandle(q, 'out', 0, 0, { mirror: false });
  assert.equal(q.out, null);
});

test('canvas-pen: a point switches between corner and smooth', () => {
  const prev = pt(0, 0);
  const point = pt(30, 0);
  const next = pt(30, 30);
  P.toggleSmooth(point, prev, next);
  assert.ok(P.isSmooth(point));
  approx(Math.hypot(point.out.x - 30, point.out.y), 10, 1e-9);   // a third of the way to the next point
  P.toggleSmooth(point, prev, next);
  assert.equal(point.in, null);
  assert.equal(point.out, null);
  // the end of an open contour gets one handle
  const end = pt(30, 30);
  P.toggleSmooth(end, point, null);
  assert.equal(end.out, null);
  assert.ok(end.in);
});

test('canvas-pen: removing points, moving points, snapping angles, mapping', () => {
  const contours = [{ points: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: true }, { points: [pt(50, 50), pt(60, 60)], closed: false }];
  const left = P.removePoints(contours, [{ contour: 0, index: 1 }]);
  assert.equal(left.length, 2);
  assert.equal(left[0].points.length, 2);
  assert.equal(left[0].closed, false);   // two points cannot enclose anything
  const gone = P.removePoints(contours, [{ contour: 1, index: 0 }]);
  assert.equal(gone.length, 1);
  const p = { x: 1, y: 1, in: { x: 0, y: 1 }, out: { x: 2, y: 1 } };
  P.movePoint(p, 5, 5);
  assert.deepEqual([p.x, p.y, p.in.x, p.out.y], [6, 6, 5, 6]);
  const s = P.snapAngle({ x: 0, y: 0 }, { x: 10, y: 1 }, 45);
  approx(s.x, 10, 1e-9); approx(s.y, 0, 1e-9);
  const d = P.snapAngle({ x: 0, y: 0 }, { x: 10, y: 9 }, 45);
  approx(d.x, 9.5, 1e-9); approx(d.y, 9.5, 1e-9);
  const moved = P.mapContours(contours, (x, y) => ({ x: x + 100, y: y * 2 }));
  assert.deepEqual([moved[0].points[2].x, moved[0].points[2].y], [110, 20]);
  assert.equal(contours[0].points[2].x, 10);   // a new copy
});
