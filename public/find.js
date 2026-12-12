// Reading the photograph: the trail under the pointer, the search field and the token card.
import * as S from './style.js';
import { fmtInt, fmtUsd, hhmm, dateLong, dayOver, afterMidnight, pastOf, cappedOf, countText, tickerLine, endWords, GROUP_LABEL } from './findings.js';

export const ATTRIBUTION = Object.freeze({ text: 'Powered by Coingecko API', href: 'https://www.coingecko.com/en/api/' });

const TAU = Math.PI * 2;
const DAY = S.MINUTES_PER_DAY;

// ---------------------------------------------------------------- the trail under the pointer (pure)

/** Trails binned by radius (unit 0..1), each bin in birth order. */
export function buildIndex(prep, bins = 480) {
  const lists = Array.from({ length: bins + 1 }, () => []);
  for (let i = 0; i < prep.n; i++) if (prep.t1[i] >= 0) lists[Math.round(prep.unit[i] * bins)].push(i);
  return { bins, lists: lists.map((a) => Uint32Array.from(a)) };
}

/**
 * The nearest trail to (x, y) within maxPx, or -1. geo: { cx, cy, rIn, rOut } in the same units as x, y.
 * Distance: radial offset, plus how far the point lies beyond either end of the trail along its arc.
 */
export function nearest(index, prep, geo, x, y, maxPx = 9) {
  const dx = x - geo.cx, dy = y - geo.cy;
  const rho = Math.hypot(dx, dy);
  const span = geo.rOut - geo.rIn;
  if (span <= 0) return -1;
  const u = (rho - geo.rIn) / span, du = maxPx / span;
  if (u < -du || u > 1 + du) return -1;
  let th = Math.atan2(dx, -dy);
  if (th < 0) th += TAU;
  const m = (th / TAU) * DAY;
  const { bins, lists } = index;
  const b0 = Math.max(0, Math.floor((u - du) * bins)), b1 = Math.min(bins, Math.ceil((u + du) * bins));
  let best = -1, bestD = maxPx;
  for (let b = b0; b <= b1; b++) {
    const L = lists[b];
    if (!L.length) continue;
    const rb = Math.max(4, geo.rIn + span * (b / bins));
    const slack = maxPx / ((rb * TAU) / DAY); // minutes the tolerance covers at this radius
    let lo = 0, hi = L.length; // first index born after m + slack
    while (lo < hi) { const mid = (lo + hi) >> 1; if (prep.born[L[mid]] <= m + slack) lo = mid + 1; else hi = mid; }
    for (let k = lo - 1; k >= 0; k--) {
      const i = L[k];
      const t1 = prep.t1[i];
      if (t1 < m - slack) continue;
      const ri = geo.rIn + span * prep.unit[i];
      const ppm = (ri * TAU) / DAY;
      const along = m < prep.born[i] ? (prep.born[i] - m) * ppm : m > t1 ? (m - t1) * ppm : 0;
      const d = Math.hypot(rho - ri, along);
      if (d < bestD || (d === bestD && best >= 0 && prep.tx[i] > prep.tx[best])) { bestD = d; best = i; }
    }
  }
  return best;
}

/** Minutes as a duration for labels: "under a minute", "37 min", "4 h 14 min" (birth to last trade). */
export function durText(min) {
  if (!(min >= 1)) return 'under a minute';
  if (min < 90) return `${Math.round(min)} min`;
  let h = Math.floor(min / 60), m = Math.round(min - h * 60);
  if (m === 60) { h += 1; m = 0; }
  return `${h} h ${m} min`;
}

/**
 * Transactions in the day. A read that stopped early (capped) makes the count a floor: "68+".
 * capped: true or false from the day model or the token's pools; null to guess from the read limit (1,000).
 */
export function txText(tx, capped = null) {
  if (!(tx >= 0)) return '';
  const n = countText(tx, capped);
  return n === '1' ? '1 transaction' : `${n} transactions`;
}

/** Whether any of a token's pool reads stopped early (null when the payload does not say). */
export function readCapped(detail) {
  const pools = detail && Array.isArray(detail.pools) ? detail.pools.filter((p) => p && typeof p.full === 'boolean') : [];
  return pools.length ? pools.some((p) => p.full === false) : null;
}

/** When a token moved to PumpSwap: "15:20" in the day, "after midnight" when the model caps it at 24:00. */
export const movedAt = (min, utc = false) => (min >= DAY ? 'after midnight' : `${hhmm(min)}${utc ? ' UTC' : ''}`);

