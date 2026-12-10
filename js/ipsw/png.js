// Minimal PNG decoder / encoder.
//
// The decoder handles the subset of PNG that image models actually emit
// (8 and 16 bit, colour types 0/2/3/4/6) plus the common interlaced-free
// case. The encoder always writes 8-bit RGBA, which is what we need for
// wallpaper previews and gallery thumbnails.

import { inflateSync, unzlibSync, zlibSync } from '../../vendor/fflate.module.js';
import { crc32 } from './crc32.js';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readU32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

/**
 * @param {Uint8Array} bytes
 * @returns {{width:number, height:number, rgba:Uint8Array}}
 */
export function decodePNG(bytes) {
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== SIGNATURE[i]) throw new Error('Not a PNG file');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let interlace = 0;
  let palette = null;
  let transparency = null;
  const idat = [];

  let p = 8;
  while (p + 8 <= bytes.length) {
    const length = readU32(bytes, p);
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    const data = bytes.subarray(p + 8, p + 8 + length);
    p += 12 + length;

    if (type === 'IHDR') {
      width = readU32(data, 0);
      height = readU32(data, 4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = Uint8Array.from(data);
    } else if (type === 'tRNS') {
      transparency = Uint8Array.from(data);
    } else if (type === 'IDAT') {
      idat.push(Uint8Array.from(data));
    } else if (type === 'IEND') {
      break;
    }
  }

  if (!width || !height) throw new Error('PNG has no image header');
  if (interlace) throw new Error('Interlaced PNG images are not supported');
  if (bitDepth !== 8 && bitDepth !== 16 && !(colorType === 3 && [1, 2, 4, 8].includes(bitDepth))) {
    throw new Error(`Unsupported PNG bit depth ${bitDepth}`);
  }

  // Concatenate the IDAT chunks and inflate them. PNG mandates a zlib
  // wrapper (RFC 1950), but a few sloppy encoders emit a bare deflate stream,
  // so detect the header and fall back.
  const total = idat.reduce((a, c) => a + c.length, 0);
  const compressed = new Uint8Array(total);
  let q = 0;
  for (const c of idat) { compressed.set(c, q); q += c.length; }
  const cmf = compressed[0] || 0;
  const flg = compressed[1] || 0;
  const isZlib = total >= 2 && (cmf & 0x0f) === 8 && ((cmf << 8) | flg) % 31 === 0;
  const raw = isZlib ? unzlibSync(compressed) : inflateSync(compressed);

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Unsupported PNG colour type ${colorType}`);
  const bitsPerPixel = channels * bitDepth;
  const bytesPerLine = Math.ceil((width * bitsPerPixel) / 8);
  const filterUnit = Math.max(1, Math.floor(bitsPerPixel / 8));

  const lines = new Uint8Array(bytesPerLine * height);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const lineStart = y * bytesPerLine;
    for (let x = 0; x < bytesPerLine; x++) {
      const value = raw[src + x];
      const a = x >= filterUnit ? lines[lineStart + x - filterUnit] : 0;
      const b = y > 0 ? lines[lineStart - bytesPerLine + x] : 0;
      const c = x >= filterUnit && y > 0 ? lines[lineStart - bytesPerLine + x - filterUnit] : 0;
      let out;
      switch (filter) {
        case 0: out = value; break;
        case 1: out = value + a; break;
        case 2: out = value + b; break;
        case 3: out = value + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          out = value + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c));
          break;
        }
        default: throw new Error(`Unknown PNG filter type ${filter}`);
      }
      lines[lineStart + x] = out & 0xff;
    }
    src += bytesPerLine;
  }

  const rgba = new Uint8Array(width * height * 4);
  const sample = (line, index) => {
    if (bitDepth === 16) return lines[line + index * 2];
    if (bitDepth === 8) return lines[line + index];
    const perByte = 8 / bitDepth;
    const byte = lines[line + Math.floor(index / perByte)];
    const shift = 8 - bitDepth * ((index % perByte) + 1);
    const mask = (1 << bitDepth) - 1;
    return (byte >> shift) & mask;
  };
  const scale = bitDepth === 16 ? 1 : bitDepth === 8 ? 1 : 255 / ((1 << bitDepth) - 1);

  for (let y = 0; y < height; y++) {
    const line = y * bytesPerLine;
    for (let x = 0; x < width; x++) {
      const d = (y * width + x) * 4;
      if (colorType === 6) {
        rgba[d] = sample(line, x * 4);
        rgba[d + 1] = sample(line, x * 4 + 1);
        rgba[d + 2] = sample(line, x * 4 + 2);
        rgba[d + 3] = sample(line, x * 4 + 3);
      } else if (colorType === 2) {
        rgba[d] = sample(line, x * 3);
        rgba[d + 1] = sample(line, x * 3 + 1);
        rgba[d + 2] = sample(line, x * 3 + 2);
        rgba[d + 3] = 255;
      } else if (colorType === 0) {
        const v = sample(line, x);
        rgba[d] = v; rgba[d + 1] = v; rgba[d + 2] = v; rgba[d + 3] = 255;
      } else if (colorType === 4) {
        const v = sample(line, x * 2);
        rgba[d] = v; rgba[d + 1] = v; rgba[d + 2] = v; rgba[d + 3] = sample(line, x * 2 + 1);
      } else if (colorType === 3) {
        const idx = sample(line, x);
        if (!palette) throw new Error('Indexed PNG without a palette');
        rgba[d] = palette[idx * 3];
        rgba[d + 1] = palette[idx * 3 + 1];
        rgba[d + 2] = palette[idx * 3 + 2];
        rgba[d + 3] = transparency && idx < transparency.length ? transparency[idx] : 255;
      }
    }
  }

  return { width, height, rgba };
}

/**
 * Encode 8-bit RGBA pixels as a PNG.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @returns {Uint8Array}
 */
export function encodePNG(width, height, rgba) {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const dst = y * (width * 4 + 1);
    raw[dst] = 0; // filter: none
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), dst + 1);
  }

  const chunks = [];
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width, false);
  hv.setUint32(4, height, false);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // colour type RGBA
  ihdr[10] = 0;  // compression
  ihdr[11] = 0;  // filter
  ihdr[12] = 0;  // interlace
  chunks.push(chunk('IHDR', ihdr));
  // PNG expects a zlib stream (RFC 1950), not a bare deflate stream.
  chunks.push(chunk('IDAT', zlibSync(raw, { level: 9 })));
  chunks.push(chunk('IEND', new Uint8Array(0)));

  const out = new Uint8Array(8 + chunks.reduce((a, c) => a + c.length, 0));
  out.set(SIGNATURE, 0);
  let p = 8;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  v.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}
