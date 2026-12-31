// Data-safety tests for mcp/restMutations.ts (pure, no server): each builder
// changes only its own slice (plus the documented bank-row bookkeeping) and
// mirrors what the app's UI writes.

import { describe, it, expect } from 'vitest';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture, topLevelKeys } from './fixture';
import { balanceAgesOf, mortgage, netWorth, settings, spendingAnalysis } from './derive';
import { DEFAULT_BOLIG_ASSUMPTIONS, DEFAULT_SECOND_HOME_SCENARIO } from '../src/lib/secondHome';
import {
  addResidence, updateResidence, deleteResidence, completeMove,
  addSecondHomeScenario, updateSecondHomeScenario, deleteSecondHomeScenario,
  updateBorrowingCheck, refinancingNote,
  addTransactionTemplate, updateTransactionTemplate, deleteTransactionTemplate,
  setTransactionsCategory, deleteTransactions, removeAccountData, dismissSuggestion, confirmBalances, setReminder, recategorizeTransactions, showTipsAgain,
} from './restMutations';

/** Apply `build` to a fresh fixture; assert every key outside `touched` is unchanged. */
function only(touched: string[], build: (b: ExportPayload) => unknown): ExportPayload {
  const before = fullFixture();
  const blob = fullFixture();
  build(blob);
  for (const key of new Set([...topLevelKeys(), ...Object.keys(blob)])) {
    if (touched.includes(key)) continue;
    expect(blob[key as keyof ExportPayload], `field "${key}" must not change`).toEqual(before[key as keyof ExportPayload]);
  }
  return blob;
}

describe('residences', () => {
  it('add mirrors the editor: defaults, trimmed text, normalized dates, current home', () => {
    const blob = only(['residences'], (b) => addResidence(b, {
      address: '  Lillegata 2 ', postalCode: ' 0575 ', moveInDate: '1.7.2024', notes: '  ', purchasePrice: 4100000,
    }, 'res-x'));
    expect(blob.residences?.at(-1)).toEqual({
      id: 'res-x', address: 'Lillegata 2', propertyType: 'selveier', dwellingType: 'leilighet', purchasePrice: 4100000,
      postalCode: '0575', moveInDate: '2024-07-01', moveOutDate: null, salePrice: null,
    });
  });

  it('update keeps the other fields, null clears, a move-out keeps the sale price, and clearing it drops the price', () => {
    let blob = only(['residences'], (b) => updateResidence(b, { id: 'r1', moveOutDate: '2024-09', salePrice: 4500000, purchasePrice: null }));
    expect(blob.residences?.[0]).toEqual({
      id: 'r1', address: 'Storgata 1', propertyType: 'selveier', dwellingType: 'leilighet', moveInDate: '2020-01', moveOutDate: '2024-09', salePrice: 4500000,
    });
    blob = fullFixture();
    updateResidence(blob, { id: 'r1', moveOutDate: '2024-09', salePrice: 4500000 });
    updateResidence(blob, { id: 'r1', moveOutDate: null });
    expect(blob.residences?.[0]).toMatchObject({ moveOutDate: null, salePrice: null });
  });

  it('refuses a sale price without a move-out date, and accepts one when the move-out is already stored', () => {
    expect(() => addResidence(fullFixture(), { address: 'Lillegata 2', salePrice: 5000000 })).toThrow(/salePrice needs a moveOutDate/);
    expect(() => updateResidence(fullFixture(), { id: 'r1', salePrice: 4500000 })).toThrow(/salePrice needs a moveOutDate/);
    expect(() => updateResidence(fullFixture(), { id: 'r1', moveOutDate: null, salePrice: 4500000 })).toThrow(/salePrice needs a moveOutDate/);
    expect(() => updateResidence(fullFixture(), { id: 'r1', salePrice: null })).not.toThrow();
    const blob = fullFixture();
    updateResidence(blob, { id: 'r1', moveOutDate: '2024-09' });
    updateResidence(blob, { id: 'r1', salePrice: 4500000 });
    expect(blob.residences?.[0]).toMatchObject({ moveOutDate: '2024-09', salePrice: 4500000 });
  });

  it('refuses a blank address, a bad date, a negative number, an unknown id and an empty update', () => {
    expect(() => addResidence(fullFixture(), { address: '  ' })).toThrow(/address/);
    expect(() => addResidence(fullFixture(), { address: 'A', moveInDate: '2024-13' })).toThrow(/moveInDate/);
    expect(() => addResidence(fullFixture(), { address: 'A', sizeSqm: -1 })).toThrow(/sizeSqm/);
    expect(() => updateResidence(fullFixture(), { id: 'nope', address: 'A' })).toThrow(/no residence/);
    expect(() => updateResidence(fullFixture(), { id: 'r1' })).toThrow(/no residence fields/);
  });

  it('delete removes only that residence', () => {
    const blob = only(['residences'], (b) => deleteResidence(b, { id: 'r1' }));
    expect(blob.residences).toEqual([]);
    expect(() => deleteResidence(fullFixture(), { id: 'nope' })).toThrow();
  });
});

