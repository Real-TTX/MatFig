// inspect.js: the red lines between two layers, a layer as CSS, a frame as HTML / React, design tokens and the highlighter.
// The monospace measurer of fixtures.mjs makes every character half the font size wide.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../src/MatFig/wwwroot/js/fig/model.js';
import * as L from '../../src/MatFig/wwwroot/js/fig/layout.js';
import * as I from '../../src/MatFig/wwwroot/js/fig/inspect.js';
import { loadTexts, monospace } from './fixtures.mjs';

loadTexts('en');
monospace();

const box = (x, y, width, height) => ({ x, y, width, height });
const byKey = list => list.map(m => `${m.axis}:${m.distance}`).sort();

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

describe('measure', () => {
  test('two boxes side by side: the gap between them, in the middle of their shared height', () => {
    const lines = I.measureBoxes(box(0, 0, 100, 50), box(130, 10, 40, 60));
    assert.equal(lines.length, 1);
    const [m] = lines;
    assert.equal(m.axis, 'x');
    assert.equal(m.distance, 30);
    assert.equal(m.kind, 'gap');
    assert.deepEqual(m.from, { x: 100, y: 30 });
    assert.deepEqual(m.to, { x: 130, y: 30 });
    assert.deepEqual(m.guides, []);
  });

  test('a box above another: the vertical gap in the middle of their shared width', () => {
    const [m] = I.measureBoxes(box(20, 200, 100, 50), box(0, 0, 60, 100));
    assert.equal(m.axis, 'y');
    assert.equal(m.distance, 100);
    assert.deepEqual(m.from, { x: 40, y: 100 });
    assert.deepEqual(m.to, { x: 40, y: 200 });
  });

  test('diagonally apart: both gaps from the middle of the selection, with guides along the other box', () => {
    const lines = I.measureBoxes(box(0, 0, 100, 100), box(150, 180, 50, 50));
    assert.deepEqual(byKey(lines), ['x:50', 'y:80']);
    const x = lines.find(l => l.axis === 'x');
    assert.deepEqual(x.from, { x: 100, y: 50 });
    assert.deepEqual(x.to, { x: 150, y: 50 });
    assert.deepEqual(x.guides, [{ from: { x: 150, y: 180 }, to: { x: 150, y: 50 } }]);
    const y = lines.find(l => l.axis === 'y');
    assert.deepEqual(y.from, { x: 50, y: 100 });
    assert.deepEqual(y.to, { x: 50, y: 180 });
    assert.deepEqual(y.guides, [{ from: { x: 150, y: 180 }, to: { x: 50, y: 180 } }]);
  });

  test('one inside the other: the four distances to the inner edges (either order)', () => {
    const inner = box(20, 30, 50, 40);
    const outer = box(0, 0, 200, 100);
    for (const lines of [I.measureBoxes(inner, outer), I.measureBoxes(outer, inner)]) {
      assert.deepEqual(byKey(lines), ['x:130', 'x:20', 'y:30', 'y:30']);
      assert.ok(lines.every(l => l.kind === 'inner'));
      const left = lines.find(l => l.axis === 'x' && l.distance === 20);
      assert.deepEqual(left.from, { x: 0, y: 50 });
      assert.deepEqual(left.to, { x: 20, y: 50 });
    }
  });

  test('a child touching its parent on two sides: only the distances that are not zero', () => {
    assert.deepEqual(byKey(I.measureBoxes(box(0, 0, 50, 50), box(0, 0, 100, 80))), ['x:50', 'y:30']);
  });

  test('overlapping boxes: the distances between their parallel edges, inside the shared area', () => {
    const lines = I.measureBoxes(box(0, 0, 100, 100), box(50, 60, 100, 100));
    assert.deepEqual(byKey(lines), ['x:50', 'x:50', 'y:60', 'y:60']);
    assert.ok(lines.every(l => l.kind === 'edge'));
    const x = lines.filter(l => l.axis === 'x');
    assert.ok(x.every(l => l.from.y === 80));
  });

  test('the same layer, a missing one or touching boxes give nothing', () => {
    assert.deepEqual(I.measureBoxes(box(0, 0, 10, 10), box(10, 0, 10, 10)), []);
    const doc = docWith(M.newNode('rect', { id: 'a' }));
    assert.deepEqual(I.measure(doc, 'a', 'a'), []);
    assert.deepEqual(I.measure(doc, 'a', 'nope'), []);
    assert.deepEqual(I.measure(doc, null, 'a'), []);
  });

  test('nested layers are measured in page coordinates', () => {
    const child = M.newNode('rect', { id: 'child', x: 16, y: 24, width: 100, height: 40 });
    const card = frame({ id: 'card', x: 100, y: 200, width: 300, height: 120 }, [child]);
    const other = M.newNode('rect', { id: 'other', x: 600, y: 210, width: 40, height: 40 });
    const doc = docWith(card, other);
    assert.deepEqual(byKey(I.measure(doc, 'child', 'card')), ['x:16', 'x:184', 'y:24', 'y:56']);
    const [gap] = I.measure(doc, 'child', 'other');
    assert.equal(gap.distance, 384);
    assert.deepEqual(gap.from, { x: 216, y: 237 });
  });

  test('instances: their virtual children can be measured', () => {
    const label = M.newNode('text', { id: 'label', characters: 'OK', x: 10, y: 8 });
    L.fitText(label);
    const component = M.newNode('component', { id: 'btn', x: 0, y: 0, width: 60, height: 40 });
    component.children.push(label);
    const instance = M.newInstance(component, { id: 'inst', x: 200, y: 100 });
    const doc = docWith(component, instance);
    const lines = I.measure(doc, 'inst/label', 'inst');
    assert.deepEqual(byKey(lines), ['x:10', 'x:34', 'y:12.8', 'y:8']);
  });
});

