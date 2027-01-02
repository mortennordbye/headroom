// HTTP adapter to the running Headroom app.
//
// Reads and writes go through the app's own /api/data endpoint (never SQLite
// directly) so every write inherits the server-side guards: isValidFinancePayload,
// optimistic-concurrency `rev`, reconcileBankTransactions and preserveUserFields
// (server/index.js). Reading via the same channel keeps `rev` consistent for the
// read-modify-write mutation flow.

import type { ExportPayload, InflationPoint } from '../src/context/FinanceContext';
import { partitionSavings, mergeStoredSavings } from '../src/lib/savingsMigration';
import { migrateMortgageBalance } from '../src/lib/mortgageSlices';
import { osloMonthKey, addMonthsKey } from '../src/lib/date';
import type { ComparableSale } from '../src/lib/marketValuation';
import { parseBrregResponse, type BrregLookup } from '../src/lib/company/companyAccounts';
import { sanitizeCompanies, withCompaniesSummary } from '../src/lib/company/companies';
import type { BackfillResult, OlderRows } from '../src/lib/bankBackfill';

/** The app this server talks to, fixed when the module loads (exported for the golden test's guard). */
export const BASE_URL = (process.env.HEADROOM_URL || 'http://localhost:8080').replace(/\/$/, '');
const PASSWORD = process.env.HEADROOM_PASSWORD || '';

/** Thrown when the stored rev moved between GET and POST and the retry was exhausted. */
export class RevConflictError extends Error {
  currentRev: number;
  constructor(currentRev: number) {
    super(`data changed on the server (rev is now ${currentRev}); retry the mutation`);
    this.name = 'RevConflictError';
    this.currentRev = currentRev;
  }
}

// In-memory session cookie, populated on demand when the app has auth enabled.
let sessionCookie: string | null = null;

async function login(): Promise<void> {
  if (!PASSWORD) {
    throw new Error(
      'Headroom returned 401 (auth is enabled) but HEADROOM_PASSWORD is not set. ' +
        'Set it in the MCP server env to let the AI read/write your data.',
    );
  }
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`login failed (${res.status}); check HEADROOM_PASSWORD`);
  const setCookie = res.headers.get('set-cookie');
  const match = setCookie?.match(/hr_session=[^;]+/);
  if (!match) throw new Error('login succeeded but no session cookie was returned');
  sessionCookie = match[0];
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return sessionCookie ? { ...extra, cookie: sessionCookie } : extra;
}

export interface DataSnapshot {
  blob: ExportPayload;
  rev: number;
}

/** The whole finance blob plus its current rev, migrated as the app does on load. */
export async function getData(): Promise<DataSnapshot> {
  return fetchData();
}

/** GET the stored blob plus its current rev. Logs in once if auth is on. A
 *  legacy mortgage balance is moved onto assets.houseDebt as the app does on
 *  load (mortgageSlices.ts), so every tool reads the balance the app shows and
 *  a mutation writes the current shape. The companies summary is refreshed
 *  from `companies` as the app does. */
async function fetchData(retryOnAuth = true): Promise<DataSnapshot> {
  const res = await fetch(`${BASE_URL}/api/data`, { headers: authHeaders() });
  if (res.status === 401 && retryOnAuth) {
    await login();
    return fetchData(false);
  }
  if (!res.ok) throw new Error(`GET /api/data failed (${res.status})`);
  const rev = Number(res.headers.get('x-data-rev') ?? 0);
  const blob = (await res.json()) as ExportPayload | null;
  if (!blob) throw new Error('no data yet — open the app and enter some data first');
  const migrated = migrateMortgageBalance(normalizeSavings(blob), osloMonthKey());
  // The companies summary on assets as the app keeps it, so data saved before
  // the summary existed (or not yet opened in the app) still counts them.
  migrated.assets = withCompaniesSummary(migrated.assets, sanitizeCompanies(migrated.companies));
  return { blob: migrated, rev };
}

