import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns';
import { Worker } from 'node:worker_threads';
import { blockNetwork, blockedCalls } from '../src/offline.js';

test('blockNetwork stops fetch, http, sockets and DNS for names, and can be undone', async () => {
  const restore = blockNetwork();
  try {
    await assert.rejects(fetch('https://example.com'), /replay: no network/);
    assert.throws(() => http.get('http://example.com'), /replay: no network/);
    assert.throws(() => net.connect(80, 'example.com'), /replay: no network/);
    assert.throws(() => new net.Socket().connect(80, '1.2.3.4'), /replay: no network/);
    assert.throws(() => dns.lookup('example.com', () => {}), /replay: no network/);
    assert.throws(() => dns.lookup('localhost.example.com', () => {}), /replay: no network/);
    // An IP literal is answered without a query.
    await new Promise((resolve, reject) => dns.lookup('127.0.0.1', (err, addr) => (err ? reject(err) : resolve(addr))));
    assert.ok(blockedCalls().attempts >= 6);
  } finally {
    restore();
  }
  assert.equal(typeof fetch, 'function');
});

test('localhost is the loopback address without a query, so HOST=localhost can listen', async () => {
  const restore = blockNetwork();
  try {
    const before = blockedCalls().attempts;
    const one = await new Promise((resolve, reject) => dns.lookup('localhost', (err, address, family) => (err ? reject(err) : resolve({ address, family }))));
    assert.deepEqual(one, { address: '127.0.0.1', family: 4 });
    const six = await new Promise((resolve, reject) => dns.lookup('localhost', { family: 6 }, (err, address, family) => (err ? reject(err) : resolve({ address, family }))));
    assert.deepEqual(six, { address: '::1', family: 6 });
    const all = await new Promise((resolve, reject) => dns.lookup('app.localhost', { all: true }, (err, list) => (err ? reject(err) : resolve(list))));
    assert.deepEqual(all, [{ address: '127.0.0.1', family: 4 }]);
    assert.deepEqual(await dns.promises.lookup('LOCALHOST'), { address: '127.0.0.1', family: 4 });
    assert.equal(blockedCalls().attempts, before);

    const server = http.createServer((req, res) => res.end('ok'));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, 'localhost', resolve);
    });
    assert.equal(server.address().address, '127.0.0.1');
    await new Promise((resolve) => server.close(resolve));
  } finally {
    restore();
  }
});

test('a worker started behind the block has no network of its own, and still runs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-offline-'));
  const file = path.join(dir, 'probe.mjs');
  fs.writeFileSync(file, [
    "import { parentPort, workerData } from 'node:worker_threads';",
    "import http from 'node:http';",
    'parentPort.on("message", async (msg) => {',
    '  const out = { msg, data: workerData, url: import.meta.url.endsWith("/probe.mjs") };',
    '  try { await fetch("http://127.0.0.1:9/"); out.fetch = "sent"; } catch (e) { out.fetch = e.message; }',
    '  try { http.get("http://127.0.0.1:9/"); out.http = "sent"; } catch (e) { out.http = e.message; }',
    '  parentPort.postMessage(out);',
    '});',
  ].join('\n'));
  const restore = blockNetwork();
  try {
    // As src/render/queue.js does: the named import, started from a file URL.
    const w = new Worker(new URL(`file://${file}`), { workerData: 7 });
    w.postMessage('sent before the worker loaded');
    const reply = await new Promise((resolve, reject) => {
      w.once('message', resolve);
      w.once('error', reject);
    });
    await w.terminate();
    assert.deepEqual(reply, { msg: 'sent before the worker loaded', data: 7, url: true, fetch: 'replay: no network', http: 'replay: no network' });
    // Code given as a string cannot be put behind the block.
    assert.throws(() => new Worker('1', { eval: true }), /replay: no network/);
  } finally {
    restore();
  }
});
