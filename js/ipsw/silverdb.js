// "SilverDB" / SilverImagesDB.LE.bin — the iPod nano's image database.
//
// Container layout (little endian):
//
//   0x00  u32  magic            (3)
//   0x04  u32  refEndOffset     (== 28 + 12 * fileCount)
//   0x08  u32  tableType        (1)
//   0x0c  char[4] 'paMB'
//   0x10  u32  fileCount
//   0x14  u32  unk0             (1)
//   0x18  u32  unk1             (28)
//   0x1c  fileCount * { u32 id, u32 offset, u32 size }
//   ...   image records, each 4-byte aligned
//
// Each image record has a 32 byte header followed by the payload:
//
//   0x00  u16  format
//   0x02  u16  unk0             (1)
//   0x04  u16  rowLength
//   0x06  u16  flags
//   0x08  u32  unk1
//   0x0c  u32  unk2
//   0x10  u32  height
//   0x14  u32  width
//   0x18  u32  id
//   0x1c  u32  payloadLength
//
// Supported formats:
//   0x0004  4bpp greyscale
//   0x0008  8bpp greyscale
//   0x0064  indexed colour, 1 byte index  (max 255 palette entries)
//   0x0065  indexed colour, 2 byte index  (max 65535 palette entries)
//   0x0565  RGB565
//   0x1888  BGRA (the app icons)

export const FORMAT_GREY4 = 0x0004;
export const FORMAT_GREY8 = 0x0008;
export const FORMAT_INDEXED8 = 0x0064;
export const FORMAT_INDEXED16 = 0x0065;
export const FORMAT_RGB565 = 0x0565;
export const FORMAT_BGRA = 0x1888;

export const MAX_PALETTE_8 = 255;
export const MAX_PALETTE_16 = 65535;

const REF_SIZE = 12;
const RECORD_HEADER_SIZE = 32;

function readU16(b, o) { return b[o] | (b[o + 1] << 8); }
function readU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function pixelToBgra(r, g, b, a) {
  return [b, g, r, a];
}

function bgraToRgba(p, o) {
  return [p[o + 2], p[o + 1], p[o], p[o + 3]];
}

export class SilverDb {
  /** @param {Uint8Array} bytes */
  constructor(bytes) {
    this.bytes = bytes;
    if (bytes.length < 28) throw new Error('SilverDB is truncated');
    this.magic = readU32(bytes, 0);
    this.refEndOffset = readU32(bytes, 4);
    this.tableType = readU32(bytes, 8);
    this.tag = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    this.fileCount = readU32(bytes, 16);
    this.unk0 = readU32(bytes, 20);
    this.unk1 = readU32(bytes, 24);
    if (this.tag !== 'paMB') throw new Error(`Unexpected SilverDB tag "${this.tag}"`);

    this.refs = [];
    for (let i = 0; i < this.fileCount; i++) {
      const o = 28 + i * REF_SIZE;
      this.refs.push({
        index: i,
        id: readU32(bytes, o),
        offset: readU32(bytes, o + 4),
        size: readU32(bytes, o + 8),
      });
    }

    /** @type {Map<number, {rgba: Uint8Array, width: number, height: number}>} */
    this.overrides = new Map();
    this._infoCache = new Map();
  }

  /** All non-empty image ids. */
  imageIds() {
    return this.refs.filter((r) => r.size > 0).map((r) => r.id);
  }

  /** Header information for one image record. */
  info(id) {
    if (this._infoCache.has(id)) return this._infoCache.get(id);
    const ref = this.refs.find((r) => r.id === id && r.size > 0);
    if (!ref) return null;
    const p = this.refEndOffset + ref.offset;
    const b = this.bytes;
    const info = {
      id: ref.id,
      format: readU16(b, p),
      unk0: readU16(b, p + 2),
      rowLength: readU16(b, p + 4),
      flags: readU16(b, p + 6),
      height: readU32(b, p + 16),
      width: readU32(b, p + 20),
      payloadLength: readU32(b, p + 28),
      recordOffset: p,
    };
    this._infoCache.set(id, info);
    return info;
  }

