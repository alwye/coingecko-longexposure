// A small HDR "film": add light in linear RGB, blur, tone-map, grain, 8-bit sRGB. No dependencies.
// Ported from the prototype's film.mjs and the exposure branch of render.mjs; constants live in public/style.js.
import { DEVELOP, LINEAR, linearToSrgb } from '../../public/style.js';

export class Film {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.buf = new Float32Array(w * h * 3);
  }

  // Bilinear splat of one point of light.
  add(x, y, r, g, b) {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 + 1 >= this.w || y0 + 1 >= this.h) return;
    const fx = x - x0, fy = y - y0, B = this.buf;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    let i = (y0 * this.w + x0) * 3;
    B[i] += r * w00; B[i + 1] += g * w00; B[i + 2] += b * w00;
    B[i + 3] += r * w10; B[i + 4] += g * w10; B[i + 5] += b * w10;
    i += this.w * 3;
    B[i] += r * w01; B[i + 1] += g * w01; B[i + 2] += b * w01;
    B[i + 3] += r * w11; B[i + 4] += g * w11; B[i + 5] += b * w11;
  }

  // A round spot of light with a Gaussian profile (sigma px), total energy e per channel weight.
  spot(x, y, sigma, r, g, b) {
    const rad = Math.ceil(sigma * 3);
    const x0 = Math.max(0, Math.floor(x - rad)), x1 = Math.min(this.w - 1, Math.ceil(x + rad));
    const y0 = Math.max(0, Math.floor(y - rad)), y1 = Math.min(this.h - 1, Math.ceil(y + rad));
    const k = 1 / (2 * Math.PI * sigma * sigma), inv = 1 / (2 * sigma * sigma), B = this.buf;
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const d2 = (px - x) ** 2 + (py - y) ** 2;
        const wgt = k * Math.exp(-d2 * inv);
        const i = (py * this.w + px) * 3;
        B[i] += r * wgt; B[i + 1] += g * wgt; B[i + 2] += b * wgt;
      }
    }
  }
}

// ---------------------------------------------------------------- blur

// Box sizes whose three passes approximate a Gaussian of this sigma (Kutskir's method).
function boxesForGauss(sigma) {
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return [0, 1, 2].map((i) => ((i < m ? wl : wu) - 1) / 2);
}

// One box pass of radius r along rows (horizontal) or columns, 3 interleaved channels, edges clamped.
function boxPass(src, dst, w, h, r, horizontal) {
  const n = horizontal ? w : h, lines = horizontal ? h : w;
  const step = horizontal ? 3 : w * 3, lineStep = horizontal ? w * 3 : 3;
  const inv = 1 / (2 * r + 1), last = (n - 1) * step;
  for (let L = 0; L < lines; L++) {
    const base = L * lineStep;
    for (let c = 0; c < 3; c++) {
      const b = base + c;
      let acc = src[b] * (r + 1);
      for (let k = 1; k <= r; k++) acc += src[b + Math.min(k, n - 1) * step];
      for (let i = 0, o = b; i < n; i++, o += step) {
        dst[o] = acc * inv;
        const add = i + r + 1 < n ? b + (i + r + 1) * step : b + last;
        const sub = i - r > 0 ? b + (i - r) * step : b;
        acc += src[add] - src[sub];
      }
    }
  }
}

// Three-tap pass [a, 1 - 2a, a] for sigmas under one pixel (variance 2a).
function tapPass(src, dst, w, h, a, horizontal) {
  const n = horizontal ? w : h, lines = horizontal ? h : w;
  const step = horizontal ? 3 : w * 3, lineStep = horizontal ? w * 3 : 3, mid = 1 - 2 * a;
  for (let L = 0; L < lines; L++) {
    const base = L * lineStep;
    for (let c = 0; c < 3; c++) {
      const b = base + c;
      for (let i = 0, o = b; i < n; i++, o += step) {
        const l = i > 0 ? src[o - step] : src[o], rr = i < n - 1 ? src[o + step] : src[o];
        dst[o] = mid * src[o] + a * (l + rr);
      }
    }
  }
}

/** Gaussian blur of a 3-channel float image at full resolution. Returns a new buffer. */
export function blur(src, w, h, sigma) {
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  if (!(sigma > 0)) return a;
  if (sigma < 1) {
    const t = (sigma * sigma) / 2;
    tapPass(a, b, w, h, t, true);
    tapPass(b, a, w, h, t, false);
    return a;
  }
  const radii = boxesForGauss(sigma);
  for (const r of radii) { if (r > 0) { boxPass(a, b, w, h, r, true); [a, b] = [b, a]; } }
  for (const r of radii) { if (r > 0) { boxPass(a, b, w, h, r, false); [a, b] = [b, a]; } }
  return a;
}

