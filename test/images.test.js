// Images: which build an image was drawn from, where it is kept, and how many are drawn at once.
// A stand-in renderer writes the model's asOf and complete flag into the bytes it returns.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileDays, IMAGE_RENDER } from '../src/days.js';
import { Images, ImagesUnavailable, PARTIAL_IMAGE_MS, gate, imageEtag } from '../src/images.js';

const DAY = '2026-12-06';
// Real Solana addresses (32 bytes in base58).
const MINTS = ['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'];
const MIN = 60_000;

// A data folder with one day of three tokens, as the tracker writes it (no complete file until done).
function dataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lx-images-'));
}

let bump = 0;
function writeDay(dir, { asOf, complete }) {
  const d = path.join(dir, 'days', DAY);
  fs.mkdirSync(d, { recursive: true });
  const n = MINTS.length;
  const model = { day: DAY, complete, asOf, n, born: [0, 10, 20], end: [5, 20, 30], tx: [1, 2, 3], groups: ['pump'], group: [0, 0, 0], stats: { born: n } };
  const names = { day: DAY, asOf, mint: MINTS, sym: ['AAA', 'BBB', 'CCC'], name: ['a', 'b', 'c'] };
  const details = { day: DAY, asOf, born: [1, 2, 3] };
  // A distinct mtime for each build, as two minutes apart would give.
  const t = new Date(Date.now() + ++bump * 1000);
  for (const [f, v] of [['day.json', model], ['names.json', names], ['tokens.json', details]]) {
    fs.writeFileSync(path.join(d, f), JSON.stringify(v));
    fs.utimesSync(path.join(d, f), t, t);
  }
  if (complete) fs.writeFileSync(path.join(d, 'complete'), '{}');
  else fs.rmSync(path.join(d, 'complete'), { force: true });
}

function stubRenderer({ size = 0, hold = null } = {}) {
  const calls = [];
  const draw = (what, model, extra = '') => {
    const text = Buffer.from(`${what}|${model.asOf}|${model.complete}|${extra}`);
    return size ? Buffer.concat([text, Buffer.alloc(size)]) : text;
  };
  return {
    calls,
    kind: 'stub',
    poster: async (m) => { calls.push('poster'); return draw('poster', m); },
    og: async (m) => { calls.push('og'); return draw('og', m); },
    token: async (m, names, i) => { calls.push(`token ${i}`); if (hold) await hold(); return draw('token', m, i); },
    waiting: () => 0,
  };
}

const said = (out) => out.buf.toString('latin1').split('|').slice(0, 4).join('|');

test('a token image drawn while the day was being built is drawn again once the day is complete', async () => {
  const dir = dataDir();
  let now = Date.parse('2026-12-06T14:00:00Z');
  const r = stubRenderer();
  const images = new Images({ days: new FileDays(dir), dataDir: dir, renderer: r, now: () => now });
  writeDay(dir, { asOf: '2026-12-06T14:00:00Z', complete: false });
  const first = await images.token(MINTS[0]);
  assert.equal(said(first), 'token|2026-12-06T14:00:00Z|false|0');
  assert.equal(first.complete, false);
  assert.deepEqual([first.day, first.index, first.sym], [DAY, 0, 'AAA']);

  // The next build, two minutes later: the image is at most 15 minutes old, so it is reused.
  now += 2 * MIN;
  writeDay(dir, { asOf: '2026-12-06T14:02:00Z', complete: false });
  const again = await images.token(MINTS[0]);
  assert.equal(again.buf, first.buf);
  assert.equal(again.complete, false);
  assert.deepEqual(r.calls, ['token 0']);
  // Past 15 minutes it is drawn from the build being served.
  now += PARTIAL_IMAGE_MS;
  assert.equal(said(await images.token(MINTS[0])), 'token|2026-12-06T14:02:00Z|false|0');

  // The day is complete: drawn from the complete build, never served from the partial one.
  now = Date.parse('2026-12-07T01:30:00Z');
  writeDay(dir, { asOf: '2026-12-07T01:30:00Z', complete: true });
  const done = await images.token(MINTS[0]);
  assert.equal(said(done), 'token|2026-12-07T01:30:00Z|true|0');
  assert.equal(done.complete, true);
  assert.equal((await images.token(MINTS[0])).buf, done.buf);
  assert.equal(r.calls.length, 3);

  // Token images are kept in memory only: nothing under the day's folder.
  assert.deepEqual(fs.readdirSync(path.join(dir, 'days', DAY)).sort(), ['complete', 'day.json', 'names.json', 'tokens.json']);
  assert.equal(await images.token('not-a-mint'), null);
  assert.equal(await images.token('11111111111111111111111111111111'), null); // an address not born that day
});