  /** Decode an image into straight RGBA pixels. */
  decode(id) {
    const override = this.overrides.get(id);
    if (override) return override;

    const info = this.info(id);
    if (!info) throw new Error(`No image with id ${id}`);
    const b = this.bytes;
    const payloadStart = info.recordOffset + RECORD_HEADER_SIZE;
    const payload = b.subarray(payloadStart, payloadStart + info.payloadLength);
    const { width, height, format, rowLength } = info;
    const rgba = new Uint8Array(width * height * 4);

    switch (format) {
      case FORMAT_BGRA: {
        for (let i = 0; i < width * height; i++) {
          const o = i * 4;
          const r = payload[o + 2], g = payload[o + 1], bl = payload[o], a = payload[o + 3];
          rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = bl; rgba[o + 3] = a;
        }
        break;
      }
      case FORMAT_INDEXED8:
      case FORMAT_INDEXED16: {
        const count = readU32(payload, 0);
        const palStart = 4;
        const idxStart = palStart + count * 4;
        const bytesPerIndex = format === FORMAT_INDEXED8 ? 1 : 2;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const src = idxStart + y * rowLength + x * bytesPerIndex;
            let idx = bytesPerIndex === 1 ? payload[src] : readU16(payload, src);
            if (idx >= count) idx = 0;
            const po = palStart + idx * 4;
            const d = (y * width + x) * 4;
            rgba[d] = payload[po + 2];
            rgba[d + 1] = payload[po + 1];
            rgba[d + 2] = payload[po];
            rgba[d + 3] = payload[po + 3];
          }
        }
        break;
      }
      case FORMAT_RGB565: {
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const o = (y * rowLength + x * 2);
            const v = readU16(payload, o);
            const r = Math.round(((v >> 11) & 0x1f) * (255 / 31));
            const g = Math.round(((v >> 5) & 0x3f) * (255 / 63));
            const bl = Math.round((v & 0x1f) * (255 / 31));
            const d = (y * width + x) * 4;
            rgba[d] = r; rgba[d + 1] = g; rgba[d + 2] = bl; rgba[d + 3] = 255;
          }
        }
        break;
      }
      case FORMAT_GREY8: {
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const v = payload[y * rowLength + x];
            const d = (y * width + x) * 4;
            rgba[d] = v; rgba[d + 1] = v; rgba[d + 2] = v; rgba[d + 3] = 255;
          }
        }
        break;
      }
      case FORMAT_GREY4: {
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const byte = payload[y * rowLength + (x >> 1)];
            const v = (x & 1) ? (byte & 0x0f) : (byte >> 4);
            const g = v * 17;
            const d = (y * width + x) * 4;
            rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = 255;
          }
        }
        break;
      }
      default:
        throw new Error(`Cannot decode image format 0x${format.toString(16)} (id ${id})`);
    }
    return { rgba, width, height };
  }

  /** Palette (BGRA) of an indexed image, or null. */
  palette(id) {
    const info = this.info(id);
    if (!info) return null;
    if (info.format !== FORMAT_INDEXED8 && info.format !== FORMAT_INDEXED16) return null;
    const payloadStart = info.recordOffset + RECORD_HEADER_SIZE;
    const count = readU32(this.bytes, payloadStart);
    return {
      count,
      bytes: this.bytes.slice(payloadStart + 4, payloadStart + 4 + count * 4),
    };
  }

  /** Replace the pixels of an image. The format and dimensions stay the same. */
  setImage(id, rgba, width, height) {
    const info = this.info(id);
    if (!info) throw new Error(`No image with id ${id}`);
    if (width !== info.width || height !== info.height) {
      throw new Error(`Image ${id} must stay ${info.width}x${info.height}`);
    }
    this.overrides.set(id, { rgba: Uint8Array.from(rgba), width, height });
  }

  hasOverride(id) {
    return this.overrides.has(id);
  }

  /**
   * Serialise the database, applying any pending overrides.
   * @returns {Uint8Array}
   */
  serialize() {
    const records = [];
    for (const ref of this.refs) {
      if (ref.size === 0) {
        records.push({ id: ref.id, empty: true, originalOffset: ref.offset });
        continue;
      }
      const info = this.info(ref.id);
      const override = this.overrides.get(ref.id);
      const bytes = override
        ? this.encodeRecord(ref.id, info, override.rgba)
        : this.bytes.slice(info.recordOffset, info.recordOffset + ref.size);
      records.push({ id: ref.id, bytes, empty: false, originalOffset: ref.offset });
    }

    const refEnd = 28 + this.fileCount * REF_SIZE;
    const chunks = [];
    let cursor = refEnd;
    for (const rec of records) {
      if (rec.empty) continue;
      rec.offset = cursor - refEnd;
      rec.size = rec.bytes.length;
      chunks.push(rec.bytes);
      cursor += rec.bytes.length;
      const pad = (4 - (cursor % 4)) % 4;
      if (pad) {
        chunks.push(new Uint8Array(pad));
        cursor += pad;
      }
    }

    const total = refEnd + chunks.reduce((a, c) => a + c.length, 0);
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, this.magic, true);
    dv.setUint32(4, refEnd, true);
    dv.setUint32(8, this.tableType, true);
    out.set([0x70, 0x61, 0x4d, 0x42], 12); // 'paMB'
    dv.setUint32(16, this.fileCount, true);
    dv.setUint32(20, this.unk0, true);
    dv.setUint32(24, this.unk1, true);

    let p = 28;
    for (const rec of records) {
      dv.setUint32(p, rec.id, true);
      dv.setUint32(p + 4, rec.empty ? rec.originalOffset : rec.offset, true);
      dv.setUint32(p + 8, rec.empty ? 0 : rec.size, true);
      p += REF_SIZE;
    }

    let q = refEnd;
    for (const c of chunks) { out.set(c, q); q += c.length; }
    return out;
  }

  /** Encode an image record (32 byte header + payload) for the given format. */
  encodeRecord(id, info, rgba) {
    const { format, width, height } = info;
    const header = new Uint8Array(RECORD_HEADER_SIZE);
    const hv = new DataView(header.buffer);

    let rowLength;
    let flags;
    let payload;

    if (format === FORMAT_BGRA) {
      rowLength = width * 4;
      flags = 0x0020;
      payload = new Uint8Array(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        payload[o] = rgba[o + 2];
        payload[o + 1] = rgba[o + 1];
        payload[o + 2] = rgba[o];
        payload[o + 3] = rgba[o + 3];
      }
    } else if (format === FORMAT_INDEXED8 || format === FORMAT_INDEXED16) {
      const maxColors = format === FORMAT_INDEXED8 ? MAX_PALETTE_8 : MAX_PALETTE_16;
      const { palette, indices } = quantize(rgba, width, height, maxColors);
      const bytesPerIndex = format === FORMAT_INDEXED8 ? 1 : 2;
      rowLength = format === FORMAT_INDEXED8 ? width : width * 2;
      flags = format === FORMAT_INDEXED8 ? 0x0008 : 0x0010;
      payload = new Uint8Array(4 + palette.length + width * height * bytesPerIndex);
      const pv = new DataView(payload.buffer);
      pv.setUint32(0, palette.length / 4, true);
      payload.set(palette, 4);
      const idxStart = 4 + palette.length * 4;
      for (let i = 0; i < width * height; i++) {
        if (bytesPerIndex === 1) payload[idxStart + i] = indices[i];
        else new DataView(payload.buffer).setUint16(idxStart + i * 2, indices[i], true);
      }
    } else if (format === FORMAT_RGB565) {
      rowLength = width * 2;
      flags = 0x0010;
      payload = new Uint8Array(width * height * 2);
      const pv = new DataView(payload.buffer);
      for (let i = 0; i < width * height; i++) {
        const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
        const v = ((Math.round(31 * (r / 255)) << 11) | (Math.round(63 * (g / 255)) << 5) | Math.round(31 * (b / 255)));
        pv.setUint16(i * 2, v, true);
      }
    } else if (format === FORMAT_GREY8) {
      rowLength = width;
      flags = 0x0008;
      payload = new Uint8Array(width * height);
      for (let i = 0; i < width * height; i++) payload[i] = rgba[i * 4];
    } else if (format === FORMAT_GREY4) {
      rowLength = Math.ceil(width / 2);
      flags = 0x0004;
      payload = new Uint8Array(rowLength * height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x += 2) {
          const i0 = rgba[(y * width + x) * 4] / 17;
          const i1 = x + 1 < width ? rgba[(y * width + x + 1) * 4] / 17 : 0;
          payload[y * rowLength + (x >> 1)] = (i0 << 4) | i1;
        }
      }
    } else {
      throw new Error(`Cannot encode image format 0x${format.toString(16)}`);
    }

    hv.setUint16(0, format, true);
    hv.setUint16(2, 1, true);
    hv.setUint16(4, rowLength, true);
    hv.setUint16(6, flags, true);
    hv.setUint32(8, 0, true);
    hv.setUint32(12, 0, true);
    hv.setUint32(16, height, true);
    hv.setUint32(20, width, true);
    hv.setUint32(24, id, true);
    hv.setUint32(28, payload.length, true);

    const out = new Uint8Array(RECORD_HEADER_SIZE + payload.length);
    out.set(header, 0);
    out.set(payload, RECORD_HEADER_SIZE);
    return out;
  }
}

