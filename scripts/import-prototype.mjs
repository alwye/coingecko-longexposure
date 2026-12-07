// node scripts/import-prototype.mjs [--data DIR] [--proto DIR] [--window FILE] [--rpc URL] [--rate N]
//   [--mint-pages N] [--read-pages N] [--cg] [--no-chain] [--checks-only] [--force-complete] [--no-images] [--rebuild]
// Turns the prototype's recordings of 6 Dec 2026 into a data folder, so the day is not read again:
//   births-all.jsonl           new_pools rows, 6 Dec 00:00 to 7 Dec 03:55 UTC -> births/
//   day1206/tokens.json        PumpSwap canonical flags (pools[].canonical) -> canonical.json
//   day1206/lifespans.jsonl    one read summary per pool, read on 7 Dec from about 03:53 UTC -> reads/
//   day1206/window6dec.jsonl   the re-read of the hour after midnight (--window): for pools of tokens
//                              born before 01:30 with activity in it, its signatures with the burn
//                              checked; for reads capped after midnight, paged back into the day -> reads/
// Then, on Solana (at most --rate requests a second, default 2, on --rpc, default publicnode): the
// canonical flags the prototype did not keep; the mint age of every token of 6 Dec whose first pool is
// not a launchpad curve, unless verified already (paged back to a signature before the day or to the
// mint's first one, at most --mint-pages pages, default 3; with --cg, a mint still open is looked up on
// Coingecko tokens/{mint}/pools, 1 credit each, through CG_BASE_URL with COINGECKO_API_KEY); an
// open read goes on from where it stopped; the pools of 6 Dec tokens the prototype did not read
// (paged back at most --read-pages pages, default 20); and the window re-reads the --window file lacks. Progress is saved as it goes (mintage.json,
// mintage-reads.jsonl, reads/), so a second run resumes. --checks-only stops after the checks.
// Last, it builds 2026-12-06 (day.json, names.json, tokens.json; poster and og image when the renderer
// is there) with the trade ends in ends/2026-12-06.jsonl when the folder has them (scripts/trade-ends.mjs),
// and marks it complete when every token is read and checked (--force-complete: anyway). A complete day
// with nothing new is left as it is (--rebuild: build it and its images again; a newer ends file counts
// as new).
// --proto (or PROTO_DIR) is needed only to import the prototype's files: a data folder that has its
// births already is used as it is without it (the window targets are then not checked again, so the
// day keeps the complete mark it had).
// Safe to run again: rows and reads already in the folder are not added twice.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(name);

const DAY = '2026-12-06';
// --data is taken from where you are; DATA_DIR, as the server takes it, from the app folder.
const dataDir = opt('--data', null) ? path.resolve(opt('--data')) : path.resolve(root, process.env.DATA_DIR || 'data');
const protoArg = opt('--proto', process.env.PROTO_DIR || null);
const proto = protoArg ? path.resolve(protoArg) : null;
const rpcUrl = opt('--rpc', 'https://solana-rpc.publicnode.com');
const rate = Number(opt('--rate', '2'));
const mintPages = Number(opt('--mint-pages', '3'));
const readPages = Number(opt('--read-pages', '20'));
const chain = !flag('--no-chain');
// The prototype's backfill started here; the reads started about here.
const BIRTHS_FROM = Date.parse('2026-12-06T00:00:00Z') / 1000;
const READS_FROM = Date.parse('2026-12-07T03:53:00Z') / 1000;

const { Store, readJsonl } = await import('../src/store.js');
const { buildTokens, isCurve, resolveMintAge } = await import('../src/tokens.js');
const { buildDay } = await import('../src/day.js');
const { isSettled, readsDone, readPool, LIMIT, WINDOW_S, inBurnRange } = await import('../src/reads.js');
const { createRpcPool, canonicalFlags, pagedSignatures, burnCheck } = await import('../src/solana.js');
const { FileDays } = await import('../src/days.js');
const { Images, ImagesUnavailable } = await import('../src/images.js');
const { runningServer } = await import('../src/app.js');
const { dayOf, dayStart, mapLimit, DAY_S } = await import('../src/util.js');

