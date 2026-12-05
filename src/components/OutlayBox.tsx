import { useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { useFinance } from '../context/FinanceContext';
import { clearOutlayRefund, markOutlaysRefunded, openOutlays, outlayTotal, refundedOutlays } from '../lib/outlays';
import { addMonthsKey, currentMonthKey, nextPayday } from '../lib/date';
import { txDisplayName } from '../lib/labelRules';
import { dateFnsLocale } from '../i18n/locale';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { Button } from './ui/Button';

type Undo = { message: string; onUndo: () => void };

// Outlays paid for the employer that wait for their refund (src/lib/outlays.ts),
// from every month, whatever month the page shows. Tick rows and mark them
// refunded (none ticked = all). Refunds count in the month they are marked.
// Hidden when nothing is open.
export function OutlayBox({ setUndo }: { setUndo: (undo: Undo | null) => void }) {
  const { t, lang, dailyTransactions, setDailyTransactions, labelRules, payday, formatCurrency } = useFinance();
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const txRef = useRef(dailyTransactions);
  useEffect(() => { txRef.current = dailyTransactions; });

  const open = useMemo(() => openOutlays(dailyTransactions), [dailyTransactions]);
  const nowKey = currentMonthKey();
  const recent = useMemo(
    () => refundedOutlays(dailyTransactions, [nowKey, addMonthsKey(nowKey, -1)]),
    [dailyTransactions, nowKey],
  );
  if (open.length === 0) return null;

  const due = nextPayday(payday, new Date());
  const dueLine = due
    ? t.budgetPage.outlayBoxDue.replace('{date}', format(due, 'd. MMMM', { locale: dateFnsLocale(lang) }))
    : t.budgetPage.outlayBoxDueNoPayday;

  const toggle = (id: string) => setTicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const markRefunded = () => {
    const chosen = open.filter((tx) => ticked.has(tx.id));
    const ids = (chosen.length ? chosen : open).map((tx) => tx.id);
    setDailyTransactions(markOutlaysRefunded(txRef.current, ids, nowKey, 'manual'));
    setTicked(new Set());
    setUndo({
      message: t.budgetPage.outlayMarkRefunded,
      onUndo: () => { setDailyTransactions(clearOutlayRefund(txRef.current, ids)); setUndo(null); },
    });
  };

  const undoOne = (id: string) => setDailyTransactions(clearOutlayRefund(txRef.current, [id]));
  const day = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`;

  return (
    <Card padding="sm" className="flex flex-col" style={{ background: 'var(--bg-3)' }}>
      <div className="flex items-baseline gap-3">
        <SectionLabel>{t.budgetPage.outlayBoxTitle}</SectionLabel>
        <span className="ml-auto font-mono tabular-nums text-[20px] font-medium shrink-0" style={{ color: 'var(--brass)' }}>
          {formatCurrency(outlayTotal(open))}
        </span>
      </div>
      <p className="text-[12.5px] mt-1 mb-2.5" style={{ color: 'var(--text-2)' }}>{dueLine}</p>
      <ul className="flex flex-col">
        {open.map((tx) => (
          <li key={tx.id} className="border-t border-[var(--rule)]">
            <label className="flex items-center gap-2.5 py-1.5 text-[13px] cursor-pointer">
              <input
                type="checkbox"
                checked={ticked.has(tx.id)}
                onChange={() => toggle(tx.id)}
                className="w-4 h-4 shrink-0 accent-[var(--forest)]"
              />
              <span className="font-mono text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-3)' }}>{day(tx.date)}</span>
              <span className="truncate" style={{ color: 'var(--text-1)' }}>{txDisplayName(tx, labelRules)}</span>
              <span className="ml-auto font-mono tabular-nums shrink-0" style={{ color: 'var(--text-1)' }}>{formatCurrency(tx.amount)}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-2.5">
        <Button size="sm" onClick={markRefunded}>{t.budgetPage.outlayMarkRefunded}</Button>
      </div>
      {recent.length > 0 && (
        <div className="mt-3 pt-2.5 border-t border-[var(--rule)]">
          <div className="text-[11px] mb-1" style={{ color: 'var(--text-3)' }}>{t.budgetPage.outlayRecentlyRefunded}</div>
          <ul className="flex flex-col gap-1">
            {recent.map((tx) => (
              <li key={tx.id} className="flex items-center gap-2.5 text-[12px]" style={{ color: 'var(--text-2)' }}>
                <span className="font-mono text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-3)' }}>{day(tx.date)}</span>
                <span className="truncate">{txDisplayName(tx, labelRules)}</span>
                <span className="ml-auto font-mono tabular-nums shrink-0">{formatCurrency(tx.amount)}</span>
                <button
                  type="button"
                  onClick={() => undoOne(tx.id)}
                  className="shrink-0 underline-offset-2 hover:underline"
                  style={{ color: 'var(--text-2)' }}
                >
                  {t.budgetPage.outlayUndoRefund}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
