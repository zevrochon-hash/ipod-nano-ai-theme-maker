// Image scaling helpers.
//
// The AI returns images in whatever size the model felt like; the iPod needs
// exact pixel dimensions. These helpers do a centre-crop + box filtered
// resize in plain JavaScript so the same code runs in the browser and in the
// test harness.

/**
 * Resize an RGBA image so it fills the target box, cropping the overflow.
 * @param {Uint8Array} rgba source pixels
 * @param {number} sw source width
 * @param {number} sh source height
 * @param {number} dw target width
 * @param {number} dh target height
 * @returns {Uint8Array}
 */
export function resizeCover(rgba, sw, sh, dw, dh) {
  const scale = Math.max(dw / sw, dh / sh);
  const srcW = Math.min(sw, dw / scale);
  const srcH = Math.min(sh, dh / scale);
  const offX = (sw - srcW) / 2;
  const offY = (sh - srcH) / 2;
  return resample(rgba, sw, sh, dw, dh, offX, offY, srcW, srcH);
}

/**
 * Resize an RGBA image to fit inside the target box, preserving the aspect
 * ratio. The remaining space is left transparent.
 */
export function resizeContain(rgba, sw, sh, dw, dh) {
  const scale = Math.min(dw / sw, dh / sh);
  const srcW = sw;
  const srcH = sh;
  const offX = 0;
  const offY = 0;
  const out = new Uint8Array(dw * dh * 4);
  const tw = Math.max(1, Math.round(sw * scale));
  const th = Math.max(1, Math.round(sh * scale));
  const scaled = resample(rgba, sw, sh, tw, th, 0, 0, srcW, srcH);
  const dx = Math.floor((dw - tw) / 2);
  const dy = Math.floor((dh - th) / 2);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const s = (y * tw + x) * 4;
      const d = ((y + dy) * dw + (x + dx)) * 4;
      out[d] = scaled[s];
      out[d + 1] = scaled[s + 1];
      out[d + 2] = scaled[s + 2];
      out[d + 3] = scaled[s + 3];
    }
  }
  return out;
}

function resample(rgba, sw, sh, dw, dh, offX, offY, srcW, srcH) {
  const out = new Uint8Array(dw * dh * 4);
  const xRatio = srcW / dw;
  const yRatio = srcH / dh;
  for (let y = 0; y < dh; y++) {
    const sy0 = offY + y * yRatio;
    const sy1 = offY + (y + 1) * yRatio;
    const y0 = Math.floor(sy0);
    const y1 = Math.min(sh - 1, Math.max(y0, Math.ceil(sy1) - 1));
    for (let x = 0; x < dw; x++) {
      const sx0 = offX + x * xRatio;
      const sx1 = offX + (x + 1) * xRatio;
      const x0 = Math.floor(sx0);
      const x1 = Math.min(sw - 1, Math.max(x0, Math.ceil(sx1) - 1));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let sy = y0; sy <= y1; sy++) {
        for (let sx = x0; sx <= x1; sx++) {
          const o = (sy * sw + sx) * 4;
          const alpha = rgba[o + 3] / 255;
          r += rgba[o] * alpha;
          g += rgba[o + 1] * alpha;
          b += rgba[o + 2] * alpha;
          a += rgba[o + 3];
          n++;
        }
      }
      const d = (y * dw + x) * 4;
      if (!n) { out[d + 3] = 0; continue; }
      const coverage = a / n / 255;
      if (coverage > 0) {
        out[d] = Math.round(r / (a / 255));
        out[d + 1] = Math.round(g / (a / 255));
        out[d + 2] = Math.round(b / (a / 255));
      }
      out[d + 3] = Math.round(a / n);
    }
  }
  return out;
}
