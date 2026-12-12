import { describe, it, expect } from 'vitest';
import { mergeBlob } from './mergeBlob';
import { stableStringify } from './stableStringify';

type Blob = Record<string, unknown>;
const merge = (base: Blob, mine: Blob, server: Blob) => mergeBlob(base, mine, server);

describe('mergeBlob: plain values', () => {
  it('takes the server value when this side did not change it', () => {
    expect(merge({ a: 1 }, { a: 1 }, { a: 2 })).toEqual({ merged: { a: 2 }, conflicts: [] });
  });

  it('takes my value when the server did not change it', () => {
    expect(merge({ a: 1 }, { a: 3 }, { a: 1 })).toEqual({ merged: { a: 3 }, conflicts: [] });
  });

  it('keeps a value both sides changed the same way, with no conflict', () => {
    expect(merge({ a: 1 }, { a: 5 }, { a: 5 })).toEqual({ merged: { a: 5 }, conflicts: [] });
  });

  it('keeps the server value and reports the key when both changed it differently', () => {
    expect(merge({ a: 1, b: 'x' }, { a: 2, b: 'y' }, { a: 3, b: 'x' })).toEqual({ merged: { a: 3, b: 'y' }, conflicts: ['a'] });
  });

  it('merges changes to different keys', () => {
    expect(merge({ payday: 25, goals: [] }, { payday: 20, goals: [] }, { payday: 25, goals: [{ id: 'g1' }] }))
      .toEqual({ merged: { payday: 20, goals: [{ id: 'g1' }] }, conflicts: [] });
  });

  it('a key missing on one side counts as deleted there', () => {
    expect(merge({ a: 1, b: 2 }, { b: 2 }, { a: 1, b: 3 }).merged).toEqual({ b: 3 });
    expect(merge({ a: 1, b: 2 }, { a: 1, b: 4 }, { b: 2 }).merged).toEqual({ b: 4 });
    expect(merge({ a: 1 }, { }, { a: 9 })).toEqual({ merged: { a: 9 }, conflicts: ['a'] });
  });

  it('takes a key added on one side only', () => {
    expect(merge({}, { a: 1 }, { b: 2 }).merged).toEqual({ a: 1, b: 2 });
  });

  it('returns the server copy when mine equals the base', () => {
    const base = { a: 1, list: [{ id: 1, v: 1 }], o: { x: 1 } };
    const server = { a: 2, list: [{ id: 2, v: 2 }], o: { y: 1 }, extra: 'e' };
    const { merged, conflicts } = merge(base, structuredClone(base), server);
    expect(stableStringify(merged)).toBe(stableStringify(server));
    expect(conflicts).toEqual([]);
  });

  it('ignores key order when comparing', () => {
    expect(merge({ o: { a: 1, b: 2 } }, { o: { b: 2, a: 1 } }, { o: { a: 1, b: 3 } }).merged).toEqual({ o: { a: 1, b: 3 } });
  });
});

describe('mergeBlob: nested objects', () => {
  it('merges per key, recursively', () => {
    const base = { loan: { a: 1, deep: { x: 1, y: 1 } } };
    const mine = { loan: { a: 2, deep: { x: 2, y: 1 } } };
    const server = { loan: { a: 1, deep: { x: 1, y: 3 } } };
    expect(merge(base, mine, server)).toEqual({ merged: { loan: { a: 2, deep: { x: 2, y: 3 } } }, conflicts: [] });
  });

  it('reports the top-level key of a nested conflict, once', () => {
    const base = { loan: { a: 1, b: 1 } };
    const mine = { loan: { a: 2, b: 2 } };
    const server = { loan: { a: 3, b: 3 } };
    expect(merge(base, mine, server)).toEqual({ merged: { loan: { a: 3, b: 3 } }, conflicts: ['loan'] });
  });

  it('merges objects both sides added, with a missing base as empty', () => {
    expect(merge({}, { o: { a: 1, c: 1 } }, { o: { b: 2, c: 2 } })).toEqual({ merged: { o: { b: 2, c: 2, a: 1 } }, conflicts: ['o'] });
  });

  it('treats a change of type as one whole value', () => {
    expect(merge({ o: { a: 1 } }, { o: null }, { o: { a: 2 } })).toEqual({ merged: { o: { a: 2 } }, conflicts: ['o'] });
  });
});

