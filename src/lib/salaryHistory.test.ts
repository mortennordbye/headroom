import { describe, it, expect } from 'vitest';
import type { JobEntry, SalaryEntry } from '../context/FinanceContext';
import { salaryMonthSeries, salaryYoyByYear, compByYear, compByJobYear, hasMultiJobYear, hoursVsHourlyByYear } from './salaryHistory';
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
      { year: 2024, base: 100000, onCall: 2000, bonus: 0, commission: 0, overtime: 5000, total: 107000 },
      { year: 2025, base: 110000, onCall: 2000, bonus: 20000, commission: 0, overtime: 0, total: 132000 },
    ]);
  });

  it('puts an on-call row under on-call', () => {
    const rows = compByYear(series, [], [{ id: 'o', date: '2024-12-10', hours: 0, amount: 5000, kind: 'onCall' }]);
    expect(rows[0]).toMatchObject({ onCall: 7000, overtime: 0, total: 107000 });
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

describe('commission and pay per job', () => {
  // j1 pays 50 000 a month to June 2025, j2 pays 60 000 a month from July.
  const twoJobs: JobEntry[] = [
    { id: 'j1', startDate: '2025-01', endDate: '2025-06', employer: 'First', role: 'Dev', contractedHoursPerWeek: 37.5 },
    { id: 'j2', startDate: '2025-07', endDate: null, employer: 'Second', role: 'Dev', contractedHoursPerWeek: 37.5 },
  ];
  const pay: SalaryEntry[] = [
    { id: 's1', jobId: 'j1', effectiveDate: '2025-01', grossAnnual: 600000, changeType: 'initial' },
    { id: 's2', jobId: 'j2', effectiveDate: '2025-07', grossAnnual: 720000, changeType: 'job_change' },
  ];
  const bonuses = [
    { id: 'c1', date: '2025-09-20', amount: 25000, type: 'commission' as const, jobId: 'j2' },
    { id: 'b1', date: '2025-03-20', amount: 10000, type: 'annual' as const, jobId: 'j1' },
    { id: 'b2', date: '2025-03-20', amount: 1000, type: 'other' as const },
  ];
  const overtime = [{ id: 'o', date: '2025-08-10', hours: 10, amount: 4000, jobId: 'j2' }];
  const series = salaryMonthSeries(pay, twoJobs, [], [], '2025-12');

  it('keeps commission apart from bonus and in the total', () => {
    expect(compByYear(series, bonuses, overtime)).toEqual([
      { year: 2025, base: 660000, onCall: 0, bonus: 11000, commission: 25000, overtime: 4000, total: 700000 },
    ]);
    expect(hoursVsHourlyByYear(compByYear(series, bonuses, overtime), series)[0].hourly).toBeGreaterThan(
      hoursVsHourlyByYear(compByYear(series, bonuses.slice(1), overtime), series)[0].hourly,
    );
  });

  it('splits the same total per job, with rows without a job apart', () => {
    const rows = compByJobYear(series, bonuses, overtime);
    // j1: 6 × 50 000 + 10 000. j2: 6 × 60 000 + 25 000 + 4 000.
    expect(rows).toEqual([{ year: 2025, byJob: { j1: 310000, j2: 389000, '': 1000 }, total: 700000 }]);
    expect(hasMultiJobYear(rows)).toBe(true);
  });

  it('is not a multi-job year with one job and rows without a job', () => {
    const rows = compByJobYear(salaryMonthSeries([pay[0]], [twoJobs[0]], [], [], '2025-06'), bonuses.slice(1), []);
    expect(hasMultiJobYear(rows)).toBe(false);
  });
});

describe('jobs at the same time, and a gap between jobs', () => {
  // A 600 000 all year, B 120 000 a year from July, as the budget counts them.
  const job = (id: string, startDate: string, endDate: string | null, hours = 37.5): JobEntry => ({ id, startDate, endDate, employer: id, role: 'R', contractedHoursPerWeek: hours });
  const sal = (jobId: string, effectiveDate: string, grossAnnual: number): SalaryEntry => ({ id: jobId, jobId, effectiveDate, grossAnnual, changeType: 'initial' });
  const both = [job('A', '2025-01', null), job('B', '2025-07', null, 7.5)];
  const pay = [sal('A', '2025-01', 600000), sal('B', '2025-07', 120000)];

  it('counts every job in the total and in the split', () => {
    const series = salaryMonthSeries(pay, both, [], [], '2025-12');
    expect(compByYear(series, [], [])).toMatchObject([{ year: 2025, base: 660000, total: 660000 }]);
    expect(compByJobYear(series, [], [])).toEqual([{ year: 2025, byJob: { A: 600000, B: 60000 }, total: 660000 }]);
  });

  it('divides by the hours of every job', () => {
    const series = salaryMonthSeries(pay, both, [], [], '2025-12');
    // 37.5 hours for six months, 45 for six: 41.25 on average. 660 000 / (41.25 × 52.14).
    const [row] = hoursVsHourlyByYear(compByYear(series, [], []), series);
    expect(row.hoursPerWeek).toBeCloseTo(41.3, 1);
    expect(row.hourly).toBe(Math.round(660000 / (41.25 * WEEKS_PER_MONTH * 12)));
  });

  it('takes actual hours without a job as the hours of the whole week', () => {
    const series = salaryMonthSeries(pay, both, [{ id: 'h', periodMonth: '2025-07', actualHoursPerWeek: 43 }], [], '2025-12');
    expect(series[11].workedHoursPerWeek).toBe(43);
  });

  it('counts no pay and no hours after a job ended without a new one', () => {
    const series = salaryMonthSeries([sal('A', '2025-01', 600000)], [job('A', '2025-01', '2025-06')], [], [], '2025-12');
    const comp = compByYear(series, [], []);
    expect(comp).toMatchObject([{ base: 300000 }]);
    expect(hoursVsHourlyByYear(comp, series)[0]).toEqual({ year: 2025, hoursPerWeek: 37.5, hourly: Math.round(300000 / (37.5 * WEEKS_PER_MONTH * 6)) });
  });
});

describe('the salary of the month with a side job', () => {
  const job = (id: string, startDate: string, endDate: string | null, hours: number): JobEntry => ({ id, startDate, endDate, employer: id, role: 'R', contractedHoursPerWeek: hours });
  const sal = (id: string, jobId: string, effectiveDate: string, grossAnnual: number): SalaryEntry => ({ id, jobId, effectiveDate, grossAnnual, changeType: 'initial' });

  it('follows the active job with the highest base, during the side job and after it', () => {
    const jobs = [job('A', '2024-01', null, 37.5), job('B', '2025-07', '2025-10', 7.5)];
    const series = salaryMonthSeries([sal('a', 'A', '2024-01', 600000), sal('b', 'B', '2025-07', 120000)], jobs, [], [], '2025-12');
    expect(new Set(series.map((p) => `${p.grossAnnual}/${p.hoursPerWeek}`))).toEqual(new Set(['600000/37.5']));
    expect(salaryYoyByYear(series)).toMatchObject([{ year: 2025, salaryPct: 0 }]);
  });

  it('keeps the newest salary in a month with no active job', () => {
    const series = salaryMonthSeries([sal('a', 'A', '2025-01', 600000)], [job('A', '2025-01', '2025-06', 37.5)], [], [], '2025-12');
    expect(series[11].grossAnnual).toBe(600000);
  });
});
