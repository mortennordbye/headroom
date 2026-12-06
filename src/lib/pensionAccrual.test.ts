import { describe, it, expect } from 'vitest';
import {
  pensionAccrualRules, isPensionRuleId, otpBonusBaseline, otpBonusDue, addOtpBonusPosted, switchAutoPostOn, changeOtpScheme, pensionAfterJobRemoved, rebaseImportedJobLink,
  pensionAfterPayChanged,
  stampUnstampedAutoPost, stampLoadedPension, PENSION_OTP_RULE_ID, type PensionAccrualInput,
} from './pensionAccrual';
import { catchupPosting, stampPension } from './automationPlan';
import { computeAutomationPostings, type AutomationState } from './automation';
import { addMonthsKey } from './date';
import type { Pension } from '../context/FinanceContext';

const LABELS = { otp: 'OTP', ips: 'IPS' };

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
    from: string; to: string; lastPosted: string; posted?: Record<string, number>;
    bonusesAt: (month: string) => Bonus[]; includeAt?: (month: string) => boolean; income?: number;
  }) {
    let lastPosted = opts.lastPosted;
    let posted = opts.posted;
    const moved: Record<string, number> = {};
    for (let m = opts.from; m <= opts.to; m = addMonthsKey(m, 1)) {
      const [rule] = pensionAccrualRules(input({
        ...base, pensionableIncome: opts.income ?? base.pensionableIncome,
        otpIncludesBonuses: opts.includeAt ? opts.includeAt(m) : true,
        bonuses: opts.bonusesAt(m), otpBonusPostedByYear: posted,
        otpLastPostedMonth: lastPosted, currentMonth: m,
      }), LABELS);
      const [p] = computeAutomationPostings([rule], STATE, m);
      moved[m] = p.newBalance;
      if (rule.otpBonusByYear) posted = addOtpBonusPosted(posted, rule.otpBonusByYear, m);
      lastPosted = m;
    }
    const total = Object.values(moved).reduce((a, b) => a + b, 0);
    return { moved, posted, total };
  }
  const MARCH_BONUS: Bonus = { date: '2026-03-25', amount: 100_000, type: 'annual' };

  it('pins the monthly amount with the setting on: fixed twelfth, plus the bonus share once due', () => {
    const [rule] = pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses: [MARCH_BONUS],
      otpBonusPostedByYear: { '2026': 0 }, otpLastPostedMonth: '2026-02', currentMonth: '2026-03',
    }), LABELS);
    expect(rule.amount).toBe(2_500);                          // 600 000 × 5% / 12
    expect(rule.amountByMonth).toEqual({ '2026-03': 2_500 + 5_000 });
    expect(rule.otpBonusByYear).toEqual({ '2026': 5_000 });
  });

  it('a bonus entered after its month was posted lands in the next month, and the year sums to the full figure', () => {
    // March posts on its first load, before the bonus is entered later in March.
    const run = simulate({
      from: '2026-01', to: '2026-12', lastPosted: '2025-12', posted: { '2026': 0 },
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
      from: '2026-01', to: '2026-12', lastPosted: '2025-12', posted: { '2026': 0 },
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
    expect(off.otpBonusByYear).toEqual({ '2026': 0 }); // tracked, nothing posted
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
    expect(rule.otpBonusByYear).toEqual({ '2026': 0 });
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
    expect(run.posted).toEqual({ '2025': 5_000, '2026': 0 });
  });

  it('keeps the 12G cap through a multi-month catch-up', () => {
    // 2026 cap 1 638 588: fixed 1 600 000 leaves 38 588 of room for bonuses.
    const run = simulate({
      income: 1_600_000, from: '2026-04', to: '2026-12', lastPosted: '2026-01', posted: { '2026': 0 },
      bonusesAt: () => [MARCH_BONUS, { date: '2026-09-01', amount: 50_000, type: 'annual' }],
    });
    // April catches up Feb–Apr: three fixed twelfths plus the capped bonus share.
    expect(run.moved['2026-04']).toBe(Math.round(3 * 80_000 / 12 + 38_588 * 0.05));
    expect(run.moved['2026-09']).toBe(Math.round(80_000 / 12));
    expect(run.posted?.['2026']).toBeCloseTo(38_588 * 0.05, 6);
  });

  it('never claws back a bonus edited down, and posts again only past what was posted', () => {
    const due = (amount: number) => otpBonusDue(600_000, amount ? [{ ...MARCH_BONUS, amount }] : [], 5, '2026-06', { '2026': 5_000 });
    expect(due(0)).toEqual({ '2026': 0 });
    expect(due(60_000)).toEqual({ '2026': 0 });
    expect(due(150_000)).toEqual({ '2026': 2_500 });
  });

  it('settles a December bonus entered in January, but only for a year it tracked', () => {
    const dec: Bonus = { date: '2025-12-20', amount: 100_000, type: 'annual' };
    expect(otpBonusDue(600_000, [dec], 5, '2026-02', { '2025': 0, '2026': 0 })).toEqual({ '2025': 5_000, '2026': 0 });
    expect(otpBonusDue(600_000, [dec], 5, '2026-02', { '2026': 0 })).toEqual({ '2026': 0 });
  });

  it('counts bonuses earned before auto-post was switched on as already in the balance', () => {
    const baseline = otpBonusBaseline(600_000, [MARCH_BONUS, { date: '2025-06-01', amount: 20_000, type: 'annual' }], 5, '2026-05');
    expect(baseline).toEqual({ '2025': 1_000, '2026': 5_000 });
    const run = simulate({
      from: '2026-06', to: '2026-12', lastPosted: '2026-05', posted: baseline, bonusesAt: () => [MARCH_BONUS],
    });
    expect(run.total).toBe(7 * 2_500);
  });

  it('keeps only this year and last year in the record', () => {
    expect(addOtpBonusPosted({ '2024': 9, '2025': 1_000, '2026': 500 }, { '2026': 200 }, '2026-04'))
      .toEqual({ '2025': 1_000, '2026': 700 });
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
      otpBonusPostedByYear: pension.otpBonusPostedByYear, otpLastPostedMonth: pension.otpLastPostedMonth, currentMonth: month,
    }), LABELS);
    // Last posted in October; the app is next opened in February and the user declines.
    let pension = { otpLastPostedMonth: '2025-10', otpBonusPostedByYear: { '2025': 0 } } as Partial<Pension> as Pension;
    const declined = catchupPosting(rulesAt('2026-02', pension, [nov, jan]), STATE, '2026-02', PENSION_OTP_RULE_ID, 'one')!;
    expect(declined.monthsDue).toBe(1);
    expect(declined.newBalance).toBe(2_500 + 5_000 + 2_000);   // one fixed twelfth plus the bonus share to date
    pension = stampPension(pension, new Set([PENSION_OTP_RULE_ID]), '2026-02', [declined]);
    expect(pension.otpLastPostedMonth).toBe('2026-02');
    expect(pension.otpBonusPostedByYear).toEqual({ '2025': 5_000, '2026': 2_000 });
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
    expect(otpBonusDue(600_000, pay, 5, '2027-02', { '2025': 0 }, '2025-10')).toEqual({ '2025': 5_000, '2026': 5_000, '2027': 2_000 });
    // The stamp's year with no record was never tracked: it stays out, the years after it settle.
    expect(otpBonusDue(600_000, pay, 5, '2027-02', {}, '2025-10')).toEqual({ '2026': 5_000, '2027': 2_000 });
    // With the stamp this year, last year still settles only with a record.
    expect(otpBonusDue(600_000, pay, 5, '2027-02', { '2027': 0 }, '2027-01')).toEqual({ '2027': 2_000 });
  });

  it('a catch-up across two year changes settles the year between, confirmed or declined', () => {
    const nov: Bonus = { date: '2025-11-20', amount: 100_000, type: 'annual' };
    const jun: Bonus = { date: '2026-06-10', amount: 100_000, type: 'annual' };
    const jan: Bonus = { date: '2027-01-20', amount: 40_000, type: 'annual' };
    const rulesAt = (month: string, pension: Pension, bonuses: Bonus[]) => pensionAccrualRules(input({
      ...base, otpIncludesBonuses: true, bonuses,
      otpBonusPostedByYear: pension.otpBonusPostedByYear, otpLastPostedMonth: pension.otpLastPostedMonth, currentMonth: month,
    }), LABELS);
    // Last posted in October 2025; the app is next opened in February 2027.
    const pension = { otpLastPostedMonth: '2025-10', otpBonusPostedByYear: { '2025': 0 } } as Partial<Pension> as Pension;
    const rules = rulesAt('2027-02', pension, [nov, jun, jan]);
    expect(rules[0].otpBonusByYear).toEqual({ '2025': 5_000, '2026': 5_000, '2027': 2_000 });
    const all = catchupPosting(rules, STATE, '2027-02', PENSION_OTP_RULE_ID, 'all')!;
    expect(all.monthsDue).toBe(16);
    expect(all.newBalance).toBeCloseTo(16 * 2_500 + 12_000, 6);
    const declined = catchupPosting(rules, STATE, '2027-02', PENSION_OTP_RULE_ID, 'one')!;
    expect(declined.monthsDue).toBe(1);
    expect(declined.newBalance).toBe(2_500 + 12_000);   // one fixed twelfth plus every year's bonus share
    const stamped = stampPension(pension, new Set([PENSION_OTP_RULE_ID]), '2027-02', [declined]);
    expect(stamped.otpBonusPostedByYear).toEqual({ '2026': 5_000, '2027': 2_000 });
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
  const pension = {
    otpAutoPost: false, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0, otpIncludesBonuses: true,
    otpLastPostedMonth: '2026-02', ipsLastPostedMonth: '2026-02', otpBonusPostedByYear: { '2026': 0 },
  };
  const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const }];

  it('re-stamps to this month with a fresh bonus baseline, so the months it was off are not caught up', () => {
    const otp = switchAutoPostOn(pension, 'otp', 600_000, bonuses, '2026-07');
    expect(otp.otpAutoPost).toBe(true);
    expect(otp.otpLastPostedMonth).toBe('2026-07');
    expect(otp.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 5_000 });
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
    expect(rule.otpBonusByYear).toEqual({ '2026': 1_000 });
  });

  it('posts nothing for overtime with the setting off, but keeps the year tracked', () => {
    const [rule] = pensionAccrualRules(input({ ...base, ...due, overtime }), LABELS);
    expect(rule.amountByMonth).toBeUndefined();
    expect(rule.otpBonusByYear).toEqual({ '2026': 0 });
  });

  it('with a job linked, posts only that job\'s bonuses and overtime', () => {
    const scheme = { otpIncludesBonuses: true, otpIncludesOvertime: true };
    const all = pensionAccrualRules(input({ ...base, ...due, ...scheme, overtime, bonuses }), LABELS)[0];
    expect(all.otpBonusByYear).toEqual({ '2026': 6_000 });
    const onlyA = pensionAccrualRules(input({ ...base, ...due, ...scheme, otpJobId: 'a', overtime, bonuses }), LABELS)[0];
    expect(onlyA.otpBonusByYear).toEqual({ '2026': 1_000 });
  });
});

