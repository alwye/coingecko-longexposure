import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTokens, SOL } from '../src/tokens.js';
import { buildDay, tokenPayload, tokenFacts, fnv1a32, skyOf, orderOf, SURVIVAL_T, OPEN_AGE_MAX, BIN_S, MIDNIGHT, ATTRIBUTION, ATTRIBUTION_URL } from '../src/day.js';
import { mergeReads, summarise } from '../src/reads.js';

// Real rows and reads of 6 Dec 2026 (see _source in the fixture). The expected numbers below were
// worked out by hand from the fixture (born, end in tenths of a minute from 00:00 UTC), under the day
// rules: only transactions before midnight count; past is a transaction in [00:00, 01:00) on 7 Dec.
const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/day-2026-12-06.json', import.meta.url), 'utf8'));
const P = fx.picks;
const D0 = 1796515200;
const D1 = D0 + 86400;
const reads = new Map(fx.reads.map((r) => [r.pool, r]));
const built = buildTokens(fx.rows, { canonical: new Map(Object.entries(fx.canonical)), mintAge: new Map(Object.entries(fx.mintAge)), day: '2026-12-06' });
const NOW = Date.parse('2026-12-07T05:00:00Z') / 1000;
const { model, names, details } = buildDay({ day: '2026-12-06', tokens: built.tokens, reads, nowS: NOW, complete: true, mode: 'live', leftOut: built.skipped });
const at = (key) => names.mint.indexOf(P[key]);

test('the day files start with the attribution and share asOf', () => {
  for (const f of [model, names, details]) {
    assert.deepEqual(Object.keys(f).slice(0, 3), ['attribution', 'attributionUrl', 'mode']);
    assert.equal(f.attribution, ATTRIBUTION);
    assert.equal(f.attributionUrl, ATTRIBUTION_URL);
    assert.equal(f.day, '2026-12-06');
    assert.equal(f.asOf, '2026-12-07T05:00:00Z');
  }
  assert.equal(model.complete, true);
  assert.deepEqual(model.groups, ['pump', 'launchpad', 'direct']);
  assert.equal(model.n, 10);
  for (const k of ['born', 'end', 'past', 'group', 'venue', 'grad', 'tx', 'act', 'capped']) assert.equal(model[k].length, 10, k);
  for (const k of ['mint', 'sym', 'name']) assert.equal(names[k].length, 10, k);
  for (const k of ['born', 'last', 'readAt', 'grad', 'img', 'vol', 'pools']) assert.equal(details[k].length, 10, k);
  // Venues by count: pump-fun first.
  assert.equal(model.venues[0], 'pump-fun');
});

test('per-token arrays: birth, newest transaction of the day, the hour after midnight, groups, graduation', () => {
  // past: its next transaction came at 01:24 on 7 Dec, after the window, so it ends at its newest
  // minute of the day (06:22:36). grad: the same (02:24 on 7 Dec); its count is the day's 99 + 29.
  // psdirect: 190 transactions in the first minutes of 7 Dec: it runs to midnight; it counts the 125
  // of its first minute only.
  const expect = {
    unread: { born: 0, end: -1, past: 0, group: 0, tx: 0, capped: 0 },
    dbc: { born: 87, end: 11479, past: 0, group: 1, tx: 46, capped: 0 },
    past: { born: 356, end: 3826, past: 0, group: 0, tx: 64, capped: 0 },
    partial: { born: 600, end: 13879, past: 0, group: 0, tx: 825, capped: 1 },
    hour: { born: 847, end: 3532, past: 0, group: 0, tx: 29, capped: 0 },
    grad: { born: 1410, end: 12717, past: 0, group: 0, tx: 128, capped: 1 },
    quick: { born: 2102, end: 2103, past: 0, group: 0, tx: 3, capped: 0 },
    direct: { born: 13777, end: 14177, past: 0, group: 2, tx: 302, capped: 0 },
    psdirect: { born: 14397, end: MIDNIGHT, past: 1, group: 2, tx: 125, capped: 0 },
    sameSecond: { born: 14394, end: -1, past: 0, group: 0, tx: 0, capped: 0 },
  };
  for (const [key, e] of Object.entries(expect)) {
    const i = at(key);
    assert.ok(i >= 0, key);
    assert.deepEqual({ born: model.born[i], end: model.end[i], past: model.past[i], group: model.group[i], tx: model.tx[i], capped: model.capped[i] }, e, key);
  }
  // Sorted by birth.
  assert.deepEqual(model.born, [...model.born].sort((a, b) => a - b));
  // Graduation in tenths: the canonical PumpSwap pool at 15:11:47.
  assert.equal(model.grad[at('grad')], 9117);
  assert.equal(model.grad[at('sameSecond')], 14394);
  assert.equal(model.grad[at('quick')], -1);
  assert.equal(model.venues[model.venue[at('direct')]], 'fluxbeam');
  assert.equal(model.venues[model.venue[at('psdirect')]], 'pumpswap');
});

