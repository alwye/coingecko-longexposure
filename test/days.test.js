import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { FileDays, BundleDays, LayeredDays, ImageFiles, served, gzipOf, IMAGE_RENDER, CACHE_DAYS } from '../src/days.js';
import { writeBundle, bundleBytes } from '../src/replay.js';
import { fx, DAY, TINY_PNG, fixtureDataDir, fixtureDay } from './helpers/pipeline-day.js';
import { Store } from '../src/store.js';

const P = fx.picks;

test('served bodies start with attribution, attributionUrl and mode', () => {
  const s = served({ mode: 'live', day: DAY, attribution: 'x', n: 1 }, 'replay');
  assert.deepEqual(Object.keys(s.obj), ['attribution', 'attributionUrl', 'mode', 'day', 'n']);
  assert.equal(s.obj.mode, 'replay');
  assert.equal(s.obj.attribution, 'Powered by Coingecko API');
  assert.match(s.etag, /^"[A-Za-z0-9_-]{22}"$/);
  assert.equal(served({ day: DAY }, 'replay').etag, served({ day: DAY }, 'replay').etag);
});

test('FileDays: list, latest complete, token, find', () => {
  const { dir, names } = fixtureDataDir();
  const days = new FileDays(dir, { mode: 'live' });
  assert.deepEqual(days.list(), [{ day: DAY, complete: true, born: 10, asOf: '2026-12-07T05:00:00Z' }]);
  assert.equal(days.latestComplete(), DAY);
  const e = days.get(DAY);
  assert.equal(e.model.obj.complete, true);
  assert.equal(e.model.obj.mode, 'live');
  assert.equal(days.get('2026-12-05'), null);
  assert.equal(days.get('../../etc'), null);

  const t = days.token(P.grad);
  assert.equal(t.mint, P.grad);
  assert.equal(t.day, DAY);
  assert.equal(days.token(P.migration), null); // left out of the day

  const i = names.mint.indexOf(P.partial);
  const sym = names.sym[i];
  // Exact mint first; tickers with or without $; name prefixes.
  assert.deepEqual(days.find(P.partial).map((m) => m.mint), [P.partial]);
  assert.ok(days.find(`$${sym}`).some((m) => m.mint === P.partial));
  assert.ok(days.find(sym.toUpperCase()).some((m) => m.mint === P.partial));
  const name = names.name[i];
  assert.ok(days.find(name.slice(0, 3)).some((m) => m.mint === P.partial));
  // Ticker prefixes, after the exact tickers.
  const k = names.sym.findIndex((s) => s.length > 3);
  const hits = days.find(names.sym[k].slice(0, 2));
  assert.ok(hits.some((m) => m.mint === names.mint[k]));
  assert.ok(days.find(names.sym[k])[0].sym.toLowerCase() === names.sym[k].toLowerCase());
  assert.deepEqual(Object.keys(days.find(P.partial)[0]), ['day', 'index', 'mint', 'sym', 'name', 'tx', 'capped', 'group', 'born']);
  // born: the token's birth in tenths of a minute of its day, as in the day model.
  assert.equal(days.find(P.partial)[0].born, e.model.obj.born[i]);
  assert.ok(Number.isInteger(days.find(P.partial)[0].born));
  // capped: the count is a floor (a read of one of its pools stopped early).
  assert.equal(days.find(P.partial)[0].capped, true);
  assert.equal(days.find(P.quick)[0].capped, false);
  assert.deepEqual(days.find('   '), []);
  assert.ok(days.find('a', 3).length <= 3);
});

test('FileDays: a rewritten day is read again; files of different builds wait for the next read', () => {
  const { dir, store } = fixtureDataDir({ complete: false });
  const days = new FileDays(dir, { mode: 'live' });
  const first = days.get(DAY);
  assert.equal(first.complete, false);
  assert.equal(days.latestComplete(), null);
  // A later build: day.json written, names.json not yet.
  const later = fixtureDay({ nowS: Date.parse('2026-12-07T05:10:00Z') / 1000, complete: false });
  store.writeDay(DAY, { 'day.json': later.model });
  assert.equal(days.get(DAY).asOf, first.asOf);
  store.writeDay(DAY, { 'names.json': later.names, 'tokens.json': later.details });
  assert.equal(days.get(DAY).asOf, '2026-12-07T05:10:00Z');
  store.markComplete(DAY);
  assert.equal(days.get(DAY).complete, true);
  assert.equal(days.latestComplete(), DAY);
});

