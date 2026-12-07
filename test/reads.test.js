import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { summarise, readPool, mergeReads, spanOf, isSettled, nextRead, readsDone, STAGES, SETTLE_S, LIMIT, WINDOW_S, PAGE_CAP } from '../src/reads.js';

// A real getSignaturesForAddress reply (see _source): the pool of a token born 03:30:16 on 6 Dec.
const sig = JSON.parse(fs.readFileSync(new URL('./fixtures/pipeline/signatures.json', import.meta.url), 'utf8'));
const ref = { pool: sig.pool, mint: sig.mint, dex: 'pump-fun', t: sig.poolCreatedAt };
const AT = Math.floor(Date.parse(sig.sentAt) / 1000);

const DAY_END = Date.parse('2026-12-07T00:00:00Z') / 1000;

test('summarise: newest successful transaction and per-minute counts from the pool creation', () => {
  const s = summarise(ref, sig.result, { at: AT, dayEnd: DAY_END, born: ref.t });
  assert.deepEqual(s, {
    pool: sig.pool, mint: sig.mint, dex: 'pump-fun', t: sig.poolCreatedAt, at: AT,
    n: 4, ok: 4, full: true, limit: LIMIT,
    last: 1796617419, oldest: 1796527816,
    prof: [[0, 3], [1493, 1]],
    v: 2, pages: 1, from: sig.poolCreatedAt,
    newest: sig.result[0].signature, newestT: 1796617419,
    // The day's newest is 03:30:21; the one at 04:23 on 7 Dec is after the hour after midnight.
    dayEnd: DAY_END, inLast: 1796527821, win: 0, winBurn: 0, winOpen: [],
  });
});

test('summarise: the hour after midnight, with signatures 23.5 to 25.5 h after birth left to check', () => {
  const born = DAY_END - 24 * 3600 + 1800; // 00:30 on the day
  const r = { pool: 'P', mint: 'M', dex: 'pump-fun', t: born };
  const sigs = [
    { signature: 'late', blockTime: DAY_END + WINDOW_S, err: null }, // 01:00: after the window
    { signature: 'burn?', blockTime: DAY_END + 600, err: null }, // 24 h 10 min after birth
    { signature: 'failed', blockTime: DAY_END + 300, err: { InstructionError: [0, 'x'] } },
    { signature: 'day', blockTime: DAY_END - 60, err: null },
  ];
  const s = summarise(r, sigs, { at: DAY_END + 4000, dayEnd: DAY_END, born });
  assert.equal(s.inLast, DAY_END - 60);
  assert.equal(s.win, 0);
  assert.deepEqual(s.winOpen, ['burn?']);
  // Born at 02:00, the same signature is 22 h 10 min old: it counts without a check.
  const s2 = summarise(r, sigs, { at: DAY_END + 4000, dayEnd: DAY_END, born: born + 5400 });
  assert.equal(s2.win, 1);
  assert.deepEqual(s2.winOpen, []);
});

test('summarise: failed transactions are not activity; a reply of `limit` signatures is not full', () => {
  const failed = sig.result.map((r, i) => (i === 0 ? { ...r, err: { InstructionError: [0, { Custom: 6001 }] } } : r));
  const s = summarise(ref, failed, { at: AT });
  assert.equal(s.n, 4);
  assert.equal(s.ok, 3);
  assert.equal(s.last, 1796527821);
  assert.deepEqual(s.prof, [[0, 3]]);
  assert.equal(summarise(ref, sig.result, { at: AT, limit: 4 }).full, false);
  const none = summarise(ref, [], { at: AT });
  assert.equal(none.last, null);
  assert.equal(none.full, true);
  assert.deepEqual(none.prof, []);
});

test('readPool asks for 1000 confirmed signatures at the given priority', async () => {
  const calls = [];
  const call = async (method, params, opts) => {
    calls.push({ method, params, opts });
    return sig.result;
  };
  const s = await readPool(call, ref, { priority: 2, nowS: () => AT });
  assert.deepEqual(calls, [{ method: 'getSignaturesForAddress', params: [sig.pool, { limit: 1000, commitment: 'confirmed' }], opts: { priority: 2 } }]);
  assert.equal(s.last, 1796617419);
  assert.equal(s.at, AT);
  await assert.rejects(readPool(async () => ({}), ref, { nowS: () => AT }), /no list/);
});

