import { describe, it, expect } from 'vitest';
import type { BonusEntry, BonusType, JobEntry, SalaryEntry } from '../context/FinanceContext';
import { otpAnnualContribution, otpBonusShareToDate, otpCountedPay, otpFixedPay, otpOnCallLeftOut, otpPayBasis, otpSchemeFor, otpPensionableIncome, otpYearBase, otpProjectedPensionableIncome, otpPotBalance, pensionFutureValue, privatePensionBalance, projectPensionWealth } from './pension';

describe('pensionFutureValue', () => {
  it('returns the starting balance for zero or negative years', () => {
    expect(pensionFutureValue(100000, 5000, 5, 0)).toBe(100000);
    expect(pensionFutureValue(100000, 5000, 5, -3)).toBe(100000);
  });

  it('accumulates linearly at a ~0% rate', () => {
    expect(pensionFutureValue(100000, 5000, 0, 4)).toBe(120000);
  });

  it('matches the iterative recurrence next = prev*(1+r) + contribution', () => {
    const start = 200000, contrib = 30000, ratePct = 6, years = 10;
    let bal = start;
    for (let i = 0; i < years; i++) bal = bal * (1 + ratePct / 100) + contrib;
    expect(pensionFutureValue(start, contrib, ratePct, years)).toBeCloseTo(bal, 6);
  });
});

describe('projectPensionWealth', () => {
  const params = {
    otpBalance: 300000, ipsBalance: 50000,
    otpAnnualContribution: 40000, ipsAnnualContribution: 15000,
    otpGrowthRate: 5, ipsGrowthRate: 4,
    yearsToRetire: 20, startYear: 2026,
  };

  it('starts at year 0 with today\'s balances and spans to retirement inclusive', () => {
    const series = projectPensionWealth(params);
    expect(series).toHaveLength(21);
    expect(series[0]).toEqual({ year: 2026, otp: 300000, ips: 50000, total: 350000 });
    expect(series[series.length - 1].year).toBe(2046);
  });

  it('has total equal to the rounded sum of the raw otp and ips', () => {
    const series = projectPensionWealth(params);
    for (const p of series) {
      // total is rounded from the unrounded sum, so it is within 1 of otp+ips
      expect(Math.abs(p.total - (p.otp + p.ips))).toBeLessThanOrEqual(1);
    }
  });

  it('final balances match pensionFutureValue', () => {
    const series = projectPensionWealth(params);
    const last = series[series.length - 1];
    expect(last.otp).toBe(Math.round(pensionFutureValue(params.otpBalance, params.otpAnnualContribution, params.otpGrowthRate, 20)));
    expect(last.ips).toBe(Math.round(pensionFutureValue(params.ipsBalance, params.ipsAnnualContribution, params.ipsGrowthRate, 20)));
  });

  it('returns a single year when already at retirement', () => {
    const series = projectPensionWealth({ ...params, yearsToRetire: 0 });
    expect(series).toHaveLength(1);
    expect(series[0].total).toBe(350000);
  });
});

describe('otpAnnualContribution', () => {
  it('takes the percentage of pay below 12G', () => {
    expect(otpAnnualContribution(600_000, 5, 2026)).toBeCloseTo(30_000, 6);
  });

  it('caps the contribution base at 12G', () => {
    // 12 × 136,549 = 1,638,588; 5% of that, not of 2M.
    expect(otpAnnualContribution(2_000_000, 5, 2026)).toBeCloseTo(81_929.4, 6);
  });

  it('returns 0 for non-positive income', () => {
    expect(otpAnnualContribution(-1, 5, 2026)).toBe(0);
  });
});

describe('otpPensionableIncome', () => {
  const bonuses = [
    { date: '2026-03-15', amount: 50_000, type: 'annual' as const },
    { date: '2026-09-01', amount: 20_000, type: 'performance' as const },
    { date: '2026-06-10', amount: 40_000, type: 'holiday_pay' as const },
    { date: '2025-12-20', amount: 99_000, type: 'annual' as const },
  ];

  it('leaves bonuses out when the scheme bases OTP on fixed pay', () => {
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, [], { otpIncludesBonuses: false }), 2026)).toBe(600_000);
  });

  it('adds bonuses paid in the contribution year, not holiday pay or other years', () => {
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, [], { otpIncludesBonuses: true }), 2026)).toBe(670_000);
  });

  it('feeds the 12G cap: bonuses lift the base only up to 12G', () => {
    // 1.6M fixed + 70k bonus = 1.67M, above 12G (1,638,588 in 2026).
    const base = otpPensionableIncome(1_600_000, otpCountedPay(bonuses, [], { otpIncludesBonuses: true }), 2026);
    expect(otpAnnualContribution(base, 5, 2026)).toBeCloseTo(81_929.4, 6);
  });

  it('ignores non-positive or NaN bonus amounts and a negative fixed gross', () => {
    const bad = [
      { date: '2026-01-01', amount: Number.NaN, type: 'annual' as const },
      { date: '2026-01-01', amount: -5_000, type: 'other' as const },
    ];
    expect(otpPensionableIncome(-1, otpCountedPay(bad, [], { otpIncludesBonuses: true }), 2026)).toBe(0);
  });
});

