// Fixed-expense automations — the pure monthly runner.
//
// A fixed expense can carry a destination: each month its `amount` grows a
// savings account, or pays down a mortgage/debt by the principal portion
// (amortization-aware). This module decides, given the destinations + current
// balances + the current month, what to post — no I/O, no React, so every case
// (catch-up, floor-at-0, amortization, deleted target) is unit-testable.
// FinanceContext maps fixed expenses to `AutomationRule`s and binds the results
// to its setters.
//
// Because every context setter takes an ABSOLUTE value (not a delta) and both
// floor-at-0 and amortization need the live balance + rate, the runner takes a
// balance/rate snapshot and returns resolved absolute new balances.
import { addMonthsKey, monthsBetween } from './date';
import type { CurrentMortgage } from './existingMortgage';
import type { CoOwner, Debt, DebtType, FixedExpense } from '../context/FinanceContext';
import type { OtpPostedRecord } from './pensionAccrual';
import { ownershipShares } from './ownership';
import { rateAt as pastRateAt, type PastRate } from './rateHistory';
import { calcLoanPayment, type LoanType } from './calculations';
import { serialPayment, serialPrincipal } from './debt';
import { isPlanPaydown, type PaydownDebts, type SavingsAllocation } from './savingsAllocation';

/**
 * Targets that are one plain scalar balance grown by the monthly amount. They
 * differ only in which state field they read/write, so the runner treats them
 * uniformly via `AutomationState.scalars`.
 *
 * `pensionOtp`/`pensionIps` are the only kinds NOT reachable from a fixed
 * expense: OTP is paid by the employer and IPS is configured as a yearly figure
 * on the Pension page, so neither passes through the budget. FinanceContext
 * synthesizes their rules from pension state instead (see lib/pensionAccrual.ts)
 * and feeds them to this same runner, so they inherit the catch-up prompt, the
 * double-apply guard and the stacking behaviour for free.
 */
export type ScalarTargetKind = 'bufferAccount' | 'portfolio' | 'bsu' | 'pensionOtp' | 'pensionIps';

export const SCALAR_TARGETS: readonly ScalarTargetKind[] =
  ['bufferAccount', 'portfolio', 'bsu', 'pensionOtp', 'pensionIps'] as const;

export type AutomationTargetKind = ScalarTargetKind | 'savingsAccount' | 'mortgage' | 'debt';
export type HousingMode = 'first_buyer' | 'homeowner' | 'transitioning';

const isScalarTarget = (k: AutomationTargetKind): k is ScalarTargetKind =>
  (SCALAR_TARGETS as readonly string[]).includes(k);

// A destination-bearing fixed expense (or a synthesized pension contribution)
// projected to the shape the runner needs.
export interface AutomationRule {
  id: string;                 // the fixed expense's id, or 'pension:otp' / 'pension:ips'
  name: string;
  amount: number;             // positive monthly kr (the expense amount)
  /** 'yyyy-MM' → kr for months that move a different amount (a saving whose
   *  month was adjusted). Balance-growing targets only; paydown ignores it. */
  amountByMonth?: Record<string, number>;
  targetKind: AutomationTargetKind;
  savingsAccountId?: string;  // set iff targetKind === 'savingsAccount'
  debtId?: string;            // set iff targetKind === 'debt'
  /** Mortgage fixed expenses only: 'myShare' = `amount` is the user's share of a
   *  joint instalment, so the loan is paid down by amount ÷ debt share.
   *  Absent = 'whole'. */
  mortgagePaymentScope?: 'whole' | 'myShare';
  /** The payment of a serial loan, worked out each month: principal, that month's
   *  interest and the mortgage's fee, instead of `amount`. No effect on an annuity. */
  followsLoan?: boolean;
  startMonth: string;         // 'yyyy-MM', first eligible month (fallback when never posted)
  lastPostedMonth?: string;   // 'yyyy-MM' last applied; absent = never. Double-apply guard.
  /** Loan rules only: 'yyyy-MM' → kr for months up to `lastPostedMonth` whose
   *  interest this rule did not cover: 0 for a month a declined catch-up
   *  skipped, or what it paid toward a month's interest it couldn't cover.
   *  Absent = it covered every month its stamp covers. */
  uncoveredMonths?: Record<string, number>;
  /** A rule that never posts: a paused paydown expense, or what the expenses
   *  that left a loan had paid (`departedPaydowns`). Its stamp still says which
   *  months' interest it charged, so no other rule charges them again. */
  paused?: boolean;
  /** Plan paydowns only: 'yyyy-MM' → kr it moved off the loan in each month up
   *  to `lastPostedMonth` that it posted free of interest, kept while another
   *  rule on the loan is behind. Such a month's interest is still to be charged
   *  by a regular rule that pays it later, on the balance before these moves. */
  moved?: Record<string, number>;
  /** 'yyyy-MM' → kr it moved off the loan in each month up to
   *  `lastPostedMonth` whose interest was paid (by it, another payment or the
   *  co-owners), kept while another rule on the loan is behind. A rule behind
   *  that pays an earlier month charges that month's interest on the balance
   *  before these moves. */
  movedCharged?: Record<string, number>;
  /** A plan paydown (`isPlanPaydown`): extra principal on top of the loan's own
   *  instalment. In a month no regular instalment rule on the loan pays, that
   *  instalment is paid outside the app and covers the interest, so the runner
   *  charges none and the whole payment goes to principal. A debt needs a
   *  `minPayment` above 0 for that; without one the payment carries the interest.
   *  A regular rule still behind (its catch-up not answered yet) does not count
   *  as paying: when it pays later, its catch-up charges that interest. */
  extraPrincipal?: boolean;
  /** Pension OTP only: the bonus share, per contribution year, that this rule's
   *  current month carries on top of the fixed amount, so the stamp can record
   *  it in `Pension.otpBonusPostedByYear`. */
  otpBonusByYear?: Record<string, number>;
  /** Pension OTP only: the change to the per-row OTP record (`Pension.otpBonusPosted`)
   *  this posting makes, applied by the stamp (`applyOtpRecordChange`). */
  otpBonusRecord?: { set: OtpPostedRecord; drop: string[]; base?: OtpPostedRecord };
}

