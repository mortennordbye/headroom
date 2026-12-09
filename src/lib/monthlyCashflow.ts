// The 12-month "money in vs money out" series behind CashflowChart and
// SavingsRateChart. Pure + unit-tested. Income for a month is its manual
// override when set, else an estimate: the flat fallback (the current effective
// income), optionally reshaped by the Norwegian June/December salary swings when
// a `seasonal` config is supplied (see feriepenger.ts). Fixed expenses are
// either one list/total for every month or resolved per month, so a past month
// can be measured against the fixed expenses it recorded.
import type { DailyTransaction, FixedExpense } from '../context/FinanceContext';
import { feriepengerMonthlyNet, type FeriepengerConfig } from './feriepenger';
import { envelopeKeyForTx, reconcile, type Reconciliation } from './envelopes';
import { isSpend } from './spend';
import { savingsContributionTotal } from './savingsRate';
import { matchSavingsToTransactions, type CashflowSavings, type MonthSavings, type SavingMatch } from './savingsMatch';

// Re-exported so existing importers keep working; the definition lives in
// spend.ts so envelopes.ts can use it too (this module imports envelopes).
export { isSpend } from './spend';

export interface MonthlyCashflowRow {
  month: string; // 'yyyy-MM'
  income: number;
  variable: number; // logged expense transactions in the month, less rows matched to a saving
  expenses: number; // fixedExpenses + variable (spending; never the savings below)
  /**
   * What the month moved into savings, when the caller passes `savings`; else
   * 0. Kept out of `expenses`: a saving is still the user's money, not spending.
   * A saving matched to its imported outgoing row counts that row's amount once,
   * here, and the row leaves `variable` and `expenses` (see savingsMatch.ts).
   */
  saved: number;
  net: number; // income - expenses - saved: what is left after spending and saving
  /**
   * Savings rate as a percent of income, (income - expenses) / income. With
   * `savings`, savings sit outside `expenses` and count as retained; without
   * it, whatever savings the caller put in `totalFixedExpenses` count as spent.
   * 0 when income ≤ 0.
   */
  rate: number;
  /**
   * Whether the month has any logged spend at all. A month from before the
   * user connected a bank (or started logging) has `variable === 0`, which
   * makes `rate` collapse to "income minus fixed expenses" and read as a great
   * savings month when it is really just an empty one. Callers should skip or
   * visually break these rather than plot them next to measured months.
   */
  measured: boolean;
}

/** Share of income not spent, in percent to one decimal; 0 when income ≤ 0. */
export function cashflowRate(income: number, expenses: number): number {
  return income > 0 ? Math.round(((income - expenses) / income) * 1000) / 10 : 0;
}

/** The month's savings matched to their imported outgoing rows. A row a
 *  fixed-expense envelope already owns can't also be a saving. */
function legMatches(
  month: string,
  txs: DailyTransaction[],
  { savings, matchable }: MonthSavings,
  rec: Reconciliation | null,
  netted: DailyTransaction[] | undefined,
): SavingMatch[] {
  if (!matchable) return [];
  return matchSavingsToTransactions(savings, txs, month, {
    netted,
    isClaimed: rec ? (tx) => envelopeKeyForTx(tx, rec) !== undefined : undefined,
  });
}

/**
 * Ids of the rows `monthlyCashflow` counts as a saving, not as spending, over
 * `months` with the same inputs: a savings transfer's matched outgoing row, and
 * a row drawn by the envelope of one of the plan's loan paydowns (that envelope
 * is reported as `saved`). A caller that lists spending row by row (the year
 * review's top categories) leaves these out, so they are not shown as spending
 * there either.
 */
export function savingsLegIds(
  months: string[],
  txs: DailyTransaction[],
  fixedExpenses: FixedExpense[] | ((month: string) => FixedExpense[]) | undefined,
  savings: CashflowSavings | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (!savings) return ids;
  for (const month of months) {
    const fixedRows = typeof fixedExpenses === 'function' ? fixedExpenses(month) : fixedExpenses;
    const rec = fixedRows?.length ? reconcile(fixedRows, txs, month) : null;
    const monthSavings = savings.forMonth(month);
    for (const m of legMatches(month, txs, monthSavings, rec, savings.netted)) {
      if (!m.netted) ids.add(m.txId);
    }
    // An envelope whose every fixed expense is a plan paydown is saving.
    const paydownIds = new Set(monthSavings.paydownIds ?? []);
    if (!rec || paydownIds.size === 0) continue;
    const paydownKeys = new Set(rec.envelopes
      .filter((env) => env.expenseIds.length > 0 && env.expenseIds.every((id) => paydownIds.has(id)))
      .map((env) => env.key));
    for (const tx of txs) {
      if (!tx.date.startsWith(month)) continue;
      const key = envelopeKeyForTx(tx, rec);
      if (key !== undefined && paydownKeys.has(key)) ids.add(tx.id);
    }
  }
  return ids;
}

