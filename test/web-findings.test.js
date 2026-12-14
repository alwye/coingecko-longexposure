// The findings below the photograph (public/findings.js): formatters, and every number from stats.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  fmtInt, fmtPct, fmtDur, fmtDurShort, fmtMedian, fmtMedianShort, hhmm, dateLong, dateShort, fmtUsd, dayOver, headlines, survivalSeries, groupRows,
  afterMidnight, cappedOf, countText, findingLine, pastLine, pastShare, gapLines, busiestLine, groupHeads,
  sortLine, birthRate, lastTradeCluster, clusterLine, tickerShare, tickerShareLine, tickerLine, volumeListed, volumeNote, volumeSoFar,
  tradeEnds, endWords, endsNote, chartSub, afterTrade, AFTER_CHECK, AFTER_LABEL, survivalNote, shareFinding,
} from '../public/findings.js';
import { fixtureDay } from './helpers/pipeline-day.js';

const VERDICT = /\b(safe|buy|sell|avoid|scam|rug|profit|moon|dead|still trading)\b/i;

test('the after-midnight window, floors and the share come from the model', () => {
  assert.equal(afterMidnight({ pastWindowMin: 60 }), 'in the hour after midnight');
  assert.equal(afterMidnight({ pastWindowMin: 50 }), 'in the 50 minutes after midnight');
  assert.equal(afterMidnight({}), 'after midnight');
  assert.equal(afterMidnight(undefined), 'after midnight');
  const m = { n: 3, capped: [0, 1, 0] };
  assert.equal(cappedOf(m, 1), true);
  assert.equal(cappedOf(m, 0), false);
  assert.equal(cappedOf({ n: 3 }, 1), null);
  assert.equal(cappedOf({ n: 3 }, 1, true), true);
  assert.equal(cappedOf({ n: 4, capped: [1] }, 0), null, 'a capped array of the wrong length is ignored');
  assert.equal(countText(68, true), '68+');
  assert.equal(countText(68, false), '68');
  assert.equal(countText(1000, null), '1,000+');
  assert.equal(countText(1000, false), '1,000');
  assert.equal(countText(undefined), '');
  assert.equal(pastShare({ pastMidnight: 1234, read: 14518 }), '8.5%');
  assert.equal(pastShare({ pastMidnight: 1234 }), '');
  assert.equal(findingLine({ stats: { medianMin: 15.8 } }), 'Half went quiet within 16 minutes.');
  // Under ten minutes, minutes with one decimal on every day (12 Dec 2026: 1.7; 11 Dec: 2.0), as in
  // the README's day table. The model keeps tenths of a minute: 0.1 at least.
  assert.equal(findingLine({ stats: { medianMin: 0.8 } }), 'Half went quiet within 0.8 minutes.');
  assert.equal(findingLine({ stats: { medianMin: 1.7 } }), 'Half went quiet within 1.7 minutes.');
  assert.equal(findingLine({ stats: { medianMin: 0 } }), 'Half went quiet within 0.1 minutes.');
  assert.equal(findingLine({ stats: { medianMin: 2 } }), 'Half went quiet within 2.0 minutes.');
  assert.equal(findingLine({ stats: {} }), '');
});

test('birth gaps become one sentence, inside the day, as on the poster', () => {
  const day = '2026-12-06';
  const at = (hm) => `2026-12-06T${hm}:00Z`;
  assert.deepEqual(gapLines({ birthGaps: [{ from: at('03:10'), to: at('04:25') }] }, day), ['Births from 03:10 to 04:25 UTC were not read.']);
  // Clipped to the day; seconds round outwards; a span outside the day says nothing.
  assert.deepEqual(gapLines({ birthGaps: [{ from: '2026-12-06T23:30:10Z', to: '2026-12-07T02:00:00Z' }, { from: '2026-12-05T22:00:00Z', to: '2026-12-06T01:00:30Z' }] }, day),
    ['Births from 00:00 to 01:01 and from 23:30 to 24:00 UTC were not read.']);
  // Spans that touch merge; past three spans, the count, the first and last times and the total.
  assert.deepEqual(gapLines({ birthGaps: [{ from: at('01:00'), to: at('01:20') }, { from: at('01:20'), to: at('01:30') }, { from: at('05:00'), to: at('05:05') }] }, day),
    ['Births from 01:00 to 01:30 and from 05:00 to 05:05 UTC were not read.']);
  const many = ['01', '03', '05', '07'].map((h) => ({ from: at(`${h}:00`), to: at(`${h}:40`) }));
  assert.deepEqual(gapLines({ birthGaps: many }, day), ['Births in 4 spans between 01:00 and 07:40 UTC, 2 h 40 min in all, were not read.']);
  assert.deepEqual(gapLines({ birthGaps: [{ from: '2026-12-07T01:00:00Z', to: '2026-12-07T02:00:00Z' }] }, day), []);
  assert.deepEqual(gapLines({ birthGaps: [{ from: 'x' }, null] }, day), []);
  assert.deepEqual(gapLines({ birthGaps: [] }, day), []);
  assert.deepEqual(gapLines({}, day), []);
});

