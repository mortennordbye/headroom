// Optional in-process bank-sync scheduler. Disabled unless the in-app daily
// auto-sync setting is on, or (when that was never set) BANK_SYNC_INTERVAL_HOURS
// > 0. Runs inside the single `node index.js` process (like backup.js) so
// there's no cron to install, no compose sidecar, and no self-POST to the
// unauthenticated /api/bank/sync route. The first tick is delayed by the time
// left on the interval since the last successful sync, so frequent restarts
// don't re-sync early (mirrors backup.js's newestAgeMs). All timers
// are unref'd so they never keep the process alive on their own. A live consent
// syncs on schedule (one flagged after a passing 401/403 is retried); a tick with
// no unexpired consent is skipped through `shouldRun`.
// `shouldRun` (optional) is checked on each tick: when it returns false the
// tick is skipped quietly, with no sync and so no failed entry in the sync log.
function startBankSyncSchedule({ intervalHours, runSync, lastSyncAgeMs, shouldRun = () => true, log = console.log, clock = () => Date.now() }) {
  if (!(intervalHours > 0)) return null;
  const intervalMs = intervalHours * 3600_000;

  const SKIPPED = Symbol('skipped');
  const tick = () => Promise.resolve().then(() => (shouldRun() ? runSync() : SKIPPED))
    .then((r) => { if (r !== SKIPPED) log(`[bank] scheduled sync: +${(r && r.added) || 0} (fetched ${(r && r.fetched) || 0})`); })
    .catch((err) => log(`[bank] scheduled sync failed: ${err && err.message}`));

  const age = lastSyncAgeMs(clock());
  const firstDelay = Math.max(0, intervalMs - (Number.isFinite(age) ? age : intervalMs));

  let interval = null;
  const first = setTimeout(() => {
    tick();
    interval = setInterval(tick, intervalMs);
    if (interval.unref) interval.unref();
  }, firstDelay);
  if (first.unref) first.unref();

  return {
    intervalHours,
    stop() {
      clearTimeout(first);
      if (interval) clearInterval(interval);
    },
  };
}

// The interval the schedule runs at. The in-app "sync every day" setting wins
// once it has been set (true = 24 h, false = off); before that, the
// BANK_SYNC_INTERVAL_HOURS env value decides, as it always has.
function effectiveIntervalHours(autoSyncDaily, envIntervalHours) {
  if (autoSyncDaily === true) return 24;
  if (autoSyncDaily === false) return 0;
  return envIntervalHours > 0 ? envIntervalHours : 0;
}

// Holds the running schedule and restarts it when the setting changes, so a
// toggle in Settings takes effect without a server restart. `apply()` reads the
// current setting, and stops and starts the schedule only when the interval
// changed. Returns the running handle (or null when off).
function createBankSyncController({ envIntervalHours, getAutoSyncDaily, start = startBankSyncSchedule, ...scheduleOpts }) {
  let handle = null;
  let current = 0;
  return {
    apply() {
      const next = effectiveIntervalHours(getAutoSyncDaily(), envIntervalHours);
      if (next === current) return handle;
      if (handle) handle.stop();
      handle = start({ ...scheduleOpts, intervalHours: next });
      current = handle ? next : 0;
      return handle;
    },
    stop() {
      if (handle) handle.stop();
      handle = null;
      current = 0;
    },
  };
}

// Single flight: while a run of `fn` is in progress, further calls join it and
// get the same result instead of starting a second run. The next call after it
// settles (resolved or rejected) starts a fresh one.
function singleFlight(fn) {
  let inFlight = null;
  return () => {
    if (!inFlight) inFlight = Promise.resolve().then(fn).finally(() => { inFlight = null; });
    return inFlight;
  };
}

// One at a time: a job given to the returned function starts when the one before it
// is done, also when that one failed. Two bank jobs then never ask the same bank at
// the same time.
function oneAtATime() {
  let last = Promise.resolve();
  return (fn) => {
    const run = last.then(fn);
    last = run.catch(() => {});
    return run;
  };
}

module.exports = { startBankSyncSchedule, singleFlight, oneAtATime, effectiveIntervalHours, createBankSyncController };