/**
 * The lines of the hover label for token i (counts with "+" from model.capped). A day whose lines do
 * not end at trades yet (findings.js tradeEnds) names the newest transaction instead.
 */
export function tipFacts(model, prep, i) {
  const out = [`born ${hhmm(prep.born[i])}`];
  if (prep.end[i] < 0) { out.push('not read yet'); return out; }
  const past = pastOf(model, i);
  const w = endWords(model);
  if (past) out.push(`${w.did} ${afterMidnight(model.stats)}`);
  else {
    out.push(`${w.last} ${hhmm(prep.end[i])}`);
    out.push(`birth to ${w.last} ${durText(prep.end[i] - prep.born[i])}`);
  }
  out.push(`${txText(prep.tx[i], cappedOf(model, i))}${past ? ' by midnight' : ''}`);
  if (prep.grad[i] >= 0) out.push(`moved to PumpSwap ${movedAt(prep.grad[i])}`);
  return out;
}

// ---------------------------------------------------------------- search

/** Matches from /api/find in any of the shapes it may take. */
export function matchesOf(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.matches)) return body.matches;
  if (body && Array.isArray(body.results)) return body.results;
  return [];
}

/**
 * A search match's time of birth, as the hover label says it: "born 14:04" from its born (tenths of a
 * minute of its day, UTC), with the date when the matches span several days; '' when unknown.
 */
export function matchWhen(m, withDay = false) {
  const born = m && Number.isFinite(m.born) && m.born >= 0 ? `born ${hhmm(m.born / 10)}` : '';
  const day = withDay && m && m.day ? dateLong(m.day) : '';
  return [born, day].filter(Boolean).join(' · ');
}

/**
 * Whether a search match's count is a floor: the match's own `capped` when the server sends it, else
 * `fromDay(match)` (the day on screen knows its tokens), else null (guess from the read limit).
 */
export function matchCapped(m, fromDay = null) {
  if (m && m.capped != null) return m.capped === true || m.capped === 1;
  const c = fromDay ? fromDay(m) : null;
  return c == null ? null : !!c;
}

export function initFind(form, { onPick, capped = null }) {
  const input = form.querySelector('input');
  const list = form.querySelector('ul');
  let items = [], active = -1, seq = 0, timer = 0;

  const close = () => { list.hidden = true; list.replaceChildren(); items = []; active = -1; input.setAttribute('aria-expanded', 'false'); };
  const setActive = (k) => {
    active = k;
    [...list.children].forEach((li, j) => li.setAttribute('aria-selected', String(j === k)));
    if (k >= 0) input.setAttribute('aria-activedescendant', list.children[k].id);
  };
  const pick = (m) => { close(); input.blur(); onPick(m); };

  async function search() {
    const q = input.value.trim();
    const my = ++seq;
    if (q.length < 1) { close(); return; }
    let body;
    try {
      const r = await fetch(`/api/find?q=${encodeURIComponent(q)}`);
      body = r.ok ? await r.json() : null;
    } catch { body = null; }
    if (my !== seq) return;
    items = matchesOf(body).slice(0, 10);
    list.replaceChildren();
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'none';
      li.textContent = body ? 'No token by that name or address in the record.' : 'Search is not available right now.';
      list.append(li);
      list.hidden = false;
      return;
    }
    // Many tokens share a ticker: the transactions read and the time of birth tell them apart; the day
    // shows when there are several.
    const days = new Set(items.map((m) => m.day)).size;
    items.forEach((m, k) => {
      const li = document.createElement('li');
      li.id = `match-${k}`;
      li.setAttribute('role', 'option');
      const b = document.createElement('b');
      b.textContent = m.sym || 'no ticker';
      const s = document.createElement('span');
      s.textContent = m.name || '';
      const d = document.createElement('small');
      d.textContent = (m.tx != null && txText(Number(m.tx), matchCapped(m, capped))) || (days > 1 ? '' : m.day || '');
      const when = document.createElement('em');
      when.textContent = matchWhen(m, days > 1);
      li.append(b, s, d, when);
      li.addEventListener('pointerdown', (e) => { e.preventDefault(); pick(m); });
      list.append(li);
    });
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    setActive(-1);
  }

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 160); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && items.length) { setActive(Math.min(items.length - 1, active + 1)); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && items.length) { setActive(Math.max(0, active - 1)); e.preventDefault(); }
    else if (e.key === 'Escape') { close(); input.blur(); }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!items.length) { clearTimeout(timer); await search(); }
    const m = items[Math.max(0, active)];
    if (m) pick(m);
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
}

