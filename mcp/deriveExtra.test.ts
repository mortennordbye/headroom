import { describe, it, expect } from 'vitest';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture } from './fixture';
import * as derive from './derive';
import { assetProjection, budgetMonth, forecastExtras, salaryHistory } from './deriveExtra';

const MONTH = '2026-06';

describe('budgetMonth', () => {
  it('gives the month\'s can-spend from the same plan as get_overview view recommendations, less the spend outside envelopes', () => {
    const blob = fullFixture();
    const r = budgetMonth(blob, MONTH, MONTH, 11);
    const plan = derive.recommendations(blob, MONTH).budgetPlan;
    expect(r.fixedExpensesFromSnapshot).toBe(false);
    expect(r.canSpend.canSpend).toBe(Math.round(plan.recommendedSpending));
    // The groceries row draws its envelope (5 000 of 6 000); only the restaurant counts.
    expect(r.canSpend.spentSoFar).toBe(2000);
    expect(r.canSpend.leftToSpend).toBe(r.canSpend.canSpend - 2000);
    // June 11 to 30, today included: 20 days.
    expect(r.canSpend.daysLeft).toBe(20);
    expect(r.canSpend.perDayLeft).toBe(Math.round(Math.max(0, r.canSpend.leftToSpend) / 20));
  });

  it('splits what is left over the days left: every day of a future month, none of a month that is over', () => {
    const blob = fullFixture();
    const last = budgetMonth(blob, MONTH, MONTH, 30).canSpend;
    expect(last.daysLeft).toBe(1);
    expect(last.perDayLeft).toBe(Math.max(0, last.leftToSpend));
    const past = budgetMonth(blob, '2026-05', MONTH, 11).canSpend;
    expect(past).toMatchObject({ daysLeft: 0, perDayLeft: null });
    const next = budgetMonth(blob, '2026-07', MONTH, 11).canSpend;
    expect(next.daysLeft).toBe(31);
    expect(next.perDayLeft).toBe(Math.round(Math.max(0, next.leftToSpend) / 31));
  });

  it('perDayLeft is 0, not negative, when the month is overspent', () => {
    const blob = fullFixture();
    blob.dailyTransactions.push({ id: 'big', date: '2026-06-12', description: 'TV', amount: 10_000_000, category: 'other', kind: 'expense' });
    const r = budgetMonth(blob, MONTH, MONTH, 15).canSpend;
    expect(r.leftToSpend).toBeLessThan(0);
    expect(r.perDayLeft).toBe(0);
  });

  it('lists each fixed expense with its posting status and envelope', () => {
    const blob = fullFixture();
    blob.fixedExpenses[0] = { ...blob.fixedExpenses[0], destinationKind: 'mortgage', lastPostedMonth: '2026-05' };
    blob.fixedExpenses[1] = { ...blob.fixedExpenses[1], destinationKind: 'debt', debtId: 'd1', automationPaused: true };
    blob.fixedExpenses[2] = { ...blob.fixedExpenses[2], destinationKind: 'debt', debtId: 'd1' };
    const rows = budgetMonth(blob, MONTH, MONTH).fixedExpenseStatus;
    expect(rows.map((e) => [e.id, e.status])).toEqual([['f1', 'due'], ['f2', 'paused'], ['f3', 'notStarted'], ['f4', 'manual']]);
    expect(rows.map((e) => e.startsMonth)).toEqual([null, null, '2026-07', null]);
    expect(rows[3].envelope).toEqual({ budgeted: 6000, carried: 0, spent: 5000, left: 1000, status: 'under', shared: false });
    expect(rows[0].envelope).toBeNull();
    expect(budgetMonth(blob, '2026-05', MONTH).fixedExpenseStatus[0].status).toBe('posted');
  });

  it('reads a recorded past month\'s own fixed expenses, with the live stamp', () => {
    const blob = fullFixture();
    blob.fixedExpenses[0] = { ...blob.fixedExpenses[0], destinationKind: 'mortgage', lastPostedMonth: '2026-05', uncoveredMonths: { '2026-05': 0 } };
    blob.balanceSnapshots!['2026-05'] = {
      ...blob.balanceSnapshots!['2026-06'],
      fixedExpenses: [{ id: 'f1', name: 'Mortgage', amount: 13000, type: 'fixed', destinationKind: 'mortgage' }],
      savings: [],
    };
    const r = budgetMonth(blob, '2026-05', MONTH);
    expect(r.fixedExpensesFromSnapshot).toBe(true);
    expect(r.fixedExpenseStatus).toHaveLength(1);
    expect(r.fixedExpenseStatus[0]).toMatchObject({ amount: 13000, status: 'uncovered', lastPostedMonth: '2026-05' });
    // The May grocery row has no envelope that month, so it is all discretionary.
    expect(r.canSpend.spentSoFar).toBe(4500);
  });

  it('a rollover envelope brings last month\'s unused room in, and spentSoFar counts it', () => {
    const blob = fullFixture();
    // 1 200 more groceries: 6 200 of a 6 000 budget, so 200 spills over without a carry.
    blob.dailyTransactions.push({ id: 'g2', date: '2026-06-20', description: 'Grocery store', amount: 1200, category: 'groceries', kind: 'expense' });
    expect(budgetMonth(blob, MONTH, MONTH).canSpend.spentSoFar).toBe(2200);
    const f4 = { ...blob.fixedExpenses.find((e) => e.id === 'f4')!, rollover: true };
    blob.fixedExpenses = blob.fixedExpenses.map((e) => (e.id === 'f4' ? f4 : e));
    // May is recorded with the same envelope: 4 500 of 6 000 used, 1 500 carries.
    blob.balanceSnapshots!['2026-05'] = { ...blob.balanceSnapshots!['2026-06'], fixedExpenses: [f4] };
    const r = budgetMonth(blob, MONTH, MONTH);
    expect(r.fixedExpenseStatus.find((e) => e.id === 'f4')?.envelope).toMatchObject({ budgeted: 6000, carried: 1500, spent: 6200, left: 1300 });
    expect(r.canSpend.spentSoFar).toBe(2000);
    // Next month gets no carry: the current month is not over.
    expect(budgetMonth(blob, '2026-07', MONTH).fixedExpenseStatus.find((e) => e.id === 'f4')?.envelope).toMatchObject({ carried: 0 });
  });

  it('a one-month saving adjustment changes what is left to spend', () => {
    const blob = fullFixture();
    const base = budgetMonth(blob, MONTH, MONTH).canSpend.canSpend;
    blob.savingsMonthOverrides = { [MONTH]: 0 };
    expect(budgetMonth(blob, MONTH, MONTH).canSpend.canSpend).toBeGreaterThanOrEqual(base);
  });
});