describe('switching auto-post on — overtime', () => {
  const pension: Parameters<typeof switchAutoPostOn>[0] = { otpAutoPost: false, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0 };
  const bonuses = [{ date: '2026-03-25', amount: 100_000, type: 'annual' as const }];
  const earlyOvertime = { date: '2026-04-10', amount: 20_000 };
  const lateOvertime = { date: '2026-09-10', amount: 40_000 };

  it('counts overtime earned before switching on as in the balance when the scheme counts it', () => {
    const otp = switchAutoPostOn({ ...pension, otpIncludesOvertime: true, otpIncludesBonuses: true }, 'otp', 600_000, bonuses, '2026-07', [earlyOvertime]);
    expect(otp.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 6_000 });
  });

  it('an overtime-only scheme leaves bonuses out of the baseline, so they do not hold back overtime posts', () => {
    const otp = switchAutoPostOn({ ...pension, otpIncludesOvertime: true }, 'otp', 600_000, bonuses, '2026-07', [earlyOvertime]);
    expect(otp.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 1_000 });
    const [rule] = pensionAccrualRules(input({
      ...otp, ipsAutoPost: false, pensionableIncome: 600_000, otpIncludesOvertime: true,
      bonuses, overtime: [earlyOvertime, lateOvertime], currentMonth: '2026-09', otpLastPostedMonth: '2026-08',
    }), LABELS);
    expect(rule.otpBonusByYear).toEqual({ '2025': 0, '2026': 2_000 }); // 40 000 × 5%
  });

  it('the baseline counts only what the scheme counts', () => {
    expect(switchAutoPostOn(pension, 'otp', 600_000, bonuses, '2026-07', [earlyOvertime]).otpBonusPostedByYear)
      .toEqual({ '2025': 0, '2026': 0 });
    expect(switchAutoPostOn({ ...pension, otpIncludesBonuses: true }, 'otp', 600_000, bonuses, '2026-07', [earlyOvertime]).otpBonusPostedByYear)
      .toEqual({ '2025': 0, '2026': 5_000 });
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
    expect(out.pension?.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 1_000 });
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
    expect(on.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 0 });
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
    expect(on.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 0 });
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
    expect(extra(changed, bonuses, [], '2026-06')).toEqual({ '2026': 5_000 });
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
    expect(removed.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 15_000 });
    expect(extra(removed, [], overtime, '2026-06', 900_000)).toEqual({ '2025': 0, '2026': 0 });
  });

  it('rebases a change made while auto-post is off, so switching back on in the stamp\'s month posts nothing old', () => {
    const bonuses = [{ date: '2026-02-01', amount: 100_000, type: 'performance' as const }];
    let p = switchAutoPostOn(start, 'otp', 600_000, bonuses, '2026-11');
    expect(p.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 0 });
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
    expect(relinked.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': -2_500 });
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
      expect(extra(off, bonuses, overtime, '2026-12')).toEqual({ '2026': 5_000 });
    });

    it('linking a job after another job\'s bonus posted: the late bonus posts in full', () => {
      const bonuses = [
        { date: '2026-06-10', amount: 40_000, type: 'annual' as const, jobId: 'b' },   // already posted
        { date: '2026-11-25', amount: 50_000, type: 'annual' as const, jobId: 'a' },   // late
      ];
      const p: P = { ...ten, otpIncludesBonuses: true, otpLastPostedMonth: '2026-11', otpBonusPostedByYear: { '2026': 4_000 } };
      const linked = changeOtpScheme(p, { otpJobId: 'a' }, 600_000, bonuses, [], JOBS, '2026-11');
      expect(extra(linked, bonuses, [], '2026-12')).toEqual({ '2026': 5_000 });
    });

    it('across New Year: a December bonus entered in January posts after overtime is turned off', () => {
      const overtime = [{ date: '2026-06-10', amount: 10_000 }];                          // already posted
      const bonuses = [{ date: '2026-12-20', amount: 9_000, type: 'annual' as const }];    // late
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
    expect(before.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 5_000 });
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
    expect(data.pension?.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 1_000 });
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
    expect(c.otpBonusPostedByYear).toEqual(a.otpBonusPostedByYear);
    expect(extra(c, [], overtime, '2026-05')).toEqual({ '2025': 0, '2026': 0 });
  });

  it('a change in January with the stamp in December settles last year and posts this year\'s pay', () => {
    const overtime = [{ date: '2025-12-15', amount: 50_000 }, { date: '2026-01-10', amount: 10_000 }];
    const p: P = { ...start, otpAutoPost: true, otpLastPostedMonth: '2025-12', otpBonusPostedByYear: { '2025': 0 } };
    const changed = changeOtpScheme(p, { otpIncludesOvertime: true }, 600_000, [], overtime, JOBS, '2026-01');
    expect(changed.otpBonusPostedByYear).toEqual({ '2025': 2_500, '2026': 0 });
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
    expect(changed.otpBonusPostedByYear?.['2026']).toBeCloseTo(138_588 * 0.05, 6);
    expect(extra(changed, bonuses, overtime, '2026-06', 1_500_000)).toEqual({ '2025': 0, '2026': 0 });
  });

  it('a change after two year changes keeps the stamp year tracked, so its unposted pay still settles', () => {
    const bonuses = [{ date: '2025-11-20', amount: 100_000, type: 'annual' as const }];   // after the stamp, not posted yet
    const p: P = { ...start, otpAutoPost: true, otpIncludesBonuses: true, otpLastPostedMonth: '2025-10', otpBonusPostedByYear: { '2025': 0 } };
    const changed = changeOtpScheme(p, { otpIncludesOvertime: true }, 600_000, bonuses, [], JOBS, '2027-02');
    expect(changed.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 0, '2027': 0 });
    expect(extra(changed, bonuses, [], '2027-02')).toEqual({ '2025': 5_000, '2026': 0, '2027': 0 });
  });
});

