import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { BalanceSnapshot, Debt } from '../context/FinanceContext';
import {
  calcAmortizationSchedule, calcBorrowingCapacity, calcHomeownerMortgageStatus, calcLoanPayment, calcMonthlyPayment,
  calcMortgageBalanceByYear, type LoanType,
} from './calculations';
import { amortize, calcDebtBalanceByYear, extraPaymentSavings, planPayoff } from './debt';
import { annualMortgageInterest, currentMortgage, paydownMonthsSaved } from './existingMortgage';
import { automationMortgage, computeAutomationPostings, type AutomationRule, type AutomationState } from './automation';
import { buildAutomationState } from './automationPlan';
import { forecastMortgage, projectForecast } from './forecastProjection';
import { paydownVsPlan } from './paydown';
import { withNotifiedRate } from './notifiedRate';
import { rateAt, repairLoanFields, sanitizeRateHistory, withDebtRateChange, withRateChange, yearInterest, type PastRate } from './rateHistory';
import { calcTaxByRegion } from './norwegianTax';
import { sanitizePayload } from './sanitizePayload';
import { addMonthsKey } from './date';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('serial loan', () => {
  // 120 000 kr at 12 % over 12 months: 10 000 principal a month, interest 1 % of
  // 120, 110, ... 10 thousand = 7 800 in all.
  it('pays the same principal every month and the interest of the falling balance', () => {
    expect(calcLoanPayment(120_000, 12, 1, 'serial')).toBeCloseTo(11_200, 6);
    const [year] = calcAmortizationSchedule(120_000, 12, 1, 0, 'serial');
    expect(year.principalPaid).toBeCloseTo(120_000, 6);
    expect(year.interestPaid).toBeCloseTo(7_800, 6);
    expect(year.balance).toBeCloseTo(0, 6);
  });

  it('runs a part year, and extra principal ends it sooner', () => {
    const rows = calcAmortizationSchedule(180_000, 12, 1.5, 0, 'serial');
    expect(rows.map(r => Math.round(r.balance))).toEqual([60_000, 0]);
    // 10 000 + 5 000 a month: 12 months, interest 1 % of 180, 165, ... 15 thousand.
    expect(sum(calcAmortizationSchedule(180_000, 12, 1.5, 5_000, 'serial').map(r => r.interestPaid))).toBeCloseTo(11_700, 6);
    expect(paydownMonthsSaved(180_000, 12, 18, 5_000, 'serial')).toBe(6);
  });

  it('handles a zero rate, no term and a missing type', () => {
    expect(calcLoanPayment(120_000, 0, 1, 'serial')).toBe(10_000);
    expect(calcLoanPayment(120_000, 5, 0, 'serial')).toBe(0);
    expect(calcAmortizationSchedule(120_000, 5, 0, 0, 'serial')).toEqual([]);
    expect(calcLoanPayment(120_000, 5, 1)).toBe(calcMonthlyPayment(120_000, 5, 1));
    expect(calcAmortizationSchedule(120_000, 5, 1, 0, 'annuity')).toEqual(calcAmortizationSchedule(120_000, 5, 1));
  });

  it('gives the yearly balances, the payment status and the stressed payment', () => {
    expect(calcMortgageBalanceByYear(2_400_000, 6, 20, 3, 0, 'serial')).toEqual([2_400_000, 2_280_000, 2_160_000, 2_040_000]);
    const s = calcHomeownerMortgageStatus(2_400_000, 3_000_000, 6, 20, 22, 'serial');
    expect(s.monthlyPrincipal).toBeCloseTo(10_000, 6);
    expect(s.monthlyInterest).toBeCloseTo(12_000, 6);
    expect(s.monthlyPaymentCalc).toBeCloseTo(22_000, 6);
    // 300 000 equity caps the price at 3 000 000: 2 700 000 at 6 + 3 % over 25 years.
    expect(calcBorrowingCapacity(1_000_000, 300_000, 0, 6, 25, 'serial').stressedMonthlyPayment).toBeCloseTo(9_000 + 20_250, 6);
  });
});

