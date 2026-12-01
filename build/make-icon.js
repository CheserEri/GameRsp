'use strict';

// 生成 256x256 的应用图标（PNG + PNG 内嵌式 ICO），无需额外依赖
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
const SS = 2;

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}

const shapes = [
  // 三根柱状条
  [58, 78, 78, 188, 10],
  [118, 108, 138, 188, 10],
  [188, 52, 208, 188, 10],
  // 底部基线
  [38, 168, 218, 188, 10],
];

const pixels = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let sy = 0; sy < SS; sy += 1) {
      for (let sx = 0; sx < SS; sx += 1) {
        const px = x + (sx + 0.5) / SS;
        const py = y + (sy + 0.5) / SS;
        if (!insideRoundedRect(px, py, 8, 8, 248, 248, 56)) continue;
        a += 1;
        const t = Math.min(1, Math.max(0, (px * 0.35 + py * 0.65 - 8) / 240));
        let rr = Math.round(75 + (31 - 75) * t);
        let gg = Math.round(131 + (87 - 131) * t);
        let bb = Math.round(255 + (232 - 255) * t);
        for (const [l, top, right, bottom, radius] of shapes) {
          if (insideRoundedRect(px, py, l, top, right, bottom, radius)) {
            rr = 255;
            gg = 255;
            bb = 255;
            break;
          }
        }
        r += rr;
        g += gg;
        b += bb;
      }
    }
    const samples = SS * SS;
    const index = (y * SIZE + x) * 4;
    if (a === 0) {
      pixels[index] = 0;
      pixels[index + 1] = 0;
      pixels[index + 2] = 0;
      pixels[index + 3] = 0;
    } else {
      pixels[index] = Math.round(r / a);
      pixels[index + 1] = Math.round(g / a);
      pixels[index + 2] = Math.round(b / a);
      pixels[index + 3] = Math.round((a / samples) * 255);
    }
  }
}

const png = encodePng(SIZE, SIZE, pixels);
const buildDir = path.join(__dirname);
fs.mkdirSync(buildDir, { recursive: true });
fs.writeFileSync(path.join(buildDir, 'icon.png'), png);

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
const entry = Buffer.alloc(16);
entry[0] = 0;
entry[1] = 0;
entry[2] = 0;
entry[3] = 0;
entry.writeUInt16LE(1, 4);
entry.writeUInt16LE(32, 6);
entry.writeUInt32LE(png.length, 8);
entry.writeUInt32LE(22, 12);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), Buffer.concat([header, entry, png]));
console.log('icon generated');
