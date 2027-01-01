// Residences, scenarios, the borrowing check, templates, bulk transaction
// actions, removing an old account and disconnecting a bank, through the real
// MCP protocol against a throwaway server (never live data). The policy-rate
// cache is seeded before the server starts, so nothing here reaches Norges Bank.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture } from './fixture';
import { freePort } from './freePort';
import { addMonthsKey, osloMonthKey } from '../src/lib/date';

let BASE: string;
let dir: string;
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

/** A fresh policy rate of 4.25 % in the server's cache (same table the server creates). */
function seedPolicyRate(file: string) {
  const req = createRequire(join(import.meta.dirname, '..', 'server', 'package.json'));
  type Db = { exec(sql: string): void; prepare(sql: string): { run(...params: unknown[]): void }; close(): void };
  const Database = req('better-sqlite3') as new (file: string) => Db;
  const db = new Database(file);
  db.exec('CREATE TABLE IF NOT EXISTS policy_rate_cache (period TEXT PRIMARY KEY, rate REAL NOT NULL, fetched_at TEXT NOT NULL)');
  db.prepare('INSERT INTO policy_rate_cache VALUES (?, ?, ?)').run('2026-11', 4.25, new Date().toISOString());
  db.close();
}

const rev = async () => Number((await fetch(`${BASE}/api/data`)).headers.get('x-data-rev') ?? 0);
const getBlob = async () => (await (await fetch(`${BASE}/api/data`)).json()) as ExportPayload;

/** The fixture plus rows on an old account ("old", one of them bank-imported) and on a connected one. */
function seedBlob(): ExportPayload {
  const blob = fullFixture();
  blob.dailyTransactions.push(
    { id: 'eb-cccc3333-old1', date: '2026-06-20', description: 'Kiwi', amount: 300, kind: 'expense', account: 'old' },
    { id: 'm-old-2', date: '2026-06-21', description: 'Kontant', amount: 100, kind: 'expense', account: 'old' },
    { id: 'm-new-1', date: '2026-06-22', description: 'Rema', amount: 200, kind: 'expense', account: 'cccc3333:acc1' },
  );
  blob.accountLabels = { ...blob.accountLabels, old: 'Gammel konto' };
  return blob;
}

async function reseed() {
  const res = await fetch(`${BASE}/api/data`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-data-rev': String(await rev()) },
    body: JSON.stringify(seedBlob()),
  });
  if (!res.ok) throw new Error(`reseed failed (${res.status})`);
}

async function callRaw(name: string, args: Record<string, unknown> = {}) {
  return (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
}
async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await callRaw(name, args);
  if (r.isError) throw new Error(r.content[0].text);
  return JSON.parse(r.content[0].text) as T;
}

/** Call a write, check it changed only `keys`, then undo it and check the blob is back. */
async function writeOnlyThenUndo(name: string, args: Record<string, unknown>, keys: (keyof ExportPayload)[]) {
  const before = await getBlob();
  const out = await call<{ rev: number }>(name, args);
  const after = await getBlob();
  const masked = { ...after };
  for (const k of keys) (masked as Record<string, unknown>)[k] = before[k];
  expect(masked).toEqual(before);
  await call('undo', { action: 'undo', revision: { rev: out.rev } });
  expect(await getBlob()).toEqual(before);
  return after;
}

beforeAll(async () => {
  const port = await freePort();
  BASE = `http://localhost:${port}`;
  process.env.HEADROOM_URL = BASE;
  dir = mkdtempSync(join(tmpdir(), 'hr-rest-'));
  seedPolicyRate(join(dir, 'database.sqlite'));
  proc = spawn('node', ['server/index.js'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), BANK_SYNC_INTERVAL_HOURS: '0' },
    stdio: 'ignore',
  });
  await waitForHealth();
  await reseed();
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

beforeEach(reseed);

