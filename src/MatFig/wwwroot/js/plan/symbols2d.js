// The furniture seen from above, in the style of an architectural drawing: thin strokes, soft fills in the colour of the piece.
// symbol(kind, w, d, color) returns SVG markup in the piece's own coordinates: the centre at 0,0, width w along x, depth d along y,
// the BACK towards −y (top of the screen) and the FRONT towards +y. The caller rotates and moves it (view2d.js).
// Strokes never scale (vector-effect); their colour comes from the classes in css/plan2d.css (mr-s …) or from the <style> of an exported SVG.
// No inline style attributes (CSP): only presentation attributes.

const VE = 'vector-effect="non-scaling-stroke"';
const f = v => Math.round(v * 100) / 100;

// ---- colours ---------------------------------------------------------------------------------------------------------------------------

function parseHex(color) {
  const m = /^#?([0-9a-f]{6})$/i.exec(color || '');
  const n = m ? parseInt(m[1], 16) : 0xb9b4ab;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = rgb => '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

/** The colour mixed towards white (amount > 0) or black (amount < 0). */
export function shade(color, amount) {
  const rgb = parseHex(color);
  return toHex(rgb.map(v => (amount >= 0 ? v + (255 - v) * amount : v * (1 + amount))));
}

// ---- shapes ----------------------------------------------------------------------------------------------------------------------------

const cls = (c = 'mr-s') => `class="${c}"`;

function rect(x, y, w, h, { fill = 'none', rx = 0, c = 'mr-s' } = {}) {
  if (w <= 0 || h <= 0) { return ''; }
  return `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}"${rx ? ` rx="${f(Math.min(rx, w / 2, h / 2))}"` : ''} fill="${fill}" ${cls(c)} ${VE}/>`;
}

function circle(cx, cy, r, { fill = 'none', c = 'mr-s' } = {}) {
  return r > 0 ? `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${fill}" ${cls(c)} ${VE}/>` : '';
}

function ellipse(cx, cy, rx, ry, { fill = 'none', c = 'mr-s' } = {}) {
  return rx > 0 && ry > 0 ? `<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(rx)}" ry="${f(ry)}" fill="${fill}" ${cls(c)} ${VE}/>` : '';
}

function line(x1, y1, x2, y2, c = 'mr-s mr-s--thin') {
  return `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" ${cls(c)} ${VE}/>`;
}

function path(d, { fill = 'none', c = 'mr-s' } = {}) {
  return `<path d="${d}" fill="${fill}" ${cls(c)} ${VE}/>`;
}

const pts = list => list.map(p => `${f(p[0])},${f(p[1])}`).join(' ');

function polygon(list, { fill = 'none', c = 'mr-s' } = {}) {
  return `<polygon points="${pts(list)}" fill="${fill}" ${cls(c)} ${VE}/>`;
}

// ---- the kinds -------------------------------------------------------------------------------------------------------------------------

function sofa(w, d, color, { seats } = {}) {
  const x0 = -w / 2, y0 = -d / 2;
  const back = Math.min(d * 0.24, 26), arm = Math.min(w * 0.11, 22);
  const n = seats || (w >= 190 ? 3 : w >= 120 ? 2 : 1);
  let s = rect(x0, y0, w, d, { fill: color, rx: 6 });
  s += rect(x0 + 1, y0 + 1, w - 2, back, { fill: shade(color, -0.12), rx: 5, c: 'mr-s mr-s--thin' });
  s += rect(x0 + 1, y0 + back - 2, arm, d - back + 1, { fill: shade(color, -0.06), rx: 5, c: 'mr-s mr-s--thin' });
  s += rect(-x0 - arm - 1, y0 + back - 2, arm, d - back + 1, { fill: shade(color, -0.06), rx: 5, c: 'mr-s mr-s--thin' });
  const seatW = (w - 2 * arm - 4) / n;
  for (let i = 0; i < n; i++) {
    s += rect(x0 + arm + 2 + i * seatW + 1, y0 + back + 1, seatW - 2, d - back - 4, { fill: shade(color, 0.12), rx: 6, c: 'mr-s mr-s--thin' });
  }
  return s;
}

function sofaCorner(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  const back = Math.min(26, d * 0.16), seatD = Math.min(95, d * 0.5) , arm = Math.min(22, w * 0.08);
  const chaise = Math.min(100, w * 0.38);
  const outline = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + seatD], [x0 + chaise, y0 + seatD], [x0 + chaise, y0 + d], [x0, y0 + d]];
  let s = polygon(outline, { fill: color });
  s += rect(x0 + 1, y0 + 1, w - 2, back, { fill: shade(color, -0.12), rx: 5, c: 'mr-s mr-s--thin' });
  s += rect(x0 + 1, y0 + 1, back, d - 2, { fill: shade(color, -0.12), rx: 5, c: 'mr-s mr-s--thin' });
  s += rect(x0 + w - arm - 1, y0 + back - 2, arm, seatD - back + 1, { fill: shade(color, -0.06), rx: 5, c: 'mr-s mr-s--thin' });
  // the seats along the back, and the chaise down the left side
  const runW = w - back - arm - 4;
  const n = Math.max(1, Math.round(runW / 70));
  for (let i = 0; i < n; i++) {
    const sw = runW / n;
    s += rect(x0 + back + 2 + i * sw + 1, y0 + back + 1, sw - 2, seatD - back - 4, { fill: shade(color, 0.12), rx: 6, c: 'mr-s mr-s--thin' });
  }
  s += rect(x0 + back + 3, y0 + seatD, chaise - back - 5, d - seatD - 3, { fill: shade(color, 0.12), rx: 6, c: 'mr-s mr-s--thin' });
  return s;
}

