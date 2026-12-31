// The work the app does by itself while it is open in a browser, run on the
// stored blob: prune departed paydown stamps, categorize bank rows, post the
// monthly automation, remove finished buffer builders, and save this month's
// net-worth and balance snapshots. Each step calls the same src/lib function
// FinanceContext calls (see src/lib/automationPlan.ts), in the app's order.
//
// Like the builders in mutations.ts these mutate the blob they are given (the
// caller passes a clone) and return the diff. They touch several top-level keys
// on purpose: the app's effects write each of these slices.

import type { ExportPayload, Pension } from '../src/context/FinanceContext';
import {
  buildAutomationRules, buildAutomationState, planMonthlyRun, catchupPostings, postToAssets, postsMortgage, postToPension,
  postToDebts, stampSavings, stampFixedExpenses, stampPension, netWorthSnapshotValue, liveBalanceSnapshot,
  type CatchupChoice, type PendingCatchup,
} from '../src/lib/automationPlan';
import { loanOf, pruneDepartedPaydowns, type AutomationRule, type AutomationState, type ResolvedPosting } from '../src/lib/automation';
import { finiteDebt } from '../src/lib/debt';
import { autoCategorizeRows } from '../src/lib/categorize';
import { cardStatus, isLinkedCard, syncCardBalances } from '../src/lib/cardBills';
import { excludedTransferIds } from '../src/lib/transferRules';
import { bufferBuilderIdsToRemove } from '../src/lib/bufferBuilder';
import { pendingGainReview } from '../src/lib/gainReview';
import { sanitizeHoldings } from '../src/lib/holdings/model';
import { stableStringify } from '../src/lib/stableStringify';
import { translations } from '../src/i18n/translations';
import { budgetIncomes, mortgageOwed, netMonthlyFor } from './derive';
import { otpPayBasis } from '../src/lib/pension';
import { DEFAULT_PENSION, DEFAULT_GROWTH_RATES, DEFAULT_SAVINGS_TARGET_PCT, loadedState } from '../src/lib/appDefaults';
import { diff, type FieldChange } from './util';

/** The pension as the app holds it: the stored one over the defaults. */
const pensionView = (blob: ExportPayload): Pension => ({ ...DEFAULT_PENSION, ...blob.pension });

/** The runner's rules and state from the blob, as FinanceContext builds them. */
export function automationInputs(blob: ExportPayload, month: string): { rules: AutomationRule[]; state: AutomationState } {
  const housingMode = blob.housingMode ?? 'first_buyer';
  const pension = pensionView(blob);
  const debts = blob.debts ?? [];
  const t = blob.lang === 'en' ? translations.en : translations.nb;
  const rules = buildAutomationRules({
    currentMonth: month,
    savings: blob.savings ?? [],
    savingsMonthOverrides: blob.savingsMonthOverrides ?? {},
    fixedExpenses: blob.fixedExpenses ?? [],
    budgetMonthlyIncomes: budgetIncomes(blob),
    netIncomeFor: (m) => netMonthlyFor(blob, m),
    savingsTargetPercent: blob.savingsTargetPercent ?? 20,
    savingsAllocations: blob.savingsAllocations ?? [],
    debts,
    housingMode,
    pension,
    pensionableIncome: otpPayBasis({
      salaries: blob.salaries ?? [], jobs: blob.jobs ?? [], bonuses: blob.bonuses ?? [], overtime: blob.overtime ?? [],
    }, month),
    jobs: blob.jobs ?? [],
    bonuses: blob.bonuses ?? [],
    overtime: blob.overtime ?? [],
    departedPaydowns: blob.assets.departedPaydowns,
    savingsAccounts: blob.assets.savingsAccounts ?? [],
    pensionRuleNames: { otp: t.pensionAutomation.otpRuleName, ips: t.pensionAutomation.ipsRuleName },
  });
  // The stored blob is not sanitized here, so a missing balance or rate counts as 0.
  const state = buildAutomationState({ assets: blob.assets, pension, debts: debts.map(finiteDebt), housingMode, mortgage: mortgageOwed(blob, month) });
  return { rules, state };
}

