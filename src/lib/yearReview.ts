// Assembles a consolidated annual view (income, tax paid, savings rate, top
// spending categories, net-worth change) for one calendar year by composing the
// existing pure aggregators — no new financial formulas of its own. Pure and
// unit-tested; the page (`YearReviewPage`) only renders what this returns.
//
// Spending, saving, net and the savings rate mean what they mean in the cashflow
// chart (`monthlyCashflow`): saving (savings transfers and the plan's loan
// paydowns) is kept apart from spending, net is what is left after both, and
// the savings rate is the share of income not spent, (income - spending) /
// income (`cashflowRate`): what actually happened, the same rate as the cashflow
// chart and get_budget view summary's `cashflowLast12`. The Budget page's
// savings-rate banner is plan-based (`planSavingsRateSeries`), so it can differ.
import type { BalanceSnapshot, DailyTransaction, FixedExpense } from '../context/FinanceContext';
import { monthlyCashflow, cashflowRate, isSpend, savingsLegIds, type MonthlyCashflowRow } from './monthlyCashflow';
import type { CashflowSavings } from './savingsMatch';
import type { HistoryGaps } from './historyGaps';
import { netWorthFromSnapshot } from './netWorth';
import { monthsBetween, yearOf } from './date';

const finite = (n: number | undefined): number => (Number.isFinite(n) ? (n as number) : 0);

export interface YearCategorySpend {
  category: string; // canonical key or legacy free-text label
  amount: number;
}

export interface YearReview {
  year: number;
  /** Calendar months of the year, capped at the current month (no future). */
  months: string[];
  totalIncome: number;
  totalVariable: number;
  totalSpending: number; // fixed + variable across the months, saving not included
  /** Savings transfers and plan loan paydowns across the months (`saved`). */
  totalSaved: number;
  totalNet: number; // income - spending - saved: what is left after both
  /**
   * Percent of income not spent, (income - spending) / income, over the months
   * with imported transactions (`measured`) only: a month without them has no
   * day-to-day spending, so it would read as saved. null when no month has them.
   */
  savingsRate: number | null;
  /** How many months `savingsRate` covers. */
  rateMonths: number;
  taxPaid: number; // summed from imported payslips
  taxMonths: number; // how many of the months had a payslip (coverage)
  netWorthStart: number | null;
  /** The month `netWorthStart` was recorded: the first of the year with a value. */
  netWorthStartMonth: string | null;
  netWorthEnd: number | null;
  netWorthChange: number | null;
  /** Recorded months left out of the change: their net worth lacks debt or an own share. */
  netWorthLeftOut: string[];
  /** The change starts or ends in an estimate the user filled in, not a recorded figure. */
  netWorthEstimated: boolean;
  topCategories: YearCategorySpend[]; // biggest first, transfers and matched savings legs excluded
  monthly: MonthlyCashflowRow[]; // per-month rows for a small chart
}

export interface YearReviewInput {
  transactions: DailyTransaction[];
  /** Per-month net income (real overrides merged with derived salary). */
  incomeByMonth: Record<string, number>;
  totalFixedExpenses: number | ((month: string) => number);
  /**
   * The fixed-expense rows `totalFixedExpenses` was summed from. When supplied, a
   * budgeted bill whose payment was also imported is charged once, not twice.
   * Pass functions for both to resolve each month's own fixed expenses.
   */
  fixedExpenses?: FixedExpense[] | ((month: string) => FixedExpense[]);
  /**
   * Each month's savings, kept out of `totalFixedExpenses`. They are reported
   * as `saved`, apart from spending. Matching them against the imported rows
   * stops a one-legged savings transfer from also counting as spending.
   */
  savings?: CashflowSavings;
  payslips: Record<string, { tax?: number }>;
  snapshots: Record<string, BalanceSnapshot>;
  netWorthHistory: Record<string, number>;
  /** Months whose net worth lacks debt or an own share: left out of the change. */
  historyGaps?: HistoryGaps;
  /** Whether a month's net worth rests on an estimate the user filled in. */
  isFilled?: (month: string) => boolean;
  currentNetWorth: number;
  /** 'yyyy-MM' of the current month — caps the year and anchors the end value. */
  nowMonthKey: string;
  /** Max categories to return (default 6). */
  topN?: number;
}

/** Net worth at a month from a snapshot, else the recorded history scalar, else null. */
function recordedNetWorth(
  monthKey: string,
  snapshots: Record<string, BalanceSnapshot>,
  history: Record<string, number>,
): number | null {
  const snap = snapshots[monthKey];
  if (snap) return netWorthFromSnapshot(snap);
  const h = history[monthKey];
  return Number.isFinite(h) ? h : null;
}