/** Live balances/rates the runner needs to resolve absolute new values. */
export interface AutomationState {
  savings: Record<string, number>;                       // by savingsAccountId
  /** The single-scalar balances, keyed by the target kind that writes them. */
  scalars: Record<ScalarTargetKind, number>;
  mortgage: number;                                      // the whole loan (automationMortgage)
  mortgageRate: number;                                  // annual %, the current loan's (automationMortgage)
  /** The mortgage's earlier rates: a month before a change is charged at its own. */
  mortgageRateHistory?: PastRate[];
  /** Set for a serial mortgage: the payments left after its balance, and the fee per payment. */
  mortgageSerial?: { monthsLeft: number; fee: number };
  /** The home's co-owners (`assets.coOwners`). The user's share of the joint
   *  mortgage is read per month from it, so a co-owner's since/until counts in
   *  every month a catch-up or projection applies; absent = the whole loan. */
  coOwners?: CoOwner[];
  /** By debtId; rate is annual %. `revolving` marks a card cleared every month.
   *  `minPayment` is the lender's instalment: above 0, a plan paydown can count
   *  on it to cover the interest (`extraPrincipal`). `interestFreeUntil` (YYYY-MM)
   *  is the first month of interest after an interest-free period (a deferred
   *  student loan or any other debt): months before it accrue none, so a
   *  payment then all goes to principal. */
  debts: Record<string, { balance: number; rate: number; revolving?: boolean; minPayment?: number; interestFreeUntil?: string; rateHistory?: PastRate[]; loanType?: LoanType; type?: DebtType }>;
  housingMode: HousingMode;
  /** The BSU is used (`assets.bsuUsed`): the account is closed, so a BSU rule posts nothing. */
  bsuUsed?: boolean;
}

/** The user's share (0..1) of the joint mortgage in `month`. */
const debtShareAt = (state: Pick<AutomationState, 'coOwners'>, month: string): number =>
  ownershipShares(state, month).debt;

/** The runner's mortgage balance and rate, from the shared resolver: the whole
 *  loan, at the current loan's rate in both owner modes (the planned purchase
 *  loan is never paid). */
export function automationMortgage(m: CurrentMortgage): Pick<AutomationState, 'mortgage' | 'mortgageRate' | 'mortgageRateHistory' | 'mortgageSerial'> {
  return {
    mortgage: m.fullBalance, mortgageRate: m.ratePct,
    ...(m.rateHistory ? { mortgageRateHistory: m.rateHistory } : {}),
    ...(m.loanType === 'serial' ? { mortgageSerial: { monthsLeft: m.paymentTermMonths, fee: m.serialFee ?? 0 } } : {}),
  };
}

/** What an expense that follows its loan (`followsLoan`) pays next, whole kroner: a serial
 *  loan's next payment with the mortgage's fee, at the user's `share` for a 'myShare'
 *  expense. Undefined when the loan is not a serial one, so there is nothing to follow. */
export function followedAmount(
  e: Pick<FixedExpense, 'destinationKind' | 'debtId' | 'mortgagePaymentScope'>, m: CurrentMortgage, debts: readonly Debt[], share: number,
): number | undefined {
  if (e.destinationKind === 'mortgage') {
    if (m.loanType !== 'serial') return undefined;
    const whole = calcLoanPayment(m.fullBalance, m.ratePct, m.paymentTermMonths / 12, 'serial') + (m.fullBalance > 0 ? m.serialFee ?? 0 : 0);
    return Math.round(e.mortgagePaymentScope === 'myShare' ? whole * share : whole);
  }
  const debt = e.destinationKind === 'debt' ? debts.find(d => d.id === e.debtId) : undefined;
  return debt && serialPrincipal(debt) !== undefined ? Math.round(debt.minPayment) : undefined;
}

/**
 * The fixed expenses after the type of a loan changed, or a move replaced the
 * mortgage: one that followed the loan (`followsLoan`) stops when the loan is no
 * longer serial, at the loan's new monthly payment (with the mortgage's fee, and
 * the user's `share` of it for a 'myShare' expense). After a move to another serial
 * loan (`replaced`) it follows that one, at its next payment. Returns its input
 * when nothing follows.
 */
export function followersAfterLoanChange(
  expenses: FixedExpense[], m: CurrentMortgage, debts: readonly Debt[], { share, fee, replaced }: { share: number; fee: number; replaced?: boolean },
  /** The debt that changed; absent = the mortgage. */
  debtId?: string,
): FixedExpense[] {
  let changed = false;
  const next = expenses.map(e => {
    if (!e.followsLoan || (debtId === undefined ? e.destinationKind !== 'mortgage' : e.debtId !== debtId)) return e;
    const debt = e.destinationKind === 'debt' ? debts.find(d => d.id === e.debtId) : undefined;
    if ((e.destinationKind === 'mortgage' ? m.loanType : debt?.loanType) === 'serial') {
      const amount = replaced && e.destinationKind === 'mortgage' ? followedAmount(e, m, debts, share) : undefined;
      if (amount === undefined || amount === e.amount) return e;
      changed = true;
      return { ...e, amount };
    }
    changed = true;
    const whole = e.destinationKind === 'mortgage'
      ? (m.fullBalance > 0 ? calcLoanPayment(m.fullBalance, m.ratePct, m.paymentTermMonths / 12) + (Number.isFinite(fee) ? Math.max(0, fee) : 0) : 0) * (e.mortgagePaymentScope === 'myShare' ? share : 1)
      : debt?.minPayment ?? 0;
    const { followsLoan: _follows, ...rest } = e;
    // Nothing to pay on it (paid off, or no term): the amount stays for the user to change.
    return whole > 0 ? { ...rest, amount: Math.round(whole) } : rest;
  });
  return changed ? next : expenses;
}

