import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATLAS_CHARS, TEXT } from '../public/style.js';
import { atlasFor, balance, drawText, lineHeight, measure, shape, supports, textBox, wrap } from '../src/render/text.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('every text style has an atlas holding every atlas character', () => {
  for (const [name, style] of Object.entries(TEXT)) {
    const a = atlasFor(style);
    assert.equal(a.size, style.size, name);
    for (const ch of ATLAS_CHARS) assert.ok(a.glyphs[ch], `${name} lacks ${JSON.stringify(ch)}`);
    assert.ok(a.ascent > 0 && a.descent > 0 && a.capHeight > 0, name);
    for (const g of Object.values(a.glyphs)) {
      assert.equal(g.cells.length, a.phases, name);
      for (const [x, y, w, h] of g.cells) assert.ok(x >= 0 && y >= 0 && x + w <= a.w && y + h <= a.h, `${name} cell out of the atlas`);
    }
  }
});

test('widths: advances, tracking, kerning and ligature clusters', () => {
  const s = TEXT.posterLede;
  const a = atlasFor(s);
  assert.equal(measure('', s), 0);
  near(measure('H', s), a.glyphs.H.adv);
  const track = s.tracking * s.size;
  near(measure('HH', s), 2 * a.glyphs.H.adv + track + (a.kern.HH || 0));
  assert.ok(measure('AV', s) < a.glyphs.A.adv + a.glyphs.V.adv + track, 'A and V kern together');
  assert.deepEqual(shape('office', s).runs.map((r) => r.s), ['o', 'ffi', 'c', 'e']);
  // Upper-casing styles measure the upper-cased text.
  const caps = TEXT.posterHead;
  near(measure('long', caps), measure('LONG', caps));
  // Characters without a glyph are skipped, not drawn as boxes.
  near(measure('a一b', s), measure('ab', s));
});

test('alignment: left, centre and right anchor the same line', () => {
  const s = TEXT.sideCredit;
  const l = textBox('Powered by Coingecko API', s, 500, 100, 'left');
  const c = textBox('Powered by Coingecko API', s, 500, 100, 'center');
  const r = textBox('Powered by Coingecko API', s, 500, 100, 'right');
  near(l.left, 500);
  near(c.left + c.w / 2, 500);
  near(r.right, 500);
  near(l.w, measure('Powered by Coingecko API', s));
  assert.ok(l.top < 100 && l.bottom > 100);
});

test('wrap and balance keep every line within the width', () => {
  const s = TEXT.posterHow;
  const text = 'One line per token, from its first pool to its last transaction. One turn is 24 hours, clockwise from the top.';
  for (const width of [300, 600, 900]) {
    const lines = wrap(text, s, width);
    assert.equal(lines.join(' '), text);
    for (const l of lines) assert.ok(measure(l, s) <= width, `${l} wider than ${width}`);
    const even = balance(text, s, width);
    assert.equal(even.length, lines.length);
    assert.equal(even.join(' '), text);
    for (const l of even) assert.ok(measure(l, s) <= width);
    const spread = (ls) => Math.max(...ls.map((x) => measure(x, s))) - Math.min(...ls.map((x) => measure(x, s)));
    if (lines.length === 2) assert.ok(spread(even) <= spread(lines) + 1e-6);
  }
  near(lineHeight(s), s.line * s.size);
});

test('supports: ASCII and the extra marks yes, other scripts no', () => {
  assert.ok(supports('Blip', TEXT.posterLabel));
  assert.ok(supports('00:00–24:00 · UTC', TEXT.posterHeadSoft));
  assert.ok(!supports('クマ', TEXT.posterLabel));
  assert.ok(!supports('bоb', TEXT.posterLabel));
});

test('drawText blends only inside its box and is deterministic', () => {
  const w = 400, h = 120;
  const mk = () => ({ w, h, rgb: Buffer.alloc(w * h * 3, 10) });
  const box = textBox('Powered by Coingecko API', TEXT.sideCredit, 20, 70);
  const a = mk(), b = mk();
  drawText(a, box);
  drawText(b, box);
  assert.ok(a.rgb.equals(b.rgb));
  let changed = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3;
    if (a.rgb[o] !== 10) {
      changed++;
      assert.ok(x >= Math.floor(box.left) - 2 && x <= Math.ceil(box.right) + 2, `x ${x} outside the box`);
      assert.ok(y >= Math.floor(box.top) - 2 && y <= Math.ceil(box.bottom) + 2, `y ${y} outside the box`);
    }
  }
  assert.ok(changed > 200);
});
