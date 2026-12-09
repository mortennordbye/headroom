import { describe, it, expect } from 'vitest';
import { debtRateStatus, interestFreeEndingSoon, paymentDeferred, unknownRateDebtIds } from './debt';
import { amortize, planPayoff, formatMonths, sumDebtByType, lendingDebtTotal, creditFrameBreakdown, calcDebtBalanceByYear, debtPaydownVsPlan, extraPaymentSavings, withLinkedPayments, totalMinPayments, paymentUnknown, clearPaymentUnknown, finiteDebt, debtServiceLine } from './debt';
import { calcMonthlyPayment } from './calculations';
import { translations } from '../i18n/translations';
import type { Debt, BalanceSnapshot, FixedExpense } from '../context/FinanceContext';

const debt = (over: Partial<Debt> = {}): Debt => ({
  id: 'd1',
  name: 'Debt',
  type: 'consumer',
  balance: 100_000,
  rate: 10,
  minPayment: 3_000,
  ...over,
});

describe('amortize', () => {
  it('is instantly clear for a zero balance', () => {
    const r = amortize(0, 10, 1_000);
    expect(r.months).toBe(0);
    expect(r.feasible).toBe(true);
  });

  it('is infeasible when the payment cannot cover the first month of interest', () => {
    // 100k @ 12% ⇒ 1000 kr/mo interest; a 1000 kr payment never reduces principal.
    const r = amortize(100_000, 12, 1_000);
    expect(r.feasible).toBe(false);
    expect(r.months).toBe(Infinity);
  });

  it('pays off a feasible debt in finite time', () => {
    const r = amortize(100_000, 10, 3_000);
    expect(r.feasible).toBe(true);
    expect(r.months).toBeGreaterThan(0);
    expect(Number.isFinite(r.months)).toBe(true);
    expect(r.totalInterest).toBeGreaterThan(0);
  });

  it('reports Infinity (like planPayoff), not the cap, when payoff exceeds 50 years', () => {
    // 100k @ 12% ⇒ 1000 kr/mo interest; 1001 kr/mo shrinks the balance but
    // needs ~694 months — past the MAX_MONTHS cap.
    const r = amortize(100_000, 12, 1_001);
    expect(r.feasible).toBe(false);
    expect(r.months).toBe(Infinity);
    expect(r.totalInterest).toBe(Infinity);
  });
});

describe('planPayoff', () => {
  it('clears all debts and returns finite months when feasible', () => {
    const plan = planPayoff([debt({ id: 'a' }), debt({ id: 'b', balance: 50_000, rate: 20 })], 5_000, 'avalanche');
    expect(plan.feasible).toBe(true);
    expect(Number.isFinite(plan.months)).toBe(true);
    expect(plan.perDebt).toHaveLength(2);
  });

  it('returns Infinity months when the budget cannot outrun interest (AUDIT §3.12)', () => {
    // High balances + high rate + tiny minimums and no extra ⇒ never pays off;
    // must report Infinity, not the 600-month cap.
    const plan = planPayoff(
      [debt({ id: 'a', balance: 500_000, rate: 25, minPayment: 100 })],
      0,
      'avalanche',
    );
    expect(plan.feasible).toBe(false);
    expect(plan.months).toBe(Infinity);
  });

  it('avalanche pays no more interest than snowball', () => {
    // Classic invariant: prioritising the highest rate minimises total interest.
    const debts = [
      debt({ id: 'small-high', balance: 20_000, rate: 24, minPayment: 500 }),
      debt({ id: 'big-low', balance: 200_000, rate: 6, minPayment: 2_000 }),
    ];
    const avalanche = planPayoff(debts, 4_000, 'avalanche');
    const snowball = planPayoff(debts, 4_000, 'snowball');
    expect(avalanche.totalInterest).toBeLessThanOrEqual(snowball.totalInterest + 1e-6);
  });

  it('handles an empty debt list', () => {
    const plan = planPayoff([], 1_000, 'avalanche');
    expect(plan.months).toBe(0);
    expect(plan.feasible).toBe(true);
  });

  it('excludes revolving debts (credit cards paid in full) from the payoff plan', () => {
    const amortizing = debt({ id: 'loan', balance: 60_000, rate: 10, minPayment: 3_000 });
    const revolving = debt({ id: 'card', balance: 25_000, rate: 0, minPayment: 0, revolving: true });
    const withCard = planPayoff([amortizing, revolving], 0, 'avalanche');
    const withoutCard = planPayoff([amortizing], 0, 'avalanche');
    // The revolving card is ignored: same payoff months and interest as if absent,
    // and its balance never appears in the amortizing series.
    expect(withCard.months).toBe(withoutCard.months);
    expect(withCard.totalInterest).toBeCloseTo(withoutCard.totalInterest, 5);
    expect(withCard.balanceSeries[0].total).toBe(60_000);
    expect(withCard.perDebt.some(p => p.id === 'card')).toBe(false);
  });

  it('treats a missing or non-finite minPayment or rate as 0, never NaN', () => {
    const paying = debt({ id: 'a', balance: 50_000, rate: 10, minPayment: 3_000 });
    const noPayment = { ...debt({ id: 'b', balance: 20_000, rate: 0 }), minPayment: undefined } as unknown as Debt;
    const nanRate = debt({ id: 'c', balance: 10_000, rate: NaN, minPayment: NaN });
    const plan = planPayoff([paying, noPayment, nanRate], 1_000, 'avalanche');
    // Same as the same debts with 0 entered for the missing values.
    const zeroed = planPayoff(
      [paying, debt({ id: 'b', balance: 20_000, rate: 0, minPayment: 0 }), debt({ id: 'c', balance: 10_000, rate: 0, minPayment: 0 })],
      1_000, 'avalanche',
    );
    expect(Number.isFinite(plan.months)).toBe(true);
    expect(Number.isFinite(plan.totalInterest)).toBe(true);
    expect(plan.balanceSeries.every(p => Number.isFinite(p.total))).toBe(true);
    expect(plan.months).toBe(zeroed.months);
    expect(plan.totalInterest).toBeCloseTo(zeroed.totalInterest, 5);
    expect(calcDebtBalanceByYear([paying, noPayment, nanRate], 3).every(Number.isFinite)).toBe(true);
  });
});

