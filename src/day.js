// The day model (pure): one day's tokens and their reads, as parallel arrays sorted by birth.
// Minutes count from 00:00 UTC of the day, stored as integer tenths of a minute (0 to 14400).
import { GROUPS } from './tokens.js';
import { mergeReads, WINDOW_S } from './reads.js';
import { usableEnds } from './ends.js';
import { DAY_S, dayStart, iso, median, round1 } from './util.js';

export const ATTRIBUTION = 'Powered by Coingecko API';
export const ATTRIBUTION_URL = 'https://www.coingecko.com/en/api/';
export const SURVIVAL_T = [1, 5, 15, 30, 60, 120, 240, 480];
// While a day is in progress (before its midnight) the survival chart stops at this age (minutes).
export const OPEN_AGE_MAX = 60;
export const MIDNIGHT = 14400;
export const BIN_S = 300;
export const BUSIEST = 12;

export const head = (mode) => ({ attribution: ATTRIBUTION, attributionUrl: ATTRIBUTION_URL, mode });

const tenths = (s, d0) => Math.floor((s - d0) / 6);

// FNV-1a, 32 bit, over the string's char codes.
export function fnv1a32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h >>> 0;
}

// A token's fixed place in the sky, 0..1000, area-uniform from a hash of its mint.
export const skyOf = (mint) => Math.round(1000 * Math.sqrt(fnv1a32(String(mint)) / 2 ** 32));

// The sorted sky, 0..1000, area-uniform by rank: fewest transactions at 0, then lower Coingecko
// volume, then mint.
export function orderOf(tx, vol, mints) {
  const n = tx.length;
  const idx = [...tx.keys()].sort((a, b) => tx[a] - tx[b] || (vol[a] ?? 0) - (vol[b] ?? 0) || (mints[a] < mints[b] ? -1 : mints[a] > mints[b] ? 1 : 0));
  const out = new Array(n).fill(0);
  if (n > 1) idx.forEach((i, rank) => { out[i] = Math.round(1000 * Math.sqrt(rank / (n - 1))); });
  return out;
}

const NO_ENDS = new Map();

