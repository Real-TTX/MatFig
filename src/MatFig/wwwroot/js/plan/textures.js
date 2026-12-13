// The surfaces of a plan, painted on a canvas: the floor coverings (Catalog.Floorings) and the wall finishes (Catalog.WallFinishes). No three.js here:
// view3d.js turns a canvas into a texture, the inspector of editor.js shows small previews. Every canvas repeats without a seam; tileX / tileY say how many
// metres one canvas covers, so a pattern has its real size on any wall or floor.
//
//   paintFloor('oak', '#c8a67a')            → { canvas, tileX, tileY, roughness }
//   paintWall('brick', '#a4553b')           → { canvas, tileX, tileY, roughness, tint }   tint: the colour may be chosen freely
//   preview('wall', 'wallpaperDamask', '#e8e1d4')   → a data: URL of 96 × 96 px (cached)

const FLOOR_ROUGHNESS = { oak: 0.55, walnut: 0.5, ash: 0.6, smokedOak: 0.5, herringbone: 0.5, tilesLight: 0.22, tilesDark: 0.28, stone: 0.55, marble: 0.12, terrazzo: 0.3, concrete: 0.85, carpet: 1, vinyl: 0.45 };

export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}

const seedOf = s => s.split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToHex(h, s, l) {
  const f = n => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return '#' + [f(0), f(8), f(4)].map(v => v.toString(16).padStart(2, '0')).join('');
}

/** The colour a little lighter (amount > 0) or darker (< 0), its saturation moved along. */
export function tone(hex, amount) {
  const [h, s, l] = hexToHsl(/^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#cccccc');
  return hslToHex(h, Math.max(0, Math.min(1, s + amount * 0.2)), Math.max(0, Math.min(1, l + amount)));
}

/** Speckles and soft blotches that wrap around the edges (the texture repeats without a seam). */
export function noise(g, size, rand, { blotches = 0, blotchSize = 60, speckles = 0, dark = 'rgba(0,0,0,0.06)', light = 'rgba(255,255,255,0.06)', height = size } = {}) {
  for (let i = 0; i < blotches; i++) {
    const x = rand() * size, y = rand() * height, r = blotchSize * (0.4 + rand());
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
    grad.addColorStop(0, rand() < 0.5 ? dark : light);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    for (const dx of [-size, 0, size]) {
      for (const dy of [-height, 0, height]) {
        if (x + dx + r < 0 || x + dx - r > size || y + dy + r < 0 || y + dy - r > height) { continue; }
        g.save(); g.translate(x + dx, y + dy); g.fillRect(-r, -r, 2 * r, 2 * r); g.restore();
      }
    }
  }
  for (let i = 0; i < speckles; i++) {
    g.fillStyle = rand() < 0.5 ? dark : light;
    const s = 1 + rand() * 1.6;
    g.fillRect(rand() * size, rand() * height, s, s);
  }
}

function drawPlanks(g, size, rand, base, { plankPx, minLen, maxLen, knots = 0, variation = 0.05, grain = 0.08 }) {
  const rows = Math.round(size / plankPx);
  for (let row = 0; row < rows; row++) {
    const y = row * plankPx;
    let x = -rand() * maxLen;
    while (x < size) {
      const len = minLen + rand() * (maxLen - minLen);
      const color = tone(base, (rand() - 0.5) * variation * 2);
      const draw = ox => {
        g.save();
        g.beginPath(); g.rect(x + ox, y, len, plankPx); g.clip();
        g.fillStyle = color; g.fillRect(x + ox, y, len, plankPx);
        const lines = Math.round(plankPx / 3);
        for (let i = 0; i < lines; i++) {
          const ly = y + rand() * plankPx;
          g.strokeStyle = rand() < 0.6 ? `rgba(60,35,15,${grain * (0.4 + rand())})` : `rgba(255,240,220,${grain * 0.6 * rand()})`;
          g.lineWidth = 0.6 + rand() * 1.4;
          g.beginPath();
          g.moveTo(x + ox, ly);
          const amp = 1 + rand() * 3, freq = 0.004 + rand() * 0.01, phase = rand() * 6;
          for (let px = 0; px <= len; px += 24) { g.lineTo(x + ox + px, ly + Math.sin(px * freq + phase) * amp); }
          g.stroke();
        }
        for (let k = 0; k < knots; k++) {
          if (rand() > 0.25) { continue; }
          const kx = x + ox + rand() * len, ky = y + plankPx * (0.3 + rand() * 0.4);
          const grad = g.createRadialGradient(kx, ky, 0, kx, ky, 6 + rand() * 8);
          grad.addColorStop(0, 'rgba(60,35,15,0.45)'); grad.addColorStop(1, 'rgba(60,35,15,0)');
          g.fillStyle = grad; g.beginPath(); g.ellipse(kx, ky, 14, 6, 0, 0, Math.PI * 2); g.fill();
        }
        g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x + ox, y, len, 1.5); g.fillRect(x + ox, y, 1.5, plankPx);
        g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x + ox, y + plankPx - 2, len, 1);
        g.restore();
      };
      draw(0);
      if (x + len > size) { draw(-size); }
      if (x < 0) { draw(size); }
      x += len;
    }
  }
}

