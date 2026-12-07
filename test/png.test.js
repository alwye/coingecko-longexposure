import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { decodePng, encodePng } from '../src/render/png.js';

function pattern(w, h, channels, seed = 1) {
  const data = Buffer.alloc(w * h * channels);
  let s = seed;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    // Smooth gradients plus noise, so every filter type gets used.
    data[i] = ((i % (w * channels)) * 3 + Math.floor(i / (w * channels)) * 5 + (s >>> 28)) & 255;
  }
  return data;
}

test('PNG round trip for grey, grey + alpha, RGB and RGBA, every filter', () => {
  for (const channels of [1, 2, 3, 4]) {
    for (const filter of ['adaptive', 0, 1, 2, 3, 4]) {
      const w = 37, h = 23, data = pattern(w, h, channels, channels * 7 + 1);
      const png = encodePng({ w, h, data, channels }, { filter });
      const back = decodePng(png);
      assert.equal(back.w, w);
      assert.equal(back.h, h);
      assert.equal(back.channels, channels);
      assert.ok(back.data.equals(data), `channels ${channels} filter ${filter}`);
    }
  }
});

test('PNG structure: signature, IHDR, CRCs, IEND', () => {
  const png = encodePng({ w: 4, h: 3, data: Buffer.alloc(36, 200), channels: 3 });
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  let off = 8;
  const kinds = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const kind = png.toString('latin1', off + 4, off + 8);
    const crc = png.readUInt32BE(off + 8 + len);
    assert.equal(crc, zlib.crc32(png.subarray(off + 4, off + 8 + len)) >>> 0, kind);
    kinds.push(kind);
    off += 12 + len;
  }
  assert.deepEqual(kinds, ['IHDR', 'IDAT', 'IEND']);
  assert.equal(png.readUInt32BE(16), 4);
  assert.equal(png.readUInt32BE(20), 3);
});

test('decodes the committed glyph atlases (written by the same encoder)', () => {
  const dir = new URL('../assets/atlas/', import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png'));
  assert.ok(files.length > 0);
  const img = decodePng(fs.readFileSync(new URL(files[0], dir)));
  assert.equal(img.channels, 1);
  assert.ok(img.data.some((v) => v === 255), 'glyph cores are fully covered');
});

test('rejects what it cannot read', () => {
  assert.throws(() => decodePng(Buffer.from('not a png at all')), /signature/);
  const png = encodePng({ w: 2, h: 2, data: Buffer.alloc(12), channels: 3 });
  const sixteen = Buffer.from(png);
  sixteen[24] = 16; // bit depth
  assert.throws(() => decodePng(sixteen), /bit depth/);
  assert.throws(() => encodePng({ w: 2, h: 2, data: Buffer.alloc(3), channels: 3 }), /too small/);
  assert.throws(() => encodePng({ w: 1, h: 1, data: Buffer.alloc(5), channels: 5 }), /unsupported/);
});
