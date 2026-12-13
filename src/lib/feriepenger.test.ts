import { describe, it, expect } from 'vitest';
import { feriepengerMonthlyNet, feriepengerSurplus, holidayPayYear, type FeriepengerConfig } from './feriepenger';
import { activeJobBreakdown, jobGrossFor } from './salary';
import type { JobEntry, SalaryEntry } from '../context/FinanceContext';
import { calcNorwegianTax } from './norwegianTax';
import { parseTableNumber, withholdingByMonth } from './forskuddstrekk';

const cfg = (over: Partial<FeriepengerConfig> = {}): FeriepengerConfig => ({
  grossAnnual: 600000,
  feriepengesatsPct: 12,
  taxAnnual: 120000,
  ...over,
});

describe('feriepengerMonthlyNet', () => {
  const flatNet = 40000; // taxAnnual 120000 = 600000 - 480000

  it('spikes June by the feriepenger lump (no tax that month)', () => {
    const june = feriepengerMonthlyNet('2026-06', flatNet, cfg());
    // feriepenger = 12% of 600000 = 72000
    expect(june).toBeCloseTo(40000 + 72000, 4);
    expect(june).toBeGreaterThan(flatNet);
  });

  it('spikes December by the half-trekk keep-back', () => {
    const dec = feriepengerMonthlyNet('2026-12', flatNet, cfg());
    // decBoost = 120000/24 = 5000
    expect(dec).toBeCloseTo(40000 + 5000, 4);
    expect(dec).toBeGreaterThan(flatNet);
  });

  it('dips ordinary months below the flat net (both boosts recovered)', () => {
    const march = feriepengerMonthlyNet('2026-03', flatNet, cfg());
    // 40000 - 72000/10 - 5000/10 = 40000 - 7700 = 32300
    expect(march).toBeCloseTo(32300, 4);
    expect(march).toBeLessThan(flatNet);
  });

  it('is net-neutral across a calendar year', () => {
    const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
    const total = months.reduce((s, m) => s + feriepengerMonthlyNet(m, flatNet, cfg()), 0);
    expect(total).toBeCloseTo(flatNet * 12, 4);
  });

  it('returns the flat net unchanged when there is no gross salary', () => {
    expect(feriepengerMonthlyNet('2026-06', flatNet, cfg({ grossAnnual: 0 }))).toBe(flatNet);
  });

  it('guards a non-finite flat net', () => {
    expect(feriepengerMonthlyNet('2026-06', NaN, cfg())).toBeNaN();
  });

  it('guards a malformed month key', () => {
    expect(feriepengerMonthlyNet('not-a-month', flatNet, cfg())).toBe(flatNet);
  });

  it('applies no June lump when sats is 0', () => {
    const june = feriepengerMonthlyNet('2026-06', flatNet, cfg({ feriepengesatsPct: 0 }));
    expect(june).toBe(flatNet);
    // December still spikes on the half-trekk alone
    expect(feriepengerMonthlyNet('2026-12', flatNet, cfg({ feriepengesatsPct: 0 }))).toBeCloseTo(45000, 4);
  });
});

