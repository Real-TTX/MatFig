// Layout of the design document (docs/FIG-FORMAT.md "Rules the editor keeps"): text measuring and line breaking, auto layout
// (horizontal/vertical, gap, padding, align incl. space-between, crossAlign incl. stretch, hug/fill/fixed on both axes, wrap),
// constraints when a parent without auto layout is resized, and instances (the children of a component placed for the instance).
// The results are stored coordinates: viewers, exports and the server only read x/y/width/height.
//
// Pure functions; text widths come from a measurer: in a browser a canvas 2D context (installCanvasMeasurer, installed on load),
// without a DOM (node tests, a worker) a deterministic estimate.
import * as M from './model.js';   // circular on purpose (model.js uses resolveInstanceTree): never use M at the top level here

// ---- text --------------------------------------------------------------------------------------------------------------------------

const NARROW = new Set([...' iIjl.,;:!|\'`()[]{}/\\-tfr']);
const WIDE = new Set([...'mwMW@%&']);

/** The estimate without a canvas: average advances per kind of character (deterministic, close to Inter/Arial). */
function estimateWidth(text, style) {
  const size = Number(style.fontSize) || 16;
  const weight = 1 + ((Number(style.fontWeight) || 400) - 400) / 2500;
  let units = 0;
  for (const ch of text) {
    if (ch === ' ') { units += 0.28; }
    else if (NARROW.has(ch)) { units += 0.3; }
    else if (WIDE.has(ch)) { units += 0.85; }
    else if (ch >= 'A' && ch <= 'Z') { units += 0.66; }
    else if (ch >= '0' && ch <= '9') { units += 0.56; }
    else { units += 0.53; }
  }
  return units * size * weight;
}

const estimateMetrics = style => {
  const size = Number(style.fontSize) || 16;
  return { ascent: size * 0.92, descent: size * 0.24 };
};

let measurer = { width: estimateWidth, metrics: estimateMetrics, name: 'estimate' };
const widthCache = new Map();
const metricsCache = new Map();

/**
 * Installs the text measurer: { width(text, style, font) → px without letter spacing, metrics(style, font) → { ascent, descent } }.
 * render.js installs a canvas measurer when it is loaded in a browser.
 */
export function setTextMeasurer({ width = null, metrics = null, name = 'custom' } = {}) {
  measurer = { width: width ?? estimateWidth, metrics: metrics ?? estimateMetrics, name };
  widthCache.clear();
  metricsCache.clear();
}

/** The name of the measurer in use ('estimate', 'canvas' …). */
export const textMeasurerName = () => measurer.name;

/** Forgets the measured widths (after fonts finished loading). */
export function clearTextCache() {
  widthCache.clear();
  metricsCache.clear();
}

/**
 * Measures texts with a canvas 2D context (the fonts of the system, as the SVG text uses them). Installed by itself when this module
 * loads in a browser, so sizes the store computes and the drawn text always agree. Returns false without a canvas (node).
 */
export function installCanvasMeasurer() {
  if (typeof document === 'undefined') { return false; }
  let ctx = null;
  try {
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx) { return false; }
  let current = '';
  const use = font => { if (current !== font) { ctx.font = font; current = font; } };
  setTextMeasurer({
    name: 'canvas',
    width: (text, style, font) => { use(font); return ctx.measureText(text).width; },
    metrics: (style, font) => {
      use(font);
      const m = ctx.measureText('Hg');
      const size = Number(style.fontSize) || 16;
      const ascent = m.fontBoundingBoxAscent;
      const descent = m.fontBoundingBoxDescent;
      if (ascent > 0 && descent >= 0) { return { ascent, descent }; }
      return { ascent: size * 0.92, descent: size * 0.24 };
    },
  });
  try { document.fonts?.addEventListener?.('loadingdone', () => { clearTextCache(); current = ''; }); } catch { /* old browsers */ }
  return true;
}
installCanvasMeasurer();

function runWidth(text, style, font) {
  if (!text) { return 0; }
  const key = `${font}\u0000${text}`;
  let w = widthCache.get(key);
  if (w === undefined) {
    w = measurer.width(text, style, font);
    if (widthCache.size > 40000) { widthCache.clear(); }
    widthCache.set(key, w);
  }
  const spacing = Number(style.letterSpacing) || 0;
  return spacing ? w + spacing * [...text].length : w;
}

function fontMetrics(style, font) {
  let m = metricsCache.get(font);
  if (!m) {
    m = measurer.metrics(style, font);
    metricsCache.set(font, m);
  }
  return m;
}