/** A posting as the summary reports it: the balance of its target before and after. */
export interface PostingSummary {
  ruleId: string;
  name: string;
  targetKind: string;
  savingsAccountId?: string;
  debtId?: string;
  /** Months this posting covers (1 for a normal monthly run). */
  months: number;
  /** The month it is stamped with. */
  month: string;
  balanceBefore: number;
  balanceAfter: number;
  /** Months of a loan payment that could not cover the interest. */
  monthsShort?: number;
}

/** A catch-up question: a rule due for two months or more. */
export interface CatchUpQuestion {
  ruleId: string;
  name: string;
  targetKind: string;
  monthsDue: number;
  /** What answering "all" moves on the target, kr (+ saving, − loan paydown). */
  amountAll: number;
  monthsShort: number;
  /** More questions on the same loan: answer all these rules in one call. amountAll is then the loan's change with all of them. */
  answerTogether?: string[];
  /** Payments on the same loan that wait for the answer and post with it. */
  alsoPosts?: string[];
  /** The rule whose question kept this one from posting: when it was paid every month, answer "all". */
  heldBy?: string;
}

export interface PendingQuestions {
  catchUps: CatchUpQuestion[];
  /** The portfolio gain to read off the broker after a contribution, or null. */
  gainReview: { month: string; amount: number } | null;
}

const toQuestion = (p: PendingCatchup): CatchUpQuestion => ({
  ruleId: p.expenseId, name: p.name, targetKind: p.targetKind, monthsDue: p.monthsDue,
  amountAll: Math.round(p.deltaFull), monthsShort: p.monthsShort,
  ...(p.shared && p.shared.ids.length > 1 ? { answerTogether: p.shared.ids } : {}),
  ...(p.shared?.alsoPosts.length ? { alsoPosts: p.shared.alsoPosts.map((r) => r.id) } : {}),
  ...(p.shared?.heldBy ? { heldBy: p.shared.heldBy.id } : {}),
});

/** One line per loan nothing posts to until its catch-up questions are answered. */
function waitingLoans(blob: ExportPayload, pending: PendingCatchup[]): string[] {
  const label = (id: string) => {
    const e = blob.fixedExpenses.find((x) => x.id === id);
    return `"${id}" (${e?.name ?? ''})`;
  };
  const byLoan = new Map<string, PendingCatchup[]>();
  for (const p of pending) {
    const e = blob.fixedExpenses.find((x) => x.id === p.expenseId);
    if (p.targetKind !== 'mortgage' && p.targetKind !== 'debt') continue;
    const loan = p.targetKind === 'mortgage' ? 'the mortgage' : `the debt "${(blob.debts ?? []).find((d) => d.id === e?.debtId)?.name ?? e?.debtId}"`;
    byLoan.set(loan, [...(byLoan.get(loan) ?? []), p]);
  }
  return [...byLoan].map(([loan, ps]) => {
    const also = ps[0].shared?.alsoPosts ?? [];
    return `${loan} waits for an answer to the catch-up of ${ps.map((p) => label(p.expenseId)).join(', ')}`
      + (also.length ? `; ${also.map((r) => label(r.id)).join(', ')} posts with it` : '');
  });
}

const targetKey = (p: ResolvedPosting) => (p.targetKind === 'savingsAccount' ? `sa:${p.savingsAccountId}`
  : p.targetKind === 'debt' ? `debt:${p.debtId}` : p.targetKind);

const baseBalance = (state: AutomationState, p: ResolvedPosting): number => (
  p.targetKind === 'savingsAccount' ? (state.savings[p.savingsAccountId!] ?? 0)
    : p.targetKind === 'mortgage' ? state.mortgage
    : p.targetKind === 'debt' ? (state.debts[p.debtId!]?.balance ?? 0)
    : state.scalars[p.targetKind]
);

/** Each posting with its target's balance before and after (postings on one target stack). */
function summarize(postings: ResolvedPosting[], state: AutomationState): PostingSummary[] {
  const running = new Map<string, number>();
  return postings.filter((p) => !p.noChange).map((p) => {
    const key = targetKey(p);
    const before = running.get(key) ?? baseBalance(state, p);
    running.set(key, p.newBalance);
    return {
      ruleId: p.rule.id,
      name: p.rule.name,
      targetKind: p.targetKind,
      ...(p.savingsAccountId ? { savingsAccountId: p.savingsAccountId } : {}),
      ...(p.debtId ? { debtId: p.debtId } : {}),
      months: p.monthsDue,
      month: p.newLastPostedMonth,
      balanceBefore: Math.round(before),
      balanceAfter: p.newBalance,
      ...(p.monthsShort ? { monthsShort: p.monthsShort } : {}),
    };
  });
}

