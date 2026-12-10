// The live pipeline over one data folder.
// - Births: a poll every 3 minutes (the first one on start): new_pools from page 1 down to the stored
//   rows (00:00 UTC yesterday when there are none). A span not read yet is a gap, saved before its pages
//   are read and narrowed as they land, so a stop or a failed page part way leaves the rest of it; the
//   next poll reads it from the page it was left at. What the API no longer reaches (48 h) is lost and
//   shown with the day.
// - Checks: every PumpSwap pool's canonical flag (getMultipleAccounts), and the mint age of every token
//   whose first pool is not a launchpad curve (its signatures paged back to the first pool; Coingecko
//   tokens/{mint}/pools for a mint too busy for that).
// - Reads: each token at 20 min, 2 h and 8 h after birth until settled, and every token once more when
//   the hour after midnight has closed (D+1 01:00 UTC); day-end reads first, then 20-minute reads, then
//   the rest, newest births first. A read pages back to the previous one; window transactions 23.5 to
//   25.5 h after birth are checked for the burn.
// - Trade ends: once the block at the close of the hour after midnight (D+1 01:00 UTC) is final, each
//   pool of the day's tokens gets one ends line (ends.js): its last trade before midnight and whether
//   it traded in that hour. Fee sweeps, fee claims and liquidity moves are not trades. Pump.fun curves
//   first (one call each), oldest first. They wait below every read in the RPC queue (a read put off
//   pages back further, an ends read does not) until 6 h after midnight, then go before the 2-hour and
//   8-hour reads, so that they are done before the day is finalized in any case. The day-end reads
//   and the new tokens' 20-minute reads still go first: the ends keep up to the RPC capacity plus 2
//   reads in flight, so an ends call is always waiting.
// - Volume: each pool once, when it is 24 h old (pools/multi, 50 a call).
// - Days: the model of each day being built is rebuilt every 2 minutes; a day is finalized (files,
//   poster and og image, then the complete marker) once its day-end reads and its trade ends are done
//   and its births have no open gap (12 h after its end in any case). The complete marker and the
//   event say what it still waited for then, and how many pools have a trade ends line; the pools
//   without one (their lines run to their reads' last transaction) are listed in
//   ends/<day>.fallback.json.
import { pullBirths, backfillFloor, POLL_PAGES, API_REACH_S } from './births.js';
import { buildTokens, resolveMintAge, MINT_PAGE_CAP } from './tokens.js';
import { readPool, isSettled, nextRead, readsDone, CLASSES, STAGES, WINDOW_S } from './reads.js';
import { canonicalFlags, burnCheck } from './solana.js';
import { tradeEnds, anchorAt, usableEnds } from './ends.js';
import { parsePoolsMulti, volumeRow, AGE_S, BATCH } from './volume.js';
import { buildDay } from './day.js';
import { ImagesUnavailable } from './images.js';
import { DAY_S, addDays, chunk, dayOf, dayStart, iso, mapLimit } from './util.js';
import { quietLog } from './log.js';

export const POLL_MS = 3 * 60_000;
export const MODEL_MS = 2 * 60_000;
export const VOLUME_MS = 5 * 60_000;
export const READ_TICK_MS = 2_000;
export const SAVE_MS = 30_000;
export const PARTIAL_IMAGE_S = 15 * 60;
// A day is finalized 1 h after its end once its reads are done, and 12 h after its end in any case.
export const FINALIZE_AFTER_S = 3600;
export const FINALIZE_LATEST_S = 12 * 3600;
// Volume of a pool read later than this after its 24 h mark is not read at all.
export const VOLUME_WINDOW_S = 3600;
// Trade ends are read from this long after the window closes: the block at its close is final then.
export const ENDS_AFTER_S = 120;
// From this long after a day's end, its trade ends go before the 2-hour and 8-hour reads in the RPC
// queue (endsUrgent): 6 h before the day is finalized in any case, about twice what they take with the
// lane to themselves (6 Dec 2026: 43,822 pools, about 59,600 calls, 2.8 h at 6 a second).
export const ENDS_URGENT_S = 6 * 3600;
// RPC queue order, lowest first. Urgent ends wait for the day-end and 20-minute reads: a 20-minute
// read put off pages back further, and a busy token can reach the page cap and keep a floor.
export const PRIORITY = { check: 0, dayend: 1, first: 2, endsUrgent: 2.5, rest: 3, ends: 4 };
const CLASS_RANK = Object.fromEntries(CLASSES.map((c, i) => [c, i]));
const CHECK_TRIES = 3;
// Window signatures checked for the burn, at most, per token read.
const BURN_CHECKS = 10;
// A resumed backfill assumes at most one page of new pools every 2 minutes (about 41 s is usual), so
// it starts above the rows it left; its first page must reach them.
const RESUME_PAGE_S = 120;
// An empty new_pools page is the end of the births when the pages came down to within a minute of the
// floor, or to within an hour of the 48 h the API keeps; anywhere else it is a page that failed.
const EMPTY_EDGE_S = 60;
const EMPTY_END_S = 3600;
const SAVE_EVERY_MS = 5_000;

// Gaps are spans {from, to} (unix s) of pool creation times whose births were not read; a gap may keep
// {page, pageAt}: the new_pools page its newest rows were on, and when.
// Takes the span [from, to] out of every gap. Both parts of a gap keep its page hint: the part above
// has the same newest rows, and the part below is resumed from above its top, which is safe.
export function coverGaps(gaps, from, to) {
  const out = [];
  for (const g of gaps) {
    if (g.to <= from || g.from >= to) {
      out.push(g);
      continue;
    }
    if (g.from < from) out.push({ ...g, to: from });
    if (g.to > to) out.push({ ...g, from: to });
  }
  return out;
}

