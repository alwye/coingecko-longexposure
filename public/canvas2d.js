// The fallback when WebGL2 or float colour buffers are missing: the same photograph, developed on the CPU.
// Every trail is splatted into a float film once per arrangement (light per px of arc = its activity, as
// the GL arcs), then developed with the GL display pass's own steps (soft line, two blooms, exposure,
// tone map, sky, vignette, grain). The time-lapse reveals the developed day under the hand: a trail's
// light at a minute is the same whenever it is drawn, so the film the GL develop accumulates up to the
// hand is this one cut at the hand. The token view adds the token's light in linear light, as GL does.
import * as S from './style.js';
import { DAY, HEADS, BEAT, brightness, filmLayout, headAt, lightColour, tokenLight, focusMarks, fadeSpan } from './gl.js';

const TAU = Math.PI * 2;
const SQRT_TAU = Math.sqrt(TAU);
const STEP = 0.8; // film px of arc between two splats (the soft blur after them smooths the steps)
const LO_RADIUS = 180; // the circle's radius in the small film of the sort's frames
const LO_SIGMA = 0.7; // the thinnest line there (px), as gl.js

// ---------------------------------------------------------------- the film (pure)

/** The film for circle g (canvas px) on a W x H canvas: the GL film's rectangle, scale and circle. */
export function filmSpace(g, W, H) {
  const fl = filmLayout(g, W, H), f = fl.f;
  const gF = S.circle((g.cx - fl.x) * f, (g.cy - fl.y) * f, g.rOut * f);
  return { fl, gF, FW: fl.w * f, FH: fl.h * f, dev: S.developFor(gF) };
}

/**
 * Every read trail of the day into a float film (linear RGB, FW x FH, y down), each at its place for
 * sort s (0 sky, 1 sorted): light per px of arc = its brightness x its colour, faded over its first and
 * last px as the GL arcs do, splatted bilinearly every STEP px. Blur by dev.softSigma for the GL line.
 * only (optional): a mask over the tokens (the landing beat's selection); the others are left out.
 */
export function splatDay(prep, s, gF, FW, FH, out = new Float32Array(FW * FH * 3), only = null) {
  out.fill(0);
  const cols = [S.LINEAR.pump, S.LINEAR.launchpad, S.LINEAR.direct], moved = S.LINEAR.moved;
  const { born, t1, sky, order, group, grad, curveOff, curveLen, curves, floor } = prep;
  const row = FW * 3;
  for (let i = 0; i < prep.n; i++) {
    const end = t1[i];
    if (!(end >= 0) || (only && !only[i])) continue;
    const b0 = born[i];
    const r = gF.rIn + (gF.rOut - gF.rIn) * (sky[i] + (order[i] - sky[i]) * s);
    const a0 = (b0 / DAY) * TAU, a1 = (end / DAY) * TAU;
    const L = r * (a1 - a0);
    if (!(L > 0)) continue;
    const n = Math.max(1, Math.ceil(L / STEP));
    const w = L / n, da = (a1 - a0) / n, dm = (end - b0) / n;
    const cd = Math.cos(da), sd = Math.sin(da);
    let sn = Math.sin(a0 + da / 2), cs = Math.cos(a0 + da / 2);
    const gi = group[i], base = cols[gi] || cols[2], gradAt = gi === 0 ? grad[i] : -1;
    // The step from which a pump.fun token draws in the PumpSwap colour (its move).
    const kMove = gradAt >= 0 ? Math.max(0, Math.ceil((gradAt - b0) / dm - 0.5)) : n;
    let cr = base[0], cg = base[1], cb = base[2];
    const off = curveOff[i], len = curveLen[i], last = len ? curves[off + len - 1] : floor;
    const cx = gF.cx - 0.5, cy = gF.cy - 0.5;
    let x = 0.5 * dm, at = 0.5 * w;
    for (let k = 0; k < n; k++, x += dm, at += w) {
      if (k === kMove) { cr = moved[0]; cg = moved[1]; cb = moved[2]; }
      let b = floor;
      if (len) {
        const j = x | 0;
        b = j >= len - 1 ? last : curves[off + j] + (curves[off + j + 1] - curves[off + j]) * (x - j);
      }
      const e = b * w * (at < 1 ? at : 1) * (L - at < 1 ? L - at : 1);
      const px = cx + r * sn, py = cy - r * cs;
      const t = sn * cd + cs * sd;
      cs = cs * cd - sn * sd;
      sn = t;
      if (!(px >= 0 && py >= 0)) continue;
      const ix = px | 0, iy = py | 0;
      if (ix + 1 >= FW || iy + 1 >= FH) continue;
      const fx = px - ix, fy = py - iy;
      const w11 = e * fx * fy, w01 = e * fy - w11, w10 = e * fx - w11, w00 = e - w01 - w10 - w11;
      const o = (iy * FW + ix) * 3, o2 = o + row;
      out[o] += w00 * cr; out[o + 1] += w00 * cg; out[o + 2] += w00 * cb;
      out[o + 3] += w10 * cr; out[o + 4] += w10 * cg; out[o + 5] += w10 * cb;
      out[o2] += w01 * cr; out[o2 + 1] += w01 * cg; out[o2 + 2] += w01 * cb;
      out[o2 + 3] += w11 * cr; out[o2 + 4] += w11 * cg; out[o2 + 5] += w11 * cb;
    }
  }
  return out;
}

