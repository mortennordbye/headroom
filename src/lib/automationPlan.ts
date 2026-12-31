// The monthly automation, from plain data to written balances. FinanceContext
// runs it when the app is open; the MCP (`monthly_work` action `run`) runs the same
// functions on the stored data. Everything here is pure: the callers resolve
// the derived inputs (net income per month, the current mortgage, the
// pensionable income) and write the results back to their own state.

import type {
  Assets, BalanceSnapshot, BonusEntry, Debt, FixedExpense, HomeownerData, JobEntry, LoanData, OvertimeEntry,
  Pension, Saving, TransitionData,
} from '../context/FinanceContext';
import {
  automationMortgage, compareCatchUps, computeAutomationPostings, departedPaydownRules, loanOf,
  type AutomationRule, type AutomationState, type AutomationTargetKind, type HousingMode, type ResolvedPosting,
} from './automation';
import type { CurrentMortgage } from './existingMortgage';
import { addMonthsKey, yearOf } from './date';
import { savingsBase, resolveSavingsAmounts, resolveSavingsForMonth } from './savingsRate';
import { isPlanPaydown, planPaydownTotal, type SavingsAllocation } from './savingsAllocation';
import {
  pensionAccrualRules, isPensionRuleId, applyOtpRecordChange, PENSION_OTP_RULE_ID, PENSION_IPS_RULE_ID,
  type OtpFixedPay, type PensionAccrualLabels,
} from './pensionAccrual';
import { otpSchemeFor } from './pension';
import { ipsMaxDeduction } from './norwegianTax';
import { markGainReview } from './gainReview';
import { bsuDepositedAfterPosting } from './bsu';
import { depositsAfterTransfer } from './holdings/askRoom';
import type { HoldingsState } from './holdings/model';
import { computeEquityBreakdown } from './equity';
import { snapshotCoOwners } from './ownership';
import type { CategoryKey } from './categories';

/** A rule due for two months or more, waiting for the user to confirm the catch-up. */
export interface PendingCatchup {
  /** The rule that is behind: a fixed expense id, or a `pension:*` rule id. */
  expenseId: string;
  name: string;
  targetKind: AutomationTargetKind;
  monthsDue: number;
  /** Signed change to the target if the full catch-up is applied (+savings /
   *  −paydown), for the confirmation message. Handlers recompute from live
   *  state, so this is display-only. */
  deltaFull: number;
  /** Months of the catch-up whose loan interest the payment can't cover. */
  monthsShort: number;
}

export interface AutomationRulesInput {
  /** The real current month: the runner always posts there. */
  currentMonth: string;
  savings: Saving[];
  savingsMonthOverrides: Record<string, number>;
  fixedExpenses: FixedExpense[];
  /** The month incomes the budget uses (outlay-adjusted overrides). */
  budgetMonthlyIncomes: Record<string, number>;
  /** The derived net income of a month without an override. */
  netIncomeFor: (monthKey: string) => number;
  savingsTargetPercent: number;
  savingsAllocations: SavingsAllocation[];
  debts: Debt[];
  housingMode: HousingMode;
  pension: Pension;
  /** The fixed pay the OTP is taken on, as of `currentMonth` (`otpPayBasis`). */
  pensionableIncome: OtpFixedPay;
  jobs: JobEntry[];
  bonuses: BonusEntry[];
  overtime: OvertimeEntry[];
  departedPaydowns: Assets['departedPaydowns'];
  /** The savings accounts that exist: a saving to one that is gone moves nothing. */
  savingsAccounts?: Assets['savingsAccounts'];
  pensionRuleNames: PensionAccrualLabels;
}

/**
 * Project the savings and the paydown-bearing fixed expenses to the runner's
 * rule shape, then append the pension contributions (which have no budget line
 * of their own, see pensionAccrual.ts). One rule list, one runner, so every
 * source shares the catch-up prompt and the double-apply guard.
 */
