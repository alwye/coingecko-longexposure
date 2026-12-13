import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { LAYOUT, TEXT, skyOf } from '../public/style.js';
import {
  ATTRIBUTION, SOLANA_CREDIT, afterMidnight, cappedOf, clearCache, dayLong, dayShort, duration, fmtInt, gapsText, hhmm, labelText, medianText, modelKey, ogLayout, placed,
  posterLayout, renderOg, renderPoster, renderToken, tickerText, tokenFacts, tokenLayout, tradeEnds, upTo, windowWords,
} from '../src/render/index.js';
import { decodePng } from '../src/render/png.js';

const fixture = (f) => JSON.parse(fs.readFileSync(new URL(`fixtures/${f}`, import.meta.url), 'utf8'));
const model = fixture('day-sample.json');
const names = fixture('names-sample.json');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// The fixture's stats hold only born and read. Fill the rest from its own arrays (as SPEC.md
// defines them) to test the layouts with every line present.
function withStats(m) {
  const read = [];
  for (let i = 0; i < m.n; i++) if (m.end[i] >= 0) read.push(i);
  const mins = read.map((i) => (m.end[i] - m.born[i]) / 10).sort((a, b) => a - b);
  const busiest = [...read].sort((a, b) => m.tx[b] - m.tx[a]).slice(0, 12)
    .map((i) => ({ index: i, sym: names.sym[i], tx: m.tx[i], end: m.end[i], past: m.past[i] }));
  return {
    ...m,
    stats: {
      ...m.stats,
      medianMin: mins[mins.length >> 1],
      pastMidnight: read.filter((i) => m.past[i]).length,
      busiest,
    },
  };
}
const full = withStats(model);
const busy = full.stats.busiest[0].index;
const quick = (() => { for (let i = 0; i < model.n; i++) if (model.end[i] >= 0 && model.end[i] - model.born[i] <= 30) return i; return -1; })();
// The same day while it is still being read: some tokens without a read, stats.read below born.
const reading = (() => {
  const m = { ...full, end: [...full.end], stats: { ...full.stats } };
  for (let i = 3; i < m.n; i += 97) if (i !== busy) m.end[i] = -1;
  m.stats.read = m.end.filter((e) => e >= 0).length;
  return m;
})();
const unread = reading.end.indexOf(-1);

// Checks use the ink each line covers.
const inside = (t, W, H) => t.ink.left >= 0 && t.ink.right <= W && t.ink.top >= 0 && t.ink.bottom <= H;
const overlap = (p, q) => p.ink.left < q.ink.right && q.ink.left < p.ink.right && p.ink.top < q.ink.bottom && q.ink.top < p.ink.bottom;

function checkLayout(lay) {
  const credit = lay.texts.filter((t) => t.text.includes(ATTRIBUTION));
  assert.ok(credit.length >= 1, `${lay.kind}: no attribution`);
  // Numbers read on Solana are credited to Solana, next to the Coingecko credit.
  const sol = lay.texts.filter((t) => t.text.includes(SOLANA_CREDIT));
  assert.ok(sol.length >= 1, `${lay.kind}: no Solana credit`);
  credit.push(...sol);
  for (const t of credit) assert.ok(inside(t, lay.W, lay.H), `${lay.kind}: attribution outside the image`);
  for (const t of lay.texts) {
    assert.ok(inside(t, lay.W, lay.H), `${lay.kind}: "${t.text}" outside the image`);
    assert.ok(t.text.length > 0, `${lay.kind}: empty text box`);
  }
  for (let i = 0; i < lay.texts.length; i++) for (let j = i + 1; j < lay.texts.length; j++) {
    const a = lay.texts[i], b = lay.texts[j];
    assert.ok(!overlap(a, b), `${lay.kind}: "${a.text}" overlaps "${b.text}"`);
  }
  // No text over the photograph's circle, other than labels placed outside it.
  const { g } = lay;
  for (const t of lay.texts) {
    const nx = Math.max(t.ink.left, Math.min(g.cx, t.ink.right)), ny = Math.max(t.ink.top, Math.min(g.cy, t.ink.bottom));
    assert.ok(Math.hypot(nx - g.cx, ny - g.cy) > g.rOut, `${lay.kind}: "${t.text}" covers the trails`);
  }
}

