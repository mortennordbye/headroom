// Golden results for every MCP tool: each case in cases.ts runs against a
// fresh copy of the same start data on a throwaway server (its own DATA_DIR,
// never live data), and what the tool returned and saved must equal
// recorded/<case id>.json. GOLDEN_UPDATE=1 writes the files instead:
//
//   GOLDEN_UPDATE=1 npx vitest run mcp/golden
//
// The test process's clock is frozen at GOLDEN_NOW. The server keeps its real
// clock, so the timestamps it makes are normalized. The server runs with
// noNetwork.ts (no socket leaves the machine): the outside-data caches (CPI,
// policy rate, SSB m² price, occupation pay, Brønnøysund) are seeded fresh,
// and a case that still tried the network fails.
//
// What a case records: the result, the change to the finance data (/api/data)
// and the change to the server's own state outside it (bank status, market
// data). When the tools are renamed, fill CALL_ADAPTERS and TEXT_RENAMES; the
// recorded files stay as they are.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { freePort } from '../freePort';
import {
  BANK_CONNECTION_ID, CASES, GOLDEN_NOW, ORGNR_CACHED, ORGNR_NOT_FOUND, startData, type GoldenCase,
} from './cases';

const UPDATE = process.env.GOLDEN_UPDATE === '1';
const ROOT = join(import.meta.dirname, '..', '..');
const RECORDED = join(import.meta.dirname, 'recorded');
const NO_NETWORK = join(import.meta.dirname, 'noNetwork.ts');
const BLOCKED = '[golden] network blocked';

type Args = Record<string, unknown>;

/**
 * Old tool → the call that does the same after a rename (tool and arguments).
 * Every case and setup call goes through it. `object` is the nested object
 * the old flat arguments now sit in: a refused argument's path inside it is
 * the old path.
 */
