import { describe, it, expect } from 'vitest';
import { computeAutomationPostings, applyAmortization, automationMortgage, monthlyPaydownPrincipal, unpaidStampMonths, paydownStampOnSave, recordDepartedPaydowns, pruneDepartedPaydowns, departedPaydownRules, mergePaydownStamps, type AutomationRule, type AutomationState } from './automation';
import { currentMortgage } from './existingMortgage';
import type { CoOwner, FixedExpense } from '../context/FinanceContext';

// A co-owner holding `pct` % of the home and of the loan.
const co = (pct: number, over: Partial<CoOwner> = {}): CoOwner => ({ id: `co-${pct}`, name: 'Co', ownershipPct: pct, ...over });

const rule = (over: Partial<AutomationRule> = {}): AutomationRule => ({
  id: 'a1',
  name: 'Rule',
  amount: 500,
  targetKind: 'savingsAccount',
  savingsAccountId: 'sav-1',
  startMonth: '2026-01',
  ...over,
});

const state = (over: Partial<AutomationState> = {}): AutomationState => ({
  savings: { 'sav-1': 1000 },
  scalars: { bufferAccount: 20_000, portfolio: 300_000, bsu: 50_000, pensionOtp: 210_000, pensionIps: 48_000 },
  mortgage: 1_000_000,
  mortgageRate: 5,
  debts: { 'debt-1': { balance: 50_000, rate: 12 } },
  housingMode: 'homeowner',
  ...over,
});

describe('computeAutomationPostings — savings', () => {
  it('posts one month when a single month is due', () => {
    const [p] = computeAutomationPostings([rule({ lastPostedMonth: '2026-06' })], state(), '2026-07');
    expect(p.monthsDue).toBe(1);
    expect(p.newBalance).toBe(1500);
    expect(p.newLastPostedMonth).toBe('2026-07');
  });

  it('catches up all missed months at once', () => {
    const [p] = computeAutomationPostings([rule({ lastPostedMonth: '2026-04' })], state(), '2026-07');
    expect(p.monthsDue).toBe(3);        // May, Jun, Jul
    expect(p.newBalance).toBe(2500);    // 1000 + 3×500
    expect(p.newLastPostedMonth).toBe('2026-07');
  });

  it('caps the applied months when capMonths is given but still stamps to current', () => {
    const [p] = computeAutomationPostings([rule({ lastPostedMonth: '2026-04' })], state(), '2026-07', 1);
    expect(p.monthsDue).toBe(1);
    expect(p.newBalance).toBe(1500);    // only one month applied
    expect(p.newLastPostedMonth).toBe('2026-07'); // rest of the gap skipped
  });

  it('starts from startMonth when never posted (next-month default → no post in start-1)', () => {
    expect(computeAutomationPostings([rule({ startMonth: '2026-08' })], state(), '2026-07')).toHaveLength(0);
    const [p] = computeAutomationPostings([rule({ startMonth: '2026-08' })], state(), '2026-08');
    expect(p.monthsDue).toBe(1);
  });

  it('does not post again in the same month it last posted', () => {
    expect(computeAutomationPostings([rule({ lastPostedMonth: '2026-07' })], state(), '2026-07')).toHaveLength(0);
  });

  it('skips (without stamping) a savings rule whose account was deleted', () => {
    expect(computeAutomationPostings([rule({ lastPostedMonth: '2026-06', savingsAccountId: 'gone' })], state(), '2026-07')).toHaveLength(0);
  });
});

describe('computeAutomationPostings — adjusted months', () => {
  it('moves an adjusted month at its own amount', () => {
    const [p] = computeAutomationPostings(
      [rule({ lastPostedMonth: '2026-06', amountByMonth: { '2026-07': 0 } })], state(), '2026-07');
    expect(p.newBalance).toBe(1000);    // nothing saved in July
  });

  it('catches up each month at its own amount', () => {
    const [p] = computeAutomationPostings(
      [rule({ lastPostedMonth: '2026-04', amountByMonth: { '2026-06': 100 } })], state(), '2026-07');
    expect(p.newBalance).toBe(2100);    // 1000 + 500 (May) + 100 (Jun) + 500 (Jul)
  });

  it('applies the most recent month when capped', () => {
    const [p] = computeAutomationPostings(
      [rule({ lastPostedMonth: '2026-04', amountByMonth: { '2026-05': 0, '2026-07': 200 } })], state(), '2026-07', 1);
    expect(p.newBalance).toBe(1200);
  });

  it('takes a negative amount back out (the correction for an already-posted month)', () => {
    const [p] = computeAutomationPostings([rule({ lastPostedMonth: '2026-06', amount: -500 })], state(), '2026-07');
    expect(p.newBalance).toBe(500);
  });
});

describe('computeAutomationPostings — buffer account', () => {
  const buf = (over: Partial<AutomationRule> = {}) =>
    rule({ targetKind: 'bufferAccount', savingsAccountId: undefined, ...over });

  it('grows the single buffer scalar by amount × monthsDue', () => {
    const [p] = computeAutomationPostings([buf({ lastPostedMonth: '2026-06' })], state(), '2026-07');
    expect(p.targetKind).toBe('bufferAccount');
    expect(p.monthsDue).toBe(1);
    expect(p.newBalance).toBe(20_500);          // 20 000 + 1×500
    expect(p.savingsAccountId).toBeUndefined();
  });

  it('catches up missed months into the buffer', () => {
    const [p] = computeAutomationPostings([buf({ lastPostedMonth: '2026-04' })], state(), '2026-07');
    expect(p.newBalance).toBe(21_500);          // 20 000 + 3×500
  });

  it('two buffer rules stack in the same month (no clobber)', () => {
    const [a, b] = computeAutomationPostings(
      [buf({ id: 'b1', lastPostedMonth: '2026-06' }), buf({ id: 'b2', amount: 1000, lastPostedMonth: '2026-06' })],
      state(), '2026-07',
    );
    expect(a.newBalance).toBe(20_500);          // 20 000 + 500
    expect(b.newBalance).toBe(21_500);          // + 1000, stacked on the first
  });
});

describe('computeAutomationPostings — the other scalar targets', () => {
  const scalar = (targetKind: AutomationRule['targetKind'], over: Partial<AutomationRule> = {}) =>
    rule({ targetKind, savingsAccountId: undefined, lastPostedMonth: '2026-06', ...over });

  it.each([
    ['portfolio', 300_500],
    ['bsu', 50_500],
    ['pensionOtp', 210_500],
    ['pensionIps', 48_500],
  ] as const)('grows %s by amount × monthsDue', (kind, expected) => {
    const [p] = computeAutomationPostings([scalar(kind)], state(), '2026-07');
    expect(p.targetKind).toBe(kind);
    expect(p.newBalance).toBe(expected);
  });

  it('keeps each scalar target independent (no cross-contamination)', () => {
    const posts = computeAutomationPostings(
      [scalar('portfolio', { id: 'p' }), scalar('bsu', { id: 'b', amount: 1000 })],
      state(), '2026-07',
    );
    expect(posts.map(p => p.newBalance)).toEqual([300_500, 51_000]);
  });

  it('rounds a fractional monthly contribution (OTP is a % of salary)', () => {
    const [p] = computeAutomationPostings([scalar('pensionOtp', { amount: 1583.3333 })], state(), '2026-07');
    expect(p.newBalance).toBe(211_583);
  });

  it('catches up missed pension months in one posting', () => {
    const [p] = computeAutomationPostings(
      [scalar('pensionOtp', { amount: 1000, lastPostedMonth: '2026-04' })], state(), '2026-07',
    );
    expect(p.monthsDue).toBe(3);
    expect(p.newBalance).toBe(213_000);
  });
});

describe('computeAutomationPostings — amortization-aware paydown', () => {
  const debtRule = (over: Partial<AutomationRule> = {}) =>
    rule({ id: 'p1', targetKind: 'debt', debtId: 'debt-1', savingsAccountId: undefined, amount: 5000, ...over });

  it('reduces a debt by the principal portion, not the full payment', () => {
    const [p] = computeAutomationPostings([debtRule({ lastPostedMonth: '2026-06' })], state(), '2026-07');
    // interest = 50000 × 12%/12 = 500; principal reduction = 5000 − 500 = 4500
    expect(p.newBalance).toBe(45_500);
  });

  it('compounds interest across a multi-month catch-up', () => {
    const [p] = computeAutomationPostings([debtRule({ lastPostedMonth: '2026-05' })], state(), '2026-07');
    // m1: 50000+500−5000 = 45500 ; m2: 45500+455−5000 = 40955
    expect(p.monthsDue).toBe(2);
    expect(p.newBalance).toBe(40_955);
  });

  it('floors a debt at 0 rather than going negative', () => {
    const s = state({ debts: { 'debt-1': { balance: 300, rate: 0 } } });
    const [p] = computeAutomationPostings([debtRule({ lastPostedMonth: '2026-06', amount: 500 })], s, '2026-07');
    expect(p.newBalance).toBe(0);
  });

  it('clears a small balance mid-catch-up and stays at 0', () => {
    const s = state({ mortgage: 700, mortgageRate: 5 });
    const m = rule({ id: 'm1', targetKind: 'mortgage', savingsAccountId: undefined, amount: 500, lastPostedMonth: '2026-05' });
    const [p] = computeAutomationPostings([m], s, '2026-07'); // 2 months due
    expect(p.newBalance).toBe(0);
  });

  it('flags an under-funded paydown (payment ≤ interest) and leaves the balance unchanged', () => {
    const s = state({ debts: { 'debt-1': { balance: 50_000, rate: 12 } } });
    const [p] = computeAutomationPostings([debtRule({ lastPostedMonth: '2026-06', amount: 400 })], s, '2026-07');
    expect(p.infeasible).toBe(true);
    expect(p.newBalance).toBe(50_000);
  });

  it('skips a mortgage rule while in first_buyer mode (no mortgage exists)', () => {
    const s = state({ housingMode: 'first_buyer' });
    const m = rule({ id: 'm1', targetKind: 'mortgage', savingsAccountId: undefined, amount: 5000, lastPostedMonth: '2026-06' });
    expect(computeAutomationPostings([m], s, '2026-07')).toHaveLength(0);
  });

  it('skips a BSU rule once the BSU is used (the account is closed)', () => {
    const b = rule({ id: 'b1', targetKind: 'bsu', savingsAccountId: undefined, amount: 2000, lastPostedMonth: '2026-06' });
    expect(computeAutomationPostings([b], state({ bsuUsed: true }), '2026-07')).toHaveLength(0);
    const [p] = computeAutomationPostings([b], state(), '2026-07');
    expect(p.newBalance).toBe(52_000);
  });

  it('transitioning: a mortgage payment accrues interest at the current loan\'s rate', () => {
    const m = currentMortgage(
      'transitioning',
      { houseDebt: 2_000_000 },
      { currentMortgageBalance: 2_000_000, rente: 4, nedbetalingstid: 20, nedbetalingstidAsOf: '2026-01', currentMortgageBalanceAsOf: '2026-01' },
      { currentMortgageBalance: 2_000_000 },
      '2026-07',
    );
    const s = state({ housingMode: 'transitioning', ...automationMortgage(m) });
    expect(s.mortgageRate).toBe(4);
    const rule1 = rule({ id: 'm1', targetKind: 'mortgage', savingsAccountId: undefined, amount: 12_000, lastPostedMonth: '2026-06' });
    const [p] = computeAutomationPostings([rule1], s, '2026-07');
    // Interest at 4 % (not a planned loan's rate): 2 000 000 × 4 % / 12.
    expect(p.newBalance).toBe(Math.round(2_000_000 - (12_000 - 2_000_000 * 0.04 / 12)));
  });

  it('charges no interest on a deferred student loan before its interest-free month, then charges it', () => {
    const s = state({ debts: { 'debt-1': { balance: 50_000, rate: 12, minPayment: 2_000, interestFreeUntil: '2026-07' } } });
    // 2026-06 is still interest-free: the whole 5 000 goes to principal.
    const [june] = computeAutomationPostings([debtRule({ lastPostedMonth: '2026-05' })], s, '2026-06');
    expect(june.newBalance).toBe(45_000);
    expect(june.infeasible).toBe(false);
    // A catch-up across the boundary: June free, July charged at 12 % on 45 000.
    const [both] = computeAutomationPostings([debtRule({ lastPostedMonth: '2026-05' })], s, '2026-07');
    expect(both.newBalance).toBe(Math.round(45_000 + 45_000 * 0.01 - 5_000));
  });

  it('pays an interest-free consumer loan as normal: no interest before its interest month, the rate from it', () => {
    // Not a student loan: the instalment is due during the period too.
    const s = state({ debts: { 'debt-1': { balance: 20_000, rate: 19.2, minPayment: 1_000, interestFreeUntil: '2026-07' } } });
    const pay = (lastPostedMonth: string, month: string) =>
      computeAutomationPostings([debtRule({ amount: 1_000, lastPostedMonth })], s, month)[0];
    // 2026-05 and 2026-06 are interest-free: every krone goes to principal.
    expect(pay('2026-04', '2026-06').newBalance).toBe(18_000);
    // 2026-07 is the first month with interest: 1.6 % of 18 000 is charged.
    expect(pay('2026-04', '2026-07').newBalance).toBe(Math.round(18_000 + 18_000 * 0.016 - 1_000));
  });

  it('skips (without stamping) a debt rule whose debt was deleted', () => {
    expect(computeAutomationPostings([debtRule({ lastPostedMonth: '2026-06', debtId: 'gone' })], state(), '2026-07')).toHaveLength(0);
  });
});