/** How a text node sizes itself: its autoResize, except that a text filling its auto layout parent's width wraps ('height'). */
export function textMode(node) {
  const mode = M.TEXT_AUTO_RESIZE.includes(node?.autoResize) ? node.autoResize : 'none';
  return mode === 'width' && node?.sizing?.horizontal === 'fill' ? 'height' : mode;
}

/** The width of a run of text in a style (letter spacing included). */
export function measureRun(text, style) {
  const s = M.textStyleOf(style);
  return runWidth(String(text ?? ''), s, M.fontCss(s));
}

/**
 * The lines of a text node: { lines: [{ text, width, x, top, baseline, paragraphEnd, words? }], width (the widest line),
 * height (all lines), lineHeight, boxWidth, boxHeight, ascent, descent, style, font }. Lines break at spaces when the node has a
 * fixed width (autoResize 'height' or 'none'); a word longer than the line breaks between characters. `width` overrides the box
 * width. Positions are in the node's coordinates (alignment and vertical alignment applied); justified lines carry `words` with x.
 */
export function layoutText(node, { width = null } = {}) {
  const style = M.textStyleOf(node);
  const font = M.fontCss(style);
  const lineHeight = M.lineHeightPx(style);
  const mode = textMode(node);
  const boxWidthIn = width ?? Math.max(0, Number(node.width) || 0);
  const maxWidth = mode === 'width' ? Infinity : boxWidthIn;
  const text = M.applyTextCase(node.characters ?? '', style.case);
  const measure = s => runWidth(s, style, font);
  const raw = [];
  const push = (lineText, paragraphEnd) => {
    const trimmed = lineText.replace(/\s+$/u, '');
    raw.push({ text: trimmed, width: measure(trimmed), paragraphEnd });
  };
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    const tokens = paragraph.match(/\s+|\S+\s*/gu) ?? [];
    if (!tokens.length) { push('', true); continue; }
    let line = '';
    let lineWidth = 0;
    for (const token of tokens) {
      const tokenTrimmed = token.replace(/\s+$/u, '');
      const full = measure(token);
      const bare = tokenTrimmed ? measure(tokenTrimmed) : 0;
      if (line && lineWidth + bare > maxWidth + 0.5) {
        push(line, false);
        line = '';
        lineWidth = 0;
        if (!tokenTrimmed) { continue; }   // spaces at a break vanish
      }
      if (!line && bare > maxWidth + 0.5 && maxWidth > 0 && Number.isFinite(maxWidth)) {
        // a word longer than the line: break it between characters
        let chunk = '';
        for (const ch of tokenTrimmed) {
          if (chunk && measure(chunk + ch) > maxWidth + 0.5) { push(chunk, false); chunk = ''; }
          chunk += ch;
        }
        line = chunk + token.slice(tokenTrimmed.length);
        lineWidth = measure(line);
        continue;
      }
      line += token;
      lineWidth += full;
    }
    push(line, true);
  }
  const contentWidth = raw.reduce((m, l) => Math.max(m, l.width), 0);
  const height = raw.length * lineHeight;
  const boxWidth = mode === 'width' ? contentWidth : boxWidthIn;
  const boxHeight = mode === 'none' ? Math.max(0, Number(node.height) || 0) : height;
  let offsetY = 0;
  if (mode === 'none') {
    if (node.verticalAlign === 'center') { offsetY = (boxHeight - height) / 2; }
    else if (node.verticalAlign === 'bottom') { offsetY = boxHeight - height; }
  }
  const { ascent, descent } = fontMetrics(style, font);
  const lines = raw.map((l, i) => {
    const top = offsetY + i * lineHeight;
    const baseline = top + (lineHeight - (ascent + descent)) / 2 + ascent;
    let x = 0;
    if (style.align === 'center') { x = (boxWidth - l.width) / 2; }
    else if (style.align === 'right') { x = boxWidth - l.width; }
    const line = { text: l.text, width: l.width, x, top, baseline, paragraphEnd: l.paragraphEnd };
    if (style.align === 'justify' && !l.paragraphEnd && /\s/.test(l.text.trim())) {
      const lead = /^\s*/u.exec(l.text)[0];
      const words = l.text.trim().split(/\s+/u);
      const widths = words.map(measure);
      const leadWidth = lead ? measure(lead) : 0;
      const gap = (boxWidth - leadWidth - widths.reduce((a, b) => a + b, 0)) / (words.length - 1);
      let cursor = leadWidth;
      line.words = words.map((w, k) => { const word = { text: w, x: cursor }; cursor += widths[k] + gap; return word; });
    }
    return line;
  });
  return { lines, width: contentWidth, height, lineHeight, boxWidth, boxHeight, ascent, descent, style, font };
}

