import { describe, it, expect } from 'vitest';
import { savingsSharesRatio, savingsSplit, savingsRateStatus, savingsContributionTotal, resolveSavingsForMonth, capSavingsToTotal, targetRateOfIncome, planSavingsRateSeries, savingsBase, resolveSavingsAmounts, percentOfSavingsBase, draftSavingsRows, savingsForMonth, savingsContributionsForMonth, type MonthSavingsInput } from './savingsRate';
import { calcRecommendations } from './calculations';
import type { MonthlyCashflowRow } from './monthlyCashflow';
import type { BalanceSnapshot, FixedExpense, Saving } from '../context/FinanceContext';

const row = (month: string, income: number, rate: number, measured = true): MonthlyCashflowRow => ({
  month, income, variable: 0, expenses: 0, saved: 0, net: 0, rate, measured,
});

describe('savingsRateStatus', () => {
  it('flags a trailing average under the target', () => {
    const rows = [row('2026-01', 50000, 30), row('2026-02', 50000, 10), row('2026-03', 50000, 8)];
    const s = savingsRateStatus(rows, 20)!;
    expect(s.trailingRate).toBeCloseTo(16, 5); // (30+10+8)/3
    expect(s.belowTarget).toBe(true);
    expect(s.shortfallPp).toBeCloseTo(4, 5);
    expect(s.months).toBe(3);
  });

  it('does not flag when the trailing average meets the target', () => {
    const rows = [row('2026-01', 50000, 22), row('2026-02', 50000, 25), row('2026-03', 50000, 20)];
    const s = savingsRateStatus(rows, 20)!;
    expect(s.belowTarget).toBe(false);
    expect(s.shortfallPp).toBe(0);
  });

  it('skips months with no income so a data gap does not fake a decline', () => {
    // Only the last real month counts; the zero-income month is ignored.
    const rows = [row('2026-01', 0, 0), row('2026-02', 0, 0), row('2026-03', 50000, 25)];
    const s = savingsRateStatus(rows, 20)!;
    expect(s.months).toBe(1);
    expect(s.trailingRate).toBeCloseTo(25, 5);
    expect(s.belowTarget).toBe(false);
  });

  it('skips unmeasured months so a pre-bank-sync gap does not fake a high rate', () => {
    // The two 55% months have no logged spend — they only look good because
    // nothing was recorded. Only the measured month should count.
    const rows = [row('2026-01', 50000, 55, false), row('2026-02', 50000, 55, false), row('2026-03', 50000, 10)];
    const s = savingsRateStatus(rows, 20)!;
    expect(s.months).toBe(1);
    expect(s.trailingRate).toBeCloseTo(10, 5);
    expect(s.belowTarget).toBe(true);
  });

  it('returns null when there are no real months in the window', () => {
    const rows = [row('2026-02', 0, 0), row('2026-03', 0, 0)];
    expect(savingsRateStatus(rows, 20)).toBeNull();
  });

  it('honours a custom window length', () => {
    const rows = [row('2026-01', 50000, 40), row('2026-02', 50000, 10), row('2026-03', 50000, 10)];
    // window 2 → average of the last two months (10, 10)
    expect(savingsRateStatus(rows, 20, 2)!.trailingRate).toBeCloseTo(10, 5);
  });
});

const sav = (amount: number, destinationKind: Saving['destinationKind'] = 'portfolio'): Saving =>
  ({ id: `s-${amount}-${destinationKind}`, name: 'x', amount, destinationKind });

describe('savingsSplit and savingsSharesRatio', () => {
  const s = (destinationKind: Saving['destinationKind'], amount: number, paused?: boolean) =>
    ({ id: destinationKind, name: '', amount, destinationKind, paused }) as Saving;
  const ratio = (savings: Saving[], planned: number, today = 0.5) => savingsSharesRatio(savingsSplit(savings, planned), today);
  it('gives the transfers their own place and the rest of the plan today\'s ratio', () => {
    // (3 000 to funds + 2 000 not set up x 0.5) / 6 000.
    expect(ratio([s('portfolio', 3000), s('bufferAccount', 1000), s('bsu', 500, true)], 6000)).toBeCloseTo(4000 / 6000, 12);
    expect(ratio([s('bufferAccount', 2000)], 6000, 0.75)).toBeCloseTo(4000 * 0.75 / 6000, 12);
  });
  it('uses the transfers alone when they fill the plan or are more than it', () => {
    for (const planned of [4000, 3000, 0, -500, NaN]) expect(ratio([s('portfolio', 3000), s('savingsAccount', 1000)], planned)).toBe(0.75);
  });
  it('is today\'s ratio when no transfer moves anything', () => {
    for (const planned of [5000, 0, -1, NaN]) {
      expect(ratio([], planned, 0.3)).toBeCloseTo(0.3, 12);
      expect(ratio([s('portfolio', 1000, true)], planned, 0.3)).toBeCloseTo(0.3, 12);
    }
    expect(savingsSharesRatio(undefined, 0.3)).toBe(0.3);
  });
});

