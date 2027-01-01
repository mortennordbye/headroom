// Debt modeling: single-debt amortization + multi-debt payoff planning
// (avalanche / snowball with a shared extra-payment budget). Pure functions so
// they can be unit-tested and reused by the UI without React.

import type { Debt, DebtType, BalanceSnapshot, FixedExpense } from '../context/FinanceContext';
import type { LoanType } from './calculations';
import { planPaydownRow, type SavingsAllocation } from './savingsAllocation';

const MAX_MONTHS = 600; // 50 years — anything beyond this counts as "never pays off"
const EPS = 0.005;      // treat sub-øre balances as zero

/** Finite-or-0: keeps a hand-edited undefined/NaN balance out of the money math. */
const finite = (n: number | undefined): number => (Number.isFinite(n) ? (n as number) : 0);

/** 'YYYY-MM' → absolute month index (year*12 + month). */
const monthIndex = (key: string): number => {
  const [y, m] = key.split('-').map(Number);
  return y * 12 + (m - 1);
};

/**
 * How many months a debt is still interest-free, relative to `nowMonthKey`:
 * the months before `interestFreeUntil`. 0 for a debt with no interest-free
 * period, a revolving line, once the period is in the past, or with no
 * `nowMonthKey`.
 */
function interestFreeMonths(debt: Debt, nowMonthKey?: string): number {
  if (!debt.interestFreeUntil || debt.revolving || !nowMonthKey) return 0;
  if (!/^\d{4}-\d{2}$/.test(debt.interestFreeUntil)) return 0;
  return Math.max(0, monthIndex(debt.interestFreeUntil) - monthIndex(nowMonthKey));
}

/**
 * How many months a debt's payment is still deferred. Only a student loan
 * defers its payment during the interest-free period (Lånekassen: no payment
 * due while studying); during these months the payoff planner takes only a
 * voluntary payment (`paidWhileDeferred`), so with none the balance sits flat.
 * Any other interest-free debt is paid as normal through its period.
 */
function defermentMonths(debt: Debt, nowMonthKey?: string): number {
  return debt.type === 'student' ? interestFreeMonths(debt, nowMonthKey) : 0;
}

/** True while a student loan's payment is deferred (see `defermentMonths`). */
export function paymentDeferred(debt: Debt, nowMonthKey: string): boolean {
  return defermentMonths(debt, nowMonthKey) > 0;
}

/**
 * What a serial debt pays off each month: its payment (`minPayment`) less a
 * month's interest at today's rate, or the whole payment in a period paid
 * without interest. `month` is the month the payment was last worked out in.
 * Undefined for an annuity, or when the payment does not cover the interest.
 */
export function serialPrincipal(
  d: Pick<Debt, 'balance' | 'rate' | 'minPayment' | 'loanType' | 'revolving' | 'interestFreeUntil' | 'type'>, month?: string,
): number | undefined {
  if (d.loanType !== 'serial' || d.revolving) return undefined;
  const principal = finite(d.minPayment) - serialInterest(d, month);
  return principal > 0 ? principal : undefined;
}

/** A month's interest in a serial debt's payment. */
function serialInterest(d: Pick<Debt, 'balance' | 'rate' | 'revolving' | 'interestFreeUntil' | 'type'>, month?: string): number {
  const debt = d as Debt;
  const free = interestFreeMonths(debt, month) > 0 && defermentMonths(debt, month) === 0;
  return free ? 0 : Math.max(0, finite(d.balance)) * finite(d.rate) / 1200;
}

/** A serial debt's payment (`minPayment`) for `principal` a month on its balance now. */
export function serialPayment(d: Pick<Debt, 'balance' | 'rate' | 'revolving' | 'interestFreeUntil' | 'type'>, principal: number, month?: string): number {
  return Math.round((principal + serialInterest(d, month)) * 100) / 100;
}

/** A serial debt after an edit of its balance or rate alone: the principal stays, so the
 *  payment follows. A payment the edit changed, or an annuity, is left as it is. */
