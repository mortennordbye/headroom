// Outlays: money the user pays for the employer and gets back, usually with the
// next salary. A row marked `segment: 'outlay'` leaves spend, cashflow and the
// savings rate (src/lib/segments.ts). It stays "open" until it is marked
// refunded: `outlayRefund` records the month the money came back and where that
// mark came from ('manual' today; a payslip import can call the same helper).
//
// The refund usually arrives inside the salary payment. When that month's budget
// income comes from an imported payslip, the payslip's net («utbetalt») includes
// the refund, so `outlayAdjustedIncomes` takes the refunded outlays of the month
// back out. Income the user typed, or the salary estimate, is left alone.
// Pure + unit-tested.
import type { DailyTransaction, MonthlyPayslip } from '../context/FinanceContext';
import { isOutlay, resolveSegment, type TransactionSegment } from './segments';
import { isSpend } from './spend';
import { buildMatchHaystack, normalizeMatchText } from './text';
import { matchesTransferRule, type TransferRule } from './transferRules';

export type OutlayRefundSource = 'manual' | 'payslip';

export interface OutlayRefund {
  /** 'YYYY-MM': the month the refund counts in. */
  month: string;
  source: OutlayRefundSource;
}

/** "Payments to this merchant are always outlays." Set on new bank rows at sync. */
export interface OutlayRule {
  id: string;
  match: string;
}

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isOutlayRefund(v: unknown): v is OutlayRefund {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return typeof r.month === 'string' && MONTH_KEY.test(r.month) && (r.source === 'manual' || r.source === 'payslip');
}

const amountOf = (tx: DailyTransaction) => (Number.isFinite(tx.amount) && tx.amount > 0 ? tx.amount : 0);

/** An outlay (money out) that is not marked refunded yet. A refund row (income) is never open. */
export function isOpenOutlay(tx: DailyTransaction): boolean {
  return isOutlay(tx) && isSpend(tx) && !tx.outlayRefund;
}

/** Every open outlay, whatever its month, oldest first. */
export function openOutlays(txs: DailyTransaction[]): DailyTransaction[] {
  return txs.filter(isOpenOutlay).sort((a, b) => a.date.localeCompare(b.date));
}

/** Sum of the rows' booked NOK amounts; a missing or broken amount counts as 0. */
export function outlayTotal(txs: DailyTransaction[]): number {
  return txs.reduce((sum, tx) => sum + amountOf(tx), 0);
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
 * own. A transfer rule wins: a payment to one of the user's own accounts is
 * never an outlay for the employer, whatever text it shares with one.
 * TWIN: `outlayRuleApplies` in server/bank.js (the bank sync), keep the two equal.
 */
export function outlayRuleApplies(
  tx: DailyTransaction,
  outlayRules: OutlayRule[],
  transferRules: TransferRule[],
): boolean {
  return isSpend(tx) && !tx.segment && matchesOutlayRule(tx, outlayRules) && !matchesTransferRule(tx, transferRules);
}

/**
 * A new outlay rule, applied to the rows already in the ledger that it matches,
 * dated on or after `since` ('YYYY-MM-DD'). Older rows are left alone: they are
 * most likely refunded long ago, and would otherwise fill the open list.
 * Returns the same array when nothing changes.
 */
export function applyOutlayRule(
  txs: DailyTransaction[],
  rule: OutlayRule,
  transferRules: TransferRule[],
  since: string,
): DailyTransaction[] {
  let changed = false;
  const next = txs.map((tx) => {
    if (tx.date < since || !outlayRuleApplies(tx, [rule], transferRules)) return tx;
    changed = true;
    return { ...tx, segment: 'outlay' as const };
  });
  return changed ? next : txs;
}

/**
 * Mark the open outlays among `ids` as refunded in `month`. Rows that are not
 * open outlays are left as they are. Returns the same array when nothing changes
 * or the month is not a 'YYYY-MM' key.
 */
export function markOutlaysRefunded(
  txs: DailyTransaction[],
  ids: Iterable<string>,
  month: string,
  source: OutlayRefundSource,
): DailyTransaction[] {
  if (!MONTH_KEY.test(month)) return txs;
  const want = new Set(ids);
  let changed = false;
  const next = txs.map((tx) => {
    if (!want.has(tx.id) || !isOpenOutlay(tx)) return tx;
    changed = true;
    return { ...tx, outlayRefund: { month, source } };
  });
  return changed ? next : txs;
}

/**
 * The row with a new kind and segment, as an edit sets them (resolveSegment).
 * The refunded mark stays only while the row is still an outlay of money out;
 * a row set back to ordinary spending, or turned into income, loses it.
 */
export function withSegment(
  tx: DailyTransaction,
  kind: 'income' | 'expense',
  requested: TransactionSegment | undefined,
): DailyTransaction {
  const segment = resolveSegment(tx, kind, requested);
  const { segment: _s, outlayRefund, ...rest } = tx;
  const keepRefund = outlayRefund && segment === 'outlay' && kind !== 'income';
  return { ...rest, kind, ...(segment ? { segment } : {}), ...(keepRefund ? { outlayRefund } : {}) };
}

/** Undo: the rows among `ids` lose their refunded mark and are open again. */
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

/** Refunded outlays (money out), newest refund first, limited to the given months. */
export function refundedOutlays(txs: DailyTransaction[], months: string[]): DailyTransaction[] {
  const keep = new Set(months);
  return txs
    .filter((tx) => isOutlay(tx) && isSpend(tx) && tx.outlayRefund && keep.has(tx.outlayRefund.month))
    .sort((a, b) => (b.outlayRefund!.month.localeCompare(a.outlayRefund!.month)) || b.date.localeCompare(a.date));
}

/** Kroner of outlays refunded per refund month ('YYYY-MM' -> kr). */
export function refundedOutlaysByMonth(txs: DailyTransaction[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tx of txs) {
    if (!isOutlay(tx) || !isSpend(tx) || !isOutlayRefund(tx.outlayRefund)) continue;
    const m = tx.outlayRefund.month;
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
 * The month-income overrides with each payslip-derived month reduced by the
 * outlays refunded in that month, never below 0. Months whose income the user
 * typed (it differs from the payslip net) or that have no override are left as
 * they are. Returns the same object when nothing changes.
 */
export function outlayAdjustedIncomes(
  monthlyIncomes: Record<string, number>,
  payslips: Record<string, MonthlyPayslip>,
  txs: DailyTransaction[],
): Record<string, number> {
  const refunded = refundedOutlaysByMonth(txs);
  let out: Record<string, number> | null = null;
  for (const [month, kr] of Object.entries(refunded)) {
    if (!(kr > 0) || !isPayslipIncome(monthlyIncomes, payslips, month)) continue;
    out ??= { ...monthlyIncomes };
    out[month] = Math.max(0, monthlyIncomes[month] - kr);
  }
  return out ?? monthlyIncomes;
}
