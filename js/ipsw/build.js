// High level firmware editing session.
//
// Opens an IPSW, exposes the device's image database and writes a themed
// firmware back out. The resource partition is edited in place so that every
// other byte of the firmware stays exactly as Apple shipped it.

import { readZip, readZipEntry, writeZip } from './zip.js';
import { parseMse, writeMse, parseImg1, writeImg1Section } from './mse.js';
import { Fat16 } from './fat16.js';
import { SilverDb } from './silverdb.js';
import { adjustPixels } from './recolor.js';

const SILVER_DB_PATH = ['Resources', 'UI', 'SilverImagesDB.LE.bin'];

const DISK_NAME_BYTES = Uint8Array.of(0x6b, 0x73, 0x69, 0x64); // "ksid"
const OSOS_NAME_BYTES = Uint8Array.of(0x73, 0x6f, 0x73, 0x6f); // "soso"

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function storedSectionName(section) {
  let name = '';
  for (let i = section.nameBytes.length - 1; i >= 0; i--) {
    name += String.fromCharCode(section.nameBytes[i]);
  }
  return name;
}

export const ASSET_KIND = {
  WALLPAPER: 'wallpaper',
  PREVIEW: 'preview',
  ICON: 'icon',
  OTHER: 'other',
};

export class ThemeFirmware {
  /**
   * @param {Uint8Array} bytes raw IPSW contents
   */
  constructor(bytes) {
    this.sourceBytes = bytes;
    this.zip = readZip(bytes);
    const mseEntry = this.zip.entries.find((e) => e.name === 'Firmware.MSE');
    if (!mseEntry) throw new Error('This file is not an iPod firmware (no Firmware.MSE inside)');

    this.zipEntryData = new Map();
    for (const entry of this.zip.entries) {
      this.zipEntryData.set(entry.name, readZipEntry(bytes, entry));
    }

    this.mseBytes = this.zipEntryData.get('Firmware.MSE');
    // The device is identified from the img1 magic, which sits at the very
    // start of every section body, so a first pass with the nano 7 geometry
    // is enough to identify it.
    this.device = this.detectDevice();
    this.mse = parseMse(this.mseBytes, { device: this.device });

    const rsrc = this.mse.sections.find((s) => s.name === 'rsrc');
    if (!rsrc) throw new Error('Firmware has no resource section');
    this.rsrc = rsrc;
    this.img1 = parseImg1(rsrc.body);
    this.fat = new Fat16(this.img1.body);
    this.db = new SilverDb(this.fat.readFile(SILVER_DB_PATH));
    this._assetCache = null;
    this._osFirstExplicit = false;
  }

  detectDevice() {
    // The img1 "magic" identifies the SoC: 8740 is the nano 7, 8723 the nano 6.
    const probe = parseMse(this.mseBytes, { device: 7 });
    for (const section of probe.sections) {
      const body = section.body;
      if (body.length < 8) continue;
      const magic = String.fromCharCode(body[0], body[1], body[2], body[3]);
      if (magic === '8740') return 7;
      if (magic === '8723') return 6;
    }
    return probe.sections.some((s) => s.name === 'fv00' || s.name === 'gpfw') ? 7 : 6;
  }

  get deviceLabel() {
    return this.device === 7 ? 'iPod nano 7th generation' : 'iPod nano 6th generation';
  }

  /**
   * True when the section named "osos" has a lower device offset than the
   * section named "disk".
   * @returns {boolean}
   */
  getOsFirst() {
    const disk = this.mse.sections.find((s) => storedSectionName(s) === 'disk');
    const osos = this.mse.sections.find((s) => storedSectionName(s) === 'osos');
    if (!disk || !osos) {
      throw new Error('Firmware must contain both disk and osos sections');
    }
    return osos.devOffset < disk.devOffset;
  }

  /** Whether the disk/osos names are in OS-first order. */
  get diskSwapped() {
    return this.getOsFirst();
  }

