// FAT16 reader / writer for the `rsrc` partition of an iPod nano firmware.
//
// The partition image is a plain FAT16 volume. Everything we need lives in
// /Resources/UI, most importantly SilverImagesDB.LE.bin which holds every
// wallpaper, preview and app icon used by the device.
//
// The writer reuses the existing cluster chain of a file wherever possible and
// only allocates extra clusters from the free list when a replacement grows.
// That keeps the volume geometry (and therefore every other section of the
// firmware) byte-for-byte identical.

const ATTR_DIRECTORY = 0x10;
const ATTR_LONG_NAME = 0x0f;

function readU16(b, o) { return b[o] | (b[o + 1] << 8); }
function readU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function decodeShortName(entry, lfn) {
  if (lfn) return lfn;
  const base = entry.subarray(0, 8);
  const ext = entry.subarray(8, 11);
  let name = '';
  for (let i = 0; i < 8; i++) {
    if (base[i] === 0x20) break;
    name += String.fromCharCode(base[i]);
  }
  let suffix = '';
  for (let i = 0; i < 3; i++) {
    if (ext[i] === 0x20) break;
    suffix += String.fromCharCode(ext[i]);
  }
  return suffix ? `${name}.${suffix}` : name;
}

function decodeLongName(parts) {
  // parts are collected in reverse order already
  let s = '';
  for (const part of parts) s += part;
  return s.replace(/[\u0000-\u0020]+$/g, '');
}

export class Fat16 {
  /** @param {Uint8Array} volume */
  constructor(volume) {
    this.volume = volume;
    if (volume.length < 512) throw new Error('FAT volume is too small');

    this.bytesPerSector = readU16(volume, 11);
    this.sectorsPerCluster = volume[13];
    this.reservedSectors = readU16(volume, 14);
    this.numFats = volume[16];
    this.rootEntries = readU16(volume, 17);
    const total16 = readU16(volume, 19);
    this.sectorsPerFat = readU16(volume, 22);
    const total32 = readU32(volume, 32);
    this.totalSectors = total16 || total32;

    this.rootDirSectors = Math.ceil((this.rootEntries * 32) / this.bytesPerSector);
    this.firstDataSector = this.reservedSectors + this.numFats * this.sectorsPerFat + this.rootDirSectors;
    this.clusterCount = Math.floor((this.totalSectors - this.firstDataSector) / this.sectorsPerCluster);
    this.clusterBytes = this.sectorsPerCluster * this.bytesPerSector;

    this.fatOffset = this.reservedSectors * this.bytesPerSector;
    this.fat = new Uint16Array(this.sectorsPerFat * this.bytesPerSector / 2);
    const dv = new DataView(volume.buffer, volume.byteOffset, volume.byteLength);
    for (let i = 0; i < this.fat.length; i++) this.fat[i] = dv.getUint16(this.fatOffset + i * 2, true);

    this.rootOffset = (this.reservedSectors + this.numFats * this.sectorsPerFat) * this.bytesPerSector;
  }

  fatEntry(cluster) {
    return this.fat[cluster];
  }

  setFatEntry(cluster, value) {
    this.fat[cluster] = value & 0xffff;
  }

  flushFat() {
    const dv = new DataView(this.volume.buffer, this.volume.byteOffset, this.volume.byteLength);
    for (let copy = 0; copy < this.numFats; copy++) {
      const base = (this.reservedSectors + copy * this.sectorsPerFat) * this.bytesPerSector;
      for (let i = 0; i < this.fat.length; i++) dv.setUint16(base + i * 2, this.fat[i], true);
    }
  }

  clusterOffset(cluster) {
    return (this.firstDataSector + (cluster - 2) * this.sectorsPerCluster) * this.bytesPerSector;
  }

  /** Read the chain of clusters for `firstCluster`. */
  chain(firstCluster) {
    const out = [];
    let c = firstCluster;
    const guard = this.clusterCount + 4;
    while (c >= 2 && c < 0xfff8 && out.length <= guard) {
      out.push(c);
      c = this.fat[c];
    }
    return out;
  }

  readChain(chain, size) {
    const out = new Uint8Array(size);
    let written = 0;
    for (const c of chain) {
      if (written >= size) break;
      const off = this.clusterOffset(c);
      const n = Math.min(this.clusterBytes, size - written);
      out.set(this.volume.subarray(off, off + n), written);
      written += n;
    }
    return out;
  }

  writeChain(chain, data) {
    let written = 0;
    for (const c of chain) {
      if (written >= data.length) break;
      const off = this.clusterOffset(c);
      const n = Math.min(this.clusterBytes, data.length - written);
      this.volume.set(data.subarray(written, written + n), off);
      written += n;
    }
  }

  /** Raw directory listing (no long-name decoding). */
  readRawDir(dirCluster) {
    if (dirCluster === 0) {
      // root directory lives in the fixed root area
      const size = this.rootEntries * 32;
      return this.volume.subarray(this.rootOffset, this.rootOffset + size);
    }
    const chain = this.chain(dirCluster);
    const size = chain.length * this.clusterBytes;
    const out = new Uint8Array(size);
    let written = 0;
    for (const c of chain) {
      const off = this.clusterOffset(c);
      out.set(this.volume.subarray(off, off + this.clusterBytes), written);
      written += this.clusterBytes;
    }
    return out;
  }

  /**
   * List a directory.
   * @param {string[]} pathParts e.g. ['Resources', 'UI']
   * @returns {Array<{name:string, shortName:string, attr:number, cluster:number, size:number, dirOffset:number, dirIndex:number}>}
   */
  listDir(pathParts = []) {
    let cluster = 0;
    let raw = this.readRawDir(0);
    for (const part of pathParts) {
      const entries = this.parseDir(raw);
      const hit = entries.find((e) => e.shortName.toUpperCase() === part.toUpperCase() || e.name.toUpperCase() === part.toUpperCase());
      if (!hit || !(hit.attr & ATTR_DIRECTORY)) return [];
      cluster = hit.cluster;
      raw = this.readRawDir(cluster);
    }
    return this.parseDir(raw);
  }