describe('serial debt', () => {
  // 12 000 at 12 %, 1 120 now: 1 000 principal, interest 1 % of 12, 11, ... 1 thousand = 780.
  const debt = (over: Partial<Debt> = {}): Debt =>
    ({ id: 'd', name: 'Loan', type: 'consumer', balance: 12_000, rate: 12, minPayment: 1_120, loanType: 'serial', ...over });

  it('ends after balance / principal months, alone and in the plan', () => {
    const a = amortize(12_000, 12, 1_120, 'serial');
    expect(a.months).toBe(12);
    expect(a.totalInterest).toBeCloseTo(780, 6);
    const plan = planPayoff([debt()], 0, 'avalanche', '2026-12');
    expect(plan.months).toBe(12);
    expect(plan.totalInterest).toBeCloseTo(780, 6);
    expect(calcDebtBalanceByYear([debt({ balance: 24_000, minPayment: 1_240 })], 2, '2026-12')).toEqual([24_000, 12_000, 0]);
    expect(extraPaymentSavings(12_000, 12, 1_120, 1_000, 'serial').monthsSaved).toBe(6);
  });

  it('frees its principal for the next debt once it is paid', () => {
    const other = debt({ id: 'o', loanType: undefined, balance: 30_000, rate: 0, minPayment: 1_000 });
    // 12 months of 1 000 to each, then 2 000 a month to the other: 18 000 / 2 000.
    expect(planPayoff([debt({ rate: 0, minPayment: 1_000 }), other], 0, 'avalanche', '2026-12').months).toBe(21);
  });

  it('reads the payment as principal while the debt is interest-free', () => {
    const p = planPayoff([debt({ minPayment: 1_000, interestFreeUntil: '2027-01' })], 0, 'avalanche', '2026-12');
    expect(p.months).toBe(12);
    expect(p.totalInterest).toBeCloseTo(660, 6); // 1 % of 11, 10, ... 1 thousand
  });

  it('never pays off when the payment does not cover the interest', () => {
    expect(amortize(12_000, 12, 120, 'serial').feasible).toBe(false);
    expect(planPayoff([debt({ minPayment: 100 })], 0, 'avalanche', '2026-12').feasible).toBe(false);
    for (const v of calcDebtBalanceByYear([debt({ minPayment: NaN })], 3, '2026-12')) expect(Number.isFinite(v)).toBe(true);
  });
});

describe('past rates', () => {
  const history: PastRate[] = [{ ratePct: 4, until: '2025-03' }, { ratePct: 5, until: '2026-06' }];

  it('gives the rate of the month, and today\'s after the last one', () => {
    expect(['2024-01', '2025-03', '2025-04', '2026-06', '2026-07'].map(m => rateAt(history, 6, m))).toEqual([4, 4, 5, 5, 6]);
    expect(rateAt(undefined, 6, '2020-01')).toBe(6);
  });

  it('keeps the old rate until the month before a change, also one entered late', () => {
    expect(withRateChange({ rente: 5 }, 5.5, '2026-07')).toEqual({ rente: 5.5, rateHistory: [{ ratePct: 5, until: '2026-06' }] });
    // Entered from an earlier month than a stored change: the later row goes.
    expect(withRateChange({ rente: 6, rateHistory: history }, 7, '2026-02')).toEqual({ rente: 7, rateHistory: [history[0], { ratePct: 5, until: '2026-01' }] });
    // No change: nothing to keep.
    expect(withRateChange({ rente: 5 }, 5, '2026-07')).toEqual({ rente: 5 });
    expect(withRateChange({}, 5, '2026-07')).toEqual({ rente: 5 });
  });

  it('keeps the rate before a notified rate that took effect', () => {
    expect(withNotifiedRate({ rente: 5, notifiedRate: 5.7, notifiedRateFrom: '2026-08' }, '2026-09'))
      .toEqual({ rente: 5.7, rateHistory: [{ ratePct: 5, until: '2026-07' }] });
  });

  it('repairs malformed rows and types on load', () => {
    expect(sanitizeRateHistory([history[1], null, { ratePct: '4', until: '2025-01' }, { ratePct: -1, until: '2025-01' }, { ratePct: 1, until: '2025-13' }, history[0]])).toEqual(history);
    const fine = { loanType: 'serial', rateHistory: history };
    expect(repairLoanFields(fine)).toBe(fine);
    const moved = { rente: 5, priorLoanInterest: { year: 2026, amount: 0 } };
    expect(repairLoanFields(moved)).toBe(moved);
    for (const bad of [null, 5, { year: 2026 }, { year: 2026, amount: NaN }, { year: '2026', amount: 1 }]) {
      expect(repairLoanFields({ rente: 5, priorLoanInterest: bad })).toEqual({ rente: 5 });
    }
    const r = sanitizePayload({
      homeowner: { rente: 5, loanType: 'x', rateHistory: 'x' }, loan: { rente: 5, loanType: 3 }, debts: [{ balance: 1, rate: 1, minPayment: 1, loanType: null }],
      balanceSnapshots: { '2026-01': { homeowner: { rente: 5, rateHistory: {} } } },
    }, {});
    expect(r.homeowner).toEqual({ rente: 5 });
    expect(r.loan).toEqual({ rente: 5 });
    expect(r.debts).toEqual([{ balance: 1, rate: 1, minPayment: 1 }]);
    expect(r.balanceSnapshots).toEqual({ '2026-01': { homeowner: { rente: 5 } } });
  });
});

