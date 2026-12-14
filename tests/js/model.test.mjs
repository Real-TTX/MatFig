// model.js: the format, factories, the tree, geometry, cloning, colours and paints, shapes, path data, text styles, styles, presets.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../src/MatFig/wwwroot/js/fig/model.js';
import { loadTexts, approx, approxBox } from './fixtures.mjs';

loadTexts('en');

/** page > frame F (100,50 400×300) > group G > rect R (10,20 50×40); text T top level; component C with a rect; instance I of C. */
function sample() {
  const doc = M.newDocument();
  const page = doc.pages[0];
  const r = M.newNode('rect', { id: 'R', x: 10, y: 20, width: 50, height: 40 });
  const g = M.newNode('group', { id: 'G', x: 5, y: 5, width: 60, height: 60 });
  const f = M.newNode('frame', { id: 'F', x: 100, y: 50, width: 400, height: 300 });
  g.children.push(r);
  f.children.push(g);
  const tx = M.newNode('text', { id: 'T', characters: 'Hi', x: 0, y: 500 });
  const cr = M.newNode('rect', { id: 'CR', x: 0, y: 0, width: 20, height: 20 });
  const c = M.newNode('component', { id: 'C', x: 700, y: 0, width: 20, height: 20 });
  c.children.push(cr);
  const i = M.newInstance(c, { id: 'I', x: 700, y: 100 });
  page.children.push(f, tx, c, i);
  return { doc, page, f, g, r, tx, c, i };
}

describe('ids and names', () => {
  test('newId makes valid, unique ids', () => {
    const ids = new Set();
    for (let i = 0; i < 2000; i++) {
      const id = M.newId();
      assert.ok(M.isValidId(id), id);
      ids.add(id);
    }
    assert.equal(ids.size, 2000);
  });

  test('virtual ids and override targets', () => {
    assert.ok(M.isVirtualId('a/b'));
    assert.ok(!M.isVirtualId('ab'));
    assert.deepEqual(M.overrideTarget('inst/nested/child'), { instanceId: 'inst', key: 'nested/child' });
    assert.equal(M.overrideTarget('plain'), null);
  });

  test('type names come from the catalog; a line with an arrow is an arrow', () => {
    assert.equal(M.typeName('rect'), 'Rectangle');
    assert.equal(M.typeName('path'), 'Vector');
    assert.equal(M.typeName('line', { endCap: 'arrow' }), 'Arrow');
    assert.equal(M.newNode('line', { endCap: 'arrow' }).name, 'Arrow');
  });

  test('nextName counts up from the highest number', () => {
    const { doc, page } = sample();
    page.children.push(M.newNode('rect', { name: 'Rectangle 4' }), M.newNode('rect', { name: 'Rectangle 2' }));
    assert.equal(M.nextName(doc, 'Rectangle'), 'Rectangle 5');
    assert.equal(M.nextName(doc, 'Frame'), 'Frame 1');
  });
});