type Adapted = { tool: string; args: Args; object?: string };
const viewOf = (tool: string, view: string) => (args: Args): Adapted => ({ tool, args: { view, ...args } });
/** A tool with one view or one action: the same arguments at the top. */
const sameArgs = (tool: string) => (args: Args): Adapted => ({ tool, args });
/** add or change by id → action create (no id) or update. */
const upsertOf = (tool: string, object: string) => (args: Args): Adapted => ({ tool, args: { action: args.id === undefined ? 'create' : 'update', [object]: args }, object });
const actionOf = (tool: string, action: string, object: string) => (args: Args): Adapted => ({ tool, args: { action, [object]: args }, object });
const deleteOf = (kind: string) => (args: Args): Adapted => ({ tool: 'delete_record', args: { kind, ...args } });
/** An action that takes no fields: the old tool took none either. */
const bareAction = (tool: string, action: string) => (): Adapted => ({ tool, args: { action } });
const CALL_ADAPTERS: Record<string, (args: Args) => Adapted> = {
  // Step 2: the company areas and simulate.
  get_owned_companies: viewOf('get_companies', 'structure'),
  get_company_dividends: viewOf('get_companies', 'dividends'),
  get_company_plans: viewOf('get_companies', 'plans'),
  get_company_model: viewOf('get_company_model', 'model'),
  get_employer_cost: viewOf('get_company_model', 'employer_cost'),
  what_if: viewOf('simulate', 'what_if'),
  simulate_company: viewOf('simulate', 'company'),
  upsert_owned_company: upsertOf('edit_companies', 'owned_company'),
  upsert_company_owner: upsertOf('edit_companies', 'company_owner'),
  set_company_ownership: actionOf('edit_companies', 'set_ownership', 'company_ownership'),
  upsert_company_plan: upsertOf('edit_companies', 'company_plan'),
  update_company_settings: actionOf('edit_company_model', 'update_model_settings', 'model_settings'),
  update_employer_cost: actionOf('edit_company_model', 'update_employer_cost', 'employer_cost'),
  setup_company_quick: actionOf('edit_company_model', 'quick_setup', 'quick_setup'),
  calibrate_company_from_accounts: actionOf('edit_company_model', 'calibrate', 'calibrate'),
  upsert_company_group: upsertOf('edit_company_model_rows', 'company_group'),
  upsert_company_cost_line: upsertOf('edit_company_model_rows', 'company_cost_line'),
  delete_owned_company: deleteOf('owned_company'),
  delete_company_owner: deleteOf('company_owner'),
  remove_company_ownership: deleteOf('company_ownership'),
  delete_company_plan: deleteOf('company_plan'),
  delete_company_group: deleteOf('company_group'),
  delete_company_cost_line: deleteOf('company_cost_line'),
  // Step 3: the money areas.
  run_monthly_work: actionOf('monthly_work', 'run', 'run'),
  answer_catch_up: actionOf('monthly_work', 'answer_catch_up', 'catch_up'),
  resolve_gain_review: actionOf('monthly_work', 'resolve_gain_review', 'gain_review'),
  create_plan_transfers: bareAction('monthly_work', 'create_plan_transfers'),
  sync_plan_amounts: bareAction('monthly_work', 'sync_plan_amounts'),
  add_fixed_expense: upsertOf('edit_budget', 'fixed_expense'),
  update_fixed_expense: upsertOf('edit_budget', 'fixed_expense'),
  set_category_budget: actionOf('edit_budget', 'set_category_budget', 'category_budget'),
  set_monthly_income: actionOf('edit_budget', 'set_month_income', 'month_income'),
  add_transaction: upsertOf('edit_transactions', 'transaction'),
  update_transaction: upsertOf('edit_transactions', 'transaction'),
  set_transactions_category: actionOf('edit_transactions', 'set_category', 'categorize'),
  mark_outlays_refunded: actionOf('edit_transactions', 'mark_refunded', 'refund'),
  add_rule: actionOf('edit_transactions', 'add_rule', 'rule'),
  add_transaction_template: upsertOf('edit_transactions', 'transaction_template'),
  update_transaction_template: upsertOf('edit_transactions', 'transaction_template'),
  add_goal: upsertOf('edit_savings', 'goal'),
  update_goal: upsertOf('edit_savings', 'goal'),
  add_savings_transfer: upsertOf('edit_savings', 'savings_transfer'),
  update_savings_transfer: upsertOf('edit_savings', 'savings_transfer'),
  add_savings_allocation: upsertOf('edit_savings', 'savings_allocation'),
  update_savings_allocation: upsertOf('edit_savings', 'savings_allocation'),
  upsert_savings_account: upsertOf('edit_savings', 'savings_account'),
  set_savings_month_override: actionOf('edit_savings', 'set_month_override', 'month_override'),
  set_buffer_earmarks: actionOf('edit_savings', 'set_buffer_earmarks', 'buffer_earmarks'),
  upsert_debt: upsertOf('edit_debts', 'debt'),
  delete_fixed_expense: deleteOf('fixed_expense'),
  delete_transaction: deleteOf('transaction'),
  delete_transactions: deleteOf('transaction'),
  delete_rule: deleteOf('rule'),
  delete_transaction_template: deleteOf('transaction_template'),
  delete_goal: deleteOf('goal'),
  delete_savings_transfer: deleteOf('savings_transfer'),
  delete_savings_allocation: deleteOf('savings_allocation'),
  delete_savings_account: deleteOf('savings_account'),
  delete_debt: deleteOf('debt'),
  // Step 4: income, payslips, housing, assets and pension.
  add_job: upsertOf('edit_income', 'job'),
  update_job: upsertOf('edit_income', 'job'),
  add_salary: upsertOf('edit_income', 'salary'),
  update_salary: upsertOf('edit_income', 'salary'),
  add_bonus: upsertOf('edit_income', 'bonus'),
  update_bonus: upsertOf('edit_income', 'bonus'),
  add_overtime: upsertOf('edit_income', 'overtime'),
  update_overtime: upsertOf('edit_income', 'overtime'),
  add_hours_snapshot: upsertOf('edit_income', 'hours_snapshot'),
  update_hours_snapshot: upsertOf('edit_income', 'hours_snapshot'),
  set_payslip: actionOf('edit_income', 'set_payslip', 'payslip'),
  set_tax_card: actionOf('edit_income', 'set_tax_card', 'tax_card'),
  set_payday: actionOf('edit_income', 'set_payday', 'payday'),
  update_current_mortgage: actionOf('edit_mortgage', 'update_mortgage', 'current_mortgage'),
  update_loan: actionOf('edit_mortgage', 'update_loan_check', 'loan_check'),
  update_borrowing_check: actionOf('edit_mortgage', 'update_borrowing_check', 'borrowing_check'),
  set_capacity_overrides: actionOf('edit_mortgage', 'set_capacity_overrides', 'capacity_overrides'),
  set_housing_mode: actionOf('edit_mortgage', 'set_mode', 'housing_mode'),
  update_transition: actionOf('edit_mortgage', 'update_transition', 'transition'),
  set_co_owners: actionOf('edit_mortgage', 'set_co_owners', 'co_owners'),
  set_bsu_used: actionOf('edit_mortgage', 'set_bsu_used', 'bsu_used'),
  add_residence: upsertOf('edit_residences', 'residence'),
  update_residence: upsertOf('edit_residences', 'residence'),
  add_second_home_scenario: upsertOf('edit_residences', 'second_home_scenario'),
  update_second_home_scenario: upsertOf('edit_residences', 'second_home_scenario'),
  update_asset: actionOf('edit_assets', 'update_balances', 'balances'),
  set_history_month: actionOf('edit_assets', 'set_history_month', 'history_month'),
  // One action: its fields sit at the top.
  update_pension: (args) => ({ tool: 'edit_pension', args }),
  delete_job: deleteOf('job'),
  delete_salary: deleteOf('salary'),
  delete_bonus: deleteOf('bonus'),
  delete_overtime: deleteOf('overtime'),
  delete_hours_snapshot: deleteOf('hours_snapshot'),
  delete_payslip: deleteOf('payslip'),
  delete_residence: deleteOf('residence'),
  delete_second_home_scenario: deleteOf('second_home_scenario'),
  delete_history_month: deleteOf('history_month'),
  // A delete of many records: the old tool asked nothing, the new kind needs confirm.
  clear_history: () => ({ tool: 'delete_record', args: { kind: 'all_history', confirm: true } }),
  // Step 5: the reads, settings, bank, imports, undo and market data.
  get_overview: viewOf('get_overview', 'overview'),
  get_pending_questions: viewOf('get_overview', 'questions'),
  get_recommendations: viewOf('get_overview', 'recommendations'),
  get_budget_summary: viewOf('get_budget', 'summary'),
  get_spending_analysis: viewOf('get_budget', 'spending'),
  get_savings_and_goals: sameArgs('get_savings'),
  get_debt_analysis: sameArgs('get_debts'),
  get_salary_and_tax: viewOf('get_income', 'summary'),
  get_salary_history: viewOf('get_income', 'history'),
  list_payslips: viewOf('get_income', 'payslips'),
  get_pension: sameArgs('get_pension'),
  get_forecast: sameArgs('get_forecast'),
  get_mortgage: viewOf('get_housing', 'mortgage'),
  get_housing: viewOf('get_housing', 'home'),
  get_residences_and_scenarios: viewOf('get_housing', 'residences'),
  get_assets_and_debts: viewOf('get_assets', 'summary'),
  get_asset_projection: viewOf('get_assets', 'projection'),
  get_holdings: viewOf('get_assets', 'holdings'),
  query_transactions: viewOf('query_transactions', 'transactions'),
  list_transaction_templates: viewOf('query_transactions', 'templates'),
  list_history: viewOf('get_history', 'revisions'),
  get_history_revision: viewOf('get_history', 'revision'),
  get_year_review: viewOf('get_history', 'year_review'),
  get_settings: sameArgs('get_settings'),
  get_raw_data: sameArgs('get_raw_data'),
  get_bank_status: sameArgs('get_bank'),
  get_home_valuation: sameArgs('get_home_valuation'),
  update_settings: actionOf('edit_settings', 'update_settings', 'settings'),
  update_assumptions: actionOf('edit_settings', 'update_assumptions', 'assumptions'),
  update_forecast_scenarios: actionOf('edit_settings', 'update_forecast_scenarios', 'forecast_scenarios'),
  set_profile: actionOf('edit_settings', 'set_profile', 'profile'),
  set_ai_context: actionOf('edit_settings', 'set_ai_context', 'ai_context'),
  sync_bank: bareAction('bank', 'sync'),
  set_bank_auto_sync: actionOf('bank', 'set_auto_sync', 'auto_sync'),
  rename_bank_account: actionOf('bank', 'rename_account', 'bank_account'),
  disconnect_bank: sameArgs('disconnect_bank'),
  remove_account_data: deleteOf('bank_account_data'),
  import_holdings: actionOf('import_data', 'holdings', 'holdings'),
  import_skatteetaten: actionOf('import_data', 'skatteetaten', 'skatteetaten'),
  undo_change: actionOf('undo', 'undo', 'revision'),
  restore_revision: actionOf('undo', 'restore', 'revision'),
  import_listings: actionOf('import_market_data', 'listings', 'listings'),
  import_sales: actionOf('import_market_data', 'sales', 'sales'),
};

