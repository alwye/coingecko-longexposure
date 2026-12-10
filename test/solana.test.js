import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { b58decode, b58encode, isAddress, decodePool, poolAuthority, createRpcPool, canonicalFlags, signaturesFor, pagedSignatures, mintAgeRead, invokes, burnCheck, BURN_PROGRAM, PUMP_AMM } from '../src/solana.js';

const accounts = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/pumpswap-accounts.json', import.meta.url), 'utf8')).accounts;

test('base58 round trip and address check', () => {
  const a = 'DjRmnhdo99bPqfUzzAtEMTFfK7txWJJPmMxBAk6Wnk8i';
  assert.equal(b58encode(b58decode(a)), a);
  assert.equal(b58decode(a).length, 32);
  assert.ok(isAddress(a));
  assert.ok(!isAddress('not an address'));
  assert.ok(!isAddress('0OIl' + a.slice(4)));
});

test('decodePool: a migration pool is canonical, a wallet pool is not', () => {
  const [mig, wallet] = accounts.map((a) => decodePool(Buffer.from(a.data[0], 'base64')));
  assert.equal(mig.canonical, true);
  assert.equal(mig.creator, poolAuthority(mig.baseMint));
  assert.equal(wallet.canonical, false);
  assert.throws(() => decodePool(Buffer.alloc(211)), /not a PumpSwap pool/);
});

// A fetch stand-in: replies by a function of (url, body, n).
function fakeFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, at: Date.now() });
    const r = await reply(url, body, calls.length);
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  fn.calls = calls;
  return fn;
}

test('rpc pool: 429 pauses the lane 3 s and the call is tried again later', async () => {
  let t = 1_000_000;
  const fetch = fakeFetch((url, body, n) => (n === 1 ? { status: 429, body: '{}' } : { body: { jsonrpc: '2.0', id: body.id, result: 'ok' } }));
  const pool = createRpcPool({ urls: ['https://a.example', 'https://b.example'], rates: [100, 100], fetch, now: () => t, pause429Ms: 3000 });
  const r = await pool.call('getSlot', []);
  assert.equal(r, 'ok');
  assert.equal(fetch.calls.length, 2);
  const s = pool.stats();
  assert.equal(s.lanes[0].http429, 1);
  // The first lane is paused, so the second try went to the other lane.
  assert.equal(fetch.calls[1].url, 'https://b.example');
  assert.equal(s.lanes[0].pausedUntil, 1_000_000 + 3000);
  pool.close();
});

test('rpc pool: a 403 block page pauses the lane a minute; a 403 with a JSON-RPC error is not retried', async () => {
  let t = 2_000_000;
  const page = '<!DOCTYPE html><title>Attention Required! | Cloudflare</title><h1>Sorry, you have been blocked</h1>';
  const fetch = fakeFetch((url, body, n) => {
    if (body.method === 'getMultipleAccounts') return { status: 403, body: { jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'A maximum of 10 accounts is allowed.' } } };
    return n === 1 ? { status: 403, body: page } : { body: { jsonrpc: '2.0', id: body.id, result: 'ok' } };
  });
  const pool = createRpcPool({ urls: ['https://a.example', 'https://b.example'], rates: [100, 100], fetch, now: () => t, pauseBlockedMs: 60_000 });
  assert.equal(await pool.call('getSlot', []), 'ok');
  let s = pool.stats();
  assert.deepEqual([s.lanes[0].blocked, s.lanes[0].errors, s.lanes[0].pausedUntil], [1, 0, 2_000_000 + 60_000]);
  assert.match(s.lanes[0].lastError, /HTTP 403 \(blocked\)/);
  // The blocked lane waits; the second try went to the other lane.
  assert.equal(fetch.calls[1].url, 'https://b.example');
  // A refusal the node explains is not a block: no pause, no retry (on the other lane, which is
  // free again a second later; the first stays paused).
  t += 1000;
  await assert.rejects(pool.call('getMultipleAccounts', [[]]), /A maximum of 10 accounts/);
  s = pool.stats();
  assert.equal(s.lanes[0].blocked + s.lanes[1].blocked, 1);
  assert.equal(fetch.calls.length, 3);
  pool.close();
});

test('rpc pool: at most 4 tries, then the call fails', async () => {
  const fetch = fakeFetch(() => ({ status: 429, body: '{}' }));
  const pool = createRpcPool({ urls: ['https://a.example'], rates: [1000], fetch, pause429Ms: 1 });
  await assert.rejects(pool.call('getSlot', []), /HTTP 429/);
  assert.equal(fetch.calls.length, 4);
  pool.close();
});

