// layout.js: text measuring and line breaking, auto layout, constraints, instances.
// The monospace measurer (fixtures.mjs) makes every character half the font size wide: 16 px text → 8 px per character, line
// height 19.2, baseline 14.4 below the top of a line.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../src/MatFig/wwwroot/js/fig/model.js';
import * as L from '../../src/MatFig/wwwroot/js/fig/layout.js';
import { loadTexts, monospace, approx } from './fixtures.mjs';

loadTexts('en');
monospace();

const rect = (props = {}) => M.newNode('rect', props);
const text = (characters, props = {}) => M.newNode('text', { characters, ...props });
function frame(props = {}, children = []) {
  const f = M.newNode('frame', props);
  f.children.push(...children);
  return f;
}
function docWith(...nodes) {
  const doc = M.newDocument();
  doc.pages[0].children.push(...nodes);
  return doc;
}
const pos = n => [n.x, n.y];
const size = n => [n.width, n.height];

describe('text', () => {
  beforeEach(() => monospace());

  test('one line hugging its content', () => {
    const t = text('Hello world');
    const l = L.layoutText(t);
    assert.equal(l.lines.length, 1);
    assert.equal(l.width, 88);
    approx(l.height, 19.2);
    approx(l.lines[0].baseline, 14.4);
    assert.equal(L.fitText(t), true);
    assert.deepEqual(size(t), [88, 19.2]);
    assert.equal(L.fitText(t), false);
  });

  test('wrapping at spaces with a fixed width', () => {
    const t = text('Hello world', { autoResize: 'height', width: 50 });
    const l = L.layoutText(t);
    assert.deepEqual(l.lines.map(x => x.text), ['Hello', 'world']);
    assert.deepEqual(l.lines.map(x => x.width), [40, 40]);
    L.fitText(t);
    assert.deepEqual(size(t), [50, 38.4]);
  });

  test('a word longer than the line breaks between characters', () => {
    const l = L.layoutText(text('abcdefghij', { autoResize: 'height', width: 30 }));
    assert.deepEqual(l.lines.map(x => x.text), ['abc', 'def', 'ghi', 'j']);
  });

  test('paragraphs and empty lines', () => {
    const l = L.layoutText(text('a\n\nb'));
    assert.deepEqual(l.lines.map(x => x.text), ['a', '', 'b']);
    approx(l.height, 57.6);
    assert.ok(l.lines.every(x => x.paragraphEnd));
  });

  test('alignment, justification and vertical alignment', () => {
    const centered = L.layoutText(text('Hi', { autoResize: 'none', width: 100, height: 100, text: { align: 'center' } }));
    assert.equal(centered.lines[0].x, 42);
    const right = L.layoutText(text('Hi', { autoResize: 'none', width: 100, height: 100, text: { align: 'right' }, verticalAlign: 'bottom' }));
    assert.equal(right.lines[0].x, 84);
    approx(right.lines[0].top, 80.8);
    const middle = L.layoutText(text('Hi', { autoResize: 'none', width: 100, height: 100, verticalAlign: 'center' }));
    approx(middle.lines[0].top, 40.4);
    const just = L.layoutText(text('aa bb cc dd', { autoResize: 'height', width: 60, text: { align: 'justify' } }));
    assert.deepEqual(just.lines.map(x => x.text), ['aa bb', 'cc dd']);
    assert.deepEqual(just.lines[0].words, [{ text: 'aa', x: 0 }, { text: 'bb', x: 44 }]);
    assert.equal(just.lines[1].words, undefined, 'the last line of a paragraph is not stretched');
  });

  test('letter spacing and case count', () => {
    const t = text('abc', { text: { letterSpacing: 2, case: 'upper' } });
    const l = L.layoutText(t);
    assert.equal(l.lines[0].text, 'ABC');
    assert.equal(l.width, 30);
    assert.equal(L.measureRun('abc', { fontSize: 20, letterSpacing: 1 }), 33);
  });

  test('fitText per mode; a text filling its auto layout parent wraps', () => {
    const fixed = text('Hello', { autoResize: 'none', width: 10, height: 10 });
    assert.equal(L.fitText(fixed), false);
    assert.deepEqual(size(fixed), [10, 10]);
    const filling = text('Hello world', { autoResize: 'width', width: 50, sizing: { horizontal: 'fill', vertical: 'hug' } });
    assert.equal(L.textMode(filling), 'height');
    L.fitText(filling);
    assert.deepEqual(size(filling), [50, 38.4]);
  });

  test('the estimate without a canvas is deterministic', () => {
    L.setTextMeasurer({});
    const a = L.measureRun('Design', { fontSize: 16 });
    const b = L.measureRun('Design', { fontSize: 16 });
    assert.equal(a, b);
    assert.ok(a > 30 && a < 70, `${a}`);
    assert.ok(L.measureRun('WWW', { fontSize: 16 }) > L.measureRun('iii', { fontSize: 16 }));
    monospace();
  });
});

