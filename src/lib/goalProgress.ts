// A goal's current value and its source's history, shared by the Goals card
// and the MCP so both report the same progress and pace. Pure.
import type { Assets, BalanceSnapshot, Goal } from '../context/FinanceContext';
import { sumSavings } from './equity';
import type { GoalSourcePoint } from './goalPace';
import type { HistoryGaps } from './historyGaps';
import { netWorthFromSnapshot } from './netWorth';
import { vehicleBalance } from './savingRow';

/** The goal's value now. A net-worth goal reads `netWorth` (equity after all debt). */
export function goalCurrentValue(goal: Goal, assets: Assets, netWorth: number): number {
  switch (goal.source) {
    case 'bsu': return assets.bsu ?? 0;
    case 'savings': return sumSavings(assets);
    case 'savingsAccount':
      return assets.savingsAccounts?.find(s => s.id === goal.savingsAccountId)?.balance ?? 0;
    case 'bufferAccount': return assets.bufferAccount ?? 0;
    case 'portfolio': return assets.portfolio ?? 0;
    case 'totalEquity': return netWorth;
    case 'manual':
    default: return goal.manualCurrent ?? 0;
  }
}

/**
 * The goal's source balance across recorded months, for pace and ETA, measured
 * like `goalCurrentValue`. Manual goals have no tracked source, so they get no
 * series (and no ETA). A net-worth goal skips the months in `gaps`: their figure
 * has no debt in it, so the pace would count the debt as a fall. `isFilled` marks the estimates.
 */
export function goalSourceSeries(goal: Goal, snapshots: Record<string, BalanceSnapshot>, gaps: HistoryGaps = {}, isFilled: (month: string) => boolean = () => false): GoalSourcePoint[] {
  if (goal.source === 'manual') return [];
  const out: GoalSourcePoint[] = [];
  for (const monthKey of Object.keys(snapshots).sort()) {
    const snap = snapshots[monthKey];
    const a = snap.assets;
    let value: number | null = null;
    switch (goal.source) {
      case 'bsu':
      case 'portfolio':
      case 'bufferAccount':
      case 'savingsAccount': value = vehicleBalance(goal.source, goal.savingsAccountId, a); break;
      case 'savings': value = sumSavings(a); break;
      case 'totalEquity': value = gaps[monthKey] ? null : netWorthFromSnapshot(snap); break;
    }
    if (value != null && Number.isFinite(value)) {
      out.push({ monthKey, value, ...(goal.source === 'totalEquity' && isFilled(monthKey) ? { estimated: true } : {}) });
    }
  }
  return out;
}
