// Long Exposure: every visual constant and mapping, in one place.
// Imported by the server renderer (src/render/*) and by the browser (public/*.js).
// Pure ESM: no DOM, no Node APIs, no side effects. Change the look here and nowhere else.
//
// Exports
//
// Colour
//   HEX                          sRGB hex: pump, launchpad, moved (pump.fun token after its move to PumpSwap),
//                                direct, skyTop, skyBottom, ink (text), inkSoft
//   LINEAR                       the same colours as linear light [r, g, b], 0..1
//   srgbToLinear(c8)             one 0..255 sRGB channel -> linear 0..1
//   linearToSrgb(v)              linear 0..1 -> sRGB 0..1
//   hexToLinear('#rrggbb')       -> [r, g, b] linear
//   VENUE_NAMES, venueName(id)   display names of Coingecko dex ids ('pump-fun' -> 'pump.fun')
//   GROUPS                       ['pump', 'launchpad', 'direct'], the model's group order
//   groupColour(group, after)    linear [r, g, b] of a trail; group is the model's index (0, 1, 2) or name;
//                                after = the point is at or after the token's graduation (pump only)
//   groupHex(group, after)       the same as hex
//   KEY                          colour key entries [{ id, hex, label }] in reading order
//
// Time and geometry (angles in radians, 0 at the top, clockwise, one turn a day)
//   TENTHS_PER_DAY = 14400       model times are tenths of a minute from 00:00 UTC
//   angleOf(tenths)              -> radians
//   RIN_RATIO                    inner radius / outer radius
//   REF_ROUT                     outer radius the develop sigmas are given at (the poster's)
//   circle(cx, cy, rOut)         -> { cx, cy, rOut, rIn, scale } (scale = rOut / REF_ROUT)
//   posterGeometry(W)            the poster circle: centre (W/2, 0.52W), outer radius 0.44W
//   sideGeometry(W, H)           the og and token images: the circle on the left, full height
//   fitGeometry(W, H, margin)    the largest circle that fits a canvas (the web view), margin as a share of the radius
//   pointAt(g, tenths, radius)   -> [x, y]
//   PLACE_MAX = 1000             the model's `sky` and `order` values run 0..PLACE_MAX
//   radiusOf(value, rIn, rOut)   -> px: rIn + (rOut - rIn) * value / 1000
//   fnv1a32(s), skyOf(mint)      the hash and the area-uniform sky place src/day.js stores in `sky`
//   tokenRadius(g, model, i, field = 'sky')   -> px for token i of a day model ('order': sorted view)
//
// Activity (a trail's brightness along its length)
//   ACTIVITY                     { binMinutes: 5, afterglowMinutes: 5, floor, gamma, rateCap, minSpanTenths }
//   activityCurve(act, minutes)  model act pairs [bin, count, ...] -> Float32Array, brightness per minute from birth
//   brightnessAt(curve, minute)  linear interpolation into a curve
//   trailSpan(model, i)          -> { t0, t1 } tenths the trail covers, or null when the token is not read
//
// Develop (film -> display)
//   DEVELOP                      blur sigmas (poster px), bloom weights, exposure percentile and target,
//                                highlight blend, vignette, sky mix, grain
//   developFor(g)                DEVELOP with sigmas scaled to a circle (pass a geometry from above)
//   supersampleFor(g)            1, 2 or 3: small circles (og, token) are exposed larger, then scaled down
//   luminance(r, g, b)           Rec. 709 luminance of linear light
//   toneMap(r, g, b, E, out)     luminance tone map that keeps hue, highlights blend to white; writes out[0..2]
//   skyAt(t, out)                sky colour (linear) at t = y / H; writes out[0..2]
//   vignetteAt(x, y, g, W)       multiplier 0..1 around the circle centre
//   GLSL                         the same tone map, sky and vignette as GLSL ES 3.00 source (for the WebGL view)
//
// Type and layout (server images; the web uses its own CSS)
//   FONTS                        { serif, sans }: family, files under assets/fonts, weight range
//   ATLAS_CHARS                  the characters each glyph atlas holds
//   TEXT                         named text styles: { font, weight, italic, size, tracking (em), caps, hex, alpha, line }
//   atlasKey(style)              file stem of a style's atlas in assets/atlas
//   SIZES                        { poster, og, token } canvas sizes
//   LAYOUT                       margins and positions of the three images
//   TOKEN_VIEW                   how a token image dims the day and lights the token
//   dimLight(share)              the display-linear factor that keeps `share` of the perceived brightness