export interface ResolvedPosting {
  rule: AutomationRule;
  monthsDue: number;             // months actually applied (>= 1; capped when capMonths given)
  targetKind: AutomationTargetKind;
  savingsAccountId?: string;
  debtId?: string;
  newBalance: number;            // absolute value to write (already floored & rounded)
  newLastPostedMonth: string;    // === currentMonth
  /** Set when a loan posting skipped months (capped) or couldn't cover a
   *  month's interest: the rule's new `uncoveredMonths`, so another rule's later
   *  catch-up still charges what is left of that interest. Empty = nothing to keep. */
  uncoveredMonths?: Record<string, number>;
  /** Set when a plan paydown has (or had) months posted free of interest: its
   *  new `moved`. Empty = nothing to keep. */
  moved?: Record<string, number>;
  /** Set when a loan posting has (or had) moves another rule behind needs:
   *  the rule's new `movedCharged`. Empty = nothing to keep. */
  movedCharged?: Record<string, number>;
  /** Paydown with months whose interest no payment in the call covered. Those months
   *  leave the balance unchanged, so the debt never grows; the UI surfaces a warning. */
  infeasible?: boolean;
  /** How many of the applied months that is. */
  monthsShort?: number;
  /** What a rule that follows a serial loan paid in the newest month: the expense's new amount. */
  expenseAmount?: number;
  /** A serial debt's payment after the posting (`Debt.minPayment`): its principal stays. */
  minPayment?: number;
  /** Months that extra payments took off a serial mortgage: its monthly principal
   *  stays and the term is shorter, as in the repayment plan (calcAmortizationSchedule). */
  termShorter?: number;
  /** Nothing moves (a 'myShare' mortgage rule while the user carries none of
   *  the loan); the months are only stamped as posted, never caught up later. */
  noChange?: boolean;
}

/**
 * Balance after `months` payments of `payment` at `annualRatePct`, floored at 0.
 * Mirrors the amortize() loop in debt.ts: interest accrues, then the payment
 * applies. `interestPaid[i]` is how much of month i's interest other payments
 * to the same loan already paid (Infinity = all of it), so only the rest is
 * charged. A month whose remaining interest the payment can't cover leaves the
 * balance unchanged (we never grow a debt from an under-funded expense) and is
 * listed in `shortMonths`; the payment then went toward that interest.
 * `payment` may be one amount per month.
 */
export function applyAmortization(
  balance: number, annualRatePct: number, payment: number | readonly number[], months: number,
  interestPaid: readonly number[] = [],
): { balance: number; infeasible: boolean; shortMonths: number[] } {
  if (!(balance > 0)) return { balance: 0, infeasible: false, shortMonths: [] };
  const r = annualRatePct / 1200;
  const pay = (i: number) => (typeof payment === 'number' ? payment : payment[i] ?? 0);
  let bal = balance;
  const shortMonths: number[] = [];
  for (let i = 0; i < months && bal > 0; i++) {
    const interest = Math.max(0, bal * r - (interestPaid[i] ?? 0));
    if (interest > 0 && pay(i) <= interest) { shortMonths.push(i); continue; }
    bal = Math.max(0, bal + interest - Math.min(pay(i), bal + interest));
  }
  return { balance: bal, infeasible: shortMonths.length > 0, shortMonths };
}

/** The loan a rule pays ('mortgage' or 'debt:<id>'); undefined for a saving. */
export const loanOf = (r: Pick<AutomationRule, 'targetKind' | 'debtId'>): string | undefined =>
  r.targetKind === 'mortgage' ? 'mortgage' : r.targetKind === 'debt' ? `debt:${r.debtId}` : undefined;

/** A rule's amount, a broken one as 0. */
const amountOf = (r: AutomationRule) => (Number.isFinite(r.amount) ? r.amount : 0);

/**
 * The order the catch-up questions are asked in (a sort comparator): loans
 * before savings, and among loans the regular instalments before the plan
 * paydowns, the largest amount first, then by id.
 */
export function compareCatchUps(a: AutomationRule, b: AutomationRule): number {
  const [loanA, loanB] = [loanOf(a) !== undefined, loanOf(b) !== undefined];
  if (!loanA || !loanB) return Number(loanB) - Number(loanA);
  return Number(!!a.extraPrincipal) - Number(!!b.extraPrincipal)
    || amountOf(b) - amountOf(a)
    || (a.id < b.id ? -1 : Number(a.id > b.id));
}

/**
 * Resolve the postings due this month. `capMonths` limits how many months are
 * applied (used for the "decline catch-up → post one month only" path); the
 * stamp still advances to `currentMonth`, so the skipped months don't re-prompt.
 * One number for every rule, or one per rule id (absent = every month due).
 * A rule whose linked target no longer exists is skipped WITHOUT a stamp, so it
 * resumes cleanly if the target reappears. `others` are rules not posted in this
 * call whose stamps still count: a month another rule already paid into the
 * same loan has had its interest charged, unless that rule lists the month in
 * `uncoveredMonths` (a declined catch-up, or a payment below the interest). A
 * `paused` rule, in either list, never posts and counts only through its stamp.
 *
 * Each loan steps month by month across every rule paying it in this call: a
 * month's interest is charged once, then each rule's payment for that month,
 * so the order the rules come in never changes the balance. A month an earlier
 * call already charged was charged on a balance without this call's payments
 * from the months before it, so the interest on those is given back. A month no
 * earlier call charged is charged here on a balance the earlier calls already
 * reduced for that month and the ones after it (a plan paydown posted free of
 * interest, or another rule that paid a later month), so the interest on what
 * they moved (`moved`, `movedCharged`) is added.
 * That keeps the balance the same whichever catch-up prompt is answered first.
 */
