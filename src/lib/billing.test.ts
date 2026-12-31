import { describe, it, expect } from 'vitest';
import type { BilledHoursEntry, BonusEntry, JobEntry, SalaryEntry } from '../context/FinanceContext';
import { billingByMonth, billingByYear, commissionOf, sanitizeBilledHours } from './billing';

const jobs: JobEntry[] = [{ id: 'j', startDate: '2026-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5, billingRate: 1200, commissionPct: 5 }];
const salaries: SalaryEntry[] = [{ id: 's', jobId: 'j', effectiveDate: '2026-01', grossAnnual: 720000, changeType: 'initial' }];
const row = (over: Partial<BilledHoursEntry> = {}): BilledHoursEntry => ({ id: 'x', jobId: 'j', periodMonth: '2026-02', hours: 100, rate: 1200, ...over });
const bonus = (over: Partial<BonusEntry>): BonusEntry => ({ id: 'b', date: '2026-02-20', amount: 6000, type: 'commission', jobId: 'j', ...over });
const byMonth = (rows: BilledHoursEntry[], bonuses: BonusEntry[] = []) => billingByMonth(rows, { salaries, jobs, bonuses, overtime: [] });

describe('billing', () => {
  it('adds up a month\'s clients and compares with the pay', () => {
    // 100 × 1200 + 20 × 1500 = 150 000. Pay 60 000 + 6 000 = 66 000, 44 %.
    expect(byMonth([row(), row({ id: 'y', hours: 20, rate: 1500 })], [bonus({}), bonus({ date: '2026-03-20' }), bonus({ jobId: 'other' })]))
      .toEqual([{ month: '2026-02', jobId: 'j', hours: 120, invoiced: 150000, pay: 66000, paySharePct: 44 }]);
  });

  it('leaves a holiday-pay row out of the pay', () => {
    expect(byMonth([row()], [bonus({ type: 'holiday_pay', amount: 70000 })])[0].pay).toBe(60000);
  });

  it('adds up the billed months of a year', () => {
    const years = billingByYear(byMonth([row(), row({ id: 'y', periodMonth: '2026-04', hours: 50 })]), []);
    // 120 000 + 60 000 invoiced, 2 × 60 000 pay.
    expect(years).toHaveLength(1);
    expect(years[0]).toMatchObject({ year: 2026, months: 2, hours: 150, invoiced: 180000, pay: 120000 });
    expect(years[0].paySharePct).toBeCloseTo(66.667, 2);
  });

  it('counts a commission paid in a month without billed hours in the yearly row', () => {
    // Jan-Jun: 6 × 100 000 invoiced and 6 × 60 000 pay. Commission 120 000 in July.
    const rows = ['01', '02', '03', '04', '05', '06'].map(m => row({ id: m, periodMonth: `2026-${m}`, hours: 100, rate: 1000 }));
    const bonuses = [bonus({ date: '2026-07-20', amount: 120000 })];
    const [year] = billingByYear(byMonth(rows, bonuses), bonuses);
    expect(year).toMatchObject({ months: 6, invoiced: 600000, pay: 480000, otherCommission: 120000, paySharePct: 80 });
  });

  it('counts a commission in a billed month once, and no other job, year or bonus type', () => {
    const bonuses = [
      bonus({}), bonus({ jobId: 'other', date: '2026-07-20' }), bonus({ date: '2027-01-20' }),
      bonus({ type: 'performance', date: '2026-07-20' }), bonus({ date: '2026-07-20', amount: NaN }),
    ];
    const years = billingByYear(byMonth([row()], bonuses), bonuses);
    expect(years).toHaveLength(1);
    expect(years[0]).toMatchObject({ year: 2026, pay: 66000, otherCommission: 0 });
  });

  it('gives no share without an invoiced amount, and skips rows of an unknown job', () => {
    expect(byMonth([row({ hours: 0 })])[0].paySharePct).toBeNull();
    expect(byMonth([row({ jobId: 'gone' })])).toEqual([]);
  });

  it('works out a commission in whole kroner, and 0 from broken input', () => {
    expect(commissionOf(150000, 5)).toBe(7500);
    expect(commissionOf(123457, 7.5)).toBe(9259);
    expect(commissionOf(NaN, 5)).toBe(0);
    expect(commissionOf(150000, -5)).toBe(0);
  });

  it('cleans stored rows', () => {
    expect(sanitizeBilledHours('x')).toEqual([]);
    expect(sanitizeBilledHours([null, row({ periodMonth: '2026-13' }), { ...row(), jobId: 1 }, { ...row(), hours: '7,5', rate: -1 }]))
      .toEqual([row({ hours: 7.5, rate: 0 })]);
    expect(byMonth([row({ hours: NaN, rate: undefined as unknown as number })])[0]).toMatchObject({ hours: 0, invoiced: 0, paySharePct: null });
  });
});