test('day images: a complete day is served only from its own build; the day being built at most 15 minutes old', async () => {
  const dir = dataDir();
  let now = Date.parse('2026-12-06T14:00:00Z');
  const r = stubRenderer();
  const images = new Images({ days: new FileDays(dir), dataDir: dir, renderer: r, now: () => now });

  writeDay(dir, { asOf: 'A-2026-12-06T14:00:00Z', complete: false });
  const a = await images.day(DAY, 'poster');
  assert.equal(said(a), 'poster|A-2026-12-06T14:00:00Z|false|');
  assert.equal(a.complete, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'days', DAY, 'images.json'), 'utf8')).poster.asOf, 'A-2026-12-06T14:00:00Z');

  // Build B two minutes later: the poster of A is served (no-cache), not drawn again yet.
  now += 2 * MIN;
  writeDay(dir, { asOf: 'B-2026-12-06T14:02:00Z', complete: false });
  const b = await images.day(DAY, 'poster');
  assert.equal(said(b), said(a));
  assert.equal(b.complete, false);
  assert.deepEqual(r.calls, ['poster']);

  // When the kept one is 15 minutes old it is still served, and B is drawn in the background.
  // (The file's mtime is the render time; move it back.)
  const file = path.join(dir, 'days', DAY, 'poster.png');
  const old = new Date(now - PARTIAL_IMAGE_MS - 1000);
  fs.utimesSync(file, old, old);
  now += 1000;
  assert.equal(said(await images.day(DAY, 'poster')), said(a));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(r.calls, ['poster', 'poster']);
  assert.equal(said(await images.day(DAY, 'poster')), 'poster|B-2026-12-06T14:02:00Z|false|');

  // The day is complete (build C): the poster of B is not served for it; C is drawn first.
  writeDay(dir, { asOf: 'C-2026-12-07T01:30:00Z', complete: true });
  const c = await images.day(DAY, 'poster');
  assert.equal(said(c), 'poster|C-2026-12-07T01:30:00Z|true|');
  assert.equal(c.complete, true);
  const c2 = await images.day(DAY, 'poster');
  assert.equal(c2.buf, c.buf); // one Buffer for every response
  assert.equal(r.calls.length, 3);

  // A render of an older build finishing late does not replace the newer image.
  const entryB = { asOf: 'B-2026-12-06T14:02:00Z', model: { obj: { asOf: 'B-2026-12-06T14:02:00Z', complete: false } }, names: { obj: {} } };
  await images.renderDay(DAY, entryB, ['poster']);
  assert.equal(said(await images.day(DAY, 'poster')), 'poster|C-2026-12-07T01:30:00Z|true|');

  // An image file from before images.json, older than day.json: from another build, so drawn again.
  fs.rmSync(path.join(dir, 'days', DAY, 'images.json'));
  fs.utimesSync(file, old, old);
  await images.day(DAY, 'poster');
  assert.equal(r.calls.at(-1), 'poster');
  assert.equal(await images.day(DAY, 'banner'), null);
  assert.equal(await images.day('2026-12-05', 'poster'), null);
});

