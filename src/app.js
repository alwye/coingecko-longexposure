// One data folder's live parts: the store, the day files, the images and the tracker.
// The server and scripts build them here; the routes read them.
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './store.js';
import { FileDays, BundleDays, LayeredDays } from './days.js';
import { Images } from './images.js';
import { Tracker } from './tracker.js';
import { quietLog } from './log.js';

// The pid in DATA_DIR/server.pid when that process is still running, else null.
// A pid this user may not signal (EPERM) belongs to another user, so it is not a server on this folder
// (one would run as this user): after a reboot, a pid file left by a killed server can name such a
// process, and must not block the start.
export function runningServer(dataDir) {
  let pid;
  try {
    pid = Number(fs.readFileSync(path.join(dataDir, 'server.pid'), 'utf8').trim());
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

// bundleDir: a replay bundle (replay/) whose recorded days the data folder does not have are served
// too, read only and labelled as recorded (LayeredDays); the tracker only sees the data folder.
export function createApp({ dataDir, cg, rpc, now = Date.now, log = quietLog, backfillMaxPages = 0, renderer = null, bundleDir = null }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const pidFile = path.join(dataDir, 'server.pid');
  const store = new Store(dataDir, { log });
  const files = new FileDays(dataDir, { mode: 'live' });
  const bundle = bundleDir && fs.existsSync(bundleDir) ? new BundleDays(bundleDir, { mode: 'replay' }) : null;
  const days = bundle && bundle.days().length ? new LayeredDays(files, bundle) : files;
  const images = new Images({ days, dataDir, mode: 'live', log, now, renderer });
  const tracker = new Tracker({ store, cg, rpc, images, days: files, now, log, backfillMaxPages });
  let started = false;
  // Removes server.pid when it is this process's. Synchronous, for a forced exit too.
  const release = () => {
    if (!started) return;
    started = false;
    try {
      if (Number(fs.readFileSync(pidFile, 'utf8').trim()) === process.pid) fs.rmSync(pidFile, { force: true });
    } catch {
      // Already gone.
    }
  };
  return {
    mode: 'live', dataDir, store, days, images, tracker, cg, rpc,
    // The recorded days served from the bundle (none when the data folder has them all).
    recorded: () => (days instanceof LayeredDays ? days.days().filter((d) => days.recorded(d)) : []),
    // Writes server.pid and starts the tracker. Refuses when another live process holds the folder.
    // Then draws, in the background, the images complete days lack (a recorded day's are kept in
    // memory).
    start() {
      const other = runningServer(dataDir);
      if (other && other !== process.pid) throw new Error(`a server (pid ${other}) is already running on ${dataDir}. If it is not, delete ${pidFile}.`);
      fs.writeFileSync(pidFile, `${process.pid}\n`);
      started = true;
      tracker.start();
      setImmediate(() => images.warm().catch((e) => log.warn('drawing missing images failed', e)));
    },
    async stop() {
      await tracker.stop();
      await images.close().catch(() => {});
      release();
    },
    release,
    health: () => ({ coingecko: cg.usage(), rpc: rpc.stats(), tracker: tracker.stats() }),
    today: () => tracker.today(),
  };
}

// Recorded days with no network and no tracker: a replay bundle (replay/*.json.gz), or the days/ of a
// data folder (read only: images it draws are kept in memory). Every day stays in memory once read.
export function createReplayApp({ dir, now = Date.now, log = quietLog, renderer = null }) {
  const isDataDir = fs.existsSync(path.join(dir, 'days'));
  const days = isDataDir ? new FileDays(dir, { mode: 'replay', keep: Infinity }) : new BundleDays(dir, { mode: 'replay' });
  const images = new Images({ days, dataDir: null, mode: 'replay', log, now, renderer });
  return {
    mode: 'replay', dir, days, images, source: isDataDir ? 'data folder' : 'bundle',
    // Reads every recorded day (server.js calls it before it listens): [{day, ok, ms}].
    load: () => days.loadAll(),
    // Draws the day images the recorded files lack, in the background (render workers), after the
    // server has said where it listens.
    start() {
      setImmediate(() => images.warm().catch((e) => log.warn('drawing missing images failed', e)));
    },
    async stop() {
      await images.close().catch(() => {});
    },
    release() {},
    health: () => ({ replay: { source: isDataDir ? 'data folder' : 'bundle' } }),
    today: () => null,
  };
}