test('activity: 5-minute bins from birth, measured transactions only; a span no read covers stays unlit', () => {
  assert.deepEqual(model.act[at('quick')], [0, 3]);
  assert.deepEqual(model.act[at('unread')], []);
  const i = at('partial');
  const r = fx.reads.find((x) => x.mint === P.partial);
  assert.equal(r.full, false);
  const born = details.born[i];
  const known = new Map();
  for (const [m, n] of r.prof) {
    const s0 = r.t + 60 * m;
    if (s0 >= D1) continue;
    const b = Math.floor((s0 - born) / BIN_S);
    known.set(b, (known.get(b) ?? 0) + n);
  }
  const pairs = [];
  for (let k = 0; k < model.act[i].length; k += 2) pairs.push([model.act[i][k], model.act[i][k + 1]]);
  // Before the oldest signature of its capped read nothing is drawn: no bin there at all.
  const firstKnown = Math.floor((r.oldest - born) / BIN_S);
  assert.ok(firstKnown > 0);
  assert.ok(pairs.every(([b]) => b >= firstKnown));
  assert.deepEqual(new Map(pairs), known);
  for (let j = 0; j < model.n; j++) {
    // Only bins that start before midnight, and the light drawn is the transactions counted.
    let sum = 0;
    for (let k = 0; k < model.act[j].length; k += 2) {
      assert.ok(details.born[j] + model.act[j][k] * BIN_S < D1);
      sum += model.act[j][k + 1];
    }
    assert.equal(sum, model.tx[j], `token ${j}`);
  }
  assert.equal(model.stats.partialActivity, undefined);
  assert.equal(model.stats.capped, 2);
  // grad: its curve's read stopped at 07:07:39; the span from 02:21:01 has only what was measured (none),
  // and its PumpSwap pool adds its own counts.
  const g = at('grad');
  const curve = fx.reads.find((x) => x.mint === P.grad && x.dex === 'pump-fun');
  const own = new Map();
  for (const [m, n] of curve.prof) {
    const s0 = curve.t + 60 * m;
    if (s0 < D1) own.set(Math.floor((s0 - details.born[g]) / BIN_S), (own.get(Math.floor((s0 - details.born[g]) / BIN_S)) ?? 0) + n);
  }
  const gp = new Map();
  for (let k = 0; k < model.act[g].length; k += 2) gp.set(model.act[g][k], model.act[g][k + 1]);
  const unknownTo = Math.floor((curve.oldest - details.born[g]) / BIN_S);
  assert.ok(unknownTo > 0);
  for (let b = 0; b < unknownTo; b++) assert.equal(gp.get(b), own.get(b), `grad bin ${b}`);
});

test('stats: counts, medians and quiet shares from the read tokens', () => {
  const s = model.stats;
  assert.equal(s.born, 10);
  assert.equal(s.read, 8);
  assert.equal(s.pumpfun, 7);
  assert.equal(s.graduated, 2);
  assert.equal(s.pastMidnight, 1);
  assert.equal(s.pastWindowMin, 60);
  // A token past midnight did not go quiet within the day (psdirect, born 18 s before midnight).
  assert.equal(s.quiet10, 1);
  assert.equal(s.quiet60, 2);
  // Lives in s (to the trail's end): 5, 18, 2399, 16108, 20820, 67845, 68351, 79672
  // -> (16108 + 20820) / 2 / 60.
  assert.equal(s.medianMin, 307.7);
  assert.deepEqual(s.byGroup, {
    pump: { born: 7, read: 5, medianMin: 347, quiet60: 1, pastMidnight: 0, graduated: 2 },
    launchpad: { born: 1, read: 1, medianMin: 1139.2, quiet60: 0, pastMidnight: 0 },
    direct: { born: 2, read: 2, medianMin: 20.1, quiet60: 1, pastMidnight: 1 },
  });
  assert.deepEqual(s.leftOut, { listed: 1, migration: 1, older: 1 });
  // Ranked on the count before midnight; capped: the count is a floor.
  assert.deepEqual(s.busiest.map((b) => [b.tx, b.capped]), [[825, 1], [302, 0], [128, 1], [125, 0], [64, 0], [46, 0], [29, 0], [3, 0]]);
  assert.deepEqual(s.busiest[0], { index: at('partial'), sym: names.sym[at('partial')], tx: 825, end: 13879, past: 0, capped: 1 });
});