/** The size a text node takes by its autoResize: { width, height } (a fixed text keeps its own). */
export function measureText(node) {
  const mode = textMode(node);
  if (mode === 'none') { return { width: Number(node.width) || 0, height: Number(node.height) || 0 }; }
  const layout = layoutText(node);
  if (mode === 'width') { return { width: ceil2(layout.width), height: M.round(layout.height) }; }
  return { width: Number(node.width) || 0, height: M.round(layout.height) };
}

const ceil2 = v => M.round(Math.ceil(v * 100 - 1e-6) / 100);

/** Gives a text node the size of its content (autoResize 'width' / 'height'). Returns true when the size changed. */
export function fitText(node) {
  if (node?.type !== 'text') { return false; }
  const mode = textMode(node);
  if (mode === 'none') { return false; }
  const size = measureText(node);
  const changed = size.width !== node.width || size.height !== node.height;
  node.width = size.width;
  node.height = size.height;
  return changed;
}

// ---- resizing and constraints ------------------------------------------------------------------------------------------------------

const sizingOf = (node, axis) => (node?.type === 'text' ? M.textSizing(node)[axis] : (node?.sizing?.[axis] ?? 'fixed'));

/**
 * Resizes a node and what depends on its size: a wrapping text measures its height again, an auto layout frame lays out its
 * children, a frame/component without auto layout moves and resizes its children by their constraints (unless
 * `constraints: false`), a group scales its children. Returns true when the size changed.
 */
export function resizeNode(node, width, height, { constraints = true } = {}) {
  if (!node) { return false; }
  const w0 = Number(node.width) || 0;
  const h0 = Number(node.height) || 0;
  const w = Math.max(0, M.round(width));
  const h = node.type === 'line' ? 0 : Math.max(0, M.round(height));
  if (w === w0 && h === h0) { return false; }
  node.width = w;
  node.height = h;
  if (node.type === 'text') {
    if (textMode(node) === 'height') { node.height = measureText(node).height; }
  } else if (node.type === 'group') {
    scaleChildren(node, w0, h0, w, h);
  } else if (M.isAutoLayout(node)) {
    layoutFrame(node);
  } else if (constraints && Array.isArray(node.children)) {
    for (const child of node.children) { applyConstraints(child, w0, h0, w, h); }
  }
  return true;
}

/** The contract's name: resizes a node and places its children by their constraints (see resizeNode). */
export function resizeWithConstraints(node, width, height) {
  return resizeNode(node, width, height, { constraints: true });
}

function scaleChildren(group, w0, h0, w, h) {
  const sx = w0 > 0 ? w / w0 : 1;
  const sy = h0 > 0 ? h / h0 : 1;
  for (const child of group.children ?? []) {
    child.x = M.round((Number(child.x) || 0) * sx);
    child.y = M.round((Number(child.y) || 0) * sy);
    resizeNode(child, (Number(child.width) || 0) * sx, (Number(child.height) || 0) * sy);
  }
}

/**
 * Moves/resizes one child of a parent (without auto layout) that was resized from w0 × h0 to w1 × h1, by the child's
 * constraints: left/top keep the distance to the start, right/bottom to the end, center keeps the offset of the centre,
 * stretch keeps both distances (the child resizes), scale keeps the proportions.
 */
export function applyConstraints(child, w0, h0, w1, h1) {
  if (!child) { return false; }
  const c = child.constraints ?? {};
  let x = Number(child.x) || 0;
  let y = Number(child.y) || 0;
  let width = Number(child.width) || 0;
  let height = Number(child.height) || 0;
  const dw = w1 - w0;
  const dh = h1 - h0;
  switch (c.horizontal) {
    case 'right': x += dw; break;
    case 'center': x += dw / 2; break;
    case 'stretch': width = Math.max(0, width + dw); break;
    case 'scale': if (w0 > 0) { const f = w1 / w0; x *= f; width *= f; } break;
    default: break;
  }
  switch (c.vertical) {
    case 'bottom': y += dh; break;
    case 'center': y += dh / 2; break;
    case 'stretch': height = Math.max(0, height + dh); break;
    case 'scale': if (h0 > 0) { const f = h1 / h0; y *= f; height *= f; } break;
    default: break;
  }
  const moved = M.round(x) !== child.x || M.round(y) !== child.y;
  child.x = M.round(x);
  child.y = M.round(y);
  const resized = resizeNode(child, width, height);
  return moved || resized;
}

