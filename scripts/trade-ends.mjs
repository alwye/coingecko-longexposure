// node scripts/trade-ends.mjs --data DIR --day YYYY-MM-DD [--out FILE] [--rpc URL] [--rate N] [--tx-rate N]
//   [--batch N] [--checks N] [--anchor-slot N] [--pools A,B,...] [--max N]
// Trade ends of one finished day (src/ends.js): for every pool of the day's tokens, its last trade
// before midnight and whether it traded in the hour after it. Fee sweeps, fee claims, liquidity moves
// and the burn are not trades. The pools come from the day's build (DIR/days/<day>/tokens.json and
// names.json); one line a pool is appended to --out (default DIR/ends/<day>.jsonl), which the next
// build of the day uses (store.loadReads, buildDay).
// Resumable: a pool whose last line is usable and has lastKnown and pastKnown not false is not read
// again; the others are (the last line for a pool wins). A pool whose read fails gets no line: run
// again to retry it. --pools reads only these pools, --max at most N of them (pump.fun first).
// On Solana (--rpc, else SOLANA_RPC_URL, else publicnode): getSignaturesForAddress, getBlockTime,
// getSlot and getBlock go in JSON-RPC batches of --batch (default 2) at --rate calls a second
// (default 2); getTransaction goes one request at a time (publicnode answers a batch of them with
// HTTP 429) at --tx-rate a second (default 1). That is 3 calls a second in all: publicnode allows
// about 9 to 10 a second an IP and counts each call of a batch, and a live server on the same
// machine reads at 6 a second. Raise the rates only on another RPC. On a 429 the rate drops and
// calls pause 2 s.
// The anchor (the first block at or after 01:00 UTC the day after) is searched once; --anchor-slot,
// or the anchorSlot of the lines already in --out, skips the search.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { anchorAt, tradeEnds, usableEnds, TAIL_CHECKS } from '../src/ends.js';
import { WINDOW_S } from '../src/reads.js';
import { readJson, readJsonl, Store } from '../src/store.js';
import { redact, secretsFor } from '../src/log.js';
import { DAY_S, dayStart, iso, sleep as realSleep } from '../src/util.js';

export const PUBLICNODE = 'https://solana-rpc.publicnode.com';
// The default rates: 3 calls a second in all, beside a live server on publicnode.
export const DEFAULTS = Object.freeze({ rate: 2, txRate: 1, batch: 2 });
const VAULT_WORKERS = 48;
const TAIL_WORKERS = 12;

const limited = (err) => err?.code === 429 || err?.code === -32429 || /rate.?limit|too many requests/i.test(err?.message ?? '');

