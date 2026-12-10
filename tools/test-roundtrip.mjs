// Round-trip validation for the firmware binary pipeline.
//
//   node tools/test-roundtrip.mjs <path-to.ipsw> [--device 7]
//
// Checks that opening an IPSW, reading its asset database, re-serialising it
// and writing the firmware back out produces byte-identical output.

import { readFileSync } from 'node:fs';
import { readZip, readZipEntry, writeZip } from '../js/ipsw/zip.js';
import { parseMse, writeMse, parseImg1, writeImg1Section } from '../js/ipsw/mse.js';
import { Fat16 } from '../js/ipsw/fat16.js';
import { SilverDb } from '../js/ipsw/silverdb.js';
import { ThemeFirmware } from '../js/ipsw/build.js';

const args = process.argv.slice(2);
const path = args.find((a) => !a.startsWith('--'));
const deviceIdx = args.indexOf('--device');
const device = deviceIdx >= 0 ? Number(args[deviceIdx + 1]) : 7;

if (!path) {
  console.error('usage: node tools/test-roundtrip.mjs <ipsw> [--device 6|7]');
  process.exit(2);
}

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) {
    console.log(`  ok   ${name}${extra ? ' — ' + extra : ''}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`);
  }
}

console.log(`opening ${path}`);
const raw = readFileSync(path);
const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
console.log(`  ${bytes.length} bytes`);

const zip = readZip(bytes);
console.log('  zip entries:', zip.entries.map((e) => `${e.name}(${e.uncompSize})`).join(', '));
const mseEntry = zip.entries.find((e) => e.name === 'Firmware.MSE');
if (!mseEntry) throw new Error('no Firmware.MSE in archive');
const mseBytes = readZipEntry(bytes, mseEntry);
console.log(`  Firmware.MSE ${mseBytes.length} bytes`);

const mse = parseMse(mseBytes, { device });
console.log('  sections:', mse.sections.map((s) => `${s.name}@0x${s.devOffset.toString(16)}+0x${s.length.toString(16)}`).join(' '));

const rsrc = mse.sections.find((s) => s.name === 'rsrc');
check('rsrc section present', !!rsrc);
if (!rsrc) process.exit(1);

const img1 = parseImg1(rsrc.body);
console.log(`  img1 magic=${img1.magic} format=0x${img1.format.toString(16)} bodyLen=0x${img1.bodyLength.toString(16)}`);
check('img1 body length matches section', img1.body.length === img1.bodyLength);

const fat = new Fat16(img1.body);
console.log(`  FAT16 bps=${fat.bytesPerSector} spc=${fat.sectorsPerCluster} clusters=${fat.clusterCount} free=${fat.freeSpaceBytes()} bytes`);

const dbPath = ['Resources', 'UI', 'SilverImagesDB.LE.bin'];
const silverBytes = fat.readFile(dbPath);
console.log(`  SilverImagesDB.LE.bin ${silverBytes.length} bytes`);

const db = new SilverDb(silverBytes);
check('SilverDB tag', db.tag === 'paMB', db.tag);
check('SilverDB file count', db.fileCount > 1000, String(db.fileCount));
check('SilverDB refEndOffset', db.refEndOffset === 28 + 12 * db.fileCount);

const ids = db.imageIds();
check('asset database has entries', ids.length > 1000, `${db.fileCount} refs, ${ids.length} images`);

// Round trip: re-serialise without changes and compare.
const reserialised = db.serialize();
check('SilverDB re-serialises byte-identically', Buffer.compare(Buffer.from(reserialised), Buffer.from(silverBytes)) === 0,
  `${reserialised.length} vs ${silverBytes.length}`);

// Decode + re-encode the largest wallpaper-like image and check the pixels survive.
const candidates = db.imageIds()
  .map((id) => db.info(id))
  .filter((i) => i && i.height > 100 && i.width > 100);
const wallpaper = candidates.sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
const info = db.info(wallpaper.id);
console.log(`  wallpaper ${wallpaper.id}: format=0x${info.format.toString(16)} ${info.width}x${info.height} rowLen=${info.rowLength}`);
check('wallpaper decodes', info.width * info.height > 1000);

const decoded = db.decode(wallpaper.id);
check('wallpaper decodes to the right byte count', decoded.rgba.length === info.width * info.height * 4);
const reencoded = db.encodeRecord(wallpaper.id, info, decoded.rgba);
check('wallpaper re-encodes to same size', reencoded.length === info.payloadLength + 32,
  `${reencoded.length} vs ${info.payloadLength + 32}`);

