// The history months filled in through the MCP server: what every read says about
// them, and which writes are refused.
import { describe, expect, it } from 'vitest';
import type { ExportPayload } from '../src/context/FinanceContext';
import { assetsArea } from './areas/assets';
import { assetsAndDebts, forecast, recommendations, yearReviewSummary } from './derive';
import { fullFixture } from './fixture';
import { fillHistoryMonths, historyOf } from './historyFill';
import { setHistoryMonth } from './mutations';

const NOW = '2026-07';
const month = (rows: { month: string }[], m: string) => rows.find((r) => r.month === m) as Record<string, unknown>;
const filled = () => {
  const b = fullFixture();
  fillHistoryMonths(b, { from: '2026-04', to: '2026-06', totalHasDebt: false }, NOW);
  return b;
};

describe('reads after a fill', () => {
  it('get_assets gives the stored total as recorded, and the corrected one beside it', () => {
    const stored = fullFixture().netWorthHistory!['2026-05'];
    const b = filled();
    const may = month(assetsAndDebts(b, NOW).history, '2026-05');
    expect(may).toMatchObject({ recordedNetWorth: stored, correctedNetWorth: stored - b.netWorthHistoryDeductions!['2026-05'].debt!, estimated: true });
    const untouched = month(assetsAndDebts(fullFixture(), NOW).history, '2026-05');
    expect(untouched).not.toHaveProperty('correctedNetWorth');
    expect(untouched).not.toHaveProperty('estimated');
  });

  it('every other read names the estimate', () => {
    const b = filled();
    expect(month(assetsAndDebts(b, NOW).recentSnapshots, '2026-06')).toMatchObject({ estimated: true });
    expect(month(forecast(b, {}, NOW).netWorthHistory, '2026-05')).toMatchObject({ estimated: true });
    expect(month(forecast(b, {}, NOW).netWorthHistory, '2026-06')).toMatchObject({ estimated: true });
    expect(yearReviewSummary(b, 2026, NOW).netWorthEstimated).toBe(true);
    b.netWorthHistory = { ...b.netWorthHistory, '2026-01': 1_900_000 };
    b.netWorthHistoryDeductions = { ...b.netWorthHistoryDeductions, '2026-01': { debt: 5 } };
    expect(recommendations(b, NOW).history.equity6).toMatchObject({ estimated: true });
  });

  it('get_forecast keeps the debts of a month corrected by hand after the fill', () => {
    const b = filled();
    const before = month(forecast(b, {}, NOW).netWorthHistory, '2026-06').value as number;
    const debt = b.balanceSnapshots!['2026-06'].debts![0];
    setHistoryMonth(b, { month: '2026-06', debts: [{ id: debt.id, balance: debt.balance + 1000 }] }, NOW);
    const after = month(forecast(b, {}, NOW).netWorthHistory, '2026-06');
    expect(after).toEqual({ month: '2026-06', value: before - 1000 });
  });
});

describe('writes', () => {
  it('edit_assets action set_history_month debts [] says the month had no debt when none was recorded', () => {
    const b = fullFixture();
    expect(historyOf(b, NOW).gaps['2026-06']).toEqual(['debt']);
    setHistoryMonth(b, { month: '2026-06', debts: [] }, NOW);
    expect(b.balanceSnapshots!['2026-06'].debts).toEqual([]);
    expect(historyOf(b, NOW).gaps['2026-06']).toBeUndefined();
    const est = filled();
    setHistoryMonth(est, { month: '2026-06', debts: [] }, NOW);
    expect(est.balanceSnapshots!['2026-06']).toMatchObject({ debts: [] });
    expect(est.balanceSnapshots!['2026-06']).not.toHaveProperty('debtsEstimated');
  });

  it('edit_assets action set_history_month debts [] is refused where debts are recorded, and changes nothing', () => {
    const b = fullFixture();
    b.balanceSnapshots!['2026-06'].debts = structuredClone(b.debts);
    const before = structuredClone(b);
    expect(() => setHistoryMonth(b, { month: '2026-06', debts: [] }, NOW)).toThrow(/leave debts out.*balance 0/);
    expect(b).toEqual(before);
  });

  it('fill_history waits for a due posting only when it works back from today', () => {
    const tool = assetsArea.tools.find((t) => t.name === 'edit_assets') as unknown as {
      actions: { name: string; build: (b: ExportPayload, input: object) => unknown }[];
    };
    const { build } = tool.actions.find((a) => a.name === 'fill_history')!;
    const due = () => {
      const b = fullFixture();
      b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'f1' ? { ...e, destinationKind: 'mortgage' as const, automationPaused: false, lastPostedMonth: '2026-06' } : e));
      return b;
    };
    const fill = { from: '2026-04', to: '2026-05', totalHasDebt: false };
    expect(() => build(due(), fill)).toThrow(/monthly_work action run/);
    const recorded = due();
    recorded.balanceSnapshots!['2026-06'].debts = structuredClone(recorded.debts);
    expect(() => build(recorded, fill)).not.toThrow();
  });
});
