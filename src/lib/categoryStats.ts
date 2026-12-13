// Category aggregations over daily transactions — the shared math behind the
// category dashboard (spend + month-over-month), the multi-month trend chart,
// and per-category budgets. Pure and unit-tested; expenses only — see `isSpend`
// in spend.ts for what counts (income is excluded by kind AND by category).
import type { DailyTransaction } from '../context/FinanceContext';
import { CATEGORY_KEYS, type CategoryKey } from './categories';
import { isSpend } from './spend';

export interface CategorySpend {
  category: string;   // canonical key or legacy free-text label
  amount: number;
}

const isExpense = isSpend;
const monthOf = (t: DailyTransaction) => t.date.slice(0, 7); // 'yyyy-MM'
/** In `monthKey`, and on or before day `throughDay` of it when one is given. */
const inMonth = (t: DailyTransaction, monthKey: string, throughDay?: number) =>
  monthOf(t) === monthKey && (throughDay === undefined || Number(t.date.slice(8, 10)) <= throughDay);

/**
 * The day to cut earlier months at, so a month still in progress is compared
 * with the same days of the months before it: today's day of the month when
 * `monthKey` is today's month, else undefined (a whole month). `today` is
 * 'yyyy-MM-dd'.
 */
export function comparableThroughDay(monthKey: string, today: string): number | undefined {
  return today.slice(0, 7) === monthKey ? Number(today.slice(8, 10)) : undefined;
}

/** Total expense per category label for one month (up to `throughDay` when
 *  given), biggest first. */
export function spendByCategory(txs: DailyTransaction[], monthKey: string, throughDay?: number): CategorySpend[] {
  const map = new Map<string, number>();
  for (const t of txs) {
    if (!isExpense(t) || !inMonth(t, monthKey, throughDay)) continue;
    const key = t.category || 'other';
    map.set(key, (map.get(key) ?? 0) + t.amount);
  }
  return [...map.entries()]
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount);
}

/** Total expense in one month (all categories), up to `throughDay` when given. */
export function totalSpend(txs: DailyTransaction[], monthKey: string, throughDay?: number): number {
  return txs.reduce((sum, t) => (isExpense(t) && inMonth(t, monthKey, throughDay) ? sum + t.amount : sum), 0);
}

export interface CategoryMoM {
  category: string;
  current: number;
  /** The previous month's spend, up to `throughDay` when one was given. */
  previous: number;
  /** Signed % change vs the previous month. null when there's no prior spend. */
  pct: number | null;
}

/**
 * Per-category current vs previous month totals + % change. `throughDay` (see
 * `comparableThroughDay`) cuts the previous month at that day, so a month in
 * progress is not compared with a whole month. The current month is always
 * whole.
 */
export function categoryMoM(
  txs: DailyTransaction[],
  monthKey: string,
  prevMonthKey: string,
  throughDay?: number,
): CategoryMoM[] {
  const cur = new Map(spendByCategory(txs, monthKey).map((r) => [r.category, r.amount]));
  const prev = new Map(spendByCategory(txs, prevMonthKey, throughDay).map((r) => [r.category, r.amount]));
  const categories = new Set([...cur.keys(), ...prev.keys()]);
  return [...categories]
    .map((category) => {
      const current = cur.get(category) ?? 0;
      const previous = prev.get(category) ?? 0;
      // No prior spend → % is undefined (avoid divide-by-zero / Infinity).
      const pct = previous > 0 ? ((current - previous) / previous) * 100 : null;
      return { category, current, previous, pct };
    })
    .sort((a, b) => b.current - a.current);
}

export interface MonthCategoryRow {
  month: string; // 'yyyy-MM'
  total: number;
  /** One numeric field per canonical category key present across the range. */
  [category: string]: number | string;
}

/**
 * Expense totals per canonical category across an ordered list of months, shaped
 * for a stacked chart. Legacy/custom free-text categories are folded into
 * 'other' so the series keys stay within the canonical set.
 */
export function monthlyCategoryTotals(txs: DailyTransaction[], months: string[]): MonthCategoryRow[] {
  const canonical = new Set<string>(CATEGORY_KEYS);
  const byMonth = new Map<string, Map<string, number>>(months.map((m) => [m, new Map()]));
  for (const t of txs) {
    if (!isExpense(t)) continue;
    const m = monthOf(t);
    const bucket = byMonth.get(m);
    if (!bucket) continue; // outside the requested range
    const key = canonical.has(t.category ?? '') ? (t.category as string) : 'other';
    bucket.set(key, (bucket.get(key) ?? 0) + t.amount);
  }
  return months.map((month) => {
    const bucket = byMonth.get(month)!;
    const row: MonthCategoryRow = { month, total: 0 };
    for (const key of CATEGORY_KEYS) {
      const v = bucket.get(key) ?? 0;
      if (v > 0) row[key] = v;
      row.total += v;
    }
    return row;
  });
}

export interface BudgetProgress {
  category: CategoryKey;
  budget: number;
  spent: number;
  /** spent / budget as a %, capped for the bar at 100 but reported raw here. */
  pct: number;
  over: boolean;
}

/** Actual-vs-budget for each category that has a budget set (>0). */
export function budgetProgress(
  txs: DailyTransaction[],
  monthKey: string,
  budgets: Partial<Record<CategoryKey, number>>,
): BudgetProgress[] {
  const spent = new Map(spendByCategory(txs, monthKey).map((r) => [r.category, r.amount]));
  return CATEGORY_KEYS
    .filter((key) => (budgets[key] ?? 0) > 0)
    .map((category) => {
      const budget = budgets[category]!;
      const s = spent.get(category) ?? 0;
      return { category, budget, spent: s, pct: (s / budget) * 100, over: s > budget };
    });
}
