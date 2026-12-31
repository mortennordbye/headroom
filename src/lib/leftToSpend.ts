// How much of the month's can-spend figure is left, and what that is per day.
// The Dashboard, the Budget page and the MCP get_budget tool all read it here,
// so the figure is the same everywhere.

export interface LeftToSpend {
  /**
   * `plan`: a future month, or no spending is recorded at all, so the plan runs
   * over all the month's days. `now`: the month in progress.
   * `past`: the month is over.
   */
  kind: 'plan' | 'now' | 'past';
  /** The month's can-spend figure (kr). */
  plan: number;
  spent: number;
  /** plan − spent; negative when more was spent than planned. */
  left: number;
  /** Days left in the month, today included; 0 for a month that is over. */
  daysLeft: number;
  /** What is left, 0 when overspent, split over the days left; null when the month is over. */
  perDay: number | null;
}

export function leftToSpend({ plan, spent, monthKey, nowKey, todayDay, tracked = true }: {
  plan: number;
  spent: number;
  /** The month in view, 'YYYY-MM'. */
  monthKey: string;
  nowKey: string;
  /** Today's day of the month. */
  todayDay: number;
  /** False when the user records no spending: the month in progress is then the plan for all its days. */
  tracked?: boolean;
}): LeftToSpend {
  const [y, m] = monthKey.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  // A figure that cannot be computed counts as 0, so NaN never reaches the screen.
  const p = Number.isFinite(plan) ? Math.round(plan) : 0;
  const s = Number.isFinite(spent) ? Math.round(spent) : 0;
  const kind = monthKey < nowKey ? 'past' : monthKey > nowKey || !tracked ? 'plan' : 'now';
  const daysLeft = kind === 'past' ? 0 : kind === 'plan' ? daysInMonth : daysInMonth - todayDay + 1;
  const left = p - s;
  return { kind, plan: p, spent: s, left, daysLeft, perDay: daysLeft > 0 ? Math.round(Math.max(0, left) / daysLeft) : null };
}