describe('completeMove', () => {
  const ARGS = { moveOutDate: '2026-05-31', salePrice: 4_100_000, address: 'Testveien 5', purchasePrice: 5_300_000, loanAmount: 3_400_000 };
  const moving = (): ExportPayload => ({ ...fullFixture(), housingMode: 'transitioning' });

  it('changes only the slices of the current home, and only the asset fields of the home', () => {
    let changed: string[] = [];
    const blob = only(['residences', 'assets', 'transition', 'homeowner', 'housingMode'], (b) => {
      b.housingMode = 'transitioning';
      changed = completeMove(b, ARGS, '2026-06').changes.map((c) => c.field);
    });
    expect(blob.residences).toEqual([
      { id: expect.stringMatching(/^res-/), address: 'Testveien 5', purchasePrice: 5_300_000, moveInDate: '2026-05-31', moveOutDate: null },
      { ...fullFixture().residences![0], moveOutDate: '2026-05-31', salePrice: 4_100_000 },
    ]);
    expect(blob.assets).toEqual({ ...fullFixture().assets, houseValue: 5_300_000, houseDebt: 3_400_000 });
    expect(blob.transition?.currentHouseValue).toBe(5_300_000);
    expect(blob.homeowner).toMatchObject({ originalLoanAmount: 3_400_000, loanSince: '2026-06', startDate: '2026-05' });
    expect(blob.homeowner).not.toHaveProperty('notifiedRate');
    expect(blob.housingMode).toBe('homeowner');
    expect(changed).toEqual(expect.arrayContaining(['residences[r1].moveOutDate', 'residences[r1].salePrice', 'assets.houseValue', 'assets.houseDebt', 'housingMode']));
  });

  it('reports net worth before and after, and what to move to or from savings', () => {
    const blob = moving();
    const before = netWorth(blob, '2026-06');
    const { report } = completeMove(blob, ARGS, '2026-06');
    expect(report.netWorth).toEqual({ before: Math.round(before), after: Math.round(netWorth(blob, '2026-06')) });
    // 4.1m - 61 500 agent - 32 000 costs - 2.5m loan + 3.4m new loan - 5.3m price.
    expect(report.savingsAdjustment).toBe(-393_500);
    expect(completeMove(moving(), { ...ARGS, salePrice: null }, '2026-06').report.savingsAdjustment).toBeNull();
  });

  it('stores and reports the interest on the old loan, worked out or as given', () => {
    const blob = moving();
    const { report } = completeMove(blob, ARGS, '2026-06');
    expect(report.priorLoanInterest).toBeGreaterThan(0);
    expect(blob.homeowner?.priorLoanInterest).toEqual({ year: 2026, amount: report.priorLoanInterest });
    const typed = moving();
    expect(completeMove(typed, { ...ARGS, priorLoanInterest: 12_345 }, '2026-06').report.priorLoanInterest).toBe(12_345);
    // The deduction has it in the year of the move, not in the next year.
    const deducted = (month: string) => mortgage(typed, month).status!.annualTaxDeduction;
    const without = { ...typed, homeowner: { ...typed.homeowner!, priorLoanInterest: undefined } };
    expect(deducted('2026-06') - mortgage(without, '2026-06').status!.annualTaxDeduction).toBeCloseTo(12_345 * 0.22, 6);
    expect(deducted('2027-01')).toBe(mortgage(without, '2027-01').status!.annualTaxDeduction);
    expect(mortgage(typed, '2026-06').currentLoan).toMatchObject({ priorLoanInterest: 12_345 });
    expect(mortgage(without, '2026-06').currentLoan).toMatchObject({ priorLoanInterest: null });
    expect(mortgage(typed, '2027-01').currentLoan).not.toHaveProperty('priorLoanInterest');
  });

  it('asks for soldId when several homes are open', () => {
    const blob = moving();
    blob.residences!.push({ id: 'cabin', address: 'Fjellveien 9', dwellingType: 'hytte', moveInDate: '2022-01', moveOutDate: null });
    expect(() => completeMove(blob, ARGS, '2026-06')).toThrow(/soldId/);
  });

  it('refuses a repeat, also after the mode is switched back, and any other mode', () => {
    const blob = moving();
    completeMove(blob, ARGS, '2026-06');
    expect(() => completeMove(blob, ARGS, '2026-06')).toThrow(/transitioning/);
    blob.housingMode = 'transitioning';
    const before = structuredClone(blob);
    expect(() => completeMove(blob, ARGS, '2026-06')).toThrow(/already recorded/);
    expect(blob).toEqual(before);
  });
});

