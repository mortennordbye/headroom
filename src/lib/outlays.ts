// Outlays: money the user pays for the employer and gets back, usually with the
// next salary. A row marked `segment: 'outlay'` leaves spend, cashflow and the
// savings rate (src/lib/segments.ts). It stays "open" until it is marked
// refunded: `outlayRefund` records the month the money came back and where that
// mark came from ('manual', or 'payslip' when a payslip's reimbursement lines
// were matched to it by `matchPayslipRefunds`).
//
// The refund usually arrives inside the salary payment. When that month's budget
// income comes from an imported payslip, the payslip's net («utbetalt») includes
// the refund, so `outlayAdjustedIncomes` takes it back out: the payslip's own
// reimbursement lines when it lists them, else the refunded outlays of the month
// less any refund that came as its own deposit that month (that money is not in
// the payslip). Income the user typed, or the salary estimate, is left alone.
//
// A refund mark can carry the payslip's claim number (`ref`): set when a
// payslip line is matched to the rows (source 'payslip') or when the user links
// a line by hand (source 'manual', `linkPayslipLine`). A re-import keeps the
// hand links and matches only the lines without one; `unlinkedPayslipLines`
// lists the lines the user can still link.
//
// The employer can pay back a part: `amount` on the mark is then what came back,
// and the rest stays open. A later refund of the same row becomes the mark and
// moves the ones before it to `earlier`, so each counts in its own month
// (`refundParts`). A mark without `amount` pays back all that was still open.
// When the employer refuses the rest, `settled` closes the row and the rest is
// the user's own spending: `withoutOutlays` returns the row with only that
// amount. A refund the user typed in without a claim number, in the month and
// with the amount of a payslip line, is that line (`claimHandRefunds`), so the
// line does not pay a second time. A payslip line never closes a part on its own, since the slip does
// not say which purchase a line pays for; the app suggests it
// (`suggestedPartialRefund`) and the user confirms.
//
// A refund comes with a salary, so it counts in the month of the last payday
// (`outlayRefundMonth`). A row the user sets back from outlay to ordinary gets
// `outlayOptOut`, so an "always outlay" rule never marks it again.
// Pure + unit-tested.
import type { DailyTransaction, MonthlyPayslip } from '../context/FinanceContext';
import type { PayslipReimbursement } from './payslip/types';
import { isOutlay, resolveSegment, type TransactionSegment } from './segments';
import { isSpend } from './spend';
import { buildMatchHaystack, normalizeMatchText } from './text';
import { matchesTransferRule, type TransferRule } from './transferRules';
import { addMonthsKey, lastPayday, monthKeyFromDate } from './date';

export type OutlayRefundSource = 'manual' | 'payslip';

/** One refund of an outlay. */
interface OutlayRefundPart {
  /** 'YYYY-MM': the month the refund counts in. */
  month: string;
  source: OutlayRefundSource;
  /** The payslip claim number ('395-2026') the refund belongs to, when known. */
  ref?: string;
  /** Kroner that came back. Absent = all that was still open. */
  amount?: number;
}

/** The latest refund of an outlay, with the ones before it. */
export interface OutlayRefund extends OutlayRefundPart {
  /**
   * The month ('YYYY-MM') the user said the employer pays no more: what is not
   * refunded is the user's own spending.
   */
  settled?: string;
  /** Refunds of a part before this one, oldest first. */
  earlier?: (OutlayRefundPart & { amount: number })[];
}

/** "Payments to this merchant are always outlays." Set on new bank rows at sync. */
export interface OutlayRule {
  id: string;
  match: string;
}

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

function isRefundPart(v: unknown): v is OutlayRefundPart {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return typeof r.month === 'string' && MONTH_KEY.test(r.month) && (r.source === 'manual' || r.source === 'payslip')
    && (r.ref === undefined || (typeof r.ref === 'string' && r.ref.length > 0))
    && (r.amount === undefined || (typeof r.amount === 'number' && Number.isFinite(r.amount) && r.amount > 0));
}

export function isOutlayRefund(v: unknown): v is OutlayRefund {
  if (!isRefundPart(v)) return false;
  const { settled, earlier } = v as { settled?: unknown; earlier?: unknown };
  return (settled === undefined || (typeof settled === 'string' && MONTH_KEY.test(settled)))
    && (earlier === undefined || (Array.isArray(earlier) && earlier.every((p) => isRefundPart(p) && p.amount !== undefined)));
}

const amountOf = (tx: DailyTransaction) => (Number.isFinite(tx.amount) && tx.amount > 0 ? tx.amount : 0);

const ore = (kr: number) => Math.round(kr * 100);

/** An outlay (money out) with a valid refunded mark, for all of it or a part. */
function isRefundedOutlay(tx: DailyTransaction): tx is DailyTransaction & { outlayRefund: OutlayRefund } {
  return isOutlay(tx) && isSpend(tx) && isOutlayRefund(tx.outlayRefund);
}

/**
 * Each refund of an outlay with the kroner it paid back, oldest first; empty
 * when nothing is refunded. Together never more than the row's amount.
 */
