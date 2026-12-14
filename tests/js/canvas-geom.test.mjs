// canvas-geom.js: hit testing (rotation, clipping, hidden and locked nodes, groups, instances), which node a click selects, the frame a
// drop lands in, the marquee, resizing from a handle (ratio, centre, flips), scaling several nodes, the handles of a selection box and
// their cursors, the slot in an auto layout, component cycles.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../src/MatFig/wwwroot/js/fig/model.js';
import * as G from '../../src/MatFig/wwwroot/js/fig/canvas-geom.js';
import { loadTexts, monospace, approx } from './fixtures.mjs';

loadTexts('en');
monospace();

const node = (type, props = {}, children = null) => {
  const n = M.newNode(type, props);
  if (children) { n.children.push(...children); }
  return n;
};
function docWith(...nodes) {
  const doc = M.newDocument();
  doc.pages[0].children.push(...nodes);
  return doc;
}
const ids = path => path.map(n => n.id);
const hit = (doc, x, y, options) => ids(G.hitTest(doc, doc.pages[0], { x, y }, options));

test('canvas-geom: a point in a node\'s own coordinates follows its rotation', () => {
  const n = { x: 100, y: 100, width: 100, height: 50, rotation: 90 };
  // rotated a quarter turn around its centre (150, 125): the top-left corner is at (175, 75)
  const q = G.toNodeLocal(n, { x: 175, y: 75 });
  approx(q.x, 0);
  approx(q.y, 0);
  const c = G.toNodeLocal(n, { x: 150, y: 125 });
  approx(c.x, 50);
  approx(c.y, 25);
  assert.deepEqual(G.toNodeLocal({ x: 10, y: 20, width: 5, height: 5 }, { x: 12, y: 21 }), { x: 2, y: 1 });
});

test('canvas-geom: leaves are hit by their fill or, without one, their outline', () => {
  const filled = node('rect', { width: 100, height: 60 });
  assert.ok(G.hitLeaf(filled, { x: 50, y: 30 }));
  assert.ok(!G.hitLeaf(filled, { x: 101, y: 30 }));
  const hollow = node('rect', { width: 100, height: 60, fills: [], strokes: [M.solid('#000000')], strokeWidth: 2 });
  assert.ok(!G.hitLeaf(hollow, { x: 50, y: 30 }, 1));
  assert.ok(G.hitLeaf(hollow, { x: 1, y: 30 }, 1));
  assert.ok(G.hitLeaf(hollow, { x: 99.5, y: 59 }, 1));
  // rounded corners are not hit outside the curve
  const round = node('rect', { width: 100, height: 100, cornerRadius: 40 });
  assert.ok(!G.hitLeaf(round, { x: 3, y: 3 }));
  assert.ok(G.hitLeaf(round, { x: 30, y: 30 }));
  // an ellipse: inside the curve, not in the corners of its box
  const ellipse = node('ellipse', { width: 100, height: 50 });
  assert.ok(G.hitLeaf(ellipse, { x: 50, y: 25 }));
  assert.ok(!G.hitLeaf(ellipse, { x: 4, y: 4 }));
  // a line is hit within the tolerance only
  const line = node('line', { width: 100 });
  assert.ok(G.hitLeaf(line, { x: 50, y: 3 }, 4));
  assert.ok(!G.hitLeaf(line, { x: 50, y: 8 }, 4));
  // a text: its box
  const text = node('text', { characters: 'Hi', width: 40, height: 20, autoResize: 'none' });
  assert.ok(G.hitLeaf(text, { x: 39, y: 19 }));
  // polygons and stars by their outline points; an open path only near its stroke
  const triangle = node('polygon', { width: 100, height: 100, sides: 3 });
  assert.ok(G.hitLeaf(triangle, { x: 50, y: 60 }));
  assert.ok(!G.hitLeaf(triangle, { x: 5, y: 5 }));
  const star = node('star', { width: 100, height: 100 });
  assert.ok(G.hitLeaf(star, { x: 50, y: 50 }));
  assert.ok(!G.hitLeaf(star, { x: 2, y: 98 }));
  const path = node('path', { width: 100, height: 100, path: { d: 'M0 0L100 100', w: 100, h: 100 } });
  assert.ok(G.hitLeaf(path, { x: 50, y: 51 }, 2));
  assert.ok(!G.hitLeaf(path, { x: 80, y: 20 }, 2));
});