/** Applies the constraints of every child of a container resized from w0 × h0 to its current size. */
export function applyConstraintsToChildren(node, w0, h0) {
  let changed = false;
  if (!Array.isArray(node?.children) || M.isAutoLayout(node)) { return false; }
  for (const child of node.children) { changed = applyConstraints(child, w0, h0, Number(node.width) || 0, Number(node.height) || 0) || changed; }
  return changed;
}

// ---- auto layout -------------------------------------------------------------------------------------------------------------------

/** The padding of a layout as [top, right, bottom, left] (a number means all four). */
export function paddingOf(layout) {
  const p = layout?.padding;
  if (Array.isArray(p)) { return [0, 1, 2, 3].map(i => Math.max(0, Number(p[i]) || 0)); }
  const v = Math.max(0, Number(p) || 0);
  return [v, v, v, v];
}

/** The children an auto layout places (hidden ones take no space). */
export const flowChildren = frame => (frame?.children ?? []).filter(c => c && c.visible !== false);

/** Moves a node so that the box around its rotation starts at (bx, by) in its parent's coordinates. */
function placeBoxAt(node, bx, by) {
  const b = M.rotatedBounds(node);
  node.x = M.round((Number(node.x) || 0) + bx - b.x);
  node.y = M.round((Number(node.y) || 0) + by - b.y);
}

function signature(frame) {
  let s = `${frame.width},${frame.height}`;
  for (const c of frame.children ?? []) { s += `|${c.x},${c.y},${c.width},${c.height}`; }
  return s;
}

/**
 * Lays out the children of one auto layout frame (frame or component with layout.mode horizontal/vertical) and gives the frame its
 * hug size. Children that change size (fill, stretch) lay out their own children again (top-down). Nested auto layout frames are
 * expected to be laid out already (use layoutDeep for a whole subtree). Returns true when anything moved or resized.
 */
export function layoutFrame(frame) {
  if (!M.isAutoLayout(frame)) { return false; }
  const before = signature(frame);
  const L = frame.layout;
  const horizontal = L.mode === 'horizontal';
  const [pt, pr, pb, pl] = paddingOf(L);
  const gap = Number(L.gap) || 0;
  const mainKey = horizontal ? 'horizontal' : 'vertical';
  const crossKey = horizontal ? 'vertical' : 'horizontal';
  const MAIN = horizontal ? 'width' : 'height';
  const CROSS = horizontal ? 'height' : 'width';
  const padMain = horizontal ? [pl, pr] : [pt, pb];
  const padCross = horizontal ? [pt, pb] : [pl, pr];
  const mainHug = frame.sizing?.[mainKey] === 'hug';
  const crossHug = frame.sizing?.[crossKey] === 'hug';
  const items = flowChildren(frame);
  const ext = n => { const b = M.rotatedBounds(n); return horizontal ? { main: b.width, cross: b.height } : { main: b.height, cross: b.width }; };
  const setMain = (n, v) => (horizontal ? resizeNode(n, v, n.height) : resizeNode(n, n.width, v));
  const setCross = (n, v) => (horizontal ? resizeNode(n, n.width, v) : resizeNode(n, v, n.height));
  const stretches = n => sizingOf(n, crossKey) === 'fill' || (L.crossAlign === 'stretch' && sizingOf(n, crossKey) !== 'hug');

  if (L.wrap) {
    layoutWrapped(frame, { items, ext, setCross, stretches, horizontal, gap, padMain, padCross, mainHug, crossHug, MAIN, CROSS });
    return signature(frame) !== before;
  }

  // 1. the cross axis: stretch and fill take the inner cross size (of the hugging frame: the largest other child)
  const sizeCross = () => {
    let inner = (Number(frame[CROSS]) || 0) - padCross[0] - padCross[1];
    if (crossHug) {
      const others = items.filter(n => !stretches(n));
      inner = (others.length ? others : items).reduce((m, n) => Math.max(m, ext(n).cross), 0);
    }
    for (const n of items) {
      if (stretches(n) && inner >= 0) { setCross(n, inner); }
    }
  };
  // 2. the main axis: fill children share what the others leave free
  const sizeMain = () => {
    if (mainHug) { return; }
    const fills = items.filter(n => sizingOf(n, mainKey) === 'fill');
    if (!fills.length) { return; }
    const fixed = items.filter(n => sizingOf(n, mainKey) !== 'fill').reduce((s, n) => s + ext(n).main, 0);
    const free = (Number(frame[MAIN]) || 0) - padMain[0] - padMain[1] - fixed - gap * Math.max(0, items.length - 1);
    const each = Math.max(0, free / fills.length);
    for (const n of fills) { setMain(n, each); }
  };
  // widths first: a wrapping text's height follows its width
  if (horizontal) { sizeMain(); sizeCross(); } else { sizeCross(); sizeMain(); }

  // 3. hug sizes
  const exts = items.map(ext);
  const sumMain = exts.reduce((s, e) => s + e.main, 0);
  if (mainHug) { frame[MAIN] = M.round(sumMain + gap * Math.max(0, items.length - 1) + padMain[0] + padMain[1]); }
  if (crossHug) {
    const maxCross = exts.reduce((m, e) => Math.max(m, e.cross), 0);
    frame[CROSS] = M.round(maxCross + padCross[0] + padCross[1]);
  }

  // 4. positions
  const innerMain = (Number(frame[MAIN]) || 0) - padMain[0] - padMain[1];
  const innerCross = (Number(frame[CROSS]) || 0) - padCross[0] - padCross[1];
  const total = sumMain + gap * Math.max(0, items.length - 1);
  let cursor = padMain[0];
  let spacing = gap;
  if (L.align === 'center') { cursor += (innerMain - total) / 2; }
  else if (L.align === 'end') { cursor += innerMain - total; }
  else if (L.align === 'space-between' && items.length > 1) { spacing = Math.max(gap, (innerMain - sumMain) / (items.length - 1)); }
  items.forEach((n, i) => {
    const e = exts[i];
    let cross = padCross[0];
    if (L.crossAlign === 'center') { cross += (innerCross - e.cross) / 2; }
    else if (L.crossAlign === 'end') { cross += innerCross - e.cross; }
    if (horizontal) { placeBoxAt(n, cursor, cross); } else { placeBoxAt(n, cross, cursor); }
    cursor += e.main + spacing;
  });
  return signature(frame) !== before;
}

