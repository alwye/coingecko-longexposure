// Long Exposure: the page. Loads a day, develops it as a time-lapse, then lets you read it.
import * as S from './style.js';
import { prepareDay, Sweep, counters, createGL, DAY, handSpeed, viewGeometry, setSortUnits, sortEase, SORT_SECONDS, headAt, beatAt, pastList } from './gl.js';
import { create2D } from './canvas2d.js';
import { buildIndex, nearest, initFind, showCard, hideCard, tipFacts, clearOfCard } from './find.js';
import { initShare, parseRoute, setPostLink, todayRoute, inProgress } from './share.js';
import {
  renderFindings, renderArchive, setTickerLine, fmtInt, dateLong, dateShort, hhmm, afterMidnight, findingLine, pastLine, pastShare, sortLine, gapLines, cappedOf, endWords,
} from './findings.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const DPR_CAP = 2;
const OPEN_BLACK = 0.5, OPEN_FADE = 0.8; // the shutter: a beat of black, then the sky and dial fade in
const LAND_SECONDS = 1.4; // heads go out after midnight
const SORT_FADE = 0.35; // seconds: the half-resolution film of the sort fades into the full one
const TODAY_REFRESH_MS = 120000;
const PAGE_BG = '#060910';
const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const app = {
  route: null, model: null, names: null, namesP: null, prep: null, count: null, sweep: null, index: null,
  R: null, geo: null, dpr: 1, phase: 'idle', t: 0, target: DAY, tau: 0, phaseAt: 0, last: 0,
  raf: 0, dim: 1, hover: -1, focus: -1, days: null, today: false, timer: 0, shown: { born: -1, live: -1 },
  // sort: 0 every trail at its place in the sky, 1 sorted by transactions; sorting: the move under way.
  sort: 0, sorting: null,
  // echo: 0..1 while a copy of the focused token's ring spreads out once (the card has opened); 1: none.
  echo: 1,
};

// ---------------------------------------------------------------- routes and data

