// @vitest-environment happy-dom
// The Budget page's fixed-expenses card and savings card, through the real
// FinanceProvider: what the user can do in them, and what a past month locks.
// The page is rendered as a whole, so the tests don't depend on which file a card is in.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import {
  FinanceProvider, useFinance, type Assets, type BalanceSnapshot, type DailyTransaction, type Debt, type FixedExpense, type Saving,
} from '../context/FinanceContext';
import { translations } from '../i18n/translations';
import { ONBOARDING_TOPICS } from '../lib/onboarding';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The page's other sections have their own tests.
vi.mock('../components/SmartRecommendations', () => ({ default: () => null }));
vi.mock('../components/BudgetDistributionChart', () => ({ default: () => null }));
vi.mock('../components/FunBudget', () => ({ default: () => null }));
vi.mock('./budget/TransactionLog', () => ({ TransactionLog: () => null }));
vi.mock('../components/charts/SavingsRateChart', () => ({ default: () => null }));
vi.mock('../components/charts/SpendingHeatmap', () => ({ default: () => null }));
vi.mock('../components/charts/CategoryTrendChart', () => ({ default: () => null }));
vi.mock('../components/SpendVsPlan', () => ({ default: () => null }));
vi.mock('../components/CategoryBreakdown', () => ({ CategoryBreakdown: () => null }));
vi.mock('../components/CategoryBudgets', () => ({ CategoryBudgets: () => null }));
vi.mock('../components/MonthlyAccountSpend', () => ({ MonthlyAccountSpend: () => null }));
vi.mock('../components/OutlayBox', () => ({ OutlayBox: () => null }));

const { default: BudgetPage } = await import('./BudgetPage');

const t = translations.nb;
const NOW = '2026-12';

const LOAN: Debt = { id: 'loan', name: 'Billån', type: 'consumer', balance: 100_000, rate: 12, minPayment: 3000, loanType: 'serial' };
const EXPENSES: FixedExpense[] = [
  { id: 'rent', name: 'Husleie', amount: 9000, type: 'fixed' },
  { id: 'loanpay', name: 'Avdrag', amount: 3000, type: 'fixed', destinationKind: 'debt', debtId: 'loan', followsLoan: true, lastPostedMonth: NOW },
  { id: 'food', name: 'Mat', amount: 5000, type: 'variable', category: 'groceries' },
  { id: 'gym', name: 'Trening', amount: 600, type: 'subscription' },
];
const SAVINGS: Saving[] = [
  { id: 'fund', name: 'Fond', amount: 2000, destinationKind: 'portfolio', lastPostedMonth: NOW },
  { id: 'trip', name: 'Tur', amount: 500, destinationKind: 'savingsAccount', savingsAccountId: 'acc', lastPostedMonth: NOW },
  { id: 'gone', name: 'Gammel', amount: 100, destinationKind: 'savingsAccount', savingsAccountId: 'none', lastPostedMonth: NOW },
  { id: 'share', name: 'Andel', amount: 0, mode: 'percent', percent: 10, destinationKind: 'bufferAccount', paused: true, lastPostedMonth: NOW },
];
const spend = (id: string, amount: number, o: Partial<DailyTransaction> = {}): DailyTransaction =>
  ({ id, date: `${NOW}-03`, description: 'Butikk', amount, kind: 'expense', category: 'groceries', ...o });

let latest: ReturnType<typeof useFinance> | null = null;
function Probe() {
  const ctx = useFinance();
  useEffect(() => { latest = ctx; });
  return null;
}

let host: HTMLDivElement;
let root: Root;