test('rpc pool: JSON-RPC errors are not retried; lower priority numbers go first', async () => {
  const order = [];
  const fetch = fakeFetch((url, body) => {
    order.push(body.params[0]);
    if (body.params[0] === 'bad') return { body: { jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'Invalid param' } } };
    return { body: { jsonrpc: '2.0', id: body.id, result: body.params[0] } };
  });
  const pool = createRpcPool({ urls: ['https://a.example'], rates: [10], fetch });
  // The first call starts at once; the rest wait for the lane and are then served by priority.
  const first = pool.call('m', ['first'], { priority: 5 });
  const low = pool.call('m', ['low'], { priority: 9 });
  const high = pool.call('m', ['high'], { priority: 0 });
  const bad = pool.call('m', ['bad'], { priority: 1 });
  await assert.rejects(bad, /Invalid param/);
  assert.deepEqual(await Promise.all([first, high, low]), ['first', 'high', 'low']);
  assert.deepEqual(order, ['first', 'high', 'bad', 'low']);
  pool.close();
});

test('rpc pool: a keyed URL never shows in errors or stats', async () => {
  const secret = 'https://user:pa55word@rpc.example/abcdef123456?api-key=topsecret99';
  const fetch = async () => { throw Object.assign(new Error(`connect failed to ${secret}`), { cause: { code: 'ECONNREFUSED' } }); };
  const pool = createRpcPool({ urls: [secret], rates: [1000], fetch, maxTries: 1 });
  const e = await pool.call('getSlot', []).catch((err) => err);
  const text = `${e.message} ${JSON.stringify(pool.stats())}`;
  for (const part of ['pa55word', 'abcdef123456', 'topsecret99']) assert.ok(!text.includes(part), part);
  pool.close();
});

test('canonicalFlags: shrinks its batch when the endpoint takes fewer accounts', async () => {
  const byKey = new Map(accounts.map((a) => [a.key, a]));
  const fetch = fakeFetch((url, body) => {
    const keys = body.params[0];
    if (keys.length > 1) return { status: 403, body: { jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'A maximum of 1 accounts is allowed.' } } };
    const a = byKey.get(keys[0]);
    return { body: { jsonrpc: '2.0', id: body.id, result: { context: { slot: 1 }, value: [a ? { owner: a.owner, data: a.data } : null] } } };
  });
  const pool = createRpcPool({ urls: ['https://a.example'], rates: [1000], fetch });
  const flags = await canonicalFlags(pool.call, [...accounts.map((a) => a.key), 'So11111111111111111111111111111111111111112']);
  assert.equal(flags.get(accounts[0].key), true);
  assert.equal(flags.get(accounts[1].key), false);
  assert.equal(flags.has('So11111111111111111111111111111111111111112'), false);
  assert.equal(accounts[0].owner, PUMP_AMM);
  pool.close();
});

test('signaturesFor sends limit and commitment', async () => {
  const fetch = fakeFetch((url, body) => ({ body: { jsonrpc: '2.0', id: body.id, result: [] } }));
  const pool = createRpcPool({ urls: ['https://a.example'], rates: [1000], fetch });
  assert.deepEqual(await signaturesFor(pool.call, 'DjRmnhdo99bPqfUzzAtEMTFfK7txWJJPmMxBAk6Wnk8i', { limit: 1000 }), []);
  assert.deepEqual(fetch.calls[0].body.params[1], { limit: 1000, commitment: 'confirmed' });
  await signaturesFor(pool.call, 'DjRmnhdo99bPqfUzzAtEMTFfK7txWJJPmMxBAk6Wnk8i', { limit: 5, before: 'b', until: 'u' });
  assert.deepEqual(fetch.calls[1].body.params[1], { limit: 5, commitment: 'confirmed', before: 'b', until: 'u' });
  pool.close();
});

// Signatures newest first, served with limit, before and until as an RPC node does.
function sigChain(list) {
  const calls = [];
  const call = async (method, [, o], opts) => {
    calls.push({ method, ...o, priority: opts?.priority });
    let i = o.before ? list.findIndex((x) => x.signature === o.before) + 1 : 0;
    const out = [];
    for (; i < list.length && out.length < o.limit; i++) {
      if (o.until && list[i].signature === o.until) break;
      out.push(list[i]);
    }
    return out;
  };
  return { call, calls };
}
const sigs = (n) => Array.from({ length: n }, (_, k) => ({ signature: `s${k}`, blockTime: 1000 + k, err: null })).reverse();

