// Findings below the photograph, and the plain formatters the page shares.
// Every number comes from the day model's stats; a missing value shows nothing.
import * as S from './style.js';

// ---------------------------------------------------------------- formatters (pure)

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function fmtInt(n) {
  return isNum(n) ? Math.round(n).toLocaleString('en-US') : '';
}

export function fmtPct(x) {
  if (!isNum(x)) return '';
  if (x > 0 && x < 0.005) return 'under 1%';
  if (x < 1 && x >= 0.995) return 'over 99%';
  // Under 10%, one decimal: 1,559 of 40,764 is 3.8%, not "4%".
  if (x > 0 && x < 0.1) return `${(x * 100).toFixed(1).replace(/\.0$/, '')}%`;
  return `${Math.round(x * 100)}%`;
}

// A median is kept to a tenth of a minute (6 seconds): 0 means under 3 seconds.
const secondsOf = (min) => Math.round(min * 60);

// Under ten, one decimal ("2.7", "2" for 2.0): a median of 2.7 minutes is not "3 minutes". Whole
// numbers from ten up.
const tenths = (v) => (v < 10 ? v.toFixed(1).replace(/\.0$/, '') : String(Math.round(v)));

/**
 * Minutes as words for sentences: "50 seconds" under two minutes ("3 seconds" for anything
 * shorter, as in "within 3 seconds"), "2.7 minutes" under ten, "37 minutes", "6.2 hours".
 * A median uses fmtMedian.
 */
export function fmtDur(min) {
  if (!isNum(min)) return '';
  if (min < 2) return `${Math.max(3, secondsOf(min))} seconds`;
  if (min < 90) return `${tenths(min)} minutes`;
  return `${tenths(min / 60)} hours`;
}

/** Minutes, short: "48 s" (under two minutes; "<3 s" below that), "2.7 min", "37 min", "6.2 h". */
export function fmtDurShort(min) {
  if (!isNum(min)) return '';
  if (min < 2) { const s = secondsOf(min); return s < 3 ? '<3 s' : `${s} s`; }
  if (min < 90) return `${tenths(min)} min`;
  return `${tenths(min / 60)} h`;
}

// A median to a tenth of a minute, 0.1 at least (the model keeps tenths: 0 means under 3 seconds).
const medianTenths = (min) => Math.max(1, Math.round(min * 10)) / 10;

/**
 * A median in words, the same way on every day and in the README's day table: minutes with one
 * decimal under ten ("1.7 minutes", "2.0 minutes", "9.2 minutes"), whole minutes from ten ("15
 * minutes"), hours from 90 minutes ("5.2 hours"). src/render/index.js (medianText) and
 * src/routes.js (medianWords) say it the same way.
 */
export function fmtMedian(min) {
  if (!isNum(min) || min < 0) return '';
  const m = medianTenths(min);
  return m < 10 ? `${m.toFixed(1)} minutes` : fmtDur(min);
}

/** A median, short: "1.7 min", "2.0 min", "15 min", "5.2 h". */
export function fmtMedianShort(min) {
  if (!isNum(min) || min < 0) return '';
  const m = medianTenths(min);
  return m < 10 ? `${m.toFixed(1)} min` : fmtDurShort(min);
}

/** Minute of the day -> "HH:MM" (1440 -> "24:00"). */
export function hhmm(min) {
  const m = Math.max(0, Math.min(1440, Math.floor(min + 1e-6)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function dateLong(day) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}

export function dateShort(day) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1].slice(0, 3)}` : '';
}

export function fmtUsd(v) {
  if (!isNum(v)) return '';
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (a >= 1e4) return `$${Math.round(v / 1e3)}K`;
  return `$${Math.round(v).toLocaleString('en-US')}`;
}

export const GROUP_LABEL = Object.freeze({ pump: 'pump.fun', launchpad: 'Other launchpads', direct: 'Pool made directly', all: 'All tokens' });

// ---------------------------------------------------------------- credit (pure)

// Births, tickers, pools and volume come from the Coingecko API; transactions and last trades are read
// on Solana. A surface with both names both.
export const ATTRIBUTION = Object.freeze({ text: 'Powered by Coingecko API', href: 'https://www.coingecko.com/en/api/' });
export const SOLANA_CREDIT = 'Transactions read on Solana';

/**
 * The credit at the end of an X post, with the API's link as Derby's post gives it: "Powered by
 * Coingecko API (https://www.coingecko.com/en/api/) · transactions read on Solana." solana: the post
 * has a number read on Solana; link false: without the link.
 */
export const postCredit = (solana = false, link = true) => `${ATTRIBUTION.text}${link ? ` (${ATTRIBUTION.href})` : ''}${solana ? ' · transactions read on Solana' : ''}.`;

// X counts a post to 280, each link as 23, and characters past U+10FF (CJK, emoji) as 2.
export const X_LIMIT = 280;
const X_LINK = 23;
const LINK_RE = /https?:\/\/[^\s)]+/g;
const xWeight = (s) => [...s].reduce((n, ch) => {
  const c = ch.codePointAt(0);
  return n + (c <= 0x10ff || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037) ? 1 : 2);
}, 0);

/** The length X gives a post of this text and its own link (the intent's url, after a space). */
export function xLength(text) {
  const links = String(text).match(LINK_RE) || [];
  return xWeight(String(text).replace(LINK_RE, '')) + links.length * X_LINK + 1 + X_LINK;
}

/** A post's text with the credit at its end: with the API's link while it fits X_LIMIT, else without. */
export function withCredit(head, solana = false) {
  const full = `${head} ${postCredit(solana)}`;
  return xLength(full) <= X_LIMIT ? full : `${head} ${postCredit(solana, false)}`;
}

// ---------------------------------------------------------------- what the numbers say (pure)

/**
 * The after-midnight window in words. stats.pastWindowMin is the window the day model counts
 * (60: a trade from 00:00 to 01:00 UTC the next day). A model without it says no more than
 * "after midnight".
 */
export function afterMidnight(stats) {
  const w = stats && stats.pastWindowMin;
  if (w === 60) return 'in the hour after midnight';
  if (isNum(w) && w > 0) return `in the ${fmtInt(w)} minutes after midnight`;
  return 'after midnight';
}

/** Token i of the model traded in the after-midnight window. */
export const pastOf = (model, i) => !!(model && model.past && model.past[i] === 1);

/**
 * Whether the model's lines end at trades (src/ends.js): once nearly all its read pools have their
 * trade end (stats.ends: {pools, readPools}, read pools with a trade end). A day in progress has none
 * until its hour after midnight is over: its pools' trade ends are read after 01:00 UTC the next day,
 * and until then a line ends at the token's newest transaction, fee sweeps included. A day finished
 * without them (at 12 h, its trade ends still failing) keeps those lines. A model without stats.ends
 * (built before it) is taken as it is.
 */
export function tradeEnds(model) {
  const e = model && model.stats && model.stats.ends;
  if (!model || !e) return true;
  return isNum(e.pools) && isNum(e.readPools) && e.readPools > 0 && e.pools >= 0.9 * e.readPools;
}

const TRADE_WORDS = Object.freeze({ trade: true, last: 'last trade', did: 'traded' });
const TX_WORDS = Object.freeze({ trade: false, last: 'newest transaction', did: 'had a transaction' });

/**
 * The words for where a line ends: { trade, last: 'last trade', did: 'traded' } when lines end at
 * trades, else { trade: false, last: 'newest transaction', did: 'had a transaction' }.
 */
export const endWords = (model) => (tradeEnds(model) ? TRADE_WORDS : TX_WORDS);

/**
 * For a day whose lines do not end at trades: where they end, and when that changes; for a finished
 * day, how many pools had their last trade read; '' otherwise.
 */
export function endsNote(model) {
  if (!model || tradeEnds(model)) return '';
  if (model.complete !== false) {
    const e = model.stats.ends;
    if (!(e.readPools > 0)) return '';
    return `The last trade was read for ${fmtInt(e.pools)} of ${fmtInt(e.readPools)} pools. Where it was not, a line ends at the token's newest transaction, fee sweeps included.`;
  }
  return 'Each line ends at the token\'s newest transaction for now, fee sweeps included. Its last trade is read after 01:00 UTC the next day.';
}