describe('formatMonths', () => {
  const en = translations.en.debt.duration;
  const nb = translations.nb.debt.duration;

  it('formats an infinite payoff as never/aldri', () => {
    expect(formatMonths(Infinity, en)).toBe('never');
    expect(formatMonths(Infinity, nb)).toBe('aldri');
  });

  it('formats zero as paid off', () => {
    expect(formatMonths(0, en)).toBe('paid off');
    expect(formatMonths(0, nb)).toBe('nedbetalt');
  });

  it('formats years and months', () => {
    expect(formatMonths(14, en)).toBe('1 yr 2 mo');
    expect(formatMonths(25, en)).toBe('2 yrs 1 mo');
    expect(formatMonths(24, nb)).toBe('2 år');
    expect(formatMonths(5, nb)).toBe('5 mnd');
  });
});

describe('calcDebtBalanceByYear', () => {
  it('returns years+1 zeros for no debts', () => {
    expect(calcDebtBalanceByYear([], 3)).toEqual([0, 0, 0, 0]);
  });

  it('pays an interest-free debt down at its minimum and stays at zero', () => {
    // 12 000 @ 0% with 1 000/mo clears in exactly 12 months.
    const d = debt({ balance: 12_000, rate: 0, minPayment: 1_000 });
    expect(calcDebtBalanceByYear([d], 3)).toEqual([12_000, 0, 0, 0]);
  });

  it('declines monotonically for an amortizing debt until paid off', () => {
    const out = calcDebtBalanceByYear([debt()], 5); // 100k @ 10%, 3k/mo ≈ 3.2 yrs
    expect(out[0]).toBe(100_000);
    for (let y = 1; y < out.length; y++) expect(out[y]).toBeLessThanOrEqual(out[y - 1]);
    expect(out[5]).toBe(0);
  });

  it('carries revolving balances flat forever', () => {
    const card = debt({ balance: 18_000, rate: 0, minPayment: 0, revolving: true });
    expect(calcDebtBalanceByYear([card], 2)).toEqual([18_000, 18_000, 18_000]);
    // Mixed: the amortizing part clears, the revolving floor remains.
    const out = calcDebtBalanceByYear([card, debt({ balance: 12_000, rate: 0, minPayment: 1_000 })], 2);
    expect(out).toEqual([30_000, 18_000, 18_000]);
  });

  it('grows a debt whose payment cannot cover its interest by the unpaid interest', () => {
    // 500k @ 12 % (1 %/mo, 5 000 interest) with 4 000/mo:
    // B_n = 500k·1.01^n − 4 000·(1.01^n − 1)/0.01 = 400 000 + 100 000·1.01^n
    // → 512 682.50 after a year, 581 669.67 after five.
    const d = debt({ balance: 500_000, rate: 12, minPayment: 4_000 });
    const out = calcDebtBalanceByYear([d], 5);
    expect(out[0]).toBe(500_000);
    expect(out[1]).toBe(512_683);
    expect(out[5]).toBe(581_670);
  });

  it('holds a debt with a zero or negative payment flat (payment unknown)', () => {
    const zero = debt({ balance: 100_000, rate: 10, minPayment: 0 });
    expect(calcDebtBalanceByYear([zero], 40).every(b => b === 100_000)).toBe(true);
    const negative = debt({ balance: 100_000, rate: 10, minPayment: -500 });
    expect(calcDebtBalanceByYear([negative], 5)).toEqual([100_000, 100_000, 100_000, 100_000, 100_000, 100_000]);
    // Alongside a paying debt, the flat one neither grows nor takes the freed rollover.
    const paying = debt({ id: 'p', balance: 12_000, rate: 0, minPayment: 1_000 });
    expect(calcDebtBalanceByYear([zero, paying], 2)).toEqual([112_000, 100_000, 100_000]);
  });

  it("rolls a cleared debt's payment onto a debt that still falls short", () => {
    // A: 12k @ 0 % at 1 000/mo, cleared in month 12. B: 500k @ 12 % at 4 000/mo,
    // 400 000 + 100 000·1.01^n → 512 682.50 in year 1. In year 2 it gets 5 000/mo,
    // still under its interest: 512 682.50·1.01^12 − 5 000·(1.01^12 − 1)/0.01 = 514 290.96.
    const a = debt({ id: 'a', balance: 12_000, rate: 0, minPayment: 1_000 });
    const b = debt({ id: 'b', balance: 500_000, rate: 12, minPayment: 4_000 });
    expect(calcDebtBalanceByYear([a, b], 2)).toEqual([512_000, 512_683, 514_291]);
  });

  it('still reports such a debt as never paid off on the debt page', () => {
    const d = debt({ balance: 500_000, rate: 12, minPayment: 4_000 });
    const plan = planPayoff([d], 0, 'avalanche');
    expect(plan.feasible).toBe(false);
    expect(plan.months).toBe(Infinity);
  });

  it('holds a deferred student loan flat until its interest-free month, then amortizes', () => {
    // Interest-free until 2028-07 → 24 months of deferment from 2026-07.
    const studielan = debt({ type: 'student', balance: 300_000, rate: 3, minPayment: 3_000, interestFreeUntil: '2028-07' });
    const out = calcDebtBalanceByYear([studielan], 5, '2026-07');
    expect(out[0]).toBe(300_000);
    expect(out[1]).toBe(300_000); // still studying
    expect(out[2]).toBe(300_000); // deferment ends this month
    expect(out[3]).toBeLessThan(300_000); // now repaying
  });
});

