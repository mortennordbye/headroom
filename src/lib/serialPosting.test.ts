import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { Debt, FixedExpense } from '../context/FinanceContext';
import { buildAutomationState, postToDebts, stampFixedExpenses } from './automationPlan';
import { computeAutomationPostings, followedAmount, monthlyPaydownPrincipal, type AutomationRule } from './automation';
import { currentMortgage } from './existingMortgage';
import { addMonthsKey } from './date';
import { keepSerialPrincipal, serialPrincipal, withLinkedPayments } from './debt';
import { calcAmortizationSchedule } from './calculations';

type Home = { rente: number; nedbetalingstid: number; loanType?: 'serial'; termingebyr?: number; rateHistory?: { ratePct: number; until: string }[] };
/** A serial mortgage as of `month`: 120 000 kr, 12 % (1 % a month), 12 months left, 50 kr fee. */
const HOME: Home = { rente: 12, nedbetalingstid: 1, loanType: 'serial', termingebyr: 50 };
const stateOf = (o: { houseDebt?: number; home?: Home; asOf?: string; debts?: Debt[]; coOwners?: { id: string; name: string; ownershipPct: number }[] } = {}, now = '2026-12') => {
  const assets = { savingsAccounts: [], houseDebt: o.houseDebt ?? 120_000, coOwners: o.coOwners } as never;
  const homeowner = { ...(o.home ?? HOME), nedbetalingstidAsOf: '2026-09', currentMortgageBalanceAsOf: o.asOf ?? '2026-09' };
  const mortgage = currentMortgage('homeowner', assets, homeowner, null, now);
  return { mortgage, state: buildAutomationState({ assets, pension: {} as never, debts: o.debts ?? [], housingMode: 'homeowner', mortgage }) };
};
const rule = (over: Partial<AutomationRule> = {}): AutomationRule =>
  ({ id: 'm', name: 'Loan', amount: 11_250, targetKind: 'mortgage', startMonth: '2026-01', lastPostedMonth: '2026-09', followsLoan: true, ...over });