export function computeAutomationPostings(
  rules: AutomationRule[],
  state: AutomationState,
  currentMonth: string,
  capMonths?: number | Record<string, number>,
  others: AutomationRule[] = [],
): ResolvedPosting[] {
  // Working copies so two rules pointed at the same savings target stack rather
  // than clobber (each posting's newBalance already includes the earlier ones).
  const savings = { ...state.savings };
  const scalars = { ...state.scalars };
  // A caller may list a posting rule among the others too: its stamp counts once.
  const participants = [...rules, ...others.filter(r => !rules.includes(r))];
  // Every rule on each loan, as stamped before this call.
  const loanRules: Record<string, AutomationRule[]> = {};
  for (const r of participants) {
    const loan = loanOf(r);
    if (loan) (loanRules[loan] ??= []).push(r);
  }
  // How much of a month's interest earlier calls paid: all of it once a rule
  // whose stamp covers the month covered it, else what the rules that fell short
  // put in. A plan paydown that posted the month free of interest (`moved`) paid none.
  const paidBefore = (loan: string, m: string) => {
    let paid = 0;
    for (const r of loanRules[loan] ?? []) {
      if (r.lastPostedMonth === undefined || m > r.lastPostedMonth || r.moved?.[m] !== undefined) continue;
      const part = r.uncoveredMonths?.[m];
      if (part === undefined) return Infinity;
      paid += part;
    }
    return paid;
  };

  const monthsOf = (rule: AutomationRule) => {
    const fromMonth = rule.lastPostedMonth ? addMonthsKey(rule.lastPostedMonth, 1) : rule.startMonth;
    const dueMonths = monthsBetween(fromMonth, currentMonth);
    const due = dueMonths.length;
    const cap = typeof capMonths === 'number' ? capMonths : capMonths?.[rule.id];
    const monthsDue = cap != null ? Math.min(due, cap) : due;
    // The months applied — the most recent ones when capped.
    return { dueMonths, due, monthsDue, appliedMonths: dueMonths.slice(due - monthsDue) };
  };
  const isMyShare = (r: AutomationRule) => r.targetKind === 'mortgage' && r.mortgagePaymentScope === 'myShare';
  // A month a 'myShare' rule skips because the user carried none of the loan:
  // the co-owners paid its interest, so no rule charges it, whether the
  // 'myShare' rule posts in this call, in a later prompt (`others`), was capped
  // or is already stamped past it. Otherwise the order the prompts are answered
  // in would change the balance. A paused 'myShare' rule counts as well: the
  // co-owners carry the loan in such a month whether or not the user's share
  // payment is paused, and a pause after another rule's catch-up could not undo it.
  const coOwnersPaid = (m: string) => !(debtShareAt(state, m) > 0) && participants.some(r => isMyShare(r)
    && ((r.lastPostedMonth !== undefined && m <= r.lastPostedMonth) || monthsOf(r).dueMonths.includes(m)));

  // The largest payment to a loan comes first. Stable, so every other rule
  // keeps its order (two rules on one savings target stack in input order).
  const loanPayment = (r: AutomationRule) => (loanOf(r) ? amountOf(r) : 0);
  const ordered = rules.filter(r => !r.paused).sort((a, b) => loanPayment(b) - loanPayment(a));
  const resolved = new Map<AutomationRule, ResolvedPosting>();
  const post = (rule: AutomationRule, monthsDue: number, newBalance: number, extra: Partial<ResolvedPosting> = {}) =>
    resolved.set(rule, {
      rule,
      monthsDue,
      targetKind: rule.targetKind,
      savingsAccountId: rule.savingsAccountId,
      debtId: rule.debtId,
      newBalance,
      newLastPostedMonth: currentMonth,
      infeasible: false,
      ...extra,
    });

  // Balance-growing targets post one rule at a time; loan rules are gathered per loan.
  const byLoan = new Map<string, AutomationRule[]>();
  for (const rule of ordered) {
    const { due, monthsDue, appliedMonths } = monthsOf(rule);
    if (due <= 0) continue;
    const loan = loanOf(rule);
    if (loan) {
      if (rule.targetKind === 'mortgage' && state.housingMode === 'first_buyer') continue; // no mortgage exists in this mode
      if (rule.targetKind === 'debt' && (!rule.debtId || !(rule.debtId in state.debts))) continue;
      byLoan.set(loan, [...(byLoan.get(loan) ?? []), rule]);
      continue;
    }
    // What the target gains over them, each at its own month's amount.
    const added = appliedMonths.reduce((sum, m) => sum + (rule.amountByMonth?.[m] ?? rule.amount), 0);
    let newBalance: number;
    if (rule.targetKind === 'savingsAccount') {
      if (!rule.savingsAccountId || !(rule.savingsAccountId in savings)) continue;
      newBalance = Math.round(savings[rule.savingsAccountId] + added);
      savings[rule.savingsAccountId] = newBalance;
    } else if (isScalarTarget(rule.targetKind)) {
      if (rule.targetKind === 'bsu' && state.bsuUsed) continue; // a used BSU is closed
      // A single named scalar (emergency fund, portfolio, BSU, OTP, IPS) — grows
      // like a savings account, no id needed.
      newBalance = Math.round(scalars[rule.targetKind] + added);
      scalars[rule.targetKind] = newBalance;
    } else continue;
    post(rule, monthsDue, newBalance);
  }

  // Each loan, month by month across the rules paying it.
  for (const [loan, due] of byLoan) {
    const debt = loan === 'mortgage' ? undefined : state.debts[due[0].debtId!];
    const balance = debt ? debt.balance : state.mortgage;
    // Nothing owed on a balance at or below 0 (or a broken one), as in applyAmortization.
    const start = balance > 0 ? balance : 0;
    // A debt in an interest-free period accrues no interest before its end month.
    const freeUntil = debt?.interestFreeUntil;
    const rateAt = (m: string) => (freeUntil && m < freeUntil ? 0
      : debt ? pastRateAt(debt.rateHistory, debt.rate, m) : pastRateAt(state.mortgageRateHistory, state.mortgageRate, m));
    // A month no regular instalment rule has paid: the instalment outside the
    // app covers its interest, so a plan paydown pays none of it. A regular
    // rule has paid a month its stamp covers without a 0 in `uncoveredMonths`
    // (a 0: it paid nothing then, being linked later or by a declined
    // catch-up). A rule still behind has not paid yet, paused or not: if it
    // pays the month in this call the month is charged, and if its catch-up is
    // declined or it is paused the plan paydowns stay free, so the order the
    // prompts are answered in never changes the balance. A debt with no
    // instalment (`minPayment` 0) has nothing outside the app to cover it.
    const outsideInstalment = !debt || (Number.isFinite(debt.minPayment) && debt.minPayment! > 0);
    const regulars = (loanRules[loan] ?? []).filter(r => !r.extraPrincipal);
    const unpaidByStamps = (m: string) => outsideInstalment && !regulars.some(r =>
      r.lastPostedMonth !== undefined && m <= r.lastPostedMonth && r.uncoveredMonths?.[m] !== 0
      && r.moved?.[m] === undefined);
    // What the rules already stamped moved off the principal from `m` on, as they recorded it.
    const movedFrom = (m: string) => {
      let kr = 0;
      for (const r of loanRules[loan] ?? []) {
        for (const [k, v] of Object.entries({ ...r.moved })) if (k >= m) kr += v;
        for (const [k, v] of Object.entries({ ...r.movedCharged })) if (k >= m) kr += v;
      }
      return Number.isFinite(kr) ? kr : 0;
    };
    // A serial loan's fixed principal: a debt's own, or the mortgage balance over
    // the payments left.
    const debtPrincipal = debt && serialPrincipal(debt as Debt, addMonthsKey(due.map(r => monthsOf(r).dueMonths[0]).sort()[0], -1));
    const fee = debt ? 0 : state.mortgageSerial?.fee ?? 0;
    let serial: number | undefined;
    // What the payments beside the loan's own moved off a serial mortgage. In a month
    // no rule that follows the loan pays, only a plan paydown is known to be extra.
    let extraMoved = 0;
    const ownPaid = (m: string) => (loanRules[loan] ?? []).some(r => r.followsLoan
      && (plans.some(p => p.rule === r && p.paying.has(m)) || (!!r.lastPostedMonth && m <= r.lastPostedMonth && r.uncoveredMonths?.[m] !== 0)));
    let interest = 0; // this month's, before anyone pays
    const plans = due.map(rule => {
      // A 'myShare' amount is the user's part of the joint instalment: the loan
      // receives the whole instalment, at the share in force each month. A
      // month the user carries none of the loan moves nothing.
      const myShare = isMyShare(rule);
      const months = monthsOf(rule);
      const paying = new Set(myShare ? months.appliedMonths.filter(m => debtShareAt(state, m) > 0) : months.appliedMonths);
      const pay = (m: string) => (rule.followsLoan && serial !== undefined ? serial + interest
        : myShare ? amountOf(rule) / debtShareAt(state, m) : amountOf(rule));
      // Months whose interest this payment couldn't cover → what it put toward it.
      const short: Record<string, number> = {};
      // Months a plan paydown posted free of interest → what it moved; other months → what it moved.
      const freeMoved: Record<string, number> = {};
      const chargedMoved: Record<string, number> = {};
      return { rule, ...months, paying, pay, short, freeMoved, chargedMoved };
    });
    // Months whose interest some payment in this call covered.
    const covered = new Set<string>();
    let bal = start;
    const payMonths = [...new Set(plans.flatMap(p => [...p.paying]))].sort();
    const followed: Record<string, number> = {};
    const principal = debt ? debtPrincipal : state.mortgageSerial && start / Math.max(1, state.mortgageSerial.monthsLeft);
    for (const m of payMonths) {
      if (!(bal > 0)) break;
      serial = principal;
      interest = bal * rateAt(m) / 1200;
      const unpaid = unpaidByStamps(m);
      // The largest payment first, so a small extra payment is never judged
      // alone against the month's whole interest.
      const payers = plans.filter(p => p.paying.has(m)).sort((a, b) => b.pay(m) - a.pay(m));
      // Only plan paydowns pay the month: the instalment outside the app covered the interest.
      // A 0 kr instalment pays nothing, so it does not make a plan paydown's month a charged one.
      const extraOnly = unpaid && (payers.every(p => p.rule.extraPrincipal)
        || (payers[0].pay(m) > 0 && payers.every(p => p.rule.extraPrincipal || !(p.pay(m) > 0))));
      const free = extraOnly || (loan === 'mortgage' && coOwnersPaid(m));
      // A month whose interest is charged here: charge it on the balance before
      // the moves plan paydowns posted free of interest from it on (a negative
      // amount already paid adds that interest).
      let paid = free ? Infinity : paidBefore(loan, m);
      if (paid !== Infinity) paid -= movedFrom(m) * rateAt(m) / 1200;
      // Charged by an earlier call, on a balance this call's payments had not
      // yet reduced: give back the interest on what they moved.
      // The give-back moves the balance too: it is recorded with the month's
      // first payment, so a later catch-up rebuilding an earlier month's balance counts it.
      let givenBack = 0;
      if (!free && paid === Infinity) {
        const before = bal;
        bal = Math.max(0, bal - (start - bal) * rateAt(m) / 1200);
        givenBack = before - bal;
      }
      if (serial !== undefined) {
        serial = Math.min(serial, bal);
        interest = bal * rateAt(m) / 1200;
        followed[m] = serial + interest + fee;
        // The loan's own payment before any other: it carries the interest.
        payers.sort((a, b) => Number(!!b.rule.followsLoan) - Number(!!a.rule.followsLoan));
      }
      for (const p of payers) {
        // A rule that follows the loan moves the principal, whatever interest others have paid.
        const amount = p.rule.followsLoan && serial !== undefined ? serial + Math.max(0, bal * rateAt(m) / 1200 - paid) : p.pay(m);
        const res = applyAmortization(bal, rateAt(m), amount, 1, [paid]);
        const kr = bal - res.balance + givenBack;
        if (p.rule.extraPrincipal || (!p.rule.followsLoan && ownPaid(m))) extraMoved += kr;
        givenBack = 0;
        if (Number.isFinite(kr) && kr > 0) (extraOnly ? p.freeMoved : p.chargedMoved)[m] = kr;
        // A 0 kr payment covers nothing, also in a month another payment covers.
        if (res.infeasible || !(amount > 0)) p.short[m] = amount;
        if (res.infeasible) paid += amount;
        else { bal = res.balance; paid = Infinity; covered.add(m); }
      }
    }
    const newBalance = Math.round(bal);
    const termShorter = !debt && principal && newBalance > 0 && Number.isFinite(extraMoved) ? extraMoved / principal : 0;

    for (const { rule, dueMonths, due: dueCount, monthsDue, paying, short, freeMoved, chargedMoved } of plans) {
      // A capped loan catch-up skips its earliest months, and a short payment
      // leaves part of a month's interest. Remember the ones another rule on the
      // loan may still pay, so that payment charges what is left. Months every
      // other active rule's stamp has passed are dropped, from `moved` too.
      const otherNeeds = (m: string) => (loanRules[loan] ?? []).some(r =>
        r.id !== rule.id && !r.paused && r.lastPostedMonth !== undefined && r.lastPostedMonth < m);
      const keep = (old: Record<string, number> | undefined, added: Record<string, number>) =>
        (old || Object.keys(added).length
          ? Object.fromEntries(Object.entries({ ...old, ...added }).filter(([m]) => otherNeeds(m)))
          : undefined);
      const moved = keep(rule.moved, freeMoved);
      const movedCharged = keep(rule.movedCharged, chargedMoved);
      // Short alone, but not when another payment in the same call covered the rest of the month's interest.
      const monthsShort = Object.keys(short).filter(m => !covered.has(m)).length;
      let uncoveredMonths: Record<string, number> | undefined;
      if (monthsDue < dueCount || Object.keys(short).length > 0) {
        // A 'myShare' rule's months at a 0 % share are not uncovered: the co-owners paid them.
        const skipped = Object.fromEntries(dueMonths.slice(0, dueCount - monthsDue)
          .filter(m => !isMyShare(rule) || debtShareAt(state, m) > 0).map(m => [m, 0]));
        uncoveredMonths = Object.fromEntries(Object.entries({ ...rule.uncoveredMonths, ...skipped, ...short })
          .filter(([m]) => otherNeeds(m)));
      }
      // A payment that reaches the loan in none of its months still stamps
      // them, or they would pile up into one catch-up later. Every posting on
      // the loan carries its final balance, so whichever one a caller keeps is right.
      post(rule, monthsDue, newBalance, {
        ...(uncoveredMonths ? { uncoveredMonths } : {}),
        ...(moved ? { moved } : {}),
        ...(movedCharged ? { movedCharged } : {}),
        ...(termShorter > 0 ? { termShorter } : {}),
        infeasible: monthsShort > 0,
        ...(monthsShort > 0 ? { monthsShort } : {}),
        ...(paying.size === 0 ? { noChange: true } : {}),
        // A loan paid off before the newest month asks nothing in it.
        ...(rule.followsLoan && (debt ? debtPrincipal !== undefined : state.mortgageSerial) && paying.has(currentMonth)
          ? { expenseAmount: Math.round((followed[currentMonth] ?? 0) * (isMyShare(rule) ? debtShareAt(state, currentMonth) : 1)) } : {}),
        ...(debtPrincipal !== undefined ? { minPayment: serialPayment({ ...(debt as Debt), balance: newBalance }, debtPrincipal, currentMonth) } : {}),
      });
    }
  }
  return ordered.filter(r => resolved.has(r)).map(r => resolved.get(r)!);
}

