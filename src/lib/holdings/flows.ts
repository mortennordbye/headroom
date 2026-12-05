// Cash flows per broker account, derived from a transactions export. Only this
// compact summary is kept in the persisted blob: never the raw transactions or
// their text. The four "flows" tiles on the holdings card read from it.
//
// The summary is kept per month, so a later import for a shorter period can be
// merged with a stored, longer one (see mergeAccountFlows) instead of replacing it.
import { isIsoDay } from './dates';

/** Signed sums for one month, in whole kr. */
export interface MonthFlows {
  /** Money put in. A reversed deposit makes it smaller, and it can go below 0. */
  in: number;
  /** Money taken out. A reversed withdrawal makes it smaller. */
  out: number;
  /** Net dividends (withholding tax taken off, refunds added back). */
  div: number;
}

export interface AccountFlows {
  /** First and last booking day (YYYY-MM-DD) the transactions cover. */
  from: string;
  to: string;
  /** Per month (YYYY-MM) with any flow; the newest MAX_FLOW_MONTHS kept. */
  months: Record<string, MonthFlows>;
}

export type FlowsByAccount = Record<string, AccountFlows>;

/** What a transactions parser hands the import modal for one account. */
export interface TransactionsSummary {
  /** Account number. */
  id: string;
  /** Rows read for the account (cancelled rows left out). */
  read: number;
  /** Of those, rows that are not a deposit, withdrawal or dividend. */
  ignored: number;
  flows: AccountFlows;
}

export const MAX_FLOW_ACCOUNTS = 50;
export const MAX_FLOW_MONTHS = 240;
const MAX_ID = 200;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The newest `MAX_FLOW_MONTHS` months, in key order. */
export function capMonths(months: Record<string, MonthFlows>): Record<string, MonthFlows> {
  const entries = Object.entries(months).sort((a, b) => a[0].localeCompare(b[0])).slice(-MAX_FLOW_MONTHS);
  // fromEntries defines own properties, so a key like "__proto__" stays data.
  return Object.fromEntries(entries);
}

function sanitizeMonths(v: unknown): Record<string, MonthFlows> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const num = (x: unknown) => Math.round(finite(x) ?? 0);
  const out: Record<string, MonthFlows> = {};
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!MONTH_RE.test(k) || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const m = raw as Record<string, unknown>;
    out[k] = { in: num(m.in), out: num(m.out), div: num(m.div) };
  }
  return capMonths(out);
}

/**
 * Repair one stored summary: hostile input. Null without real from/to days or
 * without a months map. The earlier shape (totals plus dividendsByYear and
 * netDepositsByMonth) cannot be split into months, so it is dropped; it was
 * never released, and a new transactions import writes it again.
 */
export function sanitizeAccountFlows(v: unknown): AccountFlows | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if (!isIsoDay(f.from) || !isIsoDay(f.to)) return null;
  const months = sanitizeMonths(f.months);
  if (!months) return null;
  const [from, to] = f.from <= f.to ? [f.from, f.to] : [f.to, f.from];
  return { from, to, months };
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

/**
 * A stored summary updated with a newer one for the same account. The months
 * the newer file covers (its from-month to its to-month, both included) come
 * from the newer file; the other months keep the stored figures. So a short,
 * recent export does not wipe a longer history. A boundary month is taken whole
 * from the newer file: if that file starts mid-month, flows earlier in that
 * month that only the stored summary had are lost.
 */
export function mergeAccountFlows(stored: AccountFlows, newer: AccountFlows): AccountFlows {
  const first = newer.from.slice(0, 7);
  const last = newer.to.slice(0, 7);
  const kept = Object.entries(stored.months).filter(([k]) => k < first || k > last);
  return {
    from: stored.from < newer.from ? stored.from : newer.from,
    to: stored.to > newer.to ? stored.to : newer.to,
    months: capMonths(Object.fromEntries([...kept, ...Object.entries(newer.months)])),
  };
}

/**
 * Deposits and withdrawals (each at least 0: a reversal whose original lies
 * outside the stored months must not make them negative) and all dividends.
 */
export function accountTotals(f: AccountFlows): { deposits: number; withdrawals: number; dividends: number } {
  let into = 0;
  let out = 0;
  let dividends = 0;
  for (const m of Object.values(f.months)) {
    into += finite(m.in) ?? 0;
    out += finite(m.out) ?? 0;
    dividends += finite(m.div) ?? 0;
  }
  return { deposits: Math.max(0, into), withdrawals: Math.max(0, out), dividends };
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
    const t = accountTotals(f);
    amount += t.deposits - t.withdrawals;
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
  const prefix = `${year}-`;
  let sum = 0;
  for (const f of list) {
    for (const [k, m] of Object.entries(f.months)) if (k.startsWith(prefix)) sum += finite(m.div) ?? 0;
  }
  return sum;
}

const monthKey = (y: number, m0: number) => {
  const d = new Date(y, m0, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/**
 * Average net deposits per month over the last 12 full months before `today`.
 * Months before the first booking day are left out, so a young account is not
 * averaged down. Months after the last booking count as 0: no booking means
 * nothing was saved. Null when no month is covered.
 */
export function avgMonthlySaving(flows: FlowsByAccount, ids: string[], today: Date): number | null {
  const list = pick(flows, ids);
  if (list.length === 0) return null;
  const firstMonth = list.reduce((m, f) => (f.from.slice(0, 7) < m ? f.from.slice(0, 7) : m), list[0].from.slice(0, 7));
  let sum = 0;
  let months = 0;
  for (let k = 1; k <= 12; k++) {
    const key = monthKey(today.getFullYear(), today.getMonth() - k);
    if (key < firstMonth) continue;
    months++;
    for (const f of list) {
      const m = Object.prototype.hasOwnProperty.call(f.months, key) ? f.months[key] : undefined;
      if (m) sum += (finite(m.in) ?? 0) - (finite(m.out) ?? 0);
    }
  }
  return months > 0 ? sum / months : null;
}
