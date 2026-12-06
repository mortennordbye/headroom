// The monthly work, run by the server every morning. The app does this work
// itself while it is open in a browser (categorize bank rows, post this month's
// automatic transfers, save the month's snapshots), so without this job a month's
// transfers wait until someone opens the app or asks the MCP to run it.
//
// The work is the TypeScript in mcp/monthlyWork.ts (and the src/lib code it
// calls), bundled by `npm run build:server` to monthlyWork.bundle.js. This file
// only loads the stored blob, runs that code and saves the result, so the server,
// the MCP tool and the app share one implementation. A rule due for two months or
// more posts nothing: it stays a catch-up question for the user. With automation
// off (automationEnabled false) nothing posts, but rows are still categorized
// and the month's snapshots saved, as the app does when it opens.
//
// Months, days and hours are in the server process's local time zone, as the app
// uses the browser's: the Docker image sets TZ=Europe/Oslo, and the desktop
// server runs on the user's own clock.

const pad = (n) => String(n).padStart(2, '0');

/** The local 'YYYY-MM' month of `now`, as the app's currentMonthKey. */
function localMonthKey(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
}

/** The local calendar day ('YYYY-MM-DD') and hour (0-23) of `now`. */
function localDayAndHour(now) {
  return { day: `${localMonthKey(now)}-${pad(now.getDate())}`, hour: now.getHours() };
}

/**
 * Run the monthly work once on the stored blob for `month`. Saves (one revision,
 * `writeBlob(content, prevRev)`) only when something changed. Returns what it
 * did, with counts only, so the caller can log it without personal data.
 */
function runMonthlyWorkOnce({ readBlob, writeBlob, runMonthlyWork, month }) {
  const stored = readBlob();
  if (!stored) return { skipped: 'no-data' };
  const blob = stored.content;
  const { changes, summary } = runMonthlyWork(blob, month);
  const result = {
    month,
    changed: changes.length > 0,
    postings: summary.postings.length,
    rowsCategorized: summary.rowsCategorized,
    snapshots: summary.snapshotsSaved.length,
    catchUpsWaiting: summary.pendingQuestions.catchUps.length,
  };
  if (!result.changed) return { ...result, rev: stored.rev };
  return { ...result, rev: writeBlob(JSON.stringify(blob), stored.rev) };
}

/**
 * Run `run` once a day: on start, then every hour check whether it already ran
 * on this local day, at `hour` o'clock or later. A server that starts or wakes
 * later in the day runs then. A failed run is logged by message only and tried
 * again at the next check. The timers are unref'd so they never keep the
 * process alive on their own.
 */
function startMonthlyWorkSchedule({ run, hour = 5, log = console.log, clock = () => new Date(), checkMs = 3600_000 }) {
  let lastDay = null;
  const tick = () => {
    const { day, hour: now } = localDayAndHour(clock());
    if (day === lastDay || now < hour) return;
    try {
      const r = run();
      // Before the first save there is nothing to do yet: try again at the next check.
      if (r.skipped) return;
      lastDay = day;
      const waiting = r.catchUpsWaiting ? `, ${r.catchUpsWaiting} catch-up question(s) wait for the user` : '';
      log(r.changed
        ? `[monthly] ${r.month}: ${r.postings} transfer(s) posted, ${r.rowsCategorized} row(s) categorized, ${r.snapshots} snapshot(s) saved${waiting}`
        : `[monthly] ${r.month}: nothing to do${waiting}`);
    } catch (err) {
      log(`[monthly] run failed: ${err && err.message}`);
    }
  };
  const first = setTimeout(tick, 0);
  if (first.unref) first.unref();
  const interval = setInterval(tick, checkMs);
  if (interval.unref) interval.unref();
  return {
    tick,
    stop() {
      clearTimeout(first);
      clearInterval(interval);
    },
  };
}

module.exports = { localMonthKey, localDayAndHour, runMonthlyWorkOnce, startMonthlyWorkSchedule };
