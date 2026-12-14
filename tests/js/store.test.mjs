// store.js: changes and undo (node-level patches), drags, settling (texts, constraints, auto layout, groups, instances, styles),
// selection and pages, the clipboard, the operations of the editor, saving (debounce, revision, conflicts, offline copy).
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../src/MatFig/wwwroot/js/fig/model.js';
import { createStore, diffDocs, patchDoc, CLIPBOARD_MARKER } from '../../src/MatFig/wwwroot/js/fig/store.js';
import { loadTexts, monospace, approx, fakeFetch, fakeStorage, flush } from './fixtures.mjs';

loadTexts('en');
monospace();

/** Page P1: frame F (0,0 400×300) with rect R (10,10 50×50) and ellipse E (100,100 40×40); top-level rect X (500,0 80×80). */
function sampleDoc() {
  const doc = M.newDocument();
  doc.pages[0].id = 'P1';
  doc.pages[0].name = 'Page 1';
  const f = M.newNode('frame', { id: 'F', x: 0, y: 0, width: 400, height: 300 });
  f.children.push(M.newNode('rect', { id: 'R', x: 10, y: 10, width: 50, height: 50 }), M.newNode('ellipse', { id: 'E', x: 100, y: 100, width: 40, height: 40 }));
  doc.pages[0].children.push(f, M.newNode('rect', { id: 'X', x: 500, y: 0, width: 80, height: 80 }));
  return doc;
}

function make(opts = {}) {
  return createStore({
    doc: opts.doc ?? sampleDoc(), fileId: 7, revision: 3, saveUrl: null, antiforgery: 'tok',
    storage: fakeStorage(), target: new EventTarget(), documentTarget: null, clipboard: null, restore: false, ...opts,
  });
}

const saving = (opts = {}) => make({ saveUrl: '/live/files/7', ...opts });
const find = (s, id) => s.find(id);
const box = (s, id) => M.absoluteBox(s.doc, id);

function fakeClipboard() {
  const clip = { text: null, writes: 0 };
  clip.writeText = async value => { clip.text = value; clip.writes++; };
  clip.readText = async () => clip.text;
  return clip;
}

describe('diffs and patches', () => {
  // a small random generator so that the property test is the same every run
  function rng(seed) {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
  }

  test('a patch leads from one document to the other and back, for random changes', () => {
    const random = rng(42);
    const pick = list => list[Math.floor(random() * list.length)];
    let doc = sampleDoc();
    for (let round = 0; round < 150; round++) {
      const before = structuredClone(doc);
      const after = structuredClone(doc);
      const nodes = M.allNodes(after);
      const containers = [...after.pages, ...nodes.filter(n => Array.isArray(n.children))];
      const ops = 1 + Math.floor(random() * 3);
      for (let k = 0; k < ops; k++) {
        const kind = Math.floor(random() * 7);
        const candidate = nodes.length ? pick(nodes) : null;
        const node = candidate && M.parentOf(after, candidate.id) ? candidate : null;   // not removed by an earlier step
        if (kind === 0 && node) { node.x = Math.round(random() * 500); node.fills = [M.solid(random() > 0.5 ? '#ff0000' : '#00ff00')]; }
        else if (kind === 1) { pick(containers).children.push(M.newNode(pick(['rect', 'frame', 'group', 'text']))); }
        else if (kind === 2 && node) {
          const parent = M.parentOf(after, node.id);
          if (parent) { parent.children.splice(parent.children.indexOf(node), 1); }
        } else if (kind === 3 && node) {
          const target = pick(containers);
          const attached = !target.type || M.findNode(after, target.id) === target;
          if (attached && target !== node && !(target.type && M.isAncestor(after, node.id, target.id))) {
            const parent = M.parentOf(after, node.id);
            parent.children.splice(parent.children.indexOf(node), 1);
            target.children.splice(Math.floor(random() * (target.children.length + 1)), 0, node);
          }
        } else if (kind === 4) { const c = pick(containers); c.children.reverse(); }
        else if (kind === 5) { after.styles.colors.push(M.newStyle('colors', `S${round}`, M.solid('#123456'))); }
        else if (kind === 6 && after.pages.length < 4) { after.pages.push(M.newPage(`Extra ${round}`)); }
        M.invalidate(after);
      }
      const changes = diffDocs(before, after);
      assert.deepEqual(patchDoc(before, changes, 'a'), after, `forward, round ${round}`);
      assert.deepEqual(patchDoc(after, changes, 'b'), before, `back, round ${round}`);
      doc = after;
    }
  });

  test('unchanged parts are shared, not copied', () => {
    const before = sampleDoc();
    before.pages.push(M.newPage('Second'));
    const after = structuredClone(before);
    after.pages[0].children[1].x = 1;
    const changes = diffDocs(before, after);
    assert.deepEqual([...changes.keys()], ['X']);
    const back = patchDoc(after, changes, 'b');
    assert.equal(back.pages[1], after.pages[1]);
    assert.equal(back.pages[0].children[0], after.pages[0].children[0]);
    assert.notEqual(back.pages[0].children[1], after.pages[0].children[1]);
    assert.equal(back.pages[0].children[1].x, 500);
  });
});