export function keepSerialPrincipal(prev: Debt, next: Debt, month: string): Debt {
  if (next.loanType !== 'serial' || next.minPayment !== prev.minPayment || (next.balance === prev.balance && next.rate === prev.rate)) return next;
  const principal = serialPrincipal(prev, month);
  return principal === undefined ? next : { ...next, minPayment: serialPayment(next, principal, month) };
}

export type DebtRateStatus = 'known' | 'unknown' | 'interestFree';

/**
 * What a debt's `rate` means this month: 'interestFree' while its interest-free
 * period runs (then `rate` is the rate after the period), 'unknown' when the
 * rate was never entered (`rateUnknown`), else 'known'. A revolving line is
 * paid in full and charges no interest, so its rate counts as known.
 */
export function debtRateStatus(debt: Debt, nowMonthKey: string): DebtRateStatus {
  if (debt.revolving) return 'known';
  if (interestFreeMonths(debt, nowMonthKey) > 0) return 'interestFree';
  return debt.rateUnknown ? 'unknown' : 'known';
}

/**
 * The debts a payoff plan includes (a balance, not revolving) whose rate is
 * not known (`rateUnknown`, also an unknown rate after an interest-free
 * period). Their stored rate (usually 0) is a placeholder, so a plan that
 * includes them has interest and payoff figures that are too low.
 */
export function unknownRateDebtIds(debts: readonly Debt[]): string[] {
  return debts.filter(d => d.rateUnknown === true && !d.revolving && finite(d.balance) > EPS).map(d => d.id);
}

/** Months before the end of an interest-free period at which to warn. */
export const INTEREST_FREE_WARN_MONTHS = 3;

/**
 * The months left of a debt's interest-free period when it ends within
 * `INTEREST_FREE_WARN_MONTHS` (1 = interest starts next month), else null.
 */
export function interestFreeEndingSoon(debt: Debt, nowMonthKey: string): number | null {
  const left = interestFreeMonths(debt, nowMonthKey);
  return left > 0 && left <= INTEREST_FREE_WARN_MONTHS ? left : null;
}

export interface AmortizationResult {
  months: number;         // months to reach zero (0 if already clear)
  totalInterest: number;  // interest paid over the life of the debt
  feasible: boolean;      // false when the payment can't outrun the interest
  schedule: number[];     // remaining balance after each month (for charting)
}

/**
 * Amortize one debt at a fixed monthly payment. On a serial loan (`loanType`)
 * `monthlyPayment` is the first one: its principal part is paid every month and
 * the interest comes on top, so the payment falls.
 */
export function amortize(balance: number, annualRatePct: number, monthlyPayment: number, loanType?: LoanType): AmortizationResult {
  if (balance <= EPS) return { months: 0, totalInterest: 0, feasible: true, schedule: [0] };
  const r = annualRatePct / 1200;
  let bal = balance;
  let totalInterest = 0;
  const schedule: number[] = [];
  // Infeasible if the first month's interest already meets/exceeds the payment
  // (and there is interest at all) — the balance would never shrink.
  if (r > 0 && monthlyPayment <= bal * r) {
    return { months: Infinity, totalInterest: Infinity, feasible: false, schedule: [] };
  }
  const serialPrincipal = loanType === 'serial' ? monthlyPayment - balance * r : undefined;
  let months = 0;
  while (bal > EPS && months < MAX_MONTHS) {
    const interest = bal * r;
    bal += interest;
    totalInterest += interest;
    bal -= Math.min(serialPrincipal === undefined ? monthlyPayment : serialPrincipal + interest, bal);
    months += 1;
    schedule.push(Math.max(0, bal));
  }
  const feasible = bal <= EPS;
  // Mirror planPayoff: hitting the MAX_MONTHS cap without clearing the balance
  // means "never pays off" — report Infinity, not a misleading "600 months".
  if (!feasible) return { months: Infinity, totalInterest: Infinity, feasible, schedule: [] };
  return { months, totalInterest, feasible, schedule };
}