describe('computeAutomationPostings — co-owned mortgage scope', () => {
  const m = (over: Partial<AutomationRule> = {}) =>
    rule({ id: 'm1', targetKind: 'mortgage', savingsAccountId: undefined, amount: 5000, lastPostedMonth: '2026-06', ...over });
  // 1 000 000 at 5 %: one month's interest is 4 166.67.

  it("'whole' (and absent) pays the amount as-is, whatever the share", () => {
    const s = state({ coOwners: [co(50)] });
    const [whole] = computeAutomationPostings([m({ mortgagePaymentScope: 'whole' })], s, '2026-07');
    const [absent] = computeAutomationPostings([m()], s, '2026-07');
    expect(whole.newBalance).toBe(Math.round(1_000_000 + 1_000_000 * 0.05 / 12 - 5000));
    expect(absent.newBalance).toBe(whole.newBalance);
  });

  it("'myShare' grosses the amount up by the debt share", () => {
    const [p] = computeAutomationPostings([m({ mortgagePaymentScope: 'myShare' })], state({ coOwners: [co(50)] }), '2026-07');
    expect(p.newBalance).toBe(Math.round(1_000_000 + 1_000_000 * 0.05 / 12 - 10_000));
  });

  it("'myShare' with no co-owners (share absent) pays the amount as-is", () => {
    const [p] = computeAutomationPostings([m({ mortgagePaymentScope: 'myShare' })], state(), '2026-07');
    expect(p.newBalance).toBe(Math.round(1_000_000 + 1_000_000 * 0.05 / 12 - 5000));
  });

  it("stamps a 'myShare' rule without moving the loan while the user carries none of it", () => {
    const [p] = computeAutomationPostings(
      [m({ mortgagePaymentScope: 'myShare', lastPostedMonth: '2026-01' })], state({ coOwners: [co(100)] }), '2026-07');
    expect(p).toMatchObject({ noChange: true, newBalance: 1_000_000, newLastPostedMonth: '2026-07' });
  });

  // Balance after each month's payment at 5 % (interest, then the payment).
  const amortized = (payments: number[]) =>
    Math.round(payments.reduce((bal, pay) => bal + bal * 0.05 / 12 - pay, 1_000_000));

  it("a 'myShare' catch-up grosses each month up by the share in force that month", () => {
    // Co-owner leaves after April: Mar-Apr the user pays half the instalment, May-Jun all of it.
    const [left] = computeAutomationPostings(
      [m({ mortgagePaymentScope: 'myShare', lastPostedMonth: '2026-02' })],
      state({ coOwners: [co(50, { since: '2025-01', until: '2026-04' })] }), '2026-06');
    expect(left.newBalance).toBe(amortized([10_000, 10_000, 5000, 5000]));
    // Co-owner joins in May: the reverse.
    const [joined] = computeAutomationPostings(
      [m({ mortgagePaymentScope: 'myShare', lastPostedMonth: '2026-02' })],
      state({ coOwners: [co(50, { since: '2026-05' })] }), '2026-06');
    expect(joined.newBalance).toBe(amortized([5000, 5000, 10_000, 10_000]));
  });

  it("a 'myShare' catch-up skips only the months the user carried none of the loan", () => {
    const [p] = computeAutomationPostings(
      [m({ mortgagePaymentScope: 'myShare', lastPostedMonth: '2026-02' })],
      state({ coOwners: [co(100, { until: '2026-04' })] }), '2026-06');
    expect(p.noChange).toBeUndefined();
    expect(p.newBalance).toBe(amortized([5000, 5000]));
  });

  it('never grosses up a savings rule aimed at the mortgage (an extra payment)', () => {
    // Saving rules carry no scope, so the debt share doesn't touch them.
    const [p] = computeAutomationPostings([m({ id: 'sv1' })], state({ coOwners: [co(75)] }), '2026-07');
    expect(p.newBalance).toBe(Math.round(1_000_000 + 1_000_000 * 0.05 / 12 - 5000));
  });
});

describe('computeAutomationPostings — two payments to one loan', () => {
  const loanRule = (over: Partial<AutomationRule> = {}) =>
    rule({ targetKind: 'mortgage', savingsAccountId: undefined, lastPostedMonth: '2026-06', ...over });
  // 1 000 000 at 5 %: one month's interest is 4 166.67.

  it("charges the month's interest once, whichever order the rules come in", () => {
    const main = loanRule({ id: 'main', amount: 10_000 });
    const extra = loanRule({ id: 'extra', amount: 2000 });
    const expected = Math.round(1_000_000 + 1_000_000 * 0.05 / 12 - 12_000);
    for (const rules of [[main, extra], [extra, main]]) {
      const postings = computeAutomationPostings(rules, state(), '2026-07');
      expect(postings.map(p => p.infeasible)).toEqual([false, false]);
      expect(postings.at(-1)!.newBalance).toBe(expected);
    }
  });

  it('keeps charging interest once per month across a catch-up, month by month', () => {
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-05' });
    const extra = loanRule({ id: 'extra', amount: 2000, lastPostedMonth: '2026-04' });
    const postings = computeAutomationPostings([main, extra], state(), '2026-07');
    // May: 'main' already paid it, so its interest is charged and 'extra' pays
    // principal. June and July: the month's interest once, then both payments.
    const may = 1_000_000 - 2000;
    const jun = may + may * 0.05 / 12 - 12_000;
    const jul = jun + jun * 0.05 / 12 - 12_000;
    expect(postings.at(-1)!.newBalance).toBe(Math.round(jul));
  });

  it("counts a month another rule's stamp covers as interest-charged", () => {
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-05' });
    const extra = loanRule({ id: 'extra', amount: 2000, lastPostedMonth: '2026-06' });
    const postings = computeAutomationPostings([main, extra], state(), '2026-07');
    // 'extra' already paid June in an earlier run, so June's interest is charged.
    const m1 = 1_000_000 - 10_000;
    const m2 = m1 + m1 * 0.05 / 12 - 10_000;
    expect(postings.at(-1)!.newBalance).toBe(Math.round(m2) - 2000);
  });

  it("treats a month another rule already posted to the loan as interest-charged", () => {
    // 'main' already posted through July, so confirming the extra payment's
    // two-month catch-up afterwards pays principal only. July's interest was
    // charged on a balance without the extra June payment, so the interest on
    // that payment comes back.
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-07' });
    const extra = loanRule({ id: 'extra', amount: 2000, lastPostedMonth: '2026-05' });
    const [p] = computeAutomationPostings([extra], state(), '2026-07', undefined, [main, extra]);
    expect(p.newBalance).toBe(Math.round(1_000_000 - 2000 - 2000 * 0.05 / 12 - 2000));
  });

  it("charges the interest of months another rule's declined catch-up skipped", () => {
    // Both rules last paid May. 'main' declined its catch-up in July: it paid
    // July only, so June's interest is still to charge when 'extra' catches up.
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-07', uncoveredMonths: { '2026-06': 0 } });
    const extra = loanRule({ id: 'extra', amount: 5000, lastPostedMonth: '2026-05' });
    const [p] = computeAutomationPostings([extra], state(), '2026-07', undefined, [main, extra]);
    const june = 1_000_000 + 1_000_000 * 0.05 / 12 - 5000;
    // July's interest, charged by 'main' before June's net payment, comes back on that payment.
    expect(p.newBalance).toBe(Math.round(june - (1_000_000 - june) * 0.05 / 12 - 5000));
  });

  it("charges only the part of a month's interest another payment has not already paid", () => {
    // 'extra' put 3000 toward June's 4166.67 of interest without covering it.
    const extra = loanRule({ id: 'extra', amount: 3000, lastPostedMonth: '2026-06', uncoveredMonths: { '2026-06': 3000 } });
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-05' });
    const [p] = computeAutomationPostings([main], state(), '2026-06', undefined, [main, extra]);
    expect(p.newBalance).toBe(Math.round(1_000_000 + 1_000_000 * 0.05 / 12 - 3000 - 10_000));
  });

  it('records the months a declined loan catch-up skipped while another rule still owes them', () => {
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-04' });
    const extra = loanRule({ id: 'extra', amount: 5000, lastPostedMonth: '2026-04' });
    const [p] = computeAutomationPostings([main], state(), '2026-07', 1, [main, extra]);
    expect(p.monthsDue).toBe(1);
    expect(p.uncoveredMonths).toEqual({ '2026-05': 0, '2026-06': 0 });
  });

  it('drops skipped months every other rule on the loan has already passed', () => {
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-04', uncoveredMonths: { '2026-02': 0 } });
    const extra = loanRule({ id: 'extra', amount: 5000, lastPostedMonth: '2026-05' });
    const [p] = computeAutomationPostings([main], state(), '2026-07', 1, [main, extra]);
    expect(p.uncoveredMonths).toEqual({ '2026-06': 0 });
  });

  it('records no skipped months for a declined catch-up on a loan no other rule pays', () => {
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-04' });
    const [p] = computeAutomationPostings([main], state(), '2026-07', 1, [main]);
    expect(p.uncoveredMonths).toEqual({});
  });

  it('leaves the recorded months alone on a posting that covers every month', () => {
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': 0 } });
    const [p] = computeAutomationPostings([main], state(), '2026-07');
    expect(p).not.toHaveProperty('uncoveredMonths');
  });

  it("records what a payment put toward months whose interest it couldn't cover", () => {
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-08', uncoveredMonths: { '2026-06': 0, '2026-07': 0 } });
    const extra = loanRule({ id: 'extra', amount: 3000, lastPostedMonth: '2026-05' });
    const other = loanRule({ id: 'other', amount: 5000, lastPostedMonth: '2026-05' });
    const [p] = computeAutomationPostings([extra], state(), '2026-08', undefined, [main, extra, other]);
    expect(p.uncoveredMonths).toEqual({ '2026-06': 3000, '2026-07': 3000 });
    expect(p.monthsShort).toBe(2);
    expect(p.infeasible).toBe(true);
  });

  // Click through the catch-up prompt the way FinanceContext does: post one
  // rule against the others, write its stamp and recorded months, move on.
  const clickThrough = (rules: AutomationRule[], steps: [string, 'all' | 'one'][], month = '2026-08') => {
    let s = state();
    for (const [id, choice] of steps) {
      const target = rules.find(r => r.id === id)!;
      const [p] = computeAutomationPostings([target], s, month, choice === 'one' ? 1 : undefined, rules);
      s = { ...s, mortgage: p.newBalance };
      rules = rules.map(r => {
        if (r.id !== id) return r;
        const { uncoveredMonths: _old, ...rest } = r;
        const kept = p.uncoveredMonths ?? r.uncoveredMonths;
        return { ...rest, lastPostedMonth: month, ...(kept && Object.keys(kept).length ? { uncoveredMonths: kept } : {}) };
      });
    }
    return s.mortgage;
  };

  it('ends at the same balance whichever of two catch-ups is answered first', () => {
    const rules = [
      loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-05' }),
      loanRule({ id: 'extra', amount: 3000, lastPostedMonth: '2026-05' }),
    ];
    const a = clickThrough(rules, [['main', 'one'], ['extra', 'all']]);
    const b = clickThrough(rules, [['extra', 'all'], ['main', 'one']]);
    // August: one month's interest on 1 000 000, then both payments.
    expect(a).toBe(Math.round(1_000_000 + 1_000_000 * 0.05 / 12 - 13_000));
    expect(b).toBe(a);
  });

  it('charges every skipped month its interest whichever of three catch-ups is answered first', () => {
    const rules = [
      loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-05' }),
      loanRule({ id: 'e1', amount: 3000, lastPostedMonth: '2026-05' }),
      loanRule({ id: 'e2', amount: 5000, lastPostedMonth: '2026-05' }),
    ];
    const a = clickThrough(rules, [['main', 'one'], ['e1', 'all'], ['e2', 'all']]);
    const b = clickThrough(rules, [['main', 'one'], ['e2', 'all'], ['e1', 'all']]);
    // Each month's interest is worked out on the balance at the click, so the
    // two orders differ by a few kroner, never by a month's interest.
    expect(Math.abs(a - b)).toBeLessThan(100);
    // June and July: 8000 paid against about 4140 of interest each; August: 18 000 after interest.
    const aug = 1_000_000 + 1_000_000 * 0.05 / 12 - 18_000;
    expect(a).toBeGreaterThan(aug - 2 * (8000 - 4100));
    expect(a).toBeLessThan(aug - 2 * (8000 - 4200));
  });

  it('never moves less on "catch up all" than on "just this month"', () => {
    const main = loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-08', uncoveredMonths: { '2026-06': 0, '2026-07': 0 } });
    const extra = loanRule({ id: 'extra', amount: 3000, lastPostedMonth: '2026-05' });
    const [all] = computeAutomationPostings([extra], state(), '2026-08', undefined, [main, extra]);
    const [one] = computeAutomationPostings([extra], state(), '2026-08', 1, [main, extra]);
    expect(one.newBalance).toBe(1_000_000 - 3000);
    expect(all.newBalance).toBeLessThanOrEqual(one.newBalance);
  });

  it('charges each debt its own interest', () => {
    const s = state({ debts: { 'debt-1': { balance: 50_000, rate: 12 }, 'debt-2': { balance: 50_000, rate: 12 } } });
    const a = loanRule({ id: 'a', targetKind: 'debt', debtId: 'debt-1', amount: 5000 });
    const b = loanRule({ id: 'b', targetKind: 'debt', debtId: 'debt-2', amount: 5000 });
    const postings = computeAutomationPostings([a, b], s, '2026-07');
    expect(postings.map(p => p.newBalance)).toEqual([45_500, 45_500]);
  });
});