export function buildAutomationRules(i: AutomationRulesInput): AutomationRule[] {
  const nowKey = i.currentMonth;
  const incomeFor = (m: string) => i.budgetMonthlyIncomes[m] ?? i.netIncomeFor(m);
  // Resolve derived savings against the income of the month being POSTED, not
  // the month being viewed: browsing last March must not decide what moves today.
  const livePaydown = planPaydownTotal(i.savingsAllocations, i.fixedExpenses, i.debts, i.housingMode);
  const postingSavings = resolveSavingsAmounts(
    i.savings,
    savingsBase(incomeFor(nowKey), i.fixedExpenses),
    i.savingsTargetPercent,
    livePaydown,
    i.savingsAccounts,
  );
  // Adjusted months move their own amount, resolved against that month's income.
  const adjusted = Object.entries(i.savingsMonthOverrides).map(([m, kr]) => [m, resolveSavingsForMonth(
    i.savings,
    savingsBase(incomeFor(m), i.fixedExpenses),
    i.savingsTargetPercent,
    kr,
    undefined,
    i.savingsAccounts,
  )] as const);
  const savingRules: AutomationRule[] = postingSavings
    .map((sv, idx) => ({ sv, amountByMonth: adjusted.length
      ? Object.fromEntries(adjusted.map(([m, rows]) => [m, rows[idx].amount]))
      : undefined }))
    .filter(({ sv }) => !sv.paused)
    .map(({ sv, amountByMonth }) => ({
      id: sv.id,
      name: sv.name,
      amount: sv.amount,
      amountByMonth,
      targetKind: sv.destinationKind,
      savingsAccountId: sv.savingsAccountId,
      // A saving is stamped with lastPostedMonth on creation, so this fallback
      // only matters for imported data: start it next month.
      startMonth: addMonthsKey(nowKey, 1),
      lastPostedMonth: sv.lastPostedMonth,
    }));
  // A paused expense never posts, but its stamp still counts on the loan (a
  // plan paydown's as extra principal).
  const allocationsById = new Map(i.savingsAllocations.map(a => [a.id, a]));
  const expenseRules: AutomationRule[] = i.fixedExpenses
    .filter(e => e.destinationKind)
    .map(e => ({
      ...(e.automationPaused ? { paused: true } : {}),
      ...(isPlanPaydown(e, allocationsById, i.debts, i.housingMode) ? { extraPrincipal: true } : {}),
      id: e.id,
      name: e.name,
      amount: e.amount,
      targetKind: e.destinationKind!,
      debtId: e.debtId,
      mortgagePaymentScope: e.mortgagePaymentScope,
      startMonth: addMonthsKey(nowKey, 1),
      lastPostedMonth: e.lastPostedMonth,
      uncoveredMonths: e.uncoveredMonths,
      ...(e.moved ? { moved: e.moved } : {}),
      ...(e.movedCharged ? { movedCharged: e.movedCharged } : {}),
    }));
  const p = i.pension;
  return [
    ...savingRules,
    ...expenseRules,
    ...departedPaydownRules(i.departedPaydowns),
    ...pensionAccrualRules({
      otpAutoPost: p.otpAutoPost,
      ipsAutoPost: p.ipsAutoPost,
      otpEmployerPct: p.otpEmployerPct,
      otpEmployeePct: p.otpEmployeePct,
      // Same cap the Pension page applies, so the posted amount always matches
      // the "contribution per year" figure shown there.
      ipsAnnualContribution: Math.min(p.ipsAnnualContribution, ipsMaxDeduction(yearOf(nowKey))),
      otpLastPostedMonth: p.otpLastPostedMonth,
      ipsLastPostedMonth: p.ipsLastPostedMonth,
      pensionableIncome: i.pensionableIncome,
      otpIncludesBonuses: p.otpIncludesBonuses,
      otpIncludesOvertime: p.otpIncludesOvertime,
      otpIncludesOnCall: p.otpIncludesOnCall,
      otpUsesLastYearPay: p.otpUsesLastYearPay,
      otpJobId: otpSchemeFor(p, i.jobs).otpJobId,
      otpBonusPosted: p.otpBonusPosted,
      otpBonusPostedByYear: p.otpBonusPostedByYear,
      bonuses: i.bonuses,
      overtime: i.overtime,
      currentMonth: nowKey,
    }, i.pensionRuleNames),
  ];
}