describe('savingsContributionTotal', () => {
  it('sums every savings destination', () => {
    const total = savingsContributionTotal([
      sav(5000, 'savingsAccount'),
      sav(2000, 'bufferAccount'),
      sav(4000, 'portfolio'),
      sav(1000, 'bsu'),
    ]);
    expect(total).toBe(12000);
  });

  it('is 0 for an empty list', () => {
    expect(savingsContributionTotal([])).toBe(0);
  });

  it('ignores a NaN/undefined amount instead of poisoning the total', () => {
    const bad = { ...sav(0, 'savingsAccount'), amount: undefined as unknown as number };
    expect(savingsContributionTotal([bad, sav(5000, 'savingsAccount')])).toBe(5000);
  });

  it('leaves a paused saving out, so pausing frees the money for spending', () => {
    expect(savingsContributionTotal([{ ...sav(5000), paused: true }, sav(2000, 'bsu')])).toBe(2000);
  });
});

describe('resolveSavingsForMonth / capSavingsToTotal', () => {
  const kr = (id: string, amount: number, dest: Saving['destinationKind'] = 'bufferAccount'): Saving =>
    ({ id, name: id, amount, destinationKind: dest });
  const rest = (id: string): Saving => ({ id, name: id, amount: 0, mode: 'rest', destinationKind: 'portfolio' });
  // base 30 000, plan 65 % → 19 500.
  const base = 30000;

  it('is the plan when the month is not adjusted', () => {
    const rows = [kr('buffer', 500), rest('fund')];
    expect(resolveSavingsForMonth(rows, base, 65, undefined)).toEqual(resolveSavingsAmounts(rows, base, 65));
  });

  it('lets a rest row give way first', () => {
    const out = resolveSavingsForMonth([kr('buffer', 500), rest('fund')], base, 65, 5000);
    expect(out.map(s => s.amount)).toEqual([500, 4500]);
  });

  it('moves nothing in a month set to 0', () => {
    const out = resolveSavingsForMonth([kr('buffer', 2000), rest('fund')], base, 65, 0);
    expect(savingsContributionTotal(out)).toBe(0);
  });

  it('cuts fixed transfers by the same share when the month is below them', () => {
    const out = resolveSavingsForMonth([kr('a', 3000), kr('b', 1000), rest('fund')], base, 65, 2000);
    expect(out.map(s => s.amount)).toEqual([1500, 500, 0]);
  });

  it('adds up to the adjusted amount to the krone', () => {
    const out = capSavingsToTotal([kr('a', 1), kr('b', 1), kr('c', 1)], 1);
    expect(savingsContributionTotal(out)).toBe(1);
  });

  it('leaves a paused row alone and returns the same array when within the cap', () => {
    const rows = [{ ...kr('a', 4000), paused: true }, kr('b', 1000)];
    expect(capSavingsToTotal(rows, 2000)).toBe(rows);
    expect(capSavingsToTotal(rows, 500).map(s => s.amount)).toEqual([4000, 500]);
  });

  it('does not change the plan for other months', () => {
    const rows = [kr('buffer', 500), rest('fund')];
    resolveSavingsForMonth(rows, base, 65, 0);
    expect(resolveSavingsAmounts(rows, base, 65)[1].amount).toBe(19000);
  });
});