// ---------------------------------------------------------------- colour

export const HEX = Object.freeze({
  pump: '#ff9f55',
  launchpad: '#ffd08a',
  moved: '#a9c8ff',
  direct: '#eef0ff',
  skyTop: '#05080f',
  skyBottom: '#0b1426',
  ink: '#f1efe8',
  inkSoft: '#e8ecfa',
});

export function srgbToLinear(c8) {
  const c = c8 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
}

export function hexToLinear(hex) {
  return [1, 3, 5].map((i) => srgbToLinear(parseInt(hex.slice(i, i + 2), 16)));
}

export const LINEAR = Object.freeze(Object.fromEntries(Object.entries(HEX).map(([k, v]) => [k, Object.freeze(hexToLinear(v))])));

export const GROUPS = Object.freeze(['pump', 'launchpad', 'direct']);

const groupName = (group) => (typeof group === 'number' ? GROUPS[group] : group);

export function groupHex(group, after = false) {
  const g = groupName(group);
  if (g === 'pump') return after ? HEX.moved : HEX.pump;
  if (g === 'launchpad') return HEX.launchpad;
  return HEX.direct;
}

export function groupColour(group, after = false) {
  const g = groupName(group);
  if (g === 'pump') return after ? LINEAR.moved : LINEAR.pump;
  if (g === 'launchpad') return LINEAR.launchpad;
  return LINEAR.direct;
}

// Display names of Coingecko dex ids (venues); an id not listed shows as itself.
export const VENUE_NAMES = Object.freeze({
  'pump-fun': 'pump.fun',
  pumpswap: 'PumpSwap',
  'meteora-dbc': 'Meteora DBC',
  'meteora-damm-v2': 'Meteora DAMM v2',
  'meteora-dlmm-pro': 'Meteora DLMM',
  meteora: 'Meteora',
  'raydium-launchlab': 'Raydium LaunchLab',
  raydium: 'Raydium',
  'raydium-clmm': 'Raydium CLMM',
  'raydium-cpmm': 'Raydium CPMM',
  'letsbonk-fun': 'letsbonk.fun',
  'bags-fm': 'Bags',
  stonkfun: 'stonk.fun',
  moonshot: 'Moonshot',
  moonit: 'Moonit',
  fluxbeam: 'FluxBeam',
  orca: 'Orca',
  hadron: 'Hadron',
  manifest: 'Manifest',
  deepswap: 'DeepSwap',
  'pancakeswap-v3-solana': 'PancakeSwap v3',
});

export const venueName = (id) => VENUE_NAMES[id] || String(id || '');

export const KEY = Object.freeze([
  { id: 'pump', hex: HEX.pump, label: 'pump.fun curve' },
  { id: 'moved', hex: HEX.moved, label: 'moved to PumpSwap' },
  { id: 'launchpad', hex: HEX.launchpad, label: 'other launchpads' },
  { id: 'direct', hex: HEX.direct, label: 'pool made directly' },
]);

// ---------------------------------------------------------------- time and geometry

export const TENTHS_PER_DAY = 14400;
export const MINUTES_PER_DAY = 1440;

export const angleOf = (tenths) => (2 * Math.PI * tenths) / TENTHS_PER_DAY;

export const RIN_RATIO = 0.05 / 0.44;
export const REF_ROUT = 0.44 * 2400;

export function circle(cx, cy, rOut) {
  return { cx, cy, rOut, rIn: rOut * RIN_RATIO, scale: rOut / REF_ROUT };
}

export const POSTER_CIRCLE = Object.freeze({ cx: 0.5, cy: 0.53, rOut: 0.42 });

export function posterGeometry(W = 2400) {
  return circle(W * POSTER_CIRCLE.cx, W * POSTER_CIRCLE.cy, W * POSTER_CIRCLE.rOut);
}

// The og and token images: the circle on the left, as tall as the image allows.
export const SIDE_CIRCLE = Object.freeze({ margin: 0.045, left: 0.045 });

export function sideGeometry(W = 1200, H = 630) {
  const rOut = Math.min((H / 2) * (1 - 2 * SIDE_CIRCLE.margin), (W / 2) * (1 - 2 * SIDE_CIRCLE.left));
  return circle(W * SIDE_CIRCLE.left + rOut, H / 2, rOut);
}

