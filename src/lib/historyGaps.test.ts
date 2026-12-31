import { describe, it, expect } from 'vitest';
import type { BalanceSnapshot, CoOwner, Debt } from '../context/FinanceContext';
import { addMonthsKey } from './date';
import { debtPaydownVsPlan } from './debt';
import { goalPace } from './goalPace';
import { goalSourceSeries } from './goalProgress';
import { fillHistory, historyGaps, historyRuns, isFilledMonth, proposeHistoryFill, totalsAfterDeductions, type HistoryStores } from './historyGaps';
import { computeHistoryInsights } from './historyInsights';
import { comparableStart, netWorthFromSnapshot, netWorthSeriesFrom } from './netWorth';
import { buildManualSnapshot, snapshotBalances } from './snapshots';
import { yearReview } from './yearReview';

const NOW = '2026-12';
const debt = (over: Partial<Debt> = {}): Debt =>
  ({ id: 'car', name: 'Billån', type: 'consumer', balance: 100_000, rate: 6, minPayment: 2_500, ...over });
const snap = (debts?: Debt[], over: Record<string, unknown> = {}): BalanceSnapshot => ({
  assets: { portfolio: 1_000_000, savingsAccounts: [], bsu: 0, bufferAccount: 0, crypto: 0, houseValue: 0, houseDebt: 0 },
  housingMode: 'homeowner', homeowner: { rente: 5, nedbetalingstid: 20 }, transition: {},
  ...(debts ? { debts } : {}), ...over,
} as unknown as BalanceSnapshot);
const stores = (over: Partial<HistoryStores> = {}): HistoryStores => ({
  snapshots: {}, totals: {}, deductions: {}, live: snap([debt()]), coOwners: undefined, ...over,
});
/** One payment forward, as the bank charges it: the check of the way back. */
const forward = (b: number, rate: number, payment: number) => b * (1 + rate / 1200) - payment;

describe('historyGaps', () => {
  it('finds nothing when every month has its debts, or there is no debt anywhere', () => {
    expect(historyGaps(stores({ snapshots: { '2026-10': snap([debt()]), '2026-11': snap([debt()]) } }), NOW)).toEqual({});
    expect(historyGaps(stores({ snapshots: { '2026-10': snap() }, totals: { '2026-05': 900_000 }, live: snap([]) }), NOW)).toEqual({});
  });

  it('finds a month without debts and a month with only a total, and never this month', () => {
    const s = stores({ snapshots: { '2026-07': snap(), '2026-08': snap([debt()]), [NOW]: snap() }, totals: { '2026-06': 900_000, '2026-08': 900_000 } });
    expect(historyGaps(s, NOW)).toEqual({ '2026-06': ['debt'], '2026-07': ['debt'] });
  });

  it('takes a recorded month with no debt after the gap as proof that there was none', () => {
    const s = stores({ snapshots: { '2026-07': snap(), '2026-08': snap([]) } });
    expect(historyGaps(s, NOW)).toEqual({});
  });

  it('finds a gap in the middle', () => {
    const s = stores({ snapshots: { '2026-07': snap([debt()]), '2026-08': snap(), '2026-09': snap([]) }, live: snap([]) });
    expect(historyGaps(s, NOW)).toEqual({ '2026-08': ['debt'] });
  });

  it('asks about the share only in a month with a co-owner, and not of a snapshot', () => {
    const coOwners: CoOwner[] = [{ id: 'a', name: 'Kari', ownershipPct: 50, since: '2026-05' }];
    const home = snap(undefined, { assets: { ...snap().assets, houseValue: 4_000_000 } });
    const s = stores({ totals: { '2026-04': 1, '2026-05': 1 }, snapshots: { '2026-06': home }, live: snap([]), coOwners });
    expect(historyGaps(s, NOW)).toEqual({ '2026-05': ['share'] });
  });

  it('is closed by an answer, and by a zero answer too', () => {
    const s = stores({ totals: { '2026-06': 900_000 } });
    expect(historyGaps({ ...s, deductions: { '2026-06': { debt: 0 } } }, NOW)).toEqual({});
    expect(historyRuns({ ...s, deductions: { '2026-06': { debt: 0 } } }, NOW)[0]).toMatchObject({ months: ['2026-06'], open: [] });
  });
});

