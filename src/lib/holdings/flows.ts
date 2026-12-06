// Cash flows per broker account, derived from a transactions export. Only the
// rows the four "flows" tiles need are kept in the persisted blob: day, kind,
// signed amount and a content key per deposit, withdrawal or dividend. Never
// the transaction text or any other column.
//
// Rows (not monthly sums) are kept so a later import merges exactly with the
// stored ones (see mergeAccountFlows): a re-import that starts mid-month keeps
// the earlier days of that month, and a row cancelled in any import stays
// cancelled.
import { isIsoDay } from './dates';

export type FlowKind = 'in' | 'out' | 'div';

/** One deposit, withdrawal or dividend row. */
export interface FlowRow {
  /** Booking day, YYYY-MM-DD. */
  d: string;
  k: FlowKind;
  /**
   * Signed cash effect. in: money put in (a reversed deposit is negative).
   * out: money taken out (a reversed withdrawal is negative). div: net
   * dividend (withholding tax negative, a refund positive).
   */
  a: number;
  /** Content key (day, type, amount, ISIN, Verifikasjonsnummer): the same row in two exports has the same key. */
  key: string;
  /** Securities moved in or out, not cash: counted in the deposits but not
   *  in the monthly saving. Absent otherwise. */
  s?: true;
  /** A securities move with no value in the row (or no direction): `a` is 0
   *  and the account's deposits are unknown while the row is kept. Absent otherwise. */
  u?: true;
  /** A securities move valued at its Kjøpsverdi (a cost). Counted for a plain
   *  depot; for an aksjesparekonto it is not the deposit moved, so the
   *  deposits are unknown. Absent otherwise. */
  c?: true;
}

export interface AccountFlows {
  /** First and last booking day (YYYY-MM-DD) the transactions cover. */
  from: string;
  to: string;
  /** The newest MAX_FLOW_ROWS rows, oldest first. */
  rows: FlowRow[];
  /** Keys of cancelled rows, one entry per cancelled row; the newest MAX_FLOW_CANCELLED kept. */
  cancelled: string[];
  /** The day of the last import that carried this account. The rows are complete up to it. */
  asOf?: string;
  /** First booking day of the file in that last import. When it is not later
   *  than `from`, that one file alone covers every stored row: no gap between files. */
  fileFrom?: string;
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
export const MAX_FLOW_ROWS = 5000;
export const MAX_FLOW_CANCELLED = 2000;
export const MAX_FLOW_KEY = 300;
export const MAX_FLOW_AMOUNT = 1e12;
const MAX_ID = 200;
const KINDS: readonly FlowKind[] = ['in', 'out', 'div'];

/** Rows sorted by day with the newest MAX_FLOW_ROWS kept, and the newest MAX_FLOW_CANCELLED cancelled keys. */
export function capAccountFlows(f: AccountFlows): AccountFlows {
  const sorted = [...f.rows].sort((x, y) => x.d.localeCompare(y.d));
  // A move with no value is never dropped: without it the deposits would look
  // known. The oldest other rows make room, so the total stays within the cap.
  const unknown = sorted.filter(r => r.u).slice(-MAX_FLOW_ROWS);
  const others = sorted.filter(r => !r.u);
  const kept = others.slice(Math.max(0, others.length - (MAX_FLOW_ROWS - unknown.length)));
  const rows = [...unknown, ...kept].sort((x, y) => x.d.localeCompare(y.d));
  // When old rows are dropped, "since {from}" must move with them.
  // `from` follows the cash rows: a kept move with no value can be older, but
  // it already makes the deposits unknown. If the moves fill the whole cap, no
  // cash row is covered, so the period starts at its end.
  const dropped = kept.length < others.length;
  const firstKept = kept.length > 0 ? kept[0].d : f.to;
  const from = dropped && firstKept > f.from ? firstKept : f.from;
  return {
    from,
    to: f.to,
    rows,
    // A key starts with its day, so key order is day order.
    cancelled: [...f.cancelled].sort().slice(-MAX_FLOW_CANCELLED),
    ...(f.asOf ? { asOf: f.asOf } : {}),
    ...(f.fileFrom ? { fileFrom: f.fileFrom } : {}),
  };
}

function sanitizeRow(v: unknown): FlowRow | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (!isIsoDay(r.d) || !KINDS.includes(r.k as FlowKind)) return null;
  if (typeof r.a !== 'number' || !Number.isFinite(r.a) || Math.abs(r.a) > MAX_FLOW_AMOUNT) return null;
  if (!validKey(r.key)) return null;
  return {
    d: r.d, k: r.k as FlowKind, a: r.a, key: r.key,
    ...(r.s === true ? { s: true as const } : {}),
    ...(r.u === true ? { u: true as const } : {}),
    ...(r.c === true ? { c: true as const } : {}),
  };
}

