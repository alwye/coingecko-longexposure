import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ACTIVITY, DEVELOP, GLSL, GROUPS, HEX, KEY, LINEAR, PLACE_MAX, RIN_RATIO, TENTHS_PER_DAY, TEXT, ATLAS_CHARS,
  activityCurve, angleOf, brightnessAt, developFor, fitGeometry, fnv1a32, groupColour, groupHex, hexToLinear,
  linearToSrgb, pointAt, posterGeometry, radiusOf, sideGeometry, skyAt, skyOf, srgbToLinear, supersampleFor, toneMap,
  tokenRadius, trailSpan, venueName, vignetteAt, dimLight, TOKEN_VIEW,
} from '../public/style.js';
import * as style from '../public/style.js';
import { skyOf as daySkyOf } from '../src/day.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('style.js is pure ESM: no imports, no DOM or Node globals, no side effects', () => {
  const src = fs.readFileSync(new URL('../public/style.js', import.meta.url), 'utf8');
  const code = src.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /^\s*import\s/m);
  assert.doesNotMatch(code, /\brequire\(|\bprocess\.|\bdocument\b|\bwindow\b|\bglobalThis\b|\bBuffer\b|\bconsole\./);
});

test('colours: hex to linear and back', () => {
  assert.deepEqual(hexToLinear('#000000'), [0, 0, 0]);
  assert.deepEqual(hexToLinear('#ffffff'), [1, 1, 1]);
  for (let c = 0; c <= 255; c += 17) near(Math.round(linearToSrgb(srgbToLinear(c)) * 255), c, 0);
  for (const [k, hex] of Object.entries(HEX)) assert.deepEqual(LINEAR[k], hexToLinear(hex));
  assert.equal(HEX.pump, '#ff9f55');
  assert.equal(HEX.launchpad, '#ffd08a');
  assert.equal(HEX.moved, '#a9c8ff');
  assert.equal(HEX.direct, '#eef0ff');
});

test('groupColour: pump turns to the PumpSwap colour after its move; other groups do not change', () => {
  assert.deepEqual(GROUPS, ['pump', 'launchpad', 'direct']);
  assert.equal(groupColour(0, false), LINEAR.pump);
  assert.equal(groupColour('pump', true), LINEAR.moved);
  assert.equal(groupColour(1, false), LINEAR.launchpad);
  assert.equal(groupColour(1, true), LINEAR.launchpad);
  assert.equal(groupColour(2, true), LINEAR.direct);
  assert.equal(groupHex('pump', true), HEX.moved);
  assert.deepEqual(KEY.map((k) => k.hex), [HEX.pump, HEX.moved, HEX.launchpad, HEX.direct]);
});

test('angleOf: 0 at the top, clockwise, one turn a day', () => {
  near(angleOf(0), 0);
  near(angleOf(3600), Math.PI / 2);
  near(angleOf(TENTHS_PER_DAY), 2 * Math.PI);
  const g = posterGeometry(2400);
  const [x0, y0] = pointAt(g, 0, 100);
  near(x0, g.cx); near(y0, g.cy - 100);
  const [x6, y6] = pointAt(g, 3600, 100);
  near(x6, g.cx + 100, 1e-9); near(y6, g.cy, 1e-9);
});

test('geometry for any canvas size', () => {
  const p = posterGeometry(2400);
  near(p.rIn / p.rOut, RIN_RATIO);
  near(p.cx, 1200);
  for (const [W, H] of [[1200, 630], [600, 315], [1080, 1350]]) {
    const s = sideGeometry(W, H);
    assert.ok(s.cy - s.rOut >= 0 && s.cy + s.rOut <= H && s.cx - s.rOut >= 0 && s.cx + s.rOut <= W);
    const f = fitGeometry(W, H);
    assert.ok(f.rOut <= Math.min(W, H) / 2);
    near(f.scale, f.rOut / p.rOut * p.scale, 1e-9);
  }
  const d = developFor(sideGeometry(1200, 630));
  assert.ok(d.wideSigma < DEVELOP.wideSigma && d.midSigma < DEVELOP.midSigma);
  near(developFor({ scale: 1 }).wideSigma, DEVELOP.wideSigma);
});