describe('targetRateOfIncome', () => {
  // income 50k, fixed expenses 30k → savings base 20k; a 20 % target is 4k = 8 % of income.
  const plan = { income: 50000, fixedTotal: 30000, planContributions: 0, planPaydown: 0, paydownPrincipal: 0, targetPct: 20 };

  it('restates a base-share target as a share of income', () => {
    expect(targetRateOfIncome(plan)).toBe(8);
  });

  it('does not move when the target is fully automated', () => {
    // The old formula added 20 % of what the 4k transfer left on top of it: 14.4 %.
    expect(targetRateOfIncome({ ...plan, planContributions: 4000 })).toBe(8);
  });

  it('does not move when the target is partly automated', () => {
    // 1k moves, 3k is still unallocated: the plan still sets aside 4k.
    expect(targetRateOfIncome({ ...plan, planContributions: 1000 })).toBe(8);
  });

  it('follows transfers that move more than the target', () => {
    expect(targetRateOfIncome({ ...plan, planContributions: 6000 })).toBe(12);
  });

  it('counts a plan paydown once, as principal', () => {
    // 2k of the 30k fixed is a plan paydown: the base is 22k, the target 4.4k.
    // 2k transfers + 2k paydown leave 0.4k unallocated. 4.4k = 8.8 % of income.
    expect(targetRateOfIncome({ ...plan, planContributions: 2000, planPaydown: 2000, paydownPrincipal: 2000 })).toBe(8.8);
  });

  it('adds the principal of an ordinary loan payment on top', () => {
    expect(targetRateOfIncome({ ...plan, paydownPrincipal: 1000 })).toBe(10);
  });

  it('matches the rate the plan reaches when the user follows it', () => {
    // Spend what calcRecommendations recommends on top of the fixed expenses
    // and the share of income kept is the target.
    for (const planContributions of [0, 1000, 4000, 6000]) {
      const r = calcRecommendations(plan.income, plan.income, plan.fixedTotal + planContributions, 0, plan.targetPct, planContributions);
      const kept = ((plan.income - plan.fixedTotal - r.recommendedSpending) / plan.income) * 100;
      expect(targetRateOfIncome({ ...plan, planContributions })).toBeCloseTo(kept, 5);
    }
  });

  it('keeps the transfers when fixed expenses use up the income', () => {
    expect(targetRateOfIncome({ ...plan, fixedTotal: 60000, planContributions: 5000 })).toBe(10);
  });

  it('is only the transfers and principal with no target', () => {
    expect(targetRateOfIncome({ ...plan, targetPct: 0 })).toBe(0);
    expect(targetRateOfIncome({ ...plan, targetPct: 0, planContributions: 1000, paydownPrincipal: 500 })).toBe(3);
  });

  it('returns 0 for a month with no income', () => {
    expect(targetRateOfIncome({ ...plan, income: 0, planContributions: 5000 })).toBe(0);
    expect(targetRateOfIncome({ ...plan, income: -1000, planContributions: 5000 })).toBe(0);
    expect(targetRateOfIncome({ ...plan, income: NaN, planContributions: 5000 })).toBe(0);
  });

  it('never returns NaN from a hand-edited input', () => {
    expect(targetRateOfIncome({ ...plan, targetPct: NaN })).toBe(0);
    expect(targetRateOfIncome({ ...plan, fixedTotal: NaN })).toBe(0);
    expect(targetRateOfIncome({ ...plan, fixedTotal: NaN, planContributions: 2000 })).toBe(4);
    expect(targetRateOfIncome({ ...plan, planContributions: NaN, planPaydown: NaN, paydownPrincipal: NaN })).toBe(8);
    expect(targetRateOfIncome({ ...plan, targetPct: 250 })).toBe(40);
  });
});

describe('planSavingsRateSeries', () => {
  it('is the share of income left after the consumption fixed expenses', () => {
    const rows = planSavingsRateSeries(['2026-06', '2026-07'], {}, 50000, 30000);
    // (50000 − 30000) / 50000 = 40%
    expect(rows.map((r) => r.rate)).toEqual([40, 40]);
    expect(rows.map((r) => r.income)).toEqual([50000, 50000]);
  });

  it('uses a manual monthly income override when present', () => {
    const rows = planSavingsRateSeries(['2026-06', '2026-07'], { '2026-07': 80000 }, 50000, 40000);
    expect(rows[0].rate).toBe(20);  // (50000 − 40000) / 50000
    expect(rows[1].rate).toBe(50);  // (80000 − 40000) / 80000
  });

  // The whole point of the plan series: it must not vary with transactions, and
  // it must have a value for every month (no "unmeasured" gaps to blank out).
  it('marks every month measured, so no month is blanked from the chart', () => {
    const rows = planSavingsRateSeries(['2026-01', '2026-02', '2026-03'], {}, 50000, 10000);
    expect(rows.every((r) => r.measured)).toBe(true);
    expect(rows).toHaveLength(3);
  });

  it('returns 0 rather than dividing by zero when income is absent', () => {
    expect(planSavingsRateSeries(['2026-07'], {}, 0, 10000)[0].rate).toBe(0);
  });

  it('goes negative when fixed expenses exceed income', () => {
    expect(planSavingsRateSeries(['2026-07'], {}, 20000, 30000)[0].rate).toBe(-50);
  });
});