/**
 * Whether token i's counts are floors: model.capped (any pool read stopped early) when the model has it,
 * else `fallback` (null: not known).
 */
export function cappedOf(model, i, fallback = null) {
  const c = model && model.capped;
  if (Array.isArray(c) && c.length === (model.n ?? c.length)) return c[i] === 1 || c[i] === true;
  return fallback;
}

/** A transaction count with "+" when it is a floor; capped null guesses from the read limit (1,000). */
export function countText(tx, capped = null) {
  if (!isNum(tx) || tx < 0) return '';
  return `${fmtInt(tx)}${capped === true || (capped == null && tx >= 1000) ? '+' : ''}`;
}

/**
 * The note under the survival chart. Before its midnight a day has ages up to an hour only
 * (src/day.js inProgress); from midnight every age shows, even while the day is still read.
 */
export const survivalNote = (model) => (model && model.complete === false && !dayOver(model) ? 'Longer ages appear after midnight UTC.' : null);

/** True once the day's 24 hours have passed (births are then final, even while trails are still read). */
export function dayOver(model) {
  if (!model) return false;
  if (model.complete !== false) return true;
  const d0 = Date.parse(`${model.day}T00:00:00Z`), at = Date.parse(model.asOf);
  return Number.isFinite(d0) && Number.isFinite(at) && at >= d0 + 86400000;
}

/**
 * The finding under the circle when the hand lands, as on the poster: "Half went quiet within 18
 * minutes.", "Half went quiet within 1.7 minutes." (fmtMedian).
 */
export function findingLine(model) {
  const st = (model && model.stats) || {};
  return isNum(st.medianMin) ? `Half went quiet within ${fmtMedian(st.medianMin)}.` : '';
}

/**
 * The finding as the share texts give it (the X post; the meta and the images say the same): the
 * finding line, and on a day whose lines end at the newest transaction (tradeEnds false), that
 * measure: "Half went quiet within 9.2 minutes, counted to their newest transaction." Under the
 * circle the header above already says where the lines end.
 */
export function shareFinding(model) {
  const st = (model && model.stats) || {};
  if (!isNum(st.medianMin)) return '';
  return `Half went quiet within ${fmtMedian(st.medianMin)}${tradeEnds(model) ? '' : `, counted to their ${TX_WORDS.last}`}.`;
}

/**
 * The line of the landing beat, while only those tokens stay lit (the counter has their number):
 * "Still lit: the tokens that traded in the hour after midnight." ("had a transaction" on a day whose
 * lines do not end at trades); '' when the day has no such token, is still in progress, or carries no
 * per-token flags to light them by.
 */
export function pastLine(model) {
  const st = (model && model.stats) || {};
  if (!model || model.complete === false || !isNum(st.pastMidnight) || !(st.pastMidnight > 0) || !Array.isArray(model.past)) return '';
  return `Still lit: the tokens that ${endWords(model).did} ${afterMidnight(st)}.`;
}

/**
 * The line under the circle once the sky is sorted (a finished day): where the busiest 1% of its tokens
 * sit. "The busiest 1%, N tokens, form the bright rim." It gives no share of the transactions: that
 * share depends on how deep each pool was read (many counts are floors). '' when there is too little to
 * say.
 */
