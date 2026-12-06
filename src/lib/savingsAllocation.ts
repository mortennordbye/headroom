// Splitting the savings target across destinations.
//
// `savingsTargetPercent` turns the month's residual into ONE number
// (`recommendedInvestment`). This module answers the next question — where that
// number should go — by holding a percentage allocation across the same
// destinations a fixed expense can automate, and resolving it to kr.
//
// The allocation is a PLAN. It never moves money on its own: the user turns it
// into fixed expenses explicitly, and those post through the normal automation
// runner (src/lib/automation.ts). That keeps one path to a balance change and
// keeps the amounts inside the budget, where the savings-rate math can see them.
import type { AllocationDestinationKind, Debt, FixedExpense, HousingMode, SavingsAccount } from '../context/FinanceContext';
import type { Translations } from '../i18n/translations';

export interface SavingsAllocation {
  id: string;
  /** Share of the savings target, in percent. Only read when `mode` is 'percent'. */
  percent: number;
  /**
   * How this row is sized. 'percent' (the default, and the only mode before this
   * existed) tracks the target — and, once activated, tracks income. 'amount'
   * pins a fixed number of kroner, for a transfer that should not move when a
   * month is fat or lean. 'rest' takes whatever the other rows leave, so the
   * split always adds up without arithmetic on the user's part. Absent reads as
   * 'percent' for stored data.
   */
  mode?: 'percent' | 'amount' | 'rest';
  /** Fixed kroner per month. Set iff `mode` is 'amount'. */
  amount?: number;
  destinationKind: AllocationDestinationKind;
  savingsAccountId?: string;  // set iff destinationKind === 'savingsAccount'
  debtId?: string;            // set iff destinationKind === 'debt'
}

export interface AllocationRow extends SavingsAllocation {
  /** The allocation's share of the target, in kr (whole kroner). */
  amount: number;
  /** A loan paydown row that is not counted as saving: its expense is paused,
   *  its debt is revolving, or it pays a mortgage a first-time buyer doesn't
   *  have (`planPaydownRow`). Or any row whose savings account or debt no
   *  longer exists ('missing'): the runner moves nothing there. It takes
   *  nothing from the target (`amount` 0), so the other rows split it as the
   *  budget does. */
  excluded?: 'paused' | 'revolving' | 'noMortgage' | 'missing';
}

/**
 * Why a plan does not fit its target. The two causes need different words: with
 * a fixed row overdrawing the target the percentages can be perfectly valid, so
 * telling the user to "adjust the percentages" sends them at the wrong control.
 */
export type OverAllocationReason = 'percent' | 'fixed';

export interface AllocationPlan {
  rows: AllocationRow[];
  /** Sum of the rows' percentages. */
  totalPercent: number;
  /** Sum of the rows' kr — equals `target` exactly whenever totalPercent is 100. */
  totalAmount: number;
  /** Target minus totalAmount: what is still unallocated (negative = over-allocated). */
  remainder: number;
  /** What the percentages divide: the target after the fixed-kroner rows. */
  shareTarget: number;
  /** Non-null when the plan does not fit; the UI blocks creating expenses then. */
  overReason: OverAllocationReason | null;
  /** `overReason !== null`, for the many call sites that only need the boolean. */
  overAllocated: boolean;
}

/** A finite, non-negative percent; anything else reads as 0 rather than NaN. */
const pct = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0);

/** Same guard for a fixed-kroner row: a blank or hand-edited NaN reads as 0. */
const kr = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

const isFixed = (a: SavingsAllocation) => a.mode === 'amount';
const isRest = (a: SavingsAllocation) => a.mode === 'rest';

/**
 * Resolve an allocation to whole kroner against `target`.
 *
 * Three kinds of row, settled in that order: fixed kroner off the top, then the
 * percentages over what is left, then the 'rest' rows over what the percentages
 * did not claim. Uses largest-remainder within each stage so the rows sum
 * EXACTLY to the allocated share — rounding each row independently would leave
 * the total a krone or two off, which then shows up as a phantom "1 kr
 * unallocated" in the UI.
 *
 * A non-positive target (no residual this month) resolves every share row to 0
 * while keeping the percentages, so the plan survives a lean month unchanged.
 */
