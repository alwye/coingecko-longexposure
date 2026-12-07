// Small shared helpers. Times in the data are unix seconds; days are 'YYYY-MM-DD' in UTC.
export const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

export const DAY_S = 86400;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// The UTC day of a unix time in seconds.
export const dayOf = (s) => new Date(s * 1000).toISOString().slice(0, 10);

// 00:00 UTC of a day, in unix seconds. NaN for a string that is not a real day.
export function dayStart(day) {
  if (typeof day !== 'string' || !DAY_RE.test(day)) return NaN;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day ? ms / 1000 : NaN;
}

export const isDay = (day) => Number.isFinite(dayStart(day));

export const addDays = (day, n) => dayOf(dayStart(day) + n * DAY_S);

export const iso = (s) => (Number.isFinite(s) ? new Date(s * 1000).toISOString().replace('.000Z', 'Z') : null);

export function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export const round1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);

export function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Run async jobs with at most `limit` in flight. Results in input order.
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

// Token names and tickers come from anyone: no control or direction characters, bounded length.
// Control, zero-width, line-separator and direction characters (built from code points).
const BS = String.fromCharCode(92);
const hex4 = (n) => n.toString(16).padStart(4, '0');
export const charClass = (ranges) => `[${ranges.map(([a, b]) => `${BS}u${hex4(a)}-${BS}u${hex4(b)}`).join('')}]`;
const UNPRINTABLE = new RegExp(charClass([[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff]]), 'g');
// Some names arrive HTML-escaped ("Tom &amp; Jerry"). The page sets names as text and escapes them in
// meta tags, so they are decoded once, before the strip (a decoded control character goes too).
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const ENTITY = /&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g;
export function decodeEntities(s) {
  return s.replace(ENTITY, (whole, name, dec, hex) => {
    if (name) return NAMED[name];
    const cp = dec !== undefined ? Number(dec) : parseInt(hex, 16);
    return cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : whole;
  });
}
export function cleanText(s, max) {
  if (typeof s !== 'string') return '';
  const t = decodeEntities(s).replace(/\s+/g, ' ').replace(UNPRINTABLE, '').trim();
  return [...t].slice(0, max).join('');
}

export const finite = (x) => (Number.isFinite(x) ? x : null);
