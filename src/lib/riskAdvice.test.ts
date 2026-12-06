import { describe, it, expect } from 'vitest';
import type { JobEntry } from '../context/FinanceContext';
import { goalGlidePath, incomeChangeBuffer } from './riskAdvice';

const job = (startDate: string, endDate: string | null): JobEntry =>
  ({ id: startDate, startDate, endDate, employer: 'E', role: 'R', contractedHoursPerWeek: 37.5 });

describe('incomeChangeBuffer', () => {
  const NOW = '2026-12';

  it('is null without a dated change, beyond the horizon, or with no expenses', () => {
    expect(incomeChangeBuffer([job('2020-01', null)], 0, 10_000, undefined, NOW)).toBeNull();
    expect(incomeChangeBuffer([job('2029-06', null)], 0, 10_000, undefined, NOW)).toBeNull();
    expect(incomeChangeBuffer([job('2027-06', null)], 0, 0, undefined, NOW)).toBeNull();
  });

  it('uses the variable-income band (6 months for an unset profile) before a new job', () => {
    const r = incomeChangeBuffer([job('2020-01', '2027-05'), job('2027-06', null)], 20_000, 10_000, undefined, NOW);
    // The old job ends in 2027-05, so its income stops in 2027-06: same month as the new start.
    expect(r).toEqual({ changeMonth: '2027-06', kind: 'jobChange', monthsUntil: 6, minMonths: 6, targetAmount: 60_000, shortfall: 40_000, suggestedMonthly: 6_700 });
  });

  it('takes the nearest change and follows the risk profile', () => {
    const r = incomeChangeBuffer([job('2020-01', '2027-02'), job('2027-09', null)], 0, 10_000, { riskProfile: 'low' }, NOW);
    expect(r).toMatchObject({ changeMonth: '2027-03', kind: 'jobEnd', monthsUntil: 3, minMonths: 9, targetAmount: 90_000 });
    expect(r?.suggestedMonthly).toBe(30_000);
    const high = incomeChangeBuffer([job('2027-09', null)], 0, 10_000, { riskProfile: 'high' }, NOW);
    expect(high?.minMonths).toBe(6);
  });

  it('suggests nothing when the buffer already covers the target', () => {
    const r = incomeChangeBuffer([job('2027-06', null)], 100_000, 10_000, undefined, NOW);
    expect(r).toMatchObject({ shortfall: 0, suggestedMonthly: 0 });
  });

  it('a job ending this month gives a change next month', () => {
    const r = incomeChangeBuffer([job('2020-01', NOW)], 0, 10_000, undefined, NOW);
    expect(r).toMatchObject({ changeMonth: '2027-01', monthsUntil: 1, suggestedMonthly: 60_000 });
  });
});

describe('goalGlidePath', () => {
  const NOW = '2026-12';
  const goal = (deadline?: string) => ({ source: 'portfolio' as const, deadline });

  it('is null for other sources or without a valid deadline', () => {
    expect(goalGlidePath({ source: 'savings', deadline: '2028-01' }, undefined, NOW)).toBeNull();
    expect(goalGlidePath(goal(), undefined, NOW)).toBeNull();
    expect(goalGlidePath(goal('2028-13'), undefined, NOW)).toBeNull();
  });

  it('medium or unset starts 3 years before the deadline', () => {
    expect(goalGlidePath(goal('2030-12'), undefined, NOW)).toMatchObject({ phase: 'hold', glideStartYears: 3, startMonth: '2027-12', maxEquityPct: 100 });
    expect(goalGlidePath(goal('2028-06'), { riskProfile: 'medium' }, NOW)).toMatchObject({ phase: 'shift', monthsLeft: 18, maxEquityPct: 50 });
  });

  it('low starts 5 years before, high 2 years before', () => {
    expect(goalGlidePath(goal('2030-12'), { riskProfile: 'low' }, NOW)).toMatchObject({ phase: 'shift', glideStartYears: 5, maxEquityPct: 80 });
    expect(goalGlidePath(goal('2028-06'), { riskProfile: 'high' }, NOW)).toMatchObject({ phase: 'shift', glideStartYears: 2, maxEquityPct: 75 });
    expect(goalGlidePath(goal('2029-06'), { riskProfile: 'high' }, NOW)).toMatchObject({ phase: 'hold', maxEquityPct: 100 });
  });

  it('is due at or after the deadline', () => {
    expect(goalGlidePath(goal(NOW), undefined, NOW)).toMatchObject({ phase: 'due', maxEquityPct: 0, monthsLeft: 0 });
    expect(goalGlidePath(goal('2026-01'), undefined, NOW)).toMatchObject({ phase: 'due', monthsLeft: -11 });
  });
});