/** Marble: a soft cloud with thin dark veins that wrap. */
function drawMarble(g, size, rand, base) {
  noise(g, size, rand, { blotches: 90, blotchSize: 160, speckles: 0, dark: 'rgba(80,80,90,0.05)', light: 'rgba(255,255,255,0.18)' });
  for (let v = 0; v < 9; v++) {
    let x = rand() * size, y = 0;
    g.strokeStyle = `rgba(70,70,80,${0.12 + rand() * 0.22})`;
    g.lineWidth = 0.6 + rand() * 2.2;
    g.beginPath(); g.moveTo(x, y);
    while (y < size) { x += (rand() - 0.5) * 60; y += 20 + rand() * 30; g.lineTo(x, y); }
    g.stroke();
  }
  // the slabs: a faint joint every half canvas
  g.fillStyle = tone(base, -0.12); g.fillRect(0, 0, size, 2); g.fillRect(0, 0, 2, size); g.fillRect(0, size / 2, size, 2); g.fillRect(size / 2, 0, 2, size);
}

/** Terrazzo: chips of stone in a few colours on a light ground. */
function drawTerrazzo(g, size, rand, base) {
  const chips = ['#7a7166', '#b9ada0', '#3f3d3a', '#d8cfc4', '#9a6f55', '#c9bfb2'];
  for (let i = 0; i < 2600; i++) {
    const x = rand() * size, y = rand() * size, r = 2 + rand() * (rand() < 0.1 ? 14 : 6);
    g.fillStyle = chips[Math.floor(rand() * chips.length)];
    g.beginPath();
    const sides = 5 + Math.floor(rand() * 3);
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2 + rand() * 0.6, rr = r * (0.6 + rand() * 0.5);
      const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
      if (k === 0) { g.moveTo(px, py); } else { g.lineTo(px, py); }
    }
    g.closePath(); g.fill();
  }
  noise(g, size, rand, { blotches: 30, blotchSize: 120, speckles: 1500, dark: 'rgba(0,0,0,0.03)', light: 'rgba(255,255,255,0.05)' });
  g.fillStyle = tone(base, -0.1); g.fillRect(0, 0, size, 2); g.fillRect(0, 0, 2, size);
}