describe('nodeCss', () => {
  beforeEach(() => monospace());

  test('a rectangle: place, size, background, inside border, radius, shadows, blur, blend', () => {
    const rect = M.newNode('rect', {
      id: 'r', name: 'Card', x: 24, y: 40, width: 120, height: 80, cornerRadius: 12, opacity: 0.5, blendMode: 'multiply',
      fills: [M.solid('#ffffff')], strokes: [M.solid('#e3e1ea')], strokeWidth: 1, strokeAlign: 'inside',
      effects: [{ type: 'dropShadow', color: '#000000', opacity: 0.25, x: 0, y: 4, blur: 12, spread: 0, visible: true }, { type: 'layerBlur', blur: 8, visible: true }],
    });
    const doc = docWith(frame({ id: 'f', width: 400, height: 400 }, [rect]));
    const css = I.nodeCss(doc, 'r');
    assert.deepEqual(css, {
      position: 'absolute', left: '24px', top: '40px', width: '120px', height: '80px', opacity: '0.5', background: '#ffffff',
      border: '1px solid #e3e1ea', 'box-sizing': 'border-box', 'border-radius': '12px', 'box-shadow': '0 4px 12px 0 rgba(0, 0, 0, 0.25)',
      filter: 'blur(4px)', 'mix-blend-mode': 'multiply',
    });
    assert.deepEqual(Object.keys(css).slice(0, 4), ['position', 'left', 'top', 'width']);
  });

  test('outside and centre strokes become rings of box-shadow, dashed ones an outline; ellipses are round', () => {
    const outside = M.newNode('ellipse', { strokes: [M.solid('#ff0000')], strokeWidth: 2, strokeAlign: 'outside' });
    const center = M.newNode('rect', { strokes: [M.solid('#00ff00')], strokeWidth: 4, strokeAlign: 'center' });
    const dashed = M.newNode('rect', { strokes: [M.solid('#0000ff')], strokeWidth: 2, strokeAlign: 'center', strokeDash: [4, 2] });
    const doc = docWith(outside, center, dashed);
    const a = I.nodeCss(doc, outside);
    assert.equal(a['box-shadow'], '0 0 0 2px #ff0000');
    assert.equal(a['border-radius'], '50%');
    assert.equal(I.nodeCss(doc, center)['box-shadow'], 'inset 0 0 0 2px #00ff00, 0 0 0 2px #00ff00');
    const c = I.nodeCss(doc, dashed);
    assert.equal(c.outline, '2px dashed #0000ff');
    assert.equal(c['outline-offset'], '-1px');
  });

  test('gradients, several fills and corner radii of their own', () => {
    const rect = M.newNode('rect', {
      cornerRadius: [8, 8, 0, 0],
      fills: [M.solid('#000000', 0.5), { type: 'linear', angle: 90, stops: [{ pos: 0, color: '#ff0000', opacity: 1 }, { pos: 1, color: '#0000ff', opacity: 1 }], opacity: 1, visible: true }],
    });
    const css = I.nodeCss(docWith(rect), rect);
    assert.equal(css.background, 'linear-gradient(90deg, #ff0000 0%, #0000ff 100%), rgba(0, 0, 0, 0.5)');
    assert.equal(css['border-radius'], '8px 8px 0 0');
    assert.equal(css.position, undefined);
  });

  test('an auto layout frame is a flexbox; its children are flex items (fill, hug, stretch)', () => {
    const a = M.newNode('rect', { id: 'a', width: 40, height: 40 });
    const b = M.newNode('rect', { id: 'b', width: 40, height: 40, sizing: { horizontal: 'fill', vertical: 'fixed' } });
    const label = M.newNode('text', { id: 't', characters: 'Hi' });
    const row = frame({
      id: 'row', width: 300, height: 64, sizing: { horizontal: 'fixed', vertical: 'hug' },
      layout: { mode: 'horizontal', gap: 12, padding: [12, 16, 12, 16], align: 'space-between', crossAlign: 'stretch', wrap: false },
    }, [a, b, label]);
    const doc = docWith(row);
    L.layoutDeep(row, { doc });
    const css = I.nodeCss(doc, 'row');
    assert.equal(css.display, 'flex');
    assert.equal(css['flex-direction'], 'row');
    assert.equal(css['justify-content'], 'space-between');
    assert.equal(css['align-items'], 'stretch');
    assert.equal(css.gap, '12px');
    assert.equal(css.padding, '12px 16px');
    assert.equal(css['box-sizing'], 'border-box');
    assert.equal(css.width, '300px');
    assert.equal(css.height, undefined, 'a hugging height is left to the content');
    assert.equal(css.overflow, 'hidden');
    const ca = I.nodeCss(doc, 'a');
    assert.equal(ca.position, undefined);
    assert.equal(ca['flex-shrink'], '0');
    assert.equal(ca['align-self'], 'stretch');
    assert.equal(ca.width, '40px');
    assert.equal(ca.height, undefined);
    const cb = I.nodeCss(doc, 'b');
    assert.equal(cb.flex, '1 0 0');
    assert.equal(cb.width, undefined);
    const ct = I.nodeCss(doc, 't');
    assert.equal(ct['align-self'], 'flex-start', 'a hugging text keeps its height in a stretching row');
    assert.equal(ct.width, undefined);
    assert.equal(ct['white-space'], 'nowrap');
  });

  test('a text: colour and typography', () => {
    const text = M.newNode('text', {
      characters: 'Welcome\nback', autoResize: 'height', width: 200,
      fills: [M.solid('#17161c')],
      text: { fontFamily: 'Georgia', fontSize: 32, fontWeight: 700, lineHeight: 40, letterSpacing: -0.5, align: 'center', case: 'upper', decoration: 'underline', italic: true },
    });
    L.fitText(text);
    const css = I.nodeCss(docWith(text), text);
    assert.equal(css.color, '#17161c');
    assert.equal(css['font-family'], "Georgia, 'Times New Roman', Times, serif");
    assert.equal(css['font-size'], '32px');
    assert.equal(css['font-style'], 'italic');
    assert.equal(css['font-weight'], '700');
    assert.equal(css['line-height'], '40px');
    assert.equal(css['letter-spacing'], '-0.5px');
    assert.equal(css['text-align'], 'center');
    assert.equal(css['text-transform'], 'uppercase');
    assert.equal(css['text-decoration'], 'underline');
    assert.equal(css['white-space'], 'pre-wrap');
    assert.equal(css.width, '200px');
    assert.equal(css.height, undefined);
    assert.equal(css.background, undefined);
  });

  test('a text without a line height gets 1.2 × its size; a gradient text clips its background', () => {
    const text = M.newNode('text', {
      characters: 'Hi', text: { fontSize: 20 },
      fills: [{ type: 'linear', angle: 180, stops: [{ pos: 0, color: '#ff0000', opacity: 1 }, { pos: 1, color: '#0000ff', opacity: 1 }], opacity: 1, visible: true }],
    });
    const css = I.nodeCss(docWith(text), text);
    assert.equal(css['line-height'], '24px');
    assert.equal(css['background-clip'], 'text');
    assert.equal(css.color, 'transparent');
  });

  test('rem: lengths divided by the base, borders and shadows stay in px', () => {
    const rect = M.newNode('rect', { x: 16, y: 8, width: 320, height: 24, cornerRadius: 4, strokes: [M.solid('#000000')], strokeWidth: 1 });
    const doc = docWith(frame({ width: 400, height: 400 }, [rect]));
    const css = I.nodeCss(doc, rect, { unit: 'rem' });
    assert.equal(css.left, '1rem');
    assert.equal(css.top, '0.5rem');
    assert.equal(css.width, '20rem');
    assert.equal(css.height, '1.5rem');
    assert.equal(css['border-radius'], '0.25rem');
    assert.equal(css.border, '1px solid #000000');
  });

  test('rotation, a polygon clip path and a line', () => {
    const tri = M.newNode('polygon', { width: 100, height: 100, rotation: 45, sides: 3 });
    const ln = M.newNode('line', { width: 80, strokeWidth: 2 });
    const doc = docWith(tri, ln);
    const css = I.nodeCss(doc, tri);
    assert.equal(css.transform, 'rotate(45deg)');
    assert.match(css['clip-path'], /^polygon\(50% 0%, 100% 100%, 0% 100%\)$/);
    const l = I.nodeCss(doc, ln);
    assert.equal(l.height, '0');
    assert.equal(l['border-top'], '2px solid #000000');
    assert.equal(l.margin, '-1px 0', 'the stroke is centred on the line as in the design');
  });

  test('html mode: a container with positioned children is relative; a fixed text aligns vertically', () => {
    const child = M.newNode('rect', { x: 10, y: 10 });
    const f = frame({ id: 'f' }, [child]);
    const text = M.newNode('text', { characters: 'x', autoResize: 'none', width: 100, height: 60, verticalAlign: 'center' });
    const doc = docWith(f, text);
    assert.equal(I.nodeCss(doc, f, { mode: 'html' }).position, 'relative');
    assert.equal(I.nodeCss(doc, f).position, undefined);
    const tc = I.nodeCss(doc, text, { mode: 'html' });
    assert.equal(tc.display, 'flex');
    assert.equal(tc['justify-content'], 'center');
  });
});

