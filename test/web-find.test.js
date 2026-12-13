// Reading the photograph (public/find.js): the trail under the pointer, label text, the card, the post,
// search shapes, and keeping the focused token clear of the card.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as S from '../public/style.js';
import { prepareDay, setSortUnits, DAY } from '../public/gl.js';
import {
  buildIndex, nearest, durText, txText, readCapped, tipFacts, cardFacts, cardNote, lifeOf, tokenPostText, movedAt,
  clearOfCard, matchCapped, safeImage, matchesOf, matchWhen,
} from '../public/find.js';
import { fixtureDay } from './helpers/pipeline-day.js';
import { xLength, X_LIMIT } from '../public/findings.js';

const VERDICT = /\b(safe|buy|sell|avoid|scam|rug|profit|moon|dead|still trading)\b/i;

const model = JSON.parse(fs.readFileSync(new URL('./fixtures/day-sample.json', import.meta.url), 'utf8'));
const prep = prepareDay(model);
const geo = S.circle(500, 500, 400);

// The point of trail i at minute m (on screen, y down).
const at = (p, i, m) => {
  const r = geo.rIn + (geo.rOut - geo.rIn) * p.unit[i];
  const a = (m / DAY) * 2 * Math.PI;
  return [geo.cx + r * Math.sin(a), geo.cy - r * Math.cos(a)];
};

// A small day by hand (times in tenths of a minute): a 4-minute token, one that traded in the hour after
// midnight, one not read yet, and a pump.fun token that moved to PumpSwap after midnight.
function handDay(extra = {}) {
  const m = {
    day: '2026-12-06', complete: true, asOf: '2026-12-07T01:30:00Z', groups: ['pump', 'launchpad', 'direct'], venues: ['pump-fun'],
    n: 4,
    born: [8440, 9000, 9100, 9200],
    end: [8480, 14400, -1, 9500],
    past: [0, 1, 0, 0],
    group: [0, 0, 1, 0],
    venue: [0, 0, 0, 0],
    grad: [-1, -1, -1, 14400],
    tx: [68, 2, 0, 1000],
    act: [[0, 60, 1, 8], [0, 2], [], [0, 900, 1, 100]],
    sky: [100, 400, 700, 900],
    order: [500, 0, 250, 1000],
    capped: [1, 0, 0, 0],
    stats: { born: 4, read: 3, pastMidnight: 1, pastWindowMin: 60, medianMin: 4 },
    ...extra,
  };
  return { m, p: prepareDay(m) };
}

test('nearest finds a trail from a point on it, and nothing in empty sky', () => {
  const index = buildIndex(prep);
  let checked = 0;
  for (let i = 0; i < prep.n && checked < 200; i += 7) {
    if (prep.t1[i] < 0) continue;
    const [x, y] = at(prep, i, (prep.born[i] + prep.t1[i]) / 2);
    const j = nearest(index, prep, geo, x, y, 6);
    assert.ok(j >= 0, `token ${i}`);
    // Another trail may cross the same point; whichever is returned must pass through it.
    const [xj, yj] = at(prep, j, Math.min(Math.max((prep.born[i] + prep.t1[i]) / 2, prep.born[j]), prep.t1[j]));
    assert.ok(Math.hypot(xj - x, yj - y) <= 6.5, `token ${i} -> ${j}`);
    checked++;
  }
  assert.ok(checked > 100);
  assert.equal(nearest(index, prep, geo, 5, 5, 6), -1, 'a corner of the canvas');
  assert.equal(nearest(index, prep, geo, geo.cx, geo.cy, 6), -1, 'the hole in the middle');
});

test('nearest follows the sorted sky once the places change', () => {
  const p = setSortUnits(prepareDay(model), 1);
  const index = buildIndex(p);
  const i = Array.from({ length: p.n }, (_, k) => k).find((k) => p.t1[k] >= 0 && Math.abs(p.order[k] - p.sky[k]) > 0.2);
  const [x, y] = at(p, i, (p.born[i] + p.t1[i]) / 2);
  const j = nearest(index, p, geo, x, y, 4);
  assert.ok(j >= 0);
  assert.ok(Math.abs(p.order[j] - p.order[i]) * (geo.rOut - geo.rIn) <= 4 + 1e-6);
});

test('durText says how long from birth to last trade', () => {
  assert.equal(durText(0.4), 'under a minute');
  assert.equal(durText(37.2), '37 min');
  assert.equal(durText(254), '4 h 14 min');
  assert.equal(durText(119.8), '2 h 0 min');
  assert.equal(movedAt(920), '15:20');
  assert.equal(movedAt(920, true), '15:20 UTC');
  assert.equal(movedAt(DAY, true), 'after midnight');
});

