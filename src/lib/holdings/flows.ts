// Cash flows per broker account, derived from a transactions export. Only this
// compact summary is kept in the persisted blob: never the raw transactions or
// their text. The four "flows" tiles on the holdings card read from it.

export interface AccountFlows {
  /** First and last booking day (YYYY-MM-DD) the transactions cover. */
  from: string;
  to: string;
  /** Money put in and taken out, in whole kr, both non-negative. */
  deposits: number;
  withdrawals: number;
  /** Net dividends per calendar year (withholding tax taken off, refunds added back). */
  dividendsByYear: Record<string, number>;
  /** Deposits minus withdrawals per month (YYYY-MM), most recent months kept. */
  netDepositsByMonth: Record<string, number>;
}

export type FlowsByAccount = Record<string, AccountFlows>;

/** What a transactions parser hands the import modal for one account. */
export interface TransactionsSummary {
  /** Account number, or a fallback when the file has none. */
  id: string;
  /** Rows read for the account (cancelled rows left out). */
  read: number;
  /** Of those, rows that are not a deposit, withdrawal or dividend. */
  ignored: number;
  flows: AccountFlows;
}

export const MAX_FLOW_ACCOUNTS = 50;
export const MAX_FLOW_MONTHS = 240;
const MAX_FLOW_YEARS = 100;
const MAX_ID = 200;

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Keep the keys that match `re` with finite values; the last `max` by key order. */
function numberMap(v: unknown, re: RegExp, max: number): Record<string, number> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const entries = Object.entries(v as Record<string, unknown>)
    .filter((e): e is [string, number] => re.test(e[0]) && finite(e[1]) !== undefined)
    .map(([k, n]) => [k, Math.round(n)] as [string, number])
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-max);
  return Object.fromEntries(entries);
}

export function sanitizeAccountFlows(v: unknown): AccountFlows | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if (!isDate(f.from) || !isDate(f.to)) return null;
  const [from, to] = f.from <= f.to ? [f.from, f.to] : [f.to, f.from];
  return {
    from,
    to,
    deposits: Math.max(0, Math.round(finite(f.deposits) ?? 0)),
    withdrawals: Math.max(0, Math.round(finite(f.withdrawals) ?? 0)),
    dividendsByYear: numberMap(f.dividendsByYear, /^\d{4}$/, MAX_FLOW_YEARS),
    netDepositsByMonth: numberMap(f.netDepositsByMonth, /^\d{4}-(0[1-9]|1[0-2])$/, MAX_FLOW_MONTHS),
  };
}

/** Repair a stored flows map: hostile input, so keep only well-formed accounts. */
export function sanitizeFlows(v: unknown): FlowsByAccount {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: [string, AccountFlows][] = [];
  for (const [id, raw] of Object.entries(v as Record<string, unknown>)) {
    if (out.length >= MAX_FLOW_ACCOUNTS) break;
    if (!id || id.length > MAX_ID) continue;
    const f = sanitizeAccountFlows(raw);
    if (f) out.push([id, f]);
  }
  // fromEntries defines own properties, so an id like "__proto__" stays data.
  return Object.fromEntries(out);
}

/** The flows of the given accounts that have any. */
function pick(flows: FlowsByAccount, ids: string[]): AccountFlows[] {
  return ids.filter(id => Object.prototype.hasOwnProperty.call(flows, id)).map(id => flows[id]);
}

/** Deposits minus withdrawals over the accounts, with the earliest from-date. Null without flows. */
export function netDeposits(flows: FlowsByAccount, ids: string[]): { amount: number; from: string } | null {
  const list = pick(flows, ids);
  if (list.length === 0) return null;
  let amount = 0;
  let from = list[0].from;
  for (const f of list) {
    amount += (finite(f.deposits) ?? 0) - (finite(f.withdrawals) ?? 0);
    if (f.from < from) from = f.from;
  }
  return { amount, from };
}

/** Market value minus net deposits: the return over the whole period the transactions cover. */
export function totalReturn(marketValue: number, net: number): number | null {
  if (!Number.isFinite(marketValue) || !Number.isFinite(net)) return null;
  return marketValue - net;
}

/** Net dividends in calendar year `year` over the accounts. Null without flows. */
export function dividendsInYear(flows: FlowsByAccount, ids: string[], year: number): number | null {
  const list = pick(flows, ids);
  if (list.length === 0) return null;
  return list.reduce((s, f) => s + (finite(f.dividendsByYear[String(year)]) ?? 0), 0);
}

const monthKey = (y: number, m0: number) => {
  const d = new Date(y, m0, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/**
 * Average net deposits per month over the last 12 full months before `today`.
 * Months the transactions do not cover (before the first or after the last
 * booking day) are left out of the average. Null when no month is covered.
 */
export function avgMonthlySaving(flows: FlowsByAccount, ids: string[], today: Date): number | null {
  const list = pick(flows, ids);
  if (list.length === 0) return null;
  const firstMonth = list.reduce((m, f) => (f.from.slice(0, 7) < m ? f.from.slice(0, 7) : m), list[0].from.slice(0, 7));
  const lastMonth = list.reduce((m, f) => (f.to.slice(0, 7) > m ? f.to.slice(0, 7) : m), list[0].to.slice(0, 7));
  let sum = 0;
  let months = 0;
  for (let k = 1; k <= 12; k++) {
    const key = monthKey(today.getFullYear(), today.getMonth() - k);
    if (key < firstMonth || key > lastMonth) continue;
    months++;
    for (const f of list) sum += finite(f.netDepositsByMonth[key]) ?? 0;
  }
  return months > 0 ? sum / months : null;
}