// Where to resume a gap: its page hint moved down by the pools born since, at least page 1.
export function resumePage(gap, nowS) {
  if (!Number.isFinite(gap?.page) || !Number.isFinite(gap?.pageAt)) return 1;
  return Math.max(1, gap.page + Math.floor((nowS - gap.pageAt) / RESUME_PAGE_S) - 1);
}

const withoutHint = ({ page, pageAt, ...g }) => g;
const hintOf = (g) => (Number.isFinite(g.page) && Number.isFinite(g.pageAt) ? { page: g.page, pageAt: g.pageAt } : {});

// Adds a gap, merging the ones that overlap or touch. Sorted by start. Gaps keep their page hint; a
// merged gap keeps the hint of the gap its end (`to`) comes from, as the hint is the page of its newest
// rows (none when that gap has none), and on a tie the hint of the gap already there.
export function addGap(gaps, gap) {
  // src: the gap the merged gap's end and hint come from.
  const out = [];
  for (const g of [...gaps, gap].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && g.from <= last.gap.to) {
      if (g.to > last.gap.to || (g.to === last.gap.to && last.src === gap)) {
        last.gap = { ...withoutHint(last.gap), to: g.to, ...hintOf(g) };
        last.src = g;
      }
    } else if (g.to > g.from) out.push({ gap: { ...g }, src: g });
  }
  return out.map((o) => o.gap);
}

// A curve line that counts nothing: no successful signature on the curve's token account (empty), or
// none with a block time before the anchor (n 0). The pool falls back to its reads.
const blankEnds = (e) => e.empty === true || (e.via === 'vault' && e.n === 0 && !e.error);
// An ends line settles its pool when the model can use it, or when it is blank (reading it again says
// the same, and a pool read again at every look would hold the day until 12 h). A line made for
// another mint settles nothing.
const endsSettled = (e, mint) => !!e && (e.mint == null || e.mint === mint) && (usableEnds(e) || blankEnds(e));

export class Tracker {
  constructor({ store, cg, rpc, images = null, days = null, now = Date.now, log = quietLog, backfillMaxPages = 0 }) {
    Object.assign(this, { store, rpc, images, days, now, log, backfillMaxPages });
    // The time of the last new_pools page read, for /healthz.
    this.lastPageAt = null;
    this.cg = cg && {
      ...cg,
      newPools: async (...a) => {
        const r = await cg.newPools(...a);
        this.lastPageAt = this.now();
        return r;
      },
    };
    this.state = { births: { coveredFrom: null, gaps: [] }, ...store.readState() };
    this.state.births ??= {};
    this.state.births.coveredFrom ??= null;
    this.state.births.gaps ??= [];
    this.tokens = new Map();
    this.dayTokens = new Map();
    this.skippedByDay = {};
    this.pending = { canonical: [], mintAge: [] };
    this.inFlight = new Map();
    this.retryAt = new Map();
    this.failures = new Map();
    this.checkTries = new Map();
    this.mintPaged = new Set();
    this.dueList = [];
    this.dueAt = 0;
    this.backlog = { dayend: 0, first: 0, rest: 0 };
    this.timers = [];
    this.jobs = new Set();
    this.running = { poll: false, checks: false, volume: false, models: false };
    this.lastPoll = null;
    this.lastBackfill = null;
    this.lastModelAt = null;
    this.imageAt = new Map();
    this.problems = {};
    // Trade ends: the anchor of each day (the first block at its window's close; read once, kept in
    // memory), the anchor reads in flight and their retries, the pools read in flight, their retries,
    // and the pools due.
    this.anchors = new Map();
    this.anchorJobs = new Map();
    this.anchorRetry = new Map();
    this.endsInFlight = new Map();
    this.endsRetryAt = new Map();
    this.endsFails = new Map();
    this.endsList = [];
    this.endsAt = 0;
    this.endsBacklog = {};
    this.endsWaiting = 0;
    this.lastEndsFailure = null;
    // The trade ends counts of each finished day (endsSummary), as it was finished.
    this.endsDone = new Map();
    this.counts = { tokenReads: 0, poolReads: 0, readFailures: 0, volumeCalls: 0, burnChecks: 0, mintPages: 0, mintPoolLookups: 0, ends: 0, endsFailures: 0, endsRpcCalls: 0 };
    this.stopping = false;
  }

  nowS() { return Math.floor(this.now() / 1000); }
  today() { return dayOf(this.nowS()); }

  // Days kept in memory: today and the two before it.
  window() {
    const today = this.today();
    return [addDays(today, -2), addDays(today, -1), today];
  }

  load() {
    const days = this.window();
    for (const old of [...this.store.loadedBirths]) if (old < days[0] && (this.store.isComplete(old) || old < addDays(days[0], -1))) this.store.forget(old);
    this.store.loadBirths(days);
    this.store.loadReads(days);
    for (const day of [...this.anchors.keys()]) if (day < days[0]) this.anchors.delete(day);
    for (const day of [...this.endsDone.keys()]) if (day < days[0]) this.endsDone.delete(day);
  }

  // Tokens of the window, from the rows in memory and the checks so far.
  refresh() {
    const rows = this.store.rowsOf(this.window());
    const { tokens, skippedByDay, pending } = buildTokens(rows, { canonical: this.store.canonical, mintAge: this.store.mintAge });
    this.tokens = new Map(tokens.map((t) => [t.mint, t]));
    this.dayTokens = new Map();
    for (const t of tokens) {
      if (!this.dayTokens.has(t.day)) this.dayTokens.set(t.day, []);
      this.dayTokens.get(t.day).push(t);
    }
    this.skippedByDay = skippedByDay;
    this.pending = pending;
    this.dueAt = 0;
    this.endsAt = 0;
  }

