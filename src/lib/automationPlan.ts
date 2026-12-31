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
import { stableStringify } from './stableStringify';

/** A rule due for two months or more, waiting for the user to confirm the catch-up. */
export interface PendingCatchup {
  /** The rule that is behind: a fixed expense id, or a `pension:*` rule id. */
  expenseId: string;
  name: string;
  targetKind: AutomationTargetKind;
  monthsDue: number;
  /** Signed change to the target if the full catch-up is applied (+savings /
   *  −paydown), for the confirmation message. Handlers recompute from live
   *  state, so this is display-only. On a shared loan it is what the loan
   *  changes by when every question on it is answered so. */
  deltaFull: number;
  /** Months of the catch-up whose loan interest the payment can't cover. */
  monthsShort: number;
  /** Set when other payments on the same loan post together with this one. */
  shared?: SharedLoanCatchup;
}

/** A catch-up question on a loan that more payments wait on: they post in one calculation. */
export interface SharedLoanCatchup {
  /** The questions on the loan, this one included, in the order they are asked. */
  ids: string[];
  /** Payments due for one month only: not asked about, posted with the answers. */
  alsoPosts: { id: string; name: string }[];
  /** The expense's monthly amount, kr. */
  amount: number;
  /** The payment that keeps this one from posting: it was last posted earlier, so
   *  it was a question already when this one first fell due. Absent = nothing kept
   *  it back. */
  heldBy?: { id: string; name: string };
  /** Other questions on the loan are still unanswered, so what it changes by isn't known yet. */
  open?: boolean;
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
      ...(e.followsLoan ? { followsLoan: true } : {}),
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
      ...(d.rateHistory?.length ? { rateHistory: d.rateHistory } : {}),
      ...(d.loanType === 'serial' ? { loanType: d.loanType, type: d.type } : {}),
    }])),
    housingMode: i.housingMode,
    bsuUsed: assets.bsuUsed,
  };
}

/**
 * What the monthly run does now. Rules due for exactly one month (and no-change
 * postings) post at once, as `immediate`; a rule due for two months or more
 * waits for the user, as `pending`. `enabled` false (the master switch) gives
 * neither. Each rule keeps its stamp, so turning it back on resumes.
 *
 * While a question on a loan waits, nothing posts to that loan: a month's
 * interest is worked out right only with every payment of the month in it. A
 * payment due for one month then posts together with the answers
 * (`catchupPostings`); one held for longer becomes a question too (`heldBy`),
 * because nothing stored tells whether the app was open to post it meanwhile.
 * Months an earlier version posted around a waiting question stay as posted:
 * nothing stored tells which they are, so their interest can't be corrected.
 */
