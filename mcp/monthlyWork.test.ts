import { describe, it, expect } from 'vitest';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture } from './fixture';
import {
  runMonthlyWork, answerCatchUp, monthlyWorkStatus, readFlags, automationInputs, assertPensionPostingsSettled, assertPostingsSettled,
  assertSettingsSettled, MORTGAGE_POSTING_FIELDS, mortgagePostingFields, statusFlags, assertWaitingLoansKept,
} from './monthlyWork';
import {
  createPlanTransfers, syncPlanAmounts, resolveGainReview, updateSettings, updateAssumptions, updateEmployerCost, addFixedExpense, updateFixedExpense,
  deleteFixedExpense, deleteSavingsAllocation, upsertDebt, deleteDebt, updateCurrentMortgage, type PlanMonth,
} from './mutations';
import type { FieldChange } from './util';
import { computeAutomationPostings } from '../src/lib/automation';
import { addMonthsKey } from '../src/lib/date';
import { allocationSyncPlan, buildActivation, committedByDestination, creatableRows, sizeAllocation } from '../src/lib/allocationSync';
import { allocationTargetOptions, destinationKey } from '../src/lib/savingsAllocation';
import { savingsForMonth } from '../src/lib/savingsRate';
import { translations } from '../src/i18n/translations';
import { loadedState, DEFAULT_GROWTH_RATES, DEFAULT_SAVINGS_TARGET_PCT } from '../src/lib/appDefaults';
import { liveBalanceSnapshot, netWorthSnapshotValue, planMonthlyRun } from '../src/lib/automationPlan';
import { stableStringify } from '../src/lib/stableStringify';

// A fixed month, so nothing here depends on when the tests run.
const M = '2026-08';
// The employer-cost values a solve-for switch would freeze (made up; no switch here).
const SOLVED = { grossAnnual: 720000, hourlyRate: 1100, marginPct: 20 };

/** The full fixture with the buffer saving last posted `back` months before M. */
function due(back: number): ExportPayload {
  const b = fullFixture();
  b.savings[0].lastPostedMonth = addMonthsKey(M, -back);
  return b;
}

describe('linked card balances', () => {
  it('sets the balance from the rows before the snapshot, once', () => {
    const b = fullFixture();
    b.debts = [{ id: 'card', name: 'Card', type: 'credit_card', balance: 0, rate: 0, minPayment: 0, revolving: true, bankAccount: 'c:1' }];
    b.dailyTransactions = [{ id: 'a', date: `${M}-05`, description: 'Shop', amount: 250, kind: 'expense', category: 'shopping', account: 'c:1', accountType: 'CARD' }];
    expect(monthlyWorkStatus(b, M).reasons).toContain('1 card balance(s) to update');
    const { summary } = runMonthlyWork(b, M);
    expect(summary.cardBalancesUpdated).toBe(1);
    expect(b.debts[0].balance).toBe(250);
    expect(b.balanceSnapshots![M].debts![0].balance).toBe(250);
    expect(runMonthlyWork(b, M).changes).toEqual([]);
  });
});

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
    expect(monthlyWorkStatus(b, M).questions.catchUps).toEqual(summary.pendingQuestions.catchUps);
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
    expect(monthlyWorkStatus(b, M).questions.catchUps).toEqual([]);
  });

  it('all: true answers every waiting question', () => {
    const b = due(3);
    b.savings.push({ id: 's2', name: 'More buffer', amount: 1000, mode: 'amount', destinationKind: 'bufferAccount', lastPostedMonth: addMonthsKey(M, -2) });
    answerCatchUp(b, { all: true, choice: 'all' }, M);
    expect(b.assets.bufferAccount).toBe(120000 + 6000 + 2000);
    expect(monthlyWorkStatus(b, M).questions.catchUps).toEqual([]);
  });

  it('refuses an unknown rule, both or neither selector, and a run that has not happened yet', () => {
    expect(() => answerCatchUp(due(3), { ruleId: 'nope', choice: 'all' }, M)).toThrow(/no catch-up question waits/);
    expect(() => answerCatchUp(due(3), { ruleId: 's1', all: true, choice: 'all' }, M)).toThrow(/either ruleId or all/);
    expect(() => answerCatchUp(due(3), { choice: 'all' }, M)).toThrow(/either ruleId or all/);
    const b = due(3);
    b.savings.push({ id: 's2', name: 'More buffer', amount: 1000, mode: 'amount', destinationKind: 'bufferAccount', lastPostedMonth: addMonthsKey(M, -1) });
    expect(() => answerCatchUp(b, { ruleId: 's1', choice: 'all' }, M)).toThrow(/monthly_work action run first/);
  });
});