/** Average f x f blocks (edges padded by clamping). */
export function downsample(src, w, h, f) {
  const sw = Math.ceil(w / f), sh = Math.ceil(h / f), out = new Float32Array(sw * sh * 3);
  for (let y = 0; y < h; y++) {
    const oy = ((y / f) | 0) * sw;
    const row = y * w * 3;
    for (let x = 0; x < w; x++) {
      const o = (oy + ((x / f) | 0)) * 3, i = row + x * 3;
      out[o] += src[i]; out[o + 1] += src[i + 1]; out[o + 2] += src[i + 2];
    }
  }
  const inv = 1 / (f * f);
  for (let i = 0; i < out.length; i++) out[i] *= inv;
  return { data: out, w: sw, h: sh, f };
}

/**
 * Wide Gaussian blur computed at reduced resolution. Returns { data, w, h, f }: sample it with sampleRow().
 * The block average adds variance (f^2 - 1) / 12, taken off the blur itself.
 */
export function blurSmall(src, w, h, sigma) {
  let f = 1;
  while (f < 16 && sigma / (f * 2) >= 2) f *= 2;
  if (f === 1) return { data: blur(src, w, h, sigma), w, h, f: 1 };
  const small = downsample(src, w, h, f);
  const s2 = Math.max(0.3, Math.sqrt(Math.max(0, sigma * sigma - (f * f - 1) / 12)) / f);
  small.data = blur(small.data, small.w, small.h, s2);
  return small;
}

/** Bilinear row of a reduced image at full-resolution row y, written into out (w * 3). */
export function sampleRow(img, y, w, out) {
  if (img.f === 1) {
    out.set(img.data.subarray(y * w * 3, (y + 1) * w * 3));
    return out;
  }
  const { data, w: sw, h: sh, f } = img;
  const sy = Math.min(sh - 1, Math.max(0, (y + 0.5) / f - 0.5));
  const y0 = Math.floor(sy), y1 = Math.min(sh - 1, y0 + 1), fy = sy - y0;
  const r0 = y0 * sw * 3, r1 = y1 * sw * 3;
  for (let x = 0; x < w; x++) {
    const sx = Math.min(sw - 1, Math.max(0, (x + 0.5) / f - 0.5));
    const x0 = Math.floor(sx), x1 = Math.min(sw - 1, x0 + 1), fx = sx - x0;
    const a = x0 * 3, b = x1 * 3, o = x * 3;
    for (let c = 0; c < 3; c++) {
      const top = data[r0 + a + c] + (data[r0 + b + c] - data[r0 + a + c]) * fx;
      const bot = data[r1 + a + c] + (data[r1 + b + c] - data[r1 + a + c]) * fx;
      out[o + c] = top + (bot - top) * fy;
    }
  }
  return out;
}

/** The p-quantile of mean(r, g, b) over lit pixels, sampling every step-th pixel (scaled by scale[pixel] if given). */
export function percentileLit(buf, p, step = 7, scale = null) {
  const vals = new Float32Array(Math.ceil(buf.length / (3 * step)) + 1);
  let n = 0;
  for (let i = 0; i < buf.length; i += 3 * step) {
    const v = buf[i] + buf[i + 1] + buf[i + 2];
    if (v > 0) vals[n++] = (v / 3) * (scale ? scale[i / 3] : 1);
  }
  if (!n) return 0;
  const lit = vals.subarray(0, n).sort();
  return lit[Math.min(n - 1, Math.floor(n * p))];
}

// ---------------------------------------------------------------- develop

/** Luminance quantile over the lit pixels of a reduced image ({ data } from blurSmall). */
function baseLevel(img, p) {
  const d = img.data, vals = new Float32Array(d.length / 3);
  let n = 0;
  for (let i = 0; i < d.length; i += 3) {
    const v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    if (v > 1e-9) vals[n++] = v;
  }
  if (!n) return 0;
  const lit = vals.subarray(0, n).sort();
  return lit[Math.min(n - 1, Math.floor(n * p))];
}

/**
 * Tone-map a film to display-linear light (before sky, vignette and grain).
 * Local compression (dev.localCompress = k in (0, 1), 0 = off): where the wide blur's luminance B
 * passes the base level B0 (its dev.localRefPercentile over lit pixels), light is scaled by
 * (B / B0)^(k - 1), so places where hundreds of trails stack keep their texture instead of turning
 * into a flat white band; sparser places are untouched.
 * Returns { lin, E, B0 }: lin is a new Float32Array; E the exposure used (given, or from the
 * percentile of the compressed soft image); B0 the base level (0 when off).
 */
