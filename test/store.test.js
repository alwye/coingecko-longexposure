import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, readJsonl, writeAtomic } from '../src/store.js';
import { buildTokens, SOL } from '../src/tokens.js';
import { buildDay } from '../src/day.js';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/day-2026-12-06.json', import.meta.url), 'utf8'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lx-store-'));

test('births: new rows only, filed by creation day, slim in memory', () => {
  const dir = tmp();
  const s = new Store(dir);
  assert.equal(s.addBirths(fx.rows), fx.rows.length);
  assert.equal(s.addBirths(fx.rows.slice(0, 3)), 0);
  assert.deepEqual(s.birthDays(), ['2026-12-06', '2026-12-07']);
  const lines = [];
  readJsonl(path.join(dir, 'births', '2026-12-07.jsonl'), (r) => lines.push(r));
  assert.ok(lines.length >= 1 && lines.every((r) => r.t >= 1796601600));
  // The full row on disk, the fields the pipeline needs in memory.
  assert.ok('fdv' in lines[0] && 'tx24' in lines[0]);
  const slim = s.row(fx.rows[0].pool);
  assert.deepEqual(Object.keys(slim), ['pool', 'dex', 't', 'mint', 'sym', 'name', 'img', 'cgId', 'vol24', 'readAt']);
  assert.equal(s.newestBirth(), Math.max(...fx.rows.map((r) => r.t)));

  // A fresh store over the same folder sees the same rows.
  const again = new Store(dir);
  again.loadBirths(again.birthDays());
  assert.equal(again.rows.size, fx.rows.length);
  assert.equal(again.rowsOf(['2026-12-06']).length, fx.rows.filter((r) => r.t < 1796601600).length);
  again.forget('2026-12-07');
  assert.equal(again.rowsOf(['2026-12-07']).length, 0);
  assert.equal(again.rows.size, fx.rows.filter((r) => r.t < 1796601600).length);
});

test('a half line left by a crash is skipped on load, and the next append starts a new line', () => {
  const dir = tmp();
  const file = path.join(dir, 'births', '2026-12-06.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const [a, b, c] = fx.rows;
  fs.writeFileSync(file, `${JSON.stringify(a)}\n${JSON.stringify(b).slice(0, 40)}`);
  const warnings = [];
  const s = new Store(dir, { log: { warn: (...m) => warnings.push(m.join(' ')), info() {}, error() {} } });
  s.loadBirths(['2026-12-06']);
  assert.equal(s.rows.size, 1);
  assert.match(warnings[0], /skipped 1 unreadable/);
  s.addBirths([b, c].filter((r) => r.t < 1796601600));
  const again = new Store(dir);
  again.loadBirths(['2026-12-06']);
  assert.equal(again.rows.size, 1 + [b, c].filter((r) => r.t < 1796601600).length);
  assert.equal(readJsonl(file, () => {}), 1);
});

test('reads: the latest per pool wins whatever the order; token lines apart', () => {
  const dir = tmp();
  const s = new Store(dir);
  const r = fx.reads[0];
  const older = { ...r, at: r.at - 3600, last: r.t };
  s.addReads('2026-12-06', [r, older, { mint: r.mint, at: r.at, last: r.last, settled: true }]);
  assert.equal(s.reads.get(r.pool).at, r.at);
  assert.equal(s.tokenReads.get(r.mint).settled, true);
  const again = new Store(dir);
  again.loadReads(['2026-12-06']);
  assert.equal(again.reads.get(r.pool).at, r.at);
  assert.equal(again.tokenReads.get(r.mint).at, r.at);
  again.forget('2026-12-06');
  assert.equal(again.reads.size, 0);
  assert.equal(again.tokenReads.size, 0);
  assert.throws(() => s.addReads('../x', [r]), /bad day/);
});

test('checks and day files are written whole', () => {
  const dir = tmp();
  const s = new Store(dir);
  const [pool, flag] = Object.entries(fx.canonical)[0];
  assert.equal(s.setCanonical([[pool, flag], ['x', 'not a flag']]), 1);
  assert.equal(s.setCanonical([[pool, flag]]), 0);
  const [mint, age] = Object.entries(fx.mintAge)[0];
  s.setMintAge(mint, age);
  s.setMintAge('m2', null);
  s.setMintAge('m3', 'soon');
  s.flush();
  const again = new Store(dir);
  assert.equal(again.canonical.get(pool), flag);
  assert.equal(again.mintAge.get(mint), age);
  assert.equal(again.mintAge.get('m2'), null);
  assert.equal(again.mintAge.has('m3'), false);

  s.writeDay('2026-12-06', { 'day.json': { a: 1 }, 'poster.png': Buffer.from([1, 2, 3]), 'skip.json': null });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'days', '2026-12-06', 'day.json'), 'utf8')), { a: 1 });
  assert.deepEqual([...fs.readFileSync(path.join(dir, 'days', '2026-12-06', 'poster.png'))], [1, 2, 3]);
  assert.deepEqual(s.modelDays(), ['2026-12-06']);
  assert.equal(s.isComplete('2026-12-06'), false);
  s.markComplete('2026-12-06', { born: 1 });
  assert.equal(s.isComplete('2026-12-06'), true);
  s.unmarkComplete('2026-12-06');
  assert.equal(s.isComplete('2026-12-06'), false);
  assert.throws(() => s.writeDay('2026-12-6', {}), /bad day/);
  // No temp files left behind.
  writeAtomic(path.join(dir, 'x.json'), '{}');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'days', '2026-12-06')).filter((f) => f.endsWith('.tmp')), []);

  s.writeState({ births: { coveredFrom: 1 } });
  assert.deepEqual(new Store(dir).readState(), { births: { coveredFrom: 1 } });
});