test('a complete day\'s image drawn by older code is drawn again, then served from the file', async () => {
  const dir = dataDir();
  const asOf = '2026-12-12T08:30:56Z';
  writeDay(dir, { asOf, complete: true });
  // As the data folder of 7 to 11 Dec 2026 has them: the same build, recorded with no render version.
  const old = Buffer.from('og|old credit');
  fs.writeFileSync(path.join(dir, 'days', DAY, 'og.png'), old);
  fs.writeFileSync(path.join(dir, 'days', DAY, 'images.json'), JSON.stringify({ og: { asOf, bytes: old.length } }));
  const r = stubRenderer();
  const images = new Images({ days: new FileDays(dir), dataDir: dir, renderer: r });
  const a = await images.day(DAY, 'og');
  assert.equal(said(a), `og|${asOf}|true|`);
  assert.equal(a.complete, true);
  assert.deepEqual(r.calls, ['og']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'days', DAY, 'images.json'), 'utf8')).og, { asOf, bytes: a.buf.length, render: IMAGE_RENDER });
  // Recorded with this version now: served as it is.
  assert.equal(said(await images.day(DAY, 'og')), `og|${asOf}|true|`);
  assert.deepEqual(r.calls, ['og']);
});

test('replay keeps drawn images in memory, and warm() draws what the recorded files lack', async () => {
  const dir = dataDir();
  writeDay(dir, { asOf: '2026-12-07T01:30:00Z', complete: true });
  const lines = [];
  const log = { info: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), error() {} };
  const r = stubRenderer();
  const images = new Images({ days: new FileDays(dir, { mode: 'replay' }), dataDir: null, mode: 'replay', renderer: r, log });
  await images.warm();
  assert.deepEqual(r.calls, ['poster', 'og']);
  assert.ok(lines.some((l) => /2026-12-06: drawing the poster/.test(l)));
  assert.ok(lines.some((l) => /2026-12-06: share card ready in/.test(l)));
  // Nothing written into the recorded folder.
  assert.equal(fs.existsSync(path.join(dir, 'days', DAY, 'poster.png')), false);
  const p = await images.day(DAY, 'poster');
  assert.equal(said(p), 'poster|2026-12-07T01:30:00Z|true|');
  assert.equal(p.complete, true);
  await images.warm();
  assert.equal(r.calls.length, 2);
});

test('token images stay within a byte budget in memory', async () => {
  const dir = dataDir();
  writeDay(dir, { asOf: '2026-12-07T01:30:00Z', complete: true });
  const r = stubRenderer({ size: 25_000_000 });
  const images = new Images({ days: new FileDays(dir), dataDir: dir, renderer: r });
  for (const mint of MINTS) await images.token(mint);
  const kept = images.status().kept;
  assert.equal(kept.tokenImages, 2);
  assert.ok(kept.bytes <= 64_000_000);
  // The oldest went; the newest is served without a render.
  await images.token(MINTS[2]);
  assert.equal(r.calls.length, 3);
});

test('token images are drawn one at a time with eight waiting; past that the answer is busy', async () => {
  const g = gate(1, 2, () => new ImagesUnavailable('busy'));
  const order = [];
  let open;
  const held = new Promise((resolve) => { open = resolve; });
  const job = (name) => g.run(async () => { order.push(`start ${name}`); await held; order.push(`end ${name}`); return name; });
  const jobs = [job('a'), job('b'), job('c')];
  await assert.rejects(job('d'), /busy/);
  assert.deepEqual(g.size(), { running: 1, waiting: 2 });
  open();
  assert.deepEqual(await Promise.all(jobs), ['a', 'b', 'c']);
  assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  assert.deepEqual(g.size(), { running: 0, waiting: 0 });

  // Through Images: renders of the same token share one job; others line up behind the gate.
  const dir = dataDir();
  writeDay(dir, { asOf: '2026-12-07T01:30:00Z', complete: true });
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const r = stubRenderer({ hold: () => wait });
  const images = new Images({ days: new FileDays(dir), dataDir: dir, renderer: r });
  const same = [images.token(MINTS[0]), images.token(MINTS[0]), images.token(MINTS[1])];
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(r.calls, ['token 0']);
  release();
  const [x, y, z] = await Promise.all(same);
  assert.equal(x.buf, y.buf);
  assert.equal(said(z), 'token|2026-12-07T01:30:00Z|true|1');
});

