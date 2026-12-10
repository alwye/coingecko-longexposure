// Solana helpers: base58, PDAs, the PumpSwap pool account, and JSON-RPC over paced lanes.
import crypto from 'node:crypto';
import { redact, secretsFor } from './log.js';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const INDEX = new Map([...ALPHABET].map((c, i) => [c, BigInt(i)]));

export function b58decode(s) {
  let n = 0n;
  for (const c of s) {
    const v = INDEX.get(c);
    if (v === undefined) throw new Error('bad base58');
    n = n * 58n + v;
  }
  const bytes = [];
  while (n > 0n) { bytes.push(Number(n & 0xffn)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; bytes.push(0); }
  return Buffer.from(bytes.reverse());
}

export function b58encode(buf) {
  let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0'));
  let out = '';
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; out = '1' + out; }
  return out;
}

export const isAddress = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && b58decode(s).length === 32;

// ed25519: is this 32-byte string a point on the curve? Wallets are; PDAs are not.
const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;
const mod = (a) => ((a % P) + P) % P;
function pow(b, e) {
  let r = 1n; b = mod(b);
  while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; }
  return r;
}
export function isOnCurve(bytes) {
  const b = Buffer.from(bytes);
  if (b.length !== 32) return false;
  const sign = b[31] >> 7;
  const yb = Buffer.from(b); yb[31] &= 0x7f;
  const y = BigInt('0x' + Buffer.from(yb).reverse().toString('hex'));
  if (y >= P) return false;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  let x = mod(u * v3 * pow(u * v3 * v3 * v, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 === u) { /* root found */ }
  else if (vx2 === mod(-u)) x = mod(x * SQRT_M1);
  else return false;
  if (x === 0n && sign === 1) return false;
  return true;
}

export function findProgramAddress(seeds, programId) {
  const program = b58decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256');
    for (const s of seeds) h.update(s);
    h.update(Buffer.from([bump])).update(program).update('ProgramDerivedAddress');
    const out = h.digest();
    if (!isOnCurve(out)) return { address: b58encode(out), bump };
  }
  throw new Error('no PDA');
}

export const PUMP_AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const WSOL = 'So11111111111111111111111111111111111111112';
const POOL_DISC = Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]);
export const POOL_HEAD_BYTES = 211;

export const poolAuthority = (mint) => findProgramAddress([Buffer.from('pool-authority'), b58decode(mint)], PUMP).address;

const key = (b, o) => b58encode(b.subarray(o, o + 32));

// The first 211 bytes of a PumpSwap Pool account. A pool made by pump.fun's migration has the pump
// program's pool-authority address for its mint as creator: canonical.
export function decodePool(b) {
  if (!b || b.length < POOL_HEAD_BYTES || !b.subarray(0, 8).equals(POOL_DISC)) throw new Error('not a PumpSwap pool');
  const creator = key(b, 11);
  const baseMint = key(b, 43);
  return { index: b.readUInt16LE(9), creator, baseMint, quoteMint: key(b, 75), canonical: creator === poolAuthority(baseMint) };
}

const TIMEOUT_MS = 20_000;
const PAUSE_429_MS = 3_000;
const PAUSE_ERROR_MS = 1_000;
// A 403 with no JSON-RPC error in it is a block page, not a refusal of the call (publicnode, 10 Dec
// 2026: Cloudflare's "Sorry, you have been blocked" for every call). The lane waits this long before
// its next call, so a blocked lane sends a few calls a minute and goes on by itself once it is let in.
const PAUSE_BLOCKED_MS = 60_000;
const MAX_TRIES = 4;

// fetch refuses a URL with a user or password in it: they go in an Authorization header instead.
function endpoint(url) {
  try {
    const u = new URL(url);
    const host = u.host;
    if (!u.username && !u.password) return { href: url, auth: null, host };
    const auth = `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`;
    u.username = '';
    u.password = '';
    return { href: u.href, auth, host };
  } catch {
    return { href: url, auth: null, host: 'invalid' };
  }
}

