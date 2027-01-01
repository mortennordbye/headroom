import { describe, it, expect } from 'vitest';
import { EMPTY_HOLDINGS } from './holdings/model';
import * as fc from 'fast-check';
import type { Assets, Debt, FixedExpense } from '../context/FinanceContext';
import {
  buildAutomationRules, buildAutomationState, answerCatchup, catchupsToAsk, planMonthlyRun, type CatchupAnswers, postToAssets, postToDebts, stampFixedExpenses,
} from './automationPlan';
import type { SavingsAllocation } from './savingsAllocation';
import { addMonthsKey, monthsBetween } from './date';
import { DEFAULT_PENSION } from './appDefaults';

// Several catch-up questions on one loan post in one calculation, when the last
// one is answered. Each test answers them as the app does: the monthly run posts
// what it can, then the first question left is answered, until none is left.

const NOW = '2026-12';
const back = (n: number) => addMonthsKey(NOW, -n);

interface Slices {
  assets: Assets;
  debts: Debt[];
  fixedExpenses: FixedExpense[];
  savingsAllocations: SavingsAllocation[];
  mortgageRate: number;
}
type Choice = 'all' | 'one';

const ROWS: SavingsAllocation[] = [
  { id: 'row-debt', percent: 10, destinationKind: 'debt', debtId: 'd1' },
  { id: 'row-mortgage', percent: 10, destinationKind: 'mortgage' },
];
const debt = (over: Partial<Debt> = {}): Debt =>
  ({ id: 'd1', name: 'Loan', type: 'consumer', balance: 100_000, rate: 12, minPayment: 2000, ...over });
const expense = (id: string, amount: number, monthsBehind: number, over: Partial<FixedExpense> = {}): FixedExpense => ({
  id, name: id, amount, type: 'fixed', destinationKind: 'debt', debtId: 'd1', lastPostedMonth: back(monthsBehind), ...over,
});
const slices = (fixedExpenses: FixedExpense[], over: Partial<Slices> = {}): Slices => ({
  assets: { houseDebt: 1_000_000, savingsAccounts: [], bufferAccount: 0, portfolio: 0, bsu: 0 } as unknown as Assets,
  debts: [debt()], fixedExpenses, savingsAllocations: ROWS, mortgageRate: 5, ...over,
});

const inputs = (s: Slices, month = NOW) => ({
  rules: buildAutomationRules({
    currentMonth: month, savings: [], savingsMonthOverrides: {}, fixedExpenses: s.fixedExpenses, budgetMonthlyIncomes: {},
    netIncomeFor: () => 0, savingsTargetPercent: 0, savingsAllocations: s.savingsAllocations, debts: s.debts,
    housingMode: 'homeowner', pension: DEFAULT_PENSION, pensionableIncome: 0, jobs: [], bonuses: [], overtime: [],
    departedPaydowns: s.assets.departedPaydowns, pensionRuleNames: { otp: 'OTP', ips: 'IPS' },
  }),
  state: buildAutomationState({
    assets: s.assets, pension: DEFAULT_PENSION, debts: s.debts, housingMode: 'homeowner',
    mortgage: { fullBalance: s.assets.houseDebt, balance: s.assets.houseDebt, debtShare: 1, ratePct: s.mortgageRate,
      paymentTermMonths: 0, remainingMonths: 0, balanceAsOf: null, amortises: true },
  }),
});

const write = (s: Slices, postings: Parameters<typeof postToDebts>[1], ids: string[], month: string): Slices => ({
  ...s,
  assets: postToAssets(s.assets, postings, month, EMPTY_HOLDINGS),
  debts: postToDebts(s.debts, postings),
  fixedExpenses: stampFixedExpenses(s.fixedExpenses, new Set(ids), month, postings),
});

