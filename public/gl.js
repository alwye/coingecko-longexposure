// The light engine in the browser: every trail accumulated into a half-float film (WebGL2),
// comet heads on the clock hand, bloom, and the develop from style.js (the server's tone map).
// The pure helpers at the top (prepareDay, Sweep, counters) are shared with canvas2d.js and tested in Node.
import * as S from './style.js';

export const DAY = S.MINUTES_PER_DAY; // minutes in a turn
const TAU = Math.PI * 2;

// Motion constants for the web view only (the photograph's constants live in style.js).
export const HEADS = Object.freeze({
  flare: 3.2, // extra head light at birth, in trail-brightness units
  flareMinutes: 8, // the flare's decay (minutes of the day)
  outMinutes: 2.5, // a head fades over this long after the token's last transaction
  core: 1.05, // core radius (sigma, CSS px)
  halo: 3.6, // halo radius (sigma, CSS px)
  haloWeight: 0.14,
  cap: 3.2, // a head's light from activity alone stops here (births still flare above it)
  gain: 0.45, // head light against the day's exposure
  tint: 0.5, // how much of the group colour a head keeps (the rest is white)
});

const PIECE = 30; // minutes per instance in whole-day renders
const LO_SIGMA = 0.7; // the thinnest line (px) in the half-resolution film

// ---------------------------------------------------------------- timing and layout (pure)

export const DEVELOP_SECONDS = 20; // the hand's turn, 00:00 to 24:00
export const SORT_SECONDS = 2.2; // sky to sorted, or back
const smooth01 = (x) => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); };

/**
 * The landing beat of a finished day: once the hand has landed, the full photograph holds, then every
 * trail but those of the tokens with a transaction in the hour after midnight dims to `keep` of its
 * light, stays so, and comes back. Seconds per step.
 */
export const BEAT = Object.freeze({ hold: 0.9, down: 0.7, stay: 1.8, up: 0.8, keep: 0.04 });

/** The beat k seconds in: only (0..1, how far the other trails have dimmed) and done. */
export function beatAt(k) {
  const B = BEAT, a = B.hold, b = a + B.down, c = b + B.stay, d = c + B.up;
  const only = k < a ? 0 : k < b ? smooth01((k - a) / B.down) : k < c ? 1 : k < d ? 1 - smooth01((k - c) / B.up) : 0;
  return { only, done: k >= d };
}

/** The tokens of a prepared day with a transaction in the hour after midnight (prep.past), as a list. */
export function pastList(prep) {
  const out = [];
  for (let i = 0; i < prep.n; i++) if (prep.past[i] && prep.t1[i] >= 0) out.push(i);
  return Uint32Array.from(out);
}

/** Minutes of the day per second, tau seconds into the develop, `left` minutes before the hand stops. */
export function handSpeed(tau, left) {
  return (DAY / DEVELOP_SECONDS) * (0.04 + 0.96 * smooth01(tau / 1.1)) * (0.28 + 0.72 * smooth01(left / 45));
}

/**
 * The circle on a stage of w x h CSS px: as large as the viewport allows, with room for the dial and counters.
 * header: the height of the page header over the stage (phones stack the circle under it).
 */
export function viewGeometry(w, h, header = 52) {
  if (w >= 720) {
    const top = 64, bottom = 104;
    const R = Math.max(150, Math.min((h - top - bottom) / 2, w / 2 - 40));
    return { cx: w / 2, cy: top + R, rOut: R, rIn: R * S.RIN_RATIO, phone: false };
  }
  const head = Math.max(92, header + 44), foot = 200;
  const R = Math.max(110, Math.min(w / 2 - 22, (h - head - foot) / 2));
  const slack = Math.max(0, h - head - foot - 2 * R);
  return { cx: w / 2, cy: head + slack * 0.3 + R, rOut: R, rIn: R * S.RIN_RATIO, phone: true };
}

// ---------------------------------------------------------------- pure data prep

// style.js radiusOf(value, rIn, rOut): a place 0..1000 -> px. Used as radiusOf(v, 0, 1) for a 0..1 unit.
const radiusOf = typeof S.radiusOf === 'function' ? S.radiusOf : (v, rIn, rOut) => rIn + ((rOut - rIn) * v) / 1000;
const unitOf = (v) => Math.min(1, Math.max(0, radiusOf(Number(v) || 0, 0, 1)));

/** Area-uniform rank places 0..1000 by transactions (ties by index), for a model without `order`. */
export function rankPlaces(tx) {
  const n = tx.length;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => (tx[a] || 0) - (tx[b] || 0) || a - b);
  const out = new Array(n);
  idx.forEach((i, rank) => { out[i] = n > 1 ? Math.round(1000 * Math.sqrt(rank / (n - 1))) : 0; });
  return out;
}

/**
 * Day model -> typed arrays the renderers use. Times in minutes from 00:00 UTC.
 * t1 is the end of the drawn trail (style.trailSpan: at least half a minute, capped at midnight), -1 when not read.
 * end is the newest transaction (capped at midnight), used for "trading now".
 * sky and order are each token's place 0..1 out from the inner radius (model.sky, model.order);
 * unit is the place in use (sky, order or a blend while the sky is being sorted; see setSortUnits).
 * curves holds each token's activity curve (style.activityCurve), minute 0 = birth.
 * past is 1 for a token with a transaction in the hour after midnight (model.past).
 */
export function prepareDay(model) {
  const n = model.n | 0;
  const born = new Float32Array(n), t1 = new Float32Array(n), end = new Float32Array(n);
  const sky = new Float32Array(n), order = new Float32Array(n), unit = new Float32Array(n);
  const group = new Uint8Array(n), grad = new Float32Array(n), tx = new Float64Array(n), past = new Uint8Array(n);
  const curveOff = new Int32Array(n), curveLen = new Int32Array(n);
  const map = (model.groups || S.GROUPS).map((g) => S.GROUPS.indexOf(g));
  const full = (a) => Array.isArray(a) && a.length === n;
  // A day written without places: a scatter from a hash of (day, index), area-uniform like the sky
  // (the mints that the sky hashes come later, with the names).
  const skyV = full(model.sky) ? model.sky : Array.from({ length: n }, (_, i) => S.skyOf(`${model.day}:${i}`));
  const orderV = full(model.order) ? model.order : rankPlaces(model.tx);
  let read = 0, total = 0;
  for (let i = 0; i < n; i++) {
    born[i] = model.born[i] / 10;
    const g = map[model.group[i]];
    group[i] = g >= 0 ? g : 2;
    grad[i] = group[i] === 0 && model.grad && model.grad[i] >= 0 ? model.grad[i] / 10 : -1;
    tx[i] = model.tx[i] || 0;
    past[i] = model.past && (model.past[i] === 1 || model.past[i] === true) ? 1 : 0;
    sky[i] = unitOf(skyV[i]);
    order[i] = unitOf(orderV[i]);
    const span = S.trailSpan(model, i);
    if (!span) { t1[i] = -1; end[i] = -1; continue; }
    read++;
    t1[i] = span.t1 / 10;
    end[i] = Math.min(S.TENTHS_PER_DAY, model.end[i]) / 10;
    const act = model.act && model.act[i];
    if (act && act.length) {
      const len = Math.max(2, Math.ceil((span.t1 - model.born[i]) / 10) + 2);
      curveOff[i] = total; curveLen[i] = len; total += len;
    }
  }
  unit.set(sky);
  const curves = new Float32Array(Math.max(1, total));
  for (let i = 0; i < n; i++) {
    if (!curveLen[i]) continue;
    const span = S.trailSpan(model, i);
    const c = S.activityCurve(model.act[i], (span.t1 - model.born[i]) / 10);
    curves.set(c.length > curveLen[i] ? c.subarray(0, curveLen[i]) : c, curveOff[i]);
  }
  // A token with no activity bins still has its floor brightness: a constant curve.
  const floor = S.activityCurve([], 0)[0];
  return { n, read, born, t1, end, sky, order, unit, group, grad, tx, past, curveOff, curveLen, curves, floor };
}