  /**
   * Put the disk/osos section names into OS-first or disk-first order.
   *
   * Only the four-byte name fields in the MSE table are changed; the section
   * payloads, device offsets and lengths stay exactly where they are. The
   * names are stored backwards on disk ("disk" is "ksid" and "osos" is
   * "soso").
   *
   * @param {boolean} enabled
   * @returns {ThemeFirmware}
   */
  setOsFirst(enabled) {
    enabled = !!enabled;
    this._osFirstExplicit = true;
    const disk = this.mse.sections.find((s) => storedSectionName(s) === 'disk');
    const osos = this.mse.sections.find((s) => storedSectionName(s) === 'osos');
    if (!disk || !osos) {
      throw new Error('Firmware must contain both disk and osos sections');
    }

    const isOsFirst = osos.devOffset < disk.devOffset;
    if (enabled === isOsFirst) return this;

    const diskBytes = Uint8Array.from(disk.nameBytes);
    const ososBytes = Uint8Array.from(osos.nameBytes);
    const validPair = (bytesEqual(diskBytes, DISK_NAME_BYTES) && bytesEqual(ososBytes, OSOS_NAME_BYTES))
      || (bytesEqual(diskBytes, OSOS_NAME_BYTES) && bytesEqual(ososBytes, DISK_NAME_BYTES));
    if (!validPair) {
      throw new Error('Unexpected disk/osos section name bytes');
    }

    disk.nameBytes.set(ososBytes);
    osos.nameBytes.set(diskBytes);

    // In OS-first order the lower section has literal "soso" and the upper
    // one has literal "ksid"; disk-first is the exact inverse.
    const lower = disk.devOffset < osos.devOffset ? disk : osos;
    const upper = lower === disk ? osos : disk;
    const expectedLower = enabled ? OSOS_NAME_BYTES : DISK_NAME_BYTES;
    const expectedUpper = enabled ? DISK_NAME_BYTES : OSOS_NAME_BYTES;
    if (!bytesEqual(lower.nameBytes, expectedLower) || !bytesEqual(upper.nameBytes, expectedUpper)) {
      throw new Error('OS-first swap did not produce the expected section name bytes');
    }

    return this;
  }

  /** Alias for setOsFirst(). */
  setDiskSwap(enabled = true) {
    return this.setOsFirst(enabled);
  }

  /** Enable OS-first ordering. */
  applyDiskSwap() {
    return this.setOsFirst(true);
  }

  /**
   * The upstream nano 6 build is OS-first. Apply that default when a theme is
   * actually built, while keeping a no-edit export a lossless round trip.
   */
  _ensureCanonicalOsFirst() {
    if (this.device === 6 && this.modifiedCount > 0 && !this._osFirstExplicit) {
      this.setOsFirst(true);
    }
  }

  /**
   * Set the resource img1 format byte.
   * @param {3|4} [format] 0x03 or 0x04; omitted toggles the current value
   * @returns {ThemeFirmware}
   */
  setResourceFormat(format) {
    if (format === undefined) format = this.img1.format === 4 ? 3 : 4;
    if (format !== 3 && format !== 4) {
      throw new Error('Resource format must be 0x03 or 0x04');
    }
    this.img1.format = format;
    this.img1.header[7] = format;
    return this;
  }

  /** Alias for setResourceFormat(). */
  setResourceFormatByte(format) {
    return this.setResourceFormat(format);
  }

  /** Current resource img1 format byte (0x03 or 0x04). */
  getResourceFormat() {
    return this.img1.format;
  }

  /** Property-style alias for getResourceFormat(). */
  get resourceFormat() {
    return this.img1.format;
  }

  /** Property-style alias for getResourceFormat(). */
  get resourceFormatByte() {
    return this.img1.format;
  }