describe('a loan whose catch-up question waits', () => {
  const back = (n: number) => addMonthsKey(osloMonthKey(), -n);
  async function seedLate() {
    const b = seedBlob();
    const row = { type: 'fixed' as const, destinationKind: 'debt' as const, debtId: 'loan' };
    b.debts = [...(b.debts ?? []), { id: 'loan', name: 'Loan', type: 'consumer', balance: 100_000, rate: 12, minPayment: 2000 }];
    b.savingsAllocations = [{ id: 'row', percent: 0, mode: 'amount', amount: 700, destinationKind: 'debt', debtId: 'loan' }];
    b.fixedExpenses = [...b.fixedExpenses,
      { id: 'late', name: 'Late', amount: 500, ...row, lastPostedMonth: back(8) },
      { id: 'steady', name: 'Steady', amount: 3000, ...row, lastPostedMonth: back(1) },
      { id: 'plan', name: 'Plan', amount: 600, allocationId: 'row', ...row, lastPostedMonth: back(0) }];
    await fetch(`${BASE}/api/data`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-data-rev': String(await rev()) }, body: JSON.stringify(b),
    });
    await callRaw('monthly_work', { action: 'run', run: {} });
  }

  it('refuses every write on it with the question named, and saves nothing', async () => {
    await seedLate();
    const before = [await rev(), await getBlob()];
    for (const [tool, args] of [
      ['edit_budget', { action: 'update', fixed_expense: { id: 'steady', automationPaused: true } }],
      ['edit_budget', { action: 'update', fixed_expense: { id: 'steady', amount: 6000 } }],
      ['edit_debts', { action: 'update', debt: { id: 'loan', balance: 90_000 } }],
      ['monthly_work', { action: 'sync_plan_amounts' }],
      ['delete_record', { kind: 'fixed_expense', id: 'steady' }],
      ['delete_record', { kind: 'savings_allocation', id: 'row' }],
      ['delete_record', { kind: 'debt', id: 'loan' }],
    ] as [string, Record<string, unknown>][]) {
      const r = await callRaw(tool, args);
      expect(r.content[0].text, JSON.stringify(args)).toMatch(/the debt "Loan" waits for an answer to the catch-up of "late" \(Late\)/);
      expect(r.isError).toBe(true);
    }
    expect([await rev(), await getBlob()]).toEqual(before);
  });

  it('undo takes the answer back, and an earlier change while the question waits; restore works too', async () => {
    await seedLate();
    const waiting = await getBlob();
    const at = await rev();
    const { rev: answered } = await call<{ rev: number }>('monthly_work', { action: 'answer_catch_up', catch_up: { ruleId: 'late', choice: 'all' } });
    expect((await getBlob()).debts!.find((d) => d.id === 'loan')!.balance).toBeLessThan(100_000);
    const { rev: later } = await call<{ rev: number }>('edit_debts', { action: 'update', debt: { id: 'loan', rate: 6 } });
    await call('undo', { action: 'undo', revision: { rev: later } });
    await call('undo', { action: 'undo', revision: { rev: answered } });
    expect(await getBlob()).toEqual(waiting);
    // The question waits again: a write is refused, the undo of an old one and a restore are not.
    expect((await callRaw('edit_debts', { action: 'update', debt: { id: 'loan', rate: 6 } })).isError).toBe(true);
    await call('undo', { action: 'undo', revision: { rev: at } });
    await call('undo', { action: 'restore', revision: { rev: at } });
    expect(await getBlob()).toEqual(waiting);
  });
});

