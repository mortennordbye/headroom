import { describe, it, expect } from 'vitest';
import { deepEqual, changedKeys, revertChange } from './revert.js';

const tx = (id, amount, category = 'groceries') => ({ id, date: '2026-06-01', description: id, amount, category });
/** Undo a change to one key: before → after was saved, current is the state now. */
const undoKey = (key, before, after, current) =>
  revertChange({ [key]: current }, { [key]: after }, before === undefined ? {} : { [key]: before }, [key]);

describe('deepEqual', () => {
  it('ignores object key order and undefined fields', () => {
    expect(deepEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(deepEqual({ a: 1, x: undefined }, { a: 1 })).toBe(true);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual({ a: 1 }, { a: '1' })).toBe(false);
    expect(deepEqual({ a: null }, { a: undefined })).toBe(false);
  });
});

describe('changedKeys', () => {
  it('lists the top-level keys that differ, including added and removed ones', () => {
    expect(changedKeys({ income: 1, aiContext: 'x', old: 1 }, { income: 2, aiContext: 'x', profile: {} }).sort())
      .toEqual(['income', 'old', 'profile']);
  });

  it('treats a missing previous blob as empty', () => {
    expect(changedKeys(null, { income: 1 })).toEqual(['income']);
  });
});

describe('revertChange', () => {
  it('restores a scalar that nothing touched since, leaving other keys alone', () => {
    const r = revertChange({ income: 2, other: 1 }, { income: 2, other: 0 }, { income: 1, other: 0 }, ['income']);
    expect(r).toEqual({ blob: { income: 1, other: 1 }, skipped: [] });
  });

  it('removes a key the change added', () => {
    expect(undoKey('aiContext', undefined, 'note', 'note').blob).toEqual({});
  });

  it('never brings back the old mortgage balance copies a migrated blob dropped', () => {
    // The migration save dropped the copies; the balance was later set to 2 400 000.
    const before = { assets: { houseDebt: 2_500_000 }, homeowner: { currentMortgageBalance: 2_500_000, rente: 5 }, transition: { currentMortgageBalance: 2_500_000 } };
    const after = { assets: { houseDebt: 2_500_000 }, homeowner: { rente: 5 }, transition: {} };
    const current = { assets: { houseDebt: 2_400_000 }, homeowner: { rente: 5 }, transition: {} };
    const r = revertChange(current, after, before, changedKeys(before, after));
    expect(r.blob).toEqual(current);
  });

  it('undoes a balance edit saved before the copies were dropped, through assets', () => {
    const before = { assets: { houseDebt: 2_500_000 }, homeowner: { currentMortgageBalance: 2_500_000, rente: 5 }, transition: { currentMortgageBalance: 2_500_000 } };
    const after = { assets: { houseDebt: 2_400_000 }, homeowner: { currentMortgageBalance: 2_400_000, rente: 5 }, transition: { currentMortgageBalance: 2_400_000 } };
    const current = { assets: { houseDebt: 2_400_000 }, homeowner: { rente: 5 }, transition: {} };
    const r = revertChange(current, after, before, changedKeys(before, after));
    expect(r.blob).toEqual({ assets: { houseDebt: 2_500_000 }, homeowner: { rente: 5 }, transition: {} });
  });

  it('still refuses when the balance changed again since an old edit', () => {
    const before = { assets: { houseDebt: 2_500_000 }, homeowner: { currentMortgageBalance: 2_500_000 } };
    const after = { assets: { houseDebt: 2_400_000 }, homeowner: { currentMortgageBalance: 2_400_000 } };
    const current = { assets: { houseDebt: 2_300_000 }, homeowner: {} };
    expect(revertChange(current, after, before, changedKeys(before, after)).conflicts).toEqual(['assets.houseDebt']);
  });

  it('undoes an old edit to the balance shown that left the hidden assets copy unchanged', () => {
    // Drifted old data: homeowner mode showed the homeowner copy, and only that copy changed.
    const before = { housingMode: 'homeowner', assets: { houseDebt: 2_310_000 }, homeowner: { currentMortgageBalance: 2_270_000, currentMortgageBalanceAsOf: '2026-01' } };
    const after = { housingMode: 'homeowner', assets: { houseDebt: 2_310_000 }, homeowner: { currentMortgageBalance: 2_250_000, currentMortgageBalanceAsOf: '2026-04' } };
    const current = { housingMode: 'homeowner', assets: { houseDebt: 2_250_000 }, homeowner: { currentMortgageBalanceAsOf: '2026-04' } };
    expect(revertChange(current, after, before, changedKeys(before, after)).blob).toEqual(
      { housingMode: 'homeowner', assets: { houseDebt: 2_270_000 }, homeowner: { currentMortgageBalanceAsOf: '2026-01' } },
    );
  });

  it('treats an edit to the hidden assets copy as no change', () => {
    const before = { housingMode: 'homeowner', assets: { houseDebt: 2_310_000 }, homeowner: { currentMortgageBalance: 2_250_000, currentMortgageBalanceAsOf: '2026-04' } };
    const after = { housingMode: 'homeowner', assets: { houseDebt: 2_330_000 }, homeowner: { currentMortgageBalance: 2_250_000, currentMortgageBalanceAsOf: '2026-04' } };
    const current = { housingMode: 'homeowner', assets: { houseDebt: 2_250_000 }, homeowner: { currentMortgageBalanceAsOf: '2026-04' } };
    expect(revertChange(current, after, before, changedKeys(before, after)).blob).toEqual(current);
  });

  it('does not count a balance date only the load stamped as an edit', () => {
    // Undo of a restore: the restored revision had no date, the load after it stamped one.
    const before = { housingMode: 'homeowner', assets: { houseDebt: 1_800_000 }, homeowner: { currentMortgageBalanceAsOf: '2026-06' } };
    const after = { housingMode: 'homeowner', assets: { houseDebt: 1_700_000 }, homeowner: { currentMortgageBalance: 1_700_000 } };
    const current = { housingMode: 'homeowner', assets: { houseDebt: 1_700_000 }, homeowner: { currentMortgageBalanceAsOf: '2026-10' } };
    expect(revertChange(current, after, before, changedKeys(before, after)).blob).toEqual(before);
  });

  it.each(['homeowner', 'first_buyer'])('keeps a balance date set since a revision that had none on either side (%s)', (housingMode) => {
    // The revision only added a transaction; the balance date was set afterwards.
    const before = { housingMode, homeowner: { rente: 5 }, dailyTransactions: [] };
    const after = { housingMode, homeowner: { rente: 5 }, dailyTransactions: [tx('t1', -100)] };
    const current = { housingMode, homeowner: { rente: 5, currentMortgageBalanceAsOf: '2026-03' }, dailyTransactions: [tx('t1', -100)] };
    expect(revertChange(current, after, before, changedKeys(before, after)).blob).toEqual(
      { housingMode, homeowner: { rente: 5, currentMortgageBalanceAsOf: '2026-03' }, dailyTransactions: [] },
    );
  });

  it('does not borrow the current balance date outside the owner modes', () => {
    // Undo of a restore in first_buyer mode: the load stamps no balance date there.
    const before = { housingMode: 'first_buyer', homeowner: { rente: 5, currentMortgageBalanceAsOf: '2026-01' } };
    const after = { housingMode: 'first_buyer', homeowner: { rente: 4 } };
    const current = { housingMode: 'first_buyer', homeowner: { rente: 4, currentMortgageBalanceAsOf: '2026-03' } };
    expect(revertChange(current, after, before, changedKeys(before, after)).conflicts).toEqual(['homeowner.currentMortgageBalanceAsOf']);
  });

  it('does not count a loan term date only the load stamped as an edit', () => {
    // Undo of a restore of a revision saved before the term had an entry month.
    const before = { homeowner: { nedbetalingstid: 20, nedbetalingstidAsOf: '2026-01', rente: 5 } };
    const after = { homeowner: { nedbetalingstid: 22, rente: 5 } };
    const current = { homeowner: { nedbetalingstid: 22, nedbetalingstidAsOf: '2026-10', rente: 5 } };
    expect(revertChange(current, after, before, changedKeys(before, after)).blob).toEqual(before);
  });

  it('migrates a blob that was never migrated, undoing through assets', () => {
    const before = { housingMode: 'homeowner', homeowner: { currentMortgageBalance: 1, currentMortgageBalanceAsOf: '2026-01' } };
    const after = { housingMode: 'homeowner', homeowner: { currentMortgageBalance: 2, currentMortgageBalanceAsOf: '2026-01' } };
    expect(revertChange(after, after, before, ['homeowner']).blob).toEqual(
      { housingMode: 'homeowner', assets: { houseDebt: 1 }, homeowner: { currentMortgageBalanceAsOf: '2026-01' } },
    );
  });

  it('refuses when the value changed again since', () => {
    const r = undoKey('income', 1, 2, 3);
    expect(r.conflicts).toEqual(['income']);
    expect(r.blob).toBeUndefined();
  });

  it('refuses when the value was deleted since, instead of rebuilding part of it', () => {
    expect(undoKey('profile', { name: 'A', city: 'B' }, { name: 'A' }, undefined).conflicts).toEqual(['profile']);
  });

  it('undoes one transaction edit while keeping rows a later bank sync added', () => {
    const r = undoKey('dailyTransactions', [tx('t1', 100), tx('t2', 200)], [tx('t1', 100, 'dining'), tx('t2', 200)],
      [tx('t1', 100, 'dining'), tx('t2', 200), tx('eb-new', 50)]);
    expect(r.blob.dailyTransactions).toEqual([tx('t1', 100), tx('t2', 200), tx('eb-new', 50)]);
  });

  it('removes a row the change added and puts back a row it deleted, at its old position', () => {
    const before = [tx('t1', 1), tx('t2', 2), tx('t3', 3)];
    const after = [tx('t1', 1), tx('t3', 3), tx('t9', 9)];
    expect(undoKey('dailyTransactions', before, after, after).blob.dailyTransactions).toEqual(before);
    const r = undoKey('dailyTransactions', before, after, [...after, tx('eb-x', 5)]);
    expect(r.blob.dailyTransactions.map((t) => t.id)).toEqual(['t1', 't2', 't3', 'eb-x']);
  });

  it('conflicts on the specific row that was edited again', () => {
    const r = undoKey('dailyTransactions', [tx('t1', 100)], [tx('t1', 100, 'dining')], [tx('t1', 100, 'health')]);
    expect(r.conflicts).toEqual(['dailyTransactions[t1]']);
  });

  describe('a row the change edited', () => {
    const row = (over) => ({ id: 'a', date: '2026-01-01', description: 'x', amount: 100, ...over });
    const rows = (before, after, current, key = 'dailyTransactions') => undoKey(key, [before], [after], current);

    it('gets back only the fields that change wrote', () => {
      const r = rows(row(), row({ bank: 'A', accountNumber: '1' }), [row({ bank: 'A', accountNumber: '1', category: 'travel', categorySource: 'manual' })]);
      expect(r.blob.dailyTransactions).toEqual([row({ category: 'travel', categorySource: 'manual' })]);
    });

    it('conflicts when one of those fields changed again or was removed', () => {
      for (const accountNumber of ['2', undefined]) {
        expect(rows(row(), row({ bank: 'A', accountNumber: '1' }), [row({ bank: 'A', accountNumber })]).conflicts).toEqual(['dailyTransactions[a]']);
      }
    });

    it('loses what a sync stamped for an account it no longer has', () => {
      const filled = row({ account: 'k', bank: 'A', accountNumber: '1' });
      expect(rows(row(), filled, [{ ...filled, accountType: 'LOAN', accountName: 'Loan' }]).blob.dailyTransactions).toEqual([row()]);
      // The account stays: so does its type.
      const had = row({ account: 'k' });
      expect(rows(had, { ...had, bank: 'A' }, [{ ...had, bank: 'A', accountType: 'CARD' }]).blob.dailyTransactions).toEqual([{ ...had, accountType: 'CARD' }]);
    });

    it('stays deleted when it was deleted since, with the other rows undone', () => {
      const b = { ...row(), id: 'b' };
      const r = undoKey('dailyTransactions', [row(), b], [row({ bank: 'A' }), { ...b, bank: 'A' }], [{ ...b, bank: 'A' }]);
      expect(r).toEqual({ blob: { dailyTransactions: [b] }, skipped: ['a'] });
      // Every one is gone: nothing to undo.
      expect(undoKey('dailyTransactions', [row()], [row({ bank: 'A' })], []).conflicts).toEqual(['dailyTransactions[a]']);
    });

    it.each([
      ['dailyTransactions', { amount: 100 }, { amount: 110 }, { originalAmount: 10, originalCurrency: 'EUR' }],
      ['dailyTransactions', { category: 'dining' }, { category: 'travel' }, { categorySource: 'manual' }],
      ['dailyTransactions', { segment: 'outlay' }, { segment: 'oneOff' }, { kind: 'income' }],
      ['dailyTransactions', { segment: undefined }, { segment: 'outlay' }, { outlayRefund: { month: '2026-01', source: 'manual' } }],
      ['fixedExpenses', { destinationKind: 'debt', debtId: 'd1' }, { debtId: 'd2' }, { lastPostedMonth: '2026-02' }],
      ['fixedExpenses', { lastPostedMonth: '2026-01' }, { lastPostedMonth: '2026-02' }, { automationPaused: true }],
      ['savings', { mode: 'amount', amount: 5 }, { amount: 6 }, { mode: 'percent', percent: 10 }],
      ['savings', { savingsAccountId: 's1' }, { savingsAccountId: 's2' }, { postedAmount: 50 }],
      ['debts', { bankAccount: undefined, balance: 5 }, { bankAccount: 'k' }, { balance: 9 }],
      ['debts', { rate: 5 }, { rate: 6 }, { rateUnknown: true }],
      ['debts', { minPayment: 5 }, { minPayment: 6 }, { minPaymentUnknown: true }],
      ['salaries', { effectiveDate: '2026-01' }, { effectiveDate: '2026-02' }, { jobId: 'j2' }],
      ['bonuses', { type: 'other', jobId: undefined }, { jobId: 'j1' }, { type: 'commission' }],
      ['billedHours', { jobId: 'j1' }, { jobId: 'j2' }, { rate: 900 }],
      ['jobs', { startDate: '2026-01' }, { startDate: '2026-02' }, { endDate: '2026-02' }],
      ['dailyTransactions', { kind: 'expense' }, { kind: 'income' }, { category: 'income', categorySource: 'auto' }],
      ['dailyTransactions', { category: undefined }, { category: 'income' }, { kind: 'income' }],
      ['dailyTransactions', { description: 'Shop' }, { description: 'Hotel' }, { category: 'travel', categorySource: 'auto' }],
      ['dailyTransactions', { amount: 100 }, { amount: 110 }, { outlayRefund: { month: '2026-01', amount: 110, source: 'manual' } }],
      ['fixedExpenses', { amount: 20000 }, { amount: 10000 }, { mortgagePaymentScope: 'myShare' }],
      ['fixedExpenses', { mortgagePaymentScope: undefined }, { mortgagePaymentScope: 'myShare' }, { amount: 10000 }],
      ['fixedExpenses', { amount: 20000, lastPostedMonth: '2026-01' }, { amount: 10000 }, { lastPostedMonth: '2026-02' }],
      ['savings', { amount: 5, lastPostedMonth: '2026-01' }, { amount: 6 }, { lastPostedMonth: '2026-02', postedAmount: 6 }],
      ['debts', { rate: 5, balance: 100 }, { rate: 15 }, { balance: 95 }],
      ['debts', { type: 'student' }, { type: 'other' }, { interestFreeUntil: '2026-09' }],
      ['debts', { creditLimit: 5 }, { creditLimit: 6 }, { revolving: true }],
      ['debts', { rate: 5 }, { rate: 6 }, { revolving: true }],
      ['bonuses', { type: 'other' }, { type: 'commission' }, { includeInBudget: true }],
      ['residences', { purchasePrice: 5 }, { purchasePrice: 6 }, { jointDebtShare: 2 }],
      ['fixedExpenses', { amount: 20000 }, { amount: 10000 }, { followsLoan: true }],
      ['fixedExpenses', { mortgagePaymentScope: undefined }, { mortgagePaymentScope: 'myShare' }, { followsLoan: true }],
      ['fixedExpenses', { destinationKind: 'debt', debtId: 'd1' }, { debtId: 'd2' }, { followsLoan: true }],
      ['debts', { rate: 5 }, { rate: 6 }, { rateHistory: [{ ratePct: 4, until: '2026-01' }] }],
      ['debts', { rate: 5, rateHistory: undefined }, { rateHistory: [{ ratePct: 4, until: '2026-01' }] }, { rate: 6 }],
      ['debts', { loanType: undefined }, { loanType: 'serial' }, { rate: 6 }],
      ['debts', { loanType: undefined, balance: 100 }, { loanType: 'serial' }, { balance: 95 }],
      ['debts', { minPayment: 5 }, { minPayment: 6 }, { loanType: 'serial' }],
      ['debts', { minPayment: 5, loanType: 'serial' }, { minPayment: 6 }, { rate: 6 }],
      ['debts', { minPayment: 5, loanType: 'serial' }, { minPayment: 6 }, { balance: 95 }],
    ])('%s: does not split fields that belong together (%o)', (key, before, change, later) => {
      const b = { id: 'a', ...before };
      const a = { ...b, ...change };
      expect(undoKey(key, [b], [a], [{ ...a, ...later }]).conflicts).toEqual([`${key}[a]`]);
      expect(undoKey(key, [b], [a], [{ ...a, name: 'Renamed' }]).blob[key]).toEqual([{ ...b, name: 'Renamed' }]);
    });

    it('keeps a payment and a later balance apart on an annuity', () => {
      const b = { id: 'd', balance: 100, minPayment: 5 };
      expect(undoKey('debts', [b], [{ ...b, minPayment: 6 }], [{ ...b, minPayment: 6, balance: 95 }]).blob.debts).toEqual([{ ...b, balance: 95 }]);
    });

    it('looks at the fields the change wrote, not at fields that only share a group with them', () => {
      // category and segment both go with kind, not with each other.
      const b = { id: 'a', kind: 'expense', category: 'dining' };
      const a = { ...b, category: 'travel' };
      expect(undoKey('dailyTransactions', [b], [a], [{ ...a, segment: 'oneOff' }]).blob.dailyTransactions).toEqual([{ ...b, segment: 'oneOff' }]);
    });

    it('refuses when a row was deleted since in a list whose rows make one sum', () => {
      const debt = (id, balance) => ({ id, name: id, balance });
      expect(undoKey('debts', [debt('d1', 100_000), debt('d2', 50_000)], [debt('d1', 0), debt('d2', 150_000)], [debt('d1', 0), debt('d3', 150_000)]).conflicts)
        .toEqual(['debts[d2]']);
      const share = (id, percent) => ({ id, percent, destinationKind: 'portfolio' });
      expect(undoKey('savingsAllocations', [share('a', 60), share('b', 40)], [share('a', 50), share('b', 50)], [share('a', 50), share('c', 50)]).conflicts)
        .toEqual(['savingsAllocations[b]']);
    });

    it('is one value in a list with no known groups', () => {
      expect(rows({ id: 'a', x: 1 }, { id: 'a', x: 2 }, [{ id: 'a', x: 2, y: 1 }], 'secondHomeScenarios').conflicts).toEqual(['secondHomeScenarios[a]']);
    });

    it('keeps a posting whole: an expense deleted since blocks the undo of its loan balance', () => {
      const before = { fixedExpenses: [{ id: 'e', lastPostedMonth: '2026-01' }, { id: 'f', lastPostedMonth: '2026-01' }], debts: [{ id: 'd', balance: 100 }] };
      const after = { fixedExpenses: [{ id: 'e', lastPostedMonth: '2026-02' }, { id: 'f', lastPostedMonth: '2026-02' }], debts: [{ id: 'd', balance: 90 }] };
      const current = { fixedExpenses: [after.fixedExpenses[1]], debts: [{ id: 'd', balance: 90, name: 'Renamed' }] };
      expect(revertChange(current, after, before, ['fixedExpenses', 'debts']).conflicts).toEqual(['fixedExpenses[e]']);
      const renamed = { ...current, fixedExpenses: [{ ...after.fixedExpenses[0], name: 'New' }, after.fixedExpenses[1]] };
      expect(revertChange(renamed, after, before, ['fixedExpenses', 'debts']).blob).toEqual({
        fixedExpenses: [{ id: 'e', lastPostedMonth: '2026-01', name: 'New' }, before.fixedExpenses[1]], debts: [{ id: 'd', balance: 100, name: 'Renamed' }],
      });
    });
  });

  describe('the mortgage', () => {
    const undo = (before, change, later) => {
      const after = { ...before, ...change };
      return undoKey('homeowner', before, after, { ...after, ...later });
    };
    const prior = { year: 2026, amount: 90_000 };

    it.each([
      // The interest before the start month would count beside the whole year.
      ['a start month and the interest before it', { startDate: '2020-01' }, { startDate: '2026-09' }, { priorLoanInterest: prior }, 'priorLoanInterest'],
      ['a start month that was not known', {}, { startDate: '2026-09' }, { priorLoanInterest: prior }, 'priorLoanInterest'],
      ['a move and the interest before it', { rente: 5 }, { loanSince: '2026-06' }, { priorLoanInterest: prior }, 'priorLoanInterest'],
      // A move gives another loan: what is said of the new one does not fit the old, and the other way round.
      ['a move and a later rate', { rente: 5 }, { loanSince: '2026-06' }, { rente: 4 }, 'rente'],
      ['a move and a later past rate', { rente: 5 }, { loanSince: '2026-06' }, { rateHistory: [{ ratePct: 6, until: '2026-07' }] }, 'rateHistory'],
      ['a move and a later loan type', { rente: 5 }, { loanSince: '2026-06' }, { loanType: 'serial' }, 'loanType'],
      ['a rate and a later move to a loan at the same rate', { rente: 5 }, { rente: 4 }, { loanSince: '2026-06' }, 'loanSince'],
    ])('does not split %s', (_what, before, change, later, path) => {
      expect(undo(before, change, later).conflicts).toEqual([`homeowner.${path}`]);
    });

    it('still undoes one field beside a later edit of another', () => {
      expect(undo({ startDate: '2020-01', rente: 5 }, { startDate: '2026-09' }, { rente: 4 }).blob.homeowner).toEqual({ startDate: '2020-01', rente: 4 });
      expect(undo({ rente: 5 }, { startDate: '2026-09', priorLoanInterest: prior }, { accountLabel: 'x' }).blob.homeowner).toEqual({ rente: 5, accountLabel: 'x' });
    });
  });

  describe('an expense that follows a serial loan', () => {
    const follower = (over) => ({ id: 'e', destinationKind: 'mortgage', amount: 9, followsLoan: true, ...over });
    const fixed = (over) => { const e = follower(over); delete e.followsLoan; return e; };
    const undoBlob = (before, after, current) => revertChange(current, after, before, changedKeys(before, after));

    it.each([
      ['the mortgage', { homeowner: {} }, { homeowner: { loanType: 'serial' } }, {}],
      ['a debt', { debts: [{ id: 'd' }] }, { debts: [{ id: 'd', loanType: 'serial' }] }, { destinationKind: 'debt', debtId: 'd' }],
      ['a debt that was added', { debts: [] }, { debts: [{ id: 'd', loanType: 'serial' }] }, { destinationKind: 'debt', debtId: 'd' }],
    ])('blocks the undo that would make %s no serial loan', (_what, before, after, over) => {
      expect(undoBlob({ ...before, fixedExpenses: [fixed(over)] }, { ...after, fixedExpenses: [fixed(over)] }, { ...after, fixedExpenses: [follower(over)] }).conflicts)
        .toEqual(['fixedExpenses[e].followsLoan']);
      // A fixed amount does not: the loan alone goes back.
      expect(undoBlob({ ...before, fixedExpenses: [] }, { ...after, fixedExpenses: [] }, { ...after, fixedExpenses: [fixed(over)] }).blob).toEqual({ ...before, fixedExpenses: [fixed(over)] });
    });

    it('does not come back on a loan that is an annuity now', () => {
      const [on, off] = [[follower()], [fixed()]];
      expect(undoBlob({ homeowner: { loanType: 'serial' }, fixedExpenses: on }, { homeowner: { loanType: 'serial' }, fixedExpenses: off }, { homeowner: { loanType: 'annuity' }, fixedExpenses: off }).conflicts)
        .toEqual(['homeowner.loanType']);
      const debt = (loanType) => [{ id: 'd', loanType }];
      const over = { destinationKind: 'debt', debtId: 'd' };
      expect(undoBlob({ debts: debt('serial'), fixedExpenses: [follower(over)] }, { debts: debt('serial'), fixedExpenses: [fixed(over)] }, { debts: debt('annuity'), fixedExpenses: [fixed(over)] }).conflicts)
        .toEqual(['debts[d].loanType']);
    });

    it('blocks the undo of a rate that its amount was worked out at since', () => {
      const e = [follower({ amount: 12 })];
      const [before, after] = [5, 4].map((rente) => ({ homeowner: { loanType: 'serial', rente }, assets: { houseDebt: 100 }, fixedExpenses: e }));
      expect(undoBlob(before, after, { ...after, fixedExpenses: [follower({ amount: 11, lastPostedMonth: '2026-02' })] }).conflicts).toEqual(['fixedExpenses[e].amount']);
      // The loan became an annuity since, and the expense got that payment as a fixed amount.
      expect(undoBlob(before, after, { ...after, homeowner: { rente: 4, loanType: 'annuity' }, fixedExpenses: [fixed({ amount: 8 })] }).conflicts).toEqual(['fixedExpenses[e].followsLoan']);
      // The amount is still the one from before the change.
      expect(undoBlob(before, after, { ...after, fixedExpenses: [follower({ amount: 12, name: 'New' })] }).blob.homeowner.rente).toBe(5);
    });

    it('comes back with the loan type when one change took both', () => {
      const before = { homeowner: { loanType: 'serial', rente: 5 }, fixedExpenses: [follower({ amount: 12 })] };
      const after = { homeowner: { loanType: 'annuity', rente: 5 }, fixedExpenses: [fixed({ amount: 10 })] };
      const now = { homeowner: { ...after.homeowner, accountLabel: 'x' }, fixedExpenses: [{ ...after.fixedExpenses[0], name: 'New' }] };
      expect(undoBlob(before, after, now).blob).toEqual({ homeowner: { ...before.homeowner, accountLabel: 'x' }, fixedExpenses: [{ ...before.fixedExpenses[0], name: 'New' }] });
      expect(undoBlob(before, after, { ...now, fixedExpenses: [{ ...now.fixedExpenses[0], amount: 11 }] }).conflicts).toEqual(['fixedExpenses[e]']);
    });
  });

  it('never merges rows by id when ids repeat: whole-value or conflict', () => {
    const dupBefore = [{ id: 'x', a: 1 }, { id: 'x', a: 2 }];
    const after = [{ id: 'x', a: 1 }];
    // A later row was added, so the value isn't the saved one: no per-id merge on duplicates.
    expect(undoKey('rows', dupBefore, after, [...after, { id: 'z' }]).conflicts).toEqual(['rows']);
    // Unchanged since: the whole earlier value (both duplicates) comes back.
    expect(undoKey('rows', dupBefore, after, after).blob.rows).toEqual(dupBefore);
  });

  it('merges a set of ids per element (deletedBankIds after a later delete)', () => {
    const r = undoKey('deletedBankIds', ['eb-a'], ['eb-a', 'eb-b'], ['eb-a', 'eb-b', 'eb-c']);
    expect(r.blob.deletedBankIds).toEqual(['eb-a', 'eb-c']);
    expect(undoKey('deletedBankIds', ['eb-a'], ['eb-a', 'eb-b'], ['eb-a']).conflicts).toEqual(['deletedBankIds[eb-b]']);
  });

  it('merges plain objects per field', () => {
    const r = undoKey('monthlyIncomes', { '2026-06': 60000 }, { '2026-06': 61000 }, { '2026-06': 61000, '2026-07': 59000 });
    expect(r.blob.monthlyIncomes).toEqual({ '2026-06': 60000, '2026-07': 59000 });
  });

  it('keeps null distinct from absent', () => {
    const r = undoKey('employerSalaryOverride', null, 800000, 800000);
    expect(r.blob).toEqual({ employerSalaryOverride: null });
  });

  it('undoing an undo re-applies the change', () => {
    const first = undoKey('income', 1, 2, 2).blob; // undo: back to 1
    expect(revertChange(first, first, { income: 2 }, ['income']).blob).toEqual({ income: 2 });
  });

  it('is all-or-nothing across keys', () => {
    const r = revertChange(
      { income: 2, aiContext: 'changed again' },
      { income: 2, aiContext: 'mine' },
      { income: 1, aiContext: '' },
      ['income', 'aiContext'],
    );
    expect(r.conflicts).toEqual(['aiContext']);
  });
});
