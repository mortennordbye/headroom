// @vitest-environment happy-dom
// Interaction tests for the Budget transaction log, against a mocked useFinance.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { translations } from '../../i18n/translations';
import type { DailyDataEntry, DailyTransaction } from '../../context/FinanceContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tx = (o: Partial<DailyTransaction>): DailyTransaction => ({
  id: Math.random().toString(36).slice(2), date: '2026-12-01', description: 'x', amount: 100, kind: 'expense', ...o,
});

const day: DailyDataEntry = {
  date: new Date('2026-12-01T00:00:00'), dateStr: '2026-12-01', spent: 0, discretionary: 0, balance: 0, transactions: [],
};

const ctx = {
  t: translations.en,
  lang: 'en',
  currentMonth: new Date('2026-12-01T00:00:00'),
  dailyData: [day],
  dailyTransactions: [] as DailyTransaction[],
  setDailyTransactions: vi.fn(),
  recurringTemplates: [],
  setRecurringTemplates: vi.fn(),
  reconciliation: { byExpenseId: new Map(), byCategory: new Map() },
  fixedExpenses: [],
  accountLabels: {},
  accountFilter: null,
  internalTransferIds: new Set<string>(),
  labelRules: [],
  formatCurrency: (n: number) => `kr ${n}`,
};

vi.mock('../../context/FinanceContext', () => ({ useFinance: () => ctx }));

const { TransactionLog } = await import('./TransactionLog');

let host: HTMLDivElement;
let root: Root;
const render = () => act(() => root.render(<TransactionLog setUndo={() => {}} />));
const button = (name: string) => {
  const b = [...document.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === name || el.textContent?.trim() === name);
  if (!b) throw new Error(`no button "${name}"`);
  return b;
};
const click = (name: string) => act(() => { button(name).click(); });
// React tracks an input's value itself, so set it through the native setter.
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  ctx.dailyData = [day];
  ctx.dailyTransactions = [];
  ctx.setDailyTransactions.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('TransactionLog', () => {
  it('adds to the latest transactions, not the ones from when the form opened', () => {
    render();
    click(translations.en.operationalLog);
    click(translations.en.add);

    // A row arrives (sync, another client) while the add form is open.
    const arrived = tx({ description: 'Arrived meanwhile' });
    ctx.dailyTransactions = [arrived];
    render();

    const dialog = document.querySelector('[role="dialog"]')!;
    const [description, amount] = [...dialog.querySelectorAll('input')] as HTMLInputElement[];
    type(description, 'Coffee');
    type(amount, '45');
    act(() => { (dialog.querySelector('button[type="submit"]') as HTMLButtonElement).click(); });

    const saved: DailyTransaction[] = ctx.setDailyTransactions.mock.calls.at(-1)![0];
    expect(saved.map(t => t.description)).toEqual(['Arrived meanwhile', 'Coffee']);
  });

  it('quotes a category that contains a double quote in the CSV export', async () => {
    ctx.dailyTransactions = [tx({ description: 'Lunch', category: 'Mat "ute"', amount: 120 })];
    let csv = '';
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      void (b as Blob).text().then(s => { csv = s; });
      return 'blob:x';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render();
    click(translations.en.operationalLog);
    click(translations.en.exportCSVAll);
    await vi.waitFor(() => expect(csv).not.toBe(''));
    createObjectURL.mockRestore();

    expect(csv.split('\n')[1]).toBe('2026-12-01,Tuesday,"Lunch","Mat ""ute""",120');
  });

  it('shows a 0 end balance in the non-negative colour when the period has no days', () => {
    ctx.dailyData = [];
    render();
    click(translations.en.operationalLog);
    const totals = [...document.querySelectorAll('span')].filter(el => el.textContent === 'kr 0' && el.className.includes('font-bold'));
    expect(totals).toHaveLength(2);
    for (const el of totals) {
      expect(el.className).toContain('text-[var(--accent)]');
      expect(el.className).not.toContain('text-[var(--negative)]');
    }
  });
});
