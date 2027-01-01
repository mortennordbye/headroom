// Trailing savings-rate health, derived from the same `monthlyCashflow` rows
// that feed SavingsRateChart. Pure + unit-tested so the Budget page can flag a
// slipping rate without re-deriving the money math in a component.
import type { BalanceSnapshot, FixedExpense, Saving, SavingsAccount, HousingMode } from '../context/FinanceContext';
import { fixedExpensesForMonth } from './snapshots';
import { planMonthlySavingFor } from './calculations';
import { isMissingTarget, planPaydownTotal, type PaydownDebts, type SavingsAllocation } from './savingsAllocation';

/** The savings accounts a transfer can still reach (`isMissingTarget`). */
type AccountIds = readonly Pick<SavingsAccount, 'id'>[];

/** Finite-and-non-negative guard against a hand-edited undefined/NaN amount. */
const amount = (n: number | undefined): number => (Number.isFinite(n) ? Math.max(0, n as number) : 0);

/**
 * What the savings list moves every month. It leaves free-to-spend like any
 * fixed expense, but it is still the user's money, so the savings rate must not
 * subtract it as if it were consumption — and the investing recommendation must
 * count it as already set aside rather than asking for it again.
 *
 * Mortgage/debt paydown is not in here: it is a `FixedExpense`, not a transfer.
 * Two rules apply to it instead. A paydown the allocation plan set up counts
 * as saving toward the target and in the saving/spending split, at its whole
 * gross amount (`planPaydownTotal`). That assumes it is an extra on top of the
 * loan's own instalment, which already covers the interest, so all of it is
 * principal. Any other paydown is an expense whose gross payment is mostly
 * interest. The savings-rate chart adds back only the principal of every
 * paydown (`monthlyPaydownPrincipal` in automation.ts), plan-made or not.
 *
 * A paused saving moves nothing, so it is left out: pausing is how a month with
 * no room to save frees the money for spending.
 */
export function savingsContributionTotal(savings: Saving[]): number {
  return savings.reduce((sum, s) => (s.paused ? sum : sum + amount(s.amount)), 0);
}

/** Where the planned saving goes, kr a month, for the forecast's wealth tax. */
export interface SavingsSplit {
  /** Transfers to shares and funds. */
  toShares: number;
  /** Transfers to anything else: accounts, buffer, BSU, crypto. */
  toOther: number;
  /** The part of the plan no transfer moves yet. */
  unallocated: number;
}

/** `savings` are resolved transfers, and `plannedMonthly` the whole planned
 *  saving on the same income (they are part of it). */
export function savingsSplit(savings: Saving[], plannedMonthly: number): SavingsSplit {
  const toShares = savingsContributionTotal(savings.filter(s => s.destinationKind === 'portfolio'));
  const total = savingsContributionTotal(savings);
  return { toShares, toOther: total - toShares, unallocated: Math.max(0, amount(plannedMonthly) - total) };
}

/** The part (0..1) of new saving that goes to shares and funds. What no transfer
 *  moves yet has no destination, so it follows `todayRatio`, the shares' part of
 *  today's financial assets. */
export function savingsSharesRatio(split: SavingsSplit | undefined, todayRatio: number): number {
  if (!split) return todayRatio;
  const planned = split.toShares + split.toOther + split.unallocated;
  return planned > 0 ? (split.toShares + split.unallocated * todayRatio) / planned : todayRatio;
}

/**
 * Income minus CONSUMPTION — the pool a savings plan is a share of, and the same
 * quantity `calcRecommendations` calls `base`. Only fixed expenses are
 * subtracted: a saving is not a cost, and taking it off would make the plan a
 * share of a pool it had already been removed from.
 */
export function savingsBase(effectiveIncome: number, fixedExpenses: FixedExpense[]): number {
  const consumption = fixedExpenses.reduce((sum, e) => sum + amount(e.amount), 0);
  return Math.max(0, (Number.isFinite(effectiveIncome) ? effectiveIncome : 0) - consumption);
}