describe('deleting or editing bonus and overtime rows while auto-post runs', () => {
  type P = Parameters<typeof pensionAfterPayChanged>[0];
  type Row = { id?: string; date: string; amount: number; type: 'annual'; jobId?: string };
  const JOBS = [{ id: 'a' }, { id: 'b' }];
  const stamped: P = {
    otpAutoPost: true, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0, otpIncludesBonuses: true,
    otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2025': 0, '2026': 5_000 },
  };
  const MARCH: Row = { id: 'm', date: '2026-03-25', amount: 100_000, type: 'annual', jobId: 'a' };   // posted: 5 000
  const AUGUST: Row = { id: 'g', date: '2026-08-25', amount: 40_000, type: 'annual', jobId: 'b' };
  const extra = (p: P, bonuses: Row[], overtime: { date: string; amount: number }[], month: string, income = 600_000) =>
    pensionAccrualRules(input({
      ...p, otpAutoPost: true, ipsAutoPost: false, pensionableIncome: income, bonuses, overtime, currentMonth: month,
    }), LABELS)[0].otpBonusByYear;
  const changed = (p: P, before: Row[], after: Row[], month = '2026-06') =>
    pensionAfterPayChanged(p, 600_000, { bonuses: before, overtime: [] }, { bonuses: after, overtime: [] }, JOBS, month);

  it('a deleted bonus that posted does not hold back a later bonus', () => {
    const after = changed(stamped, [MARCH], []);
    expect(after.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 0 });
    expect(after.otpBonusFixedGross).toBe(600_000);
    expect(after.otpBonusPct).toBe(5);
    expect(extra(after, [AUGUST], [], '2026-08')).toEqual({ '2025': 0, '2026': 2_000 });
  });

  it('a deleted overtime row that posted does not hold back later overtime', () => {
    const p: P = { ...stamped, otpIncludesBonuses: false, otpIncludesOvertime: true, otpBonusPostedByYear: { '2026': 1_000 } };
    const row = { date: '2026-02-10', amount: 20_000 };
    const after = pensionAfterPayChanged(p, 600_000, { bonuses: [], overtime: [row] }, { bonuses: [], overtime: [] }, JOBS, '2026-06');
    expect(after.otpBonusPostedByYear).toEqual({ '2026': 0 });   // no record for 2025 is made up
    expect(extra(after, [], [{ date: '2026-07-10', amount: 10_000 }], '2026-07')).toEqual({ '2026': 500 });
  });

  it('deleting a late entry still owed, then typing it in again, posts it once and nothing else twice', () => {
    const posted: Row = { date: '2026-03-10', amount: 80_000, type: 'annual', jobId: 'b' };   // in the balance: 4 000
    const late: Row = { date: '2026-04-10', amount: 100_000, type: 'annual', jobId: 'a' };    // owed: 5 000
    const p: P = { ...stamped, otpBonusPostedByYear: { '2026': 4_000 } };
    const after = changed(p, [posted, late], [posted], '2026-05');
    expect(after.otpBonusPostedByYear).toEqual({ '2026': 4_000 });
    expect(extra(after, [posted], [], '2026-06')).toEqual({ '2026': 0 });
    expect(extra(after, [posted, late], [], '2026-06')).toEqual({ '2026': 5_000 });
  });

  it('returns the pension itself when the counted pay does not change, or nothing is stamped', () => {
    const otherJob = { ...stamped, otpJobId: 'b' };
    expect(changed(otherJob, [MARCH], [])).toBe(otherJob);
    expect(pensionAfterPayChanged(stamped, 600_000,
      { bonuses: [MARCH], overtime: [{ date: '2026-02-10', amount: 9_000 }] }, { bonuses: [MARCH], overtime: [] }, JOBS, '2026-06'))
      .toBe(stamped);
    const unstamped = { ...stamped, otpLastPostedMonth: undefined };
    expect(changed(unstamped, [MARCH], [])).toBe(unstamped);
  });

  it('a bonus edited down that posted does not hold back a later bonus', () => {
    const down = { ...MARCH, amount: 40_000 };
    const after = changed(stamped, [MARCH], [down]);
    expect(after.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 2_000 });
    expect(extra(after, [down, AUGUST], [], '2026-08')).toEqual({ '2025': 0, '2026': 2_000 });
  });

  it('a bonus moved out of the linked job does not hold back that job\'s later bonus', () => {
    const linked = { ...stamped, otpJobId: 'a' };
    const moved = { ...MARCH, jobId: 'b' };
    const after = changed(linked, [MARCH], [moved]);
    expect(after.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 0 });
    const later: Row = { id: 'l', date: '2026-08-25', amount: 40_000, type: 'annual', jobId: 'a' };
    expect(extra(after, [moved, later], [], '2026-08')).toEqual({ '2025': 0, '2026': 2_000 });
  });

  it('a posted bonus moved to a later date in the year does not post again', () => {
    const moved = { ...MARCH, date: '2026-07-01' };
    expect(changed(stamped, [MARCH], [moved])).toBe(stamped);
    expect(extra(stamped, [moved, AUGUST], [], '2026-08')).toEqual({ '2025': 0, '2026': 2_000 });
  });

  it('a bonus edited up needs no rebase: the extra share posts next', () => {
    const up = { ...MARCH, amount: 150_000 };
    const after = changed(stamped, [MARCH], [up]);
    expect(after.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 5_000 });
    expect(extra(after, [up], [], '2026-06')).toEqual({ '2025': 0, '2026': 2_500 });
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
    const removed = pensionAfterJobRemoved(stamped, 'a', salaries, jobs, [MARCH], [], '2026-06');
    expect(removed.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 0 });
    expect(extra(removed, [AUGUST], [], '2026-08', 900_000)).toEqual({ '2025': 0, '2026': 2_000 });
  });
});

