// The money-flow chart taxes the viewed month with that month's year, as the
// budget's net does: a 2026 month viewed in January 2027 keeps the 2026 figures.
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { translations } from '../../i18n/translations';

vi.mock('../../lib/norwegianTax', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/norwegianTax')>();
  return { ...real, calcTaxByRegion: vi.fn(real.calcTaxByRegion) };
});

// The data the chart hands to Recharts, which draws nothing without a size.
const sankey = vi.hoisted(() => ({ data: null as null | { nodes: { name: string }[]; links: { source: number; target: number; value: number }[] } }));
vi.mock('recharts', async (importOriginal) => ({
  ...await importOriginal<typeof import('recharts')>(),
  Sankey: ({ data }: { data: typeof sankey.data }) => { sankey.data = data; return null; },
}));
vi.mock('./ResponsiveContainer', () => ({ ResponsiveContainer: ({ children }: { children: ReactNode }) => children }));

const mockCtx = {
  t: translations.nb, region: 'no', grossAnnualIncome: 750_000, customTaxRatePct: 0,
  pension: { ipsAnnualContribution: 0 }, mortgageInterestFor: () => 0, fullYearMortgageInterest: 0, bsuTaxCredit: 0,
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
    Object.assign(mockCtx, { mortgageInterestFor: () => 40_000, fullYearMortgageInterest: 40_000, bsuTaxCredit: 2_750 });
    try {
      renderToStaticMarkup(<MoneyFlowSankey />);
    } finally {
      Object.assign(mockCtx, { mortgageInterestFor: () => 0, fullYearMortgageInterest: 0, bsuTaxCredit: 0 });
    }
    const calls = vi.mocked(calcTaxByRegion).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c[4] === 40_000 && c[5] === 2_750)).toBe(true);
  });

  it('takes a twelfth of the wealth tax out of the net pay, and draws no line without one', () => {
    const flows = (wealthTaxAnnual?: number) => {
      renderToStaticMarkup(<MoneyFlowSankey wealthTaxAnnual={wealthTaxAnnual} />);
      const { nodes, links } = sankey.data!;
      return Object.fromEntries(links.map(l => [nodes[l.target].name, l.value]));
    };
    const without = flows();
    expect(without).not.toHaveProperty('wealthTax');
    const f = flows(24_000);
    expect(f.wealthTax).toBe(2_000);
    expect(f).toEqual({ ...without, wealthTax: 2_000, discretionary: without.discretionary - 2_000 });
    expect(f.fixed + f.wealthTax + f.savings + f.discretionary).toBe(f.net);
    // More than the pay leaves: never more out than in.
    const huge = flows(10_000_000);
    expect(huge.fixed + huge.wealthTax).toBe(huge.net);
  });
});
