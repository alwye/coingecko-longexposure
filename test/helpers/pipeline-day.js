// A data folder with the fixture day of 6 Dec 2026 (see _source in the fixture), for tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTokens } from '../../src/tokens.js';
import { buildDay } from '../../src/day.js';
import { Store } from '../../src/store.js';

export const fx = JSON.parse(fs.readFileSync(new URL('../fixtures/pipeline/day-2026-12-06.json', import.meta.url), 'utf8'));
export const DAY = '2026-12-06';
export const AS_OF = Date.parse('2026-12-07T05:00:00Z') / 1000;
// A 1x1 PNG, standing in for a rendered poster.
export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export function fixtureDay({ nowS = AS_OF, complete = true, mode = 'live' } = {}) {
  const built = buildTokens(fx.rows, { canonical: new Map(Object.entries(fx.canonical)), mintAge: new Map(Object.entries(fx.mintAge)), day: DAY });
  return buildDay({ day: DAY, tokens: built.tokens, reads: new Map(fx.reads.map((r) => [r.pool, r])), nowS, complete, mode, leftOut: built.skipped });
}

// A temp data folder with the day's files; images: write tiny poster.png and og.png too.
export function fixtureDataDir({ complete = true, images = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-data-'));
  const store = new Store(dir);
  const { model, names, details } = fixtureDay({ complete });
  store.writeDay(DAY, { 'day.json': model, 'names.json': names, 'tokens.json': details, ...(images ? { 'poster.png': TINY_PNG, 'og.png': TINY_PNG } : {}) });
  if (complete) store.markComplete(DAY, { born: model.stats.born });
  return { dir, store, model, names, details };
}
