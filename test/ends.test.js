import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { anchorAt, ataOf, instructionNames, isTrade, tradeEnds, usableEnds, TOKEN_2022, TOKEN_PROGRAM, VAULT_LIMIT, TAIL_LIMIT, START_SLACK_S } from '../src/ends.js';
import { WINDOW_S } from '../src/reads.js';
import { createCall, dayPools, settledIn, anchorAtSlot, DEFAULTS, PUBLICNODE } from '../scripts/trade-ends.mjs';

const D1 = Date.UTC(2026, 11, 7) / 1000;
const W1 = D1 + WINDOW_S;
const ANCHOR = { slot: 7, time: W1 + 1, sig: 'ANCHOR' };
// A pump.fun curve and its mint (6 Dec 2026). Its Token-2022 account below was checked on chain
// (publicnode, 7 Dec): its signatures are the curve's trades.
const CURVE = 'FVc6dSASPcoy9K2ZY7PHqP7U7C7PT7tQRrmNRk8HQmK3';
const MINT = 'Bkw9JwBxSjV8SyYk2RZ9osutAXbfVVzjM1yi2fezpump';
const CURVE_T22 = 'HcB1aPWJKLSeywP6THXVGtwTLeGsCETJeqpPB7ATEbm1';
const CURVE_SPL = 'ACdXiPFh6GvrjdnEdJB3oD5LznG9Qv1FjfZdBmVd9Tgg';

// A getTransaction reply (json encoding) with these instruction names in its logs.
const txWith = (...names) => ({
  meta: {
    logMessages: [
      'Program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA invoke [1]',
      ...names.map((n) => `Program log: Instruction: ${n}`),
      'Program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA success',
    ],
  },
});
const sig = (signature, blockTime, err = null) => ({ signature, slot: 1, err, blockTime });
const FAILED = { InstructionError: [0, { Custom: 6001 }] };

// call(method, params) over fixed signature lists (by address) and transactions (by signature).
function fakeChain({ sigs = {}, txs = {}, fail = null } = {}) {
  const calls = [];
  const call = async (method, params) => {
    calls.push([method, params]);
    if (fail?.(method, params)) throw new Error(`${method}: refused`);
    if (method === 'getSignaturesForAddress') return sigs[params[0]] ?? [];
    if (method === 'getTransaction') {
      if (!(params[0] in txs)) throw new Error(`no transaction ${params[0]}`);
      return txs[params[0]];
    }
    throw new Error(`unexpected ${method}`);
  };
  return { call, calls, txCalls: () => calls.filter(([m]) => m === 'getTransaction').map(([, p]) => p[0]) };
}

test('instructionNames: the "Program log: Instruction:" names in order, without repeats', () => {
  const tx = txWith('SweepProtocolFee', 'GetAccountDataSize', 'TransferChecked', 'SweepCreatorFee', 'TransferChecked');
  tx.meta.logMessages.push('Program log: Something else', 'Program log: Instruction: TransferChecked');
  assert.deepEqual(instructionNames(tx), ['SweepProtocolFee', 'GetAccountDataSize', 'TransferChecked', 'SweepCreatorFee']);
  assert.deepEqual(instructionNames(null), []);
  assert.deepEqual(instructionNames({ meta: { logMessages: null } }), []);
});

test('isTrade: buys, sells, swaps and routes are trades; sweeps, claims, withdrawals and migrations are not', () => {
  // Fee sweeps (PumpSwap, about :08, :23, :38 and :53 past the hour).
  assert.equal(isTrade(txWith('SweepProtocolFee', 'GetAccountDataSize', 'InitializeImmutableOwner', 'InitializeAccount3', 'TransferChecked', 'SweepCreatorFee'), 'pumpswap'), false);
  assert.equal(isTrade(txWith('SweepProtocolFee'), 'pumpswap'), false);
  // Fee claims.
  assert.equal(isTrade(txWith('ClaimTradingFee2', 'TransferChecked'), 'meteora-dbc'), false);
  assert.equal(isTrade(txWith('ClaimPositionFee', 'RemoveAllLiquidity', 'TransferChecked', 'ClosePosition', 'Burn'), 'meteora-damm-v2'), false);
  assert.equal(isTrade(txWith('CollectCoinCreatorFee', 'TransferChecked'), 'pumpswap'), false);
  // Liquidity withdrawals and a migration.
  assert.equal(isTrade(txWith('Withdraw', 'TransferChecked', 'Burn'), 'pumpswap'), false);
  assert.equal(isTrade(txWith('GetAccountDataSize', 'InitializeAccount3', 'WithdrawLeftover', 'TransferChecked', 'Transfer'), 'meteora-dbc'), false);
  assert.equal(isTrade(txWith('MigrationDammV2', 'InitializePoolWithDynamicConfig', 'MintTo'), 'meteora-dbc'), false);
  // Trades, also next to a fee lookup or a fee sweep in the same transaction.
  assert.equal(isTrade(txWith('SellV2', 'TransferChecked', 'CloseAccount'), 'pumpswap'), true);
  assert.equal(isTrade(txWith('BuyExactQuoteIn', 'GetFeesWithQuoteMint', 'TransferChecked'), 'pumpswap'), true);
  assert.equal(isTrade(txWith('Route', 'BuyExactQuoteInV2', 'TransferChecked'), 'pumpswap'), true);
  assert.equal(isTrade(txWith('Swap2', 'TransferChecked'), 'meteora-dbc'), true);
  assert.equal(isTrade(txWith('SellExactIn'), 'raydium-launchlab'), true);
  assert.equal(isTrade(txWith('SweepProtocolFee', 'Buy'), 'pumpswap'), true);
  // No names at all (Raydium's AMM v4 logs none): counted as a trade, as every transaction was.
  assert.equal(isTrade(txWith(), 'pumpswap'), true);
  assert.equal(isTrade({ meta: {} }), true);
  // Raydium: every transaction, whatever its logs say.
  assert.equal(isTrade(txWith('Withdraw'), 'raydium'), true);
  // No transaction to look at.
  assert.equal(isTrade(null, 'pumpswap'), null);
  assert.equal(isTrade(undefined), null);
});

