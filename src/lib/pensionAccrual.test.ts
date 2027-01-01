import { describe, it, expect } from 'vitest';
import {
  pensionAccrualRules, isPensionRuleId, otpBonusBaseline, switchAutoPostOn, changeOtpScheme, pensionAfterJobRemoved, rebaseImportedJobLink,
  pensionAfterPayImport, pensionBeforePayChange, type OtpPostedRecord,
  stampUnstampedAutoPost, stampLoadedPension, applyOtpRecordChange, PENSION_OTP_RULE_ID, type PensionAccrualInput,
} from './pensionAccrual';
import { catchupPostings, stampPension } from './automationPlan';
import { computeAutomationPostings, type AutomationState } from './automation';
import { addMonthsKey } from './date';
import { otpPayBasis, otpSchemeFor } from './pension';
import type { JobEntry, Pension, SalaryEntry } from '../context/FinanceContext';

const LABELS = { otp: 'OTP', ips: 'IPS' };

/** The OTP share in a per-row record, summed per year of the rows' dates. */
const sumByYear = (record: OtpPostedRecord | undefined): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const e of Object.values(record ?? {})) out[e.date.slice(0, 4)] = (out[e.date.slice(0, 4)] ?? 0) + e.otp;
  return out;
};

const input = (over: Partial<PensionAccrualInput> = {}): PensionAccrualInput => ({
  otpAutoPost: true,
  ipsAutoPost: true,
  otpEmployerPct: 5,
  otpEmployeePct: 2,
  ipsAnnualContribution: 15_000,
  pensionableIncome: 600_000,
  currentMonth: '2026-07',
  ...over,
});

describe('pensionAccrualRules', () => {
  it('derives the OTP monthly amount from income × (employer + employee) %', () => {
    const [otp] = pensionAccrualRules(input({ ipsAutoPost: false }), LABELS);
    // 600 000 × 7% = 42 000/yr → 3 500/mo
    expect(otp.amount).toBe(3500);
    expect(otp.targetKind).toBe('pensionOtp');
    expect(otp.id).toBe('pension:otp');
  });

  it('caps the OTP base at 12G', () => {
    const [otp] = pensionAccrualRules(
      input({ ipsAutoPost: false, pensionableIncome: 2_000_000, otpEmployerPct: 5, otpEmployeePct: 0 }),
      LABELS,
    );
    // 12 × 136 549 × 5% = 81 929.4/yr
    expect(otp.amount).toBeCloseTo(81_929.4 / 12, 6);
  });

  it('derives the IPS monthly amount from the yearly contribution', () => {
    const [ips] = pensionAccrualRules(input({ otpAutoPost: false }), LABELS);
    expect(ips.amount).toBe(1250);            // 15 000 / 12
    expect(ips.targetKind).toBe('pensionIps');
  });

  it('emits both rules when both are enabled', () => {
    expect(pensionAccrualRules(input(), LABELS).map(r => r.id))
      .toEqual(['pension:otp', 'pension:ips']);
  });

  it('emits nothing when both toggles are off', () => {
    expect(pensionAccrualRules(input({ otpAutoPost: false, ipsAutoPost: false }), LABELS)).toEqual([]);
  });

  it('omits OTP when there is no salary yet, rather than posting a zero', () => {
    const rules = pensionAccrualRules(input({ pensionableIncome: 0 }), LABELS);
    expect(rules.map(r => r.id)).toEqual(['pension:ips']);
  });

  it('omits OTP when both percentages are zero', () => {
    const rules = pensionAccrualRules(input({ otpEmployerPct: 0, otpEmployeePct: 0 }), LABELS);
    expect(rules.map(r => r.id)).toEqual(['pension:ips']);
  });

  it('omits IPS when the yearly contribution is zero', () => {
    const rules = pensionAccrualRules(input({ ipsAnnualContribution: 0 }), LABELS);
    expect(rules.map(r => r.id)).toEqual(['pension:otp']);
  });

  it('carries the stored lastPostedMonth through as the double-apply guard', () => {
    const [otp] = pensionAccrualRules(input({ ipsAutoPost: false, otpLastPostedMonth: '2026-05' }), LABELS);
    expect(otp.lastPostedMonth).toBe('2026-05');
  });

  it('falls back to NEXT month when never posted, so it can never back-post a jump', () => {
    const [otp] = pensionAccrualRules(input({ ipsAutoPost: false }), LABELS);
    expect(otp.lastPostedMonth).toBeUndefined();
    expect(otp.startMonth).toBe('2026-08');
  });

  it('labels the rules for the catch-up prompt', () => {
    const rules = pensionAccrualRules(input(), LABELS);
    expect(rules.map(r => r.name)).toEqual(['OTP', 'IPS']);
  });
});