/**
 * The share of `base` that keeps `amount` moving — the conversion behind a
 * kr → % switch. Undefined when there is no base to take a share of.
 *
 * Four decimals, not two. At a ~31 000 base a 0.01-point rounding is worth
 * ~1.6 kr, so a coarser share made switching kr → % move the amount by a krone
 * — changing a unit must never change what you save. Four decimals keeps the
 * round-trip exact to the krone for any realistic base.
 */
export function percentOfSavingsBase(amount: number, base: number): number | undefined {
  return base > 0 ? Math.round((amount / base) * 1_000_000) / 10_000 : undefined;
}

/**
 * The month's savings target in kroner: the share of the savings base the plan
 * sets aside. The same quantity `calcRecommendations` computes as `targetTotal`,
 * restated here so `resolveSavingsAmounts` can size a 'rest' row without
 * reaching for the whole recommendation.
 */
export function savingsTargetAmount(base: number, savingsTargetPercent: number): number {
  const pct = Number.isFinite(savingsTargetPercent)
    ? Math.min(100, Math.max(0, savingsTargetPercent))
    : 0;
  return Math.round((Math.max(0, base) * pct) / 100);
}

/**
 * Resolve derived savings into this month's kroner.
 *
 * A saving may be sized in one of three ways instead of a frozen `amount`:
 * 'percent' is "this share of the month's savings base", and 'rest' is
 * "whatever the other savings leave of the savings target". Both make a transfer
 * follow income: import a bigger payslip and the amount moved rises with it,
 * instead of the target rising while the transfer stays put.
 *
 * `base` is `savingsBase(income, fixedExpenses)` — passed in rather than derived
 * here, because a saving no longer lives in the expense list it is measured
 * against.
 *
 * Returns the same array (and the same row objects) when there is nothing to
 * resolve, so callers memoized on identity don't churn.
 *
 * `paydown` is the plan's own loan paydowns (`planPaydownTotal`). They are
 * saving, so they are out of the spending the target is a share of and they
 * already fill part of it: a 'rest' row takes what is left after them too. A
 * '%' row stays a share of `base`, the pool it was activated against.
 *
 * With `savingsAccounts`, a transfer to an account that no longer exists
 * resolves to 0 kr: the runner moves nothing there, so it is no saving and
 * claims nothing of the target a 'rest' row splits.
 */
export function resolveSavingsAmounts(
  savings: Saving[],
  base: number,
  savingsTargetPercent: number,
  paydown: number = 0,
  savingsAccounts?: AccountIds,
): Saving[] {
  const paid = amount(paydown);
  return resolveAgainstTarget(
    savings, base, Math.max(0, savingsTargetAmount(base + paid, savingsTargetPercent) - paid), savingsAccounts);
}

function resolveAgainstTarget(savings: Saving[], base: number, target: number, savingsAccounts?: AccountIds): Saving[] {
  const gone = (s: Saving) => isMissingTarget(s, { savingsAccounts });
  const anyGone = !!savingsAccounts && savings.some(gone);
  const hasPercent = savings.some(s => isPercentSavings(s));
  // A paused rest row moves nothing, so it takes no share of the pool.
  const restCount = savings.reduce((n, s) => (isRestSavings(s) && !s.paused && !gone(s) ? n + 1 : n), 0);
  if (!hasPercent && restCount === 0 && !anyGone) return savings;
  const resolved = savings.map(s =>
    gone(s) ? { ...s, amount: 0 }
      : isPercentSavings(s)
        ? { ...s, amount: Math.round((Math.max(0, base) * (s.percent as number)) / 100) }
        : s,
  );
  if (restCount === 0) return resolved;
  // What the other savings already claim of the target — percentages resolved
  // above, fixed rows at their stated kroner. Neither depends on a 'rest' row,
  // so this can't feed back on itself. A paused row moves nothing, so it claims
  // nothing either.
  const claimed = resolved.reduce(
    (sum, s) => (isRestSavings(s) || s.paused ? sum : sum + amount(s.amount)),
    0,
  );
  const pool = Math.max(0, target - claimed);
  // Split evenly between the rest rows, the odd kroner to the first, so they sum
  // to exactly the pool. More than one is unusual but well-defined — two rows
  // asking for "the rest" get half each. Same rule as resolveAllocation.
  const each = Math.floor(pool / restCount);
  let extra = pool - each * restCount;
  return resolved.map(s => (isRestSavings(s) && !s.paused && !gone(s) ? { ...s, amount: each + (extra-- > 0 ? 1 : 0) } : s));
}

