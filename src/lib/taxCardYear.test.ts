import { describe, it, expect } from 'vitest';
import { taxCardYearMonths } from './taxCardYear';
import type { JobEntry, SalaryEntry } from '../context/FinanceContext';

const jobs: JobEntry[] = [{ id: 'j', startDate: '2020-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 }];
const salaries: SalaryEntry[] = [{ id: 's', jobId: 'j', effectiveDate: '2020-01', grossAnnual: 600000, changeType: 'initial' }];
const base = { salaries, jobs, bonuses: [], overtime: [], holiday: null };

describe('taxCardYearMonths', () => {
  it('withholds the percent every month, December included', () => {
    const m = taxCardYearMonths({ ...base, card: { kind: 'percent', pct: 40, year: 2026 } });
    expect(m).toHaveLength(12);
    expect(m.every((x) => x.gross === 50000 && x.withheld === 20000)).toBe(true);
  });
  it('takes no trekk in June and half in December on a table card', () => {
    const m = taxCardYearMonths({ ...base, card: { kind: 'table', table: '8130', year: 2026 } });
    const may = m[4].withheld;
    expect(may).toBeGreaterThan(0);
    expect(m[5].withheld).toBe(0);
    expect(m[11].withheld).toBeCloseTo(may / 2, -1);
  });
  it('adds a bonus to the month it is paid in', () => {
    const m = taxCardYearMonths({ ...base, bonuses: [{ id: 'b', date: '2026-03-15', amount: 30000, type: 'performance' }], card: { kind: 'percent', pct: 40, year: 2026 } });
    expect(m[2]).toEqual({ gross: 80000, withheld: 32000 });
  });
});