/**
 * Text in results that names an old tool → what the new tools say instead
 * (e.g. 'undo_change with rev' → the new hint). Applied as whole words to the
 * recorded result only (not to the actual one, so a new result that still names
 * an old tool fails, and not to the case's own old tool and setup calls).
 */
const TEXT_RENAMES: Record<string, string> = {
  setup_company_quick: 'edit_company_model action quick_setup',
  get_owned_companies: 'get_companies view structure',
  run_monthly_work: 'monthly_work action run',
  set_history_month: 'edit_assets action set_history_month',
  undo_change: 'undo action undo',
  restore_revision: 'undo action restore',
  get_pending_questions: 'get_overview view questions',
  get_bank_status: 'get_bank',
  get_assets_and_debts: 'get_assets view summary',
  import_sales: 'import_market_data action sales',
};

const adapt = (tool: string, args: Args): Adapted => CALL_ADAPTERS[tool]?.(args) ?? { tool, args };

let port: number;
let BASE: string;
let template: string;
let dataDir: string | undefined;
let proc: ChildProcess | undefined;
let serverErr = '';
let mcp: Client;
let toolNames: string[] = [];

// ── The throwaway server ─────────────────────────────────────────────────────

/**
 * Start the server on the fixed port (client.ts reads HEADROOM_URL once).
 * Ready when this child says it listens, so a server of another test that got
 * the port in between is never taken for ours: the child then exits and the
 * start fails.
 */