export function sortLine(model) {
  if (!model || model.complete === false || !Array.isArray(model.tx)) return '';
  const n = isNum(model.n) ? model.n : model.tx.length;
  const top = Math.round(n / 100);
  if (top < 1 || top > model.tx.length) return '';
  if (!model.tx.some((v) => isNum(v) && v > 0)) return '';
  return `The busiest 1%, ${fmtInt(top)} ${top === 1 ? 'token, forms' : 'tokens, form'} the bright rim.`;
}

/** The share of read tokens that traded after midnight, as "19%"; '' when unknown. */
export function pastShare(stats) {
  const st = stats || {};
  return isNum(st.pastMidnight) && isNum(st.read) && st.read > 0 ? fmtPct(st.pastMidnight / st.read) : '';
}

const timeOf = (v) => {
  if (typeof v === 'string') return Date.parse(v);
  if (isNum(v)) return v > 1e12 ? v : v * 1000; // ms, else unix seconds
  return NaN;
};

/** Minutes as "45 min", "2 h", "2 h 5 min" (the words of the server and the images). */
function spanText(min) {
  if (!(min >= 1)) return 'under 1 min';
  let h = Math.floor(min / 60), m = Math.round(min - h * 60);
  if (m === 60) { h += 1; m = 0; }
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * stats.birthGaps ([{from, to}], ISO) -> the sentence the poster and the server print, as a list of
 * none or one: spans cut to the day, widened to whole minutes and merged where they touch.
 * "Births from 03:10 to 04:25 UTC were not read."; past three spans, their count, first and last
 * times and total.
 */
export function gapLines(stats, day) {
  const gaps = stats && Array.isArray(stats.birthGaps) ? stats.birthGaps : [];
  const d0 = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(d0)) return [];
  const d1 = d0 + 86400000;
  const spans = [];
  for (const g of gaps) {
    const a = Math.max(d0, timeOf(g && g.from)), b = Math.min(d1, timeOf(g && g.to));
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
    spans.push([Math.floor((a - d0) / 60000), Math.ceil((b - d0) / 60000)]);
  }
  if (!spans.length) return [];
  spans.sort((p, q) => p[0] - q[0]);
  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  if (merged.length > 3) {
    const total = merged.reduce((sum, [a, b]) => sum + b - a, 0);
    return [`Births in ${merged.length} spans between ${hhmm(merged[0][0])} and ${hhmm(merged[merged.length - 1][1])} UTC, ${spanText(total)} in all, were not read.`];
  }
  const parts = merged.map(([a, b]) => `from ${hhmm(a)} to ${hhmm(b)}`);
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return [`Births ${list} UTC were not read.`];
}

/** How often a token was born, from the day's count: "About one every 2 seconds."; '' when it cannot be said. */
export function birthRate(born) {
  if (!isNum(born) || born < 1) return '';
  const s = 86400 / born;
  if (s < 1.5) { const k = Math.round(born / 86400); return k <= 1 ? 'About one every second.' : `About ${fmtInt(k)} every second.`; }
  if (s < 90) return `About one every ${Math.round(s)} seconds.`;
  const m = Math.round(s / 60);
  return m <= 90 ? `About one every ${m} minutes.` : '';
}

/** The three headline findings as {value, text} pairs; a finding whose numbers are missing is left out. */
export function headlines(model) {
  const st = (model && model.stats) || {};
  const out = [];
  const over = dayOver(model);
  const partial = model && model.complete === false;
  const born = isNum(st.born) ? st.born : null;
  if (born !== null) {
    let text = `tokens were born on Solana on ${dateLong(model.day)}${over ? '' : ' so far'}.`;
    if (isNum(st.pumpfun) && born > 0) text += ` ${fmtPct(st.pumpfun / born)} of them on pump.fun.`;
    // The pace of births holds only for a whole day with every span of births read.
    const rate = !partial && !gapLines(st, model.day).length ? birthRate(born) : '';
    if (rate) text += ` ${rate}`;
    out.push({ id: 'born', value: fmtInt(born), text });
  }
  if (isNum(st.medianMin)) {
    out.push({ id: 'median', value: fmtMedianShort(st.medianMin), text: `Half went quiet within ${fmtMedian(st.medianMin)} of their first pool${partial ? ', among the tokens read so far' : ''}.` });
  }
  // Before midnight nobody has traded after it yet: leave the number out rather than show a zero.
  if (isNum(st.pastMidnight) && over) {
    const share = pastShare(st);
    out.push({ id: 'midnight', value: fmtInt(st.pastMidnight), text: `${endWords(model).did} ${afterMidnight(st)}${partial ? ', of the tokens read so far' : ''}.${share ? ` That is ${share} of the tokens read.` : ''}` });
  }
  return out;
}

/**
 * What the transactions after a token's last trade were, checked on chain one by one once, on 7 Dec
 * 2026, for a sample of 6 Dec: the successful transactions after the last trade and before midnight
 * of 40 tokens (SPEC 8h). The signatures were not kept, and the page says so.
 */
export const AFTER_CHECK = Object.freeze({ day: '2026-12-06', checked: '2026-12-07', tokens: 40, tx: 47, sweeps: 35, claims: 9, withdrawals: 3 });

/**
 * The day counted to each token's last transaction of any kind next to the day counted to its last
 * trade (stats.afterTrade, src/day.js): { tx: {value, text}, trade: {value, text}, text, note }.
 * null for a model without stats.afterTrade (built before it), for a day whose lines do not end at
 * trades yet (tradeEnds), and when the two medians read the same. A day not finished says so in note.
 */
