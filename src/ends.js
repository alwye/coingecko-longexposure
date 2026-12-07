// Trade ends: a pool's last trade before its day ends (00:00 UTC the day after) and whether it
// traded in the hour after (the window [d1, d1 + WINDOW_S)). Fee sweeps, fee claims, liquidity moves,
// migrations and the 24 h burn are not trades.
//
// pump.fun curves: the curve's token account (the curve's associated token account for the mint) is
// touched by trades only (and by the create and migrate transactions), so its signatures are the
// trades: one call. Other pools: the pool's newest signatures, each checked with getTransaction by
// its "Program log: Instruction:" lines, newest first, until a trade (at most `checks` a question).
//
// A line: {pool, mint, dex, via: 'vault'|'tail', at, anchorSlot, n, nDay, full, last, lastKnown,
// past, pastKnown}. Vault lines add prog ('t22' or 'spl'). Tail lines add checked: one
// [blockTime, 'T'|'N'|'?', names] for each transaction looked at, newest first: 'T' a trade, 'N' not
// a trade, '?' a transaction the node did not return; names: its instruction names joined by '+'.
// last: blockTime of the newest trade before d1 (null: none on this pool that day); lastKnown false:
// not found within the page or the checks (the pool keeps its read's last transaction). past: a
// trade in the window; pastKnown false: not settled within the page or the checks. full: the page is
// the address's whole history before the anchor: shorter than its limit and, when the pool's creation
// time t is given, reaching back to it (START_SLACK_S): a node that no longer serves older history
// returns a short page without an error (publicnode, 7 Dec 2026: signatures older than about 37 h
// were dropped, and the cut moves with time). A vault line with empty: true (no successful signature
// under either token program) says nothing.
import { b58decode, findProgramAddress, signaturesFor } from './solana.js';
import { WINDOW_S } from './reads.js';

export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const VAULT_LIMIT = 1000;
export const TAIL_LIMIT = 200;
export const TAIL_CHECKS = 8;
// A whole history's oldest signature is at most this long after the pool's creation time (6 Dec 2026:
// at most 37 s, on every venue).
export const START_SLACK_S = 120;

// The oldest blockTime of a page (Infinity when none).
const oldestOf = (list) => list.reduce((m, s) => (Number.isFinite(s?.blockTime) ? Math.min(m, s.blockTime) : m), Infinity);

// The page is the whole history before the anchor: shorter than its limit and back to the creation.
const reachesStart = (list, limit, t) => list.length < limit && (!Number.isFinite(t) || oldestOf(list) <= t + START_SLACK_S);

// The associated token account of owner for mint under a token program.
export const ataOf = (owner, mint, program) => findProgramAddress([b58decode(owner), b58decode(program), b58decode(mint)], ATA_PROGRAM).address;

