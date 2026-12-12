// Images: the renderer (src/render/index.js) behind a queue, and where its PNGs are kept.
// The renderer is loaded on first use. When it is missing, image routes answer 503.
// Renders run on the render worker pool (src/render/queue.js) in live and in replay alike (offline.js
// starts workers with the network blocked), so a render never holds up other requests. Without the
// pool they run in process, one at a time.
// Day images (poster, og) are kept with the asOf of the model they were drawn from: live, in the day's
// folder (FileDays.saveImage); replay, in memory. A complete day's image is served only when it was
// drawn from the day's current build by this version of the drawing (IMAGE_RENDER in days.js), else it
// is drawn again first. The day being built is drawn
// again at most every 15 minutes. Token images are drawn on demand and kept in memory only, in a
// bounded cache, so requests cannot fill the disk.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DAY_RE } from './util.js';
import { isAddress } from './solana.js';
import { tokenPayload } from './day.js';

export const RENDER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'render');
export const PARTIAL_IMAGE_MS = 15 * 60 * 1000;
export const DAY_KINDS = ['poster', 'og'];
const MAX_WAITING = 12;
// Rendered images kept in memory: day images when they are not on disk (replay), and token images.
const DAY_MEMORY_BYTES = 160_000_000;
const TOKEN_MEMORY_BYTES = 64_000_000;
// Token images drawn at once, and waiting: the rest of the pool stays free for the day images.
const TOKEN_RUNNING = 1;
const TOKEN_WAITING = 8;
const FNS = ['renderPoster', 'renderOg', 'renderToken'];

// One render at a time, each started on a fresh turn of the event loop.
export function serialQueue() {
  let tail = Promise.resolve();
  let waiting = 0;
  return {
    run(fn) {
      waiting++;
      const p = tail.then(() => new Promise((r) => setImmediate(r))).then(fn).finally(() => { waiting--; });
      tail = p.catch(() => {});
      return p;
    },
    waiting: () => waiting,
  };
}

// At most `running` jobs at once and `waiting` more in line; past that, run() throws busy.
export function gate(running, waiting, busy) {
  let n = 0;
  const line = [];
  return {
    async run(fn) {
      if (n < running) n++;
      else if (line.length >= waiting) throw busy();
      else await new Promise((resolve) => line.push(resolve)); // the slot is handed over with n unchanged
      try {
        return await fn();
      } finally {
        if (line.length) line.shift()();
        else n--;
      }
    },
    size: () => ({ running: n, waiting: line.length }),
  };
}

// The most recently used entries ({buf, ...}) up to a byte budget; the newest is always kept.
class ByteLru {
  constructor(maxBytes) {
    this.max = maxBytes;
    this.map = new Map();
    this.bytes = 0;
  }