describe('auto layout', () => {
  beforeEach(() => monospace());

  test('horizontal, hugging, with gap and padding', () => {
    const a = rect({ width: 50, height: 40 });
    const b = rect({ width: 30, height: 60 });
    const f = frame({ layout: { mode: 'horizontal', gap: 10, padding: [5, 10, 15, 20] }, sizing: { horizontal: 'hug', vertical: 'hug' } }, [a, b]);
    assert.equal(L.layoutFrame(f), true);
    assert.deepEqual(size(f), [120, 80]);
    assert.deepEqual([pos(f.children[0]), pos(f.children[1])], [[20, 5], [80, 5]]);
    assert.equal(L.layoutFrame(f), false, 'stable');
    f.layout.crossAlign = 'center';
    L.layoutFrame(f);
    assert.equal(f.children[0].y, 15);
    f.layout.crossAlign = 'end';
    L.layoutFrame(f);
    assert.equal(f.children[0].y, 25);
  });

  test('main axis alignment in a fixed frame', () => {
    const make = align => frame({ width: 200, height: 100, layout: { mode: 'horizontal', gap: 10, padding: [0, 10, 0, 20], align } },
      [rect({ width: 50, height: 10 }), rect({ width: 30, height: 10 })]);
    const xs = f => { L.layoutFrame(f); return f.children.map(c => c.x); };
    assert.deepEqual(xs(make('start')), [20, 80]);
    assert.deepEqual(xs(make('center')), [60, 120]);
    assert.deepEqual(xs(make('end')), [100, 160]);
    assert.deepEqual(xs(make('space-between')), [20, 160]);
  });

  test('vertical layout with alignments', () => {
    const f = frame({ width: 100, height: 200, layout: { mode: 'vertical', gap: 4, align: 'end', crossAlign: 'center' } },
      [rect({ width: 20, height: 30 }), rect({ width: 40, height: 50 })]);
    L.layoutFrame(f);
    assert.deepEqual(f.children.map(pos), [[40, 116], [30, 150]]);
  });

  test('fill children share the free space', () => {
    const f = frame({ width: 300, height: 50, layout: { mode: 'horizontal', gap: 10 } }, [
      rect({ width: 50, height: 20 }),
      rect({ width: 10, height: 20, sizing: { horizontal: 'fill', vertical: 'fixed' } }),
      rect({ width: 10, height: 20, sizing: { horizontal: 'fill', vertical: 'fill' } }),
    ]);
    L.layoutFrame(f);
    assert.deepEqual(f.children.map(c => [c.x, c.width]), [[0, 50], [60, 115], [185, 115]]);
    assert.equal(f.children[2].height, 50, 'fill on the cross axis');
  });

  test('stretch on the cross axis spares hugging children', () => {
    const label = text('Hi');
    L.fitText(label);
    const f = frame({ width: 200, height: 300, layout: { mode: 'vertical', padding: [10, 10, 10, 10], crossAlign: 'stretch' } }, [
      rect({ width: 30, height: 20 }), label, text('wrap me please', { autoResize: 'height', width: 20 }),
    ]);
    L.layoutFrame(f);
    assert.equal(f.children[0].width, 180);
    assert.equal(f.children[1].width, 16, 'an auto-width text keeps its width');
    assert.equal(f.children[2].width, 180);
    approx(f.children[2].height, 19.2, 0.01, 'a wrapping text measures its height again');
  });

  test('fill on the cross axis of a hugging frame takes the largest other child', () => {
    const f = frame({ layout: { mode: 'vertical' }, sizing: { horizontal: 'hug', vertical: 'hug' } }, [
      rect({ width: 50, height: 10 }), rect({ width: 100, height: 10 }), rect({ width: 20, height: 10, sizing: { horizontal: 'fill', vertical: 'fixed' } }),
    ]);
    L.layoutFrame(f);
    assert.equal(f.width, 100);
    assert.equal(f.children[2].width, 100);
    assert.equal(f.height, 30);
  });

  test('a text filling a horizontal layout wraps and the frame hugs its height', () => {
    const t = text('Hello world', { sizing: { horizontal: 'fill', vertical: 'hug' } });
    const f = frame({ width: 70, layout: { mode: 'horizontal', gap: 0, padding: [0, 0, 0, 20] }, sizing: { horizontal: 'fixed', vertical: 'hug' } }, [t]);
    L.layoutDeep(f);
    assert.equal(f.children[0].width, 50);
    approx(f.children[0].height, 38.4);
    approx(f.height, 38.4);
  });

  test('nested hugging frames grow bottom-up', () => {
    const inner = frame({ id: 'IN', layout: { mode: 'horizontal', gap: 5 }, sizing: { horizontal: 'hug', vertical: 'hug' } },
      [rect({ id: 'A', width: 10, height: 10 }), rect({ id: 'B', width: 20, height: 30 })]);
    const outer = frame({ id: 'OUT', layout: { mode: 'vertical', gap: 10, padding: [8, 8, 8, 8] }, sizing: { horizontal: 'hug', vertical: 'hug' } },
      [inner, rect({ width: 15, height: 15 })]);
    const doc = docWith(outer);
    L.applyAutoLayout(doc, 'OUT');
    assert.deepEqual(size(outer.children[0]), [35, 30]);
    assert.deepEqual(size(outer), [51, 71]);
    M.findNode(doc, 'B').width = 60;
    assert.equal(L.relayoutAncestors(doc, 'B'), true);
    assert.deepEqual(size(outer.children[0]), [75, 30]);
    assert.deepEqual(size(outer), [91, 71]);
  });

  test('wrapping lines', () => {
    const f = frame({ width: 100, layout: { mode: 'horizontal', gap: 10, wrap: true }, sizing: { horizontal: 'fixed', vertical: 'hug' } },
      [0, 1, 2, 3].map(() => rect({ width: 40, height: 20 })));
    L.layoutFrame(f);
    assert.deepEqual(f.children.map(pos), [[0, 0], [50, 0], [0, 30], [50, 30]]);
    assert.equal(f.height, 50);
  });

  test('hidden children take no space; rotated children take their rotated box', () => {
    const hidden = rect({ width: 40, height: 40, visible: false, x: 7, y: 7 });
    const turned = rect({ width: 40, height: 20, rotation: 90 });
    const f = frame({ layout: { mode: 'horizontal', gap: 10 }, sizing: { horizontal: 'hug', vertical: 'hug' } }, [hidden, turned, rect({ width: 10, height: 10 })]);
    L.layoutFrame(f);
    assert.deepEqual(pos(f.children[0]), [7, 7], 'a hidden child stays where it was');
    const b = M.rotatedBounds(f.children[1]);
    approx(b.x, 0); approx(b.y, 0); approx(b.width, 20); approx(b.height, 40);
    assert.equal(f.children[2].x, 30);
    assert.deepEqual(size(f), [40, 40]);
  });

  test('relayoutAll lays out a whole document (texts too)', () => {
    const t = text('Abc');
    const f = frame({ layout: { mode: 'vertical', padding: [4, 4, 4, 4] }, sizing: { horizontal: 'hug', vertical: 'hug' } }, [t]);
    const doc = docWith(f);
    assert.equal(L.relayoutAll(doc), true);
    assert.equal(f.width, 32);
    assert.equal(L.relayoutAll(doc), false);
  });

  test('inferAutoLayout reads direction, gap and alignment', () => {
    const nodes = [0, 1, 2, 3].map(i => rect({ x: [0, 50, 100, 154][i], y: 10, width: 40, height: 20 }));
    const guess = L.inferAutoLayout([nodes[2], nodes[0], nodes[3], nodes[1]]);
    assert.equal(guess.mode, 'horizontal');
    assert.equal(guess.gap, 10);
    assert.equal(guess.crossAlign, 'start');
    assert.deepEqual(guess.order, nodes);
    const column = L.inferAutoLayout([rect({ x: 0, y: 0, width: 40, height: 20 }), rect({ x: 10, y: 30, width: 20, height: 20 })]);
    assert.equal(column.mode, 'vertical');
    assert.equal(column.crossAlign, 'center');
  });
});

