// What was actually spent this month, measured against the budget's can-spend
// figure. Lives BELOW the bank divider on purpose.
//
// The two worlds are compared here and in the "left to spend" card at the top, on the
// same figures (useLeftToSpend). Here the plan is labelled as the plan and the spend as
// actual. Both used to sit in the "Smarte anbefalinger" card above as a bare
// "Budsjettbalanse" plus a progress bar, where a single imported transfer silently moved
// numbers the user reads as their own budget.
import React from 'react';
import { usePct } from '../hooks/usePct';
import { useFinance } from '../context/FinanceContext';
import { useLeftToSpend } from '../hooks/useLeftToSpend';
import { Card } from './ui/Card';
import { ProgressBar } from './ui/ProgressBar';

const SpendVsPlan: React.FC = () => {
  const { t, formatCurrencyShort: formatCurrency } = useFinance();
  const { spent, plan, left: remaining, over } = useLeftToSpend();
  const { fmtPct } = usePct();
  // No plan to measure against (income ≤ fixed costs) → show the spend alone rather
  // than dividing by zero.
  const pct = plan > 0 ? Math.min(100, (spent / plan) * 100) : 0;

  return (
    <Card padding="none" className="p-5 md:p-7 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--text-2)]">
            {t.budgetPage.actualSpentThisMonth}
          </span>
          <span className="text-[22px] md:text-[26px] font-bold font-mono tracking-tight text-[var(--text-1)]">
            {formatCurrency(spent)}
          </span>
        </div>
        <div className="flex flex-col gap-1 md:items-end">
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--text-2)]">
            {t.budgetPage.againstPlan}
          </span>
          <span className="text-[15px] font-mono text-[var(--text-2)]">{formatCurrency(plan)}</span>
        </div>
      </div>

      {plan > 0 && (
        <div className="space-y-2">
          <ProgressBar
            pct={pct}
            square
            color={pct >= 100 ? 'var(--rust)' : pct >= 80 ? 'var(--brass)' : 'var(--forest-light)'}
          />
          <div className="flex justify-between text-[11px] text-[var(--text-2)]">
            <span>{fmtPct(pct, 0)} {t.spentOfRecommended}</span>
            <span style={{ color: over ? 'var(--negative)' : 'var(--text-2)' }}>
              {over
                ? `${formatCurrency(Math.abs(remaining))} ${t.budgetPage.overPlan}`
                : `${formatCurrency(remaining)} ${t.budgetPage.leftOfPlan}`}
            </span>
          </div>
        </div>
      )}
    </Card>
  );
};

export default SpendVsPlan;
