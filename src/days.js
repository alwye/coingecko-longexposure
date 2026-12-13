// Where the routes read days from: a data folder (live, or offline) or a replay bundle.
// Both give the same entries: the three day files as served (attribution, attributionUrl and mode
// first, with an ETag) plus a small search index. Day images (poster.png, og.png) are read once per
// file version into one Buffer that every response shares: a slow download holds a reference, not a
// copy.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { head, tokenPayload } from './day.js';
import { DAY_RE } from './util.js';

// Days a live data folder keeps parsed in memory: the newest used. Replay keeps every day (keep:
// Infinity) and loads them all before it listens (loadAll), so no request waits for a day to load.
export const CACHE_DAYS = 4;
export const IMAGE_KINDS = ['poster', 'og'];
// The version of what the day images show, recorded in images.json with each image. An image recorded
// with another version, or none, was drawn by older code and is drawn again. Raise it when the
// drawing changes. 2: the credit "Powered by Coingecko API" (12 Dec 2026). 3: the median in minutes
// with one decimal under ten ("1.7 minutes", not "102 seconds"; "2.0 minutes") (13 Dec 2026). 4: on a
// day whose lines end at the newest transaction, the og card's median says so (13 Dec 2026).
export const IMAGE_RENDER = 4;
// Image files kept in memory (a poster is about 11 MB); the newest one is always kept.
const IMAGE_CACHE_BYTES = 64_000_000;
const gzipAsync = promisify(zlib.gzip);

// A body as served: head first, then the rest; the ETag is a hash of the bytes.
export function served(obj, mode) {
  const { attribution, attributionUrl, mode: _m, ...rest } = obj ?? {};
  const out = { ...head(mode), ...rest };
  const buf = Buffer.from(JSON.stringify(out));
  return { obj: out, buf, etag: `"${crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 22)}"`, gz: null };
}

// The gzipped bytes of a served body, made once off the main thread (a day file is a few MB).
export function gzipOf(file) {
  if (file.gz) return Promise.resolve(file.gz);
  file.gzp ??= gzipAsync(file.buf, { level: 6 }).then(
    (gz) => (file.gz = gz),
    (e) => {
      file.gzp = null;
      throw e;
    },
  );
  return file.gzp;
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

// Image files as Buffers: one per file version (mtime and size), the most recently used first.
export class ImageFiles {
  constructor(maxBytes = IMAGE_CACHE_BYTES) {
    this.max = maxBytes;
    this.map = new Map(); // file -> {version, buf, mtimeMs}
    this.bytes = 0;
  }

  // {buf, mtimeMs} or null when the file is missing.
  read(file) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return null;
    }
    const version = `${st.mtimeMs}:${st.size}`;
    const hit = this.map.get(file);
    if (hit && hit.version === version) {
      this.map.delete(file);
      this.map.set(file, hit);
      return hit;
    }
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch {
      return null;
    }
    return this.put(file, { version, buf, mtimeMs: st.mtimeMs });
  }

  // After a write: keep the bytes just written under the file's new version.
  wrote(file, buf) {
    const st = fs.statSync(file);
    return this.put(file, { version: `${st.mtimeMs}:${st.size}`, buf, mtimeMs: st.mtimeMs });
  }

  put(file, v) {
    this.drop(file);
    this.map.set(file, v);
    this.bytes += v.buf.length;
    while (this.bytes > this.max && this.map.size > 1) this.drop(this.map.keys().next().value);
    return v;
  }

  drop(file) {
    const v = this.map.get(file);
    if (!v) return;
    this.bytes -= v.buf.length;
    this.map.delete(file);
  }
}

// Search data of one day: lower-case tickers and names, and the mint index.
function indexOf(day, model, names) {
  const mints = new Map();
  names.mint.forEach((m, i) => mints.set(m, i));
  return {
    day, mints,
    sym: names.sym.map((s) => String(s ?? '').toLowerCase()),
    name: names.name.map((s) => String(s ?? '').toLowerCase()),
    tx: model.tx, born: model.born,
  };
}

function entryOf(day, { model, names, details, complete }, mode) {
  if (!model || !names || !details) return null;
  const n = model.n ?? model.born?.length ?? 0;
  if (names.mint?.length !== n || details.born?.length !== n) return null;
  return {
    day,
    complete: !!complete,
    asOf: model.asOf ?? null,
    born: model.stats?.born ?? n,
    model: served({ ...model, complete: !!complete }, mode),
    names: served(names, mode),
    details,
    index: indexOf(day, model, names),
  };
}

