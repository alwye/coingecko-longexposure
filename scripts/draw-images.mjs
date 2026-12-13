// node scripts/draw-images.mjs <data folder>
// Draws the day images (poster and share card) of each complete day in a data folder whose stored
// images are missing, or were drawn from another build or by older code (IMAGE_RENDER in
// src/days.js), and writes them into the folder with images.json, as a live server does. A replay of
// the folder then serves them as they are: replay keeps the images it draws in memory only, so it
// would draw them again at every start. No key and no network.
import fs from 'node:fs';
import path from 'node:path';
import { blockNetwork } from '../src/offline.js';

blockNetwork();
const { FileDays } = await import('../src/days.js');
const { Images } = await import('../src/images.js');

const arg = process.argv[2];
const dir = arg ? path.resolve(arg) : '';
if (!arg || !fs.existsSync(path.join(dir, 'days'))) {
  console.error('Usage: node scripts/draw-images.mjs <data folder with days/>');
  process.exit(2);
}
const log = { info: (m) => console.log(m), warn: (m, e) => console.warn(m, e?.message ?? ''), error: (m) => console.error(m) };
const images = new Images({ days: new FileDays(dir, { mode: 'live' }), dataDir: dir, mode: 'live', log });
await images.warm();
await images.close();
const { rendered, failed } = images.status();
console.log(rendered || failed ? `Drew ${rendered} images${failed ? `; ${failed} failed` : ''}.` : 'Every complete day has its images.');
process.exit(failed ? 1 : 0);