test('the busiest list shows "+" from model.capped and the hour after midnight', () => {
  const model = { n: 3, capped: [1, 0, 0], stats: { pastWindowMin: 60 } };
  assert.deepEqual(busiestLine({ index: 0, sym: 'Blip', tx: 2506, end: 14400, past: 1 }, model), ['Blip', '2,506+ transactions', 'traded in the hour after midnight']);
  assert.deepEqual(busiestLine({ index: 1, sym: '', tx: 1200, end: 6015, past: 0 }, model), ['no ticker', '1,200 transactions', 'last trade 10:01']);
  assert.deepEqual(busiestLine({ index: 2, sym: 'A', tx: 40, end: 600, past: 0, capped: 1 }, model)[1], '40+ transactions');
  // A model without capped: a count at the read limit is a floor.
  assert.equal(busiestLine({ index: 0, sym: 'X', tx: 1000, end: 10, past: 0 }, { n: 1, stats: {} })[1], '1,000+ transactions');
  assert.deepEqual(groupHeads({ pastWindowMin: 60 }).slice(2), ['Median time to last trade', 'Quiet within an hour', 'Traded in the hour after midnight', 'Moved to PumpSwap by midnight']);
});

// A day in progress has no trade ends until its pools are read after 01:00 UTC the next day (src/day.js
// stats.ends: read pools with a trade end): until nearly all have one, its lines end at the token's
// newest transaction, and the page says so rather than "last trade".
const finished = { day: '2026-12-06', complete: true, n: 1, capped: [0], stats: { pastWindowMin: 60, ends: { pools: 43810, readPools: 43831 } } };
const reading = { day: '2026-12-07', complete: false, asOf: '2026-12-07T15:00:00Z', n: 1, capped: [0], stats: { pastWindowMin: 60, ends: { pools: 0, readPools: 25400 } } };

test('trade ends: a finished day, or a day in progress once nearly all its read pools have one', () => {
  assert.equal(tradeEnds(finished), true);
  assert.equal(tradeEnds(reading), false);
  assert.equal(tradeEnds({ ...reading, stats: { ends: { pools: 22860, readPools: 25400 } } }), true, '90% of the read pools');
  assert.equal(tradeEnds({ ...reading, stats: { ends: { pools: 22859, readPools: 25400 } } }), false);
  assert.equal(tradeEnds({ ...reading, stats: { ends: { pools: 0, readPools: 0 } } }), false, 'nothing read yet');
  // A model from before stats.ends claims nothing new: it is taken as it is.
  assert.equal(tradeEnds({ day: '2026-12-06', complete: false, stats: {} }), true);
  assert.equal(tradeEnds(null), true);
  assert.deepEqual(endWords(finished), { trade: true, last: 'last trade', did: 'traded' });
  assert.deepEqual(endWords(reading), { trade: false, last: 'newest transaction', did: 'had a transaction' });
  assert.equal(endsNote(finished), '');
  assert.equal(endsNote(reading), 'Each line ends at the token\'s newest transaction for now, fee sweeps included. Its last trade is read after 01:00 UTC the next day.');
  assert.equal(chartSub(endWords(finished)), 'Share of tokens with a trade at or after each age, among tokens observed that long.');
  assert.equal(chartSub(endWords(reading)), 'Share of tokens with a transaction at or after each age, among tokens observed that long.');
  assert.equal(chartSub(), chartSub(endWords(finished)));
});

test('a day without trade ends names the newest transaction in the busiest list, the table and the headline', () => {
  assert.deepEqual(busiestLine({ index: 0, sym: 'Blip', tx: 25, end: 6015, past: 0 }, reading), ['Blip', '25 transactions', 'newest transaction 10:01']);
  assert.deepEqual(busiestLine({ index: 0, sym: 'Blip', tx: 25, end: 6015, past: 0 }, finished), ['Blip', '25 transactions', 'last trade 10:01']);
  assert.equal(busiestLine({ index: 0, sym: 'Blip', tx: 25, end: 14400, past: 1 }, reading)[2], 'had a transaction in the hour after midnight');
  assert.deepEqual(groupHeads(reading.stats, endWords(reading)).slice(2), ['Median time to newest transaction', 'Quiet within an hour', 'Had a transaction in the hour after midnight', 'Moved to PumpSwap by midnight']);
  // The day before, read up to its hour after midnight but not yet for its trades.
  const before = { ...reading, day: '2026-12-06', asOf: '2026-12-07T00:40:00Z', stats: { ...reading.stats, born: 10, read: 10, pastMidnight: 2 } };
  assert.equal(headlines(before).find((x) => x.id === 'midnight').text, 'had a transaction in the hour after midnight, of the tokens read so far. That is 20% of the tokens read.');
  const after = { ...before, stats: { ...before.stats, ends: { pools: 25400, readPools: 25400 } } };
  assert.match(headlines(after).find((x) => x.id === 'midnight').text, /^traded in the hour after midnight/);
});