// What the reads and the trade ends say about one token on its day (d1: the day's end, 00:00 UTC the
// day after). reads: pool -> the pool's reads merged (store.reads), or a single read summary. ends:
// pool -> the pool's ends line (store.ends; ends.js).
// The token's line runs from its birth to its last trade before d1, or to d1 when it traded in the
// window [d1, d1 + 1 h) (past). A pool with a usable ends line gives its last trade (e.last) and
// whether it traded in the window (e.past), each where the line settled it (lastKnown, pastKnown); a
// fee sweep, a fee claim or a liquidity move is not a trade. Otherwise the pool's read gives them: its
// newest successful signature before d1 (inLast) and a successful signature in the window that is not
// the burn (win). Counts and light (tx, act) are the successful signatures before d1 whose minute
// starts at or before the token's end; for a pool without a usable ends line, every one before d1, as
// before. Only measured transactions give light: a span of a pool that no read covers (before the
// oldest signature of a capped read) adds nothing to act, so the trail stays at the floor there.
// capped: some in-day span of a pool is not covered by a read, so tx is a floor: a span from the
// pool's creation up to its newest read, or up to the end its token's ends lines give the line when
// that is later (a last trade after the reads, or a trade in the hour after midnight). readAt: the
// time up to which every pool of the token has been read (a pool not read yet counts from its
// creation): the token is observed up to then. readPools: pools read; endsPools: of them, those with
// a usable line.
// lastTx, pastTx: the same ends by transactions of any kind (the rule before trade ends): the newest
// successful signature before d1 over the read pools (inLast), and a successful signature in the
// window that is not the burn (win). A trade is a transaction: a pool's last trade and a trade in the
// window count too (an older read keeps per-minute counts, so its newest transaction can be up to
// 59 s early, and its minute that starts before d1 can hold a trade after it). When no pool of the
// token has a usable line they equal last and past.
export function tokenFacts(token, reads, d1, ends = NO_ENDS) {
  let read = false;
  let last = null;
  let past = false;
  let lastTx = null;
  let pastTx = false;
  let tx = 0;
  let readAt = Infinity;
  let capped = false;
  let readPools = 0;
  let endsPools = 0;
  // The end the ends lines give the token's line (null: none).
  let lineEnd = null;
  const bins = new Map();
  const pools = [];
  const seen = [];
  // Bins that start before midnight only: the photograph is the day.
  const lastBin = Math.ceil((d1 - token.born) / BIN_S) - 1;
  for (const p of token.pools) {
    const raw = reads.get(p.pool);
    if (!raw) {
      readAt = Math.min(readAt, p.t);
      pools.push({ pool: p.pool, dex: p.dex, t: p.t, last: null, full: null, read: false });
      continue;
    }
    const r = viewOf(raw, d1);
    read = true;
    readAt = Math.min(readAt, r.at);
    readPools++;
    const e = ends.get(p.pool);
    // A line made for another mint (ataOf depends on it) says nothing about this token.
    const use = usableEnds(e) && (e.mint == null || e.mint === token.mint);
    if (use) endsPools++;
    const readLast = Number.isFinite(r.inLast) ? r.inLast : null;
    const readPast = r.win > 0;
    const poolLast = use && e.lastKnown ? (Number.isFinite(e.last) && e.last < d1 ? e.last : null) : readLast;
    const poolPast = use && e.pastKnown ? e.past === true : readPast;
    if (poolLast !== null && (last === null || poolLast > last)) last = poolLast;
    if (poolPast) past = true;
    if (use && e.pastKnown && e.past === true) lineEnd = d1;
    else if (use && e.lastKnown && poolLast !== null && (lineEnd === null || poolLast > lineEnd)) lineEnd = poolLast;
    // A trade is a transaction: the newest transaction is no older than the last trade.
    const txLast = poolLast !== null && (readLast === null || poolLast > readLast) ? poolLast : readLast;
    if (txLast !== null && (lastTx === null || txLast > lastTx)) lastTx = txLast;
    if (readPast || poolPast) pastTx = true;
    seen.push({ r, p, use, row: pools.length });
    pools.push({ pool: p.pool, dex: p.dex, t: p.t, last: poolLast, full: true, read: true });
  }
  // The token's end: d1 when it traded in the window, else its last trade (its birth when none).
  const end = past ? d1 : (last ?? token.born);
  for (const { r, p, use, row } of seen) {
    // In-day spans no read covers, from the pool's creation up to its newest read, or up to the end
    // the ends lines give the line when that is later: left unlit, and the count is a floor.
    const unknown = uncovered(Math.min(p.t, minuteBase(r, p)), Math.min(d1, Math.max(r.at, lineEnd ?? -Infinity)), r.spans);
    if (unknown.length) {
      capped = true;
      pools[row].full = false;
    }
    const b0 = minuteBase(r, p);
    for (const [m, n] of r.prof) {
      const s = b0 + 60 * m;
      if (s >= d1 || !(n > 0) || (use && s > end)) continue;
      tx += n;
      const bin = Math.max(0, Math.floor((s - token.born) / BIN_S));
      if (bin <= lastBin) bins.set(bin, (bins.get(bin) ?? 0) + n);
    }
  }
  const act = [...bins.entries()].sort((a, b) => a[0] - b[0]).flat();
  return { read, last, past: read && past, lastTx, pastTx: read && pastTx, tx, readAt: read ? readAt : null, act, capped: read && capped, pools, readPools, endsPools };
}

// The time a pool's profile minutes count from.
const minuteBase = (r, p) => (Number.isFinite(r.t) ? r.t : p.t);

// A pool's reads as one view for the day ending at d1.
function viewOf(raw, d1) {
  if (raw.merged && raw.dayEnd === d1) return raw;
  return mergeReads(raw.merged ? (raw.list ?? [raw]) : [raw], d1);
}

// The parts of [a, b) outside the spans.
function uncovered(a, b, spans) {
  const out = [];
  let x = a;
  for (const [s0, s1] of spans ?? []) {
    if (s1 <= x) continue;
    if (s0 >= b) break;
    if (s0 > x) out.push([x, Math.min(s0, b)]);
    x = Math.max(x, s1);
    if (x >= b) break;
  }
  if (x < b) out.push([x, b]);
  return out.filter(([u0, u1]) => u1 > u0);
}