describe('assetProjection', () => {
  it('runs 15 years by default with the total inside its band, from today\'s net worth', () => {
    const blob = fullFixture();
    const r = assetProjection(blob, undefined, MONTH);
    expect(r.points).toHaveLength(16);
    expect(r.ratesPct).toEqual({ stocks: 7, crypto: 0, cash: 1, house: 3 });
    expect(r.annualSavings).toBe(Math.round(Math.max(0, derive.budgetPlan(blob, MONTH).planMonthlySaving * 12)));
    for (const p of r.points) {
      expect(Number.isFinite(p.total)).toBe(true);
      expect(p.bandLow).toBeLessThanOrEqual(p.total);
      expect(p.bandHigh).toBeGreaterThanOrEqual(p.total);
    }
    expect(Math.abs(r.points[0].total - derive.netWorth(blob, MONTH))).toBeLessThanOrEqual(5);
  });

  it('holds the companies flat in each year, as the Assets page does', () => {
    const plain = fullFixture();
    const blob: ExportPayload = { ...plain, assets: { ...plain.assets, companies: { value: 500_000, wealthShares: 0, wealthOther: 0 } } };
    const r = assetProjection(blob, 3, MONTH);
    const base = assetProjection(plain, 3, MONTH);
    expect(r.points.map((p) => p.companies)).toEqual([500_000, 500_000, 500_000, 500_000]);
    expect(r.points[0].total - base.points[0].total).toBe(500_000);
  });

  it('follows the years asked for and the default rates when unset', () => {
    const blob: ExportPayload = { ...fullFixture(), growthReturnRate: undefined, cashGrowthRate: undefined };
    const r = assetProjection(blob, 5, MONTH);
    expect(r.points).toHaveLength(6);
    expect(r.ratesPct.stocks).toBe(7);
    expect(r.ratesPct.cash).toBe(1);
  });
});