describe('withLinkedPayments', () => {
  const link = (over: Partial<FixedExpense> = {}): FixedExpense =>
    ({ id: 'e', name: 'Avdrag', amount: 2_000, destinationKind: 'debt', debtId: 'd', ...over });

  it('projects a linked debt at the expense amount, not its minimum', () => {
    // 24k @ 0 %: 1 000/mo minimum clears it in two years, the 2 000/mo expense in one.
    const d = debt({ id: 'd', balance: 24_000, rate: 0, minPayment: 1_000 });
    expect(calcDebtBalanceByYear(withLinkedPayments([d], [link()]), 2)).toEqual([24_000, 0, 0]);
  });

  it('sums several linked expenses and ignores other destinations', () => {
    const d = debt({ id: 'd', balance: 36_000, rate: 0, minPayment: 0 });
    const out = withLinkedPayments([d], [
      link({ id: 'a' }),
      link({ id: 'b', amount: 1_000 }),
      link({ id: 'c', debtId: 'other' }),
      link({ id: 'm', destinationKind: 'mortgage', debtId: undefined }),
      link({ id: 'n', destinationKind: undefined, debtId: undefined }),
    ]);
    expect(out[0].minPayment).toBe(3_000);
    expect(calcDebtBalanceByYear(out, 1)).toEqual([36_000, 0]);
  });

  it('never pays less than the minimum', () => {
    const d = debt({ id: 'd', balance: 24_000, rate: 0, minPayment: 2_000 });
    expect(withLinkedPayments([d], [link({ amount: 500 })])[0].minPayment).toBe(2_000);
  });

  it('falls back to the minimum when the linked expense is paused', () => {
    const d = debt({ id: 'd', balance: 24_000, rate: 0, minPayment: 1_000 });
    const out = withLinkedPayments([d], [link({ automationPaused: true })]);
    expect(out[0].minPayment).toBe(1_000);
    expect(calcDebtBalanceByYear(out, 2)).toEqual([24_000, 12_000, 0]);
  });

  it("adds the allocation plan's paydown on top of the instalment", () => {
    const d = debt({ id: 'd', balance: 24_000, rate: 0, minPayment: 1_000 });
    const plan = [{ id: 'row', percent: 0, destinationKind: 'debt' as const, debtId: 'd' }];
    const extra = link({ id: 'x', amount: 500, allocationId: 'row' });
    // On top of the minimum...
    expect(withLinkedPayments([d], [extra], plan)[0].minPayment).toBe(1_500);
    // ...and on top of the larger hand-made instalment, which keeps the max rule.
    expect(withLinkedPayments([d], [link(), extra], plan)[0].minPayment).toBe(2_000 + 500);
    // Without its row it is an ordinary linked expense again.
    expect(withLinkedPayments([d], [link(), extra])[0].minPayment).toBe(2_500);
    expect(withLinkedPayments([d], [extra])[0].minPayment).toBe(1_000);
    // A paused one moves nothing; one onto a revolving debt is no extra principal.
    expect(withLinkedPayments([d], [{ ...extra, automationPaused: true }], plan)[0].minPayment).toBe(1_000);
    expect(withLinkedPayments([{ ...d, revolving: true }], [extra], plan)[0].minPayment).toBe(1_000);
  });

  it('ignores a non-finite or non-positive expense amount', () => {
    const d = debt({ id: 'd', balance: 24_000, rate: 0, minPayment: 1_000 });
    expect(withLinkedPayments([d], [link({ amount: NaN }), link({ amount: -5 })])[0].minPayment).toBe(1_000);
  });
});

