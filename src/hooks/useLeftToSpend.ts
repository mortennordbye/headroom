import { format } from 'date-fns';
import { useFinance } from '../context/FinanceContext';
import { leftToSpend } from '../lib/leftToSpend';

/** The "left to spend" headline for the month in view: figure, label and the line under it. */
export function useLeftToSpend() {
  const {
    t, currentMonth, today, recommendedSpending, currentMonthSpending, effectiveIncome, totalFixedExpenses,
    nonTransferTransactions, formatCurrencyShort,
  } = useFinance();
  const l = leftToSpend({
    plan: recommendedSpending,
    spent: currentMonthSpending,
    income: effectiveIncome,
    reserved: totalFixedExpenses,
    purchases: nonTransferTransactions,
    monthKey: format(currentMonth, 'yyyy-MM'),
    nowKey: today.slice(0, 7),
    todayDay: Number(today.slice(8)),
  });
  const c = t.leftToSpend;
  const over = l.left < 0;
  // A future month can already hold a purchase dated ahead: then it is no longer the whole plan.
  const planOnly = l.kind === 'plan' && l.spent === 0;
  const notRecorded = l.kind === 'past' && !l.recorded;
  const perDay = (l.kind === 'plan' ? c.perDayAverage : l.daysLeft === 1 ? c.lastDay : c.perDay)
    .replace('{perDay}', formatCurrencyShort(l.perDay ?? 0)).replace('{days}', String(l.daysLeft));
  /** Why there is no plan, when fixed costs and saving are above the income; else null. */
  const reason = l.shortfall > 0 ? c.shortfall.replace('{amount}', formatCurrencyShort(l.shortfall)) : null;
  const single = planOnly || notRecorded;
  const spent = c.spent.replace('{amount}', formatCurrencyShort(l.spent));
  const sub = single ? reason ?? (notRecorded ? c.notRecorded : perDay)
    : over || l.kind === 'past' ? spent : `${spent} · ${perDay}`;
  return {
    ...l,
    over,
    reason,
    label: planOnly ? t.canSpend : notRecorded ? c.titlePlanPast : l.kind === 'past' ? c.titlePast : c.title,
    value: formatCurrencyShort(l.left),
    /** The start figure and the label over what is left; null when the card shows one figure, the plan. */
    figures: single ? null : {
      value: formatCurrencyShort(l.start),
      leftLabel: l.kind === 'past' ? c.titlePast : c.leftNow,
      leftPct: l.start > 0 ? (l.left / l.start) * 100 : null,
      note: l.start < 0 ? c.startShort.replace('{amount}', formatCurrencyShort(l.shortfall)) : null,
    },
    sub,
  };
}