test('a day finished without its trade ends names the newest transaction everywhere, and says how many were read', () => {
  // Finished at 12 h with its trade ends still failing, or with the server down from 01:00 to 12:00:
  // its lines end at each token's newest transaction, fee sweeps included.
  const forced = { ...finished, stats: { ...finished.stats, born: 10, read: 10, pastMidnight: 2, ends: { pools: 0, readPools: 3 } } };
  assert.equal(tradeEnds(forced), false);
  assert.deepEqual(endWords(forced), { trade: false, last: 'newest transaction', did: 'had a transaction' });
  assert.equal(endsNote(forced), 'The last trade was read for 0 of 3 pools. Where it was not, a line ends at the token\'s newest transaction, fee sweeps included.');
  assert.equal(headlines(forced).find((x) => x.id === 'midnight').text, 'had a transaction in the hour after midnight. That is 20% of the tokens read.');
  assert.deepEqual(busiestLine({ index: 0, sym: 'Blip', tx: 25, end: 6015, past: 0 }, forced), ['Blip', '25 transactions', 'newest transaction 10:01']);
  assert.equal(chartSub(endWords(forced)), 'Share of tokens with a transaction at or after each age, among tokens observed that long.');
  assert.equal(pastLine({ ...forced, past: [1] }), 'Still lit: the tokens that had a transaction in the hour after midnight.');
  assert.equal(clusterLine({ ...clusterDay(), stats: forced.stats }), "The day's sharpest cluster of newest transactions: 70 tokens had their newest transaction in the same 5 minutes, 6 hours after birth. That is about 14 a minute, against a median of at most 2 a minute in the half hour on each side. 60 of them had no transaction in the 4 hours before their newest transaction.");
  assert.equal(afterTrade({ ...sixth, stats: { ...sixth.stats, ends: { pools: 0, readPools: 43831 } } }), null);
  // The same day with nearly every read pool's trade end (90%): the words of a finished day, no note.
  const read = { ...forced, stats: { ...forced.stats, ends: { pools: 27, readPools: 30 } } };
  assert.equal(tradeEnds(read), true);
  assert.equal(endsNote(read), '');
  assert.equal(pastLine({ ...read, past: [1] }), 'Still lit: the tokens that traded in the hour after midnight.');
  // A finished day of the fixture (built without trade ends), then with them.
  assert.match(headlines(fixtureDay().model).find((x) => x.id === 'midnight').text, /^had a transaction in the hour after midnight\./);
  assert.match(headlines(fixtureDay({ ends: true }).model).find((x) => x.id === 'midnight').text, /^traded in the hour after midnight\./);
});

// 6 Dec 2026 rebuilt with stats.afterTrade (src/day.js): the day counted to each token's last
// transaction of any kind, as before trade ends, next to the day counted to its last trade.
const sixth = {
  day: '2026-12-06', complete: true, n: 40764,
  stats: {
    born: 40764, read: 40764, medianMin: 2.7, pastMidnight: 1559, pastWindowMin: 60, ends: { pools: 43810, readPools: 43831 },
    afterTrade: { tokens: 26104, medianMinTx: 15, pastTx: 2021, byGroup: { pump: { tokens: 23696, medianMinTx: 14.5, pastTx: 1820 }, launchpad: { tokens: 546, medianMinTx: 29.3, pastTx: 95 }, direct: { tokens: 1862, medianMinTx: 22.8, pastTx: 106 } } },
  },
};

test('after the last trade: the median to the last transaction of any kind next to the median to the last trade', () => {
  const a = afterTrade(sixth);
  assert.deepEqual(a.tx, { value: '15 min', text: 'Half went quiet within 15 minutes, counted to their last transaction of any kind.' });
  assert.deepEqual(a.trade, { value: '2.7 min', text: 'Half went quiet within 2.7 minutes, counted to their last trade.' });
  assert.equal(a.text, '26,104 tokens, 64% of those read, had a transaction after their last trade and before midnight. In a sample of 47 such transactions from 40 tokens of 6 Dec (checked 7 Dec), 35 were fee sweeps, 9 fee claims and 3 liquidity withdrawals. The signatures were not kept. In the hour after midnight, 2,021 tokens had a transaction and 1,559 traded.');
  assert.equal(a.note, '');
  // The same median as the headline number above it.
  assert.equal(a.trade.value, headlines(sixth).find((h) => h.id === 'median').value);
  // What the chain check found adds up; every day's page names the sample's day and the day it was checked.
  assert.equal(AFTER_CHECK.sweeps + AFTER_CHECK.claims + AFTER_CHECK.withdrawals, AFTER_CHECK.tx);
  assert.match(afterTrade({ ...sixth, day: '2026-12-07' }).text, / In a sample of 47 such transactions from 40 tokens of 6 Dec \(checked 7 Dec\), 35 were fee sweeps, .* The signatures were not kept\./);
  // Counted, not judged.
  for (const s of [AFTER_LABEL, a.tx.text, a.trade.text, a.text]) {
    assert.doesNotMatch(s, VERDICT);
    assert.doesNotMatch(s, /!/);
  }
});

test('after the last trade: only for a model with both medians whose lines end at trades', () => {
  // Built before stats.afterTrade (the fixture day has no trade ends), or a median missing.
  assert.equal(afterTrade(fixtureDay().model), null);
  assert.equal(afterTrade({ ...sixth, stats: { ...sixth.stats, afterTrade: undefined } }), null);
  assert.equal(afterTrade({ ...sixth, stats: { ...sixth.stats, medianMin: null } }), null);
  assert.equal(afterTrade({ ...sixth, stats: { ...sixth.stats, afterTrade: { tokens: 3 } } }), null);
  assert.equal(afterTrade(null), null);
  // Nothing to set side by side: the same median both ways, or the same once rounded.
  assert.equal(afterTrade({ ...sixth, stats: { ...sixth.stats, afterTrade: { tokens: 0, medianMinTx: 2.7, pastTx: 1559 } } }), null);
  assert.equal(afterTrade({ ...sixth, stats: { ...sixth.stats, medianMin: 15, afterTrade: { ...sixth.stats.afterTrade, medianMinTx: 15.2 } } }), null);
  // After midnight, while most pools have no trade end yet: the lines end at transactions, nothing to compare.
  const reading = { ...sixth, complete: false, asOf: '2026-12-07T02:00:00Z', stats: { ...sixth.stats, ends: { pools: 20000, readPools: 43831 } } };
  assert.equal(afterTrade(reading), null);
  // Nearly every pool read for its trade end, the day not finished: it holds so far.
  const nearly = afterTrade({ ...reading, asOf: '2026-12-07T05:00:00Z', stats: sixth.stats });
  assert.match(nearly.text, /^So far, 26,104 tokens, 64% of those read, had a transaction after their last trade and before midnight\. /);
  assert.equal(nearly.note, 'The day is not finished yet: these numbers can still change.');
  assert.equal(nearly.trade.value, '2.7 min');
});

