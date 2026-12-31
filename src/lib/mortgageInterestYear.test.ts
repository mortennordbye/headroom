import { describe, expect, it } from 'vitest';
import type { BalanceSnapshot } from '../context/FinanceContext';
import { annualMortgageInterest, currentMortgage, fullYearMortgageInterest, mortgageInterestByYear, type MortgageInterestState } from './existingMortgage';
import { forecastMortgage } from './forecastProjection';
import { budgetTax, netMonthlyIncome, type NetIncomeInput } from './netIncome';

const homeowner = { rente: 5, nedbetalingstid: 25, nedbetalingstidAsOf: '2026-12', currentMortgageBalanceAsOf: '2026-12', startDate: '2026-11' };
const state = (over: Partial<MortgageInterestState> = {}): MortgageInterestState => ({
  housingMode: 'homeowner', assets: { houseDebt: 3_000_000, coOwners: [] }, homeowner, transition: undefined,
  snapshots: {}, profile: undefined, region: 'no', ...over,
});

// 3 000 000 kr, 5 %, 25 years. The payment is P = L r / (1 - (1+r)^-300) = 17 537.70,
// and after 12 payments the balance is L(1+r)^12 - P((1+r)^12 - 1)/r.
const r = 0.05 / 12;
const P = 3_000_000 * r / (1 - (1 + r) ** -300);
const after12 = 3_000_000 * (1 + r) ** 12 - P * ((1 + r) ** 12 - 1) / r;
const FULL = 12 * P - (3_000_000 - after12); // 148 575

describe('the mortgage interest of the year asked about', () => {
  it('a loan paid out in November counts one month this year and all of the next', () => {
    const of = mortgageInterestByYear(state(), '2026-12');
    // The one payment in December 2026: the balance before it was (3 000 000 + P) / (1 + r).
    expect(of(2026)).toBeCloseTo((3_000_000 + P) / (1 + r) * r, -1);
    expect(FULL).toBeCloseTo(148_575, -2);
    expect(of(2027)).toBeCloseTo(FULL, 4);
    expect(of(2028)).toBeLessThan(FULL);
    expect(of(2025)).toBe(0);
    expect(fullYearMortgageInterest(currentMortgage('homeowner', state().assets, homeowner, undefined, '2026-12'))).toBeCloseTo(FULL, 4);
  });

  it('the figure of a year is the same seen from the next one', () => {
    const inDecember = mortgageInterestByYear(state(), '2026-12')(2026);
    const jan = 3_000_000 * (1 + r) - P;
    const s = state({ assets: { houseDebt: jan }, homeowner: { ...homeowner, currentMortgageBalanceAsOf: '2027-01' } });
    expect(mortgageInterestByYear(s, '2027-01')(2026)).toBeCloseTo(inDecember, 2);
  });

  it('this year is what the budget had: annualMortgageInterest', () => {
    const s = state({ homeowner: { ...homeowner, startDate: '2020-01' } });
    expect(mortgageInterestByYear(s, '2026-12')(2026))
      .toBe(annualMortgageInterest(currentMortgage('homeowner', s.assets, s.homeowner, undefined, '2026-12', {})));
  });

  it('the interest on the loan before a move counts in its own year only', () => {
    const s = state({ homeowner: { ...homeowner, loanSince: '2026-11', priorLoanInterest: { year: 2026, amount: 50_000 } } });
    const plain = mortgageInterestByYear(state(), '2026-12');
    const of = mortgageInterestByYear(s, '2026-12');
    expect(of(2026)).toBeCloseTo(plain(2026) + 50_000, 6);
    expect(of(2027)).toBeCloseTo(plain(2027), 6);
    expect(mortgageInterestByYear(s, '2027-03')(2026)).toBeCloseTo(plain(2026) + 50_000, 0);
    expect(fullYearMortgageInterest(currentMortgage('homeowner', s.assets, s.homeowner, undefined, '2026-12'))).toBeCloseTo(FULL, 4);
  });

  it('a notified rate counts in the years after it', () => {
    const s = state({ homeowner: { ...homeowner, notifiedRate: 6, notifiedRateFrom: '2027-01' } });
    expect(mortgageInterestByYear(s, '2026-12')(2027) / FULL).toBeCloseTo(1.2, 2);
  });

  it('a year before the loan reads the loan recorded then, and 0 for a first buyer', () => {
    const old = { ...homeowner, startDate: '2020-01', rente: 4, nedbetalingstidAsOf: '2025-12', currentMortgageBalanceAsOf: '2025-12' };
    const snapshots = { '2025-12': { housingMode: 'homeowner', assets: { houseDebt: 1_000_000 }, homeowner: old } as unknown as BalanceSnapshot };
    const moved = state({ snapshots, homeowner: { ...homeowner, loanSince: '2026-11' } });
    const then = annualMortgageInterest(currentMortgage('homeowner', { houseDebt: 1_000_000 }, old, undefined, '2025-12'));
    expect(then).toBeGreaterThan(39_000);
    expect(mortgageInterestByYear(moved, '2026-12')(2025)).toBeCloseTo(then, 6);
    expect(mortgageInterestByYear(state({ housingMode: 'first_buyer', snapshots }), '2026-12')(2025)).toBeCloseTo(then, 6);
    const buyer = { '2025-12': { housingMode: 'first_buyer', assets: { houseDebt: 0 } } as unknown as BalanceSnapshot };
    expect(mortgageInterestByYear(state({ snapshots: buyer, homeowner: { ...homeowner, startDate: undefined } }), '2026-12')(2025)).toBe(0);
  });

  it("a co-owner's part follows the month they join", () => {
    const s = state({ assets: { houseDebt: 3_000_000, coOwners: [{ id: 'a', name: 'Sibling', ownershipPct: 50, since: '2027-01' }] } });
    expect(mortgageInterestByYear(s, '2026-12')(2027)).toBeCloseTo(FULL / 2, 4);
  });
});

