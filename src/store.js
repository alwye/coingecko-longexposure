// The data folder (DATA_DIR):
//   births/YYYY-MM-DD.jsonl   new_pools rows by pool creation day
//   reads/YYYY-MM-DD.jsonl    read summaries and token lines by token birth day (every read of a pool
//                             is kept and merged; the latest token line wins)
//   volume/YYYY-MM-DD.jsonl   first-day volume reads by token birth day
//   ends/YYYY-MM-DD.jsonl     trade ends (ends.js) by token birth day, one line per pool read; the
//                             last line for a pool wins
//   ends/YYYY-MM-DD.fallback.json  written when the day is finalized: its trade ends counts and the
//                             pools without a line the model uses, which run to their reads
//   canonical.json            PumpSwap pool -> true/false
//   mintage.json              mint -> the mint's age (tokens.js ageVerdict): a number, {t, via} or null
//   days/YYYY-MM-DD/          day.json, names.json, tokens.json, poster.png, og.png, complete (JSON:
//                             when, and what the tracker recorded as it finalized the day)
//   state.json, usage.json, events.jsonl
// Whole files are written atomically (temp file, then rename). JSONL files are append-only; a line
// that does not parse (such as a half line left by a crash) is skipped on load, and the next append
// starts on a new line.
import fs from 'node:fs';
import path from 'node:path';
import { quietLog } from './log.js';
import { mergeReads } from './reads.js';
import { DAY_RE, DAY_S, dayOf, dayStart } from './util.js';

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

export function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// Every parsable line of a JSONL file, in order. Returns the count of lines skipped.
export function readJsonl(file, onRow) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return 0;
  }
  let bad = 0;
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      bad++;
      continue;
    }
    onRow(row);
  }
  return bad;
}

const isMintAge = (v) => v === null || Number.isFinite(v) || (typeof v === 'object' && (Number.isFinite(v.t) || v.t === null) && typeof v.via === 'string');

// The fields kept in memory for a birth row; the full row stays on disk.
const slim = (r) => ({ pool: r.pool, dex: r.dex ?? null, t: r.t, mint: r.mint, sym: r.sym ?? null, name: r.name ?? null, img: r.img ?? null, cgId: r.cgId ?? null, vol24: r.vol?.h24 ?? null, readAt: r.readAt ?? null });

