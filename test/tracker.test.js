// The live pipeline from an empty data folder, against a fake Coingecko and a fake Solana built from
// the real rows and reads of 6 Dec 2026 (see _source in the fixtures), on a fake clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tracker, coverGaps, addGap } from '../src/tracker.js';
import { Store } from '../src/store.js';
import { FileDays } from '../src/days.js';
import crypto from 'node:crypto';
import { PUMP_AMM, WSOL, POOL_HEAD_BYTES, b58decode, b58encode, poolAuthority } from '../src/solana.js';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/day-2026-12-06.json', import.meta.url), 'utf8'));
const accounts = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/pumpswap-accounts.json', import.meta.url), 'utf8'));
const DISC = Buffer.from(accounts.accounts[0].data[0], 'base64').subarray(0, 8);
const P = fx.picks;
const at = (iso) => Date.parse(iso);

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
  // Signatures from the recorded per-minute counts, up to now, newest first.
  function signatures(address, limit) {
    if (address in fx.mintAge) return [{ signature: 's', slot: 1, err: null, blockTime: fx.mintAge[address] }];
    const r = reads.get(address);
    if (!r) return [];
    const out = [];
    for (const [m, n] of r.prof) for (let k = 0; k < n; k++) out.push({ signature: `${address}:${m}:${k}`, slot: 1, err: null, blockTime: r.t + m * 60 + (k % 60) });
    return out.filter((s) => s.blockTime * 1000 <= clock.ms).sort((a, b) => b.blockTime - a.blockTime).slice(0, limit);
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
      if (method === 'getSignaturesForAddress') return signatures(params[0], params[1].limit);
      throw new Error(`unexpected ${method}`);
    },
    capacity: () => 4,
    stats: () => ({}),
    close() {},
  };
  return { cg, rpc, calls };
}

async function settle(tracker) {
  for (let i = 0; i < 50; i++) {
    const pending = [...tracker.jobs, ...tracker.inFlight.values()];
    if (!pending.length) return;
    await Promise.allSettled(pending);
  }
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

  // 01:30 on 7 Dec, reads done: 6 Dec is finished, rendered, then marked complete.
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
// the clock; signatures are served with limit, before and until as an RPC node does.
const D6 = Date.parse('2026-12-06T00:00:00Z') / 1000;
const D7 = D6 + 86400;
// A valid 32-byte address per (tag, i).
const ADDR = (i, tag = 'P') => b58encode(crypto.createHash('sha256').update(`${tag}:${i}`).digest());
function synthWorld(clock, { rows = [], sigs = {}, txs = {}, failPage = null, emptyPage = null, onPage = null } = {}) {
  const calls = { newPools: [], rpc: {}, inFlight: 0, maxInFlight: 0 };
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
  const rpc = {
    async call(method, params) {
      calls.rpc[method] = (calls.rpc[method] ?? 0) + 1;
      if (method === 'getMultipleAccounts') return { value: params[0].map(() => null) };
      if (method === 'getTransaction') return txs[params[0]] ?? null;
      if (method !== 'getSignaturesForAddress') throw new Error(`unexpected ${method}`);
      const [address, o] = params;
      const list = (sigs[address] ?? []).filter((s) => s.blockTime * 1000 <= clock.ms).sort((a, b) => b.blockTime - a.blockTime || (a.signature < b.signature ? 1 : -1));
      let i = o.before ? list.findIndex((s) => s.signature === o.before) + 1 : 0;
      const out = [];
      for (; i < list.length && out.length < o.limit; i++) {
        if (o.until && list[i].signature === o.until) break;
        out.push(list[i]);
      }
      return out;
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

// One pump.fun token born 00:30 on 6 Dec: 5 transactions in its first minute, then one isolated
// transaction 24 h 10 min after its birth (00:40 on 7 Dec).
function burnCase(isBurn) {
  const born = D6 + 1800;
  const pool = ADDR(1, 'Q');
  const mint = ADDR(1, 'N');
  const row = { pool, mint, dex: 'pump-fun', t: born, quote: WSOL, sym: 'BURNT', name: 'Burnt', img: null, cgId: null, vol: { h24: 0 }, tx24: null };
  const list = Array.from({ length: 5 }, (_, k) => ({ signature: `s${k}`, blockTime: born + 10 * k, err: null }));
  list.push({ signature: 'late', blockTime: D7 + 600, err: null });
  const tx = {
    transaction: { message: { accountKeys: ['Payer1111111111111111111111111111', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e'], instructions: [{ programIdIndex: 1, accounts: [], data: '' }] } },
    meta: { err: null, innerInstructions: [], logMessages: [], loadedAddresses: { writable: [], readonly: [] } },
  };
  // The burn: the program is invoked inside the transaction (an inner instruction).
  if (isBurn) tx.meta.innerInstructions.push({ index: 0, instructions: [{ programIdIndex: 2, accounts: [], data: '' }] });
  return { born, pool, mint, row, sigs: { [pool]: list }, txs: { late: tx } };
}

for (const isBurn of [true, false]) {
  test(`the day-end read of a settled token: an isolated window transaction 24 h after birth ${isBurn ? 'that is the burn does not count' : 'that is not the burn counts'}`, async () => {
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
      tracker.dueAt = 0;
      tracker.pumpReads();
      await settle(tracker);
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
    assert.equal(tracker.ready('2026-12-06', at('2026-12-07T01:00:10Z') / 1000), true);
    await tracker.models();
    const m = days.get('2026-12-06').model.obj;
    assert.equal(m.complete, true);
    assert.equal(m.past[0], isBurn ? 0 : 1);
    assert.equal(m.stats.pastMidnight, isBurn ? 0 : 1);
    // The day: five transactions in the first minute; the trail ends there unless it ran past midnight.
    assert.equal(m.tx[0], 5);
    assert.equal(m.end[0], isBurn ? Math.floor((c.born + 40 - D6) / 6) : 14400);
    assert.equal(m.stats.quiet10, isBurn ? 1 : 0);
  });
}
