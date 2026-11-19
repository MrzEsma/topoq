// Generates assets/icon.png (32x32) with zero dependencies — a purple rounded
// square with a white mic glyph. Used for the tray icon and window icon.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const W = 32;
const H = 32;
const px = Buffer.alloc(W * H * 4, 0);

function set(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  const ia = a / 255;
  px[i] = Math.round(r * ia + px[i] * (1 - ia));
  px[i + 1] = Math.round(g * ia + px[i + 1] * (1 - ia));
  px[i + 2] = Math.round(b * ia + px[i + 2] * (1 - ia));
  px[i + 3] = Math.max(px[i + 3], a);
}

// rounded-rect mask, radius 8
const R = 8;
function inRounded(x, y) {
  const cx = Math.min(Math.max(x, R), W - 1 - R);
  const cy = Math.min(Math.max(y, R), H - 1 - R);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= R * R;
}

// vertical gradient background with 1px antialiased edge
for (let y = 0; y < H; y++) {
  const t = y / (H - 1);
  const r = Math.round(124 - 34 * t);
  const g = Math.round(108 - 29 * t);
  const b = Math.round(240 - 56 * t);
  for (let x = 0; x < W; x++) {
    // supersample edge softness
    let cov = 0;
    for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
      if (inRounded(x + ox - 0.5 + 0.5, y + oy - 0.5 + 0.5)) cov += 1;
    }
    if (cov > 0) set(x, y, r, g, b, Math.round((cov / 4) * 255));
  }
}

// white mic glyph (with soft edge via 2x supersampling)
function micPixel(fx, fy) {
  // capsule body: center (16, 12.5), half-width 3.2, top 7.5 .. bottom 17.5 (rounded caps r=3.2)
  const bodyDx = Math.abs(fx - 15.5);
  if (fy >= 8 && fy <= 17) {
    // rounded top/bottom of capsule
    const cy = fy < 11 ? 11 : fy > 14 ? 14 : fy;
    const ddx = bodyDx;
    const ddy = fy - cy;
    if (ddx * ddx + ddy * ddy <= 3.3 * 3.3) return true;
  }
  // cradle arc: center (15.5, 15.5) radius 5.6, lower half, ring width ~1.6, from y>=15
  {
    const dx = fx - 15.5;
    const dy = fy - 15.5;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (dy >= -0.5 && d >= 4.0 && d <= 5.6 && fy <= 20.5) return true;
    // arc side stubs up to y=14.5
    if (fy >= 14 && fy <= 16 && (Math.abs(dx) >= 4.0 && Math.abs(dx) <= 5.6)) {
      if (d <= 5.9) return true;
    }
  }
  // stem
  if (fx >= 14.9 && fx <= 16.1 && fy >= 20 && fy <= 22.5) return true;
  // base
  if (fx >= 12 && fx <= 19 && fy >= 23 && fy <= 24.2) return true;
  return false;
}
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    let cov = 0;
    for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
      if (micPixel(x - 0.5 + ox, y - 0.5 + oy)) cov += 1;
    }
    if (cov > 0) set(x, y, 255, 255, 255, Math.round((cov / 4) * 255));
  }
}

/* ---- minimal PNG encoder ---- */
function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })());
  c = 0 ^ -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ table[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0; // filter none
  px.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'icon.png');
writeFileSync(outPath, png);
console.log(`wrote ${outPath} (${png.length} bytes)`);

// ICO wrapper around the same PNG (Vista+ accepts PNG-compressed ICO entries)
// so Windows shortcuts show the app's own icon instead of electron.exe's.
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type: icon
icoHeader.writeUInt16LE(1, 4); // 1 image
const entry = Buffer.alloc(16);
entry.writeUInt8(W, 0); // width (0 = 256)
entry.writeUInt8(H, 1);
entry.writeUInt8(0, 2); // palette
entry.writeUInt8(0, 3);
entry.writeUInt16LE(1, 4); // color planes
entry.writeUInt16LE(32, 6); // bits per pixel
entry.writeUInt32LE(png.length, 8);
entry.writeUInt32LE(22, 12); // data offset (6 + 16)
writeFileSync(path.join(outDir, 'icon.ico'), Buffer.concat([icoHeader, entry, png]));
console.log(`wrote ${path.join(outDir, 'icon.ico')}`);