class Base {
  constructor(mode, keep = CACHE_DAYS) {
    this.mode = mode;
    this.keep = keep;
    this.cache = new Map(); // day -> {version, entry}
  }

  remember(day, version, entry) {
    this.cache.delete(day);
    this.cache.set(day, { version, entry });
    while (this.cache.size > this.keep) this.cache.delete(this.cache.keys().next().value);
  }

  // Reads every day now (replay, before the server listens). With keep: Infinity they all stay in
  // memory. Returns [{day, ok, ms}], oldest day first.
  loadAll() {
    return this.days().map((day) => {
      const t0 = performance.now();
      const ok = !!this.get(day);
      return { day, ok, ms: Math.round(performance.now() - t0) };
    });
  }

  cached(day, version) {
    const c = this.cache.get(day);
    if (!c || c.version !== version) return null;
    this.cache.delete(day);
    this.cache.set(day, c);
    return c.entry;
  }

  // Newest first: [{day, complete, born, asOf}].
  list() {
    return this.days().reverse().map((day) => this.meta(day)).filter(Boolean);
  }

  latestComplete() {
    return this.list().find((d) => d.complete)?.day ?? null;
  }

  token(mint) {
    for (const d of this.list()) {
      const idx = this.searchIndex(d.day);
      const i = idx?.mints.get(mint);
      if (i === undefined) continue;
      const e = this.get(d.day);
      if (!e) return null;
      return tokenPayload({ model: e.model.obj, names: e.names.obj, details: e.details, index: i });
    }
    return null;
  }

