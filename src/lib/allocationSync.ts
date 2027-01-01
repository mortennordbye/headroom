// Sizing the savings allocation, and "Sync amounts": bringing the transfers an
// allocation created back in line with it after it was edited. The allocation
// is authoritative, but only for what it made: a saving or expense is matched
// by its `allocationId` and nothing else, so a transfer set up by hand is never
// rewritten.
import type { FixedExpense, HousingMode, Saving, SavingsAccount } from '../context/FinanceContext';
import {
  destinationKey, governingRow, isCreatableRow, isMissingTarget, planPaydownRow, resolveAllocation,
  type AllocationPlan, type AllocationRow, type PaydownDebts, type SavingsAllocation,
} from './savingsAllocation';
import { unpaidStampMonths } from './automation';
import { percentOfSavingsBase, savingsBase, savingsTargetAmount } from './savingsRate';

export interface AllocationSizing {
  /** The month's savings target in kroner, the pot the plan splits. */
  target: number;
  /** The allocation resolved against `target`. */
  plan: AllocationPlan;
  /** The savings base a '%' saving made from the plan takes its share of. */
  percentBase: number;
}

const isPaydown = (a: Pick<SavingsAllocation, 'destinationKind'>) =>
  a.destinationKind === 'mortgage' || a.destinationKind === 'debt';

/**
 * Size the allocation, the one sizing both activating it and syncing it use,
 * so syncing right after activating changes nothing.
 *
 * The pot is the savings target with the plan's own paydowns left out of the
 * spending it is a share of: they are saving (`planPaydownTotal`), the same
 * target the budget reads. Counting them as spending would also shrink the
 * target every time the plan paid more, and the figures would move again on
 * every sync. Savings never enter the base.
 *
 * A '%' saving is a share of the real base, which is what the paydowns leave:
 * `percentBase` takes off the paydown rows already linked to an expense plus
 * `creating`, the paydown rows about to be activated.
 *
 * Pass the CURRENT month's income, the live fixed expenses and the base target
 * percent (not a one-month override): the result is written to live transfers.
 * `debts` lets a paydown onto a revolving debt read as spending, as the budget
 * reads it (`planPaydownRow`), and `housingMode` does the same for a first-time
 * buyer's mortgage paydown.
 *
 * A paydown row the budget doesn't count as saving (its expense paused, its debt
 * revolving, or a mortgage a first-time buyer doesn't have) takes 0 kr of the target and is marked `excluded`, so a rest
 * row is the same amount here as the live transfer it resolves to. So does a
 * row whose debt (with `debts`) or savings account (with `savingsAccounts`) no
 * longer exists: the runner moves nothing there.
 */
export function sizeAllocation(
  allocations: SavingsAllocation[],
  income: number,
  fixedExpenses: FixedExpense[],
  savingsTargetPercent: number,
  creating: ReadonlySet<string> = new Set(),
  debts?: PaydownDebts,
  housingMode?: HousingMode,
  savingsAccounts?: readonly Pick<SavingsAccount, 'id'>[],
): AllocationSizing {
  const byId = new Map(allocations.map(a => [a.id, a]));
  const linked = new Set<string>();
  const paused = new Set<string>();
  const others: FixedExpense[] = [];
  for (const e of fixedExpenses) {
    const row = planPaydownRow(e, byId, debts, housingMode);
    if (row) linked.add(row.id);
    else {
      others.push(e);
      const governed = governingRow(e, byId);
      if (governed) paused.add(governed.id);
    }
  }
  const excludedAs = (a: SavingsAllocation): AllocationRow['excluded'] => {
    if (isMissingTarget(a, { debts, savingsAccounts })) return 'missing';
    if (a.destinationKind === 'mortgage' && housingMode === 'first_buyer') return 'noMortgage';
    if (a.destinationKind === 'debt' && debts?.some(d => d.id === a.debtId && d.revolving)) return 'revolving';
    return paused.has(a.id) && !linked.has(a.id) ? 'paused' : undefined;
  };
  const base = savingsBase(income, others);
  const target = savingsTargetAmount(base, savingsTargetPercent);
  const excluded = allocations.map(excludedAs);
  const resolved = resolveAllocation(
    allocations.map((a, i) => (excluded[i] ? { ...a, mode: 'amount' as const, amount: 0 } : a)),
    target,
  );
  // Back to each row's own mode and settings, keeping the 0 kr it was sized at.
  const plan = {
    ...resolved,
    rows: resolved.rows.map((r, i) => (excluded[i] ? { ...allocations[i], amount: 0, excluded: excluded[i] } : r)),
  };
  const paid = plan.rows.reduce(
    (s, r) => (isPaydown(r) && (linked.has(r.id) || creating.has(r.id)) ? s + r.amount : s), 0,
  );
  return { target, plan, percentBase: Math.max(0, base - paid) };
}