// call(method, params, opts) on one JSON-RPC URL. getTransaction: one request at a time at txRate a
// second; every other method: queued and sent in batches of `batch` at `rate` calls a second, at most
// `inFlight` batches at once. A 429 (HTTP, or a rate-limit error in the reply) slows the lane by a
// fifth and pauses both lanes for pauseMs, then the call is tried again; network and 5xx errors are
// tried again too, `maxTries` times in all. A JSON-RPC error rejects the call with its message.
// The rate climbs back to its start value after a run of clean batches.
export function createCall({ url, rate = DEFAULTS.rate, txRate = DEFAULTS.txRate, batch = DEFAULTS.batch, inFlight = 4, maxTries = 8, pauseMs = 2000, timeoutMs = 60000, fetch = globalThis.fetch, sleep = realSleep, now = Date.now } = {}) {
  const hidden = secretsFor({ rpcUrls: [url] });
  const clean = (s) => redact(String(s), hidden);
  const stats = { batches: 0, calls: 0, tx: 0, http429: 0, errors: 0 };
  const queue = [];
  let active = 0;
  let pumping = false;
  let pausedUntil = 0;
  let curRate = rate;
  let curTxRate = txRate;
  let okStreak = 0;
  let txOk = 0;
  let txNext = 0;

  async function post(payload) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 429) {
        await res.body?.cancel?.().catch(() => {});
        return { limited: true };
      }
      if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        return { failed: `HTTP ${res.status}` };
      }
      return { json: await res.json() };
    } catch (e) {
      return { failed: e?.name === 'TimeoutError' ? 'timed out' : e?.cause?.code || e?.message || 'network error' };
    }
  }

  const pause = (ms) => {
    pausedUntil = Math.max(pausedUntil, now() + ms);
  };
  const slowDown = () => {
    okStreak = 0;
    curRate = Math.max(1, curRate * 0.8);
    pause(pauseMs);
  };
  const rpcError = (method, err) => Object.assign(new Error(`${method}: ${clean(err?.message ?? 'error')}`), { code: err?.code ?? null });

  function again(list, why) {
    const keep = [];
    for (const q of list) {
      if (++q.tries >= maxTries) q.reject(new Error(`${q.method}: gave up after ${q.tries} tries (${clean(why)})`));
      else keep.push(q);
    }
    queue.unshift(...keep);
    pump();
  }

  async function send(list) {
    stats.batches++;
    stats.calls += list.length;
    const r = await post(list.map((q, i) => ({ jsonrpc: '2.0', id: i, method: q.method, params: q.params })));
    if (r.limited) {
      stats.http429++;
      slowDown();
      return again(list, 'HTTP 429');
    }
    if (r.failed) {
      stats.errors++;
      pause(1500);
      return again(list, r.failed);
    }
    if (!Array.isArray(r.json)) {
      // One error for the whole batch.
      const err = r.json?.error;
      if (limited(err)) {
        stats.http429++;
        slowDown();
        return again(list, 'rate limited');
      }
      stats.errors++;
      for (const q of list) q.reject(rpcError(q.method, err ?? { message: 'no list in the reply' }));
      return;
    }
    const byId = new Map(r.json.map((x) => [x?.id, x]));
    const retry = [];
    list.forEach((q, i) => {
      const x = byId.get(i);
      if (!x) return retry.push(q);
      if (x.error) {
        if (limited(x.error)) return retry.push(q);
        return q.reject(rpcError(q.method, x.error));
      }
      q.resolve(x.result ?? null);
    });
    if (retry.length) {
      stats.http429++;
      slowDown();
      again(retry, 'rate limited');
    } else if (++okStreak >= 5 && curRate < rate) {
      curRate = Math.min(rate, curRate * 1.15);
      okStreak = 0;
    }
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      // Calls made in the same tick go in one batch.
      await null;
      while (queue.length) {
        const t = now();
        if (t < pausedUntil) {
          await sleep(pausedUntil - t);
          continue;
        }
        if (active >= inFlight) {
          await sleep(20);
          continue;
        }
        const list = queue.splice(0, batch);
        active++;
        send(list)
          .catch((e) => {
            for (const q of list) q.reject(e);
          })
          .finally(() => {
            active--;
          });
        await sleep((1000 * list.length) / curRate);
      }
    } finally {
      pumping = false;
    }
  }

  async function single(method, params) {
    let why = '';
    for (let tries = 1; tries <= maxTries; tries++) {
      const t = now();
      const at = Math.max(t, txNext, pausedUntil);
      txNext = at + 1000 / curTxRate;
      if (at > t) await sleep(at - t);
      stats.tx++;
      const r = await post({ jsonrpc: '2.0', id: 1, method, params });
      const err = r.json?.error;
      if (r.limited || (err && limited(err))) {
        stats.http429++;
        curTxRate = Math.max(0.5, curTxRate * 0.8);
        pause(pauseMs);
        why = 'HTTP 429';
        continue;
      }
      if (r.failed) {
        stats.errors++;
        why = r.failed;
        await sleep(1500);
        continue;
      }
      if (err) throw rpcError(method, err);
      if (++txOk % 20 === 0 && curTxRate < txRate) curTxRate = Math.min(txRate, curTxRate * 1.1);
      return r.json?.result ?? null;
    }
    throw new Error(`${method}: gave up after ${maxTries} tries (${clean(why)})`);
  }

  function call(method, params) {
    if (method === 'getTransaction') return single(method, params);
    return new Promise((resolve, reject) => {
      queue.push({ method, params, resolve, reject, tries: 0 });
      pump();
    });
  }

  return { call, stats, rate: () => curRate, txRate: () => curTxRate };
}

