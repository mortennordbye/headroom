import { useId, useState, type ChangeEvent, type FocusEvent } from 'react';
import { PlusCircle, Trash2 } from 'lucide-react';
import { flushSync } from 'react-dom';
import { ModalShell } from './ui/ModalShell';
import { ExpenseGroup } from './ExpenseGroup';
import { useFinance, type ExpenseType, type FixedExpense } from '../context/FinanceContext';
import { useExampleNumbers } from '../hooks/useExampleNumbers';
import { intlLocale } from '../i18n/locale';
import { expenseAmountPath } from '../lib/exampleNumbers';
import { TYPE_ORDER } from '../lib/fixedExpenseTotals';
import { isNonEmpty, parsePositiveNumber } from '../lib/validators';

const lbl = 'block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-2)]';
const field = 'w-full bg-[var(--bg-raised)] border border-[var(--border)] text-[var(--text-1)] outline-none focus:border-[var(--forest)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--forest)_30%,transparent)] transition-colors';
const rowField = `${field} rounded-[8px] px-2.5 py-2 text-[13px]`;

interface Row {
  id: string;
  type: ExpenseType;
  /** The live expense at open: what the fields started from. None on a row added here. */
  start?: FixedExpense;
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
  const read = (text: string) => parsePositiveNumber(text, lang);
  // Thousands are grouped only while the field is not edited: a digit removed
  // from "5 000" would else leave "5 00", which is no number.
  const amountField = (text: string, set: (v: string) => void) => ({
    value: text,
    onChange: (e: ChangeEvent<HTMLInputElement>) => { setError(null); set(e.target.value); },
    onFocus: (e: FocusEvent<HTMLInputElement>) => {
      const el = e.currentTarget;
      const n = read(text);
      if (n === null) return;
      // The new text drops the selection, so select it again: typing replaces the amount.
      flushSync(() => set(n.toLocaleString(intlLocale(lang), { maximumFractionDigits: 10, useGrouping: false })));
      el.select();
    },
    onBlur: () => { const n = read(text); if (n !== null) set(grouped(n)); },
  });

  // Read once at open: the rows are a draft until Save.
  const [withIncome] = useState(examples.baseIncome);
  // Save confirms the income only when the message named it. Else the month in view
  // has its own income, and the example stays an example until it is edited.
  const [confirmsIncome] = useState(examples.incomeInMessage);
  const [startIncome] = useState(income);
  const [incomeText, setIncomeText] = useState(() => grouped(income));
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [rows, setRows] = useState<Row[]>(() => examples.expenses.map(e => ({ id: e.id, type: e.type ?? 'fixed', start: e, name: e.name, amount: grouped(e.amount) })));
  const [error, setError] = useState<{ field: string; text: string } | null>(null);

  const fieldId = (name: string) => `${uid}-${name}`;
  const focus = (name: string) => document.getElementById(fieldId(name))?.focus();
  const invalid = (name: string) => error?.field === name || undefined;
  const fail = (field: string, text: string) => { setError({ field, text }); focus(field); };

  const edit = (id: string, patch: Partial<Row>) => setRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));
  const remove = (ids: string[]) => {
    setError(null);
    // The pressed button goes away: keep the focus in the dialog, on the next row's.
    const order = TYPE_ORDER.flatMap(type => rows.filter(r => r.type === type).map(r => r.id));
    const at = order.indexOf(ids[0]);
    const next = ids.length === 1 ? order[at + 1] ?? order[at - 1] : undefined;
    focus(next ? `remove-${next}` : 'save');
    setRemoved(prev => new Set([...prev, ...ids]));
    setRows(prev => prev.filter(r => !ids.includes(r.id)));
  };
  const add = (type: ExpenseType) => {
    const id = crypto.randomUUID();
    setError(null);
    // In the page before the focus moves to its name field.
    flushSync(() => setRows(prev => [...prev, { id, type, name: '', amount: '' }]));
    focus(`name-${id}`);
  };

  const submit = () => {
    const newIncome = read(incomeText);
    if (withIncome && newIncome === null) { fail('income', c.incomeInvalid); return; }
    // A row added and left empty is no expense.
    const filled = rows.filter(r => r.start || isNonEmpty(r.name) || isNonEmpty(r.amount));
    for (const r of filled) {
      if (!isNonEmpty(r.name)) { fail(`name-${r.id}`, c.nameMissing); return; }
      if (!(read(r.amount)! > 0)) { fail(`amount-${r.id}`, c.amountInvalid.replace('{name}', r.name.trim())); return; }
    }

    // On the live list, and only what was edited here: another client can have
    // changed a row while the form was open.
    const drafts = new Map(filled.map(r => [r.id, r]));
    const edited = fixedExpenses.filter(e => !removed.has(e.id)).map(e => {
      const r = drafts.get(e.id);
      if (!r?.start) return e;
      const name = r.name.trim();
      const amount = read(r.amount)!;
      return { ...e, ...(name !== r.start.name && { name }), ...(amount !== r.start.amount && { amount }) };
    });
    const added = filled.filter(r => !r.start).map(r => ({ id: r.id, name: r.name.trim(), amount: read(r.amount)!, type: r.type }));
    setFixedExpenses([...edited, ...added]);
    const incomeEdited = withIncome && newIncome !== startIncome;
    if (incomeEdited) setIncome(newIncome!);
    markTouched(...(incomeEdited || confirmsIncome ? ['income'] : []), ...filled.map(r => expenseAmountPath(r.id)));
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
        <div>
          <div className="flex items-center justify-between gap-3 mb-2">
            <span className={lbl}>{t.fixedCosts}</span>
            {rows.length > 0 && (
              <button type="button" onClick={() => remove(rows.map(r => r.id))} className="p-1 -m-1 text-[12px] font-medium text-[var(--text-2)] hover:text-[var(--negative)] transition-colors">{c.removeAll}</button>
            )}
          </div>
          {TYPE_ORDER.map(type => {
            const inGroup = rows.filter(r => r.type === type);
            return (
              <ExpenseGroup
                key={type}
                type={type}
                action={
                  <button type="button" aria-label={`${t.add} — ${t.expenseType[type]}`} onClick={() => add(type)} className="p-1.5 -m-1.5 text-[var(--accent)] hover:opacity-80 transition-opacity">
                    <PlusCircle size={16} />
                  </button>
                }
              >
                {inGroup.length > 0 && <div className="grid gap-2 py-2.5">
                  {inGroup.map(({ id, start, name, amount }) => {
                    const label = start?.name ?? (name.trim() || t.expenseDialog.addTitle);
                    return (
                    <div key={id} className="flex items-center gap-2">
                      <input
                        id={fieldId(`name-${id}`)}
                        className={`${rowField} flex-1 min-w-0`}
                        aria-label={`${t.newExpenseName.replace(':', '')} — ${label}`}
                        aria-invalid={invalid(`name-${id}`)}
                        placeholder={t.budgetPage.expenseNamePlaceholder}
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
                    );
                  })}
                </div>}
              </ExpenseGroup>
            );
          })}
        </div>
      </div>
    </ModalShell>
  );
}