  parseDir(raw) {
    const entries = [];
    let lfnParts = [];
    for (let i = 0; i + 32 <= raw.length; i += 32) {
      const e = raw.subarray(i, i + 32);
      const first = e[0];
      if (first === 0x00) break;
      if (first === 0xe5) { lfnParts = []; continue; }
      const attr = e[11];
      if ((attr & ATTR_LONG_NAME) === ATTR_LONG_NAME) {
        // long file name fragment, stored in reverse order
        // Long file name fragment: 13 UTF-16LE characters spread over three runs.
        let text = '';
        const runs = [[1, 11], [14, 26], [28, 32]];
        for (const [from, to] of runs) {
          for (let i = from; i + 1 < to; i += 2) {
            const code = e[i] | (e[i + 1] << 8);
            if (code === 0 || code === 0xffff) continue;
            text += String.fromCharCode(code);
          }
        }
        lfnParts.unshift(text);
        continue;
      }
      const lfn = lfnParts.length ? decodeLongName(lfnParts) : '';
      lfnParts = [];
      const clusterLow = readU16(e, 26);
      const clusterHigh = readU16(e, 20);
      entries.push({
        name: decodeShortName(e, lfn),
        shortName: decodeShortName(e, ''),
        attr,
        cluster: clusterLow | (clusterHigh << 16),
        size: readU32(e, 28),
        dirOffset: i,
        raw: e,
      });
    }
    return entries;
  }

  /** Locate a file by path (case insensitive). */
  findFile(pathParts) {
    const dirParts = pathParts.slice(0, -1);
    const fileName = pathParts[pathParts.length - 1];
    const entries = this.listDir(dirParts);
    return entries.find(
      (e) => e.name.toUpperCase() === fileName.toUpperCase() || e.shortName.toUpperCase() === fileName.toUpperCase(),
    ) || null;
  }

  readFile(pathParts) {
    const entry = this.findFile(pathParts);
    if (!entry) throw new Error(`File not found in firmware: ${pathParts.join('/')}`);
    const chain = this.chain(entry.cluster);
    return this.readChain(chain, entry.size);
  }

  /**
   * Replace a file's contents. The file may grow or shrink; the cluster chain
   * is reused where possible and extended from the free list when needed.
   */
  writeFile(pathParts, data) {
    const entry = this.findFile(pathParts);
    if (!entry) throw new Error(`File not found in firmware: ${pathParts.join('/')}`);

    const needed = Math.ceil(data.length / this.clusterBytes);
    const oldChain = entry.cluster >= 2 ? this.chain(entry.cluster) : [];

    let chain;
    if (oldChain.length >= needed) {
      chain = oldChain.slice(0, needed);
      // release the tail of the old chain
      for (let i = needed; i < oldChain.length; i++) this.setFatEntry(oldChain[i], 0);
    } else {
      chain = oldChain.slice();
      const extra = this.allocateClusters(needed - chain.length);
      chain = chain.concat(extra);
    }

    for (let i = 0; i < chain.length; i++) {
      this.setFatEntry(chain[i], i === chain.length - 1 ? 0xffff : chain[i + 1]);
    }

    this.writeChain(chain, data);

    // update the directory entry
    const dv = new DataView(this.volume.buffer, this.volume.byteOffset, this.volume.byteLength);
    const dir = this.dirEntryOffset(pathParts);
    dv.setUint16(dir + 26, chain.length ? chain[0] : 0, true);
    dv.setUint16(dir + 20, 0, true);
    dv.setUint32(dir + 28, data.length, true);

    this.flushFat();
    return chain.length;
  }

  /** Absolute offset of the 8.3 directory entry for a path. */
  dirEntryOffset(pathParts) {
    const dirParts = pathParts.slice(0, -1);
    const fileName = pathParts[pathParts.length - 1];
    let cluster = 0;
    let raw = this.readRawDir(0);
    for (const part of dirParts) {
      const entries = this.parseDir(raw);
      const hit = entries.find((e) => e.shortName.toUpperCase() === part.toUpperCase() || e.name.toUpperCase() === part.toUpperCase());
      if (!hit) throw new Error(`Directory not found: ${pathParts.join('/')}`);
      cluster = hit.cluster;
      raw = this.readRawDir(cluster);
    }
    const entries = this.parseDir(raw);
    const hit = entries.find(
      (e) => e.name.toUpperCase() === fileName.toUpperCase() || e.shortName.toUpperCase() === fileName.toUpperCase(),
    );
    if (!hit) throw new Error(`File not found: ${pathParts.join('/')}`);
    return this.dirBaseOffset(cluster) + hit.dirOffset;
  }

  dirBaseOffset(dirCluster) {
    if (dirCluster === 0) return this.rootOffset;
    // The short entry lives in the first cluster of the directory chain.
    return this.clusterOffset(this.chain(dirCluster)[0]);
  }

  allocateClusters(count) {
    if (count <= 0) return [];
    const out = [];
    for (let c = 2; c < this.clusterCount + 2 && out.length < count; c++) {
      if (this.fat[c] === 0) {
        this.fat[c] = 0xffff;
        out.push(c);
      }
    }
    if (out.length < count) {
      throw new Error('Not enough free space left in the firmware resource partition');
    }
    return out;
  }

  freeSpaceBytes() {
    let free = 0;
    for (let c = 2; c < this.clusterCount + 2; c++) if (this.fat[c] === 0) free++;
    return free * this.clusterBytes;
  }
}
