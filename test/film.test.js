import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY, DEVELOP, TOKEN_VIEW, activityCurve, pointAt, posterGeometry, radiusOf, sideGeometry, supersampleFor } from '../public/style.js';
import { Film, blur, blurSmall, finish, percentileLit, sampleRow, toneMapFilm } from '../src/render/film.js';
import { TOKEN_WHITE, developDay, developToken, drawTrail, filmRect, tokenLight } from '../src/render/exposure.js';

const sum = (a) => a.reduce((s, v) => s + v, 0);
const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('a bilinear splat keeps its energy', () => {
  const f = new Film(10, 10);
  f.add(4.3, 5.7, 1, 2, 3);
  near(sum(f.buf.filter((_, i) => i % 3 === 0)), 1, 1e-6);
  near(sum(f.buf.filter((_, i) => i % 3 === 2)), 3, 1e-6);
  f.add(-5, 2, 1, 1, 1); // off the film: ignored
  near(sum(f.buf), 6, 1e-6);
});

test('blur keeps energy and spreads a point symmetrically', () => {
  for (const sigma of [0.5, 0.7, 2, 5]) {
    const w = 61, h = 61, f = new Film(w, h);
    f.buf[(30 * w + 30) * 3] = 100;
    const b = blur(f.buf, w, h, sigma);
    near(sum(b), 100, 1e-3);
    const at = (x, y) => b[(y * w + x) * 3];
    near(at(28, 30), at(32, 30), 1e-4);
    near(at(30, 27), at(30, 33), 1e-4);
    assert.ok(at(30, 30) > at(31, 30));
    // The spread matches the sigma (second moment along x).
    let m2 = 0;
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) m2 += at(x, y) * (x - 30) ** 2;
    near(Math.sqrt(m2 / 100), sigma, sigma < 1 ? 0.05 : sigma * 0.12);
  }
});

test('reduced-resolution blur matches a full blur closely', () => {
  const w = 160, h = 120, f = new Film(w, h);
  for (let k = 0; k < 40; k++) f.add(20 + k * 3, 30 + (k % 7) * 9, 5, 4, 3);
  const exact = blur(f.buf, w, h, 12);
  const small = blurSmall(f.buf, w, h, 12);
  assert.ok(small.f > 1);
  const row = new Float32Array(w * 3);
  let err = 0, mag = 0;
  for (let y = 0; y < h; y++) {
    sampleRow(small, y, w, row);
    for (let i = 0; i < row.length; i++) { err += Math.abs(row[i] - exact[y * w * 3 + i]); mag += exact[y * w * 3 + i]; }
  }
  assert.ok(err / mag < 0.08, `relative error ${err / mag}`);
});

test('percentile of lit pixels ignores the dark ones', () => {
  const buf = new Float32Array(300);
  for (let i = 0; i < 10; i++) buf[i * 3] = buf[i * 3 + 1] = buf[i * 3 + 2] = i + 1;
  near(percentileLit(buf, 0.5, 1), 6, 1e-6);
  near(percentileLit(new Float32Array(30), 0.5, 1), 0, 0);
});

test('develop: tone map stays in range, finish is deterministic and adds the sky', () => {
  const g = sideGeometry(200, 120);
  const f = new Film(200, 120);
  for (let k = 0; k < 400; k++) f.add(40 + (k % 100), 30 + (k % 50), 3, 2, 1);
  const { lin, E } = toneMapFilm(f, { ...DEVELOP, softSigma: 0.7, midSigma: 2, wideSigma: 6 });
  assert.ok(E > 0);
  // Saturated channels may pass 1 before the sRGB encode clips them; never negative.
  for (const v of lin) assert.ok(v >= 0 && v < 2);
  const a = finish(lin, null, 200, 120, g), b = finish(lin, null, 200, 120, g);
  assert.ok(a.equals(b));
  const dark = finish(new Float32Array(200 * 120 * 3), null, 200, 120, g, DEVELOP, { grain: false });
  const o = (5 * 200 + 100) * 3;
  assert.ok(dark[o + 2] > dark[o], 'the sky is blue-black');
});