export interface ExtraPaymentSavings {
  baseMonths: number;      // months to pay off at the scheduled payment
  extraMonths: number;     // months to pay off with the extra added each month
  monthsSaved: number;     // baseMonths − extraMonths (0 when infeasible)
  baseInterest: number;
  extraInterest: number;
  interestSaved: number;   // baseInterest − extraInterest (0 when infeasible)
  feasible: boolean;       // both legs actually amortize
}

/**
 * What one fixed extra monthly payment does to a mortgage: months and interest
 * saved versus paying only the scheduled payment. Both legs run through
 * `amortize`, so the comparison is internally consistent. `basePayment` is the
 * scheduled payment (from `calcLoanPayment`, passed in to avoid a cross-module
 * import); `extraMonthly` is clamped at 0 since a negative "extra" is meaningless.
 */
export function extraPaymentSavings(
  balance: number,
  annualRatePct: number,
  basePayment: number,
  extraMonthly: number,
  loanType?: LoanType,
): ExtraPaymentSavings {
  const extra = Math.max(0, extraMonthly);
  const base = amortize(balance, annualRatePct, basePayment, loanType);
  const withExtra = amortize(balance, annualRatePct, basePayment + extra, loanType);
  const feasible = base.feasible && withExtra.feasible;
  return {
    baseMonths: base.months,
    extraMonths: withExtra.months,
    monthsSaved: feasible ? base.months - withExtra.months : 0,
    baseInterest: base.totalInterest,
    extraInterest: withExtra.totalInterest,
    interestSaved: feasible ? base.totalInterest - withExtra.totalInterest : 0,
    feasible,
  };
}

export type PayoffStrategy = 'avalanche' | 'snowball';

export interface PayoffPlan {
  months: number;
  totalInterest: number;
  feasible: boolean;
  perDebt: { id: string; payoffMonth: number; interest: number }[];
  balanceSeries: { month: number; total: number }[]; // total debt remaining per month, incl. month 0
}

/**
 * Simulate paying down several debts with the "rollover" method: every debt gets
 * its minimum each month, and the leftover budget (extra + freed-up minimums from
 * cleared debts) is thrown at the highest-priority debt. Avalanche prioritises the
 * highest rate; snowball the smallest balance.
 */
export function planPayoff(debts: Debt[], extraMonthly: number, strategy: PayoffStrategy, nowMonthKey?: string): PayoffPlan {
  return simulatePayoff(debts, extraMonthly, strategy, nowMonthKey, MAX_MONTHS, true);
}

/**
 * The rollover loop behind `planPayoff` and `calcDebtBalanceByYear`. With
 * `stopWhenInfeasible` it gives up (planPayoff's "never") as soon as the budget
 * can't cover a month's interest; without it the loop keeps paying for
 * `maxMonths` and the unpaid interest compounds onto the balance. A debt
 * with a payment ≤ 0 is then held flat instead (payment unknown).
 */