/** The fixed-expense fields `monthlyPaydownPrincipal` reads. */
export interface PaydownExpense {
  amount: number;
  destinationKind?: 'mortgage' | 'debt';
  debtId?: string;
  mortgagePaymentScope?: 'whole' | 'myShare';
  automationPaused?: boolean;
  followsLoan?: boolean;
  /** The allocation row that created it: a plan paydown (`isPlanPaydown`). */
  allocationId?: string;
}

type StampedExpense = Pick<FixedExpense,
  'id' | 'destinationKind' | 'debtId' | 'automationPaused' | 'lastPostedMonth' | 'uncoveredMonths' | 'moved' | 'movedCharged'>;

/** The loan a paydown expense pays ('mortgage' or 'debt:<id>'), as the runner keys it. */
const expenseLoan = (e: Pick<FixedExpense, 'destinationKind' | 'debtId'>) =>
  e.destinationKind === 'mortgage' ? 'mortgage' : e.destinationKind === 'debt' ? `debt:${e.debtId}` : undefined;

/**
 * The `uncoveredMonths` for a paydown expense whose stamp moves to `month`
 * without paying anything: it was just created, resumed from a pause, or
 * pointed at another loan. The new stamp covers every month up to `month`, so
 * each of those it never paid is recorded as 0, and another expense's catch-up
 * on the same loan still charges that month's interest. `prev` is the expense
 * before the change (absent when new); its record carries over only while it
 * stays on the same loan. As in the runner, only months another active expense
 * on the loan has not passed yet are kept. Undefined = nothing to record.
 */