/** The runner's balance and rate snapshot, from the live slices. */
export function buildAutomationState(i: {
  assets: Assets;
  pension: Pension;
  debts: Debt[];
  housingMode: HousingMode;
  /** The current home's mortgage today (`currentMortgage`). */
  mortgage: CurrentMortgage;
}): AutomationState {
  const { assets, pension, debts } = i;
  return {
    savings: Object.fromEntries((assets.savingsAccounts ?? []).map(s => [s.id, s.balance])),
    scalars: {
      bufferAccount: assets.bufferAccount,
      portfolio: assets.portfolio,
      bsu: assets.bsu,
      pensionOtp: pension.otpBalance,
      pensionIps: pension.ipsBalance,
    },
    // The current loan in both owner modes (first_buyer posts nothing).
    ...automationMortgage(i.mortgage),
    coOwners: assets.coOwners,
    debts: Object.fromEntries(debts.map(d => [d.id, {
      balance: d.balance, rate: d.rate, revolving: d.revolving, minPayment: d.minPayment, interestFreeUntil: d.interestFreeUntil,
    }])),
    housingMode: i.housingMode,
    bsuUsed: assets.bsuUsed,
  };
}

/**
 * What the monthly run does now. Rules due for exactly one month (and no-change
 * postings) post at once, as `immediate`; a rule due for two months or more
 * waits for the user, as `pending`, in the order to ask (`compareCatchUps`).
 * `enabled` false (the master switch) gives neither. Each rule keeps its stamp, so turning it back on resumes.
 */
export function planMonthlyRun(
  rules: AutomationRule[],
  state: AutomationState,
  currentMonth: string,
  enabled: boolean,
): { pending: PendingCatchup[]; immediate: ResolvedPosting[] } {
  const postings = enabled ? computeAutomationPostings(rules, state, currentMonth) : [];
  // A no-change posting has nothing to confirm: it is stamped with this month's.
  const pending: PendingCatchup[] = postings.filter(p => p.monthsDue >= 2 && !p.noChange)
    .sort((a, b) => compareCatchUps(a.rule, b.rule)).map(batched => {
    // What confirming this prompt alone moves: in the batch a loan's balance
    // carries every rule paying it.
    const [p = batched] = computeAutomationPostings([batched.rule], state, currentMonth, undefined, rules);
    const base = p.targetKind === 'savingsAccount' ? (state.savings[p.savingsAccountId!] ?? 0)
      : p.targetKind === 'mortgage' ? state.mortgage
      : p.targetKind === 'debt' ? (state.debts[p.debtId!]?.balance ?? 0)
      : state.scalars[p.targetKind];
    return {
      expenseId: p.rule.id,
      name: p.rule.name,
      targetKind: p.targetKind,
      monthsDue: p.monthsDue,
      deltaFull: p.newBalance - base,
      monthsShort: p.monthsShort ?? 0,
    };
  });
  const immediateIds = new Set(postings.filter(p => p.monthsDue === 1 || p.noChange).map(p => p.rule.id));
  if (immediateIds.size === 0) return { pending, immediate: [] };
  // Re-resolve without the deferred rules, so a pending catch-up can't take a
  // month's loan interest (or stack its balance) ahead of a posting applied now.
  const immediate = computeAutomationPostings(
    rules.filter(r => immediateIds.has(r.id)), state, currentMonth, undefined, rules);
  return { pending, immediate };
}

/** The question to answer before `ruleId`'s: the first of `pending` on the same loan, if that is another one. */
export function catchUpToAnswerFirst(
  pending: readonly PendingCatchup[], rules: readonly AutomationRule[], ruleId: string,
): PendingCatchup | undefined {
  const loanById = new Map(rules.map(r => [r.id, loanOf(r)]));
  const loan = loanById.get(ruleId);
  const first = loan === undefined ? undefined : pending.find(p => loanById.get(p.expenseId) === loan);
  return first?.expenseId === ruleId ? undefined : first;
}

/**
 * The answer to one catch-up prompt: 'all' posts every month that is due
 * (confirm), 'one' posts a single month (decline); either way the rule is then
 * stamped with the current month, so the skipped months don't ask again.
 */
export function catchupPosting(
  rules: AutomationRule[],
  state: AutomationState,
  currentMonth: string,
  ruleId: string,
  choice: 'all' | 'one',
): ResolvedPosting | undefined {
  const [posting] = computeAutomationPostings(
    rules.filter(r => r.id === ruleId), state, currentMonth, choice === 'one' ? 1 : undefined, rules);
  return posting;
}

