// Render glyph atlases for the server images with headless Chrome, once. The server never needs Chrome.
// For every text style in public/style.js (font, weight, italic, size): each character of ATLAS_CHARS
// (plus the f-ligature clusters) is drawn into an alpha mask, at several subpixel phases for small sizes,
// with its advance width and kerning pairs measured by Chrome. Output: assets/atlas/<key>.png (8-bit grey,
// coverage) and assets/atlas/<key>.json (metrics).
// Usage: node scripts/make-atlas.mjs [chromePath]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATLAS_CHARS, FONTS, TEXT, atlasKey } from '../public/style.js';
import { encodePng } from '../src/render/png.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONT_DIR = path.join(ROOT, 'assets/fonts');
const OUT_DIR = path.join(ROOT, 'assets/atlas');
const CHROME = process.argv[2] || process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// Sequences drawn as one cluster (Chrome applies the font's ligatures to them).
const CLUSTERS = ['ffi', 'ffl', 'ff', 'fi', 'fl'];
const phasesFor = (size) => (size <= 48 ? 4 : 1);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withChrome(fn) {
  const port = 9300 + Math.floor(Math.random() * 500);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-atlas-'));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--force-device-scale-factor=1', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  try {
    let targets = [];
    for (let i = 0; i < 100 && !targets.length; i++) {
      try { targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'); } catch { /* not up yet */ }
      if (!targets.length) await sleep(100);
    }
    if (!targets.length) throw new Error('Chrome did not start');
    const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    };
    const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 1000));
      return r.result.result.value;
    };
    try { return await fn(evaluate); } finally { ws.close(); }
  } finally {
    chrome.kill();
    await sleep(300);
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

// Runs in the page: load the fonts, then draw and measure one atlas.
const PAGE = String.raw`
window.__loadFont = async (family, b64, descriptors) => {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const face = new FontFace(family, bin.buffer, descriptors);
  await face.load();
  document.fonts.add(face);
  return true;
};
window.__atlas = (spec) => {
  const { family, weight, italic, size, phases, chars, clusters } = spec;
  const font = (italic ? 'italic ' : '') + weight + ' ' + size + 'px "' + family + '"';
  const c = document.createElement('canvas');
  let x = c.getContext('2d');
  x.font = font;
  const items = [...chars, ...clusters].map((s) => {
    const m = x.measureText(s);
    return { s, adv: m.width, l: m.actualBoundingBoxLeft, r: m.actualBoundingBoxRight, a: m.actualBoundingBoxAscent, d: m.actualBoundingBoxDescent };
  });
  const fm = x.measureText('Hxgjp');
  const adv = Object.fromEntries(items.map((it) => [it.s, it.adv]));
  const kern = {};
  const skip = new Set(clusters.map((s) => s.slice(0, 2)));
  for (const a of chars) for (const b of chars) {
    if (skip.has(a + b)) continue;
    const k = x.measureText(a + b).width - adv[a] - adv[b];
    if (Math.abs(k) >= 0.15) kern[a + b] = Math.round(k * 100) / 100;
  }
  const pad = 2, W = 2048;
  const cells = [];
  let X = 0, Y = 0, rowH = 0;
  for (const it of items) for (let p = 0; p < phases; p++) {
    const w = Math.max(1, Math.ceil(it.l + it.r)) + 2 * pad + 1, h = Math.max(1, Math.ceil(it.a + it.d)) + 2 * pad;
    if (X + w > W) { X = 0; Y += rowH; rowH = 0; }
    cells.push({ it, p, x: X, y: Y, w, h });
    X += w;
    rowH = Math.max(rowH, h);
  }
  const H = Y + rowH;
  c.width = W;
  c.height = H;
  x = c.getContext('2d');
  x.font = font;
  x.fillStyle = '#fff';
  x.textBaseline = 'alphabetic';
  const glyphs = {};
  for (const cell of cells) {
    const { it, p } = cell;
    const ox = Math.ceil(it.l) + pad, oy = Math.ceil(it.a) + pad;
    x.fillText(it.s, cell.x + ox + p / phases, cell.y + oy);
    (glyphs[it.s] ||= { adv: Math.round(it.adv * 1000) / 1000, cells: [] }).cells.push([cell.x, cell.y, cell.w, cell.h, -ox, -oy]);
  }
  const rgba = x.getImageData(0, 0, W, H).data;
  const alpha = new Uint8Array(W * H);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
  let bin = '';
  for (let i = 0; i < alpha.length; i += 0x8000) bin += String.fromCharCode.apply(null, alpha.subarray(i, i + 0x8000));
  return {
    font, w: W, h: H, phases,
    ascent: fm.fontBoundingBoxAscent, descent: fm.fontBoundingBoxDescent,
    capHeight: x.measureText('H').actualBoundingBoxAscent, xHeight: x.measureText('x').actualBoundingBoxAscent,
    glyphs, kern, alpha: btoa(bin),
  };
};
true;
`;

const specs = new Map();
for (const style of Object.values(TEXT)) {
  const key = atlasKey(style);
  if (!specs.has(key)) specs.set(key, { key, font: style.font, weight: style.weight, italic: !!style.italic, size: style.size });
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const t0 = Date.now();
await withChrome(async (evaluate) => {
  await evaluate(PAGE);
  for (const [name, f] of Object.entries(FONTS)) {
    for (const variant of ['normal', 'italic']) {
      const b64 = fs.readFileSync(path.join(FONT_DIR, f[variant])).toString('base64');
      await evaluate(`window.__loadFont(${JSON.stringify(f.family)}, ${JSON.stringify(b64)}, ${JSON.stringify({ weight: f.weights, style: variant })})`);
    }
    console.log('loaded', name, f.family);
  }
  const keep = new Set();
  for (const spec of specs.values()) {
    const fam = FONTS[spec.font].family;
    const res = await evaluate(`window.__atlas(${JSON.stringify({ family: fam, weight: spec.weight, italic: spec.italic, size: spec.size, phases: phasesFor(spec.size), chars: [...ATLAS_CHARS], clusters: CLUSTERS })})`);
    const alpha = Buffer.from(res.alpha, 'base64');
    const png = encodePng({ w: res.w, h: res.h, data: alpha, channels: 1 }, { level: 9 });
    fs.writeFileSync(path.join(OUT_DIR, `${spec.key}.png`), png);
    const meta = {
      key: spec.key, family: fam, font: spec.font, weight: spec.weight, italic: spec.italic, size: spec.size,
      css: res.font, phases: res.phases, w: res.w, h: res.h,
      ascent: res.ascent, descent: res.descent, capHeight: res.capHeight, xHeight: res.xHeight,
      clusters: CLUSTERS, glyphs: res.glyphs, kern: res.kern,
      _source: 'scripts/make-atlas.mjs: drawn and measured by headless Chrome from assets/fonts (SIL OFL 1.1)',
    };
    fs.writeFileSync(path.join(OUT_DIR, `${spec.key}.json`), JSON.stringify(meta));
    keep.add(`${spec.key}.png`).add(`${spec.key}.json`);
    console.log(`${spec.key}: ${res.w}x${res.h}, ${Object.keys(res.kern).length} kerning pairs, ${(png.length / 1024).toFixed(0)} KB`);
  }
  for (const f of fs.readdirSync(OUT_DIR)) if (!keep.has(f)) fs.rmSync(path.join(OUT_DIR, f));
});
console.log(`atlases: ${specs.size} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
