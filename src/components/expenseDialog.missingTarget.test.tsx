// @vitest-environment happy-dom
// A paydown whose target the options no longer list (a first-time buyer's
// mortgage, a deleted debt) used to show the first debt in the select, and a
// save without touching it kept the mortgage while the dialog showed a debt, or
// moved the expense onto that debt. The stored target now keeps its own option,
// disabled, and a save leaves it as it is.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Debt, FixedExpense, HousingMode } from '../context/FinanceContext';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const CAR: Debt = { id: 'd-1', name: 'Billån', type: 'consumer', balance: 100_000, rate: 6, minPayment: 2_000 };

const ctx = {
  t,
  lang: 'nb' as const,
  debts: [CAR] as Debt[],
  housingMode: 'homeowner' as HousingMode,
  assets: {},
  formatCurrency: (n: number) => `${Math.round(n)} kr`,
  fixedExpenses: [] as FixedExpense[],
};

vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));

const { default: ExpenseDialog } = await import('./ExpenseDialog');

let host: HTMLDivElement;
let root: Root;
const onSave = vi.fn();

const open = (expense: FixedExpense) => {
  ctx.fixedExpenses = [expense];
  act(() => root.render(<ExpenseDialog expense={expense} onSave={onSave} onClose={() => {}} />));
};
const select = () => document.querySelector(`select[aria-label="${t.expenseDialog.flowDebt}"]`) as HTMLSelectElement;
const save = () => {
  const btn = [...document.querySelectorAll('button')].find(b => b.textContent === t.expenseDialog.save)!;
  act(() => { btn.click(); });
  return onSave.mock.calls[0][0] as Omit<FixedExpense, 'id'>;
};

beforeEach(() => {
  ctx.debts = [CAR];
  ctx.housingMode = 'homeowner';
  onSave.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('ExpenseDialog: a target the options do not list', () => {
  it('shows a first-time buyer\'s mortgage paydown on the mortgage, disabled, and saves it unchanged', () => {
    ctx.housingMode = 'first_buyer';
    open({ id: 'e-1', name: 'Boliglån', amount: 9_000, type: 'fixed', destinationKind: 'mortgage' });
    expect(select().value).toBe('mortgage');
    const opt = select().querySelector('option[value="mortgage"]') as HTMLOptionElement;
    expect(opt.disabled).toBe(true);
    expect(opt.textContent).toBe(`${t.expenseDestination.mortgagePayment} (${t.savingsAllocation.notCountedFirstBuyer})`);
    expect(select().getAttribute('aria-invalid')).toBe('true');
    const saved = save();
    expect(saved.destinationKind).toBe('mortgage');
    expect(saved.debtId).toBeUndefined();
  });

  it('shows a deleted debt as missing, not the first debt, and saves it unchanged', () => {
    open({ id: 'e-1', name: 'Avdrag', amount: 1_500, type: 'fixed', destinationKind: 'debt', debtId: 'gone' });
    expect(select().value).toBe('debt:gone');
    const opt = select().querySelector('option[value="debt:gone"]') as HTMLOptionElement;
    expect(opt.disabled).toBe(true);
    expect(opt.textContent).toBe(t.expenseDestination.targetMissing);
    const valid = select().querySelector('option[value="mortgage"]') as HTMLOptionElement;
    expect(valid.style.color).toBe('var(--text-1)');
    const saved = save();
    expect(saved.destinationKind).toBe('debt');
    expect(saved.debtId).toBe('gone');
  });

  it('keeps a debt paydown with no debt id off the first debt', () => {
    open({ id: 'e-1', name: 'Avdrag', amount: 1_500, type: 'fixed', destinationKind: 'debt' });
    expect(select().value).toBe('debt:');
    const saved = save();
    expect(saved.destinationKind).toBe('debt');
    expect(saved.debtId).toBeUndefined();
  });

  it('lists no extra option when the target exists', () => {
    open({ id: 'e-1', name: 'Avdrag', amount: 1_500, type: 'fixed', destinationKind: 'debt', debtId: 'd-1' });
    expect(select().value).toBe('debt:d-1');
    expect([...select().options].map(o => o.value)).toEqual(['mortgage', 'debt:d-1']);
    expect(select().hasAttribute('aria-invalid')).toBe(false);
    expect(save().debtId).toBe('d-1');
  });
});