/**
 * The savings list with an edit dialog's draft standing in for the row it edits
 * (or appended, when adding), so a 'rest' row can be sized against its siblings.
 * The draft carries the dialog's own pause state: a stored `paused` would make
 * the resolver skip a row the user is resuming and show its stale amount.
 */
export function draftSavingsRows(
  savings: Saving[],
  original: Saving | undefined,
  id: string,
  draft: Pick<Saving, 'amount' | 'mode' | 'percent' | 'paused'> & { name?: string },
): Saving[] {
  const row: Saving = {
    ...(original ?? { name: draft.name ?? '', destinationKind: 'portfolio' as const }),
    id,
    amount: draft.amount,
    mode: draft.mode,
    percent: draft.percent,
    paused: draft.paused || undefined,
  };
  return original ? savings.map(s => (s.id === id ? row : s)) : [...savings, row];
}

/**
 * Resolve the savings for one month, honouring that month's adjustment (the
 * kroner the user chose to save this month instead of the plan) when there is
 * one. Without an adjustment this is `resolveSavingsAmounts`.
 *
 * With one, the adjustment is the month's target: a 'rest' row takes what the
 * others leave of it, and when the other transfers alone are more than it they
 * are cut down to fit (see `capSavingsToTotal`). So a month set to 0 kr moves
 * nothing, and the plan itself is untouched for every other month.
 *
 * The adjustment is what the savings TRANSFERS move. The plan's loan paydowns
 * are fixed expenses an adjustment never cuts, so they come on top of it.
 * `savingsAccounts` as in `resolveSavingsAmounts`.
 */
export function resolveSavingsForMonth(
  savings: Saving[],
  base: number,
  savingsTargetPercent: number,
  monthSaving: number | undefined,
  paydown: number = 0,
  savingsAccounts?: AccountIds,
): Saving[] {
  if (monthSaving === undefined) return resolveSavingsAmounts(savings, base, savingsTargetPercent, paydown, savingsAccounts);
  const target = amount(Math.round(monthSaving));
  return capSavingsToTotal(resolveAgainstTarget(savings, base, target, savingsAccounts), target);
}

/**
 * Scale the active (unpaused) savings down so they sum to exactly `cap`, each
 * by the same share, to the whole krone. Rows already within the cap come back
 * unchanged (same array). Used for a month adjusted below its fixed transfers,
 * and on its own for a recorded month, whose snapshot is never re-resolved.
 */
export function capSavingsToTotal(savings: Saving[], cap: number): Saving[] {
  const limit = amount(cap);
  const total = savingsContributionTotal(savings);
  if (total <= limit) return savings;
  const scaled = savings.map(s => (s.paused ? s : { ...s, amount: Math.floor((amount(s.amount) * limit) / total) }));
  // Hand the kroner lost to flooring to the first rows that move anything, so
  // the month adds up to the cap exactly.
  let extra = limit - savingsContributionTotal(scaled);
  return scaled.map((s, i) => (!s.paused && amount(savings[i].amount) > 0 && extra-- > 0 ? { ...s, amount: s.amount + 1 } : s));
}