export function refundParts(tx: DailyTransaction): (OutlayRefundPart & { amount: number })[] {
  if (!isRefundedOutlay(tx)) return [];
  const { earlier = [], ...latest } = tx.outlayRefund;
  if (!earlier.length && latest.amount === undefined) return [refundPart(latest, amountOf(tx))];
  let left = ore(amountOf(tx));
  return [...earlier, latest].map((p) => {
    const paid = p.amount === undefined ? left : Math.min(left, ore(p.amount));
    left -= paid;
    return refundPart(p, paid / 100);
  });
}

const refundPart = ({ month, source, ref }: OutlayRefundPart, amount: number) =>
  ({ month, source, ...(ref ? { ref } : {}), amount });

/** Kroner of an outlay the employer has paid back so far. */
export function outlayRefunded(tx: DailyTransaction): number {
  return refundParts(tx).reduce((sum, p) => sum + ore(p.amount), 0) / 100;
}

/** Kroner of an outlay not paid back (all of it without a refund). */
export function outlayRemainder(tx: DailyTransaction): number {
  if (!isRefundedOutlay(tx)) return amountOf(tx);
  return Math.max(0, ore(amountOf(tx)) - ore(outlayRefunded(tx))) / 100;
}

/** The kroner of a settled outlay that are the user's own spending (0 for any other row). */
export function outlayOwnShare(tx: DailyTransaction): number {
  return isRefundedOutlay(tx) && tx.outlayRefund.settled ? outlayRemainder(tx) : 0;
}

/** The outlay with these refunds in place of its own; the mark is gone when there are none. */
function withRefundParts(tx: DailyTransaction, parts: OutlayRefundPart[], settled?: string): DailyTransaction {
  const { outlayRefund: _drop, ...row } = tx;
  const last = parts.at(-1);
  if (!last) return row;
  const paid = parts.map((p) => ({ ...p, amount: p.amount ?? 0 }));
  const all = paid.reduce((sum, p) => sum + ore(p.amount), 0) >= ore(amountOf(tx));
  const earlier = paid.slice(0, -1);
  return {
    ...row,
    outlayRefund: {
      month: last.month, source: last.source,
      ...(last.ref ? { ref: last.ref } : {}),
      ...(all ? {} : { amount: last.amount }),
      ...(settled && !all ? { settled } : {}),
      ...(earlier.length ? { earlier } : {}),
    },
  };
}

/** Whether two rows have the same refunds and the same settled state. */
const sameRefunds = (a: DailyTransaction, b: DailyTransaction) =>
  JSON.stringify(refundParts(a)) === JSON.stringify(refundParts(b)) && outlayOwnShare(a) === outlayOwnShare(b);

const isLine = (month: string, ref: string) => (p: OutlayRefundPart) => p.month === month && p.ref === ref;

/** A refund the user typed in for `month` with no claim number, of `amount` kr. */
const isHandPart = (month: string, amount: number) => (p: OutlayRefundPart & { amount: number }) =>
  p.month === month && p.source === 'manual' && !p.ref && ore(p.amount) === ore(amount);

/**
 * Whether `line` may be money the user recorded on the row already: a refund by
 * hand of the same amount that is not one of the slip's own lines (typed in
 * without a claim number, with another one, or in another month).
 */
const mayBeRecorded = (tx: DailyTransaction, line: PayslipReimbursement, slip: { month: string; lines: PayslipReimbursement[] }) =>
  refundParts(tx).some((p) => p.source === 'manual' && ore(p.amount) === ore(line.amount)
    && !(p.month === slip.month && slip.lines.some((l) => l.ref === p.ref)));

/**
 * The place among a row's refunds of claim `ref` in `month`, or -1. With the
 * claim's `amount`, a refund typed in without a number counts as the claim.
 */
function lineAt(tx: DailyTransaction, month: string, ref: string, amount?: number): number {
  const parts = refundParts(tx);
  const at = parts.findIndex(isLine(month, ref));
  return at < 0 && amount !== undefined ? parts.findIndex(isHandPart(month, amount)) : at;
}

/** Whether a row holds claim `ref` in `month` already (`lineAt`). */
export const hasClaim = (tx: DailyTransaction, month: string, ref: string, amount?: number) => lineAt(tx, month, ref, amount) >= 0;

/** The row without the refund for claim `ref` in `month`; the same row when it has none. */
function withoutLine(tx: DailyTransaction, month: string, ref: string, amount?: number): DailyTransaction {
  const at = lineAt(tx, month, ref, amount);
  return at < 0 ? tx : withRefundParts(tx, refundParts(tx).filter((_, i) => i !== at));
}

/**
 * `tx` with claim `part` in place of what it had for that claim. `base` is the
 * row without it (`withoutLine`). A settled rest stays settled when the claim
 * pays the same kroner as before. The same row when nothing changes.
 */
function withLine(tx: DailyTransaction, base: DailyTransaction, part: OutlayRefundPart & { amount: number }, at: number): DailyTransaction {
  const parts: OutlayRefundPart[] = refundParts(base);
  parts.splice(at < 0 ? parts.length : at, 0, part);
  const row = withRefundParts(base, parts);
  const kept = outlayOwnShare(tx) > 0 && outlayRemainder(row) === outlayRemainder(tx)
    ? withRefundParts(base, parts, tx.outlayRefund?.settled) : row;
  return isOutlay(tx) && sameRefunds(kept, tx) ? tx : kept;
}

