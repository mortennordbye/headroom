import { useId, useState, type ChangeEvent } from 'react';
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

interface Row {
  /** The live expense at open: what the fields started from, and the row's name for a screen reader. */
  start: FixedExpense;
  name: string;
  amount: string;
}

/**
 * One form for the example numbers that are left: the income and the starter
 * expenses. What is saved is the user's own, also when it equals the example.
 */
export function ExampleNumbersDialog({ onClose }: { onClose: () => void }) {
  const { t, lang, income, setIncome, fixedExpenses, setFixedExpenses, markTouched } = useFinance();
  const examples = useExampleNumbers();
  const uid = useId();
  const c = t.exampleNumbers;
  const grouped = (n: number) => n.toLocaleString(intlLocale(lang), { maximumFractionDigits: 10 });
  // Thousands are grouped only while the field is not edited: a digit removed
  // from "5 000" would else leave "5 00", which is no number.
  const amountField = (text: string, set: (v: string) => void) => {
    const n = parseLocaleNumber(text, lang);
    return {
      value: text,
      onChange: (e: ChangeEvent<HTMLInputElement>) => { setError(null); set(e.target.value); },
      onFocus: () => { if (Number.isFinite(n)) set(String(n)); },
      onBlur: () => { if (Number.isFinite(n)) set(grouped(n)); },
    };
  };

  // Read once at open: the rows are a draft until Save.
  const [withIncome] = useState(examples.baseIncome);
  const [startIncome] = useState(income);
  const [incomeText, setIncomeText] = useState(() => grouped(income));
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [rows, setRows] = useState<Row[]>(() => examples.expenses.map(e => ({ start: e, name: e.name, amount: grouped(e.amount) })));
  const [error, setError] = useState<{ field: string; text: string } | null>(null);

  const fieldId = (name: string) => `${uid}-${name}`;
  const focus = (name: string) => document.getElementById(fieldId(name))?.focus();
  const invalid = (name: string) => error?.field === name || undefined;
  const fail = (field: string, text: string) => { setError({ field, text }); focus(field); };

  const edit = (id: string, patch: Partial<Row>) => setRows(prev => prev.map(r => (r.start.id === id ? { ...r, ...patch } : r)));
  const remove = (ids: string[]) => {
    setError(null);
    // The pressed button goes away: keep the focus in the dialog, on the next row's.
    const order = groupByExpenseType(rows.map(r => r.start)).flatMap(g => g.expenses.map(e => e.id));
    const at = order.indexOf(ids[0]);
    const next = ids.length === 1 ? order[at + 1] ?? order[at - 1] : undefined;
    focus(next ? `remove-${next}` : 'save');
    setRemoved(prev => new Set([...prev, ...ids]));
    setRows(prev => prev.filter(r => !ids.includes(r.start.id)));
  };

  const submit = () => {
    const newIncome = parsePositiveNumber(incomeText, lang);
    if (withIncome && newIncome === null) { fail('income', c.incomeInvalid); return; }
    for (const r of rows) {
      if (!isNonEmpty(r.name)) { fail(`name-${r.start.id}`, c.nameMissing); return; }
      if (!(parsePositiveNumber(r.amount, lang)! > 0)) { fail(`amount-${r.start.id}`, c.amountInvalid.replace('{name}', r.name.trim())); return; }
    }

    // On the live list, and only what was edited here: another client can have
    // changed a row while the form was open.
    const drafts = new Map(rows.map(r => [r.start.id, r]));
    setFixedExpenses(fixedExpenses.filter(e => !removed.has(e.id)).map(e => {
      const r = drafts.get(e.id);
      if (!r) return e;
      const name = r.name.trim();
      const amount = parseLocaleNumber(r.amount, lang);
      return { ...e, ...(name !== r.start.name && { name }), ...(amount !== r.start.amount && { amount }) };
    }));
    if (withIncome && newIncome !== startIncome) setIncome(newIncome!);
    markTouched(...(withIncome ? ['income'] : []), ...rows.map(r => expenseAmountPath(r.start.id)));
    onClose();
  };

  return (
    <ModalShell
      title={c.action}
      onClose={onClose}
      closeLabel={t.cancel}
      preventBackdropClose
      panelClassName="sm:min-w-[420px] sm:max-w-[460px] w-full"
      error={error?.text}
      footer={
        <div className="flex gap-2.5 pt-4 mt-1">
          <button type="button" onClick={onClose} className="flex-1 py-3 rounded-[10px] text-[14px] font-medium text-[var(--text-2)] bg-[var(--bg-elev)] hover:bg-[var(--bg-raised)] transition-colors">{t.cancel}</button>
          <button id={fieldId('save')} type="button" onClick={submit} className="flex-1 py-3 rounded-[10px] text-[14px] font-semibold text-[var(--text)] bg-[var(--forest)] hover:bg-[var(--forest-dim)] transition-colors">{t.save}</button>
        </div>
      }
    >
      <p className="text-[12px] text-[var(--text-3)] mt-1 mb-1">{c.subtitle}</p>
      <div className="space-y-4 max-h-[64vh] overflow-y-auto -mx-1 px-1 pt-3">
        {withIncome && (
          <div>
            <label htmlFor={fieldId('income')} className={`${lbl} mb-2`}>{c.incomeLabel}</label>
            <div className="relative">
              <input
                id={fieldId('income')}
                className={`${field} rounded-[10px] px-3.5 py-3 font-mono tabular-nums text-[17px] font-semibold pr-[72px]`}
                inputMode="decimal"
                aria-invalid={invalid('income')}
                {...amountField(incomeText, setIncomeText)}
              />
              <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[13px] text-[var(--text-3)] pointer-events-none">{t.expenseDialog.perMonth}</span>
            </div>
          </div>
        )}
        {rows.length > 0 && (
          <div>
            <div className="flex items-center justify-between gap-3 mb-2">
              <span className={lbl}>{t.fixedCosts}</span>
              <button type="button" onClick={() => remove(rows.map(r => r.start.id))} className="p-1 -m-1 text-[12px] font-medium text-[var(--text-2)] hover:text-[var(--negative)] transition-colors">{c.removeAll}</button>
            </div>
            {groupByExpenseType(rows.map(r => ({ ...r, type: r.start.type }))).map(g => (
              <ExpenseGroup key={g.type} type={g.type}>
                <div className="grid gap-2 py-2.5">
                  {g.expenses.map(({ start: { id, name: label }, name, amount }) => (
                    <div key={id} className="flex items-center gap-2">
                      <input
                        id={fieldId(`name-${id}`)}
                        className={`${rowField} flex-1 min-w-0`}
                        aria-label={`${t.newExpenseName.replace(':', '')} — ${label}`}
                        aria-invalid={invalid(`name-${id}`)}
                        value={name}
                        onChange={e => { setError(null); edit(id, { name: e.target.value }); }}
                      />
                      <div className="relative w-[116px] shrink-0">
                        <input
                          id={fieldId(`amount-${id}`)}
                          className={`${rowField} font-mono tabular-nums text-right pr-[30px]`}
                          inputMode="decimal"
                          aria-label={`${t.expenseDialog.amountLabel} — ${label}`}
                          aria-invalid={invalid(`amount-${id}`)}
                          {...amountField(amount, v => edit(id, { amount: v }))}
                        />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[12px] text-[var(--text-3)] pointer-events-none">kr</span>
                      </div>
                      <button id={fieldId(`remove-${id}`)} type="button" aria-label={`${t.delete} — ${label}`} onClick={() => remove([id])} className="p-2 -mx-1 shrink-0 text-[var(--text-2)] hover:text-[var(--negative)] transition-colors">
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