test('every image carries the attribution; no text leaves the image, overlaps or covers the trails', () => {
  for (const m of [model, full, reading]) {
    checkLayout(posterLayout(m, names));
    checkLayout(ogLayout(m));
    for (const i of [busy, quick, unread, 0, m.n - 1]) if (i >= 0) checkLayout(tokenLayout(m, names, i));
  }
  // Real tickers whose descenders reach the name line (6 Dec 2026): the name moves down instead.
  for (const [sym, name] of [['$QSPK', '$QUANTUM SOL'], ['Wake up', '$leeping Lion'], ['gypsy', 'Jumpy guy']]) {
    const nm = { ...names, sym: [...names.sym], name: [...names.name] };
    nm.sym[busy] = sym; nm.name[busy] = name;
    checkLayout(tokenLayout(full, nm, busy));
  }
  // The token image rings the trail's head; an unread token has no trail and no ring.
  assert.equal(tokenLayout(full, names, busy).marks.filter((k) => k.kind === 'ring').length, 1);
  assert.equal(tokenLayout(reading, names, unread).marks.length, 0);
});

test('a line whose stat is missing is left out, never invented', () => {
  const bare = { ...model, stats: { born: model.stats.born } };
  const poster = posterLayout(bare, names).texts.map((t) => t.text).join(' ');
  assert.match(poster, new RegExp(`${fmtInt(model.stats.born)} tokens were born on Solana`));
  assert.doesNotMatch(poster, /went quiet|after midnight|read so far|were read|not read|busiest/);
  const og = ogLayout(bare).texts.map((t) => t.text).join(' ');
  assert.doesNotMatch(og, /went quiet|after midnight|not read/);
  const rich = posterLayout(full, names).texts.map((t) => t.text).join(' ');
  assert.match(rich, new RegExp(`Half went quiet within ${medianText(full.stats.medianMin)}`));
  assert.match(rich, new RegExp(`${fmtInt(full.stats.pastMidnight)} traded after midnight`));
  // A line ends at a trade: the words say so.
  assert.match(rich, /from its first pool to its last trade\./);
  assert.doesNotMatch(rich, /had a transaction|last transaction/);
  assert.doesNotMatch(rich, /still trading|read so far|were read|not read/);
  // A complete day with tokens never read says how many were, under how to read it.
  const partial = posterLayout(reading, names);
  assert.ok(reading.stats.read < reading.stats.born);
  const note = partial.texts.find((t) => t.text.includes(' were read.'));
  assert.equal(note?.text, `${fmtInt(reading.stats.read)} of ${fmtInt(reading.stats.born)} tokens were read.`);
  assert.ok(note.left >= 1480, 'the read count sits in the right column');
  // No busiest list: no trail labels.
  const labels = (m) => posterLayout(m, names).texts.filter((t) => t.style === TEXT.posterLabel).length;
  assert.equal(labels(model), 0);
  assert.ok(labels(full) > 0 && labels(full) <= 5);
});

test('after midnight is said with its window (SPEC 6b): "in the hour after midnight"', () => {
  assert.equal(windowWords(60), 'the hour');
  assert.equal(windowWords(120), 'the 2 hours');
  assert.equal(windowWords(50), 'the 50 minutes');
  assert.equal(afterMidnight({ pastWindowMin: 60 }), 'in the hour after midnight');
  assert.equal(afterMidnight({}), 'after midnight'); // a model from before the fixed window
  const m = { ...full, stats: { ...full.stats, pastWindowMin: 60 } };
  const poster = posterLayout(m, names);
  checkLayout(poster);
  const line = poster.texts.find((t) => t.text.includes(' traded '));
  assert.equal(line.text, `${fmtInt(full.stats.pastMidnight)} traded in the hour after midnight.`);
  // One sentence to a line under the lede.
  assert.ok(poster.texts.some((t) => t.text === `Half went quiet within ${medianText(full.stats.medianMin)}.`));
  // The og falls back to it when there is no median, and never on a day still in progress.
  const og = ogLayout({ ...m, stats: { ...m.stats, medianMin: null } });
  checkLayout(og);
  assert.match(og.texts.map((t) => t.text).join(' '), new RegExp(`${fmtInt(full.stats.pastMidnight)} traded in the hour`));
  const today = { ...m, complete: false, asOf: `${m.day}T14:20:31Z`, stats: { ...m.stats, medianMin: null } };
  assert.doesNotMatch(ogLayout(today).texts.map((t) => t.text).join(' '), /after midnight/);
});

