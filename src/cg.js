// Coingecko REST client. The key travels only in the x-cg-pro-api-key header, and never follows a
// redirect. Every HTTP attempt costs a credit, errors and retries included, so attempts are paced,
// counted per endpoint (usage.json in the data folder) and capped per UTC day.
import fs from 'node:fs';
import path from 'node:path';
import { sleep as wait } from './util.js';
import { isAddress } from './solana.js';

const MAX_IN_FLIGHT = 3;
const MIN_GAP_MS = 250;

export class ApiError extends Error {
  constructor(status, endpoint) {
    super(`Coingecko API returned ${status} for ${endpoint}`);
    this.name = 'ApiError';
    this.status = status;
  }
}

// Thrown before the request, so it costs no credit.
export class BudgetError extends Error {
  constructor() {
    super('daily Coingecko call budget used up');
    this.name = 'BudgetError';
  }
}

const retryable = (status) => status === 429 || status >= 500;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

export function createCg({ apiKey, apiBase, dailyCap = 6000, fetch = null, now = Date.now, sleep = wait, usageFile = null } = {}) {
  let inFlight = 0;
  let lastStart = 0;
  const waiters = [];
  const fresh = (day) => ({ day, calls: 0, errors: 0, byEndpoint: {} });
  const usage = { ...fresh(utcDay(now())), lastCallAt: null, lastOkAt: null };

  const roll = () => {
    const day = utcDay(now());
    if (day > usage.day) Object.assign(usage, fresh(day));
  };

  if (usageFile) {
    try {
      const saved = JSON.parse(fs.readFileSync(usageFile, 'utf8'));
      if (saved?.day === usage.day) {
        for (const k of ['calls', 'errors']) if (Number.isFinite(saved[k])) usage[k] = saved[k];
        for (const [ep, n] of Object.entries(saved.byEndpoint ?? {})) if (Number.isFinite(n)) usage.byEndpoint[ep] = n;
      }
      for (const k of ['lastCallAt', 'lastOkAt']) if (Number.isFinite(saved?.[k])) usage[k] = saved[k];
    } catch {
      // Nothing saved yet today.
    }
  }

  function save() {
    if (!usageFile) return false;
    try {
      fs.mkdirSync(path.dirname(usageFile), { recursive: true });
      fs.writeFileSync(`${usageFile}.tmp`, JSON.stringify(usage));
      fs.renameSync(`${usageFile}.tmp`, usageFile);
      return true;
    } catch {
      return false;
    }
  }

  async function acquire() {
    while (inFlight >= MAX_IN_FLIGHT) await new Promise((r) => waiters.push(r));
    inFlight++;
    const startAt = Math.max(now(), lastStart + MIN_GAP_MS);
    lastStart = startAt;
    await sleep(startAt - now());
  }

  function release() {
    inFlight--;
    waiters.shift()?.();
  }

  // retries: extra attempts after a 429, a 5xx or a network error (each one a credit).
  async function get(pathname, params = {}, { retries = 2, endpoint = pathname } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    const url = apiBase + pathname + (qs.size ? `?${qs}` : '');
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt) await sleep(1000 * 2 ** (attempt - 1));
      await acquire();
      roll();
      if (usage.calls >= dailyCap) {
        release();
        throw new BudgetError();
      }
      usage.calls++;
      usage.byEndpoint[endpoint] = (usage.byEndpoint[endpoint] ?? 0) + 1;
      usage.lastCallAt = now();
      try {
        const res = await (fetch ?? globalThis.fetch)(url, {
          headers: { 'x-cg-pro-api-key': apiKey, accept: 'application/json' },
          signal: AbortSignal.timeout(20_000),
          redirect: 'error',
        });
        if (res.ok) {
          const body = await res.json();
          usage.lastOkAt = now();
          return body;
        }
        await res.body?.cancel().catch(() => {});
        usage.errors++;
        lastError = new ApiError(res.status, endpoint);
        if (!retryable(res.status)) throw lastError;
      } catch (e) {
        if (e instanceof ApiError && !retryable(e.status)) throw e;
        if (!(e instanceof ApiError)) usage.errors++;
        lastError = e instanceof ApiError ? e : new Error(`Coingecko ${endpoint}: ${e?.name === 'TimeoutError' ? 'timed out' : 'network error'}`);
      } finally {
        release();
      }
    }
    throw lastError;
  }

  return {
    get,
    // Newest pools first, 20 a page.
    newPools: (page, opts) => get('/onchain/networks/solana/new_pools', { include: 'base_token,dex', page }, { ...opts, endpoint: 'new_pools' }),
    // Up to 50 pools a call.
    poolsMulti: (addresses, opts) => {
      if (!addresses.length || addresses.length > 50 || !addresses.every(isAddress)) throw new Error('pools/multi takes 1 to 50 Solana addresses');
      return get(`/onchain/networks/solana/pools/multi/${addresses.join(',')}`, {}, { ...opts, endpoint: 'pools/multi' });
    },
    usage() {
      roll();
      return { day: usage.day, calls: usage.calls, credits: usage.calls, errors: usage.errors, cap: dailyCap, byEndpoint: { ...usage.byEndpoint }, lastCallAt: usage.lastCallAt, lastOkAt: usage.lastOkAt };
    },
    save,
  };
}