function layoutWrapped(frame, o) {
  const { items, ext, setCross, stretches, horizontal, gap, padMain, padCross, mainHug, crossHug, MAIN, CROSS } = o;
  const L = frame.layout;
  const innerMainFixed = (Number(frame[MAIN]) || 0) - padMain[0] - padMain[1];
  const limit = mainHug ? Infinity : innerMainFixed;
  const lines = [];
  let line = { items: [], main: 0, cross: 0 };
  for (const n of items) {
    const e = ext(n);
    if (line.items.length && line.main + gap + e.main > limit + 0.01) { lines.push(line); line = { items: [], main: 0, cross: 0 }; }
    line.main += (line.items.length ? gap : 0) + e.main;
    line.cross = Math.max(line.cross, e.cross);
    line.items.push(n);
  }
  if (line.items.length) { lines.push(line); }
  // stretch within a line
  for (const l of lines) {
    for (const n of l.items) { if (stretches(n)) { setCross(n, l.cross); } }
  }
  const widest = lines.reduce((m, l) => Math.max(m, l.main), 0);
  const crossTotal = lines.reduce((s, l) => s + l.cross, 0) + gap * Math.max(0, lines.length - 1);
  if (mainHug) { frame[MAIN] = M.round(widest + padMain[0] + padMain[1]); }
  if (crossHug) { frame[CROSS] = M.round(crossTotal + padCross[0] + padCross[1]); }
  const innerMain = (Number(frame[MAIN]) || 0) - padMain[0] - padMain[1];
  let crossCursor = padCross[0];
  for (const l of lines) {
    const exts = l.items.map(ext);
    const sum = exts.reduce((s, e) => s + e.main, 0);
    const total = sum + gap * Math.max(0, l.items.length - 1);
    let cursor = padMain[0];
    let spacing = gap;
    if (L.align === 'center') { cursor += (innerMain - total) / 2; }
    else if (L.align === 'end') { cursor += innerMain - total; }
    else if (L.align === 'space-between' && l.items.length > 1) { spacing = Math.max(gap, (innerMain - sum) / (l.items.length - 1)); }
    l.items.forEach((n, i) => {
      const e = exts[i];
      let cross = crossCursor;
      if (L.crossAlign === 'center') { cross += (l.cross - e.cross) / 2; }
      else if (L.crossAlign === 'end') { cross += l.cross - e.cross; }
      if (horizontal) { placeBoxAt(n, cursor, cross); } else { placeBoxAt(n, cross, cursor); }
      cursor += e.main + spacing;
    });
    crossCursor += l.cross + gap;
  }
}