export function fitGeometry(W, H, margin = 0.06) {
  return circle(W / 2, H / 2, (Math.min(W, H) / 2) * (1 - margin));
}

export function pointAt(g, tenths, radius) {
  const a = angleOf(tenths);
  return [g.cx + radius * Math.sin(a), g.cy - radius * Math.cos(a)];
}

// Radius. The day model carries two places per token, integers 0..PLACE_MAX (SPEC change 1):
//   sky    a fixed place from a hash of the mint, area-uniform: the photograph (and every server image)
//   order  area-uniform rank by transactions (then Coingecko volume, then mint): the "Sort the sky" view
// Area-uniform: value = PLACE_MAX * sqrt(u) for u uniform in [0, 1), so trails are spread evenly over
// the ring's area, like stars. Radius = rIn + (rOut - rIn) * value / PLACE_MAX.
export const PLACE_MAX = 1000;

export const radiusOf = (value, rIn, rOut) => rIn + ((rOut - rIn) * value) / PLACE_MAX;

/** FNV-1a 32-bit over the string's char codes (the same hash src/day.js uses for `sky`). */
export function fnv1a32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h >>> 0;
}

/** A mint's place in the sky, 0..PLACE_MAX (what the model's `sky` holds). */
export const skyOf = (mint) => Math.round(PLACE_MAX * Math.sqrt(fnv1a32(String(mint)) / 2 ** 32));

/** Radius in px of token i at geometry g, from the model's `sky` (or `order`) array. */
export function tokenRadius(g, model, i, field = 'sky') {
  return radiusOf(model[field][i], g.rIn, g.rOut);
}

// ---------------------------------------------------------------- activity

export const ACTIVITY = Object.freeze({
  binMinutes: 5,
  afterglowMinutes: 5,
  // Tuned on the rebuilt 6 Dec day (40,764 tokens, SPEC 6, unread spans left at the floor): activity a
  // little steeper than linear keeps dark sky between trails, so launches and busy minutes read as bright
  // dashes and long quiet stretches recede to faint threads (the floor).
  floor: 0.1,
  gamma: 1.3, // brightness = floor + min(glow, rateCap) ^ gamma (0.5: the square root)
  rateCap: 45, // transactions a minute; busier minutes draw as bright as this
  minSpanTenths: 5, // a token that traded once still draws a short dash (half a minute)
});

// act: [bin, count, bin, count, ...], 5-minute bins counted from birth, empty bins left out.
// Each bin's count is spread evenly over its minutes; glow = max(rate, glow * exp(-1/5)) per minute;
// brightness = floor + min(glow, rateCap) ^ gamma. Index m is minute m after birth.
// A trail's light per px of arc is this brightness, so a busy minute draws a bright streak.
export function activityCurve(act, minutes) {
  const n = Math.max(2, Math.ceil(minutes) + 2);
  const out = new Float32Array(n);
  const bm = ACTIVITY.binMinutes;
  if (act) {
    for (let k = 0; k + 1 < act.length; k += 2) {
      const m0 = act[k] * bm;
      if (m0 >= n || m0 < 0) continue;
      const rate = act[k + 1] / bm;
      const m1 = Math.min(n, m0 + bm);
      for (let m = m0; m < m1; m++) out[m] += rate;
    }
  }
  const decay = Math.exp(-1 / ACTIVITY.afterglowMinutes);
  const { floor, gamma, rateCap } = ACTIVITY;
  let glow = 0;
  for (let m = 0; m < n; m++) {
    glow = Math.max(out[m], glow * decay);
    const g = glow < rateCap ? glow : rateCap;
    out[m] = floor + (gamma === 0.5 ? Math.sqrt(g) : g ** gamma);
  }
  return out;
}

export function brightnessAt(curve, minute) {
  if (!(minute > 0)) return curve[0];
  const i = Math.floor(minute);
  if (i >= curve.length - 1) return curve[curve.length - 1];
  const f = minute - i;
  return curve[i] + (curve[i + 1] - curve[i]) * f;
}

export function trailSpan(model, i) {
  const t0 = model.born[i], end = model.end[i];
  if (end == null || end < 0) return null;
  const t1 = Math.min(TENTHS_PER_DAY, Math.max(end, t0 + ACTIVITY.minSpanTenths));
  return { t0, t1 };
}