test('births that were not read are said on the poster and the og (SPEC 6i)', () => {
  const gap = (from, to) => ({ from: `2026-12-06T${from}Z`, to: `2026-12-06T${to}Z` });
  const withGaps = (gaps) => ({ ...model, stats: { ...model.stats, birthGaps: gaps } });
  assert.equal(gapsText(model), null);
  assert.equal(gapsText(withGaps([])), null);
  assert.equal(gapsText(withGaps([gap('03:10:12', '03:39:40')])), 'Births from 03:10 to 03:40 UTC were not read.');
  // Cut to the day, overlapping spans merged, in time order.
  assert.equal(
    gapsText(withGaps([{ from: '2026-12-05T22:00:00Z', to: '2026-12-06T01:05:00Z' }, gap('11:00:00', '11:30:00'), gap('11:20:00', '11:45:00'), { from: '2026-12-06T23:50:00Z', to: '2026-12-07T02:00:00Z' }])),
    'Births from 00:00 to 01:05, from 11:00 to 11:45 and from 23:50 to 24:00 UTC were not read.',
  );
  assert.equal(gapsText(withGaps([{ from: '2026-12-07T01:00:00Z', to: '2026-12-07T02:00:00Z' }])), null); // another day
  assert.equal(
    gapsText(withGaps([gap('01:00:00', '01:10:00'), gap('02:00:00', '02:10:00'), gap('03:00:00', '03:10:00'), gap('04:00:00', '04:20:00')])),
    'Births in 4 spans between 01:00 and 04:20 UTC, 50 min in all, were not read.',
  );
  const three = [gap('01:00:00', '01:10:00'), gap('05:00:00', '06:10:00'), gap('22:00:00', '22:30:00')];
  const models = [withGaps([gap('03:10:12', '03:39:40')]), { ...full, stats: { ...full.stats, birthGaps: three } }, { ...reading, complete: false, asOf: `${reading.day}T14:20:31Z`, stats: { ...reading.stats, birthGaps: three } }];
  for (const m of models) {
    const want = gapsText(m);
    for (const lay of [posterLayout(m, names), ogLayout(m)]) {
      checkLayout(lay);
      assert.ok(lay.texts.map((t) => t.text).join(' ').includes(want), `${lay.kind}: no birth gap note`);
    }
  }
  // On the og the note sits just above the credit; the finding gives way when both cannot fit.
  const og = ogLayout({ ...full, stats: { ...full.stats, medianMin: 0.2, birthGaps: three } });
  checkLayout(og);
  assert.ok(og.texts.map((t) => t.text).join(' ').includes(gapsText({ ...full, stats: { birthGaps: three } })));
});

test('poster labels: busiest first, a ticker the atlas cannot draw gives way to the next busiest, counts with + when the model knows', () => {
  const m = { ...full, stats: { ...full.stats, busiest: full.stats.busiest.map((b) => ({ ...b })) } };
  const nm = { ...names, sym: [...names.sym] };
  const first = m.stats.busiest[0].index;
  nm.sym[first] = 'クマ';
  m.stats.busiest[0].sym = 'クマ';
  const lay = posterLayout(m, nm);
  checkLayout(lay);
  const labels = lay.texts.filter((t) => t.style === TEXT.posterLabel).map((t) => t.text);
  assert.equal(labels.length, 5);
  assert.ok(!labels.some((t) => t.includes('…') || t.includes('クマ')), 'no short mint, no undrawable ticker');
  assert.deepEqual(labels, m.stats.busiest.slice(1, 6).map((b) => tickerText(b.sym, TEXT.posterLabel)));
  // No capped array in the model: whether a count is a floor is unknown, so no counts.
  assert.equal(lay.texts.filter((t) => t.style === TEXT.posterKey && /^\d[\d,]*\+?$/.test(t.text)).length, 0);
  assert.match(lay.texts.map((t) => t.text).join(' '), /Five of the busiest tokens are named\./);
  // With capped (SPEC 6f): the count of the day under each ticker, "+" when a read stopped early.
  const capped = Array.from({ length: m.n }, (_, i) => (i === m.stats.busiest[1].index ? 1 : 0));
  const lay2 = posterLayout({ ...m, capped }, nm);
  checkLayout(lay2);
  const counts = lay2.texts.filter((t) => t.style === TEXT.posterKey && /^\d[\d,]*\+?$/.test(t.text)).map((t) => t.text);
  assert.deepEqual(counts, m.stats.busiest.slice(1, 6).map((b, k) => `${fmtInt(b.tx)}${k === 0 ? '+' : ''}`));
  assert.match(lay2.texts.map((t) => t.text).join(' '), /named, with their transactions that day\./);
});