/**
 * Lays out a whole subtree bottom-up: texts take their size (unless `fitTexts: false`), groups fit their children, auto layout
 * frames place theirs (inner frames first, so hugging works through any depth); with `doc`, hugging instances take the size of
 * their component's layout. Returns true when anything changed.
 */
export function layoutDeep(node, { fitTexts = true, doc = null } = {}) {
  if (!node) { return false; }
  let changed = false;
  if (Array.isArray(node.children)) {
    for (const child of node.children) { changed = layoutDeep(child, { fitTexts, doc }) || changed; }
  }
  if (node.type === 'text' && fitTexts) { changed = fitText(node) || changed; }
  if (node.type === 'instance' && doc) { changed = fitInstance(doc, node) || changed; }
  if (M.isAutoLayout(node)) { changed = layoutFrame(node) || changed; }
  else if (node.type === 'group') { changed = M.fitGroup(node) || changed; }
  return changed;
}

/** Lays out an auto layout frame (its whole subtree) and then its ancestors. Returns true when anything changed. */
export function applyAutoLayout(doc, frameId) {
  const node = M.findNode(doc, frameId);
  if (!node || M.isVirtualId(frameId)) { return false; }
  const changed = layoutDeep(node, { doc });
  return relayoutAncestors(doc, frameId) || changed;
}

/**
 * After a node changed: the node itself (a text fits, an auto layout frame lays out, a group fits) and every ancestor upwards
 * (auto layout frames lay out, groups fit), deepest first. Returns true when anything changed.
 */
export function relayoutAncestors(doc, nodeId) {
  if (M.isVirtualId(nodeId)) { return false; }
  const path = M.pathTo(doc, nodeId).filter(n => n.type);
  let changed = false;
  for (let i = path.length - 1; i >= 0; i--) {
    const n = path[i];
    if (i === path.length - 1 && n.type === 'text') { changed = fitText(n) || changed; }
    if (n.type === 'instance') { changed = fitInstance(doc, n) || changed; }
    if (M.isAutoLayout(n)) { changed = layoutFrame(n) || changed; }
    else if (n.type === 'group') { changed = M.fitGroup(n) || changed; }
  }
  return changed;
}

/** Lays out every page of a document (after the AI or an import): texts, auto layout, groups, hugging instances. */
export function relayoutAll(doc, { fitTexts = true } = {}) {
  let changed = false;
  for (const page of doc?.pages ?? []) {
    for (const node of page.children ?? []) { changed = layoutDeep(node, { fitTexts, doc }) || changed; }
  }
  return changed;
}

/**
 * What Shift+A makes of nodes (siblings, in their parent's coordinates): { mode, gap, crossAlign, order (the nodes in flow order) }.
 * Side by side → horizontal, else vertical; the gap is the median distance; the cross alignment is the one the nodes share.
 */
export function inferAutoLayout(nodes) {
  const list = nodes.filter(Boolean);
  const boxes = list.map(n => ({ n, b: M.rotatedBounds(n) }));
  const span = M.unionBoxes(boxes.map(x => x.b)) ?? { width: 0, height: 0 };
  const maxW = boxes.reduce((m, x) => Math.max(m, x.b.width), 0);
  const maxH = boxes.reduce((m, x) => Math.max(m, x.b.height), 0);
  const horizontal = list.length <= 1 ? true : span.width - maxW >= span.height - maxH;
  const start = x => (horizontal ? x.b.x : x.b.y);
  const size = x => (horizontal ? x.b.width : x.b.height);
  boxes.sort((a, b) => start(a) - start(b));
  const gaps = [];
  for (let i = 1; i < boxes.length; i++) { gaps.push(start(boxes[i]) - (start(boxes[i - 1]) + size(boxes[i - 1]))); }
  gaps.sort((a, b) => a - b);
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
  const crossStart = x => (horizontal ? x.b.y : x.b.x);
  const crossSize = x => (horizontal ? x.b.height : x.b.width);
  const same = f => boxes.every(x => Math.abs(f(x) - f(boxes[0])) < 0.5);
  let crossAlign = 'start';
  if (boxes.length > 1) {
    if (same(crossStart)) { crossAlign = 'start'; }
    else if (same(x => crossStart(x) + crossSize(x) / 2)) { crossAlign = 'center'; }
    else if (same(x => crossStart(x) + crossSize(x))) { crossAlign = 'end'; }
  }
  return { mode: horizontal ? 'horizontal' : 'vertical', gap: Math.max(0, M.round(median, 0)), crossAlign, order: boxes.map(x => x.n) };
}