describe('an expense that follows a serial mortgage', () => {
  it('moves the fixed principal and gives the amount of the month, fee included', () => {
    // October: 10 000 principal + 1 % of 120 000 + 50 = 11 250.
    const [p] = computeAutomationPostings([rule()], stateOf().state, '2026-10');
    expect(p).toMatchObject({ newBalance: 110_000, expenseAmount: 11_250, infeasible: false });
    // November: the balance and the term have moved on. 10 000 + 1 100 + 50.
    const nov = stateOf({ houseDebt: 110_000, asOf: '2026-10' }).state;
    expect(computeAutomationPostings([rule({ lastPostedMonth: '2026-10' })], nov, '2026-11')[0])
      .toMatchObject({ newBalance: 100_000, expenseAmount: 11_150 });
  });

  it('catches up with each month at its own payment', () => {
    // October to December: 30 000 principal; December = 10 000 + 1 % of 100 000 + 50.
    expect(computeAutomationPostings([rule()], stateOf().state, '2026-12')[0]).toMatchObject({ monthsDue: 3, newBalance: 90_000, expenseAmount: 11_050 });
    // The past rate counts in its months: December at 12 %, the principal is the same.
    const home = { ...HOME, rente: 24, rateHistory: [{ ratePct: 12, until: '2026-11' }] };
    expect(computeAutomationPostings([rule()], stateOf({ home }).state, '2026-12')[0]).toMatchObject({ newBalance: 90_000, expenseAmount: 12_050 });
  });

  it('pays the last term out and is 0 kr when nothing is owed', () => {
    expect(computeAutomationPostings([rule()], stateOf({ houseDebt: 10_000, home: { ...HOME, nedbetalingstid: 1 / 12 } }).state, '2026-10')[0])
      .toMatchObject({ newBalance: 0, expenseAmount: 10_150 });
    expect(computeAutomationPostings([rule()], stateOf({ houseDebt: 0 }).state, '2026-10')[0]).toMatchObject({ newBalance: 0, expenseAmount: 0 });
  });

  it('counts the user\'s share, and an extra paydown comes on top', () => {
    const shared = stateOf({ coOwners: [{ id: 'c', name: 'C', ownershipPct: 50 }] }).state;
    expect(computeAutomationPostings([rule({ mortgagePaymentScope: 'myShare' })], shared, '2026-10')[0]).toMatchObject({ newBalance: 110_000, expenseAmount: 5_625 });
    for (const amount of [2_000, 20_000]) {
      const extra = rule({ id: 'x', amount, followsLoan: undefined, extraPrincipal: true });
      const posted = computeAutomationPostings([rule(), extra], stateOf().state, '2026-10');
      expect(posted.every(p => p.newBalance === 110_000 - amount)).toBe(true);
      expect(posted.find(p => p.rule.id === 'm')!.expenseAmount).toBe(11_250);
      expect(posted.find(p => p.rule.id === 'x')).not.toHaveProperty('expenseAmount');
    }
  });

  it('leaves an annuity loan and a fixed amount as they are', () => {
    const annuity = stateOf({ home: { ...HOME, loanType: undefined } }).state;
    const [a] = computeAutomationPostings([rule()], annuity, '2026-10');
    expect(a.newBalance).toBe(120_000 + 1_200 - 11_250);
    expect(a).not.toHaveProperty('expenseAmount');
    const [f] = computeAutomationPostings([rule({ followsLoan: undefined })], stateOf().state, '2026-10');
    expect(f.newBalance).toBe(120_000 + 1_200 - 11_250);
    expect(f).not.toHaveProperty('expenseAmount');
  });

  it('writes the amount of the month on the expense, and counts its principal as saving', () => {
    const e = { id: 'm', name: 'Loan', amount: 11_250, destinationKind: 'mortgage', followsLoan: true, lastPostedMonth: '2026-10' } as FixedExpense;
    const { state } = stateOf({ houseDebt: 110_000, asOf: '2026-10' });
    const posted = computeAutomationPostings([rule({ lastPostedMonth: '2026-10' })], state, '2026-11');
    expect(stampFixedExpenses([e], new Set(['m']), '2026-11', posted)[0]).toMatchObject({ amount: 11_150, lastPostedMonth: '2026-11' });
    expect(monthlyPaydownPrincipal([e], state, '2026-11')).toBe(10_000);
  });

  it('starts at the next payment', () => {
    const { mortgage } = stateOf();
    expect(followedAmount({ destinationKind: 'mortgage' }, mortgage, [], 1)).toBe(11_250);
    expect(followedAmount({ destinationKind: 'mortgage', mortgagePaymentScope: 'myShare' }, mortgage, [], 0.4)).toBe(4_500);
    expect(followedAmount({ destinationKind: 'mortgage' }, stateOf({ home: { ...HOME, loanType: undefined } }).mortgage, [], 1)).toBeUndefined();
    expect(followedAmount({}, mortgage, [], 1)).toBeUndefined();
  });
});

