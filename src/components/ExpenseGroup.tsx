import type { ReactNode } from 'react';
import { useFinance, type ExpenseType } from '../context/FinanceContext';
import { expenseColor } from '../pages/budget/expenseColor';

/**
 * The fixed expenses of one type as a card: a coloured left edge and a tinted
 * header band make the grouping unmistakable, and the rows live inside so a
 * category reads as one bounded block.
 */
export function ExpenseGroup({ type, action, children }: { type: ExpenseType; /** A button at the end of the header. */ action?: ReactNode; children: ReactNode }) {
  const { t } = useFinance();
  return (
    <div
      className="mt-3 first:mt-0 rounded-[10px] border border-[var(--border)] overflow-hidden"
      style={{ borderLeft: `3px solid ${expenseColor(type)}` }}
    >
      <div
        className="flex items-center gap-2 px-3.5 py-2 text-[11px] font-bold uppercase tracking-wider"
        style={{
          color: 'var(--text-1)',
          background: `color-mix(in srgb, ${expenseColor(type)} 9%, transparent)`,
        }}
      >
        <span className="w-[8px] h-[8px] rounded-[2px] shrink-0" style={{ background: expenseColor(type) }} />
        {t.expenseType[type]}
        {action && <span className="ml-auto flex">{action}</span>}
      </div>
      <div className="px-3.5">{children}</div>
    </div>
  );
}
