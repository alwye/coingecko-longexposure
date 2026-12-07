// PNG encode and decode with node:zlib. No dependencies.
// encodePng({ w, h, data, channels }) -> Buffer; channels 1 (grey), 2 (grey + alpha), 3 (RGB) or 4 (RGBA), 8 bits each.
// decodePng(buffer) -> { w, h, channels, data } for 8-bit, non-interlaced images (all five row filters).
import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const COLOR_TYPE = { 1: 0, 2: 4, 3: 2, 4: 6 };
const CHANNELS = { 0: 1, 4: 2, 2: 3, 6: 4 };

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
  return out;
}

// Row filters: 0 none, 1 sub, 2 up, 3 average, 4 paeth.
function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function filterRow(type, cur, prev, bpp, out, o) {
  const n = cur.length;
  out[o] = type;
  o++;
  let cost = 0;
  for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    let v = cur[i];
    if (type === 1) v -= a;
    else if (type === 2) v -= b;
    else if (type === 3) v -= (a + b) >> 1;
    else if (type === 4) v -= paeth(a, b, c);
    v &= 255;
    out[o + i] = v;
    cost += v < 128 ? v : 256 - v;
  }
  return cost;
}

/**
 * Encode 8-bit pixels as PNG.
 * filter: 'adaptive' (smallest sum of absolute differences per row, as libpng does), or a fixed type 0-4.
 */
export function encodePng({ w, h, data, channels = 3 }, { level = 6, filter = 'adaptive' } = {}) {
  if (!COLOR_TYPE[channels] && COLOR_TYPE[channels] !== 0) throw new Error(`png: unsupported channel count ${channels}`);
  const stride = w * channels;
  if (data.length < stride * h) throw new Error('png: pixel buffer too small');
  const raw = Buffer.alloc((stride + 1) * h);
  const tmp = filter === 'adaptive' ? Buffer.alloc(stride + 1) : null;
  const best = filter === 'adaptive' ? Buffer.alloc(stride + 1) : null;
  for (let y = 0; y < h; y++) {
    const cur = data.subarray(y * stride, (y + 1) * stride);
    const prev = y ? data.subarray((y - 1) * stride, y * stride) : null;
    const o = y * (stride + 1);
    if (filter === 'adaptive') {
      let bestCost = Infinity;
      for (let t = 0; t <= 4; t++) {
        const cost = filterRow(t, cur, prev, channels, tmp, 0);
        if (cost < bestCost) { bestCost = cost; tmp.copy(best); }
      }
      best.copy(raw, o);
    } else {
      filterRow(filter, cur, prev, channels, raw, o);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = COLOR_TYPE[channels];
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Decode an 8-bit, non-interlaced PNG (grey, grey + alpha, RGB or RGBA). */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('png: bad signature');
  let off = 8, w = 0, h = 0, depth = 0, type = -1, interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const kind = buf.toString('latin1', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (body.length !== len) throw new Error('png: truncated chunk');
    if (kind === 'IHDR') {
      w = body.readUInt32BE(0); h = body.readUInt32BE(4);
      depth = body[8]; type = body[9]; interlace = body[12];
    } else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8) throw new Error(`png: bit depth ${depth} not supported`);
  if (interlace) throw new Error('png: interlaced images not supported');
  const channels = CHANNELS[type];
  if (!channels) throw new Error(`png: colour type ${type} not supported`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  if (raw.length < (stride + 1) * h) throw new Error('png: image data too short');
  const data = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, dst = y * stride, up = dst - stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? data[dst + i - channels] : 0;
      const b = y ? data[up + i] : 0;
      const c = y && i >= channels ? data[up + i - channels] : 0;
      let v = raw[src + i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) v += paeth(a, b, c);
      else if (f !== 0) throw new Error(`png: bad filter ${f}`);
      data[dst + i] = v & 255;
    }
  }
  return { w, h, channels, data };
}
