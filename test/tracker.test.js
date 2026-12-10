// The live pipeline from an empty data folder, against a fake Coingecko and a fake Solana built from
// the real rows and reads of 6 Dec 2026 (see _source in the fixtures), on a fake clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tracker, coverGaps, addGap, resumePage, PRIORITY, ENDS_AFTER_S, ENDS_URGENT_S, FINALIZE_LATEST_S } from '../src/tracker.js';
import { Store } from '../src/store.js';
import { FileDays } from '../src/days.js';
import crypto from 'node:crypto';
import { PUMP_AMM, WSOL, POOL_HEAD_BYTES, b58decode, b58encode, poolAuthority, createRpcPool } from '../src/solana.js';
import { ataOf, TOKEN_2022, TOKEN_PROGRAM } from '../src/ends.js';
import { tradeEnds as webTradeEnds, endWords } from '../public/findings.js';
import { tradeEnds as routeTradeEnds, dayFinding } from '../src/routes.js';
import { tradeEnds as renderTradeEnds, tokenFacts as imageFacts } from '../src/render/index.js';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/day-2026-12-06.json', import.meta.url), 'utf8'));
const accounts = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/pumpswap-accounts.json', import.meta.url), 'utf8'));
const DISC = Buffer.from(accounts.accounts[0].data[0], 'base64').subarray(0, 8);
const P = fx.picks;
const at = (iso) => Date.parse(iso);
const D6 = Date.parse('2026-12-06T00:00:00Z') / 1000;
const D7 = D6 + 86400;
// The hour after midnight closes here.
const W1 = D7 + 3600;

// The blocks of a fake chain: one a slot, 0.4 s a slot from slot S0 at 00:00 UTC on 6 Dec; a block's
// first signature is `blk:<slot>`. A signature made at second t is in the first slot of that second.
const S0 = 400_000_000;
const slotTime = (slot) => D6 + Math.floor(((slot - S0) * 2) / 5);
const slotAt = (t) => S0 + Math.ceil(((t - D6) * 5) / 2);
// getSlot, getBlockTime and getBlock as a node answers them at nowS; undefined for other methods.
function blockCall(method, params, nowS) {
  if (method === 'getSlot') return slotAt(nowS) - 1;
  if (method !== 'getBlockTime' && method !== 'getBlock') return undefined;
  const slot = params[0];
  if (slotTime(slot) > nowS) throw new Error(`Block not available for slot ${slot}`);
  return method === 'getBlockTime' ? slotTime(slot) : { signatures: [`blk:${slot}`, `blk:${slot}:1`] };
}
// A list served below `before`: a block's first signature (an ends anchor) keeps the signatures of
// earlier blocks; any other signature, the ones listed after it.
function below(list, before) {
  if (!before) return list;
  if (before.startsWith('blk:')) return list.filter((s) => slotAt(s.blockTime) < Number(before.split(':')[1]));
  return list.slice(list.findIndex((s) => s.signature === before) + 1);
}
// A getTransaction reply whose logs name these instructions.
const txOf = (...names) => ({ meta: { err: null, logMessages: names.map((n) => `Program log: Instruction: ${n}`) } });

// new_pools as the API pages it: rows born by now, newest first, 20 a page.
function toApi(rows) {
  return {
    data: rows.map((r) => ({
      id: `solana_${r.pool}`, type: 'pool',
      attributes: { address: r.pool, pool_created_at: new Date(r.t * 1000).toISOString(), volume_usd: { m5: '0', h1: '0', h6: '0', h24: String(r.vol?.h24 ?? 0) }, transactions: { h24: r.tx24 } },
      relationships: { base_token: { data: { id: `solana_${r.mint}` } }, quote_token: { data: { id: `solana_${r.quote}` } }, dex: { data: { id: r.dex } } },
    })),
    included: rows.map((r) => ({ id: `solana_${r.mint}`, type: 'token', attributes: { symbol: r.sym, name: r.name, image_url: r.img, coingecko_coin_id: r.cgId } })),
  };
}

function world(clock, { failPage = null } = {}) {
  const calls = { newPools: [], poolsMulti: [], rpc: {} };
  const born = () => fx.rows.filter((r) => r.t * 1000 <= clock.ms).sort((a, b) => b.t - a.t || (a.pool < b.pool ? -1 : 1));
  const cg = {
    async newPools(page) {
      calls.newPools.push(page);
      if (page === failPage) throw Object.assign(new Error('HTTP 500'), { name: 'ApiError' });
      return toApi(born().slice((page - 1) * 20, page * 20));
    },
    async poolsMulti(addresses) {
      calls.poolsMulti.push(addresses);
      return { data: addresses.map((a) => ({ attributes: { address: a, volume_usd: { h24: '1500.5' }, transactions: { h24: { buys: 10, sells: 5, buyers: 8, sellers: 4 } } } })) };
    },
    usage: () => ({}),
    save() {},
  };
  const reads = new Map(fx.reads.map((r) => [r.pool, r]));
  const rowByPool = new Map(fx.rows.map((r) => [r.pool, r]));
  // A pump.fun curve's token account (Token-2022 mints) lists the curve's trades: here, its
  // signatures.
  const vaults = new Map(fx.rows.filter((r) => r.dex === 'pump-fun').map((r) => [ataOf(r.pool, r.mint, TOKEN_2022), r.pool]));
  // Signatures from the recorded per-minute counts, up to now, newest first.
  function signatures(address, { limit, before }) {
    if (address in fx.mintAge) return [{ signature: 's', slot: 1, err: null, blockTime: fx.mintAge[address] }];
    const r = reads.get(vaults.get(address) ?? address);
    if (!r) return [];
    const out = [];
    for (const [m, n] of r.prof) for (let k = 0; k < n; k++) out.push({ signature: `${r.pool}:${m}:${k}`, slot: 1, err: null, blockTime: r.t + m * 60 + (k % 60) });
    return below(out.filter((s) => s.blockTime * 1000 <= clock.ms).sort((a, b) => b.blockTime - a.blockTime), before).slice(0, limit);
  }
  function account(key) {
    const r = rowByPool.get(key);
    if (!r || r.dex !== 'pumpswap' || !(key in fx.canonical)) return null;
    const b = Buffer.alloc(POOL_HEAD_BYTES);
    DISC.copy(b, 0);
    b.writeUInt16LE(0, 9);
    Buffer.from(b58decode(fx.canonical[key] ? poolAuthority(r.mint) : key)).copy(b, 11);
    Buffer.from(b58decode(r.mint)).copy(b, 43);
    Buffer.from(b58decode(WSOL)).copy(b, 75);
    return { owner: PUMP_AMM, data: [b.toString('base64'), 'base64'] };
  }
  const rpc = {
    async call(method, params) {
      calls.rpc[method] = (calls.rpc[method] ?? 0) + 1;
      if (method === 'getMultipleAccounts') return { value: params[0].map(account) };
      if (method === 'getSignaturesForAddress') return signatures(params[0], params[1]);
      // Every transaction checked here is a trade.
      if (method === 'getTransaction') return txOf('Buy');
      const b = blockCall(method, params, Math.floor(clock.ms / 1000));
      if (b !== undefined) return b;
      throw new Error(`unexpected ${method}`);
    },
    capacity: () => 4,
    stats: () => ({}),
    close() {},
  };
  return { cg, rpc, calls };
}

// Waits for every job, token read, ends read and anchor read, and for what they start.
async function settle(tracker) {
  for (let i = 0; i < 50; i++) {
    const pending = [...tracker.jobs, ...tracker.inFlight.values(), ...tracker.endsInFlight.values(), ...tracker.anchorJobs.values()];
    if (!pending.length) return;
    await Promise.allSettled(pending);
  }
}

// Reads and ends due now, as the read tick starts them, and everything they start.
async function tick(tracker) {
  tracker.dueAt = 0;
  tracker.endsAt = 0;
  tracker.pumpReads();
  tracker.pumpEnds();
  await settle(tracker);
}