export function afterTrade(model) {
  const st = (model && model.stats) || {};
  const a = st.afterTrade;
  if (!a || !isNum(a.medianMinTx) || !isNum(st.medianMin) || !tradeEnds(model)) return null;
  const tx = fmtMedianShort(a.medianMinTx), trade = fmtMedianShort(st.medianMin);
  if (!(a.medianMinTx > st.medianMin) || tx === trade) return null;
  const partial = model.complete === false;
  const lines = [];
  if (isNum(a.tokens) && a.tokens > 0 && isNum(st.read) && st.read > 0) {
    const n = `${fmtInt(a.tokens)} ${a.tokens === 1 ? 'token' : 'tokens'}`;
    lines.push(`${partial ? 'So far, ' : ''}${n}, ${fmtPct(a.tokens / st.read)} of those read, had a transaction after ${a.tokens === 1 ? 'its' : 'their'} last trade and before midnight.`);
  }
  const c = AFTER_CHECK;
  const such = lines.length ? 'such transactions' : 'transactions after a last trade';
  lines.push(`In a sample of ${c.tx} ${such} from ${c.tokens} tokens of ${dateShort(c.day)} (checked ${dateShort(c.checked)}), ${c.sweeps} were fee sweeps, ${c.claims} fee claims and ${c.withdrawals} liquidity withdrawals. The signatures were not kept.`);
  if (isNum(a.pastTx) && isNum(st.pastMidnight) && a.pastTx > st.pastMidnight) {
    lines.push(`${afterMidnight(st).replace(/^./, (ch) => ch.toUpperCase())}, ${fmtInt(a.pastTx)} ${a.pastTx === 1 ? 'token' : 'tokens'} had a transaction and ${fmtInt(st.pastMidnight)} traded.`);
  }
  return {
    tx: { value: tx, text: `Half went quiet within ${fmtMedian(a.medianMinTx)}, counted to their last transaction of any kind.` },
    trade: { value: trade, text: `Half went quiet within ${fmtMedian(st.medianMin)}, counted to their last trade.` },
    text: lines.join(' '),
    note: partial ? 'The day is not finished yet: these numbers can still change.' : '',
  };
}

/**
 * stats.survival -> chart series. Shape from src/day.js:
 * { t: [1, 5, ...], all: { observed: [], trading: [], share: [] }, pump: {...}, launchpad: {...}, direct: {...} }.
 * A point's share is trading / observed when both are numbers, else the stored share.
 * Returns { t, series: [{ id, points: [{ t, share, trading, observed }] }] } or null.
 */
export function survivalSeries(survival) {
  if (!survival || !Array.isArray(survival.t) || !survival.t.length) return null;
  const t = survival.t.filter(isNum);
  const series = [];
  for (const id of ['all', ...S.GROUPS]) {
    const row = survival[id];
    if (!row || !Array.isArray(row.observed)) continue;
    const points = t.map((tt, k) => {
      const observed = row.observed[k], trading = row.trading ? row.trading[k] : null;
      let share = null;
      if (isNum(trading) && isNum(observed)) share = observed > 0 ? trading / observed : null;
      else if (row.share && isNum(row.share[k]) && !(isNum(observed) && observed <= 0)) share = row.share[k];
      return { t: tt, share, trading: isNum(trading) ? trading : null, observed: isNum(observed) ? observed : null };
    });
    if (points.some((p) => p.share !== null)) series.push({ id, points });
  }
  return series.length ? { t, series } : null;
}

/** The busiest list's lines for one entry of stats.busiest: [ticker, count, last]. */
export function busiestLine(b, model) {
  const st = (model && model.stats) || {};
  const w = endWords(model);
  const capped = b.capped != null ? (b.capped === 1 || b.capped === true) : cappedOf(model, b.index, null);
  const last = b.past ? `${w.did} ${afterMidnight(st)}` : isNum(b.end) && b.end >= 0 ? `${w.last} ${hhmm(b.end / 10)}` : '';
  return [b.sym || 'no ticker', `${countText(b.tx, capped)} transactions`, last];
}

/** "1,234 · 5.6%": a count with its share of a whole; the count alone when the whole is unknown. */
const countShare = (n, of) => (!isNum(n) ? '' : isNum(of) && of > 0 ? `${fmtInt(n)} · ${fmtPct(n / of)}` : fmtInt(n));

/**
 * Group table rows from stats.byGroup; cells with missing numbers are empty strings. The cell after
 * midnight is the count with its share of the tokens read; the move to PumpSwap, of the tokens born.
 */
export function groupRows(stats) {
  const by = stats && stats.byGroup;
  if (!by) return null;
  const rows = [];
  for (const id of S.GROUPS) {
    const g = by[id];
    if (!g) continue;
    rows.push({
      id,
      label: GROUP_LABEL[id],
      born: fmtInt(g.born),
      median: isNum(g.medianMin) ? fmtMedianShort(g.medianMin) : '',
      quiet60: isNum(g.quiet60) && isNum(g.read) && g.read > 0 ? fmtPct(g.quiet60 / g.read) : '',
      quiet60Title: isNum(g.quiet60) && isNum(g.read) ? `${fmtInt(g.quiet60)} of ${fmtInt(g.read)} read` : '',
      midnight: countShare(g.pastMidnight, g.read),
      moved: id === 'pump' ? countShare(g.graduated, g.born) : '',
    });
  }
  return rows.length ? rows : null;
}

// ---------------------------------------------------------------- clusters and tickers (pure)

/**
 * The sharpest cluster of last trades by age on a finished day. Per-minute counts of (end - born)
 * over the tokens that did not trade after midnight; for each five-minute window with the full half
 * hour on each side, its count against the median per-minute count of the busier of those two half
 * hours; the window that stands out most. null unless it holds at least `min` tokens and `ratio`
 * times that median.
 * quiet: how many of its tokens had no transaction (model.act, five-minute steps from birth) in the
 * `quietHours` before their last trade; null without act, or when the cluster is younger than that.
 * Returns { start, minutes, count, median, quiet } (start: minutes after birth).
 */