describe('changes, undo and drags', () => {
  test('apply is one undo step; undo and redo restore exactly', () => {
    const s = make();
    const before = structuredClone(s.doc);
    assert.equal(s.apply(d => { M.findNode(d, 'R').x = 20; }, 'Nudge'), true);
    assert.equal(find(s, 'R').x, 20);
    assert.equal(s.undoLabel, 'Nudge');
    assert.ok(s.dirty);
    assert.equal(s.undo(), true);
    assert.deepEqual(s.doc, before);
    assert.equal(s.redoLabel, 'Nudge');
    assert.equal(s.redo(), true);
    assert.equal(find(s, 'R').x, 20);
    assert.equal(s.apply(() => {}), false, 'no change, no step');
    assert.equal(s.apply(() => false), false);
    assert.equal(s.apply(d => { M.findNode(d, 'R').x = 21; }), true);
    assert.equal(s.undoLabel, 'Change', 'the default label');
    assert.equal(s.canRedo, false, 'a new change drops the redo steps');
  });

  test('the caller never changes the store document', () => {
    const doc = sampleDoc();
    const s = make({ doc });
    s.apply(d => { M.findNode(d, 'R').x = 99; });
    assert.equal(doc.pages[0].children[0].children[0].x, 10);
  });

  test('events: change with touched ids, unsubscribe', () => {
    const s = make();
    const seen = [];
    const off = s.on('change', e => seen.push(e));
    s.apply(d => { M.findNode(d, 'E').width = 60; });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].kind, 'apply');
    assert.ok(seen[0].touched.includes('E'));
    assert.equal(seen[0].structure, false);
    s.apply(d => { M.findNode(d, 'F').children.pop(); });
    assert.deepEqual(seen[1].removed, ['E']);
    assert.ok(seen[1].touched.includes('F'));
    assert.equal(seen[1].structure, true);
    off();
    s.undo();
    assert.equal(seen.length, 2);
  });

  test('a preview never changes the document it started from: styles and instances on other pages', () => {
    const doc = sampleDoc();
    doc.styles.colors.push({ id: 'S', name: 'Brand', paint: M.solid('#ff0000') });
    const comp = M.newNode('component', { id: 'C', x: 0, y: 400, width: 100, height: 50 });
    doc.pages[0].children.push(comp);
    const p2 = M.newPage('P2');
    p2.id = 'P2';
    p2.children.push(M.newNode('rect', { id: 'R2', width: 10, height: 10, fills: [M.solid('#ff0000')], fillStyleId: 'S' }));
    p2.children.push(M.newInstance(comp, { id: 'I', x: 0, y: 100 }));
    doc.pages.push(p2);
    const s = make({ doc });
    // a style scrubbed, committed, undone; then scrubbed and cancelled
    s.begin('Colour');
    s.preview(d => { d.styles.colors[0].paint = M.solid('#00ff00'); });
    s.commit();
    assert.equal(find(s, 'R2').fills[0].color, '#00ff00');
    s.undo();
    assert.equal(find(s, 'R2').fills[0].color, '#ff0000');
    s.begin('Colour');
    s.preview(d => { d.styles.colors[0].paint = M.solid('#0000ff'); });
    s.cancel();
    assert.equal(find(s, 'R2').fills[0].color, '#ff0000');
    // a component resized in two previews: its instance on the other page follows, undo brings both back
    s.begin('Resize');
    s.preview(d => { M.findNode(d, 'C').width = 150; });
    s.preview(d => { M.findNode(d, 'C').width = 200; });
    s.commit();
    assert.equal(find(s, 'I').width, 200);
    s.undo();
    assert.deepEqual([find(s, 'C').width, find(s, 'I').width], [100, 100]);
  });

  test('a scoped preview copies only what it changes, and settles like a full one', () => {
    const doc = sampleDoc();
    const stack = M.newNode('frame', { id: 'A', x: 0, y: 400, width: 100, height: 50, layout: { mode: 'vertical', gap: 10, padding: [0, 0, 0, 0] }, sizing: { horizontal: 'fixed', vertical: 'hug' } });
    stack.children.push(M.newNode('rect', { id: 'A1', width: 100, height: 20 }), M.newNode('rect', { id: 'A2', y: 30, width: 100, height: 20 }));
    doc.pages[0].children.push(stack);
    const s = make({ doc });
    const base = s.doc;
    s.begin('Resize');
    s.preview(d => { M.findNode(d, 'A1').height = 50; }, { scope: ['A1'] });
    // the auto layout frame laid out again (the scope reached up to it), the rest is the very same objects
    assert.equal(find(s, 'A2').y, 60);
    assert.equal(find(s, 'A').height, 80);
    assert.equal(M.findNode(s.doc, 'F'), M.findNode(base, 'F'));
    assert.equal(M.findNode(base, 'A1').height, 20);
    assert.equal(M.findNode(base, 'A2').y, 30);
    s.commit();
    s.undo();
    assert.deepEqual([find(s, 'A1').height, find(s, 'A2').y, find(s, 'A').height], [20, 30, 50]);
    // a move into another frame: its old and new parent are in the scope
    s.begin('Move');
    s.preview(d => {
      const x = M.findNode(d, 'X');
      d.pages[0].children.splice(d.pages[0].children.indexOf(x), 1);
      M.findNode(d, 'F').children.push(x);
    }, { scope: ['X', 'P1', 'F'] });
    assert.equal(M.parentOf(s.doc, 'X').id, 'F');
    assert.equal(M.parentOf(base, 'X').type, undefined);
    s.cancel();
    assert.equal(M.parentOf(s.doc, 'X').type, undefined);
    assert.equal(M.findNode(s.doc, 'F').children.length, 2);
  });

  test('a drag: previews start from the base, commit is one step, cancel goes back', () => {
    const s = make();
    const kinds = [];
    s.on('change', e => kinds.push(e.kind));
    s.begin('Drag');
    s.preview(d => { M.findNode(d, 'X').x += 10; });
    s.preview(d => { M.findNode(d, 'X').x += 30; });
    assert.equal(find(s, 'X').x, 530);
    assert.equal(s.canUndo, false);
    assert.ok(s.dragging);
    s.commit();
    assert.equal(s.undoLabel, 'Drag');
    s.undo();
    assert.equal(find(s, 'X').x, 500);
    s.begin('Drag');
    s.preview(d => { M.findNode(d, 'X').y = 77; });
    let last = null;
    s.on('change', e => { last = e; });
    s.cancel();
    assert.equal(find(s, 'X').y, 0);
    assert.equal(last.kind, 'cancel');
    assert.ok(last.touched.includes('X'));
    assert.deepEqual(kinds.slice(0, 4), ['preview', 'preview', 'commit', 'undo']);
    s.begin('Nothing');
    assert.equal(s.commit(), false, 'a drag that changed nothing is no step');
  });

  test('previews that add nodes report them removed again when they disappear', () => {
    const s = make();
    const events = [];
    s.on('change', e => events.push(e));
    s.begin('Draw');
    let id = null;
    s.preview(d => { const n = M.newNode('rect'); id = n.id; d.pages[0].children.push(n); });
    s.preview(() => {});
    assert.ok(events[1].removed.includes(id));
    s.cancel();
  });

  test('a listener that changes the document again adds its step above; redo brings the selection back', () => {
    const s = make();
    let once = true;
    s.on('change', e => {
      if (e.kind === 'apply' && once) {
        once = false;
        s.apply(d => { M.findNode(d, 'E').x = 7; }, 'Follow-up');
      }
    });
    s.apply(d => { M.findNode(d, 'R').x = 3; }, 'First');
    assert.equal(s.undoLabel, 'Follow-up');
    s.undo();
    assert.deepEqual([find(s, 'R').x, find(s, 'E').x], [3, 100]);
    s.undo();
    assert.equal(find(s, 'R').x, 10);
    s.redo();
    s.select('R');
    s.undo();
    assert.deepEqual(s.selection, []);
    s.redo();
    assert.deepEqual(s.selection, ['R'], 'the selection at the time of the undo');
  });

  test('undo is limited', () => {
    const s = make({ maxUndo: 5 });
    for (let i = 0; i < 7; i++) { s.apply(d => { M.findNode(d, 'X').x = i; }); }
    let n = 0;
    while (s.undo()) { n++; }
    assert.equal(n, 5);
    assert.equal(find(s, 'X').x, 1);
  });

  test('undo returns to the page and the selection of the step', () => {
    const s = make();
    const p2 = s.addPage();
    s.setPage('P1');
    s.select('R');
    s.apply(d => { M.findNode(d, 'R').x = 0; });
    s.setPage(p2);
    s.undo();
    assert.equal(s.pageId, 'P1');
    assert.deepEqual(s.selection, ['R']);
  });

  test('replaceDoc is one step; with a revision it counts as saved', async () => {
    const fetch = fakeFetch({ status: 200, body: { revision: 1 } });
    const s = saving({ fetch });
    const next = structuredClone(s.doc);
    next.pages[0].name = 'From the AI';
    s.replaceDoc(next, 9, 'AI');
    assert.equal(s.page.name, 'From the AI');
    assert.equal(s.revision, 9);
    assert.equal(s.saveState, 'saved');
    assert.equal(s.undoLabel, 'AI');
    await s.saveNow();
    assert.equal(fetch.calls.length, 0);
    s.undo();
    assert.equal(s.page.name, 'Page 1');
    s.destroy();
  });

  test('a read-only store changes nothing', async () => {
    const s = make({ readonly: true });
    assert.equal(s.apply(d => { M.findNode(d, 'R').x = 1; }), false);
    assert.equal(s.begin('x'), false);
    assert.deepEqual(await s.paste({ text: 'Hi' }), []);
    s.select('R');
    assert.deepEqual(s.selection, ['R'], 'selecting works');
  });
});

