// Rows to tokens (pure). Group new_pools rows by base mint; the first pool (lowest t) is the birth.
// Left out: rows whose base is SOL, USDC or USDT; mints with a Coingecko coin id (listed coins);
// mints whose first pool is a canonical PumpSwap pool (pump.fun's migration of an older token);
// mints whose first pool is not a launchpad curve and whose signatures reach back before that pool's
// UTC day (older tokens). A mint age newer than the first pool means the read never reached the
// token's birth: such a token waits (pending) until the age is read further back.
import { cleanText, dayOf, dayStart } from './util.js';
import { mintAgeRead } from './solana.js';
import { tokenPools, oldestPool } from './births.js';

// Mint age reads page back at most this many pages of 1000 signatures before asking Coingecko.
export const MINT_PAGE_CAP = 3;

// mintage.json values: null (unreadable: kept); a number (an older single read: the oldest of the
// newest 1000 signatures, so only conclusive when older than the day, or when not newer than the first
// pool); or {t, via} from resolveMintAge: t the mint's creation or a time it existed, via 'signatures'
// or 'pools', with open: true when the read stopped at its page cap (not known yet; before: the oldest
// signature read, to go on from).
// The age of the mint of a token whose first pool was created at firstT.
// First its signatures, paged back (at most pageCap pages; none when 0) until one is older than
// firstT's UTC day (an older token) or the mint's first signature (its creation). A mint too busy for
// that is looked up on Coingecko tokens/{mint}/pools (1 credit, when cg is given): a pool created
// before the day makes it an older token (t: that pool's creation); otherwise its first pool is its
// birth (t: the oldest pool's creation, at most firstT). before: the signature an earlier open read
// stopped at (its age's before), to go on from there; seen: the oldest time that read saw.
// Returns {age: {t, via, open?, before?}, pages}.
export async function resolveMintAge({ call, cg = null, mint, firstT, pageCap = MINT_PAGE_CAP, before = null, seen = null, priority }) {
  const since = dayStart(dayOf(firstT));
  let pages = 0;
  if (pageCap > 0) {
    const r = await mintAgeRead(call, mint, { since, pageCap, before, priority });
    pages = r.pages;
    const t = r.oldest === null ? seen : seen === null ? r.oldest : Math.min(seen, r.oldest);
    if (r.reached) return { age: { t, via: 'signatures' }, pages };
    seen = t;
    before = r.last;
  }
  if (!cg) return { age: { t: seen, via: 'signatures', open: true, ...(before ? { before } : {}) }, pages };
  const created = oldestPool(await tokenPools(cg, mint));
  const older = created !== null && created < since;
  return { age: { t: older ? created : Math.min(firstT, created ?? firstT), via: 'pools' }, pages };
}

// What a mintage.json value says about a token whose first pool was created at firstT:
// 'older', 'born', or 'unknown' (not read far enough back yet).
export function ageVerdict(v, firstT) {
  const since = dayStart(dayOf(firstT));
  if (v === null) return 'born';
  if (typeof v === 'number') return v < since ? 'older' : v > firstT ? 'unknown' : 'born';
  if (v && typeof v === 'object') {
    if (Number.isFinite(v.t) && v.t < since) return 'older';
    // t null: no signature came back at all; kept, as nothing shows it is older (as null).
    return v.open ? 'unknown' : 'born';
  }
  return 'unknown';
}

export const SOL = 'So11111111111111111111111111111111111111112';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
export const QUOTES = new Set([SOL, USDC, USDT]);
export const CURVES = new Set(['pump-fun', 'meteora-dbc', 'raydium-launchlab', 'letsbonk-fun', 'bags-fm', 'moonit', 'moonshot', 'stonkfun']);
export const GROUPS = ['pump', 'launchpad', 'direct'];

export const groupOf = (dex) => (dex === 'pump-fun' ? 'pump' : CURVES.has(dex) ? 'launchpad' : 'direct');
export const isCurve = (dex) => CURVES.has(dex);

const get = (m, k) => (m instanceof Map ? m.get(k) : m?.[k]);

// Birth order: time, then a curve pool before any other, then address (so the result never depends
// on the order rows were read in).
function byBirth(a, b) {
  return a.t - b.t || (isCurve(b.dex) ? 1 : 0) - (isCurve(a.dex) ? 1 : 0) || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0);
}

