// Share helpers (public/share.js): page routes, the X post texts, the poster JPEG, the video format and labels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, dayPost, dayPostText, pickMime, pickJpegQuality, POSTER_JPEG, videoLabels, videoState, VIDEO, inProgress, todayRoute, recStatus } from '../public/share.js';
import { DAY } from '../public/gl.js';
import { postCredit, withCredit, xLength, X_LIMIT } from '../public/findings.js';

const VERDICT = /\b(safe|buy|sell|avoid|scam|rug|profit|moon|dead|still trading)\b/i;

test('parseRoute reads the page paths', () => {
  assert.deepEqual(parseRoute('/'), { kind: 'latest' });
  assert.deepEqual(parseRoute('/today'), { kind: 'today' });
  assert.deepEqual(parseRoute('/d/2026-12-06'), { kind: 'day', day: '2026-12-06' });
  assert.deepEqual(parseRoute('/t/9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump'), { kind: 'token', mint: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump' });
  assert.deepEqual(parseRoute('/index.html'), { kind: 'latest' });
  // Any other path is not a page: it does not play the newest day.
  for (const p of ['/t/not-a-mint', '/d/2026-12-6', '/nope', '/nope/', '/d/', '/today/x', '/index.htm', '//']) assert.deepEqual(parseRoute(p), { kind: 'none' }, p);
});

test('the day post carries the finding, built from stats', () => {
  const model = { day: '2026-12-06', complete: true, n: 12345, stats: { born: 12345, medianMin: 17.9 } };
  const u = new URL(dayPost('https://example.org', model));
  assert.equal(u.origin + u.pathname, 'https://x.com/intent/post');
  assert.equal(u.searchParams.get('url'), 'https://example.org/d/2026-12-06');
  assert.equal(u.searchParams.get('text'), '12,345 tokens were born on Solana on 6 December 2026. Half went quiet within 18 minutes. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  // Under ten minutes, minutes with one decimal, as under the circle.
  assert.equal(dayPostText({ ...model, stats: { born: 12345, medianMin: 1.7 } }), '12,345 tokens were born on Solana on 6 December 2026. Half went quiet within 1.7 minutes. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  // A day whose lines end at the newest transaction (9 Dec 2026) says so.
  const nine = { day: '2026-12-09', complete: true, n: 44039, stats: { born: 44039, medianMin: 9.2, ends: { pools: 30393, readPools: 46944 } } };
  assert.equal(dayPostText(nine), '44,039 tokens were born on Solana on 9 December 2026. Half went quiet within 9.2 minutes, counted to their newest transaction. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  // No median: the count alone.
  assert.equal(dayPostText({ day: '2026-12-06', n: 12, stats: { born: 12 } }), '12 tokens were born on Solana on 6 December 2026. Powered by Coingecko API (https://www.coingecko.com/en/api/).');
  // A day over but still being read keeps its count but not a median that may move.
  assert.equal(dayPostText({ day: '2026-12-06', complete: false, asOf: '2026-12-07T00:40:00Z', n: 9, stats: { born: 9, medianMin: 4 } }), '9 tokens were born on Solana on 6 December 2026. Powered by Coingecko API (https://www.coingecko.com/en/api/).');
  // A day in progress says so, wherever it was opened (/d/<day> as well as /today).
  assert.equal(dayPostText({ day: '2026-12-06', complete: false, asOf: '2026-12-06T15:00:00Z', n: 9, stats: { born: 9, medianMin: 4 } }), 'So far, 9 tokens were born on Solana on 6 December 2026. Powered by Coingecko API (https://www.coingecko.com/en/api/).');
  // Today: so far, and the link is /today.
  const t = new URL(dayPost('https://example.org', { day: '2026-12-07', n: 812, stats: {} }, true));
  assert.equal(t.searchParams.get('url'), 'https://example.org/today');
  assert.equal(t.searchParams.get('text'), 'So far, 812 tokens were born on Solana on 7 December 2026. Powered by Coingecko API (https://www.coingecko.com/en/api/).');
  for (const s of [u.searchParams.get('text'), t.searchParams.get('text')]) assert.doesNotMatch(s, VERDICT);
});

test('X posts carry the API link while they fit X\'s 280, the post\'s own link counted', () => {
  // X counts each link as 23, characters past U+10FF as 2, and the intent's url after a space.
  assert.equal(xLength('abc'), 3 + 1 + 23);
  assert.equal(xLength('see https://www.coingecko.com/en/api/ now'), 'see  now'.length + 23 + 24);
  assert.equal(xLength('(https://www.coingecko.com/en/api/)'), 2 + 23 + 24);
  assert.equal(xLength('クマ ·'), 2 * 2 + 2 + 24);
  assert.equal(postCredit(true), 'Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  assert.equal(postCredit(false, false), 'Powered by Coingecko API.');
  // The longest day post: a six-digit count, the longest month and day, a median with its measure.
  const worst = { day: '2026-09-30', complete: true, n: 123456, stats: { born: 123456, medianMin: 9.9, ends: { pools: 1, readPools: 900 } } };
  const text = dayPostText(worst);
  assert.equal(text, '123,456 tokens were born on Solana on 30 September 2026. Half went quiet within 9.9 minutes, counted to their newest transaction. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  assert.ok(xLength(text) <= X_LIMIT, String(xLength(text)));
  // A post that would not fit with the link keeps the credit without it.
  const head = `${'x'.repeat(189)}.`;
  assert.equal(withCredit(head, true), `${head} Powered by Coingecko API · transactions read on Solana.`);
  assert.ok(xLength(withCredit(head, true)) <= X_LIMIT);
  assert.equal(withCredit('Short.'), 'Short. Powered by Coingecko API (https://www.coingecko.com/en/api/).');
});

test('pickMime prefers MP4 and falls back to WebM', () => {
  const mr = (ok) => ({ isTypeSupported: (m) => ok.some((x) => m === x) });
  assert.equal(pickMime(mr(['video/mp4', 'video/mp4;codecs=avc1'])), 'video/mp4;codecs=avc1');
  assert.equal(pickMime(mr(['video/webm', 'video/webm;codecs=vp9'])), 'video/webm;codecs=vp9');
  assert.equal(pickMime(mr([])), null);
  assert.equal(pickMime(undefined), null);
});

test('the poster JPEG starts at quality 0.9 and steps down only to get under 5 MB', async () => {
  assert.equal(POSTER_JPEG.quality, 0.9);
  assert.equal(POSTER_JPEG.maxBytes, 5e6);
  const tried = [];
  const size = (table) => async (q) => { tried.push(q); return table[q]; };
  assert.deepEqual(await pickJpegQuality(size({ 0.9: 2.5e6 })), { quality: 0.9, size: 2.5e6 });
  assert.deepEqual(tried, [0.9]);
  tried.length = 0;
  assert.deepEqual(await pickJpegQuality(size({ 0.9: 6e6, 0.85: 5.2e6, 0.8: 4.1e6 })), { quality: 0.8, size: 4.1e6 });
  assert.deepEqual(tried, [0.9, 0.85, 0.8]);
  // Nothing fits: the smallest one tried.
  const last = await pickJpegQuality(() => 9e6);
  assert.equal(last.quality, POSTER_JPEG.steps.at(-1));
});

test('the video is 1080 x 1350 with the circle inside the frame', () => {
  assert.equal(VIDEO.W, 1080);
  assert.equal(VIDEO.H, 1350);
  assert.ok(VIDEO.cx - VIDEO.rOut > 40 && VIDEO.cx + VIDEO.rOut < VIDEO.W - 40);
  assert.ok(VIDEO.cy - VIDEO.rOut > 120, 'under the title');
});

test('the video counts births and tokens yet to go quiet, and lands on the hour after midnight', () => {
  const model = { day: '2026-12-06', complete: true, n: 100, stats: { born: 100, read: 100, pastMidnight: 8, pastWindowMin: 60, medianMin: 15.8 } };
  const st = videoState(model);
  assert.equal(st.when, 'Solana · 6 December 2026 · 00:00–24:00 UTC');
  assert.equal(st.target, DAY);
  assert.equal(st.showLive, true);
  assert.equal(st.finalLive, 8);
  assert.equal(st.share, '8%');
  assert.equal(st.finding, 'Half went quiet within 16 minutes.');
  assert.equal(st.beatLine, '', 'no per-token flags: no beat');
  assert.equal(videoState({ ...model, past: [1] }).beatLine, 'Still lit: the tokens that traded in the hour after midnight.');
  assert.deepEqual(videoLabels(st), { born: 'TOKENS BORN SO FAR', live: 'YET TO GO QUIET' });
  assert.deepEqual(videoLabels({ ...st, final: true }), { born: 'TOKENS BORN', live: 'TRADED IN THE HOUR AFTER MIDNIGHT' });
  assert.deepEqual(videoLabels({ ...videoState({ ...model, stats: { ...model.stats, pastWindowMin: undefined } }), final: true }).live, 'TRADED AFTER MIDNIGHT');
  for (const s of Object.values(videoLabels({ ...st, final: true }))) assert.doesNotMatch(s, /TRADING NOW|STILL TRADING/);
});

test('today\'s video stops at the latest read, with no after-midnight count or finding', () => {
  const model = { day: '2026-12-07', complete: false, asOf: '2026-12-07T14:30:00Z', n: 50, stats: { born: 50, read: 40, pastMidnight: 0, pastWindowMin: 60, medianMin: 9 } };
  const st = videoState(model, { today: true, target: 870 });
  assert.equal(st.when, 'Solana · 7 December 2026 · 00:00–14:30 UTC so far');
  assert.equal(st.target, 870);
  assert.equal(st.showLive, false);
  assert.equal(st.finding, '');
  assert.equal(videoState({ ...model, past: [1] }, { today: true, target: 870 }).beatLine, '', 'no beat on a day in progress');
  assert.equal(st.share, '');
  assert.deepEqual(videoLabels({ ...st, final: true }), { born: 'TOKENS BORN SO FAR', live: '' });
  assert.equal(videoState(model, { today: true, target: 5000 }).target, DAY);
});

test('the video and the post of a day whose trade ends are not read yet: no median, "had a transaction"', () => {
  // 6 Dec 2026 as finished: 2.7 minutes, with its tenth (it was "3 minutes" before).
  const done = { day: '2026-12-06', complete: true, n: 40764, stats: { born: 40764, read: 40764, pastMidnight: 1559, pastWindowMin: 60, medianMin: 2.7, ends: { pools: 43810, readPools: 43831 } } };
  assert.equal(dayPostText(done), '40,764 tokens were born on Solana on 6 December 2026. Half went quiet within 2.7 minutes. Powered by Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana.');
  const fin = videoState(done);
  assert.equal(fin.finding, 'Half went quiet within 2.7 minutes.');
  assert.equal(fin.share, '3.8%');
  assert.deepEqual(videoLabels({ ...fin, final: true }), { born: 'TOKENS BORN', live: 'TRADED IN THE HOUR AFTER MIDNIGHT' });
  // The same day at 00:40 the next day: lines end at the newest transaction, and the median would move.
  const reading = { ...done, complete: false, asOf: '2026-12-07T00:40:00Z', stats: { ...done.stats, medianMin: 12.7, ends: { pools: 0, readPools: 43831 } } };
  const st = videoState(reading);
  assert.equal(st.finding, '', 'the page shows no median under the circle before the day is finished');
  assert.deepEqual(videoLabels({ ...st, final: true }), { born: 'TOKENS BORN', live: 'HAD A TRANSACTION IN THE HOUR AFTER MIDNIGHT' });
  assert.equal(dayPostText(reading), '40,764 tokens were born on Solana on 6 December 2026. Powered by Coingecko API (https://www.coingecko.com/en/api/).');
  for (const s of [...Object.values(videoLabels({ ...st, final: true })), st.finding, st.beatLine]) assert.doesNotMatch(s, /LAST TRANSACTION|last transaction/);
});

test('a day in progress, and the page it was opened from', () => {
  const day = { day: '2026-12-07', complete: false, asOf: '2026-12-07T14:30:00Z' };
  assert.equal(inProgress(day), true);
  // Its 24 hours have passed: no longer in progress, even while reads go on.
  assert.equal(inProgress({ ...day, asOf: '2026-12-08T00:20:00Z' }), false);
  assert.equal(inProgress({ ...day, complete: true }), false);
  assert.equal(inProgress(null), false);
  // /today only when the page is /today: a day in progress opened at /d/<day> or /t/<mint> keeps its own address.
  assert.equal(todayRoute({ today: true, route: { kind: 'today' } }), true);
  assert.equal(todayRoute({ today: true, route: { kind: 'day', day: '2026-12-07' } }), false);
  assert.equal(todayRoute({ today: true, route: { kind: 'token', mint: 'x' } }), false);
  assert.equal(todayRoute({ today: false, route: { kind: 'today' } }), false);
  assert.equal(todayRoute(null), false);
});

test('the recording says what it is doing: the develop in percent, then the ending', () => {
  assert.equal(recStatus(0, 'open'), 'Recording the time-lapse: 0%');
  assert.equal(recStatus(0.426, 'develop'), 'Recording the time-lapse: 43%');
  assert.equal(recStatus(1.2, 'develop'), 'Recording the time-lapse: 100%');
  for (const phase of ['land', 'beat', 'hold']) assert.equal(recStatus(1, phase), 'Recording the ending');
});