test('a day still in progress says up to when, never the whole day', () => {
  const today = { ...reading, complete: false, asOf: `${reading.day}T14:20:31Z` };
  assert.equal(upTo(today), '14:20');
  assert.equal(upTo({ ...today, complete: true }), null);
  assert.equal(upTo({ ...today, asOf: '2026-12-07T01:30:00Z' }), null); // the day is over, reads go on
  const poster = posterLayout(today, names);
  checkLayout(poster);
  const words = poster.texts.map((t) => t.text).join(' ');
  assert.match(words, /00:00–14:20 UTC/);
  assert.match(words, /born on Solana by 14:20 UTC\./);
  assert.match(words, new RegExp(`${fmtInt(today.stats.read)} of ${fmtInt(today.stats.born)} tokens read so far\\.`));
  assert.doesNotMatch(words, /24:00|after midnight/);
  // Labels sit where the busiest trails start: on a day still being read, the busy trails run on to
  // the time of the read, and labels at their ends would all crowd there.
  const syms = poster.texts.filter((t) => t.style === TEXT.posterLabel).map((t) => t.text);
  const rings = poster.marks.filter((k) => k.kind === 'ring');
  const labelled = [];
  for (const b of today.stats.busiest) if (tickerText(b.sym, TEXT.posterLabel) === syms[labelled.length]) labelled.push(b.index);
  assert.ok(syms.length >= 2);
  assert.equal(labelled.length, syms.length);
  assert.equal(rings.length, syms.length);
  assert.ok(labelled.some((i) => !today.past[i] && today.end[i] < 14400), 'a labelled trail that ends within the day');
  rings.forEach((ring, k) => {
    const a = (Math.atan2(ring.x - poster.g.cx, poster.g.cy - ring.y) + 2 * Math.PI) % (2 * Math.PI);
    assert.ok(Math.abs(a - (2 * Math.PI * today.born[labelled[k]]) / 14400) < 1e-6, `${syms[k]} labelled at its start`);
  });
  const og = ogLayout(today);
  checkLayout(og);
  assert.match(og.texts.map((t) => t.text).join(' '), /by 14:20 UTC\./);
  assert.doesNotMatch(ogLayout(full).texts.map((t) => t.text).join(' '), /by \d/);
});

test('a long date stays inside every image; the token header shortens the month to fit its column', () => {
  for (const day of ['2026-12-10', '2026-11-30', '2026-09-30']) {
    const m = { ...full, day };
    checkLayout(posterLayout(m, names));
    checkLayout(ogLayout(m));
    const lay = tokenLayout(m, names, busy);
    checkLayout(lay);
    assert.match(lay.texts[0].text, /^Long Exposure · \d+ [A-Z][a-z]{2} 2026$/);
    assert.ok(lay.texts[0].ink.right <= LAYOUT.side.right, lay.texts[0].text);
  }
  // So does a count of births in six figures, on the og image.
  for (const born of [99999, 123456, 999999]) {
    const og = ogLayout({ ...full, stats: { ...full.stats, born } });
    checkLayout(og);
    const big = og.texts.find((t) => t.text === fmtInt(born));
    assert.ok(big && big.ink.right <= LAYOUT.side.right + 4, fmtInt(born));
  }
});

