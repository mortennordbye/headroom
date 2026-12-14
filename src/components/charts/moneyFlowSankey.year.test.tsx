// The money-flow chart taxes the viewed month with that month's year, as the
// budget's net does: a 2026 month viewed in January 2027 keeps the 2026 figures.
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { translations } from '../../i18n/translations';

vi.mock('../../lib/norwegianTax', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/norwegianTax')>();
  return { ...real, calcTaxByRegion: vi.fn(real.calcTaxByRegion) };
});

const mockCtx = {
  t: translations.nb, region: 'no', grossAnnualIncome: 750_000, customTaxRatePct: 0,
  pension: { ipsAnnualContribution: 0 }, annualMortgageInterest: 0, bsuTaxCredit: 0,
  totalFixedExpenses: 20_000, savingsContributions: 0, plannedMonthlySaving: 5_000, planPaydown: 0,
  formatCurrency: (n: number) => `kr ${Math.round(n)}`,
  salaries: [], jobs: [], currentMonth: new Date('2026-06-15T12:00:00'), holidaySurplusFor: () => 0,
};
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => mockCtx, calcActiveGrossAnnual: () => 0 }));

afterEach(() => { vi.useRealTimers(); });

// The chart reads the date at render, not at import, so the slow import of its
// graph happens here, under the hook's own timeout rather than the test's.
let calcTaxByRegion: typeof import('../../lib/norwegianTax').calcTaxByRegion;
let MoneyFlowSankey: typeof import('./MoneyFlowSankey').default;
beforeAll(async () => {
  ({ calcTaxByRegion } = await import('../../lib/norwegianTax'));
  ({ default: MoneyFlowSankey } = await import('./MoneyFlowSankey'));
}, 30_000);

describe('MoneyFlowSankey tax year', () => {
  it('taxes a 2026 month with the 2026 figures in January 2027', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-15T12:00:00'));
    vi.mocked(calcTaxByRegion).mockClear();
    renderToStaticMarkup(<MoneyFlowSankey />);
    const years = vi.mocked(calcTaxByRegion).mock.calls.map((c) => c[6]);
    expect(years.length).toBeGreaterThan(0);
    expect(years.every((y) => y === 2026)).toBe(true);
  });

  it('taxes with the budget\'s deductions, the BSU credit included', () => {
    vi.mocked(calcTaxByRegion).mockClear();
    Object.assign(mockCtx, { annualMortgageInterest: 40_000, bsuTaxCredit: 2_750 });
    try {
      renderToStaticMarkup(<MoneyFlowSankey />);
    } finally {
      Object.assign(mockCtx, { annualMortgageInterest: 0, bsuTaxCredit: 0 });
    }
    const calls = vi.mocked(calcTaxByRegion).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c[4] === 40_000 && c[5] === 2_750)).toBe(true);
  });
});
