// The findings below the photograph (public/findings.js): formatters, and every number from stats.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  fmtInt, fmtPct, fmtDur, fmtDurShort, hhmm, dateLong, dateShort, fmtUsd, dayOver, headlines, survivalSeries, groupRows,
  afterMidnight, cappedOf, countText, findingLine, pastLine, pastShare, gapLines, busiestLine, groupHeads,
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
  assert.equal(pastShare({ pastMidnight: 3455, read: 40802 }), '8.5%');
  assert.equal(pastShare({ pastMidnight: 3455 }), '');
  assert.equal(findingLine({ stats: { medianMin: 15.8 } }), 'Half went quiet within 16 minutes.');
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
  assert.deepEqual(busiestLine({ index: 0, sym: 'Blip', tx: 2506, end: 14400, past: 1 }, model), ['Blip', '2,506+ transactions', 'a transaction in the hour after midnight']);
  assert.deepEqual(busiestLine({ index: 1, sym: '', tx: 1200, end: 6015, past: 0 }, model), ['no ticker', '1,200 transactions', 'last transaction 10:01']);
  assert.deepEqual(busiestLine({ index: 2, sym: 'A', tx: 40, end: 600, past: 0, capped: 1 }, model)[1], '40+ transactions');
  // A model without capped: a count at the read limit is a floor.
  assert.equal(busiestLine({ index: 0, sym: 'X', tx: 1000, end: 10, past: 0 }, { n: 1, stats: {} })[1], '1,000+ transactions');
  assert.deepEqual(groupHeads({ pastWindowMin: 60 }).slice(4), ['A transaction in the hour after midnight', 'Moved to PumpSwap by midnight']);
});

test('formatters', () => {
  assert.equal(fmtInt(40798), '40,798');
  assert.equal(fmtInt(null), '');
  assert.equal(fmtInt(NaN), '');
  assert.equal(fmtPct(0.8749), '87%');
  assert.equal(fmtPct(2012 / 40764), '4.9%');
  assert.equal(fmtPct(0.05), '5%');
  assert.equal(fmtPct(0.0999), '10%');
  assert.equal(fmtPct(0.001), 'under 1%');
  assert.equal(fmtPct(0.999), 'over 99%');
  assert.equal(fmtPct(undefined), '');
  assert.equal(fmtDur(0.5), 'under a minute');
  assert.equal(fmtDur(1), '1 minute');
  assert.equal(fmtDur(17.9), '18 minutes');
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
  const { model } = fixtureDay();
  const st = model.stats;
  const h = headlines(model);
  assert.deepEqual(h.map((x) => x.id), ['born', 'median', 'midnight']);
  assert.equal(h[0].value, fmtInt(st.born));
  assert.match(h[0].text, /tokens were born on Solana on 6 December 2026\./);
  assert.match(h[0].text, new RegExp(`${fmtPct(st.pumpfun / st.born)} of them on pump\\.fun`));
  assert.equal(h[1].value, fmtDurShort(st.medianMin));
  assert.match(h[1].text, /^Half went quiet within /);
  assert.equal(h[2].value, fmtInt(st.pastMidnight));
  assert.match(h[2].text, new RegExp(`^had a transaction ${afterMidnight(st)}\\. That is ${fmtPct(st.pastMidnight / st.read)} of the tokens read\\.$`));
  for (const x of h) assert.doesNotMatch(x.text, VERDICT);
  const one = headlines({ day: '2026-12-06', stats: { born: 10, read: 10, pastMidnight: 1, pastWindowMin: 60 } });
  assert.equal(one.find((x) => x.id === 'midnight').text, 'had a transaction in the hour after midnight. That is 10% of the tokens read.');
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
  assert.equal(pump.median, fmtDurShort(by.pump.medianMin));
  assert.equal(pump.quiet60, fmtPct(by.pump.quiet60 / by.pump.read));
  assert.equal(pump.midnight, fmtInt(by.pump.pastMidnight));
  assert.equal(pump.moved, fmtInt(by.pump.graduated));
  assert.equal(rows[1].moved, '', 'only pump.fun moves to PumpSwap');
  const thin = groupRows({ byGroup: { pump: { born: 5 } } });
  assert.deepEqual(thin, [{ id: 'pump', label: 'pump.fun', born: '5', median: '', quiet60: '', quiet60Title: '', midnight: '', moved: '' }]);
  assert.equal(groupRows({}), null);
});

test('pastLine: the landing beat\'s line, on a finished day with tokens past midnight only', () => {
  const m = { day: '2026-12-06', complete: true, n: 3, past: [0, 1, 1], stats: { pastMidnight: 2012, pastWindowMin: 60 } };
  assert.equal(pastLine(m), '2,012 had a transaction in the hour after midnight.');
  assert.equal(pastLine({ ...m, complete: false }), '');
  assert.equal(pastLine({ ...m, stats: { pastMidnight: 0, pastWindowMin: 60 } }), '');
  assert.equal(pastLine({ ...m, past: undefined }), '');
  assert.equal(pastLine(null), '');
});