test('words and numbers', () => {
  assert.equal(fmtInt(40798), '40,798');
  assert.equal(fmtInt(999), '999');
  assert.equal(fmtInt(1234567), '1,234,567');
  assert.equal(dayLong('2026-12-06'), '6 December 2026');
  assert.equal(dayShort('2026-12-10'), '10 Dec 2026');
  assert.equal(hhmm(0), '00:00');
  assert.equal(hhmm(6905), '11:30');
  assert.equal(hhmm(14400), '24:00');
  assert.equal(duration(0.4), 'under 1 min');
  assert.equal(duration(2), '2 min');
  assert.equal(duration(749), '12 h 29 min');
  assert.equal(duration(119.8), '2 h');
  assert.equal(medianText(36.8), '37 minutes');
  assert.equal(medianText(150), '2.5 hours');
  // Under ten minutes, minutes with one decimal (0.1 at least: the model keeps tenths of a minute),
  // as on the page and in the README.
  assert.equal(medianText(0.8), '0.8 minutes');
  assert.equal(medianText(1), '1.0 minutes');
  assert.equal(medianText(1.7), '1.7 minutes');
  assert.equal(medianText(0), '0.1 minutes');
  assert.equal(medianText(2), '2.0 minutes');
  assert.equal(medianText(null), '');
  // Under ten minutes with its tenth: 6 Dec 2026's 2.7 minutes is not "3 minutes".
  assert.equal(medianText(2.7), '2.7 minutes');
  assert.equal(medianText(9.96), '10 minutes');
  assert.equal(medianText(17.8), '18 minutes');
  assert.equal(medianText(120), '2 hours');
});

test('a day whose trade ends are not read yet says "newest transaction" on the poster, the og and the token image', () => {
  // The hour after midnight is over; its pools are checked for their last trade after 01:00 UTC (stats.ends).
  const m = { ...full, complete: false, asOf: '2026-12-07T00:40:00Z', stats: { ...full.stats, pastWindowMin: 60, ends: { pools: 0, readPools: 900 } } };
  const poster = posterLayout(m, names);
  checkLayout(poster);
  const words = poster.texts.map((t) => t.text).join(' ');
  assert.match(words, /from its first pool to its newest transaction so far\./);
  assert.match(words, new RegExp(`${fmtInt(full.stats.pastMidnight)} had a transaction in the hour after midnight\\.`));
  assert.doesNotMatch(words, /last trade|traded|last transaction/);
  const og = ogLayout({ ...m, stats: { ...m.stats, medianMin: null } });
  checkLayout(og);
  assert.match(og.texts.map((t) => t.text).join(' '), /had a transaction in the hour after midnight\./);
  // The og card's median names its measure; the poster's stays short (its how-to says it).
  const ogMedian = ogLayout(m);
  checkLayout(ogMedian);
  assert.match(ogMedian.texts.map((t) => t.text).join(' '), new RegExp(`Half went quiet within ${medianText(full.stats.medianMin)}, counted to their newest transaction\\.`));
  assert.match(words, new RegExp(`Half went quiet within ${medianText(full.stats.medianMin)}\\.`));
  const val = (f, label) => f.find((x) => x.label === label)?.value;
  const quiet = m.past.findIndex((p, i) => !p && m.end[i] > m.born[i] + 600);
  const facts = tokenFacts(m, quiet);
  assert.equal(val(facts, 'Newest transaction'), `${hhmm(m.end[quiet])} UTC`);
  assert.equal(val(facts, 'Last trade'), undefined);
  // The longer label fits its cell on every kind of token.
  for (const i of [busy, quick, quiet, m.past.indexOf(1)]) checkLayout(tokenLayout(m, names, i));
  // Once nearly every read pool has its trade end, the finished day's words.
  const ended = { ...m, stats: { ...m.stats, ends: { pools: 900, readPools: 900 } } };
  assert.match(posterLayout(ended, names).texts.map((t) => t.text).join(' '), /from its first pool to its last trade\./);
  assert.equal(val(tokenFacts(ended, quiet), 'Last trade'), `${hhmm(m.end[quiet])} UTC`);
});