export function resolveAllocation(allocations: SavingsAllocation[], target: number): AllocationPlan {
  // Fixed-kroner rows are taken off the top: they are a stated amount, not a
  // share, so the percentages divide only what is left after them. Expressing a
  // kr row as an equivalent percentage instead would silently re-scale it every
  // time income moved — the exact thing choosing 'amount' opts out of.
  const fixedTotal = allocations.reduce((s, a) => (isFixed(a) ? s + kr(a.amount) : s), 0);
  const shareTarget = Math.max(0, target - fixedTotal);

  const totalPercent = allocations.reduce((s, a) => (isFixed(a) || isRest(a) ? s : s + pct(a.percent)), 0);
  // Fixed rows alone can exceed the target; that is over-allocation too, but a
  // different one — see OverAllocationReason.
  const overReason: OverAllocationReason | null =
    totalPercent > 100 ? 'percent'
      : fixedTotal > Math.max(0, target) ? 'fixed'
        : null;

  const amounts = allocations.map(a => (isFixed(a) ? Math.round(kr(a.amount)) : 0));

  if (shareTarget > 0) {
    // Exact shares, then floor, then hand the lost kroner to the largest
    // fractions. Only the percentage rows take part: a fixed row is already a
    // stated whole number and must not drift by a krone to make someone else's
    // rounding work.
    const exact = allocations.map(a => (isFixed(a) || isRest(a) ? 0 : (shareTarget * pct(a.percent)) / 100));
    allocations.forEach((a, i) => {
      if (!isFixed(a) && !isRest(a)) amounts[i] = Math.floor(exact[i]);
    });
    const percentAllocated = Math.round((shareTarget * Math.min(totalPercent, 100)) / 100);
    let leftover = percentAllocated
      - allocations.reduce((s, a, i) => (isFixed(a) || isRest(a) ? s : s + amounts[i]), 0);
    const order = allocations
      .map((a, i) => ({ i, frac: isFixed(a) || isRest(a) ? -1 : exact[i] - Math.floor(exact[i]) }))
      .filter(o => o.frac >= 0)
      .sort((a, b) => b.frac - a.frac);
    for (const { i } of order) {
      if (leftover <= 0) break;
      amounts[i] += 1;
      leftover -= 1;
    }

    // Whatever the percentages left behind goes to the 'rest' rows, split evenly
    // between them. More than one rest row is unusual but well-defined, so it
    // needs no guard: two rows asking for "the rest" get half each.
    const restIdx = allocations.map((_, i) => i).filter(i => isRest(allocations[i]));
    if (restIdx.length > 0) {
      const restPool = Math.max(0, shareTarget - percentAllocated);
      const each = Math.floor(restPool / restIdx.length);
      restIdx.forEach(i => { amounts[i] = each; });
      // Even shares, so the largest-remainder tie-break is just "the first rows".
      for (let n = restPool - each * restIdx.length, k = 0; n > 0; n--, k++) amounts[restIdx[k]] += 1;
    }
  }

  const rows = allocations.map((a, i) => ({ ...a, amount: amounts[i] }));
  const totalAmount = amounts.reduce((s, n) => s + n, 0);
  return {
    rows,
    totalPercent,
    totalAmount,
    remainder: Math.round(target) - totalAmount,
    shareTarget,
    overReason,
    overAllocated: overReason !== null,
  };
}

/**
 * True when this row can become a fixed expense: it must move a positive amount
 * and still point at a target that exists. A row whose savings account or debt
 * has since been deleted is skipped rather than silently retargeted.
 */