function simulatePayoff(
  debts: Debt[], extraMonthly: number, strategy: PayoffStrategy, nowMonthKey: string | undefined,
  maxMonths: number, stopWhenInfeasible: boolean,
  paidWhileDeferredAt?: (debtId: string, month: number) => number,
): PayoffPlan {
  // Revolving debts (credit cards paid in full each month) never amortize, so
  // they're excluded from the payoff simulation — they'd otherwise show a bogus
  // "paid off in N months" that never happens. They still count in net worth.
  const active = debts.filter(d => d.balance > EPS && !d.revolving);
  const startTotal = active.reduce((s, d) => s + d.balance, 0);
  if (active.length === 0) {
    return { months: 0, totalInterest: 0, feasible: true, perDebt: [], balanceSeries: [{ month: 0, total: 0 }] };
  }

  const bal = active.map(d => d.balance);
  // A missing or non-finite rate/payment counts as 0 so NaN never reaches the sums.
  const rate = active.map(d => finite(d.rate) / 1200);
  const minP = active.map(d => finite(d.minPayment));
  // What goes into a debt while it is deferred: only the voluntary payments
  // (`withLinkedPayments`), never the minimum, which waits for the deferment to end.
  const deferredP = active.map(d => Math.max(0, finite((d as PaidDebt).paidWhileDeferred)));
  // A serial loan's fixed principal: the first payment less its interest (none
  // while the debt is paid as normal through an interest-free period). The
  // interest comes on top each month. A payment that does not cover the interest
  // has no principal part, so it runs as a fixed payment like any other.
  const serialP = active.map(d => serialPrincipal(d, nowMonthKey));
  const interest = active.map(() => 0);
  const payoffMonth = active.map(() => 0);
  // Months each debt's payment is still deferred (Lånekassen studielån):
  // while `month < defer[i]` it takes no rollover, and only its voluntary
  // payment (`deferredP`) is in the budget, not its minimum; with none the
  // balance sits flat. Without `stopWhenInfeasible`, a debt with no positive
  // payment is a payment we don't know (often a fixed expense pays it): it is
  // held flat the same way, for good, rather than compounding without bound.
  const defer = active.map(d =>
    !stopWhenInfeasible && !(d.minPayment > 0) ? Infinity : defermentMonths(d, nowMonthKey));
  // Months each debt accrues no interest: its interest-free period (any debt
  // type), and at least its deferment, so a held-flat debt never compounds.
  const free = active.map((d, i) => Math.max(defer[i], interestFreeMonths(d, nowMonthKey)));

  const order = active
    .map((_, i) => i)
    .sort((a, b) => (strategy === 'avalanche' ? rate[b] - rate[a] : bal[a] - bal[b]));

  // A deferred loan cleared before its deferment ends never starts its minimum:
  // what it frees for the other debts is the voluntary payment, for good.
  const clearedDeferred = active.map(() => false);

  const extra = Math.max(0, extraMonthly);
  const balanceSeries: { month: number; total: number }[] = [{ month: 0, total: startTotal }];

  let month = 0;
  while (month < maxMonths) {
    // Budget this month: extra + each debt's payment: its minimum once the
    // deferment has ended, its voluntary payment while deferred (a deferred
    // student loan's minimum joins the budget only once repayment starts).
    // `paidWhileDeferredAt`, when given, says the voluntary payment month by month.
    const opening = [...bal];
    const voluntary = (i: number) =>
      (paidWhileDeferredAt ? Math.max(0, finite(paidWhileDeferredAt(active[i].id, month))) : deferredP[i]);
    const payment = (i: number) => (serialP[i] === undefined ? minP[i]
      : serialP[i] + (opening[i] > EPS && month >= free[i] ? opening[i] * rate[i] : 0));
    const due = (i: number) => (month >= defer[i] && !clearedDeferred[i] ? payment(i) : voluntary(i));
    let budget = extra;
    // The part of it a still-deferred loan with a balance takes for itself: it
    // pays none of the other debts' interest.
    let earmarked = 0;
    for (let i = 0; i < minP.length; i++) {
      budget += due(i);
      if (month < defer[i] && bal[i] > EPS) earmarked += Math.min(voluntary(i), bal[i]);
    }

    // Accrue interest (interest-free and deferred debts accrue nothing).
    let monthInterest = 0;
    for (let i = 0; i < bal.length; i++) {
      if (bal[i] > EPS && month >= free[i]) {
        const int = bal[i] * rate[i];
        bal[i] += int;
        interest[i] += int;
        monthInterest += int;
      }
    }
    // Infeasible: the available budget can't even cover this month's interest.
    // Guarded by monthInterest > 0 so an all-deferred month (0 interest, maybe 0
    // budget) doesn't read as infeasible.
    if (stopWhenInfeasible && monthInterest > 0 && budget - earmarked <= monthInterest) {
      return { months: Infinity, totalInterest: Infinity, feasible: false, perDebt: [], balanceSeries };
    }

    let pool = budget;
    // Payments due first (capped at remaining balance; a deferred debt takes
    // only its voluntary payment).
    for (const i of order) {
      if (bal[i] > EPS && pool > 0) {
        const pay = Math.min(due(i), bal[i], pool);
        bal[i] -= pay;
        pool -= pay;
      }
    }
    // Roll the rest onto the priority debt(s) — never onto a still-deferred loan.
    for (const i of order) {
      if (pool <= 0) break;
      if (bal[i] > EPS && month >= defer[i]) {
        const pay = Math.min(bal[i], pool);
        bal[i] -= pay;
        pool -= pay;
      }
    }

    for (let i = 0; i < bal.length; i++) {
      if (bal[i] <= EPS && payoffMonth[i] === 0) {
        payoffMonth[i] = month + 1;
        if (month < defer[i]) clearedDeferred[i] = true;
      }
    }
    month += 1;
    const total = bal.reduce((s, b) => s + Math.max(0, b), 0);
    balanceSeries.push({ month, total });
    if (total <= EPS) break;
  }

  const feasible = bal.every(b => b <= EPS);
  return {
    // Hitting the MAX_MONTHS cap without clearing every debt means "never pays
    // off" — report Infinity (like the interest-infeasible path) so callers
    // format it as "aldri/never" rather than a misleading "50 år".
    months: feasible ? month : Infinity,
    totalInterest: interest.reduce((s, i) => s + i, 0),
    feasible,
    // payoffMonth 0 marks "never cleared within the cap" — report Infinity for
    // the same reason as `months` above.
    perDebt: active.map((d, i) => ({ id: d.id, payoffMonth: payoffMonth[i] === 0 ? Infinity : payoffMonth[i], interest: interest[i] })),
    balanceSeries,
  };
}