// The fixture day copied under more dates: a data folder of len days, oldest first.
function moreDays(dir, len) {
  const all = Array.from({ length: len }, (_, i) => `2026-12-${String(6 + i).padStart(2, '0')}`);
  for (const d of all.slice(1)) fs.cpSync(path.join(dir, 'days', DAY), path.join(dir, 'days', d), { recursive: true });
  return all;
}

test('FileDays: live keeps the newest 4 days used; keep: Infinity keeps every day loadAll read', () => {
  const { dir } = fixtureDataDir();
  const all = moreDays(dir, 7);
  const live = new FileDays(dir, { mode: 'live' });
  assert.equal(live.keep, CACHE_DAYS);
  assert.equal(CACHE_DAYS, 4);
  assert.deepEqual(live.loadAll().map((d) => d.day), all);
  assert.deepEqual([...live.cache.keys()], all.slice(-CACHE_DAYS));

  const replay = new FileDays(dir, { mode: 'replay', keep: Infinity });
  const loaded = replay.loadAll();
  assert.deepEqual(loaded.map((d) => [d.day, d.ok]), all.map((d) => [d, true]));
  assert.ok(loaded.every((d) => Number.isInteger(d.ms) && d.ms >= 0));
  assert.equal(replay.cache.size, all.length);
  // After the load, no request reads a day file again: pages, the day list, search and tokens.
  let reads = 0;
  const read = replay.read.bind(replay);
  replay.read = (d) => {
    reads++;
    return read(d);
  };
  for (const d of [...all].reverse()) assert.equal(replay.get(d).day, d);
  assert.equal(replay.list().length, all.length);
  assert.ok(replay.find('a').length > 0);
  assert.equal(replay.token(P.grad).mint, P.grad);
  assert.equal(reads, 0);
  // A day rewritten on disk is still read again.
  const later = JSON.parse(fs.readFileSync(path.join(dir, 'days', all[0], 'complete'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'days', all[0], 'complete'), JSON.stringify({ ...later, again: true }));
  assert.equal(replay.get(all[0]).day, all[0]);
  assert.equal(reads, 1);
});

test('FileDays.loadAll: a day whose files do not read is reported and not kept', () => {
  const { dir } = fixtureDataDir();
  fs.mkdirSync(path.join(dir, 'days', '2026-12-07'));
  fs.writeFileSync(path.join(dir, 'days', '2026-12-07', 'day.json'), '{');
  const days = new FileDays(dir, { mode: 'replay', keep: Infinity });
  assert.deepEqual(days.loadAll().map((d) => [d.day, d.ok]), [[DAY, true], ['2026-12-07', false]]);
  assert.deepEqual([...days.cache.keys()], [DAY]);
});

test('writeBundle: complete days only, gzipped, the same bytes each time, read back by BundleDays', () => {
  const { dir } = fixtureDataDir();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-bundle-'));
  const r = writeBundle(dir, out);
  assert.equal(r.days.length, 1);
  assert.deepEqual(fs.readdirSync(out).sort(), [`${DAY}.json.gz`, `${DAY}.og.png`, `${DAY}.poster.png`]);
  assert.equal(r.total, bundleBytes(out));
  const gz = fs.readFileSync(path.join(out, `${DAY}.json.gz`));
  writeBundle(dir, out);
  assert.deepEqual(fs.readFileSync(path.join(out, `${DAY}.json.gz`)), gz);
  assert.equal(JSON.parse(zlib.gunzipSync(gz)).version, 1);

  const files = new FileDays(dir, { mode: 'replay' });
  const bundle = new BundleDays(out, { mode: 'replay' });
  assert.deepEqual(bundle.list(), files.list());
  // The same bytes and ETags as served from the data folder.
  assert.deepEqual(bundle.get(DAY).model.buf, files.get(DAY).model.buf);
  assert.equal(bundle.get(DAY).names.etag, files.get(DAY).names.etag);
  assert.deepEqual(bundle.token(P.grad), files.token(P.grad));
  assert.deepEqual(bundle.find('a'), files.find('a'));
  assert.deepEqual(bundle.image(DAY, 'poster').buf, TINY_PNG);
  assert.equal(bundle.image(DAY, 'nope'), null);

  // A day still being read is left out unless asked for.
  const partial = fixtureDataDir({ complete: false });
  const out2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-bundle-'));
  assert.equal(writeBundle(partial.dir, out2).days.length, 0);
  assert.equal(writeBundle(partial.dir, out2, { includePartial: true }).days[0].complete, false);
});

test('writeBundle: past the cap the older posters are left out, never the newest day\'s', () => {
  const { dir } = fixtureDataDir();
  // A second, older day with the same files, its images recorded as drawn from its build.
  fs.cpSync(path.join(dir, 'days', DAY), path.join(dir, 'days', '2026-12-05'), { recursive: true });
  const asOf = JSON.parse(fs.readFileSync(path.join(dir, 'days', DAY, 'day.json'), 'utf8')).asOf;
  fs.writeFileSync(path.join(dir, 'days', '2026-12-05', 'images.json'), JSON.stringify({ poster: { asOf, bytes: TINY_PNG.length, render: IMAGE_RENDER }, og: { asOf, bytes: TINY_PNG.length, render: IMAGE_RENDER } }));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-bundle-'));
  const full = writeBundle(dir, out);
  assert.deepEqual(full.postersLeftOut, []);
  const r = writeBundle(dir, out, { maxBytes: full.total - 1 });
  assert.deepEqual(r.postersLeftOut, ['2026-12-05']);
  assert.equal(fs.existsSync(path.join(out, '2026-12-05.poster.png')), false);
  assert.equal(fs.existsSync(path.join(out, `${DAY}.poster.png`)), true);
  assert.equal(r.total, full.total - TINY_PNG.length);
  assert.deepEqual(r.days.find((d) => d.day === '2026-12-05').files.map((f) => f.file), ['2026-12-05.json.gz', '2026-12-05.og.png']);
  // The day is still served, with its og image; the poster is rendered when asked.
  const bundle = new BundleDays(out);
  assert.equal(bundle.list().length, 2);
  assert.equal(bundle.image('2026-12-05', 'poster'), null);
  assert.deepEqual(bundle.image('2026-12-05', 'og').buf, TINY_PNG);
});

test('day images: one Buffer per file version, shared by every read; read again when the file changes', () => {
  const { dir, model } = fixtureDataDir();
  const days = new FileDays(dir, { mode: 'live' });
  const a = days.image(DAY, 'poster');
  const b = days.image(DAY, 'poster');
  assert.deepEqual(a.buf, TINY_PNG);
  assert.equal(a.buf, b.buf); // the same object: a slow download holds a reference, not a copy
  // Written by the old code (no images.json): newer than day.json, so drawn from this build.
  assert.equal(a.asOf, null);
  assert.equal(a.afterModel, true);
  assert.equal(days.image(DAY, 'nope'), null);
  assert.equal(days.image('../x', 'poster'), null);

  // A rebuild of day.json after the image: the image is from an older build.
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(dir, 'days', DAY, 'day.json'), later, later);
  assert.equal(days.image(DAY, 'poster').afterModel, false);

  // saveImage records the build; the cached Buffer is the one written.
  const png = Buffer.concat([TINY_PNG, Buffer.from('v2')]);
  assert.equal(days.saveImage(DAY, 'poster', png, model.asOf), true);
  const c = days.image(DAY, 'poster');
  assert.equal(c.buf, png);
  assert.equal(c.asOf, model.asOf);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'days', DAY, 'images.json'), 'utf8')), { poster: { asOf: model.asOf, bytes: png.length, render: IMAGE_RENDER } });
  // An image of an older build is not written over it.
  assert.equal(days.saveImage(DAY, 'poster', TINY_PNG, '2026-12-07T04:00:00Z'), false);
  assert.equal(days.image(DAY, 'poster').buf, png);
  // A newer one is; og is recorded beside the poster.
  assert.equal(days.saveImage(DAY, 'og', TINY_PNG, '2026-12-07T06:00:00Z'), true);
  assert.equal(days.image(DAY, 'og').asOf, '2026-12-07T06:00:00Z');
  assert.equal(days.image(DAY, 'poster').asOf, model.asOf);
  // A file replaced by other means (size differs from the record): its build is unknown.
  fs.writeFileSync(path.join(dir, 'days', DAY, 'poster.png'), TINY_PNG);
  const d = days.image(DAY, 'poster');
  assert.deepEqual(d.buf, TINY_PNG);
  assert.equal(d.asOf, null);

  // Recorded by older code (no render version, as on 7 to 11 Dec 2026, or another one): drawn again,
  // even though its asOf and size match and the file is newer than day.json.
  for (const render of [undefined, IMAGE_RENDER - 1]) {
    fs.writeFileSync(path.join(dir, 'days', DAY, 'images.json'), JSON.stringify({ og: { asOf: model.asOf, bytes: TINY_PNG.length, render } }));
    const e = days.image(DAY, 'og');
    assert.equal(e.asOf, null);
    assert.equal(e.afterModel, false);
  }
  // Drawn again, it is recorded with this version and counts as the build's.
  assert.equal(days.saveImage(DAY, 'og', TINY_PNG, model.asOf), true);
  assert.equal(days.image(DAY, 'og').asOf, model.asOf);
});

