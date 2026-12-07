// node scripts/deep-reread-2026-12-06.mjs --data DIR [--out FILE] [--top N] [--busiest N] [--pools FILE]
//   [--page-cap N] [--rate N] [--workers N] [--seed-slot N] [--rpc URL] [--dry] [--merge]
// The 6 Dec 2026 deep re-read as it was run (SPEC 6l; the lead, 11:00 to 11:47 UTC on 7 Dec). Without
// the old fill, the busiest capped pools of 6 Dec were drawn far too dark. This reads again on Solana
// the in-day stretch that no read of DIR covers, for:
//   - the --top (300) capped 6 Dec pools with the most unread activity, ranked by the old fill's
//     estimate: the pool's busiest 5-minute bin of the day times its unread span; and
//   - the other capped pools of the tokens that could be in the busiest list: the tokens counted below
//     the --busiest (12th) busiest token of DIR's build whose count plus the estimates of their pools
//     reaches it (47 pools on 6 Dec). --pools FILE (a JSON list of pools) reads these pools instead.
// Each pool is paged back with getSignaturesForAddress (`before` takes any signature) from an anchor,
// the last signature of a block at or after the next 15-minute mark past its unread stretch (capped
// at midnight), down to its creation, at most --page-cap (300) pages of 1,000. One read line a pool,
// {pool, mint, dex, t, at, n, ok, full, limit, last, oldest, prof, src: 'deep2', pages, anchorSlot}
// (at: the anchor's time, at most midnight; ok, last and prof: successful signatures before
// midnight), goes to --out (default DIR/deep-2026-12-06.jsonl; resumable: pools in it are not read
// again). --merge then appends them to DIR/reads/2026-12-06.jsonl, once per pool, to be merged like any
// read; rebuild the day after it: node scripts/import-prototype.mjs --data DIR --no-chain --rebuild.
// --dry lists the targets and reads nothing.
// Run on DIR as it was before the merge (the targets come from its reads and its build). On Solana
// (--rpc, else SOLANA_RPC_URL, else publicnode): one request at a time, --rate (5) a second, --workers
// (5) pools at once, a pause on 429. The anchors are found from block times, seeded with the current
// slot and --seed-slot (default: a slot near 00:00 on 7 Dec).
import fs from 'node:fs';
import path from 'node:path';
import { mergeReads } from '../src/reads.js';
import { readJson, readJsonl, Store } from '../src/store.js';
import { redact, secretsFor } from '../src/log.js';
import { DAY_S, dayStart, iso, sleep } from '../src/util.js';