/** A debt as `withLinkedPayments` returns it. `paidWhileDeferred` is what its
 *  linked expenses and plan paydowns put in each month while a student loan is
 *  still deferred: voluntary payments that move the balance, while the minimum
 *  waits for the deferment to end. Set only on a debt with `interestFreeUntil`. */
export interface PaidDebt extends Debt {
  paidWhileDeferred?: number;
}

/**
 * The debts with each one's payment set to what is actually paid: the combined
 * amount of the fixed expenses that pay it down (`destinationKind: 'debt'`),
 * never less than its `minPayment`, since the lender wants the minimum either
 * way. A paused expense (`automationPaused`) moves nothing, so it doesn't
 * count; a debt with no active linked expense keeps its `minPayment`.
 *
 * A paydown the savings allocation created (`planPaydownRow`, given
 * `allocations`) is extra principal by construction, so it comes ON TOP of that
 * instalment rather than standing in for it. That is what lets the budget count
 * its whole amount as saving: the instalment already covers the interest.
 *
 * An expense that follows a serial debt (`followsLoan`) pays exactly the debt's
 * own payment, so it doesn't stand in for it.
 *
 * On a loan with `interestFreeUntil`, both also set `paidWhileDeferred`: the
 * payment the projections put in while the loan is deferred.
 */
export function withLinkedPayments(
  debts: Debt[],
  fixedExpenses: FixedExpense[],
  allocations?: readonly SavingsAllocation[],
): PaidDebt[] {
  const byId = new Map((allocations ?? []).map(a => [a.id, a]));
  const linked = new Map<string, number>();
  const extra = new Map<string, number>();
  for (const e of fixedExpenses) {
    if (e.destinationKind !== 'debt' || !e.debtId || e.automationPaused) continue;
    if (e.followsLoan && debts.some(d => d.id === e.debtId && d.loanType === 'serial' && !d.revolving)) continue;
    const amount = finite(e.amount);
    if (!(amount > 0)) continue;
    const into = planPaydownRow(e, byId, debts) ? extra : linked;
    into.set(e.debtId, (into.get(e.debtId) ?? 0) + amount);
  }
  if (linked.size === 0 && extra.size === 0) return debts;
  return debts.map(d => {
    const paid = linked.get(d.id);
    const plus = extra.get(d.id) ?? 0;
    if (!paid && !plus) return d;
    const paidDebt: PaidDebt = {
      ...d,
      minPayment: Math.max(finite(d.minPayment), paid ?? 0) + plus,
      ...(d.interestFreeUntil ? { paidWhileDeferred: (paid ?? 0) + plus } : {}),
    };
    // A linked expense is the payment, so it is no longer unknown. A plan paydown
    // alone comes on top of the instalment and says nothing about it.
    return paid ? clearPaymentUnknown(paidDebt) : paidDebt;
  });
}

