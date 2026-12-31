// The undo of one change (server/revert.js) after a later edit of the same row, both
// through the builders the MCP tools and the app's own work use. It either refuses, or
// every figure is what it would be with the later edit alone.
import { describe, expect, it } from 'vitest';
import type { CategoryKey } from '../src/lib/categories';
import type { ExportPayload } from '../src/context/FinanceContext';
import { changedKeys, deepEqual, revertChange } from '../server/revert';
import { assetsAndDebts, budgetSummary, debtAnalysis, housing, netWorth, overview, queryTransactions, salaryAndTax, savingsAndGoals, spendingAnalysis, totalNonMortgageDebt } from './derive';
import { fullFixture } from './fixture';
import { categorizeRows, runMonthlyWork } from './monthlyWork';
import * as m from './mutations';
import { updateResidence } from './restMutations';

const MONTH = '2026-06';
const NEXT = '2026-07';
const SAVINGS_MONTH = { monthKey: MONTH, income: 60_000 };

/** mulberry32: the same edits on every run. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function start(): ExportPayload {
  const b = fullFixture();
  b.assets.coOwners = [{ id: 'co', name: 'Kim', ownershipPct: 50, debtSharePct: 50 }];
  b.dailyTransactions = [
    { id: 'eb-1', date: '2026-06-03', description: 'REMA 1000', amount: 5000, kind: 'expense', category: 'groceries', categorySource: 'auto' },
    { id: 'eb-2', date: '2026-06-05', description: 'Ukjent', amount: 5000, kind: 'expense', account: 'k' },
    { id: 't1', date: '2026-06-10', description: 'Hotel', amount: 2000, category: 'travel', kind: 'expense', segment: 'outlay' },
    { id: 't2', date: '2026-06-12', description: 'Hotel', amount: 900, category: 'travel', kind: 'expense', segment: 'outlay', outlayRefund: { month: MONTH, source: 'manual', amount: 300 } },
    { id: 't3', date: '2026-05-04', description: 'Salary', amount: 40_000, category: 'income', kind: 'income' },
  ];
  b.fixedExpenses = [
    { id: 'f1', name: 'Mortgage', amount: 20_000, type: 'fixed', destinationKind: 'mortgage', lastPostedMonth: MONTH },
    { id: 'f2', name: 'Loan', amount: 3000, type: 'fixed', destinationKind: 'debt', debtId: 'd1', lastPostedMonth: MONTH },
    { id: 'f3', name: 'Food', amount: 6000, type: 'variable', category: 'groceries', rollover: true },
    { id: 'f4', name: 'Trips', amount: 1500, type: 'variable', match: 'hotel' },
  ];
  b.savings = [
    { id: 's1', name: 'Buffer', amount: 2000, mode: 'amount', destinationKind: 'bufferAccount', lastPostedMonth: MONTH },
    { id: 's2', name: 'Funds', amount: 2950, mode: 'percent', percent: 10, destinationKind: 'portfolio', lastPostedMonth: MONTH },
  ];
  b.debts = [
    { id: 'd1', name: 'Car', type: 'other', balance: 200_000, rate: 6, minPayment: 3000 },
    { id: 'd2', name: 'Student', type: 'student', balance: 90_000, rate: 5, minPayment: 1000, interestFreeUntil: '2026-09' },
    { id: 'd3', name: 'Card', type: 'credit_card', balance: 4000, rate: 0, minPayment: 0, revolving: true, creditLimit: 50_000 },
  ];
  b.jobs = [...b.jobs!, { id: 'j2', startDate: '2026-02', endDate: null, employer: 'Other', role: '', contractedHoursPerWeek: 10, billingRate: 900 }];
  b.billedHours = [{ id: 'bh1', jobId: 'j2', periodMonth: '2026-05', hours: 20, rate: 900 }];
  b.residences = [...b.residences!, { id: 'r2', address: 'Lillegata 2', purchasePrice: 2_000_000, jointDebtShare: 100_000, moveInDate: '2015-01', moveOutDate: '2020-01', salePrice: 2_500_000 }];
  runMonthlyWork(b, MONTH); // as the app leaves the data: categories set, this month posted
  return b;
}

interface Edit { args: Record<string, unknown>; run: (b: ExportPayload) => unknown }
type Pick = <T>(xs: readonly T[]) => T;
/** Some of the fields, each with one of its values. */
function some(random: () => number, pick: Pick, fields: Record<string, readonly unknown[]>): Record<string, never> {
  const keys = Object.keys(fields);
  const chosen = keys.filter(() => random() < 1.4 / keys.length);
  return Object.fromEntries((chosen.length ? chosen : [pick(keys)]).map((k) => [k, pick(fields[k])])) as Record<string, never>;
}

