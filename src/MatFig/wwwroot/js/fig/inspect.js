// The hand-off (docs/EDITOR.md "inspect.js"): measuring between two layers (the red lines of the Inspect panels of design tools), a
// layer as CSS, a frame as HTML or a React component, the styles of a file as design tokens (CSS custom properties, W3C design tokens
// JSON, a JS module), a small syntax highlighter, and the Inspect panel the editor and the viewer show.
//
// The pure part (measure, nodeCss, codeFor, tokensFor, highlight) works without a DOM (node tests); the panel needs a browser.
// Lengths are px, or rem (base 16) on request; colours #rrggbb or rgba(); fonts are the system stacks of model.js.
import * as M from './model.js';
import * as L from './layout.js';
import { svgString, exportBounds, renderSvg } from './render.js';
import { t, formatNumber } from './texts.js';

// ---- numbers and units -------------------------------------------------------------------------------------------------------------

const num = (v, digits = 2) => String(M.round(Number(v) || 0, digits));

/** A length in the unit of the options: "12px" / "0.75rem" ("0" for nothing). */
function lengthFn(opts = {}) {
  const rem = opts.unit === 'rem';
  const base = Number(opts.base) > 0 ? Number(opts.base) : 16;
  return v => {
    const n = Number(v) || 0;
    if (Math.abs(n) < 0.005) { return '0'; }
    return rem ? `${num(n / base, 4)}rem` : `${num(n)}px`;
  };
}

const px = v => (Math.abs(Number(v) || 0) < 0.005 ? '0' : `${num(v)}px`);

/** A number as the panel shows it: up to two decimals, in the language of the page. */
const shown = (v, digits = 2) => formatNumber(M.round(Number(v) || 0, digits), digits);

// ---- measuring ---------------------------------------------------------------------------------------------------------------------

const edges = b => ({ l: b.x, t: b.y, r: b.x + b.width, b: b.y + b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2 });
const EPS = 0.005;
const contains = (o, i) => i.l >= o.l - EPS && i.t >= o.t - EPS && i.r <= o.r + EPS && i.b <= o.b + EPS;

function line(axis, a, b, fixed, kind, guides = []) {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const from = axis === 'x' ? { x: lo, y: fixed } : { x: fixed, y: lo };
  const to = axis === 'x' ? { x: hi, y: fixed } : { x: fixed, y: hi };
  return { axis, from, to, distance: M.round(hi - lo, 2), kind, guides };
}

/**
 * The distances between two boxes in page coordinates (see measure): one inside the other → the four distances from the inner box to
 * the inner edges of the outer one; overlapping → the distances between their parallel edges; apart → the gap on each axis (with
 * dashed guides along the edge of `b` when the boxes do not face each other). Distances of 0 are left out.
 */
export function measureBoxes(boxA, boxB) {
  if (!boxA || !boxB) { return []; }
  const a = edges(boxA);
  const b = edges(boxB);
  const out = [];
  const push = item => { if (item.distance > EPS) { out.push(item); } };
  const aInB = contains(b, a);
  const bInA = contains(a, b);
  if (aInB || bInA) {
    const inner = aInB ? a : b;
    const outer = aInB ? b : a;
    push(line('x', outer.l, inner.l, inner.cy, 'inner'));
    push(line('x', inner.r, outer.r, inner.cy, 'inner'));
    push(line('y', outer.t, inner.t, inner.cx, 'inner'));
    push(line('y', inner.b, outer.b, inner.cx, 'inner'));
    return out;
  }
  const overlapX = Math.min(a.r, b.r) - Math.max(a.l, b.l);
  const overlapY = Math.min(a.b, b.b) - Math.max(a.t, b.t);
  if (overlapX > EPS && overlapY > EPS) {
    // overlapping: the parallel edges, inside the shared area
    const y = (Math.max(a.t, b.t) + Math.min(a.b, b.b)) / 2;
    const x = (Math.max(a.l, b.l) + Math.min(a.r, b.r)) / 2;
    push(line('x', a.l, b.l, y, 'edge'));
    push(line('x', a.r, b.r, y, 'edge'));
    push(line('y', a.t, b.t, x, 'edge'));
    push(line('y', a.b, b.b, x, 'edge'));
    return out;
  }
  // apart: the gaps
  const gapX = b.l >= a.r - EPS ? [a.r, b.l] : a.l >= b.r - EPS ? [b.r, a.l] : null;
  const gapY = b.t >= a.b - EPS ? [a.b, b.t] : a.t >= b.b - EPS ? [b.b, a.t] : null;
  if (gapX) {
    if (overlapY > EPS) {
      push(line('x', gapX[0], gapX[1], (Math.max(a.t, b.t) + Math.min(a.b, b.b)) / 2, 'gap'));
    } else {
      // from the middle of a to the line of b's near edge; a guide runs along that edge
      const edgeX = gapX[0] === a.r ? b.l : b.r;
      const guideFrom = a.cy < b.t ? b.t : b.b;
      push(line('x', gapX[0] === a.r ? a.r : a.l, edgeX, a.cy, 'gap', [{ from: { x: edgeX, y: guideFrom }, to: { x: edgeX, y: a.cy } }]));
    }
  }
  if (gapY) {
    if (overlapX > EPS) {
      push(line('y', gapY[0], gapY[1], (Math.max(a.l, b.l) + Math.min(a.r, b.r)) / 2, 'gap'));
    } else {
      const edgeY = gapY[0] === a.b ? b.t : b.b;
      const guideFrom = a.cx < b.l ? b.l : b.r;
      push(line('y', gapY[0] === a.b ? a.b : a.t, edgeY, a.cx, 'gap', [{ from: { x: guideFrom, y: edgeY }, to: { x: a.cx, y: edgeY } }]));
    }
  }
  return out;
}

/**
 * The red lines between two layers (ids, virtual ids of instance children too): [{ axis: 'x' | 'y', from: { x, y }, to: { x, y },
 * distance, kind: 'inner' | 'edge' | 'gap', guides: [{ from, to }] }] in page coordinates, `from` always the smaller end. [] when one
 * of them is missing or both are the same layer. `a` is the selection, `b` the layer under the pointer.
 */
export function measure(doc, aId, bId) {
  if (aId == null || bId == null || aId === bId) { return []; }
  const a = M.absoluteBox(doc, aId);
  const b = M.absoluteBox(doc, bId);
  if (!a || !b) { return []; }
  return measureBoxes(a, b);
}

// ---- the tree, seen from the hand-off ----------------------------------------------------------------------------------------------

/** The auto layout a node lays out its children with (an instance: its component's), or null. */
export function autoLayoutOf(doc, node) {
  if (!node) { return null; }
  if (M.isAutoLayout(node)) { return node.layout; }
  if (node.type === 'instance') {
    const component = node.componentId ? M.findNode(doc, node.componentId) : null;
    return M.isAutoLayout(component) ? component.layout : null;
  }
  return null;
}

/** The children a node shows (an instance: the resolved children of its component). */
export function childrenOf(doc, node) {
  if (!node) { return []; }
  if (node.type === 'instance') { return L.resolveInstanceTree(doc, node).children; }
  return Array.isArray(node.children) ? node.children : [];
}

/** The top-level frame a node is in (itself when it is one), or null. */
export function frameOf(doc, id) {
  const path = M.pathTo(doc, id);
  return path.length >= 2 && path[1].type === 'frame' ? path[1] : null;
}

/** The position of a node relative to the top-level frame it is in (else to the page): { x, y, width, height, frame }. */
export function boxInFrame(doc, id) {
  const box = M.absoluteBox(doc, id);
  if (!box) { return null; }
  const frame = frameOf(doc, id);
  if (!frame || frame.id === id) { return { x: frame ? 0 : box.x, y: frame ? 0 : box.y, width: box.width, height: box.height, frame }; }
  const f = M.absoluteBox(doc, frame.id);
  return { x: M.round(box.x - f.x, 2), y: M.round(box.y - f.y, 2), width: box.width, height: box.height, frame };
}

const VECTOR_TYPES = new Set(['polygon', 'star', 'path']);
const isVector = node => VECTOR_TYPES.has(node?.type) || (node?.type === 'line' && ((node.startCap && node.startCap !== 'none') || (node.endCap && node.endCap !== 'none')));

/** The single image fill of a shape that becomes an <img> in HTML (null otherwise). */
function imageFillOf(node) {
  if (node?.type !== 'rect' && node?.type !== 'ellipse') { return null; }
  const fills = M.visiblePaints(node.fills);
  if (fills.length !== 1 || fills[0].type !== 'image' || fills[0].imageId == null || fills[0].scaleMode === 'tile') { return null; }
  return fills[0];
}

// ---- a node as CSS -----------------------------------------------------------------------------------------------------------------

const JUSTIFY = { start: 'flex-start', center: 'center', end: 'flex-end', 'space-between': 'space-between' };
const ALIGN_ITEMS = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch' };

function paddingCss(padding, len) {
  const [t1, r, b, l] = L.paddingOf({ padding });
  if (t1 === r && r === b && b === l) { return t1 ? len(t1) : null; }
  if (t1 === b && r === l) { return `${len(t1)} ${len(r)}`; }
  return `${len(t1)} ${len(r)} ${len(b)} ${len(l)}`;
}

function radiusCss(node, len) {
  if (node.type === 'ellipse') { return '50%'; }
  if (!M.canHaveRadius(node)) { return null; }
  const raw = node.cornerRadius;
  if (Array.isArray(raw)) {
    const r = [0, 1, 2, 3].map(i => Math.max(0, Number(raw[i]) || 0));
    if (!r.some(v => v > 0)) { return null; }
    if (r.every(v => v === r[0])) { return len(r[0]); }
    return r.map(len).join(' ');
  }
  const v = Math.max(0, Number(raw) || 0);
  return v > 0 ? len(v) : null;
}

/** A colour of a paint for a border, a text or a shadow (gradients: their first stop). */
const solidCss = paint => (paint.type === 'solid' ? M.rgba(paint.color, paint.opacity ?? 1) : M.paintSwatch(paint));

function shadowCss(e, inset = false) {
  const color = M.rgba(e.color ?? '#000000', e.opacity ?? 0.25);
  return `${inset ? 'inset ' : ''}${px(e.x)} ${px(e.y)} ${px(e.blur)} ${px(e.spread)} ${color}`;
}

/** The clip path of a polygon or a star as a CSS polygon() in percent (null when it is none of them). */
function clipPathCss(node) {
  const w = Number(node.width) || 0;
  const h = Number(node.height) || 0;
  if (!w || !h) { return null; }
  let points = null;
  if (node.type === 'polygon') { points = M.polygonPoints(w, h, node.sides); }
  else if (node.type === 'star') { points = M.starPoints(w, h, node.points, node.innerRatio); }
  if (points) { return `polygon(${points.map(p => `${num((p.x / w) * 100)}% ${num((p.y / h) * 100)}%`).join(', ')})`; }
  if (node.type === 'path') {
    const d = M.nodePathData(node);
    return d ? `path('${d}')` : null;
  }
  return null;
}

/**
 * A layer as CSS properties { 'width': '120px', … } in a useful order: its place (absolute in a parent without auto layout, a flex item
 * in one with), its own flexbox (auto layout: direction, wrap, justify-content, align-items, gap, padding), its size (hug leaves a
 * dimension out, fill becomes flex/stretch), rotation, clipping, opacity, background (every fill, gradients, images), border (inside
 * strokes; outside/centre strokes as box-shadow rings, dashed ones as outline), radius, shadows, blurs, blend mode and the typography of
 * a text. `nodeOrId`: a node or an id (virtual ids too). Options: unit ('px' | 'rem'), base (16), imageUrl (function or template),
 * parent (the parent node; default: its parent in the document; null = a root), mode ('inspect' | 'html': html adds what a page needs
 * to look like the design, e.g. `position: relative` for containers with positioned children, vertical alignment of fixed texts).
 */