describe('monthlyWorkStatus and the read flags', () => {
  it('is due with a reason while work waits, and not due after the run', () => {
    const b = due(1);
    const before = monthlyWorkStatus(b, M);
    expect(before.due).toBe(true);
    expect(before.reasons.join('; ')).toMatch(/automatic transfer/);
    expect(before.reasons.join('; ')).toMatch(/balanceSnapshots/);
    expect(b).toEqual(due(1)); // a read never writes
    runMonthlyWork(b, M);
    expect(monthlyWorkStatus(b, M)).toMatchObject({ due: false, reasons: [], questionsWaiting: false });
  });

  it('a waiting question sets questionsWaiting, not monthlyWorkDue', () => {
    const b = due(3);
    runMonthlyWork(b, M);
    expect(readFlags(b, M)).toEqual({ monthlyWorkDue: false, questionsWaiting: true });
    expect(monthlyWorkStatus(b, M).questions.catchUps).toEqual([expect.objectContaining({ ruleId: 's1', monthsDue: 3 })]);
    const g = fullFixture();
    g.assets.gainReviewMonth = M;
    g.assets.gainReviewAmount = 500;
    runMonthlyWork(g, M);
    expect(readFlags(g, M)).toEqual({ monthlyWorkDue: false, questionsWaiting: true });
    expect(monthlyWorkStatus(g, M).questions.gainReview).toEqual({ month: M, amount: 500 });
  });

  it('never throws: a blob it cannot read leaves the flags out and logs', () => {
    const broken = { ...fullFixture(), assets: undefined } as unknown as ExportPayload;
    const logged: string[] = [];
    expect(readFlags(broken, M, (m) => logged.push(m))).toEqual({});
    expect(logged.join('')).toMatch(/monthly-work flags skipped/);
  });
});

