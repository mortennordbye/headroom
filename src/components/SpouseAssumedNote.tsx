import type { CSSProperties } from 'react';
import { useFinance } from '../context/FinanceContext';

/** Beside every wealth-tax figure of a married user whose spouse's net wealth is
 *  not entered. Also at 0 kr: the couple can owe tax that the app does not see. */
export function SpouseAssumedNote({ className, style = { color: 'var(--text-3)' } }: { className?: string; style?: CSSProperties }) {
  const { t, spouseWealth } = useFinance();
  if (spouseWealth?.netWealth !== null) return null;
  return <p className={className} style={style}>{t.wealthTax.spouseAssumed}</p>;
}
