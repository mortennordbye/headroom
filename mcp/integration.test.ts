// Data-safety fleet (against a real throwaway server — NEVER live data).
//
// These exercise the full write path through the app's own /api/data, so they
// catch anything the pure tests can't: lossy round-trips, the server merge/
// preserve/reconcile guards, optimistic-concurrency conflicts, and — most
// important — that a data-LOSING payload is rejected by the server without
// destroying what's already stored.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture, topLevelKeys } from './fixture';
import { setCategoryBudget, deleteTransaction } from './mutations';
import { freePort } from './freePort';
import { runMonthlyWork } from './monthlyWork';
import { addMonthsKey, osloMonthKey } from '../src/lib/date';
import { companyContext } from './derive';
import { calcCompany, NEUTRAL_LEVERS } from '../src/lib/company/companyCost';
import { buildModelFromAnswers } from '../src/lib/company/companySetup';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

let PORT: number;
let BASE: string;
// The spawned server's DATA_DIR (throwaway).
let dir: string;

let proc: ChildProcess;
let client: typeof import('./client');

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

async function currentRev(): Promise<number> {
  const res = await fetch(`${BASE}/api/data`);
  return Number(res.headers.get('x-data-rev') ?? 0);
}

/** Reset stored state to the pristine full fixture so every test starts clean. */
async function reseed() {
  const rev = await currentRev();
  const res = await fetch(`${BASE}/api/data`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-data-rev': String(rev) },
    body: JSON.stringify(fullFixture()),
  });
  if (!res.ok) throw new Error(`reseed failed (${res.status})`);
}

async function getBlob(): Promise<ExportPayload> {
  return (await (await fetch(`${BASE}/api/data`)).json()) as ExportPayload;
}

beforeAll(async () => {
  PORT = await freePort();
  BASE = `http://localhost:${PORT}`;
  process.env.HEADROOM_URL = BASE;
  dir = mkdtempSync(join(tmpdir(), 'hr-mcp-'));
  proc = spawn('node', ['server/index.js'], {
    cwd: join(import.meta.dirname, '..'),
    // BANK_SYNC_INTERVAL_HOURS pinned to 0 so a value in the shell can't start a
    // schedule the bank tests don't expect.
    env: { ...process.env, DATA_DIR: dir, PORT: String(PORT), BANK_SYNC_INTERVAL_HOURS: '0' },
    stdio: 'ignore',
  });
  await waitForHealth();
  // first write creates the row
  await fetch(`${BASE}/api/data`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-data-rev': '0' },
    body: JSON.stringify(fullFixture()),
  });
  client = await import('./client'); // import AFTER HEADROOM_URL is set
}, 30000);

afterAll(() => {
  proc?.kill();
});

beforeEach(reseed);

describe('round-trip fidelity', () => {
  it('the full blob survives a POST + GET byte-for-byte', async () => {
    // Merge-stable fixture: what we stored is exactly what we read back.
    expect(await getBlob()).toEqual(fullFixture());
  });
});

describe('applyMutation preserves all other data through the real server', () => {
  it('a category-budget write changes only categoryBudgets', async () => {
    const before = fullFixture();
    await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'transport', amount: 1800 });
      return b;
    });
    const after = await getBlob();
    expect(after.categoryBudgets?.transport).toBe(1800);
    for (const key of topLevelKeys()) {
      if (key === 'categoryBudgets') continue;
      expect(after[key as keyof ExportPayload], `field "${key}" must survive the write`).toEqual(
        before[key as keyof ExportPayload],
      );
    }
  });

  it('the rev increments on a write', async () => {
    const r0 = await currentRev();
    await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'health', amount: 500 });
      return b;
    });
    expect(await currentRev()).toBeGreaterThan(r0);
  });
});

describe('concurrency: no lost updates', () => {
  it('two racing writes both land (the loser retries on 409)', async () => {
    await Promise.all([
      client.applyMutation((b) => {
        setCategoryBudget(b, { category: 'transport', amount: 1000 });
        return b;
      }),
      client.applyMutation((b) => {
        setCategoryBudget(b, { category: 'health', amount: 700 });
        return b;
      }),
    ]);
    const after = await getBlob();
    expect(after.categoryBudgets?.transport).toBe(1000);
    expect(after.categoryBudgets?.health).toBe(700);
    // originals still there too
    expect(after.categoryBudgets?.groceries).toBe(6000);
  });
});

describe('the server is a backstop: a data-losing write cannot destroy stored data', () => {
  it('a mutation that drops a required field is rejected (400) and stored data is untouched', async () => {
    await expect(
      client.applyMutation((b) => {
        // A hypothetical buggy mutation that violates the required shape.
        delete (b as Partial<ExportPayload>).income;
        return b;
      }),
    ).rejects.toThrow(/400/);
    // Nothing was written: the full fixture is intact.
    expect(await getBlob()).toEqual(fullFixture());
  });

  it('a malformed deletedBankTombstones is rejected (400) and stored data is untouched', async () => {
    await expect(
      client.applyMutation((b) => ({ ...b, deletedBankTombstones: 'eb-1' as unknown as ExportPayload['deletedBankTombstones'] })),
    ).rejects.toThrow(/400/);
    expect(await getBlob()).toEqual(fullFixture());
  });

  it('a malformed assets.bsuTotalDeposited is rejected (400); a valid one is stored', async () => {
    for (const bad of ['120000', -1, null]) {
      await expect(
        client.applyMutation((b) => ({ ...b, assets: { ...b.assets, bsuTotalDeposited: bad as unknown as number } })),
      ).rejects.toThrow(/400/);
    }
    expect(await getBlob()).toEqual(fullFixture());
    await client.applyMutation((b) => ({ ...b, assets: { ...b.assets, bsuTotalDeposited: 25000 } }));
    expect((await getBlob()).assets.bsuTotalDeposited).toBe(25000);
  });

  it('a stale write is rejected with 409 and the current rev', async () => {
    const rev = await currentRev();
    const stale = await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(rev - 1) },
      body: JSON.stringify(fullFixture()),
    });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { currentRev: number }).currentRev).toBe(rev);
  });
});