  saveState() {
    try {
      this.store.writeState({ ...this.state, savedAt: iso(this.nowS()) });
    } catch (e) {
      this.log.warn('state.json not saved', e);
    }
  }

  problem(key, e) {
    if (e === null) delete this.problems[key];
    else this.problems[key] = { at: this.now(), message: String(e?.message ?? e).slice(0, 200) };
  }

  // A job that runs at most once at a time, tracked so stop() can wait for it.
  job(name, fn) {
    if (this.running[name] || this.stopping) return null;
    this.running[name] = true;
    const p = (async () => {
      try {
        await fn();
        this.problem(name, null);
      } catch (e) {
        this.problem(name, e);
        this.log.warn(`${name} failed`, e);
      } finally {
        this.running[name] = false;
      }
    })();
    this.jobs.add(p);
    p.finally(() => this.jobs.delete(p));
    return p;
  }

  // Births ------------------------------------------------------------------------------------------

  // Records a span the API no longer reaches as lost (shown with its day as a birth gap).
  lose(from, to) {
    if (!(to > from)) return;
    const b = this.state.births;
    b.lost = addGap(b.lost ?? [], { from, to });
    this.store.event({ type: 'births lost', from, to });
  }

  // Gaps whose start the API no longer reaches: that part is lost, the rest stays a gap.
  dropUnreachable(nowS) {
    const b = this.state.births;
    const reach = nowS - API_REACH_S + 600;
    for (const g of b.gaps) if (g.from < reach) this.lose(g.from, Math.min(g.to, reach));
    b.gaps = coverGaps(b.gaps, -Infinity, reach);
  }

  // Pages back to `floor` from page `page` (1, or where a gap was left) over the span up to `to`
  // (default now), one page at a time: pages asked together can be served out of order, and pools born
  // in between would then be on neither page. The span is saved as a gap before the first page and
  // narrowed as the contiguous pages land, so a stop, a crash or a failed page leaves only what was not
  // read, with the page to resume from. A resumed pull whose first page does not reach up to `to`
  // starts again from page 1. Births older than the API's 48 h are lost; so are the ones between the
  // floor and the oldest row read when the pages end at the API's 48 h.
  async backfill(floor, { page = 1, to = null } = {}) {
    const nowS = this.nowS();
    const from = Math.max(floor, nowS - API_REACH_S + 60);
    const top = Math.max(from, Math.min(to ?? nowS, nowS));
    const b = this.state.births;
    if (floor < from) this.lose(floor, Math.min(from, top));
    b.gaps = addGap(b.gaps, { from, to: top });
    this.saveState();
    let start = page;
    let out;
    let hi = top;
    for (;;) {
      let mismatch = false;
      let savedAt = this.now();
      const first = start;
      out = await pullBirths({
        cg: this.cg, store: this.store, nowS: () => this.nowS(), floor: from, stopAtKnown: false, parallel: 1, startPage: first,
        maxPages: this.backfillMaxPages > 0 ? this.backfillMaxPages : Infinity, log: this.log,
        stop: () => this.stopping || mismatch,
        onPrefix: (o) => {
          if (first > 1 && o.prefixPage === first && !(o.prefixNewest >= top)) mismatch = true;
          if (mismatch || o.prefixOldest === null) return;
          // Every pool created between the prefix's oldest row and its top was on its pages.
          hi = first === 1 ? nowS : Math.max(top, o.prefixNewest - 1);
          b.gaps = coverGaps(b.gaps, o.prefixOldest + 1, hi).map((g) => (g.to === o.prefixOldest + 1 ? { ...g, page: o.prefixPage, pageAt: this.nowS() } : g));
          if (this.now() - savedAt >= SAVE_EVERY_MS) {
            this.saveState();
            savedAt = this.now();
          }
        },
      });
      if (mismatch && !this.stopping) {
        start = 1;
        continue;
      }
      break;
    }
    // An empty page after the pages read: the end of the births only at the floor or at the API's 48 h
    // (the births below the oldest row read there are lost); elsewhere the gap below stays, to resume.
    const atEnd = out.empty && out.prefixOldest !== null && out.prefixOldest <= Math.max(from + EMPTY_EDGE_S, this.nowS() - API_REACH_S + EMPTY_END_S);
    if (out.empty && !atEnd) out.failed = true;
    this.lastBackfill = { at: this.now(), from: iso(from), startPage: page, ...out };
    // Reached the floor (or the end of what the API keeps) through contiguous pages: all read.
    if (out.reachedFloor || atEnd) {
      if (!out.reachedFloor && out.prefixOldest - from > EMPTY_EDGE_S) this.lose(from, out.prefixOldest);
      b.gaps = coverGaps(b.gaps, from, hi);
      b.coveredFrom = b.coveredFrom === null ? from : Math.min(b.coveredFrom, from);
    }
    this.store.event({ type: 'backfill', from, page, pages: out.pages, added: out.added, reachedFloor: out.reachedFloor, failed: out.failed, stopped: out.stopped, capped: out.capped });
    this.saveState();
    return out;
  }

