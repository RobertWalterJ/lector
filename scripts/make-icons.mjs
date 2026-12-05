// SPDX-License-Identifier: GPL-3.0-or-later
// Draws the toolbar icon: a lamplight band across a line of text (UX/UI spec section 10).
// Pure Node (zlib only), so the icon is reproducible from source with no image tools.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INK = [0x1d, 0x24, 0x33];
const LAMP = [0xff, 0xe2, 0xa1];
const ACCENT = [0x2f, 0x4f, 0xa3];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

function roundedRect(x, y, w, h, r, px, py) {
  if (px < x || px > x + w || py < y || py > y + h) return false;
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

/** Colour at a point in unit space (0..1), or null for transparent. */
function sample(u, v) {
  // Page: rounded white-ish square so it reads on light and dark toolbars.
  if (!roundedRect(0.04, 0.04, 0.92, 0.92, 0.18, u, v)) return null;
  // Lamplight band across the middle line.
  if (roundedRect(0.1, 0.4, 0.8, 0.22, 0.06, u, v)) {
    if (roundedRect(0.16, 0.5, 0.52, 0.045, 0.02, u, v)) return INK;
    return LAMP;
  }
  // Lines of text above and below.
  if (roundedRect(0.16, 0.2, 0.62, 0.07, 0.03, u, v)) return INK;
  if (roundedRect(0.16, 0.72, 0.46, 0.07, 0.03, u, v)) return INK;
  // Word underline accent under the band's last word.
  if (roundedRect(0.7, 0.575, 0.14, 0.035, 0.015, u, v)) return ACCENT;
  return [0xff, 0xff, 0xff];
}

function render(size) {
  const ss = 4; // supersampling
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const c = sample((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
        if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      const n = ss * ss;
      raw[o] = a ? Math.round(r / a) : 0;
      raw[o + 1] = a ? Math.round(g / a) : 0;
      raw[o + 2] = a ? Math.round(b / a) : 0;
      raw[o + 3] = Math.round((a / n) * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export function makeIcons(dir) {
  mkdirSync(dir, { recursive: true });
  for (const size of [16, 32, 48, 128]) writeFileSync(join(dir, `icon-${size}.png`), render(size));
}