/** Per list: its rows, and an edit of one of them. */
const LISTS: Record<string, { ids: string[]; edit: (id: string, random: () => number, pick: Pick) => Edit }> = {
  dailyTransactions: {
    ids: ['eb-1', 'eb-2', 't1', 't2', 't3'],
    edit: (id, random, pick) => {
      if (random() < 0.25) {
        const args = pick([{ month: MONTH }, { month: '2026-05', amount: 200 }, { month: MONTH, clear: true }, { month: MONTH, settle: true }]);
        return { args, run: (b) => m.markOutlaysRefunded(b, { ids: [id], nowKey: MONTH, ...args }) };
      }
      const args = some(random, pick, {
        kind: ['income', 'expense'], category: ['income', 'dining', 'groceries', null] satisfies (CategoryKey | null)[], amount: [100, 700, 5200],
        segment: ['transfer', 'oneOff', 'outlay', null], date: ['2026-05-20', '2026-06-20'], description: ['REMA 1000', 'Hotel'],
      });
      return { args, run: (b) => m.updateTransaction(b, { id, ...args }) };
    },
  },
  fixedExpenses: {
    ids: ['f1', 'f2', 'f3', 'f4'],
    edit: (id, random, pick) => {
      const args = some(random, pick, {
        amount: [1000, 10_000, 25_000], name: ['Renamed'], type: ['fixed', 'variable', 'loan'], category: ['groceries', 'dining', null], match: ['hotel', null], rollover: [true, false],
        destinationKind: ['mortgage', null], debtId: ['d1', 'd2'], mortgagePaymentScope: ['myShare', 'whole'], automationPaused: [true, false],
      });
      return { args, run: (b) => m.updateFixedExpense(b, { id, ...args }, MONTH) };
    },
  },
  savings: {
    ids: ['s1', 's2'],
    edit: (id, random, pick) => {
      const args = some(random, pick, {
        name: ['Renamed'], mode: ['amount', 'percent', 'rest'], amount: [500, 4000], percent: [5, 20], destinationKind: ['bufferAccount', 'portfolio', 'bsu'],
        paused: [true, false], accountNumber: ['12345678903', null],
      });
      return { args, run: (b) => m.updateSavingsTransfer(b, { id, ...args }, SAVINGS_MONTH) };
    },
  },
  savingsAllocations: {
    ids: ['a1', 'a2'],
    edit: (id, random, pick) => {
      const args = some(random, pick, { mode: ['amount', 'percent', 'rest'], amount: [500, 4000], percent: [5, 50], destinationKind: ['bufferAccount', 'portfolio', 'mortgage'] });
      return { args, run: (b) => m.updateSavingsAllocation(b, { id, ...args }, SAVINGS_MONTH) };
    },
  },
  debts: {
    ids: ['d1', 'd2', 'd3'],
    edit: (id, random, pick) => {
      const args = some(random, pick, {
        name: ['Renamed'], type: ['student', 'consumer', 'credit_card', 'other'], balance: [1000, 150_000], rate: [3, 15], rateUnknown: [true, false], minPayment: [500, 5000],
        revolving: [true, false], creditLimit: [10_000, 80_000], interestFreeUntil: ['2026-12', null], paymentDay: [15, null],
      });
      return { args, run: (b) => m.upsertDebt(b, { id, create: false, ...args }) };
    },
  },
  jobs: {
    ids: ['j1', 'j2'],
    edit: (id, random, pick) => {
      const args = some(random, pick, { employer: ['Renamed'], startDate: ['2019-01', '2026-03'], endDate: ['2026-05', null], contractedHoursPerWeek: [30], onCallAnnual: [20_000, null], billingRate: [1000, null], commissionPct: [10, null] });
      return { args, run: (b) => m.updateJob(b, { id, ...args }) };
    },
  },
  salaries: {
    ids: ['sal1'],
    edit: (id, random, pick) => {
      const args = some(random, pick, { jobId: ['j1', 'j2'], effectiveDate: ['2021-01', '2026-06'], grossAnnual: [650_000, 800_000], changeType: ['raise', 'initial'], notes: ['x', ''] });
      return { args, run: (b) => m.updateSalary(b, { id, ...args }) };
    },
  },
  bonuses: {
    ids: ['b1'],
    edit: (id, random, pick) => {
      const args = some(random, pick, { date: ['2026-06-15'], amount: [10_000, 50_000], type: ['commission', 'holiday_pay', 'annual'], jobId: ['j1', 'j2', null], includeInBudget: [true, false], holidayPay: [true, false] });
      return { args, run: (b) => m.updateBonus(b, { id, ...args }, MONTH) };
    },
  },
  overtime: {
    ids: ['ot1'],
    edit: (id, random, pick) => {
      const args = some(random, pick, { date: ['2026-05-15'], hours: [5, 20], amount: [2500, 9000], jobId: ['j1', 'j2', null], includeInBudget: [true, false] });
      return { args, run: (b) => m.updateOvertime(b, { id, ...args }, MONTH) };
    },
  },
  billedHours: {
    ids: ['bh1'],
    edit: (id, random, pick) => {
      const args = some(random, pick, { periodMonth: ['2026-06'], jobId: ['j1', 'j2'], hours: [10, 40], rate: [800, 1200] });
      return { args, run: (b) => m.updateBilledHours(b, { id, ...args }) };
    },
  },
  goals: {
    ids: ['g1', 'g2'],
    edit: (id, random, pick) => {
      const args = some(random, pick, { name: ['Renamed'], target: [100_000], source: ['manual', 'bufferAccount', 'savingsAccount'], savingsAccountId: ['s1'], manualCurrent: [5000, 90_000], deadline: ['2028-01', null] });
      return { args, run: (b) => m.updateGoal(b, { id, ...args }) };
    },
  },
  residences: {
    ids: ['r1', 'r2'],
    edit: (id, random, pick) => {
      const args = some(random, pick, { address: ['Ny gate 3'], propertyType: ['borettslag', 'selveier'], purchasePrice: [1_000_000], jointDebtShare: [0, 300_000], moveInDate: ['2016-01'], moveOutDate: ['2021-06', null], salePrice: [3_000_000, null] });
      return { args, run: (b) => updateResidence(b, { id, ...args }) };
    },
  },
};