/**
 * The transfers activating `rows` creates, sized from `sizing` (pass the sizing
 * made with these rows' paydowns as `creating`). A savings destination becomes a
 * `Saving`, the mortgage or a debt a `FixedExpense`; each carries its row's id
 * as `allocationId`. `stamp` is the current month: the first move happens next
 * month, never retroactively. A paydown's stamp pays nothing, so the months it
 * covers that `existing` expenses on the same loan still owe are recorded as
 * unpaid (`unpaidStampMonths`).
 */
export function buildActivation(
  rows: AllocationRow[],
  sizing: AllocationSizing,
  stamp: string,
  labelFor: (row: AllocationRow) => string,
  newId: () => string,
  existing: readonly FixedExpense[],
): { savings: Saving[]; expenses: FixedExpense[] } {
  const savings: Saving[] = [];
  const expenses: FixedExpense[] = [];
  for (const row of rows) {
    if (isPaydown(row)) {
      const destination = { destinationKind: row.destinationKind as FixedExpense['destinationKind'], debtId: row.debtId };
      const uncoveredMonths = unpaidStampMonths(undefined, destination, stamp, existing);
      expenses.push({
        id: newId(),
        name: labelFor(row),
        amount: row.amount,
        type: 'fixed',
        ...destination,
        lastPostedMonth: stamp,
        ...(uncoveredMonths ? { uncoveredMonths } : {}),
        allocationId: row.id,
      });
      continue;
    }
    savings.push({
      id: newId(),
      name: labelFor(row),
      amount: row.amount,
      // A 'rest' row activates as a rest row, so the live saving keeps
      // absorbing what the others leave instead of freezing at today's split.
      mode: row.mode ?? 'percent',
      // A percentage row is activated as a share of the BASE, not of the
      // target, so later editing the target percent doesn't silently re-scale
      // a live transfer.
      percent: row.mode === 'percent' || row.mode === undefined
        ? percentOfSavingsBase(row.amount, sizing.percentBase) : undefined,
      destinationKind: row.destinationKind as Saving['destinationKind'],
      savingsAccountId: row.savingsAccountId,
      lastPostedMonth: stamp,
      allocationId: row.id,
    });
  }
  return { savings, expenses };
}

export interface AllocationSyncChange {
  id: string;
  kind: 'saving' | 'expense';
  rowId: string;
  /** A '%' saving keeps tracking income, so its share is what changes. */
  field: 'amount' | 'percent';
  from: number;
  to: number;
}

/**
 * Every linked saving or expense whose figure differs from what `sizing` gives
 * its row. A '%' saving gets its row's kroner as a share of `percentBase` (as
 * activation sets it); a 'kr' saving or a paydown expense gets the row's
 * kroner. 'rest' savings already follow the remainder, a link whose row is
 * gone or now points elsewhere is left alone, and an over-allocated plan
 * offers nothing.
 */
