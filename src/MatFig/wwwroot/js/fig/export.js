// Exports of layers and pages (docs/EDITOR.md "export.js"): SVG through render.js (images inlined as data URLs, fonts as the system
// stacks), PNG and JPG through a canvas at any scale, the export settings of a layer, several files as one ZIP, and the download.
//
//   const blob = await exportNode(doc, id, { format: 'png', scale: 2, imageUrl: '/s/<token>/img/{id}' });
//   downloadBlob(blob, exportFileName(node, { format: 'png', scale: 2 }));
import * as M from './model.js';
import { svgString, exportBounds } from './render.js';

export const EXPORT_SCALES = Object.freeze([0.5, 0.75, 1, 1.5, 2, 3, 4]);

/** What a layer without export settings offers: PNG 1×, 2×, 3×, SVG and JPG 2×. */
export const DEFAULT_EXPORTS = Object.freeze([
  Object.freeze({ format: 'png', scale: 1, suffix: '' }),
  Object.freeze({ format: 'png', scale: 2, suffix: '' }),
  Object.freeze({ format: 'png', scale: 3, suffix: '' }),
  Object.freeze({ format: 'svg', scale: 1, suffix: '' }),
  Object.freeze({ format: 'jpg', scale: 2, suffix: '' }),
]);

const MIME = { png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml' };

/** The export settings of a layer (checked), or the defaults when it has none. */
export function exportSettings(node) {
  const list = Array.isArray(node?.exports) ? node.exports.filter(e => e && M.EXPORT_FORMATS.includes(e.format)) : [];
  if (!list.length) { return DEFAULT_EXPORTS.map(e => ({ ...e })); }
  return list.map(e => ({ format: e.format, scale: M.clamp(Number(e.scale) || 1, 0.5, 4), suffix: String(e.suffix ?? '') }));
}

/** A name that every file system takes. */
export function safeFileName(name, fallback = 'export') {
  const s = String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120).trim();
  return s || fallback;
}

/** "Login@2x.png", "Icon-dark.svg" (the scale only when it is not 1, never for SVG). */
export function exportFileName(node, setting = {}) {
  const format = M.EXPORT_FORMATS.includes(setting.format) ? setting.format : 'png';
  const base = safeFileName(node?.name || node?.id, 'export');
  const suffix = setting.suffix ? safeFileName(setting.suffix, '') : '';
  const scale = Number(setting.scale) || 1;
  const at = format !== 'svg' && scale !== 1 ? `@${M.round(scale, 2)}x` : '';
  return `${base}${suffix}${at}.${format}`;
}

const isSmallDevice = () => typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 && /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent ?? '');

/**
 * The scale a raster export really gets: what was asked for, reduced so the picture stays within what a canvas can hold (16 384 px a
 * side; 16.7 megapixels on iOS, 100 elsewhere).
 */
export function rasterScale(width, height, scale) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  let s = Math.max(0.01, Number(scale) || 1);
  s = Math.min(s, 16384 / w, 16384 / h);
  const area = isSmallDevice() ? 16_700_000 : 100_000_000;
  if (w * h * s * s > area) { s = Math.sqrt(area / (w * h)); }
  return s;
}

async function rasterize(svgText, width, height, { type, quality = 0.92, background = null }) {
  const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('The picture could not be drawn.'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('The picture could not be made.'))), type, quality);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * A layer, an instance child (virtual id) or a page as a file: { format: 'png' | 'jpg' | 'svg', scale (0.5…4; raster only), imageUrl
 * (where the images are: function or template), background (a colour behind a layer; a JPG gets white without one), quality (JPG) }.
 * A page shows its background and everything on it. Returns a Promise of a Blob.
 */
