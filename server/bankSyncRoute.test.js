import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fullFixture } from '../mcp/fixture';

// The real app on a throwaway DATA_DIR, with the bank fetch stubbed: POST
// /api/bank/sync must say which rev it wrote on top of, so the tab that asked
// for the sync can tell whether it already holds everything below the new rev.
const require = createRequire(import.meta.url);
let dataDir;
let server;
let base;
let rows = [];
const savedDataDir = process.env.DATA_DIR;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-banksync-'));
  process.env.DATA_DIR = dataDir;
  delete require.cache[require.resolve('./bank.js')];
  delete require.cache[require.resolve('./index.js')];
  const bank = require('./bank.js');
  bank.fetchMappedTransactions = async () => ({ rows, synced: [], accountTypes: {} });
  const app = require('./index.js');
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
});

const save = async (blob, rev) => {
  const res = await fetch(`${base}/api/data`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Data-Rev': String(rev) }, body: JSON.stringify(blob),
  });
  expect(res.status).toBe(200);
  return (await res.json()).rev;
};
const sync = async () => {
  const res = await fetch(`${base}/api/bank/sync`, { method: 'POST', headers: { 'X-Headroom-Source': 'ui' } });
  expect(res.status).toBe(200);
  return res.json();
};

describe('POST /api/bank/sync', () => {
  it('returns the rev it wrote on top of next to the new rev', async () => {
    const first = await save({ ...fullFixture(), dailyTransactions: [] }, 0);
    // Another writer saves after the tab loaded `first`.
    const second = await save({ ...fullFixture(), dailyTransactions: [], savingsTargetPercent: 35 }, first);
    rows = [{ id: 'eb-1', date: '2026-12-01', description: 'Butikk', amount: -100, account: 'acc' }];
    const r = await sync();
    expect(r.prevRev).toBe(second);
    expect(r.rev).toBe(second + 1);
  });

  it('returns the same rev for both when nothing new came in', async () => {
    const r = await sync();
    expect(r.rev).toBe(r.prevRev);
  });
});

describe('a bank row stored under a numeric and a tagged ref', () => {
  const numeric = { id: 'eb-cccc3333-2026-12-02-0', date: '2026-12-02', description: 'Salary', amount: 500, kind: 'income', account: 'cccc3333:1' };
  const tagged = { ...numeric, id: 'eb-cccc3333-enc!!U2FsYXJ5', description: 'From: Example Employer AS', counterpartyAccountNumber: '12345678903' };
  const storedIds = async () => {
    const res = await fetch(`${base}/api/data`);
    const body = await res.json();
    return { rev: Number(res.headers.get('X-Data-Rev')), ids: body.dailyTransactions.map((t) => t.id).filter((id) => id.startsWith('eb-cccc3333-')) };
  };

  it('is stored once by a save, and stays once when a sync sends the numeric row again', async () => {
    const { rev } = await storedIds();
    await save({ ...fullFixture(), dailyTransactions: [numeric, tagged] }, rev);
    expect((await storedIds()).ids).toEqual([tagged.id]);
    rows = [numeric];
    await sync();
    expect((await storedIds()).ids).toEqual([tagged.id]);
  });
});
