import type { BalanceSnapshot } from '../context/FinanceContext';
import { computeEquityBreakdown } from './equity';
import type { HistoryGaps } from './historyGaps';

export interface NetWorthPoint {
  monthKey: string;
  value: number;
  estimated: boolean;
  /** Set when the figure lacks debt or the user's own share (historyGaps.ts), or
   *  is filled in from a month that does: never compare it with a month without it. */
  incomplete?: true;
}

const MONTHLY_GROWTH = 1.005; // ~6% annual, for back-projecting leading gaps

/** A finite number or 0 — the app's guard against undefined/NaN reaching a chart
 *  (CLAUDE.md's worst bug class). Sanitize coerces stored values, but a debt
 *  object *missing* its `balance` key slips past that, so guard at the read. */
const finite = (n: number | undefined): number => (Number.isFinite(n) ? (n as number) : 0);

/**
 * Net worth derived from a snapshot: post-tax equity (the one true equity
 * function) minus that month's non-mortgage debts. Matches the Dashboard
 * headline formula. Older snapshots without `debts` render equity-only, exactly
 * as `netWorthHistory` recorded them at the time; `historyGaps` says which
 * those are.
 */
export function netWorthFromSnapshot(snap: BalanceSnapshot): number {
  const equity = computeEquityBreakdown(snap.assets).totalEquity;
  const debt = (snap.debts ?? []).reduce((s, d) => s + Math.max(0, finite(d.balance)), 0);
  return Math.round(equity - debt);
}

/**
 * Fill a fixed month grid from a sparse array of known anchor values (one per
 * grid index, `null` where unknown). Gaps are filled and tagged `estimated`:
 *   - between two anchors → linear interpolation,
 *   - before the first anchor → gentle back-projection at ~6%/yr,
 *   - after the last anchor → carry the previous value forward.
 * Shared by both series builders so there is one interpolation definition.
 */
function fillSeries(monthKeys: string[], values: (number | null)[], gaps: HistoryGaps = {}): NetWorthPoint[] {
  const anchorIdx = values.flatMap((v, i) => (v !== null ? [i] : []));

  return monthKeys.map((monthKey, i) => {
    if (values[i] !== null) return { monthKey, value: values[i], estimated: false, ...(gaps[monthKey] ? { incomplete: true } : {}) };

    const prev = anchorIdx.filter(a => a < i).pop();
    const next = anchorIdx.find(a => a > i);
    let value: number;
    if (prev !== undefined && next !== undefined) {
      // Linear interpolation between the surrounding anchors.
      const t = (i - prev) / (next - prev);
      value = (values[prev] as number) + ((values[next] as number) - (values[prev] as number)) * t;
    } else if (next !== undefined) {
      // Leading gap → gentle back-projection from the first anchor.
      value = (values[next] as number) / Math.pow(MONTHLY_GROWTH, next - i);
    } else if (prev !== undefined) {
      // Trailing gap → carry the previous value.
      value = values[prev] as number;
    } else {
      // No anchors at all — degenerate; keep it a finite 0 rather than NaN.
      value = 0;
    }
    const incomplete = [prev, next].some(a => a !== undefined && gaps[monthKeys[a]]);
    return { monthKey, value: Math.round(value), estimated: true, ...(incomplete ? { incomplete: true } : {}) };
  });
}

/**
 * Build a net-worth series over the given chronological `monthKeys`.
 *
 * `history` supplies recorded anchor values; the LAST month is always anchored
 * to `currentNetWorth` (unless history already has it). Months without an anchor
 * are filled and tagged `estimated`.
 */
export function buildNetWorthSeries(
  monthKeys: string[],
  history: Record<string, number>,
  currentNetWorth: number,
): NetWorthPoint[] {
  const last = monthKeys.length - 1;
  const values = monthKeys.map((k, i) => {
    if (i === last) return history[k] ?? Math.round(currentNetWorth);
    return history[k] ?? null;
  });
  return fillSeries(monthKeys, values);
}

/**
 * The one precedence definition (HISTORY_PLAN §4.2) reconciling the two history
 * stores. Per month, the anchor value is:
 *   1. the snapshot-derived net worth, when a snapshot exists (authoritative);
 *   2. else the scalar `netWorthHistory[month]` (lightweight hand-backfill / the
 *      pre-debt-historization era);
 *   3. else interpolation, tagged `estimated`.
 * The last month still anchors to the live `currentNetWorth` when neither store
 * has it, so the chart can never diverge from the headline figure. A month in
 * `gaps` keeps its value and is marked `incomplete`; one in `filled` is an amount
 * the user confirmed as an estimate.
 */
export function netWorthSeriesFrom(
  snapshots: Record<string, BalanceSnapshot>,
  history: Record<string, number>,
  monthKeys: string[],
  currentNetWorth: number,
  gaps: HistoryGaps = {},
  filled: (month: string) => boolean = () => false,
): NetWorthPoint[] {
  const last = monthKeys.length - 1;
  const values = monthKeys.map((k, i) => {
    const snap = snapshots[k];
    if (snap) return netWorthFromSnapshot(snap);
    if (k in history) return history[k];
    if (i === last) return Math.round(currentNetWorth);
    return null;
  });
  return fillSeries(monthKeys, values, gaps).map(p => (filled(p.monthKey) ? { ...p, estimated: true } : p));
}

/** The first month of the series the last one can be compared with, or null when there is none before it. */
export function comparableStart(series: NetWorthPoint[]): NetWorthPoint | null {
  const i = series.findIndex(p => !p.incomplete);
  return i >= 0 && i < series.length - 1 ? series[i] : null;
}