// rows: new_pools rows (any order, duplicates by pool allowed). canonical: pool -> true/false.
// mintAge: mint -> oldest time the mint is known to exist (unix s: its oldest signature read, or the
// creation of its oldest pool on Coingecko) or null (unreadable). day: keep only tokens born that UTC
// day (null: every day).
// Returns {tokens, skipped, pending}: tokens sorted by birth; pending lists the PumpSwap pools and
// mints whose checks have not been read yet, or whose mint age read stopped short of the first pool
// (ageUnknown). Such tokens are kept meanwhile, with pending set.
export function buildTokens(rows, { canonical = new Map(), mintAge = new Map(), day = null } = {}) {
  const byMint = new Map();
  const seen = new Set();
  const skipped = { quote: 0, listed: 0, migration: 0, older: 0, otherDay: 0 };
  for (const r of rows) {
    if (!r || seen.has(r.pool)) continue;
    seen.add(r.pool);
    if (QUOTES.has(r.mint)) {
      skipped.quote++;
      continue;
    }
    let list = byMint.get(r.mint);
    if (!list) byMint.set(r.mint, (list = []));
    list.push(r);
  }
  const d0 = day === null ? null : dayStart(day);
  const tokens = [];
  const pending = { canonical: new Set(), mintAge: new Set() };
  // The same counts by the UTC day of each left-out mint's first pool.
  const skippedByDay = {};
  const skip = (reason, t) => {
    skipped[reason]++;
    const d = (skippedByDay[dayOf(t)] ??= { listed: 0, migration: 0, older: 0 });
    if (reason in d) d[reason]++;
  };
  for (const [mint, list] of byMint) {
    list.sort(byBirth);
    const first = list[0];
    if (d0 !== null && (first.t < d0 || first.t >= d0 + 86400)) {
      skipped.otherDay++;
      continue;
    }
    if (list.some((r) => r.cgId)) {
      skip('listed', first.t);
      continue;
    }
    let wait = null;
    let ageUnknown = false;
    if (first.dex === 'pumpswap') {
      const c = get(canonical, first.pool);
      if (c === true) {
        skip('migration', first.t);
        continue;
      }
      if (c === undefined) {
        wait = 'canonical';
        pending.canonical.add(first.pool);
      }
    }
    if (!isCurve(first.dex)) {
      const age = get(mintAge, mint);
      const verdict = age === undefined ? null : ageVerdict(age, first.t);
      if (verdict === 'older') {
        skip('older', first.t);
        continue;
      }
      if (age === undefined || verdict === 'unknown') {
        // Read once the PumpSwap check (if any) says the token is not a migration. A read that did not
        // reach the day's start or the mint's creation leaves the age unknown: not born until known.
        if (verdict === 'unknown') ageUnknown = true;
        if (!wait) pending.mintAge.add(mint);
        wait ??= 'mintAge';
      }
    }
    // Only pump.fun to PumpSwap is a graduation: the first canonical PumpSwap pool after the curve in
    // birth order, which includes one created in the same second (58 tokens on 6 Dec 2026).
    let grad = null;
    if (first.dex === 'pump-fun') {
      for (const r of list.slice(1)) {
        if (r.dex !== 'pumpswap') continue;
        const c = get(canonical, r.pool);
        if (c === true) {
          grad = { t: r.t, pool: r.pool };
          break;
        }
        if (c === undefined) pending.canonical.add(r.pool);
      }
    }
    // Coingecko's 24 h volume of the token's pools when each was polled (a tie-break for the sorted sky).
    let cgVol = 0;
    for (const r of list) {
      const v = Number(r.vol24 ?? r.vol?.h24);
      if (Number.isFinite(v) && v > 0) cgVol += v;
    }
    const named = list.find((r) => r.sym) ?? first;
    const pictured = list.find((r) => r.img) ?? first;
    tokens.push({
      mint,
      sym: cleanText(named.sym, 24),
      name: cleanText(named.name, 64),
      img: typeof pictured.img === 'string' ? pictured.img : null,
      born: first.t,
      day: dayOf(first.t),
      venue: first.dex ?? 'unknown',
      group: groupOf(first.dex),
      grad: grad ? grad.t : null,
      gradPool: grad ? grad.pool : null,
      pools: list.map((r) => ({ pool: r.pool, dex: r.dex ?? 'unknown', t: r.t })),
      cgVol,
      pending: wait,
      ...(ageUnknown ? { ageUnknown: true } : {}),
    });
  }
  tokens.sort((a, b) => a.born - b.born || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
  return { tokens, skipped, skippedByDay, pending: { canonical: [...pending.canonical], mintAge: [...pending.mintAge] } };
}