test('cold start: backfill from 00:00 yesterday, checks, reads, the finished day, then new births', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const clock = { ms: at('2026-12-07T01:30:00Z') };
  const { cg, rpc, calls } = world(clock);
  const store = new Store(dir);
  const days = new FileDays(dir);
  const rendered = [];
  const images = { renderDay: async (day) => rendered.push(day), status: () => ({}) };
  const tracker = new Tracker({ store, cg, rpc, images, days, now: () => clock.ms });

  tracker.load();
  tracker.refresh();
  await tracker.poll(); // empty store: backfill from 00:00 UTC yesterday
  await settle(tracker);
  // 16 rows, then an empty page; pages are asked 3 at a time, so up to 2 more.
  assert.deepEqual(calls.newPools.slice(0, 2), [1, 2]);
  assert.ok(calls.newPools.length <= 4);
  assert.equal(tracker.state.births.coveredFrom, Date.parse('2026-12-06T00:00:00Z') / 1000);
  assert.deepEqual(tracker.state.births.gaps, []);
  assert.equal(store.rows.size, 16);
  // Checks: every PumpSwap pool's flag, and the mint age of the tokens not born on a curve.
  assert.equal(store.canonical.size, Object.keys(fx.canonical).length);
  for (const [pool, flag] of Object.entries(fx.canonical)) assert.equal(store.canonical.get(pool), flag);
  assert.deepEqual(new Set(store.mintAge.keys()), new Set([P.psdirect, P.direct, P.older]));
  assert.deepEqual(tracker.pending, { canonical: [], mintAge: [] });
  const day6 = tracker.dayTokens.get('2026-12-06');
  assert.equal(day6.length, 10);

  // Reads: every token of 6 Dec is past its 20-minute read.
  tracker.pumpReads();
  await settle(tracker);
  assert.equal(tracker.counts.tokenReads, 10);
  for (const t of day6) assert.ok(store.tokenReads.get(t.mint), t.mint);
  assert.equal(store.tokenReads.get(P.hour).settled, true);
  assert.equal(store.tokenReads.get(P.past).settled, false); // traded at 01:24 on 7 Dec
  assert.deepEqual(tracker.computeDue(Math.floor(clock.ms / 1000)), []);

  // 01:30 on 7 Dec, reads done, but no trade ends yet: 6 Dec waits for them.
  assert.equal(tracker.ready('2026-12-06', Math.floor(clock.ms / 1000)), false);
  // The anchor (the first block at 01:00 on 7 Dec), then one line for each of the day's 12 pools.
  tracker.pumpEnds();
  await settle(tracker);
  assert.equal(tracker.anchors.get('2026-12-06').slot, slotAt(W1));
  assert.equal(calls.rpc.getBlock, 1);
  const pools6 = day6.flatMap((t) => t.pools.map((p) => p.pool));
  assert.equal(pools6.length, 12);
  assert.deepEqual(new Set(store.ends.keys()), new Set(pools6));
  assert.equal(tracker.counts.ends, 12);
  // A curve with no signatures here has no token account under either program: an empty line, which
  // says nothing and is not read again.
  assert.equal(store.ends.get(fx.rows.find((r) => r.mint === P.unread).pool).empty, true);
  // Here a curve's token account lists the pool's signatures and every transaction is a trade, so each
  // line gives what the reads give: the newest transaction before midnight, and one in the hour after.
  let compared = 0;
  for (const t of day6) {
    for (const p of t.pools) {
      const e = store.ends.get(p.pool);
      assert.equal(e.mint, t.mint);
      assert.equal(e.via, p.dex === 'pump-fun' ? 'vault' : 'tail');
      const r = store.reads.get(p.pool);
      if (e.empty || !r?.prof.length) continue;
      // A pool whose 200 newest signatures before 01:00 are all after midnight does not settle its last
      // trade (the model keeps its read's).
      if (e.lastKnown) assert.equal(e.last, r.inLast, p.pool);
      else assert.deepEqual([e.via, e.last, e.nDay, e.full], ['tail', null, 0, false]);
      assert.equal(e.past, r.win > 0, p.pool);
      compared++;
    }
  }
  assert.equal(compared, 9);
  assert.deepEqual(tracker.stats().ends.backlog, { '2026-12-06': 12 });
  assert.deepEqual(tracker.computeEndsDue(Math.floor(clock.ms / 1000)), []);
  assert.deepEqual(tracker.stats().ends.backlog, { '2026-12-06': 0 });

  // Reads and ends done: 6 Dec is finished, rendered, then marked complete.
  assert.equal(tracker.ready('2026-12-06', Math.floor(clock.ms / 1000)), true);
  await tracker.models();
  assert.equal(store.isComplete('2026-12-06'), true);
  assert.deepEqual(rendered, ['2026-12-06']);
  const e = days.get('2026-12-06');
  assert.equal(e.complete, true);
  assert.equal(e.model.obj.stats.born, 10);
  assert.equal(e.model.obj.stats.read, 10);
  assert.equal(e.model.obj.stats.pumpfun, 7);
  assert.deepEqual(e.model.obj.stats.leftOut, { listed: 1, migration: 1, older: 1 });
  // Today so far: nothing born yet, a model all the same.
  assert.equal(days.get('2026-12-07').model.obj.n, 0);
  assert.equal(days.get('2026-12-07').complete, false);

  // Volume: the pools 24 h to 25 h old (born 00:30 to 01:30 on 6 Dec), patched into the finished day.
  // Only the one read within 20 minutes of its 24 h mark (born 01:24:44) counts as first-day volume.
  await tracker.volume();
  assert.deepEqual(calls.poolsMulti.flat().sort(), fx.rows.filter((r) => [P.past, P.partial, P.hour].includes(r.mint)).map((r) => r.pool).sort());
  assert.deepEqual([...store.volume.values()].map((r) => [r.mint, r.firstDay]).sort(), [[P.past, false], [P.partial, false], [P.hour, true]].sort());
  const v = days.get('2026-12-06').model.obj.stats.volume;
  assert.equal(v.firstDay, 1);
  assert.equal(v.usd, 1501);
  assert.equal(days.get('2026-12-06').details.vol[days.get('2026-12-06').names.obj.mint.indexOf(P.hour)], 1500.5);

  // 04:10: a poll finds the token born at 03:45 on 7 Dec; it is read 20 minutes after birth.
  clock.ms = at('2026-12-07T04:10:00Z');
  tracker.load();
  await tracker.poll();
  await settle(tracker);
  assert.equal(store.rows.size, 17);
  assert.equal(tracker.lastPoll.reachedKnown, false);
  const due = tracker.computeDue(Math.floor(clock.ms / 1000));
  assert.deepEqual(due, [{ mint: P.nextDay, cls: 'first', born: fx.rows.find((r) => r.mint === P.nextDay).t }]);
  tracker.dueAt = 0;
  tracker.pumpReads();
  await settle(tracker);
  assert.ok(store.tokenReads.get(P.nextDay));
  // The finished day is not read again.
  assert.equal(tracker.counts.tokenReads, 11);
  await tracker.models();
  assert.equal(days.get('2026-12-07').model.obj.n, 1);
  assert.equal(days.get('2026-12-07').complete, false);

  const s = tracker.stats();
  assert.equal(s.births.coveredFrom, '2026-12-06T00:00:00Z');
  assert.equal(s.births.lastPollAt, clock.ms);
  assert.deepEqual(s.days.map((d) => [d.day, d.complete, d.tokens]), [['2026-12-05', false, 0], ['2026-12-06', true, 10], ['2026-12-07', false, 1]]);

  // Everything survives a restart.
  tracker.saveState();
  const again = new Tracker({ store: new Store(dir), cg, rpc, images, days, now: () => clock.ms });
  again.load();
  again.refresh();
  assert.equal(again.state.births.coveredFrom, tracker.state.births.coveredFrom);
  assert.deepEqual(again.computeDue(Math.floor(clock.ms / 1000)), []);
  assert.equal(again.store.ends.size, 12);
  assert.deepEqual(again.computeEndsDue(Math.floor(clock.ms / 1000)), []);
});

test('a failed backfill leaves a gap; nothing is read until a later poll closes it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const clock = { ms: at('2026-12-07T01:30:00Z') };
  const w = world(clock, { failPage: 1 });
  const store = new Store(dir);
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  await tracker.poll();
  await settle(tracker);
  assert.equal(tracker.state.births.coveredFrom, null);
  assert.equal(tracker.state.births.gaps.length, 1);
  assert.equal(tracker.covered('2026-12-06'), false);
  assert.deepEqual(tracker.computeDue(Math.floor(clock.ms / 1000)), []);

  const ok = world(clock);
  tracker.cg.newPools = ok.cg.newPools;
  clock.ms += 3 * 60_000;
  await tracker.poll();
  await settle(tracker);
  assert.equal(tracker.state.births.coveredFrom, Date.parse('2026-12-06T00:00:00Z') / 1000);
  assert.deepEqual(tracker.state.births.gaps, []);
  assert.equal(tracker.computeDue(Math.floor(clock.ms / 1000)).length, 10);
});