describe('interest of a calendar year', () => {
  // Serial, 120 000 after the December payment, 12 months left. 12 % to June,
  // 24 % from July: 1 % of 120..70 thousand + 2 % of 60..10 thousand = 5 700 + 4 200.
  const loan = { ratePct: 24, rateHistory: [{ ratePct: 12, until: '2026-06' }], loanType: 'serial' as const };

  it('charges each month at its own rate, from any balance date', () => {
    expect(yearInterest({ ...loan, balance: 120_000, balanceAsOf: '2025-12', monthsLeft: 12 }, 2026)).toBeCloseTo(9_900, 6);
    expect(yearInterest({ ...loan, balance: 30_000, balanceAsOf: '2026-09', monthsLeft: 3 }, 2026)).toBeCloseTo(9_900, 6);
  });

  it('starts the month after the loan was paid out', () => {
    expect(yearInterest({ ...loan, balance: 30_000, balanceAsOf: '2026-09', monthsLeft: 3, startDate: '2026-04' }, 2026)).toBeCloseTo(800 + 700 + 4_200, 6);
  });

  it('is the same without a rate change, and null with nothing owed', () => {
    // 12 % all year: 1 % of 120..10 thousand = 7 800.
    const flat = { ...loan, ratePct: 12, rateHistory: undefined };
    expect(yearInterest({ ...flat, balance: 120_000, balanceAsOf: '2025-12', monthsLeft: 12 }, 2026)).toBeCloseTo(7_800, 6);
    expect(yearInterest({ ...flat, balance: 10_000, balanceAsOf: '2026-11', monthsLeft: 1 }, 2026)).toBeCloseTo(7_800, 6);
    expect(yearInterest({ ...loan, balance: 0, balanceAsOf: '2026-09', monthsLeft: 3 }, 2026)).toBeNull();
    expect(yearInterest({ ...loan, balance: 1, balanceAsOf: '2026-09', monthsLeft: 0 }, 2026)).toBeNull();
  });

  it('uses the balances recorded earlier in the year', () => {
    // 1 % a month. 90 000 recorded in March with 6 payments left, so 15 000 of
    // principal a month before that: 135, 120 and 105 thousand in January to
    // March. 90 in April, whose extra paydown left 50 000 for May to September:
    // 50+40+30+20+10 = 150.
    const recorded = (m: string) => (m === '2026-03' ? 90_000 : undefined);
    const got = yearInterest({ ratePct: 12, rateHistory: undefined, loanType: 'serial', balance: 50_000, balanceAsOf: '2026-04', monthsLeft: 5, recorded }, 2026)!;
    expect(got).toBeCloseTo(0.01 * (135_000 + 120_000 + 105_000 + 90_000 + 150_000), 6);
  });

  const homeowner = {
    rente: 5, nedbetalingstid: 20, nedbetalingstidAsOf: '2026-09', currentMortgageBalanceAsOf: '2026-09',
    rateHistory: [{ ratePct: 6, until: '2026-05' }],
  };
  const assets = { houseDebt: 2_000_000, coOwners: [{ id: 'c', name: 'C', ownershipPct: 50 }] };

  it('is the deduction base on the user\'s share, and the forecast\'s year 0', () => {
    const m = currentMortgage('homeowner', assets, homeowner, null, '2026-09');
    expect(annualMortgageInterest(m)).toBeCloseTo(m.yearInterest! / 2, 6);
    // Between a full year at the old and at the new rate.
    expect(m.yearInterest!).toBeGreaterThan(2_000_000 * 0.05);
    expect(m.yearInterest!).toBeLessThan(2_000_000 * 0.06 * 1.05);
    const base = {
      currentGross: 800_000, region: 'no' as const, customTaxRatePct: 30, ipsAnnualContribution: 0, startYear: 2026,
      startHomeValue: 4_000_000, houseGrowthPct: 0, startShares: 0, startOtherAssets: 0, debts: [],
    };
    const s = { raisePct: 0, savingsPct: 0, returnPct: 0, inflationPct: 0, years: 1, extraMonthly: 0 };
    const old = projectForecast({ ...base, mortgage: { ...forecastMortgage(m), yearInterestPerKr: undefined } }, s);
    const now = projectForecast({ ...base, mortgage: forecastMortgage(m) }, s);
    expect(now[0].net).toBeGreaterThan(old[0].net);
    // Year 1 is 2027: the balance after 3 more payments, not 12 months from now.
    const net = (interest: number) => calcTaxByRegion(800_000, 'no', 30, 0, interest, 0, 2026).netAnnual;
    const rows = calcAmortizationSchedule(1_000_000, 5, 20, 0, undefined, 3);
    expect(rows[0].principalPaid).toBeCloseTo(3 * calcMonthlyPayment(1_000_000, 5, 20) - rows[0].interestPaid, 6);
    expect(now[1].net).toBe(Math.round(net(rows[1].interestPaid)));
  });

  it('is split between spouses, in the deduction and in every year of the forecast', () => {
    const m = currentMortgage('homeowner', assets, homeowner, null, '2026-09');
    // Half each, and the user deducts 75 % of both's interest: 1.5 times the own half.
    const split = { spouseDebtShare: 0.5, pct: 75 };
    expect(annualMortgageInterest(m, split)).toBeCloseTo(m.yearInterest! * 0.75, 6);
    const base = {
      currentGross: 800_000, region: 'no' as const, customTaxRatePct: 30, ipsAnnualContribution: 0, startYear: 2026,
      startHomeValue: 4_000_000, houseGrowthPct: 0, startShares: 0, startOtherAssets: 0, debts: [], mortgage: forecastMortgage(m, 0, split),
    };
    const rows = projectForecast(base, { raisePct: 0, savingsPct: 0, returnPct: 0, inflationPct: 0, years: 1, extraMonthly: 0 });
    const net = (interest: number) => Math.round(calcTaxByRegion(800_000, 'no', 30, 0, interest, 0, 2026).netAnnual);
    expect(rows[0].net).toBe(net(annualMortgageInterest(m, split)));
    expect(rows[1].net).toBe(net(calcAmortizationSchedule(2_000_000, 5, 20, 0, undefined, 3)[1].interestPaid * 0.75));
  });

  it('a loan that replaced another this year counts from its pay-out month', () => {
    const h = { ...homeowner, rateHistory: undefined };
    const plain = currentMortgage('homeowner', assets, h, null, '2026-09').yearInterest!;
    const moved = currentMortgage('homeowner', assets, { ...h, startDate: '2026-08-01', loanSince: '2026-08' }, null, '2026-09').yearInterest!;
    // September to December of the year: just over 4 of 12 months.
    expect(moved).toBeGreaterThan(2_000_000 * 0.05 * 4 / 12 * 0.99);
    expect(moved).toBeLessThan(plain * 0.34);
    // The old loan's recorded months do not count on the new one. Without a start date the move's month is used.
    const snapshots = { '2026-07': { housingMode: 'homeowner' as const, assets: { houseDebt: 9_000_000 }, homeowner: { ...homeowner, currentMortgageBalanceAsOf: '2026-07' } } };
    expect(currentMortgage('homeowner', assets, { ...h, loanSince: '2026-08' }, null, '2026-09', snapshots).yearInterest).toBe(moved);
    // Taken over in May and the move completed in August: June to August count too, still without the old loan's months.
    const bridge = currentMortgage('homeowner', assets, { ...h, startDate: '2026-05', loanSince: '2026-08' }, null, '2026-09', snapshots).yearInterest!;
    expect(bridge).toBeGreaterThan(moved + 2_000_000 * 0.05 * 3 / 12);
    expect(bridge).toBeLessThan(moved + 2_000_000 * 0.05 * 3 / 12 * 1.02);
  });

  it('stops after the last month the loan was paid', () => {
    // 1 % a month on 120 000 with 10 000 of principal a month: 1 200 + 1 100 + 1 000.
    const got = yearInterest({ ratePct: 12, rateHistory: undefined, loanType: 'serial', balance: 60_000, balanceAsOf: '2026-06', monthsLeft: 6, until: '2026-03' }, 2026);
    expect(got).toBeCloseTo(1_200 + 1_100 + 1_000, 6);
  });

  it('adds the interest on the loan before a move in its own year only', () => {
    const at = (month: string, prior?: unknown) => currentMortgage('homeowner', assets, { ...homeowner, priorLoanInterest: prior }, null, month);
    const none = annualMortgageInterest(at('2026-09'));
    const m = at('2026-09', { year: 2026, amount: 37_000 });
    expect(annualMortgageInterest(m)).toBeCloseTo(none + 37_000, 6);
    // Already the user's own part: a split between spouses does not change it.
    const split = { spouseDebtShare: 0.5, pct: 40 };
    expect(annualMortgageInterest(m, split)).toBeCloseTo(annualMortgageInterest(at('2026-09'), split) + 37_000, 6);
    for (const prior of [{ year: 2025, amount: 37_000 }, { year: 2026, amount: NaN }, { year: 2026, amount: -1 }, { amount: 5 }, 37_000, null]) {
      expect(annualMortgageInterest(at('2026-09', prior))).toBe(none);
    }
    // A loan paid off since then still leaves the figure.
    expect(annualMortgageInterest(currentMortgage('homeowner', { houseDebt: 0 }, { ...homeowner, priorLoanInterest: { year: 2026, amount: 37_000 } }, null, '2026-09'))).toBe(37_000);

    const base = {
      currentGross: 800_000, region: 'no' as const, customTaxRatePct: 30, ipsAnnualContribution: 0, startYear: 2026,
      startHomeValue: 4_000_000, houseGrowthPct: 0, startShares: 0, startOtherAssets: 0, debts: [],
    };
    const scenario = { raisePct: 0, savingsPct: 0, returnPct: 0, inflationPct: 0, years: 2, extraMonthly: 0 };
    const net = (interest: number) => Math.round(calcTaxByRegion(800_000, 'no', 30, 0, interest, 0, 2026).netAnnual);
    for (const sp of [null, split]) for (const extra of [0, 2_000]) {
      const before = projectForecast({ ...base, mortgage: forecastMortgage(at('2026-09'), extra, sp) }, scenario);
      const after = projectForecast({ ...base, mortgage: forecastMortgage(m, extra, sp) }, scenario);
      expect(after[0].net).toBe(net(annualMortgageInterest(m, sp)));
      expect(after.slice(1).map(r => r.net)).toEqual(before.slice(1).map(r => r.net));
    }
  });

  it('reads a recorded month only when its balance was written in that month', () => {
    const snap = (asOf: string) => ({ '2026-06': { housingMode: 'homeowner' as const, assets: { houseDebt: 2_500_000 }, homeowner: { ...homeowner, currentMortgageBalanceAsOf: asOf } } });
    const at = (snapshots?: object) => currentMortgage('homeowner', assets, homeowner, null, '2026-09', snapshots as never).yearInterest!;
    expect(at(snap('2026-02'))).toBe(at());
    expect(at(snap('2026-06'))).toBeGreaterThan(at() + 10_000);
  });
});

