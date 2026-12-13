// Share: the post link, the poster, and the time-lapse as a video file (1080 x 1350) with the date,
// the numbers and the attribution drawn into every frame.
import * as S from './style.js';
import { createGL, Sweep, counters, handSpeed, DAY, beatAt, pastList } from './gl.js';
import { create2D } from './canvas2d.js';
import { fmtInt, dateLong, hhmm, afterMidnight, findingLine, shareFinding, pastLine, pastShare, dayOver, endWords, ATTRIBUTION, SOLANA_CREDIT, withCredit } from './findings.js';

// ---------------------------------------------------------------- routes and links (pure)

/**
 * The page a path shows: 'latest' (the newest finished day) only at / and /index.html, as the server
 * serves them; any other path the server answers with this page (its 404) is 'none'.
 */
export function parseRoute(path) {
  let m;
  if (path === '/' || path === '/index.html') return { kind: 'latest' };
  if (path === '/today' || path === '/today/') return { kind: 'today' };
  if ((m = path.match(/^\/d\/(\d{4}-\d\d-\d\d)\/?$/))) return { kind: 'day', day: m[1] };
  if ((m = path.match(/^\/t\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/))) return { kind: 'token', mint: m[1] };
  return { kind: 'none' };
}

/** A day still in progress: not finished, and its 24 hours have not passed (births are not final). */
export const inProgress = (model) => !!model && model.complete === false && !dayOver(model);

/**
 * The X post for a day, with its finding and the credit: "40,764 tokens were born on Solana on 6 December
 * 2026. Half went quiet within 2.7 minutes. Powered by Coingecko API (https://www.coingecko.com/en/api/)
 * · transactions read on Solana." A day in progress (today, wherever it is opened) says how many so far;
 * its median is not final, so it is left out. A post with only the count of births credits Coingecko
 * only. The credit's link goes when the post would not fit X's 280 (withCredit).
 */
export function dayPostText(model, today = false) {
  const st = model.stats || {};
  const n = fmtInt(Number.isFinite(st.born) ? st.born : model.n);
  if (today || inProgress(model)) return withCredit(`So far, ${n} tokens were born on Solana on ${dateLong(model.day)}.`);
  // On a day whose lines end at the newest transaction, the finding says so (shareFinding).
  const finding = model.complete === false ? '' : shareFinding(model);
  return withCredit(`${n} tokens were born on Solana on ${dateLong(model.day)}.${finding ? ` ${finding}` : ''}`, !!finding);
}

/** The X post link for a day; today: the link is /today. */
export function dayPost(origin, model, today = false) {
  const url = today ? `${origin}/today` : `${origin}/d/${model.day}`;
  return `https://x.com/intent/post?text=${encodeURIComponent(dayPostText(model, today))}&url=${encodeURIComponent(url)}`;
}

// ---------------------------------------------------------------- the poster as a JPEG

export const POSTER_JPEG = Object.freeze({ quality: 0.9, maxBytes: 5e6, steps: [0.85, 0.8, 0.72] });

/**
 * The JPEG qualities to try, best first, until a file is under maxBytes (X takes photos up to 5 MB).
 * Pure, for tests: encode(quality) -> size in bytes (or a Promise of it).
 */
export async function pickJpegQuality(encode, { quality = POSTER_JPEG.quality, maxBytes = POSTER_JPEG.maxBytes, steps = POSTER_JPEG.steps } = {}) {
  let last = null;
  for (const q of [quality, ...steps.filter((s) => s < quality)]) {
    last = { quality: q, size: await encode(q) };
    if (last.size <= maxBytes) return last;
  }
  return last;
}

/** The day's poster PNG (2400 x 3000, from the server) re-encoded in the browser as a JPEG Blob. */
export async function posterJpeg(pngUrl, opts = {}) {
  const r = await fetch(pngUrl);
  if (!r.ok) throw new Error(`poster: ${r.status}`);
  const png = await r.blob();
  let img;
  if (typeof createImageBitmap === 'function') img = await createImageBitmap(png);
  else {
    img = new Image();
    img.src = URL.createObjectURL(png);
    await img.decode();
  }
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d', { alpha: false }).drawImage(img, 0, 0);
  if (img.close) img.close(); else URL.revokeObjectURL(img.src);
  const blobs = new Map();
  const encode = (q) => new Promise((res, rej) => c.toBlob((b) => { if (!b) { rej(new Error('poster: no JPEG')); return; } blobs.set(q, b); res(b.size); }, 'image/jpeg', q));
  const pick = await pickJpegQuality(encode, opts);
  c.width = c.height = 1; // let the browser drop the 29 MB of pixels now
  return blobs.get(pick.quality);
}