describe('second-home scenarios', () => {
  it('add uses the panel defaults: «Scenario n», policy rate + 2 rounded, the house growth rate', () => {
    const blob = only(['secondHomeScenarios'], (b) => addSecondHomeScenario(b, {}, 4.25, 'sh-x'));
    expect(blob.secondHomeScenarios?.at(-1)).toEqual({
      ...DEFAULT_SECOND_HOME_SCENARIO, id: 'sh-x', name: 'Scenario 2', mortgageRatePct: 6.3, annualAppreciationPct: 3,
    });
  });

  it('add without a policy rate keeps the default rate; given fields win', () => {
    const blob = fullFixture();
    addSecondHomeScenario(blob, { name: 'Hytte', purchasePrice: 2000000, equityShare: 1.4, arvPostalCode: '05-75x9' }, null, 'sh-y');
    expect(blob.secondHomeScenarios?.at(-1)).toMatchObject({
      name: 'Hytte', purchasePrice: 2000000, equityShare: 1, arvPostalCode: '0575', mortgageRatePct: DEFAULT_SECOND_HOME_SCENARIO.mortgageRatePct,
    });
  });

  it('update changes only the given inputs; delete removes it', () => {
    let blob = only(['secondHomeScenarios'], (b) => updateSecondHomeScenario(b, { id: 'sh1', strategy: 'brrr', annualAppreciationPct: -1, committed: false }));
    expect(blob.secondHomeScenarios?.[0]).toEqual({ ...fullFixture().secondHomeScenarios![0], strategy: 'brrr', annualAppreciationPct: -1, committed: false });
    blob = only(['secondHomeScenarios'], (b) => deleteSecondHomeScenario(b, { id: 'sh1' }));
    expect(blob.secondHomeScenarios).toEqual([]);
  });

  it('stores the own-use fields; a given wealth-tax rate turns the household figure off', () => {
    const use = { homeUse: 'own', letTerm: 'short', letScope: 'whole', ownSharePct: 60, letMonths: 3, livedMonths: 24, holidayYears: 5 } as const;
    const blob = only(['secondHomeScenarios'], (b) => updateSecondHomeScenario(b, { id: 'sh1', ...use, wealthTaxFromBalances: true }));
    expect(blob.secondHomeScenarios?.[0]).toEqual({ ...fullFixture().secondHomeScenarios![0], ...use, wealthTaxFromBalances: true });
    updateSecondHomeScenario(blob, { id: 'sh1', marginalWealthTaxPct: 1.1 });
    expect(blob.secondHomeScenarios?.[0]).toMatchObject({ marginalWealthTaxPct: 1.1, wealthTaxFromBalances: false });
    addSecondHomeScenario(blob, { marginalWealthTaxPct: 0.5 }, null, 'sh-z');
    expect(blob.secondHomeScenarios?.at(-1)?.wealthTaxFromBalances).toBe(false);
    updateSecondHomeScenario(blob, { id: 'sh1', livedMonths: null });
    expect(blob.secondHomeScenarios?.[0]).not.toHaveProperty('livedMonths');
    expect(() => updateSecondHomeScenario(blob, { id: 'sh1', letMonths: 13 })).toThrow(/letMonths must be 12 or less/);
  });

  it('refuses negative inputs, a blank name, an unknown id and an empty update', () => {
    expect(() => updateSecondHomeScenario(fullFixture(), { id: 'sh1', monthlyRent: -1 })).toThrow(/monthlyRent/);
    expect(() => updateSecondHomeScenario(fullFixture(), { id: 'sh1', name: ' ' })).toThrow(/name/);
    expect(() => updateSecondHomeScenario(fullFixture(), { id: 'x', holdYears: 3 })).toThrow(/no second-home/);
    expect(() => updateSecondHomeScenario(fullFixture(), { id: 'sh1' })).toThrow(/no scenario fields/);
  });
});