describe('a fixed pay or OTP rate change since the record was written', () => {
  type P = Parameters<typeof pensionAfterPayChanged>[0];
  const BONUS = { date: '2026-03-25', amount: 200_000, type: 'annual' as const };
  const STATE: AutomationState = {
    savings: {}, scalars: { bufferAccount: 0, portfolio: 0, bsu: 0, pensionOtp: 0, pensionIps: 0 },
    mortgage: 0, mortgageRate: 0, debts: {}, housingMode: 'homeowner',
  };
  const ruleAt = (p: P, month: string, income: number, bonuses = [BONUS]) => pensionAccrualRules(input({
    ...p, otpAutoPost: true, ipsAutoPost: false, otpIncludesBonuses: true, pensionableIncome: income, bonuses, currentMonth: month,
  }), LABELS)[0];
  /** Switched on in May on `income`: the March bonus counts as in the balance. */
  const onAt = (income: number): P => switchAutoPostOn<P>(
    { otpAutoPost: false, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0, otpIncludesBonuses: true },
    'otp', income, [BONUS], '2026-05');

  it('a lower salary near 12G does not back-post bonus share for months already posted', () => {
    const p = onAt(1_500_000);
    expect(p.otpBonusFixedGross).toBe(1_500_000);
    expect(p.otpBonusPostedByYear?.['2026']).toBeCloseTo(138_588 * 0.05, 6);   // room left under 12G
    const rule = ruleAt(p, '2026-06', 1_400_000);
    expect(rule.otpBonusByYear).toEqual({ '2025': 0, '2026': 0 });
    // The stamp stores the record measured on the new pay, so the next month posts nothing old either.
    const [posting] = computeAutomationPostings([rule], STATE, '2026-06');
    const stamped = stampPension(p as Pension, new Set([PENSION_OTP_RULE_ID]), '2026-06', [posting]);
    expect(stamped.otpBonusFixedGross).toBe(1_400_000);
    expect(stamped.otpBonusPostedByYear).toEqual({ '2025': 0, '2026': 10_000 });
    expect(ruleAt(stamped, '2026-07', 1_400_000).otpBonusByYear).toEqual({ '2025': 0, '2026': 0 });
  });

  it('an OTP rate change posts nothing old and prices later pay on the new rate', () => {
    const p = { ...onAt(600_000), otpEmployerPct: 10 };
    expect(ruleAt(p, '2026-06', 600_000).otpBonusByYear).toEqual({ '2025': 0, '2026': 0 });
    const later = { date: '2026-06-10', amount: 40_000, type: 'annual' as const };
    expect(ruleAt(p, '2026-06', 600_000, [BONUS, later]).otpBonusByYear).toEqual({ '2025': 0, '2026': 4_000 });
    // Rate down: the share already posted is not held against later pay.
    const down = { ...onAt(600_000), otpEmployerPct: 2 };
    expect(ruleAt(down, '2026-06', 600_000, [BONUS, later]).otpBonusByYear).toEqual({ '2025': 0, '2026': 800 });
  });

  it('a record saved before the basis was stored is read as measured on the pay and rate of now', () => {
    const legacy: P = {
      otpAutoPost: true, ipsAutoPost: false, otpEmployerPct: 5, otpEmployeePct: 0, otpIncludesBonuses: true,
      otpLastPostedMonth: '2026-05', otpBonusPostedByYear: { '2026': 10_000 },
    };
    expect(ruleAt(legacy, '2026-06', 600_000).otpBonusByYear).toEqual({ '2026': 0 });
  });
});