export function yearReview(year: number, input: YearReviewInput): YearReview {
  const {
    transactions, incomeByMonth, totalFixedExpenses, fixedExpenses, savings, payslips,
    snapshots, netWorthHistory, historyGaps = {}, isFilled = () => false, currentNetWorth, nowMonthKey, topN = 6,
  } = input;

  const months = monthsBetween(`${year}-01`, `${year}-12`).filter((m) => m <= nowMonthKey);
  // The cashflow chart's rows as they are: saving stays apart from spending.
  const monthly = monthlyCashflow(months, transactions, incomeByMonth, 0, totalFixedExpenses, fixedExpenses, savings);

  const totalIncome = monthly.reduce((s, r) => s + finite(r.income), 0);
  const totalVariable = monthly.reduce((s, r) => s + finite(r.variable), 0);
  const totalSpending = monthly.reduce((s, r) => s + finite(r.expenses), 0);
  const totalSaved = monthly.reduce((s, r) => s + finite(r.saved), 0);
  const totalNet = totalIncome - totalSpending - totalSaved;
  const measured = monthly.filter((r) => r.measured);
  const rateMonths = measured.length;
  const savingsRate = rateMonths > 0
    ? cashflowRate(
      measured.reduce((s, r) => s + finite(r.income), 0),
      measured.reduce((s, r) => s + finite(r.expenses), 0),
    )
    : null;

  let taxPaid = 0;
  let taxMonths = 0;
  for (const m of months) {
    const tax = payslips[m]?.tax;
    if (Number.isFinite(tax)) {
      taxPaid += tax as number;
      taxMonths += 1;
    }
  }

  // Net-worth change: first recorded value in the year vs the last. The end
  // anchors to the live current net worth when the year runs to this month.
  const netWorthAt = (m: string) => (historyGaps[m] ? null : recordedNetWorth(m, snapshots, netWorthHistory));
  let netWorthStart: number | null = null;
  let netWorthStartMonth: string | null = null;
  for (const m of months) {
    const v = netWorthAt(m);
    if (v != null) { netWorthStart = v; netWorthStartMonth = m; break; }
  }
  let netWorthEnd: number | null = null;
  let netWorthEndMonth: string | null = null;
  const lastMonth = months[months.length - 1];
  if (lastMonth === nowMonthKey) {
    netWorthEnd = currentNetWorth;
    netWorthEndMonth = nowMonthKey;
  } else {
    for (let i = months.length - 1; i >= 0; i--) {
      const v = netWorthAt(months[i]);
      if (v != null) { netWorthEnd = v; netWorthEndMonth = months[i]; break; }
    }
  }
  // One month alone has nothing to be compared with.
  const netWorthChange =
    netWorthStart != null && netWorthEnd != null && netWorthStartMonth !== netWorthEndMonth ? netWorthEnd - netWorthStart : null;

  // Top spending categories across the whole year. Transfers are internal moves
  // and a row matched to a saving is that saving, so neither is spending.
  const savingLegs = savingsLegIds(months, transactions, fixedExpenses, savings);
  const catMap = new Map<string, number>();
  for (const tx of transactions) {
    if (!isSpend(tx) || yearOf(tx.date) !== year || savingLegs.has(tx.id)) continue;
    const key = tx.category || 'other';
    if (key === 'transfers') continue;
    catMap.set(key, (catMap.get(key) ?? 0) + finite(tx.amount));
  }
  const topCategories = [...catMap.entries()]
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, topN);

  return {
    year, months,
    totalIncome, totalVariable, totalSpending, totalSaved, totalNet, savingsRate, rateMonths,
    taxPaid, taxMonths,
    netWorthStart, netWorthStartMonth, netWorthEnd, netWorthChange,
    netWorthLeftOut: months.filter((m) => historyGaps[m]),
    netWorthEstimated: netWorthChange != null && [netWorthStartMonth, netWorthEndMonth].some((m) => m !== null && m !== nowMonthKey && isFilled(m)),
    topCategories, monthly,
  };
}

/**
 * One month's net income for the review: the budget's income for the month
 * (typed, or a payslip PDF's net), else the net of a payslip with no budget
 * income (an import from Skatteetaten), else the salary model's estimate.
 */
export function reviewMonthIncome(budgetIncome: number | undefined, payslipNet: number | undefined, estimate: () => number): number {
  if (budgetIncome != null) return budgetIncome;
  if (payslipNet != null && Number.isFinite(payslipNet)) return payslipNet;
  return estimate();
}

/**
 * Distinct years that have any data (transactions, payslips, snapshots, history)
 * plus the current year, newest first — the options for the report's year picker.
 */
export function availableReportYears(
  input: Pick<YearReviewInput, 'transactions' | 'payslips' | 'snapshots' | 'netWorthHistory' | 'nowMonthKey'>,
): number[] {
  const years = new Set<number>();
  years.add(yearOf(input.nowMonthKey));
  for (const tx of input.transactions) years.add(yearOf(tx.date));
  for (const k of Object.keys(input.payslips)) years.add(yearOf(k));
  for (const k of Object.keys(input.snapshots)) years.add(yearOf(k));
  for (const k of Object.keys(input.netWorthHistory)) years.add(yearOf(k));
  return [...years].filter((y) => Number.isFinite(y)).sort((a, b) => b - a);
}