export function unpaidStampMonths(
  prev: StampedExpense | undefined,
  next: Pick<FixedExpense, 'destinationKind' | 'debtId'>,
  month: string,
  expenses: readonly StampedExpense[],
): Record<string, number> | undefined {
  const loan = expenseLoan(next);
  if (!loan) return undefined;
  const sameLoan = prev !== undefined && expenseLoan(prev) === loan;
  // Up to the old stamp on the same loan, the old record still says what was paid.
  const paidThrough = sameLoan ? prev.lastPostedMonth : undefined;
  const stamps = expenses
    .filter(e => e.id !== prev?.id && !e.automationPaused && expenseLoan(e) === loan && e.lastPostedMonth !== undefined)
    .map(e => e.lastPostedMonth!);
  if (!stamps.length) return undefined;
  const earliest = stamps.reduce((a, b) => (b < a ? b : a));
  const from = paidThrough !== undefined && paidThrough > earliest ? paidThrough : earliest;
  const unpaid = Object.fromEntries(monthsBetween(addMonthsKey(from, 1), month).map(m => [m, 0]));
  const kept = Object.entries({ ...(sameLoan ? prev.uncoveredMonths : undefined), ...unpaid })
    .filter(([m]) => stamps.some(s => s < m));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/**
 * The stamp a paydown expense carries after the edit dialog saves it. A new
 * destination, or a resume from a pause, restamps it to `month` without paying
 * anything (so the first move is next month and paused months are never
 * back-posted), recording the months it newly covers as unpaid
 * (`unpaidStampMonths`). An unchanged destination keeps the stamp and its
 * record; no destination clears both. What it moved (`moved`,
 * `movedCharged`) stays while it stays on the same loan.
 */
export function paydownStampOnSave(
  prev: StampedExpense | undefined,
  next: Pick<FixedExpense, 'destinationKind' | 'debtId' | 'automationPaused'>,
  month: string,
  expenses: readonly StampedExpense[],
): Pick<FixedExpense, 'lastPostedMonth' | 'uncoveredMonths' | 'moved' | 'movedCharged'> {
  if (!next.destinationKind) {
    return { lastPostedMonth: undefined, uncoveredMonths: undefined, moved: undefined, movedCharged: undefined };
  }
  const sameDest = prev?.destinationKind === next.destinationKind && prev?.debtId === next.debtId;
  const resumed = !!prev?.automationPaused && !next.automationPaused;
  const moves = { moved: sameDest ? prev?.moved : undefined, movedCharged: sameDest ? prev?.movedCharged : undefined };
  if (sameDest && !resumed) return { lastPostedMonth: prev?.lastPostedMonth, uncoveredMonths: prev?.uncoveredMonths, ...moves };
  return { lastPostedMonth: month, uncoveredMonths: unpaidStampMonths(prev, next, month, expenses), ...moves };
}

/** What paydown expenses that left a loan had paid on it: their merged stamp. */
export interface PaydownStamp {
  lastPostedMonth: string;
  /** As on a fixed expense: months up to the stamp whose interest was not covered. */
  uncoveredMonths?: Record<string, number>;
  /** Only plan paydowns left (`isPlanPaydown`): the stamp counts as extra
   *  principal (`AutomationRule.extraPrincipal`), not as a regular instalment
   *  that paid its months' interest. Absent = a regular instalment. */
  extraPrincipal?: boolean;
  /** What the expenses that left moved free of interest per month (their
   *  `moved`), for the months an expense still behind may catch up. */
  moved?: Record<string, number>;
  /** What they moved in months whose interest was paid (their `movedCharged`), likewise. */
  movedCharged?: Record<string, number>;
}

/**
 * Two stamps on one loan as one: a month counts as charged when either
 * charged it; otherwise what each put toward its interest adds up. A month a
 * stamp moved free of interest (`moved`) it did not charge. What each moved
 * free of interest adds up, in the months the other did not charge. The merged
 * stamp is a plan paydown's only when both are.
 */
export function mergePaydownStamps(a: PaydownStamp | undefined, b: PaydownStamp): PaydownStamp {
  if (!a) return b;
  const [later, earlier] = a.lastPostedMonth >= b.lastPostedMonth ? [a, b] : [b, a];
  const uncovered = Object.entries(later.uncoveredMonths ?? {}).flatMap(([m, kr]): [string, number][] => {
    if (m > earlier.lastPostedMonth) return [[m, kr]];
    const part = earlier.uncoveredMonths?.[m] ?? (earlier.moved?.[m] !== undefined ? 0 : undefined);
    return part === undefined ? [] : [[m, kr + part]];
  });
  // A month the later stamp moved free of interest: the earlier one's record stands.
  for (const [m, kr] of Object.entries(earlier.uncoveredMonths ?? {})) {
    if (later.moved?.[m] !== undefined && later.uncoveredMonths?.[m] === undefined) uncovered.push([m, kr]);
  }
  const charged = (s: PaydownStamp, m: string) =>
    m <= s.lastPostedMonth && s.uncoveredMonths?.[m] === undefined && s.moved?.[m] === undefined;
  const moved: Record<string, number> = {};
  for (const [s, other] of [[a, b], [b, a]] as const) {
    for (const [m, kr] of Object.entries(s.moved ?? {})) if (!charged(other, m)) moved[m] = (moved[m] ?? 0) + kr;
  }
  // Moves of months whose interest was paid add up as they are.
  const movedCharged: Record<string, number> = { ...a.movedCharged };
  for (const [m, kr] of Object.entries(b.movedCharged ?? {})) movedCharged[m] = (movedCharged[m] ?? 0) + kr;
  return {
    lastPostedMonth: later.lastPostedMonth,
    ...(uncovered.length ? { uncoveredMonths: Object.fromEntries(uncovered) } : {}),
    ...(a.extraPrincipal && b.extraPrincipal ? { extraPrincipal: true } : {}),
    ...(Object.keys(moved).length ? { moved } : {}),
    ...(Object.keys(movedCharged).length ? { movedCharged } : {}),
  };
}

/** What `isPlanPaydown` reads besides the expense: the plan's rows, the debts, the housing mode. */
export interface PlanPaydownContext {
  allocations?: readonly SavingsAllocation[];
  debts?: PaydownDebts;
  housingMode?: HousingMode;
}

/**
 * `record` (by loan, as the runner keys it) with the stamps of the paydown
 * expenses that left a loan between `prev` and `next`: deleted, pointed at
 * another loan, or with the destination cleared. The months such an expense
 * paid had their interest charged, and without its stamp another expense's
 * catch-up would charge them again. A stamp is kept only while another active
 * expense on the loan is stamped before it, so that catch-up is still to come.
 * Returns `record` itself when nothing that matters left a loan.
 */
export function recordDepartedPaydowns(
  record: Record<string, PaydownStamp> | undefined,
  prev: readonly (StampedExpense & Partial<Pick<FixedExpense, 'amount' | 'allocationId'>>)[],
  next: readonly StampedExpense[],
  plan: PlanPaydownContext = {},
): Record<string, PaydownStamp> | undefined {
  const byId = new Map((plan.allocations ?? []).map(a => [a.id, a]));
  let out = record;
  for (const e of prev) {
    const loan = expenseLoan(e);
    const stamp = e.lastPostedMonth;
    if (!loan || stamp === undefined) continue;
    const now = next.find(n => n.id === e.id);
    if (now && expenseLoan(now) === loan) continue;
    const behindStamps = next.filter(n => n.id !== e.id && !n.automationPaused && expenseLoan(n) === loan
      && n.lastPostedMonth !== undefined && n.lastPostedMonth < stamp).map(n => n.lastPostedMonth!);
    if (!behindStamps.length) continue;
    const left: PaydownStamp = { lastPostedMonth: stamp, ...(e.uncoveredMonths ? { uncoveredMonths: e.uncoveredMonths } : {}) };
    if (isPlanPaydown({ ...e, amount: e.amount ?? 0 }, byId, plan.debts, plan.housingMode)) left.extraPrincipal = true;
    // What it moved free of interest in the months an expense behind may still
    // catch up, whether or not it still counts as a plan paydown (its row may be gone).
    const earliest = behindStamps.reduce((x, y) => (y < x ? y : x));
    const moved = Object.entries(e.moved ?? {}).filter(([m]) => m > earliest);
    if (moved.length) left.moved = Object.fromEntries(moved);
    const movedCharged = Object.entries(e.movedCharged ?? {}).filter(([m]) => m > earliest);
    if (movedCharged.length) left.movedCharged = Object.fromEntries(movedCharged);
    out = { ...out, [loan]: mergePaydownStamps(out?.[loan], left) };
  }
  return out;
}

/**
 * `record` without the stamps that no longer matter: no active expense on the
 * loan is stamped before one any more (every catch-up that could charge its
 * months again has run), or its debt is gone. Returns `record` itself when
 * nothing is dropped, and undefined once nothing is left.
 */
export function pruneDepartedPaydowns(
  record: Record<string, PaydownStamp> | undefined,
  expenses: readonly StampedExpense[],
  debtIds: readonly string[],
): Record<string, PaydownStamp> | undefined {
  if (!record) return record;
  const kept = Object.entries(record).filter(([loan, stamp]) =>
    (!loan.startsWith('debt:') || debtIds.includes(loan.slice('debt:'.length)))
    && expenses.some(e => !e.automationPaused && expenseLoan(e) === loan
      && e.lastPostedMonth !== undefined && e.lastPostedMonth < stamp.lastPostedMonth));
  if (kept.length === Object.keys(record).length) return record;
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** The departed stamps as runner rules that never post but whose stamps count. */
export function departedPaydownRules(record: Record<string, PaydownStamp> | undefined): AutomationRule[] {
  return Object.entries(record ?? {}).map(([loan, stamp]) => ({
    id: `departed:${loan}`,
    name: '',
    amount: 0,
    targetKind: loan === 'mortgage' ? 'mortgage' as const : 'debt' as const,
    ...(loan === 'mortgage' ? {} : { debtId: loan.slice('debt:'.length) }),
    startMonth: stamp.lastPostedMonth,
    lastPostedMonth: stamp.lastPostedMonth,
    ...(stamp.uncoveredMonths ? { uncoveredMonths: stamp.uncoveredMonths } : {}),
    ...(stamp.extraPrincipal ? { extraPrincipal: true } : {}),
    ...(stamp.moved ? { moved: stamp.moved } : {}),
    ...(stamp.movedCharged ? { movedCharged: stamp.movedCharged } : {}),
    paused: true,
  }));
}

/**
 * The principal that one month of the paydown fixed expenses moves off the
 * loans, on the user's share: the part of those payments that builds equity
 * instead of leaving as interest. Runs the same amortisation as the runner
 * (`computeAutomationPostings`) for exactly `month`, from today's balances.
 *
 * The mortgage counts at the user's debt share in `month`, whatever the payment scope: a
 * 'myShare' payment reaches the loan grossed up by the share, and a 'whole'
 * payment also pays down the co-owners' part, which is not the user's to keep.
 * A paused expense moves nothing, and a payment that can't cover the interest
 * builds nothing. A revolving card is cleared every month and refilled by
 * spending, so paying it keeps nothing either. A plan paydown (`allocations`,
 * `isPlanPaydown`) is extra principal as in the runner: alone on a loan with
 * an instalment outside the app, it carries no interest.
 */
export function monthlyPaydownPrincipal(
  expenses: readonly PaydownExpense[],
  state: Pick<AutomationState, 'mortgage' | 'mortgageRate' | 'mortgageSerial' | 'coOwners' | 'debts' | 'housingMode'>,
  month: string,
  allocations?: readonly SavingsAllocation[],
): number {
  const prev = addMonthsKey(month, -1);
  const byId = new Map((allocations ?? []).map(a => [a.id, a]));
  const debts = Object.entries(state.debts).map(([id, d]) => ({ id, revolving: d.revolving }));
  const rules: AutomationRule[] = expenses
    .filter(e => e.destinationKind && !e.automationPaused && Number.isFinite(e.amount) && e.amount > 0)
    .filter(e => !(e.destinationKind === 'debt' && e.debtId && state.debts[e.debtId]?.revolving))
    .map((e, i) => ({
      ...(isPlanPaydown(e, byId, debts, state.housingMode) ? { extraPrincipal: true } : {}),
      id: `paydown:${i}`, name: '', amount: e.amount, targetKind: e.destinationKind!,
      debtId: e.debtId, mortgagePaymentScope: e.mortgagePaymentScope,
      ...(e.followsLoan ? { followsLoan: true } : {}),
      startMonth: month, lastPostedMonth: prev,
    }));
  if (rules.length === 0) return 0;
  const scalars = Object.fromEntries(SCALAR_TARGETS.map(k => [k, 0])) as Record<ScalarTargetKind, number>;
  const postings = computeAutomationPostings(rules, { ...state, savings: {}, scalars }, month, 1);
  // Each loan's balance after the month: postings to one loan stack, so the last wins.
  let mortgageAfter: number | undefined;
  const debtAfter: Record<string, number> = {};
  for (const p of postings) {
    if (p.targetKind === 'mortgage') mortgageAfter = p.newBalance;
    else if (p.targetKind === 'debt' && p.debtId) debtAfter[p.debtId] = p.newBalance;
  }
  const finite = (n: number | undefined) => (Number.isFinite(n) ? (n as number) : 0);
  const share = debtShareAt(state, month);
  let total = mortgageAfter === undefined ? 0 : Math.max(0, finite(state.mortgage) - mortgageAfter) * share;
  for (const [id, after] of Object.entries(debtAfter)) total += Math.max(0, finite(state.debts[id]?.balance) - after);
  return Math.round(total);
}