function groupStats() {
  return { born: 0, read: 0, lives: [], quiet10: 0, quiet60: 0, pastMidnight: 0, graduated: 0, livesTx: [], afterTrade: 0, pastTx: 0 };
}

// The median of lives in seconds, in minutes (one decimal); null when there is none.
function medianMin(lives) {
  const v = median(lives);
  return v === null ? null : round1(v / 60);
}

function survivalRow() {
  return { observed: SURVIVAL_T.map(() => 0), trading: SURVIVAL_T.map(() => 0), share: [] };
}

// tokens: from buildTokens (any order; other days are left out). reads: pool -> the pool's reads
// merged (or one read). volume: pool -> volume row. ends: pool -> the pool's trade ends line
// (store.ends). leftOut: buildTokens' skipped counts, shown as they are. tokenReads: mint -> the latest
// finished token read {at, settled} (for survival on a day in progress). Returns {model, names,
// details}: day.json, names.json and tokens.json.
// The day is the photograph: a token's line runs from its birth to its last trade before midnight, or
// to midnight when it traded in the hour after it (past, stats.pastMidnight; stats.pastWindowMin), and
// its counts and light are its pools' transactions from birth to that end (tokenFacts). A pool without
// a usable ends line counts its newest transaction as its last trade. stats.ends: {pools: read pools
// with a usable ends line, readPools: read pools}.
// stats.afterTrade, once some read pool has a usable ends line: the day counted by transactions of any
// kind, as before trade ends (fee sweeps, fee claims and bot probes come after a token's last trade).
// Over the read tokens: tokens, those with a transaction before midnight after their line's end;
// medianMinTx, the median life to the last transaction before midnight, or to midnight with a
// transaction in the hour after it (as medianMin); pastTx, those with a transaction in the hour after
// midnight that is not the burn (as pastMidnight); byGroup, the same by group. A trade is a
// transaction, so pastTx counts every token of pastMidnight. A pool without a usable line gives the
// same end both ways.
export function buildDay({ day, tokens, reads, volume = new Map(), ends = new Map(), nowS, complete = false, mode = 'live', leftOut = null, tokenReads = null }) {
  const d0 = dayStart(day);
  if (!Number.isFinite(d0)) throw new Error(`bad day: ${day}`);
  const d1 = d0 + DAY_S;
  // The day is in progress until its midnight (a day with no time given counts as in progress).
  const inProgress = !complete && !(nowS >= d1);
  const list = tokens.filter((t) => t.born >= d0 && t.born < d1).sort((a, b) => a.born - b.born || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));

  const venueCount = new Map();
  for (const t of list) venueCount.set(t.venue, (venueCount.get(t.venue) ?? 0) + 1);
  const venues = [...venueCount.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([v]) => v);
  const venueIndex = new Map(venues.map((v, i) => [v, i]));

  const m = { born: [], end: [], past: [], group: [], venue: [], grad: [], tx: [], act: [], sky: [], order: [], capped: [] };
  const names = { mint: [], sym: [], name: [] };
  const details = { born: [], last: [], readAt: [], grad: [], img: [], vol: [], pools: [] };
  const all = groupStats();
  const by = Object.fromEntries(GROUPS.map((g) => [g, groupStats()]));
  const survival = { all: survivalRow(), ...Object.fromEntries(GROUPS.map((g) => [g, survivalRow()])) };
  let cappedTokens = 0;
  let pumpfun = 0;
  let readPools = 0;
  let endsPools = 0;
  const vol = { pools: 0, firstDay: 0, usd: 0, byVenue: {} };

  list.forEach((t) => {
    const f = tokenFacts(t, reads, d1, ends);
    readPools += f.readPools;
    endsPools += f.endsPools;
    const bornT = tenths(t.born, d0);
    const past = f.past ? 1 : 0;
    // A token that traded in the hour after midnight runs to midnight; otherwise to its last trade of
    // the day.
    const end = !f.read ? -1 : past ? MIDNIGHT : Math.min(MIDNIGHT, Math.max(bornT, tenths(f.last ?? t.born, d0)));
    const g = GROUPS.indexOf(t.group);
    m.born.push(bornT);
    m.end.push(end);
    m.past.push(past);
    m.group.push(g);
    m.venue.push(venueIndex.get(t.venue));
    m.grad.push(Number.isFinite(t.grad) ? Math.min(MIDNIGHT, Math.max(bornT, tenths(t.grad, d0))) : -1);
    m.tx.push(f.tx);
    m.act.push(f.act);
    m.capped.push(f.capped ? 1 : 0);
    names.mint.push(t.mint);
    names.sym.push(t.sym ?? '');
    names.name.push(t.name ?? '');
    if (f.capped) cappedTokens++;
    if (t.venue === 'pump-fun') pumpfun++;

    // First-day volume over the token's pools.
    let usd = null;
    const poolRows = f.pools.map((p) => {
      const v = volume.get(p.pool);
      const first = v && v.firstDay && Number.isFinite(v.usd) ? v.usd : null;
      vol.pools++;
      if (first !== null) {
        vol.firstDay++;
        usd = (usd ?? 0) + first;
      }
      return [p.pool, p.dex, p.t, p.last, p.read ? (p.full ? 1 : 0) : -1, first];
    });
    if (usd !== null) {
      vol.usd += usd;
      const v = (vol.byVenue[t.venue] ??= { usd: 0, tokens: 0 });
      v.usd += usd;
      v.tokens++;
    }
    details.born.push(t.born);
    details.last.push(f.last);
    details.readAt.push(f.readAt);
    details.grad.push(Number.isFinite(t.grad) ? t.grad : null);
    details.img.push(t.img ?? null);
    details.vol.push(usd);
    details.pools.push(poolRows);

    // Life: birth to the trail's end (midnight for a token past it). A token past midnight did not go
    // quiet within the day.
    const life = (past ? d1 : (f.last ?? t.born)) - t.born;
    // The same by transactions of any kind, and whether one came before midnight after the line's end
    // (never for a token past midnight: its line runs to midnight).
    const lifeTx = (f.pastTx ? d1 : (f.lastTx ?? t.born)) - t.born;
    const afterTrade = f.lastTx !== null && f.lastTx - t.born > life;
    for (const s of [all, by[t.group]]) {
      s.born++;
      // Moved to PumpSwap before midnight.
      if (Number.isFinite(t.grad) && t.grad < d1) s.graduated++;
      if (!f.read) continue;
      s.read++;
      s.lives.push(life);
      if (!past && life <= 600) s.quiet10++;
      if (!past && life <= 3600) s.quiet60++;
      if (past) s.pastMidnight++;
      s.livesTx.push(lifeTx);
      if (afterTrade) s.afterTrade++;
      if (f.pastTx) s.pastTx++;
    }
    if (f.read) {
      // Still trading at age a: a trade at or after birth + a (one in the hour after midnight counts).
      // Observed at age a: birth + a at or before midnight. On a day not complete, also at or before
      // the time all its pools were read, or, once settled, at any age that day; and while the day is
      // in progress (before its midnight), only up to 1 h (OPEN_AGE_MAX): the later ages are not yet
      // seen for most of its tokens. After midnight a day stays not complete while its last reads and
      // trade ends come in (up to 12 h), and every age is shown then.
      const settled = !complete && tokenReads?.get(t.mint)?.settled === true;
      SURVIVAL_T.forEach((min, i) => {
        const at = t.born + min * 60;
        if (at > d1) return;
        if (inProgress && min > OPEN_AGE_MAX) return;
        if (!complete && at > f.readAt && !settled) return;
        for (const row of [survival.all, survival[t.group]]) {
          row.observed[i]++;
          if (past || (f.last !== null && f.last >= at)) row.trading[i]++;
        }
      });
    }
  });

  m.sky = names.mint.map(skyOf);
  m.order = orderOf(m.tx, list.map((t) => t.cgVol ?? 0), names.mint);

  for (const row of Object.values(survival)) row.share = row.observed.map((o, i) => (o ? Math.round((row.trading[i] / o) * 10000) / 10000 : null));
  const byTx = (s) => ({ tokens: s.afterTrade, medianMinTx: medianMin(s.livesTx), pastTx: s.pastTx });
  // The busiest by transactions before midnight; capped: the count is a floor.
  const busiest = m.tx.map((tx, index) => ({ index, tx })).filter((x) => x.tx > 0).sort((a, b) => b.tx - a.tx || a.index - b.index).slice(0, BUSIEST)
    .map(({ index, tx }) => ({ index, sym: names.sym[index], tx, end: m.end[index], past: m.past[index], capped: m.capped[index] }));

  const stats = {
    born: list.length,
    read: all.read,
    pumpfun,
    graduated: all.graduated,
    pastMidnight: all.pastMidnight,
    pastWindowMin: WINDOW_S / 60,
    quiet10: all.quiet10,
    quiet60: all.quiet60,
    medianMin: medianMin(all.lives),
    capped: cappedTokens,
    ends: { pools: endsPools, readPools },
    ...(endsPools > 0 ? { afterTrade: { ...byTx(all), byGroup: Object.fromEntries(GROUPS.map((g) => [g, byTx(by[g])])) } } : {}),
    byGroup: Object.fromEntries(GROUPS.map((g) => {
      const s = by[g];
      const out = { born: s.born, read: s.read, medianMin: medianMin(s.lives), quiet60: s.quiet60, pastMidnight: s.pastMidnight };
      if (g === 'pump') out.graduated = s.graduated;
      return [g, out];
    })),
    survival: { t: SURVIVAL_T, ...survival },
    busiest,
    volume: { ...vol, usd: Math.round(vol.usd), byVenue: Object.fromEntries(Object.entries(vol.byVenue).map(([k, v]) => [k, { usd: Math.round(v.usd), tokens: v.tokens }])) },
    ...(leftOut ? { leftOut: { listed: leftOut.listed ?? 0, migration: leftOut.migration ?? 0, older: leftOut.older ?? 0, ...(leftOut.unresolved > 0 ? { unresolved: leftOut.unresolved } : {}) } } : {}),
  };

  const asOf = iso(nowS);
  const model = { ...head(mode), day, complete: !!complete, asOf, groups: GROUPS, venues, stats, n: list.length, ...m };
  return {
    model,
    names: { ...head(mode), day, asOf, ...names },
    details: { ...head(mode), day, asOf, ...details },
  };
}