  get(key) {
    const v = this.map.get(key);
    if (!v) return null;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  set(key, v) {
    this.delete(key);
    this.map.set(key, v);
    this.bytes += v.buf.length;
    while (this.bytes > this.max && this.map.size > 1) this.delete(this.map.keys().next().value);
  }

  delete(key) {
    const v = this.map.get(key);
    if (!v) return;
    this.bytes -= v.buf.length;
    this.map.delete(key);
  }
}

// An image's ETag: a hash of its bytes, made once per Buffer.
const etags = new WeakMap();
export function imageEtag(buf) {
  let tag = etags.get(buf);
  if (!tag) {
    tag = `"${crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 22)}"`;
    etags.set(buf, tag);
  }
  return tag;
}

// queue.js, when the renderer ships one: renderJob(kind, {model, names, index, detail}) on a pool of
// worker threads (with renderQueueStats and closeRenderQueue); or functions named like index.js's.
// detail (token images): the token's /api/token payload; the renderer reads its pools' full flags.
function adaptQueue(q, index) {
  const src = { ...(q.default && typeof q.default === 'object' ? q.default : {}), ...q };
  if (typeof src.renderJob === 'function') {
    const job = src.renderJob;
    return {
      poster: (model, names) => job('poster', { model, names }),
      og: (model) => job('og', { model }),
      token: (model, names, index, detail = null) => job('token', { model, names, index, detail }),
      waiting: () => (typeof src.renderQueueStats === 'function' ? src.renderQueueStats().queued ?? 0 : 0),
      close: typeof src.closeRenderQueue === 'function' ? () => src.closeRenderQueue() : null,
    };
  }
  const waiting = typeof src.waiting === 'function' ? () => src.waiting() : typeof src.size === 'function' ? () => src.size() : () => 0;
  if (FNS.every((f) => typeof src[f] === 'function')) {
    return { poster: (m, n) => src.renderPoster(m, n), og: (m) => src.renderOg(m), token: (m, n, i, d = null) => src.renderToken(m, n, i, d), waiting };
  }
  for (const name of ['enqueue', 'queue', 'schedule', 'submit']) {
    if (typeof src[name] !== 'function') continue;
    const run = src[name];
    return { poster: (m, n) => run(() => index.renderPoster(m, n)), og: (m) => run(() => index.renderOg(m)), token: (m, n, i, d = null) => run(() => index.renderToken(m, n, i, d)), waiting };
  }
  return null;
}

// {kind, poster(model, names), og(model), token(model, names, index, detail), waiting()} or null.
// useQueue: false renders in process, one at a time.
export async function loadRenderer({ dir = RENDER_DIR, useQueue = true, log = null } = {}) {
  const indexFile = path.join(dir, 'index.js');
  if (!fs.existsSync(indexFile)) return null;
  let index;
  try {
    index = await import(pathToFileURL(indexFile).href);
  } catch (e) {
    log?.warn('renderer did not load', e);
    return null;
  }
  if (!FNS.every((f) => typeof index[f] === 'function')) {
    log?.warn(`renderer index.js does not export ${FNS.join(', ')}`);
    return null;
  }
  const queueFile = path.join(dir, 'queue.js');
  if (useQueue && fs.existsSync(queueFile)) {
    try {
      const adapted = adaptQueue(await import(pathToFileURL(queueFile).href), index);
      if (adapted) return { kind: 'queue', ...adapted };
      log?.warn('render queue.js has no usable export; rendering in process');
    } catch (e) {
      log?.warn('render queue.js did not load; rendering in process', e);
    }
  }
  const q = serialQueue();
  return {
    kind: 'in-process',
    poster: (m, n) => q.run(() => index.renderPoster(m, n)),
    og: (m) => q.run(() => index.renderOg(m)),
    token: (m, n, i, d = null) => q.run(() => index.renderToken(m, n, i, d)),
    waiting: q.waiting,
  };
}

export class ImagesUnavailable extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImagesUnavailable';
  }
}

const busy = () => new ImagesUnavailable('Images are busy. Try again in a minute.');

// The renderer's PNG as a Buffer over the same memory (no copy).
function pngOf(out) {
  if (Buffer.isBuffer(out)) return out;
  if (out instanceof Uint8Array) return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
  throw new Error('the renderer returned no PNG');
}

// Drawn from the build the entry serves: by the recorded asOf, else (a file from before images.json)
// by being newer than day.json.
const drawnFrom = (img, entry) => (img.asOf ? img.asOf === entry.asOf : img.afterModel === true);

export class Images {
  // days: FileDays or BundleDays. dataDir: set when day images are saved in the data folder (live,
  // and the import script); null keeps them in memory (replay).
  constructor({ days, dataDir = null, mode = 'live', log = null, now = Date.now, renderer = null, useQueue = true }) {
    this.days = days;
    this.dataDir = dataDir;
    this.mode = mode;
    this.log = log;
    this.now = now;
    this.useQueue = useQueue;
    this.loading = null;
    this.renderer = renderer;
    this.running = new Map();
    this.dayMemory = new ByteLru(DAY_MEMORY_BYTES);
    this.tokenMemory = new ByteLru(TOKEN_MEMORY_BYTES);
    this.tokenGate = gate(TOKEN_RUNNING, TOKEN_WAITING, busy);
    this.stats = { rendered: 0, failed: 0, lastError: null, lastAt: null };
  }