describe('borrowing check', () => {
  it('stores the merged inputs and changes only boligAssumptions', () => {
    const blob = only(['boligAssumptions'], (b) => updateBorrowingCheck(b, { bonusAnnual: 50000, includeBonus: true, creditFramesOverride: 0 }));
    expect(blob.boligAssumptions).toEqual({ ...DEFAULT_BOLIG_ASSUMPTIONS, bonusAnnual: 50000, includeBonus: true, creditFramesOverride: 0 });
  });

  it('null returns an override to the app figure; nothing changes when the value is the same', () => {
    const blob = fullFixture();
    blob.boligAssumptions = { ...DEFAULT_BOLIG_ASSUMPTIONS, liquidOverride: 100000 };
    expect(updateBorrowingCheck(blob, { liquidOverride: null })).toHaveLength(1);
    expect(blob.boligAssumptions.liquidOverride).toBeNull();
    expect(updateBorrowingCheck(blob, { liquidOverride: null })).toEqual([]);
  });

  it('refuses null on a plain number, a rent share over 100 and an empty call', () => {
    expect(() => updateBorrowingCheck(fullFixture(), { bonusAnnual: null as unknown as number })).toThrow(/bonusAnnual/);
    expect(() => updateBorrowingCheck(fullFixture(), { rentFactorPct: 101 })).toThrow(/rentFactorPct/);
    expect(() => updateBorrowingCheck(fullFixture(), {})).toThrow(/no borrowing-check/);
  });
});

describe('transaction templates', () => {
  it('add, update and delete touch only recurringTemplates', () => {
    let blob = only(['recurringTemplates'], (b) => addTransactionTemplate(b, { id: 'rt2', description: ' Lunsj ', amount: 120, category: 'dining' }));
    expect(blob.recurringTemplates?.at(-1)).toEqual({ id: 'rt2', description: 'Lunsj', amount: 120, category: 'dining' });
    blob = only(['recurringTemplates'], (b) => updateTransactionTemplate(b, { id: 'rt1', amount: 50, category: null }));
    expect(blob.recurringTemplates).toEqual([{ id: 'rt1', description: 'Coffee', amount: 50 }]);
    blob = only(['recurringTemplates'], (b) => deleteTransactionTemplate(b, { id: 'rt1' }));
    expect(blob.recurringTemplates).toEqual([]);
  });

  it('refuses the income category, a blank description and a negative amount', () => {
    expect(() => addTransactionTemplate(fullFixture(), { id: 'x', description: 'Lønn', amount: 1, category: 'income' })).toThrow(/income/);
    expect(() => addTransactionTemplate(fullFixture(), { id: 'x', description: ' ', amount: 1 })).toThrow(/description/);
    expect(() => updateTransactionTemplate(fullFixture(), { id: 'rt1', amount: -1 })).toThrow(/amount/);
  });
});

