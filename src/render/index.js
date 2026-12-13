// Server images of a day: the poster (2400 x 3000), the og card (1200 x 630) and a token's card
// (1200 x 630). Each render is synchronous and returns a PNG Buffer; run them off the request path
// with queue.js. Layout functions are pure and exported so tests can check every text box.
import {
  KEY, LAYOUT, SIZES, TENTHS_PER_DAY, TEXT, TOKEN_VIEW, angleOf, dimLight, posterGeometry, sideGeometry, skyOf, tokenRadius, trailSpan, venueName,
} from '../../public/style.js';
import { dot, line, ring, swatch } from './draw.js';
import { developDay, developToken, finishImage } from './exposure.js';
import { encodePng } from './png.js';
import { atlasFor, balance, drawText, lineHeight, measure, supports, textBox, wrap } from './text.js';

export const ATTRIBUTION = 'Powered by Coingecko API';
export const SOLANA_CREDIT = 'Transactions read on Solana';
export const CREDIT = `${ATTRIBUTION} · ${SOLANA_CREDIT}`;
// How to read the poster; a day whose trade ends are not read yet ends its lines at the newest
// transaction so far, and a day finished without them at the newest transaction (done).
const how = (trade, done = false) => `One line per token, from its first pool to its ${trade ? 'last trade' : done ? 'newest transaction' : 'newest transaction so far'}. One turn is 24 hours, clockwise from the top. Brighter means more transactions, counted in five-minute steps.`;
// The note on births that were not read: the how-to and credit styles, a little brighter (same atlases).
const NOTE = Object.freeze({ poster: { ...TEXT.posterHow, alpha: 0.84 }, side: { ...TEXT.sideCredit, alpha: 0.8 } });
// Poster trail labels keep this far from the image's edges (px), like the hour labels at 06:00 and 18:00.
const LABEL_EDGE = 60;
const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

// ---------------------------------------------------------------- words and numbers

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad2 = (n) => String(n).padStart(2, '0');

export function fmtInt(n) {
  const s = String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return n < 0 ? `-${s}` : s;
}

export function dayLong(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "6 Dec 2026", where the long form does not fit. */
export function dayShort(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
}

/** Tenths of a minute from 00:00 -> "HH:MM" (midnight at the end of the day is "24:00"). */
export function hhmm(tenths) {
  const min = Math.floor(tenths / 10);
  return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
}

/** Minutes -> "under 1 min", "37 min", "12 h 29 min". */
export function duration(min) {
  if (!(min >= 1)) return 'under 1 min';
  let h = Math.floor(min / 60), m = Math.round(min - h * 60);
  if (m === 60) { h += 1; m = 0; }
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// Under ten, one decimal ("2.7", "2" for 2.0); whole numbers from ten up.
const tenths = (v) => (v < 10 ? v.toFixed(1).replace(/\.0$/, '') : String(Math.round(v)));

/**
 * The median in words, as the page says it (public/findings.js fmtMedian): minutes with one
 * decimal under ten ("1.7 minutes", "2.0 minutes"; 0.1 at least: the model keeps tenths of a
 * minute), "37 minutes", "2.5 hours", "12 hours".
 */
export function medianText(min) {
  if (!Number.isFinite(min) || min < 0) return '';
  const m = Math.max(1, Math.round(min * 10)) / 10;
  if (m < 10) return `${m.toFixed(1)} minutes`;
  if (min < 90) return `${tenths(min)} minutes`;
  return `${tenths(min / 60)} hours`;
}

/**
 * Whether the model's lines end at trades (src/ends.js), as public/findings.js tradeEnds says: once
 * its read pools nearly all have their trade end (stats.ends). Until then, and on a day finished
 * without them, a line ends at the token's newest transaction. A model without stats.ends is taken
 * as it is.
 */
export function tradeEnds(model) {
  const e = model?.stats?.ends;
  if (!model || !e) return true;
  return Number.isFinite(e.pools) && e.readPools > 0 && e.pools >= 0.9 * e.readPools;
}

/** "traded", or "had a transaction" where the lines do not end at trades yet. */
const did = (model) => (tradeEnds(model) ? 'traded' : 'had a transaction');

/**
 * The median sentence of the og card: on a day whose lines end at the newest transaction, with that
 * measure, as the meta and the X post say it (public/findings.js shareFinding). The card has no other
 * word on where the lines end.
 */
export function medianLine(model) {
  const min = model?.stats?.medianMin;
  if (!Number.isFinite(min)) return '';
  return `Half went quiet within ${medianText(min)}${tradeEnds(model) ? '' : ', counted to their newest transaction'}.`;
}

const PICTO = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}‍︎️⃣]/gu;

