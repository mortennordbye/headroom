// Golden results for every MCP tool: each case in cases.ts runs against a
// fresh copy of the same start data on a throwaway server (its own DATA_DIR,
// never live data), and what the tool returned and saved must equal
// recorded/<case id>.json. GOLDEN_UPDATE=1 writes the files instead:
//
//   GOLDEN_UPDATE=1 npx vitest run mcp/golden
//
// The test process's clock is frozen at GOLDEN_NOW. The server keeps its real
// clock, so its timestamps are normalized. The server runs with noNetwork.ts:
// the outside-data caches (CPI, policy rate, SSB m² price, occupation pay,
// Brønnøysund) are seeded fresh, and a case that still tried the network fails.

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
  serverErr = '';
  const child = spawn('node', ['--import', NO_NETWORK, 'server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env, DATA_DIR: dir, PORT: String(port), BIND_HOST: '127.0.0.1',
      BACKUP_INTERVAL_HOURS: '0', BANK_SYNC_INTERVAL_HOURS: '0', MONTHLY_WORK_DAILY: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr?.on('data', (d: Buffer) => { serverErr += d.toString(); });
  proc = child;
  await new Promise<void>((resolve, reject) => {
    let out = '';
    const onExit = (code: number | null) => reject(new Error(`throwaway server exited (${code}): ${serverErr}`));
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
}

/** A fresh copy of the template data folder, served on the same port. */
async function freshServer() {
  await stopServer();
  dataDir = mkdtempSync(join(tmpdir(), 'hr-golden-'));
  cpSync(template, dataDir, { recursive: true });
  await startServer(dataDir);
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

async function call(name: string, args: Record<string, unknown>) {
  try {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { type: string; text?: string }[]; isError?: boolean };
    return { isError: !!r.isError, text: r.content.map((x) => x.text ?? '').join('\n') };
  } catch (e) {
    // A protocol error (e.g. arguments the schema refuses) is the behaviour too.
    return { isError: true, text: `protocol error: ${(e as Error).message}` };
  }
}

// ── The template: caches, a bank connection, market data on, the start data ──

/**
 * Fill the outside-data caches with made-up figures, stamped with the real
 * time so the server takes them as fresh and never fetches. Same tables the
 * server creates (CREATE IF NOT EXISTS keeps these rows).
 */
function seedCaches(file: string, realNow: number) {
  const req = createRequire(join(ROOT, 'server', 'package.json'));
  type Db = { exec(sql: string): void; prepare(sql: string): { run(...params: unknown[]): void }; close(): void };
  const Database = req('better-sqlite3') as new (file: string) => Db;
  const db = new Database(file);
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

/** A bank connection whose consent ran out, so a sync stops before any call out. */
function seedBank(dir: string) {
  writeFileSync(join(dir, 'eb-session.json'), JSON.stringify({
    connections: [{
      id: BANK_CONNECTION_ID, aspsp: 'Demo Bank', idPrefix: 'eb-a1b2c3d4-', session_id: 'demo-session',
      valid_until: '2026-01-01T00:00:00.000Z', linked_at: '2025-07-01T00:00:00.000Z', last_sync: '2025-12-30T06:00:00.000Z',
      needs_relink: false, accounts_typed: true,
      accounts: [{ uid: 'acc-1', name: 'Brukskonto', product: 'Konto', currency: 'NOK', iban: 'NO0000000000001', cash_account_type: 'CACC' }],
    }],
    syncLog: [{
      at: '2025-12-30T06:00:00.000Z', ok: true, added: 1, fetched: 3, total: 9,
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
  await stopServer();
}

// ── Normalizing what varies between runs ─────────────────────────────────────

/** crypto.randomUUID() and makeId() (prefix-<time>-<random>). */
const NEW_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[a-z]{2,4}-[0-9a-z]{8}-[0-9a-z]{1,5}\b/g;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/g;
const REV_TEXT = /\b(rev(?:ision)?\s+)(\d+)/g;
const REV_KEYS = new Set(['rev', 'categorizeRev', 'restoredFrom', 'undid', 'prevRev']);

/**
 * New ids become <new-1>, <new-2>, … in order of appearance; server
 * timestamps <ts> (the frozen now stays); revision numbers <rev>, <rev+1>, …
 * relative to the revision the recorded call started from.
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
    .replace(TIMESTAMP, (m) => (m === GOLDEN_NOW ? m : '<ts>'))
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

/** Top-level keys of the saved data that changed, with their values before and after. */
function dataChange(before: ExportPayload, after: ExportPayload) {
  const b = before as unknown as Record<string, unknown>;
  const a = after as unknown as Record<string, unknown>;
  const out: Record<string, { before: unknown; after: unknown }> = {};
  for (const key of [...new Set([...Object.keys(b), ...Object.keys(a)])].sort()) {
    if (canonical(b[key]) !== canonical(a[key])) out[key] = { before: b[key] ?? null, after: a[key] ?? null };
  }
  return out;
}

function parsed(text: string): unknown {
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
  const r = await call(c.tool, c.args);
  const after = await getBlob();
  expect(serverErr, 'a case reached for the network').not.toContain(BLOCKED);
  const outcome = normalize({ isError: r.isError, result: parsed(r.text), saved: dataChange(before.blob, after.blob) }, before.rev);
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
    expect(toolNames).toEqual(expect.arrayContaining(['import_listings', 'import_sales', 'get_home_valuation']));
    const cased = new Set(CASES.map((c) => c.tool));
    expect(toolNames.filter((n) => !cased.has(n)), 'tools without a case').toEqual([]);
    expect([...cased].filter((n) => !toolNames.includes(n)), 'cases for tools that do not exist').toEqual([]);
    const ids = CASES.map((c) => c.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i), 'duplicate case ids').toEqual([]);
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
      expect(actual).toEqual(JSON.parse(readFileSync(file, 'utf8')));
    }, 30_000);
  }
});