/** The persisted state a month's savings are derived from. */
export interface MonthSavingsInput {
  savings: Saving[];
  savingsTargetPercent: number;
  savingsMonthOverrides: Record<string, number>;
  balanceSnapshots: Record<string, BalanceSnapshot>;
  fixedExpenses: FixedExpense[];
  /** The plan rows, so the month's own loan paydowns count toward its target. */
  savingsAllocations?: SavingsAllocation[];
  /** So a paydown onto a revolving debt stays spending (`planPaydownRow`). */
  debts?: PaydownDebts;
  /** So a first-time buyer's mortgage paydown stays spending (`planPaydownRow`). */
  housingMode: HousingMode;
  /** So a transfer to an account that is gone moves nothing (`resolveSavingsAmounts`). */
  savingsAccounts?: AccountIds;
}

/**
 * The savings that applied in `monthKey`, resolved to kroner. A past month with a
 * recorded snapshot reads that month's savings as captured (never re-resolved,
 * only capped by a month adjustment); any other month resolves the live plan
 * against its own pool, `income` minus that month's fixed expenses, honouring
 * the month's adjustment. `income` is that month's effective net income.
 */
export function savingsForMonth(
  data: MonthSavingsInput,
  monthKey: string,
  nowKey: string,
  income: number,
): Saving[] {
  const monthSaving = data.savingsMonthOverrides[monthKey];
  const recorded = monthKey < nowKey ? data.balanceSnapshots[monthKey] : undefined;
  if (recorded?.fixedExpenses !== undefined) {
    const plan = recorded.savings ?? [];
    return monthSaving === undefined ? plan : capSavingsToTotal(plan, monthSaving);
  }
  const fixed = fixedExpensesForMonth(data.balanceSnapshots, data.fixedExpenses, monthKey, nowKey);
  return resolveSavingsForMonth(data.savings, savingsBase(income, fixed), data.savingsTargetPercent, monthSaving,
    planPaydownTotal(data.savingsAllocations, fixed, data.debts, data.housingMode), data.savingsAccounts);
}

/** What `monthKey` moved into savings: the total of `savingsForMonth`. */
export function savingsContributionsForMonth(
  data: MonthSavingsInput,
  monthKey: string,
  nowKey: string,
  income: number,
): number {
  return savingsContributionTotal(savingsForMonth(data, monthKey, nowKey, income));
}

/** A saving driven by a share of the base rather than a fixed amount. */
export function isPercentSavings(s: Saving): boolean {
  return s.mode === 'percent'
    && typeof s.percent === 'number'
    && Number.isFinite(s.percent)
    && s.percent > 0;
}

/** A saving that takes whatever the others leave of the target. */
export function isRestSavings(s: Saving): boolean {
  return s.mode === 'rest';
}

/** What `targetRateOfIncome` restates. Every figure is the plan's, for one month. */
export interface TargetRateInput {
  /** The month's effective net income. */
  income: number;
  /** The fixed expenses without the savings transfers, plan paydowns included. */
  fixedTotal: number;
  /** What the plan's savings transfers move (`savingsContributionTotal`). */
  planContributions: number;
  /** The plan's own loan paydowns (`planPaydownTotal`), a part of `fixedTotal`. */
  planPaydown: number;
  /** The principal every paydown expense moves off the loans (`monthlyPaydownPrincipal`). */
  paydownPrincipal: number;
  /** `savingsTargetPercent`: a share of the savings base, not of income. */
  targetPct: number;
}

/**
 * The user's savings target restated as a share of income, so it can be
 * compared against (and drawn on top of) the income-denominated rate from
 * `planSavingsRateSeries`.
 *
 * `savingsTargetPercent` is a share of income minus consumption (see
 * calcRecommendations), a different quantity from the chart's share of income.
 * So the target is what the plan sets aside in a month, over income:
 *
 * - the cash saving from `planMonthlySavingFor`: the transfers plus whatever of
 *   the target they leave unallocated. A fully automated target counts once,
 *   and transfers above the target count in full.
 * - plus the principal of the paydown expenses, which the rate counts as kept.
 *   A plan paydown fills part of the target but is left out of the cash figure,
 *   so it counts once, as principal.
 *
 * 0 for a month with no income. Every input is guarded, so a hand-edited NaN
 * can't reach the chart.
 */
