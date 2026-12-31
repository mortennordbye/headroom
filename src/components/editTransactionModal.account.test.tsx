// @vitest-environment happy-dom
// The other account of a manual transaction in the edit dialog.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { translations } from '../i18n/translations';
import type { DailyTransaction } from '../context/FinanceContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const ctx = {
  t, lang: 'nb', fixedExpenses: [], dailyTransactions: [] as DailyTransaction[], transferRules: [], outlayRules: [], internalTransferIds: new Set<string>(),
  savings: [{ id: 's1', name: 'Buffer', amount: 3000, destinationKind: 'bufferAccount', accountNumber: '12345678903' }], assets: {}, accountLabels: {},
  setDailyTransactions: vi.fn(),
};
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
const { default: EditTransactionModal } = await import('./EditTransactionModal');

let root: Root;
const open = (over: Partial<DailyTransaction>) => {
  const tx = { id: 'm1', date: '2026-12-09', description: 'Flyttet', amount: 100, ...over };
  ctx.dailyTransactions = [tx];
  ctx.setDailyTransactions.mockReset();
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<EditTransactionModal tx={tx} onClose={() => {}} />));
};
const account = () => [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === '12345678903'));
const choose = (value: string) => act(() => { account()!.value = value; account()!.dispatchEvent(new Event('change', { bubbles: true })); });
const save = () => {
  act(() => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  return (ctx.setDailyTransactions.mock.calls[0]?.[0] as DailyTransaction[] | undefined)?.[0];
};
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('the other account of a transaction', () => {
  it('can be picked and removed on a manual row', () => {
    open({});
    expect(account()!.value).toBe('');
    choose('12345678903');
    expect(save()!.counterpartyAccountNumber).toBe('12345678903');
    act(() => root.unmount());
    open({ counterpartyAccountNumber: '12345678903' });
    expect(account()!.value).toBe('12345678903');
    choose('');
    expect(save()!.counterpartyAccountNumber).toBeUndefined();
  });

  it('keeps a number that is no savings account', () => {
    open({ counterpartyAccountNumber: '97100512347' });
    expect(account()!.value).toBe('other');
    expect(save()!.counterpartyAccountNumber).toBe('97100512347');
  });

  it('is not offered on a bank row, which keeps the number from the bank', () => {
    open({ id: 'eb-1', account: 'a:1', counterpartyAccountNumber: '97100512347' });
    expect(account()).toBeUndefined();
    // Filled in from the bank while the dialog was open.
    ctx.dailyTransactions = [{ ...ctx.dailyTransactions[0], counterpartyAccountNumber: '12345678903' }];
    act(() => root.render(<EditTransactionModal tx={{ id: 'eb-1', date: '2026-12-09', description: 'Flyttet', amount: 100, account: 'a:1' }} onClose={() => {}} />));
    expect(save()!.counterpartyAccountNumber).toBe('12345678903');
  });
});
