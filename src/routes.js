// The HTTP side: pages, the JSON API, images, static files, fonts and health. GET and HEAD only.
// ctx (from server.js): mode, days (FileDays or BundleDays), images (Images), publicDir, fontsDir,
// publicUrl, health() (live: tracker, Coingecko and RPC figures), today() (live: the current UTC
// day), now, log.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { head } from './day.js';
import { gzipOf } from './days.js';
import { ImagesUnavailable, imageEtag } from './images.js';
import { isAddress } from './solana.js';
import { DAY_RE, dayStart } from './util.js';
import { redact } from './log.js';
import { venueName } from '../public/style.js';

export const SECURITY = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data: https://assets.geckoterminal.com https://coin-images.coingecko.com https://assets.coingecko.com; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
};
const JSON_TYPE = 'application/json; charset=utf-8';
const STATIC_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*\.[a-z0-9]+$/;
const GZIP_MIN = 1024;
const POLL_OK_MS = 10 * 60_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const longDate = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
const hhmm = (s) => (Number.isFinite(s) ? new Date(s * 1000).toISOString().slice(11, 16) : null);
const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '0');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pad2 = (n) => String(n).padStart(2, '0');
const clock = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;

// The same words as the images (src/render/index.js), without loading the renderer here.
// The after-midnight window (SPEC change 6b): "in the hour after midnight" from stats.pastWindowMin;
// plain "after midnight" for a model from before the fixed window.
export function afterMidnight(stats) {
  const w = stats?.pastWindowMin;
  if (!(Number.isFinite(w) && w > 0)) return 'after midnight';
  const words = w === 60 ? 'the hour' : w % 60 === 0 ? `the ${w / 60} hours` : w === 1 ? 'the minute' : `the ${w} minutes`;
  return `in ${words} after midnight`;
}