// Saved and loaded, as in the app.
const saved = (s: Slices) => JSON.parse(JSON.stringify(s)) as Slices;
/** What the monthly run posts by itself. */
const run = (s: Slices, month = NOW): Slices => {
  const { rules, state } = inputs(s, month);
  const { immediate } = planMonthlyRun(rules, state, month, true);
  return immediate.length ? saved(write(s, immediate, immediate.map(p => p.rule.id), month)) : s;
};
const waiting = (s: Slices, month = NOW) => {
  const { rules, state } = inputs(s, month);
  return planMonthlyRun(rules, state, month, true).pending;
};
const asked = (s: Slices, answers: CatchupAnswers = {}, month = NOW) => {
  const { rules, state } = inputs(s, month);
  return catchupsToAsk(waiting(s, month), rules, state, month, answers);
};
const answer = (s: Slices, answers: CatchupAnswers, id: string, choice: Choice, month = NOW) => {
  const { rules, state } = inputs(s, month);
  const done = answerCatchup(waiting(s, month), rules, state, month, answers, id, choice);
  return { answers: done.answers, s: done.ids.size ? saved(write(s, done.postings, [...done.ids], month)) : s };
};
/** Run the month and answer every question in the order they are asked. */
const answerInTurn = (s: Slices, choices: Record<string, Choice>, month = NOW) => {
  const order: string[] = [];
  let at = { s: run(s, month), answers: {} as CatchupAnswers };
  for (let [q] = asked(at.s, at.answers, month); q; [q] = asked(at.s, at.answers, month)) {
    order.push(q.expenseId);
    at = answer(at.s, at.answers, q.expenseId, choices[q.expenseId], month);
  }
  return { s: at.s, order };
};
const balances = (s: Slices) => [s.assets.houseDebt, s.debts[0].balance];

const plan = { allocationId: 'row-debt' };

describe('catch-up questions on one loan', () => {
  it('post together at the last answer, with the interest charged once', () => {
    // 100 000 at 12 %. R pays 600 and P 1000 in each of three months, against 1000 of interest.
    const s = slices([expense('P', 1000, 3, plan), expense('R', 600, 3)]);
    let bal = 100_000;
    for (let i = 0; i < 3; i++) bal = bal * 1.01 - 1600;
    const first = asked(s);
    expect(first.map(q => q.expenseId)).toEqual(['R', 'P']); // the instalment before the plan paydown
    expect(first.every(q => q.shared?.open)).toBe(true);
    const half = answer(s, {}, 'R', 'all');
    expect(half.s).toBe(s); // nothing is written yet
    const [last, ...none] = asked(half.s, half.answers);
    expect(none).toEqual([]);
    expect(last).toMatchObject({ expenseId: 'P', deltaFull: Math.round(bal) - 100_000 });
    expect(last.shared?.open).toBeUndefined();
    const done = answer(half.s, half.answers, 'P', 'all');
    expect(done.s.debts[0].balance).toBe(Math.round(bal));
    expect(done.answers).toEqual({});
    expect(asked(done.s)).toEqual([]);
  });

  it('say what the loan changes by with the answers already given', () => {
    const s = slices([expense('P', 1000, 3), expense('R', 3000, 3)]);
    const half = answer(s, {}, asked(s)[0].expenseId, 'one');
    const [last] = asked(half.s, half.answers);
    const done = answer(half.s, half.answers, last.expenseId, 'all');
    expect(done.s.debts[0].balance).toBe(100_000 + last.deltaFull);
  });

  it('are asked again after a reload, because nothing was posted', () => {
    const s = slices([expense('P', 1000, 3), expense('R', 3000, 3)]);
    const { s: same } = answer(s, {}, 'P', 'one');
    expect(asked(saved(same)).map(q => q.expenseId)).toEqual(asked(s).map(q => q.expenseId));
  });

  it('a balance changed between two answers is the one the posting starts from', () => {
    const s = slices([expense('P', 1000, 3), expense('R', 3000, 3)]);
    const half = answer(s, {}, 'P', 'all');
    const corrected = { ...half.s, debts: [debt({ balance: 80_000 })] };
    expect(asked(corrected, half.answers).map(q => q.expenseId)).toEqual(['R']);
    const done = answer(corrected, half.answers, 'R', 'all');
    expect(done.s).toEqual(answerInTurn(corrected, { P: 'all', R: 'all' }).s);
  });

  it('an expense changed after its answer is asked about again', () => {
    const s = slices([expense('P', 1000, 3), expense('R', 3000, 3)]);
    const half = answer(s, {}, 'P', 'all');
    const edited = { ...half.s, fixedExpenses: [expense('P', 1200, 3), expense('R', 3000, 3)] };
    expect(asked(edited, half.answers).map(q => q.expenseId).sort()).toEqual(['P', 'R']);
    const more = answer(edited, half.answers, 'R', 'all');
    expect(more.s).toBe(edited);
    expect(answer(more.s, more.answers, 'P', 'all').s).toEqual(answerInTurn(edited, { P: 'all', R: 'all' }).s);
  });

  it('another client that answered first leaves nothing to answer', () => {
    const s = slices([expense('P', 1000, 3), expense('R', 3000, 3)]);
    const half = answer(s, {}, 'P', 'all');
    const { s: theirs } = answerInTurn(s, { P: 'one', R: 'one' });
    expect(asked(theirs, half.answers)).toEqual([]);
    expect(answer(theirs, half.answers, 'R', 'all').s).toBe(theirs);
  });

  it('an answer does not carry over when the other question on the loan is gone', () => {
    const s = slices([expense('P', 1000, 3), expense('R', 3000, 3)]);
    const half = answer(s, {}, 'P', 'all');
    const removed = { ...half.s, fixedExpenses: half.s.fixedExpenses.filter(e => e.id === 'P') };
    const [q] = asked(removed, half.answers);
    expect(q.expenseId).toBe('P');
    expect(q.shared).toBeUndefined();
  });

  // The open question goes away (paused, deleted or moved by another client)
  // after the others were answered: one is asked again, and its answer posts.
  const four = [expense('A', 4000, 3), expense('B', 3000, 3), expense('C', 2000, 3), expense('D', 1000, 3)];
  const gone: [string, (e: FixedExpense) => FixedExpense[]][] = [
    ['deleted', () => []],
    ['paused', e => [{ ...e, automationPaused: true }]],
    ['moved', e => [{ ...e, destinationKind: 'mortgage', debtId: undefined, lastPostedMonth: NOW }]],
  ];
  it.each([3, 4].flatMap(n => four.slice(0, n).flatMap(e => gone.map(([how, change]) => [n, e.id, how, change] as const))))(
    'with %i questions, the answers post when %s is %s before its answer', (n, open, _how, change) => {
      let at = { s: slices(four.slice(0, n)), answers: {} as CatchupAnswers };
      for (const e of four.slice(0, n)) if (e.id !== open) at = answer(at.s, at.answers, e.id, 'all');
      expect(asked(at.s, at.answers).map(q => q.expenseId)).toEqual([open]);
      const left = saved({ ...at.s, fixedExpenses: at.s.fixedExpenses.flatMap(e => (e.id === open ? change(e) : [e])) });
      const [again, ...none] = asked(left, at.answers);
      expect(none).toEqual([]);
      expect(again.shared?.open).toBeUndefined();
      const done = answer(left, at.answers, again.expenseId, 'all');
      expect(asked(done.s, done.answers)).toEqual([]);
      const all = Object.fromEntries(four.map(e => [e.id, 'all' as const]));
      expect(done.s).toEqual(answerInTurn(left, all).s);
      expect(done.s.debts[0].balance).toBe(100_000 + again.deltaFull);
    });

  it('do not hold another loan or its question', () => {
    const s = slices([expense('P', 1000, 3), expense('R', 3000, 3), expense('M', 9000, 3, { destinationKind: 'mortgage', debtId: undefined })]);
    const done = answer(s, {}, 'M', 'all');
    expect(done.s.assets.houseDebt).toBeLessThan(1_000_000);
    expect(done.s.debts[0].balance).toBe(100_000);
    expect(asked(done.s).map(q => q.expenseId).sort()).toEqual(['P', 'R']);
  });
});