describe('proposeHistoryFill', () => {
  const range = { from: '2026-05', to: '2026-07' };
  const three = { '2026-05': snap(), '2026-06': snap(), '2026-07': snap() };

  it('works each debt out back from the next recorded month', () => {
    const s = stores({ snapshots: { ...three, '2026-08': snap([debt()]) } });
    const p = proposeHistoryFill(s, range, NOW);
    const july = p.months[2].debts[0].balance;
    expect(forward(july, 6, 2_500)).toBeCloseTo(100_000, -1);
    expect(p.months.map(m => m.debts[0].balance)).toEqual([...p.months.map(m => m.debts[0].balance)].sort((a, b) => b - a));
    expect(p.months[2]).toMatchObject({ before: 1_000_000, after: 1_000_000 - july });
    expect(p.debts[0]).toMatchObject({ id: 'car', from: '2026-05', level: false });
  });

  it('uses the payment of a linked fixed expense', () => {
    const linked = [{ id: 'e', name: 'Billån', amount: 5_000, type: 'fixed', destinationKind: 'debt', debtId: 'car' }];
    const p = proposeHistoryFill(stores({ snapshots: { ...three, '2026-08': snap([debt()], { fixedExpenses: linked }) } }), range, NOW);
    expect(forward(p.months[2].debts[0].balance, 6, 5_000)).toBeCloseTo(100_000, -1);
    expect(p.months[2].debts[0].minPayment).toBe(2_500);
  });

  it('meets a changed first balance and still ends in the recorded one', () => {
    const s = stores({ snapshots: { ...three, '2026-08': snap([debt()]) } });
    const plain = proposeHistoryFill(s, range, NOW);
    const p = proposeHistoryFill(s, { ...range, debts: [{ id: 'car', balance: 130_000 }] }, NOW);
    expect(p.months[0].debts[0].balance).toBe(130_000);
    const extra = p.months.map((m, i) => m.debts[0].balance - plain.months[i].debts[0].balance);
    expect(extra[1]).toBeCloseTo((extra[0] * 2) / 3, -1);
    expect(extra[2]).toBeCloseTo(extra[0] / 3, -1);
  });

  it('leaves a loan taken in the middle of the range out of the months before it', () => {
    const s = stores({ snapshots: { ...three, '2026-08': snap([debt()]) } });
    const p = proposeHistoryFill(s, { ...range, debts: [{ id: 'car', from: '2026-07' }] }, NOW);
    expect(p.months.map(m => m.debts.length)).toEqual([0, 0, 1]);
    expect(p.months[0].after).toBe(p.months[0].before);
  });

  it('adds the fixed principal back to a serial loan', () => {
    const months = Object.fromEntries(Array.from({ length: 36 }, (_, i) => [addMonthsKey(NOW, i - 36), snap()]));
    const serial = debt({ loanType: 'serial', minPayment: 2_500 }); // 500 of it is interest
    const p = proposeHistoryFill(stores({ snapshots: months, live: snap([serial]) }), { from: addMonthsKey(NOW, -36), to: addMonthsKey(NOW, -1) }, NOW);
    expect(p.months[0].debts[0]).toMatchObject({ balance: 172_000, minPayment: 2_860 });
    expect(p.months[35].debts[0]).toMatchObject({ balance: 102_000, minPayment: 2_510 });
  });

  it('works back at the rate of each month, and stores that rate', () => {
    const d = debt({ rate: 6, rateHistory: [{ ratePct: 3, until: '2026-05' }, { ratePct: 4, until: '2026-07' }] });
    const p = proposeHistoryFill(stores({ snapshots: { ...three, '2026-08': snap([d]) } }), range, NOW);
    const [may, june, july] = p.months.map(m => m.debts[0]);
    // The payment made in a month is charged that month's rate.
    expect(forward(july.balance, 6, 2_500)).toBeCloseTo(100_000, -1);
    expect(forward(june.balance, 4, 2_500)).toBeCloseTo(july.balance, -1);
    expect(forward(may.balance, 4, 2_500)).toBeCloseTo(june.balance, -1);
    expect([may.rate, june.rate, july.rate]).toEqual([3, 4, 4]);
    expect(may.rateHistory).toBeUndefined();
    expect(july.rateHistory).toEqual([{ ratePct: 3, until: '2026-05' }]);
  });

  it('takes a balance without a month as from the start, also when the month before has no such debt', () => {
    const s = stores({ snapshots: { '2026-04': snap([]), ...three, '2026-08': snap([debt()]) } });
    expect(proposeHistoryFill(s, range, NOW).months[0].debts).toEqual([]);
    const p = proposeHistoryFill(s, { ...range, debts: [{ id: 'car', balance: 120_000 }] }, NOW);
    expect(p.debts[0]).toMatchObject({ from: '2026-05', balance: 120_000 });
    expect(p.months.map(m => m.debts.length)).toEqual([1, 1, 1]);
  });

  it('does not count a refinanced loan twice in a gap between two recorded months', () => {
    const s = stores({ snapshots: { '2026-04': snap([debt({ id: 'old', balance: 120_000 })]), ...three, '2026-08': snap([debt({ id: 'new', balance: 118_000 })]) } });
    const p = proposeHistoryFill(s, range, NOW);
    expect(p.months.map(m => m.debts.map(d => [d.id, d.balance]))).toEqual([[['old', 120_000]], [['old', 120_000]], [['old', 120_000]]]);
    expect(p.debts.find(d => d.id === 'new')!.from > range.to).toBe(true);
  });

  it('meets both recorded balances when the loan is known on both sides', () => {
    const s = stores({ snapshots: { '2026-04': snap([debt({ balance: 200_000 })]), ...three, '2026-08': snap([debt()]) } });
    const b = proposeHistoryFill(s, range, NOW).months.map(m => m.debts[0].balance);
    expect(b[0]).toBeLessThan(200_000);
    expect(b[0]).toBeGreaterThan(b[1]);
    expect(b[2]).toBeGreaterThan(100_000);
  });

  it.each([
    ['a card', { revolving: true }],
    ['a card that is not paid in full', { type: 'credit_card' as const }],
    ['an unknown rate', { rateUnknown: true, rate: 0 }],
    ['an unknown payment', { minPaymentUnknown: true, minPayment: 0 }],
    ['a payment that is not a number', { minPayment: NaN }],
  ])('holds %s level and says so', (_n, over) => {
    const p = proposeHistoryFill(stores({ snapshots: three, live: snap([debt(over)]) }), range, NOW);
    expect(p.debts[0]).toMatchObject({ balance: 100_000, level: true });
  });

  it('holds a deferred student loan level only while it is deferred, and charges no interest in a free period', () => {
    const student = debt({ type: 'student', interestFreeUntil: '2026-07' });
    const p = proposeHistoryFill(stores({ snapshots: { ...three, '2026-08': snap([student]) } }), range, NOW);
    const [may, june, july] = p.months.map(m => m.debts[0].balance);
    expect(may).toBe(june);
    expect(june).toBeGreaterThan(july);
    const free = proposeHistoryFill(stores({ snapshots: { ...three, '2026-08': snap([debt({ interestFreeUntil: '2027-01' })]) } }), range, NOW);
    expect(free.months[2].debts[0].balance).toBe(102_500);
  });

  it('never gives a figure that is not a number', () => {
    const bad = debt({ balance: NaN, rate: NaN });
    const s = stores({ snapshots: { ...three, '2026-08': snap([bad, debt({ id: 'ok', rate: NaN })]) } });
    for (const m of proposeHistoryFill(s, range, NOW).months) {
      expect(Number.isFinite(m.after)).toBe(true);
      for (const d of m.debts) expect(Number.isFinite(d.balance)).toBe(true);
    }
  });

  it('refuses a range with nothing to fill, one over two groups, and an unknown debt', () => {
    const s = stores({ snapshots: { '2026-05': snap(), '2026-06': snap([debt()]), '2026-07': snap() } });
    expect(() => proposeHistoryFill(s, { from: '2026-06', to: '2026-06' }, NOW)).toThrow(/lacks debt/);
    expect(() => proposeHistoryFill(s, range, NOW)).toThrow(/one group/);
    expect(() => proposeHistoryFill(s, { from: '2026-05', to: '2026-05', debts: [{ id: 'x' }] }, NOW)).toThrow(/no debt with id/);
  });
});