  async poll() {
    const nowS = this.nowS();
    const b = this.state.births;
    this.dropUnreachable(nowS);
    const newest = this.store.newestBirth();
    if (newest === null) {
      // Empty store: from 00:00 UTC yesterday.
      await this.backfill(backfillFloor(null, nowS));
    } else {
      const out = await pullBirths({ cg: this.cg, store: this.store, nowS: () => this.nowS(), maxPages: POLL_PAGES, stop: () => this.stopping, log: this.log });
      this.lastPoll = { at: this.now(), ...out };
      // A poll that did not reach the stored rows leaves a gap down to them, resumed from its last page
      // (a part the API no longer keeps is lost).
      if (!out.reachedKnown && !this.stopping) {
        const hint = out.prefixOldest !== null ? { page: out.prefixPage, to: out.prefixOldest + 1 } : {};
        await this.backfill(newest, hint);
      }
    }
    // Older gaps, each from the page it was left at.
    for (let i = 0; i < 3 && b.gaps.length && !this.stopping; i++) {
      const g = b.gaps[0];
      const was = JSON.stringify(b.gaps);
      await this.backfill(g.from, { page: resumePage(g, this.nowS()), to: g.to });
      if (JSON.stringify(b.gaps) === was) break;
    }
    this.lastPoll = { ...(this.lastPoll ?? {}), at: this.now() };
    b.lastPollAt = this.nowS();
    this.refresh();
    this.kickChecks();
  }

  // Gaps in the births that overlap a day (open and lost), for its model.
  gapsOf(day, { open = false } = {}) {
    const d0 = dayStart(day);
    const b = this.state.births;
    return [...b.gaps, ...(open ? [] : b.lost ?? [])].filter((g) => g.from < d0 + DAY_S && g.to >= d0).map((g) => ({ from: iso(g.from), to: iso(g.to) }));
  }

  // Checks --------------------------------------------------------------------------------------------

  kickChecks() {
    if (this.pending.canonical.length || this.pending.mintAge.length || this.uncheckedPumpSwap().length) this.job('checks', () => this.checks());
  }

  uncheckedPumpSwap() {
    const out = [];
    for (const r of this.store.rowsOf(this.window())) if (r.dex === 'pumpswap' && !this.store.canonical.has(r.pool) && (this.checkTries.get(r.pool) ?? 0) < CHECK_TRIES) out.push(r.pool);
    return out;
  }

  async checks() {
    const call = this.rpc.call;
    const pools = this.uncheckedPumpSwap();
    if (pools.length) {
      const flags = await canonicalFlags(call, pools, { priority: PRIORITY.check });
      this.store.setCanonical(flags);
      // An account that cannot be read as a PumpSwap pool three times is taken as not canonical.
      for (const p of pools) {
        if (flags.has(p)) continue;
        const n = (this.checkTries.get(p) ?? 0) + 1;
        this.checkTries.set(p, n);
        if (n >= CHECK_TRIES) this.store.setCanonical([[p, false]]);
      }
      this.refresh();
    }
    // Mint ages: paged back to the first pool; a mint too busy for that goes to Coingecko (once paged,
    // straight there on a retry). A mint still not resolved stays pending and out of the day.
    const mints = this.pending.mintAge.filter((m) => (this.checkTries.get(m) ?? 0) < CHECK_TRIES && this.tokens.has(m));
    await mapLimit(mints, Math.max(1, this.rpc.capacity()), async (mint) => {
      if (this.stopping) return;
      const firstT = this.tokens.get(mint).born;
      // An open read kept from before a restart goes on from the signature it stopped at.
      const prior = this.store.mintAge.get(mint);
      const resume = prior !== null && typeof prior === 'object' && prior.open && typeof prior.before === 'string';
      try {
        const r = await resolveMintAge({
          call, cg: this.cg, mint, firstT, pageCap: this.mintPaged.has(mint) ? 0 : MINT_PAGE_CAP,
          before: resume ? prior.before : null, seen: resume ? prior.t : null, priority: PRIORITY.check,
        });
        this.counts.mintPages += r.pages;
        if (r.age.via === 'pools') this.counts.mintPoolLookups++;
        this.store.setMintAge(mint, r.age);
        if (r.age.open) {
          this.mintPaged.add(mint);
          throw new Error('mint age not reached within the page cap');
        }
      } catch (e) {
        const n = (this.checkTries.get(mint) ?? 0) + 1;
        this.checkTries.set(mint, n);
        // Unreadable three times: kept, as nothing shows it is older (an age read short of the first
        // pool stays unknown, and the token stays out).
        if (n >= CHECK_TRIES && !this.store.mintAge.has(mint)) this.store.setMintAge(mint, null);
        this.log.warn('mint age read failed', mint, e);
      }
    });
    this.store.flush();
    if (mints.length) this.refresh();
  }

  // Reads ---------------------------------------------------------------------------------------------

  isClosed(day) {
    return this.store.isComplete(day);
  }

  computeDue(nowS) {
    const list = [];
    const backlog = { dayend: 0, first: 0, rest: 0 };
    const closed = new Map();
    for (const t of this.tokens.values()) {
      if (!closed.has(t.day)) closed.set(t.day, this.isClosed(t.day) || !this.covered(t.day));
      if (closed.get(t.day) || this.inFlight.has(t.mint)) continue;
      if ((this.retryAt.get(t.mint) ?? 0) > nowS) continue;
      const state = this.store.tokenReads.get(t.mint) ?? null;
      const newPool = !!state && t.pools.some((p) => p.t > state.at);
      const next = nextRead({ born: t.born, dayEnd: dayStart(t.day) + DAY_S, state, nowS, newPool });
      if (!next || next.due > nowS) continue;
      backlog[next.cls]++;
      list.push({ mint: t.mint, cls: next.cls, born: t.born });
    }
    list.sort((a, b) => CLASS_RANK[a.cls] - CLASS_RANK[b.cls] || b.born - a.born);
    this.backlog = backlog;
    return list;
  }

  pumpReads() {
    if (this.stopping) return;
    const nowMs = this.now();
    if (nowMs - this.dueAt > 10_000) {
      this.dueList = this.computeDue(Math.floor(nowMs / 1000));
      this.dueAt = nowMs;
    }
    const cap = this.rpc.capacity() + 2;
    while (this.inFlight.size < cap && this.dueList.length) {
      const next = this.dueList.shift();
      if (this.inFlight.has(next.mint) || !this.tokens.has(next.mint)) continue;
      this.readToken(next.mint, next.cls);
    }
  }