describe('bulk transaction actions', () => {
  it('set category marks the rows manual; null clears category and mark', () => {
    let blob = only(['dailyTransactions'], (b) => setTransactionsCategory(b, { ids: ['t1', 't3'], category: 'transport' }));
    expect(blob.dailyTransactions.filter((t) => t.category === 'transport' && t.categorySource === 'manual').map((t) => t.id)).toEqual(['t1', 't3']);
    expect(blob.dailyTransactions[1]).toEqual(fullFixture().dailyTransactions[1]);
    blob = fullFixture();
    blob.dailyTransactions[0].categorySource = 'manual';
    setTransactionsCategory(blob, { ids: ['t1'], category: null });
    expect(blob.dailyTransactions[0]).toEqual({ id: 't1', date: '2026-06-03', description: 'Grocery store', amount: 5000, kind: 'expense' });
  });

  it('refuses an unknown id without changing anything', () => {
    const blob = fullFixture();
    expect(() => setTransactionsCategory(blob, { ids: ['t1', 'nope'], category: 'dining' })).toThrow(/"nope"/);
    expect(() => deleteTransactions(blob, { ids: ['nope'] })).toThrow(/"nope"/);
    expect(blob).toEqual(fullFixture());
  });

  it('delete removes the rows and remembers bank rows as deleted', () => {
    const blob = fullFixture();
    blob.dailyTransactions.push({ id: 'eb-x-1', date: '2026-06-20', description: 'Kiwi', amount: 300, kind: 'expense', account: 'acc' });
    deleteTransactions(blob, { ids: ['t1', 'eb-x-1'] });
    expect(blob.dailyTransactions.map((t) => t.id)).toEqual(['t2', 't3']);
    expect(blob.deletedBankIds).toEqual(['eb-old-1', 'eb-x-1']);
    expect(blob.deletedBankTombstones?.map((t) => t.id)).toEqual(['eb-old-1', 'eb-x-1']);
  });

  it('a large bank-row delete gives one diff per row and only the counts of the deleted-row lists', () => {
    const blob = fullFixture();
    blob.deletedBankIds = Array.from({ length: 1000 }, (_, i) => `eb-gone-${i}`);
    blob.deletedBankTombstones = blob.deletedBankIds.map((id) => ({ id, date: '2026-01-01', amount: 1, description: 'x', kind: 'expense' as const }));
    const ids = Array.from({ length: 300 }, (_, i) => `eb-bulk-${i}`);
    for (const id of ids) blob.dailyTransactions.push({ id, date: '2026-06-20', description: 'Kiwi', amount: 300, kind: 'expense', account: 'acc' });
    const changes = deleteTransactions(blob, { ids });
    expect(changes).toHaveLength(302);
    expect(changes.slice(-2)).toEqual([
      { field: 'deletedBankIds', before: { count: 1000 }, after: { count: 1300 } },
      { field: 'deletedBankTombstones', before: { count: 1000 }, after: { count: 1300 } },
    ]);
    // About 150 bytes per row; the full lists would be several hundred kB.
    expect(JSON.stringify(changes).length).toBeLessThan(300 * 200);
    expect(blob.deletedBankIds).toHaveLength(1300);
  });
});

describe('remove an old account\'s data', () => {
  const withAccount = () => {
    const blob = fullFixture();
    blob.dailyTransactions.push(
      { id: 'eb-old-acc-1', date: '2026-06-20', description: 'Kiwi', amount: 300, kind: 'expense', account: 'old' },
      { id: 'm1', date: '2026-06-21', description: 'Kontant', amount: 100, kind: 'expense', account: 'old' },
      { id: 'eb-new-1', date: '2026-06-21', description: 'Rema', amount: 200, kind: 'expense', account: 'new' },
    );
    blob.accountLabels = { ...blob.accountLabels, old: 'Gammel konto' };
    return blob;
  };

  it('deletes the account\'s rows and its name, and remembers its bank rows', () => {
    const blob = withAccount();
    const before = structuredClone(blob);
    const changes = removeAccountData(blob, { key: 'old', connectedKeys: ['new'] });
    expect(changes).toEqual([
      { field: 'dailyTransactions[account old]', before: ['eb-old-acc-1', 'm1'], after: [] },
      { field: 'deletedBankIds', before: { count: 1 }, after: { count: 2 } },
      { field: 'deletedBankTombstones', before: { count: 1 }, after: { count: 2 } },
      { field: 'accountLabels[old]', before: 'Gammel konto', after: null },
    ]);
    expect(blob.dailyTransactions.map((t) => t.id)).toEqual(['t1', 't2', 't3', 'eb-new-1']);
    expect(blob.accountLabels).toEqual(fullFixture().accountLabels);
    expect(blob.deletedBankIds).toEqual(['eb-old-1', 'eb-old-acc-1']);
    expect(blob.deletedBankTombstones?.map((t) => t.id)).toEqual(['eb-old-1', 'eb-old-acc-1']);
    const touched = ['dailyTransactions', 'accountLabels', 'deletedBankIds', 'deletedBankTombstones'];
    for (const key of Object.keys(before)) {
      if (!touched.includes(key)) expect(blob[key as keyof ExportPayload]).toEqual(before[key as keyof ExportPayload]);
    }
  });

  it('refuses a connected account and an account with no rows', () => {
    expect(() => removeAccountData(withAccount(), { key: 'new', connectedKeys: ['new'] })).toThrow(/current bank connection/);
    expect(() => removeAccountData(withAccount(), { key: 'none', connectedKeys: [] })).toThrow(/no transactions/);
  });
});