// The day's pools from its build, each once, created before the window closed: [{pool, mint, dex, t}].
export function dayPools(dataDir, day) {
  const dir = path.join(dataDir, 'days', day);
  const names = readJson(path.join(dir, 'names.json'));
  const details = readJson(path.join(dir, 'tokens.json'));
  if (!Array.isArray(names?.mint) || !Array.isArray(details?.pools)) throw new Error(`${dir} has no names.json and tokens.json: build the day first`);
  const w1 = dayStart(day) + DAY_S + WINDOW_S;
  const out = [];
  const seen = new Set();
  details.pools.forEach((list, i) => {
    for (const [pool, dex, t] of list ?? []) {
      if (typeof pool !== 'string' || seen.has(pool) || !(t < w1)) continue;
      seen.add(pool);
      out.push({ pool, mint: names.mint[i], dex: dex ?? null, t });
    }
  });
  return out;
}

// The pools an ends file settles (their last line is usable, with lastKnown and pastKnown not false),
// and the anchor slot its lines were read from.
export function settledIn(file) {
  const lastLine = new Map();
  readJsonl(file, (e) => {
    if (typeof e?.pool === 'string') lastLine.set(e.pool, e);
  });
  const done = new Set();
  let anchorSlot = null;
  for (const [pool, e] of lastLine) {
    if (anchorSlot === null && Number.isInteger(e.anchorSlot)) anchorSlot = e.anchorSlot;
    if (usableEnds(e) && e.lastKnown !== false && e.pastKnown !== false) done.add(pool);
  }
  return { done, anchorSlot };
}

// The anchor at a known slot: that block's time (at or after t) and its first signature.
export async function anchorAtSlot(call, slot, t) {
  const time = await call('getBlockTime', [slot]);
  if (!Number.isFinite(time) || time < t) throw new Error(`anchor: block ${slot} is not at or after ${iso(t)}`);
  const blk = await call('getBlock', [slot, { transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 1, commitment: 'finalized' }]);
  const sig = blk?.signatures?.[0];
  if (typeof sig !== 'string') throw new Error(`anchor: no signatures in block ${slot}`);
  return { slot, time, sig };
}

function parseArgs(argv) {
  const opt = (name, fallback = null) => {
    const i = argv.indexOf(name);
    return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
  };
  const num = (name, fallback) => {
    const v = Number(opt(name, fallback));
    if (!Number.isFinite(v) || v <= 0) throw new Error(`${name} must be a positive number`);
    return v;
  };
  return {
    data: opt('--data'),
    day: opt('--day'),
    out: opt('--out'),
    rpc: opt('--rpc', process.env.SOLANA_RPC_URL || PUBLICNODE),
    rate: num('--rate', DEFAULTS.rate),
    txRate: num('--tx-rate', DEFAULTS.txRate),
    batch: Math.floor(num('--batch', DEFAULTS.batch)),
    checks: Math.floor(num('--checks', TAIL_CHECKS)),
    anchorSlot: opt('--anchor-slot') === null ? null : Math.floor(num('--anchor-slot')),
    pools: opt('--pools') === null ? null : new Set(opt('--pools').split(',').map((s) => s.trim()).filter(Boolean)),
    max: opt('--max') === null ? null : Math.floor(num('--max')),
  };
}

