// canvas-snap.js: snapping to edges, centres, the parent and its grid; equal spacing; the guides and hints; neighbour distances.
// (The measuring lines between two boxes are inspect.js's measureBoxes, tested in inspect.test.mjs.)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../src/MatFig/wwwroot/js/fig/canvas-snap.js';
import { approx } from './fixtures.mjs';

const box = (x, y, width, height) => ({ x, y, width, height });

test('canvas-snap: edges and centres snap within the threshold, the nearest wins', () => {
  const targets = S.buildTargets([box(0, 0, 100, 40)]);
  let r = S.snapBox(box(98, 60, 50, 20), targets, { threshold: 4 });
  assert.equal(r.dx, 2);
  assert.equal(r.x.kind, 'start');
  assert.equal(r.y, null);
  // centre to centre
  r = S.snapBox(box(37, 60, 20, 20), targets, { threshold: 4 });
  assert.equal(r.dx, 3);
  assert.equal(r.x.kind, 'center');
  // too far: nothing
  r = S.snapBox(box(110, 60, 20, 20), targets, { threshold: 4 });
  assert.equal(r.dx, 0);
  assert.equal(r.x, null);
  // an axis switched off (Shift keeps the move horizontal)
  r = S.snapBox(box(98, 41, 50, 20), targets, { threshold: 4, axes: { x: true, y: false } });
  assert.equal(r.dx, 2);
  assert.equal(r.dy, 0);
});

test('canvas-snap: the parent and its layout grid are targets', () => {
  const parent = box(0, 0, 400, 300);
  const lines = S.gridLines([{ type: 'columns', count: 4, gutter: 20, margin: 20 }], parent);
  // 4 columns of (400 − 40 − 60) / 4 = 75: 20…95, 115…190, 210…285, 305…380
  assert.deepEqual(lines.x, [20, 95, 115, 190, 210, 285, 305, 380]);
  const targets = S.buildTargets([], { parent, lines });
  let r = S.snapBox(box(113, 100, 30, 30), targets, { threshold: 4 });
  assert.equal(r.dx, 2);
  assert.ok(r.x.line.grid);
  r = S.snapBox(box(184, 136, 30, 30), targets, { threshold: 4 });
  assert.equal(r.dx, 1);    // the centre of the parent (200) by the box's centre (199)
  assert.equal(r.dy, -1);   // the middle (150) by the centre (151)
  const rows = S.gridLines([{ type: 'rows', count: 2, gutter: 10, margin: 0 }, { type: 'grid', size: 8 }], parent);
  assert.deepEqual(rows.y, [0, 145, 155, 300]);
  assert.deepEqual(rows.x, []);
});

test('canvas-snap: equal spacing snaps between neighbours and repeats gaps', () => {
  const a = box(0, 0, 10, 10);
  const b = box(20, 0, 10, 10);
  // after b with the same gap as a–b
  let r = S.snapBox(box(41, 0, 10, 10), S.buildTargets([a, b]), { threshold: 4 });
  assert.equal(r.x.kind, 'spacing');
  assert.equal(r.dx, -1);
  // in the middle between two
  const c = box(40, 0, 10, 10);
  r = S.snapBox(box(19, 2, 10, 6), S.buildTargets([a, c]), { threshold: 4 });
  assert.equal(r.x.kind, 'spacing');
  assert.equal(r.dx, 1);
  // a box that does not share the row is no neighbour
  r = S.snapBox(box(41, 50, 10, 10), S.buildTargets([a, b]), { threshold: 0.5 });
  assert.equal(r.x, null);
  // the hints show every gap of that size
  const hints = S.spacingHints(box(40, 0, 10, 10), [a, b]);
  assert.equal(hints.length, 1);
  assert.equal(hints[0].axis, 'x');
  assert.equal(hints[0].gap, 10);
  assert.equal(hints[0].segments.length, 2);
  assert.deepEqual(hints[0].segments.map(s => [s.from.x, s.to.x]), [[10, 20], [30, 40]]);
  assert.deepEqual(S.spacingHints(box(45, 0, 10, 10), [a, b]), []);
});

test('canvas-snap: alignment guides run across the boxes that share a line', () => {
  const targets = S.buildTargets([box(0, 0, 100, 40), box(0, 200, 60, 20)], { parent: box(-50, -50, 400, 400) });
  const guides = S.alignmentGuides(box(0, 100, 30, 30), targets);
  const left = guides.find(g => g.axis === 'x' && g.v === 0);
  assert.ok(left);
  assert.equal(left.from, 0);
  assert.equal(left.to, 220);
  assert.equal(left.marks.length, 6);   // both ends of the edge on each of the three boxes
  // a centre line is marked at the centres
  const centre = S.alignmentGuides(box(35, 100, 30, 30), targets).find(g => g.axis === 'x' && g.v === 50);
  assert.ok(centre);
  assert.deepEqual(centre.marks.map(m => m.y), [115, 20]);
  // only the edges a resize moves
  const only = S.alignmentGuides(box(0, 100, 100, 30), targets, { edges: { x: ['end'], y: [] } });
  assert.deepEqual(only.map(g => g.v), [100]);
});

test('canvas-snap: a point snaps like a box without size', () => {
  const targets = S.buildTargets([box(10, 10, 80, 80)]);
  const p = S.snapPoint({ x: 88, y: 52.5 }, targets, { threshold: 3 });
  assert.equal(p.x, 90);
  assert.equal(p.y, 50);
  assert.deepEqual(p.snapped, { x: true, y: true });
  const free = S.snapPoint({ x: 70, y: 70 }, targets, { threshold: 3 });
  assert.deepEqual([free.x, free.y, free.snapped.x], [70, 70, false]);
});

test('canvas-snap: distances to the nearest neighbours or the parent edges', () => {
  const parent = box(0, 0, 300, 200);
  const left = box(10, 40, 40, 40);
  const right = box(200, 0, 40, 200);
  const list = S.neighbourDistances(box(100, 50, 50, 20), [left, right], parent);
  const by = side => list.find(d => d.side === side && d.axis === 'x');
  assert.equal(by('before').distance, 50);
  assert.equal(by('before').from.y, 60);   // in the middle of what both boxes share
  assert.equal(by('after').distance, 50);
  const top = list.find(d => d.axis === 'y' && d.side === 'before');
  assert.equal(top.distance, 50);          // to the parent's top
  const bottom = list.find(d => d.axis === 'y' && d.side === 'after');
  assert.equal(bottom.distance, 130);
  // no parent, no neighbour: nothing
  assert.deepEqual(S.neighbourDistances(box(0, 0, 10, 10), [], null), []);
});

test('canvas-snap: small helpers', () => {
  assert.equal(S.roundTo(12.4), 12);
  assert.equal(S.roundTo(12.6, 0.5), 12.5);
  assert.deepEqual(S.moveBox(box(1, 2, 3, 4), 10, 20), box(11, 22, 3, 4));
  assert.ok(S.containsBox(box(0, 0, 10, 10), box(0, 0, 10, 10)));
  assert.ok(!S.containsBox(box(0, 0, 10, 10), box(5, 5, 10, 10)));
  const c = S.spacingCandidates(box(25, 0, 10, 10), [box(0, 0, 10, 10), box(60, 0, 10, 10)], 'x');
  approx(c.find(x => Math.abs(x.gap - 20) < 1e-9).d, 5);
});