test('gaps: covering takes a span out, adding merges spans that overlap', () => {
  assert.deepEqual(coverGaps([{ from: 0, to: 100 }], 40, 60), [{ from: 0, to: 40 }, { from: 60, to: 100 }]);
  assert.deepEqual(coverGaps([{ from: 0, to: 100 }], 0, 200), []);
  assert.deepEqual(coverGaps([{ from: 0, to: 100 }], 100, 200), [{ from: 0, to: 100 }]);
  assert.deepEqual(addGap([{ from: 0, to: 50 }], { from: 40, to: 80 }), [{ from: 0, to: 80 }]);
  assert.deepEqual(addGap([{ from: 100, to: 150 }], { from: 0, to: 50 }), [{ from: 0, to: 50 }, { from: 100, to: 150 }]);
  assert.deepEqual(addGap([], { from: 5, to: 5 }), []);
});

test('gaps keep their page hint: copied, cut, and merged from the gap whose end the merged gap keeps', () => {
  const h = (page, pageAt = 1000) => ({ page, pageAt });
  // Copied as they are.
  assert.deepEqual(addGap([{ from: 100, to: 200, ...h(50) }], { from: 500, to: 600 }), [{ from: 100, to: 200, ...h(50) }, { from: 500, to: 600 }]);
  // A span already a gap (a resumed backfill adds it again): the gap there keeps its hint.
  assert.deepEqual(addGap([{ from: 100, to: 200, ...h(50) }], { from: 100, to: 200 }), [{ from: 100, to: 200, ...h(50) }]);
  assert.deepEqual(addGap([{ from: 150, to: 200, ...h(50) }], { from: 100, to: 200, ...h(7) }), [{ from: 100, to: 200, ...h(50) }]);
  // Inside a gap: that gap's hint.
  assert.deepEqual(addGap([{ from: 100, to: 300, ...h(50) }], { from: 150, to: 200 }), [{ from: 100, to: 300, ...h(50) }]);
  // Merged: the hint of the gap the end comes from (the page of the newest rows), none when it has none.
  assert.deepEqual(addGap([{ from: 100, to: 200, ...h(50) }, { from: 300, to: 400, ...h(9, 2000) }], { from: 150, to: 350 }), [{ from: 100, to: 400, ...h(9, 2000) }]);
  assert.deepEqual(addGap([{ from: 100, to: 200, ...h(50) }], { from: 150, to: 300 }), [{ from: 100, to: 300 }]);
  assert.deepEqual(addGap([{ from: 100, to: 200 }], { from: 50, to: 300, ...h(3) }), [{ from: 50, to: 300, ...h(3) }]);
  // Covering a part: both sides keep the hint.
  assert.deepEqual(coverGaps([{ from: 0, to: 100, ...h(7) }], 40, 60), [{ from: 0, to: 40, ...h(7) }, { from: 60, to: 100, ...h(7) }]);
});

test('backfills cut short by the page cap leave one gap, not one per poll', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const clock = { ms: at('2026-12-07T01:30:00Z') };
  const w = world(clock);
  const tracker = new Tracker({ store: new Store(dir), cg: w.cg, rpc: w.rpc, now: () => clock.ms, backfillMaxPages: 1 });
  tracker.load();
  tracker.refresh();
  for (let i = 0; i < 3; i++) {
    await tracker.poll();
    await settle(tracker);
    clock.ms += 3 * 60_000;
  }
  assert.equal(tracker.state.births.coveredFrom, null);
  assert.equal(tracker.state.births.gaps.length, 1);
  assert.equal(tracker.state.births.gaps[0].from, Date.parse('2026-12-06T00:00:00Z') / 1000);
  assert.deepEqual(tracker.computeDue(Math.floor(clock.ms / 1000)), []);
});

// A synthetic chain for the rules below: birth rows, each pool's signatures (any order), and the
// transactions getTransaction returns. new_pools and getSignaturesForAddress see only what exists by
// the clock; signatures are served with limit, before and until as an RPC node does, blocks as
// blockCall does. fail(method, params): throw to fail a call. slow: each call waits a turn.
// A valid 32-byte address per (tag, i).
const ADDR = (i, tag = 'P') => b58encode(crypto.createHash('sha256').update(`${tag}:${i}`).digest());
function synthWorld(clock, { rows = [], sigs = {}, txs = {}, failPage = null, emptyPage = null, onPage = null, fail = null, slow = false } = {}) {
  const calls = { newPools: [], rpc: {}, inFlight: 0, maxInFlight: 0, priority: {}, rpcInFlight: 0, rpcMaxInFlight: 0 };
  const cg = {
    async newPools(page) {
      calls.newPools.push(page);
      onPage?.(page);
      if (page === failPage) throw Object.assign(new Error('HTTP 500'), { name: 'ApiError' });
      calls.maxInFlight = Math.max(calls.maxInFlight, ++calls.inFlight);
      await new Promise((r) => setImmediate(r));
      calls.inFlight--;
      if (page === emptyPage) return { data: [] };
      const now = clock.ms / 1000;
      const live = rows.filter((r) => r.t <= now && r.t >= now - 48 * 3600).sort((a, b) => b.t - a.t || (a.pool < b.pool ? -1 : 1));
      return toApi(live.slice((page - 1) * 20, page * 20));
    },
    async poolsMulti() {
      return { data: [] };
    },
    async get() {
      return { data: [] };
    },
    usage: () => ({}),
    save() {},
  };
  function answer(method, params) {
    if (fail?.(method, params)) throw new Error(`rpc ${method}: HTTP 503`);
    if (method === 'getMultipleAccounts') return { value: params[0].map(() => null) };
    if (method === 'getTransaction') return txs[params[0]] ?? null;
    const b = blockCall(method, params, Math.floor(clock.ms / 1000));
    if (b !== undefined) return b;
    if (method !== 'getSignaturesForAddress') throw new Error(`unexpected ${method}`);
    const [address, o] = params;
    const list = below((sigs[address] ?? []).filter((s) => s.blockTime * 1000 <= clock.ms).sort((a, b) => b.blockTime - a.blockTime || (a.signature < b.signature ? 1 : -1)), o.before);
    const out = [];
    for (let i = 0; i < list.length && out.length < o.limit; i++) {
      if (o.until && list[i].signature === o.until) break;
      out.push(list[i]);
    }
    return out;
  }
  const rpc = {
    async call(method, params, opts) {
      calls.rpc[method] = (calls.rpc[method] ?? 0) + 1;
      (calls.priority[method] ??= new Set()).add(opts?.priority);
      calls.rpcMaxInFlight = Math.max(calls.rpcMaxInFlight, ++calls.rpcInFlight);
      try {
        if (slow) await new Promise((r) => setImmediate(r));
        return answer(method, params);
      } finally {
        calls.rpcInFlight--;
      }
    },
    capacity: () => 4,
    stats: () => ({}),
    close() {},
  };
  return { cg, rpc, calls };
}
// Pools born every `step` seconds from `from` to `to`, newest last.
function births(from, to, step) {
  const out = [];
  for (let t = from, i = 0; t <= to; t += step, i++) out.push({ pool: ADDR(i, 'P'), mint: ADDR(i, 'M'), dex: 'pump-fun', t, quote: WSOL, sym: `T${i}`, name: `Token ${i}`, img: null, cgId: null, vol: { h24: 0 }, tx24: null });
  return out;
}