describe('recategorizeTransactions', () => {
  const row = (id: string, source?: 'auto' | 'manual') => ({ id, date: '2026-06-03', description: 'REMA demo', amount: 200, category: 'health' as const, ...(source ? { categorySource: source } : {}), kind: 'expense' as const });

  it('relabels automatic rows by the rules, and leaves manual and unmarked rows', () => {
    const b = fullFixture();
    b.dailyTransactions.push(row('a', 'auto'), row('m', 'manual'), row('u'));
    const { changes, report } = recategorizeTransactions(b);
    expect(changes).toEqual([{ field: 'dailyTransactions[a].category', before: 'health', after: 'groceries' }]);
    expect(report).toEqual({ recategorized: 1, shown: 1, rows: [{ id: 'a', from: 'health', to: 'groceries' }] });
    expect(b.dailyTransactions.slice(-3).map((t) => t.category)).toEqual(['groceries', 'health', 'health']);
    expect(b.dailyTransactions.slice(0, 3)).toEqual(fullFixture().dailyTransactions);
    expect(recategorizeTransactions(b)).toEqual({ changes: [], report: { recategorized: 0, shown: 0, rows: [] } });
  });

  it('reports the number of rows and only the first ones', () => {
    const b = fullFixture();
    b.dailyTransactions.push(...Array.from({ length: 3000 }, (_, i) => row(`a${i}`, 'auto')));
    const { report } = recategorizeTransactions(b);
    expect(report).toMatchObject({ recategorized: 3000, shown: 20 });
    expect(report.rows).toHaveLength(20);
    expect(JSON.stringify(report).length).toBeLessThan(2000);
  });

  it('changes only the transactions', () => {
    only(['dailyTransactions'], (b) => { b.dailyTransactions.push(row('a', 'auto')); recategorizeTransactions(b); });
  });
});

describe('showTipsAgain', () => {
  it('shows every hidden tip again, and changes nothing when none is hidden', () => {
    const b = only(['assumptionsNudgeDismissed', 'incomeReminderDismissedMonth', 'conservativeNudgeDismissedMonth'], (x) => {
      x.assumptionsNudgeDismissed = true;
      expect(showTipsAgain(x).map((c) => c.field)).toEqual(['assumptionsNudgeDismissed', 'incomeReminderDismissedMonth', 'conservativeNudgeDismissedMonth']);
    });
    expect(b).toMatchObject({ assumptionsNudgeDismissed: false, incomeReminderDismissedMonth: '', conservativeNudgeDismissedMonth: '' });
    expect(showTipsAgain(b)).toEqual([]);
  });
});

