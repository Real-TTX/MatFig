// The document as SVG (docs/EDITOR.md "render.js"): every node type and paint, strokes inside/center/outside, dashes, corner radii,
// shadows and blurs, opacity, blend modes, clipping, rotation, text with line breaking, polygons and stars, line ends, instances,
// layout grids. Two outputs from one description: DOM elements for the editor and the viewer (CSP-safe: presentation attributes,
// styles through the CSSOM) and an SVG string for exports and thumbnails (images inlined as data URLs on request).
//
// Every node is a <g data-id="…" data-type="…"> with its own transform (translate + rotate) in its parent, its <defs> inside it
// (ids unique per render: several renders on a page never collide), so one subtree can be drawn again on its own (renderNode,
// updatePage). Hidden nodes leave an empty <g data-id display="none"> as their place.
import * as M from './model.js';
import * as L from './layout.js';
import { t } from './texts.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
let renderCount = 0;
let defCount = 0;

// ---- the text measurer ------------------------------------------------------------------------------------------------------------

/** The canvas text measurer lives in layout.js (installed there when it loads in a browser). */
export { installCanvasMeasurer } from './layout.js';

// ---- a small description of SVG: one source for DOM and string -------------------------------------------------------------------

const h = (tag, attrs = {}, children = [], style = null) => ({ tag, attrs, children, style });
const textNode = value => ({ text: String(value) });
const n3 = v => M.round(v, 3);

function toDom(v) {
  if (v.text !== undefined) { return document.createTextNode(v.text); }
  const el = document.createElementNS(SVG_NS, v.tag);
  for (const [key, value] of Object.entries(v.attrs)) {
    if (value === null || value === undefined || value === false) { continue; }
    if (key === 'xml:space') { el.setAttributeNS(XML_NS, 'xml:space', String(value)); }
    else if (key !== 'xmlns') { el.setAttribute(key, String(value)); }
  }
  if (v.style) {
    for (const [key, value] of Object.entries(v.style)) { el.style.setProperty(key, value); }
  }
  for (const child of v.children) {
    if (child) { el.appendChild(toDom(child)); }
  }
  return el;
}