/** Write the postings and their stamps to the blob, as applyPostingBalances + stampPosted do. */
function applyPostings(blob: ExportPayload, postings: ResolvedPosting[], ids: Set<string>, month: string): void {
  blob.assets = postToAssets(blob.assets, postings, month, sanitizeHoldings(blob.holdings));
  if (postsMortgage(postings) && blob.homeowner) blob.homeowner = { ...blob.homeowner, currentMortgageBalanceAsOf: month };
  if (blob.pension) blob.pension = postToPension(blob.pension, postings);
  const debts = blob.debts ?? [];
  const nextDebts = postToDebts(debts, postings);
  if (nextDebts !== debts) blob.debts = nextDebts;
  if (blob.savings) blob.savings = stampSavings(blob.savings, ids, month, postings);
  blob.fixedExpenses = stampFixedExpenses(blob.fixedExpenses ?? [], ids, month, postings);
  if (blob.pension) blob.pension = stampPension(blob.pension, ids, month, postings);
}

/** What the waiting postings on a loan are worked out from: its rules by id and its own figures. */
function loanFigures(blob: ExportPayload, month: string) {
  const { rules, state } = automationInputs(blob, month);
  const { coOwners, housingMode, mortgage, mortgageRate, mortgageRateHistory, mortgageSerial } = state;
  return {
    rules, state,
    // The name is only shown; a card's balance comes from its bank rows.
    rule: (id: string) => ({ ...rules.find((r) => r.id === id), name: undefined }),
    figures: (loan: string, isLinked: (debtId: string) => boolean) => {
      if (loan !== 'mortgage') {
        const id = loan.slice('debt:'.length);
        return { ...state.debts[id], ...(isLinked(id) ? { balance: undefined } : {}) };
      }
      // Co-owners count only for a payment of the user's share.
      const shares = rules.some((r) => r.targetKind === 'mortgage' && r.mortgagePaymentScope === 'myShare');
      // The type, term and fee of a serial loan count only for a payment that follows it.
      const follows = rules.some((r) => r.targetKind === 'mortgage' && r.followsLoan);
      return { housingMode, mortgage, mortgageRate, mortgageRateHistory, ...(follows ? { mortgageSerial } : {}), ...(shares ? { coOwners: coOwners?.map((c) => ({ ...c, name: undefined })) } : {}) };
    },
  };
}

/**
 * Refuse a write that changes what a waiting catch-up on a loan comes to: any
 * change to a payment on that loan (its amount, pause, loan, stamp or plan row,
 * or a delete), or to the loan's balance, rate or terms. The months wait
 * unposted, so they would post with the new figures or not at all. The app
 * can't make such a change either: its prompt covers every page. A new payment
 * on the loan is allowed, and so are undo and restore, which put stored data back.
 */
export function assertWaitingLoansKept(before: ExportPayload, after: ExportPayload, month: string): void {
  const was = loanFigures(before, month);
  const { pending } = planMonthlyRun(was.rules, was.state, month, before.automationEnabled ?? true);
  const onLoans = pending.filter((p) => p.targetKind === 'mortgage' || p.targetKind === 'debt');
  if (!onLoans.length) return;
  const now = loanFigures(after, month);
  // Linking a card to its bank account sets the balance from the rows: no payment changes.
  const isLinked = (id: string) => [before, after].some((b) => b.debts?.some((d) => d.id === id && d.bankAccount));
  const changed = (loan: string) => stableStringify(was.figures(loan, isLinked)) !== stableStringify(now.figures(loan, isLinked))
    || was.rules.some((r) => loanOf(r) === loan && stableStringify(was.rule(r.id)) !== stableStringify(now.rule(r.id)));
  const loans = new Set(onLoans.map((p) => loanOf(was.rules.find((r) => r.id === p.expenseId)!)!));
  for (const loan of loans) {
    if (!changed(loan)) continue;
    const questions = onLoans.filter((p) => loanOf(was.rules.find((r) => r.id === p.expenseId)!) === loan);
    throw new Error(`${waitingLoans(before, questions).join('; ')}. This change would alter those payments: call monthly_work action run and monthly_work action answer_catch_up first`);
  }
}

