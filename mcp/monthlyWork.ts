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
  buildAutomationRules, buildAutomationState, planMonthlyRun, catchupPosting, postToAssets, postsMortgage, postToPension,
  postToDebts, stampSavings, stampFixedExpenses, stampPension, netWorthSnapshotValue, liveBalanceSnapshot,
  type PendingCatchup,
} from '../src/lib/automationPlan';
import { pruneDepartedPaydowns, type AutomationRule, type AutomationState, type ResolvedPosting } from '../src/lib/automation';
import { autoCategorizeRows } from '../src/lib/categorize';
import { bufferBuilderIdsToRemove } from '../src/lib/bufferBuilder';
import { pendingGainReview } from '../src/lib/gainReview';
import { stableStringify } from '../src/lib/stableStringify';
import { translations } from '../src/i18n/translations';
import { activeGrossAnnual, budgetIncomes, mortgageOwed, netMonthlyFor, DEFAULT_PENSION } from './derive';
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
    pensionableIncome: activeGrossAnnual(blob, month),
    jobs: blob.jobs ?? [],
    bonuses: blob.bonuses ?? [],
    overtime: blob.overtime ?? [],
    departedPaydowns: blob.assets.departedPaydowns,
    pensionRuleNames: { otp: t.pensionAutomation.otpRuleName, ips: t.pensionAutomation.ipsRuleName },
  });
  const state = buildAutomationState({ assets: blob.assets, pension, debts, housingMode, mortgage: mortgageOwed(blob, month) });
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
}

export interface PendingQuestions {
  catchUps: CatchUpQuestion[];
  /** The portfolio gain to read off the broker after a contribution, or null. */
  gainReview: { month: string; amount: number } | null;
}

const toQuestion = (p: PendingCatchup): CatchUpQuestion => ({
  ruleId: p.expenseId, name: p.name, targetKind: p.targetKind, monthsDue: p.monthsDue,
  amountAll: Math.round(p.deltaFull), monthsShort: p.monthsShort,
});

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
  blob.assets = postToAssets(blob.assets, postings, month);
  if (postsMortgage(postings) && blob.homeowner) blob.homeowner = { ...blob.homeowner, currentMortgageBalanceAsOf: month };
  if (blob.pension) blob.pension = postToPension(blob.pension, postings);
  const debts = blob.debts ?? [];
  const nextDebts = postToDebts(debts, postings);
  if (nextDebts !== debts) blob.debts = nextDebts;
  if (blob.savings) blob.savings = stampSavings(blob.savings, ids, month, postings);
  blob.fixedExpenses = stampFixedExpenses(blob.fixedExpenses ?? [], ids, month, postings);
  if (blob.pension) blob.pension = stampPension(blob.pension, ids, month, postings);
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
  postings: PostingSummary[];
  bufferBuildersRemoved: string[];
  snapshotsSaved: string[];
  pendingQuestions: PendingQuestions;
}

/**
 * Run the open-app work on `blob` for `month` (this month in Oslo), in the
 * app's order. Rules due for exactly one month post; a rule due for two months
 * or more posts nothing and comes back as a catch-up question. With automation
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

  // 3. The monthly automation (and the gain-review marker a portfolio posting sets).
  const automationEnabled = blob.automationEnabled ?? true;
  const { rules, state } = automationInputs(blob, month);
  const { pending, immediate } = planMonthlyRun(rules, state, month, automationEnabled);
  if (immediate.length) applyPostings(blob, immediate, new Set(immediate.map((p) => p.rule.id)), month);

  // 4. A buffer builder removes itself once the buffer reaches its target.
  const done = bufferBuilderIdsToRemove(blob.savings ?? [], blob.assets.bufferAccount);
  if (done.length) blob.savings = (blob.savings ?? []).filter((s) => !done.includes(s.id));

  // 5. This month's snapshots, from the balances after the postings.
  const snapshotsSaved: string[] = [];
  const nw = netWorthSnapshotValue(blob.assets, blob.debts ?? []);
  if (blob.netWorthHistory?.[month] !== nw) {
    blob.netWorthHistory = { ...blob.netWorthHistory, [month]: nw };
    snapshotsSaved.push(`netWorthHistory.${month}`);
  }
  const snap = liveBalanceSnapshot({
    assets: blob.assets,
    loan: blob.loan,
    pension: pensionView(blob),
    // The app always stores both; an older blob without them keeps them absent.
    homeowner: blob.homeowner!,
    transition: blob.transition!,
    housingMode: blob.housingMode ?? 'first_buyer',
    debts: blob.debts ?? [],
    fixedExpenses: blob.fixedExpenses ?? [],
    savings: blob.savings ?? [],
    savingsTargetPercent: blob.savingsTargetPercent ?? 20,
    growthReturnRate: blob.growthReturnRate ?? 7,
    houseGrowthRate: blob.houseGrowthRate ?? 3,
    categoryBudgets: blob.categoryBudgets ?? {},
  }, month);
  const stored = blob.balanceSnapshots?.[month];
  if (!stored || stableStringify(stored) !== stableStringify(snap)) {
    blob.balanceSnapshots = { ...blob.balanceSnapshots, [month]: snap };
    snapshotsSaved.push(`balanceSnapshots.${month}`);
  }

  return {
    changes: changedKeys(before, blob),
    summary: {
      month,
      automationEnabled,
      departedStampsPruned: pruned !== departed,
      rowsCategorized,
      postings: summarize(immediate, state),
      bufferBuildersRemoved: done,
      snapshotsSaved,
      pendingQuestions: { catchUps: pending.map(toQuestion), gainReview: pendingGainReview(blob.assets) },
    },
  };
}

/** The questions the app would ask now: catch-ups, and an unanswered gain review. */
export function pendingQuestions(blob: ExportPayload, month: string): PendingQuestions {
  const automationEnabled = blob.automationEnabled ?? true;
  const { rules, state } = automationInputs(blob, month);
  return {
    catchUps: planMonthlyRun(rules, state, month, automationEnabled).pending.map(toQuestion),
    gainReview: pendingGainReview(blob.assets),
  };
}

