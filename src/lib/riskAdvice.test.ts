import { describe, it, expect } from 'vitest';
import type { JobEntry } from '../context/FinanceContext';
import type { Profile } from './profile';
import { goalGlidePath, incomeChangeBuffer } from './riskAdvice';

let n = 0;
const job = (startDate: string, endDate: string | null): JobEntry =>
  ({ id: `j${n++}`, startDate, endDate, employer: 'E', role: 'R', contractedHoursPerWeek: 37.5 });

describe('incomeChangeBuffer', () => {
  const NOW = '2026-12';
  const run = (jobs: JobEntry[], opts: { buffer?: number; essential?: number; surplus?: number; profile?: Profile; retirementYear?: number } = {}) =>
    incomeChangeBuffer({
      jobs, bufferBalance: opts.buffer ?? 0, monthlyEssential: opts.essential ?? 10_000,
      monthlySurplus: opts.surplus ?? 100_000, profile: opts.profile, monthKey: NOW, retirementYear: opts.retirementYear,
    });

  it('is null without a dated change, beyond the horizon, or with no expenses', () => {
    expect(run([job('2020-01', null)])).toBeNull();
    expect(run([job('2029-06', null)])).toBeNull();
    expect(run([job('2027-06', null)], { essential: 0 })).toBeNull();
  });

  it('is null when the income is already marked variable (the normal band covers it)', () => {
    expect(run([job('2027-06', null)], { profile: { incomeStability: 'variable' } })).toBeNull();
  });

  it('a job replacing an ending job is a job change, with the variable-income band', () => {
    const r = run([job('2020-01', '2027-05'), job('2027-06', null)], { buffer: 20_000 });
    expect(r).toEqual({ changeMonth: '2027-06', kind: 'jobChange', monthsUntil: 6, minMonths: 6, targetAmount: 60_000, shortfall: 40_000, suggestedMonthly: 6_700, reachable: true });
    // Older data ends the old job in the new job's start month: still one job change.
    expect(run([job('2020-01', '2027-06'), job('2027-06', null)])).toMatchObject({ kind: 'jobChange', changeMonth: '2027-06' });
    // A switch with a one-month gap is a change too, counted once.
    expect(run([job('2020-01', '2027-04'), job('2027-06', null)])).toMatchObject({ kind: 'jobChange', changeMonth: '2027-06' });
  });

  it('a side job or a new job next to a continuing job is no income change', () => {
    expect(run([job('2020-01', null), job('2027-03', null)])).toBeNull();
    expect(run([job('2020-01', null), job('2025-01', '2027-03')])).toBeNull();
    // The main job ends while a side job goes on: the side job still pays.
    expect(run([job('2020-01', '2027-03'), job('2025-01', null)])).toBeNull();
  });

  it('a start with no job active and the end of the last job count', () => {
    expect(run([job('2027-09', null)], { profile: { riskProfile: 'low' } })).toMatchObject({ kind: 'jobStart', minMonths: 9 });
    const r = run([job('2020-01', '2027-02')], { profile: { riskProfile: 'low' } });
    expect(r).toMatchObject({ changeMonth: '2027-03', kind: 'jobEnd', monthsUntil: 3, minMonths: 9, targetAmount: 90_000, suggestedMonthly: 30_000 });
    expect(run([job('2027-09', null)], { profile: { riskProfile: 'high' } })?.minMonths).toBe(6);
  });

  it('skips a planned end at retirement', () => {
    expect(run([job('2020-01', '2027-02')], { retirementYear: 2027 })).toBeNull();
    // The last month in December: the income stops in the retirement year.
    expect(run([job('2020-01', '2026-12')], { retirementYear: 2027 })).toBeNull();
    expect(run([job('2020-01', '2027-02')], { retirementYear: 2040 })?.kind).toBe('jobEnd');
  });

  it('suggests nothing when the buffer already covers the target', () => {
    expect(run([job('2027-06', null)], { buffer: 100_000 })).toMatchObject({ shortfall: 0, suggestedMonthly: 0, reachable: true });
  });

  it('is not reachable when the set-aside is more than the monthly surplus', () => {
    const r = run([job('2020-01', NOW)], { surplus: 8_000 });
    expect(r).toMatchObject({ changeMonth: '2027-01', monthsUntil: 1, shortfall: 60_000, suggestedMonthly: 60_000, reachable: false });
  });
});

describe('goalGlidePath', () => {
  const NOW = '2026-12';
  const goal = (deadline?: string, target = 100) => ({ source: 'portfolio' as const, deadline, target });

  it('is null for other sources or without a valid deadline', () => {
    expect(goalGlidePath({ source: 'savings', deadline: '2028-01', target: 100 }, 0, undefined, NOW)).toBeNull();
    expect(goalGlidePath(goal(), 0, undefined, NOW)).toBeNull();
    expect(goalGlidePath(goal('2028-13'), 0, undefined, NOW)).toBeNull();
  });

  it('is null for a completed goal or more than a month past the deadline', () => {
    expect(goalGlidePath(goal('2028-06'), 100, undefined, NOW)).toBeNull();
    expect(goalGlidePath(goal('2026-10'), 0, undefined, NOW)).toBeNull();
    expect(goalGlidePath(goal('2020-01'), 0, undefined, NOW)).toBeNull();
    expect(goalGlidePath(goal('2026-11'), 150, undefined, NOW)).toBeNull();
    expect(goalGlidePath(goal('2026-11'), 0, undefined, NOW)).toMatchObject({ phase: 'due', monthsLeft: -1, maxEquityPct: 0 });
  });

  it('medium or unset starts 5 years before and reaches 0 % one year before the deadline', () => {
    expect(goalGlidePath(goal('2032-06'), 0, undefined, NOW)).toMatchObject({ phase: 'hold', glideStartYears: 5, startMonth: '2027-06', maxEquityPct: 100 });
    // 36 months left: (36 - 12) / (60 - 12) = 50 %.
    expect(goalGlidePath(goal('2029-12'), 0, { riskProfile: 'medium' }, NOW)).toMatchObject({ phase: 'shift', monthsLeft: 36, maxEquityPct: 50 });
    expect(goalGlidePath(goal('2027-12'), 0, undefined, NOW)).toMatchObject({ phase: 'safe', maxEquityPct: 0 });
    expect(goalGlidePath(goal(NOW), 0, undefined, NOW)).toMatchObject({ phase: 'due', maxEquityPct: 0, monthsLeft: 0 });
  });

  it('low starts 7 years before, high 3 years before', () => {
    // 36 left, low: (36 - 12) / (84 - 12) = 33 %.
    expect(goalGlidePath(goal('2029-12'), 0, { riskProfile: 'low' }, NOW)).toMatchObject({ phase: 'shift', glideStartYears: 7, maxEquityPct: 33 });
    // 24 left, high: (24 - 12) / (36 - 12) = 50 %.
    expect(goalGlidePath(goal('2028-12'), 0, { riskProfile: 'high' }, NOW)).toMatchObject({ phase: 'shift', glideStartYears: 3, maxEquityPct: 50 });
    expect(goalGlidePath(goal('2029-12'), 0, { riskProfile: 'high' }, NOW)).toMatchObject({ phase: 'hold', maxEquityPct: 100 });
  });

  it('reads an unknown risk profile as medium', () => {
    expect(goalGlidePath(goal('2029-12'), 0, { riskProfile: 'yolo' as never }, NOW)?.glideStartYears).toBe(5);
  });
});