/** A canvas for a floor covering. */
export function paintFloor(id, base) {
  const size = 1024;
  const canvas = document.createElement('canvas');
  let tileX = 2, tileY = 2;
  canvas.width = size; canvas.height = size;
  const g = canvas.getContext('2d');
  const rand = rng(seedOf(id));
  g.fillStyle = base; g.fillRect(0, 0, size, size);
  switch (id) {
    case 'oak': drawPlanks(g, size, rand, base, { plankPx: 96, minLen: 380, maxLen: 900, knots: 2, variation: 0.05, grain: 0.09 }); break;
    case 'walnut': drawPlanks(g, size, rand, base, { plankPx: 96, minLen: 420, maxLen: 900, knots: 1, variation: 0.06, grain: 0.12 }); break;
    case 'smokedOak': drawPlanks(g, size, rand, base, { plankPx: 112, minLen: 500, maxLen: 1000, knots: 3, variation: 0.06, grain: 0.14 }); break;
    case 'ash': drawPlanks(g, size, rand, base, { plankPx: 112, minLen: 500, maxLen: 1000, knots: 0, variation: 0.035, grain: 0.06 }); break;
    case 'vinyl': drawPlanks(g, size, rand, base, { plankPx: 120, minLen: 600, maxLen: 1024, knots: 0, variation: 0.025, grain: 0.04 }); tileX = tileY = 2.4; break;
    case 'herringbone': {
      const block = 128, steps = 8;
      canvas.width = 2 * block; canvas.height = steps * block / 2;
      const w = canvas.width, h = canvas.height;
      g.fillStyle = base; g.fillRect(0, 0, w, h);
      for (let col = 0; col < 2; col++) {
        const x0 = col * block, dir = col === 0 ? 1 : -1;
        for (let i = -2; i < steps + 2; i++) {
          const y = i * block / 2;
          const color = tone(base, (rand() - 0.5) * 0.12);
          const path = () => {
            g.beginPath();
            if (dir > 0) { g.moveTo(x0, y); g.lineTo(x0 + block, y + block); g.lineTo(x0 + block, y + block * 1.5); g.lineTo(x0, y + block / 2); } else { g.moveTo(x0 + block, y); g.lineTo(x0, y + block); g.lineTo(x0, y + block * 1.5); g.lineTo(x0 + block, y + block / 2); }
            g.closePath();
          };
          for (const oy of [0, -h, h]) {
            g.save(); g.translate(0, oy);
            path(); g.fillStyle = color; g.fill();
            g.save(); path(); g.clip();
            for (let k = 0; k < 8; k++) {
              g.strokeStyle = `rgba(60,35,15,${0.05 + rand() * 0.08})`; g.lineWidth = 0.8;
              const off = rand() * block / 2;
              g.beginPath(); g.moveTo(x0, y + off); g.lineTo(x0 + block, y + off + dir * block); g.stroke();
            }
            g.restore();
            path(); g.strokeStyle = 'rgba(40,25,10,0.35)'; g.lineWidth = 1.2; g.stroke();
            g.restore();
          }
        }
      }
      tileX = 2 * 0.42; tileY = steps * 0.21;
      break;
    }
    case 'tilesLight':
    case 'tilesDark': {
      const n = 2, cell = size / n, grout = 5;
      g.fillStyle = id === 'tilesDark' ? tone(base, -0.1) : tone(base, -0.12);
      g.fillRect(0, 0, size, size);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          g.fillStyle = tone(base, (rand() - 0.5) * 0.04);
          g.fillRect(i * cell + grout / 2, j * cell + grout / 2, cell - grout, cell - grout);
          g.save(); g.beginPath(); g.rect(i * cell + grout / 2, j * cell + grout / 2, cell - grout, cell - grout); g.clip();
          noise(g, size, rand, { blotches: 10, blotchSize: 120, speckles: 900, dark: 'rgba(0,0,0,0.035)', light: 'rgba(255,255,255,0.05)' });
          g.restore();
        }
      }
      tileX = tileY = 1.2;
      break;
    }
    case 'stone': {
      const rowH = size / 4;
      g.fillStyle = tone(base, -0.18); g.fillRect(0, 0, size, size);
      for (let r = 0; r < 4; r++) {
        let x = -rand() * size / 3;
        while (x < size) {
          const len = size / 5 + rand() * size / 3;
          const color = tone(base, (rand() - 0.5) * 0.1);
          for (const ox of [0, -size, size]) {
            if (x + ox > size || x + ox + len < 0) { continue; }
            g.fillStyle = color; g.fillRect(x + ox + 3, r * rowH + 3, len - 6, rowH - 6);
          }
          x += len;
        }
      }
      noise(g, size, rand, { blotches: 60, blotchSize: 70, speckles: 3000, dark: 'rgba(0,0,0,0.05)', light: 'rgba(255,255,255,0.06)' });
      tileX = tileY = 2.4;
      break;
    }
    case 'marble': drawMarble(g, size, rand, base); tileX = tileY = 1.6; break;
    case 'terrazzo': drawTerrazzo(g, size, rand, base); tileX = tileY = 1.2; break;
    case 'concrete':
      noise(g, size, rand, { blotches: 140, blotchSize: 110, speckles: 6000, dark: 'rgba(0,0,0,0.05)', light: 'rgba(255,255,255,0.05)' });
      for (let i = 0; i < 160; i++) { g.fillStyle = 'rgba(0,0,0,0.18)'; g.beginPath(); g.arc(rand() * size, rand() * size, 0.8 + rand() * 1.6, 0, Math.PI * 2); g.fill(); }
      tileX = tileY = 2.5;
      break;
    case 'carpet':
      noise(g, size, rand, { blotches: 40, blotchSize: 80, speckles: 40000, dark: 'rgba(0,0,0,0.07)', light: 'rgba(255,255,255,0.07)' });
      tileX = tileY = 1;
      break;
    default:
      noise(g, size, rand, { blotches: 40, blotchSize: 90, speckles: 4000 });
  }
  return { canvas, tileX, tileY, roughness: FLOOR_ROUGHNESS[id] ?? 0.6 };
}

