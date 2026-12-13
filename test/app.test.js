import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { runningServer, createApp, createReplayApp } from '../src/app.js';
import { CACHE_DAYS } from '../src/days.js';
import { createServer } from '../src/routes.js';
import { writeBundle } from '../src/replay.js';
import { fx, DAY, TINY_PNG, fixtureDataDir } from './helpers/pipeline-day.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('runningServer: only a live process of this user holds the data folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-app-'));
  const pidFile = path.join(dir, 'server.pid');
  assert.equal(runningServer(dir), null); // no pid file
  fs.writeFileSync(pidFile, `${process.pid}\n`);
  assert.equal(runningServer(dir), process.pid);
  fs.writeFileSync(pidFile, 'not a pid\n');
  assert.equal(runningServer(dir), null);
  // A process that has exited.
  const gone = spawnSync(process.execPath, ['-e', '0']).pid;
  fs.writeFileSync(pidFile, `${gone}\n`);
  assert.equal(runningServer(dir), null);
  // A pid left from before a reboot that now names another user's process (pid 1 is root's): this
  // user cannot signal it (EPERM), so it is not a server on this folder.
  if (process.getuid?.() !== 0) {
    fs.writeFileSync(pidFile, '1\n');
    assert.equal(runningServer(dir), null);
  }
});

function get(port, pathname) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathname }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

test('live with an empty data folder still serves the recorded days of replay/, labelled as recorded', async () => {
  const rec = fixtureDataDir();
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-bundle-'));
  writeBundle(rec.dir, bundleDir);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-live-'));
  const noNetwork = async () => { throw new Error('no network in this test'); };
  const cg = { newPools: noNetwork, poolsMulti: noNetwork, get: noNetwork, usage: () => ({}), save() {} };
  const rpc = { call: noNetwork, capacity: () => 1, stats: () => ({ lanes: [] }), close() {} };
  const drawn = [];
  const renderer = { kind: 'stub', poster: async () => { drawn.push('poster'); return TINY_PNG; }, og: async () => { drawn.push('og'); return TINY_PNG; }, token: async (m, n, i, d) => { drawn.push(['token', i, d?.mint]); return TINY_PNG; }, waiting: () => 0 };
  const app = createApp({ dataDir, cg, rpc, renderer, bundleDir });
  assert.deepEqual(app.recorded(), [DAY]);
  const ctx = { mode: 'live', days: app.days, images: app.images, publicDir: path.join(ROOT, 'public'), fontsDir: path.join(ROOT, 'assets', 'fonts'), publicUrl: '', health: app.health, today: () => '2026-12-09', now: Date.now };
  const server = createServer(ctx);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const days = JSON.parse((await get(port, '/api/days')).body);
    assert.equal(days.mode, 'live');
    assert.deepEqual(days.days.map((d) => [d.day, d.complete]), [[DAY, true]]);
    // The day's bodies say replay: the page labels it as recorded data.
    const day = JSON.parse((await get(port, `/api/day/${DAY}`)).body);
    assert.equal(day.mode, 'replay');
    assert.equal(day.asOf, rec.model.asOf);
    assert.equal(JSON.parse((await get(port, `/api/day/${DAY}/names`)).body).mode, 'replay');
    const page = await get(port, `/d/${DAY}`);
    assert.equal(page.status, 200);
    assert.match(page.body.toString(), new RegExp(`/img/${DAY}-og\\.png`));
    const home = await get(port, '/');
    assert.match(home.body.toString(), /6 December 2026/);
    // Its images come from the bundle; nothing is drawn or written into the data folder.
    const poster = await get(port, `/img/${DAY}.png`);
    assert.equal(poster.status, 200);
    assert.deepEqual(poster.body, TINY_PNG);
    assert.equal(poster.headers['cache-control'], 'public, max-age=3600');
    const token = JSON.parse((await get(port, `/api/token/${fx.picks.grad}`)).body);
    assert.equal(token.day, DAY);
    assert.equal(token.capped, true);
    // A token image gets the token's payload.
    assert.equal((await get(port, `/img/t/${fx.picks.grad}.png`)).status, 200);
    assert.deepEqual(drawn, [['token', rec.names.mint.indexOf(fx.picks.grad), fx.picks.grad]]);
    assert.equal(fs.existsSync(path.join(dataDir, 'days', DAY)), false);
    const health = JSON.parse((await get(port, '/healthz')).body);
    assert.deepEqual(health.days.map((d) => [d.day, d.recorded]), [[DAY, true]]);
  } finally {
    server.close();
    await app.images.close();
  }
});

test('live without a bundle: only the data folder', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-live-'));
  const app = createApp({ dataDir, cg: {}, rpc: {}, bundleDir: path.join(dataDir, 'no-replay') });
  assert.deepEqual(app.recorded(), []);
  assert.deepEqual(app.days.list(), []);
});

test('replay keeps every recorded day: load() reads them all before the server listens; live keeps 4', () => {
  const { dir } = fixtureDataDir();
  const all = [DAY, '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
  for (const d of all.slice(1)) fs.cpSync(path.join(dir, 'days', DAY), path.join(dir, 'days', d), { recursive: true });
  const app = createReplayApp({ dir });
  assert.equal(app.source, 'data folder');
  assert.equal(app.days.keep, Infinity);
  assert.deepEqual(app.load().map((d) => [d.day, d.ok]), all.map((d) => [d, true]));
  assert.deepEqual([...app.days.cache.keys()], all);

  // A replay bundle keeps every day it reads too.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-bundle-'));
  writeBundle(dir, out);
  const bundled = createReplayApp({ dir: out });
  assert.equal(bundled.source, 'bundle');
  assert.deepEqual(bundled.load().map((d) => [d.day, d.ok]), all.map((d) => [d, true]));
  assert.equal(bundled.days.entries.size, all.length);

  const live = createApp({ dataDir: dir, cg: {}, rpc: {}, bundleDir: path.join(dir, 'no-replay') });
  assert.equal(live.days.keep, CACHE_DAYS);
});
