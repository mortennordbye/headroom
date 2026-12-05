import { describe, it, expect } from 'vitest';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture } from './fixture';
import { runMonthlyWork, answerCatchUp, pendingQuestions, monthlyWorkDue, automationInputs } from './monthlyWork';
import { createPlanTransfers, syncPlanAmounts, resolveGainReview, type PlanMonth } from './mutations';
import { computeAutomationPostings } from '../src/lib/automation';
import { addMonthsKey } from '../src/lib/date';
import { allocationSyncPlan, buildActivation, committedByDestination, creatableRows, sizeAllocation } from '../src/lib/allocationSync';
import { allocationTargetOptions, destinationKey } from '../src/lib/savingsAllocation';
import { savingsForMonth } from '../src/lib/savingsRate';
import { translations } from '../src/i18n/translations';

// A fixed month, so nothing here depends on when the tests run.
const M = '2026-08';

/** The full fixture with the buffer saving last posted `back` months before M. */
function due(back: number): ExportPayload {
  const b = fullFixture();
  b.savings[0].lastPostedMonth = addMonthsKey(M, -back);
  return b;
}

describe('runMonthlyWork', () => {
  it('a rule due one month posts once, and a second run the same month changes nothing', () => {
    const b = due(1);
    const { summary } = runMonthlyWork(b, M);
    expect(summary.postings).toEqual([{
      ruleId: 's1', name: 'Emergency fund', targetKind: 'bufferAccount', months: 1, month: M,
      balanceBefore: 120000, balanceAfter: 122000,
    }]);
    expect(b.assets.bufferAccount).toBe(122000);
    expect(b.savings[0]).toMatchObject({ lastPostedMonth: M, postedAmount: 2000 });
    expect(summary.snapshotsSaved).toEqual([`netWorthHistory.${M}`, `balanceSnapshots.${M}`]);
    expect(b.balanceSnapshots![M].assets.bufferAccount).toBe(122000);

    const again = structuredClone(b);
    const second = runMonthlyWork(again, M);
    expect(second.changes).toEqual([]);
    expect(second.summary.postings).toEqual([]);
    expect(again).toEqual(b);
  });

  it('a loan paydown due one month posts as the runner resolves it and stamps the mortgage month', () => {
    const b = fullFixture();
    b.fixedExpenses[0] = { ...b.fixedExpenses[0], destinationKind: 'mortgage', lastPostedMonth: addMonthsKey(M, -1) };
    const { rules, state } = automationInputs(b, M);
    const [expected] = computeAutomationPostings(rules.filter((r) => r.id === 'f1'), state, M, undefined, rules);
    runMonthlyWork(b, M);
    expect(b.assets.houseDebt).toBe(expected.newBalance);
    expect(b.assets.houseDebt).toBeLessThan(2500000);
    expect(b.homeowner!.currentMortgageBalanceAsOf).toBe(M);
    expect(b.fixedExpenses[0].lastPostedMonth).toBe(M);
  });

  it('a rule due three months posts nothing and comes back as a catch-up question', () => {
    const b = due(3);
    const before = structuredClone(b);
    const { summary } = runMonthlyWork(b, M);
    expect(summary.postings).toEqual([]);
    expect(summary.pendingQuestions.catchUps).toEqual([{
      ruleId: 's1', name: 'Emergency fund', targetKind: 'bufferAccount', monthsDue: 3, amountAll: 6000, monthsShort: 0,
    }]);
    expect(b.assets.bufferAccount).toBe(before.assets.bufferAccount);
    expect(b.savings).toEqual(before.savings);
    expect(pendingQuestions(b, M).catchUps).toEqual(summary.pendingQuestions.catchUps);
  });

  it('with automation off nothing posts and nothing is asked', () => {
    for (const back of [1, 3]) {
      const b = { ...due(back), automationEnabled: false };
      const { summary } = runMonthlyWork(b, M);
      expect(summary.postings).toEqual([]);
      expect(summary.pendingQuestions.catchUps).toEqual([]);
      expect(b.assets.bufferAccount).toBe(120000);
      expect(b.savings[0].lastPostedMonth).toBe(addMonthsKey(M, -back));
    }
  });

  it('categorizes rows with the rules and never touches a row labelled by hand', () => {
    const b = fullFixture();
    b.dailyTransactions = [
      ...b.dailyTransactions,
      { id: 'u1', date: `${M}-02`, description: 'REMA 1000 Sentrum', amount: 300, kind: 'expense' },
      { id: 'm1', date: `${M}-03`, description: 'REMA 1000 Sentrum', amount: 200, kind: 'expense', category: 'dining', categorySource: 'manual' },
    ];
    const manual = structuredClone(b.dailyTransactions.find((t) => t.id === 'm1'));
    const { summary } = runMonthlyWork(b, M);
    expect(summary.rowsCategorized).toBe(1);
    expect(b.dailyTransactions.find((t) => t.id === 'u1')).toMatchObject({ category: 'groceries', categorySource: 'auto' });
    expect(b.dailyTransactions.find((t) => t.id === 'm1')).toEqual(manual);
  });

  it('a portfolio posting leaves a gain review, and a finished buffer builder removes itself', () => {
    const b = due(1);
    b.savings[0] = { ...b.savings[0], destinationKind: 'portfolio' };
    b.savings.push({ id: 'bb', name: 'Buffer builder', amount: 1500, mode: 'amount', destinationKind: 'bufferAccount', bufferTargetAmount: 121000, lastPostedMonth: addMonthsKey(M, -1) });
    const { summary } = runMonthlyWork(b, M);
    expect(summary.pendingQuestions.gainReview).toEqual({ month: M, amount: 2000 });
    expect(b.assets.bufferAccount).toBe(121500);
    expect(summary.bufferBuildersRemoved).toEqual(['bb']);
    expect(b.savings.map((s) => s.id)).toEqual(['s1']);
  });
});