// ── Writing postings back ───────────────────────────────────────────────────
// One function per slice, so the app can apply each through its own functional
// setter and the MCP to the stored blob. Each returns its input unchanged when
// no posting touches it.

/**
 * The assets after the postings: savings accounts, buffer, portfolio (which also
 * marks the month for a gain review: a contribution grows the cost basis, so
 * `unrealizedGain` is left alone, and typed-in deposits follow it unless `holdings` has another account beside the aksjesparekonto), BSU (and its tracked deposits) and the
 * mortgage balance (`houseDebt`).
 */
export function postToAssets(assets: Assets, postings: ResolvedPosting[], month: string, holdings: HoldingsState): Assets {
  let a = assets;
  for (const p of postings) {
    if (p.noChange) continue;
    if (p.targetKind === 'savingsAccount' && p.savingsAccountId) {
      a = { ...a, savingsAccounts: (a.savingsAccounts ?? []).map(s => (s.id === p.savingsAccountId ? { ...s, balance: p.newBalance } : s)) };
    } else if (p.targetKind === 'bufferAccount') {
      a = { ...a, bufferAccount: p.newBalance };
    } else if (p.targetKind === 'portfolio') {
      a = { ...a, portfolio: p.newBalance, ...markGainReview(a, month, p.newBalance - a.portfolio), ...depositsAfterTransfer(a, p.newBalance, holdings) };
    } else if (p.targetKind === 'bsu') {
      // A tracked deposit total follows the posting (and its corrections), so the lifetime room stays right.
      const deposited = bsuDepositedAfterPosting(a.bsuTotalDeposited, a.bsu, p.newBalance);
      a = { ...a, bsu: p.newBalance, ...(deposited !== undefined ? { bsuTotalDeposited: deposited } : {}) };
    } else if (p.targetKind === 'mortgage') {
      a = { ...a, houseDebt: p.newBalance };
    }
  }
  return a;
}

/** True when a posting writes the mortgage balance: the homeowner slice then stamps its month. */
export function postsMortgage(postings: ResolvedPosting[]): boolean {
  return postings.some(p => !p.noChange && p.targetKind === 'mortgage');
}

/** The pension after the postings (the OTP and IPS balances). */
export function postToPension(pension: Pension, postings: ResolvedPosting[]): Pension {
  let out = pension;
  for (const p of postings) {
    if (p.noChange) continue;
    if (p.targetKind === 'pensionOtp') out = { ...out, otpBalance: p.newBalance };
    else if (p.targetKind === 'pensionIps') out = { ...out, ipsBalance: p.newBalance };
  }
  return out;
}

/** The debts after the postings, or `debts` itself when none is paid. */
export function postToDebts(debts: Debt[], postings: ResolvedPosting[]): Debt[] {
  const patch: Record<string, number> = {};
  let any = false;
  for (const p of postings) {
    if (p.noChange || p.targetKind !== 'debt' || !p.debtId) continue;
    patch[p.debtId] = p.newBalance;
    any = true;
  }
  return any ? debts.map(d => (d.id in patch ? { ...d, balance: patch[d.id] } : d)) : debts;
}

// Stamps: savings and fixed expenses carry their own `lastPostedMonth`; the two
// pension rules stamp onto the pension slice. Ids are uuids, so patching both
// arrays by id is safe: a rule belongs to exactly one of them.

const rowIdsOf = (ids: Set<string>) => new Set([...ids].filter(id => !isPensionRuleId(id)));

/** The savings with `month` stamped on the posted ones, and what each moved for it. */
export function stampSavings(savings: Saving[], ids: Set<string>, month: string, posted: ResolvedPosting[]): Saving[] {
  const rowIds = rowIdsOf(ids);
  if (!rowIds.size) return savings;
  // What each saving moved for `month`, so an adjustment made later in the
  // month can correct the balance by the difference.
  const moved = new Map(posted.map(p => [p.rule.id, p.rule.amountByMonth?.[month] ?? p.rule.amount]));
  return savings.map(sv => (rowIds.has(sv.id) ? { ...sv, lastPostedMonth: month, postedAmount: moved.get(sv.id) } : sv));
}

