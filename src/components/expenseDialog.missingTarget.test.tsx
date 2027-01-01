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
  currentMonth: new Date(),
  t,
  lang: 'nb' as const,
  debts: [CAR] as Debt[],
  housingMode: 'homeowner' as HousingMode,
  assets: {},
  formatCurrency: (n: number) => `${Math.round(n)} kr`,
  fixedExpenses: [] as FixedExpense[],
  currentMortgage: { fullBalance: 0, balance: 0, ratePct: 0, paymentTermMonths: 0, remainingMonths: 0, balanceAsOf: null, amortises: false },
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
    expect(opt.textContent).toBe(t.expenseDestination.mortgageFirstBuyer);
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

describe('ExpenseDialog: a serial loan', () => {
  const SERIAL: Debt = { ...CAR, balance: 12_000, rate: 12, minPayment: 1_120, loanType: 'serial' };
  const radio = (label: string) => [...document.querySelectorAll('label')].find(l => l.textContent === label)!.querySelector('input')!;
  const linked: FixedExpense = { id: 'e-1', name: 'Avdrag', amount: 1_500, type: 'fixed', destinationKind: 'debt', debtId: 'd-1' };

  it('keeps a stored fixed amount, and follows the loan when chosen', () => {
    ctx.debts = [SERIAL];
    open(linked);
    expect(radio(t.expenseDialog.fixedAmount).checked).toBe(true);
    act(() => { radio(t.expenseDialog.followLoan).click(); });
    expect(save()).toMatchObject({ amount: 1_120, followsLoan: true });
  });

  it('keeps the posted amount of an expense that follows, and can go back to a fixed one', () => {
    ctx.debts = [{ ...SERIAL, balance: 11_000, minPayment: 1_110 }];
    open({ ...linked, amount: 1_120, followsLoan: true });
    expect(save()).toMatchObject({ amount: 1_120, followsLoan: true });
    onSave.mockReset();
    act(() => { radio(t.expenseDialog.fixedAmount).click(); });
    expect(save()).toMatchObject({ amount: 1_120, followsLoan: undefined });
  });

  it('offers no choice on an annuity loan', () => {
    open(linked);
    expect(document.querySelector('input[name="followsLoan"]')).toBeNull();
    expect(save()).toMatchObject({ amount: 1_500, followsLoan: undefined });
  });
});
