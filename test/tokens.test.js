import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTokens, groupOf, isCurve, SOL, USDC, USDT, ageVerdict, resolveMintAge, MINT_PAGE_CAP } from '../src/tokens.js';

// Real rows of 6 Dec 2026 (see _source in the fixture): one token per case.
const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/day-2026-12-06.json', import.meta.url), 'utf8'));
const P = fx.picks;
const canonical = new Map(Object.entries(fx.canonical));
const mintAge = new Map(Object.entries(fx.mintAge));
const rowsOf = (key) => fx.rows.filter((r) => r.mint === P[key]);
const KEPT = ['unread', 'dbc', 'past', 'partial', 'hour', 'grad', 'quick', 'psdirect', 'direct', 'sameSecond'];

test('the fixture has the cases the rules need', () => {
  assert.ok(fx._source);
  assert.equal(rowsOf('migration').length, 1);
  assert.equal(rowsOf('migration')[0].dex, 'pumpswap');
  assert.ok(rowsOf('listed').some((r) => r.cgId));
  assert.ok(fx.rows.some((r) => r.mint === SOL));
  assert.ok(mintAge.get(P.older) < Date.parse('2026-12-06T00:00:00Z') / 1000);
});

test('a pool with USDT as its base is a quote row, not a listed coin born that day', () => {
  // _source: births-all.jsonl, the new_pools row of 6 Dec 2026 05:10 UTC with USDT as base.
  const row = { pool: '5JzpVpAtChCVc7SBm3SRWa3rBdzFnv3vuArBQvpKmoDT', dex: 'meteora-dlmm-pro', t: 1796533800, mint: USDT, quote: USDC, sym: 'USDT', name: 'USDT', img: null, cgId: 'tether' };
  assert.equal(USDT, 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB');
  const { tokens, skipped, skippedByDay } = buildTokens([row], { day: '2026-12-06' });
  assert.equal(tokens.length, 0);
  assert.equal(skipped.quote, 1);
  assert.equal(skipped.listed, 0);
  assert.equal(skippedByDay['2026-12-06'], undefined);
});

test('buildTokens keeps the tokens born that day and counts the rest by reason', () => {
  const { tokens, skipped, skippedByDay, pending } = buildTokens(fx.rows, { canonical, mintAge, day: '2026-12-06' });
  assert.deepEqual(new Set(tokens.map((t) => t.mint)), new Set(KEPT.map((k) => P[k])));
  assert.deepEqual(skipped, { quote: 1, listed: 1, migration: 1, older: 1, otherDay: 1 });
  assert.deepEqual(skippedByDay['2026-12-06'], { listed: 1, migration: 1, older: 1 });
  assert.deepEqual(pending, { canonical: [], mintAge: [] });
  // Sorted by birth.
  assert.deepEqual(tokens.map((t) => t.born), [...tokens.map((t) => t.born)].sort((a, b) => a - b));
  assert.ok(tokens.every((t) => t.day === '2026-12-06' && t.pending === null));

  const by = new Map(tokens.map((t) => [t.mint, t]));
  assert.equal(by.get(P.dbc).group, 'launchpad');
  assert.equal(by.get(P.dbc).venue, 'meteora-dbc');
  assert.equal(by.get(P.psdirect).group, 'direct');
  assert.equal(by.get(P.psdirect).venue, 'pumpswap');
  assert.equal(by.get(P.direct).group, 'direct');
  for (const k of ['unread', 'past', 'partial', 'hour', 'grad', 'quick', 'sameSecond']) assert.equal(by.get(P[k]).group, 'pump', k);

  // Graduation: the canonical PumpSwap pool after the pump.fun curve.
  const grad = by.get(P.grad);
  const swap = rowsOf('grad').find((r) => r.dex === 'pumpswap');
  assert.equal(grad.grad, swap.t);
  assert.equal(grad.gradPool, swap.pool);
  assert.equal(grad.born, rowsOf('grad').find((r) => r.dex === 'pump-fun').t);
  assert.equal(grad.pools.length, 2);
  // The curve and its canonical pool in the same second: born on pump.fun, graduated that second.
  const same = by.get(P.sameSecond);
  assert.equal(same.venue, 'pump-fun');
  assert.equal(same.grad, same.born);
  assert.equal(same.pools[0].dex, 'pump-fun');
  assert.equal(by.get(P.quick).grad, null);
});

test('without a day every day is kept, and the next day counts on its own', () => {
  const { tokens, skipped, skippedByDay } = buildTokens(fx.rows, { canonical, mintAge });
  const next = tokens.find((t) => t.mint === P.nextDay);
  assert.equal(next.day, '2026-12-07');
  assert.equal(skipped.otherDay, 0);
  assert.equal(skippedByDay['2026-12-07'], undefined);
});

test('checks not read yet keep the token and list what to read', () => {
  // No flags and no mint ages at all.
  const a = buildTokens(fx.rows, { day: '2026-12-06' });
  const swapFirsts = ['migration', 'psdirect'].map((k) => rowsOf(k)[0].pool);
  for (const p of swapFirsts) assert.ok(a.pending.canonical.includes(p));
  // The graduation pools wait too.
  assert.ok(a.pending.canonical.includes(rowsOf('grad').find((r) => r.dex === 'pumpswap').pool));
  // A mint age is asked for only once its PumpSwap check says it is not a migration.
  assert.ok(!a.pending.mintAge.includes(P.psdirect));
  assert.ok(a.pending.mintAge.includes(P.direct));
  assert.ok(a.pending.mintAge.includes(P.older));
  const by = new Map(a.tokens.map((t) => [t.mint, t]));
  assert.equal(by.get(P.migration).pending, 'canonical');
  assert.equal(by.get(P.psdirect).pending, 'canonical');
  assert.equal(by.get(P.direct).pending, 'mintAge');
  assert.equal(by.get(P.past).pending, null);
  assert.equal(by.get(P.grad).grad, null);

  // Flags read, mint ages not yet.
  const b = buildTokens(fx.rows, { canonical, day: '2026-12-06' });
  assert.deepEqual(b.pending.canonical, []);
  assert.deepEqual(new Set(b.pending.mintAge), new Set([P.psdirect, P.direct, P.older]));
  // A mint age that could not be read (null) keeps the token.
  const c = buildTokens(fx.rows, { canonical, mintAge: new Map([...mintAge, [P.older, null]]), day: '2026-12-06' });
  assert.ok(c.tokens.some((t) => t.mint === P.older));
  assert.equal(c.skipped.older, 0);
});

test('the result does not depend on row order or repeated rows', () => {
  const a = buildTokens(fx.rows, { canonical, mintAge, day: '2026-12-06' });
  const b = buildTokens([...fx.rows].reverse().concat(fx.rows.slice(0, 5)), { canonical, mintAge, day: '2026-12-06' });
  assert.deepEqual(b, a);
});

test('names are cleaned and cut', () => {
  const r = { ...rowsOf('quick')[0], sym: `  A\nB${'x'.repeat(40)} `, name: 'one\u0000two' };
  const { tokens } = buildTokens([r]);
  assert.equal(tokens[0].sym.length, 24);
  assert.ok(tokens[0].sym.startsWith('A B'));
  assert.equal(tokens[0].name, 'onetwo');
});

test('groups', () => {
  assert.equal(groupOf('pump-fun'), 'pump');
  assert.equal(groupOf('letsbonk-fun'), 'launchpad');
  assert.equal(groupOf('raydium'), 'direct');
  assert.equal(groupOf(undefined), 'direct');
  assert.ok(isCurve('meteora-dbc'));
  assert.ok(!isCurve('pumpswap'));
});

// Mint ages (review D4). A mint's signatures, newest first, served with limit and before as an RPC
// node does.
const D0 = Date.parse('2026-12-06T00:00:00Z') / 1000;
function mintChain(list) {
  const calls = [];
  const call = async (method, [address, o]) => {
    assert.equal(method, 'getSignaturesForAddress');
    calls.push({ address, ...o });
    const i = o.before ? list.findIndex((x) => x.signature === o.before) + 1 : 0;
    return list.slice(i, i + o.limit);
  };
  return { call, calls };
}
const sigsFrom = (t0, n, step, tag) => Array.from({ length: n }, (_, k) => ({ signature: `${tag}${k}`, blockTime: t0 + k * step, err: null })).reverse();
const fakeCg = (pools) => {
  const calls = [];
  return {
    calls,
    async get(pathname, params, opts) {
      calls.push({ pathname, params, endpoint: opts?.endpoint });
      return { data: pools.map((t) => ({ attributes: { pool_created_at: new Date(t * 1000).toISOString() } })) };
    },
  };
};

test('ageVerdict: older than the first pool\'s UTC day, born, or not known yet', () => {
  const firstT = D0 + 3600;
  assert.equal(ageVerdict(null, firstT), 'born');
  // An older single read (a number): conclusive when older than the day or not newer than the pool.
  assert.equal(ageVerdict(D0 - 1, firstT), 'older');
  assert.equal(ageVerdict(D0 + 600, firstT), 'born');
  assert.equal(ageVerdict(firstT + 1, firstT), 'unknown');
  assert.equal(ageVerdict({ t: D0 - 1, via: 'signatures' }, firstT), 'older');
  assert.equal(ageVerdict({ t: D0 + 10, via: 'signatures' }, firstT), 'born');
  assert.equal(ageVerdict({ t: firstT, via: 'pools' }, firstT), 'born');
  assert.equal(ageVerdict({ t: D0 + 7200, via: 'signatures', open: true, before: 'x' }, firstT), 'unknown');
  assert.equal(ageVerdict({ t: null, via: 'signatures' }, firstT), 'born');
  assert.equal(ageVerdict(undefined, firstT), 'unknown');
});

test('resolveMintAge: paged back to the mint\'s first signature, or to one older than the day', async () => {
  const mint = P.direct;
  // Created at 01:00 with 2500 signatures: three pages, the last one short.
  const born = mintChain(sigsFrom(D0 + 3600, 2500, 10, 'n'));
  const a = await resolveMintAge({ call: born.call, mint, firstT: D0 + 3700, priority: 1 });
  assert.deepEqual(a, { age: { t: D0 + 3600, via: 'signatures' }, pages: 3 });
  assert.deepEqual(born.calls.map((c) => [c.limit, c.before ?? null]), [[1000, null], [1000, 'n1500'], [1000, 'n500']]);
  assert.equal(MINT_PAGE_CAP, 3);
  // Trading since 22:00 the day before: its fourth page reaches back before 00:00 and it stops there.
  const list = sigsFrom(D0 - 7200, 4000, 10, 'o');
  const older = mintChain(list);
  const b = await resolveMintAge({ call: older.call, mint, firstT: D0 + 3700, pageCap: 5 });
  assert.equal(b.pages, 4);
  assert.ok(b.age.t < D0);
  assert.equal(ageVerdict(b.age, D0 + 3700), 'older');
});

test('resolveMintAge: a read stopped at its page cap is open and goes on later from where it stopped', async () => {
  const mint = P.direct;
  const list = sigsFrom(D0 - 7200, 4000, 10, 'o');
  const c1 = mintChain(list);
  const first = await resolveMintAge({ call: c1.call, mint, firstT: D0 + 3700, pageCap: 2 });
  assert.deepEqual(first, { age: { t: list[1999].blockTime, via: 'signatures', open: true, before: list[1999].signature }, pages: 2 });
  assert.equal(ageVerdict(first.age, D0 + 3700), 'unknown');
  // Resumed below the signature it stopped at: two more pages, older than the day.
  const c2 = mintChain(list);
  const next = await resolveMintAge({ call: c2.call, mint, firstT: D0 + 3700, pageCap: 2, before: first.age.before, seen: first.age.t });
  assert.deepEqual(c2.calls.map((c) => c.before), [list[1999].signature, list[2999].signature]);
  assert.equal(next.pages, 2);
  assert.equal(next.age.via, 'signatures');
  assert.equal(next.age.t, list[3999].blockTime);
  assert.equal(ageVerdict(next.age, D0 + 3700), 'older');
  // A resumed read that finds nothing older keeps the oldest time seen before.
  const c3 = mintChain(list.slice(0, 2000));
  const end = await resolveMintAge({ call: c3.call, mint, firstT: D0 + 3700, pageCap: 2, before: first.age.before, seen: first.age.t });
  assert.deepEqual(end.age, { t: first.age.t, via: 'signatures' });
});

test('resolveMintAge: a mint too busy for the page cap is looked up on Coingecko (1 credit)', async () => {
  const mint = P.direct;
  const firstT = D0 + 3700;
  const busy = () => mintChain(sigsFrom(D0 + 600, 5000, 5, 'b'));
  // A pool created the day before: an older token.
  const cg1 = fakeCg([D0 + 3700, D0 - 86400 * 3]);
  const a = await resolveMintAge({ call: busy().call, cg: cg1, mint, firstT, pageCap: 1 });
  assert.deepEqual(a, { age: { t: D0 - 86400 * 3, via: 'pools' }, pages: 1 });
  assert.deepEqual(cg1.calls, [{ pathname: `/onchain/networks/solana/tokens/${mint}/pools`, params: { include_inactive_source: true, page: 1 }, endpoint: 'tokens/pools' }]);
  assert.equal(ageVerdict(a.age, firstT), 'older');
  // Every pool from the day: born at its first pool.
  const b = await resolveMintAge({ call: busy().call, cg: fakeCg([D0 + 3700, D0 + 9000]), mint, firstT, pageCap: 1 });
  assert.deepEqual(b.age, { t: D0 + 3700, via: 'pools' });
  assert.equal(ageVerdict(b.age, firstT), 'born');
  // No pages at all (paged to the cap before): straight to Coingecko.
  const c = mintChain([]);
  const z = await resolveMintAge({ call: c.call, cg: fakeCg([]), mint, firstT, pageCap: 0 });
  assert.equal(c.calls.length, 0);
  assert.deepEqual(z, { age: { t: firstT, via: 'pools' }, pages: 0 });
  await assert.rejects(resolveMintAge({ call: busy().call, cg: fakeCg([]), mint: 'not-a-mint', firstT, pageCap: 1 }), /Solana address/);
});

test('buildTokens: a mint age not known yet keeps the token pending, apart from the day', () => {
  const firstT = rowsOf('direct')[0].t;
  const open = new Map([...mintAge, [P.direct, { t: firstT + 7200, via: 'signatures', open: true, before: 'x' }]]);
  const a = buildTokens(fx.rows, { canonical, mintAge: open, day: '2026-12-06' });
  const t = a.tokens.find((x) => x.mint === P.direct);
  assert.equal(t.pending, 'mintAge');
  assert.equal(t.ageUnknown, true);
  assert.ok(a.pending.mintAge.includes(P.direct));
  // Verified: born, or older and left out.
  const born = buildTokens(fx.rows, { canonical, mintAge: new Map([...mintAge, [P.direct, { t: firstT - 60, via: 'signatures' }]]), day: '2026-12-06' });
  const kept = born.tokens.find((x) => x.mint === P.direct);
  assert.equal(kept.pending, null);
  assert.equal(kept.ageUnknown, undefined);
  const older = buildTokens(fx.rows, { canonical, mintAge: new Map([...mintAge, [P.direct, { t: D0 - 5, via: 'pools' }]]), day: '2026-12-06' });
  assert.ok(!older.tokens.some((x) => x.mint === P.direct));
  assert.equal(older.skipped.older, 2);
});