/** Put every token at its sky place (s = 0), its sorted place (s = 1) or in between. */
export function setSortUnits(prep, s) {
  const { sky, order, unit } = prep;
  for (let i = 0; i < prep.n; i++) unit[i] = sky[i] + (order[i] - sky[i]) * s;
  return prep;
}

/** The sort's easing: slow out of one arrangement, slow into the other. */
export function sortEase(k) {
  k = k < 0 ? 0 : k > 1 ? 1 : k;
  return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
}

/** Brightness of token i at minute m of the day (style.brightnessAt over its curve). */
export function brightness(prep, i, m) {
  const len = prep.curveLen[i];
  if (!len) return prep.floor;
  const x = m - prep.born[i], o = prep.curveOff[i], c = prep.curves;
  if (!(x > 0)) return c[o];
  const k = Math.floor(x);
  if (k >= len - 1) return c[o + len - 1];
  return c[o + k] + (c[o + k + 1] - c[o + k]) * (x - k);
}

/** The q-quantile of token i's brightness over its life (its curve); the floor when it has none. */
export function trailPercentile(prep, i, q) {
  const len = prep.curveLen[i];
  if (!len) return prep.floor;
  const o = prep.curveOff[i];
  const v = Float32Array.from(prep.curves.subarray(o, o + len)).sort();
  return Math.max(prep.floor, v[Math.min(len - 1, Math.floor(q * (len - 1)))]);
}

/** Colour of token i at minute m, linear light. */
export function colourAt(prep, i, m) {
  const g = prep.group[i];
  return S.groupColour(g, g === 0 && prep.grad[i] >= 0 && m >= prep.grad[i]);
}

/**
 * The trails alive in a window: born at or before t1 and drawn until at least t0
 * (plus the heads' fade). Tokens are sorted by birth, so births join from a cursor.
 */
export class Sweep {
  constructor(prep, tail = HEADS.outMinutes) {
    this.p = prep;
    this.tail = tail;
    this.list = new Uint32Array(Math.max(1, prep.n));
    this.reset();
  }
  reset() { this.next = 0; this.count = 0; }
  advance(t0, t1) {
    const { born, t1: stop, n } = this.p, L = this.list, tail = this.tail;
    let w = 0;
    for (let k = 0; k < this.count; k++) { const i = L[k]; if (stop[i] + tail >= t0) L[w++] = i; }
    this.count = w;
    while (this.next < n && born[this.next] <= t1) {
      const i = this.next++;
      if (stop[i] >= 0 && stop[i] + tail >= t0) L[this.count++] = i;
    }
    return this.count;
  }
}

/**
 * Counters for the develop: tokens born so far (all births, read or not) and tokens yet to go quiet
 * (read tokens with birth <= t <= newest transaction, `end`), indexed by tenths of a minute.
 */
export function counters(prep) {
  const T = S.TENTHS_PER_DAY;
  const diff = new Int32Array(T + 2);
  for (let i = 0; i < prep.n; i++) {
    if (prep.end[i] < 0) continue;
    const a = Math.max(0, Math.round(prep.born[i] * 10)), b = Math.min(T, Math.round(prep.end[i] * 10));
    if (b < a) continue;
    diff[a]++; diff[b + 1]--;
  }
  const alive = new Int32Array(T + 1);
  let c = 0;
  for (let t = 0; t <= T; t++) { c += diff[t]; alive[t] = c; }
  const born = prep.born;
  return {
    alive,
    bornBy(m) { // tokens born at or before minute m
      let lo = 0, hi = prep.n;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (born[mid] <= m) lo = mid + 1; else hi = mid; }
      return lo;
    },
    aliveAt(m) { return alive[Math.max(0, Math.min(T, Math.floor(m * 10)))]; },
  };
}

/** Linear-sampling Gaussian taps for a separable blur: weights and offsets (in texels), first tap at 0. */
export function gaussTaps(sigma, maxTaps = 16) {
  const s = Math.max(0.01, sigma);
  let r = Math.ceil(s * 3);
  r = Math.min(r, 2 * maxTaps - 2);
  const w = [];
  let sum = 0;
  for (let i = 0; i <= r; i++) { const v = Math.exp((-0.5 * i * i) / (s * s)); w.push(v); sum += i ? 2 * v : v; }
  for (let i = 0; i <= r; i++) w[i] /= sum;
  const W = [w[0]], O = [0];
  for (let i = 1; i <= r; i += 2) {
    const a = w[i], b = i + 1 <= r ? w[i + 1] : 0, t = a + b;
    W.push(t); O.push(t > 0 ? (i * a + (i + 1) * b) / t : i);
  }
  return { W, O };
}

// ---------------------------------------------------------------- the token view (pure, both renderers)

const SQRT_TAU = Math.sqrt(TAU);

/**
 * Where token i's head is: the end of its trail (its newest transaction, or midnight), in the units of
 * geometry g ({ cx, cy, rIn, rOut }: CSS px with app.geo, canvas px with the renderer's). sort: the
 * arrangement (0 sky, 1 sorted); by default the token's current place (prep.unit). Null when not read.
 */
export function headAt(prep, g, i, sort = null) {
  if (!prep || !(i >= 0 && i < prep.n) || !(prep.t1[i] >= 0)) return null;
  const u = sort == null ? prep.unit[i] : prep.sky[i] + (prep.order[i] - prep.sky[i]) * sort;
  const r = g.rIn + (g.rOut - g.rIn) * u, a = (prep.t1[i] / DAY) * TAU;
  return { x: g.cx + r * Math.sin(a), y: g.cy - r * Math.cos(a), r, t: prep.t1[i] };
}

/** The colour a highlighted trail is drawn in (group colour, mostly white), linear. */
export function lightColour(group, after, white = true) {
  const c = S.groupColour(group, after);
  return white ? c.map((v) => v + (1 - v) * 0.55) : [...c];
}

/**
 * One scale for every token's light (TOKEN_VIEW), never the token's own percentile: for a trail drawn
 * as a line of sigma `width` px, the exposure E puts E x light at the line's centre at perRate x
 * brightness, and the thin floor line (sigma floorWidth, floorLight per px of arc in colour col) at
 * floorLevel after the tone map 1 - exp(-E Y).
 */
export function tokenLight(width, col = lightColour(0, false)) {
  const V = S.TOKEN_VIEW;
  const E = V.perRate * width * SQRT_TAU;
  const floorWidth = Math.max(0.5, V.floorWidth * width);
  const Y = S.luminance(col[0], col[1], col[2]);
  const floorLight = (-Math.log(1 - V.floorLevel) * floorWidth * SQRT_TAU) / (E * Y);
  return { E, floorWidth, floorLight };
}