export function monthlyCashflow(
  months: string[],
  txs: DailyTransaction[],
  monthlyIncomes: Record<string, number>,
  // A month with no entry in `monthlyIncomes`: one flat figure, or each month's
  // own estimate (`estimatedMonthIncome`), used as is.
  fallbackIncome: number | ((month: string) => number),
  totalFixedExpenses: number | ((month: string) => number),
  // When set (Norwegian salary) with a flat fallback, un-overridden months are
  // shaped by the June feriepenger spike and December half-trekk.
  seasonal?: FeriepengerConfig | null,
  // The fixed-expense rows behind `totalFixedExpenses`. When supplied, a
  // budgeted line whose real payment was also imported is charged once instead
  // of twice — see the envelope reconciliation below. Must be the same list
  // `totalFixedExpenses` was summed from, or the two disagree. Pass functions
  // for both to resolve each month's own fixed expenses.
  fixedExpenses?: FixedExpense[] | ((month: string) => FixedExpense[]),
  // Each month's savings (`cashflowSavingsForMonth`). Must NOT also be inside
  // `totalFixedExpenses`, except the plan's loan paydowns (`paydown`), which are
  // fixed expenses and are moved out of that total here. They are reported as
  // `saved`, apart from spending, so
  // the cashflow classifies savings the same way as the savings rate. Each one is
  // matched against the month's spend rows so a one-legged savings transfer that
  // isn't marked as a transfer counts once, as saved, not also as spending.
  savings?: CashflowSavings,
): MonthlyCashflowRow[] {
  const spendByMonth = new Map<string, number>();
  const countByMonth = new Map<string, number>();
  for (const tx of txs) {
    if (!isSpend(tx)) continue;
    const key = tx.date.slice(0, 7);
    spendByMonth.set(key, (spendByMonth.get(key) ?? 0) + tx.amount);
    countByMonth.set(key, (countByMonth.get(key) ?? 0) + 1);
  }
  return months.map((month) => {
    const estimated = typeof fallbackIncome === 'function' ? fallbackIncome(month)
      : seasonal ? feriepengerMonthlyNet(month, fallbackIncome, seasonal) : fallbackIncome;
    const income = monthlyIncomes[month] ?? estimated;
    // Without the fixed-expense rows we can only add the two totals, which
    // double-charges any bill that is both budgeted and imported. With them,
    // an enveloped bill costs max(budgeted, actual) — the budget is reserved and
    // its own transactions draw it down — and only unenveloped spend adds on top.
    const fixedRows = typeof fixedExpenses === 'function' ? fixedExpenses(month) : fixedExpenses;
    const rec = fixedRows?.length ? reconcile(fixedRows, txs, month) : null;
    const { savings: monthSavings, matchable, paydown = 0 } = savings ? savings.forMonth(month) : { savings: [], matchable: false };
    // The plan's loan paydowns are saving: out of the fixed total, into `saved`.
    // Their rows stay in the reconciliation, so an imported payment is still
    // absorbed by its envelope rather than counted as spending.
    const fixedTotal = (typeof totalFixedExpenses === 'function' ? totalFixedExpenses(month) : totalFixedExpenses) - paydown;
    const matches = legMatches(month, txs, { savings: monthSavings, matchable }, rec, savings?.netted);
    const matchedIds = new Set(matches.map((m) => m.savingId));
    // A netted leg is not among `txs`, so only the other matches leave spending.
    const rowMatches = matches.filter((m) => !m.netted);
    const matchedSpend = rowMatches.reduce((sum, m) => sum + m.amount, 0);
    const matchedNetted = matches.reduce((sum, m) => sum + (m.netted ? m.amount : 0), 0);
    // A matched row is the saving, not spending: it leaves `variable` too.
    const variable = (spendByMonth.get(month) ?? 0) - matchedSpend;
    let expenses = fixedTotal + variable;
    if (rec) {
      const unenveloped = Math.max(0, variable - rec.totals.actual);
      expenses = fixedTotal + unenveloped + rec.totals.overspent;
    }
    // A matched saving counts what its row actually moved; the rest, as planned.
    const saved = savingsContributionTotal(monthSavings.filter((s) => !matchedIds.has(s.id))) + matchedSpend + matchedNetted + paydown;
    return {
      month, income, variable, expenses, saved, net: income - expenses - saved, rate: cashflowRate(income, expenses),
      // A month whose only rows are matched savings legs logged no spending.
      // (One row split over several savings is still one row.)
      measured: (countByMonth.get(month) ?? 0) - new Set(rowMatches.map((m) => m.txId)).size > 0,
    };
  });
}