describe('revision history (in-volume undo net)', () => {
  it('records committed revisions, newest first, with timestamps', async () => {
    const { revisions } = await client.listHistory();
    expect(revisions.length).toBeGreaterThan(0);
    // strictly descending by rev
    for (let i = 1; i < revisions.length; i++) {
      expect(revisions[i - 1].rev).toBeGreaterThan(revisions[i].rev);
    }
    expect(typeof revisions[0].ts).toBe('string');
    expect(revisions[0].bytes).toBeGreaterThan(0);
  });

  it('serves the full blob for a past revision', async () => {
    const rev = await currentRev();
    const snap = await client.getHistoryRevision(rev);
    expect(snap.rev).toBe(rev);
    expect(snap.content).toEqual(fullFixture()); // beforeEach reseeded this rev
  });

  it('restores a past revision, and the restore is itself reversible', async () => {
    const good = await currentRev(); // fullFixture is stored here
    await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'transport', amount: 4242 });
      return b;
    });
    expect((await getBlob()).categoryBudgets?.transport).toBe(4242);

    const out = await client.restoreRevision(good);
    expect(out.restoredFrom).toBe(good);
    // back to the pristine fixture (no stray transport budget)
    expect(await getBlob()).toEqual(fullFixture());
    // and the restore was recorded as a newer revision than the bad write
    expect(out.rev).toBeGreaterThan(good);
  });

  it('skips the save when a write changes nothing', async () => {
    const set = (b: ExportPayload) => {
      setCategoryBudget(b, { category: 'shopping', amount: 111 });
      return b;
    };
    await client.applyMutation(set);
    const rev = await currentRev();
    const again = await client.applyMutation(set);
    expect(again).toEqual({ rev, unchanged: true });
    expect(await currentRev()).toBe(rev);
  });

  it('attributes MCP writes and labels them with the fields they changed', async () => {
    const { rev } = await client.applyMutation(
      (b) => {
        setCategoryBudget(b, { category: 'shopping', amount: 321 });
        return b;
      },
      () => 'categoryBudgets.shopping',
    );
    const newest = (await client.listHistory()).revisions[0];
    expect(newest).toMatchObject({ rev, source: 'mcp', label: 'categoryBudgets.shopping', keys: ['categoryBudgets'] });
  });

  it('folds back-to-back UI saves into one revision but keeps every MCP write', async () => {
    const before = (await client.listHistory()).revisions.length;
    for (let i = 0; i < 3; i++) {
      const b = await getBlob();
      b.aiContext = `ui edit ${i}`;
      await fetch(`${BASE}/api/data`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
        body: JSON.stringify(b),
      });
    }
    // beforeEach's reseed was a UI save too, so the three edits fold into it.
    expect((await client.listHistory()).revisions.length).toBe(before);
    for (let i = 0; i < 3; i++) {
      await client.applyMutation((b) => {
        setCategoryBudget(b, { category: 'shopping', amount: 100 + i });
        return b;
      });
    }
    const { revisions } = await client.listHistory();
    expect(revisions.length).toBe(before + 3);
    expect(revisions.slice(0, 3).every((r) => r.source === 'mcp')).toBe(true);
    // The folded UI revision still knows everything the session changed.
    expect(revisions[3].keys).toContain('aiContext');
  });

  it('never folds an import into the editing session before it', async () => {
    const post = async (b: ExportPayload, source?: string) =>
      fetch(`${BASE}/api/data`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-data-rev': String(await currentRev()),
          ...(source ? { 'x-headroom-source': source } : {}),
        },
        body: JSON.stringify(b),
      });
    const edited = await getBlob();
    edited.aiContext = 'edited before import';
    await post(edited);
    const before = (await client.listHistory()).revisions;
    await post({ ...edited, aiContext: 'imported' }, 'import');
    const after = (await client.listHistory()).revisions;
    expect(after.length).toBe(before.length + 1);
    expect(after[0].source).toBe('import');
    // The pre-import state is still its own restore point.
    expect((await client.getHistoryRevision(after[1].rev)).content.aiContext).toBe('edited before import');
    // And a client can't claim a server-only source.
    await post({ ...edited, aiContext: 'spoof' }, 'bank-sync');
    expect((await client.listHistory()).revisions[0].source).toBe('ui');
  });

  it('rejects history POSTs without the app header (no cross-site form posts)', async () => {
    const rev = await currentRev();
    expect((await fetch(`${BASE}/api/history/${rev}/undo`, { method: 'POST' })).status).toBe(403);
    expect((await fetch(`${BASE}/api/history/${rev}/restore`, { method: 'POST' })).status).toBe(403);
  });

  it('marks a revision undoable only while the state before it is kept', async () => {
    const { revisions } = await client.listHistory();
    // The oldest kept revision's predecessor is gone, so it can only be restored.
    expect(revisions[revisions.length - 1].undoable).toBe(false);
    const { rev } = await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'health', amount: 77 });
      return b;
    });
    expect((await client.listHistory()).revisions[0]).toMatchObject({ rev, undoable: true });
  });

  it('undoes one change and keeps a later, unrelated edit', async () => {
    const { rev: budgetRev } = await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'transport', amount: 4242 });
      return b;
    });
    await client.applyMutation((b) => {
      b.aiContext = 'later edit';
      return b;
    });
    const out = await client.undoRevision(budgetRev);
    expect(out.keys).toEqual(['categoryBudgets']);
    const blob = await getBlob();
    expect(blob.categoryBudgets).toEqual(fullFixture().categoryBudgets);
    expect(blob.aiContext).toBe('later edit');
    expect((await client.listHistory()).revisions[0]).toMatchObject({ rev: out.rev, source: 'undo' });
  });

  it('refuses to undo a change that was edited again since, and writes nothing', async () => {
    const { rev: first } = await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'transport', amount: 1 });
      return b;
    });
    await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'transport', amount: 2 });
      return b;
    });
    const revBefore = await currentRev();
    await expect(client.undoRevision(first)).rejects.toThrow(/categoryBudgets\.transport/);
    expect(await currentRev()).toBe(revBefore);
  });

  it('undoes a bank-row delete: the row and its tombstone both come back out', async () => {
    const b0 = await getBlob();
    b0.dailyTransactions = [...b0.dailyTransactions, { id: 'eb-undo-1', date: '2026-06-20', description: 'Bank row', amount: 10, kind: 'expense' }];
    await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
      body: JSON.stringify(b0),
    });
    const { rev } = await client.applyMutation((b) => {
      deleteTransaction(b, { id: 'eb-undo-1' });
      return b;
    });
    expect((await getBlob()).dailyTransactions.some((t) => t.id === 'eb-undo-1')).toBe(false);
    await client.undoRevision(rev);
    const after = await getBlob();
    expect(after.dailyTransactions.some((t) => t.id === 'eb-undo-1')).toBe(true);
    expect(after.deletedBankIds).toEqual(fullFixture().deletedBankIds);
    expect(after.deletedBankTombstones).toEqual(fullFixture().deletedBankTombstones);
  });

  it('restoring a non-existent revision fails cleanly', async () => {
    await expect(client.restoreRevision(999999)).rejects.toThrow(/no stored revision/);
  });
});

describe('deleting a bank-imported transaction', () => {
  it('stays deleted through the server reconcile, also on later writes', async () => {
    const id = 'eb-abc12345-1';
    await client.applyMutation((b) => {
      b.dailyTransactions = [
        ...b.dailyTransactions,
        { id, date: '2026-06-11', description: 'Card purchase', amount: 300, kind: 'expense' },
      ];
      return b;
    });
    expect((await getBlob()).dailyTransactions.some((t) => t.id === id)).toBe(true);

    await client.applyMutation((b) => {
      deleteTransaction(b, { id });
      return b;
    });
    await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'health', amount: 500 });
      return b;
    });
    const after = await getBlob();
    expect(after.dailyTransactions.some((t) => t.id === id)).toBe(false);
    expect(after.deletedBankIds).toContain(id);
    expect(after.deletedBankTombstones?.some((t) => t.id === id)).toBe(true);
  });
});

