import { useId, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { ModalShell } from './ui/ModalShell';
import { ExpenseGroup } from './ExpenseGroup';
import { useFinance, type FixedExpense } from '../context/FinanceContext';
import { useExampleNumbers } from '../hooks/useExampleNumbers';
import { intlLocale } from '../i18n/locale';
import { expenseAmountPath } from '../lib/exampleNumbers';
import { groupByExpenseType } from '../lib/fixedExpenseTotals';
import { isNonEmpty, parseLocaleNumber, parsePositiveNumber } from '../lib/validators';

const lbl = 'block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-2)]';
const field = 'w-full bg-[var(--bg-raised)] border border-[var(--border)] text-[var(--text-1)] outline-none focus:border-[var(--forest)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--forest)_30%,transparent)] transition-colors';
const rowField = `${field} rounded-[8px] px-2.5 py-2 text-[13px]`;

type Row = Pick<FixedExpense, 'id' | 'name' | 'type'> & { amount: string };

/**
 * One form for the example numbers that are left: the income and the starter
 * expenses. What is saved is the user's own, also when it equals the example.
 */
export function ExampleNumbersDialog({ onClose }: { onClose: () => void }) {
  const { t, lang, income, setIncome, fixedExpenses, setFixedExpenses, markTouched } = useFinance();
  const examples = useExampleNumbers();
  const uid = useId();
  const c = t.exampleNumbers;
  const shown = (n: number) => n.toLocaleString(intlLocale(lang));

  // Read once at open: the rows are a draft until Save.
  const [withIncome] = useState(examples.income);
  const [incomeText, setIncomeText] = useState(() => shown(income));
  const [ids] = useState(() => new Set(examples.expenses.map(e => e.id)));
  const [rows, setRows] = useState<Row[]>(() => examples.expenses.map(({ id, name, type, amount }) => ({ id, name, type, amount: shown(amount) })));
  const [error, setError] = useState('');

  const edit = (id: string, patch: Partial<Row>) => setRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));
  const remove = (id: string) => setRows(prev => prev.filter(r => r.id !== id));

  const submit = () => {
    const newIncome = parsePositiveNumber(incomeText, lang);
    if (withIncome && newIncome === null) { setError(c.incomeLabel + t.validation.positiveAmountSuffix); return; }
    if (rows.some(r => !isNonEmpty(r.name))) { setError(t.newExpenseName + t.validation.requiredSuffix); return; }
    const bad = rows.find(r => !(parseLocaleNumber(r.amount, lang) > 0));
    if (bad) { setError(bad.name.trim() + t.validation.positiveAmountSuffix); return; }

    const kept = new Map(rows.map(r => [r.id, r]));
    // The live list, so a row another client changed or added meanwhile stays.
    setFixedExpenses(fixedExpenses.flatMap(e => {
      if (!ids.has(e.id)) return [e];
      const r = kept.get(e.id);
      return r ? [{ ...e, name: r.name.trim(), amount: parseLocaleNumber(r.amount, lang) }] : [];
    }));
    if (withIncome) setIncome(newIncome!);
    markTouched(...(withIncome ? ['income'] : []), ...rows.map(r => expenseAmountPath(r.id)));
    onClose();
  };

  return (
    <ModalShell
      title={c.action}
      onClose={onClose}
      closeLabel={t.cancel}
      preventBackdropClose
      panelClassName="sm:min-w-[420px] sm:max-w-[460px] w-full"
      error={error}
      footer={
        <div className="flex gap-2.5 pt-4 mt-1">
          <button type="button" onClick={onClose} className="flex-1 py-3 rounded-[10px] text-[14px] font-medium text-[var(--text-2)] bg-[var(--bg-elev)] hover:bg-[var(--bg-raised)] transition-colors">{t.cancel}</button>
          <button type="button" onClick={submit} className="flex-1 py-3 rounded-[10px] text-[14px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-colors">{t.save}</button>
        </div>
      }
    >
      <p className="text-[12px] text-[var(--text-3)] mt-1 mb-1">{c.subtitle}</p>
      <div className="space-y-4 max-h-[64vh] overflow-y-auto -mx-1 px-1 pt-3">
        {withIncome && (
          <div>
            <label htmlFor={`${uid}-income`} className={`${lbl} mb-2`}>{c.incomeLabel}</label>
            <div className="relative">
              <input
                id={`${uid}-income`}
                className={`${field} rounded-[10px] px-3.5 py-3 font-mono tabular-nums text-[17px] font-semibold pr-[72px]`}
                inputMode="decimal"
                value={incomeText}
                onChange={e => setIncomeText(e.target.value)}
              />
              <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[13px] text-[var(--text-3)] pointer-events-none">{t.expenseDialog.perMonth}</span>
            </div>
          </div>
        )}
        {rows.length > 0 && (
          <div>
            <div className="flex items-center justify-between gap-3 mb-2">
              <span className={lbl}>{t.fixedCosts}</span>
              <button type="button" onClick={() => setRows([])} className="text-[12px] font-medium text-[var(--text-2)] hover:text-[var(--negative)] transition-colors">{c.removeAll}</button>
            </div>
            {groupByExpenseType(rows).map(g => (
              <ExpenseGroup key={g.type} type={g.type}>
                <div className="grid gap-2 py-2.5">
                  {g.expenses.map(r => (
                    <div key={r.id} className="flex items-center gap-2">
                      <input className={`${rowField} flex-1 min-w-0`} aria-label={t.newExpenseName.replace(':', '')} value={r.name} onChange={e => edit(r.id, { name: e.target.value })} />
                      <div className="relative w-[116px] shrink-0">
                        <input
                          className={`${rowField} font-mono tabular-nums text-right pr-[30px]`}
                          inputMode="decimal"
                          aria-label={`${t.expenseDialog.amountLabel} — ${r.name}`}
                          value={r.amount}
                          onChange={e => edit(r.id, { amount: e.target.value })}
                        />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[12px] text-[var(--text-3)] pointer-events-none">kr</span>
                      </div>
                      <button type="button" aria-label={`${t.delete} — ${r.name}`} onClick={() => remove(r.id)} className="p-1 shrink-0 text-[var(--text-2)] hover:text-[var(--negative)] transition-colors">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </ExpenseGroup>
            ))}
          </div>
        )}
      </div>
    </ModalShell>
  );
}