describe('otpPensionableIncome — bad entries', () => {
  it('skips a bonus with no date instead of throwing', () => {
    const bad = [{ amount: 10_000, type: 'annual' as const } as unknown as { date: string; amount: number; type: 'annual' }];
    expect(otpPensionableIncome(500_000, otpCountedPay(bad, [], { otpIncludesBonuses: true }), 2026)).toBe(500_000);
  });
});

describe('otpProjectedPensionableIncome', () => {
  const bonuses = [
    { date: '2025-03-01', amount: 40_000, type: 'annual' as const },
    { date: '2025-05-01', amount: 25_000, type: 'signing' as const },
    { date: '2025-06-01', amount: 30_000, type: 'holiday_pay' as const },
    { date: '2025-12-01', amount: 10_000, type: 'profit_share' as const },
    { date: '2026-02-01', amount: 200_000, type: 'annual' as const },
  ];

  it('is fixed pay alone with bonuses off', () => {
    expect(otpProjectedPensionableIncome(600_000, otpCountedPay(bonuses, [], { otpIncludesBonuses: false }), 2026)).toBe(600_000);
  });

  it('adds last full year\'s bonuses, without signing bonuses or holiday pay, and ignores this year\'s', () => {
    expect(otpProjectedPensionableIncome(600_000, otpCountedPay(bonuses, [], { otpIncludesBonuses: true }), 2026)).toBe(650_000);
  });

  it('leaves out a certification bonus as one-off, but counts it in the year it is paid', () => {
    const cert = [...bonuses, { date: '2025-10-20', amount: 8_000, type: 'certification' as const }];
    const counted = otpCountedPay(cert, [], { otpIncludesBonuses: true });
    expect(otpProjectedPensionableIncome(600_000, counted, 2026)).toBe(650_000);
    expect(otpPensionableIncome(600_000, counted, 2025)).toBe(600_000 + 40_000 + 25_000 + 10_000 + 8_000);
  });
});

describe('otpBonusShareToDate', () => {
  const bonuses = [
    { date: '2026-03-10', amount: 100_000, type: 'annual' as const },
    { date: '2026-06-10', amount: 40_000, type: 'holiday_pay' as const },
    { date: '2026-09-10', amount: 60_000, type: 'performance' as const },
    { date: '2025-11-10', amount: 70_000, type: 'annual' as const },
  ];

  it('counts this year\'s bonuses dated up to the month, not holiday pay or other years', () => {
    expect(otpBonusShareToDate(600_000, bonuses, 5, '2026-02')).toBe(0);
    expect(otpBonusShareToDate(600_000, bonuses, 5, '2026-03')).toBe(5_000);
    expect(otpBonusShareToDate(600_000, bonuses, 5, '2026-08')).toBe(5_000);
    expect(otpBonusShareToDate(600_000, bonuses, 5, '2026-12')).toBe(8_000);
  });

  it('only fills the room under 12G left by the full year\'s fixed pay', () => {
    // 2026 cap 1 638 588: fixed 1 600 000 leaves 38 588 of room.
    expect(otpBonusShareToDate(1_600_000, bonuses, 5, '2026-12')).toBeCloseTo(38_588 * 0.05, 6);
    expect(otpBonusShareToDate(2_000_000, bonuses, 5, '2026-12')).toBe(0);
  });

  it('plus twelve fixed twelfths gives the capped yearly contribution', () => {
    const total = otpAnnualContribution(1_600_000, 5, 2026) + otpBonusShareToDate(1_600_000, bonuses, 5, '2026-12');
    expect(total).toBeCloseTo(otpAnnualContribution(otpPensionableIncome(1_600_000, otpCountedPay(bonuses, [], { otpIncludesBonuses: true }), 2026), 5, 2026), 6);
  });
});