test('after the last trade: a sentence whose numbers are missing is left out', () => {
  const thin = { day: '2026-12-06', complete: true, stats: { medianMin: 2.7, afterTrade: { medianMinTx: 15 } } };
  assert.equal(afterTrade(thin).text, 'In a sample of 47 transactions after a last trade from 40 tokens of 6 Dec (checked 7 Dec), 35 were fee sweeps, 9 fee claims and 3 liquidity withdrawals. The signatures were not kept.');
  // One token; the window as the model counts it; no more tokens after midnight by transactions: no such sentence.
  const one = { day: '2026-12-06', complete: true, stats: { read: 10, medianMin: 2.7, pastMidnight: 1, pastWindowMin: 50, afterTrade: { tokens: 1, medianMinTx: 15, pastTx: 2 } } };
  assert.equal(afterTrade(one).text, '1 token, 10% of those read, had a transaction after its last trade and before midnight. In a sample of 47 such transactions from 40 tokens of 6 Dec (checked 7 Dec), 35 were fee sweeps, 9 fee claims and 3 liquidity withdrawals. The signatures were not kept. In the 50 minutes after midnight, 2 tokens had a transaction and 1 traded.');
  assert.doesNotMatch(afterTrade({ ...one, stats: { ...one.stats, afterTrade: { tokens: 1, medianMinTx: 15, pastTx: 1 } } }).text, /after midnight/);
});

test('small medians keep their tenth, in words and in the big number', () => {
  // 6 Dec 2026: 2.7 minutes overall, 2.0 for pump.fun (src/day.js keeps tenths of a minute).
  assert.equal(fmtDur(2.7), '2.7 minutes');
  assert.equal(fmtDurShort(2.7), '2.7 min');
  assert.equal(fmtDurShort(2), '2 min');
  assert.equal(fmtDur(9.94), '9.9 minutes');
  assert.equal(fmtDur(9.96), '10 minutes');
  assert.equal(fmtDurShort(27.1), '27 min');
  assert.equal(findingLine({ stats: { medianMin: 2.7 } }), 'Half went quiet within 2.7 minutes.');
  const h = headlines({ day: '2026-12-06', stats: { born: 10, read: 10, medianMin: 2.7 } }).find((x) => x.id === 'median');
  assert.deepEqual([h.value, h.text], ['2.7 min', 'Half went quiet within 2.7 minutes of their first pool.']);
  const pump = groupRows({ byGroup: { pump: { born: 10, read: 10, medianMin: 2 }, direct: { born: 5, read: 5, medianMin: 17.8 } } });
  assert.deepEqual(pump.map((r) => r.median), ['2.0 min', '18 min']);
});

test('shareFinding: the finding line, with its measure on a day whose lines end at the newest transaction', () => {
  const trades = { stats: { medianMin: 2.7, ends: { pools: 900, readPools: 900 } } };
  assert.equal(shareFinding(trades), findingLine(trades));
  assert.equal(shareFinding({ stats: { medianMin: 2.7 } }), 'Half went quiet within 2.7 minutes.');
  // 9 Dec 2026: 30,393 of 46,944 read pools with a trade end.
  const nine = { stats: { medianMin: 9.2, ends: { pools: 30393, readPools: 46944 } } };
  assert.equal(tradeEnds(nine), false);
  assert.equal(shareFinding(nine), 'Half went quiet within 9.2 minutes, counted to their newest transaction.');
  // Under the circle the line stays short: the header above says where the lines end.
  assert.equal(findingLine(nine), 'Half went quiet within 9.2 minutes.');
  assert.equal(shareFinding({ stats: {} }), '');
  assert.equal(shareFinding(null), '');
});

test('a median reads the same way on every day: minutes with one decimal under ten', () => {
  const words = [0, 0.04, 0.8, 1, 1.7, 1.99, 2, 2.04, 2.7, 9.2, 9.94, 9.96, 13.9, 17.8, 89.4, 90, 312, 720];
  assert.deepEqual(words.map(fmtMedian), ['0.1 minutes', '0.1 minutes', '0.8 minutes', '1.0 minutes', '1.7 minutes', '2.0 minutes', '2.0 minutes', '2.0 minutes', '2.7 minutes', '9.2 minutes', '9.9 minutes', '10 minutes', '14 minutes', '18 minutes', '89 minutes', '1.5 hours', '5.2 hours', '12 hours']);
  assert.deepEqual(words.map(fmtMedianShort), ['0.1 min', '0.1 min', '0.8 min', '1.0 min', '1.7 min', '2.0 min', '2.0 min', '2.0 min', '2.7 min', '9.2 min', '9.9 min', '10 min', '14 min', '18 min', '89 min', '1.5 h', '5.2 h', '12 h']);
  for (const v of [null, undefined, NaN, -1]) assert.deepEqual([fmtMedian(v), fmtMedianShort(v)], ['', '']);
  // The README's day table, 6 to 13 Dec 2026, from docs/days/ and replay/.
  assert.deepEqual([2.7, 2.1, 2.3, 9.2, 2.3, 2, 1.7, 2].map(fmtMedianShort), ['2.7 min', '2.1 min', '2.3 min', '9.2 min', '2.3 min', '2.0 min', '1.7 min', '2.0 min']);
  // The headline, the finding, the two medians side by side and the table all use it.
  const day = { day: '2026-12-12', complete: true, stats: { born: 10, read: 10, medianMin: 1.7, ends: { pools: 10, readPools: 10 }, afterTrade: { tokens: 4, medianMinTx: 12.1 }, byGroup: { pump: { born: 8, read: 8, medianMin: 1.6 } } } };
  const h = headlines(day).find((x) => x.id === 'median');
  assert.deepEqual([h.value, h.text], ['1.7 min', 'Half went quiet within 1.7 minutes of their first pool.']);
  assert.equal(findingLine(day), 'Half went quiet within 1.7 minutes.');
  const a = afterTrade(day);
  assert.deepEqual([a.tx.value, a.trade.value], ['12 min', '1.7 min']);
  assert.equal(a.trade.text, 'Half went quiet within 1.7 minutes, counted to their last trade.');
  assert.equal(groupRows(day.stats)[0].median, '1.6 min');
});