test('reads: every read of a pool is kept and merged by minute, old lines too (review D3)', () => {
  const dir = tmp();
  const s = new Store(dir);
  const D0 = Date.parse('2026-12-06T00:00:00Z') / 1000;
  const t = D0 + 3600;
  // The 20-minute read, an older line (no v): 400 transactions, 20 a minute; it reached the creation.
  const r1 = { pool: 'P', mint: 'M', dex: 'pump-fun', t, at: t + 1200, n: 400, ok: 400, full: true, limit: 1000, last: t + 1199, oldest: t, prof: Array.from({ length: 20 }, (_, m) => [m, 20]) };
  // The 8-hour read stopped at its page cap: 1000 transactions from 07:00 to 09:00, 25 a minute
  // for 40 minutes from 07:00, nothing known before 07:00.
  const r2 = {
    pool: 'P', mint: 'M', dex: 'pump-fun', t, at: t + 28800, n: 1000, ok: 1000, full: false, limit: 1000, last: t + 28000, oldest: t + 21600,
    prof: Array.from({ length: 40 }, (_, m) => [360 + m, 25]), v: 2, pages: 1, from: t + 21600, newest: 'x', newestT: t + 28000,
  };
  s.addReads('2026-12-06', [r1, r2]);
  const m = s.reads.get('P');
  assert.equal(m.reads, 2);
  assert.deepEqual(m.spans, [[t, t + 1200], [t + 21600, t + 28800]]);
  assert.equal(m.prof.reduce((x, [, n]) => x + n, 0), 1400);
  assert.equal(m.at, t + 28800);
  const again = new Store(dir);
  again.loadReads(['2026-12-06']);
  assert.deepEqual(again.reads.get('P').prof, m.prof);
  assert.equal(again.poolReads.get('P').length, 2);
  // The day counts both reads (before: only the latest, 1000); the span no read covers (01:20 to
  // 07:00) is not drawn: only measured transactions give light.
  const { tokens } = buildTokens([{ pool: 'P', mint: 'M', dex: 'pump-fun', t, quote: SOL, sym: 'M', name: 'M', img: null, cgId: null }], { day: '2026-12-06' });
  const { model } = buildDay({ day: '2026-12-06', tokens, reads: again.reads, nowS: D0 + 86400 + 7200, complete: true });
  assert.equal(model.tx[0], 1400);
  assert.equal(model.capped[0], 1);
  const bins = new Map();
  for (let k = 0; k < model.act[0].length; k += 2) bins.set(model.act[0][k], model.act[0][k + 1]);
  assert.equal(bins.get(0), 100);
  assert.equal(bins.get(4), undefined); // 01:20 to 01:25: unknown, unlit
  assert.equal(bins.get(71), undefined); // 06:55 to 07:00
  assert.equal(bins.get(72), 125); // 07:00, read
  assert.equal(bins.get(80), undefined); // 07:40 on: read, quiet
});

test('mint ages: numbers, null and {t, via} objects are kept; anything else is not', () => {
  const dir = tmp();
  const s = new Store(dir);
  assert.equal(s.setMintAge('a', { t: 1796515000, via: 'signatures' }), true);
  assert.equal(s.setMintAge('a', { t: 1796515000, via: 'signatures' }), false);
  assert.equal(s.setMintAge('b', { t: 1796600000, via: 'signatures', open: true, before: 'sig' }), true);
  assert.equal(s.setMintAge('c', { t: 1796515000, via: 'pools' }), true);
  assert.equal(s.setMintAge('d', { t: null, via: 'signatures' }), true);
  assert.equal(s.setMintAge('e', { t: 'x', via: 'signatures' }), false);
  assert.equal(s.setMintAge('f', { t: 1 }), false);
  s.flush();
  const again = new Store(dir);
  assert.deepEqual(again.mintAge.get('b'), { t: 1796600000, via: 'signatures', open: true, before: 'sig' });
  assert.deepEqual([...again.mintAge.keys()].sort(), ['a', 'b', 'c', 'd']);
});

