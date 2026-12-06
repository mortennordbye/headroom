import { describe, it, expect } from 'vitest';
import {
  resolveAllocation, isCreatableRow, destinationKey, planPaydownTotal, mortgagePlanPaydown, allocationTargetOptions, withMissingTarget,
  paydownTargetOptions, isMissingTarget,
  type SavingsAllocation, type AllocationRow,
} from './savingsAllocation';
import { translations } from '../i18n/translations';
import type { FixedExpense } from '../context/FinanceContext';

const alloc = (percent: number, over: Partial<SavingsAllocation> = {}): SavingsAllocation => ({
  id: `a-${percent}-${over.destinationKind ?? 'portfolio'}-${over.savingsAccountId ?? over.debtId ?? ''}`,
  percent,
  destinationKind: 'portfolio',
  ...over,
});

describe('resolveAllocation', () => {
  it('splits the target by percentage', () => {
    const plan = resolveAllocation(
      [alloc(50), alloc(30, { destinationKind: 'bufferAccount' }), alloc(20, { destinationKind: 'bsu' })],
      10_000,
    );
    expect(plan.rows.map(r => r.amount)).toEqual([5000, 3000, 2000]);
    expect(plan.totalPercent).toBe(100);
    expect(plan.remainder).toBe(0);
  });

  it('sums EXACTLY to the target when the split does not divide evenly', () => {
    // 3 × 33.333…% of 10 000 — independent rounding would give 3333×3 = 9999.
    const plan = resolveAllocation(
      [alloc(100 / 3), alloc(100 / 3, { destinationKind: 'bsu' }), alloc(100 / 3, { destinationKind: 'bufferAccount' })],
      10_000,
    );
    expect(plan.totalAmount).toBe(10_000);
    expect(plan.remainder).toBe(0);
    expect(plan.rows.map(r => r.amount).sort()).toEqual([3333, 3333, 3334]);
  });

  it('reports the unallocated remainder when the percentages fall short of 100', () => {
    const plan = resolveAllocation([alloc(60)], 10_000);
    expect(plan.rows[0].amount).toBe(6000);
    expect(plan.remainder).toBe(4000);
    expect(plan.overAllocated).toBe(false);
  });

  it('flags over-allocation above 100%', () => {
    const plan = resolveAllocation([alloc(70), alloc(50, { destinationKind: 'bsu' })], 10_000);
    expect(plan.totalPercent).toBe(120);
    expect(plan.overAllocated).toBe(true);
    expect(plan.overReason).toBe('percent');
  });

  it('resolves every row to 0 for a non-positive target but keeps the plan', () => {
    const plan = resolveAllocation([alloc(50), alloc(50, { destinationKind: 'bsu' })], 0);
    expect(plan.rows.map(r => r.amount)).toEqual([0, 0]);
    expect(plan.totalPercent).toBe(100);
    expect(plan.remainder).toBe(0);
  });

  it('treats a NaN or negative percent as 0 rather than poisoning the total', () => {
    const plan = resolveAllocation(
      [alloc(NaN), alloc(-10, { destinationKind: 'bsu' }), alloc(40, { destinationKind: 'bufferAccount' })],
      10_000,
    );
    expect(plan.rows.map(r => r.amount)).toEqual([0, 0, 4000]);
    expect(plan.totalPercent).toBe(40);
  });

  it('is empty-safe', () => {
    const plan = resolveAllocation([], 10_000);
    expect(plan).toMatchObject({ rows: [], totalPercent: 0, totalAmount: 0, remainder: 10_000 });
  });
});

describe('isCreatableRow', () => {
  const row = (over: Partial<AllocationRow>): AllocationRow =>
    ({ ...alloc(50), amount: 5000, ...over });

  it('accepts a scalar destination with a positive amount', () => {
    expect(isCreatableRow(row({ destinationKind: 'portfolio' }), [], [])).toBe(true);
  });

  it('rejects a zero-amount row', () => {
    expect(isCreatableRow(row({ amount: 0 }), [], [])).toBe(false);
  });

  it('requires a savings account that still exists', () => {
    const r = row({ destinationKind: 'savingsAccount', savingsAccountId: 'sav-1' });
    expect(isCreatableRow(r, ['sav-1'], [])).toBe(true);
    expect(isCreatableRow(r, ['sav-2'], [])).toBe(false);
  });

  it('requires a debt that still exists', () => {
    const r = row({ destinationKind: 'debt', debtId: 'd-1' });
    expect(isCreatableRow(r, [], ['d-1'])).toBe(true);
    expect(isCreatableRow(r, [], [])).toBe(false);
  });
});