/** One FieldChange per top-level key whose value changed. */
function changedKeys(before: ExportPayload, after: ExportPayload): FieldChange[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof ExportPayload>;
  const out: FieldChange[] = [];
  for (const k of keys) {
    if (stableStringify(before[k]) !== stableStringify(after[k])) out.push(diff(String(k), before[k] ?? null, after[k] ?? null));
  }
  return out;
}

/** Categorize the bank rows only (step 2 of the monthly work), as the app does when new rows arrive. */
export function categorizeRows(blob: ExportPayload): { changes: FieldChange[]; rowsCategorized: number } {
  const rows = blob.dailyTransactions ?? [];
  const next = autoCategorizeRows(rows, blob.categoryRules ?? []);
  if (next === rows) return { changes: [], rowsCategorized: 0 };
  blob.dailyTransactions = next;
  const changed = next.filter((r, i) => r !== rows[i]);
  return {
    changes: changed.map((r) => diff(`dailyTransactions[${r.id}].category`, rows.find((o) => o.id === r.id)?.category ?? null, r.category)),
    rowsCategorized: changed.length,
  };
}

export interface MonthlyWorkSummary {
  month: string;
  automationEnabled: boolean;
  departedStampsPruned: boolean;
  rowsCategorized: number;
  /** Linked credit cards whose balance changed to what their rows say. */
  cardBalancesUpdated?: number;
  postings: PostingSummary[];
  bufferBuildersRemoved: string[];
  snapshotsSaved: string[];
  pendingQuestions: PendingQuestions;
  /** Loans nothing posts to until their catch-up questions are answered; absent when none. */
  loansWaiting?: string[];
}

/**
 * Run the open-app work on `blob` for `month` (this month in Oslo), in the
 * app's order. Rules due for exactly one month post; a rule due for two months
 * or more posts nothing and comes back as a catch-up question, and the other
 * payments on its loan wait with it. With automation
 * off nothing posts and nothing is asked.
 */