describe('factories', () => {
  test('every node type has every field of the format', () => {
    const common = ['id', 'type', 'name', 'x', 'y', 'width', 'height', 'rotation', 'visible', 'locked', 'opacity', 'blendMode', 'fills', 'strokes',
      'strokeWidth', 'strokeAlign', 'strokeDash', 'effects', 'fillStyleId', 'strokeStyleId', 'textStyleId', 'effectStyleId', 'constraints', 'sizing',
      'prototype', 'exports'];
    for (const type of M.NODE_TYPES) {
      const node = M.newNode(type);
      for (const field of common) { assert.ok(field in node, `${type}.${field}`); }
      assert.equal(node.type, type);
    }
    const frame = M.newNode('frame');
    assert.deepEqual(frame.fills, [M.solid('#ffffff')]);
    assert.equal(frame.clipContent, true);
    assert.deepEqual(frame.layout, { mode: 'none', gap: 0, padding: [0, 0, 0, 0], align: 'start', crossAlign: 'start', wrap: false });
    assert.deepEqual(frame.grid, []);
    assert.equal(M.newNode('component').clipContent, false);
    assert.ok(!('grid' in M.newNode('component')));
    assert.deepEqual(M.newNode('group').fills, []);
    assert.equal(M.newNode('line').height, 0);
    assert.equal(M.newNode('line', { height: 30 }).height, 0, 'a line never has a height');
    assert.equal(M.newNode('star').points, 5);
    assert.equal(M.newNode('polygon').sides, 3);
    assert.deepEqual(M.newNode('path').path, { d: '', w: 100, h: 100 });
    assert.equal(M.newNode('text').autoResize, 'width');
    assert.deepEqual(M.newNode('instance').overrides, {});
  });

  test('object fields are merged with their defaults and copied', () => {
    const style = { fontSize: 24 };
    const t = M.newNode('text', { text: style, autoResize: 'height' });
    assert.equal(t.text.fontSize, 24);
    assert.equal(t.text.fontFamily, 'Inter');
    assert.deepEqual(t.sizing, { horizontal: 'fixed', vertical: 'hug' });
    style.fontSize = 99;
    assert.equal(t.text.fontSize, 24, 'props are copied');
    const f = M.newNode('frame', { layout: { mode: 'vertical', gap: 8 } });
    assert.equal(f.layout.mode, 'vertical');
    assert.deepEqual(f.layout.padding, [0, 0, 0, 0]);
  });

  test('unknown types throw', () => {
    assert.throws(() => M.newNode('circle'));
  });

  test('newInstance takes the size and look of the component', () => {
    const c = M.newNode('component', { width: 120, height: 40, fills: [M.solid('#8f3fbf')], cornerRadius: 8, sizing: { horizontal: 'hug', vertical: 'fixed' } });
    const i = M.newInstance(c, { x: 5 });
    assert.equal(i.componentId, c.id);
    assert.equal(i.width, 120);
    assert.equal(i.cornerRadius, 8);
    assert.deepEqual(i.fills, c.fills);
    assert.notEqual(i.fills, c.fills);
    assert.deepEqual(i.sizing, { horizontal: 'hug', vertical: 'fixed' });
    assert.equal(i.x, 5);
  });

  test('paints, effects, interactions, exports, grids, styles', () => {
    assert.deepEqual(M.solid('#ABC', 0.5), { type: 'solid', color: '#aabbcc', opacity: 0.5, visible: true });
    const lin = M.newPaint('linear', M.solid('#ff0000'));
    assert.equal(lin.stops.length, 2);
    assert.equal(lin.stops[0].color, '#ff0000');
    assert.equal(lin.stops[1].opacity, 0);
    assert.equal(lin.angle, 180);
    assert.equal(M.newPaint('solid', lin).color, '#ff0000');
    assert.equal(M.newPaint('image').scaleMode, 'fill');
    assert.deepEqual(M.newEffect('dropShadow'), { type: 'dropShadow', color: '#000000', opacity: 0.25, x: 0, y: 4, blur: 4, spread: 0, visible: true });
    assert.equal(M.newInteraction().trigger, 'click');
    assert.deepEqual(M.newExport(), { format: 'png', scale: 1, suffix: '' });
    assert.equal(M.newGrid('columns').count, 12);
    assert.equal(M.newGrid('grid').size, 8);
    const s = M.newStyle('colors', 'Brand/Primary', M.solid('#8f3fbf'));
    assert.equal(s.paint.color, '#8f3fbf');
    assert.equal(M.newStyle('texts', 'H1', { fontSize: 32 }).text.fontWeight, 400);
    assert.throws(() => M.newStyle('sizes', 'x', 1));
  });

  test('ensureDocument fills in what is missing', () => {
    const d = M.ensureDocument({ pages: [{ id: 'p', name: 'X' }] });
    assert.equal(d.version, 1);
    assert.deepEqual(d.pages[0].children, []);
    assert.equal(d.pages[0].background, '#f5f5f5');
    assert.equal(d.pages[0].startFrameId, null);
    assert.deepEqual(d.styles, { colors: [], texts: [], effects: [] });
    const empty = M.ensureDocument(null);
    assert.equal(empty.pages.length, 1);
  });
});