// A pool's signatures, newest first, served with limit, before and until as an RPC node does.
function chain(sigs) {
  const calls = [];
  const call = async (method, [, o]) => {
    calls.push(o);
    let i = o.before ? sigs.findIndex((x) => x.signature === o.before) + 1 : 0;
    const out = [];
    for (; i < sigs.length && out.length < o.limit; i++) {
      if (o.until && sigs[i].signature === o.until) break;
      out.push(sigs[i]);
    }
    return out;
  };
  return { call, calls };
}
const series = (t0, n, step, tag) => Array.from({ length: n }, (_, k) => ({ signature: `${tag}${k}`, blockTime: t0 + k * step, err: null })).reverse();

test('page-back: a read pages with before until the previous read, and reads merge by minute', async () => {
  const t = DAY_END - 20 * 3600;
  const p = { pool: 'P', mint: 'M', dex: 'pump-fun', t };
  // 400 transactions in the first 20 minutes (100 a 5-minute stretch), then 2500 more by 8 h.
  const first = series(t, 400, 3, 'a');
  const later = series(t + 1200, 2500, 10, 'b');
  const c1 = chain(first);
  const r1 = await readPool(c1.call, p, { nowS: () => t + 1200, limit: 1000, dayEnd: DAY_END, born: t });
  assert.equal(r1.full, true);
  assert.equal(r1.from, t);
  // The 8-hour read stops at the page cap (2 pages of 1000) before it reaches the first read.
  const c2 = chain([...later, ...first]);
  const r2 = await readPool(c2.call, p, { nowS: () => t + 28800, limit: 1000, pageCap: 2, prev: mergeReads([r1], DAY_END), dayEnd: DAY_END, born: t });
  assert.deepEqual(c2.calls.map((o) => [o.until, !!o.before]), [['a399', false], ['a399', true]]);
  assert.equal(r2.full, false);
  assert.equal(r2.n, 2000);
  assert.equal(r2.from, r2.oldest);
  const m = mergeReads([r1, r2], DAY_END);
  // Both reads count: the first 20 minutes from the first read, the rest from the second.
  assert.equal(m.prof.reduce((x, [, n]) => x + n, 0), 2400);
  assert.deepEqual(m.spans, [[t, t + 1200], [r2.oldest, t + 28800]]);
  assert.equal(m.full, false);
  // A third read pages back to the second one's newest signature: one short page, joined.
  const more = series(t + 28800, 5, 60, 'c');
  const c3 = chain([...more, ...later, ...first]);
  const r3 = await readPool(c3.call, p, { nowS: () => t + 30000, prev: mergeReads([r1, r2], DAY_END), dayEnd: DAY_END, born: t });
  assert.equal(c3.calls.length, 1);
  assert.equal(c3.calls[0].until, later[0].signature);
  assert.equal(r3.full, true);
  assert.equal(r3.from, later[0].blockTime);
  assert.deepEqual(mergeReads([r1, r2, r3], DAY_END).spans, [[t, t + 1200], [r2.oldest, t + 30000]]);
  assert.equal(PAGE_CAP, 5);
});

