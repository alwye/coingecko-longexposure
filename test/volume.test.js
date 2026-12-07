import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parsePoolsMulti, dueForVolume, volumeRow, AGE_S, LATE_S } from '../src/volume.js';

// pools/multi returns the same pool objects as new_pools: the real new_pools page serves here.
const page = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/new_pools-page1.json', import.meta.url), 'utf8'));

test('parsePoolsMulti: h24 volume in USD and the h24 transaction counts by pool address', () => {
  const m = parsePoolsMulti(page);
  assert.equal(m.size, page.data.length);
  const first = page.data[0].attributes;
  const v = m.get(first.address);
  assert.equal(v.usd, Number(first.volume_usd.h24));
  assert.deepEqual(v.tx, {
    buys: first.transactions.h24.buys, sells: first.transactions.h24.sells,
    buyers: first.transactions.h24.buyers, sellers: first.transactions.h24.sellers,
  });
  assert.equal(parsePoolsMulti({ data: [{ attributes: { address: 'P', volume_usd: { h24: 'n/a' } } }] }).get('P').usd, null);
  assert.equal(parsePoolsMulti(null).size, 0);
});

test('a pool is due at 24 h, once', () => {
  const t = 1796527816;
  const pools = [{ pool: 'A', t }, { pool: 'B', t: t + 100 }];
  assert.deepEqual(dueForVolume(pools, new Set(), t + AGE_S + 50).map((p) => p.pool), ['A']);
  assert.deepEqual(dueForVolume(pools, new Set(['A']), t + AGE_S + 200).map((p) => p.pool), ['B']);
});

test('a read later than 20 min after the 24 h mark is not first-day volume', () => {
  const t = 1796527816;
  const read = { usd: 1234.5, tx: { buys: 3, sells: 2, buyers: 2, sellers: 1 } };
  assert.deepEqual(volumeRow({ pool: 'A', mint: 'M', t }, read, t + AGE_S + 90), { pool: 'A', mint: 'M', at: t + AGE_S + 90, ageMin: 1442, usd: 1234.5, tx: read.tx, firstDay: true });
  assert.equal(volumeRow({ pool: 'A', mint: 'M', t }, read, t + AGE_S + LATE_S).firstDay, true);
  assert.equal(volumeRow({ pool: 'A', mint: 'M', t }, read, t + AGE_S + LATE_S + 1).firstDay, false);
  // A pool missing from the reply.
  assert.deepEqual(volumeRow({ pool: 'A', mint: 'M', t }, undefined, t + AGE_S).usd, null);
});