// A savings transfer is not consumption. Four different screens have now shipped
// the same defect — dividing by, or bucketing against, `totalFixedExpenses`
// (which HOLDS the savings) where consumption-only was meant. These pin the
// arithmetic every one of those call sites has to do, so the next screen that
// needs "what do they actually spend" has a named, tested quantity to copy.
describe('consumption vs the raw fixed-expense total', () => {
  const bills: FixedExpense[] = [
    { id: 'a', name: 'Boliglån', amount: 18000, type: 'fixed' },
    { id: 'b', name: 'Mat', amount: 6000, type: 'variable' },
    { id: 'c', name: 'Spotify', amount: 139, type: 'subscription' },
  ];
  const savings: Saving[] = [
    { id: 'd', name: 'Aksjer og fond', amount: 13444, destinationKind: 'portfolio' },
    { id: 'e', name: 'Ferie/Gaver', amount: 500, destinationKind: 'savingsAccount', savingsAccountId: 's1' },
  ];
  const consumption = bills.reduce((n, e) => n + e.amount, 0);
  const contributions = savingsContributionTotal(savings);

  it('separates the reserved total into consumption and saving with nothing lost', () => {
    expect(contributions).toBe(13944);
    expect(consumption).toBe(24139);
    // What `totalFixedExpenses` means: everything reserved before free-to-spend.
    expect(consumption + contributions).toBe(38083);
  });

  it('a mortgage paydown counts as consumption, not saving', () => {
    // Only the principal builds equity and the expense holds the gross payment,
    // so counting it whole would overstate the rate — which is why paydown stays
    // a FixedExpense and never becomes a Saving.
    const withPaydown: FixedExpense[] = [
      ...bills,
      { id: 'f', name: 'Ekstra avdrag', amount: 2000, type: 'fixed', destinationKind: 'mortgage' },
    ];
    expect(savingsBase(55491, withPaydown)).toBe(55491 - consumption - 2000);
  });
});

describe('savingsBase / resolveSavingsAmounts', () => {
  const bill = (id: string, amount: number): FixedExpense => ({ id, name: id, amount, type: 'fixed' });
  const pctSaving = (id: string, percent: number): Saving =>
    ({ id, name: id, amount: 0, mode: 'percent', percent, destinationKind: 'portfolio' });
  const krSaving = (id: string, amount: number): Saving =>
    ({ id, name: id, amount, mode: 'amount', destinationKind: 'savingsAccount', savingsAccountId: 's1' });
  // The pool a saving is a share of, for an income and a bill list.
  const poolOf = (income: number, bills: FixedExpense[]) => savingsBase(income, bills);

  it('bases the pool on the expenses alone — savings are not subtracted', () => {
    // 55 491 − 18 000 consumption. The savings array is not part of this at all.
    expect(savingsBase(55491, [bill('rent', 18000)])).toBe(37491);
  });

  it('resolves a percentage row against that pool', () => {
    // base 30 000 → 50% → 15 000.
    const pool = poolOf(50000, [bill('rent', 20000)]);
    expect(resolveSavingsAmounts([pctSaving('fund', 50)], pool, 20)[0].amount).toBe(15000);
  });

  it('follows income up — the whole point of the feature', () => {
    const bills = [bill('rent', 20000)];
    const lean = resolveSavingsAmounts([pctSaving('fund', 50)], poolOf(50000, bills), 20)[0].amount;
    const fat = resolveSavingsAmounts([pctSaving('fund', 50)], poolOf(70000, bills), 20)[0].amount;
    expect(lean).toBe(15000);
    expect(fat).toBe(25000);
  });

  it('leaves fixed-amount savings alone', () => {
    const rows = [krSaving('buffer', 500)];
    const out = resolveSavingsAmounts(rows, poolOf(90000, [bill('rent', 20000)]), 20);
    // Same array identity: nothing to resolve, so memoized callers don't churn.
    expect(out).toBe(rows);
  });

  it('shrinks a percentage saving when the month is lean', () => {
    const pool = poolOf(21000, [bill('rent', 20000)]);
    expect(resolveSavingsAmounts([pctSaving('fund', 50)], pool, 20)[0].amount).toBe(500);
  });

  it('resolves to 0 rather than negative when consumption exceeds income', () => {
    const pool = poolOf(30000, [bill('rent', 40000)]);
    expect(resolveSavingsAmounts([pctSaving('fund', 50)], pool, 20)[0].amount).toBe(0);
  });

  it('guards a NaN or non-positive percent by keeping the stored amount', () => {
    const rows: Saving[] = [
      { id: 'a', name: 'a', amount: 700, mode: 'percent', percent: NaN, destinationKind: 'bsu' },
      { id: 'b', name: 'b', amount: 800, mode: 'percent', percent: 0, destinationKind: 'bsu' },
    ];
    const out = resolveSavingsAmounts(rows, 30000, 20);
    expect(out.map(e => e.amount)).toEqual([700, 800]);
  });

  it('feeds savingsContributionTotal the resolved amount', () => {
    const pool = poolOf(50000, [bill('rent', 20000)]);
    expect(savingsContributionTotal(resolveSavingsAmounts([pctSaving('fund', 50)], pool, 20))).toBe(15000);
  });
});