describe('an expense that follows a serial debt', () => {
  // 12 000 kr at 12 %: 1 000 principal + 120 interest now.
  const debt = (over: Partial<Debt> = {}): Debt =>
    ({ id: 'd', name: 'Car', type: 'consumer', balance: 12_000, rate: 12, minPayment: 1_120, loanType: 'serial', ...over });
  const debtRule = (over: Partial<AutomationRule> = {}) => rule({ id: 'e', targetKind: 'debt', debtId: 'd', amount: 1_120, ...over });

  it('keeps the principal month after month, one at a time or as a catch-up', () => {
    let debts = [debt()];
    for (const [m, balance, amount, next] of [['2026-10', 11_000, 1_120, 1_110], ['2026-11', 10_000, 1_110, 1_100], ['2026-12', 9_000, 1_100, 1_090]] as const) {
      const posted = computeAutomationPostings([debtRule({ lastPostedMonth: addMonthsKey(m, -1) })], stateOf({ debts }).state, m);
      expect(posted[0]).toMatchObject({ newBalance: balance, expenseAmount: amount });
      debts = postToDebts(debts, posted);
      expect(debts[0]).toMatchObject({ balance, minPayment: next });
    }
    const all = computeAutomationPostings([debtRule()], stateOf({ debts: [debt()] }).state, '2026-12');
    expect(postToDebts([debt()], all)).toEqual(debts);
  });

  it('keeps the payment of the debt right when the expense has a fixed amount', () => {
    // 2 120 pays 2 000 off; the loan's own principal is still 1 000.
    const posted = computeAutomationPostings([debtRule({ amount: 2_120, followsLoan: undefined })], stateOf({ debts: [debt()] }).state, '2026-10');
    expect(postToDebts([debt()], posted)[0]).toMatchObject({ balance: 10_000, minPayment: 1_100 });
    // An annuity debt keeps its payment.
    const a = debt({ loanType: undefined });
    const pa = computeAutomationPostings([debtRule()], stateOf({ debts: [a] }).state, '2026-10');
    expect(postToDebts([a], pa)[0]).toMatchObject({ balance: 11_000, minPayment: 1_120 });
  });

  it('pays the whole payment off in an interest-free month', () => {
    const d = debt({ minPayment: 1_000, interestFreeUntil: '2026-11' });
    const posted = computeAutomationPostings([debtRule({ amount: 1_000 })], stateOf({ debts: [d] }).state, '2026-11');
    // October 1 000 + 0, November 1 000 + 1 % of 11 000.
    expect(posted[0]).toMatchObject({ newBalance: 10_000, expenseAmount: 1_110 });
    expect(postToDebts([d], posted)[0].minPayment).toBe(1_100);
  });

  it('does not stand in for the payment, which the debt has itself', () => {
    const e = { id: 'e', name: 'Car', amount: 1_300, destinationKind: 'debt', debtId: 'd', followsLoan: true } as FixedExpense;
    expect(withLinkedPayments([debt()], [e])[0].minPayment).toBe(1_120);
    expect(withLinkedPayments([debt({ loanType: undefined })], [e])[0].minPayment).toBe(1_300);
  });

  it('keeps the principal when only the balance or the rate is changed', () => {
    const d = debt();
    expect(serialPrincipal(d, '2026-10')).toBeCloseTo(1_000, 6);
    expect(keepSerialPrincipal(d, { ...d, balance: 6_000 }, '2026-10').minPayment).toBe(1_060);
    expect(keepSerialPrincipal(d, { ...d, rate: 24 }, '2026-10').minPayment).toBe(1_240);
    expect(keepSerialPrincipal(d, { ...d, rate: 24, minPayment: 900 }, '2026-10').minPayment).toBe(900);
    expect(keepSerialPrincipal(d, { ...d, name: 'x' }, '2026-10').minPayment).toBe(1_120);
    const annuity = debt({ loanType: undefined });
    expect(keepSerialPrincipal(annuity, { ...annuity, balance: 6_000 }, '2026-10').minPayment).toBe(1_120);
  });
});

describe('following a serial loan (property)', () => {
  it('monthly postings and one catch-up give the schedule\'s balance, for the mortgage and a debt', () => {
    fc.assert(fc.property(
      fc.integer({ min: 10_000, max: 10_000_000 }), fc.integer({ min: 0, max: 2_000 }), fc.integer({ min: 13, max: 360 }), fc.boolean(),
      (balance, r, term, isDebt) => {
        const rate = r / 100;
        const home = { rente: rate, nedbetalingstid: term / 12, loanType: 'serial' as const, termingebyr: 0 };
        const d: Debt = { id: 'd', name: 'D', type: 'other', balance, rate, minPayment: balance / term + balance * rate / 1200, loanType: 'serial' };
        const ru = isDebt ? rule({ targetKind: 'debt', debtId: 'd' }) : rule();
        let [bal, debts] = [balance, [d]];
        for (let k = 1; k <= 12; k++) {
          const m = addMonthsKey('2026-09', k);
          const { state } = stateOf({ houseDebt: bal, home, asOf: addMonthsKey(m, -1), debts }, m);
          const posted = computeAutomationPostings([{ ...ru, lastPostedMonth: addMonthsKey(m, -1) }], state, m);
          bal = posted[0].newBalance;
          debts = postToDebts(debts, posted);
        }
        const expected = calcAmortizationSchedule(balance, rate, term / 12, 0, 'serial')[0].balance;
        expect(Math.abs(bal - expected)).toBeLessThan(13); // whole kroner each month
        const once = computeAutomationPostings([ru], stateOf({ houseDebt: balance, home, debts: [d] }, '2027-09').state, '2027-09')[0];
        expect(Math.abs(once.newBalance - expected)).toBeLessThan(1);
      }), { seed: 20_261_231, numRuns: 150 });
  }, 30_000);
});
