// Minimal ZIP reader/writer for IPSW containers.
//
// Apple ships IPSWs as a ZIP where every entry is STORED (method 0) and the
// local headers contain no extra fields. We still support DEFLATE on read so
// that user-supplied archives work, but we always write STORED so that the
// resulting firmware is byte-for-byte comparable with Apple's own layout.

import { inflateSync, deflateSync } from '../../vendor/fflate.module.js';
import { crc32 } from './crc32.js';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOC = 0x07064b50;

const td = new TextDecoder('utf-8');
const te = new TextEncoder();

function findEocd(bytes) {
  const max = Math.min(bytes.length, 0xffff + 22);
  for (let i = bytes.length - 22; i >= bytes.length - max; i--) {
    if (i < 0) break;
    if (readU32(bytes, i) === SIG_EOCD) return i;
  }
  return -1;
}

function readU16(b, o) {
  return b[o] | (b[o + 1] << 8);
}
function readU32(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}
function readU64(b, o) {
  return readU32(b, o) + readU32(b, o + 4) * 4294967296;
}

/**
 * Parse the central directory of a ZIP archive.
 * @param {Uint8Array} bytes
 * @returns {{entries: Array, comment: string}}
 */
export function readZip(bytes) {
  const eocd = findEocd(bytes);
  if (eocd < 0) throw new Error('Not a ZIP archive (no end-of-central-directory record found)');

  let entryCount = readU16(bytes, eocd + 10);
  let cdSize = readU32(bytes, eocd + 12);
  let cdOffset = readU32(bytes, eocd + 16);

  // ZIP64 fallback
  if (cdOffset === 0xffffffff || entryCount === 0xffff || cdSize === 0xffffffff) {
    const locOff = eocd - 20;
    if (locOff >= 0 && readU32(bytes, locOff) === SIG_EOCD64_LOC) {
      const z64 = readU64(bytes, locOff + 8);
      if (readU32(bytes, z64) === SIG_EOCD64) {
        entryCount = readU64(bytes, z64 + 32);
        cdSize = readU64(bytes, z64 + 40);
        cdOffset = readU64(bytes, z64 + 48);
      }
    }
  }

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (readU32(bytes, p) !== SIG_CENTRAL) break;
    const versionMadeBy = readU16(bytes, p + 4);
    const versionNeeded = readU16(bytes, p + 6);
    const flags = readU16(bytes, p + 8);
    const method = readU16(bytes, p + 10);
    const modTime = readU16(bytes, p + 12);
    const modDate = readU16(bytes, p + 14);
    const crc = readU32(bytes, p + 16);
    let compSize = readU32(bytes, p + 20);
    let uncompSize = readU32(bytes, p + 24);
    const nameLen = readU16(bytes, p + 28);
    const extraLen = readU16(bytes, p + 30);
    const commentLen = readU16(bytes, p + 32);
    let diskStart = readU16(bytes, p + 34);
    const internalAttrs = readU16(bytes, p + 36);
    const externalAttrs = readU32(bytes, p + 38);
    let localOffset = readU32(bytes, p + 42);
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    const name = td.decode(nameBytes);
    const extra = bytes.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);

    // ZIP64 extra field
    if (uncompSize === 0xffffffff || compSize === 0xffffffff || localOffset === 0xffffffff) {
      let q = 0;
      while (q + 4 <= extra.length) {
        const id = readU16(extra, q);
        const size = readU16(extra, q + 2);
        let r = q + 4;
        if (id === 0x0001) {
          if (uncompSize === 0xffffffff) { uncompSize = readU64(extra, r); r += 8; }
          if (compSize === 0xffffffff) { compSize = readU64(extra, r); r += 8; }
          if (localOffset === 0xffffffff) { localOffset = readU64(extra, r); r += 8; }
          if (diskStart === 0xffff) { diskStart = readU16(extra, r); r += 2; }
        }
        q += 4 + size;
      }
    }

    entries.push({
      name,
      nameBytes: Uint8Array.from(nameBytes),
      method,
      flags,
      modTime,
      modDate,
      crc,
      compSize,
      uncompSize,
      localOffset,
      versionMadeBy,
      versionNeeded,
      internalAttrs,
      externalAttrs,
      diskStart,
      extra: Uint8Array.from(extra),
      localExtra: readLocalExtra(bytes, localOffset),
      comment: bytes.subarray(p + 46 + nameLen + extraLen, p + 46 + nameLen + extraLen + commentLen),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }

  const commentLen = readU16(bytes, eocd + 20);
  const comment = td.decode(bytes.subarray(eocd + 22, eocd + 22 + commentLen));
  return { entries, comment };
}