test('canvas-geom: hit testing goes top-most first, skips hidden and locked nodes, honours clipping and rotation', () => {
  const below = node('rect', { x: 0, y: 0, width: 100, height: 100 });
  const above = node('rect', { x: 50, y: 50, width: 100, height: 100 });
  const hidden = node('rect', { x: 0, y: 0, width: 200, height: 200, visible: false });
  const doc = docWith(below, above, hidden);
  assert.deepEqual(hit(doc, 75, 75), [above.id]);
  assert.deepEqual(hit(doc, 25, 25), [below.id]);
  assert.deepEqual(hit(doc, 190, 190), []);
  above.locked = true;
  assert.deepEqual(hit(doc, 75, 75), [below.id]);
  assert.deepEqual(hit(doc, 75, 75, { includeLocked: true }), [above.id]);

  // a frame clips its children; one that does not clip shows (and hits) them outside its box
  const child = node('rect', { x: 80, y: 10, width: 50, height: 20 });
  const frame = node('frame', { x: 300, y: 0, width: 100, height: 100 }, [child]);
  const doc2 = docWith(frame);
  assert.deepEqual(hit(doc2, 390, 20), [frame.id, child.id]);
  assert.deepEqual(hit(doc2, 420, 20), []);
  frame.clipContent = false;
  assert.deepEqual(hit(doc2, 420, 20), [frame.id, child.id]);
  // the empty part of a frame hits the frame
  assert.deepEqual(hit(doc2, 310, 90), [frame.id]);

  // a group is hit only through its children
  const a = node('rect', { x: 0, y: 0, width: 10, height: 10 });
  const b = node('rect', { x: 90, y: 0, width: 10, height: 10 });
  const group = node('group', { x: 500, y: 0, width: 100, height: 10 }, [a, b]);
  const doc3 = docWith(group);
  assert.deepEqual(hit(doc3, 505, 5), [group.id, a.id]);
  assert.deepEqual(hit(doc3, 550, 5), []);

  // a rotated frame: its children turn with it
  const inner = node('rect', { x: 0, y: 0, width: 20, height: 20 });
  const turned = node('frame', { x: 0, y: 0, width: 100, height: 100, rotation: 90 }, [inner]);
  const doc4 = docWith(turned);
  // turned a quarter around (50, 50): the child's corner (0, 0) is now at the top right
  assert.deepEqual(hit(doc4, 90, 10), [turned.id, inner.id]);
  assert.deepEqual(hit(doc4, 10, 10), [turned.id]);
});

test('canvas-geom: hit testing reaches the children an instance shows', () => {
  const label = node('text', { characters: 'OK', x: 10, y: 10, width: 40, height: 20, autoResize: 'none' });
  const component = node('component', { x: 0, y: 0, width: 100, height: 40 }, [label]);
  const instance = M.newInstance(component, { x: 200, y: 0 });
  const doc = docWith(component, instance);
  const path = G.hitTest(doc, doc.pages[0], { x: 215, y: 15 });
  assert.deepEqual(path.map(n => n.id), [instance.id, `${instance.id}/${label.id}`]);
  assert.ok(path[1].virtual);
  assert.equal(G.childrenOf(doc, instance)[0].id, `${instance.id}/${label.id}`);
  // cached per document: the same objects again
  assert.equal(G.instanceChildren(doc, instance), G.instanceChildren(doc, instance));
});

