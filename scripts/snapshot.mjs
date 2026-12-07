// node scripts/snapshot.mjs [dataDir] [outDir] [--days 2026-12-06,2026-12-07] [--partial]
// Writes the replay bundle from a data folder (DATA_DIR or ./data by default) into outDir (replay/ by
// default): each complete day as YYYY-MM-DD.json.gz, with its poster and og image. Past 20 MB the
// posters of the older days are left out (replay renders them when asked); fails if still over.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBundle, bundleBytes, BUNDLE_MAX_BYTES } from '../src/replay.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const named = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1] === '--days'));
// A folder given here is taken from where you are; DATA_DIR, as the server takes it, from the app folder.
const dataDir = positional[0] ? path.resolve(positional[0]) : path.resolve(root, process.env.DATA_DIR || 'data');
const outDir = path.resolve(positional[1] ?? path.join(root, 'replay'));
const days = named('--days')?.split(',').map((d) => d.trim()).filter(Boolean) ?? null;

if (!fs.existsSync(path.join(dataDir, 'days'))) {
  console.error(`No days/ in ${dataDir}. Nothing written.`);
  process.exit(2);
}
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
const out = writeBundle(dataDir, outDir, { days, includePartial: args.includes('--partial') });
if (!out.days.length) {
  console.error(`No ${args.includes('--partial') ? '' : 'complete '}day to write from ${dataDir}.`);
  process.exit(1);
}
for (const d of out.days) console.log(`${d.day}: ${d.complete ? 'complete' : 'partial'}, ${d.born} tokens, ${d.files.map((f) => `${f.file} ${mb(f.bytes)}`).join(', ')}`);
if (out.postersLeftOut.length) console.log(`Posters left out to stay under the cap (replay renders them when asked): ${out.postersLeftOut.join(', ')}`);
const total = bundleBytes(outDir);
console.log(`${outDir}: ${mb(total)} in all (cap ${mb(BUNDLE_MAX_BYTES)})`);
if (total > BUNDLE_MAX_BYTES) {
  console.error('The bundle is over the cap even without the older posters.');
  process.exit(1);
}