export function targetRateOfIncome(input: TargetRateInput): number {
  const income = Number.isFinite(input.income) ? input.income : 0;
  if (income <= 0) return 0;
  const pct = Number.isFinite(input.targetPct) ? Math.min(100, Math.max(0, input.targetPct)) : 0;
  // A broken fixed total leaves the savings base unknown: count only the
  // transfers, not a target share of the whole income.
  const fixed = Number.isFinite(input.fixedTotal) ? input.fixedTotal : income;
  const cash = planMonthlySavingFor(income, fixed, amount(input.planContributions), pct,
    amount(input.planPaydown));
  const kept = amount(cash) + amount(input.paydownPrincipal);
  return Math.round((kept / income) * 1000) / 10;
}

export interface PlanSavingsRow {
  month: string;   // 'yyyy-MM'
  income: number;
  /** Share of income left after the consumption part of the fixed expenses, %. */
  rate: number;
  /** Always true — a plan row is never an unmeasured month. */
  measured: boolean;
}

/**
 * The savings rate as a PLAN figure: for each month, the share of income left
 * after the consumption part of the fixed expenses.
 *
 * Deliberately transaction-free. The chart used to plot
 * (income − fixed − logged spend) / income, which meant a single imported
 * transfer moved a line the user reads as their budget, and months from before a
 * bank was connected had to be blanked out as "unmeasured". This version answers
 * the question the card's own subtitle asks — "andel av inntekt igjen etter
 * utgifter" — from income, fixed expenses and the savings target alone, so it is
 * complete for every month and identical whether or not a bank is connected.
 *
 * `spendFixedTotal` must exclude automated savings contributions and the
 * principal part of loan payments: money moved to a savings account or off a
 * loan is retained, not spent (see `savingsContributionTotal` and
 * `monthlyPaydownPrincipal`).
 */
export function planSavingsRateSeries(
  months: string[],
  monthlyIncomes: Record<string, number>,
  // One flat figure, or each month's own estimate (`estimatedMonthIncome`).
  fallbackIncome: number | ((month: string) => number),
  spendFixedTotal: number,
): PlanSavingsRow[] {
  return months.map((month) => {
    const income = monthlyIncomes[month] ?? (typeof fallbackIncome === 'function' ? fallbackIncome(month) : fallbackIncome);
    const rate = income > 0 ? Math.round(((income - spendFixedTotal) / income) * 1000) / 10 : 0;
    return { month, income, rate, measured: true };
  });
}

export interface SavingsRateStatus {
  trailingRate: number;  // average savings rate over the trailing window, %
  belowTarget: boolean;  // trailing rate under the target
  shortfallPp: number;   // percentage points under target (0 when at/above)
  months: number;        // real months actually averaged
}

/**
 * Average the last `window` months' savings rate and flag when it has slipped
 * under the user's target. Months with no income (rate 0 from a blank/zero
 * income) and months with no logged spend (`measured === false`, e.g. before a
 * bank was connected) are skipped so a data gap doesn't fake a decline — or,
 * worse, fake an improvement. Returns null when there are no real months.
 */
export function savingsRateStatus(
  rows: { income: number; rate: number; measured: boolean }[],
  targetPct: number,
  window: number = 3,
): SavingsRateStatus | null {
  const recent = rows.slice(-window).filter((r) => r.income > 0 && r.measured);
  if (recent.length === 0) return null;
  const trailingRate = recent.reduce((s, r) => s + r.rate, 0) / recent.length;
  const belowTarget = trailingRate < targetPct;
  return {
    trailingRate: Math.round(trailingRate * 10) / 10,
    belowTarget,
    shortfallPp: belowTarget ? Math.round((targetPct - trailingRate) * 10) / 10 : 0,
    months: recent.length,
  };
}