describe('the tree', () => {
  test('walk visits every node in document order, false skips children', () => {
    const { doc } = sample();
    const seen = [];
    M.walk(doc, n => { seen.push(n.id); });
    assert.deepEqual(seen, ['F', 'G', 'R', 'T', 'C', 'CR', 'I']);
    const shallow = [];
    M.walk(doc, n => { shallow.push(n.id); return n.id !== 'F'; });
    assert.deepEqual(shallow, ['F', 'T', 'C', 'CR', 'I']);
    assert.equal(M.countNodes(doc), 7);
  });

  test('findNode, parentOf, pathTo, indexOf, pageOf', () => {
    const { doc, page, f, g, r } = sample();
    assert.equal(M.findNode(doc, 'R'), r);
    assert.equal(M.findNode(doc, page.id), page);
    assert.equal(M.findNode(doc, 'nope'), null);
    assert.equal(M.parentOf(doc, 'R'), g);
    assert.equal(M.parentOf(doc, 'F'), page);
    assert.equal(M.parentOf(doc, page.id), null);
    assert.deepEqual(M.pathTo(doc, 'R').map(n => n.id), [page.id, 'F', 'G', 'R']);
    assert.equal(M.indexOf(doc, 'T'), 1);
    assert.equal(M.pageOf(doc, 'R'), page);
    assert.equal(M.depthOf(doc, 'R'), 2);
    assert.ok(M.isAncestor(doc, 'F', 'R'));
    assert.ok(!M.isAncestor(doc, 'T', 'R'));
    assert.equal(f.children[0], g);
  });

  test('lookups stay right when the document changes in place', () => {
    const { doc, page, f, r } = sample();
    assert.equal(M.parentOf(doc, 'R').id, 'G');
    M.findNode(doc, 'G').children.splice(0, 1);
    f.children.push(r);
    assert.equal(M.parentOf(doc, 'R'), f);
    const added = M.newNode('ellipse', { id: 'E' });
    page.children.push(added);
    assert.equal(M.findNode(doc, 'E'), added);
    page.children.splice(page.children.indexOf(f), 1);
    assert.equal(M.findNode(doc, 'R'), null, 'a node of a removed subtree is gone');
  });

  test('topMost drops nodes inside selected ancestors and sorts by document order', () => {
    const { doc } = sample();
    assert.deepEqual(M.topMost(doc, ['R', 'T', 'F']), ['F', 'T']);
    assert.deepEqual(M.sortByDocumentOrder(doc, ['I', 'R', 'F']), ['F', 'R', 'I']);
  });

  test('components, instances, screens', () => {
    const { doc, page } = sample();
    assert.deepEqual(M.allComponents(doc).map(c => c.id), ['C']);
    assert.deepEqual(M.instancesOf(doc, 'C').map(i => i.id), ['I']);
    assert.deepEqual(M.topLevelFrames(page).map(n => n.id), ['F'], 'components are not screens');
    assert.ok(M.isTopLevelFrame(doc, 'F'));
    assert.ok(!M.isTopLevelFrame(doc, 'C') && !M.isTopLevelFrame(doc, 'R') && !M.isTopLevelFrame(doc, page.id));
    assert.equal(M.componentOf(doc, 'CR').id, 'C');
    assert.equal(M.componentOf(doc, 'R'), null);
  });
});

