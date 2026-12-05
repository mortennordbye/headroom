import { describe, it, expect } from 'vitest';
import type { JobEntry, SalaryEntry } from '../context/FinanceContext';
import { salaryMonthSeries, salaryYoyByYear, compByYear, hoursVsHourlyByYear } from './salaryHistory';
import { WEEKS_PER_MONTH } from './salary';

const jobs: JobEntry[] = [
  { id: 'j1', startDate: '2024-11', endDate: null, employer: 'Acme', role: 'Dev', contractedHoursPerWeek: 37.5, onCallAnnual: 12000 },
];
const salaries: SalaryEntry[] = [
  { id: 's2', jobId: 'j1', effectiveDate: '2025-01', grossAnnual: 660000, changeType: 'raise' },
  { id: 's1', jobId: 'j1', effectiveDate: '2024-11', grossAnnual: 600000, changeType: 'initial' },
];
const inflation = [
  { month: '2024-11', cpiIndex: 100, yoyPercent: 3 },
  { month: '2024-12', cpiIndex: 100, yoyPercent: 3 },
  { month: '2025-01', cpiIndex: 103, yoyPercent: 3 },
  { month: '2025-02', cpiIndex: 103, yoyPercent: 3 },
];

describe('salaryMonthSeries', () => {
  it('runs from the first salary month to now, with base, on-call, hours and CPI', () => {
    const s = salaryMonthSeries(salaries, jobs, [], inflation, '2025-02');
    expect(s.map(p => p.month)).toEqual(['2024-11', '2024-12', '2025-01', '2025-02']);
    expect(s[0]).toMatchObject({ grossAnnual: 600000, totalAnnual: 612000, monthlyGross: 50000, onCallMonthly: 1000, hoursPerWeek: 37.5, cpiIndex: 100 });
    expect(s[2].grossAnnual).toBe(660000);
    expect(s[0].nominalHourly).toBeCloseTo(51000 / (WEEKS_PER_MONTH * 37.5));
    // Real hourly is anchored on the first month's CPI.
    expect(s[2].realHourly).toBeCloseTo(s[2].nominalHourly * (100 / 103));
  });

  it('is empty without salaries and has null CPI for unpublished months', () => {
    expect(salaryMonthSeries([], jobs, [], inflation, '2025-02')).toEqual([]);
    const s = salaryMonthSeries(salaries, jobs, [], inflation, '2025-03');
    expect(s[s.length - 1]).toMatchObject({ month: '2025-03', cpiIndex: null, realHourly: null });
  });
});

describe('per-year views', () => {
  const series = salaryMonthSeries(salaries, jobs, [], inflation, '2025-02');
  const comp = compByYear(series, [{ id: 'b', date: '2025-02-15', amount: 20000, type: 'annual' }], [{ id: 'o', date: '2024-12-10', hours: 10, amount: 5000 }]);

  it('sums base, on-call, bonus and overtime per year', () => {
    expect(comp).toEqual([
      { year: 2024, base: 100000, onCall: 2000, bonus: 0, overtime: 5000, total: 107000 },
      { year: 2025, base: 110000, onCall: 2000, bonus: 20000, overtime: 0, total: 132000 },
    ]);
  });

  it('compares each year with the one before, salary against CPI', () => {
    // Average total pay: 612 000 (2024), 672 000 (2025); CPI 100 and 103.
    expect(salaryYoyByYear(series)).toEqual([{ year: 2025, salaryPct: 9.8, cpiPct: 3, gap: 6.8 }]);
  });

  it('gives the hours a week and the effective hourly per year', () => {
    const rows = hoursVsHourlyByYear(comp, series);
    expect(rows[0]).toEqual({ year: 2024, hoursPerWeek: 37.5, hourly: Math.round(107000 / (37.5 * WEEKS_PER_MONTH * 2)) });
    expect(rows[1].year).toBe(2025);
  });
});
