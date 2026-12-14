#!/usr/bin/env node
// Builds src/MatFig/wwwroot/img/app-icons.svg: the icons MatFig needs beyond the toolkit sprite (wwwroot/matui/matui-icons.svg), taken from
// the MatUi icon library (MatDesign src/MatUi/wwwroot/iconlib/matui-iconlib.svg: Lucide, ISC licence) plus MatFig's own drawings.
//   node tools/app-icons.js [<path to matui-iconlib.svg>]     (default: the sibling checkout ../MatDesign)
// A name the toolkit sprite already has is left out (the toolkit's comes first in the page and would win anyway); the script says which.
// The list of ids is written as a comment at the top of the sprite, grouped like below: that comment is what the code of the editor reads.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const library = process.argv[2] || path.resolve(root, '..', 'MatDesign', 'src', 'MatUi', 'wwwroot', 'iconlib', 'matui-iconlib.svg');
if (!fs.existsSync(library)) { console.error('usage: node tools/app-icons.js <matui-iconlib.svg>'); process.exit(64); }
const source = fs.readFileSync(library, 'utf8');
const toolkit = fs.readFileSync(path.join(root, 'src', 'MatFig', 'wwwroot', 'matui', 'matui-icons.svg'), 'utf8');
const inToolkit = new Set([...toolkit.matchAll(/<symbol id="mat-i-([a-z0-9-]+)"/g)].map((m) => m[1]));

// Drawn for MatFig (24 grid, stroke only, like Lucide: the toolkit's .mat-icon sets stroke, width 2, round caps and joins).
const own = {
  // the app: a selected artboard (four handles) and a vector path on it – the motif of branding/icon.svg as a line icon
  matfig: "<path d='M7 4.5h10M7 19.5h10M4.5 7v10M19.5 7v10'/><rect x='2.5' y='2.5' width='4' height='4' rx='1'/><rect x='17.5' y='2.5' width='4' height='4' rx='1'/><rect x='2.5' y='17.5' width='4' height='4' rx='1'/><rect x='17.5' y='17.5' width='4' height='4' rx='1'/><path d='M8.5 16C8.5 11.5 11.5 8.5 16 8.5'/>",
  // the line tool: one diagonal stroke
  line: "<path d='M5 19 19 5'/>",
  // auto layout: a frame stacking two children with a gap
  'auto-layout': "<rect x='3' y='3' width='18' height='18' rx='2'/><rect x='7' y='7' width='10' height='3' rx='1'/><rect x='7' y='14' width='10' height='3' rx='1'/>",
  // a drop shadow: a square and its shadow offset to the lower right
  shadow: "<rect x='3' y='3' width='14' height='14' rx='2'/><path d='M21 8v11a2 2 0 0 1-2 2H8'/>",
};

// The name in MatFig (mat-i-<name>) → the name in the library (mat-il-<name>), by what the editor and the pages use them for.
const groups = [
  ['Tools', {
    frame: 'frame', square: 'square', rect: 'square', ellipse: 'circle', 'arrow-up-right': 'arrow-up-right', polygon: 'hexagon', hexagon: 'hexagon',
    pentagon: 'pentagon', triangle: 'triangle', 'pen-tool': 'pen-tool', spline: 'spline', 'spline-pointer': 'spline-pointer', 'vector-square': 'vector-square',
    pencil: 'pencil', hand: 'hand', 'mouse-pointer-2': 'mouse-pointer-2', pointer: 'mouse-pointer-2', 'message-circle': 'message-circle',
    'message-circle-plus': 'message-circle-plus', 'image-plus': 'image-plus', 'image-up': 'image-up',
  }],
  ['Panels and assets', {
    component: 'component', instance: 'diamond', diamond: 'diamond', library: 'library', 'swatch-book': 'swatch-book', files: 'files', 'layers-2': 'layers-2',
    'list-tree': 'list-tree', 'panel-left': 'panel-left', 'panel-right': 'panel-right', 'panel-left-close': 'panel-left-close', 'panel-right-close': 'panel-right-close',
  }],
  ['Arrange', {
    'object-align-left': 'align-start-vertical', 'object-align-center': 'align-center-vertical', 'object-align-right': 'align-end-vertical',
    'object-align-top': 'align-start-horizontal', 'object-align-middle': 'align-center-horizontal', 'object-align-bottom': 'align-end-horizontal',
    'distribute-horizontal': 'align-horizontal-distribute-center', 'distribute-vertical': 'align-vertical-distribute-center',
    group: 'group', ungroup: 'ungroup', 'bring-to-front': 'bring-to-front', 'send-to-back': 'send-to-back',
    'flip-horizontal': 'triangles-centerline-dashed-vertical', 'flip-vertical': 'triangles-centerline-dashed-horizontal', 'copy-plus': 'copy-plus',
    unlock: 'lock-open', move: 'move', scaling: 'scaling', rotate: 'rotate-cw', 'rotate-ccw': 'rotate-ccw', proportions: 'proportions',
    'link-2': 'link-2', 'unlink-2': 'unlink-2', 'corner-radius': 'square-round-corner',
  }],
  ['Auto layout and grids', {
    'auto-layout': null, layout: null, 'layout-horizontal': 'stretch-vertical', 'layout-vertical': 'stretch-horizontal', padding: 'square-square',
    'gap-horizontal': 'gap-horizontal', 'gap-vertical': 'gap-vertical', 'justify-start': 'align-horizontal-justify-start',
    'justify-center': 'align-horizontal-justify-center', 'justify-end': 'align-horizontal-justify-end', 'justify-between': 'align-horizontal-space-between',
    'stretch-horizontal': 'stretch-horizontal', 'stretch-vertical': 'stretch-vertical', 'grid-3x3': 'grid-3x3', 'columns-3': 'columns-3', 'rows-3': 'rows-3',
    magnet: 'magnet',
  }],
  ['Fill, stroke, effects, text', {
    'paint-bucket': 'paint-bucket', paintbucket: 'paint-bucket', droplet: 'droplet', blend: 'blend', pipette: 'pipette', brush: 'brush', shadow: null,
    'text-align-left': 'text-align-start', 'text-align-center': 'text-align-center', 'text-align-right': 'text-align-end', 'text-align-justify': 'text-align-justify',
    'valign-top': 'arrow-up-to-line', 'valign-middle': 'fold-vertical', 'valign-bottom': 'arrow-down-to-line',
    'case-sensitive': 'case-sensitive', 'case-upper': 'case-upper', 'case-lower': 'case-lower', baseline: 'baseline', 'a-large-small': 'a-large-small',
  }],
  ['Prototype, inspect, export, share', {
    'monitor-play': 'monitor-play', workflow: 'workflow', timer: 'timer', 'mouse-pointer-click': 'mouse-pointer-click', 'corner-up-left': 'corner-up-left',
    'code-xml': 'code-xml', braces: 'braces', 'file-code': 'file-code', 'ruler-dimension-line': 'ruler-dimension-line', 'image-down': 'image-down',
    'file-image': 'file-image', 'share-2': 'share-2', 'qr-code': 'qr-code', reply: 'reply',
  }],
  ['View, files, AI, misc', {
    maximize: 'maximize-2', minimize: 'minimize-2', fullscreen: 'fullscreen', scan: 'scan', focus: 'focus', wand: 'wand-sparkles', 'wand-sparkles': 'wand-sparkles',
    history: 'rotate-ccw-clock', 'folder-plus': 'folder-plus', tablet: 'tablet', laptop: 'laptop', watch: 'watch',
    'chevrons-up-down': 'chevrons-up-down', 'chevrons-down-up': 'chevrons-down-up', 'chevrons-left': 'chevrons-left', 'chevrons-right': 'chevrons-right',
    'cloud-off': 'cloud-off',
  }],
];
// null in a group = an own drawing (above); "layout" is the same drawing as "auto-layout"
const ownIn = { layout: 'auto-layout' };

