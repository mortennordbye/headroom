// The area format's rules, for every tool built from an area file: the schema
// (strict at every depth, one superRefine), the sizes, the registry against
// mapping.json, the tool + view/action names in mcp/ strings, and the guards
// per action. Writes run against a blob in memory, never a server.

import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';

// No call may reach a real server: an address where nothing listens, and every outside call below is mocked.
vi.hoisted(() => { process.env.HEADROOM_URL = 'http://127.0.0.1:9'; });
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ExportPayload } from '../../src/context/FinanceContext';
import type { BackfillResult } from '../../src/lib/bankBackfill';
import { addMonthsKey, osloMonthKey } from '../../src/lib/date';
import { fullFixture } from '../fixture';
import { BANK_ACCOUNT_KEY, BANK_CONNECTION_ID, GOLDEN_NOW, startData } from '../golden/cases';
import { TASKS, type Call } from '../eval/tasks';
import { companyContext } from '../derive';
import { createPlanTransfers, setupCompanyQuick } from '../mutations';
import { calcCompany, NEUTRAL_LEVERS, sanitizeCompanyModel } from '../../src/lib/company/companyCost';
import { buildModelFromAnswers, QUICK_DEFAULTS } from '../../src/lib/company/companySetup';

let blob: ExportPayload = structuredClone(fullFixture());
let marketOn = false;
/** The server's current rev: a write that changes the blob makes a new one, as the server does. */
let serverRev = 1;
/** What the server's bank sync does: by default it finds nothing new and keeps the rev. */
const nothingNew = (): { added: number; fetched: number; total: number; rev: number } => ({ added: 0, fetched: 0, total: 0, rev: serverRev });
let bankSync = nothingNew;
/** What the server's re-fetch of older rows does: by default nothing is missing. */
const nothingMissing = (): BackfillResult => ({ filled: [], uncertain: 0, cards: 0, banks: [], olderRows: { missing: 0, banks: [] }, dailyTransactions: blob.dailyTransactions, rev: serverRev, prevRev: serverRev });
let backfill = nothingMissing;
/** The bank status the server would give: one connection with one account (the golden start data's). */
const bankStatus = () => ({
  linked: true, autoSyncDaily: false, syncLog: [],
  connections: [{ id: BANK_CONNECTION_ID, aspsp: 'Demo Bank', accounts: [{ key: BANK_ACCOUNT_KEY, name: 'Brukskonto', currency: 'NOK' }], lastSync: null, daysLeft: 90, needsRelink: false }],
});
const history = { revisions: [{ rev: 3, ts: '2026-12-01T10:00:00.000Z', bytes: 1, source: 'mcp', label: 'goals', keys: ['goals'], undoable: true }], retentionDays: 90, minKept: 20, maxBytes: 1 };
vi.mock('../client', async (orig) => ({
  ...(await orig<typeof import('../client')>()),
  // As the real one: the build gets a copy, and a build that throws saves nothing.
  applyMutation: (mutate: (b: ExportPayload) => ExportPayload) => {
    const next = mutate(structuredClone(blob));
    if (JSON.stringify(next) === JSON.stringify(blob)) return Promise.resolve({ rev: serverRev, unchanged: true });
    blob = next;
    return Promise.resolve({ rev: ++serverRev });
  },
  getData: () => Promise.resolve({ blob: structuredClone(blob), rev: serverRev }),
  // Everything else that would reach the server or the internet.
  getInflation: () => Promise.resolve([]),
  getOccupationWage: () => Promise.resolve(null),
  getPolicyRate: () => Promise.resolve(4),
  getBrreg: () => Promise.reject(new Error('no network in this test')),
  getBankStatus: () => Promise.resolve(bankStatus()),
  setBankAutoSync: (enabled: boolean) => Promise.resolve({ ...bankStatus(), autoSyncDaily: enabled }),
  syncBank: () => Promise.resolve(bankSync()),
  backfillBank: () => Promise.resolve(backfill()),
  disconnectBank: () => Promise.resolve({ removed: 1, status: { ...bankStatus(), connections: [] } }),
  listHistory: () => Promise.resolve(history),
  getHistoryRevision: (rev: number) => Promise.resolve({ rev, ts: '2026-12-01T10:00:00.000Z', content: blob }),
  undoRevision: (rev: number) => Promise.resolve({ rev: 2, undid: rev, keys: ['goals'], skipped: [] }),
  restoreRevision: (rev: number) => Promise.resolve({ rev: 2, restoredFrom: rev }),
  getMarketStatus: () => Promise.resolve({ enabled: marketOn }),
  importMarketListings: (listings: unknown[]) => Promise.resolve({ added: listings.length, updated: 0, priceChanges: [] }),
  importMarketSales: (sales: unknown[]) => Promise.resolve({ added: sales.length, duplicates: 0 }),
  getMarketSales: () => Promise.resolve([]),
  getKvmpris: () => Promise.resolve(null),
}));

const { createServer } = await import('../createServer');
const { AREAS, INSTRUCTIONS } = await import('./index');
const { BASE_URL } = await import('../client');
const { DELETE_TOOL, allDeletes } = await import('./build');
const { planMonth } = await import('./monthlyWork');

const MCP_DIR = join(import.meta.dirname, '..');
const DESCRIPTION_MAX = 3600;
/** Set from the step 2 measurement (largest: edit_company_model, about 18 400 characters). */
const DEFINITION_MAX = 20_000;

interface MappingTool { name: string; old: { name: string }[] }
const MAPPING = JSON.parse(readFileSync(join(import.meta.dirname, 'mapping.json'), 'utf8')) as MappingTool[];

const AREA_TOOLS = AREAS.flatMap((a) => a.tools);
const AREA_NAMES = [...AREA_TOOLS.map((t) => t.name), DELETE_TOOL];
/** The tools that stay hidden until the user turns market data on. */
const OPT_IN = AREA_TOOLS.filter((t) => t.optIn).map((t) => t.name);
/** The views or actions of each area tool, and the delete kinds. */
const ENTRIES: Record<string, string[]> = Object.fromEntries([
  ...AREA_TOOLS.map((t) => [t.name, t.kind === 'read' ? t.views.map((v) => v.name) : t.kind === 'single' ? [] : [...(t.kinds?.length ? ['create', 'update'] : []), ...(t.actions ?? []).map((a) => a.name)]]),
  [DELETE_TOOL, allDeletes(AREAS).map((d) => d.name)],
]);

/** Every example call of the area files: each view, create, update, action and delete kind. */
function allExamples(): [string, Record<string, unknown>][] {
  const examples: [string, Record<string, unknown>][] = [];
  for (const t of AREA_TOOLS) {
    if (t.kind === 'read') for (const v of t.views) examples.push([t.name, { view: v.name, ...v.example }]);
    else if (t.kind === 'single') examples.push([t.name, t.example]);
    else {
      for (const k of t.kinds ?? []) examples.push([t.name, { action: 'create', [k.name]: k.example.create }], [t.name, { action: 'update', [k.name]: k.example.update }]);
      for (const a of t.actions ?? []) examples.push([t.name, { action: a.name, ...(a.object ? { [a.object]: a.example ?? {} } : {}) }]);
    }
  }
  for (const d of allDeletes(AREAS)) examples.push([DELETE_TOOL, { kind: d.name, ...d.example }]);
  return examples;
}