describe('fillHistory', () => {
  it('stores the debts as an estimate and leaves the rest of the month as it was', () => {
    const s = stores({ snapshots: { '2026-07': snap(), '2026-08': snap([debt()]) } });
    const out = fillHistory(s, { from: '2026-07', to: '2026-07' }, NOW);
    const { debts, debtsEstimated, ...rest } = out.snapshots['2026-07'];
    expect(debts).toHaveLength(1);
    expect(debtsEstimated).toBe(true);
    expect(rest).toEqual(s.snapshots['2026-07']);
    expect(out.snapshots['2026-08']).toBe(s.snapshots['2026-08']);
    const after = { ...s, ...out };
    expect(historyGaps(after, NOW)).toEqual({});
    // Filled again: worked out from the recorded month, not from the estimate.
    expect(historyRuns(after, NOW)[0]).toMatchObject({ months: ['2026-07'], open: [], anchor: '2026-08' });
    expect(fillHistory(after, { from: '2026-07', to: '2026-07' }, NOW).snapshots).toEqual(out.snapshots);
  });

  it('takes debt out of a total only when the user says it is not out already', () => {
    const s = stores({ totals: { '2026-11': 900_000 } });
    const range = { from: '2026-11', to: '2026-11' };
    expect(() => fillHistory(s, range, NOW)).toThrow(/totalHasDebt/);
    expect(fillHistory(s, { ...range, totalHasDebt: true }, NOW).deductions).toEqual({ '2026-11': { debt: 0 } });
    const { deductions, snapshots } = fillHistory(s, { ...range, totalHasDebt: false }, NOW);
    expect(snapshots).toEqual({});
    expect(totalsAfterDeductions({ ...s, deductions })['2026-11']).toBe(900_000 - deductions['2026-11'].debt!);
    expect(deductions['2026-11'].debt).toBeGreaterThan(100_000);
  });

  it('keeps an answered total in reach after the debt is paid off, without losing its amount', () => {
    const s = stores({ totals: { '2026-11': 900_000 } });
    const range = { from: '2026-11', to: '2026-11' };
    const { deductions } = fillHistory(s, { ...range, totalHasDebt: false }, NOW);
    const paid = { ...s, deductions, live: snap([]) };
    expect(historyRuns(paid, NOW)[0]).toMatchObject({ months: ['2026-11'], open: [] });
    expect(fillHistory(paid, { ...range, totalHasDebt: false }, NOW).deductions).toEqual(deductions);
    expect(fillHistory(paid, { ...range, totalHasDebt: true }, NOW).deductions).toEqual({ '2026-11': { debt: 0 } });
  });

  describe('the share of a total', () => {
    const home = { portfolio: 0, houseValue: 4_000_000, houseDebt: 2_000_000 };
    const live = snap([], { assets: home, homeowner: { rente: 5, nedbetalingstid: 20, nedbetalingstidAsOf: NOW, currentMortgageBalanceAsOf: NOW } });
    const range = { from: '2026-09', to: '2026-11' };
    const totals = { '2026-09': 2_000_000, '2026-10': 2_000_000, '2026-11': 2_000_000 };
    const coOwners: CoOwner[] = [
      { id: 'a', name: 'Kari', ownershipPct: 50, until: '2026-10' },
      { id: 'b', name: 'Kari', ownershipPct: 25, since: '2026-11' },
    ];
    const s = stores({ totals, live, coOwners });

    it("takes the co-owner's part out by the share in force each month", () => {
      const { deductions } = fillHistory(s, { ...range, totalIsMine: false }, NOW);
      // Half of value less loan, then a quarter; the loan was higher before.
      expect(deductions['2026-10'].coOwners).toBeLessThan(1_000_000);
      expect(deductions['2026-10'].coOwners).toBeGreaterThan(980_000);
      expect(deductions['2026-11'].coOwners).toBeLessThan(500_000);
      expect(deductions['2026-11'].coOwners).toBeGreaterThan(490_000);
      expect(deductions['2026-11'].debt).toBeUndefined();
    });

    it('uses a typed amount only for the months it cannot work out', () => {
      const moved = { ...s, live: { ...live, homeowner: { ...live.homeowner, loanSince: '2026-10' } } };
      const worked = fillHistory(s, { ...range, totalIsMine: false }, NOW).deductions;
      const { deductions } = fillHistory(moved, { ...range, totalIsMine: false, coOwnerPart: 700_000 }, NOW);
      expect(deductions['2026-09'].coOwners).toBe(700_000);
      expect(deductions['2026-10'].coOwners).toBe(worked['2026-10'].coOwners);
      expect(deductions['2026-11'].coOwners).toBe(worked['2026-11'].coOwners);
    });

    it('works the mortgage back from the month its balance is from', () => {
      const entered = (month: string) => proposeHistoryFill(
        { ...s, live: { ...live, homeowner: { ...live.homeowner, currentMortgageBalanceAsOf: month, nedbetalingstidAsOf: month } } },
        { ...range, totalIsMine: false }, NOW).months.map(m => m.deductions!.coOwners);
      // The balance has stood since September, so the totals after it hold that balance.
      expect(entered('2026-09')).toEqual([1_000_000, 1_000_000, 500_000]);
      const later = entered('2026-10');
      expect(later[0]).toBeLessThan(1_000_000);
      expect(later.slice(1)).toEqual([1_000_000, 500_000]);
    });

    it('works a serial mortgage and its past rates back as the interest for the year does', () => {
      const part = (over: object) => proposeHistoryFill(
        { ...s, live: { ...live, homeowner: { ...live.homeowner, ...over } } }, { ...range, totalIsMine: false }, NOW).coOwnerPart!;
      // 240 payments left of 2 000 000: 8 333 a month, three months back, half of it.
      expect(part({ loanType: 'serial' })).toBe(Math.round(2_000_000 - (2_000_000 + 3 * (2_000_000 / 240)) / 2));
      // A lower rate before pays more principal, so more was owed then.
      expect(part({ rateHistory: [{ ratePct: 1, until: '2026-11' }] })).toBeLessThan(part({}));
    });

    it('stores 0 for "my own share", and moves every month by a changed amount', () => {
      expect(fillHistory(s, { ...range, totalIsMine: true }, NOW).deductions['2026-09']).toEqual({ coOwners: 0, ownPct: 50, debtPct: 50 });
      const worked = fillHistory(s, { ...range, totalIsMine: false }, NOW).deductions;
      const given = fillHistory(s, { ...range, totalIsMine: false, coOwnerPart: worked['2026-09'].coOwners! + 50_000 }, NOW).deductions;
      expect(given['2026-11'].coOwners! - worked['2026-11'].coOwners!).toBe(50_000);
    });

    it('asks for the amount when the home was another one then', () => {
      const moved = { ...s, live: { ...live, homeowner: { ...live.homeowner, loanSince: '2026-11' } } };
      expect(proposeHistoryFill(moved, { ...range, totalIsMine: false }, NOW).coOwnerPart).toBeNull();
      expect(() => fillHistory(moved, { ...range, totalIsMine: false }, NOW)).toThrow(/coOwnerPart/);
      expect(() => fillHistory(s, range, NOW)).toThrow(/totalIsMine/);
      expect(fillHistory(moved, { ...range, totalIsMine: false, coOwnerPart: 700_000 }, NOW).deductions['2026-10'].coOwners).toBe(700_000);
    });

    it('stops counting an answer when the co-owner is removed, and asks again when the share changes', () => {
      const filled = { ...s, ...fillHistory(s, { ...range, totalIsMine: false }, NOW) };
      expect(totalsAfterDeductions(filled)['2026-09']).toBeLessThan(1_100_000);
      expect(isFilledMonth(filled, '2026-09')).toBe(true);

      const alone = { ...filled, coOwners: [] };
      expect(totalsAfterDeductions(alone)).toEqual(totals);
      expect(historyGaps(alone, NOW)).toEqual({});
      expect(isFilledMonth(alone, '2026-09')).toBe(false);

      const changed = { ...filled, coOwners: [{ ...coOwners[0], ownershipPct: 40 }, coOwners[1]] };
      expect(historyGaps(changed, NOW)).toEqual({ '2026-09': ['share'], '2026-10': ['share'] });
      expect(totalsAfterDeductions(changed)).toMatchObject({ '2026-09': 2_000_000, '2026-11': totalsAfterDeductions(filled)['2026-11'] });
      expect(historyRuns(changed, NOW)[0].months).toEqual(['2026-09', '2026-10', '2026-11']);
      // The old split again: the old answer holds again.
      expect(totalsAfterDeductions({ ...changed, coOwners })).toEqual(totalsAfterDeductions(filled));
    });

    it('does not ask about a co-owner when no home is recorded around the month', () => {
      expect(historyGaps({ ...s, live: snap([]) }, NOW)).toEqual({});
      const homeEarlier = { ...s, snapshots: { '2026-08': live }, live: snap([]) };
      expect(historyGaps(homeEarlier, NOW)['2026-09']).toEqual(['share']);
    });
  });
});