function validKey(k: unknown): k is string {
  return typeof k === 'string' && k !== '' && k.length <= MAX_FLOW_KEY;
}

/**
 * Repair one stored account: hostile input. Null without real from/to days or
 * without a rows list. The earlier monthly shape (`months`) cannot be split
 * into rows, so it is dropped; it was never released, and a new transactions
 * import writes it again.
 */
export function sanitizeAccountFlows(v: unknown): AccountFlows | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if (!isIsoDay(f.from) || !isIsoDay(f.to) || !Array.isArray(f.rows)) return null;
  const rows = f.rows.map(sanitizeRow).filter((r): r is FlowRow => r !== null);
  const cancelled = Array.isArray(f.cancelled) ? f.cancelled.filter(validKey) : [];
  const [from, to] = f.from <= f.to ? [f.from, f.to] : [f.to, f.from];
  return capAccountFlows({
    from, to, rows, cancelled,
    ...(isIsoDay(f.asOf) ? { asOf: f.asOf } : {}),
    ...(isIsoDay(f.fileFrom) ? { fileFrom: f.fileFrom } : {}),
  });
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
 * Rows of several sources (export files, or the stored rows and a new import)
 * with the same transaction counted once. Per key: total = the most rows
 * (active + cancelled) any one source has, cancelled = the most cancelled rows
 * any one source has, and total − cancelled active rows are kept. So overlapping
 * periods and the same file twice count once, two equal rows inside one file
 * both count, one of two equal rows being cancelled leaves the other, and a row
 * that any source cancels is removed from a source that still shows it active.
 * Returns the kept rows and one cancelled entry per cancelled row.
 */
export function mergeTransactionFiles<R extends { key: string }, C extends { key: string }>(
  files: { rows: R[]; cancelled: C[] }[],
): { rows: R[]; cancelled: C[] } {
  const byKey = new Map<string, { total: number; cancelled: number; active: R[]; gone: C[] }>();
  for (const { rows, cancelled } of files) {
    const count = new Map<string, { active: number; cancelled: number }>();
    const at = (key: string) => {
      const s = byKey.get(key) ?? { total: 0, cancelled: 0, active: [], gone: [] };
      byKey.set(key, s);
      const c = count.get(key) ?? { active: 0, cancelled: 0 };
      count.set(key, c);
      return { s, c };
    };
    for (const r of rows) { const { s, c } = at(r.key); c.active++; s.active.push(r); }
    for (const r of cancelled) { const { s, c } = at(r.key); c.cancelled++; s.gone.push(r); }
    for (const [k, c] of count) {
      const s = byKey.get(k)!;
      s.total = Math.max(s.total, c.active + c.cancelled);
      s.cancelled = Math.max(s.cancelled, c.cancelled);
    }
  }
  const sums = [...byKey.values()];
  return {
    rows: sums.flatMap(s => s.active.slice(0, Math.max(0, s.total - s.cancelled))),
    cancelled: sums.flatMap(s => s.gone.slice(0, s.cancelled)),
  };
}

/**
 * A stored account updated with a newer import for it. The stored rows and
 * cancellations count as one more export file in mergeTransactionFiles: a row
 * both have counts once, a row only one has is kept, and a cancellation from
 * either side removes the row. So the order of imports does not matter.
 */
const latest = (a?: string, b?: string) => (a && b ? (a > b ? a : b) : a ?? b);