describe('forecastExtras', () => {
  it('scenario B with no levers of its own is a copy of A', () => {
    const blob = fullFixture();
    const a = derive.forecast(blob, {}, MONTH);
    const x = forecastExtras(blob, a, MONTH);
    expect(x.scenarioB.compareOn).toBe(false);
    expect(x.scenarioB.scenario).toEqual(a.scenario);
    expect(x.scenarioB.projection.map((p) => p.netWorth)).toEqual(a.projection.map((p) => Math.round(p.netWorth)));
    expect(x.scenarioB.aMinusB).toBe(0);
  });

  it('scenario B keeps its own levers and follows A (what-ifs included) for the rest', () => {
    const blob = fullFixture();
    blob.forecastAssumptions = { ...blob.forecastAssumptions!, b: { ...blob.forecastAssumptions!.b, returnPct: 3 }, compareOn: true };
    const a = derive.forecast(blob, { years: 10 }, MONTH);
    const x = forecastExtras(blob, a, MONTH);
    expect(x.scenarioB.compareOn).toBe(true);
    expect(x.scenarioB.scenario).toMatchObject({ returnPct: 3, years: 10, raisePct: a.scenario.raisePct });
    expect(x.scenarioB.projection).toHaveLength(11);
    expect(x.scenarioB.aMinusB).toBeGreaterThan(0);
  });

  it('bands start at today\'s net worth and spread out', () => {
    const blob = fullFixture();
    const a = derive.forecast(blob, {}, MONTH);
    const { bands } = forecastExtras(blob, a, MONTH);
    expect(bands).toHaveLength(a.projection.length);
    expect(bands[0].low).toBe(bands[0].high);
    const last = bands[bands.length - 1];
    const lastNw = a.projection[a.projection.length - 1].netWorth;
    expect(last.low).toBeLessThan(lastNw);
    expect(last.high).toBeGreaterThan(lastNw);
  });

  it('FIRE sizes the pot on the fixed expenses without savings transfers', () => {
    const blob = fullFixture();
    const a = derive.forecast(blob, {}, MONTH);
    const { fire } = forecastExtras(blob, a, MONTH);
    const annual = (14000 + 150 + 1200 + 6000) * 12;
    expect(fire).toMatchObject({ annualEssential: annual, fiNumber: annual * 25 });
    const expected = Math.max(0, Math.min(100, (derive.netWorth(blob, MONTH) / (annual * 25)) * 100));
    expect(fire!.progressPct).toBeCloseTo(expected, 1);
    const hit = a.projection.find((p) => p.netWorthReal >= annual * 25);
    expect(fire!.fiYear).toBe(hit ? hit.yearLabel : null);
  });

  it('FIRE is null without fixed expenses', () => {
    const blob: ExportPayload = { ...fullFixture(), fixedExpenses: [] };
    const a = derive.forecast(blob, {}, MONTH);
    expect(forecastExtras(blob, a, MONTH).fire).toBeNull();
  });
});

describe('salaryHistory', () => {
  it('has a row for every year since the first salary', () => {
    const r = salaryHistory(fullFixture(), [], undefined, MONTH);
    expect(r.cpiAvailable).toBe(false);
    expect(r.years.map((y) => y.year)).toEqual([2020, 2021, 2022, 2023, 2024, 2025, 2026]);
    expect(r.years[0]).toMatchObject({ base: 720000, bonus: 0, salaryChangePct: null, cpiChangePct: null });
    expect(r.years[1]).toMatchObject({ salaryChangePct: 0, cpiChangePct: 0 });
    // Six months of 2026 plus its bonus and overtime.
    expect(r.years[6]).toMatchObject({ base: 360000, bonus: 30000, overtime: 5000, total: 395000 });
    expect(r.detail).toBeNull();
  });

  it('gives a year\'s months and rows when asked', () => {
    const d = salaryHistory(fullFixture(), [], 2026, MONTH).detail!;
    expect(d.months.map((m) => m.month)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
    expect(d.months[5].hoursPerWeek).toBe(40);
    expect(d.bonuses.map((b) => b.id)).toEqual(['b1']);
    expect(d.overtime.map((o) => o.id)).toEqual(['ot1']);
    expect(d.hoursSnapshots.map((h) => h.id)).toEqual(['hs1']);
    expect(d.salaryRows).toEqual([]);
    expect(salaryHistory(fullFixture(), [], 2020, MONTH).detail!.salaryRows.map((s) => s.id)).toEqual(['sal1']);
  });

  it('puts CPI next to the salary change when the series has it', () => {
    const inflation = [
      { month: '2024-06', cpiIndex: 100, yoyPercent: 0 },
      { month: '2025-06', cpiIndex: 104, yoyPercent: 4 },
    ];
    const y2025 = salaryHistory(fullFixture(), inflation, undefined, MONTH).years.find((y) => y.year === 2025)!;
    expect(y2025).toMatchObject({ salaryChangePct: 0, cpiChangePct: 4, realGapPct: -4 });
  });
});