describe('pensionAccrualRules — OTP bonuses', () => {
  type Bonus = { date: string; amount: number; type: 'annual' | 'signing' | 'holiday_pay' };
  const STATE: AutomationState = {
    savings: {}, scalars: { bufferAccount: 0, portfolio: 0, bsu: 0, pensionOtp: 0, pensionIps: 0 },
    mortgage: 0, mortgageRate: 0, debts: {}, housingMode: 'homeowner',
  };
  const base = { ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0, pensionableIncome: 600_000 };

  /**
   * Run the app's monthly loop: on the first load of each month, build the rule
   * from what the user has entered by then, post it, and stamp it the way
   * FinanceContext does. Returns what each month moved and the final record.
   */
  function simulate(opts: {
    from: string; to: string; lastPosted: string; posted?: OtpPostedRecord;
    bonusesAt: (month: string) => Bonus[]; includeAt?: (month: string) => boolean; income?: number;
  }) {
    let pension = { otpLastPostedMonth: opts.lastPosted, otpBonusPosted: opts.posted ?? {} } as Partial<Pension> as Pension;
    const moved: Record<string, number> = {};
    for (let m = opts.from; m <= opts.to; m = addMonthsKey(m, 1)) {
      const [rule] = pensionAccrualRules(input({
        ...base, pensionableIncome: opts.income ?? base.pensionableIncome,
        otpIncludesBonuses: opts.includeAt ? opts.includeAt(m) : true,
        bonuses: opts.bonusesAt(m), otpBonusPosted: pension.otpBonusPosted,
        otpLastPostedMonth: pension.otpLastPostedMonth, currentMonth: m,
      }), LABELS);
      const [p] = computeAutomationPostings([rule], STATE, m);
      moved[m] = p.newBalance;
      pension = stampPension(pension, new Set([PENSION_OTP_RULE_ID]), m, [p]);
    }
    const total = Object.values(moved).reduce((a, b) => a + b, 0);
    return { moved, posted: sumByYear(pension.otpBonusPosted), total };
  }
  const MARCH_BONUS: Bonus = { date: '2026-03-25', amount: 100_000, type: 'annual' };

  it('pins the monthly amount with the setting on: fixed twelfth, plus the bonus share once due', () => {
    const [rule] = pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses: [MARCH_BONUS],
      otpBonusPostedByYear: { '2026': 0 }, otpLastPostedMonth: '2026-02', currentMonth: '2026-03',
    }), LABELS);
    expect(rule.amount).toBe(2_500);                          // 600 000 × 5% / 12
    expect(rule.amountByMonth).toEqual({ '2026-03': 2_500 + 5_000 });
    expect(rule.otpBonusByYear).toEqual({ '2025': 0, '2026': 5_000 });
  });

  it('a bonus entered after its month was posted lands in the next month, and the year sums to the full figure', () => {
    // March posts on its first load, before the bonus is entered later in March.
    const run = simulate({
      from: '2026-01', to: '2026-12', lastPosted: '2025-12',
      bonusesAt: m => (m >= '2026-04' ? [MARCH_BONUS] : []),
    });
    expect(run.moved['2026-03']).toBe(2_500);
    expect(run.moved['2026-04']).toBe(2_500 + 5_000);
    expect(run.moved['2026-05']).toBe(2_500);
    expect(run.total).toBe(35_000);                            // what the Pension page shows
    expect(run.posted).toEqual({ '2026': 5_000 });
  });

  it('a back-dated bonus catches up in the next posting, once', () => {
    const jan: Bonus = { date: '2026-01-15', amount: 40_000, type: 'annual' };
    const run = simulate({
      from: '2026-01', to: '2026-12', lastPosted: '2025-12',
      bonusesAt: m => (m >= '2026-07' ? [jan] : []),
    });
    expect(run.moved['2026-07']).toBe(2_500 + 2_000);
    expect(run.total).toBe(30_000 + 2_000);
  });

  it('turning the setting on mid-year posts the year\'s bonus share so far in the next month', () => {
    const run = simulate({
      from: '2026-01', to: '2026-12', lastPosted: '2025-12',
      bonusesAt: () => [MARCH_BONUS], includeAt: m => m >= '2026-07',
    });
    expect(run.moved['2026-06']).toBe(2_500);
    expect(run.moved['2026-07']).toBe(2_500 + 5_000);
    expect(run.total).toBe(35_000);
  });

  it('posts no bonus with the setting off, and none for a bonus dated after the month', () => {
    const off = pensionAccrualRules(input({ ...base, bonuses: [MARCH_BONUS], otpLastPostedMonth: '2026-03', currentMonth: '2026-04' }), LABELS)[0];
    expect(off.amountByMonth).toBeUndefined();
    expect(off.otpBonusByYear).toEqual({ '2025': 0, '2026': 0 }); // tracked, nothing posted
    const early = pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses: [MARCH_BONUS], otpLastPostedMonth: '2026-01', currentMonth: '2026-02',
    }), LABELS)[0];
    expect(early.amountByMonth).toBeUndefined();
  });

  it('a truthy non-boolean setting counts as off', () => {
    const rule = pensionAccrualRules(input({
      ...base, otpIncludesBonuses: 'yes' as unknown as boolean, bonuses: [MARCH_BONUS],
      otpLastPostedMonth: '2026-03', currentMonth: '2026-04',
    }), LABELS)[0];
    expect(rule.otpBonusByYear).toEqual({ '2025': 0, '2026': 0 });
    expect(rule.amountByMonth).toBeUndefined();
  });

  it('with the setting off it keeps tracking the year, so switching on in January settles December', () => {
    const dec: Bonus = { date: '2025-12-20', amount: 100_000, type: 'annual' };
    // Running since mid-2025 with the setting off; the December bonus is entered
    // in January, and the setting is switched on in January after January posted.
    const run = simulate({
      from: '2025-07', to: '2026-03', lastPosted: '2025-06',
      bonusesAt: m => (m >= '2026-01' ? [dec] : []), includeAt: m => m >= '2026-02',
    });
    expect(run.moved['2026-01']).toBe(2_500);
    expect(run.moved['2026-02']).toBe(2_500 + 5_000);
    expect(run.moved['2026-03']).toBe(2_500);
    expect(run.posted).toEqual({ '2025': 5_000 });
  });

  it('keeps the 12G cap through a multi-month catch-up', () => {
    // 2026 cap 1 638 588: fixed 1 600 000 leaves 38 588 of room for bonuses.
    const run = simulate({
      income: 1_600_000, from: '2026-04', to: '2026-12', lastPosted: '2026-01',
      bonusesAt: () => [MARCH_BONUS, { date: '2026-09-01', amount: 50_000, type: 'annual' }],
    });
    // April catches up Feb–Apr: three fixed twelfths plus the capped bonus share.
    expect(run.moved['2026-04']).toBe(Math.round(3 * 80_000 / 12 + 38_588 * 0.05));
    expect(run.moved['2026-09']).toBe(Math.round(80_000 / 12));
    expect(run.posted?.['2026']).toBeCloseTo(38_588 * 0.05, 6);
  });

  it('never claws back a bonus edited down, and posts again only for pay above what was posted', () => {
    const posted: OtpPostedRecord = { 'bonus:m': { kind: 'bonus', date: '2026-03-25', pay: 100_000, otp: 5_000 } };
    const due = (amount: number) => pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses: amount ? [{ ...MARCH_BONUS, id: 'm', amount }] : [],
      otpBonusPosted: posted, otpLastPostedMonth: '2026-05', currentMonth: '2026-06',
    }), LABELS)[0].otpBonusByYear;
    expect(due(0)).toEqual({ '2025': 0, '2026': 0 });
    expect(due(60_000)).toEqual({ '2025': 0, '2026': 0 });
    expect(due(150_000)).toEqual({ '2025': 0, '2026': 2_500 });
  });

  it('settles a December bonus entered in January, but only for a year it tracked (older per-year data)', () => {
    const dec: Bonus = { date: '2025-12-20', amount: 100_000, type: 'annual' };
    const due = (posted: Record<string, number>) => pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses: [dec], otpBonusPostedByYear: posted, otpLastPostedMonth: '2026-01', currentMonth: '2026-02',
    }), LABELS)[0].otpBonusByYear;
    expect(due({ '2025': 0, '2026': 0 })).toEqual({ '2025': 5_000, '2026': 0 });
    expect(due({ '2026': 0 })).toEqual({ '2025': 0, '2026': 0 });
  });

  it('counts bonuses earned before auto-post was switched on as already in the balance', () => {
    const scheme = { otpIncludesBonuses: true, otpEmployerPct: 5, otpEmployeePct: 0 };
    const baseline = otpBonusBaseline(600_000, [MARCH_BONUS, { date: '2025-06-01', amount: 20_000, type: 'annual' }], [], scheme, '2026-05');
    expect(sumByYear(baseline)).toEqual({ '2025': 1_000, '2026': 5_000 });
    const run = simulate({
      from: '2026-06', to: '2026-12', lastPosted: '2026-05', posted: baseline, bonusesAt: () => [MARCH_BONUS],
    });
    expect(run.total).toBe(7 * 2_500);
  });

  it('drops a row\'s record once its year can no longer settle', () => {
    const posted: OtpPostedRecord = {
      'bonus:old': { kind: 'bonus', date: '2024-06-01', pay: 1, otp: 9 },
      'bonus:kept': { kind: 'bonus', date: '2025-06-01', pay: 1, otp: 9 },
    };
    const [rule] = pensionAccrualRules(input({
      ...base, otpBonusPosted: posted, otpLastPostedMonth: '2026-03', currentMonth: '2026-04',
    }), LABELS);
    expect(rule.otpBonusRecord?.drop).toEqual(['bonus:old']);
  });

  it('prices each month of a catch-up across New Year on its own year', () => {
    const rule = pensionAccrualRules(input({ ...base, pensionableIncome: 2_000_000,
      otpLastPostedMonth: '2025-11', currentMonth: '2026-01' }), LABELS)[0];
    expect(rule.amount).toBeCloseTo(12 * 136_549 * 0.05 / 12, 6);
    expect(rule.amountByMonth).toEqual({ '2025-12': 12 * 130_160 * 0.05 / 12 });
  });

  it('a declined catch-up across New Year records the new year, and last year\'s late bonus still settles', () => {
    const nov: Bonus = { date: '2025-11-20', amount: 100_000, type: 'annual' };
    const jan: Bonus = { date: '2026-01-20', amount: 40_000, type: 'annual' };
    const dec: Bonus = { date: '2025-12-15', amount: 20_000, type: 'annual' };
    const rulesAt = (month: string, pension: Pension, bonuses: Bonus[]) => pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses,
      otpBonusPosted: pension.otpBonusPosted, otpBonusPostedByYear: pension.otpBonusPostedByYear,
      otpLastPostedMonth: pension.otpLastPostedMonth, currentMonth: month,
    }), LABELS);
    // Last posted in October; the app is next opened in February and the user declines.
    let pension = { otpLastPostedMonth: '2025-10', otpBonusPostedByYear: { '2025': 0 } } as Partial<Pension> as Pension;
    const [declined] = catchupPostings(rulesAt('2026-02', pension, [nov, jan]), STATE, '2026-02', { [PENSION_OTP_RULE_ID]: 'one' });
    expect(declined.monthsDue).toBe(1);
    expect(declined.newBalance).toBe(2_500 + 5_000 + 2_000);   // one fixed twelfth plus the bonus share to date
    pension = stampPension(pension, new Set([PENSION_OTP_RULE_ID]), '2026-02', [declined]);
    expect(pension.otpLastPostedMonth).toBe('2026-02');
    expect(sumByYear(pension.otpBonusPosted)).toEqual({ '2025': 5_000, '2026': 2_000 });
    // A December bonus entered in March settles once, against last year's record.
    const [march] = rulesAt('2026-03', pension, [nov, dec, jan]);
    expect(march.otpBonusByYear).toEqual({ '2025': 1_000, '2026': 0 });
    expect(march.amountByMonth).toEqual({ '2026-03': 2_500 + 1_000 });
  });

  it('settles every year between the stamp and now, and still leaves an untracked year out', () => {
    const pay = [
      { date: '2025-11-20', amount: 100_000, type: 'annual' as const },
      { date: '2026-06-10', amount: 100_000, type: 'annual' as const },
      { date: '2027-01-20', amount: 40_000, type: 'annual' as const },
    ];
    const due = (posted: Record<string, number>, stamp: string) => pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses: pay, otpBonusPostedByYear: posted, otpLastPostedMonth: stamp, currentMonth: '2027-02',
    }), LABELS)[0].otpBonusByYear;
    expect(due({ '2025': 0 }, '2025-10')).toEqual({ '2025': 5_000, '2026': 5_000, '2027': 2_000 });
    // With the stamp this year, last year settles only with a record (older per-year data).
    expect(due({ '2027': 0 }, '2027-01')).toEqual({ '2026': 0, '2027': 2_000 });
  });

  it('a catch-up across two year changes settles the year between, confirmed or declined', () => {
    const nov: Bonus = { date: '2025-11-20', amount: 100_000, type: 'annual' };
    const jun: Bonus = { date: '2026-06-10', amount: 100_000, type: 'annual' };
    const jan: Bonus = { date: '2027-01-20', amount: 40_000, type: 'annual' };
    const rulesAt = (month: string, pension: Pension, bonuses: Bonus[]) => pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses,
      otpBonusPosted: pension.otpBonusPosted, otpBonusPostedByYear: pension.otpBonusPostedByYear,
      otpLastPostedMonth: pension.otpLastPostedMonth, currentMonth: month,
    }), LABELS);
    // Last posted in October 2025; the app is next opened in February 2027.
    const pension = { otpLastPostedMonth: '2025-10', otpBonusPostedByYear: { '2025': 0 } } as Partial<Pension> as Pension;
    const rules = rulesAt('2027-02', pension, [nov, jun, jan]);
    expect(rules[0].otpBonusByYear).toEqual({ '2025': 5_000, '2026': 5_000, '2027': 2_000 });
    const [all] = catchupPostings(rules, STATE, '2027-02', { [PENSION_OTP_RULE_ID]: 'all' });
    expect(all.monthsDue).toBe(16);
    expect(all.newBalance).toBeCloseTo(16 * 2_500 + 12_000, 6);
    const [declined] = catchupPostings(rules, STATE, '2027-02', { [PENSION_OTP_RULE_ID]: 'one' });
    expect(declined.monthsDue).toBe(1);
    expect(declined.newBalance).toBe(2_500 + 12_000);   // one fixed twelfth plus every year's bonus share
    const stamped = stampPension(pension, new Set([PENSION_OTP_RULE_ID]), '2027-02', [declined]);
    expect(sumByYear(stamped.otpBonusPosted)).toEqual({ '2026': 5_000, '2027': 2_000 });
    // A December 2026 bonus entered in March settles once, against the year between's record.
    const dec: Bonus = { date: '2026-12-15', amount: 20_000, type: 'annual' };
    const [march] = rulesAt('2027-03', stamped, [nov, jun, dec, jan]);
    expect(march.otpBonusByYear).toEqual({ '2026': 1_000, '2027': 0 });
  });
});

