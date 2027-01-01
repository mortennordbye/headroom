import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { Debt, FixedExpense } from '../context/FinanceContext';
import { buildAutomationState, postToDebts, postToHomeowner, stampFixedExpenses } from './automationPlan';
import { computeAutomationPostings, followedAmount, followersAfterLoanChange, monthlyPaydownPrincipal, type AutomationRule } from './automation';
import { currentMortgage } from './existingMortgage';
import { addMonthsKey } from './date';
import { keepSerialPrincipal, serialPrincipal, withLinkedPayments } from './debt';
import { calcAmortizationSchedule, calcLoanPayment } from './calculations';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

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
  it('monthly postings and one catch-up give the schedule\'s balance, for the mortgage and a debt', async () => {
    await fc.assert(fc.property(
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

describe('an extra payment on a serial mortgage', () => {
  // 120 000 kr over 12 months: 10 000 principal a month. 2 500 extra a month
  // gives 12 500, so it is paid off after 9.6 payments: 10 months, not 12.
  const extra = rule({ id: 'x', amount: 2_500, followsLoan: undefined, extraPrincipal: true });
  const step = (s: { bal: number; home: Home; stamp: string }, rules: AutomationRule[], months: number) => {
    const now = addMonthsKey(s.stamp, months);
    const posted = computeAutomationPostings(rules.map(r => ({ ...r, lastPostedMonth: s.stamp })),
      stateOf({ houseDebt: s.bal, home: s.home, asOf: s.stamp }, now).state, now);
    const home = postToHomeowner(s.home as never, posted, now) as Home;
    return { bal: posted[0].newBalance, home, stamp: now, amount: posted.find(p => p.rule.followsLoan)?.expenseAmount };
  };
  const start = { bal: 120_000, home: HOME, stamp: '2026-09' };

  it('keeps the monthly principal and shortens the term, as the repayment plan does', () => {
    let s: ReturnType<typeof step> | typeof start = start;
    const balances: number[] = [];
    while (s.bal > 0) { s = step(s, [rule(), extra], 1); balances.push(s.bal); }
    expect(balances).toEqual([107_500, 95_000, 82_500, 70_000, 57_500, 45_000, 32_500, 20_000, 7_500, 0]);
    expect(calcAmortizationSchedule(120_000, 12, 1, 2_500, 'serial')[0]).toMatchObject({ principalPaid: 120_000 });
    // October: 10 000 + 1 200 + 50; November: 10 000 + 1 075 + 50.
    const oct = step(start, [rule(), extra], 1);
    expect(oct.amount).toBe(11_250);
    expect(step(oct, [rule(), extra], 1).amount).toBe(11_125);
    // Nine payments of 12 500 leave 7 500, so without more extra it is 10.75 months from October.
    expect(oct.home.nedbetalingstid * 12).toBeCloseTo(11.75, 9);
  });

  it('gives the same in one catch-up as month by month', () => {
    let s = step(start, [rule(), extra], 1);
    for (let i = 0; i < 3; i++) s = step(s, [rule(), extra], 1);
    const once = step(start, [rule(), extra], 4);
    expect(once.bal).toBe(s.bal);
    expect(once.amount).toBe(s.amount);
    expect(once.home.nedbetalingstid).toBeCloseTo(s.home.nedbetalingstid, 9);
  });

  it('leaves the term without an extra payment, and on an annuity', () => {
    expect(step(start, [rule()], 3).home.nedbetalingstid).toBe(1);
    const annuity = { ...HOME, loanType: undefined };
    expect(step({ ...start, home: annuity }, [rule({ followsLoan: undefined }), extra], 1).home.nedbetalingstid).toBe(1);
  });

  it('the payment, the interest and the months left use the part month too', () => {
    const h = { ...HOME, nedbetalingstid: 10.75 / 12, nedbetalingstidAsOf: '2026-10', currentMortgageBalanceAsOf: '2026-10' };
    const m = currentMortgage('homeowner', { houseDebt: 107_500 }, h, null, '2026-10');
    expect(m.remainingMonths).toBe(11);
    expect(calcLoanPayment(107_500, 12, m.paymentTermMonths / 12, 'serial')).toBeCloseTo(11_075, 6);
    expect(sum(calcAmortizationSchedule(107_500, 12, m.paymentTermMonths / 12, 0, 'serial').map(y => y.principalPaid))).toBeCloseTo(107_500, 6);
    // November and December: 1 % of 107 500 and of 97 500.
    expect(m.yearInterest! - currentMortgage('homeowner', { houseDebt: 107_500 }, h, null, '2026-10', undefined, '2026-10').yearInterest!).toBeCloseTo(2_050, 6);
  });
});

describe('an expense that followed a loan that changed', () => {
  // 3 000 000 kr at 5 % over 25 years: 17 537.70 a month as an annuity, 50 kr fee.
  const m = (loanType?: 'serial') => currentMortgage('homeowner', { houseDebt: 3_000_000 },
    { rente: 5, nedbetalingstid: 25, termingebyr: 50, loanType, nedbetalingstidAsOf: '2026-12', currentMortgageBalanceAsOf: '2026-12' }, null, '2026-12');
  const e = (over: Partial<FixedExpense> = {}): FixedExpense => ({ id: 'e', name: 'Loan', amount: 22_600, destinationKind: 'mortgage', followsLoan: true, ...over });
  const opts = { share: 0.5, fee: 50 };

  it('stops, at the new monthly payment, when the mortgage becomes an annuity', () => {
    const other: FixedExpense = { id: 'o', name: 'Rent', amount: 100 };
    const next = followersAfterLoanChange([e(), other], m(), [], opts);
    expect(next).toEqual([{ id: 'e', name: 'Loan', amount: 17_588, destinationKind: 'mortgage' }, other]);
    expect(next[1]).toBe(other);
    // The user's share of a joint payment: half of 17 587.70.
    expect(followersAfterLoanChange([e({ mortgagePaymentScope: 'myShare' })], m(), [], opts)[0]).toEqual({
      id: 'e', name: 'Loan', amount: 8_794, destinationKind: 'mortgage', mortgagePaymentScope: 'myShare',
    });
  });

  it('keeps following a serial loan; a new one after a move sets its next payment', () => {
    const list = [e({ amount: 21_000 })];
    expect(followersAfterLoanChange(list, m('serial'), [], opts)).toBe(list);
    // 10 000 principal + 12 500 interest + 50.
    expect(followersAfterLoanChange(list, m('serial'), [], { ...opts, replaced: true })[0]).toMatchObject({ amount: 22_550, followsLoan: true });
    const fixed = [e({ followsLoan: undefined })];
    expect(followersAfterLoanChange(fixed, m(), [], opts)).toBe(fixed);
  });

  it('keeps the amount when nothing is left to pay', () => {
    const paid = currentMortgage('homeowner', { houseDebt: 0 }, { rente: 5, nedbetalingstid: 25 }, null, '2026-12');
    expect(followersAfterLoanChange([e()], paid, [], opts)[0]).toEqual({ id: 'e', name: 'Loan', amount: 22_600, destinationKind: 'mortgage' });
  });

  it('does the same for a debt, at its own monthly payment, and leaves other loans alone', () => {
    const debt = { id: 'd', name: 'Car', type: 'consumer', balance: 100_000, rate: 6, minPayment: 2_000 } as Debt;
    const list = [e(), e({ id: 'c', amount: 2_400, destinationKind: 'debt', debtId: 'd' })];
    const next = followersAfterLoanChange(list, m(), [debt], opts, 'd');
    expect(next[0]).toBe(list[0]);
    expect(next[1]).toEqual({ id: 'c', name: 'Loan', amount: 2_000, destinationKind: 'debt', debtId: 'd' });
    expect(followersAfterLoanChange(list, m(), [{ ...debt, loanType: 'serial' }], opts, 'd')).toBe(list);
  });
});