describe('geometry', () => {
  test('absolute boxes add up the positions of the ancestors', () => {
    const { doc } = sample();
    assert.deepEqual(M.absoluteBox(doc, 'R'), { x: 115, y: 75, width: 50, height: 40, rotation: 0 });
    assert.deepEqual(M.absoluteBox(doc, 'F'), { x: 100, y: 50, width: 400, height: 300, rotation: 0 });
  });

  test('a rotated ancestor rotates around its centre', () => {
    const { doc, f } = sample();
    f.rotation = 90;
    // F's centre: (300, 200). R's centre in F: (5+10+25, 5+20+20) = (40, 45) → relative to F's centre (-160, -105);
    // rotated 90° clockwise, (x, y) → (−y, x): (105, -160) → absolute centre (405, 40); the box is 40 wide, 50 high.
    const box = M.absoluteBox(doc, 'R');
    approxBox(box, { x: 385, y: 15, width: 40, height: 50 });
    approx(box.rotation, 90);
    approx(M.absoluteRotation(doc, 'R'), 90);
    const corners = M.absoluteCorners(doc, 'R');
    approx(corners[0].x, 425); approx(corners[0].y, 15);
    const local = M.toLocal(doc, 'R', 405, 40);
    approx(local.x, 25); approx(local.y, 20);
  });

  test('matrices invert and multiply', () => {
    const m = M.multiply(M.translation(10, 20), M.rotation(30, 5, 5));
    const back = M.multiply(M.invert(m), m);
    for (let i = 0; i < 6; i++) { approx(back[i], M.IDENTITY[i], 1e-9); }
    approx(M.matrixRotation(M.rotation(-45)), -45);
    assert.equal(M.normalizeRotation(270), -90);
    assert.equal(M.normalizeRotation(-180), 180);
  });

  test('transformAttr writes translate and rotate around the centre', () => {
    assert.equal(M.transformAttr({ x: 10, y: 20, width: 100, height: 50, rotation: 0 }), 'translate(10 20)');
    assert.equal(M.transformAttr({ x: 0, y: 0, width: 100, height: 50, rotation: 45 }), 'rotate(45 50 25)');
  });

  test('placeAbsolute keeps a node where it is on screen in another parent', () => {
    const { doc, f, r } = sample();
    f.rotation = 30;
    const before = M.absoluteCorners(doc, 'R');
    const m = M.absoluteMatrix(doc, 'R');
    M.findNode(doc, 'G').children.splice(0, 1);
    doc.pages[0].children.push(r);
    M.placeAbsolute(doc, r, m, null);
    approx(r.rotation, 30);
    const after = M.absoluteCorners(doc, 'R');
    before.forEach((p, i) => { approx(after[i].x, p.x); approx(after[i].y, p.y); });
  });

  test('fitGroup fits the children and keeps them in place (rotated groups too)', () => {
    for (const rotation of [0, 35]) {
      const { doc, g, r } = sample();
      g.rotation = rotation;
      r.x = 30; r.y = -10;
      const before = M.absoluteCorners(doc, 'R');
      assert.equal(M.fitGroup(g), true);
      assert.equal(g.width, 50);
      assert.equal(g.height, 40);
      assert.equal(r.x, 0);
      assert.equal(r.y, 0);
      const after = M.absoluteCorners(doc, 'R');
      before.forEach((p, i) => { approx(after[i].x, p.x, 0.02); approx(after[i].y, p.y, 0.02); });
      assert.equal(M.fitGroup(g), false, 'nothing to do the second time');
    }
  });

  test('boxes: union, intersect, contain', () => {
    const a = { x: 0, y: 0, width: 10, height: 10 };
    const b = { x: 5, y: 5, width: 10, height: 10 };
    assert.deepEqual(M.unionBoxes([a, b]), { x: 0, y: 0, width: 15, height: 15 });
    assert.equal(M.unionBoxes([]), null);
    assert.ok(M.boxesIntersect(a, b));
    assert.ok(!M.boxesIntersect(a, { x: 20, y: 0, width: 1, height: 1 }));
    assert.ok(M.boxContainsBox(M.unionBoxes([a, b]), a));
    assert.ok(M.boxContainsPoint(a, 10, 10));
    const { doc } = sample();
    assert.deepEqual(M.selectionBox(doc, ['R', 'T']), M.unionBoxes([M.absoluteBox(doc, 'R'), M.absoluteBox(doc, 'T')]));
  });
});