describe('planPayoff — Lånekassen deferment', () => {
  const studielan = (over: Partial<Debt> = {}): Debt =>
    debt({ type: 'student', balance: 300_000, rate: 3, minPayment: 3_000, interestFreeUntil: '2028-07', ...over });

  it('accrues no interest and takes no payment while deferred, then amortizes after', () => {
    const plan = planPayoff([studielan()], 0, 'avalanche', '2026-07');
    // 24 deferred months: the balance sits flat, so series[1..24] all equal the start.
    for (let m = 1; m <= 24; m++) expect(plan.balanceSeries[m].total).toBe(300_000);
    // The month after deferment ends, the balance finally drops.
    expect(plan.balanceSeries[25].total).toBeLessThan(300_000);
    expect(plan.feasible).toBe(true);
  });

  it('delays payoff by the deferment while paying the same amortization interest', () => {
    const deferred = planPayoff([studielan()], 0, 'avalanche', '2026-07');
    const immediate = planPayoff([studielan({ interestFreeUntil: undefined })], 0, 'avalanche', '2026-07');
    // The amortization phase is identical, just shifted 24 interest-free months
    // later — so total interest matches and payoff is pushed out by the deferment.
    expect(deferred.totalInterest).toBeCloseTo(immediate.totalInterest, 5);
    expect(deferred.months).toBe(immediate.months + 24);
  });

  // A linked expense into the loan: a voluntary payment that moves the balance
  // from month 0, while the minimum still waits for the deferment to end.
  const link = (amount: number): FixedExpense =>
    ({ id: 'e', name: 'Avdrag', amount, destinationKind: 'debt', debtId: 'd1' });

  it('pays a linked expense into a deferred loan from month 0, free of interest', () => {
    const paid = withLinkedPayments([studielan()], [link(1_000)]);
    expect(paid[0].paidWhileDeferred).toBe(1_000);
    const plan = planPayoff(paid, 0, 'avalanche', '2026-07');
    // 1 000/mo for the 24 deferred months, no interest: 300 000 − 24 000.
    for (let m = 1; m <= 24; m++) expect(plan.balanceSeries[m].total).toBe(300_000 - 1_000 * m);
    expect(plan.totalInterest).toBeGreaterThan(0); // interest only once repayment starts
    // The same in the year-end projection the Dashboard, Assets and Forecast pages use.
    const out = calcDebtBalanceByYear(paid, 3, '2026-07');
    expect(out.slice(0, 3)).toEqual([300_000, 288_000, 276_000]);
    expect(out[3]).toBeLessThan(276_000 - 12 * 1_000);
  });

  it('holds a deferred loan without a linked expense flat, also through withLinkedPayments', () => {
    const paid = withLinkedPayments([studielan()], []);
    const out = calcDebtBalanceByYear(paid, 2, '2026-07');
    expect(out).toEqual([300_000, 300_000, 300_000]);
    // An expense into another debt leaves it flat too.
    const other = withLinkedPayments([studielan(), debt({ id: 'x', balance: 0 })], [{ ...link(1_000), debtId: 'x' }]);
    expect(calcDebtBalanceByYear(other, 2, '2026-07')).toEqual([300_000, 300_000, 300_000]);
  });

  it('pays the minimum from the month the deferment ends, at the linked payment if larger', () => {
    // Deferred for 6 months from 2026-07; 0 % keeps the arithmetic exact.
    const loan = studielan({ balance: 60_000, rate: 0, minPayment: 3_000, interestFreeUntil: '2027-01' });
    const series = planPayoff(withLinkedPayments([loan], [link(1_000)]), 0, 'avalanche', '2026-07').balanceSeries;
    expect(series[6].total).toBe(54_000);        // 6 deferred months at 1 000
    expect(series[7].total).toBe(51_000);        // then the 3 000 minimum (it beats the link)
    const bigger = planPayoff(withLinkedPayments([loan], [link(5_000)]), 0, 'avalanche', '2026-07').balanceSeries;
    expect(bigger[6].total).toBe(30_000);
    expect(bigger[7].total).toBe(25_000);        // the 5 000 link stays the payment
  });

  it('accrues interest normally once the deferment ends', () => {
    const loan = studielan({ balance: 12_000, rate: 12, minPayment: 2_000, interestFreeUntil: '2026-08' });
    const series = planPayoff(withLinkedPayments([loan], [link(1_000)]), 0, 'avalanche', '2026-07').balanceSeries;
    expect(series[1].total).toBe(11_000);                         // deferred: no interest
    expect(series[2].total).toBeCloseTo(11_000 * 1.01 - 2_000, 6); // 1 %/mo, then the minimum
  });

  it('clears a deferred loan when the linked payment is larger than the balance, never below 0', () => {
    const loan = studielan({ balance: 2_500, rate: 3 });
    const plan = planPayoff(withLinkedPayments([loan], [link(1_000)]), 0, 'avalanche', '2026-07');
    expect(plan.balanceSeries.map(p => p.total)).toEqual([2_500, 1_500, 500, 0]);
    expect(plan.months).toBe(3);
    expect(plan.totalInterest).toBe(0);
    expect(calcDebtBalanceByYear(withLinkedPayments([loan], [link(10_000)]), 1, '2026-07')).toEqual([2_500, 0]);
  });

  it('pays a plan paydown into a deferred loan too', () => {
    const plan = [{ id: 'row', percent: 0, destinationKind: 'debt' as const, debtId: 'd1' }];
    const paid = withLinkedPayments([studielan()], [{ ...link(500), allocationId: 'row' }], plan);
    expect(paid[0].paidWhileDeferred).toBe(500);
    expect(calcDebtBalanceByYear(paid, 1, '2026-07')).toEqual([300_000, 294_000]);
  });

  it('rolls only the voluntary payment onto other debts once a loan cleared while deferred', () => {
    // The loan clears in month 2 of 6 deferred months, so its 3 000 minimum is never
    // paid; only its 1 000 keeps going, onto the other debt (0 %, no minimum of its own).
    const loan = studielan({ balance: 2_000, rate: 0, minPayment: 3_000, interestFreeUntil: '2027-01' });
    const other = debt({ id: 'x', balance: 50_000, rate: 0, minPayment: 500 });
    const series = planPayoff(withLinkedPayments([loan, other], [link(1_000)]), 0, 'avalanche', '2026-07').balanceSeries;
    // Months 1–2: 1 000 into the loan + 500 into the other. Then 1 500/mo into the other.
    expect(series[2].total).toBe(49_000);
    expect(series[6].total).toBe(43_000);
    expect(series[7].total).toBe(41_500); // not 41_500 − 2 000: no 3 000 minimum appears
  });

  it("does not count a deferred loan's voluntary payment as covering another debt's interest", () => {
    // 1 % a month on 100 000 is 1 000 of interest; the 600 minimum can't cover it.
    // The 5 000 into the deferred loan goes into that loan, so the plan never pays off.
    const loan = studielan({ balance: 300_000, rate: 3, minPayment: 3_000, interestFreeUntil: '2030-01' });
    const card = debt({ id: 'x', balance: 100_000, rate: 12, minPayment: 600 });
    const plan = planPayoff(withLinkedPayments([loan, card], [link(5_000)]), 0, 'avalanche', '2026-07');
    expect(plan.feasible).toBe(false);
    expect(plan.months).toBe(Infinity);
  });

  it('ignores the interest-free month when no current month is supplied (back-compat)', () => {
    const withKey = planPayoff([studielan()], 0, 'avalanche', '2026-07');
    const noKey = planPayoff([studielan()], 0, 'avalanche');
    // Without a reference month there's no deferment → it amortizes from month 0.
    expect(noKey.balanceSeries[1].total).toBeLessThan(300_000);
    expect(noKey.months).toBeLessThan(withKey.months);
  });
});