/** An outlay (money out) with kroner still to come back. A refund row (income) is never open. */
export function isOpenOutlay(tx: DailyTransaction): boolean {
  if (!isOutlay(tx) || !isSpend(tx)) return false;
  return !isRefundedOutlay(tx) || (!tx.outlayRefund.settled && outlayRemainder(tx) > 0);
}

/**
 * The rows that are the user's own money flow: without outlays and their
 * refunds. A settled outlay stays as an ordinary row with the amount the
 * employer did not pay back. For figures only: never save these rows.
 */
export function withoutOutlays(txs: DailyTransaction[]): DailyTransaction[] {
  if (!txs.some(isOutlay)) return txs;
  return txs.flatMap((tx) => {
    if (!isOutlay(tx)) return [tx];
    const own = outlayOwnShare(tx);
    if (!(own > 0)) return [];
    const { segment: _s, ...rest } = tx;
    return [{ ...rest, amount: own }];
  });
}

/**
 * The rows with a malformed `outlayRefund` or `outlayOptOut` removed, for load
 * and import. Returns the same array when every row is fine.
 */
export function sanitizeOutlayFields(txs: DailyTransaction[]): DailyTransaction[] {
  let changed = false;
  const next = txs.map((tx) => {
    if (!tx || typeof tx !== 'object') return tx;
    const badRefund = 'outlayRefund' in tx && !isOutlayRefund(tx.outlayRefund);
    const badOptOut = 'outlayOptOut' in tx && tx.outlayOptOut !== true;
    if (!badRefund && !badOptOut) return tx;
    changed = true;
    const row = { ...tx };
    if (badRefund) delete row.outlayRefund;
    if (badOptOut) delete row.outlayOptOut;
    return row;
  });
  return changed ? next : txs;
}

