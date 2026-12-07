// Generates build/icon.ico: a provisional icon (dark rounded square with a 2x2 grid of cells).
// Usage: node tools/gen-icon.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZES = [16, 32, 48, 64, 128, 256];
const BG = [24, 26, 32];
const CELLS = [
  [88, 166, 255],
  [126, 231, 135],
  [255, 166, 87],
  [210, 153, 255],
];

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Signed distance to a rounded rectangle centred at (cx,cy). Negative inside. */
function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function coverage(d) {
  return Math.min(1, Math.max(0, 0.5 - d)); // 1px antialiased edge
}

function renderPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const pad = size * 0.06;
  const half = size / 2;
  const gap = size * 0.06;
  const cell = (size - 2 * pad - 3 * gap) / 2;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let rgb = BG;
      let a = coverage(sdRoundRect(px, py, half, half, half - pad / 2, half - pad / 2, size * 0.2));
      for (let i = 0; i < 4; i++) {
        const cx = pad + gap + (i % 2) * (cell + gap) + cell / 2 + (i % 2 ? 0 : 0);
        const cy = pad + gap + Math.floor(i / 2) * (cell + gap) + cell / 2;
        const m = coverage(sdRoundRect(px, py, cx, cy, cell / 2, cell / 2, size * 0.07));
        if (m > 0) rgb = rgb.map((c, k) => Math.round(c * (1 - m) + CELLS[i][k] * m));
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = rgb[0];
      raw[o + 1] = rgb[1];
      raw[o + 2] = rgb[2];
      raw[o + 3] = Math.round(a * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const pngs = SIZES.map(renderPng);
const header = Buffer.alloc(6);
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(SIZES.length, 4);
let offset = 6 + 16 * SIZES.length;
const entries = SIZES.map((size, i) => {
  const e = Buffer.alloc(16);
  e[0] = size === 256 ? 0 : size;
  e[1] = size === 256 ? 0 : size;
  e.writeUInt16LE(1, 4); // planes
  e.writeUInt16LE(32, 6); // bpp
  e.writeUInt32LE(pngs[i].length, 8);
  e.writeUInt32LE(offset, 12);
  offset += pngs[i].length;
  return e;
});
mkdirSync('build', { recursive: true });
writeFileSync('build/icon.ico', Buffer.concat([header, ...entries, ...pngs]));
console.log(`build/icon.ico written (${SIZES.join(', ')} px)`);