describe('settling a change', () => {
  beforeEach(() => monospace());

  test('texts take their size', () => {
    const s = make();
    let id = null;
    s.apply(d => { const t = M.newNode('text', { characters: 'Hi' }); id = t.id; d.pages[0].children.push(t); });
    assert.deepEqual([find(s, id).width, find(s, id).height], [16, 19.2]);
    s.apply(d => { M.findNode(d, id).characters = 'Hello'; });
    assert.equal(find(s, id).width, 40);
    s.apply(d => { M.findNode(d, id).width = 10; });
    const t = find(s, id);
    assert.equal(t.autoResize, 'height', 'a text resized by hand wraps');
    assert.deepEqual(t.sizing, { horizontal: 'fixed', vertical: 'hug' });
    approx(t.height, 96);
    s.apply(d => { M.findNode(d, id).sizing = { horizontal: 'hug', vertical: 'hug' }; });
    assert.equal(find(s, id).autoResize, 'width', 'the sizing sets autoResize');
    assert.equal(find(s, id).width, 40);
  });

  test('a resized frame places its children by their constraints (unless told not to)', () => {
    const s = make();
    s.apply(d => { M.findNode(d, 'R').constraints = { horizontal: 'right', vertical: 'bottom' }; });
    s.apply(d => { const f = M.findNode(d, 'F'); f.width = 500; f.height = 350; });
    assert.deepEqual([find(s, 'R').x, find(s, 'R').y], [110, 60]);
    assert.deepEqual([find(s, 'E').x, find(s, 'E').y], [100, 100]);
    s.apply(d => { M.findNode(d, 'F').width = 600; }, 'Resize', { constraints: false });
    assert.equal(find(s, 'R').x, 110);
    s.begin('Resize', { constraints: false });
    s.preview(d => { M.findNode(d, 'F').width = 700; });
    s.commit();
    assert.equal(find(s, 'R').x, 110);
    s.begin('Resize');
    s.preview(d => { M.findNode(d, 'F').width = 750; });
    s.preview(d => { M.findNode(d, 'F').width = 800; });
    s.commit();
    assert.equal(find(s, 'R').x, 210, 'constraints apply from the size at the start of the drag');
  });

  test('auto layout frames lay out again when a child changes; a hugging frame resized by hand stops hugging', () => {
    const s = make();
    s.apply(d => {
      const f = M.findNode(d, 'F');
      f.layout = { ...f.layout, mode: 'horizontal', gap: 10 };
      f.sizing = { horizontal: 'hug', vertical: 'hug' };
    });
    assert.deepEqual([find(s, 'R').x, find(s, 'E').x, find(s, 'F').width, find(s, 'F').height], [0, 60, 100, 50]);
    s.apply(d => { M.findNode(d, 'R').width = 80; });
    assert.deepEqual([find(s, 'E').x, find(s, 'F').width], [90, 130]);
    s.apply(d => { M.findNode(d, 'F').width = 300; });
    assert.deepEqual(find(s, 'F').sizing, { horizontal: 'fixed', vertical: 'hug' });
    assert.equal(find(s, 'F').width, 300);
    s.apply(d => { M.findNode(d, 'E').visible = false; });
    assert.equal(find(s, 'F').height, 50);
  });

  test('groups fit their children; an empty group disappears', () => {
    const s = make();
    const g = s.group(['R', 'E']);
    assert.deepEqual([find(s, g).x, find(s, g).y, find(s, g).width, find(s, g).height], [10, 10, 130, 130]);
    s.apply(d => { M.findNode(d, 'E').x = 190; });
    assert.equal(find(s, g).width, 230);
    s.apply(d => { M.findNode(d, 'R').x = -20; });
    assert.equal(find(s, g).x, -10);
    assert.equal(find(s, 'R').x, 0);
    assert.deepEqual(box(s, 'R'), { x: -10, y: 10, width: 50, height: 50, rotation: 0 });
    s.select(g);
    s.apply(d => { M.findNode(d, g).children.length = 0; });
    assert.equal(find(s, g), null);
    assert.deepEqual(s.selection, []);
    assert.deepEqual(find(s, 'F').children, []);
  });

  test('a resized group scales its children', () => {
    const s = make();
    const g = s.group(['R', 'E']);
    s.apply(d => { const n = M.findNode(d, g); n.width = 260; n.height = 260; });
    assert.deepEqual([find(s, 'E').x, find(s, 'E').width], [180, 80]);
  });

  test('instances follow the look of their component unless they changed it', () => {
    const s = make();
    let compId = null;
    s.apply(d => {
      const c = M.newNode('component', { id: 'C', x: 700, width: 100, height: 40, fills: [M.solid('#ff0000')] });
      c.children.push(M.newNode('rect', { id: 'CR', width: 10, height: 10 }));
      const same = M.newInstance(c, { id: 'I', x: 700, y: 100 });
      const own = M.newInstance(c, { id: 'J', x: 700, y: 200, fills: [M.solid('#00ff00')] });
      d.pages[0].children.push(c, same, own);
      compId = c.id;
    });
    let event = null;
    s.on('change', e => { event = e; });
    s.apply(d => { M.findNode(d, compId).fills = [M.solid('#0000ff')]; });
    assert.equal(find(s, 'I').fills[0].color, '#0000ff');
    assert.equal(find(s, 'J').fills[0].color, '#00ff00');
    s.apply(d => { M.findNode(d, 'CR').width = 20; });
    assert.ok(event.touched.includes('I') && event.touched.includes('J'), 'a change inside a component touches its instances');
    s.apply(d => { M.findNode(d, compId).width = 150; });
    assert.equal(find(s, 'I').width, 150, 'an instance of the old size follows a resize');
  });

  test('hugging instances grow with their component', () => {
    const s = make();
    s.apply(d => {
      const c = M.newNode('component', { id: 'C', x: 700, layout: { mode: 'horizontal', padding: [8, 8, 8, 8] }, sizing: { horizontal: 'hug', vertical: 'hug' } });
      c.children.push(M.newNode('text', { id: 'CT', characters: 'OK' }));
      d.pages[0].children.push(c);
    });
    assert.equal(find(s, 'C').width, 32);
    s.apply(d => { d.pages[0].children.push(M.newInstance(M.findNode(d, 'C'), { id: 'I', y: 100, overrides: { CT: { characters: 'Cancel' } } })); });
    assert.equal(find(s, 'I').width, 64);
    s.apply(d => { M.findNode(d, 'CT').text = { ...M.findNode(d, 'CT').text, fontSize: 32 }; });
    assert.equal(find(s, 'C').width, 48);
    assert.equal(find(s, 'I').width, 112);
  });

  test('linked styles are copied into their nodes', () => {
    const s = make();
    s.apply(d => {
      const style = M.newStyle('colors', 'Primary', M.solid('#ff0000'));
      style.id = 'S1';
      d.styles.colors.push(style);
      M.linkStyle(M.findNode(d, 'R'), 'fill', style);
    });
    s.apply(d => { d.styles.colors[0].paint = M.solid('#0000ff'); });
    assert.equal(find(s, 'R').fills[0].color, '#0000ff');
    s.apply(d => { d.styles.colors = []; });
    assert.equal(find(s, 'R').fillStyleId, null);
  });
});