describe('snapshot parity with the app', () => {
  /** An older stored shape: partial slices the app fills from its defaults on load. */
  function olderBlob(): ExportPayload {
    const b = due(1);
    const { nedbetalingstidAsOf: _n, ...homeowner } = b.homeowner!;
    b.homeowner = homeowner;
    const { pkbBalance: _p, ipsGrowthRate: _g, ...pension } = b.pension!;
    b.pension = { ...pension, ipsAutoPost: true } as typeof b.pension; // switched on, never stamped
    const { cryptoTaxRate: _c, shieldingDeduction: _s, ...assets } = b.assets;
    b.assets = assets as typeof b.assets;
    delete (b as Partial<ExportPayload>).growthReturnRate;
    delete (b as Partial<ExportPayload>).categoryBudgets;
    return b;
  }

  it('an app open after a run keeps the snapshots the MCP saved', () => {
    const b = olderBlob();
    runMonthlyWork(b, M);
    // What the app holds after loading the saved blob, and the snapshot it would
    // build from that state (FinanceContext liveBalanceSnapshot / the net-worth effect).
    const app = loadedState(b, M);
    const appSnap = liveBalanceSnapshot({
      assets: app.assets!, loan: app.loan!, pension: app.pension!, homeowner: app.homeowner!, transition: app.transition!,
      housingMode: app.housingMode!, debts: app.debts!, fixedExpenses: app.fixedExpenses!, savings: app.savings!,
      savingsTargetPercent: app.savingsTargetPercent ?? DEFAULT_SAVINGS_TARGET_PCT,
      growthReturnRate: app.growthReturnRate ?? DEFAULT_GROWTH_RATES.growthReturnRate,
      houseGrowthRate: app.houseGrowthRate ?? DEFAULT_GROWTH_RATES.houseGrowthRate,
      categoryBudgets: app.categoryBudgets!,
    }, M);
    expect(stableStringify(app.balanceSnapshots![M])).toBe(stableStringify(appSnap));
    expect(app.netWorthHistory![M]).toBe(netWorthSnapshotValue(app.assets!, app.debts!));
    // The defaults the app merges are in the saved snapshot, and so is the load-time stamps.
    expect(b.balanceSnapshots![M].pension.pkbBalance).toBe(0);
    expect(b.balanceSnapshots![M].homeowner.nedbetalingstidAsOf).toBe(M);
    expect(b.balanceSnapshots![M].pension.ipsLastPostedMonth).toBe(M);
    // And a second run sees nothing to do.
    expect(monthlyWorkStatus(b, M).due).toBe(false);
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

  it('monthly_work action create_plan_transfers adds exactly what buildActivation makes for the creatable rows', () => {
    const b = fullFixture();
    let n = 0;
    const ids = () => `new-${++n}`;
    const t = translations.nb;
    const sizing = sizeAllocation(b.savingsAllocations!, 60000, b.fixedExpenses, 25, undefined, b.debts, 'homeowner');
    const committed = committedByDestination(
      savingsForMonth({ savings: b.savings, savingsTargetPercent: 25, savingsMonthOverrides: b.savingsMonthOverrides!, balanceSnapshots: b.balanceSnapshots!,
        fixedExpenses: b.fixedExpenses, savingsAllocations: b.savingsAllocations, debts: b.debts, housingMode: 'homeowner' }, M, M, 60000),
      b.fixedExpenses, 'homeowner');
    const rows = creatableRows(sizing.plan, ['s1'], ['d1'], committed, b.savings);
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

  it('monthly_work action create_plan_transfers makes no second transfer for a row whose own is paused', () => {
    const b = fullFixture();
    createPlanTransfers(b, month());
    const own = (row: string) => b.savings.filter((s) => s.allocationId === row);
    const edit = (row: string, patch: object) => { b.savings = b.savings.map((s) => (s.allocationId === row ? { ...s, ...patch } : s)); };
    edit('a1', { paused: true });
    expect(() => createPlanTransfers(b, month())).toThrow(/already has a transfer/);

    // Another row is still made, and a resumed transfer is still not made twice.
    b.savings = b.savings.filter((s) => s.allocationId !== 'a2');
    expect(createPlanTransfers(b, month()).created.map((c) => c.allocationId)).toEqual(['a2']);
    edit('a1', { paused: undefined });
    expect(() => createPlanTransfers(b, month())).toThrow(/already has a transfer/);

    // Deleted: made again.
    b.savings = b.savings.filter((s) => s.allocationId !== 'a1');
    expect(createPlanTransfers(b, month()).created.map((c) => c.allocationId)).toEqual(['a1']);
    expect(own('a1')).toHaveLength(1);
  });

  it('monthly_work action sync_plan_amounts applies exactly allocationSyncPlan and only to plan-made transfers', () => {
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

describe('assertPensionPostingsSettled (edit_pension)', () => {
  it('refuses the posting fields while a posting is due, allows plain fields, and allows both after the run', () => {
    const b = due(1);
    for (const field of ['otpAutoPost', 'ipsAutoPost', 'otpIncludesBonuses', 'otpIncludesOvertime', 'otpIncludesOnCall', 'otpUsesLastYearPay', 'otpJobId', 'otpEmployerPct', 'otpEmployeePct', 'restoreAssumptionDefaults']) {
      expect(() => assertPensionPostingsSettled(b, { [field]: field === 'otpJobId' ? null : 1 }, M)).toThrow(/call monthly_work action run first/);
    }
    expect(() => assertPensionPostingsSettled(b, { otpBalance: 1, retirementAge: 70, folketrygdBeholdning: 1 }, M)).not.toThrow();
    runMonthlyWork(b, M);
    expect(() => assertPensionPostingsSettled(b, { otpEmployerPct: 6 }, M)).not.toThrow();
  });

  it('a pension catch-up question blocks until it is answered; other catch-ups do not', () => {
    const other = due(3);
    expect(() => assertPensionPostingsSettled(other, { otpEmployerPct: 6 }, M)).not.toThrow();
    const b = fullFixture();
    b.pension = { ...b.pension!, ipsAutoPost: true, ipsLastPostedMonth: addMonthsKey(M, -3) };
    runMonthlyWork(b, M);
    expect(() => assertPensionPostingsSettled(b, { ipsAutoPost: false }, M)).toThrow(/monthly_work action run and monthly_work action answer_catch_up/);
    answerCatchUp(b, { ruleId: 'pension:ips', choice: 'one' }, M);
    expect(() => assertPensionPostingsSettled(b, { ipsAutoPost: false }, M)).not.toThrow();
  });

  it('with automation off nothing is due, so nothing is refused', () => {
    const b = { ...due(1), automationEnabled: false };
    expect(() => assertPensionPostingsSettled(b, { otpEmployerPct: 6 }, M)).not.toThrow();
  });
});

describe('catch-ups on one loan', () => {
  /** A plan paydown P and an instalment R below the interest on one debt, and Q on another, all three months behind. */
  function loansDue(): ExportPayload {
    const b = fullFixture();
    const row = { type: 'fixed' as const, destinationKind: 'debt' as const, lastPostedMonth: addMonthsKey(M, -3) };
    const loan = { name: 'Loan', type: 'consumer' as const, balance: 100_000, rate: 12, minPayment: 2000 };
    b.debts = [...(b.debts ?? []), { id: 'loan', ...loan }, { id: 'other', ...loan }];
    b.savingsAllocations = [{ id: 'row', percent: 10, destinationKind: 'debt', debtId: 'loan' }];
    b.fixedExpenses = [...b.fixedExpenses,
      { id: 'P', name: 'Extra', amount: 1000, allocationId: 'row', debtId: 'loan', ...row },
      { id: 'R', name: 'Instalment', amount: 600, debtId: 'loan', ...row },
      { id: 'Q', name: 'Other', amount: 500, debtId: 'other', ...row }];
    runMonthlyWork(b, M);
    return b;
  }
  const owed = (b: ExportPayload) => b.debts!.find((d) => d.id === 'loan')!.balance;
  const waiting = (b: ExportPayload) => monthlyWorkStatus(b, M).questions.catchUps.map((q) => q.ruleId);

  const stamps = (b: ExportPayload) => b.fixedExpenses.filter((e) => ['P', 'R', 'S'].includes(e.id)).map((e) => e.lastPostedMonth);

  it('name each other, and a part of them is refused with the missing ones', () => {
    const b = loansDue();
    const { catchUps } = monthlyWorkStatus(b, M).questions;
    expect(catchUps.find((q) => q.ruleId === 'P')).toMatchObject({ answerTogether: ['R', 'P'], amountAll: 98_182 - 100_000 });
    expect(catchUps.find((q) => q.ruleId === 'Q')).not.toHaveProperty('answerTogether');
    const before = structuredClone(b);
    expect(() => answerCatchUp(b, { ruleId: 'P', choice: 'all' }, M)).toThrow(/missing: "R" \(Instalment\)/);
    expect(() => answerCatchUp(b, { answers: [{ ruleId: 'R', choice: 'all' }, { ruleId: 'Q', choice: 'all' }] }, M)).toThrow(/missing: "P" \(Extra\)/);
    expect(b).toEqual(before);
    // A loan with one question is answered by its rule alone.
    answerCatchUp(b, { ruleId: 'Q', choice: 'all' }, M);
    expect(waiting(b)).toEqual(['R', 'P']);
  });

  it('post in one calculation, given all at once or one by one in the call', () => {
    const all = loansDue();
    answerCatchUp(all, { all: true, choice: 'all' }, M);
    expect(owed(all)).toBe(98_182); // 100 000 at 1 % a month, 1600 paid in each of three months
    for (const order of [['R', 'P'], ['P', 'R']]) {
      const b = loansDue();
      answerCatchUp(b, { answers: order.map((ruleId) => ({ ruleId, choice: 'all' as const })) }, M);
      expect(owed(b)).toBe(98_182);
      expect(waiting(b)).toEqual(['Q']);
    }
    const mixed = loansDue();
    answerCatchUp(mixed, { answers: [{ ruleId: 'P', choice: 'one' }, { ruleId: 'R', choice: 'all' }] }, M);
    expect(owed(mixed)).toBe(Math.round(100_000 * 1.01 - 1600)); // 600 alone is below the interest
  });

  it('a payment that follows a serial loan keeps its principal beside a late plan paydown', () => {
    // 2 000 of principal and 1 000 extra a month for three months at 1 %.
    const debt = loansDue();
    debt.debts = debt.debts!.map((d) => (d.id === 'loan' ? { ...d, loanType: 'serial' as const, minPayment: 3000 } : d));
    debt.fixedExpenses = debt.fixedExpenses.map((e) => (e.id === 'R' ? { ...e, amount: 3000, followsLoan: true } : e));
    expect(() => answerCatchUp(debt, { ruleId: 'R', choice: 'all' }, M)).toThrow(/missing: "P"/);
    answerCatchUp(debt, { answers: [{ ruleId: 'P', choice: 'all' }, { ruleId: 'R', choice: 'all' }] }, M);
    expect(owed(debt)).toBe(91_000);
    // The last month: 2 000 and 1 % of 94 000. The next payment is on 91 000.
    expect(debt.fixedExpenses.find((e) => e.id === 'R')).toMatchObject({ amount: 2_940, lastPostedMonth: M });
    expect(debt.debts.find((d) => d.id === 'loan')!.minPayment).toBe(2_910);
    // Only the followed payment catches up: the extra one is for this month, on 96 000.
    const one = loansDue();
    one.debts = one.debts!.map((d) => (d.id === 'loan' ? { ...d, loanType: 'serial' as const, minPayment: 3000 } : d));
    one.fixedExpenses = one.fixedExpenses.map((e) => (e.id === 'R' ? { ...e, amount: 3000, followsLoan: true } : e));
    answerCatchUp(one, { answers: [{ ruleId: 'P', choice: 'one' }, { ruleId: 'R', choice: 'all' }] }, M);
    expect(owed(one)).toBe(93_000);
    expect(one.fixedExpenses.find((e) => e.id === 'R')!.amount).toBe(2_960);
  });

  it('take one form at a time', () => {
    const b = loansDue();
    const answers = [{ ruleId: 'R', choice: 'all' as const }];
    expect(() => answerCatchUp(b, { choice: 'all' }, M)).toThrow(/give either/);
    expect(() => answerCatchUp(b, { all: true, answers }, M)).toThrow(/give either/);
    expect(() => answerCatchUp(b, { answers, choice: 'all' }, M)).toThrow(/leave choice out/);
    expect(() => answerCatchUp(b, { all: true }, M)).toThrow(/choice is required/);
    expect(() => answerCatchUp(b, { answers: [...answers, ...answers] }, M)).toThrow(/twice/);
  });

  it('hold a payment that is up to date on the same loan, and say so', () => {
    const b = loansDue();
    b.fixedExpenses = b.fixedExpenses.filter((e) => e.id !== 'P' && e.id !== 'Q');
    b.fixedExpenses.push({ id: 'S', name: 'Steady', amount: 3000, type: 'fixed', destinationKind: 'debt', debtId: 'loan', lastPostedMonth: addMonthsKey(M, -1) });
    const before = stamps(b);
    const { summary } = runMonthlyWork(b, M);
    expect([owed(b), stamps(b)]).toEqual([100_000, before]);
    expect(summary.postings).toEqual([]);
    const status = monthlyWorkStatus(b, M);
    expect(status.due).toBe(false);
    expect(statusFlags(status)).toEqual({
      monthlyWorkDue: false, questionsWaiting: true,
      monthlyWorkReason: 'the debt "Loan" waits for an answer to the catch-up of "R" (Instalment); "S" (Steady) posts with it',
    });
    expect(status.questions.catchUps).toEqual([expect.objectContaining({ ruleId: 'R', alsoPosts: ['S'] })]);
    const { answered } = answerCatchUp(b, { ruleId: 'R', choice: 'one' }, M);
    expect(answered.map((p) => p.ruleId).sort()).toEqual(['R', 'S']);
    expect(owed(b)).toBe(100_000 + 1000 - 3600);
    expect(stamps(b)).toEqual([M, M]);
    expect(waiting(b)).toEqual([]);
  });

  it('left unanswered, the held payment becomes a question that names the one that holds it', () => {
    const b = loansDue();
    b.fixedExpenses = b.fixedExpenses.filter((e) => e.id !== 'P' && e.id !== 'Q');
    b.fixedExpenses.push({ id: 'S', name: 'Steady', amount: 3000, type: 'fixed', destinationKind: 'debt', debtId: 'loan', lastPostedMonth: addMonthsKey(M, -1) });
    const later = addMonthsKey(M, 2);
    for (const m of [M, addMonthsKey(M, 1), later]) runMonthlyWork(b, m);
    expect(owed(b)).toBe(100_000);
    const { catchUps } = monthlyWorkStatus(b, later).questions;
    expect(catchUps.map((q) => [q.ruleId, q.monthsDue, q.heldBy])).toEqual([['R', 5, undefined], ['S', 3, 'R']]);
    // Off: nothing is asked and nothing posts.
    const off = structuredClone({ ...b, automationEnabled: false });
    expect(monthlyWorkStatus(off, later).questionsWaiting).toBe(false);
  });
});

describe('assertWaitingLoansKept (a write on a loan whose question waits)', () => {
  /** Late 500 is eight months behind and Steady 3000 up to date on "loan"; "other" has an up-to-date expense. */
  function held(late = true): ExportPayload {
    const b = fullFixture();
    const row = { type: 'fixed' as const, destinationKind: 'debt' as const };
    const loan = { type: 'consumer' as const, balance: 100_000, rate: 12, minPayment: 2000 };
    b.debts = [...(b.debts ?? []), { id: 'loan', name: 'Loan', ...loan }, { id: 'other', name: 'Other', ...loan }];
    b.savingsAllocations = [{ id: 'row', percent: 0, mode: 'amount', amount: 700, destinationKind: 'debt', debtId: 'loan' }];
    b.fixedExpenses = [...b.fixedExpenses,
      { id: 'late', name: 'Late', amount: 500, debtId: 'loan', ...row, lastPostedMonth: late ? addMonthsKey(M, -8) : M },
      { id: 'steady', name: 'Steady', amount: 3000, debtId: 'loan', ...row, lastPostedMonth: late ? addMonthsKey(M, -1) : M },
      { id: 'plan', name: 'Plan', amount: 600, allocationId: 'row', debtId: 'loan', ...row, lastPostedMonth: M },
      { id: 'away', name: 'Away', amount: 400, debtId: 'other', ...row, lastPostedMonth: M }];
    runMonthlyWork(b, M);
    return b;
  }
  const write = (b: ExportPayload, build: (blob: ExportPayload) => unknown) => () => {
    const before = structuredClone(b);
    build(b);
    assertWaitingLoansKept(before, b, M);
  };
  const refusal = /the debt "Loan" waits for an answer to the catch-up of "late" \(Late\).*monthly_work action answer_catch_up/;

  const WRITES: [string, (b: ExportPayload) => unknown][] = [
    ['pause a held expense', (b) => updateFixedExpense(b, { id: 'steady', automationPaused: true }, M)],
    ['pause the late one', (b) => updateFixedExpense(b, { id: 'late', automationPaused: true }, M)],
    ['delete an expense', (b) => deleteFixedExpense(b, { id: 'steady' })],
    ['move an expense away', (b) => updateFixedExpense(b, { id: 'steady', debtId: 'other' }, M)],
    ['change an amount', (b) => updateFixedExpense(b, { id: 'steady', amount: 6000 }, M)],
    ['sync the plan amounts', (b) => syncPlanAmounts(b, { monthKey: M, planIncome: 50_000, viewIncome: 50_000 })],
    ['delete the plan row of an expense', (b) => deleteSavingsAllocation(b, { id: 'row' })],
    ['correct the balance', (b) => upsertDebt(b, { create: false, id: 'loan', balance: 90_000 })],
    ['change the rate', (b) => upsertDebt(b, { create: false, id: 'loan', rate: 6 })],
    ['change the payment', (b) => upsertDebt(b, { create: false, id: 'loan', minPayment: 0 })],
    ['set an interest-free period', (b) => upsertDebt(b, { create: false, id: 'loan', interestFreeUntil: M })],
    ['delete the debt', (b) => deleteDebt(b, { id: 'loan' })],
  ];
  it.each(WRITES)('refuses to %s, and allows it when nothing waits', (_name, build) => {
    expect(write(held(), build)).toThrow(refusal);
    expect(write(held(false), build)).not.toThrow();
    // With the automation off nothing is asked.
    expect(write({ ...held(), automationEnabled: false }, build)).not.toThrow();
  });

  it('refuses a serial mortgage\'s type, term or past rates while its payment waits', () => {
    const mortgage = (followsLoan?: true) => {
      const b = fullFixture();
      b.homeowner = { ...b.homeowner!, loanType: 'serial' };
      b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'f1' ? { ...e, destinationKind: 'mortgage' as const, followsLoan, lastPostedMonth: addMonthsKey(M, -3) } : e));
      runMonthlyWork(b, M);
      return b;
    };
    const set = (fields: Parameters<typeof updateCurrentMortgage>[1]) => (b: ExportPayload) => updateCurrentMortgage(b, fields, M);
    const past = set({ rateHistory: [{ ratePct: 3, until: addMonthsKey(M, -2) }] });
    for (const change of [set({ loanType: 'annuity' }), set({ termYears: 9, termMonths: 0 }), past]) {
      expect(write(mortgage(true), change)).toThrow(/the mortgage waits for an answer/);
    }
    // A fixed amount does not depend on the type or the term.
    expect(write(mortgage(), set({ termYears: 9, termMonths: 0 }))).not.toThrow();
    expect(write(mortgage(), past)).toThrow(/the mortgage waits for an answer/);
  });

  it('allows a new payment that follows the loan while a fixed one waits, with the same result', () => {
    const waiting = () => {
      const b = fullFixture();
      b.homeowner = { ...b.homeowner!, loanType: 'serial' };
      b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'f1' ? { ...e, amount: 40_000, destinationKind: 'mortgage' as const, lastPostedMonth: addMonthsKey(M, -3) } : e));
      runMonthlyWork(b, M);
      return b;
    };
    const add = (b: ExportPayload) => addFixedExpense(b, { id: 'new', name: 'New', followsLoan: true, type: 'fixed', destinationKind: 'mortgage' }, M);
    expect(write(waiting(), add)).not.toThrow();
    const [plain, added] = [waiting(), waiting()];
    add(added);
    for (const b of [plain, added]) answerCatchUp(b, { all: true, choice: 'all' }, M);
    expect(plain.assets.houseDebt).not.toBe(waiting().assets.houseDebt);
    expect(added.assets.houseDebt).toBe(plain.assets.houseDebt);
    expect(added.homeowner).toEqual(plain.homeowner);
    expect(added.fixedExpenses.find((e) => e.id === 'f1')!.amount).toBe(40_000);
  });

  it('allows a name, a new expense, another loan and the answer itself', () => {
    expect(write(held(), (b) => updateFixedExpense(b, { id: 'steady', name: 'Bank' }, M))).not.toThrow();
    expect(write(held(), (b) => upsertDebt(b, { create: false, id: 'loan', name: 'Bank' }))).not.toThrow();
    expect(write(held(), (b) => addFixedExpense(b, { id: 'new', name: 'New', amount: 100, type: 'fixed', destinationKind: 'debt', debtId: 'loan' }, M))).not.toThrow();
    expect(write(held(), (b) => updateFixedExpense(b, { id: 'away', amount: 900 }, M))).not.toThrow();
    expect(write(held(), (b) => upsertDebt(b, { create: false, id: 'other', balance: 1 }))).not.toThrow();
  });

  it('allows linking a card to its bank account, whose rows then set the balance', () => {
    const b = held();
    b.debts = b.debts!.map((d) => (d.id === 'loan' ? { ...d, type: 'credit_card' as const, revolving: true, rate: 0, minPayment: 0 } : d));
    b.dailyTransactions = [...b.dailyTransactions,
      { id: 'eb-cccc3333-c1', date: `${M}-02`, description: 'Kiwi', amount: 300, kind: 'expense', account: 'cccc3333:card', accountType: 'CARD' }];
    expect(monthlyWorkStatus(b, M).questions.catchUps.map((q) => q.ruleId)).toEqual(['late']);
    expect(write(structuredClone(b), (x) => upsertDebt(x, { create: false, id: 'loan', bankAccount: 'cccc3333:card' }))).not.toThrow();
    // The balance typed on a card without a link still counts.
    expect(write(b, (x) => upsertDebt(x, { create: false, id: 'loan', balance: 1 }))).toThrow(refusal);
  });

  it('a co-owner change counts on the mortgage only for a payment of my share', () => {
    const mortgage = (scope?: 'myShare') => {
      const b = fullFixture();
      b.assets.coOwners = [{ id: 'co', name: 'Co', ownershipPct: 50 }];
      b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'f1'
        ? { ...e, destinationKind: 'mortgage' as const, mortgagePaymentScope: scope, lastPostedMonth: addMonthsKey(M, -3) } : e));
      runMonthlyWork(b, M);
      return b;
    };
    const change = (b: ExportPayload) => { b.assets = { ...b.assets, coOwners: [{ id: 'co', name: 'Co', ownershipPct: 30 }] }; };
    expect(write(mortgage('myShare'), change)).toThrow(/the mortgage waits for an answer/);
    expect(write(mortgage(), change)).not.toThrow();
  });
});

describe('assertPostingsSettled (mortgage, housing mode, BSU)', () => {
  /** The fixture with its mortgage expense paying the loan, last posted `back` months before M. */
  function mortgageDue(back: number): ExportPayload {
    const b = fullFixture();
    b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'f1' ? { ...e, destinationKind: 'mortgage' as const, lastPostedMonth: addMonthsKey(M, -back) } : e));
    return b;
  }
  const mortgage = (b: ExportPayload, fields: object) => () => assertPostingsSettled(b, fields, MORTGAGE_POSTING_FIELDS, 'any', M);

  it('a due posting blocks the mortgage balance, its date and rate, not the other fields', () => {
    const b = mortgageDue(1);
    for (const field of MORTGAGE_POSTING_FIELDS) expect(mortgage(b, { [field]: 1 })).toThrow(/call monthly_work action run first/);
    // The loan type and term size a payment only while an expense follows the loan.
    expect(mortgagePostingFields(b)).toEqual(MORTGAGE_POSTING_FIELDS);
    b.fixedExpenses = [...b.fixedExpenses, { id: 'x', name: 'L', amount: 1, destinationKind: 'mortgage', followsLoan: true }];
    expect(mortgagePostingFields(b)).toContain('termYears');
    expect(mortgage(b, { termingebyr: 70, originalLoanAmount: 1, accountLabel: 'x' })).not.toThrow();
    runMonthlyWork(b, M);
    expect(mortgage(b, { balance: 1 })).not.toThrow();
  });

  it('any catch-up blocks the mortgage until answered (the rate and balance size the waiting postings)', () => {
    const other = due(3);
    runMonthlyWork(other, M);
    expect(mortgage(other, { rente: 6.5 })).toThrow(/monthly_work action answer_catch_up/);
    const b = mortgageDue(3);
    runMonthlyWork(b, M);
    expect(mortgage(b, { balance: 1 })).toThrow(/monthly_work action run and monthly_work action answer_catch_up/);
    answerCatchUp(b, { ruleId: 'f1', choice: 'one' }, M);
    expect(mortgage(b, { balance: 1 })).not.toThrow();
  });

  it('the housing mode and the BSU mark wait for any catch-up', () => {
    const b = due(3);
    runMonthlyWork(b, M);
    expect(() => assertPostingsSettled(b, { housingMode: 'first_buyer' }, ['housingMode'], 'any', M)).toThrow(/monthly_work action answer_catch_up/);
    expect(() => assertPostingsSettled(b, { bsuUsed: true }, ['bsuUsed'], 'any', M)).toThrow(/monthly_work action answer_catch_up/);
  });
});