async function startServer(dir: string) {
  // The port can still be held for a moment after the last server stopped:
  // try the same port again after a short wait, never another one.
  for (let attempt = 1; ; attempt++) {
    try {
      return await spawnServer(dir);
    } catch (e) {
      if (attempt >= 5 || !serverErr.includes('EADDRINUSE')) throw e;
      await new Promise((r) => setTimeout(r, 250 * attempt));
    }
  }
}

async function spawnServer(dir: string) {
  serverErr = '';
  const child = spawn('node', ['--import', NO_NETWORK, 'server/index.js'], {
    cwd: ROOT,
    // Only what the server needs: no bank, auth or demo settings of this shell.
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME,
      DATA_DIR: dir, PORT: String(port), BIND_HOST: '127.0.0.1',
      BACKUP_INTERVAL_HOURS: '0', BANK_SYNC_INTERVAL_HOURS: '0', MONTHLY_WORK_DAILY: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr?.on('data', (d: Buffer) => { serverErr += d.toString(); });
  proc = child;
  await new Promise<void>((resolve, reject) => {
    let out = '';
    const onExit = (code: number | null) => {
      proc = undefined;
      reject(new Error(`throwaway server exited (${code}): ${serverErr}`));
    };
    child.once('exit', onExit);
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
      if (out.includes(`API running on :${port}`)) {
        child.off('exit', onExit);
        resolve();
      }
    });
  });
}

async function stopServer() {
  const child = proc;
  proc = undefined;
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise((resolve) => {
      child.once('exit', resolve);
      child.kill();
    });
  }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
  if (serverErr.includes(BLOCKED)) throw new Error(`the throwaway server reached for the network:\n${serverErr}`);
}

/** A fresh copy of the template data folder, served on the same port. */
async function freshServer() {
  await stopServer();
  dataDir = mkdtempSync(join(tmpdir(), 'hr-golden-'));
  cpSync(template, dataDir, { recursive: true });
  await startServer(dataDir);
}

type Db = {
  exec(sql: string): void;
  prepare(sql: string): { run(...params: unknown[]): void; all(): unknown[] };
  close(): void;
};
const openDb = (file: string, readonly = false) => {
  const req = createRequire(join(ROOT, 'server', 'package.json'));
  const Database = req('better-sqlite3') as new (file: string, opts?: { readonly?: boolean }) => Db;
  return new Database(file, { readonly });
};