export function runMonthlyWork(blob: ExportPayload, month: string): { changes: FieldChange[]; summary: MonthlyWorkSummary } {
  const before = structuredClone(blob);

  // 1. Drop a departed stamp once no catch-up can charge its months again.
  const departed = blob.assets.departedPaydowns;
  const pruned = pruneDepartedPaydowns(departed, blob.fixedExpenses ?? [], (blob.debts ?? []).map((d) => d.id));
  if (pruned !== departed) {
    const { departedPaydowns: _old, ...rest } = blob.assets;
    blob.assets = pruned ? { ...rest, departedPaydowns: pruned } : rest;
  }

  // 2. Categorize bank rows (manual labels never change).
  const { rowsCategorized } = categorizeRows(blob);
  // A linked card's balance follows its synced rows.
  const cards = blob.debts ?? [];
  const synced = syncCardBalances(
    cards, blob.dailyTransactions ?? [], () => excludedTransferIds(blob.dailyTransactions ?? [], blob.transferRules ?? []), blob.accountLabels ?? {},
  );
  if (synced !== cards) blob.debts = synced;
  const cardBalancesUpdated = synced.filter((d, i) => d !== cards[i]).length;

  // 3. The monthly automation (and the gain-review marker a portfolio posting sets).
  const automationEnabled = blob.automationEnabled ?? true;
  const { rules, state } = automationInputs(blob, month);
  const { pending, immediate } = planMonthlyRun(rules, state, month, automationEnabled);
  if (immediate.length) applyPostings(blob, immediate, new Set(immediate.map((p) => p.rule.id)), month);

  // 4. A buffer builder removes itself once the buffer reaches its target.
  const done = bufferBuilderIdsToRemove(blob.savings ?? [], blob.assets.bufferAccount);
  if (done.length) blob.savings = (blob.savings ?? []).filter((s) => !done.includes(s.id));

  // 5. This month's snapshots, from the balances after the postings, built from
  // the state the app holds once it loads this blob (defaults merged, legacy
  // term and pension stamps applied), so an app open afterwards rewrites neither.
  const view = loadedState(blob, month);
  const snapshotsSaved: string[] = [];
  const nw = netWorthSnapshotValue(view.assets!, view.debts!);
  if (view.netWorthHistory?.[month] !== nw) {
    blob.netWorthHistory = { ...blob.netWorthHistory, [month]: nw };
    snapshotsSaved.push(`netWorthHistory.${month}`);
  }
  const snap = liveBalanceSnapshot({
    assets: view.assets!,
    loan: view.loan!,
    pension: view.pension!,
    homeowner: view.homeowner!,
    transition: view.transition!,
    housingMode: view.housingMode!,
    debts: view.debts!,
    fixedExpenses: view.fixedExpenses!,
    savings: view.savings!,
    // 'preserve' fields: absent, the app keeps its initial value.
    savingsTargetPercent: view.savingsTargetPercent ?? DEFAULT_SAVINGS_TARGET_PCT,
    growthReturnRate: view.growthReturnRate ?? DEFAULT_GROWTH_RATES.growthReturnRate,
    houseGrowthRate: view.houseGrowthRate ?? DEFAULT_GROWTH_RATES.houseGrowthRate,
    categoryBudgets: view.categoryBudgets!,
  }, month);
  const stored = view.balanceSnapshots?.[month];
  if (!stored || stableStringify(stored) !== stableStringify(snap)) {
    blob.balanceSnapshots = { ...blob.balanceSnapshots, [month]: snap };
    snapshotsSaved.push(`balanceSnapshots.${month}`);
  }

  const loansWaiting = waitingLoans(blob, pending);
  return {
    changes: changedKeys(before, blob),
    summary: {
      month,
      automationEnabled,
      departedStampsPruned: pruned !== departed,
      rowsCategorized,
      ...(cardBalancesUpdated ? { cardBalancesUpdated } : {}),
      postings: summarize(immediate, state),
      bufferBuildersRemoved: done,
      snapshotsSaved,
      pendingQuestions: { catchUps: pending.map(toQuestion), gainReview: pendingGainReview(blob.assets) },
      ...(loansWaiting.length ? { loansWaiting } : {}),
    },
  };
}

export interface MonthlyWorkStatus {
  /** monthly_work action run would change the stored data. */
  due: boolean;
  /** Why it is due, and which loans wait for an answer (also when nothing is due). */
  reasons: string[];
  /** The questions the app would ask now (catch-ups, the stored gain review). */
  questions: PendingQuestions;
  questionsWaiting: boolean;
}

/**
 * Whether monthly_work action run would change something (and why), and the questions
 * that wait for the user. One dry run on a copy: nothing is written. A waiting
 * question alone does not make the work due; it is answered with its own tools.
 */
export function monthlyWorkStatus(blob: ExportPayload, month: string): MonthlyWorkStatus {
  const { summary, changes } = runMonthlyWork(structuredClone(blob), month);
  const reasons: string[] = [];
  if (summary.rowsCategorized) reasons.push(`${summary.rowsCategorized} bank row(s) to categorize`);
  if (summary.cardBalancesUpdated) reasons.push(`${summary.cardBalancesUpdated} card balance(s) to update`);
  if (summary.postings.length) reasons.push(`${summary.postings.length} automatic transfer(s) due for ${month}`);
  // A posting that moves nothing (a 'myShare' mortgage month at a 0 % share) still stamps its rule.
  else if (changes.some((c) => c.field === 'fixedExpenses' || c.field === 'savings' || c.field === 'pension')) {
    reasons.push(`automation stamps to update for ${month}`);
  }
  if (summary.departedStampsPruned) reasons.push('old paydown stamps to clean up');
  if (summary.bufferBuildersRemoved.length) reasons.push('a buffer builder reached its target');
  if (summary.snapshotsSaved.length) reasons.push(`snapshots to save: ${summary.snapshotsSaved.join(', ')}`);
  if (changes.length && !reasons.length) reasons.push('stored data to update');
  reasons.push(...(summary.loansWaiting ?? []));
  const questions = { catchUps: summary.pendingQuestions.catchUps, gainReview: pendingGainReview(blob.assets) };
  return {
    due: changes.length > 0,
    reasons,
    questions,
    questionsWaiting: questions.catchUps.length > 0 || questions.gainReview !== null,
  };
}