describe('mergeBlob: lists of records with ids', () => {
  const t = (id: string | number, extra: Blob = {}) => ({ id, amount: 1, ...extra });

  it('keeps records added on each side: server order, then mine in my order', () => {
    const base = { txs: [t('a')] };
    const mine = { txs: [t('m2'), t('a'), t('m1')] };
    const server = { txs: [t('s1'), t('a'), t('s2')] };
    expect(merge(base, mine, server).merged.txs).toEqual([t('s1'), t('a'), t('s2'), t('m2'), t('m1')]);
  });

  it('a record changed on both sides is one value: the server\'s record wins whole', () => {
    const base = { txs: [t('a', { category: 'food', note: '' })] };
    const mine = { txs: [t('a', { category: 'travel', note: '' })] };
    const server = { txs: [t('a', { category: 'food', note: 'bank' })] };
    expect(merge(base, mine, server)).toEqual({ merged: server, conflicts: ['txs'] });
  });

  it('never splits coupled fields: a category and its source come from one side', () => {
    const base = { txs: [t('a', { category: 'food', categorySource: 'auto' })] };
    const mine = { txs: [t('a', { category: 'travel', categorySource: 'manual' })] };
    const server = { txs: [t('a', { category: 'dining', categorySource: 'auto' })] };
    expect(merge(base, mine, server)).toEqual({ merged: server, conflicts: ['txs'] });
  });

  it('a record changed the same way on both sides is no conflict', () => {
    const base = { txs: [t('a', { category: 'food' })] };
    const both = { txs: [t('a', { category: 'travel' })] };
    expect(merge(base, both, structuredClone(both))).toEqual({ merged: both, conflicts: [] });
  });

  it('a record changed on one side only takes that side\'s record', () => {
    const base = { txs: [t('a'), t('b')] };
    const mine = { txs: [t('a', { category: 'travel' }), t('b')] };
    const server = { txs: [t('a'), t('b', { note: 'bank' })] };
    expect(merge(base, mine, server)).toEqual({ merged: { txs: [t('a', { category: 'travel' }), t('b', { note: 'bank' })] }, conflicts: [] });
  });

  it('a record deleted here and unchanged on the server stays deleted', () => {
    expect(merge({ txs: [t('a'), t('b')] }, { txs: [t('b')] }, { txs: [t('a'), t('b'), t('c')] }).merged.txs)
      .toEqual([t('b'), t('c')]);
  });

  it('a record deleted on the server and unchanged here stays deleted', () => {
    expect(merge({ txs: [t('a'), t('b')] }, { txs: [t('a'), t('b'), t('m')] }, { txs: [t('b')] }).merged.txs)
      .toEqual([t('b'), t('m')]);
  });

  it('a record deleted here and changed on the server is a conflict: it stays, as the server has it', () => {
    expect(merge({ txs: [t('a')] }, { txs: [] }, { txs: [t('a', { amount: 5 })] }))
      .toEqual({ merged: { txs: [t('a', { amount: 5 })] }, conflicts: ['txs'] });
  });

  it('a record deleted on the server and changed here is a conflict: it stays deleted', () => {
    expect(merge({ txs: [t('a'), t('b')] }, { txs: [t('a', { amount: 5 }), t('b')] }, { txs: [t('b')] }))
      .toEqual({ merged: { txs: [t('b')] }, conflicts: ['txs'] });
  });

  it('a record deleted on both sides is gone', () => {
    expect(merge({ txs: [t('a'), t('b')] }, { txs: [t('b'), t('m')] }, { txs: [t('b'), t('s')] }).merged.txs)
      .toEqual([t('b'), t('s'), t('m')]);
  });

  it('works with numeric ids', () => {
    expect(merge({ l: [t(1)] }, { l: [t(1), t(2)] }, { l: [t(1), t(3)] }).merged.l).toEqual([t(1), t(3), t(2)]);
  });

  it('merges lists both sides created from nothing', () => {
    expect(merge({}, { l: [t('m')] }, { l: [t('s')] }).merged.l).toEqual([t('s'), t('m')]);
  });
});