function armchair(w, d, color) {
  return sofa(w, d, color, { seats: 1 });
}

function table(w, d, color, { rx = 3 } = {}) {
  const inset = Math.min(w, d) * 0.08;
  return rect(-w / 2, -d / 2, w, d, { fill: color, rx }) + rect(-w / 2 + inset, -d / 2 + inset, w - 2 * inset, d - 2 * inset, { rx: Math.max(0, rx - 1), c: 'mr-s mr-s--faint' });
}

function roundTable(w, d, color) {
  return ellipse(0, 0, w / 2, d / 2, { fill: color }) + ellipse(0, 0, w / 2 * 0.86, d / 2 * 0.86, { c: 'mr-s mr-s--faint' });
}

function sideTable(w, d, color) {
  return Math.abs(w - d) < 4 ? circle(0, 0, w / 2, { fill: color }) + circle(0, 0, w / 2 * 0.7, { c: 'mr-s mr-s--faint' }) : table(w, d, color);
}

function cabinet(w, d, color, { doors, drawers = false } = {}) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color, rx: 1.5 });
  s += line(x0, d / 2 - Math.min(4, d * 0.12), -x0, d / 2 - Math.min(4, d * 0.12), 'mr-s mr-s--faint');
  const n = doors || Math.max(1, Math.round(w / 60));
  for (let i = 1; i < n; i++) { s += line(x0 + (w * i) / n, y0, x0 + (w * i) / n, -y0, 'mr-s mr-s--thin'); }
  if (drawers) {
    for (let i = 0; i < n; i++) { s += line(x0 + (w * (i + 0.3)) / n, d / 2 - 1.5, x0 + (w * (i + 0.7)) / n, d / 2 - 1.5, 'mr-s'); }
  }
  return s;
}

function tv(w, d, color) {
  const depth = Math.max(d, 4);
  return rect(-w / 2, -depth / 2, w, depth, { fill: color, rx: 1 }) + ellipse(0, -depth / 2 - Math.min(10, w * 0.06) / 2, Math.min(20, w * 0.14), Math.min(5, w * 0.03), { fill: shade(color, 0.2), c: 'mr-s mr-s--thin' });
}