/**
 * Median-cut colour quantiser producing a BGRA palette plus index map.
 * @param {Uint8Array} rgba
 * @param {number} width
 * @param {number} height
 * @param {number} maxColors
 */
export function quantize(rgba, width, height, maxColors) {
  const count = width * height;
  // Collect unique colours with their frequency.
  const buckets = new Map();
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
    let b = buckets.get(key);
    if (!b) { b = { r: 0, g: 0, b: 0, a: 0, n: 0 }; buckets.set(key, b); }
    b.r += rgba[o]; b.g += rgba[o + 1]; b.b += rgba[o + 2]; b.a += rgba[o + 3]; b.n++;
  }

  let entries = [...buckets.entries()].map(([key, v]) => ({
    r: v.r / v.n, g: v.g / v.n, b: v.b / v.n, a: v.a / v.n, n: v.n,
    key,
  }));

  if (entries.length <= maxColors) {
    const palette = new Uint8Array(entries.length * 4);
    const indices = new Uint8Array(count);
    const map = new Map();
    entries.forEach((e, i) => {
      const [br, bg, bb, ba] = pixelToBgra(Math.round(e.r), Math.round(e.g), Math.round(e.b), Math.round(e.a));
      palette[i * 4] = br; palette[i * 4 + 1] = bg; palette[i * 4 + 2] = bb; palette[i * 4 + 3] = ba;
      map.set(e.key, i);
    });
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      indices[i] = map.get((rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2]);
    }
    return { palette, indices };
  }

  // Median cut.
  let boxes = [entries];
  while (boxes.length < maxColors) {
    let target = -1;
    let bestRange = -1;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length < 2) continue;
      const range = boxRange(box);
      if (range > bestRange) { bestRange = range; target = i; }
    }
    if (target < 0 || bestRange <= 0) break;
    const box = boxes[target];
    const channel = widestChannel(box);
    box.sort((a, b) => a[channel] - b[channel]);
    let half = 0;
    let total = 0;
    for (const e of box) total += e.n;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i].n;
      half = total / 2;
      if (acc >= half) { split = i + 1; break; }
    }
    boxes.splice(target, 1, box.slice(0, split), box.slice(split));
  }

  const palette = new Uint8Array(boxes.length * 4);
  const colorFor = new Map();
  boxes.forEach((box, i) => {
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (const e of box) { r += e.r * e.n; g += e.g * e.n; b += e.b * e.n; a += e.a * e.n; n += e.n; }
    const [br, bg, bb, ba] = pixelToBgra(
      Math.round(r / n), Math.round(g / n), Math.round(b / n), Math.round(a / n),
    );
    palette[i * 4] = br; palette[i * 4 + 1] = bg; palette[i * 4 + 2] = bb; palette[i * 4 + 3] = ba;
    for (const e of box) colorFor.set(e.key, i);
  });

  const indices = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    indices[i] = colorFor.get((rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2]);
  }
  return { palette, indices };
}

function boxRange(box) {
  let maxRange = 0;
  for (const ch of ['r', 'g', 'b']) {
    let min = 255, max = 0;
    for (const e of box) { if (e[ch] < min) min = e[ch]; if (e[ch] > max) max = e[ch]; }
    maxRange = Math.max(maxRange, max - min);
  }
  return maxRange;
}

function widestChannel(box) {
  let best = 'r';
  let bestRange = -1;
  for (const ch of ['r', 'g', 'b']) {
    let min = 255, max = 0;
    for (const e of box) { if (e[ch] < min) min = e[ch]; if (e[ch] > max) max = e[ch]; }
    if (max - min > bestRange) { bestRange = max - min; best = ch; }
  }
  return best;
}