describe('mergeBlob: whole values', () => {
  it('a list without ids is one value', () => {
    expect(merge({ hidden: ['a'] }, { hidden: ['a', 'b'] }, { hidden: ['a', 'c'] }))
      .toEqual({ merged: { hidden: ['a', 'c'] }, conflicts: ['hidden'] });
    expect(merge({ hidden: ['a'] }, { hidden: ['a', 'b'] }, { hidden: ['a'] }).merged).toEqual({ hidden: ['a', 'b'] });
  });

  it('a list with duplicate ids is one value', () => {
    const base = { l: [{ id: 1, v: 0 }] };
    const mine = { l: [{ id: 1, v: 0 }, { id: 1, v: 1 }] };
    const server = { l: [{ id: 1, v: 0 }, { id: 2, v: 2 }] };
    expect(merge(base, mine, server)).toEqual({ merged: server, conflicts: ['l'] });
  });

  it('a list of mixed items is one value', () => {
    const base = { l: [{ id: 1 }] };
    const mine = { l: [{ id: 1 }, 'x'] };
    const server = { l: [{ id: 1 }, { id: 2 }] };
    expect(merge(base, mine, server)).toEqual({ merged: server, conflicts: ['l'] });
  });
});

describe('mergeBlob: persisted sets', () => {
  it('merges deletedBankIds as a set: both sides\' new tombstones stay', () => {
    expect(merge({ deletedBankIds: ['eb-0'] }, { deletedBankIds: ['eb-0', 'eb-1'] }, { deletedBankIds: ['eb-0', 'eb-2'] }))
      .toEqual({ merged: { deletedBankIds: ['eb-0', 'eb-2', 'eb-1'] }, conflicts: [] });
  });

  it('applies removes from each side and adds from each side', () => {
    const base = { hiddenNavItems: ['/a', '/b', '/c'] };
    const mine = { hiddenNavItems: ['/a', '/c', '/m'] }; // removed /b, added /m
    const server = { hiddenNavItems: ['/b', '/c', '/s'] }; // removed /a, added /s
    expect(merge(base, mine, server)).toEqual({ merged: { hiddenNavItems: ['/c', '/s', '/m'] }, conflicts: [] });
  });

  it('merges the dismissed suggestion lists as sets, with a missing base as empty', () => {
    expect(merge({}, { dismissedLinkSuggestions: ['x'] }, { dismissedLinkSuggestions: ['y', 'x'] }).merged)
      .toEqual({ dismissedLinkSuggestions: ['y', 'x'] });
    expect(merge({ dismissedRecurringSuggestions: [] }, { dismissedRecurringSuggestions: ['m'] }, { dismissedRecurringSuggestions: ['s'] }).merged)
      .toEqual({ dismissedRecurringSuggestions: ['s', 'm'] });
  });

  it('a list of strings not known as a set stays one value', () => {
    expect(merge({ other: ['a'] }, { other: ['a', 'm'] }, { other: ['a', 's'] }).conflicts).toEqual(['other']);
  });
});

