import { describe, it, expect } from 'vitest';
import { yearReview, availableReportYears, reviewMonthIncome, type YearReviewInput } from './yearReview';
import type { DailyTransaction, FixedExpense, Saving } from '../context/FinanceContext';
import { cashflowSavingsForMonth, type CashflowSavings } from './savingsMatch';
import { cashflowRate, monthlyCashflow } from './monthlyCashflow';

const tx = (over: Partial<DailyTransaction>): DailyTransaction => ({
  id: Math.random().toString(36).slice(2),
  date: '2025-03-10',
  description: 'x',
  amount: 0,
  ...over,
});

const baseInput = (over: Partial<YearReviewInput> = {}): YearReviewInput => ({
  transactions: [],
  incomeByMonth: {},
  totalFixedExpenses: 0,
  payslips: {},
  snapshots: {},
  netWorthHistory: {},
  currentNetWorth: 0,
  nowMonthKey: '2026-07',
  ...over,
});

describe('yearReview', () => {
  it('aggregates income, spending, net and savings rate over the year', () => {
    const input = baseInput({
      // full past year 2025
      incomeByMonth: Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`2025-${String(i + 1).padStart(2, '0')}`, 40000]),
      ),
      totalFixedExpenses: 10000,
      transactions: [tx({ date: '2025-03-10', amount: 2000, kind: 'expense' })],
    });
    const r = yearReview(2025, input);
    expect(r.months).toHaveLength(12);
    expect(r.totalIncome).toBe(480000);
    expect(r.totalVariable).toBe(2000);
    expect(r.totalSpending).toBe(10000 * 12 + 2000);
    expect(r.totalNet).toBe(480000 - 122000);
    // Only March has transactions, so the rate covers March alone:
    // (40000 - 12000) / 40000 = 70.
    expect(r.rateMonths).toBe(1);
    expect(r.savingsRate).toBe(70);
  });

  it('leaves months without transactions out of the savings rate', () => {
    const r = yearReview(2025, baseInput({
      incomeByMonth: { '2025-01': 40000, '2025-02': 40000 },
      totalFixedExpenses: (m) => (m <= '2025-02' ? 10000 : 0),
      transactions: [tx({ date: '2025-02-10', amount: 20000, kind: 'expense' })],
    }));
    // January has no transactions: counted, it would add 30 000 kr of saving.
    expect(r.rateMonths).toBe(1);
    expect(r.savingsRate).toBe(25); // (40000 - 30000) / 40000
    expect(cashflowRate(r.totalIncome, r.totalSpending)).toBe(50);
  });

  it('has no savings rate for a year without transactions', () => {
    const r = yearReview(2025, baseInput({ incomeByMonth: { '2025-01': 40000 }, totalFixedExpenses: 10000 }));
    expect(r.rateMonths).toBe(0);
    expect(r.savingsRate).toBeNull();
  });

  it('charges a budgeted bill once when its payment was imported (twice without fixedExpenses)', () => {
    const input = baseInput({
      nowMonthKey: '2025-01',
      totalFixedExpenses: 5000,
      transactions: [tx({ date: '2025-01-05', amount: 5000, kind: 'expense', description: 'husleie AS' })],
    });
    const fixedExpenses = [
      { id: 'e1', name: 'Husleie', amount: 5000, type: 'fixed' as const, match: 'husleie' },
    ];
    expect(yearReview(2025, input).totalSpending).toBe(10000);
    expect(yearReview(2025, { ...input, fixedExpenses }).totalSpending).toBe(5000);
  });

  it('reconciles each month against its own fixed expenses when given per-month resolvers', () => {
    const jan = [{ id: 'e1', name: 'Strøm', amount: 800, type: 'fixed' as const, match: 'stroem' }];
    const feb = [{ id: 'e1', name: 'Strøm', amount: 1000, type: 'fixed' as const, match: 'stroem' }];
    const byMonth: Record<string, typeof jan> = { '2025-01': jan, '2025-02': feb };
    const input = baseInput({
      nowMonthKey: '2025-02',
      totalFixedExpenses: (m: string) => byMonth[m].reduce((s, e) => s + e.amount, 0) + 200,
      fixedExpenses: (m: string) => byMonth[m],
      transactions: [
        tx({ date: '2025-01-05', amount: 700, kind: 'expense', description: 'stroem AS' }),
        tx({ date: '2025-02-05', amount: 1100, kind: 'expense', description: 'stroem AS' }),
      ],
    });
    const r = yearReview(2025, input);
    // Jan: the 800 envelope covers the 700 payment, + 200 savings = 1000.
    // Feb: the 1000 envelope + 100 overspend, + 200 savings = 1300.
    expect(r.monthly.map((row) => row.expenses)).toEqual([1000, 1300]);
    expect(r.totalSpending).toBe(2300);
  });

  it('counts a plan-linked paydown once in money out, like any saving', () => {
    const month = '2025-03';
    const fixed: FixedExpense[] = [
      { id: 'rent', name: 'Fellesutgifter', amount: 17000, type: 'fixed' },
      { id: 'p', name: 'Ekstra nedbetaling', amount: 3000, type: 'fixed', destinationKind: 'mortgage', allocationId: 'm' },
    ];
    const data = {
      savings: [], savingsTargetPercent: 0, savingsMonthOverrides: {}, balanceSnapshots: {}, fixedExpenses: fixed,
      savingsAllocations: [{ id: 'm', percent: 100, destinationKind: 'mortgage' as const }],
      debts: [], housingMode: 'homeowner' as const,
    };
    const r = yearReview(2025, baseInput({
      nowMonthKey: month,
      incomeByMonth: { [month]: 50000 },
      totalFixedExpenses: (m: string) => (m === month ? 20000 : 0),
      fixedExpenses: (m: string) => (m === month ? fixed : []),
      savings: {
        forMonth: (m) => (m === month ? cashflowSavingsForMonth(data, m, month, 50000) : { savings: [], matchable: false }),
        netted: [],
      },
    }));
    const row = r.monthly.find((x) => x.month === month)!;
    // The paydown is saving: once, under saved, and not under spending.
    expect(row.expenses).toBe(17000);
    expect(row.saved).toBe(3000);
    expect(row.net).toBe(30000);
    expect(r.totalSpending).toBe(17000);
    expect(r.totalSaved).toBe(3000);
  });

  it('leaves the imported payment of a plan paydown out of top spending, as it is saved', () => {
    const month = '2025-03';
    const fixed: FixedExpense[] = [
      { id: 'p', name: 'Ekstra nedbetaling', amount: 3000, type: 'fixed', destinationKind: 'mortgage', allocationId: 'm', match: 'ekstra avdrag' },
    ];
    const data = {
      savings: [], savingsTargetPercent: 0, savingsMonthOverrides: {}, balanceSnapshots: {}, fixedExpenses: fixed,
      savingsAllocations: [{ id: 'm', percent: 100, destinationKind: 'mortgage' as const }],
      debts: [], housingMode: 'homeowner' as const,
    };
    const payment = tx({ id: 'pay', date: '2025-03-20', amount: 3000, kind: 'expense', category: 'housing', description: 'Ekstra avdrag boliglån' });
    const shop = tx({ id: 'shop', date: '2025-03-03', amount: 500, kind: 'expense', category: 'groceries', description: 'Kiwi' });
    const r = yearReview(2025, baseInput({
      nowMonthKey: month,
      incomeByMonth: { [month]: 50000 },
      totalFixedExpenses: (m: string) => (m === month ? 3000 : 0),
      fixedExpenses: (m: string) => (m === month ? fixed : []),
      transactions: [payment, shop],
      savings: {
        forMonth: (m) => (m === month ? cashflowSavingsForMonth(data, m, month, 50000) : { savings: [], matchable: false }),
        netted: [],
      },
    }));
    expect(r.totalSaved).toBe(3000);
    expect(r.totalSpending).toBe(500);
    expect(r.topCategories).toEqual([{ category: 'groceries', amount: 500 }]);
  });

  describe('saving is kept apart from spending, as in the cashflow chart', () => {
    const month = '2025-06';
    const buffer: Saving = { id: 's1', name: 'Buffer', amount: 3000, destinationKind: 'savingsAccount' };
    const savings: CashflowSavings = { forMonth: (m) => ({ savings: m === month ? [buffer] : [], matchable: true }), netted: [] };
    const leg = tx({ id: 'leg', date: '2025-06-25', amount: 3000, kind: 'expense', category: 'other', description: 'Til: 1234.56.78901 Buffer' });
    const shop = tx({ id: 'shop', date: '2025-06-03', amount: 500, kind: 'expense', category: 'groceries', description: 'Kiwi' });
    const input = (txs: DailyTransaction[]) => baseInput({
      nowMonthKey: month,
      incomeByMonth: { [month]: 40000 },
      totalFixedExpenses: (m: string) => (m === month ? 10000 : 0),
      transactions: txs,
      savings,
    });

    it('does not count a saving as spending', () => {
      const r = yearReview(2025, input([shop]));
      expect(r.totalSpending).toBe(10500);
      expect(r.totalSaved).toBe(3000);
      expect(r.totalNet).toBe(40000 - 10500 - 3000);
    });

    it('counts a saving matched to its imported outgoing row once, and not in top spending', () => {
      const r = yearReview(2025, input([leg, shop]));
      expect(r.totalSpending).toBe(10500);
      expect(r.totalSaved).toBe(3000);
      expect(r.totalNet).toBe(40000 - 10500 - 3000);
      expect(r.topCategories).toEqual([{ category: 'groceries', amount: 500 }]);
    });

    it('uses the cashflow chart’s savings rate: the share of income not spent', () => {
      const r = yearReview(2025, input([leg, shop]));
      const rows = monthlyCashflow(r.months, [leg, shop], { [month]: 40000 }, 0, (m) => (m === month ? 10000 : 0), undefined, savings);
      // (40000 - 10500) / 40000 = 73.75 → 73.8; the saving counts as kept.
      expect(r.savingsRate).toBe(73.8);
      expect(r.savingsRate).toBe(cashflowRate(r.totalIncome, r.totalSpending));
      expect(r.monthly).toEqual(rows);
    });

    it('reports a 0 rate and no NaN when there is no income', () => {
      const r = yearReview(2025, { ...input([leg, shop]), incomeByMonth: { [month]: 0 } });
      expect(r.savingsRate).toBe(0);
      for (const v of [r.totalIncome, r.totalSpending, r.totalSaved, r.totalNet, r.savingsRate]) {
        expect(Number.isFinite(v)).toBe(true);
      }
      expect(r.monthly.every((row) => Number.isFinite(row.rate) && Number.isFinite(row.net))).toBe(true);
    });
  });

  it('caps the current year at the current month (no future months)', () => {
    const r = yearReview(2026, baseInput({ nowMonthKey: '2026-07' }));
    expect(r.months).toEqual([
      '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07',
    ]);
  });

  it('sums tax from imported payslips and reports coverage', () => {
    const r = yearReview(2025, baseInput({
      payslips: { '2025-01': { tax: 12000 }, '2025-02': { tax: 13000 } },
    }));
    expect(r.taxPaid).toBe(25000);
    expect(r.taxMonths).toBe(2);
  });

  it('computes net-worth change (start = first recorded, end = current when the year is live)', () => {
    const r = yearReview(2026, baseInput({
      nowMonthKey: '2026-07',
      netWorthHistory: { '2026-01': 1000000 },
      currentNetWorth: 1200000,
    }));
    expect(r.netWorthStart).toBe(1000000);
    expect(r.netWorthStartMonth).toBe('2026-01');
    expect(r.netWorthEnd).toBe(1200000);
    expect(r.netWorthChange).toBe(200000);
  });

  it('uses the last recorded value as the end for a past year', () => {
    const r = yearReview(2025, baseInput({
      netWorthHistory: { '2025-01': 800000, '2025-11': 950000 },
      currentNetWorth: 1200000, // must be ignored — 2025 is not the live year
    }));
    expect(r.netWorthStart).toBe(800000);
    expect(r.netWorthEnd).toBe(950000);
    expect(r.netWorthChange).toBe(150000);
  });

  it('returns null net-worth change when there is no recorded data', () => {
    const r = yearReview(2024, baseInput());
    expect(r.netWorthChange).toBeNull();
  });

  it('ranks top spending categories, excludes transfers, respects topN', () => {
    const r = yearReview(2025, baseInput({
      topN: 2,
      transactions: [
        tx({ date: '2025-02-01', amount: 5000, kind: 'expense', category: 'groceries' }),
        tx({ date: '2025-03-01', amount: 9000, kind: 'expense', category: 'housing' }),
        tx({ date: '2025-04-01', amount: 1000, kind: 'expense', category: 'dining' }),
        tx({ date: '2025-05-01', amount: 50000, kind: 'expense', category: 'transfers' }), // excluded
        tx({ date: '2025-06-01', amount: 3000, kind: 'income', category: 'income' }), // not spend
      ],
    }));
    expect(r.topCategories).toEqual([
      { category: 'housing', amount: 9000 },
      { category: 'groceries', amount: 5000 },
    ]);
  });
});

describe('availableReportYears', () => {
  it('collects years from all sources plus the current year, newest first', () => {
    const years = availableReportYears({
      transactions: [tx({ date: '2023-05-01' })],
      payslips: { '2024-02': { tax: 1 } },
      snapshots: {},
      netWorthHistory: { '2022-12': 500000 },
      nowMonthKey: '2026-07',
    });
    expect(years).toEqual([2026, 2024, 2023, 2022]);
  });
});

describe('reviewMonthIncome', () => {
  const estimate = () => 30000;
  it('uses the budget income for the month first', () => {
    expect(reviewMonthIncome(41000, 45000, estimate)).toBe(41000);
    expect(reviewMonthIncome(0, 45000, estimate)).toBe(0);
  });
  it('uses the payslip net when the month has no budget income', () => {
    expect(reviewMonthIncome(undefined, 45000, estimate)).toBe(45000);
  });
  it('falls back to the estimate without a usable payslip', () => {
    expect(reviewMonthIncome(undefined, undefined, estimate)).toBe(30000);
    expect(reviewMonthIncome(undefined, NaN, estimate)).toBe(30000);
  });
});
