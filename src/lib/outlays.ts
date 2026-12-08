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

export interface OutlayRefund {
  /** 'YYYY-MM': the month the refund counts in. */
  month: string;
  source: OutlayRefundSource;
  /** The payslip claim number ('395-2026') the refund belongs to, when known. */
  ref?: string;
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
  return typeof r.month === 'string' && MONTH_KEY.test(r.month) && (r.source === 'manual' || r.source === 'payslip')
    && (r.ref === undefined || (typeof r.ref === 'string' && r.ref.length > 0));
}

const amountOf = (tx: DailyTransaction) => (Number.isFinite(tx.amount) && tx.amount > 0 ? tx.amount : 0);

/** An outlay (money out) that is not marked refunded yet. A refund row (income) is never open. */
export function isOpenOutlay(tx: DailyTransaction): boolean {
  return isOutlay(tx) && isSpend(tx) && !isOutlayRefund(tx.outlayRefund);
}

/** An outlay (money out) with a valid refunded mark. */
function isRefundedOutlay(tx: DailyTransaction): tx is DailyTransaction & { outlayRefund: OutlayRefund } {
  return isOutlay(tx) && isSpend(tx) && isOutlayRefund(tx.outlayRefund);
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

/** Undo of a back-apply: the open outlays among `ids` become ordinary rows again (no opt-out). */
export function clearOutlaySegment(txs: DailyTransaction[], ids: Iterable<string>): DailyTransaction[] {
  const want = new Set(ids);
  let changed = false;
  const next = txs.map((tx) => {
    if (!want.has(tx.id) || !isOpenOutlay(tx)) return tx;
    changed = true;
    const { segment: _s, ...rest } = tx;
    return rest;
  });
  return changed ? next : txs;
}

/**
 * Mark the open outlays among `ids` as refunded in `month`, with the payslip
 * claim number when one is given. Rows that are not open outlays are left as
 * they are. Returns the same array when nothing changes or the month is not a
 * 'YYYY-MM' key.
 */
export function markOutlaysRefunded(
  txs: DailyTransaction[],
  ids: Iterable<string>,
  month: string,
  source: OutlayRefundSource,
  ref?: string,
): DailyTransaction[] {
  if (!MONTH_KEY.test(month)) return txs;
  const want = new Set(ids);
  let changed = false;
  const next = txs.map((tx) => {
    if (!want.has(tx.id) || !isOpenOutlay(tx)) return tx;
    changed = true;
    return { ...tx, outlayRefund: { month, source, ...(ref ? { ref } : {}) } };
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
    .filter((tx) => isRefundedOutlay(tx) && keep.has(tx.outlayRefund.month))
    .sort((a, b) => (b.outlayRefund!.month.localeCompare(a.outlayRefund!.month)) || b.date.localeCompare(a.date));
}

/** Kroner of outlays refunded per refund month ('YYYY-MM' -> kr). */
export function refundedOutlaysByMonth(txs: DailyTransaction[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tx of txs) {
    if (!isRefundedOutlay(tx)) continue;
    const m = tx.outlayRefund.month;
    out[m] = (out[m] ?? 0) + amountOf(tx);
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

const ore = (kr: number) => Math.round(kr * 100);

/**
 * The open outlays each payslip reimbursement line pays back. Only open
 * outlays dated on or before `payDate` ('YYYY-MM-DD') count, and each row is
 * used once. First every line takes an outlay of the same amount (to the øre),
 * oldest first. A line still without one then takes the smallest set of the
 * rows left whose amounts add up to it exactly: rows of one merchant first,
 * then the oldest. With more than MAX_COMBO_CANDIDATES rows that could fit,
 * the line is left unmatched. Lines with no match come back in `unmatched`.
 */
export function matchPayslipRefunds(
  txs: DailyTransaction[],
  lines: PayslipReimbursement[],
  payDate: string,
): PayslipRefundResult {
  const pool = openOutlays(txs).filter((tx) => typeof tx.date === 'string' && tx.date.slice(0, 10) <= payDate && amountOf(tx) > 0);
  const used = new Set<string>();
  const ids: (string[] | null)[] = lines.map(() => null);
  const valid = (line: PayslipReimbursement) => Number.isFinite(line.amount) && line.amount > 0;

  lines.forEach((line, i) => {
    if (!valid(line)) return;
    const hit = pool.find((tx) => !used.has(tx.id) && ore(amountOf(tx)) === ore(line.amount));
    if (!hit) return;
    used.add(hit.id);
    ids[i] = [hit.id];
  });

  lines.forEach((line, i) => {
    if (ids[i] || !valid(line)) return;
    const target = ore(line.amount);
    const fits = pool.filter((tx) => !used.has(tx.id) && ore(amountOf(tx)) < target);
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
 * A payslip for `month` applied to the ledger: the outlays an earlier import of
 * that month marked refunded are opened again (a re-import starts over), then
 * the lines without a hand link (`linkPayslipLine`) are matched
 * (`matchPayslipRefunds`) and the matched rows marked refunded in `month` with
 * source 'payslip' and the line's claim number. A hand-linked line is in
 * neither `matched` nor `unmatched`. `reopened` lists the earlier matches that
 * are open again afterwards (not matched this time). With no lines it only
 * reopens. Returns the same array when nothing changes.
 */
export function applyPayslipRefunds(
  txs: DailyTransaction[],
  lines: PayslipReimbursement[],
  month: string,
  payDate: string,
): { txs: DailyTransaction[]; result: PayslipRefundResult; reopened: string[] } {
  const earlier = txs
    .filter((tx) => isRefundedOutlay(tx) && tx.outlayRefund.month === month && tx.outlayRefund.source === 'payslip')
    .map((tx) => tx.id);
  const cleared = clearOutlayRefund(txs, earlier);
  const handLinked = new Set(txs.flatMap((tx) => (
    isRefundedOutlay(tx) && tx.outlayRefund.month === month && tx.outlayRefund.source === 'manual' && tx.outlayRefund.ref
      ? [tx.outlayRefund.ref] : [])));
  const result = matchPayslipRefunds(cleared, lines.filter((l) => !handLinked.has(l.ref)), payDate);
  const marked = result.matched.reduce((acc, m) => markOutlaysRefunded(acc, m.ids, month, 'payslip', m.ref), cleared);
  const again = new Set(result.matched.flatMap((m) => m.ids));
  const reopened = earlier.filter((id) => !again.has(id));
  const same = marked.length === txs.length && marked.every((tx, i) => {
    const before = txs[i].outlayRefund;
    return tx.id === txs[i].id && tx.outlayRefund?.month === before?.month
      && tx.outlayRefund?.source === before?.source && tx.outlayRefund?.ref === before?.ref;
  });
  return { txs: same ? txs : marked, result, reopened };
}

/**
 * Link a payslip line to the rows the user picked: each row among `ids` that
 * is money out and not an own-account transfer becomes an outlay (as the row
 * editor sets it, `withSegment`) refunded in `month` with source 'manual' and
 * the claim number `ref`. Rows linked to `ref` in `month` before and not among
 * `ids` lose the refund mark (they stay outlays, open). Returns the same array
 * when nothing changes or the month is not a 'YYYY-MM' key.
 */
export function linkPayslipLine(
  txs: DailyTransaction[],
  ids: Iterable<string>,
  month: string,
  ref: string,
): DailyTransaction[] {
  if (!MONTH_KEY.test(month) || !ref) return txs;
  const want = new Set(ids);
  let changed = false;
  const next = txs.map((tx) => {
    const linked = isRefundedOutlay(tx) && tx.outlayRefund.month === month && tx.outlayRefund.ref === ref;
    if (!want.has(tx.id)) {
      if (!linked) return tx;
      changed = true;
      const { outlayRefund: _drop, ...rest } = tx;
      return rest;
    }
    if (linked && tx.outlayRefund.source === 'manual') return tx;
    if (!isSpend(tx) || tx.segment === 'transfer' || (isRefundedOutlay(tx) && !linked)) return tx;
    changed = true;
    const row = isOutlay(tx) ? tx : withSegment(tx, 'expense', 'outlay');
    return { ...row, outlayRefund: { month, source: 'manual' as const, ref } };
  });
  return changed ? next : txs;
}

/**
 * The payslip lines of `month` no row is linked to. A line is linked when a
 * refunded outlay of that month carries its claim number. Rows marked by an
 * import from before claim numbers were stored carry none; the lines they
 * still match (`matchPayslipRefunds`) count as linked too.
 */
export function unlinkedPayslipLines(
  txs: DailyTransaction[],
  lines: PayslipReimbursement[],
  month: string,
): PayslipReimbursement[] {
  const refunded = txs.filter((tx): tx is DailyTransaction & { outlayRefund: OutlayRefund } =>
    isRefundedOutlay(tx) && tx.outlayRefund.month === month);
  const linked = new Set(refunded.flatMap((tx) => (tx.outlayRefund.ref ? [tx.outlayRefund.ref] : [])));
  const rest = lines.filter((l) => l && Number.isFinite(l.amount) && l.amount > 0 && !linked.has(l.ref));
  const legacy = refunded.filter((tx) => !tx.outlayRefund.ref && tx.outlayRefund.source === 'payslip');
  if (!legacy.length || !rest.length) return rest;
  const asOpen = legacy.map(({ outlayRefund: _r, ...row }) => row);
  return matchPayslipRefunds(asOpen, rest, '9999-12-31').unmatched;
}

/** How many months back from the pay date the link list reaches. */
export const LINK_CANDIDATE_MONTHS = 4;

/**
 * The rows a payslip line can be linked to, newest first: money out dated on
 * or before `until` ('YYYY-MM-DD') and in the LINK_CANDIDATE_MONTHS before it,
 * not an own-account transfer (`transferIds` or the 'transfer' segment), and
 * not refunded, except the rows already linked to `ref` in `month`.
 */
export function outlayLinkCandidates(
  txs: DailyTransaction[],
  opts: { month: string; ref: string; until: string; transferIds: ReadonlySet<string> },
): DailyTransaction[] {
  const since = `${addMonthsKey(opts.until.slice(0, 7), -LINK_CANDIDATE_MONTHS)}${opts.until.slice(7, 10)}`;
  return txs
    .filter((tx) => {
      if (typeof tx.date !== 'string' || !isSpend(tx) || amountOf(tx) <= 0) return false;
      const day = tx.date.slice(0, 10);
      if (day > opts.until || day < since) return false;
      if (tx.segment === 'transfer' || opts.transferIds.has(tx.id)) return false;
      if (!isRefundedOutlay(tx)) return true;
      return tx.outlayRefund.month === opts.month && tx.outlayRefund.ref === opts.ref;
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
  const amounts = rows.map((tx) => ore(amountOf(tx)));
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
