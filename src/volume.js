// First-day volume: every pool is read once on Coingecko pools/multi (50 a call) when it is 24 h old,
// and volume_usd.h24 then is its first day's volume. A read later than LATE_S after the 24 h mark
// misses the pool's first minutes: it is kept as "volume in the 24 h before it was read", not as
// first-day volume.
// A line in volume/<birth day>.jsonl: {pool, mint, at, ageMin, usd, tx: {buys, sells, buyers, sellers}, firstDay}.
export const AGE_S = 86400;
export const LATE_S = 20 * 60;
export const BATCH = 50;

const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// pools/multi body -> Map pool -> {usd, tx}.
export function parsePoolsMulti(json) {
  const out = new Map();
  for (const p of Array.isArray(json?.data) ? json.data : []) {
    const a = p?.attributes ?? {};
    if (typeof a.address !== 'string') continue;
    const tx = a.transactions?.h24 ?? {};
    out.set(a.address, {
      usd: num(a.volume_usd?.h24),
      tx: { buys: num(tx.buys), sells: num(tx.sells), buyers: num(tx.buyers), sellers: num(tx.sellers) },
    });
  }
  return out;
}

// The pools due a volume read: 24 h old, not read yet. pools: [{pool, mint, t, day}].
export const dueForVolume = (pools, done, nowS) => pools.filter((p) => nowS - p.t >= AGE_S && !done.has(p.pool));

export function volumeRow({ pool, mint, t }, read, at) {
  const ageMin = Math.round((at - t) / 60);
  return { pool, mint, at, ageMin, usd: read?.usd ?? null, tx: read?.tx ?? null, firstDay: at - t <= AGE_S + LATE_S };
}