function bookshelf(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color, rx: 1 });
  const n = Math.max(1, Math.round(w / 40));
  for (let i = 1; i < n; i++) { s += line(x0 + (w * i) / n, y0, x0 + (w * i) / n, -y0, 'mr-s mr-s--thin'); }
  // the books: short strokes along the front
  const books = Math.floor(w / 6);
  for (let i = 0; i < books; i++) {
    const x = x0 + 3 + i * 6;
    if (x > -x0 - 3) { break; }
    s += line(x, y0 + d * 0.25, x, -y0 - d * 0.12, 'mr-s mr-s--faint');
  }
  return s;
}

function fireplace(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  return rect(x0, y0, w, d, { fill: color, rx: 2 })
    + polygon([[x0 + w * 0.25, y0 + d * 0.15], [-x0 - w * 0.25, y0 + d * 0.15], [-x0 - w * 0.18, -y0], [x0 + w * 0.18, -y0]], { fill: '#3a3b3e', c: 'mr-s mr-s--thin' })
    + ellipse(0, y0 + d * 0.62, w * 0.1, d * 0.12, { fill: '#e07a3a', c: 'mr-s mr-s--none' });
}

function piano(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  const keysD = Math.min(16, d * 0.3);
  let s = rect(x0, y0, w, d - keysD, { fill: color, rx: 2 });
  s += rect(x0 + 3, -y0 - keysD, w - 6, keysD, { fill: '#f7f6f3', c: 'mr-s mr-s--thin' });
  const n = Math.floor((w - 6) / 2.4);
  for (let i = 0; i < n; i++) {
    if ([1, 3, 6, 8, 10].includes(i % 12)) { s += line(x0 + 3 + i * 2.4, -y0 - keysD, x0 + 3 + i * 2.4, -y0 - keysD * 0.45, 'mr-s'); }
  }
  return s;
}

function chair(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  const back = Math.min(8, d * 0.18);
  return rect(x0 + 2, y0 + back * 0.6, w - 4, d - back * 0.6 - 1, { fill: color, rx: 5 })
    + rect(x0, y0, w, back, { fill: shade(color, -0.2), rx: back / 2, c: 'mr-s mr-s--thin' });
}

function barStool(w, d, color) {
  const r = Math.min(w, d) / 2;
  return circle(0, 0, r, { c: 'mr-s mr-s--faint' }) + circle(0, 0, r * 0.75, { fill: color });
}

function bench(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color, rx: 3 });
  for (let i = 1; i < 3; i++) { s += line(x0 + 2, y0 + (d * i) / 3, -x0 - 2, y0 + (d * i) / 3, 'mr-s mr-s--faint'); }
  return s;
}

function bed(w, d, color, { pillows } = {}) {
  const x0 = -w / 2, y0 = -d / 2;
  const head = Math.min(8, d * 0.05);
  const n = pillows || (w >= 140 ? 2 : 1);
  let s = rect(x0, y0, w, d, { fill: shade(color, -0.06), rx: 3 });
  s += rect(x0, y0, w, head, { fill: shade(color, -0.35), rx: 2, c: 'mr-s mr-s--thin' });
  s += rect(x0 + 3, y0 + head + 2, w - 6, d - head - 5, { fill: shade(color, 0.3), rx: 4, c: 'mr-s mr-s--thin' });
  const pw = (w - 6 - (n + 1) * 5) / n;
  for (let i = 0; i < n; i++) {
    s += rect(x0 + 3 + 5 + i * (pw + 5), y0 + head + 6, pw, Math.min(40, d * 0.18), { fill: '#ffffff', rx: 6, c: 'mr-s mr-s--thin' });
  }
  // the duvet with its folded edge
  const fold = y0 + head + 6 + Math.min(40, d * 0.18) + 8;
  s += path(`M${f(x0 + 3)},${f(fold)} L${f(-x0 - 3)},${f(fold)} L${f(-x0 - 3)},${f(-y0 - 2)} L${f(x0 + 3)},${f(-y0 - 2)} Z`, { fill: color, c: 'mr-s mr-s--thin' });
  s += line(x0 + 3, fold + 10, -x0 - 3, fold + 10, 'mr-s mr-s--faint');
  return s;
}