function kernel(sigma) {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp((-0.5 * i * i) / (sigma * sigma)); sum += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return { k, r };
}

// One pass of a 1D blur along x (dx = 3, n = w) or y (dx = 3w, n = h); edges clamped (as GL's textures).
function pass(src, dst, w, h, k, r, alongX) {
  const lines = alongX ? h : w, n = alongX ? w : h;
  const step = alongX ? 3 : w * 3, lineStep = alongX ? w * 3 : 3;
  for (let l = 0; l < lines; l++) {
    const o0 = l * lineStep;
    for (let p = 0; p < n; p++) {
      let a = 0, b = 0, c = 0;
      if (p >= r && p + r < n) {
        let o = o0 + (p - r) * step;
        for (let j = 0; j <= 2 * r; j++, o += step) { const q = k[j]; a += src[o] * q; b += src[o + 1] * q; c += src[o + 2] * q; }
      } else {
        for (let j = -r; j <= r; j++) {
          const pp = p + j < 0 ? 0 : p + j >= n ? n - 1 : p + j;
          const o = o0 + pp * step, q = k[j + r];
          a += src[o] * q; b += src[o + 1] * q; c += src[o + 2] * q;
        }
      }
      const o = o0 + p * step;
      dst[o] = a; dst[o + 1] = b; dst[o + 2] = c;
    }
  }
}

/** Separable Gaussian blur of a linear RGB image (w x h) in place. tmp: scratch of the same size. */
export function blurRGB(img, w, h, sigma, tmp = new Float32Array(img.length)) {
  if (!(sigma > 0)) return img;
  const { k, r } = kernel(sigma);
  pass(img, tmp, w, h, k, r, true);
  pass(tmp, img, w, h, k, r, false);
  return img;
}

/** Half size by 2 x 2 means (edges clamped, as GL's downsample of an odd size). */
export function halve({ img, w, h }) {
  const W2 = Math.ceil(w / 2), H2 = Math.ceil(h / 2), out = new Float32Array(W2 * H2 * 3);
  for (let y = 0; y < H2; y++) {
    const ya = 2 * y, yb = Math.min(h - 1, ya + 1);
    for (let x = 0; x < W2; x++) {
      const xa = 2 * x, xb = Math.min(w - 1, xa + 1);
      const p = (ya * w + xa) * 3, q = (ya * w + xb) * 3, s = (yb * w + xa) * 3, t = (yb * w + xb) * 3, o = (y * W2 + x) * 3;
      out[o] = 0.25 * (img[p] + img[q] + img[s] + img[t]);
      out[o + 1] = 0.25 * (img[p + 1] + img[q + 1] + img[s + 1] + img[t + 1]);
      out[o + 2] = 0.25 * (img[p + 2] + img[q + 2] + img[s + 2] + img[t + 2]);
    }
  }
  return { img: out, w: W2, h: H2 };
}

/** The two blooms of the GL develop: mid at half size, wide at an eighth. */
export function blooms(film, FW, FH, dev) {
  const half = halve({ img: film, w: FW, h: FH });
  const b1 = { img: Float32Array.from(half.img), w: half.w, h: half.h };
  blurRGB(b1.img, b1.w, b1.h, dev.midSigma / 2);
  const b2 = halve(halve(half));
  blurRGB(b2.img, b2.w, b2.h, dev.wideSigma / 8);
  return { b1, b2 };
}

/** E = target / percentile of the film's lit pixels (mean of r, g, b), on GL's grid of every 4th pixel. */
export function filmExposure(film, FW, FH, dev) {
  const cols = Math.ceil(FW / 4), rows = Math.ceil(FH / 4);
  const vals = new Float32Array(cols * rows);
  let n = 0;
  for (let j = 0; j < rows; j++) {
    const y = FH - 1 - Math.min(FH - 1, 4 * j + 2);
    for (let i = 0; i < cols; i++) {
      const o = (y * FW + Math.min(FW - 1, 4 * i + 1)) * 3;
      const v = film[o] + film[o + 1] + film[o + 2];
      if (v > 1e-6) vals[n++] = v / 3;
    }
  }
  if (!n) return 1;
  const lit = vals.subarray(0, n).sort();
  const p = lit[Math.min(n - 1, Math.floor(n * dev.percentile))];
  return p > 0 ? dev.exposureTarget / p : 1;
}

// ---------------------------------------------------------------- display (pure)