describe('dismissSuggestion', () => {
  it('hides a shown suggestion in the read, once, and refuses one that is not shown', () => {
    const b = fullFixture();
    b.dailyTransactions.push(...['2026-04-02', '2026-05-02', '2026-06-02'].map((date, i) => ({ id: `r${i}`, date, description: 'Demo gym', amount: 399, kind: 'expense' as const, category: 'health' as const })));
    b.dailyTransactions.push({ id: 'x1', date: '2026-06-03', description: 'Demo insurer', amount: 1200, category: 'insurance', kind: 'expense' });
    const read = () => spendingAnalysis(b, '2026-06', '2026-06-20');
    expect(read().recurringUntracked.map((r) => r.key)).toContain('demo gym');
    expect(read().expenseLinkSuggestions.map((r) => r.expenseId)).toEqual(['f3']);
    // The same rows as the Budget page: a one-off or an own-account rule does not take a payment out of the list, an outlay does.
    const before = b.dailyTransactions;
    const seg = (segment: 'oneOff' | 'outlay') => { b.dailyTransactions = before.map((t) => (t.id === 'r2' ? { ...t, segment } : t)); return read().recurringUntracked.map((r) => r.key); };
    expect(seg('oneOff')).toContain('demo gym');
    expect(seg('outlay')).not.toContain('demo gym');
    b.dailyTransactions = before;
    dismissSuggestion(b, { kind: 'recurring', id: 'demo gym' }, ['demo gym']);
    dismissSuggestion(b, { kind: 'link', id: 'f3' }, ['f3']);
    expect(b.dismissedRecurringSuggestions).toContain('demo gym');
    expect(read().recurringUntracked.map((r) => r.key)).not.toContain('demo gym');
    expect(read().expenseLinkSuggestions).toEqual([]);
    expect(dismissSuggestion(b, { kind: 'link', id: 'f3' }, [])).toEqual([]);
    expect(() => dismissSuggestion(b, { kind: 'link', id: 'f1' }, ['f3'])).toThrow(/no link suggestion "f1" \(shown now: f3\)/);
  });

  it('changes only its own list', () => {
    only(['dismissedLinkSuggestions'], (b) => dismissSuggestion(b, { kind: 'link', id: 'f3' }, ['f3']));
    only(['dismissedRecurringSuggestions'], (b) => dismissSuggestion(b, { kind: 'recurring', id: 'k' }, ['k']));
  });
});

describe('confirmBalances', () => {
  const MONTH = '2027-06';

  it('stamps the balance, so it is no longer stale, and changes no value', () => {
    const b = only(['touched'], (x) => confirmBalances(x, { paths: ['assets.crypto'] }, balanceAgesOf(x, MONTH), MONTH));
    expect(b.touched?.['assets.crypto']).toBe(MONTH);
    const age = (x: ExportPayload) => balanceAgesOf(x, MONTH).find((a) => a.path === 'assets.crypto');
    expect(age(fullFixture())?.stale).toBe(true);
    expect(age(b)).toMatchObject({ stale: false, monthsOld: 0 });
    expect(confirmBalances(b, { paths: ['assets.crypto'] }, balanceAgesOf(b, MONTH), MONTH)).toEqual([]);
  });

  it('a confirmed mortgage balance gets the month as its date', () => {
    const b = only(['touched', 'homeowner'], (x) => confirmBalances(x, { paths: ['assets.houseDebt'] }, balanceAgesOf(x, MONTH), MONTH));
    expect(b.homeowner).toEqual({ ...fullFixture().homeowner, currentMortgageBalanceAsOf: MONTH });
  });

  it('refuses a path that is not a balance, and saves nothing', () => {
    const b = fullFixture();
    expect(() => confirmBalances(b, { paths: ['assets.crypto', 'income'] }, balanceAgesOf(b, MONTH), MONTH)).toThrow(/no balance "income"/);
    expect(b).toEqual(fullFixture());
  });
});

