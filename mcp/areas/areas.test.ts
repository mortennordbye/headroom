// The area format's rules, for every tool built from an area file: the schema
// (strict at every depth, one superRefine), the sizes, the registry against
// mapping.json, the tool + view/action names in mcp/ strings, and the guards
// per action. Writes run against a blob in memory, never a server.

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { addMonthsKey, osloMonthKey } from '../../src/lib/date';
import { fullFixture } from '../fixture';
import { startData } from '../golden/cases';
import { TASKS, type Call } from '../eval/tasks';
import { companyContext } from '../derive';
import { createPlanTransfers, setupCompanyQuick } from '../mutations';
import { calcCompany, NEUTRAL_LEVERS, sanitizeCompanyModel } from '../../src/lib/companyCost';
import { buildModelFromAnswers, QUICK_DEFAULTS } from '../../src/lib/companySetup';

let blob: ExportPayload = structuredClone(fullFixture());
vi.mock('../client', async (orig) => ({
  ...(await orig<typeof import('../client')>()),
  applyMutation: (mutate: (b: ExportPayload) => ExportPayload) => { mutate(blob); return Promise.resolve({ rev: 1 }); },
  getData: () => Promise.resolve({ blob, rev: 1 }),
}));

const { createServer } = await import('../createServer');
const { AREAS, INSTRUCTIONS, MOVED_THROUGH_STEP } = await import('./index');
const { DELETE_TOOL, allDeletes } = await import('./build');
const { planMonth } = await import('./monthlyWork');

const MCP_DIR = join(import.meta.dirname, '..');
const DESCRIPTION_MAX = 3600;
/** Set from the step 2 measurement (largest: edit_company_model, about 18 400 characters). */
const DEFINITION_MAX = 20_000;

interface MappingTool { step: number; name: string; old: { name: string; step?: number }[] }
const MAPPING = JSON.parse(readFileSync(join(import.meta.dirname, 'mapping.json'), 'utf8')) as MappingTool[];

const AREA_TOOLS = AREAS.flatMap((a) => a.tools);
const AREA_NAMES = [...AREA_TOOLS.map((t) => t.name), DELETE_TOOL];
/** Old tools whose step is still to come: registered as they are. */
const NOT_MOVED = MAPPING.flatMap((t) => t.old.filter((o) => (o.step ?? t.step) > MOVED_THROUGH_STEP).map((o) => o.name));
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
let listed: { name: string; description?: string; inputSchema: unknown }[];

type Result = { isError?: boolean; content: { text: string }[] };
const call = async (name: string, args: Record<string, unknown>) => {
  const r = (await mcp.callTool({ name, arguments: args })) as Result;
  return { isError: !!r.isError, text: r.content.map((c) => c.text).join('\n') };
};

beforeAll(async () => {
  const { server } = createServer();
  registered = Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  mcp = new Client({ name: 'areas-test', version: '1' });
  await mcp.connect(b);
  listed = (await mcp.listTools()).tools;
});

