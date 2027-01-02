export interface BudgetBar {
  /** Widths in percent, in the order they are drawn; together never above 100. */
  fixed: number;
  saving: number;
  spent: number;
  available: number;
  /** The last part of the three used slices that is above the plan: where it starts and how wide it is. */
  over: { start: number; width: number } | null;
}

/**
 * The slices of the budget bar. The bar is as long as the income, or as what is
 * used when that is more, so an overspent month shows its whole length.
 */
export function budgetBar({ income, fixed, saving, spent, left }: {
  income: number;
  fixed: number;
  saving: number;
  spent: number;
  /** What is left to spend; negative when the month is overspent. */
  left: number;
}): BudgetBar {
  const amount = (n: number) => (Number.isFinite(n) ? Math.max(0, n) : 0);
  const used = amount(fixed) + amount(saving) + amount(spent);
  const total = Math.max(amount(income), used);
  const pct = (n: number) => (total > 0 ? (n / total) * 100 : 0);
  const overAmount = Math.min(used, amount(-left));
  return {
    fixed: pct(amount(fixed)),
    saving: pct(amount(saving)),
    spent: pct(amount(spent)),
    available: overAmount > 0 ? 0 : pct(total - used),
    over: overAmount > 0 ? { start: pct(used - overAmount), width: pct(overAmount) } : null,
  };
}