/** The server's state outside /api/data that tools change: the bank status and the market store. */
async function outsideState(): Promise<Record<string, unknown>> {
  const bank = (await (await fetch(`${BASE}/api/bank/status`)).json()) as unknown;
  const db = openDb(join(dataDir!, 'database.sqlite'), true);
  try {
    return {
      bank,
      marketConfig: db.prepare('SELECT * FROM market_config ORDER BY id').all(),
      marketListings: db.prepare('SELECT * FROM market_listings ORDER BY id').all(),
      marketListingPrices: db.prepare('SELECT * FROM market_listing_prices ORDER BY listing_id, seen_on').all(),
      marketSales: db.prepare('SELECT * FROM market_sales ORDER BY id').all(),
    };
  } finally {
    db.close();
  }
}

async function getBlob(): Promise<{ blob: ExportPayload; rev: number }> {
  const res = await fetch(`${BASE}/api/data`);
  return { blob: (await res.json()) as ExportPayload, rev: Number(res.headers.get('x-data-rev') ?? 0) };
}

async function store(blob: ExportPayload, rev: number) {
  const res = await fetch(`${BASE}/api/data`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-data-rev': String(rev), 'x-headroom-source': 'ui' },
    body: JSON.stringify(blob),
  });
  if (!res.ok) throw new Error(`store failed (${res.status})`);
}

async function call(name: string, args: Args) {
  const { tool, args: adapted, object } = adapt(name, args);
  try {
    const r = (await mcp.callTool({ name: tool, arguments: adapted })) as { content: { type: string; text?: string }[]; isError?: boolean };
    return { isError: !!r.isError, text: r.content.map((x) => x.text ?? '').join('\n'), object };
  } catch (e) {
    // A protocol error (e.g. arguments the schema refuses) is the behaviour too.
    return { isError: true, text: (e as Error).message, object };
  }
}

/**
 * An SDK protocol error as a stable shape: its code and, for arguments the
 * schema refused, the path of each problem. Without the tool name and the
 * schema library's wording, which a rename or an upgrade changes.
 */
function protocolError(text: string, object?: string): unknown {
  const m = /^MCP error (-?\d+): ([\s\S]*)$/.exec(text);
  if (!m) return undefined;
  const invalid = /^Input validation error: Invalid arguments for tool [^:]+: ([\s\S]*)$/.exec(m[2]);
  if (!invalid) return { protocolError: true, code: Number(m[1]) };
  const paths = invalid[1].split('\n').map((issue) => {
    const at = issue.lastIndexOf(' at ');
    const path = at < 0 ? '' : issue.slice(at + 4);
    // The old flat argument now sits in the action's object: its path inside it is the old path.
    return object && path.startsWith(`${object}.`) ? path.slice(object.length + 1) : path;
  });
  return { protocolError: true, code: Number(m[1]), paths };
}

// ── The template: caches, a bank connection, market data on, the start data ──

/**
 * Fill the outside-data caches with made-up figures, stamped with the real
 * time so the server takes them as fresh and never fetches. Same tables the
 * server creates (CREATE IF NOT EXISTS keeps these rows).
 */
