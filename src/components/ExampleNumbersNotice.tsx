import { useState } from 'react';
import { ArrowRight, Info } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { useExampleNumbers } from '../hooks/useExampleNumbers';
import { ExampleNumbersDialog } from './ExampleNumbersDialog';

/** Says which figures are still the examples a new user starts with, and opens the form that replaces them. */
export function ExampleNumbersNotice() {
  const { t } = useFinance();
  const { incomeInMessage: income, expenses, any } = useExampleNumbers();
  const [open, setOpen] = useState(false);
  if (!any) return null;

  const c = t.exampleNumbers;
  const n = expenses.length;
  const text = n === 0 ? c.income
    : income ? (n === 1 ? c.incomeAndOne : c.incomeAndMany)
      : n === 1 ? c.one : c.many;

  return (
    <>
      <div
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 rounded-[var(--radius-md)] border text-[13px]"
        style={{ background: 'var(--warning-bg)', borderColor: 'color-mix(in srgb, var(--warning) 30%, transparent)', color: 'var(--warning)' }}
      >
        <span className="flex items-center gap-2 flex-1 min-w-[220px]">
          <Info size={15} className="shrink-0" />
          <span className="[overflow-wrap:anywhere]">{text.replace('{n}', String(n))}</span>
        </span>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="shrink-0 font-semibold inline-flex items-center gap-1 transition-opacity hover:opacity-90"
        >
          {c.action}
          <ArrowRight size={14} />
        </button>
      </div>
      {open && <ExampleNumbersDialog onClose={() => setOpen(false)} />}
    </>
  );
}