/**
 * The head and ring of the token view, in px of a canvas with `dpr` px per CSS px: head spots (core
 * white, halo in the trail's colour) with their light at the centre for exposure E, and the ring.
 * echo (0..1): an expanding copy of the ring that fades out (an animation's progress); 1 or more: none.
 */
export function focusMarks(dpr, E, echo = 1) {
  const V = S.TOKEN_VIEW;
  const ring = V.ring * dpr, k = echo < 1 ? Math.max(0, echo) : 1;
  return {
    core: V.headCore * dpr, halo: V.headHalo * dpr,
    coreLight: V.headCoreGain / E, haloLight: V.headHaloGain / E,
    ring, ringWidth: V.ringWidth * dpr, ringAlpha: V.ringAlpha, ringRgb: V.ringHex,
    echoRadius: ring * (1 + 2.2 * k), echoAlpha: k < 1 ? V.ringAlpha * (1 - k) * (1 - k) : 0,
  };
}

/** The page fade: none (null) unless it starts above the bottom; else [from, 1] as shares of the height. */
export function fadeSpan(from) {
  return Number.isFinite(from) && from < 1 ? [Math.max(0, from), 1] : null;
}

// ---------------------------------------------------------------- WebGL2

const VS_QUAD = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
const float TAU = 6.283185307179586;
uniform sampler2D u_tok;
uniform sampler2D u_curve;
uniform int u_shift; // both data textures are 2^u_shift texels wide
uniform float u_floor;
vec4 texAt(sampler2D s, int k) { return texelFetch(s, ivec2(k & ((1 << u_shift) - 1), k >> u_shift), 0); }
// Token i: A = (born, t1, sky place, group), B = (grad, curve offset, curve length, sorted place).
vec4 tokA(int i) { return texAt(u_tok, 2 * i); }
vec4 tokB(int i) { return texAt(u_tok, 2 * i + 1); }
float curveAt(int k) { return texAt(u_curve, k).r; }
// Brightness at minute m of the day (style.brightnessAt), born in minutes.
float bright(vec4 B, float born, float m) {
  int len = int(B.z + 0.5);
  if (len <= 0) return u_floor;
  int off = int(B.y + 0.5);
  float x = m - born;
  if (x <= 0.0) return curveAt(off);
  int k = int(floor(x));
  if (k >= len - 1) return curveAt(off + len - 1);
  return mix(curveAt(off + k), curveAt(off + k + 1), x - float(k));
}
`;

// One arc piece per instance: token a_piece.x, minutes [a_piece.y, a_piece.z), clipped to the trail and u_clip.
// The quad is laid along the piece's chord; v_p is the fragment in the piece's own frame (x along the
// tangent at the middle angle, y out along the radius), so the fragment needs no atan.
const VS_ARC = `${HEAD}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec3 a_piece;
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_rIn;
uniform float u_rOut;
uniform float u_sigma;
uniform vec2 u_clip;
uniform int u_only;
uniform float u_sort;
flat out vec4 v_a; // born, t1, radius px, group
flat out vec4 v_b; // grad, curve offset, curve length, -
flat out vec3 v_w; // window m0, m1 (minutes), middle minute
flat out vec4 v_d; // the window's edges as directions from the centre (y down): m0 in xy, m1 in zw
out vec2 v_p;
void main() {
  int i = int(a_piece.x + 0.5);
  vec4 A = tokA(i), B = tokB(i);
  float m0 = max(max(a_piece.y, A.x), u_clip.x);
  float m1 = min(min(a_piece.z, A.y), u_clip.y);
  v_a = A; v_b = B; v_w = vec3(m0, m1, 0.5 * (m0 + m1)); v_p = vec2(0.0);
  float e0 = m0 * TAU / 1440.0, e1 = m1 * TAU / 1440.0;
  v_d = vec4(sin(e0), -cos(e0), sin(e1), -cos(e1));
  if (A.y < 0.0 || m1 <= m0 || (u_only >= 0 && i != u_only)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float r = u_rIn + (u_rOut - u_rIn) * mix(A.z, B.w, u_sort);
  v_a.z = r;
  float am = v_w.z * TAU / 1440.0, ah = 0.5 * (m1 - m0) * TAU / 1440.0;
  vec2 rad = vec2(sin(am), -cos(am));
  vec2 tg = vec2(cos(am), sin(am));
  float pad = 3.0 * u_sigma + 1.0;
  float halfLen = (r + pad) * sin(ah) + pad;
  float rr = a_corner.y < 0.0 ? r * cos(ah) - pad : r + pad;
  v_p = vec2(a_corner.x * halfLen, rr);
  vec2 p = u_center + rad * rr + tg * v_p.x;
  gl_Position = vec4(p.x / u_res.x * 2.0 - 1.0, 1.0 - p.y / u_res.y * 2.0, 0.0, 1.0);
}`;

const FS_ARC = `${HEAD}
flat in vec4 v_a;
flat in vec4 v_b;
flat in vec3 v_w;
flat in vec4 v_d;
in vec2 v_p;
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_sigma;
uniform float u_gain;
uniform vec3 u_col[4];
uniform int u_white;
uniform float u_flat; // > 0: draw at this brightness instead of the activity
out vec4 o;
void main() {
  // Which piece a pixel belongs to is decided on the pixel itself, against the window's edges, and a
  // shared edge is the same numbers in both pieces: each pixel is lit by exactly one of them (no seam
  // where a pixel centre falls on the edge, as on the diagonals).
  vec2 q = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y) - u_center;
  if (v_d.x * q.y - v_d.y * q.x < 0.0 || v_d.z * q.y - v_d.w * q.x >= 0.0) discard;
  // A piece spans a few degrees at most, so a short series for the angle off its middle is exact to far
  // under a pixel (the error is t^7 / 7).
  float t = v_p.x / v_p.y, t2 = t * t;
  float m = clamp(v_w.z + t * (1.0 - t2 * (0.33333333 - 0.2 * t2)) * (1440.0 / TAU), v_w.x, v_w.y);
  float dr = length(v_p) - v_a.z;
  float g = exp(-0.5 * dr * dr / (u_sigma * u_sigma)) / (u_sigma * 2.5066283);
  float ppm = v_a.z * TAU / 1440.0;
  float ramp = clamp((m - v_a.x) * ppm, 0.0, 1.0) * clamp((v_a.y - m) * ppm, 0.0, 1.0);
  float b = u_flat > 0.0 ? u_flat : bright(v_b, v_a.x, m);
  int grp = int(v_a.w + 0.5);
  vec3 col = u_col[grp];
  if (grp == 0 && v_b.x >= 0.0 && m >= v_b.x) col = u_col[3];
  if (u_white == 1) col = mix(col, vec3(1.0), 0.55);
  o = vec4(col * (b * g * ramp * u_gain), 1.0);
}`;

// Comet heads: one soft sprite per live token at the hand's angle.
const VS_HEAD = `${HEAD}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec3 a_piece;
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_rIn;
uniform float u_rOut;
uniform float u_sort;
uniform float u_t;
uniform float u_size;
uniform float u_flare;
uniform float u_flareMin;
uniform float u_outMin;
uniform float u_tint;
uniform float u_cap;
uniform vec3 u_col[4];
out vec2 v_q;
flat out vec3 v_c;
void main() {
  int i = int(a_piece.x + 0.5);
  vec4 A = tokA(i), B = tokB(i);
  float born = A.x, stop = A.y;
  if (stop < 0.0 || u_t < born || u_t > stop + u_outMin) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); v_q = vec2(0.0); v_c = vec3(0.0); return; }
  float tt = min(u_t, stop);
  float b = min(bright(B, born, tt), u_cap);
  float I = b + u_flare * exp(-(u_t - born) / u_flareMin);
  I *= 1.0 - smoothstep(0.0, u_outMin, u_t - stop);
  int grp = int(A.w + 0.5);
  vec3 col = u_col[grp];
  if (grp == 0 && B.x >= 0.0 && tt >= B.x) col = u_col[3];
  v_c = mix(vec3(1.0), col, u_tint) * I;
  float r = u_rIn + (u_rOut - u_rIn) * mix(A.z, B.w, u_sort);
  float th = tt * TAU / 1440.0;
  vec2 p = u_center + r * vec2(sin(th), -cos(th));
  v_q = a_corner * u_size;
  p += v_q;
  gl_Position = vec4(p.x / u_res.x * 2.0 - 1.0, 1.0 - p.y / u_res.y * 2.0, 0.0, 1.0);
}`;

const FS_HEAD = `#version 300 es
precision highp float;
in vec2 v_q;
flat in vec3 v_c;
uniform float u_core;
uniform float u_halo;
uniform float u_haloW;
out vec4 o;
void main() {
  float d2 = dot(v_q, v_q);
  float v = exp(-0.5 * d2 / (u_core * u_core)) + u_haloW * exp(-0.5 * d2 / (u_halo * u_halo));
  o = vec4(v_c * v, 1.0);
}`;

// Film + heads into the first bloom level (film space, half size): each output texel is the mean of a 2x2
// film block (one bilinear tap at its corner); the heads live in canvas space and are sampled where the
// block falls on the canvas.
const FS_DOWN2 = `#version 300 es
precision highp float;
uniform sampler2D u_a; // film
uniform sampler2D u_b; // heads, canvas space
uniform sampler2D u_sel; // the selected tokens' film (the landing beat)
uniform float u_selA; // > 0: the film moves this far toward the selection alone
uniform float u_bk;
uniform vec2 u_px; // 1 / film size
uniform vec4 u_rect; // the film's rectangle on the canvas: x, y (bottom-up), w, h in canvas px
uniform float u_f; // film px per canvas px
uniform vec2 u_canvas;
out vec4 o;
void main() {
  vec2 c = gl_FragCoord.xy * 2.0;
  vec3 s = texture(u_a, c * u_px).rgb;
  if (u_selA > 0.0) s = mix(s, texture(u_sel, c * u_px).rgb, u_selA);
  if (u_bk > 0.0) s += u_bk * texture(u_b, (u_rect.xy + c / u_f) / u_canvas).rgb;
  o = vec4(s, 1.0);
}`;

const FS_DOWN = `#version 300 es
precision highp float;
uniform sampler2D u_a;
uniform vec2 u_px; // 1 / source size
uniform float u_f; // source pixels per target pixel
out vec4 o;
void main() {
  vec2 c = gl_FragCoord.xy * u_f;
  vec2 h = vec2(0.25 * u_f);
  vec3 s = texture(u_a, (c + vec2(-h.x, -h.y)) * u_px).rgb + texture(u_a, (c + vec2(h.x, -h.y)) * u_px).rgb
         + texture(u_a, (c + vec2(-h.x, h.y)) * u_px).rgb + texture(u_a, (c + vec2(h.x, h.y)) * u_px).rgb;
  o = vec4(s * 0.25, 1.0);
}`;

const FS_BLUR = `#version 300 es
precision highp float;
uniform sampler2D u_a;
uniform vec2 u_dir; // texel step, in uv
uniform float u_w[16];
uniform float u_o[16];
uniform int u_n;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / vec2(textureSize(u_a, 0));
  vec3 s = texture(u_a, uv).rgb * u_w[0];
  for (int k = 1; k < 16; k++) {
    if (k >= u_n) break;
    vec2 d = u_dir * u_o[k];
    s += (texture(u_a, uv + d).rgb + texture(u_a, uv - d).rgb) * u_w[k];
  }
  o = vec4(s, 1.0);
}`;

// Every 4th pixel of the film, for the exposure percentile.
const FS_PICK = `#version 300 es
precision highp float;
uniform sampler2D u_a;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * 4 + ivec2(1, 2);
  ivec2 sz = textureSize(u_a, 0) - 1;
  o = texelFetch(u_a, min(p, sz), 0);
}`;

// The develop, per canvas pixel: each of the f x f film texels under it is tone-mapped with the bloom and
// heads added, then they are averaged (a small circle exposed larger and scaled down, as the server does).
const FS_SHOW = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_film;
uniform sampler2D u_head;
uniform sampler2D u_b1;
uniform sampler2D u_b2;
uniform sampler2D u_hl;
uniform sampler2D u_lo;
uniform sampler2D u_sel;
uniform float u_selA;
uniform float u_loK;
uniform vec4 u_rect; // the film's rectangle on the canvas: x, y (bottom-up), w, h in canvas px
uniform int u_f; // film px per canvas px
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_W;
uniform float u_E;
uniform float u_hk;
uniform float u_w1;
uniform float u_w2;
uniform float u_dim;
uniform float u_hlOn;
uniform float u_hlE;
uniform float u_sky;
uniform float u_open;
uniform float u_grain;
uniform vec3 u_page;
uniform float u_fade; // the bottom fades into the page from this share of the height; 1 or more: no fade
uniform vec4 u_spot; // the focused token's head: x, y (canvas px, y down), core and halo sigma; z = 0: none
uniform vec3 u_spotC; // the halo's colour (linear)
uniform vec2 u_spotE; // light of the core and of the halo at their centres
uniform vec4 u_ring; // the ring around the head: x, y, radius, width (px); z = 0: none
uniform vec4 u_ringC; // its colour (sRGB 0..1) and alpha
uniform vec2 u_echo; // an expanding copy of the ring: radius, alpha
out vec4 o;
${S.GLSL.toneMap}
${S.GLSL.sky}
${S.GLSL.vignette}
${S.GLSL.toSrgb}
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec3 add = u_hk * texelFetch(u_head, ip, 0).rgb;
  vec2 rel = gl_FragCoord.xy - u_rect.xy;
  vec2 uv = rel / u_rect.zw;
  vec3 v;
  if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x < 1.0 && uv.y < 1.0) {
    add += u_w1 * texture(u_b1, uv).rgb + u_w2 * texture(u_b2, uv).rgb;
    vec3 lo = u_loK > 0.0 ? lxToneMap(texture(u_lo, uv).rgb + add, u_E) : vec3(0.0);
    if (u_loK >= 1.0) {
      v = lo;
    } else {
      ivec2 base = ivec2(floor(rel)) * u_f;
      vec3 s = vec3(0.0);
      for (int b = 0; b < 3; b++) {
        if (b >= u_f) break;
        for (int a = 0; a < 3; a++) {
          if (a >= u_f) break;
          vec3 fv = texelFetch(u_film, base + ivec2(a, b), 0).rgb;
          if (u_selA > 0.0) fv = mix(fv, texelFetch(u_sel, base + ivec2(a, b), 0).rgb, u_selA);
          s += lxToneMap(fv + add, u_E);
        }
      }
      v = mix(s / float(u_f * u_f), lo, u_loK);
    }
  } else {
    v = lxToneMap(add, u_E);
  }
  v *= u_dim;
  float y = u_res.y - gl_FragCoord.y;
  vec2 p = vec2(gl_FragCoord.x, y);
  if (u_hlOn > 0.5) {
    vec3 h = texelFetch(u_hl, ip, 0).rgb;
    if (u_spot.z > 0.0) {
      float d2 = dot(p - u_spot.xy, p - u_spot.xy);
      h += vec3(u_spotE.x * exp(-0.5 * d2 / (u_spot.z * u_spot.z))) + u_spotC * (u_spotE.y * exp(-0.5 * d2 / (u_spot.w * u_spot.w)));
    }
    float Y = dot(h, vec3(0.2126, 0.7152, 0.0722));
    if (Y > 0.0) v += h * ((1.0 - exp(-u_hlE * Y)) / Y);
  }
  float t = y / u_res.y;
  vec3 c = (v * u_open + lxSky(t) * u_sky * u_open) * lxVignette(p, u_center, u_W);
  // smoothstep needs edge0 < edge1: without this guard u_fade >= 1 turns every pixel into the page.
  if (u_fade < 1.0) c = mix(c, u_page, smoothstep(u_fade, 1.0, t));
  vec3 s8 = lxToSrgb(c) * 255.0;
  float n = (hash(p) + hash(p + 71.3) - 1.0) * u_grain;
  s8 += n + vec3(hash(p + 13.1), hash(p + 29.7), hash(p + 47.9)) - 0.5;
  if (u_ring.z > 0.0) {
    // Drawn over the photograph as the server draws its ring: coverage of a line of width u_ring.w, in sRGB.
    float d = length(p - u_ring.xy), hw = 0.5 * u_ring.w + 0.5;
    float a = clamp(hw - abs(d - u_ring.z), 0.0, 1.0) * u_ringC.a;
    if (u_echo.y > 0.0) a = max(a, clamp(hw - abs(d - u_echo.x), 0.0, 1.0) * u_echo.y);
    s8 = mix(s8, u_ringC.rgb * 255.0, a);
  }
  o = vec4(clamp(s8, 0.0, 255.0) / 255.0, 1.0);
}`;