function seedCaches(file: string, realNow: number) {
  const db = openDb(file);
  const nowIso = new Date(realNow).toISOString();
  db.exec(`
    CREATE TABLE IF NOT EXISTS inflation_cache (month TEXT PRIMARY KEY, cpi_index REAL NOT NULL, fetched_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kvmpris_cache (region TEXT NOT NULL, boligtype TEXT NOT NULL, quarter TEXT NOT NULL,
      price REAL, sales REAL, fetched_at TEXT NOT NULL, PRIMARY KEY (region, boligtype, quarter));
    CREATE TABLE IF NOT EXISTS policy_rate_cache (period TEXT PRIMARY KEY, rate REAL NOT NULL, fetched_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS occupation_wage_cache (code TEXT NOT NULL, year INTEGER NOT NULL, median REAL NOT NULL,
      p25 REAL, p75 REAL, fetched_at TEXT NOT NULL, PRIMARY KEY (code, year));
    CREATE TABLE IF NOT EXISTS brreg_cache (orgnr TEXT PRIMARY KEY, body TEXT, fetched_at INTEGER, attempt_at INTEGER NOT NULL);
  `);
  // The server empties the CPI cache once on a database older than its CPI
  // table switch (user_version 0); this one is new.
  db.exec('PRAGMA user_version = 1');
  // CPI: every month from 2000 to the frozen month, up 0.2 % a month (2.4 % a
  // year, apart from the 3 % default, so a result shows the cache was read).
  const cpi = db.prepare('INSERT INTO inflation_cache VALUES (?, ?, ?)');
  for (let i = 0; i < 27 * 12; i++) {
    const month = `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
    cpi.run(month, Math.round(100 * 1.002 ** i * 1000) / 1000, nowIso);
  }
  // SSB m² price for postnr 0570 (kommune 0301), any dwelling type ('00').
  const kvm = db.prepare('INSERT INTO kvmpris_cache VALUES (?, ?, ?, ?, ?, ?)');
  for (const q of ['2025K4', '2026K1', '2026K2', '2026K3']) kvm.run('0301', '00', q, 100_000, 1000, nowIso);
  const rate = db.prepare('INSERT INTO policy_rate_cache VALUES (?, ?, ?)');
  rate.run('2026-06-19', 4.25, nowIso);
  rate.run('2026-11-05', 4, nowIso);
  const wage = db.prepare('INSERT INTO occupation_wage_cache VALUES (?, ?, ?, ?, ?, ?)');
  wage.run('2512', 2024, 744_000, 636_000, 864_000, nowIso);
  wage.run('2512', 2025, 768_000, 660_000, 888_000, nowIso);
  const brreg = db.prepare('INSERT INTO brreg_cache VALUES (?, ?, ?, ?)');
  brreg.run(ORGNR_CACHED, JSON.stringify({
    found: true,
    entity: { name: 'Demo Konsult AS', formCode: 'AS', naceCode: '62.020', employees: 31, hasParent: false, inGroup: false },
    accounts: {
      year: 2025, type: 'SELSKAP', currency: 'NOK', revenue: 42_000_000, operatingResult: 3_100_000,
      netFinance: 150_000, resultBeforeTax: 3_250_000, annualResult: 2_530_000, equity: 6_000_000,
    },
  }), realNow, realNow);
  brreg.run(ORGNR_NOT_FOUND, JSON.stringify({ found: false }), realNow, realNow);
  db.close();
}

/** The fixed times the bank seed writes; the normalization keeps them as they are. */
const BANK_TIMES = {
  validUntil: '2026-01-01T00:00:00.000Z',
  linkedAt: '2025-07-01T00:00:00.000Z',
  lastSync: '2025-12-30T06:00:00.000Z',
};

/** A bank connection whose consent ran out, so a sync stops before any call out. */
function seedBank(dir: string) {
  writeFileSync(join(dir, 'eb-session.json'), JSON.stringify({
    connections: [{
      id: BANK_CONNECTION_ID, aspsp: 'Demo Bank', idPrefix: 'eb-a1b2c3d4-', session_id: 'demo-session',
      valid_until: BANK_TIMES.validUntil, linked_at: BANK_TIMES.linkedAt, last_sync: BANK_TIMES.lastSync,
      needs_relink: false, accounts_typed: true,
      accounts: [{ uid: 'acc-1', name: 'Brukskonto', product: 'Konto', currency: 'NOK', iban: 'NO0000000000001', cash_account_type: 'CACC' }],
    }],
    syncLog: [{
      at: BANK_TIMES.lastSync, ok: true, added: 1, fetched: 3, total: 9,
      items: [{ date: '2025-12-29', description: 'Grocery store', amount: -640 }],
    }],
  }));
}

async function buildTemplate(realNow: number) {
  template = mkdtempSync(join(tmpdir(), 'hr-golden-template-'));
  seedCaches(join(template, 'database.sqlite'), realNow);
  seedBank(template);
  await startServer(template);
  await store(startData(), 0);
  const res = await fetch(`${BASE}/api/market/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-headroom-source': 'ui' },
    body: JSON.stringify({ enabled: true }),
  });
  if (!res.ok) throw new Error(`market config failed (${res.status})`);
  await stopServer(); // throws when building the template reached for the network
}

// ── Normalizing what varies between runs ─────────────────────────────────────