test('txText marks a count from a read that stopped early as a floor', () => {
  assert.equal(txText(1), '1 transaction');
  assert.equal(txText(825), '825 transactions');
  assert.equal(txText(1000), '1,000+ transactions', 'no flag: a count at the read limit is a floor');
  assert.equal(txText(1200, false), '1,200 transactions');
  assert.equal(txText(40, true), '40+ transactions');
  assert.equal(txText(1, true), '1+ transactions');
  assert.equal(txText(-1), '');
  assert.equal(readCapped({ pools: [{ full: true }, { full: false }] }), true);
  assert.equal(readCapped({ pools: [{ full: true }] }), false);
  assert.equal(readCapped({ pools: [{}] }), null);
  assert.equal(readCapped(null), null);
});

test('the hover label names what is measured, with "+" from model.capped', () => {
  const { m, p } = handDay();
  assert.deepEqual(tipFacts(m, p, 0), ['born 14:04', 'last trade 14:08', 'birth to last trade 4 min', '68+ transactions']);
  assert.deepEqual(tipFacts(m, p, 1), ['born 15:00', 'traded in the hour after midnight', '2 transactions by midnight']);
  assert.deepEqual(tipFacts(m, p, 2), ['born 15:10', 'not read yet']);
  assert.deepEqual(tipFacts(m, p, 3), ['born 15:20', 'last trade 15:50', 'birth to last trade 30 min', '1,000 transactions', 'moved to PumpSwap after midnight']);
  // A model without capped or a window: "+" from the read limit, "after midnight" without a window.
  const { m: old, p: po } = handDay({ capped: undefined, stats: { born: 4 } });
  assert.equal(tipFacts(old, po, 0).at(-1), '68 transactions');
  assert.equal(tipFacts(old, po, 3)[3], '1,000+ transactions');
  assert.equal(tipFacts(old, po, 1)[1], 'traded after midnight');
});

test('the card says birth to last trade, from the token payload when it is known', () => {
  const { m, p } = handDay();
  const detail = { born: '2026-12-06T14:04:00Z', lastTx: '2026-12-06T14:08:20Z', pools: [{ full: true }], firstDayVolumeUsd: 45210, venue: 'pump-fun' };
  assert.deepEqual(cardFacts(m, p, 0, detail), [
    ['Born', '14:04 UTC'], ['First pool', 'pump.fun'], ['Last trade', '14:08 UTC'], ['Birth to last trade', '4 min'],
    ['Transactions', '68+'], ['First-day volume', '$45K'],
  ]);
  assert.equal(cardNote(m, p, 0), '');
  // The model's capped wins over the payload's pools; without it the pools say.
  assert.equal(cardFacts({ ...m, capped: undefined }, p, 0, detail).find(([k]) => k === 'Transactions')[1], '68');
  assert.equal(cardFacts({ ...m, capped: undefined }, p, 0, { pools: [{ full: false }] }).find(([k]) => k === 'Transactions')[1], '68+');
  // A trade in the hour after midnight: no time for its last trade, the in-day count.
  const past = cardFacts(m, p, 1, { lastTx: '2026-12-06T15:05:00Z' });
  assert.deepEqual(past.slice(2), [['Last trade', 'after midnight'], ['Transactions', '2 by midnight']]);
  assert.equal(cardNote(m, p, 1), 'Traded in the hour after midnight.');
  assert.deepEqual(cardFacts(m, p, 2, null).at(-1), ['Last trade', 'not read yet']);
  assert.deepEqual(cardFacts(m, p, 3, null).at(-1), ['Moved to PumpSwap', 'after midnight']);
  // A payload time after midnight is not used for a token without the after-midnight flag.
  assert.deepEqual(lifeOf(m, p, 3, { lastTx: '2026-12-07T03:23:17Z' }), { born: 920, last: 950 });
  assert.deepEqual(lifeOf(m, p, 1, detail), { born: 900, last: null });
});