describe('selection, tool, hover, pages', () => {
  test('select, add, toggle', () => {
    const s = make();
    const seen = [];
    s.on('selection', e => seen.push(e.selection));
    s.select('R');
    assert.deepEqual(s.selection, ['R']);
    s.select('E', { add: true });
    assert.deepEqual(s.selection, ['R', 'E']);
    s.select('R', { add: true });
    assert.deepEqual(s.selection, ['E'], 'Shift+click on a selected node removes it');
    s.select(['R', 'E'], { add: true });
    assert.deepEqual(s.selection, ['E', 'R']);
    s.select(['R'], { toggle: true });
    assert.deepEqual(s.selection, ['E']);
    s.select('E');
    assert.equal(seen.length, 5, 'no event when nothing changes');
    s.select('nothing');
    assert.deepEqual(s.selection, []);
    s.select('P1');
    assert.deepEqual(s.selection, [], 'pages are not selected');
  });

  test('a node of another page switches the page; a removed node leaves the selection', () => {
    const s = make();
    const p2 = s.addPage();
    assert.equal(s.pageId, p2);
    assert.equal(s.page.name, 'Page 2');
    s.select('X');
    assert.equal(s.pageId, 'P1');
    assert.deepEqual(s.selection, ['X']);
    s.remove();
    assert.deepEqual(s.selection, []);
    s.select('R');
    s.setPage(p2);
    assert.deepEqual(s.selection, []);
  });

  test('tool and hover', () => {
    const s = make();
    const events = [];
    s.on('tool', e => events.push(e));
    s.on('hover', e => events.push(e));
    s.setTool('rect', { keep: true });
    s.setHover('R');
    s.setHover('R');
    assert.equal(s.tool, 'rect');
    assert.deepEqual(s.toolOptions, { keep: true });
    assert.equal(s.hoverId, 'R');
    assert.deepEqual(events, [{ tool: 'rect', options: { keep: true } }, { id: 'R' }]);
  });

  test('pages: add, duplicate, remove, move', () => {
    const s = make();
    s.apply(d => { d.pages[0].startFrameId = 'F'; });
    const copy = s.duplicatePage('P1');
    const page = s.doc.pages.find(p => p.id === copy);
    assert.equal(page.name, 'Page 1 copy');
    assert.equal(s.doc.pages[1].id, copy);
    assert.notEqual(page.children[0].id, 'F');
    assert.equal(page.startFrameId, page.children[0].id);
    assert.equal(s.movePage(copy, 0), true);
    assert.equal(s.doc.pages[0].id, copy);
    assert.equal(s.removePage(copy), true);
    assert.equal(s.doc.pages.length, 1);
    assert.equal(s.removePage('P1'), false, 'the last page stays');
  });
});