export function lastTradeCluster(model, { min = 50, ratio = 10, side = 30, width = 5, quietHours = 4 } = {}) {
  if (!model || model.complete === false || !Array.isArray(model.end) || !Array.isArray(model.born)) return null;
  const n = Math.min(model.end.length, model.born.length);
  const counts = new Int32Array(1440);
  for (let i = 0; i < n; i++) {
    if (model.past && model.past[i] === 1) continue;
    const e = model.end[i], b = model.born[i];
    if (!(e >= 0) || !isNum(b)) continue;
    const m = Math.floor((e - b) / 10);
    if (m >= 0 && m < 1440) counts[m]++;
  }
  const at = new Int32Array(1441);
  for (let m = 0; m < 1440; m++) at[m + 1] = at[m] + counts[m];
  let best = null;
  // The median per-minute count of a half hour; the busier side is the bar, so the edge of a busy
  // stretch (quiet on one side, busy on the other) does not stand out.
  const half = new Int32Array(side);
  const mid = (from) => { half.set(counts.subarray(from, from + side)); half.sort(); return (half[(side - 1) >> 1] + half[side >> 1]) / 2; };
  for (let m = side; m + width + side <= 1440; m++) {
    const count = at[m + width] - at[m];
    if (count < min) continue;
    const median = Math.max(mid(m - side), mid(m + width));
    const r = median > 0 ? count / median : Infinity;
    if (r < ratio) continue;
    if (!best || r > best.r || (r === best.r && count > best.count)) best = { start: m, minutes: width, count, median, r };
  }
  if (!best) return null;
  let quiet = null;
  // Only a cluster at least that old has the whole span to look back over.
  if (Array.isArray(model.act) && best.start >= quietHours * 60) {
    quiet = 0;
    const bins = (quietHours * 60) / 5;
    for (let i = 0; i < n; i++) {
      if (model.past && model.past[i] === 1) continue;
      const e = model.end[i], b = model.born[i];
      if (!(e >= 0)) continue;
      const m = Math.floor((e - b) / 10);
      if (m < best.start || m >= best.start + width) continue;
      // The five-minute step of the last trade, and whether any step in the hours before it has a count.
      const endBin = Math.floor((e - b) / 50), act = model.act[i] || [];
      let busy = false;
      for (let k = 0; k + 1 < act.length; k += 2) if (act[k] >= endBin - bins && act[k] < endBin && act[k + 1] > 0) { busy = true; break; }
      if (!busy) quiet++;
    }
  }
  const { r, ...out } = best;
  return { ...out, quiet };
}

/**
 * The cluster in words, for under the survival chart: "The day's sharpest cluster of last trades:
 * N tokens had their last trade in the same 5 minutes, 6 hours after birth. That is about R a
 * minute, against a median of at most M a minute in the half hour on each side. Q of them had no
 * transaction in the 4 hours before their last trade." ("newest transaction" on a day whose lines
 * do not end at trades). '' when there is none.
 */
export function clusterLine(model) {
  const c = lastTradeCluster(model);
  if (!c) return '';
  const last = endWords(model).last;
  const around = c.median > 0 ? `a median of at most ${tenths(c.median)} a minute` : 'a median of 0 a minute';
  let s = `The day's sharpest cluster of ${last}s: ${fmtInt(c.count)} tokens had their ${last} in the same ${c.minutes} minutes, ` +
    `${fmtDur(c.start + c.minutes / 2)} after birth. That is about ${fmtInt(c.count / c.minutes)} a minute, against ${around} in the half hour on each side.`;
  if (c.quiet > 0) s += ` ${fmtInt(c.quiet)} of them had no transaction in the 4 hours before their ${last}.`;
  return s;
}

// Lower-case tickers of a names file, made once per file.
const lowerSyms = new WeakMap();
function symsOf(names) {
  let a = lowerSyms.get(names);
  if (!a) {
    a = names.sym.map((s) => String(s ?? '').trim().toLowerCase());
    lowerSyms.set(names, a);
  }
  return a;
}

/**
 * The tokens of a day that share their ticker (any case) with another token born that day:
 * { shared, total }; null without names.
 */
export function tickerShare(names) {
  if (!names || !Array.isArray(names.sym) || !names.sym.length) return null;
  const syms = symsOf(names);
  const count = new Map();
  for (const s of syms) if (s) count.set(s, (count.get(s) || 0) + 1);
  let shared = 0;
  for (const s of syms) if (s && count.get(s) > 1) shared++;
  return { shared, total: syms.length };
}

/** For a finished day: "38% of the tokens shared a ticker with another token born that day."; '' otherwise. */
export function tickerShareLine(model, names) {
  if (!model || model.complete === false) return '';
  const t = tickerShare(names);
  if (!t || !t.total || !t.shared) return '';
  return `${fmtPct(t.shared / t.total)} of the tokens shared a ticker with another token born that day.`;
}

/**
 * For token i's card: "12 other tokens born that day used this ticker, 9 after this one." (any case;
 * the arrays are in birth order); '' when no other token did.
 */
export function tickerLine(names, i) {
  if (!names || !Array.isArray(names.sym) || !(i >= 0 && i < names.sym.length)) return '';
  const syms = symsOf(names), mine = syms[i];
  if (!mine) return '';
  let others = 0, after = 0;
  for (let j = 0; j < syms.length; j++) {
    if (j === i || syms[j] !== mine) continue;
    others++;
    if (j > i) after++;
  }
  if (!others) return '';
  if (others === 1) return `1 other token born that day used this ticker, ${after ? 'after' : 'before'} this one.`;
  const when = after === others ? 'all after this one' : after === 0 ? 'all before this one' : `${fmtInt(after)} after this one`;
  return `${fmtInt(others)} other tokens born that day used this ticker, ${when}.`;
}

