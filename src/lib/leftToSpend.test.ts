import { describe, it, expect } from 'vitest';
import { leftToSpend } from './leftToSpend';
import type { DailyTransaction } from '../context/FinanceContext';

const buy = (date: string, o: Partial<DailyTransaction> = {}): DailyTransaction => ({ id: date, date, description: 'Butikk', amount: 100, ...o });
const base = { plan: 23_730, spent: 9_368, income: 55_000, reserved: 27_300, purchases: [buy('2026-12-02')], monthKey: '2026-12', nowKey: '2026-12', todayDay: 17 };

describe('leftToSpend', () => {
  it('splits what is left over the days left, today included', () => {
    expect(leftToSpend(base)).toEqual({ kind: 'now', recorded: true, plan: 23_730, start: 23_730, spent: 9_368, left: 14_362, daysLeft: 15, perDay: 957, shortfall: 0 });
  });
  it('has one day left on the last day', () => {
    expect(leftToSpend({ ...base, todayDay: 31 })).toMatchObject({ daysLeft: 1, perDay: 14_362 });
  });
  it('has every day left on the first', () => {
    expect(leftToSpend({ ...base, todayDay: 1 })).toMatchObject({ daysLeft: 31, perDay: 463 });
  });
  it('is negative with 0 per day when overspent', () => {
    expect(leftToSpend({ ...base, spent: 25_000 })).toMatchObject({ left: -1_270, perDay: 0 });
  });
  it('has no days in a past month', () => {
    expect(leftToSpend({ ...base, monthKey: '2026-11' })).toMatchObject({ kind: 'past', left: 14_362, daysLeft: 0, perDay: null });
  });
  it('is the plan over all days in a future month and across a new year', () => {
    expect(leftToSpend({ ...base, spent: 0, monthKey: '2027-02' })).toMatchObject({ kind: 'plan', left: 23_730, daysLeft: 28, perDay: 848 });
  });
  it('is the plan over the whole month when no spending is recorded', () => {
    expect(leftToSpend({ ...base, spent: 0, purchases: [] })).toMatchObject({ kind: 'plan', daysLeft: 31, perDay: 765 });
  });
  it('is all over when there is no plan, as in a month without income', () => {
    expect(leftToSpend({ ...base, plan: 0 })).toMatchObject({ plan: 0, left: -9_368, perDay: 0 });
    expect(leftToSpend({ ...base, plan: 0, spent: 0 })).toMatchObject({ left: 0, perDay: 0 });
  });
  it('counts a figure that is not a finite number as 0', () => {
    expect(leftToSpend({ ...base, plan: NaN })).toMatchObject({ plan: 0, left: -9_368, perDay: 0 });
    expect(leftToSpend({ ...base, spent: NaN })).toMatchObject({ spent: 0, left: 23_730 });
    expect(leftToSpend({ ...base, plan: Infinity, spent: NaN })).toMatchObject({ left: 0, perDay: 0 });
  });
  it('counts the days only when a purchase is recorded in the month or the month before', () => {
    const kind = (purchases: DailyTransaction[], monthKey = '2026-12') => leftToSpend({ ...base, spent: 0, purchases, monthKey, nowKey: monthKey }).kind;
    expect(kind([buy('2026-12-01')])).toBe('now');
    expect(kind([buy('2026-11-30')])).toBe('now');
    expect(kind([buy('2026-12-31')], '2027-01')).toBe('now');
    expect(kind([buy('2026-10-31')])).toBe('plan');
    expect(kind([buy('2027-01-02')])).toBe('plan');
    expect(kind([buy('2026-12-01', { kind: 'income' })])).toBe('plan');
  });
  it('says for a past month whether that month itself has a purchase', () => {
    const past = (purchases: DailyTransaction[]) => leftToSpend({ ...base, spent: 0, purchases, monthKey: '2026-11' });
    expect(past([buy('2026-11-03')])).toMatchObject({ kind: 'past', recorded: true });
    expect(past([buy('2026-10-03')])).toMatchObject({ kind: 'past', recorded: false });
  });
  it('gives how much fixed costs and saving are above the income', () => {
    expect(leftToSpend({ ...base, plan: 0, spent: 13_884, reserved: 72_300 })).toMatchObject({ plan: 0, shortfall: 17_300 });
    expect(leftToSpend({ ...base, reserved: 55_000 }).shortfall).toBe(0);
    expect(leftToSpend({ ...base, reserved: NaN }).shortfall).toBe(0);
  });
  it('starts below zero by what the income does not cover, in this month and a past one', () => {
    const short = { ...base, plan: 0, spent: 9_000, income: 40_000, reserved: 43_000 };
    expect(leftToSpend(short)).toMatchObject({ start: -3_000, left: -12_000, perDay: 0 });
    expect(leftToSpend({ ...short, monthKey: '2026-11', purchases: [buy('2026-11-03')] })).toMatchObject({ start: -3_000, left: -12_000 });
    expect(leftToSpend({ ...short, spent: 0 })).toMatchObject({ kind: 'now', start: -3_000, left: -3_000 });
  });
  it('a month with no purchase to count from stays at its plan, 0', () => {
    const short = { ...base, plan: 0, spent: 0, income: 40_000, reserved: 43_000, purchases: [] };
    for (const monthKey of ['2026-11', '2026-12', '2027-02']) expect(leftToSpend({ ...short, monthKey })).toMatchObject({ start: 0, left: 0, shortfall: 3_000 });
  });
});