async function getJSON(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (!r.ok) { const e = new Error(`${url}: ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}

function loadNames() {
  if (!app.namesP && app.model) {
    const m = app.model;
    // Today is rebuilt every two minutes: only names of the build on screen line up with its trails.
    app.namesP = getJSON(`/api/day/${m.day}/names`).then((n) => {
      if (app.model !== m) return null;
      const count = Number.isInteger(m.n) ? m.n : m.born.length;
      if (n && Array.isArray(n.mint) && n.mint.length === count && (!app.today || n.asOf === m.asOf)) {
        app.names = n;
        // The line on shared tickers needs the names (a finished day only).
        setTickerLine($('findings'), m, n);
        return n;
      }
      if (app.today) app.namesP = null; // a newer build of today: try again on the next hover or click
      return null;
    }).catch(() => null);
  }
  return app.namesP || Promise.resolve(null);
}

// ---------------------------------------------------------------- layout

function cssLinear(hex) { return S.hexToLinear(hex); }

// Wide screens keep a line under the circle for the finding, as the poster does (CSS px).
const FINDING_ROOM = 44, FINDING_GAP = 46;

function layout() {
  const stage = $('stage');
  const w = stage.clientWidth, h = stage.clientHeight;
  const top = stage.querySelector('.top');
  const finding = $('finding');
  const room = w >= 720 && finding.textContent ? FINDING_ROOM : 0;
  const g = viewGeometry(w, h - room, top ? top.offsetTop + top.offsetHeight : 52);
  app.geo = g;
  app.dpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
  if (app.R) {
    app.R.resize(w * app.dpr, h * app.dpr, app.dpr);
    app.R.setGeometry({ cx: g.cx * app.dpr, cy: g.cy * app.dpr, rOut: g.rOut * app.dpr });
    app.R.setFade(1 - Math.min(0.12, 90 / h));
  }
  stage.classList.toggle('phone', g.phone);
  fitKey(g);
  placeDial(g);
  const counts = $('counts');
  if (g.phone) {
    // Phones: the counters under the circle, the finding under them when it fits above the controls.
    const below = g.cy + g.rOut + 50;
    counts.style.top = `${below}px`;
    finding.style.top = `${below + counts.offsetHeight + 22}px`;
  } else {
    counts.style.top = '';
    finding.style.top = `${g.cy + g.rOut + FINDING_GAP}px`;
  }
  fitFinding();
  app.index = null;
  if (app.focus >= 0) requestAnimationFrame(() => clearCard(app.focus));
}

/**
 * Phones: the finding shows only when it clears the controls (measured with the controls of the
 * current phase, and with the line shown: a line hidden by nofit has no height).
 */
function fitFinding() {
  const f = $('finding');
  f.classList.remove('nofit');
  if (!app.geo || !app.geo.phone || !f.textContent) return;
  const s = $('stage').getBoundingClientRect(), c = $('controls').getBoundingClientRect();
  f.classList.toggle('nofit', f.offsetTop + f.offsetHeight > c.top - s.top - 10);
}

/**
 * The line under the circle: the day's finding, the beat's line, or the sorted sky's line. fit false:
 * show it without measuring (the controls of the next phase are not shown yet).
 */
function setFinding(text, fit = true) {
  const f = $('finding');
  f.textContent = text || '';
  if (fit) fitFinding(); else f.classList.remove('nofit');
}

/** The day's finding, for a finished day (a day in progress has no final median). */
const dayFinding = () => (app.model && !app.today && app.model.complete !== false ? findingLine(app.model) : '');

/**
 * Wide screens: the key in the brand block (and the hint under it) shows only where it stays clear
 * of the circle, its dial and the hour labels.
 */
function fitKey(g) {
  const s = $('stage').getBoundingClientRect();
  const clear = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return true;
    const x = Math.max(r.left - s.left, Math.min(g.cx, r.right - s.left)), y = Math.max(r.top - s.top, Math.min(g.cy, r.bottom - s.top));
    return Math.hypot(x - g.cx, y - g.cy) > g.rOut + 44;
  };
  for (const id of ['stageKey', 'hint']) {
    const el = $(id);
    el.classList.remove('nofit');
    if (!g.phone && !clear(el)) el.classList.add('nofit');
  }
}

// ---------------------------------------------------------------- the focused token stays in view

/** Where token i's trail ends (its head, where gl.js draws the ring) in stage CSS px; null if not read. */
const headOf = (i) => (app.prep && app.geo ? headAt(app.prep, app.geo, i) : null);

/**
 * Keep token i's head clear of its card; -1 puts everything back. Wide screens put the card on the side
 * away from the head; phones (a sheet from the bottom) move the photograph up instead.
 */
function clearCard(i) {
  const stage = $('stage'), card = $('card');
  const head = i >= 0 ? headOf(i) : null;
  let d = { dx: 0, dy: 0 };
  if (head) card.classList.toggle('left', !app.geo.phone && head.x > app.geo.cx);
  if (head && !card.hidden) {
    // The card where it comes to rest (site.css): a sheet on phones; else centred on the stage's
    // height by translate(0, -50%). Offsets ignore the transform it slides in with.
    const w = card.offsetWidth, h = card.offsetHeight, left = card.offsetLeft;
    const top = app.geo.phone ? card.offsetTop : card.offsetTop - h / 2;
    d = clearOfCard(head, { left, top, right: left + w, bottom: top + h }, { phone: app.geo.phone, side: card.classList.contains('left') ? 'left' : 'right' });
  }
  stage.style.setProperty('--lift-x', `${Math.round(d.dx)}px`);
  stage.style.setProperty('--lift-y', `${Math.round(d.dy)}px`);
  stage.classList.toggle('lifted', d.dx !== 0 || d.dy !== 0);
}

const SVGNS = 'http://www.w3.org/2000/svg';
function placeDial(g) {
  const svg = $('dial');
  svg.setAttribute('width', String(Math.ceil(g.cx * 2)));
  svg.setAttribute('height', String(Math.ceil(g.cy + g.rOut + 60)));
  svg.replaceChildren();
  for (let h = 0; h < 24; h++) {
    const a = (h / 24) * Math.PI * 2, major = h % 6 === 0;
    const r0 = g.rOut + 7, r1 = g.rOut + (major ? 15 : 11);
    const l = document.createElementNS(SVGNS, 'line');
    l.setAttribute('x1', (g.cx + r0 * Math.sin(a)).toFixed(2));
    l.setAttribute('y1', (g.cy - r0 * Math.cos(a)).toFixed(2));
    l.setAttribute('x2', (g.cx + r1 * Math.sin(a)).toFixed(2));
    l.setAttribute('y2', (g.cy - r1 * Math.cos(a)).toFixed(2));
    l.setAttribute('class', major ? 'tick major' : 'tick');
    svg.append(l);
  }
  svg.append(scaleRule(g));
  const labels = $('hours');
  labels.replaceChildren();
  for (const h of [0, 6, 12, 18]) {
    const a = (h / 24) * Math.PI * 2, r = g.rOut + 30;
    const el = document.createElement('span');
    el.className = 'hour';
    el.dataset.h = String(h);
    el.textContent = `${String(h).padStart(2, '0')}:00`;
    el.style.left = `${g.cx + r * Math.sin(a)}px`;
    el.style.top = `${g.cy - r * Math.cos(a)}px`;
    labels.append(el);
  }
  const hand = $('hand');
  const L = g.rOut + 20;
  hand.style.left = `${g.cx}px`;
  hand.style.top = `${g.cy - L}px`;
  hand.style.height = `${L}px`;
  setHand(app.t);
}

// The sorted sky's scale, down the 12:00 radius: fewer transactions at the centre, more at the edge.
function scaleRule(g) {
  const el = (tag, attrs, text) => {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, typeof v === 'number' ? v.toFixed(2) : v);
    if (text) e.textContent = text;
    return e;
  };
  const x = g.cx, y0 = g.cy + g.rIn, y1 = g.cy + g.rOut;
  const grp = el('g', { class: 'scale' });
  grp.append(
    el('line', { x1: x, x2: x, y1: y0, y2: y1, class: 'rule' }),
    el('line', { x1: x - 4, x2: x + 4, y1: y0, y2: y0, class: 'rule' }),
    el('line', { x1: x - 4, x2: x + 4, y1: y1, y2: y1, class: 'rule' }),
    el('text', { x, y: y1 + 30, class: 'lab', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, 'MORE'),
  );
  // A small circle has no room for the label on one line.
  const lines = g.rOut < 260 ? ['FEWER', 'TRANSACTIONS'] : ['FEWER TRANSACTIONS'];
  lines.forEach((t, k) => grp.append(el('text', { x: x + 12, y: y0 + 4 + k * 15, class: 'lab', 'dominant-baseline': 'hanging' }, t)));
  return grp;
}

// Phases in which the hand and its time label show (site.css has the same list).
const HAND_PHASES = new Set(['open', 'develop', 'held', 'land', 'live', 'still']);

function setHand(t) {
  const g = app.geo;
  if (!g) return;
  const a = (t / DAY) * 360;
  $('hand').style.transform = `rotate(${a}deg)`;
  const clock = $('clock');
  clock.textContent = `${hhmm(t)} UTC`;
  if (!g.phone) {
    const th = (t / DAY) * Math.PI * 2, r = g.rOut + 30;
    const s = Math.sin(th), c = Math.cos(th);
    clock.style.left = `${g.cx + r * s}px`;
    clock.style.top = `${g.cy - r * c}px`;
    clock.style.transform = `translate(${((s - 1) / 2) * 100}%, ${((-c - 1) / 2) * 100}%)`;
    // The hour label under the hand steps aside.
    for (const el of $('hours').children) {
      const hm = Number(el.dataset.h) * 60;
      let d = Math.abs(t - hm);
      d = Math.min(d, DAY - d);
      el.classList.toggle('under', HAND_PHASES.has(app.phase) && d < 70);
    }
  } else {
    // Phones: the time sits under the circle, in the place of the 12:00 label.
    clock.style.left = `${g.cx}px`;
    clock.style.top = `${g.cy + g.rOut + 30}px`;
    clock.style.transform = 'translate(-50%, -50%)';
    for (const el of $('hours').children) el.classList.toggle('under', HAND_PHASES.has(app.phase) && el.dataset.h === '12');
  }
}

// ---------------------------------------------------------------- renderer

function makeRenderer() {
  let canvas = $('film');
  let R = params.get('renderer') === '2d' ? null : createGL(canvas);
  if (!R) {
    // A canvas that once gave a WebGL context cannot give a 2D one: start from a fresh element.
    const fresh = document.createElement('canvas');
    fresh.id = 'film';
    fresh.className = canvas.className;
    fresh.setAttribute('aria-hidden', 'true');
    canvas.replaceWith(fresh);
    canvas = fresh;
    R = create2D(canvas);
  }
  R.setPage(cssLinear(PAGE_BG));
  document.documentElement.dataset.renderer = R.kind;
  return R;
}

// ---------------------------------------------------------------- the develop

function setModel(model) {
  app.model = model;
  app.prep = setSortUnits(prepareDay(model), app.sort);
  app.count = counters(app.prep);
  app.sweep = new Sweep(app.prep);
  app.index = null;
  app.R.setDay(app.prep);
  // A day still in progress is drawn up to its latest read, wherever it is opened (/today, /d/<day>,
  // the archive or a token's page).
  app.today = inProgress(model);
  document.documentElement.toggleAttribute('data-today', app.today);
  if (app.today) {
    const d0 = Date.parse(`${model.day}T00:00:00Z`);
    app.target = Math.max(1, Math.min(DAY, (Date.parse(model.asOf) - d0) / 60000));
  } else app.target = DAY;
  // The finding under the circle once the hand lands: a finished day only (today's median is not final).
  setFinding(dayFinding());
  // The landing beat (a finished day): the tokens that traded in the hour after midnight, alone.
  app.beatLine = app.today ? '' : pastLine(model);
  // Today has no hour after midnight yet, and its reads lag the clock: no second counter.
  $('cLive').hidden = app.today;
}

// The film up to minute tMax in the current arrangement, exposed for the whole day in the sky (as the
// server does). The sorted sky keeps that exposure: the same light, rearranged.
function expose(tMax) {
  app.R.setSort(0);
  app.R.exposeAll(DAY);
  app.R.measure();
  app.R.setSort(app.sort);
  if (tMax < DAY || app.sort) app.R.exposeAll(tMax);
}

function loop(fn) {
  cancelAnimationFrame(app.raf);
  app.last = performance.now();
  const step = (now) => { app.raf = requestAnimationFrame(step); fn(now); };
  app.raf = requestAnimationFrame(step);
}
function stop() { cancelAnimationFrame(app.raf); app.raf = 0; }

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };

function setPhase(p) {
  app.phase = p;
  app.phaseAt = performance.now();
  document.documentElement.dataset.phase = p;
  setHand(app.t);
}

function develop() {
  stop();
  hideTip();
  app.hover = -1;
  app.focus = -1;
  app.dim = 1;
  if (app.sort !== 0) {
    // The develop is the sky; the sorted view is something to look at afterwards.
    app.sort = 0;
    setSortUnits(app.prep, 0);
    app.index = null;
    setSortButton(0);
  }
  app.R.setSort(0);
  setScale(0);
  app.R.highlight(-1);
  app.R.clearFilm();
  app.sweep.reset();
  app.t = 0;
  app.tau = 0;
  app.shown = { born: -1, live: -1 };
  // A replay after a landing: the hand (faded out as it landed) comes back.
  document.documentElement.style.setProperty('--hand', '1');
  // The day's finding again (not the sorted sky's line). A line that did not fit beside the controls
  // may fit while they are hidden: measured again when the beat or the finish sets it.
  setFinding(dayFinding(), false);
  // The finding waits for the landing beat, when there is one.
  document.documentElement.toggleAttribute('data-beat', !!app.beatLine);
  document.documentElement.style.setProperty('--beat', '0');
  setCountLabels(false);
  updateCounters(0);
  setHand(0);
  setPhase('open');
  loop(frame);
  loadNamesLater();
}

function loadNamesLater() { setTimeout(() => loadNames(), 600); }

function frame(now) {
  const dt = Math.min(0.05, (now - app.last) / 1000);
  app.last = now;
  const R = app.R;
  if (app.phase === 'open') {
    const k = (now - app.phaseAt) / 1000;
    const open = smooth((k - OPEN_BLACK) / OPEN_FADE);
    document.documentElement.style.setProperty('--open', open.toFixed(3));
    R.heads(app.sweep.list, 0, 0, { gain: 0, dpr: app.dpr });
    R.show({ open, heads: false });
    if (k >= OPEN_BLACK + OPEN_FADE) setPhase('develop');
    return;
  }
  if (app.phase === 'develop') {
    app.tau += dt;
    const t0 = app.t, t1 = Math.min(app.target, t0 + handSpeed(app.tau, app.target - t0) * dt);
    const n = app.sweep.advance(t0, t1);
    R.accumulate(app.sweep.list, n, t0, t1);
    R.heads(app.sweep.list, n, t1, { gain: 1, dpr: app.dpr });
    R.show({ open: 1 });
    app.t = t1;
    setHand(t1);
    updateCounters(t1);
    if (t1 >= app.target) setPhase(app.today ? 'live' : 'land');
    return;
  }
  if (app.phase === 'land') {
    const k = (now - app.phaseAt) / 1000;
    const g = 1 - smooth(k / LAND_SECONDS);
    const n = app.sweep.advance(app.t, app.t);
    R.heads(app.sweep.list, n, app.t, { gain: g, dpr: app.dpr });
    R.show({ open: 1 });
    document.documentElement.style.setProperty('--hand', g.toFixed(3));
    if (k >= LAND_SECONDS) { if (app.beatLine) startBeat(); else finish(); }
    return;
  }
  if (app.phase === 'beat') {
    // The landing beat: hold, dim every trail but the tokens that traded in the hour after midnight
    // while the line says how many, then the whole photograph again.
    const b = beatAt((now - app.phaseAt) / 1000);
    R.show({ open: 1, heads: false, only: b.only });
    document.documentElement.style.setProperty('--beat', b.only.toFixed(3));
    if (b.done) finish();
    return;
  }
  if (app.phase === 'live') {
    // Today: the hand stays at the latest read; heads breathe gently.
    const k = (now - app.phaseAt) / 1000;
    const g = 0.82 + 0.18 * Math.cos(k * 1.6);
    const n = app.sweep.advance(app.t, app.t);
    R.heads(app.sweep.list, n, app.t, { gain: g, dpr: app.dpr });
    R.show({ open: 1, dim: app.dim });
    if (k > 2) settleLive();
  }
}

// Today mode after the sweep: keep the heads still and stop redrawing every frame.
function settleLive() {
  stop();
  const n = app.sweep.advance(app.t, app.t);
  app.R.heads(app.sweep.list, n, app.t, { gain: 0.9, dpr: app.dpr });
  setPhase('still');
  redraw();
  setCountLabels(true);
}

function startBeat() {
  app.R.heads(app.sweep.list, 0, app.t, { gain: 0 });
  document.documentElement.style.setProperty('--hand', '0');
  const list = pastList(app.prep);
  if (!list.length) { finish(); return; }
  app.R.select(list);
  updateCounters(app.target, true);
  setCountLabels(true);
  setPhase('beat');
  // Measured with the controls of the beat: on a phone a line that does not fit stays hidden.
  setFinding(app.beatLine);
}

function finish() {
  stop();
  if (app.R.select) app.R.select(null);
  document.documentElement.removeAttribute('data-beat');
  document.documentElement.style.setProperty('--beat', '0');
  app.t = app.target;
  app.R.heads(app.sweep.list, 0, app.t, { gain: 0 });
  document.documentElement.style.setProperty('--hand', '0');
  document.documentElement.style.setProperty('--open', '1');
  setPhase('done');
  updateCounters(app.target, true);
  setCountLabels(true);
  // The day's finding, measured with the controls of a landed day.
  setFinding(dayFinding());
  redraw();
  loadNames();
}

/** Skip to the finished photograph. */
function skip() {
  stop();
  app.R.exposeAll(app.target);
  app.sweep.reset();
  app.sweep.advance(0, app.target);
  app.t = app.target;
  setHand(app.t);
  updateCounters(app.t);
  if (app.today) {
    document.documentElement.style.setProperty('--open', '1');
    setPhase('live');
    loop(frame);
  } else finish();
}

let redrawQueued = false;
function redraw() {
  if (redrawQueued) return;
  redrawQueued = true;
  requestAnimationFrame(() => {
    redrawQueued = false;
    if (app.phase === 'develop' || app.phase === 'open' || app.phase === 'land' || app.phase === 'beat' || app.phase === 'live' || app.sorting) return;
    app.R.show({ open: 1, dim: app.dim, heads: app.phase === 'still', echo: app.echo });
  });
}

// ---------------------------------------------------------------- sort the sky

/**
 * Move every trail from its place in the sky to its place by transactions (to = 1), or back (to = 0).
 * Each frame redraws the whole day at the trails' eased places, with the day's one exposure. When frames
 * run slow, the rest of the move is drawn into a half-resolution film, and the full one is drawn once at
 * the end and faded in.
 */
function sortSky(to) {
  if (app.sorting || !canRead() || to === app.sort) return;
  closeToken({ push: false });
  setHover(-1);
  const R = app.R, from = app.sort;
  const back = app.phase;
  app.sorting = { from, to, back, at: 0, full: 0, lo: R.kind !== 'webgl2', slow: 0, frames: 0, prev: 0 };
  setPhase('sorting');
  setSortButton(to);
  loop((now) => {
    const st = app.sorting;
    if (!st.at) st.at = now - (reduceMotion ? SORT_SECONDS * 1000 : 0);
    const k = (now - st.at) / 1000 / SORT_SECONDS;
    if (k < 1) {
      if (st.frames++ > 1 && now - st.prev > 34 && ++st.slow >= 3) st.lo = true;
      st.prev = now;
      const s = from + (to - from) * sortEase(k);
      R.setSort(s);
      if (st.lo) { R.exposeLo(app.target); R.show({ lo: 1, heads: false }); } else { R.exposeAll(app.target); R.show({ heads: false }); }
      setScale(s);
      return;
    }
    if (!st.full) {
      R.setSort(to);
      if (st.lo) R.exposeLo(app.target);
      R.exposeAll(app.target);
      setScale(to);
      st.full = now;
    }
    const f = st.lo ? (now - st.full) / 1000 / SORT_FADE : 1;
    R.show({ lo: 1 - smooth(f), heads: false });
    if (f >= 1) endSort();
  });
}

/** Land the sort where it was going (also when a resize or a new day interrupts it). */
function endSort() {
  const st = app.sorting;
  if (!st) return;
  stop();
  app.sorting = null;
  app.sort = st.to;
  setSortUnits(app.prep, st.to);
  app.index = null;
  app.R.setSort(st.to);
  setScale(st.to);
  setPhase(st.back);
  if (st.back === 'still') app.R.heads(app.sweep.list, app.sweep.count, app.t, { gain: 0.9, dpr: app.dpr });
  if (!st.full) app.R.exposeAll(app.target);
  // The sorted sky has its own line (a finished day): where the busiest tokens sit.
  setFinding(st.to === 1 ? sortLine(app.model) || dayFinding() : dayFinding());
  redraw();
}

function setSortButton(to) {
  const b = $('sort');
  b.textContent = to ? 'Back to the sky' : 'Sort the sky';
  b.setAttribute('aria-pressed', String(!!to));
}

function setScale(s) {
  document.documentElement.style.setProperty('--sort', s.toFixed(3));
}

// ---------------------------------------------------------------- counters

/**
 * While the hand moves: tokens born so far, and those yet to go quiet (born, with a trade still ahead).
 * Once it lands on a finished day, the second count is the tokens that traded in the hour after
 * midnight, with their share. Today shows only the births: it has no hour after midnight yet.
 */
function setCountLabels(final) {
  const live = $('lLive'), born = $('lBorn'), share = $('nShare');
  const st = (app.model && app.model.stats) || {};
  if (!final || app.today) {
    born.textContent = 'tokens born so far';
    live.textContent = 'yet to go quiet';
    share.textContent = '';
    return;
  }
  const partial = app.model.complete === false;
  born.textContent = 'tokens born';
  live.textContent = `${endWords(app.model).did} ${afterMidnight(st)}${partial ? ', of those read so far' : ''}`;
  const s = Number.isFinite(st.pastMidnight) ? pastShare(st) : '';
  share.textContent = s ? `· ${s}` : '';
}

/** The counters at minute t; final: the day's own numbers from stats once the hand has landed. */
function updateCounters(t, final = false) {
  const st = (app.model && app.model.stats) || {};
  const last = final && !app.today;
  const b = last && Number.isFinite(st.born) ? st.born : app.count.bornBy(t);
  const a = last && Number.isFinite(st.pastMidnight) ? st.pastMidnight : app.count.aliveAt(t);
  if (b !== app.shown.born) { $('nBorn').textContent = fmtInt(b); app.shown.born = b; }
  if (a !== app.shown.live) { $('nLive').textContent = fmtInt(a); app.shown.live = a; }
}

// ---------------------------------------------------------------- reading the photograph

function canRead() { return app.phase === 'done' || app.phase === 'still'; }

function pointAt(e) {
  const r = $('film').getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

function lookup(x, y) {
  if (!app.index) app.index = buildIndex(app.prep);
  return nearest(app.index, app.prep, app.geo, x, y, app.geo.phone ? 14 : 9);
}

let moveQueued = null;
function onMove(e) {
  if (!canRead() || app.focus >= 0) return;
  if (e.target.closest && e.target.closest('.top, .controls, .card, .counts, .tip')) { setHover(-1); return; }
  const first = moveQueued == null;
  moveQueued = pointAt(e);
  if (!first) return;
  requestAnimationFrame(() => {
    const [x, y] = moveQueued;
    moveQueued = null;
    setHover(lookup(x, y), x, y);
  });
}

function setHover(i, x, y) {
  if (i === app.hover) { if (i >= 0) placeTip(x, y); return; }
  app.hover = i;
  app.R.highlight(i);
  redraw();
  if (i < 0) { hideTip(); return; }
  showTip(i, x, y);
}

async function showTip(i, x, y) {
  const tip = $('tip');
  const f = tipFacts(app.model, app.prep, i);
  tip.replaceChildren();
  const sym = document.createElement('b');
  sym.textContent = app.names ? app.names.sym[i] || 'no ticker' : ' ';
  tip.append(sym);
  for (const line of f) { const s = document.createElement('span'); s.textContent = line; tip.append(s); }
  tip.hidden = false;
  placeTip(x, y);
  if (!app.names) { await loadNames(); if (app.hover === i && app.names) sym.textContent = app.names.sym[i] || 'no ticker'; }
}

function placeTip(x, y) {
  if (x == null) return;
  const tip = $('tip'), stage = $('stage');
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x + 16, top = y + 16;
  if (left + w > stage.clientWidth - 12) left = x - 16 - w;
  if (top + h > stage.clientHeight - 12) top = y - 16 - h;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, top)}px`;
}
function hideTip() { $('tip').hidden = true; }

async function onClick(e) {
  if (!canRead() || app.focus >= 0) return;
  if (e.target.closest && e.target.closest('.top, .controls, .card, .counts, .tip, a, button')) return;
  const [x, y] = pointAt(e);
  const i = lookup(x, y);
  if (i < 0) return;
  if (e.pointerType === 'touch' && app.hover !== i) { setHover(i, x, y); return; }
  await loadNames();
  if (!app.names) return;
  openToken(i, { push: true });
}

/** Light one token over the dimmed day and show its card. */
async function openToken(i, { push = false, token = null } = {}) {
  if (i < 0 || !app.prep) return;
  if (app.phase !== 'done' && app.phase !== 'still') skip();
  app.focus = i;
  app.hover = -1;
  hideTip();
  app.dim = S.TOKEN_VIEW.dim;
  app.R.highlight(i);
  redraw();
  await loadNames();
  const mint = app.names ? app.names.mint[i] : token && token.mint;
  if (push && mint) history.pushState({ mint }, '', `/t/${mint}`);
  let detail = token;
  if (!detail && mint) detail = await getJSON(`/api/token/${mint}`).catch(() => null);
  if (app.focus !== i) return;
  showCard($('card'), { model: app.model, prep: app.prep, names: app.names, i, detail, onClose: closeToken, shareUrl: mint ? `${location.origin}/t/${mint}` : null });
  clearCard(i);
  echoRing(i);
  document.title = `${detail?.sym || app.names?.sym[i] || 'Token'} · Long Exposure`;
}

const ECHO_SECONDS = 1.2;
let echoSeq = 0;
/** Once, as the card opens: a copy of token i's ring spreads out and fades, so the eye finds its head. */
function echoRing(i) {
  const id = ++echoSeq;
  app.echo = 1;
  if (reduceMotion) return;
  const t0 = performance.now();
  const step = (now) => {
    if (id !== echoSeq) return; // a newer card took over
    app.echo = app.focus === i ? Math.min(1, (now - t0) / (ECHO_SECONDS * 1000)) : 1;
    redraw();
    if (app.echo < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

const isNarrow = () => $('findings').clientWidth < 560;

/** From the list below the photograph: bring the photograph back into view, then light the token. */
function openFromBelow(i) {
  window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
  openToken(i, { push: true });
}

function closeToken({ push = true } = {}) {
  if (app.focus < 0) return;
  app.focus = -1;
  app.dim = 1;
  app.R.highlight(-1);
  hideCard($('card'));
  clearCard(-1);
  redraw();
  // Back to the page it was opened from: /today only from /today (a token's page or /d/<day> of a day
  // in progress goes back to its day).
  if (push && app.model) history.pushState({}, '', todayRoute(app) ? '/today' : `/d/${app.model.day}`);
  setTitle();
}

// ---------------------------------------------------------------- page text

function setTitle() {
  const m = app.model;
  if (!m) return;
  document.title = app.today ? 'Today so far · Long Exposure' : `${dateLong(m.day)} · Long Exposure`;
}

function setHeader() {
  const m = app.model;
  $('when').textContent = app.today
    ? `Solana · ${dateLong(m.day)} · 00:00–${hhmm(app.target)} UTC so far`
    : `Solana · ${dateLong(m.day)} · 00:00–24:00 UTC`;
  // What the picture is, in one line (the 5-second read). A day whose trade ends are not read yet
  // (today, and the day before until after 01:00 UTC) ends its lines at the newest transaction.
  const w = endWords(m);
  $('sub').textContent = app.today
    ? `Every token born on Solana today, one line each, from its first pool to its ${w.last} read so far.`
    : `Every token born on Solana on ${dateLong(m.day)}, one line each, from its first pool to its ${w.last}${w.trade || m.complete !== false ? '' : ' read so far'}.`;
  setTitle();
  const notes = [];
  if (m.mode === 'replay') notes.push('Recorded data');
  if (app.today) notes.push('Today so far. Trails extend as tokens are read.');
  const st = m.stats || {};
  if (Number.isFinite(st.read) && Number.isFinite(st.born) && st.read < st.born && !app.today) {
    notes.push(`Trails for ${fmtInt(st.read)} of ${fmtInt(st.born)} tokens so far; the rest are still being read.`);
  }
  notes.push(...gapLines(st, m.day));
  const note = $('note');
  note.textContent = notes.join(' · ');
  note.hidden = !notes.length;
  // The key on the stage (wide screens). Today has no hour after midnight yet.
  $('keyTop').textContent = app.today ? '' : `Lines that reach the top ${w.did} ${afterMidnight(st)}.`;
  // The key sits under the note: measure it again.
  if (app.geo) fitKey(app.geo);
}

function setDaysNav() {
  const list = app.days && app.days.days;
  const prev = $('prev'), next = $('next');
  prev.hidden = true; next.hidden = true;
  // A replay server has no live day: /today only leads back here. The server's mode decides (a live
  // server also serves recorded days); without the list of days, the day's own.
  const mode = app.days && app.days.mode;
  const replay = mode ? mode !== 'live' : !!app.model && app.model.mode === 'replay';
  $('todayLink').hidden = replay;
  $('todayNote').hidden = replay;
  if (!list || !app.model) return;
  const k = list.findIndex((d) => d.day === app.model.day);
  if (app.route.kind === 'today') {
    const older = list.find((d) => d.day < app.model.day);
    if (older) { prev.hidden = false; prev.href = `/d/${older.day}`; prev.textContent = `‹ ${dateShort(older.day)}`; }
  } else if (k >= 0) {
    const older = list[k + 1], newer = list[k - 1];
    if (older) { prev.hidden = false; prev.href = `/d/${older.day}`; prev.textContent = `‹ ${dateShort(older.day)}`; }
    if (newer) { next.hidden = false; next.href = `/d/${newer.day}`; next.textContent = `${dateShort(newer.day)} ›`; }
  }
  $('todayLink').classList.toggle('on', app.route.kind === 'today');
  renderArchive($('archiveList'), list, app.model.day);
}

// ---------------------------------------------------------------- today

function scheduleToday() {
  clearTimeout(app.timer);
  app.timer = setTimeout(refreshToday, TODAY_REFRESH_MS);
}

async function refreshToday() {
  try {
    // /today follows the clock; a day's own page (or a token's) stays on its day.
    const m = await getJSON(app.route.kind === 'today' ? '/api/today' : `/api/day/${app.model.day}`);
    // A new day, or this one is over: load the page again (a finished day lands with its finding).
    if (m.day !== app.model.day || !inProgress(m)) { location.reload(); return; }
    endSort();
    const focus = app.focus;
    setModel(m);
    app.names = null;
    app.namesP = null;
    expose(app.target);
    app.sweep.reset();
    app.sweep.advance(0, app.target);
    app.t = app.target;
    setHand(app.t);
    updateCounters(app.t);
    setHeader();
    setPostLink(m, todayRoute(app));
    renderFindings($('findings'), m, { onToken: openFromBelow });
    if (app.phase === 'still' || app.phase === 'done') {
      app.R.heads(app.sweep.list, app.sweep.count, app.t, { gain: 0.9, dpr: app.dpr });
      setCountLabels(true);
      if (focus >= 0) app.R.highlight(focus);
      redraw();
    }
  } catch { /* keep the last picture; try again later */ }
  scheduleToday();
}

// ---------------------------------------------------------------- start

function fail(text) {
  const note = $('note');
  note.textContent = text;
  note.hidden = false;
  document.documentElement.dataset.phase = 'failed';
}

// A way on from a page that is not in the record: a link to the newest day recorded, after the note.
function failLink(days) {
  const list = (days && days.days) || [];
  const pick = list.find((d) => d.complete) || list[0];
  if (!pick) return;
  const a = document.createElement('a');
  a.href = `/d/${pick.day}`;
  a.textContent = `Open ${dateLong(pick.day)}`;
  $('note').append(' ', a);
}

async function main() {
  app.route = parseRoute(location.pathname);
  document.documentElement.dataset.phase = 'loading';
  initFind($('find'), {
    onPick: async (match) => {
      if (app.model && match.day === app.model.day && Number.isInteger(match.index)) openToken(match.index, { push: true });
      else location.href = `/t/${match.mint}`;
    },
    // A match on the day on screen: its count is a floor when the day model says so.
    capped: (match) => (app.model && match.day === app.model.day && Number.isInteger(match.index) ? cappedOf(app.model, match.index) : null),
  });
  const daysP = getJSON('/api/days').catch(() => null);
  if (app.route.kind === 'none') {
    // A path the server does not know (its 404): the note and the way on, as for a missing day.
    fail('That page is not here.');
    app.days = await daysP;
    setDaysNav();
    failLink(app.days);
    return;
  }
  let model, token = null;
  try {
    if (app.route.kind === 'token') {
      token = await getJSON(`/api/token/${app.route.mint}`);
      model = await getJSON(`/api/day/${token.day}`);
    } else if (app.route.kind === 'today') {
      model = await getJSON('/api/today');
    } else if (app.route.kind === 'day') {
      model = await getJSON(`/api/day/${app.route.day}`);
    } else {
      const days = await daysP;
      const list = (days && days.days) || [];
      const pick = list.find((d) => d.complete) || list[0];
      if (!pick) { fail('No day has been recorded yet.'); return; }
      model = await getJSON(`/api/day/${pick.day}`);
    }
  } catch (e) {
    if (e.status === 404 && app.route.kind === 'today') fail('Nothing has been read today yet. Try again in a few minutes.');
    else fail(e.status === 404 ? 'That day or token is not in the record.' : 'The day could not be loaded. Try again in a minute.');
    // The nav as on any page: no Today link on a replay server.
    app.days = await daysP;
    setDaysNav();
    if (e.status === 404) failLink(app.days);
    return;
  }

  app.R = makeRenderer();
  setModel(model);
  layout();
  setHeader();
  // Measured again once the fonts are in: the key and the finding may wrap differently.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (app.geo) fitKey(app.geo); fitFinding(); });
  renderFindings($('findings'), model, { onToken: openFromBelow });
  app.narrow = isNarrow();
  app.days = await daysP;
  setDaysNav();
  initShare({
    app,
    getDay: () => app.model,
    getFocus: () => (app.focus >= 0 && app.names ? app.names.mint[app.focus] : null),
    loadNames,
  });

  // The first exposure measures the whole day, so the time-lapse develops at the final brightness.
  expose(DAY);
  app.R.clearFilm();

  const instant = app.route.kind === 'token' || reduceMotion || params.has('still');
  if (instant) {
    document.documentElement.style.setProperty('--open', '1');
    skip();
    if (token && Number.isInteger(token.index)) openToken(token.index, { token });
  } else develop();
  if (app.today) scheduleToday();

  wire();
}

function wire() {
  const stage = $('stage');
  stage.addEventListener('pointermove', onMove);
  stage.addEventListener('pointerleave', () => { if (app.focus < 0) setHover(-1); });
  stage.addEventListener('click', onClick);
  $('skip').addEventListener('click', skip);
  $('replay').addEventListener('click', () => { closeToken({ push: false }); develop(); });
  $('sort').addEventListener('click', () => sortSky(app.sort ? 0 : 1));
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (app.focus >= 0) closeToken(); else setHover(-1); }
  });
  addEventListener('popstate', () => {
    const r = parseRoute(location.pathname);
    if (r.kind === 'token' && app.names) {
      const i = app.names.mint.indexOf(r.mint);
      if (i >= 0) { openToken(i); return; }
    }
    if (r.kind === 'token' || r.kind === 'day' || r.kind === 'latest' || r.kind === 'today') {
      if (r.kind !== 'token' && app.focus >= 0) { closeToken({ push: false }); return; }
    }
    if (r.kind === 'token' || (r.kind === 'day' && r.day !== app.model.day)) location.reload();
  });
  let rt = 0;
  addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      endSort();
      const narrow = isNarrow();
      if (narrow !== app.narrow && app.model) { app.narrow = narrow; renderFindings($('findings'), app.model, { onToken: openFromBelow, names: app.names }); }
      const before = app.R.size.join('x');
      layout();
      if (app.R.size.join('x') === before) { redraw(); return; }
      // The film is device-sized: develop it again up to where the hand is.
      expose(app.phase === 'open' ? 0 : app.t);
      if (app.phase === 'open') app.R.clearFilm();
      if (app.focus >= 0) app.R.highlight(app.focus);
      else if (app.hover >= 0) app.R.highlight(app.hover);
      if (app.phase === 'still') app.R.heads(app.sweep.list, app.sweep.count, app.t, { gain: 0.9, dpr: app.dpr });
      redraw();
    }, 140);
  });
  document.addEventListener('visibilitychange', () => { app.last = performance.now(); });
}