describe('computeAutomationPostings — co-owner share changes with a second payment to the loan', () => {
  // 1 000 000 at 5 %. Co-owner A holds half through February; co-owner B holds
  // all of March only. So the user carries half the loan in February, none in
  // March, and all of it from April.
  const coOwners = [
    co(50, { id: 'a', since: '2025-01', until: '2026-02' }),
    co(100, { id: 'b', since: '2026-03', until: '2026-03' }),
  ];
  const r = 0.05 / 12;
  const mine = (over: Partial<AutomationRule>) => rule({
    id: 'mine', targetKind: 'mortgage', savingsAccountId: undefined, mortgagePaymentScope: 'myShare',
    lastPostedMonth: '2026-01', ...over,
  });
  const extra = (over: Partial<AutomationRule>) => rule({
    id: 'extra', targetKind: 'mortgage', savingsAccountId: undefined, ...over,
  });

  it("charges each month's interest once against a declined catch-up's uncovered months", () => {
    // `extra` declined its catch-up in May: it paid May only, so Feb-Apr are uncovered.
    const declined = extra({ amount: 2000, lastPostedMonth: '2026-05', uncoveredMonths: { '2026-02': 0, '2026-03': 0, '2026-04': 0 } });
    const [p] = computeAutomationPostings([mine({ amount: 5000 })], state({ coOwners }), '2026-05', undefined, [declined]);
    let bal = 1_000_000;
    bal = bal + bal * r - 10_000; // Feb: interest charged here, payment grossed up by the half share
    //                               Mar: skipped, the co-owner paid it; no interest, no payment
    bal = bal + bal * r - 5000;   // Apr: interest charged here
    // May: `extra` already charged it, on a balance without Feb-Apr's net
    // payments; the interest on those comes back, then all principal.
    bal = bal - (1_000_000 - bal) * r - 5000;
    expect(p.newBalance).toBe(Math.round(bal));
    expect(p.noChange).toBeUndefined();
    expect(p.uncoveredMonths).toBeUndefined();
  });

  it('records the grossed short payments by month and the other rule charges only what is left', () => {
    // A small 'myShare' payment can't cover the interest; `extra` hasn't caught up yet.
    const pending = extra({ amount: 10_000, lastPostedMonth: '2026-01' });
    const [short] = computeAutomationPostings([mine({ amount: 2000 })], state({ coOwners }), '2026-04', undefined, [pending]);
    expect(short.newBalance).toBe(1_000_000);
    expect(short.monthsShort).toBe(2);
    // February's payment is grossed up to 4 000; March (0 % share) is never recorded.
    expect(short.uncoveredMonths).toEqual({ '2026-02': 4000, '2026-04': 2000 });

    const stamped = mine({ amount: 2000, lastPostedMonth: '2026-04', uncoveredMonths: short.uncoveredMonths });
    const [p] = computeAutomationPostings([pending], state({ coOwners }), '2026-04', undefined, [stamped]);
    let bal = 1_000_000;
    bal = bal + (bal * r - 4000) - 10_000; // Feb: only the interest left after the 4 000
    bal = bal - 10_000;                    // Mar: the co-owner covered it, all principal
    bal = bal + (bal * r - 2000) - 10_000; // Apr: only the interest left after the 2 000
    expect(p.newBalance).toBe(Math.round(bal));
  });

  describe('a co-owner carrying the whole loan through September', () => {
    const s = state({ coOwners: [co(100, { id: 'x', until: '2026-09' })] });
    const A = mine({ id: 'A', amount: 9000, lastPostedMonth: '2026-07' });
    const B = extra({ id: 'B', amount: 1000, lastPostedMonth: '2026-07' });
    const NOW = '2026-11';
    // Post `first` (the other rule waits as `others`), then the other with `first` stamped.
    const inTurn = (first: AutomationRule, second: AutomationRule, cap?: number) => {
      const [p1] = computeAutomationPostings([first], s, NOW, cap, [second]);
      const stamped = { ...first, lastPostedMonth: NOW, uncoveredMonths: p1.uncoveredMonths };
      const [p2] = computeAutomationPostings([second], { ...s, mortgage: p1.newBalance }, NOW, undefined, [stamped]);
      return { p1, p2 };
    };

    it("the co-owners' months count as paid whichever catch-up prompt is answered first", () => {
      const aThenB = inTurn(A, B).p2.newBalance;
      const both = computeAutomationPostings([A, B], s, NOW);
      expect(both[both.length - 1].newBalance).toBe(aThenB);
      // Aug-Sep were the co-owners': B's payments are principal. Oct-Nov: the
      // month's interest once, then both payments.
      let ab = 1_000_000 - 2000;
      ab = ab + ab * r - 10_000;
      ab = ab + ab * r - 10_000;
      expect(aThenB).toBe(Math.round(ab));

      // B first: Aug-Sep are principal (not charged interest, which was the
      // 2 000 kr order gap), and its 1 000 goes toward Oct-Nov interest, which
      // A then charges only the rest of.
      const bThenA = inTurn(B, A);
      expect(bThenA.p1.newBalance).toBe(1_000_000 - 2000);
      expect(bThenA.p1.uncoveredMonths).toEqual({ '2026-10': 1000, '2026-11': 1000 });
      expect(bThenA.p2.newBalance).toBe(aThenB);
    });

    it('a declined catch-up never records 0 % months as uncovered', () => {
      // A declined: it pays November only. October (a month the user carried
      // the loan) stays uncovered; August and September were the co-owners'.
      const { p1, p2 } = inTurn(A, B, 1);
      expect(p1.uncoveredMonths).toEqual({ '2026-10': 0 });
      let bal = 1_000_000;
      bal = bal + bal * r - 9000; // A: November only
      // B: Aug, Sep and Nov are principal. October's interest is still due and
      // B's 1 000 can't cover it, so October moves nothing and is B's short month.
      // A charged November before B's Aug-Sep payments, so their interest comes back.
      expect(p2.newBalance).toBe(Math.round(p1.newBalance - 2000 - 2000 * r - 1000));
      expect(p1.newBalance).toBe(Math.round(bal));
      expect(p2.monthsShort).toBe(1);
    });
  });

  it('a 0 % month skipped in one call counts as charged for the other rule in that call', () => {
    const both = computeAutomationPostings(
      [mine({ amount: 5000 }), extra({ amount: 6000, lastPostedMonth: '2026-01' })], state({ coOwners }), '2026-04');
    const last = both[both.length - 1];
    let bal = 1_000_000;
    // Each month's interest once, then both payments; March's interest is the co-owner's.
    bal = bal + bal * r - 6000 - 10_000; // Feb: `mine` grossed up by the half share
    bal = bal - 6000;                    // Mar: `mine` pays nothing
    bal = bal + bal * r - 6000 - 5000;   // Apr
    expect(last.newBalance).toBe(Math.round(bal));
    expect(both.map(p => p.newBalance)).toEqual([last.newBalance, last.newBalance]);
  });
});

