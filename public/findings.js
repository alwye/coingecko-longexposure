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
  if (x < 1 && x > 0.995) return 'over 99%';
  // Under 10%, one decimal: 2,012 of 40,764 is 4.9%, not "5%" (one in twenty).
  if (x > 0 && x < 0.1) return `${(x * 100).toFixed(1).replace(/\.0$/, '')}%`;
  return `${Math.round(x * 100)}%`;
}

/** Minutes as words for sentences: "under a minute", "37 minutes", "6.2 hours". */
export function fmtDur(min) {
  if (!isNum(min)) return '';
  if (min < 1) return 'under a minute';
  if (min < 90) { const m = Math.round(min); return m === 1 ? '1 minute' : `${m} minutes`; }
  const h = min / 60;
  return `${h < 10 ? h.toFixed(1).replace(/\.0$/, '') : Math.round(h)} hours`;
}

/** Minutes, short: "37 min", "6.2 h", "<1 min". */
export function fmtDurShort(min) {
  if (!isNum(min)) return '';
  if (min < 1) return '<1 min';
  if (min < 90) return `${Math.round(min)} min`;
  const h = min / 60;
  return `${h < 10 ? h.toFixed(1).replace(/\.0$/, '') : Math.round(h)} h`;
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

// ---------------------------------------------------------------- what the numbers say (pure)

/**
 * The after-midnight window in words. stats.pastWindowMin is the window the day model counts
 * (60: a successful transaction from 00:00 to 01:00 UTC the next day). A model without it says no more
 * than "after midnight".
 */
export function afterMidnight(stats) {
  const w = stats && stats.pastWindowMin;
  if (w === 60) return 'in the hour after midnight';
  if (isNum(w) && w > 0) return `in the ${fmtInt(w)} minutes after midnight`;
  return 'after midnight';
}

/** Token i of the model had a transaction in the after-midnight window. */
export const pastOf = (model, i) => !!(model && model.past && model.past[i] === 1);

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

/** True once the day's 24 hours have passed (births are then final, even while trails are still read). */
export function dayOver(model) {
  if (!model) return false;
  if (model.complete !== false) return true;
  const d0 = Date.parse(`${model.day}T00:00:00Z`), at = Date.parse(model.asOf);
  return Number.isFinite(d0) && Number.isFinite(at) && at >= d0 + 86400000;
}

/** The finding under the circle when the hand lands, as on the poster: "Half went quiet within 18 minutes." */
export function findingLine(model) {
  const st = (model && model.stats) || {};
  return isNum(st.medianMin) ? `Half went quiet within ${fmtDur(st.medianMin)}.` : '';
}

/**
 * The line of the landing beat: "2,012 had a transaction in the hour after midnight."; '' when the day
 * has no such count, is still in progress, or carries no per-token flags to light them by.
 */
export function pastLine(model) {
  const st = (model && model.stats) || {};
  if (!model || model.complete === false || !isNum(st.pastMidnight) || !(st.pastMidnight > 0) || !Array.isArray(model.past)) return '';
  return `${fmtInt(st.pastMidnight)} had a transaction ${afterMidnight(st)}.`;
}

/** The share of read tokens that had a transaction after midnight, as "19%"; '' when unknown. */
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
    out.push({ id: 'born', value: fmtInt(born), text });
  }
  if (isNum(st.medianMin)) {
    out.push({ id: 'median', value: fmtDurShort(st.medianMin), text: `Half went quiet within ${fmtDur(st.medianMin)} of their first pool${partial ? ', among the tokens read so far' : ''}.` });
  }
  // Before midnight nobody has a transaction after it yet: leave the number out rather than show a zero.
  if (isNum(st.pastMidnight) && over) {
    const share = pastShare(st);
    out.push({ id: 'midnight', value: fmtInt(st.pastMidnight), text: `had a transaction ${afterMidnight(st)}${partial ? ', of the tokens read so far' : ''}.${share ? ` That is ${share} of the tokens read.` : ''}` });
  }
  return out;
}

