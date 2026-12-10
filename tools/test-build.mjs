// End-to-end firmware editing test.
//
//   node tools/test-build.mjs <path-to.ipsw>
//
// Opens a firmware, recolours a wallpaper, writes the firmware back out,
// reopens the result and verifies the change survived.

import { readFileSync, writeFileSync } from 'node:fs';
import { ThemeFirmware } from '../js/ipsw/build.js';
import { decodePNG, encodePNG } from '../js/ipsw/png.js';
import { adjustPixels } from '../js/ipsw/recolor.js';

const path = process.argv[2];
if (!path) {
  console.error('usage: node tools/test-build.mjs <ipsw>');
  process.exit(2);
}

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`  ok   ${name}${extra ? ' — ' + extra : ''}`);
  else { failures++; console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); }
}

const bytes = new Uint8Array(readFileSync(path));
console.log(`opening ${path}`);
const fw = new ThemeFirmware(bytes);
console.log(`  device ${fw.deviceLabel}, build ${fw.build}`);
console.log(`  ${fw.assets().length} assets, ${fw.fat.freeSpaceBytes()} bytes free in rsrc`);

const wallpapers = fw.assets().filter((a) => a.width === 240 && (a.height === 432 || a.height === 240));
console.log(`  ${wallpapers.length} full size wallpapers`);
if (!wallpapers.length) { console.error('no wallpapers found'); process.exit(1); }

const target = wallpapers[0];
const before = fw.getImage(target.id);
const beforeSample = [before.rgba[0], before.rgba[1], before.rgba[2]];

// Recolour to a lighter green.
fw.recolor(target.id, { hueTarget: 120, saturation: 1.15, lightness: 1.35, lightnessAdd: 0.06 });
const after = fw.getImage(target.id);
console.log(`  recoloured ${target.id}: ${beforeSample} -> ${[after.rgba[0], after.rgba[1], after.rgba[2]]}`);
check('recolour changed the pixels', after.rgba[0] !== before.rgba[0] || after.rgba[1] !== before.rgba[1]);
check('modified count is 1', fw.modifiedCount === 1);

// Export.
console.log('  exporting...');
const out = fw.export();
console.log(`  exported ${out.length} bytes`);
check('export is a plausible size', out.length > 1000000);

// Reopen and verify.
const fw2 = new ThemeFirmware(out);
check('reopened device matches', fw2.device === fw.device, `${fw2.device}`);
const after2 = fw2.getImage(target.id);
let maxDelta = 0;
for (let i = 0; i < after.rgba.length; i += 4) {
  for (let c = 0; c < 3; c++) maxDelta = Math.max(maxDelta, Math.abs(after.rgba[i + c] - after2.rgba[i + c]));
}
console.log(`  max delta after export/reimport: ${maxDelta}`);
check('recoloured pixels survived the export', maxDelta <= 2, `delta ${maxDelta}`);

// Every other asset must be untouched.
const other = fw2.assets().find((a) => a.id !== target.id && a.width === 240 && (a.height === 432 || a.height === 240));
if (other) {
  const a = fw.getImage(other.id);
  const b = fw2.getImage(other.id);
  let diff = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    if (a.rgba[i] !== b.rgba[i] || a.rgba[i + 1] !== b.rgba[i + 1] || a.rgba[i + 2] !== b.rgba[i + 2]) diff++;
  }
  check('other assets are untouched', diff === 0, `${diff} pixels differ`);
}

// PNG round trip.
const png = encodePNG(before.width, before.height, before.rgba);
const decoded = decodePNG(png);
check('PNG encode/decode round trip', decoded.width === before.width && decoded.height === before.height);
let pngDiff = 0;
for (let i = 0; i < before.rgba.length; i += 4) {
  if (before.rgba[i] !== decoded.rgba[i] || before.rgba[i + 1] !== decoded.rgba[i + 1] || before.rgba[i + 2] !== decoded.rgba[i + 2]) pngDiff++;
}
check('PNG pixels match exactly', pngDiff === 0, `${pngDiff} pixels differ`);

// Recolour a copy through the PNG path too.
const copy = Uint8Array.from(before.rgba);
adjustPixels(copy, { hueTarget: 120, lightness: 1.35, lightnessAdd: 0.06 });
check('adjustPixels changes colours', copy[0] !== before.rgba[0] || copy[1] !== before.rgba[1]);

const outPath = `/tmp/opencode/themed-${Date.now()}.ipsw`;
writeFileSync(outPath, out);
console.log(`  wrote ${outPath}`);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