test('radiusOf: linear from the inner to the outer radius over 0..1000 (SPEC change 1)', () => {
  assert.equal(PLACE_MAX, 1000);
  near(radiusOf(0, 120, 1056), 120);
  near(radiusOf(1000, 120, 1056), 1056);
  near(radiusOf(500, 100, 300), 200);
  for (let v = 1; v <= 1000; v++) assert.ok(radiusOf(v, 50, 400) > radiusOf(v - 1, 50, 400));
  // The tx-based radius is gone: nothing may place a trail by its transaction count any more.
  for (const old of ['radiusUnit', 'trailRadius', 'trailGain', 'ditherOf', 'RADIUS']) assert.equal(style[old], undefined, old);
});

test('skyOf: FNV-1a of the mint, area-uniform over the ring, the same as the model\'s sky', () => {
  // FNV-1a 32-bit reference values.
  assert.equal(fnv1a32(''), 0x811c9dc5);
  assert.equal(fnv1a32('a'), 0xe40c292c);
  assert.equal(fnv1a32('foobar'), 0xbf9cf968);
  const mint = 'So11111111111111111111111111111111111111112';
  assert.equal(skyOf(mint), Math.round(1000 * Math.sqrt(fnv1a32(mint) / 2 ** 32)));
  for (const m of [mint, '2V1VcRzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz5Upump', '']) assert.equal(skyOf(m), daySkyOf(m));
  // Area-uniform: the share of tokens inside value v grows as (v / 1000)^2.
  let inner = 0, n = 20000;
  for (let i = 0; i < n; i++) {
    const v = skyOf(`mint${i}pump`);
    assert.ok(Number.isInteger(v) && v >= 0 && v <= 1000);
    if (v <= 500) inner++;
  }
  near(inner / n, 0.25, 0.02);
  // tokenRadius reads the model's sky (default) or order array.
  const g = posterGeometry(2400);
  const model = { born: [10, 20], end: [50, 60], tx: [3, 9], sky: [0, 1000], order: [1000, 250] };
  near(tokenRadius(g, model, 0), g.rIn);
  near(tokenRadius(g, model, 1), g.rOut);
  near(tokenRadius(g, model, 1, 'order'), radiusOf(250, g.rIn, g.rOut));
});

test('supersampleFor: the poster is exposed as is, small circles at a whole multiple', () => {
  assert.equal(supersampleFor(posterGeometry(2400)), 1);
  const og = supersampleFor(sideGeometry(1200, 630));
  assert.ok(Number.isInteger(og) && og >= 2 && og <= DEVELOP.maxSupersample);
  assert.equal(supersampleFor({ scale: 0.01 }), DEVELOP.maxSupersample);
});

test('activityCurve: rate spread over 5-minute bins, 5-minute afterglow, floor, capped rate', () => {
  const lift = (g) => Math.min(g, ACTIVITY.rateCap) ** ACTIVITY.gamma;
  const empty = activityCurve([], 10);
  assert.ok(empty.length >= 11);
  for (const v of empty) near(v, ACTIVITY.floor, 1e-6);
  // 10 transactions in bin 1 (minutes 5-9): rate 2 a minute, then decays from minute 10.
  const c = activityCurve([1, 10], 30);
  for (let m = 0; m < 5; m++) near(c[m], ACTIVITY.floor, 1e-6);
  for (let m = 5; m < 10; m++) near(c[m], ACTIVITY.floor + lift(2), 1e-6);
  for (let m = 10; m < 20; m++) near(c[m], ACTIVITY.floor + lift(2 * Math.exp(-(m - 9) / 5)), 1e-5);
  // A later busy bin takes over from the afterglow.
  const d = activityCurve([0, 5, 2, 50], 20);
  near(d[0], ACTIVITY.floor + lift(1), 1e-6);
  near(d[10], ACTIVITY.floor + lift(10), 1e-6);
  // Busier than rateCap a minute draws as bright as rateCap.
  const busy = activityCurve([0, 5 * ACTIVITY.rateCap * 4], 5);
  near(busy[0], ACTIVITY.floor + ACTIVITY.rateCap ** ACTIVITY.gamma, 1e-6);
  assert.ok(lift(3) > lift(2) && lift(2) > lift(1), 'brighter with more transactions');
  // Interpolation.
  near(brightnessAt(c, 4.5), (c[4] + c[5]) / 2, 1e-6);
  near(brightnessAt(c, -3), c[0]);
  near(brightnessAt(c, 1e6), c[c.length - 1]);
  // Bins beyond the requested span are ignored rather than overflowing.
  assert.ok(activityCurve([400, 9], 3).every((v) => Math.abs(v - ACTIVITY.floor) < 1e-6));
});

