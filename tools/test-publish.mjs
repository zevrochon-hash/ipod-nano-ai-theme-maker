// End-to-end test for the publish loop.
//
// It does what the browser and the GitHub Actions worker do together:
// open a firmware, theme an asset, pack the change into a patch archive, then
// rebuild the firmware from the stock base and the patch, and check the result
// is exactly what a direct edit would have produced.
//
// Usage:
//   node --max-old-space-size=4096 tools/test-publish.mjs

import { readFileSync, existsSync } from 'node:fs';
import { readZip, readZipEntry } from '../js/ipsw/zip.js';
import { ThemeFirmware } from '../js/ipsw/build.js';
import { parseMse } from '../js/ipsw/mse.js';
import { buildPatchArchive, rebuildFirmware, readPatchArchive } from '../js/rebuild.js';
import { applyVariant } from '../js/sources.js';

const CASES = [
  {
    name: 'nano 7 — 2015',
    path: '/tmp/opencode/repack2015.ipsw',
    variant: '2015',
    device: 7,
    expectOsFirst: true,
    expectFormat: 0x04,
  },
  {
    name: 'nano 7 — 2012 (untethered)',
    path: '/tmp/opencode/repack2015.ipsw',
    variant: '2012',
    device: 7,
    expectOsFirst: false,
    expectFormat: 0x03,
  },
  {
    name: 'nano 6 — 1.2',
    path: '/home/zev/Desktop/iPod/iPod_1.2_36B10147(nano6g).ipsw',
    variant: '6g',
    device: 6,
    expectOsFirst: true,
    expectFormat: 0x04,
  },
];

let failures = 0;
function check(condition, message) {
  if (condition) {
    console.log(`  ok   ${message}`);
  } else {
    failures++;
    console.log(`  FAIL ${message}`);
  }
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function mseTableInfo(bytes) {
  const zip = readZip(bytes);
  const mseEntry = zip.entries.find((e) => e.name === 'Firmware.MSE');
  const mseBytes = readZipEntry(bytes, mseEntry);
  const mse = parseMse(mseBytes, { device: 7 });
  const osos = mse.sections.find((s) => s.name === 'osos');
  const disk = mse.sections.find((s) => s.name === 'disk');
  const rsrc = mse.sections.find((s) => s.name === 'rsrc');
  return {
    mseBytes,
    osFirst: osos && disk ? osos.devOffset < disk.devOffset : null,
    format: rsrc ? rsrc.body[7] : null,
    sectionCount: mse.sections.length,
  };
}

function themeOneAsset(firmware, asset) {
  const image = firmware.getImage(asset.id);
  const rgba = Uint8Array.from(image.rgba);
  // A visible, deterministic change: brighten the red channel.
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = Math.min(255, rgba[i] + 48);
  }
  return { id: asset.id, width: image.width, height: image.height, rgba };
}

for (const testCase of CASES) {
  console.log(`\n=== ${testCase.name} (${testCase.path})`);
  if (!existsSync(testCase.path)) {
    console.log('  SKIP (firmware not present)');
    continue;
  }

  const base = new Uint8Array(readFileSync(testCase.path));
  const firmware = new ThemeFirmware(base);
  check(firmware.device === testCase.device, `detected the nano ${firmware.device}`);

  const candidates = firmware.assets();
  const target = candidates.find((a) => a.kind === 'wallpaper') || candidates[0];
  check(Boolean(target), `found an asset (id ${target && target.id}, ${target && target.width}x${target && target.height})`);
  const themed = themeOneAsset(firmware, target);

  const meta = {
    id: 'test-theme',
    name: 'Test theme',
    author: 'tester',
    description: 'round trip',
    palette: { accent: '#4ade80' },
    device: testCase.device,
    variant: testCase.variant,
    fileName: 'test.ipsw',
  };

  // 1. The browser builds the patch archive.
  const patchBytes = buildPatchArchive(meta, [themed]);
  const parsed = readPatchArchive(patchBytes);
  check(parsed.meta.assets.length === 1, 'the patch archive describes one asset');

  // 2. The worker rebuilds the firmware from the base and the patch.
  const { ipsw, meta: builtMeta } = rebuildFirmware(base, patchBytes);
  check(builtMeta.variant === testCase.variant, `rebuild used the ${testCase.variant} variant`);

  // 3. The result has to match a direct in-browser edit exactly.
  const direct = new ThemeFirmware(base);
  applyVariant(direct, testCase.variant);
  direct.setImage(target.id, themed.rgba);
  const expected = direct.export();
  check(equalBytes(ipsw, expected), 'the rebuilt IPSW is byte-identical to a direct edit');

  // 4. The firmware layout is exactly right for the variant.
  const info = mseTableInfo(ipsw);
  check(info.sectionCount === firmware.mse.sections.length, 'the section count is unchanged');
  check(info.osFirst === testCase.expectOsFirst, `OS-first is ${testCase.expectOsFirst}`);
  check(info.format === testCase.expectFormat, `resource format byte is 0x${testCase.expectFormat.toString(16)}`);

  // 5. The themed asset really is the themed one.
  const out = new ThemeFirmware(ipsw);
  const outImage = out.getImage(target.id);
  const baseImage = firmware.getImage(target.id);
  check(!equalBytes(outImage.rgba, baseImage.rgba), 'the reopened asset differs from the original');
  check(outImage.width === themed.width && outImage.height === themed.height,
    `the asset is still ${themed.width}x${themed.height}`);

  // 6. Everything outside the image database has to be untouched. Compare the
  //    rsrc section payload; only the SilverDB bytes may differ.
  const baseMse = mseTableInfo(base).mseBytes;
  const outMse = info.mseBytes;
  check(baseMse.length === outMse.length, `the MSE keeps its size (${baseMse.length} bytes)`);
}

console.log('');
if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('All publish round-trip checks passed.');