/** The display shader's source (for tests: its fade and ring are checked there). */
export const SHOW_SHADER = FS_SHOW;

function compile(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error('shader: ' + gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('link: ' + gl.getProgramInfoLog(p));
  const u = {};
  const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
  for (let k = 0; k < nu; k++) {
    const info = gl.getActiveUniform(p, k);
    const name = info.name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

/**
 * Where the film lies (pure): the circle's square plus a margin for the wide bloom, clipped to the canvas,
 * in whole canvas px; f film px per canvas px (style.supersampleFor). Canvas px with y down.
 */
export function filmLayout(g, W, H) {
  const f = typeof S.supersampleFor === 'function' ? S.supersampleFor(g) : 1;
  const m = Math.ceil(3 * S.developFor(g).wideSigma + 4);
  const x0 = Math.max(0, Math.floor(g.cx - g.rOut - m)), y0 = Math.max(0, Math.floor(g.cy - g.rOut - m));
  const x1 = Math.min(W, Math.ceil(g.cx + g.rOut + m)), y1 = Math.min(H, Math.ceil(g.cy + g.rOut + m));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0), f };
}

/**
 * Create the WebGL2 renderer on a canvas, or return null (no WebGL2, or no float colour buffers).
 * All positions are canvas (device) pixels with y down. The film holds the trails over the circle's
 * square only, f times finer than the canvas when the circle is small; heads and the highlight are canvas-sized.
 */
export function createGL(canvas, { preserve = false } = {}) {
  let gl;
  try {
    gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: preserve, powerPreference: 'high-performance' });
  } catch { gl = null; }
  if (!gl) return null;
  if (!gl.getExtension('EXT_color_buffer_float')) return null;

  let P;
  try {
    P = {
      arc: compile(gl, VS_ARC, FS_ARC),
      head: compile(gl, VS_HEAD, FS_HEAD),
      down2: compile(gl, VS_QUAD, FS_DOWN2),
      down: compile(gl, VS_QUAD, FS_DOWN),
      blur: compile(gl, VS_QUAD, FS_BLUR),
      pick: compile(gl, VS_QUAD, FS_PICK),
      show: compile(gl, VS_QUAD, FS_SHOW),
    };
  } catch (e) {
    console.warn(String(e.message || e));
    return null;
  }
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const empty = gl.createVertexArray();

  // Static corner quad, and instance buffers: two rewritten every frame, one with the day's pieces, one for a highlight.
  const corner = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corner);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  function vaoFor(buf) {
    const v = gl.createVertexArray();
    gl.bindVertexArray(v);
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 12, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    return v;
  }
  const frameBuf = gl.createBuffer(), headBuf = gl.createBuffer(), pieceBuf = gl.createBuffer(), oneBuf = gl.createBuffer(), selBuf = gl.createBuffer();
  const frameVao = vaoFor(frameBuf), headVao = vaoFor(headBuf), pieceVao = vaoFor(pieceBuf), oneVao = vaoFor(oneBuf), selVao = vaoFor(selBuf);
  let selPieces = 0; // the landing beat's selection: pieces in selBuf, drawn into F.sel
  let frameCap = 0, pieceCount = 0, frameData = new Float32Array(0), headData = new Float32Array(0);
  let onePieces = 0;

  function texture(w, h, internal, filter) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  // A render target. ox, oy: canvas px (y down) of its top-left; k: its px per canvas px.
  function target(w, h, { internal = gl.RGBA16F, filter = gl.LINEAR, ox = 0, oy = 0, k = 1 } = {}) {
    w = Math.max(1, w | 0); h = Math.max(1, h | 0);
    const t = texture(w, h, internal, filter);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!ok && !gl.isContextLost()) throw new Error('framebuffer incomplete');
    return { t, fb, w, h, ox, oy, k };
  }
  const drop = (T) => { if (T) { gl.deleteTexture(T.t); gl.deleteFramebuffer(T.fb); } };

  let W = 0, H = 0, C = {}, F = {}; // C: canvas-sized targets; F: film-space targets
  let geo = S.circle(0, 0, 1);
  let fl = { x: 0, y: 0, w: 1, h: 1, f: 1 };
  let dev = S.developFor(geo), sigma = 0.8, sigmaF = 0.8;
  // Data textures are 2^shift texels wide (WebGL2 guarantees 2048).
  const shift = maxTex >= 4096 ? 12 : 11, texW = 1 << shift;
  let tokTex = null, curveTex = null, prep = null;
  let E = 1, sort = 0, dprNow = 1;
  const page = [0, 0, 0];
  const cols = new Float32Array([...S.LINEAR.pump, ...S.LINEAR.launchpad, ...S.LINEAR.direct, ...S.LINEAR.moved]);

  // The server splats bilinear points, then blurs by softSigma: about this wide a line.
  const lineSigma = (g) => { const s = S.developFor(g).softSigma; return Math.sqrt(s * s + 1 / 6); };

  /** Canvas size in device px; dpr scales the heads. Call setGeometry next. */
  function resize(w, h, dpr = 1) {
    dprNow = dpr;
    w = Math.max(16, Math.round(w)); h = Math.max(16, Math.round(h));
    if (w === W && h === H && C.head) return false;
    W = w; H = h;
    canvas.width = w; canvas.height = h;
    for (const k of Object.keys(C)) drop(C[k]);
    C = { head: target(w, h), hl: target(w, h) };
    return true;
  }

  /** The circle in canvas px; lays out the film over it (and clears it when that changes). */
  function setGeometry(g) {
    geo = S.circle(g.cx, g.cy, g.rOut);
    sigma = lineSigma(geo);
    const next = filmLayout(geo, W, H);
    const f = next.f;
    const gF = S.circle((geo.cx - next.x) * f, (geo.cy - next.y) * f, geo.rOut * f);
    dev = S.developFor(gF);
    sigmaF = lineSigma(gF);
    if (F.film && next.x === fl.x && next.y === fl.y && next.w === fl.w && next.h === fl.h && f === fl.f) return false;
    fl = next;
    for (const k of Object.keys(F)) drop(F[k]);
    const FW = fl.w * f, FH = fl.h * f;
    if (FW > maxTex || FH > maxTex) throw new Error('canvas too large for this GPU');
    const at = (div) => ({ ox: fl.x, oy: fl.y, k: f / div });
    const sz = (div) => [Math.ceil(FW / div), Math.ceil(FH / div)];
    F = {
      film: target(FW, FH, at(1)),
      lo: target(...sz(2), at(2)), // the whole day redrawn every frame while the sky is sorted on a slow GPU
      half: target(...sz(2), at(2)), halfB: target(...sz(2), at(2)), b1: target(...sz(2), at(2)),
      q: target(...sz(4), at(4)), e: target(...sz(8), at(8)), eB: target(...sz(8), at(8)), b2: target(...sz(8), at(8)),
    };
    if (selPieces) drawSel();
    return true;
  }

  function setPage(rgbLinear) { page[0] = rgbLinear[0]; page[1] = rgbLinear[1]; page[2] = rgbLinear[2]; }

  function setDay(p) {
    prep = p;
    if (tokTex) gl.deleteTexture(tokTex);
    if (curveTex) gl.deleteTexture(curveTex);
    // Token data: two RGBA32F texels per token: (born, t1, sky, group) and (grad, curveOff, curveLen, order).
    const rowsT = Math.max(1, Math.ceil((2 * p.n) / texW));
    const td = new Float32Array(texW * rowsT * 4);
    for (let i = 0; i < p.n; i++) {
      const o = i * 8;
      td[o] = p.born[i]; td[o + 1] = p.t1[i]; td[o + 2] = p.sky[i]; td[o + 3] = p.group[i];
      td[o + 4] = p.grad[i]; td[o + 5] = p.curveOff[i]; td[o + 6] = p.curveLen[i]; td[o + 7] = p.order[i];
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    tokTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tokTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, texW, rowsT, 0, gl.RGBA, gl.FLOAT, td);
    nearest();
    // Activity curves, one R16F texel per minute.
    const rowsC = Math.max(1, Math.ceil(p.curves.length / texW));
    if (rowsC > maxTex || rowsT > maxTex) throw new Error('day too large for this GPU');
    const cd = new Float32Array(texW * rowsC);
    cd.set(p.curves);
    curveTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, curveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, texW, rowsC, 0, gl.RED, gl.FLOAT, cd);
    nearest();
    // Whole-day renders draw pieces of at most PIECE minutes (short enough that the chord quad hugs the arc).
    let count = 0;
    for (let i = 0; i < p.n; i++) if (p.t1[i] >= 0) count += Math.floor(p.t1[i] / PIECE) - Math.floor(p.born[i] / PIECE) + 1;
    const pd = new Float32Array(count * 3);
    let k = 0;
    for (let i = 0; i < p.n; i++) {
      if (p.t1[i] < 0) continue;
      for (let s = Math.floor(p.born[i] / PIECE); s <= Math.floor(p.t1[i] / PIECE); s++) { pd[k++] = i; pd[k++] = s * PIECE; pd[k++] = s * PIECE + PIECE; }
    }
    pieceCount = count;
    gl.bindBuffer(gl.ARRAY_BUFFER, pieceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pd, gl.STATIC_DRAW);
    if (frameCap < p.n) {
      frameCap = Math.max(1, p.n);
      frameData = new Float32Array(frameCap * 3);
      headData = new Float32Array(frameCap * 3);
      for (const b of [frameBuf, headBuf]) {
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, frameData.byteLength, gl.DYNAMIC_DRAW);
      }
    }
  }
  function nearest() {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // Data and geometry for drawing into target dst (its own px).
  function bindData(prog, dst) {
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tokTex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, curveTex);
    gl.uniform1i(prog.u.u_tok, 0); gl.uniform1i(prog.u.u_curve, 1);
    gl.uniform1i(prog.u.u_shift, shift);
    gl.uniform1f(prog.u.u_floor, prep.floor);
    gl.uniform2f(prog.u.u_res, dst.w, dst.h);
    gl.uniform2f(prog.u.u_center, (geo.cx - dst.ox) * dst.k, (geo.cy - dst.oy) * dst.k);
    gl.uniform1f(prog.u.u_rIn, geo.rIn * dst.k); gl.uniform1f(prog.u.u_rOut, geo.rOut * dst.k);
    gl.uniform1f(prog.u.u_sort, sort);
    gl.uniform3fv(prog.u.u_col, cols);
  }

  function arcs(dst, vao, count, { clip = [0, DAY], gain = 1, only = -1, white = false, width = null, flat = 0 } = {}) {
    if (!prep || !count) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE);
    const A = P.arc;
    gl.useProgram(A.p);
    bindData(A, dst);
    if (width == null) {
      // Film targets: the film's own line width; a coarser one keeps the light per canvas px
      // (rel times the light) with lines no thinner than LO_SIGMA.
      const rel = dst.k / fl.f;
      width = sigmaF;
      if (rel < 1) { gain *= rel; width = Math.max(LO_SIGMA, sigmaF * rel); }
    }
    gl.uniform1f(A.u.u_sigma, width);
    gl.uniform2f(A.u.u_clip, clip[0], clip[1]);
    gl.uniform1f(A.u.u_gain, gain);
    gl.uniform1i(A.u.u_only, only);
    gl.uniform1i(A.u.u_white, white ? 1 : 0);
    gl.uniform1f(A.u.u_flat, flat);
    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  function clear(dst) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Light the window [t0, t1) of the listed tokens into the film (it is never cleared during a develop). */
  function accumulate(list, count, t0, t1) {
    if (!count || t1 <= t0) return;
    let k = 0;
    for (let j = 0; j < count; j++) { frameData[k++] = list[j]; frameData[k++] = t0; frameData[k++] = t1; }
    gl.bindBuffer(gl.ARRAY_BUFFER, frameBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, frameData, 0, count * 3);
    arcs(F.film, frameVao, count, { clip: [t0, t1] });
  }

  /** The whole day up to minute tMax, at once. */
  function exposeAll(tMax = DAY) {
    clear(F.film);
    arcs(F.film, pieceVao, pieceCount, { clip: [0, tMax] });
  }

  /** The same into the half-resolution film (a cheap frame of the sort; show it with show({ lo: 1 })). */
  function exposeLo(tMax = DAY) {
    clear(F.lo);
    arcs(F.lo, pieceVao, pieceCount, { clip: [0, tMax] });
  }

  /** Where trails sit: 0 their place in the sky, 1 sorted by transactions; used by every later draw. */
  function setSort(s) { sort = Math.min(1, Math.max(0, s)); }

  /** E = target / percentile of the film's lit pixels (mean of r, g, b), as the server does. */
  function measure() {
    gl.disable(gl.BLEND);
    const src = F.film;
    const w = Math.ceil(src.w / 4), h = Math.ceil(src.h / 4);
    const pick = target(w, h, { internal: gl.RGBA32F, filter: gl.NEAREST });
    gl.bindFramebuffer(gl.FRAMEBUFFER, pick.fb);
    gl.viewport(0, 0, w, h);
    gl.useProgram(P.pick.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.t);
    gl.uniform1i(P.pick.u.u_a, 0);
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Float32Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
    drop(pick);
    const vals = new Float32Array(w * h);
    let n = 0;
    for (let i = 0; i < px.length; i += 4) { const v = px[i] + px[i + 1] + px[i + 2]; if (v > 1e-6) vals[n++] = v / 3; }
    if (!n) { E = 1; return E; }
    const lit = vals.subarray(0, n).sort();
    const p = lit[Math.min(n - 1, Math.floor(n * dev.percentile))];
    E = p > 0 ? dev.exposureTarget / p : 1;
    return E;
  }

  /** Heads of the listed tokens at minute t, into the head buffer (cleared first). */
  function heads(list, count, t, { gain = 1, dpr = dprNow } = {}) {
    clear(C.head);
    headGain = gain;
    if (!count || gain <= 0 || !prep) return;
    let k = 0;
    for (let j = 0; j < count; j++) { headData[k++] = list[j]; headData[k++] = t; headData[k++] = t; }
    gl.bindBuffer(gl.ARRAY_BUFFER, headBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, headData, 0, count * 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, C.head.fb);
    gl.viewport(0, 0, W, H);
    // MAX, not add: hundreds of busy tokens share a radius band, and their heads would pile into one blob.
    gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
    const A = P.head;
    gl.useProgram(A.p);
    bindData(A, C.head);
    const core = HEADS.core * dpr, halo = HEADS.halo * dpr;
    gl.uniform1f(A.u.u_t, t);
    gl.uniform1f(A.u.u_size, halo * 2.6);
    gl.uniform1f(A.u.u_flare, HEADS.flare);
    gl.uniform1f(A.u.u_flareMin, HEADS.flareMinutes);
    gl.uniform1f(A.u.u_outMin, HEADS.outMinutes);
    gl.uniform1f(A.u.u_tint, HEADS.tint);
    gl.uniform1f(A.u.u_cap, HEADS.cap);
    gl.uniform1f(A.u.u_core, core);
    gl.uniform1f(A.u.u_halo, halo);
    gl.uniform1f(A.u.u_haloW, HEADS.haloWeight);
    gl.bindVertexArray(headVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
  }
  let headGain = 0;

  /**
   * One token's whole trail into the highlight buffer (cleared first); -1 clears it. Its light is its
   * activity on the token view's one scale (tokenLight), over a thin line for its whole span, so a quiet
   * token looks quiet and a busy one bright. In the token view (show with dim < 1) its head and ring show.
   */
  function highlight(i, { white = true } = {}) {
    clear(C.hl);
    hlOn = i >= 0 && !!prep && i < prep.n && prep.t1[i] >= 0;
    hlIndex = hlOn ? i : -1;
    if (!hlOn) return;
    const p = [];
    for (let s = Math.floor(prep.born[i] / PIECE); s <= Math.floor(prep.t1[i] / PIECE); s++) p.push(i, s * PIECE, s * PIECE + PIECE);
    gl.bindBuffer(gl.ARRAY_BUFFER, oneBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(p), gl.DYNAMIC_DRAW);
    onePieces = p.length / 3;
    const width = Math.max(sigma, 0.85 * dprNow);
    const lit = tokenLight(width, lightColour(prep.group[i], false, white));
    arcs(C.hl, oneVao, onePieces, { white, width: lit.floorWidth, flat: lit.floorLight });
    arcs(C.hl, oneVao, onePieces, { white, width });
    hlE = lit.E;
    hlSort = sort;
  }
  let hlOn = false, hlE = 1, hlIndex = -1, hlSort = 0;

  /**
   * The landing beat's selection: the listed tokens' whole trails into their own film (the same light as
   * in the day's film); show({ only }) then dims every other trail. null (or an empty list) drops it.
   */
  function select(list, count = list ? list.length : 0) {
    selPieces = 0;
    if (F.sel) { drop(F.sel); delete F.sel; }
    if (!list || !count || !prep) return;
    const p = [];
    for (let j = 0; j < count; j++) {
      const i = list[j];
      if (!(prep.t1[i] >= 0)) continue;
      for (let s = Math.floor(prep.born[i] / PIECE); s <= Math.floor(prep.t1[i] / PIECE); s++) p.push(i, s * PIECE, s * PIECE + PIECE);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, selBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(p), gl.STATIC_DRAW);
    selPieces = p.length / 3;
    drawSel();
  }
  function drawSel() {
    if (!selPieces || !F.film) return;
    if (!F.sel) F.sel = target(F.film.w, F.film.h, { ox: fl.x, oy: fl.y, k: fl.f });
    clear(F.sel);
    arcs(F.sel, selVao, selPieces, { clip: [0, DAY] });
  }

  function blurInto(src, tmp, dst, sigmaPx) {
    const { W: w, O } = gaussTaps(sigmaPx);
    const n = Math.min(16, w.length);
    const B = P.blur;
    gl.useProgram(B.p);
    const ws = new Float32Array(16), os = new Float32Array(16);
    ws.set(w.slice(0, n)); os.set(O.slice(0, n));
    gl.uniform1fv(B.u.u_w, ws); gl.uniform1fv(B.u.u_o, os); gl.uniform1i(B.u.u_n, n);
    gl.uniform1i(B.u.u_a, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(empty);
    gl.bindFramebuffer(gl.FRAMEBUFFER, tmp.fb); gl.viewport(0, 0, tmp.w, tmp.h);
    gl.bindTexture(gl.TEXTURE_2D, src.t);
    gl.uniform2f(B.u.u_dir, 1 / src.w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb); gl.viewport(0, 0, dst.w, dst.h);
    gl.bindTexture(gl.TEXTURE_2D, tmp.t);
    gl.uniform2f(B.u.u_dir, 0, 1 / tmp.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // The film's rectangle on the canvas for the shaders: x, y measured up from the bottom, w, h.
  const rectGL = () => [fl.x, H - fl.y - fl.h, fl.w, fl.h];

  // lo: bloom from the half-resolution film (it is already half size).
  function bloom(hk, lo = false, selA = 0) {
    gl.disable(gl.BLEND);
    gl.bindVertexArray(empty);
    const half = lo ? F.lo : F.half;
    if (!lo) {
      // film + heads -> half
      gl.useProgram(P.down2.p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, F.half.fb); gl.viewport(0, 0, F.half.w, F.half.h);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, F.film.t);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, C.head.t);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, (selA > 0 && F.sel ? F.sel : F.film).t);
      gl.uniform1i(P.down2.u.u_a, 0); gl.uniform1i(P.down2.u.u_b, 1); gl.uniform1i(P.down2.u.u_sel, 2);
      gl.uniform1f(P.down2.u.u_selA, selA > 0 && F.sel ? selA : 0);
      gl.uniform1f(P.down2.u.u_bk, hk);
      gl.uniform2f(P.down2.u.u_px, 1 / F.film.w, 1 / F.film.h);
      gl.uniform4f(P.down2.u.u_rect, ...rectGL());
      gl.uniform1f(P.down2.u.u_f, fl.f);
      gl.uniform2f(P.down2.u.u_canvas, W, H);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    // mid bloom at half size
    blurInto(half, F.halfB, F.b1, dev.midSigma / 2);
    // wide bloom at an eighth
    gl.useProgram(P.down.p);
    gl.bindVertexArray(empty);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(P.down.u.u_a, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, F.q.fb); gl.viewport(0, 0, F.q.w, F.q.h);
    gl.bindTexture(gl.TEXTURE_2D, half.t);
    gl.uniform2f(P.down.u.u_px, 1 / half.w, 1 / half.h); gl.uniform1f(P.down.u.u_f, 2);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, F.e.fb); gl.viewport(0, 0, F.e.w, F.e.h);
    gl.bindTexture(gl.TEXTURE_2D, F.q.t);
    gl.uniform2f(P.down.u.u_px, 1 / F.q.w, 1 / F.q.h); gl.uniform1f(P.down.u.u_f, 2);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    blurInto(F.e, F.eB, F.b2, dev.wideSigma / 8);
  }

  /** Where the token view marks token i: its head, ring and spot sizes in canvas px (pure helpers above). */
  function focusOf(i, echo) {
    const h = headAt(prep, geo, i, hlSort);
    if (!h) return null;
    const after = prep.group[i] === 0 && prep.grad[i] >= 0 && prep.t1[i] >= prep.grad[i];
    return { ...h, ...focusMarks(dprNow, hlE, echo), col: S.groupColour(prep.group[i], after) };
  }

  /**
   * Develop to the screen. dim: the share of the photograph's perceived brightness kept (the token view
   * uses style TOKEN_VIEW.dim; style dimLight turns it into light). open: 0..1, the shutter (sky and
   * light fade in). lo: 1 shows the half-resolution film (and blooms from it); between 0 and 1 it fades
   * into the full film. ring: mark the highlighted token's head and ring (default: in the token view,
   * dim < 1); echo: 0..1, an expanding copy of the ring (animate it once when the card opens).
   * only: 0..1, how far every trail outside the selection (select()) has dimmed toward BEAT.keep.
   */
  function show({ dim = 1, open = 1, heads: withHeads = true, grain = dev.grain, lo = 0, ring = dim < 1, echo = 1, only = 0 } = {}) {
    const hk = withHeads && headGain > 0 ? (HEADS.gain * headGain) / E : 0;
    const selA = only > 0 && F.sel && lo < 1 ? Math.min(1, only) * (1 - BEAT.keep) : 0;
    bloom(hk, lo >= 1, selA);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    const D = P.show;
    gl.useProgram(D.p);
    const tex = [F.film.t, C.head.t, F.b1.t, F.b2.t, C.hl.t, F.lo.t, (selA > 0 ? F.sel : F.film).t];
    const names = ['u_film', 'u_head', 'u_b1', 'u_b2', 'u_hl', 'u_lo', 'u_sel'];
    tex.forEach((t, k) => { gl.activeTexture(gl.TEXTURE0 + k); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(D.u[names[k]], k); });
    gl.uniform1f(D.u.u_loK, Math.min(1, Math.max(0, lo)));
    gl.uniform1f(D.u.u_selA, selA);
    gl.uniform4f(D.u.u_rect, ...rectGL());
    gl.uniform1i(D.u.u_f, fl.f);
    gl.uniform2f(D.u.u_res, W, H);
    gl.uniform2f(D.u.u_center, geo.cx, geo.cy);
    gl.uniform1f(D.u.u_W, geo.rOut / S.POSTER_CIRCLE.rOut);
    gl.uniform1f(D.u.u_E, E);
    gl.uniform1f(D.u.u_hk, hk);
    gl.uniform1f(D.u.u_w1, dev.bloomMid);
    gl.uniform1f(D.u.u_w2, dev.bloomWide);
    gl.uniform1f(D.u.u_dim, S.dimLight(dim));
    gl.uniform1f(D.u.u_hlOn, hlOn ? 1 : 0);
    gl.uniform1f(D.u.u_hlE, hlE);
    gl.uniform1f(D.u.u_sky, dev.skyMix);
    gl.uniform1f(D.u.u_open, open);
    gl.uniform1f(D.u.u_grain, grain);
    gl.uniform3f(D.u.u_page, page[0], page[1], page[2]);
    const fade = fadeSpan(fadeFrom);
    gl.uniform1f(D.u.u_fade, fade ? fade[0] : 2);
    const f = hlOn && ring ? focusOf(hlIndex, echo) : null;
    if (f) {
      const rgb = S.hexToLinear(f.ringRgb).map(S.linearToSrgb);
      gl.uniform4f(D.u.u_spot, f.x, f.y, f.core, f.halo);
      gl.uniform3f(D.u.u_spotC, f.col[0], f.col[1], f.col[2]);
      gl.uniform2f(D.u.u_spotE, f.coreLight, f.haloLight);
      gl.uniform4f(D.u.u_ring, f.x, f.y, f.ring, f.ringWidth);
      gl.uniform4f(D.u.u_ringC, rgb[0], rgb[1], rgb[2], f.ringAlpha);
      gl.uniform2f(D.u.u_echo, f.echoRadius, f.echoAlpha);
    } else {
      gl.uniform4f(D.u.u_spot, 0, 0, 0, 1);
      gl.uniform4f(D.u.u_ring, 0, 0, 0, 1);
      gl.uniform2f(D.u.u_echo, 0, 0);
    }
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  // Where the bottom starts fading into the page; 1 or more: no fade (the time-lapse video).
  let fadeFrom = 1.1;
  function setFade(f) { fadeFrom = Number.isFinite(f) ? f : 1.1; }

  function dispose() {
    for (const k of Object.keys(C)) drop(C[k]);
    for (const k of Object.keys(F)) drop(F[k]);
    C = {}; F = {};
    for (const b of [corner, frameBuf, headBuf, pieceBuf, oneBuf, selBuf]) gl.deleteBuffer(b);
    if (tokTex) gl.deleteTexture(tokTex);
    if (curveTex) gl.deleteTexture(curveTex);
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
  }

  return {
    kind: 'webgl2',
    canvas,
    resize, setGeometry, setPage, setFade, setDay,
    clearFilm: () => clear(F.film),
    accumulate, exposeAll, exposeLo, setSort, measure, heads, highlight, select, show, dispose,
    get exposure() { return E; },
    set exposure(v) { E = v; },
    // Canvas size and the film's layout: any change means the film has to be exposed again.
    get size() { return [W, H, fl.x, fl.y, fl.w, fl.h, fl.f]; },
    get film() { return { ...fl }; },
    lost: () => gl.isContextLost(),
  };
}