describe('residences and scenarios', () => {
  it('edit_residences create residence writes only residences, reads back as the current home, and undo reverts it', async () => {
    const after = await writeOnlyThenUndo('edit_residences', { action: 'create', residence: { address: 'Lillegata 2', moveInDate: '2026-02-01' } }, ['residences']);
    expect(after.residences?.at(-1)).toMatchObject({ address: 'Lillegata 2', propertyType: 'selveier', dwellingType: 'leilighet', moveOutDate: null });
    await call('edit_residences', { action: 'create', residence: { address: 'Lillegata 2', moveInDate: '2026-02-01' } });
    const read = await call<{ residences: { address: string; current: boolean }[] }>('get_housing', { view: 'residences' });
    expect(read.residences.map((r) => [r.address, r.current])).toEqual([['Lillegata 2', true], ['Storgata 1', false]]);
  });

  it('edit_residences update residence and delete_record kind residence change only residences', async () => {
    const after = await writeOnlyThenUndo('edit_residences', { action: 'update', residence: { id: 'r1', moveOutDate: '2024-09', salePrice: 4500000 } }, ['residences']);
    expect(after.residences?.[0]).toMatchObject({ moveOutDate: '2024-09', salePrice: 4500000 });
    expect((await writeOnlyThenUndo('delete_record', { kind: 'residence', id: 'r1' }, ['residences'])).residences).toEqual([]);
    expect((await callRaw('edit_residences', { action: 'update', residence: { id: 'r1', moveInDate: 'not a date' } })).isError).toBe(true);
  });

  it('edit_residences create second_home_scenario prefills the rate from the policy rate (4.25 + 2 → 6.3); update and delete', async () => {
    const after = await writeOnlyThenUndo('edit_residences', { action: 'create', second_home_scenario: {} }, ['secondHomeScenarios']);
    expect(after.secondHomeScenarios?.at(-1)).toMatchObject({ name: 'Scenario 2', mortgageRatePct: 6.3, annualAppreciationPct: 3 });
    const upd = await writeOnlyThenUndo('edit_residences', { action: 'update', second_home_scenario: { id: 'sh1', monthlyRent: 17000 } }, ['secondHomeScenarios']);
    expect(upd.secondHomeScenarios?.[0].monthlyRent).toBe(17000);
    expect((await writeOnlyThenUndo('delete_record', { kind: 'second_home_scenario', id: 'sh1' }, ['secondHomeScenarios'])).secondHomeScenarios).toEqual([]);
  });

  it('edit_mortgage action update_borrowing_check stores the inputs and the read shows the figures in use', async () => {
    const after = await writeOnlyThenUndo('edit_mortgage', { action: 'update_borrowing_check', borrowing_check: { baseSalaryOverride: 900000, includeBonus: true } }, ['boligAssumptions']);
    expect(after.boligAssumptions).toMatchObject({ baseSalaryOverride: 900000, includeBonus: true });
    await call('edit_mortgage', { action: 'update_borrowing_check', borrowing_check: { baseSalaryOverride: 900000 } });
    type Read = { borrowingCheck: { stored: { baseSalaryOverride: number | null }; inUse: { baseSalary: number; creditFrames: number } } };
    const read = await call<Read>('get_housing', { view: 'residences' });
    expect(read.borrowingCheck.stored.baseSalaryOverride).toBe(900000);
    expect(read.borrowingCheck.inUse.baseSalary).toBe(900000);
    await call('edit_mortgage', { action: 'update_borrowing_check', borrowing_check: { baseSalaryOverride: null } });
    expect((await call<Read>('get_housing', { view: 'residences' })).borrowingCheck.inUse.baseSalary).toBe(720000);
  });
});