describe('the clipboard', () => {
  test('a component cut and pasted with its instance: the instance stays an instance of the pasted component', async () => {
    const doc = sampleDoc();
    const c = M.newNode('component', { id: 'C', x: 0, y: 400, width: 100, height: 50 });
    c.children.push(M.newNode('rect', { id: 'CR', width: 100, height: 50 }));
    doc.pages[0].children.push(c, M.newInstance(c, { id: 'I', x: 200, y: 400 }));
    const s = make({ doc, clipboard: fakeClipboard() });
    s.select(['C', 'I']);
    s.cut();
    const [comp, inst] = (await s.paste()).map(id => find(s, id));
    assert.equal(comp.type, 'component');
    assert.equal(inst.type, 'instance');
    assert.equal(inst.componentId, comp.id);
  });

  test('copy and paste next to the selection, at a point, into a frame', async () => {
    const clip = fakeClipboard();
    const s = make({ clipboard: clip });
    s.select('R');
    const json = s.copy();
    assert.ok(json.includes(CLIPBOARD_MARKER));
    assert.equal(clip.text, json);
    const [a] = await s.paste();
    assert.notEqual(a, 'R');
    assert.equal(M.parentOf(s.doc, a).id, 'F');
    assert.equal(M.indexOf(s.doc, a), 1);
    assert.deepEqual(box(s, a), box(s, 'R'));
    assert.deepEqual(s.selection, [a]);
    const [b] = await s.paste({ at: { x: 1000, y: 900 } });
    assert.deepEqual([box(s, b).x, box(s, b).y], [1000, 900]);
    s.select('X');
    s.copy();
    s.select('F');
    const [c] = await s.paste();
    assert.equal(M.parentOf(s.doc, c).id, 'F');
    assert.deepEqual([box(s, c).x, box(s, c).y], [160, 110], 'centred in the frame it would not show in');
  });

  test('a copied frame pasted while it is selected goes next to it', async () => {
    const s = make();
    s.select('F');
    s.copy();
    const [id] = await s.paste();
    assert.equal(M.parentOf(s.doc, id).id, 'P1');
    assert.equal(M.indexOf(s.doc, id), 1);
    assert.equal(find(s, id).children.length, 2);
  });

  test('other text becomes a text node; a missing component becomes a frame', async () => {
    const s = make();
    const [t] = await s.paste({ text: 'Hello there', at: { x: 5, y: 6 } });
    assert.equal(find(s, t).type, 'text');
    assert.equal(find(s, t).characters, 'Hello there');
    assert.deepEqual([find(s, t).x, find(s, t).y], [5, 6]);
    const comp = M.newNode('component', { id: 'K', width: 50, height: 20 });
    comp.children.push(M.newNode('rect', { width: 50, height: 20 }));
    const inst = M.newInstance(comp, { id: 'KI' });
    const payload = { type: CLIPBOARD_MARKER, version: 1, items: [{ sourceId: 'KI', node: inst, matrix: [1, 0, 0, 1, 50, 60] }], components: [comp] };
    s.select([]);
    const [f] = await s.paste({ text: JSON.stringify(payload) });
    assert.equal(find(s, f).type, 'frame');
    assert.equal(find(s, f).children.length, 1);
    assert.deepEqual([find(s, f).x, find(s, f).y], [50, 60]);
  });

  test('an instance pasted where its component exists stays an instance; copy takes needed components along', async () => {
    const s = make();
    s.apply(d => {
      const c = M.newNode('component', { id: 'C', x: 700 });
      d.pages[0].children.push(c, M.newInstance(c, { id: 'I', y: 200 }));
    });
    s.select('I');
    const data = JSON.parse(s.copy());
    assert.deepEqual(data.components.map(c => c.id), ['C']);
    const [id] = await s.paste();
    assert.equal(find(s, id).type, 'instance');
    assert.equal(find(s, id).componentId, 'C');
  });

  test('without a system clipboard the internal copy is used; cut removes', async () => {
    const s = make();
    s.select('X');
    s.cut();
    assert.equal(find(s, 'X'), null);
    const [id] = await s.paste();
    assert.deepEqual(box(s, id), { x: 500, y: 0, width: 80, height: 80, rotation: 0 });
  });
});