test('ImageFiles keeps the most recently used files up to its byte budget', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-img-'));
  const files = new ImageFiles(25);
  for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(dir, n), Buffer.alloc(10, n));
  const a = files.read(path.join(dir, 'a'));
  files.read(path.join(dir, 'b'));
  assert.equal(files.read(path.join(dir, 'a')), a); // a is now the most recent
  files.read(path.join(dir, 'c')); // 30 bytes: b goes
  assert.deepEqual([...files.map.keys()].map((f) => path.basename(f)), ['a', 'c']);
  assert.equal(files.bytes, 20);
  assert.equal(files.read(path.join(dir, 'missing')), null);
});

test('gzipOf: made once, off the main thread', async () => {
  const s = served({ day: DAY, filler: 'x'.repeat(5000) }, 'replay');
  const p = gzipOf(s);
  assert.equal(gzipOf(s), p);
  const gz = await p;
  assert.deepEqual(JSON.parse(zlib.gunzipSync(gz)), s.obj);
  assert.equal(await gzipOf(s), gz);
});

test('BundleDays: a damaged or unknown file is no day', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-bundle-'));
  fs.writeFileSync(path.join(out, '2026-12-05.json.gz'), 'not gzip');
  fs.writeFileSync(path.join(out, '2026-12-04.json.gz'), zlib.gzipSync(JSON.stringify({ version: 99 })));
  const b = new BundleDays(out);
  assert.deepEqual(b.list(), []);
  assert.equal(b.latestComplete(), null);
});