function bunkBed(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  return bed(w, d, color, { pillows: 1 })
    + line(x0 + 3, y0 + 3, -x0 - 3, -y0 - 3, 'mr-s mr-s--faint mr-s--dash') + line(-x0 - 3, y0 + 3, x0 + 3, -y0 - 3, 'mr-s mr-s--faint mr-s--dash')
    + rect(-x0 - 2, -y0 - d * 0.45, 6, d * 0.3, { fill: shade(color, -0.3), c: 'mr-s mr-s--thin' });
}

function crib(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color, rx: 3 }) + rect(x0 + 4, y0 + 4, w - 8, d - 8, { fill: shade(color, 0.4), rx: 3, c: 'mr-s mr-s--thin' });
  for (let y = y0 + 8; y < -y0 - 4; y += 8) { s += line(x0, y, x0 + 4, y, 'mr-s mr-s--faint') + line(-x0 - 4, y, -x0, y, 'mr-s mr-s--faint'); }
  return s + rect(x0 + 10, y0 + 8, w - 20, Math.min(22, d * 0.18), { fill: '#ffffff', rx: 5, c: 'mr-s mr-s--thin' });
}

function nightstand(w, d, color) {
  return cabinet(w, d, color, { doors: 1, drawers: true }) + circle(0, -d * 0.08, Math.min(w, d) * 0.22, { fill: '#fbf3dc', c: 'mr-s mr-s--thin' });
}

function wardrobe(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  const n = Math.max(1, Math.round(w / 50));
  let s = rect(x0, y0, w, d, { fill: color, rx: 1.5 });
  for (let i = 1; i < n; i++) { s += line(x0 + (w * i) / n, d / 2 - 6, x0 + (w * i) / n, d / 2, 'mr-s mr-s--thin'); }
  s += line(x0 + 4, -y0 - 6, -x0 - 4, -y0 - 6, 'mr-s mr-s--faint');
  // the rail and the hangers
  s += line(x0 + 4, 0, -x0 - 4, 0, 'mr-s mr-s--thin');
  const hangers = Math.floor((w - 12) / 9);
  for (let i = 0; i <= hangers; i++) {
    const x = x0 + 6 + i * ((w - 12) / Math.max(1, hangers));
    s += line(x - 1.5, -d * 0.2, x + 1.5, d * 0.2, 'mr-s mr-s--faint');
  }
  return s;
}

function counter(w, d, color, { sink = false, hob = false } = {}) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color, rx: 1 });
  s += line(x0, -y0 - 4, -x0, -y0 - 4, 'mr-s mr-s--faint');
  const n = Math.max(1, Math.round(w / 60));
  for (let i = 1; i < n; i++) { s += line(x0 + (w * i) / n, -y0 - 4, x0 + (w * i) / n, -y0, 'mr-s mr-s--thin'); }
  if (sink) { s += sinkBasin(Math.min(w * 0.5, 80), d, x0 + w * 0.3); }
  if (hob) { s += hobRings(Math.min(w * 0.4, 60), d, -x0 - Math.min(w * 0.4, 60) / 2 - w * 0.1); }
  return s;
}

function sinkBasin(bw, d, cx) {
  const bd = d * 0.6;
  return rect(cx - bw / 2, -bd / 2 + 2, bw, bd, { fill: '#e3eef2', rx: 5, c: 'mr-s mr-s--thin' })
    + circle(cx, 2, Math.min(2.5, bw * 0.05), { c: 'mr-s mr-s--thin' })
    + line(cx, -d / 2 + 2, cx, -bd / 2 + 6, 'mr-s');
}

function hobRings(hw, d, cx) {
  const r = Math.min(hw, d) * 0.18;
  let s = rect(cx - hw / 2, -d * 0.38, hw, d * 0.7, { fill: '#2f3033', rx: 3, c: 'mr-s mr-s--thin' });
  for (const [dx, dy] of [[-0.25, -0.2], [0.25, -0.2], [-0.25, 0.2], [0.25, 0.2]]) {
    s += circle(cx + dx * hw, dy * d * 0.7 - d * 0.03, r, { c: 'mr-s mr-s--light' });
  }
  return s;
}