describe('cloning', () => {
  test('cloneWithNewIds gives new ids and follows references inside the copy', () => {
    const { doc, c, i, f } = sample();
    i.overrides = { CR: { fills: [M.solid('#ff0000')] } };
    f.prototype.interactions.push(M.newInteraction({ targetId: 'C' }));
    const map = new Map();
    const [fc, cc, ic] = M.cloneWithNewIds([f, c, i], map);
    assert.notEqual(fc.id, 'F');
    assert.equal(map.get('F'), fc.id);
    assert.equal(map.get('R'), fc.children[0].children[0].id);
    assert.equal(ic.componentId, cc.id, 'an instance follows a copied component');
    assert.deepEqual(Object.keys(ic.overrides), [map.get('CR')]);
    assert.equal(fc.prototype.interactions[0].targetId, cc.id);
    const alone = M.cloneWithNewIds(i);
    assert.equal(alone.componentId, 'C', 'without its component the instance keeps the link');
    assert.deepEqual(Object.keys(alone.overrides), ['CR']);
    assert.equal(doc.pages[0].children[0], f, 'the original is untouched');
    assert.equal(f.id, 'F');
  });

  test('virtual marks are dropped', () => {
    const v = { ...M.newNode('rect'), id: 'I/x', virtual: true, sourceId: 'x', instanceId: 'I', chain: ['C'] };
    const copy = M.cloneWithNewIds(v);
    assert.ok(!('virtual' in copy) && !('sourceId' in copy) && !('instanceId' in copy) && !('chain' in copy));
    assert.ok(M.isValidId(copy.id));
  });
});