  async getRenderer() {
    if (this.renderer) return this.renderer;
    this.loading ??= loadRenderer({ useQueue: this.useQueue, log: this.log }).then((r) => {
      this.renderer = r;
      if (!r) this.loading = null; // try again on a later request (the renderer may be installed meanwhile)
      return r;
    });
    return this.loading;
  }

  // One render per key at a time. fn returns the renderer's output; the PNG comes back as a Buffer.
  once(key, fn) {
    if (this.running.has(key)) return this.running.get(key);
    // fn starts on the next microtask, after the key is set, so it is always removed when done.
    const p = Promise.resolve()
      .then(fn)
      .then(pngOf)
      .then((png) => {
        this.stats.rendered++;
        this.stats.lastAt = this.now();
        return png;
      }, (e) => {
        if (!(e instanceof ImagesUnavailable)) {
          this.stats.failed++;
          this.stats.lastError = String(e?.message ?? e).slice(0, 200);
        }
        throw e;
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }

  async rendererOrThrow() {
    const r = await this.getRenderer();
    if (!r) throw new ImagesUnavailable('Images are not available: the renderer is not installed.');
    if (r.waiting() >= MAX_WAITING) throw busy();
    return r;
  }

  // {buf, at, asOf, afterModel} of a day image: the newer of the data folder's (or bundle's) file and
  // the one kept in memory.
  storedDay(day, kind) {
    const mem = this.dayMemory.get(`${day}:${kind}`);
    let file = null;
    try {
      file = this.days.image?.(day, kind) ?? null;
    } catch {
      file = null;
    }
    const disk = file ? { buf: file.buf, at: file.mtimeMs ?? 0, asOf: file.asOf ?? null, afterModel: file.afterModel === true } : null;
    if (mem && disk) return mem.at >= disk.at ? mem : disk;
    return mem ?? disk;
  }

  keepDay(day, kind, buf, asOf) {
    const key = `${day}:${kind}`;
    if (this.dataDir && typeof this.days.saveImage === 'function') {
      try {
        // null: not the data folder's build (a recorded day served live): kept in memory below.
        if (this.days.saveImage(day, kind, buf, asOf) !== null) {
          this.dayMemory.delete(key);
          return;
        }
      } catch (e) {
        this.log?.warn('image not saved', e);
      }
    }
    const kept = this.dayMemory.get(key);
    if (kept?.asOf && typeof asOf === 'string' && kept.asOf > asOf) return; // a newer build's image is kept
    // afterModel: a model with no asOf cannot be told from another build; its image counts as current.
    this.dayMemory.set(key, { buf, at: this.now(), asOf: asOf ?? null, afterModel: true });
  }

  // Draws a day's poster and og image from an entry (FileDays or BundleDays) and keeps them with the
  // entry's asOf. Used by the tracker, the import script and on request. Returns {poster, og}.
  async renderDay(day, entry, kinds = DAY_KINDS) {
    const r = await this.rendererOrThrow();
    const out = {};
    for (const kind of kinds) {
      out[kind] = await this.once(`${day}:${kind}:${entry.asOf}`, async () => {
        const buf = pngOf(await (kind === 'poster' ? r.poster(entry.model.obj, entry.names.obj) : r.og(entry.model.obj)));
        this.keepDay(day, kind, buf, entry.asOf);
        return buf;
      });
    }
    return out;
  }

  // {buf, complete, day, kind} for /img/:day.png and /img/:day-og.png; null when the day is unknown.
  // complete: the image is final (the day is complete and the image was drawn from its build).
  async day(day, kind) {
    if (!DAY_RE.test(day) || !DAY_KINDS.includes(kind)) return null;
    const entry = this.days.get(day);
    if (!entry) return null;
    const stored = this.storedDay(day, kind);
    if (stored && drawnFrom(stored, entry)) return { buf: stored.buf, complete: entry.complete, day, kind };
    if (stored && !entry.complete) {
      // The day being built: the last image, drawn again when it is 15 minutes old.
      if (this.now() - stored.at >= PARTIAL_IMAGE_MS) {
        this.renderDay(day, entry, [kind]).catch((e) => {
          if (!(e instanceof ImagesUnavailable)) this.log?.warn('day image render failed', day, kind, e);
        });
      }
      return { buf: stored.buf, complete: false, day, kind };
    }
    // None yet, or a complete day's image drawn from another build: draw it now.
    const out = await this.renderDay(day, entry, [kind]);
    return { buf: out[kind], complete: entry.complete, day, kind };
  }

  // {buf, complete, day, index, sym} for /img/t/:mint.png; null when no stored day has the mint.
  async token(mint) {
    if (!isAddress(mint)) return null;
    for (const d of this.days.list()) {
      const index = this.days.searchIndex(d.day)?.mints.get(mint);
      if (index === undefined) continue;
      const entry = this.days.get(d.day);
      if (!entry) return null;
      const about = { day: d.day, index, sym: entry.names.obj.sym?.[index] ?? null };
      const key = `${d.day}:${mint}`;
      const kept = this.tokenMemory.get(key);
      if (kept && (kept.asOf === entry.asOf || (!entry.complete && this.now() - kept.at < PARTIAL_IMAGE_MS))) return { buf: kept.buf, complete: entry.complete, ...about };
      const r = await this.rendererOrThrow();
      // The token's payload: its pools' full flags give "+" when the model has no capped array. Day
      // files without the pools (older builds) draw without it.
      let detail = null;
      try {
        detail = tokenPayload({ model: entry.model.obj, names: entry.names.obj, details: entry.details, index });
      } catch {
        detail = null;
      }
      const buf = await this.once(`t:${key}:${entry.asOf}`, () => this.tokenGate.run(async () => {
        const out = pngOf(await r.token(entry.model.obj, entry.names.obj, index, detail));
        this.tokenMemory.set(key, { buf: out, at: this.now(), asOf: entry.asOf });
        return out;
      }));
      return { buf, complete: entry.complete, ...about };
    }
    return null;
  }

  // At start (replay, and live for the days already complete): draws, off the request path, the images
  // of complete days that the stored files do not have (or that were drawn from another build), newest
  // day first.
  async warm() {
    for (const { day } of this.days.list()) {
      const entry = this.days.get(day);
      if (!entry?.complete) continue;
      for (const kind of DAY_KINDS) {
        const stored = this.storedDay(day, kind);
        if (stored && drawnFrom(stored, entry)) continue;
        const what = kind === 'poster' ? 'poster' : 'share card';
        const t0 = this.now();
        this.log?.info(`${day}: drawing the ${what}, which the stored files do not have`);
        try {
          await this.renderDay(day, entry, [kind]);
          this.log?.info(`${day}: ${what} ready in ${((this.now() - t0) / 1000).toFixed(1)} s`);
        } catch (e) {
          this.log?.warn(`${day}: ${what} not drawn`, e);
          if (e instanceof ImagesUnavailable) return;
        }
      }
    }
  }

  status() {
    return {
      renderer: this.renderer ? this.renderer.kind : this.loading ? 'loading' : 'not loaded',
      waiting: this.renderer?.waiting?.() ?? 0,
      tokens: this.tokenGate.size(),
      kept: { dayImages: this.dayMemory.map.size, tokenImages: this.tokenMemory.map.size, bytes: this.dayMemory.bytes + this.tokenMemory.bytes },
      ...this.stats,
    };
  }

  async close() {
    await this.renderer?.close?.();
  }
}
