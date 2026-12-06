import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fullFixture } from '../mcp/fixture';
import { addMonthsKey } from '../src/lib/date';
import { osloDayAndHour, startMonthlyWorkSchedule } from './monthlyWorkJob.js';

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
  // 03:30 and 05:30 Oslo time (UTC+2 in summer).
  const early = new Date('2026-08-03T01:30:00Z');
  const morning = new Date('2026-08-03T03:30:00Z');

  it('reads the day and hour in Oslo time', () => {
    expect(osloDayAndHour(new Date('2026-07-31T22:30:00Z'))).toEqual({ day: '2026-08-01', hour: 0 });
  });

  it('runs once per Oslo day from 05:00, and retries a failed run at the next check', () => {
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
    now = new Date('2026-08-04T03:30:00Z');
    s.tick();
    expect(calls).toBe(3);
  });
});