/** POST the whole blob back, echoing the rev for optimistic concurrency. */
async function putData(blob: ExportPayload, rev: number, label: string, retryOnAuth = true): Promise<number> {
  const res = await fetch(`${BASE_URL}/api/data`, {
    method: 'POST',
    // Attribute the revision to the MCP server, so history shows which saves
    // were the assistant's and each one can be undone on its own.
    headers: authHeaders({
      'content-type': 'application/json',
      'x-data-rev': String(rev),
      'x-headroom-source': 'mcp',
      // Header values must be latin-1; keep the label plain ASCII.
      'x-headroom-label': label.replace(/[^\x20-\x7e]/g, '?').slice(0, 200),
    }),
    body: JSON.stringify(blob),
  });
  if (res.status === 401 && retryOnAuth) {
    await login();
    return putData(blob, rev, label, false);
  }
  if (res.status === 409) {
    const body = (await res.json().catch(() => ({}))) as { currentRev?: number };
    throw new RevConflictError(Number(body.currentRev ?? rev));
  }
  if (!res.ok) throw new Error(`POST /api/data failed (${res.status})`);
  const body = (await res.json()) as { rev: number };
  return body.rev;
}

/**
 * The SSB CPI series for the last `monthsBack` months (default two years, enough
 * for a 12-month change; the app loads twelve years for the Salary page).
 * Best-effort: an unreachable or failing endpoint gives [], and callers fall
 * back to the default inflation rate like the app does.
 */
export async function getInflation(monthsBack = 24): Promise<InflationPoint[]> {
  const to = osloMonthKey();
  const from = addMonthsKey(to, -monthsBack);
  try {
    const res = await fetch(`${BASE_URL}/api/inflation?from=${from}&to=${to}`, { headers: authHeaders() });
    if (!res.ok) return [];
    return ((await res.json()) as { points?: InflationPoint[] }).points ?? [];
  } catch {
    return [];
  }
}

/**
 * SSB wage for one STYRK-08 occupation from the app's cache (annual kr): what
 * the employer-cost page has loaded. Reads the cache only (`cached=1`), so a
 * tool call never reaches SSB. Best-effort: an unreachable or failing endpoint
 * gives null, and nothing cached comes back as { available: false }; either way, and get_company_model reports no market pay.
 */
export async function getOccupationWage(code: string): Promise<unknown> {
  try {
    const res = await fetch(`${BASE_URL}/api/wage-stats/occupation?code=${encodeURIComponent(code)}&cached=1`, { headers: authHeaders() });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export interface HistoryEntry {
  rev: number;
  ts: string;
  bytes: number;
  /** Who wrote it: ui | mcp | import | bank-sync | auto | restore | undo (null on old revisions). */
  source: string | null;
  label: string | null;
  /** Top-level keys the revision changed (null on revisions before change tracking). */
  keys: string[] | null;
  /** Whether undo action undo can revert it on its own (the state before it is still kept). */
  undoable: boolean;
}

interface HistoryList {
  revisions: HistoryEntry[];
  retentionDays: number;
  minKept: number;
  maxBytes: number;
}

/** List stored revisions (newest first) with who made them and what they changed. */
export async function listHistory(retryOnAuth = true): Promise<HistoryList> {
  const res = await fetch(`${BASE_URL}/api/history`, { headers: authHeaders() });
  if (res.status === 401 && retryOnAuth) {
    await login();
    return listHistory(false);
  }
  if (!res.ok) throw new Error(`GET /api/history failed (${res.status})`);
  return (await res.json()) as HistoryList;
}

/** Fetch the full finance blob as it was at a past revision. */
export async function getHistoryRevision(
  rev: number,
  retryOnAuth = true,
): Promise<{ rev: number; ts: string; content: ExportPayload }> {
  const res = await fetch(`${BASE_URL}/api/history/${rev}`, { headers: authHeaders() });
  if (res.status === 401 && retryOnAuth) {
    await login();
    return getHistoryRevision(rev, false);
  }
  if (res.status === 404) throw new Error(`no stored revision ${rev}`);
  if (!res.ok) throw new Error(`GET /api/history/${rev} failed (${res.status})`);
  return (await res.json()) as { rev: number; ts: string; content: ExportPayload };
}

/** Roll the current state back to a past revision (recorded as a new revision). */
export async function restoreRevision(
  rev: number,
  retryOnAuth = true,
): Promise<{ rev: number; restoredFrom: number }> {
  const res = await fetch(`${BASE_URL}/api/history/${rev}/restore`, {
    method: 'POST',
    headers: authHeaders({ 'x-headroom-source': 'mcp' }),
  });
  if (res.status === 401 && retryOnAuth) {
    await login();
    return restoreRevision(rev, false);
  }
  if (res.status === 404) throw new Error(`no stored revision ${rev}`);
  if (!res.ok) throw new Error(`restore of revision ${rev} failed (${res.status})`);
  return (await res.json()) as { rev: number; restoredFrom: number };
}

export interface UndoResult {
  rev: number;
  undid: number;
  keys: string[];
  /** Ids of transactions the undo left out: deleted since, so they stay deleted. */
  skipped?: string[];
}

/**
 * Undo just what one revision changed, keeping everything saved after it. The
 * server refuses (conflict) if a touched value was changed again since.
 */
export async function undoRevision(
  rev: number,
  retryOnAuth = true,
): Promise<UndoResult> {
  const res = await fetch(`${BASE_URL}/api/history/${rev}/undo`, {
    method: 'POST',
    headers: authHeaders({ 'x-headroom-source': 'mcp' }),
  });
  if (res.status === 401 && retryOnAuth) {
    await login();
    return undoRevision(rev, false);
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; conflicts?: string[] };
  if (res.status === 409 && body.conflicts) {
    throw new Error(
      `cannot undo revision ${rev}: changed again since (${body.conflicts.join(', ')}). ` +
        'Undo the later revisions first, or use undo action restore.',
    );
  }
  if (!res.ok) throw new Error(body.error ?? `undo of revision ${rev} failed (${res.status})`);
  return body as unknown as UndoResult;
}

/**
 * Read-modify-write one slice of the blob. `mutate` receives a deep-cloned blob,
 * changes only what it needs, and returns it. On a rev conflict we re-read and
 * apply once more, then give up loudly — never a silent clobber. `label` is read
 * after `mutate`, so it can describe what the mutation changed.
 */
export async function applyMutation(
  mutate: (blob: ExportPayload) => ExportPayload,
  label: () => string = () => 'mcp write',
): Promise<{ rev: number; unchanged?: boolean }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    // The stored blob, migrated as on load (fetchData), so the write saves the
    // current shape plus what the mutation touches.
    const { blob, rev } = await fetchData();
    const next = mutate(structuredClone(blob));
    // Nothing changed (e.g. the value was already set): skip the save, so a
    // repeated write doesn't add an empty revision to the history.
    if (JSON.stringify(next) === JSON.stringify(blob)) return { rev, unchanged: true };
    try {
      const newRev = await putData(next, rev, label());
      return { rev: newRev };
    } catch (err) {
      if (err instanceof RevConflictError && attempt === 0) continue; // re-read and retry once
      throw err;
    }
  }
  throw new RevConflictError(-1);
}