describe('answerCatchUp', () => {
  it.each([['all', 3, 6000], ['one', 1, 2000]] as const)('"%s" posts what the app\'s prompt posts and stamps the rule', (choice, cap, moved) => {
    const b = due(3);
    const { rules, state } = automationInputs(b, M);
    const [expected] = computeAutomationPostings(rules.filter((r) => r.id === 's1'), state, M, choice === 'one' ? 1 : undefined, rules);
    expect(expected.monthsDue).toBe(cap);
    const { answered } = answerCatchUp(b, { ruleId: 's1', choice }, M);
    expect(b.assets.bufferAccount).toBe(expected.newBalance);
    expect(b.assets.bufferAccount).toBe(120000 + moved);
    expect(b.savings[0]).toMatchObject({ lastPostedMonth: M, postedAmount: 2000 });
    expect(answered).toEqual([expect.objectContaining({ ruleId: 's1', months: cap, balanceAfter: 120000 + moved })]);
    expect(pendingQuestions(b, M).catchUps).toEqual([]);
  });

  it('all: true answers every waiting question', () => {
    const b = due(3);
    b.savings.push({ id: 's2', name: 'More buffer', amount: 1000, mode: 'amount', destinationKind: 'bufferAccount', lastPostedMonth: addMonthsKey(M, -2) });
    answerCatchUp(b, { all: true, choice: 'all' }, M);
    expect(b.assets.bufferAccount).toBe(120000 + 6000 + 2000);
    expect(pendingQuestions(b, M).catchUps).toEqual([]);
  });

  it('refuses an unknown rule, both or neither selector, and a run that has not happened yet', () => {
    expect(() => answerCatchUp(due(3), { ruleId: 'nope', choice: 'all' }, M)).toThrow(/no catch-up question waits/);
    expect(() => answerCatchUp(due(3), { ruleId: 's1', all: true, choice: 'all' }, M)).toThrow(/either ruleId or all/);
    expect(() => answerCatchUp(due(3), { choice: 'all' }, M)).toThrow(/either ruleId or all/);
    const b = due(3);
    b.savings.push({ id: 's2', name: 'More buffer', amount: 1000, mode: 'amount', destinationKind: 'bufferAccount', lastPostedMonth: addMonthsKey(M, -1) });
    expect(() => answerCatchUp(b, { ruleId: 's1', choice: 'all' }, M)).toThrow(/run_monthly_work first/);
  });
});

describe('monthlyWorkDue', () => {
  it('is true with a reason while work waits, and false after the run', () => {
    const b = due(1);
    const before = monthlyWorkDue(b, M);
    expect(before.due).toBe(true);
    expect(before.reasons.join('; ')).toMatch(/automatic transfer/);
    expect(before.reasons.join('; ')).toMatch(/no balance snapshot/);
    expect(b).toEqual(due(1)); // a read never writes
    runMonthlyWork(b, M);
    expect(monthlyWorkDue(b, M)).toEqual({ due: false, reasons: [] });
  });

  it('is true while a catch-up question or a gain review waits', () => {
    const b = due(3);
    runMonthlyWork(b, M);
    expect(monthlyWorkDue(b, M).reasons).toEqual(['1 catch-up question(s) wait for an answer']);
    const g = fullFixture();
    g.assets.gainReviewMonth = M;
    g.assets.gainReviewAmount = 500;
    runMonthlyWork(g, M);
    expect(monthlyWorkDue(g, M).reasons).toEqual(['the portfolio gain waits for a review']);
  });
});