describe('computeAutomationPostings — mixed batch', () => {
  it('resolves several rules in one call', () => {
    const savings = rule({ id: 's1', lastPostedMonth: '2026-06' });
    const debt = rule({ id: 'd1', targetKind: 'debt', debtId: 'debt-1', savingsAccountId: undefined, amount: 5000, lastPostedMonth: '2026-06' });
    const postings = computeAutomationPostings([savings, debt], state(), '2026-07');
    expect(postings.map(p => p.rule.id).sort()).toEqual(['d1', 's1']);
  });

  it('stacks two rules pointed at the same savings account', () => {
    const a = rule({ id: 'a', amount: 500, lastPostedMonth: '2026-06' });
    const b = rule({ id: 'b', amount: 300, lastPostedMonth: '2026-06' });
    const postings = computeAutomationPostings([a, b], state(), '2026-07'); // base 1000
    expect(postings.find(p => p.rule.id === 'a')!.newBalance).toBe(1500);
    expect(postings.find(p => p.rule.id === 'b')!.newBalance).toBe(1800); // cumulative
  });
});

describe('computeAutomationPostings — a plan paydown is extra principal', () => {
  const loanRule = (over: Partial<AutomationRule> = {}) =>
    rule({ targetKind: 'mortgage', savingsAccountId: undefined, lastPostedMonth: '2026-06', ...over });
  // 1 000 000 at 5 %: one month's interest is 4 166.67.
  const debtRule = (over: Partial<AutomationRule>) => rule({ targetKind: 'debt', debtId: 'debt-1',
    savingsAccountId: undefined, lastPostedMonth: '2026-05', ...over });
  // 50 000 at 12 % (500 a month) with a lender's instalment of 2000.
  const withInstalment = (balance = 50_000, minPayment = 2000) =>
    state({ debts: { 'debt-1': { balance, rate: 12, minPayment } } });

  it('puts the whole paydown on the principal when no regular instalment is linked', () => {
    const [p] = computeAutomationPostings([loanRule({ id: 'plan', amount: 2000, extraPrincipal: true })], state(), '2026-07');
    expect(p.newBalance).toBe(998_000);
    expect(p.infeasible).toBe(false);
  });

  it('charges no interest across a catch-up, on a debt too', () => {
    const plan = debtRule({ id: 'plan', amount: 300, lastPostedMonth: '2026-04', extraPrincipal: true });
    // 300 is below a month's 500 interest, but the instalment outside the app paid that.
    const [p] = computeAutomationPostings([plan], withInstalment(), '2026-07');
    expect(p).toMatchObject({ newBalance: 49_100, infeasible: false, monthsDue: 3 });
    expect(p.uncoveredMonths).toBeUndefined();
  });

  it('keeps charging the interest once when a regular instalment is linked', () => {
    const main = loanRule({ id: 'main', amount: 10_000 });
    const plan = loanRule({ id: 'plan', amount: 2000, extraPrincipal: true });
    const expected = Math.round(1_000_000 + 1_000_000 * 0.05 / 12 - 12_000);
    for (const rules of [[main, plan], [plan, main]]) {
      expect(computeAutomationPostings(rules, state(), '2026-07').at(-1)!.newBalance).toBe(expected);
    }
  });

  it('leaves the interest to a regular instalment still behind, which charges it when it pays', () => {
    const main = debtRule({ id: 'main', amount: 5000 });
    const plan = debtRule({ id: 'plan', amount: 2000, extraPrincipal: true });
    // Only the plan paydown's catch-up is answered: the instalment has not paid June or July yet.
    const [p] = computeAutomationPostings([plan], withInstalment(), '2026-07', undefined, [main, plan]);
    expect(p.newBalance).toBe(46_000);
    // It records what it moved free of interest, while the instalment is behind.
    expect(p.moved).toEqual({ '2026-06': 2000, '2026-07': 2000 });
    // Then the instalment's: each month charged once, on the balance before the paydown's moves.
    const [m] = computeAutomationPostings([main], withInstalment(46_000), '2026-07', undefined,
      [main, { ...plan, lastPostedMonth: '2026-07', moved: p.moved }]);
    // Jun: 50 000 + 500 − 7000 = 43 500; Jul: 43 500 + 435 − 7000 = 36 935.
    expect(m.newBalance).toBe(36_935);
    const [together] = computeAutomationPostings([main, plan], withInstalment(), '2026-07');
    expect(together.newBalance).toBe(36_935);
  });

  it('ignores a paused regular instalment: it moves nothing, so the instalment is paid outside the app', () => {
    const main = loanRule({ id: 'main', amount: 10_000, paused: true });
    const plan = loanRule({ id: 'plan', amount: 2000, extraPrincipal: true });
    const [p] = computeAutomationPostings([main, plan], state(), '2026-07');
    expect(p.newBalance).toBe(998_000);
  });

  it('gives the same balance whether a regular instalment is linked before or after the catch-up is answered', () => {
    const plan = debtRule({ id: 'plan', amount: 2000, lastPostedMonth: '2026-04', extraPrincipal: true });
    // Answered first: April to July carry no interest.
    const [first] = computeAutomationPostings([plan], withInstalment(), '2026-07');
    expect(first.newBalance).toBe(44_000);
    // A regular instalment linked first is stamped to July without paying May to July.
    const asExpense = { id: 'plan', destinationKind: 'debt' as const, debtId: 'debt-1', lastPostedMonth: '2026-04' };
    const uncoveredMonths = unpaidStampMonths(undefined, { destinationKind: 'debt', debtId: 'debt-1' }, '2026-07', [asExpense]);
    expect(uncoveredMonths).toEqual({ '2026-05': 0, '2026-06': 0, '2026-07': 0 });
    const main = debtRule({ id: 'main', amount: 5000, lastPostedMonth: '2026-07', uncoveredMonths });
    const [after] = computeAutomationPostings([plan], withInstalment(), '2026-07', undefined, [main, plan]);
    expect(after.newBalance).toBe(first.newBalance);
  });

  it('keeps charging the interest to a paydown on a debt with no instalment', () => {
    // Jun: 50 000 + 500 − 2000 = 48 500; Jul: 48 500 + 485 − 2000 = 46 985.
    for (const minPayment of [0, NaN]) {
      const [p] = computeAutomationPostings([debtRule({ id: 'plan', amount: 2000, extraPrincipal: true })],
        withInstalment(50_000, minPayment), '2026-07');
      expect(p.newBalance).toBe(46_985);
    }
    const [none] = computeAutomationPostings([debtRule({ id: 'plan', amount: 2000, extraPrincipal: true })], state(), '2026-07');
    expect(none.newBalance).toBe(46_985);
  });
});

describe('computeAutomationPostings — the order catch-ups are answered in', () => {
  // 50 000 at 12 % with a lender's instalment of 2000. A regular instalment of
  // 5000 and a plan paydown of 2000, both stamped April; it is July.
  const NOW = '2026-07';
  const withInstalment = (balance = 50_000) => state({ debts: { 'debt-1': { balance, rate: 12, minPayment: 2000 } } });
  const debtRule = (over: Partial<AutomationRule>) => rule({ targetKind: 'debt', debtId: 'debt-1',
    savingsAccountId: undefined, lastPostedMonth: '2026-04', ...over });
  const start = { main: debtRule({ id: 'main', amount: 5000 }), plan: debtRule({ id: 'plan', amount: 2000, extraPrincipal: true }) };
  type Step = { id: 'main' | 'plan'; choice: 'all' | 'one' } | { pause: 'main' }
    | { planAmount: number } | { minPayment: number };
  // Answer the prompts in turn, as the app does: each posting writes the
  // balance and stamps its rule (with what it left uncovered and moved free of
  // interest). Other steps edit the plan paydown's amount or the debt's instalment.
  const run = (steps: Step[]) => {
    let balance = 50_000;
    let minPayment = 2000;
    const rules: Record<string, AutomationRule> = { ...start };
    for (const step of steps) {
      if ('pause' in step) { rules[step.pause] = { ...rules[step.pause], paused: true }; continue; }
      if ('planAmount' in step) { rules.plan = { ...rules.plan, amount: step.planAmount }; continue; }
      if ('minPayment' in step) { minPayment = step.minPayment; continue; }
      const st = state({ debts: { 'debt-1': { balance, rate: 12, minPayment } } });
      const [p] = computeAutomationPostings([rules[step.id]], st, NOW, step.choice === 'one' ? 1 : undefined, Object.values(rules));
      balance = p.newBalance;
      const { uncoveredMonths: _old, moved: _moved, ...rest } = rules[step.id];
      const keep = (k: 'uncoveredMonths' | 'moved') => {
        const rec = p[k] ?? rules[step.id][k];
        return rec && Object.keys(rec).length ? { [k]: rec } : {};
      };
      rules[step.id] = { ...rest, lastPostedMonth: NOW, ...keep('uncoveredMonths'), ...keep('moved') };
    }
    return balance;
  };

  it('declining the instalment gives the same balance before or after the plan paydown is answered', () => {
    // May and June only the plan paydown pays, free of interest; July is charged once.
    // 50 000 − 2000 − 2000 = 46 000; July: 46 000 + 460 − 7000 = 39 460.
    expect(run([{ id: 'main', choice: 'one' }, { id: 'plan', choice: 'all' }])).toBe(39_460);
    expect(run([{ id: 'plan', choice: 'all' }, { id: 'main', choice: 'one' }])).toBe(39_460);
  });

  it('pausing the instalment gives the same balance before or after the plan paydown is answered', () => {
    expect(run([{ pause: 'main' }, { id: 'plan', choice: 'all' }])).toBe(44_000);
    expect(run([{ id: 'plan', choice: 'all' }, { pause: 'main' }])).toBe(44_000);
  });

  it('confirming both gives what one call gives, in either order (to the krone)', () => {
    const [together] = computeAutomationPostings(Object.values(start), withInstalment(), NOW);
    // May: 50 000 + 500 − 7000; Jun: + 435 − 7000; Jul: + 369.35 − 7000.
    expect(together.newBalance).toBe(30_304);
    for (const order of [['main', 'plan'], ['plan', 'main']] as const) {
      const bal = run(order.map(id => ({ id, choice: 'all' as const })));
      expect(Math.abs(bal - together.newBalance)).toBeLessThanOrEqual(1);
    }
  });

  it('declining the plan paydown gives the same balance in either order', () => {
    const a = run([{ id: 'plan', choice: 'one' }, { id: 'main', choice: 'all' }]);
    const b = run([{ id: 'main', choice: 'all' }, { id: 'plan', choice: 'one' }]);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  });

  it("charges on what the plan paydown moved, not on today's amount", () => {
    const plain = run([{ id: 'plan', choice: 'all' }, { id: 'main', choice: 'one' }]);
    expect(run([{ id: 'plan', choice: 'all' }, { planAmount: 3000 }, { id: 'main', choice: 'one' }])).toBe(plain);
  });

  it("reads the months posted free from the stamp, not from today's instalment", () => {
    const plain = run([{ id: 'plan', choice: 'all' }, { id: 'main', choice: 'one' }]);
    expect(run([{ id: 'plan', choice: 'all' }, { minPayment: 0 }, { id: 'main', choice: 'one' }])).toBe(plain);
  });

  it("charges on what a 'myShare' plan paydown moved, at the share in force then", () => {
    // Half the mortgage is the user's until June; a 1000 share moved 2000 then.
    const NOW_M = '2026-07';
    const s = (mortgage: number, coOwners = [co(50, { until: '2026-06' })]) => state({ mortgage, coOwners });
    const mRule = (over: Partial<AutomationRule>) => rule({ targetKind: 'mortgage', savingsAccountId: undefined,
      lastPostedMonth: '2026-04', ...over });
    const main = mRule({ id: 'main', amount: 10_000 });
    const plan = mRule({ id: 'plan', amount: 1000, extraPrincipal: true, mortgagePaymentScope: 'myShare' });
    const [p] = computeAutomationPostings([plan], s(1_000_000), NOW_M, undefined, [main, plan]);
    // May and June at half: 2000 each; July the user carries all: 1000.
    expect(p.moved).toEqual({ '2026-05': 2000, '2026-06': 2000, '2026-07': 1000 });
    // The co-owner list later loses its end date: the recorded moves still hold.
    const after = { ...plan, lastPostedMonth: NOW_M, moved: p.moved };
    const [a] = computeAutomationPostings([main], s(p.newBalance), NOW_M, undefined, [main, after]);
    const [b] = computeAutomationPostings([main], s(p.newBalance, [co(50)]), NOW_M, undefined, [main, after]);
    const [together] = computeAutomationPostings([main, plan], s(1_000_000), NOW_M);
    expect(Math.abs(a.newBalance - together.newBalance)).toBeLessThanOrEqual(1);
    expect(b.newBalance).toBe(a.newBalance);
  });

  it('records no free move for a broken amount', () => {
    const st = state({ debts: { 'debt-1': { balance: 50_000, rate: 12, minPayment: 2000 } } });
    for (const amount of [NaN, 0]) {
      const [p] = computeAutomationPostings([{ ...start.plan, amount }], st, NOW, undefined, [start.main, start.plan]);
      expect(p.moved ?? {}).toEqual({});
    }
  });

  it('keeps what it moved only while another rule is behind', () => {
    const st = state({ debts: { 'debt-1': { balance: 50_000, rate: 12, minPayment: 2000 } } });
    // The instalment is up to date: nothing to keep, and an old record is dropped.
    const upToDate = { ...start.main, lastPostedMonth: NOW };
    const [p] = computeAutomationPostings([{ ...start.plan, moved: { '2026-03': 2000 } }], st, NOW, undefined, [upToDate]);
    expect(p.moved).toEqual({});
    const [q] = computeAutomationPostings([start.plan], st, NOW, undefined, [start.plan, { ...start.main, lastPostedMonth: '2026-05' }]);
    expect(q.moved).toEqual({ '2026-06': 2000, '2026-07': 2000 });
  });
});

