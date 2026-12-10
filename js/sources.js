// Firmware sources and the variants the maker can build.
//
// Shared by the browser app and by the GitHub Actions rebuild script so that a
// theme published from the browser comes out byte-for-byte equivalent to the
// firmware the same theme would produce locally.

const encoder = new TextEncoder();

export const NANO7_REPACK_URL = 'https://ipsw.zeehondie.net/iPod_1.1.2_39A10023_2015_repack.ipsw';
export const NANO7_STOCK_URL = 'https://secure-appldnld.apple.com/ipod/sbml/osx/bundles/031-59796-20160525-8E6A5D46-21FF-11E6-89D1-C5D3662719FC/iPod_1.1.2_39A10023.ipsw';
export const NANO6_STOCK_URL = 'https://secure-appldnld.apple.com/iPod/SBML/osx/bundles/041-1920.20111004.CpeEw/iPod_1.2_36B10147.ipsw';

export const MANIFEST_2012 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple Computer//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>FirmwarePayload</key>
    <dict>
\t\t<key>FirmwareName</key>
\t\t<string>Firmware.MSE</string>
\t\t<key>BootloaderName</key>
\t\t<string>N31.bootloader.rb3</string>
\t\t<key>BuildVersion</key>
\t\t<string>37A40005</string>
\t\t<key>ProductVersion</key>
\t\t<string>1.0.4</string>
\t\t<key>UpdaterFamilyID</key>
\t\t<integer>37</integer>
\t\t<key>FamilyID</key>
\t\t<integer>18</integer>
\t</dict>
</dict>
</plist>
`;

export const FIRMWARE_SOURCES = {
  '7-2015': {
    label: 'iPod nano 7 — 2015 (recommended, persistent)',
    url: NANO7_REPACK_URL,
    fileName: 'iPod_1.1.2_39A10023_2015_repack.ipsw',
    device: 7,
    variant: '2015',
  },
  '7-2012': {
    label: 'iPod nano 7 — 2012 (iPod Sun, untethered)',
    url: NANO7_REPACK_URL,
    fileName: 'iPod_1.1.2_39A10023_2012_repack.ipsw',
    device: 7,
    variant: '2012',
  },
  '6': {
    label: 'iPod nano 6 — 1.2',
    externalUrl: NANO6_STOCK_URL,
    fileName: 'iPod_1.2_36B10147.ipsw',
    device: 6,
    variant: '6g',
  },
};

/**
 * Firmware URLs a rebuild worker may download, in order of preference. The
 * first entry is what the browser itself uses, so a published theme comes out
 * the same as the one built locally.
 */
export const WORKFLOW_BASES = {
  '2015': [NANO7_REPACK_URL, NANO7_STOCK_URL],
  '2012': [NANO7_REPACK_URL, NANO7_STOCK_URL],
  '6g': [NANO6_STOCK_URL],
};

/**
 * Whether the OS section physically comes before the disk section.
 */
export function isOsFirst(firmware) {
  const disk = firmware.mse.sections.find((s) => s.name === 'disk');
  const osos = firmware.mse.sections.find((s) => s.name === 'osos');
  if (!disk || !osos) return true;
  return osos.devOffset < disk.devOffset;
}

/**
 * Put an opened firmware into the requested build variant.
 *
 * @param {import('./ipsw/build.js').ThemeFirmware} firmware
 * @param {'2015'|'2012'|'6g'} variant
 */
export function applyVariant(firmware, variant) {
  // The 2015 (persistent) and nano 6 variants keep the OS section first; the
  // 2012 untethered revision is the same firmware with the two sections left
  // the other way round. Both known-good reference firmwares confirm this.
  const wantOsFirst = variant !== '2012';
  if (isOsFirst(firmware) !== wantOsFirst) {
    firmware.setOsFirst(wantOsFirst);
  }

  if (variant === '2012') {
    firmware.setResourceFormat(0x03);
    firmware.zipEntryData.set('manifest.plist', encoder.encode(MANIFEST_2012));
    return;
  }
  if (variant === '2015') {
    firmware.setResourceFormat(0x04);
    return;
  }
  // nano 6: the resource format byte stays whatever Apple shipped.
}

/** Human readable name for a variant. */
export function variantLabel(variant) {
  if (variant === '2012') return '2012 (untethered)';
  if (variant === '6g') return 'nano 6';
  return '2015';
}