const say = (...a) => console.log(`${new Date().toISOString().slice(11, 19)}`, ...a);
const windowArg = opt('--window', null);
const files = {
  births: proto && path.join(proto, 'births-all.jsonl'),
  tokens: proto && path.join(proto, 'day1206', 'tokens.json'),
  reads: proto && path.join(proto, 'day1206', 'lifespans.jsonl'),
  log: proto && path.join(proto, 'lifespans.log'),
  window: windowArg ? path.resolve(windowArg) : proto && path.join(proto, 'day1206', 'window6dec.jsonl'),
};
if (proto) {
  for (const [k, f] of Object.entries(files)) {
    if (k !== 'log' && k !== 'window' && !fs.existsSync(f)) {
      console.error(`Missing ${f}. Pass --proto <prototype folder>.`);
      process.exit(2);
    }
  }
} else if (!hasBirths(dataDir)) {
  console.error(`${dataDir} has no births yet. Pass --proto <prototype folder> (or set PROTO_DIR) to import the prototype's recordings.`);
  process.exit(2);
}

function hasBirths(dir) {
  try {
    return fs.readdirSync(path.join(dir, 'births')).some((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
  } catch {
    return false;
  }
}
const other = runningServer(dataDir);
if (other) {
  console.error(`A server (pid ${other}) is running on ${dataDir}. Stop it first.`);
  process.exit(1);
}

const D0 = dayStart(DAY);
const D1 = D0 + DAY_S;
const store = new Store(dataDir);
store.loadBirths(store.birthDays());
// Reads, volume and trade ends, by token birth day.
store.loadReads([...new Set([...store.listDayFiles('reads'), ...store.listDayFiles('ends')])]);
if (!proto) say(`no --proto: the prototype's files are not read; ${dataDir} is used as it is`);

// 1. Births: the row fields the server keeps.
const KEEP = ['pool', 'dex', 't', 'mint', 'quote', 'sym', 'name', 'img', 'cgId', 'vol', 'tx24', 'fdv', 'mcap', 'res', 'price', 'readAt'];
const rows = [];
if (proto) {
  readJsonl(files.births, (r) => {
    if (typeof r?.pool === 'string' && typeof r.mint === 'string' && Number.isFinite(r.t) && r.t >= BIRTHS_FROM) rows.push(Object.fromEntries(KEEP.map((k) => [k, r[k] ?? null])));
  });
}
const added = store.addBirths(rows);
// Anything new since the last run: births, reads, flags, mint ages.
let changes = added;
if (proto) {
  const state = store.readState();
  state.births ??= {};
  state.births.coveredFrom = Number.isFinite(state.births.coveredFrom) ? Math.min(state.births.coveredFrom, BIRTHS_FROM) : BIRTHS_FROM;
  state.births.gaps ??= [];
  state.births.imported = { from: 'prototype', rows: rows.length, newest: rows.reduce((m, r) => Math.max(m, r.t), 0) };
  store.writeState(state);
  say(`births: ${rows.length} rows read, ${added} new; ${store.rows.size} in the folder`);
} else {
  say(`births: ${store.rows.size} in the folder`);
}

// 2. Canonical flags kept by the prototype.
const protoTokens = proto ? JSON.parse(fs.readFileSync(files.tokens, 'utf8')) : [];
const flags = [];
for (const t of protoTokens) for (const p of t.pools ?? []) if (p.dex === 'pumpswap' && typeof p.canonical === 'boolean') flags.push([p.pool, p.canonical]);
changes += store.setCanonical(flags);
store.flush();
const pumpswap = [...store.rows.values()].filter((r) => r.dex === 'pumpswap').map((r) => r.pool);
say(`canonical: ${proto ? `${flags.length} flags from tokens.json; ` : ''}${pumpswap.filter((p) => !store.canonical.has(p)).length} of ${pumpswap.length} PumpSwap pools still unknown`);

// 3. Reads. The prototype kept no read time per row; its log has the count of rows written every
// 30 s, so each row gets the last tick before it was written (a lower bound), and never earlier
// than its own newest transaction. Rows of runs without ticks get the reads' start.
function readTimes(logFile) {
  const runs = [];
  try {
    for (const line of fs.readFileSync(logFile, 'utf8').split('\n')) {
      let m = /pools to read: \d+ \(already done (\d+)\)/.exec(line);
      if (m) {
        runs.push({ start: Number(m[1]), ticks: [] });
        continue;
      }
      m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) ok (\d+) failed/.exec(line);
      if (m && runs.length) runs.at(-1).ticks.push({ t: Math.floor(Date.parse(m[1]) / 1000), ok: Number(m[2]) });
    }
  } catch {
    return { at: () => READS_FROM, method: 'fixed start (no log)' };
  }
  return {
    method: `log ticks (${runs.length} runs)`,
    at(i) {
      let run = null;
      for (const r of runs) if (r.start <= i) run = r;
      if (!run || !run.ticks.length) return READS_FROM;
      const k = i - run.start + 1;
      let lb = run.ticks[0].t - 30;
      for (const tk of run.ticks) {
        if (tk.ok < k) lb = tk.t;
        else break;
      }
      return Math.max(READS_FROM, lb);
    },
  };
}
const times = proto ? readTimes(files.log) : null;
const birthOf = new Map();
for (const r of store.rows.values()) if (!birthOf.has(r.mint) || r.t < birthOf.get(r.mint)) birthOf.set(r.mint, r.t);
const readLines = new Map();
let index = 0;
let protoReads = 0;
const protoRows = [];
if (proto) readJsonl(files.reads, (r) => {
  const i = index++;
  if (typeof r?.pool !== 'string' || !Number.isFinite(r.t)) return;
  protoReads++;
  protoRows.push(r);
  if (store.reads.has(r.pool)) return;
  const born = birthOf.get(r.mint);
  if (!Number.isFinite(born)) return;
  const at = Math.max(times.at(i), Number.isFinite(r.last) ? r.last : 0);
  // The prototype asked for 100 signatures of a pool with under $2,000 of volume, else 1000; its first
  // 1205 rows have no limit: a read that is not full returned exactly its limit.
  const limit = Number.isFinite(r.limit) ? r.limit : r.full ? LIMIT : r.n;
  const line = { pool: r.pool, mint: r.mint, dex: r.dex, t: r.t, at, n: r.n, ok: r.ok, full: !!r.full, limit, last: r.last ?? null, oldest: r.oldest ?? null, prof: r.prof ?? [] };
  const day = dayOf(born);
  if (!readLines.has(day)) readLines.set(day, []);
  readLines.get(day).push(line);
});
let newReads = 0;
for (const [day, lines] of readLines) {
  store.addReads(day, lines);
  newReads += lines.length;
}
changes += newReads;
if (proto) say(`reads: ${protoReads} rows in lifespans.jsonl, ${newReads} new (read times from ${times.method})`);

// 3b. The window re-read (SPEC 6j). A line: {pool, mint, born, t, kind: 'early'|'capped', pages,
// reachedMid, full, win: [[blockTime, burn]], inday?: {n, last, prof}}; burn 1 the burn, 0 checked and
// not the burn, null not checked (outside 23.5-25.5 h after birth). Each becomes a read (v: 2) of the
// window; a capped one also carries what it read of the day.
const W1 = D1 + WINDOW_S;
// The pools whose window the stored minutes cannot settle: born before 01:30 with minutes in the
// window (the burn may be among them), or read capped after midnight.
function windowTargets() {
  const out = new Map();
  for (const r of protoRows) {
    const b = birthOf.get(r.mint);
    if (!(b >= D0 && b < D1)) continue;
    let w = 0;
    for (const [m, n] of r.prof ?? []) {
      const s = r.t + 60 * m;
      if (s >= D1 && s < W1) w += n;
    }
    if (!r.full && r.oldest >= D1) out.set(r.pool, { pool: r.pool, mint: r.mint, born: b, t: r.t, kind: 'capped' });
    else if (w > 0 && b < D0 + 5400) out.set(r.pool, { pool: r.pool, mint: r.mint, born: b, t: r.t, kind: 'early' });
  }
  return out;
}
const targets = windowTargets();
const haveWindow = new Set();
// A re-read that stopped before midnight with nothing in the window (noWindow, no dayEnd) was made too:
// it is not added again on the next run.
for (const list of store.poolReads.values()) for (const r of list) if (r.v === 2 && r.at > D1 && (r.dayEnd === D1 || r.noWindow === true)) haveWindow.add(r.pool);

function windowLine(w, at) {
  const row = store.row(w.pool);
  const wins = Array.isArray(w.win) ? w.win : [];
  const burn = wins.filter(([, b]) => b === 1).length;
  const last = wins.reduce((m, [bt]) => Math.max(m, bt), Number.isFinite(w.inday?.last) ? w.inday.last : -Infinity);
  const base = { pool: w.pool, mint: w.mint, dex: row?.dex ?? null, t: w.t, at, v: 2, pages: w.pages ?? null, limit: w.kind === 'early' ? 100 : LIMIT, last: Number.isFinite(last) ? last : null, newest: null, newestT: null, dayEnd: D1, win: wins.length - burn, winBurn: burn, winOpen: [] };
  if (w.kind !== 'capped') return { ...base, kind: 'window', n: wins.length, ok: wins.length, full: true, oldest: null, prof: [], from: null };
  // Paged back from the window into the day: it covers the day from the pool's creation when it got
  // there, else from its oldest minute of the day.
  const prof = w.inday?.prof ?? [];
  const oldestMin = prof.length ? Math.min(...prof.map(([m]) => m)) : null;
  const from = w.full ? w.t : oldestMin !== null ? w.t + 60 * oldestMin : null;
  const line = { ...base, kind: 'reread', n: (w.inday?.n ?? 0) + wins.length, ok: (w.inday?.n ?? 0) + wins.length, full: !!w.full, oldest: from, prof, from, inLast: Number.isFinite(w.inday?.last) ? w.inday.last : null };
  // Stopped at its page cap before midnight with nothing in the window: it did not see the window, so
  // it says nothing about it.
  if (!w.full && !w.reachedMid && !wins.length) {
    delete line.dayEnd;
    delete line.win;
    delete line.winBurn;
    delete line.winOpen;
    delete line.inLast;
    line.noWindow = true;
  }
  return line;
}

if (!proto) {
  say('window: targets not checked (they come from the prototype\'s reads)');
} else if (files.window && fs.existsSync(files.window)) {
  const at = Math.floor(fs.statSync(files.window).mtimeMs / 1000);
  const lines = [];
  let seen = 0;
  readJsonl(files.window, (w) => {
    if (typeof w?.pool !== 'string' || !Number.isFinite(w.t)) return;
    seen++;
    if (haveWindow.has(w.pool) || !targets.has(w.pool)) return;
    haveWindow.add(w.pool);
    lines.push(windowLine(w, at));
  });
  if (lines.length) store.addReads(DAY, lines);
  changes += lines.length;
  say(`window: ${seen} lines in ${path.basename(files.window)}, ${lines.length} new; ${[...targets.keys()].filter((p) => !haveWindow.has(p)).length} of ${targets.size} targets without a window read`);
} else {
  say(`window: no ${files.window}; ${targets.size} pools would need it`);
}

// 4. On Solana: the missing canonical flags, mint ages, unread pools, missing window reads.
const dayRows = () => store.rowsOf([...store.rowsByDay.keys()]);
let classified = buildTokens(dayRows(), { canonical: store.canonical, mintAge: store.mintAge, day: DAY });
const mintLog = path.join(dataDir, 'mintage-reads.jsonl');
// mint -> the latest resolution attempt {mint, firstT, pages, oldest, reached, via, age}.
const attempts = new Map();
readJsonl(mintLog, (a) => {
  if (typeof a?.mint === 'string') attempts.set(a.mint, a);
});
// A run stopped between two flushes of mintage.json: its last attempts are taken back from the log.
for (const a of attempts.values()) {
  if (typeof a.via !== 'string' || !(Number.isFinite(a.t) || a.t === null)) continue;
  changes += store.setMintAge(a.mint, { t: a.t, via: a.via, ...(a.open ? { open: true } : {}), ...(typeof a.before === 'string' ? { before: a.before } : {}) }) ? 1 : 0;
}
if (chain) {
  const rpc = createRpcPool({ urls: [rpcUrl], rates: [rate] });
  const call = rpc.call;
  const unknown = pumpswap.filter((p) => !store.canonical.has(p));
  if (unknown.length) {
    try {
      const got = await canonicalFlags(call, unknown, { priority: 0 });
      changes += store.setCanonical(got);
      // An account that does not read as a PumpSwap pool is taken as not canonical, as the server does.
      changes += store.setCanonical(unknown.filter((p) => !got.has(p)).map((p) => [p, false]));
      store.flush();
      say(`canonical: read ${unknown.length} pools on Solana, ${[...got.values()].filter(Boolean).length} canonical, ${unknown.length - got.size} unreadable`);
    } catch (e) {
      say(`canonical: reads failed (${e.message}); run again to retry`);
    }
    classified = buildTokens(dayRows(), { canonical: store.canonical, mintAge: store.mintAge, day: DAY });
  }

  // Mint ages (SPEC Tokens, review D4): a mint whose age is not read, or whose newest signatures did
  // not reach back to its first pool, is paged back; one still short of it after --mint-pages pages
  // goes to Coingecko with --cg.
  let cg = null;
  if (flag('--cg')) {
    const { createCg } = await import('../src/cg.js');
    if (!process.env.COINGECKO_API_KEY) {
      console.error('--cg needs COINGECKO_API_KEY (and CG_BASE_URL for a proxy).');
      process.exit(2);
    }
    cg = createCg({ apiKey: process.env.COINGECKO_API_KEY, apiBase: (process.env.CG_BASE_URL || 'https://pro-api.coingecko.com/api/v3').replace(/\/+$/, ''), dailyCap: Number(process.env.CG_DAILY_CAP || 6000) });
  }
  // Every token not born on a curve whose age is not a verified one (an older single read of 1000
  // signatures may stop short of the day's start): verified here, unless already older.
  const firstOf = new Map(classified.tokens.filter((t) => !isCurve(t.venue)).map((t) => [t.mint, t.born]));
  const verified = (v) => v !== null && typeof v === 'object' && !v.open;
  const mints = [...firstOf.keys()].filter((m) => !verified(store.mintAge.get(m)));
  const kinds = { notRead: 0, short: 0, near: 0, open: 0 };
  for (const m of mints) {
    const v = store.mintAge.get(m);
    if (v === undefined) kinds.notRead++;
    else if (typeof v === 'number' && v > firstOf.get(m)) kinds.short++;
    else if (typeof v === 'number') kinds.near++;
    else kinds.open++;
  }
  say(`mint ages: ${mints.length} to verify (${kinds.short} whose newest 1000 signatures stopped after the first pool, ${kinds.near} read back to it in one page, ${kinds.open} left at the page cap, ${kinds.notRead} not read)`);
  const counts = { signatures: 0, pools: 0, older: 0, open: 0, failed: 0 };
  let done = 0;
  const started = Date.now();
  await mapLimit(mints, Math.max(2, Math.ceil(rate) * 2), async (mint) => {
    const firstT = firstOf.get(mint);
    // An open read goes on from the signature it stopped at, up to --mint-pages pages in all (one
    // without that signature starts again from the newest); paged to the cap already: to Coingecko.
    const prior = store.mintAge.get(mint);
    const open = prior !== null && typeof prior === 'object' && prior.open;
    const resume = open && typeof prior.before === 'string';
    const had = resume ? attempts.get(mint)?.pages ?? 0 : 0;
    const left = Math.max(0, mintPages - had);
    if (left === 0 && !cg) {
      counts.open++;
      return;
    }
    try {
      const r = await resolveMintAge({ call, cg, mint, firstT, pageCap: left, before: resume ? prior.before : null, seen: resume ? prior.t : null, priority: 1 });
      const a = { mint, firstT, pages: r.pages + had, ...r.age, at: Math.floor(Date.now() / 1000) };
      attempts.set(mint, a);
      store.append(mintLog, [a]);
      store.setMintAge(mint, r.age);
      if (r.age.open) counts.open++;
      else {
        counts[r.age.via]++;
        if (r.age.t !== null && r.age.t < dayStart(dayOf(firstT))) counts.older++;
      }
    } catch (e) {
      counts.failed++;
      if (e?.name === 'BudgetError') throw e;
    }
    done++;
    if (done % 100 === 0) {
      store.flush();
      say(`mint ages: ${done}/${mints.length}, ${JSON.stringify(counts)}, ${Math.round((Date.now() - started) / 1000)} s`);
    }
  });
  store.flush();
  changes += counts.signatures + counts.pools;
  say(`mint ages: verified ${counts.signatures} on Solana and ${counts.pools} on Coingecko (1 credit each); ${counts.older} of them older than the day; ${counts.open} still open after ${mintPages} pages${cg ? '' : ' (run again with --cg)'}; ${counts.failed} failed (run again to retry)`);
  classified = buildTokens(dayRows(), { canonical: store.canonical, mintAge: store.mintAge, day: DAY });

  // Pools of the day's tokens that the prototype did not read, read now as the server reads after the
  // window. The prototype left out the tokens whose pump.fun curve and PumpSwap pool were made in the
  // same second (31 on 6 Dec 2026), so their pools were never read.
  const unread = [];
  for (const t of classified.tokens) if (!t.pending) for (const p of t.pools) if (!store.reads.has(p.pool)) unread.push({ pool: p.pool, mint: t.mint, dex: p.dex, t: p.t, day: t.day, born: t.born });
  let readOk = 0;
  await mapLimit(unread, Math.max(2, Math.ceil(rate) * 2), async (ref) => {
    try {
      // Read a day or more after the birth: paged back further than the server's cap, to the pool's
      // creation when it can.
      const summary = await readPool(call, ref, { priority: 2, pageCap: readPages, nowS: () => Math.floor(Date.now() / 1000), dayEnd: dayStart(ref.day) + DAY_S, born: ref.born });
      await checkBurns(call, summary);
      store.addReads(ref.day, [summary]);
      readOk++;
      changes++;
    } catch {
      // Left for the next run.
    }
  });
  if (unread.length) say(`pools the prototype did not read: ${readOk} of ${unread.length} read now${readOk < unread.length ? ' (run again for the rest)' : ''}`);

  // Window targets the window file lacks (its job could not read some transactions): read here the
  // same way, only when the file is complete.
  const missing = [...targets.values()].filter((w) => !haveWindow.has(w.pool));
  const windowDone = !!files.window && fs.existsSync(files.window) && /^done/m.test(readText(path.join(path.dirname(path.dirname(files.window)), 'window6dec.log')));
  if (missing.length && (windowDone || flag('--window-now')) && !flag('--checks-only')) {
    let ok = 0;
    await mapLimit(missing, Math.max(2, Math.ceil(rate)), async (w) => {
      try {
        const line = windowLine(await rereadWindow(call, w), Math.floor(Date.now() / 1000));
        store.addReads(DAY, [line]);
        haveWindow.add(w.pool);
        ok++;
        changes++;
      } catch (e) {
        say(`window re-read of ${w.pool} failed: ${e.message}`);
      }
    });
    say(`window: re-read ${ok} of ${missing.length} targets the file lacked`);
  } else if (missing.length) {
    say(`window: ${missing.length} targets without a window read (left for a run after the window file is done)`);
  }
  rpc.close();
  const lanes = rpc.stats().lanes;
  say(`RPC: ${lanes.map((l) => `${l.host} ${l.requests} requests, ${l.http429} x 429`).join('; ')}`);
  if (cg) say(`Coingecko: ${JSON.stringify(cg.usage().byEndpoint)}`);
}

function readText(f) {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
}

// Window signatures 23.5 to 25.5 h after birth that would count are checked for the burn, until one
// is not the burn (at most 10 a read; any not checked still counts).
async function checkBurns(call, r, cap = 10) {
  if (!Array.isArray(r.winOpen) || !r.winOpen.length || r.win > 0) return r;
  const open = [...r.winOpen];
  let checked = 0;
  while (open.length && r.win === 0 && checked < cap) {
    const sig = open.shift();
    checked++;
    const b = await burnCheck(call, sig, { priority: 1 });
    if (b === 1) r.winBurn++;
    else r.win++;
  }
  r.winOpen = r.win > 0 ? [] : open;
  return r;
}

// The window re-read of one target, as the window file has it.
async function rereadWindow(call, w) {
  const early = w.kind === 'early';
  const limit = early ? 100 : 1000;
  const got = await pagedSignatures(call, w.pool, { limit, pageCap: 30, priority: 1, stopAt: (oldest) => (early ? oldest < D1 : oldest < w.t) });
  const win = [];
  const prof = new Map();
  let n = 0;
  let last = null;
  let reachedMid = false;
  for (const s of got.sigs) {
    if (!Number.isFinite(s.blockTime)) continue;
    if (s.blockTime < D1) reachedMid = true;
    if (s.err != null) continue;
    if (s.blockTime >= D1 && s.blockTime < W1) win.push([s.blockTime, inBurnRange(s.blockTime, w.born) ? await burnCheck(call, s.signature, { priority: 1 }) : null]);
    if (s.blockTime < D1) {
      n++;
      if (last === null || s.blockTime > last) last = s.blockTime;
      const m = Math.floor((s.blockTime - w.t) / 60);
      prof.set(m, (prof.get(m) ?? 0) + 1);
    }
  }
  const full = got.reached && (got.sigs.length < limit * got.pages || (got.oldest !== null && got.oldest < w.t));
  const out = { pool: w.pool, mint: w.mint, born: w.born, t: w.t, kind: w.kind, pages: got.pages, reachedMid, full: early ? null : full, win };
  if (!early) out.inday = { n, last, prof: [...prof.entries()].sort((a, b) => a[0] - b[0]) };
  return out;
}

if (flag('--checks-only')) {
  console.log(`Checks done. Data folder: ${dataDir}`);
  process.exit(0);
}

// 5. Token lines: a token whose pools were all read gets one finished read, at the earliest of them.
const tokens = classified.tokens;
const tokenLines = [];
for (const t of tokens) {
  const reads = t.pools.map((p) => store.reads.get(p.pool));
  if (reads.some((r) => !r)) continue;
  const at = Math.min(...reads.map((r) => r.at));
  const lastOf = reads.map((r) => r.last).filter(Number.isFinite);
  const last = lastOf.length ? Math.max(...lastOf) : null;
  const old = store.tokenReads.get(t.mint);
  if (old && old.at >= at) continue;
  tokenLines.push({ mint: t.mint, at, last, settled: isSettled({ at, last, born: t.born }) });
}
if (tokenLines.length) store.addReads(DAY, tokenLines);
changes += tokenLines.length;

// 6. The day.
const dayFile = path.join(store.dayDir(DAY), 'day.json');
// Trade ends written after the day was built are new.
const endsFile = store.file('ends', `${DAY}.jsonl`);
const endsNewer = fs.existsSync(endsFile) && (!fs.existsSync(dayFile) || fs.statSync(endsFile).mtimeMs > fs.statSync(dayFile).mtimeMs);
const upToDate = !changes && !endsNewer && store.isComplete(DAY) && fs.existsSync(dayFile) && !flag('--rebuild') && !flag('--force-complete');
if (upToDate) {
  const s = JSON.parse(fs.readFileSync(dayFile, 'utf8')).stats;
  say(`${DAY}: complete, nothing new (${s.born} tokens born, ${s.read} read); left as it is (--rebuild to build it again)`);
} else {
  const pending = tokens.filter((t) => t.pending).length;
  const unreadTokens = tokens.filter((t) => !store.tokenReads.has(t.mint)).length;
  const noWindow = [...targets.keys()].filter((p) => !haveWindow.has(p)).length;
  // Without the prototype the window targets are not known: the day keeps the mark it had.
  const windowOk = proto ? noWindow === 0 : store.isComplete(DAY);
  const ready = pending === 0 && windowOk && readsDone(tokens.map((t) => store.tokenReads.get(t.mint) ?? null), D1);
  const complete = ready || flag('--force-complete');
  // A token whose mint age is still unknown is not kept as born until it is resolved.
  const kept = tokens.filter((t) => !t.ageUnknown);
  const leftOut = { ...(classified.skippedByDay[DAY] ?? {}), ...(kept.length < tokens.length ? { unresolved: tokens.length - kept.length } : {}) };
  const nowS = Math.floor(Date.now() / 1000);
  const built = buildDay({ day: DAY, tokens: kept, reads: store.reads, volume: store.volume, ends: store.ends, nowS, complete, mode: 'live', leftOut, tokenReads: store.tokenReads });
  store.writeDay(DAY, { 'day.json': built.model, 'names.json': built.names, 'tokens.json': built.details });
  if (complete) store.markComplete(DAY, { born: built.model.stats.born, read: built.model.stats.read, imported: true, forced: !ready });
  else store.unmarkComplete(DAY);
  const s = built.model.stats;
  say(`${DAY}: ${s.born} tokens born (${s.pumpfun} on pump.fun), ${s.read} read, ${unreadTokens} without a finished read, ${pending} waiting for a check, ${proto ? `${noWindow} window targets not read` : 'window targets not checked'}; left out: ${JSON.stringify(s.leftOut ?? {})}`);
  say(`${DAY}: trade ends for ${s.ends.pools} of ${s.ends.readPools} read pools${endsNewer ? ' (the ends file is newer than the last build)' : ''}`);
  say(`${DAY}: median ${s.medianMin} min, quiet within 10 min ${s.quiet10}, within 60 min ${s.quiet60}, in the hour after midnight ${s.pastMidnight}, moved to PumpSwap before midnight ${s.graduated}, capped (counts are floors) ${s.capped}`);
  say(`${DAY}: ${complete ? (ready ? 'complete' : 'marked complete (forced)') : 'not complete yet: run again when the reads are in'}`);
}

// Images of a day built now, or missing ones.
const missingImages = ['poster.png', 'og.png'].some((f) => !fs.existsSync(path.join(store.dayDir(DAY), f)));
if (!flag('--no-images') && (!upToDate || missingImages)) {
  const days = new FileDays(dataDir, { mode: 'live' });
  const images = new Images({ days, dataDir, mode: 'replay', log: { warn: (...a) => console.warn(...a), info() {}, error: (...a) => console.error(...a) } });
  try {
    const t0 = Date.now();
    const out = await images.renderDay(DAY, days.get(DAY));
    say(`images: poster ${out.poster.length} bytes, og ${out.og.length} bytes in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  } catch (e) {
    say(e instanceof ImagesUnavailable ? `images: skipped (${e.message})` : `images: failed: ${e.message}`);
  } finally {
    // The render workers keep the process alive until they are closed.
    await images.close();
  }
}
console.log(`Data folder: ${dataDir}`);