// ---------------------------------------------------------------- the token card

const IMG_HOSTS = ['assets.geckoterminal.com', 'coin-images.coingecko.com', 'assets.coingecko.com'];
export function safeImage(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && IMG_HOSTS.includes(u.hostname) ? u.href : null;
  } catch { return null; }
}

const isoMinute = (iso, day) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return (t - Date.parse(`${day}T00:00:00Z`)) / 60000;
};

/**
 * Birth and last trade of token i in minutes of the day. The token payload's times (to the second)
 * when they are known and inside the day, else the day model's. last is null when the token traded
 * after midnight (the day model does not say which was its last trade) or was not read.
 */
export function lifeOf(model, prep, i, detail = null) {
  let born = prep.born[i];
  const b = detail && detail.born ? isoMinute(detail.born, model.day) : null;
  if (b != null && b >= 0 && b < DAY && Math.abs(b - born) < 1) born = b;
  if (prep.end[i] < 0 || pastOf(model, i)) return { born, last: null };
  let last = prep.end[i];
  const m = detail && detail.lastTx ? isoMinute(detail.lastTx, model.day) : null;
  if (m != null && m >= born && m < DAY) last = m;
  return { born, last };
}

/** Facts for the card as [label, value] pairs (token payload when present, else the day model). */
export function cardFacts(model, prep, i, detail) {
  const f = [];
  const venue = S.venueName(detail?.venue || (model.venues ? model.venues[model.venue[i]] : ''));
  const w = endWords(model);
  const Last = `${w.last[0].toUpperCase()}${w.last.slice(1)}`;
  f.push(['Born', `${hhmm(prep.born[i])} UTC`]);
  if (venue) f.push(['First pool', venue]);
  if (prep.end[i] < 0) { f.push([Last, 'not read yet']); return f; }
  const past = pastOf(model, i);
  if (past) f.push([Last, 'after midnight']);
  else {
    const { born, last } = lifeOf(model, prep, i, detail);
    f.push([Last, `${hhmm(last)} UTC`]);
    f.push([`Birth to ${w.last}`, durText(last - born)]);
  }
  f.push(['Transactions', `${countText(prep.tx[i], cappedOf(model, i, readCapped(detail)))}${past ? ' by midnight' : ''}`]);
  if (prep.grad[i] >= 0) f.push(['Moved to PumpSwap', movedAt(prep.grad[i], true)]);
  if (detail && Number.isFinite(detail.firstDayVolumeUsd)) f.push(['First-day volume', fmtUsd(detail.firstDayVolumeUsd)]);
  return f;
}

/** A sentence under the card's facts, for a token that traded after midnight; '' otherwise. */
export function cardNote(model, prep, i) {
  if (!(prep.end[i] >= 0 && pastOf(model, i))) return '';
  const did = endWords(model).did;
  return `${did[0].toUpperCase()}${did.slice(1)} ${afterMidnight(model.stats)}.`;
}

const shortMint = (mint) => (mint && mint.length > 12 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint || '');

/**
 * The X post for one token, from the card's facts and the day's stats:
 * "ALTC: born 14:04 UTC on 6 December 2026, last trade 4 min later. One of 40,764 tokens born on Solana that day."
 * The span is written as the card writes it (durText), so the post and the card agree.
 */
export function tokenPostText(model, prep, i, { sym = '', mint = '', detail = null } = {}) {
  const st = model.stats || {};
  const n = Number.isFinite(st.born) ? st.born : model.n;
  const name = sym || shortMint(mint) || 'A token';
  const w = endWords(model);
  let text = `${name}: born ${hhmm(prep.born[i])} UTC on ${dateLong(model.day)}`;
  if (prep.end[i] < 0) text += '.';
  else if (pastOf(model, i)) text += `, ${w.did} ${afterMidnight(st)}.`;
  else {
    const { born, last } = lifeOf(model, prep, i, detail);
    text += `, ${w.last} ${durText(last - born)} later.`;
  }
  return `${text} One of ${fmtInt(n)} tokens born on Solana that day${dayOver(model) ? '' : ' so far'}.`;
}