describe('interest-free period on a debt that is not a student loan', () => {
  // 0 % on a 12 000 consumer loan until 2026-10, 12 % after; 1 000/mo throughout.
  const sofa = (over: Partial<Debt> = {}): Debt =>
    debt({ type: 'consumer', balance: 12_000, rate: 12, minPayment: 1_000, interestFreeUntil: '2026-10', ...over });

  it('takes the payment as normal and charges no interest until the period ends', () => {
    const plan = planPayoff([sofa()], 0, 'avalanche', '2026-07');
    // Three free months at 1 000: no interest, the payment is not deferred.
    expect(plan.balanceSeries.slice(1, 4).map(p => p.total)).toEqual([11_000, 10_000, 9_000]);
    // From 2026-10 the after-period rate applies: 9 000 × 1 % = 90 interest, then 1 000 paid.
    expect(plan.balanceSeries[4].total).toBeCloseTo(8_090, 6);
    expect(plan.totalInterest).toBeGreaterThan(0);
    expect(plan.totalInterest).toBeLessThan(planPayoff([sofa({ interestFreeUntil: undefined })], 0, 'avalanche', '2026-07').totalInterest);
  });

  it('keeps the student-loan deferment only for a student loan', () => {
    expect(paymentDeferred(sofa(), '2026-07')).toBe(false);
    expect(paymentDeferred(sofa({ type: 'student' }), '2026-07')).toBe(true);
    expect(paymentDeferred(sofa({ type: 'student' }), '2026-10')).toBe(false);
  });

  it('ignores a period on a revolving line or a broken month', () => {
    const plan = planPayoff([sofa({ interestFreeUntil: 'soon' })], 0, 'avalanche', '2026-07');
    expect(plan.balanceSeries[1].total).toBeCloseTo(12_000 * 1.01 - 1_000, 6);
    expect(debtRateStatus(sofa({ revolving: true }), '2026-07')).toBe('known');
  });
});

describe('debtRateStatus', () => {
  it('reads interest-free while the period runs, then known or unknown', () => {
    const d = debt({ rate: 9, interestFreeUntil: '2026-10' });
    expect(debtRateStatus(d, '2026-09')).toBe('interestFree');
    expect(debtRateStatus(d, '2026-10')).toBe('known');
    expect(debtRateStatus({ ...d, rateUnknown: true }, '2026-09')).toBe('interestFree');
    expect(debtRateStatus({ ...d, rateUnknown: true }, '2026-10')).toBe('unknown');
    expect(debtRateStatus(debt({ rate: 0 }), '2026-10')).toBe('known');
  });
});

describe('interestFreeEndingSoon', () => {
  it('gives the months left within the last 3 months of the period, else null', () => {
    const d = debt({ interestFreeUntil: '2026-10' });
    expect(interestFreeEndingSoon(d, '2026-06')).toBeNull();
    expect(interestFreeEndingSoon(d, '2026-07')).toBe(3);
    expect(interestFreeEndingSoon(d, '2026-09')).toBe(1);
    expect(interestFreeEndingSoon(d, '2026-10')).toBeNull();
    expect(interestFreeEndingSoon(debt({}), '2026-09')).toBeNull();
  });
});

describe('unknownRateDebtIds', () => {
  it('lists the debts in the plan whose rate is not known', () => {
    expect(unknownRateDebtIds([
      debt({ id: 'a' }),
      debt({ id: 'b', rate: 0, rateUnknown: true }),
      // Interest-free now, the rate after the period not known.
      debt({ id: 'c', rate: 0, rateUnknown: true, interestFreeUntil: '2030-01' }),
      // Not in the plan: revolving, or paid off.
      debt({ id: 'd', rateUnknown: true, revolving: true }),
      debt({ id: 'e', rateUnknown: true, balance: 0 }),
    ])).toEqual(['b', 'c']);
    expect(unknownRateDebtIds([])).toEqual([]);
  });
});

describe('sumDebtByType', () => {
  it('sums only the balances of the given type, ignoring negatives', () => {
    const debts = [
      debt({ id: 'a', type: 'student', balance: 300_000 }),
      debt({ id: 'b', type: 'student', balance: 50_000 }),
      debt({ id: 'c', type: 'consumer', balance: 80_000 }),
      debt({ id: 'd', type: 'credit_card', balance: -10 }),
    ];
    expect(sumDebtByType(debts, 'student')).toBe(350_000);
    expect(sumDebtByType(debts, 'consumer')).toBe(80_000);
    expect(sumDebtByType(debts, 'credit_card')).toBe(0);
    expect(sumDebtByType([], 'student')).toBe(0);
  });
});