export function nodeCss(doc, nodeOrId, opts = {}) {
  const node = typeof nodeOrId === 'object' && nodeOrId ? nodeOrId : M.findNode(doc, nodeOrId);
  if (!node || !node.type) { return {}; }
  const len = lengthFn(opts);
  const css = {};
  const parent = opts.parent !== undefined ? opts.parent : M.parentOf(doc, node.id);
  const parentNode = parent?.type ? parent : null;
  const parentLayout = parentNode ? autoLayoutOf(doc, parentNode) : null;
  const layout = node.type === 'text' ? null : autoLayoutOf(doc, node);
  const isText = node.type === 'text';
  const html = opts.mode === 'html';
  const sizing = isText ? M.textSizing(node) : (node.sizing ?? {});
  const hugs = axis => sizing[axis] === 'hug' && (isText || !!layout);
  const hasChildren = node.type !== 'text' && childrenOf(doc, node).some(c => c?.visible !== false);

  // place
  if (parentNode && !parentLayout) {
    css.position = 'absolute';
    css.left = len(node.x);
    css.top = len(node.y);
  } else if (html && hasChildren && !layout) {
    css.position = 'relative';
  }

  // own auto layout
  if (layout) {
    css.display = 'flex';
    css['flex-direction'] = layout.mode === 'horizontal' ? 'row' : 'column';
    if (layout.wrap) { css['flex-wrap'] = 'wrap'; }
    css['justify-content'] = JUSTIFY[layout.align] ?? 'flex-start';
    css['align-items'] = ALIGN_ITEMS[layout.crossAlign] ?? 'flex-start';
    if (layout.wrap && layout.crossAlign !== 'stretch') { css['align-content'] = 'flex-start'; }
    const gap = Number(layout.gap) || 0;
    if (gap) { css.gap = len(gap); }
    const padding = paddingCss(layout.padding, len);
    if (padding) { css.padding = padding; }
  } else if (isText && html && (node.autoResize ?? 'none') === 'none' && node.verticalAlign && node.verticalAlign !== 'top') {
    css.display = 'flex';
    css['flex-direction'] = 'column';
    css['justify-content'] = node.verticalAlign === 'center' ? 'center' : 'flex-end';
  }

  // size
  let width = !hugs('horizontal');
  let height = !hugs('vertical');
  if (parentLayout) {
    const main = parentLayout.mode === 'horizontal' ? 'horizontal' : 'vertical';
    const cross = main === 'horizontal' ? 'vertical' : 'horizontal';
    const mainKey = main === 'horizontal' ? 'width' : 'height';
    if (sizing[main] === 'fill') {
      css.flex = '1 0 0';
      if (mainKey === 'width') { width = false; } else { height = false; }
    } else {
      css['flex-shrink'] = '0';
    }
    const stretch = sizing[cross] === 'fill' || (parentLayout.crossAlign === 'stretch' && sizing[cross] !== 'hug');
    if (stretch) {
      css['align-self'] = 'stretch';
      if (mainKey === 'width') { height = false; } else { width = false; }
    } else if (parentLayout.crossAlign === 'stretch') {
      css['align-self'] = 'flex-start';
    }
  }
  if (width) { css.width = len(node.width); }
  if (node.type === 'line') {
    css.height = '0';
  } else if (height) {
    css.height = len(node.height);
  }
  if (css.padding) { css['box-sizing'] = 'border-box'; }

  const rot = Number(node.rotation) || 0;
  if (rot) { css.transform = `rotate(${num(rot)}deg)`; }
  if (hasChildren && (node.clipContent ?? node.type === 'frame') && node.type !== 'group') { css.overflow = 'hidden'; }
  const opacity = Number(node.opacity ?? 1);
  if (opacity < 1) { css.opacity = num(M.clamp(opacity, 0, 1), 3); }

  const fills = M.visiblePaints(node.fills);
  const strokes = M.visiblePaints(node.strokes);
  const sw = Math.max(0, Number(node.strokeWidth) || 0);
  const effects = M.visibleEffects(node.effects);
  const shadows = [];

  if (isText) {
    textCssInto(css, node, fills, len, opts);
    if (strokes.length && sw > 0) { css['-webkit-text-stroke'] = `${px(sw)} ${solidCss(strokes[strokes.length - 1])}`; }
    const drops = effects.filter(e => e.type === 'dropShadow').reverse();
    if (drops.length) { css['text-shadow'] = drops.map(e => `${px(e.x)} ${px(e.y)} ${px(e.blur)} ${M.rgba(e.color ?? '#000000', e.opacity ?? 0.25)}`).join(', '); }
  } else if (node.type !== 'group') {
    if (fills.length && node.type !== 'line') {
      const background = M.paintsCss(node.fills, { imageUrl: opts.imageUrl ?? null });
      if (background) { css.background = background; }
    }
    if (VECTOR_TYPES.has(node.type) && css.background && !(strokes.length && sw > 0)) {
      const clip = clipPathCss(node);
      if (clip) { css['clip-path'] = clip; }
    }
    if (strokes.length && sw > 0) {
      const top = strokes[strokes.length - 1];
      const dashed = Array.isArray(node.strokeDash) && node.strokeDash.some(v => Number(v) > 0);
      const style = dashed ? 'dashed' : 'solid';
      const gradient = top.type === 'linear' || top.type === 'radial';
      const color = solidCss(top);
      const align = M.isOpenShape(node) ? 'center' : (node.strokeAlign ?? 'inside');
      if (node.type === 'line') {
        // the design centres the stroke on the line (y − sw/2 … y + sw/2) and turns it around (width/2, y): the border moves up half its
        // width, and the box takes no height in a flow (as the line in the design)
        css['border-top'] = `${px(sw)} ${style} ${color}`;
        css.margin = `${px(-sw / 2)} 0`;
      } else if (align === 'inside' || gradient) {
        css.border = `${px(sw)} ${style} ${gradient ? 'transparent' : color}`;
        if (gradient) { css['border-image'] = `${M.paintCss(top)} 1`; }
        css['box-sizing'] = 'border-box';
      } else if (dashed) {
        css.outline = `${px(sw)} ${style} ${color}`;
        if (align === 'center') { css['outline-offset'] = px(-sw / 2); }
      } else if (align === 'outside') {
        shadows.push(`0 0 0 ${px(sw)} ${color}`);
      } else {
        shadows.push(`inset 0 0 0 ${px(sw / 2)} ${color}`, `0 0 0 ${px(sw / 2)} ${color}`);
      }
    }
    const radius = radiusCss(node, len);
    if (radius) { css['border-radius'] = radius; }
    for (const e of [...effects].reverse()) {
      if (e.type === 'dropShadow') { shadows.push(shadowCss(e)); }
      else if (e.type === 'innerShadow') { shadows.push(shadowCss(e, true)); }
    }
  }
  if (shadows.length) { css['box-shadow'] = shadows.join(', '); }
  const blur = effects.find(e => e.type === 'layerBlur' && Number(e.blur) > 0);
  if (blur) { css.filter = `blur(${px(Number(blur.blur) / 2)})`; }
  const backdrop = effects.find(e => e.type === 'backgroundBlur' && Number(e.blur) > 0);
  if (backdrop) {
    css['backdrop-filter'] = `blur(${px(Number(backdrop.blur) / 2)})`;
    css['-webkit-backdrop-filter'] = css['backdrop-filter'];
  }
  if (node.blendMode && node.blendMode !== 'normal' && M.BLEND_MODES.includes(node.blendMode)) { css['mix-blend-mode'] = node.blendMode; }
  return css;
}

function textCssInto(css, node, fills, len) {
  const s = M.textStyleOf(node);
  const top = fills[fills.length - 1];
  if (top) {
    if (fills.length === 1 && top.type === 'solid') {
      css.color = M.rgba(top.color, top.opacity ?? 1);
    } else {
      css.background = M.paintsCss(fills);
      css['-webkit-background-clip'] = 'text';
      css['background-clip'] = 'text';
      css.color = 'transparent';
    }
  }
  css['font-family'] = M.fontStack(s.fontFamily);
  css['font-size'] = len(s.fontSize);
  if (s.italic) { css['font-style'] = 'italic'; }
  css['font-weight'] = String(M.clamp(Math.round((Number(s.fontWeight) || 400) / 100) * 100, 100, 900));
  css['line-height'] = len(M.lineHeightPx(s));
  if (Number(s.letterSpacing)) { css['letter-spacing'] = len(s.letterSpacing); }
  if (s.align && s.align !== 'left') { css['text-align'] = s.align; }
  if (s.case === 'upper') { css['text-transform'] = 'uppercase'; }
  else if (s.case === 'lower') { css['text-transform'] = 'lowercase'; }
  else if (s.case === 'title') { css['text-transform'] = 'capitalize'; }
  if (s.decoration === 'underline') { css['text-decoration'] = 'underline'; }
  else if (s.decoration === 'strike') { css['text-decoration'] = 'line-through'; }
  const multiline = /\n/.test(node.characters ?? '');
  if (L.textMode(node) === 'width') { css['white-space'] = multiline ? 'pre' : 'nowrap'; }
  else if (multiline) { css['white-space'] = 'pre-wrap'; }
}

/** CSS properties as the lines of a rule body ("  width: 120px;"). */
export function cssDeclarations(css, indent = '  ') {
  return Object.entries(css).map(([k, v]) => `${indent}${k}: ${v};`).join('\n');
}

// ---- names for classes, components and tokens -------------------------------------------------------------------------------------

/** "Sign in / Primary" → "sign-in-primary" (a CSS class or a token name; never empty, never starting with a digit). */
export function slug(name, fallback = 'layer') {
  const s = String(name ?? '').replace(/ß/g, 'ss').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  if (!s) { return fallback; }
  return /^[0-9]/.test(s) ? `${fallback}-${s}` : s;
}

/** "sign-in-primary" → "signInPrimary". */
export const camel = s => s.replace(/-([a-z0-9])/g, (m, c) => c.toUpperCase());

/** "login screen" → "LoginScreen" (a React component name). */
export function pascal(name, fallback = 'Frame') {
  const c = camel(slug(name, fallback.toLowerCase()));
  return c.charAt(0).toUpperCase() + c.slice(1);
}

function uniqueName(used, base) {
  let name = base;
  for (let i = 2; used.has(name); i++) { name = `${base}-${i}`; }
  used.add(name);
  return name;
}

// ---- a frame as an element tree ----------------------------------------------------------------------------------------------------

const HEADING_SIZES = [[32, 'h1'], [24, 'h2'], [20, 'h3']];

function tagOf(node, inButton, isRoot) {
  const name = String(node.name ?? '').toLowerCase();
  if (node.type === 'text') {
    if (inButton) { return 'span'; }
    const size = Number(M.textStyleOf(node).fontSize) || 16;
    const heading = HEADING_SIZES.find(([min]) => size >= min);
    return heading ? heading[1] : 'p';
  }
  if (imageFillOf(node)) { return 'img'; }
  // a button holds phrasing content only: every element inside it is a span (its CSS makes it a block or a flex box)
  if (inButton) { return 'span'; }
  if (/\b(button|btn|cta)\b/.test(name) && node.type !== 'line') { return 'button'; }
  if (/\b(nav|navigation|tab ?bar|tabbar|menu ?bar)\b/.test(name)) { return 'nav'; }
  if (/\bheader\b/.test(name)) { return 'header'; }
  if (/\bfooter\b/.test(name)) { return 'footer'; }
  if (isRoot && node.type === 'frame') { return 'main'; }
  if (/\b(section|card)\b/.test(name)) { return 'section'; }
  return 'div';
}

/**
 * The element tree of a node for the HTML and JSX code: { tag, name (class), css, text?, src?, alt?, svg?, children }. Hidden layers are
 * left out, instances show their component's resolved children, vectors (polygons, stars, paths, lines with ends) become inline SVG.
 */