function duration(min) {
  if (!(min >= 1)) return 'under 1 min';
  let h = Math.floor(min / 60);
  let m = Math.round(min - h * 60);
  if (m === 60) {
    h += 1;
    m = 0;
  }
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// "Births from HH:MM to HH:MM UTC were not read." from stats.birthGaps ([{from, to}] ISO, SPEC change
// 6i), each span cut to the day and widened to whole minutes; null when every birth was read.
export function gapsText(model) {
  const gaps = Array.isArray(model?.stats?.birthGaps) ? model.stats.birthGaps : [];
  const d0 = Date.parse(`${model.day}T00:00:00Z`);
  const d1 = d0 + 86_400_000;
  const spans = [];
  for (const g of gaps) {
    const a = Math.max(d0, Date.parse(g?.from));
    const b = Math.min(d1, Date.parse(g?.to));
    if (b > a) spans.push([Math.floor((a - d0) / 60_000), Math.ceil((b - d0) / 60_000)]);
  }
  if (!spans.length) return null;
  spans.sort((p, q) => p[0] - q[0]);
  const merged = [];
  for (const s of spans) {
    const last = merged.at(-1);
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  if (merged.length > 3) {
    const total = merged.reduce((sum, [a, b]) => sum + b - a, 0);
    return `Births in ${merged.length} spans between ${clock(merged[0][0])} and ${clock(merged.at(-1)[1])} UTC, ${duration(total)} in all, were not read.`;
  }
  const parts = merged.map(([a, b]) => `from ${clock(a)} to ${clock(b)}`);
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Births ${list} UTC were not read.`;
}

// A token's count is a floor ("+", SPEC change 6f) when a read of one of its pools stopped early: the
// day model's capped array, else the payload's capped, else its pools' reads.
function cappedToken(token, tokenDay) {
  const flags = tokenDay?.capped;
  if (Array.isArray(flags) && Number.isInteger(token.index) && token.index < flags.length) return flags[token.index] === 1 || flags[token.index] === true;
  if (typeof token.capped === 'boolean') return token.capped;
  return (token.pools ?? []).some((p) => p?.full === false);
}

// The file name a download is saved under: ASCII letters, digits, - and _ only.
const fileWord = (s, max = 24) => String(s ?? '').replace(/[^A-Za-z0-9_-]+/g, '').slice(0, max);

function accepts(req) {
  return /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
}

function send(req, res, status, type, body, { headers = {}, gzip = true, gz = null } = {}) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const h = { ...SECURITY, 'content-type': type, 'cache-control': 'no-store', ...headers };
  if (gzip && accepts(req) && buf.length >= GZIP_MIN) {
    buf = gz ?? zlib.gzipSync(buf);
    h['content-encoding'] = 'gzip';
    h.vary = 'accept-encoding';
  }
  h['content-length'] = buf.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

// The absolute origin for og:url and og:image: PUBLIC_URL, else this request's host.
export function originOf(req, publicUrl) {
  if (publicUrl) return publicUrl;
  const host = String(req.headers.host ?? '');
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return '';
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
  return `${proto === 'https' ? 'https' : 'http'}://${host}`;
}

// Under ten, one decimal ("2.7", "2" for 2.0); whole numbers from ten up.
const tenths = (v) => (v < 10 ? v.toFixed(1).replace(/\.0$/, '') : String(Math.round(v)));

// The median in words, as the page and the images say it (public/findings.js fmtMedian, render
// medianText): minutes with one decimal under ten ("1.7 minutes", "2.0 minutes"; 0.1 at least, as
// the model keeps tenths of a minute), "37 minutes", "2.5 hours".
export function medianWords(min) {
  if (!Number.isFinite(min) || min < 0) return '';
  const m = Math.max(1, Math.round(min * 10)) / 10;
  if (m < 10) return `${m.toFixed(1)} minutes`;
  if (min < 90) return `${tenths(min)} minutes`;
  return `${tenths(min / 60)} hours`;
}

// Whether a day's lines end at trades (public/findings.js tradeEnds): once its read pools nearly all
// have their trade end (stats.ends). Until then, and on a day finished without them, a line ends at
// the token's newest transaction. A model without stats.ends is taken as it is.
export function tradeEnds(model) {
  const e = model?.stats?.ends;
  if (!model || !e) return true;
  return Number.isFinite(e.pools) && e.readPools > 0 && e.pools >= 0.9 * e.readPools;
}

// The finding of a day in plain sentences, from its stats.
export function dayFinding(model) {
  const s = model.stats ?? {};
  const date = longDate(model.day);
  const lines = [model.complete ? `${fmt(s.born)} tokens were born on Solana on ${date}.` : `So far ${fmt(s.born)} tokens were born on Solana on ${date}.`];
  if (s.read && Number.isFinite(s.medianMin)) {
    // While some tokens are not read yet, of those read.
    // A day whose lines end at the newest transaction says so (public/findings.js shareFinding).
    lines.push(`${s.read >= s.born ? 'Half' : 'Half of those read so far'} went quiet within ${medianWords(s.medianMin)}${tradeEnds(model) ? '' : ', counted to their newest transaction'}.`);
  }
  // Before the day is finished, the count after midnight is only shown once there is one.
  if (s.read && (model.complete || s.pastMidnight > 0)) lines.push(`${fmt(s.pastMidnight)} ${tradeEnds(model) ? 'traded' : 'had a transaction'} ${afterMidnight(s)}.`);
  const gaps = gapsText(model);
  if (gaps) lines.push(gaps);
  return lines.join(' ');
}

// tokenDay: the day model of the token's day (its stats for the after-midnight words, capped for "+").
export function pageMeta({ kind, entry = null, token = null, tokenDay = null, origin = '', pathname = '/' }) {
  const site = 'Long Exposure';
  let title = `${site} · Every token born on Solana in one day`;
  let description = 'Every token born on Solana in one UTC day, drawn as one long-exposure photograph.';
  let image = null;
  let alt = 'A circle of light trails, one per token born that day.';
  if (entry && (kind === 'day' || kind === 'home' || kind === 'today')) {
    const day = entry.day;
    title = `${site} · Solana · ${longDate(day)}`;
    description = dayFinding(entry.model.obj) + (entry.complete ? '' : ' The day is still being read.');
    image = `/img/${day}-og.png`;
    alt = `Every token born on Solana on ${longDate(day)}, one trail of light each.`;
  }
  if (token && kind === 'token') {
    const name = token.sym ? `$${token.sym}` : token.mint.slice(0, 8);
    title = `${name} · ${site}`;
    const parts = [`Born ${hhmm(Date.parse(token.born) / 1000)} UTC on ${longDate(token.day)} on ${venueName(token.venue)}.`];
    // A day whose trade ends are not read yet names the token's newest transaction (without the
    // model, the payload's lastTx is taken for a last trade, as on a finished day).
    const trade = !tokenDay || tradeEnds(tokenDay);
    if (token.lastTx) {
      // The day is the photograph (SPEC change 6a): the last trade of the day. A model from before
      // that rule can name a later one, with its date.
      const last = Date.parse(token.lastTx) / 1000;
      const what = trade ? 'Last trade' : 'Newest transaction';
      parts.push(last >= dayStart(token.day) + 86400 ? `${what} seen at ${hhmm(last)} UTC on ${longDate(token.lastTx.slice(0, 10))}.` : `${what} that day at ${hhmm(last)} UTC.`);
    }
    if (token.pastMidnight) parts.push(`It ${trade ? 'traded' : 'had a transaction'} ${afterMidnight(tokenDay?.stats)}.`);
    const capped = cappedToken(token, tokenDay);
    parts.push(`${fmt(token.tx)}${capped ? '+' : ''} ${token.tx === 1 && !capped ? 'transaction' : 'transactions'} read.`);
    description = parts.join(' ');
    image = `/img/t/${token.mint}.png`;
    alt = `The trail of ${name} among every token born on Solana that day.`;
  }
  const tags = [
    ['name', 'description', description],
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', site],
    ['property', 'og:title', title],
    ['property', 'og:description', description],
    ['property', 'og:url', `${origin}${pathname}`],
    ...(image ? [['property', 'og:image', `${origin}${image}`], ['property', 'og:image:width', '1200'], ['property', 'og:image:height', '630'], ['property', 'og:image:alt', alt]] : []),
    ['name', 'twitter:card', image ? 'summary_large_image' : 'summary'],
    ['name', 'twitter:title', title],
    ['name', 'twitter:description', description],
    ...(image ? [['name', 'twitter:image', `${origin}${image}`]] : []),
  ];
  return { title, html: tags.map(([attr, key, value]) => `<meta ${attr}="${esc(key)}" content="${esc(value)}">`).join('\n') };
}

// The shell with this page's title and meta: any og:* and twitter:* tags already there are replaced.
// Replacer functions, not strings: a ticker such as '$&b' or '&amp;' must not be read as a
// replacement pattern ($&, $`, $', $$).
export function injectMeta(shell, meta) {
  let html = shell
    .replace(/<meta\s+(?:property|name)=["'](?:og:[^"']*|twitter:[^"']*|description)["'][^>]*>\s*/gi, '');
  const title = `<title>${esc(meta.title)}</title>`;
  html = /<title>[\s\S]*?<\/title>/i.test(html) ? html.replace(/<title>[\s\S]*?<\/title>/i, () => title) : html.replace(/<head[^>]*>/i, (m) => `${m}\n${title}`);
  return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, () => `${meta.html}\n</head>`) : `${meta.html}\n${html}`;
}

const FALLBACK_SHELL = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Long Exposure</title></head><body><p>Long Exposure. The page is not installed; the data is at <a href="/api/days">/api/days</a>.</p><p><a href="https://www.coingecko.com/en/api/">Powered by Coingecko API</a> · Transactions read on Solana</p></body></html>';

export function createHandler(ctx) {
  const json = (req, res, status, body, opts) => send(req, res, status, JSON_TYPE, JSON.stringify({ ...head(ctx.mode), ...body, ...head(ctx.mode) }), opts);
  const fail = (req, res, status, error, opts) => json(req, res, status, { error }, opts);
  const plain = (req, res, status, text, opts) => send(req, res, status, 'text/plain; charset=utf-8', `${text}\n`, { gzip: false, ...opts });

  const today = () => (ctx.mode === 'live' ? ctx.today?.() ?? null : null);

  const notModified = (req, etag) => String(req.headers['if-none-match'] ?? '').split(/\s*,\s*/).includes(etag);

  async function servedFile(req, res, file, complete) {
    const headers = { etag: file.etag, 'cache-control': complete ? 'public, max-age=600' : 'no-cache' };
    if (notModified(req, file.etag)) {
      res.writeHead(304, { ...SECURITY, ...headers });
      return res.end();
    }
    // Gzipped once per file, off the main thread.
    const gz = accepts(req) && file.buf.length >= GZIP_MIN ? await gzipOf(file) : null;
    send(req, res, 200, JSON_TYPE, file.buf, { headers, gz });
  }

  function page(req, res, url, kind, { day = null, mint = null, status = 200 } = {}) {
    let entry = null;
    let token = null;
    if (kind === 'home') entry = (day = ctx.days.latestComplete() ?? ctx.days.list()[0]?.day ?? null) ? ctx.days.get(day) : null;
    else if (kind === 'today') entry = today() ? ctx.days.get(today()) : null;
    else if (kind === 'day') entry = ctx.days.get(day);
    else if (kind === 'token') token = ctx.days.token(mint);
    if ((kind === 'day' && !entry) || (kind === 'token' && !token)) status = 404;
    const tokenDay = token ? ctx.days.get(token.day)?.model.obj ?? null : null;
    fs.readFile(path.join(ctx.publicDir, 'index.html'), 'utf8', (err, shell) => {
      const meta = pageMeta({ kind, entry, token, tokenDay, origin: originOf(req, ctx.publicUrl), pathname: url.pathname });
      send(req, res, status, TYPES['.html'], injectMeta(err ? FALLBACK_SHELL : shell, meta), { headers: { 'cache-control': 'no-cache' } });
    });
  }

  function file(req, res, dir, name, cache = 'no-cache') {
    const ext = path.extname(name).toLowerCase();
    if (!STATIC_NAME.test(name) || !TYPES[ext]) return fail(req, res, 404, 'not found');
    fs.readFile(path.join(dir, name), (err, buf) => {
      if (err) return fail(req, res, 404, 'not found');
      send(req, res, 200, TYPES[ext], buf, { headers: { 'cache-control': cache }, gzip: /^(text|application)\//.test(TYPES[ext]) || ext === '.svg' });
    });
  }

  // A PNG: one shared Buffer per image (never copied per response), its ETag, and with ?download=1 a
  // Content-Disposition that saves it under a plain name. Final images (a complete day's, drawn from
  // its build) are cached for an hour; the rest are checked each time.
  async function image(req, res, url, fn) {
    try {
      const out = await fn();
      if (!out) return plain(req, res, 404, 'No such image.');
      const etag = imageEtag(out.buf);
      const headers = { etag, 'cache-control': out.complete ? 'public, max-age=3600' : 'no-cache' };
      if (url.searchParams.get('download') === '1') {
        const name = out.kind === 'poster' ? out.day : out.kind === 'og' ? `${out.day}-card` : `${out.day}-${fileWord(out.sym) || fileWord(out.mint, 8)}`;
        headers['content-disposition'] = `attachment; filename="long-exposure-${name}.png"`;
      }
      if (notModified(req, etag)) {
        res.writeHead(304, { ...SECURITY, ...headers });
        return res.end();
      }
      send(req, res, 200, 'image/png', out.buf, { headers, gzip: false });
    } catch (e) {
      if (e instanceof ImagesUnavailable) return plain(req, res, 503, e.message, { headers: { 'retry-after': '60' } });
      ctx.log?.warn('image failed', req.url, e);
      return plain(req, res, 503, 'The image could not be made. Try again later.', { headers: { 'retry-after': '60' } });
    }
  }

  function health(req, res) {
    // recorded: served from the replay bundle (live, a day the data folder does not have).
    const days = ctx.days.list().map(({ day, complete, born, asOf }) => ({ day, complete, born, asOf, ...(ctx.mode === 'live' && ctx.days.recorded?.(day) ? { recorded: true } : {}) }));
    if (ctx.mode !== 'live') return json(req, res, 200, { ok: true, now: new Date(ctx.now()).toISOString(), days, images: ctx.images?.status() ?? null, ...(ctx.health?.() ?? {}) });
    const h = ctx.health();
    const last = h.tracker?.births?.lastPollAt ?? null;
    const ok = Number.isFinite(last) && ctx.now() - last <= POLL_OK_MS;
    let body;
    try {
      body = JSON.parse(redact({ ok, now: new Date(ctx.now()).toISOString(), ...h, images: ctx.images?.status() ?? null, days }));
    } catch {
      body = { ok };
    }
    return json(req, res, ok ? 200 : 503, body);
  }

  return async function handle(req, res) {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(req, res, 405, 'method not allowed', { headers: { allow: 'GET, HEAD' } });
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        return fail(req, res, 400, 'bad url');
      }
      const p = url.pathname;
      let m;

      if (p === '/') return page(req, res, url, 'home');
      if (p === '/today' || p === '/today/') {
        // Replay has no live day: the latest recorded day instead.
        if (ctx.mode !== 'live') {
          res.writeHead(302, { ...SECURITY, location: '/', 'cache-control': 'no-store', 'content-length': 0 });
          return res.end();
        }
        return page(req, res, url, 'today');
      }
      if (p === '/about' || p === '/about/') {
        if (fs.existsSync(path.join(ctx.publicDir, 'about.html'))) return file(req, res, ctx.publicDir, 'about.html');
        return page(req, res, url, 'about');
      }
      if ((m = /^\/d\/(\d{4}-\d{2}-\d{2})\/?$/.exec(p))) return page(req, res, url, 'day', { day: m[1] });
      if ((m = /^\/t\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/.exec(p))) return page(req, res, url, 'token', { mint: m[1] });

      if (p === '/api/days') return json(req, res, 200, { days: ctx.days.list() }, { headers: { 'cache-control': 'no-cache' } });
      if (p === '/api/today') {
        const day = today();
        const e = day ? ctx.days.get(day) : null;
        if (!e) return fail(req, res, 404, ctx.mode === 'live' ? 'Nothing read today yet.' : 'No live day in replay. Recorded days are at /api/days.');
        return await servedFile(req, res, e.model, false);
      }
      if ((m = /^\/api\/day\/([^/]+)(\/names)?$/.exec(p))) {
        if (!DAY_RE.test(m[1])) return fail(req, res, 400, 'day must be YYYY-MM-DD');
        const e = ctx.days.get(m[1]);
        if (!e) return fail(req, res, 404, 'no such day');
        return await servedFile(req, res, m[2] ? e.names : e.model, e.complete);
      }
      if ((m = /^\/api\/token\/([^/]+)$/.exec(p))) {
        if (!isAddress(m[1])) return fail(req, res, 400, 'not a Solana address');
        const t = ctx.days.token(m[1]);
        if (!t) return fail(req, res, 404, 'not a token born on a stored day');
        return json(req, res, 200, t, { headers: { 'cache-control': 'no-cache' } });
      }
      if (p === '/api/find') {
        const q = (url.searchParams.get('q') ?? '').trim();
        if (!q) return fail(req, res, 400, 'q is empty');
        if (q.length > 64) return fail(req, res, 400, 'q is too long');
        return json(req, res, 200, { q, matches: ctx.days.find(q, 10) }, { headers: { 'cache-control': 'no-cache' } });
      }

      if ((m = /^\/img\/(\d{4}-\d{2}-\d{2})(-og)?\.png$/.exec(p))) return await image(req, res, url, () => ctx.images.day(m[1], m[2] ? 'og' : 'poster'));
      if ((m = /^\/img\/t\/([1-9A-HJ-NP-Za-km-z]{32,44})\.png$/.exec(p))) {
        const mint = m[1];
        return await image(req, res, url, async () => {
          const out = await ctx.images.token(mint);
          return out && { ...out, kind: 'token', mint };
        });
      }

      if (p === '/healthz') return health(req, res);
      if (p === '/livez') return json(req, res, 200, { ok: true, now: new Date(ctx.now()).toISOString() });

      // Fonts: assets/fonts/<family>/<file>, or a file at its top.
      if ((m = /^\/fonts\/(?:([a-z0-9][a-z0-9_-]*)\/)?([^/]+)$/.exec(p))) return file(req, res, m[1] ? path.join(ctx.fontsDir, m[1]) : ctx.fontsDir, m[2], 'public, max-age=86400');
      if (p.lastIndexOf('/') === 0 && path.extname(p)) {
        if (p === '/index.html') return page(req, res, url, 'home');
        return file(req, res, ctx.publicDir, p.slice(1));
      }
      if (!p.startsWith('/api/') && !p.startsWith('/img/') && !path.extname(p)) return page(req, res, url, 'none', { status: 404 });
      return fail(req, res, 404, 'not found');
    } catch (e) {
      ctx.log?.warn('request failed', req.url, e);
      if (!res.headersSent) fail(req, res, 500, 'server error');
      else res.destroy();
    }
  };
}

export const IDLE_MS = 60_000;

export function createServer(ctx, { idleMs = IDLE_MS } = {}) {
  const server = http.createServer(createHandler(ctx));
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;
  // A socket with nothing sent or received for a minute is closed: a client that stops reading a
  // download lets go of it. A slow reader that keeps reading is not cut off.
  server.timeout = idleMs;
  return server;
}