/** What the app works out from the data: spending, income, the debts, and the balances the next month's work leaves. */
function figures(stored: ExportPayload) {
  const b = structuredClone(stored);
  categorizeRows(b);
  // Not a figure of its own: worked out again each time, except for a fixed amount.
  b.savings = b.savings?.map((s) => (s.mode === 'amount' ? s : { ...s, amount: 0 }));
  // Absent means 'auto'.
  b.dailyTransactions = b.dailyTransactions.map(({ categorySource, ...t }) => (categorySource === 'manual' ? { ...t, categorySource } : t));
  const later = structuredClone(b);
  runMonthlyWork(later, NEXT);
  return {
    spending: spendingAnalysis(b, MONTH, '2026-06-30'),
    rows: queryTransactions(b, { limit: 100 }),
    budget: budgetSummary(b, MONTH, MONTH),
    income: salaryAndTax(b, MONTH),
    billed: b.billedHours?.map((h) => [h.jobId, h.periodMonth, h.hours * h.rate]),
    debtTotal: totalNonMortgageDebt(b),
    debts: debtAnalysis(b),
    overview: overview(b, MONTH),
    goals: savingsAndGoals(b, MONTH),
    housing: housing(b, MONTH),
    balances: assetsAndDebts(b, MONTH),
    nextMonth: { netWorth: netWorth(later, NEXT), debts: later.debts, assets: later.assets, pension: later.pension, fixedExpenses: later.fixedExpenses, savings: later.savings },
  };
}

/** One save: the edit and the categories the app then sets. Null when the edit is refused or changes nothing. */
function save(stored: ExportPayload, edit: Edit): ExportPayload | null {
  const b = structuredClone(stored);
  try {
    edit.run(b);
  } catch {
    return null;
  }
  categorizeRows(b);
  return changedKeys(stored, b).length ? b : null;
}

const RUNS = 500;

describe('undo of one change after a later edit of the same row', () => {
  it.each(Object.keys(LISTS))('%s: refuses, or leaves the figures of the later edit alone', { timeout: 30_000 }, (list) => {
    const random = seeded(list.length * 7919);
    const pick: Pick = (xs) => xs[Math.floor(random() * xs.length)];
    let undone = 0;
    let refused = 0;
    for (let i = 0; i < RUNS; i++) {
      const before = start();
      const { ids, edit } = LISTS[list];
      const id = pick(ids);
      const first = edit(id, random, pick);
      const later = edit(id, random, pick);
      const after = save(before, first);
      const now = after && save(after, later);
      const alone = save(before, later);
      if (!after || !now || !alone) continue;
      const rowOf = (b: unknown) => (b as Record<string, Record<string, unknown>[]>)[list].find((x) => x.id === id)!;
      const wrote = (from: unknown, to: unknown) => Object.keys(later.args).filter((k) => !deepEqual(rowOf(from)[k], rowOf(to)[k]));
      // A value the row already had after the first edit: the data does not show that the later one set it too.
      if (wrote(before, alone).some((k) => !wrote(after, now).includes(k))) continue;
      const r = revertChange(now as never, after as never, before as never, changedKeys(before, after));
      if (r.conflicts) { refused += 1; continue; }
      undone += 1;
      const [got, want] = [figures(r.blob as never), figures(alone)];
      expect(got, `run ${i}: ${JSON.stringify({ before: rowOf(before), after: rowOf(after), now: rowOf(now), undone: rowOf(r.blob), alone: rowOf(alone) }, null, 1)}`).toEqual(want);
    }
    // Both ways are tried, else the edits above say nothing.
    expect(undone).toBeGreaterThan(5);
    expect(refused).toBeGreaterThan(5);
  });
});