const rpcError = (message, extra) => Object.assign(new Error(message), extra);
const looksLimited = (e) => e.code === 429 || e.code === -32429 || /rate.?limit|too many requests/i.test(e.message ?? '');

// JSON-RPC over lanes, one lane per URL, each paced at its own rate (requests a second) with a few
// calls in flight. One shared queue, lowest priority number first, then first come. On HTTP 429 the
// lane pauses 3 s and the call goes back in the queue to be tried again later, at most 4 tries in
// all; 5xx and network errors are tried again the same way, and a block page (PAUSE_BLOCKED_MS)
// after a longer pause. JSON-RPC errors are not.
export function createRpcPool({ urls, rates, fetch = null, now = Date.now, timeoutMs = TIMEOUT_MS, maxTries = MAX_TRIES, pause429Ms = PAUSE_429_MS, pauseBlockedMs = PAUSE_BLOCKED_MS } = {}) {
  if (!Array.isArray(urls) || !urls.length) throw new Error('no Solana RPC URL');
  const hidden = secretsFor({ rpcUrls: urls });
  const clean = (s) => redact(String(s), hidden);
  let id = 0;
  let seq = 0;
  const queue = [];
  const lanes = urls.map((url, i) => {
    const rate = Number(rates?.[i] ?? rates?.at?.(-1) ?? 1) || 1;
    const { href, auth, host } = endpoint(url);
    return {
      host, href, rate, headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      gapMs: 1000 / rate, maxInFlight: Math.max(1, Math.ceil(rate)), active: 0, nextStart: 0, pausedUntil: 0,
      requests: 0, ok: 0, http429: 0, blocked: 0, errors: 0, lastError: null, lastErrorAt: null,
    };
  });
  let timer = null;
  let timerAt = Infinity;
  let closed = false;

  function enqueue(job) {
    // Binary insert by (priority, seq).
    let lo = 0;
    let hi = queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const q = queue[mid];
      if (q.priority < job.priority || (q.priority === job.priority && q.seq < job.seq)) lo = mid + 1;
      else hi = mid;
    }
    queue.splice(lo, 0, job);
  }

  function arm(ms) {
    const at = now() + ms;
    if (timer && timerAt <= at) return;
    if (timer) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => {
      timer = null;
      timerAt = Infinity;
      pump();
    }, Math.max(0, ms));
  }

  function pump() {
    if (closed) return;
    const t = now();
    let wake = Infinity;
    for (const L of lanes) {
      while (queue.length && L.active < L.maxInFlight) {
        const ready = Math.max(L.pausedUntil, L.nextStart);
        if (ready > t) {
          wake = Math.min(wake, ready);
          break;
        }
        L.nextStart = t + L.gapMs;
        start(L, queue.shift());
      }
    }
    if (queue.length && wake < Infinity) arm(wake - t);
  }

  async function send(L, method, params) {
    L.requests++;
    let res;
    try {
      res = await (fetch ?? globalThis.fetch)(L.href, {
        method: 'POST', headers: L.headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const why = e?.name === 'TimeoutError' ? 'timed out' : e?.cause?.code || e?.message || 'network error';
      throw rpcError(`rpc ${method}: ${clean(why)}`, { retry: true });
    }
    if (res.status === 429) {
      await res.body?.cancel().catch(() => {});
      throw rpcError(`rpc ${method} HTTP 429`, { limited: true, retry: true });
    }
    if (!res.ok) {
      // Some providers explain a refusal in a JSON-RPC error body (publicnode: "A maximum of 10
      // accounts is allowed").
      let detail = '';
      try {
        detail = String(JSON.parse((await res.text()).slice(0, 2000))?.error?.message ?? '').slice(0, 200);
      } catch {
        detail = '';
      }
      if (res.status === 403 && !detail) throw rpcError(`rpc ${method} HTTP 403 (blocked)`, { status: 403, blocked: true, retry: true });
      throw rpcError(`rpc ${method} HTTP ${res.status}${detail ? `: ${clean(detail)}` : ''}`, { status: res.status, retry: res.status >= 500, detail: clean(detail) });
    }
    let body;
    try {
      body = await res.json();
    } catch {
      throw rpcError(`rpc ${method}: unreadable reply`, { retry: true });
    }
    if (body?.error) {
      const e = rpcError(`rpc ${method}: ${clean(body.error.message ?? 'error')}`, { code: body.error.code ?? null });
      if (looksLimited({ code: e.code, message: body.error.message })) Object.assign(e, { limited: true, retry: true });
      throw e;
    }
    return body?.result;
  }

  async function start(L, job) {
    L.active++;
    job.tries++;
    try {
      const result = await send(L, job.method, job.params);
      L.ok++;
      job.resolve(result);
    } catch (e) {
      L.lastError = clean(e.message);
      L.lastErrorAt = now();
      if (e.limited) {
        L.http429++;
        L.pausedUntil = now() + pause429Ms;
      } else if (e.blocked) {
        L.blocked++;
        L.pausedUntil = Math.max(L.pausedUntil, now() + pauseBlockedMs);
      } else {
        L.errors++;
        if (e.retry) L.pausedUntil = Math.max(L.pausedUntil, now() + PAUSE_ERROR_MS);
      }
      if (e.retry && job.tries < maxTries && !closed) enqueue(job);
      else job.reject(e);
    } finally {
      L.active--;
      pump();
    }
  }

  function call(method, params, { priority = 5 } = {}) {
    if (closed) return Promise.reject(new Error('rpc pool closed'));
    return new Promise((resolve, reject) => {
      enqueue({ method, params, priority, seq: seq++, tries: 0, resolve, reject });
      pump();
    });
  }

  return {
    call,
    queued: () => queue.length,
    capacity: () => lanes.reduce((s, L) => s + L.maxInFlight, 0),
    inFlight: () => lanes.reduce((s, L) => s + L.active, 0),
    stats() {
      return {
        queued: queue.length,
        lanes: lanes.map((L) => ({
          host: clean(L.host), rate: L.rate, inFlight: L.active, requests: L.requests, ok: L.ok, http429: L.http429, blocked: L.blocked, errors: L.errors,
          pausedUntil: L.pausedUntil > now() ? L.pausedUntil : null, lastError: L.lastError, lastErrorAt: L.lastErrorAt,
        })),
      };
    },
    // Stops the timer and fails every queued call.
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      for (const job of queue.splice(0)) job.reject(new Error('rpc pool closed'));
    },
  };
}

