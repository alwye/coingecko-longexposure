// Replay: recorded days served with no key and no network.
// The bundle (replay/): one gzipped file per day, YYYY-MM-DD.json.gz ({version, day, complete, model,
// names, details}), with the day's YYYY-MM-DD.poster.png and YYYY-MM-DD.og.png when they were rendered.
// server.js --replay reads it through BundleDays (days.js); a data folder can be served the same way.
import fs from 'node:fs';
import path from 'node:path';
import { FileDays, BundleDays, encodeBundleDay, BUNDLE_VERSION } from './days.js';
import { writeAtomic } from './store.js';

export { blockNetwork, blockedCalls } from './offline.js';
export { BundleDays, BUNDLE_VERSION };

export const BUNDLE_MAX_BYTES = 20_000_000;

// Writes the bundle of a data folder's complete days (or the days named) into outDir.
// Returns [{day, bytes, files}], the total and the posters left out. Days already in outDir and not
// named stay. A day image is copied only when it was drawn from the day's build. When the bundle
// passes maxBytes, the posters of the oldest days are left out (never the newest day's): replay
// renders a missing poster from the day model when it is asked for, and at start.
export function writeBundle(dataDir, outDir, { days: only = null, includePartial = false, maxBytes = BUNDLE_MAX_BYTES } = {}) {
  const written = writeDays(dataDir, outDir, { only, includePartial });
  const dropped = [];
  for (const day of new BundleDays(outDir).days().slice(0, -1)) {
    if (bundleBytes(outDir) <= maxBytes) break;
    const file = path.join(outDir, `${day}.poster.png`);
    if (!fs.existsSync(file)) continue;
    fs.rmSync(file);
    dropped.push(day);
    const d = written.find((w) => w.day === day);
    if (d) {
      d.files = d.files.filter((f) => f.file !== `${day}.poster.png`);
      d.bytes = d.files.reduce((s, f) => s + f.bytes, 0);
    }
  }
  return { days: written, total: bundleBytes(outDir), postersLeftOut: dropped };
}

function writeDays(dataDir, outDir, { only, includePartial }) {
  const source = new FileDays(dataDir, { mode: 'live' });
  const all = source.days();
  const days = only ? all.filter((d) => only.includes(d)) : all;
  const out = [];
  for (const day of days) {
    const files = source.read(day);
    if (!files.model || !files.names || !files.details) continue;
    if (!files.complete && !includePartial) continue;
    const gz = encodeBundleDay({ day, complete: files.complete, model: files.model, names: files.names, details: files.details });
    writeAtomic(path.join(outDir, `${day}.json.gz`), gz);
    const written = [{ file: `${day}.json.gz`, bytes: gz.length }];
    for (const kind of ['poster', 'og']) {
      const img = source.image(day, kind);
      const target = path.join(outDir, `${day}.${kind}.png`);
      // Only an image drawn from the build bundled here by this version of the drawing (by images.json,
      // else by being newer than day.json): an older build's poster would show other numbers, and older
      // code's another credit. Without one, replay draws it.
      if (img && (img.asOf ? img.asOf === files.model.asOf : img.afterModel)) {
        writeAtomic(target, img.buf);
        written.push({ file: `${day}.${kind}.png`, bytes: img.buf.length });
      } else {
        fs.rmSync(target, { force: true });
      }
    }
    out.push({ day, complete: files.complete, born: files.model.stats?.born ?? null, bytes: written.reduce((s, f) => s + f.bytes, 0), files: written });
  }
  return out;
}

// Bytes of every bundle file in a folder.
export function bundleBytes(dir) {
  let total = 0;
  try {
    for (const f of fs.readdirSync(dir)) if (/^\d{4}-\d{2}-\d{2}\.(json\.gz|poster\.png|og\.png)$/.test(f)) total += fs.statSync(path.join(dir, f)).size;
  } catch {
    // No folder yet.
  }
  return total;
}