test('writeBundle copies a day image only when it was drawn from the bundled build', () => {
  const { dir, model } = fixtureDataDir();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-bundle-'));
  // A poster left in the bundle by an earlier snapshot.
  fs.writeFileSync(path.join(out, `${DAY}.poster.png`), TINY_PNG);
  // The poster was drawn from an older build; the og image from this one.
  fs.writeFileSync(path.join(dir, 'days', DAY, 'images.json'), JSON.stringify({ poster: { asOf: '2026-12-07T00:30:00Z', bytes: TINY_PNG.length, render: IMAGE_RENDER }, og: { asOf: model.asOf, bytes: TINY_PNG.length, render: IMAGE_RENDER } }));
  const r = writeBundle(dir, out);
  assert.deepEqual(r.days[0].files.map((f) => f.file), [`${DAY}.json.gz`, `${DAY}.og.png`]);
  assert.equal(fs.existsSync(path.join(out, `${DAY}.poster.png`)), false);
  assert.deepEqual(fs.readFileSync(path.join(out, `${DAY}.og.png`)), TINY_PNG);
  // The same build drawn by older code (images.json without the render version): not copied either.
  fs.writeFileSync(path.join(dir, 'days', DAY, 'images.json'), JSON.stringify({ poster: { asOf: model.asOf, bytes: TINY_PNG.length }, og: { asOf: model.asOf, bytes: TINY_PNG.length } }));
  assert.deepEqual(writeBundle(dir, out).days[0].files.map((f) => f.file), [`${DAY}.json.gz`]);
  assert.equal(fs.existsSync(path.join(out, `${DAY}.og.png`)), false);
  // Without images.json: an image older than day.json is another build's.
  fs.rmSync(path.join(dir, 'days', DAY, 'images.json'));
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(path.join(dir, 'days', DAY, 'og.png'), old, old);
  assert.deepEqual(writeBundle(dir, out).days[0].files.map((f) => f.file), [`${DAY}.json.gz`, `${DAY}.poster.png`]);
  assert.equal(fs.existsSync(path.join(out, `${DAY}.og.png`)), false);
});