describe('isPensionRuleId', () => {
  it('recognises the two synthesized ids and nothing else', () => {
    expect(isPensionRuleId('pension:otp')).toBe(true);
    expect(isPensionRuleId('pension:ips')).toBe(true);
    expect(isPensionRuleId('some-expense-id')).toBe(false);
  });
});

describe('switching auto-post on', () => {
  const pension: Parameters<typeof switchAutoPostOn>[0] = {
    otpAutoPost: false, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0, otpIncludesBonuses: true,
    otpLastPostedMonth: '2026-02', ipsLastPostedMonth: '2026-02', otpBonusPostedByYear: { '2026': 0 },
  };
  const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const }];

  it('re-stamps to this month with a fresh bonus baseline, so the months it was off are not caught up', () => {
    const otp = switchAutoPostOn(pension, 'otp', 600_000, bonuses, '2026-07');
    expect(otp.otpAutoPost).toBe(true);
    expect(otp.otpLastPostedMonth).toBe('2026-07');
    expect(sumByYear(otp.otpBonusPosted)).toEqual({ '2026': 5_000 });
    const [rule] = pensionAccrualRules(input({
      ...otp, ipsAutoPost: false, pensionableIncome: 600_000, otpIncludesBonuses: true, bonuses, currentMonth: '2026-08',
    }), LABELS);
    expect(rule.amountByMonth).toBeUndefined();
    expect(rule.amount).toBe(2_500);
    expect(rule.lastPostedMonth).toBe('2026-07');
  });

  it('keeps a stamp already at this month and its bonus record, so a quick off/on swallows nothing', () => {
    const posted = { ...pension, otpLastPostedMonth: '2026-07', otpBonusPostedByYear: { '2026': 0 } };
    const otp = switchAutoPostOn({ ...posted, otpAutoPost: false }, 'otp', 600_000, bonuses, '2026-07');
    expect(otp.otpAutoPost).toBe(true);
    expect(otp.otpLastPostedMonth).toBe('2026-07');
    expect(otp.otpBonusPostedByYear).toEqual({ '2026': 0 });
    // The March bonus entered since July posted still lands in August.
    const [rule] = pensionAccrualRules(input({
      ...otp, ipsAutoPost: false, pensionableIncome: 600_000, otpIncludesBonuses: true, bonuses, currentMonth: '2026-08',
    }), LABELS);
    expect(rule.amountByMonth).toEqual({ '2026-08': 2_500 + 5_000 });
    const ips = switchAutoPostOn({ ...pension, ipsLastPostedMonth: '2026-07' }, 'ips', 600_000, bonuses, '2026-07');
    expect(ips.ipsLastPostedMonth).toBe('2026-07');
  });

  it('re-stamps IPS and leaves OTP alone', () => {
    const ips = switchAutoPostOn(pension, 'ips', 600_000, bonuses, '2026-07');
    expect(ips.ipsLastPostedMonth).toBe('2026-07');
    expect(ips.otpLastPostedMonth).toBe('2026-02');
    expect(ips.otpBonusPostedByYear).toEqual({ '2026': 0 });
  });

  it('a loaded pension already stamped, or switched off, is returned unchanged', () => {
    expect(stampUnstampedAutoPost(pension, 600_000, bonuses, '2026-07')).toBe(pension);
    const on = { ...pension, otpAutoPost: true, ipsAutoPost: true };
    expect(stampUnstampedAutoPost(on, 600_000, bonuses, '2026-07')).toBe(on);
  });
});

describe('pensionAccrualRules — OTP overtime and the scheme\'s job', () => {
  const base = { ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0, pensionableIncome: 600_000 };
  const overtime = [{ date: '2026-03-10', amount: 20_000, jobId: 'a' }];
  const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const, jobId: 'b' }];
  const due = { otpBonusPostedByYear: { '2026': 0 }, otpLastPostedMonth: '2026-02', currentMonth: '2026-03' };

  it('posts the overtime share in its month when the scheme counts overtime', () => {
    const [rule] = pensionAccrualRules(input({ ...base, ...due, otpIncludesOvertime: true, overtime }), LABELS);
    expect(rule.amountByMonth).toEqual({ '2026-03': 2_500 + 1_000 });   // 20 000 × 5%
    expect(rule.otpBonusByYear).toEqual({ '2025': 0, '2026': 1_000 });
  });

  it('posts on-call pay by the on-call setting, not the overtime one', () => {
    const onCall = [{ ...overtime[0], kind: 'onCall' as const }];
    const post = (over: object) => pensionAccrualRules(input({ ...base, ...due, overtime: onCall, ...over }), LABELS)[0].otpBonusByYear;
    expect(post({})).toEqual({ '2025': 0, '2026': 1_000 });
    expect(post({ otpIncludesOnCall: false, otpIncludesOvertime: true })).toEqual({ '2025': 0, '2026': 0 });
  });

  it('posts nothing for overtime with the setting off, but keeps the year tracked', () => {
    const [rule] = pensionAccrualRules(input({ ...base, ...due, overtime }), LABELS);
    expect(rule.amountByMonth).toBeUndefined();
    expect(rule.otpBonusByYear).toEqual({ '2025': 0, '2026': 0 });
  });

  it('with a job linked, posts only that job\'s bonuses and overtime', () => {
    const scheme = { otpIncludesBonuses: true, otpIncludesOvertime: true };
    const all = pensionAccrualRules(input({ ...base, ...due, ...scheme, overtime, bonuses }), LABELS)[0];
    expect(all.otpBonusByYear).toEqual({ '2025': 0, '2026': 6_000 });
    const onlyA = pensionAccrualRules(input({ ...base, ...due, ...scheme, otpJobId: 'a', overtime, bonuses }), LABELS)[0];
    expect(onlyA.otpBonusByYear).toEqual({ '2025': 0, '2026': 1_000 });
  });
});

describe('pay imported from old payslips', () => {
  const pension = {
    otpAutoPost: true, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0, otpIncludesBonuses: true,
    otpLastPostedMonth: '2027-01', otpBonusPosted: {} as OtpPostedRecord,
  };
  const added = {
    bonuses: [{ id: 'bon-new', date: '2026-11-20', amount: 10_000, type: 'annual' as const }],
    overtime: Array.from({ length: 12 }, (_, i) =>
      ({ id: `ot-${i}`, date: `2026-${String(i + 1).padStart(2, '0')}-20`, amount: 6_000, kind: 'onCall' as const })),
  };
  /** What February 2027 posts after the import, with the balance confirmed in `confirmed`. */
  const february = (confirmed: string | undefined, over: object = {}, before: PensionAccrualInput['bonuses'] = []) => {
    const p = pensionAfterPayImport({ ...pension, ...over }, added, confirmed, 600_000, before, [], [], '2027-02');
    const [rule] = pensionAccrualRules(input({
      ...p, pensionableIncome: 600_000, currentMonth: '2027-02', bonuses: [...before, ...added.bonuses], overtime: added.overtime,
    }), LABELS);
    return rule.amountByMonth?.['2027-02'] ?? rule.amount;
  };

  it('posts nothing for rows from before the month the balance was confirmed', () => {
    expect(february('2027-01')).toBe(2_500);
  });

  it('posts rows from the confirmed month and later', () => {
    // November and December on-call, and the November bonus: 22 000 × 5 %.
    expect(february('2026-11')).toBeCloseTo(2_500 + 1_100, 6);
  });

  it('posts every row when the balance was never confirmed', () => {
    expect(february(undefined)).toBeCloseTo(2_500 + 4_100, 6);
  });

  it('settles a row the scheme does not count now, so a later change does not post it', () => {
    const p = pensionAfterPayImport({ ...pension, otpIncludesOnCall: false }, added, '2027-01', 600_000, [], [], [], '2027-02');
    expect(p.otpBonusPosted?.['overtime:ot-3']).toEqual({ kind: 'overtime', date: '2026-04-20', pay: 6_000, otp: 0 });
  });

  it('makes an older per-year record per row first, and keeps what it posted', () => {
    const before = [{ id: 'b-old', date: '2026-03-10', amount: 20_000, type: 'annual' as const }];
    const older = { otpBonusPosted: undefined, otpBonusPostedByYear: { '2026': 1_000, '2027': 0 } };
    expect(february('2027-01', older, before)).toBe(2_500);
    const p = pensionAfterPayImport({ ...pension, ...older }, added, '2027-01', 600_000, before, [], [], '2027-02');
    expect(p.otpBonusPosted?.['bonus:b-old']).toMatchObject({ pay: 20_000, otp: 1_000 });
    expect(p.otpBonusPostedByYear).toBeUndefined();
  });

  it('changes nothing when auto-post was never on', () => {
    const off = { ...pension, otpLastPostedMonth: undefined };
    expect(pensionAfterPayImport(off, added, '2027-01', 600_000, [], [], [], '2027-02')).toBe(off);
  });
});