// Verify pixel fidelity through the quantiser.
const db2 = new SilverDb(silverBytes);
db2.setImage(wallpaper.id, decoded.rgba, info.width, info.height);
const round = db2.decode(wallpaper.id);
let maxDelta = 0;
for (let i = 0; i < decoded.rgba.length; i += 4) {
  for (let c = 0; c < 3; c++) maxDelta = Math.max(maxDelta, Math.abs(decoded.rgba[i + c] - round.rgba[i + c]));
}
console.log(`  max colour delta after quantise: ${maxDelta}`);
check('quantised wallpaper stays close to the original', maxDelta <= 40, `delta ${maxDelta}`);

// Mutate: lighten the dominant colour and make sure the change survives.
const db3 = new SilverDb(silverBytes);
const mutated = db3.decode(wallpaper.id);
const hist = new Map();
for (let i = 0; i < mutated.rgba.length; i += 4) {
  const key = (mutated.rgba[i] << 16) | (mutated.rgba[i + 1] << 8) | mutated.rgba[i + 2];
  hist.set(key, (hist.get(key) || 0) + 1);
}
let dominant = 0;
let dominantN = -1;
for (const [k, n] of hist) if (n > dominantN) { dominantN = n; dominant = k; }
let changed = 0;
for (let i = 0; i < mutated.rgba.length; i += 4) {
  const key = (mutated.rgba[i] << 16) | (mutated.rgba[i + 1] << 8) | mutated.rgba[i + 2];
  if (key !== dominant) continue;
  mutated.rgba[i] = Math.min(255, mutated.rgba[i] + 40);
  mutated.rgba[i + 1] = Math.min(255, mutated.rgba[i + 1] + 60);
  mutated.rgba[i + 2] = Math.min(255, mutated.rgba[i + 2] + 40);
  changed++;
}
db3.setImage(wallpaper.id, mutated.rgba, info.width, info.height);
const mutatedBytes = db3.serialize();
console.log(`  mutation touched ${changed} pixels, db size ${mutatedBytes.length} (was ${silverBytes.length})`);
check('mutated database differs from the original',
  Buffer.compare(Buffer.from(mutatedBytes), Buffer.from(silverBytes)) !== 0);

// Write the database back into the FAT volume and make sure it round-trips.
const fat2 = new Fat16(img1.body.slice());
fat2.writeFile(dbPath, silverBytes);
check('FAT write of identical file is stable',
  Buffer.compare(Buffer.from(fat2.volume), Buffer.from(img1.body)) === 0);

// Now write the re-serialised (identical) database and rebuild the MSE + ZIP.
const mse2 = parseMse(mseBytes, { device });
const rsrc2 = mse2.sections.find((s) => s.name === 'rsrc');
const img12 = parseImg1(rsrc2.body);
const fat3 = new Fat16(img12.body);
fat3.writeFile(dbPath, reserialised);
img12.body = fat3.volume;
rsrc2.body = writeImg1Section(img12, { device });

const mseOut = writeMse(mse2);
check('MSE re-serialises byte-identically', Buffer.compare(Buffer.from(mseOut), Buffer.from(mseBytes)) === 0,
  `${mseOut.length} vs ${mseBytes.length}`);

const zipEntries = zip.entries.map((e) => ({ ...e, data: e.name === 'Firmware.MSE' ? mseOut : readZipEntry(bytes, e) }));
const zipOut = writeZip(zipEntries, zip.comment);
const deflated = zip.entries.some((e) => e.method === 8);
const zipDelta = Math.abs(zipOut.length - bytes.length) / bytes.length;
check('ZIP re-serialises to a comparable size', deflated ? zipDelta < 0.02 : zipOut.length === bytes.length,
  `${zipOut.length} vs ${bytes.length} (${(zipDelta * 100).toFixed(2)}% delta)`);

// Parse the rebuilt ZIP and compare the Firmware.MSE payload.
const zip2 = readZip(zipOut);
const mse2Entry = zip2.entries.find((e) => e.name === 'Firmware.MSE');
const mse2Bytes = readZipEntry(zipOut, mse2Entry);
check('rebuilt ZIP contains the same Firmware.MSE', Buffer.compare(Buffer.from(mse2Bytes), Buffer.from(mseBytes)) === 0);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