/** True when the debt's payment was never entered, so its 0 stands in for an
 *  unknown amount: the load marked it, or (in a blob read without
 *  `sanitizePayload`, as the MCP does) the payment is not a finite number. A
 *  revolving line is paid in full and has no payment to miss. */
export function paymentUnknown(d: Debt): boolean {
  return !d.revolving && (d.minPaymentUnknown === true || !Number.isFinite(d.minPayment));
}

/** The debt without the unknown-payment mark, for when a payment is saved. */
export function clearPaymentUnknown(d: Debt): Debt {
  const { minPaymentUnknown: _cleared, ...rest } = d;
  return rest;
}

/** The debt with a finite balance, rate and payment (non-finite counts as 0),
 *  for callers that read a stored blob without `sanitizePayload` (the MCP). */
export function finiteDebt(d: Debt): Debt {
  return { ...d, balance: finite(d.balance), rate: finite(d.rate), minPayment: finite(d.minPayment) };
}

/**
 * The Budget debt-service line: what is paid on the debts this month, as the
 * debt section pays them. Each debt counts at its `withLinkedPayments` payment
 * (a linked expense above the minimum counts in full). A revolving line is left
 * out, as the payoff plan leaves it out, and so is the minimum of a loan still
 * deferred at `nowMonthKey` (nothing is due); a linked payment into it still
 * counts. `paymentUnknown` is true when a counted debt has an unknown payment,
 * and the line shows then even at a 0 total.
 */
export function debtServiceLine(
  debts: Debt[],
  fixedExpenses: FixedExpense[],
  allocations: readonly SavingsAllocation[] | undefined,
  nowMonthKey: string,
): { total: number; paymentUnknown: boolean; show: boolean } {
  const counted = debts
    .filter(d => !d.revolving)
    .map(d => (defermentMonths(d, nowMonthKey) > 0 ? clearPaymentUnknown({ ...d, minPayment: 0 }) : d));
  const paid = withLinkedPayments(counted, fixedExpenses, allocations);
  const total = totalMinPayments(paid);
  const unknown = paid.some(paymentUnknown);
  return { total, paymentUnknown: unknown, show: total > 0 || unknown };
}

/** Sum of every debt's monthly minimum payment, revolving lines included. A
 *  missing, non-finite or negative `minPayment` counts as 0 so one broken row
 *  can't turn the whole total into NaN or cancel another debt's payment. */
export function totalMinPayments(debts: Debt[]): number {
  return debts.reduce((sum, d) => sum + Math.max(0, finite(d.minPayment)), 0);
}

/**
 * Total non-mortgage debt remaining at the end of each year, index 0..years
 * (year 0 = today). Amortizing debts pay down at their minimum payments with
 * the rollover method (freed minimums accelerate the rest, no extra budget);
 * revolving balances never amortize and are carried flat. A debt whose positive
 * payment can't cover its interest keeps being paid and grows by the interest
 * the payment leaves unpaid. A debt with a payment ≤ 0 has no known payment
 * (often a fixed expense pays it), so it is held flat, takes no rollover, and
 * accrues nothing. Pass the debts through `withLinkedPayments` first so a debt
 * a fixed expense pays down is projected at that payment, also while a student
 * loan is still deferred. Mirrors
 * `calcMortgageBalanceByYear` on the mortgage side, for netting debt out of
 * net-worth projections.
 */