describe('resolveSavingsAmounts — rest rows', () => {
  const krSaving = (id: string, amount: number): Saving =>
    ({ id, name: id, amount, mode: 'amount', destinationKind: 'bufferAccount' });
  const pctSaving = (id: string, percent: number): Saving =>
    ({ id, name: id, amount: 0, mode: 'percent', percent, destinationKind: 'portfolio' });
  const restSaving = (id: string): Saving =>
    ({ id, name: id, amount: 0, mode: 'rest', destinationKind: 'portfolio' });

  // base 30 000 (50 000 income − 20 000 of bills), target 65 % → 19 500.
  const base = 30000;

  it('takes what the other savings leave of the target', () => {
    const rows = [krSaving('buffer', 500), restSaving('fund')];
    expect(resolveSavingsAmounts(rows, base, 65)[1].amount).toBe(19000);
  });

  it('counts a percentage sibling at its resolved amount, not its stored one', () => {
    // 10 % of 30 000 = 3 000, so the rest is 19 500 − 3 000.
    const out = resolveSavingsAmounts([pctSaving('bsu', 10), restSaving('fund')], base, 65);
    expect(out[0].amount).toBe(3000);
    expect(out[1].amount).toBe(16500);
  });

  it('follows income up, like a percentage row', () => {
    const rows = [krSaving('buffer', 500), restSaving('fund')];
    // 60 000 income − 20 000 of bills → base 40 000, target 65 % → 26 000.
    expect(resolveSavingsAmounts(rows, 40000, 65)[1].amount).toBe(25500);
  });

  it('resolves to 0 rather than negative when the target is already spoken for', () => {
    const rows = [krSaving('buffer', 25000), restSaving('fund')];
    expect(resolveSavingsAmounts(rows, base, 65)[1].amount).toBe(0);
  });

  it('splits the pool evenly between two rest rows, to the exact krone', () => {
    const out = resolveSavingsAmounts([krSaving('buffer', 501), restSaving('a'), restSaving('b')], base, 65);
    // 19 500 − 501 = 18 999 → 9 500 / 9 499, summing exactly.
    expect(out[1].amount + out[2].amount).toBe(18999);
    expect(out[1].amount).toBe(9500);
  });

  it('does not let a paused sibling claim part of the target', () => {
    const rows = [{ ...krSaving('buffer', 500), paused: true }, restSaving('fund')];
    expect(resolveSavingsAmounts(rows, base, 65)[1].amount).toBe(19500);
  });

  it('does not split the pool with a paused rest row', () => {
    const rows = [krSaving('buffer', 500), restSaving('fund'), { ...restSaving('old'), paused: true }];
    const out = resolveSavingsAmounts(rows, base, 65);
    expect(out[1].amount).toBe(19000);
    expect(savingsContributionTotal(out)).toBe(19500);
  });

  it('sizes a dialog draft by the dialog\'s pause state, not the stored one', () => {
    const stored = { ...restSaving('fund'), amount: 3000, paused: true };
    const rows = [krSaving('buffer', 500), stored];
    const resumed = draftSavingsRows(rows, stored, 'fund', { amount: 3000, mode: 'rest', paused: false });
    expect(resolveSavingsAmounts(resumed, base, 65)[1].amount).toBe(19000);
    const stillPaused = draftSavingsRows(rows, stored, 'fund', { amount: 3000, mode: 'rest', paused: true });
    expect(resolveSavingsAmounts(stillPaused, base, 65)[1].amount).toBe(3000);
  });

  it('appends a new draft to the list', () => {
    const rows = [krSaving('buffer', 500)];
    const out = draftSavingsRows(rows, undefined, '__draft__', { name: 'new', amount: 0, mode: 'rest', paused: false });
    expect(out).toHaveLength(2);
    expect(resolveSavingsAmounts(out, base, 65)[1].amount).toBe(19000);
  });

  it('lets rest win over a stale percentage on the same row', () => {
    const rows: Saving[] = [
      { id: 'f', name: 'f', amount: 0, mode: 'rest', percent: 10, destinationKind: 'portfolio' },
    ];
    expect(resolveSavingsAmounts(rows, base, 65)[0].amount).toBe(19500);
  });
});