/**
 * A ticker as the atlas can draw it, or '' when it cannot: emoji are dropped; a ticker with letters
 * or digits outside the atlas (other scripts, look-alike letters) is not rewritten.
 */
export function tickerText(sym, style, max = 14) {
  let s = String(sym || '').replace(/\s+/g, ' ').trim();
  if (s && !supports(s, style)) {
    const rest = s.replace(PICTO, '');
    const foreign = [...rest].some((ch) => /[\p{L}\p{N}]/u.test(ch) && !supports(ch, style));
    s = foreign ? '' : rest.replace(/\s+/g, ' ').trim();
    if (s && !supports(s, style)) s = [...s].filter((ch) => supports(ch, style)).join('').trim();
  }
  if (!s) return '';
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
}

/** Like tickerText(), with the short mint standing in for a ticker the atlas cannot draw. */
export function labelText(sym, mint, style, max = 14) {
  return tickerText(sym, style, max) || (mint ? `${String(mint).slice(0, 4)}…${String(mint).slice(-4)}` : '');
}

/** The after-midnight window in words: "the hour" (60), "the 2 hours" (120), "the 50 minutes". */
export function windowWords(min) {
  if (min === 60) return 'the hour';
  if (min % 60 === 0) return `the ${min / 60} hours`;
  return min === 1 ? 'the minute' : `the ${min} minutes`;
}

/**
 * The window the after-midnight count looks at, in words (SPEC change 6b): "in the hour after
 * midnight" from the model's stats.pastWindowMin; plain "after midnight" for a model from before
 * the fixed window.
 */
export function afterMidnight(stats) {
  const w = stats && stats.pastWindowMin;
  return Number.isFinite(w) && w > 0 ? `in ${windowWords(w)} after midnight` : 'after midnight';
}

const clock = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;

/**
 * "Births from HH:MM to HH:MM UTC were not read." from stats.birthGaps ([{ from, to }] ISO), each
 * span cut to the day and widened to whole minutes; null when every birth of the day was read.
 */