describe('constraints', () => {
  test('every constraint when a frame is resized', () => {
    const f = frame({ width: 200, height: 100 }, [
      rect({ id: 'lt', x: 10, y: 10, width: 20, height: 20 }),
      rect({ id: 'rb', x: 170, y: 70, width: 20, height: 20, constraints: { horizontal: 'right', vertical: 'bottom' } }),
      rect({ id: 'cc', x: 90, y: 40, width: 20, height: 20, constraints: { horizontal: 'center', vertical: 'center' } }),
      rect({ id: 'ss', x: 10, y: 10, width: 180, height: 80, constraints: { horizontal: 'stretch', vertical: 'stretch' } }),
      rect({ id: 'sc', x: 20, y: 10, width: 40, height: 20, constraints: { horizontal: 'scale', vertical: 'scale' } }),
    ]);
    assert.equal(L.resizeWithConstraints(f, 300, 150), true);
    const [lt, rb, cc, ss, sc] = f.children;
    assert.deepEqual([...pos(lt), ...size(lt)], [10, 10, 20, 20]);
    assert.deepEqual(pos(rb), [270, 120]);
    assert.deepEqual(pos(cc), [140, 65]);
    assert.deepEqual([...pos(ss), ...size(ss)], [10, 10, 280, 130]);
    assert.deepEqual([...pos(sc), ...size(sc)], [30, 15, 60, 30]);
  });

  test('resizing goes down the tree; constraints can be ignored', () => {
    const inner = frame({ width: 100, height: 50, constraints: { horizontal: 'stretch', vertical: 'top' } },
      [rect({ x: 80, y: 0, width: 20, height: 20, constraints: { horizontal: 'right', vertical: 'top' } })]);
    const f = frame({ width: 200, height: 100 }, [inner]);
    L.resizeNode(f, 260, 100);
    assert.equal(inner.width, 160);
    assert.equal(inner.children[0].x, 140);
    L.resizeNode(f, 300, 100, { constraints: false });
    assert.equal(inner.width, 160);
  });

  test('a resized group scales its children; a line keeps no height', () => {
    const g = M.newNode('group', { width: 100, height: 50 });
    g.children.push(rect({ x: 0, y: 0, width: 50, height: 50 }), rect({ x: 50, y: 0, width: 50, height: 50 }));
    L.resizeNode(g, 200, 100);
    assert.deepEqual(g.children.map(c => [c.x, c.y, c.width, c.height]), [[0, 0, 100, 100], [100, 0, 100, 100]]);
    const line = M.newNode('line', { width: 100 });
    L.resizeNode(line, 50, 30);
    assert.deepEqual(size(line), [50, 0]);
  });

  test('a wrapping text measures its height when its width changes', () => {
    monospace();
    const t = text('Hello world', { autoResize: 'height', width: 100 });
    L.fitText(t);
    approx(t.height, 19.2);
    L.resizeNode(t, 50, t.height);
    approx(t.height, 38.4);
  });
});

