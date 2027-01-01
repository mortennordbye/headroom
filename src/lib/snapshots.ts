import type { BalanceSnapshot, CoOwner, Debt, FixedExpense, SavingsAccount } from '../context/FinanceContext';
import { clearPaymentUnknown } from './debt';

/**
 * The snapshot to default a backfilled month from: the nearest *older* recorded
 * month if one exists (loan params/assumptions carry forward from before), else
 * the nearest *newer* one. Returns null when there are no snapshots at all.
 *
 * `monthKey` itself is ignored as a source even if present, so "edit an existing
 * month's advanced defaults" still pulls from a neighbour rather than itself.
 */
export function nearestSnapshot(
  snapshots: Record<string, BalanceSnapshot>,
  monthKey: string,
): BalanceSnapshot | null {
  const others = Object.keys(snapshots).filter(k => k !== monthKey).sort();
  if (others.length === 0) return null;
  const older = others.filter(k => k < monthKey).pop();
  if (older) return snapshots[older];
  const newer = others.find(k => k > monthKey);
  return newer ? snapshots[newer] : null;
}

/**
 * A recorded month's fixed expenses with today's `match` and `category` for each
 * expense that still exists. They say which bank rows pay the expense, not what
 * the month cost, so a pattern fixed today also fixes the months recorded with
 * the old one. Amounts and everything else stay as recorded. Returns `recorded`
 * itself when nothing differs.
 */
function withLiveRules(recorded: FixedExpense[], live: FixedExpense[]): FixedExpense[] {
  const byId = new Map(live.map((e) => [e.id, e]));
  let changed = false;
  const out = recorded.map((e) => {
    const cur = byId.get(e.id);
    if (!cur || (cur.match === e.match && cur.category === e.category)) return e;
    changed = true;
    const { match: _m, category: _c, ...rest } = e;
    return {
      ...rest,
      ...(cur.match !== undefined ? { match: cur.match } : {}),
      ...(cur.category !== undefined ? { category: cur.category } : {}),
    };
  });
  return changed ? out : recorded;
}

/**
 * The fixed expenses a finished month recorded: a past month's captured copy
 * (with today's match rules, see `withLiveRules`), else undefined (the current
 * month is not over, and a future month or a past month without a snapshot has
 * no record). The envelope rollover chain (`envelopeCarryIn`) reads only these,
 * so it never carries room from a month nobody recorded, and nothing carries
 * into a month after the current one.
 */
export function recordedFixedExpenses(
  snapshots: Record<string, BalanceSnapshot>,
  monthKey: string,
  nowKey: string,
  live: FixedExpense[],
): FixedExpense[] | undefined {
  const recorded = monthKey < nowKey ? snapshots[monthKey]?.fixedExpenses : undefined;
  return recorded && withLiveRules(recorded, live);
}

/**
 * The fixed expenses that applied in `monthKey`: that month's captured copy for a
 * past month that recorded one, otherwise the live list. Current and future
 * months always read live config.
 */
/**
 * The debts to view for a month: a recorded past month's own debts (without the
 * unknown-payment mark, since a record is read-only), else the live ones.
 * Mirrors `fixedExpensesForMonth`.
 */
export function debtsForMonth(
  snapshots: Record<string, BalanceSnapshot>,
  live: Debt[],
  monthKey: string,
  nowKey: string,
): Debt[] {
  const recorded = monthKey < nowKey ? snapshots[monthKey]?.debts : undefined;
  return recorded ? recorded.map(clearPaymentUnknown) : live;
}

export function fixedExpensesForMonth(
  snapshots: Record<string, BalanceSnapshot>,
  live: FixedExpense[],
  monthKey: string,
  nowKey: string,
): FixedExpense[] {
  return recordedFixedExpenses(snapshots, monthKey, nowKey, live) ?? live;
}

/**
 * How the picked month relates to reality:
 *   'live'      — today. Real balances, editable.
 *   'recorded'  — a past month, read back from a captured snapshot.
 *   'projected' — a future month, computed from today's balances plus the
 *                 automation that has not run yet. Never stored, never editable.
 */
export type MonthMode = 'live' | 'recorded' | 'projected';

/**
 * How far ahead a balance page will project. Beyond this the picker stops
 * stepping: the projection holds income at today's figure, so a balance five
 * years out would read as precision it does not have.
 */
export const PROJECTION_HORIZON_MONTHS = 24;

/**
 * Map the single shared month to what a balance page should show.
 * The whole app tracks one freely-picked month, and a balance page can only
 * render a month it can account for:
 *   - future month → 'projected'; the caller computes it from live state.
 *   - current month → 'live' (editable current state).
 *   - past month → the latest recorded snapshot at or before it, else the earliest
 *     recorded month, so we never land on an empty month.
 * The mode is derived from the *resolved* month, not the picked one: if we snapped
 * to the current month (because nothing older exists — e.g. only this month has been
 * captured, the common case), the page is live and editable, never today's data
 * shown read-only under a past label.
 */