test('trade ends: one line a pool, the last line wins; loaded with the reads, dropped by forget', () => {
  const dir = tmp();
  const warnings = [];
  const s = new Store(dir, { log: { warn: (...m) => warnings.push(m.join(' ')), info() {}, error() {} } });
  assert.ok(fs.existsSync(path.join(dir, 'ends')));
  const a = { pool: 'P', mint: 'M', dex: 'pump-fun', via: 'vault', at: 20, last: 100, lastKnown: true, past: false, pastKnown: true };
  const c = { pool: 'Q', mint: 'N', dex: 'pumpswap', error: 'gave up' };
  s.addEnds('2026-12-06', [a, c]);
  assert.equal(s.ends.get('P').last, 100);
  assert.equal(s.ends.get('Q').error, 'gave up');
  // A later line replaces it, whatever its read time.
  s.addEnds('2026-12-06', [{ ...a, at: 10, last: 90 }]);
  assert.equal(s.ends.get('P').last, 90);
  const file = path.join(dir, 'ends', '2026-12-06.jsonl');
  const lines = [];
  readJsonl(file, (e) => lines.push(e));
  assert.deepEqual(lines.map((e) => [e.pool, e.last ?? null]), [['P', 100], ['Q', null], ['P', 90]]);
  assert.throws(() => s.addEnds('../x', [a]), /bad day/);

  // A fresh store loads them with the day's reads; a half line left by a crash is skipped.
  fs.appendFileSync(file, '{"pool":"R","via');
  const again = new Store(dir, { log: { warn: (...m) => warnings.push(m.join(' ')), info() {}, error() {} } });
  assert.equal(again.ends.size, 0);
  again.loadReads(['2026-12-07']);
  assert.equal(again.ends.size, 0);
  again.loadReads(['2026-12-06']);
  assert.deepEqual([...again.ends.keys()].sort(), ['P', 'Q']);
  assert.equal(again.ends.get('P').last, 90);
  assert.match(warnings.at(-1), /skipped 1 unreadable/);
  // The next line starts on a new line.
  again.addEnds('2026-12-06', [{ ...a, last: 80 }]);
  const after = [];
  assert.equal(readJsonl(file, (e) => after.push(e.pool)), 1);
  assert.deepEqual(after, ['P', 'Q', 'P', 'P']);
  assert.equal(again.ends.get('P').last, 80);

  again.forget('2026-12-06');
  assert.equal(again.ends.size, 0);
  // Lines added to a day not loaded go too.
  const fresh = new Store(dir);
  fresh.addEnds('2026-12-07', [{ ...a, pool: 'S' }]);
  assert.equal(fresh.ends.get('S').pool, 'S');
  fresh.forget('2026-12-07');
  assert.equal(fresh.ends.size, 0);
  // The day builds with them.
  const D0 = Date.parse('2026-12-06T00:00:00Z') / 1000;
  const t = D0 + 3600;
  const { tokens } = buildTokens([{ pool: 'P', mint: 'M', dex: 'pump-fun', t, quote: SOL, sym: 'M', name: 'M', img: null, cgId: null }], { day: '2026-12-06' });
  const store = new Store(dir);
  store.addReads('2026-12-06', [{ pool: 'P', mint: 'M', dex: 'pump-fun', t, at: D0 + 90000, n: 2, ok: 2, full: true, limit: 1000, last: t + 600, oldest: t, prof: [[0, 1], [10, 1]] }]);
  store.loadReads(['2026-12-06']);
  store.addEnds('2026-12-06', [{ ...a, last: t + 30 }]);
  const { model } = buildDay({ day: '2026-12-06', tokens, reads: store.reads, ends: store.ends, nowS: D0 + 93600, complete: true });
  assert.deepEqual([model.tx[0], model.end[0], model.stats.ends.pools], [1, Math.floor((t + 30 - D0) / 6), 1]);
});

test('trade ends: the record of a finished day is written whole; the complete marker is read back', () => {
  const dir = tmp();
  const s = new Store(dir);
  const record = { day: '2026-12-06', at: '2026-12-07T12:00:00Z', pools: 2, lines: 1, empty: 0, failed: 1, unread: 0, forced: ['ends'], fellBack: [['P', 'M', 'pump-fun', 'failed']] };
  s.writeEndsRecord('2026-12-06', record);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ends', '2026-12-06.fallback.json'), 'utf8')), record);
  // Not a day file of the ends: loading the day's lines ignores it.
  assert.deepEqual(s.listDayFiles('ends'), []);
  s.loadReads(['2026-12-06']);
  assert.equal(s.ends.size, 0);
  assert.throws(() => s.writeEndsRecord('../x', record), /bad day/);
  // The complete marker: what was recorded as the day was finished; null when there is none.
  assert.equal(s.completeInfo('2026-12-06'), null);
  s.markComplete('2026-12-06', { born: 3, read: 3, ends: { pools: 2, lines: 1 }, forced: ['ends'] });
  const m = s.completeInfo('2026-12-06');
  assert.deepEqual([m.born, m.ends, m.forced], [3, { pools: 2, lines: 1 }, ['ends']]);
  assert.match(m.at, /^\d{4}-\d{2}-\d{2}T/);
  fs.writeFileSync(path.join(dir, 'days', '2026-12-06', 'complete'), '');
  assert.equal(s.isComplete('2026-12-06'), true);
  assert.equal(s.completeInfo('2026-12-06'), null);
  assert.equal(s.completeInfo('../x'), null);
});