describe('templates and bulk transaction actions', () => {
  it('template add, update, delete and list', async () => {
    const after = await writeOnlyThenUndo('edit_transactions', { action: 'create', transaction_template: { description: 'Lunsj', amount: 120, category: 'dining' } }, ['recurringTemplates']);
    expect(after.recurringTemplates?.at(-1)).toMatchObject({ description: 'Lunsj', amount: 120, category: 'dining' });
    await writeOnlyThenUndo('edit_transactions', { action: 'update', transaction_template: { id: 'rt1', amount: 50 } }, ['recurringTemplates']);
    await writeOnlyThenUndo('delete_record', { kind: 'transaction_template', id: 'rt1' }, ['recurringTemplates']);
    expect((await call<{ templates: unknown[] }>('query_transactions', { view: 'templates' })).templates).toEqual(fullFixture().recurringTemplates);
    expect((await callRaw('edit_transactions', { action: 'create', transaction_template: { description: 'Lønn', amount: 1, category: 'income' } })).isError).toBe(true);
  });

  it('edit_transactions action set_category marks the rows manual; delete_record kind transaction (ids) remembers the bank row', async () => {
    const cat = await writeOnlyThenUndo('edit_transactions', { action: 'set_category', categorize: { ids: ['t1', 't2'], category: 'transport' } }, ['dailyTransactions']);
    expect(cat.dailyTransactions.slice(0, 2).map((t) => [t.category, t.categorySource])).toEqual([['transport', 'manual'], ['transport', 'manual']]);
    const del = await writeOnlyThenUndo('delete_record', { kind: 'transaction', ids: ['t1', 'eb-cccc3333-old1'] }, ['dailyTransactions', 'deletedBankIds', 'deletedBankTombstones']);
    expect(del.dailyTransactions.map((t) => t.id)).not.toContain('eb-cccc3333-old1');
    expect(del.deletedBankIds).toContain('eb-cccc3333-old1');
    const r0 = await rev();
    expect((await callRaw('delete_record', { kind: 'transaction', ids: ['t1', 'nope'] })).isError).toBe(true);
    expect(await rev()).toBe(r0);
  });

  it('delete_record kind transaction (ids) needs confirm for more than 20 ids, and undo action undo reverts it', async () => {
    const before = await getBlob();
    const many = Array.from({ length: 21 }, (_, i) => ({ id: `bulk-${i}`, date: '2026-06-15', description: 'Kaffe', amount: 40, kind: 'expense' as const }));
    const seeded = { ...before, dailyTransactions: [...before.dailyTransactions, ...many] };
    await fetch(`${BASE}/api/data`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-data-rev': String(await rev()) }, body: JSON.stringify(seeded) });
    const ids = many.map((t) => t.id);
    const r0 = await rev();
    expect((await callRaw('delete_record', { kind: 'transaction', ids })).content[0].text).toMatch(/confirm: true/);
    expect(await rev()).toBe(r0);
    const out = await call<{ rev: number }>('delete_record', { kind: 'transaction', ids, confirm: true });
    expect((await getBlob()).dailyTransactions).toEqual(before.dailyTransactions);
    await call('undo', { action: 'undo', revision: { rev: out.rev } });
    expect((await getBlob()).dailyTransactions).toEqual(seeded.dailyTransactions);
  });
});

describe('bank: remove an old account and disconnect', () => {
  const sessionPath = () => join(dir, 'eb-session.json');
  beforeEach(() => {
    // A fake connection with one account. The daily sync is off, so nothing reaches a bank.
    writeFileSync(sessionPath(), JSON.stringify({ connections: [{
      id: 'cccc3333-test', idPrefix: 'eb-cccc3333-', aspsp: 'Test Bank', session_id: 's',
      valid_until: new Date(Date.now() + 864e5).toISOString(), accounts: [{ uid: 'acc1', name: 'Brukskonto' }],
    }] }));
  });
  afterAll(() => rmSync(sessionPath(), { force: true }));

  it('delete_record kind bank_account_data deletes an old account\'s rows and name, refuses a connected one, and undo reverts it', async () => {
    const after = await writeOnlyThenUndo('delete_record', { kind: 'bank_account_data', key: 'old', confirm: true },
      ['dailyTransactions', 'accountLabels', 'deletedBankIds', 'deletedBankTombstones']);
    expect(after.dailyTransactions.filter((t) => t.account === 'old')).toEqual([]);
    expect(after.accountLabels).toEqual(fullFixture().accountLabels);
    expect(after.deletedBankIds).toContain('eb-cccc3333-old1');
    const r0 = await rev();
    expect((await callRaw('delete_record', { kind: 'bank_account_data', key: 'cccc3333:acc1', confirm: true })).content[0].text).toMatch(/current bank connection/);
    expect((await callRaw('delete_record', { kind: 'bank_account_data', key: 'old', confirm: false })).isError).toBe(true);
    expect(await rev()).toBe(r0);
  });

  it('disconnect_bank needs confirm, refuses an unknown id, and removes the connection without touching the data', async () => {
    const before = await getBlob();
    const r0 = await rev();
    expect((await callRaw('disconnect_bank', { id: 'cccc3333-test' })).isError).toBe(true);
    expect((await callRaw('disconnect_bank', { id: 'nope', confirm: true })).content[0].text).toMatch(/no bank connection/);
    const out = await call<{ removed: number; connections: unknown[] }>('disconnect_bank', { id: 'cccc3333-test', confirm: true });
    expect(out.removed).toBe(1);
    expect(out.connections).toEqual([]);
    expect((await call<{ connections: unknown[] }>('get_bank')).connections).toEqual([]);
    expect(await rev()).toBe(r0);
    expect(await getBlob()).toEqual(before);
    expect(existsSync(sessionPath())).toBe(true);
  });
});
