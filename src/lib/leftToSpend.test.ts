import { describe, it, expect } from 'vitest';
import { leftToSpend } from './leftToSpend';

const base = { plan: 23_730, spent: 9_368, monthKey: '2026-12', nowKey: '2026-12', todayDay: 17 };

describe('leftToSpend', () => {
  it('splits what is left over the days left, today included', () => {
    expect(leftToSpend(base)).toEqual({ kind: 'now', plan: 23_730, spent: 9_368, left: 14_362, daysLeft: 15, perDay: 957 });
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
    expect(leftToSpend({ ...base, spent: 0, tracked: false })).toMatchObject({ kind: 'plan', daysLeft: 31, perDay: 765 });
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
});