/**
 * Whether run_monthly_work would change something, and why. A snapshot counts
 * only when this month has none: the app rewrites it whenever a balance moves,
 * so a stored one that differs in shape is not a reason to run.
 */
export function monthlyWorkDue(blob: ExportPayload, month: string): { due: boolean; reasons: string[] } {
  const { summary, changes } = runMonthlyWork(structuredClone(blob), month);
  const reasons: string[] = [];
  if (summary.rowsCategorized) reasons.push(`${summary.rowsCategorized} bank row(s) to categorize`);
  if (summary.postings.length) reasons.push(`${summary.postings.length} automatic transfer(s) due for ${month}`);
  // A posting that moves nothing (a 'myShare' mortgage month at a 0 % share) still stamps its rule.
  else if (changes.some((c) => c.field === 'fixedExpenses' || c.field === 'savings' || c.field === 'pension')) {
    reasons.push(`automation stamps to update for ${month}`);
  }
  if (summary.departedStampsPruned) reasons.push('old paydown stamps to clean up');
  if (summary.bufferBuildersRemoved.length) reasons.push('a buffer builder reached its target');
  if (blob.netWorthHistory?.[month] === undefined) reasons.push(`no net-worth snapshot for ${month}`);
  if (blob.balanceSnapshots?.[month] === undefined) reasons.push(`no balance snapshot for ${month}`);
  const q = summary.pendingQuestions;
  if (q.catchUps.length) reasons.push(`${q.catchUps.length} catch-up question(s) wait for an answer`);
  if (q.gainReview) reasons.push('the portfolio gain waits for a review');
  return { due: reasons.length > 0, reasons };
}

/**
 * Answer catch-up questions as the app's prompt does: 'all' posts every due
 * month (confirm), 'one' posts only the latest month (decline). Either way the
 * rule is then stamped with this month, so the skipped months don't ask again.
 * Several rules are answered one after another, each from the balances the
 * previous answer left, as clicking through the prompts does.
 */
export function answerCatchUp(
  blob: ExportPayload,
  args: { ruleId?: string; all?: boolean; choice: 'all' | 'one' },
  month: string,
): { changes: FieldChange[]; answered: PostingSummary[] } {
  if ((args.ruleId === undefined) === !args.all) throw new Error('give either ruleId or all: true');
  const automationEnabled = blob.automationEnabled ?? true;
  if (!automationEnabled) throw new Error('automation is off, so there is nothing to catch up');
  const first = automationInputs(blob, month);
  const run = planMonthlyRun(first.rules, first.state, month, true);
  // The app posts the one-month rules on open, before any prompt is answered.
  if (run.immediate.length) throw new Error('this month\'s automatic transfers have not run yet: call run_monthly_work first');
  const ids = args.all ? run.pending.map((p) => p.expenseId) : [args.ruleId!];
  if (ids.length === 0) throw new Error('no catch-up question waits for an answer');
  for (const id of ids) {
    if (!run.pending.some((p) => p.expenseId === id)) throw new Error(`no catch-up question waits for rule "${id}" (see get_pending_questions)`);
  }
  const before = structuredClone(blob);
  const answered: PostingSummary[] = [];
  for (const id of ids) {
    const { rules, state } = automationInputs(blob, month);
    const posting = catchupPosting(rules, state, month, id, args.choice);
    applyPostings(blob, posting ? [posting] : [], new Set([id]), month);
    if (posting) answered.push(...summarize([posting], state));
  }
  return { changes: changedKeys(before, blob), answered };
}