// Newest first, at most `limit`. Each entry: {signature, slot, err, blockTime}.
// before: start below this signature; until: stop at this signature (it is not returned).
export async function signaturesFor(call, address, { limit = 1000, priority, before = null, until = null } = {}) {
  const opts = { limit, commitment: 'confirmed' };
  if (before) opts.before = before;
  if (until) opts.until = until;
  const r = await call('getSignaturesForAddress', [address, opts], { priority });
  if (!Array.isArray(r)) throw new Error('getSignaturesForAddress: no list in the reply');
  return r;
}

// Pages of signatures, newest first, `limit` a page, with `before` from the last one of each page
// (the first page starts below `before` when given: a read resumed). Stops when a page comes back
// short (the address's first signature, or `until`, was reached), when stopAt(oldest blockTime so far)
// says enough, or after pageCap pages. reached: the read did not stop at the cap. last: the oldest
// signature read, to resume from.
export async function pagedSignatures(call, address, { limit = 1000, pageCap = 1, before = null, until = null, stopAt = null, priority } = {}) {
  const sigs = [];
  let pages = 0;
  let oldest = null;
  let last = before;
  const done = (reached) => ({ sigs, pages, oldest, reached, last });
  for (;;) {
    const page = await signaturesFor(call, address, { limit, priority, before: last, until });
    pages++;
    for (const s of page) {
      sigs.push(s);
      if (Number.isFinite(s?.blockTime)) oldest = oldest === null ? s.blockTime : Math.min(oldest, s.blockTime);
    }
    if (typeof page.at(-1)?.signature === 'string') last = page.at(-1).signature;
    if (page.length < limit) return done(true);
    if (stopAt && oldest !== null && stopAt(oldest)) return done(true);
    if (pages >= pageCap || typeof page.at(-1)?.signature !== 'string') return done(false);
  }
}

