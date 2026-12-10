// iPod firmware "MSE" container parsing.
//
// Layout (reverse engineered from the stock 1.2/1.1.2 firmwares):
//
//   0x0000 .. 0x5000   header blob (STOP sign, UNK0, padding)
//   0x5000 .. 0x5400   section table: 16 slots x 40 bytes
//   0x6000 ..          section payloads
//
// Each table slot is:
//   tag[4] name[4] _idk u32 dev_offset u32 length u32 address u32
//   entry_offset u32 checksum u32 version u32 load_addr u32
//
// A section's payload starts at `dev_offset + 0x1000` and is `length` bytes
// long on the nano 7 (`length + 0x800` on the nano 6, where the extra 0x800 is
// trailing padding inside the img1 container).
//
// `name` and `tag` are stored byte-reversed ("rsrc" -> "csr").

export const MSE_TABLE_OFFSET = 0x5000;
export const MSE_TABLE_SLOTS = 16;
export const MSE_ENTRY_SIZE = 40;
export const SECTION_HEAD_SIZE = 0x1000;

export const IMG1_HEADER_SIZE = 0x54;
export const IMG1_PAD_TO = 0x400;
export const IMG1_SIGN_SIZE = 0x80;

function readU16(b, o) { return b[o] | (b[o + 1] << 8); }
function readU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function reverseAscii(bytes) {
  let s = '';
  for (let i = bytes.length - 1; i >= 0; i--) s += String.fromCharCode(bytes[i]);
  return s;
}

/**
 * @typedef {Object} MseSection
 * @property {string} name
 * @property {string} tag
 * @property {number} devOffset
 * @property {number} length
 * @property {number} address
 * @property {number} entryOffset
 * @property {number} version
 * @property {number} loadAddr
 * @property {Uint8Array} head    0x1000 bytes at devOffset
 * @property {Uint8Array} body    payload bytes
 */

/**
 * Parse an MSE firmware image.
 * @param {Uint8Array} bytes
 * @param {{device?: 6|7}} [opts]
 */
export function parseMse(bytes, opts = {}) {
  const device = opts.device || 7;
  if (bytes.length < MSE_TABLE_OFFSET + MSE_TABLE_SLOTS * MSE_ENTRY_SIZE) {
    throw new Error('Firmware image is too small to be an MSE container');
  }

  const header = bytes.slice(0, MSE_TABLE_OFFSET);
  const table = bytes.slice(MSE_TABLE_OFFSET, MSE_TABLE_OFFSET + MSE_TABLE_SLOTS * MSE_ENTRY_SIZE);
  const sections = [];

  for (let i = 0; i < MSE_TABLE_SLOTS; i++) {
    const o = i * MSE_ENTRY_SIZE;
    const tagBytes = table.subarray(o, o + 4);
    if (tagBytes[0] === 0 && tagBytes[1] === 0 && tagBytes[2] === 0 && tagBytes[3] === 0) continue;
    const nameBytes = table.subarray(o + 4, o + 8);
    const devOffset = readU32(table, o + 12);
    const length = readU32(table, o + 16);
    const address = readU32(table, o + 20);
    const entryOffset = readU32(table, o + 24);
    const version = readU32(table, o + 32);
    const loadAddr = readU32(table, o + 36);

    const dataLen = device === 6 ? length + 0x800 : length;
    // Views, not copies: a firmware is nearly 200 MB and copying every
    // section would double the memory needed.
    const head = bytes.subarray(devOffset, devOffset + SECTION_HEAD_SIZE);
    const body = bytes.subarray(devOffset + SECTION_HEAD_SIZE, devOffset + SECTION_HEAD_SIZE + dataLen);

    sections.push({
      index: i,
      tag: reverseAscii(tagBytes),
      name: reverseAscii(nameBytes),
      tagBytes: Uint8Array.from(tagBytes),
      nameBytes: Uint8Array.from(nameBytes),
      devOffset,
      length,
      address,
      entryOffset,
      version,
      loadAddr,
      head,
      body,
    });
  }

  return { header, table, sections };
}

/**
 * Serialise an MSE image, preserving the original on-disk layout exactly.
 * Only the bytes that changed are rewritten; every section keeps its original
 * device offset, so the firmware layout is identical to the input.
 */
export function writeMse(mse) {
  const table = mse.table.slice();
  for (const sec of mse.sections) {
    const o = sec.index * MSE_ENTRY_SIZE;
    table.set(sec.tagBytes, o);
    table.set(sec.nameBytes, o + 4);
    const v = new DataView(table.buffer, table.byteOffset, table.byteLength);
    v.setUint32(o + 12, sec.devOffset, true);
    v.setUint32(o + 16, sec.length, true);
    v.setUint32(o + 20, sec.address, true);
    v.setUint32(o + 24, sec.entryOffset, true);
    v.setUint32(o + 32, sec.version, true);
    v.setUint32(o + 36, sec.loadAddr, true);
  }

  const sorted = [...mse.sections].sort((a, b) => a.devOffset - b.devOffset);
  let total = MSE_TABLE_OFFSET + table.length;
  for (const sec of sorted) {
    total = Math.max(total, sec.devOffset + SECTION_HEAD_SIZE + sec.body.length);
  }
  total = Math.ceil(total / 0x1000) * 0x1000;

  const out = new Uint8Array(total);
  out.set(mse.header, 0);
  out.set(table, MSE_TABLE_OFFSET);

  for (const sec of sorted) {
    out.set(sec.head, sec.devOffset);
    out.set(sec.body, sec.devOffset + SECTION_HEAD_SIZE);
  }
  return out;
}