// A small hook for headless checks: jump the develop to a fraction of the day and hold it there.
window.__lx = {
  get state() { return { phase: app.phase, t: app.t, renderer: app.R && app.R.kind, exposure: app.R && app.R.exposure, n: app.prep && app.prep.n, read: app.prep && app.prep.read }; },
  hold(f) {
    stop();
    const t = Math.max(0, Math.min(app.target, f * DAY));
    app.R.exposeAll(t);
    app.sweep.reset();
    const n = app.sweep.advance(Math.max(0, t - 0.5), t);
    app.t = t;
    document.documentElement.style.setProperty('--open', '1');
    document.documentElement.style.setProperty('--hand', '1');
    setPhase('develop');
    setCountLabels(false);
    setHand(t);
    updateCounters(t);
    app.R.heads(app.sweep.list, n, t, { gain: 1, dpr: app.dpr });
    app.R.show({ open: 1 });
    setPhase('held');
    return app.t;
  },
  skip,
  // Hold the landing beat k seconds in (as drawn while it plays).
  beat(k) {
    stop();
    if (!app.beatLine) return null;
    app.R.exposeAll(app.target);
    app.t = app.target;
    setHand(app.t);
    startBeat();
    stop();
    const b = beatAt(k);
    app.R.show({ open: 1, heads: false, only: b.only });
    document.documentElement.style.setProperty('--open', '1');
    document.documentElement.style.setProperty('--beat', b.only.toFixed(3));
    return b.only;
  },
  sort: (to) => sortSky(to ? 1 : 0),
  // Hold a frame of the sort at s (0..1), as drawn while it moves (lo: the slow-GPU frame).
  sortAt(s, lo = false) {
    stop();
    app.R.setSort(s);
    if (lo) app.R.exposeLo(app.target); else app.R.exposeAll(app.target);
    app.R.show({ lo: lo ? 1 : 0, heads: false });
    setScale(s);
    return s;
  },
  openToken: (i) => openToken(i, { push: true }),
  hover(i) { const g = app.geo; if (i < 0) return setHover(-1); const r = g.rIn + (g.rOut - g.rIn) * app.prep.unit[i]; const m = (app.prep.born[i] + app.prep.t1[i]) / 2; const a = (m / DAY) * Math.PI * 2; const x = g.cx + r * Math.sin(a), y = g.cy - r * Math.cos(a); setHover(lookup(x, y), x, y); return [x, y]; },
  head: (i) => headOf(i),
};

// ---------------------------------------------------------------- the about page

/** /about: a plain link to the latest finished day's full poster (2400 x 3000 PNG); Today on a live server only. */
async function about() {
  const a = $('posterPng');
  try {
    const days = (await getJSON('/api/days')) || {};
    // A replay server has no live day: /today would only lead back to the latest day.
    if ($('todayLink') && days.mode && days.mode !== 'live') $('todayLink').hidden = true;
    const list = days.days || [];
    const d = list.find((x) => x.complete) || list[0];
    if (!a || !d) return;
    a.href = `/img/${d.day}.png`;
    a.textContent = `The poster of ${dateLong(d.day)}, full size (PNG)`;
    a.parentElement.hidden = false;
  } catch { /* the address pattern is in the text */ }
}

if (document.documentElement.classList.contains('page-about')) about();
else main();