// ---- instances ---------------------------------------------------------------------------------------------------------------------

function storedChain(doc, instance) {
  if (Array.isArray(instance.chain)) { return instance.chain; }
  return M.pathTo(doc, instance.id).filter(n => n.type === 'component').map(n => n.id);
}

function applyOverride(node, o) {
  if (!o || typeof o !== 'object') { return false; }
  let textChanged = false;
  if (o.characters !== undefined && node.type === 'text') { node.characters = String(o.characters ?? ''); textChanged = true; }
  if (Array.isArray(o.fills)) { node.fills = M.clone(o.fills); node.fillStyleId = null; }
  if (Array.isArray(o.strokes)) { node.strokes = M.clone(o.strokes); node.strokeStyleId = null; }
  if (typeof o.visible === 'boolean') { node.visible = o.visible; }
  if (o.text && typeof o.text === 'object' && node.type === 'text') { node.text = { ...M.textStyleOf(node), ...M.clone(o.text) }; node.textStyleId = null; textChanged = true; }
  if (o.opacity != null && Number.isFinite(Number(o.opacity))) { node.opacity = M.clamp(Number(o.opacity), 0, 1); }
  return textChanged;
}

const missingResult = (instance, reason) => ({
  children: [], width: Number(instance?.width) || 0, height: Number(instance?.height) || 0, component: null,
  index: new Map(), missing: reason,
});

/**
 * The content of an instance: { children (virtual nodes), width, height (the hug size when the instance hugs), component,
 * index (Map virtual id → { node, parent (null = the instance) }), missing (false | 'component' | 'cycle') }.
 * The children are a deep copy of the component's children with ids "<instanceId>/<id>", the marks `virtual`, `sourceId` and
 * `instanceId`, the overrides of the instance applied (texts measured again), placed for the instance size: by the component's
 * auto layout, else by their constraints. Nested instances stay instances (resolved when they are drawn); overrides of the outer
 * instance for "<nestedId>/<id>" go to them. Never store the result (store.detachInstance makes stored nodes of it).
 */
export function resolveInstanceTree(doc, instance) {
  if (!instance || instance.type !== 'instance') { return missingResult(instance, 'component'); }
  const component = instance.componentId ? M.findNode(doc, instance.componentId) : null;
  if (!component || component.type !== 'component' || M.isVirtualId(instance.componentId)) { return missingResult(instance, 'component'); }
  const chain = storedChain(doc, instance);
  if (chain.includes(component.id) || chain.length > 24) { return missingResult(instance, 'cycle'); }
  const prefix = instance.id;
  const overrides = instance.overrides && typeof instance.overrides === 'object' ? instance.overrides : {};
  const root = M.clone(component);
  const index = new Map();
  const overriddenTexts = [];
  const mark = (parent, isRoot) => {
    for (const child of parent.children ?? []) {
      if (!child) { continue; }
      const sourceId = child.id;
      child.id = `${prefix}${M.VIRTUAL_SEPARATOR}${sourceId}`;
      child.virtual = true;
      child.sourceId = sourceId;
      child.instanceId = prefix;
      if (applyOverride(child, overrides[sourceId])) { overriddenTexts.push(child); }
      if (child.type === 'instance') {
        const nested = {};
        const lead = `${sourceId}${M.VIRTUAL_SEPARATOR}`;
        for (const [key, value] of Object.entries(overrides)) {
          if (key.startsWith(lead)) {
            const inner = key.slice(lead.length);
            nested[inner] = { ...(child.overrides?.[inner] ?? {}), ...M.clone(value) };
          }
        }
        child.overrides = { ...(child.overrides ?? {}), ...nested };
        child.chain = [...chain, component.id];
      }
      index.set(child.id, { node: child, parent: isRoot ? null : parent });
      if (Array.isArray(child.children)) { mark(child, false); }
    }
  };
  mark(root, true);
  for (const text of overriddenTexts) { fitText(text); }
  const w0 = Number(component.width) || 0;
  const h0 = Number(component.height) || 0;
  root.width = Number(instance.width) || 0;
  root.height = Number(instance.height) || 0;
  root.sizing = M.clone(instance.sizing ?? component.sizing ?? { horizontal: 'fixed', vertical: 'fixed' });
  if (M.isAutoLayout(root)) {
    layoutDeep(root, { fitTexts: false });
  } else {
    for (const child of root.children ?? []) { layoutDeep(child, { fitTexts: false }); }
    if (w0 !== root.width || h0 !== root.height) {
      for (const child of root.children ?? []) { applyConstraints(child, w0, h0, root.width, root.height); }
    }
  }
  return { children: root.children ?? [], width: root.width, height: root.height, component, index, missing: false };
}

