// Small vector marks drawn over the finished 8-bit image: hairlines (hour ticks, label leaders)
// and the colour key's swatches. Blending in sRGB like the text, so marks and type sit together.

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function blend(img, x, y, c, t) {
  if (x < 0 || y < 0 || x >= img.w || y >= img.h || t <= 0) return;
  const o = (y * img.w + x) * 3;
  const k = t > 1 ? 1 : t;
  img.rgb[o] += Math.round((c[0] - img.rgb[o]) * k);
  img.rgb[o + 1] += Math.round((c[1] - img.rgb[o + 1]) * k);
  img.rgb[o + 2] += Math.round((c[2] - img.rgb[o + 2]) * k);
}

/** Anti-aliased straight line of the given width (px), coverage from the distance to the segment. */
export function line(img, x0, y0, x1, y1, hex, alpha = 1, width = 1) {
  const c = hexRgb(hex);
  const hw = width / 2;
  const minX = Math.floor(Math.min(x0, x1) - hw - 1), maxX = Math.ceil(Math.max(x0, x1) + hw + 1);
  const minY = Math.floor(Math.min(y0, y1) - hw - 1), maxY = Math.ceil(Math.max(y0, y1) + hw + 1);
  const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1e-9;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5, py = y + 0.5;
      let t = ((px - x0) * dx + (py - y0) * dy) / L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
      const cov = Math.min(1, Math.max(0, hw + 0.5 - d));
      if (cov > 0) blend(img, x, y, c, cov * alpha);
    }
  }
}

/** A short horizontal bar of light: a bright core with a soft glow, like a piece of trail. */
export function swatch(img, x, y, w, h, hex, alpha = 1) {
  const c = hexRgb(hex);
  const glow = h * 2.2;
  const minX = Math.floor(x - glow * 2), maxX = Math.ceil(x + w + glow * 2);
  const minY = Math.floor(y - h / 2 - glow * 2), maxY = Math.ceil(y + h / 2 + glow * 2);
  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const cx = Math.min(Math.max(px + 0.5, x + h / 2), x + w - h / 2);
      const d = Math.hypot(px + 0.5 - cx, py + 0.5 - y);
      const core = Math.min(1, Math.max(0, h / 2 + 0.5 - d));
      const halo = 0.32 * Math.exp(-(d * d) / (2 * glow * glow));
      blend(img, px, py, c, Math.max(core, halo) * alpha);
    }
  }
}

/** An anti-aliased circle outline of radius r and the given stroke width. */
export function ring(img, x, y, r, hex, alpha = 1, width = 1.5) {
  const c = hexRgb(hex);
  const hw = width / 2;
  for (let py = Math.floor(y - r - hw - 1); py <= Math.ceil(y + r + hw + 1); py++) {
    for (let px = Math.floor(x - r - hw - 1); px <= Math.ceil(x + r + hw + 1); px++) {
      const d = Math.abs(Math.hypot(px + 0.5 - x, py + 0.5 - y) - r);
      blend(img, px, py, c, Math.min(1, Math.max(0, hw + 0.5 - d)) * alpha);
    }
  }
}

/** A soft filled dot (anti-aliased disc). */
export function dot(img, x, y, r, hex, alpha = 1) {
  const c = hexRgb(hex);
  for (let py = Math.floor(y - r - 1); py <= Math.ceil(y + r + 1); py++) {
    for (let px = Math.floor(x - r - 1); px <= Math.ceil(x + r + 1); px++) {
      const d = Math.hypot(px + 0.5 - x, py + 0.5 - y);
      blend(img, px, py, c, Math.min(1, Math.max(0, r + 0.5 - d)) * alpha);
    }
  }
}