  // Reads every pool of a token, each paged back to its previous read, then checks window signatures
  // that may be the burn. A token whose reads did not all come back is read again later (all pools).
  readToken(mint, cls) {
    const t = this.tokens.get(mint);
    const dayEnd = dayStart(t.day) + DAY_S;
    const p = (async () => {
      const results = await Promise.allSettled(t.pools.map((pool) => readPool(this.rpc.call, { pool: pool.pool, mint, dex: pool.dex, t: pool.t }, {
        priority: PRIORITY[cls], nowS: () => this.nowS(), prev: this.store.reads.get(pool.pool) ?? null, dayEnd, born: t.born,
      })));
      const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
      this.counts.poolReads += ok.length;
      if (this.stopping && ok.length < results.length) return;
      if (ok.length) await this.checkBurns(t, ok, PRIORITY[cls]);
      if (ok.length) this.store.addReads(t.day, ok);
      if (ok.length < results.length) {
        // Read again later, all pools, waiting longer each time (2, 4, 8 ... up to 60 min).
        this.counts.readFailures++;
        const n = (this.failures.get(mint) ?? 0) + 1;
        this.failures.set(mint, n);
        this.retryAt.set(mint, this.nowS() + Math.min(3600, 60 * 2 ** n));
        return;
      }
      const at = Math.min(...ok.map((r) => r.at));
      let last = null;
      for (const pool of t.pools) {
        const r = this.store.reads.get(pool.pool);
        if (Number.isFinite(r?.last) && (last === null || r.last > last)) last = r.last;
      }
      this.store.addReads(t.day, [{ mint, at, last, settled: isSettled({ at, last, born: t.born }) }]);
      this.counts.tokenReads++;
      this.retryAt.delete(mint);
      this.failures.delete(mint);
    })().catch((e) => {
      this.log.warn('token read failed', mint, e);
    }).finally(() => {
      this.inFlight.delete(mint);
      this.pumpReads();
    });
    this.inFlight.set(mint, p);
  }

  // Window signatures 23.5 to 25.5 h after birth count for "past midnight" only when they are not the
  // burn: checked with getTransaction, one at a time, until one is not (at most BURN_CHECKS a token).
  // A token already shown past midnight needs none. A failed check fails the token's read.
  async checkBurns(t, reads, priority) {
    const open = reads.filter((r) => Array.isArray(r.winOpen) && r.winOpen.length);
    if (!open.length) return;
    if (reads.some((r) => r.win > 0) || t.pools.some((p) => (this.store.reads.get(p.pool)?.win ?? 0) > 0)) return;
    let checks = 0;
    for (const r of open) {
      while (r.winOpen.length && checks < BURN_CHECKS) {
        checks++;
        this.counts.burnChecks++;
        const b = await burnCheck(this.rpc.call, r.winOpen[0], { priority });
        r.winOpen.shift();
        if (b === 1) r.winBurn++;
        else r.win++;
        if (r.win > 0) return;
      }
    }
  }

  // Trade ends ----------------------------------------------------------------------------------------

  // Days whose trade ends are due: not finished, births read from their start, and the window closed
  // ENDS_AFTER_S ago or more.
  endsDays(nowS) {
    return this.window().filter((day) => nowS >= dayStart(day) + DAY_S + WINDOW_S + ENDS_AFTER_S && !this.isClosed(day) && this.covered(day));
  }

  // The pools of a day's tokens that still need an ends line: every pool created before the window
  // closed (a later one has no trade before it) without a line that settles it.
  endsTodo(day) {
    const w1 = dayStart(day) + DAY_S + WINDOW_S;
    const out = [];
    for (const t of this.dayTokens.get(day) ?? []) {
      for (const p of t.pools) {
        if (p.t < w1 && !endsSettled(this.store.ends.get(p.pool), t.mint)) out.push({ day, pool: p.pool, mint: t.mint, dex: p.dex, t: p.t });
      }
    }
    return out;
  }

  // The trade ends of a day over the pools that need a line, for the tokens the model keeps: pools
  // with a line the model uses (lines; of them, lastUnknown and pastUnknown left the last trade or the
  // hour after midnight to the read), and the pools without one, whose lines run to their reads' last
  // transaction: an empty line (a curve's token account with no successful signature: never used, or
  // older than the node keeps; or none with a block time), a read that failed, or none read yet
  // (unread). With list, fellBack: [pool, mint, dex, why] for each of those.
  endsSummary(day, { list = false } = {}) {
    const w1 = dayStart(day) + DAY_S + WINDOW_S;
    const out = { pools: 0, lines: 0, lastUnknown: 0, pastUnknown: 0, empty: 0, failed: 0, unread: 0 };
    const fellBack = [];
    for (const t of this.dayTokens.get(day) ?? []) {
      if (t.ageUnknown) continue;
      for (const p of t.pools) {
        if (!(p.t < w1)) continue;
        out.pools++;
        const e = this.store.ends.get(p.pool);
        const own = !!e && (e.mint == null || e.mint === t.mint);
        if (own && usableEnds(e)) {
          out.lines++;
          if (e.lastKnown === false) out.lastUnknown++;
          if (e.pastKnown === false) out.pastUnknown++;
          continue;
        }
        const why = own && blankEnds(e) ? 'empty' : this.endsFails.has(p.pool) || (own && e.error) ? 'failed' : 'unread';
        out[why]++;
        if (list) fellBack.push([p.pool, t.mint, p.dex ?? null, why]);
      }
    }
    return list ? { ...out, fellBack } : out;
  }