const symbols = [];
const listed = [];
const skipped = [];
const seen = new Set();
function add(name, body) {
  if (seen.has(name)) { console.error(`twice: ${name}`); process.exit(1); }
  seen.add(name);
  if (inToolkit.has(name)) { skipped.push(name); return false; }
  symbols.push(`  <symbol id="mat-i-${name}" viewBox="0 0 24 24">${body}</symbol>`);
  return true;
}

listed.push(['MatFig', ['matfig', 'line'].filter((n) => add(n, own[n]))]);
for (const [title, map] of groups) {
  const names = [];
  for (const [name, from] of Object.entries(map)) {
    let body;
    if (from === null) {
      body = own[ownIn[name] || name];
      if (!body) { console.error(`no drawing for ${name}`); process.exit(1); }
    } else {
      const m = new RegExp('<symbol id="mat-il-' + from + '" viewBox="0 0 24 24">([^]*?)</symbol>').exec(source);
      if (!m) { console.error(`missing in the library: ${from}`); process.exit(1); }
      body = m[1];
    }
    if (add(name, body)) names.push(from && from !== name ? `${name} (${from})` : name);
  }
  listed.push([title, names]);
}

// the comment at the top: every id of this sprite (the toolkit sprite has the general ones: plus, trash, copy, eye, lock, undo, redo …)
const wrapAt = 150;
const lines = [];
for (const [title, names] of listed) {
  let line = `    ${title}: `;
  for (const [i, n] of names.entries()) {
    const part = n + (i < names.length - 1 ? ', ' : '');
    if (line.length + part.length > wrapAt) { lines.push(line.trimEnd()); line = '      '; }
    line += part;
  }
  lines.push(line);
}

const out = `<svg xmlns="http://www.w3.org/2000/svg" class="mat-sprite" width="0" height="0" aria-hidden="true" focusable="false">
  <!-- MatFig's own icons, built by tools/app-icons.js (do not edit by hand): drawings of MatFig and icons of the MatUi icon library (Lucide, ISC licence,
       https://lucide.dev). Use them like the toolkit's: Ui.Icon("name") in Razor, icon('name') in scripts (<use href="#mat-i-name">).
       The toolkit sprite (matui/matui-icons.svg) has the general ones and is not repeated here – among them: plus, minus, x, check, trash, copy, paste, cut, edit,
       eye, eye-off, lock, undo, redo, zoom-in, zoom-out, download, upload, export, share, link, mail, settings, sliders, more-horizontal, more-vertical, chevron-*,
       arrow-*, search, filter, sort, file, file-new, folder, folder-open, image, type, bold, italic, underline, strikethrough, align-left/center/right/justify (text),
       line-spacing, wrap-text, circle, star, shapes, layers, grid, columns, crop, ruler, fill (paint bucket), palette, play, present, presentation, transition,
       comment, message-square, code, sparkles, restore, refresh, smartphone, monitor, cloud, clock, pin.
       The ids of this sprite (in brackets: the Lucide icon an id is made of):
${lines.join('\n')}
  -->
${symbols.join('\n')}
</svg>
`;
fs.writeFileSync(path.join(root, 'src', 'MatFig', 'wwwroot', 'img', 'app-icons.svg'), out);
console.log(`${symbols.length} icons written` + (skipped.length ? `; left out (in the toolkit sprite): ${skipped.join(', ')}` : ''));