export function calcDebtBalanceByYear(debts: Debt[], years: number, nowMonthKey?: string): number[] {
  const revolving = debts.reduce((s, d) => (d.revolving ? s + Math.max(0, finite(d.balance)) : s), 0);
  const series = simulatePayoff(debts, 0, 'avalanche', nowMonthKey, years * 12, false).balanceSeries;
  const out: number[] = [];
  for (let y = 0; y <= years; y++) {
    const amortizing = series[Math.min(y * 12, series.length - 1)]?.total ?? 0;
    out.push(Math.round(amortizing + revolving));
  }
  return out;
}

// ── Non-mortgage debt payoff: plan vs actual (HISTORY_PLAN §6.4) ─────────────
// Mirrors the mortgage `paydownVsPlan`, against `planPayoff` instead of an
// amortization schedule. Plan = the minimums-only rollover from the earliest
// recorded debts, plus the voluntary payments into loans still interest-free
// (a linked expense, which the automation posts during deferment); actual =
// the recorded total each month. All from snapshots.

export interface DebtPaydownPoint {
  monthKey: string;
  /** Recorded non-revolving debt total that month. */
  actual: number;
  /** Where the minimums-only payoff plan says the total should be. */
  plan: number;
}

export interface DebtPaydownVsPlan {
  points: DebtPaydownPoint[];
  anchorMonth: string | null;
  /** plan − actual at the latest recorded month. >0 = ahead (less debt than plan). */
  aheadBy: number;
  /** Anchor total − latest actual: how much debt was actually cleared to date. */
  principalPaid: number;
}

/** That month's non-revolving debt total (revolving cards never amortize, so they
 *  are excluded — matching `planPayoff`). Finite-guarded. */
function activeDebtTotal(debts: Debt[] | undefined): number {
  return (debts ?? []).reduce((s, d) => (d.revolving ? s : s + Math.max(0, finite(d.balance))), 0);
}

export function debtPaydownVsPlan(
  snapshots: Record<string, BalanceSnapshot>,
  strategy: PayoffStrategy = 'avalanche',
): DebtPaydownVsPlan {
  const empty: DebtPaydownVsPlan = { points: [], anchorMonth: null, aheadBy: 0, principalPaid: 0 };
  // Only months with recorded debts: one without them is not a month with no
  // debt, and an estimate worked out from the plan cannot be measured against it.
  const months = Object.keys(snapshots).filter(m => snapshots[m].debts && !snapshots[m].debtsEstimated).sort();
  const anchorMonth = months.find(m => activeDebtTotal(snapshots[m].debts) > EPS) ?? null;
  if (!anchorMonth) return empty;

  const anchorIdx = monthIndex(anchorMonth);
  // Deferment is measured from the plan's anchor month, not "now".
  // The loan type as last recorded: the months before it was entered are the same loan.
  const latestDebts = snapshots[months[months.length - 1]].debts ?? [];
  const anchorDebts = (snapshots[anchorMonth].debts ?? []).map(d => {
    const loanType = latestDebts.find(x => x.id === d.id)?.loanType;
    return loanType && loanType !== d.loanType ? { ...d, loanType } : d;
  });
  // A loan still deferred is paid what its linked expenses put in, month by
  // month as the snapshots recorded them: the move into a month comes from the
  // expenses in force at the latest snapshot before it (an expense linked in a
  // month first posts the next one; a paused one moves nothing). Every other
  // debt stays at its recorded minimum, so paying more shows as ahead.
  const recorded = months.map(monthIndex);
  const paidByStep = new Map<number, Map<string, number>>();
  const paidAt = (debtId: string, step: number) => {
    let paid = paidByStep.get(step);
    if (!paid) {
      let at = -1;
      for (let j = 0; j < recorded.length && recorded[j] <= anchorIdx + step; j++) at = j;
      const expenses = at >= 0 ? snapshots[months[at]].fixedExpenses ?? [] : [];
      paid = new Map(withLinkedPayments(anchorDebts, expenses).map(d => [d.id, d.paidWhileDeferred ?? 0]));
      paidByStep.set(step, paid);
    }
    return paid.get(debtId) ?? 0;
  };
  const series = simulatePayoff(anchorDebts, 0, strategy, anchorMonth, MAX_MONTHS, true, paidAt).balanceSeries;
  const planAt = (k: number) => series[Math.min(Math.max(0, k), series.length - 1)]?.total ?? 0;

  const points: DebtPaydownPoint[] = months
    .filter(m => monthIndex(m) >= anchorIdx)
    .map(m => ({
      monthKey: m,
      actual: activeDebtTotal(snapshots[m].debts),
      plan: Math.round(planAt(monthIndex(m) - anchorIdx)),
    }));

  const latest = points[points.length - 1];
  return {
    points,
    anchorMonth,
    aheadBy: latest.plan - latest.actual,
    principalPaid: activeDebtTotal(snapshots[anchorMonth].debts) - latest.actual,
  };
}