describe('mergeBlob: rule lists', () => {
  const rule = (id: string, match: string, category = 'food') => ({ id, match, category });

  it('the same match added on both sides gives one rule, never two', () => {
    const { merged, conflicts } = merge({ categoryRules: [] }, { categoryRules: [rule('m1', 'Rema')] }, { categoryRules: [rule('s1', 'rema ')] });
    expect(merged.categoryRules).toEqual([rule('s1', 'rema ')]);
    expect(conflicts).toEqual([]);
  });

  it('the same match with different content on both sides is a conflict: the server rule wins', () => {
    const base = { labelRules: [{ id: 'b', match: 'Kiwi', label: 'Kiwi' }] };
    const mine = { labelRules: [{ id: 'm', match: 'kiwi', label: 'Butikk' }] };
    const server = { labelRules: [{ id: 's', match: 'KIWI', label: 'Mat' }] };
    expect(merge(base, mine, server)).toEqual({ merged: server, conflicts: ['labelRules'] });
  });

  it('keeps a rule replaced here (new id) when the server did not touch that match', () => {
    const base = { categoryRules: [rule('b', 'Rema'), rule('x', 'Kiwi')] };
    const mine = { categoryRules: [rule('x', 'Kiwi'), rule('m', 'rema', 'dining')] };
    const server = { categoryRules: [rule('b', 'Rema'), rule('x', 'Kiwi'), rule('s', 'Coop')] };
    expect(merge(base, mine, server)).toEqual({
      merged: { categoryRules: [rule('m', 'rema', 'dining'), rule('x', 'Kiwi'), rule('s', 'Coop')] },
      conflicts: [],
    });
  });

  it('applies a rule removed on one side', () => {
    const base = { transferRules: [{ id: 'a', match: 'Sparing' }, { id: 'b', match: 'BSU' }] };
    const mine = { transferRules: [{ id: 'b', match: 'BSU' }, { id: 'c', match: 'Fond' }] };
    const server = { transferRules: [{ id: 'a', match: 'Sparing' }, { id: 'b', match: 'BSU' }, { id: 'd', match: 'Aksjer' }] };
    expect(merge(base, mine, server).merged.transferRules).toEqual([{ id: 'b', match: 'BSU' }, { id: 'd', match: 'Aksjer' }, { id: 'c', match: 'Fond' }]);
  });
});

describe('mergeBlob: linked keys', () => {
  it('a job deleted here with its rows, and a row added to it on the server: the server group wins, no orphan', () => {
    const base = { jobs: [{ id: 'j1' }], salaries: [{ id: 's1', jobId: 'j1' }], payday: 25 };
    const mine = { jobs: [], salaries: [], payday: 20 };
    const server = { jobs: [{ id: 'j1' }], salaries: [{ id: 's1', jobId: 'j1' }], bonuses: [{ id: 'b1', jobId: 'j1' }], payday: 25 };
    expect(merge(base, mine, server)).toEqual({
      merged: { jobs: [{ id: 'j1' }], salaries: [{ id: 's1', jobId: 'j1' }], bonuses: [{ id: 'b1', jobId: 'j1' }], payday: 20 },
      conflicts: ['jobs', 'salaries'],
    });
  });

  it('merges a group as usual when only one side changed it', () => {
    const base = { jobs: [{ id: 'j1' }], salaries: [] as unknown[], goals: [] as unknown[] };
    const mine = { jobs: [{ id: 'j1' }, { id: 'j2' }], salaries: [{ id: 's2', jobId: 'j2' }], goals: [] };
    const server = { jobs: [{ id: 'j1' }], salaries: [], goals: [{ id: 'g1' }] };
    expect(merge(base, mine, server)).toEqual({ merged: { jobs: mine.jobs, salaries: mine.salaries, goals: [{ id: 'g1' }] }, conflicts: [] });
  });

  it('savings transfers and the plan are one group', () => {
    const base = { savings: [{ id: 't1', amount: 1 }], savingsAllocations: [{ id: 'a1', percent: 100 }] };
    const mine = { savings: [{ id: 't1', amount: 2 }], savingsAllocations: [{ id: 'a1', percent: 100 }] };
    const server = { savings: [{ id: 't1', amount: 1 }], savingsAllocations: [{ id: 'a1', percent: 50 }, { id: 'a2', percent: 50 }] };
    expect(merge(base, mine, server)).toEqual({ merged: server, conflicts: ['savings'] });
  });

  it('companies are one value when both sides changed them', () => {
    const base = { companies: { companies: [{ id: 'c1' }], links: [] as unknown[] } };
    const mine = { companies: { companies: [], links: [] } };
    const server = { companies: { companies: [{ id: 'c1' }], links: [{ id: 'l1', to: 'c1' }] } };
    expect(merge(base, mine, server)).toEqual({ merged: server, conflicts: ['companies'] });
  });

  it('no conflict when both sides made the same change in a group', () => {
    const base = { jobs: [{ id: 'j1' }], salaries: [] as unknown[] };
    const mine = { jobs: [], salaries: [] };
    const server = { jobs: [], salaries: [{ id: 'x' }] };
    expect(merge(base, mine, server)).toEqual({ merged: server, conflicts: [] });
  });
});