export async function exportNode(doc, nodeId, opts = {}) {
  const format = M.EXPORT_FORMATS.includes(opts.format) ? opts.format : 'png';
  const page = M.findPage(doc, nodeId);
  const node = page ? null : M.findNode(doc, nodeId);
  if (!page && !node?.type) { throw new Error('Nothing to export.'); }
  const bounds = exportBounds(doc, nodeId);
  const background = opts.background ?? (format === 'jpg' && !page ? '#ffffff' : null);
  const base = { imageUrl: opts.imageUrl ?? '/img/{id}', fetch: opts.fetch };
  if (!page && typeof background === 'string') { base.background = background; }
  if (format === 'svg') {
    const svg = await svgString(doc, nodeId, { ...base, inlineImages: true });
    return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${svg}`], { type: MIME.svg });
  }
  const scale = rasterScale(bounds.width, bounds.height, opts.scale ?? 1);
  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));
  const svg = await svgString(doc, nodeId, { ...base, inlineImages: true, width, height });
  return rasterize(svg, width, height, { type: MIME[format], quality: opts.quality ?? 0.92, background: format === 'jpg' ? (background ?? '#ffffff') : null });
}

// ---- ZIP (stored, no compression: pictures are compressed already) -----------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
    table[n] = c >>> 0;
  }
  return table;
})();

/** The CRC-32 of bytes (as ZIP wants it). */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) { c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); }
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(date) {
  return {
    time: ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | (Math.floor(date.getSeconds() / 2) & 31),
    date: (((date.getFullYear() - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31),
  };
}

/** Names made unique within a list: "a.png", "a (2).png". */
function uniqueNames(files) {
  const used = new Set();
  return files.map(f => {
    let name = f.name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 2; used.has(name.toLowerCase()); i++) { name = `${stem} (${i})${ext}`; }
    used.add(name.toLowerCase());
    return { ...f, name };
  });
}

/** Files ([{ name, blob | bytes }]) as one ZIP (a Blob). Names in UTF-8; folders with "/" in the name. */
export async function zipFiles(files, { date = new Date() } = {}) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const { time, date: day } = dosTime(date);
  for (const f of uniqueNames(files)) {
    const data = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(await f.blob.arrayBuffer());
    const name = encoder.encode(f.name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local, name, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, time, true);
    entry.setUint16(14, day, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(38, 0, true);
    entry.setUint32(42, offset, true);
    central.push(entry, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, central.length / 2, true);
  end.setUint16(10, central.length / 2, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

/**
 * Every export setting of a layer (else the defaults): one file → { blob, name }, several → a ZIP named after the layer.
 * Options as exportNode (imageUrl …) and `settings` (a list instead of the layer's own).
 */
export async function exportAll(doc, nodeId, opts = {}) {
  const node = M.findNode(doc, nodeId);
  if (!node?.type) { throw new Error('Nothing to export.'); }
  const settings = opts.settings ?? exportSettings(node);
  const files = [];
  for (const s of settings) {
    files.push({ name: exportFileName(node, s), blob: await exportNode(doc, nodeId, { ...opts, format: s.format, scale: s.scale }) });
  }
  if (files.length === 1) { return files[0]; }
  return { name: `${safeFileName(node.name, 'export')}.zip`, blob: await zipFiles(files) };
}

/** The top-level frames of a page as pictures in one ZIP: { blob, name }. Options: format, scale, imageUrl, name (of the ZIP). */
export async function exportFrames(doc, pageId, opts = {}) {
  const page = M.findPage(doc, pageId) ?? doc.pages[0];
  const format = M.EXPORT_FORMATS.includes(opts.format) ? opts.format : 'png';
  const scale = Number(opts.scale) || 2;
  const files = [];
  for (const frame of M.topLevelFrames(page).filter(f => f.visible !== false)) {
    files.push({ name: exportFileName(frame, { format, scale }), blob: await exportNode(doc, frame.id, { ...opts, format, scale }) });
    opts.onProgress?.(files.length);
  }
  return { name: `${safeFileName(opts.name ?? page.name, 'frames')}.zip`, blob: await zipFiles(files) };
}

/** Saves a Blob as a file (the browser's download). */
export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(name, 'download');
  a.rel = 'noopener';
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
