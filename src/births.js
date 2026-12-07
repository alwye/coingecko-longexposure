// Births: Coingecko new_pools, newest first, 20 pools a page, reaching back 48 h.
// A row per pool: {pool, dex, t, mint, quote, sym, name, img, cgId, vol:{m5,h1,h6,h24}, tx24, fdv, mcap,
// res, price, readAt}. t is the pool's creation in unix seconds; mint is the base token address.
import { isAddress } from './solana.js';
import { DAY_S, dayStart, dayOf, addDays } from './util.js';

export const POLL_PAGES = 40;
export const API_REACH_S = 48 * 3600;

const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);

export function parseNewPools(json, readAt) {
  const tokens = new Map();
  for (const i of Array.isArray(json?.included) ? json.included : []) if (i?.type === 'token' && typeof i.id === 'string') tokens.set(i.id, i.attributes ?? {});
  const rows = [];
  for (const p of Array.isArray(json?.data) ? json.data : []) {
    const a = p?.attributes ?? {};
    const t = Math.floor(Date.parse(a.pool_created_at) / 1000);
    const baseId = p?.relationships?.base_token?.data?.id ?? '';
    const quoteId = p?.relationships?.quote_token?.data?.id ?? '';
    const mint = String(baseId).replace(/^solana_/, '');
    if (!isAddress(a.address) || !Number.isFinite(t) || !isAddress(mint)) continue;
    const tok = tokens.get(baseId) ?? {};
    const v = a.volume_usd ?? {};
    const img = str(tok.image_url);
    rows.push({
      pool: a.address,
      dex: str(p.relationships?.dex?.data?.id),
      t,
      mint,
      quote: String(quoteId).replace(/^solana_/, '') || null,
      sym: str(tok.symbol),
      name: str(tok.name),
      img: img && img !== 'missing.png' ? img : null,
      cgId: str(tok.coingecko_coin_id),
      vol: { m5: num(v.m5), h1: num(v.h1), h6: num(v.h6), h24: num(v.h24) },
      tx24: a.transactions?.h24 ?? null,
      fdv: num(a.fdv_usd),
      mcap: num(a.market_cap_usd),
      res: num(a.reserve_in_usd),
      price: num(a.base_token_price_usd),
      readAt,
    });
  }
  return rows;
}

// Where a backfill starts: the newest stored row, or 00:00 UTC of yesterday when the store is empty;
// never further back than the 48 h the API keeps.
export function backfillFloor(newestStored, nowS) {
  const yesterday = dayStart(addDays(dayOf(nowS), -1));
  const from = Number.isFinite(newestStored) ? newestStored : yesterday;
  return Math.max(from, nowS - API_REACH_S + 60);
}

// Pages of new_pools from startPage (1 unless resuming).
// A poll (stopAtKnown): until a page holds only pools already stored, at most maxPages.
// A backfill (floor): until a whole page is older than floor; rows older than it are not kept; pages
// are read `parallel` at a time.
// A page that fails (after the client's retries), or an answer that is not a page of pools (no data
// array, or rows of which none reads), stops the pull with failed: true; stop() returning true stops
// it before the next page (stopped: true). What counts as read is the contiguous prefix of pages from
// startPage: every pool created from prefixOldest on (prefixNewest and older, when resuming) was on
// those pages, provided each page was served after the one before it (parallel 1; pages asked
// together can be served out of order, and rows born in between then fall between two pages).
// onPrefix(out) is called each time the prefix grows. reachedFloor and reachedKnown are only set when
// the page that ends the pull is in that prefix; empty when the page right after the prefix came back
// with no pools (not part of the prefix: the caller decides whether that is the end of what the API
// keeps).
export async function pullBirths({ cg, store, nowS, maxPages = POLL_PAGES, floor = null, stopAtKnown = floor === null, parallel = 1, startPage = 1, stop = null, onPrefix = null, log = null }) {
  const out = {
    pages: 0, rows: 0, added: 0, capped: false, reachedKnown: false, reachedFloor: false, empty: false, failed: false, stopped: false,
    newest: null, oldest: null, startPage, prefixPage: startPage - 1, prefixOldest: null, prefixNewest: null,
  };
  let next = startPage;
  let done = false;
  const landed = new Map(); // page -> {oldest, newest, end}
  function advance() {
    while (landed.has(out.prefixPage + 1)) {
      const p = landed.get(out.prefixPage + 1);
      landed.delete(out.prefixPage + 1);
      if (p.end === 'empty') {
        out.empty = true;
        break;
      }
      out.prefixPage++;
      if (p.oldest !== null) out.prefixOldest = Math.min(out.prefixOldest ?? p.oldest, p.oldest);
      if (out.prefixPage === startPage) out.prefixNewest = p.newest;
      if (p.end) out[p.end] = true;
      onPrefix?.(out);
      if (p.end) break;
    }
  }
  async function worker() {
    while (!done) {
      if (next >= startPage + maxPages) {
        out.capped = true;
        done = true;
        break;
      }
      if (stop?.()) {
        out.stopped = true;
        done = true;
        break;
      }
      const page = next++;
      let json;
      try {
        json = await cg.newPools(page);
      } catch (e) {
        out.failed = true;
        done = true;
        if (e?.name === 'BudgetError') throw e;
        log?.warn('new_pools page failed', page, e);
        break;
      }
      out.pages++;
      const rows = parseNewPools(json, nowS());
      if (!Array.isArray(json?.data) || (json.data.length > 0 && !rows.length)) {
        out.failed = true;
        done = true;
        log?.warn('new_pools page unreadable', page);
        break;
      }
      if (!rows.length) {
        landed.set(page, { oldest: null, newest: null, end: 'empty' });
        done = true;
        advance();
        break;
      }
      let known = 0;
      let older = 0;
      let pOld = null;
      let pNew = null;
      const keep = [];
      for (const r of rows) {
        pNew = Math.max(pNew ?? r.t, r.t);
        pOld = Math.min(pOld ?? r.t, r.t);
        if (floor !== null && r.t < floor) older++;
        else if (store.hasPool(r.pool)) known++;
        else keep.push(r);
      }
      out.newest = Math.max(out.newest ?? pNew, pNew);
      out.oldest = Math.min(out.oldest ?? pOld, pOld);
      out.rows += rows.length;
      out.added += store.addBirths(keep);
      let end = null;
      if (floor !== null && older === rows.length) end = 'reachedFloor';
      else if (stopAtKnown && known === rows.length) end = 'reachedKnown';
      if (end) done = true;
      landed.set(page, { oldest: pOld, newest: pNew, end });
      advance();
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, worker));
  return out;
}

// Coingecko's pools of one token (top 20, inactive ones included): 1 credit.
export function tokenPools(cg, mint, opts = {}) {
  if (!isAddress(mint)) throw new Error('tokens/pools takes a Solana address');
  return cg.get(`/onchain/networks/solana/tokens/${mint}/pools`, { include_inactive_source: true, page: 1 }, { ...opts, endpoint: 'tokens/pools' });
}

// The creation time of the oldest pool in a tokens/{mint}/pools reply (unix s), null when none.
export function oldestPool(json) {
  let oldest = null;
  for (const p of Array.isArray(json?.data) ? json.data : []) {
    const t = Math.floor(Date.parse(p?.attributes?.pool_created_at) / 1000);
    if (Number.isFinite(t)) oldest = oldest === null ? t : Math.min(oldest, t);
  }
  return oldest;
}

export const birthDayOf = (row) => dayOf(row.t);
export { DAY_S };