export function isCreatableRow(
  row: AllocationRow,
  savingsAccountIds: string[],
  debtIds: string[],
): boolean {
  if (!(row.amount > 0)) return false;
  if (row.destinationKind === 'savingsAccount') {
    return !!row.savingsAccountId && savingsAccountIds.includes(row.savingsAccountId);
  }
  if (row.destinationKind === 'debt') {
    return !!row.debtId && debtIds.includes(row.debtId);
  }
  return true;
}

/** Stable identity for "the same destination", used to match an existing expense. */
export function destinationKey(
  d: Pick<SavingsAllocation, 'destinationKind' | 'savingsAccountId' | 'debtId'>,
): string {
  if (d.destinationKind === 'savingsAccount') return `savingsAccount:${d.savingsAccountId ?? ''}`;
  if (d.destinationKind === 'debt') return `debt:${d.debtId ?? ''}`;
  return d.destinationKind;
}

/** The fields of a fixed expense that tie it to an allocation row. */
type LinkedExpense = Pick<FixedExpense, 'amount' | 'allocationId' | 'destinationKind' | 'debtId' | 'automationPaused'>;

/** The row a linked expense belongs to, if that row still exists and still
 *  points where the expense pays. */
export function governingRow<R extends SavingsAllocation>(
  e: LinkedExpense, byId: ReadonlyMap<string, R>,
): R | undefined {
  const row = e.allocationId ? byId.get(e.allocationId) : undefined;
  if (!row || !e.destinationKind) return undefined;
  return destinationKey(row) === destinationKey({ destinationKind: e.destinationKind, debtId: e.debtId })
    ? row : undefined;
}

/** The debts' flags a paydown rule reads: only whether one is revolving. */
export type PaydownDebts = readonly Pick<Debt, 'id' | 'revolving'>[] | undefined;

/**
 * Whether a target's savings account or debt is gone (deleted, or never set).
 * The automation runner posts nothing to it. Unknown when the list it would be
 * looked up in isn't given, so that reads as not missing.
 */
export function isMissingTarget(
  d: Pick<SavingsAllocation, 'destinationKind' | 'savingsAccountId' | 'debtId'>,
  lists: { debts?: PaydownDebts; savingsAccounts?: readonly Pick<SavingsAccount, 'id'>[] },
): boolean {
  if (d.destinationKind === 'debt') return !!lists.debts && !lists.debts.some(x => x.id === d.debtId);
  if (d.destinationKind === 'savingsAccount') {
    return !!lists.savingsAccounts && !lists.savingsAccounts.some(x => x.id === d.savingsAccountId);
  }
  return false;
}

/**
 * The row an expense pays down a loan for, when it counts as the plan's saving:
 * its row still governs it (`governingRow`), it isn't paused (a paused expense
 * moves nothing onto the loan, as `withLinkedPayments` and
 * `monthlyPaydownPrincipal` read it), it doesn't pay a revolving debt (a
 * balance cleared every month is spending, never principal), and it doesn't pay
 * the mortgage of a first-time buyer or a debt that no longer exists (there is
 * none, so the automation runner posts nothing).
 */
export function planPaydownRow<R extends SavingsAllocation>(
  e: LinkedExpense, byId: ReadonlyMap<string, R>, debts?: PaydownDebts, housingMode?: HousingMode,
): R | undefined {
  if (e.automationPaused) return undefined;
  if (e.destinationKind === 'mortgage' && housingMode === 'first_buyer') return undefined;
  if (e.destinationKind === 'debt' && debts?.some(d => d.id === e.debtId && d.revolving)) return undefined;
  if (e.destinationKind && isMissingTarget({ destinationKind: e.destinationKind, debtId: e.debtId }, { debts })) return undefined;
  return governingRow(e, byId);
}

/**
 * Whether a paydown expense is the plan's extra principal (`planPaydownRow`),
 * paused or not: the automation runner reads a paused one's stamp as the
 * months it paid as extra principal, not as a regular instalment's.
 */
export function isPlanPaydown(
  e: LinkedExpense, byId: ReadonlyMap<string, SavingsAllocation>, debts?: PaydownDebts, housingMode?: HousingMode,
): boolean {
  return planPaydownRow({ ...e, automationPaused: false }, byId, debts, housingMode) !== undefined;
}