// linear 0..1 -> sRGB 0..255 (float), and 8-bit sRGB -> linear.
const LUT_N = 4096;
const TO_SRGB = (() => { const t = new Float32Array(LUT_N + 2); for (let i = 0; i <= LUT_N + 1; i++) t[i] = 255 * S.linearToSrgb(i / LUT_N); return t; })();
const FROM_SRGB = (() => { const t = new Float32Array(256); for (let i = 0; i < 256; i++) t[i] = S.srgbToLinear(i); return t; })();
function srgb8(v) {
  if (!(v > 0)) return 0;
  if (v >= 1) return 255;
  const x = v * LUT_N, i = x | 0;
  return TO_SRGB[i] + (TO_SRGB[i + 1] - TO_SRGB[i]) * (x - i);
}

// Grain: a fixed tile of noise, the GL hash's shape (a triangle of +-1 for the grain, +-0.5 per channel).
const NOISE = 128;
const GRAIN = (() => {
  let s = 0x9e3779b9;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
  const t = new Float32Array(NOISE * NOISE * 4);
  for (let i = 0; i < NOISE * NOISE; i++) { t[4 * i] = rnd() + rnd() - 1; t[4 * i + 1] = rnd() - 0.5; t[4 * i + 2] = rnd() - 0.5; t[4 * i + 3] = rnd() - 0.5; }
  return t;
})();

function sample(B, u, v, out) {
  const x = u * B.w - 0.5, y = v * B.h - 0.5;
  let x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  let x1 = x0 + 1, y1 = y0 + 1;
  x0 = x0 < 0 ? 0 : x0 >= B.w ? B.w - 1 : x0; x1 = x1 < 0 ? 0 : x1 >= B.w ? B.w - 1 : x1;
  y0 = y0 < 0 ? 0 : y0 >= B.h ? B.h - 1 : y0; y1 = y1 < 0 ? 0 : y1 >= B.h ? B.h - 1 : y1;
  const a = (y0 * B.w + x0) * 3, b = (y0 * B.w + x1) * 3, c = (y1 * B.w + x0) * 3, d = (y1 * B.w + x1) * 3, I = B.img;
  for (let k = 0; k < 3; k++) {
    const top = I[a + k] + (I[b + k] - I[a + k]) * fx, bot = I[c + k] + (I[d + k] - I[c + k]) * fx;
    out[k] = top + (bot - top) * fy;
  }
}

/**
 * Develop to display pixels (RGBA) over the region { x, y, w, h } of a W x H canvas, as the GL display
 * pass: in the film's rectangle, the mean of each px's f x f film texels tone-mapped with the blooms
 * added, times dimK; then the sky, the vignette, sRGB and grain. light: null draws the sky alone.
 */