// ---------------------------------------------------------------- DOM

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
/** The credit line under a data set: the linked Coingecko credit, then the Solana one. */
export function creditLine(cls = 'credit') {
  const p = el('p', cls);
  const a = el('a', null, ATTRIBUTION.text);
  a.href = ATTRIBUTION.href; a.rel = 'noopener'; a.target = '_blank';
  p.append(a, document.createTextNode(` · ${SOLANA_CREDIT}`));
  return p;
}

const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

/**
 * Render the findings section for a day model (replaces its content). names (optional): the day's
 * names file, for the line on shared tickers; setTickerLine() adds it once the names arrive.
 */
export function renderFindings(root, model, { onToken, names = null } = {}) {
  root.replaceChildren();
  const st = (model && model.stats) || {};
  const heads = headlines(model);
  if (!heads.length) { root.hidden = true; return; }
  root.hidden = false;
  root.append(el('h2', 'label', model.complete === false ? 'What the day shows so far' : 'What the day shows'));

  const big = el('div', 'bignums');
  for (const h of heads) {
    const fig = el('figure', `bignum ${h.id}`);
    fig.append(el('b', null, h.value), el('figcaption', null, h.text));
    big.append(fig);
  }
  root.append(big);
  const tick = el('p', 'tickers');
  tick.id = 'tickerLine';
  root.append(tick);
  setTickerLine(root, model, names);

  for (const line of gapLines(st, model.day)) root.append(el('p', 'aside gap', line));
  if (isNum(st.read) && isNum(st.born) && st.read < st.born) {
    root.append(el('p', 'aside', `Numbers about transactions count the ${fmtInt(st.read)} tokens read so far, of ${fmtInt(st.born)} born.`));
  }
  // A day in progress, or one finished without its trade ends: its lines end at transactions, not trades.
  const words = endWords(model);
  const note = endsNote(model);
  if (note) root.append(el('p', 'aside ends', note));

  const after = afterTrade(model);
  if (after) root.append(afterTradeBlock(after));

  const surv = survivalSeries(st.survival);
  const narrow = root.clientWidth > 0 && root.clientWidth < 560;
  if (surv) {
    const chart = survivalChart(surv, narrow, words);
    const later = survivalNote(model);
    if (later) chart.append(el('p', 'aside', later));
    const cluster = clusterLine(model);
    if (cluster) chart.append(el('p', 'aside cluster', cluster));
    root.append(chart);
  }

  const rows = groupRows(st);
  if (rows) root.append(groupTable(rows, st, dayOver(model), words));

  if (Array.isArray(st.busiest) && st.busiest.length) root.append(busiestList(st.busiest, onToken, model));

  // The volume list only once it covers most pools: no heading over an empty space.
  const vol = st.volume && st.volume.byVenue;
  if (vol && Object.keys(vol).length && volumeListed(st.volume)) root.append(volumeList(st.volume, !volumeSoFar(model)));
  root.append(creditLine('credit'));
}

/** The line on shared tickers under the headlines, once the day's names are loaded (a finished day). */
export function setTickerLine(root, model, names) {
  const p = root && root.querySelector('#tickerLine');
  if (!p) return;
  p.textContent = names ? tickerShareLine(model, names) : '';
  p.hidden = !p.textContent;
}

/** The head of the two medians side by side, in their order. */
export const AFTER_LABEL = 'Last transaction or last trade';

// The two medians side by side (afterTrade): the one to the last transaction first, dimmer.
function afterTradeBlock(f) {
  const wrap = el('section', 'aftertrade');
  wrap.append(el('h3', 'label', AFTER_LABEL));
  const pair = el('div', 'pair');
  for (const [id, x] of [['tx', f.tx], ['trade', f.trade]]) {
    const fig = el('figure', id);
    fig.append(el('b', null, x.value), el('figcaption', null, x.text));
    pair.append(fig);
  }
  wrap.append(pair);
  if (f.text) wrap.append(el('p', 'why', f.text));
  if (f.note) wrap.append(el('p', 'aside', f.note));
  return wrap;
}

/** The line under the survival chart's title (words: endWords). */
export const chartSub = (words = TRADE_WORDS) => `Share of tokens with a ${words.trade ? 'trade' : 'transaction'} at or after each age, among tokens observed that long.`;