describe('two regular instalments on one loan', () => {
  // 50 000 at 12 %: M1 pays 5000, M2 3000, both stamped April; it is July.
  const NOW = '2026-07';
  const debtRule = (over: Partial<AutomationRule>) => rule({ targetKind: 'debt', debtId: 'debt-1',
    savingsAccountId: undefined, lastPostedMonth: '2026-04', ...over });
  const M1 = debtRule({ id: 'M1', amount: 5000 });
  const M2 = debtRule({ id: 'M2', amount: 3000 });
  const at = (balance: number) => state({ debts: { 'debt-1': { balance, rate: 12 } } });
  // Answer the prompts in turn; each posting stamps its rule with what it recorded.
  const run = (steps: [AutomationRule, 'all' | 'one'][]) => {
    let balance = 50_000;
    const rules: Record<string, AutomationRule> = { M1, M2 };
    for (const [r, choice] of steps) {
      const [p] = computeAutomationPostings([rules[r.id]], at(balance), NOW, choice === 'one' ? 1 : undefined, Object.values(rules));
      balance = p.newBalance;
      rules[r.id] = { ...rules[r.id], lastPostedMonth: NOW, uncoveredMonths: p.uncoveredMonths,
        movedCharged: p.movedCharged, moved: p.moved };
    }
    return { balance, rules };
  };

  it('a declined catch-up then the other one gives the same balance as the other order', () => {
    // May and June only M2 pays; July both. 50 000 + 500 − 3000 = 47 500; + 475 − 3000 = 44 975;
    // July: + 449.75 − 8000 = 37 424.75.
    const first = run([[M1, 'one'], [M2, 'all']]);
    expect(first.balance).toBe(37_425);
    expect(run([[M2, 'all'], [M1, 'one']]).balance).toBe(37_425);
  });

  it('records what a posting moved only while another rule is behind', () => {
    const { rules } = run([[M1, 'one']]);
    // July: 50 000 + 500 − 5000 moved 4500 off the loan; M2 is still behind.
    expect(rules.M1.movedCharged).toEqual({ '2026-07': 4500 });
    const after = run([[M1, 'one'], [M2, 'all']]);
    expect(after.rules.M2.movedCharged).toEqual({});
  });

  it('keeps the moves of an instalment that leaves the loan, and merges them', () => {
    const e = (id: string, lastPostedMonth: string, over: Partial<FixedExpense> = {}): FixedExpense => ({
      id, name: id, amount: 5000, type: 'fixed', destinationKind: 'debt', debtId: 'debt-1', lastPostedMonth, ...over,
    });
    const record = recordDepartedPaydowns(undefined,
      [e('M1', '2026-07', { movedCharged: { '2026-04': 100, '2026-07': 4500 } }), e('M2', '2026-04')], [e('M2', '2026-04')]);
    expect(record).toEqual({ 'debt:debt-1': { lastPostedMonth: '2026-07', movedCharged: { '2026-07': 4500 } } });
    expect(departedPaydownRules(record)[0].movedCharged).toEqual({ '2026-07': 4500 });
    expect(mergePaydownStamps({ lastPostedMonth: '2026-06', movedCharged: { '2026-06': 1 } },
      { lastPostedMonth: '2026-07', movedCharged: { '2026-06': 2, '2026-07': 3 } }))
      .toEqual({ lastPostedMonth: '2026-07', movedCharged: { '2026-06': 3, '2026-07': 3 } });
  });
});

describe('every order of three catch-ups gives the single-call balance', () => {
  // 50 000 at 12 % with a lender's instalment of 2000; it is July. R1 last paid
  // March; R2 was linked in May (March to May unpaid); the plan paydown P last paid February.
  const NOW = '2026-07';
  const debtRule = (over: Partial<AutomationRule>) => rule({ targetKind: 'debt', debtId: 'debt-1', savingsAccountId: undefined, ...over });
  const base: Record<'R1' | 'R2' | 'P', AutomationRule> = {
    R1: debtRule({ id: 'R1', amount: 5000, lastPostedMonth: '2026-03' }),
    R2: debtRule({ id: 'R2', amount: 3000, lastPostedMonth: '2026-05', uncoveredMonths: { '2026-03': 0, '2026-04': 0, '2026-05': 0 } }),
    P: debtRule({ id: 'P', amount: 2000, lastPostedMonth: '2026-02', extraPrincipal: true }),
  };
  const at = (balance: number) => state({ debts: { 'debt-1': { balance, rate: 12, minPayment: 2000 } } });
  const run = (order: (keyof typeof base)[]) => {
    let balance = 50_000;
    const rules: Record<string, AutomationRule> = { ...base };
    for (const id of order) {
      const [p] = computeAutomationPostings([rules[id]], at(balance), NOW, undefined, Object.values(rules));
      balance = p.newBalance;
      rules[id] = { ...rules[id], lastPostedMonth: NOW, uncoveredMonths: p.uncoveredMonths ?? rules[id].uncoveredMonths,
        moved: p.moved, movedCharged: p.movedCharged };
    }
    return balance;
  };

  it('counts an earlier give-back when a later catch-up rebuilds an earlier month', () => {
    const [single] = computeAutomationPostings(Object.values(base), at(50_000), NOW);
    expect(single.newBalance).toBe(15_496);
    const orders: (keyof typeof base)[][] = [
      ['R1', 'R2', 'P'], ['R1', 'P', 'R2'], ['R2', 'R1', 'P'], ['R2', 'P', 'R1'], ['P', 'R1', 'R2'], ['P', 'R2', 'R1'],
    ];
    for (const order of orders) expect(run(order)).toBe(single.newBalance);
  });
});

