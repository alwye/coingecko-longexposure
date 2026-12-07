import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseNewPools, pullBirths, backfillFloor, tokenPools, oldestPool } from '../src/births.js';
import { Store } from '../src/store.js';

const page = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/new_pools-page1.json', import.meta.url), 'utf8'));
const READ_AT = 1796615220;

test('parseNewPools keeps the row fields, with the base mint and creation time', () => {
  const rows = parseNewPools(page, READ_AT);
  assert.equal(rows.length, 7);
  const r = rows[0];
  assert.deepEqual(Object.keys(r), ['pool', 'dex', 't', 'mint', 'quote', 'sym', 'name', 'img', 'cgId', 'vol', 'tx24', 'fdv', 'mcap', 'res', 'price', 'readAt']);
  assert.equal(r.t, Date.parse('2026-12-07T03:46:46Z') / 1000);
  assert.equal(r.mint, '63kHCKhELddcXoHvnFHSw6F8A8udL4zSaWNCNTkNpump');
  assert.equal(r.dex, 'pump-fun');
  assert.equal(r.quote, 'So11111111111111111111111111111111111111112');
  assert.equal(r.readAt, READ_AT);
  assert.equal(r.img, null);
  assert.equal(r.cgId, null);
  assert.ok(Number.isFinite(r.vol.h24));
  const damm = rows.find((x) => x.dex === 'meteora-damm-v2');
  assert.ok(damm);
  assert.ok(rows.some((x) => typeof x.img === 'string' && x.img.startsWith('https://assets.geckoterminal.com/')));
  // A broken item is skipped, not thrown on.
  assert.deepEqual(parseNewPools({ data: [{ attributes: { address: 'x' } }, null] }, READ_AT), []);
});

// The real page cut into pages of `size` pools, newest first, as the API pages them.
function pagedCg(size, { failAt = null } = {}) {
  const calls = [];
  return {
    calls,
    async newPools(n) {
      calls.push(n);
      if (n === failAt) throw new Error('HTTP 500');
      return { data: page.data.slice((n - 1) * size, n * size), included: page.included };
    },
  };
}

const tmpStore = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'lx-births-')));
const nowS = () => READ_AT;

test('a poll stops at the first page that holds only stored pools', async () => {
  const store = tmpStore();
  store.addBirths(parseNewPools({ data: page.data.slice(3), included: page.included }, READ_AT));
  const cg = pagedCg(3);
  const out = await pullBirths({ cg, store, nowS });
  assert.equal(out.added, 3);
  assert.equal(out.reachedKnown, true);
  assert.deepEqual(cg.calls, [1, 2]);
  assert.equal(store.rows.size, 7);
});

test('a backfill pages back to its floor and keeps no row older than it', async () => {
  const store = tmpStore();
  const floor = Date.parse('2026-12-07T03:46:42Z') / 1000;
  const cg = pagedCg(2);
  const out = await pullBirths({ cg, store, nowS, floor, parallel: 1 });
  assert.equal(out.reachedFloor, true);
  // Pages: [46:46, 46:46], [46:45, 46:42], [46:41, 46:41]: the third is all older, so it ends there.
  assert.deepEqual(cg.calls, [1, 2, 3]);
  assert.equal(store.rows.size, 4);
  assert.ok([...store.rows.values()].every((r) => r.t >= floor));
});

test('a failed page stops the pull and says so', async () => {
  const store = tmpStore();
  const out = await pullBirths({ cg: pagedCg(2, { failAt: 2 }), store, nowS });
  assert.equal(out.failed, true);
  assert.equal(out.added, 2);
});

test('the backfill floor: the newest stored row, or 00:00 UTC yesterday, never past 48 h', () => {
  const now = Date.parse('2026-12-07T05:00:00Z') / 1000;
  assert.equal(backfillFloor(null, now), Date.parse('2026-12-06T00:00:00Z') / 1000);
  assert.equal(backfillFloor(now - 600, now), now - 600);
  assert.equal(backfillFloor(now - 72 * 3600, now), now - 48 * 3600 + 60);
});

// Pages that come back in the given order of page numbers (later ones first when asked together).
function slowCg(size, { failAt = null, delays = {} } = {}) {
  const cg = pagedCg(size, { failAt });
  const inner = cg.newPools;
  cg.newPools = async (n) => {
    await new Promise((r) => setTimeout(r, delays[n] ?? 0));
    return inner(n);
  };
  return cg;
}
const T = (iso) => Date.parse(iso) / 1000;