describe('a mortgage paid off during the year', () => {
  // 1 200 000 kr serial over 10 years at 6 %: 10 000 kr principal a month. After the
  // payment in June 1 200 000 is left; paid off in September.
  const loan = { rente: 6, nedbetalingstid: 10, nedbetalingstidAsOf: '2026-06', loanType: 'serial' as const, startDate: '2020-01' };
  const snapshots = { '2026-06': { housingMode: 'homeowner', assets: { houseDebt: 1_200_000 }, homeowner: { ...loan, currentMortgageBalanceAsOf: '2026-06' } } as unknown as BalanceSnapshot };
  const s = state({ snapshots, assets: { houseDebt: 0, coOwners: [] }, homeowner: { ...loan, currentMortgageBalanceAsOf: '2026-09' } });
  // January to June: before the payments 1 260 000 … 1 210 000; July to September: 1 200 000 … 1 180 000.
  const months = [1_260, 1_250, 1_240, 1_230, 1_220, 1_210, 1_200, 1_190, 1_180];
  const paid = months.reduce((a, b) => a + b * 1000 * 0.005, 0);

  it('keeps the interest of the months paid', () => {
    expect(paid).toBe(54_900);
    const m = currentMortgage('homeowner', s.assets, s.homeowner, undefined, '2026-12', s.snapshots);
    expect(m.yearInterest).toBeCloseTo(paid, 4);
    expect(annualMortgageInterest(m)).toBeCloseTo(paid, 4);
    expect(fullYearMortgageInterest(m)).toBe(0);
    // The forecast's year 0 deducts it once.
    expect(forecastMortgage(m).priorLoanInterest).toBeCloseTo(paid, 4);
    const of = mortgageInterestByYear(s, '2026-12');
    expect(of(2026)).toBeCloseTo(paid, 4);
    expect(of(2027)).toBe(0);
    expect(mortgageInterestByYear(s, '2027-02')(2026)).toBeCloseTo(paid, 4);
  });

  it("counts the user's part, and nothing when no balance was recorded", () => {
    const half = { houseDebt: 0, coOwners: [{ id: 'a', name: 'Sibling', ownershipPct: 50 }] };
    expect(annualMortgageInterest(currentMortgage('homeowner', half, s.homeowner, undefined, '2026-12', s.snapshots))).toBeCloseTo(paid / 2, 4);
    expect(annualMortgageInterest(currentMortgage('homeowner', s.assets, s.homeowner, undefined, '2026-12', {}))).toBe(0);
  });
});

describe('net pay taxed with the interest of its own year', () => {
  const input: NetIncomeInput = {
    salaries: [{ id: 's', jobId: 'j', effectiveDate: '2020-01-01', grossAnnual: 700_000 }] as unknown as NetIncomeInput['salaries'],
    jobs: [{ id: 'j', employer: 'A', role: 'B', startDate: '2020-01-01', endDate: null }] as unknown as NetIncomeInput['jobs'],
    income: 0, region: 'no', customTaxRatePct: 30, ipsAnnualContribution: 0,
    annualMortgageInterest: mortgageInterestByYear(state(), '2026-12'), bsuCredit: 0, bonuses: [], overtime: [], taxCard: undefined, feriepengesatsPct: 12,
  };
  it('the next year gets a full year of interest', () => {
    const none = { ...input, annualMortgageInterest: 0 };
    // 22 % of a year's interest, over 12 months.
    expect(netMonthlyIncome(input, '2027-01') - netMonthlyIncome(none, '2027-01')).toBeCloseTo(FULL * 0.22 / 12, -1);
    expect(netMonthlyIncome(input, '2025-06')).toBe(netMonthlyIncome(none, '2025-06'));
    expect(budgetTax(input, 700_000, 2027).netAnnual).toBe(budgetTax({ ...input, annualMortgageInterest: FULL }, 700_000, 2027).netAnnual);
  });
});