describe('payments on a loan with a waiting question', () => {
  // P was linked to the loan last month, so it paid nothing before this one.
  const late = [expense('R', 3000, 3), expense('P', 1000, 1, { ...plan, uncoveredMonths: { [back(2)]: 0, [back(1)]: 0 } })];

  it('stay due and post with the answer, without a question of their own', () => {
    const s = slices(late);
    expect(run(s)).toBe(s);
    const [q, ...none] = asked(s);
    expect(none).toEqual([]);
    expect(q).toMatchObject({ expenseId: 'R', shared: { ids: ['R'], alsoPosts: [{ id: 'P', name: 'P' }] } });
    let bal = 100_000;
    for (const paid of [3000, 3000, 4000]) bal = bal * 1.01 - paid;
    const done = answer(s, {}, 'R', 'all');
    expect(done.s.debts[0].balance).toBe(Math.round(bal));
    expect(q.deltaFull).toBe(Math.round(bal) - 100_000);
    expect(done.s.fixedExpenses.map(e => e.lastPostedMonth)).toEqual([NOW, NOW]);
  });

  it('left for months become questions that name the one that holds them, and nothing is lost', () => {
    let s = slices(late);
    let month = NOW;
    for (let i = 0; i < 3; i++) { s = run(s, month); month = addMonthsKey(month, 1); }
    s = run(s, month);
    expect(s).toEqual(slices(late));
    const [first, second] = asked(s, {}, month);
    expect(first).toMatchObject({ expenseId: 'R', monthsDue: 6 });
    expect(first.shared?.heldBy).toBeUndefined();
    expect(second).toMatchObject({ expenseId: 'P', monthsDue: 4, shared: { heldBy: { id: 'R', name: 'R' } } });
    let bal = 100_000;
    for (const paid of [3000, 3000, 4000, 4000, 4000, 4000]) bal = bal * 1.01 - paid;
    expect(answerInTurn(s, { R: 'all', P: 'all' }, month).s.debts[0].balance).toBe(Math.round(bal));
  });

  it('two that fell behind together do not name each other', () => {
    expect(asked(slices([expense('R', 3000, 3), expense('P', 1000, 3)])).map(q => q.shared?.heldBy)).toEqual([undefined, undefined]);
  });

  it('nothing is asked or posted with the automation off, and it resumes the same', () => {
    const { rules, state } = inputs(slices(late));
    expect(planMonthlyRun(rules, state, NOW, false)).toEqual({ pending: [], immediate: [] });
  });
});

