// Rebuilding a themed firmware from a patch archive.
//
// The same module is used in three places, which is the point: the browser
// builds the patch, the GitHub Actions worker turns it back into a firmware,
// and the tests run the whole loop locally.
//
// A patch archive is a ZIP with
//   patch.json          { id, name, author, device, variant, fileName, assets[] }
//   assets/<id>.png     the replacement artwork at its native size
//
// Applying it never changes the firmware layout: the assets are swapped inside
// the image database, so the resource partition keeps its exact size and every
// device offset stays where Apple put it.

import { readZip, readZipEntry, writeZip } from './ipsw/zip.js';
import { decodePNG, encodePNG } from './ipsw/png.js';
import { resizeCover, resizeContain } from './ipsw/resample.js';
import { ThemeFirmware } from './ipsw/build.js';
import { applyVariant } from './sources.js';

/**
 * Build a patch archive from the changed assets.
 *
 * @param {Object} meta
 * @param {string} meta.id
 * @param {string} meta.name
 * @param {string} meta.author
 * @param {string} meta.description
 * @param {Object} meta.palette
 * @param {number} meta.device
 * @param {string} meta.variant
 * @param {string} meta.fileName
 * @param {Array<{id:number, width:number, height:number, rgba:Uint8Array}>} assets
 * @returns {Uint8Array}
 */
export function buildPatchArchive(meta, assets) {
  const files = [];
  const list = [];
  for (const asset of assets) {
    const file = `assets/${asset.id}.png`;
    files.push({ name: file, data: encodePNG(asset.width, asset.height, asset.rgba) });
    list.push({ id: asset.id, width: asset.width, height: asset.height, file });
  }
  files.push({
    name: 'patch.json',
    data: new TextEncoder().encode(`${JSON.stringify({ ...meta, assets: list }, null, 2)}\n`),
  });
  return writeZip(files);
}

/**
 * Parse a patch archive.
 * @param {Uint8Array} bytes
 */
export function readPatchArchive(bytes) {
  const zip = readZip(bytes);
  const metaEntry = zip.entries.find((e) => e.name === 'patch.json');
  if (!metaEntry) throw new Error('the patch archive has no patch.json');
  const meta = JSON.parse(new TextDecoder().decode(readZipEntry(bytes, metaEntry)));
  return { bytes, zip, meta };
}

/**
 * Apply a parsed patch archive to an opened firmware.
 *
 * @param {import('./ipsw/build.js').ThemeFirmware} firmware
 * @param {{bytes:Uint8Array, zip:Object, meta:Object}} patch
 * @param {Function} [onAsset] called with each asset id as it is applied
 */
export function applyPatchToFirmware(firmware, patch, onAsset) {
  const { bytes, zip, meta } = patch;
  for (const asset of meta.assets || []) {
    const entry = zip.entries.find((e) => e.name === asset.file);
    if (!entry) throw new Error(`the patch is missing ${asset.file}`);
    const png = decodePNG(readZipEntry(bytes, entry));
    const info = firmware.db.info(asset.id);
    if (!info) {
      throw new Error(`this firmware has no asset ${asset.id} — it may be a different revision`);
    }
    let rgba = png.rgba;
    if (png.width !== info.width || png.height !== info.height) {
      // Large, picture-like assets are cropped to fill their slot; small ones
      // are fitted inside it so nothing important is cut off.
      const fill = info.width * info.height > 20000;
      rgba = fill
        ? resizeCover(png.rgba, png.width, png.height, info.width, info.height)
        : resizeContain(png.rgba, png.width, png.height, info.width, info.height);
    }
    firmware.setImage(asset.id, rgba);
    onAsset?.(asset.id, info);
  }
}

/**
 * Open a base firmware, apply a patch archive and write the result out.
 *
 * @param {Uint8Array} baseBytes
 * @param {Uint8Array} patchBytes
 * @returns {{ipsw:Uint8Array, meta:Object, device:number}}
 */
export function rebuildFirmware(baseBytes, patchBytes) {
  const patch = readPatchArchive(patchBytes);
  const firmware = new ThemeFirmware(baseBytes);
  const variant = patch.meta.variant || (firmware.device === 6 ? '6g' : '2015');
  applyVariant(firmware, variant);
  applyPatchToFirmware(firmware, patch);
  const ipsw = firmware.export();
  return { ipsw, meta: { ...patch.meta, variant }, device: firmware.device };
}
