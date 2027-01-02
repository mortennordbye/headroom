import { useFinance } from '../context/FinanceContext';
import type { useLeftToSpend } from '../hooks/useLeftToSpend';
import { ProgressBar } from './ui/ProgressBar';

/** What the month started with next to what is left, for the "left to spend" cards on Oversikt and Budsjett. */
export function LeftToSpendFigures({ left, figures, valueClassName, tag }: {
  left: ReturnType<typeof useLeftToSpend>;
  figures: NonNullable<ReturnType<typeof useLeftToSpend>['figures']>;
  /** Font and size of the two figures. */
  valueClassName: string;
  /** Put after the spent line. */
  tag?: string;
}) {
  const { t } = useFinance();
  const figure = (label: string, value: string, color: string) => (
    <div>
      <div className="text-[12px] mb-2" style={{ color: 'var(--text-2)' }}>{label}</div>
      <div data-selectable className={`${valueClassName} leading-none tracking-[-0.02em] tabular-nums whitespace-nowrap`} style={{ color }}>{value}</div>
    </div>
  );
  return (
    <div>
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        {figure(t.leftToSpend.started, figures.value, 'var(--text-3)')}
        {figure(figures.leftLabel, left.value, left.over ? 'var(--negative)' : 'var(--text-1)')}
      </div>
      {figures.leftPct !== null && <ProgressBar pct={left.over ? 100 : figures.leftPct} color={left.over ? 'var(--rust)' : 'var(--accent)'} trackColor="var(--border)" heightClass="h-1.5" className="mt-4" />}
      <div className="text-[13px] mt-3" style={{ color: 'var(--text-2)' }}>
        {left.sub}{tag}
        {figures.note && <div>{figures.note}</div>}
      </div>
    </div>
  );
}