const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function main() {
  let a;
  try {
    a = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (!a.data || !a.day || !Number.isFinite(dayStart(a.day))) {
    console.error('usage: node scripts/trade-ends.mjs --data DIR --day YYYY-MM-DD [--out FILE] [--rate N] [--tx-rate N] [--anchor-slot N] [--pools A,B] [--max N]');
    process.exit(2);
  }
  const dataDir = path.resolve(a.data);
  const out = path.resolve(a.out ?? path.join(dataDir, 'ends', `${a.day}.jsonl`));
  const d1 = dayStart(a.day) + DAY_S;
  const w1 = d1 + WINDOW_S;
  const nowS = Math.floor(Date.now() / 1000);
  if (nowS < w1 + 60) {
    console.error(`${a.day}: the hour after midnight closes at ${iso(w1)}; run after it.`);
    process.exit(2);
  }
  let pools;
  try {
    pools = dayPools(dataDir, a.day);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  const { done, anchorSlot: knownSlot } = settledIn(out);
  let todo = pools.filter((p) => !done.has(p.pool) && (!a.pools || a.pools.has(p.pool)));
  // pump.fun curves first: one call each.
  todo.sort((x, y) => (x.dex === 'pump-fun' ? 0 : 1) - (y.dex === 'pump-fun' ? 0 : 1));
  if (a.max !== null) todo = todo.slice(0, a.max);
  say(`${a.day}: ${pools.length} pools, ${pools.filter((p) => done.has(p.pool)).length} settled in ${out}, ${todo.length} to read`);
  if (!todo.length) return;

  const host = (() => {
    try {
      return new URL(a.rpc).host;
    } catch {
      return 'invalid URL';
    }
  })();
  const rpc = createCall({ url: a.rpc, rate: a.rate, txRate: a.txRate, batch: a.batch });
  const clean = (s) => redact(String(s), secretsFor({ rpcUrls: [a.rpc] }));
  const slot = a.anchorSlot ?? knownSlot;
  let anchor;
  try {
    anchor = slot !== null ? await anchorAtSlot(rpc.call, slot, w1) : await anchorAt(rpc.call, w1);
  } catch (e) {
    console.error(clean(e.message));
    process.exit(1);
  }
  say(`anchor: block ${anchor.slot} at ${iso(anchor.time)}${slot !== null ? ' (given)' : ''}; RPC ${host}, ${a.rate} calls a second in batches of ${a.batch}, getTransaction ${a.txRate} a second`);

  const store = new Store(dataDir);
  const at = Math.floor(Date.now() / 1000);
  const n = { done: 0, vault: 0, tail: 0, unknown: 0, empty: 0, failed: 0 };
  const t0 = Date.now();
  const progress = () => {
    const s = rpc.stats;
    say(`${n.done + n.failed}/${todo.length} pools (${n.vault} vault, ${n.tail} tail, ${n.unknown} not settled, ${n.empty} empty, ${n.failed} failed) · ${s.calls} batched calls in ${s.batches} batches, ${s.tx} getTransaction, 429s ${s.http429}, errors ${s.errors} · ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  };
  const timer = setInterval(progress, 30000);
  const lists = { vault: todo.filter((p) => p.dex === 'pump-fun'), tail: todo.filter((p) => p.dex !== 'pump-fun') };
  const next = { vault: 0, tail: 0 };
  async function worker(kind) {
    const list = lists[kind];
    while (next[kind] < list.length) {
      const p = list[next[kind]++];
      try {
        const line = await tradeEnds(rpc.call, p, { d1, anchor, at, checks: a.checks });
        store.append(out, [line]);
        n.done++;
        if (line.via === 'vault') n.vault++;
        else n.tail++;
        if (line.empty) n.empty++;
        else if (line.lastKnown === false || line.pastKnown === false) n.unknown++;
      } catch (e) {
        n.failed++;
        if (n.failed <= 5) say(`${p.pool}: ${clean(e.message)}`);
      }
    }
  }
  await Promise.all([...Array.from({ length: VAULT_WORKERS }, () => worker('vault')), ...Array.from({ length: TAIL_WORKERS }, () => worker('tail'))]);
  clearInterval(timer);
  progress();
  say(`done: ${n.done} lines in ${out}${n.failed ? `; ${n.failed} pools failed (run again to retry them)` : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