describe('operations', () => {
  test('duplicate: next to the original, a repeated duplicate repeats the offset, screens go to the right', () => {
    const s = make();
    s.select('R');
    const [c1] = s.duplicate();
    assert.equal(M.parentOf(s.doc, c1).id, 'F');
    assert.equal(M.indexOf(s.doc, c1), 1);
    assert.deepEqual([box(s, c1).x, box(s, c1).y], [20, 20]);
    s.apply(d => { M.findNode(d, c1).x = 60; });
    const [c2] = s.duplicate();
    assert.deepEqual([box(s, c2).x, box(s, c2).y], [110, 30]);
    s.select('F');
    const [f2] = s.duplicate();
    assert.equal(find(s, f2).x, 660, 'to the right, past the rectangle X');
    assert.equal(find(s, f2).y, 0);
  });

  test('remove: instances of a removed component become frames, links to removed screens go', () => {
    const s = make();
    s.apply(d => {
      const c = M.newNode('component', { id: 'C', x: 700, width: 40, height: 40 });
      c.children.push(M.newNode('rect', { width: 40, height: 40 }));
      const target = M.newNode('frame', { id: 'F2', x: 1000 });
      d.pages[0].children.push(c, M.newInstance(c, { id: 'I', y: 100 }), target);
      d.pages[0].startFrameId = 'F2';
      M.findNode(d, 'F').prototype.interactions.push(M.newInteraction({ targetId: 'F2' }), M.newInteraction({ action: 'back' }));
    });
    s.remove(['C']);
    assert.equal(find(s, 'I').type, 'frame');
    assert.equal(find(s, 'I').children.length, 1);
    s.remove(['F2']);
    assert.equal(s.page.startFrameId, null);
    assert.deepEqual(find(s, 'F').prototype.interactions.map(i => i.action), ['back']);
    assert.equal(s.remove(['I/x']), false, 'virtual ids are skipped');
  });

  test('group and ungroup keep everything where it is (in a rotated frame too)', () => {
    const s = make();
    s.apply(d => { M.findNode(d, 'F').rotation = 30; });
    const before = ['R', 'E'].map(id => M.absoluteCorners(s.doc, id));
    const g = s.group(['R', 'E']);
    assert.equal(find(s, g).type, 'group');
    assert.equal(find(s, g).name, 'Group 1');
    assert.equal(M.parentOf(s.doc, g).id, 'F');
    assert.deepEqual(s.selection, [g]);
    const same = () => ['R', 'E'].forEach((id, k) => M.absoluteCorners(s.doc, id).forEach((p, i) => { approx(p.x, before[k][i].x, 0.05); approx(p.y, before[k][i].y, 0.05); }));
    same();
    s.ungroup();
    assert.equal(find(s, g), null);
    assert.deepEqual(find(s, 'F').children.map(n => n.id), ['R', 'E']);
    assert.deepEqual(s.selection, ['R', 'E']);
    same();
  });

  test('frameSelection and createComponent', () => {
    const s = make();
    const f = s.frameSelection(['X']);
    assert.equal(find(s, f).name, 'Frame 1');
    assert.deepEqual([find(s, f).x, find(s, f).y, find(s, f).width, find(s, f).height], [500, 0, 80, 80]);
    assert.deepEqual(find(s, 'X').x, 0);
    assert.equal(s.createComponent(['F']), 'F');
    assert.equal(find(s, 'F').type, 'component');
    assert.ok(!('grid' in find(s, 'F')));
    const c = s.createComponent(['R', 'E']);
    assert.equal(find(s, c).type, 'component');
    assert.equal(find(s, c).name, 'Component 1');
    assert.deepEqual(find(s, c).fills, []);
    assert.deepEqual(find(s, c).children.map(n => n.id), ['R', 'E']);
  });

  test('detachInstance', () => {
    const s = make();
    s.apply(d => {
      const c = M.newNode('component', { id: 'C', x: 700 });
      c.children.push(M.newNode('text', { id: 'CT', characters: 'Hi' }));
      d.pages[0].children.push(c, M.newInstance(c, { id: 'I', y: 200, overrides: { CT: { characters: 'Yo' } } }));
    });
    s.select('I');
    assert.equal(s.detachInstance(), true);
    assert.equal(find(s, 'I').type, 'frame');
    assert.equal(find(s, 'I').children[0].characters, 'Yo');
  });

  test('auto layout from a frame with children, and around loose nodes', () => {
    const s = make();
    s.apply(d => {
      const g = M.newNode('frame', { id: 'G', x: 0, y: 400, width: 200, height: 100 });
      g.children.push(...[10, 60, 110].map((x, i) => M.newNode('rect', { id: `g${i}`, x, y: 20, width: 40, height: 20 })));
      d.pages[0].children.push(g, M.newNode('rect', { id: 'Y', x: 600, y: 0, width: 80, height: 80 }));
    });
    s.addAutoLayout(['G']);
    const g = find(s, 'G');
    assert.equal(g.layout.mode, 'horizontal');
    assert.equal(g.layout.gap, 10);
    assert.deepEqual(g.layout.padding, [20, 50, 60, 10]);
    assert.deepEqual([g.width, g.height], [200, 100]);
    assert.deepEqual(g.children.map(c => c.x), [10, 60, 110]);
    const id = s.addAutoLayout(['Y', 'X']);
    const w = find(s, id);
    assert.equal(w.layout.mode, 'horizontal');
    assert.deepEqual([w.x, w.y, w.width, w.height], [500, 0, 180, 80]);
    assert.deepEqual(w.children.map(c => [c.id, c.x]), [['X', 0], ['Y', 100]]);
  });

  test('align and distribute', () => {
    const s = make();
    s.align('left', ['R', 'E']);
    assert.equal(find(s, 'E').x, 10);
    s.align('right', ['R']);
    assert.equal(find(s, 'R').x, 350, 'one node aligns to its frame');
    s.align('middle', ['R', 'E']);
    assert.deepEqual([find(s, 'R').y, find(s, 'E').y], [50, 55], 'both centred on 75, the middle of 10…140');
    assert.equal(s.align('left', ['X']), false, 'a top-level node has nothing to align to');
    s.apply(d => {
      d.pages[0].children.push(...[0, 30, 100].map((x, i) => M.newNode('rect', { id: `d${i}`, x, y: 500, width: 20, height: 20 })));
    });
    s.distribute('horizontal', ['d2', 'd0', 'd1']);
    assert.equal(find(s, 'd1').x, 50);
  });

  test('align and distribute in a rotated parent follow its edges', () => {
    const doc = M.newDocument();
    const f = M.newNode('frame', { id: 'F', x: 0, y: 0, width: 200, height: 200, rotation: 45 });
    f.children.push(M.newNode('rect', { id: 'R', x: 80, y: 80, width: 40, height: 40 }));
    doc.pages[0].children.push(f);
    const s = make({ doc });
    s.select(['R']);
    s.align('left');
    assert.deepEqual([find(s, 'R').x, find(s, 'R').y], [0, 80]);
    s.align('bottom');
    assert.deepEqual([find(s, 'R').x, find(s, 'R').y], [0, 160]);
  });

  test('reorder', () => {
    const s = make();
    s.apply(d => { M.findNode(d, 'F').children.push(M.newNode('rect', { id: 'Q' })); });
    const order = () => find(s, 'F').children.map(n => n.id);
    s.reorder('R', 'front');
    assert.deepEqual(order(), ['E', 'Q', 'R']);
    s.reorder('R', 'back');
    assert.deepEqual(order(), ['R', 'E', 'Q']);
    s.reorder('R', 'forward');
    assert.deepEqual(order(), ['E', 'R', 'Q']);
    s.reorder(['Q'], 'backward');
    assert.deepEqual(order(), ['E', 'Q', 'R']);
  });

  test('move into another parent keeps the place on screen', () => {
    const s = make();
    s.apply(d => { const f = M.findNode(d, 'F'); f.x = 100; f.rotation = 10; });
    const before = M.absoluteCorners(s.doc, 'X');
    assert.equal(s.move(['X'], 'F'), true);
    assert.equal(M.parentOf(s.doc, 'X').id, 'F');
    M.absoluteCorners(s.doc, 'X').forEach((p, i) => { approx(p.x, before[i].x, 0.05); approx(p.y, before[i].y, 0.05); });
    assert.equal(s.move(['F'], 'R'), false, 'a rectangle has no children');
    const g = s.group(['R']);
    assert.equal(s.move(['F'], g), false, 'never into itself');
    s.move(['E'], 'F', 0);
    assert.deepEqual(find(s, 'F').children.map(n => n.id), ['E', g, 'X']);
    s.move(['E'], 'F', 2);
    assert.deepEqual(find(s, 'F').children.map(n => n.id), [g, 'E', 'X'], 'the index counts the children as they are');
    const p2 = s.addPage();
    s.setPage('P1');
    s.select('E');
    s.move(['E'], p2);
    assert.equal(M.pageOf(s.doc, 'E').id, p2);
    assert.deepEqual(s.selection, []);
  });
});

