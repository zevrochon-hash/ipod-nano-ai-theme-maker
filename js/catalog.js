// Catalog of the iPod nano 7 assets that can be themed.
//
// The ids come from the community theme previewer
// (https://nano.zeehondie.net/n7g_theme_previewer/). The nano 6 uses a
// different asset database, so for that device the UI falls back to listing
// every image by size (see `categoriseBySize`).

export const APP_ICONS = [
  { id: 229442202, format: 0x1888, name: 'Music' },
  { id: 229442211, format: 0x1888, name: 'Videos' },
  { id: 229442204, format: 0x1888, name: 'Photos' },
  { id: 229442208, format: 0x1888, name: 'Radio' },
  { id: 229442206, format: 0x1888, name: 'Fitness' },
  { id: 229442203, format: 0x1888, name: 'Podcasts' },
  { id: 229442209, format: 0x1888, name: 'Clock' },
  { id: 229442205, format: 0x1888, name: 'Settings' },
  { id: 229442207, format: 0x1888, name: 'Voice recorder', optional: true },
  { id: 229442210, format: 0x1888, name: 'iTunes U', optional: true },
  { id: 229442201, format: 0x1888, name: 'Audiobooks', optional: true },
];

export const UI_ELEMENTS = [
  { id: 229442200, format: 0x0064, name: 'App icon click shadow' },
  { id: 229442213, format: 0x0064, name: 'Boot apple logo' },
];

export const APP_CONTENT = {
  music: { id: 229443059, format: 0x0065, name: 'Music screen artwork' },
  videos: { id: 229443061, format: 0x0065, name: 'Videos screen artwork' },
  photos: { id: 229443060, format: 0x0065, name: 'Photos screen artwork' },
  podcasts: { id: 229443062, format: 0x0065, name: 'Podcasts screen artwork' },
  radio: { id: 229443391, format: 0x0065, name: 'Radio screen artwork' },
  audiobooks: { id: 229443058, format: 0x0065, name: 'Audiobooks screen artwork' },
  itunesU: { id: 229443063, format: 0x0065, name: 'iTunes U screen artwork' },
};

/**
 * Wallpapers for every nano 7 colour, with the matching settings-preview id.
 * `format` is the palette type the firmware expects (0x64 = 255 colours,
 * 0x65 = 65535 colours).
 */
export const WALLPAPERS_BY_COLOR = {
  Slate: {
    solid: { id: 229442215, previewId: 229442228, format: 0x0064 },
    striped: { id: 229442241, previewId: 229442254, format: 0x0064 },
    dotted: { id: 229442267, previewId: 229442280, format: 0x0064 },
    circles: { id: 229442293, previewId: 229442306, format: 0x0064 },
    neutral: { id: 229442216, previewId: 229442229, format: 0x0064 },
  },
  Silver: {
    solid: { id: 229442216, previewId: 229442229, format: 0x0064 },
    striped: { id: 229442242, previewId: 229442255, format: 0x0064 },
    dotted: { id: 229442268, previewId: 229442281, format: 0x0064 },
    circles: { id: 229442294, previewId: 229442307, format: 0x0064 },
    neutral: { id: 229442215, previewId: 229442228, format: 0x0064 },
  },
  Blue: {
    solid: { id: 229442217, previewId: 229442230, format: 0x0064 },
    striped: { id: 229442243, previewId: 229442256, format: 0x0064 },
    dotted: { id: 229442269, previewId: 229442282, format: 0x0065 },
    circles: { id: 229442295, previewId: 229442308, format: 0x0065 },
    neutral: { id: 229442320, previewId: 229442323, format: 0x0064 },
  },
  Green: {
    solid: { id: 229442218, previewId: 229442231, format: 0x0065 },
    striped: { id: 229442244, previewId: 229442257, format: 0x0064 },
    dotted: { id: 229442270, previewId: 229442283, format: 0x0065 },
    circles: { id: 229442296, previewId: 229442309, format: 0x0065 },
    neutral: { id: 229442320, previewId: 229442323, format: 0x0064 },
  },
  Yellow: {
    solid: { id: 229442219, previewId: 229442232, format: 0x0064 },
    striped: { id: 229442245, previewId: 229442258, format: 0x0064 },
    dotted: { id: 229442271, previewId: 229442284, format: 0x0065 },
    circles: { id: 229442297, previewId: 229442310, format: 0x0065 },
    neutral: { id: 229442216, previewId: 229442229, format: 0x0064 },
  },
  Pink: {
    solid: { id: 229442220, previewId: 229442233, format: 0x0064 },
    striped: { id: 229442246, previewId: 229442259, format: 0x0065 },
    dotted: { id: 229442272, previewId: 229442285, format: 0x0065 },
    circles: { id: 229442298, previewId: 229442311, format: 0x0065 },
    neutral: { id: 229442216, previewId: 229442229, format: 0x0064 },
  },
  Purple: {
    solid: { id: 229442221, previewId: 229442234, format: 0x0064 },
    striped: { id: 229442247, previewId: 229442260, format: 0x0064 },
    dotted: { id: 229442273, previewId: 229442286, format: 0x0065 },
    circles: { id: 229442299, previewId: 229442312, format: 0x0064 },
    neutral: { id: 229442216, previewId: 229442229, format: 0x0064 },
  },
  Red: {
    solid: { id: 229442222, previewId: 229442235, format: 0x0064 },
    striped: { id: 229442248, previewId: 229442261, format: 0x0064 },
    dotted: { id: 229442274, previewId: 229442287, format: 0x0065 },
    circles: { id: 229442300, previewId: 229442313, format: 0x0065 },
    neutral: { id: 229442216, previewId: 229442229, format: 0x0064 },
  },
};