describe('kr ⇄ % round-trip', () => {
  // The panel converts a fixed amount into a share of the base when you flip a
  // row to %. Switching a unit must not move the money, so the share has to
  // carry enough precision to resolve back to the same krone.
  const shareOfBase = (amount: number, base: number) => percentOfSavingsBase(amount, base);

  it('returns the same kroner after kr → % → kr', () => {
    for (const base of [31_491, 23_750, 51_491, 9_806, 7]) {
      for (const amount of [500, 1, 13_444, 6_270, Math.floor(base / 3)]) {
        if (amount > base) continue;
        const pct = shareOfBase(amount, base);
        const rows: Saving[] = [
          { id: 's', name: 's', amount: 0, mode: 'percent', percent: pct, destinationKind: 'portfolio' },
        ];
        expect(resolveSavingsAmounts(rows, base, 20)[0].amount).toBe(amount);
      }
    }
  });
});

describe('savingsForMonth / savingsContributionsForMonth', () => {
  const NOW = '2026-06';
  const fixed = (amount: number): FixedExpense[] => [{ id: 'rent', name: 'Rent', amount, type: 'fixed' }];
  const kr = (id: string, amount: number): Saving => ({ id, name: id, amount, destinationKind: 'bufferAccount' });
  const pct = (id: string, percent: number): Saving =>
    ({ id, name: id, amount: 0, mode: 'percent', percent, destinationKind: 'portfolio' });
  const rest = (id: string): Saving => ({ id, name: id, amount: 0, mode: 'rest', destinationKind: 'portfolio' });
  // A recorded month only needs the fields the resolver reads.
  const snap = (fixedExpenses: FixedExpense[] | undefined, savings: Saving[] | undefined) =>
    ({ fixedExpenses, savings } as unknown as BalanceSnapshot);

  const data = (over: Partial<MonthSavingsInput> = {}): MonthSavingsInput => ({
    housingMode: 'homeowner',
    savings: [kr('buffer', 1000), pct('fund', 10)],
    savingsTargetPercent: 50,
    savingsMonthOverrides: {},
    balanceSnapshots: {},
    fixedExpenses: fixed(10000),
    ...over,
  });

  it('resolves a live month against that month\'s own income', () => {
    // pool = income - 10 000; the 10 % row follows it.
    expect(savingsContributionsForMonth(data(), '2026-06', NOW, 40000)).toBe(1000 + 3000);
    expect(savingsContributionsForMonth(data(), '2026-05', NOW, 50000)).toBe(1000 + 4000);
  });

  it('reads a past month\'s recorded savings as-is, not re-resolved against today', () => {
    const d = data({ balanceSnapshots: { '2026-04': snap(fixed(8000), [kr('old', 700), pct('fund', 10)]) } });
    // The recorded percent row keeps its stored 0 amount: snapshots are never resolved.
    expect(savingsContributionsForMonth(d, '2026-04', NOW, 40000)).toBe(700);
  });

  it('a recorded month without a savings list moves nothing', () => {
    const d = data({ balanceSnapshots: { '2026-04': snap(fixed(8000), undefined) } });
    expect(savingsContributionsForMonth(d, '2026-04', NOW, 40000)).toBe(0);
  });

  it('caps a recorded month to its adjustment', () => {
    const d = data({
      balanceSnapshots: { '2026-04': snap(fixed(8000), [kr('a', 3000), kr('b', 1000)]) },
      savingsMonthOverrides: { '2026-04': 2000 },
    });
    expect(savingsForMonth(d, '2026-04', NOW, 40000).map(s => s.amount)).toEqual([1500, 500]);
  });

  it('resolves a live month\'s adjustment so a rest row gives way first', () => {
    const d = data({ savings: [kr('buffer', 500), rest('fund')], savingsMonthOverrides: { '2026-06': 5000 } });
    expect(savingsForMonth(d, '2026-06', NOW, 40000).map(s => s.amount)).toEqual([500, 4500]);
    // The adjustment is only that month's: the month after follows the plan
    // (rest = 50 % of a 30 000 pool, minus the 500 buffer).
    expect(savingsContributionsForMonth(d, '2026-07', NOW, 40000)).toBe(15000);
  });

  it('a past month without a snapshot resolves live savings against the live list', () => {
    expect(savingsContributionsForMonth(data(), '2026-01', NOW, 30000)).toBe(1000 + 2000);
  });

  it('treats a non-finite income as no pool instead of leaking NaN', () => {
    expect(savingsContributionsForMonth(data(), '2026-06', NOW, NaN)).toBe(1000);
  });

  // The derivation FinanceContext ran inline for the viewed month before it
  // moved here, kept verbatim so the context's result stays pinned to it.
  const contextDerivation = (d: MonthSavingsInput, monthKey: string, nowKey: string, income: number): Saving[] => {
    const fromSnapshot = monthKey < nowKey && d.balanceSnapshots[monthKey]?.fixedExpenses !== undefined;
    const viewFixed = fromSnapshot ? d.balanceSnapshots[monthKey].fixedExpenses! : d.fixedExpenses;
    const pool = savingsBase(income, viewFixed);
    const live = resolveSavingsAmounts(d.savings, pool, d.savingsTargetPercent);
    const plan = fromSnapshot ? (d.balanceSnapshots[monthKey].savings ?? []) : live;
    const monthSaving = d.savingsMonthOverrides[monthKey];
    if (monthSaving === undefined) return plan;
    return fromSnapshot
      ? capSavingsToTotal(plan, monthSaving)
      : resolveSavingsForMonth(d.savings, pool, d.savingsTargetPercent, monthSaving);
  };

  it('matches the context\'s viewed-month derivation in every branch', () => {
    const recorded = { '2026-04': snap(fixed(8000), [kr('a', 3000), pct('fund', 10)]), '2026-03': snap(undefined, [kr('x', 9)]) };
    const variants = [
      data(),
      data({ savings: [kr('buffer', 500), rest('fund')] }),
      data({ balanceSnapshots: recorded }),
      data({ balanceSnapshots: recorded, savingsMonthOverrides: { '2026-04': 1200, '2026-06': 2500, '2026-03': 0 } }),
      data({ savings: [kr('buffer', 500), rest('fund'), pct('p', 5)], savingsMonthOverrides: { '2026-06': 800, '2026-08': 99999 } }),
    ];
    for (const d of variants) {
      for (const month of ['2026-03', '2026-04', '2026-05', '2026-06', '2026-08']) {
        for (const income of [0, 25000, 61234]) {
          expect(savingsForMonth(d, month, NOW, income)).toEqual(contextDerivation(d, month, NOW, income));
        }
      }
    }
  });
});