  /** Firmware version, e.g. "1.1.2". */
  get build() {
    const manifest = this.zipEntryData.get('manifest.plist');
    if (!manifest) return null;
    const text = new TextDecoder('utf-8').decode(manifest);
    // Apple's manifest carries <key>ProductVersion</key> for the marketing
    // version and <key>BuildVersion</key> for the internal one. Prefer the
    // former, fall back to the latter, then to the legacy key name.
    const keys = ['ProductVersion', 'BuildVersion', 'ProductBuildVersion'];
    for (const key of keys) {
      const m = text.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`));
      if (m) return m[1];
    }
    return null;
  }

  /**
   * All image assets, grouped for display.
   * @returns {Array<{id:number, format:number, width:number, height:number, kind:string, label:string}>}
   */
  assets() {
    if (this._assetCache) return this._assetCache;
    const out = [];
    for (const id of this.db.imageIds()) {
      const info = this.db.info(id);
      if (!info) continue;
      let kind = ASSET_KIND.OTHER;
      if ((this.device === 7 && info.width === 240 && info.height === 432)
        || (this.device === 6 && info.width === 240 && info.height === 240)) {
        kind = ASSET_KIND.WALLPAPER;
      } else if (info.width === 112 && info.height === 112) kind = ASSET_KIND.ICON;
      else if (info.height < 240 && info.width < 240 && info.width >= 100) kind = ASSET_KIND.PREVIEW;
      out.push({
        id,
        format: info.format,
        width: info.width,
        height: info.height,
        kind,
        label: `${info.width}x${info.height}`,
      });
    }
    out.sort((a, b) => (b.width * b.height) - (a.width * a.height) || a.id - b.id);
    this._assetCache = out;
    return out;
  }

  /** Decoded RGBA pixels of one asset. */
  getImage(id) {
    return this.db.decode(id);
  }

  /** Replace the pixels of one asset. */
  setImage(id, rgba, width, height) {
    const info = this.db.info(id);
    if (!info) throw new Error(`No asset with id ${id}`);
    if (width !== undefined && (width !== info.width || height !== info.height)) {
      throw new Error(`Asset ${id} has to stay ${info.width}x${info.height} pixels`);
    }
    this.db.setImage(id, rgba, info.width, info.height);
    this._ensureCanonicalOsFirst();
  }

  /** Apply a colour adjustment to one asset. */
  recolor(id, options) {
    const image = this.db.decode(id);
    const rgba = Uint8Array.from(image.rgba);
    adjustPixels(rgba, options);
    this.db.setImage(id, rgba, image.width, image.height);
    this._ensureCanonicalOsFirst();
    return { rgba, width: image.width, height: image.height };
  }

  /** Number of assets that have been changed. */
  get modifiedCount() {
    return this.db.overrides.size;
  }

  /**
   * Write the themed firmware out.
   * @returns {Uint8Array}
   */
  export() {
    this._ensureCanonicalOsFirst();
    const dbBytes = this.db.serialize();

    // Put the new asset database back into the FAT16 volume. The volume keeps
    // its exact size, so the firmware layout is untouched.
    const volume = this.fat.volume;
    this.fat.writeFile(SILVER_DB_PATH, dbBytes);

    const img1 = this.img1;
    img1.body = volume;
    img1.bodyLength = volume.length;
    img1.dataLength = volume.length + img1.footerCertLength + 0x80;
    img1.footerCertOffset = volume.length + 0x80;

    const rsrc = this.rsrc;
    const container = writeImg1Section(img1, { device: this.device });
    const expectedSize = this.device === 6 ? rsrc.length + 0x800 : rsrc.length;
    if (container.length !== expectedSize) {
      throw new Error(`Resource section size changed unexpectedly (${container.length} != ${expectedSize})`);
    }
    rsrc.body = container;
    // The MSE table length is input data: never change it while rebuilding
    // the resource section.

    const mseOut = writeMse(this.mse);

    const entries = this.zip.entries.map((entry) => ({
      ...entry,
      data: entry.name === 'Firmware.MSE' ? mseOut : this.zipEntryData.get(entry.name),
    }));
    return writeZip(entries, this.zip.comment);
  }
}
