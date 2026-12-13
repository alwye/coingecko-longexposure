// Long Exposure's server.
// Live: node src/server.js (COINGECKO_API_KEY from ENV_FILE or the environment): polls births, reads
// on Solana, builds and serves the days.
// Replay: node src/server.js --replay [dir]: no key and no network. dir is a replay bundle (default
// replay/) or a data folder (its days/ are served as recorded).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockNetwork, blockedCalls } from './offline.js';

const args = process.argv.slice(2);
const replayAt = args.indexOf('--replay');
const replay = replayAt !== -1;
// Before any other app module loads.
if (replay) blockNetwork();

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { config, assertLiveConfig } = await import('./config.js');
const { log } = await import('./log.js');
const { createServer } = await import('./routes.js');

let app;
if (replay) {
  const arg = args[replayAt + 1];
  const dir = arg && !arg.startsWith('-') ? path.resolve(arg) : path.join(root, 'replay');
  const { createReplayApp } = await import('./app.js');
  app = createReplayApp({ dir, log });
  const health = app.health;
  app.health = () => ({ ...health(), blocked: blockedCalls() });
  // Every day is read and kept before the server listens: a request never waits for one to load.
  const t0 = performance.now();
  const loaded = app.load();
  const bad = loaded.filter((d) => !d.ok).map((d) => d.day);
  const n = loaded.length - bad.length;
  log.info(`Loaded ${n} recorded ${n === 1 ? 'day' : 'days'} in ${((performance.now() - t0) / 1000).toFixed(1)} s${bad.length ? `; not readable: ${bad.join(', ')}` : ''}.`);
  if (!app.days.list().length) {
    log.error(`No recorded days in ${dir}. Make a bundle with: npm run snapshot -- <data folder>`);
    process.exit(1);
  }
} else {
  try {
    assertLiveConfig();
  } catch (e) {
    log.error(e.message);
    process.exit(1);
  }
  const { createCg } = await import('./cg.js');
  const { createRpcPool } = await import('./solana.js');
  const { createApp } = await import('./app.js');
  const dataDir = path.resolve(root, config.dataDir);
  const cg = createCg({ apiKey: config.apiKey, apiBase: config.apiBase, dailyCap: config.dailyCap, usageFile: path.join(dataDir, 'usage.json') });
  const rpc = createRpcPool({ urls: config.rpcUrls, rates: config.rpcRates });
  // The recorded days shipped in replay/ are served too when the data folder does not have them.
  app = createApp({ dataDir, cg, rpc, log, backfillMaxPages: config.backfillMaxPages, bundleDir: path.join(root, 'replay') });
}

const ctx = {
  mode: app.mode,
  days: app.days,
  images: app.images,
  publicDir: path.join(root, 'public'),
  fontsDir: path.join(root, 'assets', 'fonts'),
  publicUrl: config.publicUrl,
  health: app.health,
  today: app.today,
  now: Date.now,
  log,
};

const server = createServer(ctx);
let listening = false;
const cannotListen = (e) => {
  const code = e?.code ?? '';
  const hint = code === 'EADDRINUSE' ? 'Another process uses that port: set PORT.' : 'HOST takes an address, such as 127.0.0.1, 0.0.0.0 or localhost.';
  log.error(`Could not listen on ${config.host}:${config.port}: ${code || e?.message || e}. ${hint}`);
  process.exit(1);
};
server.on('error', (e) => {
  if (!listening) cannotListen(e);
  else log.warn('server error', e);
});
try {
  server.listen(config.port, config.host, () => {
    listening = true;
    try {
      app.start();
    } catch (e) {
      log.error(e.message);
      process.exit(1);
    }
    const days = app.days.list();
    const recorded = replay ? [] : app.recorded();
    const what = replay ? `replay of ${app.dir} (${app.source}): ${days.map((d) => d.day).join(', ')}. No network.` : `data in ${app.dataDir}${recorded.length ? `; recorded days from replay/: ${recorded.join(', ')}` : ''}`;
    log.info(`Long Exposure on http://${config.host}:${server.address().port} (${app.mode}). ${what}`);
  });
} catch (e) {
  // Replay answers no DNS query: a HOST name other than localhost stops here.
  cannotListen(e);
}

// SIGTERM or SIGINT: stop the tracker (waits up to 10 s for running reads), save, then exit. Past
// STOP_MS the process exits anyway, before fly.toml's kill_timeout (15 s) would kill it, and removes
// server.pid first.
const STOP_MS = 14_000;
let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log.info(`${signal}: stopping`);
  server.close();
  server.closeIdleConnections?.();
  setTimeout(() => {
    log.warn(`stop took over ${STOP_MS / 1000} s: exiting now`);
    app.release?.();
    process.exit(1);
  }, STOP_MS).unref();
  try {
    await app.stop();
  } catch (e) {
    log.error('stop failed', e);
  }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