function dataOffsetFor(bytes, entry) {
  const lo = entry.localOffset;
  if (readU32(bytes, lo) !== SIG_LOCAL) {
    throw new Error(`Corrupt local header for ${entry.name}`);
  }
  const nameLen = readU16(bytes, lo + 26);
  const extraLen = readU16(bytes, lo + 28);
  return lo + 30 + nameLen + extraLen;
}

/** The extra field stored in a local file header (may differ from the central one). */
function readLocalExtra(bytes, localOffset) {
  if (localOffset + 30 > bytes.length || readU32(bytes, localOffset) !== SIG_LOCAL) {
    return new Uint8Array(0);
  }
  const nameLen = readU16(bytes, localOffset + 26);
  const extraLen = readU16(bytes, localOffset + 28);
  const start = localOffset + 30 + nameLen;
  return bytes.slice(start, start + extraLen);
}

/**
 * Extract one entry's uncompressed bytes.
 */
export function readZipEntry(bytes, entry) {
  const off = dataOffsetFor(bytes, entry);
  const raw = bytes.subarray(off, off + entry.compSize);
  if (entry.method === 0) return raw; // a view; callers must not mutate it
  if (entry.method === 8) return inflateSync(raw);
  throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.name}`);
}

/**
 * Rebuild a ZIP archive from a list of entries, preserving the original order,
 * metadata and compression method of every entry.
 *
 * @param {Array} entries  entries as returned by readZip(), each with a `data` Uint8Array
 * @param {string} comment
 * @returns {Uint8Array}
 */
export function writeZip(entries, comment = '') {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const data = entry.data;
    const crc = crc32(data);
    const nameBytes = entry.nameBytes || te.encode(entry.name);
    const method = entry.method === 8 ? 8 : 0;
    const payload = method === 8 ? deflateSync(data, { level: 6 }) : data;
    const localExtra = entry.localExtra && entry.localExtra.length ? entry.localExtra : new Uint8Array(0);

    const local = new Uint8Array(30 + nameBytes.length + localExtra.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, SIG_LOCAL, true);
    lv.setUint16(4, entry.versionNeeded || 20, true);
    lv.setUint16(6, entry.flags & ~0x08, true); // clear data-descriptor bit
    lv.setUint16(8, method, true);
    lv.setUint16(10, entry.modTime || 0, true);
    lv.setUint16(12, entry.modDate || 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, localExtra.length, true);
    local.set(nameBytes, 30);
    if (localExtra.length) local.set(localExtra, 30 + nameBytes.length);

    chunks.push(local, payload);

    const cdExtra = entry.extra && entry.extra.length ? entry.extra : new Uint8Array(0);
    const entryComment = entry.comment || new Uint8Array(0);
    const cd = new Uint8Array(46 + nameBytes.length + cdExtra.length + entryComment.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, entry.versionMadeBy || 20, true);
    cv.setUint16(6, entry.versionNeeded || 20, true);
    cv.setUint16(8, entry.flags & ~0x08, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, entry.modTime || 0, true);
    cv.setUint16(14, entry.modDate || 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, cdExtra.length, true);
    cv.setUint16(32, entryComment.length, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, entry.internalAttrs || 0, true);
    cv.setUint32(38, entry.externalAttrs || 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    if (cdExtra.length) cd.set(cdExtra, 46 + nameBytes.length);
    if (entryComment.length) cd.set(entryComment, 46 + nameBytes.length + cdExtra.length);
    central.push(cd);

    offset += local.length + payload.length;
  }

  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const commentBytes = te.encode(comment || '');
  const eocd = new Uint8Array(22 + commentBytes.length);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, commentBytes.length, true);
  eocd.set(commentBytes, 22);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  for (const c of central) { out.set(c, p); p += c.length; }
  out.set(eocd, p);
  return out;
}