/** Screen sizes for the two supported devices. */
export const DEVICE_SPECS = {
  7: {
    id: 7,
    label: 'iPod nano 7th generation',
    shortLabel: 'nano 7',
    wallpaper: { width: 240, height: 432 },
    preview: { width: 117, height: 200 },
    icon: { width: 112, height: 112 },
    /** Wallpaper and preview formats the firmware expects. */
    wallpaperFormat: 0x0064,
  },
  6: {
    id: 6,
    label: 'iPod nano 6th generation',
    shortLabel: 'nano 6',
    wallpaper: { width: 240, height: 240 },
    preview: { width: 117, height: 200 },
    icon: { width: 60, height: 60 },
    wallpaperFormat: 0x0064,
  },
};

/**
 * The theming rules, written out for the AI so that it never produces artwork
 * the device cannot display.
 */
export const THEME_GUIDE = `
You are designing a theme for Apple's iPod nano. These rules are hard
requirements — artwork that breaks them will not display correctly.

Screen and artwork sizes
- The nano 7 screen is 240 x 432 pixels. The nano 6 screen is 240 x 240 pixels.
- Wallpapers must be exactly the screen size (240 x 432 on the nano 7,
  240 x 240 on the nano 6). They fill the whole screen edge to edge.
- The wallpaper shown in the settings picker is a smaller preview of the same
  artwork.
- App icons are square. On the nano 7 they are 112 x 112 pixels and the artwork
  must keep a transparent margin so the label underneath still fits.
- App icons use full RGBA, so transparency is supported and encouraged.

Colour limits
- Some wallpaper assets are stored as indexed colour with a maximum of 255
  colours. Other assets allow 65535 colours. Never exceed the limit of the
  asset you are replacing; stay at or below 255 colours to be safe.
- Keep gradients soft. Heavy dithering and photographic noise look bad after
  quantisation to 255 colours.

Style rules
- Do not put any text, lettering, numbers or logos in the artwork. The iPod
  draws all of its own labels on top.
- Keep the top and bottom of a wallpaper visually calm: the clock, battery
  indicator and playback controls are drawn over those areas.
- Icons must read clearly at 112 x 112 pixels: bold shapes, high contrast,
  no fine detail, and a simple silhouette rather than a busy scene.
- A theme should look like a coherent set: share one palette and one lighting
  direction between the wallpaper and the icons.
`.trim();

/**
 * Group arbitrary assets by their dimensions so the UI can present something
 * useful for devices whose asset ids are not known ahead of time.
 */
export function categoriseBySize(assets) {
  const counts = new Map();
  for (const asset of assets) {
    const key = `${asset.width}x${asset.height}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const wallpaperSize = sorted[0]?.[0] || '';
  const iconSize = sorted.find(([key, count]) => count >= 4 && key !== wallpaperSize)?.[0] || '';

  return assets.map((asset) => {
    const key = `${asset.width}x${asset.height}`;
    let kind = 'other';
    if (key === wallpaperSize) kind = 'wallpaper';
    else if (key === iconSize) kind = 'icon';
    else if (asset.width <= 240 && asset.height <= 240) kind = 'preview';
    return { ...asset, kind };
  });
}