  // The RPC queue place of a day's trade ends: below every read until ENDS_URGENT_S after the day's
  // end, then before the 2-hour and 8-hour reads (after the day-end and 20-minute reads).
  endsPriority(day, nowS) {
    return nowS >= dayStart(day) + DAY_S + ENDS_URGENT_S ? PRIORITY.endsUrgent : PRIORITY.ends;
  }

  // The RPC calls of a day's trade ends, counted, each queued at the day's ends priority as it is made.
  endsCallFor(day) {
    return (method, params, opts) => {
      this.counts.endsRpcCalls++;
      return this.rpc.call(method, params, { ...opts, priority: this.endsPriority(day, this.nowS()) });
    };
  }

  // The anchor of a day's ends: the first block at or after its window's close, read once and kept in
  // memory (read again after a restart). null while it is read, and after a failure until its retry.
  // Its few calls are queued at endsUrgent from the start: a call waits at the place it was queued at,
  // and at PRIORITY.ends one could wait behind the reads until the day was finalized without its ends
  // (9 Dec 2026: no failure, so no retry either).
  anchorFor(day, nowS) {
    const a = this.anchors.get(day);
    if (a) return a;
    if (this.stopping || this.anchorJobs.has(day) || (this.anchorRetry.get(day)?.at ?? 0) > nowS) return null;
    const call = (method, params, opts) => {
      this.counts.endsRpcCalls++;
      return this.rpc.call(method, params, { ...opts, priority: PRIORITY.endsUrgent });
    };
    const p = anchorAt(call, dayStart(day) + DAY_S + WINDOW_S, { priority: PRIORITY.endsUrgent })
      .then((anchor) => {
        this.anchors.set(day, anchor);
        this.anchorRetry.delete(day);
        this.endsAt = 0;
      })
      .catch((e) => {
        if (this.stopping) return;
        const n = (this.anchorRetry.get(day)?.n ?? 0) + 1;
        this.anchorRetry.set(day, { n, at: this.nowS() + Math.min(3600, 60 * 2 ** n) });
        this.lastEndsFailure = { at: this.now(), day, message: String(e?.message ?? e).slice(0, 200) };
        this.log.warn('trade ends anchor failed', day, e);
      })
      .finally(() => {
        this.anchorJobs.delete(day);
        this.pumpEnds();
      });
    this.anchorJobs.set(day, p);
    return null;
  }