/** crypto.randomUUID() and makeId() (prefix-<time>-<random>). */
const NEW_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[a-z]{2,4}-[0-9a-z]{8}-[0-9a-z]{1,5}\b/g;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/g;
const REV_TEXT = /\b(rev(?:ision)?\s+)(\d+)/g;
const REV_KEYS = new Set(['rev', 'categorizeRev', 'restoredFrom', 'undid', 'prevRev']);
/** Times that are the same in every run: the frozen now and what the seeds write. */
const FIXED_TIMES = new Set([GOLDEN_NOW, ...Object.values(BANK_TIMES)]);

/**
 * New ids become <new-1>, <new-2>, … in order of appearance; times the server
 * makes while the test runs <ts> (FIXED_TIMES stay); revision numbers <rev>,
 * <rev+1>, … relative to the revision the recorded call started from.
 */
function normalize(value: unknown, baseRev: number): unknown {
  const ids = new Map<string, string>();
  const rev = (n: number): string | number => {
    if (Math.abs(n - baseRev) > 50) return n;
    return n === baseRev ? '<rev>' : n > baseRev ? `<rev+${n - baseRev}>` : `<rev-${baseRev - n}>`;
  };
  const text = (s: string) => s
    .replace(NEW_ID, (m) => {
      if (!ids.has(m)) ids.set(m, `<new-${ids.size + 1}>`);
      return ids.get(m)!;
    })
    .replace(TIMESTAMP, (m) => (FIXED_TIMES.has(m) ? m : '<ts>'))
    .replace(REV_TEXT, (_m, p: string, n: string) => `${p}${rev(Number(n))}`);
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === 'string') return text(v);
    if (typeof v === 'number' && key !== undefined && REV_KEYS.has(key)) return rev(v);
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x, k)]));
    return v;
  };
  return walk(value);
}

/** JSON with sorted object keys, so a change of key order alone is no change. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'undefined';
}

/** Top-level keys that changed, with their values before and after. */
function dataChange(before: object, after: object) {
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const out: Record<string, { before: unknown; after: unknown }> = {};
  for (const key of [...new Set([...Object.keys(b), ...Object.keys(a)])].sort()) {
    if (canonical(b[key]) !== canonical(a[key])) out[key] = { before: b[key] ?? null, after: a[key] ?? null };
  }
  return out;
}

/** Whole-word TEXT_RENAMES in every string and key. */
function renamed(value: unknown): unknown {
  const entries = Object.entries(TEXT_RENAMES).map(([from, to]) => [new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), to] as const);
  if (entries.length === 0) return value;
  const text = (s: string) => entries.reduce((acc, [re, to]) => acc.replace(re, to), s);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]));
    return v;
  };
  return walk(value);
}

function parsed(text: string, object?: string): unknown {
  const shape = protocolError(text, object);
  if (shape) return shape;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function runCase(c: GoldenCase) {
  await freshServer();
  if (c.setup?.blob) {
    const { blob, rev } = await getBlob();
    c.setup.blob(blob);
    await store(blob, rev);
  }
  for (const step of c.setup?.calls ?? []) {
    const r = await call(step.tool, step.args);
    if (r.isError) throw new Error(`setup ${step.tool} failed: ${r.text}`);
  }
  const before = await getBlob();
  const outsideBefore = await outsideState();
  const r = await call(c.tool, c.args);
  const after = await getBlob();
  const outsideAfter = await outsideState();
  expect(serverErr, 'a case reached for the network').not.toContain(BLOCKED);
  const outcome = normalize({
    isError: r.isError,
    result: parsed(r.text, r.object),
    saved: dataChange(before.blob, after.blob),
    savedOutside: dataChange(outsideBefore, outsideAfter),
  }, before.rev);
  const record = {
    id: c.id,
    tool: c.tool,
    args: c.args,
    ...(c.setup ? { setup: { note: c.setup.note, ...(c.setup.calls ? { calls: c.setup.calls } : {}) } } : {}),
    ...(outcome as object),
  };
  return JSON.parse(JSON.stringify(record)) as unknown;
}

// ── The tests ────────────────────────────────────────────────────────────────

beforeAll(async () => {
  port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  process.env.HEADROOM_URL = BASE;
  await buildTemplate(Date.now()); // the real time, for fresh caches
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(GOLDEN_NOW));

  await freshServer();
  const { createServer } = await import('../createServer'); // after HEADROOM_URL is set
  // client.ts fixes its URL when it first loads: had anything loaded it
  // earlier, the tools would talk to localhost:8080. Stop before any call.
  const { BASE_URL } = await import('../client');
  if (BASE_URL !== BASE) throw new Error(`the MCP client talks to ${BASE_URL}, not the test server ${BASE}`);
  const built = createServer();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await built.server.connect(serverSide);
  mcp = new Client({ name: 'golden', version: '1.0.0' });
  await mcp.connect(clientSide);
  await built.syncOptIn(); // market data is on in the template, so its tools show
  toolNames = (await mcp.listTools()).tools.map((t) => t.name);
  if (UPDATE) mkdirSync(RECORDED, { recursive: true });
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  await stopServer();
  if (template) rmSync(template, { recursive: true, force: true });
  vi.useRealTimers();
});

