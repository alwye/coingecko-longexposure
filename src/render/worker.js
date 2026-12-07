// Render worker (worker_threads): keeps the last few day models it was sent and renders PNGs off the
// main thread. Messages in: { id, kind, key, index?, detail?, model?, names? }; a message without model
// refers to a model sent before under the same key. Out: { id, png } (an ArrayBuffer, transferred),
// { id, missing: true } when the key is not held, or { id, error }.
import { parentPort } from 'node:worker_threads';
import { renderOg, renderPoster, renderToken } from './index.js';

const MAX_MODELS = 3;
const models = new Map();

function hold(key, entry) {
  models.delete(key);
  models.set(key, entry);
  while (models.size > MAX_MODELS) models.delete(models.keys().next().value);
}

parentPort.on('message', (msg) => {
  const { id, kind, key } = msg;
  try {
    if (msg.model) hold(key, { model: msg.model, names: msg.names ?? null });
    const entry = models.get(key);
    if (!entry) { parentPort.postMessage({ id, missing: true }); return; }
    if (!msg.model && msg.names) entry.names = msg.names; // the model came with an og job, without names
    hold(key, entry);
    let buf;
    if (kind === 'poster') buf = renderPoster(entry.model, entry.names);
    else if (kind === 'og') buf = renderOg(entry.model);
    else if (kind === 'token') buf = renderToken(entry.model, entry.names, msg.index, msg.detail ?? null);
    else throw new Error(`unknown render kind: ${kind}`);
    const png = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    parentPort.postMessage({ id, png }, [png]);
  } catch (e) {
    parentPort.postMessage({ id, error: e && e.message ? e.message : String(e) });
  }
});