describe('destinationKey', () => {
  it('separates the two id-bearing kinds and collapses the scalars', () => {
    expect(destinationKey({ destinationKind: 'savingsAccount', savingsAccountId: 'a' })).toBe('savingsAccount:a');
    expect(destinationKey({ destinationKind: 'savingsAccount', savingsAccountId: 'b' })).not
      .toBe(destinationKey({ destinationKind: 'savingsAccount', savingsAccountId: 'a' }));
    expect(destinationKey({ destinationKind: 'debt', debtId: 'd1' })).toBe('debt:d1');
    expect(destinationKey({ destinationKind: 'portfolio' })).toBe('portfolio');
  });
});

describe('resolveAllocation — fixed-kroner rows', () => {
  const pctRow = (id: string, percent: number): SavingsAllocation =>
    ({ id, percent, destinationKind: 'portfolio' });
  const krRow = (id: string, amount: number): SavingsAllocation =>
    ({ id, percent: 0, mode: 'amount', amount, destinationKind: 'bufferAccount' });

  it('takes fixed rows off the top and splits only the rest by percent', () => {
    // 10 000 target, 2 000 pinned → the 50% row gets half of the remaining 8 000.
    const plan = resolveAllocation([krRow('a', 2000), pctRow('b', 50)], 10_000);
    expect(plan.rows.map(r => r.amount)).toEqual([2000, 4000]);
    expect(plan.totalAmount).toBe(6000);
    expect(plan.remainder).toBe(4000);
  });

  it('pays a fixed row its exact amount regardless of the percentages', () => {
    const plan = resolveAllocation([krRow('a', 1500), pctRow('b', 100)], 10_000);
    expect(plan.rows[0].amount).toBe(1500);
    expect(plan.rows[1].amount).toBe(8500);
    expect(plan.remainder).toBe(0);
  });

  it('never lets rounding drift a fixed row off its stated amount', () => {
    // Three 33.33% rows over an awkward remainder still leave 777 untouched.
    const plan = resolveAllocation(
      [krRow('a', 777), pctRow('b', 33.33), pctRow('c', 33.33), pctRow('d', 33.34)],
      10_001,
    );
    expect(plan.rows[0].amount).toBe(777);
    expect(plan.rows.slice(1).reduce((s, r) => s + r.amount, 0)).toBe(10_001 - 777);
  });

  it('flags over-allocation when fixed rows alone exceed the target', () => {
    const plan = resolveAllocation([krRow('a', 12_000)], 10_000);
    expect(plan.overAllocated).toBe(true);
    // 'fixed', not 'percent': the percentages are blameless, and telling the
    // user to adjust them points at the wrong control.
    expect(plan.overReason).toBe('fixed');
    expect(plan.rows[0].amount).toBe(12_000);
    expect(plan.remainder).toBe(-2000);
  });

  it('does not flag fixed rows that exactly consume the target', () => {
    const plan = resolveAllocation([krRow('a', 500), krRow('b', 500)], 1000);
    expect(plan.overReason).toBe(null);
    expect(plan.remainder).toBe(0);
  });

  it('still pays fixed rows when the target is zero, and reports the overdraw', () => {
    const plan = resolveAllocation([krRow('a', 500), pctRow('b', 50)], 0);
    expect(plan.rows.map(r => r.amount)).toEqual([500, 0]);
    expect(plan.remainder).toBe(-500);
  });

  it('treats a missing mode as percent, so stored data is unchanged', () => {
    const legacy = resolveAllocation([pctRow('a', 40), pctRow('b', 60)], 10_000);
    expect(legacy.rows.map(r => r.amount)).toEqual([4000, 6000]);
    expect(legacy.overAllocated).toBe(false);
  });

  it('guards a blank or NaN fixed amount as 0 rather than NaN', () => {
    const plan = resolveAllocation(
      [{ id: 'a', percent: 0, mode: 'amount', amount: NaN, destinationKind: 'bsu' }, pctRow('b', 50)],
      10_000,
    );
    expect(plan.rows[0].amount).toBe(0);
    expect(plan.rows[1].amount).toBe(5000);
  });
});

