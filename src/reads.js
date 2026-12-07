// Reads: the transactions of each pool on Solana, and when to read a token again.
// A read summary (one line in reads/<birth day>.jsonl): {pool, mint, dex, t, at, n, ok, full, limit,
// last, oldest, prof}. at: when it was read (unix s). n: signatures returned; ok: successful ones.
// last: blockTime of the newest successful signature. full: the read reached the pool's first
// signature, or the previous read (it did not stop at the page cap). oldest: blockTime of the last one
// returned. prof: [[minute, count]] of successful signatures, minutes counted from the pool's creation t.
// Reads made since the review (v: 2) add: pages; from: the start of the span the read covers (t, the
// previous read's newest signature time, or oldest when capped); newest/newestT: the newest signature
// and its time (the next read stops there); and, for the token's day D (dayEnd: D+1 00:00 UTC):
// inLast, the newest successful signature before dayEnd; win, successful signatures in the window
// [dayEnd, dayEnd + 1 h) that count as activity; winBurn, those that are the burn; winOpen, window
// signatures 23.5 to 25.5 h after the token's birth not checked yet. until: true when the read was
// asked to stop at the previous reads' newest signature (readPool's `until`): it shares no signature
// with them.
// Older lines (no v) are read as they are: their span is [t, at] when full, else [oldest, at].
// A token line: {mint, at, last, settled}: a read of all the token's pools that finished.
import { pagedSignatures } from './solana.js';

export const LIMIT = 1000;
// Token reads by age: 20 min, 2 h, 8 h after birth.
export const STAGES = [1200, 7200, 28800];
// Settled: the newest successful transaction is more than 2 h older than the read.
export const SETTLE_S = 7200;
// Read classes, first served first when behind.
export const CLASSES = ['dayend', 'first', 'rest'];
// After midnight is a fixed window: [D+1 00:00, D+1 01:00) UTC. Every token of D gets one read once it
// has closed (the day-end read).
export const WINDOW_S = 3600;
// A read pages back at most this many pages of LIMIT; past them the pool's read is capped.
export const PAGE_CAP = 5;
// A signature this long after the token's birth may be the burn: it is checked before it counts.
export const BURN_FROM_S = 23.5 * 3600;
export const BURN_TO_S = 25.5 * 3600;
export const inBurnRange = (s, born) => Number.isFinite(born) && s - born >= BURN_FROM_S && s - born <= BURN_TO_S;

// sigs: newest first. dayEnd/born: the token's day end and birth (for inLast and the window).
// reached: the read reached its end (the pool's first signature or the previous read); by default,
// fewer than `limit` came back. prevT: the previous read's newest signature time, when this read
// stopped there.
export function summarise({ pool, mint, dex, t }, sigs, { limit = LIMIT, at, dayEnd = null, born = null, pages = 1, reached = null, prevT = null } = {}) {
  const list = Array.isArray(sigs) ? sigs : [];
  const prof = new Map();
  let last = null;
  let ok = 0;
  let oldest = null;
  let inLast = null;
  let win = 0;
  const winOpen = [];
  for (const s of list) {
    if (Number.isFinite(s?.blockTime)) oldest = oldest === null ? s.blockTime : Math.min(oldest, s.blockTime);
    if (!s || s.err != null || !Number.isFinite(s.blockTime)) continue;
    ok++;
    if (last === null || s.blockTime > last) last = s.blockTime;
    const m = Math.floor((s.blockTime - t) / 60);
    prof.set(m, (prof.get(m) ?? 0) + 1);
    if (dayEnd === null) continue;
    if (s.blockTime < dayEnd) {
      if (inLast === null || s.blockTime > inLast) inLast = s.blockTime;
    } else if (s.blockTime < dayEnd + WINDOW_S) {
      if (inBurnRange(s.blockTime, born) && typeof s.signature === 'string') winOpen.push(s.signature);
      else win++;
    }
  }
  // The last one returned, as the spec has it; the smallest blockTime when it has none.
  const tail = list.at(-1);
  if (Number.isFinite(tail?.blockTime)) oldest = tail.blockTime;
  const full = reached ?? list.length < limit;
  const top = list.find((s) => typeof s?.signature === 'string') ?? null;
  return {
    pool, mint, dex, t, at,
    n: list.length, ok, full, limit,
    last, oldest,
    prof: [...prof.entries()].sort((a, b) => a[0] - b[0]),
    v: 2,
    pages,
    from: full ? (Number.isFinite(prevT) ? prevT : t) : oldest,
    newest: top?.signature ?? null,
    newestT: Number.isFinite(top?.blockTime) ? top.blockTime : null,
    ...(dayEnd !== null ? { dayEnd, inLast, win, winBurn: 0, winOpen } : {}),
  };
}