describe('saving', () => {
  test('debounced PUT with the revision and the antiforgery token', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const fetch = fakeFetch({ status: 200, body: { revision: 4 } });
    const s = saving({ fetch });
    const states = [];
    s.on('save', e => states.push(e.state));
    s.apply(d => { M.findNode(d, 'X').x = 1; });
    assert.equal(s.saveState, 'dirty');
    t.mock.timers.tick(799);
    await flush();
    assert.equal(fetch.calls.length, 0);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(fetch.calls.length, 1);
    const call = fetch.calls[0];
    assert.equal(call.method, 'PUT');
    assert.equal(call.url, '/live/files/7');
    assert.equal(call.headers.RequestVerificationToken, 'tok');
    assert.equal(call.body.revision, 3);
    assert.deepEqual(call.body.doc, s.doc);
    assert.equal(call.body.force, undefined);
    assert.equal(s.saveState, 'saved');
    assert.equal(s.revision, 4);
    assert.equal(s.dirty, false);
    assert.deepEqual(states, ['dirty', 'saving', 'saved']);
    s.destroy();
  });

  test('changes while saving are saved afterwards; saveNow waits', async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    const fetch = fakeFetch(async () => { await gate; return { status: 200, body: { revision: 4 } }; }, { status: 200, body: { revision: 5 } });
    const s = saving({ fetch, debounce: 0 });
    s.apply(d => { M.findNode(d, 'X').x = 1; });
    const first = s.saveNow();
    await flush();
    s.apply(d => { M.findNode(d, 'X').x = 2; });
    release();
    assert.equal(await first, true);
    assert.equal(await s.saveNow(), true);
    assert.equal(fetch.calls.length, 2);
    assert.equal(fetch.calls[1].body.doc.pages[0].children[1].x, 2);
    assert.equal(fetch.calls[1].body.revision, 4);
    assert.equal(s.revision, 5);
    s.destroy();
  });

  test('a document the server changed is taken without an undo step', async () => {
    const fetch = fakeFetch(call => {
      const doc = structuredClone(call.body.doc);
      doc.pages[0].children[1].name = 'Normalized';
      return { status: 200, body: { revision: 4, doc } };
    });
    const s = saving({ fetch });
    const kinds = [];
    s.on('change', e => kinds.push(e.kind));
    s.apply(d => { M.findNode(d, 'X').x = 1; });
    await s.saveNow();
    assert.equal(find(s, 'X').name, 'Normalized');
    assert.deepEqual(kinds, ['apply', 'server']);
    assert.equal(s.saveState, 'saved');
    s.undo();
    assert.equal(find(s, 'X').x, 500);
    s.destroy();
  });

  test('a conflict: keep mine overwrites', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const storage = fakeStorage();
    const fetch = fakeFetch({ status: 409, body: { revision: 8 } });
    const s = saving({ fetch, storage });
    let conflict = null;
    s.on('conflict', e => { conflict = e; });
    s.apply(d => { M.findNode(d, 'X').x = 1; });
    t.mock.timers.tick(800);
    await flush();
    assert.equal(s.saveState, 'conflict');
    assert.equal(conflict.revision, 8);
    assert.equal(conflict.pending, false);
    assert.ok(storage.map.has('matfig:file:7'), 'kept on this device meanwhile');
    s.apply(d => { M.findNode(d, 'X').x = 2; });
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(fetch.calls.length, 1, 'no saving while the conflict is open');
    fetch.set({ status: 200, body: { revision: 9 } });
    assert.equal(await conflict.keepMine(), true);
    assert.equal(fetch.calls.at(-1).body.force, true);
    assert.equal(fetch.calls.at(-1).body.doc.pages[0].children[1].x, 2);
    assert.equal(s.saveState, 'saved');
    assert.equal(s.revision, 9);
    assert.ok(!storage.map.has('matfig:file:7'));
    s.destroy();
  });

  test('a conflict: load theirs replaces the document and the history', async () => {
    const theirs = sampleDoc();
    theirs.pages[0].name = 'Theirs';
    const fetch = fakeFetch({ status: 409, body: { revision: 12 } }, { status: 200, body: { revision: 12, doc: theirs, name: 'File' } });
    const s = saving({ fetch });
    s.apply(d => { M.findNode(d, 'X').x = 1; });
    assert.equal(await s.saveNow(), false);
    assert.equal(s.saveState, 'conflict');
    assert.equal(await s.loadTheirs(), true);
    assert.equal(fetch.calls[1].method, 'GET');
    assert.deepEqual(s.doc, M.ensureDocument(structuredClone(theirs)));
    assert.equal(s.canUndo, false);
    assert.equal(s.saveState, 'saved');
    assert.equal(s.revision, 12);
    assert.equal(s.dirty, false);
    s.destroy();
  });

  test('offline: kept in localStorage, tried again, cleared when saved', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const storage = fakeStorage();
    const fetch = fakeFetch(() => { throw new TypeError('Failed to fetch'); }, { status: 200, body: { revision: 4 } });
    const s = saving({ fetch, storage });
    const offline = [];
    s.on('offline', e => offline.push(e.offline));
    s.apply(d => { M.findNode(d, 'X').x = 1; });
    t.mock.timers.tick(800);
    await flush();
    assert.equal(s.saveState, 'offline');
    assert.deepEqual(offline, [true]);
    const kept = JSON.parse(storage.getItem('matfig:file:7'));
    assert.equal(kept.revision, 3);
    assert.equal(kept.doc.pages[0].children[1].x, 1);
    t.mock.timers.tick(2000);
    await flush();
    assert.equal(s.saveState, 'saved');
    assert.deepEqual(offline, [true, false]);
    assert.equal(storage.getItem('matfig:file:7'), null);
    s.destroy();
  });

  test('offline: the online event saves at once; server errors retry; 4xx is an error', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const target = new EventTarget();
    const fetch = fakeFetch({ status: 503, body: null }, { status: 200, body: { revision: 4 } });
    const s = saving({ fetch, target });
    s.apply(d => { M.findNode(d, 'X').x = 1; });
    t.mock.timers.tick(800);
    await flush();
    assert.equal(s.saveState, 'offline');
    target.dispatchEvent(new Event('online'));
    await flush();
    assert.equal(s.saveState, 'saved');
    fetch.set({ status: 413, body: { error: 'Too big' } });
    s.apply(d => { M.findNode(d, 'X').x = 2; });
    t.mock.timers.tick(800);
    await flush();
    assert.equal(s.saveState, 'error');
    assert.deepEqual(s.saveError, { status: 413, message: 'Too big' });
    s.destroy();
  });

  test('a copy kept offline is restored as an undo step and saved', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const storage = fakeStorage();
    const mine = sampleDoc();
    mine.pages[0].children[1].x = 42;
    storage.setItem('matfig:file:7', JSON.stringify({ doc: mine, revision: 3, at: 1 }));
    const fetch = fakeFetch({ status: 200, body: { revision: 4 } });
    const s = saving({ fetch, storage, restore: true });
    let restored = null;
    s.on('restored', e => { restored = e; });
    t.mock.timers.tick(1);
    assert.equal(find(s, 'X').x, 42);
    assert.deepEqual(restored, { at: 1 });
    assert.equal(s.undoLabel, 'Changes kept on this device');
    t.mock.timers.tick(800);
    await flush();
    assert.equal(fetch.calls.length, 1);
    assert.equal(s.saveState, 'saved');
    assert.equal(storage.getItem('matfig:file:7'), null);
    s.destroy();
  });

  test('a copy kept offline of an older revision is a conflict', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const storage = fakeStorage();
    const mine = sampleDoc();
    mine.pages[0].children[1].x = 42;
    storage.setItem('matfig:file:7', JSON.stringify({ doc: mine, revision: 2, at: 1 }));
    const fetch = fakeFetch({ status: 200, body: { revision: 4 } });
    const s = saving({ fetch, storage, restore: true });
    let conflict = null;
    s.on('conflict', e => { conflict = e; });
    t.mock.timers.tick(1);
    assert.equal(conflict.pending, true);
    assert.equal(s.saveState, 'conflict');
    assert.equal(find(s, 'X').x, 500);
    assert.equal(await conflict.keepMine(), true);
    assert.equal(find(s, 'X').x, 42);
    assert.equal(fetch.calls[0].body.force, true);
    assert.equal(s.saveState, 'saved');
    s.destroy();
  });

  test('a copy kept offline can be dropped', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const storage = fakeStorage();
    const mine = sampleDoc();
    mine.pages[0].children[1].x = 42;
    storage.setItem('matfig:file:7', JSON.stringify({ doc: mine, revision: 2, at: 1 }));
    const s = saving({ fetch: fakeFetch({ status: 200, body: { revision: 4 } }), storage, restore: true });
    t.mock.timers.tick(1);
    assert.equal(await s.loadTheirs(), true);
    assert.equal(storage.getItem('matfig:file:7'), null);
    assert.equal(s.saveState, 'saved');
    assert.equal(find(s, 'X').x, 500);
    s.destroy();
  });

  test('a copy kept offline dropped after edits on the page: the edits are saved', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const storage = fakeStorage();
    const mine = sampleDoc();
    mine.pages[0].children[1].x = 42;
    storage.setItem('matfig:file:7', JSON.stringify({ doc: mine, revision: 2, at: 1 }));
    const fetch = fakeFetch({ status: 200, body: { revision: 4 } });
    const s = saving({ fetch, storage, restore: true, debounce: 10 });
    t.mock.timers.tick(1);
    s.apply(d => { M.findNode(d, 'R').width = 77; });
    assert.equal(await s.loadTheirs(), true);
    assert.equal(s.saveState, 'dirty');
    t.mock.timers.tick(1);
    await flush();
    assert.equal(fetch.calls.length, 1);
    assert.equal(M.findNode(fetch.calls[0].body.doc, 'R').width, 77);
    assert.equal(s.saveState, 'saved');
    s.destroy();
  });

  test('a save during a drag sends the state before it; a cancelled drag never reaches the server', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const fetch = fakeFetch({ status: 200, body: { revision: 4, doc: null } });
    const s = saving({ fetch, debounce: 10 });
    s.apply(d => { M.findNode(d, 'R').width = 20; });
    s.begin('Move');
    s.preview(d => { M.findNode(d, 'R').x = 500; });
    t.mock.timers.tick(10);
    await flush();
    assert.equal(fetch.calls.length, 1);
    assert.equal(M.findNode(fetch.calls[0].body.doc, 'R').x, 10);
    assert.equal(M.findNode(fetch.calls[0].body.doc, 'R').width, 20);
    s.cancel();
    assert.equal(find(s, 'R').x, 10);
    assert.equal(s.dirty, false);
    s.destroy();
  });

  test('closing or hiding the page commits an open transaction (a text being typed) and keeps it', async () => {
    const target = new EventTarget();
    const documentTarget = new EventTarget();
    documentTarget.visibilityState = 'visible';
    const storage = fakeStorage();
    const fetch = fakeFetch({ status: 200, body: { revision: 4 } });
    const s = saving({ fetch, storage, target, documentTarget });
    s.begin('Text');
    s.preview(d => { M.findNode(d, 'R').name = 'Typed'; });
    const e = new Event('beforeunload', { cancelable: true });
    target.dispatchEvent(e);
    assert.equal(e.defaultPrevented, true);
    assert.equal(s.dragging, false);
    assert.equal(s.canUndo, true);
    assert.equal(M.findNode(JSON.parse(storage.getItem('matfig:file:7')).doc, 'R').name, 'Typed');
    s.begin('Text');
    s.preview(d => { M.findNode(d, 'R').name = 'Typed more'; });
    documentTarget.visibilityState = 'hidden';
    documentTarget.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assert.equal(s.dragging, false);
    assert.equal(M.findNode(fetch.calls.at(-1).body.doc, 'R').name, 'Typed more');
    s.destroy();
  });

  test('layers pasted from another file bring copies of their images; those that cannot be copied are left out', async () => {
    const clipboard = fakeClipboard();
    const doc = sampleDoc();
    M.findNode(doc, 'R').fills = [{ type: 'image', imageId: 11, scaleMode: 'fill', opacity: 1, visible: true }];
    M.findNode(doc, 'E').fills = [{ type: 'image', imageId: 12, scaleMode: 'fill', opacity: 1, visible: true }, M.solid('#ff0000')];
    const source = make({ doc, fileId: 5, clipboard });
    source.copy(['R', 'E']);
    const fetch = fakeFetch({ status: 200, body: { map: { 11: 91 } } });
    const s = saving({ fetch, clipboard });
    const notices = [];
    s.on('notice', n => notices.push(n));
    const ids = await s.paste();
    assert.equal(fetch.calls[0].url, '/live/files/7/images/import');
    assert.deepEqual(fetch.calls[0].body, { ids: [11, 12] });
    const [r, e] = ids.map(id => find(s, id));
    assert.equal(r.fills[0].imageId, 91);
    assert.deepEqual(e.fills.map(p => p.type), ['solid']);
    assert.deepEqual(notices, [{ kind: 'images-dropped', count: 1 }]);
    s.destroy();
  });

  test('nothing to save resolves at once', async () => {
    const fetch = fakeFetch({ status: 200, body: { revision: 4 } });
    const s = saving({ fetch });
    assert.equal(await s.saveNow(), true);
    assert.equal(fetch.calls.length, 0);
    s.destroy();
  });
});