describe('otpCountedPay — overtime and the scheme\'s job', () => {
  const bonuses = [
    { date: '2026-03-15', amount: 50_000, type: 'annual' as const, jobId: 'a' },
    { date: '2026-04-15', amount: 30_000, type: 'annual' as const, jobId: 'b' },
    { date: '2026-05-15', amount: 10_000, type: 'other' as const },
  ];
  const overtime = [
    { date: '2026-02-10', amount: 8_000, jobId: 'a' },
    { date: '2026-06-10', amount: 4_000, jobId: 'b' },
    { date: '2025-11-10', amount: 6_000, jobId: 'a' },
  ];

  it('leaves overtime out by default and with the setting off, as before', () => {
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, overtime, {}), 2026)).toBe(600_000);
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, overtime, { otpIncludesBonuses: true }), 2026)).toBe(690_000);
  });

  it('adds overtime paid in the year when the scheme counts it (§ 5-5 første ledd)', () => {
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, overtime, { otpIncludesOvertime: true }), 2026)).toBe(612_000);
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, overtime, { otpIncludesBonuses: true, otpIncludesOvertime: true }), 2026))
      .toBe(702_000);
  });

  it('reads the setting as === true', () => {
    const odd = { otpIncludesOvertime: 'yes' as unknown as boolean };
    expect(otpCountedPay(bonuses, overtime, odd)).toEqual([]);
  });

  it('counts on-call pay by the on-call setting, from every job', () => {
    const rows = [{ date: '2026-02-10', amount: 8_000, jobId: 'b', kind: 'onCall' as const }, { date: '2026-03-10', amount: 4_000, jobId: 'a' }];
    const sum = (scheme: Parameters<typeof otpCountedPay>[2]) => otpCountedPay([], rows, scheme).reduce((s, r) => s + r.amount, 0);
    expect(sum({})).toBe(8_000);
    expect(sum({ otpJobId: 'a' })).toBe(8_000);
    expect(sum({ otpIncludesOvertime: true })).toBe(12_000);
    expect(sum({ otpIncludesOnCall: false })).toBe(0);
    expect(sum({ otpIncludesOnCall: false, otpIncludesOvertime: true })).toBe(4_000);
  });

  it('counts only the linked job\'s bonuses and overtime, leaving unlinked ones out', () => {
    const scheme = { otpIncludesBonuses: true, otpIncludesOvertime: true, otpJobId: 'a' };
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, overtime, scheme), 2026)).toBe(658_000);
  });

  it('counts every job\'s pay when no job is linked', () => {
    const scheme = { otpIncludesBonuses: true, otpIncludesOvertime: true, otpJobId: '' };
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, overtime, scheme), 2026)).toBe(702_000);
  });

  it('projects last year\'s counted overtime as recurring', () => {
    expect(otpProjectedPensionableIncome(600_000, otpCountedPay(bonuses, overtime, { otpIncludesOvertime: true }), 2026)).toBe(606_000);
    expect(otpProjectedPensionableIncome(600_000, otpCountedPay(bonuses, overtime, {}), 2026)).toBe(600_000);
  });

  it('feeds overtime into the share to date in the month it is dated', () => {
    const counted = otpCountedPay(bonuses, overtime, { otpIncludesOvertime: true, otpJobId: 'a' });
    expect(otpBonusShareToDate(600_000, counted, 5, '2026-01')).toBe(0);
    expect(otpBonusShareToDate(600_000, counted, 5, '2026-02')).toBe(400);
  });
});

describe('otpSchemeFor', () => {
  const jobs = [{ id: 'a' }];
  const bonuses = [{ date: '2026-03-15', amount: 50_000, type: 'annual' as const, jobId: 'a' }];

  it('treats a job link that names no current job as unset', () => {
    const scheme = { otpIncludesBonuses: true, otpJobId: 'gone' };
    expect(otpSchemeFor(scheme, jobs).otpJobId).toBeUndefined();
    expect(otpPensionableIncome(600_000, otpCountedPay(bonuses, [], otpSchemeFor(scheme, jobs)), 2026)).toBe(650_000);
  });

  it('keeps a link to a current job, and returns the scheme itself when nothing changes', () => {
    const scheme = { otpIncludesBonuses: true, otpJobId: 'a' };
    expect(otpSchemeFor(scheme, jobs)).toBe(scheme);
  });
});