// The age of a mint: its signatures paged back until one is older than `since` (the start of its
// first pool's UTC day: an older token) or the mint's first signature (its creation). A busy older
// token keeps trading, so reaching the first pool's own time proves nothing. oldest: the oldest
// blockTime seen. reached: false when the page cap came first (the age is not known then); last: the
// oldest signature read, from which a later read can go on (before).
export async function mintAgeRead(call, mint, { since, limit = 1000, pageCap = 4, before = null, priority } = {}) {
  const r = await pagedSignatures(call, mint, { limit, pageCap, before, priority, stopAt: (oldest) => oldest < since });
  return { oldest: r.oldest, pages: r.pages, reached: r.reached, last: r.last };
}

// The program that burns one holder's balance of several mints at once, about 24 h after a token's
// birth (6 Dec 2026: 4,360 tokens had it as their newest signature). It is not trading.
export const BURN_PROGRAM = 'MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e';

// Does a getTransaction reply (json encoding) invoke the program, top level or inner?
export function invokes(tx, program = BURN_PROGRAM) {
  if (!tx) return false;
  const msg = tx.transaction?.message ?? {};
  const keys = [...(msg.accountKeys ?? []), ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])]
    .map((k) => (typeof k === 'string' ? k : k?.pubkey));
  const ix = [...(msg.instructions ?? [])];
  for (const inner of tx.meta?.innerInstructions ?? []) ix.push(...(inner.instructions ?? []));
  for (const i of ix) if ((typeof i.programId === 'string' ? i.programId : keys[i.programIdIndex]) === program) return true;
  // Logs name every invocation, inner ones included.
  return (tx.meta?.logMessages ?? []).some((l) => l.startsWith(`Program ${program} invoke`));
}

// 1 when the transaction invokes the burn program, 0 when it does not, null when it was not found.
export async function burnCheck(call, signature, { priority } = {}) {
  const tx = await call('getTransaction', [signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }], { priority });
  if (!tx) return null;
  return invokes(tx) ? 1 : 0;
}

// The smallest account limit an RPC pool's endpoints have stated (publicnode: 10), kept per pool so
// each check does not spend a refused request to learn it again.
const multiMax = new WeakMap();

// PumpSwap pool -> canonical (true/false) for each pool account read; missing when the account is
// gone or not a PumpSwap pool. Up to 100 accounts a call (fewer when the endpoint says it takes
// fewer), only the first 211 bytes of each.
export async function canonicalFlags(call, pools, { priority = 0, batch = 100 } = {}) {
  const out = new Map();
  let size = Math.min(batch, multiMax.get(call) ?? Infinity);
  for (let i = 0; i < pools.length;) {
    const keys = pools.slice(i, i + size);
    let r;
    try {
      r = await call('getMultipleAccounts', [keys, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: POOL_HEAD_BYTES } }], { priority });
    } catch (e) {
      const m = /maximum of (\d+) accounts/i.exec(`${e.detail ?? ''} ${e.message ?? ''}`);
      if (m && Number(m[1]) >= 1 && Number(m[1]) < keys.length) {
        size = Number(m[1]);
        multiMax.set(call, Math.min(multiMax.get(call) ?? Infinity, size));
        continue;
      }
      throw e;
    }
    const values = r?.value;
    if (!Array.isArray(values)) throw new Error('getMultipleAccounts: no value list in the reply');
    keys.forEach((k, j) => {
      const acc = values[j];
      if (!acc || acc.owner !== PUMP_AMM || !Array.isArray(acc.data)) return;
      try {
        out.set(k, decodePool(Buffer.from(acc.data[0], 'base64')).canonical);
      } catch {
        // Not a pool account: left unknown.
      }
    });
    i += keys.length;
  }
  return out;
}