test('ataOf: a pump.fun curve\'s token account for its mint, under each token program', () => {
  assert.equal(ataOf(CURVE, MINT, TOKEN_2022), CURVE_T22);
  assert.equal(ataOf(CURVE, MINT, TOKEN_PROGRAM), CURVE_SPL);
});

test('usableEnds: a read line without an error, not empty; a curve line only when it counts a trade', () => {
  assert.equal(usableEnds({ pool: 'P', via: 'vault', last: 1, lastKnown: true }), true);
  assert.equal(usableEnds({ pool: 'P', via: 'vault', n: 1, last: 1, lastKnown: true }), true);
  assert.equal(usableEnds({ pool: 'P', via: 'tail', lastKnown: false, pastKnown: false }), true);
  // A curve line that counts no trade says nothing, whatever its other fields claim (lines written
  // before tradeEnds skipped an account with no successful signature: Token-2022 on an SPL mint).
  const none = { pool: 'P', mint: 'M', dex: 'pump-fun', via: 'vault', prog: 't22', n: 0, nDay: 0, full: true, last: null, lastKnown: true, past: false, pastKnown: true };
  assert.equal(usableEnds(none), false);
  assert.equal(usableEnds({ ...none, n: 1, nDay: 1, last: 5 }), true);
  // A tail line from an empty page is usable: the pool did nothing that day or after.
  assert.equal(usableEnds({ pool: 'P', mint: 'M', dex: 'pumpswap', via: 'tail', n: 0, nDay: 0, full: true, last: null, lastKnown: true, past: false, pastKnown: true, checked: [] }), true);
  assert.equal(usableEnds({ pool: 'P', via: 'vault', empty: true }), false);
  assert.equal(usableEnds({ pool: 'P', via: 'tail', error: 'gave up' }), false);
  assert.equal(usableEnds({ pool: 'P', error: 'x' }), false);
  assert.equal(usableEnds({ via: 'vault' }), false);
  assert.equal(usableEnds(null), false);
});

test('tradeEnds, pump.fun: the curve\'s token account under Token-2022, else under the SPL program; failed signatures skipped', async () => {
  const list = [
    sig('late', W1 + 3), // defensive: after the window, not counted
    sig('w2', W1 - 10),
    sig('w1', D1 + 5, FAILED),
    sig('d3', D1 - 100, FAILED),
    sig('d2', D1 - 200),
    sig('nt', null),
    sig('d1', D1 - 5000),
  ];
  const chain = fakeChain({ sigs: { [CURVE_T22]: [], [CURVE_SPL]: list } });
  const e = await tradeEnds(chain.call, { pool: CURVE, mint: MINT, dex: 'pump-fun' }, { d1: D1, anchor: ANCHOR, at: 123 });
  assert.deepEqual(chain.calls.map(([m, [address, opts]]) => [m, address, opts.before, opts.limit]), [
    ['getSignaturesForAddress', CURVE_T22, 'ANCHOR', VAULT_LIMIT],
    ['getSignaturesForAddress', CURVE_SPL, 'ANCHOR', VAULT_LIMIT],
  ]);
  assert.deepEqual(e, {
    pool: CURVE, mint: MINT, dex: 'pump-fun', at: 123, anchorSlot: 7, via: 'vault', prog: 'spl',
    n: 3, nDay: 2, full: true, last: D1 - 200, lastKnown: true, past: true, pastKnown: true,
  });
  assert.equal(usableEnds(e), true);
  // Under Token-2022: one call.
  const t22 = fakeChain({ sigs: { [CURVE_T22]: [sig('d', D1 - 9)] } });
  const f = await tradeEnds(t22.call, { pool: CURVE, mint: MINT, dex: 'pump-fun' }, { d1: D1, anchor: ANCHOR, at: 1 });
  assert.equal(t22.calls.length, 1);
  assert.deepEqual([f.prog, f.last, f.past, f.lastKnown], ['t22', D1 - 9, false, true]);
  // Used under neither: says nothing.
  const none = await tradeEnds(fakeChain().call, { pool: CURVE, mint: MINT, dex: 'pump-fun' }, { d1: D1, anchor: ANCHOR, at: 1 });
  assert.deepEqual(none, { pool: CURVE, mint: MINT, dex: 'pump-fun', at: 1, anchorSlot: 7, via: 'vault', empty: true });
  assert.equal(usableEnds(none), false);
});