test('trails: a token is drawn from birth to its last transaction, unread tokens are not', () => {
  const g = posterGeometry(400);
  const model = { n: 2, born: [0, 600], end: [3600, -1], past: [0, 0], group: [0, 2], grad: [-1, -1], tx: [50, 3], act: [[0, 10], []], sky: [600, 300] };
  const f = new Film(400, 500);
  const arc = drawTrail(f, g, model, 0);
  assert.ok(arc);
  assert.equal(drawTrail(f, g, model, 1), null);
  // At the token's sky place, whatever its transaction count.
  near(arc.rad, radiusOf(600, g.rIn, g.rOut), 1e-9);
  let e = 0, er = 0;
  for (let y = 0; y < 500; y++) for (let x = 0; x < 400; x++) {
    const v = f.buf[(y * 400 + x) * 3];
    e += v; er += v * Math.hypot(x - g.cx, y - g.cy);
  }
  near(er / e, arc.rad, 0.5);
  // Light only in the first quarter turn (top right).
  let tl = 0, tr = 0;
  for (let y = 0; y < g.cy; y++) for (let x = 0; x < 400; x++) {
    const v = f.buf[(y * 400 + x) * 3];
    if (x < g.cx - 2) tl += v; else tr += v;
  }
  assert.ok(tr > 0 && tl === 0);
  const rect = filmRect(g, 400, 500);
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= 400 && rect.y + rect.h <= 500);
  // A small circle is exposed larger and scaled down: the light still covers the same rect.
  assert.ok(supersampleFor(g) > 1);
  const day = developDay(model, g, 400, 500);
  assert.equal(day.lin.length, rect.w * rect.h * 3);
  assert.ok(day.lin.some((v) => v > 0));
});

test('token view: a trail is lit by its own activity on one scale, over a thin floor line (review V4, as the web)', () => {
  // The web's one scale (public/gl.js tokenLight): the line's centre at perRate x brightness, the floor
  // line at floorLevel after the tone map; never the token's own percentile.
  const col = [0.4, 0.5, 0.6], lit = tokenLight(1.5, col);
  near(lit.E, TOKEN_VIEW.perRate * 1.5 * Math.sqrt(2 * Math.PI), 1e-12);
  const Y = 0.2126 * col[0] + 0.7152 * col[1] + 0.0722 * col[2];
  near(1 - Math.exp(-lit.E * Y * lit.floorLight / (lit.floorWidth * Math.sqrt(2 * Math.PI))), TOKEN_VIEW.floorLevel, 1e-9);
  assert.ok(lit.floorWidth < 1.5 && TOKEN_WHITE > 0 && TOKEN_WHITE < 1);
  // Two tokens at the same place over the same 14 hours: three transactions at birth, or busy all along.
  const W = 1200, H = 630, g = sideGeometry(W, H);
  const bins = 168;
  const busyAct = [];
  for (let b = 0; b < bins; b++) busyAct.push(b, 5 * ACTIVITY.rateCap);
  const model = { n: 2, born: [600, 600], end: [9000, 9000], past: [0, 0], group: [0, 0], grad: [-1, -1], tx: [3, 25000], sky: [700, 700], act: [[0, 3], busyAct] };
  const quiet = developToken(model, 0, g, W, H), busy = developToken(model, 1, g, W, H);
  // Brightest display light within 3 px of the trail at time t.
  const at = (tok, t) => {
    const [x, y] = pointAt(g, t, radiusOf(700, g.rIn, g.rOut));
    let best = 0;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const px = Math.round(x) + dx - tok.rect.x, py = Math.round(y) + dy - tok.rect.y;
      const o = (py * tok.rect.w + px) * 3;
      best = Math.max(best, 0.2126 * tok.lin[o] + 0.7152 * tok.lin[o + 1] + 0.0722 * tok.lin[o + 2]);
    }
    return best;
  };
  const mid = 4800;
  // Not normalised to a near-empty trail: its quiet hours stay faint, a busy trail is bright...
  assert.ok(at(busy, mid) > 0.4, `busy ${at(busy, mid)}`);
  assert.ok(at(quiet, mid) < at(busy, mid) / 3, `quiet ${at(quiet, mid)} vs busy ${at(busy, mid)}`);
  // ...but still visible (the floor line), and brighter where it traded.
  assert.ok(at(quiet, mid) > 0.6 * TOKEN_VIEW.floorLevel, `floor ${at(quiet, mid)}`);
  assert.ok(at(quiet, 620) > at(quiet, mid) * 1.2, `birth ${at(quiet, 620)} vs ${at(quiet, mid)}`);
  // A fixed exposure: ten times the burst at birth brightens the birth and leaves the quiet hours as they were.
  const louder = developToken({ ...model, act: [[0, 30], busyAct] }, 0, g, W, H);
  near(at(louder, mid), at(quiet, mid), 1e-6);
  assert.ok(at(louder, 620) > at(quiet, 620), `louder birth ${at(louder, 620)} vs ${at(quiet, 620)}`);
  // A move to PumpSwap after midnight (capped at 14400 in the model) does not turn the day's trail blue.
  const late = { ...model, end: [14400, 14400], past: [1, 1], grad: [14400, -1] };
  const f1 = new Film(W, H), f2 = new Film(W, H);
  drawTrail(f1, g, late, 0);
  drawTrail(f2, g, { ...late, grad: [-1, -1] }, 0);
  assert.deepEqual(f1.buf, f2.buf);
});