/**
 * Apply the savings split to a raw blob, the same way the app's payload registry
 * does on load. A blob the app has not re-saved since the split still holds its
 * savings inline in `fixedExpenses`, and every derivation here would then read a
 * transfer as a bill — the exact confusion the split removed. Idempotent, so a
 * blob already in the new shape passes through unchanged.
 */
function normalizeSavings(blob: ExportPayload): ExportPayload {
  return {
    ...blob,
    fixedExpenses: partitionSavings(blob.fixedExpenses ?? []).expenses,
    savings: mergeStoredSavings(blob.savings, blob.fixedExpenses),
  };
}

/** JSON request to the app with its status, whatever the status is. Logs in once on 401. */
async function requestWithStatus(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, retryOnAuth = true): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: authHeaders(body === undefined ? {} : { 'content-type': 'application/json', 'x-headroom-source': 'mcp' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && retryOnAuth) {
    await login();
    return requestWithStatus(method, path, body, false);
  }
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/**
 * JSON request to one of the app's /api/market/* or other read endpoints. Logs
 * in once on 401. Surfaces the server's own error message (and validation
 * details) so the model can correct an import and retry.
 */
async function requestJson<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const { status, json: raw } = await requestWithStatus(method, path, body);
  const json = (raw ?? {}) as { error?: string; details?: string[] };
  if (status < 200 || status > 299) {
    const details = json.details?.length ? `: ${json.details.join('; ')}` : '';
    throw new Error(`${json.error ?? `${method} ${path} failed (${status})`}${details}`);
  }
  return json as T;
}

export interface MarketStatus {
  enabled: boolean;
  listings: number;
  sales: number;
  lastListingSeen: string | null;
  lastSalesImport: string | null;
}

/** Whether market data is turned on, plus row counts. */
export function getMarketStatus(): Promise<MarketStatus> {
  return requestJson<MarketStatus>('GET', '/api/market/status');
}

export function importMarketListings(listings: unknown[], seenOn?: string) {
  return requestJson<{ added: number; updated: number; priceChanges: unknown[]; seenOn: string }>(
    'POST', '/api/market/listings', { listings, seenOn },
  );
}

export function importMarketSales(sales: unknown[]) {
  return requestJson<{ added: number; duplicates: number }>('POST', '/api/market/sales', { sales });
}