describe('the readers', () => {
  const s = stores({ snapshots: { '2026-06': snap(), '2026-07': snap([debt()]), '2026-09': snap(), '2026-10': snap([debt({ balance: 90_000 })]) }, totals: { '2026-04': 800_000 } });
  const gaps = historyGaps(s, NOW);

  it('the chart keeps the values and marks the months, with what is worked out from them', () => {
    const keys = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'];
    const series = netWorthSeriesFrom(s.snapshots, s.totals, keys, 1, gaps);
    expect(series.map(p => p.value)).toEqual(netWorthSeriesFrom(s.snapshots, s.totals, keys, 1).map(p => p.value));
    expect(series.map(p => p.incomplete === true)).toEqual([true, true, true, false, true, true]);
    expect(comparableStart(series)?.monthKey).toBe('2026-07');
    expect(comparableStart(series.slice(0, 3))).toBeNull();
  });

  it('growth, the year and a net-worth goal leave them out', () => {
    expect(computeHistoryInsights(s.snapshots, s.totals, 1_000_000, NOW).equity6).not.toBeNull();
    expect(computeHistoryInsights(s.snapshots, s.totals, 1_000_000, NOW, gaps).equity6).toBeNull();
    const review = yearReview(2026, {
      transactions: [], incomeByMonth: {}, totalFixedExpenses: 0, payslips: {}, snapshots: s.snapshots,
      netWorthHistory: s.totals, historyGaps: gaps, currentNetWorth: 950_000, nowMonthKey: NOW,
    });
    expect(review).toMatchObject({ netWorthStartMonth: '2026-07', netWorthChange: 50_000, netWorthLeftOut: ['2026-04', '2026-06', '2026-09'] });
    const goal = { id: 'g', name: 'g', source: 'totalEquity', targetAmount: 1 } as never;
    expect(goalSourceSeries(goal, s.snapshots, gaps).map(p => p.monthKey)).toEqual(['2026-07', '2026-10']);
  });

  it('say when a figure rests on an estimate', () => {
    const filled = (m: string) => m === '2026-06';
    expect(computeHistoryInsights(s.snapshots, s.totals, 1_000_000, NOW, {}, filled).equity6).toMatchObject({ estimated: true });
    expect(computeHistoryInsights(s.snapshots, s.totals, 1_000_000, NOW).equity6).not.toHaveProperty('estimated');
    const review = (over = {}) => yearReview(2026, {
      transactions: [], incomeByMonth: {}, totalFixedExpenses: 0, payslips: {}, snapshots: s.snapshots,
      netWorthHistory: {}, currentNetWorth: 950_000, nowMonthKey: NOW, ...over,
    });
    expect(review({ isFilled: filled }).netWorthEstimated).toBe(true);
    expect(review({ isFilled: (m: string) => m === '2026-09' }).netWorthEstimated).toBe(false);
    const goal = { id: 'g', name: 'g', source: 'totalEquity', targetAmount: 1 } as never;
    expect(goalPace(goalSourceSeries(goal, s.snapshots, {}, filled), 1).estimated).toBe(true);
    expect(goalPace(goalSourceSeries(goal, s.snapshots), 1)).not.toHaveProperty('estimated');
    expect(goalPace(goalSourceSeries({ ...(goal as object), source: 'portfolio' } as never, s.snapshots, {}, filled), 1)).not.toHaveProperty('estimated');
  });

  it('the year has no change when only one month can be compared', () => {
    const one = yearReview(2025, {
      transactions: [], incomeByMonth: {}, totalFixedExpenses: 0, payslips: {}, netWorthHistory: {}, currentNetWorth: 1, nowMonthKey: NOW,
      snapshots: { '2025-11': snap(), '2025-12': snap([debt()]) }, historyGaps: { '2025-11': ['debt'] },
    });
    expect(one).toMatchObject({ netWorthStartMonth: '2025-12', netWorthEnd: 900_000, netWorthChange: null });
  });

  it('debt against its plan reads recorded months only', () => {
    expect(debtPaydownVsPlan(s.snapshots).points.map(p => p.monthKey)).toEqual(['2026-07', '2026-10']);
  });

  it('a hand edit keeps missing debts missing, and ends an estimate only when a debt changes', () => {
    const rates = { savingsTargetPercent: 0, growthReturnRate: 0, houseGrowthRate: 0 };
    const edit = (base: BalanceSnapshot, over = {}) => buildManualSnapshot(base, { ...snapshotBalances(base, rates), ...over }, '2026-06');
    expect('debts' in edit(snap(), { crypto: 5 })).toBe(false);
    const filled = { ...snap([debt()]), debtsEstimated: true };
    expect(edit(filled, { crypto: 5 }).debtsEstimated).toBe(true);
    expect(edit(filled, { debts: [debt({ balance: 1 })] })).not.toHaveProperty('debtsEstimated');
    expect(netWorthFromSnapshot(edit(filled))).toBe(900_000);
  });
});
