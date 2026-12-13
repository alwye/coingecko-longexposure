// The server in replay over a data folder with the fixture day: every route, as a browser and X see it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { originOf, injectMeta, pageMeta, dayFinding, gapsText, afterMidnight, createServer, IDLE_MS, medianWords, tradeEnds } from '../src/routes.js';
import { medianText, medianLine } from '../src/render/index.js';
import { fmtMedian, shareFinding } from '../public/findings.js';
import { fx, DAY, TINY_PNG, fixtureDataDir } from './helpers/pipeline-day.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = fx.picks;
const ORIGIN = 'https://lx.example';
const UNKNOWN = 'So11111111111111111111111111111111111111112';

let proc;
let port;
let data;
let startLog = '';

function request(pathname, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const body = res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw) : raw;
        resolve({ status: res.statusCode, headers: res.headers, raw, body, text: body.toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}
const json = async (p, o) => {
  const r = await request(p, o);
  return { ...r, json: JSON.parse(r.text) };
};

test.before(async () => {
  // The fixture day as a finished day whose trade ends were read: its lines end at trades.
  data = fixtureDataDir({ ends: true });
  proc = spawn(process.execPath, ['src/server.js', '--replay', data.dir], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', PUBLIC_URL: ORIGIN, COINGECKO_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15_000);
    const on = (c) => {
      out += c;
      const m = /Long Exposure on http:\/\/127\.0\.0\.1:(\d+) \(replay\)/.exec(out);
      if (m) {
        clearTimeout(timer);
        startLog = out;
        resolve(Number(m[1]));
      }
    };
    proc.stdout.on('data', on);
    proc.stderr.on('data', on);
    proc.on('exit', (code) => reject(new Error(`server exited ${code}: ${out}`)));
  });
});

test.after(() => {
  proc?.kill('SIGTERM');
});

const assertHead = (body) => {
  assert.deepEqual(Object.keys(body).slice(0, 3), ['attribution', 'attributionUrl', 'mode']);
  assert.equal(body.attribution, 'Powered by Coingecko API');
  assert.equal(body.attributionUrl, 'https://www.coingecko.com/en/api/');
  assert.equal(body.mode, 'replay');
};