describe('feriepengerSurplus', () => {
  const flat = (gross: number) => () => gross;

  it('is holiday pay minus the fratrekk for the holiday weeks', () => {
    // 12% × 600 000 − 600 000 × 5/52
    expect(feriepengerSurplus(2026, flat(600000), 12)).toBeCloseTo(72000 - (600000 * 5) / 52, 6);
    // 10.2% × 600 000 − 600 000 × (25/6)/52
    expect(feriepengerSurplus(2026, flat(600000), 10.2)).toBeCloseTo(61200 - (600000 * 25) / 6 / 52, 6);
    expect(feriepengerSurplus(2026, flat(600000), 14.3)).toBeCloseTo(85800 - (600000 * 6) / 52, 6);
  });

  it('bases the holiday pay on last year and the fratrekk on this June', () => {
    const grossFor = (k: string) => (k.startsWith('2025-') ? 500000 : 600000);
    expect(feriepengerSurplus(2026, grossFor, 12)).toBeCloseTo(60000 - (600000 * 5) / 52, 6);
  });

  it('assumes last year equals this June when no history is entered', () => {
    const grossFor = (k: string) => (k.startsWith('2026-') ? 600000 : 0);
    expect(feriepengerSurplus(2026, grossFor, 12)).toBeCloseTo(feriepengerSurplus(2026, flat(600000), 12), 6);
  });

  it('closes most of the gap between table withholding and modelled tax', () => {
    // Table 8000 is the plain card; its trekk assumes the surplus is income.
    const card = { kind: 'table' as const, table: '8000', year: 2026 };
    const trekk = withholdingByMonth(card, () => 50000, undefined, 2026).reduce((s, v) => s + v, 0);
    const without = calcNorwegianTax(600000, 0, 2026).totalTax;
    const withSurplus = calcNorwegianTax(600000 + feriepengerSurplus(2026, flat(600000), 12), 0, 2026).totalTax;
    expect(parseTableNumber('8000')).not.toBeNull();
    expect(Math.abs(trekk - withSurplus)).toBeLessThan(Math.abs(trekk - without) / 10);
  });

  it('is 0 without a usable sats and never NaN', () => {
    expect(feriepengerSurplus(2026, flat(600000), 0)).toBe(0);
    expect(feriepengerSurplus(2026, flat(600000), NaN)).toBe(0);
    expect(feriepengerSurplus(2026, () => NaN, 12)).toBe(0);
  });
});