export function planMonthlyRun(
  rules: AutomationRule[],
  state: AutomationState,
  currentMonth: string,
  enabled: boolean,
): { pending: PendingCatchup[]; immediate: ResolvedPosting[] } {
  const postings = enabled ? computeAutomationPostings(rules, state, currentMonth) : [];
  // A no-change posting has nothing to confirm: it is stamped with this month's.
  const asks = (p: ResolvedPosting) => p.monthsDue >= 2 && !p.noChange;
  // The questions, a shared loan's next to each other.
  const groups = new Map<string, ResolvedPosting[]>();
  for (const p of postings.filter(asks).sort((a, b) => compareCatchUps(a.rule, b.rule))) {
    const key = loanOf(p) ?? `rule:${p.rule.id}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const waits = (p: ResolvedPosting) => !p.noChange && groups.has(loanOf(p) ?? '');
  const pending = [...groups].flatMap(([key, group]) => {
    const alsoPosts = postings.filter(p => !asks(p) && !p.noChange && loanOf(p) === key).map(p => ({ id: p.rule.id, name: p.rule.name }));
    const stampOf = (p: ResolvedPosting) => p.rule.lastPostedMonth;
    const oldest = group.filter(p => stampOf(p)).reduce<ResolvedPosting | undefined>(
      (a, b) => (a && stampOf(a)! <= stampOf(b)! ? a : b), undefined);
    const heldBy = (p: ResolvedPosting) => (oldest && stampOf(p) && stampOf(oldest)! < stampOf(p)!
      ? { heldBy: { id: oldest.rule.id, name: oldest.rule.name } } : {});
    const ordered = [...group.filter(p => !heldBy(p).heldBy), ...group.filter(p => heldBy(p).heldBy)];
    const ids = ordered.map(p => p.rule.id);
    // What confirming the prompt moves: with everything else on a shared loan.
    const answered = catchupPostings(rules, state, currentMonth, Object.fromEntries(ids.map(id => [id, 'all'])));
    return ordered.map((asked): PendingCatchup => {
      const p = answered.find(a => a.rule.id === asked.rule.id) ?? asked;
      return {
        expenseId: p.rule.id,
        name: p.rule.name,
        targetKind: p.targetKind,
        monthsDue: p.monthsDue,
        deltaFull: p.newBalance - targetBalance(state, p),
        monthsShort: p.monthsShort ?? 0,
        ...(ids.length > 1 || alsoPosts.length ? { shared: { ids, alsoPosts, amount: p.rule.amount, ...heldBy(asked) } } : {}),
      };
    });
  });
  const immediateIds = new Set(postings.filter(p => !asks(p) && !waits(p)).map(p => p.rule.id));
  if (immediateIds.size === 0) return { pending, immediate: [] };
  // Re-resolve without the deferred rules, so a pending catch-up can't stack
  // its balance ahead of a posting applied now.
  const immediate = computeAutomationPostings(
    rules.filter(r => immediateIds.has(r.id)), state, currentMonth, undefined, rules);
  return { pending, immediate };
}

/** The balance a posting's target holds now. */
function targetBalance(state: AutomationState, p: ResolvedPosting): number {
  return p.targetKind === 'savingsAccount' ? (state.savings[p.savingsAccountId!] ?? 0)
    : p.targetKind === 'mortgage' ? state.mortgage
    : p.targetKind === 'debt' ? (state.debts[p.debtId!]?.balance ?? 0)
    : state.scalars[p.targetKind];
}

/** 'all' posts every month that is due (confirm), 'one' a single month (decline). */
export type CatchupChoice = 'all' | 'one';

/**
 * The postings for answered catch-up questions, by rule id. Either choice
 * stamps the rule with the current month, so the skipped months don't ask
 * again. On a loan the answers post in one calculation with every other payment
 * that is due on it, so give all the questions on a loan together.
 */
export function catchupPostings(
  rules: AutomationRule[],
  state: AutomationState,
  currentMonth: string,
  choices: Record<string, CatchupChoice>,
): ResolvedPosting[] {
  const loans = new Set(rules.filter(r => r.id in choices).map(loanOf));
  loans.delete(undefined);
  const caps = Object.fromEntries(Object.entries(choices).filter(([, c]) => c === 'one').map(([id]) => [id, 1]));
  return computeAutomationPostings(
    rules.filter(r => r.id in choices || loans.has(loanOf(r))), state, currentMonth, caps, rules);
}

/** Answers given in the app and not posted yet: other questions on their loan
 *  are still open. Each holds the rule and month it was given for. Kept in
 *  memory only, so a reload asks again. */
export type CatchupAnswers = Record<string, { choice: CatchupChoice; rule: AutomationRule; month: string }>;

/** The answers that still hold: the question is still there, about the same
 *  rule and month. When the question that was open is gone, every question left
 *  on the loan can have one. */
function standingChoices(
  pending: readonly PendingCatchup[], rules: readonly AutomationRule[], month: string, answers: CatchupAnswers,
): Record<string, CatchupChoice> {
  const holds = (id: string) => {
    const rule = rules.find(r => r.id === id);
    return id in answers && answers[id].month === month && stableStringify(answers[id].rule) === stableStringify(rule);
  };
  return Object.fromEntries(pending
    .filter(p => holds(p.expenseId))
    .map(p => [p.expenseId, answers[p.expenseId].choice]));
}

/** The questions still to ask, given the answers so far. The last one on a
 *  shared loan says what the loan changes by with those answers. An answer to it
 *  posts, so when every question on a loan has an answer (the open one went
 *  away), its last one is asked again. */
export function catchupsToAsk(
  pending: readonly PendingCatchup[], rules: AutomationRule[], state: AutomationState, month: string, answers: CatchupAnswers,
): PendingCatchup[] {
  const choices = standingChoices(pending, rules, month, answers);
  const asks = (p: PendingCatchup) => {
    const ids = p.shared?.ids ?? [p.expenseId];
    return !(p.expenseId in choices) || (p.expenseId === ids[ids.length - 1] && ids.every(id => id in choices));
  };
  return pending.filter(asks).map(p => {
    if (!p.shared) return p;
    if (p.shared.ids.some(id => id !== p.expenseId && !(id in choices))) return { ...p, shared: { ...p.shared, open: true } };
    const given = Object.fromEntries(p.shared.ids.map(id => [id, id === p.expenseId ? 'all' : choices[id]]));
    const own = catchupPostings(rules, state, month, given).find(q => q.rule.id === p.expenseId);
    return own ? { ...p, deltaFull: own.newBalance - targetBalance(state, own), monthsShort: own.monthsShort ?? 0 } : p;
  });
}

/**
 * One answer in the app. Returns the answers to keep and, once every question on
 * the loan has one (at once for anything else), the postings to write with the
 * rules to stamp. An answer to a question that is gone changes nothing.
 */
export function answerCatchup(
  pending: readonly PendingCatchup[], rules: AutomationRule[], state: AutomationState, month: string,
  answers: CatchupAnswers, ruleId: string, choice: CatchupChoice,
): { answers: CatchupAnswers; postings: ResolvedPosting[]; ids: Set<string> } {
  const question = pending.find(p => p.expenseId === ruleId);
  const rule = rules.find(r => r.id === ruleId);
  if (!question || !rule) return { answers, postings: [], ids: new Set() };
  const choices = { ...standingChoices(pending, rules, month, answers), [ruleId]: choice };
  const ids = question.shared?.ids ?? [ruleId];
  if (ids.some(id => !(id in choices))) {
    return { answers: { ...answers, [ruleId]: { choice, rule, month } }, postings: [], ids: new Set() };
  }
  const postings = catchupPostings(rules, state, month, Object.fromEntries(ids.map(id => [id, choices[id]])));
  return {
    answers: Object.fromEntries(Object.entries(answers).filter(([id]) => !ids.includes(id))),
    postings,
    ids: new Set([...ids, ...postings.map(p => p.rule.id)]),
  };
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

/** The homeowner slice after the postings: a new mortgage balance is dated to `month`, and
 *  extra payments on a serial loan make its term shorter (`termShorter`). */
export function postToHomeowner<T extends { nedbetalingstid: number; currentMortgageBalanceAsOf?: string }>(homeowner: T, postings: ResolvedPosting[], month: string): T {
  // Every posting on a loan carries the same figures.
  const posted = postings.find(p => !p.noChange && p.targetKind === 'mortgage');
  if (!posted) return homeowner;
  const shorter = posted.termShorter ?? 0;
  return {
    ...homeowner, currentMortgageBalanceAsOf: month,
    ...(shorter > 0 ? { nedbetalingstid: Math.max(0, homeowner.nedbetalingstid - shorter / 12) } : {}),
  };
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
  const patch: Record<string, Pick<Debt, 'balance'> & Partial<Pick<Debt, 'minPayment'>>> = {};
  let any = false;
  for (const p of postings) {
    if (p.noChange || p.targetKind !== 'debt' || !p.debtId) continue;
    // A serial debt's payment falls with the balance.
    patch[p.debtId] = { balance: p.newBalance, ...(p.minPayment !== undefined ? { minPayment: p.minPayment } : {}) };
    any = true;
  }
  return any ? debts.map(d => (d.id in patch ? { ...d, ...patch[d.id] } : d)) : debts;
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
    // An expense that follows a serial loan shows what it paid this month.
    let out: FixedExpense = { ...e, lastPostedMonth: month, ...(p?.expenseAmount !== undefined ? { amount: p.expenseAmount } : {}) };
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
