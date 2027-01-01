// The history months that lack debt or an own share, and the fill the history
// manager's dialog makes (src/lib/historyGaps.ts), over the stored blob.
import type { ExportPayload } from '../src/context/FinanceContext';
import { DEFAULT_GROWTH_RATES, DEFAULT_SAVINGS_TARGET_PCT, loadedState } from '../src/lib/appDefaults';
import { liveBalanceSnapshot } from '../src/lib/automationPlan';
import { osloMonthKey } from '../src/lib/date';
import {
  fillHistory, historyGaps, historyRuns, isFilledMonth, proposeHistoryFill, totalsAfterDeductions, type HistoryFill, type HistoryStores,
} from '../src/lib/historyGaps';
import type { FieldChange } from './util';

/** The history as the app holds it once it has loaded this blob. */
function historyStores(blob: ExportPayload, month: string): HistoryStores {
  const view = loadedState(blob, month);
  return {
    snapshots: view.balanceSnapshots ?? {},
    totals: view.netWorthHistory ?? {},
    deductions: view.netWorthHistoryDeductions ?? {},
    live: liveBalanceSnapshot({
      assets: view.assets!, loan: view.loan!, pension: view.pension!, homeowner: view.homeowner!, transition: view.transition!,
      housingMode: view.housingMode!, debts: view.debts!, fixedExpenses: view.fixedExpenses!, savings: view.savings!,
      categoryBudgets: view.categoryBudgets!,
      savingsTargetPercent: view.savingsTargetPercent ?? DEFAULT_SAVINGS_TARGET_PCT,
      growthReturnRate: view.growthReturnRate ?? DEFAULT_GROWTH_RATES.growthReturnRate,
      houseGrowthRate: view.houseGrowthRate ?? DEFAULT_GROWTH_RATES.houseGrowthRate,
    }, month),
    coOwners: view.assets?.coOwners,
  };
}

/** The recorded totals as the app shows them, the months not to compare with the others, and those that rest on an estimate. */
export function historyOf(blob: ExportPayload, month = osloMonthKey()) {
  const stores = historyStores(blob, month);
  return {
    totals: totalsAfterDeductions(stores),
    gaps: historyGaps(stores, month),
    isFilled: (m: string) => isFilledMonth(stores, m),
  };
}

/** Each group of months that is filled in together, with the figures the dialog proposes. */
export function historyGapsView(blob: ExportPayload, month = osloMonthKey()) {
  const stores = historyStores(blob, month);
  const gaps = historyGaps(stores, month);
  return {
    groups: historyRuns(stores, month).map((run) => {
      const months = run.open.length ? run.open : run.months;
      const range = { from: months[0], to: months[months.length - 1] };
      const p = proposeHistoryFill(stores, range, month);
      return {
        ...range,
        filledBefore: run.open.length === 0,
        months: p.months.map((m) => ({
          month: m.month, missing: gaps[m.month] ?? [], onlyTotal: m.deductions !== undefined, netWorth: m.before,
          debts: m.debts.map((d) => ({ id: d.id, name: d.name, balance: d.balance })),
        })),
        workedOutFrom: run.anchor,
        debts: p.debts,
        ask: p.asks,
        ...(p.asks.includes('totalIsMine') ? { coOwnerPart: p.coOwnerPart } : {}),
      };
    }),
  };
}

/** Whether a fill is worked out back from today's balances, which a due posting still has to change. */
export function fillsFromToday(blob: ExportPayload, fill: HistoryFill, month = osloMonthKey()): boolean {
  return proposeHistoryFill(historyStores(blob, month), fill, month).anchor === month;
}

/** Fill in one group of months, as the dialog's save does. */
export function fillHistoryMonths(blob: ExportPayload, fill: HistoryFill, month = osloMonthKey()): FieldChange[] {
  const stores = historyStores(blob, month);
  const { months } = proposeHistoryFill(stores, fill, month);
  const next = fillHistory(stores, fill, month);
  const changes: FieldChange[] = [];
  for (const m of months) {
    if (m.deductions) {
      changes.push({ field: `netWorthHistoryDeductions.${m.month}`, before: blob.netWorthHistoryDeductions?.[m.month] ?? null, after: next.deductions[m.month] });
      blob.netWorthHistoryDeductions = { ...blob.netWorthHistoryDeductions, [m.month]: next.deductions[m.month] };
    } else {
      const rows = (list: { id: string; name: string; balance: number }[] | undefined) => list?.map((d) => ({ id: d.id, name: d.name, balance: d.balance })) ?? null;
      const stored = blob.balanceSnapshots![m.month];
      changes.push({ field: `balanceSnapshots.${m.month}.debts`, before: rows(stored.debts), after: rows(m.debts) });
      blob.balanceSnapshots = { ...blob.balanceSnapshots, [m.month]: { ...stored, debts: m.debts, debtsEstimated: true } };
    }
  }
  return changes;
}
