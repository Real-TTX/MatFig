// Drawing helpers of the canvas overlay (docs/EDITOR.md "canvas.js"): SVG elements in screen pixels with presentation attributes and
// classes (the CSP forbids inline styles; colours come from canvas.css), labels on a pill, measuring lines with end ticks, cross marks.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An SVG element with attributes (null/undefined/false are left out), appended to `parent` when given. */
export function el(tag, attrs = {}, parent = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) { continue; }
    node.setAttribute(key, String(value));
  }
  if (parent) { parent.appendChild(node); }
  return node;
}

/** A number for an attribute (2 decimals). */
export const px = v => Math.round(v * 100) / 100;

// the labels: 11 px, as canvas.css draws them (.mf-ov-label text)
export const LABEL_FONT = "600 11px system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
export const TITLE_FONT = "500 11px system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
let measureCtx = null;
const widths = new Map();

/** The width of a text in a font (a canvas measures it; a rough estimate without one). */
export function textWidth(text, font = LABEL_FONT) {
  const key = `${font}\u0000${text}`;
  let w = widths.get(key);
  if (w !== undefined) { return w; }
  if (!measureCtx) {
    try { measureCtx = document.createElement('canvas').getContext('2d'); } catch { measureCtx = null; }
  }
  if (measureCtx) {
    measureCtx.font = font;
    w = measureCtx.measureText(text).width;
  } else {
    w = String(text).length * 6.2;
  }
  if (widths.size > 2000) { widths.clear(); }
  widths.set(key, w);
  return w;
}

/** A text cut with "…" to fit a width. */
export function fitText(text, maxWidth, font = TITLE_FONT) {
  const s = String(text ?? '');
  if (textWidth(s, font) <= maxWidth) { return s; }
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const m = Math.ceil((lo + hi) / 2);
    if (textWidth(`${s.slice(0, m)}…`, font) <= maxWidth) { lo = m; } else { hi = m - 1; }
  }
  return lo > 0 ? `${s.slice(0, lo)}…` : '';
}

/**
 * A label on a pill centred at (x, y) (screen pixels): `cls` adds a modifier ('mf-ov-label--size', '--guide', '--spacing' …).
 * `anchor` 'center' (default) or 'top' (the pill hangs below y). Returns the group.
 */
export function pill(parent, text, x, y, { cls = '', anchor = 'center' } = {}) {
  const w = Math.ceil(textWidth(text)) + 10;
  const h = 17;
  const left = Math.round(x - w / 2);
  const top = Math.round(anchor === 'top' ? y : y - h / 2);
  const g = el('g', { class: `mf-ov-label${cls ? ` ${cls}` : ''}` }, parent);
  el('rect', { x: left, y: top, width: w, height: h, rx: 4, ry: 4 }, g);
  const tx = el('text', { x: left + w / 2, y: top + 12.5, 'text-anchor': 'middle' }, g);
  tx.textContent = text;
  return g;
}

/** A measuring line between two screen points with small ticks at both ends and its label in the middle. */
export function measureLine(parent, a, b, text, { cls = 'mf-ov-measure', labelCls = '' } = {}) {
  const g = el('g', { class: cls }, parent);
  el('line', { x1: px(a.x), y1: px(a.y), x2: px(b.x), y2: px(b.y) }, g);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len >= 1) {
    const nx = -(b.y - a.y) / len * 3.5;
    const ny = (b.x - a.x) / len * 3.5;
    for (const p of [a, b]) { el('line', { x1: px(p.x - nx), y1: px(p.y - ny), x2: px(p.x + nx), y2: px(p.y + ny) }, g); }
  }
  if (text) {
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    // a label beside a short vertical line, on a long one in the middle
    const vertical = Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
    const w = textWidth(text) + 10;
    if (vertical && len < 22) { pill(g, text, m.x + w / 2 + 6, m.y, { cls: labelCls }); }
    else if (!vertical && len < w + 6) { pill(g, text, m.x, m.y + 14, { cls: labelCls }); }
    else { pill(g, text, m.x, m.y, { cls: labelCls }); }
  }
  return g;
}

/** A small "×" mark (alignment guides mark the points that line up). */
export function cross(parent, x, y, size = 3) {
  const d = `M${px(x - size)} ${px(y - size)}L${px(x + size)} ${px(y + size)}M${px(x - size)} ${px(y + size)}L${px(x + size)} ${px(y - size)}`;
  return el('path', { d, class: 'mf-ov-cross' }, parent);
}

/** A closed outline through screen points. */
export function polygon(parent, points, cls) {
  return el('polygon', { points: points.map(p => `${px(p.x)},${px(p.y)}`).join(' '), class: cls }, parent);
}