export function developRegion({ W, H, geo, region, light = null, E = 1, dev, dimK = 1, grain = dev.grain }) {
  const { x: X, y: Y, w: RW, h: RH } = region;
  const out = new Uint8ClampedArray(RW * RH * 4);
  const top = S.LINEAR.skyTop, bot = S.LINEAR.skyBottom, mix = dev.skyMix;
  const hs = dev.highlightStart, hm = dev.highlightMix, vg = dev.vignette;
  const reach = dev.vignetteReach * (geo.rOut / S.POSTER_CIRCLE.rOut);
  const inv = 1 / (reach * reach);
  const fl = light && light.fl, f = fl ? fl.f : 1, ff = 1 / (f * f);
  const film = light && light.film, FW = light ? light.FW : 0;
  const w1 = dev.bloomMid, w2 = dev.bloomWide;
  const s1 = [0, 0, 0], s2 = [0, 0, 0];
  for (let py = 0; py < RH; py++) {
    const cy = Y + py, yc = cy + 0.5, t = yc / H;
    const skR = (top[0] + (bot[0] - top[0]) * t) * mix, skG = (top[1] + (bot[1] - top[1]) * t) * mix, skB = (top[2] + (bot[2] - top[2]) * t) * mix;
    const dy2 = (yc - geo.cy) * (yc - geo.cy);
    const inY = fl && cy >= fl.y && cy < fl.y + fl.h;
    const vv = inY ? (yc - fl.y) / fl.h : 0;
    for (let px = 0; px < RW; px++) {
      const cx = X + px, xc = cx + 0.5;
      let r = 0, g = 0, b = 0;
      if (inY && cx >= fl.x && cx < fl.x + fl.w) {
        const uu = (xc - fl.x) / fl.w;
        sample(light.b1, uu, vv, s1);
        sample(light.b2, uu, vv, s2);
        const ar = w1 * s1[0] + w2 * s2[0], ag = w1 * s1[1] + w2 * s2[1], ab = w1 * s1[2] + w2 * s2[2];
        const bx = (cx - fl.x) * f, by = (cy - fl.y) * f;
        for (let j = 0; j < f; j++) {
          let o = ((by + j) * FW + bx) * 3;
          for (let i = 0; i < f; i++, o += 3) {
            const lr = film[o] + ar, lg = film[o + 1] + ag, lb = film[o + 2] + ab;
            const Yl = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
            if (!(Yl > 0)) continue;
            const Ym = 1 - Math.exp(-E * Yl), k = Ym / Yl;
            let s = (Ym - hs) / (1 - hs);
            s = (s < 0 ? 0 : s > 1 ? 1 : s) * hm;
            const vr = lr * k, vgc = lg * k, vb = lb * k;
            r += vr + (Ym - vr) * s; g += vgc + (Ym - vgc) * s; b += vb + (Ym - vb) * s;
          }
        }
        const m = ff * dimK;
        r *= m; g *= m; b *= m;
      }
      const v = 1 - vg * ((xc - geo.cx) * (xc - geo.cx) + dy2) * inv;
      const vig = v > 0 ? v : 0;
      const nz = (((cy & (NOISE - 1)) * NOISE) + (cx & (NOISE - 1))) * 4, n = GRAIN[nz] * grain;
      const o = (py * RW + px) * 4;
      out[o] = srgb8((r + skR) * vig) + n + GRAIN[nz + 1];
      out[o + 1] = srgb8((g + skG) * vig) + n + GRAIN[nz + 2];
      out[o + 2] = srgb8((b + skB) * vig) + n + GRAIN[nz + 3];
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * Token i's light added to a developed frame, in linear light, over the token's box: its trail on the
 * token view's one scale (gl.js tokenLight: a thin line over its whole span, its activity on top), and
 * with `marks` (gl.js focusMarks) its head spots; tone-mapped with that scale's exposure, vignetted,
 * then back to sRGB. base: the frame's RGBA over `region` of the canvas. Returns the box and its RGBA.
 */
export function tokenPatch({ prep, i, sort = 0, geo, region, base, dev, width, white = true, marks = null }) {
  const h = headAt(prep, geo, i, sort);
  if (!h) return null;
  const col0 = lightColour(prep.group[i], false, white), col1 = lightColour(prep.group[i], true, white);
  const moved = prep.group[i] === 0 && prep.grad[i] >= 0 ? prep.grad[i] : -1;
  const lit = tokenLight(width, col0);
  const E = lit.E, sa = width, sf = lit.floorWidth, F = lit.floorLight;
  const reachR = 4 * Math.max(sa, sf) + 1;
  const born = prep.born[i], t1 = prep.t1[i], r = h.r;
  const pad = Math.ceil(reachR + (marks ? 3 * marks.halo : 0)) + 1;
  // The box: the trail's arc (its ends, and the extremes of the circle the arc passes) and the head.
  const a0 = (born / DAY) * TAU, a1 = (t1 / DAY) * TAU;
  const xs = [Math.sin(a0), Math.sin(a1)], ys = [-Math.cos(a0), -Math.cos(a1)];
  for (let q = 0; q < 4; q++) { const a = (q * Math.PI) / 2; if (a > a0 && a < a1) { xs.push(Math.sin(a)); ys.push(-Math.cos(a)); } }
  const x0 = Math.max(region.x, Math.floor(geo.cx + r * Math.min(...xs) - pad)), x1 = Math.min(region.x + region.w, Math.ceil(geo.cx + r * Math.max(...xs) + pad));
  const y0 = Math.max(region.y, Math.floor(geo.cy + r * Math.min(...ys) - pad)), y1 = Math.min(region.y + region.h, Math.ceil(geo.cy + r * Math.max(...ys) + pad));
  if (x1 <= x0 || y1 <= y0) return null;
  const bw = x1 - x0, bh = y1 - y0, data = new Uint8ClampedArray(bw * bh * 4);
  const reach = dev.vignetteReach * (geo.rOut / S.POSTER_CIRCLE.rOut), vg = dev.vignette, inv = 1 / (reach * reach);
  const ka = 1 / (sa * SQRT_TAU), kf = 1 / (sf * SQRT_TAU), ia = -0.5 / (sa * sa), iff = -0.5 / (sf * sf);
  const ppm = (r * TAU) / DAY;
  const hc = marks ? -0.5 / (marks.core * marks.core) : 0, hh = marks ? -0.5 / (marks.halo * marks.halo) : 0;
  const hcol = marks ? S.groupColour(prep.group[i], moved >= 0 && t1 >= moved) : null;
  for (let y = y0; y < y1; y++) {
    const yc = y + 0.5, dy = yc - geo.cy;
    for (let x = x0; x < x1; x++) {
      const xc = x + 0.5, dx = xc - geo.cx;
      const src = ((y - region.y) * region.w + (x - region.x)) * 4, o = ((y - y0) * bw + (x - x0)) * 4;
      let lr = 0, lg = 0, lb = 0;
      const rho = Math.sqrt(dx * dx + dy * dy), d = rho - r;
      if (d < reachR && d > -reachR) {
        let a = Math.atan2(dx, -dy);
        if (a < 0) a += TAU;
        const m = (a / TAU) * DAY;
        if (m >= born && m <= t1) {
          const ramp = Math.min(1, (m - born) * ppm) * Math.min(1, (t1 - m) * ppm);
          const bright = brightness(prep, i, m);
          const e = (F * kf * Math.exp(d * d * iff) + bright * ka * Math.exp(d * d * ia)) * ramp;
          const c = moved >= 0 && m >= moved ? col1 : col0;
          lr = e * c[0]; lg = e * c[1]; lb = e * c[2];
        }
      }
      if (marks) {
        const hx = xc - h.x, hy = yc - h.y, d2 = hx * hx + hy * hy;
        const core = marks.coreLight * Math.exp(d2 * hc), halo = marks.haloLight * Math.exp(d2 * hh);
        lr += core + halo * hcol[0]; lg += core + halo * hcol[1]; lb += core + halo * hcol[2];
      }
      const Yl = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
      if (Yl > 0) {
        const v = 1 - vg * (dx * dx + dy * dy) * inv, vig = (v > 0 ? v : 0) * ((1 - Math.exp(-E * Yl)) / Yl);
        data[o] = srgb8(FROM_SRGB[base[src]] + lr * vig);
        data[o + 1] = srgb8(FROM_SRGB[base[src + 1]] + lg * vig);
        data[o + 2] = srgb8(FROM_SRGB[base[src + 2]] + lb * vig);
      } else {
        data[o] = base[src]; data[o + 1] = base[src + 1]; data[o + 2] = base[src + 2];
      }
      data[o + 3] = 255;
    }
  }
  return { x: x0, y: y0, w: bw, h: bh, data, E };
}

// ---------------------------------------------------------------- the renderer

const hexRgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
const srgbHex = (lin) => '#' + lin.map((v) => Math.round(S.linearToSrgb(v) * 255).toString(16).padStart(2, '0')).join('');

export function create2D(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;
  const make = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };
  const paint = (rgba, w, h, into = null) => {
    const c = into && into.width === w && into.height === h ? into : make(w, h);
    c.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
    return c;
  };

  let W = 0, H = 0, dprNow = 1, prep = null, sort = 0;
  let geo = S.circle(0, 0, 1), space = filmSpace(geo, 16, 16);
  let page = '#060910', fadeFrom = 1.1;
  let E = 1, measured = false;
  // The film of one arrangement, its blooms, and what it was made from.
  let film = null, glow = null, filmKey = '', version = 0;
  // Developed frames: the sky over the whole canvas, and the photograph over the film's rectangle per dim.
  let sky = null, skyKey = '';
  const photos = new Map();
  let upTo = DAY;
  let headList = null, headCount = 0, headT = 0, headGain = 0;
  let hl = -1, hlWhite = true, hlSort = 0;
  const patches = new Map();
  let lo = null, loOn = false, headLayer = null;
  // The landing beat: a mask of the selected tokens, and the photograph with the others dimmed to BEAT.keep.
  let selMask = null, selVersion = 0, onlyPhoto = null;

  // Heads as sprites developed once per colour and light level: the GL head's core and halo, tinted as
  // GL tints it, through the tone map. In GL heads meet by MAX (a band of busy tokens does not pile
  // into one blob), so here they meet by 'lighten' on their own layer, which is then screened on.
  const HEAD_LEVELS = 12, HEAD_MAX = HEADS.cap + HEADS.flare;
  const sprites = [S.LINEAR.pump, S.LINEAR.launchpad, S.LINEAR.direct, S.LINEAR.moved]
    .map((c) => Array.from({ length: HEAD_LEVELS }, (_, q) => sprite(c, ((q + 1) / HEAD_LEVELS) * HEAD_MAX)));

  function sprite(c, I) {
    const N = 48, s = make(N, N), g = s.getContext('2d'), img = g.createImageData(N, N);
    const tint = c.map((v) => 1 + (v - 1) * HEADS.tint);
    const halo = N / 6, core = (halo * HEADS.core) / HEADS.halo;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d2 = (x + 0.5 - N / 2) ** 2 + (y + 0.5 - N / 2) ** 2;
      const p = Math.exp(-0.5 * d2 / (core * core)) + HEADS.haloWeight * Math.exp(-0.5 * d2 / (halo * halo));
      const o = (y * N + x) * 4, k = 1 - Math.exp(-HEADS.gain * I * p);
      img.data[o] = srgb8(tint[0] * k); img.data[o + 1] = srgb8(tint[1] * k); img.data[o + 2] = srgb8(tint[2] * k); img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return s;
  }

  const colIdx = (i, m) => (prep.group[i] === 0 && prep.grad[i] >= 0 && m >= prep.grad[i] ? 3 : prep.group[i]);
  const rad = (i, s = sort) => geo.rIn + (geo.rOut - geo.rIn) * (prep.sky[i] + (prep.order[i] - prep.sky[i]) * s);
  // The line's sigma as GL draws it: in canvas px for the highlight, in film px for the film.
  const lineSigma = (dev) => Math.sqrt(dev.softSigma * dev.softSigma + 1 / 6);

  function forget() { photos.clear(); patches.clear(); onlyPhoto = null; }

  function resize(w, h, dpr = 1) {
    dprNow = dpr;
    w = Math.max(16, Math.round(w)); h = Math.max(16, Math.round(h));
    if (w === W && h === H) return false;
    W = w; H = h;
    canvas.width = w; canvas.height = h;
    space = filmSpace(geo, W, H);
    film = null; glow = null; sky = null; lo = null; forget();
    return true;
  }

  function setGeometry(g) {
    geo = S.circle(g.cx, g.cy, g.rOut);
    const next = filmSpace(geo, W, H);
    const same = ['x', 'y', 'w', 'h', 'f'].every((k) => next.fl[k] === space.fl[k]) && next.gF.cx === space.gF.cx && next.gF.cy === space.gF.cy && next.gF.rOut === space.gF.rOut;
    space = next;
    if (!same) { film = null; glow = null; sky = null; forget(); }
  }

  // The film of the current arrangement (made when anything it depends on changed).
  function ensureFilm() {
    if (!prep) return false;
    const key = `${version}|${sort}|${W}x${H}|${space.fl.x},${space.fl.y},${space.fl.w},${space.fl.h},${space.fl.f}|${space.gF.cx},${space.gF.cy},${space.gF.rOut}`;
    if (film && filmKey === key) return true;
    const { FW, FH, gF, dev } = space;
    film = splatDay(prep, sort, gF, FW, FH, film && film.length === FW * FH * 3 ? film : undefined);
    blurRGB(film, FW, FH, dev.softSigma);
    glow = blooms(film, FW, FH, dev);
    filmKey = key;
    forget();
    return true;
  }

  function skyFrame() {
    const key = `${W}x${H}|${geo.cx},${geo.cy},${geo.rOut}`;
    if (sky && skyKey === key) return sky;
    sky = paint(developRegion({ W, H, geo, region: { x: 0, y: 0, w: W, h: H }, dev: space.dev }), W, H, sky);
    skyKey = key;
    return sky;
  }

  // The photograph over the film's rectangle for a dim (cached; keeps its pixels for the token patches).
  function photo(dim) {
    const k = S.dimLight(dim);
    const key = `${filmKey}|${E}|${k}`;
    const hit = photos.get(k);
    if (hit && hit.key === key) return hit;
    if (!ensureFilm()) return null;
    const { fl, FW, FH } = space;
    const region = { x: fl.x, y: fl.y, w: fl.w, h: fl.h };
    const rgba = developRegion({ W, H, geo, region, light: { film, FW, FH, fl, b1: glow.b1, b2: glow.b2 }, E, dev: space.dev, dimK: k });
    const p = { key, region, rgba, canvas: paint(rgba, fl.w, fl.h) };
    if (photos.size >= 2) photos.delete(photos.keys().next().value);
    photos.set(k, p);
    return p;
  }

  function patchFor(p, ring) {
    const key = `${p.key}|${hl}|${hlWhite}|${hlSort}|${ring}|${dprNow}`;
    let hit = patches.get(key);
    if (!hit) {
      const width = Math.max(lineSigma(S.developFor(geo)), 0.85 * dprNow);
      const lit = tokenLight(width, lightColour(prep.group[hl], false, hlWhite));
      const marks = ring ? focusMarks(dprNow, lit.E) : null;
      const patch = tokenPatch({ prep, i: hl, sort: hlSort, geo, region: p.region, base: p.rgba, dev: space.dev, width, white: hlWhite, marks });
      hit = patch ? { ...patch, canvas: paint(patch.data, patch.w, patch.h) } : { none: true };
      if (patches.size > 6) patches.clear();
      patches.set(key, hit);
    }
    return hit.none ? null : hit;
  }

  /** The landing beat's selection (gl.js select): a list of tokens, or null to drop it. */
  function select(list, count = list ? list.length : 0) {
    selVersion++;
    onlyPhoto = null;
    selMask = null;
    if (!list || !count || !prep) return;
    selMask = new Uint8Array(prep.n);
    for (let j = 0; j < count; j++) selMask[list[j]] = 1;
    // Developed now, as the beat's hold begins (the photograph is still then), not in its first
    // dimming frame.
    onlyFrame();
  }

  // The photograph at the beat's full strength: the film moved toward the selection alone by
  // 1 - BEAT.keep (and so its blooms, which are linear in it), developed once; show() fades it in.
  function onlyFrame() {
    if (!selMask || !ensureFilm() || !measured) return null;
    const key = `${filmKey}|${E}|${selVersion}`;
    if (onlyPhoto && onlyPhoto.key === key) return onlyPhoto;
    const { fl, FW, FH, gF, dev } = space;
    const sel = splatDay(prep, sort, gF, FW, FH, undefined, selMask);
    blurRGB(sel, FW, FH, dev.softSigma);
    const sg = blooms(sel, FW, FH, dev);
    const a = 1 - BEAT.keep;
    const mixIn = (base, top) => { const out = new Float32Array(base.length); for (let k = 0; k < out.length; k++) out[k] = base[k] + (top[k] - base[k]) * a; return out; };
    const light = {
      film: mixIn(film, sel), FW, FH, fl,
      b1: { ...glow.b1, img: mixIn(glow.b1.img, sg.b1.img) }, b2: { ...glow.b2, img: mixIn(glow.b2.img, sg.b2.img) },
    };
    const region = { x: fl.x, y: fl.y, w: fl.w, h: fl.h };
    const rgba = developRegion({ W, H, geo, region, light, E, dev });
    onlyPhoto = { key, region, canvas: paint(rgba, fl.w, fl.h) };
    return onlyPhoto;
  }

  function accumulate(list, count, t0, t1) {
    if (!prep) return;
    upTo = Math.max(upTo, Math.min(DAY, t1));
  }

  /** The whole day developed at once (when the film is out of date); the photograph shows up to tMax. */
  function exposeAll(tMax = DAY) {
    ensureFilm();
    upTo = Math.min(DAY, tMax);
  }

  // A frame of the sort: the same develop from a small film (its circle LO_RADIUS px), scaled up over the
  // sky; as GL's half-resolution film, its lines keep the light per canvas px and are no thinner than
  // LO_SIGMA. The full film is developed when the sort lands and fades in over it.
  let loFilm = null;
  function exposeLo() {
    if (!prep || !measured) return;
    const { fl } = space;
    const q = Math.min(fl.f, LO_RADIUS / geo.rOut); // small-film px per canvas px
    const lw = Math.max(1, Math.ceil(fl.w * q)), lh = Math.max(1, Math.ceil(fl.h * q));
    const gL = S.circle((geo.cx - fl.x) * q, (geo.cy - fl.y) * q, geo.rOut * q);
    const devL = S.developFor(gL), rel = q / fl.f;
    loFilm = splatDay(prep, sort, gL, lw, lh, loFilm && loFilm.length === lw * lh * 3 ? loFilm : undefined);
    if (rel !== 1) for (let k = 0; k < loFilm.length; k++) loFilm[k] *= rel;
    const want = Math.max(LO_SIGMA, lineSigma(space.dev) * rel);
    blurRGB(loFilm, lw, lh, Math.sqrt(Math.max(0, want * want - 1 / 6)));
    const g = blooms(loFilm, lw, lh, devL);
    const at = { x: fl.x * q, y: fl.y * q, w: lw, h: lh, f: 1 };
    const rgba = developRegion({ W: W * q, H: H * q, geo: S.circle(geo.cx * q, geo.cy * q, geo.rOut * q), region: at, light: { film: loFilm, FW: lw, FH: lh, fl: at, b1: g.b1, b2: g.b2 }, E, dev: { ...space.dev, grain: 0 } });
    lo = paint(rgba, lw, lh, lo);
    loOn = true;
  }

  // The sort's frame over the film's rectangle, at alpha times the current alpha.
  function drawLo(alpha) {
    const { x, y, w, h } = space.fl, prev = ctx.globalAlpha;
    ctx.globalAlpha = prev * alpha;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(lo, x, y, w, h);
    ctx.globalAlpha = prev;
  }

  function measure() {
    if (!ensureFilm()) return E;
    E = filmExposure(film, space.FW, space.FH, space.dev);
    measured = true;
    forget();
    photo(1);
    return E;
  }

  function heads(list, count, t, { gain = 1, dpr = dprNow } = {}) { headList = list; headCount = count; headT = t; headGain = gain; dprNow = dpr || dprNow; }

  function highlight(i, { white = true } = {}) {
    hl = prep && i >= 0 && i < prep.n && prep.t1[i] >= 0 ? i : -1;
    hlWhite = white;
    hlSort = sort;
  }

  function drawHeads(open = 1) {
    const size = HEADS.halo * 6 * dprNow;
    if (!headLayer || headLayer.width !== W || headLayer.height !== H) headLayer = make(W, H);
    const hc = headLayer.getContext('2d');
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const drawn = [];
    for (let j = 0; j < headCount; j++) {
      const i = headList[j];
      const stop = prep.t1[i];
      if (headT < prep.born[i] || headT > stop + HEADS.outMinutes) continue;
      const t = Math.min(headT, stop);
      let I = Math.min(HEADS.cap, brightness(prep, i, t)) + HEADS.flare * Math.exp(-(headT - prep.born[i]) / HEADS.flareMinutes);
      if (headT > stop) { const u = Math.min(1, (headT - stop) / HEADS.outMinutes); I *= 1 - u * u * (3 - 2 * u); }
      const q = Math.min(HEAD_LEVELS - 1, Math.round((I / HEAD_MAX) * HEAD_LEVELS) - 1);
      if (q < 0) continue;
      const r = rad(i), th = (t / DAY) * TAU;
      const x = geo.cx + r * Math.sin(th) - size / 2, y = geo.cy - r * Math.cos(th) - size / 2;
      drawn.push(sprites[colIdx(i, t)][q], x, y);
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
    }
    if (!drawn.length) return;
    const bx = Math.max(0, Math.floor(x0)), by = Math.max(0, Math.floor(y0));
    const bw = Math.min(W, Math.ceil(x1 + size)) - bx, bh = Math.min(H, Math.ceil(y1 + size)) - by;
    if (bw <= 0 || bh <= 0) return;
    hc.globalCompositeOperation = 'source-over';
    hc.globalAlpha = 1;
    hc.fillStyle = '#000';
    hc.fillRect(bx, by, bw, bh);
    hc.globalCompositeOperation = 'lighten';
    for (let k = 0; k < drawn.length; k += 3) hc.drawImage(drawn[k], drawn[k + 1], drawn[k + 2], size, size);
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = Math.min(1, headGain) * Math.min(1, Math.max(0, open));
    ctx.drawImage(headLayer, bx, by, bw, bh, bx, by, bw, bh);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /**
   * Develop to the screen; the options are gl.js show()'s: dim (share of the perceived brightness kept),
   * open (the shutter), heads, lo (the sort's quick frame, fading into the developed one), ring and echo
   * (the token view's head and ring; by default when dim < 1), only (the landing beat, 0..1).
   */
  function show({ dim = 1, open = 1, heads: withHeads = true, lo: loK = 0, ring = dim < 1, echo = 1, only = 0 } = {}) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    if (open < 1) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = Math.max(0, open); }
    const bg = skyFrame();
    if (loK >= 1 && loOn && lo) { ctx.drawImage(bg, 0, 0); drawLo(1); } else {
      ctx.drawImage(bg, 0, 0);
      const p = prep && measured && upTo > 0 ? photo(dim) : null;
      if (p) {
        const { x, y, w, h } = p.region;
        if (upTo < DAY) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(geo.cx, geo.cy);
          ctx.arc(geo.cx, geo.cy, Math.hypot(W, H), -Math.PI / 2, -Math.PI / 2 + (upTo / DAY) * TAU);
          ctx.closePath();
          ctx.clip();
          ctx.drawImage(p.canvas, x, y);
          ctx.restore();
        } else ctx.drawImage(p.canvas, x, y);
        // The landing beat: the photograph with only the selection lit, faded in over the whole one.
        const op = only > 0 && upTo >= DAY ? onlyFrame() : null;
        if (op) {
          const prev = ctx.globalAlpha;
          ctx.globalAlpha = prev * Math.min(1, only);
          ctx.drawImage(op.canvas, op.region.x, op.region.y);
          ctx.globalAlpha = prev;
        }
        if (hl >= 0) {
          const patch = patchFor(p, ring);
          if (patch) ctx.drawImage(patch.canvas, patch.x, patch.y);
        }
      }
      if (loK > 0 && loOn && lo) drawLo(Math.min(1, loK));
    }
    ctx.globalAlpha = 1;
    if (withHeads && headGain > 0 && headList && prep) drawHeads(open);
    const fade = fadeSpan(fadeFrom);
    if (fade) {
      const g = ctx.createLinearGradient(0, H * fade[0], 0, H);
      g.addColorStop(0, `${page}00`);
      g.addColorStop(1, page);
      ctx.fillStyle = g;
      ctx.fillRect(0, H * fade[0], W, H * (1 - fade[0]));
    }
    if (hl >= 0 && ring) {
      const h = headAt(prep, geo, hl, hlSort);
      if (h) {
        const m = focusMarks(dprNow, 1, echo), c = hexRgb(m.ringRgb);
        ctx.lineWidth = m.ringWidth;
        for (const [rr, al] of [[m.ring, m.ringAlpha], [m.echoRadius, m.echoAlpha]]) {
          if (!(al > 0)) continue;
          ctx.strokeStyle = `rgba(${c[0]},${c[1]},${c[2]},${al.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(h.x, h.y, rr, 0, TAU);
          ctx.stroke();
        }
      }
    }
  }

  return {
    kind: '2d',
    canvas,
    resize,
    setGeometry,
    setPage(lin) { page = srgbHex(lin); },
    setFade(f) { fadeFrom = Number.isFinite(f) ? f : 1.1; },
    setDay(p) { prep = p; version++; film = null; glow = null; lo = null; loOn = false; hl = -1; selMask = null; forget(); },
    clearFilm() { upTo = 0; },
    setSort(s) { sort = Math.min(1, Math.max(0, s)); },
    accumulate, exposeAll, exposeLo, measure, heads, highlight, select, show,
    dispose() { film = null; glow = null; sky = null; lo = null; selMask = null; forget(); },
    get exposure() { return E; },
    set exposure(v) { E = v; measured = true; forget(); },
    get size() { return [W, H, space.fl.x, space.fl.y, space.fl.w, space.fl.h, space.fl.f]; },
    get film() { return { ...space.fl }; },
    lost: () => false,
  };
}