test('a render that fails is counted and not kept; the next request draws again', async () => {
  const dir = dataDir();
  writeDay(dir, { asOf: '2026-12-07T01:30:00Z', complete: true });
  let n = 0;
  const r = {
    kind: 'stub',
    poster: () => { n++; if (n === 1) throw new Error('boom'); return Buffer.from('ok'); },
    og: async () => 'not a png',
    token: async () => Buffer.from('t'),
    waiting: () => 0,
  };
  const images = new Images({ days: new FileDays(dir), dataDir: dir, renderer: r });
  await assert.rejects(images.day(DAY, 'poster'), /boom/);
  assert.equal(images.status().failed, 1);
  assert.equal(fs.existsSync(path.join(dir, 'days', DAY, 'poster.png')), false);
  assert.equal((await images.day(DAY, 'poster')).buf.toString(), 'ok');
  await assert.rejects(images.day(DAY, 'og'), /no PNG/);
  assert.equal(images.status().failed, 2);
  assert.equal(images.running.size, 0);
});

test('no renderer: images are unavailable, not an error', async () => {
  const dir = dataDir();
  writeDay(dir, { asOf: '2026-12-07T01:30:00Z', complete: true });
  const images = new Images({ days: new FileDays(dir), dataDir: dir });
  images.getRenderer = async () => null;
  await assert.rejects(images.day(DAY, 'poster'), ImagesUnavailable);
  await assert.rejects(images.token(MINTS[0]), ImagesUnavailable);
  assert.equal(images.status().failed, 0);
});

test('imageEtag: one hash per Buffer, by content', () => {
  const a = Buffer.from('png a');
  assert.equal(imageEtag(a), imageEtag(a));
  assert.equal(imageEtag(a), imageEtag(Buffer.from('png a')));
  assert.notEqual(imageEtag(a), imageEtag(Buffer.from('png b')));
  assert.match(imageEtag(a), /^"[A-Za-z0-9_-]{22}"$/);
});

test('scripts/draw-images.mjs draws the stale day images into the data folder, once', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fixtureDataDir, TINY_PNG } = await import('./helpers/pipeline-day.js');
  const { decodePng } = await import('../src/render/png.js');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const run = (...args) => spawnSync(process.execPath, ['scripts/draw-images.mjs', ...args], { cwd: root, encoding: 'utf8', timeout: 120_000 });
  assert.equal(run().status, 2);
  assert.equal(run(dataDir()).status, 2);
  // The day's images were drawn by older code (images.json records an older IMAGE_RENDER).
  const { dir, model } = fixtureDataDir();
  const side = path.join(dir, 'days', DAY, 'images.json');
  const old = { asOf: model.asOf, bytes: TINY_PNG.length, render: IMAGE_RENDER - 1 };
  fs.writeFileSync(side, JSON.stringify({ poster: old, og: old }));
  const first = run(dir);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Drew 2 images\./);
  const kept = JSON.parse(fs.readFileSync(side, 'utf8'));
  for (const [kind, w, h] of [['poster', 2400, 3000], ['og', 1200, 630]]) {
    const png = fs.readFileSync(path.join(dir, 'days', DAY, `${kind}.png`));
    assert.deepEqual(kept[kind], { asOf: model.asOf, bytes: png.length, render: IMAGE_RENDER });
    const img = decodePng(png);
    assert.deepEqual([img.w, img.h], [w, h]);
  }
  // A replay of the folder now serves them as they are: nothing left to draw.
  const days = new FileDays(dir, { mode: 'replay', keep: Infinity });
  const images = new Images({ days, dataDir: null, mode: 'replay', renderer: { poster() { throw new Error('drawn again'); }, og() { throw new Error('drawn again'); }, token() {}, waiting: () => 0 } });
  await images.warm();
  assert.equal(images.status().rendered, 0);
  assert.equal(images.status().failed, 0);
  const second = run(dir);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /Every complete day has its images\./);
});