describe('departed plan paydowns', () => {
  // 50 000 at 12 % with a lender's instalment of 2000.
  const st = (balance = 50_000) => state({ debts: { 'debt-1': { balance, rate: 12, minPayment: 2000 } } });
  const expense = (over: Partial<FixedExpense>): FixedExpense => ({
    id: 'P1', name: 'P1', amount: 2000, type: 'fixed', destinationKind: 'debt', debtId: 'debt-1',
    allocationId: 'row', lastPostedMonth: '2026-06', ...over,
  });
  const plan = { allocations: [{ id: 'row', percent: 10, destinationKind: 'debt' as const, debtId: 'debt-1' }] };
  const asRule = (e: FixedExpense, extraPrincipal = true): AutomationRule => ({
    id: e.id, name: e.name, amount: e.amount, targetKind: 'debt', debtId: e.debtId, startMonth: '2026-08',
    lastPostedMonth: e.lastPostedMonth, uncoveredMonths: e.uncoveredMonths, ...(extraPrincipal ? { extraPrincipal } : {}),
    ...(e.moved ? { moved: e.moved } : {}),
  });
  // P1 paid May and June free of interest.
  const freeMayJune = { moved: { '2026-05': 2000, '2026-06': 2000 } };

  it('records a plan paydown that leaves as extra principal, with what it moved', () => {
    const P2 = expense({ id: 'P2', lastPostedMonth: '2026-04' });
    const P1 = expense({ uncoveredMonths: { '2026-05': 0 }, moved: { '2026-04': 2000, '2026-06': 2000 } });
    expect(recordDepartedPaydowns(undefined, [P1, P2], [P2], plan)).toEqual({
      'debt:debt-1': { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': 0 }, extraPrincipal: true, moved: { '2026-06': 2000 } },
    });
    // Without the plan's rows it is a regular instalment, but what it moved free of interest stays.
    expect(recordDepartedPaydowns(undefined, [P1, P2], [P2])).toEqual({
      'debt:debt-1': { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': 0 }, moved: { '2026-06': 2000 } },
    });
  });

  it("another plan paydown's catch-up stays free of interest after one leaves", () => {
    // P1 paid May and June free of interest; P2 is behind since April.
    const P1 = expense(freeMayJune);
    const P2 = expense({ id: 'P2', lastPostedMonth: '2026-04' });
    const [staying] = computeAutomationPostings([asRule(P2)], st(46_000), '2026-07', undefined, [asRule(P1), asRule(P2)]);
    const departed = departedPaydownRules(recordDepartedPaydowns(undefined, [P1, P2], [P2], plan));
    const [left] = computeAutomationPostings([asRule(P2)], st(46_000), '2026-07', undefined, [...departed, asRule(P2)]);
    expect(staying.newBalance).toBe(40_000);
    expect(left.newBalance).toBe(staying.newBalance);
  });

  it('a regular instalment behind still charges the interest on what a departed plan paydown moved', () => {
    // P1 paid May and June free of interest; the instalment is behind since April.
    const P1 = expense(freeMayJune);
    const main = expense({ id: 'main', amount: 5000, allocationId: undefined, lastPostedMonth: '2026-04' });
    const others = (p1: AutomationRule[]) => [...p1, asRule(main, false)];
    const [staying] = computeAutomationPostings([asRule(main, false)], st(46_000), '2026-07', undefined, others([asRule(P1)]));
    const departed = departedPaydownRules(recordDepartedPaydowns(undefined, [P1, main], [main], plan));
    const [left] = computeAutomationPostings([asRule(main, false)], st(46_000), '2026-07', undefined, others(departed));
    // May: 50 000 + 500 − 7000 = 43 500; Jun: + 435 − 7000 = 36 935; Jul: + 369.35 − 5000.
    expect(staying.newBalance).toBe(Math.round(36_935 * 1.01 - 5000));
    expect(left.newBalance).toBe(staying.newBalance);
  });

  it('merges plan stamps as a plan stamp, and a plan with a regular stamp as a regular one', () => {
    const a = { lastPostedMonth: '2026-06', extraPrincipal: true, moved: { '2026-05': 2000, '2026-06': 2000 } };
    const b = { lastPostedMonth: '2026-05', extraPrincipal: true, moved: { '2026-05': 1000 } };
    expect(mergePaydownStamps(a, b)).toEqual({ lastPostedMonth: '2026-06', extraPrincipal: true, moved: { '2026-05': 3000, '2026-06': 2000 } });
    // The regular stamp charged May; June it never reached, so the move free of interest stays.
    expect(mergePaydownStamps(a, { lastPostedMonth: '2026-05' })).toEqual({ lastPostedMonth: '2026-06', moved: { '2026-06': 2000 } });
    // A month the regular stamp skipped stays free too, and counts as not covered by either.
    expect(mergePaydownStamps(a, { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': 0 } }))
      .toEqual({ lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': 0 }, moved: { '2026-05': 2000 } });
  });

  // 50 000 at 12 % with a lender's instalment of 2000; it is July.
  const NOW = '2026-07';
  const debtExpense = (id: string, amount: number, lastPostedMonth: string, over: Partial<FixedExpense> = {}) =>
    expense({ id, name: id, amount, lastPostedMonth, allocationId: undefined, ...over });
  // R's catch-up, given the other rules on the loan.
  const catchUp = (R: FixedExpense, balance: number, others: AutomationRule[]) =>
    computeAutomationPostings([asRule(R, false)], st(balance), NOW, undefined, [asRule(R, false), ...others])[0].newBalance;

  it("keeps what a paydown moved free of interest when its plan row was removed before it left", () => {
    const R = debtExpense('R', 5000, '2026-04');
    const P = debtExpense('P', 2000, '2026-04', { allocationId: 'row' });
    // P is answered first: May to July free of interest, recorded while R is behind.
    const [p] = computeAutomationPostings([asRule(P)], st(), NOW, undefined, [asRule(R, false), asRule(P)]);
    expect(p.newBalance).toBe(44_000);
    const posted = { ...P, lastPostedMonth: NOW, moved: p.moved };
    // The row is removed (P no longer counts as the plan's), then P is deleted.
    const departed = departedPaydownRules(recordDepartedPaydowns(undefined, [R, posted], [R], {}));
    const [together] = computeAutomationPostings([asRule(R, false), asRule(P)], st(), NOW);
    expect(together.newBalance).toBe(30_304);
    expect(catchUp(R, 44_000, departed)).toBe(30_304);
  });

  it('keeps the free moves when a plan stamp merges with a regular one', () => {
    const R = debtExpense('R', 5000, '2026-03');
    const R3 = debtExpense('R3', 1000, '2026-04');
    const P = debtExpense('P', 2000, '2026-04', { allocationId: 'row' });
    const [p] = computeAutomationPostings([asRule(P)], st(), NOW, undefined, [asRule(R, false), asRule(R3, false), asRule(P)]);
    expect(p.newBalance).toBe(44_000);
    const posted = { ...P, lastPostedMonth: NOW, moved: p.moved };
    const staying = catchUp(R, 44_000, [asRule(R3, false), asRule(posted)]);
    // P leaves, then R3.
    const afterP = recordDepartedPaydowns(undefined, [R, R3, posted], [R, R3], plan);
    const afterR3 = recordDepartedPaydowns(afterP, [R, R3], [R], plan);
    expect(catchUp(R, 44_000, departedPaydownRules(afterR3))).toBe(staying);
    expect(staying).toBe(25_153);
  });
});

describe('applyAmortization', () => {
  it('is a no-op on a zero balance', () => {
    expect(applyAmortization(0, 5, 1000, 3)).toEqual({ balance: 0, infeasible: false, shortMonths: [] });
  });

  it('applies straight subtraction at 0% interest', () => {
    expect(applyAmortization(1000, 0, 300, 2).balance).toBe(400);
  });

  it('reports infeasible when the payment cannot cover the interest', () => {
    expect(applyAmortization(100_000, 12, 500, 3)).toEqual({ balance: 100_000, infeasible: true, shortMonths: [0, 1, 2] });
  });

  it('skips only the months whose interest the payment cannot cover', () => {
    // Month one's interest is already charged; month two's is not, and 500 can't cover it.
    expect(applyAmortization(100_000, 12, 500, 2, [Infinity, 0])).toEqual({ balance: 99_500, infeasible: true, shortMonths: [1] });
  });

  it("charges only the interest another payment hasn't already paid", () => {
    expect(applyAmortization(100_000, 12, 800, 1, [500])).toEqual({ balance: 99_700, infeasible: false, shortMonths: [] });
  });
});

describe('monthlyPaydownPrincipal', () => {
  const state = {
    mortgage: 2_400_000, mortgageRate: 5, debts: { car: { balance: 100_000, rate: 12 } },
    housingMode: 'homeowner' as const,
  };
  const MONTH = '2026-10';

  it('is the payment less the month\'s interest, mortgage and debt together', () => {
    const p = monthlyPaydownPrincipal([
      { amount: 15_000, destinationKind: 'mortgage' },
      { amount: 3_000, destinationKind: 'debt', debtId: 'car' },
    ], state, MONTH);
    expect(p).toBe(Math.round(15_000 - 2_400_000 * 0.05 / 12 + 3_000 - 100_000 * 0.12 / 12));
  });

  it('counts the mortgage at the user\'s debt share, for either payment scope', () => {
    const half = { ...state, coOwners: [co(50)] };
    // 'whole': the loan gets 15 000; half the principal is the user's.
    expect(monthlyPaydownPrincipal([{ amount: 15_000, destinationKind: 'mortgage' }], half, MONTH))
      .toBe(Math.round((15_000 - 10_000) * 0.5));
    // 'myShare': 7 500 is half the instalment, so the loan again gets 15 000.
    expect(monthlyPaydownPrincipal([{ amount: 7_500, destinationKind: 'mortgage', mortgagePaymentScope: 'myShare' }], half, MONTH))
      .toBe(Math.round((15_000 - 10_000) * 0.5));
  });

  it('counts the mortgage at the share in force in the month asked about', () => {
    const left = { ...state, coOwners: [co(50, { until: '2026-09' })] };
    expect(monthlyPaydownPrincipal([{ amount: 15_000, destinationKind: 'mortgage' }], left, MONTH))
      .toBe(15_000 - 10_000);
    expect(monthlyPaydownPrincipal([{ amount: 15_000, destinationKind: 'mortgage' }], left, '2026-09'))
      .toBe(Math.round((15_000 - 10_000) * 0.5));
  });

  it('a second payment to the same loan is all principal', () => {
    const p = monthlyPaydownPrincipal([
      { amount: 15_000, destinationKind: 'mortgage' },
      { amount: 2_000, destinationKind: 'mortgage' },
    ], state, MONTH);
    expect(p).toBe(15_000 - 10_000 + 2_000);
  });

  it('nothing for paused, plain, infeasible, unknown-debt or first-buyer payments', () => {
    expect(monthlyPaydownPrincipal([{ amount: 15_000, destinationKind: 'mortgage', automationPaused: true }], state, MONTH)).toBe(0);
    expect(monthlyPaydownPrincipal([{ amount: 15_000 }], state, MONTH)).toBe(0);
    expect(monthlyPaydownPrincipal([{ amount: 5_000, destinationKind: 'mortgage' }], state, MONTH)).toBe(0);
    expect(monthlyPaydownPrincipal([{ amount: 3_000, destinationKind: 'debt', debtId: 'gone' }], state, MONTH)).toBe(0);
    expect(monthlyPaydownPrincipal([{ amount: 15_000, destinationKind: 'mortgage' }], { ...state, housingMode: 'first_buyer' }, MONTH)).toBe(0);
  });

  it('a payment into a deferred student loan is all principal', () => {
    const deferred = { ...state, debts: { lan: { balance: 300_000, rate: 4, minPayment: 3_000, interestFreeUntil: '2027-08' } } };
    expect(monthlyPaydownPrincipal([{ amount: 1_000, destinationKind: 'debt', debtId: 'lan' }], deferred, MONTH)).toBe(1_000);
  });

  it('a revolving card cleared every month keeps nothing', () => {
    const card = { ...state, debts: { card: { balance: 15_000, rate: 0, revolving: true } } };
    expect(monthlyPaydownPrincipal([{ amount: 15_000, destinationKind: 'debt', debtId: 'card' }], card, MONTH)).toBe(0);
  });

  describe('a plan paydown, as the runner posts it', () => {
    const plan = [{ id: 'row', percent: 10, destinationKind: 'debt' as const, debtId: 'car' }];
    const withInstalment = { ...state, debts: { car: { balance: 100_000, rate: 12, minPayment: 2000 } } };
    const paydown = { amount: 3_000, destinationKind: 'debt' as const, debtId: 'car', allocationId: 'row' };
    // What the runner posts for the month, from the same balances.
    const posted = (s: AutomationState) => 100_000 - computeAutomationPostings([rule({
      id: 'p', amount: 3_000, targetKind: 'debt', debtId: 'car', savingsAccountId: undefined,
      lastPostedMonth: '2026-09', extraPrincipal: true,
    })], s, MONTH)[0].newBalance;

    it('alone, is all principal, as the runner posts it', () => {
      const s = { ...withInstalment, savings: {}, scalars: { bufferAccount: 0, portfolio: 0, bsu: 0, pensionOtp: 0, pensionIps: 0 } };
      expect(monthlyPaydownPrincipal([paydown], withInstalment, MONTH, plan)).toBe(3_000);
      expect(monthlyPaydownPrincipal([paydown], withInstalment, MONTH, plan)).toBe(posted(s));
      // The mortgage counts on its instalment outside the app too.
      const onMortgage = [{ id: 'row', percent: 10, destinationKind: 'mortgage' as const }];
      expect(monthlyPaydownPrincipal([{ amount: 2_000, destinationKind: 'mortgage', allocationId: 'row' }], state, MONTH, onMortgage))
        .toBe(2_000);
    });

    it('with a regular instalment on the loan, the month\'s interest is charged once', () => {
      const regular = { amount: 5_000, destinationKind: 'debt' as const, debtId: 'car' };
      expect(monthlyPaydownPrincipal([regular, paydown], withInstalment, MONTH, plan)).toBe(8_000 - 1_000);
    });

    it('on a debt with no instalment, or not the plan\'s, it still carries the interest', () => {
      expect(monthlyPaydownPrincipal([paydown], state, MONTH, plan)).toBe(3_000 - 1_000);
      expect(monthlyPaydownPrincipal([paydown], withInstalment, MONTH)).toBe(3_000 - 1_000);
    });
  });

  it('never NaN from broken amounts or balances', () => {
    const p = monthlyPaydownPrincipal([
      { amount: NaN, destinationKind: 'mortgage' },
      { amount: 3_000, destinationKind: 'debt', debtId: 'car' },
    ], { ...state, mortgage: NaN, debts: { car: { balance: NaN, rate: 12 } } }, MONTH);
    expect(Number.isFinite(p)).toBe(true);
  });
});

describe('unpaidStampMonths — a stamp that pays nothing', () => {
  // 1 000 000 at 5 %: 'main' last paid May; 'extra' is stamped July without paying.
  const expense = (over: Partial<FixedExpense> = {}): FixedExpense => ({
    id: 'extra', name: 'Extra', amount: 5000, type: 'fixed', destinationKind: 'mortgage', ...over,
  });
  const main = expense({ id: 'main', amount: 10_000, lastPostedMonth: '2026-05' });
  const asRule = (e: FixedExpense): AutomationRule => ({
    id: e.id, name: e.name, amount: e.amount, targetKind: e.destinationKind!, debtId: e.debtId,
    startMonth: '2026-08', lastPostedMonth: e.lastPostedMonth, uncoveredMonths: e.uncoveredMonths,
  });
  // Main catches up June and July, each month charged its interest.
  const r = 0.05 / 12;
  const charged = Math.round((1_000_000 * (1 + r) - 10_000) * (1 + r) - 10_000);
  const mainCatchUp = (stamped: FixedExpense) =>
    computeAutomationPostings([asRule(main)], state(), '2026-07', undefined, [asRule(main), asRule(stamped)])[0].newBalance;

  it("charges interest for months a newly created expense's stamp never paid", () => {
    const created = expense({ lastPostedMonth: '2026-07' });
    const stamped = { ...created, uncoveredMonths: unpaidStampMonths(undefined, created, '2026-07', [main, created]) };
    expect(stamped.uncoveredMonths).toEqual({ '2026-06': 0, '2026-07': 0 });
    expect(mainCatchUp(stamped)).toBe(charged);
  });

  it('charges interest for the months an expense resumed from a pause skipped', () => {
    const before = expense({ lastPostedMonth: '2026-04', automationPaused: true });
    const resumed = { ...before, automationPaused: undefined, lastPostedMonth: '2026-07' };
    const stamped = { ...resumed, uncoveredMonths: unpaidStampMonths(before, resumed, '2026-07', [main, before]) };
    expect(stamped.uncoveredMonths).toEqual({ '2026-06': 0, '2026-07': 0 });
    expect(mainCatchUp(stamped)).toBe(charged);
  });

  it('charges interest for months an expense pointed at the loan never paid, dropping its old record', () => {
    const before = expense({ destinationKind: 'debt', debtId: 'debt-1', lastPostedMonth: '2026-06', uncoveredMonths: { '2026-06': 0 } });
    const moved = { ...before, destinationKind: 'mortgage' as const, debtId: undefined, lastPostedMonth: '2026-07' };
    const stamped = { ...moved, uncoveredMonths: unpaidStampMonths(before, moved, '2026-07', [main, before]) };
    expect(stamped.uncoveredMonths).toEqual({ '2026-06': 0, '2026-07': 0 });
    expect(mainCatchUp(stamped)).toBe(charged);
  });

  it('keeps the old record on resume and adds only the paused months', () => {
    const before = expense({ lastPostedMonth: '2026-06', automationPaused: true, uncoveredMonths: { '2026-06': 3000 } });
    expect(unpaidStampMonths(before, before, '2026-08', [main, before])).toEqual({ '2026-06': 3000, '2026-07': 0, '2026-08': 0 });
  });

  it('records nothing when no other active expense on the loan still owes those months', () => {
    const paused = expense({ id: 'p', lastPostedMonth: '2026-01', automationPaused: true });
    const onDebt = expense({ id: 'd', destinationKind: 'debt', debtId: 'debt-1', lastPostedMonth: '2026-01' });
    const upToDate = { ...main, lastPostedMonth: '2026-07' };
    expect(unpaidStampMonths(undefined, expense(), '2026-07', [upToDate, paused, onDebt])).toBeUndefined();
    expect(unpaidStampMonths(undefined, expense({ destinationKind: undefined }), '2026-07', [main])).toBeUndefined();
  });
});

describe('computeAutomationPostings — catch-up order never moves the loan', () => {
  // 1 000 000 at 5 %, catching up to August.
  const NOW = '2026-08';
  const loanRule = (over: Partial<AutomationRule>) =>
    rule({ targetKind: 'mortgage', savingsAccountId: undefined, ...over });
  // Answer each rule's "catch up all" prompt in `order`, writing its stamp as FinanceContext does.
  const answer = (rules: AutomationRule[], order: string[], s: AutomationState) => {
    for (const id of order) {
      const [p] = computeAutomationPostings([rules.find(r => r.id === id)!], s, NOW, undefined, rules);
      s = { ...s, mortgage: p.newBalance };
      rules = rules.map(r => (r.id === id ? { ...r, lastPostedMonth: NOW, uncoveredMonths: p.uncoveredMonths } : r));
    }
    return s.mortgage;
  };
  const batch = (rules: AutomationRule[], s: AutomationState) => computeAutomationPostings(rules, s, NOW).at(-1)!.newBalance;
  // Each prompt rounds the balance it writes, so orders may differ by a krone of rounding.
  const expectSame = (values: number[]) => {
    for (const v of values) expect(Math.abs(v - values[0])).toBeLessThanOrEqual(1);
  };

  const rules = [
    loanRule({ id: 'main', amount: 10_000, lastPostedMonth: '2026-05' }),
    loanRule({ id: 'extra', amount: 3000, lastPostedMonth: '2026-02' }),
    loanRule({ id: 'top', amount: 7000, lastPostedMonth: '2026-06' }),
  ];

  it('two rules: the same balance whichever prompt is answered first, and as one batch', () => {
    const two = rules.slice(0, 2);
    const ab = answer(two, ['main', 'extra'], state());
    expect(answer(two, ['extra', 'main'], state())).toBe(ab);
    expect(batch(two, state())).toBe(ab);
    // March-May: 'main' paid them earlier and their interest is charged, on a
    // balance without 'extra' in it, so 'extra' pays principal and gets the
    // interest on what it moved before back. June-August: interest once, then both.
    let bal = 1_000_000;
    for (let i = 0; i < 3; i++) bal = bal - (1_000_000 - bal) * 0.05 / 12 - 3000;
    for (let i = 0; i < 3; i++) bal = bal + bal * 0.05 / 12 - 13_000;
    expect(ab).toBe(Math.round(bal));
  });

  it('three rules with different stamps: every order, and one batch, agree', () => {
    const orders = [['main', 'extra', 'top'], ['top', 'extra', 'main'], ['extra', 'main', 'top'], ['top', 'main', 'extra']];
    expectSame([batch(rules, state()), ...orders.map(o => answer(rules, o, state()))]);
  });

  it('with co-owners whose share changes during the catch-up', () => {
    // Half the loan through April, none in May, all of it from June.
    const s = state({ coOwners: [co(50, { id: 'a', since: '2025-01', until: '2026-04' }), co(100, { id: 'b', since: '2026-05', until: '2026-05' })] });
    const withShare = rules.map(r => (r.id === 'main' ? { ...r, mortgagePaymentScope: 'myShare' as const } : r));
    const orders = [['main', 'extra', 'top'], ['top', 'extra', 'main'], ['extra', 'main', 'top']];
    expectSame([batch(withShare, s), ...orders.map(o => answer(withShare, o, s))]);
  });

  it('on a debt', () => {
    const s = state({ debts: { 'debt-1': { balance: 200_000, rate: 12 } } });
    const onDebt = rules.slice(0, 2).map(r => ({ ...r, targetKind: 'debt' as const, debtId: 'debt-1' }));
    const answerDebt = (order: string[]) => {
      let st = s;
      let rs = onDebt;
      for (const id of order) {
        const [p] = computeAutomationPostings([rs.find(r => r.id === id)!], st, NOW, undefined, rs);
        st = { ...st, debts: { 'debt-1': { ...st.debts['debt-1'], balance: p.newBalance } } };
        rs = rs.map(r => (r.id === id ? { ...r, lastPostedMonth: NOW } : r));
      }
      return st.debts['debt-1'].balance;
    };
    expectSame([answerDebt(['main', 'extra']), answerDebt(['extra', 'main']), computeAutomationPostings(onDebt, s, NOW).at(-1)!.newBalance]);
  });

  it('every posting on a loan carries the same final balance', () => {
    const postings = computeAutomationPostings(rules, state(), NOW);
    expect(new Set(postings.map(p => p.newBalance)).size).toBe(1);
  });
});

describe('a paydown expense that stops paying a loan keeps the months it paid', () => {
  // 1 000 000 at 5 %. 'main' last paid May and has a catch-up pending in July;
  // 'P' paid June, so June's interest was charged.
  const r = 0.05 / 12;
  const expense = (over: Partial<FixedExpense>): FixedExpense => ({
    id: 'P', name: 'P', amount: 5000, type: 'fixed', destinationKind: 'mortgage', lastPostedMonth: '2026-06', ...over,
  });
  const main = expense({ id: 'main', amount: 10_000, lastPostedMonth: '2026-05' });
  const P = expense({});
  const asRule = (e: FixedExpense): AutomationRule => ({
    id: e.id, name: e.name, amount: e.amount, targetKind: e.destinationKind!, debtId: e.debtId,
    startMonth: '2026-08', lastPostedMonth: e.lastPostedMonth, uncoveredMonths: e.uncoveredMonths,
    ...(e.automationPaused ? { paused: true } : {}),
  });
  const mainCatchUp = (others: AutomationRule[]) =>
    computeAutomationPostings([asRule(main)], state(), '2026-07', undefined, [asRule(main), ...others])[0].newBalance;
  // June: already charged, so all principal. July: charged here.
  const june = 1_000_000 - 10_000;
  const once = Math.round(june + june * r - 10_000);
  // What the catch-up comes to when June's interest is charged a second time.
  const twice = Math.round((1_000_000 * (1 + r) - 10_000) * (1 + r) - 10_000);
  const leave = (next: FixedExpense[]) => departedPaydownRules(recordDepartedPaydowns(undefined, [main, P], next));

  it('charges June once while P is still paying', () => {
    expect(mainCatchUp([asRule(P)])).toBe(once);
    expect(mainCatchUp([])).toBe(twice);
  });

  it('paused: its stamp still counts, and it never posts', () => {
    const paused = asRule({ ...P, automationPaused: true });
    expect(mainCatchUp([paused])).toBe(once);
    expect(computeAutomationPostings([paused], state(), '2026-07')).toEqual([]);
  });

  it('moved to another loan', () => {
    expect(mainCatchUp(leave([main, { ...P, destinationKind: 'debt', debtId: 'debt-1', lastPostedMonth: '2026-07' }]))).toBe(once);
  });

  it('destination cleared', () => {
    expect(mainCatchUp(leave([main, { ...P, destinationKind: undefined, lastPostedMonth: undefined }]))).toBe(once);
  });

  it('deleted', () => {
    expect(mainCatchUp(leave([main]))).toBe(once);
  });

  it('keeps the months the departed expense did not cover', () => {
    // P declined a catch-up over May-June: it paid June only, so May is still main's to charge.
    const declined = expense({ uncoveredMonths: { '2026-05': 0 } });
    const mainApril = expense({ id: 'main', amount: 10_000, lastPostedMonth: '2026-04' });
    const record = recordDepartedPaydowns(undefined, [mainApril, declined], [mainApril]);
    expect(record).toEqual({ mortgage: { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': 0 } } });
    const [p] = computeAutomationPostings([asRule(mainApril)], state(), '2026-07', undefined, departedPaydownRules(record));
    let bal = 1_000_000;
    bal = bal + bal * r - 10_000;               // May: charged here
    bal = bal - (1_000_000 - bal) * r - 10_000; // June: charged by P, before May's net payment
    bal = bal + bal * r - 10_000;               // July
    expect(p.newBalance).toBe(Math.round(bal));
  });

  it('records nothing when no other active expense on the loan is behind it', () => {
    const upToDate = { ...main, lastPostedMonth: '2026-07' };
    const pausedBehind = { ...main, automationPaused: true };
    expect(recordDepartedPaydowns(undefined, [upToDate, P], [upToDate])).toBeUndefined();
    expect(recordDepartedPaydowns(undefined, [pausedBehind, P], [pausedBehind])).toBeUndefined();
    // Staying on the loan (an edit or a pause) is not leaving it.
    expect(recordDepartedPaydowns(undefined, [main, P], [main, { ...P, amount: 6000, automationPaused: true }])).toBeUndefined();
    const record = { mortgage: { lastPostedMonth: '2026-03' } };
    expect(recordDepartedPaydowns(record, [main, P], [main, P])).toBe(record);
  });

  it('keys a debt by its id', () => {
    const onDebt = (e: FixedExpense) => ({ ...e, destinationKind: 'debt' as const, debtId: 'debt-1' });
    const record = recordDepartedPaydowns(undefined, [onDebt(main), onDebt(P)], [onDebt(main)]);
    expect(record).toEqual({ 'debt:debt-1': { lastPostedMonth: '2026-06' } });
    expect(departedPaydownRules(record)).toMatchObject([{ targetKind: 'debt', debtId: 'debt-1', lastPostedMonth: '2026-06', paused: true }]);
  });

  it('merges two departures: a month either charged stays charged, otherwise what each paid adds up', () => {
    expect(mergePaydownStamps(
      { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-04': 0, '2026-05': 1000, '2026-06': 2000 } },
      { lastPostedMonth: '2026-08', uncoveredMonths: { '2026-05': 500, '2026-06': 0, '2026-07': 0, '2026-03': 0 } },
    )).toEqual({ lastPostedMonth: '2026-08', uncoveredMonths: { '2026-05': 1500, '2026-06': 2000, '2026-07': 0 } });
    expect(mergePaydownStamps(undefined, { lastPostedMonth: '2026-06' })).toEqual({ lastPostedMonth: '2026-06' });
    expect(mergePaydownStamps({ lastPostedMonth: '2026-06' }, { lastPostedMonth: '2026-04', uncoveredMonths: { '2026-04': 0 } }))
      .toEqual({ lastPostedMonth: '2026-06' });
  });

  it("a paused 'myShare' expense still counts the co-owners' months", () => {
    // The co-owner carried the whole loan through September: those months the
    // co-owners paid, whether the share payment is paused or not.
    const s = state({ coOwners: [co(100, { id: 'x', until: '2026-09' })] });
    const B = rule({ id: 'B', targetKind: 'mortgage', savingsAccountId: undefined, amount: 6000, lastPostedMonth: '2026-07' });
    const A = rule({ id: 'A', targetKind: 'mortgage', savingsAccountId: undefined, amount: 9000, mortgagePaymentScope: 'myShare', lastPostedMonth: '2026-07' });
    const [withPaused] = computeAutomationPostings([B], s, '2026-09', undefined, [{ ...A, paused: true }]);
    const [withActive] = computeAutomationPostings([B], s, '2026-09', undefined, [A]);
    expect(withActive.newBalance).toBe(1_000_000 - 12_000);
    expect(withPaused.newBalance).toBe(withActive.newBalance);
  });

  it("pausing a 'myShare' expense before or after another catch-up gives the same balance", () => {
    // 50 000 at 12 %; the co-owner carries the whole loan until May. R1 pays the
    // user's share, R2 the whole instalment; both stamped April; it is July.
    const s = state({ mortgage: 50_000, mortgageRate: 12, coOwners: [co(100, { id: 'x', until: '2026-05' })] });
    const mRule = (over: Partial<AutomationRule>) => rule({ targetKind: 'mortgage', savingsAccountId: undefined, lastPostedMonth: '2026-04', ...over });
    const R1 = mRule({ id: 'R1', amount: 1000, mortgagePaymentScope: 'myShare' });
    const R2 = mRule({ id: 'R2', amount: 5000 });
    // Paused first, then R2's catch-up.
    const [pausedFirst] = computeAutomationPostings([R2], s, '2026-07', undefined, [{ ...R1, paused: true }, R2]);
    // R2's catch-up first (R1 still active), then the pause: nothing more posts.
    const [confirmedFirst] = computeAutomationPostings([R2], s, '2026-07', undefined, [R1, R2]);
    // May: the co-owners paid its interest; June and July are charged.
    expect(confirmedFirst.newBalance).toBe(Math.round(((50_000 - 5000) * 1.01 - 5000) * 1.01 - 5000));
    expect(pausedFirst.newBalance).toBe(confirmedFirst.newBalance);
  });
});

describe('paydownStampOnSave — the stamp the edit dialog saves', () => {
  const expense = (over: Partial<FixedExpense> = {}): FixedExpense => ({
    id: 'e', name: 'E', amount: 5000, type: 'fixed', destinationKind: 'mortgage', lastPostedMonth: '2026-05', ...over,
  });
  const main = expense({ id: 'main', lastPostedMonth: '2026-05' });
  const NOW = '2026-07';

  it('keeps the stamp and its record when the destination is unchanged, paused or not', () => {
    const e = expense({ uncoveredMonths: { '2026-04': 0 } });
    expect(paydownStampOnSave(e, e, NOW, [main, e])).toEqual({ lastPostedMonth: '2026-05', uncoveredMonths: { '2026-04': 0 } });
    expect(paydownStampOnSave(e, { ...e, automationPaused: true }, NOW, [main, e]))
      .toEqual({ lastPostedMonth: '2026-05', uncoveredMonths: { '2026-04': 0 } });
  });

  it('stamps a new paydown now, recording the months it never paid', () => {
    expect(paydownStampOnSave(undefined, { destinationKind: 'mortgage' }, NOW, [main]))
      .toEqual({ lastPostedMonth: NOW, uncoveredMonths: { '2026-06': 0, '2026-07': 0 } });
  });

  it('restamps on a resume, keeping the old record', () => {
    const paused = expense({ lastPostedMonth: '2026-06', automationPaused: true, uncoveredMonths: { '2026-06': 3000 } });
    expect(paydownStampOnSave(paused, { destinationKind: 'mortgage' }, '2026-08', [main, paused]))
      .toEqual({ lastPostedMonth: '2026-08', uncoveredMonths: { '2026-06': 3000, '2026-07': 0, '2026-08': 0 } });
  });

  it('restamps on a move to another loan, dropping the old record', () => {
    const onDebt = expense({ destinationKind: 'debt', debtId: 'debt-1', uncoveredMonths: { '2026-04': 0 } });
    expect(paydownStampOnSave(onDebt, { destinationKind: 'mortgage' }, NOW, [main, onDebt]))
      .toEqual({ lastPostedMonth: NOW, uncoveredMonths: { '2026-06': 0, '2026-07': 0 } });
    // Another debt is another loan.
    expect(paydownStampOnSave(onDebt, { destinationKind: 'debt', debtId: 'debt-2' }, NOW, [main, onDebt]))
      .toEqual({ lastPostedMonth: NOW, uncoveredMonths: undefined });
  });

  it('keeps what a plan paydown moved free of interest only while it stays on the loan', () => {
    const moved = { '2026-05': 2000 };
    const paused = expense({ automationPaused: true, moved, movedCharged: moved });
    expect(paydownStampOnSave(paused, { destinationKind: 'mortgage' }, NOW, [main, paused]).moved).toEqual(moved);
    expect(paydownStampOnSave(paused, { destinationKind: 'mortgage' }, NOW, [main, paused]).movedCharged).toEqual(moved);
    expect(paydownStampOnSave(paused, {}, NOW, [main, paused]).movedCharged).toBeUndefined();
    expect(paydownStampOnSave(paused, { destinationKind: 'debt', debtId: 'debt-1' }, NOW, [main, paused]).moved).toBeUndefined();
    expect(paydownStampOnSave(paused, {}, NOW, [main, paused]).moved).toBeUndefined();
  });

  it('clears both when the destination is removed', () => {
    expect(paydownStampOnSave(expense({ uncoveredMonths: { '2026-04': 0 } }), {}, NOW, [main]))
      .toEqual({ lastPostedMonth: undefined, uncoveredMonths: undefined });
  });
});

describe('pruneDepartedPaydowns — dropping stamps nothing can charge again', () => {
  const expense = (over: Partial<FixedExpense>): FixedExpense => ({
    id: 'main', name: 'Main', amount: 10_000, type: 'fixed', destinationKind: 'mortgage', lastPostedMonth: '2026-05', ...over,
  });
  const record = {
    mortgage: { lastPostedMonth: '2026-06' },
    'debt:debt-1': { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': 0 } },
  };
  const onDebt = expense({ id: 'car', destinationKind: 'debt', debtId: 'debt-1' });

  it('keeps a stamp while an active expense on the loan is stamped before it', () => {
    expect(pruneDepartedPaydowns(record, [expense({}), onDebt], ['debt-1'])).toBe(record);
  });

  it('drops a stamp once every active expense on the loan has caught up past it', () => {
    expect(pruneDepartedPaydowns(record, [expense({ lastPostedMonth: '2026-06' }), onDebt], ['debt-1']))
      .toEqual({ 'debt:debt-1': record['debt:debt-1'] });
    // A paused expense restamps when it resumes, so it never catches up over those months.
    expect(pruneDepartedPaydowns(record, [expense({ automationPaused: true }), onDebt], ['debt-1']))
      .toEqual({ 'debt:debt-1': record['debt:debt-1'] });
  });

  it("drops a debt's stamp once the debt is gone", () => {
    expect(pruneDepartedPaydowns(record, [expense({}), onDebt], [])).toEqual({ mortgage: record.mortgage });
  });

  it('is undefined once nothing is left, and leaves no record alone', () => {
    expect(pruneDepartedPaydowns(record, [], ['debt-1'])).toBeUndefined();
    expect(pruneDepartedPaydowns(undefined, [expense({})], [])).toBeUndefined();
  });
});