export function resolveMonthView(
  recordedKeys: string[],
  viewKey: string,
  nowKey: string,
): { activeKey: string; mode: MonthMode } {
  if (viewKey > nowKey) return { activeKey: viewKey, mode: 'projected' };
  if (viewKey === nowKey) return { activeKey: nowKey, mode: 'live' };
  const sorted = [...recordedKeys].sort();
  const atOrBefore = sorted.filter(k => k <= viewKey);
  const activeKey = atOrBefore.length ? atOrBefore[atOrBefore.length - 1] : (sorted[0] ?? nowKey);
  return { activeKey, mode: activeKey === nowKey ? 'live' : 'recorded' };
}

/**
 * Whether a snapshot recorded the forward assumptions in force that month. v1
 * snapshots predate the field, so readers fall back to today's live values; the
 * UI uses this to label that fallback instead of passing it off as recorded.
 */
export function snapshotHasAssumptions(snap: BalanceSnapshot): boolean {
  return snap.assumptions != null;
}

/** The balances a person can realistically reconstruct for a past month. */
export interface SnapshotBalances {
  savingsAccounts: SavingsAccount[];
  bsu: number;
  bufferAccount: number;
  portfolio: number;
  crypto: number;
  houseValue: number;
  houseDebt: number;
  debts: Debt[];
  otpBalance: number;
  ipsBalance: number;
  /** Pensjonskapitalbevis. Older snapshots without it read as 0. */
  pkbBalance: number;
  assumptions?: { savingsTargetPercent: number; growthReturnRate: number; houseGrowthRate: number };
}

/**
 * Read the balances back out of a snapshot. Used both to seed the manual-backfill
 * editor and as the starting point a forward projection grows from, so the two
 * always agree on which fields count as "a balance".
 */
export function snapshotBalances(
  base: BalanceSnapshot,
  fallbackAssumptions: { savingsTargetPercent: number; growthReturnRate: number; houseGrowthRate: number },
): SnapshotBalances {
  const a = base.assets;
  const pkb = base.pension?.pkbBalance;
  return {
    savingsAccounts: (a.savingsAccounts ?? []).map(s => ({ ...s })),
    bsu: a.bsu ?? 0,
    bufferAccount: a.bufferAccount ?? 0,
    portfolio: a.portfolio ?? 0,
    crypto: a.crypto ?? 0,
    houseValue: a.houseValue ?? 0,
    houseDebt: a.houseDebt ?? 0,
    // A recorded month is read-only, so an unknown-payment mark has nothing to ask for there.
    debts: (base.debts ?? []).map(clearPaymentUnknown),
    otpBalance: base.pension?.otpBalance ?? 0,
    ipsBalance: base.pension?.ipsBalance ?? 0,
    pkbBalance: Number.isFinite(pkb) ? (pkb as number) : 0,
    assumptions: base.assumptions ?? fallbackAssumptions,
  };
}

/**
 * The assumptions a manual save should store. When `base` recorded none (a v1
 * month, or a backfill seeded from one), the editor shows today's rates as a
 * stand-in; saving them unchanged would pass them off as recorded, so they are
 * kept only once the user has changed one.
 */
export function assumptionsToSave(
  base: BalanceSnapshot,
  initial: SnapshotBalances,
  edited: SnapshotBalances,
): SnapshotBalances['assumptions'] {
  if (snapshotHasAssumptions(base)) return edited.assumptions;
  const a = initial.assumptions;
  const b = edited.assumptions;
  const unchanged = !b || (a != null
    && a.savingsTargetPercent === b.savingsTargetPercent
    && a.growthReturnRate === b.growthReturnRate
    && a.houseGrowthRate === b.houseGrowthRate);
  return unchanged ? undefined : b;
}

/**
 * Assemble a manual snapshot from a `base` (nearest recorded month, or the live
 * state) with the user-entered balances overlaid. It re-applies the house value
 * mirror (assets ↔ transition) and drops any older copies of the mortgage
 * balance `base` still carries, so the stored snapshot can never show a
 * mortgage/house figure that contradicts itself, the same invariant the live
 * `updateAsset` keeps. Loan
 * params, fixed expenses and category budgets carry over from `base` untouched.
 * `monthKey` is the snapshot's month: the mortgage balance is stamped as of it.
 */
/**
 * A borrowed base for a month without its own snapshot: the companies summary
 * and pension from abroad are dropped, as the user cannot edit them in the
 * history manager and they may not have existed that month.
 */