// One read of a pool: pages back from the newest signature until the previous read (prev: the pool's
// merged reads, its newest signature; older reads kept no signature, so their newest time is used),
// the pool's first signature, or the page cap.
export async function readPool(call, poolRef, { limit = LIMIT, pageCap = PAGE_CAP, priority, nowS, prev = null, dayEnd = null, born = null }) {
  const at = nowS();
  const until = typeof prev?.newest === 'string' ? prev.newest : null;
  const stopT = until ? null : finiteOr(prev?.newestT, prev?.last);
  const r = await pagedSignatures(call, poolRef.pool, { limit, pageCap, until, priority, stopAt: stopT !== null ? (o) => o <= stopT : null });
  const prevT = prev ? finiteOr(prev.newestT, stopT) : null;
  const s = summarise(poolRef, r.sigs, { limit, at, dayEnd, born, pages: r.pages, reached: r.reached, prevT });
  return until ? { ...s, until: true } : s;
}

const finiteOr = (...xs) => xs.find(Number.isFinite) ?? null;

// The span [from, to] a read covers (unix s), or null. It ends at the read's time, or at its newest
// signature when that is newer: a read whose first page waited in the RPC queue returns signatures
// made after `at`, and the next read starts from the newest of them.
export function spanOf(r) {
  if (!Number.isFinite(r?.at)) return null;
  if (r.v === 2 && r.kind === 'window') return null;
  const from = r.v === 2 && (Number.isFinite(r.from) || r.from === null) ? r.from : r.full ? r.t : r.oldest;
  if (!Number.isFinite(from)) return null;
  const to = Number.isFinite(r.newestT) ? Math.max(r.at, r.newestT) : r.at;
  return [Math.min(from, to), to];
}