/** The flags a read tool adds, from a status. */
export function statusFlags(st: MonthlyWorkStatus) {
  return {
    monthlyWorkDue: st.due,
    ...(st.reasons.length ? { monthlyWorkReason: st.reasons.join('; ') } : {}),
    questionsWaiting: st.questionsWaiting,
  };
}

/**
 * The flags for a read tool. A read must never fail because of them: on an
 * error they are left out and the error is logged.
 */
export function readFlags(
  blob: ExportPayload,
  month: string,
  log: (msg: string) => void = (msg) => process.stderr.write(msg),
): Partial<ReturnType<typeof statusFlags>> {
  try {
    return statusFlags(monthlyWorkStatus(blob, month));
  } catch (e) {
    log(`headroom-mcp: monthly-work flags skipped: ${String((e as Error)?.stack ?? e)}\n`);
    return {};
  }
}

/**
 * Answer catch-up questions as the app's prompt does: 'all' posts every due
 * month (confirm), 'one' posts only the latest month (decline). Either way the
 * rule is then stamped with this month, so the skipped months don't ask again.
 * The questions on one loan are answered in one call and posted in one
 * calculation, as the app does after its last prompt; a part of them is refused.
 */
export function answerCatchUp(
  blob: ExportPayload,
  args: { ruleId?: string; all?: boolean; choice?: CatchupChoice; answers?: { ruleId: string; choice: CatchupChoice }[] },
  month: string,
): { changes: FieldChange[]; answered: PostingSummary[] } {
  if ([args.ruleId !== undefined, !!args.all, args.answers !== undefined].filter(Boolean).length !== 1) {
    throw new Error('give either ruleId or all: true with a choice, or answers');
  }
  if ((args.choice === undefined) !== (args.answers !== undefined)) {
    throw new Error(args.answers ? 'each of the answers has its own choice: leave choice out' : 'choice is required with ruleId or all');
  }
  const automationEnabled = blob.automationEnabled ?? true;
  if (!automationEnabled) throw new Error('automation is off, so there is nothing to catch up');
  const first = automationInputs(blob, month);
  const run = planMonthlyRun(first.rules, first.state, month, true);
  // The app posts the one-month rules on open, before any prompt is answered.
  if (run.immediate.length) throw new Error('this month\'s automatic transfers have not run yet: call monthly_work action run first');
  const given = args.answers ?? (args.all ? run.pending.map((p) => p.expenseId) : [args.ruleId!]).map((ruleId) => ({ ruleId, choice: args.choice! }));
  const ids = given.map((a) => a.ruleId);
  if (new Set(ids).size !== ids.length) throw new Error('answers names a rule twice');
  if (ids.length === 0) throw new Error('no catch-up question waits for an answer');
  for (const id of ids) {
    if (!run.pending.some((p) => p.expenseId === id)) throw new Error(`no catch-up question waits for rule "${id}" (see get_overview view questions)`);
  }
  // A loan's balance is right only with every payment of a month in one calculation.
  const missing = run.pending.filter((p) => !ids.includes(p.expenseId) && p.shared?.ids.some((id) => ids.includes(id)));
  if (missing.length) {
    throw new Error(`the questions on one loan are answered in one call (answers, or all: true); missing: ${missing.map((p) => `"${p.expenseId}" (${p.name})`).join(', ')}`);
  }
  const before = structuredClone(blob);
  const postings = catchupPostings(first.rules, first.state, month, Object.fromEntries(given.map((a) => [a.ruleId, a.choice])));
  applyPostings(blob, postings, new Set([...ids, ...postings.map((p) => p.rule.id)]), month);
  return { changes: changedKeys(before, blob), answered: summarize(postings, first.state) };
}

/** The edit_pension fields that change what the pension auto-post posts. */
export const PENSION_POSTING_FIELDS = [
  'otpAutoPost', 'ipsAutoPost', 'otpIncludesBonuses', 'otpIncludesOvertime', 'otpIncludesOnCall',
  'otpUsesLastYearPay', 'otpJobId',
  'otpEmployerPct', 'otpEmployeePct', 'restoreAssumptionDefaults',
] as const;

