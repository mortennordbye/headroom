import { useMemo } from 'react';
import { Sparkles } from 'lucide-react';
import { subMonths, format } from 'date-fns';
import { usePct } from '../hooks/usePct';
import { useFinance } from '../context/FinanceContext';
import { topSpendInsight } from '../lib/insights';
import { comparableThroughDay } from '../lib/categoryStats';
import { isCategoryKey } from '../lib/categories';
import { withoutOneOffs } from '../lib/segments';
import { Card } from './ui/Card';

// A single auto-generated spending headline (e.g. "You spent 14% less on
// groceries this month than the 6-month average"). Hidden when there's nothing
// notable to say. Text is assembled from the translations table — no lang branch.
export default function InsightBanner() {
  // Net out internal transfers so moving money between own accounts doesn't
  // read as spending, and one-offs so a car purchase doesn't make the headline —
  // the same set as the spending analysis.
  const { nonTransferTransactions, currentMonth, t, formatCurrencyShort: formatCurrency } = useFinance();
  const { fmtPct } = usePct();
  const dailyTransactions = useMemo(() => withoutOneOffs(nonTransferTransactions), [nonTransferTransactions]);

  const insight = useMemo(() => {
    const monthKey = format(currentMonth, 'yyyy-MM');
    const prior = Array.from({ length: 6 }, (_, i) => format(subMonths(currentMonth, i + 1), 'yyyy-MM'));
    const throughDay = comparableThroughDay(monthKey, format(new Date(), 'yyyy-MM-dd'));
    return topSpendInsight(dailyTransactions, monthKey, prior, throughDay);
  }, [dailyTransactions, currentMonth]);

  if (!insight) return null;

  const catLabel = insight.category && isCategoryKey(insight.category)
    ? t.categoryLabels[insight.category]
    : insight.category ?? '';
  const dir = insight.direction === 'more' ? t.insightMore : t.insightLess;

  let text: string;
  if (insight.kind === 'category-delta') {
    text = t.insightCategory.replace('{pct}', fmtPct(insight.pct, 0)).replace('{dir}', dir).replace('{cat}', catLabel).replace('{months}', String(insight.months));
  } else if (insight.kind === 'total-delta') {
    text = t.insightTotal.replace('{pct}', fmtPct(insight.pct, 0)).replace('{dir}', dir).replace('{months}', String(insight.months));
  } else {
    text = t.insightTop.replace('{cat}', catLabel).replace('{amount}', formatCurrency(insight.amount));
  }

  return (
    <Card padding="md" className="md:col-span-12 flex items-center gap-3">
      <span
        className="shrink-0 grid place-items-center w-8 h-8 rounded-full"
        style={{ background: 'color-mix(in srgb, var(--accent) 16%, transparent)', color: 'var(--accent)' }}
      >
        <Sparkles size={16} />
      </span>
      <p className="text-[14px] leading-snug" style={{ color: 'var(--text-1)' }}>{text}</p>
    </Card>
  );
}