function kitchenIsland(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  return rect(x0, y0, w, d, { fill: color, rx: 2 }) + rect(x0 + 3, y0 + 3, w - 6, d - 6, { rx: 1, c: 'mr-s mr-s--faint' }) + hobRings(Math.min(w * 0.35, 60), d * 0.8, w * 0.18);
}

function wallCabinet(w, d, color) {
  return rect(-w / 2, -d / 2, w, d, { fill: color, rx: 1, c: 'mr-s mr-s--dash' }) + line(-w / 2, -d / 2, w / 2, d / 2, 'mr-s mr-s--faint mr-s--dash');
}

function fridge(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  return rect(x0, y0, w, d, { fill: color, rx: 2 }) + rect(x0 + 3, y0 + 3, w - 6, d - 8, { rx: 1, c: 'mr-s mr-s--faint' })
    + line(-x0 - 8, -y0 - 3, -x0 - 8, -y0 - 1, 'mr-s') + line(x0 + 3, y0 + 3, -x0 - 3, -y0 - 5, 'mr-s mr-s--faint');
}

function stove(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color, rx: 2 });
  const r = Math.min(w, d) * 0.17;
  for (const [dx, dy] of [[-0.24, -0.22], [0.24, -0.22], [-0.24, 0.18], [0.24, 0.18]]) { s += circle(dx * w, dy * d, r, { c: 'mr-s mr-s--light' }); }
  return s + line(x0 + 4, -y0 - 4, -x0 - 4, -y0 - 4, 'mr-s mr-s--light');
}

function sinkKitchen(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  return rect(x0, y0, w, d, { fill: color, rx: 1 }) + sinkBasin(w * 0.7, d, 0);
}

function appliance(w, d, color, { drum = false } = {}) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color, rx: 3 });
  s += line(x0 + 3, -y0 - 5, -x0 - 3, -y0 - 5, 'mr-s mr-s--faint');
  s += drum ? circle(0, -2, Math.min(w, d) * 0.3, { fill: '#dfe7ea', c: 'mr-s mr-s--thin' }) + circle(0, -2, Math.min(w, d) * 0.2, { c: 'mr-s mr-s--faint' })
    : rect(x0 + w * 0.2, y0 + d * 0.15, w * 0.6, d * 0.5, { rx: 2, c: 'mr-s mr-s--faint' });
  return s;
}

function toilet(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  const tank = Math.min(18, d * 0.3);
  return rect(x0, y0, w, tank, { fill: shade(color, -0.04), rx: 3 })
    + ellipse(0, y0 + tank + (d - tank) / 2 - 1, w * 0.45, (d - tank) / 2, { fill: color })
    + ellipse(0, y0 + tank + (d - tank) / 2, w * 0.3, (d - tank) / 2 * 0.68, { fill: '#e3eef2', c: 'mr-s mr-s--thin' });
}

function washbasin(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  return rect(x0, y0, w, d, { fill: color, rx: Math.min(w, d) * 0.25 })
    + ellipse(0, d * 0.06, w * 0.36, d * 0.3, { fill: '#e3eef2', c: 'mr-s mr-s--thin' })
    + circle(0, d * 0.06, Math.min(2.2, w * 0.04), { c: 'mr-s mr-s--thin' })
    + line(0, y0 + 2, 0, y0 + d * 0.22, 'mr-s');
}

function bathtub(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  const inset = Math.min(8, d * 0.12);
  return rect(x0, y0, w, d, { fill: color, rx: 6 })
    + rect(x0 + inset, y0 + inset, w - 2 * inset, d - 2 * inset, { fill: '#e3eef2', rx: Math.min(d * 0.35, 30), c: 'mr-s mr-s--thin' })
    + circle(-x0 - inset - 10, 0, Math.min(2.5, d * 0.04), { c: 'mr-s mr-s--thin' });
}

function shower(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  return rect(x0, y0, w, d, { fill: color, rx: 2 })
    + line(x0, y0, -x0, -y0, 'mr-s mr-s--faint') + line(-x0, y0, x0, -y0, 'mr-s mr-s--faint')
    + circle(0, 0, Math.min(3, w * 0.04), { fill: '#ffffff', c: 'mr-s mr-s--thin' })
    + line(x0, -y0 - 1, -x0, -y0 - 1, 'mr-s mr-s--glass');
}