describe('colours and paints', () => {
  test('hex values', () => {
    assert.equal(M.normalizeHex('#ABC'), '#aabbcc');
    assert.equal(M.normalizeHex('aabbcc'), '#aabbcc');
    assert.equal(M.normalizeHex('#11223344'), '#112233');
    assert.equal(M.normalizeHex('#12345'), null);
    assert.equal(M.normalizeHex(null), null);
    assert.deepEqual(M.hexToRgb('#8f3fbf'), { r: 143, g: 63, b: 191 });
    assert.equal(M.rgbToHex(143, 63, 191), '#8f3fbf');
    assert.equal(M.rgbToHex({ r: 300, g: -4, b: 0.4 }), '#ff0000');
    assert.equal(M.rgba('#8f3fbf'), '#8f3fbf');
    assert.equal(M.rgba('#8f3fbf', 0.5), 'rgba(143, 63, 191, 0.5)');
  });

  test('hsv and hsl round trips', () => {
    for (const hex of ['#8f3fbf', '#000000', '#ffffff', '#12ab34', '#ff0080']) {
      assert.equal(M.hsvToHex(M.hexToHsv(hex)), hex);
      assert.equal(M.hslToHex(M.hexToHsl(hex)), hex);
    }
    assert.deepEqual(M.hexToHsv('#ff0000'), { h: 0, s: 1, v: 1 });
  });

  test('contrast and mixing', () => {
    approx(M.contrastRatio('#000000', '#ffffff'), 21);
    assert.ok(M.contrastRatio('#8f3fbf', '#ffffff') > 5.5, 'the accent carries white text');
    assert.equal(M.mixHex('#000000', '#ffffff', 0.5), '#808080');
  });

  test('paintCss and paintsCss', () => {
    assert.equal(M.paintCss(M.solid('#ff0000', 0.5)), 'rgba(255, 0, 0, 0.5)');
    assert.equal(M.paintCss({ ...M.solid('#ff0000'), visible: false }), null);
    const lin = { type: 'linear', angle: 90, stops: [{ pos: 1, color: '#ffffff', opacity: 1 }, { pos: 0, color: '#000000', opacity: 0.5 }], opacity: 1, visible: true };
    assert.equal(M.paintCss(lin), 'linear-gradient(90deg, rgba(0, 0, 0, 0.5) 0%, #ffffff 100%)');
    assert.equal(M.paintCss({ ...lin, type: 'radial' }), 'radial-gradient(closest-side, rgba(0, 0, 0, 0.5) 0%, #ffffff 100%)');
    const img = { type: 'image', imageId: 7, scaleMode: 'fit', opacity: 1, visible: true };
    assert.equal(M.paintCss(img, { imageUrl: '/img/{id}' }), 'url("/img/7") center / contain no-repeat');
    assert.equal(M.paintCss({ ...img, scaleMode: 'fill' }, { imageUrl: id => `/s/t/img/${id}` }), 'url("/s/t/img/7") center / cover no-repeat');
    assert.equal(M.paintCss({ ...img, scaleMode: 'tile' }), 'url("/img/7") top left / auto repeat');
    assert.equal(M.paintCss({ ...img, scaleMode: 'stretch' }), 'url("/img/7") center / 100% 100% no-repeat');
    // CSS lists the top paint first; a solid that is not the bottom layer becomes a flat gradient
    assert.equal(M.paintsCss([M.solid('#000000'), M.solid('#ffffff', 0.5)]), 'linear-gradient(rgba(255, 255, 255, 0.5), rgba(255, 255, 255, 0.5)), #000000');
    assert.equal(M.paintsCss([]), null);
    // an image below 100 %: over an opaque solid a wash of that colour fades it exactly, over anything else a comment says so
    const faded = { ...img, scaleMode: 'fill', opacity: 0.4 };
    assert.equal(M.paintsCss([M.solid('#1a1a1a'), faded]),
      'linear-gradient(rgba(26, 26, 26, 0.6), rgba(26, 26, 26, 0.6)), url("/img/7") center / cover no-repeat, #1a1a1a');
    assert.match(M.paintsCss([faded]), /^url\("\/img\/7"\) center \/ cover no-repeat \/\* at 40% opacity: .* \*\/$/);
    assert.equal(M.paintsCss([{ ...faded, opacity: 1 }]), 'url("/img/7") center / cover no-repeat');
    assert.deepEqual(M.firstSolid([M.solid('#111111'), lin, M.solid('#222222', 0.3)]), { color: '#222222', opacity: 0.3 });
  });

  test('gradientLine follows CSS angles', () => {
    const down = M.gradientLine(180, 100, 50);
    approx(down.x1, 50); approx(down.y1, 0); approx(down.x2, 50); approx(down.y2, 50);
    const right = M.gradientLine(90, 100, 50);
    approx(right.x1, 0); approx(right.y1, 25); approx(right.x2, 100); approx(right.y2, 25);
    const diag = M.gradientLine(45, 100, 100);
    approx(diag.x1, 0); approx(diag.y1, 100); approx(diag.x2, 100); approx(diag.y2, 0);
  });

  test('image ids of a subtree (overrides too)', () => {
    const r = M.newNode('rect', { fills: [{ type: 'image', imageId: 3, scaleMode: 'fill', opacity: 1, visible: true }] });
    const i = M.newNode('instance', { overrides: { x: { fills: [{ type: 'image', imageId: 9, scaleMode: 'fill', opacity: 1, visible: true }] } } });
    const f = M.newNode('frame', { children: [r, i] });
    assert.deepEqual(M.imageIdsOf(f).sort(), [3, 9]);
  });
});