// Live: a data folder plus the recorded days of a bundle.
function layered() {
  const rec = fixtureDataDir();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-bundle-'));
  writeBundle(rec.dir, out);
  const live = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-live-'));
  const files = new FileDays(live, { mode: 'live' });
  return { rec, out, live, files, days: new LayeredDays(files, new BundleDays(out, { mode: 'replay' })) };
}

test('LayeredDays: a recorded day the data folder does not have is served read only, labelled replay', () => {
  const { rec, live, days } = layered();
  assert.deepEqual(days.list().map((d) => [d.day, d.complete, d.born]), [[DAY, true, rec.model.stats.born]]);
  assert.equal(days.latestComplete(), DAY);
  assert.equal(days.recorded(DAY), true);
  const e = days.get(DAY);
  assert.equal(e.model.obj.mode, 'replay');
  assert.equal(e.names.obj.mode, 'replay');
  assert.equal(e.asOf, rec.model.asOf);
  assert.equal(days.token(P.grad).day, DAY);
  assert.equal(days.token(P.grad).capped, true);
  assert.ok(days.find(P.grad).some((m) => m.day === DAY && m.capped === true));
  assert.deepEqual(days.image(DAY, 'poster').buf, TINY_PNG);
  assert.equal(days.image(DAY, 'poster').asOf, rec.model.asOf);
  // An image drawn from the recorded build is not written into the data folder.
  assert.equal(days.saveImage(DAY, 'poster', TINY_PNG, rec.model.asOf), null);
  assert.equal(fs.existsSync(path.join(live, 'days', DAY)), false);
  assert.equal(days.get('2026-12-01'), null);
  assert.equal(days.get('nope'), null);
});

test('LayeredDays: a day in the data folder wins, unless it is still being built and the bundle has it complete', () => {
  const { live, files, days } = layered();
  const store = new Store(live);
  // Being built in the folder: the complete recorded day is served.
  const building = fixtureDay({ nowS: Date.parse('2026-12-06T20:00:00Z') / 1000, complete: false });
  store.writeDay(DAY, { 'day.json': building.model, 'names.json': building.names, 'tokens.json': building.details });
  assert.equal(days.recorded(DAY), true);
  assert.equal(days.get(DAY).model.obj.mode, 'replay');
  // The folder's own build is still drawn into the folder.
  assert.equal(days.saveImage(DAY, 'og', TINY_PNG, building.model.asOf), true);
  assert.deepEqual(files.image(DAY, 'og').buf, TINY_PNG);
  // Complete in the folder: the folder's day.
  const done = fixtureDay({ nowS: Date.parse('2026-12-07T06:00:00Z') / 1000, complete: true });
  store.writeDay(DAY, { 'day.json': done.model, 'names.json': done.names, 'tokens.json': done.details });
  store.markComplete(DAY, {});
  assert.equal(days.recorded(DAY), false);
  const e = days.get(DAY);
  assert.equal(e.model.obj.mode, 'live');
  assert.equal(e.asOf, '2026-12-07T06:00:00Z');
  assert.equal(days.image(DAY, 'poster'), null); // the folder has none yet
  assert.equal(days.saveImage(DAY, 'poster', TINY_PNG, e.asOf), true);
  assert.equal(days.image(DAY, 'poster').asOf, e.asOf);
  // A day only the folder has sits beside it.
  const next = fixtureDay({ complete: false });
  store.writeDay('2026-12-07', { 'day.json': { ...next.model, day: '2026-12-07' }, 'names.json': { ...next.names, day: '2026-12-07' }, 'tokens.json': { ...next.details, day: '2026-12-07' } });
  assert.deepEqual(days.list().map((d) => d.day), ['2026-12-07', DAY]);
  assert.equal(days.recorded('2026-12-07'), false);
});