test('pagedSignatures: pages with before from the last signature, to a short page, stopAt or the cap', async () => {
  const list = sigs(25);
  const a = sigChain(list);
  const r = await pagedSignatures(a.call, 'X', { limit: 10, pageCap: 5, priority: 3 });
  assert.deepEqual(a.calls.map((c) => [c.before ?? null, c.priority]), [[null, 3], ['s15', 3], ['s5', 3]]);
  assert.deepEqual({ pages: r.pages, n: r.sigs.length, oldest: r.oldest, reached: r.reached, last: r.last }, { pages: 3, n: 25, oldest: 1000, reached: true, last: 's0' });
  // The cap first: not reached; last is where a later read goes on from.
  const b = await pagedSignatures(sigChain(list).call, 'X', { limit: 10, pageCap: 2 });
  assert.deepEqual({ pages: b.pages, reached: b.reached, last: b.last, oldest: b.oldest }, { pages: 2, reached: false, last: 's5', oldest: 1005 });
  const c = sigChain(list);
  const go = await pagedSignatures(c.call, 'X', { limit: 10, pageCap: 2, before: b.last });
  assert.deepEqual(c.calls.map((x) => x.before), ['s5']);
  assert.deepEqual({ n: go.sigs.length, reached: go.reached, last: go.last }, { n: 5, reached: true, last: 's0' });
  // stopAt sees the oldest blockTime so far.
  const d = await pagedSignatures(sigChain(list).call, 'X', { limit: 10, pageCap: 5, stopAt: (oldest) => oldest < 1012 });
  assert.deepEqual([d.pages, d.reached], [2, true]);
  // until: the read stops at the given signature.
  const e = sigChain(list);
  const u = await pagedSignatures(e.call, 'X', { limit: 10, pageCap: 5, until: 's12' });
  assert.deepEqual(u.sigs.map((x) => x.signature), list.slice(0, 12).map((x) => x.signature));
  assert.equal(e.calls[0].until, 's12');
  // mintAgeRead: stops at a signature older than `since`.
  const m = await mintAgeRead(sigChain(list).call, 'X', { since: 1013, limit: 10, pageCap: 4 });
  assert.deepEqual(m, { oldest: 1005, pages: 2, reached: true, last: 's5' });
});

// A getTransaction reply (json encoding) with the given program keys and instructions.
function txWith({ keys, top = [], inner = [], logs = [], loaded = null }) {
  return {
    transaction: { message: { accountKeys: keys, instructions: top.map((i) => ({ programIdIndex: i, accounts: [], data: '' })) } },
    meta: { err: null, innerInstructions: inner.length ? [{ index: 0, instructions: inner.map((i) => ({ programIdIndex: i, accounts: [], data: '' })) }] : [], logMessages: logs, loadedAddresses: loaded ?? { writable: [], readonly: [] } },
  };
}

test('invokes: the burn program top level, inner, through a lookup table, or named in the logs', () => {
  const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const PAYER = 'DjRmnhdo99bPqfUzzAtEMTFfK7txWJJPmMxBAk6Wnk8i';
  assert.equal(invokes(txWith({ keys: [PAYER, BURN_PROGRAM], top: [1] })), true);
  assert.equal(invokes(txWith({ keys: [PAYER, TOKEN, BURN_PROGRAM], top: [1], inner: [2] })), true);
  // Index 2 is the first loaded address (v0 transactions with lookup tables).
  assert.equal(invokes(txWith({ keys: [PAYER, TOKEN], top: [1], inner: [2], loaded: { writable: [], readonly: [BURN_PROGRAM] } })), true);
  assert.equal(invokes(txWith({ keys: [PAYER, TOKEN], top: [1], logs: [`Program ${BURN_PROGRAM} invoke [1]`] })), true);
  // Only listed as an account, never invoked: not the burn.
  assert.equal(invokes(txWith({ keys: [PAYER, TOKEN, BURN_PROGRAM], top: [1], logs: [`Program ${TOKEN} invoke [1]`] })), false);
  assert.equal(invokes(null), false);
  // jsonParsed instructions carry programId.
  assert.equal(invokes({ transaction: { message: { accountKeys: [{ pubkey: PAYER }], instructions: [{ programId: BURN_PROGRAM }] } }, meta: {} }), true);
});

test('burnCheck: getTransaction with version 1 transactions allowed; 1, 0, or null when not found', async () => {
  const calls = [];
  const replies = { burn: txWith({ keys: ['A', BURN_PROGRAM], top: [1] }), trade: txWith({ keys: ['A', 'B'], top: [1] }) };
  const call = async (method, params, opts) => {
    calls.push({ method, params, opts });
    return replies[params[0]] ?? null;
  };
  assert.equal(await burnCheck(call, 'burn', { priority: 2 }), 1);
  assert.equal(await burnCheck(call, 'trade'), 0);
  assert.equal(await burnCheck(call, 'gone'), null);
  assert.deepEqual(calls[0], { method: 'getTransaction', params: ['burn', { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }], opts: { priority: 2 } });
});
