import { describe, expect, it } from 'vitest';
import { fallbackSalaryCompany, hoursIncome, hoursIncomes, hoursTotals, workWeeksInYear, type HoursContext } from './companyHours';
import { calcEmployerCost } from '../employerCost';
import { calcNorwegianTax } from '../norwegianTax';
import type { CompaniesState, Company } from './companies';

const ctx: HoursContext = { year: 2027, fallbackSalary: 700_000, feriepengesatsPct: 12, payrollTaxPct: 14.1 };
const drift = (hours: Company['hours'], extra: Partial<Company> = {}): Company => ({ id: 'd', name: 'Drift AS', form: 'AS', role: 'operating', hours, ...extra });

describe('workWeeksInYear', () => {
  it('is weekdays less weekday public holidays and 25 holiday days, in weeks of 5 days', () => {
    // 2027: 261 weekdays, 6 public holidays on a weekday.
    expect(workWeeksInYear(2027)).toBe(46);
    // 2026: 261 weekdays, 8 public holidays on a weekday.
    expect(workWeeksInYear(2026)).toBeCloseTo(45.6, 10);
  });
});

describe('hoursIncome', () => {
  it('counts revenue, the salary cost, the result and the weeks', () => {
    const x = hoursIncome(drift({ rate: 1000, weeks: 40, salary: 600_000 }, { yearlyCost: 50_000 }), ctx)!;
    const cost = calcEmployerCost(600_000, 2, { feriepengesatsPct: 12, payrollTaxPct: 14.1, overheadAnnual: 0, overheadPct: 0 }, true, 2027).totalEmployerCost;
    expect(x.hours).toBe(1500);
    expect(x.revenue).toBe(1_500_000);
    expect(x.salaryFromSalaryPage).toBe(false);
    expect(x.pensionPct).toBe(2);
    expect(x.salaryCost).toBeCloseTo(cost, 6);
    expect(x.salaryExtras).toBeCloseTo(cost - 600_000, 6);
    expect(x.resultBeforeTax).toBeCloseTo(1_500_000 - cost - 50_000, 6);
    expect(x.corporateTax).toBeCloseTo(x.resultBeforeTax * 0.22, 6);
    expect(x.resultAfterTax).toBeCloseTo(x.resultBeforeTax * 0.78, 6);
    expect(x.salaryNet).toBeCloseTo(600_000 - calcNorwegianTax(600_000, 0, 2027).totalTax, 6);
    expect(x.breakEvenWeeks).toBeCloseTo((cost + 50_000) / (1000 * 37.5), 6);
    expect(x.breakEvenHours).toBeCloseTo(x.breakEvenWeeks! * 37.5, 6);
    expect(x.coveringWeeks).toBeCloseTo(x.breakEvenWeeks!, 6);
    expect(x.profitWeeks).toBeCloseTo(40 - x.breakEvenWeeks!, 6);
    expect(x.idleWeeks).toBe(6);
  });

  it('uses the salary page\'s gross when the company has no salary', () => {
    const x = hoursIncome(drift({ rate: 1000, weeks: 40 }), ctx)!;
    expect(x.salary).toBe(700_000);
    expect(x.salaryFromSalaryPage).toBe(true);
  });

  it('a salary of 0 is a choice, not a blank', () => {
    const x = hoursIncome(drift({ rate: 1000, weeks: 40, salary: 0 }), ctx)!;
    expect(x.salary).toBe(0);
    expect(x.salaryNet).toBe(0);
    expect(x.salaryCost).toBe(0);
    expect(x.resultBeforeTax).toBe(1_500_000);
  });

  it('when the weeks do not pay the salary, all of them cover costs and the result is a loss with no tax', () => {
    const x = hoursIncome(drift({ rate: 500, weeks: 10, salary: 600_000 }), ctx)!;
    expect(x.coveringWeeks).toBe(10);
    expect(x.profitWeeks).toBe(0);
    expect(x.resultBeforeTax).toBeLessThan(0);
    expect(x.corporateTax).toBe(0);
  });

  it('gives finite numbers with no rate, and null break-even', () => {
    const x = hoursIncome(drift({ weeks: 40, hoursPerWeek: 0 }), ctx)!;
    expect(x.revenue).toBe(0);
    expect(x.breakEvenWeeks).toBeNull();
    expect(x.breakEvenHours).toBeNull();
    expect(x.coveringWeeks).toBe(40);
    for (const v of Object.values(x)) if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
  });

  it('is null without a rate or weeks, and outside an operating AS', () => {
    expect(hoursIncome(drift(undefined), ctx)).toBeNull();
    expect(hoursIncome(drift({ salary: 500_000 }), ctx)).toBeNull();
    expect(hoursIncome(drift({ rate: 1000, weeks: 40 }, { role: 'holding' }), ctx)).toBeNull();
    expect(hoursIncome(drift({ rate: 1000, weeks: 40 }, { form: 'other' }), ctx)).toBeNull();
  });
});

describe('hoursTotals', () => {
  it('sums the companies with billed hours', () => {
    const a = drift({ rate: 1000, weeks: 40, salary: 600_000 });
    const b = { ...drift({ rate: 800, weeks: 20, salary: 0 }), id: 'e' };
    const s: CompaniesState = { companies: [a, b, { id: 'h', name: 'Holding AS', form: 'AS', role: 'holding' }], others: [], links: [] };
    const t = hoursTotals(s, ctx);
    const x = hoursIncome(a, ctx)!;
    const y = hoursIncome(b, ctx)!;
    expect(t.revenue).toBe(x.revenue + y.revenue);
    expect(t.salaryNet).toBeCloseTo(x.salaryNet, 6);
    expect(t.resultAfterTax).toBeCloseTo(x.resultAfterTax + y.resultAfterTax, 6);
  });

  it('taxes the salaries from several companies together', () => {
    const a = drift({ rate: 1000, weeks: 40, salary: 600_000 });
    const b = { ...drift({ rate: 1000, weeks: 40, salary: 600_000 }), id: 'e' };
    const t = hoursTotals({ companies: [a, b], others: [], links: [] }, ctx);
    expect(t.salaryNet).toBeCloseTo(1_200_000 - calcNorwegianTax(1_200_000, 0, 2027).totalTax, 6);
    expect(t.salaryNet).toBeLessThan(2 * hoursIncome(a, ctx)!.salaryNet);
  });
});

describe('hoursIncomes', () => {
  it('gives the salary page\'s gross to the first company with billed hours only', () => {
    const idle = { ...drift({ salary: 1 }), id: 'i' };
    const a = { ...drift({ rate: 1000, weeks: 40 }), id: 'a' };
    const b = { ...drift({ rate: 1000, weeks: 20 }), id: 'b' };
    const s: CompaniesState = { companies: [idle, a, b], others: [], links: [] };
    expect(fallbackSalaryCompany(s)).toBe('a');
    const [x, y] = hoursIncomes(s, ctx);
    expect(x.company.id).toBe('a');
    expect(x.x).toMatchObject({ salary: 700_000, salaryFromSalaryPage: true });
    expect(y.x).toMatchObject({ salary: 0, salaryFromSalaryPage: false });
    expect(hoursTotals(s, ctx).salaryNet).toBeCloseTo(700_000 - calcNorwegianTax(700_000, 0, 2027).totalTax, 6);
  });
});
