// The Canvas2D fallback (public/canvas2d.js): its CPU film and develop on the committed sample day, and
// the renderer itself on a recording 2D context.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as S from '../public/style.js';
import { DAY, prepareDay, brightness, headAt, filmLayout, tokenLight, lightColour, focusMarks, pastList } from '../public/gl.js';
import { filmSpace, splatDay, blurRGB, halve, blooms, filmExposure, developRegion, tokenPatch, create2D } from '../public/canvas2d.js';

const model = JSON.parse(fs.readFileSync(new URL('./fixtures/day-sample.json', import.meta.url), 'utf8'));
const prep = prepareDay(model);
const TAU = 2 * Math.PI;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b} (eps ${eps})`);
// Sample tokens: quiet pump.fun (2 transactions over 14 hours), quiet launchpad, busy launchpad, busy
// pump.fun that moved to PumpSwap after 52 minutes.
const QUIET = 84, QUIET_LP = 1326, BUSY = 1071, MOVED = 725;

// The day with token i alone read.
function only(i) {
  const t1 = new Float32Array(prep.n).fill(-1);
  t1[i] = prep.t1[i];
  return { ...prep, t1 };
}

test('splatDay: a trail\'s light along its arc is its activity, at its place', () => {
  const gF = S.circle(300, 300, 280), FW = 600, FH = 600;
  for (const i of [QUIET_LP, BUSY]) {
    const p = only(i), col = S.groupColour(p.group[i], false);
    for (const s of [0, 1]) {
      const film = splatDay(p, s, gF, FW, FH);
      const r = gF.rIn + (gF.rOut - gF.rIn) * (p.sky[i] + (p.order[i] - p.sky[i]) * s);
      // Light per px of arc = brightness, faded over the first and last px (as the GL arcs).
      const L = (r * (p.t1[i] - p.born[i]) * TAU) / DAY, n = 20000;
      let want = 0;
      for (let k = 0; k < n; k++) {
        const u = (k + 0.5) / n, at = u * L;
        want += brightness(p, i, p.born[i] + u * (p.t1[i] - p.born[i])) * Math.min(1, at) * Math.min(1, L - at) * (L / n);
      }
      let sum = 0, rad = 0;
      for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
        const v = film[(y * FW + x) * 3];
        sum += v; rad += v * Math.hypot(x + 0.5 - gF.cx, y + 0.5 - gF.cy);
      }
      near(sum / col[0], want, want * 0.01);
      near(rad / sum, r, 0.3);
    }
  }
  // pump.fun colour until the move to PumpSwap, the PumpSwap colour after it.
  const p = only(MOVED), film = splatDay(p, 0, gF, FW, FH);
  const r = gF.rIn + (gF.rOut - gF.rIn) * p.sky[MOVED];
  for (const [m, c] of [[(p.born[MOVED] + p.grad[MOVED]) / 2, S.LINEAR.pump], [1000, S.LINEAR.moved]]) {
    const a = (m / DAY) * TAU, x = Math.floor(gF.cx + r * Math.sin(a)), y = Math.floor(gF.cy - r * Math.cos(a));
    let best = 0;
    for (let yy = y - 2; yy <= y + 2; yy++) for (let xx = x - 2; xx <= x + 2; xx++) if (film[(yy * FW + xx) * 3] > film[best]) best = (yy * FW + xx) * 3;
    near(film[best + 1] / film[best], c[1] / c[0], 1e-4);
    near(film[best + 2] / film[best], c[2] / c[0], 1e-4);
  }
  // Nothing read, nothing drawn.
  const none = splatDay({ ...prep, t1: new Float32Array(prep.n).fill(-1) }, 0, gF, 64, 64);
  assert.ok(none.every((v) => v === 0));
});

test('blurRGB: a Gaussian that keeps the light (edges clamped)', () => {
  const w = 41, h = 31, img = new Float32Array(w * h * 3), o = (15 * w + 20) * 3;
  img[o] = 1; img[o + 1] = 2; img[o + 2] = 3;
  blurRGB(img, w, h, 2.5);
  const sum = [0, 0, 0];
  let vx = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    for (let c = 0; c < 3; c++) sum[c] += img[(y * w + x) * 3 + c];
    vx += img[(y * w + x) * 3] * (x - 20) ** 2;
  }
  near(sum[0], 1, 1e-5); near(sum[1], 2, 1e-5); near(sum[2], 3, 1e-5);
  near(vx, 2.5 ** 2, 0.25);
  const flat = new Float32Array(10 * 10 * 3).fill(0.5);
  blurRGB(flat, 10, 10, 3);
  for (const v of flat) near(v, 0.5, 1e-6);
  const same = Float32Array.from(img);
  blurRGB(same, w, h, 0);
  assert.deepEqual(same, img);
});

test('halve and blooms: 2 x 2 means (odd edges clamped); mid bloom at half size, wide at an eighth', () => {
  const img = Float32Array.from({ length: 27 }, (_, k) => Math.floor(k / 3)); // pixel (x, y) = 3y + x
  const { img: out, w, h } = halve({ img, w: 3, h: 3 });
  assert.deepEqual([w, h], [2, 2]);
  assert.deepEqual(Array.from(out.filter((_, k) => k % 3 === 0)), [(0 + 1 + 3 + 4) / 4, (2 + 2 + 5 + 5) / 4, (6 + 7 + 6 + 7) / 4, 8]);
  const FW = 301, FH = 257, film = new Float32Array(FW * FH * 3);
  film[(128 * FW + 150) * 3 + 1] = 64;
  const dev = S.developFor(S.circle(150, 128, 120));
  const { b1, b2 } = blooms(film, FW, FH, dev);
  assert.deepEqual([b1.w, b1.h], [151, 129]);
  assert.deepEqual([b2.w, b2.h], [38, 33]);
  const total = (B) => B.img.reduce((a, v) => a + v, 0);
  near(total(b1) * 4, 64, 1e-3);
  near(total(b2) * 64, 64, 0.05);
});

test('filmExposure: the percentile of lit pixels on GL\'s grid (every 4th px, rows from the bottom)', () => {
  const FW = 37, FH = 29, dev = S.developFor(S.circle(18, 14, 12));
  const film = new Float32Array(FW * FH * 3);
  assert.equal(filmExposure(film, FW, FH, dev), 1, 'no light');
  film[0] = 5; // (0, 0) is not on the grid
  assert.equal(filmExposure(film, FW, FH, dev), 1);
  const o = ((FH - 1 - 2) * FW + 1) * 3; // GL's first sample: x 1, row 2 from the bottom
  film[o] = 0.3; film[o + 1] = 0.6; film[o + 2] = 0.9;
  near(filmExposure(film, FW, FH, dev), dev.exposureTarget / 0.6, 1e-6);
});

test('developRegion: no light develops the sky; dim scales the light before the sky is added', () => {
  const W = 120, H = 90, geo = S.circle(60, 45, 40), dev = S.developFor(geo);
  const sky = developRegion({ W, H, geo, region: { x: 0, y: 0, w: W, h: H }, dev, grain: 0 });
  const vw = geo.rOut / S.POSTER_CIRCLE.rOut, c = [0, 0, 0];
  for (let y = 0; y < H; y += 7) for (let x = 0; x < W; x += 5) {
    S.skyAt((y + 0.5) / H, c);
    const v = S.vignetteAt(x + 0.5, y + 0.5, geo, vw) * dev.skyMix;
    for (let k = 0; k < 3; k++) near(sky[(y * W + x) * 4 + k], 255 * S.linearToSrgb(c[k] * v), 1.01);
  }
  // A film with light: dimK multiplies the developed light (display-linear) before the sky.
  const { fl, gF, FW, FH } = filmSpace(geo, W, H);
  const film = splatDay(only(BUSY), 0, gF, FW, FH);
  blurRGB(film, FW, FH, dev.softSigma);
  const glow = blooms(film, FW, FH, dev), light = { film, FW, FH, fl, b1: glow.b1, b2: glow.b2 };
  const region = { x: fl.x, y: fl.y, w: fl.w, h: fl.h }, E = 0.3, k = S.dimLight(0.5);
  const full = developRegion({ W, H, geo, region, light, E, dev, grain: 0 });
  const dim = developRegion({ W, H, geo, region, light, E, dev, grain: 0, dimK: k });
  const back = developRegion({ W, H, geo, region, dev, grain: 0 });
  const lin = (a, o) => S.srgbToLinear(a[o + 1]);
  let n = 0;
  for (let o = 0; o < full.length; o += 4) {
    const a = lin(full, o) - lin(back, o);
    if (a < 0.3) continue;
    n++;
    near((lin(dim, o) - lin(back, o)) / a, k, 0.15 * k);
  }
  assert.ok(n > 5, `${n} lit pixels`);
});

test('the fallback develops the whole day without washing out (12:00 to 24:00 included)', () => {
  const W = 320, H = 320, geo = S.circle(160, 160, 140);
  const { fl, gF, FW, FH, dev } = filmSpace(geo, W, H);
  assert.deepEqual(fl, filmLayout(geo, W, H), 'the GL film');
  const film = splatDay(prep, 0, gF, FW, FH);
  blurRGB(film, FW, FH, dev.softSigma);
  const glow = blooms(film, FW, FH, dev);
  const E = filmExposure(film, FW, FH, dev);
  const rgba = developRegion({ W, H, geo, region: { x: 0, y: 0, w: W, h: H }, light: { film, FW, FH, fl, b1: glow.b1, b2: glow.b2 }, E, dev });
  const half = [{ n: 0, sum: 0, white: 0 }, { n: 0, sum: 0, white: 0 }]; // 00:00-12:00 (right), 12:00-24:00 (left)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x + 0.5 - geo.cx, dy = y + 0.5 - geo.cy;
    if (dx * dx + dy * dy > geo.rOut * geo.rOut) continue;
    const o = (y * W + x) * 4, s = half[dx < 0 ? 1 : 0];
    s.n++; s.sum += (rgba[o] + rgba[o + 1] + rgba[o + 2]) / 3;
    if (rgba[o] >= 245 && rgba[o + 1] >= 245 && rgba[o + 2] >= 245) s.white++;
  }
  for (const s of half) {
    const mean = s.sum / s.n;
    assert.ok(mean > 30 && mean < 120, `mean ${mean.toFixed(1)}`);
    assert.ok(s.white / s.n < 0.01, `near white ${(100 * s.white / s.n).toFixed(2)}%`);
  }
  const ratio = half[1].sum / half[1].n / (half[0].sum / half[0].n);
  assert.ok(ratio > 0.67 && ratio < 1.5, `12-24 / 0-12 ${ratio.toFixed(2)}`);
});

test('tokenPatch: the token on the one scale (busier brighter, the floor line visible), the head burns white', () => {
  const W = 400, H = 400, geo = S.circle(200, 200, 180), dev = S.developFor(geo), width = 1.4;
  const region = { x: 0, y: 0, w: W, h: H }, base = new Uint8ClampedArray(W * H * 4);
  for (let k = 3; k < base.length; k += 4) base[k] = 255;
  const patch = (p, i, marks = null) => tokenPatch({ prep: p, i, geo, region, base, dev, width, marks });
  const peak = (r) => { let m = 0; for (let k = 0; k < r.data.length; k += 4) m = Math.max(m, r.data[k], r.data[k + 1], r.data[k + 2]); return m; };
  const floor = 255 * S.linearToSrgb(S.TOKEN_VIEW.floorLevel);
  for (const i of [QUIET, QUIET_LP]) {
    const r = patch(prep, i);
    assert.equal(r.E, tokenLight(width).E, 'one exposure');
    assert.ok(peak(r) > 0.9 * floor && peak(r) < 160, `quiet ${i}: ${peak(r)}`);
    // Four times the activity is brighter: no normalising to the token's own percentile.
    const curves = Float32Array.from(prep.curves);
    for (let j = 0; j < prep.curveLen[i]; j++) curves[prep.curveOff[i] + j] *= 4;
    assert.ok(peak(patch({ ...prep, curves }, i)) > peak(r) + 5, `token ${i} x4`);
  }
  assert.ok(peak(patch(prep, BUSY)) > 240, 'a busy token burns');
  // The head: a white core in a halo, where the trail ends.
  const lit = tokenLight(width, lightColour(prep.group[QUIET_LP], false));
  const r = patch(prep, QUIET_LP, focusMarks(1, lit.E)), h = headAt(prep, geo, QUIET_LP, 0);
  const o = ((Math.floor(h.y) - r.y) * r.w + (Math.floor(h.x) - r.x)) * 4;
  assert.ok(Math.min(r.data[o], r.data[o + 1], r.data[o + 2]) > 200, `head ${r.data.slice(o, o + 3)}`);
  // Away from the token the frame is untouched.
  assert.deepEqual(Array.from(r.data.slice(0, 4)), [0, 0, 0, 255]);
  assert.equal(patch({ ...prep, t1: new Float32Array(prep.n).fill(-1) }, QUIET), null);
});

// ---------------------------------------------------------------- create2D on a recording 2D context

const log = [];
function fakeCanvas() {
  const c = { width: 300, height: 150 }, state = {};
  const ctx = new Proxy(state, {
    get(t, k) {
      if (typeof k !== 'string') return undefined;
      if (k in t) return t[k];
      if (k === 'canvas') return c;
      if (k === 'createImageData') return (w, h) => new globalThis.ImageData(new Uint8ClampedArray(w * h * 4), w, h);
      if (k === 'createLinearGradient') return (...a) => { log.push({ c, op: k, a }); return { addColorStop() {} }; };
      return (...a) => { log.push({ c, op: k, a, state: { ...t } }); };
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  c.getContext = () => ctx;
  return c;
}

test.before(() => {
  globalThis.ImageData = class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
  globalThis.document = { createElement: () => fakeCanvas() };
});
test.after(() => { delete globalThis.ImageData; delete globalThis.document; });

function on2D({ W = 320, H = 260, dpr = 2, measure = true } = {}) {
  const canvas = fakeCanvas(), R = create2D(canvas);
  R.resize(W, H, dpr);
  const geo = S.circle(W / 2, H / 2, 110);
  R.setGeometry(geo);
  R.setDay(prep);
  R.exposeAll();
  if (measure) R.measure();
  const since = (mark, op, c = canvas) => log.slice(mark).filter((e) => e.op === op && e.c === c);
  return { R, canvas, geo, W, H, dpr, since };
}

test('create2D: the GL renderer\'s API and film', () => {
  const { R, geo, W, H } = on2D({ measure: false });
  assert.equal(R.kind, '2d');
  for (const k of ['resize', 'setGeometry', 'setPage', 'setFade', 'setDay', 'clearFilm', 'accumulate', 'exposeAll', 'exposeLo', 'setSort', 'measure', 'heads', 'highlight', 'show', 'dispose', 'lost']) {
    assert.equal(typeof R[k], 'function', k);
  }
  assert.deepEqual(R.film, filmLayout(geo, W, H));
  const E = R.measure();
  assert.ok(E > 0 && Number.isFinite(E));
  R.exposure = 0.5;
  assert.equal(R.exposure, 0.5);
});

test('create2D: the time-lapse has no page fade; the page\'s fade when set', () => {
  const { R, H, since } = on2D({ measure: false });
  for (const f of [1.1, undefined, 1]) {
    R.setFade(f);
    const mark = log.length;
    R.show();
    assert.equal(since(mark, 'createLinearGradient').length, 0, `setFade(${f})`);
  }
  R.setFade(0.8);
  const mark = log.length;
  R.show();
  const g = since(mark, 'createLinearGradient');
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].a, [0, 0.8 * H, 0, H]);
});

test('create2D: the develop shows the day up to the hand, then all of it', () => {
  const { R, geo, W, H, since } = on2D();
  R.clearFilm();
  let mark = log.length;
  R.show();
  assert.equal(since(mark, 'clip').length, 0);
  assert.equal(since(mark, 'drawImage').length, 1, 'the sky alone');
  R.accumulate([0], 1, 0, 360);
  mark = log.length;
  R.show();
  const arc = since(mark, 'arc');
  assert.equal(since(mark, 'clip').length, 1);
  assert.deepEqual(arc[0].a, [geo.cx, geo.cy, Math.hypot(W, H), -Math.PI / 2, -Math.PI / 2 + Math.PI / 2]);
  R.exposeAll();
  mark = log.length;
  R.show();
  assert.equal(since(mark, 'clip').length, 0);
  assert.equal(since(mark, 'drawImage').length, 2, 'sky and photograph');
});

test('create2D: the token view rings the head over the token\'s light; hovering lights it without a ring', () => {
  const { R, geo, dpr, since } = on2D();
  const V = S.TOKEN_VIEW, i = QUIET_LP, h = headAt(prep, geo, i, 0);
  R.highlight(i);
  const ringsAt = (mark) => since(mark, 'arc').filter((e) => e.a[0] === h.x && e.a[1] === h.y);
  const patchAt = (mark) => since(mark, 'drawImage').filter((e) => e.a.length === 3 && e.a[1] <= h.x && h.x <= e.a[1] + e.a[0].width && e.a[2] <= h.y && h.y <= e.a[2] + e.a[0].height && e.a[0].width < 200);
  let mark = log.length;
  R.show({ dim: V.dim });
  let rings = ringsAt(mark);
  assert.equal(rings.length, 1);
  near(rings[0].a[2], V.ring * dpr);
  const stroke = since(mark, 'stroke')[0];
  assert.match(stroke.state.strokeStyle, new RegExp(`,${V.ringAlpha.toFixed(3)}\\)$`));
  near(stroke.state.lineWidth, V.ringWidth * dpr);
  assert.equal(patchAt(mark).length, 1, 'the token\'s light and head');
  mark = log.length;
  R.show({ dim: V.dim, echo: 0.5 });
  rings = ringsAt(mark);
  assert.deepEqual(rings.map((e) => e.a[2]), [V.ring * dpr, focusMarks(dpr, 1, 0.5).echoRadius]);
  for (const opts of [{ dim: 1 }, { dim: V.dim, ring: false }]) {
    mark = log.length;
    R.show(opts);
    assert.equal(ringsAt(mark).length, 0, JSON.stringify(opts));
    assert.equal(patchAt(mark).length, 1, JSON.stringify(opts));
  }
  R.highlight(-1);
  mark = log.length;
  R.show({ dim: V.dim });
  assert.equal(ringsAt(mark).length, 0);
});

test('create2D: heads meet by lighten on their own layer, then screen on (no pile-up into a bar)', () => {
  const { R, canvas, since } = on2D();
  const t = 900, list = [];
  for (let i = 0; i < prep.n; i++) if (prep.t1[i] >= 0 && prep.born[i] <= t && prep.t1[i] >= t) list.push(i);
  assert.ok(list.length > 20);
  R.heads(Int32Array.from(list), list.length, t);
  const mark = log.length;
  R.show();
  const onLayer = log.slice(mark).filter((e) => e.op === 'drawImage' && e.c !== canvas);
  assert.ok(onLayer.length >= 20);
  assert.ok(onLayer.every((e) => e.state.globalCompositeOperation === 'lighten'));
  const last = since(mark, 'drawImage').at(-1);
  assert.equal(last.state.globalCompositeOperation, 'screen');
  assert.equal(last.state.globalAlpha, 1);
  // While the shutter opens, the heads fade in with the rest (as GL's u_open).
  const mark2 = log.length;
  R.show({ open: 0.5 });
  assert.equal(since(mark2, 'drawImage').at(-1).state.globalAlpha, 0.5);
});

test('create2D: the landing beat fades in the photograph lit by the selection alone', () => {
  const { R, canvas, since } = on2D();
  assert.equal(typeof R.select, 'function');
  let mark = log.length;
  R.show({ only: 1 });
  const plain = since(mark, 'drawImage', canvas).length;
  R.select(pastList(prep));
  mark = log.length;
  R.show({ only: 0 });
  assert.equal(since(mark, 'drawImage', canvas).length, plain, 'no beat: the photograph as it is');
  mark = log.length;
  R.show({ only: 0.5 });
  const drawn = since(mark, 'drawImage', canvas);
  assert.equal(drawn.length, plain + 1, 'the beat\'s frame over the photograph');
  assert.equal(drawn.at(-1).state.globalAlpha, 0.5);
  R.select(null);
  mark = log.length;
  R.show({ only: 1 });
  assert.equal(since(mark, 'drawImage', canvas).length, plain, 'the selection dropped');
  // The selection's film holds only the selected trails.
  const { gF, FW, FH } = filmSpace(S.circle(160, 130, 110), 320, 260);
  const mask = new Uint8Array(prep.n);
  const all = splatDay(prep, 0, gF, FW, FH), none = splatDay(prep, 0, gF, FW, FH, undefined, mask);
  assert.ok(all.some((v) => v > 0));
  assert.ok(none.every((v) => v === 0));
});