test('mergeReads: reads that chain add up minute by minute; the minutes where they meet are not lost', async () => {
  const t = DAY_END - 14 * 3600;
  const p = { pool: 'P', mint: 'M', dex: 'pumpswap', t };
  // One transaction a second; each read stops at the newest signature of the reads before it.
  const all = series(t, 7300, 1, 's');
  const upTo = (s) => all.filter((x) => x.blockTime <= s);
  const reads = [];
  for (const at of [t + 1230, t + 3630, t + 7230]) {
    reads.push(await readPool(chain(upTo(at)).call, p, { nowS: () => at, prev: reads.length ? mergeReads(reads, DAY_END) : null, dayEnd: DAY_END, born: t }));
  }
  assert.deepEqual(reads.map((r) => [r.ok, r.full, r.until ?? false]), [[1231, true, false], [2400, true, true], [3600, true, true]]);
  const total = (m) => m.prof.reduce((x, [, n]) => x + n, 0);
  const m = mergeReads(reads, DAY_END);
  // Every signature once: 1231 + 2400 + 3600, the minutes at 20:30 and 60:30 included.
  assert.equal(total(m), 7231);
  assert.deepEqual(m.prof.find(([min]) => min === 20), [20, 60]);
  assert.deepEqual(m.spans, [[t, t + 7230]]);
  assert.equal(m.full, true);
  // Lines written before `until` was kept chain by their start: the previous reads' newest time.
  const bare = reads.map(({ until, ...r }) => r);
  assert.equal(total(mergeReads(bare, DAY_END)), 7231);
  assert.equal(total(mergeReads([...bare].reverse(), DAY_END)), 7231);
  // A capped read made with until shares no signature with the reads before it either.
  const capped = await readPool(chain(upTo(t + 7300)).call, p, { nowS: () => t + 7300, prev: mergeReads(reads.slice(0, 2), DAY_END), dayEnd: DAY_END, born: t, limit: 1000, pageCap: 1 });
  assert.deepEqual([capped.full, capped.until, capped.ok], [false, true, 1000]);
  assert.equal(total(mergeReads([...reads.slice(0, 2), capped], DAY_END)), 1231 + 2400 + 1000);
  // An older line over the same minutes overlaps them: the maximum, not the sum.
  const old = { pool: 'P', mint: 'M', t, at: t + 7240, full: true, last: t + 7230, oldest: t, prof: m.prof };
  assert.equal(total(mergeReads([...reads, old], DAY_END)), 7231);
});

test('mergeReads: a read made without until (after older lines) overlaps them: the per-minute maximum', async () => {
  const t = DAY_END - 14 * 3600;
  const p = { pool: 'P', mint: 'M', dex: 'pumpswap', t };
  const all = series(t, 1801, 1, 's');
  const upTo = (s) => all.filter((x) => x.blockTime <= s);
  // An older line (no newest signature) of the first 10 minutes.
  const { v, newest, newestT, from, pages, dayEnd, inLast, win, winBurn, winOpen, ...first } = summarise(p, upTo(t + 600), { at: t + 600 });
  // The next read pages back past that line's newest time: its last page overlaps it.
  const c = chain(upTo(t + 1800));
  const r = await readPool(c.call, p, { nowS: () => t + 1800, prev: mergeReads([first], DAY_END), dayEnd: DAY_END, born: t, limit: 1000 });
  assert.equal(c.calls.length, 2);
  assert.equal(r.until, undefined);
  assert.equal(r.ok, 1801);
  const m = mergeReads([first, r], DAY_END);
  assert.equal(m.prof.reduce((x, [, n]) => x + n, 0), 1801);
});

test('spanOf: a read whose first page waited in the RPC queue covers up to its newest signature', async () => {
  const t = DAY_END - 14 * 3600;
  const p = { pool: 'P', mint: 'M', dex: 'pumpswap', t };
  const all = series(t, 7300, 1, 's');
  const upTo = (s) => all.filter((x) => x.blockTime <= s);
  // Stamped at t + 1200, served at t + 1230.
  const r1 = await readPool(chain(upTo(t + 1230)).call, p, { nowS: () => t + 1200, dayEnd: DAY_END, born: t });
  assert.deepEqual([r1.at, r1.newestT], [t + 1200, t + 1230]);
  assert.deepEqual(spanOf(r1), [t, t + 1230]);
  // The next read starts at that signature: one span, read in full.
  const r2 = await readPool(chain(upTo(t + 3600)).call, p, { nowS: () => t + 3600, prev: mergeReads([r1], DAY_END), dayEnd: DAY_END, born: t });
  assert.deepEqual([r2.from, r2.full], [t + 1230, true]);
  const m = mergeReads([r1, r2], DAY_END);
  assert.deepEqual(m.spans, [[t, t + 3600]]);
  assert.equal(m.full, true);
  assert.equal(m.prof.reduce((x, [, n]) => x + n, 0), 3601);
  // A line without a newest time ends at its read time, as before.
  assert.deepEqual(spanOf({ t, at: t + 600, full: true, oldest: t }), [t, t + 600]);
});

