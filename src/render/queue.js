// Renders off the request path: a small pool of worker threads (worker.js) behind a priority queue.
//   renderJob(kind, args) -> Promise<Buffer>   kind 'poster' | 'og' | 'token';
//   args { model, names, index, detail }: detail (token only, optional) is the token's /api/token payload.
// Token cards go first (someone is waiting for them), then og cards, then posters. The same job asked
// for twice while queued or running shares one render. Each worker keeps the last few models it was
// sent, so a burst of token cards for one day sends the model once per worker.
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { modelKey } from './index.js';

export { modelKey };

const PRIORITY = { token: 0, og: 1, poster: 2 };

const defaultSize = () => Math.max(1, Math.min(2, (os.availableParallelism?.() ?? os.cpus().length) - 1));

export function createRenderQueue({ size = defaultSize(), maxQueued = 500 } = {}) {
  const workerUrl = new URL('./worker.js', import.meta.url);
  const workers = [];
  const queue = [];
  const shared = new Map();
  let seq = 0;
  let closed = false;

  function spawn() {
    // keys: the models the worker holds, model key -> whether it holds the day's names with it.
    const wk = { w: new Worker(workerUrl), job: null, keys: new Map() };
    wk.w.unref();
    wk.w.on('message', (msg) => onMessage(wk, msg));
    wk.w.on('error', (err) => onCrash(wk, err));
    wk.w.on('exit', (code) => { if (!closed) onCrash(wk, new Error(`render worker exited (${code})`)); });
    return wk;
  }

  function onCrash(wk, err) {
    const i = workers.indexOf(wk);
    if (i < 0) return;
    workers.splice(i, 1);
    if (wk.job) wk.job.reject(err);
    wk.job = null;
    if (!closed) { workers.push(spawn()); pump(); }
  }

  // A model goes to a worker once; the names go with it, or later when a job needs them and the
  // worker got the model from an og job (which has none).
  function send(wk, job, withModel) {
    wk.job = job;
    wk.w.ref();
    const msg = { id: job.id, kind: job.kind, key: job.mkey, index: job.index, detail: job.detail };
    const held = wk.keys.get(job.mkey);
    job.sentModel = withModel || held === undefined;
    if (job.sentModel) { msg.model = job.model; msg.names = job.names; }
    else if (!held && job.names) msg.names = job.names;
    job.sentNames = !!msg.names;
    wk.w.postMessage(msg);
  }

  function onMessage(wk, msg) {
    const job = wk.job;
    if (!job || msg.id !== job.id) return;
    if (msg.missing) { wk.keys.delete(job.mkey); send(wk, job, true); return; }
    wk.job = null;
    wk.w.unref();
    if (msg.png) {
      const named = job.sentNames || (!job.sentModel && wk.keys.get(job.mkey) === true);
      wk.keys.delete(job.mkey);
      wk.keys.set(job.mkey, named);
      if (wk.keys.size > 3) wk.keys.delete(wk.keys.keys().next().value);
      job.resolve(Buffer.from(msg.png));
    } else job.reject(new Error(msg.error || 'render failed'));
    pump();
  }

  function pump() {
    while (queue.length) {
      const idle = workers.filter((w) => !w.job);
      if (!idle.length) return;
      queue.sort((a, b) => a.pri - b.pri || a.seq - b.seq);
      const job = queue.shift();
      const wk = idle.find((w) => w.keys.has(job.mkey)) || idle[0];
      send(wk, job, false);
    }
  }

  for (let i = 0; i < size; i++) workers.push(spawn());

  function renderJob(kind, args = {}) {
    if (closed) return Promise.reject(new Error('render queue closed'));
    if (!(kind in PRIORITY)) return Promise.reject(new Error(`unknown render kind: ${kind}`));
    const { model, names = null, index, detail = null } = args;
    if (!model || !Array.isArray(model.born)) return Promise.reject(new Error('renderJob: a day model is required'));
    if (kind === 'token' && !Number.isInteger(index)) return Promise.reject(new Error('renderJob: token needs an integer index'));
    const mkey = modelKey(model);
    const skey = `${kind}|${mkey}|${kind === 'token' ? `${index}|${detail ? JSON.stringify(detail) : ''}` : ''}`;
    if (shared.has(skey)) return shared.get(skey);
    if (queue.length >= maxQueued) return Promise.reject(new Error('render queue full'));
    const p = new Promise((resolve, reject) => {
      queue.push({ id: ++seq, seq, pri: PRIORITY[kind], kind, mkey, model, names: kind === 'og' ? null : names, index, detail: kind === 'token' ? detail : null, resolve, reject });
    }).finally(() => shared.delete(skey));
    shared.set(skey, p);
    pump();
    return p;
  }

  async function close() {
    closed = true;
    for (const job of queue.splice(0)) job.reject(new Error('render queue closed'));
    await Promise.all(workers.splice(0).map((wk) => {
      if (wk.job) wk.job.reject(new Error('render queue closed'));
      return wk.w.terminate();
    }));
  }

  const stats = () => ({ workers: workers.length, busy: workers.filter((w) => w.job).length, queued: queue.length });

  return { renderJob, close, stats };
}

let defaultQueue = null;

/** Render on the shared pool (created on first use). */
export function renderJob(kind, args) {
  defaultQueue ||= createRenderQueue();
  return defaultQueue.renderJob(kind, args);
}

/** Stop the shared pool (tests, shutdown). */
export async function closeRenderQueue() {
  const q = defaultQueue;
  defaultQueue = null;
  if (q) await q.close();
}

export function renderQueueStats() {
  return defaultQueue ? defaultQueue.stats() : { workers: 0, busy: 0, queued: 0 };
}