export function mergeAccountFlows(stored: AccountFlows, newer: AccountFlows): AccountFlows {
  const asFile = (f: AccountFlows) => ({ rows: f.rows, cancelled: f.cancelled.map(key => ({ key })) });
  const m = mergeTransactionFiles([asFile(stored), asFile(newer)]);
  return capAccountFlows({
    from: stored.from < newer.from ? stored.from : newer.from,
    to: stored.to > newer.to ? stored.to : newer.to,
    rows: m.rows,
    cancelled: m.cancelled.map(c => c.key),
    ...(latest(stored.asOf, newer.asOf) ? { asOf: latest(stored.asOf, newer.asOf) } : {}),
    // The newer import's file: a stored file that ended before it leaves a gap.
    ...((newer.fileFrom ?? stored.fileFrom) ? { fileFrom: newer.fileFrom ?? stored.fileFrom } : {}),
  });
}

const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Deposits and withdrawals (each at least 0: a reversal whose original lies
 * outside the stored rows must not make them negative) and all dividends, in
 * whole kr.
 */
export function accountTotals(f: AccountFlows): { deposits: number; withdrawals: number; dividends: number } {
  const sum = { in: 0, out: 0, div: 0 };
  for (const r of f.rows) if (KINDS.includes(r.k)) sum[r.k] += finite(r.a);
  return { deposits: Math.max(0, Math.round(sum.in)), withdrawals: Math.max(0, Math.round(sum.out)), dividends: Math.round(sum.div) };
}

/** True when a kept row moved securities with no value, so the net deposits
 *  are not known. On an aksjesparekonto (`ask`) a move valued at cost counts too. */
export const depositsUnknown = (f: AccountFlows, ask = false): boolean => unknownRows(f, ask).length > 0;

/**
 * The rows that leave the deposits unknown: every `u` row, and on an
 * aksjesparekonto the `c` rows of a security and direction whose Kjøpsverdi
 * does not sum to 0 (a move and its reversal cancel out).
 */
function unknownRows(f: AccountFlows, ask: boolean): FlowRow[] {
  const group = (r: FlowRow) => { const p = r.key.split('|'); return `${r.k}|${p[1] ?? ''}|${p[3] ?? ''}`; };
  const sums = new Map<string, number>();
  if (ask) for (const r of f.rows) if (r.c) sums.set(group(r), (sums.get(group(r)) ?? 0) + finite(r.a));
  return f.rows.filter(r => r.u === true || (ask && r.c === true && Math.abs(sums.get(group(r)) ?? 0) >= 0.005));
}

/** How many moves unknownMoves names; the rest are counted. */
export const MAX_UNKNOWN_SHOWN = 3;

/**
 * The securities moves that leave the deposits unknown (see depositsUnknown),
 * by day and transaction type: the first MAX_UNKNOWN_SHOWN, and how many more.
 * The type is read from the row's key (day|type|...), so no other text is stored.
 */
export function unknownMoves(f: AccountFlows, ask = false): { rows: { d: string; type: string }[]; more: number } {
  const all = unknownRows(f, ask);
  return {
    rows: all.slice(0, MAX_UNKNOWN_SHOWN).map(r => ({ d: r.d, type: r.key.split('|')[1] ?? '' })),
    more: Math.max(0, all.length - MAX_UNKNOWN_SHOWN),
  };
}

/** The flows of the given accounts that have any. */
function pick(flows: FlowsByAccount, ids: string[]): AccountFlows[] {
  return ids.filter(id => Object.prototype.hasOwnProperty.call(flows, id)).map(id => flows[id]);
}

/**
 * Deposits minus withdrawals over the accounts whose deposits are known, with
 * their earliest from-date. `known` and `unknown` split the accounts with
 * flows; `askIds` are the aksjesparekontoer (see depositsUnknown). Null
 * without flows; `from` is null when no account is known.
 */
