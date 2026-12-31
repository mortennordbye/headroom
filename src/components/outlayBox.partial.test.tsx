// @vitest-environment happy-dom
// The outlay box: a part refund typed by hand next to a payslip line, a settled
// rest that stays in reach, and the checks on the amount field.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DailyTransaction, MonthlyPayslip } from '../context/FinanceContext';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const b = t.budgetPage;
const slip = (...lines: [string, number][]): MonthlyPayslip => ({
  gross: 70_000, net: 50_000, tax: 20_000, base: 70_000, reimbursements: lines.map(([ref, amount]) => ({ ref, amount })),
});
const outlay = (over: Partial<DailyTransaction> = {}): DailyTransaction =>
  ({ id: 'a', date: '2026-11-03', description: 'Hotell', amount: 1000, kind: 'expense', segment: 'outlay', ...over });

const ctx = {
  t, lang: 'nb' as const, labelRules: [], payday: 15, internalTransferIds: new Set<string>(),
  formatCurrency: (n: number) => `${n} kr`,
  payslips: {} as Record<string, MonthlyPayslip>,
  dailyTransactions: [] as DailyTransaction[],
  setDailyTransactions: vi.fn(),
};
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
const { OutlayBox } = await import('./OutlayBox');

let host: HTMLDivElement;
let root: Root;
const setUndo = vi.fn();
const render = () => act(() => root.render(<OutlayBox setUndo={setUndo} key={Math.random()} />));
const show = (rows: DailyTransaction[], payslips: Record<string, MonthlyPayslip> = {}) => {
  ctx.dailyTransactions = rows;
  ctx.payslips = payslips;
  render();
};
const button = (label: string) => [...document.querySelectorAll('button')].find((x) => x.textContent === label);
const click = (label: string) => act(() => button(label)!.click());
const amountField = () => document.querySelector<HTMLInputElement>('input[type=number]')!;
const type = (value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amountField(), value);
  amountField().dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = () => act(() => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
const text = () => document.body.textContent ?? '';
const suggestion = b.outlayLinkSuggested.replace('{name}', 'Hotell');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 20));
  ctx.setDailyTransactions = vi.fn((next: DailyTransaction[]) => { ctx.dailyTransactions = next; });
  setUndo.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('OutlayBox: part refunds', () => {
  it('a part typed by hand that equals a payslip line is that line', () => {
    show([outlay()], { '2026-11': slip(['1-2026', 300]) });
    expect(text()).toContain(suggestion);
    click(b.outlayPartial);
    type('300');
    submit();
    expect(ctx.dailyTransactions[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual', ref: '1-2026', amount: 300 });
    render();
    expect(text()).not.toContain('1-2026');
    expect(button(b.outlayLinkAction)).toBeUndefined();
  });

  it('says so when the amount typed is already recorded for that salary', () => {
    show([outlay({ outlayRefund: { month: '2026-11', source: 'manual', ref: '1-2026', amount: 300 } })], { '2026-11': slip(['1-2026', 300]) });
    click(b.outlayPartial);
    type('200');
    expect(text()).not.toContain(b.outlayPartialSame.replace('{amount}', '300 kr'));
    type('300');
    expect(text()).toContain(b.outlayPartialSame.replace('{amount}', '300 kr'));
  });

  it('suggests no purchase made after the payslip', () => {
    show([outlay({ date: '2026-11-17' })], { '2026-11': slip(['1-2026', 300]) });
    expect(text()).toContain('1-2026');
    expect(text()).not.toContain(suggestion);
    // The slip's own pay date wins over the payday setting.
    show([outlay({ date: '2026-11-14' })], { '2026-11': { ...slip(['1-2026', 300]), payDate: '2026-11-13' } });
    expect(text()).not.toContain(suggestion);
    show([outlay({ date: '2026-11-13' })], { '2026-11': { ...slip(['1-2026', 300]), payDate: '2026-11-13' } });
    expect(text()).toContain(suggestion);
  });

  it.each(['0', '0.001', '0.004'])('refuses %s kr, also with the rest settled', (value) => {
    show([outlay()]);
    click(b.outlayPartial);
    type(value);
    act(() => document.querySelector<HTMLInputElement>('form input[type=checkbox]')!.click());
    submit();
    expect(text()).toContain(b.outlayPartialTooSmall);
    expect(ctx.setDailyTransactions).not.toHaveBeenCalled();
    expect(setUndo).not.toHaveBeenCalled();
  });

  it('the error goes when the amount changes, and comes back for a new wrong one', () => {
    show([outlay()]);
    click(b.outlayPartial);
    type('5000');
    submit();
    expect(text()).toContain(b.outlayPartialTooMuch);
    type('600');
    expect(text()).not.toContain(b.outlayPartialTooMuch);
    type('6000');
    submit();
    expect(text()).toContain(b.outlayPartialTooMuch);
  });

  it('a rest settled long after the refund stays in reach, and can still be refunded', () => {
    vi.setSystemTime(new Date(2026, 11, 20));
    show([outlay({ date: '2026-09-01', outlayRefund: { month: '2026-09', source: 'manual', amount: 600 } })]);
    click(b.outlaySettle);
    render();
    expect(text()).toContain(b.outlayOwnShare.replace('{amount}', '400 kr'));
    vi.setSystemTime(new Date(2027, 2, 20));
    render();
    click(b.outlayUndoSettle);
    render();
    click(b.outlayMarkAll);
    expect(ctx.dailyTransactions[0].outlayRefund).toEqual({
      month: '2027-03', source: 'manual', earlier: [{ month: '2026-09', source: 'manual', amount: 600 }],
    });
  });
});