/**
 * stats.survival -> chart series. Shape from src/day.js:
 * { t: [1, 5, ...], all: { observed: [], trading: [], share: [] }, pump: {...}, launchpad: {...}, direct: {...} }.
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
      let share = row.share ? row.share[k] : null;
      if (!isNum(share) && isNum(trading) && isNum(observed) && observed > 0) share = trading / observed;
      return { t: tt, share: isNum(share) && observed > 0 ? share : null, trading: isNum(trading) ? trading : null, observed: isNum(observed) ? observed : null };
    });
    if (points.some((p) => p.share !== null)) series.push({ id, points });
  }
  return series.length ? { t, series } : null;
}

/** The busiest list's lines for one entry of stats.busiest: [ticker, count, last]. */
export function busiestLine(b, model) {
  const st = (model && model.stats) || {};
  const capped = b.capped != null ? (b.capped === 1 || b.capped === true) : cappedOf(model, b.index, null);
  const last = b.past ? `a transaction ${afterMidnight(st)}` : isNum(b.end) && b.end >= 0 ? `last transaction ${hhmm(b.end / 10)}` : '';
  return [b.sym || 'no ticker', `${countText(b.tx, capped)} transactions`, last];
}

/** Group table rows from stats.byGroup; cells with missing numbers are empty strings. */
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
      median: isNum(g.medianMin) ? fmtDurShort(g.medianMin) : '',
      quiet60: isNum(g.quiet60) && isNum(g.read) && g.read > 0 ? fmtPct(g.quiet60 / g.read) : '',
      quiet60Title: isNum(g.quiet60) && isNum(g.read) ? `${fmtInt(g.quiet60)} of ${fmtInt(g.read)} read` : '',
      midnight: fmtInt(g.pastMidnight),
      moved: id === 'pump' ? fmtInt(g.graduated) : '',
    });
  }
  return rows.length ? rows : null;
}

// ---------------------------------------------------------------- DOM

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

/** Render the findings section for a day model (replaces its content). */
export function renderFindings(root, model, { onToken } = {}) {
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

  for (const line of gapLines(st, model.day)) root.append(el('p', 'aside gap', line));
  if (isNum(st.read) && isNum(st.born) && st.read < st.born) {
    root.append(el('p', 'aside', `Numbers about transactions count the ${fmtInt(st.read)} tokens read so far, of ${fmtInt(st.born)} born.`));
  }

  const surv = survivalSeries(st.survival);
  const narrow = root.clientWidth > 0 && root.clientWidth < 560;
  if (surv) root.append(survivalChart(surv, narrow));

  const rows = groupRows(st);
  if (rows) root.append(groupTable(rows, st));

  if (Array.isArray(st.busiest) && st.busiest.length) root.append(busiestList(st.busiest, onToken, model));

  const vol = st.volume && st.volume.byVenue;
  if (vol && Object.keys(vol).length) root.append(volumeList(st.volume));
}

function survivalChart({ t, series }, narrow = false) {
  const wrap = el('section', 'chart');
  wrap.append(el('h3', 'label', 'Yet to go quiet, by age'));
  wrap.append(el('p', 'chart-sub', 'Share of tokens with a transaction at or after each age, among tokens observed that long.'));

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
  det.append(table);
  wrap.append(det);
  return wrap;
}

/** Column heads of the group table (the after-midnight column names the model's window). */
export function groupHeads(stats) {
  return ['', 'Born', 'Median time to last transaction', 'Quiet within an hour', `A transaction ${afterMidnight(stats)}`, 'Moved to PumpSwap by midnight'];
}

function groupTable(rows, stats) {
  const heads = groupHeads(stats);
  const wrap = el('section', 'groups');
  wrap.append(el('h3', 'label', 'By where the token was born'));
  const table = el('table', 'data');
  const thead = el('thead');
  const hr = el('tr');
  for (const h of heads) hr.append(el('th', null, h));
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
    tr.append(q, td(heads[4], r.midnight), td(heads[5], r.moved));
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

function volumeList(volume) {
  const wrap = el('section', 'volume');
  wrap.append(el('h3', 'label', 'First-day volume by launchpad'));
  const entries = Object.entries(volume.byVenue).filter(([, v]) => isNum(v.usd)).sort((a, b) => b[1].usd - a[1].usd).slice(0, 8);
  const ul = el('ul');
  for (const [venue, v] of entries) {
    const li = el('li');
    li.append(el('span', null, S.venueName(venue)), el('b', null, fmtUsd(v.usd)), el('small', null, `${fmtInt(v.tokens)} tokens`));
    ul.append(li);
  }
  wrap.append(ul);
  if (isNum(volume.firstDay) && isNum(volume.pools)) wrap.append(el('p', 'aside', `Volume in each pool's first 24 hours, from Coingecko, for ${fmtInt(volume.firstDay)} of ${fmtInt(volume.pools)} pools so far.`));
  return wrap;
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