// ---- wall finishes -----------------------------------------------------------------------------------------------------------------------

/** One ornament of a damask wallpaper: a symmetric leaf-and-scroll shape around (cx, cy). */
function damaskMotif(g, cx, cy, s) {
  g.beginPath();
  g.moveTo(cx, cy - s);
  g.bezierCurveTo(cx + s * 0.55, cy - s * 0.7, cx + s * 0.25, cy - s * 0.15, cx + s * 0.6, cy);
  g.bezierCurveTo(cx + s * 0.25, cy + s * 0.15, cx + s * 0.55, cy + s * 0.7, cx, cy + s);
  g.bezierCurveTo(cx - s * 0.55, cy + s * 0.7, cx - s * 0.25, cy + s * 0.15, cx - s * 0.6, cy);
  g.bezierCurveTo(cx - s * 0.25, cy - s * 0.15, cx - s * 0.55, cy - s * 0.7, cx, cy - s);
  g.fill();
  g.beginPath(); g.ellipse(cx, cy, s * 0.12, s * 0.32, 0, 0, Math.PI * 2); g.fill();
  for (const dx of [-1, 1]) {
    g.beginPath(); g.ellipse(cx + dx * s * 0.78, cy - s * 0.55, s * 0.08, s * 0.2, dx * 0.6, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(cx + dx * s * 0.78, cy + s * 0.55, s * 0.08, s * 0.2, -dx * 0.6, 0, Math.PI * 2); g.fill();
  }
}

/** A small flower of five petals. */
function flower(g, cx, cy, r, petal, heart) {
  g.fillStyle = petal;
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    g.beginPath(); g.ellipse(cx + Math.cos(a) * r * 0.55, cy + Math.sin(a) * r * 0.55, r * 0.45, r * 0.28, a, 0, Math.PI * 2); g.fill();
  }
  g.fillStyle = heart; g.beginPath(); g.arc(cx, cy, r * 0.22, 0, Math.PI * 2); g.fill();
}

/**
 * A wall finish on a canvas, in the colour of the person's choice where the finish takes one (paint, plaster, the wallpapers, tiles, wood) and in its own colour
 * otherwise (brick, stone, concrete take the colour as a tint of their natural tone).
 */