test('a day finished without its trade ends says "newest transaction" on the poster, the og and the token image, with no "so far"', () => {
  // Finished at 12 h with its trade ends still failing: its lines end at each token's newest transaction.
  const m = { ...full, complete: true, asOf: '2026-12-07T12:00:00Z', stats: { ...full.stats, pastWindowMin: 60, ends: { pools: 0, readPools: 900 } } };
  assert.equal(tradeEnds(m), false);
  const poster = posterLayout(m, names);
  checkLayout(poster);
  const words = poster.texts.map((t) => t.text).join(' ');
  assert.match(words, /from its first pool to its newest transaction\./);
  assert.match(words, new RegExp(`${fmtInt(full.stats.pastMidnight)} had a transaction in the hour after midnight\\.`));
  assert.doesNotMatch(words, /last trade|traded|so far/);
  // The og shows the count after midnight when there is no median.
  assert.match(ogLayout({ ...m, stats: { ...m.stats, medianMin: null } }).texts.map((t) => t.text).join(' '), /had a transaction in the hour after midnight\./);
  // With a median, the og names its measure (9 Dec 2026: 9.2 minutes), fits its column, and the
  // poster keeps its short line and the count after midnight.
  const nine = { ...m, stats: { ...m.stats, medianMin: 9.2 } };
  const og = ogLayout(nine);
  checkLayout(og);
  assert.match(og.texts.map((t) => t.text).join(' '), /Half went quiet within 9\.2 minutes, counted to their newest transaction\./);
  const p9 = posterLayout(nine, names).texts.map((t) => t.text).join(' ');
  assert.match(p9, /Half went quiet within 9\.2 minutes\. .*had a transaction in the hour after midnight\./);
  assert.doesNotMatch(p9, /counted to/);
  const val = (f, label) => f.find((x) => x.label === label)?.value;
  const quiet = m.past.findIndex((p, i) => !p && m.end[i] > m.born[i] + 600);
  assert.equal(val(tokenFacts(m, quiet), 'Newest transaction'), `${hhmm(m.end[quiet])} UTC`);
  assert.equal(val(tokenFacts(m, quiet), 'Last trade'), undefined);
  // With nearly every read pool's trade end (90%), a finished day's words.
  const ended = { ...m, stats: { ...m.stats, ends: { pools: 810, readPools: 900 } } };
  assert.equal(tradeEnds(ended), true);
  assert.match(posterLayout(ended, names).texts.map((t) => t.text).join(' '), /from its first pool to its last trade\./);
  assert.doesNotMatch(ogLayout(ended).texts.map((t) => t.text).join(' '), /counted to/);
});

test('ticker labels: emoji dropped, other scripts and look-alikes shown as the short mint', () => {
  const s = TEXT.posterLabel, mint = '21XeAbCdEfGh1234pump';
  assert.equal(labelText('Blip', mint, s), 'Blip');
  assert.equal(labelText('made\u{1F1FA}\u{1F1F8}', mint, s), 'made');
  assert.equal(labelText('クマ', mint, s), '21Xe…pump');
  assert.equal(labelText('bоbіnа', mint, s), '21Xe…pump');
  assert.equal(labelText('\u{1F911}\u{1F911}', mint, s), '21Xe…pump');
  assert.equal(labelText('ABCDEFGHIJKLMNOPQRSTU', mint, s), 'ABCDEFGHIJKLM…');
  assert.equal(labelText('', '', s), '');
  // The poster's labels take no stand-in: an undrawable ticker is skipped.
  assert.equal(tickerText('クマ', s), '');
  assert.equal(tickerText('\u{1F911}\u{1F911}', s), '');
  assert.equal(tickerText('made\u{1F1FA}\u{1F1F8}', s), 'made');
});

