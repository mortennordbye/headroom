import { describe, expect, it } from 'vitest';
import { budgetBar } from './budgetBar';

describe('budgetBar', () => {
  it('splits the income when there is money left', () => {
    expect(budgetBar({ income: 1000, fixed: 500, saving: 200, spent: 100, left: 200 }))
      .toEqual({ fixed: 50, saving: 20, spent: 10, available: 20, over: null });
  });

  it('is as long as what is used when that is above the income, and marks the part above', () => {
    expect(budgetBar({ income: 1000, fixed: 500, saving: 250, spent: 500, left: -250 }))
      .toEqual({ fixed: 40, saving: 20, spent: 40, available: 0, over: { start: 80, width: 20 } });
  });

  it('marks the part above a plan that is lower than the income, with nothing left', () => {
    const bar = budgetBar({ income: 1000, fixed: 500, saving: 0, spent: 300, left: -100 });
    expect(bar.over).toEqual({ start: 70, width: 10 });
    expect(bar.available).toBe(0);
  });

  it('marks fixed costs above the income before anything is spent', () => {
    expect(budgetBar({ income: 800, fixed: 1000, saving: 0, spent: 0, left: -200 }).over).toEqual({ start: 80, width: 20 });
  });

  it('gives zero widths, never NaN, without income or with a figure that cannot be computed', () => {
    const empty = { fixed: 0, saving: 0, spent: 0, available: 0, over: null };
    expect(budgetBar({ income: 0, fixed: 0, saving: 0, spent: 0, left: 0 })).toEqual(empty);
    expect(budgetBar({ income: NaN, fixed: NaN, saving: 0, spent: 0, left: NaN })).toEqual(empty);
  });
});