describe('a broken or empty amount', () => {
  it('alone on its loan, says that its months move nothing', () => {
    for (const over of [{}, { destinationKind: 'mortgage' as const, debtId: undefined }]) {
      const [q] = asked(slices([expense('R', 0, 3, over)]));
      expect(q).toMatchObject({ deltaFull: 0, monthsShort: 3 });
    }
  });

  it('counts as 0 and leaves its months uncovered, as a 0 kr instalment does', () => {
    for (const amount of [NaN, 0]) {
      const s = slices([expense('R', amount, 3), expense('P', 1000, 3, plan)]);
      // Not saved in between: JSON has no NaN.
      const done = answerInTurn(s, { R: 'all', P: 'all' }).s;
      expect(done.debts[0].balance).toBe(97_000);
      expect(done.fixedExpenses[0].uncoveredMonths).toEqual({ [back(2)]: 0, [back(1)]: 0, [NOW]: 0 });
    }
  });
});

// ── Random loans, stamps and answers ────────────────────────────────────────

/** What a set of answers must come to: each month once, with everything paid in it. */
function expected(s: Slices, choices: Record<string, Choice>, kind: 'debt' | 'mortgage'): number {
  const rules = s.fixedExpenses.filter(e => e.destinationKind === kind);
  const start = kind === 'debt' ? s.debts[0].balance : s.assets.houseDebt;
  if (!rules.length) return start;
  const r = (kind === 'debt' ? s.debts[0].rate : s.mortgageRate) / 1200;
  const outside = kind === 'mortgage' || s.debts[0].minPayment > 0;
  const coOwner = s.assets.coOwners?.[0];
  const share = (m: string) => (kind === 'mortgage' && coOwner?.until && m <= coOwner.until ? 1 - coOwner.ownershipPct / 100 : 1);
  const paidIn = (e: FixedExpense, m: string) => {
    if (m <= e.lastPostedMonth! || (choices[e.id] === 'one' && m !== NOW)) return 0;
    if (e.mortgagePaymentScope !== 'myShare') return e.amount;
    return share(m) > 0 ? e.amount / share(m) : 0;
  };
  let bal = start;
  const first = rules.map(e => e.lastPostedMonth!).reduce((a, b) => (a < b ? a : b));
  for (const m of monthsBetween(addMonthsKey(first, 1), NOW)) {
    const paid = rules.reduce((sum, e) => sum + paidIn(e, m), 0);
    if (!(paid > 0) || !(bal > 0)) continue;
    const stamped = rules.filter(e => m <= e.lastPostedMonth!);
    const instalment = rules.some(e => !e.allocationId && (paidIn(e, m) > 0 || (stamped.includes(e) && e.uncoveredMonths?.[m] !== 0)));
    const coOwned = share(m) === 0 && rules.some(e => e.mortgagePaymentScope === 'myShare');
    if (coOwned || (outside && !instalment)) { bal = Math.max(0, bal - paid); continue; }
    if (stamped.some(e => e.uncoveredMonths?.[m] === undefined)) {
      // Charged before, on a balance without these payments.
      bal = Math.max(0, bal - (start - bal) * r - paid);
      continue;
    }
    const interest = Math.max(0, bal * r - stamped.reduce((sum, e) => sum + e.uncoveredMonths![m], 0));
    if (interest === 0 || paid > interest) bal = Math.max(0, bal + interest - paid);
  }
  return Math.round(bal);
}