describe('golden results of the MCP tools', () => {
  it('has a case for every registered tool, and every case names one', () => {
    expect(toolNames).toEqual(expect.arrayContaining(['import_market_data', 'get_home_valuation']));
    // Through CALL_ADAPTERS, so after a rename the new names must be covered.
    const cased = new Set(CASES.map((c) => adapt(c.tool, c.args).tool));
    expect(toolNames.filter((n) => !cased.has(n)), 'tools without a case').toEqual([]);
    expect([...cased].filter((n) => !toolNames.includes(n)), 'cases for tools that do not exist').toEqual([]);
    const ids = CASES.map((c) => c.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i), 'duplicate case ids').toEqual([]);
  });

  it('has a case for every view, action, create and update of each record kind, and delete kind', async () => {
    // Loaded here, not at the top: the area files load client.ts, which must see HEADROOM_URL first.
    const { AREAS } = await import('../areas/index');
    const { DELETE_TOOL, allDeletes } = await import('../areas/build');
    const tools = AREAS.flatMap((a) => a.tools);
    const needed: string[] = allDeletes(AREAS).map((d) => `${DELETE_TOOL} kind ${d.name}`);
    for (const t of tools) {
      if (t.kind === 'read') needed.push(...t.views.map((v) => `${t.name} view ${v.name}`));
      if (t.kind !== 'write') continue;
      for (const k of t.kinds ?? []) needed.push(`${t.name} create ${k.name}`, `${t.name} update ${k.name}`);
      needed.push(...(t.actions ?? []).map((a) => `${t.name} action ${a.name}`));
    }
    const covered = new Set(CASES.map((c) => {
      const { tool, args } = adapt(c.tool, c.args);
      if (tool === DELETE_TOOL) return `${tool} kind ${String(args.kind)}`;
      const t = tools.find((x) => x.name === tool);
      if (t?.kind === 'read') return `${tool} view ${(args.view as string | undefined) ?? t.defaultView ?? (t.views.length === 1 ? t.views[0].name : '')}`;
      if (t?.kind !== 'write') return tool;
      if (args.action !== 'create' && args.action !== 'update') return `${tool} action ${String(args.action)}`;
      return `${tool} ${args.action} ${t.kinds?.find((k) => k.name in args)?.name ?? ''}`;
    }));
    expect(needed.filter((n) => !covered.has(n)), 'no case').toEqual([]);
  });

  it('has a recorded file for every case and no file without one', () => {
    const files = existsSync(RECORDED) ? readdirSync(RECORDED).filter((f) => f.endsWith('.json')) : [];
    const ids = new Set(CASES.map((c) => `${c.id}.json`));
    const stale = files.filter((f) => !ids.has(f));
    if (UPDATE) {
      for (const f of stale) unlinkSync(join(RECORDED, f));
      return;
    }
    expect(stale, 'recorded files without a case').toEqual([]);
    expect([...ids].filter((f) => !files.includes(f)), 'cases without a recorded file (run with GOLDEN_UPDATE=1)').toEqual([]);
  });

  for (const c of CASES) {
    it(c.id, async () => {
      const actual = await runCase(c);
      const file = join(RECORDED, `${c.id}.json`);
      if (UPDATE) {
        writeFileSync(file, `${JSON.stringify(actual, null, 2)}\n`);
        return;
      }
      const recorded = JSON.parse(readFileSync(file, 'utf8')) as { result: unknown };
      expect(actual).toEqual({ ...recorded, result: renamed(recorded.result) });
    }, 30_000);
  }
});