function desk(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  return rect(x0, y0, w, d, { fill: color, rx: 2 })
    + rect(-w * 0.2, y0 + d * 0.12, w * 0.4, Math.min(5, d * 0.08), { fill: '#2f3033', rx: 1, c: 'mr-s mr-s--thin' })
    + rect(-w * 0.16, y0 + d * 0.45, w * 0.32, d * 0.22, { rx: 1.5, c: 'mr-s mr-s--faint' });
}

function officeChair(w, d, color) {
  const r = Math.min(w, d) / 2;
  let s = '';
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
    s += line(0, 0, Math.cos(a) * r * 0.95, Math.sin(a) * r * 0.95, 'mr-s mr-s--thin') + circle(Math.cos(a) * r * 0.95, Math.sin(a) * r * 0.95, r * 0.08, { fill: '#2f3033', c: 'mr-s mr-s--thin' });
  }
  s += circle(0, r * 0.08, r * 0.62, { fill: shade(color, 0.12) });
  s += path(`M${f(-r * 0.6)},${f(-r * 0.45)} Q0,${f(-r * 0.95)} ${f(r * 0.6)},${f(-r * 0.45)}`, { c: 'mr-s mr-s--back' });
  return s;
}

function rug(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color, rx: 2, c: 'mr-s mr-s--faint' });
  s += rect(x0 + Math.min(10, w * 0.06), y0 + Math.min(10, d * 0.06), w - 2 * Math.min(10, w * 0.06), d - 2 * Math.min(10, d * 0.06), { rx: 1, c: 'mr-s mr-s--faint mr-s--dash' });
  for (let y = y0 + 4; y < -y0 - 2; y += 5) { s += line(x0 - 4, y, x0, y, 'mr-s mr-s--faint') + line(-x0, y, -x0 + 4, y, 'mr-s mr-s--faint'); }
  return s;
}

function rugRound(w, d, color) {
  return ellipse(0, 0, w / 2, d / 2, { fill: color, c: 'mr-s mr-s--faint' }) + ellipse(0, 0, w / 2 * 0.82, d / 2 * 0.82, { c: 'mr-s mr-s--faint mr-s--dash' });
}

function plant(w, d, color) {
  const r = Math.min(w, d) / 2;
  let s = circle(0, 0, r * 0.55, { fill: '#c9a98a', c: 'mr-s mr-s--thin' });
  const leaves = 9;
  for (let i = 0; i < leaves; i++) {
    const a = (i / leaves) * Math.PI * 2;
    const lr = r * (i % 2 ? 0.92 : 0.78);
    const cx = Math.cos(a) * lr * 0.52, cy = Math.sin(a) * lr * 0.52;
    const deg = (a * 180) / Math.PI;
    s += `<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(lr * 0.5)}" ry="${f(lr * 0.2)}" transform="rotate(${f(deg)} ${f(cx)} ${f(cy)})" fill="${i % 2 ? color : shade(color, 0.18)}" class="mr-s mr-s--thin" ${VE}/>`;
  }
  return s + circle(0, 0, r * 0.12, { fill: shade(color, -0.25), c: 'mr-s mr-s--none' });
}

function floorLamp(w, d, color) {
  const r = Math.min(w, d) / 2;
  return circle(0, 0, r, { fill: '#fbf3dc', c: 'mr-s mr-s--thin' }) + circle(0, 0, r * 0.35, { fill: color, c: 'mr-s mr-s--thin' })
    + line(-r * 0.15, 0, r * 0.15, 0, 'mr-s mr-s--faint') + line(0, -r * 0.15, 0, r * 0.15, 'mr-s mr-s--faint');
}