let mcp: Client;
let registered: string[];
/** Every tool as the client lists it with market data on; `listedByDefault` with it off. */
let listed: { name: string; description?: string; inputSchema: unknown; _meta?: Record<string, unknown> }[];
let listedByDefault: string[];

type Result = { isError?: boolean; content: { text: string }[] };
const call = async (name: string, args: Record<string, unknown>) => {
  const r = (await mcp.callTool({ name, arguments: args })) as Result;
  return { isError: !!r.isError, text: r.content.map((c) => c.text).join('\n') };
};

// The examples and the golden start data name months of their own, so the clock is the golden tests'.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(GOLDEN_NOW) }); });
afterAll(() => { vi.useRealTimers(); });

beforeAll(async () => {
  if (BASE_URL !== 'http://127.0.0.1:9') throw new Error(`the MCP client talks to ${BASE_URL}`);
  const { server, syncOptIn } = createServer();
  registered = Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  mcp = new Client({ name: 'areas-test', version: '1' });
  await mcp.connect(b);
  await syncOptIn();
  listedByDefault = (await mcp.listTools()).tools.map((t) => t.name);
  marketOn = true;
  await syncOptIn();
  listed = (await mcp.listTools()).tools;
});

describe('the area tools', () => {
  it('every JSON schema object has properties and additionalProperties: false, at every depth', () => {
    const bad: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (!node || typeof node !== 'object') return;
      const s = node as Record<string, unknown>;
      // The one loose object: the holdings import's account id → target record.
      if (path === 'import_data.holdings.targets') return;
      if (s.type === 'object' || s.properties) {
        if (!s.properties || Object.keys(s.properties).length === 0) bad.push(`${path}: no properties`);
        if (s.additionalProperties !== false) bad.push(`${path}: additionalProperties is not false`);
      }
      for (const [k, v] of Object.entries(s)) {
        if (k === 'properties') for (const [p, x] of Object.entries(v as object)) walk(x, `${path}.${p}`);
        else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}.${k}[${i}]`));
        else if (typeof v === 'object') walk(v, `${path}.${k}`);
      }
    };
    for (const name of AREA_NAMES) walk(listed.find((t) => t.name === name)?.inputSchema, name);
    expect(bad).toEqual([]);
    expect(listed.map((t) => t.name).sort(), 'the walk covers every listed tool').toEqual([...AREA_NAMES].sort());
  });

  it('descriptions and the server instructions stay under the limit; definitions under the measured size', () => {
    for (const name of AREA_NAMES) {
      const t = listed.find((x) => x.name === name)!;
      expect(t.description!.length, name).toBeLessThan(DESCRIPTION_MAX);
      expect(JSON.stringify(t).length, name).toBeLessThan(DEFINITION_MAX);
    }
    expect(INSTRUCTIONS.length).toBeLessThan(DESCRIPTION_MAX);
    expect(mcp.getInstructions()).toBe(INSTRUCTIONS);
  });

  it('every hint is set by hand, and the title too', () => {
    for (const name of AREA_NAMES) {
      const t = listed.find((x) => x.name === name) as { title?: string; annotations?: Record<string, unknown> };
      expect(t.title, name).toBeTruthy();
      for (const h of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) expect(typeof t.annotations?.[h], `${name} ${h}`).toBe('boolean');
    }
  });

  it('every registered tool is an area tool, every new tool of mapping.json is registered, and no old tool is left', () => {
    expect(registered.filter((n) => !AREA_NAMES.includes(n)), 'registered, but in no area file').toEqual([]);
    expect(AREA_NAMES.filter((n) => !registered.includes(n)), 'in an area file, but not registered').toEqual([]);
    expect([...AREA_NAMES].sort(), 'the tools of mapping.json').toEqual(MAPPING.map((t) => t.name).sort());
    const newNames = new Set(AREA_NAMES);
    const oldLeft = MAPPING.flatMap((t) => t.old.map((o) => o.name)).filter((n) => registered.includes(n) && !newNames.has(n));
    expect(oldLeft, 'old tools still registered').toEqual([]);
  });

  it('38 tools are registered; 36 are listed until the user turns market data on', () => {
    expect(registered).toHaveLength(38);
    expect(listedByDefault).toHaveLength(36);
    expect(OPT_IN.sort()).toEqual(['get_home_valuation', 'import_market_data']);
    expect(listedByDefault.filter((n) => OPT_IN.includes(n))).toEqual([]);
    expect(listed).toHaveLength(38);
  });

  it('_meta: alwaysLoad on the four tools of rule 13 only; disconnect_bank always asks the user', () => {
    const always = listed.filter((t) => t._meta?.['anthropic/alwaysLoad'] === true).map((t) => t.name).sort();
    expect(always).toEqual(['get_budget', 'get_overview', 'query_transactions', 'undo']);
    const asks = listed.filter((t) => t._meta?.['anthropic/requiresUserInteraction'] === true).map((t) => t.name);
    expect(asks).toEqual(['disconnect_bank']);
  });

  it('no action name is used by two tools', () => {
    const names = AREA_TOOLS.flatMap((t) => (t.kind === 'write' ? (t.actions ?? []).map((a) => a.name) : []));
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('every example parses against its tool', async () => {
    const examples = allExamples();
    for (const [tool, args] of examples) {
      blob = startData();
      const r = await call(tool, args);
      expect(r.text, `${tool} ${JSON.stringify(args)}`).not.toMatch(/Input validation error/);
    }
  });
});

/** No stored company model: the quick setup needs no confirmReplace on the untouched example. */
function withoutModel(b: ExportPayload): ExportPayload {
  delete b.companyModel;
  return b;
}

/** A quick setup, then made-up public accounts the fit can meet (as in mutations.test.ts). */
function withAccounts(b: ExportPayload): ExportPayload {
  setupCompanyQuick(b, { uncertain: ['salary'], confirmReplace: true });
  const truth = buildModelFromAnswers({ ...QUICK_DEFAULTS, typicalBillablePct: 80, salaryLow: 850_000, salaryHigh: 1_150_000 }, sanitizeCompanyModel(b.companyModel));
  const r = calcCompany(truth, companyContext(b), NEUTRAL_LEVERS);
  b.companyModel!.accounts = {
    orgnr: '999900003', name: 'Eksempel Konsulent AS', year: 2025, type: 'SELSKAP', currency: 'NOK',
    revenue: Math.round(r.revenue), operatingResult: Math.round(r.ebit), employees: 52, formCode: 'AS', naceCode: '62.020',
    hasParent: false, inGroup: false, fetchedAt: '2026-11-01T10:00:00.000Z',
  };
  return b;
}

/** A billed-hours row, which most users do not have. */
function withBilledHours(b: ExportPayload): ExportPayload {
  b.billedHours = [{ id: 'bh1', jobId: 'j1', periodMonth: '2026-11', hours: 120, rate: 1200 }];
  return b;
}

/** A gain review waits (after a posting into the portfolio). */
function withInsuranceSpend(b: ExportPayload): ExportPayload {
  b.dailyTransactions.push({ id: 'x1', date: '2026-12-03', description: 'Demo insurer', amount: 1200, category: 'insurance', kind: 'expense' });
  return b;
}

function withGainReview(b: ExportPayload): ExportPayload {
  b.assets.gainReviewMonth = osloMonthKey();
  b.assets.gainReviewAmount = 5000;
  return b;
}

/** Transfers made from the plan, then the plan changed, so monthly_work action sync_plan_amounts has something to bring in line. */
function withPlanTransfers(b: ExportPayload): ExportPayload {
  createPlanTransfers(b, planMonth(b));
  b.savingsAllocations = b.savingsAllocations!.map((a) => ({ ...a, percent: 50 }));
  return b;
}

describe('the superRefine on the top object', () => {
  const refused = async (tool: string, args: Record<string, unknown>, why: RegExp) => {
    blob = structuredClone(fullFixture());
    const before = structuredClone(blob);
    const r = await call(tool, args);
    expect(r.isError, JSON.stringify(args)).toBe(true);
    expect(r.text).toMatch(/Input validation error/);
    expect(r.text).toMatch(why);
    expect(blob).toEqual(before);
  };

  it('refuses fields at the top level', async () => {
    await refused('edit_companies', { action: 'create', name: 'Flat AS' }, /Unrecognized key/);
    await refused('edit_company_model_rows', { action: 'update', id: 'cg2', company_group: { id: 'cg2', count: 4 } }, /Unrecognized key/);
  });

  it('refuses two objects, an object the action does not take, and a missing object', async () => {
    await refused('edit_companies', { action: 'create', company_plan: { name: 'A' }, company_owner: { name: 'B' } }, /exactly one object/);
    await refused('edit_companies', { action: 'set_ownership', company_ownership: { owner: 'me', company: 'co-1', pct: 10 }, company_plan: { name: 'A' } }, /does not take company_plan/);
    await refused('edit_companies', { action: 'set_ownership', company_plan: { name: 'A' } }, /takes the object company_ownership/);
    await refused('edit_company_model', { action: 'calibrate', quick_setup: {} }, /does not take quick_setup/);
    await refused('edit_companies', { action: 'create' }, /exactly one object/);
  });

  it('create takes no id, update needs one, and each parses with its own shape', async () => {
    await refused('edit_companies', { action: 'create', company_plan: { id: 'p9', name: 'A' } }, /create takes no id/);
    await refused('edit_companies', { action: 'update', company_plan: { name: 'A' } }, /company_plan\.id/);
    await refused('edit_companies', { action: 'update', company_owner: { id: 'oo-1' } }, /company_owner\.name/);
    await refused('edit_company_model', { action: 'update_model_settings', model_settings: { hours: { sickPct: 5, typo: 1 } } }, /Unrecognized key/);
  });

  it('reads: refuses an argument the view does not take, and needs the ones it does', async () => {
    await refused('get_companies', { view: 'plans', planId: 'plan-1' }, /view plans does not take planId/);
    await refused('simulate', { view: 'what_if', extraMonthly: 1000 }, /view what_if needs mode/);
    await refused('simulate', { view: 'company', mode: 'prepay_vs_invest' }, /view company does not take mode/);
    await refused('get_companies', {}, /view/);
  });

  it('delete_record: refuses a key the kind does not take, and needs the ones it does', async () => {
    await refused(DELETE_TOOL, { kind: 'company_plan', id: 'p', planId: 'x' }, /kind company_plan does not take planId/);
    await refused(DELETE_TOOL, { kind: 'company_ownership', owner: 'me' }, /kind company_ownership needs company/);
    await refused(DELETE_TOOL, { kind: 'company_group' }, /needs id/);
  });

  it('money areas: a flat old-style call, a wrong or missing object, a create-only field on update and a loose inner key are refused', async () => {
    await refused('edit_budget', { action: 'set_category_budget', category: 'groceries', amount: 1 }, /Unrecognized key/);
    await refused('monthly_work', { action: 'create_plan_transfers', run: {} }, /does not take run/);
    await refused('edit_transactions', { action: 'add_rule' }, /takes the object rule/);
    await refused('edit_debts', { action: 'create', debt: { id: 'd9', name: 'X' } }, /create takes no id/);
    await refused('edit_savings', { action: 'update', savings_transfer: { id: 's1', bufferTargetAmount: 1000 } }, /Unrecognized key/);
    await refused('edit_savings', { action: 'set_buffer_earmarks', buffer_earmarks: { earmarks: [{ label: 'A', amount: 1, typo: 1 }] } }, /Unrecognized key/);
    await refused(DELETE_TOOL, { kind: 'rule', id: 'cr1' }, /kind rule needs type/);
    await refused(DELETE_TOOL, { kind: 'goal', id: 'g1', ids: ['g1'] }, /kind goal does not take ids/);
  });

  it('life areas: a flat old-style call, a wrong or missing object, a create-only field on update, a loose inner key and fields beside a one-action tool are refused', async () => {
    await refused('edit_mortgage', { action: 'set_mode', mode: 'homeowner' }, /Unrecognized key/);
    await refused('edit_income', { action: 'set_payslip' }, /takes the object payslip/);
    await refused('edit_income', { action: 'set_payday', payslip: { month: '2026-10', net: 1 } }, /does not take payslip/);
    await refused('edit_income', { action: 'create', job: { id: 'j9', employer: 'X', startDate: '2027-01' } }, /create takes no id/);
    await refused('edit_income', { action: 'update', job: { id: 'j1', initialSalary: 500000 } }, /Unrecognized key/);
    await refused('edit_income', { action: 'create', job: { employer: 'X', startDate: '2027-01', endDate: null } }, /job\.endDate/);
    await refused('edit_mortgage', { action: 'set_co_owners', co_owners: { coOwners: [{ name: 'A', ownershipPct: 10, share: 1 }] } }, /Unrecognized key/);
    await refused('edit_assets', { action: 'set_history_month', history_month: { month: '2026-03', assumptions: { typo: 1 } } }, /Unrecognized key/);
    const withActionField = { action: 'update', retirementAge: 70 };
    await refused('edit_pension', withActionField, /Unrecognized key/);
    await refused('edit_pension', { pension: { retirementAge: 70 } }, /Unrecognized key/);
    await refused(DELETE_TOOL, { kind: 'all_history' }, /kind all_history needs confirm/);
    await refused(DELETE_TOOL, { kind: 'history_month', id: '2026-06' }, /kind history_month does not take id/);
    await refused(DELETE_TOOL, { kind: 'payslip', month: '2026-13' }, /month/);
  });

  it('create takes every value its own shape takes, and update every value its shape takes, for every key in both shapes', async () => {
    // Probe values: strings of many forms and lengths, dates, numbers, booleans, null, empty lists and objects.
    const PROBES: unknown[] = [
      '', 'x', 'x'.repeat(250), 'x'.repeat(1500), '2027-01', '2027-01-15', '0570', '8100',
      -1, 0, 0.5, 1, 99, 101, 1_000_000, true, false, null, [], {},
    ];
    const bad: string[] = [];
    for (const t of AREA_TOOLS) {
      if (t.kind !== 'write') continue;
      for (const k of t.kinds ?? []) {
        for (const key of Object.keys(k.create).filter((x) => x in k.update)) {
          for (const [action, shape, example] of [['create', k.create, k.example.create], ['update', k.update, k.example.update]] as const) {
            for (const v of [...PROBES, (example as Record<string, unknown>)[key]]) {
              if (v === undefined || !shape[key].safeParse(v).success) continue;
              blob = startData();
              const r = await call(t.name, { action, [k.name]: { ...example, [key]: v } });
              if (/Input validation error/.test(r.text)) bad.push(`${t.name} ${action} ${k.name}.${key} = ${JSON.stringify(v).slice(0, 20)}`);
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
  }, 30_000); // one tool call per field and probe value: grows with every new field

  it('delete_record kind transaction: one id, or ids with confirm above 20', async () => {
    blob = startData();
    for (let i = 1; i <= 21; i++) blob.dailyTransactions.push({ id: `x${i}`, date: '2026-11-15', description: `Row ${i}`, amount: 10 * i, category: 'other', kind: 'expense' });
    const many = Array.from({ length: 21 }, (_, i) => `x${i + 1}`);
    const before = structuredClone(blob);
    const unconfirmed = await call(DELETE_TOOL, { kind: 'transaction', ids: many });
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.text).toMatch(/needs confirm: true/);
    const both = await call(DELETE_TOOL, { kind: 'transaction', id: 't1', ids: ['t2'] });
    expect(both.isError).toBe(true);
    expect(both.text).toMatch(/id or ids/);
    expect(blob).toEqual(before);
    const confirmed = await call(DELETE_TOOL, { kind: 'transaction', ids: many, confirm: true });
    expect(confirmed.isError, confirmed.text).toBe(false);
    expect(blob.dailyTransactions.some((t) => t.id.startsWith('x'))).toBe(false);
    const one = await call(DELETE_TOOL, { kind: 'transaction', id: 't1' });
    expect(one.isError, one.text).toBe(false);
    expect(blob.dailyTransactions.some((t) => t.id === 't1')).toBe(false);
  });

  it('takes a nested object sent as a JSON string, and the read default view', async () => {
    blob = structuredClone(fullFixture());
    const r = await call('edit_company_model_rows', { action: 'create', company_cost_line: JSON.stringify({ label: 'Travel', amount: 200000 }) });
    expect(r.isError, r.text).toBe(false);
    expect(blob.companyModel!.costs.some((c) => c.label === 'Travel' && c.amount === 200000)).toBe(true);
    const model = await call('get_company_model', {});
    expect(model.isError, model.text).toBe(false);
    expect(JSON.parse(model.text)).toHaveProperty('forYou');
  });

  it('takes an action\'s nested object sent as a JSON string', async () => {
    blob = startData();
    const r = await call('edit_companies', { action: 'set_ownership', company_ownership: JSON.stringify({ owner: 'me', company: 'co-ops', pct: 10 }) });
    expect(r.isError, r.text).toBe(false);
    expect(blob.companies!.links).toContainEqual({ owner: 'me', company: 'co-ops', pct: 10 });
  });

  it('only an action marked mayOmit may leave its object out', async () => {
    blob = withoutModel(startData());
    const quick = await call('edit_company_model', { action: 'quick_setup' });
    expect(quick.isError, quick.text).toBe(false);
    expect(blob.companyModel?.quick).toBeTruthy();
    blob = withAccounts(startData());
    const fit = await call('edit_company_model', { action: 'calibrate' });
    expect(fit.isError, fit.text).toBe(false);
    expect(blob.companyModel?.accounts?.fittedAt).toEqual(expect.any(String));
    blob = startData();
    const month = await call('monthly_work', { action: 'run' });
    expect(month.isError, month.text).toBe(false);
    // All fields optional, but the write needs some: the object is required, so the description does not call it optional.
    await refused('edit_company_model', { action: 'update_model_settings' }, /takes the object model_settings/);
    await refused('edit_company_model', { action: 'update_employer_cost' }, /takes the object employer_cost/);
    await refused('monthly_work', { action: 'resolve_gain_review' }, /takes the object gain_review/);
    const described = AREA_TOOLS.flatMap((t) => (t.kind === 'write' ? (t.actions ?? []).map((a) => [a, listed.find((x) => x.name === t.name)!.description!] as const) : []));
    for (const [a, text] of described) {
      if (a.object) expect(text.includes(`- ${a.name} (${a.object}, may be left out)`), a.name).toBe(!!a.mayOmit);
    }
  });

  it('shows the full inner schema of a nested object', () => {
    const t = listed.find((x) => x.name === 'edit_company_model_rows')!;
    const group = (t.inputSchema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties.company_group;
    expect(Object.keys(group.properties ?? {})).toEqual(expect.arrayContaining(['id', 'name', 'kind', 'count', 'avgGross']));
  });
});

describe('rows a read returns are taken back by the write', () => {
  it('get_savings bufferEarmarks (with active) back into edit_savings action set_buffer_earmarks', async () => {
    blob = startData();
    const stored = [{ id: 'em-1', label: 'Holiday pay', amount: 10000, until: '2027-06' }, { id: 'em-2', label: 'Dentist', amount: 3000 }];
    blob.assets.bufferEarmarks = structuredClone(stored);
    const read = JSON.parse((await call('get_savings', {})).text) as { bufferEarmarks: Record<string, unknown>[] };
    expect(read.bufferEarmarks.every((e) => typeof e.active === 'boolean')).toBe(true);
    const r = await call('edit_savings', { action: 'set_buffer_earmarks', buffer_earmarks: { earmarks: read.bufferEarmarks } });
    expect(r.isError, r.text).toBe(false);
    expect(blob.assets.bufferEarmarks).toEqual(stored);
  });

  it('get_pension settings.foreignPensions back into edit_pension', async () => {
    blob = startData();
    blob.pension!.foreignPensions = [
      { id: 'fp-1', name: '401(k)', country: 'USA', kind: 'account', amount: 400000, startAge: 65, growthRate: 5, payoutYears: 20, tax: 'percent', taxPct: 15, inWealthTax: true, currency: 'USD', foreignAmount: 40000 },
      { id: 'fp-2', name: 'State pension', country: 'UK', kind: 'income', amount: 6000, per: 'month', startAge: 67, tax: 'pension' },
    ];
    const stored = structuredClone(blob.pension!.foreignPensions);
    const read = JSON.parse((await call('get_pension', {})).text) as { settings: { foreignPensions: Record<string, unknown>[] } };
    const r = await call('edit_pension', { foreignPensions: read.settings.foreignPensions, retirementAge: 68 });
    expect(r.isError, r.text).toBe(false);
    expect(blob.pension!.foreignPensions).toEqual(stored);
    expect(JSON.parse(r.text)).not.toHaveProperty('warning');
    // A row left out is deleted, and the result says which.
    const one = JSON.parse((await call('edit_pension', { foreignPensions: [read.settings.foreignPensions[1]] })).text) as { warning?: string };
    expect(one.warning).toMatch(/removed: "401\(k\)" \(id fp-1\)/);
    expect(one.warning).not.toMatch(/State pension/);
  });

  it('a foreign pension row an import left without a name or country goes back as it is read', async () => {
    blob = startData();
    blob.pension!.foreignPensions = [{ id: 'fp-1', name: '', country: '', kind: 'income', amount: 6000, per: 'month', startAge: 67, tax: 'pension' }];
    const read = JSON.parse((await call('get_pension', {})).text) as { settings: { foreignPensions: Record<string, unknown>[] } };
    const r = await call('edit_pension', { foreignPensions: read.settings.foreignPensions.map((f) => ({ ...f, amount: 7000 })) });
    expect(r.isError, r.text).toBe(false);
    expect(blob.pension!.foreignPensions).toMatchObject([{ id: 'fp-1', name: '–', country: '–', amount: 7000 }]);
  });

  it('get_company_model model.owners and model.salaryTarget back into edit_company_model action update_model_settings', async () => {
    blob = startData();
    blob.companyModel!.owners = [
      { name: 'Demo Eier AS', pct: 60, kind: 'company', holdings: [{ name: 'Demo Søster AS', pct: 100 }] },
      { name: 'Demo Person', pct: 40, kind: 'person' },
    ];
    blob.companyModel!.salaryTarget = { gross: 900000, monthsOnAssignment: 3, market: [{ label: 'Demo survey', value: 850000 }] };
    const read = JSON.parse((await call('get_company_model', { view: 'model' })).text) as { model: Record<string, unknown> };
    const r = await call('edit_company_model', { action: 'update_model_settings', model_settings: { owners: read.model.owners, salaryTarget: read.model.salaryTarget } });
    expect(r.text).not.toMatch(/Input validation error/);
    expect(r.isError, r.text).toBe(false);
  });

  it('get_company_model model.groups and model.costs back into simulate view company', async () => {
    blob = startData();
    const read = JSON.parse((await call('get_company_model', { view: 'model' })).text) as { model: { groups: unknown[]; costs: unknown[] } };
    expect(read.model.groups.length).toBeGreaterThan(0);
    const r = await call('simulate', { view: 'company', groups: read.model.groups, costs: read.model.costs });
    expect(r.isError, r.text).toBe(false);
  });
});

describe('rows the life-area reads return are taken back by the write', () => {
  it('get_housing view mortgage ownership.coOwners back into edit_mortgage action set_co_owners', async () => {
    blob = startData();
    const stored = [{ id: 'coo-1', name: 'Partner', ownershipPct: 30, debtSharePct: 20, spouse: true as const, since: '2020-01' }];
    blob.assets.coOwners = structuredClone(stored);
    const read = JSON.parse((await call('get_housing', { view: 'mortgage' })).text) as { ownership: { coOwners: unknown[] } };
    const r = await call('edit_mortgage', { action: 'set_co_owners', co_owners: { coOwners: read.ownership.coOwners } });
    expect(r.isError, r.text).toBe(false);
    expect(blob.assets.coOwners).toEqual(stored);
  });

  it('says that an interest part does nothing until the spouse is marked', async () => {
    blob = startData();
    const row = { id: 'coo-1', name: 'Partner', ownershipPct: 50, since: '2020-01' };
    blob.assets.coOwners = [row];
    const first = JSON.parse((await call('edit_settings', { action: 'set_profile', profile: { civilStatus: 'married', interestSharePct: 80 } })).text) as { warning?: string };
    expect(first.warning).toMatch(/no co-owner is marked as the spouse/);
    // Read back: the stored part, and that it is not used.
    const profile = async () => (JSON.parse((await call('get_overview', { view: 'overview' })).text) as { profile: Record<string, unknown> }).profile;
    expect(await profile()).toMatchObject({ interestSharePct: 80, interestShareUsed: false });
    const marked = JSON.parse((await call('edit_mortgage', { action: 'set_co_owners', co_owners: { coOwners: [{ ...row, spouse: true }] } })).text) as object;
    expect(marked).not.toHaveProperty('warning');
    expect(await profile()).toMatchObject({ interestSharePct: 80, interestShareUsed: true });
    const unmarked = JSON.parse((await call('edit_mortgage', { action: 'set_co_owners', co_owners: { coOwners: [row] } })).text) as { warning?: string };
    expect(unmarked.warning).toMatch(/no co-owner is marked/);
  });

  it('get_history view history_gaps debts (with name and level) back into edit_assets action fill_history', async () => {
    blob = startData();
    const read = JSON.parse((await call('get_history', { view: 'history_gaps' })).text) as { groups: unknown[] };
    const [group] = read.groups as { from: string; to: string; debts: Record<string, unknown>[] }[];
    const r = await call('edit_assets', { action: 'fill_history', history_fill: { from: group.from, to: group.to, debts: group.debts, totalHasDebt: false } });
    expect(r.isError, r.text).toBe(false);
    expect(blob.balanceSnapshots!['2026-06'].debts).toHaveLength(group.debts.length);
  });

  it('get_assets view summary history savingsAccounts and debts (with name) back into edit_assets action set_history_month', async () => {
    blob = startData();
    blob.balanceSnapshots!['2026-06'].debts = structuredClone(blob.debts);
    const read = JSON.parse((await call('get_assets', { view: 'summary' })).text) as {
      history: { month: string; snapshot: { savingsAccounts: { name?: string }[]; debts: { name?: string }[] } | null }[];
    };
    const june = read.history.find((h) => h.month === '2026-06')!.snapshot!;
    expect(june.debts.length).toBeGreaterThan(0);
    expect(june.savingsAccounts.length).toBeGreaterThan(0);
    expect([...june.debts, ...june.savingsAccounts].every((d) => typeof d.name === 'string')).toBe(true);
    const before = structuredClone(blob.balanceSnapshots!['2026-06']);
    const r = await call('edit_assets', { action: 'set_history_month', history_month: { month: '2026-06', savingsAccounts: june.savingsAccounts, debts: june.debts } });
    expect(r.isError, r.text).toBe(false);
    expect(blob.balanceSnapshots!['2026-06'].debts).toEqual(before.debts);
    expect(blob.balanceSnapshots!['2026-06'].assets.savingsAccounts).toEqual(before.assets.savingsAccounts);
  });

  it('get_income view payslips reimbursements back into edit_income action set_payslip', async () => {
    blob = startData();
    blob.payslips!['2026-06'] = { ...blob.payslips!['2026-06'], reimbursements: [{ ref: '12-2026', amount: 450 }] };
    const read = JSON.parse((await call('get_income', { view: 'payslips' })).text) as { month: string; net: number; reimbursements?: unknown[] }[];
    const june = read.find((p) => p.month === '2026-06')!;
    const r = await call('edit_income', { action: 'set_payslip', payslip: { month: june.month, net: june.net, reimbursements: june.reimbursements } });
    expect(r.isError, r.text).toBe(false);
    expect(blob.payslips!['2026-06'].reimbursements).toEqual([{ ref: '12-2026', amount: 450 }]);
  });
});

describe('rows a read returns are taken back by the write', () => {
  it('query_transactions view rules (type, id) into delete_record kind rule', async () => {
    blob = startData();
    const { rules } = JSON.parse((await call('query_transactions', { view: 'rules' })).text) as { rules: { type: string; id: string; match: string }[] };
    expect(rules.map((r) => r.type).sort()).toEqual(['category', 'label', 'transfer']);
    for (const { type, id } of rules) {
      const r = await call(DELETE_TOOL, { kind: 'rule', type, id });
      expect(r.isError, `${type} ${id}: ${r.text}`).toBe(false);
    }
    expect([...(blob.categoryRules ?? []), ...(blob.labelRules ?? []), ...(blob.transferRules ?? [])]).toEqual([]);
  });

  it('query_transactions view templates rows into edit_transactions action update transaction_template', async () => {
    blob = startData();
    const { templates } = JSON.parse((await call('query_transactions', { view: 'templates' })).text) as { templates: Record<string, unknown>[] };
    expect(templates.length).toBeGreaterThan(0);
    const before = structuredClone(blob.recurringTemplates);
    for (const row of templates) {
      const r = await call('edit_transactions', { action: 'update', transaction_template: row });
      expect(r.text, JSON.stringify(row)).not.toMatch(/Input validation error/);
      expect(r.isError, `${JSON.stringify(row)}: ${r.text}`).toBe(false);
    }
    expect(blob.recurringTemplates).toEqual(before);
  });

  it('get_settings back into edit_settings: settings, assumptions and forecastScenarios', async () => {
    blob = startData();
    // The flat rate is taken only in region "generic" (the app's slider stores whole percent; the fixture's 37.84 is no value the app makes).
    blob.region = 'generic';
    blob.customTaxRatePct = 30;
    const read = JSON.parse((await call('get_settings', {})).text) as Record<string, unknown> & { assumptions: unknown; forecastScenarios: unknown };
    const { region, customTaxRatePct, automationEnabled, lang, displayCurrency, nokToUsd } = read;
    const settings = await call('edit_settings', { action: 'update_settings', settings: { region, customTaxRatePct, automationEnabled, lang, displayCurrency, nokToUsd } });
    expect(settings.isError, settings.text).toBe(false);
    const assumptions = await call('edit_settings', { action: 'update_assumptions', assumptions: read.assumptions });
    expect(assumptions.isError, assumptions.text).toBe(false);
    const scenarios = await call('edit_settings', { action: 'update_forecast_scenarios', forecast_scenarios: read.forecastScenarios });
    expect(scenarios.isError, scenarios.text).toBe(false);
  });

  it('get_bank keys and ids into bank action rename_account and disconnect_bank; get_history revs into undo', async () => {
    blob = startData();
    const bank = JSON.parse((await call('get_bank', {})).text) as { connections: { id: string; accounts: { key: string }[] }[] };
    const renamed = await call('bank', { action: 'rename_account', bank_account: { key: bank.connections[0].accounts[0].key, name: 'Felles' } });
    expect(renamed.isError, renamed.text).toBe(false);
    const gone = await call('disconnect_bank', { id: bank.connections[0].id, confirm: true });
    expect(gone.isError, gone.text).toBe(false);
    const { revisions } = JSON.parse((await call('get_history', { view: 'revisions' })).text) as { revisions: { rev: number }[] };
    const undone = await call('undo', { action: 'undo', revision: { rev: revisions[0].rev } });
    expect(undone.isError, undone.text).toBe(false);
  });
});

describe('bank action fill_older_rows', () => {
  afterEach(() => { backfill = nothingMissing; });

  it('says how many rows were filled in, how many now are transfers, and the one rev to undo', async () => {
    blob = startData();
    serverRev = 50;
    const own = { account: BANK_ACCOUNT_KEY, accountNumber: '12345678903' };
    blob.dailyTransactions.push(
      { id: 'eb-demo-s', date: '2026-12-01', description: 'Interest', amount: 5, kind: 'income', account: 'a1b2c3d4:acc-2', accountNumber: '12345678911' },
      { id: 'eb-demo-m', date: '2026-02-01', description: 'Move', amount: 900, kind: 'expense', ...own, counterpartyAccountNumber: '12345678911' },
      { id: 'eb-demo-old', date: '2024-02-01', description: 'Shop', amount: 90, kind: 'expense' },
    );
    backfill = () => ({
      filled: [{ id: 'eb-demo-m', fields: ['account', 'accountNumber', 'counterpartyAccountNumber'] }], uncertain: 2, cards: 3,
      banks: [{ bank: 'Demo Bank', status: 'ok', from: '2026-01-02', older: 1, retryAt: null }], olderRows: { missing: 1, banks: [] }, dailyTransactions: blob.dailyTransactions, rev: 51, prevRev: 50,
    });
    expect(JSON.parse((await call('bank', { action: 'fill_older_rows' })).text)).toEqual({
      ok: true, filled: 1, nowTransfers: 1, uncertain: 2, leftForCard: 3, stillMissing: 1, banks: [{ bank: 'Demo Bank', status: 'ok', from: '2026-01-02', older: 1, retryAt: null }],
      rev: 51, undo: 'undo action undo with rev 51 takes all of it back',
    });
  });

  it('names no rev to undo when nothing changed', async () => {
    expect(JSON.parse((await call('bank', { action: 'fill_older_rows' })).text)).toMatchObject({ filled: 0, undo: 'no row changed: nothing to undo' });
  });
});

describe('bank action sync: the result names only the revs this sync made', () => {
  afterEach(() => { bankSync = nothingNew; });
  type SyncOut = { rev: number; bankRowsStored: boolean; rowsCategorized: number; categorizeRev: number | null; undo: string };
  /** A bank row as the server stores it: no category yet. */
  const bankRow = (id: string) => ({ id, date: '2026-12-01', description: 'REMA 1000 DEMO', amount: 250, kind: 'expense', account: BANK_ACCOUNT_KEY, source: 'bank' });
  const sync = async () => {
    const r = await call('bank', { action: 'sync' });
    expect(r.isError, r.text).toBe(false);
    return JSON.parse(r.text) as SyncOut;
  };
  const storeRows = (ids: string[]) => () => {
    (blob.dailyTransactions as unknown[]).push(...ids.map(bankRow));
    return { added: ids.length, fetched: ids.length, total: blob.dailyTransactions.length, rev: ++serverRev };
  };

  it('(a) new bank rows and their categories: two new revs, both named for undo', async () => {
    blob = startData();
    serverRev = 10;
    bankSync = storeRows(['eb-demo-1']);
    const out = await sync();
    expect(out).toMatchObject({ rev: 11, bankRowsStored: true, rowsCategorized: 1, categorizeRev: 12 });
    expect(out.undo).toBe('undo action undo with rev 12 reverts the categories, then with rev 11 the bank rows');
    expect(blob.dailyTransactions.find((t) => t.id === 'eb-demo-1')?.category).toBeTruthy();
  });

  it('(b) nothing new from the bank, but rows an earlier sync stored get categories: only the categories\' rev', async () => {
    blob = startData();
    // The nightly sync stored a row as rev 20; this sync finds nothing new and keeps rev 20.
    (blob.dailyTransactions as unknown[]).push(bankRow('eb-nightly-1'));
    serverRev = 20;
    bankSync = () => ({ added: 0, fetched: 3, total: blob.dailyTransactions.length, rev: serverRev });
    const out = await sync();
    expect(out).toMatchObject({ rev: 20, bankRowsStored: false, rowsCategorized: 1, categorizeRev: 21 });
    expect(out.undo).toBe('the sync stored no bank rows (rev 20 is not a change of this sync); undo action undo with rev 21 reverts the categories');
    expect(out.undo).not.toMatch(/with rev 20/);
  });

  it('(c) nothing new and nothing to categorize: nothing to undo', async () => {
    blob = startData();
    serverRev = 30;
    bankSync = () => ({ added: 0, fetched: 0, total: blob.dailyTransactions.length, rev: serverRev });
    const before = structuredClone(blob);
    const out = await sync();
    expect(out).toMatchObject({ rev: 30, bankRowsStored: false, rowsCategorized: 0, categorizeRev: null });
    expect(out.undo).toBe('the sync stored no bank rows (rev 30 is not a change of this sync) and the categorizer changed nothing: nothing to undo');
    expect(blob).toEqual(before);
    expect(serverRev).toBe(30);
  });

  it('(d) new bank rows the categorizer leaves as they are: only the bank rows\' rev', async () => {
    blob = startData();
    serverRev = 40;
    bankSync = () => {
      (blob.dailyTransactions as unknown[]).push({ ...bankRow('eb-demo-2'), category: 'groceries', categorySource: 'manual' });
      return { added: 1, fetched: 1, total: blob.dailyTransactions.length, rev: ++serverRev };
    };
    const out = await sync();
    expect(out).toMatchObject({ rev: 41, bankRowsStored: true, rowsCategorized: 0, categorizeRev: null });
    expect(out.undo).toBe('the categorizer changed nothing; undo action undo with rev 41 reverts the bank rows');
  });
});

describe('examples give away no eval answer', () => {
  const oracleCalls = TASKS.flatMap((t) => t.oracle.filter((o): o is Call => typeof o !== 'function'));
  const prompts = TASKS.flatMap((t) => (Array.isArray(t.prompt) ? t.prompt : [t.prompt]));
  /** Names, labels and other free text an example writes. */
  const names = (v: unknown, out: string[] = []): string[] => {
    if (Array.isArray(v)) v.forEach((x) => names(x, out));
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (['name', 'label', 'description', 'match', 'employer', 'role', 'address', 'ref', 'notes', 'accountLabel', 'text'].includes(k) && typeof x === 'string') out.push(x);
        else names(x, out);
      }
    }
    return out;
  };

  it('no example (the descriptions\' included) is an oracle call, deletes the same record, or names a record from a prompt', () => {
    const shown = listed.filter((t) => AREA_NAMES.includes(t.name))
      .map((t) => [t.name, JSON.parse(/\nExample: (.*)$/.exec(t.description!)![1]) as Record<string, unknown>] as const);
    const bad: string[] = [];
    for (const [tool, args] of [...allExamples(), ...shown]) {
      const at = `${tool} ${JSON.stringify(args)}`;
      // A read view called with no argument has one possible call, so it tells nothing.
      const bareRead = AREA_TOOLS.some((t) => t.name === tool && t.kind === 'read') && Object.keys(args).every((k) => k === 'view');
      if (!bareRead && oracleCalls.some((o) => o.name === tool && isDeepStrictEqual(o.args ?? {}, args))) bad.push(`${at}: an oracle call`);
      // The same record: the same kind and the same keys that name it (id, month, ...).
      const sameRecord = (o: Record<string, unknown>) => o.kind === args.kind && ['id', 'ids', 'month', 'type', 'owner', 'company', 'key'].every((k) => isDeepStrictEqual(o[k], args[k]));
      if (tool === DELETE_TOOL && oracleCalls.some((o) => o.name === DELETE_TOOL && sameRecord(o.args ?? {}))) bad.push(`${at}: an oracle delete`);
      for (const n of names(args)) {
        const re = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (prompts.some((p) => re.test(p))) bad.push(`${at}: "${n}" is in an eval prompt`);
      }
    }
    expect(bad).toEqual([]);
  });
});

/** A manual 2026-05 month next to the start data's 2026-06, so a history_month delete has one that is no eval answer. */
function withManualMay(b: ExportPayload): ExportPayload {
  b.balanceSnapshots!['2026-05'] = structuredClone(b.balanceSnapshots!['2026-06']);
  return b;
}

/** A savings transfer last posted three months ago: a catch-up question waits. */
function waiting(prepare: (b: ExportPayload) => ExportPayload = (b) => b): ExportPayload {
  const b = prepare(startData());
  b.savings[0].lastPostedMonth = addMonthsKey(osloMonthKey(), -3);
  return b;
}

/** A savings transfer last posted last month: a posting is due now. */
function due(): ExportPayload {
  const b = startData();
  b.savings[0].lastPostedMonth = addMonthsKey(osloMonthKey(), -1);
  return b;
}

/** The view, action or kind of a call, as `<tool> action <name>` (or kind). */
const entryOf = (tool: string, args: Record<string, unknown>) => (tool === DELETE_TOOL ? `${tool} kind ${String(args.kind)}` : `${tool} action ${String(args.action)}`);

describe('guards stay per action', () => {
  it('only the actions that change what posts wait for the catch-up; every other action runs', async () => {
    // The golden start data has the records the examples name (companies, owners, plan, f2, t2, g2, s1, a1, d2, j1, r1, sh1, ...).
    // What some actions need to run: an untouched model; a quick setup with accounts; a gain review; plan-made transfers; a manual month.
    const PREPARE: Record<string, (b: ExportPayload) => ExportPayload> = {
      'edit_company_model action quick_setup': withoutModel,
      'edit_company_model action calibrate': withAccounts,
      'monthly_work action resolve_gain_review': withGainReview,
      'monthly_work action sync_plan_amounts': withPlanTransfers,
      'delete_record kind history_month': withManualMay,
      'edit_income action update': withBilledHours,
      'delete_record kind billed_hours': withBilledHours,
      'edit_residences action complete_move': (b) => ({ ...b, housingMode: 'transitioning' }),
      'edit_budget action dismiss_suggestion': withInsuranceSpend,
    };
    // The examples whose change waits for the catch-up (a new housing mode, the BSU mark, a completed move, a history fill from today's balances): refused while it waits, saved once nothing waits.
    const WAITS = new Set(['edit_mortgage action set_mode', 'edit_mortgage action set_bsu_used', 'edit_residences action complete_move', 'edit_assets action fill_history']);
    const calls = allExamples().filter(([tool]) => tool === DELETE_TOOL || AREA_TOOLS.some((t) => t.name === tool && t.kind !== 'read'));
    for (const [tool, args] of calls) {
      const entry = entryOf(tool, args);
      blob = waiting(PREPARE[entry]);
      const r = await call(tool, args);
      if (WAITS.has(entry)) {
        expect(r.isError, `${entry} runs while a catch-up waits`).toBe(true);
        expect(r.text).toMatch(/monthly_work action run/);
        blob = (PREPARE[entry] ?? ((b: ExportPayload) => b))(startData());
        const settled = await call(tool, args);
        expect(settled.isError, `${tool} ${JSON.stringify(args)}: ${settled.text}`).toBe(false);
      } else {
        expect(r.isError, `${tool} ${JSON.stringify(args)}: ${r.text}`).toBe(false);
      }
    }
    // The guards of the other actions, with a change that waits: refused while a catch-up waits, nothing saved.
    const holdingsFile = { fileName: 'fondslister_konto-12345678_2026-12-01.csv', text: 'Navn\tValuta\tAntall\tVerdi NOK\nIndeksfond\tNOK\t10\t1 200,00' };
    const guarded: [string, Record<string, unknown>][] = [
      ['edit_company_model', { action: 'update_employer_cost', employer_cost: { feriepengesatsPct: 10.2 } }],
      ['edit_settings', { action: 'update_settings', settings: { automationEnabled: false } }],
      ['edit_settings', { action: 'update_assumptions', assumptions: { savingsTargetPercent: 33 } }],
      ['import_data', { action: 'holdings', holdings: { files: [holdingsFile] } }],
    ];
    for (const [tool, args] of guarded) {
      blob = waiting();
      const before = structuredClone(blob);
      const r = await call(tool, args);
      expect(r.isError, `${tool} ${JSON.stringify(args)} runs while a catch-up waits`).toBe(true);
      expect(r.text).toMatch(/monthly_work action run/);
      expect(blob).toEqual(before);
    }
    // The same import as a dry run saves nothing and shows the refusal.
    blob = waiting();
    const dry = await call('import_data', { action: 'holdings', holdings: { files: [holdingsFile], dryRun: true } });
    expect(dry.isError, dry.text).toBe(false);
    expect((JSON.parse(dry.text) as { refused: string | null }).refused).toMatch(/monthly_work action run/);
  });

  it('a due posting refuses only the fields that change what posts; the other fields of the same action save', async () => {
    const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
      ['edit_mortgage', { action: 'update_mortgage', current_mortgage: { rente: 5.1 } }, { action: 'update_mortgage', current_mortgage: { accountLabel: 'Boliglån' } }],
      ['edit_mortgage', { action: 'update_mortgage', current_mortgage: { rateHistory: [] } }, { action: 'update_mortgage', current_mortgage: { loanType: 'serial' } }],
      ['edit_assets', { action: 'update_balances', balances: { houseDebt: 2400000 } }, { action: 'update_balances', balances: { bufferAccount: 90000 } }],
      ['edit_mortgage', { action: 'set_mode', housing_mode: { mode: 'first_buyer' } }, { action: 'set_mode', housing_mode: { mode: 'homeowner' } }],
      ['edit_mortgage', { action: 'set_bsu_used', bsu_used: { used: true } }, { action: 'set_bsu_used', bsu_used: { used: false } }],
      ['edit_pension', { otpEmployerPct: 6 }, { otpBalance: 260000, retirementAge: 68 }],
    ];
    for (const [tool, refusedArgs, savedArgs] of cases) {
      blob = due();
      const before = structuredClone(blob);
      const refused = await call(tool, refusedArgs);
      expect(refused.isError, `${tool} ${JSON.stringify(refusedArgs)}`).toBe(true);
      expect(refused.text).toMatch(/monthly_work action run/);
      expect(blob).toEqual(before);
      const saved = await call(tool, savedArgs);
      expect(saved.isError, `${tool} ${JSON.stringify(savedArgs)}: ${saved.text}`).toBe(false);
    }
  });
});

// ── The tool-name scan (rule 14) ─────────────────────────────────────────────

/** Files that name old tools on purpose: the golden cases (old calls) and their adapter. */
const SCAN_SKIP = new Set(['golden/cases.ts', 'golden/golden.integration.test.ts']);
const SCAN_SKIP_DIRS = new Set(['golden/recorded', 'eval/results', 'eval/.out', 'node_modules']);

function scanFiles(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    const rel = relative(MCP_DIR, p);
    if (statSync(p).isDirectory()) {
      if (!SCAN_SKIP_DIRS.has(rel)) scanFiles(p, out);
    } else if (/\.(ts|md)$/.test(f) && !SCAN_SKIP.has(rel)) out.push(p);
  }
  return out;
}

describe('names of tools, views and actions in mcp/', () => {
  it('every tool named in mcp/ exists, and every tool + view, action or kind pair too', () => {
    const tools = new Set(registered);
    // The old names of mapping.json (an old name that is not a tool now fails), and the tool names.
    const known = new Set([...MAPPING.flatMap((t) => t.old.map((o) => o.name)), ...AREA_NAMES]);
    const entryOf = new Map<string, string[]>();
    for (const [tool, names] of Object.entries(ENTRIES)) for (const n of names) entryOf.set(n, [...(entryOf.get(n) ?? []), tool]);
    const toolRe = new RegExp(`\\b(${AREA_NAMES.join('|')})\\b`, 'g');
    const bad: string[] = [];
    for (const file of scanFiles(MCP_DIR)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      // The README's tables made from the area files and mapping.json (readme.test.ts checks them; the old names are on purpose).
      let generated = false;
      lines.forEach((line, i) => {
        if (line.startsWith('<!-- BEGIN ')) generated = true;
        if (line.startsWith('<!-- END ')) generated = false;
        if (generated) return;
        const at = `${relative(MCP_DIR, file)}:${i + 1}`;
        for (const m of line.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)) {
          const name = m[0];
          if (!known.has(name) || tools.has(name)) continue;
          // An action named like an old tool: fine next to its own tool, or where it is declared.
          const owners = entryOf.get(name) ?? [];
          const declared = file.startsWith(join(MCP_DIR, 'areas')) && /name: '$/.test(line.slice(0, m.index));
          // Only as `<tool> action <name>` or `<tool> view <name>` (backticks allowed), or as a call in code:
          // '<tool>' with action: '<name>' (or view:) on the same line.
          const paired = owners.some((t) => new RegExp(`\\b${t}\`?\\s+(view|action)\\s+\`?${name}\\b`).test(line)
            || (line.includes(`'${t}'`) && new RegExp(`\\b(view|action): '${name}'`).test(line)));
          if (!declared && !paired) bad.push(`${at}: ${name} is not a tool`);
        }
        for (const m of line.matchAll(/\b(view|action|kind)\b[^a-z\n]{1,4}([a-z][a-z0-9_]*)/g)) {
          const before = line.slice(Math.max(0, m.index - 30), m.index);
          const near = [...before.matchAll(toolRe)].at(-1)?.[1];
          if (!near || (m[1] === 'kind') !== (near === DELETE_TOOL)) continue;
          if (!ENTRIES[near].includes(m[2])) bad.push(`${at}: ${near} has no ${m[1]} ${m[2]}`);
        }
      });
    }
    expect(bad).toEqual([]);
  });
});