const anyRule = fc.record({
  amount: fc.oneof(fc.integer({ min: 50, max: 1500 }), fc.integer({ min: 1500, max: 9000 })),
  monthsBehind: fc.integer({ min: 1, max: 14 }),
  onMortgage: fc.boolean(),
  kind: fc.constantFrom('regular', 'plan', 'myShare'),
  choice: fc.constantFrom<Choice>('all', 'one'),
  // Months up to the stamp it had not covered, as an earlier decline or a new link leaves them.
  uncovered: fc.array(fc.tuple(fc.integer({ min: 0, max: 6 }), fc.constantFrom(0, 0, 250, 900)), { maxLength: 3 }),
});
const anyCase = fc.record({
  rules: fc.array(anyRule, { minLength: 2, maxLength: 4 }),
  balance: fc.oneof(fc.integer({ min: 500, max: 20_000 }), fc.integer({ min: 20_000, max: 400_000 })),
  minPayment: fc.constantFrom(0, 2000),
  interest: fc.constantFrom(0, 4.35, 12),
  coOwnerPct: fc.constantFrom(0, 50, 100),
  coOwnerUntil: fc.integer({ min: 0, max: 12 }),
}).map(c => {
  const choices: Record<string, Choice> = {};
  const expenses = c.rules.map((r, i) => {
    const id = `r${i}`;
    choices[id] = r.choice;
    const uncoveredMonths = Object.fromEntries(r.uncovered.map(([n, kr]) => [back(r.monthsBehind + n), kr]));
    return expense(id, r.amount, r.monthsBehind, {
      ...(r.onMortgage ? { destinationKind: 'mortgage' as const, debtId: undefined } : {}),
      ...(r.kind === 'plan' ? { allocationId: r.onMortgage ? 'row-mortgage' : 'row-debt' } : {}),
      ...(r.kind === 'myShare' && r.onMortgage ? { mortgagePaymentScope: 'myShare' as const } : {}),
      ...(r.uncovered.length ? { uncoveredMonths } : {}),
    });
  });
  const s = slices(expenses, { debts: [debt({ balance: c.balance, rate: c.interest, minPayment: c.minPayment })], mortgageRate: c.interest });
  s.assets.houseDebt = c.balance * 3;
  if (c.coOwnerPct) s.assets.coOwners = [{ id: 'co', name: 'Co', ownershipPct: c.coOwnerPct, until: back(c.coOwnerUntil) }];
  return { s, choices };
});
const SEEDED = { numRuns: 3000, seed: 20261231 };
const missBy = (s: Slices, choices: Record<string, Choice>) => {
  const got = balances(answerInTurn(s, choices).s);
  return Math.max(Math.abs(got[0] - expected(s, choices, 'mortgage')), Math.abs(got[1] - expected(s, choices, 'debt')));
};

// The time limit is for a loaded CI machine: the random cases take under a second on a free one.
describe('any answers, against each month worked out once with everything paid in it', { timeout: 30_000 }, () => {
  it('are exact with one expense on each loan', async () => {
    await fc.assert(fc.property(anyCase, ({ s, choices }) => {
      const one = [true, false].flatMap(m => s.fixedExpenses.filter(e => (e.destinationKind === 'mortgage') === m).slice(0, 1));
      expect(missBy({ ...s, fixedExpenses: one }, choices)).toBe(0);
    }), { ...SEEDED, numRuns: 500 });
  });

  it('are exact to rounding, with several expenses and payments below the interest too', async () => {
    await fc.assert(fc.property(anyCase, ({ s, choices }) => {
      expect(missBy(s, choices)).toBeLessThanOrEqual(1);
    }), SEEDED);
  });

  it('the last question says what the loan changes by when it is caught up', async () => {
    await fc.assert(fc.property(anyCase, ({ s, choices }) => {
      let at = { s: run(s), answers: {} as CatchupAnswers };
      for (let [q] = asked(at.s, at.answers); q; [q] = asked(at.s, at.answers)) {
        const before = balances(at.s);
        const next = answer(at.s, at.answers, q.expenseId, 'all');
        const moved = balances(next.s).reduce((sum, b, i) => sum + b - before[i], 0);
        if (q.shared?.open) { expect(next.s).toBe(at.s); at = answer(at.s, at.answers, q.expenseId, choices[q.expenseId]); }
        else { expect(moved).toBe(q.deltaFull); at = next; }
      }
    }), { ...SEEDED, numRuns: 500 });
  });
});