test('formatters', () => {
  assert.equal(fmtInt(40798), '40,798');
  assert.equal(fmtInt(null), '');
  assert.equal(fmtInt(NaN), '');
  assert.equal(fmtPct(0.8749), '87%');
  assert.equal(fmtPct(1559 / 40764), '3.8%');
  assert.equal(fmtPct(0.05), '5%');
  assert.equal(fmtPct(0.0999), '10%');
  assert.equal(fmtPct(0.001), 'under 1%');
  assert.equal(fmtPct(0.999), 'over 99%');
  // 99.5% would round to "100%" for a share that is not all of them.
  assert.equal(fmtPct(0.995), 'over 99%');
  assert.equal(fmtPct(0.994), '99%');
  assert.equal(fmtPct(1), '100%');
  assert.equal(fmtPct(undefined), '');
  assert.equal(fmtDur(0.5), '30 seconds');
  assert.equal(fmtDur(1), '60 seconds');
  assert.equal(fmtDur(0.02), '3 seconds');
  assert.equal(fmtDur(2), '2 minutes');
  assert.equal(fmtDur(17.9), '18 minutes');
  assert.equal(fmtDurShort(0.8), '48 s');
  assert.equal(fmtDurShort(0.03), '<3 s');
  assert.equal(fmtDurShort(1.99), '119 s');
  assert.equal(fmtDur(372), '6.2 hours');
  assert.equal(fmtDur(720), '12 hours');
  assert.equal(fmtDurShort(17.9), '18 min');
  assert.equal(fmtDurShort(372), '6.2 h');
  assert.equal(fmtDurShort(703.8), '12 h');
  assert.equal(hhmm(0), '00:00');
  assert.equal(hhmm(446.9), '07:26');
  assert.equal(hhmm(1440), '24:00');
  assert.equal(dateLong('2026-12-06'), '6 December 2026');
  assert.equal(dateShort('2026-12-06'), '6 Dec');
  assert.equal(dateLong('nope'), '');
  assert.equal(fmtUsd(1234), '$1,234');
  assert.equal(fmtUsd(45210), '$45K');
  assert.equal(fmtUsd(2.5e6), '$2.5M');
});

test('headlines: three findings from the stats of a finished day', () => {
  const { model } = fixtureDay({ ends: true });
  const st = model.stats;
  const h = headlines(model);
  assert.deepEqual(h.map((x) => x.id), ['born', 'median', 'midnight']);
  assert.equal(h[0].value, fmtInt(st.born));
  assert.match(h[0].text, /tokens were born on Solana on 6 December 2026\./);
  assert.match(h[0].text, new RegExp(`${fmtPct(st.pumpfun / st.born)} of them on pump\\.fun`));
  assert.equal(h[1].value, fmtMedianShort(st.medianMin));
  assert.match(h[1].text, /^Half went quiet within /);
  assert.equal(h[2].value, fmtInt(st.pastMidnight));
  assert.match(h[2].text, new RegExp(`^traded ${afterMidnight(st)}\\. That is ${fmtPct(st.pastMidnight / st.read)} of the tokens read\\.$`));
  for (const x of h) assert.doesNotMatch(x.text, VERDICT);
  const one = headlines({ day: '2026-12-06', stats: { born: 10, read: 10, pastMidnight: 1, pastWindowMin: 60 } });
  assert.equal(one.find((x) => x.id === 'midnight').text, 'traded in the hour after midnight. That is 10% of the tokens read.');
  // A median under two minutes: minutes with one decimal, as on every other day.
  const fast = headlines({ day: '2026-12-06', stats: { born: 10, read: 10, medianMin: 0.8 } }).find((x) => x.id === 'median');
  assert.deepEqual([fast.value, fast.text], ['0.8 min', 'Half went quiet within 0.8 minutes of their first pool.']);
});

test('the pace of births, said only for a whole finished day with every birth read', () => {
  assert.equal(birthRate(43200), 'About one every 2 seconds.');
  assert.equal(birthRate(86400), 'About one every second.');
  assert.equal(birthRate(200000), 'About 2 every second.');
  assert.equal(birthRate(1440), 'About one every 60 seconds.');
  assert.equal(birthRate(100), 'About one every 14 minutes.');
  assert.equal(birthRate(10), '');
  assert.equal(birthRate(0), '');
  assert.equal(birthRate(undefined), '');
  const day = { day: '2026-12-06', complete: true, stats: { born: 43200 } };
  assert.equal(headlines(day)[0].text, 'tokens were born on Solana on 6 December 2026. About one every 2 seconds.');
  // Births not read, or a day not finished: no pace.
  const gaps = { ...day, stats: { born: 43200, birthGaps: [{ from: '2026-12-06T03:10:00Z', to: '2026-12-06T03:40:00Z' }] } };
  assert.doesNotMatch(headlines(gaps)[0].text, /About/);
  assert.doesNotMatch(headlines({ ...day, complete: false, asOf: '2026-12-07T00:30:00Z' })[0].text, /About/);
  assert.doesNotMatch(headlines({ ...day, complete: false, asOf: '2026-12-06T12:00:00Z' })[0].text, /About/);
});

