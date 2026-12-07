// Share helpers (public/share.js): page routes, the X post texts, the poster JPEG, the video format and labels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, dayPost, dayPostText, pickMime, pickJpegQuality, POSTER_JPEG, videoLabels, videoState, VIDEO } from '../public/share.js';
import { DAY } from '../public/gl.js';

const VERDICT = /\b(safe|buy|sell|avoid|scam|rug|profit|moon|dead|still trading)\b/i;

test('parseRoute reads the page paths', () => {
  assert.deepEqual(parseRoute('/'), { kind: 'latest' });
  assert.deepEqual(parseRoute('/today'), { kind: 'today' });
  assert.deepEqual(parseRoute('/d/2026-12-06'), { kind: 'day', day: '2026-12-06' });
  assert.deepEqual(parseRoute('/t/9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump'), { kind: 'token', mint: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump' });
  assert.deepEqual(parseRoute('/t/not-a-mint'), { kind: 'latest' });
  assert.deepEqual(parseRoute('/d/2026-12-6'), { kind: 'latest' });
});

test('the day post carries the finding, built from stats', () => {
  const model = { day: '2026-12-06', complete: true, n: 40798, stats: { born: 40798, medianMin: 17.9 } };
  const u = new URL(dayPost('https://example.org', model));
  assert.equal(u.origin + u.pathname, 'https://x.com/intent/post');
  assert.equal(u.searchParams.get('url'), 'https://example.org/d/2026-12-06');
  assert.equal(u.searchParams.get('text'), '40,798 tokens were born on Solana on 6 December 2026. Half went quiet within 18 minutes.');
  // No median: the count alone.
  assert.equal(dayPostText({ day: '2026-12-06', n: 12, stats: { born: 12 } }), '12 tokens were born on Solana on 6 December 2026.');
  // A day still being read keeps its count but not a median that may move.
  assert.equal(dayPostText({ day: '2026-12-06', complete: false, n: 9, stats: { born: 9, medianMin: 4 } }), '9 tokens were born on Solana on 6 December 2026.');
  // Today: so far, and the link is /today.
  const t = new URL(dayPost('https://example.org', { day: '2026-12-07', n: 812, stats: {} }, true));
  assert.equal(t.searchParams.get('url'), 'https://example.org/today');
  assert.equal(t.searchParams.get('text'), 'So far, 812 tokens were born on Solana on 7 December 2026.');
  for (const s of [u.searchParams.get('text'), t.searchParams.get('text')]) assert.doesNotMatch(s, VERDICT);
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
  assert.equal(videoState({ ...model, past: [1] }).beatLine, '8 had a transaction in the hour after midnight.');
  assert.deepEqual(videoLabels(st), { born: 'TOKENS BORN SO FAR', live: 'YET TO GO QUIET' });
  assert.deepEqual(videoLabels({ ...st, final: true }), { born: 'TOKENS BORN', live: 'HAD A TRANSACTION IN THE HOUR AFTER MIDNIGHT' });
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