export class Store {
  constructor(dir, { log = quietLog } = {}) {
    this.dir = dir;
    this.log = log;
    for (const sub of ['births', 'reads', 'volume', 'ends', 'days']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
    this.rows = new Map(); // pool -> slim birth row
    this.rowsByDay = new Map(); // pool creation day -> [pool]
    this.poolReads = new Map(); // pool -> every read summary of the pool
    this.reads = new Map(); // pool -> the pool's reads merged (reads.js mergeReads)
    this.tokenReads = new Map(); // mint -> latest token line
    this.volume = new Map(); // pool -> volume row
    this.ends = new Map(); // pool -> the pool's latest ends line
    this.loadedBirths = new Set();
    this.loadedReads = new Set();
    this.loadedEnds = new Set();
    this.checkedTail = new Set();
    this.canonical = new Map(Object.entries(readJson(this.file('canonical.json'), {}) ?? {}).filter(([, v]) => typeof v === 'boolean'));
    this.mintAge = new Map(Object.entries(readJson(this.file('mintage.json'), {}) ?? {}).filter(([, v]) => isMintAge(v)));
    this.dirty = new Set();
  }

  file(...parts) { return path.join(this.dir, ...parts); }

  // Days with a births file, oldest first.
  birthDays() {
    return this.listDayFiles('births');
  }

  listDayFiles(sub) {
    try {
      return fs.readdirSync(this.file(sub)).map((f) => DAY_FILE.exec(f)?.[1]).filter(Boolean).sort();
    } catch {
      return [];
    }
  }

  // Load births of these days (pool creation days) into memory. Safe to call again.
  loadBirths(days) {
    for (const day of days) {
      if (this.loadedBirths.has(day) || !DAY_RE.test(day)) continue;
      this.loadedBirths.add(day);
      const bad = readJsonl(this.file('births', `${day}.jsonl`), (r) => this.remember(r));
      if (bad) this.log.warn(`births/${day}.jsonl: skipped ${bad} unreadable lines`);
    }
  }

  // Load reads, volume and trade ends of these days (token birth days) into memory. Safe to call again.
  loadReads(days) {
    for (const day of days) {
      if (this.loadedReads.has(day) || !DAY_RE.test(day)) continue;
      this.loadedReads.add(day);
      let bad = readJsonl(this.file('reads', `${day}.jsonl`), (r) => this.rememberRead(r, day));
      bad += readJsonl(this.file('volume', `${day}.jsonl`), (r) => {
        if (typeof r?.pool === 'string') this.volume.set(r.pool, r);
      });
      this.loadedEnds.add(day);
      bad += readJsonl(this.file('ends', `${day}.jsonl`), (e) => this.rememberEnds(e));
      if (bad) this.log.warn(`reads, volume or ends of ${day}: skipped ${bad} unreadable lines`);
    }
  }

  // Drop a day's births, reads, volume and trade ends from memory (the files stay).
  forget(day) {
    for (const pool of this.rowsByDay.get(day) ?? []) this.rows.delete(pool);
    this.rowsByDay.delete(day);
    this.loadedBirths.delete(day);
    if (this.loadedReads.delete(day)) {
      readJsonl(this.file('reads', `${day}.jsonl`), (r) => {
        if (typeof r?.pool === 'string') {
          this.reads.delete(r.pool);
          this.poolReads.delete(r.pool);
        } else if (typeof r?.mint === 'string') this.tokenReads.delete(r.mint);
      });
      readJsonl(this.file('volume', `${day}.jsonl`), (r) => this.volume.delete(r?.pool));
    }
    if (this.loadedEnds.delete(day)) readJsonl(this.file('ends', `${day}.jsonl`), (e) => this.ends.delete(e?.pool));
  }

  // An ends line replaces the pool's older one: the last line wins.
  rememberEnds(e) {
    if (typeof e?.pool === 'string') this.ends.set(e.pool, e);
  }

  remember(r) {
    if (!r || typeof r.pool !== 'string' || typeof r.mint !== 'string' || !Number.isFinite(r.t) || this.rows.has(r.pool)) return false;
    this.rows.set(r.pool, slim(r));
    const day = dayOf(r.t);
    let list = this.rowsByDay.get(day);
    if (!list) this.rowsByDay.set(day, (list = []));
    list.push(r.pool);
    return true;
  }

  // A read summary joins the pool's reads (day: the token's birth day, the file it is in); a token
  // line replaces an older one.
  rememberRead(r, day = null) {
    if (typeof r?.pool === 'string') {
      if (!Number.isFinite(r.at) || !Number.isFinite(r.t)) return;
      let list = this.poolReads.get(r.pool);
      if (!list) this.poolReads.set(r.pool, (list = []));
      list.push(r);
      const d0 = day ? dayStart(day) : NaN;
      this.reads.set(r.pool, mergeReads(list, Number.isFinite(d0) ? d0 + DAY_S : null));
    } else if (typeof r?.mint === 'string' && Number.isFinite(r.at)) {
      const old = this.tokenReads.get(r.mint);
      if (!old || !(old.at > r.at)) this.tokenReads.set(r.mint, r);
    }
  }

  hasPool(pool) { return this.rows.has(pool); }
  row(pool) { return this.rows.get(pool) ?? null; }

  rowsOf(days) {
    const out = [];
    for (const day of days) for (const pool of this.rowsByDay.get(day) ?? []) out.push(this.rows.get(pool));
    return out;
  }

  newestBirth() {
    let newest = null;
    for (const r of this.rows.values()) if (newest === null || r.t > newest) newest = r.t;
    return newest;
  }

  // Appends lines to a JSONL file, starting on a new line if the file ends in a half line.
  append(file, lines) {
    if (!lines.length) return;
    let lead = '';
    if (!this.checkedTail.has(file)) {
      this.checkedTail.add(file);
      try {
        const size = fs.statSync(file).size;
        if (size > 0) {
          const fd = fs.openSync(file, 'r');
          const b = Buffer.alloc(1);
          try {
            fs.readSync(fd, b, 0, 1, size - 1);
          } finally {
            fs.closeSync(fd);
          }
          if (b[0] !== 10) lead = '\n';
        }
      } catch {
        // New file.
      }
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, lead + lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  }

  // New rows only (by pool address), written to births/<creation day>.jsonl. Returns how many were new.
  addBirths(rows) {
    const byDay = new Map();
    for (const r of rows) {
      if (!this.remember(r)) continue;
      const day = dayOf(r.t);
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day).push(r);
      this.loadedBirths.add(day);
    }
    let n = 0;
    for (const [day, list] of byDay) {
      this.append(this.file('births', `${day}.jsonl`), list);
      n += list.length;
    }
    return n;
  }

  // Read summaries and token lines, by token birth day.
  addReads(day, lines) {
    if (!DAY_RE.test(day)) throw new Error('bad day');
    for (const l of lines) this.rememberRead(l, day);
    this.loadedReads.add(day);
    this.append(this.file('reads', `${day}.jsonl`), lines);
  }

  // Trade ends lines (ends.js tradeEnds), by token birth day.
  addEnds(day, lines) {
    if (!DAY_RE.test(day)) throw new Error('bad day');
    for (const e of lines) this.rememberEnds(e);
    this.loadedEnds.add(day);
    this.append(this.file('ends', `${day}.jsonl`), lines);
  }

  // The record of a finished day's trade ends (tracker.js endsRecord), written whole.
  writeEndsRecord(day, record) {
    if (!DAY_RE.test(day)) throw new Error('bad day');
    writeAtomic(this.file('ends', `${day}.fallback.json`), JSON.stringify(record));
  }

  addVolumes(day, rows) {
    if (!DAY_RE.test(day)) throw new Error('bad day');
    for (const r of rows) this.volume.set(r.pool, r);
    this.append(this.file('volume', `${day}.jsonl`), rows);
  }

  setCanonical(entries) {
    let n = 0;
    for (const [pool, v] of entries) {
      if (typeof v !== 'boolean' || this.canonical.get(pool) === v) continue;
      this.canonical.set(pool, v);
      n++;
    }
    if (n) this.dirty.add('canonical');
    return n;
  }

  // t: null, a number (older reads) or {t, via, open?} (tokens.js resolveMintAge).
  // true when the value changed.
  setMintAge(mint, t) {
    if (!isMintAge(t)) return false;
    if (JSON.stringify(this.mintAge.get(mint)) === JSON.stringify(t)) return false;
    this.mintAge.set(mint, t);
    this.dirty.add('mintage');
    return true;
  }

  // Writes canonical.json and mintage.json when they changed.
  flush() {
    if (this.dirty.delete('canonical')) writeAtomic(this.file('canonical.json'), JSON.stringify(Object.fromEntries(this.canonical)));
    if (this.dirty.delete('mintage')) writeAtomic(this.file('mintage.json'), JSON.stringify(Object.fromEntries(this.mintAge)));
  }

  // Days.
  dayDir(day) {
    if (!DAY_RE.test(day)) throw new Error('bad day');
    return this.file('days', day);
  }

  writeDay(day, files) {
    const dir = this.dayDir(day);
    for (const [name, value] of Object.entries(files)) {
      if (value === undefined || value === null) continue;
      writeAtomic(path.join(dir, name), Buffer.isBuffer(value) ? value : JSON.stringify(value));
    }
  }

  markComplete(day, info = {}) {
    writeAtomic(path.join(this.dayDir(day), 'complete'), JSON.stringify({ at: new Date().toISOString(), ...info }));
  }

  unmarkComplete(day) {
    fs.rmSync(path.join(this.dayDir(day), 'complete'), { force: true });
  }

  isComplete(day) {
    return DAY_RE.test(day) && fs.existsSync(path.join(this.dayDir(day), 'complete'));
  }

  // What the complete marker of a day holds ({at, ...info}), or null.
  completeInfo(day) {
    if (!DAY_RE.test(day)) return null;
    const m = readJson(path.join(this.dayDir(day), 'complete'), null);
    return m !== null && typeof m === 'object' && !Array.isArray(m) ? m : null;
  }

  // Days with a day.json, oldest first.
  modelDays() {
    try {
      return fs.readdirSync(this.file('days')).filter((d) => DAY_RE.test(d) && fs.existsSync(path.join(this.file('days'), d, 'day.json'))).sort();
    } catch {
      return [];
    }
  }

  readState() { return readJson(this.file('state.json'), {}) ?? {}; }
  writeState(state) { writeAtomic(this.file('state.json'), JSON.stringify(state)); }

  event(e) {
    try {
      this.append(this.file('events.jsonl'), [{ t: Math.floor(Date.now() / 1000), ...e }]);
    } catch (err) {
      this.log.warn('event not written', err);
    }
  }
}