describe('resolveAllocation — rest rows', () => {
  const pctRow = (id: string, percent: number): SavingsAllocation =>
    ({ id, percent, destinationKind: 'portfolio' });
  const krRow = (id: string, amount: number): SavingsAllocation =>
    ({ id, percent: 0, mode: 'amount', amount, destinationKind: 'bufferAccount' });
  const restRow = (id: string): SavingsAllocation =>
    ({ id, percent: 0, mode: 'rest', destinationKind: 'bsu' });

  it('gives the rest row everything the fixed and percent rows leave', () => {
    // The shape from the bug report: two pinned transfers, and the remainder
    // into funds — with no percentage arithmetic asked of the user.
    const plan = resolveAllocation([krRow('a', 500), krRow('b', 500), restRow('c')], 15_552);
    expect(plan.rows.map(r => r.amount)).toEqual([500, 500, 14_552]);
    expect(plan.remainder).toBe(0);
    expect(plan.overReason).toBe(null);
  });

  it('leaves nothing unallocated alongside percentages that fall short', () => {
    const plan = resolveAllocation([pctRow('a', 60), restRow('b')], 10_000);
    expect(plan.rows.map(r => r.amount)).toEqual([6000, 4000]);
    expect(plan.remainder).toBe(0);
  });

  it('takes no percentage of its own, so the total still reads as the percent rows', () => {
    const plan = resolveAllocation([pctRow('a', 40), restRow('b')], 10_000);
    expect(plan.totalPercent).toBe(40);
    expect(plan.overReason).toBe(null);
  });

  it('gets 0 when the percentages already claim everything', () => {
    const plan = resolveAllocation([pctRow('a', 100), restRow('b')], 10_000);
    expect(plan.rows.map(r => r.amount)).toEqual([10_000, 0]);
  });

  it('gets 0 rather than a negative share when the plan is over-allocated', () => {
    const plan = resolveAllocation([pctRow('a', 130), restRow('b')], 10_000);
    expect(plan.rows[1].amount).toBe(0);
    expect(plan.overReason).toBe('percent');
  });

  it('splits evenly between several rest rows, to the exact krone', () => {
    const plan = resolveAllocation([restRow('a'), restRow('b'), restRow('c')], 10_000);
    expect(plan.rows.map(r => r.amount).sort()).toEqual([3333, 3333, 3334]);
    expect(plan.totalAmount).toBe(10_000);
  });

  it('resolves to 0 on a lean month without disturbing the fixed rows', () => {
    const plan = resolveAllocation([krRow('a', 500), restRow('b')], 0);
    expect(plan.rows.map(r => r.amount)).toEqual([500, 0]);
    expect(plan.overReason).toBe('fixed');
  });
});

describe('mortgagePlanPaydown', () => {
  const allocs: SavingsAllocation[] = [
    { id: 'm', percent: 20, destinationKind: 'mortgage' },
    { id: 'd', percent: 10, destinationKind: 'debt', debtId: 'card' },
  ];
  const e = (p: Partial<FixedExpense> & Pick<FixedExpense, 'id' | 'amount'>): FixedExpense => ({ name: p.id, ...p });
  const solo = { balance: 2_000_000, fullBalance: 2_000_000, amortises: true };
  const pm = e({ id: 'pm', amount: 2000, destinationKind: 'mortgage', allocationId: 'm' });

  it('is the plan\'s mortgage paydowns only: not a hand-made instalment, a debt paydown or a paused one', () => {
    expect(mortgagePlanPaydown(solo, [
      pm,
      e({ id: 'instalment', amount: 12000, destinationKind: 'mortgage' }),
      e({ id: 'pd', amount: 500, destinationKind: 'debt', debtId: 'card', allocationId: 'd' }),
      e({ id: 'paused', amount: 900, destinationKind: 'mortgage', allocationId: 'm', automationPaused: true }),
      e({ id: 'bad', amount: NaN, destinationKind: 'mortgage', allocationId: 'm' }),
    ], allocs)).toBe(2000);
  });

  it('is 0 without a plan, a loan that amortises or a balance', () => {
    expect(mortgagePlanPaydown(solo, [pm], undefined)).toBe(0);
    expect(mortgagePlanPaydown(solo, [pm], [])).toBe(0);
    expect(mortgagePlanPaydown({ ...solo, amortises: false }, [pm], allocs)).toBe(0);
    expect(mortgagePlanPaydown({ balance: 0, fullBalance: 0, amortises: true }, [pm], allocs)).toBe(0);
  });

  it('counts a whole payment at the user\'s share and a myShare payment as it is', () => {
    const half = { balance: 1_000_000, fullBalance: 2_000_000, amortises: true };
    expect(mortgagePlanPaydown(half, [pm], allocs)).toBe(1000);
    expect(mortgagePlanPaydown(half, [{ ...pm, mortgagePaymentScope: 'myShare' }], allocs)).toBe(2000);
  });

  it('on the whole loan: a whole payment as it is, a myShare payment grossed up by the share', () => {
    const half = { balance: 1_000_000, fullBalance: 2_000_000, amortises: true };
    expect(mortgagePlanPaydown(half, [pm], allocs, { wholeLoan: true })).toBe(2000);
    expect(mortgagePlanPaydown(half, [{ ...pm, mortgagePaymentScope: 'myShare' }], allocs, { wholeLoan: true })).toBe(4000);
    expect(mortgagePlanPaydown(solo, [pm], allocs, { wholeLoan: true })).toBe(2000);
  });
});