test('a cold start stopped part way: its gap was saved before the first page, and a restart reads on from there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const clock = { ms: at('2026-12-07T01:30:00Z') };
  const rows = births(D6, clock.ms / 1000 - 30, 900); // 102 pools, 6 pages
  let tracker;
  let savedAtFirstPage = null;
  const w = synthWorld(clock, {
    rows,
    onPage(page) {
      if (savedAtFirstPage === null) savedAtFirstPage = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).births.gaps;
      // SIGTERM while page 3 is asked for.
      if (page === 3) tracker.stopping = true;
    },
  });
  tracker = new Tracker({ store: new Store(dir), cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  await tracker.poll();
  // On disk before any page came back: the whole span from 00:00 UTC yesterday.
  assert.deepEqual(savedAtFirstPage.map((g) => [g.from, g.to]), [[D6, clock.ms / 1000]]);
  const left = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).births;
  assert.equal(left.coveredFrom, null);
  assert.equal(left.gaps.length, 1);
  assert.equal(left.gaps[0].from, D6);
  // Pages 1 to 3 landed: the gap ends at the oldest row they had, and remembers page 3.
  const stored = new Store(dir);
  stored.loadBirths(stored.birthDays());
  assert.equal(stored.rows.size, 60);
  assert.equal(left.gaps[0].to, Math.min(...[...stored.rows.values()].map((r) => r.t)) + 1);
  assert.equal(left.gaps[0].page, 3);

  // Restart a minute later: the top is read from page 1, the gap from one page above page 3 (rows
  // move down as pools are born), not from page 1 again.
  clock.ms += 60_000;
  const w2 = synthWorld(clock, { rows });
  const again = new Tracker({ store: new Store(dir), cg: w2.cg, rpc: w2.rpc, now: () => clock.ms });
  again.load();
  again.refresh();
  await again.poll();
  assert.deepEqual(w2.calls.newPools.slice(0, 2), [1, 2]);
  assert.ok(!w2.calls.newPools.slice(1).includes(1));
  assert.deepEqual(again.state.births.gaps, []);
  assert.equal(again.state.births.coveredFrom, D6);
  assert.equal(again.store.rows.size, rows.length);
  assert.equal(again.covered('2026-12-06'), true);
});

test('a failed page leaves only the span below the pages read; the next poll resumes near it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const clock = { ms: at('2026-12-07T01:30:00Z') };
  const rows = births(D6, clock.ms / 1000 - 30, 600); // 153 pools, 8 pages
  const w = synthWorld(clock, { rows, failPage: 5 });
  const tracker = new Tracker({ store: new Store(dir), cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  await tracker.poll();
  const g = tracker.state.births.gaps;
  assert.equal(g.length, 1);
  assert.equal(g[0].from, D6);
  assert.equal(g[0].page, 4);
  // Every row above the gap is stored.
  for (const r of rows) if (r.t >= g[0].to) assert.ok(tracker.store.hasPool(r.pool));
  const before = w.calls.newPools.length;
  w.calls.newPools.length = 0;
  clock.ms += 3 * 60_000;
  const ok = synthWorld(clock, { rows });
  tracker.cg.newPools = ok.cg.newPools;
  await tracker.poll();
  assert.ok(before >= 5);
  // Page 1 for the top, then from page 4, not every page again.
  assert.deepEqual(ok.calls.newPools.slice(0, 2), [1, 4]);
  assert.ok(!ok.calls.newPools.includes(2) && !ok.calls.newPools.includes(3));
  assert.deepEqual(tracker.state.births.gaps, []);
  assert.equal(tracker.state.births.coveredFrom, D6);
  assert.equal(tracker.store.rows.size, rows.length);
});

test('an empty page part way down is not the end of the births: the gap below the pages read stays', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const clock = { ms: at('2026-12-07T01:30:00Z') };
  const rows = births(D6, clock.ms / 1000 - 30, 600); // 153 pools, 8 pages
  const w = synthWorld(clock, { rows, emptyPage: 4 });
  const tracker = new Tracker({ store: new Store(dir), cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  await tracker.poll();
  // One page at a time, so no page is served before the one above it.
  assert.equal(w.calls.maxInFlight, 1);
  // Pages 1 to 3, then the empty page 4; the poll tries the gap once more from page 2, which ends the
  // same way.
  assert.deepEqual(w.calls.newPools, [1, 2, 3, 4, 2, 3, 4]);
  assert.equal(tracker.state.births.coveredFrom, null);
  const g = tracker.state.births.gaps;
  assert.equal(g.length, 1);
  assert.equal(g[0].from, D6);
  assert.equal(g[0].to, Math.min(...[...tracker.store.rows.values()].map((r) => r.t)) + 1);
  assert.equal(g[0].page, 3);
  assert.equal(tracker.lastBackfill.failed, true);
  assert.equal(tracker.covered('2026-12-06'), false);
  assert.deepEqual(tracker.state.births.lost ?? [], []);
  // The next poll reads on from there and closes it.
  clock.ms += 3 * 60_000;
  const ok = synthWorld(clock, { rows });
  tracker.cg.newPools = ok.cg.newPools;
  await tracker.poll();
  assert.deepEqual(tracker.state.births.gaps, []);
  assert.equal(tracker.state.births.coveredFrom, D6);
  assert.equal(tracker.store.rows.size, rows.length);
});

test('births the API no longer reaches (48 h) are recorded as lost and shown with their day', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  // Down from 01:30 on 7 Dec to 14:00 on 9 Dec.
  const stop = at('2026-12-07T01:30:00Z') / 1000;
  const rows = births(D6, at('2026-12-09T14:00:00Z') / 1000, 1800);
  const store = new Store(dir);
  store.addBirths(rows.filter((r) => r.t <= stop));
  store.writeState({ births: { coveredFrom: D6, gaps: [] } });
  const clock = { ms: at('2026-12-09T14:00:00Z') };
  const w = synthWorld(clock, { rows });
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  await tracker.poll();
  const lost = tracker.state.births.lost;
  assert.equal(lost.length, 1);
  assert.ok(lost[0].from <= stop + 1800 && lost[0].from >= Math.max(...rows.filter((r) => r.t <= stop).map((r) => r.t)));
  assert.ok(Math.abs(lost[0].to - (clock.ms / 1000 - 48 * 3600 + 60)) <= 600);
  assert.deepEqual(tracker.state.births.gaps, []);
  // 7 Dec shows the span; its model says so.
  const gaps = tracker.gapsOf('2026-12-07');
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].from, new Date(lost[0].from * 1000).toISOString().replace('.000Z', 'Z'));
  assert.deepEqual(tracker.gapsOf('2026-12-05'), []);
  assert.equal(tracker.stats().births.lost.length, 1);
});

test('two gaps with page hints: a failed first page keeps both hints, and the next poll resumes each from its own', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const clock = { ms: at('2026-12-07T01:30:00Z') };
  const nowS = clock.ms / 1000;
  const rows = births(D6, nowS - 30, 60); // 1530 pools, 77 pages
  // 01:00 to 02:00 and 20:00 to 21:00 on 6 Dec were not read; each gap remembers the page of its
  // newest rows.
  const spans = [[D6 + 3600, D6 + 7200], [D6 + 72000, D6 + 75600]];
  const pageOf = (t) => Math.floor(rows.filter((r) => r.t > t).length / 20) + 1;
  const gaps = spans.map(([from, to]) => ({ from, to, page: pageOf(to), pageAt: nowS }));
  const store = new Store(dir);
  store.addBirths(rows.filter((r) => !spans.some(([a, b]) => r.t >= a && r.t < b)));
  store.writeState({ births: { coveredFrom: D6, gaps } });
  const first = resumePage(gaps[0], nowS);
  assert.ok(first > 60);
  const w = synthWorld(clock, { rows, failPage: first });
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  tracker.kickChecks = () => {};
  // Page 1 holds only stored pools; the oldest gap's first page fails: one call for it, and both gaps
  // keep their hints.
  await tracker.poll();
  assert.deepEqual(w.calls.newPools, [1, first]);
  assert.deepEqual(tracker.state.births.gaps, gaps);
  // The next poll: each gap from its own page, not from page 1.
  clock.ms += 3 * 60_000;
  const ok = synthWorld(clock, { rows });
  tracker.cg.newPools = ok.cg.newPools;
  await tracker.poll();
  const later = clock.ms / 1000;
  const starts = [resumePage(gaps[0], later), resumePage(gaps[1], later)];
  assert.equal(ok.calls.newPools[0], 1);
  assert.equal(ok.calls.newPools[1], starts[0]);
  assert.ok(ok.calls.newPools.includes(starts[1]));
  assert.ok(ok.calls.newPools.length < 20, `${ok.calls.newPools.length} pages`);
  assert.deepEqual(tracker.state.births.gaps, []);
  assert.equal(tracker.store.rows.size, rows.length);
});