describe('assertSettingsSettled (settings that change what posts)', () => {
  /** What the settings tools do: build on the blob, then check against the blob before. */
  const write = (b: ExportPayload, build: (blob: ExportPayload) => FieldChange[]) => () => {
    const before = structuredClone(b);
    const changes = build(b);
    assertSettingsSettled(before, changes, M);
  };

  it('a due posting blocks the settings that change net income, the savings target or the switch, not the others', () => {
    const b = due(1);
    expect(write(structuredClone(b), (x) => updateSettings(x, { region: 'generic' }))).toThrow(/region can only change .* call monthly_work action run first/);
    expect(write(structuredClone(b), (x) => updateSettings(x, { automationEnabled: false }))).toThrow(/automationEnabled/);
    expect(write(structuredClone(b), (x) => updateAssumptions(x, { savingsTargetPercent: 30 }))).toThrow(/savingsTargetPercent/);
    expect(write(structuredClone(b), (x) => updateAssumptions(x, { restoreDefaults: true }))).toThrow(/savingsTargetPercent/);
    expect(write(structuredClone(b), (x) => updateEmployerCost(x, { feriepengesatsPct: 10.2 }, SOLVED))).toThrow(/feriepengesatsPct/);
    expect(write(structuredClone(b), (x) => updateSettings(x, { lang: 'en', displayCurrency: 'USD', nokToUsd: 0.1 }))).not.toThrow();
    expect(write(structuredClone(b), (x) => updateAssumptions(x, { growthReturnRate: 8 }))).not.toThrow();
    expect(write(structuredClone(b), (x) => updateEmployerCost(x, { overheadAnnual: 1, salaryOverride: 1 }, SOLVED))).not.toThrow();
    // A value given but unchanged is no change.
    expect(write(structuredClone(b), (x) => updateSettings(x, { region: 'no' }))).not.toThrow();
    runMonthlyWork(b, M);
    expect(write(b, (x) => updateSettings(x, { region: 'generic', customTaxRatePct: 25 }))).not.toThrow();
  });

  it('any catch-up blocks them until it is answered', () => {
    const b = due(3);
    runMonthlyWork(b, M);
    expect(write(structuredClone(b), (x) => updateAssumptions(x, { savingsTargetPercent: 30 }))).toThrow(/monthly_work action run and monthly_work action answer_catch_up/);
    answerCatchUp(b, { ruleId: 's1', choice: 'one' }, M);
    expect(write(b, (x) => updateAssumptions(x, { savingsTargetPercent: 30 }))).not.toThrow();
  });

  it('turning automation on is allowed while off, posts nothing, and the months missed come back as the app asks them', () => {
    const b = { ...due(3), automationEnabled: false };
    b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'f1' ? { ...e, destinationKind: 'mortgage' as const, lastPostedMonth: addMonthsKey(M, -1) } : e));
    const before = structuredClone(b);
    expect(write(b, (x) => updateSettings(x, { automationEnabled: true }))).not.toThrow();
    expect({ ...b, automationEnabled: false }).toEqual(before);
    // As the app's effect on the switch: one-month rules post, longer ones wait as a question.
    const { rules, state } = automationInputs(b, M);
    const app = planMonthlyRun(rules, state, M, true);
    const { summary } = runMonthlyWork(b, M);
    expect(summary.postings.map((p) => p.ruleId)).toEqual(app.immediate.map((p) => p.rule.id));
    expect(summary.postings.map((p) => p.ruleId)).toEqual(['f1']);
    expect(summary.pendingQuestions.catchUps.map((q) => q.ruleId)).toEqual(['s1']);
    expect(b.assets.bufferAccount).toBe(before.assets.bufferAccount);
  });
});
