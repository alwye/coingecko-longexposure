// No network for this process: replay mode calls blockNetwork() before any other app module loads.
// Node built-ins only, so importing this file starts nothing.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import dns from 'node:dns';
import path from 'node:path';
import childProcess from 'node:child_process';
import workerThreads from 'node:worker_threads';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';

const blocked = { since: null, attempts: 0, lastAt: null, last: null };

// Attempts stopped since blockNetwork() was called: for /healthz.
export const blockedCalls = () => ({ ...blocked });

// localhost and its subdomains are the loopback address by definition (RFC 6761): answered without a
// query, so HOST=localhost works in replay.
const LOOPBACK_NAME = /^(?:[a-z0-9-]+\.)*localhost\.?$/i;

function loopback(options) {
  const family = typeof options === 'number' ? options : options?.family;
  const one = family === 6 || family === 'IPv6' ? { address: '::1', family: 6 } : { address: '127.0.0.1', family: 4 };
  return options && typeof options === 'object' && options.all ? [one] : one;
}

// Make every outbound call fail: fetch, WebSocket, http(s) request and get, net and tls connect, and
// the socket connect under them all, UDP sockets, DNS queries for names, and child processes. A DNS
// lookup of an IP literal or of localhost sends nothing and still answers, so the server can listen.
// Worker threads (a worker has its own copy of every module, so its own network) start with
// blockNetwork() run inside them before their own code loads. Returns a function that puts the
// originals back.
export function blockNetwork() {
  const fail = (what) => () => {
    blocked.attempts++;
    blocked.lastAt = Date.now();
    blocked.last = what;
    throw new Error('replay: no network');
  };
  const saved = [];
  const swap = (obj, key, fn) => {
    if (typeof obj?.[key] !== 'function') return;
    saved.push([obj, key, obj[key]]);
    obj[key] = fn;
  };
  const failFetch = fail('fetch');
  swap(globalThis, 'fetch', async () => failFetch());
  const failWs = fail('WebSocket');
  swap(globalThis, 'WebSocket', function WebSocket() { failWs(); });
  for (const [name, mod] of [['http', http], ['https', https]]) {
    swap(mod, 'request', fail(`${name}.request`));
    swap(mod, 'get', fail(`${name}.get`));
  }
  swap(net, 'connect', fail('net.connect'));
  swap(net, 'createConnection', fail('net.createConnection'));
  swap(tls, 'connect', fail('tls.connect'));
  swap(net.Socket.prototype, 'connect', fail('socket connect'));
  swap(dgram, 'createSocket', fail('dgram.createSocket'));
  for (const api of [dns, dns.promises]) {
    for (const key of Object.keys(api)) {
      if (!/^(lookup|lookupService|resolve\w*|reverse)$/.test(key)) continue;
      const original = api[key];
      const stop = fail(`dns.${key}`);
      if (key !== 'lookup') {
        swap(api, key, stop);
        continue;
      }
      const promises = api === dns.promises;
      swap(api, key, function lookup(host, ...rest) {
        if (net.isIP(String(host))) return original.call(this, host, ...rest);
        if (!LOOPBACK_NAME.test(String(host))) return stop();
        const answer = loopback(typeof rest[0] === 'function' ? undefined : rest[0]);
        if (promises) return Promise.resolve(answer);
        const callback = rest.find((a) => typeof a === 'function');
        process.nextTick(() => (Array.isArray(answer) ? callback(null, answer) : callback(null, answer.address, answer.family)));
        return {};
      });
    }
  }
  for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) swap(childProcess, key, fail(`child_process.${key}`));
  const RealWorker = workerThreads.Worker;
  const failWorker = fail('Worker');
  swap(workerThreads, 'Worker', function Worker(filename, options = {}) {
    // Code given as a string, or a data: URL, cannot be started behind the block.
    if (options?.eval || /^data:/i.test(String(filename))) failWorker();
    const href = filename instanceof URL ? filename.href : /^file:/i.test(String(filename)) ? String(filename) : pathToFileURL(path.resolve(String(filename))).href;
    const boot = `import(${JSON.stringify(import.meta.url)}).then((m) => { m.blockNetwork(); return import(${JSON.stringify(href)}); }).catch((e) => { process.nextTick(() => { throw e; }); });`;
    return new RealWorker(boot, { ...options, eval: true });
  });
  syncBuiltinESMExports();
  blocked.since ??= Date.now();
  return function restore() {
    for (const [obj, key, fn] of saved.reverse()) obj[key] = fn;
    syncBuiltinESMExports();
  };
}