export function gapsText(model) {
  const gaps = model.stats && Array.isArray(model.stats.birthGaps) ? model.stats.birthGaps : [];
  const d0 = Date.parse(`${model.day}T00:00:00Z`), d1 = d0 + 86400000;
  const spans = [];
  for (const g of gaps) {
    const a = Math.max(d0, Date.parse(g && g.from)), b = Math.min(d1, Date.parse(g && g.to));
    if (b > a) spans.push([Math.floor((a - d0) / 60000), Math.ceil((b - d0) / 60000)]);
  }
  if (!spans.length) return null;
  spans.sort((p, q) => p[0] - q[0]);
  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  if (merged.length > 3) {
    const total = merged.reduce((sum, [a, b]) => sum + b - a, 0);
    return `Births in ${merged.length} spans between ${clock(merged[0][0])} and ${clock(merged[merged.length - 1][1])} UTC, ${duration(total)} in all, were not read.`;
  }
  const parts = merged.map(([a, b]) => `from ${clock(a)} to ${clock(b)}`);
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Births ${list} UTC were not read.`;
}

/**
 * Whether token i's transaction count is a floor (a read of one of its pools stopped early):
 * the model's `capped` when it has one (SPEC change 6f), else the token's pool reads in detail
 * (the /api/token payload, pools[].full false; or tokens.json rows, full 0), else null (unknown).
 */
export function cappedOf(model, i, detail = null) {
  if (Array.isArray(model.capped) && model.capped.length === model.n) return model.capped[i] === 1 || model.capped[i] === true;
  const pools = detail && Array.isArray(detail.pools) ? detail.pools : [];
  const full = pools
    .map((p) => (Array.isArray(p) ? (p[4] === 1 ? true : p[4] === 0 ? false : null) : p && typeof p.full === 'boolean' ? p.full : null))
    .filter((f) => f !== null);
  return full.length ? full.some((f) => !f) : null;
}

/** A transaction count with "+" when it is a floor. */
export const countText = (tx, capped) => `${fmtInt(tx)}${capped ? '+' : ''}`;

// ---------------------------------------------------------------- placement helpers

const capOf = (style) => atlasFor(style).capHeight;

/**
 * A text box just outside a circle: the side of the box nearest the centre touches the point at
 * distance dist and angle a (radians, 0 at the top, clockwise).
 */
function radialBox(g, a, dist, text, style) {
  const w = measure(text, style), ch = capOf(style);
  const sx = Math.sin(a), sy = -Math.cos(a);
  const px = g.cx + dist * sx, py = g.cy + dist * sy;
  const bx = px + (sx * w) / 2, by = py + (sy * ch) / 2;
  return textBox(text, style, bx - w / 2, by + ch / 2, 'left');
}

/**
 * Lines of text ([{ text, style }]) stacked as one block just outside a circle, like radialBox():
 * the block's side nearest the centre touches the point at distance dist and angle a. Lines align
 * toward the circle: left on its right side, right on its left side, centred at the top and bottom.
 */
function radialBlock(g, a, dist, lines) {
  const w = Math.max(...lines.map((l) => measure(l.text, l.style)));
  const cap = capOf(lines[0].style), step = lineHeight(lines[0].style);
  const h = cap + step * (lines.length - 1);
  const sx = Math.sin(a), sy = -Math.cos(a);
  const bx = g.cx + dist * sx + (sx * w) / 2, by = g.cy + dist * sy + (sy * h) / 2;
  const align = sx > 0.3 ? 'left' : sx < -0.3 ? 'right' : 'center';
  const x = align === 'left' ? bx - w / 2 : align === 'right' ? bx + w / 2 : bx;
  return lines.map((l, k) => textBox(l.text, l.style, x, by - h / 2 + cap + k * step, align));
}

function overlaps(a, b, m = 0) {
  return a.left - m < b.right && b.left - m < a.right && a.y - capOf(a.style) - m < b.y && b.y - capOf(b.style) - m < a.y;
}

function linesAt(lines, style, x, baseline, align = 'left') {
  const lh = lineHeight(style);
  return lines.map((s, k) => textBox(s, style, x, baseline + k * lh, align));
}

const bornOf = (model) => (model.stats && Number.isFinite(model.stats.born) ? model.stats.born : model.n);

/**
 * "HH:MM" when the model is a day still in progress (complete: false, built during the day itself),
 * else null: the images then say "up to HH:MM UTC" instead of claiming the whole day.
 */
export function upTo(model) {
  if (model.complete !== false || !model.asOf) return null;
  const t = Date.parse(model.asOf), d0 = Date.parse(`${model.day}T00:00:00Z`);
  if (!(t >= d0 && t < d0 + 86400000)) return null;
  return hhmm(Math.floor((t - d0) / 6000));
}

/**
 * The model with its `sky` places. Day files from before SPEC change 1 have none: place each token
 * from its mint (as src/day.js does), or from the day and its index when no names are given.
 */
export function placed(model, names = null) {
  if (Array.isArray(model.sky) && model.sky.length === model.n) return model;
  const mint = names && Array.isArray(names.mint) ? names.mint : null;
  return { ...model, sky: Array.from({ length: model.n }, (_, i) => skyOf(mint?.[i] ?? `${model.day}:${i}`)) };
}

// ---------------------------------------------------------------- poster

/** Text boxes and marks of the poster. Returns { kind, W, H, g, texts, marks }. */
export function posterLayout(model, names) {
  const { W, H } = SIZES.poster;
  const g = posterGeometry(W);
  const L = LAYOUT.poster;
  const st = model.stats || {};
  const day = dayLong(model.day);
  const texts = [], marks = [];

  texts.push(textBox('Long Exposure', TEXT.posterHead, L.margin, L.headBaseline));
  const until = upTo(model);
  texts.push(textBox(`Solana · ${day} · 00:00–${until ?? '24:00'} UTC`, TEXT.posterHeadSoft, W - L.margin, L.headBaseline, 'right'));

  // The dial: a tick each hour just outside the trails, the four quarter hours labelled.
  for (let hr = 0; hr < 24; hr++) {
    const major = hr % 6 === 0, a = angleOf(hr * 600);
    const r0 = g.rOut + L.tickIn, r1 = g.rOut + (major ? L.tickMajor : L.tickOut);
    marks.push({
      kind: 'line', x0: g.cx + r0 * Math.sin(a), y0: g.cy - r0 * Math.cos(a), x1: g.cx + r1 * Math.sin(a), y1: g.cy - r1 * Math.cos(a),
      hex: L.tickHex, alpha: major ? L.tickMajorAlpha : L.tickAlpha, width: major ? 2 : 1.5,
    });
  }
  const taken = [...texts];
  for (const hr of [0, 6, 12, 18]) {
    const box = radialBox(g, angleOf(hr * 600), g.rOut + L.tickMajor + L.hourGap, `${pad2(hr)}:00`, TEXT.posterHour);
    texts.push(box);
    taken.push(box);
  }

  // Labels for the busiest trails, busiest first: the ticker over its count of the day, beside where
  // the trail ends, or where it starts when it runs to midnight or the day is still being read, with a
  // hairline to a small ring on the trail. A ticker the atlas cannot draw, or a label with no room
  // near its trail, is skipped and the next busiest token labelled instead. The count shows only
  // when the model says whether it is a floor ("+").
  const busy = Array.isArray(st.busiest) ? st.busiest : [];
  const dist = g.rOut + L.tickMajor + L.hourGap;
  const edge = (box) => box.ink.left >= LABEL_EDGE && box.ink.right <= W - LABEL_EDGE && box.ink.top >= LABEL_EDGE;
  let labelled = 0, counted = 0;
  for (const b of busy) {
    if (labelled >= L.labelCount) break;
    const i = b && b.index;
    if (!(Number.isInteger(i) && i >= 0 && i < model.n)) continue;
    const span = trailSpan(model, i);
    if (!span) continue;
    const text = tickerText(b.sym ?? names?.sym?.[i], TEXT.posterLabel);
    if (!text) continue;
    const lines = [{ text, style: TEXT.posterLabel }];
    const capped = cappedOf(model, i);
    const tx = Number.isFinite(b.tx) ? b.tx : model.tx[i];
    if (capped !== null && Number.isFinite(tx)) lines.push({ text: countText(tx, capped), style: TEXT.posterKey });
    // At the end only when the trail ended within a complete day: on a day still being read, the
    // busy trails run on to the time of the read, and labels at their ends would all crowd there.
    const t = !until && !model.past[i] && span.t1 < TENTHS_PER_DAY ? span.t1 : span.t0;
    const a0 = angleOf(t), r = tokenRadius(g, model, i);
    let spot = null;
    for (let k = 0; k < 60 && !spot; k++) {
      const a = a0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.01;
      const boxes = radialBlock(g, a, dist, lines);
      if (boxes.every(edge) && !boxes.some((box) => taken.some((tk) => overlaps(tk, box, 14)))) spot = { boxes, a };
    }
    if (!spot) continue;
    labelled++;
    if (lines.length > 1) counted++;
    taken.push(...spot.boxes);
    texts.push(...spot.boxes);
    const ax = g.cx + r * Math.sin(a0), ay = g.cy - r * Math.cos(a0);
    const rr = L.ringRadius;
    const e0 = r + rr + 3, e1 = g.rOut + L.tickIn - 2, e2 = dist - 10;
    marks.push({ kind: 'ring', x: ax, y: ay, r: rr, hex: L.tickHex, alpha: L.leaderAlpha + 0.2, width: 1.5 });
    marks.push({ kind: 'line', x0: g.cx + e0 * Math.sin(a0), y0: g.cy - e0 * Math.cos(a0), x1: g.cx + e1 * Math.sin(a0), y1: g.cy - e1 * Math.cos(a0), hex: L.tickHex, alpha: L.leaderAlpha, width: 1.5 });
    marks.push({ kind: 'line', x0: g.cx + e1 * Math.sin(a0), y0: g.cy - e1 * Math.cos(a0), x1: g.cx + e2 * Math.sin(spot.a), y1: g.cy - e2 * Math.cos(spot.a), hex: L.tickHex, alpha: L.leaderAlpha, width: 1.5 });
  }

  // The finding, under the circle: two columns, words on the left, how to read on the right.
  const born = bornOf(model);
  const top = g.cy + g.rOut + L.tickMajor + L.hourGap + capOf(TEXT.posterHour) + L.footGap;
  const leftW = L.split - L.margin - L.gutter;
  // A day in progress: the date and the time are in the header, the lede says "by HH:MM UTC".
  const ledeText = until ? `${fmtInt(born)} tokens were born on Solana by ${until} UTC.` : `${fmtInt(born)} tokens were born on Solana on ${day}.`;
  const lede = linesAt(balance(ledeText, TEXT.posterLede, leftW), TEXT.posterLede, L.margin, top + capOf(TEXT.posterLede));
  texts.push(...lede);
  const sub = [];
  // Short here: the how-to beside it says where the lines end, and a longer line would push out the
  // count after midnight.
  if (Number.isFinite(st.medianMin)) sub.push(`Half went quiet within ${medianText(st.medianMin)}.`);
  if (Number.isFinite(st.pastMidnight) && !until) sub.push(`${fmtInt(st.pastMidnight)} ${did(model)} ${afterMidnight(st)}.`);
  // One sentence to a line (a long one wraps), clear of the credit line: the last give way first.
  const subBase = lede[lede.length - 1].y + L.subGap;
  while (sub.length) {
    const lines = linesAt(sub.flatMap((s) => balance(s, TEXT.posterSub, leftW)), TEXT.posterSub, L.margin, subBase);
    if (lines[lines.length - 1].y <= L.creditBaseline - L.creditClear) { texts.push(...lines); break; }
    sub.pop();
  }

  const rightX = L.split, rightW = W - L.margin - L.split;
  const keyTop = top + capOf(TEXT.posterKey);
  KEY.forEach((k, n) => {
    const col = n % 2, row = Math.floor(n / 2);
    const x = rightX + col * (rightW / 2), y = keyTop + row * L.keyRow;
    marks.push({ kind: 'swatch', x, y: y - capOf(TEXT.posterKey) / 2, w: L.swatchW, h: L.swatchH, hex: k.hex });
    texts.push(textBox(k.label, TEXT.posterKey, x + L.swatchW + 18, y));
  });
  const howTop = keyTop + L.keyRow + L.howGap;
  const word = String(NUMBER_WORDS[labelled] ?? labelled);
  const named = !labelled ? '' : labelled === 1
    ? ` One of the busiest tokens is named${counted ? ', with its transactions that day' : ''}.`
    : ` ${word[0].toUpperCase()}${word.slice(1)} of the busiest tokens are named${counted === labelled ? ', with their transactions that day' : ''}.`;
  const howLines = linesAt(balance(how(tradeEnds(model), model.complete !== false) + named, TEXT.posterHow, rightW), TEXT.posterHow, rightX, howTop);
  texts.push(...howLines);
  // What was not read (births in a gap, tokens without a read yet): under how to read it, a little
  // brighter, one sentence to a line, never dropped.
  const notes = [gapsText(model)];
  if (Number.isFinite(st.read) && st.read < born) notes.push(`${fmtInt(st.read)} of ${fmtInt(born)} tokens ${until ? 'read so far' : 'were read'}.`);
  const noteLines = notes.filter(Boolean).flatMap((s) => wrap(s, NOTE.poster, rightW));
  if (noteLines.length) texts.push(...linesAt(noteLines, NOTE.poster, rightX, howLines[howLines.length - 1].y + 1.5 * lineHeight(TEXT.posterHow)));

  texts.push(textBox(CREDIT, TEXT.posterCredit, L.margin, L.creditBaseline));
  return { kind: 'poster', W, H, g, texts, marks };
}

// ---------------------------------------------------------------- og

/**
 * The credit at the foot of the og and token cards, in two lines: the full CREDIT does not fit the
 * 470 px column. Coingecko (births, tickers, pools) on the upper line, Solana (transactions and last
 * trades) on the line at S.creditBaseline.
 */
function sideCredit(S) {
  const up = S.creditBaseline - lineHeight(TEXT.sideCredit);
  return [textBox(ATTRIBUTION, TEXT.sideCredit, S.column, up), textBox(SOLANA_CREDIT, TEXT.sideCredit, S.column, S.creditBaseline)];
}

/** Text boxes of the og card: the date, the number born, one finding, the credit. */
export function ogLayout(model) {
  const { W, H } = SIZES.og;
  const g = sideGeometry(W, H);
  const S = LAYOUT.side;
  const st = model.stats || {};
  const colW = S.right - S.column;
  const texts = [];
  texts.push(textBox('Long Exposure', TEXT.sideHead, S.column, S.headBaseline));
  texts.push(textBox(`Solana · ${dayLong(model.day)}`, TEXT.sideHeadSoft, S.column, S.headBaseline + S.headStep));
  // A count too wide for the column (100,000 and up) takes the next size down that has an atlas.
  const count = fmtInt(bornOf(model));
  let big = textBox(count, TEXT.sideBig, S.column - 4, S.bigBaseline);
  if (big.ink.right > S.right + 4) big = textBox(count, { ...TEXT.sideBig, size: TEXT.tokenTicker.size }, S.column - 4, S.bigBaseline);
  texts.push(big);
  const until = upTo(model);
  const ledeText = until ? `tokens were born on Solana by ${until} UTC.` : 'tokens were born on Solana in one day.';
  const lede = linesAt(balance(ledeText, TEXT.sideLede, colW), TEXT.sideLede, S.column, S.bigBaseline + S.ledeGap);
  texts.push(...lede);
  // One finding: how fast most went quiet, else how many kept going past midnight.
  let finding = null;
  if (Number.isFinite(st.medianMin)) finding = medianLine(model);
  else if (Number.isFinite(st.pastMidnight) && !until) finding = `${fmtInt(st.pastMidnight)} ${did(model)} ${afterMidnight(st)}.`;
  const found = finding ? linesAt(balance(finding, TEXT.sideFinding, colW), TEXT.sideFinding, S.column, lede[lede.length - 1].y + S.findingGap) : [];
  // Births that were not read, just above the credit. The note qualifies the big number, so when
  // the two do not fit, the finding gives way.
  const gaps = gapsText(model);
  const note = gaps ? wrap(gaps, NOTE.side, colW) : [];
  const credit = sideCredit(S);
  const noteBoxes = linesAt(note, NOTE.side, S.column, credit[0].y - note.length * lineHeight(NOTE.side) - S.cellGap);
  const clear = !noteBoxes.length || !found.length || found[found.length - 1].ink.bottom + S.cellGap <= noteBoxes[0].ink.top;
  if (clear) texts.push(...found);
  texts.push(...noteBoxes);
  texts.push(...credit);
  return { kind: 'og', W, H, g, texts, marks: [] };
}

// ---------------------------------------------------------------- token

/**
 * The facts of token i as label/value pairs, from the day model and, when given, the token's
 * details (the /api/token payload; only pools[].full is used). Each names what is measured:
 * - Last trade: its last trade of the day, or "after midnight" for a token that traded in the
 *   window after midnight (SPEC 6a/6b: the day holds no later time, and a later signature in older
 *   reads can be the burn). "Newest transaction" on a day whose trade ends are not read yet.
 * - Birth to last trade, as on the page's card (public/find.js), or "First to last" on a day whose
 *   lines end at the newest transaction: from its birth to that end; to midnight with "+" for one
 *   after midnight.
 * - Transactions: its count of the day, with "+" when a pool read stopped early (cappedOf; when
 *   that is unknown, from 1,000 up, since a read of 1,000 signatures is a floor).
 * - Moved to PumpSwap: "after midnight" for a move the day model caps at midnight.
 */
export function tokenFacts(model, i, detail = null) {
  const born = model.born[i], end = model.end[i];
  const facts = [{ label: 'Born', value: `${hhmm(born)} UTC` }];
  const lastLabel = tradeEnds(model) ? 'Last trade' : 'Newest transaction';
  if (!(end >= 0)) facts.push({ label: lastLabel, value: 'not read yet' });
  else {
    const past = model.past[i] === 1 || model.past[i] === true;
    const last = past ? 'after midnight' : `${hhmm(end)} UTC`;
    const span = past ? `${duration((TENTHS_PER_DAY - born) / 10)}+` : duration((end - born) / 10);
    const capped = cappedOf(model, i, detail);
    const tx = model.tx[i];
    facts.push({ label: lastLabel, value: last });
    facts.push({ label: 'Transactions', value: countText(tx, capped === null ? tx >= 1000 : capped) });
    // "Birth to newest transaction" does not fit the image; that rarer case keeps the shorter label.
    facts.push({ label: tradeEnds(model) ? 'Birth to last trade' : 'First to last', value: span });
  }
  const venue = model.venues && model.venue ? model.venues[model.venue[i]] : null;
  if (venue) facts.push({ label: 'First pool', value: venueName(venue) });
  const grad = model.grad ? model.grad[i] : -1;
  if (grad >= 0) facts.push({ label: 'Moved to PumpSwap', value: grad >= TENTHS_PER_DAY ? 'after midnight' : `${hhmm(grad)} UTC` });
  return facts;
}

export function tokenLayout(model, names, index, detail = null) {
  const { W, H } = SIZES.token;
  const g = sideGeometry(W, H);
  const S = LAYOUT.side;
  const colW = S.right - S.column;
  const texts = [];
  // The header within the column: a long date (10 December) would run off the image.
  let head = `Long Exposure · ${dayLong(model.day)}`;
  if (measure(head, TEXT.sideHead) > colW) head = `Long Exposure · ${dayShort(model.day)}`;
  texts.push(textBox(head, TEXT.sideHead, S.column, S.headBaseline));
  const mint = names?.mint?.[index];
  let tick = labelText(names?.sym?.[index], mint, TEXT.tokenTicker, 16);
  let tstyle = TEXT.tokenTicker;
  if (measure(tick, tstyle) > colW) { tstyle = TEXT.tokenTickerSmall; tick = labelText(names?.sym?.[index], mint, tstyle, 16); }
  while (tick.length > 2 && measure(tick, tstyle) > colW) tick = `${[...tick].slice(0, -2).join('')}…`;
  const tickBox = textBox(tick, tstyle, S.column - 2, S.tickerBaseline);
  texts.push(tickBox);
  let name = labelText(names?.name?.[index], null, TEXT.tokenName, 48);
  while (name.length > 2 && measure(name, TEXT.tokenName) > colW) name = `${[...name].slice(0, -2).join('')}…`;
  if (name && name !== tick) {
    // A ticker with a descender ($, Q, p, y) pushes the name down rather than touching it.
    let nameBox = textBox(name, TEXT.tokenName, S.column, S.tickerBaseline + S.nameGap);
    const clash = tickBox.ink.bottom + S.nameClear - nameBox.ink.top;
    if (clash > 0) nameBox = textBox(name, TEXT.tokenName, S.column, nameBox.y + Math.ceil(clash));
    texts.push(nameBox);
  }
  const facts = tokenFacts(model, index, detail);
  facts.forEach((f, n) => {
    const left = n % 2 === 0;
    const x = S.column + (left ? 0 : colW / 2), y = S.factsTop + Math.floor(n / 2) * S.factRow;
    texts.push(textBox(f.label, TEXT.tokenFactLabel, x, y));
    // Room for the value: a left cell keeps a gap to its neighbour, a right cell runs to the column's
    // edge, a left cell with no neighbour has the whole row. Too wide: the smaller size, then cut.
    const room = left ? (facts[n + 1] ? colW / 2 - 2 * S.cellGap : colW) : colW / 2;
    let value = f.value;
    const vstyle = measure(value, TEXT.tokenFactValue) > room ? TEXT.tokenFactValueSmall : TEXT.tokenFactValue;
    while (value.length > 2 && measure(value, vstyle) > room) value = `${[...value].slice(0, -2).join('')}…`;
    texts.push(textBox(value, vstyle, x, y + S.factValueGap));
  });
  const credit = sideCredit(S);
  // The short mint on the Coingecko line: the Solana line is the wider one.
  if (mint) texts.push(textBox(`${String(mint).slice(0, 6)}…${String(mint).slice(-6)}`, TEXT.tokenMint, S.right, credit[0].y, 'right'));
  texts.push(...credit);
  // A ring around the trail's head (its last trade, or midnight).
  const marks = [];
  const span = trailSpan(model, index);
  if (span) {
    const r = tokenRadius(g, model, index), a = angleOf(span.t1), V = TOKEN_VIEW;
    marks.push({ kind: 'ring', x: g.cx + r * Math.sin(a), y: g.cy - r * Math.cos(a), r: V.ring, hex: V.ringHex, alpha: V.ringAlpha, width: V.ringWidth });
  }
  return { kind: 'token', W, H, g, texts, marks };
}

// ---------------------------------------------------------------- render

function paint(img, lay) {
  for (const m of lay.marks) {
    if (m.kind === 'line') line(img, m.x0, m.y0, m.x1, m.y1, m.hex, m.alpha, m.width);
    else if (m.kind === 'swatch') swatch(img, m.x, m.y, m.w, m.h, m.hex);
    else if (m.kind === 'ring') ring(img, m.x, m.y, m.r, m.hex, m.alpha, m.width);
    else if (m.kind === 'dot') dot(img, m.x, m.y, m.r, m.hex, m.alpha);
  }
  for (const t of lay.texts) drawText(img, t);
}

const png = (img) => encodePng({ w: img.w, h: img.h, data: img.rgb, channels: 3 });

/** The poster, 2400 x 3000. */
export function renderPoster(model, names) {
  model = placed(model, names);
  const lay = posterLayout(model, names);
  const { lin, rect } = developDay(model, lay.g, lay.W, lay.H);
  const img = { w: lay.W, h: lay.H, rgb: finishImage(lin, rect, lay.W, lay.H, lay.g) };
  paint(img, lay);
  return png(img);
}

/**
 * Identity of a day model's content, as far as rendering goes: the day, when it was built, and a
 * hash of the arrays the photograph is drawn from (a day rebuilt under the same asOf still differs).
 */
export function modelKey(model) {
  let h = 0x811c9dc5;
  const mix = (v) => { h = Math.imul(h ^ (v | 0), 0x01000193) >>> 0; };
  for (const k of ['born', 'end', 'past', 'tx', 'grad', 'sky', 'capped', 'act']) {
    const arr = model[k];
    if (!Array.isArray(arr)) { mix(-7); continue; }
    mix(arr.length);
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (!Array.isArray(v)) { mix(v); continue; }
      let s = 0;
      for (let j = 0; j < v.length; j++) s = (s + v[j] * (j + 1)) | 0;
      mix(v.length);
      mix(s);
    }
  }
  return `${model.day}|${model.asOf}|${model.n}|${model.stats?.read ?? ''}|${h.toString(36)}`;
}

// The day developed at the side geometry, kept for token images (a few days at most).
const sideCache = new Map();
const SIDE_CACHE_MAX = 3;

function sideDay(model) {
  const { W, H } = SIZES.og;
  const key = modelKey(model);
  let hit = sideCache.get(key);
  if (hit) { sideCache.delete(key); sideCache.set(key, hit); return hit; }
  hit = developDay(model, sideGeometry(W, H), W, H);
  sideCache.set(key, hit);
  while (sideCache.size > SIDE_CACHE_MAX) sideCache.delete(sideCache.keys().next().value);
  return hit;
}

/** The og card, 1200 x 630. */
export function renderOg(model) {
  model = placed(model);
  const lay = ogLayout(model);
  const { lin, rect } = sideDay(model);
  const img = { w: lay.W, h: lay.H, rgb: finishImage(lin, rect, lay.W, lay.H, lay.g) };
  paint(img, lay);
  return png(img);
}

/**
 * Token index's card, 1200 x 630: the day dimmed, the token's trail bright with its head.
 * detail (optional): the token's /api/token payload, for whether its counts are floors when the
 * model has no `capped` (see tokenFacts).
 */
export function renderToken(model, names, index, detail = null) {
  if (!(Number.isInteger(index) && index >= 0 && index < model.n)) throw new RangeError(`renderToken: no token ${index}`);
  model = placed(model, names);
  const lay = tokenLayout(model, names, index, detail);
  const day = sideDay(model);
  const tok = developToken(model, index, lay.g, lay.W, lay.H);
  const lin = new Float32Array(day.lin.length);
  // The day keeps TOKEN_VIEW.dim of its perceived brightness, as on the web (style dimLight).
  const dim = dimLight(TOKEN_VIEW.dim);
  for (let k = 0; k < lin.length; k++) lin[k] = day.lin[k] * dim + tok.lin[k];
  const img = { w: lay.W, h: lay.H, rgb: finishImage(lin, day.rect, lay.W, lay.H, lay.g) };
  paint(img, lay);
  return png(img);
}

/** Drop cached developed days (tests, or after a day's model is rebuilt). */
export function clearCache() {
  sideCache.clear();
}