  // The pools due, older days first, then pump.fun curves (one call each), then by creation.
  computeEndsDue(nowS) {
    const list = [];
    const backlog = {};
    const todoPools = new Set();
    let waiting = 0;
    for (const day of this.endsDays(nowS)) {
      const todo = this.endsTodo(day);
      backlog[day] = todo.length;
      for (const p of todo) todoPools.add(p.pool);
      if (!todo.length || !this.anchorFor(day, nowS)) continue;
      for (const p of todo) {
        if (this.endsInFlight.has(p.pool)) continue;
        if ((this.endsRetryAt.get(p.pool) ?? 0) > nowS) waiting++;
        else list.push(p);
      }
    }
    // The retries of pools no longer due (their day finished) are dropped.
    for (const pool of [...this.endsRetryAt.keys()]) {
      if (todoPools.has(pool)) continue;
      this.endsRetryAt.delete(pool);
      this.endsFails.delete(pool);
    }
    list.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || (a.dex === 'pump-fun' ? 0 : 1) - (b.dex === 'pump-fun' ? 0 : 1) || a.t - b.t);
    this.endsBacklog = backlog;
    this.endsWaiting = waiting;
    return list;
  }

  // Keeps up to the RPC pool's capacity (plus 2) of ends reads in flight, as pumpReads does for token
  // reads. Their calls wait in the RPC queue below every read until ENDS_URGENT_S (endsPriority).
  pumpEnds() {
    if (this.stopping || !this.rpc) return;
    const nowMs = this.now();
    if (nowMs - this.endsAt > 10_000) {
      this.endsList = this.computeEndsDue(Math.floor(nowMs / 1000));
      this.endsAt = nowMs;
    }
    const cap = this.rpc.capacity() + 2;
    while (this.endsInFlight.size < cap && this.endsList.length) {
      const next = this.endsList.shift();
      if (this.endsInFlight.has(next.pool) || !this.anchors.has(next.day)) continue;
      this.readEnds(next);
    }
  }

  // One pool's ends line (t, the pool's creation time, tells a whole history from a node's cut). A pool
  // whose read fails is read again later, waiting longer each time (2, 4, 8 ... up to 60 min).
  readEnds({ day, pool, mint, dex, t }) {
    const p = (async () => {
      const line = await tradeEnds(this.endsCallFor(day), { pool, mint, dex, t }, { d1: dayStart(day) + DAY_S, anchor: this.anchors.get(day), at: this.nowS(), priority: PRIORITY.ends });
      this.store.addEnds(day, [line]);
      this.counts.ends++;
      this.endsRetryAt.delete(pool);
      this.endsFails.delete(pool);
    })().catch((e) => {
      if (this.stopping) return;
      this.counts.endsFailures++;
      const n = (this.endsFails.get(pool) ?? 0) + 1;
      this.endsFails.set(pool, n);
      this.endsRetryAt.set(pool, this.nowS() + Math.min(3600, 60 * 2 ** n));
      this.lastEndsFailure = { at: this.now(), day, pool, message: String(e?.message ?? e).slice(0, 200) };
    }).finally(() => {
      this.endsInFlight.delete(pool);
      this.pumpEnds();
    });
    this.endsInFlight.set(pool, p);
  }

  // Volume --------------------------------------------------------------------------------------------

  async volume() {
    const nowS = this.nowS();
    const due = [];
    for (const t of this.tokens.values()) {
      for (const p of t.pools) {
        const age = nowS - p.t;
        if (age >= AGE_S && age <= AGE_S + VOLUME_WINDOW_S && !this.store.volume.has(p.pool)) due.push({ pool: p.pool, mint: t.mint, t: p.t, day: t.day });
      }
    }
    const touched = new Set();
    for (const batch of chunk(due, BATCH)) {
      if (this.stopping) break;
      this.counts.volumeCalls++;
      const reads = parsePoolsMulti(await this.cg.poolsMulti(batch.map((b) => b.pool)));
      const at = this.nowS();
      const byDay = new Map();
      for (const b of batch) {
        if (!byDay.has(b.day)) byDay.set(b.day, []);
        byDay.get(b.day).push(volumeRow(b, reads.get(b.pool), at));
        touched.add(b.day);
      }
      for (const [day, rows] of byDay) this.store.addVolumes(day, rows);
    }
    // Finished days get their volume in place; the rest at their next build.
    for (const day of touched) if (this.store.isComplete(day)) this.patchVolume(day);
  }

  patchVolume(day) {
    const e = this.days?.get(day);
    if (!e) return;
    const model = structuredClone(e.model.obj);
    const details = structuredClone(e.details);
    const vol = { pools: 0, firstDay: 0, usd: 0, byVenue: {} };
    details.pools.forEach((pools, i) => {
      let usd = null;
      for (const row of pools) {
        const v = this.store.volume.get(row[0]);
        row[5] = v && v.firstDay && Number.isFinite(v.usd) ? v.usd : null;
        vol.pools++;
        if (row[5] !== null) {
          vol.firstDay++;
          usd = (usd ?? 0) + row[5];
        }
      }
      details.vol[i] = usd;
      if (usd !== null) {
        const venue = model.venues[model.venue[i]];
        const b = (vol.byVenue[venue] ??= { usd: 0, tokens: 0 });
        b.usd += usd;
        b.tokens++;
        vol.usd += usd;
      }
    });
    model.stats.volume = { ...vol, usd: Math.round(vol.usd), byVenue: Object.fromEntries(Object.entries(vol.byVenue).map(([k, v]) => [k, { usd: Math.round(v.usd), tokens: v.tokens }])) };
    this.store.writeDay(day, { 'day.json': model, 'tokens.json': details });
  }

  // Days ----------------------------------------------------------------------------------------------

  // Births were read from the day's start on (a backfill reached it). Gaps since show in the model.
  covered(day) {
    const c = this.state.births.coveredFrom;
    return c !== null && c !== undefined && c <= dayStart(day);
  }

  // What a day still waits for before it is finalized, in this order: 'checks' (tokens not checked
  // yet), 'births' (births not read), 'ends' (trade ends, read from ENDS_AFTER_S after the window
  // closed) and 'reads' (day-end reads). Empty when nothing; first: only the first one.
  waitsFor(day, { first = false } = {}) {
    const tokens = this.dayTokens.get(day) ?? [];
    const open = [
      ['checks', () => tokens.some((t) => t.pending)],
      ['births', () => this.gapsOf(day, { open: true }).length > 0],
      ['ends', () => this.endsTodo(day).length > 0],
      ['reads', () => !readsDone(tokens.map((t) => this.store.tokenReads.get(t.mint) ?? null), dayStart(day) + DAY_S)],
    ];
    const out = [];
    for (const [what, test] of open) {
      if (!test()) continue;
      out.push(what);
      if (first) break;
    }
    return out;
  }

  ready(day, nowS) {
    const d1 = dayStart(day) + DAY_S;
    if (nowS < d1 + FINALIZE_AFTER_S) return false;
    if (!(this.dayTokens.get(day) ?? []).length) return false;
    if (nowS >= d1 + FINALIZE_LATEST_S) return true;
    return this.waitsFor(day, { first: true }).length === 0;
  }

  // The record of a finished day's trade ends: ends/<day>.fallback.json (the counts, what the day still
  // waited for when it was finalized, and the pools whose lines run to their reads), kept for /healthz.
  // Returns the counts.
  endsRecord(day, nowS, forced) {
    const { fellBack, ...counts } = this.endsSummary(day, { list: true });
    const left = forced.length ? { forced } : {};
    try {
      this.store.writeEndsRecord(day, { day, at: iso(nowS), ...counts, ...left, fellBack });
    } catch (e) {
      this.log.warn('trade ends record not written', day, e);
    }
    this.endsDone.set(day, { ...counts, complete: true, ...left });
    return counts;
  }

  // A day's trade ends for /healthz: as being read, or as the day was finished (its complete marker
  // after a restart). null before its window closed, and for a day without tokens.
  endsOf(day, nowS) {
    if (this.isClosed(day)) {
      if (!this.endsDone.has(day)) {
        const m = this.store.completeInfo(day);
        this.endsDone.set(day, m?.ends ? { ...m.ends, complete: true, ...(m.forced ? { forced: m.forced } : {}) } : null);
      }
      return this.endsDone.get(day);
    }
    if (nowS < dayStart(day) + DAY_S + WINDOW_S + ENDS_AFTER_S || !this.covered(day) || !this.dayTokens.get(day)?.length) return null;
    return { ...this.endsSummary(day), complete: false };
  }

  async models() {
    const nowS = this.nowS();
    const today = this.today();
    for (const day of this.window()) {
      if (this.store.isComplete(day) || !this.covered(day)) continue;
      const tokens = this.dayTokens.get(day) ?? [];
      if (!tokens.length && day !== today) continue;
      const complete = this.ready(day, nowS);
      // What it still waits for when finalized all the same (12 h after its end).
      const forced = complete ? this.waitsFor(day) : [];
      // A token whose mint age is still unknown is not kept as born until it is resolved.
      const kept = tokens.filter((t) => !t.ageUnknown);
      const skipped = this.skippedByDay[day] ?? null;
      const leftOut = kept.length < tokens.length ? { listed: 0, migration: 0, older: 0, ...(skipped ?? {}), unresolved: tokens.length - kept.length } : skipped;
      // A finished day's lines run to each token's last trade (its pools' ends lines). A day in progress
      // has no ends lines yet (they are read after its hour after midnight), so its lines run to the
      // newest transaction read so far; while its ends are being read, a pool without one does the same.
      const built = buildDay({ day, tokens: kept, reads: this.store.reads, volume: this.store.volume, ends: this.store.ends, nowS, complete, mode: 'live', leftOut, tokenReads: this.store.tokenReads });
      const gaps = this.gapsOf(day);
      if (gaps.length) built.model.stats.birthGaps = gaps;
      this.store.writeDay(day, { 'day.json': built.model, 'names.json': built.names, 'tokens.json': built.details });
      const entry = this.days?.get(day);
      if (complete) {
        // The trade ends as the model has them (ends read while the images are drawn come after it).
        const ends = this.endsRecord(day, nowS, forced);
        if (entry && this.images) {
          try {
            await this.images.renderDay(day, entry);
          } catch (e) {
            if (!(e instanceof ImagesUnavailable)) this.log.warn('day images failed', day, e);
          }
        }
        const s = built.model.stats;
        const left = forced.length ? { forced } : {};
        this.store.markComplete(day, { born: s.born, read: s.read, ends, ...left });
        this.store.event({ type: 'complete', day, born: s.born, read: s.read, ends, ...left });
        const fellBack = ends.pools - ends.lines;
        this.log.info(`${day} complete: ${s.born} tokens born, ${s.read} read; trade ends for ${ends.lines} of ${ends.pools} pools${fellBack ? ` (${fellBack} run to their reads' last transaction)` : ''}${forced.length ? `; finalized at 12 h with ${forced.join(', ')} still due` : ''}`);
      } else if (entry && this.images && nowS - (this.imageAt.get(day) ?? 0) >= PARTIAL_IMAGE_S && tokens.length) {
        this.imageAt.set(day, nowS);
        this.images.renderDay(day, entry).catch((e) => {
          if (!(e instanceof ImagesUnavailable)) this.log.warn('day images failed', day, e);
        });
      }
    }
    this.lastModelAt = this.now();
  }

  // Run -----------------------------------------------------------------------------------------------

  every(ms, fn) {
    const t = setInterval(fn, ms);
    this.timers.push(t);
  }

  start() {
    this.load();
    this.refresh();
    this.kickChecks();
    // On start: a poll down to the newest stored row (00:00 UTC yesterday when there is none), then
    // any gap left open by a stop, from the page it was left at.
    this.job('poll', () => this.poll());
    this.every(POLL_MS, () => {
      this.load();
      this.job('poll', () => this.poll());
    });
    this.every(READ_TICK_MS, () => {
      this.pumpReads();
      this.pumpEnds();
    });
    this.every(MODEL_MS, () => this.job('models', () => this.models()));
    this.every(VOLUME_MS, () => this.job('volume', () => this.volume()));
    this.every(SAVE_MS, () => {
      this.store.flush();
      this.cg?.save?.();
      this.saveState();
    });
    // The first models soon after start, once the backfill had a moment.
    const first = setTimeout(() => this.job('models', () => this.models()), 15_000);
    this.timers.push(first);
  }

  async stop({ waitMs = 10_000 } = {}) {
    this.stopping = true;
    for (const t of this.timers) {
      clearInterval(t);
      clearTimeout(t);
    }
    const all = [...this.jobs, ...this.inFlight.values(), ...this.endsInFlight.values(), ...this.anchorJobs.values()];
    await Promise.race([Promise.allSettled(all), new Promise((r) => setTimeout(r, waitMs))]);
    this.rpc.close?.();
    this.store.flush();
    this.cg?.save?.();
    this.saveState();
  }

  stats() {
    const days = this.window().map((day) => ({ day, complete: this.store.isComplete(day), covered: this.covered(day), tokens: (this.dayTokens.get(day) ?? []).length }));
    return {
      births: {
        lastPollAt: this.lastPageAt, lastPoll: this.lastPoll, lastBackfill: this.lastBackfill,
        coveredFrom: iso(this.state.births.coveredFrom), gaps: this.state.births.gaps.map((g) => ({ from: iso(g.from), to: iso(g.to) })),
        lost: (this.state.births.lost ?? []).map((g) => ({ from: iso(g.from), to: iso(g.to) })), rowsInMemory: this.store.rows.size,
      },
      checks: { pendingCanonical: this.pending.canonical.length, pendingMintAge: this.pending.mintAge.length },
      reads: { backlog: this.backlog, inFlight: this.inFlight.size, ...this.counts, stages: STAGES.map((s) => s / 60) },
      // Trade ends: pools without an ends line by day and those waiting to be tried again (as of the
      // last look), each day's anchor block, and each day's counts from the close of its hour after
      // midnight (endsSummary; complete: as the day was finished, with what it still waited for then,
      // forced). The call counts are in reads (ends, endsFailures, endsRpcCalls).
      ends: {
        backlog: this.endsBacklog, inFlight: this.endsInFlight.size, waiting: this.endsWaiting,
        anchors: Object.fromEntries([...this.anchors].map(([day, a]) => [day, { slot: a.slot, time: iso(a.time) }])), lastFailure: this.lastEndsFailure,
        days: Object.fromEntries(this.window().map((day) => [day, this.endsOf(day, this.nowS())]).filter(([, e]) => e)),
      },
      days,
      lastModelAt: this.lastModelAt,
      problems: this.problems,
    };
  }
}