// ---------------------------------------------------------------- develop

export const DEVELOP = Object.freeze({
  // Gaussian sigmas in poster pixels (outer radius REF_ROUT); developFor() scales them.
  softSigma: 0.7,
  midSigma: 5,
  wideSigma: 28,
  bloomMid: 0.14,
  bloomWide: 0.05,
  // Exposure: E = target / (percentile of the soft image's lit pixels, mean of r, g, b).
  percentile: 0.999,
  exposureTarget: 2.0,
  // Local compression: where the wide blur's luminance B passes B0 (its localRefPercentile over lit
  // pixels), light is scaled by (B / B0)^(localCompress - 1); 0 turns it off. Dense places keep texture.
  localCompress: 0,
  localRefPercentile: 0.7,
  // Tone map: Y' = 1 - exp(-E * Y), hue kept; above highlightStart the colour blends toward white.
  highlightStart: 0.75,
  highlightMix: 0.6,
  // Vignette around the circle centre: 1 - strength * (d / (reach * W))^2.
  vignette: 0.35,
  vignetteReach: 0.75,
  // The sky gradient (skyTop at y = 0 to skyBottom at y = H) is added at this weight before the vignette.
  skyMix: 0.9,
  // Film grain, in 8-bit steps (one value for all three channels), plus +-0.5 dither per channel.
  grain: 2.2,
  minSigma: 0.35,
  // A circle smaller than this share of REF_ROUT is exposed at a whole multiple of its size (at most
  // maxSupersample) and scaled down after the tone map: the og and token images then look like the
  // poster seen smaller instead of a washed-out average of 40,000 overlapping trails.
  supersampleBelow: 0.5,
  maxSupersample: 3,
});

/** How many times its size a circle is exposed at before being scaled down (1 = as is). */
export function supersampleFor(g) {
  const s = g && g.scale ? g.scale : 1;
  if (s >= DEVELOP.supersampleBelow) return 1;
  return Math.min(DEVELOP.maxSupersample, Math.ceil(DEVELOP.supersampleBelow / s));
}

export function developFor(g) {
  const s = g && g.scale ? g.scale : 1;
  return {
    ...DEVELOP,
    softSigma: Math.max(DEVELOP.minSigma, DEVELOP.softSigma * Math.max(1, s)),
    midSigma: Math.max(DEVELOP.minSigma, DEVELOP.midSigma * s),
    wideSigma: Math.max(DEVELOP.minSigma, DEVELOP.wideSigma * s),
  };
}

export const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export function toneMap(r, g, b, E, out) {
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (!(Y > 0)) { out[0] = 0; out[1] = 0; out[2] = 0; return out; }
  const Ym = 1 - Math.exp(-E * Y);
  const k = Ym / Y;
  const hs = DEVELOP.highlightStart;
  const s = Math.min(1, Math.max(0, (Ym - hs) / (1 - hs))) * DEVELOP.highlightMix;
  const vr = r * k, vg = g * k, vb = b * k;
  out[0] = vr + (Ym - vr) * s;
  out[1] = vg + (Ym - vg) * s;
  out[2] = vb + (Ym - vb) * s;
  return out;
}

export function skyAt(t, out) {
  const a = LINEAR.skyTop, b = LINEAR.skyBottom, u = Math.min(1, Math.max(0, t));
  out[0] = a[0] + (b[0] - a[0]) * u;
  out[1] = a[1] + (b[1] - a[1]) * u;
  out[2] = a[2] + (b[2] - a[2]) * u;
  return out;
}

export function vignetteAt(x, y, g, W) {
  const d = Math.hypot(x - g.cx, y - g.cy) / (DEVELOP.vignetteReach * W);
  return Math.max(0, 1 - DEVELOP.vignette * d * d);
}

const f = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
const v3 = (c) => `vec3(${c.map((x) => x.toPrecision(7)).join(', ')})`;