describe('resolveGainReview', () => {
  const pending = () => {
    const b = fullFixture();
    b.assets.gainReviewMonth = M;
    b.assets.gainReviewAmount = 2000;
    return b;
  };
  it('writes the broker figures and clears the marker, or only clears it on skip', () => {
    const b = pending();
    resolveGainReview(b, { unrealizedGain: -5000, portfolio: 480000 });
    expect(b.assets).toMatchObject({ unrealizedGain: -5000, portfolio: 480000 });
    expect('gainReviewMonth' in b.assets).toBe(false);
    const s = pending();
    resolveGainReview(s, { skip: true });
    expect(s.assets).toMatchObject({ unrealizedGain: 100000, portfolio: 500000 });
    expect('gainReviewAmount' in s.assets).toBe(false);
  });
  it('refuses without a review, with one figure, or with a negative portfolio', () => {
    expect(() => resolveGainReview(fullFixture(), { skip: true })).toThrow(/no portfolio gain review/);
    expect(() => resolveGainReview(pending(), { portfolio: 1 })).toThrow(/both/);
    expect(() => resolveGainReview(pending(), { unrealizedGain: 1, portfolio: -1 })).toThrow(/0 or more/);
  });
});

describe('savings plan buttons', () => {
  const month = (): PlanMonth => ({ monthKey: M, planIncome: 60000, viewIncome: 60000 });

  it('create_plan_transfers adds exactly what buildActivation makes for the creatable rows', () => {
    const b = fullFixture();
    let n = 0;
    const ids = () => `new-${++n}`;
    const t = translations.nb;
    const sizing = sizeAllocation(b.savingsAllocations!, 60000, b.fixedExpenses, 25, undefined, b.debts, 'homeowner');
    const committed = committedByDestination(
      savingsForMonth({ savings: b.savings, savingsTargetPercent: 25, savingsMonthOverrides: b.savingsMonthOverrides!, balanceSnapshots: b.balanceSnapshots!,
        fixedExpenses: b.fixedExpenses, savingsAllocations: b.savingsAllocations, debts: b.debts, housingMode: 'homeowner' }, M, M, 60000),
      b.fixedExpenses, 'homeowner');
    const rows = creatableRows(sizing.plan, ['s1'], ['d1'], committed);
    const options = allocationTargetOptions(t, { savingsAccounts: b.assets.savingsAccounts!, debts: b.debts!, housingMode: 'homeowner', allocations: b.savingsAllocations! });
    let m = 0;
    const expected = buildActivation(
      rows, sizeAllocation(b.savingsAllocations!, 60000, b.fixedExpenses, 25, new Set(rows.map((r) => r.id)), b.debts, 'homeowner'),
      M, (r) => options.find((o) => o.v === destinationKey(r))!.l, () => `new-${++m}`, b.fixedExpenses,
    );
    expect(rows.map((r) => r.id)).toEqual(['a1', 'a2']);
    const before = structuredClone(b);
    const { created } = createPlanTransfers(b, month(), ids);
    expect(b.savings).toEqual([...before.savings, ...expected.savings]);
    expect(b.fixedExpenses).toEqual([...before.fixedExpenses, ...expected.expenses]);
    expect(created.map((c) => [c.id, c.name])).toEqual(expected.savings.map((s) => [s.id, s.name]));
    expect(created[0].name).toBe(t.expenseDestination.portfolio);
    // A second click has nothing left to create.
    expect(() => createPlanTransfers(b, month(), ids)).toThrow(/already has a transfer/);
  });

  it('sync_plan_amounts applies exactly allocationSyncPlan and only to plan-made transfers', () => {
    const b = fullFixture();
    createPlanTransfers(b, month());
    b.savingsAllocations = b.savingsAllocations!.map((a) => (a.id === 'a1' ? { ...a, mode: 'amount' as const, amount: 1234 } : a));
    b.savings = b.savings.map((s) => (s.allocationId === 'a1' ? { ...s, mode: 'amount' as const, percent: undefined, amount: 999 } : s));
    const expected = allocationSyncPlan(
      sizeAllocation(b.savingsAllocations, 60000, b.fixedExpenses, 25, undefined, b.debts, 'homeowner'), b.savings, b.fixedExpenses);
    expect(expected.length).toBeGreaterThan(0);
    const hand = structuredClone(b.savings.find((s) => s.id === 's1'));
    const { synced } = syncPlanAmounts(b, month());
    expect(synced.map(({ name: _n, ...c }) => c)).toEqual(expected);
    for (const c of expected) {
      const row = [...b.savings, ...b.fixedExpenses].find((r) => r.id === c.id) as unknown as Record<string, number>;
      expect(row[c.field]).toBe(c.to);
    }
    expect(b.savings.find((s) => s.id === 's1')).toEqual(hand);
    expect(() => syncPlanAmounts(b, month())).toThrow(/nothing to sync/);
  });
});