const DAY = '2026-12-06';
const D1 = dayStart(DAY) + DAY_S;
const MARK = 900;
const BIN = 300;
const LIMIT = 1000;

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(name);
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!opt('--data')) {
  console.error('usage: node scripts/deep-reread-2026-12-06.mjs --data DIR [--out FILE] [--top 300] [--busiest 12] [--pools FILE] [--page-cap 300] [--rate 5] [--workers 5] [--dry] [--merge]');
  process.exit(2);
}
const dataDir = path.resolve(opt('--data'));
const out = path.resolve(opt('--out', path.join(dataDir, `deep-${DAY}.jsonl`)));
const top = Number(opt('--top', '300'));
const busiest = Number(opt('--busiest', '12'));
const pageCap = Number(opt('--page-cap', '300'));
const rate = Number(opt('--rate', '5'));
const workers = Number(opt('--workers', '5'));
const seedSlot = Number(opt('--seed-slot', '478376948'));
const rpcUrl = opt('--rpc', process.env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com');
const hidden = secretsFor({ rpcUrls: [rpcUrl] });
const clean = (s) => redact(String(s), hidden);
for (const [name, v] of [['--top', top], ['--busiest', busiest], ['--page-cap', pageCap], ['--rate', rate], ['--workers', workers], ['--seed-slot', seedSlot]]) {
  if (!Number.isFinite(v) || v <= 0) {
    console.error(`${name} must be a positive number`);
    process.exit(2);
  }
}
const readsFile = path.join(dataDir, 'reads', `${DAY}.jsonl`);

// The parts of [a, b) outside the spans (as day.js).
function uncovered(a, b, spans) {
  const gaps = [];
  let x = a;
  for (const [s0, s1] of spans ?? []) {
    if (s1 <= x) continue;
    if (s0 >= b) break;
    if (s0 > x) gaps.push([x, Math.min(s0, b)]);
    x = Math.max(x, s1);
    if (x >= b) break;
  }
  if (x < b) gaps.push([x, b]);
  return gaps.filter(([u0, u1]) => u1 > u0);
}

// Every pool of the day with an unread in-day stretch, by the old fill's estimate, highest first.
function rank() {
  const byPool = new Map();
  readJsonl(readsFile, (r) => {
    if (typeof r?.pool !== 'string') return;
    if (!byPool.has(r.pool)) byPool.set(r.pool, []);
    byPool.get(r.pool).push(r);
  });
  const ranked = [];
  for (const [pool, list] of byPool) {
    const v = mergeReads(list, D1);
    if (!(v.t < D1)) continue;
    const unk = uncovered(v.t, Math.min(D1, v.at), v.spans);
    if (!unk.length) continue;
    const bins = new Map();
    let measured = 0;
    for (const [m, c] of v.prof) {
      const s = v.t + 60 * m;
      if (s >= D1 || !(c > 0)) continue;
      measured += c;
      const b = Math.floor((s - v.t) / BIN);
      bins.set(b, (bins.get(b) ?? 0) + c);
    }
    const peak = Math.max(0, ...bins.values());
    const unkS = unk.reduce((sum, [a, b]) => sum + (b - a), 0);
    ranked.push({
      pool, mint: v.mint, dex: v.dex ?? list.at(-1).dex ?? null, t: v.t, at: v.at, measured, peak,
      unkMin: Math.round(unkS / 60), est: Math.round((peak * unkS) / BIN),
      // The read starts at the next 15-minute mark past the unread stretch, at most midnight.
      start: Math.min(D1, Math.ceil(Math.max(...unk.map(([, b]) => b)) / MARK) * MARK),
    });
  }
  return ranked.sort((a, b) => b.est - a.est);
}

// The other capped pools of the tokens that could be in the busiest list (DIR's build).
function busiestExtra(ranked, topSet) {
  const model = readJson(path.join(dataDir, 'days', DAY, 'day.json'));
  const names = readJson(path.join(dataDir, 'days', DAY, 'names.json'));
  if (!Array.isArray(model?.tx) || !Array.isArray(names?.mint)) throw new Error(`no build of ${DAY} in ${dataDir} (days/${DAY}/day.json and names.json)`);
  const cut = [...model.tx].sort((a, b) => b - a)[busiest - 1] ?? 0;
  const estOf = new Map();
  for (const x of ranked) estOf.set(x.mint, (estOf.get(x.mint) ?? 0) + x.est);
  const could = new Set(names.mint.filter((m, i) => model.tx[i] < cut && model.tx[i] + (estOf.get(m) ?? 0) >= cut));
  return { cut, tokens: could.size, pools: ranked.filter((x) => could.has(x.mint) && !topSet.has(x.pool)) };
}

// One request at a time at `rate` a second; 429 and network errors are tried again (7 tries).
let nextAt = 0;
let calls = 0;
let e429 = 0;
async function rpc(method, params, soft = false) {
  for (let attempt = 0; attempt < 7; attempt++) {
    const now = Date.now();
    const wait = Math.max(0, nextAt - now);
    nextAt = Math.max(now, nextAt) + 1000 / rate;
    if (wait) await sleep(wait);
    calls++;
    let res;
    try {
      res = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(45000) });
    } catch (e) {
      if (attempt === 6) throw new Error(`${method}: ${clean(e?.message ?? 'network error')}`);
      await sleep(1500 * (attempt + 1));
      continue;
    }
    if (res.status === 429) {
      e429++;
      await res.body?.cancel?.().catch(() => {});
      await sleep(3000 * (attempt + 1));
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      await sleep(1500 * (attempt + 1));
      continue;
    }
    const j = await res.json();
    if (j.error) {
      if (/429|rate/i.test(j.error.message || '')) {
        e429++;
        await sleep(3000 * (attempt + 1));
        continue;
      }
      if (soft) return { error: j.error };
      throw new Error(`${method}: ${clean(j.error.message)}`);
    }
    return j.result;
  }
  throw new Error(`${method}: gave up`);
}

// Block times: interpolate between known (slot, time) points and refine with getBlockTime.
const known = [];
async function timeOf(slot) {
  for (let k = 0; k < 30; k++) {
    const r = await rpc('getBlockTime', [slot + k], true);
    if (Number.isFinite(r)) {
      known.push([slot + k, r]);
      known.sort((a, b) => a[0] - b[0]);
      return [slot + k, r];
    }
  }
  throw new Error(`no block time near slot ${slot}`);
}
function guess(t) {
  let lo = null;
  let hi = null;
  for (const p of known) {
    if (p[1] <= t) lo = p;
    if (p[1] >= t && !hi) hi = p;
  }
  if (lo && hi && hi[1] > lo[1]) return Math.round(lo[0] + ((t - lo[1]) * (hi[0] - lo[0])) / (hi[1] - lo[1]));
  const p = lo ?? hi;
  return Math.round(p[0] + (t - p[1]) / 0.4);
}
// A block at or after t (within 20 s, else stepped forward to one) and its last signature: `before`
// it, a list holds that block's other transactions and everything older.
const anchors = new Map();
function anchor(t) {
  if (!anchors.has(t)) {
    anchors.set(t, (async () => {
      let slot = guess(t);
      let st = null;
      for (let i = 0; i < 8; i++) {
        [slot, st] = await timeOf(slot);
        if (st >= t && st - t <= 20) break;
        slot = guess(t + 5);
      }
      for (let i = 0; i < 200 && st < t; i++) [slot, st] = await timeOf(slot + 1);
      const blk = await rpc('getBlock', [slot, { transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 1, commitment: 'finalized' }]);
      if (!blk?.signatures?.length) throw new Error(`no signatures in block ${slot}`);
      return { slot, time: st, sig: blk.signatures.at(-1) };
    })());
  }
  return anchors.get(t);
}