test('survival on a complete day: age a is observed when birth + a is at or before midnight', () => {
  const s = model.stats.survival;
  assert.deepEqual(s.t, SURVIVAL_T);
  // direct (22:57:45) is observed up to 1 h; psdirect (23:59:42) at no age.
  assert.deepEqual(s.all.observed, [7, 7, 7, 7, 7, 6, 6, 6]);
  assert.deepEqual(s.all.trading, [6, 6, 6, 6, 5, 5, 5, 3]);
  assert.deepEqual(s.all.share, [0.8571, 0.8571, 0.8571, 0.8571, 0.7143, 0.8333, 0.8333, 0.5]);
  assert.deepEqual(s.pump.observed, [5, 5, 5, 5, 5, 5, 5, 5]);
  assert.deepEqual(s.pump.trading, [4, 4, 4, 4, 4, 4, 4, 2]);
  assert.deepEqual(s.launchpad.trading, [1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(s.direct.observed, [1, 1, 1, 1, 1, 0, 0, 0]);
  assert.deepEqual(s.direct.trading, [1, 1, 1, 1, 0, 0, 0, 0]);
  assert.deepEqual(s.direct.share, [1, 1, 1, 1, 0, null, null, null]);
});

test('survival on a day in progress: observed up to the token read; a settled token at every age up to 1 h', () => {
  const hour = built.tokens.find((x) => x.mint === P.hour); // born 01:24:44, newest 05:53:12
  const quick = built.tokens.find((x) => x.mint === P.quick); // born 03:30:16, newest 03:30:21
  const r = (mint, at) => fx.reads.filter((x) => x.mint === mint).map((x) => ({ ...x, at }));
  // Read 20 minutes after quick's birth: hour is observed at every age up to 1 h, quick up to 15 min,
  // unless settled.
  const at20 = quick.born + 1200;
  const reads20 = new Map([...r(P.hour, at20), ...r(P.quick, at20)].map((x) => [x.pool, x]));
  const open = buildDay({ day: '2026-12-06', tokens: [hour, quick], reads: reads20, nowS: at20 }).model.stats.survival.all;
  assert.deepEqual(open.observed, [2, 2, 2, 1, 1, 0, 0, 0]);
  const settled = new Map([[P.quick, { at: at20, settled: true }], [P.hour, { at: at20, settled: false }]]);
  const s = buildDay({ day: '2026-12-06', tokens: [hour, quick], reads: reads20, nowS: at20, tokenReads: settled }).model.stats.survival.all;
  // quick, settled: every age up to 1 h, the last age a day in progress shows.
  assert.deepEqual(s.observed, [2, 2, 2, 2, 2, 0, 0, 0]);
  assert.deepEqual(s.trading, [1, 1, 1, 1, 1, 0, 0, 0]);
  assert.deepEqual(s.share, [0.5, 0.5, 0.5, 0.5, 0.5, null, null, null]);
});

test('a day in progress stops the survival chart at 1 h (review F10)', () => {
  assert.equal(OPEN_AGE_MAX, 60);
  const nowS = D0 + 12 * 3600;
  const rows = [0.2, 1, 2.5, 4].map((h, i) => ({ pool: `Q${i}`, mint: `N${i}`, dex: 'pump-fun', t: D0 + h * 3600, quote: SOL, sym: `N${i}`, name: `N${i}`, img: null, cgId: null }));
  const { tokens } = buildTokens(rows, { day: '2026-12-06' });
  // Every token trades all day: a trade every 10 minutes from its birth to a minute before the read.
  const reads = new Map(rows.map((r) => {
    const sigs = [];
    for (let s = nowS - 60; s >= r.t; s -= 600) sigs.push({ signature: `${r.pool}-${s}`, blockTime: s, err: null });
    return [r.pool, summarise(r, sigs, { at: nowS, dayEnd: D1, born: r.t })];
  }));
  const tokenReads = new Map(rows.map((r, i) => [r.mint, { at: nowS, settled: i === 0 }]));
  const s = buildDay({ day: '2026-12-06', tokens, reads, nowS, tokenReads }).model.stats.survival;
  assert.deepEqual(s.all.observed, [4, 4, 4, 4, 4, 0, 0, 0]);
  assert.deepEqual(s.all.share, [1, 1, 1, 1, 1, null, null, null]);
  assert.deepEqual(s.pump.share, [1, 1, 1, 1, 1, null, null, null]);
  // The same reads on a complete day: every age up to midnight.
  const done = buildDay({ day: '2026-12-06', tokens, reads, nowS: D1 + 7200, complete: true }).model.stats.survival.all;
  assert.deepEqual(done.observed, [4, 4, 4, 4, 4, 4, 4, 4]);
});

test('survival after midnight: a day not complete yet shows every age; the 1 h cut is for a day in progress', () => {
  const rows = [0.2, 1, 2.5, 4].map((h, i) => ({ pool: `Q${i}`, mint: `N${i}`, dex: 'pump-fun', t: D0 + h * 3600, quote: SOL, sym: `N${i}`, name: `N${i}`, img: null, cgId: null }));
  const { tokens } = buildTokens(rows, { day: '2026-12-06' });
  // Every token trades every 10 minutes from its birth to 21:00, or to its read when that is earlier.
  const readsAt = (at) => new Map(rows.map((r) => {
    const sigs = [];
    for (let s = Math.min(at, D0 + 21 * 3600); s >= r.t; s -= 600) sigs.push({ signature: `${r.pool}-${s}`, blockTime: s, err: null });
    return [r.pool, summarise(r, sigs, { at, dayEnd: D1, born: r.t })];
  }));
  const statesAt = (at, settled) => new Map(rows.map((r) => [r.mint, { at, settled }]));
  const all = (o) => buildDay({ day: '2026-12-06', tokens, ...o }).model.stats.survival.all;
  // 02:00 the day after: every token read after the hour after midnight and settled, the day not
  // complete while its trade ends are read. Every age is shown, as on the complete day.
  const late = all({ reads: readsAt(D1 + 3700), nowS: D1 + 7200, tokenReads: statesAt(D1 + 3700, true) });
  assert.deepEqual(late.observed, [4, 4, 4, 4, 4, 4, 4, 4]);
  assert.deepEqual(late.share, [1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(late, all({ reads: readsAt(D1 + 3700), nowS: D1 + 7200, complete: true }));
  // Before midnight the cut stays, settled or not; a build with no time given counts as in progress.
  assert.deepEqual(all({ reads: readsAt(D1 - 600), nowS: D1 - 600, tokenReads: statesAt(D1 - 600, true) }).observed, [4, 4, 4, 4, 4, 0, 0, 0]);
  assert.deepEqual(all({ reads: readsAt(D1 + 3700), tokenReads: statesAt(D1 + 3700, true) }).observed, [4, 4, 4, 4, 4, 0, 0, 0]);
  // After midnight the read rule stays: read at 10:00 and not settled, an age past the read is not
  // observed (8 h after the births at 02:30 and 04:00).
  const early = all({ reads: readsAt(D0 + 10 * 3600), nowS: D1 + 7200, tokenReads: statesAt(D0 + 10 * 3600, false) });
  assert.deepEqual(early.observed, [4, 4, 4, 4, 4, 4, 4, 2]);
});

test('a token is observed up to its earliest pool read; a pool not read yet counts from its creation', () => {
  const t = built.tokens.find((x) => x.mint === P.grad);
  const f = tokenFacts(t, reads, D1);
  assert.equal(f.readAt, Math.min(...t.pools.map((p) => reads.get(p.pool).at)));
  const swap = t.pools.find((p) => p.dex === 'pumpswap');
  const partReads = new Map(reads);
  partReads.delete(swap.pool);
  assert.equal(tokenFacts(t, partReads, D1).readAt, swap.t);
  assert.equal(tokenFacts(t, new Map(), D1).readAt, null);
});

test('tokenPayload: the API view of one token', () => {
  const i = at('grad');
  const p = tokenPayload({ model, names, details, index: i });
  const pf = fx.rows.find((r) => r.mint === P.grad && r.dex === 'pump-fun');
  const ps = fx.rows.find((r) => r.mint === P.grad && r.dex === 'pumpswap');
  assert.equal(p.day, '2026-12-06');
  assert.equal(p.mint, P.grad);
  assert.equal(p.group, 'pump');
  assert.equal(p.venue, 'pump-fun');
  assert.equal(p.born, new Date(pf.t * 1000).toISOString().replace('.000Z', 'Z'));
  assert.equal(p.graduatedAt, new Date(ps.t * 1000).toISOString().replace('.000Z', 'Z'));
  assert.equal(p.pastMidnight, false);
  assert.equal(p.tx, 128);
  // Its curve's read stopped early: the count is a floor.
  assert.equal(p.capped, true);
  assert.equal(tokenPayload({ model, names, details, index: at('quick') }).capped, false);
  // A model from before the capped array says nothing.
  assert.equal(tokenPayload({ model: { ...model, capped: undefined }, names, details, index: i }).capped, null);
  // The newest transaction of the day, not the one at 02:24 on 7 Dec.
  assert.equal(p.lastTx, '2026-12-06T21:11:46Z');
  assert.equal(p.pools.length, 2);
  assert.deepEqual(Object.keys(p.pools[0]), ['address', 'dex', 'createdAt', 'lastTx', 'full', 'firstDayVolumeUsd']);
  assert.equal(p.pools[0].full, false);
  // GeckoTerminal: the pool that traded last that day (the PumpSwap pool, here; the curve's next
  // transaction came on 7 Dec).
  assert.equal(p.links.geckoterminal, `https://www.geckoterminal.com/solana/pools/${ps.pool}`);
  assert.equal(p.links.solscan, `https://solscan.io/token/${P.grad}`);
  const u = tokenPayload({ model, names, details, index: at('unread') });
  assert.equal(u.lastTx, null);
  assert.equal(u.pools[0].full, null);
});

test('volume: first-day reads only, summed by token and venue', () => {
  const pool = fx.rows.find((r) => r.mint === P.direct).pool;
  const late = fx.rows.find((r) => r.mint === P.dbc).pool;
  const volume = new Map([
    [pool, { pool, usd: 1000.4, firstDay: true }],
    [late, { pool: late, usd: 50, firstDay: false }],
  ]);
  const v = buildDay({ day: '2026-12-06', tokens: built.tokens, reads, volume, nowS: NOW }).model.stats.volume;
  // 12 pools: two each for the graduated tokens.
  assert.deepEqual(v, { pools: 12, firstDay: 1, usd: 1000, byVenue: { fluxbeam: { usd: 1000, tokens: 1 } } });
});

test('an empty day', () => {
  const e = buildDay({ day: '2026-12-08', tokens: built.tokens, reads, nowS: NOW });
  assert.equal(e.model.n, 0);
  assert.equal(e.model.stats.medianMin, null);
  assert.deepEqual(e.model.stats.survival.all.share, SURVIVAL_T.map(() => null));
  assert.equal(e.model.stats.leftOut, undefined);
  assert.throws(() => buildDay({ day: 'nope', tokens: [], reads, nowS: NOW }), /bad day/);
});

test('sky: a fixed place from the FNV-1a hash of the mint; order: area-uniform rank by transactions', () => {
  // FNV-1a 32-bit reference values.
  assert.equal(fnv1a32(''), 0x811c9dc5);
  assert.equal(fnv1a32('a'), 0xe40c292c);
  assert.equal(fnv1a32('foobar'), 0xbf9cf968);
  assert.equal(skyOf('a'), Math.round(1000 * Math.sqrt(0xe40c292c / 2 ** 32)));
  assert.deepEqual(model.sky, names.mint.map(skyOf));
  for (const v of [...model.sky, ...model.order]) assert.ok(Number.isInteger(v) && v >= 0 && v <= 1000);
  // Fewest transactions at the centre, ties by Coingecko volume, then by mint.
  assert.deepEqual(orderOf([5, 1, 1, 9], [0, 20, 10, 0], ['d', 'c', 'b', 'a']), [Math.round(1000 * Math.sqrt(2 / 3)), Math.round(1000 * Math.sqrt(1 / 3)), 0, 1000]);
  assert.deepEqual(orderOf([1, 1], [0, 0], ['b', 'a']), [1000, 0]);
  assert.deepEqual(orderOf([7], [0], ['a']), [0]);
  // The busiest token of the day is at the rim.
  const busiest = model.tx.indexOf(Math.max(...model.tx));
  assert.equal(model.order[busiest], 1000);
});

test('unknown spans are never filled: a capped read draws only the minutes it measured', () => {
  const t = D0 + 20 * 3600; // 20:00
  const { tokens } = buildTokens([{ pool: 'Q', mint: 'N', dex: 'pump-fun', t, quote: SOL, sym: 'N', name: 'N', img: null, cgId: null }], { day: '2026-12-06' });
  const minute = (s) => Math.floor((s - t) / 60);
  // The day-end read at 01:00: five pages, all from the hour after midnight (00:30 to 01:00).
  const late = {
    pool: 'Q', mint: 'N', dex: 'pump-fun', t, at: D1 + 3600, n: 5000, ok: 5000, full: false, limit: 1000, last: D1 + 3599, oldest: D1 + 1800,
    prof: [[minute(D1 + 1800), 2500], [minute(D1 + 3599), 2500]], v: 2, pages: 5, from: D1 + 1800, newest: 'z', newestT: D1 + 3599,
    dayEnd: D1, inLast: null, win: 5000, winBurn: 0, winOpen: [],
  };
  const a = buildDay({ day: '2026-12-06', tokens, reads: new Map([['Q', late]]), nowS: D1 + 7200, complete: true }).model;
  assert.deepEqual(a.act[0], []);
  assert.equal(a.tx[0], 0);
  assert.equal(a.capped[0], 1);
  assert.equal(a.past[0], 1);
  assert.equal(a.end[0], MIDNIGHT);
  assert.equal(a.stats.capped, 1);
  // One in-day minute measured (23:59, 7 transactions): that bin alone is lit; the four hours from the
  // birth up to it, which no read covers, are not drawn at all.
  const reached = { ...late, oldest: D1 - 60, from: D1 - 60, inLast: D1 - 60, prof: [[minute(D1 - 60), 7], ...late.prof] };
  const b = buildDay({ day: '2026-12-06', tokens, reads: new Map([['Q', reached]]), nowS: D1 + 7200, complete: true }).model;
  assert.equal(b.tx[0], 7);
  assert.deepEqual(b.act[0], [Math.floor((D1 - 60 - t) / BIN_S), 7]);
  assert.equal(b.capped[0], 1);
  assert.equal(b.stats.partialActivity, undefined);
});

test('the hour after midnight is fixed: a transaction at 00:59:59 counts, one at 01:00:00 does not', () => {
  const t = D0 + 23 * 3600;
  const { tokens } = buildTokens([{ pool: 'Q', mint: 'N', dex: 'pumpswap', t, quote: SOL, sym: 'N', name: 'N', img: null, cgId: null }], { day: '2026-12-06', canonical: new Map([['Q', false]]), mintAge: new Map([['N', { t, via: 'signatures' }]]) });
  const read = (s) => {
    const sigs = [{ signature: 'w', blockTime: s, err: null }, { signature: 'd', blockTime: t + 30, err: null }];
    return summarise({ pool: 'Q', mint: 'N', dex: 'pumpswap', t }, sigs, { at: D1 + 3600, dayEnd: D1, born: t });
  };
  const inside = buildDay({ day: '2026-12-06', tokens, reads: new Map([['Q', read(D1 + 3599)]]), nowS: D1 + 3600, complete: true }).model;
  assert.equal(inside.past[0], 1);
  assert.equal(inside.end[0], MIDNIGHT);
  assert.equal(inside.stats.pastWindowMin, 60);
  const after = buildDay({ day: '2026-12-06', tokens, reads: new Map([['Q', read(D1 + 3600)]]), nowS: D1 + 3600, complete: true }).model;
  assert.equal(after.past[0], 0);
  assert.equal(after.end[0], Math.floor((t + 30 - D0) / 6));
  assert.equal(after.stats.quiet10, 1);
});

// Trade ends (ends.js, review of 7 Dec): one pump.fun token born at 10:00 that traded at 10:00:30 and
// 10:10:00, then had a fee sweep at 10:25:00 (its newest transaction of the day).
const T = D0 + 10 * 3600;
const tenthsOf = (s) => Math.floor((s - D0) / 6);
const oneRow = { pool: 'Q', mint: 'N', dex: 'pump-fun', t: T, quote: SOL, sym: 'N', name: 'N', img: null, cgId: null };
const one = buildTokens([oneRow], { day: '2026-12-06' }).tokens;
const ok = (s) => ({ signature: `s${s}`, blockTime: s, err: null });
const readOf = (times) => summarise({ pool: 'Q', mint: 'N', dex: 'pump-fun', t: T }, times.map(ok), { at: D1 + 3700, dayEnd: D1, born: T });
const endsLine = (over = {}) => ({ pool: 'Q', mint: 'N', dex: 'pump-fun', at: D1 + 7200, anchorSlot: 1, via: 'vault', prog: 't22', n: 2, nDay: 2, full: true, last: T + 600, lastKnown: true, past: false, pastKnown: true, ...over });
const dayWith = (reads, ends, tokens = one) => buildDay({ day: '2026-12-06', tokens, reads, ends, nowS: D1 + 7200, complete: true });

test('trade ends: a fee sweep after the last trade no longer extends the end, the light or the count', () => {
  const reads = new Map([['Q', readOf([T + 1500, T + 600, T + 30])]]);
  const before = dayWith(reads, new Map());
  assert.equal(before.model.end[0], tenthsOf(T + 1500));
  assert.equal(before.model.tx[0], 3);
  assert.deepEqual(before.model.act[0], [0, 1, 2, 1, 5, 1]);
  assert.equal(before.model.stats.quiet10, 0);
  const after = dayWith(reads, new Map([['Q', endsLine()]]));
  assert.equal(after.model.end[0], tenthsOf(T + 600));
  assert.equal(after.model.past[0], 0);
  // The minute of the last trade counts; the sweep's does not.
  assert.equal(after.model.tx[0], 2);
  assert.deepEqual(after.model.act[0], [0, 1, 2, 1]);
  assert.equal(after.details.last[0], T + 600);
  assert.equal(after.details.pools[0][0][3], T + 600);
  const s = after.model.stats;
  assert.equal(s.quiet10, 1);
  assert.equal(s.medianMin, 10);
  assert.deepEqual(s.busiest.map((b) => [b.tx, b.end]), [[2, tenthsOf(T + 600)]]);
  // Still trading at 5 minutes, not at 15 (before: at 15 too).
  assert.deepEqual(s.survival.all.trading.slice(0, 3), [1, 1, 0]);
  assert.deepEqual(before.model.stats.survival.all.trading.slice(0, 3), [1, 1, 1]);
  assert.deepEqual(s.ends, { pools: 1, readPools: 1 });
  assert.deepEqual(before.model.stats.ends, { pools: 0, readPools: 1 });
});

test('trade ends: the hour after midnight comes from the line where it settles it', () => {
  // A sweep at 00:10 after midnight: the read counts it, the line does not.
  const swept = new Map([['Q', readOf([D1 + 600, T + 1500, T + 600, T + 30])]]);
  const a = dayWith(swept, new Map());
  assert.deepEqual([a.model.past[0], a.model.end[0], a.model.tx[0], a.model.stats.pastMidnight], [1, MIDNIGHT, 3, 1]);
  const b = dayWith(swept, new Map([['Q', endsLine()]]));
  assert.deepEqual([b.model.past[0], b.model.end[0], b.model.tx[0], b.model.stats.pastMidnight], [0, tenthsOf(T + 600), 2, 0]);
  // A trade in the window the read did not count: to midnight, every transaction of the day.
  const quiet = new Map([['Q', readOf([T + 1500, T + 600, T + 30])]]);
  const c = dayWith(quiet, new Map([['Q', endsLine({ past: true })]]));
  assert.deepEqual([c.model.past[0], c.model.end[0], c.model.tx[0], c.model.stats.pastMidnight], [1, MIDNIGHT, 3, 1]);
  // pastKnown false: the read's window stands.
  const d = dayWith(swept, new Map([['Q', endsLine({ pastKnown: false })]]));
  assert.deepEqual([d.model.past[0], d.model.end[0], d.model.tx[0]], [1, MIDNIGHT, 3]);
});

test('trade ends: what the line does not settle falls back to the read; an unusable line is no line', () => {
  const reads = new Map([['Q', readOf([T + 1500, T + 600, T + 30])]]);
  const before = dayWith(reads, new Map());
  // lastKnown false: the read's newest transaction of the day.
  const a = dayWith(reads, new Map([['Q', endsLine({ last: null, lastKnown: false })]]));
  assert.deepEqual([a.model.end[0], a.model.tx[0], a.details.last[0]], [tenthsOf(T + 1500), 3, T + 1500]);
  assert.deepEqual(a.model.act, before.model.act);
  assert.deepEqual(a.model.stats.ends, { pools: 1, readPools: 1 });
  // No trade that day on the pool: the token ends at its birth, with its first minute.
  const b = dayWith(reads, new Map([['Q', endsLine({ last: null })]]));
  assert.deepEqual([b.model.end[0], b.model.tx[0], b.details.last[0], b.model.stats.quiet10], [tenthsOf(T), 1, null, 1]);
  // An error, an empty vault and a line for another mint say nothing.
  for (const line of [{ pool: 'Q', mint: 'N', dex: 'pump-fun', error: 'gave up' }, endsLine({ empty: true }), endsLine({ mint: 'OTHER' })]) {
    const c = dayWith(reads, new Map([['Q', line]]));
    assert.deepEqual(c.model, before.model);
    assert.deepEqual(c.details, before.details);
  }
});

test('trade ends: the token ends at its latest last trade over its pools; a pool without a line keeps every transaction', () => {
  // The curve's line says 10:10; its PumpSwap pool (created 10:20, no line) last traded at 10:50.
  const rows = [oneRow, { ...oneRow, pool: 'R', dex: 'pumpswap', t: T + 1200 }];
  const { tokens } = buildTokens(rows, { day: '2026-12-06', canonical: new Map([['R', true]]) });
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].pools.length, 2);
  const swap = summarise({ pool: 'R', mint: 'N', dex: 'pumpswap', t: T + 1200 }, [T + 3000, T + 1260].map(ok), { at: D1 + 3700, dayEnd: D1, born: T });
  const reads = new Map([['Q', readOf([T + 3300, T + 1500, T + 600, T + 30])], ['R', swap]]);
  const m = dayWith(reads, new Map([['Q', endsLine()]]), tokens).model;
  assert.equal(m.end[0], tenthsOf(T + 3000));
  // The curve's sweep at 10:25 is before the token's end and counts; its sweep at 10:55 does not.
  assert.equal(m.tx[0], 3 + 2);
  assert.deepEqual(m.stats.ends, { pools: 1, readPools: 2 });
});

test('trade ends: a day without lines is the day as it was', () => {
  const unrelated = new Map([['elsewhere', endsLine({ pool: 'elsewhere', mint: 'X' })]]);
  const again = buildDay({ day: '2026-12-06', tokens: built.tokens, reads, ends: unrelated, nowS: NOW, complete: true, mode: 'live', leftOut: built.skipped });
  assert.deepEqual(again.model, model);
  assert.deepEqual(again.details, details);
  // Every read pool counted; none with a line.
  assert.deepEqual(model.stats.ends, { pools: 0, readPools: details.pools.flat().filter((p) => p[4] !== -1).length });
  assert.ok(model.stats.ends.readPools > 0);
});

test('afterTrade: what counting every transaction would show next to the line to the last trade', () => {
  const lines = new Map([['Q', endsLine()]]);
  const others = { launchpad: { tokens: 0, medianMinTx: null, pastTx: 0 }, direct: { tokens: 0, medianMinTx: null, pastTx: 0 } };
  // The sweep at 10:25 came after the last trade (10:10): by last transaction the token lived 25 min.
  const quiet = new Map([['Q', readOf([T + 1500, T + 600, T + 30])]]);
  const a = dayWith(quiet, lines).model.stats;
  assert.equal(a.medianMin, 10);
  assert.deepEqual(a.afterTrade, { tokens: 1, medianMinTx: 25, pastTx: 0, byGroup: { pump: { tokens: 1, medianMinTx: 25, pastTx: 0 }, ...others } });
  // No usable line on the day: nothing to compare.
  assert.equal(dayWith(quiet, new Map()).model.stats.afterTrade, undefined);
  assert.equal(dayWith(quiet, new Map([['Q', endsLine({ empty: true })]])).model.stats.afterTrade, undefined);
  // A sweep at 00:10 after midnight is a transaction in the hour after it, not a trade: by last
  // transaction the token runs to midnight (14 h).
  const swept = new Map([['Q', readOf([D1 + 600, T + 1500, T + 600, T + 30])]]);
  const b = dayWith(swept, lines).model.stats;
  assert.equal(b.pastMidnight, 0);
  assert.deepEqual([b.afterTrade.tokens, b.afterTrade.medianMinTx, b.afterTrade.pastTx], [1, 840, 1]);
  // A trade in the hour after midnight the read did not count: the line runs to midnight; nothing came
  // after its last trade, and that trade is a transaction in the hour after midnight too.
  const c = dayWith(quiet, new Map([['Q', endsLine({ past: true })]])).model.stats;
  assert.deepEqual([c.pastMidnight, c.medianMin], [1, 840]);
  assert.deepEqual([c.afterTrade.tokens, c.afterTrade.medianMinTx, c.afterTrade.pastTx], [0, 840, 1]);
  // What the line does not settle comes from the read: no difference.
  const d = dayWith(quiet, new Map([['Q', endsLine({ last: null, lastKnown: false })]])).model.stats;
  assert.deepEqual([d.medianMin, d.afterTrade.tokens, d.afterTrade.medianMinTx], [25, 0, 25]);
  // No trade on the pool that day: the line ends at the birth, and every later transaction is after it.
  const e = dayWith(quiet, new Map([['Q', endsLine({ last: null })]])).model.stats;
  assert.deepEqual([e.medianMin, e.afterTrade.tokens, e.afterTrade.medianMinTx], [0, 1, 25]);
});

test('afterTrade: over all the pools of a token; a pool without a line adds no difference', () => {
  // The curve's line says 10:10; its sweeps came at 10:25 and 10:55. Its PumpSwap pool (no line) last
  // traded at 10:50.
  const rows = [oneRow, { ...oneRow, pool: 'R', dex: 'pumpswap', t: T + 1200 }];
  const { tokens } = buildTokens(rows, { day: '2026-12-06', canonical: new Map([['R', true]]) });
  const swap = summarise({ pool: 'R', mint: 'N', dex: 'pumpswap', t: T + 1200 }, [T + 3000, T + 1260].map(ok), { at: D1 + 3700, dayEnd: D1, born: T });
  const both = new Map([['Q', readOf([T + 3300, T + 1500, T + 600, T + 30])], ['R', swap]]);
  const lines = new Map([['Q', endsLine()]]);
  const f = tokenFacts(tokens[0], both, D1, lines);
  assert.deepEqual([f.last, f.lastTx, f.past, f.pastTx], [T + 3000, T + 3300, false, false]);
  const s = dayWith(both, lines, tokens).model.stats;
  assert.deepEqual([s.medianMin, s.afterTrade.tokens, s.afterTrade.medianMinTx, s.afterTrade.pastTx], [50, 1, 55, 0]);
  // Without lines both ends are the same for every token of the fixture day.
  for (const t of built.tokens) {
    const g = tokenFacts(t, reads, D1);
    assert.deepEqual([g.lastTx, g.pastTx], [g.last, g.past], t.mint);
  }
  assert.equal(tokenFacts(built.tokens.find((x) => x.mint === P.unread), reads, D1).lastTx, null);
  assert.equal(model.stats.afterTrade, undefined);
});

test('afterTrade: a trade is a transaction, so the newest transaction is never before the last trade', () => {
  // An older read (no v) counts per minute from the pool's creation second, here 40 s past the minute.
  // Its last minute of the day starts at 23:59:40 and holds a trade at 00:00:10 on 7 Dec: the read has
  // it in the day, the ends line in the hour after midnight.
  const t = D0 + 40;
  const { tokens } = buildTokens([{ ...oneRow, t }], { day: '2026-12-06' });
  const older = { pool: 'Q', mint: 'N', dex: 'pump-fun', t, at: D1 + 7200, n: 2, ok: 2, full: true, limit: 1000, last: D1 + 10, oldest: t, prof: [[0, 1], [Math.floor((D1 + 10 - t) / 60), 1]] };
  const olderReads = new Map([['Q', older]]);
  const a = dayWith(olderReads, new Map([['Q', endsLine({ last: t, past: true })]]), tokens).model.stats;
  assert.equal(a.pastMidnight, 1);
  assert.equal(a.afterTrade.pastTx, 1, 'a token that traded in the hour after midnight had a transaction then');
  assert.equal(a.afterTrade.medianMinTx, a.medianMin);
  // The read's newest transaction of the day is the start of its minute (23:59:40, up to 59 s early);
  // the line's last trade is to the second (23:59:55). The newest transaction is that trade.
  const f = tokenFacts(tokens[0], olderReads, D1, new Map([['Q', endsLine({ last: D1 - 5 })]]));
  assert.deepEqual([f.last, f.lastTx, f.past, f.pastTx], [D1 - 5, D1 - 5, false, false]);
  const b = dayWith(olderReads, new Map([['Q', endsLine({ last: D1 - 5 })]]), tokens).model.stats;
  assert.deepEqual([b.medianMin, b.afterTrade.tokens, b.afterTrade.medianMinTx], [1439.3, 0, 1439.3]);
});

test('capped: a line that runs past what the reads cover has a floor for a count', () => {
  // One read, 20 minutes after birth: the trades at 10:00:30 and 10:10. The ends line has a last trade
  // at 15:00, 5 h after birth: the line runs there, while its count stops at the read.
  const early = summarise({ pool: 'Q', mint: 'N', dex: 'pump-fun', t: T }, [T + 600, T + 30].map(ok), { at: T + 1200, dayEnd: D1, born: T });
  const reads1 = new Map([['Q', early]]);
  const a = dayWith(reads1, new Map([['Q', endsLine({ last: T + 5 * 3600 })]]));
  assert.deepEqual([a.model.end[0], a.model.tx[0], a.model.capped[0], a.model.stats.capped], [tenthsOf(T + 5 * 3600), 2, 1, 1]);
  assert.equal(a.details.pools[0][0][4], 0, 'the pool is not read up to the line\'s end');
  // A trade in the hour after midnight: the line runs to midnight; the read stops at 10:20.
  const b = dayWith(reads1, new Map([['Q', endsLine({ past: true })]]));
  assert.deepEqual([b.model.end[0], b.model.capped[0]], [MIDNIGHT, 1]);
  // The line ends before the read: no floor.
  const c = dayWith(reads1, new Map([['Q', endsLine()]]));
  assert.deepEqual([c.model.end[0], c.model.capped[0]], [tenthsOf(T + 600), 0]);
  // A token's line runs to its latest last trade over its pools: its PumpSwap pool (no line), read
  // at 10:30, is not read up to the curve's last trade at 15:00 (the curve itself is read past it).
  const rows = [oneRow, { ...oneRow, pool: 'R', dex: 'pumpswap', t: T + 1200 }];
  const { tokens } = buildTokens(rows, { day: '2026-12-06', canonical: new Map([['R', true]]) });
  const curve = summarise({ pool: 'Q', mint: 'N', dex: 'pump-fun', t: T }, [T + 5 * 3600, T + 600, T + 30].map(ok), { at: D1 + 3700, dayEnd: D1, born: T });
  const swap = summarise({ pool: 'R', mint: 'N', dex: 'pumpswap', t: T + 1200 }, [T + 1260].map(ok), { at: T + 1800, dayEnd: D1, born: T });
  const d = dayWith(new Map([['Q', curve], ['R', swap]]), new Map([['Q', endsLine({ last: T + 5 * 3600 })]]), tokens);
  assert.deepEqual([d.model.end[0], d.model.tx[0], d.model.capped[0]], [tenthsOf(T + 5 * 3600), 4, 1]);
  assert.deepEqual(d.details.pools[0].map((p) => p[4]), [1, 0]);
});