test('tradeEnds, pump.fun: a token program whose account holds only failed signatures is skipped', async () => {
  // An SPL mint: bots that use Token-2022 leave failed buys on the curve's Token-2022 address, one in
  // the hour after midnight. The SPL account has the trades, one of them after midnight.
  const chain = fakeChain({
    sigs: {
      [CURVE_T22]: [sig('x2', D1 + 400, FAILED), sig('x1', D1 - 700, FAILED)],
      [CURVE_SPL]: [sig('w', D1 + 1200), sig('d2', D1 - 90), sig('d1', D1 - 3000)],
    },
  });
  const e = await tradeEnds(chain.call, { pool: CURVE, mint: MINT, dex: 'pump-fun' }, { d1: D1, anchor: ANCHOR, at: 9 });
  assert.deepEqual(e, {
    pool: CURVE, mint: MINT, dex: 'pump-fun', at: 9, anchorSlot: 7, via: 'vault', prog: 'spl',
    n: 3, nDay: 2, full: true, last: D1 - 90, lastKnown: true, past: true, pastKnown: true,
  });
  assert.equal(usableEnds(e), true);
  assert.deepEqual(chain.calls.map(([, [address]]) => address), [CURVE_T22, CURVE_SPL]);
});

test('tradeEnds, pump.fun: no successful signature under either program gives no usable line, so the pool keeps its read', async () => {
  const chain = fakeChain({ sigs: { [CURVE_T22]: [sig('x', D1 + 400, FAILED)], [CURVE_SPL]: [sig('y', D1 - 700, FAILED)] } });
  const e = await tradeEnds(chain.call, { pool: CURVE, mint: MINT, dex: 'pump-fun' }, { d1: D1, anchor: ANCHOR, at: 9 });
  // A usable line here would say the pool did not trade that day.
  assert.equal(usableEnds(e), false);
  assert.equal(chain.calls.length, 2);
  assert.deepEqual(e, { pool: CURVE, mint: MINT, dex: 'pump-fun', at: 9, anchorSlot: 7, via: 'vault', empty: true });
});

test('tradeEnds, pump.fun: the hour after midnight is settled only when the page reaches back into the day or is the whole history', async () => {
  const t = D1 - 20 * 3600; // created at 04:00
  const read = (list, p = {}) => tradeEnds(fakeChain({ sigs: { [CURVE_T22]: list } }).call, { pool: CURVE, mint: MINT, dex: 'pump-fun', ...p }, { d1: D1, anchor: ANCHOR, at: 1 });
  const facts = (e) => [e.n, e.full, e.last, e.lastKnown, e.past, e.pastKnown, usableEnds(e)];
  // k failed signatures in the hour after midnight (bots buying a curve that no longer trades),
  // newest first; on a page of more than 900 the oldest are at midnight itself.
  const failedWindow = (k) => Array.from({ length: k }, (_, i) => sig(`f${i}`, Math.max(D1, W1 - 1 - 4 * i), FAILED));
  // (a) The node cut the older history: a short page of them. (b) A full page of them. With no
  // successful signature the page is skipped, and the SPL address has none either: no usable line.
  for (const [list, p] of [[failedWindow(3), { t }], [failedWindow(VAULT_LIMIT), {}]]) {
    const e = await read(list, p);
    assert.deepEqual([e.empty, usableEnds(e)], [true, false]);
  }
  // The same pages with a successful signature that has no block time, so they are read: no trade
  // counted, and the hour after midnight is not settled, since older signatures may be missing.
  const untimed = sig('u', null);
  assert.deepEqual(facts(await read([untimed, ...failedWindow(3)], { t })), [0, false, null, false, false, false, false]);
  assert.deepEqual(facts(await read([untimed, ...failedWindow(VAULT_LIMIT - 1)])), [0, false, null, false, false, false, false]);
  // Without t the short page is the whole history: settled, with nothing that day or after.
  assert.deepEqual(facts(await read([untimed, ...failedWindow(3)])), [0, true, null, true, false, true, false]);
  // A full page that reaches back before midnight holds the whole hour after it: no trade there.
  const reaches = [...failedWindow(VAULT_LIMIT - 2), sig('d2', D1 - 1), sig('d1', D1 - 300)];
  assert.deepEqual(facts(await read(reaches)), [2, false, D1 - 1, true, false, true, true]);
});