const escapeText = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = s => escapeText(s).replace(/"/g, '&quot;');

function toMarkup(v) {
  if (v.text !== undefined) { return escapeText(v.text); }
  let out = `<${v.tag}`;
  for (const [key, value] of Object.entries(v.attrs)) {
    if (value === null || value === undefined || value === false) { continue; }
    out += ` ${key}="${escapeAttr(value)}"`;
  }
  if (v.style && Object.keys(v.style).length) {
    out += ` style="${escapeAttr(Object.entries(v.style).map(([k, val]) => `${k}:${val}`).join(';'))}"`;
  }
  const kids = v.children.filter(Boolean);
  if (!kids.length) { return `${out}/>`; }
  return `${out}>${kids.map(toMarkup).join('')}</${v.tag}>`;
}

// ---- the render context ------------------------------------------------------------------------------------------------------------

function context(doc, opts = {}) {
  const scope = opts.scope ?? `mf${++renderCount}`;
  return {
    doc,
    opts,
    scope,
    imageUrl: opts.imageUrl ?? '/img/{id}',
    images: opts.images ?? null,               // Map id → data URL (exports)
    grids: !!opts.grids,
    showHidden: !!opts.showHidden,
    placeholders: opts.placeholders !== false,
    backgroundBlur: opts.backgroundBlur !== false,
    def: () => `${scope}-d${++defCount}`,
  };
}

const elementId = (ctx, id) => `${ctx.scope}-n-${String(id).replace(/\//g, '.')}`;
const fillId = (ctx, id) => `${ctx.scope}-f-${String(id).replace(/\//g, '.')}`;

// ---- images ------------------------------------------------------------------------------------------------------------------------

const naturalSizes = new Map();   // href → { width, height } | 'loading'

/** The natural size of an image (opts.imageSize, else measured once per address), or null while it is not known yet. */
function imageSize(ctx, id, href) {
  const given = ctx.opts.imageSize?.(id);
  if (given?.width > 0 && given?.height > 0) { return given; }
  const known = naturalSizes.get(href);
  if (known && known !== 'loading') { return known; }
  if (!known && typeof Image !== 'undefined' && href) {
    naturalSizes.set(href, 'loading');
    const img = new Image();
    img.onload = () => {
      naturalSizes.set(href, { width: img.naturalWidth || 100, height: img.naturalHeight || 100 });
      ctx.opts.onImageLoad?.(id);
    };
    img.onerror = () => { naturalSizes.set(href, { width: 100, height: 100 }); };
    img.src = href;
  }
  return null;
}

function imageHrefOf(ctx, id) {
  return ctx.images?.get(id) ?? ctx.images?.get(String(id)) ?? M.imageHref(ctx.imageUrl, id);
}

// ---- paints ------------------------------------------------------------------------------------------------------------------------

function stopsV(paint) {
  const stops = M.sortedStops(paint);
  if (!stops.length) { return [h('stop', { offset: 0, 'stop-color': '#000000' })]; }
  return stops.map(s => h('stop', { offset: n3(s.pos), 'stop-color': s.color, 'stop-opacity': s.opacity < 1 ? n3(s.opacity) : null }));
}

/** A paint as an SVG paint value: { value: '#hex' | 'url(#id)', opacity } (definitions go to defs). */
function paintValue(ctx, paint, box, defs) {
  const opacity = M.clamp(Number(paint.opacity ?? 1), 0, 1);
  const w = Math.max(Number(box.width) || 0, 0.01);
  const hgt = Math.max(Number(box.height) || 0, 0.01);
  switch (paint.type) {
    case 'linear': {
      const id = ctx.def();
      const line = M.gradientLine(Number(paint.angle ?? 180), w, hgt);
      defs.push(h('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: n3(line.x1), y1: n3(line.y1), x2: n3(line.x2), y2: n3(line.y2) }, stopsV(paint)));
      return { value: `url(#${id})`, opacity };
    }
    case 'radial': {
      const id = ctx.def();
      defs.push(h('radialGradient', {
        id, gradientUnits: 'userSpaceOnUse', cx: 0, cy: 0, r: 1,
        gradientTransform: `translate(${n3(w / 2)} ${n3(hgt / 2)}) scale(${n3(w / 2)} ${n3(hgt / 2)})`,
      }, stopsV(paint)));
      return { value: `url(#${id})`, opacity };
    }
    case 'image': {
      if (paint.imageId == null) { return { value: '#e3e3e3', opacity }; }
      const id = ctx.def();
      const href = imageHrefOf(ctx, paint.imageId);
      // a tile needs the natural size; until it is known (onImageLoad draws again) the image covers the shape
      const size = paint.scaleMode === 'tile' ? imageSize(ctx, paint.imageId, href) : null;
      if (size) {
        defs.push(h('pattern', { id, patternUnits: 'userSpaceOnUse', x: 0, y: 0, width: n3(size.width), height: n3(size.height) }, [
          h('image', { href, x: 0, y: 0, width: n3(size.width), height: n3(size.height), preserveAspectRatio: 'none' }),
        ]));
      } else {
        const ratio = paint.scaleMode === 'fit' ? 'xMidYMid meet' : paint.scaleMode === 'stretch' ? 'none' : 'xMidYMid slice';
        defs.push(h('pattern', { id, patternUnits: 'userSpaceOnUse', x: 0, y: 0, width: n3(w), height: n3(hgt) }, [
          h('image', { href, x: 0, y: 0, width: n3(w), height: n3(hgt), preserveAspectRatio: ratio }),
        ]));
      }
      return { value: `url(#${id})`, opacity };
    }
    default:
      return { value: M.normalizeHex(paint.color) ?? '#000000', opacity };
  }
}

// ---- geometry ----------------------------------------------------------------------------------------------------------------------

/** The outline element of a node with extra attributes (fill/stroke). */
function shapeV(node, attrs) {
  const w = Math.max(0, Number(node.width) || 0);
  const hgt = Math.max(0, Number(node.height) || 0);
  switch (node.type) {
    case 'ellipse':
      return h('ellipse', { cx: n3(w / 2), cy: n3(hgt / 2), rx: n3(w / 2), ry: n3(hgt / 2), ...attrs });
    case 'line':
      return h('line', { x1: 0, y1: 0, x2: n3(w), y2: 0, ...attrs });
    case 'rect': case 'frame': case 'component': case 'instance': {
      const r = M.cornerRadii(node);
      if (r[0] === r[1] && r[1] === r[2] && r[2] === r[3]) {
        return h('rect', { x: 0, y: 0, width: n3(w), height: n3(hgt), rx: r[0] > 0 ? n3(r[0]) : null, ...attrs });
      }
      return h('path', { d: M.roundedRectPath(w, hgt, r), ...attrs });
    }
    case 'group':
    case 'text':
      return h('rect', { x: 0, y: 0, width: n3(w), height: n3(hgt), ...attrs });
    default:
      return h('path', { d: M.shapePath(node), ...attrs });
  }
}

function fillsV(ctx, node, defs) {
  const out = [];
  for (const paint of M.visiblePaints(node.fills)) {
    const p = paintValue(ctx, paint, node, defs);
    out.push(shapeV(node, { fill: p.value, 'fill-opacity': p.opacity < 1 ? n3(p.opacity) : null }));
  }
  return out;
}

function strokeAttrs(node, align) {
  const sw = Math.max(0, Number(node.strokeWidth) || 0);
  const dash = Array.isArray(node.strokeDash) && node.strokeDash.some(v => Number(v) > 0)
    ? node.strokeDash.map(v => n3(Math.max(0, Number(v) || 0))).join(' ')
    : null;
  return {
    fill: 'none',
    'stroke-width': n3(align === 'center' ? sw : sw * 2),
    'stroke-dasharray': dash,
    'stroke-linejoin': 'miter',
    'stroke-miterlimit': 4,
    'stroke-linecap': node.type === 'line' || node.type === 'path' ? 'butt' : null,
  };
}

function strokesV(ctx, node, defs) {
  const paints = M.visiblePaints(node.strokes);
  const sw = Number(node.strokeWidth) || 0;
  if (!paints.length || sw <= 0) { return []; }
  const align = M.isOpenShape(node) ? 'center' : (M.STROKE_ALIGNS.includes(node.strokeAlign) ? node.strokeAlign : 'inside');
  const box = { width: Number(node.width) || 0, height: node.type === 'line' ? Math.max(sw, 1) : Number(node.height) || 0 };
  const base = strokeAttrs(node, align);
  const layers = paints.map(paint => {
    const p = paintValue(ctx, paint, box, defs);
    return shapeV(node, { ...base, stroke: p.value, 'stroke-opacity': p.opacity < 1 ? n3(p.opacity) : null });
  });
  const out = [];
  if (align === 'inside') {
    const id = ctx.def();
    defs.push(h('clipPath', { id }, [shapeV(node, {})]));
    out.push(h('g', { 'clip-path': `url(#${id})` }, layers));
  } else if (align === 'outside') {
    const id = ctx.def();
    const w = Number(node.width) || 0;
    const hgt = Number(node.height) || 0;
    const pad = sw * 2 + 2;
    defs.push(h('mask', { id, maskUnits: 'userSpaceOnUse', x: n3(-pad), y: n3(-pad), width: n3(w + 2 * pad), height: n3(hgt + 2 * pad) }, [
      h('rect', { x: n3(-pad), y: n3(-pad), width: n3(w + 2 * pad), height: n3(hgt + 2 * pad), fill: '#ffffff' }),
      shapeV(node, { fill: '#000000' }),
    ]));
    out.push(h('g', { mask: `url(#${id})` }, layers));
  } else {
    out.push(...layers);
  }
  if (node.type === 'line') { out.push(...lineCapsV(ctx, node, paints[0], defs)); }
  return out;
}

function lineCapsV(ctx, node, paint, defs) {
  const sw = Math.max(Number(node.strokeWidth) || 1, 0.5);
  const w = Number(node.width) || 0;
  const p = paintValue(ctx, paint, { width: w, height: Math.max(sw, 1) }, defs);
  const out = [];
  const cap = (kind, atEnd) => {
    const x = atEnd ? w : 0;
    const dir = atEnd ? -1 : 1;
    if (kind === 'arrow') {
      const s = Math.max(5, sw * 3);
      const d = `M${n3(x + dir * s)} ${n3(-s * 0.7)}L${n3(x)} 0L${n3(x + dir * s)} ${n3(s * 0.7)}`;
      out.push(h('path', {
        d, fill: 'none', stroke: p.value, 'stroke-opacity': p.opacity < 1 ? n3(p.opacity) : null, 'stroke-width': n3(sw),
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    } else if (kind === 'circle') {
      out.push(h('circle', { cx: n3(x), cy: 0, r: n3(Math.max(2.5, sw * 1.6)), fill: p.value, 'fill-opacity': p.opacity < 1 ? n3(p.opacity) : null }));
    }
  };
  if (node.startCap && node.startCap !== 'none') { cap(node.startCap, false); }
  if (node.endCap && node.endCap !== 'none') { cap(node.endCap, true); }
  return out;
}

// ---- text --------------------------------------------------------------------------------------------------------------------------

function textV(ctx, node, defs) {
  const layout = L.layoutText(node);
  const s = layout.style;
  const decoration = s.decoration === 'underline' ? 'underline' : s.decoration === 'strike' ? 'line-through' : null;
  const base = {
    'font-family': M.fontStack(s.fontFamily),
    'font-size': n3(s.fontSize),
    'font-weight': M.clamp(Math.round((Number(s.fontWeight) || 400) / 100) * 100, 100, 900),
    'font-style': s.italic ? 'italic' : null,
    'letter-spacing': s.letterSpacing ? n3(s.letterSpacing) : null,
    'text-decoration': decoration,
    'xml:space': 'preserve',
  };
  const spans = [];
  for (const line of layout.lines) {
    if (!line.text) { continue; }
    if (line.words) {
      for (const w of line.words) { spans.push(h('tspan', { x: n3(line.x + w.x), y: n3(line.baseline) }, [textNode(w.text)])); }
    } else {
      spans.push(h('tspan', { x: n3(line.x), y: n3(line.baseline) }, [textNode(line.text)]));
    }
  }
  if (!spans.length) { return []; }
  const box = { width: layout.boxWidth, height: layout.boxHeight };
  const out = [];
  for (const paint of M.visiblePaints(node.fills)) {
    const p = paintValue(ctx, paint, box, defs);
    out.push(h('text', { ...base, fill: p.value, 'fill-opacity': p.opacity < 1 ? n3(p.opacity) : null }, spans));
  }
  const sw = Number(node.strokeWidth) || 0;
  if (sw > 0) {
    for (const paint of M.visiblePaints(node.strokes)) {
      const p = paintValue(ctx, paint, box, defs);
      out.push(h('text', { ...base, fill: 'none', stroke: p.value, 'stroke-opacity': p.opacity < 1 ? n3(p.opacity) : null, 'stroke-width': n3(sw), 'stroke-linejoin': 'round' }, spans));
    }
  }
  return out;
}

// ---- effects -----------------------------------------------------------------------------------------------------------------------

function effectExtent(effects) {
  let pad = 4;
  for (const e of effects) {
    const blur = Math.max(0, Number(e.blur) || 0);
    pad = Math.max(pad, Math.abs(Number(e.x) || 0) + Math.abs(Number(e.y) || 0) + blur * 1.6 + Math.abs(Number(e.spread) || 0) + 4);
  }
  return pad;
}

/**
 * One filter for shadows (drop and inner) and, with `blur`, the layer blur; null when nothing applies. In node coordinates.
 */
function filterV(ctx, node, effects, defs, { shadows = true, blur = true } = {}) {
  const drops = shadows ? effects.filter(e => e.type === 'dropShadow') : [];
  const inners = shadows ? effects.filter(e => e.type === 'innerShadow') : [];
  const layerBlur = blur ? effects.find(e => e.type === 'layerBlur' && Number(e.blur) > 0) : null;
  if (!drops.length && !inners.length && !layerBlur) { return null; }
  const w = Number(node.width) || 0;
  const hgt = Number(node.height) || 0;
  const pad = effectExtent(effects);
  const prims = [];
  const merge = [];
  drops.forEach((e, i) => {
    let src = 'SourceAlpha';
    const spread = Number(e.spread) || 0;
    if (spread) {
      prims.push(h('feMorphology', { in: 'SourceAlpha', operator: spread > 0 ? 'dilate' : 'erode', radius: n3(Math.abs(spread)), result: `d${i}m` }));
      src = `d${i}m`;
    }
    prims.push(h('feOffset', { in: src, dx: n3(Number(e.x) || 0), dy: n3(Number(e.y) || 0), result: `d${i}o` }));
    prims.push(h('feGaussianBlur', { in: `d${i}o`, stdDeviation: n3(Math.max(0, Number(e.blur) || 0) / 2), result: `d${i}b` }));
    prims.push(h('feFlood', { 'flood-color': M.normalizeHex(e.color) ?? '#000000', 'flood-opacity': n3(M.clamp(Number(e.opacity ?? 0.25), 0, 1)), result: `d${i}c` }));
    prims.push(h('feComposite', { in: `d${i}c`, in2: `d${i}b`, operator: 'in', result: `d${i}` }));
    merge.push(`d${i}`);
  });
  merge.push('SourceGraphic');
  inners.forEach((e, i) => {
    prims.push(h('feComponentTransfer', { in: 'SourceAlpha', result: `i${i}n` }, [h('feFuncA', { type: 'table', tableValues: '1 0' })]));
    let src = `i${i}n`;
    const spread = Number(e.spread) || 0;
    if (spread) {
      prims.push(h('feMorphology', { in: src, operator: spread > 0 ? 'dilate' : 'erode', radius: n3(Math.abs(spread)), result: `i${i}m` }));
      src = `i${i}m`;
    }
    prims.push(h('feOffset', { in: src, dx: n3(Number(e.x) || 0), dy: n3(Number(e.y) || 0), result: `i${i}o` }));
    prims.push(h('feGaussianBlur', { in: `i${i}o`, stdDeviation: n3(Math.max(0, Number(e.blur) || 0) / 2), result: `i${i}b` }));
    prims.push(h('feFlood', { 'flood-color': M.normalizeHex(e.color) ?? '#000000', 'flood-opacity': n3(M.clamp(Number(e.opacity ?? 0.25), 0, 1)), result: `i${i}c` }));
    prims.push(h('feComposite', { in: `i${i}c`, in2: `i${i}b`, operator: 'in', result: `i${i}s` }));
    prims.push(h('feComposite', { in: `i${i}s`, in2: 'SourceAlpha', operator: 'in', result: `i${i}` }));
    merge.push(`i${i}`);
  });
  if (merge.length > 1) {
    prims.push(h('feMerge', { result: 'fx' }, merge.map(name => h('feMergeNode', { in: name }))));
  }
  if (layerBlur) {
    prims.push(h('feGaussianBlur', { in: merge.length > 1 ? 'fx' : 'SourceGraphic', stdDeviation: n3(Number(layerBlur.blur) / 2) }));
  }
  const id = ctx.def();
  const extra = layerBlur ? Number(layerBlur.blur) * 1.6 : 0;
  const p = pad + extra;
  defs.push(h('filter', {
    id, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB',
    x: n3(-p), y: n3(-p), width: n3(w + 2 * p), height: n3(hgt + 2 * p),
  }, prims));
  return `url(#${id})`;
}

/**
 * Background blur (approximated): what lies under the node in the same parent (the parent's fills and the siblings before it) is
 * referenced with <use>, blurred and clipped to the node's shape.
 */
function backgroundBlurV(ctx, node, effect, where, defs) {
  if (!ctx.backgroundBlur || !where?.siblings) { return null; }
  const below = where.siblings.slice(0, where.index).filter(s => s && s.visible !== false);
  const box = M.rotatedBounds(node);
  const uses = [];
  if (where.parent && M.visiblePaints(where.parent.fills).length && where.parent.type !== 'group') {
    uses.push(h('use', { href: `#${fillId(ctx, where.parent.id)}` }));
  } else if (!where.parent && ctx.pageBackground) {
    uses.push(h('use', { href: `#${ctx.scope}-bg` }));
  }
  for (const s of below) {
    if (M.boxesIntersect(M.rotatedBounds(s), box)) { uses.push(h('use', { href: `#${elementId(ctx, s.id)}` })); }
  }
  if (!uses.length) { return null; }
  const clip = ctx.def();
  defs.push(h('clipPath', { id: clip }, [shapeV(node, {})]));
  const blurId = ctx.def();
  const radius = Math.max(0, Number(effect.blur) || 0);
  const pad = radius * 2 + 4;
  defs.push(h('filter', {
    id: blurId, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB',
    x: n3(box.x - pad), y: n3(box.y - pad), width: n3(box.width + 2 * pad), height: n3(box.height + 2 * pad),
  }, [h('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: n3(radius / 2), edgeMode: 'duplicate' })]));
  const inverse = M.invert(M.localMatrix(node));
  return h('g', { 'clip-path': `url(#${clip})`, 'data-backdrop': 'true' }, [
    h('g', { transform: `matrix(${inverse.map(n3).join(' ')})`, filter: `url(#${blurId})` }, uses),
  ]);
}

// ---- layout grids ------------------------------------------------------------------------------------------------------------------

function gridsV(ctx, node, defs) {
  const out = [];
  const w = Number(node.width) || 0;
  const hgt = Number(node.height) || 0;
  for (const g of node.grid ?? []) {
    if (!g) { continue; }
    const color = M.normalizeHex(g.color) ?? '#ff0000';
    const opacity = n3(M.clamp(Number(g.opacity ?? 0.1), 0, 1));
    if (g.type === 'grid') {
      const size = Math.max(1, Number(g.size) || 8);
      const id = ctx.def();
      defs.push(h('pattern', { id, patternUnits: 'userSpaceOnUse', width: n3(size), height: n3(size) }, [
        h('path', { d: `M${n3(size)} 0H0V${n3(size)}`, fill: 'none', stroke: color, 'stroke-opacity': opacity, 'stroke-width': 1 }),
      ]));
      out.push(h('rect', { x: 0, y: 0, width: n3(w), height: n3(hgt), fill: `url(#${id})` }));
      continue;
    }
    const columns = g.type !== 'rows';
    const length = columns ? w : hgt;
    const count = Math.max(1, Math.round(Number(g.count) || 1));
    const gutter = Math.max(0, Number(g.gutter) || 0);
    const margin = Math.max(0, Number(g.margin) || 0);
    let size = Number(g.size) || 0;
    let start = margin;
    if (size > 0) {
      start = (length - (count * size + (count - 1) * gutter)) / 2;
    } else {
      size = Math.max(0, (length - 2 * margin - gutter * (count - 1)) / count);
    }
    for (let i = 0; i < count; i++) {
      const pos = start + i * (size + gutter);
      out.push(columns
        ? h('rect', { x: n3(pos), y: 0, width: n3(size), height: n3(hgt), fill: color, 'fill-opacity': opacity })
        : h('rect', { x: 0, y: n3(pos), width: n3(w), height: n3(size), fill: color, 'fill-opacity': opacity }));
    }
  }
  return out.length ? [h('g', { 'data-grid': 'true', 'pointer-events': 'none' }, out)] : [];
}

// ---- nodes -------------------------------------------------------------------------------------------------------------------------

function childrenV(ctx, list, parent) {
  const out = [];
  (list ?? []).forEach((child, index) => {
    if (child) { out.push(nodeV(ctx, child, { parent, siblings: list, index })); }
  });
  return out;
}

/** The description of one node (and its subtree). `where` = { parent, siblings, index } for background blur. */
function nodeV(ctx, node, where = null) {
  const attrs = { 'data-id': node.id, 'data-type': node.type, id: elementId(ctx, node.id) };
  if (node.virtual) { attrs['data-virtual'] = 'true'; }
  if (node.visible === false && !ctx.showHidden) {
    return ctx.placeholders ? h('g', { ...attrs, display: 'none' }) : null;
  }
  const transform = M.transformAttr(node);
  if (transform) { attrs.transform = transform; }
  const opacity = Number(node.opacity ?? 1);
  if (opacity < 1) { attrs.opacity = n3(M.clamp(opacity, 0, 1)); }
  const style = node.blendMode && node.blendMode !== 'normal' && M.BLEND_MODES.includes(node.blendMode) ? { 'mix-blend-mode': node.blendMode } : null;
  const defs = [];
  const effects = M.visibleEffects(node.effects);
  const body = [];

  const backdrop = effects.find(e => e.type === 'backgroundBlur' && Number(e.blur) > 0);
  if (backdrop) {
    const layer = backgroundBlurV(ctx, node, backdrop, where, defs);
    if (layer) { body.push(layer); }
  }

  let filterOnBody = true;
  switch (node.type) {
    case 'frame':
    case 'component':
    case 'instance': {
      const fills = fillsV(ctx, node, defs);
      let children;
      let missing = false;
      if (node.type === 'instance') {
        const tree = L.resolveInstanceTree(ctx.doc, node);
        missing = !!tree.missing;
        children = childrenV(ctx, tree.children, node);
      } else {
        children = childrenV(ctx, node.children, node);
      }
      if (fills.length) {
        const shadow = filterV(ctx, node, effects, defs, { blur: false });
        body.push(h('g', { id: fillId(ctx, node.id), filter: shadow }, fills));
        filterOnBody = false;
      }
      if (missing && !fills.length) {
        body.push(shapeV(node, { fill: '#f3f3f3', stroke: '#b0b0b0', 'stroke-width': 1, 'stroke-dasharray': '4 3' }, []));
        body.push(h('title', {}, [textNode(t('Js.Core.MissingComponent'))]));
      }
      const clip = node.clipContent ?? node.type === 'frame';
      if (children.length) {
        if (clip) {
          const id = ctx.def();
          defs.push(h('clipPath', { id }, [shapeV(node, {})]));
          body.push(h('g', { 'clip-path': `url(#${id})` }, children));
        } else {
          body.push(h('g', {}, children));
        }
      }
      if (ctx.grids && node.type === 'frame') { body.push(...gridsV(ctx, node, defs)); }
      body.push(...strokesV(ctx, node, defs));
      break;
    }
    case 'group':
      body.push(...childrenV(ctx, node.children, node));
      break;
    case 'text':
      if (ctx.placeholders) {
        // in the editor and the viewer a click between the glyphs still finds the text
        body.push(h('rect', { x: 0, y: 0, width: n3(Number(node.width) || 0), height: n3(Number(node.height) || 0), fill: 'none', 'pointer-events': 'all', 'data-hit': 'true' }));
      }
      body.push(...textV(ctx, node, defs));
      break;
    default:
      body.push(...fillsV(ctx, node, defs));
      body.push(...strokesV(ctx, node, defs));
      break;
  }

  let content = body;
  const filter = filterOnBody
    ? filterV(ctx, node, effects, defs)
    : filterV(ctx, node, effects, defs, { shadows: false });
  if (filter) { content = [h('g', { filter }, body)]; }
  return h('g', attrs, [defs.length ? h('defs', {}, defs) : null, ...content], style);
}

// ---- pages and nodes in the DOM ----------------------------------------------------------------------------------------------------

/** A page as an SVG group (the top-level nodes in order). `opts`: imageUrl, grids, scope, showHidden, imageSize, onImageLoad. */
export function renderPage(doc, page, opts = {}) {
  const ctx = context(doc, opts);
  const v = h('g', { class: 'mf-page', 'data-page-id': page?.id ?? '', 'data-scope': ctx.scope }, childrenV(ctx, page?.children ?? [], null));
  return toDom(v);
}

function whereOf(doc, node) {
  const parent = M.parentOf(doc, node.id);
  if (!parent) { return null; }
  if (parent.type === 'instance') {
    const children = L.resolveInstanceTree(doc, parent).children;
    return { parent, siblings: children, index: children.findIndex(c => c.id === node.id) };
  }
  const siblings = parent.children ?? [];
  return { parent: parent.type ? parent : null, siblings, index: siblings.findIndex(c => c.id === node.id) };
}

/** One node (and its subtree) as an SVG group with its transform in its parent; pass the page group's `scope` (data-scope). */
export function renderNode(doc, node, opts = {}) {
  const ctx = context(doc, opts);
  const v = nodeV(ctx, node, whereOf(doc, node)) ?? h('g', { 'data-id': node.id, display: 'none' });
  return toDom(v);
}

/** The element of a node inside a rendered page (or any element). */
export function nodeElement(root, id) {
  if (!root || id == null) { return null; }
  return root.querySelector(`[data-id="${String(id).replace(/["\\]/g, '\\$&')}"]`);
}

const hasBackdrop = node => M.visibleEffects(node?.effects).some(e => e.type === 'backgroundBlur');

/**
 * Brings a rendered page up to date after a store `change` event ({ touched, removed }): removed nodes go, the top-most touched
 * nodes are drawn again, a changed list of top-level nodes is put in order (untouched elements are kept). Without a change the
 * whole page is drawn again.
 */
export function updatePage(group, doc, page, change = null, opts = {}) {
  const scope = group?.getAttribute?.('data-scope') ?? opts.scope;
  const o = { ...opts, scope };
  if (!change) {
    const fresh = renderPage(doc, page, o);
    group.replaceChildren(...fresh.childNodes);
    group.setAttribute('data-page-id', page.id);
    return;
  }
  for (const id of change.removed ?? []) { nodeElement(group, id)?.remove(); }
  const onPage = (change.touched ?? []).filter(id => id !== page.id && M.pageOf(doc, id)?.id === page.id && M.findNode(doc, id)?.type);
  const top = M.topMost(doc, onPage);
  const topSet = new Set(top);
  const pageTouched = (change.touched ?? []).includes(page.id) || !!change.structure;
  if (pageTouched) {
    const existing = new Map();
    for (const el of [...group.children]) { existing.set(el.getAttribute('data-id'), el); }
    const wanted = (page.children ?? []).map(node => {
      const el = existing.get(node.id);
      if (el && !topSet.has(node.id) && !hasBackdrop(node)) { return el; }
      return renderNode(doc, node, o);
    });
    wanted.forEach((el, i) => {
      if (group.children[i] !== el) { group.insertBefore(el, group.children[i] ?? null); }
    });
    const keep = new Set(wanted);
    for (const el of [...group.children]) { if (!keep.has(el)) { el.remove(); } }
  }
  for (const id of top) {
    const isTopLevel = (page.children ?? []).some(n => n.id === id);
    if (pageTouched && isTopLevel) { continue; }
    const node = M.findNode(doc, id);
    const el = nodeElement(group, id);
    const fresh = renderNode(doc, node, o);
    if (el) {
      el.replaceWith(fresh);
    } else {
      // a node without an element yet: its parent is drawn again
      const parent = M.parentOf(doc, id);
      if (parent?.type) {
        const pel = nodeElement(group, parent.id);
        if (pel) { pel.replaceWith(renderNode(doc, parent, o)); }
      } else {
        updatePage(group, doc, page, null, o);
        return;
      }
    }
  }
}

// ---- standalone SVG: thumbnails, exports -------------------------------------------------------------------------------------------

/** How far strokes and effects reach beyond a node's box: { left, top, right, bottom } in node units (unrotated). */
function overhang(node) {
  let left = 0; let top = 0; let right = 0; let bottom = 0;
  const sw = Number(node.strokeWidth) || 0;
  if (M.visiblePaints(node.strokes).length && sw > 0) {
    const align = M.isOpenShape(node) ? 'center' : node.strokeAlign;
    let s = align === 'outside' ? sw : align === 'center' ? sw / 2 : 0;
    if (node.type === 'line' && (node.startCap === 'arrow' || node.endCap === 'arrow' || node.startCap === 'circle' || node.endCap === 'circle')) { s = Math.max(s, sw * 3, 5); }
    left = top = right = bottom = s;
  }
  for (const e of M.visibleEffects(node.effects)) {
    const blur = Math.max(0, Number(e.blur) || 0);
    if (e.type === 'dropShadow') {
      const reach = blur + Math.max(0, Number(e.spread) || 0);
      const x = Number(e.x) || 0;
      const y = Number(e.y) || 0;
      left = Math.max(left, reach - x);
      right = Math.max(right, reach + x);
      top = Math.max(top, reach - y);
      bottom = Math.max(bottom, reach + y);
    } else if (e.type === 'layerBlur') {
      left = Math.max(left, blur); right = Math.max(right, blur); top = Math.max(top, blur); bottom = Math.max(bottom, blur);
    }
  }
  return { left, top, right, bottom };
}

/**
 * The box a node draws in, in its own coordinates: its box, plus what its visible children draw outside it when it does not clip them
 * (a group never does; a frame, component or instance unless it says so), plus the reach of its strokes, shadows and blurs.
 */
function drawnBounds(doc, node, depth = 0) {
  let box = { x: 0, y: 0, width: Number(node.width) || 0, height: Number(node.height) || 0 };
  const clips = node.type !== 'group' && (node.clipContent ?? node.type === 'frame');
  if (!clips && depth < M.LIMITS.depth) {
    const kids = node.type === 'instance' ? L.resolveInstanceTree(doc, node).children : node.children;
    for (const child of Array.isArray(kids) ? kids : []) {
      if (!child || child.visible === false) { continue; }
      const c = drawnBounds(doc, child, depth + 1);
      const m = M.localMatrix(child);
      const placed = M.boxOfPoints([
        M.applyMatrix(m, c.x, c.y), M.applyMatrix(m, c.x + c.width, c.y),
        M.applyMatrix(m, c.x + c.width, c.y + c.height), M.applyMatrix(m, c.x, c.y + c.height),
      ]);
      box = M.unionBoxes([box, placed]);
    }
  }
  const o = overhang(node);
  return { x: box.x - o.left, y: box.y - o.top, width: box.width + o.left + o.right, height: box.height + o.top + o.bottom };
}

/**
 * The box a node needs in an export in its parent's coordinates: its rotated box with strokes, shadows and blurs, and what its children
 * draw outside it where it does not clip them (their strokes and shadows too); a page: its content.
 */
export function exportBounds(doc, id) {
  const page = M.findPage(doc, id);
  if (page || id == null) {
    const p = page ?? doc.pages[0];
    const boxes = (p.children ?? []).filter(n => n.visible !== false).map(n => exportBounds(doc, n.id));
    return M.unionBoxes(boxes) ?? { x: 0, y: 0, width: 0, height: 0 };
  }
  const node = M.findNode(doc, id);
  if (!node) { return { x: 0, y: 0, width: 0, height: 0 }; }
  const d = drawnBounds(doc, node);
  const m = M.localMatrix(node);
  const corners = [
    M.applyMatrix(m, d.x, d.y), M.applyMatrix(m, d.x + d.width, d.y),
    M.applyMatrix(m, d.x + d.width, d.y + d.height), M.applyMatrix(m, d.x, d.y + d.height),
  ];
  const b = M.boxOfPoints(corners);
  return { x: Math.floor(b.x * 100) / 100, y: Math.floor(b.y * 100) / 100, width: Math.ceil(b.width * 100) / 100, height: Math.ceil(b.height * 100) / 100 };
}

function standaloneV(doc, id, opts) {
  const ctx = context(doc, { ...opts, placeholders: false });
  const page = M.findPage(doc, id) ?? (id == null ? doc.pages[0] : null);
  const padding = Math.max(0, Number(opts.padding) || 0);
  let bounds;
  const content = [];
  if (page) {
    bounds = exportBounds(doc, page.id);
    const bg = opts.background === false ? null : (typeof opts.background === 'string' ? opts.background : page.background);
    if (bg) {
      ctx.pageBackground = true;
      content.push(h('rect', {
        id: `${ctx.scope}-bg`, x: n3(bounds.x - padding), y: n3(bounds.y - padding),
        width: n3(bounds.width + 2 * padding), height: n3(bounds.height + 2 * padding), fill: M.normalizeHex(bg) ?? '#ffffff',
      }));
    }
    content.push(...childrenV(ctx, page.children, null));
  } else {
    const node = M.findNode(doc, id);
    if (!node) { return null; }
    bounds = exportBounds(doc, id);
    if (typeof opts.background === 'string') {
      content.push(h('rect', {
        x: n3(bounds.x - padding), y: n3(bounds.y - padding), width: n3(bounds.width + 2 * padding), height: n3(bounds.height + 2 * padding),
        fill: M.normalizeHex(opts.background) ?? '#ffffff',
      }));
    }
    const v = nodeV(ctx, { ...node, visible: true }, null);
    if (v) { content.push(v); }
  }
  const x = bounds.x - padding;
  const y = bounds.y - padding;
  const w = Math.max(bounds.width + 2 * padding, 0.01);
  const hgt = Math.max(bounds.height + 2 * padding, 0.01);
  const scale = Number(opts.scale) > 0 ? Number(opts.scale) : 1;
  const width = opts.width ?? n3(w * scale);
  const height = opts.height ?? n3(hgt * scale);
  return h('svg', {
    xmlns: SVG_NS, width, height, viewBox: `0 0 ${n3(w)} ${n3(hgt)}`, preserveAspectRatio: opts.preserveAspectRatio ?? null,
  }, [h('g', { transform: x || y ? `translate(${n3(-x)} ${n3(-y)})` : null }, content)]);
}

/**
 * A node (or a page; null = the first page) as a standalone <svg> element sized to its content: thumbnails, the assets panel,
 * the prototype player. `opts`: scale, padding, background (a colour; pages: false = none), imageUrl, width/height (CSS sizes).
 */
export function renderSvg(doc, id, opts = {}) {
  const v = standaloneV(doc, id, opts);
  return v ? toDom(v) : null;
}

/** Every image id a node or page shows (instances included). */
export function imageIdsUsed(doc, id) {
  const ids = new Set();
  const visit = node => {
    for (const p of [...(node.fills ?? []), ...(node.strokes ?? [])]) {
      if (p?.type === 'image' && p.imageId != null && p.visible !== false) { ids.add(p.imageId); }
    }
    if (node.type === 'instance') {
      for (const c of L.resolveInstanceTree(doc, node).children) { visit(c); }
    }
    for (const c of node.children ?? []) { visit(c); }
  };
  const page = M.findPage(doc, id) ?? (id == null ? doc.pages[0] : null);
  if (page) { for (const n of page.children ?? []) { visit(n); } }
  else { const node = M.findNode(doc, id); if (node) { visit(node); } }
  return [...ids];
}

const dataUrls = new Map();   // href → data URL

async function toDataUrl(href, fetchImpl) {
  if (href.startsWith('data:')) { return href; }
  if (dataUrls.has(href)) { return dataUrls.get(href); }
  const res = await fetchImpl(href, { credentials: 'same-origin' });
  if (!res.ok) { throw new Error(`${res.status}`); }
  const blob = await res.blob();
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < buffer.length; i += 0x8000) { binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000)); }
  const url = `data:${blob.type || 'image/png'};base64,${btoa(binary)}`;
  dataUrls.set(href, url);
  return url;
}

/** Loads the images of a node/page as data URLs: Map id → data URL (images that fail keep their address). */
export async function inlineImageData(doc, id, opts = {}) {
  const fetchImpl = opts.fetch ?? globalThis.fetch?.bind(globalThis);
  const map = new Map();
  await Promise.all(imageIdsUsed(doc, id).map(async imageId => {
    const href = M.imageHref(opts.imageUrl ?? '/img/{id}', imageId);
    try { map.set(imageId, await toDataUrl(href, fetchImpl)); } catch { /* keep the address */ }
  }));
  return map;
}

/**
 * A node or page as an SVG document (string). `opts.inlineImages: true` → a Promise of the string with the images as data URLs;
 * a Map (id → data URL) uses those. Other options as renderSvg.
 */
export function svgString(doc, id, opts = {}) {
  if (opts.inlineImages === true) {
    return inlineImageData(doc, id, opts).then(images => svgString(doc, id, { ...opts, inlineImages: images }));
  }
  let images = null;
  if (opts.inlineImages instanceof Map) { images = opts.inlineImages; }
  else if (opts.inlineImages && typeof opts.inlineImages === 'object') { images = new Map(Object.entries(opts.inlineImages)); }
  const v = standaloneV(doc, id, { ...opts, images });
  return v ? toMarkup(v) : '';
}