describe('the plan\'s loan paydowns count toward the target', () => {
  const rest: Saving = { id: 'r', name: 'r', amount: 0, mode: 'rest', destinationKind: 'portfolio' };
  const fund: Saving = { id: 'f', name: 'f', amount: 0, mode: 'percent', percent: 10, destinationKind: 'bsu' };

  it('a rest row takes what the paydowns leave of a target they are no longer spending in', () => {
    // income 50 000, rent 10 000, paydown 2 000: base 38 000 (paydown still
    // leaves the account), target 20 % of 40 000 = 8 000, of which the paydown
    // is 2 000 and the 10 % row 3 800 → rest 2 200.
    const r = resolveSavingsAmounts([fund, rest], 38000, 20, 2000);
    expect(r.map(s => s.amount)).toEqual([3800, 2200]);
    // Without a paydown nothing changes.
    expect(resolveSavingsAmounts([fund, rest], 38000, 20).map(s => s.amount)).toEqual([3800, 3800]);
  });

  it('a paydown above the target leaves the rest row nothing', () => {
    // base 38 000 + 12 000 → target 10 000, all of it and more paid down.
    expect(resolveSavingsAmounts([rest], 38000, 20, 12000)[0].amount).toBe(0);
  });

  it('a month adjustment is what the transfers move, whatever the paydowns', () => {
    expect(resolveSavingsForMonth([rest], 38000, 20, 1500, 2000)[0].amount).toBe(1500);
  });

  it('savingsForMonth reads the month\'s own plan-linked paydowns', () => {
    const data: MonthSavingsInput = {
      housingMode: 'homeowner',
      savings: [rest],
      savingsTargetPercent: 20,
      savingsMonthOverrides: {},
      balanceSnapshots: {},
      fixedExpenses: [
        { id: 'rent', name: 'Rent', amount: 10000 },
        { id: 'pm', name: 'Extra', amount: 2000, destinationKind: 'mortgage', allocationId: 'm' },
      ],
      savingsAllocations: [{ id: 'm', percent: 25, destinationKind: 'mortgage' }],
    };
    expect(savingsContributionsForMonth(data, '2026-06', '2026-06', 50000)).toBe(6000);
    // The same expense made by hand is ordinary spending.
    expect(savingsContributionsForMonth({ ...data, savingsAllocations: [] }, '2026-06', '2026-06', 50000)).toBe(7600);
  });
});