test('a pull read in parallel counts as read only the pages in a row from its first; a failed page ends that run', async () => {
  const store = tmpStore();
  const grown = [];
  // Page 3 fails while page 4 has landed: pages 1 and 2 are the prefix.
  const cg = slowCg(2, { failAt: 3, delays: { 1: 15, 2: 10, 3: 20 } });
  const out = await pullBirths({ cg, store, nowS, floor: T('2026-12-07T00:00:00Z'), parallel: 4, maxPages: 10, onPrefix: (o) => grown.push(o.prefixPage) });
  assert.equal(out.failed, true);
  assert.equal(out.prefixPage, 2);
  assert.deepEqual(grown, [1, 2]);
  // Rows of pages 1 and 2: 03:46:46 down to 03:46:42.
  assert.equal(out.prefixNewest, T('2026-12-07T03:46:46Z'));
  assert.equal(out.prefixOldest, T('2026-12-07T03:46:42Z'));
  // Page 4 was stored (rows are never thrown away), but it does not count as read through.
  assert.ok(store.rows.size >= 4);
  assert.equal(out.reachedFloor, false);
  assert.equal(out.empty, false);
});

test('a pull resumed from a later page: the prefix starts there; stop() ends it before the next page', async () => {
  const store = tmpStore();
  const cg = pagedCg(2);
  const out = await pullBirths({ cg, store, nowS, floor: T('2026-12-07T00:00:00Z'), startPage: 2, maxPages: 10 });
  assert.deepEqual(cg.calls, [2, 3, 4, 5]);
  assert.equal(out.startPage, 2);
  // Page 5 came back empty: it ends the pull but is not part of the prefix.
  assert.equal(out.prefixPage, 4);
  assert.equal(out.prefixNewest, T('2026-12-07T03:46:45Z'));
  assert.equal(out.prefixOldest, T('2026-12-07T03:46:41Z'));
  assert.equal(out.empty, true);
  let asked = 0;
  const cg2 = pagedCg(2);
  const stopped = await pullBirths({ cg: cg2, store: tmpStore(), nowS, floor: T('2026-12-07T00:00:00Z'), maxPages: 10, stop: () => ++asked > 2 });
  assert.deepEqual(cg2.calls, [1, 2]);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.prefixPage, 2);
  assert.equal(stopped.empty, false);
});

test('tokens/{mint}/pools: one call with inactive pools; the oldest creation time', async () => {
  const calls = [];
  const cg = { get: async (...a) => (calls.push(a), { data: [{ attributes: { pool_created_at: '2026-12-06T10:00:00Z' } }, { attributes: { pool_created_at: '2026-11-30T08:00:00Z' } }, { attributes: {} }] }) };
  const mint = '63kHCKhELddcXoHvnFHSw6F8A8udL4zSaWNCNTkNpump';
  const json = await tokenPools(cg, mint, { retries: 1 });
  assert.deepEqual(calls, [[`/onchain/networks/solana/tokens/${mint}/pools`, { include_inactive_source: true, page: 1 }, { retries: 1, endpoint: 'tokens/pools' }]]);
  assert.equal(oldestPool(json), T('2026-11-30T08:00:00Z'));
  assert.equal(oldestPool({ data: [] }), null);
  assert.equal(oldestPool(null), null);
  assert.throws(() => tokenPools(cg, '../x'), /Solana address/);
});

test('an answer that is not a page of pools fails the page; it is never read as the end', async () => {
  for (const body of [{}, { errors: [{ status: '500' }] }, null, { data: [{ attributes: { address: 'x' } }] }]) {
    const grown = [];
    const cg = { calls: [], async newPools(n) { this.calls.push(n); return n === 1 ? { data: page.data.slice(0, 2), included: page.included } : body; } };
    const out = await pullBirths({ cg, store: tmpStore(), nowS, floor: T('2026-12-07T00:00:00Z'), maxPages: 10, onPrefix: (o) => grown.push(o.prefixPage) });
    assert.equal(out.failed, true, JSON.stringify(body));
    assert.equal(out.empty, false);
    assert.equal(out.prefixPage, 1);
    assert.deepEqual(grown, [1]);
    assert.deepEqual(cg.calls, [1, 2]);
  }
});