test('mergeReads: per-minute maximum over overlapping reads; older lines keep their span', () => {
  const t = 1000;
  const a = { pool: 'P', mint: 'M', t, at: t + 600, full: true, last: t + 300, oldest: t, prof: [[0, 5], [5, 2]] };
  const b = { pool: 'P', mint: 'M', t, at: t + 900, full: false, last: t + 800, oldest: t + 240, prof: [[4, 1], [5, 3], [13, 1]] };
  const m = mergeReads([b, a]);
  assert.deepEqual(m.prof, [[0, 5], [4, 1], [5, 3], [13, 1]]);
  assert.deepEqual(spanOf(a), [t, t + 600]);
  assert.deepEqual(spanOf(b), [t + 240, t + 900]);
  assert.deepEqual(m.spans, [[t, t + 900]]);
  assert.equal(m.full, true);
  assert.equal(m.at, t + 900);
  assert.equal(m.last, t + 800);
});

test('settled: the newest successful transaction is more than 2 h before the read', () => {
  // This read came 24 min after a late transaction: not settled.
  assert.equal(isSettled({ at: AT, last: 1796617419, born: ref.t }), false);
  assert.equal(isSettled({ at: 1796617419 + SETTLE_S + 1, last: 1796617419, born: ref.t }), true);
  assert.equal(isSettled({ at: 1796617419 + SETTLE_S, last: 1796617419, born: ref.t }), false);
  // No successful transaction: counted from birth.
  assert.equal(isSettled({ at: ref.t + SETTLE_S + 1, last: null, born: ref.t }), true);
});

test('nextRead: 20 min, 2 h, 8 h after birth until settled, then one day-end read at 01:00 for every token', () => {
  const born = 1796527816; // 03:30:16
  const dayEnd = Date.parse('2026-12-07T00:00:00Z') / 1000;
  const close = dayEnd + WINDOW_S;
  assert.deepEqual(STAGES, [1200, 7200, 28800]);
  assert.deepEqual(nextRead({ born, dayEnd, state: null, nowS: born }), { due: born + 1200, cls: 'first' });
  assert.deepEqual(nextRead({ born, dayEnd, state: { at: born + 1210, settled: false }, nowS: born + 1300 }), { due: born + 7200, cls: 'rest' });
  assert.deepEqual(nextRead({ born, dayEnd, state: { at: born + 7230, settled: false }, nowS: born + 7300 }), { due: born + 28800, cls: 'rest' });
  // After the 8 h read: the next is the day-end read, when the hour after midnight has closed.
  assert.deepEqual(nextRead({ born, dayEnd, state: { at: born + 28830, settled: false }, nowS: born + 29000 }), { due: close, cls: 'dayend' });
  // Late in the day the day-end read comes before the next stage.
  const late = dayEnd - 1800;
  assert.deepEqual(nextRead({ born: late, dayEnd, state: { at: late + 1230, settled: false }, nowS: late + 1300 }), { due: close, cls: 'dayend' });
  // A settled token gets the day-end read too (one in the window would show it), and nothing after it.
  assert.deepEqual(nextRead({ born, dayEnd, state: { at: born + 9000, settled: true }, nowS: born + 9100 }), { due: close, cls: 'dayend' });
  assert.equal(nextRead({ born, dayEnd, state: { at: close + 5, settled: true }, nowS: close + 60 }), null);
  // Once the window has closed, any earlier read calls for the day-end read now.
  assert.deepEqual(nextRead({ born, dayEnd, state: { at: born + 1210, settled: false }, nowS: close + 60 }), { due: close, cls: 'dayend' });
  // Read after the window: no more reads, whatever the stage.
  assert.equal(nextRead({ born: late, dayEnd, state: { at: close + 60, settled: false }, nowS: close + 9000 }), null);
  // A settled token with a new pool is read once more, 20 minutes after its last read.
  assert.deepEqual(nextRead({ born, dayEnd, state: { at: born + 9000, settled: true }, nowS: born + 9100, newPool: true }), { due: born + 9000 + 1200, cls: 'rest' });
});

test('readsDone: every token read after the hour after midnight closed', () => {
  const dayEnd = 1796601600;
  assert.equal(readsDone([], dayEnd), true);
  assert.equal(readsDone([null], dayEnd), false);
  assert.equal(readsDone([{ at: dayEnd - 10, settled: true }], dayEnd), false);
  assert.equal(readsDone([{ at: dayEnd + 10, settled: false }], dayEnd), false);
  assert.equal(readsDone([{ at: dayEnd + WINDOW_S, settled: false }, { at: dayEnd + WINDOW_S + 50, settled: true }], dayEnd), true);
});