/**
 * What the plan's own loan paydowns move a month: the fixed expenses an
 * allocation row created to pay extra on the mortgage or a debt
 * (`planPaydownRow`). Extra principal raises net worth like a deposit, so this
 * is SAVING wherever the month is split into saving and spending: it counts
 * toward the savings target, never as consumption the target is a share of.
 * The whole payment counts, not just its principal: the plan's paydown is an
 * extra on top of the loan's own instalment, which already covers the interest.
 *
 * It is not cash, though. A projection already amortizes the loan with the
 * payment (`withLinkedPayments`), so it must not add this to the cash it saves.
 */
export function planPaydownTotal(
  allocations: readonly SavingsAllocation[] | undefined,
  fixedExpenses: readonly LinkedExpense[],
  debts?: PaydownDebts,
  housingMode?: HousingMode,
): number {
  if (!allocations?.length) return 0;
  const byId = new Map(allocations.map(a => [a.id, a]));
  return fixedExpenses.reduce(
    (sum, e) => (planPaydownRow(e, byId, debts, housingMode) && Number.isFinite(e.amount) && e.amount > 0 ? sum + e.amount : sum),
    0,
  );
}

/**
 * The extra principal the plan's mortgage paydowns (`planPaydownRow`) put on
 * the user's share of the mortgage each month: what a projection amortizes the
 * mortgage with on top of its annuity, as `withLinkedPayments` does for debts.
 * A 'whole' payment reaches the loan as it is, so the user's share of it counts
 * (a co-owner's part pays their share down); a 'myShare' payment is the user's
 * part already. The share is `balance / fullBalance` (`currentMortgage`). A loan
 * that does not amortise (a first buyer's Assets debt) or is not owed takes none.
 * Hand-made mortgage expenses are the regular instalment, which the annuity
 * already models, so they add nothing. With `wholeLoan` it is what reaches the
 * whole loan instead (the bank's view): a 'myShare' payment grossed up by the share.
 */
export function mortgagePlanPaydown(
  m: { balance: number; fullBalance: number; amortises: boolean },
  fixedExpenses: readonly (LinkedExpense & Pick<FixedExpense, 'mortgagePaymentScope'>)[],
  allocations: readonly SavingsAllocation[] | undefined,
  opts: { wholeLoan?: boolean } = {},
): number {
  if (!m.amortises || !allocations?.length || !(m.balance > 0) || !(m.fullBalance > 0)) return 0;
  const share = Math.min(1, m.balance / m.fullBalance);
  const byId = new Map(allocations.map(a => [a.id, a]));
  const total = fixedExpenses.reduce((sum, e) => {
    if (e.destinationKind !== 'mortgage' || !planPaydownRow(e, byId)) return sum;
    if (!Number.isFinite(e.amount) || !(e.amount > 0)) return sum;
    const myShare = e.mortgagePaymentScope === 'myShare';
    if (opts.wholeLoan) return sum + (myShare ? e.amount / share : e.amount);
    return sum + (myShare ? e.amount : e.amount * share);
  }, 0);
  return Number.isFinite(total) ? total : 0;
}

/** Ids of the fixed expenses `planPaydownTotal` sums: the plan's own loan paydowns. */
export function planPaydownIds(
  allocations: readonly SavingsAllocation[] | undefined,
  fixedExpenses: readonly (LinkedExpense & Pick<FixedExpense, 'id'>)[],
  debts?: PaydownDebts,
  housingMode?: HousingMode,
): string[] {
  if (!allocations?.length) return [];
  const byId = new Map(allocations.map(a => [a.id, a]));
  return fixedExpenses
    .filter((e) => planPaydownRow(e, byId, debts, housingMode) && Number.isFinite(e.amount) && e.amount > 0)
    .map((e) => e.id);
}

/** A target the allocation panel offers, as `destinationKey` value and label. */
export interface AllocationTargetOption {
  v: string;
  l: string;
  invalid?: boolean;
}