export function toneMapFilm(film, dev, { exposure = null, gain = 1, base = null } = {}) {
  const { w, h, buf } = film;
  const soft = blur(buf, w, h, dev.softSigma);
  const mid = dev.bloomMid ? blurSmall(buf, w, h, dev.midSigma) : null;
  const kc = dev.localCompress || 0;
  const wide = dev.bloomWide || kc ? blurSmall(buf, w, h, dev.wideSigma) : null;
  const rowM = new Float32Array(w * 3), rowW = new Float32Array(w * 3);
  let comp = null, B0 = 0;
  if (kc > 0 && wide) {
    B0 = base ?? baseLevel(wide, dev.localRefPercentile);
    if (B0 > 0) {
      comp = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        sampleRow(wide, y, w, rowW);
        for (let x = 0, o = 0; x < w; x++, o += 3) {
          const B = 0.2126 * rowW[o] + 0.7152 * rowW[o + 1] + 0.0722 * rowW[o + 2];
          comp[y * w + x] = B > B0 ? (B / B0) ** (kc - 1) : 1;
        }
      }
    }
  }
  let E = exposure;
  if (E == null) {
    const p = percentileLit(soft, dev.percentile, 7, comp);
    E = p > 0 ? dev.exposureTarget / p : 1;
  }
  const hs = dev.highlightStart, hspan = 1 - hs, hmix = dev.highlightMix;
  const bm = dev.bloomMid, bw = dev.bloomWide;
  const lin = soft; // tone-mapped in place
  for (let y = 0; y < h; y++) {
    if (mid) sampleRow(mid, y, w, rowM);
    if (wide) sampleRow(wide, y, w, rowW);
    const row = y * w * 3;
    for (let x = 0, o = 0; x < w; x++, o += 3) {
      const i = row + o;
      const c = comp ? comp[y * w + x] : 1;
      const r = (soft[i] + bm * rowM[o] + bw * rowW[o]) * c;
      const g = (soft[i + 1] + bm * rowM[o + 1] + bw * rowW[o + 1]) * c;
      const b = (soft[i + 2] + bm * rowM[o + 2] + bw * rowW[o + 2]) * c;
      const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (!(Y > 1e-12)) { lin[i] = 0; lin[i + 1] = 0; lin[i + 2] = 0; continue; }
      const Ym = 1 - Math.exp(-E * Y);
      const k = Ym / Y;
      let s = (Ym - hs) / hspan;
      s = s < 0 ? 0 : s > 1 ? hmix : s * hmix;
      const vr = r * k, vg = g * k, vb = b * k;
      lin[i] = (vr + (Ym - vr) * s) * gain;
      lin[i + 1] = (vg + (Ym - vg) * s) * gain;
      lin[i + 2] = (vb + (Ym - vb) * s) * gain;
    }
  }
  return { lin, E, B0 };
}

// sRGB encode table over linear 0..1 (interpolated), in 8-bit units.
const LUT_N = 16384;
const LUT = new Float32Array(LUT_N + 2);
for (let i = 0; i <= LUT_N + 1; i++) LUT[i] = linearToSrgb(Math.min(1, i / LUT_N)) * 255;

/** Deterministic xorshift32 in [0, 1). */
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * Finish display-linear light into 8-bit sRGB: add the sky gradient, vignette around the circle,
 * grain and dither. lin covers rect { x, y, w, h } of the w x h image (no light outside it).
 * Returns a Buffer of w * h * 3 bytes.
 */
export function finish(lin, rect, w, h, g, dev = DEVELOP, { seed = 7, sky = true, vignette = true, grain = true } = {}) {
  const out = Buffer.alloc(w * h * 3);
  const rx = rect ? rect.x : 0, ry = rect ? rect.y : 0, rw = rect ? rect.w : w, rh = rect ? rect.h : h;
  const top = LINEAR.skyTop, bot = LINEAR.skyBottom, mix = sky ? dev.skyMix : 0;
  const reach = dev.vignetteReach * w, vs = vignette ? dev.vignette : 0;
  const gr = grain ? dev.grain : 0;
  let s = seed >>> 0 || 1;
  const rand = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  const enc = (v) => {
    if (!(v > 0)) return 0;
    if (v >= 1) return 255;
    const x = v * LUT_N, i = x | 0;
    return LUT[i] + (LUT[i + 1] - LUT[i]) * (x - i);
  };
  for (let y = 0; y < h; y++) {
    const t = h > 1 ? y / (h - 1) : 0;
    const sr = (top[0] + (bot[0] - top[0]) * t) * mix;
    const sg = (top[1] + (bot[1] - top[1]) * t) * mix;
    const sb = (top[2] + (bot[2] - top[2]) * t) * mix;
    const dy = y - g.cy;
    const ly = y - ry, inY = ly >= 0 && ly < rh;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const dx = x - g.cx;
      let vig = 1;
      if (vs) { const d2 = (dx * dx + dy * dy) / (reach * reach); vig = 1 - vs * d2; if (vig < 0) vig = 0; }
      let lr = 0, lg = 0, lb = 0;
      const lx = x - rx;
      if (inY && lx >= 0 && lx < rw) { const j = (ly * rw + lx) * 3; lr = lin[j]; lg = lin[j + 1]; lb = lin[j + 2]; }
      const n = gr ? (rand() + rand() - 1) * gr : 0;
      const r = enc((lr + sr) * vig) + n + rand() - 0.5;
      const gg = enc((lg + sg) * vig) + n + rand() - 0.5;
      const b = enc((lb + sb) * vig) + n + rand() - 0.5;
      out[i] = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
      out[i + 1] = gg < 0 ? 0 : gg > 255 ? 255 : Math.round(gg);
      out[i + 2] = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
    }
  }
  return out;
}
