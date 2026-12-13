#!/usr/bin/env node
// Builds src/MatFig/wwwroot/img/app-icons.svg: the icons MatFig needs beyond the toolkit sprite, taken from the MatUi icon library
// (MatDesign src/MatUi/wwwroot/iconlib/matui-iconlib.svg, Lucide, ISC licence) plus MatFig's own glyph.
//   node tools/app-icons.js <path to matui-iconlib.svg>
const fs = require('fs');
const path = require('path');

const library = process.argv[2];
if (!library) { console.error('usage: node tools/app-icons.js <matui-iconlib.svg>'); process.exit(64); }
const source = fs.readFileSync(library, 'utf8');

// the name in MatFig (mat-i-<name>) → the name in the library (mat-il-<name>)
const take = {
  share: 'share-2', maximize: 'maximize-2', minimize: 'minimize-2', layout: 'panels-top-left', 'pen-tool': 'pen-tool', cube: 'box', undo: 'undo-2', redo: 'redo-2',
  rotate: 'rotate-cw', ruler: 'ruler', camera: 'camera', door: 'door-open', window: 'app-window', wall: 'brick-wall', sofa: 'sofa', bed: 'bed-double', move: 'move',
  walk: 'footprints', wand: 'wand-sparkles', hand: 'hand', pointer: 'mouse-pointer-2', 'room-rect': 'square-dashed', 'room-poly': 'pentagon', magnet: 'magnet',
  lamp: 'lamp-floor', printer: 'printer', 'image-up': 'image-up', orbit: 'orbit', sunrise: 'sunrise', sunset: 'sunset', focus: 'focus', house: 'house',
  'house-plus': 'house-plus', compass: 'drafting-compass', scan: 'scan', fullscreen: 'fullscreen', scaling: 'scaling', view: 'view', layers2: 'layers-2',
  stairs: 'stairs', bath: 'bath', utensils: 'utensils', armchair: 'armchair', sprout: 'sprout', 'map': 'map', 'top-view': 'grid-2x2', crosshair: 'crosshair',
};

const own = {
  // a room seen from above: the walls, an inner wall and the door with its swing
  matfig: "<path d='M10 20H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3'/><path d='M13 4v7h7'/><path d='M16 20v-6'/><path d='M16 14a6 6 0 0 0-6 6' stroke-dasharray='1.6 1.8'/>",
};

const symbols = [];
for (const [name, body] of Object.entries(own)) {
  symbols.push(`  <symbol id="mat-i-${name}" viewBox="0 0 24 24">${body}</symbol>`);
}
for (const [name, from] of Object.entries(take)) {
  const m = new RegExp('<symbol id="mat-il-' + from + '" viewBox="0 0 24 24">([^]*?)</symbol>').exec(source);
  if (!m) { console.error(`missing in the library: ${from}`); process.exit(1); }
  symbols.push(`  <symbol id="mat-i-${name}" viewBox="0 0 24 24">${m[1]}</symbol>`);
}

const out = `<svg xmlns="http://www.w3.org/2000/svg" class="mat-sprite" width="0" height="0" aria-hidden="true" focusable="false">
  <!-- MatFig's own glyph and icons of the MatUi icon library (Lucide, ISC licence, https://lucide.dev); built by tools/app-icons.js -->
${symbols.join('\n')}
</svg>
`;
fs.writeFileSync(path.join(__dirname, '..', 'src', 'MatFig', 'wwwroot', 'img', 'app-icons.svg'), out);
console.log(`${symbols.length} icons written`);