test('tradeEnds, pump.fun: a page that is all in the hour after midnight', async () => {
  // Short: the account's whole history; no trade that day.
  const short = fakeChain({ sigs: { [CURVE_T22]: [sig('w2', D1 + 900), sig('w1', D1 + 60)] } });
  const a = await tradeEnds(short.call, { pool: CURVE, mint: MINT, dex: 'pump-fun' }, { d1: D1, anchor: ANCHOR, at: 1 });
  assert.deepEqual([a.n, a.nDay, a.full, a.last, a.lastKnown, a.past, a.pastKnown], [2, 0, true, null, true, true, true]);
  // Full: the day's trades are older than the page, so the last one is not known.
  const page = Array.from({ length: VAULT_LIMIT }, (_, i) => sig(`w${i}`, W1 - 1 - Math.floor(i / 2)));
  const full = fakeChain({ sigs: { [CURVE_T22]: page } });
  const b = await tradeEnds(full.call, { pool: CURVE, mint: MINT, dex: 'pump-fun' }, { d1: D1, anchor: ANCHOR, at: 1 });
  assert.deepEqual([b.n, b.nDay, b.full, b.last, b.lastKnown, b.past, b.pastKnown], [VAULT_LIMIT, 0, false, null, false, true, true]);
  assert.equal(usableEnds(b), true);
});