export const GLSL = Object.freeze({
  // vec3 lxToneMap(vec3 lin, float E): display-linear colour.
  toneMap: `vec3 lxToneMap(vec3 lin, float E) {
  float Y = dot(lin, vec3(0.2126, 0.7152, 0.0722));
  if (Y <= 0.0) return vec3(0.0);
  float Ym = 1.0 - exp(-E * Y);
  vec3 v = lin * (Ym / Y);
  float s = clamp((Ym - ${f(DEVELOP.highlightStart)}) / ${f(1 - DEVELOP.highlightStart)}, 0.0, 1.0) * ${f(DEVELOP.highlightMix)};
  return v + (vec3(Ym) - v) * s;
}`,
  // vec3 lxSky(float t): linear sky at t = y / H (0 at the top).
  sky: `vec3 lxSky(float t) {
  return mix(${v3(LINEAR.skyTop)}, ${v3(LINEAR.skyBottom)}, clamp(t, 0.0, 1.0));
}`,
  // float lxVignette(vec2 p, vec2 centre, float W): p and centre in pixels.
  vignette: `float lxVignette(vec2 p, vec2 centre, float W) {
  float d = length(p - centre) / (${f(DEVELOP.vignetteReach)} * W);
  return max(0.0, 1.0 - ${f(DEVELOP.vignette)} * d * d);
}`,
  // vec3 lxToSrgb(vec3 v)
  toSrgb: `vec3 lxToSrgb(vec3 v) {
  v = clamp(v, 0.0, 1.0);
  return mix(v * 12.92, 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), v));
}`,
});

// ---------------------------------------------------------------- type and layout

export const FONTS = Object.freeze({
  serif: { family: 'Newsreader', weights: '200 800', normal: 'newsreader/Newsreader.ttf', italic: 'newsreader/Newsreader-Italic.ttf', license: 'newsreader/OFL.txt' },
  sans: { family: 'Hanken Grotesk', weights: '100 900', normal: 'hankengrotesk/HankenGrotesk.ttf', italic: 'hankengrotesk/HankenGrotesk-Italic.ttf', license: 'hankengrotesk/OFL.txt' },
});

// Printable ASCII plus the few marks the layouts use.
export const ATLAS_CHARS = (() => {
  let s = '';
  for (let c = 32; c < 127; c++) s += String.fromCharCode(c);
  return s + '·–—→°×’“”…';
})();

// line: line height as a multiple of size. alpha: opacity over the photograph.
export const TEXT = Object.freeze({
  // poster 2400 x 3000
  posterHead: { font: 'sans', weight: 600, size: 28, tracking: 0.3, caps: true, hex: HEX.inkSoft, alpha: 0.74 },
  posterHeadSoft: { font: 'sans', weight: 500, size: 28, tracking: 0.22, caps: true, hex: HEX.inkSoft, alpha: 0.56 },
  posterHour: { font: 'sans', weight: 500, size: 24, tracking: 0.14, hex: HEX.inkSoft, alpha: 0.5 },
  posterLabel: { font: 'sans', weight: 600, size: 24, tracking: 0.04, hex: HEX.inkSoft, alpha: 0.86 },
  posterLede: { font: 'serif', weight: 400, size: 92, tracking: -0.005, hex: HEX.ink, alpha: 1, line: 1.1 },
  posterSub: { font: 'serif', weight: 400, italic: true, size: 48, hex: HEX.ink, alpha: 0.8, line: 1.3 },
  posterKey: { font: 'sans', weight: 500, size: 24, tracking: 0.02, hex: HEX.inkSoft, alpha: 0.74 },
  posterHow: { font: 'sans', weight: 400, size: 28, hex: HEX.inkSoft, alpha: 0.62, line: 1.5 },
  posterCredit: { font: 'sans', weight: 500, size: 24, tracking: 0.06, hex: HEX.inkSoft, alpha: 0.56 },
  // og 1200 x 630 (read at 600 x 315 too)
  sideHead: { font: 'sans', weight: 600, size: 20, tracking: 0.28, caps: true, hex: HEX.inkSoft, alpha: 0.74 },
  sideHeadSoft: { font: 'sans', weight: 600, size: 20, tracking: 0.28, caps: true, hex: HEX.inkSoft, alpha: 0.5 },
  sideBig: { font: 'serif', weight: 400, size: 150, tracking: -0.01, hex: HEX.ink, alpha: 1 },
  sideLede: { font: 'serif', weight: 400, size: 38, hex: HEX.ink, alpha: 0.95, line: 1.18 },
  sideFinding: { font: 'serif', weight: 400, italic: true, size: 34, hex: HEX.ink, alpha: 0.8, line: 1.22 },
  sideCredit: { font: 'sans', weight: 500, size: 20, tracking: 0.04, hex: HEX.inkSoft, alpha: 0.6 },
  // token 1200 x 630
  tokenTicker: { font: 'serif', weight: 400, size: 104, tracking: -0.01, hex: HEX.ink, alpha: 1 },
  tokenTickerSmall: { font: 'serif', weight: 400, size: 64, tracking: -0.005, hex: HEX.ink, alpha: 1 },
  tokenName: { font: 'sans', weight: 400, size: 24, hex: HEX.inkSoft, alpha: 0.6, line: 1.35 },
  tokenFactLabel: { font: 'sans', weight: 600, size: 18, tracking: 0.2, caps: true, hex: HEX.inkSoft, alpha: 0.56 },
  tokenFactValue: { font: 'serif', weight: 400, size: 38, hex: HEX.ink, alpha: 0.95 },
  tokenFactValueSmall: { font: 'serif', weight: 400, size: 30, hex: HEX.ink, alpha: 0.95 },
  tokenMint: { font: 'sans', weight: 500, size: 20, tracking: 0.04, hex: HEX.inkSoft, alpha: 0.5 },
});