const clean = (s: string | null | undefined) => (s ?? '').replace(/[\s\u00a0\u202f]+/g, ' ').trim();
/** The card with this heading. */
const card = (title: string) => {
  const heading = [...host.querySelectorAll('[class*="lg:col-span-"]')].find(c => clean(c.firstElementChild?.textContent) === title);
  if (!heading) throw new Error(`no card "${title}"`);
  return heading as HTMLElement;
};
const expenses = () => card(t.fixedCosts);
const savings = () => card(t.budgetPage.savingsCardTitle);
const text = (el: Element) => clean(el.textContent);
const kr = (n: number) => clean(latest!.formatCurrency(n));
/** Without decimals, as the savings card shows it. */
const wholeKr = (n: number) => clean(latest!.formatCurrencyShort(n));
/** A row: the innermost list row that holds the name. */
const row = (scope: HTMLElement, name: string) => {
  const r = [...scope.querySelectorAll('div.py-4')].find(el => text(el).includes(name));
  if (!r) throw new Error(`no row "${name}"`);
  return r as HTMLElement;
};
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string, scope: ParentNode = document) => {
  const b = [...scope.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === name || clean(el.textContent) === name);
  if (!b) throw new Error(`no button "${name}"`);
  return b;
};
const click = (name: string, scope?: ParentNode) => act(() => { button(name, scope).click(); });
const type = (input: Element, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const input = (i: number) => dialog()!.querySelectorAll('input')[i];
const load = (data: Parameters<ReturnType<typeof useFinance>['importAll']>[0]) => act(() => latest!.importAll(data));
const showMonth = (month: string) => act(() => latest!.setCurrentMonth(new Date(`${month}-01T00:00:00`)));
const labels = (scope: HTMLElement) => [...scope.querySelectorAll('button')].map(b => b.getAttribute('aria-label') ?? clean(b.textContent));

const DATA = {
  lang: 'nb' as const,
  monthlyIncomes: { '2026-11': 40_000, [NOW]: 40_000 },
  fixedExpenses: EXPENSES,
  savings: SAVINGS,
  debts: [LOAN],
  savingsAllocations: [],
  savingsTargetPercent: 20,
  goals: [{ id: 'g', name: 'Japan', target: 50_000, source: 'savingsAccount' as const, savingsAccountId: 'acc' }],
  dailyTransactions: [] as DailyTransaction[],
  assets: undefined as Assets | undefined,
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${NOW}-15T12:00:00`));
  // Never unstubbed: the provider retries its load on a timer, which can outlive the test.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<MemoryRouter><FinanceProvider><Probe /><BudgetPage /></FinanceProvider></MemoryRouter>);
    await Promise.resolve();
  });
  DATA.assets = { ...latest!.assets, savingsAccounts: [{ id: 'acc', name: 'Reisekonto', balance: 12_000 }] };
  load(DATA);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  latest = null;
});

describe('the fixed-expenses card', () => {
  it('is the card the onboarding tour points at', () => {
    const { target } = ONBOARDING_TOPICS.find(topic => topic.id === 'fixedExpenses')!;
    expect(host.querySelector(`[data-tour="${target}"]`)).toBe(expenses());
  });

  it('groups the rows by type, in tab order, with the total', () => {
    expect(labels(expenses())).toEqual([
      `${t.add} — ${t.fixedCosts}`,
      ...['Husleie', 'Avdrag', 'Mat', 'Trening'].flatMap(n => [`${t.edit} — ${n}`, `${t.edit} — ${n}`, `${t.delete} — ${n}`]),
    ]);
    const all = text(expenses());
    const at = (['fixed', 'variable', 'subscription'] as const).map(type => all.indexOf(t.expenseType[type]));
    expect(at.every(i => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(all).not.toContain(t.expenseType.insurance);
    expect(all).toContain(`${t.aggregate}${kr(17_600)}`);
    expect(all).toContain(t.debtServiceMonthly);
  });

  it('adds an expense', () => {
    click(`${t.edit} — Husleie`, expenses());
    expect(document.activeElement).not.toBe(input(0));
    click(t.cancel, dialog()!);
    click(`${t.add} — ${t.fixedCosts}`);
    expect(document.activeElement).toBe(input(0)); // the name, only for a new one
    type(input(0), 'Internett');
    type(input(1), '499');
    click(t.expenseDialog.save);
    expect(dialog()).toBeNull();
    expect(latest!.fixedExpenses).toHaveLength(5);
    expect(latest!.fixedExpenses.at(-1)).toMatchObject({ name: 'Internett', amount: 499, type: 'fixed' });
    expect(text(row(expenses(), 'Internett'))).toContain(kr(499));
  });

  it('edits an expense from its name and from its amount, and marks the amount as set', () => {
    for (const [i, amount] of [[0, 9500], [1, 9700]] as const) {
      act(() => { row(expenses(), 'Husleie').querySelectorAll('button')[i].click(); });
      expect(input(0).value).toBe('Husleie');
      type(input(1), String(amount));
      click(t.expenseDialog.save);
      expect(latest!.fixedExpenses.find(e => e.id === 'rent')).toMatchObject({ name: 'Husleie', amount });
    }
    expect(latest!.fixedExpenses.map(e => e.id)).toEqual(EXPENSES.map(e => e.id));
    expect('fixedExpenses.rent.amount' in latest!.touched).toBe(true);
  });

  it('closes the dialog without a change, and gives the focus back to the row', () => {
    const name = button(`${t.edit} — Husleie`, expenses());
    act(() => { name.focus(); name.click(); });
    type(input(0), 'Noe annet');
    click(t.cancel, dialog()!);
    expect(dialog()).toBeNull();
    expect(latest!.fixedExpenses).toEqual(EXPENSES);
    expect(document.activeElement).toBe(name);
  });

  it('saves on the live list, not on the one from when the dialog opened', () => {
    click(`${t.edit} — Avdrag`, expenses());
    // A posting and another client, while the dialog is open.
    load({ ...DATA, fixedExpenses: [
      ...EXPENSES.map(e => (e.id === 'loanpay' ? { ...e, amount: 2980, lastPostedMonth: '2027-01' } : e.id === 'gym' ? { ...e, amount: 700 } : e)),
      { id: 'new', name: 'Avis', amount: 50, type: 'subscription' },
    ] });
    type(input(0), 'Avdrag bil');
    click(t.expenseDialog.save);
    const saved = Object.fromEntries(latest!.fixedExpenses.map(e => [e.id, e]));
    expect(saved.loanpay).toMatchObject({ name: 'Avdrag bil', amount: 2980, lastPostedMonth: '2027-01', followsLoan: true });
    expect(saved.gym.amount).toBe(700);
    expect(saved.new.name).toBe('Avis');
  });

  it('keeps the fields the dialog does not send, as they are when it saves', () => {
    const linked = (allocationId: string) => ({ ...DATA, fixedExpenses: EXPENSES.map(e => (e.id === 'loanpay' ? { ...e, allocationId } : e)) });
    const rename = (from: string, to: string, meanwhile?: () => void) => {
      click(`${t.edit} — ${from}`, expenses());
      meanwhile?.();
      type(input(0), to);
      click(t.expenseDialog.save);
      return latest!.fixedExpenses.find(e => e.id === 'loanpay')!;
    };
    load(linked('al'));
    expect(rename('Avdrag', 'Avdrag bil')).toMatchObject({ name: 'Avdrag bil', allocationId: 'al' });
    load(linked('al'));
    expect(rename('Avdrag', 'Avdrag bil', () => load(linked('al2')))).toMatchObject({ name: 'Avdrag bil', allocationId: 'al2' });
  });

  it('gives every expense of a shared envelope the same rollover choice', () => {
    load({ ...DATA, fixedExpenses: [...EXPENSES, { id: 'food2', name: 'Kiosk', amount: 1000, type: 'variable', category: 'groceries' }] });
    for (const on of [true, undefined]) {
      click(`${t.edit} — Mat`, expenses());
      act(() => { dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
      click(t.expenseDialog.save);
      const saved = Object.fromEntries(latest!.fixedExpenses.map(e => [e.id, e.rollover]));
      expect(saved).toEqual({ rent: undefined, loanpay: undefined, food: on, gym: undefined, food2: on });
    }
  });

  it('pauses a paydown', () => {
    click(`${t.edit} — Avdrag`, expenses());
    act(() => { dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    click(t.expenseDialog.save);
    expect(latest!.fixedExpenses.find(e => e.id === 'loanpay')!.automationPaused).toBe(true);
  });

  it('lets an expense follow a serial loan, and names the loan on the row', () => {
    load({ ...DATA, fixedExpenses: EXPENSES.filter(e => e.id !== 'loanpay') });
    click(`${t.edit} — Husleie`, expenses());
    act(() => { [...dialog()!.querySelectorAll('button')].find(b => clean(b.textContent).startsWith(t.expenseDialog.flowDebt))!.click(); });
    const target = dialog()!.querySelector<HTMLSelectElement>('select')!;
    act(() => { target.value = 'debt:loan'; target.dispatchEvent(new Event('change', { bubbles: true })); });
    click(t.expenseDialog.save);
    expect(latest!.fixedExpenses.find(e => e.id === 'rent')).toMatchObject({ destinationKind: 'debt', debtId: 'loan', followsLoan: true });
    expect(text(row(expenses(), 'Husleie'))).toContain(`${t.expenseDestination.debt}: Billån · ${t.budgetPage.followsLoan}`);
  });

  it('says so when the loan of a paydown is gone', () => {
    load({ ...DATA, debts: [] });
    expect(text(row(expenses(), 'Avdrag'))).toContain(t.expenseDestination.targetMissing);
  });

  it('deletes only after the confirm', () => {
    click(`${t.delete} — Trening`, expenses());
    expect(text(dialog()!)).toContain(t.confirmDeleteExpenseMsg);
    click(t.cancel, dialog()!);
    expect(latest!.fixedExpenses).toHaveLength(4);
    click(`${t.delete} — Trening`, expenses());
    click(t.delete, dialog()!);
    expect(dialog()).toBeNull();
    expect(latest!.fixedExpenses.map(e => e.id)).toEqual(['rent', 'loanpay', 'food']);
    expect(latest!.savings).toHaveLength(4);
  });

  it('shows what is left of an envelope, what is over, and one bar for a shared one', () => {
    expect(expenses().querySelector('.h-\\[3px\\]')).toBeNull(); // nothing spent yet
    load({ ...DATA, dailyTransactions: [spend('a', 2000)] });
    expect(text(row(expenses(), 'Mat'))).toContain(`${kr(2000)} / ${kr(5000)}${kr(3000)} ${t.envelopeLeft}`);
    load({ ...DATA, dailyTransactions: [spend('a', 5600)] });
    expect(text(row(expenses(), 'Mat'))).toContain(`${kr(5600)} / ${kr(5000)}${kr(600)} ${t.envelopeOver}`);
    expect(row(expenses(), 'Mat').querySelector('span[aria-hidden].bg-\\[var\\(--rust\\)\\]')).not.toBeNull();
    load({ ...DATA, dailyTransactions: [spend('a', 5600)], fixedExpenses: [...EXPENSES, { id: 'food2', name: 'Kiosk', amount: 1000, type: 'variable', category: 'groceries' }] });
    expect(text(row(expenses(), 'Mat'))).toContain(`${kr(5600)} / ${kr(6000)}`);
    expect(text(row(expenses(), 'Kiosk'))).toBe(`Kiosk${kr(1000)}`);
  });

  it('shows the room a rollover envelope carried in', () => {
    load({ ...DATA, fixedExpenses: EXPENSES.map(e => (e.id === 'food' ? { ...e, rollover: true } : e)),
      dailyTransactions: [spend('nov', 4000, { date: '2026-11-03' }), spend('a', 2000)],
      balanceSnapshots: { '2026-11': { ...latest!.liveBalanceSnapshot, v: 3, fixedExpenses: EXPENSES, savings: [] } } });
    expect(text(row(expenses(), 'Mat'))).toContain(t.envelopeCarried.replace('{amount}', kr(1000)));
  });

  it('links or hides an expense that looks double-counted', () => {
    const unlinked = { ...DATA, dailyTransactions: [spend('a', 2000)], fixedExpenses: EXPENSES.map(e => (e.id === 'food' ? { ...e, category: undefined } : e)) };
    load(unlinked);
    expect(text(expenses())).toContain(t.envelopeSuggestTitle);
    click(t.envelopeSuggestLink, expenses());
    expect(latest!.fixedExpenses.find(e => e.id === 'food')!.category).toBe('groceries');
    expect(text(expenses())).not.toContain(t.envelopeSuggestTitle);
    load(unlinked);
    click(t.envelopeSuggestDismiss, expenses());
    expect(latest!.dismissedLinkSuggestions).toEqual(['food']);
    expect(text(expenses())).not.toContain(t.envelopeSuggestTitle);
  });

  it('makes a fixed expense of a recurring payment, or hides it', () => {
    const recurring = { ...DATA, dailyTransactions: ['2026-09', '2026-10', '2026-11', NOW].map((m, i) =>
      spend(`r${i}`, 199, { date: `${m}-05`, description: 'Strømmetjeneste', category: 'subscriptions' })) };
    load(recurring);
    expect(text(expenses())).toContain(t.recurringSuggestTitle);
    click(t.envelopeSuggestDismiss, expenses());
    expect(latest!.dismissedRecurringSuggestions).toHaveLength(1);
    expect(latest!.fixedExpenses).toHaveLength(4);
    expect(text(expenses())).not.toContain(t.recurringSuggestTitle);
    load({ ...recurring, dismissedRecurringSuggestions: [] });
    expect(text(expenses())).toContain(t.recurringSuggestTitle);
    click(t.recurringSuggestAction, expenses());
    expect(latest!.fixedExpenses.at(-1)).toMatchObject({ amount: 199, type: 'fixed', category: 'subscriptions' });
    expect(latest!.fixedExpenses.at(-1)!.match).toBeTruthy();
    expect(text(expenses())).not.toContain(t.recurringSuggestTitle);
  });

  it('takes a paydown of the savings plan out of the total and says so', () => {
    load({ ...DATA,
      savingsAllocations: [{ id: 'al', percent: 0, mode: 'amount', amount: 1500, destinationKind: 'debt', debtId: 'loan' }],
      fixedExpenses: [...EXPENSES, { id: 'extra', name: 'Ekstra', amount: 1500, type: 'fixed', destinationKind: 'debt', debtId: 'loan', allocationId: 'al', lastPostedMonth: NOW }] });
    expect(text(expenses())).toContain(`${t.aggregate}${kr(17_600)}${t.budgetPage.planPaydownAsSaving}${kr(1500)}`);
    // The target is 20 % of 40 000 - 17 600: the paydown is not a cost there either.
    expect(text(savings())).toContain(`${t.budgetPage.savingsTargetLabel}20 %${wholeKr(4480)}`);
    // Counted as automated saving in the other card: 2000 + 500 + 1500.
    expect(text(savings())).toContain(`${t.budgetPage.savingsAutomated}${wholeKr(4000)}`);
  });
});

describe('the savings card', () => {
  it('lists the savings in tab order with target, automated part and total', () => {
    expect(labels(savings())).toEqual([
      `${t.add} — ${t.budgetPage.savingsCardTitle}`,
      `${t.savingsAllocation.title} →`,
      ...['Fond', 'Tur', 'Gammel', 'Andel'].flatMap(n => [`${t.edit} — ${n}`, `${t.edit} — ${n}`, `${t.delete} — ${n}`]),
    ]);
    // 20 % of 40 000 - 17 600. The paused saving and the one without an account move nothing.
    expect(text(savings())).toContain(`${t.budgetPage.savingsTargetLabel}20 %${wholeKr(4480)}`);
    expect(text(savings())).toContain(`${t.budgetPage.savingsAutomated}${wholeKr(2500)}${t.budgetPage.savingsRemaining}${wholeKr(1980)}`);
    expect(text(savings())).toContain(`${t.aggregate}${wholeKr(2500)}`);
  });

  it('says where each saving goes, and its state', () => {
    expect(text(row(savings(), 'Fond'))).toContain(t.expenseDestination.portfolio);
    const trip = text(row(savings(), 'Tur'));
    expect(trip).toContain(t.budgetPage.savingGoalPot.replace('{goal}', 'Japan'));
    expect(trip).toContain(`(${t.expenseDestination.savings}: Reisekonto)`);
    expect(trip).toContain(clean(latest!.formatCurrencyShort(12_000)));
    expect(text(row(savings(), 'Gammel'))).toContain(t.budgetPage.savingAccountMissing);
    const share = text(row(savings(), 'Andel'));
    expect(share).toContain(t.budgetPage.savingsFollowsIncome.replace('{percent}', '10 %'));
    expect(share).toContain(t.expenseDestination.pausedLabel);
  });

  it('adds a saving', () => {
    click(`${t.edit} — Fond`, savings());
    expect(document.activeElement).not.toBe(input(0));
    click(t.cancel, dialog()!);
    click(`${t.add} — ${t.budgetPage.savingsCardTitle}`);
    expect(document.activeElement).toBe(input(0)); // the name, only for a new one
    type(input(0), 'Nødpott');
    type(input(1), '750');
    click(t.savingDialog.save);
    expect(dialog()).toBeNull();
    expect(latest!.savings.at(-1)).toMatchObject({ name: 'Nødpott', amount: 750, destinationKind: 'bufferAccount', lastPostedMonth: NOW });
    expect(text(row(savings(), 'Nødpott'))).toContain(wholeKr(750));
  });

  it('edits and pauses a saving on the live list, not on the one from when the dialog opened', () => {
    act(() => { row(savings(), 'Fond').querySelectorAll('button')[1].click(); });
    load({ ...DATA, savings: SAVINGS.map(s => (s.id === 'fund' ? { ...s, lastPostedMonth: '2027-01', postedAmount: 1234 } : s.id === 'trip' ? { ...s, amount: 600 } : s)) });
    type(input(1), '2500');
    act(() => { dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    click(t.savingDialog.save);
    const saved = Object.fromEntries(latest!.savings.map(s => [s.id, s]));
    expect(saved.fund).toMatchObject({ amount: 2500, paused: true, lastPostedMonth: '2027-01', postedAmount: 1234 });
    expect(saved.trip.amount).toBe(600);
    expect(text(row(savings(), 'Fond'))).toContain(t.expenseDestination.pausedLabel);
  });

  it('keeps the fields the dialog does not send, as they are when it saves', () => {
    const linked = (allocationId: string) => ({ ...DATA, savings: SAVINGS.map(s => (s.id === 'fund' ? { ...s, allocationId } : s)) });
    for (const now of ['al', 'al2']) {
      load(linked('al'));
      click(`${t.edit} — Fond`, savings());
      load(linked(now));
      type(input(1), '2500');
      click(t.savingDialog.save);
      expect(latest!.savings.find(s => s.id === 'fund')).toMatchObject({ amount: 2500, allocationId: now });
    }
  });

  it('deletes only after the confirm, and gives the focus back on cancel', () => {
    const del = button(`${t.delete} — Tur`, savings());
    act(() => { del.focus(); del.click(); });
    expect(text(dialog()!)).toContain(t.budgetPage.confirmDeleteSaving);
    click(t.cancel, dialog()!);
    expect(latest!.savings).toHaveLength(4);
    expect(document.activeElement).toBe(del);
    act(() => del.click());
    click(t.delete, dialog()!);
    expect(dialog()).toBeNull();
    expect(latest!.savings.map(s => s.id)).toEqual(['fund', 'gone', 'share']);
    expect(latest!.fixedExpenses).toHaveLength(4);
  });

  it('opens the allocation of the target in a dialog', () => {
    click(`${t.savingsAllocation.title} →`, savings());
    expect(clean(dialog()!.querySelector('h3')!.textContent)).toBe(t.budgetPage.savingsCardTitle);
    click(t.onboarding.close, dialog()!);
    expect(dialog()).toBeNull();
  });

  it('says when there are no savings', () => {
    load({ ...DATA, savings: [] });
    expect(text(savings())).toContain(t.budgetPage.savingsCardEmpty);
    expect(text(savings())).not.toContain(t.aggregate);
  });
});

describe('a past month', () => {
  it('is read-only and says that nothing is recorded', () => {
    showMonth('2026-11');
    expect(labels(expenses())).toEqual([]);
    expect(labels(savings())).toEqual([]);
    expect(text(expenses())).toContain(t.fixedExpensesNotRecorded);
    expect(text(row(expenses(), 'Husleie'))).toBe(`Husleie${kr(9000)}`);
    expect(text(row(savings(), 'Fond'))).toContain(wholeKr(2000));
  });

  it('shows the month\'s recorded rows, target base and balances', () => {
    const c = latest!;
    const snapshot: BalanceSnapshot = {
      ...c.liveBalanceSnapshot, v: 3,
      assets: { ...c.assets, savingsAccounts: [{ id: 'acc', name: 'Reisekonto', balance: 8_000 }] },
      fixedExpenses: [{ id: 'rent', name: 'Husleie', amount: 8000, type: 'fixed' }],
      savings: [{ ...SAVINGS[1], amount: 400 }],
      debts: [{ ...LOAN, minPayment: 2345, loanType: undefined }],
    };
    load({ ...DATA, balanceSnapshots: { '2026-11': snapshot } });
    showMonth('2026-11');
    expect(text(expenses())).toContain(t.fixedExpensesRecorded);
    expect(text(expenses())).toContain(`${t.aggregate}${kr(8000)}`);
    expect(text(expenses())).not.toContain('Mat');
    expect(text(expenses())).toContain(`${t.debtServiceMonthly}${kr(2345)}`);
    expect(text(row(savings(), 'Tur'))).toContain(wholeKr(400));
    expect(text(row(savings(), 'Tur'))).toContain(clean(c.formatCurrencyShort(8_000)));
    expect(text(savings())).toContain(wholeKr(6400)); // 20 % of 40 000 - 8 000
  });

  it('shows no suggestions, and the buttons come back in the current month', () => {
    load({ ...DATA, dailyTransactions: [spend('a', 900, { date: '2026-11-04' })], fixedExpenses: EXPENSES.map(e => (e.id === 'food' ? { ...e, category: undefined } : e)) });
    showMonth('2026-11');
    expect(text(expenses())).not.toContain(t.envelopeSuggestTitle);
    showMonth(NOW);
    expect(labels(expenses())).toContain(`${t.add} — ${t.fixedCosts}`);
    expect(labels(savings())).toContain(`${t.add} — ${t.budgetPage.savingsCardTitle}`);
  });
});

it('marks a starter expense that still has its example amount', async () => {
  // The mark waits for the stored data, so this page's load succeeds.
  act(() => root.unmount());
  vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/data' ? Promise.resolve(new Response('{"onboardingCompleted":true}')) : Promise.reject(new Error('offline')))));
  root = createRoot(host);
  act(() => { root.render(<MemoryRouter><FinanceProvider><Probe /><BudgetPage /></FinanceProvider></MemoryRouter>); });
  await vi.waitFor(() => expect(latest!.dataReady).toBe(true));
  load({ ...DATA, fixedExpenses: [{ id: '1', name: 'Huslån', amount: 12_000, type: 'fixed' }, { id: '4', name: 'Strøm', amount: 1500, type: 'fixed' }] });
  expect(text(row(expenses(), 'Huslån'))).toContain(t.provenance.example);
  expect(text(row(expenses(), 'Strøm'))).not.toContain(t.provenance.example);
});