describe('lendingDebtTotal', () => {
  it('counts a credit line at its full frame, not the drawn balance', () => {
    const debts = [
      debt({ id: 'a', type: 'credit_card', balance: 20_000, creditLimit: 100_000, revolving: true }),
    ];
    expect(lendingDebtTotal(debts)).toBe(100_000);
  });

  it('falls back to the balance when a line has no recorded limit', () => {
    const debts = [
      debt({ id: 'a', type: 'credit_card', balance: 24_500 }),
      debt({ id: 'b', type: 'consumer', balance: 55_000 }),
    ];
    expect(lendingDebtTotal(debts)).toBe(79_500);
  });

  it('uses the balance when the drawn amount exceeds the frame', () => {
    // Over-limit (or a stale limit): never under-count real debt.
    const debts = [debt({ id: 'a', type: 'credit_card', balance: 30_000, creditLimit: 25_000 })];
    expect(lendingDebtTotal(debts)).toBe(30_000);
  });

  it('ignores negatives and NaN/undefined balances and limits', () => {
    const debts = [
      debt({ id: 'a', type: 'credit_card', balance: -10, creditLimit: NaN }),
      debt({ id: 'b', type: 'consumer', balance: 40_000 }),
      debt({ id: 'c', type: 'credit_card', balance: undefined as unknown as number, creditLimit: 50_000 }),
    ];
    expect(lendingDebtTotal(debts)).toBe(90_000);
    expect(lendingDebtTotal([])).toBe(0);
  });
});

describe('creditFrameBreakdown', () => {
  it('splits full-frame lines from balance-only debt and sums to lendingDebtTotal', () => {
    const debts = [
      debt({ id: 'a', type: 'credit_card', balance: 20_000, creditLimit: 100_000 }), // frame > balance → 100k frame
      debt({ id: 'b', type: 'student', balance: 200_000 }),                            // no frame → balance
      debt({ id: 'c', type: 'credit_card', balance: 50_000, creditLimit: 40_000 }),   // frame ≤ balance → balance
    ];
    const { nonFrameDebt, creditFrameTotal } = creditFrameBreakdown(debts);
    expect(creditFrameTotal).toBe(100_000);
    expect(nonFrameDebt).toBe(250_000); // 200k student + 50k over-limit card at balance
    expect(nonFrameDebt + creditFrameTotal).toBe(lendingDebtTotal(debts));
  });

  it('is all zeros for no debt', () => {
    expect(creditFrameBreakdown([])).toEqual({ nonFrameDebt: 0, creditFrameTotal: 0 });
  });
});

describe('debtPaydownVsPlan', () => {
  const snap = (debts: Debt[]): BalanceSnapshot => ({ debts } as unknown as BalanceSnapshot);

  it('returns empty when no month has non-revolving debt', () => {
    const r = debtPaydownVsPlan({ '2026-01': snap([debt({ balance: 0 })]) });
    expect(r.anchorMonth).toBeNull();
    expect(r.points).toEqual([]);
  });

  it('anchors at the first month with debt and tracks plan vs actual', () => {
    const r = debtPaydownVsPlan({
      '2026-01': snap([debt({ balance: 100_000 })]),
      '2026-02': snap([debt({ balance: 96_500 })]),
    });
    expect(r.anchorMonth).toBe('2026-01');
    expect(r.points).toHaveLength(2);
    expect(r.points[0].plan).toBe(100_000); // k=0 → anchor total
    expect(r.points[0].actual).toBe(100_000);
    expect(r.principalPaid).toBe(100_000 - 96_500);
  });

  it('reports ahead when the actual balance is below the minimums-only plan', () => {
    const planned = debtPaydownVsPlan({
      '2026-01': snap([debt({ balance: 100_000 })]),
      '2026-02': snap([debt({ balance: 100_000 })]),
    });
    const planMonth2 = planned.points[1].plan;
    const r = debtPaydownVsPlan({
      '2026-01': snap([debt({ balance: 100_000 })]),
      '2026-02': snap([debt({ balance: planMonth2 - 4_000 })]),
    });
    expect(r.aheadBy).toBeCloseTo(4_000, 0);
  });

  const linkTo = (debtId: string, amount: number, over: Partial<FixedExpense> = {}): FixedExpense =>
    ({ id: `e-${debtId}`, name: 'Avdrag', amount, destinationKind: 'debt', debtId, ...over });
  const snapWith = (debts: Debt[], fixedExpenses: FixedExpense[]): BalanceSnapshot =>
    ({ debts, fixedExpenses } as unknown as BalanceSnapshot);

  it('keeps a consumer loan at its minimum, so a linked payment above it shows as ahead', () => {
    // 0 %, 1 000 minimum, 3 000 linked: the plan falls 1 000 a month, the actual 3 000.
    const loan = debt({ id: 'c', balance: 50_000, rate: 0, minPayment: 1_000 });
    const pay = [linkTo('c', 3_000)];
    const r = debtPaydownVsPlan({
      '2026-01': snapWith([loan], pay),
      '2026-03': snapWith([{ ...loan, balance: 44_000 }], pay),
    });
    expect(r.points[1].plan).toBe(48_000);
    expect(r.aheadBy).toBe(4_000);
  });

  it('pays a linked expense into a deferred loan in the plan, so it falls with the actual', () => {
    const loan = debt({ id: 'd', type: 'student', balance: 60_000, rate: 3, minPayment: 3_000, interestFreeUntil: '2027-01' });
    const pay = [linkTo('d', 1_000)];
    const r = debtPaydownVsPlan({
      '2026-01': snapWith([loan], pay),
      '2026-03': snapWith([{ ...loan, balance: 58_000 }], pay),
    });
    expect(r.points[1].plan).toBe(58_000);
    expect(r.aheadBy).toBe(0);
    // No expense recorded: the deferred loan is planned flat.
    const none = debtPaydownVsPlan({ '2026-01': snap([loan]), '2026-03': snap([{ ...loan, balance: 60_000 }]) });
    expect(none.points[1].plan).toBe(60_000);
  });

  it('pays a deferred loan only from the month after its expense is recorded, and not while paused', () => {
    const loan = debt({ id: 'd', type: 'student', balance: 60_000, rate: 0, minPayment: 3_000, interestFreeUntil: '2027-01' });
    const pay = [linkTo('d', 1_000)];
    const r = debtPaydownVsPlan({
      '2026-01': snapWith([loan], []),
      '2026-03': snapWith([loan], pay),                        // linked in March: nothing moved yet
      '2026-05': snapWith([{ ...loan, balance: 58_000 }], [linkTo('d', 1_000, { automationPaused: true })]),
      '2026-07': snapWith([{ ...loan, balance: 58_000 }], []),
    });
    // Today's expense is not applied back: Jan–Mar planned flat, so the user is never "behind".
    expect(r.points.map(p => p.plan)).toEqual([60_000, 60_000, 58_000, 58_000]);
    expect(r.points.map(p => p.actual - p.plan)).toEqual([0, 0, 0, 0]);
  });

  it('excludes revolving cards and guards a NaN balance', () => {
    const r = debtPaydownVsPlan({
      '2026-01': snap([debt({ id: 'a', balance: 50_000 }), debt({ id: 'r', balance: 20_000, revolving: true })]),
      '2026-02': snap([debt({ id: 'a', balance: NaN }), debt({ id: 'r', balance: 20_000, revolving: true })]),
    });
    expect(r.points[0].actual).toBe(50_000); // revolving excluded
    expect(r.points.every(p => Number.isFinite(p.actual) && Number.isFinite(p.plan))).toBe(true);
  });
});