function pendantLamp(w, d, color) {
  const r = Math.min(w, d) / 2;
  return circle(0, 0, r, { c: 'mr-s mr-s--dash' }) + circle(0, 0, r * 0.18, { fill: color, c: 'mr-s mr-s--thin' })
    + line(-r * 0.7, 0, -r * 0.35, 0, 'mr-s mr-s--faint') + line(r * 0.35, 0, r * 0.7, 0, 'mr-s mr-s--faint')
    + line(0, -r * 0.7, 0, -r * 0.35, 'mr-s mr-s--faint') + line(0, r * 0.35, 0, r * 0.7, 'mr-s mr-s--faint');
}

function flat(w, d, color, c = 'mr-s mr-s--thin') {
  return rect(-w / 2, -Math.max(d, 3) / 2, w, Math.max(d, 3), { fill: color, rx: 0.5, c });
}

function stairs(w, d, color) {
  const x0 = -w / 2, y0 = -d / 2;
  let s = rect(x0, y0, w, d, { fill: color });
  const treads = Math.max(3, Math.round(d / 27));
  for (let i = 1; i < treads; i++) { s += line(x0, y0 + (d * i) / treads, -x0, y0 + (d * i) / treads, 'mr-s mr-s--thin'); }
  // the walking line: up from the front to the back
  const a = Math.min(10, w * 0.1);
  s += line(0, -y0 - d * 0.06, 0, y0 + d * 0.08, 'mr-s');
  s += path(`M${f(-a / 2)},${f(y0 + d * 0.08 + a)} L0,${f(y0 + d * 0.08)} L${f(a / 2)},${f(y0 + d * 0.08 + a)}`, { c: 'mr-s' });
  s += circle(0, -y0 - d * 0.06, Math.min(2.5, w * 0.03), { fill: 'currentColor', c: 'mr-s mr-s--dot' });
  return s;
}

function column(w, d, color) {
  const round = Math.abs(w - d) < 2;
  let s = round ? circle(0, 0, w / 2, { fill: color }) : rect(-w / 2, -d / 2, w, d, { fill: color });
  // a hatch of diagonals (lines of x − y = k), cut to the rectangle or, for a round column, to the circle
  const hw = w / 2, hd = d / 2, step = Math.max(4, Math.min(w, d) / 5);
  for (let k = -(hw + hd) + step / 2; k < hw + hd; k += step) {
    let x1, x2;
    if (round) {
      const r = hw * 0.92, disc = 2 * r * r - k * k;
      if (disc <= 0) { continue; }
      x1 = (k - Math.sqrt(disc)) / 2; x2 = (k + Math.sqrt(disc)) / 2;
    } else {
      x1 = Math.max(-hw, k - hd); x2 = Math.min(hw, k + hd);
    }
    if (x2 - x1 < 0.5) { continue; }
    s += line(x1, x1 - k, x2, x2 - k, 'mr-s mr-s--faint');
  }
  return s;
}

function radiator(w, d, color) {
  const x0 = -w / 2;
  const depth = Math.max(d, 6);
  let s = rect(x0, -depth / 2, w, depth, { fill: color, rx: 1 });
  for (let x = x0 + 5; x < -x0 - 2; x += 5) { s += line(x, -depth / 2, x, depth / 2, 'mr-s mr-s--faint'); }
  return s;
}

function box(w, d, color) {
  return rect(-w / 2, -d / 2, w, d, { fill: color, rx: 2 }) + line(-w / 2, -d / 2, w / 2, d / 2, 'mr-s mr-s--faint') + line(w / 2, -d / 2, -w / 2, d / 2, 'mr-s mr-s--faint');
}