test('the token post carries its own fact and the day\'s count', () => {
  const { m, p } = handDay();
  assert.equal(tokenPostText(m, p, 0, { sym: 'ALTC', detail: { lastTx: '2026-12-06T14:08:30Z', born: '2026-12-06T14:04:00Z' } }),
    'ALTC: born 14:04 UTC on 6 December 2026, last trade 5 min later. One of 4 tokens born on Solana that day. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  assert.equal(tokenPostText(m, p, 0, { sym: 'ALTC' }), 'ALTC: born 14:04 UTC on 6 December 2026, last trade 4 min later. One of 4 tokens born on Solana that day. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  assert.equal(tokenPostText(m, p, 1, { sym: 'UBER' }), 'UBER: born 15:00 UTC on 6 December 2026, traded in the hour after midnight. One of 4 tokens born on Solana that day. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  assert.equal(tokenPostText(m, p, 2, { mint: '7ctwzVkvoVqb27fsg2qRba73isHKsAnFoHLJNpYBpump' }), '7ctw…pump: born 15:10 UTC on 6 December 2026. One of 4 tokens born on Solana that day. Powered by Coingecko API (https://www.coingecko.com/en/api/).');
  const today = { ...m, complete: false, asOf: '2026-12-06T16:00:00Z' };
  assert.match(tokenPostText(today, p, 0, { sym: 'ALTC' }), /One of 4 tokens born on Solana that day so far\. Powered by Coingecko API \(https:\/\/www\.coingecko\.com\/en\/api\/\) · transactions read on Solana\.$/);
  for (let i = 0; i < 4; i++) assert.doesNotMatch(tokenPostText(m, p, i, { sym: 'X' }), VERDICT);
  // The longest ticker of 6 to 12 Dec 2026 (24 characters), on a day still being read, a span with
  // hours: the post keeps the API link within X's 280, its own link counted.
  const longest = tokenPostText(today, p, 0, { sym: '4SYubgAcM51zRTW9noB6vWgL', detail: { lastTx: '2026-12-06T23:59:00Z', born: '2026-12-06T00:01:00Z' } });
  assert.match(longest, /later\. .*Powered by Coingecko API \(https:\/\/www\.coingecko\.com\/en\/api\/\) · transactions read on Solana\.$/);
  assert.ok(xLength(longest) <= X_LIMIT, String(xLength(longest)));
  // A long span reads as the card writes it (review: '2.8 hours later' against '2 h 51 min').
  const long = tokenPostText(m, p, 0, { sym: 'ALTC', detail: { lastTx: '2026-12-06T16:55:00Z', born: '2026-12-06T14:04:00Z' } });
  assert.match(long, /last trade 2 h 51 min later\./);
  assert.ok(cardFacts(m, p, 0, { lastTx: '2026-12-06T16:55:00Z', born: '2026-12-06T14:04:00Z' }).some(([k, v]) => k === 'Birth to last trade' && v === '2 h 51 min'));
});

test('a day whose trade ends are not read yet names the newest transaction on the label, the card and the post', () => {
  // The hour after midnight is over but the pools are not checked for their last trade yet (stats.ends).
  const { m, p } = handDay({ complete: false, asOf: '2026-12-07T00:40:00Z', stats: { born: 4, read: 3, pastMidnight: 1, pastWindowMin: 60, medianMin: 4, ends: { pools: 0, readPools: 3 } } });
  assert.deepEqual(tipFacts(m, p, 0), ['born 14:04', 'newest transaction 14:08', 'birth to newest transaction 4 min', '68+ transactions']);
  assert.equal(tipFacts(m, p, 1)[1], 'had a transaction in the hour after midnight');
  assert.deepEqual(cardFacts(m, p, 0, null).slice(2, 4), [['Newest transaction', '14:08 UTC'], ['Birth to newest transaction', '4 min']]);
  assert.deepEqual(cardFacts(m, p, 1, null)[2], ['Newest transaction', 'after midnight']);
  assert.deepEqual(cardFacts(m, p, 2, null).at(-1), ['Newest transaction', 'not read yet']);
  assert.equal(cardNote(m, p, 1), 'Had a transaction in the hour after midnight.');
  assert.equal(tokenPostText(m, p, 0, { sym: 'ALTC' }), 'ALTC: born 14:04 UTC on 6 December 2026, newest transaction 4 min later. One of 4 tokens born on Solana that day. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  assert.equal(tokenPostText(m, p, 1, { sym: 'UBER' }), 'UBER: born 15:00 UTC on 6 December 2026, had a transaction in the hour after midnight. One of 4 tokens born on Solana that day. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  // Once nearly every read pool has its trade end, the words are the finished day's.
  const { m: read, p: pr } = handDay({ complete: false, asOf: '2026-12-07T01:40:00Z', stats: { ...m.stats, ends: { pools: 3, readPools: 3 } } });
  assert.equal(tipFacts(read, pr, 0)[1], 'last trade 14:08');
  assert.equal(cardNote(read, pr, 1), 'Traded in the hour after midnight.');
});

test('tipFacts and cardFacts come from the day model of the fixture day', () => {
  // Built with its trade ends: its lines end at trades.
  const { model: m } = fixtureDay({ ends: true });
  const p = prepareDay(m);
  for (let i = 0; i < m.n; i++) {
    const tip = tipFacts(m, p, i);
    assert.match(tip[0], /^born \d\d:\d\d$/);
    const card = cardFacts(m, p, i, null);
    assert.equal(card[0][0], 'Born');
    if (m.end[i] < 0) { assert.ok(tip.includes('not read yet')); continue; }
    if (m.past[i]) assert.match(tip[1], /^traded (in the hour )?after midnight$/);
    else {
      assert.match(tip[1], /^last trade \d\d:\d\d$/);
      assert.match(tip[2], /^birth to last trade /);
    }
    assert.ok(card.some(([k]) => /^Transactions/.test(k)));
    if (m.capped && m.capped[i]) assert.match(tip.find((l) => /transactions?\b/.test(l)), /\+ transactions/);
    // A line ends at a trade: no label says "last transaction".
    for (const line of [...tip, ...card.flat()]) assert.doesNotMatch(line, /last transaction|had a transaction/i);
    for (const line of [...tip, ...card.flat()]) assert.doesNotMatch(line, VERDICT);
  }
});

test('the focused token stays clear of the card', () => {
  const sheet = { left: 0, top: 455, right: 390, bottom: 844 };
  // Phones: a head above the sheet stays; one under it lifts the photograph just enough, never off the top.
  assert.deepEqual(clearOfCard({ x: 120, y: 300 }, sheet, { phone: true }), { dx: 0, dy: 0 });
  assert.deepEqual(clearOfCard({ x: 120, y: 520 }, sheet, { phone: true }), { dx: 0, dy: 455 - 30 - 520 });
  assert.deepEqual(clearOfCard({ x: 120, y: 520 }, { ...sheet, top: 20 }, { phone: true }), { dx: 0, dy: 30 - 520 });
  // Wide screens: a card at the right moves the photograph left only when the head is under or beside it.
  const side = { left: 1066, top: 260, right: 1406, bottom: 640 };
  assert.deepEqual(clearOfCard({ x: 1080, y: 430 }, side), { dx: 1066 - 30 - 1080, dy: 0 });
  assert.deepEqual(clearOfCard({ x: 900, y: 430 }, side), { dx: 0, dy: 0 });
  assert.deepEqual(clearOfCard({ x: 1080, y: 100 }, side), { dx: 0, dy: 0 });
  assert.deepEqual(clearOfCard(null, side), { dx: 0, dy: 0 });
  // A card on the left: a head to its right is clear; one under it moves right.
  const left = { left: 34, top: 260, right: 374, bottom: 640 };
  assert.deepEqual(clearOfCard({ x: 876, y: 430 }, left, { side: 'left' }), { dx: 0, dy: 0 });
  assert.deepEqual(clearOfCard({ x: 360, y: 430 }, left, { side: 'left' }), { dx: 374 + 30 - 360, dy: 0 });
});

test('a search match shows "+" from the server, else from the day on screen, else from the read limit', () => {
  assert.equal(matchCapped({ capped: 1 }), true);
  assert.equal(matchCapped({ capped: false }, () => true), false);
  assert.equal(matchCapped({ index: 3 }, () => true), true);
  assert.equal(matchCapped({ index: 3 }, () => null), null);
  assert.equal(matchCapped({ index: 3 }), null);
});

test('safeImage keeps only the image hosts the page allows', () => {
  assert.equal(safeImage('https://assets.geckoterminal.com/x/y.png'), 'https://assets.geckoterminal.com/x/y.png');
  assert.equal(safeImage('https://coin-images.coingecko.com/a.png'), 'https://coin-images.coingecko.com/a.png');
  assert.equal(safeImage('http://assets.geckoterminal.com/x.png'), null);
  assert.equal(safeImage('https://example.com/x.png'), null);
  assert.equal(safeImage('javascript:alert(1)'), null);
  assert.equal(safeImage(null), null);
});

test('a search row says when the token was born, with the day when the matches span several', () => {
  assert.equal(matchWhen({ day: '2026-12-06', born: 8440 }), 'born 14:04');
  assert.equal(matchWhen({ day: '2026-12-06', born: 8449 }), 'born 14:04');
  assert.equal(matchWhen({ day: '2026-12-06', born: 0 }), 'born 00:00');
  assert.equal(matchWhen({ day: '2026-12-06', born: 8440 }, true), 'born 14:04 · 6 December 2026');
  // A server from before the born field: the day alone, or nothing.
  assert.equal(matchWhen({ day: '2026-12-06' }, true), '6 December 2026');
  assert.equal(matchWhen({ day: '2026-12-06' }), '');
  assert.equal(matchWhen({ day: '2026-12-06', born: null }), '');
  assert.equal(matchWhen(null), '');
});

test('matchesOf reads the find response', () => {
  const m = [{ day: '2026-12-06', index: 3, mint: 'x', sym: 'A' }];
  assert.deepEqual(matchesOf({ q: 'a', matches: m }), m);
  assert.deepEqual(matchesOf(m), m);
  assert.deepEqual(matchesOf({ error: 'no' }), []);
  assert.deepEqual(matchesOf(null), []);
});