test('token facts name what is measured; floors and the time past midnight show +', () => {
  const val = (f, label) => f.find((x) => x.label === label)?.value;
  const past = full.past.indexOf(1);
  assert.ok(past >= 0);
  // After midnight, its time unknown: first to last runs to midnight at least.
  let f = tokenFacts(full, past);
  assert.equal(val(f, 'Last trade'), 'after midnight');
  assert.equal(val(f, 'Birth to last trade'), `${duration((14400 - full.born[past]) / 10)}+`);
  assert.equal(val(f, 'Traded for'), undefined);
  // A time in the details changes neither: an in-day one (SPEC 6a), nor a later one (older reads,
  // where the newest signature after midnight can be the burn).
  const bornS = Date.parse(`${full.day}T00:00:00Z`) / 1000 + full.born[past] * 6;
  for (const lastTx of [`${full.day}T23:10:00Z`, '2026-12-07T00:22:00Z']) {
    f = tokenFacts(full, past, { born: new Date(bornS * 1000).toISOString(), lastTx, pools: [] });
    assert.equal(val(f, 'Last trade'), 'after midnight');
    assert.equal(val(f, 'Birth to last trade'), `${duration((14400 - full.born[past]) / 10)}+`);
  }
  // A token that went quiet that day ignores a later time in the details (not activity of the day).
  const quiet = full.past.findIndex((p, i) => !p && full.end[i] > full.born[i] + 600);
  f = tokenFacts(full, quiet, { lastTx: '2026-12-07T03:23:17Z', pools: [] });
  assert.equal(val(f, 'Last trade'), `${hhmm(full.end[quiet])} UTC`);
  assert.equal(val(f, 'Birth to last trade'), duration((full.end[quiet] - full.born[quiet]) / 10));
  // Transactions: "+" from the model's capped (SPEC 6f), else from the pool reads, else from 1,000 up.
  const small = full.tx.findIndex((t, i) => t > 0 && t < 1000 && full.end[i] >= 0);
  assert.equal(val(tokenFacts(full, small), 'Transactions'), fmtInt(full.tx[small]));
  const capped = Array.from({ length: full.n }, (_, i) => (i === small ? 1 : 0));
  assert.equal(val(tokenFacts({ ...full, capped }, small), 'Transactions'), `${fmtInt(full.tx[small])}+`);
  assert.equal(val(tokenFacts({ ...full, capped }, busy), 'Transactions'), fmtInt(full.tx[busy]));
  assert.equal(val(tokenFacts(full, small, { pools: [{ full: true }, { full: false }] }), 'Transactions'), `${fmtInt(full.tx[small])}+`);
  assert.equal(val(tokenFacts(full, small, { pools: [{ full: true }, { full: null }] }), 'Transactions'), fmtInt(full.tx[small]));
  assert.equal(cappedOf(full, small, { pools: [['p', 'pump-fun', 0, 0, 0, null]] }), true); // tokens.json rows
  assert.equal(cappedOf(full, small), null);
  assert.equal(val(tokenFacts(full, busy), 'Transactions'), `${fmtInt(full.tx[busy])}${full.tx[busy] >= 1000 ? '+' : ''}`);
  // A move to PumpSwap after midnight (the model caps it at midnight) is never "24:00".
  const g = { ...full, grad: [...full.grad] };
  g.grad[busy] = 14400;
  assert.equal(val(tokenFacts(g, busy), 'Moved to PumpSwap'), 'after midnight');
  g.grad[busy] = 6905;
  assert.equal(val(tokenFacts(g, busy), 'Moved to PumpSwap'), '11:30 UTC');
  assert.equal(val(tokenFacts(reading, unread), 'Last trade'), 'not read yet');
  assert.equal(val(tokenFacts(reading, unread), 'Transactions'), undefined);
  assert.equal(val(tokenFacts(full, busy), 'Born'), `${hhmm(full.born[busy])} UTC`);
  // Every token's facts fit their cells (the layout check covers cut values and overlaps).
  for (const d of [null, { lastTx: '2026-12-07T05:09:00Z', pools: [{ full: false }] }]) checkLayout(tokenLayout(full, names, past, d));
});

// Golden pixel hashes (sha256 of the decoded RGB: zlib builds differ between Node versions, so the
// PNG bytes may too). After a deliberate change to the look:
//   UPDATE_RENDER_HASHES=1 node --test test/render.test.js
const HASHES = new URL('fixtures/render-hashes.json', import.meta.url);
const px = (png) => sha(decodePng(png).data);
function golden(key, got) {
  const all = fs.existsSync(HASHES) ? JSON.parse(fs.readFileSync(HASHES, 'utf8')) : {};
  if (process.env.UPDATE_RENDER_HASHES || !all[key]) {
    all._source = 'sha256 of the decoded RGB pixels of the renders in test/render.test.js';
    all[key] = got;
    fs.writeFileSync(HASHES, JSON.stringify(all, null, 2) + '\n');
  }
  return all[key];
}

