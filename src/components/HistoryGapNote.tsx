import { useState } from 'react';
import { useFinance } from '../context/FinanceContext';
import { useMonthNames } from '../hooks/useMonthNames';
import { gapText } from '../lib/historyGaps';
import HistoryManagerModal from './HistoryManagerModal';

/** Says which of `months` lack debt or an own share, with the way to fill them in. Nothing when none does. */
export default function HistoryGapNote({ months, className = '' }: { months: string[]; className?: string }) {
  const { t, historyGaps } = useFinance();
  const { rangeLabel } = useMonthNames();
  const [open, setOpen] = useState(false);
  const missing = months.filter(m => historyGaps[m]);
  if (missing.length === 0 && !open) return null;
  return (
    <div className={`text-[12px] leading-relaxed ${className}`} style={{ color: 'var(--text-2)' }}>
      {t.historyFill.note[gapText(missing.map(m => historyGaps[m]))].replace('{months}', rangeLabel(missing))}{' '}
      <button onClick={() => setOpen(true)} className="font-semibold underline underline-offset-2" style={{ color: 'var(--accent)' }}>
        {t.historyFill.open}
      </button>
      {open && <HistoryManagerModal fill={missing} onClose={() => setOpen(false)} />}
    </div>
  );
}