describe('paydown against plan', () => {
  const snap = (houseDebt: number, homeowner: object): BalanceSnapshot =>
    ({ housingMode: 'homeowner', assets: { houseDebt, houseValue: 5_000_000 }, homeowner } as unknown as BalanceSnapshot);
  /** The balances of a loan paid by its plan, one snapshot a month from `from`. */
  const paid = (months: number, rate: (m: string) => number, loanType: LoanType | undefined, latest: object) => {
    const out: Record<string, BalanceSnapshot> = {};
    let bal = 1_200_000;
    let interest = 0;
    for (let k = 0; k <= months; k++) {
      const m = addMonthsKey('2025-12', k);
      if (k > 0) {
        const i = bal * rate(m) / 1200;
        interest += i;
        bal -= calcLoanPayment(bal, rate(m), (121 - k) / 12, loanType) - i;
      }
      out[m] = snap(bal, {
        rente: rate(m), nedbetalingstid: 10, nedbetalingstidAsOf: '2025-12', currentMortgageBalanceAsOf: m, ...(k === months ? latest : {}),
      });
    }
    return { out, interest };
  };

  it('is on plan through a rate change that is recorded', () => {
    const rate = (m: string) => (m <= '2026-06' ? 4 : 6);
    const { out, interest } = paid(12, rate, undefined, { rateHistory: [{ ratePct: 4, until: '2026-06' }] });
    const r = paydownVsPlan(out);
    expect(r.aheadBy).toBeCloseTo(0, 4);
    expect(Math.abs(r.interestPaid / interest - 1)).toBeLessThan(0.006);
    expect(r.monthlyPayment).toBeCloseTo(calcMonthlyPayment(out['2026-12'].assets.houseDebt, 6, 9), 4);
    // Without the record the plan stays at the first rate.
    const plain = paydownVsPlan(paid(12, rate, undefined, {}).out);
    expect(Math.abs(plain.aheadBy)).toBeGreaterThan(1_000);
  });

  it('is on plan for a serial loan, also with a skipped month', () => {
    const { out } = paid(12, () => 5, 'serial', { loanType: 'serial' });
    delete out['2026-05'];
    const r = paydownVsPlan(out);
    expect(r.points.every(p => Math.abs(p.plan - p.actual) < 1e-4)).toBe(true);
    expect(r.principalPaid).toBeCloseTo(120_000, 4);
  });
});

