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
  setCurrentMonth: vi.fn(),
  dailyData: [day],
  dailyTransactions: [] as DailyTransaction[],
  setDailyTransactions: vi.fn(),
  recurringTemplates: [],
  setRecurringTemplates: vi.fn(),
  reconciliation: { byExpenseId: new Map(), byCategory: new Map(), matchers: [] },
  fixedExpenses: [],
  accountLabels: {},
  accountFilter: null,
  internalTransferIds: new Set<string>(),
  labelRules: [],
  savings: [{ id: 's1', name: 'Buffer', amount: 3000, destinationKind: 'bufferAccount', accountNumber: '12345678903' }],
  assets: {},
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

describe('a paid card bill', () => {
  const out = tx({ id: 'out', description: 'To: Bank', amount: 500, account: 'daily', accountName: 'Daily' });
  const onCard = tx({ id: 'in', description: 'Payment received', amount: 500, kind: 'income', account: 'card', accountName: 'Visa', accountType: 'CARD' });
  const show = (rows: DailyTransaction[], filter: string | null = null) => {
    ctx.dailyTransactions = rows;
    ctx.dailyData = [{ ...day, transactions: rows }];
    ctx.internalTransferIds = new Set(rows.map(r => r.id));
    Object.assign(ctx, { accountFilter: filter });
    render();
    if (button(translations.en.operationalLog).getAttribute('aria-expanded') !== 'true') click(translations.en.operationalLog);
  };
  afterEach(() => { ctx.internalTransferIds = new Set(); ctx.accountFilter = null; });
  const text = () => host.textContent ?? '';

  it('is one row without a delete button, on either account', () => {
    for (const filter of [null, 'daily', 'card']) {
      show([out, onCard], filter);
      expect(text()).toContain('Card bill paid');
      expect(text()).not.toContain('Payment received');
      expect(text()).not.toContain('To: Bank');
      expect(document.querySelector('[aria-label*="Payment received"]')).toBeNull();
      expect(document.querySelector('[aria-label="Delete — To: Bank"]')).toBeNull();
    }
  });

  it('shows as today when only one side is synced', () => {
    show([onCard]);
    expect(text()).toContain('Payment received');
    expect(text()).not.toContain('Card bill paid');
  });
});

describe('a search with hits in other months', () => {
  it('links to the newest six months, with the count, and opens the month', () => {
    const here = tx({ description: 'Kiosk' });
    ctx.dailyData = [{ ...day, transactions: [here] }];
    ctx.dailyTransactions = [
      here,
      ...['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'].map(m => tx({ date: `${m}-03`, description: 'Kiosk' })),
      tx({ date: '2026-10-09', description: 'Kiosk' }),
      tx({ date: '2026-11-09', description: 'Other' }),
    ];
    render();
    click(translations.en.operationalLog);
    type(document.querySelector('input[type="search"], input[placeholder]')!, 'kiosk');
    const links = [...document.querySelectorAll('button')].filter(b => /^\w{3} \d{4} \(\d+\)$/.test(b.textContent.trim()));
    expect(links.map(b => b.textContent)).toEqual(['Oct 2026 (2)', 'Sep 2026 (1)', 'Aug 2026 (1)', 'Jul 2026 (1)', 'Jun 2026 (1)', 'May 2026 (1)']);
    act(() => { links[0].click(); });
    expect(ctx.setCurrentMonth).toHaveBeenCalledWith(new Date('2026-10-01T00:00:00'));
  });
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

  it('stores the savings account picked, and refuses a typed number that is not valid', () => {
    render();
    click(translations.en.operationalLog);
    click(translations.en.add);
    const dialog = document.querySelector('[role="dialog"]')!;
    const inputs = () => [...dialog.querySelectorAll('input')] as HTMLInputElement[];
    const account = [...dialog.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === '12345678903'))!;
    const choose = (value: string) => act(() => { account.value = value; account.dispatchEvent(new Event('change', { bubbles: true })); });
    const submit = () => act(() => { (dialog.querySelector('button[type="submit"]') as HTMLButtonElement).click(); });
    expect([...account.options].map(o => o.text)).toContain('Buffer · 1234.56.78903');
    type(inputs()[0], 'Moved');
    type(inputs()[1], '4500');
    choose('other');
    type(inputs().find(i => i.placeholder === '1234.56.78903')!, '1234.56.78901');
    submit();
    expect(ctx.setDailyTransactions).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain(translations.en.savingDialog.accountNumberInvalid);
    choose('12345678903');
    submit();
    expect((ctx.setDailyTransactions.mock.calls.at(-1)![0] as DailyTransaction[])[0]).toMatchObject({ amount: 4500, counterpartyAccountNumber: '12345678903' });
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