describe('shapes and paths', () => {
  test('corner radii are clamped so that corners never overlap', () => {
    assert.deepEqual(M.cornerRadii({ width: 100, height: 40, cornerRadius: 10 }), [10, 10, 10, 10]);
    assert.deepEqual(M.cornerRadii({ width: 100, height: 40, cornerRadius: 50 }), [20, 20, 20, 20]);
    assert.deepEqual(M.cornerRadii({ width: 100, height: 100, cornerRadius: [80, 80, 0, 0] }), [50, 50, 0, 0]);
    assert.equal(M.roundedRectPath(10, 10, [0, 0, 0, 0]), 'M0 0H10V10H0Z');
    assert.match(M.roundedRectPath(100, 40, [4, 0, 8, 0]), /^M4 0H100V32A8 8 0 0 1 92 40H0V4A4 4 0 0 1 4 0Z$/);
  });

  test('polygons and stars fill their box', () => {
    const tri = M.polygonPoints(100, 80, 3);
    assert.equal(tri.length, 3);
    approx(tri[0].x, 50); approx(tri[0].y, 0);
    approx(Math.max(...tri.map(p => p.y)), 80);
    approx(Math.min(...tri.map(p => p.x)), 0);
    const star = M.starPoints(100, 100, 5, 0.4);
    assert.equal(star.length, 10);
    const box = M.boxOfPoints(star);
    approxBox(box, { x: 0, y: 0, width: 100, height: 100 });
    assert.equal(M.polygonPoints(10, 10, 99).length, 60, 'sides are limited');
  });

  test('shapePath per type', () => {
    assert.match(M.shapePath(M.newNode('ellipse', { width: 20, height: 10 })), /^M0 5A10 5 0 1 0 20 5A10 5 0 1 0 0 5Z$/);
    assert.equal(M.shapePath(M.newNode('line', { width: 30 })), 'M0 0L30 0');
    assert.ok(M.shapePath(M.newNode('star')).startsWith('M50 0L'));
    const p = M.newNode('path', { width: 20, height: 10, path: { d: 'M0 0L10 10', w: 10, h: 10 } });
    assert.equal(M.shapePath(p), 'M0 0L20 10');
    assert.ok(M.isOpenShape(p));
    assert.ok(!M.isOpenShape(M.newNode('path', { path: { d: 'M0 0L1 1Z', w: 1, h: 1 } })));
  });

  test('parsePath: relative commands, shorthands, reflections, compact arc flags', () => {
    const segs = M.parsePath('m10 10 h10 v10 l-5 5z M0 0 c1 2 3 4 5 6 s 2 2 4 0 q 1 1 2 0 t 2 0 a5 5 0 01 10 0');
    const text = M.serializePath(segs);
    assert.equal(text, 'M10 10L20 10L20 20L15 25ZM0 0C1 2 3 4 5 6C7 8 7 8 9 6Q10 7 11 6Q12 5 13 6A5 5 0 0 1 23 6');
    assert.deepEqual(M.parsePath('M1 2 3 4'), [{ c: 'M', p: [1, 2] }, { c: 'L', p: [3, 4] }]);
    assert.deepEqual(M.parsePath('M1e1-2.5.5'), [{ c: 'M', p: [10, -2.5] }]);
    assert.deepEqual(M.parsePath('M0 0 L 5 x 9'), [{ c: 'M', p: [0, 0] }, { c: 'L', p: [5, NaN] }].slice(0, 1), 'invalid data stops');
  });

  test('arcs become curves when transformed, bounds are exact', () => {
    // a half circle from (0,0) to (20,0) bulging up: radius 10
    const d = 'M0 0A10 10 0 0 1 20 0';
    const scaled = M.scalePath(d, 2, 1);
    assert.ok(!scaled.includes('A'));
    const b = M.pathBounds(d);
    approxBox(b, { x: 0, y: -10, width: 20, height: 10 }, 0.05);
    const bs = M.pathBounds(scaled);
    approxBox(bs, { x: 0, y: -10, width: 40, height: 10 }, 0.05);
    const curve = M.pathBounds('M0 0C0 -10 30 -10 30 0');
    approx(curve.y, -7.5);
  });

  test('pathNodeGeometry moves path data to its own box', () => {
    const g = M.pathNodeGeometry('M10 20L30 60');
    assert.deepEqual({ x: g.x, y: g.y, width: g.width, height: g.height }, { x: 10, y: 20, width: 20, height: 40 });
    assert.equal(g.path.d, 'M0 0L20 40');
    const node = M.newNode('path', { ...g });
    node.width = 40;
    assert.equal(M.nodePathData(node), 'M0 0L40 40');
  });
});