export function allocationSyncPlan(
  sizing: AllocationSizing,
  savings: Saving[],
  expenses: FixedExpense[],
): AllocationSyncChange[] {
  // An over-allocated plan resolves its '%' rows to 0; syncing to that would
  // zero live transfers.
  if (sizing.plan.overAllocated) return [];
  // A row not counted as saving is sized at 0 kr; it must not zero its transfer.
  const byId = new Map(sizing.plan.rows.filter(r => !r.excluded).map(r => [r.id, r]));
  const out: AllocationSyncChange[] = [];
  for (const e of expenses) {
    const row = governingRow(e, byId);
    if (row && row.amount !== e.amount) {
      out.push({ id: e.id, kind: 'expense', rowId: row.id, field: 'amount', from: e.amount, to: row.amount });
    }
  }
  for (const sv of savings) {
    const row = sv.allocationId ? byId.get(sv.allocationId) : undefined;
    if (!row || destinationKey(row) !== destinationKey(sv) || sv.mode === 'rest') continue;
    if (sv.mode === 'percent') {
      const to = percentOfSavingsBase(row.amount, sizing.percentBase);
      if (to !== undefined && to !== sv.percent) {
        out.push({ id: sv.id, kind: 'saving', rowId: row.id, field: 'percent', from: sv.percent ?? 0, to });
      }
    } else if (row.amount !== sv.amount) {
      out.push({ id: sv.id, kind: 'saving', rowId: row.id, field: 'amount', from: sv.amount, to: row.amount });
    }
  }
  return out;
}

/**
 * What each destination already moves every month, from the month's savings
 * and expenses. It stops a second "create" duplicating a transfer, and lets
 * each plan row show what is running rather than only what is planned. A
 * transfer to a savings account or debt that no longer exists (with `lists`)
 * moves nothing, so it isn't counted. With `lists.allocations`, a loan payment
 * counts only when the plan made it (`planPaydownRow`): a hand-made mortgage
 * instalment is the loan's own payment, not part of the savings target.
 */
export function committedByDestination(
  savings: Saving[],
  fixedExpenses: FixedExpense[],
  housingMode: HousingMode,
  lists: {
    debts?: PaydownDebts;
    savingsAccounts?: readonly Pick<SavingsAccount, 'id'>[];
    allocations?: readonly SavingsAllocation[];
  } = {},
): Map<string, number> {
  const m = new Map<string, number>();
  for (const sv of savings) {
    if (sv.paused) continue;
    if (isMissingTarget(sv, lists)) continue;
    const k = destinationKey({ destinationKind: sv.destinationKind, savingsAccountId: sv.savingsAccountId });
    m.set(k, (m.get(k) ?? 0) + sv.amount);
  }
  // A plan row may also point at the mortgage or a debt; those activate as
  // fixed expenses, so they are committed there rather than in `savings`.
  const byId = lists.allocations ? new Map(lists.allocations.map(a => [a.id, a])) : null;
  for (const e of fixedExpenses) {
    if (!e.destinationKind || e.automationPaused) continue;
    if (byId && !planPaydownRow(e, byId, lists.debts, housingMode)) continue;
    // The runner posts nothing to a mortgage a first-time buyer doesn't have.
    if (e.destinationKind === 'mortgage' && housingMode === 'first_buyer') continue;
    if (isMissingTarget({ destinationKind: e.destinationKind, debtId: e.debtId }, lists)) continue;
    const k = destinationKey({ destinationKind: e.destinationKind, debtId: e.debtId });
    m.set(k, (m.get(k) ?? 0) + e.amount);
  }
  return m;
}

/**
 * Whether the saving this row created, still to the row's target, is paused.
 * Its money is free (`committedByDestination` leaves it out), but the row has
 * its transfer: a second one would move the money twice once the first resumes.
 */
export function hasPausedSaving(row: SavingsAllocation, savings: readonly Saving[]): boolean {
  return savings.some(sv => sv.paused && sv.allocationId === row.id && destinationKey(sv) === destinationKey(row));
}

/**
 * The plan rows "create transfers" activates: counted, with a valid target
 * nothing moves to yet, and no paused saving of their own (`hasPausedSaving`).
 * `savings` are the live ones, not a viewed month's.
 */
export function creatableRows(
  plan: AllocationPlan,
  savingsAccountIds: string[],
  debtIds: string[],
  committed: Map<string, number>,
  savings: readonly Saving[],
): AllocationRow[] {
  return plan.rows.filter(
    r => !r.excluded && isCreatableRow(r, savingsAccountIds, debtIds) && !committed.has(destinationKey(r))
      && !hasPausedSaving(r, savings),
  );
}