test('trailSpan: unread tokens draw nothing, a one-trade token draws a short dash, midnight caps', () => {
  const m = { born: [100, 100, 14000, 50], end: [-1, 100, 14400, 900] };
  assert.equal(trailSpan(m, 0), null);
  assert.deepEqual(trailSpan(m, 1), { t0: 100, t1: 100 + ACTIVITY.minSpanTenths });
  assert.deepEqual(trailSpan(m, 2), { t0: 14000, t1: 14400 });
  assert.deepEqual(trailSpan(m, 3), { t0: 50, t1: 900 });
});

test('toneMap keeps hue in the mid-tones and blends highlights to white', () => {
  const out = [0, 0, 0];
  const [r, g, b] = LINEAR.pump;
  toneMap(r * 0.01, g * 0.01, b * 0.01, 1, out);
  near(out[1] / out[0], g / r, 1e-6);
  toneMap(r * 100, g * 100, b * 100, 1, out);
  assert.ok(out[2] / out[0] > (b / r) * 3, 'highlights move toward white');
  toneMap(0, 0, 0, 1, out);
  assert.deepEqual(out, [0, 0, 0]);
  const sky = skyAt(0, [0, 0, 0]);
  assert.deepEqual(sky, [...LINEAR.skyTop]);
  near(vignetteAt(100, 100, { cx: 100, cy: 100 }, 1000), 1);
  assert.ok(vignetteAt(1000, 100, { cx: 100, cy: 100 }, 1000) < 1);
});

test('GLSL carries the same constants as the JS tone map', () => {
  assert.match(GLSL.toneMap, new RegExp(String(DEVELOP.highlightStart)));
  assert.match(GLSL.toneMap, new RegExp(String(DEVELOP.highlightMix)));
  assert.match(GLSL.vignette, new RegExp(String(DEVELOP.vignette)));
  assert.match(GLSL.sky, /vec3\(/);
  assert.match(GLSL.toSrgb, /12\.92/);
});

test('text styles and atlas characters', () => {
  for (const [name, s] of Object.entries(TEXT)) {
    assert.ok(s.font === 'serif' || s.font === 'sans', name);
    assert.ok(Number.isInteger(s.size) && s.size > 0, name);
    assert.match(s.hex, /^#[0-9a-f]{6}$/i, name);
  }
  for (const ch of 'Powered by Coingecko API · 00:00–24:00 → °×') assert.ok(ATLAS_CHARS.includes(ch), ch);
  assert.equal(venueName('pump-fun'), 'pump.fun');
  assert.equal(venueName('something-new'), 'something-new');
});

test('dimLight: the share of perceived brightness kept, as a factor on display-linear light', () => {
  for (const s of [1, 1.5, NaN]) assert.equal(dimLight(s), 1, String(s));
  assert.equal(dimLight(0), 0);
  assert.equal(dimLight(-1), 0);
  near(dimLight(0.25), 0.25 ** 2.2, 1e-12);
  // To the eye (sRGB) the lit part of the photograph keeps about that share of its brightness.
  for (const v of [0.5, 1]) for (const s of [0.25, 0.5]) near(linearToSrgb(v * dimLight(s)) / linearToSrgb(v), s, 0.03);
  for (let s = 0.05; s < 1; s += 0.05) assert.ok(dimLight(s) > dimLight(s - 0.05));
});

test('TOKEN_VIEW: one scale for the web token view, a thin floor line, the day dimmed', () => {
  const V = TOKEN_VIEW;
  assert.ok(V.dim > 0 && V.dim < 1);
  assert.ok(V.perRate > 0);
  assert.ok(V.floorLevel > 0 && V.floorLevel < 1);
  assert.ok(V.floorWidth > 0 && V.floorWidth <= 1, 'the floor line is no wider than the trail');
  // On that scale a busy stretch (rateCap) burns near white and a quiet one (the floor) stays under the floor line.
  assert.ok(1 - Math.exp(-V.perRate * ACTIVITY.rateCap) > 0.9);
  assert.ok(1 - Math.exp(-V.perRate * ACTIVITY.floor) < V.floorLevel);
});
