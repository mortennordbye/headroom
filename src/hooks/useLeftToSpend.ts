import { format } from 'date-fns';
import { useFinance } from '../context/FinanceContext';
import { currentMonthKey } from '../lib/date';
import { leftToSpend } from '../lib/leftToSpend';

/** The "left to spend" headline for the month in view: figure, label and the line under it. */
export function useLeftToSpend() {
  const { t, currentMonth, recommendedSpending, currentMonthSpending, dailyTransactions, formatCurrencyShort } = useFinance();
  const monthKey = format(currentMonth, 'yyyy-MM');
  const nowKey = currentMonthKey();
  // This month: does the user record purchases at all? A past month: were any recorded then?
  const tracked = dailyTransactions.some(tx => tx.kind !== 'income' && (monthKey >= nowKey || tx.date.startsWith(monthKey)));
  const l = leftToSpend({
    plan: recommendedSpending,
    spent: currentMonthSpending,
    monthKey,
    nowKey,
    todayDay: new Date().getDate(),
    tracked,
  });
  const c = t.leftToSpend;
  const over = l.left < 0;
  const perDay = (text: string) => text.replace('{perDay}', formatCurrencyShort(l.perDay ?? 0)).replace('{days}', String(l.daysLeft));
  // A future month can already hold a purchase dated ahead: then it is no longer the whole plan.
  const planOnly = l.kind === 'plan' && l.spent === 0;
  const notRecorded = l.kind === 'past' && !tracked;
  const parts = notRecorded ? [c.notRecorded] : over
    ? [c.overPlan.replace('{plan}', formatCurrencyShort(l.plan))]
    : planOnly
      ? [perDay(c.perDay)]
      : [
          c.ofPlan.replace('{plan}', formatCurrencyShort(l.plan)),
          ...(l.kind !== 'past' ? [l.daysLeft === 1 ? c.lastDay : perDay(c.perDay)] : []),
        ];
  return {
    ...l,
    over,
    label: planOnly ? t.canSpend : notRecorded ? c.titlePlanPast : l.kind === 'past' ? c.titlePast : c.title,
    value: formatCurrencyShort(l.left),
    sub: parts.join(' · '),
  };
}
