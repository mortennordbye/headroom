// @vitest-environment happy-dom
// The unknown-payment mark on the debt card: the edit form must not hand back
// the placeholder 0 as if the user had entered it, and a linked expense that
// pays the debt makes the payment known.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Debt, FixedExpense } from '../context/FinanceContext';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FLAGGED: Debt = { id: 'd-1', name: 'Forbrukslån', type: 'consumer', balance: 40_000, rate: 12.5, minPayment: 0, minPaymentUnknown: true };
const PAYS: FixedExpense = { id: 'e-1', name: 'Avdrag', amount: 1_500, type: 'fixed', destinationKind: 'debt', debtId: 'd-1' };

const ctx = {
  accountLabels: {}, dailyTransactions: [], dataAccounts: [],
  t: translations.nb,
  lang: 'nb' as const,
  debts: [FLAGGED],
  fixedExpenses: [] as FixedExpense[],
  savingsAllocations: [],
  setDebts: vi.fn(),
  formatCurrency: (n: number) => `${Math.round(n)} kr`,
};

vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
vi.mock('./charts/DebtPaydownVsPlanChart', () => ({ default: () => null }));
// Balance age reads the whole context; these tests are about the rows.
vi.mock('../hooks/useBalanceAges', () => ({ useBalanceAges: () => new Map() }));

const { default: DebtSection } = await import('./DebtSection');

let host: HTMLDivElement;
let root: Root;
const render = () => act(() => root.render(<DebtSection />));
const d = translations.nb.debt;

/** The input that the label with this text points to. */
const field = (label: string) => {
  const l = [...document.querySelectorAll('label')].find(el => el.textContent?.trim() === label);
  if (!l) throw new Error(`no label "${label}"`);
  return document.getElementById(l.htmlFor) as HTMLInputElement;
};

beforeEach(() => {
  ctx.debts = [FLAGGED];
  ctx.fixedExpenses = [];
  ctx.setDebts.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('DebtSection: unknown payment', () => {
  it('opens the edit form with the payment blank, so a save needs a real one', () => {
    render();
    const edit = document.querySelector(`button[aria-label="${translations.nb.edit} — Forbrukslån"]`) as HTMLButtonElement;
    act(() => { edit.click(); });
    expect(field(d.minPayment).value).toBe('');
    // Saving without a payment is refused rather than storing the placeholder 0.
    const form = field(d.minPayment).closest('form')!;
    act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(ctx.setDebts).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(translations.nb.validation.fillAllFields);
  });

  it('shows the mark, and drops it when a linked expense pays the debt', () => {
    render();
    expect(host.textContent).toContain(d.paymentUnknown);
    ctx.fixedExpenses = [PAYS];
    render();
    expect(host.textContent).not.toContain(d.paymentUnknown);
    expect(host.textContent).toContain('1500 kr');
  });
});