async function reread(list) {
  await timeOf((await rpc('getSlot', [{ commitment: 'finalized' }])) - 100);
  await timeOf(seedSlot);
  let k = 0;
  let sigsTotal = 0;
  let failed = 0;
  const store = new Store(dataDir);
  async function work(x) {
    const a = await anchor(x.start);
    let before = a.sig;
    let pages = 0;
    let full = false;
    let n = 0;
    let ok = 0;
    let last = null;
    let oldest = null;
    const prof = new Map();
    for (;;) {
      const page = await rpc('getSignaturesForAddress', [x.pool, { limit: LIMIT, before }]);
      if (!Array.isArray(page)) throw new Error('getSignaturesForAddress: no list in the reply');
      pages++;
      for (const s of page) {
        const bt = s.blockTime;
        if (!Number.isFinite(bt)) continue;
        n++;
        if (oldest === null || bt < oldest) oldest = bt;
        if (s.err != null || bt >= D1) continue;
        ok++;
        if (last === null || bt > last) last = bt;
        const m = Math.floor((bt - x.t) / 60);
        prof.set(m, (prof.get(m) ?? 0) + 1);
      }
      sigsTotal += page.length;
      // Back to the pool's creation (a short page, or a signature older than it).
      if (page.length < LIMIT || (oldest !== null && oldest < x.t)) {
        full = true;
        break;
      }
      if (pages >= pageCap) break;
      before = page.at(-1).signature;
    }
    const line = { pool: x.pool, mint: x.mint, dex: x.dex, t: x.t, at: Math.min(a.time, D1), n, ok, full, limit: LIMIT, last, oldest, prof: [...prof.entries()].sort((p, q) => p[0] - q[0]), src: 'deep2', pages, anchorSlot: a.slot };
    store.append(out, [line]);
    k++;
    if (k % 10 === 0 || k === list.length) say(`${k}/${list.length} pools, ${calls} calls, 429s ${e429}, ${sigsTotal} signatures`);
  }
  let i = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (i < list.length) {
      const x = list[i++];
      try {
        await work(x);
      } catch (e) {
        failed++;
        say(`failed ${x.pool}: ${clean(e.message)} (run again to retry)`);
      }
    }
  }));
  say(`done: ${k} of ${list.length} pools read, ${failed} failed; ${calls} calls, 429s ${e429}, ${sigsTotal} signatures`);
}

// The deep lines into the day's reads, once per pool (a pool with a 'deep2' line there is skipped).
function merge() {
  const merged = new Set();
  readJsonl(readsFile, (r) => {
    if (r?.src === 'deep2' && typeof r.pool === 'string') merged.add(r.pool);
  });
  const lines = [];
  readJsonl(out, (r) => {
    if (typeof r?.pool !== 'string' || typeof r.mint !== 'string' || !Number.isFinite(r.t) || !Number.isFinite(r.at) || merged.has(r.pool)) return;
    lines.push(r);
    merged.add(r.pool);
  });
  new Store(dataDir).append(readsFile, lines);
  say(`merge: ${lines.length} deep reads appended to ${readsFile}; ${merged.size} pools have one. Rebuild the day: node scripts/import-prototype.mjs --data ${dataDir} --no-chain --rebuild`);
}

const ranked = rank();
let targets;
let extraNote;
if (opt('--pools')) {
  const list = JSON.parse(fs.readFileSync(path.resolve(opt('--pools')), 'utf8'));
  const want = new Set(list);
  targets = ranked.filter((x) => want.has(x.pool));
  extraNote = `${targets.length} of the ${want.size} pools in ${opt('--pools')} have an unread stretch`;
} else {
  const first = ranked.slice(0, top);
  const extra = busiestExtra(ranked, new Set(first.map((x) => x.pool)));
  targets = [...first, ...extra.pools];
  extraNote = `the top ${first.length} and ${extra.pools.length} more pools of ${extra.tokens} tokens below the ${busiest}th busiest count (${extra.cut}) that could reach it`;
}
const done = new Set();
readJsonl(out, (r) => {
  if (typeof r?.pool === 'string') done.add(r.pool);
});
const todo = targets.filter((x) => !done.has(x.pool));
say(`${DAY}: ${ranked.length} pools with an unread in-day stretch; targets: ${extraNote}; ${targets.length - todo.length} already in ${out}, ${todo.length} to read`);

if (flag('--dry')) {
  for (const x of targets.slice(0, 12)) say(`  ${x.pool} ${x.dex} measured ${x.measured}, unread ${x.unkMin} min, estimate ${x.est}, read from ${iso(x.start)}`);
  console.log(JSON.stringify(targets.map((x) => x.pool)));
} else {
  if (todo.length) await reread(todo);
  if (flag('--merge')) merge();
}