describe('planPaydownTotal', () => {
  const allocs: SavingsAllocation[] = [
    { id: 'm', percent: 20, destinationKind: 'mortgage' },
    { id: 'd', percent: 10, destinationKind: 'debt', debtId: 'card' },
    { id: 'b', percent: 70, destinationKind: 'bsu' },
  ];
  const e = (p: Partial<FixedExpense> & Pick<FixedExpense, 'id' | 'amount'>): FixedExpense => ({ name: p.id, ...p });

  it('sums the loan paydowns the plan created, while their row still governs them', () => {
    expect(planPaydownTotal(allocs, [
      e({ id: 'rent', amount: 10000 }),
      e({ id: 'pm', amount: 2000, destinationKind: 'mortgage', allocationId: 'm' }),
      e({ id: 'pd', amount: 500, destinationKind: 'debt', debtId: 'card', allocationId: 'd' }),
    ])).toBe(2500);
  });

  it('leaves out a paydown set up by hand, one whose row is gone or points elsewhere', () => {
    expect(planPaydownTotal(allocs, [
      e({ id: 'hand', amount: 3000, destinationKind: 'mortgage' }),
      e({ id: 'gone', amount: 700, destinationKind: 'mortgage', allocationId: 'deleted' }),
      e({ id: 'moved', amount: 900, destinationKind: 'mortgage', allocationId: 'b' }),
      e({ id: 'otherDebt', amount: 400, destinationKind: 'debt', debtId: 'loan', allocationId: 'd' }),
    ])).toBe(0);
  });

  it('leaves out a paused paydown and one onto a revolving debt', () => {
    const pm = e({ id: 'pm', amount: 2000, destinationKind: 'mortgage', allocationId: 'm' });
    const pd = e({ id: 'pd', amount: 500, destinationKind: 'debt', debtId: 'card', allocationId: 'd' });
    expect(planPaydownTotal(allocs, [{ ...pm, automationPaused: true }, pd])).toBe(500);
    expect(planPaydownTotal(allocs, [pm, pd], [{ id: 'card', revolving: true }])).toBe(2000);
    expect(planPaydownTotal(allocs, [pm, pd], [{ id: 'card' }])).toBe(2500);
    // A first-time buyer has no mortgage, so the runner moves nothing onto it.
    expect(planPaydownTotal(allocs, [pm, pd], [{ id: 'card' }], 'first_buyer')).toBe(500);
    expect(planPaydownTotal(allocs, [pm, pd], [{ id: 'card' }], 'homeowner')).toBe(2500);
    expect(planPaydownTotal(allocs, [pm, pd], [{ id: 'card' }], 'transitioning')).toBe(2500);
  });

  it('is 0 without a plan and reads a bad amount as 0', () => {
    const linked = e({ id: 'pm', amount: 2000, destinationKind: 'mortgage', allocationId: 'm' });
    expect(planPaydownTotal(undefined, [linked])).toBe(0);
    expect(planPaydownTotal([], [linked])).toBe(0);
    expect(planPaydownTotal(allocs, [{ ...linked, amount: NaN }])).toBe(0);
  });
});