describe('monthly postings after a rate change', () => {
  const rule: AutomationRule = { id: 'm', name: 'Loan', amount: 5_000, targetKind: 'mortgage', startMonth: '2026-01', lastPostedMonth: '2026-10' };
  const state = (rateHistory?: PastRate[]): AutomationState => ({
    savings: {}, scalars: { bufferAccount: 0, portfolio: 0, bsu: 0, pensionOtp: 0, pensionIps: 0 }, debts: {}, housingMode: 'homeowner',
    ...automationMortgage(currentMortgage('homeowner', { houseDebt: 100_000 }, { rente: 24, nedbetalingstid: 5, rateHistory }, null, '2026-12')),
  });

  it('charges a caught-up month at the rate of that month', () => {
    // November 1 % (+1 000 − 5 000), December 2 % of 96 000 (+1 920 − 5 000).
    expect(computeAutomationPostings([rule], state([{ ratePct: 12, until: '2026-11' }]), '2026-12')[0].newBalance).toBe(92_920);
    // No history: both months at today's rate, as before.
    expect(computeAutomationPostings([rule], state(), '2026-12')[0].newBalance).toBe(Math.round((97_000 * 1.02) - 5_000));
  });
});

describe('past rates of a debt', () => {
  const debt: Debt = { id: 'd', name: 'D', type: 'consumer', balance: 100_000, rate: 24, minPayment: 5_000 };
  const post = (d: Debt) => computeAutomationPostings(
    [{ id: 'e', name: 'E', amount: 5_000, targetKind: 'debt', debtId: 'd', startMonth: '2026-01', lastPostedMonth: '2026-10' }],
    buildAutomationState({ assets: { savingsAccounts: [] } as never, pension: {} as never, debts: [d], housingMode: 'homeowner', mortgage: currentMortgage('homeowner', {}, {}, null, '2026-12') }), '2026-12')[0].newBalance;

  it('charge a caught-up month at its own rate', () => {
    const changed = withDebtRateChange({ ...debt, rate: 12 }, 24, '2026-12');
    expect(changed).toEqual({ ...debt, rateHistory: [{ ratePct: 12, until: '2026-11' }] });
    // November 1 %, December 2 %, as for the mortgage above.
    expect(post(changed)).toBe(92_920);
    expect(post(debt)).toBe(Math.round(97_000 * 1.02 - 5_000));
  });

  it('leave an interest-free month at 0 %', () => {
    // November 0 %, December 24 % of 95 000.
    expect(post({ ...debt, interestFreeUntil: '2026-12', rateHistory: [{ ratePct: 12, until: '2026-11' }] })).toBe(95_000 * 1.02 - 5_000);
  });
});

