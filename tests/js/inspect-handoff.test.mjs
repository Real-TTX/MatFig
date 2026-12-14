// The rest of the client hand-off without a DOM: export.js (file names, export settings, raster limits, the ZIP), prototype.js (start
// frame, hotspots) and comments.js (initials, numbers, where a pin sits).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../src/MatFig/wwwroot/js/fig/model.js';
import * as X from '../../src/MatFig/wwwroot/js/fig/export.js';
import { hotspotsOf, startFrameOf } from '../../src/MatFig/wwwroot/js/fig/prototype.js';
import { initials, authorHue, pinPoint, numberThreads, frameAt } from '../../src/MatFig/wwwroot/js/fig/comments.js';
import { loadTexts, monospace } from './fixtures.mjs';

loadTexts('en');
monospace();

function frame(props = {}, children = []) {
  const f = M.newNode('frame', props);
  f.children.push(...children);
  return f;
}

describe('export', () => {
  test('file names: the scale only for raster pictures, a suffix, characters no file system takes', () => {
    assert.equal(X.exportFileName({ name: 'Login' }, { format: 'png', scale: 2 }), 'Login@2x.png');
    assert.equal(X.exportFileName({ name: 'Login' }, { format: 'png', scale: 1 }), 'Login.png');
    assert.equal(X.exportFileName({ name: 'Icon' }, { format: 'svg', scale: 3, suffix: '-dark' }), 'Icon-dark.svg');
    assert.equal(X.exportFileName({ name: 'a/b:c*?' }, { format: 'jpg', scale: 0.5 }), 'a-b-c-@0.5x.jpg');
    assert.equal(X.exportFileName({ id: 'n1', name: '' }, { format: 'webp' }), 'n1.png');
    assert.equal(X.safeFileName('  ..hidden  '), 'hidden');
    assert.equal(X.safeFileName(''), 'export');
  });

  test('export settings: the node\'s own (checked) or PNG 1× 2× 3×, SVG and JPG 2×', () => {
    assert.deepEqual(X.exportSettings({}).map(s => `${s.format}@${s.scale}`), ['png@1', 'png@2', 'png@3', 'svg@1', 'jpg@2']);
    const own = X.exportSettings({ exports: [{ format: 'svg', scale: 9, suffix: 'x' }, { format: 'gif', scale: 1 }] });
    assert.deepEqual(own, [{ format: 'svg', scale: 4, suffix: 'x' }]);
  });

  test('a raster export stays within what a canvas holds', () => {
    assert.equal(X.rasterScale(100, 100, 2), 2);
    assert.ok(Math.abs(X.rasterScale(10000, 100, 4) - 1.6384) < 1e-9, '16 384 px a side');
    const s = X.rasterScale(12000, 12000, 1);
    assert.ok(12000 * 12000 * s * s <= 100_000_001, 'at most 100 megapixels');
  });

  test('crc32 and a stored ZIP of several files', async () => {
    assert.equal(X.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
    const zip = await X.zipFiles([
      { name: 'a.png', bytes: new Uint8Array([1, 2, 3]) },
      { name: 'a.png', bytes: new Uint8Array([4]) },
      { name: 'Über.txt', blob: new Blob(['hi']) },
    ], { date: new Date(2026, 11, 13, 10, 30, 0) });
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const view = new DataView(bytes.buffer);
    assert.equal(view.getUint32(0, true), 0x04034b50, 'a local header first');
    const end = bytes.length - 22;
    assert.equal(view.getUint32(end, true), 0x06054b50, 'the end record last');
    assert.equal(view.getUint16(end + 10, true), 3, 'three entries');
    const text = new TextDecoder().decode(bytes);
    assert.ok(text.includes('a (2).png'), 'the second file of the same name is renamed');
    assert.ok(text.includes('Über.txt'), 'names in UTF-8');
    assert.equal(zip.type, 'application/zip');
  });
});

describe('prototype', () => {
  function prototypeDoc() {
    const button = M.newNode('rect', {
      id: 'go', name: 'Go', x: 10, y: 10, width: 100, height: 40,
      prototype: { interactions: [M.newInteraction({ trigger: 'click', action: 'navigate', targetId: 'b', transition: 'slideLeft' })] },
    });
    const broken = M.newNode('rect', {
      id: 'broken', prototype: { interactions: [M.newInteraction({ trigger: 'click', action: 'navigate', targetId: 'nowhere' }), M.newInteraction({ trigger: 'click', action: 'url', url: 'javascript:alert(1)' })] },
    });
    const link = M.newNode('rect', { id: 'link', prototype: { interactions: [M.newInteraction({ trigger: 'hover', action: 'url', url: 'https://example.com' })] } });
    const hidden = M.newNode('rect', { id: 'hid', visible: false, prototype: { interactions: [M.newInteraction({ trigger: 'click', action: 'back' })] } });
    const a = frame({ id: 'a', name: 'A', width: 393, height: 852 }, [button, broken, link, hidden]);
    const b = frame({ id: 'b', name: 'B', x: 500, width: 393, height: 852, prototype: { interactions: [M.newInteraction({ trigger: 'afterDelay', delay: 800, action: 'back' })] } });
    const doc = M.newDocument();
    doc.pages[0].children.push(a, b);
    return doc;
  }

  test('hotspots: visible layers with interactions that can run (a frame to go to, an allowed address)', () => {
    const doc = prototypeDoc();
    const spots = hotspotsOf(doc, M.findNode(doc, 'a'));
    assert.deepEqual(spots.map(s => s.node.id), ['go', 'link']);
    assert.equal(spots[0].interactions[0].targetId, 'b');
    assert.deepEqual(hotspotsOf(doc, M.findNode(doc, 'b')).map(s => s.node.id), ['b'], 'the frame itself (after a delay)');
  });

  test('the start frame: the page\'s own, else its first visible frame, else none', () => {
    const doc = prototypeDoc();
    const page = doc.pages[0];
    assert.equal(startFrameOf(doc, page), 'a');
    page.startFrameId = 'b';
    assert.equal(startFrameOf(doc, page), 'b');
    page.startFrameId = 'gone';
    M.findNode(doc, 'a').visible = false;
    assert.equal(startFrameOf(doc, page), 'b');
    assert.equal(startFrameOf(doc, M.newPage('Empty')), null);
  });
});

describe('comments', () => {
  test('initials and a stable colour per author', () => {
    assert.equal(initials('Ada Lovelace'), 'AL');
    assert.equal(initials('  clara  '), 'C');
    assert.equal(initials('Émile Zola Jr'), 'ÉZ');
    assert.equal(initials(''), '?');
    assert.equal(initials('Clara (Lumio Bank)'), 'CL');
    assert.equal(initials('(team)'), 'T');
    assert.equal(authorHue('Clara'), authorHue('Clara'));
    assert.ok(authorHue('Clara') >= 0 && authorHue('Clara') < 360);
  });

  test('a pin sits on its frame (also after the frame moved), or on the page', () => {
    const f = frame({ id: 'f', x: 1000, y: 200, width: 300, height: 600 });
    const doc = M.newDocument();
    doc.pages[0].children.push(f);
    const pageId = doc.pages[0].id;
    assert.deepEqual(pinPoint(doc, { pageId, nodeId: 'f', x: 20, y: 30 }), { x: 1020, y: 230 });
    f.x = 0;
    assert.deepEqual(pinPoint(doc, { pageId, nodeId: 'f', x: 20, y: 30 }), { x: 20, y: 230 });
    assert.deepEqual(pinPoint(doc, { pageId, nodeId: 'gone', x: 5, y: 6 }), { x: 5, y: 6 });
    assert.equal(pinPoint(doc, { pageId: 'nope', x: 1, y: 1 }), null);
  });

  test('threads are numbered by age; the top-most frame under a point takes a new one', () => {
    const numbers = numberThreads([{ id: 9 }, { id: 3 }, { id: 5 }]);
    assert.deepEqual([...numbers], [[3, 1], [5, 2], [9, 3]]);
    const page = M.newPage('P');
    page.children.push(frame({ id: 'low', width: 200, height: 200 }), frame({ id: 'high', x: 100, y: 100, width: 200, height: 200 }), frame({ id: 'off', x: 150, y: 150, width: 10, height: 10, visible: false }));
    assert.equal(frameAt(page, 150, 150)?.id, 'high');
    assert.equal(frameAt(page, 50, 50)?.id, 'low');
    assert.equal(frameAt(page, 900, 900), null);
  });
});