describe('a saving to a savings account that is gone', () => {
  const gone: Saving = { id: 'g', name: 'Old', amount: 1500, destinationKind: 'savingsAccount', savingsAccountId: 'deleted' };
  const pct: Saving = { id: 'p', name: 'Pct', amount: 0, mode: 'percent', percent: 5, destinationKind: 'savingsAccount', savingsAccountId: 'deleted' };
  const rest: Saving = { id: 'r', name: 'Rest', amount: 0, mode: 'rest', destinationKind: 'portfolio' };
  const kept = [{ id: 'other' }];

  it('moves 0 kr and claims nothing, so a rest row takes the whole target', () => {
    const out = resolveSavingsAmounts([gone, pct, rest], 40000, 20, 0, kept);
    expect(out.map(s => s.amount)).toEqual([0, 0, 8000]);
    expect(savingsContributionTotal(out)).toBe(8000);
  });

  it('is not saving on its own either, even with no derived rows', () => {
    expect(savingsContributionTotal(resolveSavingsAmounts([gone], 40000, 20, 0, kept))).toBe(0);
  });

  it('counts as before when the account exists or no list is given', () => {
    expect(resolveSavingsAmounts([gone, rest], 40000, 20, 0, [{ id: 'deleted' }]).map(s => s.amount)).toEqual([1500, 6500]);
    expect(resolveSavingsAmounts([gone, rest], 40000, 20, 0).map(s => s.amount)).toEqual([1500, 6500]);
  });

  it('a gone rest row takes nothing either, and a month adjustment skips it', () => {
    const goneRest: Saving = { ...rest, id: 'gr', destinationKind: 'savingsAccount', savingsAccountId: 'deleted' };
    expect(resolveSavingsAmounts([goneRest, rest], 40000, 20, 0, kept).map(s => s.amount)).toEqual([0, 8000]);
    expect(resolveSavingsForMonth([gone, rest], 40000, 20, 3000, 0, kept).map(s => s.amount)).toEqual([0, 3000]);
  });

  it('savingsForMonth leaves it out of the month\'s saving', () => {
    const data: MonthSavingsInput = {
      savings: [gone, rest], savingsTargetPercent: 20, savingsMonthOverrides: {}, balanceSnapshots: {},
      fixedExpenses: [], housingMode: 'homeowner', savingsAccounts: kept,
    };
    expect(savingsContributionsForMonth(data, '2026-06', '2026-06', 40000)).toBe(8000);
    expect(savingsForMonth(data, '2026-06', '2026-06', 40000)[0].amount).toBe(0);
  });
});