describe('loans (property)', () => {
  const type = fc.constantFrom<LoanType | undefined>(undefined, 'annuity', 'serial');
  const balance = fc.integer({ min: 1_000, max: 20_000_000 });
  const rate = fc.integer({ min: 0, max: 2_500 }).map(n => n / 100); // as entered, two decimals
  const months = fc.integer({ min: 1, max: 480 });
  const opts = { seed: 20_261_231, numRuns: 300 };

  it('the principal paid is the loan, and nothing is left after the last term', async () => {
    await fc.assert(fc.property(balance, rate, months, type, (b, r, n, loanType) => {
      const rows = calcAmortizationSchedule(b, r, n / 12, 0, loanType);
      expect(rows.length).toBe(Math.ceil(n / 12));
      expect(Math.abs(sum(rows.map(x => x.principalPaid)) - b)).toBeLessThan(0.05);
      expect(rows[rows.length - 1].balance).toBeLessThan(0.05);
      expect(rows.every(x => Object.values(x).every(Number.isFinite) && x.interestPaid >= 0)).toBe(true);
      if (loanType !== 'serial') return;
      // Interest of a serial loan: r × balance × (n + 1) / 2.
      expect(sum(rows.map(x => x.interestPaid))).toBeCloseTo(b * r / 1200 * (n + 1) / 2, 1);
    }), opts);
  }, 30_000);

  it('a year\'s interest is the same from any balance date, and what a month-by-month run gives', async () => {
    await fc.assert(fc.property(balance, rate, rate, fc.integer({ min: 13, max: 480 }), type, fc.integer({ min: 1, max: 11 }), fc.integer({ min: 0, max: 12 }), (b, before, now, n, loanType, change, asOf) => {
      const rateHistory = before === now ? undefined : [{ ratePct: before, until: addMonthsKey('2025-12', change) }];
      let bal = b;
      let balanceThen = b;
      let expected = 0;
      for (let k = 1; k <= 12; k++) {
        const r = k <= change ? before : now;
        const i = bal * r / 1200;
        expected += i;
        bal -= calcLoanPayment(bal, r, (n - k + 1) / 12, loanType) - i;
        if (k === asOf) balanceThen = bal;
      }
      const got = yearInterest({ balance: balanceThen, balanceAsOf: addMonthsKey('2025-12', asOf), monthsLeft: n - asOf, ratePct: now, rateHistory, loanType }, 2026)!;
      expect(Math.abs(got - expected)).toBeLessThan(Math.max(0.01, expected * 1e-6));
    }), opts);
  }, 30_000);
});