/** The virtual children of an instance (see resolveInstanceTree). */
export function resolveInstance(doc, instance) {
  return resolveInstanceTree(doc, instance).children;
}

/** Gives a hugging instance the size of its component's layout. Returns true when the size changed. */
export function fitInstance(doc, instance) {
  if (instance?.type !== 'instance') { return false; }
  const hugs = instance.sizing?.horizontal === 'hug' || instance.sizing?.vertical === 'hug';
  if (!hugs) { return false; }
  const tree = resolveInstanceTree(doc, instance);
  if (tree.missing) { return false; }
  const w = instance.sizing?.horizontal === 'hug' ? M.round(tree.width) : instance.width;
  const h = instance.sizing?.vertical === 'hug' ? M.round(tree.height) : instance.height;
  const changed = w !== instance.width || h !== instance.height;
  instance.width = w;
  instance.height = h;
  return changed;
}

/**
 * Changes the overrides of the node a virtual id names (allowed fields: characters, fills, strokes, visible, text, opacity; a null
 * value removes that override). Changes the stored instance in place (call inside store.apply). Returns true when it could.
 */
export function setOverride(doc, virtualId, patch) {
  const target = M.overrideTarget(virtualId);
  if (!target) { return false; }
  const instance = M.findNode(doc, target.instanceId);
  if (!instance || instance.type !== 'instance') { return false; }
  if (!instance.overrides || typeof instance.overrides !== 'object') { instance.overrides = {}; }
  const current = { ...(instance.overrides[target.key] ?? {}) };
  for (const [field, value] of Object.entries(patch ?? {})) {
    if (!M.OVERRIDE_FIELDS.includes(field)) { continue; }
    if (value === null || value === undefined) { delete current[field]; }
    else if (field === 'text') { current.text = { ...(current.text ?? {}), ...M.clone(value) }; }
    else { current[field] = M.clone(value); }
  }
  if (Object.keys(current).length) { instance.overrides[target.key] = current; } else { delete instance.overrides[target.key]; }
  return true;
}

/** Removes the overrides of an instance: all, or those of one key (and of the nodes inside a nested instance with that key). */
export function resetOverrides(doc, instanceId, key = null) {
  const instance = M.findNode(doc, instanceId);
  if (!instance || instance.type !== 'instance') { return false; }
  if (key == null) { instance.overrides = {}; return true; }
  for (const k of Object.keys(instance.overrides ?? {})) {
    if (k === key || k.startsWith(`${key}${M.VIRTUAL_SEPARATOR}`)) { delete instance.overrides[k]; }
  }
  return true;
}

/**
 * A stored frame that looks like an instance (detach): the instance's own fields (its id too), the component's layout, the resolved
 * children as stored nodes with new ids (nested instances stay instances). A missing component gives a frame without children.
 */
export function instanceToFrame(doc, instance) {
  const tree = resolveInstanceTree(doc, instance);
  const keep = [
    'id', 'name', 'x', 'y', 'rotation', 'visible', 'locked', 'opacity', 'blendMode', 'fills', 'strokes', 'strokeWidth', 'strokeAlign',
    'strokeDash', 'cornerRadius', 'effects', 'fillStyleId', 'strokeStyleId', 'effectStyleId', 'constraints', 'sizing', 'prototype',
    'exports', 'clipContent',
  ];
  const props = {};
  for (const k of keep) { if (instance[k] !== undefined) { props[k] = M.clone(instance[k]); } }
  const frame = M.newNode('frame', props);
  frame.width = M.round(tree.width);
  frame.height = M.round(tree.height);
  frame.layout = M.clone(tree.component?.layout ?? M.DEFAULT_LAYOUT);
  frame.children = M.cloneWithNewIds(tree.children);
  return frame;
}