describe('holidayPayYear (per job)', () => {
  const job = (id: string, startDate: string, endDate: string | null): JobEntry => ({
    id, startDate, endDate, employer: id, role: '', contractedHoursPerWeek: 37.5,
  });
  const salary = (jobId: string, effectiveDate: string, grossAnnual: number): SalaryEntry => ({
    id: `${jobId}-${effectiveDate}`, jobId, effectiveDate, grossAnnual, changeType: 'initial',
  });
  const fratrekk = (gross: number) => (gross * 5) / 52;
  const totalFor = (salaries: SalaryEntry[], jobs: JobEntry[]) => (k: string) =>
    activeJobBreakdown(salaries, jobs, k).reduce((s, c) => s + c.gross, 0);

  it('gives the same result as before for one job', () => {
    const jobs = [job('a', '2020-01', null)];
    const salaries = [salary('a', '2020-01', 550000), salary('a', '2025-07', 600000), salary('a', '2026-04', 640000)];
    const total = totalFor(salaries, jobs);
    // The formula before the split: sats × last year's total − this June's fratrekk.
    let prior = 0;
    for (let m = 1; m <= 12; m++) prior += total(`2025-${String(m).padStart(2, '0')}`) / 12;
    const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
    expect(hp.surplus).toBe(prior * 0.12 - (640000 * 5) / 52);
    expect(hp.surplus).toBe(feriepengerSurplus(2026, total, 12));
    expect(hp).toMatchObject({ exitPayouts: [], exitTotal: 0, deductionGap: 0, jobChange: false });
  });

  it('gives the same result as before for one job and no history', () => {
    const jobs = [job('a', '2026-03', null)];
    const salaries = [salary('a', '2026-03', 600000)];
    expect(holidayPayYear(2026, jobGrossFor(salaries, jobs), 12).surplus)
      .toBe(feriepengerSurplus(2026, totalFor(salaries, jobs), 12));
  });

  // Old job at 600 000 since 2024, ends March 2026; new job at 700 000 from April.
  const switchJobs = [job('old', '2024-01', '2026-03'), job('new', '2026-04', null)];
  const switchSalaries = [salary('old', '2024-01', 600000), salary('new', '2026-04', 700000)];

  it('pays the old job\'s holiday pay at exit in a mid-year switch', () => {
    const hp = holidayPayYear(2026, jobGrossFor(switchSalaries, switchJobs), 12);
    // Old employer at exit: 12% of last year (600 000) and of Jan to Mar this year (150 000).
    expect(hp.exitPayouts).toEqual([{
      jobId: 'old', month: '2026-03', amount: expect.closeTo(0.12 * 750000, 6),
      lastYearPart: expect.closeTo(0.12 * 600000, 6), thisYearPart: expect.closeTo(0.12 * 150000, 6),
    }]);
    // New employer: nothing earned there last year, but it deducts the 5 weeks in June.
    expect(hp.junePay).toBe(0);
    expect(hp.juneDeduction).toBeCloseTo(fratrekk(700000), 6);
    expect(hp.deductionGap).toBeCloseTo(fratrekk(700000), 6);
    expect(hp.surplus).toBeCloseTo(0.12 * 750000 - fratrekk(700000), 6);
    expect(hp.jobChange).toBe(true);
  });

  it('bases the new employer\'s holiday pay on its own pay after a switch last year', () => {
    const hp = holidayPayYear(2027, jobGrossFor(switchSalaries, switchJobs), 12);
    // The old employer paid everything at exit in 2026; the new one paid Apr to Dec.
    expect(hp.exitPayouts).toEqual([]);
    expect(hp.junePay).toBeCloseTo(0.12 * 700000 * (9 / 12), 6);
    expect(hp.surplus).toBeCloseTo(0.12 * 525000 - fratrekk(700000), 6);
    // Nine months of pay there don't cover five weeks of the full salary.
    expect(hp.deductionGap).toBeCloseTo(fratrekk(700000) - 0.12 * 525000, 6);
    expect(hp.jobChange).toBe(true);
    // The single-employer formula counted the old job's 2026 pay a second time in June 2027.
    expect(feriepengerSurplus(2027, totalFor(switchSalaries, switchJobs), 12)).toBeGreaterThan(hp.surplus + 10000);
  });

  it('pays last year\'s part in June and this year\'s at exit when the job ends after June', () => {
    const jobs = [job('old', '2024-01', '2026-09'), job('new', '2026-10', null)];
    const salaries = [salary('old', '2024-01', 600000), salary('new', '2026-10', 700000)];
    const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
    expect(hp.junePay).toBeCloseTo(0.12 * 600000, 6);
    expect(hp.juneDeduction).toBeCloseTo(fratrekk(600000), 6);
    expect(hp.exitPayouts).toEqual([{
      jobId: 'old', month: '2026-09', amount: expect.closeTo(0.12 * 450000, 6),
      lastYearPart: 0, thisYearPart: expect.closeTo(0.12 * 450000, 6),
    }]);
  });

  it('pays at exit when the only job ends, without calling it a job change', () => {
    const jobs = [job('a', '2024-01', '2026-03')];
    const salaries = [salary('a', '2024-01', 600000)];
    const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
    expect(hp.exitTotal).toBeCloseTo(0.12 * 750000, 6);
    expect(hp.juneDeduction).toBe(0);
    expect(hp.jobChange).toBe(false);
  });

  it('does not call quitting a side job a job change', () => {
    const jobs = [job('main', '2020-01', null), job('side', '2025-05', '2026-03')];
    const salaries = [salary('main', '2020-01', 600000), salary('side', '2025-05', 60000)];
    const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
    expect(hp.exitPayouts.map(p => p.jobId)).toEqual(['side']);
    expect(hp.junePay).toBeCloseTo(0.12 * 600000, 6);
    expect(hp.jobChange).toBe(false);
  });

  it('gives the old job its own January rate, not the new salary, when no history is entered', () => {
    const jobs = [job('old', '2026-01', '2026-03'), job('new', '2026-04', null)];
    const salaries = [salary('old', '2026-01', 500000), salary('new', '2026-04', 700000)];
    const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
    // Last year taken as 500 000 at the old job; Jan to Mar this year is 125 000.
    expect(hp.exitPayouts[0].lastYearPart).toBeCloseTo(0.12 * 500000, 6);
    expect(hp.exitPayouts[0].thisYearPart).toBeCloseTo(0.12 * 125000, 6);
    // The new job started this year after the old one ended: nothing earned there last year.
    expect(hp.junePay).toBe(0);
    expect(hp.jobChange).toBe(true);
  });

  it('exits the month before when old data ends the old job in the new job\'s start month', () => {
    const jobs = [job('old', '2024-01', '2026-04'), job('new', '2026-04', null)];
    const salaries = [salary('old', '2024-01', 600000), salary('new', '2026-04', 700000)];
    const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
    expect(hp.exitPayouts[0].month).toBe('2026-03');
    expect(hp.exitPayouts[0].amount).toBeCloseTo(0.12 * 750000, 6);
  });

  it('lets the new job deduct when the switch is in June', () => {
    const jobs = [job('old', '2024-01', '2026-06'), job('new', '2026-06', null)];
    const salaries = [salary('old', '2024-01', 600000), salary('new', '2026-06', 700000)];
    const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
    // June counts only for the new job, so the old one pays everything at exit.
    expect(hp.juneDeduction).toBeCloseTo(fratrekk(700000), 6);
    expect(hp.junePay).toBe(0);
    expect(hp.exitPayouts[0].amount).toBeCloseTo(0.12 * (600000 + 250000), 6);
  });

  it('keeps two jobs that go on as two June payouts', () => {
    const jobs = [job('a', '2024-01', null), job('b', '2024-01', null)];
    const salaries = [salary('a', '2024-01', 400000), salary('b', '2024-01', 200000)];
    const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
    expect(hp.surplus).toBeCloseTo(0.12 * 600000 - fratrekk(600000), 6);
    expect(hp.jobChange).toBe(false);
  });

  describe('a new role at the same employer, then a real job change', () => {
    // Role A at Firma since 2024, entered as a new job B there from January 2026
    // (old data ends A in B's start month), then a real switch to Annet in October.
    const jobs = [
      { ...job('a', '2024-01', '2026-01'), employer: 'Firma AS', role: 'Konsulent' },
      { ...job('b', '2026-01', '2026-09'), employer: ' firma as ', role: 'Utvikler' },
      { ...job('c', '2026-10', null), employer: 'Annet AS' },
    ];
    const salaries = [salary('a', '2024-01', 600000), salary('b', '2026-01', 650000), salary('c', '2026-10', 720000)];
    const hp = (year: number) => holidayPayYear(year, jobGrossFor(salaries, jobs), 12);

    it('pays no holiday pay at the role change', () => {
      expect(hp(2025)).toMatchObject({ exitPayouts: [], exitTotal: 0, jobChange: false });
      expect(hp(2025).surplus).toBeCloseTo(0.12 * 600000 - fratrekk(600000), 6);
    });

    it('pays last year\'s holiday pay from the old role in June', () => {
      const y = hp(2026);
      expect(y.junePay).toBeCloseTo(0.12 * 600000, 6);
      expect(y.juneDeduction).toBeCloseTo(fratrekk(650000), 6);
      expect(y.deductionGap).toBe(0);
      // Leaving the employer in September still pays this year's part at exit.
      expect(y.exitPayouts).toEqual([{
        jobId: 'b', month: '2026-09', amount: expect.closeTo(0.12 * 650000 * (9 / 12), 6),
        lastYearPart: 0, thisYearPart: expect.closeTo(0.12 * 650000 * (9 / 12), 6),
      }]);
      expect(y.jobChange).toBe(true);
    });

    it('bases the new employer\'s holiday pay on its own pay after the switch', () => {
      const y = hp(2027);
      expect(y.junePay).toBeCloseTo(0.12 * 720000 * (3 / 12), 6);
      expect(y.exitPayouts).toEqual([]);
      expect(y.jobChange).toBe(true);
    });
  });

  it('is all zeros without a usable sats and never NaN', () => {
    expect(holidayPayYear(2026, jobGrossFor(switchSalaries, switchJobs), NaN))
      .toMatchObject({ surplus: 0, exitTotal: 0, jobChange: false });
    expect(holidayPayYear(2026, () => [{ jobId: 'x', gross: NaN, endDate: '2026-03' }], 12).surplus).toBe(0);
  });
});