/** 'YYYY-MM-DD' of a local date. */
function dayKey(d: Date): string {
  return `${monthKeyFromDate(d)}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The month a refund marked today counts in: the month of the last payday on or
 * before today, since the refund came with that salary. Without a payday
 * setting, the current month.
 */
export function outlayRefundMonth(payday: number, today: Date): string {
  return monthKeyFromDate(lastPayday(payday, today) ?? today);
}

/**
 * The first date ('YYYY-MM-DD') a new outlay rule marks back to: the day after
 * the last payday, since payments before it came back with that salary. Without
 * a payday setting, the first day of the current month.
 */
export function outlayBackApplySince(payday: number, today: Date): string {
  const last = lastPayday(payday, today);
  if (!last) return `${monthKeyFromDate(today)}-01`;
  return dayKey(new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1));
}

/** Every open outlay, whatever its month, oldest first. */
export function openOutlays(txs: DailyTransaction[]): DailyTransaction[] {
  return txs.filter(isOpenOutlay).sort((a, b) => a.date.localeCompare(b.date));
}

/** Kroner still to come back on the rows; a missing or broken amount counts as 0. */
export function outlayTotal(txs: DailyTransaction[]): number {
  return txs.reduce((sum, tx) => sum + outlayRemainder(tx), 0);
}

/** Whether any outlay rule's match is a (case-insensitive) substring of the row's text. */
export function matchesOutlayRule(
  tx: Pick<DailyTransaction, 'merchant' | 'description'>,
  rules: OutlayRule[],
): boolean {
  if (!rules || !rules.length) return false;
  const hay = buildMatchHaystack(tx.merchant, tx.description);
  return rules.some((r) => {
    const m = normalizeMatchText(r.match);
    return !!m && hay.includes(m);
  });
}

/**
 * Whether an outlay rule marks this row. Only money out with no segment of its
 * own ('notTransfer' counts as none: the row is ordinary spending). A transfer rule wins: a payment to one of the user's own accounts is
 * never an outlay for the employer, whatever text it shares with one.
 * TWIN: `outlayRuleApplies` in server/bank.js (the bank sync), keep the two equal.
 */
export function outlayRuleApplies(
  tx: DailyTransaction,
  outlayRules: OutlayRule[],
  transferRules: TransferRule[],
): boolean {
  return isSpend(tx) && (!tx.segment || tx.segment === 'notTransfer') && !tx.outlayOptOut
    && matchesOutlayRule(tx, outlayRules) && !matchesTransferRule(tx, transferRules);
}

/**
 * A new outlay rule, applied to the rows already in the ledger that it matches,
 * dated on or after `since` ('YYYY-MM-DD', see `outlayBackApplySince`). Older
 * rows are left alone: they came back with an earlier salary. Returns the same
 * array when nothing changes.
 */
export function applyOutlayRule(
  txs: DailyTransaction[],
  rule: OutlayRule,
  transferRules: TransferRule[],
  since: string,
): DailyTransaction[] {
  const ids = new Set(outlayRuleTargets(txs, rule, transferRules, since));
  if (!ids.size) return txs;
  return txs.map((tx) => (ids.has(tx.id) ? { ...tx, segment: 'outlay' as const } : tx));
}

/** The ids `applyOutlayRule` marks, for a count or an undo. */
export function outlayRuleTargets(
  txs: DailyTransaction[],
  rule: OutlayRule,
  transferRules: TransferRule[],
  since: string,
): string[] {
  return txs.filter((tx) => tx.date >= since && outlayRuleApplies(tx, [rule], transferRules)).map((tx) => tx.id);
}

/** Undo of a back-apply: the outlays among `ids` with no refund become ordinary rows again (no opt-out). */
export function clearOutlaySegment(txs: DailyTransaction[], ids: Iterable<string>): DailyTransaction[] {
  const want = new Set(ids);
  let changed = false;
  const next = txs.map((tx) => {
    if (!want.has(tx.id) || !isOpenOutlay(tx) || isRefundedOutlay(tx)) return tx;
    changed = true;
    const { segment: _s, ...rest } = tx;
    return rest;
  });
  return changed ? next : txs;
}

/**
 * Mark the open outlays among `ids` as refunded in `month`, with the payslip
 * claim number when one is given. `amount` is the kroner that came back on each
 * row; without it, or when it covers what is open, the row is closed. A refund
 * the row has for the same claim in the same month is replaced. Rows that are
 * not open outlays are left as they are. Returns the same array when
 * nothing changes, the month is not a 'YYYY-MM' key or the amount is not
 * positive.
 */
export function markOutlaysRefunded(
  txs: DailyTransaction[],
  ids: Iterable<string>,
  month: string,
  source: OutlayRefundSource,
  ref?: string,
  amount?: number,
): DailyTransaction[] {
  if (!MONTH_KEY.test(month) || (amount !== undefined && !(ore(amount) > 0))) return txs;
  const want = new Set(ids);
  let changed = false;
  const next = txs.map((tx) => {
    if (!want.has(tx.id)) return tx;
    const base = ref ? withoutLine(tx, month, ref, amount) : tx;
    if (!isOpenOutlay(base)) return tx;
    const open = outlayRemainder(base);
    const paid = amount === undefined ? open : Math.min(ore(amount) / 100, open);
    const row = withLine(tx, base, { month, source, ...(ref ? { ref } : {}), amount: paid }, ref ? lineAt(tx, month, ref, amount) : -1);
    if (row !== tx) changed = true;
    return row;
  });
  return changed ? next : txs;
}

/**
 * The row with a new kind and segment, as an edit sets them (resolveSegment).
 * The refunded mark stays only while the row is still an outlay of money out;
 * a row set back to ordinary spending, or turned into income, loses it. A row
 * that stops being an outlay gets `outlayOptOut`, so a rule never marks it
 * again; a row made an outlay again loses that mark.
 */
export function withSegment(
  tx: DailyTransaction,
  kind: 'income' | 'expense',
  requested: TransactionSegment | undefined,
): DailyTransaction {
  const segment = resolveSegment(tx, kind, requested);
  const { segment: _s, outlayRefund, outlayOptOut, ...rest } = tx;
  const keepRefund = outlayRefund && segment === 'outlay' && kind !== 'income';
  const optOut = segment !== 'outlay' && (outlayOptOut || tx.segment === 'outlay');
  return {
    ...rest, kind,
    ...(segment ? { segment } : {}),
    ...(keepRefund ? { outlayRefund } : {}),
    ...(optOut ? { outlayOptOut: true as const } : {}),
  };
}

/**
 * The employer pays no more on the open outlays among `ids`: what is still open
 * becomes the user's own spending; `month` ('YYYY-MM') is when the user said
 * so. A row with no refund at all becomes an ordinary row, as the row editor
 * sets it (`withSegment`). Returns the same
 * array when nothing changes.
 */
export function settleOutlays(txs: DailyTransaction[], ids: Iterable<string>, month: string): DailyTransaction[] {
  const want = new Set(ids);
  let changed = false;
  const next = txs.map((tx) => {
    if (!want.has(tx.id) || !isOpenOutlay(tx)) return tx;
    changed = true;
    return isRefundedOutlay(tx) ? withRefundParts(tx, refundParts(tx), month) : withSegment(tx, 'expense', undefined);
  });
  return changed ? next : txs;
}

/**
 * One step back on a refunded outlay: a settled row waits for the rest again,
 * else its latest refund is taken off. Returns the same array when `id` has no
 * refund.
 */
export function undoLatestRefund(txs: DailyTransaction[], id: string): DailyTransaction[] {
  if (!txs.some((tx) => tx.id === id && isRefundedOutlay(tx))) return txs;
  return txs.map((tx) => {
    if (tx.id !== id) return tx;
    const parts = refundParts(tx);
    return withRefundParts(tx, outlayOwnShare(tx) > 0 ? parts : parts.slice(0, -1));
  });
}

/** The rows among `ids` lose every refund and are open again in full. */
export function clearOutlayRefund(txs: DailyTransaction[], ids: Iterable<string>): DailyTransaction[] {
  const want = new Set(ids);
  let changed = false;
  const next = txs.map((tx) => {
    if (!want.has(tx.id) || !tx.outlayRefund) return tx;
    changed = true;
    const { outlayRefund: _drop, ...rest } = tx;
    return rest;
  });
  return changed ? next : txs;
}

/**
 * Outlays (money out) with a refund in one of `months`, or with the rest
 * settled in one of `settledMonths`, newest refund first.
 */
export function refundedOutlays(txs: DailyTransaction[], months: string[], settledMonths: string[] = []): DailyTransaction[] {
  return txs
    .filter((tx) => refundParts(tx).some((p) => months.includes(p.month))
      || (outlayOwnShare(tx) > 0 && settledMonths.includes(tx.outlayRefund!.settled!)))
    .sort((a, b) => (b.outlayRefund!.month.localeCompare(a.outlayRefund!.month)) || b.date.localeCompare(a.date));
}

/** Kroner of outlays refunded per refund month ('YYYY-MM' -> kr). */
export function refundedOutlaysByMonth(txs: DailyTransaction[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tx of txs) {
    for (const p of refundParts(tx)) out[p.month] = (out[p.month] ?? 0) + p.amount;
  }
  return out;
}

/** Kroner of refunds that came as their own deposit (income rows marked outlay), per month of the row. */
export function refundDepositsByMonth(txs: DailyTransaction[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tx of txs) {
    if (!isOutlay(tx) || isSpend(tx) || typeof tx.date !== 'string') continue;
    const m = tx.date.slice(0, 7);
    out[m] = (out[m] ?? 0) + amountOf(tx);
  }
  return out;
}

/** Whether the month's budget income is an imported payslip's net, not a figure the user typed. */
export function isPayslipIncome(
  monthlyIncomes: Record<string, number>,
  payslips: Record<string, MonthlyPayslip>,
  month: string,
): boolean {
  const income = monthlyIncomes[month];
  const net = payslips[month]?.net;
  return typeof income === 'number' && Number.isFinite(income)
    && typeof net === 'number' && Number.isFinite(net)
    && Math.abs(income - net) < 0.005;
}

/**
 * The month incomes with each month that has a stored payslip but no income of
 * its own filled in with the payslip's net. Such a month comes from an import
 * that adds a payslip without an income (a Skatteetaten import); without this it
 * would fall back to the salary estimate. A stored income always wins. A
 * negative net (benefits in kind taxed above the cash pay) is not a budget
 * income and is left to the estimate. Returns the same object when nothing is
 * filled.
 */
export function withPayslipIncomes(
  monthlyIncomes: Record<string, number>,
  payslips: Record<string, MonthlyPayslip>,
): Record<string, number> {
  let out: Record<string, number> | null = null;
  for (const [month, p] of Object.entries(payslips)) {
    if (monthlyIncomes[month] !== undefined || typeof p?.net !== 'number' || !Number.isFinite(p.net) || p.net < 0) continue;
    out ??= { ...monthlyIncomes };
    out[month] = p.net;
  }
  return out ?? monthlyIncomes;
}

/**
 * Kroner of reimbursements a stored payslip lists, or null when it carries no
 * reimbursement data. A broken or negative line amount counts as 0.
 */
export function payslipReimbursementTotal(payslip: MonthlyPayslip | undefined): number | null {
  const lines = payslip?.reimbursements;
  if (!Array.isArray(lines)) return null;
  return lines.reduce((sum, l) => sum + (l && Number.isFinite(l.amount) && l.amount > 0 ? l.amount : 0), 0);
}

/**
 * The month-income overrides with each payslip-derived month reduced by the
 * refunds inside the payslip's net, never below 0. When the stored payslip
 * lists its reimbursement lines, the cut is exactly their total: matched or
 * not, and whatever was marked refunded by hand that month. Otherwise the cut
 * is the outlays refunded in that month, less any refund that came as its own
 * deposit in that month (it is not in the payslip; cut floored at 0). Months
 * whose income the user typed (it differs from the payslip net) or that have
 * no override are left as they are. Returns the same object when nothing
 * changes.
 */
export function outlayAdjustedIncomes(
  monthlyIncomes: Record<string, number>,
  payslips: Record<string, MonthlyPayslip>,
  txs: DailyTransaction[],
): Record<string, number> {
  const refunded = refundedOutlaysByMonth(txs);
  const deposits = refundDepositsByMonth(txs);
  const months = new Set([...Object.keys(refunded), ...Object.keys(payslips)]);
  let out: Record<string, number> | null = null;
  for (const month of months) {
    const listed = payslipReimbursementTotal(payslips[month]);
    const kr = listed ?? (refunded[month] ?? 0) - (deposits[month] ?? 0);
    if (!(kr > 0) || !isPayslipIncome(monthlyIncomes, payslips, month)) continue;
    out ??= { ...monthlyIncomes };
    out[month] = Math.max(0, monthlyIncomes[month] - kr);
  }
  return out ?? monthlyIncomes;
}

/** Kroner the budget took out of `month`'s stored income for refunded outlays (0 when none). */
export function outlayIncomeCut(
  storedIncomes: Record<string, number>,
  budgetIncomes: Record<string, number>,
  month: string,
): number {
  const cut = (storedIncomes[month] ?? 0) - (budgetIncomes[month] ?? 0);
  return Number.isFinite(cut) && cut > 0 ? cut : 0;
}

/**
 * What the income editor shows for `month`: the stored figure (an imported
 * payslip's net stays the net, so saving it unchanged keeps the outlay cut),
 * else the figure the budget uses.
 */
export function incomeEditValue(storedIncomes: Record<string, number>, month: string, effective: number): number {
  return storedIncomes[month] ?? effective;
}

/** One reimbursement line of a payslip and the open outlays it pays back. */
export interface PayslipRefundMatch {
  ref: string;
  amount: number;
  ids: string[];
}

export interface PayslipRefundResult {
  matched: PayslipRefundMatch[];
  unmatched: PayslipReimbursement[];
}

/** Most open outlays a line is matched against as a sum; with more, the line is left for the user. */
export const MAX_COMBO_CANDIDATES = 20;

/**
 * The open outlays each payslip reimbursement line pays back. Only open
 * outlays dated on or before `payDate` ('YYYY-MM-DD') count, and each row is
 * used once, with the amount still open on it. First every line takes an outlay
 * of the same amount (to the øre), oldest first. A line still without one then takes the smallest set of the
 * rows left whose amounts add up to it exactly: rows of one merchant first,
 * then the oldest. With more than MAX_COMBO_CANDIDATES rows that could fit,
 * the line is left unmatched. A line never pays the rest of a row it may have
 * paid already (`mayBeRecorded`; `slip` is the whole payslip). Lines with no
 * match come back in `unmatched`.
 */
export function matchPayslipRefunds(
  txs: DailyTransaction[],
  lines: PayslipReimbursement[],
  payDate: string,
  slip: { month: string; lines: PayslipReimbursement[] } = { month: '', lines: [] },
): PayslipRefundResult {
  const pool = openOutlays(txs).filter((tx) => typeof tx.date === 'string' && tx.date.slice(0, 10) <= payDate && outlayRemainder(tx) > 0);
  const used = new Set<string>();
  const ids: (string[] | null)[] = lines.map(() => null);
  const valid = (line: PayslipReimbursement) => Number.isFinite(line.amount) && line.amount > 0;

  lines.forEach((line, i) => {
    if (!valid(line)) return;
    const hit = pool.find((tx) => !used.has(tx.id) && ore(outlayRemainder(tx)) === ore(line.amount) && !mayBeRecorded(tx, line, slip));
    if (!hit) return;
    used.add(hit.id);
    ids[i] = [hit.id];
  });

  lines.forEach((line, i) => {
    if (ids[i] || !valid(line)) return;
    const target = ore(line.amount);
    const fits = pool.filter((tx) => !used.has(tx.id) && ore(outlayRemainder(tx)) < target && !mayBeRecorded(tx, line, slip));
    if (fits.length < 2 || fits.length > MAX_COMBO_CANDIDATES) return;
    const set = smallestExactSet(fits, target);
    if (!set) return;
    for (const tx of set) used.add(tx.id);
    ids[i] = set.map((tx) => tx.id);
  });

  const matched: PayslipRefundMatch[] = [];
  const unmatched: PayslipReimbursement[] = [];
  lines.forEach((line, i) => {
    const hit = ids[i];
    if (hit) matched.push({ ref: line.ref, amount: line.amount, ids: hit });
    else unmatched.push(line);
  });
  return { matched, unmatched };
}

/**
 * The open outlay an unmatched payslip line may pay back in part: the only one
 * dated on or before `payDate` with more open than the line. Null when more
 * than one fits, when an ordinary purchase in the link window has exactly the
 * line's amount (then that is the likelier one), when the line may be on the
 * outlay already (`mayBeRecorded`), or while a refund typed in for `month` (the
 * slip's month) has no claim number: it may be this line, or this line and
 * others together. `lines` are all the slip's lines. A suggestion only.
 */
export function suggestedPartialRefund(
  txs: DailyTransaction[],
  line: PayslipReimbursement,
  payDate: string,
  month: string,
  lines: PayslipReimbursement[],
): DailyTransaction | null {
  const target = ore(line.amount);
  if (!(target > 0)) return null;
  if (txs.some((tx) => refundParts(tx).some((p) => p.month === month && p.source === 'manual' && !p.ref))) return null;
  const inTime = txs.filter((tx) => typeof tx.date === 'string' && tx.date.slice(0, 10) <= payDate);
  const fits = openOutlays(inTime).filter((tx) => ore(outlayRemainder(tx)) > target);
  if (fits.length !== 1 || mayBeRecorded(fits[0], line, { month, lines })) return null;
  const since = linkSince(payDate);
  const exact = inTime.some((tx) => isSpend(tx) && !isOutlay(tx) && tx.segment !== 'transfer'
    && tx.date.slice(0, 10) >= since && ore(amountOf(tx)) === target);
  return exact ? null : fits[0];
}

/**
 * The pay date ('YYYY-MM-DD') of `month`'s payslip: the slip's own when it is
 * stored, else the nominal payday (a day past the month's length lands on its
 * last day), else the month's end.
 */
export function payslipPayDate(payslip: MonthlyPayslip | undefined | null, month: string, payday: number): string {
  if (typeof payslip?.payDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payslip.payDate)) return payslip.payDate;
  const [y, m] = month.split('-').map(Number);
  const day = lastPayday(payday, new Date(y, m, 0));
  return `${month}-${day ? String(day.getDate()).padStart(2, '0') : '31'}`;
}

/**
 * The refunds the user typed in for `month` without a claim number get the
 * number of the payslip line with the same amount, so that line is not matched,
 * listed or suggested again. Lines a row carries already are left alone. With
 * more such refunds than lines of an amount, nothing is guessed: the lines come
 * back in `unclear` for the user to link. Returns the same array when nothing
 * changes.
 */
export function claimHandRefunds(
  txs: DailyTransaction[],
  lines: PayslipReimbursement[],
  month: string,
): { txs: DailyTransaction[]; unclear: ReadonlySet<PayslipReimbursement> } {
  const free = linesWithoutRows(txs, lines, month);
  const unclear = new Set<PayslipReimbursement>();
  let out = txs;
  for (const amount of new Set(free.map((l) => ore(l.amount)))) {
    const same = free.filter((l) => ore(l.amount) === amount);
    const hits = txs.flatMap((tx) => refundParts(tx).flatMap((p, at) => (isHandPart(month, amount / 100)(p) ? [{ id: tx.id, at }] : [])));
    if (hits.length > same.length) same.forEach((l) => unclear.add(l));
    else hits.forEach(({ id, at }, k) => {
      out = out.map((tx) => (tx.id !== id ? tx : withRefundParts(
        tx, refundParts(tx).map((p, i) => (i === at ? { ...p, ref: same[k].ref } : p)), tx.outlayRefund?.settled)));
    });
  }
  return { txs: out, unclear };
}

/**
 * A payslip for `month` applied to the ledger: refunds typed in by hand get the
 * number of the line they are (`claimHandRefunds`), the outlays an earlier import of
 * that month marked refunded are opened again (a re-import starts over), then
 * the lines without a hand link (`linkPayslipLine`) are matched
 * (`matchPayslipRefunds`) and the matched rows marked refunded in `month` with
 * source 'payslip' and the line's claim number. A hand-linked line is in
 * neither `matched` nor `unmatched`; a line that may be one of several typed
 * refunds is always in `unmatched`. `reopened` lists the earlier matches that
 * are open again afterwards (not matched this time). With no lines it only
 * reopens. Returns the same array when nothing changes.
 */
export function applyPayslipRefunds(
  txs: DailyTransaction[],
  lines: PayslipReimbursement[],
  month: string,
  payDate: string,
): { txs: DailyTransaction[]; result: PayslipRefundResult; reopened: string[] } {
  const fromSlip = (p: OutlayRefundPart) => p.month === month && p.source === 'payslip';
  const claimed = claimHandRefunds(txs, lines, month);
  const earlier = txs.filter((tx) => refundParts(tx).some(fromSlip)).map((tx) => tx.id);
  const cleared = claimed.txs.map((tx) => {
    const parts = refundParts(tx);
    return parts.some(fromSlip) ? withRefundParts(tx, parts.filter((p) => !fromSlip(p))) : tx;
  });
  const handLinked = new Set(claimed.txs.flatMap((tx) => (
    refundParts(tx).flatMap((p) => (p.month === month && p.source === 'manual' && p.ref ? [p.ref] : [])))));
  const free = lines.filter((l) => !handLinked.has(l.ref));
  const { matched, unmatched } = matchPayslipRefunds(cleared, free.filter((l) => !claimed.unclear.has(l)), payDate, { month, lines });
  const result = { matched, unmatched: free.filter((l) => claimed.unclear.has(l) || unmatched.includes(l)) };
  const marked = result.matched.reduce((acc, m) => markOutlaysRefunded(acc, m.ids, month, 'payslip', m.ref), cleared);
  const again = new Set(result.matched.flatMap((m) => m.ids));
  const reopened = earlier.filter((id) => !again.has(id));
  const same = marked.every((tx, i) => sameRefunds(tx, txs[i]));
  return { txs: same ? txs : marked, result, reopened };
}

/**
 * The kroner of a row that claim `ref` of `amount` kr in `month` can pay back:
 * what is not refunded, plus what the claim pays already.
 */
export function linkableAmount(tx: DailyTransaction, month: string, ref: string, amount?: number): number {
  return outlayRemainder(withoutLine(tx, month, ref, amount));
}

/**
 * How a claim of `amount` kr is shared over rows with `open` kr each. A claim
 * that covers them all pays each in full. One that is short pays the largest
 * row (the first of equals) in part and the others in full. Null when the claim
 * is too small for that, so a row would get nothing.
 */
export function shareClaim(open: number[], amount: number): number[] | null {
  const short = open.reduce((sum, kr) => sum + ore(kr), 0) - ore(amount);
  if (!(short > 0)) return open;
  const largest = open.indexOf(Math.max(...open));
  const paid = ore(open[largest]) - short;
  return paid > 0 ? open.map((kr, i) => (i === largest ? paid / 100 : kr)) : null;
}

/**
 * Link a payslip line to the rows the user picked: each row among `ids` that
 * is money out and not an own-account transfer becomes an outlay (as the row
 * editor sets it, `withSegment`) refunded in `month` with source 'manual' and
 * the claim number `ref`. `amount` is the line's kroner: when it is less than
 * the rows have open, one row is refunded in part (`shareClaim`). Without it
 * each row is refunded in full. A refund of `amount` typed in for a picked row
 * in that month is the claim itself, not one more. Rows linked to `ref` in `month` before and not
 * among `ids` lose that refund (they stay outlays, open). Returns the same
 * array when nothing changes, the month is not a 'YYYY-MM' key or the amount
 * cannot cover every row.
 */
export function linkPayslipLine(
  txs: DailyTransaction[],
  ids: Iterable<string>,
  month: string,
  ref: string,
  amount?: number,
): DailyTransaction[] {
  if (!MONTH_KEY.test(month) || !ref) return txs;
  const want = new Set(ids);
  const base = txs.map((tx) => withoutLine(tx, month, ref, want.has(tx.id) ? amount : undefined));
  const picked = base.filter((tx) => want.has(tx.id) && isSpend(tx) && tx.segment !== 'transfer'
    && (!isRefundedOutlay(tx) || outlayRemainder(tx) > 0));
  const open = picked.map(outlayRemainder);
  const shares = amount === undefined ? open : shareClaim(open, amount);
  if (!shares) return txs;
  const shareOf = new Map(picked.map((tx, i) => [tx.id, shares[i]]));
  let changed = false;
  const next = base.map((tx, i) => {
    const before = txs[i];
    const share = shareOf.get(tx.id);
    const row = share === undefined ? tx : withLine(
      before, isOutlay(tx) ? tx : withSegment(tx, 'expense', 'outlay'),
      { month, source: 'manual', ref, amount: share }, lineAt(before, month, ref, amount));
    if (row !== before) changed = true;
    return row;
  });
  return changed ? next : txs;
}

/**
 * The payslip lines of `month` no row is linked to. A line is linked when a
 * refunded outlay of that month carries its claim number. Rows marked by an
 * import from before claim numbers were stored carry none; the lines they
 * still match (`matchPayslipRefunds`) count as linked too, and so does a line
 * the user typed in as a refund (`claimHandRefunds`).
 */
export function unlinkedPayslipLines(
  txs: DailyTransaction[],
  lines: PayslipReimbursement[],
  month: string,
): PayslipReimbursement[] {
  return linesWithoutRows(claimHandRefunds(txs, lines, month).txs, lines, month);
}

function linesWithoutRows(txs: DailyTransaction[], lines: PayslipReimbursement[], month: string): PayslipReimbursement[] {
  const refunded = txs.flatMap((tx) => refundParts(tx).filter((p) => p.month === month).map((part) => ({ tx, part })));
  const linked = new Set(refunded.flatMap(({ part }) => (part.ref ? [part.ref] : [])));
  const rest = lines.filter((l) => l && Number.isFinite(l.amount) && l.amount > 0 && !linked.has(l.ref));
  const legacy = refunded.filter(({ part }) => !part.ref && part.source === 'payslip');
  if (!legacy.length || !rest.length) return rest;
  const asOpen = legacy.map(({ tx: { outlayRefund: _r, ...row }, part }) => ({ ...row, amount: part.amount }));
  return matchPayslipRefunds(asOpen, rest, '9999-12-31').unmatched;
}

/** How many months back from the pay date the link list reaches. */
export const LINK_CANDIDATE_MONTHS = 4;

const linkSince = (until: string) => `${addMonthsKey(until.slice(0, 7), -LINK_CANDIDATE_MONTHS)}${until.slice(7, 10)}`;

/**
 * The rows a payslip line can be linked to, newest first: money out dated on
 * or before `until` ('YYYY-MM-DD') and in the LINK_CANDIDATE_MONTHS before it,
 * not an own-account transfer (`transferIds` or the 'transfer' segment), and
 * not refunded in full (a settled rest can still be paid), except the rows
 * that hold claim `ref` of `amount` kr in `month` already.
 */
export function outlayLinkCandidates(
  txs: DailyTransaction[],
  opts: { month: string; ref: string; amount?: number; until: string; transferIds: ReadonlySet<string> },
): DailyTransaction[] {
  const since = linkSince(opts.until);
  return txs
    .filter((tx) => {
      if (typeof tx.date !== 'string' || !isSpend(tx) || amountOf(tx) <= 0) return false;
      const day = tx.date.slice(0, 10);
      if (day > opts.until || day < since) return false;
      if (tx.segment === 'transfer' || opts.transferIds.has(tx.id)) return false;
      return !isRefundedOutlay(tx) || outlayRemainder(tx) > 0 || hasClaim(tx, opts.month, opts.ref, opts.amount);
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

const merchantKey = (tx: DailyTransaction) => normalizeMatchText(tx.merchant || tx.description || '');

/**
 * The smallest set of `rows` (oldest first) whose øre add up to `target`: among
 * sets of that size, the first whose rows share one merchant, else the first
 * found (the oldest rows). Null when no set adds up.
 */
function smallestExactSet(rows: DailyTransaction[], target: number): DailyTransaction[] | null {
  const amounts = rows.map((tx) => ore(outlayRemainder(tx)));
  if (amounts.reduce((a, b) => a + b, 0) < target) return null;
  for (let size = 2; size <= rows.length; size++) {
    const found: { first?: number[]; sameMerchant?: number[] } = {};
    const pick: number[] = [];
    const walk = (start: number, sum: number): boolean => {
      if (pick.length === size) {
        if (sum !== target) return false;
        found.first ??= [...pick];
        const key = merchantKey(rows[pick[0]]);
        if (pick.every((j) => merchantKey(rows[j]) === key)) { found.sameMerchant = [...pick]; return true; }
        return false;
      }
      for (let j = start; j <= rows.length - (size - pick.length); j++) {
        if (sum + amounts[j] > target) continue;
        pick.push(j);
        const done = walk(j + 1, sum + amounts[j]);
        pick.pop();
        if (done) return true;
      }
      return false;
    };
    walk(0, 0);
    const best = found.sameMerchant ?? found.first;
    if (best) return best.map((j) => rows[j]);
  }
  return null;
}