// Merges spans that overlap or touch. Sorted.
export function unionSpans(spans) {
  const out = [];
  for (const [a, b] of spans.filter(Boolean).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// Every read of one pool as one view (pure). dayEnd: the end of the token's birth day.
// prof: per-minute counts. A read that chains (v: 2, asked to stop at the newest signature of the reads
// before it, or starting at that signature's time) shares no signature with them, so its counts add to
// theirs; a read that can overlap the others (an older line, or a read made without until) starts a
// chain of its own, and prof keeps the per-minute maximum over the chains. spans: what the reads
// cover. inLast: the newest successful transaction before dayEnd (older reads: their last when it is
// before dayEnd, else the start of their newest minute before it). Window: the reads made since the
// review that saw part of the window (winSeen) give win and winBurn; for a pool without them, the
// minutes of older reads that start in the window count (winBins).
export function mergeReads(list, dayEnd = null) {
  const reads = [...list].sort((a, b) => a.at - b.at);
  const latest = reads.at(-1);
  // Per-minute sums, one map a chain; head: the chain of the read that holds the newest signature.
  const chains = [];
  let head = null;
  let last = null;
  let oldest = null;
  let newest = null;
  let newestT = null;
  let inLast = null;
  let winSeen = false;
  let win = 0;
  let winBurn = 0;
  let winBins = 0;
  let at = null;
  for (const r of reads) {
    if (Number.isFinite(r.at)) at = at === null ? r.at : Math.max(at, r.at);
    if (Number.isFinite(r.last)) last = last === null ? r.last : Math.max(last, r.last);
    if (Number.isFinite(r.oldest)) oldest = oldest === null ? r.oldest : Math.min(oldest, r.oldest);
    const chained = head !== null && r.v === 2 && (r.until === true || (Number.isFinite(r.from) && r.from === newestT));
    const counts = chained ? head : new Map();
    if (!chained) chains.push(counts);
    for (const [m, c] of Array.isArray(r.prof) ? r.prof : []) counts.set(m, (counts.get(m) ?? 0) + c);
    if (typeof r.newest === 'string' && (newestT === null || !(r.newestT < newestT))) {
      newest = r.newest;
      newestT = Number.isFinite(r.newestT) ? r.newestT : newestT;
      head = counts;
    }
    if (dayEnd === null) continue;
    if (r.v === 2 && r.dayEnd === dayEnd) {
      if (Number.isFinite(r.inLast)) inLast = inLast === null ? r.inLast : Math.max(inLast, r.inLast);
      if (r.at > dayEnd) {
        winSeen = true;
        win += (r.win ?? 0) + (Array.isArray(r.winOpen) ? r.winOpen.length : 0);
        winBurn += r.winBurn ?? 0;
      }
    } else {
      let lastIn = Number.isFinite(r.last) && r.last < dayEnd ? r.last : null;
      for (const [m, c] of Array.isArray(r.prof) ? r.prof : []) {
        const s = r.t + 60 * m;
        if (s < dayEnd) lastIn = lastIn === null ? s : Math.max(lastIn, s);
        else if (s < dayEnd + WINDOW_S && c > 0) winBins += c;
      }
      if (lastIn !== null) inLast = inLast === null ? lastIn : Math.max(inLast, lastIn);
    }
  }
  const prof = new Map();
  for (const counts of chains) for (const [m, c] of counts) if (!(prof.get(m) >= c)) prof.set(m, c);
  const t = latest?.t ?? reads[0]?.t;
  const spans = unionSpans(reads.map(spanOf));
  // Whole history known up to the newest read: one span from the pool's creation.
  const full = spans.length === 1 && spans[0][0] <= t && spans[0][1] >= (at ?? -Infinity);
  const view = {
    pool: latest?.pool, mint: latest?.mint, dex: latest?.dex, t,
    at, reads: reads.length,
    n: latest?.n ?? 0, ok: latest?.ok ?? 0, limit: latest?.limit ?? LIMIT,
    full, last, oldest, newest, newestT,
    prof: [...prof.entries()].sort((a, b) => a[0] - b[0]),
    spans,
    ...(dayEnd !== null ? { dayEnd, inLast, winSeen, win: winSeen ? win : winBins, winBurn } : {}),
    merged: true,
  };
  // The reads themselves, to merge again for another day end (not serialised).
  Object.defineProperty(view, 'list', { value: reads, enumerable: false });
  return view;
}

// After a read of all its pools at `at`: settled when the newest successful transaction over all
// pools (last, null when none) is more than 2 h older than the read. A token with no successful
// transaction at all counts from its birth.
export const isSettled = ({ at, last, born }) => at - (last ?? born) > SETTLE_S;

// When a token is next read, and in which class; null when it is not read again.
// state: the latest finished token read {at, settled}, or null. dayEnd: 00:00 UTC after its birth day.
// Stage reads at 20 min, 2 h and 8 h until settled; every token, settled or not, then gets one read
// once the after-midnight window has closed (dayEnd + 1 h), and none after it. newPool: a pool of a
// settled token was created after its last read (read 20 minutes after that read).
export function nextRead({ born, dayEnd, state, nowS, newPool = false }) {
  const close = dayEnd + WINDOW_S;
  if (!state) return { due: born + STAGES[0], cls: 'first' };
  if (state.at >= close) return null;
  if (nowS >= close) return { due: close, cls: 'dayend' };
  let due = close;
  if (!state.settled) {
    const stage = STAGES.find((s) => born + s > state.at);
    if (stage !== undefined) due = Math.min(due, born + stage);
  } else if (newPool) {
    due = Math.min(due, state.at + STAGES[0]);
  }
  return { due, cls: due === close ? 'dayend' : 'rest' };
}

// A day's tokens are all read when every one has had its read after the window closed.
export function readsDone(states, dayEnd) {
  for (const s of states) if (!s || !(s.at >= dayEnd + WINDOW_S)) return false;
  return true;
}
