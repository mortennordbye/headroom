// The read-gap tools through the real server and the real MCP protocol, against
// a throwaway DATA_DIR (never live data): the month view of the budget, the
// forecast's scenario B, bands and FIRE, the asset projection, the salary
// history and the whole bank sync log. Reads never write: the rev stays put.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fullFixture } from './fixture';
import { freePort } from './freePort';

let PORT: number;
let BASE: string;
let proc: ChildProcess;
let mcp: Client;

async function waitForHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('throwaway server did not become healthy');
}

async function call<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) {
  const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  expect(r.isError, r.content[0].text).toBeFalsy();
  return JSON.parse(r.content[0].text) as T;
}

const rev = async () => Number((await fetch(`${BASE}/api/data`)).headers.get('x-data-rev') ?? 0);

/** Seven syncs in the server's own log shape, oldest first as it stores them. */
const SYNC_LOG = Array.from({ length: 7 }, (_, i) => ({
  at: `2026-06-0${i + 1}T06:00:00.000Z`,
  ok: i !== 3,
  ...(i === 3
    ? { error: 'bank timeout' }
    : { added: 1, fetched: 10, total: 100 + i, items: [{ date: `2026-06-0${i + 1}`, description: 'Grocery store', amount: 100 }] }),
}));

beforeAll(async () => {
  PORT = await freePort();
  BASE = `http://localhost:${PORT}`;
  process.env.HEADROOM_URL = BASE;
  const dir = mkdtempSync(join(tmpdir(), 'hr-readextra-'));
  // A bank store with no connections and only a sync log.
  writeFileSync(join(dir, 'eb-session.json'), JSON.stringify({ connections: [], syncLog: SYNC_LOG }));
  proc = spawn('node', ['server/index.js'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DATA_DIR: dir, PORT: String(PORT), BANK_SYNC_INTERVAL_HOURS: '0' },
    stdio: 'ignore',
  });
  await waitForHealth();
  const blob = fullFixture();
  blob.fixedExpenses[0] = { ...blob.fixedExpenses[0], destinationKind: 'mortgage', lastPostedMonth: '2026-05' };
  blob.forecastAssumptions = { ...blob.forecastAssumptions!, b: { ...blob.forecastAssumptions!.b, returnPct: 3 }, compareOn: true };
  await fetch(`${BASE}/api/data`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-data-rev': '0' },
    body: JSON.stringify(blob),
  });

  const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().server.connect(serverSide);
  mcp = new Client({ name: 'test', version: '1.0.0' });
  await mcp.connect(clientSide);
}, 30000);

afterAll(async () => {
  await mcp?.close();
  proc?.kill();
});

describe('read-gap tools through the MCP protocol', () => {
  it('get_budget view summary takes a month and gives its can-spend and each fixed expense\'s status', async () => {
    const before = await rev();
    type Summary = {
      monthKey: string;
      canSpend: { canSpend: number; spentSoFar: number; leftToSpend: number; daysLeft: number; perDayLeft: number | null };
      fixedExpenseStatus: { id: string; status: string; envelope: unknown }[];
    };
    const r = await call<Summary>('get_budget', { view: 'summary', month: '2026-06' });
    expect(r.monthKey).toBe('2026-06');
    expect(r.canSpend.spentSoFar).toBe(2000);
    expect(r.canSpend.leftToSpend).toBe(r.canSpend.canSpend - 2000);
    // 2026-06 is over by now (the test runs later), so nothing is left to split.
    expect(r.canSpend).toMatchObject({ daysLeft: 0, perDayLeft: null });
    expect(r.fixedExpenseStatus.map((e) => [e.id, e.status])).toEqual([['f1', 'due'], ['f2', 'manual'], ['f3', 'manual'], ['f4', 'manual']]);
    expect(r.fixedExpenseStatus[3].envelope).toMatchObject({ budgeted: 6000, spent: 5000 });
    const may = await call<Summary>('get_budget', { view: 'summary', month: '2026-05' });
    expect(may.fixedExpenseStatus[0].status).toBe('posted');
    expect(await rev()).toBe(before);
  });

  it('get_forecast adds scenario B, the bands and the FIRE figures', async () => {
    type F = {
      scenario: { returnPct: number; years: number };
      projection: unknown[];
      bands: { low: number; high: number }[];
      scenarioB: { compareOn: boolean; scenario: { returnPct: number; years: number }; projection: unknown[]; aMinusB: number };
      fire: { fiNumber: number } | null;
    };
    const r = await call<F>('get_forecast');
    expect(r.scenarioB.compareOn).toBe(true);
    expect(r.scenarioB.scenario).toMatchObject({ returnPct: 3, years: r.scenario.years });
    expect(r.scenarioB.projection).toHaveLength(r.projection.length);
    expect(r.scenarioB.aMinusB).toBeGreaterThan(0);
    expect(r.bands).toHaveLength(r.projection.length);
    expect(r.fire?.fiNumber).toBe((14000 + 150 + 1200 + 6000) * 12 * 25);
  });

  it('get_assets view projection runs the Assets page projection', async () => {
    type P = { points: { year: number; total: number; bandLow: number; bandHigh: number }[] };
    expect((await call<P>('get_assets', { view: 'projection' })).points).toHaveLength(16);
    const r = await call<P>('get_assets', { view: 'projection', years: 5 });
    expect(r.points).toHaveLength(6);
    for (const p of r.points) expect(p.bandLow).toBeLessThanOrEqual(p.total);
  });

  it('get_income view history gives every year and a year\'s detail', async () => {
    type S = { years: { year: number; bonus: number }[]; detail: { year: number; bonuses: { id: string }[] } | null };
    const all = await call<S>('get_income', { view: 'history' });
    expect(all.years[0].year).toBe(2020);
    expect(all.years.find((y) => y.year === 2026)?.bonus).toBe(30000);
    expect(all.detail).toBeNull();
    const y = await call<S>('get_income', { view: 'history', year: 2026 });
    expect(y.detail?.bonuses.map((b) => b.id)).toEqual(['b1']);
  });

  it('get_bank returns the whole sync log, newest first, rows only when asked', async () => {
    type B = { syncLog: { at: string; ok: boolean; added: number | null; error: string | null; items?: unknown[] }[] };
    const r = await call<B>('get_bank');
    expect(r.syncLog).toHaveLength(7);
    expect(r.syncLog[0].at).toBe('2026-06-07T06:00:00.000Z');
    expect(r.syncLog[3]).toMatchObject({ ok: false, error: 'bank timeout', added: null });
    expect(r.syncLog[0].items).toBeUndefined();
    const withItems = await call<B>('get_bank', { includeItems: true });
    expect(withItems.syncLog[0].items).toEqual([{ date: '2026-06-07', description: 'Grocery store', amount: 100 }]);
    expect(withItems.syncLog[3].items).toEqual([]);
  });
});