describe('switching auto-post on — overtime', () => {
  const pension: Parameters<typeof switchAutoPostOn>[0] = { otpAutoPost: false, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0 };
  const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const }];
  const earlyOvertime = { date: '2026-04-10', amount: 20_000 };
  const lateOvertime = { date: '2026-09-10', amount: 40_000 };

  it('counts overtime earned before switching on as in the balance when the scheme counts it', () => {
    const otp = switchAutoPostOn({ ...pension, otpIncludesOvertime: true, otpIncludesBonuses: true }, 'otp', 600_000, bonuses, '2026-07', [earlyOvertime]);
    expect(sumByYear(otp.otpBonusPosted)).toEqual({ '2026': 6_000 });
  });

  it('an overtime-only scheme leaves bonuses out of the baseline, so they do not hold back overtime posts', () => {
    const otp = switchAutoPostOn({ ...pension, otpIncludesOvertime: true }, 'otp', 600_000, bonuses, '2026-07', [earlyOvertime]);
    expect(sumByYear(otp.otpBonusPosted)).toEqual({ '2026': 1_000 });
    const [rule] = pensionAccrualRules(input({
      ...otp, ipsAutoPost: false, pensionableIncome: 600_000, otpIncludesOvertime: true,
      bonuses, overtime: [earlyOvertime, lateOvertime], currentMonth: '2026-09', otpLastPostedMonth: '2026-08',
    }), LABELS);
    expect(rule.otpBonusByYear).toEqual({ '2025': 0, '2026': 2_000 }); // 40 000 × 5%
  });

  it('the baseline counts only what the scheme counts', () => {
    expect(sumByYear(switchAutoPostOn(pension, 'otp', 600_000, bonuses, '2026-07', [earlyOvertime]).otpBonusPosted))
      .toEqual({});
    expect(sumByYear(switchAutoPostOn({ ...pension, otpIncludesBonuses: true }, 'otp', 600_000, bonuses, '2026-07', [earlyOvertime]).otpBonusPosted))
      .toEqual({ '2026': 5_000 });
  });

  it('a loaded pension takes its baseline from the loaded overtime', () => {
    const defaults: Pension = {
      otpBalance: 0, otpEmployerPct: 5, otpEmployeePct: 0, otpGrowthRate: 5, otpIncludesBonuses: false, otpIncludesOvertime: false,
      ipsBalance: 0, ipsAnnualContribution: 0, ipsGrowthRate: 7, birthYear: 0, retirementAge: 67, folketrygdBeholdning: 0,
      folketrygdSingle: true, pensionPayoutYears: 10, afpEligible: false, otpAutoPost: false, ipsAutoPost: false,
    };
    const data = {
      pension: { ...defaults, otpAutoPost: true, otpIncludesOvertime: true },
      salaries: [{ id: 's', jobId: 'a', effectiveDate: '2026-01', grossAnnual: 600_000, changeType: 'initial' as const }],
      jobs: [{ id: 'a', startDate: '2026-01', endDate: null, employer: 'E', role: 'R', contractedHoursPerWeek: 37.5 }],
      overtime: [{ id: 'o', date: '2026-04-10', hours: 10, amount: 20_000 }],
    };
    const out = stampLoadedPension(data, undefined, defaults, '2026-07');
    expect(sumByYear(out.pension?.otpBonusPosted)).toEqual({ '2026': 1_000 });
  });
});

