// High level firmware editing session.
//
// Opens an IPSW, exposes the device's image database and writes a themed
// firmware back out. The resource partition is edited in place so that every
// other byte of the firmware stays exactly as Apple shipped it.

import { readZip, readZipEntry, writeZip } from './zip.js';
import { parseMse, writeMse, parseImg1, writeImg1 } from './mse.js';
import { Fat16 } from './fat16.js';
import { SilverDb } from './silverdb.js';
import { adjustPixels } from './recolor.js';

const SILVER_DB_PATH = ['Resources', 'UI', 'SilverImagesDB.LE.bin'];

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

  /** Firmware build identifier, e.g. "1.1.2". */
  get build() {
    const manifest = this.zipEntryData.get('manifest.plist');
    if (!manifest) return null;
    const text = new TextDecoder('utf-8').decode(manifest);
    const m = text.match(/ProductBuildVersion[^<]*<string>([^<]+)<\/string>/);
    return m ? m[1] : null;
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
      if (info.width === 240 && info.height === 432) kind = ASSET_KIND.WALLPAPER;
      else if (info.width === 112 && info.height === 112) kind = ASSET_KIND.ICON;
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
  }

  /** Apply a colour adjustment to one asset. */
  recolor(id, options) {
    const image = this.db.decode(id);
    const rgba = Uint8Array.from(image.rgba);
    adjustPixels(rgba, options);
    this.db.setImage(id, rgba, image.width, image.height);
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

    let container = writeImg1(img1);
    if (this.device === 6) {
      // The nano 6 stores 0x800 extra padding bytes at the end of every
      // section body.
      const padded = new Uint8Array(container.length + 0x800);
      padded.set(container, 0);
      container = padded;
    }

    const rsrc = this.rsrc;
    rsrc.body = container;
    rsrc.length = this.device === 6 ? container.length - 0x800 : container.length;

    const mseOut = writeMse(this.mse);

    const entries = this.zip.entries.map((entry) => ({
      ...entry,
      data: entry.name === 'Firmware.MSE' ? mseOut : this.zipEntryData.get(entry.name),
    }));
    return writeZip(entries, this.zip.comment);
  }
}