describe('extraPaymentSavings', () => {
  const balance = 3_000_000;
  const rate = 5.5;
  const term = 25;
  const basePayment = calcMonthlyPayment(balance, rate, term);

  it('is a no-op when the extra is zero', () => {
    const r = extraPaymentSavings(balance, rate, basePayment, 0);
    expect(r.monthsSaved).toBe(0);
    expect(r.interestSaved).toBeCloseTo(0, 0);
    expect(r.feasible).toBe(true);
  });

  it('shortens the term and cuts interest with a positive extra', () => {
    const r = extraPaymentSavings(balance, rate, basePayment, 3_000);
    expect(r.monthsSaved).toBeGreaterThan(0);
    expect(r.extraMonths).toBeLessThan(r.baseMonths);
    expect(r.interestSaved).toBeGreaterThan(0);
    expect(r.extraInterest).toBeLessThan(r.baseInterest);
  });

  it('clamps a negative extra to zero', () => {
    const r = extraPaymentSavings(balance, rate, basePayment, -5_000);
    expect(r.monthsSaved).toBe(0);
    expect(r.interestSaved).toBeCloseTo(0, 0);
  });

  it('reports infeasible when the base payment cannot outrun interest', () => {
    // A trivially small payment never amortizes → not feasible, no negative savings.
    const r = extraPaymentSavings(balance, rate, 100, 0);
    expect(r.feasible).toBe(false);
    expect(r.monthsSaved).toBe(0);
    expect(r.interestSaved).toBe(0);
  });
});

describe('totalMinPayments', () => {
  it('counts a missing or NaN minPayment as 0 instead of poisoning the sum', () => {
    const debts = [
      debt({ id: 'a', minPayment: 1000 }),
      debt({ id: 'b', minPayment: undefined as unknown as number }),
      debt({ id: 'c', minPayment: NaN }),
    ];
    expect(totalMinPayments(debts)).toBe(1000);
  });

  it("doesn't let a negative minPayment cancel another debt's", () => {
    const debts = [debt({ id: 'a', minPayment: 1000 }), debt({ id: 'b', minPayment: -1000 })];
    expect(totalMinPayments(debts)).toBe(1000);
  });

  it('includes revolving lines, as the Budget page always has', () => {
    const debts = [debt({ id: 'a', minPayment: 1000 }), debt({ id: 'b', revolving: true, minPayment: 500 })];
    expect(totalMinPayments(debts)).toBe(1500);
  });
});

const NOW = '2026-12';

