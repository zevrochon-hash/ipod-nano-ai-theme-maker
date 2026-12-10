// Colour adjustments used by the "recolour" tools.
//
// Everything works on straight RGBA pixels. The iPod stores most artwork as
// indexed colour, so a recolour is applied to the decoded pixels and then
// re-quantised when the firmware is written back.

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hueToRgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hueToRgb(p, q, h + 1 / 3) * 255),
    Math.round(hueToRgb(p, q, h) * 255),
    Math.round(hueToRgb(p, q, h - 1 / 3) * 255),
  ];
}

/**
 * @typedef {Object} AdjustOptions
 * @property {number} [hueShift]      degrees to rotate every hue
 * @property {number} [hueTarget]     rotate every hue onto this colour wheel angle
 * @property {number} [saturation]    multiplier, 1 = unchanged
 * @property {number} [lightness]     multiplier, 1 = unchanged
 * @property {number} [lightnessAdd]  additive lightness, -1..1
 * @property {number[]} [tint]        RGB to blend towards
 * @property {number} [tintAmount]    0..1 blend strength
 * @property {number} [contrast]      multiplier around mid grey, 1 = unchanged
 * @property {boolean} [grayscale]
 * @property {boolean} [invert]
 * @property {number} [preserveAlpha] keep the original alpha channel
 */

/**
 * Apply a colour adjustment to an RGBA buffer, in place.
 * @param {Uint8Array} rgba
 * @param {AdjustOptions} options
 */
export function adjustPixels(rgba, options = {}) {
  const {
    hueShift = 0, hueTarget = null, saturation = 1, lightness = 1,
    lightnessAdd = 0, tint = null, tintAmount = 0, contrast = 1,
    grayscale = false, invert = false,
  } = options;

  for (let i = 0; i < rgba.length; i += 4) {
    let r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const a = rgba[i + 3];

    if (invert) { r = 255 - r; g = 255 - g; b = 255 - b; }

    if (grayscale || hueTarget !== null || hueShift || saturation !== 1 || lightness !== 1 || lightnessAdd || contrast !== 1) {
      let [h, s, l] = rgbToHsl(r, g, b);
      if (hueTarget !== null) {
        // Rotate the hue so it lands on the requested angle.
        h = hueTarget + (h > hueTarget + 180 ? 180 : h < hueTarget - 180 ? -180 : 0);
      }
      h += hueShift;
      s = Math.max(0, Math.min(1, s * saturation));
      l = Math.max(0, Math.min(1, l * lightness + lightnessAdd));
      [r, g, b] = hslToRgb(h, s, l);
    }

    if (contrast !== 1) {
      const f = (v) => Math.max(0, Math.min(255, (v - 128) * contrast + 128));
      r = f(r); g = f(g); b = f(b);
    }

    if (tint && tintAmount > 0) {
      r = Math.round(r * (1 - tintAmount) + tint[0] * tintAmount);
      g = Math.round(g * (1 - tintAmount) + tint[1] * tintAmount);
      b = Math.round(b * (1 - tintAmount) + tint[2] * tintAmount);
    }

    rgba[i] = Math.max(0, Math.min(255, r));
    rgba[i + 1] = Math.max(0, Math.min(255, g));
    rgba[i + 2] = Math.max(0, Math.min(255, b));
    rgba[i + 3] = a;
  }
  return rgba;
}

/** Ready-made adjustments offered by the UI. */
export const PRESETS = [
  { id: 'lighter-green', label: 'Lighter green', options: { hueTarget: 120, saturation: 1.15, lightness: 1.35, lightnessAdd: 0.06 } },
  { id: 'darker-green', label: 'Darker green', options: { hueTarget: 120, saturation: 1.2, lightness: 0.72 } },
  { id: 'mint', label: 'Mint', options: { hueTarget: 150, saturation: 0.85, lightness: 1.3 } },
  { id: 'desaturate', label: 'Desaturate', options: { saturation: 0.35 } },
  { id: 'grayscale', label: 'Greyscale', options: { grayscale: true } },
  { id: 'sepia', label: 'Sepia', options: { saturation: 0.75, tint: [112, 66, 20], tintAmount: 0.35 } },
  { id: 'warm', label: 'Warmer', options: { hueShift: -12, saturation: 1.15 } },
  { id: 'cool', label: 'Cooler', options: { hueShift: 14, saturation: 1.1 } },
  { id: 'invert', label: 'Invert', options: { invert: true } },
  { id: 'fade', label: 'Faded', options: { saturation: 0.7, lightness: 1.12, contrast: 0.82 } },
];

/** Average colour of an RGBA buffer, ignoring fully transparent pixels. */
export function averageColor(rgba) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 8) continue;
    r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
  }
  if (!n) return [0, 0, 0];
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}