function survivalChart({ t, series }, narrow = false, words = TRADE_WORDS) {
  const wrap = el('section', 'chart');
  wrap.append(el('h3', 'label', 'Yet to go quiet, by age'));
  wrap.append(el('p', 'chart-sub', chartSub(words)));

  // Legend, always present: a short line key per series.
  const legend = el('ul', 'legend');
  for (const s of series) {
    const li = el('li');
    const key = el('i', `key ${s.id}`);
    li.append(key, document.createTextNode(GROUP_LABEL[s.id]));
    legend.append(li);
  }
  wrap.append(legend);

  // Phones get their own geometry (no end labels; the legend and the tooltip carry the names).
  const W = narrow ? 360 : 760, H = narrow ? 280 : 330, L = narrow ? 38 : 46, Rr = narrow ? 12 : 150, T = 16, B = 40;
  const pw = W - L - Rr, ph = H - T - B;
  const lx = (v) => Math.log(v);
  const x0 = lx(t[0]), x1 = lx(t[t.length - 1]);
  const X = (v) => L + ((lx(v) - x0) / (x1 - x0 || 1)) * pw;
  const Y = (s) => T + (1 - s) * ph;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'survival', role: 'img', 'aria-label': 'Share of tokens yet to go quiet by age, by group' });

  // Recessive grid and axes.
  for (const s of [0, 0.25, 0.5, 0.75, 1]) {
    root.append(svg('line', { x1: L, x2: L + pw, y1: Y(s), y2: Y(s), class: s === 0 ? 'axis' : 'grid' }));
    const tx = svg('text', { x: L - 10, y: Y(s) + 4, class: 'tick', 'text-anchor': 'end' });
    tx.textContent = `${Math.round(s * 100)}%`;
    root.append(tx);
  }
  const ageLabel = (v) => (v < 60 ? `${v} min` : `${v / 60} h`);
  const tickLabel = narrow ? (v) => (v < 60 ? `${v}m` : `${v / 60}h`) : ageLabel;
  for (const v of t) {
    const tx = svg('text', { x: X(v), y: T + ph + 22, class: 'tick', 'text-anchor': 'middle' });
    tx.textContent = tickLabel(v);
    root.append(tx);
  }

  const cross = svg('line', { x1: 0, x2: 0, y1: T, y2: T + ph, class: 'cross', visibility: 'hidden' });
  root.append(cross);

  // Lines (2px), end dots with a surface ring, direct labels at the right with leader lines.
  const ends = [];
  for (const s of series) {
    let d = '';
    let pen = false;
    for (const p of s.points) {
      if (p.share === null) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.share).toFixed(1)}`;
      pen = true;
    }
    root.append(svg('path', { d, class: `line ${s.id}` }));
    const last = [...s.points].reverse().find((p) => p.share !== null);
    if (last) {
      root.append(svg('circle', { cx: X(last.t), cy: Y(last.share), r: 4, class: `dot ${s.id}` }));
      ends.push({ id: s.id, x: X(last.t), y: Y(last.share), share: last.share });
    }
  }
  // De-overlap the end labels (15px apart), keep them attached with a leader line.
  if (narrow) ends.length = 0;
  ends.sort((a, b) => a.y - b.y);
  const gap = 15;
  const ys = ends.map((e) => e.y);
  for (let k = 1; k < ys.length; k++) if (ys[k] - ys[k - 1] < gap) ys[k] = ys[k - 1] + gap;
  const over = ys.length ? Math.max(0, ys[ys.length - 1] - (T + ph)) : 0;
  for (let k = 0; k < ys.length; k++) ys[k] -= over;
  for (let k = ys.length - 2; k >= 0; k--) if (ys[k + 1] - ys[k] < gap) ys[k] = ys[k + 1] - gap;
  ends.forEach((e, k) => {
    const lxp = L + pw + 14;
    root.append(svg('path', { d: `M${e.x + 6},${e.y}L${lxp - 4},${ys[k]}`, class: 'leader' }));
    root.append(svg('line', { x1: lxp, x2: lxp + 14, y1: ys[k], y2: ys[k], class: `lkey ${e.id}` }));
    const tx = svg('text', { x: lxp + 20, y: ys[k] + 4, class: 'end' });
    const v = svg('tspan', { class: 'v' });
    v.textContent = fmtPct(e.share);
    const n = svg('tspan', { class: 'n', dx: 6 });
    n.textContent = GROUP_LABEL[e.id];
    tx.append(v, n);
    root.append(tx);
  });

  // Hover: a crosshair that snaps to the nearest age; the tooltip lists every series.
  const tip = el('div', 'chart-tip');
  tip.hidden = true;
  const hit = svg('rect', { x: L, y: T, width: pw, height: ph, class: 'hit' });
  root.append(hit);
  const plot = el('div', 'plot');
  plot.append(root, tip);
  const at = (clientX) => {
    const r = root.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * W;
    let best = 0;
    for (let k = 1; k < t.length; k++) if (Math.abs(X(t[k]) - x) < Math.abs(X(t[best]) - x)) best = k;
    return best;
  };
  const showAt = (k) => {
    const xv = X(t[k]);
    cross.setAttribute('x1', xv); cross.setAttribute('x2', xv); cross.setAttribute('visibility', 'visible');
    tip.replaceChildren(el('p', 'age', `At ${ageLabel(t[k])}`));
    for (const s of series) {
      const p = s.points[k];
      const row = el('p', 'row');
      row.append(el('i', `key ${s.id}`), el('b', null, p.share === null ? '' : fmtPct(p.share)), el('span', null, GROUP_LABEL[s.id]));
      if (p.observed) row.append(el('small', null, `${fmtInt(p.trading)} of ${fmtInt(p.observed)}`));
      tip.append(row);
    }
    tip.hidden = false;
    const r = root.getBoundingClientRect();
    const px = (xv / W) * r.width;
    tip.style.left = `${px > r.width * 0.6 ? px - tip.offsetWidth - 14 : px + 14}px`;
    tip.style.top = `${(T / H) * r.height}px`;
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); };
  hit.addEventListener('pointermove', (e) => showAt(at(e.clientX)));
  hit.addEventListener('pointerleave', hide);
  root.setAttribute('tabindex', '0');
  let focusK = t.length - 1;
  root.addEventListener('focus', () => showAt(focusK));
  root.addEventListener('blur', hide);
  root.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { focusK = Math.max(0, focusK - 1); showAt(focusK); e.preventDefault(); }
    if (e.key === 'ArrowRight') { focusK = Math.min(t.length - 1, focusK + 1); showAt(focusK); e.preventDefault(); }
  });
  wrap.append(plot);

  // The same numbers as a table.
  const det = el('details', 'as-table');
  det.append(el('summary', null, 'Show as a table'));
  const table = el('table', 'data');
  const thead = el('thead');
  const hr = el('tr');
  hr.append(el('th', null, 'Age'));
  for (const s of series) hr.append(el('th', null, GROUP_LABEL[s.id]));
  thead.append(hr);
  const tb = el('tbody');
  t.forEach((v, k) => {
    const tr = el('tr');
    tr.append(el('th', null, ageLabel(v)));
    for (const s of series) {
      const p = s.points[k];
      const td = el('td', null, p.share === null ? '' : fmtPct(p.share));
      if (p.observed) td.append(el('small', null, `${fmtInt(p.trading)} of ${fmtInt(p.observed)}`));
      tr.append(td);
    }
    tb.append(tr);
  });
  table.append(thead, tb);
  // On a phone the table scrolls sideways in this box (site.css); the summary stays put.
  const scroll = el('div', 'scroll');
  scroll.append(table);
  det.append(scroll);
  wrap.append(det);
  return wrap;
}

/**
 * Column heads of the group table (the after-midnight column names the model's window). words:
 * endWords of the model (a day whose lines do not end at trades yet names transactions).
 */
export function groupHeads(stats, words = TRADE_WORDS) {
  const did = `${words.did[0].toUpperCase()}${words.did.slice(1)}`;
  return ['', 'Born', `Median time to ${words.last}`, 'Quiet within an hour', `${did} ${afterMidnight(stats)}`, 'Moved to PumpSwap by midnight'];
}

// over: the day's 24 hours have passed. Before that nobody has traded after midnight: no such column.
function groupTable(rows, stats, over = true, words = TRADE_WORDS) {
  const heads = groupHeads(stats, words);
  const wrap = el('section', 'groups');
  wrap.append(el('h3', 'label', 'By where the token was born'));
  const table = el('table', 'data');
  const thead = el('thead');
  const hr = el('tr');
  heads.forEach((h, k) => { if (over || k !== 4) hr.append(el('th', null, h)); });
  thead.append(hr);
  const tb = el('tbody');
  for (const r of rows) {
    const tr = el('tr');
    const th = el('th');
    th.append(el('i', `key ${r.id}`), document.createTextNode(r.label));
    const td = (label, text) => { const c = el('td', null, text); c.dataset.label = label; return c; };
    tr.append(th, td(heads[1], r.born), td(heads[2], r.median));
    const q = td(heads[3], r.quiet60);
    if (r.quiet60Title) q.title = r.quiet60Title;
    tr.append(q);
    if (over) tr.append(td(heads[4], r.midnight));
    tr.append(td(heads[5], r.moved));
    tb.append(tr);
  }
  table.append(thead, tb);
  wrap.append(table);
  return wrap;
}

function busiestList(busiest, onToken, model) {
  const wrap = el('section', 'busiest');
  wrap.append(el('h3', 'label', 'The busiest trails'));
  const ol = el('ol');
  for (const b of busiest.slice(0, 12)) {
    const li = el('li');
    const btn = el('button', null);
    btn.type = 'button';
    const [sym, count, last] = busiestLine(b, model);
    btn.append(el('b', null, sym), el('span', null, count), el('small', null, last));
    if (onToken && Number.isInteger(b.index)) btn.addEventListener('click', () => onToken(b.index));
    else btn.disabled = true;
    li.append(btn);
    ol.append(li);
  }
  wrap.append(ol);
  return wrap;
}

/** Whether the first-day volume covers enough pools to list (at least 90% of them). */
export const volumeListed = (volume) => !!volume && isNum(volume.firstDay) && isNum(volume.pools) && volume.pools > 0 && volume.firstDay >= 0.9 * volume.pools;

// A pool's first-day volume is read 24 to 25 hours after its creation (src/tracker.js), and every pool
// of a day's build was created before the build (asOf). A finished day keeps getting its volume in
// place, with the same asOf, for up to 25 hours after it was finished.
const VOLUME_OPEN_MS = 26 * 3600_000;

/**
 * Whether a day's first-day volume can still grow: not every pool has it, and the day is not finished
 * or was built less than 26 hours before now. Then its count of pools is "so far".
 */
export function volumeSoFar(model, now = Date.now()) {
  const v = model && model.stats && model.stats.volume;
  if (!v || !isNum(v.firstDay) || !isNum(v.pools) || v.firstDay >= v.pools) return false;
  if (model.complete === false) return true;
  const at = Date.parse(model.asOf);
  return !Number.isFinite(at) || now < at + VOLUME_OPEN_MS;
}

// finished: the count of pools is final, so it is not called "so far".
function volumeList(volume, finished = true) {
  const wrap = el('section', 'volume');
  wrap.append(el('h3', 'label', 'First-day volume by where the token was born'));
  const entries = Object.entries(volume.byVenue).filter(([, v]) => isNum(v.usd)).sort((a, b) => b[1].usd - a[1].usd).slice(0, 8);
  const ul = el('ul');
  for (const [venue, v] of entries) {
    const li = el('li');
    li.append(el('span', null, S.venueName(venue)), el('b', null, fmtUsd(v.usd)), el('small', null, `${fmtInt(v.tokens)} tokens`));
    ul.append(li);
  }
  wrap.append(ul);
  wrap.append(el('p', 'aside', volumeNote(volume, finished)));
  return wrap;
}

/** The line under the volume list: how many pools it covers ("so far" while the count can still grow). */
export function volumeNote(volume, finished = true) {
  if (!volume || !isNum(volume.firstDay) || !isNum(volume.pools)) return '';
  const of = volume.firstDay >= volume.pools ? `all ${fmtInt(volume.pools)} pools` : `${fmtInt(volume.firstDay)} of ${fmtInt(volume.pools)} pools${finished ? '' : ' so far'}`;
  return `Volume in each pool's first 24 hours, from Coingecko, for ${of}.`;
}

/** The archive: every recorded day, newest first. */
export function renderArchive(root, days, current) {
  root.replaceChildren();
  for (const d of days || []) {
    const li = el('li');
    const a = el('a');
    a.href = `/d/${d.day}`;
    if (d.day === current) a.setAttribute('aria-current', 'page');
    a.append(el('b', null, dateLong(d.day)), el('span', null, isNum(d.born) ? `${fmtInt(d.born)} born` : ''), el('small', null, d.complete ? '' : 'being read'));
    li.append(a);
    root.append(li);
  }
}