describe('otpPensionableIncome — non-number amounts', () => {
  it('skips a string or infinite amount', () => {
    const bad = [
      { date: '2026-01-01', amount: '5000' as unknown as number },
      { date: '2026-01-01', amount: Number.POSITIVE_INFINITY },
    ];
    expect(otpPensionableIncome(500_000, bad, 2026)).toBe(500_000);
  });
});

describe('pensjonskapitalbevis (PKB)', () => {
  it('adds PKB to the OTP bucket and the total; absent, negative or NaN counts as 0', () => {
    expect(otpPotBalance({ otpBalance: 210000, pkbBalance: 74300 })).toBe(284300);
    expect(otpPotBalance({ otpBalance: 210000 })).toBe(210000);
    expect(otpPotBalance({ otpBalance: 210000, pkbBalance: -5 })).toBe(210000);
    expect(otpPotBalance({ otpBalance: 210000, pkbBalance: NaN })).toBe(210000);
    expect(privatePensionBalance({ otpBalance: 210000, ipsBalance: 48000, pkbBalance: 74300 })).toBe(332300);
  });
  it('grows PKB at the OTP rate with no contributions of its own', () => {
    const base = { ipsBalance: 0, otpAnnualContribution: 0, ipsAnnualContribution: 0, otpGrowthRate: 5, ipsGrowthRate: 7, yearsToRetire: 10, startYear: 2026 };
    const withPkb = projectPensionWealth({ ...base, otpBalance: otpPotBalance({ otpBalance: 0, pkbBalance: 100000 }) });
    expect(withPkb[10].otp).toBe(Math.round(100000 * 1.05 ** 10));
  });
});