// One pump.fun token born 00:30 on 6 Dec: 5 trades in its first minute, then one isolated transaction
// 24 h 10 min after its birth (00:40 on 7 Dec): the burn, or a trade. The curve's token account lists
// the trades only.
function burnCase(isBurn) {
  const born = D6 + 1800;
  const pool = ADDR(1, 'Q');
  const mint = ADDR(1, 'N');
  const row = { pool, mint, dex: 'pump-fun', t: born, quote: WSOL, sym: 'BURNT', name: 'Burnt', img: null, cgId: null, vol: { h24: 0 }, tx24: null };
  const trades = Array.from({ length: 5 }, (_, k) => ({ signature: `s${k}`, blockTime: born + 10 * k, err: null }));
  const late = { signature: 'late', blockTime: D7 + 600, err: null };
  const tx = {
    transaction: { message: { accountKeys: ['Payer1111111111111111111111111111', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e'], instructions: [{ programIdIndex: 1, accounts: [], data: '' }] } },
    meta: { err: null, innerInstructions: [], logMessages: [], loadedAddresses: { writable: [], readonly: [] } },
  };
  // The burn: the program is invoked inside the transaction (an inner instruction).
  if (isBurn) tx.meta.innerInstructions.push({ index: 0, instructions: [{ programIdIndex: 2, accounts: [], data: '' }] });
  const sigs = { [pool]: [...trades, late], [ataOf(pool, mint, TOKEN_2022)]: isBurn ? trades : [...trades, late] };
  return { born, pool, mint, row, sigs, txs: { late: tx } };
}

for (const isBurn of [true, false]) {
  test(`the day-end read of a settled token: an isolated window transaction 24 h after birth ${isBurn ? 'that is the burn does not count' : 'that is a trade counts'}`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
    const c = burnCase(isBurn);
    const store = new Store(dir);
    store.addBirths([c.row]);
    store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
    const clock = { ms: (c.born + 1200 + 5) * 1000 };
    const w = synthWorld(clock, { rows: [c.row], sigs: c.sigs, txs: c.txs });
    const days = new FileDays(dir);
    const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, days, now: () => clock.ms });
    const step = async (iso) => {
      if (iso) clock.ms = at(iso);
      tracker.load();
      tracker.refresh();
      await tick(tracker);
    };
    const check = (m) => {
      assert.equal(m.past[0], isBurn ? 0 : 1);
      assert.equal(m.stats.pastMidnight, isBurn ? 0 : 1);
      // The day: five trades in the first minute; the trail ends there unless it ran past midnight.
      assert.equal(m.tx[0], 5);
      assert.equal(m.end[0], isBurn ? Math.floor((c.born + 40 - D6) / 6) : 14400);
      assert.equal(m.stats.quiet10, isBurn ? 1 : 0);
    };
    await step(null); // 20-minute read
    await step('2026-12-06T02:31:00Z'); // 2 h read: quiet since 00:30:40, settled
    assert.equal(store.tokenReads.get(c.mint).settled, true);
    // Settled, yet due once more when the hour after midnight has closed, and not before.
    assert.deepEqual(tracker.computeDue(at('2026-12-07T00:59:00Z') / 1000), []);
    assert.deepEqual(tracker.computeDue(at('2026-12-07T01:00:10Z') / 1000).map((d) => d.cls), ['dayend']);
    await step('2026-12-07T01:00:10Z');
    assert.equal(w.calls.rpc.getTransaction, 1);
    assert.deepEqual(tracker.computeDue(at('2026-12-07T02:00:00Z') / 1000), []);
    // Reads done; no ends before 01:02, so the day waits. Without an ends line the burn check decides.
    assert.equal(w.calls.rpc.getSlot, undefined);
    assert.equal(tracker.ready('2026-12-06', at('2026-12-07T01:00:10Z') / 1000), false);
    await tracker.models();
    assert.equal(days.get('2026-12-06').model.obj.complete, false);
    check(days.get('2026-12-06').model.obj);
    // 01:02: the pool's ends line (its token account: one call), then the finished day agrees.
    assert.equal(tracker.computeEndsDue(at('2026-12-07T01:01:59Z') / 1000).length, 0);
    await step('2026-12-07T01:02:00Z');
    const e = store.ends.get(c.pool);
    assert.deepEqual([e.via, e.prog, e.last, e.past, e.n], ['vault', 't22', c.born + 40, !isBurn, isBurn ? 5 : 6]);
    assert.equal(tracker.ready('2026-12-06', at('2026-12-07T01:02:00Z') / 1000), true);
    await tracker.models();
    const m = days.get('2026-12-06').model.obj;
    assert.equal(m.complete, true);
    check(m);
  });
}

// A pump.fun token whose curve sees a fee sweep 10 min after its last trade and one more in the hour
// after midnight (sweeps touch the curve, not its token account), and a launchpad token whose pool's
// newest transactions are a fee claim and a fee collection. A row per token, each pool's signatures and
// the transactions behind them.
function sweepCase() {
  const sig = (tag, t) => ({ signature: `${tag}@${t}`, blockTime: t, err: null });
  const row = (x, dex, sym) => ({ pool: x.pool, mint: x.mint, dex, t: x.born, quote: WSOL, sym, name: sym, img: null, cgId: null, vol: { h24: 0 }, tx24: null });
  // Born 01:00 and 02:00 on 6 Dec.
  const A = { pool: ADDR(1, 'SP'), mint: ADDR(1, 'SM'), born: D6 + 3600 };
  const B = { pool: ADDR(2, 'SP'), mint: ADDR(2, 'SM'), born: D6 + 7200 };
  const tradesA = [0, 10, 20, 30, 60, 300].map((s) => sig('a', A.born + s));
  const sweepsA = [sig('sweep', A.born + 900), sig('sweep', D7 + 480)];
  const tradesB = [0, 30, 120, 600].map((s) => sig('b', B.born + s));
  const feesB = [sig('claim', B.born + 1200), sig('collect', B.born + 1500)];
  const txs = Object.fromEntries(tradesB.map((s) => [s.signature, txOf('BuyExactIn')]));
  txs[feesB[0].signature] = txOf('ClaimCreatorFee');
  txs[feesB[1].signature] = txOf('CollectFee');
  for (const s of sweepsA) txs[s.signature] = txOf('SweepProtocolFee', 'SweepCreatorFee');
  return {
    A, B, txs,
    rows: [row(A, 'pump-fun', 'SWEPT'), row(B, 'raydium-launchlab', 'CLAIMED')],
    sigs: { [A.pool]: [...tradesA, ...sweepsA], [ataOf(A.pool, A.mint, TOKEN_2022)]: tradesA, [B.pool]: [...tradesB, ...feesB] },
  };
}