describe('debtServiceLine', () => {
  const link = (over: Partial<FixedExpense> = {}): FixedExpense =>
    ({ id: 'e', name: 'Avdrag', amount: 3_000, destinationKind: 'debt', debtId: 'd', ...over });

  it('counts a linked payment above the minimum in full, as the debt section does', () => {
    const d = debt({ id: 'd', minPayment: 1_000 });
    expect(debtServiceLine([d], [link()], undefined, NOW).total).toBe(3_000);
    // A linked payment below the minimum still pays the minimum.
    expect(debtServiceLine([d], [link({ amount: 400 })], undefined, NOW).total).toBe(1_000);
  });

  it('leaves out a loan still deferred, unless a linked payment goes into it', () => {
    const deferred = debt({ id: 'd', type: 'student', minPayment: 2_000, interestFreeUntil: '2027-08' });
    expect(debtServiceLine([deferred, debt({ id: 'x', minPayment: 500 })], [], undefined, NOW).total).toBe(500);
    expect(debtServiceLine([deferred], [link({ amount: 1_000 })], undefined, NOW).total).toBe(1_000);
    // Once the deferment is over, the minimum is due.
    expect(debtServiceLine([deferred], [], undefined, '2027-09').total).toBe(2_000);
    // Nothing is due on it, so an unknown payment is no gap in the line.
    const unknown = { ...deferred, minPayment: 0, minPaymentUnknown: true };
    expect(debtServiceLine([unknown], [], undefined, NOW)).toEqual({ total: 0, paymentUnknown: false, show: false });
  });

  it('counts a plan paydown, also into a deferred loan, and it keeps an unknown payment unknown', () => {
    const plan = [{ id: 'row', percent: 0, destinationKind: 'debt' as const, debtId: 'd' }];
    const paydown = link({ id: 'x', amount: 500, allocationId: 'row' });
    // Deferred: no minimum is due, the plan's extra principal still goes in.
    const deferred = debt({ id: 'd', type: 'student', minPayment: 2_000, interestFreeUntil: '2027-08' });
    expect(debtServiceLine([deferred], [paydown], plan, NOW).total).toBe(500);
    // A plan paydown comes on top of the instalment, so it says nothing about it.
    const flagged = debt({ id: 'd', minPayment: 0, minPaymentUnknown: true });
    expect(debtServiceLine([flagged], [paydown], plan, NOW)).toEqual({ total: 500, paymentUnknown: true, show: true });
  });

  it("follows the month it is given: that month's deferment and expenses", () => {
    const deferred = debt({ id: 'd', type: 'student', minPayment: 2_000, interestFreeUntil: '2027-08' });
    // Viewing 2027-09 on the Budget page: the minimum is due that month.
    expect(debtServiceLine([deferred], [], undefined, '2027-09').total).toBe(2_000);
    // A month whose expenses pay 3 000 into it shows 3 000; one without, nothing due yet.
    expect(debtServiceLine([deferred], [link()], undefined, '2027-01').total).toBe(3_000);
    expect(debtServiceLine([deferred], [], undefined, '2027-01').total).toBe(0);
  });

  it('leaves out a revolving line, as the payoff plan does', () => {
    const card = debt({ id: 'c', revolving: true, minPayment: 500 });
    expect(debtServiceLine([card, debt({ id: 'x', minPayment: 1_000 })], [], undefined, NOW).total).toBe(1_000);
    expect(debtServiceLine([card], [link({ debtId: 'c' })], undefined, NOW).show).toBe(false);
  });
});

describe('unknown payment', () => {
  it('reads a payment missing from an unsanitized blob as unknown', () => {
    const raw = { ...debt(), minPayment: undefined } as unknown as Debt;
    expect(paymentUnknown(raw)).toBe(true);
    expect(paymentUnknown({ ...raw, revolving: true })).toBe(false);
  });

  it('a linked expense is the payment, so the mark goes', () => {
    const link: FixedExpense = { id: 'e', name: 'Avdrag', amount: 2_000, destinationKind: 'debt', debtId: 'd' };
    const flagged = debt({ id: 'd', minPayment: 0, minPaymentUnknown: true });
    const [paid] = withLinkedPayments([flagged], [link]);
    expect(paid.minPayment).toBe(2_000);
    expect(paymentUnknown(paid)).toBe(false);
    const raw = { ...debt({ id: 'd' }), minPayment: undefined } as unknown as Debt;
    expect(paymentUnknown(withLinkedPayments([raw], [link])[0])).toBe(false);
    // A paused expense pays nothing, so the mark stays.
    expect(paymentUnknown(withLinkedPayments([flagged], [{ ...link, automationPaused: true }])[0])).toBe(true);
  });

  it('the Budget debt-service line shows at a 0 total when a payment is unknown', () => {
    const flagged = debt({ id: 'd', minPayment: 0, minPaymentUnknown: true });
    expect(debtServiceLine([flagged], [], undefined, NOW)).toEqual({ total: 0, paymentUnknown: true, show: true });
    expect(debtServiceLine([debt({ minPayment: 0 })], [], undefined, NOW)).toEqual({ total: 0, paymentUnknown: false, show: false });
    expect(debtServiceLine([debt({ minPayment: 1500 })], [], undefined, NOW)).toEqual({ total: 1500, paymentUnknown: false, show: true });
    const link = { id: 'e', name: 'Avdrag', amount: 2_000, destinationKind: 'debt', debtId: 'd' } as FixedExpense;
    expect(debtServiceLine([flagged], [link], undefined, NOW).paymentUnknown).toBe(false);
  });

  it('reads the mark, but not on a revolving line', () => {
    expect(paymentUnknown(debt({ minPaymentUnknown: true }))).toBe(true);
    expect(paymentUnknown(debt())).toBe(false);
    expect(paymentUnknown(debt({ minPaymentUnknown: true, revolving: true }))).toBe(false);
  });

  it('saving the debt with a payment drops the mark and keeps the rest', () => {
    const stored = debt({ id: 'a', minPayment: 0, minPaymentUnknown: true, creditLimit: 5000 });
    const saved = clearPaymentUnknown({ ...stored, minPayment: 1200 });
    expect('minPaymentUnknown' in saved).toBe(false);
    expect(saved).toMatchObject({ id: 'a', minPayment: 1200, creditLimit: 5000 });
    expect(paymentUnknown(saved)).toBe(false);
  });
});

describe('finiteDebt', () => {
  it('turns a missing or broken balance, rate and payment into 0', () => {
    const raw = { ...debt({ id: 'a' }), balance: undefined, rate: NaN, minPayment: undefined } as unknown as Debt;
    expect(finiteDebt(raw)).toMatchObject({ id: 'a', balance: 0, rate: 0, minPayment: 0 });
    expect(finiteDebt(debt({ balance: 100, rate: 4, minPayment: 50 }))).toMatchObject({ balance: 100, rate: 4, minPayment: 50 });
  });

  it('keeps a missing balance out of the sums by type', () => {
    const raw = { ...debt({ type: 'student' }), balance: undefined } as unknown as Debt;
    expect(sumDebtByType([raw, debt({ type: 'student', balance: 1000 })], 'student')).toBe(1000);
  });
});
