// controls.js: what typed into a number field means (calculations, relative edits), numbers as shown, the colours of a document.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../src/MatFig/wwwroot/js/fig/model.js';
import { evalExpression, parseEdit, fmt, documentColours, MIXED, shortcutText } from '../../src/MatFig/wwwroot/js/fig/controls.js';
import { loadTexts } from './fixtures.mjs';

loadTexts('en');

describe('number fields', () => {
  test('calculations', () => {
    assert.equal(evalExpression('100/2'), 50);
    assert.equal(evalExpression('10 + 4 * 2'), 18);
    assert.equal(evalExpression('(10 + 4) * 2'), 28);
    assert.equal(evalExpression('-3 + 1'), -2);
    assert.equal(evalExpression('12,5'), 12.5);
    assert.equal(evalExpression('24px'), 24);
    assert.equal(evalExpression('90°'), 90);
    assert.equal(evalExpression('3 × 4'), 12);
    assert.equal(evalExpression('8 ÷ 2'), 4);
  });

  test('what is not a calculation', () => {
    assert.equal(evalExpression(''), null);
    assert.equal(evalExpression('abc'), null);
    assert.equal(evalExpression('1/0'), null);
    assert.equal(evalExpression('(1 + 2'), null);
    assert.equal(evalExpression(null), null);
  });

  test('edits apply to each value', () => {
    assert.equal(parseEdit('200')(5), 200);
    assert.equal(parseEdit('*2')(30), 60);
    assert.equal(parseEdit('/4')(200), 50);
    assert.equal(parseEdit('+=10')(5), 15);
    assert.equal(parseEdit('-=10')(5), -5);
    assert.equal(parseEdit('/0')(7), 7);
    assert.equal(parseEdit('nonsense'), null);
  });

  test('numbers as fields show them', () => {
    assert.equal(fmt(12.3456), '12.35');
    assert.equal(fmt(10), '10');
    assert.equal(fmt(1234.5, 1), '1234.5');
    assert.equal(fmt(MIXED), '');
    assert.equal(fmt('x'), '');
  });
});

describe('helpers', () => {
  test('the colours of a document: styles first, then by use', () => {
    const doc = M.newDocument();
    doc.styles.colors.push(M.newStyle('colors', 'Brand', M.solid('#8f3fbf')));
    const page = doc.pages[0];
    for (let i = 0; i < 3; i++) { page.children.push(M.newNode('rect', { fills: [M.solid('#ff0000')] })); }
    page.children.push(M.newNode('rect', { fills: [M.solid('#00ff00')], strokes: [M.solid('#00FF00')] }));
    const colours = documentColours(doc);
    assert.deepEqual(colours.slice(0, 3), ['#8f3fbf', '#ff0000', '#00ff00']);
  });

  test('shortcuts read as on this platform', () => {
    assert.equal(shortcutText('Mod+Shift+G'), 'Ctrl+Shift+G');
    assert.equal(shortcutText(''), '');
  });
});