test('headlines: missing numbers show nothing, never a zero or a guess', () => {
  const partial = { day: '2026-12-06', complete: false, asOf: '2026-12-07T06:24:19Z', stats: { born: 40798, read: 40798, partialActivity: 16215 } };
  const h = headlines(partial);
  assert.deepEqual(h.map((x) => x.id), ['born']);
  assert.equal(h[0].value, '40,798');
  assert.doesNotMatch(h[0].text, /pump\.fun/);
  assert.deepEqual(headlines({ day: '2026-12-06', stats: {} }), []);
  assert.deepEqual(headlines({ day: '2026-12-06' }), []);
  // Before midnight nobody has traded past it: no after-midnight number for today.
  const today = { day: '2026-12-07', complete: false, asOf: '2026-12-07T14:30:00Z', stats: { born: 100, read: 80, pastMidnight: 0, medianMin: 12 } };
  assert.deepEqual(headlines(today).map((x) => x.id), ['born', 'median']);
  assert.match(headlines(today)[0].text, /so far\.$/);
});

test('dayOver: births are final once the 24 hours have passed', () => {
  assert.equal(dayOver({ day: '2026-12-06', complete: true }), true);
  assert.equal(dayOver({ day: '2026-12-06', complete: false, asOf: '2026-12-07T00:30:00Z' }), true);
  assert.equal(dayOver({ day: '2026-12-07', complete: false, asOf: '2026-12-07T14:30:00Z' }), false);
  assert.equal(dayOver(null), false);
});

test('survivalNote: only before the day\'s midnight, when the chart stops at an hour', () => {
  assert.equal(survivalNote({ day: '2026-12-07', complete: false, asOf: '2026-12-07T14:30:00Z' }), 'Longer ages appear after midnight UTC.');
  // After midnight src/day.js shows every age, even while the day's last trades are still read.
  assert.equal(survivalNote({ day: '2026-12-06', complete: false, asOf: '2026-12-07T03:00:00Z' }), null);
  assert.equal(survivalNote({ day: '2026-12-06', complete: true }), null);
  assert.equal(survivalNote(null), null);
});

test('survivalSeries: shares and counts as src/day.js writes them', () => {
  const { model } = fixtureDay();
  const sv = model.stats.survival;
  const s = survivalSeries(sv);
  assert.deepEqual(s.t, sv.t);
  const all = s.series.find((x) => x.id === 'all');
  all.points.forEach((p, k) => {
    assert.equal(p.observed, sv.all.observed[k]);
    assert.equal(p.trading, sv.all.trading[k]);
    assert.ok(Math.abs(p.share - sv.all.trading[k] / sv.all.observed[k]) < 1e-3);
  });
  // A group observed nowhere has no line.
  const none = { t: [1, 5], all: { observed: [2, 2], trading: [1, 0], share: [0.5, 0] }, pump: { observed: [0, 0], trading: [0, 0], share: [null, null] } };
  assert.deepEqual(survivalSeries(none).series.map((x) => x.id), ['all']);
  // trading / observed when both are numbers (the stored share may be rounded or stale); the stored
  // share when the counts are missing; nothing where none was observed.
  const mixed = {
    t: [1, 5, 60],
    all: { observed: [10, 10, 10], trading: [5, null, 2], share: [0.9, 0.4, 0.9] },
    pump: { observed: [4, 0, 4], share: [0.5, 0.5, 0.25] },
  };
  const ms = survivalSeries(mixed);
  assert.deepEqual(ms.series.find((x) => x.id === 'all').points.map((p) => p.share), [0.5, 0.4, 0.2]);
  assert.deepEqual(ms.series.find((x) => x.id === 'pump').points.map((p) => p.share), [0.5, null, 0.25]);
  assert.equal(survivalSeries(undefined), null);
  assert.equal(survivalSeries({ t: [] }), null);
});

test('groupRows: one row per group, empty cells for missing numbers', () => {
  const { model } = fixtureDay();
  const by = model.stats.byGroup;
  const rows = groupRows(model.stats);
  assert.deepEqual(rows.map((r) => r.id), ['pump', 'launchpad', 'direct']);
  const pump = rows[0];
  assert.equal(pump.born, fmtInt(by.pump.born));
  assert.equal(pump.median, fmtMedianShort(by.pump.medianMin));
  assert.equal(pump.quiet60, fmtPct(by.pump.quiet60 / by.pump.read));
  // Counts with their share: after midnight of the tokens read, moved to PumpSwap of the tokens born.
  assert.equal(pump.midnight, `${fmtInt(by.pump.pastMidnight)} · ${fmtPct(by.pump.pastMidnight / by.pump.read)}`);
  assert.equal(pump.moved, `${fmtInt(by.pump.graduated)} · ${fmtPct(by.pump.graduated / by.pump.born)}`);
  const made = groupRows({ byGroup: { pump: { born: 1000, read: 900, pastMidnight: 45, graduated: 12, medianMin: 0.8, quiet60: 450 } } })[0];
  assert.deepEqual([made.midnight, made.moved, made.median, made.quiet60], ['45 · 5%', '12 · 1.2%', '0.8 min', '50%']);
  // No whole to divide by: the count alone.
  assert.equal(groupRows({ byGroup: { pump: { born: 0, pastMidnight: 3, graduated: 0 } } })[0].midnight, '3');
  assert.equal(rows[1].moved, '', 'only pump.fun moves to PumpSwap');
  const thin = groupRows({ byGroup: { pump: { born: 5 } } });
  assert.deepEqual(thin, [{ id: 'pump', label: 'pump.fun', born: '5', median: '', quiet60: '', quiet60Title: '', midnight: '', moved: '' }]);
  assert.equal(groupRows({}), null);
});