// Instruction names from a getTransaction reply (json encoding), in order, without repeats.
export function instructionNames(tx) {
  const out = [];
  for (const l of tx?.meta?.logMessages ?? []) {
    const m = /^Program log: Instruction: (\w+)/.exec(l);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

const TRADE = /Buy|Sell|Swap|Route/;
const NOT_TRADE = /Fee|Claim|Collect|Sweep/;

// true: the transaction buys, sells or swaps; false: none of its instructions does (a fee sweep or
// claim, a liquidity move, a migration, the burn); null: no transaction to look at. A transaction
// with no instruction names (Raydium's AMM v4 logs none) counts as a trade, as every transaction did
// before.
export function isTrade(tx, dex = null) {
  if (!tx) return null;
  if (dex === 'raydium') return true;
  const names = instructionNames(tx);
  if (!names.length) return true;
  return names.some((n) => TRADE.test(n) && !NOT_TRADE.test(n));
}

// The first signature of the first block at or after t: `before` it, a signature list holds only
// transactions of earlier blocks. Finds the slot from block times (about 0.4 s a slot).
export async function anchorAt(call, t, { priority } = {}) {
  const known = [];
  const timeOf = async (slot) => {
    for (let k = 0; k < 30; k++) {
      let r;
      try {
        r = await call('getBlockTime', [slot + k], { priority });
      } catch {
        r = null; // a skipped slot
      }
      if (Number.isFinite(r)) {
        known.push([slot + k, r]);
        known.sort((a, b) => a[0] - b[0]);
        return [slot + k, r];
      }
    }
    throw new Error(`anchor: no block time near slot ${slot}`);
  };
  const guess = (x) => {
    let lo = null;
    let hi = null;
    for (const p of known) {
      if (p[1] <= x) lo = p;
      if (p[1] >= x && !hi) hi = p;
    }
    if (lo && hi && hi[1] > lo[1]) return Math.round(lo[0] + ((x - lo[1]) * (hi[0] - lo[0])) / (hi[1] - lo[1]));
    const p = lo ?? hi;
    return Math.round(p[0] + (x - p[1]) / 0.4);
  };
  await timeOf((await call('getSlot', [{ commitment: 'finalized' }], { priority })) - 100);
  let slot;
  let st;
  [slot, st] = await timeOf(guess(t));
  for (let i = 0; i < 10 && !(st >= t && st - t <= 20); i++) [slot, st] = await timeOf(guess(t + 5));
  for (let i = 0; i < 400 && st < t; i++) [slot, st] = await timeOf(slot + 1);
  // Back while the block before is still at or after t: the first block at t.
  for (let i = 0; i < 60; i++) {
    let r;
    try {
      r = await call('getBlockTime', [slot - 1], { priority });
    } catch {
      break;
    }
    if (!Number.isFinite(r) || r < t) break;
    slot -= 1;
    st = r;
  }
  const blk = await call('getBlock', [slot, { transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 1, commitment: 'finalized' }], { priority });
  const sig = blk?.signatures?.[0];
  if (typeof sig !== 'string') throw new Error(`anchor: no signatures in block ${slot}`);
  return { slot, time: st, sig };
}

const getTx = (call, signature, priority) => call('getTransaction', [signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }], { priority });

// One pool's ends for the day ending at d1. t: the pool's creation time (unix s; checks that a short
// page reached it). anchor: anchorAt(call, d1 + WINDOW_S). at: the time of the read (unix s). Throws
// when a call fails; the caller reads the pool again later.
export async function tradeEnds(call, { pool, mint, dex, t = null }, { d1, anchor, at, priority, checks = TAIL_CHECKS }) {
  const w1 = d1 + WINDOW_S;
  const head = { pool, mint, dex: dex ?? null, at, anchorSlot: anchor.slot };
  if (dex === 'pump-fun') {
    for (const program of [TOKEN_2022, TOKEN_PROGRAM]) {
      const list = await signaturesFor(call, ataOf(pool, mint, program), { limit: VAULT_LIMIT, before: anchor.sig, priority });
      // The account under the mint's own program always holds the successful create; the other
      // program's address can only collect failed transactions (bots using the wrong program).
      if (!list.some((s) => s.err == null)) continue;
      const ok = list.filter((s) => s.err == null && Number.isFinite(s.blockTime) && s.blockTime < w1);
      const inDay = ok.filter((s) => s.blockTime < d1);
      const full = reachesStart(list, VAULT_LIMIT, t);
      const past = ok.length > inDay.length;
      return {
        ...head, via: 'vault', prog: program === TOKEN_2022 ? 't22' : 'spl',
        n: ok.length, nDay: inDay.length, full,
        last: inDay.length ? inDay[0].blockTime : null, lastKnown: inDay.length > 0 || full,
        // The window is whole when the page reaches back into the day.
        past, pastKnown: past || full || oldestOf(list) < d1,
      };
    }
    return { ...head, via: 'vault', empty: true };
  }
  const list = await signaturesFor(call, pool, { limit: TAIL_LIMIT, before: anchor.sig, priority });
  const ok = list.filter((s) => s.err == null && Number.isFinite(s.blockTime) && s.blockTime < w1);
  const win = ok.filter((s) => s.blockTime >= d1);
  const inDay = ok.filter((s) => s.blockTime < d1);
  const full = reachesStart(list, TAIL_LIMIT, t);
  const checked = [];
  // The newest trade among sigs; none found is known only when sigs is the whole stretch (whole).
  const firstTrade = async (sigs, whole) => {
    for (let i = 0; i < sigs.length; i++) {
      if (i >= checks) return { known: false, t: null };
      const tx = await getTx(call, sigs[i].signature, priority);
      const trade = isTrade(tx, dex);
      checked.push([sigs[i].blockTime, trade === null ? '?' : trade ? 'T' : 'N', instructionNames(tx).join('+').slice(0, 120)]);
      if (trade === null) return { known: false, t: null };
      if (trade) return { known: true, t: sigs[i].blockTime };
    }
    return { known: whole, t: null };
  };
  // The window is whole when the page reaches back into the day; the day, when the page is the
  // pool's whole history.
  const winWhole = full || oldestOf(list) < d1;
  const pw = win.length ? await firstTrade(win, winWhole) : { known: winWhole, t: null };
  const pd = inDay.length ? await firstTrade(inDay, full) : { known: full, t: null };
  return {
    ...head, via: 'tail', n: ok.length, nDay: inDay.length, full,
    last: pd.t, lastKnown: pd.known, past: pw.t !== null, pastKnown: pw.known, checked,
  };
}

// A line the model can use: read, not empty, no error. A curve line with no successful signature
// read the wrong account (or a page the node had cut) and says nothing.
export const usableEnds = (e) => !!e && typeof e.pool === 'string' && !e.error && !e.empty && e.via !== undefined && !(e.via === 'vault' && e.n === 0);
