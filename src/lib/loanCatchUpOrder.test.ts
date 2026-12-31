import { describe, it, expect } from 'vitest';
import { EMPTY_HOLDINGS } from './holdings/model';
import fc from 'fast-check';
import type { Assets, Debt, FixedExpense } from '../context/FinanceContext';
import {
  buildAutomationRules, buildAutomationState, catchupPosting, planMonthlyRun, postToAssets, postToDebts, stampFixedExpenses,
} from './automationPlan';
import type { SavingsAllocation } from './savingsAllocation';
import { addMonthsKey, monthsBetween } from './date';
import { DEFAULT_PENSION } from './appDefaults';

// Several catch-up questions on one loan are asked in one fixed order. Each test
// answers them as the app and the MCP do: the first question the monthly run
// asks, the posting and its stamps written back, then the run again.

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
    mortgage: { fullBalance: s.assets.houseDebt, balance: s.assets.houseDebt, ratePct: s.mortgageRate,
      paymentTermMonths: 0, remainingMonths: 0, balanceAsOf: null, amortises: true },
  }),
});

const write = (s: Slices, postings: Parameters<typeof postToDebts>[1], ids: string[], month: string): Slices => ({
  ...s,
  assets: postToAssets(s.assets, postings, month, EMPTY_HOLDINGS),
  debts: postToDebts(s.debts, postings),
  fixedExpenses: stampFixedExpenses(s.fixedExpenses, new Set(ids), month, postings),
});

const answer = (s: Slices, id: string, choice: Choice, month = NOW): Slices => {
  const { rules, state } = inputs(s, month);
  const p = catchupPosting(rules, state, month, id, choice);
  // Saved and loaded between the prompts, as in the app.
  return JSON.parse(JSON.stringify(write(s, p ? [p] : [], [id], month))) as Slices;
};
const asked = (s: Slices, month = NOW) => {
  const { rules, state } = inputs(s, month);
  return planMonthlyRun(rules, state, month, true).pending.map(p => p.expenseId);
};
/** Answer every question in the order they are asked; returns that order too. */
const answerInTurn = (s: Slices, choices: Record<string, Choice>) => {
  const order: string[] = [];
  for (let [id] = asked(s); id; [id] = asked(s)) {
    order.push(id);
    s = answer(s, id, choices[id]);
  }
  return { s, order };
};
const balances = (s: Slices) => [s.assets.houseDebt, s.debts[0].balance];

describe('the order catch-up questions on one loan are asked in', () => {
  const plan = { allocationId: 'row-debt' };

  it('asks for the instalment before a larger plan paydown, so the interest is charged once', () => {
    // 100 000 at 12 %. R pays 600 and P 1000 in each of three months, against 1000 of interest.
    const s = slices([expense('P', 1000, 3, plan), expense('R', 600, 3)]);
    let bal = 100_000;
    for (let i = 0; i < 3; i++) bal = bal * 1.01 - 1600;
    const done = answerInTurn(s, { R: 'all', P: 'all' });
    expect(done.order).toEqual(['R', 'P']);
    expect(done.s.debts[0].balance).toBe(Math.round(bal)); // 98 182; with P first it was 97 000
  });

  it('instalments first, then the largest amount, then the id, whatever order they are stored in', () => {
    const rows = [expense('b', 500, 3), expense('p', 9000, 3, plan), expense('a', 500, 4), expense('c', 800, 2), expense('q', 9500, 3, plan)];
    expect(asked(slices(rows))).toEqual(['c', 'a', 'b', 'q', 'p']);
    expect(asked(slices([...rows].reverse()))).toEqual(['c', 'a', 'b', 'q', 'p']);
    expect(asked(slices([...rows, expense('bad', NaN, 3)]))).toEqual(['c', 'a', 'b', 'bad', 'q', 'p']);
  });

  it('keeps the order for the ones that remain after a decline', () => {
    let s = slices([expense('p', 9000, 3, plan), expense('b', 700, 3), expense('a', 2000, 3)]);
    expect(asked(s)).toEqual(['a', 'b', 'p']);
    s = answer(s, 'a', 'one');
    expect(asked(s)).toEqual(['b', 'p']);
    expect(asked(answer(s, 'b', 'one'))).toEqual(['p']);
  });
});

describe('a broken or empty amount', () => {
  it('counts as 0 and leaves its months uncovered, as a 0 kr instalment does', () => {
    for (const amount of [NaN, 0]) {
      const s = slices([expense('R', amount, 3), expense('P', 1000, 3, { allocationId: 'row-debt' })]);
      const one = answer(s, 'R', 'all');
      expect(one.debts[0].balance).toBe(100_000);
      expect(one.fixedExpenses[0].uncoveredMonths).toEqual({ [back(2)]: 0, [back(1)]: 0, [NOW]: 0 });
      expect(answer(one, 'P', 'all').debts[0].balance).toBe(97_000);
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
  monthsBehind: fc.integer({ min: 2, max: 14 }),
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
  it('are exact with one expense on each loan', () => {
    fc.assert(fc.property(anyCase, ({ s, choices }) => {
      const one = [true, false].flatMap(m => s.fixedExpenses.filter(e => (e.destinationKind === 'mortgage') === m).slice(0, 1));
      expect(missBy({ ...s, fixedExpenses: one }, choices)).toBe(0);
    }), { ...SEEDED, numRuns: 500 });
  });

  it('are exact to rounding when every payment covers the interest', () => {
    let checked = 0;
    fc.assert(fc.property(anyCase, ({ s, choices }) => {
      const interest = (e: FixedExpense) => (e.destinationKind === 'mortgage' ? s.assets.houseDebt * s.mortgageRate : s.debts[0].balance * s.debts[0].rate) / 1200;
      const noShort = s.fixedExpenses.every(e => e.amount > interest(e) && !e.uncoveredMonths);
      fc.pre(noShort);
      checked++;
      // Each answer rounds the balance it writes to whole kroner.
      expect(missBy(s, choices)).toBeLessThanOrEqual(1);
    }), { ...SEEDED, numRuns: 500, maxSkipsPerRun: 1000 });
    expect(checked).toBe(500);
  });

  it('are off by more than rounding in at most 1 of 100 cases with payments below the interest', () => {
    let off = 0;
    fc.assert(fc.property(anyCase, ({ s, choices }) => {
      const miss = missBy(s, choices);
      expect(Number.isFinite(miss)).toBe(true);
      if (miss > 1) off++;
    }), SEEDED);
    expect(off / SEEDED.numRuns).toBeLessThan(0.01);
  });
});