const KINDS = {
  sofa, sofaCorner, armchair,
  coffeeTable: (w, d, c) => table(w, d, c, { rx: 4 }),
  sideTable,
  tvUnit: (w, d, c) => cabinet(w, d, c, { doors: Math.max(2, Math.round(w / 60)) }),
  tv, bookshelf,
  sideboard: (w, d, c) => cabinet(w, d, c, { doors: Math.max(2, Math.round(w / 45)) }),
  fireplace, piano,
  diningTable: (w, d, c) => table(w, d, c, { rx: 3 }),
  diningTableRound: roundTable,
  chair, barStool, bench,
  bedDouble: bed, bedSingle: bed, bunkBed, crib, nightstand, wardrobe,
  dresser: (w, d, c) => cabinet(w, d, c, { doors: Math.max(2, Math.round(w / 50)), drawers: true }),
  kitchenCounter: (w, d, c) => counter(w, d, c, { sink: w >= 160, hob: w >= 200 }),
  kitchenIsland, wallCabinet, fridge, stove, sinkKitchen,
  dishwasher: (w, d, c) => appliance(w, d, c),
  toilet, washbasin, bathtub, shower,
  washingMachine: (w, d, c) => appliance(w, d, c, { drum: true }),
  desk, officeChair,
  shelf: bookshelf,
  rug, rugRound, plant, floorLamp, pendantLamp,
  mirror: (w, d) => flat(w, d, '#d6e4ea', 'mr-s mr-s--glass'),
  artwork: (w, d, c) => flat(w, d, c),
  stairs, column, radiator,
};

/** The kinds this file draws (every kind of Catalog.cs). */
export const KNOWN_KINDS = Object.keys(KINDS);

/** The symbol of a piece of furniture in its own coordinates (centre 0,0; back towards −y). An unknown kind is a box with a cross. */
export function symbol(kind, w, d, color) {
  const width = Math.max(1, +w || 60), depth = Math.max(1, +d || 60);
  const draw = KINDS[kind] || box;
  return draw(width, depth, color || '#b9b4ab');
}

// the stroke classes as presentation attributes, for a symbol outside the plan (no plan2d.css needed); STROKE is replaced by the stroke colour of the call
const STROKES = {
  'mr-s': { stroke: 'STROKE', 'stroke-width': '1' },
  'mr-s--thin': { 'stroke-width': '.7' },
  'mr-s--faint': { 'stroke-opacity': '.42', 'stroke-width': '.6' },
  'mr-s--dash': { 'stroke-dasharray': '3 2' },
  'mr-s--light': { stroke: '#c7c7cc', 'stroke-width': '.8' },
  'mr-s--glass': { stroke: '#7fb0c7' },
  'mr-s--none': { stroke: 'none' },
  'mr-s--back': { 'stroke-width': '3' },
  'mr-s--dot': { stroke: 'none', fill: 'STROKE' },
};

function classToAttributes(list, element) {
  const attrs = {};
  for (const c of list.split(/\s+/)) { Object.assign(attrs, STROKES[c] || {}); }
  // a fill of the class wins over the element's own (the dot)
  if (attrs.fill) { element.fill = attrs.fill; delete attrs.fill; }
  return Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ');
}

/**
 * The top view of a kind as a complete, standalone <svg> (a tile of the catalog): centred, scaled to fit size × size, presentation attributes only (no class, no style),
 * the strokes in a mid grey that reads on the light fills of most pieces and on a light or dark tile (stroke: 'currentColor' follows the text colour instead).
 * w, d, color default to a square piece in grey; pass the catalog's sizes for the real proportions.
 */
export function symbolSvg(kind, { w = 60, d = 60, color = '#b9b4ab', size = 56, stroke = '#5a5a5f' } = {}) {
  const width = Math.max(1, +w || 60), depth = Math.max(1, +d || 60);
  const m = Math.max(width, depth) * 1.14 + 8;
  const inner = symbol(kind, width, depth, color).replace(/(<\w+)([^>]*?) class="([^"]+)"([^>]*?)(\/?>)/g, (all, tag, before, list, after, end) => {
    const element = {};
    const attrs = classToAttributes(list, element);
    let rest = `${before}${after}`;
    if (element.fill) { rest = rest.replace(/ fill="[^"]*"/, '') + ` fill="${element.fill}"`; }
    return `${tag}${rest} ${attrs}${end}`;
  });
  const strokeColor = /^(#[0-9a-f]{3,8}|currentColor)$/i.test(stroke) ? stroke : '#5a5a5f';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(-m / 2)} ${f(-m / 2)} ${f(m)} ${f(m)}" width="${size}" height="${size}" `
    + `stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" focusable="false">${inner.replaceAll('STROKE', strokeColor)}</svg>`;
}