// The token payload for /api/token/:mint from a day's three files.
export function tokenPayload({ model, names, details, index }) {
  const pools = (details.pools[index] ?? []).map(([address, dex, t, last, full, usd]) => ({
    address, dex, createdAt: iso(t), lastTx: iso(last), full: full === -1 ? null : full === 1, firstDayVolumeUsd: usd ?? null,
  }));
  // The GeckoTerminal page of the pool that traded last, else the first pool.
  const busiest = [...(details.pools[index] ?? [])].sort((a, b) => (b[3] ?? 0) - (a[3] ?? 0))[0];
  const mint = names.mint[index];
  return {
    day: model.day,
    index,
    mint,
    sym: names.sym[index],
    name: names.name[index],
    img: details.img[index] ?? null,
    group: model.groups[model.group[index]],
    venue: model.venues[model.venue[index]],
    born: iso(details.born[index]),
    lastTx: iso(details.last[index]),
    readAt: iso(details.readAt?.[index]),
    pastMidnight: model.past[index] === 1,
    graduatedAt: iso(details.grad[index]),
    tx: model.tx[index],
    // The count is a floor (shown with "+"): a read of one of its pools stopped early. null: a model
    // from before the capped array.
    capped: Array.isArray(model.capped) ? model.capped[index] === 1 || model.capped[index] === true : null,
    firstDayVolumeUsd: details.vol[index] ?? null,
    pools,
    links: {
      geckoterminal: busiest ? `https://www.geckoterminal.com/solana/pools/${busiest[0]}` : null,
      solscan: `https://solscan.io/token/${mint}`,
    },
  };
}