describe('mergeBlob: linked keys across pages', () => {
  it('a job deleted here (with its OTP link) while the server added a bonus: the server keeps the job, the bonus and the link', () => {
    const base = { jobs: [{ id: 'j1' }], bonuses: [] as unknown[], pension: { otpJobId: 'j1', otpBalance: 10 } };
    const mine = { jobs: [], bonuses: [], pension: { otpBalance: 10 } };
    const server = { jobs: [{ id: 'j1' }], bonuses: [{ id: 'b1', jobId: 'j1' }], pension: { otpJobId: 'j1', otpBalance: 10 } };
    const { merged, conflicts } = merge(base, mine, server);
    expect(merged).toEqual(server);
    expect(conflicts.sort()).toEqual(['jobs', 'pension']);
  });

  it('a posting here is never kept without its stamp (the next run would post it twice)', () => {
    // Here December's transfer was posted: the buffer grew and s1 was stamped.
    // On the server s1's amount was edited. Merged per key, the buffer would
    // keep the posting while s1 lost its stamp.
    const base = { assets: { bufferAccount: 100 }, savings: [{ id: 's1', amount: 100, lastPostedMonth: '2026-11' }] };
    const mine = { assets: { bufferAccount: 200 }, savings: [{ id: 's1', amount: 100, lastPostedMonth: '2026-12' }] };
    const server = { assets: { bufferAccount: 100 }, savings: [{ id: 's1', amount: 150, lastPostedMonth: '2026-11' }] };
    const { merged, conflicts } = merge(base, mine, server);
    expect(merged).toEqual(server);
    expect(conflicts.sort()).toEqual(['assets', 'savings']);
  });

  it('a savings override here and a balance change on the server: the server group wins', () => {
    const base = { savingsMonthOverrides: {}, assets: { bufferAccount: 100 }, savings: [{ id: 's1', postedAmount: 50 }] };
    const mine = { savingsMonthOverrides: { '2026-12': 20 }, assets: { bufferAccount: 70 }, savings: [{ id: 's1', postedAmount: 20 }] };
    const server = { savingsMonthOverrides: {}, assets: { bufferAccount: 100, portfolio: 5 }, savings: [{ id: 's1', postedAmount: 50 }] };
    const { merged, conflicts } = merge(base, mine, server);
    expect(merged).toEqual(server);
    expect(conflicts.sort()).toEqual(['assets', 'savings', 'savingsMonthOverrides']);
  });
});

describe('mergeBlob: bank rows and their tombstones', () => {
  const tx = (id: string, category = 'food') => ({ id, amount: -100, category });
  const tomb = (id: string) => ({ id, date: '2026-12-01', amount: -100, description: 'x' });

  it('a row deleted here and changed on the server is kept, without my tombstone', () => {
    const base = { dailyTransactions: [tx('eb-1'), tx('eb-2')], deletedBankIds: ['eb-0'], deletedBankTombstones: [tomb('eb-0')] };
    const mine = { dailyTransactions: [tx('eb-2')], deletedBankIds: ['eb-0', 'eb-1'], deletedBankTombstones: [tomb('eb-0'), tomb('eb-1')] };
    const server = { dailyTransactions: [tx('eb-1', 'travel'), tx('eb-2')], deletedBankIds: ['eb-0', 'eb-9'], deletedBankTombstones: [tomb('eb-0')] };
    expect(merge(base, mine, server)).toEqual({
      merged: { dailyTransactions: [tx('eb-1', 'travel'), tx('eb-2')], deletedBankIds: ['eb-0', 'eb-9'], deletedBankTombstones: [tomb('eb-0')] },
      conflicts: ['dailyTransactions'],
    });
  });

  it('keeps a tombstone the server has for a row that is there', () => {
    const base = { dailyTransactions: [tx('eb-1')], deletedBankIds: [] as string[] };
    const mine = { dailyTransactions: [tx('eb-1'), tx('m')], deletedBankIds: [] };
    const server = { dailyTransactions: [tx('eb-1')], deletedBankIds: ['eb-1'] };
    expect(merge(base, mine, server).merged.deletedBankIds).toEqual(['eb-1']);
  });
});

