// The "exposure" style: every read token as an arc of light around a 24-hour circle.
// Ported from the prototype's render.mjs; every constant and mapping comes from public/style.js.
import {
  TENTHS_PER_DAY, TOKEN_VIEW, activityCurve, angleOf, developFor, groupColour, luminance, supersampleFor, tokenRadius, trailSpan,
} from '../../public/style.js';
import { Film, blur, finish, toneMapFilm } from './film.js';

const STEP = 0.5; // px of arc between splats
const EMPTY = [];

// The token view's colour: the trail's group colour mixed toward white (public/gl.js lightColour).
export const TOKEN_WHITE = 0.55;

/**
 * The token view's one scale (as public/gl.js tokenLight): for a line of sigma `width` px in linear
 * colour col, the exposure E that puts the line's centre at TOKEN_VIEW.perRate x brightness, and the
 * thin floor line (sigma floorWidth, floorLight per px of arc) that reaches TOKEN_VIEW.floorLevel
 * after the tone map 1 - exp(-E Y). Never the token's own percentile: a quiet token looks quiet.
 */
export function tokenLight(width, col) {
  const V = TOKEN_VIEW;
  const E = V.perRate * width * SQRT_TAU;
  const floorWidth = Math.max(0.5, V.floorWidth * width);
  const Y = luminance(col[0], col[1], col[2]);
  const floorLight = (-Math.log(1 - V.floorLevel) * floorWidth * SQRT_TAU) / (E * Y);
  return { E, floorWidth, floorLight };
}

const SQRT_TAU = Math.sqrt(2 * Math.PI);

/**
 * The part of a w x h image the light can reach: the circle plus its bloom, as { x, y, w, h }.
 * Films cover only this rectangle; finish() treats the rest as sky.
 */