describe('text styles', () => {
  test('fonts, line heights, cases and CSS', () => {
    assert.equal(M.fontStack('Arial'), 'Arial, Helvetica, sans-serif');
    assert.equal(M.fontStack('My Font'), "'My Font', system-ui, sans-serif");
    assert.equal(M.fontStack("Evil'; x"), "'Evil x', system-ui, sans-serif");
    assert.equal(M.lineHeightPx({ fontSize: 20 }), 24);
    assert.equal(M.lineHeightPx({ fontSize: 20, lineHeight: 30 }), 30);
    assert.match(M.fontCss({ fontSize: 14, fontWeight: 700, italic: true, fontFamily: 'Georgia' }), /^italic 700 14px Georgia/);
    assert.equal(M.applyTextCase('hello big-world (yes)', 'title'), 'Hello Big-World (Yes)');
    assert.equal(M.applyTextCase('Ab', 'upper'), 'AB');
    const css = M.textCss({ fontFamily: 'Inter', fontSize: 16, fontWeight: 600, lineHeight: 24, letterSpacing: 0.5, align: 'center', decoration: 'strike', case: 'upper' });
    assert.equal(css['line-height'], '24px');
    assert.equal(css['text-decoration'], 'line-through');
    assert.equal(css['text-transform'], 'uppercase');
    assert.equal(css['text-align'], 'center');
    assert.equal(css['letter-spacing'], '0.5px');
    assert.equal(M.textCss({}).hasOwnProperty('text-align'), false);
    assert.equal(M.fontWeightName(700), 'Bold');
    assert.equal(M.textStyleLabel({ fontFamily: 'Inter', fontSize: 24, fontWeight: 700, lineHeight: 32 }), 'Inter · Bold · 24/32');
    assert.equal(M.textStyleOf(M.newNode('text', { text: { fontSize: 30 } })).fontSize, 30);
  });
});

describe('linked styles', () => {
  test('linkStyle copies the values, syncStyles follows changes and clears dead links', () => {
    const doc = M.newDocument();
    const color = M.newStyle('colors', 'Primary', M.solid('#8f3fbf'));
    const type = M.newStyle('texts', 'H1', { fontSize: 32, fontWeight: 700 });
    const shadow = M.newStyle('effects', 'Card', [M.newEffect('dropShadow')]);
    doc.styles.colors.push(color);
    doc.styles.texts.push(type);
    doc.styles.effects.push(shadow);
    const r = M.linkStyle(M.newNode('rect'), 'fill', color);
    const tx = M.linkStyle(M.newNode('text'), 'text', type);
    M.linkStyle(r, 'effect', shadow);
    M.linkStyle(r, 'stroke', color);
    doc.pages[0].children.push(r, tx);
    assert.equal(r.fills[0].color, '#8f3fbf');
    assert.equal(r.strokes[0].color, '#8f3fbf');
    assert.equal(tx.text.fontSize, 32);
    assert.equal(r.effects.length, 1);
    assert.deepEqual(M.findStyle(doc, type.id), { kind: 'texts', style: type });
    color.paint = M.solid('#000000');
    type.text.fontSize = 40;
    const changed = M.syncStyles(doc);
    assert.equal(changed.length, 2);
    assert.equal(r.fills[0].color, '#000000');
    assert.equal(tx.text.fontSize, 40);
    doc.styles.effects = [];
    M.syncStyles(doc);
    assert.equal(r.effectStyleId, null, 'a link to a missing style is cleared');
    assert.equal(r.effects.length, 1, 'the resolved values stay');
    M.linkStyle(r, 'fill', null);
    assert.equal(r.fillStyleId, null);
  });
});

describe('frame presets', () => {
  test('every preset has a name, a unique id and a size', () => {
    const ids = new Set();
    assert.ok(M.FRAME_PRESETS.length >= 6);
    for (const group of M.FRAME_PRESETS) {
      assert.ok(M.presetName(group));
      assert.ok(!M.presetName(group).startsWith('Js.'), group.key);
      for (const p of group.items) {
        assert.ok(!ids.has(p.id), p.id);
        ids.add(p.id);
        assert.ok(p.width > 0 && p.height > 0, p.id);
        const name = M.presetName(p);
        assert.ok(name && !name.startsWith('Js.'), p.id);
      }
    }
    assert.deepEqual(M.framePreset('a4'), { id: 'a4', name: 'A4', width: 595, height: 842, group: 'paper' });
    assert.equal(M.framePreset('iphone-16').width, 393);
    assert.equal(M.framePreset('nope'), null);
  });
});