describe('mergeBlob: derived parts', () => {
  const month = '2026-12';
  const snap = (fixed: number, budget: number) => ({ fixedExpenses: [{ id: 'f1', amount: fixed }], categoryBudgets: { food: budget }, source: 'auto' });
  const base = {
    fixedExpenses: [{ id: 'f1', amount: 100 }], categoryBudgets: { food: 50 },
    balanceSnapshots: { '2026-06': snap(90, 40), [month]: snap(100, 50) }, netWorthHistory: { '2026-06': 1, [month]: 2 },
  };

  it('edits that only rewrite this month\'s snapshot on both sides merge, with no conflict', () => {
    const mine = { ...base, fixedExpenses: [{ id: 'f1', amount: 120 }], balanceSnapshots: { ...base.balanceSnapshots, [month]: snap(120, 50) } };
    const server = { ...base, categoryBudgets: { food: 70 }, balanceSnapshots: { ...base.balanceSnapshots, [month]: snap(100, 70) } };
    const { merged, conflicts } = mergeBlob(base, mine, server, month);
    expect(merged.fixedExpenses).toEqual([{ id: 'f1', amount: 120 }]);
    expect(merged.categoryBudgets).toEqual({ food: 70 });
    // The server's copy until the app computes it again.
    expect(merged.balanceSnapshots).toEqual(server.balanceSnapshots);
    expect(conflicts).toEqual([]);
  });

  it('this month\'s net worth and the companies\' summary do not mark the group changed', () => {
    const b = { assets: { cash: 1, companies: 5 }, netWorthHistory: { [month]: 6 }, goals: [] as unknown[] };
    const mine = { ...b, assets: { cash: 2, companies: 5 }, netWorthHistory: { [month]: 7 } };
    const server = { ...b, assets: { cash: 1, companies: 9 }, netWorthHistory: { [month]: 10 }, goals: [{ id: 'g1' }] };
    const { merged, conflicts } = mergeBlob(b, mine, server, month);
    expect(merged).toEqual({ assets: { cash: 2, companies: 9 }, netWorthHistory: { [month]: 10 }, goals: [{ id: 'g1' }] });
    expect(conflicts).toEqual([]);
  });

  it('a past month of history edited here still counts: against a server savings change the group rule applies', () => {
    const b = { ...base, savings: [{ id: 's1', amount: 1 }] };
    const mine = { ...b, balanceSnapshots: { ...b.balanceSnapshots, '2026-06': snap(95, 40) } };
    const server = { ...b, savings: [{ id: 's1', amount: 2 }] };
    expect(mergeBlob(b, mine, server, month)).toEqual({ merged: server, conflicts: ['balanceSnapshots'] });
  });
});

describe('mergeBlob: safety', () => {
  it('does not change its inputs', () => {
    const base = { a: 1, o: { x: 1 }, l: [{ id: 'a', v: 1 }, { id: 'b', v: 1 }] };
    const mine = { a: 2, o: { x: 2, y: 1 }, l: [{ id: 'a', v: 2 }, { id: 'm', v: 1 }] };
    const server = { a: 1, o: { x: 1, z: 1 }, l: [{ id: 'a', v: 1 }, { id: 'b', v: 3 }, { id: 's', v: 1 }] };
    const copies = [base, mine, server].map((v) => structuredClone(v));
    merge(base, mine, server);
    expect([base, mine, server]).toEqual(copies);
  });

  it('never puts undefined in place of a value', () => {
    const { merged } = merge({ a: 1, n: 0 }, { a: undefined, n: 0, l: [] }, { a: 1, n: null });
    expect(Object.values(merged)).not.toContain(undefined);
    expect(merged).toEqual({ n: null, l: [] });
  });
});