export const xIntent = (text, url) => `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;

/**
 * How far to move the photograph so the focused token's head is not under the card. head {x, y};
 * card {left, top, right, bottom}; same CSS px. Phones (a sheet from the bottom) move up, never past
 * the top. Wider screens have the card at one side (side: 'right' or 'left') and move away from it.
 * Returns {dx, dy}; zero when the head is clear.
 */
export function clearOfCard(head, card, { phone = false, side = 'right', margin = 30 } = {}) {
  const none = { dx: 0, dy: 0 };
  if (!head || !card || !Number.isFinite(head.x) || !Number.isFinite(head.y)) return none;
  if (phone) {
    if (head.y < card.top - margin) return none;
    return { dx: 0, dy: Math.min(0, Math.max(card.top - margin - head.y, margin - head.y)) };
  }
  if (head.y < card.top - margin || head.y > card.bottom + margin) return none;
  if (side === 'left') return head.x > card.right + margin ? none : { dx: card.right + margin - head.x, dy: 0 };
  if (head.x < card.left - margin) return none;
  return { dx: Math.min(0, Math.max(card.left - margin - head.x, margin - head.x)), dy: 0 };
}

export function showCard(card, { model, prep, names, i, detail, onClose, shareUrl }) {
  card.replaceChildren();
  const head = document.createElement('header');
  const img = detail && safeImage(detail.img);
  if (img) {
    const im = document.createElement('img');
    im.src = img; im.alt = ''; im.width = 44; im.height = 44; im.decoding = 'async';
    im.addEventListener('error', () => im.remove());
    head.append(im);
  }
  const titles = document.createElement('div');
  const sym = document.createElement('h2');
  sym.textContent = detail?.sym || names?.sym[i] || 'no ticker';
  const name = document.createElement('p');
  const nm = detail?.name || names?.name[i] || '';
  name.textContent = nm.trim().toLowerCase() === sym.textContent.trim().toLowerCase() ? '' : nm;
  titles.append(sym, name);
  head.append(titles);
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'close'; x.setAttribute('aria-label', 'Close'); x.textContent = '×';
  x.addEventListener('click', () => onClose());
  head.append(x);
  card.append(head);

  const g = S.GROUPS[prep.group[i]];
  const grp = document.createElement('p');
  grp.className = 'grp';
  const key = document.createElement('i');
  key.className = `key ${g}`;
  grp.append(key, document.createTextNode(GROUP_LABEL[g]));
  card.append(grp);

  const dl = document.createElement('dl');
  for (const [k, v] of cardFacts(model, prep, i, detail)) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
  card.append(dl);
  // The day's names are in birth order, like the model: other tokens with this ticker, and how many came later.
  for (const line of [cardNote(model, prep, i), tickerLine(names, i)]) {
    if (!line) continue;
    const p = document.createElement('p');
    p.className = 'note-line';
    p.textContent = line;
    card.append(p);
  }

  const mint = detail?.mint || names?.mint[i];
  if (mint) {
    const m = document.createElement('p');
    m.className = 'mint';
    m.textContent = mint;
    card.append(m);
  }

  const links = document.createElement('nav');
  const link = (href, text, cls) => {
    if (!href) return;
    const a = document.createElement('a');
    a.href = href; a.textContent = text; a.target = '_blank'; a.rel = 'noopener';
    if (cls) a.className = cls;
    links.append(a);
  };
  const pool = detail?.pools?.[0]?.address;
  link(detail?.links?.geckoterminal || (pool ? `https://www.geckoterminal.com/solana/pools/${pool}` : null), 'GeckoTerminal');
  link(detail?.links?.solscan || (mint ? `https://solscan.io/token/${mint}` : null), 'Solscan');
  if (shareUrl) link(xIntent(tokenPostText(model, prep, i, { sym: detail?.sym || names?.sym[i] || '', mint, detail }), shareUrl), 'Post to X');
  if (mint) {
    const a = document.createElement('a');
    a.href = `/img/t/${mint}.png`; a.textContent = 'Image'; a.setAttribute('download', `long-exposure-${sym.textContent || mint}.png`);
    links.append(a);
  }
  card.append(links);
  const credit = document.createElement('p');
  credit.className = 'credit';
  const ca = document.createElement('a');
  ca.href = ATTRIBUTION.href; ca.rel = 'noopener'; ca.target = '_blank'; ca.textContent = ATTRIBUTION.text;
  credit.append(ca, document.createTextNode(' · Transactions read on Solana'));
  card.append(credit);
  card.hidden = false;
  requestAnimationFrame(() => card.classList.add('on'));
}

export function hideCard(card) {
  card.classList.remove('on');
  card.hidden = true;
  card.replaceChildren();
}