export function filmRect(g, w, h) {
  const m = Math.ceil(3 * developFor(g).wideSigma + 4);
  const x0 = Math.max(0, Math.floor(g.cx - g.rOut - m)), x1 = Math.min(w, Math.ceil(g.cx + g.rOut + m));
  const y0 = Math.max(0, Math.floor(g.cy - g.rOut - m)), y1 = Math.min(h, Math.ceil(g.cy + g.rOut + m));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Geometry shifted into a film's own coordinates.
const local = (g, rect) => ({ ...g, cx: g.cx - rect.x, cy: g.cy - rect.y });

function curveFor(act, minutes, cache) {
  if (act && act.length) return activityCurve(act, minutes);
  if (!cache) return activityCurve(EMPTY, minutes);
  const key = Math.ceil(minutes);
  let c = cache.get(key);
  if (!c) { c = activityCurve(EMPTY, key); cache.set(key, c); }
  return c;
}

/**
 * Draw token i's trail into a film (geometry g in the film's coordinates): from birth to its newest
 * transaction (or midnight), brightness from its activity, colour by group; a pump.fun token turns
 * blue from its move to PumpSwap (a move after midnight is not on the day's trail).
 * shape (optional) maps the activity curve to the brightness drawn (the token image's floor line);
 * white (0..1) mixes the colours toward white (the token view's TOKEN_WHITE).
 * Returns the arc ({ t0, t1, rad, a0, a1 }) or null when not read.
 */
export function drawTrail(film, g, model, i, cache = null, gain = 1, shape = null, white = 0) {
  const span = trailSpan(model, i);
  if (!span) return null;
  const { t0, t1 } = span;
  const rad = tokenRadius(g, model, i);
  const born = model.born[i];
  const raw = curveFor(model.act ? model.act[i] : null, (t1 - born) / 10, cache);
  const curve = shape ? shape(raw) : raw;
  const grp = model.group[i];
  const grad = model.grad ? model.grad[i] : -1;
  const tint = (c) => (white > 0 ? c.map((v) => v + (1 - v) * white) : c);
  const base = tint(groupColour(grp, false)), moved = tint(groupColour(grp, true));
  const switchAt = grp === 0 && grad >= 0 && grad < TENTHS_PER_DAY ? grad : Infinity;
  const a0 = angleOf(t0), a1 = angleOf(t1);
  const len = Math.max(rad * (a1 - a0), STEP);
  const n = Math.max(1, Math.ceil(len / STEP));
  const da = (a1 - a0) / n, dt = (t1 - t0) / n, seg = (len / n) * gain;
  const cd = Math.cos(da), sd = Math.sin(da);
  let c = Math.cos(a0), s = Math.sin(a0);
  const { cx, cy } = g;
  const last = curve.length - 1;
  for (let k = 0; k <= n; k++) {
    const tt = t0 + dt * k;
    const m = (tt - born) / 10;
    let v;
    if (m <= 0) v = curve[0];
    else {
      const j = m | 0;
      v = j >= last ? curve[last] : curve[j] + (curve[j + 1] - curve[j]) * (m - j);
    }
    v *= k === 0 || k === n ? seg * 0.5 : seg;
    const col = tt >= switchAt ? moved : base;
    film.add(cx + rad * s, cy - rad * c, col[0] * v, col[1] * v, col[2] * v);
    const c2 = c * cd - s * sd;
    s = s * cd + c * sd;
    c = c2;
  }
  return { t0, t1, rad, a0, a1 };
}

/** Average f x f blocks of a 3-channel image (w, h multiples of f). */
function shrink(src, w, h, f) {
  const sw = w / f, sh = h / f, out = new Float32Array(sw * sh * 3), inv = 1 / (f * f);
  for (let y = 0; y < h; y++) {
    const row = ((y / f) | 0) * sw * 3;
    for (let x = 0, i = y * w * 3; x < w; x++, i += 3) {
      const o = row + ((x / f) | 0) * 3;
      out[o] += src[i] * inv; out[o + 1] += src[i + 1] * inv; out[o + 2] += src[i + 2] * inv;
    }
  }
  return out;
}

/**
 * Expose and develop a whole day at geometry g on a w x h image.
 * A small circle is exposed at supersampleFor(g) times its size and the developed light scaled
 * down, so it looks like the poster seen smaller: each trail is tone-mapped on its own before the
 * eye averages them (exposing the small circle directly averages first and washes out to white).
 * Returns { lin, rect, E }: display-linear light over rect, before sky, vignette and grain.
 */
export function developDay(model, g, w, h, opts = {}) {
  const rect = filmRect(g, w, h);
  const f = supersampleFor(g);
  const gs = f === 1 ? g : { ...g, cx: g.cx * f, cy: g.cy * f, rOut: g.rOut * f, rIn: g.rIn * f, scale: g.scale * f };
  const rs = { x: rect.x * f, y: rect.y * f, w: rect.w * f, h: rect.h * f };
  const film = new Film(rs.w, rs.h);
  const lg = local(gs, rs);
  const cache = new Map();
  for (let i = 0; i < model.n; i++) drawTrail(film, lg, model, i, cache);
  const { lin, E } = toneMapFilm(film, developFor(gs), opts);
  return { lin: f === 1 ? lin : shrink(lin, rs.w, rs.h, f), rect, E };
}

/** Light over rect -> 8-bit sRGB of the whole w x h image, with sky, vignette and grain. */
export function finishImage(lin, rect, w, h, g, opts) {
  return finish(lin, rect, w, h, g, developFor(g), opts);
}

/**
 * One token's trail lit on its own, for the token image, as the web's token view lights it (gl.js
 * highlight): its activity on one scale for every token (tokenLight), over a thin floor line for its
 * whole span, in its colour mixed toward white, with no bloom. Returns { lin, rect, trail } where lin
 * is display-linear light over rect (added over the dimmed day) and trail the arc plus its head
 * position ({ t0, t1, rad, a0, a1, hx, hy }) in image coordinates, or null when the token is not read.
 */
export function developToken(model, i, g, w, h) {
  const rect = filmRect(g, w, h);
  const film = new Film(rect.w, rect.h);
  const lg = local(g, rect);
  const arc = drawTrail(film, lg, model, i, null, 1, null, TOKEN_WHITE);
  if (!arc) return { lin: new Float32Array(rect.w * rect.h * 3), rect, trail: null };
  const V = TOKEN_VIEW;
  const grp = model.group[i];
  // The line's sigma: the blur widened by the bilinear splat (variance 1/6).
  const width = Math.sqrt(V.width * V.width + 1 / 6);
  const lit = tokenLight(width, groupColour(grp, false).map((v) => v + (1 - v) * TOKEN_WHITE));
  const E = lit.E;
  const line = blur(film.buf, rect.w, rect.h, V.width);
  const thread = new Film(rect.w, rect.h);
  drawTrail(thread, lg, model, i, null, 1, (c) => new Float32Array(c.length).fill(lit.floorLight), TOKEN_WHITE);
  const floor = blur(thread.buf, rect.w, rect.h, Math.sqrt(Math.max(0.01, lit.floorWidth * lit.floorWidth - 1 / 6)));
  for (let k = 0; k < line.length; k++) film.buf[k] = line[k] + floor[k];
  // The head: where the trail ends (its newest transaction of the day, or midnight).
  const hx = lg.cx + arc.rad * Math.sin(arc.a1), hy = lg.cy - arc.rad * Math.cos(arc.a1);
  const grad = model.grad ? model.grad[i] : -1;
  const col = groupColour(grp, grp === 0 && grad >= 0 && grad < TENTHS_PER_DAY && arc.t1 >= grad);
  // Energies are set so the peak of each spot reaches gain / E (about 1 - exp(-gain) after the tone map).
  const sh = V.headHalo, sc = V.headCore;
  const eh = (V.headHaloGain / E) * 2 * Math.PI * sh * sh;
  const ec = (V.headCoreGain / E) * 2 * Math.PI * sc * sc;
  film.spot(hx, hy, sh, eh * col[0], eh * col[1], eh * col[2]);
  film.spot(hx, hy, sc, ec, ec, ec);
  // The web adds the token's light through the plain tone map: no bloom, no blend to white.
  const dev = { ...developFor(g), softSigma: 0, bloomMid: 0, bloomWide: 0, localCompress: 0, highlightMix: 0 };
  const { lin } = toneMapFilm(film, dev, { exposure: E });
  return { lin, rect, trail: { ...arc, hx: hx + rect.x, hy: hy + rect.y } };
}