test('trade ends: fee sweeps and fee claims do not end a line; the finished day ends each token at its last trade', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const c = sweepCase();
  const store = new Store(dir);
  store.addBirths(c.rows);
  store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
  const clock = { ms: at('2026-12-06T02:25:00Z') };
  const w = synthWorld(clock, { rows: c.rows, sigs: c.sigs, txs: c.txs });
  const days = new FileDays(dir);
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, days, now: () => clock.ms });
  const step = async (iso) => {
    if (iso) clock.ms = at(iso);
    tracker.load();
    tracker.refresh();
    await tick(tracker);
  };
  const ia = (m) => m.born.indexOf(Math.floor((c.A.born - D6) / 6));
  const ib = (m) => m.born.indexOf(Math.floor((c.B.born - D6) / 6));
  await step(null); // 20-minute reads
  await step('2026-12-06T10:05:00Z'); // 2 h reads
  await step('2026-12-07T01:00:10Z'); // day-end reads
  assert.equal(w.calls.rpc.getTransaction, undefined);
  // Before the ends: A's sweep at 00:08 counts as a transaction in the hour after midnight (it is not
  // the burn), and B's line runs to its fee collection.
  await tracker.models();
  let m = days.get('2026-12-06').model.obj;
  assert.equal(m.complete, false);
  assert.deepEqual([m.past[ia(m)], m.end[ia(m)], m.tx[ia(m)]], [1, 14400, 7]);
  assert.deepEqual([m.past[ib(m)], m.end[ib(m)], m.tx[ib(m)]], [0, Math.floor((c.B.born + 1500 - D6) / 6), 6]);

  // 01:02: the anchor, then A's token account (one call) and B's pool (its newest signatures, each
  // checked until a trade: three transactions).
  await step('2026-12-07T01:02:00Z');
  const a = store.ends.get(c.A.pool);
  assert.deepEqual([a.via, a.n, a.nDay, a.full, a.last, a.lastKnown, a.past, a.pastKnown], ['vault', 6, 6, true, c.A.born + 300, true, false, true]);
  const b = store.ends.get(c.B.pool);
  assert.deepEqual([b.via, b.n, b.full, b.last, b.lastKnown, b.past, b.pastKnown], ['tail', 6, true, c.B.born + 600, true, false, true]);
  assert.deepEqual(b.checked, [[c.B.born + 1500, 'N', 'CollectFee'], [c.B.born + 1200, 'N', 'ClaimCreatorFee'], [c.B.born + 600, 'T', 'BuyExactIn']]);
  assert.equal(w.calls.rpc.getTransaction, 3);
  assert.equal(a.anchorSlot, slotAt(W1));
  assert.equal(b.at, at('2026-12-07T01:02:00Z') / 1000);
  // Ends calls wait below every read in the RPC queue; the anchor's few calls go before the 2-hour
  // and 8-hour reads, so that reads cannot hold them back until the day is finalized.
  for (const method of ['getSlot', 'getBlockTime', 'getBlock']) assert.deepEqual([...w.calls.priority[method]], [PRIORITY.endsUrgent], method);
  assert.deepEqual([...w.calls.priority.getTransaction], [PRIORITY.ends]);
  assert.deepEqual([...w.calls.priority.getSignaturesForAddress].sort(), [PRIORITY.dayend, PRIORITY.first, PRIORITY.rest, PRIORITY.ends].sort());
  assert.ok(PRIORITY.ends > Math.max(PRIORITY.check, PRIORITY.dayend, PRIORITY.first, PRIORITY.rest));
  assert.ok(PRIORITY.endsUrgent < PRIORITY.rest);
  assert.equal(tracker.counts.ends, 2);
  assert.equal(tracker.counts.endsRpcCalls, w.calls.rpc.getSlot + w.calls.rpc.getBlockTime + w.calls.rpc.getBlock + 3 + 2);

  // The finished day: each token ends at its last trade, and counts what came before it.
  assert.equal(tracker.ready('2026-12-06', clock.ms / 1000), true);
  await tracker.models();
  m = days.get('2026-12-06').model.obj;
  assert.equal(m.complete, true);
  assert.deepEqual([m.past[ia(m)], m.end[ia(m)], m.tx[ia(m)]], [0, Math.floor((c.A.born + 300 - D6) / 6), 6]);
  assert.deepEqual([m.past[ib(m)], m.end[ib(m)], m.tx[ib(m)]], [0, Math.floor((c.B.born + 600 - D6) / 6), 4]);
  assert.equal(m.stats.pastMidnight, 0);
  assert.equal(m.stats.quiet10, 2);
});

test('trade ends: a failed read waits longer each time; the anchor is read once; ready waits for every pool, 12 h at most', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const c = sweepCase();
  // A's token also has a PumpSwap pool made at 01:30 on 7 Dec, after the window: it needs no ends.
  const late = { ...c.rows[0], pool: ADDR(3, 'SP'), dex: 'pumpswap', t: D7 + 5400 };
  const store = new Store(dir);
  store.addBirths([...c.rows, late]);
  store.writeState({ births: { coveredFrom: D6, gaps: [] } });
  // Every day-end read is done (read at 01:00:10).
  for (const r of c.rows) store.addReads('2026-12-06', [{ mint: r.mint, at: W1 + 10, last: r.t, settled: true }]);
  const clock = { ms: at('2026-12-07T01:00:30Z') };
  let failB = 2;
  let failSlot = 1;
  const fail = (method, params) => {
    if (method === 'getSlot' && failSlot > 0) return failSlot-- > 0;
    return method === 'getSignaturesForAddress' && params[0] === c.B.pool && failB-- > 0;
  };
  const w = synthWorld(clock, { rows: c.rows, sigs: c.sigs, txs: c.txs, fail });
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  const nowS = () => clock.ms / 1000;
  const todo = () => tracker.endsTodo('2026-12-06').map((p) => p.pool).sort();
  assert.deepEqual(todo(), [c.A.pool, c.B.pool].sort());
  // Not before 01:02.
  await tick(tracker);
  assert.equal(w.calls.rpc.getSlot, undefined);
  assert.equal(tracker.ready('2026-12-06', nowS()), false);
  // 01:02: the anchor read fails; it is tried again 2 min later.
  clock.ms = (W1 + ENDS_AFTER_S) * 1000;
  await tick(tracker);
  assert.equal(w.calls.rpc.getSlot, 1);
  assert.equal(tracker.anchors.size, 0);
  assert.match(tracker.stats().ends.lastFailure.message, /HTTP 503/);
  await tick(tracker);
  assert.equal(w.calls.rpc.getSlot, 1);
  clock.ms += 120_000;
  await tick(tracker);
  assert.equal(w.calls.rpc.getSlot, 2);
  assert.equal(tracker.anchors.get('2026-12-06').slot, slotAt(W1));
  // A is read; B's read fails, then waits 2 min, fails again, then waits 4 min.
  assert.deepEqual(todo(), [c.B.pool]);
  assert.equal(tracker.counts.endsFailures, 1);
  assert.equal(tracker.endsRetryAt.get(c.B.pool), nowS() + 120);
  assert.equal(tracker.ready('2026-12-06', nowS()), false);
  clock.ms += 60_000;
  await tick(tracker);
  assert.equal(tracker.counts.endsFailures, 1);
  clock.ms += 60_000;
  await tick(tracker);
  assert.equal(tracker.counts.endsFailures, 2);
  assert.equal(tracker.endsRetryAt.get(c.B.pool), nowS() + 240);
  assert.deepEqual(tracker.computeEndsDue(nowS()), []);
  assert.deepEqual([tracker.stats().ends.backlog, tracker.stats().ends.waiting], [{ '2026-12-06': 1 }, 1]);
  assert.match(tracker.stats().ends.lastFailure.message, /HTTP 503/);
  assert.equal(tracker.stats().ends.lastFailure.pool, c.B.pool);
  // Past 12 h the day is finished without it.
  assert.equal(tracker.ready('2026-12-06', D7 + FINALIZE_LATEST_S), true);
  clock.ms += 240_000;
  await tick(tracker);
  assert.deepEqual(todo(), []);
  assert.equal(tracker.counts.ends, 2);
  assert.equal(tracker.ready('2026-12-06', nowS()), true);
  // One anchor for the day: its block was read once.
  assert.equal(w.calls.rpc.getBlock, 1);
  assert.equal(store.ends.has(late.pool), false);
  // A line for another mint settles nothing; an empty one (a curve's token account never used under
  // either program) is not read again.
  store.addEnds('2026-12-06', [{ ...store.ends.get(c.A.pool), mint: c.B.mint }]);
  assert.deepEqual(todo(), [c.A.pool]);
  store.addEnds('2026-12-06', [{ pool: c.A.pool, mint: c.A.mint, dex: 'pump-fun', via: 'vault', empty: true, at: nowS(), anchorSlot: 1 }]);
  assert.deepEqual(todo(), []);
  // A finished day is not read, and the retries of its pools are dropped.
  store.addEnds('2026-12-06', [{ ...store.ends.get(c.B.pool), error: 'x' }]);
  tracker.endsRetryAt.set(c.B.pool, nowS() + 999);
  assert.deepEqual(todo(), [c.B.pool]);
  store.markComplete('2026-12-06');
  assert.deepEqual(tracker.computeEndsDue(nowS()), []);
  assert.equal(tracker.endsRetryAt.size, 0);
});