/** Words for formatMonths, from `t.debt.duration` in the translations table. */
export interface DurationWords {
  never: string;
  paidOff: string;
  year: string;
  years: string;
  month: string;
}

/** Human-friendly "X år Y mnd" / "X yr Y mo" for a month count. */
export function formatMonths(months: number, words: DurationWords): string {
  if (!isFinite(months)) return words.never;
  if (months <= 0) return words.paidOff;
  const y = Math.floor(months / 12);
  const m = months % 12;
  const yr = y === 1 ? words.year : words.years;
  const mo = words.month;
  if (y === 0) return `${m} ${mo}`;
  if (m === 0) return `${y} ${yr}`;
  return `${y} ${yr} ${m} ${mo}`;
}

export const DEBT_TYPES: DebtType[] = ['student', 'consumer', 'credit_card', 'other'];

/**
 * Sum the outstanding balance of debts of one type. Used to show net worth
 * "excluding student loan" alongside the true figure: studielån is soft debt
 * (low-interest, human-capital) whose real bite is on borrowing capacity, not
 * wealth — so it's worth seeing equity both with and without it.
 */
export function sumDebtByType(debts: Debt[], type: DebtType): number {
  return debts.reduce((s, d) => (d.type === type ? s + Math.max(0, finite(d.balance)) : s), 0);
}

/**
 * Total debt as it counts toward Norway's lending rule (gjeldsgrad / 5× income
 * cap). A revolving credit line with a granted `creditLimit` counts at its full
 * frame (innvilget kredittramme), not the drawn balance — so a card with a 100k
 * limit and 20k drawn counts 100k. Every other line, and any card without a
 * recorded limit, counts at its outstanding balance. This is distinct from the
 * net-worth `totalDebt` (which always uses the drawn balance).
 */
export function lendingDebtTotal(debts: Debt[]): number {
  return debts.reduce((s, d) => {
    const bal = Math.max(0, finite(d.balance));
    const frame = Math.max(0, finite(d.creditLimit));
    return s + Math.max(bal, frame);
  }, 0);
}

export interface CreditFrameBreakdown {
  /** Lines counted at their outstanding balance (no granted frame, or frame ≤ balance). */
  nonFrameDebt: number;
  /** Revolving lines counted at their full granted `creditLimit` (frame > balance). */
  creditFrameTotal: number;
}

/**
 * Split debts into the part the lending rule counts at balance vs the revolving
 * lines it counts at their full granted `creditLimit`. `nonFrameDebt +
 * creditFrameTotal === lendingDebtTotal` by construction. Lets the second-home
 * borrowing-capacity check show existing debt and granted credit frames as two
 * separate rows without double-counting a card's drawn balance.
 */
export function creditFrameBreakdown(debts: Debt[]): CreditFrameBreakdown {
  let nonFrameDebt = 0;
  let creditFrameTotal = 0;
  for (const d of debts) {
    const bal = Math.max(0, finite(d.balance));
    const frame = Math.max(0, finite(d.creditLimit));
    if (frame > bal) creditFrameTotal += frame;
    else nonFrameDebt += bal;
  }
  return { nonFrameDebt, creditFrameTotal };
}
