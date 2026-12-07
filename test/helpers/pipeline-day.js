// A data folder with the fixture day of 6 Dec 2026 (see _source in the fixture), for tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTokens } from '../../src/tokens.js';
import { buildDay } from '../../src/day.js';
import { mergeReads, WINDOW_S } from '../../src/reads.js';
import { Store } from '../../src/store.js';

export const fx = JSON.parse(fs.readFileSync(new URL('../fixtures/pipeline/day-2026-12-06.json', import.meta.url), 'utf8'));
export const DAY = '2026-12-06';
export const AS_OF = Date.parse('2026-12-07T05:00:00Z') / 1000;
const D1 = Date.parse('2026-12-07T00:00:00Z') / 1000;
// A 1x1 PNG, standing in for a rendered poster.
export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// The fixture has no trade ends of its own. These lines stand in for them, made from its reads: each
// pool's last trade is its newest transaction before midnight, and it traded in the hour after
// midnight when its read has a transaction there that is not the burn. With them the day's lines end
// at trades (stats.ends) and every line, count and light is the same as without them.
export function fixtureEnds() {
  const out = new Map();
  for (const r of fx.reads) {
    const v = mergeReads([r], D1);
    const last = Number.isFinite(v.inLast) ? v.inLast : null;
    out.set(r.pool, { pool: r.pool, mint: r.mint, dex: r.dex, at: D1 + WINDOW_S + 120, anchorSlot: 1, via: 'tail', n: r.ok ?? 0, nDay: r.ok ?? 0, full: true, last, lastKnown: true, past: v.win > 0, pastKnown: true, checked: [] });
  }
  return out;
}

// ends: build the day with fixtureEnds(), as a day whose trade ends were read.
export function fixtureDay({ nowS = AS_OF, complete = true, mode = 'live', ends = false } = {}) {
  const built = buildTokens(fx.rows, { canonical: new Map(Object.entries(fx.canonical)), mintAge: new Map(Object.entries(fx.mintAge)), day: DAY });
  return buildDay({ day: DAY, tokens: built.tokens, reads: new Map(fx.reads.map((r) => [r.pool, r])), ...(ends ? { ends: fixtureEnds() } : {}), nowS, complete, mode, leftOut: built.skipped });
}

// A temp data folder with the day's files; images: write tiny poster.png and og.png too.
export function fixtureDataDir({ complete = true, images = true, ends = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-data-'));
  const store = new Store(dir);
  const { model, names, details } = fixtureDay({ complete, ends });
  store.writeDay(DAY, { 'day.json': model, 'names.json': names, 'tokens.json': details, ...(images ? { 'poster.png': TINY_PNG, 'og.png': TINY_PNG } : {}) });
  if (complete) store.markComplete(DAY, { born: model.stats.born });
  return { dir, store, model, names, details };
}
