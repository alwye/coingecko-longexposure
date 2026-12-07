// Text for the server images: glyph atlases made once by scripts/make-atlas.mjs (headless Chrome),
// laid out here with Chrome's advance widths, kerning pairs and f-ligature clusters, and blitted into
// the final 8-bit sRGB image. No font engine needed at run time.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atlasKey } from '../../public/style.js';
import { decodePng } from './png.js';

const ATLAS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/atlas');
const atlases = new Map();

/** The atlas of a text style: metrics plus its alpha mask. Throws when the style has no atlas. */
export function atlasFor(style) {
  const key = atlasKey(style);
  let a = atlases.get(key);
  if (a) return a;
  const file = path.join(ATLAS_DIR, `${key}.json`);
  if (!fs.existsSync(file)) throw new Error(`text: no atlas ${key} (run node scripts/make-atlas.mjs)`);
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  const img = decodePng(fs.readFileSync(path.join(ATLAS_DIR, `${key}.png`)));
  const clusters = [...meta.clusters].sort((x, y) => y.length - x.length);
  a = { ...meta, clusters, mask: img.data, maskW: img.w };
  atlases.set(key, a);
  return a;
}

const display = (text, style) => (style.caps ? String(text).toUpperCase() : String(text));

/** True when every character of the text has a glyph in the style's atlas. */
export function supports(text, style) {
  const a = atlasFor(style);
  for (const ch of display(text, style)) if (!a.glyphs[ch]) return false;
  return true;
}

/**
 * Glyph runs of a line: [{ s, x, g }] with x the pen position from the line start (tracking, kerning
 * and clusters applied), plus the total advance width. Characters without a glyph are skipped.
 */
export function shape(text, style) {
  const a = atlasFor(style);
  const str = display(text, style);
  const track = (style.tracking || 0) * style.size;
  const out = [];
  let x = 0, prev = null;
  const chars = [...str];
  for (let i = 0; i < chars.length;) {
    let s = chars[i], used = 1;
    for (const c of a.clusters) {
      if (chars.slice(i, i + c.length).join('') === c && a.glyphs[c]) { s = c; used = c.length; break; }
    }
    const g = a.glyphs[s];
    i += used;
    if (!g) continue;
    if (prev) {
      const k = a.kern[prev + s[0]];
      if (k) x += k;
      x += track;
    }
    out.push({ s, x, g });
    x += g.adv;
    prev = s[s.length - 1];
  }
  return { runs: out, width: x };
}

/** Advance width of one line in px. */
export function measure(text, style) {
  return shape(text, style).width;
}

/** Greedy word wrap to maxWidth; returns lines. */
export function wrap(text, style, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (!line || measure(next, style) <= maxWidth) line = next;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines;
}

/** Like wrap(), with the same number of lines but as even in width as possible (for headlines). */
export function balance(text, style, maxWidth) {
  const lines = wrap(text, style, maxWidth);
  if (lines.length < 2) return lines;
  let lo = 0, hi = maxWidth, best = lines;
  for (let k = 0; k < 20; k++) {
    const mid = (lo + hi) / 2;
    const l = wrap(text, style, mid);
    if (l.length <= lines.length && l.every((s) => measure(s, style) <= mid + 0.01)) { hi = mid; best = l; } else lo = mid;
  }
  return best;
}

/**
 * A positioned line of text. (x, y): anchor point and baseline; align 'left' | 'center' | 'right'
 * says where x sits on the line. Returns { text, style, x, y, w, left, right, top, bottom, align, ink }:
 * top and bottom are the font's line box; ink is the box the glyphs actually cover.
 */
export function textBox(text, style, x, y, align = 'left') {
  const a = atlasFor(style);
  const { runs, width: w } = shape(text, style);
  const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  const PAD = 2;
  const ink = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const r of runs) {
    const [, , cw, ch, dx, dy] = r.g.cells[0];
    if (cw <= 2 * PAD + 2 && ch <= 2 * PAD + 1) continue; // a space
    ink.left = Math.min(ink.left, left + r.x + dx + PAD);
    ink.right = Math.max(ink.right, left + r.x + dx + cw - PAD);
    ink.top = Math.min(ink.top, y + dy + PAD);
    ink.bottom = Math.max(ink.bottom, y + dy + ch - PAD);
  }
  if (ink.left === Infinity) Object.assign(ink, { left, right: left, top: y, bottom: y });
  return { text: String(text), style, x, y, w, left, right: left + w, top: y - a.ascent, bottom: y + a.descent, align, ink };
}

/** Line height of a style in px. */
export function lineHeight(style) {
  const a = atlasFor(style);
  return style.line ? style.line * style.size : a.ascent + a.descent;
}

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Blit a text box into an image { w, h, rgb } (8-bit sRGB, 3 channels), blending in sRGB. */
export function drawText(img, box) {
  const { style } = box;
  const a = atlasFor(style);
  const [cr, cg, cb] = hexRgb(style.hex || '#ffffff');
  const alpha = style.alpha ?? 1;
  const { runs } = shape(box.text, style);
  const by = Math.round(box.y);
  const P = a.phases;
  for (const run of runs) {
    const px = box.left + run.x;
    let ix = Math.floor(px), ph = Math.round((px - ix) * P);
    if (ph >= P) { ix += 1; ph = 0; }
    const cell = run.g.cells[Math.min(ph, run.g.cells.length - 1)];
    const [sx, sy, sw, sh, dx, dy] = cell;
    const x0 = ix + dx, y0 = by + dy;
    for (let j = 0; j < sh; j++) {
      const y = y0 + j;
      if (y < 0 || y >= img.h) continue;
      const mrow = (sy + j) * a.maskW + sx;
      const orow = y * img.w;
      for (let i = 0; i < sw; i++) {
        const x = x0 + i;
        if (x < 0 || x >= img.w) continue;
        const m = a.mask[mrow + i];
        if (!m) continue;
        const t = (m / 255) * alpha;
        const o = (orow + x) * 3;
        img.rgb[o] += Math.round((cr - img.rgb[o]) * t);
        img.rgb[o + 1] += Math.round((cg - img.rgb[o + 1]) * t);
        img.rgb[o + 2] += Math.round((cb - img.rgb[o + 2]) * t);
      }
    }
  }
}