describe('the area tools', () => {
  it('every JSON schema object has properties and additionalProperties: false, at every depth', () => {
    const bad: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (!node || typeof node !== 'object') return;
      const s = node as Record<string, unknown>;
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

  it('every registered tool is an area tool or an old tool not moved yet (mapping.json), and the other way round', () => {
    const known = new Set([...AREA_NAMES, ...NOT_MOVED]);
    expect(registered.filter((n) => !known.has(n)), 'in neither an area file nor the not-moved list').toEqual([]);
    expect([...known].filter((n) => !registered.includes(n)), 'listed but not registered').toEqual([]);
    const planned = new Set(MAPPING.filter((t) => t.step <= MOVED_THROUGH_STEP).map((t) => t.name));
    expect(AREA_NAMES.filter((n) => !planned.has(n)), 'area tools the mapping has in a later step').toEqual([]);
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

/** A gain review waits (after a posting into the portfolio). */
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
    await refused('edit_payslips', { action: 'set_payslip' }, /takes the object payslip/);
    await refused('edit_payslips', { action: 'set_payday', payslip: { month: '2026-10', net: 1 } }, /does not take payslip/);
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
  });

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
  it('get_savings_and_goals bufferEarmarks (with active) back into edit_savings action set_buffer_earmarks', async () => {
    blob = startData();
    const stored = [{ id: 'em-1', label: 'Holiday pay', amount: 10000, until: '2027-06' }, { id: 'em-2', label: 'Dentist', amount: 3000 }];
    blob.assets.bufferEarmarks = structuredClone(stored);
    const read = JSON.parse((await call('get_savings_and_goals', {})).text) as { bufferEarmarks: Record<string, unknown>[] };
    expect(read.bufferEarmarks.every((e) => typeof e.active === 'boolean')).toBe(true);
    const r = await call('edit_savings', { action: 'set_buffer_earmarks', buffer_earmarks: { earmarks: read.bufferEarmarks } });
    expect(r.isError, r.text).toBe(false);
    expect(blob.assets.bufferEarmarks).toEqual(stored);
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
  it('get_mortgage ownership.coOwners back into edit_mortgage action set_co_owners', async () => {
    blob = startData();
    const stored = [{ id: 'coo-1', name: 'Partner', ownershipPct: 30, debtSharePct: 20, since: '2020-01' }];
    blob.assets.coOwners = structuredClone(stored);
    const read = JSON.parse((await call('get_mortgage', {})).text) as { ownership: { coOwners: unknown[] } };
    const r = await call('edit_mortgage', { action: 'set_co_owners', co_owners: { coOwners: read.ownership.coOwners } });
    expect(r.isError, r.text).toBe(false);
    expect(blob.assets.coOwners).toEqual(stored);
  });

  it('get_assets_and_debts history savingsAccounts and debts (with name) back into edit_assets action set_history_month', async () => {
    blob = startData();
    blob.balanceSnapshots!['2026-06'].debts = structuredClone(blob.debts);
    const read = JSON.parse((await call('get_assets_and_debts', {})).text) as {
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

  it('list_payslips reimbursements back into edit_payslips action set_payslip', async () => {
    blob = startData();
    blob.payslips!['2026-06'] = { ...blob.payslips!['2026-06'], reimbursements: [{ ref: '12-2026', amount: 450 }] };
    const read = JSON.parse((await call('list_payslips', {})).text) as { month: string; net: number; reimbursements?: unknown[] }[];
    const june = read.find((p) => p.month === '2026-06')!;
    const r = await call('edit_payslips', { action: 'set_payslip', payslip: { month: june.month, net: june.net, reimbursements: june.reimbursements } });
    expect(r.isError, r.text).toBe(false);
    expect(blob.payslips!['2026-06'].reimbursements).toEqual([{ ref: '12-2026', amount: 450 }]);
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
    };
    // The examples whose change waits for the catch-up (a new housing mode, the BSU mark): refused while it waits, saved once nothing waits.
    const WAITS = new Set(['edit_mortgage action set_mode', 'edit_mortgage action set_bsu_used']);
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
    blob = waiting();
    const r = await call('edit_company_model', { action: 'update_employer_cost', employer_cost: { feriepengesatsPct: 10.2 } });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/monthly_work action run/);
  });

  it('a due posting refuses only the fields that change what posts; the other fields of the same action save', async () => {
    const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
      ['edit_mortgage', { action: 'update_mortgage', current_mortgage: { rente: 5.1 } }, { action: 'update_mortgage', current_mortgage: { accountLabel: 'Boliglån' } }],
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
    // Old names, and the new names of the steps done (later new names are plain words like "undo").
    const known = new Set([...MAPPING.flatMap((t) => t.old.map((o) => o.name)), ...AREA_NAMES]);
    const entryOf = new Map<string, string[]>();
    for (const [tool, names] of Object.entries(ENTRIES)) for (const n of names) entryOf.set(n, [...(entryOf.get(n) ?? []), tool]);
    const toolRe = new RegExp(`\\b(${AREA_NAMES.join('|')})\\b`, 'g');
    const bad: string[] = [];
    for (const file of scanFiles(MCP_DIR)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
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