test('trade ends: at most the RPC capacity plus 2 in flight, as for token reads', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const rows = births(D6 + 3600, D6 + 3600 + 19 * 60, 60); // 20 pump.fun tokens
  const sigs = {};
  // The first pool's page starts 15 min after its creation, as from a node that no longer serves the
  // older signatures: a short page, but not its whole history.
  const first = (r, i) => r.t + (i === 0 ? 900 : 5);
  rows.forEach((r, i) => (sigs[ataOf(r.pool, r.mint, TOKEN_2022)] = [{ signature: `t:${r.pool}`, blockTime: first(r, i), err: null }]));
  const store = new Store(dir);
  store.addBirths(rows);
  store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
  const clock = { ms: (W1 + 600) * 1000 };
  const w = synthWorld(clock, { rows, sigs, slow: true });
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  let most = 0;
  const pump = tracker.pumpEnds.bind(tracker);
  tracker.pumpEnds = () => {
    pump();
    most = Math.max(most, tracker.endsInFlight.size);
  };
  tracker.pumpEnds();
  await settle(tracker);
  assert.equal(tracker.anchors.size, 1);
  assert.equal(most, w.rpc.capacity() + 2);
  assert.ok(w.calls.rpcMaxInFlight <= w.rpc.capacity() + 2);
  // Every pool read, each with one call (its Token-2022 account), and with its creation time.
  assert.equal(store.ends.size, 20);
  assert.equal(tracker.counts.ends, 20);
  assert.equal(w.calls.rpc.getSignaturesForAddress, 20);
  rows.forEach((r, i) => {
    const e = store.ends.get(r.pool);
    assert.deepEqual([e.prog, e.last, e.full], ['t22', first(r, i), i > 0]);
  });
});

test('trade ends: a restart part way reads only the pools left, from the same anchor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const rows = births(D6 + 3600, D6 + 3600 + 19 * 60, 60); // 20 pump.fun tokens
  const sigs = {};
  rows.forEach((r) => (sigs[ataOf(r.pool, r.mint, TOKEN_2022)] = [{ signature: `t:${r.pool}`, blockTime: r.t + 5, err: null }]));
  const store = new Store(dir);
  store.addBirths(rows);
  store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
  const clock = { ms: (W1 + 600) * 1000 };
  const w = synthWorld(clock, { rows, sigs, slow: true });
  const first = new Tracker({ store, cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  first.load();
  first.refresh();
  // Stopped (SIGTERM) once 7 lines are written: the reads in flight finish, no new one starts.
  let stopped = null;
  const add = store.addEnds.bind(store);
  store.addEnds = (day, lines) => {
    add(day, lines);
    if (store.ends.size === 7) stopped = first.stop({ waitMs: 1000 });
  };
  first.pumpEnds();
  await settle(first);
  await stopped;
  const file = path.join(dir, 'ends', '2026-12-06.jsonl');
  const linesOf = () => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const done = linesOf().length;
  assert.ok(done >= 7 && done < 20, `${done} lines`);
  // 20 minutes later a new process reads the rest, and only the rest, from the same block.
  clock.ms += 20 * 60_000;
  const w2 = synthWorld(clock, { rows, sigs });
  const again = new Tracker({ store: new Store(dir), cg: w2.cg, rpc: w2.rpc, now: () => clock.ms });
  again.load();
  again.refresh();
  assert.equal(again.endsTodo('2026-12-06').length, 20 - done);
  again.pumpEnds();
  await settle(again);
  assert.equal(w2.calls.rpc.getSignaturesForAddress, 20 - done);
  assert.equal(again.anchors.get('2026-12-06').slot, first.anchors.get('2026-12-06').slot);
  const all = linesOf();
  assert.equal(all.length, 20);
  assert.equal(new Set(all.map((e) => e.pool)).size, 20);
  assert.deepEqual([...new Set(all.map((e) => e.anchorSlot))], [slotAt(W1)]);
  assert.deepEqual(again.endsTodo('2026-12-06'), []);
});

test('trade ends: below every read in the RPC queue until 6 h after midnight, then after the day-end and 20-minute reads only', async () => {
  const rows = births(D6 + 3600, D6 + 3600 + 5 * 60, 60); // 6 pump.fun tokens
  // Two tokens of 7 Dec: one born 05:39 (its 20-minute read due at 05:59), one born 03:50 and read at
  // 04:10, not settled (its 2-hour read due at 05:50).
  const first = { ...rows[0], pool: ADDR(1, 'FP'), mint: ADDR(1, 'FM'), t: D7 + 5 * 3600 + 39 * 60 };
  const rest = { ...rows[0], pool: ADDR(2, 'FP'), mint: ADDR(2, 'FM'), t: D7 + 3 * 3600 + 50 * 60 };
  const atas = new Map(rows.map((r) => [ataOf(r.pool, r.mint, TOKEN_2022), r]));
  const kind = new Map([...rows.map((r) => [r.pool, 'dayend']), [first.pool, 'first'], [rest.pool, 'rest']]);
  // The order an RPC pool (solana.js) serves a day's day-end reads, the next day's reads and the trade
  // ends in.
  const served = async (iso) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
    const store = new Store(dir);
    store.addBirths([...rows, first, rest]);
    store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
    // Each token of 6 Dec was read 8 h after birth: its day-end read is due.
    for (const r of rows) store.addReads('2026-12-06', [{ mint: r.mint, at: r.t + 28800, last: r.t + 5, settled: true }]);
    store.addReads('2026-12-07', [{ mint: rest.mint, at: rest.t + 1200, last: rest.t + 1100, settled: false }]);
    const order = [];
    let limited = false;
    const fetch = async (url, init) => {
      const { id, params } = JSON.parse(init.body);
      // The first request gets HTTP 429: the lane pauses, and every call made meanwhile waits in its
      // queue, to be served in the queue's order.
      if (!limited) {
        limited = true;
        return { status: 429, ok: false, body: null };
      }
      const r = atas.get(params[0]);
      order.push(r ? 'ends' : kind.get(params[0]));
      const result = r ? [{ signature: `t:${r.pool}`, slot: 1, err: null, blockTime: r.t + 5 }] : [];
      return { status: 200, ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
    };
    const rpc = createRpcPool({ urls: ['https://rpc.test'], rates: [1000], fetch, pause429Ms: 20 });
    const clock = { ms: at(iso) };
    const tracker = new Tracker({ store, cg: null, rpc, now: () => clock.ms });
    tracker.load();
    tracker.refresh();
    // The anchor, as found before.
    tracker.anchors.set('2026-12-06', { slot: slotAt(W1), time: W1, sig: `blk:${slotAt(W1)}` });
    tracker.pumpReads();
    tracker.pumpEnds();
    await settle(tracker);
    rpc.close();
    assert.equal(store.ends.size, 6);
    return order.join(' ');
  };
  const dayend = Array(6).fill('dayend').join(' ');
  const ends = Array(6).fill('ends').join(' ');
  // 01:05: the day-end reads first; the trade ends wait for them (and for the next day's reads).
  assert.equal(await served('2026-12-07T01:05:00Z'), `${dayend} ${ends}`);
  // From 06:00, 6 h before the day is finished in any case, the trade ends go before the 2-hour and
  // 8-hour reads, but not before the day-end reads or the new tokens' 20-minute reads.
  assert.equal(D7 + ENDS_URGENT_S, at('2026-12-07T06:00:00Z') / 1000);
  assert.equal(await served('2026-12-07T06:00:00Z'), `${dayend} first ${ends} rest`);
  assert.ok(PRIORITY.first < PRIORITY.endsUrgent && PRIORITY.endsUrgent < PRIORITY.rest && PRIORITY.rest < PRIORITY.ends);
});

test('trade ends: a day finished at 12 h with ends missing records the pools that fell back to their reads; /healthz says so', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const c = sweepCase();
  // A third token, born 03:00: a curve whose token account has no signature under either program.
  const E = { pool: ADDR(4, 'SP'), mint: ADDR(4, 'SM'), born: D6 + 10800 };
  const rows = [...c.rows, { ...c.rows[0], pool: E.pool, mint: E.mint, t: E.born, sym: 'EMPTY', name: 'EMPTY' }];
  const sigs = { ...c.sigs, [E.pool]: [{ signature: `e@${E.born}`, blockTime: E.born + 60, err: null }] };
  // The ends read of B's pool (its signatures below the anchor) fails every time.
  const fail = (method, params) => method === 'getSignaturesForAddress' && params[0] === c.B.pool && String(params[1]?.before).startsWith('blk:');
  const store = new Store(dir);
  store.addBirths(rows);
  store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
  const clock = { ms: 0 };
  const w = synthWorld(clock, { rows, sigs, txs: c.txs, fail });
  const days = new FileDays(dir);
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, days, now: () => clock.ms });
  const step = async (iso) => {
    clock.ms = at(iso);
    tracker.load();
    tracker.refresh();
    await tick(tracker);
  };
  await step('2026-12-06T03:25:00Z'); // 20-minute reads
  await step('2026-12-06T11:05:00Z'); // later reads
  await step('2026-12-07T01:00:10Z'); // day-end reads
  await step('2026-12-07T01:02:00Z'); // trade ends: A has a line, B's read fails, E's is empty
  const counts = { pools: 3, lines: 1, lastUnknown: 0, pastUnknown: 0, empty: 1, failed: 1, unread: 0 };
  assert.deepEqual(tracker.stats().ends.days, { '2026-12-06': { ...counts, complete: false } });
  await step('2026-12-07T11:59:00Z');
  assert.equal(tracker.ready('2026-12-06', clock.ms / 1000), false);
  assert.deepEqual(tracker.waitsFor('2026-12-06'), ['ends']);
  // 12:00: finished without B's line.
  clock.ms = (D7 + FINALIZE_LATEST_S) * 1000;
  await tracker.models();
  assert.equal(store.isComplete('2026-12-06'), true);
  const marker = JSON.parse(fs.readFileSync(path.join(dir, 'days', '2026-12-06', 'complete'), 'utf8'));
  assert.deepEqual([marker.forced, marker.ends], [['ends'], counts]);
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'ends', '2026-12-06.fallback.json'), 'utf8'));
  assert.deepEqual(record, { day: '2026-12-06', at: '2026-12-07T12:00:00Z', ...counts, forced: ['ends'], fellBack: [[c.B.pool, c.B.mint, 'raydium-launchlab', 'failed'], [E.pool, E.mint, 'pump-fun', 'empty']] });
  const event = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'complete');
  assert.deepEqual([event.day, event.forced, event.ends], ['2026-12-06', ['ends'], counts]);
  // /healthz now, and after a restart (from the complete marker).
  assert.deepEqual(tracker.stats().ends.days, { '2026-12-06': { ...counts, complete: true, forced: ['ends'] } });
  const again = new Tracker({ store: new Store(dir), cg: w.cg, rpc: w.rpc, days, now: () => clock.ms });
  again.load();
  again.refresh();
  assert.deepEqual(again.stats().ends.days, { '2026-12-06': { ...counts, complete: true, forced: ['ends'] } });
  // The model counts the same: of its 3 read pools, 1 has a line it uses.
  assert.deepEqual(days.get('2026-12-06').model.obj.stats.ends, { pools: 1, readPools: 3 });
});