describe('isMissingTarget', () => {
  const lists = { debts: [{ id: 'd1' }], savingsAccounts: [{ id: 's1' }] };
  it('is true for a debt or savings account that is not in its list, or has no id', () => {
    expect(isMissingTarget({ destinationKind: 'debt', debtId: 'gone' }, lists)).toBe(true);
    expect(isMissingTarget({ destinationKind: 'debt' }, lists)).toBe(true);
    expect(isMissingTarget({ destinationKind: 'savingsAccount', savingsAccountId: 'gone' }, lists)).toBe(true);
    expect(isMissingTarget({ destinationKind: 'savingsAccount' }, lists)).toBe(true);
  });
  it('is false for one that exists, a target with no id, or a list not given', () => {
    expect(isMissingTarget({ destinationKind: 'debt', debtId: 'd1' }, lists)).toBe(false);
    expect(isMissingTarget({ destinationKind: 'savingsAccount', savingsAccountId: 's1' }, lists)).toBe(false);
    expect(isMissingTarget({ destinationKind: 'mortgage' }, lists)).toBe(false);
    expect(isMissingTarget({ destinationKind: 'portfolio' }, lists)).toBe(false);
    expect(isMissingTarget({ destinationKind: 'debt', debtId: 'gone' }, {})).toBe(false);
  });
});

describe('allocationTargetOptions and withMissingTarget', () => {
  const t = translations.nb;
  const base = allocationTargetOptions(t, {
    savingsAccounts: [{ id: 's1', name: 'Ferie', balance: 0 }],
    debts: [{ id: 'd1', name: 'Billån' }],
    housingMode: 'homeowner',
    allocations: [alloc(50, { destinationKind: 'debt', debtId: 'gone' })],
  });

  it('lists no option for a deleted target in the shared list', () => {
    expect(base.some(o => o.v === 'debt:gone')).toBe(false);
    expect(base.some(o => o.invalid)).toBe(false);
  });

  it('adds a disabled option for a key no option has, labelled as missing', () => {
    const o = withMissingTarget(base, 'debt:gone', t.savingsAllocation.targetMissing);
    expect(o).toHaveLength(base.length + 1);
    expect(o.at(-1)).toEqual({ v: 'debt:gone', l: t.savingsAllocation.targetMissing, invalid: true });
  });

  it('adds nothing for a key that exists or no key', () => {
    expect(withMissingTarget(base, 'debt:d1', 'x')).toBe(base);
    expect(withMissingTarget(base, 'portfolio', 'x')).toBe(base);
    expect(withMissingTarget(base, undefined, 'x')).toBe(base);
  });
});

describe('paydownTargetOptions', () => {
  const t = translations.nb;
  const debts = [{ id: 'd1', name: 'Billån' }];
  const firstBuyerMortgage = t.expenseDestination.mortgageFirstBuyer;

  it('lists the mortgage and the debts for a homeowner', () => {
    expect(paydownTargetOptions(t, { debts, housingMode: 'homeowner' })).toEqual([
      { v: 'mortgage', l: t.expenseDestination.mortgagePayment },
      { v: 'debt:d1', l: `${t.expenseDestination.debt}: Billån` },
    ]);
  });

  it('keeps a first-time buyer\'s stored mortgage as a disabled option, and lists none otherwise', () => {
    expect(paydownTargetOptions(t, { debts, housingMode: 'first_buyer', stored: 'mortgage' })[0])
      .toEqual({ v: 'mortgage', l: firstBuyerMortgage, invalid: true });
    expect(paydownTargetOptions(t, { debts, housingMode: 'first_buyer', stored: 'debt:d1' }).map(o => o.v)).toEqual(['debt:d1']);
  });

  it('keeps a stored debt that is gone, or has no id, as a disabled missing target', () => {
    for (const stored of ['debt:gone', 'debt:']) {
      const o = paydownTargetOptions(t, { debts, housingMode: 'homeowner', stored });
      expect(o.at(-1)).toEqual({ v: stored, l: t.expenseDestination.targetMissing, invalid: true });
      expect(o.filter(x => x.invalid)).toHaveLength(1);
    }
  });
});

describe('planPaydownRow: a debt that is gone', () => {
  it('is not the plan\'s saving, since the runner moves nothing there', () => {
    const allocs = [alloc(100, { id: 'd', destinationKind: 'debt', debtId: 'gone' })];
    const e = { id: 'p', name: 'P', amount: 500, type: 'fixed', destinationKind: 'debt', debtId: 'gone', allocationId: 'd' } as FixedExpense;
    expect(planPaydownTotal(allocs, [e], [{ id: 'other' }])).toBe(0);
    expect(planPaydownTotal(allocs, [e], [{ id: 'gone' }])).toBe(500);
  });
});
