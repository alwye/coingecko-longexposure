// Pure helpers of the browser's light engine (public/gl.js), on the committed sample day.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as S from '../public/style.js';
import {
  DAY, prepareDay, setSortUnits, rankPlaces, sortEase, Sweep, counters, handSpeed, viewGeometry,
  gaussTaps, filmLayout, brightness, trailPercentile, DEVELOP_SECONDS, HEADS,
  headAt, lightColour, tokenLight, focusMarks, fadeSpan, SHOW_SHADER, createGL, BEAT, beatAt, pastList,
} from '../public/gl.js';

const model = JSON.parse(fs.readFileSync(new URL('./fixtures/day-sample.json', import.meta.url), 'utf8'));
const prep = prepareDay(model);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b} (eps ${eps})`);
// Sample tokens: quiet (2 transactions over 14 hours), busy launchpad, busy pump.fun that moved to PumpSwap.
const QUIET = 84, BUSY = 1071, MOVED = 434;

test('the sample day is real data with its source', () => {
  assert.match(model._source, /6 Dec 2026/);
  assert.equal(prep.n, model.n);
});

test('prepareDay: minutes, places and reads follow the model', () => {
  let read = 0;
  for (let i = 0; i < model.n; i++) {
    assert.equal(prep.born[i], Math.fround(model.born[i] / 10));
    assert.ok(Math.abs(prep.sky[i] - S.radiusOf(model.sky[i], 0, 1)) < 1e-6, 'sky place');
    assert.ok(Math.abs(prep.order[i] - model.order[i] / 1000) < 1e-6, 'sorted place');
    assert.equal(prep.unit[i], prep.sky[i], 'the sky is the default view');
    const span = S.trailSpan(model, i);
    if (!span) { assert.equal(prep.t1[i], -1); assert.equal(prep.end[i], -1); continue; }
    read++;
    assert.equal(prep.t1[i], Math.fround(span.t1 / 10));
    assert.ok(prep.t1[i] >= prep.born[i] && prep.t1[i] <= DAY);
    assert.equal(prep.end[i], Math.fround(Math.min(14400, model.end[i]) / 10));
  }
  assert.equal(prep.read, read);
});

test('prepareDay: brightness is the style curve along each trail', () => {
  for (const i of [0, 7, 100, 1000, model.n - 1]) {
    if (prep.t1[i] < 0 || !prep.curveLen[i]) continue;
    const curve = S.activityCurve(model.act[i], (S.trailSpan(model, i).t1 - model.born[i]) / 10);
    for (const dm of [0, 0.5, 3.25, 9]) {
      const m = prep.born[i] + dm;
      if (m > prep.t1[i]) continue;
      assert.ok(Math.abs(brightness(prep, i, m) - S.brightnessAt(curve, dm)) < 1e-5, `token ${i} at +${dm} min`);
    }
  }
});

test('prepareDay: a day without sky or order still gets places', () => {
  const old = { ...model, sky: undefined, order: undefined };
  const p = prepareDay(old);
  for (let i = 0; i < p.n; i++) {
    assert.ok(p.sky[i] >= 0 && p.sky[i] <= 1);
    assert.ok(p.order[i] >= 0 && p.order[i] <= 1);
  }
  // Sorted by transactions: more transactions never sit further in.
  const idx = Array.from({ length: p.n }, (_, i) => i).sort((a, b) => model.tx[a] - model.tx[b] || a - b);
  for (let k = 1; k < idx.length; k++) assert.ok(p.order[idx[k]] >= p.order[idx[k - 1]]);
});

test('trailPercentile: a quantile of the token\'s own curve, never under the floor', () => {
  let seen = 0;
  for (let i = 0; i < prep.n && seen < 200; i++) {
    const len = prep.curveLen[i];
    if (!len) { assert.equal(trailPercentile(prep, i, 0.98), prep.floor); continue; }
    seen++;
    const c = Array.from(prep.curves.subarray(prep.curveOff[i], prep.curveOff[i] + len)).sort((a, b) => a - b);
    assert.equal(trailPercentile(prep, i, 0), Math.max(prep.floor, c[0]));
    assert.equal(trailPercentile(prep, i, 1), Math.max(prep.floor, c[len - 1]));
    const p98 = trailPercentile(prep, i, 0.98);
    assert.ok(p98 >= trailPercentile(prep, i, 0.5) && p98 <= Math.max(prep.floor, c[len - 1]));
  }
  assert.ok(seen > 0);
});

test('rankPlaces: area-uniform ranks from 0 to 1000, ties by index', () => {
  assert.deepEqual(rankPlaces([5, 1, 5, 0, 9]), [707, 500, 866, 0, 1000]);
  assert.deepEqual(rankPlaces([3]), [0]);
});

test('setSortUnits and sortEase move every trail from the sky to its sorted place', () => {
  const p = prepareDay(model);
  setSortUnits(p, 1);
  for (let i = 0; i < p.n; i++) assert.equal(p.unit[i], p.order[i]);
  setSortUnits(p, 0.5);
  for (let i = 0; i < p.n; i++) assert.ok(Math.abs(p.unit[i] - (p.sky[i] + p.order[i]) / 2) < 1e-6);
  assert.equal(sortEase(0), 0);
  assert.equal(sortEase(1), 1);
  assert.equal(sortEase(0.5), 0.5);
  assert.ok(sortEase(0.1) < 0.1 && sortEase(0.9) > 0.9, 'slow out of one, slow into the other');
  assert.equal(sortEase(-1), 0);
  assert.equal(sortEase(2), 1);
});

test('Sweep lists exactly the trails alive in a window (plus the heads fade)', () => {
  const sw = new Sweep(prep);
  let t = 0;
  while (t < DAY) {
    const t1 = Math.min(DAY, t + 7.3);
    const n = sw.advance(t, t1);
    const got = new Set(Array.from(sw.list.subarray(0, n)));
    for (let i = 0; i < prep.n; i++) {
      const want = prep.t1[i] >= 0 && prep.born[i] <= t1 && prep.t1[i] + HEADS.outMinutes >= t;
      assert.equal(got.has(i), want, `token ${i} in [${t}, ${t1}]`);
    }
    t = t1;
  }
});

test('counters: born so far and trading now match a direct count', () => {
  const c = counters(prep);
  for (const m of [0, 1, 59.9, 360, 721.3, 1200, 1439.9, 1440]) {
    let born = 0, alive = 0;
    for (let i = 0; i < prep.n; i++) {
      if (prep.born[i] <= m) born++;
      const tm = Math.floor(m * 10);
      if (prep.end[i] >= 0 && Math.round(prep.born[i] * 10) <= tm && Math.min(14400, Math.round(prep.end[i] * 10)) >= tm) alive++;
    }
    assert.equal(c.bornBy(m), born, `born by ${m}`);
    assert.equal(c.aliveAt(m), alive, `alive at ${m}`);
  }
  assert.equal(c.bornBy(DAY), prep.n);
});

test('handSpeed: the hand eases in, eases out, and takes about the develop time', () => {
  let t = 0, tau = 0;
  const dt = 1 / 60;
  while (t < DAY && tau < 60) { tau += dt; t = Math.min(DAY, t + handSpeed(tau, DAY - t) * dt); }
  assert.ok(tau > DEVELOP_SECONDS * 0.95 && tau < DEVELOP_SECONDS * 1.25, `took ${tau.toFixed(1)} s`);
  assert.ok(handSpeed(0, DAY) < handSpeed(3, DAY) / 10, 'starts slowly');
  assert.ok(handSpeed(10, 1) < handSpeed(10, DAY) / 2, 'lands slowly');
});

test('viewGeometry: the circle fits the stage with room for the dial', () => {
  const d = viewGeometry(1440, 900);
  assert.equal(d.phone, false);
  assert.equal(d.cx, 720);
  assert.ok(d.cy - d.rOut >= 60 && d.cy + d.rOut <= 900 - 100);
  assert.ok(Math.abs(d.rIn / d.rOut - S.RIN_RATIO) < 1e-9);
  const p = viewGeometry(390, 844, 120);
  assert.equal(p.phone, true);
  assert.ok(p.cx - p.rOut >= 20 && p.cx + p.rOut <= 370, 'fits the width');
  assert.ok(p.cy - p.rOut >= 120, 'under the header');
});

test('gaussTaps: weights of a two-sided blur add up to one', () => {
  for (const s of [0.5, 2.5, 7, 40]) {
    const { W, O } = gaussTaps(s);
    assert.equal(O[0], 0);
    const sum = W[0] + 2 * W.slice(1).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `sigma ${s}: ${sum}`);
    assert.ok(W.length <= 16);
  }
});

test('filmLayout: the film covers the circle and its bloom, finer when the circle is small', () => {
  const big = S.circle(1440, 860, 732);
  const fb = filmLayout(big, 2880, 1800);
  assert.equal(fb.f, S.supersampleFor(big));
  assert.equal(fb.f, 1);
  const small = S.circle(720, 430, 366);
  const fs2 = filmLayout(small, 1440, 900);
  assert.equal(fs2.f, S.supersampleFor(small));
  assert.ok(fs2.f >= 2, 'a small circle is exposed larger');
  for (const [g, f, W, H] of [[big, fb, 2880, 1800], [small, fs2, 1440, 900]]) {
    assert.ok(f.x >= 0 && f.y >= 0 && f.x + f.w <= W && f.y + f.h <= H, 'inside the canvas');
    assert.ok(f.x <= g.cx - g.rOut && f.x + f.w >= g.cx + g.rOut, 'covers the circle across');
    assert.ok(f.y <= g.cy - g.rOut && f.y + f.h >= g.cy + g.rOut, 'covers the circle down');
    assert.ok(Number.isInteger(f.x) && Number.isInteger(f.w), 'whole pixels');
  }
});

// ---------------------------------------------------------------- the token view (pure helpers)

test('headAt: the end of the trail at its place; null when there is no trail', () => {
  const g = S.circle(500, 400, 300);
  for (const i of [QUIET, BUSY, MOVED]) {
    for (const s of [0, 0.5, 1]) {
      const h = headAt(prep, g, i, s);
      const r = g.rIn + (g.rOut - g.rIn) * (prep.sky[i] + (prep.order[i] - prep.sky[i]) * s);
      const [x, y] = S.pointAt(g, prep.t1[i] * 10, r);
      near(h.x, x, 1e-6); near(h.y, y, 1e-6); near(h.r, r, 1e-9);
      assert.equal(h.t, prep.t1[i]);
    }
  }
  // By default the token's current place.
  const p = prepareDay(model);
  setSortUnits(p, 1);
  assert.deepEqual(headAt(p, g, BUSY), headAt(p, g, BUSY, 1));
  const unread = { ...prep, t1: Float32Array.from(prep.t1) };
  unread.t1[QUIET] = -1;
  for (const [pp, i] of [[unread, QUIET], [prep, -1], [prep, prep.n], [null, 0]]) assert.equal(headAt(pp, g, i), null);
});

test('lightColour: the group colour, mixed 55% toward white unless asked not to', () => {
  assert.deepEqual(lightColour(1, false, false), [...S.LINEAR.launchpad]);
  const w = lightColour(0, true);
  for (let k = 0; k < 3; k++) near(w[k], S.LINEAR.moved[k] + (1 - S.LINEAR.moved[k]) * 0.55, 1e-12);
});

test('tokenLight: one scale for every token, from TOKEN_VIEW alone', () => {
  const V = S.TOKEN_VIEW, root = Math.sqrt(2 * Math.PI);
  for (const width of [0.85, 1.4, 2.8]) {
    for (const g of [0, 1, 2]) {
      const col = lightColour(g, false);
      const { E, floorWidth, floorLight } = tokenLight(width, col);
      // A line of sigma `width` with light b per px of arc peaks at b / (width sqrt(2 pi)): E x that is perRate x b.
      for (const b of [S.ACTIVITY.floor, 1, 10]) near((E * b) / (width * root), V.perRate * b, 1e-12);
      // The floor line (thinner) peaks at floorLevel after the tone map.
      assert.ok(floorWidth <= width);
      near(1 - Math.exp((-E * S.luminance(...col) * floorLight) / (floorWidth * root)), V.floorLevel, 1e-12);
    }
  }
  // Busier is brighter on this scale; a token's own percentile would draw both the same.
  const lit = tokenLight(1.4), peak = (i) => 1 - Math.exp(-lit.E * trailPercentile(prep, i, 0.98) / (1.4 * root));
  assert.ok(peak(BUSY) > 0.9 && peak(QUIET) < 0.1, `${peak(BUSY)} ${peak(QUIET)}`);
});

test('focusMarks: head and ring in device px, the head light set by the exposure; the echo grows and fades', () => {
  const V = S.TOKEN_VIEW;
  const a = focusMarks(1, 0.5), b = focusMarks(2, 0.5);
  for (const k of ['core', 'halo', 'ring', 'ringWidth']) near(b[k], 2 * a[k], 1e-12);
  near(a.core, V.headCore); near(a.ring, V.ring);
  near(a.coreLight * 0.5, V.headCoreGain); near(a.haloLight * 0.5, V.headHaloGain);
  assert.equal(a.ringAlpha, V.ringAlpha);
  assert.equal(a.ringRgb, V.ringHex);
  assert.equal(a.echoAlpha, 0, 'no echo unless asked');
  const e0 = focusMarks(1, 0.5, 0), e1 = focusMarks(1, 0.5, 0.5);
  near(e0.echoRadius, e0.ring); near(e0.echoAlpha, V.ringAlpha);
  assert.ok(e1.echoRadius > e0.echoRadius && e1.echoAlpha > 0 && e1.echoAlpha < e0.echoAlpha);
  assert.deepEqual(focusMarks(1, 0.5, -3), e0);
});

test('fadeSpan: no fade unless it starts above the bottom', () => {
  for (const f of [1, 1.1, 2, Infinity, NaN, undefined, null]) assert.equal(fadeSpan(f), null, String(f));
  assert.deepEqual(fadeSpan(0.8), [0.8, 1]);
  assert.deepEqual(fadeSpan(-1), [0, 1]);
});

// ---------------------------------------------------------------- createGL on a recording WebGL2 stand-in

// Enough of WebGL2 for createGL to run in Node: constants are numbers, shaders are kept, each program's
// uniforms are parsed from its sources, and every draw is recorded with the uniforms it ran with.
function fakeGL() {
  const ids = new Map();
  const K = (name) => { if (!ids.has(name)) ids.set(name, 0x1000 + ids.size); return ids.get(name); };
  const draws = [], programs = [];
  let current = null, next = 1;
  const api = {
    getExtension: (name) => (name === 'WEBGL_lose_context' ? { loseContext() {} } : {}),
    getParameter: (p) => (p === K('MAX_TEXTURE_SIZE') ? 8192 : 0),
    isContextLost: () => false,
    createProgram: () => { const p = { id: next++, shaders: [], uniforms: [], values: {} }; programs.push(p); return p; },
    createShader: (type) => ({ id: next++, type }),
    shaderSource: (s, src) => { s.src = src; },
    getShaderParameter: () => true,
    attachShader: (p, s) => { p.shaders.push(s); },
    linkProgram(p) {
      const names = new Set();
      for (const s of p.shaders) for (const m of s.src.matchAll(/uniform\s+\w+\s+(\w+)\s*(\[\s*\d+\s*\])?\s*;/g)) names.add(m[2] ? `${m[1]}[0]` : m[1]);
      p.uniforms = [...names];
    },
    getProgramParameter: (p, k) => (k === K('ACTIVE_UNIFORMS') ? p.uniforms.length : true),
    getActiveUniform: (p, k) => ({ name: p.uniforms[k] }),
    getUniformLocation: (p, name) => ({ p, name: name.replace(/\[0\]$/, '') }),
    useProgram: (p) => { current = p; },
    drawArrays: () => { draws.push({ p: current, u: { ...current.values } }); },
    drawArraysInstanced: (mode, first, count, instances) => { draws.push({ p: current, u: { ...current.values }, instances }); },
    checkFramebufferStatus: () => K('FRAMEBUFFER_COMPLETE'),
  };
  for (const s of ['1i', '1f', '2f', '3f', '4f', '1fv', '3fv']) {
    api[`uniform${s}`] = (loc, ...v) => { if (loc) loc.p.values[loc.name] = s.endsWith('v') ? Array.from(v[0]) : v; };
  }
  const gl = new Proxy(api, {
    get(t, name) {
      if (typeof name !== 'string') return undefined;
      if (name in t) return t[name];
      if (/^[A-Z0-9_]+$/.test(name)) return K(name);
      if (name.startsWith('create')) return () => ({ id: next++ });
      return () => {};
    },
  });
  // The uniforms of the last draw by the program that declares `name`.
  const last = (name) => { for (let k = draws.length - 1; k >= 0; k--) if (draws[k].p.uniforms.includes(name)) return draws[k].u; return null; };
  const source = (uniform, type) => programs.find((p) => p.uniforms.includes(uniform)).shaders.find((s) => s.type === K(type)).src;
  return { gl, draws, last, source };
}

function glOn({ W = 800, H = 600, dpr = 2 } = {}) {
  const fake = fakeGL();
  const R = createGL({ width: 0, height: 0, getContext: (kind) => (kind === 'webgl2' ? fake.gl : null) });
  assert.ok(R, 'createGL runs on the stand-in');
  R.resize(W, H, dpr);
  const geo = S.circle(W / 2, H / 2, 0.42 * H);
  R.setGeometry(geo);
  R.setDay(prep);
  return { R, geo, dpr, ...fake };
}

test('the time-lapse (no page fade) keeps its photograph: the fade is skipped, not left to smoothstep', () => {
  // GLSL leaves smoothstep(e0, e1, x) undefined for e0 >= e1. With the fade off (1.1), Metal returned 1 for
  // every pixel and the whole video was the page colour. Spec formula, for the record:
  const smoothstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  assert.equal(smoothstep(1.1, 1, 0.5), 1);
  const fades = SHOW_SHADER.split('\n').filter((l) => /smoothstep\(\s*u_fade\b/.test(l));
  assert.equal(fades.length, 1, 'one fade');
  assert.match(fades[0], /^\s*if \(u_fade < 1\.0\) c = mix\(c, u_page, smoothstep\(u_fade, 1\.0, t\)\);$/);
  const { R, last } = glOn();
  for (const [from, want] of [[1.1, null], [undefined, null], [NaN, null], [1, null], [0.8, 0.8], [-0.5, 0]]) {
    R.setFade(from);
    R.show();
    const u = last('u_fade').u_fade[0];
    if (want == null) assert.ok(u >= 1, `setFade(${from}): u_fade ${u} must switch the fade off`);
    else near(u, want, 1e-12);
  }
});

test('the token view marks the token\'s head (spot and ring) over the dimmed day; hovering does not', () => {
  const { R, geo, dpr, last } = glOn();
  const V = S.TOKEN_VIEW;
  for (const i of [QUIET, BUSY, MOVED]) {
    R.highlight(i);
    R.show({ dim: V.dim });
    const u = last('u_ring'), h = headAt(prep, geo, i, 0);
    assert.equal(u.u_hlOn[0], 1);
    near(u.u_dim[0], S.dimLight(V.dim), 1e-12);
    near(u.u_spot[0], h.x); near(u.u_spot[1], h.y);
    near(u.u_spot[2], V.headCore * dpr); near(u.u_spot[3], V.headHalo * dpr);
    near(u.u_spotE[0] * u.u_hlE[0], V.headCoreGain, 1e-9);
    near(u.u_spotE[1] * u.u_hlE[0], V.headHaloGain, 1e-9);
    const after = prep.group[i] === 0 && prep.grad[i] >= 0;
    assert.deepEqual(u.u_spotC, [...S.groupColour(prep.group[i], after)]);
    assert.deepEqual(u.u_ring, [h.x, h.y, V.ring * dpr, V.ringWidth * dpr]);
    near(u.u_ringC[3], V.ringAlpha);
    assert.equal(u.u_echo[1], 0, 'no echo unless asked');
  }
  // The card's opening pulse: an expanding, fading copy of the ring.
  R.show({ dim: V.dim, echo: 0.5 });
  let u = last('u_ring');
  const m = focusMarks(dpr, u.u_hlE[0], 0.5);
  near(u.u_echo[0], m.echoRadius); near(u.u_echo[1], m.echoAlpha);
  assert.ok(u.u_echo[1] > 0);
  // Hover: the token lit over the full photograph, no marks; ring: false hides them in the token view.
  for (const opts of [{ dim: 1 }, { dim: V.dim, ring: false }]) {
    R.show(opts);
    u = last('u_ring');
    assert.equal(u.u_hlOn[0], 1);
    assert.equal(u.u_ring[2], 0, JSON.stringify(opts));
    assert.equal(u.u_spot[2], 0, JSON.stringify(opts));
  }
  assert.equal(last('u_ring').u_dim[0], S.dimLight(V.dim));
  // The marks stay on the trail as it was drawn (sorted when highlighted sorted), and go with it.
  const at = (s) => { const h = headAt(prep, geo, MOVED, s); return [h.x, h.y]; };
  assert.ok(Math.abs(at(1)[1] - at(0)[1]) > 10, 'the sort moves this head');
  R.setSort(1);
  R.show({ dim: V.dim });
  assert.deepEqual(last('u_ring').u_ring.slice(0, 2), at(0));
  R.highlight(MOVED);
  R.show({ dim: V.dim });
  assert.deepEqual(last('u_ring').u_ring.slice(0, 2), at(1));
  R.highlight(-1);
  R.show({ dim: V.dim });
  u = last('u_ring');
  assert.equal(u.u_hlOn[0], 0);
  assert.equal(u.u_ring[2], 0);
});

test('the focused trail is drawn by its activity over a thin floor line, on one scale for every token', () => {
  const { R, draws, last } = glOn();
  const seen = [];
  for (const i of [QUIET, BUSY, MOVED]) {
    const n0 = draws.length;
    R.highlight(i);
    const arcs = draws.slice(n0).filter((d) => d.p.uniforms.includes('u_flat'));
    assert.equal(arcs.length, 2, 'a floor line, then the activity');
    const pieces = Math.floor(prep.t1[i] / 30) - Math.floor(prep.born[i] / 30) + 1;
    for (const a of arcs) assert.equal(a.instances, pieces, 'the whole trail');
    const [floor, act] = arcs.map((d) => d.u);
    assert.equal(act.u_flat[0], 0, 'brightness from the activity curve');
    assert.equal(act.u_gain[0], 1);
    const lit = tokenLight(act.u_sigma[0], lightColour(prep.group[i], false, true));
    near(floor.u_sigma[0], lit.floorWidth, 1e-12);
    near(floor.u_flat[0], lit.floorLight, 1e-12);
    assert.ok(floor.u_sigma[0] < act.u_sigma[0]);
    R.show({ dim: S.TOKEN_VIEW.dim });
    near(last('u_hlE').u_hlE[0], lit.E, 1e-12);
    seen.push(last('u_hlE').u_hlE[0]);
  }
  assert.ok(seen.every((E) => E === seen[0]), `one exposure for every token: ${seen}`);
});

test('arc pieces own their pixels outright: each pixel goes to one piece, so diagonals have no seams', () => {
  const { source } = glOn();
  const vs = source('u_flat', 'VERTEX_SHADER'), fs2 = source('u_flat', 'FRAGMENT_SHADER');
  // Both edges come from the same minutes in both neighbours, so a shared edge is the same numbers,
  // tested < 0 on one side and >= 0 on the other.
  assert.match(vs, /v_d = vec4\(sin\(e0\), -cos\(e0\), sin\(e1\), -cos\(e1\)\);/);
  assert.match(fs2, /if \(v_d\.x \* q\.y - v_d\.y \* q\.x < 0\.0 \|\| v_d\.z \* q\.y - v_d\.w \* q\.x >= 0\.0\) discard;/);
});

test('the landing beat: hold, dim all but the tokens past midnight, then the whole photograph again', () => {
  assert.equal(beatAt(0).only, 0);
  assert.equal(beatAt(BEAT.hold * 0.9).only, 0, 'the full photograph holds first');
  const mid = BEAT.hold + BEAT.down + BEAT.stay / 2;
  assert.equal(beatAt(mid).only, 1);
  assert.equal(beatAt(mid).done, false);
  const total = BEAT.hold + BEAT.down + BEAT.stay + BEAT.up;
  near(BEAT.down + BEAT.stay, 2.5, 0.3); // the dim lasts about 2.5 s
  assert.equal(beatAt(total).done, true);
  assert.equal(beatAt(total).only, 0);
  let prev = 0;
  for (let k = 0; k <= BEAT.hold + BEAT.down; k += 0.05) { const o = beatAt(k).only; assert.ok(o >= prev - 1e-12 && o <= 1); prev = o; }
  assert.ok(BEAT.keep > 0 && BEAT.keep < 0.2, 'the other trails stay faintly in view');
  // prep.past from the model; the list holds every read token with a transaction in the hour after midnight.
  const list = pastList(prep);
  let want = 0;
  for (let i = 0; i < model.n; i++) {
    assert.equal(prep.past[i], model.past[i] === 1 ? 1 : 0);
    if (model.past[i] === 1 && model.end[i] >= 0) want++;
  }
  assert.ok(want > 0, 'the sample day has tokens past midnight');
  assert.equal(list.length, want);
  for (const i of list) assert.equal(model.past[i], 1);
  // The display pass and the first bloom level move the film toward the selection alone.
  assert.match(SHOW_SHADER, /if \(u_selA > 0\.0\) fv = mix\(fv, texelFetch\(u_sel/);
});