export async function getMarketSales(postnr: string): Promise<ComparableSale[]> {
  return (await requestJson<{ sales: ComparableSale[] }>('GET', `/api/market/sales?postnr=${encodeURIComponent(postnr)}`)).sales;
}

/** SSB average kr/m² for the postnummer's kommune and dwelling type (null when SSB has none). */
export async function getKvmpris(postnr: string, type?: string): Promise<{
  latestPrice: number | null;
  latestQuarter: string | null;
  poststed?: string;
  points?: { quarter: string; price: number | null }[];
}> {
  const q = new URLSearchParams({ postnr, ...(type ? { type } : {}) });
  return requestJson('GET', `/api/kvmpris?${q}`);
}

/**
 * The company's public accounts through the app's GET /api/brreg/:orgnr (its
 * validation, cache, rate limit and demo block apply); never Brreg directly.
 * The status is read as the page reads it (parseBrregResponse). The org number
 * names the user's employer, so a failure is a fixed message without it.
 */
export async function getBrreg(orgnr: string): Promise<BrregLookup> {
  let res: { status: number; json: unknown };
  try {
    res = await requestWithStatus('GET', `/api/brreg/${encodeURIComponent(orgnr)}`);
  } catch {
    throw new Error('the app could not be reached for the accounts lookup');
  }
  return parseBrregResponse(res.status, res.json, orgnr);
}

/** The bank-sync status the Settings card shows (GET /api/bank/status). */
export interface BankStatus {
  /** Only when a stored bank row misses its account. */
  olderRows?: OlderRows;
  linked: boolean;
  autoSyncDaily: boolean;
  connections: {
    id: string;
    aspsp: string | null;
    accounts: { key: string; name?: string; product?: string; currency?: string; iban?: string | null }[];
    lastSync: string | null;
    validUntil: string | null;
    daysLeft: number;
    needsRelink: boolean;
  }[];
  syncLog: {
    at: string;
    ok: boolean;
    added?: number;
    fetched?: number;
    total?: number;
    held?: number;
    error?: string;
    items?: { date: string; description: string; amount: number }[];
  }[];
}

export function getBankStatus(): Promise<BankStatus> {
  return requestJson<BankStatus>('GET', '/api/bank/status');
}

/** Turn the daily bank sync on or off (POST /api/bank/config). Returns the new status. */
export function setBankAutoSync(enabled: boolean): Promise<BankStatus> {
  return requestJson<BankStatus>('POST', '/api/bank/config', { autoSyncDaily: enabled });
}

/**
 * "Synkroniser nå": POST /api/bank/sync. The server fetches new rows from every
 * connected bank and merges them into the stored data itself (the same path the
 * daily sync takes), so nothing is written from here. Returns the counts, not
 * the whole transaction list the route also sends.
 */
export async function syncBank(): Promise<{ added: number; fetched: number; total: number; held?: number; rev: number }> {
  const r = await requestJson<{ added: number; fetched: number; total: number; held?: number; rev: number }>('POST', '/api/bank/sync', {});
  return { added: r.added, fetched: r.fetched, total: r.total, ...(r.held ? { held: r.held } : {}), rev: r.rev };
}

/**
 * «Fyll inn fra banken»: POST /api/bank/backfill. The server asks the banks for
 * older rows and fills in the account fields its stored rows miss, as one revision.
 */
export function backfillBank(): Promise<BackfillResult> {
  return requestJson<BackfillResult>('POST', '/api/bank/backfill', {});
}

/**
 * «Koble fra»: DELETE /api/bank/connection/:id. The server forgets the bank
 * connection (its session and accounts); the stored transactions stay. Not a
 * write to the finance data, so it is not in the revision history.
 */
export async function disconnectBank(id: string): Promise<{ removed: number; status: BankStatus }> {
  const r = await requestJson<BankStatus & { removed: number }>('DELETE', `/api/bank/connection/${encodeURIComponent(id)}`);
  const { removed, ...status } = r;
  return { removed, status };
}

/**
 * The Norges Bank policy rate in percent, as the app loads it (GET
 * /api/policyrate), or null when unknown. Best-effort, like the app: a failure
 * gives null (the server bounds its own Norges Bank fetch with a timeout).
 */
export async function getPolicyRate(): Promise<number | null> {
  try {
    const { status, json } = await requestWithStatus('GET', '/api/policyrate');
    const current = (json as { current?: unknown } | null)?.current;
    return status === 200 && typeof current === 'number' && Number.isFinite(current) ? current : null;
  } catch {
    return null;
  }
}
