// How much of the month's can-spend figure is left, and what that is per day.
// The Dashboard, the Budget page and the MCP get_budget tool all read it here,
// so the figure is the same everywhere.
import type { DailyTransaction } from '../context/FinanceContext';
import { addMonthsKey } from './date';
import { isSpend } from './spend';

export interface LeftToSpend {
  /**
   * `plan`: a future month, or no purchase is recorded this month or the month
   * before, so the plan runs over all the month's days. `now`: the month in
   * progress. `past`: the month is over.
   */
  kind: 'plan' | 'now' | 'past';
  /** False when no purchase is recorded in the month (in progress: nor in the month before). */
  recorded: boolean;
  /** The month's can-spend figure (kr). */
  plan: number;
  /**
   * What the month started with: the plan, or below zero by `shortfall` when fixed
   * costs and saving take more than the income. A month with no purchase to count
   * from shows only its plan, so there it is the plan.
   */
  start: number;
  spent: number;
  /** start − spent; negative when more was spent than there was. */
  left: number;
  /** Days left in the month, today included; all its days for `plan`, 0 for a month that is over. */
  daysLeft: number;
  /** What is left, 0 when overspent, split over the days left; null when the month is over. */
  perDay: number | null;
  /** How much fixed costs and saving are above the income (the plan is then 0), else 0. */
  shortfall: number;
}

export function leftToSpend({ plan, spent, income, reserved, purchases, monthKey, nowKey, todayDay }: {
  plan: number;
  spent: number;
  /** The month's income. */
  income: number;
  /** The month's fixed costs and savings transfers together. */
  reserved: number;
  /** The user's own payments, any month: without own transfers and outlays for the employer. */
  purchases: DailyTransaction[];
  /** The month in view, 'YYYY-MM'. */
  monthKey: string;
  nowKey: string;
  /** Today's day of the month. */
  todayDay: number;
}): LeftToSpend {
  const [y, m] = monthKey.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  // A figure that cannot be computed counts as 0, so NaN never reaches the screen.
  const whole = (n: number) => (Number.isFinite(n) ? Math.round(n) : 0);
  const p = whole(plan);
  const s = whole(spent);
  // Early in a month there may be no purchase yet: then the month before shows that the user records them.
  const months = monthKey < nowKey ? [monthKey] : [monthKey, addMonthsKey(monthKey, -1)];
  const recorded = purchases.some(tx => isSpend(tx) && months.includes(tx.date.slice(0, 7)));
  const kind = monthKey < nowKey ? 'past' : monthKey > nowKey || !recorded ? 'plan' : 'now';
  const daysLeft = kind === 'past' ? 0 : kind === 'plan' ? daysInMonth : daysInMonth - todayDay + 1;
  const shortfall = Math.max(0, whole(reserved - income));
  const planOnly = s === 0 && (kind === 'plan' || !recorded);
  const start = planOnly ? p : p - shortfall;
  const left = start - s;
  return {
    kind, recorded, plan: p, start, spent: s, left, daysLeft,
    perDay: daysLeft > 0 ? Math.round(Math.max(0, left) / daysLeft) : null,
    shortfall,
  };
}