/**
 * The targets a plan row can point at, with their labels: one flat list whose
 * value encodes both kind and target id (`destinationKey`). A used BSU, a
 * first-time buyer's mortgage and a revolving debt are kept only while a row
 * still points at them, marked invalid, so the select shows the real target.
 * A target that no longer exists gets its option per row (`withMissingTarget`).
 */
export function allocationTargetOptions(
  t: Pick<Translations, 'expenseDestination' | 'savingsAllocation'>,
  d: {
    savingsAccounts: SavingsAccount[];
    debts: Pick<Debt, 'id' | 'name' | 'revolving'>[];
    housingMode: HousingMode;
    allocations: SavingsAllocation[];
    bsuUsed?: boolean;
  },
): AllocationTargetOption[] {
  const { savingsAccounts, debts, housingMode, allocations } = d;
  return [
    { v: 'bufferAccount', l: t.expenseDestination.buffer },
    { v: 'portfolio', l: t.expenseDestination.portfolio },
    ...(!d.bsuUsed ? [{ v: 'bsu', l: t.expenseDestination.bsu }]
      : allocations.some(a => a.destinationKind === 'bsu') ? [{ v: 'bsu', l: t.expenseDestination.bsuUsed, invalid: true }] : []),
    ...savingsAccounts.map(s => ({ v: `savingsAccount:${s.id}`, l: `${t.expenseDestination.savings}: ${s.name}` })),
    ...(housingMode !== 'first_buyer'
      ? [{ v: 'mortgage', l: t.expenseDestination.mortgage }]
      : allocations.some(a => a.destinationKind === 'mortgage')
        ? [{ v: 'mortgage', l: `${t.expenseDestination.mortgage} (${t.savingsAllocation.notCountedFirstBuyer})`, invalid: true }]
        : []),
    // A revolving balance is cleared every month: paying it is spending, not
    // principal, so it is no place to send savings (see planPaydownRow).
    ...debts
      .filter(debt => !debt.revolving || allocations.some(a => a.destinationKind === 'debt' && a.debtId === debt.id))
      .map(debt => ({
        v: `debt:${debt.id}`,
        l: `${t.expenseDestination.debt}: ${debt.name}${debt.revolving ? ` (${t.savingsAllocation.notCountedRevolving})` : ''}`,
        invalid: !!debt.revolving,
      })),
  ];
}

/**
 * `options` plus a disabled one for `key` when none has it: a stored target
 * whose savings account or debt is gone. Without it the select would show the
 * first option as if that were the target, and a save could move onto it.
 * Added per select, so only the row that points there lists it.
 */
export function withMissingTarget(
  options: AllocationTargetOption[], key: string | undefined, label: string,
): AllocationTargetOption[] {
  return !key || options.some(o => o.v === key) ? options : [...options, { v: key, l: label, invalid: true }];
}

/**
 * The loans a paydown expense can pay, for the expense dialog, as
 * `destinationKey` values. `stored` is the expense's current target: a
 * first-time buyer's mortgage, or a debt that is gone, keeps a disabled option
 * so the select shows it and a save leaves it as it is.
 */
export function paydownTargetOptions(
  t: Pick<Translations, 'expenseDestination'>,
  d: { debts: Pick<Debt, 'id' | 'name'>[]; housingMode: HousingMode; stored?: string },
): AllocationTargetOption[] {
  const mortgage = t.expenseDestination.mortgagePayment;
  return withMissingTarget([
    ...(d.housingMode !== 'first_buyer' ? [{ v: 'mortgage', l: mortgage }]
      : d.stored === 'mortgage' ? [{ v: 'mortgage', l: t.expenseDestination.mortgageFirstBuyer, invalid: true }] : []),
    ...d.debts.map(debt => ({ v: `debt:${debt.id}`, l: `${t.expenseDestination.debt}: ${debt.name}` })),
  ], d.stored, t.expenseDestination.targetMissing);
}