describe('a legacy mortgage balance is migrated on read, and saved only by a write', () => {
  async function storeDrifted() {
    const drifted = fullFixture();
    drifted.assets.houseDebt = 2_700_000;
    // An old save: homeowner + transition hold their own copy, 2 500 000.
    Object.assign(drifted.homeowner!, { currentMortgageBalance: 2_500_000 });
    Object.assign(drifted.transition!, { currentMortgageBalance: 2_500_000 });
    await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
      body: JSON.stringify(drifted),
    });
  }

  it("getData shows the active mode's balance on assets.houseDebt", async () => {
    await storeDrifted();
    const { blob } = await client.getData();
    expect(blob.assets.houseDebt).toBe(2_500_000);
    expect(blob.homeowner).not.toHaveProperty('currentMortgageBalance');
    expect(blob.transition).not.toHaveProperty('currentMortgageBalance');
    // The read stored nothing.
    expect((await getBlob()).assets.houseDebt).toBe(2_700_000);
  });

  it('a write saves the migrated shape, as the app does on its next save', async () => {
    await storeDrifted();
    await client.applyMutation((b) => {
      setCategoryBudget(b, { category: 'transport', amount: 1800 });
      return b;
    });
    const stored = await getBlob();
    expect(stored.assets.houseDebt).toBe(2_500_000);
    expect(stored.homeowner).not.toHaveProperty('currentMortgageBalance');
    expect(stored.transition).not.toHaveProperty('currentMortgageBalance');
  });
});