test('trade ends: a day whose ends were never read (the server down until after 12:00) is finished, and says so', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const rows = births(D6 + 3600, D6 + 3600 + 2 * 60, 60); // 3 pump.fun tokens, read at 20 minutes only
  const store = new Store(dir);
  store.addBirths(rows);
  store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
  for (const r of rows) {
    store.addReads('2026-12-06', [
      { pool: r.pool, mint: r.mint, dex: 'pump-fun', t: r.t, at: r.t + 1200, n: 2, ok: 2, full: true, limit: 1000, last: r.t + 60, oldest: r.t, prof: [[0, 1], [1, 1]] },
      { mint: r.mint, at: r.t + 1200, last: r.t + 60, settled: false },
    ]);
  }
  const clock = { ms: (D7 + FINALIZE_LATEST_S + 60) * 1000 };
  const w = synthWorld(clock, { rows });
  const days = new FileDays(dir);
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, days, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  await tracker.models();
  const counts = { pools: 3, lines: 0, lastUnknown: 0, pastUnknown: 0, empty: 0, failed: 0, unread: 3 };
  const marker = JSON.parse(fs.readFileSync(path.join(dir, 'days', '2026-12-06', 'complete'), 'utf8'));
  assert.deepEqual([marker.forced, marker.ends], [['ends', 'reads'], counts]);
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'ends', '2026-12-06.fallback.json'), 'utf8'));
  assert.deepEqual(record.fellBack, rows.map((r) => [r.pool, r.mint, 'pump-fun', 'unread']));
  assert.deepEqual(tracker.stats().ends.days, { '2026-12-06': { ...counts, complete: true, forced: ['ends', 'reads'] } });
  // Each line runs to its read's last transaction.
  const m = days.get('2026-12-06').model.obj;
  assert.deepEqual([m.complete, m.stats.ends, m.stats.read], [true, { pools: 0, readPools: 3 }, 3]);
  assert.equal(m.end[0], Math.floor((rows[0].t + 60 - D6) / 6));
  // So the page, the meta and the images name the newest transaction, not a last trade.
  for (const f of [webTradeEnds, routeTradeEnds, renderTradeEnds]) assert.equal(f(m), false);
  assert.equal(endWords(m).last, 'newest transaction');
  assert.match(dayFinding(m), /0 had a transaction in the hour after midnight\.$/);
  assert.equal(imageFacts(m, 0)[1].label, 'Newest transaction');
  // No trade ends are read for a finished day.
  tracker.pumpEnds();
  await settle(tracker);
  assert.equal(w.calls.rpc.getSlot, undefined);
});

test('trade ends: a curve line that counts nothing (no signature with a block time) settles its pool, as an empty one does', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const [r] = births(D6 + 3600, D6 + 3600, 60);
  // The curve's token account has one successful signature, without a block time.
  const sigs = { [ataOf(r.pool, r.mint, TOKEN_2022)]: [{ signature: 'noTime', blockTime: null, err: null }] };
  const store = new Store(dir);
  store.addBirths([r]);
  store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
  store.addReads('2026-12-06', [{ mint: r.mint, at: W1 + 10, last: r.t, settled: true }]);
  const clock = { ms: (W1 + 120) * 1000 };
  const w = synthWorld(clock, { rows: [r], sigs });
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  // 30 looks, 11 s apart.
  for (let k = 0; k < 30; k++) {
    tracker.endsAt = 0;
    tracker.pumpEnds();
    await settle(tracker);
    clock.ms += 11_000;
  }
  const e = store.ends.get(r.pool);
  assert.deepEqual([e.via, e.n, !!e.empty], ['vault', 0, false]);
  const lines = fs.readFileSync(path.join(dir, 'ends', '2026-12-06.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1, 'read once, not at every look');
  assert.deepEqual(tracker.endsTodo('2026-12-06'), []);
  assert.deepEqual(tracker.waitsFor('2026-12-06'), []);
  // It falls back to the pool's reads, and the record says why.
  assert.deepEqual(tracker.endsSummary('2026-12-06', { list: true }).fellBack, [[r.pool, r.mint, 'pump-fun', 'empty']]);
});

test('trade ends: an hour of failed calls from 01:02 delays them by that hour and the next try (at most 60 min)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tracker-'));
  const rows = births(D6 + 3600, D6 + 3600 + 9 * 60, 60); // 10 pump.fun tokens
  const sigs = {};
  rows.forEach((r) => (sigs[ataOf(r.pool, r.mint, TOKEN_2022)] = [{ signature: `t:${r.pool}`, blockTime: r.t + 5, err: null }]));
  const store = new Store(dir);
  store.addBirths(rows);
  store.writeState({ births: { coveredFrom: D6 - 86400, gaps: [] } });
  for (const r of rows) store.addReads('2026-12-06', [{ mint: r.mint, at: W1 + 10, last: r.t + 5, settled: true }]);
  const clock = { ms: (W1 + 60) * 1000 };
  // Every call fails (as after an RPC pool's tries of a 429) from 01:02 to 02:02.
  const down = (nowS) => nowS >= W1 + 120 && nowS < W1 + 3720;
  const w = synthWorld(clock, { rows, sigs, fail: () => down(clock.ms / 1000) });
  const tracker = new Tracker({ store, cg: w.cg, rpc: w.rpc, now: () => clock.ms });
  tracker.load();
  tracker.refresh();
  let doneAt = null;
  for (let m = 2; m <= 240 && doneAt === null; m++) {
    clock.ms = (W1 + m * 60) * 1000;
    await tick(tracker);
    if (store.ends.size === rows.length) doneAt = clock.ms / 1000;
  }
  // The anchor was tried at 01:02, 01:04, 01:08, 01:16 and 01:32, then at 02:04: the lines came then.
  assert.equal(doneAt, W1 + 3840);
  assert.equal(tracker.stats().ends.lastFailure.message, 'rpc getSlot: HTTP 503');
  assert.equal(tracker.counts.endsFailures, 0);
  assert.equal(tracker.ready('2026-12-06', doneAt), true);
});