test('tradeEnds, other pools: the newest signatures checked one by one until a trade', async () => {
  const getTx = (s) => ['getTransaction', [s, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]];
  // A fee sweep 15 minutes after the last trade.
  const sweep = fakeChain({
    sigs: { POOL: [sig('fail', D1 - 30, FAILED), sig('s1', D1 - 60), sig('t1', D1 - 960), sig('t0', D1 - 2000)] },
    txs: { s1: txWith('SweepProtocolFee', 'SweepCreatorFee'), t1: txWith('SellV2', 'TransferChecked') },
  });
  const a = await tradeEnds(sweep.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual(sweep.calls[0], ['getSignaturesForAddress', ['POOL', { limit: TAIL_LIMIT, commitment: 'confirmed', before: 'ANCHOR' }]]);
  assert.deepEqual(sweep.calls.slice(1), [getTx('s1'), getTx('t1')]);
  assert.deepEqual(a, {
    pool: 'POOL', mint: 'M', dex: 'pumpswap', at: 5, anchorSlot: 7, via: 'tail', n: 3, nDay: 3, full: true,
    last: D1 - 960, lastKnown: true, past: false, pastKnown: true,
    checked: [[D1 - 60, 'N', 'SweepProtocolFee+SweepCreatorFee'], [D1 - 960, 'T', 'SellV2+TransferChecked']],
  });

  // A trade in the hour after midnight, under a sweep; the day's last trade is the newest in-day one.
  const win = fakeChain({
    sigs: { POOL: [sig('ws', D1 + 1700), sig('wt', D1 + 100), sig('d', D1 - 50)] },
    txs: { ws: txWith('SweepProtocolFee'), wt: txWith('BuyExactQuoteIn'), d: txWith('Swap') },
  });
  const b = await tradeEnds(win.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual(win.txCalls(), ['ws', 'wt', 'd']);
  assert.deepEqual([b.n, b.nDay, b.last, b.lastKnown, b.past, b.pastKnown], [3, 1, D1 - 50, true, true, true]);

  // Only sweeps in the window: not past, and that is known.
  const sweeps = fakeChain({ sigs: { POOL: [sig('w', D1 + 500), sig('d', D1 - 50)] }, txs: { w: txWith('SweepCreatorFee'), d: txWith('Swap') } });
  const c = await tradeEnds(sweeps.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([c.past, c.pastKnown, c.last], [false, true, D1 - 50]);
});

test('tradeEnds, other pools: what stays unknown', async () => {
  // More non-trades than the checks: the last trade is not known (the pool keeps its read).
  const many = fakeChain({
    sigs: { POOL: [sig('a', D1 - 10), sig('b', D1 - 20), sig('c', D1 - 30)] },
    txs: { a: txWith('SweepProtocolFee'), b: txWith('ClaimTradingFee'), c: txWith('Swap') },
  });
  const a = await tradeEnds(many.call, { pool: 'POOL', mint: 'M', dex: 'meteora-dbc' }, { d1: D1, anchor: ANCHOR, at: 5, checks: 2 });
  assert.deepEqual(many.txCalls(), ['a', 'b']);
  assert.deepEqual([a.last, a.lastKnown, a.past, a.pastKnown], [null, false, false, true]);
  assert.equal(usableEnds(a), true);
  // The same in the window: past not known.
  const w = fakeChain({ sigs: { POOL: [sig('a', D1 + 10), sig('b', D1 + 5), sig('d', D1 - 5)] }, txs: { a: txWith('Withdraw'), b: txWith('Withdraw'), d: txWith('Swap') } });
  const b = await tradeEnds(w.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5, checks: 1 });
  assert.deepEqual([b.past, b.pastKnown, b.last, b.lastKnown], [false, false, D1 - 5, true]);
  // A transaction the node does not return: not known.
  const gone = fakeChain({ sigs: { POOL: [sig('x', D1 - 10), sig('y', D1 - 20)] }, txs: { x: null, y: txWith('Swap') } });
  const c = await tradeEnds(gone.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual(gone.txCalls(), ['x']);
  assert.deepEqual([c.last, c.lastKnown], [null, false]);
  assert.deepEqual(c.checked, [[D1 - 10, '?', '']]);
  // An empty page: nothing that day or after, which is known.
  const empty = fakeChain();
  const d = await tradeEnds(empty.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([d.n, d.nDay, d.full, d.last, d.lastKnown, d.past, d.pastKnown, d.checked], [0, 0, true, null, true, false, true, []]);
  // A full page that is all in the window: the day is beyond it.
  const page = Array.from({ length: TAIL_LIMIT }, (_, i) => sig(`w${i}`, W1 - 1 - i));
  const full = fakeChain({ sigs: { POOL: page }, txs: { w0: txWith('Buy') } });
  const e = await tradeEnds(full.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([e.full, e.nDay, e.last, e.lastKnown, e.past, e.pastKnown], [false, 0, null, false, true, true]);
  // Raydium: the newest signature is the last trade, whatever its logs.
  const ray = fakeChain({ sigs: { POOL: [sig('r', D1 - 70)] }, txs: { r: txWith('Withdraw') } });
  const f = await tradeEnds(ray.call, { pool: 'POOL', mint: 'M', dex: 'raydium' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([f.last, f.lastKnown], [D1 - 70, true]);
  // A call that fails: the read fails, and the caller tries the pool again later.
  const down = fakeChain({ sigs: { POOL: [sig('a', D1 - 10)] }, fail: (m) => m === 'getTransaction' });
  await assert.rejects(tradeEnds(down.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 }), /refused/);
});

test('tradeEnds: a short page is the whole history only when it reaches back to the pool\'s creation', async () => {
  const t = D1 - 20 * 3600; // created at 04:00
  assert.equal(START_SLACK_S, 120);
  // A node that no longer serves the older history returns a short page without an error.
  // Curve: in-day trades kept; the newest one stands, the older ones are gone.
  const cut = fakeChain({ sigs: { [CURVE_T22]: [sig('d2', D1 - 600), sig('d1', t + 7200)] } });
  const a = await tradeEnds(cut.call, { pool: CURVE, mint: MINT, dex: 'pump-fun', t }, { d1: D1, anchor: ANCHOR, at: 1 });
  assert.deepEqual([a.full, a.last, a.lastKnown, a.past, a.pastKnown], [false, D1 - 600, true, false, true]);
  // Curve: only its trades in the window are left: it traded after midnight; its last trade of the
  // day is not known.
  const late = fakeChain({ sigs: { [CURVE_T22]: [sig('w', D1 + 300)] } });
  const b = await tradeEnds(late.call, { pool: CURVE, mint: MINT, dex: 'pump-fun', t }, { d1: D1, anchor: ANCHOR, at: 1 });
  assert.deepEqual([b.full, b.last, b.lastKnown, b.past, b.pastKnown], [false, null, false, true, true]);
  // The whole history: back to the creation (up to START_SLACK_S after it, or before it).
  for (const first of [t + START_SLACK_S, t - 30]) {
    const whole = fakeChain({ sigs: { [CURVE_T22]: [sig('w', D1 + 300), sig('c', first)] } });
    const c = await tradeEnds(whole.call, { pool: CURVE, mint: MINT, dex: 'pump-fun', t }, { d1: D1, anchor: ANCHOR, at: 1 });
    assert.deepEqual([c.full, c.last, c.lastKnown, c.past, c.pastKnown], [true, first, true, true, true]);
  }
  // Other pools: an empty page says nothing (the pool's creation is a signature on it).
  const empty = fakeChain();
  const d = await tradeEnds(empty.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap', t }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([d.full, d.last, d.lastKnown, d.past, d.pastKnown], [false, null, false, false, false]);
  assert.equal(usableEnds(d), true);
  // Only a sweep in the window is left: neither question is settled.
  const sweepOnly = fakeChain({ sigs: { POOL: [sig('w', D1 + 500)] }, txs: { w: txWith('SweepProtocolFee') } });
  const e = await tradeEnds(sweepOnly.call, { pool: 'POOL', mint: 'M', dex: 'pumpswap', t }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([e.full, e.last, e.lastKnown, e.past, e.pastKnown], [false, null, false, false, false]);
  // The same page for a pool created in the window: its whole history.
  const fresh = await tradeEnds(fakeChain({ sigs: { POOL: [sig('w', D1 + 500)] }, txs: { w: txWith('SweepProtocolFee') } }).call, { pool: 'POOL', mint: 'M', dex: 'pumpswap', t: D1 + 480 }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([fresh.full, fresh.last, fresh.lastKnown, fresh.past, fresh.pastKnown], [true, null, true, false, true]);
});

test('tradeEnds, other pools: in-day signatures that run out without a trade settle nothing unless the page is whole', async () => {
  // A full page: a trade in the window, then 195 more window signatures, then four sweeps of the day.
  const page = [sig('wt', W1 - 1), ...Array.from({ length: 195 }, (_, i) => sig(`w${i}`, W1 - 2 - i)), ...Array.from({ length: 4 }, (_, i) => sig(`s${i}`, D1 - 60 - i))];
  assert.equal(page.length, TAIL_LIMIT);
  const txs = { wt: txWith('Buy'), s0: txWith('SweepProtocolFee'), s1: txWith('SweepCreatorFee'), s2: txWith('SweepProtocolFee'), s3: txWith('ClaimTradingFee') };
  const a = await tradeEnds(fakeChain({ sigs: { POOL: page }, txs }).call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([a.full, a.past, a.pastKnown, a.last, a.lastKnown], [false, true, true, null, false]);
  // The same four sweeps on a page that is the pool's whole history: no trade that day.
  const b = await tradeEnds(fakeChain({ sigs: { POOL: page.slice(196) }, txs }).call, { pool: 'POOL', mint: 'M', dex: 'pumpswap' }, { d1: D1, anchor: ANCHOR, at: 5 });
  assert.deepEqual([b.full, b.past, b.pastKnown, b.last, b.lastKnown], [true, false, true, null, true]);
});

// A chain of blocks 0.4 s apart: block s at T0 + floor(0.4 s), its signatures first-s and last-s.
function fakeBlocks({ skipped = new Set(), head = 6_000_000, T0 = 1_796_000_000 } = {}) {
  let calls = 0;
  const timeOf = (s) => T0 + Math.floor(s * 0.4);
  const call = async (method, params) => {
    calls++;
    if (method === 'getSlot') return head;
    if (method === 'getBlockTime') {
      const s = params[0];
      if (skipped.has(s) || s > head) throw new Error(`Slot ${s} was skipped`);
      return timeOf(s);
    }
    if (method === 'getBlock') return { signatures: [`first-${params[0]}`, `last-${params[0]}`] };
    throw new Error(`unexpected ${method}`);
  };
  return { call, timeOf, calls: () => calls };
}

test('anchorAt: the first block at or after a time, and its first signature', async () => {
  const chain = fakeBlocks();
  // Blocks 3,000,000 to 3,000,002 share their second; 2,999,999 is a second earlier.
  const t = chain.timeOf(3_000_000);
  assert.equal(chain.timeOf(2_999_999), t - 1);
  assert.deepEqual(await anchorAt(chain.call, t), { slot: 3_000_000, time: t, sig: 'first-3000000' });
  // The first of them was skipped: the next one.
  const skip = fakeBlocks({ skipped: new Set([3_000_000]) });
  assert.deepEqual(await anchorAt(skip.call, t), { slot: 3_000_001, time: t, sig: 'first-3000001' });
  // A known slot: checked against the time, no search.
  const known = fakeBlocks();
  assert.deepEqual(await anchorAtSlot(known.call, 3_000_001, t), { slot: 3_000_001, time: t, sig: 'first-3000001' });
  assert.equal(known.calls(), 2);
  await assert.rejects(anchorAtSlot(known.call, 2_999_999, t), /not at or after/);
});

// fetch over a fake JSON-RPC server: reply(item) gives {result} or {error} per request; `status` a
// list of HTTP statuses to answer first.
function fakeFetch({ reply, status = [] }) {
  const bodies = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    const code = status.shift() ?? 200;
    if (code !== 200) return { status: code, ok: false, json: async () => ({}) };
    const one = (q) => ({ jsonrpc: '2.0', id: q.id, ...reply(q) });
    return { status: 200, ok: true, json: async () => (Array.isArray(body) ? body.map(one) : one(body)) };
  };
  return { fetch, bodies };
}
const quick = { sleep: () => new Promise((r) => setImmediate(r)), pauseMs: 1 };

test('the script\'s call: other methods in batches, getTransaction alone; JSON-RPC errors reject one call', async () => {
  const ff = fakeFetch({
    reply: (q) => (q.method === 'getBlockTime' && q.params[0] === 2 ? { error: { code: -32007, message: 'Slot 2 was skipped' } } : { result: `${q.method}:${q.params[0]}` }),
  });
  const { call, stats } = createCall({ url: 'https://rpc.test', rate: 1000, batch: 10, fetch: ff.fetch, ...quick });
  const out = await Promise.allSettled([call('getBlockTime', [1]), call('getBlockTime', [2]), call('getSignaturesForAddress', ['A', {}]), call('getTransaction', ['S', {}])]);
  assert.deepEqual(out.map((o) => o.value ?? o.reason.message), ['getBlockTime:1', 'getBlockTime: Slot 2 was skipped', 'getSignaturesForAddress:A', 'getTransaction:S']);
  const batched = ff.bodies.filter(Array.isArray);
  assert.equal(batched.length, 1);
  assert.deepEqual(batched[0].map((q) => q.method), ['getBlockTime', 'getBlockTime', 'getSignaturesForAddress']);
  assert.deepEqual(ff.bodies.filter((b) => !Array.isArray(b)).map((b) => b.method), ['getTransaction']);
  assert.deepEqual([stats.batches, stats.calls, stats.tx], [1, 3, 1]);
});

test('the script\'s call: a 429 slows down and tries again; it gives up after maxTries', async () => {
  const ff = fakeFetch({ reply: (q) => ({ result: q.params[0] }), status: [429, 200, 429, 200] });
  const c = createCall({ url: 'https://rpc.test', rate: 50, txRate: 50, batch: 10, fetch: ff.fetch, ...quick });
  assert.equal(await c.call('getBlockTime', [9]), 9);
  assert.equal(await c.call('getTransaction', ['S']), 'S');
  assert.equal(c.stats.http429, 2);
  assert.ok(c.rate() < 50 && c.txRate() < 50);
  // A rate-limit error inside a batch: only that call goes again.
  let once = true;
  const inner = fakeFetch({ reply: (q) => (q.params[0] === 'B' && once ? ((once = false), { error: { code: 429, message: 'Too many requests' } }) : { result: q.params[0] }) });
  const d = createCall({ url: 'https://rpc.test', rate: 1000, fetch: inner.fetch, ...quick });
  assert.deepEqual(await Promise.all([d.call('getBlockTime', ['A']), d.call('getBlockTime', ['B'])]), ['A', 'B']);
  assert.deepEqual(inner.bodies.map((b) => b.map((q) => q.params[0])), [['A', 'B'], ['B']]);
  // Always 429: rejected after maxTries.
  const down = fakeFetch({ reply: () => ({ result: 1 }), status: Array(20).fill(429) });
  const e = createCall({ url: 'https://rpc.test', rate: 1000, maxTries: 3, fetch: down.fetch, ...quick });
  const gaveUp = /gave up after 3 tries \(HTTP 429\)/;
  await assert.rejects(e.call('getSlot', []), gaveUp);
  await assert.rejects(e.call('getTransaction', ['S']), gaveUp);
  assert.equal(down.bodies.length, 6);
});

test('the script\'s call: by default at most 3 calls a second, each call of a batch counted', async () => {
  // publicnode allows about 9 to 10 calls a second an IP, shared with the live server on the same
  // machine (6 a second). Time that moves only when the call sleeps: timers run in order.
  let t = 0;
  const timers = [];
  const sleep = (ms) => new Promise((res) => timers.push({ at: t + Math.max(0, ms), res }));
  const sent = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    for (const q of Array.isArray(body) ? body : [body]) sent.push(t);
    const reply = Array.isArray(body) ? body.map((q) => ({ jsonrpc: '2.0', id: q.id, result: [] })) : { jsonrpc: '2.0', id: body.id, result: null };
    return { status: 200, ok: true, json: async () => reply };
  };
  const { call } = createCall({ url: PUBLICNODE, fetch, sleep, now: () => t });
  let done = 0;
  const jobs = [];
  for (let i = 0; i < 200; i++) jobs.push(call('getSignaturesForAddress', [`a${i}`, { limit: 1000 }]).then(() => done++));
  for (let i = 0; i < 30; i++) jobs.push(call('getTransaction', [`s${i}`, {}]).then(() => done++));
  while (done < jobs.length) {
    for (let k = 0; k < 5; k++) await new Promise((r) => setImmediate(r));
    if (!timers.length) continue;
    timers.sort((a, b) => a.at - b.at);
    const next = timers.shift();
    t = Math.max(t, next.at);
    next.res();
  }
  assert.equal(sent.length, 230);
  // The most calls sent in any one second.
  let most = 0;
  for (let i = 0, j = 0; i < sent.length; i++) {
    while (sent[i] - sent[j] >= 1000) j++;
    most = Math.max(most, i - j + 1);
  }
  assert.ok(most <= 3, `${most} calls in one second`);
  assert.deepEqual(DEFAULTS, { rate: 2, txRate: 1, batch: 2 });
});

test('the script\'s call: an error that names the RPC URL keeps the URL\'s secret parts out', async () => {
  const url = 'https://rpc.test/v1/secret123?api-key=secret456';
  // Time that moves only when the call sleeps: the 1.5 s pause after a network error takes no time.
  let clock = 0;
  const clocked = { now: () => clock, sleep: (ms) => ((clock += ms), new Promise((r) => setImmediate(r))), pauseMs: 1 };
  const messages = async (c, calls) => (await Promise.allSettled(calls.map(([m, p]) => c.call(m, p)))).map((o) => o.reason?.message ?? `resolved: ${o.value}`);
  const check = (m, start) => {
    assert.ok(!m.includes('secret123') && !m.includes('secret456'), `a secret part of the URL is in: ${m}`);
    // The URL did reach the message, with its secret parts masked.
    assert.ok(m.startsWith(start) && m.includes('***'), m);
  };
  // A fetch that fails with the URL in its message: a batched call and a getTransaction give up.
  const thrower = async (u) => {
    throw new Error(`request to ${u} failed`);
  };
  const a = await messages(createCall({ url, rate: 1000, maxTries: 2, fetch: thrower, ...clocked }), [['getSlot', []], ['getTransaction', ['S', {}]]]);
  check(a[0], 'getSlot: gave up after 2 tries (request to https://rpc.test');
  check(a[1], 'getTransaction: gave up after 2 tries (request to https://rpc.test');
  // A JSON-RPC error that quotes the URL: a batched call and a getTransaction reject with it.
  const echo = fakeFetch({ reply: () => ({ error: { code: -32000, message: `upstream ${url} failed` } }) });
  const b = await messages(createCall({ url, rate: 1000, fetch: echo.fetch, ...clocked }), [['getBlockTime', [1]], ['getTransaction', ['S', {}]]]);
  check(b[0], 'getBlockTime: upstream https://rpc.test');
  check(b[1], 'getTransaction: upstream https://rpc.test');
});

test('the script\'s pools and resume: each pool once, created before the window closed; settled pools skipped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-ends-'));
  const day = '2026-12-06';
  fs.mkdirSync(path.join(dir, 'days', day), { recursive: true });
  fs.writeFileSync(path.join(dir, 'days', day, 'names.json'), JSON.stringify({ mint: ['M1', 'M2'] }));
  const pools = [[['C1', 'pump-fun', D1 - 9000, null, 1, null], ['S1', 'pumpswap', W1 + 60, null, 1, null]], [['C2', 'pump-fun', D1 - 10, null, 1, null], ['C1', 'pump-fun', D1 - 9000, null, 1, null]]];
  fs.writeFileSync(path.join(dir, 'days', day, 'tokens.json'), JSON.stringify({ pools }));
  assert.deepEqual(dayPools(dir, day), [{ pool: 'C1', mint: 'M1', dex: 'pump-fun', t: D1 - 9000 }, { pool: 'C2', mint: 'M2', dex: 'pump-fun', t: D1 - 10 }]);
  assert.throws(() => dayPools(dir, '2026-12-05'), /build the day first/);

  const file = path.join(dir, 'ends.jsonl');
  const good = { pool: 'A', via: 'vault', anchorSlot: 7, last: 1, lastKnown: true, past: false, pastKnown: true };
  const lines = [
    good,
    { ...good, pool: 'B', via: 'tail', lastKnown: false },
    { ...good, pool: 'C' },
    { pool: 'C', via: 'tail', error: 'gave up' }, // the last line for C wins
    { pool: 'D', via: 'vault', empty: true },
    { ...good, pool: 'E', lastKnown: false },
    { ...good, pool: 'E' },
  ];
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n{"pool":"F","via`);
  const { done, anchorSlot } = settledIn(file);
  assert.deepEqual([...done].sort(), ['A', 'E']);
  assert.equal(anchorSlot, 7);
  assert.deepEqual(settledIn(path.join(dir, 'none.jsonl')), { done: new Set(), anchorSlot: null });
});