/** The fixed expenses with `month` stamped on the posted ones. */
export function stampFixedExpenses(
  expenses: FixedExpense[], ids: Set<string>, month: string, posted: ResolvedPosting[],
): FixedExpense[] {
  const rowIds = rowIdsOf(ids);
  if (!rowIds.size) return expenses;
  // A loan posting that skipped or fell short of months rewrites them, and one
  // with moves to keep rewrites `moved`/`movedCharged`; an empty record drops the field.
  const byId = new Map(posted.map(p => [p.rule.id, p]));
  return expenses.map(e => {
    if (!rowIds.has(e.id)) return e;
    const p = byId.get(e.id);
    let out: FixedExpense = { ...e, lastPostedMonth: month };
    if (p?.uncoveredMonths) {
      const { uncoveredMonths: _old, ...rest } = out;
      out = { ...rest, ...(Object.keys(p.uncoveredMonths).length ? { uncoveredMonths: p.uncoveredMonths } : {}) };
    }
    for (const k of ['moved', 'movedCharged'] as const) {
      const rec = p?.[k];
      if (!rec) continue;
      const { [k]: _old, ...rest } = out;
      out = { ...rest, ...(Object.keys(rec).length ? { [k]: rec } : {}) };
    }
    return out;
  });
}

/** The pension with the posted pension rules stamped, and the OTP bonus share recorded per year. */
export function stampPension(pension: Pension, ids: Set<string>, month: string, posted: ResolvedPosting[]): Pension {
  const otp = ids.has(PENSION_OTP_RULE_ID);
  const ips = ids.has(PENSION_IPS_RULE_ID);
  if (!otp && !ips) return pension;
  // The change to the per-row OTP record the OTP posting carried (its bonus
  // share is always in its newest month, which every applied posting includes),
  // applied to the record as it is now.
  const change = posted.find(p => p.rule.id === PENSION_OTP_RULE_ID)?.rule.otpBonusRecord;
  return {
    ...pension,
    ...(otp ? { otpLastPostedMonth: month } : {}),
    ...(otp && change ? { otpBonusPosted: applyOtpRecordChange(pension.otpBonusPosted, change), otpBonusPostedByYear: undefined } : {}),
    ...(ips ? { ipsLastPostedMonth: month } : {}),
  };
}

// ── Month snapshots ─────────────────────────────────────────────────────────

/** This month's net worth as the history records it: equity less non-mortgage debt, whole kroner. */
export function netWorthSnapshotValue(assets: Assets, debts: Debt[]): number {
  const totalDebt = debts.reduce((s, d) => s + Math.max(0, Number.isFinite(d.balance) ? d.balance : 0), 0);
  return Math.round(computeEquityBreakdown(assets).totalEquity - totalDebt);
}

export interface BalanceSnapshotInput {
  assets: Assets;
  loan: LoanData;
  pension: Pension;
  homeowner: HomeownerData;
  transition: TransitionData;
  housingMode: HousingMode;
  debts: Debt[];
  fixedExpenses: FixedExpense[];
  savings: Saving[];
  savingsTargetPercent: number;
  growthReturnRate: number;
  houseGrowthRate: number;
  categoryBudgets: Partial<Record<CategoryKey, number>>;
}

/** Today's balances in the shape `balanceSnapshots[month]` stores. */
export function liveBalanceSnapshot(i: BalanceSnapshotInput, month: string): BalanceSnapshot {
  const { assets } = i;
  return {
    // Snapshot rows carry no since/until: they are the co-owners in force that
    // month. Left out while the list was never set, so a plain load doesn't
    // rewrite this month's record.
    assets: assets.coOwners === undefined
      ? assets
      : { ...assets, coOwners: snapshotCoOwners(assets.coOwners, month) },
    loan: i.loan, pension: i.pension, homeowner: i.homeowner, transition: i.transition, housingMode: i.housingMode, debts: i.debts,
    v: 3,
    fixedExpenses: i.fixedExpenses,
    savings: i.savings,
    assumptions: { savingsTargetPercent: i.savingsTargetPercent, growthReturnRate: i.growthReturnRate, houseGrowthRate: i.houseGrowthRate },
    categoryBudgets: i.categoryBudgets,
    source: 'auto',
  };
}