test('renders of the sample fixture: PNGs of the right size, byte for byte repeatable, golden pixels', () => {
  clearCache();
  const og1 = renderOg(full);
  clearCache();
  const og2 = renderOg(full);
  assert.equal(sha(og1), sha(og2));
  const img = decodePng(og1);
  assert.equal(img.w, 1200);
  assert.equal(img.h, 630);
  assert.equal(img.channels, 3);
  const t1 = renderToken(full, names, busy), t2 = renderToken(full, names, busy);
  assert.equal(sha(t1), sha(t2));
  assert.notEqual(sha(t1), sha(renderToken(full, names, quick)));
  const poster = renderPoster(full, names);
  const p = decodePng(poster);
  assert.equal(p.w, 2400);
  assert.equal(p.h, 3000);
  assert.throws(() => renderToken(full, names, full.n), RangeError);
  // The fixture is shared: when it is refreshed, look at the renders, then update the hashes.
  const fixtureSha = sha(fs.readFileSync(new URL('fixtures/day-sample.json', import.meta.url)) + fs.readFileSync(new URL('fixtures/names-sample.json', import.meta.url)));
  const got = { fixture: fixtureSha, poster: sha(p.data), og: sha(img.data), token: px(t1) };
  const want = golden('sample', got);
  assert.equal(want.fixture, fixtureSha, 'test/fixtures/day-sample.json or names-sample.json changed: check the renders, then run UPDATE_RENDER_HASHES=1 node --test test/render.test.js');
  assert.deepEqual(got, want);
});

// A small synthetic day built here, so the golden hashes move only when the look does, not when the
// shared sample fixtures are refreshed.
function synthDay(n = 360) {
  let s = 0x2545f491;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const m = { day: '2026-12-06', asOf: '2026-12-07T06:00:00Z', groups: ['pump', 'launchpad', 'direct'], venues: ['pump-fun', 'meteora-dbc', 'pumpswap'], n };
  const born = Array.from({ length: n }, () => Math.floor(rnd() * 14400)).sort((a, b) => a - b);
  const end = [], past = [], group = [], venue = [], grad = [], tx = [], act = [];
  const nm = { attribution: ATTRIBUTION, mint: [], sym: [], name: [] };
  for (let i = 0; i < n; i++) {
    const r = rnd(), g = r < 0.8 ? 0 : r < 0.9 ? 1 : 2;
    const life = Math.floor(5 + 14400 * rnd() ** 4);
    const e = i % 17 === 5 ? -1 : Math.min(14400, born[i] + life);
    const t = e < 0 ? 0 : Math.max(1, Math.round(1400 * rnd() ** 3));
    const bins = Math.max(1, Math.ceil((e - born[i]) / 50)), k = Math.min(6, bins), a = [];
    if (e >= 0) for (let j = 0; j < k; j++) a.push(Math.floor((j * bins) / k), Math.max(1, Math.round(t / k)));
    end.push(e); past.push(e === 14400 && rnd() < 0.5 ? 1 : 0); group.push(g); venue.push(g);
    grad.push(g === 0 && t > 600 && e >= 0 ? Math.min(14399, born[i] + Math.floor((e - born[i]) / 2)) : -1);
    tx.push(t); act.push(a);
    nm.sym.push(`T${i}`); nm.name.push(`Token ${i}`);
    nm.mint.push(Array.from({ length: 44 }, () => B58[Math.floor(rnd() * 58)]).join(''));
  }
  Object.assign(m, { born, end, past, group, venue, grad, tx, act, sky: nm.mint.map(skyOf) });
  const read = [];
  for (let i = 0; i < n; i++) if (end[i] >= 0) read.push(i);
  const mins = read.map((i) => (end[i] - born[i]) / 10).sort((a, b) => a - b);
  m.stats = {
    born: n, read: read.length, medianMin: mins[mins.length >> 1], pastMidnight: read.filter((i) => past[i]).length,
    busiest: [...read].sort((a, b) => tx[b] - tx[a]).slice(0, 12).map((i) => ({ index: i, sym: nm.sym[i], tx: tx[i], end: end[i], past: past[i] })),
  };
  return { model: m, names: nm };
}

test('trails sit at the model\'s sky place; an older model without one is placed from its mints', () => {
  const { sky, ...bare } = full;
  assert.equal(placed(full, names), full);
  const p = placed(bare, names);
  assert.deepEqual(p.sky, names.mint.map(skyOf));
  assert.equal(placed(bare).sky.length, full.n);
});

test('deterministic render hash of a small synthetic day', () => {
  const { model: m, names: nm } = synthDay();
  clearCache();
  const got = {
    poster: px(renderPoster(m, nm)),
    og: px(renderOg(m)),
    token: px(renderToken(m, nm, m.stats.busiest[0].index)),
  };
  assert.deepEqual(got, golden('synthetic', got));
});