test('pages carry the title and the og and twitter meta of what they show', async () => {
  const home = await request('/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /^text\/html/);
  assert.match(home.headers['content-security-policy'], /default-src 'self'/);
  assert.match(home.text, /<title>Long Exposure · Solana · 6 December 2026<\/title>/);
  assert.equal(home.text.match(/<title>/g).length, 1);
  assert.equal(home.text.match(/property="og:title"/g).length, 1);
  assert.equal(home.text.match(/name="description"/g).length, 1);
  assert.match(home.text, /<meta property="og:image" content="https:\/\/lx\.example\/img\/2026-12-06-og\.png">/);
  assert.match(home.text, /<meta property="og:url" content="https:\/\/lx\.example\/">/);
  assert.match(home.text, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(home.text, /10 tokens were born on Solana on 6 December 2026\./);

  const day = await request(`/d/${DAY}`);
  assert.equal(day.status, 200);
  assert.match(day.text, /og:url" content="https:\/\/lx\.example\/d\/2026-12-06"/);

  const i = data.names.mint.indexOf(P.grad);
  const tok = await request(`/t/${P.grad}`);
  assert.equal(tok.status, 200);
  assert.ok(tok.text.includes(`<title>$${data.names.sym[i].replace(/&/g, '&amp;').replace(/</g, '&lt;')} · Long Exposure</title>`));
  assert.ok(tok.text.includes(`content="${ORIGIN}/img/t/${P.grad}.png"`));
  // The venue by its display name (style.js venueName), not the Coingecko dex id.
  assert.match(tok.text, /Born 02:21 UTC on 6 December 2026 on pump\.fun\./);
  // A count that is a floor (the day model's capped, SPEC change 6f) shows '+'.
  assert.ok(tok.text.includes(`${data.model.tx[i].toLocaleString('en-US')}${data.model.capped[i] === 1 ? '+' : ''} transactions read.`));
  // A token that traded in the hour after midnight (SPEC change 6b): its last trade of the day,
  // then the window.
  const k = data.model.past.indexOf(1);
  assert.ok(k >= 0, 'the fixture day has a token that traded after midnight');
  const past = await request(`/t/${data.names.mint[k]}`);
  const lastIso = new Date(data.details.last[k] * 1000).toISOString();
  assert.ok(past.text.includes(`Last trade that day at ${lastIso.slice(11, 16)} UTC. It traded in the hour after midnight.`), past.text.slice(0, 2000));
  assert.match(home.text, /\d+ traded in the hour after midnight\./);
  assert.ok(!/had a transaction|[Ll]ast transaction/.test(home.text + past.text), 'trades, not transactions, end a line');

  assert.equal((await request('/d/2026-12-05')).status, 404);
  assert.equal((await request(`/t/${UNKNOWN}`)).status, 404);
  const none = await request('/no/such/page');
  assert.equal(none.status, 404);
  assert.match(none.headers['content-type'], /^text\/html/);
  const about = await request('/about');
  assert.equal(about.status, 200);
  // A day's files are megabytes, and the page says so.
  // 6 to 12 Dec 2026: the day file 2.1 to 2.7 MB, the names 2.8 to 3.6 MB.
  assert.match(about.text, /Each day is two JSON files of 2 to 4 MB anyone can read: <code>\/api\/day\/YYYY-MM-DD<\/code> for the trails and the numbers, and <code>\/api\/day\/YYYY-MM-DD\/names<\/code> for tickers\./);
  assert.doesNotMatch(about.text, /small file/);
  // Replay has no live day.
  const today = await request('/today');
  assert.equal(today.status, 302);
  assert.equal(today.headers.location, '/');
});

test('the day API: attribution first, ETag and 304, gzip, HEAD', async () => {
  const d = await json(`/api/day/${DAY}`);
  assert.equal(d.status, 200);
  assertHead(d.json);
  assert.equal(d.json.day, DAY);
  assert.equal(d.json.complete, true);
  assert.equal(d.json.n, 10);
  assert.equal(d.json.stats.born, 10);
  assert.ok(d.headers.etag);
  assert.equal(d.headers['cache-control'], 'public, max-age=600');

  const again = await request(`/api/day/${DAY}`, { headers: { 'if-none-match': d.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.raw.length, 0);

  const gz = await request(`/api/day/${DAY}`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.deepEqual(JSON.parse(gz.text), d.json);

  const head = await request(`/api/day/${DAY}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  assert.equal(Number(head.headers['content-length']), d.raw.length);

  const n = await json(`/api/day/${DAY}/names`);
  assert.equal(n.status, 200);
  assertHead(n.json);
  assert.deepEqual(n.json.mint, data.names.mint);

  assert.equal((await json('/api/day/2026-12-05')).status, 404);
  const bad = await json('/api/day/yesterday');
  assert.equal(bad.status, 400);
  assertHead(bad.json);
  const today = await json('/api/today');
  assert.equal(today.status, 404);
  assertHead(today.json);
});

test('days, token, find', async () => {
  const days = await json('/api/days');
  assertHead(days.json);
  assert.deepEqual(days.json.days, [{ day: DAY, complete: true, born: 10, asOf: '2026-12-07T05:00:00Z' }]);

  const t = await json(`/api/token/${P.grad}`);
  assert.equal(t.status, 200);
  assertHead(t.json);
  assert.equal(t.json.mint, P.grad);
  assert.equal(t.json.pastMidnight, data.model.past[data.names.mint.indexOf(P.grad)] === 1);
  assert.equal(t.json.pools.length, 2);
  assert.equal((await json('/api/token/not-an-address')).status, 400);
  assert.equal((await json(`/api/token/${UNKNOWN}`)).status, 404);

  const i = data.names.mint.indexOf(P.partial);
  const f = await json(`/api/find?q=${encodeURIComponent(`$${data.names.sym[i]}`)}`);
  assert.equal(f.status, 200);
  assertHead(f.json);
  assert.ok(f.json.matches.some((m) => m.mint === P.partial && m.day === DAY));
  assert.equal((await json(`/api/find?q=${P.partial}`)).json.matches[0].mint, P.partial);
  assert.equal((await json('/api/find?q=')).status, 400);
  assert.equal((await json(`/api/find?q=${'x'.repeat(65)}`)).status, 400);
});

test('images: stored day images, token images on demand, 404 for what is not recorded', async () => {
  const poster = await request(`/img/${DAY}.png`);
  assert.equal(poster.status, 200);
  assert.equal(poster.headers['content-type'], 'image/png');
  assert.deepEqual(poster.body, TINY_PNG);
  assert.equal(poster.headers['cache-control'], 'public, max-age=3600');
  assert.deepEqual((await request(`/img/${DAY}-og.png`)).body, TINY_PNG);
  assert.equal((await request('/img/2026-12-05.png')).status, 404);
  assert.equal((await request(`/img/t/${UNKNOWN}.png`)).status, 404);

  // Rendered by src/render when it is installed (on a render worker, in replay too); a plain 503 when
  // it is not.
  const tok = await request(`/img/t/${P.grad}.png`);
  if (fs.existsSync(path.join(ROOT, 'src', 'render', 'index.js'))) {
    assert.equal(tok.status, 200);
    assert.equal(tok.headers['content-type'], 'image/png');
    assert.equal(tok.body.subarray(1, 4).toString(), 'PNG');
    assert.equal(Number(tok.headers['content-length']), tok.raw.length);
    assert.equal(tok.headers['cache-control'], 'public, max-age=3600');
    const i = data.names.mint.indexOf(P.grad);
    const word = String(data.names.sym[i]).replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 24) || P.grad.slice(0, 8);
    const dl = await request(`/img/t/${P.grad}.png?download=1`);
    assert.equal(dl.headers['content-disposition'], `attachment; filename="long-exposure-${DAY}-${word}.png"`);
    assert.deepEqual(dl.body, tok.body); // kept, not drawn again
  } else {
    assert.equal(tok.status, 503);
    assert.match(tok.headers['content-type'], /^text\/plain/);
  }
});

test('images: ETag and 304, HEAD, and a download name with ?download=1', async () => {
  const poster = await request(`/img/${DAY}.png`);
  assert.equal(Number(poster.headers['content-length']), TINY_PNG.length);
  assert.match(poster.headers.etag, /^"[A-Za-z0-9_-]{22}"$/);
  assert.equal(poster.headers['content-disposition'], undefined);
  const again = await request(`/img/${DAY}.png`, { headers: { 'if-none-match': poster.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.raw.length, 0);
  const head = await request(`/img/${DAY}.png`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  assert.equal(Number(head.headers['content-length']), TINY_PNG.length);
  const dl = await request(`/img/${DAY}.png?download=1`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers['content-disposition'], `attachment; filename="long-exposure-${DAY}.png"`);
  assert.equal(dl.headers['cache-control'], 'public, max-age=3600');
  assert.deepEqual(dl.body, TINY_PNG);
  assert.equal((await request(`/img/${DAY}-og.png?download=1`)).headers['content-disposition'], `attachment; filename="long-exposure-${DAY}-card.png"`);
  assert.equal((await request(`/img/${DAY}.png?download=yes`)).headers['content-disposition'], undefined);
});

test('replay listens on HOST=localhost (answered without a DNS query)', async () => {
  const p = spawn(process.execPath, ['src/server.js', '--replay', data.dir], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0', HOST: 'localhost', COINGECKO_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    let out = '';
    const at = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15_000);
      const on = (c) => {
        out += c;
        const m = /Long Exposure on http:\/\/localhost:(\d+) \(replay\)/.exec(out);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      };
      p.stdout.on('data', on);
      p.stderr.on('data', on);
      p.on('exit', (code) => reject(new Error(`server exited ${code}: ${out}`)));
    });
    const live = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: at, path: '/livez' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }).on('error', reject);
    });
    assert.equal(live, 200);
  } finally {
    p.kill('SIGTERM');
  }
});

test('replay reads every recorded day before it listens', () => {
  const loaded = startLog.indexOf('Loaded 1 recorded day in ');
  assert.ok(loaded >= 0, startLog);
  assert.ok(loaded < startLog.indexOf('Long Exposure on http://'), startLog);
  assert.match(startLog, /Loaded 1 recorded day in \d+\.\d s\.\n/);
});

test('health, static files, fonts, methods', async () => {
  const h = await json('/healthz');
  assert.equal(h.status, 200);
  assertHead(h.json);
  assert.equal(h.json.ok, true);
  // Nothing tried to reach the network.
  assert.equal(h.json.blocked.attempts, 0);
  assert.equal((await json('/livez')).json.ok, true);

  if (fs.existsSync(path.join(ROOT, 'public', 'site.css'))) {
    const css = await request('/site.css');
    assert.equal(css.status, 200);
    assert.match(css.headers['content-type'], /^text\/css/);
  }
  const fontDir = path.join(ROOT, 'assets', 'fonts', 'newsreader');
  if (fs.existsSync(path.join(fontDir, 'Newsreader.ttf'))) {
    const font = await request('/fonts/newsreader/Newsreader.ttf');
    assert.equal(font.status, 200);
    assert.equal(font.headers['content-type'], 'font/ttf');
    assert.equal(font.raw.length, fs.statSync(path.join(fontDir, 'Newsreader.ttf')).size);
  }
  assert.equal((await request('/fonts/..%2F..%2Fpackage.json')).status, 404);
  assert.equal((await request('/fonts/Newsreader/../../package.json')).status, 404);
  assert.equal((await request('/nope.js')).status, 404);
  assert.equal((await request('/.env')).status, 404);
  const post = await request('/', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
});

test('origin and meta helpers', () => {
  const req = (headers) => ({ headers });
  assert.equal(originOf(req({ host: 'lx.test:3410' }), ''), 'http://lx.test:3410');
  assert.equal(originOf(req({ host: 'lx.test', 'x-forwarded-proto': 'https' }), ''), 'https://lx.test');
  assert.equal(originOf(req({ host: 'evil.test/"><script>' }), ''), '');
  assert.equal(originOf(req({ host: 'lx.test' }), ORIGIN), ORIGIN);
  const shell = '<html><head><title>x</title><meta property="og:title" content="old"><meta name="twitter:card" content="summary"><meta name="description" content="old"></head><body></body></html>';
  const html = injectMeta(shell, pageMeta({ kind: 'about', origin: ORIGIN, pathname: '/about' }));
  assert.equal(html.match(/og:title/g).length, 1);
  assert.equal(html.match(/twitter:card/g).length, 1);
  assert.ok(!html.includes('content="old"'));
  assert.match(html, /<title>Long Exposure · Every token born on Solana in one day<\/title>/);
  const meta = pageMeta({ kind: 'token', token: { mint: P.grad, sym: '<b>', day: DAY, born: '2026-12-06T02:21:01Z', lastTx: null, venue: 'pump-fun', tx: 3 }, origin: ORIGIN, pathname: '/t/x' });
  assert.ok(meta.html.includes('$&lt;b&gt;'));
  assert.ok(!meta.html.includes('<b>'));
  assert.equal(dayFinding({ day: DAY, complete: true, stats: { born: 1234, read: 0 } }), '1,234 tokens were born on Solana on 6 December 2026.');
  // A day still being read says its count is so far, and shows no count after midnight before there is one.
  assert.equal(
    dayFinding({ day: DAY, complete: false, stats: { born: 1234, read: 1000, medianMin: 17.94, pastMidnight: 0 } }),
    'So far 1,234 tokens were born on Solana on 6 December 2026. Half of those read so far went quiet within 18 minutes.',
  );
  // Under ten minutes, minutes with one decimal, as on the page and in the README (0.1 at least: the
  // model keeps tenths of a minute).
  assert.equal(
    dayFinding({ day: DAY, complete: true, stats: { born: 2, read: 2, medianMin: 0.4, pastMidnight: 0 } }),
    '2 tokens were born on Solana on 6 December 2026. Half went quiet within 0.4 minutes. 0 traded after midnight.',
  );
  // Under ten minutes it keeps its tenth: 6 Dec's median is 2.7 minutes, and "3 minutes" would round it up by a ninth.
  const median = (m) => dayFinding({ day: DAY, complete: true, stats: { born: 2, read: 2, medianMin: m } }).match(/within (.*?)\.(?: |$)/)[1];
  assert.deepEqual(
    [0, 0.1, 0.8, 1, 1.9, 2, 2.4, 2.7, 9.94, 17.8, 89.6, 90, 150, 1440].map(median),
    ['0.1 minutes', '0.1 minutes', '0.8 minutes', '1.0 minutes', '1.9 minutes', '2.0 minutes', '2.4 minutes', '2.7 minutes', '9.9 minutes', '18 minutes', '90 minutes', '1.5 hours', '2.5 hours', '24 hours'],
  );
});

test('meta copy follows the data rules: the hour after midnight, births not read, counts that are floors', () => {
  // SPEC change 6b: a fixed window after midnight.
  assert.equal(afterMidnight({ pastWindowMin: 60 }), 'in the hour after midnight');
  assert.equal(afterMidnight({ pastWindowMin: 120 }), 'in the 2 hours after midnight');
  assert.equal(afterMidnight({}), 'after midnight');
  const stats = { born: 12345, read: 12345, medianMin: 17.9, pastMidnight: 1234, pastWindowMin: 60 };
  assert.equal(
    dayFinding({ day: DAY, complete: true, stats }),
    '12,345 tokens were born on Solana on 6 December 2026. Half went quiet within 18 minutes. 1,234 traded in the hour after midnight.',
  );
  // SPEC change 6i: births that were not read are said, on the day page's description too.
  const gaps = [{ from: '2026-12-06T03:10:20Z', to: '2026-12-06T03:41:00Z' }, { from: '2026-12-06T23:50:00Z', to: '2026-12-07T00:20:00Z' }];
  assert.equal(gapsText({ day: DAY, stats: { birthGaps: gaps } }), 'Births from 03:10 to 03:41 and from 23:50 to 24:00 UTC were not read.');
  assert.equal(gapsText({ day: DAY, stats: { birthGaps: [] } }), null);
  assert.match(dayFinding({ day: DAY, complete: true, stats: { ...stats, birthGaps: gaps } }), /after midnight\. Births from 03:10 to 03:41 and from 23:50 to 24:00 UTC were not read\.$/);
  // Long medians in hours, as on the poster.
  assert.match(dayFinding({ day: DAY, complete: true, stats: { ...stats, medianMin: 150 } }), /went quiet within 2\.5 hours\./);

  // SPEC change 6f: a count that is a floor shows '+'; the after-midnight words come from the day.
  const token = { mint: P.grad, index: 1, sym: 'AAA', day: DAY, born: '2026-12-06T02:21:01Z', lastTx: '2026-12-06T23:59:00Z', venue: 'pump-fun', tx: 1000, pastMidnight: true, pools: [{ full: true }, { full: true }] };
  const tokenDay = { stats, capped: [0, 1, 0] };
  const meta = pageMeta({ kind: 'token', token, tokenDay, origin: ORIGIN, pathname: `/t/${P.grad}` });
  assert.ok(meta.html.includes('Last trade that day at 23:59 UTC. It traded in the hour after midnight. 1,000+ transactions read.'), meta.html);
  // The model's capped wins over the payload and the pools.
  const plainCount = pageMeta({ kind: 'token', token: { ...token, index: 0, tx: 1, pastMidnight: false, capped: true, pools: [{ full: false }] }, tokenDay, origin: ORIGIN });
  assert.ok(plainCount.html.includes('Last trade that day at 23:59 UTC. 1 transaction read.'), plainCount.html);
  // Without the model: the payload's capped, else the pools' reads.
  assert.ok(pageMeta({ kind: 'token', token: { ...token, tx: 12, capped: true, pools: [] }, origin: ORIGIN }).html.includes('12+ transactions read.'));
  assert.ok(pageMeta({ kind: 'token', token: { ...token, tx: 12, pools: [{ full: false }] }, origin: ORIGIN }).html.includes('12+ transactions read.'));
  assert.ok(pageMeta({ kind: 'token', token: { ...token, tx: 12 }, origin: ORIGIN }).html.includes('12 transactions read.'));
  // A model from before the rule: a last trade after the day, with its date.
  assert.ok(pageMeta({ kind: 'token', token: { ...token, lastTx: '2026-12-07T00:31:00Z' }, origin: ORIGIN }).html.includes('Last trade seen at 00:31 UTC on 7 December 2026.'));
});

test('a day whose trade ends are not read yet names the newest transaction in its meta', () => {
  // The hour after midnight is over; the pools are checked for their last trade after 01:00 UTC (stats.ends).
  const stats = { born: 12345, read: 12345, medianMin: 12.7, pastMidnight: 1234, pastWindowMin: 60, ends: { pools: 0, readPools: 13000 } };
  const reading = { day: DAY, complete: false, asOf: '2026-12-07T00:40:00Z', stats };
  assert.equal(tradeEnds(reading), false);
  assert.equal(dayFinding(reading), 'So far 12,345 tokens were born on Solana on 6 December 2026. Half went quiet within 13 minutes, counted to their newest transaction. 1,234 had a transaction in the hour after midnight.');
  const token = { mint: P.grad, index: 1, sym: 'AAA', day: DAY, born: '2026-12-06T02:21:01Z', lastTx: '2026-12-06T23:59:00Z', venue: 'pump-fun', tx: 12, pastMidnight: true, pools: [] };
  const meta = pageMeta({ kind: 'token', token, tokenDay: { ...reading, capped: [0, 0] }, origin: ORIGIN, pathname: `/t/${P.grad}` });
  assert.ok(meta.html.includes('Newest transaction that day at 23:59 UTC. It had a transaction in the hour after midnight. 12 transactions read.'), meta.html);
  assert.doesNotMatch(meta.html, /Last trade|traded/);
  // Once nearly every read pool has its trade end (90%), the finished day's words.
  const ended = { ...reading, stats: { ...stats, ends: { pools: 11700, readPools: 13000 } } };
  assert.equal(tradeEnds(ended), true);
  assert.match(dayFinding(ended), /1,234 traded in the hour after midnight\.$/);
  assert.ok(pageMeta({ kind: 'token', token, tokenDay: { ...ended, capped: [0, 0] }, origin: ORIGIN }).html.includes('Last trade that day at 23:59 UTC. It traded in the hour after midnight.'));
  // A model from before stats.ends says "traded".
  assert.equal(tradeEnds({ day: DAY, complete: true, stats: {} }), true);
  assert.equal(tradeEnds({ day: DAY, complete: false, stats: {} }), true);
});

test('a day finished without its trade ends names the newest transaction in its meta', () => {
  // Finished at 12 h with its trade ends still failing: its lines end at each token's newest transaction.
  const stats = { born: 12345, read: 12345, medianMin: 12.7, pastMidnight: 1234, pastWindowMin: 60, ends: { pools: 0, readPools: 13000 } };
  const forced = { day: DAY, complete: true, asOf: '2026-12-07T12:00:00Z', stats };
  assert.equal(tradeEnds(forced), false);
  assert.equal(dayFinding(forced), '12,345 tokens were born on Solana on 6 December 2026. Half went quiet within 13 minutes, counted to their newest transaction. 1,234 had a transaction in the hour after midnight.');
  const token = { mint: P.grad, index: 1, sym: 'AAA', day: DAY, born: '2026-12-06T02:21:01Z', lastTx: '2026-12-06T23:59:00Z', venue: 'pump-fun', tx: 12, pastMidnight: true, pools: [] };
  const meta = pageMeta({ kind: 'token', token, tokenDay: { ...forced, capped: [0, 0] }, origin: ORIGIN, pathname: `/t/${P.grad}` });
  assert.ok(meta.html.includes('Newest transaction that day at 23:59 UTC. It had a transaction in the hour after midnight. 12 transactions read.'), meta.html);
  assert.doesNotMatch(meta.html, /Last trade|traded/);
  // With nearly every read pool's trade end (90%), a finished day's words.
  const ended = { ...forced, stats: { ...stats, ends: { pools: 11700, readPools: 13000 } } };
  assert.equal(tradeEnds(ended), true);
  assert.match(dayFinding(ended), /1,234 traded in the hour after midnight\.$/);
  assert.doesNotMatch(dayFinding(ended), /counted to/);
});

test('9 Dec 2026: the meta, the og card and the X post give the median with its measure, the same words', () => {
  // 9 Dec's stats (docs/days/2026-12-09.stats.json): 30,393 of 46,944 read pools with a trade end.
  const nine = { day: '2026-12-09', complete: true, stats: { born: 44039, read: 44039, medianMin: 9.2, pastMidnight: 1494, pastWindowMin: 60, ends: { pools: 30393, readPools: 46944 } } };
  const line = 'Half went quiet within 9.2 minutes, counted to their newest transaction.';
  assert.equal(dayFinding(nine), `44,039 tokens were born on Solana on 9 December 2026. ${line} 1,494 had a transaction in the hour after midnight.`);
  assert.equal(medianLine(nine), line);
  assert.equal(shareFinding(nine), line);
  const meta = pageMeta({ kind: 'day', entry: { day: nine.day, complete: true, model: { obj: nine } }, origin: ORIGIN, pathname: '/d/2026-12-09' }).html;
  assert.ok(meta.includes(`<meta property="og:description" content="44,039 tokens were born on Solana on 9 December 2026. ${line}`), meta);
  // A day whose lines end at trades says nothing more, on every surface.
  const twelve = { day: '2026-12-12', complete: true, stats: { born: 51582, read: 51582, medianMin: 1.7, ends: { pools: 55496, readPools: 55507 } } };
  for (const s of [medianLine(twelve), shareFinding(twelve)]) assert.equal(s, 'Half went quiet within 1.7 minutes.');
  assert.match(dayFinding(twelve), / Half went quiet within 1\.7 minutes\. /);
});

test('the median reads the same in the page, the images and the meta', () => {
  for (const m of [0, 0.05, 0.8, 1.99, 2, 2.04, 2.7, 9.94, 9.96, 17.8, 27.1, 89.4, 89.6, 90, 150, 600, 1439.9]) {
    const page = fmtMedian(m);
    assert.equal(medianText(m), page, `poster at ${m}`);
    assert.equal(medianWords(m), page, `meta at ${m}`);
  }
  assert.equal(medianWords(2.7), '2.7 minutes');
  assert.equal(medianWords(2), '2.0 minutes');
  assert.equal(medianWords(1.7), '1.7 minutes');
  assert.equal(medianWords(120), '2 hours');
});

test('a ticker with $ or & is written as text, not read as a replacement pattern', () => {
  const shell = '<html><head><title>Long Exposure</title></head><body><p>x</p></body></html>';
  for (const sym of ['&amp;onut', '<b>', '$&', "$'", '$`', '$$x', '$1']) {
    const html = injectMeta(shell, pageMeta({ kind: 'token', token: { mint: P.grad, sym, day: DAY, born: '2026-12-06T02:21:01Z', lastTx: null, venue: 'pump-fun', tx: 3 }, origin: ORIGIN, pathname: '/t/x' }));
    const escaped = `$${sym}`.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;');
    assert.ok(html.includes(`<title>${escaped} · Long Exposure</title>`), `${sym}: ${html.slice(0, 200)}`);
    assert.ok(html.includes(`<meta property="og:title" content="${escaped} · Long Exposure">`), sym);
    assert.equal(html.match(/<title>/g).length, 1, sym);
    assert.ok(html.endsWith('</head><body><p>x</p></body></html>'), sym);
  }
});

test('the server drops a socket idle for a minute', () => {
  const server = createServer({ mode: 'replay' });
  assert.equal(server.timeout, IDLE_MS);
  assert.equal(IDLE_MS, 60_000);
  assert.ok(server.headersTimeout > 0 && server.requestTimeout > 0);
});