  // Up to `limit` matches: exact mint, then exact ticker, then ticker or name prefix; newest day
  // first, then more transactions first.
  find(q, limit = 10) {
    const query = String(q ?? '').trim().slice(0, 64);
    if (!query) return [];
    const lower = query.toLowerCase().replace(/^\$/, '');
    const hits = [];
    for (const d of this.list()) {
      const idx = this.searchIndex(d.day);
      if (!idx) continue;
      const exact = idx.mints.get(query);
      if (exact !== undefined) hits.push({ rank: 0, day: d.day, i: exact, idx });
      if (!lower) continue;
      for (let i = 0; i < idx.sym.length; i++) {
        if (idx.sym[i] === lower) hits.push({ rank: 1, day: d.day, i, idx });
        else if (idx.sym[i].startsWith(lower) || idx.name[i].startsWith(lower)) hits.push({ rank: 2, day: d.day, i, idx });
      }
    }
    hits.sort((a, b) => a.rank - b.rank || (a.day < b.day ? 1 : a.day > b.day ? -1 : 0) || (b.idx.tx[b.i] ?? 0) - (a.idx.tx[a.i] ?? 0) || a.i - b.i);
    const out = [];
    const seen = new Set();
    for (const h of hits) {
      const key = `${h.day}:${h.i}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const e = this.get(h.day);
      if (!e) continue;
      // capped: the count is a floor (SPEC change 6f); null for a model from before the capped array.
      const flags = e.model.obj.capped;
      const capped = Array.isArray(flags) ? flags[h.i] === 1 || flags[h.i] === true : null;
      // born: tenths of a minute from the day's 00:00 UTC, as in the day model (search rows say "born 14:04").
      const born = e.model.obj.born?.[h.i];
      out.push({ day: h.day, index: h.i, mint: e.names.obj.mint[h.i], sym: e.names.obj.sym[h.i], name: e.names.obj.name[h.i], tx: e.model.obj.tx[h.i], capped, group: e.model.obj.groups[e.model.obj.group[h.i]], born: Number.isFinite(born) ? born : null });
      if (out.length >= limit) break;
    }
    return out;
  }
}

// A data folder's days/: day.json, names.json, tokens.json, complete, poster.png, og.png, and
// images.json ({poster: {asOf, bytes, render}, og: {...}}: the build each image was drawn from, and
// IMAGE_RENDER when it was drawn). keep: how many days stay parsed in memory (CACHE_DAYS; replay
// passes Infinity).
export class FileDays extends Base {
  constructor(dataDir, { mode = 'live', keep = CACHE_DAYS } = {}) {
    super(mode, keep);
    this.dir = path.join(dataDir, 'days');
    this.metas = new Map();
    this.indexes = new Map();
    this.files = new ImageFiles();
  }

  days() {
    try {
      return fs.readdirSync(this.dir).filter((d) => DAY_RE.test(d) && fs.existsSync(path.join(this.dir, d, 'day.json'))).sort();
    } catch {
      return [];
    }
  }

  has(day) {
    return DAY_RE.test(day) && fs.existsSync(path.join(this.dir, day, 'day.json'));
  }

  version(day) {
    const v = [];
    for (const f of ['day.json', 'names.json', 'tokens.json', 'complete']) {
      try {
        const s = fs.statSync(path.join(this.dir, day, f));
        v.push(`${s.mtimeMs}:${s.size}`);
      } catch {
        v.push('-');
      }
    }
    return v.join('|');
  }

  read(day) {
    const j = (f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(this.dir, day, f), 'utf8'));
      } catch {
        return null;
      }
    };
    return { model: j('day.json'), names: j('names.json'), details: j('tokens.json'), complete: fs.existsSync(path.join(this.dir, day, 'complete')) };
  }

  get(day) {
    if (!DAY_RE.test(day)) return null;
    const version = this.version(day);
    const hit = this.cached(day, version);
    if (hit) return hit;
    const files = this.read(day);
    // Written one after another: files of different builds wait for the next read.
    const asOf = files.model?.asOf;
    if (files.model && [files.names, files.details].some((f) => f && (f.asOf ?? asOf) !== asOf)) return this.cache.get(day)?.entry ?? null;
    const entry = entryOf(day, files, this.mode);
    if (!entry) return this.cache.get(day)?.entry ?? null;
    this.remember(day, version, entry);
    this.indexes.set(day, { version, index: entry.index });
    this.metas.set(day, { version, meta: { day, complete: entry.complete, born: entry.born, asOf: entry.asOf } });
    return entry;
  }

  meta(day) {
    const version = this.version(day);
    const m = this.metas.get(day);
    if (m && m.version === version) return m.meta;
    return this.get(day) ? this.metas.get(day).meta : null;
  }

  searchIndex(day) {
    const version = this.version(day);
    const m = this.indexes.get(day);
    if (m && m.version === version) return m.index;
    return this.get(day)?.index ?? null;
  }

  // {buf, mtimeMs, asOf, afterModel} or null. asOf: the build the image was drawn from (images.json),
  // null when not recorded; then afterModel tells whether the file is newer than day.json. An image
  // that images.json records with another IMAGE_RENDER is older code's: asOf null, afterModel false.
  image(day, kind) {
    if (!DAY_RE.test(day) || !IMAGE_KINDS.includes(kind)) return null;
    const dir = path.join(this.dir, day);
    const img = this.files.read(path.join(dir, `${kind}.png`));
    if (!img) return null;
    const side = readJsonFile(path.join(dir, 'images.json'))?.[kind];
    if (side && side.render !== IMAGE_RENDER) return { buf: img.buf, mtimeMs: img.mtimeMs, asOf: null, afterModel: false };
    const asOf = side && typeof side.asOf === 'string' && side.bytes === img.buf.length ? side.asOf : null;
    let afterModel = false;
    if (!asOf) {
      try {
        afterModel = img.mtimeMs >= fs.statSync(path.join(dir, 'day.json')).mtimeMs;
      } catch {
        afterModel = false;
      }
    }
    return { buf: img.buf, mtimeMs: img.mtimeMs, asOf, afterModel };
  }

  // Writes a day image and the asOf of the model it was drawn from. An image of an older build than
  // the one on disk is not written (a slow render finishing late). Returns whether it was written.
  saveImage(day, kind, buf, asOf) {
    if (!DAY_RE.test(day) || !IMAGE_KINDS.includes(kind)) throw new Error(`not a day image: ${day} ${kind}`);
    const dir = path.join(this.dir, day);
    const file = path.join(dir, `${kind}.png`);
    const sideFile = path.join(dir, 'images.json');
    const raw = readJsonFile(sideFile);
    const side = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const kept = this.image(day, kind);
    if (kept?.asOf && typeof asOf === 'string' && kept.asOf > asOf) return false;
    writeFileAtomic(file, buf);
    this.files.wrote(file, buf);
    side[kind] = { asOf: typeof asOf === 'string' ? asOf : null, bytes: buf.length, render: IMAGE_RENDER };
    writeFileAtomic(sideFile, `${JSON.stringify(side)}\n`);
    return true;
  }
}

export const BUNDLE_VERSION = 1;
const BUNDLE_FILE = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/;

// A replay bundle: replay/YYYY-MM-DD.json.gz ({version, day, complete, model, names, details}) and
// replay/YYYY-MM-DD.poster.png, replay/YYYY-MM-DD.og.png.
export class BundleDays extends Base {
  constructor(dir, { mode = 'replay' } = {}) {
    super(mode);
    this.dir = dir;
    this.entries = new Map();
    this.files = new ImageFiles();
  }

  days() {
    try {
      return fs.readdirSync(this.dir).map((f) => BUNDLE_FILE.exec(f)?.[1]).filter(Boolean).sort();
    } catch {
      return [];
    }
  }

  has(day) {
    return DAY_RE.test(day) && fs.existsSync(path.join(this.dir, `${day}.json.gz`));
  }

  get(day) {
    if (!DAY_RE.test(day)) return null;
    if (this.entries.has(day)) return this.entries.get(day);
    let entry = null;
    try {
      const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(this.dir, `${day}.json.gz`))).toString('utf8'));
      if (raw?.version !== BUNDLE_VERSION) throw new Error(`unknown bundle version ${raw?.version}`);
      entry = entryOf(day, raw, this.mode);
    } catch {
      entry = null;
    }
    this.entries.set(day, entry);
    return entry;
  }

  meta(day) {
    const e = this.get(day);
    return e ? { day, complete: e.complete, born: e.born, asOf: e.asOf } : null;
  }

  searchIndex(day) {
    return this.get(day)?.index ?? null;
  }

  // The bundle's images were copied with its day files: drawn from the bundled build.
  image(day, kind) {
    if (!DAY_RE.test(day) || !IMAGE_KINDS.includes(kind)) return null;
    const img = this.files.read(path.join(this.dir, `${day}.${kind}.png`));
    if (!img) return null;
    return { buf: img.buf, mtimeMs: img.mtimeMs, asOf: this.get(day)?.asOf ?? null, afterModel: true };
  }
}

// Live: the data folder's days and, read only, the recorded days of a replay bundle (replay/) that the
// folder does not have, so a new instance with an empty data folder still shows them. A recorded day
// is served as in replay: its bodies say mode 'replay', so the page labels it as recorded. A day in
// the data folder wins, unless it is still being built there and the bundle has it complete.
// Images drawn from a recorded day's build are not written into the data folder (saveImage returns
// null: Images keeps them in memory).
export class LayeredDays extends Base {
  constructor(files, bundle) {
    super(files.mode);
    this.files = files;
    this.bundle = bundle;
  }

  // The source a day is served from, or null.
  sourceOf(day) {
    if (!DAY_RE.test(day)) return null;
    const inBundle = this.bundle.has(day);
    const own = this.files.has(day) ? this.files.meta(day) : null;
    if (own && (own.complete || !inBundle || !this.bundle.meta(day)?.complete)) return this.files;
    return inBundle && this.bundle.meta(day) ? this.bundle : null;
  }

  // Whether a day is served from the bundle.
  recorded(day) {
    return this.sourceOf(day) === this.bundle;
  }

  days() {
    return [...new Set([...this.files.days(), ...this.bundle.days()])].sort();
  }

  get(day) {
    return this.sourceOf(day)?.get(day) ?? null;
  }

  meta(day) {
    return this.sourceOf(day)?.meta(day) ?? null;
  }

  searchIndex(day) {
    return this.sourceOf(day)?.searchIndex(day) ?? null;
  }

  image(day, kind) {
    return this.sourceOf(day)?.image(day, kind) ?? null;
  }

  // An image of the data folder's build of the day goes into the folder; one of a recorded build is
  // not written (null).
  saveImage(day, kind, buf, asOf) {
    const own = this.files.has(day) ? this.files.get(day) : null;
    if (own && (this.sourceOf(day) === this.files || own.asOf === asOf)) return this.files.saveImage(day, kind, buf, asOf);
    return null;
  }
}

export function encodeBundleDay({ day, complete, model, names, details }) {
  const gz = zlib.gzipSync(JSON.stringify({ version: BUNDLE_VERSION, day, complete: !!complete, model, names, details }), { level: 9 });
  gz[9] = 255; // the same bytes on any OS
  return gz;
}