describe('company model tools through the MCP protocol', () => {
  let mcp: Client;

  beforeAll(async () => {
    const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().server.connect(serverSide);
    mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(clientSide);
  });

  afterAll(async () => {
    await mcp?.close();
  });

  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text) as T;
  }
  const groupIds = async () =>
    (await call<{ model: { groups: { id: string }[] } }>('get_company_model', { view: 'model' })).model.groups.map((g) => g.id);

  // Compared with the stored blob, not the fixture: earlier tests leave bank rows
  // that the server's reconcile keeps through a reseed.
  it('a group added through MCP reads back, and undo action undo removes it again', async () => {
    const before = await getBlob();
    const added = await call<{ rev: number; changed: { field: string }[] }>('edit_company_model_rows', {
      action: 'create', company_group: { name: 'Juniors', kind: 'delivery', count: 3, avgGross: 600000, billablePct: 80, hourlyRate: 1000 },
    });
    const newId = added.changed[0].field.match(/groups\[(.+)\]/)![1];
    expect(await groupIds()).toEqual(['cg1', 'cg2', 'cg3', newId]);
    const stored = await getBlob();
    expect({ ...stored, companyModel: before.companyModel }).toEqual(before);

    const undone = await call<{ keys: string[] }>('undo', { action: 'undo', revision: { rev: added.rev } });
    expect(undone.keys).toEqual(['companyModel']);
    expect(await groupIds()).toEqual(['cg1', 'cg2', 'cg3']);
    expect(await getBlob()).toEqual(before);
  });

  it('a first write with no stored model reports the whole model, and undo removes it again', async () => {
    await client.applyMutation((b) => {
      delete b.companyModel;
      return b;
    });
    const before = await getBlob();
    const out = await call<{ rev: number; changed: { field: string; before: unknown }[] }>('edit_company_model', { action: 'update_model_settings', model_settings: { mode: 'advanced' } });
    expect(out.changed).toEqual([expect.objectContaining({ field: 'companyModel', before: null })]);
    expect((await getBlob()).companyModel?.mode).toBe('advanced');
    await call('undo', { action: 'undo', revision: { rev: out.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('edit_company_model quick_setup touches only companyModel, returns ranges, refuses after a hand edit, and undo reverts it', async () => {
    const before = await getBlob();
    const out = await call<{ rev: number }>('edit_company_model', { action: 'quick_setup', quick_setup: { answers: { totalFte: 30, nonBilling: 3, onBench: 1 }, uncertain: ['salary', 'rateAverage'], confirmReplace: true } });
    const stored = await getBlob();
    expect({ ...stored, companyModel: before.companyModel }).toEqual(before);
    expect(stored.companyModel?.quick?.uncertain).toEqual(['salary', 'rateAverage']);
    const s = await call<{ ranges: { guesses: number; drivers: { key: string }[] } }>('get_company_model', { view: 'model' });
    expect(s.ranges.guesses).toBe(2);
    expect(s.ranges.drivers).toHaveLength(2);

    const edit = await call<{ rev: number }>('edit_company_model_rows', { action: 'update', company_group: { id: 'kons', count: 10 } });
    const r = (await mcp.callTool({ name: 'edit_company_model', arguments: { action: 'quick_setup', quick_setup: { answers: { totalFte: 40 } } } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/confirmReplace/);
    await call('undo', { action: 'undo', revision: { rev: edit.rev } });

    await call('undo', { action: 'undo', revision: { rev: out.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('edit_company_model calibrate fits the stored accounts in one undoable write, and refuses after a hand edit', async () => {
    const before = await getBlob();
    await call('edit_company_model', { action: 'quick_setup', quick_setup: { uncertain: ['salary', 'typicalBillablePct'], confirmReplace: true } });
    // Made-up accounts: the setup's own numbers at a lower billable share and a higher salary.
    const blob = await getBlob();
    const truth = buildModelFromAnswers({ ...blob.companyModel!.quick!.answers, typicalBillablePct: 78, salaryLow: 900_000, salaryHigh: 1_200_000 }, blob.companyModel!);
    const r = calcCompany(truth, companyContext(blob), NEUTRAL_LEVERS);
    blob.companyModel = {
      ...blob.companyModel!,
      accounts: {
        orgnr: '999900003', name: 'Eksempel Konsulent AS', year: 2025, type: 'SELSKAP', currency: 'NOK',
        revenue: Math.round(r.revenue), operatingResult: Math.round(r.ebit), employees: 40, formCode: 'AS', naceCode: '62.020',
        hasParent: false, inGroup: false, fetchedAt: '2026-11-01T10:00:00.000Z',
      },
    };
    const put = await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
      body: JSON.stringify(blob),
    });
    expect(put.ok).toBe(true);
    const withAccounts = await getBlob();

    const out = await call<{ rev: number }>('edit_company_model', { action: 'calibrate', calibrate: {} });
    const stored = await getBlob();
    expect({ ...stored, companyModel: withAccounts.companyModel }).toEqual(withAccounts);
    expect(stored.companyModel!.quick!.answers.typicalBillablePct).toBeCloseTo(78, 0);
    expect(stored.companyModel!.accounts).toEqual({ ...withAccounts.companyModel!.accounts, fittedAt: expect.any(String), fitMoves: expect.any(Array) });
    await call('undo', { action: 'undo', revision: { rev: out.rev } });
    expect(await getBlob()).toEqual(withAccounts);

    // A bad org number is refused before any lookup.
    const bad = (await mcp.callTool({ name: 'edit_company_model', arguments: { action: 'calibrate', calibrate: { orgnr: '999900004' } } })) as { isError?: boolean; content: { text: string }[] };
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/not a valid organisation number/);

    await call('edit_company_model_rows', { action: 'update', company_group: { id: 'kons', count: 3 } });
    const edited = (await mcp.callTool({ name: 'edit_company_model', arguments: { action: 'calibrate', calibrate: {} } })) as { isError?: boolean; content: { text: string }[] };
    expect(edited.isError).toBe(true);
    expect(edited.content[0].text).toMatch(/changed by hand/);

    await reseed();
    expect(await getBlob()).toEqual(before);
  });

  it('simulate view company saves nothing', async () => {
    const before = await getBlob();
    const r0 = await currentRev();
    const sim = await call<{ saved: boolean; delta: { ebit: number } }>('simulate', { view: 'company', levers: { utilizationPp: -10 } });
    expect(sim.saved).toBe(false);
    expect(sim.delta.ebit).toBeLessThan(0);
    expect(await currentRev()).toBe(r0);
    expect(await getBlob()).toEqual(before);
  });
});

describe('bank tools through the MCP protocol', () => {
  let mcp: Client;

  beforeAll(async () => {
    const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().server.connect(serverSide);
    mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(clientSide);
  });

  afterAll(async () => {
    await mcp?.close();
  });

  async function callRaw(name: string, args: Record<string, unknown> = {}) {
    return (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  }
  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const r = await callRaw(name, args);
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text) as T;
  }
  const bankStatus = async () =>
    (await (await fetch(`${BASE}/api/bank/status`)).json()) as { autoSyncDaily: boolean; redirectUrl: string; syncLog: unknown[] };

  it('bank action set_auto_sync turns the daily sync on and off, and get_bank shows it', async () => {
    expect((await call<{ autoSyncDaily: boolean }>('get_bank')).autoSyncDaily).toBe(false);
    const logBefore = (await bankStatus()).syncLog.length;
    expect(await call('bank', { action: 'set_auto_sync', auto_sync: { enabled: true } })).toEqual({ ok: true, autoSyncDaily: true });
    // Turning it on starts the real schedule, whose first tick is due at once
    // (nothing ever synced). With no bank connected that tick is skipped: no
    // sync attempt, so no failed entry lands in the sync log.
    await new Promise((r) => setTimeout(r, 300));
    expect((await bankStatus()).syncLog.length).toBe(logBefore);
    expect((await bankStatus()).autoSyncDaily).toBe(true);
    expect((await call<{ autoSyncDaily: boolean }>('get_bank')).autoSyncDaily).toBe(true);
    expect(await call('bank', { action: 'set_auto_sync', auto_sync: { enabled: false } })).toEqual({ ok: true, autoSyncDaily: false });
    expect((await bankStatus()).autoSyncDaily).toBe(false);
  });

  it('the config route refuses a value that is not a boolean, and saves nothing', async () => {
    for (const bad of ['true', 1, null]) {
      const res = await fetch(`${BASE}/api/bank/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ autoSyncDaily: bad, redirectUrl: 'https://example.test/api/bank/callback' }),
      });
      expect(res.status).toBe(400);
    }
    const status = await bankStatus();
    expect(status.autoSyncDaily).toBe(false);
    expect(status.redirectUrl).toBe('');
  });

  it('bank action sync reports the server error when no bank is connected, and changes no data', async () => {
    const r0 = await currentRev();
    const r = await callRaw('bank', { action: 'sync' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/not linked/);
    expect(await currentRev()).toBe(r0);
  });

  it('bank action rename_account sets the label in the stored data, and undo action undo removes it again', async () => {
    const before = await getBlob();
    const out = await call<{ rev: number }>('bank', { action: 'rename_account', bank_account: { key: '1234.56.78901', name: 'Brukskonto' } });
    const after = await getBlob();
    expect(after.accountLabels).toEqual({ '1234.56.78901': 'Brukskonto' });
    expect({ ...after, accountLabels: before.accountLabels }).toEqual(before);
    await call('undo', { action: 'undo', revision: { rev: out.rev } });
    expect((await getBlob()).accountLabels).toEqual(before.accountLabels);
    expect((await callRaw('bank', { action: 'rename_account', bank_account: { key: 'nope', name: 'X' } })).isError).toBe(true);
  });

  it('get_bank shows the user\'s own name (label) next to the bank\'s name', async () => {
    // A fake connection, removed again at the end. The daily sync is off here,
    // so nothing tries to reach a bank.
    const sessionPath = join(dir, 'eb-session.json');
    writeFileSync(sessionPath, JSON.stringify({ connections: [{
      id: 'cccc3333-test', idPrefix: 'eb-cccc3333-', aspsp: 'Test Bank', session_id: 's',
      valid_until: new Date(Date.now() + 864e5).toISOString(), accounts: [{ uid: 'acc1', name: 'Brukskonto' }],
    }] }));
    try {
      type Status = { connections: { accounts: { key: string; label: string | null; name: string | null }[] }[] };
      const account = async () => (await call<Status>('get_bank')).connections[0].accounts[0];
      expect(await account()).toMatchObject({ key: 'cccc3333:acc1', label: null, name: 'Brukskonto' });
      const out = await call<{ rev: number }>('bank', { action: 'rename_account', bank_account: { key: 'cccc3333:acc1', name: 'Felles' } });
      expect(await account()).toMatchObject({ key: 'cccc3333:acc1', label: 'Felles', name: 'Brukskonto' });
      await call('undo', { action: 'undo', revision: { rev: out.rev } });
    } finally {
      rmSync(sessionPath, { force: true });
    }
  });
});

describe('budget tools through the MCP protocol', () => {
  let mcp: Client;

  beforeAll(async () => {
    const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().server.connect(serverSide);
    mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(clientSide);
  });

  afterAll(async () => {
    await mcp?.close();
  });

  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text) as T;
  }

  // Compared with the stored blob, not the fixture: earlier tests leave bank rows
  // that the server's reconcile keeps through a reseed.
  it('a savings transfer moved to a savings account reads back, touches only savings, and undo reverts it', async () => {
    const before = await getBlob();
    const r = await call<{ rev: number }>('edit_savings', { action: 'update', savings_transfer: { id: 's1', destinationKind: 'savingsAccount', savingsAccountId: 's1' } });
    const read = await call<{ savingsTransfers: { id: string; destinationKind: string; savingsAccountId?: string; lastPostedMonth?: string }[] }>('get_assets', { view: 'summary' });
    expect(read.savingsTransfers[0]).toMatchObject({ id: 's1', destinationKind: 'savingsAccount', savingsAccountId: 's1' });
    expect(read.savingsTransfers[0].lastPostedMonth).toMatch(/^\d{4}-\d{2}$/);
    const stored = await getBlob();
    expect({ ...stored, savings: before.savings }).toEqual(before);
    await call('undo', { action: 'undo', revision: { rev: r.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('null clears a fixed-expense category and a transaction category, and undo reverts both', async () => {
    const before = await getBlob();
    const fx = await call<{ rev: number }>('edit_budget', { action: 'update', fixed_expense: { id: 'f4', category: null, destinationKind: 'debt', debtId: 'd1' } });
    const tx = await call<{ rev: number }>('edit_transactions', { action: 'update', transaction: { id: 't1', category: null, segment: 'oneOff' } });
    const stored = await getBlob();
    const f4 = stored.fixedExpenses.find((e) => e.id === 'f4')!;
    expect(f4).toMatchObject({ destinationKind: 'debt', debtId: 'd1' });
    // A new link stamps the current month, so the first move is next month.
    expect(f4.lastPostedMonth).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    expect('category' in f4).toBe(false);
    const t1 = stored.dailyTransactions.find((t) => t.id === 't1')!;
    expect(t1.segment).toBe('oneOff');
    expect('category' in t1).toBe(false);
    await call('undo', { action: 'undo', revision: { rev: tx.rev } });
    await call('undo', { action: 'undo', revision: { rev: fx.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('an outlay leaves the spending, shows as open, is marked refunded, and undo reverts it', async () => {
    const before = await getBlob();
    const seg = await call<{ rev: number }>('edit_transactions', { action: 'update', transaction: { id: 't2', segment: 'outlay' } });
    type Spending = { byCategory: { category: string }[]; openOutlays: { total: number; rows: { id: string }[] } };
    const open = await call<Spending>('get_budget', { view: 'spending' });
    expect(open.openOutlays.rows.map((r) => r.id)).toEqual(['t2']);
    expect(open.openOutlays.total).toBe(before.dailyTransactions.find((t) => t.id === 't2')!.amount);
    await expect(call('edit_transactions', { action: 'mark_refunded', refund: { ids: ['t1'] } })).rejects.toThrow(/not an outlay/);
    const mark = await call<{ rev: number }>('edit_transactions', { action: 'mark_refunded', refund: { ids: ['t2'], month: '2026-06' } });
    const t2 = (await getBlob()).dailyTransactions.find((t) => t.id === 't2')!;
    expect(t2.outlayRefund).toEqual({ month: '2026-06', source: 'manual' });
    expect((await call<Spending>('get_budget', { view: 'spending' })).openOutlays).toEqual({ total: 0, rows: [] });
    await call('undo', { action: 'undo', revision: { rev: mark.rev } });
    await call('undo', { action: 'undo', revision: { rev: seg.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('owned companies: write through the server guard, count in net worth, undo', async () => {
    const before = await getBlob();
    const netBefore = (await call<{ netWorth: number }>('get_assets', { view: 'summary' })).netWorth;
    const made = await call<{ rev: number; changed: { field: string; after: { id: string } }[] }>('edit_companies', {
      action: 'create', owned_company: { name: 'Eksempel Holding AS', role: 'holding', equity: 400000, taxValue: 300000, ownedByMePct: 100 },
    });
    const id = made.changed[0].after.id;
    const view = await call<{ summary: { value: number; wealthTaxBase: number }; companies: { id: string }[] }>('get_companies', { view: 'structure' });
    expect(view.companies.map((c) => c.id)).toEqual([id]);
    expect(view.summary.value).toBe(400000);
    expect(view.summary.wealthTaxBase).toBe(240000);
    expect((await getBlob()).assets.companies).toEqual({ value: 400000, wealthShares: 300000, wealthOther: 0 });
    expect((await call<{ netWorth: number }>('get_assets', { view: 'summary' })).netWorth).toBe(netBefore + 400000);
    await expect(call('edit_companies', { action: 'set_ownership', company_ownership: { owner: id, company: id, pct: 10 } })).rejects.toThrow();
    await call('undo', { action: 'undo', revision: { rev: made.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('owned companies stored without the summary on assets still count in MCP net worth', async () => {
    const before = await getBlob();
    const netBefore = (await call<{ netWorth: number }>('get_assets', { view: 'summary' })).netWorth;
    // As data saved before the summary existed: companies, but no assets.companies.
    const old = { ...before, companies: {
      companies: [{ id: 'old-co', name: 'Eksempel AS', form: 'AS', role: 'other', equity: 250000 }],
      others: [], links: [{ owner: 'me', company: 'old-co', pct: 100 }],
    } };
    const res = await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
      body: JSON.stringify(old),
    });
    expect(res.ok).toBe(true);
    expect((await getBlob()).assets.companies).toBeUndefined();
    expect((await call<{ netWorth: number }>('get_assets', { view: 'summary' })).netWorth).toBe(netBefore + 250000);
    const back = await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
      body: JSON.stringify(before),
    });
    expect(back.ok).toBe(true);
  });

  it('edit_debts debt refuses an interestFreeUntil month outside 01-12', async () => {
    const before = await getBlob();
    await expect(call('edit_debts', { action: 'create', debt: {
      name: 'Sofa', type: 'consumer', balance: 1000, rate: 10, minPayment: 100, interestFreeUntil: '2027-13',
    } })).rejects.toThrow();
    expect(await getBlob()).toEqual(before);
  });

  it('allocation rows and month adjustments are listed by the read tools', async () => {
    await call('edit_savings', { action: 'update', savings_allocation: { id: 'a2', destinationKind: 'bufferAccount' } });
    await expect(call('edit_savings', { action: 'set_month_override', month_override: { month: '2098-13', amount: 0 } })).rejects.toThrow();
    await call('edit_savings', { action: 'set_month_override', month_override: { month: '2098-12', amount: 0 } });
    const read = await call<{ savingsAllocations: unknown[] }>('get_assets', { view: 'summary' });
    expect(read.savingsAllocations).toEqual([
      { id: 'a1', percent: 60, destinationKind: 'portfolio' },
      { id: 'a2', percent: 40, destinationKind: 'bufferAccount' },
    ]);
    const budget = await call<{ savingsMonthAdjustments: Record<string, number> }>('get_budget', { view: 'summary' });
    expect(budget.savingsMonthAdjustments).toEqual({ '2099-01': 1000, '2098-12': 0 });
  });
});

describe('salary tools through the MCP protocol', () => {
  let mcp: Client;

  beforeAll(async () => {
    const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().server.connect(serverSide);
    mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(clientSide);
  });

  afterAll(async () => {
    await mcp?.close();
  });

  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text) as T;
  }

  type SalaryRead = {
    jobs: { id: string; employer: string; role: string; startDate: string; endDate: string | null }[];
    salaryHistory: { jobId: string; grossAnnual: number; changeType: string }[];
    hoursSnapshots: { id: string; jobId?: string }[];
    taxCard: unknown;
    payday: number;
  };

  it('a new job ends the previous one, the read lists both with employer, and undo reverts it', async () => {
    const before = await getBlob();
    const r = await call<{ rev: number }>('edit_income', { action: 'create', job: { employer: 'Beta', role: 'Lead', startDate: '2099-03', initialSalary: 900000 } });
    const read = await call<SalaryRead>('get_income', { view: 'summary' });
    expect(read.jobs.map((j) => [j.employer, j.startDate, j.endDate])).toEqual([['Acme', '2020-01', '2099-02'], ['Beta', '2099-03', null]]);
    const beta = read.jobs[1];
    expect(read.salaryHistory.at(-1)).toMatchObject({ jobId: beta.id, grossAnnual: 900000, changeType: 'initial' });
    const stored = await getBlob();
    expect({ ...stored, jobs: before.jobs, salaries: before.salaries }).toEqual(before);
    await call('undo', { action: 'undo', revision: { rev: r.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('tax card, payday and payslips are written and read back', async () => {
    await call('edit_income', { action: 'set_tax_card', tax_card: { kind: 'table', table: '8000', period: 'week', year: 2026 } });
    await call('edit_income', { action: 'set_payday', payday: { day: 20 } });
    let read = await call<SalaryRead>('get_income', { view: 'summary' });
    expect(read.taxCard).toEqual({ kind: 'table', table: '8000', period: 'week', year: 2026 });
    expect(read.payday).toBe(20);
    await call('edit_income', { action: 'set_tax_card', tax_card: { kind: 'none' } });
    read = await call<SalaryRead>('get_income', { view: 'summary' });
    expect(read.taxCard).toBeNull();

    await expect(call('edit_income', { action: 'set_payslip', payslip: { month: '2099-13', net: 1 } })).rejects.toThrow();
    await call('edit_income', { action: 'set_payslip', payslip: { month: '2099-01', gross: 2000, net: 1500, tax: 500, base: 2000 } });
    const slips = await call<{ month: string; net: number; incomeOverride: number | null }[]>('get_income', { view: 'payslips' });
    expect(slips[0]).toEqual({ month: '2099-01', gross: 2000, net: 1500, tax: 500, base: 2000, incomeOverride: 1500 });
    expect(slips.map((s) => s.month)).toEqual(['2099-01', '2026-06']);
    const res = await call<{ refunds: { matched: unknown[]; unmatched: { ref: string; amount: number }[] } }>(
      'edit_income', { action: 'set_payslip', payslip: { month: '2099-01', gross: 2000, net: 1500, tax: 500, base: 2000, reimbursements: [{ ref: '1-2099', amount: 77.7 }] } },
    );
    expect(res.refunds).toEqual({ matched: [], unmatched: [{ ref: '1-2099', amount: 77.7 }] });
    const withLines = await call<{ month: string; reimbursements?: unknown }[]>('get_income', { view: 'payslips' });
    expect(withLines[0].reimbursements).toEqual([{ ref: '1-2099', amount: 77.7 }]);
    await call('delete_record', { kind: 'payslip', month: '2099-01' });
    const stored = await getBlob();
    expect(stored.payslips?.['2099-01']).toBeUndefined();
    expect(stored.monthlyIncomes?.['2099-01']).toBe(1500);
  });

  it('rows can be unassigned and assigned again; a fixed expense of 0 is refused', async () => {
    await call('edit_income', { action: 'update', hours_snapshot: { id: 'hs1', jobId: null } });
    let read = await call<SalaryRead>('get_income', { view: 'summary' });
    expect(read.hoursSnapshots[0].jobId).toBeUndefined();
    await call('edit_income', { action: 'update', hours_snapshot: { id: 'hs1', jobId: 'j1' } });
    read = await call<SalaryRead>('get_income', { view: 'summary' });
    expect(read.hoursSnapshots[0].jobId).toBe('j1');
    await expect(call('edit_budget', { action: 'create', fixed_expense: { name: 'Zero', amount: 0 } })).rejects.toThrow();
    await expect(call('edit_budget', { action: 'update', fixed_expense: { id: 'f1', amount: 0 } })).rejects.toThrow();
  });

  type PensionRead = {
    settings: { otpEmployerPct: number; ipsAnnualContribution: number; otpAutoPost: boolean; otpLastPostedMonth?: string; afpEligible: boolean };
    birthYearFromProfile: boolean;
    folketrygd: { beholdningIsEstimate: boolean; beholdningEstimate: number; delingstall: number };
    autoPost: { otp: { on: boolean; lastPostedMonth: string | null; monthly: number; blockedReason: string | null }; ips: { blockedReason: string | null } };
    balanceHistory: { month: string }[];
  };

  it('edit_pension writes the Pension page settings, get_pension reads them back, and undo reverts it', async () => {
    const before = await getBlob();
    const r = await call<{ rev: number }>('edit_pension', { otpEmployerPct: 6, afpEligible: true, otpAutoPost: true });
    const read = await call<PensionRead>('get_pension');
    expect(read.settings).toMatchObject({ otpEmployerPct: 6, afpEligible: true, otpAutoPost: true, otpLastPostedMonth: osloMonthKey() });
    expect(read.autoPost.otp).toMatchObject({ on: true, lastPostedMonth: osloMonthKey(), blockedReason: null });
    expect(read.autoPost.otp.monthly).toBeGreaterThan(0);
    expect(read.birthYearFromProfile).toBe(true);
    expect(read.folketrygd.beholdningIsEstimate).toBe(true);
    expect(read.folketrygd.delingstall).toBeGreaterThan(0);
    expect(read.balanceHistory.length).toBeGreaterThan(0);
    const stored = await getBlob();
    expect({ ...stored, pension: before.pension }).toEqual(before);
    // Out of the page's range, or the birth year the profile owns: refused, nothing saved.
    await expect(call('edit_pension', { otpEmployerPct: 11 })).rejects.toThrow();
    await expect(call('edit_pension', { birthYear: 1980 })).rejects.toThrow(/edit_settings action set_profile/);
    expect(await getBlob()).toEqual(stored);
    await call('undo', { action: 'undo', revision: { rev: r.rev } });
    expect(await getBlob()).toEqual(before);
  });
});

describe('monthly work through the MCP protocol', () => {
  let mcp: Client;

  beforeAll(async () => {
    const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().server.connect(serverSide);
    mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(clientSide);
  });

  afterAll(async () => {
    await mcp?.close();
  });

  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text) as T;
  }

  /** Store the stored blob with the buffer saving last posted `back` months ago. */
  async function storeDue(back: number): Promise<ExportPayload> {
    const blob = await getBlob();
    blob.savings[0].lastPostedMonth = addMonthsKey(osloMonthKey(), -back);
    const res = await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
      body: JSON.stringify(blob),
    });
    if (!res.ok) throw new Error(`store failed (${res.status})`);
    return getBlob();
  }

  it('dryRun reports the work and writes nothing', async () => {
    const before = await storeDue(1);
    const rev = await currentRev();
    const out = await call<{ dryRun: boolean; postings: { ruleId: string }[] }>('monthly_work', { action: 'run', run: { dryRun: true } });
    expect(out.dryRun).toBe(true);
    expect(out.postings.map((p) => p.ruleId)).toEqual(['s1']);
    expect(await currentRev()).toBe(rev);
    expect(await getBlob()).toEqual(before);
  });

  it('a run posts in one write, a second run changes nothing, and undo action undo restores the blob', async () => {
    const before = await storeDue(1);
    const read = await call<{ monthlyWorkDue: boolean; monthlyWorkReason?: string }>('get_overview');
    expect(read.monthlyWorkDue).toBe(true);
    expect(read.monthlyWorkReason).toMatch(/automatic transfer/);
    const out = await call<{ rev: number; postings: { balanceAfter: number }[]; changedFields: string[] }>('monthly_work', { action: 'run' });
    expect(out.postings).toEqual([expect.objectContaining({ balanceAfter: before.assets.bufferAccount + 2000 })]);
    expect(out.changedFields).toEqual(expect.arrayContaining(['assets', 'savings', 'netWorthHistory', 'balanceSnapshots']));
    expect((await getBlob()).assets.bufferAccount).toBe(before.assets.bufferAccount + 2000);
    for (const [tool, view] of [['get_overview', 'overview'], ['get_budget', 'summary'], ['get_budget', 'spending'], ['get_overview', 'questions']]) {
      expect(await call<{ monthlyWorkDue: boolean; questionsWaiting: boolean }>(tool, { view }))
        .toMatchObject({ monthlyWorkDue: false, questionsWaiting: false });
    }
    const again = await call<{ unchanged?: boolean }>('monthly_work', { action: 'run' });
    expect(again.unchanged).toBe(true);
    await call('undo', { action: 'undo', revision: { rev: out.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('a rule three months behind waits as a question, and monthly_work action answer_catch_up posts it', async () => {
    const before = await storeDue(3);
    await call('monthly_work', { action: 'run' });
    const q = await call<{ catchUps: { ruleId: string; monthsDue: number }[] }>('get_overview', { view: 'questions' });
    expect(q.catchUps).toEqual([expect.objectContaining({ ruleId: 's1', monthsDue: 3 })]);
    expect(q).toMatchObject({ monthlyWorkDue: false, questionsWaiting: true });
    expect((await getBlob()).assets.bufferAccount).toBe(before.assets.bufferAccount);
    await call('monthly_work', { action: 'answer_catch_up', catch_up: { ruleId: 's1', choice: 'one' } });
    expect((await getBlob()).assets.bufferAccount).toBe(before.assets.bufferAccount + 2000);
    expect((await call<{ catchUps: unknown[] }>('get_overview', { view: 'questions' })).catchUps).toEqual([]);
  });

  it('edit_pension refuses a posting setting while a posting is due, and allows it after monthly_work action run', async () => {
    await storeDue(1);
    await expect(call('edit_pension', { otpEmployerPct: 6 })).rejects.toThrow(/monthly_work action run/);
    await expect(call('edit_pension', { ipsAutoPost: true })).rejects.toThrow(/monthly_work action run/);
    await call('edit_pension', { otpBalance: 260000 });
    await call('monthly_work', { action: 'run' });
    await call('edit_pension', { otpEmployerPct: 6 });
    expect((await getBlob()).pension).toMatchObject({ otpBalance: 260000, otpEmployerPct: 6 });
  });

  it('a write that loses the rev race twice saves nothing', async () => {
    await storeDue(1);
    // Each attempt's read is made stale by a write that lands before its save.
    const script = `
      (async () => {
        const r = await fetch('${BASE}/api/data');
        const rev = r.headers.get('x-data-rev');
        const b = await r.json();
        b.aiContext = 'bumped ' + rev;
        const w = await fetch('${BASE}/api/data', { method: 'POST', headers: { 'content-type': 'application/json', 'x-data-rev': rev }, body: JSON.stringify(b) });
        if (!w.ok) process.exit(1);
      })();
    `;
    const bump = () => execFileSync(process.execPath, ['-e', script]);
    await expect(client.applyMutation((b) => {
      bump();
      runMonthlyWork(b, osloMonthKey());
      return b;
    })).rejects.toBeInstanceOf(client.RevConflictError);
    const stored = await getBlob();
    expect(stored.aiContext).toMatch(/^bumped /);
    expect(stored.savings[0].lastPostedMonth).toBe(addMonthsKey(osloMonthKey(), -1));
  });
});

describe('housing, goal and history tools through the MCP protocol', () => {
  let mcp: Client;

  beforeAll(async () => {
    const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().server.connect(serverSide);
    mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(clientSide);
  });

  afterAll(async () => {
    await mcp?.close();
  });

  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text) as T;
  }

  async function store(edit: (b: ExportPayload) => void): Promise<ExportPayload> {
    const blob = await getBlob();
    edit(blob);
    const res = await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
      body: JSON.stringify(blob),
    });
    if (!res.ok) throw new Error(`store failed (${res.status})`);
    return getBlob();
  }

  it('the Bolig page writes are read back by get_housing view mortgage and get_housing view home, and each undo reverts one', async () => {
    const before = await getBlob();
    const r1 = await call<{ rev: number }>('edit_mortgage', { action: 'update_mortgage', current_mortgage: { originalLoanAmount: 3100000, accountLabel: 'Boliglån', balanceAsOf: '2026-05' } });
    const r2 = await call<{ rev: number }>('edit_mortgage', { action: 'set_mode', housing_mode: { mode: 'transitioning' } });
    const r3 = await call<{ rev: number }>('edit_mortgage', { action: 'update_transition', transition: { agentFeePercent: 2, bridgeMonths: 4 } });
    const r4 = await call<{ rev: number }>('edit_mortgage', { action: 'set_capacity_overrides', capacity_overrides: { arslonn: 800000 } });
    const m = await call<{ currentLoan: object; sale: { settings: object; bridgeCost: number } }>('get_housing', { view: 'mortgage' });
    expect(m.currentLoan).toMatchObject({ originalLoanAmount: 3100000, accountLabel: 'Boliglån', balanceAsOf: '2026-05' });
    expect(m.sale.settings).toMatchObject({ agentFeePercent: 2, bridgeMonths: 4 });
    expect(m.sale.bridgeCost).toBeGreaterThan(0);
    const h = await call<{ housingMode: string; borrowingCapacity: { inputs: { grossAnnualIncome: number; overridden: { income: boolean } }; overrides: object } }>('get_housing');
    expect(h.housingMode).toBe('transitioning');
    expect(h.borrowingCapacity.inputs).toMatchObject({ grossAnnualIncome: 800000, overridden: { income: true } });
    expect(h.borrowingCapacity.overrides).toEqual({ arslonn: 800000, gjeld: null, egenkapital: null });
    await expect(call('edit_mortgage', { action: 'update_transition', transition: { nextHomeOwnershipPct: 101 } })).rejects.toThrow();
    for (const r of [r4, r3, r2, r1]) await call('undo', { action: 'undo', revision: { rev: r.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('a goal linked to a savings account, with notes cleared, is read back by get_savings', async () => {
    const before = await getBlob();
    type GoalsRead = { goals: { id: string; name: string; savingsAccountId: string | null; current: number; notes: string | null; deadline: string | null }[] };
    const r1 = await call<{ rev: number }>('edit_savings', { action: 'create', goal: { name: 'Car', target: 250000, source: 'savingsAccount', savingsAccountId: 's1', deadline: '2027-01', notes: 'new car' } });
    const car = (await call<GoalsRead>('get_savings')).goals.find((g) => g.name === 'Car')!;
    expect(car).toMatchObject({ savingsAccountId: 's1', current: 80000, notes: 'new car', deadline: '2027-01' });
    const r2 = await call<{ rev: number }>('edit_savings', { action: 'update', goal: { id: car.id, notes: null, deadline: null } });
    expect((await call<GoalsRead>('get_savings')).goals.find((g) => g.id === car.id)).toMatchObject({ notes: null, deadline: null });
    await expect(call('edit_savings', { action: 'create', goal: { name: 'X', target: 1, source: 'savingsAccount', savingsAccountId: 'nope' } })).rejects.toThrow(/no savings account/);
    await call('undo', { action: 'undo', revision: { rev: r2.rev } });
    await call('undo', { action: 'undo', revision: { rev: r1.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('edit_mortgage action set_bsu_used marks the BSU used and closed; a new BSU goal is then refused', async () => {
    await call('edit_mortgage', { action: 'set_bsu_used', bsu_used: { used: true } });
    const read = await call<{ assets: { bsu: number; bsuUsed?: boolean } }>('get_assets', { view: 'summary' });
    expect(read.assets).toMatchObject({ bsu: 0, bsuUsed: true });
    await expect(call('edit_savings', { action: 'create', goal: { name: 'BSU', target: 1, source: 'bsu' } })).rejects.toThrow(/BSU is used/);
    await call('edit_mortgage', { action: 'set_bsu_used', bsu_used: { used: false } });
    expect((await getBlob()).assets).toEqual({ ...fullFixture().assets, bsu: 0 });
  });

  type HistoryRead = { history: { month: string; recordedNetWorth: number | null; snapshot: { source: string; portfolio: number } | null }[] };

  it('a past month is backfilled, corrected, listed in history and deleted; this month is refused', async () => {
    const before = await getBlob();
    await call('edit_assets', { action: 'set_history_month', history_month: { month: '2026-05', portfolio: 480000 } });
    await call('edit_assets', { action: 'set_history_month', history_month: { month: '2026-05', bsu: 25000 } });
    const read = await call<HistoryRead>('get_assets', { view: 'summary' });
    expect(read.history.find((h) => h.month === '2026-05')).toMatchObject({ recordedNetWorth: 2130000, snapshot: { source: 'manual', portfolio: 480000, bsu: 25000 } });
    expect(read.history.find((h) => h.month === '2026-04')).toEqual({ month: '2026-04', recordedNetWorth: 2100000, snapshot: null, missing: ['debt'] });
    await expect(call('edit_assets', { action: 'set_history_month', history_month: { month: osloMonthKey() } })).rejects.toThrow(/before/);
    await call('delete_record', { kind: 'history_month', month: '2026-05' });
    expect(await getBlob()).toEqual(before);
  });

  it('delete_record kind all_history keeps only this month, and undo brings the rest back', async () => {
    const before = await getBlob();
    const r = await call<{ rev: number }>('delete_record', { kind: 'all_history', confirm: true });
    const stored = await getBlob();
    expect(stored.netWorthHistory).toEqual({});
    expect(stored.balanceSnapshots).toEqual({});
    await call('undo', { action: 'undo', revision: { rev: r.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('a due mortgage paydown blocks the balance and the mode until monthly_work action run posts it', async () => {
    await store((b) => {
      b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'f1' ? { ...e, destinationKind: 'mortgage' as const, lastPostedMonth: addMonthsKey(osloMonthKey(), -1) } : e));
    });
    await expect(call('edit_mortgage', { action: 'update_mortgage', current_mortgage: { balance: 2400000 } })).rejects.toThrow(/monthly_work action run/);
    await expect(call('edit_assets', { action: 'update_balances', balances: { houseDebt: 2400000 } })).rejects.toThrow(/monthly_work action run/);
    await expect(call('edit_mortgage', { action: 'set_mode', housing_mode: { mode: 'first_buyer' } })).rejects.toThrow(/monthly_work action run/);
    await call('edit_mortgage', { action: 'update_mortgage', current_mortgage: { accountLabel: 'Boliglån ung' } });
    await call('monthly_work', { action: 'run' });
    await call('edit_mortgage', { action: 'update_mortgage', current_mortgage: { balance: 2400000 } });
    await call('edit_mortgage', { action: 'set_mode', housing_mode: { mode: 'first_buyer' } });
    const stored = await getBlob();
    expect(stored.assets.houseDebt).toBe(2400000);
    expect(stored.housingMode).toBe('first_buyer');
  });
});

describe('settings tools through the MCP protocol', () => {
  let mcp: Client;

  beforeAll(async () => {
    const { createServer } = await import('./createServer'); // after HEADROOM_URL is set
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().server.connect(serverSide);
    mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(clientSide);
  });

  afterAll(async () => {
    await mcp?.close();
  });

  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text) as T;
  }

  type SettingsRead = {
    region: string; customTaxRatePct: number; automationEnabled: boolean; lang: string; displayCurrency: string;
    customCurrency: { code: string; rate: number } | null;
    assumptions: { savingsTargetPercent: number; growthReturnRate: number };
    employerCost: { config: { feriepengesatsPct: number }; billing: { solveFor: string; billedHourly: number | null }; salaryOverride: number | null };
    forecastScenarios: { a: { years: number | null }; b: { returnPct: number | null }; compareOn: boolean };
  };

  it('each settings tool is read back by get_settings, and undo reverts each one', async () => {
    const before = await getBlob();
    const r1 = await call<{ rev: number }>('edit_settings', { action: 'update_settings', settings: { region: 'generic', customTaxRatePct: 28, lang: 'en', customCurrency: { code: 'eur', rate: 0.085 } } });
    const r2 = await call<{ rev: number }>('edit_settings', { action: 'update_assumptions', assumptions: { savingsTargetPercent: 30, growthReturnRate: 6 } });
    const r3 = await call<{ rev: number }>('edit_company_model', { action: 'update_employer_cost', employer_cost: { feriepengesatsPct: 10.2, solveFor: 'margin', salaryOverride: 800000 } });
    const r4 = await call<{ rev: number }>('edit_settings', { action: 'update_forecast_scenarios', forecast_scenarios: { a: { years: 25 }, b: { returnPct: 5 }, compareOn: true } });
    const s = await call<SettingsRead>('get_settings');
    expect(s).toMatchObject({
      region: 'generic', customTaxRatePct: 28, automationEnabled: true, lang: 'en', displayCurrency: 'custom',
      customCurrency: { code: 'EUR', rate: 0.085 },
      assumptions: { savingsTargetPercent: 30, growthReturnRate: 6 },
      employerCost: { config: { feriepengesatsPct: 10.2 }, billing: { solveFor: 'margin' }, salaryOverride: 800000 },
      forecastScenarios: { a: { years: 25 }, b: { returnPct: 5 }, compareOn: true },
    });
    // The fixture's company model is Avansert: the switch stores nothing else.
    expect(s.employerCost.billing.billedHourly).toBeNull();
    expect((await call<{ solveFor: string }>('get_company_model', { view: 'employer_cost' })).solveFor).toBe('margin');
    // Out of the page's range or not offered by the page: refused, nothing saved.
    const stored = await getBlob();
    await expect(call('edit_settings', { action: 'update_assumptions', assumptions: { growthReturnRate: 31 } })).rejects.toThrow();
    await expect(call('edit_settings', { action: 'update_settings', settings: { region: 'no', customTaxRatePct: 20 } })).rejects.toThrow(/generic/);
    await expect(call('edit_settings', { action: 'update_forecast_scenarios', forecast_scenarios: { b: { extraMonthly: 1000 } } })).rejects.toThrow();
    expect(await getBlob()).toEqual(stored);
    for (const r of [r4, r3, r2, r1]) await call('undo', { action: 'undo', revision: { rev: r.rev } });
    expect(await getBlob()).toEqual(before);
  });

  it('a due transfer blocks the automation switch, the region, the savings target and the holiday-pay rate until monthly_work action run', async () => {
    const blob = await getBlob();
    blob.savings[0].lastPostedMonth = addMonthsKey(osloMonthKey(), -1);
    const res = await fetch(`${BASE}/api/data`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-data-rev': String(await currentRev()) },
      body: JSON.stringify(blob),
    });
    if (!res.ok) throw new Error(`store failed (${res.status})`);
    await expect(call('edit_settings', { action: 'update_settings', settings: { automationEnabled: false } })).rejects.toThrow(/monthly_work action run/);
    await expect(call('edit_settings', { action: 'update_settings', settings: { region: 'generic' } })).rejects.toThrow(/monthly_work action run/);
    await expect(call('edit_settings', { action: 'update_assumptions', assumptions: { savingsTargetPercent: 30 } })).rejects.toThrow(/monthly_work action run/);
    await expect(call('edit_company_model', { action: 'update_employer_cost', employer_cost: { feriepengesatsPct: 10.2 } })).rejects.toThrow(/monthly_work action run/);
    await call('edit_settings', { action: 'update_settings', settings: { lang: 'en' } });
    await call('monthly_work', { action: 'run' });
    await call('edit_settings', { action: 'update_settings', settings: { automationEnabled: false } });
    expect((await getBlob()).automationEnabled).toBe(false);
  });
});