export function borrowedSnapshotBase(base: BalanceSnapshot): BalanceSnapshot {
  let out = base;
  if (base.assets && 'companies' in base.assets) {
    const { companies: _companies, ...assets } = base.assets;
    out = { ...out, assets };
  }
  if (base.pension && 'foreignPensions' in base.pension) {
    const { foreignPensions: _foreign, ...pension } = base.pension;
    out = { ...out, pension };
  }
  return out;
}

/** A snapshot slice without the mortgage balance copy older snapshots held. */
function withoutLegacyBalance<T extends object>(slice: T): T {
  if (!('currentMortgageBalance' in slice)) return slice;
  const { currentMortgageBalance: _legacy, ...rest } = slice as T & { currentMortgageBalance?: number };
  return rest as T;
}

export function buildManualSnapshot(base: BalanceSnapshot, b: SnapshotBalances, monthKey: string, coOwners?: CoOwner[]): BalanceSnapshot {
  const { debts: baseDebts, debtsEstimated, ...rest } = base;
  const sameDebts = b.debts.every(d => baseDebts?.some(x => x.id === d.id && x.balance === d.balance));
  return {
    ...rest,
    assets: {
      ...base.assets,
      // The share in force that month (snapshotCoOwners of the live list), not
      // whatever the nearest snapshot used as `base` carried.
      ...(coOwners ? { coOwners } : {}),
      savings: 0,
      savingsAccounts: b.savingsAccounts,
      bsu: b.bsu,
      bufferAccount: b.bufferAccount,
      portfolio: b.portfolio,
      crypto: b.crypto,
      houseValue: b.houseValue,
      houseDebt: b.houseDebt,
    },
    // The balance is as of the snapshot's month, whatever date `base` carried.
    homeowner: { ...withoutLegacyBalance(base.homeowner), currentMortgageBalanceAsOf: monthKey },
    transition: { ...withoutLegacyBalance(base.transition), currentHouseValue: b.houseValue },
    pension: { ...base.pension, otpBalance: b.otpBalance, ipsBalance: b.ipsBalance, pkbBalance: b.pkbBalance },
    // Debts the base never recorded stay unrecorded (not "no debt"), and an
    // estimate stays one until a balance is changed.
    ...(baseDebts === undefined && b.debts.length === 0 ? {} : { debts: b.debts }),
    ...(debtsEstimated && sameDebts ? { debtsEstimated } : {}),
    assumptions: b.assumptions ?? base.assumptions,
    source: 'manual',
    v: 2,
  };
}

/** A month row for the History manager grid. */
export interface HistoryRow {
  monthKey: string;
  /** 'auto' recorded by the capture effect, 'manual' backfilled, 'missing' none. */
  state: 'auto' | 'manual' | 'missing';
}

/**
 * Every month from the earliest record (or `from`, whichever is earlier) through
 * `nowKey` inclusive, newest first, each tagged recorded-auto / recorded-manual /
 * missing. `monthsBefore` extends the grid that many months before the earliest
 * anchor so the user can backfill further back than any existing record.
 */
export function historyRows(
  snapshots: Record<string, BalanceSnapshot>,
  history: Record<string, number>,
  nowKey: string,
  monthsBefore = 0,
): HistoryRow[] {
  const anchors = [...Object.keys(snapshots), ...Object.keys(history), nowKey].sort();
  const earliest = anchors[0];
  const [ey, em] = earliest.split('-').map(Number);
  const [ny, nm] = nowKey.split('-').map(Number);
  const start = ey * 12 + (em - 1) - monthsBefore;
  const end = ny * 12 + (nm - 1);
  const rows: HistoryRow[] = [];
  for (let m = end; m >= start; m--) {
    const y = Math.floor(m / 12);
    const mo = (m % 12) + 1;
    const key = `${y}-${String(mo).padStart(2, '0')}`;
    const snap = snapshots[key];
    rows.push({
      monthKey: key,
      state: snap ? (snap.source === 'manual' ? 'manual' : 'auto') : 'missing',
    });
  }
  return rows;
}

/**
 * The month a balance last changed: the first month of the run of recorded
 * months, ending today, that all hold `liveValue`. A month that does not hold the
 * balance at all (`read` gives undefined: an account that did not exist yet, or
 * an older snapshot without the field) ends the run as a different value does.
 * A live value that the stored months do not hold yet, or no stored months at
 * all, gives `nowKey`. Months after `nowKey` are ignored.
 */
export function lastChangedMonth(
  snapshots: Record<string, BalanceSnapshot>,
  read: (s: BalanceSnapshot) => number | undefined,
  liveValue: number,
  nowKey: string,
): string {
  const keys = Object.keys(snapshots).filter(k => k <= nowKey).sort();
  let month = nowKey;
  for (let i = keys.length - 1; i >= 0; i--) {
    const v = read(snapshots[keys[i]]);
    if (v === undefined || !Number.isFinite(v) || Math.abs(v - liveValue) >= 0.005) break;
    month = keys[i];
  }
  return month;
}