export function paintWall(finish, color) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const g = canvas.getContext('2d');
  const rand = rng(seedOf(finish + color));
  const base = /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#f3f0ea';
  let tileX = 1, tileY = 1, roughness = 0.92;
  g.fillStyle = base; g.fillRect(0, 0, size, size);
  switch (finish) {
    case 'paint':
      noise(g, size, rand, { blotches: 20, blotchSize: 140, speckles: 600, dark: 'rgba(0,0,0,0.012)', light: 'rgba(255,255,255,0.02)' });
      tileX = tileY = 2;
      break;
    case 'plaster':
      noise(g, size, rand, { blotches: 160, blotchSize: 40, speckles: 9000, dark: 'rgba(0,0,0,0.045)', light: 'rgba(255,255,255,0.06)' });
      tileX = tileY = 1;
      roughness = 0.98;
      break;
    case 'wallpaperStripes': {
      const stripe = size / 8;
      for (let i = 0; i < 8; i++) {
        g.fillStyle = i % 2 ? tone(base, -0.06) : tone(base, 0.03);
        g.fillRect(i * stripe, 0, stripe, size);
        g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(i * stripe + stripe * 0.48, 0, 1.5, size);
      }
      noise(g, size, rand, { speckles: 2500, dark: 'rgba(0,0,0,0.025)', light: 'rgba(255,255,255,0.03)' });
      tileX = tileY = 0.8;
      roughness = 0.8;
      break;
    }
    case 'wallpaperDamask': {
      g.fillStyle = tone(base, -0.07);
      for (const [cx, cy] of [[size / 4, size / 4], [size * 3 / 4, size * 3 / 4], [size * 3 / 4, -size / 4], [size / 4, size * 5 / 4], [-size / 4, size * 3 / 4], [size * 5 / 4, size / 4], [size * 5 / 4, size * 5 / 4], [-size / 4, -size / 4]]) {
        damaskMotif(g, cx, cy, size * 0.2);
      }
      noise(g, size, rand, { speckles: 2000, dark: 'rgba(0,0,0,0.02)', light: 'rgba(255,255,255,0.04)' });
      tileX = tileY = 0.6;
      roughness = 0.75;
      break;
    }
    case 'wallpaperFloral': {
      const petal = tone(base, -0.16), heart = tone(base, -0.3), leaf = '#7f9a76';
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          const cx = (i + (j % 2) * 0.5 + 0.25) * size / 4, cy = (j + 0.5) * size / 4;
          for (const [ox, oy] of [[0, 0], [-size, 0], [size, 0]]) {
            g.fillStyle = leaf;
            g.beginPath(); g.ellipse(cx + ox + 16, cy + oy + 10, 10, 4, 0.7, 0, Math.PI * 2); g.fill();
            flower(g, cx + ox, cy + oy, 18, petal, heart);
          }
        }
      }
      tileX = tileY = 0.5;
      roughness = 0.8;
      break;
    }
    case 'wallpaperGeometric': {
      // a lattice of diamonds with a dot where the lines cross: it repeats on the square canvas
      const cell = size / 4;
      g.strokeStyle = tone(base, -0.16); g.lineWidth = 2.5;
      for (let k = -4; k <= 8; k++) {
        g.beginPath(); g.moveTo(k * cell, 0); g.lineTo(k * cell + size, size); g.stroke();
        g.beginPath(); g.moveTo(k * cell, 0); g.lineTo(k * cell - size, size); g.stroke();
      }
      g.fillStyle = tone(base, -0.28);
      for (let i = 0; i <= 4; i++) {
        for (let j = 0; j <= 4; j++) {
          g.beginPath(); g.arc(i * cell, j * cell, 4, 0, Math.PI * 2); g.fill();
          g.beginPath(); g.arc(i * cell + cell / 2, j * cell + cell / 2, 4, 0, Math.PI * 2); g.fill();
        }
      }
      tileX = tileY = 0.6;
      roughness = 0.78;
      break;
    }
    case 'wallpaperLinen':
      for (let y = 0; y < size; y += 3) { g.fillStyle = `rgba(0,0,0,${0.015 + rand() * 0.03})`; g.fillRect(0, y, size, 1); }
      for (let x = 0; x < size; x += 3) { g.fillStyle = `rgba(255,255,255,${0.02 + rand() * 0.04})`; g.fillRect(x, 0, 1, size); }
      noise(g, size, rand, { blotches: 30, blotchSize: 60, speckles: 1500, dark: 'rgba(0,0,0,0.025)', light: 'rgba(255,255,255,0.03)' });
      tileX = tileY = 0.6;
      roughness = 0.9;
      break;
    case 'brick':
    case 'brickWhite': {
      const rows = 8, rowH = size / rows, brickW = size / 2, mortar = 5;
      const brickBase = finish === 'brickWhite' ? base : base;
      g.fillStyle = finish === 'brickWhite' ? tone(brickBase, -0.08) : '#cfc8bd'; g.fillRect(0, 0, size, size);
      for (let r = 0; r < rows; r++) {
        const offset = r % 2 ? brickW / 2 : 0;
        for (let k = -1; k < 3; k++) {
          const x = k * brickW + offset;
          g.fillStyle = tone(brickBase, (rand() - 0.5) * (finish === 'brickWhite' ? 0.04 : 0.16));
          g.fillRect(x + mortar / 2, r * rowH + mortar / 2, brickW - mortar, rowH - mortar);
        }
      }
      noise(g, size, rand, { blotches: 80, blotchSize: 30, speckles: 6000, dark: 'rgba(0,0,0,0.06)', light: 'rgba(255,255,255,0.05)' });
      tileX = 0.5; tileY = rows * 0.0625;           // bricks of 24 × 6 cm with the joints
      roughness = 0.95;
      break;
    }
    case 'stoneWall': {
      g.fillStyle = tone(base, -0.25); g.fillRect(0, 0, size, size);
      for (let i = 0; i < 46; i++) {
        const cx = rand() * size, cy = rand() * size, rx = 28 + rand() * 46, ry = 18 + rand() * 30;
        const c = tone(base, (rand() - 0.5) * 0.22);
        for (const ox of [-size, 0, size]) {
          for (const oy of [-size, 0, size]) {
            g.fillStyle = c; g.beginPath(); g.ellipse(cx + ox, cy + oy, rx, ry, rand() * 0.6, 0, Math.PI * 2); g.fill();
          }
        }
      }
      noise(g, size, rand, { blotches: 60, blotchSize: 40, speckles: 5000, dark: 'rgba(0,0,0,0.08)', light: 'rgba(255,255,255,0.06)' });
      tileX = tileY = 1.4;
      roughness = 0.96;
      break;
    }
    case 'concreteWall':
      noise(g, size, rand, { blotches: 90, blotchSize: 80, speckles: 5000, dark: 'rgba(0,0,0,0.05)', light: 'rgba(255,255,255,0.05)' });
      // formwork panels with their tie holes
      g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, 0, size, 2); g.fillRect(0, 0, 2, size);
      for (const [x, y] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) { g.fillStyle = 'rgba(0,0,0,0.3)'; g.beginPath(); g.arc(x * size, y * size, 5, 0, Math.PI * 2); g.fill(); }
      tileX = 2.5; tileY = 1.25;
      roughness = 0.85;
      break;
    case 'woodPanel': {
      const boards = 6, w = size / boards;
      for (let i = 0; i < boards; i++) {
        g.fillStyle = tone(base, (rand() - 0.5) * 0.08); g.fillRect(i * w, 0, w, size);
        for (let k = 0; k < 14; k++) {
          g.strokeStyle = `rgba(60,35,15,${0.05 + rand() * 0.08})`; g.lineWidth = 0.8 + rand();
          const x = i * w + rand() * w;
          g.beginPath(); g.moveTo(x, 0);
          for (let y = 0; y <= size; y += 32) { g.lineTo(x + Math.sin(y * 0.02 + k) * 2, y); }
          g.stroke();
        }
        g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(i * w, 0, 2, size);
        g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(i * w + 2, 0, 1, size);
      }
      tileX = 0.72; tileY = 1.2;
      roughness = 0.6;
      break;
    }
    case 'tilesSquare':
    case 'tilesSubway': {
      const subway = finish === 'tilesSubway';
      const cols = subway ? 4 : 5, rows = subway ? 8 : 5, cw = size / cols, rh = size / rows, grout = 4;
      g.fillStyle = tone(base, -0.12); g.fillRect(0, 0, size, size);
      for (let r = 0; r < rows; r++) {
        const offset = subway && r % 2 ? cw / 2 : 0;
        for (let k = -1; k <= cols; k++) {
          const x = k * cw + offset;
          const grad = g.createLinearGradient(x, r * rh, x, (r + 1) * rh);
          grad.addColorStop(0, tone(base, 0.05)); grad.addColorStop(1, tone(base, -0.03));
          g.fillStyle = grad;
          g.fillRect(x + grout / 2, r * rh + grout / 2, cw - grout, rh - grout);
        }
      }
      tileX = subway ? 0.6 : 0.75; tileY = subway ? 0.6 : 0.75;   // 15 × 7.5 cm metro tiles, 15 × 15 cm squares
      roughness = 0.18;
      break;
    }
    default:
      noise(g, size, rand, { speckles: 2000 });
  }
  return { canvas, tileX, tileY, roughness };
}

// ---- previews for the inspector ------------------------------------------------------------------------------------------------------------

const previews = new Map();

/** A data: URL of a small square of the surface (cached per kind, id and colour). */
export function preview(kind, id, color, px = 96) {
  const key = `${kind}|${id}|${color}|${px}`;
  let url = previews.get(key);
  if (url) { return url; }
  const { canvas, tileX } = kind === 'floor' ? paintFloor(id, color) : paintWall(id, color);
  const out = document.createElement('canvas');
  out.width = out.height = px;
  const g = out.getContext('2d');
  // show about 60 cm of the surface (enough to read the pattern): the canvas covers tileX metres
  const share = Math.min(1, 0.6 / (tileX || 1));
  const sw = canvas.width * share, sh = Math.min(canvas.height, sw);
  g.drawImage(canvas, 0, 0, sw, sh, 0, 0, px, px);
  url = out.toDataURL('image/png');
  previews.set(key, url);
  return url;
}
