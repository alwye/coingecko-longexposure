import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCg, BudgetError, ApiError } from '../src/cg.js';

const KEY = 'CG-test-key-0123456789';

function fakeFetch(replies) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  };
  fn.calls = calls;
  return fn;
}

const noSleep = async () => {};

test('the key goes only in the header, and redirects are refused', async () => {
  const fetch = fakeFetch([{ body: { data: [] } }]);
  const cg = createCg({ apiKey: KEY, apiBase: 'https://pro-api.example/api/v3', fetch, sleep: noSleep });
  await cg.newPools(3);
  const { url, init } = fetch.calls[0];
  assert.equal(url, 'https://pro-api.example/api/v3/onchain/networks/solana/new_pools?include=base_token%2Cdex&page=3');
  assert.ok(!url.includes(KEY));
  assert.equal(init.headers['x-cg-pro-api-key'], KEY);
  assert.equal(init.redirect, 'error');
});

test('every attempt is a credit, counted per endpoint; 4xx is not retried', async () => {
  const fetch = fakeFetch([{ status: 500 }, { status: 429 }, { body: { data: [] } }]);
  const cg = createCg({ apiKey: KEY, apiBase: 'https://x/api/v3', fetch, sleep: noSleep });
  await cg.newPools(1);
  assert.equal(cg.usage().calls, 3);
  assert.equal(cg.usage().errors, 2);
  assert.deepEqual(cg.usage().byEndpoint, { new_pools: 3 });

  const fetch404 = fakeFetch([{ status: 404 }]);
  const cg2 = createCg({ apiKey: KEY, apiBase: 'https://x/api/v3', fetch: fetch404, sleep: noSleep });
  await assert.rejects(cg2.poolsMulti(['DjRmnhdo99bPqfUzzAtEMTFfK7txWJJPmMxBAk6Wnk8i']), ApiError);
  assert.equal(fetch404.calls.length, 1);
  assert.match(fetch404.calls[0].url, /\/onchain\/networks\/solana\/pools\/multi\/DjRmnhdo99bPqfUzzAtEMTFfK7txWJJPmMxBAk6Wnk8i$/);
});

test('the daily cap stops calls before they are sent, and usage.json keeps the count', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-cg-'));
  const usageFile = path.join(dir, 'usage.json');
  const fetch = fakeFetch([{ body: {} }]);
  const cg = createCg({ apiKey: KEY, apiBase: 'https://x/api/v3', dailyCap: 2, fetch, sleep: noSleep, usageFile });
  await cg.newPools(1);
  await cg.newPools(2);
  await assert.rejects(cg.newPools(3), BudgetError);
  assert.equal(fetch.calls.length, 2);
  assert.ok(cg.save());
  const again = createCg({ apiKey: KEY, apiBase: 'https://x/api/v3', dailyCap: 2, fetch, sleep: noSleep, usageFile });
  assert.equal(again.usage().calls, 2);
  assert.ok(!fs.readFileSync(usageFile, 'utf8').includes(KEY));
});

test('pools/multi takes 1 to 50 Solana addresses', () => {
  const cg = createCg({ apiKey: KEY, apiBase: 'https://x/api/v3', fetch: fakeFetch([{}]), sleep: noSleep });
  assert.throws(() => cg.poolsMulti([]), /1 to 50/);
  assert.throws(() => cg.poolsMulti(['../../etc']), /1 to 50/);
  assert.throws(() => cg.poolsMulti(Array(51).fill('DjRmnhdo99bPqfUzzAtEMTFfK7txWJJPmMxBAk6Wnk8i')), /1 to 50/);
});