describe('changing the OTP base settings while auto-post runs', () => {
  type P = Parameters<typeof changeOtpScheme>[0];
  const start: P = { otpAutoPost: false, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0 };
  const JOBS = [{ id: 'a' }, { id: 'b' }];
  /** The OTP rule's extra (bonus and overtime) share for `month`, per year. */
  const extra = (
    p: P, bonuses: Parameters<typeof changeOtpScheme>[3], overtime: Parameters<typeof changeOtpScheme>[4], month: string, income = 600_000,
  ) =>
    pensionAccrualRules(input({
      ...p, otpAutoPost: true, ipsAutoPost: false, pensionableIncome: income, bonuses, overtime, currentMonth: month,
    }), LABELS)[0].otpBonusByYear;

  it('turning overtime on does not back-post overtime from months already posted', () => {
    const overtime = [{ date: '2025-10-10', amount: 40_000 }, { date: '2026-03-10', amount: 20_000 }];
    const on = switchAutoPostOn(start, 'otp', 600_000, [], '2026-05', overtime);
    expect(sumByYear(on.otpBonusPosted)).toEqual({});
    const changed = changeOtpScheme(on, { otpIncludesOvertime: true }, 600_000, [], overtime, JOBS, '2026-06');
    expect(extra(changed, [], overtime, '2026-06')).toEqual({ '2025': 0, '2026': 0 });
    // Overtime dated after the stamp still posts in full.
    const later = [...overtime, { date: '2026-06-10', amount: 20_000 }];
    expect(extra(changed, [], later, '2026-06')).toEqual({ '2025': 0, '2026': 1_000 });
  });

  it('turning bonuses on after an overtime-only start does not back-post earlier bonuses', () => {
    const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const }];
    const overtime = [{ date: '2026-04-10', amount: 20_000 }];
    const on = switchAutoPostOn({ ...start, otpIncludesOvertime: true }, 'otp', 600_000, bonuses, '2026-05', overtime);
    const changed = changeOtpScheme(on, { otpIncludesBonuses: true }, 600_000, bonuses, overtime, JOBS, '2026-06');
    expect(extra(changed, bonuses, overtime, '2026-06')).toEqual({ '2025': 0, '2026': 0 });
    const later = [...bonuses, { date: '2026-08-25', amount: 40_000, type: 'annual' as const }];
    expect(extra(changed, later, overtime, '2026-08')).toEqual({ '2025': 0, '2026': 2_000 });
  });

  it('changing the job link does not back-post the other job\'s earlier pay', () => {
    const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const, jobId: 'b' }];
    const on = switchAutoPostOn({ ...start, otpIncludesBonuses: true, otpJobId: 'a' }, 'otp', 600_000, bonuses, '2026-05');
    expect(sumByYear(on.otpBonusPosted)).toEqual({});
    const cleared = changeOtpScheme(on, { otpJobId: undefined }, 600_000, bonuses, [], JOBS, '2026-06');
    expect(cleared.otpJobId).toBeUndefined();
    expect(extra(cleared, bonuses, [], '2026-06')).toEqual({ '2025': 0, '2026': 0 });
  });

  it('keeps a share the old settings still owed (a late entry) owed', () => {
    // Bonuses on, stamped May with nothing posted; an April bonus entered late is owed 5 000.
    const posted: P = {
      ...start, otpAutoPost: true, otpIncludesBonuses: true, otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2026': 0 },
    };
    const bonuses = [{ date: '2026-04-25', amount: 100_000, type: 'annual' as const }];
    const changed = changeOtpScheme(posted, { otpIncludesOvertime: true }, 600_000, bonuses, [], JOBS, '2026-06');
    expect(extra(changed, bonuses, [], '2026-06')).toEqual({ '2025': 0, '2026': 5_000 });
  });

  const SALARIED_JOBS = [
    { id: 'a', startDate: '2026-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 },
    { id: 'b', startDate: '2026-01', endDate: null, employer: 'B', role: 'R', contractedHoursPerWeek: 37.5 },
  ];
  const SALARIES = [
    { id: 'sa', jobId: 'a', effectiveDate: '2026-01', grossAnnual: 600_000, changeType: 'initial' as const },
    { id: 'sb', jobId: 'b', effectiveDate: '2026-01', grossAnnual: 900_000, changeType: 'initial' as const },
  ];

  it('removing the linked job clears the link from the next unposted month on', () => {
    const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const, jobId: 'b' }];
    const on = switchAutoPostOn({ ...start, otpIncludesBonuses: true, otpJobId: 'a' }, 'otp', 1_500_000, bonuses, '2026-05');
    const removed = pensionAfterJobRemoved(on, 'a', SALARIES, SALARIED_JOBS, bonuses, [], '2026-06');
    expect(removed.otpJobId).toBeUndefined();
    expect(extra(removed, bonuses, [], '2026-06', 900_000)).toEqual({ '2025': 0, '2026': 0 });
    expect(pensionAfterJobRemoved(on, 'b', SALARIES, SALARIED_JOBS, bonuses, [], '2026-06')).toBe(on);
  });

  it('rebases a job removal on the fixed pay of the jobs that remain', () => {
    // With both jobs (1.5M) the 12G room is small; the next posting uses only B's 900 000.
    const overtime = [{ date: '2026-02-01', amount: 300_000, jobId: 'b' }];
    const linked: P = {
      ...start, otpAutoPost: true, otpIncludesOvertime: true, otpJobId: 'a',
      otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2025': 0, '2026': 0 },
    };
    const removed = pensionAfterJobRemoved(linked, 'a', SALARIES, SALARIED_JOBS, [], overtime, '2026-05');
    expect(sumByYear(removed.otpBonusPosted)).toEqual({ '2026': 0 });   // B's overtime settled under the link, nothing posted
    expect(extra(removed, [], overtime, '2026-06', 900_000)).toEqual({ '2025': 0, '2026': 0 });
  });

  it('rebases a change made while auto-post is off, so switching back on in the stamp\'s month posts nothing old', () => {
    const bonuses = [{ date: '2026-02-01', amount: 100_000, type: 'performance' as const }];
    let p = switchAutoPostOn(start, 'otp', 600_000, bonuses, '2026-11');
    expect(sumByYear(p.otpBonusPosted)).toEqual({});
    p = { ...p, otpAutoPost: false };
    p = changeOtpScheme(p, { otpIncludesBonuses: true }, 600_000, bonuses, [], JOBS, '2026-11');
    p = switchAutoPostOn(p, 'otp', 600_000, bonuses, '2026-11');
    expect(extra(p, bonuses, [], '2026-12')).toEqual({ '2025': 0, '2026': 0 });
  });

  const DEFAULTS: Pension = {
    otpBalance: 0, otpEmployerPct: 5, otpEmployeePct: 0, otpGrowthRate: 5, otpIncludesBonuses: false, otpIncludesOvertime: false,
    ipsBalance: 0, ipsAnnualContribution: 0, ipsGrowthRate: 7, birthYear: 0, retirementAge: 67, folketrygdBeholdning: 0,
    folketrygdSingle: true, pensionPayoutYears: 10, afpEligible: false, otpAutoPost: false, ipsAutoPost: false,
  };

  it('relinking keeps a late entry the old link owed owed in full', () => {
    // Linked to A, a late A bonus owes 5 000 for a settled month. B's overtime is
    // settled under the old link, so only the owed A share posts, in full, though
    // the new settings' share to date is only 2 500 (the record goes below 0).
    const bonuses = [{ date: '2026-03-01', amount: 100_000, type: 'performance' as const, jobId: 'a' }];
    const overtime = [{ date: '2026-02-01', amount: 50_000, jobId: 'b' }];
    const linked: P = {
      ...start, otpAutoPost: true, otpIncludesBonuses: true, otpIncludesOvertime: true, otpJobId: 'a',
      otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2025': 0, '2026': 0 },
    };
    const relinked = changeOtpScheme(linked, { otpJobId: 'b' }, 600_000, bonuses, overtime, JOBS, '2026-05');
    expect(sumByYear(relinked.otpBonusPosted)).toEqual({ '2026': 0 });
    expect(extra(relinked, bonuses, overtime, '2026-06')).toEqual({ '2025': 0, '2026': 5_000 });
  });

  it('two steps (overtime on, then bonuses off) keep the owed late bonus owed', () => {
    const bonuses = [{ date: '2026-03-01', amount: 100_000, type: 'performance' as const }];   // late, owes 5 000
    const overtime = [{ date: '2026-02-01', amount: 20_000 }];
    const posted: P = {
      ...start, otpAutoPost: true, otpIncludesBonuses: true,
      otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2025': 0, '2026': 0 },
    };
    const step1 = changeOtpScheme(posted, { otpIncludesOvertime: true }, 600_000, bonuses, overtime, JOBS, '2026-05');
    expect(extra(step1, bonuses, overtime, '2026-06')).toEqual({ '2025': 0, '2026': 5_000 });
    // With bonuses off the new share to date is only the overtime's 1 000; the owed 5 000 still posts in full.
    const step2 = changeOtpScheme(step1, { otpIncludesBonuses: false }, 600_000, bonuses, overtime, JOBS, '2026-05');
    expect(extra(step2, bonuses, overtime, '2026-06')).toEqual({ '2025': 0, '2026': 5_000 });
  });

  describe('a late entry for a settled month survives later setting changes (600 000, 10%)', () => {
    const ten: P = { ...start, otpEmployerPct: 10, otpAutoPost: true };

    it('overtime on, then off again: the late bonus posts in full', () => {
      const overtime = [{ date: '2026-03-10', amount: 30_000 }];
      const bonuses = [{ date: '2026-11-25', amount: 50_000, type: 'annual' as const }];   // typed in after November posted
      const p: P = { ...ten, otpIncludesBonuses: true, otpLastPostedMonth: '2026-11', otpBonusPostedByYear: { '2026': 0 } };
      const on = changeOtpScheme(p, { otpIncludesOvertime: true }, 600_000, bonuses, overtime, JOBS, '2026-11');
      const off = changeOtpScheme(on, { otpIncludesOvertime: false }, 600_000, bonuses, overtime, JOBS, '2026-11');
      expect(extra(off, bonuses, overtime, '2026-12')).toEqual({ '2025': 0, '2026': 5_000 });
    });

    it('linking a job after another job\'s bonus posted: the late bonus posts in full', () => {
      // App-made ids hold when each row was made, so the older per-year total goes to the row made first.
      const bonuses = [
        { id: 'bon-m0000000-aaaaa', date: '2026-06-10', amount: 40_000, type: 'annual' as const, jobId: 'b' },   // already posted
        { id: 'bon-m1000000-bbbbb', date: '2026-11-25', amount: 50_000, type: 'annual' as const, jobId: 'a' },   // late
      ];
      const p: P = { ...ten, otpIncludesBonuses: true, otpLastPostedMonth: '2026-11', otpBonusPostedByYear: { '2026': 4_000 } };
      const linked = changeOtpScheme(p, { otpJobId: 'a' }, 600_000, bonuses, [], JOBS, '2026-11');
      expect(extra(linked, bonuses, [], '2026-12')).toEqual({ '2025': 0, '2026': 5_000 });
    });

    it('across New Year: a December bonus entered in January posts after overtime is turned off', () => {
      const overtime = [{ id: 'ot-m0000000-aaaaa', date: '2026-06-10', amount: 10_000 }];                          // already posted
      const bonuses = [{ id: 'bon-m1000000-bbbbb', date: '2026-12-20', amount: 9_000, type: 'annual' as const }];    // late
      const p: P = {
        ...ten, otpIncludesBonuses: true, otpIncludesOvertime: true,
        otpLastPostedMonth: '2026-12', otpBonusPostedByYear: { '2026': 1_000 },
      };
      const off = changeOtpScheme(p, { otpIncludesOvertime: false }, 600_000, bonuses, overtime, JOBS, '2027-01');
      expect(extra(off, bonuses, overtime, '2027-01')).toEqual({ '2026': 900, '2027': 0 });
    });
  });

  it('a job removal resolves the old link as it was before the removal, whichever job list it gets', () => {
    // Linked to A, B's March bonus is settled under the link; clearing it must not post it.
    const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const, jobId: 'b' }];
    const linked: P = {
      ...start, otpAutoPost: true, otpIncludesBonuses: true, otpJobId: 'a',
      otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2025': 0, '2026': 0 },
    };
    const before = pensionAfterJobRemoved(linked, 'a', SALARIES, SALARIED_JOBS, bonuses, [], '2026-05');
    const after = pensionAfterJobRemoved(linked, 'a', SALARIES, SALARIED_JOBS.filter(j => j.id !== 'a'), bonuses, [], '2026-05');
    expect(sumByYear(before.otpBonusPosted)).toEqual({ '2026': 0 });
    expect(after).toEqual(before);
  });

  it('an import that drops the linked job clears the link without back-posting', () => {
    const bonuses = [{ id: 'x', date: '2026-03-10', amount: 20_000, type: 'annual' as const, jobId: 'b' }];
    const pension: Pension = {
      ...DEFAULTS, otpAutoPost: true, otpIncludesBonuses: true, otpJobId: 'a',
      otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2025': 0, '2026': 0 },
    };
    const current = { pension, jobs: SALARIED_JOBS, salaries: SALARIES, bonuses, overtime: [] };
    const imported: Parameters<typeof rebaseImportedJobLink>[0] = { jobs: SALARIED_JOBS.filter(j => j.id !== 'a') };
    const data = rebaseImportedJobLink(imported, current, '2026-06');
    expect(data.pension?.otpJobId).toBeUndefined();
    expect(sumByYear(data.pension?.otpBonusPosted)).toEqual({ '2026': 0 });
    expect(extra(data.pension as P, bonuses, [], '2026-06', 900_000)).toEqual({ '2025': 0, '2026': 0 });
    // Nothing to do when the import keeps the job, carries its own pension, or has no jobs.
    const keep = { jobs: SALARIED_JOBS };
    expect(rebaseImportedJobLink(keep, current, '2026-06')).toBe(keep);
    const own = { jobs: [], pension };
    expect(rebaseImportedJobLink(own, current, '2026-06')).toBe(own);
  });

  it('toggling a setting off and on again in one month lands back on the same record', () => {
    const overtime = [{ date: '2026-03-10', amount: 40_000 }];
    const p: P = { ...start, otpAutoPost: true, otpLastPostedMonth: '2026-04', otpBonusPostedByYear: { '2025': 0, '2026': 0 } };
    const a = changeOtpScheme(p, { otpIncludesOvertime: true }, 600_000, [], overtime, JOBS, '2026-04');
    const b = changeOtpScheme(a, { otpIncludesOvertime: false }, 600_000, [], overtime, JOBS, '2026-04');
    const c = changeOtpScheme(b, { otpIncludesOvertime: true }, 600_000, [], overtime, JOBS, '2026-04');
    expect(c.otpBonusPosted).toEqual(a.otpBonusPosted);
    expect(extra(c, [], overtime, '2026-05')).toEqual({ '2025': 0, '2026': 0 });
  });

  it('a change in January with the stamp in December settles last year and posts this year\'s pay', () => {
    const overtime = [{ date: '2025-12-15', amount: 50_000 }, { date: '2026-01-10', amount: 10_000 }];
    const p: P = { ...start, otpAutoPost: true, otpLastPostedMonth: '2025-12', otpBonusPostedByYear: { '2025': 0 } };
    const changed = changeOtpScheme(p, { otpIncludesOvertime: true }, 600_000, [], overtime, JOBS, '2026-01');
    expect(sumByYear(changed.otpBonusPosted)).toEqual({ '2025': 0 });
    expect(extra(changed, [], overtime, '2026-01')).toEqual({ '2025': 0, '2026': 500 });   // only January's
  });

  it('at the 12G cap, overtime settled before the stamp keeps the room a later bonus would have had', () => {
    // Fixed 1 500 000 leaves 138 588 of room in 2026; the February overtime fills it.
    const overtime = [{ date: '2026-02-01', amount: 200_000 }];
    const bonuses = [{ date: '2026-06-01', amount: 200_000, type: 'performance' as const }];
    const p: P = {
      ...start, otpAutoPost: true, otpIncludesBonuses: true,
      otpLastPostedMonth: '2026-04', otpBonusPostedByYear: { '2025': 0, '2026': 0 },
    };
    const changed = changeOtpScheme(p, { otpIncludesOvertime: true }, 1_500_000, bonuses, overtime, JOBS, '2026-04');
    expect(sumByYear(changed.otpBonusPosted)).toEqual({ '2026': 0 });   // settled, with the room it takes
    expect(extra(changed, bonuses, overtime, '2026-06', 1_500_000)).toEqual({ '2025': 0, '2026': 0 });
  });

  it('a change after two year changes keeps the stamp year tracked, so its unposted pay still settles', () => {
    const bonuses = [{ date: '2025-11-20', amount: 100_000, type: 'annual' as const }];   // after the stamp, not posted yet
    const p: P = { ...start, otpAutoPost: true, otpIncludesBonuses: true, otpLastPostedMonth: '2025-10', otpBonusPostedByYear: { '2025': 0 } };
    const changed = changeOtpScheme(p, { otpIncludesOvertime: true }, 600_000, bonuses, [], JOBS, '2027-02');
    expect(sumByYear(changed.otpBonusPosted)).toEqual({});
    expect(extra(changed, bonuses, [], '2027-02')).toEqual({ '2025': 5_000, '2026': 0, '2027': 0 });
  });
});