test('canvas-geom: a click selects in the selection context: screens open, groups and nested frames first, Ctrl deep', () => {
  const text = node('text', { characters: 'A', x: 10, y: 10, width: 20, height: 20, autoResize: 'none' });
  const card = node('frame', { x: 20, y: 20, width: 100, height: 100 }, [text]);
  const screen = node('frame', { x: 0, y: 0, width: 400, height: 400 }, [card]);
  const loose = node('rect', { x: 600, y: 0, width: 50, height: 50 });
  const g1 = node('rect', { x: 0, y: 0, width: 10, height: 10 });
  const group = node('group', { x: 800, y: 0, width: 10, height: 10 }, [g1]);
  const doc = docWith(screen, loose, group);
  const pick = (x, y, options = {}) => G.resolveTarget(doc, G.hitTest(doc, doc.pages[0], { x, y }), options);
  // the children of a screen are selected directly, a nested frame before what is inside it
  assert.equal(pick(35, 35).id, card.id);
  assert.equal(pick(35, 35, { deep: true }).id, text.id);
  // a selected node opens its parent: its siblings and what is inside it
  assert.equal(pick(35, 35, { selection: [text.id] }).id, text.id);
  // the empty part of a screen with children: nothing (a marquee starts inside the screen)
  assert.deepEqual(pick(300, 300), { id: null, screenId: screen.id });
  // … unless the screen is selected (it moves)
  assert.equal(pick(300, 300, { selection: [screen.id] }).id, screen.id);
  assert.equal(pick(610, 10).id, loose.id);
  assert.equal(pick(805, 5).id, group.id);
  assert.equal(pick(805, 5, { selection: [group.id] }).id, group.id);
  assert.equal(pick(805, 5, { deep: true }).id, g1.id);
  assert.deepEqual(pick(1000, 1000), { id: null });
});

test('canvas-geom: the frame a drop lands in', () => {
  const inner = node('frame', { x: 50, y: 50, width: 100, height: 100 });
  const outer = node('frame', { x: 0, y: 0, width: 400, height: 400 }, [inner]);
  const g = node('group', { x: 500, y: 0, width: 100, height: 100 }, [node('frame', { x: 0, y: 0, width: 100, height: 100 })]);
  const rect = node('rect', { x: 700, y: 0 });
  const doc = docWith(outer, g, rect);
  const page = doc.pages[0];
  assert.equal(G.containerAt(doc, page, { x: 60, y: 60 }).id, inner.id);
  assert.equal(G.containerAt(doc, page, { x: 300, y: 300 }).id, outer.id);
  assert.equal(G.containerAt(doc, page, { x: 550, y: 50 }).id, g.children[0].id);   // groups are looked into
  assert.equal(G.containerAt(doc, page, { x: 750, y: 50 }), null);                  // a rect is no container
  assert.equal(G.containerAt(doc, page, { x: 60, y: 60 }, { exclude: new Set([inner.id]) }).id, outer.id);
  // a refused frame: its parent is tried next
  assert.equal(G.containerAt(doc, page, { x: 60, y: 60 }, { accept: n => n.id !== inner.id }).id, outer.id);
  inner.locked = true;
  assert.equal(G.containerAt(doc, page, { x: 60, y: 60 }).id, outer.id);
  assert.equal(G.screenAt(page, { x: 60, y: 60 }).id, outer.id);
  assert.equal(G.screenAt(page, { x: 550, y: 50 }), null);
});

test('canvas-geom: the marquee', () => {
  const a = node('rect', { x: 10, y: 10, width: 20, height: 20 });
  const b = node('rect', { x: 200, y: 10, width: 20, height: 20 });
  const screen = node('frame', { x: 0, y: 0, width: 300, height: 100 }, [a, b]);
  const loose = node('rect', { x: 400, y: 0, width: 20, height: 20 });
  const locked = node('rect', { x: 450, y: 0, width: 20, height: 20, locked: true });
  const doc = docWith(screen, loose, locked);
  const page = doc.pages[0];
  // touching a screen with children: its children it touches
  assert.deepEqual(G.marqueeSelect(doc, page, { x: 0, y: 0, width: 50, height: 50 }), [a.id]);
  // holding the screen whole: the screen
  assert.deepEqual(G.marqueeSelect(doc, page, { x: -10, y: -10, width: 420, height: 200 }), [screen.id, loose.id]);
  // started inside a screen: only its children
  assert.deepEqual(G.marqueeSelect(doc, page, { x: 5, y: 5, width: 500, height: 50 }, { screenId: screen.id }), [a.id, b.id]);
  // locked nodes are left out
  assert.deepEqual(G.marqueeSelect(doc, page, { x: 440, y: 0, width: 50, height: 50 }), []);
});