function elementTree(doc, rootId, opts) {
  const root = M.findNode(doc, rootId);
  if (!root || !root.type) { return null; }
  const used = new Set();
  const visit = (node, parent, inButton, isRoot) => {
    if (!node || node.visible === false) { return null; }
    const name = uniqueName(used, slug(node.name, node.type));
    const base = { ...opts, mode: 'html', parent: isRoot ? null : parent };
    if (isVector(node)) {
      const bounds = exportBounds(doc, node.id);
      const len = lengthFn(opts);
      const css = {};
      const parentLayout = !isRoot && parent ? autoLayoutOf(doc, parent) : null;
      if (!isRoot && !parentLayout) { css.position = 'absolute'; css.left = len(bounds.x); css.top = len(bounds.y); }
      if (parentLayout) { css['flex-shrink'] = '0'; }
      css.width = len(bounds.width);
      css.height = len(bounds.height);
      css.display = 'block';
      css.overflow = 'visible';
      const raw = svgString(doc, node.id, { imageUrl: opts.imageUrl, background: false });
      // the ids of the render stay only where the markup points at them (gradients, filters, clips); the rest is noise in the code
      const referenced = new Set([...raw.matchAll(/#([A-Za-z0-9_.:-]+)/g)].map(m => m[1]));
      const svg = raw
        .replace(/ data-(?:id|type|virtual)="[^"]*"/g, '')
        .replace(/ id="([^"]*)"/g, (m, id) => (referenced.has(id) ? m : ''))
        .replace(/^<svg /, `<svg class="${name}" aria-hidden="true" `);
      return { tag: 'svg', name, css, svg, children: [] };
    }
    const css = nodeCss(doc, node, base);
    const tag = tagOf(node, inButton, isRoot);
    const item = { tag, name, css, children: [] };
    if (node.type === 'text') {
      item.text = String(node.characters ?? '');
      if (tag === 'p' || /^h\d$/.test(tag)) { item.resetMargin = true; }
      return item;
    }
    if (tag === 'img') {
      const fill = imageFillOf(node);
      delete css.background;
      css['object-fit'] = fill.scaleMode === 'fit' ? 'contain' : fill.scaleMode === 'stretch' ? 'fill' : 'cover';
      if (Number(fill.opacity ?? 1) < 1) { css.opacity = num(Number(css.opacity ?? 1) * Number(fill.opacity), 3); }
      css.display = 'block';
      item.src = M.imageHref(opts.imageUrl ?? '/img/{id}', fill.imageId);
      item.alt = String(node.name ?? '');
      return item;
    }
    if (inButton && !css.display) { css.display = 'block'; }
    if (tag === 'button') { item.button = true; }
    for (const child of childrenOf(doc, node)) {
      const c = visit(child, node, inButton || tag === 'button', false);
      if (c) { item.children.push(c); }
    }
    return item;
  };
  return visit(root, M.parentOf(doc, root.id), false, true);
}

const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = s => escapeHtml(s).replace(/"/g, '&quot;');

function htmlOf(doc, nodeId, opts) {
  const tree = elementTree(doc, nodeId, opts);
  if (!tree) { return ''; }
  const node = M.findNode(doc, nodeId);
  const rules = [];
  const root = tree.name;
  rules.push(`:where(.${root}, .${root} *) {\n  box-sizing: border-box;\n  margin: 0;\n}`);
  const hasButton = (function find(item) { return item.button || item.children.some(find); }(tree));
  if (hasButton) {
    rules.push(`:where(.${root}) button {\n  border: 0;\n  padding: 0;\n  background: none;\n  font: inherit;\n  color: inherit;\n  text-align: inherit;\n  cursor: pointer;\n}`);
  }
  const collect = item => {
    if (Object.keys(item.css).length) { rules.push(`.${item.name} {\n${cssDeclarations(item.css)}\n}`); }
    item.children.forEach(collect);
  };
  collect(tree);
  const out = [];
  const write = (item, depth) => {
    const pad = '  '.repeat(depth);
    if (item.svg) { out.push(pad + item.svg); return; }
    const attrs = ` class="${item.name}"${item.button ? ' type="button"' : ''}`;
    if (item.tag === 'img') { out.push(`${pad}<img${attrs} src="${escapeAttr(item.src)}" alt="${escapeAttr(item.alt)}">`); return; }
    if (item.text !== undefined) { out.push(`${pad}<${item.tag}${attrs}>${escapeHtml(item.text)}</${item.tag}>`); return; }
    if (!item.children.length) { out.push(`${pad}<${item.tag}${attrs}></${item.tag}>`); return; }
    out.push(`${pad}<${item.tag}${attrs}>`);
    for (const child of item.children) { write(child, depth + 1); }
    out.push(`${pad}</${item.tag}>`);
  };
  write(tree, 0);
  const title = `<!-- ${String(node?.name ?? '').replace(/--/g, '–')} · ${num(node?.width)} × ${num(node?.height)} -->`;
  return `${title}\n<style>\n${rules.join('\n\n')}\n</style>\n\n${out.join('\n')}\n`;
}

// ---- JSX ---------------------------------------------------------------------------------------------------------------------------

const UNITLESS = new Set(['opacity', 'fontWeight', 'flexShrink', 'flexGrow', 'zIndex']);

function jsValue(key, value) {
  const v = String(value);
  if (/^-?\d+(\.\d+)?px$/.test(v) && key !== 'lineHeight') { return v.slice(0, -2); }
  if (v === '0' && key !== 'lineHeight') { return '0'; }
  if (/^-?\d+(\.\d+)?$/.test(v) && UNITLESS.has(key)) { return v; }
  return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

const jsKey = prop => (prop.startsWith('-webkit-') ? `Webkit${camel(prop.slice(8)).replace(/^./, c => c.toUpperCase())}` : camel(prop));

function jsxText(text) {
  if (/^[^{}<>&\n"'`]*$/.test(text) && text === text.trim() && text.length) { return text; }
  return `{${JSON.stringify(text)}}`;
}

function jsxAttr(value) {
  return /^[^"&{}<>\\]*$/.test(value) ? `"${value}"` : `{${JSON.stringify(value)}}`;
}

/** SVG markup as JSX: attribute names in camelCase, class → className, style strings → objects, braces in text as entities. */
export function svgToJsx(markup) {
  return markup.split(/(<[^>]+>)/).map(part => {
    if (!part.startsWith('<')) { return part.replace(/\{/g, '&#123;').replace(/\}/g, '&#125;'); }
    return part.replace(/\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g, (m, name, value) => {
      if (name === 'class') { return ` className="${value}"`; }
      if (name === 'style') {
        const entries = value.split(';').map(s => s.trim()).filter(Boolean).map(s => {
          const at = s.indexOf(':');
          const key = jsKey(s.slice(0, at).trim());
          return `${key}: ${jsValue(key, s.slice(at + 1).trim())}`;
        });
        return ` style={{ ${entries.join(', ')} }}`;
      }
      if (name.startsWith('data-') || name.startsWith('aria-')) { return m; }
      if (name === 'xml:space') { return ` xmlSpace="${value}"`; }
      if (name === 'xmlns') { return m; }
      return ` ${camel(name.replace(/:/g, '-'))}="${value}"`;
    });
  }).join('');
}

function jsxOf(doc, nodeId, opts) {
  const tree = elementTree(doc, nodeId, opts);
  if (!tree) { return ''; }
  const node = M.findNode(doc, nodeId);
  const component = pascal(node?.name, 'Frame');
  const styles = [];
  const keys = new Map();
  const usedKeys = new Set();
  const styleKey = item => {
    if (keys.has(item)) { return keys.get(item); }
    let key = camel(item.name).replace(/[^A-Za-z0-9_$]/g, '');
    if (!/^[A-Za-z_$]/.test(key)) { key = `layer${key}`; }
    const base = key;
    for (let i = 2; usedKeys.has(key); i++) { key = `${base}${i}`; }
    usedKeys.add(key);
    keys.set(item, key);
    return key;
  };
  const collect = item => {
    if (!item.svg) {
      const css = { ...item.css };
      let entries = Object.entries(css);
      if (item.resetMargin) { entries = [['margin', '0'], ...entries]; }
      if (item.button) {
        // the reset of a button first; the node's own values replace it
        const merged = new Map([['border', 'none'], ['padding', '0'], ['background', 'none'], ['font', 'inherit'], ['color', 'inherit'], ['text-align', 'inherit'], ['cursor', 'pointer']]);
        for (const [k, v] of entries) { merged.set(k, v); }
        entries = [...merged];
      }
      if (entries.length) {
        const key = styleKey(item);
        styles.push(`  ${key}: {\n${entries.map(([k, v]) => `    ${jsKey(k)}: ${jsValue(jsKey(k), v)},`).join('\n')}\n  },`);
      }
    }
    item.children.forEach(collect);
  };
  collect(tree);
  const out = [];
  const write = (item, depth) => {
    const pad = '  '.repeat(depth);
    if (item.svg) {
      const svg = svgToJsx(item.svg);
      out.push(pad + svg);
      return;
    }
    const style = keys.has(item) ? ` style={styles.${keys.get(item)}}` : '';
    const type = item.button ? ' type="button"' : '';
    if (item.tag === 'img') { out.push(`${pad}<img src=${jsxAttr(item.src)} alt=${jsxAttr(item.alt)}${style} />`); return; }
    if (item.text !== undefined) { out.push(`${pad}<${item.tag}${type}${style}>${jsxText(item.text)}</${item.tag}>`); return; }
    if (!item.children.length) { out.push(`${pad}<${item.tag}${type}${style} />`); return; }
    out.push(`${pad}<${item.tag}${type}${style}>`);
    for (const child of item.children) { write(child, depth + 1); }
    out.push(`${pad}</${item.tag}>`);
  };
  write(tree, 2);
  return `export function ${component}() {\n  return (\n${out.join('\n')}\n  );\n}\n\nconst styles = {\n${styles.join('\n')}\n};\n`;
}

// ---- design tokens -----------------------------------------------------------------------------------------------------------------
// The same files as the tab Export of a file (Services/Designs/TokenExport.cs, docs/SERVER.md "TokenExport"): a style name is a path
// ("Brand/Primary Soft" → --color-brand-primary-soft, color.brand.primary-soft, tokens.color.brandPrimarySoft); colours as model.js writes
// them, fonts as its system stacks. With `unit: 'rem'` the sizes of the text styles are rem (the rest stays as the file has it).

const TOKEN_GROUPS = Object.freeze({ color: 'color', typography: 'typography', shadow: 'shadow', blur: 'blur', backdrop: 'backdropBlur' });
const TOKEN_CSS_PREFIX = Object.freeze({ color: 'color', typography: 'font', shadow: 'shadow', blur: 'blur', backdrop: 'backdrop-blur' });
const TOKEN_CSS_TITLE = Object.freeze({ color: 'Colours', typography: 'Typography', shadow: 'Shadows', blur: 'Layer blurs', backdrop: 'Background blurs' });

const jsonNum = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const jsonStr = v => (typeof v === 'string' ? v : '');
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** A number as the token files write it: at most three decimals, no trailing zeros ("0.5", "16"). */
function f3(value) {
  const n = Math.round((Number(value) || 0) * 1000) / 1000;
  return String(n === 0 ? 0 : n);
}

/** Rounding half to even (as .NET's Math.Round): 4.5 → 4, 5.5 → 6. */
function roundEven(value) {
  const r = Math.round(value);
  return Math.abs(value % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** One part of a style name: lower-case ASCII letters and digits joined by dashes ("Größe" → "grosse"). */
export function tokenSegment(part) {
  let out = '';
  for (const ch of String(part ?? '').replace(/ß/g, 'ss').normalize('NFD').toLowerCase()) {
    if (/\p{Mn}/u.test(ch)) { continue; }
    if (/[a-z0-9]/.test(ch)) { out += ch; } else if (out && !out.endsWith('-')) { out += '-'; }
  }
  return out.replace(/^-+|-+$/g, '');
}

/** A style name as its path: "Brand/Primary Soft" → ["Brand", "Primary Soft"] (["style"] for none). */
export function tokenPath(name) {
  const parts = String(name ?? '').split('/').map(p => p.trim()).filter(Boolean);
  return parts.length ? parts : ['style'];
}

/** A path as a CSS name: "brand-primary-soft"; a first part that repeats the prefix is left out ("Shadow/Card" → "card"). */
export function tokenSlug(path, prefix) {
  const parts = path.map(tokenSegment).filter(Boolean);
  if (parts.length > 1 && (parts[0] === prefix || parts[0] === `${prefix}s`)) { parts.shift(); }
  return parts.join('-') || 'style';
}

/** A path as a JavaScript key: "brandPrimarySoft" (a leading digit gets an underscore). */
function tokenCamel(path, group) {
  const words = tokenSlug(path, group).split('-').filter(Boolean);
  const key = words.map((w, i) => (i ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join('') || 'style';
  return /^[0-9]/.test(key) ? `_${key}` : key;
}

function tokenFontStack(family) {
  const name = (String(family ?? '').trim() ? String(family) : 'Inter').replace(/['"\\;<>]/g, '');
  return name ? M.fontStack(name) : "'', system-ui, sans-serif";
}

const tokenWeight = style => M.clamp(roundEven((jsonNum(style?.fontWeight) ?? 400) / 100) * 100, 100, 900);
const tokenLineHeight = style => (jsonNum(style?.lineHeight) > 0 ? `${f3(style.lineHeight)}px` : '1.2');
const tokenCase = style => ({ upper: 'uppercase', lower: 'lowercase', title: 'capitalize' }[style?.case] ?? null);
const tokenDecoration = style => ({ underline: 'underline', strike: 'line-through' }[style?.decoration] ?? null);

function tokenFont(style) {
  const italic = style?.italic === true ? 'italic ' : '';
  return `${italic}${tokenWeight(style)} ${f3(jsonNum(style?.fontSize) ?? 16)}px/${tokenLineHeight(style)} ${tokenFontStack(style?.fontFamily)}`;
}

function tokenShadow(e) {
  const inset = e.type === 'innerShadow' ? 'inset ' : '';
  return `${inset}${f3(jsonNum(e.x) ?? 0)}px ${f3(jsonNum(e.y) ?? 0)}px ${f3(jsonNum(e.blur) ?? 0)}px ${f3(jsonNum(e.spread) ?? 0)}px ${M.rgba(jsonStr(e.color), jsonNum(e.opacity) ?? 0.25)}`;
}

/** A colour with an opacity as "#rrggbb" or "#rrggbbaa" (the JSON tokens). */
function hex8(hex, opacity) {
  const base = M.rgba(hex, 1);
  const a = roundEven(M.clamp(Number(opacity), 0, 1) * 255);
  return a >= 255 ? base : `${base}${a.toString(16).padStart(2, '0')}`;
}

/**
 * The styles of a document as tokens, in the order of the styles panel (colours, texts, effects): [{ kind: 'color' | 'typography' |
 * 'shadow' | 'blur' | 'backdrop', name, path, css, source }]. Image paints and hidden paints give no token.
 */
export function styleTokens(doc) {
  const list = [];
  const styles = isObject(doc?.styles) ? doc.styles : {};
  const each = kind => (Array.isArray(styles[kind]) ? styles[kind].filter(isObject) : []);
  for (const s of each('colors')) {
    const paint = isObject(s.paint) && s.paint.type !== 'image' ? s.paint : null;
    const css = paint ? M.paintCss(paint) : null;
    if (css) { list.push({ kind: 'color', name: jsonStr(s.name), path: tokenPath(jsonStr(s.name)), css, source: s }); }
  }
  for (const s of each('texts')) {
    list.push({ kind: 'typography', name: jsonStr(s.name), path: tokenPath(jsonStr(s.name)), css: tokenFont(isObject(s.text) ? s.text : null), source: s });
  }
  for (const s of each('effects')) {
    const effects = (Array.isArray(s.effects) ? s.effects : []).filter(e => isObject(e) && e.visible !== false);
    const shadows = effects.filter(e => e.type === 'dropShadow' || e.type === 'innerShadow');
    const entry = kind => ({ kind, name: jsonStr(s.name), path: tokenPath(jsonStr(s.name)), source: s });
    if (shadows.length) { list.push({ ...entry('shadow'), css: shadows.map(tokenShadow).join(', '), shadows }); }
    const blur = effects.find(e => e.type === 'layerBlur');
    if (blur) { list.push({ ...entry('blur'), css: `blur(${f3((jsonNum(blur.blur) ?? 0) / 2)}px)` }); }
    const backdrop = effects.find(e => e.type === 'backgroundBlur');
    if (backdrop) { list.push({ ...entry('backdrop'), css: `blur(${f3((jsonNum(backdrop.blur) ?? 0) / 2)}px)` }); }
  }
  return list;
}

// a text inside a comment of the exported code: one line (every line terminator and control character becomes a space), never the end of a block, no quote
const tokenComment = text => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/"/g, "'").replace(/\*\//g, '* /');

function uniqueTaker(separator = '-') {
  const used = new Set();
  return name => {
    let unique = name;
    for (let n = 2; used.has(unique); n++) { unique = `${name}${separator}${n}`; }
    used.add(unique);
    return unique;
  };
}

function tokensCss(doc, opts) {
  const tokens = styleTokens(doc);
  const rem = opts.unit === 'rem';
  const base = Number(opts.base) > 0 ? Number(opts.base) : 16;
  const size = v => (rem ? `${M.round(v / base, 4)}rem` : `${f3(v)}px`);
  let out = `/* Design tokens of "${tokenComment(opts.title)}" – exported from MatFig */\n`;
  if (!tokens.length) { return `${out}/* This file has no styles yet. */\n:root {}\n`; }
  const take = uniqueTaker();
  const takeClass = uniqueTaker(); // the utility classes are names of their own: two styles with one slug get two classes
  const groups = new Map();
  for (const token of tokens) {
    if (!groups.has(token.kind)) { groups.set(token.kind, []); }
    groups.get(token.kind).push(token);
  }
  out += ':root {\n';
  let utilities = '';
  for (const [kind, list] of groups) {
    out += `  /* ${TOKEN_CSS_TITLE[kind]} */\n`;
    const prefix = TOKEN_CSS_PREFIX[kind];
    for (const token of list) {
      const name = take(`${prefix}-${tokenSlug(token.path, prefix)}`);
      if (kind !== 'typography') {
        out += `  --${name}: ${token.css};\n`;
        continue;
      }
      const style = isObject(token.source.text) ? token.source.text : null;
      const fontSize = jsonNum(style?.fontSize) ?? 16;
      const lineHeight = jsonNum(style?.lineHeight) > 0 ? size(style.lineHeight) : '1.2';
      const italic = style?.italic === true ? 'italic ' : '';
      const font = rem ? `${italic}${tokenWeight(style)} ${size(fontSize)}/${lineHeight} ${tokenFontStack(style?.fontFamily)}` : token.css;
      out += `  --${name}: ${font};\n`;
      out += `  --${name}-family: ${tokenFontStack(style?.fontFamily)};\n`;
      out += `  --${name}-size: ${size(fontSize)};\n`;
      out += `  --${name}-weight: ${tokenWeight(style)};\n`;
      out += `  --${name}-line-height: ${lineHeight};\n`;
      out += `  --${name}-letter-spacing: ${rem ? size(jsonNum(style?.letterSpacing) ?? 0) : `${f3(jsonNum(style?.letterSpacing) ?? 0)}px`};\n`;
      utilities += `.${takeClass(`text-${tokenSlug(token.path, 'text')}`)} {\n  font: var(--${name});\n  letter-spacing: var(--${name}-letter-spacing);\n`;
      if (tokenCase(style)) { utilities += `  text-transform: ${tokenCase(style)};\n`; }
      if (tokenDecoration(style)) { utilities += `  text-decoration: ${tokenDecoration(style)};\n`; }
      utilities += '}\n';
    }
  }
  out += '}\n';
  if (utilities) { out += `\n/* Text styles as classes */\n${utilities}`; }
  return out;
}

/** JSON as .NET writes it indented (two spaces, "key": value); objects are Maps, so keys keep their order (also "100" after "50"). */
function writeJson(value, depth = 0) {
  const pad = '  '.repeat(depth + 1);
  const end = '  '.repeat(depth);
  if (value instanceof Map) {
    if (!value.size) { return '{}'; }
    return `{\n${[...value].map(([k, v]) => `${pad}${JSON.stringify(k)}: ${writeJson(v, depth + 1)}`).join(',\n')}\n${end}}`;
  }
  if (Array.isArray(value)) {
    if (!value.length) { return '[]'; }
    return `[\n${value.map(v => pad + writeJson(v, depth + 1)).join(',\n')}\n${end}]`;
  }
  return JSON.stringify(value);
}

function tokensJson(doc, opts) {
  const rem = opts.unit === 'rem';
  const base = Number(opts.base) > 0 ? Number(opts.base) : 16;
  const size = v => (rem ? `${M.round(v / base, 4)}rem` : `${f3(v)}px`);
  const root = new Map();
  for (const token of styleTokens(doc)) {
    let leaf;
    if (token.kind === 'color') {
      const paint = token.source.paint;
      leaf = paint.type === 'solid'
        ? new Map([['$type', 'color'], ['$value', hex8(jsonStr(paint.color), jsonNum(paint.opacity) ?? 1)]])
        : new Map([['$type', 'gradient'], ['$value', M.sortedStops(paint).map(s => new Map([
          ['color', hex8(s.color, s.opacity * M.clamp(jsonNum(paint.opacity) ?? 1, 0, 1))], ['position', M.round(s.pos, 4)]]))]]);
    } else if (token.kind === 'typography') {
      const style = isObject(token.source.text) ? token.source.text : null;
      const fontSize = jsonNum(style?.fontSize) ?? 16;
      const value = new Map([
        ['fontFamily', jsonStr(style?.fontFamily) || 'Inter'],
        ['fontSize', size(fontSize)],
        ['fontWeight', tokenWeight(style)],
        // DTCG: the line height of a typography token is a number, a multiple of the font size
        ['lineHeight', tokenLineRatio(style, fontSize)],
        ['letterSpacing', size(jsonNum(style?.letterSpacing) ?? 0)],
      ]);
      leaf = new Map([['$type', 'typography'], ['$value', value]]);
      // the composite type has no font style: it travels as an extension
      if (style?.italic === true) { leaf.set('$extensions', new Map([[TOKEN_EXTENSION, new Map([['fontStyle', 'italic']])]])); }
    } else if (token.kind === 'shadow') {
      const shadows = token.shadows.map(s => new Map([
        ['color', hex8(jsonStr(s.color), jsonNum(s.opacity) ?? 0.25)],
        ['offsetX', `${f3(jsonNum(s.x) ?? 0)}px`],
        ['offsetY', `${f3(jsonNum(s.y) ?? 0)}px`],
        ['blur', `${f3(jsonNum(s.blur) ?? 0)}px`],
        ['spread', `${f3(jsonNum(s.spread) ?? 0)}px`],
        ['inset', s.type === 'innerShadow'],
      ]));
      leaf = new Map([['$type', 'shadow'], ['$value', shadows.length === 1 ? shadows[0] : shadows]]);
    } else {
      leaf = new Map([['$type', 'dimension'], ['$value', token.css.replace('blur(', '').replace(/\)+$/, '')]]);
    }
    const top = TOKEN_GROUPS[token.kind];
    const path = [top, ...token.path.map(tokenSegment).filter(Boolean)];
    if (path.length > 1 && path[1] === top) { path.splice(1, 1); }
    if (path.length === 1) { path.push('default'); }
    // DTCG: a token never holds other tokens. When a token and a group share a name (Brand/Primary and Brand/Primary/Dark, in either order), the name
    // is a group and the token is its "default" member
    const isToken = node => node instanceof Map && node.has('$value');
    let group = root;
    for (const part of path.slice(0, -1)) {
      const next = group.get(part);
      if (isToken(next)) {
        group.set(part, new Map([['default', next]]));
      } else if (!(next instanceof Map)) {
        group.set(part, new Map());
      }
      group = group.get(part);
    }
    let key = path[path.length - 1];
    if (group.get(key) instanceof Map && !isToken(group.get(key))) {
      group = group.get(key);
      key = 'default';
    }
    // two styles of the same name: the second one is "<name>-2" (as in the CSS)
    let unique = key;
    for (let n = 2; group.has(unique); n++) { unique = `${key}-${n}`; }
    group.set(unique, leaf);
  }
  return `${writeJson(root)}\n`;
}

// the key of MatFig's own fields in "$extensions" of a design token
const TOKEN_EXTENSION = 'de.matthix.matfig';

/** The line height of a text style as a multiple of its font size (DTCG typography); "auto" is 1.2. */
function tokenLineRatio(style, fontSize) {
  const lineHeight = jsonNum(style?.lineHeight);
  return lineHeight > 0 && fontSize > 0 ? M.round(lineHeight / fontSize, 4) : 1.2;
}

function tokensJs(doc, opts) {
  const rem = opts.unit === 'rem';
  const base = Number(opts.base) > 0 ? Number(opts.base) : 16;
  const groups = new Map();
  const takers = new Map();
  for (const token of styleTokens(doc)) {
    const group = TOKEN_GROUPS[token.kind];
    if (!groups.has(group)) { groups.set(group, new Map()); takers.set(group, uniqueTaker('')); }
    const key = takers.get(group)(tokenCamel(token.path, group));
    if (token.kind !== 'typography') {
      groups.get(group).set(key, token.css);
      continue;
    }
    const style = isObject(token.source.text) ? token.source.text : null;
    const length = v => (rem ? `${M.round(v / base, 4)}rem` : v);
    const value = new Map([
      ['fontFamily', tokenFontStack(style?.fontFamily)],
      ['fontSize', length(jsonNum(style?.fontSize) ?? 16)],
      ['fontWeight', tokenWeight(style)],
      // a bare number is a multiplier for line-height (CSS, React): a fixed line height always carries its unit
      ['lineHeight', jsonNum(style?.lineHeight) > 0 ? (rem ? length(style.lineHeight) : `${f3(style.lineHeight)}px`) : 1.2],
      ['letterSpacing', length(jsonNum(style?.letterSpacing) ?? 0)],
    ]);
    if (style?.italic === true) { value.set('fontStyle', 'italic'); }
    if (tokenCase(style)) { value.set('textTransform', tokenCase(style)); }
    groups.get(group).set(key, value);
  }
  return `// Design tokens of "${tokenComment(opts.title)}" – exported from MatFig\nexport const tokens = ${writeJson(groups)};\n\nexport default tokens;\n`;
}

/**
 * The design tokens of a document, the same text as the file of the tab Export: format 'css' (custom properties on :root and a class per
 * text style), 'json' (W3C Design Tokens Community Group) or 'js' (a module). Options: title (the name of the file), unit ('px' | 'rem':
 * the sizes of the text styles), base (16).
 */
export function tokensFor(doc, format = 'css', opts = {}) {
  if (format === 'json') { return tokensJson(doc, opts); }
  if (format === 'js') { return tokensJs(doc, opts); }
  return tokensCss(doc, opts);
}

/** Without styles: the solid colours and the text styles a document uses, the most used first ({ colors: [{ paint, count }], texts: [{ style, count }] }). */
export function usedValues(doc) {
  const colors = new Map();
  const texts = new Map();
  for (const page of doc?.pages ?? []) {
    M.walk(page, node => {
      if (node.visible === false) { return false; }
      for (const p of [...M.visiblePaints(node.fills), ...M.visiblePaints(node.strokes)]) {
        if (p.type !== 'solid') { continue; }
        const key = M.rgba(p.color, p.opacity ?? 1);
        colors.set(key, { paint: p, count: (colors.get(key)?.count ?? 0) + 1 });
      }
      if (node.type === 'text') {
        const s = M.textStyleOf(node);
        const key = `${s.fontFamily}|${s.fontSize}|${s.fontWeight}|${M.lineHeightPx(s)}|${s.letterSpacing}|${s.italic}`;
        texts.set(key, { style: s, count: (texts.get(key)?.count ?? 0) + 1 });
      }
      return true;
    });
  }
  const byCount = (a, b) => b.count - a.count;
  return { colors: [...colors.values()].sort(byCount).slice(0, 24), texts: [...texts.values()].sort(byCount).slice(0, 12) };
}

/** The CSS of an effect list for a chip: its shadows (CSS order: the top one first), else a blur. */
function effectValueCss(effects) {
  const shadows = [...M.visibleEffects(effects)].reverse().filter(e => e.type === 'dropShadow' || e.type === 'innerShadow');
  if (shadows.length) { return shadows.map(e => shadowCss(e, e.type === 'innerShadow')).join(', '); }
  const blur = M.visibleEffects(effects).find(e => e.type === 'layerBlur' || e.type === 'backgroundBlur');
  return blur ? `blur(${px(Number(blur.blur) / 2)})` : null;
}

/**
 * The code of a layer: lang 'css' (its CSS rule), 'html' (the layer and everything in it as HTML with a <style> block: flexbox for auto
 * layout, absolute positions otherwise, images by their address, vectors as inline SVG), 'jsx' (a React function component with style
 * objects), 'tokens-css' / 'tokens-json' / 'tokens-js' (the styles of the file, as the tab Export downloads them). Options: unit,
 * base, imageUrl, title (the name of the file, at the top of the tokens).
 */
export function codeFor(doc, nodeId, lang = 'css', opts = {}) {
  switch (lang) {
    case 'tokens-css': return tokensFor(doc, 'css', opts);
    case 'tokens-json': return tokensFor(doc, 'json', opts);
    case 'tokens-js': return tokensFor(doc, 'js', opts);
    case 'html': return nodeId == null ? '' : htmlOf(doc, nodeId, opts);
    case 'jsx': return nodeId == null ? '' : jsxOf(doc, nodeId, opts);
    default: {
      const node = nodeId == null ? null : M.findNode(doc, nodeId);
      if (!node?.type) { return ''; }
      const css = nodeCss(doc, node, opts);
      const comment = `/* ${String(node.name ?? '').replace(/\*\//g, '* /')} */`;
      return `${comment}\n.${slug(node.name, node.type)} {\n${cssDeclarations(css)}\n}\n`;
    }
  }
}

// ---- a small syntax highlighter (the classes of MatUi's .mat-code) -----------------------------------------------------------------

const span = (cls, text) => (text ? `<span class="mat-code__${cls}">${escapeHtml(text)}</span>` : '');

function highlightCss(code) {
  let out = '';
  const re = /(\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(--[\w-]+|-?[a-z-]+(?=\s*:(?!:)))|(#[0-9a-fA-F]{3,8}\b|-?\d*\.?\d+(?:px|rem|em|deg|%|ms|s)?)|([{}();:,])|([^\s{}();:,"'/#-][^{}();:,"'\s]*)|(\s+|.)/g;
  let m;
  let inBlock = false;
  while ((m = re.exec(code))) {
    if (m[1]) { out += span('com', m[1]); }
    else if (m[2]) { out += span('str', m[2]); }
    else if (m[3]) { out += inBlock ? span('attr', m[3]) : span('tag', m[3]); }
    else if (m[4]) { out += span('num', m[4]); }
    else if (m[5]) {
      if (m[5] === '{') { inBlock = true; } else if (m[5] === '}') { inBlock = false; }
      out += span('pun', m[5]);
    } else if (m[6]) { out += inBlock ? escapeHtml(m[6]) : span('tag', m[6]); }
    else { out += escapeHtml(m[7]); }
  }
  return out;
}

function highlightJson(code) {
  let out = '';
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)|(true|false|null)|([{}[\],:])|(\s+|.)/g;
  let m;
  while ((m = re.exec(code))) {
    if (m[1]) { out += m[2] ? span('attr', m[1]) + span('pun', m[2].trim() ? m[2] : '') : span('str', m[1]); }
    else if (m[3]) { out += span('num', m[3]); }
    else if (m[4]) { out += span('kw', m[4]); }
    else if (m[5]) { out += span('pun', m[5]); }
    else { out += escapeHtml(m[6]); }
  }
  return out;
}

const JS_KEYWORDS = /^(export|import|from|default|function|return|const|let|var|if|else|true|false|null|new|class)$/;

/** Markup (HTML, JSX, SVG) and the script around JSX: tags, attributes, strings, comments; <style> content as CSS. */
function highlightMarkup(code, jsx) {
  let out = '';
  let i = 0;
  const n = code.length;
  const scriptRe = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)|(\s+)|([^\sA-Za-z_$\d"'`/<]+|\/)/y;
  while (i < n) {
    if (code.startsWith('<!--', i)) {
      const end = code.indexOf('-->', i);
      const stop = end < 0 ? n : end + 3;
      out += span('com', code.slice(i, stop));
      i = stop;
      continue;
    }
    const tag = /^<\/?[A-Za-z][\w.:-]*/.exec(code.slice(i, i + 80));
    if (code[i] === '<' && tag) {
      out += span('pun', tag[0].startsWith('</') ? '</' : '<') + span('tag', tag[0].replace(/^<\/?/, ''));
      const name = tag[0].replace(/^<\/?/, '').toLowerCase();
      const closing = tag[0].startsWith('</');
      i += tag[0].length;
      // attributes until the end of the tag
      while (i < n && code[i] !== '>' && !(code[i] === '/' && code[i + 1] === '>')) {
        const rest = code.slice(i, i + 4000);
        let m = /^\s+/.exec(rest);
        if (m) { out += m[0]; i += m[0].length; continue; }
        m = /^[A-Za-z_:][-\w:.]*/.exec(rest);
        if (m) { out += span('attr', m[0]); i += m[0].length; continue; }
        m = /^=/.exec(rest);
        if (m) { out += span('pun', '='); i += 1; continue; }
        m = /^("[^"]*"|'[^']*')/.exec(rest);
        if (m) { out += span('str', m[0]); i += m[0].length; continue; }
        if (rest[0] === '{') {
          // a JSX expression: up to the matching brace
          let depth = 0; let j = i;
          for (; j < n; j++) { if (code[j] === '{') { depth++; } else if (code[j] === '}') { depth--; if (!depth) { break; } } }
          out += span('pun', '{') + highlightScript(code.slice(i + 1, j)) + span('pun', '}');
          i = j + 1;
          continue;
        }
        out += escapeHtml(code[i]);
        i++;
      }
      if (code[i] === '/' && code[i + 1] === '>') { out += span('pun', '/>'); i += 2; }
      else if (code[i] === '>') { out += span('pun', '>'); i += 1; }
      if (!closing && name === 'style' && !jsx) {
        const end = code.indexOf('</style', i);
        const stop = end < 0 ? n : end;
        out += highlightCss(code.slice(i, stop));
        i = stop;
      }
      continue;
    }
    if (jsx) {
      // the script around the markup (the function, the styles): one token at a time; a tag anywhere is found above
      scriptRe.lastIndex = i;
      const m = scriptRe.exec(code);
      if (m) {
        if (m[1]) { out += span('com', m[1]); }
        else if (m[2]) { out += span('str', m[2]); }
        else if (m[3]) { out += span('num', m[3]); }
        else if (m[4]) { out += JS_KEYWORDS.test(m[4]) ? span('kw', m[4]) : escapeHtml(m[4]); }
        else if (m[5]) { out += m[5]; }
        else { out += span('pun', m[6]); }
        i = scriptRe.lastIndex;
        continue;
      }
    }
    // text between tags
    const next = code.indexOf('<', i + 1);
    const stop = next < 0 ? n : next;
    out += escapeHtml(code.slice(i, stop));
    i = stop;
  }
  return out;
}

function highlightScript(code) {
  return highlightMarkup(code, true);
}

/** Code as highlighted HTML (escaped; spans with the classes of MatUi's .mat-code). lang: css, html, jsx, js, json (tokens-* too). */
export function highlight(code, lang) {
  const text = String(code ?? '');
  switch (lang) {
    case 'css': case 'tokens-css': return highlightCss(text);
    case 'json': case 'tokens-json': return highlightJson(text);
    case 'html': return highlightMarkup(text, false);
    case 'jsx': case 'js': case 'tokens-js': return highlightMarkup(text, true);
    default: return escapeHtml(text);
  }
}

// ---- colours as the panel shows them ----------------------------------------------------------------------------------------------

export const COLOR_FORMATS = Object.freeze(['hex', 'rgb', 'hsl']);

/** A colour (and opacity) in a format: "#5B47E0" (opacity apart), "rgba(91, 71, 224, 0.5)", "hsl(247, 72%, 58%)". */
export function formatColor(hex, opacity = 1, format = 'hex') {
  const h = M.normalizeHex(hex) ?? '#000000';
  const a = M.clamp(Number(opacity ?? 1), 0, 1);
  if (format === 'rgb') {
    const { r, g, b } = M.hexToRgb(h);
    return a < 1 ? `rgba(${r}, ${g}, ${b}, ${num(a, 2)})` : `rgb(${r}, ${g}, ${b})`;
  }
  if (format === 'hsl') {
    const { h: hue, s, l } = M.hexToHsl(h);
    const parts = `${Math.round(hue)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%`;
    return a < 1 ? `hsla(${parts}, ${num(a, 2)})` : `hsl(${parts})`;
  }
  return h.toUpperCase();
}

// ---- the panel (browser) ----------------------------------------------------------------------------------------------------------

const STORE_UNIT = 'matfig:inspect-unit';
const STORE_COLOR = 'matfig:inspect-color';
const STORE_CODE = 'matfig:inspect-code';
const STORE_TOKENS = 'matfig:inspect-tokens';

function remember(key, fallback, allowed) {
  try {
    const v = globalThis.localStorage?.getItem(key);
    return v && (!allowed || allowed.includes(v)) ? v : fallback;
  } catch { return fallback; }
}

function keep(key, value) {
  try { globalThis.localStorage?.setItem(key, value); } catch { /* private mode */ }
}

/** An element: el('div', { class: 'x', 'data-a': 1 }, child, 'text', …) (null/false children are skipped). */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) { continue; }
    if (k === 'text') { node.textContent = String(v); } else { node.setAttribute(k, v === true ? '' : String(v)); }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) { continue; }
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** An icon of the sprites (MatUi's and the app's). */
export function icon(name, cls = '') {
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('class', `mat-icon${cls ? ` ${cls}` : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(svgNs, 'use');
  use.setAttribute('href', `#mat-i-${name}`);
  svg.append(use);
  return svg;
}

const TYPE_ICONS = {
  frame: 'frame', group: 'group', rect: 'rect', ellipse: 'ellipse', line: 'line', polygon: 'triangle', star: 'star', path: 'pen-tool',
  text: 'type', component: 'component', instance: 'instance',
};

/** The icon name of a node type. */
export const typeIcon = (type, node = null) => (type === 'line' && (node?.endCap === 'arrow' || node?.startCap === 'arrow') ? 'arrow-up-right' : (TYPE_ICONS[type] ?? 'square'));

/** Copies a text to the clipboard; `el` shows "Copied" for a moment. */
export async function copyText(text, target = null) {
  let ok = false;
  try {
    if (globalThis.navigator?.clipboard && globalThis.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; }
  } catch { ok = false; }
  if (!ok && typeof document !== 'undefined') {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.setProperty('position', 'fixed');
    ta.style.setProperty('opacity', '0');
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  if (target) {
    const before = target.getAttribute('data-tip');
    target.classList.add('is-copied');
    target.setAttribute('data-tip', ok ? t('Js.Inspect.Copied') : t('Js.Inspect.CopyFailed'));
    clearTimeout(target._mfCopyTimer);
    target._mfCopyTimer = setTimeout(() => {
      target.classList.remove('is-copied');
      if (before === null) { target.removeAttribute('data-tip'); } else { target.setAttribute('data-tip', before); }
    }, 1300);
  }
  return ok;
}

function section(titleKey, iconName, ...content) {
  return el('section', { class: 'mf-inspect-section' },
    el('h3', { class: 'mf-inspect-section__title' }, icon(iconName), el('span', { text: t(titleKey) })),
    ...content);
}

/** A value that copies itself on a click. */
function copyable(text, shownText = text, cls = '') {
  const b = el('button', { type: 'button', class: `mf-inspect-value${cls ? ` ${cls}` : ''}`, title: t('Js.Inspect.ClickToCopy') }, shownText);
  b.addEventListener('click', () => copyText(text, b));
  return b;
}

function prop(label, value, copyValue = null) {
  return el('div', { class: 'mf-inspect-prop' },
    el('span', { class: 'mf-inspect-prop__label', text: label }),
    copyValue === false ? el('span', { class: 'mf-inspect-value mf-inspect-value--plain', text: value }) : copyable(copyValue ?? value, value));
}

function seg(options, current, onPick, label) {
  const box = el('div', { class: 'mat-seg mf-inspect-seg', role: 'group', 'aria-label': label });
  for (const [value, text] of options) {
    const b = el('button', { type: 'button', class: 'mat-seg__btn', 'aria-pressed': String(value === current), 'data-value': value }, text);
    b.addEventListener('click', () => {
      for (const x of box.querySelectorAll('button')) { x.setAttribute('aria-pressed', String(x === b)); }
      onPick(value);
    });
    box.append(b);
  }
  return box;
}

const SIZING_KEYS = { fixed: 'Js.Inspect.Sizing.Fixed', hug: 'Js.Inspect.Sizing.Hug', fill: 'Js.Inspect.Sizing.Fill' };
const ALIGN_KEYS = {
  start: 'Js.Inspect.Align.Start', center: 'Js.Inspect.Align.Center', end: 'Js.Inspect.Align.End', 'space-between': 'Js.Inspect.Align.Between', stretch: 'Js.Inspect.Align.Stretch',
};
const EFFECT_KEYS = {
  dropShadow: 'Js.Inspect.Effect.DropShadow', innerShadow: 'Js.Inspect.Effect.InnerShadow', layerBlur: 'Js.Inspect.Effect.LayerBlur', backgroundBlur: 'Js.Inspect.Effect.BackgroundBlur',
};
const PAINT_KEYS = { solid: 'Js.Inspect.Paint.Solid', linear: 'Js.Inspect.Paint.Linear', radial: 'Js.Inspect.Paint.Radial', image: 'Js.Inspect.Paint.Image' };
const TEXT_ALIGN_KEYS = { left: 'Js.Inspect.TextAlign.Left', center: 'Js.Inspect.TextAlign.Center', right: 'Js.Inspect.TextAlign.Right', justify: 'Js.Inspect.TextAlign.Justify' };
const CASE_KEYS = { none: 'Js.Inspect.Case.None', upper: 'Js.Inspect.Case.Upper', lower: 'Js.Inspect.Case.Lower', title: 'Js.Inspect.Case.Title' };
const DECORATION_KEYS = { none: 'Js.Inspect.Decoration.None', underline: 'Js.Inspect.Decoration.Underline', strike: 'Js.Inspect.Decoration.Strike' };
const STROKE_ALIGN_KEYS = { inside: 'Js.Inspect.StrokeAlign.Inside', center: 'Js.Inspect.StrokeAlign.Center', outside: 'Js.Inspect.StrokeAlign.Outside' };

/** A length as the panel shows it, in the chosen unit. */
function shownLength(v, unit, base = 16) {
  if (unit === 'rem') { return `${shown((Number(v) || 0) / base, 3)} rem`; }
  return shown(v);
}

function swatch(paint, imageUrl) {
  const s = el('span', { class: 'mf-inspect-swatch', 'aria-hidden': 'true' });
  // a layer of a background list (a plain colour may only be the last layer: the checkerboard is)
  const css = paint.type === 'image'
    ? M.paintCss({ ...paint, opacity: 1, scaleMode: 'fill' }, { imageUrl, layer: true })
    : M.paintCss(paint, { layer: true });
  if (css) { s.style.setProperty('--mf-swatch', css); }
  return s;
}

function colorRows(doc, paints, styleId, format, imageUrl, opts) {
  const rows = [];
  const style = styleId ? M.findStyle(doc, styleId)?.style : null;
  for (const paint of [...M.visiblePaints(paints)].reverse()) {
    const row = el('div', { class: 'mf-inspect-color' }, swatch(paint, imageUrl));
    const body = el('div', { class: 'mf-inspect-color__body' });
    if (style) { body.append(el('span', { class: 'mf-inspect-color__style', text: style.name })); }
    if (paint.type === 'solid') {
      const value = formatColor(paint.color, format === 'hex' ? 1 : paint.opacity ?? 1, format);
      const line1 = el('div', { class: 'mf-inspect-color__line' }, copyable(value));
      if (format === 'hex' && (paint.opacity ?? 1) < 1) { line1.append(el('span', { class: 'mf-inspect-color__alpha', text: `${Math.round((paint.opacity ?? 1) * 100)} %` })); }
      body.append(line1);
    } else if (paint.type === 'linear' || paint.type === 'radial') {
      const css = M.paintCss(paint);
      body.append(el('div', { class: 'mf-inspect-color__line' },
        el('span', { class: 'mf-inspect-color__kind', text: `${t(PAINT_KEYS[paint.type])}${paint.type === 'linear' ? ` · ${shown(paint.angle ?? 180, 0)}°` : ''}` }),
        copyable(css, t('Js.Inspect.CopyCss'), 'mf-inspect-value--small')));
      const stops = el('div', { class: 'mf-inspect-stops' });
      for (const s of M.sortedStops(paint)) {
        stops.append(el('div', { class: 'mf-inspect-stop' },
          swatch({ type: 'solid', color: s.color, opacity: s.opacity }),
          copyable(formatColor(s.color, format === 'hex' ? 1 : s.opacity * (paint.opacity ?? 1), format)),
          el('span', { class: 'mf-inspect-color__alpha', text: `${Math.round(s.pos * 100)} %` })));
      }
      body.append(stops);
    } else if (paint.type === 'image') {
      const line1 = el('div', { class: 'mf-inspect-color__line' }, el('span', { class: 'mf-inspect-color__kind', text: t(PAINT_KEYS.image) }));
      if (paint.imageId != null && opts.allowExport) {
        const a = el('a', { class: 'mat-btn mat-btn--ghost mat-btn--sm', href: M.imageHref(imageUrl, paint.imageId), download: '', target: '_blank', rel: 'noopener' }, icon('download'), el('span', { text: t('Js.Inspect.DownloadImage') }));
        line1.append(a);
      }
      body.append(line1);
    }
    if (paint.type !== 'solid' && (paint.opacity ?? 1) < 1) { body.append(el('span', { class: 'mf-inspect-color__alpha', text: `${t('Js.Inspect.Opacity')} ${Math.round((paint.opacity ?? 1) * 100)} %` })); }
    row.append(body);
    rows.push(row);
  }
  return rows;
}

function breadcrumb(doc, id, onSelect) {
  const path = M.pathTo(doc, id);
  if (path.length < 2) { return null; }
  const nav = el('nav', { class: 'mf-inspect-crumbs', 'aria-label': t('Js.Inspect.Path') });
  path.forEach((n, i) => {
    if (i > 0) { nav.append(el('span', { class: 'mf-inspect-crumbs__sep', 'aria-hidden': 'true', text: '›' })); }
    const label = n.type ? (n.name || M.typeName(n.type, n)) : (n.name || t('Js.Inspect.Page'));
    if (i === path.length - 1 || !n.type || !onSelect) {
      nav.append(el('span', { class: 'mf-inspect-crumbs__item', 'aria-current': i === path.length - 1 ? 'location' : null, text: label }));
    } else {
      const b = el('button', { type: 'button', class: 'mf-inspect-crumbs__item mf-inspect-crumbs__link', text: label });
      b.addEventListener('click', () => onSelect(n.id));
      nav.append(b);
    }
  });
  return nav;
}

/** The export buttons of a layer (its export settings, else 1× 2× 3× PNG, SVG, JPG) and a free choice. */
function assetsSection(doc, node, opts) {
  const settings = Array.isArray(node.exports) && node.exports.length
    ? node.exports
    : [{ format: 'png', scale: 1, suffix: '' }, { format: 'png', scale: 2, suffix: '' }, { format: 'png', scale: 3, suffix: '' }, { format: 'svg', scale: 1, suffix: '' }, { format: 'jpg', scale: 2, suffix: '' }];
  const preview = el('div', { class: 'mf-inspect-asset__preview' });
  try {
    const svg = renderSvg(doc, node.id, { imageUrl: opts.imageUrl, width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid meet' });
    if (svg) { preview.append(svg); }
  } catch { /* a preview is a nicety */ }
  const list = el('div', { class: 'mf-inspect-assets' });
  const run = async (button, setting) => {
    if (button.disabled) { return; }
    button.disabled = true;
    button.classList.add('is-busy');
    try {
      const ex = await import('./export.js');
      const blob = await ex.exportNode(doc, node.id, { format: setting.format, scale: setting.scale, imageUrl: opts.imageUrl });
      ex.downloadBlob(blob, ex.exportFileName(node, setting));
    } catch (err) {
      console.error(err);
      globalThis.MatUi?.toast?.(t('Js.Export.Failed'), { tone: 'danger' });
    } finally {
      button.disabled = false;
      button.classList.remove('is-busy');
    }
  };
  for (const s of settings) {
    const label = `${String(s.format).toUpperCase()}${s.format === 'svg' ? '' : ` ${shown(s.scale, 2)}×`}`;
    const b = el('button', { type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm mf-inspect-asset' }, icon('download'), el('span', { text: label }));
    b.addEventListener('click', () => run(b, s));
    list.append(b);
  }
  const blocks = [preview, list];
  if (Array.isArray(node.exports) && node.exports.length > 1) {
    const all = el('button', { type: 'button', class: 'mat-btn mat-btn--primary mat-btn--sm' }, icon('download'), el('span', { text: t('Js.Inspect.ExportAll') }));
    all.addEventListener('click', async () => {
      all.disabled = true;
      try {
        const ex = await import('./export.js');
        const result = await ex.exportAll(doc, node.id, { imageUrl: opts.imageUrl });
        ex.downloadBlob(result.blob, result.name);
      } catch (err) {
        console.error(err);
        globalThis.MatUi?.toast?.(t('Js.Export.Failed'), { tone: 'danger' });
      } finally { all.disabled = false; }
    });
    blocks.push(el('div', { class: 'mf-inspect-row' }, all));
  }
  return section('Js.Inspect.Assets', 'image-down', ...blocks);
}

const CODE_TABS = [['css', 'CSS'], ['html', 'HTML'], ['jsx', 'React'], ['tokens', 'Tokens']];
const TOKEN_FORMATS = [['tokens-css', 'CSS'], ['tokens-json', 'JSON'], ['tokens-js', 'JS']];

function codeSection(doc, nodeId, state, opts) {
  const tabs = nodeId == null ? [['tokens', 'Tokens']] : CODE_TABS;
  let tab = tabs.some(([v]) => v === state.code) ? state.code : tabs[0][0];
  const body = el('div', { class: 'mf-inspect-code' });
  const head = el('div', { class: 'mf-inspect-code__head' });
  const tablist = el('div', { class: 'mf-inspect-tabs', role: 'tablist', 'aria-label': t('Js.Inspect.Code') });
  const pre = el('pre', { class: 'mat-code mf-inspect-code__pre', tabindex: '0' });
  const code = el('code');
  pre.append(code);
  const tools = el('div', { class: 'mf-inspect-code__tools' });
  const copyBtn = el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm mat-btn--icon', 'aria-label': t('Js.Inspect.CopyCode'), 'data-tip': t('Js.Inspect.CopyCode'), 'data-tip-align': 'end' }, icon('copy'));
  const downloadBtn = el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm mat-btn--icon', 'aria-label': t('Js.Inspect.DownloadCode'), 'data-tip': t('Js.Inspect.DownloadCode'), 'data-tip-align': 'end' }, icon('download'));
  const tokenSeg = seg(TOKEN_FORMATS, state.tokens, value => { state.tokens = value; keep(STORE_TOKENS, value); draw(); }, t('Js.Inspect.TokenFormat'));
  let text = '';
  const langOf = () => (tab === 'tokens' ? state.tokens : tab);
  const draw = () => {
    const lang = langOf();
    try {
      text = codeFor(doc, nodeId, lang, { unit: state.unit, base: 16, imageUrl: opts.codeImageUrl ?? opts.imageUrl, title: opts.fileName ?? '' });
    } catch (err) {
      console.error(err);
      text = '';
    }
    code.innerHTML = highlight(text, lang);
    tokenSeg.hidden = tab !== 'tokens';
    for (const b of tablist.children) { b.setAttribute('aria-selected', String(b.dataset.value === tab)); b.tabIndex = b.dataset.value === tab ? 0 : -1; }
  };
  for (const [value, label] of tabs) {
    const b = el('button', { type: 'button', role: 'tab', class: 'mf-inspect-tab', 'data-value': value, text: label });
    b.addEventListener('click', () => { tab = value; state.code = value; keep(STORE_CODE, value); draw(); });
    b.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') { return; }
      e.preventDefault();
      const list = [...tablist.children];
      const next = list[(list.indexOf(b) + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length];
      next.focus();
      next.click();
    });
    tablist.append(b);
  }
  copyBtn.addEventListener('click', () => copyText(text, copyBtn));
  downloadBtn.addEventListener('click', async () => {
    const lang = langOf();
    const ext = { css: 'css', html: 'html', jsx: 'jsx', 'tokens-css': 'css', 'tokens-json': 'json', 'tokens-js': 'js' }[lang] ?? 'txt';
    const node = nodeId == null ? null : M.findNode(doc, nodeId);
    const base = lang.startsWith('tokens') ? 'tokens' : (lang === 'jsx' ? pascal(node?.name) : slug(node?.name, 'layer'));
    const ex = await import('./export.js');
    ex.downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${base}.${ext}`);
  });
  tools.append(copyBtn, downloadBtn);
  // the tabs take the whole width (narrow panels); copy and download sit in the corner of the code
  head.append(tablist);
  body.append(head, tokenSeg, el('div', { class: 'mf-inspect-code__box' }, pre, tools));
  draw();
  return section('Js.Inspect.Code', 'code-xml', body);
}

function propertiesSection(doc, node, state) {
  const unit = state.unit;
  const box = boxInFrame(doc, node.id);
  const grid = el('div', { class: 'mf-inspect-grid mf-inspect-grid--pairs' });
  const len = v => shownLength(v, unit);
  const lenCopy = v => lengthFn({ unit })(v);
  grid.append(
    prop(t('Js.Inspect.Width'), len(node.width), lenCopy(node.width)),
    prop(t('Js.Inspect.Height'), len(node.height), lenCopy(node.height)),
  );
  if (box && box.frame?.id !== node.id) {
    grid.append(prop(t('Js.Inspect.X'), len(box.x), lenCopy(box.x)), prop(t('Js.Inspect.Y'), len(box.y), lenCopy(box.y)));
  }
  if (Number(node.rotation)) { grid.append(prop(t('Js.Inspect.Rotation'), `${shown(node.rotation)}°`, `${num(node.rotation)}deg`)); }
  const radius = radiusCss(node, lengthFn({ unit }));
  if (radius && node.type !== 'ellipse') { grid.append(prop(t('Js.Inspect.Radius'), radius.replace(/px/g, ''), radius)); }
  if (Number(node.opacity ?? 1) < 1) { grid.append(prop(t('Js.Inspect.Opacity'), `${Math.round(Number(node.opacity) * 100)} %`, num(node.opacity, 3))); }
  if (node.blendMode && node.blendMode !== 'normal') { grid.append(prop(t('Js.Inspect.Blend'), node.blendMode)); }
  const blocks = [grid];
  const sizing = node.type === 'text' ? M.textSizing(node) : node.sizing;
  if (sizing && (sizing.horizontal !== 'fixed' || sizing.vertical !== 'fixed')) {
    const sizeGrid = el('div', { class: 'mf-inspect-grid' },
      prop(t('Js.Inspect.SizingW'), t(SIZING_KEYS[sizing.horizontal] ?? SIZING_KEYS.fixed), false),
      prop(t('Js.Inspect.SizingH'), t(SIZING_KEYS[sizing.vertical] ?? SIZING_KEYS.fixed), false));
    blocks.push(sizeGrid);
  }
  if (box?.frame && box.frame.id !== node.id) {
    blocks.push(el('p', { class: 'mf-inspect-note', text: t('Js.Inspect.RelativeTo', box.frame.name) }));
  }
  const layout = autoLayoutOf(doc, node);
  if (layout && node.type !== 'text') {
    const [pt, pr, pb, pl] = L.paddingOf(layout);
    const layoutGrid = el('div', { class: 'mf-inspect-grid' },
      prop(t('Js.Inspect.Direction'), t(layout.mode === 'horizontal' ? 'Js.Inspect.Horizontal' : 'Js.Inspect.Vertical'), false),
      prop(t('Js.Inspect.Gap'), len(layout.gap ?? 0), lenCopy(layout.gap ?? 0)),
      prop(t('Js.Inspect.Padding'), [pt, pr, pb, pl].map(v => shownLength(v, unit).replace(' rem', '')).join(' · '), paddingCss(layout.padding, lengthFn({ unit })) ?? '0'),
      prop(t('Js.Inspect.Justify'), t(ALIGN_KEYS[layout.align] ?? ALIGN_KEYS.start), false),
      prop(t('Js.Inspect.AlignItems'), t(ALIGN_KEYS[layout.crossAlign] ?? ALIGN_KEYS.start), false));
    if (layout.wrap) { layoutGrid.append(prop(t('Js.Inspect.Wrap'), t('Js.Inspect.Yes'), false)); }
    blocks.push(el('h4', { class: 'mf-inspect-sub', text: t('Js.Inspect.AutoLayout') }), layoutGrid);
  }
  const unitSeg = seg([['px', 'px'], ['rem', 'rem']], unit, value => { state.unit = value; keep(STORE_UNIT, value); state.redraw(); }, t('Js.Inspect.Unit'));
  const title = section('Js.Inspect.Properties', 'ruler-dimension-line', ...blocks);
  title.querySelector('.mf-inspect-section__title').append(unitSeg);
  return title;
}

function strokeSection(doc, node, state, opts) {
  const strokes = M.visiblePaints(node.strokes);
  const sw = Number(node.strokeWidth) || 0;
  if (!strokes.length || sw <= 0) { return null; }
  const grid = el('div', { class: 'mf-inspect-grid' },
    prop(t('Js.Inspect.StrokeWidth'), shown(sw), px(sw)),
    prop(t('Js.Inspect.StrokeAlign'), t(STROKE_ALIGN_KEYS[M.isOpenShape(node) ? 'center' : (node.strokeAlign ?? 'inside')]), false));
  if (Array.isArray(node.strokeDash) && node.strokeDash.some(v => Number(v) > 0)) { grid.append(prop(t('Js.Inspect.Dash'), node.strokeDash.join(' · '), node.strokeDash.join(' '))); }
  return section('Js.Inspect.Stroke', 'borders', ...colorRows(doc, node.strokes, node.strokeStyleId, state.color, opts.imageUrl, opts), grid);
}

function typographySection(doc, node, state) {
  const s = M.textStyleOf(node);
  const style = node.textStyleId ? M.findStyle(doc, node.textStyleId)?.style : null;
  const unit = state.unit;
  const len = v => shownLength(v, unit);
  const lenCopy = v => lengthFn({ unit })(v);
  const sample = el('div', { class: 'mf-inspect-type' },
    el('span', { class: 'mf-inspect-type__sample', 'aria-hidden': 'true', text: 'Ag' }),
    el('div', { class: 'mf-inspect-type__body' },
      style ? el('span', { class: 'mf-inspect-color__style', text: style.name }) : null,
      el('span', { class: 'mf-inspect-type__label', text: M.textStyleLabel(s) })));
  const sampleEl = sample.querySelector('.mf-inspect-type__sample');
  sampleEl.style.setProperty('font-family', M.fontStack(s.fontFamily));
  sampleEl.style.setProperty('font-weight', String(s.fontWeight));
  if (s.italic) { sampleEl.style.setProperty('font-style', 'italic'); }
  const grid = el('div', { class: 'mf-inspect-grid' },
    prop(t('Js.Inspect.Font'), s.fontFamily, M.fontStack(s.fontFamily)),
    prop(t('Js.Inspect.Weight'), `${M.fontWeightName(s.fontWeight)} ${s.fontWeight}`, String(s.fontWeight)),
    prop(t('Js.Inspect.Size'), len(s.fontSize), lenCopy(s.fontSize)),
    prop(t('Js.Inspect.LineHeight'), s.lineHeight == null ? `${len(M.lineHeightPx(s))} (${t('Js.Inspect.Auto')})` : len(M.lineHeightPx(s)), lenCopy(M.lineHeightPx(s))),
    prop(t('Js.Inspect.LetterSpacing'), len(s.letterSpacing ?? 0), lenCopy(s.letterSpacing ?? 0)),
    prop(t('Js.Inspect.TextAlign'), t(TEXT_ALIGN_KEYS[s.align] ?? TEXT_ALIGN_KEYS.left), false));
  if (s.italic) { grid.append(prop(t('Js.Inspect.Style'), t('Js.Core.Italic'), false)); }
  if (s.case && s.case !== 'none') { grid.append(prop(t('Js.Inspect.Case'), t(CASE_KEYS[s.case]), false)); }
  if (s.decoration && s.decoration !== 'none') { grid.append(prop(t('Js.Inspect.Decoration'), t(DECORATION_KEYS[s.decoration]), false)); }
  const content = String(node.characters ?? '');
  const contentBox = el('div', { class: 'mf-inspect-content' });
  const textEl = el('p', { class: 'mf-inspect-content__text', text: content.length > 600 ? `${content.slice(0, 600)} …` : content });
  const copyContent = el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm' }, icon('copy'), el('span', { text: t('Js.Inspect.CopyText') }));
  copyContent.addEventListener('click', () => copyText(content, copyContent));
  contentBox.append(textEl, copyContent);
  return section('Js.Inspect.Typography', 'type', sample, grid, el('h4', { class: 'mf-inspect-sub', text: t('Js.Inspect.Content') }), contentBox);
}

function effectsSection(doc, node, state) {
  const effects = M.visibleEffects(node.effects);
  if (!effects.length) { return null; }
  const style = node.effectStyleId ? M.findStyle(doc, node.effectStyleId)?.style : null;
  const blocks = [];
  if (style) { blocks.push(el('span', { class: 'mf-inspect-color__style', text: style.name })); }
  for (const e of effects) {
    const grid = el('div', { class: 'mf-inspect-grid mf-inspect-grid--pairs' });
    if (e.type === 'dropShadow' || e.type === 'innerShadow') {
      grid.append(
        prop(t('Js.Inspect.X'), shown(e.x), px(e.x)), prop(t('Js.Inspect.Y'), shown(e.y), px(e.y)),
        prop(t('Js.Inspect.Blur'), shown(e.blur), px(e.blur)), prop(t('Js.Inspect.Spread'), shown(e.spread), px(e.spread)));
      const color = el('div', { class: 'mf-inspect-color' }, swatch({ type: 'solid', color: e.color, opacity: e.opacity }),
        el('div', { class: 'mf-inspect-color__body' }, el('div', { class: 'mf-inspect-color__line' }, copyable(formatColor(e.color, state.color === 'hex' ? 1 : e.opacity, state.color)),
          state.color === 'hex' ? el('span', { class: 'mf-inspect-color__alpha', text: `${Math.round((e.opacity ?? 0.25) * 100)} %` }) : null)));
      blocks.push(el('div', { class: 'mf-inspect-effect' },
        el('span', { class: 'mf-inspect-effect__name', text: t(EFFECT_KEYS[e.type]) }), color, grid,
        copyable(`box-shadow: ${shadowCss(e, e.type === 'innerShadow')};`, t('Js.Inspect.CopyCss'), 'mf-inspect-value--small')));
    } else {
      grid.append(prop(t('Js.Inspect.Blur'), shown(e.blur), px(e.blur)));
      blocks.push(el('div', { class: 'mf-inspect-effect' }, el('span', { class: 'mf-inspect-effect__name', text: t(EFFECT_KEYS[e.type]) }), grid));
    }
  }
  return section('Js.Inspect.Effects', 'shadow', ...blocks);
}

function colorsHeader(state) {
  return seg(COLOR_FORMATS.map(f => [f, f.toUpperCase()]), state.color, value => { state.color = value; keep(STORE_COLOR, value); state.redraw(); }, t('Js.Inspect.ColorFormat'));
}

function nodeSections(doc, node, state, opts) {
  const out = [];
  const head = el('header', { class: 'mf-inspect-head' });
  const titleRow = el('div', { class: 'mf-inspect-head__row' }, el('span', { class: 'mf-inspect-head__icon' }, icon(typeIcon(node.type, node))),
    el('div', { class: 'mf-inspect-head__text' },
      el('h2', { class: 'mf-inspect-head__name', text: node.name || M.typeName(node.type, node) }),
      el('span', { class: 'mf-inspect-head__type', text: M.typeName(node.type, node) })));
  head.append(titleRow);
  if (node.type === 'instance') {
    const component = node.componentId ? M.findNode(doc, node.componentId) : null;
    if (component) { head.append(el('p', { class: 'mf-inspect-note' }, icon('component'), el('span', { text: t('Js.Inspect.InstanceOf', component.name) }))); }
  } else if (node.virtual) {
    const host = M.findNode(doc, node.instanceId);
    if (host) { head.append(el('p', { class: 'mf-inspect-note' }, icon('instance'), el('span', { text: t('Js.Inspect.InsideInstance', host.name) }))); }
  }
  const crumbs = breadcrumb(doc, node.id, opts.onSelect);
  if (crumbs) { head.append(crumbs); }
  out.push(head);
  out.push(propertiesSection(doc, node, state));
  if (node.type !== 'group' && node.type !== 'line') {
    const fills = M.visiblePaints(node.fills);
    if (fills.length) {
      const s = section(node.type === 'text' ? 'Js.Inspect.TextColor' : 'Js.Inspect.Fill', 'paint-bucket', ...colorRows(doc, node.fills, node.fillStyleId, state.color, opts.imageUrl, opts));
      s.querySelector('.mf-inspect-section__title').append(colorsHeader(state));
      out.push(s);
    }
  }
  const stroke = strokeSection(doc, node, state, opts);
  if (stroke) { out.push(stroke); }
  if (node.type === 'text') { out.push(typographySection(doc, node, state)); }
  const effects = effectsSection(doc, node, state);
  if (effects) { out.push(effects); }
  out.push(codeSection(doc, node.id, state, opts));
  if (opts.allowExport) { out.push(assetsSection(doc, node, opts)); }
  return out;
}

function colorStyleRow(paint, name, state, opts) {
  const value = paint.type === 'solid'
    ? formatColor(paint.color, state.color === 'hex' ? 1 : paint.opacity ?? 1, state.color)
    : (paint.type === 'image' ? '' : (M.paintCss(paint) ?? ''));
  const alpha = paint.type === 'solid' && state.color === 'hex' && (paint.opacity ?? 1) < 1
    ? el('span', { class: 'mf-inspect-color__alpha', text: `${Math.round((paint.opacity ?? 1) * 100)} %` }) : null;
  let shownValue;
  if (paint.type === 'solid') { shownValue = el('div', { class: 'mf-inspect-color__line' }, copyable(value), alpha); }
  else if (paint.type === 'image') { shownValue = el('span', { class: 'mf-inspect-style__value', text: t(PAINT_KEYS.image) }); }
  else { shownValue = copyable(value, t(PAINT_KEYS[paint.type] ?? PAINT_KEYS.solid), 'mf-inspect-value--small'); }
  return el('div', { class: 'mf-inspect-style' }, swatch(paint, opts.imageUrl),
    el('div', { class: 'mf-inspect-style__body' }, name ? el('span', { class: 'mf-inspect-style__name', text: name }) : null, shownValue));
}

function textStyleRow(style, name) {
  const s = M.textStyleOf(style);
  const sample = el('span', { class: 'mf-inspect-type__sample mf-inspect-type__sample--sm', 'aria-hidden': 'true', text: 'Ag' });
  sample.style.setProperty('font-family', M.fontStack(s.fontFamily));
  sample.style.setProperty('font-weight', String(s.fontWeight));
  if (s.italic) { sample.style.setProperty('font-style', 'italic'); }
  return el('div', { class: 'mf-inspect-style' }, sample,
    el('div', { class: 'mf-inspect-style__body' },
      el('span', { class: 'mf-inspect-style__name', text: name || M.textStyleLabel(s) }),
      copyable(`font: ${tokenFont(s)};`, M.textStyleLabel(s), 'mf-inspect-value--small mf-inspect-value--muted')));
}

function overviewSections(doc, state, opts) {
  const out = [];
  out.push(el('header', { class: 'mf-inspect-head' },
    el('div', { class: 'mf-inspect-head__row' }, el('span', { class: 'mf-inspect-head__icon' }, icon('swatch-book')),
      el('div', { class: 'mf-inspect-head__text' },
        el('h2', { class: 'mf-inspect-head__name', text: opts.fileName || t('Js.Inspect.File') }),
        el('span', { class: 'mf-inspect-head__type', text: t('Js.Inspect.Styles') }))),
    el('p', { class: 'mf-inspect-hint' }, icon('mouse-pointer-click'), el('span', { text: opts.hint ?? t('Js.Inspect.SelectHint') }))));
  const styles = isObject(doc?.styles) ? doc.styles : {};
  const colors = (styles.colors ?? []).filter(s => isObject(s?.paint));
  const texts = (styles.texts ?? []).filter(s => isObject(s));
  const effects = (styles.effects ?? []).filter(s => Array.isArray(s?.effects));
  if (colors.length) {
    const s = section('Js.Inspect.ColorStyles', 'palette');
    s.querySelector('.mf-inspect-section__title').append(colorsHeader(state));
    s.append(el('div', { class: 'mf-inspect-styles' }, colors.map(c => colorStyleRow(c.paint, c.name, state, opts))));
    out.push(s);
  }
  if (texts.length) {
    const s = section('Js.Inspect.TextStyles', 'a-large-small');
    s.append(el('div', { class: 'mf-inspect-styles mf-inspect-styles--text' }, texts.map(x => textStyleRow(x.text, x.name))));
    out.push(s);
  }
  if (effects.length) {
    const s = section('Js.Inspect.EffectStyles', 'shadow');
    const list = el('div', { class: 'mf-inspect-styles' });
    for (const e of effects) {
      const value = effectValueCss(e.effects) ?? '';
      const chip = el('span', { class: 'mf-inspect-effect-chip', 'aria-hidden': 'true' });
      if (value && !value.startsWith('blur')) { chip.style.setProperty('--mf-shadow', value); }
      list.append(el('div', { class: 'mf-inspect-style' }, chip,
        el('div', { class: 'mf-inspect-style__body' }, el('span', { class: 'mf-inspect-style__name', text: e.name }), copyable(value, value, 'mf-inspect-value--small'))));
    }
    s.append(list);
    out.push(s);
  }
  if (!colors.length && !texts.length && !effects.length) {
    // no styles: what the file uses instead, so a developer still finds its palette and type scale
    const used = usedValues(doc);
    out.push(el('p', { class: 'mf-inspect-hint mf-inspect-hint--quiet', text: t('Js.Inspect.NoStyles') }));
    if (used.colors.length) {
      const s = section('Js.Inspect.ColorsInUse', 'palette');
      s.querySelector('.mf-inspect-section__title').append(colorsHeader(state));
      s.append(el('div', { class: 'mf-inspect-styles' }, used.colors.map(c => colorStyleRow(c.paint, null, state, opts))));
      out.push(s);
    }
    if (used.texts.length) {
      const s = section('Js.Inspect.TextsInUse', 'a-large-small');
      s.append(el('div', { class: 'mf-inspect-styles mf-inspect-styles--text' }, used.texts.map(x => textStyleRow(x.style, null))));
      out.push(s);
    }
  }
  out.push(codeSection(doc, null, state, opts));
  return out;
}

/**
 * The Inspect panel in `host`: for a layer its name and path, properties (size, position relative to its frame, rotation, radius,
 * opacity, auto layout), fill/text colour (hex/rgb/hsl, styles), stroke, typography (with the text), effects, code (CSS, HTML, React,
 * tokens; px or rem) and – with `allowExport` – the assets to download. Without a layer (`nodeId` null): the styles of the file and
 * its tokens. Options: imageUrl (images in the panel), codeImageUrl (absolute addresses for the code; default imageUrl), allowExport,
 * fileName, hint (the text without a layer), onSelect(id) (the path is clickable). Returns { update(doc, nodeId), destroy() }.
 */
export function renderInspectPanel(host, doc, nodeId, opts = {}) {
  const state = {
    unit: remember(STORE_UNIT, 'px', ['px', 'rem']),
    color: remember(STORE_COLOR, 'hex', COLOR_FORMATS),
    code: remember(STORE_CODE, 'css', CODE_TABS.map(([v]) => v)),
    tokens: remember(STORE_TOKENS, 'tokens-css', TOKEN_FORMATS.map(([v]) => v)),
    doc,
    nodeId,
    redraw: () => draw(),
  };
  const root = el('div', { class: 'mf-inspect' });
  host.replaceChildren(root);
  function draw() {
    const scroll = root.scrollTop;
    const node = state.nodeId != null ? M.findNode(state.doc, state.nodeId) : null;
    const parts = node?.type ? nodeSections(state.doc, node, state, opts) : overviewSections(state.doc, state, opts);
    root.replaceChildren(...parts);
    root.scrollTop = scroll;
  }
  draw();
  return {
    element: root,
    update(nextDoc = state.doc, nextId = state.nodeId) {
      const changedNode = nextId !== state.nodeId;
      state.doc = nextDoc;
      state.nodeId = nextId;
      draw();
      if (changedNode) { root.scrollTop = 0; }
    },
    destroy() { root.remove(); },
  };
}