describe('codeFor', () => {
  beforeEach(() => monospace());

  function screen() {
    const doc = M.newDocument();
    doc.styles.colors.push({ id: 'c1', name: 'Brand/Primary', paint: M.solid('#5b47e0') }, { id: 'c2', name: 'Brand/Primary', paint: M.solid('#8a6cff', 0.5) });
    doc.styles.texts.push({ id: 't1', name: 'Heading/H1', text: { ...M.DEFAULT_TEXT_STYLE, fontSize: 32, fontWeight: 700, lineHeight: 40, letterSpacing: -0.5 } });
    doc.styles.effects.push({ id: 'e1', name: 'Shadow/Card', effects: [{ type: 'dropShadow', color: '#000000', opacity: 0.1, x: 0, y: 4, blur: 16, spread: 0, visible: true }] });
    const title = M.newNode('text', { id: 'title', name: 'Title', characters: 'Welcome <back> & {hi}', x: 24, y: 80, text: { fontSize: 32, fontWeight: 700 } });
    L.fitText(title);
    const label = M.newNode('text', { id: 'label', name: 'Label', characters: 'Sign in', fills: [M.solid('#ffffff')] });
    L.fitText(label);
    const button = frame({
      id: 'button', name: 'Button', x: 24, y: 700, width: 345, height: 48, cornerRadius: 12, fills: [M.solid('#5b47e0')],
      layout: { mode: 'horizontal', gap: 8, padding: [14, 24, 14, 24], align: 'center', crossAlign: 'center', wrap: false },
    }, [label]);
    const star = M.newNode('star', { id: 'star', name: 'Star', x: 300, y: 20, width: 24, height: 24 });
    const photo = M.newNode('rect', { id: 'photo', name: 'Photo', x: 24, y: 160, width: 120, height: 120, cornerRadius: 60, fills: [{ type: 'image', imageId: 42, scaleMode: 'fill', opacity: 1, visible: true }] });
    const hidden = M.newNode('rect', { id: 'hidden', name: 'Hidden', visible: false });
    const login = frame({ id: 'login', name: 'Login screen', width: 393, height: 852 }, [title, button, star, photo, hidden]);
    L.layoutDeep(login, { doc });
    doc.pages[0].children.push(login);
    return doc;
  }

  test('css: the rule of one layer, named after it', () => {
    const doc = screen();
    const code = I.codeFor(doc, 'button', 'css');
    assert.match(code, /^\/\* Button \*\/\n\.button \{\n/);
    assert.match(code, /  display: flex;\n/);
    assert.match(code, /  border-radius: 12px;\n/);
    assert.equal(I.codeFor(doc, 'nope', 'css'), '');
  });

  test('html: semantic-ish elements, classes, a style block; hidden layers left out; text escaped; images by address; vectors inline', () => {
    const doc = screen();
    const html = I.codeFor(doc, 'login', 'html', { imageUrl: 'https://fig.example.com/s/abc/img/{id}' });
    assert.match(html, /^<!-- Login screen · 393 × 852 -->\n<style>\n/);
    assert.match(html, /:where\(\.login-screen, \.login-screen \*\) \{/);
    assert.match(html, /<main class="login-screen">/);
    assert.match(html, /<h1 class="title">Welcome &lt;back&gt; &amp; \{hi\}<\/h1>/);
    assert.match(html, /<button class="button" type="button">\n\s+<span class="label">Sign in<\/span>\n\s+<\/button>/);
    assert.match(html, /<img class="photo" src="https:\/\/fig\.example\.com\/s\/abc\/img\/42" alt="Photo">/);
    assert.match(html, /<svg class="star" aria-hidden="true" xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.doesNotMatch(html, /data-id=/);
    assert.doesNotMatch(html, / id="/, "ids of the render only where something points at them");
    assert.doesNotMatch(html, /class="hidden"/);
    assert.match(html, /\.login-screen \{\n  position: relative;\n  width: 393px;\n  height: 852px;/);
    assert.match(html, /\.button \{\n  position: absolute;\n  left: 24px;\n  top: 700px;\n  display: flex;/);
    assert.match(html, /\.photo \{[^}]*object-fit: cover;/);
    assert.match(html, /:where\(\.login-screen\) button \{/);
  });

  test('html: inside a button every element is a span (phrasing content), a plain one shown as a block', () => {
    const icon = frame({ id: 'icon', name: 'Icon', width: 16, height: 16, fills: [M.solid('#ffffff')] });
    const badge = frame({ id: 'badge', name: 'Badge section', x: 20, width: 20, height: 16, fills: [M.solid('#ff0000')] });
    const button = frame({ id: 'btn', name: 'Primary button', width: 120, height: 40 }, [icon, badge]);
    const doc = docWith(frame({ id: 'root', name: 'Screen', width: 400, height: 400 }, [button]));
    const html = I.codeFor(doc, 'root', 'html');
    assert.match(html, /<button class="primary-button" type="button">\n\s+<span class="icon"><\/span>\n\s+<span class="badge-section"><\/span>\n\s+<\/button>/);
    assert.doesNotMatch(html, /<(div|section)[^>]*>\s*<\/\1>\s*<\/button>/);
    assert.match(html, /\.icon \{[^}]*display: block;/);
  });

  test('html: instances show their component; names stay unique', () => {
    const label = M.newNode('text', { id: 'lbl', name: 'Label', characters: 'Go' });
    L.fitText(label);
    const component = M.newNode('component', { id: 'cmp', name: 'Chip', width: 60, height: 30 });
    component.children.push(label);
    const i1 = M.newInstance(component, { id: 'i1', x: 0, y: 0 });
    const i2 = M.newInstance(component, { id: 'i2', x: 0, y: 40 });
    i2.overrides = { lbl: { characters: 'Stop' } };
    const f = frame({ id: 'f', name: 'Chips', width: 100, height: 100 }, [i1, i2]);
    const doc = docWith(component, f);
    const html = I.codeFor(doc, 'f', 'html');
    assert.match(html, /<div class="chip">\n\s+<p class="label">Go<\/p>/);
    assert.match(html, /<div class="chip-2">\n\s+<p class="label-2">Stop<\/p>/);
  });

  test('jsx: a component with style objects, numbers for pixels, text that needs it in braces, inline SVG in JSX', () => {
    const doc = screen();
    const jsx = I.codeFor(doc, 'login', 'jsx');
    assert.match(jsx, /^export function LoginScreen\(\) \{\n  return \(\n    <main style=\{styles\.loginScreen\}>/);
    assert.match(jsx, /<h1 style=\{styles\.title\}>\{"Welcome <back> & \{hi\}"\}<\/h1>/);
    assert.match(jsx, /<button type="button" style=\{styles\.button\}>/);
    assert.match(jsx, /<span style=\{styles\.label\}>Sign in<\/span>/);
    assert.match(jsx, /const styles = \{\n  loginScreen: \{\n    position: 'relative',\n    width: 393,\n    height: 852,/);
    assert.match(jsx, /    lineHeight: '38.4px',/);
    assert.match(jsx, /    fontWeight: 700,/);
    assert.match(jsx, /  button: \{\n    border: 'none',\n    padding: '14px 24px',/);
    assert.match(jsx, /<svg className="star"[^>]* strokeWidth=|<svg className="star"/);
    assert.doesNotMatch(jsx, / class=/);
    assert.doesNotMatch(jsx, /stroke-width=|fill-opacity=/);
  });

  test('svgToJsx: camelCase attributes, class, style objects, braces in text', () => {
    const jsx = I.svgToJsx('<svg class="a" xmlns="http://www.w3.org/2000/svg"><g style="mix-blend-mode:multiply" fill-opacity="0.5"><text xml:space="preserve" font-size="12">{x}</text></g></svg>');
    assert.equal(jsx, '<svg className="a" xmlns="http://www.w3.org/2000/svg"><g style={{ mixBlendMode: \'multiply\' }} fillOpacity="0.5"><text xmlSpace="preserve" fontSize="12">&#123;x&#125;</text></g></svg>');
  });

  // The tokens are the same text as the files of the tab Export (Services/Designs/TokenExport.cs): these expectations follow that class.
  test('tokens as CSS custom properties with a class per text style; duplicate names stay apart', () => {
    const css = I.codeFor(screen(), null, 'tokens-css', { title: 'Orbit "app"' });
    const stack = M.fontStack('Inter');
    assert.equal(css, [
      '/* Design tokens of "Orbit \'app\'" – exported from MatFig */',
      ':root {',
      '  /* Colours */',
      '  --color-brand-primary: #5b47e0;',
      '  --color-brand-primary-2: rgba(138, 108, 255, 0.5);',
      '  /* Typography */',
      `  --font-heading-h1: 700 32px/40px ${stack};`,
      `  --font-heading-h1-family: ${stack};`,
      '  --font-heading-h1-size: 32px;',
      '  --font-heading-h1-weight: 700;',
      '  --font-heading-h1-line-height: 40px;',
      '  --font-heading-h1-letter-spacing: -0.5px;',
      '  /* Shadows */',
      '  --shadow-card: 0px 4px 16px 0px rgba(0, 0, 0, 0.1);',
      '}',
      '',
      '/* Text styles as classes */',
      '.text-heading-h1 {',
      '  font: var(--font-heading-h1);',
      '  letter-spacing: var(--font-heading-h1-letter-spacing);',
      '}',
      '',
    ].join('\n'));
    const rem = I.codeFor(screen(), null, 'tokens-css', { unit: 'rem' });
    assert.match(rem, /--font-heading-h1: 700 2rem\/2\.5rem /);
    assert.match(rem, /--font-heading-h1-size: 2rem;/);
    assert.match(rem, /--font-heading-h1-letter-spacing: -0\.0312rem;/);
  });

  test('tokens as W3C design tokens (JSON): #rrggbbaa colours, px dimensions, groups from the names', () => {
    const text = I.codeFor(screen(), null, 'tokens-json');
    assert.ok(text.endsWith('}\n'));
    assert.match(text, /^\{\n {2}"color": \{\n {4}"brand": \{\n {6}"primary": \{\n {8}"\$type": "color",\n {8}"\$value": "#5b47e0"\n/);
    const json = JSON.parse(text);
    assert.deepEqual(json.color.brand['primary-2'], { $type: 'color', $value: '#8a6cff80' });
    assert.deepEqual(json.typography.heading.h1, {
      $type: 'typography',
      $value: { fontFamily: 'Inter', fontSize: '32px', fontWeight: 700, lineHeight: 1.25, letterSpacing: '-0.5px' },
    });
    assert.deepEqual(json.shadow.card, {
      $type: 'shadow',
      $value: { color: '#0000001a', offsetX: '0px', offsetY: '4px', blur: '16px', spread: '0px', inset: false },
    });
  });

  test('tokens as a JS module', () => {
    const js = I.codeFor(screen(), null, 'tokens-js', { title: 'Orbit' });
    assert.match(js, /^\/\/ Design tokens of "Orbit" – exported from MatFig\nexport const tokens = \{\n {2}"color": \{\n {4}"brandPrimary": "#5b47e0",\n {4}"brandPrimary2": "rgba\(138, 108, 255, 0\.5\)"\n {2}\},/);
    assert.match(js, /"headingH1": \{\n {6}"fontFamily": "Inter, 'Segoe UI'[^"]*",\n {6}"fontSize": 32,\n {6}"fontWeight": 700,\n {6}"lineHeight": "40px",\n {6}"letterSpacing": -0\.5\n {4}\}/);
    assert.match(js, /"shadow": \{\n {4}"card": "0px 4px 16px 0px rgba\(0, 0, 0, 0\.1\)"\n {2}\}\n\};\n\nexport default tokens;\n$/);
  });

  test('tokens: gradients, blurs, groups of the same name and names that are numbers keep their order', () => {
    const doc = M.newDocument();
    doc.styles.colors.push(
      { id: 'g50', name: 'Gray/50', paint: M.solid('#fafafa') },
      { id: 'g100', name: 'Gray/100', paint: M.solid('#f0f0f0') },
      { id: 'grad', name: 'Brand/Sunrise', paint: { type: 'linear', angle: 90, stops: [{ pos: 1, color: '#0000ff', opacity: 1 }, { pos: 0, color: '#ff0000', opacity: 0.5 }], opacity: 1, visible: true } },
      { id: 'img', name: 'Photo', paint: { type: 'image', imageId: 3, scaleMode: 'fill', opacity: 1, visible: true } },
      { id: 'hid', name: 'Hidden', paint: { ...M.solid('#000000'), visible: false } },
    );
    doc.styles.effects.push({ id: 'glass', name: 'Glass', effects: [{ type: 'backgroundBlur', color: '#000000', opacity: 1, x: 0, y: 0, blur: 20, spread: 0, visible: true }] });
    doc.styles.texts.push({ id: 'body', name: 'Text/Body', text: { ...M.DEFAULT_TEXT_STYLE, fontSize: 16, lineHeight: null, case: 'upper', italic: true } });
    const css = I.codeFor(doc, null, 'tokens-css');
    assert.match(css, /--color-gray-50: #fafafa;\n {2}--color-gray-100: #f0f0f0;\n {2}--color-brand-sunrise: linear-gradient\(90deg, rgba\(255, 0, 0, 0\.5\) 0%, #0000ff 100%\);\n/);
    assert.doesNotMatch(css, /photo|hidden/);
    assert.match(css, /--font-text-body: italic 400 16px\/1\.2 /);
    assert.match(css, /--font-text-body-line-height: 1\.2;/);
    assert.match(css, /\.text-body \{\n {2}font: var\(--font-text-body\);\n {2}letter-spacing: var\(--font-text-body-letter-spacing\);\n {2}text-transform: uppercase;\n\}/);
    assert.match(css, / {2}\/\* Background blurs \*\/\n {2}--backdrop-blur-glass: blur\(10px\);/);
    // text styles whose names give one class ("Text/Body" and "Body" are both .text-body; "Text Body" also --font-text-body): every class
    // and every variable once, the first style keeps the plain names
    doc.styles.texts.push({ id: 'b2', name: 'Body', text: { ...M.DEFAULT_TEXT_STYLE, fontSize: 14 } });
    doc.styles.texts.push({ id: 'b3', name: 'Text Body', text: { ...M.DEFAULT_TEXT_STYLE, fontSize: 12 } });
    const twice = I.codeFor(doc, null, 'tokens-css');
    assert.match(twice, /\.text-body \{\n {2}font: var\(--font-text-body\);/);
    assert.match(twice, /\.text-body-2 \{\n {2}font: var\(--font-body\);/);
    assert.match(twice, /\.text-text-body \{\n {2}font: var\(--font-text-body-2\);/);
    const classes = [...twice.matchAll(/^\.([\w-]+) \{/gm)].map(m => m[1]);
    assert.equal(new Set(classes).size, classes.length, 'no class twice');
    const text = I.codeFor(doc, null, 'tokens-json');
    assert.ok(text.indexOf('"50"') < text.indexOf('"100"'), 'the order of the styles, not the order of numbers');
    const json = JSON.parse(text);
    assert.deepEqual(json.color.brand.sunrise.$value, [{ color: '#ff000080', position: 0 }, { color: '#0000ff', position: 1 }]);
    assert.equal(json.color.brand.sunrise.$type, 'gradient');
    assert.deepEqual(json.backdropBlur.glass, { $type: 'dimension', $value: '10px' });
    assert.deepEqual(json.typography.text.body.$value, { fontFamily: 'Inter', fontSize: '16px', fontWeight: 400, lineHeight: 1.2, letterSpacing: '0px' });
    assert.deepEqual(json.typography.text.body.$extensions, { 'de.matthix.matfig': { fontStyle: 'italic' } });
    const js = I.codeFor(doc, null, 'tokens-js');
    assert.match(js, /"gray50": "#fafafa",\n {4}"gray100": "#f0f0f0",/);
    assert.match(js, /"backdropBlur": \{\n {4}"glass": "blur\(10px\)"/);
    assert.match(js, /"fontStyle": "italic",\n {6}"textTransform": "uppercase"/);
  });

  test('tokens: a token never holds tokens, whichever of a name and its longer name comes first (DTCG)', () => {
    for (const order of [['p', 'd'], ['d', 'p']]) {
      const doc = M.newDocument();
      const styles = { p: { id: 'p', name: 'Brand/Primary', paint: M.solid('#8f3fbf') }, d: { id: 'd', name: 'Brand/Primary/Dark', paint: M.solid('#5f2f7f') } };
      doc.styles.colors.push(...order.map(k => styles[k]));
      const json = JSON.parse(I.codeFor(doc, null, 'tokens-json'));
      assert.deepEqual(json.color.brand.primary.default, { $type: 'color', $value: '#8f3fbf' }, order.join());
      assert.deepEqual(json.color.brand.primary.dark, { $type: 'color', $value: '#5f2f7f' }, order.join());
      assert.equal(json.color.brand.primary.$value, undefined);
    }
  });

  test('tokens: the line height of a text style is a ratio in JSON and keeps its unit in JS', () => {
    const doc = M.newDocument();
    doc.styles.texts.push({ id: 'b', name: 'Body', text: { ...M.DEFAULT_TEXT_STYLE, fontSize: 16, lineHeight: 24 } });
    assert.equal(JSON.parse(I.codeFor(doc, null, 'tokens-json')).typography.body.$value.lineHeight, 1.5);
    assert.match(I.codeFor(doc, null, 'tokens-js'), /"lineHeight": "24px"/);
    assert.match(I.codeFor(doc, null, 'tokens-js', { unit: 'rem' }), /"lineHeight": "1\.5rem"/);
  });

  test('tokens: a title cannot leave the comment of the exported code', () => {
    const doc = M.newDocument();
    doc.styles.colors.push({ id: 'a', name: 'A', paint: M.solid('#000000') });
    const title = 'Brand' + String.fromCharCode(0x2028) + "fetch('x')" + String.fromCharCode(13) + '*/ "y"';
    const js = I.codeFor(doc, null, 'tokens-js', { title });
    assert.equal(js.split(/[\n\r\u2028\u2029]/)[0], `// Design tokens of "Brand fetch('x') * / 'y'" – exported from MatFig`);
  });

  test('tokens: names as the export writes them', () => {
    assert.equal(I.tokenSegment('Primary Soft'), 'primary-soft');
    assert.equal(I.tokenSegment('Größe / Über'), 'grosse-uber');
    assert.deepEqual(I.tokenPath(' Brand / Primary // '), ['Brand', 'Primary']);
    assert.deepEqual(I.tokenPath(''), ['style']);
    assert.equal(I.tokenSlug(['Shadow', 'Card'], 'shadow'), 'card');
    assert.equal(I.tokenSlug(['Shadows', 'Card'], 'shadow'), 'card');
    assert.equal(I.tokenSlug(['Shadow'], 'shadow'), 'shadow');
    assert.equal(I.tokenSlug(['***'], 'color'), 'style');
  });

  test('without styles: the token files say so, the panel lists the colours and texts in use', () => {
    const doc = docWith(M.newNode('rect', { fills: [M.solid('#123456')] }), M.newNode('rect', { fills: [M.solid('#123456')] }), M.newNode('rect', { fills: [M.solid('#abcdef')] }), M.newNode('text', { characters: 'a' }));
    assert.equal(I.codeFor(doc, null, 'tokens-css', { title: 'Empty' }), '/* Design tokens of "Empty" – exported from MatFig */\n/* This file has no styles yet. */\n:root {}\n');
    assert.equal(I.codeFor(doc, null, 'tokens-json'), '{}\n');
    assert.equal(I.codeFor(doc, null, 'tokens-js', { title: 'Empty' }), '// Design tokens of "Empty" – exported from MatFig\nexport const tokens = {};\n\nexport default tokens;\n');
    const used = I.usedValues(doc);
    assert.deepEqual(used.colors.map(c => [c.paint.color, c.count]), [['#123456', 2], ['#abcdef', 1], ['#000000', 1]]);
    assert.equal(used.texts.length, 1);
  });
});

describe('highlight', () => {
  test('escapes the code and marks its parts', () => {
    const css = I.highlight('.a {\n  color: #fff;\n  width: 12px;\n}', 'css');
    assert.match(css, /<span class="mat-code__tag">\.a<\/span>/);
    assert.match(css, /<span class="mat-code__attr">color<\/span>/);
    assert.match(css, /<span class="mat-code__num">#fff<\/span>/);
    assert.match(css, /<span class="mat-code__num">12px<\/span>/);
    const html = I.highlight('<p class="x">a &lt; b</p><!-- c -->', 'html');
    assert.match(html, /<span class="mat-code__tag">p<\/span>/);
    assert.match(html, /<span class="mat-code__attr">class<\/span>/);
    assert.match(html, /<span class="mat-code__str">"x"<\/span>/);
    assert.match(html, /a &amp;lt; b/);
    assert.match(html, /<span class="mat-code__com">&lt;!-- c --&gt;<\/span>/);
    const json = I.highlight('{"a": 1, "b": "c", "d": true}', 'json');
    assert.match(json, /<span class="mat-code__attr">"a"<\/span>/);
    assert.match(json, /<span class="mat-code__str">"c"<\/span>/);
    assert.match(json, /<span class="mat-code__kw">true<\/span>/);
    const js = I.highlight("export const x = { a: 'b' };", 'js');
    assert.match(js, /<span class="mat-code__kw">export<\/span>/);
    assert.match(js, /<span class="mat-code__str">'b'<\/span>/);
  });

  test('every generated code survives the highlighter (no markup of the design gets through)', () => {
    const doc = M.newDocument();
    const t1 = M.newNode('text', { characters: '<script>alert(1)</script>' });
    L.fitText(t1);
    doc.pages[0].children.push(frame({ id: 'f', name: '<b>x</b>' }, [t1]));
    for (const lang of ['css', 'html', 'jsx']) {
      const out = I.highlight(I.codeFor(doc, 'f', lang), lang);
      assert.doesNotMatch(out, /<script>|<b>/, lang);
    }
  });
});

describe('names and colours', () => {
  test('slug, camel, pascal', () => {
    assert.equal(I.slug('Sign in / Primary'), 'sign-in-primary');
    assert.equal(I.slug('Über Größe'), 'uber-grosse');
    assert.equal(I.slug('1 Column'), 'layer-1-column');
    assert.equal(I.slug('***'), 'layer');
    assert.equal(I.camel('sign-in-primary'), 'signInPrimary');
    assert.equal(I.pascal('login screen'), 'LoginScreen');
    assert.equal(I.pascal(''), 'Frame');
  });

  test('formatColor', () => {
    assert.equal(I.formatColor('#5b47e0'), '#5B47E0');
    assert.equal(I.formatColor('#5b47e0', 0.5, 'rgb'), 'rgba(91, 71, 224, 0.5)');
    assert.equal(I.formatColor('#5b47e0', 1, 'rgb'), 'rgb(91, 71, 224)');
    assert.equal(I.formatColor('#ff0000', 1, 'hsl'), 'hsl(0, 100%, 50%)');
  });

  test('boxInFrame: positions relative to the top-level frame', () => {
    const inner = M.newNode('rect', { id: 'r', x: 5, y: 6 });
    const group = M.newNode('group', { id: 'g', x: 10, y: 20, width: 100, height: 100 });
    group.children.push(inner);
    const doc = docWith(frame({ id: 'f', x: 1000, y: 500 }, [group]));
    const b = I.boxInFrame(doc, 'r');
    assert.equal(b.x, 15);
    assert.equal(b.y, 26);
    assert.equal(b.frame.id, 'f');
  });
});
