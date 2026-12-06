import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fullFixture } from '../mcp/fixture';
import { addMonthsKey } from '../src/lib/date';
import { localMonthKey, localDayAndHour, startMonthlyWorkSchedule } from './monthlyWorkJob.js';

// The real app on a throwaway DATA_DIR, with the real bundle: build it first,
// as `npm run build` and the Docker image do.
const require = createRequire(import.meta.url);
const M = '2026-08';
let dataDir;
let server;
let base;
let app;
const savedDataDir = process.env.DATA_DIR;

beforeAll(async () => {
  execFileSync('npm', ['run', 'build:server'], { cwd: path.join(import.meta.dirname, '..'), stdio: 'ignore' });
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-monthly-'));
  process.env.DATA_DIR = dataDir;
  delete require.cache[require.resolve('./index.js')];
  app = require('./index.js');
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
}, 60_000);

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
});

const getData = async () => (await fetch(`${base}/api/data`)).json();

describe('the morning monthly work', () => {
  it('does nothing before the app has saved any data', () => {
    expect(app.runMonthlyWorkJob(M)).toEqual({ skipped: 'no-data' });
  });

  it("posts this month's transfer once as an auto revision, and a second run changes nothing", async () => {
    const blob = fullFixture();
    blob.savings[0].lastPostedMonth = addMonthsKey(M, -1);
    const buffer = blob.assets.bufferAccount;
    const seeded = await fetch(`${base}/api/data`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Headroom-Source': 'ui' }, body: JSON.stringify(blob),
    });
    expect(seeded.status).toBe(200);
    const { rev: seededRev } = await seeded.json();

    const first = app.runMonthlyWorkJob(M);
    expect(first).toMatchObject({ month: M, changed: true, postings: 1, catchUpsWaiting: 0, rev: seededRev + 1 });
    const after = await getData();
    expect(after.assets.bufferAccount).toBe(buffer + 2000);
    expect(after.savings[0].lastPostedMonth).toBe(M);
    expect(after.netWorthHistory[M]).toBeTypeOf('number');

    const history = await (await fetch(`${base}/api/history`)).json();
    expect(history.revisions[0]).toMatchObject({ rev: seededRev + 1, source: 'auto' });

    const second = app.runMonthlyWorkJob(M);
    expect(second).toMatchObject({ changed: false, postings: 0, rev: seededRev + 1 });
    expect((await getData()).assets.bufferAccount).toBe(buffer + 2000);
  });

  it('leaves a rule due for two months or more as a catch-up question', async () => {
    const current = await getData();
    const next = addMonthsKey(M, 2);
    const before = current.assets.bufferAccount;
    const r = app.runMonthlyWorkJob(next);
    expect(r).toMatchObject({ postings: 0, catchUpsWaiting: 1 });
    expect((await getData()).assets.bufferAccount).toBe(before);
  });

  it('posts nothing while automation is off', async () => {
    const current = await getData();
    const res = await fetch(`${base}/api/data`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Headroom-Source': 'ui' },
      body: JSON.stringify({ ...current, automationEnabled: false }),
    });
    expect(res.status).toBe(200);
    const r = app.runMonthlyWorkJob(addMonthsKey(M, 1));
    expect(r).toMatchObject({ postings: 0, catchUpsWaiting: 0 });
    expect((await getData()).assets.bufferAccount).toBe(current.assets.bufferAccount);
  });
});

describe('startMonthlyWorkSchedule', () => {
  // Local time, as the job uses the server process's time zone.
  const early = new Date(2026, 7, 3, 3, 30);
  const morning = new Date(2026, 7, 3, 5, 30);

  it('reads the month, day and hour in local time', () => {
    const d = new Date(2026, 7, 1, 0, 30);
    expect(localMonthKey(d)).toBe('2026-08');
    expect(localDayAndHour(d)).toEqual({ day: '2026-08-01', hour: 0 });
  });

  it('runs once per local day from 05:00, and retries a failed run at the next check', () => {
    let now = early;
    let calls = 0;
    let fail = false;
    const logs = [];
    const run = () => {
      calls += 1;
      if (fail) throw new Error('boom');
      return { month: '2026-08', changed: false, catchUpsWaiting: 0 };
    };
    const s = startMonthlyWorkSchedule({ run, clock: () => now, log: (m) => logs.push(m) });
    s.stop();
    s.tick();
    expect(calls).toBe(0);
    now = morning;
    fail = true;
    s.tick();
    expect(logs.at(-1)).toBe('[monthly] run failed: boom');
    fail = false;
    s.tick();
    s.tick();
    expect(calls).toBe(2);
    expect(logs.at(-1)).toBe('[monthly] 2026-08: nothing to do');
    now = new Date(2026, 7, 4, 5, 30);
    s.tick();
    expect(calls).toBe(3);
  });

  it('runs again the same day when the first check found no data yet', () => {
    let calls = 0;
    let data = false;
    const run = () => {
      calls += 1;
      return data ? { month: '2026-08', changed: true, postings: 1, rowsCategorized: 0, snapshots: 2, catchUpsWaiting: 0 } : { skipped: 'no-data' };
    };
    const logs = [];
    const s = startMonthlyWorkSchedule({ run, clock: () => morning, log: (m) => logs.push(m) });
    s.stop();
    s.tick();
    data = true;
    s.tick();
    s.tick();
    expect(calls).toBe(2);
    expect(logs).toEqual(['[monthly] 2026-08: 1 transfer(s) posted, 0 row(s) categorized, 2 snapshot(s) saved']);
  });
});