describe('instances', () => {
  beforeEach(() => monospace());

  function buttonDoc() {
    const label = text('Label', { id: 'LBL', x: 0, y: 0 });
    L.fitText(label);
    const icon = rect({ id: 'ICO', x: 80, y: 10, width: 20, height: 20, constraints: { horizontal: 'right', vertical: 'center' } });
    const comp = M.newNode('component', { id: 'BTN', x: 0, y: 0, width: 100, height: 40 });
    comp.children.push(label, icon);
    const inst = M.newInstance(comp, { id: 'I1', x: 300, y: 200, width: 200, height: 60 });
    return { doc: docWith(comp, inst), comp, inst };
  }

  test('children are copies with namespaced ids, placed by their constraints', () => {
    const { doc, inst } = buttonDoc();
    const tree = L.resolveInstanceTree(doc, inst);
    assert.equal(tree.missing, false);
    assert.deepEqual(tree.children.map(c => c.id), ['I1/LBL', 'I1/ICO']);
    const icon = tree.children[1];
    assert.equal(icon.virtual, true);
    assert.equal(icon.sourceId, 'ICO');
    assert.equal(icon.instanceId, 'I1');
    assert.deepEqual(pos(icon), [180, 20]);
    assert.equal(M.findNode(doc, 'ICO').x, 80, 'the component is untouched');
    assert.deepEqual(L.resolveInstance(doc, inst).map(c => c.id), ['I1/LBL', 'I1/ICO']);
  });

  test('overrides are applied and texts measured again', () => {
    const { doc, inst } = buttonDoc();
    inst.overrides = { LBL: { characters: 'A longer label', fills: [M.solid('#ff0000')], opacity: 0.5, text: { fontSize: 20 } }, ICO: { visible: false } };
    const [label, icon] = L.resolveInstance(doc, inst);
    assert.equal(label.characters, 'A longer label');
    assert.equal(label.fills[0].color, '#ff0000');
    assert.equal(label.opacity, 0.5);
    assert.equal(label.text.fontSize, 20);
    assert.equal(label.width, 140);
    assert.equal(icon.visible, false);
  });

  test('virtual nodes can be found, measured and their paths walked', () => {
    const { doc } = buttonDoc();
    const node = M.findNode(doc, 'I1/ICO');
    assert.equal(node.sourceId, 'ICO');
    assert.deepEqual(M.absoluteBox(doc, 'I1/ICO'), { x: 480, y: 220, width: 20, height: 20, rotation: 0 });
    assert.deepEqual(M.pathTo(doc, 'I1/ICO').map(n => n.id), [doc.pages[0].id, 'I1', 'I1/ICO']);
    assert.equal(M.parentOf(doc, 'I1/ICO').id, 'I1');
    assert.equal(M.findNode(doc, 'I1/nothing'), null);
    assert.equal(M.findNode(doc, 'BTN/LBL'), null, 'only instances have virtual children');
  });

  test('an auto layout component: the instance hugs its overridden content', () => {
    const label = text('OK', { id: 'T' });
    const comp = M.newNode('component', { id: 'C', layout: { mode: 'horizontal', padding: [8, 8, 8, 8] }, sizing: { horizontal: 'hug', vertical: 'hug' } });
    comp.children.push(label);
    const doc = docWith(comp);
    L.applyAutoLayout(doc, 'C');
    assert.deepEqual(size(comp), [32, 35.2]);
    const inst = M.newInstance(comp, { id: 'I' });
    doc.pages[0].children.push(inst);
    inst.overrides = { T: { characters: 'Cancel' } };
    assert.equal(L.resolveInstanceTree(doc, inst).width, 64);
    assert.equal(L.fitInstance(doc, inst), true);
    assert.equal(inst.width, 64);
    inst.sizing = { horizontal: 'fixed', vertical: 'hug' };
    inst.width = 100;
    assert.equal(L.fitInstance(doc, inst), false);
    assert.equal(inst.width, 100);
  });

  test('nested instances take the overrides of the outer instance', () => {
    const aText = text('Inner', { id: 'AT' });
    const a = M.newNode('component', { id: 'A', width: 60, height: 20 });
    a.children.push(aText);
    const b = M.newNode('component', { id: 'B', x: 200, width: 100, height: 40 });
    b.children.push(M.newInstance(a, { id: 'AI', x: 10, y: 10 }));
    const bi = M.newInstance(b, { id: 'BI', x: 500, y: 0, overrides: { 'AI/AT': { characters: 'Deep' } } });
    const doc = docWith(a, b, bi);
    const deep = M.findNode(doc, 'BI/AI/AT');
    assert.equal(deep.characters, 'Deep');
    assert.deepEqual(M.pathTo(doc, 'BI/AI/AT').map(n => n.id), [doc.pages[0].id, 'BI', 'BI/AI', 'BI/AI/AT']);
    assert.deepEqual(M.absoluteBox(doc, 'BI/AI/AT').x, 510);
    assert.equal(M.findNode(doc, 'AI/AT').characters, 'Inner', 'the stored nested instance shows the component');
  });

  test('a component containing its own instance, and a missing component', () => {
    const a = M.newNode('component', { id: 'A' });
    a.children.push(M.newInstance(a, { id: 'self' }));
    const doc = docWith(a);
    assert.equal(L.resolveInstanceTree(doc, M.findNode(doc, 'self')).missing, 'cycle');
    const orphan = M.newNode('instance', { id: 'O', componentId: 'gone' });
    doc.pages[0].children.push(orphan);
    const tree = L.resolveInstanceTree(doc, orphan);
    assert.equal(tree.missing, 'component');
    assert.deepEqual(tree.children, []);
  });

  test('setOverride and resetOverrides', () => {
    const { doc, inst } = buttonDoc();
    assert.equal(L.setOverride(doc, 'I1/LBL', { characters: 'Go', text: { fontWeight: 700 } }), true);
    L.setOverride(doc, 'I1/LBL', { text: { italic: true } });
    assert.deepEqual(inst.overrides.LBL, { characters: 'Go', text: { fontWeight: 700, italic: true } });
    L.setOverride(doc, 'I1/LBL', { characters: null, x: 5 });
    assert.deepEqual(inst.overrides.LBL, { text: { fontWeight: 700, italic: true } }, 'null removes, unknown fields are ignored');
    L.setOverride(doc, 'I1/ICO', { visible: false });
    L.resetOverrides(doc, 'I1', 'LBL');
    assert.deepEqual(Object.keys(inst.overrides), ['ICO']);
    L.resetOverrides(doc, 'I1');
    assert.deepEqual(inst.overrides, {});
    assert.equal(L.setOverride(doc, 'LBL', { visible: false }), false);
  });

  test('instanceToFrame makes stored nodes of the content', () => {
    const { doc, inst } = buttonDoc();
    inst.overrides = { LBL: { characters: 'Detached' } };
    const f = L.instanceToFrame(doc, inst);
    assert.equal(f.type, 'frame');
    assert.equal(f.id, 'I1');
    assert.deepEqual(size(f), [200, 60]);
    assert.equal(f.children.length, 2);
    for (const c of f.children) {
      assert.ok(M.isValidId(c.id));
      assert.ok(!('virtual' in c) && !('sourceId' in c));
    }
    assert.equal(f.children[0].characters, 'Detached');
    assert.equal(f.children[1].x, 180);
  });
});