/**
 * Refuse a change to how the pension posts while a posting is due for `month`
 * (any rule due for one month, or a pension rule waiting as a catch-up). The
 * app posts those when it opens, before the Pension page can be touched, so
 * they post with the settings in force before the change.
 */
export function assertPensionPostingsSettled(blob: ExportPayload, fields: object, month: string): void {
  assertPostingsSettled(blob, fields, PENSION_POSTING_FIELDS, ['pensionOtp', 'pensionIps'], month);
}

/** The fields of the housing and BSU tools that change what posts this month. */
export const MORTGAGE_POSTING_FIELDS = ['rente', 'rateHistory', 'balance', 'balanceAsOf', 'houseDebt'] as const;

/** The mortgage fields a due posting holds: also what a serial loan's payment is
 *  worked out from, while a fixed expense follows it. */
export const mortgagePostingFields = (blob: ExportPayload): readonly string[] =>
  ((blob.fixedExpenses ?? []).some((e) => e.followsLoan && e.destinationKind === 'mortgage')
    ? [...MORTGAGE_POSTING_FIELDS, 'loanType', 'termYears', 'termingebyr'] : MORTGAGE_POSTING_FIELDS);

/**
 * The settings that change what posts this month, as the diff paths their
 * builders report: the region, the flat tax rate and the holiday-pay rate change
 * the net income that sizes percent and rest transfers, the savings target sizes
 * rest transfers, and the master switch decides whether anything posts.
 */
export const SETTINGS_POSTING_FIELDS = [
  'region', 'customTaxRatePct', 'automationEnabled', 'savingsTargetPercent', 'employerCostConfig.feriepengesatsPct',
] as const;

/**
 * Refuse a change to `postingFields` (the ones given in `fields`) while a
 * posting is due for `month`: any rule due for one month, or a catch-up
 * question waiting on one of `waitingKinds` ('any' = every kind). The app posts
 * those when it opens, before a page can be touched, so they post with the
 * data in force before the change. Shared by edit_pension (pension rules),
 * the mortgage writes (a balance, its date or the rate the paydown is priced
 * at), edit_mortgage action set_mode (the mode decides whether the mortgage posts and sizes
 * a "rest" transfer), edit_mortgage action set_bsu_used (a used BSU posts nothing) and the settings
 * tools (SETTINGS_POSTING_FIELDS).
 */
export function assertPostingsSettled(
  blob: ExportPayload,
  fields: object,
  postingFields: readonly string[],
  waitingKinds: readonly string[] | 'any',
  month: string,
): void {
  const given = postingFields.filter((k) => (fields as Record<string, unknown>)[k] !== undefined);
  if (given.length === 0) return;
  const { rules, state } = automationInputs(blob, month);
  const { pending, immediate } = planMonthlyRun(rules, state, month, blob.automationEnabled ?? true);
  const waits = pending.some((p) => waitingKinds === 'any' || waitingKinds.includes(p.targetKind));
  if (immediate.length > 0 || waits) {
    throw new Error(`${given.join(', ')} can only change once this month's automatic postings are done: call monthly_work action run${waits ? ' and monthly_work action answer_catch_up' : ''} first`);
  }
}

/**
 * Refuse a settings write whose changes (`changes`, as made on a copy of
 * `before`) include a SETTINGS_POSTING_FIELDS path while a posting is due for
 * `month` or any catch-up waits. A value given but unchanged is no change.
 */
export function assertSettingsSettled(before: ExportPayload, changes: FieldChange[], month: string): void {
  const changed = Object.fromEntries(changes.map((c) => [c.field, true]));
  assertPostingsSettled(before, changed, SETTINGS_POSTING_FIELDS, 'any', month);
}

/** What each linked card owes and its bills on `today`, for the server's fill of older bank rows (it must not change them). */
export function linkedCardStates(blob: ExportPayload, today: string) {
  const txs = blob.dailyTransactions;
  const ids = excludedTransferIds(txs, blob.transferRules ?? []);
  return (blob.debts ?? []).filter(isLinkedCard).map((d) => cardStatus(d, txs, ids, blob.accountLabels ?? {}, today));
}