describe('setReminder', () => {
  const NOW = { y: 2026, m: 12, d: 12, h: 10, mi: 0 };
  /** Skatteetaten data from the summer: that reminder shows on 12 December. */
  const used = () => {
    const b = fullFixture();
    b.skatteetaten = { importedAt: '2026-07-06', months: [{ month: '2026-06', employer: 'Firma A', gross: 1, withheld: 0, base: 1, holidayPaid: 0 }], settlements: [], lastMonth: '2026-06' } as unknown as ExportPayload['skatteetaten'];
    return b;
  };
  const read = (b: ExportPayload, id: string) => settings(b, NOW).reminders.find((r) => r.id === id);

  it('changes only the given fields; a new type starts at its own n', () => {
    const b = only(['reminders'], (x) => setReminder(x, { id: 'skatteetaten', when: 'everyDays', time: '08:30' }, NOW));
    expect(b.reminders?.items).toEqual({ skatteetaten: { on: true, when: 'everyDays', n: 30, time: '08:30', repeat: false } });
    setReminder(b, { id: 'skatteetaten', on: false }, NOW);
    expect(read(b, 'skatteetaten')).toMatchObject({ on: false, when: 'everyDays', n: 30, time: '08:30' });
    expect(setReminder(b, { id: 'skatteetaten', on: false }, NOW)).toEqual([]);
  });

  it('snooze and skip hide a reminder that shows now, and null shows it again', () => {
    const b = used();
    expect(read(b, 'skatteetaten')?.showsNow).toBe(true);
    setReminder(b, { id: 'skatteetaten', snoozedUntil: '2026-12-13' }, NOW);
    expect(read(b, 'skatteetaten')).toMatchObject({ showsNow: false, snoozedUntil: '2026-12-13' });
    setReminder(b, { id: 'skatteetaten', snoozedUntil: null }, NOW);
    expect(read(b, 'skatteetaten')).toMatchObject({ showsNow: true, snoozedUntil: null });
    setReminder(b, { id: 'skatteetaten', skip: true }, NOW);
    expect(b.reminders?.skipped).toEqual({ skatteetaten: '2026-12-10' });
    expect(read(b, 'skatteetaten')?.showsNow).toBe(false);
  });

  it('the read gives the stored choice, and the one in force beside it when they differ', () => {
    const b = fullFixture();
    b.payday = 12;
    setReminder(b, { id: 'holdings', when: 'afterPayday', n: 3 }, NOW);
    expect(read(b, 'holdings')).toMatchObject({ when: 'afterPayday', n: 3 });
    expect(read(b, 'holdings')).not.toHaveProperty('inForce');
    b.payday = 0;
    expect(read(b, 'holdings')).toMatchObject({ when: 'afterPayday', n: 3, inForce: { when: 'monthDay', n: 1 } });
  });

  it('snoozing leaves the setting on its default', () => {
    const b = used();
    setReminder(b, { id: 'skatteetaten', snoozedUntil: '2026-12-13' }, NOW);
    expect(b.reminders?.items).toEqual({});
  });

  it.each([
    ['a type the reminder does not have', { id: 'card', when: 'monthDay' }, /when for "card"/],
    ['n outside the range', { id: 'holdings', n: 3 }, /from 7 to 90/],
    ['a snooze day that is not after today', { id: 'card', snoozedUntil: '2026-12-12' }, /after today/],
    ['a skip while nothing shows', { id: 'card', skip: true }, /nothing to skip/],
    ['no fields', { id: 'card' }, /no reminder fields/],
  ] as const)('refuses %s', (_name, args, re) => {
    const b = fullFixture();
    expect(() => setReminder(b, args, NOW)).toThrow(re);
    expect(b).toEqual(fullFixture());
  });

  it('needs a payday for "afterPayday"', () => {
    const b = fullFixture();
    b.payday = 0;
    expect(() => setReminder(b, { id: 'holdings', when: 'afterPayday' }, NOW)).toThrow(/needs a payday/);
    b.payday = 12;
    setReminder(b, { id: 'holdings', when: 'afterPayday' }, NOW);
    expect(b.reminders?.items.holdings).toMatchObject({ when: 'afterPayday', n: 1 });
  });
});

describe('refinancingNote', () => {
  it('gives the interest on the old terms when the start month moves to this year', () => {
    const b = structuredClone(fullFixture());
    b.assets = { ...b.assets, houseDebt: 210_000, coOwners: [] };
    b.residences = [{ id: 'r', address: 'Gata 1', moveInDate: '2020-01-01' }];
    b.balanceSnapshots = {};
    b.profile = undefined;
    // Serial, 210 000 kr after March, 10 000 kr principal a month at 6 %.
    b.homeowner = {
      originalLoanAmount: 500_000, rente: 6, nedbetalingstid: 21 / 12, nedbetalingstidAsOf: '2026-03', termingebyr: 0, loanType: 'serial',
      startDate: '2020-01', currentMortgageBalanceAsOf: '2026-03',
    } as never;
    // January to April: 240 + 230 + 220 + 210 thousand at 0.5 %.
    expect(refinancingNote(b, { startDate: '2026-04' }, '2026-06')).toMatch(/about 4500 kr .* at 6 % interest/);
    expect(refinancingNote(b, { startDate: '2026-04', priorLoanInterest: 4_000 }, '2026-06')).toBeUndefined();
    expect(refinancingNote(b, { startDate: '2019-04' }, '2026-06')).toBeUndefined();
    expect(refinancingNote(b, {}, '2026-06')).toBeUndefined();
  });
});