function saveUrl(href, name) {
  const a = document.createElement('a');
  a.href = href; a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  saveUrl(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** MP4 when the browser records it, else WebM; null when it cannot record. */
export function pickMime(MR = globalThis.MediaRecorder) {
  if (!MR || typeof MR.isTypeSupported !== 'function') return null;
  if (MR.isTypeSupported('video/mp4')) {
    for (const m of ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1', 'video/mp4']) if (MR.isTypeSupported(m)) return m;
  }
  for (const m of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) if (MR.isTypeSupported(m)) return m;
  return null;
}

// ---------------------------------------------------------------- the video

export const VIDEO = Object.freeze({ W: 1080, H: 1350, cx: 540, cy: 640, rOut: 436, dpr: 1.5, fps: 30, bits: 14e6 });
const OPEN = [0.5, 0.8], LAND = 1.4, HOLD = 3.2;
const SANS = '"Hanken Grotesk", system-ui, sans-serif', SERIF = 'Newsreader, Georgia, serif';
const INK = 'rgba(241,239,232,', SOFT = 'rgba(232,236,250,';

function tracked(ctx, text, x, y, em, align = 'left') {
  // Canvas letterSpacing where supported; else draw as is.
  if ('letterSpacing' in ctx) {
    ctx.letterSpacing = `${em}em`;
    const w = ctx.measureText(text).width;
    const sx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    ctx.textAlign = 'left';
    ctx.fillText(text, sx, y);
    ctx.letterSpacing = '0px';
  } else {
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
  }
}

function drawFrame(ctx, src, st) {
  const { W, H, cx, cy, rOut } = VIDEO;
  ctx.globalAlpha = 1;
  ctx.drawImage(src, 0, 0, W, H);
  const o = st.open;
  // Header.
  ctx.fillStyle = `${SOFT}${0.8 * o})`;
  ctx.font = `600 23px ${SANS}`;
  tracked(ctx, 'LONG EXPOSURE', W / 2, 78, 0.32, 'center');
  ctx.fillStyle = `${SOFT}${0.56 * o})`;
  ctx.font = `500 17px ${SANS}`;
  tracked(ctx, st.when.toUpperCase(), W / 2, 112, 0.2, 'center');
  // Dial: four hours, and the hand with its time.
  ctx.font = `500 16px ${SANS}`;
  for (const h of [0, 6, 12, 18]) {
    const a = (h / 24) * Math.PI * 2, r = rOut + 30;
    let d = Math.abs(st.t - h * 60); d = Math.min(d, DAY - d);
    const near = st.hand > 0 && d < 70 ? 0.15 : 1;
    ctx.fillStyle = `${SOFT}${0.42 * o * near})`;
    ctx.textBaseline = 'middle';
    tracked(ctx, `${String(h).padStart(2, '0')}:00`, cx + r * Math.sin(a), cy - r * Math.cos(a), 0.12, 'center');
  }
  if (st.hand > 0) {
    const a = (st.t / DAY) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
    const g = ctx.createLinearGradient(cx, cy, cx + (rOut + 18) * s, cy - (rOut + 18) * c);
    g.addColorStop(0, `${SOFT}0)`);
    g.addColorStop(0.85, `${SOFT}${0.16 * st.hand})`);
    g.addColorStop(1, `${SOFT}${0.5 * st.hand})`);
    ctx.strokeStyle = g;
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + (rOut + 18) * s, cy - (rOut + 18) * c); ctx.stroke();
    ctx.font = `500 17px ${SANS}`;
    const label = `${hhmm(st.t)} UTC`;
    const w = ctx.measureText(label).width + 17 * 0.12 * label.length, h = 17;
    const r = rOut + 32;
    const x = cx + r * s + ((s - 1) / 2) * w, y = cy - r * c + ((-c - 1) / 2) * h + h / 2;
    ctx.fillStyle = `${INK}${0.85 * st.hand})`;
    tracked(ctx, label, x, y, 0.12, 'left');
  }
  ctx.textBaseline = 'alphabetic';
  // Counters: tokens born on the left; on the right, those yet to go quiet (a finished day only).
  const L = videoLabels(st);
  ctx.fillStyle = `${INK}${o})`;
  ctx.font = `300 70px ${SERIF}`;
  ctx.textAlign = 'left';
  ctx.fillText(fmtInt(st.born), 96, 1196);
  let shareW = 0;
  if (st.showLive && st.final && st.share) {
    ctx.font = `300 34px ${SERIF}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = `${SOFT}${0.6 * o * st.fin})`;
    const share = `· ${st.share}`;
    shareW = ctx.measureText(share).width + 12;
    ctx.fillText(share, W - 96, 1196);
  }
  if (st.showLive) {
    ctx.fillStyle = `${INK}${o})`;
    ctx.font = `300 70px ${SERIF}`;
    ctx.textAlign = 'right';
    ctx.fillText(fmtInt(st.live), W - 96 - shareW, 1196);
  }
  ctx.fillStyle = `${SOFT}${0.62 * o})`;
  ctx.font = `600 15px ${SANS}`;
  tracked(ctx, L.born, 96, 1232, 0.22, 'left');
  if (st.showLive) tracked(ctx, L.live, W - 96, 1232, st.final ? 0.16 : 0.22, 'right');
  // The landing beat's line, while every other trail is dimmed.
  if (st.beatLine && st.beat > 0) {
    ctx.fillStyle = `${INK}${0.86 * st.beat})`;
    ctx.font = `italic 400 30px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.fillText(st.beatLine, W / 2, 1288);
  }
  // The finding, once the day is done.
  if (st.finding && st.fin > 0) {
    ctx.fillStyle = `${INK}${0.86 * st.fin})`;
    ctx.font = `italic 400 30px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.fillText(st.finding, W / 2, 1288);
  }
  ctx.fillStyle = `${SOFT}${0.5 * o})`;
  ctx.font = `500 15px ${SANS}`;
  tracked(ctx, `${ATTRIBUTION.text}  ·  ${SOLANA_CREDIT}`, W / 2, 1326, 0.08, 'center');
}

/**
 * The counters' labels in the video (as on the page): while the hand moves, and once it has landed
 * (st.did: endWords; a day whose trade ends are not read yet "had a transaction").
 */
export function videoLabels(st) {
  if (st.today) return { born: 'TOKENS BORN SO FAR', live: '' };
  if (!st.final) return { born: 'TOKENS BORN SO FAR', live: 'YET TO GO QUIET' };
  return { born: 'TOKENS BORN', live: `${st.did || 'traded'} ${st.after || 'after midnight'}`.toUpperCase() };
}

/**
 * The video's first frame state for a model. today: the day so far, which stops at `target` (minutes)
 * with the page's header, and has no after-midnight count or finding.
 */
export function videoState(model, { today = false, target = DAY } = {}) {
  const st = model.stats || {};
  const date = dateLong(model.day);
  return {
    when: today ? `Solana · ${date} · 00:00–${hhmm(target)} UTC so far` : `Solana · ${date} · 00:00–24:00 UTC`,
    today, target: today ? Math.max(1, Math.min(DAY, target)) : DAY,
    t: 0, open: 0, hand: 0, born: 0, live: 0, final: false, fin: 0, beat: 0,
    showLive: !today,
    after: afterMidnight(st),
    did: endWords(model).did,
    share: today ? '' : pastShare(st),
    finalLive: Number.isFinite(st.pastMidnight) ? st.pastMidnight : null,
    // As under the page's circle and in the post: no median until the day is finished (before its
    // trade ends are read, its lines end at the newest transaction and the median is far longer).
    finding: today || model.complete === false ? '' : findingLine(model),
    // The landing beat (a finished day): its line while only the tokens past midnight stay lit.
    beatLine: today ? '' : pastLine(model),
  };
}

/**
 * Develop the day again off screen and record it. onFrame(canvas, progress, phase) shows a preview
 * (phase: 'open', 'develop', 'land', 'beat' or 'hold'); onFinish() once the last frame is drawn,
 * while the file is being finished. today and target (minutes): a day in progress stops where the
 * page's hand stops. Returns { blob, ext } or null when cancelled.
 */
export async function recordTimelapse(model, prep, { onFrame, onFinish, signal, today = false, target = DAY } = {}) {
  const mime = pickMime();
  if (!mime) throw new Error('This browser cannot record video.');
  const { W, H } = VIDEO;
  let glCanvas = document.createElement('canvas');
  let R = createGL(glCanvas, { preserve: true });
  if (!R) { glCanvas = document.createElement('canvas'); R = create2D(glCanvas); }
  R.setPage(S.hexToLinear('#060910'));
  R.resize(W, H, VIDEO.dpr);
  R.setGeometry({ cx: VIDEO.cx, cy: VIDEO.cy, rOut: VIDEO.rOut });
  // No fade to the page colour in the video (anything from 1 up means none).
  R.setFade(1.1);
  R.setDay(prep);
  R.exposeAll(DAY);
  R.measure();
  R.clearFilm();
  const sweep = new Sweep(prep), count = counters(prep);
  const comp = document.createElement('canvas');
  comp.width = W; comp.height = H;
  const ctx = comp.getContext('2d', { alpha: false });
  try { await Promise.all([document.fonts.load(`300 70px Newsreader`), document.fonts.load(`italic 400 30px Newsreader`), document.fonts.load(`600 15px "Hanken Grotesk"`)]); } catch { /* fallback fonts */ }

  const state = videoState(model, { today, target });
  const END = state.target;

  const stream = comp.captureStream(VIDEO.fps);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: VIDEO.bits });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((res) => { rec.onstop = res; });

  let phase = 'open', at = performance.now(), last = at, tau = 0, cancelled = false;
  const smooth = (x) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
  drawFrame(ctx, glCanvas, state);
  rec.start(500);
  await new Promise((resolve) => {
    const step = (now) => {
      if (signal && signal.aborted) { cancelled = true; resolve(); return; }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const k = (now - at) / 1000;
      if (phase === 'open') {
        state.open = smooth((k - OPEN[0]) / OPEN[1]);
        state.hand = state.open;
        R.heads(sweep.list, 0, 0, { gain: 0 });
        R.show({ open: state.open, heads: false, grain: 1.2 });
        if (k >= OPEN[0] + OPEN[1]) { phase = 'develop'; at = now; }
      } else if (phase === 'develop') {
        tau += dt;
        const t0 = state.t, t1 = Math.min(END, t0 + handSpeed(tau, END - t0) * dt);
        const n = sweep.advance(t0, t1);
        R.accumulate(sweep.list, n, t0, t1);
        R.heads(sweep.list, n, t1, { gain: 1, dpr: VIDEO.dpr });
        R.show({ open: 1, grain: 1.2 });
        state.t = t1;
        state.born = count.bornBy(t1);
        state.live = count.aliveAt(t1);
        if (t1 >= END) { phase = 'land'; at = now; }
      } else if (phase === 'land') {
        // A finished day: the heads go out with the hand. Today: the hand stays at the latest read.
        const g = 1 - smooth(k / LAND);
        const n = sweep.advance(END, END);
        R.heads(sweep.list, n, END, { gain: today ? 0.9 : g, dpr: VIDEO.dpr });
        R.show({ open: 1, grain: 1.2 });
        if (!today) state.hand = g;
        if (k >= LAND) {
          phase = 'hold'; at = now; state.final = true;
          if (state.finalLive !== null) state.live = state.finalLive;
          if (!today) { R.heads(sweep.list, 0, END, { gain: 0 }); R.show({ open: 1, heads: false, grain: 1.2 }); }
          // A finished day: the beat on the tokens that traded in the hour after midnight first.
          const past = !today && state.beatLine && R.select ? pastList(prep) : null;
          if (past && past.length) { R.select(past); phase = 'beat'; }
        }
      } else if (phase === 'beat') {
        const b = beatAt(k);
        state.beat = b.only;
        R.show({ open: 1, heads: false, grain: 1.2, only: b.only });
        if (b.done) { phase = 'hold'; at = now; state.beat = 0; R.select(null); R.show({ open: 1, heads: false, grain: 1.2 }); }
      } else {
        state.fin = smooth(k / 0.8);
        if (k >= HOLD) { resolve(); return; }
      }
      drawFrame(ctx, glCanvas, state);
      if (onFrame) onFrame(comp, phase === 'develop' ? state.t / END : phase === 'open' ? 0 : 1, phase);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  if (!cancelled && onFinish) onFinish();
  rec.stop();
  await stopped;
  stream.getTracks().forEach((t) => t.stop());
  R.dispose();
  if (cancelled) return null;
  const type = mime.split(';')[0];
  return { blob: new Blob(chunks, { type }), ext: type === 'video/mp4' ? 'mp4' : 'webm' };
}

// ---------------------------------------------------------------- the page's share controls

/**
 * Point the post link at the day on screen (today is rebuilt every two minutes, so call it again then).
 * today: the page is /today, and the link is too.
 */
export function setPostLink(model, today) {
  const a = document.getElementById('postX');
  if (a && model) a.href = dayPost(location.origin, model, today);
}

/** The page shows today at /today (a day in progress opened at /d/<day> links to that day). */
export const todayRoute = (app) => !!app && !!app.today && !!app.route && app.route.kind === 'today';

/** The recording panel's status line for a frame: progress of the develop, then the ending. */
export function recStatus(progress, phase) {
  if (phase === 'open' || phase === 'develop') return `Recording the time-lapse: ${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%`;
  return 'Recording the ending';
}

export function initShare({ app, getDay }) {
  const $ = (id) => document.getElementById(id);
  const model = getDay();
  if (!model) return;
  setPostLink(model, todayRoute(app));

  // Download poster: the server's PNG made into a JPEG here (a third of the size, under X's 5 MB).
  // The link itself points at the PNG, for a browser that cannot make the JPEG.
  const poster = $('poster');
  poster.href = `/img/${model.day}.png`;
  poster.setAttribute('download', `long-exposure-${model.day}.png`);
  let making = false;
  poster.addEventListener('click', async (e) => {
    if (typeof HTMLCanvasElement === 'undefined' || !HTMLCanvasElement.prototype.toBlob) return;
    e.preventDefault();
    if (making) return;
    making = true;
    const day = getDay().day, label = poster.textContent;
    poster.textContent = 'Making the poster';
    poster.setAttribute('aria-busy', 'true');
    try {
      saveBlob(await posterJpeg(`/img/${day}.png`), `long-exposure-${day}.jpg`);
    } catch {
      saveUrl(`/img/${day}.png`, `long-exposure-${day}.png`);
    } finally {
      poster.textContent = label;
      poster.removeAttribute('aria-busy');
      making = false;
    }
  });

  const btn = $('record'), panel = $('recording');
  if (!pickMime() || typeof HTMLCanvasElement.prototype.captureStream !== 'function') { btn.hidden = true; return; }
  let ctl = null;
  btn.addEventListener('click', async () => {
    if (ctl) return;
    ctl = new AbortController();
    const preview = $('recPreview'), pctx = preview.getContext('2d');
    const status = $('recStatus'), cancel = $('recCancel'), save = $('recSave');
    panel.hidden = false;
    cancel.hidden = false;
    // The last file's link goes until this one is saved.
    save.hidden = true;
    if (save.href.startsWith('blob:')) { URL.revokeObjectURL(save.href); save.removeAttribute('href'); }
    status.textContent = 'Recording the time-lapse. Keep this tab open.';
    cancel.onclick = () => ctl && ctl.abort();
    try {
      const out = await recordTimelapse(getDay(), app.prep, {
        today: app.today,
        target: app.target,
        signal: ctl.signal,
        onFrame(c, p, phase) {
          pctx.drawImage(c, 0, 0, preview.width, preview.height);
          status.textContent = recStatus(p, phase);
        },
        onFinish() { status.textContent = 'Finishing the file'; },
      });
      if (out) {
        save.href = URL.createObjectURL(out.blob);
        save.download = `long-exposure-${getDay().day}.${out.ext}`;
        save.hidden = false;
        save.click();
        status.textContent = `Saved as ${save.download}.`;
        // Nothing left to cancel: Download again and Close remain.
        cancel.hidden = true;
      } else {
        panel.hidden = true;
      }
    } catch (e) {
      status.textContent = String(e.message || 'Recording failed.');
      cancel.hidden = true;
    } finally {
      ctl = null;
    }
  });
  $('recClose').addEventListener('click', () => { if (ctl) ctl.abort(); panel.hidden = true; });
}