/**
 * Parse the img1 wrapper that sits at the start of a section body.
 */
export function parseImg1(container) {
  if (container.length < IMG1_HEADER_SIZE) throw new Error('img1 container is truncated');
  const magic = String.fromCharCode(container[0], container[1], container[2], container[3]);
  const version = String.fromCharCode(container[4], container[5], container[6]);
  const format = container[7];
  const entryPoint = readU32(container, 8);
  const bodyLength = readU32(container, 12);
  const dataLength = readU32(container, 16);
  const footerCertOffset = readU32(container, 20);
  const footerCertLength = readU32(container, 24);
  const salt = container.slice(28, 60);
  const unk0 = readU16(container, 60);
  const unk1 = readU16(container, 62);
  const headerSignature = container.slice(64, 80);
  const headerLeftover = readU32(container, 80);

  const bodyOffset = IMG1_PAD_TO;
  const body = container.subarray(bodyOffset, bodyOffset + bodyLength);
  const remainder = container.subarray(bodyOffset + bodyLength);
  const sign = remainder.subarray(0, IMG1_SIGN_SIZE);
  const cert = remainder.subarray(IMG1_SIGN_SIZE, IMG1_SIGN_SIZE + footerCertLength);
  const trailing = remainder.subarray(IMG1_SIGN_SIZE + footerCertLength);

  return {
    magic, version, format, entryPoint, bodyLength, dataLength,
    footerCertOffset, footerCertLength, salt, unk0, unk1,
    headerSignature, headerLeftover,
    header: container.slice(0, IMG1_HEADER_SIZE),
    padding: container.subarray(IMG1_HEADER_SIZE, IMG1_PAD_TO),
    body,
    sign,
    cert,
    trailing,
    remainder,
  };
}

/**
 * Rebuild an img1 container. Used when the body size changes; when it does
 * not, patching bytes in place is preferable (and what the theme maker does).
 *
 * The nano 6 format ends the img1 container after the body. Its signature,
 * footer certificate and 0x800 bytes of section padding are kept as an
 * unmodified trailer by writeImg1Section().
 *
 * @param {Object} img1
 * @param {{device?: 6|7}} [opts]
 */
export function writeImg1(img1, opts = {}) {
  const device = opts.device || 7;
  const trailerLength = device === 6
    ? 0
    : (img1.remainder?.length || img1.sign.length + img1.cert.length + (img1.trailing?.length || 0));

  const out = new Uint8Array(
    IMG1_PAD_TO + img1.body.length + trailerLength,
  );
  out.set(img1.header, 0);
  out.set(img1.padding, IMG1_HEADER_SIZE);
  out.set(img1.body, IMG1_PAD_TO);

  if (device !== 6) {
    // On the nano 7 the signature and certificate are part of the img1
    // container. `remainder` contains both and any trailing bytes.
    const remainder = img1.remainder
      || new Uint8Array(0);
    if (remainder.length) {
      out.set(remainder, IMG1_PAD_TO + img1.body.length);
    } else {
      let p = IMG1_PAD_TO + img1.body.length;
      out.set(img1.sign, p);
      p += img1.sign.length;
      out.set(img1.cert, p);
    }
  }

  const v = new DataView(out.buffer);
  v.setUint32(12, img1.bodyLength, true);
  v.setUint32(16, img1.dataLength, true);
  v.setUint32(20, img1.footerCertOffset, true);

  return out;
}

/**
 * Rebuild the complete resource-section body.
 *
 * For the nano 6 this is the upstream img1 container (header, padding and
 * body), followed by the original signature/certificate and section padding.
 * Keeping that trailer verbatim makes the section body exactly `length +
 * 0x800` bytes and leaves every byte outside the edited image database alone.
 *
 * @param {Object} img1
 * @param {{device?: 6|7}} [opts]
 */
export function writeImg1Section(img1, opts = {}) {
  const device = opts.device || 7;
  if (device !== 6) return writeImg1(img1, opts);

  const trailer = img1.remainder || new Uint8Array(0);
  const out = new Uint8Array(IMG1_PAD_TO + img1.body.length + trailer.length);
  out.set(img1.header, 0);
  out.set(img1.padding, IMG1_HEADER_SIZE);
  out.set(img1.body, IMG1_PAD_TO);
  out.set(trailer, IMG1_PAD_TO + img1.body.length);

  const v = new DataView(out.buffer);
  v.setUint32(12, img1.bodyLength, true);
  v.setUint32(16, img1.dataLength, true);
  v.setUint32(20, img1.footerCertOffset, true);

  return out;
}