test('pastLine: the landing beat\'s line, on a finished day with tokens past midnight only', () => {
  const m = { day: '2026-12-06', complete: true, n: 3, past: [0, 1, 1], stats: { pastMidnight: 2, pastWindowMin: 60 } };
  // The counter has the number; the line says which lines stay lit.
  assert.equal(pastLine(m), 'Still lit: the tokens that traded in the hour after midnight.');
  assert.equal(pastLine({ ...m, stats: { pastMidnight: 2 } }), 'Still lit: the tokens that traded after midnight.');
  assert.equal(pastLine({ ...m, complete: false }), '');
  assert.equal(pastLine({ ...m, stats: { pastMidnight: 0, pastWindowMin: 60 } }), '');
  assert.equal(pastLine({ ...m, past: undefined }), '');
  assert.equal(pastLine(null), '');
});

test('sortLine: where the busiest 1% sit in the sorted sky, on a finished day, with no share of the transactions', () => {
  // 200 tokens: two busy ones (the 1%) and one transaction each for the rest.
  const tx = Array.from({ length: 200 }, (_, i) => (i === 7 ? 600 : i === 50 ? 202 : 1));
  const m = { day: '2026-12-06', complete: true, n: 200, tx };
  assert.equal(sortLine(m), 'The busiest 1%, 2 tokens, form the bright rim.');
  assert.equal(sortLine({ ...m, n: 100, tx: tx.slice(0, 100) }), 'The busiest 1%, 1 token, forms the bright rim.');
  // The share they made depends on how deep each pool was read, so it is never given.
  assert.doesNotMatch(sortLine(m), /made|of the transactions|\d%(?!,)/);
  // Unread tokens (no count) do not change it.
  assert.equal(sortLine({ ...m, tx: tx.map((v, i) => (i % 2 && v === 1 ? -1 : v)) }), 'The busiest 1%, 2 tokens, form the bright rim.');
  assert.equal(sortLine({ ...m, complete: false, asOf: '2026-12-06T12:00:00Z' }), '', 'a day in progress');
  assert.equal(sortLine({ ...m, n: 40, tx: tx.slice(0, 40) }), '', 'under 50 tokens: no 1%');
  assert.equal(sortLine({ ...m, tx: tx.map(() => 0) }), '', 'no transactions');
  assert.equal(sortLine({ day: '2026-12-06', complete: true }), '');
  assert.equal(sortLine(null), '');
});

// A day of ages (minutes from birth to last trade): `per` tokens a minute from `from` to `to`, busy in
// the hours before their last trade, and `extra` more at `at` to `at` + 4, idle since their birth.
function clusterDay({ at = 360, extra = 60, per = 2, from = 300, to = 420, past = 0 } = {}) {
  const born = [], end = [], pastA = [], act = [];
  const add = (age, idle, p) => {
    const b = 1000, e = b + age * 10 + 3; // tenths of a minute
    const endBin = Math.floor((e - b) / 50);
    born.push(b); end.push(p ? 14400 : e); pastA.push(p);
    act.push(idle ? [0, 5, endBin, 1] : [0, 3, endBin - 10, 2, endBin, 1]);
  };
  for (let m = from; m < to; m++) for (let k = 0; k < per; k++) add(m, false, 0);
  for (let k = 0; k < extra; k++) add(at + (k % 5), true, past);
  return { day: '2026-12-06', complete: true, n: born.length, born, end, past: pastA, act };
}

test('lastTradeCluster: the five minutes of age that stand out from the half hour around them', () => {
  const c = lastTradeCluster(clusterDay());
  // 60 idle tokens and 2 a minute: 70 in the window, against a median of 2 a minute around it.
  assert.deepEqual(c, { start: 360, minutes: 5, count: 70, median: 2, quiet: 60 });
  assert.equal(clusterLine(clusterDay()), "The day's sharpest cluster of last trades: 70 tokens had their last trade in the same 5 minutes, 6 hours after birth. That is about 14 a minute, against a median of at most 2 a minute in the half hour on each side. 60 of them had no transaction in the 4 hours before their last trade.");
  // Nothing around it: a median of 0, said as it is.
  assert.equal(clusterLine(clusterDay({ per: 0 })), "The day's sharpest cluster of last trades: 60 tokens had their last trade in the same 5 minutes, 6 hours after birth. That is about 12 a minute, against a median of 0 a minute in the half hour on each side. 60 of them had no transaction in the 4 hours before their last trade.");
  // Too few, or not far enough above the minutes around it: nothing.
  assert.equal(lastTradeCluster(clusterDay({ extra: 30 })), null);
  assert.equal(lastTradeCluster(clusterDay({ per: 20 })), null, '160 against 20 a minute is 8 times');
  // Tokens that traded after midnight have no last trade in the day.
  assert.equal(lastTradeCluster(clusterDay({ past: 1 })), null);
  // A day in progress: its ages are not final.
  assert.equal(lastTradeCluster({ ...clusterDay(), complete: false, asOf: '2026-12-06T12:00:00Z' }), null);
  assert.equal(clusterLine({ ...clusterDay(), complete: false, asOf: '2026-12-06T12:00:00Z' }), '');
  // A young cluster has no 4 hours to look back over; without activity steps, no quiet count either.
  const young = lastTradeCluster(clusterDay({ at: 100, from: 40, to: 160 }));
  assert.equal(young.start, 100);
  assert.equal(young.quiet, null);
  assert.equal(clusterLine(clusterDay({ at: 100, from: 40, to: 160 })), "The day's sharpest cluster of last trades: 70 tokens had their last trade in the same 5 minutes, 1.7 hours after birth. That is about 14 a minute, against a median of at most 2 a minute in the half hour on each side.");
  assert.equal(lastTradeCluster({ ...clusterDay(), act: undefined }).quiet, null);
  assert.equal(lastTradeCluster(null), null);
});