test('canvas-geom: resizing from a handle, with the ratio, from the centre, past the opposite edge', () => {
  let r = G.resizeLocal(100, 50, 'se', { x: 150, y: 80 });
  assert.deepEqual([r.x, r.y, r.width, r.height, r.flipX, r.flipY], [0, 0, 150, 80, false, false]);
  r = G.resizeLocal(100, 50, 'w', { x: 20, y: 999 });
  assert.deepEqual([r.x, r.y, r.width, r.height], [20, 0, 80, 50]);
  // Shift: the corner keeps 2 : 1 by the larger scale
  r = G.resizeLocal(100, 50, 'se', { x: 300, y: 60 }, { keepRatio: true });
  assert.deepEqual([r.width, r.height], [300, 150]);
  // Shift on an edge: the other side follows around the middle
  r = G.resizeLocal(100, 50, 'e', { x: 200, y: 0 }, { keepRatio: true });
  assert.deepEqual([r.x, r.y, r.width, r.height], [0, -25, 200, 100]);
  // Alt: from the centre
  r = G.resizeLocal(100, 50, 'e', { x: 120, y: 0 }, { fromCenter: true });
  assert.deepEqual([r.x, r.width], [-20, 140]);
  // past the opposite edge: the box flips
  r = G.resizeLocal(100, 50, 'e', { x: -30, y: 0 });
  assert.deepEqual([r.x, r.width, r.flipX], [-30, 30, true]);
  r = G.resizeLocal(100, 50, 'nw', { x: 150, y: 70 });
  assert.deepEqual([r.x, r.y, r.width, r.height, r.flipX, r.flipY], [100, 50, 50, 20, true, true]);
  assert.deepEqual(G.handleEdges('ne'), { x: ['end'], y: ['start'] });
  assert.deepEqual(G.handleEdges('w', true), { x: ['start', 'end'], y: [] });
});

test('canvas-geom: scaling several nodes keeps their places in the box; a rotated one scales along its own axes', () => {
  const items = [
    { id: 'a', matrix: M.translation(0, 0), width: 50, height: 50 },
    { id: 'b', matrix: M.translation(50, 50), width: 50, height: 50 },
  ];
  const out = G.scaleNodes(items, { x: 0, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: 200, height: 100 });
  assert.deepEqual(out.map(o => [o.width, o.height]), [[100, 50], [100, 50]]);
  const b = M.applyMatrix(out[1].matrix, 0, 0);
  approx(b.x, 100);
  approx(b.y, 50);
  // flipped horizontally: the order turns round
  const flipped = G.scaleNodes(items, { x: 0, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: 100, height: 100 }, { flipX: true });
  approx(M.applyMatrix(flipped[0].matrix, 0, 0).x, 50);
  approx(M.applyMatrix(flipped[1].matrix, 0, 0).x, 0);
  // a quarter-turned node in a box stretched horizontally grows along its height
  const turned = G.scaleNodes([{ id: 'r', matrix: G.boxMatrix(50, 50, 40, 20, 90), width: 40, height: 20 }], { x: 0, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: 200, height: 100 });
  approx(turned[0].width, 40);
  approx(turned[0].height, 40);
});

test('canvas-geom: lines from two points and back', () => {
  const geo = G.lineFromPoints({ x: 0, y: 0 }, { x: 0, y: 100 });
  approx(geo.width, 100);
  approx(geo.rotation, 90);
  const m = M.multiply(M.translation(geo.x, geo.y), M.rotation(geo.rotation, geo.width / 2, 0));
  const [a, b] = G.lineEnds(m, geo.width);
  approx(a.x, 0); approx(a.y, 0); approx(b.x, 0); approx(b.y, 100);
  assert.equal(G.angleAround({ x: 0, y: 0 }, { x: 0, y: 10 }), 90);
  assert.equal(G.snapDegrees(37), 30);
  assert.equal(G.snapDegrees(38), 45);
  const r = G.rotateMatrixAround(M.translation(10, 0), 90, { x: 0, y: 0 });
  const p = M.applyMatrix(r, 0, 0);
  approx(p.x, 0); approx(p.y, 10);
});

