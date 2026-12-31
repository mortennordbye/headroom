// @vitest-environment happy-dom
// The fill dialog must not store anything the user has not answered: a month
// with only a total can already hold the debt and only the user's own share.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BalanceSnapshot } from '../context/FinanceContext';
import { translations } from '../i18n/translations';
import { currentMonthKey, addMonthsKey } from '../lib/date';
import { historyRuns, type HistoryStores } from '../lib/historyGaps';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = currentMonthKey();
const back = (n: number) => addMonthsKey(NOW, -n);
const debts = [{ id: 'car', name: 'Billån', type: 'consumer', balance: 100_000, rate: 6, minPayment: 2_500 }];
const snap = (over: object = {}) => ({
  assets: { portfolio: 1_000_000, savingsAccounts: [], bsu: 0, bufferAccount: 0, crypto: 0, houseValue: 0, houseDebt: 0 },
  housingMode: 'homeowner', homeowner: { rente: 5, nedbetalingstid: 20 }, transition: {}, ...over,
}) as unknown as BalanceSnapshot;

const fillHistory = vi.fn();
let historyStores: HistoryStores;
vi.mock('../context/FinanceContext', () => ({
  useFinance: () => ({ t: translations.nb, formatCurrency: (n: number) => `${Math.round(n)} kr`, historyStores, fillHistory }),
  useFinanceSettings: () => ({ lang: 'nb' }),
}));
const { default: HistoryFillModal } = await import('./HistoryFillModal');

const c = translations.nb.historyFill;
let root: Root;
const onClose = vi.fn();
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!;
const click = (label: string) => act(() => { button(label).click(); });
const open = () => act(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(<HistoryFillModal run={historyRuns(historyStores, NOW)[0]} onClose={onClose} />);
});

beforeEach(() => { fillHistory.mockClear(); onClose.mockClear(); });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('HistoryFillModal', () => {
  it('proposes the debt of recorded months and saves the range the user confirmed', () => {
    historyStores = { snapshots: { [back(3)]: snap(), [back(2)]: snap(), [back(1)]: snap({ debts }) }, totals: {}, deductions: {}, live: snap({ debts }), coOwners: undefined };
    open();
    expect(document.body.textContent).toContain('Billån');
    expect(button(c.save).disabled).toBe(false);
    click(c.save);
    expect(fillHistory).toHaveBeenCalledWith(expect.objectContaining({ from: back(3), to: back(2) }));
    expect(onClose).toHaveBeenCalled();
  });

  it('says that a serial loan is taken as serial all the way back, and only then', () => {
    const at = (d: object[]) => ({ snapshots: { [back(2)]: snap(), [back(1)]: snap({ debts: d }) }, totals: {}, deductions: {}, live: snap({ debts: d }), coOwners: undefined }) as HistoryStores;
    historyStores = at(debts);
    open();
    expect(document.body.textContent).toContain('Billån');
    expect(document.body.textContent).not.toContain(translations.nb.historyFill.serialHint);
    act(() => root.unmount());
    historyStores = at([{ ...debts[0], loanType: 'serial' }]);
    open();
    expect(document.body.textContent).toContain(translations.nb.historyFill.serialHint);
  });

  it('cannot save a month with only a total before the question is answered', () => {
    historyStores = { snapshots: { [back(1)]: snap({ debts }) }, totals: { [back(2)]: 900_000 }, deductions: {}, live: snap({ debts }), coOwners: undefined };
    open();
    expect(button(c.save).disabled).toBe(true);
    click(c.yes);
    // The debt is in the total already, so there is no debt to enter.
    expect(document.body.textContent).not.toContain('Billån');
    click(c.save);
    expect(fillHistory).toHaveBeenCalledWith(expect.objectContaining({ totalHasDebt: true }));
  });
});