export function atlasKey(style) {
  return `${style.font}-${style.weight}${style.italic ? 'i' : ''}-${style.size}`;
}

export const SIZES = Object.freeze({
  poster: { W: 2400, H: 3000 },
  og: { W: 1200, H: 630 },
  token: { W: 1200, H: 630 },
});

export const LAYOUT = Object.freeze({
  poster: {
    margin: 160, // left and right
    headBaseline: 112,
    // The dial just outside the trails: ticks from tickIn to tickOut (tickMajor at 00, 06, 12, 18)
    // past the outer radius; hour and trail labels hourGap beyond the major ticks.
    tickIn: 16, tickOut: 30, tickMajor: 40, hourGap: 16,
    tickHex: HEX.inkSoft, tickAlpha: 0.26, tickMajorAlpha: 0.42,
    labelCount: 5, ringRadius: 9, leaderAlpha: 0.38,
    footGap: 96, // from the 12:00 label to the top of the finding
    split: 1480, gutter: 90, // right column start; space between the columns
    subGap: 92, // from the lede's last baseline to the sub line
    keyRow: 54, howGap: 70,
    creditBaseline: 2908,
    creditClear: 110, // the last sub line's baseline at least this far above the credit's
    swatchW: 44, swatchH: 4,
  },
  side: {
    column: 676, // left edge of the text column
    right: 1146,
    headBaseline: 86, headStep: 34,
    bigBaseline: 286, ledeGap: 58, findingGap: 64,
    tickerBaseline: 196, nameGap: 42, nameClear: 6,
    factsTop: 300, factRow: 92, factValueGap: 42, cellGap: 14,
    creditBaseline: 588,
  },
});

export const TOKEN_VIEW = Object.freeze({
  dim: 0.25, // the day keeps 25% of its perceived brightness (dimLight), on the web and in the token image
  width: 1.4, // blur sigma of the token's trail in the token image, px at the og scale
  // The head, where the trail ends: a small white core in a halo of the trail's colour (sigmas in px).
  headCore: 1.3, headCoreGain: 1.6,
  headHalo: 6, headHaloGain: 1.1,
  // A thin ring around the head, so a two-minute token (a dot) is found at a glance.
  ring: 12, ringWidth: 1.5, ringAlpha: 0.55, ringHex: HEX.inkSoft,
  // The token view (web and token image) lights every token on one scale, so a busy token is brighter than a quiet one:
  // at the trail's centre, exposure x light = perRate x brightness (ACTIVITY units, about transactions a
  // minute; rateCap burns near white). Quiet stretches keep a thinner line (floorWidth of the trail's
  // width) at floorLevel, display-linear, so the token's whole span shows.
  perRate: 0.1,
  floorLevel: 0.1,
  floorWidth: 0.6,
});

/**
 * The factor on display-linear light that keeps `share` of the photograph's perceived brightness
 * (sRGB is close to a 2.2 power): dimLight(0.25) leaves the day a quarter as bright to the eye.
 */
export function dimLight(share) {
  if (!(share < 1)) return 1;
  return share > 0 ? share ** 2.2 : 0;
}