test('canvas-geom: the handles of a selection box, their hit zones and cursors', () => {
  const box = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }];
  assert.deepEqual(G.handlePositions(box).e, { x: 100, y: 30 });
  assert.ok(G.insideQuad(box, { x: 50, y: 30 }));
  assert.ok(!G.insideQuad(box, { x: 150, y: 30 }));
  assert.deepEqual(G.hitHandle(box, { x: 101, y: 61 }), { kind: 'resize', handle: 'se' });
  assert.deepEqual(G.hitHandle(box, { x: 50, y: 1 }), { kind: 'resize', handle: 'n' });     // the middle handle
  assert.deepEqual(G.hitHandle(box, { x: 20, y: 59 }), { kind: 'resize', handle: 's' });    // an edge
  assert.deepEqual(G.hitHandle(box, { x: 112, y: -12 }), { kind: 'rotate', handle: 'ne' }); // just outside a corner
  assert.equal(G.hitHandle(box, { x: 50, y: 30 }), null);                                    // the inside moves
  assert.equal(G.hitHandle(box, { x: 200, y: 30 }), null);
  assert.equal(G.hitHandle(box, { x: 112, y: -12 }, { rotate: false }), null);
  assert.equal(G.resizeCursor(box, 'e'), 'ew-resize');
  assert.equal(G.resizeCursor(box, 'n'), 'ns-resize');
  // a square turned 45°: its east handle points down-right
  const c = Math.SQRT1_2 * 100;
  const turned = [{ x: 0, y: -c }, { x: c, y: 0 }, { x: 0, y: c }, { x: -c, y: 0 }];
  assert.equal(G.resizeCursor(turned, 'e'), 'nwse-resize');
  assert.equal(G.rotateCursorStep(box.map(p => ({ x: p.x, y: p.y * (100 / 60) })), 'nw'), 0);
  assert.equal(G.rotateCursorStep(box.map(p => ({ x: p.x, y: p.y * (100 / 60) })), 'se'), 4);
  assert.ok(G.isUpright(0));
  assert.ok(G.isUpright(360));
  assert.ok(G.isUpright(-720));
  assert.ok(!G.isUpright(90));
});

test('canvas-geom: the slot in an auto layout by the pointer', () => {
  const kids = [0, 1, 2].map(i => node('rect', { id: `k${i}`, x: i * 60, y: 0, width: 50, height: 50 }));
  const row = node('frame', { layout: { mode: 'horizontal', gap: 10 }, width: 170, height: 50 }, kids);
  assert.equal(G.autoLayoutIndex(row, { x: 10, y: 10 }).index, 0);
  assert.equal(G.autoLayoutIndex(row, { x: 70, y: 10 }).index, 1);
  assert.equal(G.autoLayoutIndex(row, { x: 165, y: 10 }).index, 3);
  // the moving child is not counted
  const r = G.autoLayoutIndex(row, { x: 165, y: 10 }, new Set(['k0']));
  assert.equal(r.index, 2);
  assert.deepEqual(r.flow.map(n => n.id), ['k1', 'k2']);
  const column = node('frame', { layout: { mode: 'vertical' } }, [node('rect', { y: 0, height: 40 }), node('rect', { y: 50, height: 40 })]);
  assert.equal(G.autoLayoutIndex(column, { x: 0, y: 60 }).index, 1);
});

test('canvas-geom: component cycles', () => {
  const a = node('component', { x: 0, y: 0 });
  const b = node('component', { x: 200, y: 0 }, []);
  b.children.push(M.newInstance(a));
  const frame = node('frame', { x: 400, y: 0 });
  const doc = docWith(a, b, frame);
  // an instance of b inside a: a shows b shows a
  assert.ok(G.wouldCycle(doc, b.id, a.id));
  assert.ok(G.wouldCycle(doc, a.id, a.id));
  assert.ok(!G.wouldCycle(doc, a.id, b.id));
  assert.ok(!G.wouldCycle(doc, b.id, frame.id));
  assert.ok(G.subtreeWouldCycle(doc, b, a.id));
  assert.ok(G.subtreeWouldCycle(doc, a, a.id));
  assert.ok(!G.subtreeWouldCycle(doc, frame, a.id));
});