describe('the per-row OTP record: edits, deletes, moves, pay and rate changes', () => {
  type P = Parameters<typeof changeOtpScheme>[0];
  type Row = { id?: string; date: string; amount: number; type: 'annual' | 'holiday_pay'; jobId?: string };
  type Ot = { id?: string; date: string; amount: number; jobId?: string };
  const STATE: AutomationState = {
    savings: {}, scalars: { bufferAccount: 0, portfolio: 0, bsu: 0, pensionOtp: 0, pensionIps: 0 },
    mortgage: 0, mortgageRate: 0, debts: {}, housingMode: 'homeowner',
  };
  const JOBS = [{ id: 'a' }, { id: 'b' }];
  /** 7 %, bonuses counted, switched on in February 2026 with nothing earned yet. */
  const start = (over: Partial<P> = {}): P => ({
    otpAutoPost: true, ipsAutoPost: false, otpEmployerPct: 7, otpEmployeePct: 0, otpIncludesBonuses: true,
    otpLastPostedMonth: '2026-02', otpBonusPosted: {}, ...over,
  });
  /** Post `month` as the app does on its first load, and return the pension after it and the bonus OTP it posted. */
  function post(p: P, month: string, bonuses: Row[], overtime: Ot[] = [], income = 600_000) {
    const [rule] = pensionAccrualRules(input({
      ...p, otpAutoPost: true, ipsAutoPost: false, otpJobId: otpSchemeFor(p, JOBS).otpJobId,
      pensionableIncome: income, bonuses, overtime, currentMonth: month,
    }), LABELS);
    const [posting] = computeAutomationPostings([rule], STATE, month);
    const bonus = Object.values(rule.otpBonusByYear ?? {}).reduce((a, b) => a + b, 0);
    return { pension: stampPension(p as Pension, new Set([PENSION_OTP_RULE_ID]), month, [posting]) as P, bonus };
  }
  /** Run months in order; `rowsAt` gives the rows as they stand when each month posts. */
  function run(p: P, months: [string, Row[], Ot[]?, number?][]) {
    const moved: Record<string, number> = {};
    for (const [month, rows, ot, income] of months) {
      const r = post(p, month, rows, ot ?? [], income);
      moved[month] = Math.round(r.bonus * 100) / 100;
      p = r.pension;
    }
    return { moved, total: Object.values(moved).reduce((a, b) => a + b, 0), pension: p };
  }
  const B: Row = { id: 'b', date: '2026-03-15', amount: 100_000, type: 'annual', jobId: 'a' };   // 7 000 of OTP

  it('a posted bonus moved to a later month, then a salary change and a delete, does not post again', () => {
    const x: Row = { id: 'x', date: '2026-03-01', amount: 10_000, type: 'annual', jobId: 'a' };
    const moved = { ...B, date: '2026-06-15' };
    const r = run(start(), [
      ['2026-03', [B, x]],
      ['2026-04', [moved, x]],
      ['2026-05', [moved], [], 650_000],
      ['2026-06', [moved], [], 650_000],
    ]);
    expect(r.moved).toEqual({ '2026-03': 7_700, '2026-04': 0, '2026-05': 0, '2026-06': 0 });
  });

  it('a bonus edited down and back up posts its OTP once', () => {
    const r = run(start(), [
      ['2026-03', [B]],
      ['2026-04', [{ ...B, amount: 50_000 }]],
      ['2026-05', [B]],
    ]);
    expect(r.total).toBe(7_000);
  });

  it('a bonus edited up posts only the extra pay', () => {
    const r = run(start(), [['2026-03', [B]], ['2026-04', [{ ...B, amount: 150_000 }]]]);
    expect(r.moved).toEqual({ '2026-03': 7_000, '2026-04': 3_500 });
  });

  it('a posted bonus deleted and typed in again does not post again, and holds back no other bonus', () => {
    const retyped = { ...B, id: 'b2' };
    const other: Row = { id: 'o', date: '2026-04-10', amount: 40_000, type: 'annual', jobId: 'a' };
    const r = run(start(), [
      ['2026-03', [B]],
      ['2026-04', [other]],          // B deleted: the April bonus posts in full
      ['2026-05', [retyped, other]], // B typed in again
    ]);
    expect(r.moved).toEqual({ '2026-03': 7_000, '2026-04': 2_800, '2026-05': 0 });
    expect(Object.keys(r.pension.otpBonusPosted ?? {}).sort()).toEqual(['bonus:b2', 'bonus:o']);
  });

  it('a posted bonus moved to the previous year does not post again', () => {
    const jan = { ...B, date: '2026-01-10' };
    const r = run(start({ otpLastPostedMonth: '2025-12' }), [
      ['2026-01', [jan]],
      ['2026-02', [{ ...jan, date: '2025-12-20' }]],
    ]);
    expect(r.moved).toEqual({ '2026-01': 7_000, '2026-02': 0 });
  });

  it('a late bonus left owed by a relink posts in full, but not once it is deleted', () => {
    // Linked to A, a late A bonus (owed 7 000) is typed in after May posted; B's overtime was settled under the link.
    const late: Row = { id: 'l', date: '2026-04-10', amount: 100_000, type: 'annual', jobId: 'a' };
    const ot: Ot = { id: 't', date: '2026-02-01', amount: 50_000, jobId: 'b' };
    const linked = start({ otpIncludesOvertime: true, otpJobId: 'a', otpLastPostedMonth: '2026-05' });
    const relinked = changeOtpScheme(linked, { otpJobId: 'b' }, 600_000, [late], [ot], JOBS, '2026-05');
    expect(relinked.otpBonusPosted?.['bonus:l']).toMatchObject({ otp: 0, owed: 7_000 });
    expect(post(relinked, '2026-06', [late], [ot]).bonus).toBe(7_000);
    expect(post(relinked, '2026-06', [], [ot]).bonus).toBe(0);
  });

  it('a salary change does not re-price a bonus already posted', () => {
    // Near 12G: at 1 500 000 the room left is 138 588, so a 200 000 bonus posts 7 % of that.
    const big: Row = { ...B, amount: 200_000 };
    const r = run(start(), [['2026-03', [big], [], 1_500_000], ['2026-04', [big], [], 1_400_000]]);
    expect(r.moved['2026-03']).toBeCloseTo(138_588 * 0.07, 1);
    expect(r.moved['2026-04']).toBe(0);
  });

  it('an OTP rate change does not re-price a bonus already posted, and prices later pay on the new rate', () => {
    const later: Row = { id: 'g', date: '2026-04-10', amount: 40_000, type: 'annual', jobId: 'a' };
    let r = post(start(), '2026-03', [B]);
    expect(r.bonus).toBe(7_000);
    r = post({ ...r.pension, otpEmployerPct: 10 }, '2026-04', [B, later]);
    expect(r.bonus).toBe(4_000);
    r = post({ ...r.pension, otpEmployerPct: 2 }, '2026-05', [B, later, { ...later, id: 'h', date: '2026-05-10' }]);
    expect(r.bonus).toBe(800);
  });

  it('applies a posting\'s change to the record as it is now, so a record written meanwhile is kept', () => {
    const [rule] = pensionAccrualRules(input({
      ...start(), ipsAutoPost: false, pensionableIncome: 600_000, bonuses: [B], currentMonth: '2026-03',
    }), LABELS);
    const [posting] = computeAutomationPostings([rule], STATE, '2026-03');
    const written: OtpPostedRecord = { 'overtime:z': { kind: 'overtime', date: '2026-01-05', pay: 5_000, otp: 0 } };
    const stamped = stampPension({ ...start(), otpBonusPosted: written } as Pension, new Set([PENSION_OTP_RULE_ID]), '2026-03', [posting]);
    expect(Object.keys(stamped.otpBonusPosted ?? {}).sort()).toEqual(['bonus:b', 'overtime:z']);
  });

  it('turns an older per-year record into a per-row one before an edit, so the total does not move to other rows', () => {
    const legacy: P = { ...start(), otpBonusPosted: undefined, otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2026': 7_000 } };
    const perRow = pensionBeforePayChange(legacy, 600_000, [B], [], JOBS, '2026-06');
    expect(perRow.otpBonusPosted).toEqual({ 'bonus:b': { kind: 'bonus', type: 'annual', date: '2026-03-15', jobId: 'a', pay: 100_000, otp: 7_000 } });
    expect(perRow.otpBonusPostedByYear).toBeUndefined();
    // B deleted, then a later bonus: it posts in full.
    const later: Row = { id: 'g', date: '2026-06-10', amount: 40_000, type: 'annual', jobId: 'a' };
    expect(post(perRow, '2026-06', [later]).bonus).toBe(2_800);
    expect(pensionBeforePayChange(perRow, 600_000, [], [], JOBS, '2026-06')).toBe(perRow);
  });

  it('a late bonus dated before one already posted takes only the 12G room left', () => {
    // Fixed 1 500 000 leaves 138 588 under 12G: 9 701.16 of OTP for the year's bonuses.
    const june: Row = { ...B, id: 'j', date: '2026-06-10' };
    const r = run(start(), [['2026-06', [june], [], 1_500_000], ['2026-07', [june, B], [], 1_500_000]]);
    expect(r.moved['2026-06']).toBe(7_000);
    expect(r.total).toBeCloseTo(138_588 * 0.07, 1);
  });

  it('an earlier bonus edited up takes only the 12G room left', () => {
    const june: Row = { ...B, id: 'j', date: '2026-06-10' };
    const r = run(start(), [
      ['2026-06', [{ ...B, amount: 50_000 }, june], [], 1_500_000],
      ['2026-07', [B, june], [], 1_500_000],
    ]);
    expect(r.moved['2026-07']).toBe(0);
    expect(r.total).toBeCloseTo(138_588 * 0.07, 1);
    // The room comes back once the June bonus is deleted: March posts the rest of its 7 000.
    expect(post(r.pension, '2026-08', [B], [], 1_500_000).bonus).toBeCloseTo(7_000 - 3_500, 1);
  });

  it('a deleted holiday pay row is not taken over by a bonus of another type on the same date', () => {
    const holiday: Row = { ...B, id: 'h', amount: 60_000, type: 'holiday_pay' };
    const r = run(start(), [['2026-03', [holiday]], ['2026-04', [{ ...B, id: 'n', amount: 50_000 }]]]);
    expect(r.moved).toEqual({ '2026-03': 0, '2026-04': 3_500 });
  });

  it('a posted bonus split into two on the same date posts its OTP once', () => {
    const r = run(start(), [
      ['2026-03', [B]],
      ['2026-04', [{ ...B, id: 's1', amount: 50_000 }, { ...B, id: 's2', amount: 50_000 }]],
      ['2026-05', [{ ...B, id: 's1', amount: 50_000 }, { ...B, id: 's2', amount: 50_000 }]],
    ]);
    expect(r.moved).toEqual({ '2026-03': 7_000, '2026-04': 0, '2026-05': 0 });
  });

  it('a retyped row takes over the deleted row with the same amount first', () => {
    const small: Row = { ...B, id: 'sm', amount: 20_000 };
    const r = run(start(), [
      ['2026-03', [small, B]],
      ['2026-04', [{ ...B, id: 'b2' }]],                     // both deleted, B typed in again
      ['2026-05', [{ ...B, id: 'b2' }, { ...small, id: 'sm2' }]],
    ]);
    expect(r.moved).toEqual({ '2026-03': 8_400, '2026-04': 0, '2026-05': 0 });
  });

  it('a share left owed by a relink is scaled down when the row is edited down', () => {
    const late: Row = { id: 'l', date: '2026-04-10', amount: 100_000, type: 'annual', jobId: 'a' };
    const linked = start({ otpEmployerPct: 5, otpJobId: 'a', otpLastPostedMonth: '2026-05' });
    const relinked = changeOtpScheme(linked, { otpJobId: 'b' }, 600_000, [late], [], JOBS, '2026-05');
    expect(relinked.otpBonusPosted?.['bonus:l']).toMatchObject({ otp: 0, owed: 5_000 });
    expect(post(relinked, '2026-06', [{ ...late, amount: 50_000 }]).bonus).toBe(2_500);
  });

  it('turns an older per-year record into a per-row one in the order the rows were entered, when their ids tell', () => {
    // Ids from the app carry the time they were made: P was entered first and posted; L is a late entry dated earlier.
    const P: Row = { ...B, id: 'bon-m0000000-aaaaa', date: '2026-04-10' };
    const L: Row = { ...B, id: 'bon-m1000000-bbbbb', date: '2026-03-01' };
    const legacy: P = { ...start(), otpBonusPosted: undefined, otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2026': 7_000 } };
    const perRow = pensionBeforePayChange(legacy, 600_000, [L, P], [], JOBS, '2026-06');
    expect(perRow.otpBonusPosted).toEqual({ [`bonus:${P.id}`]: { kind: 'bonus', type: 'annual', date: P.date, jobId: 'a', pay: 100_000, otp: 7_000 } });
    expect(post(perRow, '2026-06', [L, P]).bonus).toBe(7_000);   // the late entry posts
    expect(post(perRow, '2026-06', [P]).bonus).toBe(0);          // the late entry deleted: P does not post again
  });

  it('turns an older per-year record that does not cover every row into one where no delete can post again', () => {
    // Ids without a time (from the MCP server): every row counts as settled, sharing the total.
    const P: Row = { ...B, id: '7e3f2b9a-0000-4000-8000-000000000001', date: '2026-04-10' };
    const L: Row = { ...B, id: '7e3f2b9a-0000-4000-8000-000000000002', date: '2026-03-01' };
    const legacy: P = { ...start(), otpBonusPosted: undefined, otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2026': 7_000 } };
    const perRow = pensionBeforePayChange(legacy, 600_000, [L, P], [], JOBS, '2026-06');
    expect(Object.values(perRow.otpBonusPosted ?? {}).map(e => [e.pay, e.otp])).toEqual([[100_000, 3_500], [100_000, 3_500]]);
    expect(post(perRow, '2026-06', [P]).bonus).toBe(0);
    expect(post(perRow, '2026-06', [L]).bonus).toBe(0);
    expect(post(perRow, '2026-06', [L, P]).bonus).toBe(0);
  });

  it('turns an older per-year record with app ids and other ids into one where a late app row still posts', () => {
    // P (app id) and U (MCP id, no time) posted 14 000 through May; L (app id) was made in June, after the
    // last posting, so it is a late entry even though it is dated before P.
    const appId = (prefix: string, utc: number) => `${prefix}-${utc.toString(36)}-aaaaa`;
    const P: Row = { ...B, id: appId('bon', Date.UTC(2026, 3, 12)), date: '2026-04-10' };
    const U: Row = { ...B, id: '7e3f2b9a-0000-4000-8000-000000000001', date: '2026-03-05' };
    const L: Row = { ...B, id: appId('bon', Date.UTC(2026, 5, 2)), date: '2026-02-20' };
    const legacy: P = { ...start(), otpBonusPosted: undefined, otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2026': 14_000 } };
    const perRow = pensionBeforePayChange(legacy, 600_000, [L, U, P], [], JOBS, '2026-06');
    expect(Object.fromEntries(Object.entries(perRow.otpBonusPosted ?? {}).map(([k, e]) => [k, e.otp]))).toEqual({
      [`bonus:${P.id}`]: 7_000, [`bonus:${U.id}`]: 7_000,
    });
    expect(post(perRow, '2026-06', [L, U, P]).bonus).toBe(7_000);   // the late entry posts in full
    expect(post(perRow, '2026-06', [U, P]).bonus).toBe(0);
    expect(post(perRow, '2026-06', [L, P]).bonus).toBe(7_000);      // U deleted: nothing else posts again
  });

  it('turns an older per-year record with app ids and other ids into one where the other ids share what is left', () => {
    // P (app id, made first) takes its share; U and V (no time) share the 3 000 left and count as settled.
    const P: Row = { ...B, id: `bon-${Date.UTC(2026, 2, 1).toString(36)}-aaaaa`, date: '2026-04-10' };
    const U: Row = { ...B, id: '7e3f2b9a-0000-4000-8000-000000000001', date: '2026-03-05' };
    const V: Row = { ...B, id: '7e3f2b9a-0000-4000-8000-000000000002', date: '2026-03-06' };
    const legacy: P = { ...start(), otpBonusPosted: undefined, otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2026': 10_000 } };
    const perRow = pensionBeforePayChange(legacy, 600_000, [U, V, P], [], JOBS, '2026-06');
    expect(Object.fromEntries(Object.entries(perRow.otpBonusPosted ?? {}).map(([k, e]) => [k, e.otp]))).toEqual({
      [`bonus:${P.id}`]: 7_000, [`bonus:${U.id}`]: 1_500, [`bonus:${V.id}`]: 1_500,
    });
    for (const rows of [[U, V, P], [U, V], [V, P], [U]]) expect(post(perRow, '2026-06', rows).bonus).toBe(0);
  });

  it('deleting a job whose bonus posted does not hold back the other job\'s later bonus', () => {
    const jobs = [
      { id: 'a', startDate: '2026-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 },
      { id: 'b', startDate: '2026-01', endDate: null, employer: 'B', role: 'R', contractedHoursPerWeek: 37.5 },
    ];
    const salaries = [
      { id: 'sa', jobId: 'a', effectiveDate: '2026-01', grossAnnual: 600_000, changeType: 'initial' as const },
      { id: 'sb', jobId: 'b', effectiveDate: '2026-01', grossAnnual: 900_000, changeType: 'initial' as const },
    ];
    const posted = post(start(), '2026-03', [B], [], 1_500_000).pension;
    const removed = pensionAfterJobRemoved(posted, 'a', salaries, jobs, [B], [], '2026-06');
    const later: Row = { id: 'g', date: '2026-08-25', amount: 40_000, type: 'annual', jobId: 'b' };
    expect(post(removed, '2026-08', [later], [], 900_000).bonus).toBe(2_800);
  });
});

describe('OTP auto-post with on-call left out or last year\'s pay as the base', () => {
  const jobs: JobEntry[] = [{ id: 'a', startDate: '2024-01', endDate: null, employer: 'Firma', role: 'r', contractedHoursPerWeek: 37.5, onCallAnnual: 24_000 }];
  const salaries: SalaryEntry[] = [
    { id: 's1', jobId: 'a', effectiveDate: '2024-01', grossAnnual: 600_000, changeType: 'initial' },
    { id: 's2', jobId: 'a', effectiveDate: '2026-01', grossAnnual: 720_000, changeType: 'raise' },
  ];
  const bonuses = [
    { id: 'b25', date: '2025-03-10', amount: 48_000, type: 'annual' as const, jobId: 'a' },
    { id: 'b26', date: '2026-03-10', amount: 60_000, type: 'annual' as const, jobId: 'a' },
  ];
  const pay = { salaries, jobs, bonuses, overtime: [] };
  const rule = (month: string, over: Partial<PensionAccrualInput>) => pensionAccrualRules(input({
    ipsAutoPost: false, otpEmployeePct: 0, otpIncludesBonuses: true, currentMonth: month,
    pensionableIncome: otpPayBasis(pay, month), bonuses, otpBonusPosted: {}, ...over,
  }), LABELS)[0];
  const amountIn = (r: ReturnType<typeof rule>, m: string) => r.amountByMonth?.[m] ?? r.amount;

  it('posts the same as a plain amount with the default settings', () => {
    const over = { otpLastPostedMonth: '2026-02' };
    expect(rule('2026-03', over)).toEqual(rule('2026-03', { ...over, pensionableIncome: 744_000 }));
  });

  it('stamps a loaded pension when a job has no employer', () => {
    const { employer: _none, ...rest } = jobs[0];
    const data = { pension: { otpAutoPost: true, otpEmployerPct: 5, otpEmployeePct: 0 } as Pension, salaries, jobs: [rest as JobEntry], bonuses, overtime: [] };
    expect(stampLoadedPension(data, undefined, {} as Pension, '2026-05').pension?.otpLastPostedMonth).toBe('2026-05');
  });

  it('leaves on-call out of the monthly amount', () => {
    expect(rule('2026-05', { otpIncludesOnCall: false, otpIncludesBonuses: false, otpLastPostedMonth: '2026-04' }).amount).toBe(3_000);
  });

  it('spreads last year\'s pay, bonus included, over twelve months and does not post this year\'s bonus', () => {
    let total = 0;
    for (let m = 1; m <= 12; m++) {
      const month = `2026-${String(m).padStart(2, '0')}`;
      const r = rule(month, { otpUsesLastYearPay: true, otpLastPostedMonth: addMonthsKey(month, -1) });
      expect(r.otpBonusRecord?.set).toEqual({});
      total += amountIn(r, month);
    }
    expect(total).toBeCloseTo((600_000 + 24_000 + 48_000) * 0.05, 6);
  });

  it('takes each month of a catch-up across New Year on its own year\'s base', () => {
    const r = rule('2027-01', { otpUsesLastYearPay: true, otpLastPostedMonth: '2026-11' });
    expect(amountIn(r, '2026-12')).toBeCloseTo(672_000 * 0.05 / 12, 6);
    expect(amountIn(r, '2027-01')).toBeCloseTo((720_000 + 24_000 + 60_000) * 0.05 / 12, 6);
  });

  const pension = (over: Partial<Pension>): Pension => ({
    otpEmployerPct: 5, otpEmployeePct: 0, otpAutoPost: true, otpIncludesBonuses: true, otpLastPostedMonth: '2026-06', ...over,
    // The 2025 bonus posted in 2025.
    otpBonusPosted: { 'bonus:b25': { kind: 'bonus', type: 'annual', date: '2025-03-10', jobId: 'a', pay: 48_000, otp: 2_400 } },
  } as Pension);

  it('switching last year\'s pay on pays a bonus the old setting still owed, and no later one', () => {
    const p = changeOtpScheme(pension({}), { otpUsesLastYearPay: true }, otpPayBasis(pay, '2026-06'), bonuses, [], jobs, '2026-06');
    expect(p.otpBonusPosted?.['bonus:b26']).toMatchObject({ pay: 60_000, otp: 0, owed: 3_000 });
    const late = [...bonuses, { id: 'c', date: '2026-07-05', amount: 10_000, type: 'annual' as const, jobId: 'a' }];
    const r = pensionAccrualRules(input({
      ...p, ipsAutoPost: false, currentMonth: '2026-07', bonuses: late, pensionableIncome: otpPayBasis({ ...pay, bonuses: late }, '2026-07'),
    }), LABELS)[0];
    expect(amountIn(r, '2026-07')).toBeCloseTo(672_000 * 0.05 / 12 + 3_000, 6);
  });

  it('a switch in June: the bonus counts twice (on) or never (off), and the next full year is what the plan gives', () => {
    const flat = { ...pay, jobs: [{ ...jobs[0], onCallAnnual: null }], salaries: [salaries[0]] };
    /** The OTP posted per year from January 2026 to December 2027, switched to `to` once June 2026 is posted. */
    const run = (to: boolean) => {
      let p = pension({ otpUsesLastYearPay: !to, otpLastPostedMonth: '2025-12' });
      const total: Record<string, number> = { 2026: 0, 2027: 0 };
      for (let m = '2026-01'; m <= '2027-12'; m = addMonthsKey(m, 1)) {
        const r = pensionAccrualRules(input({ ...p, ipsAutoPost: false, currentMonth: m, bonuses, pensionableIncome: otpPayBasis(flat, m) }), LABELS)[0];
        total[m.slice(0, 4)] += amountIn(r, m);
        p = { ...p, otpLastPostedMonth: m, otpBonusPosted: applyOtpRecordChange(p.otpBonusPosted, r.otpBonusRecord!) };
        if (m === '2026-06') p = changeOtpScheme(p, { otpUsesLastYearPay: to }, otpPayBasis(flat, m), bonuses, [], flat.jobs, m);
      }
      return total;
    };
    const on = run(true);
    // 2026: six months of 600 000, the 2026 bonus, six months of 648 000 (2025 with its bonus).
    expect(on[2026]).toBeCloseTo(15_000 + 3_000 + 16_200, 6);
    expect(on[2027]).toBeCloseTo((600_000 + 60_000) * 0.05, 6); // the 2026 bonus again
    const off = run(false);
    expect(off[2026]).toBeCloseTo(16_200 + 15_000, 6); // the 2026 bonus never posts
    expect(off[2027]).toBeCloseTo(600_000 * 0.05, 6);
  });

  it('switching last year\'s pay off never back-posts a bonus dated through the stamp', () => {
    const p = changeOtpScheme(pension({ otpUsesLastYearPay: true }), { otpUsesLastYearPay: false }, otpPayBasis(pay, '2026-06'), bonuses, [], jobs, '2026-06');
    expect(p.otpBonusPosted?.['bonus:b26']).toMatchObject({ pay: 60_000, otp: 0 });
    expect(p.otpBonusPosted?.['bonus:b26'].owed).toBeUndefined();
    const r = pensionAccrualRules(input({
      ...p, ipsAutoPost: false, currentMonth: '2026-07', bonuses, pensionableIncome: otpPayBasis(pay, '2026-07'),
    }), LABELS)[0];
    expect(amountIn(r, '2026-07')).toBeCloseTo(744_000 * 0.05 / 12, 6);
  });
});