test('shared tickers: the day\'s share, and on the card how many others and how many came later', () => {
  // In birth order. Any case and spaces around count as the same ticker; no ticker shares nothing.
  const names = { sym: ['PEPE', 'pepe', 'WIF', 'Pepe ', '', 'BONK', 'bonk', 'X'], name: [], mint: [] };
  assert.deepEqual(tickerShare(names), { shared: 5, total: 8 });
  const day = { day: '2026-12-06', complete: true };
  assert.equal(tickerShareLine(day, names), '63% of the tokens shared a ticker with another token born that day.');
  assert.equal(tickerShareLine({ ...day, complete: false, asOf: '2026-12-06T12:00:00Z' }, names), '', 'a day in progress');
  assert.equal(tickerShareLine(day, null), '');
  assert.equal(tickerShareLine(day, { sym: ['A', 'B'] }), '', 'none shared');
  assert.equal(tickerLine(names, 0), '2 other tokens born that day used this ticker, all after this one.');
  assert.equal(tickerLine(names, 1), '2 other tokens born that day used this ticker, 1 after this one.');
  assert.equal(tickerLine(names, 3), '2 other tokens born that day used this ticker, all before this one.');
  assert.equal(tickerLine(names, 5), '1 other token born that day used this ticker, after this one.');
  assert.equal(tickerLine(names, 6), '1 other token born that day used this ticker, before this one.');
  assert.equal(tickerLine(names, 2), '');
  assert.equal(tickerLine(names, 4), '', 'no ticker');
  assert.equal(tickerLine(names, 99), '');
  assert.equal(tickerLine(null, 0), '');
  // Counted, not judged.
  for (let i = 0; i < names.sym.length; i++) assert.doesNotMatch(tickerLine(names, i), /cop(y|ied)|fake|VERDICT/i);
  const many = { sym: Array.from({ length: 1500 }, () => 'cat') };
  assert.equal(tickerLine(many, 0), '1,499 other tokens born that day used this ticker, all after this one.');
});

test('first-day volume is listed by venue only when it covers 90% of the pools', () => {
  assert.equal(volumeListed({ pools: 100, firstDay: 90, byVenue: {} }), true);
  assert.equal(volumeListed({ pools: 100, firstDay: 89, byVenue: {} }), false);
  assert.equal(volumeListed({ pools: 0, firstDay: 0 }), false);
  assert.equal(volumeListed({ pools: 100 }), false);
  assert.equal(volumeListed(null), false);
  // The line under the list: "so far" only while the count can still grow.
  assert.equal(volumeNote({ pools: 48276, firstDay: 48276 }), "Volume in each pool's first 24 hours, from Coingecko, for all 48,276 pools.");
  assert.equal(volumeNote({ pools: 100, firstDay: 95 }), "Volume in each pool's first 24 hours, from Coingecko, for 95 of 100 pools.");
  assert.equal(volumeNote({ pools: 100, firstDay: 95 }, false), "Volume in each pool's first 24 hours, from Coingecko, for 95 of 100 pools so far.");
  assert.equal(volumeNote({ pools: 100 }), '');
  assert.equal(volumeNote(null), '');
});

test('first-day volume is "so far" while its pools can still reach 24 hours, finished day or not', () => {
  // 11 Dec 2026 on the Mac: finished at 08:30 UTC on 12 Dec, its volume still being read that evening.
  const day = (complete, firstDay) => ({ day: '2026-12-11', complete, asOf: '2026-12-12T08:30:56Z', stats: { volume: { pools: 54548, firstDay, byVenue: {} } } });
  const at = (iso) => Date.parse(iso);
  assert.equal(volumeSoFar(day(true, 49708), at('2026-12-12T22:00:00Z')), true);
  assert.equal(volumeSoFar(day(true, 49708), at('2026-12-13T10:30:55Z')), true);
  // 26 hours after the build no pool of it can get its volume any more: the count is final.
  assert.equal(volumeSoFar(day(true, 49708), at('2026-12-13T10:30:56Z')), false);
  assert.equal(volumeSoFar(day(true, 54548), at('2026-12-12T22:00:00Z')), false);
  // A day not finished: so far while any pool lacks it, whatever the time.
  assert.equal(volumeSoFar(day(false, 49708), at('2026-12-20T00:00:00Z')), true);
  assert.equal(volumeSoFar(day(false, 54548), at('2026-12-12T22:00:00Z')), false);
  // No build time: so far, the safe side.
  assert.equal(volumeSoFar({ complete: true, stats: { volume: { pools: 100, firstDay: 95 } } }, at('2026-12-20T00:00:00Z')), true);
  assert.equal(volumeSoFar({ complete: true, stats: {} }), false);
  assert.equal(volumeSoFar(null), false);
  assert.equal(volumeNote(day(true, 49708).stats.volume, !volumeSoFar(day(true, 49708), at('2026-12-12T22:00:00Z'))), "Volume in each pool's first 24 hours, from Coingecko, for 49,708 of 54,548 pools so far.");
});