describe('OTP base options: on-call and last year\'s pay', () => {
  const job = (id: string, startDate: string, endDate: string | null = null, over: Partial<JobEntry> = {}): JobEntry =>
    ({ id, startDate, endDate, employer: `Firma ${id}`, role: 'r', contractedHoursPerWeek: 37.5, ...over });
  const sal = (jobId: string, effectiveDate: string, grossAnnual: number): SalaryEntry =>
    ({ id: `${jobId}-${effectiveDate}`, jobId, effectiveDate, grossAnnual, changeType: 'initial' });
  const bonus = (date: string, amount: number, jobId?: string, type: BonusType = 'annual') => ({ date, amount, type, jobId });
  const lastYear = { otpUsesLastYearPay: true, otpIncludesBonuses: true, otpIncludesOvertime: true };

  // One job with a raise in July 2025 and another in January 2026, and on-call.
  const steady = {
    jobs: [job('a', '2024-01', null, { onCallAnnual: 24_000 })],
    salaries: [sal('a', '2024-01', 600_000), sal('a', '2025-07', 660_000), sal('a', '2026-01', 700_000)],
    bonuses: [bonus('2025-03-10', 50_000, 'a'), bonus('2025-06-10', 9_000, 'a', 'holiday_pay'), bonus('2026-03-10', 70_000, 'a')],
    overtime: [{ date: '2025-11-01', amount: 6_000, jobId: 'a' }],
  };

  it('counts on-call unless the scheme leaves it out', () => {
    expect(otpFixedPay(steady.salaries, steady.jobs, {}, '2026-05')).toBe(724_000);
    expect(otpFixedPay(steady.salaries, steady.jobs, { otpIncludesOnCall: true }, '2026-05')).toBe(724_000);
    expect(otpFixedPay(steady.salaries, steady.jobs, { otpIncludesOnCall: false }, '2026-05')).toBe(700_000);
  });

  it('keeps this year\'s pay as the base by default', () => {
    expect(otpYearBase(steady, { otpIncludesBonuses: true }, '2026-05'))
      .toEqual({ fixed: 724_000, base: 794_000, lastYearJobs: { used: [], missing: [] } });
  });

  it('uses the pay of each month of last year, its counted bonuses and overtime, and none of this year\'s', () => {
    const r = otpYearBase(steady, lastYear, '2026-05');
    // 6 months at 600 000 and 6 at 660 000, on-call, bonus and overtime. Holiday pay is not extra.
    expect(r.base).toBeCloseTo(630_000 + 24_000 + 50_000 + 6_000, 6);
    expect(r.fixed).toBe(r.base);
    expect(r.lastYearJobs).toEqual({ used: ['a'], missing: [] });
  });

  it('leaves on-call, bonuses and overtime out of last year\'s pay when the scheme does', () => {
    expect(otpYearBase(steady, { otpUsesLastYearPay: true, otpIncludesOnCall: false }, '2026-05').base).toBeCloseTo(630_000, 6);
  });

  it('uses this year\'s pay in the first year, and in a year after a part year', () => {
    const hired = { ...steady, jobs: [job('a', '2025-08')], salaries: [sal('a', '2025-08', 600_000)] };
    for (const month of ['2025-10', '2026-05']) {
      const r = otpYearBase(hired, lastYear, month);
      expect(r.fixed, month).toBe(600_000);
      expect(r.lastYearJobs, month).toEqual({ used: [], missing: ['a'] });
    }
    // The bonus of 2026 counts in 2026, as last year is not the base.
    expect(otpYearBase(hired, lastYear, '2026-05').base).toBe(670_000);
    // The first full year is 2026, so 2027 is based on it.
    expect(otpYearBase(hired, lastYear, '2027-02').base).toBe(670_000);
    expect(otpYearBase(hired, lastYear, '2027-02').lastYearJobs.missing).toEqual([]);
  });

  it('after a job change uses the new job\'s pay, never the old employer\'s and never zero', () => {
    const moved = {
      ...steady,
      jobs: [job('a', '2024-01', '2026-02'), job('b', '2026-03')],
      salaries: [sal('a', '2024-01', 600_000), sal('b', '2026-03', 800_000)],
    };
    expect(otpYearBase(moved, lastYear, '2026-02').fixed).toBeCloseTo(656_000, 6);
    const after = otpYearBase(moved, lastYear, '2026-04');
    expect(after.base).toBe(800_000);
    expect(after.lastYearJobs).toEqual({ used: [], missing: ['b'] });
  });

  it('reads two roles at one employer as one employment', () => {
    const promoted = {
      jobs: [job('a', '2024-01', '2025-06', { employer: 'Firma' }), job('b', '2025-07', null, { employer: 'Firma' })],
      salaries: [sal('a', '2024-01', 600_000), sal('b', '2025-07', 660_000)],
      bonuses: [bonus('2025-03-10', 50_000, 'a')],
      overtime: [],
    };
    const r = otpYearBase(promoted, lastYear, '2026-05');
    expect(r.base).toBeCloseTo(680_000, 6);
    expect(r.lastYearJobs).toEqual({ used: ['b'], missing: [] });
  });

  it('counts every role at the employer in last year\'s pay, also one that has ended', () => {
    const roles = (over: Partial<JobEntry>, bEnd: string | null = '2025-12') => ({
      jobs: [job('a', '2024-01', null, { employer: 'Firma' }), job('b', '2024-01', bEnd, { employer: ' firma ', ...over })],
      salaries: [sal('a', '2024-01', 400_000), sal('b', '2024-01', 200_000)],
      bonuses: [bonus('2025-11-10', 10_000, 'b')], overtime: [],
    });
    const r = otpYearBase(roles({}), lastYear, '2026-05');
    expect(r.base).toBeCloseTo(610_000, 6);
    expect(r.lastYearJobs).toEqual({ used: ['a'], missing: [] });
    // A role that ended in August counts for its eight months.
    expect(otpYearBase(roles({}, '2025-08'), { otpUsesLastYearPay: true }, '2026-05').base).toBeCloseTo(400_000 + 200_000 * 8 / 12, 6);
    // The same two jobs at different employers: the ended one adds nothing.
    expect(otpYearBase(roles({ employer: 'Annet' }), lastYear, '2026-05').base).toBeCloseTo(400_000, 6);
    // Without an employer name nothing says they are the same.
    const unnamed = roles({ employer: '' });
    unnamed.jobs[0].employer = '';
    expect(otpYearBase(unnamed, lastYear, '2026-05').base).toBeCloseTo(400_000, 6);
  });

  it('takes jobs stored without an employer, each on its own', () => {
    for (const employer of [undefined, null]) {
      const none = { employer: employer as unknown as string };
      const pay = {
        jobs: [job('a', '2024-01', null, none), job('b', '2024-01', '2025-12', none)],
        salaries: [sal('a', '2024-01', 400_000), sal('b', '2024-01', 200_000)], bonuses: [], overtime: [],
      };
      expect(otpYearBase(pay, {}, '2026-05').base).toBe(400_000);
      expect(otpYearBase(pay, lastYear, '2026-05').base).toBeCloseTo(400_000, 6);
    }
  });

  it('a return to the employer after a break is a new employment', () => {
    const back = {
      jobs: [job('a', '2024-01', '2025-12', { employer: 'Firma' }), job('b', '2026-03', null, { employer: 'Firma' })],
      salaries: [sal('a', '2024-01', 600_000), sal('b', '2026-03', 500_000)], bonuses: [], overtime: [],
    };
    expect(otpYearBase(back, lastYear, '2026-05')).toEqual({ fixed: 500_000, base: 500_000, lastYearJobs: { used: [], missing: ['b'] } });
  });

  it('gives the on-call part left out of the base: 0 when it counts', () => {
    expect(otpOnCallLeftOut(steady.salaries, steady.jobs, {}, '2026-05')).toBe(0);
    expect(otpOnCallLeftOut(steady.salaries, steady.jobs, { otpIncludesOnCall: false }, '2026-05')).toBe(24_000);
    expect(otpOnCallLeftOut([], [], { otpIncludesOnCall: false }, '2026-05')).toBe(0);
  });

  it('decides per job with two jobs, and an unlinked payment follows last year\'s pay when a job does', () => {
    const two = {
      jobs: [job('a', '2024-01'), job('b', '2026-01')],
      salaries: [sal('a', '2024-01', 600_000), sal('b', '2026-01', 100_000)],
      bonuses: [bonus('2025-03-10', 10_000), bonus('2026-03-10', 20_000), bonus('2026-04-10', 5_000, 'b')],
      overtime: [],
    };
    const r = otpYearBase(two, lastYear, '2026-05');
    expect(r.fixed).toBeCloseTo(710_000, 6);  // a's 2025 pay, b's pay now, the 2025 bonus
    expect(r.base).toBeCloseTo(715_000, 6);   // b's own bonus of 2026
    expect(r.lastYearJobs).toEqual({ used: ['a'], missing: ['b'] });
  });

  it('gives finite figures without salaries, or with a payment without a date', () => {
    const none = { jobs: [], salaries: [], bonuses: [{ ...bonus('2025-01-01', 5_000), date: undefined as unknown as string }], overtime: [] };
    expect(otpYearBase(none, lastYear, '2026-05')).toEqual({ fixed: 0, base: 0, lastYearJobs: { used: [], missing: [] } });
    // A salary whose job record is gone still counts, as in the budget.
    expect(otpYearBase({ ...none, salaries: [sal('gone', '2024-01', 500_000)] }, lastYear, '2026-05').base).toBeCloseTo(500_000, 6);
  });

  it('does not narrow fixed pay or on-call by the job link, also when the linked job has ended', () => {
    const jobs = [job('a', '2024-01', '2026-02', { onCallAnnual: 24_000 }), job('b', '2026-03', null, { onCallAnnual: 12_000 })];
    const salaries = [sal('a', '2024-01', 600_000), sal('b', '2026-03', 800_000)];
    const linked = otpSchemeFor({ otpIncludesBonuses: true, otpJobId: 'a' }, jobs);
    expect(linked.otpJobId).toBe('a');
    expect(otpYearBase({ jobs, salaries, bonuses: [bonus('2026-04-01', 9_000, 'b')], overtime: [] }, linked, '2026-05').base).toBe(812_000);
  });

  it('puts a payment in exactly one year\'s base', () => {
    const basis = otpPayBasis(steady, '2026-05');
    expect(basis.onLastYear(lastYear, { date: '2026-03-10', jobId: 'a' })).toBe(true);
    expect(basis.onLastYear(lastYear, { date: '2024-03-10', jobId: 'a' })).toBe(false); // first year: counted in 2024
    expect(basis.onLastYear({}, { date: '2026-03-10', jobId: 'a' })).toBe(false);
    expect(otpPayBasis(steady, '2027-01').fixed(lastYear, 2027)).toBeCloseTo(700_000 + 24_000 + 70_000, 6);
  });
});

describe('commission in the OTP basis', () => {
  const rows: BonusEntry[] = [{ id: 'c', date: '2026-03-15', amount: 40_000, type: 'commission', jobId: 'a' }];

  it('follows the bonus choice', () => {
    expect(otpPensionableIncome(600_000, otpCountedPay(rows, [], { otpIncludesBonuses: false }), 2026)).toBe(600_000);
    expect(otpPensionableIncome(600_000, otpCountedPay(rows, [], { otpIncludesBonuses: true }), 2026)).toBe(640_000);
  });
});