export function netDeposits(flows: FlowsByAccount, ids: string[], askIds: ReadonlySet<string> = new Set()):
  { amount: number; from: string | null; known: string[]; unknown: string[] } | null {
  const withFlows = ids.filter(id => Object.prototype.hasOwnProperty.call(flows, id));
  if (withFlows.length === 0) return null;
  const known: string[] = [];
  const unknown: string[] = [];
  let amount = 0;
  let from: string | null = null;
  for (const id of withFlows) {
    const f = flows[id];
    if (depositsUnknown(f, askIds.has(id))) { unknown.push(id); continue; }
    known.push(id);
    const t = accountTotals(f);
    amount += t.deposits - t.withdrawals;
    if (from === null || f.from < from) from = f.from;
  }
  return { amount, from, known, unknown };
}

/** Market value minus net deposits: the return over the whole period the transactions cover. */
export function totalReturn(marketValue: number, net: number): number | null {
  if (!Number.isFinite(marketValue) || !Number.isFinite(net)) return null;
  return marketValue - net;
}

/**
 * Net deposits and total return over the accounts whose deposits are known,
 * with their earliest from-date; `unknown` lists the other accounts with
 * flows. Both figures null when no account is known. Null without flows.
 */
export function knownReturn(flows: FlowsByAccount, accounts: { id: string; value: number; ask: boolean }[]):
  { netDeposits: number | null; totalReturn: number | null; from: string | null; unknown: string[] } | null {
  const net = netDeposits(flows, accounts.map(a => a.id), new Set(accounts.filter(a => a.ask).map(a => a.id)));
  if (!net) return null;
  if (net.known.length === 0) return { netDeposits: null, totalReturn: null, from: null, unknown: net.unknown };
  const value = accounts.filter(a => net.known.includes(a.id)).reduce((s, a) => s + a.value, 0);
  return { netDeposits: net.amount, totalReturn: totalReturn(value, net.amount), from: net.from, unknown: net.unknown };
}

/** Net dividends in calendar year `year` over the accounts, in whole kr. Null without flows. */
export function dividendsInYear(flows: FlowsByAccount, ids: string[], year: number): number | null {
  const list = pick(flows, ids);
  if (list.length === 0) return null;
  const prefix = `${year}-`;
  let sum = 0;
  for (const f of list) for (const r of f.rows) if (r.k === 'div' && r.d.startsWith(prefix)) sum += finite(r.a);
  return Math.round(sum);
}

const monthKey = (y: number, m0: number) => {
  const d = new Date(y, m0, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/**
 * Average net deposits per month over the last 12 full months the transactions
 * are complete for: before the month of the last import (`asOf`), or before
 * `today` when that is earlier or unknown. Months before the first booking day
 * are left out, so a young account is not averaged down. A covered month with
 * no booking counts as 0. Securities moved in or out are not saving and are
 * left out. Null when no month is covered.
 */
export function avgMonthlySaving(flows: FlowsByAccount, ids: string[], today: Date): number | null {
  const list = pick(flows, ids);
  if (list.length === 0) return null;
  const firstMonth = list.reduce((m, f) => (f.from.slice(0, 7) < m ? f.from.slice(0, 7) : m), list[0].from.slice(0, 7));
  const netByMonth = new Map<string, number>();
  for (const f of list) {
    for (const r of f.rows) {
      if (r.k === 'div' || r.s) continue;
      const m = r.d.slice(0, 7);
      netByMonth.set(m, (netByMonth.get(m) ?? 0) + (r.k === 'in' ? finite(r.a) : -finite(r.a)));
    }
  }
  // Months after the last import are not known yet, so they must not count as 0.
  const asOf = list.reduce<string | undefined>((m, f) => latest(m, f.asOf), undefined);
  const ref = asOf && asOf < monthKey(today.getFullYear(), today.getMonth()) + '-01'
    ? new Date(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)) - 1, 1)
    : today;
  let sum = 0;
  let months = 0;
  for (let k = 1; k <= 12; k++) {
    const key = monthKey(ref.getFullYear(), ref.getMonth() - k);
    if (key < firstMonth) continue;
    months++;
    sum += netByMonth.get(key) ?? 0;
  }
  return months > 0 ? sum / months : null;
}
