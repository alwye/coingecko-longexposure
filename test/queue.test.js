import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { renderOg, renderToken } from '../src/render/index.js';
import { createRenderQueue, modelKey } from '../src/render/queue.js';

const fixture = (f) => JSON.parse(fs.readFileSync(new URL(`fixtures/${f}`, import.meta.url), 'utf8'));
const model = fixture('day-sample.json');
const names = fixture('names-sample.json');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('worker renders match direct renders; the same job is shared; bad jobs reject', async () => {
  const q = createRenderQueue({ size: 2 });
  try {
    const i = model.end.findIndex((e) => e >= 0);
    const a = q.renderJob('og', { model });
    const b = q.renderJob('og', { model });
    assert.equal(a, b, 'one render for the same job');
    const [og, tok] = await Promise.all([a, q.renderJob('token', { model, names, index: i })]);
    assert.ok(Buffer.isBuffer(og));
    assert.equal(sha(og), sha(renderOg(model)));
    assert.equal(sha(tok), sha(renderToken(model, names, i)));
    await assert.rejects(q.renderJob('nope', { model }), /unknown render kind/);
    await assert.rejects(q.renderJob('token', { model, names }), /integer index/);
    await assert.rejects(q.renderJob('token', { model, names, index: model.n + 5 }), /no token/);
    await assert.rejects(q.renderJob('og', {}), /day model/);
    // A worker that no longer holds the model asks for it again.
    const again = await q.renderJob('token', { model, names, index: i + 1 < model.n ? i + 1 : i });
    assert.ok(again.length > 1000);
    // The token's details reach the worker (its facts change with them).
    const detail = { lastTx: null, pools: [{ full: false }] };
    const withDetail = await q.renderJob('token', { model, names, index: i, detail });
    assert.equal(sha(withDetail), sha(renderToken(model, names, i, detail)));
    assert.notEqual(sha(withDetail), sha(tok));
    assert.equal(q.stats().queued, 0);
  } finally {
    await q.close();
  }
  await assert.rejects(q.renderJob('og', { model }), /closed/);
});

test('modelKey changes when the model is rebuilt', () => {
  assert.equal(modelKey(model), modelKey(JSON.parse(JSON.stringify(model))));
  assert.notEqual(modelKey(model), modelKey({ ...model, asOf: '2026-12-07T05:00:00Z' }));
  assert.notEqual(modelKey(model), modelKey({ ...model, stats: { ...model.stats, read: model.stats.read + 1 } }));
  // Rebuilt under the same asOf (new reads, new rules): the arrays it is drawn from differ.
  const end = [...model.end];
  end[7] = end[7] >= 0 ? end[7] + 1 : 5;
  assert.notEqual(modelKey(model), modelKey({ ...model, end }));
  assert.notEqual(modelKey(model), modelKey({ ...model, capped: model.end.map(() => 0) }));
  const act = model.act.map((a) => [...a]);
  const k = act.findIndex((a) => a.length);
  act[k][1] += 1;
  assert.notEqual(modelKey(model), modelKey({ ...model, act }));
});

test('a token card after an og card on the same worker still has its ticker (the og job sends no names)', async () => {
  const q = createRenderQueue({ size: 1 });
  try {
    const i = model.end.findIndex((e) => e >= 0);
    await q.renderJob('og', { model });
    const tok = await q.renderJob('token', { model, names, index: i });
    assert.equal(sha(tok), sha(renderToken(model, names, i)));
    const poster = q.renderJob('poster', { model, names });
    assert.ok((await poster).length > 1000);
  } finally {
    await q.close();
  }
});
