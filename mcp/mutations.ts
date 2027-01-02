// Pure mutation builders — the entire write surface, isolated from MCP/HTTP so the
// data-safety test fleet can exercise them exhaustively without a server.
//
// CONTRACT for every builder: it receives a blob it is free to mutate in place
// (the caller passes a clone), touches EXACTLY ONE top-level key, and returns the
// before/after diff. It must never drop or reshape any other field. The tests
// enforce that "everything else is byte-identical" invariant.
//
// Two documented exceptions, both mirroring what the app itself does:
// - deleteTransaction on a bank-imported (`eb-`) row also appends the id to
//   `deletedBankIds`, or the server's reconcileBankTransactions re-adds it,
//   and its fingerprint to `deletedBankTombstones`.
// - updateAsset on houseValue also mirrors it into `transition`, and houseDebt
//   stamps its month on `homeowner` (when present), as FinanceContext.updateAsset
//   does.
// - deleteFixedExpense on a paydown expense that another expense on the same
//   loan hasn't caught up with also records its stamp in
//   `assets.departedPaydowns`, as FinanceContext's setFixedExpenses does, so
//   the months it paid aren't charged interest again. updateFixedExpense does
//   the same when an expense's loan link is cleared or moved.
// - setSavingsMonthOverride on the current month corrects the balances (in
//   `assets`) and `postedAmount` (in `savings`) of transfers that already
//   posted, as FinanceContext.setSavingsMonthOverride does.
// - addJob with an initial salary also adds it to `salaries`; deleteJob also
//   removes the job's salary, bonus, overtime and hours rows and updates the
//   OTP record and job link in `pension`, as FinanceContext.removeJob does.
// - updateBonus, deleteBonus, updateOvertime and deleteOvertime first make an
//   OTP record of older data (one total per year) per row in `pension`, as
//   FinanceContext's bonus and overtime writers do.
// - setPayslip also sets the month's `monthlyIncomes` override to the net pay,
//   as the payslip import does.
// - setCoOwners also rewrites the co-owners stored in `balanceSnapshots`, as
//   FinanceContext.setCoOwners does, so history shows the share in force each month.
// - setHousingMode to an owner mode also dates the mortgage balance on
//   `homeowner` when it has no date, as FinanceContext.changeHousingMode does.
// - clearHistory empties both `netWorthHistory` and `balanceSnapshots` (all but
//   the current month), as FinanceContext.clearHistory does.
// - createPlanTransfers and syncPlanAmounts write both `savings` and
//   `fixedExpenses`, as the savings plan panel's two buttons do.
// - updateAssumptions and updateSettings write one top-level key per field
//   (the Settings page keeps each as its own value).
// - The "restore defaults" arguments also take the restored paths out of
//   `touched`, as the pages' buttons do. updatePension and the holdings import
//   stamp the balances they set there, as the app does.
// - updateEmployerCost writes `employerCostConfig`, `billingConfig` and
//   `employerSalaryOverride`, the three slices the employer-cost page writes;
//   a solve-for switch freezes the solved value into one of them, as the page does.
// - The monthly work (mcp/monthlyWork.ts) writes every slice the app's
//   open-time effects write; it lives there, not here.
//
// The company-model builders store `companyModel` whole and sanitized (the
// default model when none was stored, as the app shows it). Their diff lists
// every value that changed, side effects included (your group moving to another
// delivery group, applied levers).

import { isLinkedCard } from '../src/lib/cardBills';
import type {
  ExportPayload,
  Goal,
  FixedExpense,
  DailyTransaction,
  SavingsAccount,
  BufferEarmark,
  Debt,
  DebtType,
  Assets,
  LoanData,
  JobEntry,
  SalaryEntry,
  SalaryChangeType,
  BilledHoursEntry,
  BonusEntry,
  BonusType,
  OvertimeEntry,
  HoursSnapshot,
  MonthlyPayslip,
  Pension,
  Saving,
  SavingMode,
  SavingDestinationKind,
  ExpenseDestinationKind,
  AllocationDestinationKind,
  BalanceSnapshot,
  HousingMode,
  TransitionData,
} from '../src/context/FinanceContext';
import { diff, type FieldChange } from './util';
import { birthYearFrom, type CivilStatus, type RiskProfile, type IncomeStability } from '../src/lib/profile';
import { clearPaymentUnknown, keepSerialPrincipal } from '../src/lib/debt';
import { currentMortgage } from '../src/lib/existingMortgage';
import { shareEnvelopeRollover } from '../src/lib/envelopes';
import { osloMonthKey, addMonthsKey } from '../src/lib/date';
import {
  resolveSavingsAmounts, resolveSavingsForMonth, savingsBase, percentOfSavingsBase, draftSavingsRows, savingsForMonth,
} from '../src/lib/savingsRate';
import {
  sizeAllocation, buildActivation, allocationSyncPlan, committedByDestination, creatableRows, type AllocationSyncChange,
} from '../src/lib/allocationSync';
import { planPaydownTotal, allocationTargetOptions, destinationKey, type SavingsAllocation } from '../src/lib/savingsAllocation';
import { markGainReview } from '../src/lib/gainReview';
import { bsuDepositedAfterPosting } from '../src/lib/bsu';
import { depositsAfterTransfer, portfolioAccount, portfolioAccountFields, type PortfolioAccountType } from '../src/lib/holdings/askRoom';
import { sanitizeHoldings } from '../src/lib/holdings/model';
import { isOutlay, resolveSegment, type TransactionSegment } from '../src/lib/segments';
import {
  applyOutlayRule, applyPayslipRefunds, claimHandRefunds, clearOutlayRefund, hasClaim, linkableAmount, payslipPayDate, isOpenOutlay, markOutlaysRefunded as markRefunded, outlayRemainder, settleOutlays, suggestedPartialRefund, undoLatestRefund, outlayBackApplySince, outlayRuleTargets,
  type PayslipRefundResult,
} from '../src/lib/outlays';
import { isValidTermParts, yearsFromParts } from '../src/lib/loanTerm';
import { loanYear } from '../src/lib/loanYear';
import { withNotifiedRate } from '../src/lib/notifiedRate';
import { sanitizeRateHistory, withDebtRateChange, withRateChange, type PastRate } from '../src/lib/rateHistory';
import type { LoanType } from '../src/lib/calculations';
import { ownershipShares, rewriteSnapshotCoOwners, sanitizeCoOwners, snapshotCoOwners, validateCoOwners, type CoOwnerError } from '../src/lib/ownership';
import { currentResidence } from '../src/lib/property';
import { addDeletedBankTombstones } from '../src/lib/bankDedup';
import { parseAccountNumber } from '../src/lib/transfers';
import {
  followedAmount, followersAfterLoanChange,
  recordDepartedPaydowns,
  paydownStampOnSave,
  computeAutomationPostings,
  type AutomationRule,
  type AutomationState,
  type PlanPaydownContext,
} from '../src/lib/automation';
import {
  sanitizeCompanyModel,
  quickReplacesHandEdits,
  ensureDeliverySelf,
  applyLevers,
  onCommission,
  calcCompany,
  NEUTRAL_LEVERS,
  DEFAULT_RESALE_MARKUP_PCT,
  type CompanyModel,
  type CompanyContext,
  type CompanyGroup,
  type CompanyGroupKind,
  type CompanyPayType,
  type CommissionCovers,
  type CompanyCostLine,
  type CostLinePer,
  type CompanyLevers,
  type CompanyOwner,
} from '../src/lib/company/companyCost';
import type { StoredCashFields } from '../src/lib/company/companyCashFields';
import { DEFAULT_HIRE, type CompanyHire } from '../src/lib/company/companyHire';
import type { CompanyClientLoss } from '../src/lib/company/companyClientLoss';
import { chooseScenario, type CompanyScenarioKey } from '../src/lib/company/companyScenarios';
import {
  markQuickEdited,
  clearAccountsFit,
  buildModelFromAnswers,
  sanitizeQuickAnswers,
  QUICK_DEFAULTS,
  type QuickAnswers,
  type QuickGuessKey,
} from '../src/lib/company/companySetup';
import type { StyrkCode } from '../src/lib/marketWage';
import { sanitizeAccounts, type CompanyAccounts } from '../src/lib/company/companyAccounts';
import { fitModelToAccounts, type CalibrateFailure } from '../src/lib/company/companyCalibrate';
import { translations } from '../src/i18n/translations';
import { isValidYearMonth, isValidYearMonthDay } from '../src/lib/validators';
import { pensionAfterJobRemoved, pensionBeforePayChange, changeOtpScheme, switchAutoPostOn } from '../src/lib/pensionAccrual';
import { otpAnnualContribution, otpPayBasis, otpSchemeFor, otpYearBase, type OtpBaseScheme } from '../src/lib/pension';
import { ipsMaxDeduction, taxYearNow } from '../src/lib/norwegianTax';
import { givesHolidayPay, splitJobRows } from '../src/lib/salary';
import {
  DEFAULT_PENSION, DEFAULT_HOMEOWNER, DEFAULT_TRANSITION, DEFAULT_GROWTH_RATES, DEFAULT_SAVINGS_TARGET_PCT, loadedState,
  DEFAULT_TAX_RATES,
} from '../src/lib/appDefaults';
import { touchPaths, untouchPaths } from '../src/lib/provenance';
import { readForeignPensions, type ForeignPension } from '../src/lib/foreignPension';
import { DEFAULT_CAPACITY_OVERRIDES, type CapacityOverrides } from '../src/lib/capacityOverrides';
import {
  borrowedSnapshotBase, nearestSnapshot, snapshotBalances, assumptionsToSave, buildManualSnapshot, type SnapshotBalances,
} from '../src/lib/snapshots';
import { netWorthFromSnapshot } from '../src/lib/netWorth';
import { parseTableNumber, sanitizeTaxCard, type TaxCard, type PayPeriod } from '../src/lib/forskuddstrekk';
import type { Region } from '../src/lib/norwegianTax';
import type { Language } from '../src/i18n/translations';
import {
  DEFAULT_EMPLOYER_COST_CONFIG, DEFAULT_BILLING_CONFIG, type EmployerCostConfig, type BillingRateConfig, type SolveFor,
} from '../src/lib/employerCost';
import { DEFAULT_FORECAST_ASSUMPTIONS, type ForecastAssumptions, type ForecastScenario } from '../src/lib/forecastProjection';

// The app's own category list, so every category the UI offers is writable here.
export { CATEGORY_KEYS, type CategoryKey } from '../src/lib/categories';
import type { CategoryKey } from '../src/lib/categories';

export type GoalSource = Goal['source'];
export type ExpenseType = NonNullable<FixedExpense['type']>;

export const GOAL_SOURCES: readonly GoalSource[] = [
  'manual', 'bsu', 'savings', 'savingsAccount', 'totalEquity', 'portfolio', 'bufferAccount',
];
export const EXPENSE_TYPES: readonly ExpenseType[] = ['fixed', 'variable', 'subscription', 'insurance'];

/** The scalar assumption fields edit_settings action update_assumptions may touch. */
export const ASSUMPTION_KEYS = [
  'savingsTargetPercent', 'growthReturnRate', 'houseGrowthRate', 'cashGrowthRate', 'cryptoGrowthRate',
] as const;
export type AssumptionKey = (typeof ASSUMPTION_KEYS)[number];

export function setCategoryBudget(
  blob: ExportPayload,
  args: { category: CategoryKey; amount: number },
): FieldChange[] {
  const budgets = { ...(blob.categoryBudgets ?? {}) };
  const before = budgets[args.category] ?? 0;
  if (args.amount > 0) budgets[args.category] = args.amount;
  else delete budgets[args.category];
  blob.categoryBudgets = budgets;
  return [diff(`categoryBudgets.${args.category}`, before, args.amount)];
}

/** The goal dialog's fields; null (or '') clears deadline and notes. */
export interface GoalFields {
  name?: string;
  target?: number;
  source?: GoalSource;
  /** The linked savings account, for source "savingsAccount". */
  savingsAccountId?: string;
  /** The current amount, for source "manual". */
  manualCurrent?: number;
  deadline?: string | null;
  notes?: string | null;
}

/**
 * Build the goal the dialog (GoalsSection) saves from `prev` and the given
 * fields. Like the dialog it stores manualCurrent only for a manual goal (0 when
 * none was given) and savingsAccountId only for an account goal, trims the name
 * and notes, and drops an empty deadline or notes. A used BSU is offered only to
 * a goal that already tracks it.
 */
function buildGoal(blob: ExportPayload, id: string, prev: Goal | undefined, f: GoalFields): Goal {
  const name = (f.name ?? prev?.name ?? '').trim();
  if (!name) throw new Error('name must not be blank');
  const target = f.target ?? prev?.target ?? 0;
  if (!Number.isFinite(target) || target < 0) throw new Error('target must be 0 or more');
  const source = f.source ?? prev?.source ?? 'manual';
  if (source === 'bsu' && blob.assets.bsuUsed && prev?.source !== 'bsu') {
    throw new Error('the BSU is used (closed), so a goal cannot start tracking it');
  }
  if (f.manualCurrent !== undefined && source !== 'manual') throw new Error('manualCurrent is only for source "manual"');
  if (f.savingsAccountId !== undefined && source !== 'savingsAccount') throw new Error('savingsAccountId is only for source "savingsAccount"');
  let savingsAccountId: string | undefined;
  if (source === 'savingsAccount') {
    savingsAccountId = f.savingsAccountId ?? (prev?.source === 'savingsAccount' ? prev.savingsAccountId : undefined);
    if (!savingsAccountId) throw new Error('source "savingsAccount" needs savingsAccountId');
    const changed = f.savingsAccountId !== undefined || prev?.source !== 'savingsAccount';
    if (changed && !(blob.assets.savingsAccounts ?? []).some((a) => a.id === savingsAccountId)) {
      throw new Error(`no savings account with id "${savingsAccountId}"`);
    }
  }
  const manualCurrent = f.manualCurrent ?? prev?.manualCurrent ?? 0;
  if (source === 'manual' && (!Number.isFinite(manualCurrent) || manualCurrent < 0)) throw new Error('manualCurrent must be 0 or more');
  const deadline = f.deadline === undefined ? prev?.deadline : f.deadline || undefined;
  if (deadline !== undefined && !isValidYearMonth(deadline)) throw new Error("deadline must be 'YYYY-MM'");
  const notes = (f.notes === undefined ? prev?.notes : f.notes ?? undefined)?.trim() || undefined;
  return {
    id,
    name,
    target,
    source,
    ...(savingsAccountId ? { savingsAccountId } : {}),
    ...(source === 'manual' ? { manualCurrent } : {}),
    ...(deadline ? { deadline } : {}),
    ...(notes ? { notes } : {}),
  };
}

export function addGoal(
  blob: ExportPayload,
  // The caller supplies the id (crypto.randomUUID) so this stays deterministic in tests.
  args: GoalFields & { id: string; name: string; target: number },
): FieldChange[] {
  const { id, ...fields } = args;
  const goal = buildGoal(blob, id, undefined, fields);
  blob.goals = [...(blob.goals ?? []), goal];
  return [diff(`goals[${goal.id}]`, null, goal)];
}

export function updateGoal(blob: ExportPayload, args: GoalFields & { id: string }): FieldChange[] {
  const { id, ...fields } = args;
  // Replace the target element with a new object; never mutate the shared array's
  // element in place, so a caller's pre-mutation snapshot stays valid.
  const goals = [...(blob.goals ?? [])];
  const idx = goals.findIndex((g) => g.id === id);
  if (idx === -1) throw new Error(`no goal with id "${id}"`);
  if (Object.values(fields).every((v) => v === undefined)) throw new Error('no goal fields provided');
  const before = goals[idx];
  const after = buildGoal(blob, id, before, fields);
  goals[idx] = after;
  blob.goals = goals;
  return rowChanges('goals', id, before, after);
}

export const EXPENSE_DESTINATIONS: readonly ExpenseDestinationKind[] = ['mortgage', 'debt'];
export type MortgagePaymentScope = NonNullable<FixedExpense['mortgagePaymentScope']>;

/** The fields that tie a fixed expense to its transactions and to a loan. */
export interface ExpenseLinkFields {
  /** Merchant/text pattern; null or blank clears it. */
  match?: string | null;
  /** The loan this expense pays down; null clears the link. */
  destinationKind?: ExpenseDestinationKind | null;
  debtId?: string;
  mortgagePaymentScope?: MortgagePaymentScope;
  automationPaused?: boolean;
  /** The amount follows the serial loan the expense pays; false = a fixed amount. */
  followsLoan?: boolean;
  /** Envelope rollover ("Overfør ubrukt"); false clears it. */
  rollover?: boolean;
}

/** Set `key` on a row, or remove it when the value is undefined (no undefined in the blob). */
export function setOpt<T extends object, K extends keyof T>(row: T, key: K, value: T[K] | undefined): void {
  if (value === undefined) delete row[key];
  else row[key] = value;
}

/** Every top-level field of a row that differs between before and after. */
export function rowChanges<T extends object>(path: string, id: string, before: T, after: T): FieldChange[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])] as (keyof T)[];
  return keys
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => diff(`${path}[${id}].${String(k)}`, before[k] ?? null, after[k] ?? null));
}

/**
 * Apply the loan-link fields to `next` as ExpenseDialog's submit does. The
 * automation stamp comes from paydownStampOnSave: a new loan, or a resume from
 * a pause, stamps the current month without paying, so the first move is next
 * month and no month the balance already includes is posted again.
 */
function applyExpenseLink(
  blob: ExportPayload,
  prev: FixedExpense | undefined,
  next: FixedExpense,
  args: ExpenseLinkFields,
  monthKey: string,
): void {
  if (args.match !== undefined) setOpt(next, 'match', args.match?.trim() || undefined);
  if (args.rollover !== undefined) setOpt(next, 'rollover', args.rollover || undefined);
  // Rollover belongs to an envelope, as the dialog offers it only with a category or match.
  if (next.rollover && !next.category && !next.match) {
    if (args.rollover) throw new Error('rollover needs a category or match (an envelope)');
    delete next.rollover;
  }
  const linkGiven = args.destinationKind !== undefined || args.debtId !== undefined
    || args.mortgagePaymentScope !== undefined || args.automationPaused !== undefined || args.followsLoan !== undefined;
  if (!linkGiven) {
    if (prev?.followsLoan && next.amount !== prev.amount) throw new Error('the amount follows the serial loan: set followsLoan to false to give a fixed amount');
    return;
  }

  let kind = prev?.destinationKind;
  let debtId = prev?.debtId;
  if (args.destinationKind !== undefined) {
    kind = args.destinationKind ?? undefined;
    if (kind === 'debt' && !args.debtId) throw new Error('debtId is required when destinationKind is "debt"');
    if (kind !== 'debt' && args.debtId !== undefined) throw new Error('debtId needs destinationKind "debt"');
    debtId = kind === 'debt' ? args.debtId : undefined;
  } else if (args.debtId !== undefined) {
    if (kind !== 'debt') throw new Error('debtId needs destinationKind "debt"');
    debtId = args.debtId;
  }
  if (kind !== prev?.destinationKind || debtId !== prev?.debtId) {
    // The loans the dialog offers: the mortgage outside first-buyer mode, and every debt.
    if (kind === 'mortgage' && (blob.housingMode ?? 'first_buyer') === 'first_buyer') {
      throw new Error('there is no mortgage to pay down while housingMode is "first_buyer"');
    }
    if (kind === 'debt' && !(blob.debts ?? []).some((d) => d.id === debtId)) throw new Error(`no debt with id "${debtId}"`);
  }
  if (!kind && args.automationPaused !== undefined) throw new Error('automationPaused needs a destinationKind');
  if (args.mortgagePaymentScope !== undefined && kind !== 'mortgage') {
    throw new Error('mortgagePaymentScope needs destinationKind "mortgage"');
  }

  const paused = kind ? (args.automationPaused ?? !!prev?.automationPaused) : false;
  // The dialog offers the scope only while co-owners carry part of the loan;
  // without them it keeps whatever the expense had.
  const scopeShown = ownershipShares(blob.assets).debt < 1;
  const scope = kind !== 'mortgage' ? undefined
    : scopeShown ? (args.mortgagePaymentScope ?? prev?.mortgagePaymentScope) : prev?.mortgagePaymentScope;
  const stamp = paydownStampOnSave(
    prev, { destinationKind: kind, debtId, automationPaused: paused || undefined }, monthKey, blob.fixedExpenses ?? [],
  );
  setOpt(next, 'destinationKind', kind);
  setOpt(next, 'debtId', debtId);
  // 'whole' is the default and is stored as absent, as the dialog does.
  setOpt(next, 'mortgagePaymentScope', scope === 'myShare' ? 'myShare' : undefined);
  setOpt(next, 'automationPaused', paused || undefined);
  setOpt(next, 'lastPostedMonth', stamp.lastPostedMonth);
  setOpt(next, 'uncoveredMonths', stamp.uncoveredMonths);
  setOpt(next, 'moved', stamp.moved);
  setOpt(next, 'movedCharged', stamp.movedCharged);
  applyFollowsLoan(blob, prev, next, args, monthKey);
}

/** The dialog's "Følger serielånet": the amount is the loan's payment, worked out here and at
 *  each posting. It stays while the expense stays on the loan, and only one expense per loan has it. */
function applyFollowsLoan(blob: ExportPayload, prev: FixedExpense | undefined, next: FixedExpense, args: ExpenseLinkFields, monthKey: string): void {
  const sameLoan = prev?.destinationKind === next.destinationKind && prev?.debtId === next.debtId;
  const wanted = args.followsLoan ?? (sameLoan && prev?.followsLoan === true);
  const amount = wanted
    ? followedAmount(next, currentMortgage(blob.housingMode, blob.assets, blob.homeowner, blob.transition, monthKey), blob.debts ?? [], ownershipShares(blob.assets, monthKey).debt) : undefined;
  if (args.followsLoan) {
    if (amount === undefined) throw new Error('followsLoan needs a destinationKind whose loan has loanType "serial"');
    if ((blob.fixedExpenses ?? []).some((e) => e.id !== next.id && e.followsLoan
      && e.destinationKind === next.destinationKind && e.debtId === next.debtId)) throw new Error('another fixed expense already follows this loan');
  }
  const follows = amount !== undefined;
  // Already following: the amount is this month's, as posted.
  const kept = follows && sameLoan && prev?.followsLoan && prev.mortgagePaymentScope === next.mortgagePaymentScope;
  if (follows && prev && next.amount !== prev.amount) throw new Error('the amount follows the serial loan: set followsLoan to false to give a fixed amount');
  if (follows && !kept) next.amount = amount;
  setOpt(next, 'followsLoan', follows || undefined);
}

/** Store the expenses a changed loan gave new amounts or a stopped `followsLoan`. */
export function setFollowers(blob: ExportPayload, next: FixedExpense[]): FieldChange[] {
  const before = blob.fixedExpenses ?? [];
  if (next === before || !blob.fixedExpenses) return [];
  blob.fixedExpenses = next;
  return next.flatMap((e, i) => (e === before[i] ? [] : rowChanges('fixedExpenses', e.id, before[i], e)));
}

/** The other expenses of a shared category envelope whose rollover switch followed `id`. */
function pushSharedRolloverChanges(changes: FieldChange[], before: FixedExpense[], after: FixedExpense[], id: string): void {
  const byId = new Map(before.map((e) => [e.id, e]));
  for (const e of after) {
    const prev = byId.get(e.id);
    if (e.id !== id && prev && prev !== e) changes.push(...rowChanges('fixedExpenses', e.id, prev, e));
  }
}

/** A fixed expense amount must be above 0, as ExpenseDialog requires. */
function requirePositiveAmount(amount: number): number {
  if (!(amount > 0)) throw new Error('amount must be above 0');
  return amount;
}

export function addFixedExpense(
  blob: ExportPayload,
  args: { id: string; name: string; amount?: number; type?: ExpenseType; category?: CategoryKey } & ExpenseLinkFields,
  monthKey = osloMonthKey(),
): FieldChange[] {
  if (args.followsLoan && args.amount !== undefined) throw new Error('leave out amount with followsLoan: it is worked out from the loan');
  if (!args.followsLoan && args.amount === undefined) throw new Error('amount is required');
  const expense: FixedExpense = {
    id: args.id,
    name: args.name,
    amount: args.followsLoan ? 0 : requirePositiveAmount(args.amount!),
    ...(args.type ? { type: args.type } : {}),
    ...(args.category ? { category: args.category } : {}),
  };
  applyExpenseLink(blob, undefined, expense, args, monthKey);
  const before = blob.fixedExpenses ?? [];
  blob.fixedExpenses = shareEnvelopeRollover([...before, expense], expense.id);
  const changes = [diff(`fixedExpenses[${expense.id}]`, null, expense)];
  pushSharedRolloverChanges(changes, before, blob.fixedExpenses, expense.id);
  return changes;
}

/** What tells a plan paydown from a regular instalment when one leaves its loan. */
const planPaydownContext = (blob: ExportPayload): PlanPaydownContext => ({
  allocations: blob.savingsAllocations, debts: blob.debts, housingMode: blob.housingMode ?? 'first_buyer',
});

/**
 * Change an expense as the edit dialog does. category/match null clears them;
 * destinationKind null clears the loan link. A changed loan link restamps the
 * automation (see applyExpenseLink), and an expense that leaves a loan keeps its
 * stamp in `assets.departedPaydowns`, as FinanceContext's setter does.
 */
export function updateFixedExpense(
  blob: ExportPayload,
  args: {
    id: string; name?: string; amount?: number; type?: ExpenseType; category?: CategoryKey | null;
  } & ExpenseLinkFields,
  monthKey = osloMonthKey(),
): FieldChange[] {
  const { id } = args;
  const prevList = blob.fixedExpenses ?? [];
  const expenses = [...prevList];
  const idx = expenses.findIndex((e) => e.id === id);
  if (idx === -1) throw new Error(`no fixed expense with id "${id}"`);
  const before = expenses[idx];
  const after: FixedExpense = { ...before };
  if (args.name !== undefined) after.name = args.name;
  if (args.amount !== undefined) after.amount = requirePositiveAmount(args.amount);
  if (args.type !== undefined) after.type = args.type;
  if (args.category !== undefined) setOpt(after, 'category', args.category ?? undefined);
  applyExpenseLink(blob, before, after, args, monthKey);
  expenses[idx] = after;
  blob.fixedExpenses = shareEnvelopeRollover(expenses, id);
  const changes = rowChanges('fixedExpenses', id, before, after);
  pushSharedRolloverChanges(changes, prevList, blob.fixedExpenses, id);
  const departedBefore = blob.assets.departedPaydowns;
  const departedAfter = recordDepartedPaydowns(departedBefore, prevList, expenses, planPaydownContext(blob));
  if (departedAfter !== departedBefore) {
    blob.assets = { ...blob.assets, departedPaydowns: departedAfter };
    changes.push(diff('assets.departedPaydowns', departedBefore ?? null, departedAfter));
  }
  return changes;
}

export function setAiContext(blob: ExportPayload, args: { text: string }): FieldChange[] {
  const before = blob.aiContext ?? '';
  blob.aiContext = args.text;
  return [diff('aiContext', before, args.text)];
}

/**
 * Update the user profile. Only provided fields change; a null risk profile or
 * income stability clears it (back to medium / stable), and null in a spouse
 * field clears that one (src/lib/spouse.ts). A birth date also writes
 * its year through to `pension.birthYear`, as the app's updateProfile does (the
 * profile is the single source for it), so pension and BSU math see the age.
 * That second key is a documented exception to the one-key contract.
 */
export function setProfile(
  blob: ExportPayload,
  fields: {
    name?: string;
    birthDate?: string;
    riskProfile?: RiskProfile | null;
    incomeStability?: IncomeStability | null;
    civilStatus?: CivilStatus;
    spouseNetWealth?: number | null;
    interestSharePct?: number | null;
  },
): FieldChange[] {
  const before = blob.profile ?? {};
  const after = { ...before };
  const changes: FieldChange[] = [];
  if (fields.name !== undefined) { changes.push(diff('profile.name', before.name, fields.name)); after.name = fields.name; }
  if (fields.birthDate !== undefined) { changes.push(diff('profile.birthDate', before.birthDate, fields.birthDate)); after.birthDate = fields.birthDate; }
  // null clears the field, so the advice falls back to medium / stable.
  if (fields.riskProfile !== undefined) {
    changes.push(diff('profile.riskProfile', before.riskProfile, fields.riskProfile ?? undefined));
    if (fields.riskProfile === null) delete after.riskProfile; else after.riskProfile = fields.riskProfile;
  }
  if (fields.incomeStability !== undefined) {
    changes.push(diff('profile.incomeStability', before.incomeStability, fields.incomeStability ?? undefined));
    if (fields.incomeStability === null) delete after.incomeStability; else after.incomeStability = fields.incomeStability;
  }
  if (fields.civilStatus !== undefined) {
    changes.push(diff('profile.civilStatus', before.civilStatus, fields.civilStatus));
    after.civilStatus = fields.civilStatus;
  }
  for (const key of ['spouseNetWealth', 'interestSharePct'] as const) {
    const v = fields[key];
    if (v === undefined) continue;
    // The page has these fields only for a married user, so a value for a single one would do nothing.
    if (v !== null && after.civilStatus !== 'married') throw new Error(`${key} only counts for a married user: set civilStatus "married" too`);
    changes.push(diff(`profile.${key}`, before[key], v ?? undefined));
    if (v === null) delete after[key]; else after[key] = v;
  }
  if (changes.length === 0) throw new Error('no profile fields provided');
  blob.profile = after;
  const year = fields.birthDate !== undefined ? birthYearFrom(fields.birthDate) : 0;
  if (year && blob.pension && blob.pension.birthYear !== year) {
    changes.push(diff('pension.birthYear', blob.pension.birthYear, year));
    blob.pension = { ...blob.pension, birthYear: year };
  }
  return changes;
}

/**
 * Take the paths out of the set the user has set or confirmed, as the pages'
 * "restore defaults" buttons do: a restored value is a default again.
 */
function untouch(blob: ExportPayload, paths: readonly string[]): FieldChange[] {
  const before = blob.touched ?? {};
  const changes = paths.filter((p) => p in before).map((p) => diff(`touched.${p}`, before[p], null));
  if (changes.length > 0) blob.touched = untouchPaths(before, paths);
  return changes;
}

/**
 * Stamp the paths with `month` as set or confirmed by the user, as the app does
 * for a balance the user enters. Payslip imports read the OTP balance's month.
 */
export function confirmPaths(blob: ExportPayload, paths: readonly string[], month: string): FieldChange[] {
  const before = blob.touched ?? {};
  const changes = paths.filter((p) => before[p] !== month).map((p) => diff(`touched.${p}`, before[p] ?? null, month));
  if (changes.length > 0) blob.touched = touchPaths(before, paths, month);
  return changes;
}

/** The Settings page's slider range for each assumption, and its "restore defaults" value. */
export const ASSUMPTION_RANGES = {
  savingsTargetPercent: [0, 100],
  growthReturnRate: [0, 30],
  houseGrowthRate: [0, 20],
  cashGrowthRate: [0, 15],
  cryptoGrowthRate: [0, 100],
} as const satisfies Record<AssumptionKey, readonly [number, number]>;
const ASSUMPTION_DEFAULTS: Record<AssumptionKey, number> = { ...DEFAULT_GROWTH_RATES, savingsTargetPercent: DEFAULT_SAVINGS_TARGET_PCT };

/**
 * The Settings page's "Growth & savings" card. Only given fields change, in the
 * card's ranges. restoreDefaults is the card's "restore defaults" button: every
 * growth rate and the savings target go back to the default. Each field is its
 * own top-level key.
 */
export function updateAssumptions(
  blob: ExportPayload,
  fields: Partial<Record<AssumptionKey, number>> & { restoreDefaults?: boolean },
): FieldChange[] {
  const given = ASSUMPTION_KEYS.filter((k) => fields[k] !== undefined);
  if (fields.restoreDefaults && given.length > 0) throw new Error(`restoreDefaults sets ${given.join(', ')} to the default; do not also give them`);
  if (!fields.restoreDefaults && given.length === 0) throw new Error('no assumption fields provided');
  const changes: FieldChange[] = [];
  for (const key of ASSUMPTION_KEYS) {
    const v = fields.restoreDefaults ? ASSUMPTION_DEFAULTS[key] : fields[key];
    if (v === undefined) continue;
    const [min, max] = ASSUMPTION_RANGES[key];
    if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${key} must be ${min}-${max}`);
    if (blob[key] === v) continue;
    changes.push(diff(key, blob[key], v));
    (blob[key] as unknown) = v;
  }
  if (fields.restoreDefaults) changes.push(...untouch(blob, ASSUMPTION_KEYS));
  return changes;
}

// ── Settings page: region, tax rate, automation, language, currency ─────────

export const REGIONS: readonly Region[] = ['no', 'generic'];
export const LANGUAGES: readonly Language[] = ['nb', 'en'];
export const DISPLAY_CURRENCIES: readonly DisplayCurrency[] = ['NOK', 'USD', 'custom'];
type DisplayCurrency = NonNullable<ExportPayload['displayCurrency']>;
/** The flat tax rate slider (region "generic"): whole percent. */
export const CUSTOM_TAX_RATE_RANGE = [0, 70] as const;
/** Mirrors FinanceContext's DEFAULT_NOK_TO_USD (a .tsx the MCP runtime can't import; a test pins it). */
export const DEFAULT_NOK_TO_USD = 0.093;
/** The custom currency code input's maxLength. */
export const CURRENCY_CODE_MAX = 5;

export interface SettingsFields {
  region?: Region;
  customTaxRatePct?: number;
  /** The flat tax card's "restore defaults" button. */
  restoreCustomTaxRateDefault?: boolean;
  automationEnabled?: boolean;
  lang?: Language;
  displayCurrency?: DisplayCurrency;
  nokToUsd?: number;
  /** The custom currency card's OK button: code and rate, and the display switches to it. */
  customCurrency?: { code: string; rate: number };
}

/**
 * The Settings page's region, flat tax rate, automation switch, language and
 * currency controls. Only given fields change; each is its own top-level key.
 * The flat rate is only shown (and used) in region "generic", so it is refused
 * otherwise. The custom currency sets its code and rate and switches the
 * display to it, as the card's OK button does; "custom" needs a code. Turning
 * automationEnabled on posts nothing by itself: the monthly work then posts
 * the rules due one month and asks a catch-up for the rest, as the app does.
 */
export function updateSettings(blob: ExportPayload, args: SettingsFields): FieldChange[] {
  if (Object.values(args).every((v) => v === undefined)) throw new Error('no settings provided');
  const next: Partial<ExportPayload> = {};
  if (args.region !== undefined) {
    if (!REGIONS.includes(args.region)) throw new Error(`region must be one of ${REGIONS.join(', ')}`);
    next.region = args.region;
  }
  if (args.restoreCustomTaxRateDefault && args.customTaxRatePct !== undefined) throw new Error('restoreCustomTaxRateDefault sets customTaxRatePct to the default; do not also give it');
  const customTaxRatePct = args.restoreCustomTaxRateDefault ? DEFAULT_TAX_RATES.customTaxRatePct : args.customTaxRatePct;
  if (customTaxRatePct !== undefined) {
    const v = customTaxRatePct;
    const [min, max] = CUSTOM_TAX_RATE_RANGE;
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(`customTaxRatePct must be a whole number ${min}-${max}`);
    if ((next.region ?? blob.region ?? 'no') !== 'generic') throw new Error('customTaxRatePct is only used in region "generic"; set region "generic" (in the same call) first');
    next.customTaxRatePct = v;
  }
  if (args.automationEnabled !== undefined) next.automationEnabled = args.automationEnabled;
  if (args.lang !== undefined) {
    if (!LANGUAGES.includes(args.lang)) throw new Error(`lang must be one of ${LANGUAGES.join(', ')}`);
    next.lang = args.lang;
  }
  if (args.nokToUsd !== undefined) {
    if (!Number.isFinite(args.nokToUsd) || args.nokToUsd <= 0) throw new Error('nokToUsd must be above 0');
    next.nokToUsd = args.nokToUsd;
  }
  if (args.customCurrency !== undefined) {
    const code = args.customCurrency.code.trim().toUpperCase();
    const { rate } = args.customCurrency;
    if (!code || code.length > CURRENCY_CODE_MAX) throw new Error(`customCurrency.code must be 1-${CURRENCY_CODE_MAX} characters`);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('customCurrency.rate must be above 0');
    if (args.displayCurrency !== undefined && args.displayCurrency !== 'custom') throw new Error('customCurrency switches the display to it; do not also give another displayCurrency');
    next.customCurrencyCode = code;
    next.customCurrencyRate = rate;
    next.displayCurrency = 'custom';
  }
  if (args.displayCurrency !== undefined) {
    if (!DISPLAY_CURRENCIES.includes(args.displayCurrency)) throw new Error(`displayCurrency must be one of ${DISPLAY_CURRENCIES.join(', ')}`);
    if (args.displayCurrency === 'custom' && !(next.customCurrencyCode ?? blob.customCurrencyCode)) {
      throw new Error('displayCurrency "custom" needs a custom currency: give customCurrency (code and rate)');
    }
    next.displayCurrency = args.displayCurrency;
  }
  const changes: FieldChange[] = [];
  for (const [k, v] of Object.entries(next) as [keyof ExportPayload, unknown][]) {
    if (blob[k] === v) continue;
    changes.push(diff(k, blob[k] ?? null, v));
    (blob[k] as unknown) = v;
  }
  if (args.restoreCustomTaxRateDefault) changes.push(...untouch(blob, ['customTaxRatePct']));
  return changes;
}

// ── Employer-cost page: cost and billing settings, salary override ──────────

/** The employer-cost page's range for each setting ([min, max]; max Infinity = no cap). */
export const EMPLOYER_COST_RANGES = {
  feriepengesatsPct: [0, 16],
  payrollTaxPct: [0, 20],
  overheadAnnual: [0, Infinity],
  overheadPct: [0, 50],
} as const satisfies Record<keyof EmployerCostConfig, readonly [number, number]>;
export const BILLING_RANGES = {
  workHoursPerYear: [0, Infinity],
  utilizationPct: [0, 100],
  targetMarginPct: [0, 95],
  hoursPerDay: [0, Infinity],
} as const satisfies Partial<Record<keyof BillingRateConfig, readonly [number, number]>>;
export const SOLVE_FOR: readonly SolveFor[] = ['rate', 'salary', 'margin'];

export type EmployerCostFields = Partial<EmployerCostConfig> & Partial<Record<keyof typeof BILLING_RANGES, number>> & {
  /** Billable hours per year in place of work hours x utilization; null = derived. */
  billableHoursOverride?: number | null;
  /** What the client is billed per hour; null = not known. */
  billedHourly?: number | null;
  solveFor?: SolveFor;
  /** Gross salary in place of the salary page's; null = follow the salary page. */
  salaryOverride?: number | null;
  restoreDefaults?: boolean;
};

/** The calculator's values today (from derive.employerCost), which a solve-for switch freezes. */
export interface EmployerCostSolved {
  grossAnnual: number;
  hourlyRate: number;
  marginPct: number;
}

/**
 * The employer-cost page's settings. Only given fields change, in the page's
 * ranges. restoreDefaults is the assumptions card's button: both configs go back
 * to the defaults (the salary override stays). A solveFor switch first freezes
 * the value that was solved for, as the page does in Enkel (`solved`, from the
 * stored settings): "rate" stores the hourly rate, "salary" the salary override,
 * "margin" the margin. Then the given fields apply, so a value given in the same
 * call wins. Touches `employerCostConfig`, `billingConfig` and
 * `employerSalaryOverride` (the three slices the page writes).
 */
export function updateEmployerCost(blob: ExportPayload, args: EmployerCostFields, solved: EmployerCostSolved): FieldChange[] {
  const { restoreDefaults, salaryOverride, solveFor, billableHoursOverride, billedHourly } = args;
  if (Object.values(args).every((v) => v === undefined)) throw new Error('no employer-cost settings provided');
  const configKeys = [...Object.keys(EMPLOYER_COST_RANGES), ...Object.keys(BILLING_RANGES), 'billableHoursOverride', 'billedHourly', 'solveFor'];
  const given = configKeys.filter((k) => (args as Record<string, unknown>)[k] !== undefined);
  if (restoreDefaults && given.length > 0) throw new Error(`restoreDefaults sets every cost and billing setting to the default; do not also give ${given.join(', ')}`);

  const curCost: EmployerCostConfig = { ...DEFAULT_EMPLOYER_COST_CONFIG, ...blob.employerCostConfig };
  const curBilling: BillingRateConfig = { ...DEFAULT_BILLING_CONFIG, ...blob.billingConfig };
  const curOverride = blob.employerSalaryOverride ?? null;
  let cost = restoreDefaults ? { ...DEFAULT_EMPLOYER_COST_CONFIG } : { ...curCost };
  let billing = restoreDefaults ? { ...DEFAULT_BILLING_CONFIG } : { ...curBilling };
  let override = curOverride;

  const inRange = (key: string, v: number, [min, max]: readonly [number, number]) => {
    if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${key} must be ${max === Infinity ? `${min} or more` : `${min}-${max}`}`);
    return v;
  };
  if (solveFor !== undefined && solveFor !== billing.solveFor) {
    if (!SOLVE_FOR.includes(solveFor)) throw new Error(`solveFor must be one of ${SOLVE_FOR.join(', ')}`);
    // Enkel only: in Avansert the solved value comes from the company model.
    if (sanitizeCompanyModel(blob.companyModel).mode !== 'advanced') {
      if (billing.solveFor === 'rate') billing = { ...billing, billedHourly: Math.round(solved.hourlyRate) };
      if (billing.solveFor === 'salary') override = Math.round(solved.grossAnnual);
      if (billing.solveFor === 'margin') billing = { ...billing, targetMarginPct: Math.min(95, Math.max(0, Math.round(solved.marginPct * 10) / 10)) };
    }
    billing = { ...billing, solveFor };
  }
  for (const key of Object.keys(EMPLOYER_COST_RANGES) as (keyof EmployerCostConfig)[]) {
    const v = args[key];
    if (v !== undefined) cost = { ...cost, [key]: inRange(key, v, EMPLOYER_COST_RANGES[key]) };
  }
  for (const key of Object.keys(BILLING_RANGES) as (keyof typeof BILLING_RANGES)[]) {
    const v = args[key];
    if (v !== undefined) billing = { ...billing, [key]: inRange(key, v, BILLING_RANGES[key]) };
  }
  if (billableHoursOverride !== undefined) {
    if (billableHoursOverride !== null && !(Number.isFinite(billableHoursOverride) && billableHoursOverride > 0)) {
      throw new Error('billableHoursOverride must be above 0, or null');
    }
    billing = { ...billing, billableHoursOverride };
  }
  if (billedHourly !== undefined) {
    if (billedHourly !== null) inRange('billedHourly', billedHourly, [0, Infinity]);
    billing = { ...billing, billedHourly };
  }
  if (salaryOverride !== undefined) {
    if (salaryOverride !== null) inRange('salaryOverride', salaryOverride, [0, Infinity]);
    override = salaryOverride;
  }

  const changes: FieldChange[] = [];
  const slice = <T extends object>(path: string, before: T, after: T): boolean => {
    let changed = false;
    for (const k of Object.keys(after) as (keyof T)[]) {
      if (before[k] === after[k]) continue;
      changes.push(diff(`${path}.${String(k)}`, before[k] ?? null, after[k] ?? null));
      changed = true;
    }
    return changed;
  };
  if (slice('employerCostConfig', curCost, cost)) blob.employerCostConfig = cost;
  if (slice('billingConfig', curBilling, billing)) blob.billingConfig = billing;
  if (restoreDefaults) {
    changes.push(...untouch(blob, [
      ...Object.keys(DEFAULT_EMPLOYER_COST_CONFIG).map((k) => `employerCostConfig.${k}`),
      ...Object.keys(DEFAULT_BILLING_CONFIG).map((k) => `billingConfig.${k}`),
    ]));
  }
  if (override !== curOverride) {
    changes.push(diff('employerSalaryOverride', curOverride, override));
    blob.employerSalaryOverride = override;
  }
  return changes;
}

// ── Forecast page: the saved scenarios ──────────────────────────────────────

/** The Forecast page's slider range for each scenario lever. */
export const FORECAST_RANGES = {
  raisePct: [0, 15],
  savingsPct: [0, 70],
  returnPct: [-2, 12],
  inflationPct: [0, 10],
  years: [1, 40],
  extraMonthly: [0, 20000],
} as const satisfies Record<keyof ForecastScenario, readonly [number, number]>;
type ScenarioPatch = Partial<Record<keyof ForecastScenario, number | null>>;

/**
 * The Forecast page's saved scenarios: A, the compare scenario B, and whether
 * compare is on. Only given levers change, in the page's slider ranges; null
 * sets a lever back to following the page's seed (A: live data, B: A). B has no
 * extra-payment lever (it uses A's). Touches only `forecastAssumptions`.
 */
export function updateForecastScenarios(
  blob: ExportPayload,
  args: { a?: ScenarioPatch; b?: ScenarioPatch; compareOn?: boolean },
): FieldChange[] {
  const levers = (p: ScenarioPatch | undefined) => Object.values(p ?? {}).some((v) => v !== undefined);
  if (!levers(args.a) && !levers(args.b) && args.compareOn === undefined) throw new Error('no forecast settings provided');
  if (args.b?.extraMonthly !== undefined) throw new Error('scenario b has no extraMonthly: it uses scenario a\'s');
  const cur: ForecastAssumptions = { ...DEFAULT_FORECAST_ASSUMPTIONS, ...blob.forecastAssumptions };
  const patch = (name: 'a' | 'b', p: ScenarioPatch | undefined): ForecastScenario => {
    const out = { ...cur[name] };
    for (const key of Object.keys(FORECAST_RANGES) as (keyof ForecastScenario)[]) {
      const v = p?.[key];
      if (v === undefined) continue;
      const [min, max] = FORECAST_RANGES[key];
      if (v !== null && (!Number.isFinite(v) || v < min || v > max || (key === 'years' && !Number.isInteger(v)))) {
        throw new Error(`${name}.${key} must be ${key === 'years' ? 'a whole number ' : ''}${min}-${max}, or null`);
      }
      out[key] = v;
    }
    return out;
  };
  const next: ForecastAssumptions = { a: patch('a', args.a), b: patch('b', args.b), compareOn: args.compareOn ?? cur.compareOn };
  const changes: FieldChange[] = [];
  for (const name of ['a', 'b'] as const) {
    for (const key of Object.keys(next[name]) as (keyof ForecastScenario)[]) {
      if (cur[name][key] !== next[name][key]) changes.push(diff(`forecastAssumptions.${name}.${key}`, cur[name][key] ?? null, next[name][key]));
    }
  }
  if (cur.compareOn !== next.compareOn) changes.push(diff('forecastAssumptions.compareOn', cur.compareOn, next.compareOn));
  if (changes.length > 0) blob.forecastAssumptions = next;
  return changes;
}

// ── Shared array helpers for the builders below ─────────────────────────────

/** Replace one element (by id) with a patched copy; only defined fields change. */
function patchById<T extends { id: string }>(
  list: T[],
  id: string,
  fields: Partial<T>,
  path: string,
  what: string,
): { list: T[]; changes: FieldChange[] } {
  const next = [...list];
  const idx = next.findIndex((x) => x.id === id);
  if (idx === -1) throw new Error(`no ${what} with id "${id}"`);
  const before = next[idx];
  const after = { ...before };
  const changes: FieldChange[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    const key = k as keyof T;
    changes.push(diff(`${path}[${id}].${k}`, before[key], v));
    (after[key] as unknown) = v;
  }
  if (changes.length === 0) throw new Error(`no ${what} fields provided`);
  next[idx] = after;
  return { list: next, changes };
}

/** Remove one element (by id); throws when it does not exist. */
export function removeById<T extends { id: string }>(
  list: T[],
  id: string,
  path: string,
  what: string,
): { list: T[]; changes: FieldChange[] } {
  const before = list.find((x) => x.id === id);
  if (!before) throw new Error(`no ${what} with id "${id}"`);
  return { list: list.filter((x) => x.id !== id), changes: [diff(`${path}[${id}]`, before, null)] };
}

export function deleteGoal(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.goals ?? [], args.id, 'goals', 'goal');
  blob.goals = list;
  return changes;
}

export function deleteFixedExpense(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const prev = blob.fixedExpenses ?? [];
  const { list, changes } = removeById(prev, args.id, 'fixedExpenses', 'fixed expense');
  blob.fixedExpenses = list;
  // A paydown leaving its loan keeps its stamp there, as the app's setter does.
  const before = blob.assets.departedPaydowns;
  const after = recordDepartedPaydowns(before, prev, list, planPaydownContext(blob));
  if (after !== before) {
    blob.assets = { ...blob.assets, departedPaydowns: after };
    changes.push(diff('assets.departedPaydowns', before ?? null, after));
  }
  return changes;
}

// ── Transactions ────────────────────────────────────────────────────────────

/** Id prefix of bank-imported rows (server/bank.js EB_ID_PREFIX). */
export const BANK_ID_PREFIX = 'eb-';
export type TransactionKind = NonNullable<DailyTransaction['kind']>;

/** A one-off only makes sense for money going out (EditTransactionModal). An
 *  "outlay" on income is the refund of an outlay (src/lib/segments.ts). */
function checkSegment(kind: TransactionKind, segment: TransactionSegment | undefined) {
  if (kind === 'income' && segment === 'oneOff') throw new Error('segment "oneOff" is only for expenses, not income');
}

/** An account number in the form rows are compared on; throws when it is not a valid one. */
function checkedAccountNumber(field: string, raw: string): string {
  const n = parseAccountNumber(raw);
  if (n === null) throw new Error(`${field} must be a valid Norwegian account number (11 digits, MOD11) or IBAN (mod-97)`);
  return n;
}

export function addTransaction(
  blob: ExportPayload,
  args: {
    id: string; date: string; description: string; amount: number; category?: CategoryKey; kind?: TransactionKind;
    segment?: TransactionSegment; counterpartyAccountNumber?: string;
  },
): FieldChange[] {
  const kind = args.kind ?? 'expense';
  checkSegment(kind, args.segment);
  const counterparty = args.counterpartyAccountNumber === undefined ? undefined : checkedAccountNumber('counterpartyAccountNumber', args.counterpartyAccountNumber);
  // Same shape the Budget page's add-transaction modal writes.
  const tx: DailyTransaction = {
    id: args.id,
    date: args.date,
    description: args.description,
    amount: args.amount,
    ...(args.category ? { category: args.category, categorySource: 'manual' as const } : {}),
    kind,
    ...(args.segment ? { segment: args.segment } : {}),
    ...(counterparty ? { counterpartyAccountNumber: counterparty } : {}),
  };
  blob.dailyTransactions = [...(blob.dailyTransactions ?? []), tx];
  return [diff(`dailyTransactions[${tx.id}]`, null, tx)];
}

/**
 * Change a transaction as the edit modal does. A category set by hand is marked
 * manual so re-sync and the rule engine never overwrite it; category null makes
 * the row uncategorized again (and drops the manual mark). segment null makes it
 * ordinary spending again; a row turned into income loses a "oneOff" segment,
 * and an "outlay" whose direction flips loses it too. A row that stops being an
 * outlay of money out loses its refunded mark.
 */
export function updateTransaction(
  blob: ExportPayload,
  args: {
    id: string; date?: string; description?: string; amount?: number; category?: CategoryKey | null;
    kind?: TransactionKind; segment?: TransactionSegment | null; counterpartyAccountNumber?: string | null;
  },
): FieldChange[] {
  const { id } = args;
  const list = [...(blob.dailyTransactions ?? [])];
  const idx = list.findIndex((t) => t.id === id);
  if (idx === -1) throw new Error(`no transaction with id "${id}"`);
  const given = (['date', 'description', 'amount', 'category', 'kind', 'segment', 'counterpartyAccountNumber'] as const).some((k) => args[k] !== undefined);
  if (!given) throw new Error('no transaction fields provided');
  const before = list[idx];
  const after: DailyTransaction = { ...before };
  if (args.date !== undefined) after.date = args.date;
  if (args.description !== undefined) after.description = args.description;
  if (args.amount !== undefined) after.amount = args.amount;
  if (args.kind !== undefined) after.kind = args.kind;
  if (args.counterpartyAccountNumber !== undefined) {
    if (id.startsWith(BANK_ID_PREFIX) || before.account) throw new Error('counterpartyAccountNumber is only for a manual transaction: on a bank row it comes from the bank');
    setOpt(after, 'counterpartyAccountNumber', args.counterpartyAccountNumber === null ? undefined : checkedAccountNumber('counterpartyAccountNumber', args.counterpartyAccountNumber));
  }
  if (args.category !== undefined) {
    setOpt(after, 'category', args.category ?? undefined);
    setOpt(after, 'categorySource', args.category ? 'manual' : undefined);
  }
  const kind = after.kind ?? 'expense';
  if (args.segment !== undefined) {
    checkSegment(kind, args.segment ?? undefined);
    setOpt(after, 'segment', args.segment ?? undefined);
  } else {
    // A row turned into income loses a one-off; an outlay whose direction flips
    // loses the mark rather than turning into a refund (or back).
    setOpt(after, 'segment', resolveSegment(before, kind, before.segment));
  }
  // The refunded mark only lives on an outlay of money out. A row that stops
  // being an outlay is opted out of outlay rules, as the edit modal does.
  if (after.outlayRefund && (after.segment !== 'outlay' || kind === 'income')) delete after.outlayRefund;
  if (after.segment === 'outlay') delete after.outlayOptOut;
  else if (before.segment === 'outlay') after.outlayOptOut = true;
  list[idx] = after;
  blob.dailyTransactions = list;
  return rowChanges('dailyTransactions', id, before, after);
}

/**
 * Mark outlays as refunded in `month` (the month the refund counts in), or with
 * `clear` make them open again. Every id must be an outlay of money out; marking
 * one with nothing open moves its latest refund to the new month (a settled one
 * gets the rest refunded). `amount` refunds a part of one outlay. `settle` says
 * the employer pays no more: after the refund when `amount` is given, else at
 * once; what is still open becomes ordinary spending. A refund with the same
 * `ref` and month as one on the row replaces it, and one without `ref` that
 * equals a line of the month's payslip gets that line's number, so neither
 * counts twice. Same helpers as the Budget page's «Utlegg» box (src/lib/outlays.ts).
 */
export function markOutlaysRefunded(
  blob: ExportPayload,
  args: { ids: string[]; month: string; amount?: number; ref?: string; settle?: boolean; clear?: boolean; nowKey?: string },
): FieldChange[] {
  if (!args.ids.length) throw new Error('ids must not be empty');
  if (args.clear && (args.amount !== undefined || args.ref !== undefined || args.settle)) throw new Error('clear takes no amount, ref or settle');
  const ids = [...new Set(args.ids)];
  const nowKey = args.nowKey ?? osloMonthKey();
  if (args.amount !== undefined && !(args.amount >= 0.01)) throw new Error('amount must be at least 0.01');
  if (args.amount !== undefined && ids.length > 1) throw new Error('amount is for one outlay: give one id');
  const settleOnly = args.settle === true && args.amount === undefined;
  if (settleOnly && args.ref !== undefined) throw new Error('ref belongs to a refund: give amount too');
  const before = blob.dailyTransactions ?? [];
  const byId = new Map(before.map((t) => [t.id, t]));
  for (const id of ids) {
    const tx = byId.get(id);
    if (!tx) throw new Error(`no transaction with id "${id}"`);
    if (!isOutlay(tx) || tx.kind === 'income') throw new Error(`transaction "${id}" is not an outlay (segment "outlay" on an expense)`);
  }
  const isOpen = (id: string) => isOpenOutlay(byId.get(id)!);
  let after: DailyTransaction[];
  if (args.clear) after = clearOutlayRefund(before, ids);
  else if (settleOnly) {
    const closed = ids.find((id) => !isOpen(id));
    if (closed) throw new Error(`outlay "${closed}" has nothing open to settle`);
    after = settleOutlays(before, ids, nowKey);
  } else {
    // A row with nothing open gives up its latest refund, or the one this call replaces.
    const holds = (id: string) => args.ref !== undefined && hasClaim(byId.get(id)!, args.month, args.ref, args.amount);
    const reopened = ids.filter((id) => !isOpen(id) && !holds(id)).reduce(undoLatestRefund, before);
    if (args.amount !== undefined) {
      const row = reopened.find((t) => t.id === ids[0])!;
      const open = args.ref === undefined ? outlayRemainder(row) : linkableAmount(row, args.month, args.ref, args.amount);
      if (args.amount > open) throw new Error(`amount is more than the ${open} kr open on the outlay`);
    }
    after = markRefunded(reopened, ids, args.month, 'manual', args.ref, args.amount);
    after = claimHandRefunds(after, blob.payslips?.[args.month]?.reimbursements ?? [], args.month).txs;
    if (args.settle) after = settleOutlays(after, ids, nowKey);
  }
  blob.dailyTransactions = after;
  return after.flatMap((tx, i) => (tx === before[i] ? [] : rowChanges('dailyTransactions', tx.id, before[i], tx)));
}

/**
 * Delete a transaction. A bank-imported row (`eb-` id) is also soft-deleted in
 * `deletedBankIds`, or the server's reconcile resurrects it on the next write,
 * and its fingerprint goes to `deletedBankTombstones`.
 * This is the one builder besides updateAsset that touches several top-level keys.
 */
export function deleteTransaction(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const removed = (blob.dailyTransactions ?? []).find((t) => t.id === args.id);
  const { list, changes } = removeById(blob.dailyTransactions ?? [], args.id, 'dailyTransactions', 'transaction');
  blob.dailyTransactions = list;
  if (args.id.startsWith(BANK_ID_PREFIX)) {
    const before = blob.deletedBankIds ?? [];
    if (!before.includes(args.id)) {
      blob.deletedBankIds = [...before, args.id];
      changes.push(diff('deletedBankIds', before, blob.deletedBankIds));
    }
    // The fingerprint lets the first sync after a re-link spot the row under a
    // new reference format (see addDeletedBankTombstones).
    const tombBefore = blob.deletedBankTombstones ?? [];
    const tombAfter = addDeletedBankTombstones(tombBefore, removed ? [removed] : []);
    if (tombAfter !== tombBefore) {
      blob.deletedBankTombstones = tombAfter;
      changes.push(diff('deletedBankTombstones', tombBefore, tombAfter));
    }
  }
  return changes;
}

// ── Savings transfers, month adjustments and the allocation plan ────────────

export const SAVING_DESTINATIONS: readonly SavingDestinationKind[] = ['bufferAccount', 'portfolio', 'bsu', 'savingsAccount'];
export const SAVING_MODES: readonly SavingMode[] = ['amount', 'percent', 'rest'];
export const ALLOCATION_DESTINATIONS: readonly AllocationDestinationKind[] = [...SAVING_DESTINATIONS, ...EXPENSE_DESTINATIONS];
export type AllocationMode = NonNullable<SavingsAllocation['mode']>;
export const ALLOCATION_MODES: readonly AllocationMode[] = ['percent', 'amount', 'rest'];

/**
 * What a percent or rest saving is sized against: this month's net income (the
 * caller resolves it, see derive.effectiveIncome) and the month it is.
 */
export interface SavingsMonth {
  monthKey: string;
  income: number;
}

/**
 * Check a destination against the targets the dialogs offer. A used BSU, a
 * revolving debt and the mortgage of a first-time buyer stay valid only on a
 * row that already points at them (`prev`), as the selects keep them.
 */
function checkDestination(
  blob: ExportPayload,
  dest: { destinationKind: AllocationDestinationKind; savingsAccountId?: string; debtId?: string },
  prev?: { destinationKind: AllocationDestinationKind; savingsAccountId?: string; debtId?: string },
) {
  const kind = dest.destinationKind;
  if (kind !== 'savingsAccount' && dest.savingsAccountId !== undefined) throw new Error('savingsAccountId needs destinationKind "savingsAccount"');
  if (kind !== 'debt' && dest.debtId !== undefined) throw new Error('debtId needs destinationKind "debt"');
  if (prev && prev.destinationKind === kind && prev.savingsAccountId === dest.savingsAccountId && prev.debtId === dest.debtId) return;
  if (kind === 'savingsAccount') {
    if (!dest.savingsAccountId) throw new Error('savingsAccountId is required when destinationKind is "savingsAccount"');
    if (!(blob.assets.savingsAccounts ?? []).some((a) => a.id === dest.savingsAccountId)) {
      throw new Error(`no savings account with id "${dest.savingsAccountId}"`);
    }
  }
  if (kind === 'bsu' && blob.assets.bsuUsed) throw new Error('the BSU is used (closed), so nothing can be saved to it');
  if (kind === 'mortgage' && (blob.housingMode ?? 'first_buyer') === 'first_buyer') {
    throw new Error('there is no mortgage to pay down while housingMode is "first_buyer"');
  }
  if (kind === 'debt') {
    if (!dest.debtId) throw new Error('debtId is required when destinationKind is "debt"');
    const debt = (blob.debts ?? []).find((d) => d.id === dest.debtId);
    if (!debt) throw new Error(`no debt with id "${dest.debtId}"`);
    if (debt.revolving) throw new Error('a revolving debt is cleared every month, so it is no place to send savings');
  }
}

/** The savings resolved to this month's kroner, as the dialog and the budget size them. */
function resolveSavings(blob: ExportPayload, savings: Saving[], month: SavingsMonth): Saving[] {
  const fixed = blob.fixedExpenses ?? [];
  return resolveSavingsAmounts(
    savings,
    savingsBase(month.income, fixed),
    blob.savingsTargetPercent ?? 20,
    planPaydownTotal(blob.savingsAllocations, fixed, blob.debts ?? [], blob.housingMode ?? 'first_buyer'),
    blob.assets.savingsAccounts ?? [],
  );
}

export interface SavingFields {
  name?: string;
  mode?: SavingMode;
  amount?: number;
  percent?: number;
  destinationKind?: SavingDestinationKind;
  savingsAccountId?: string;
  paused?: boolean;
  /** The destination's account number (Norwegian or IBAN); null or '' clears it. */
  accountNumber?: string | null;
}

/**
 * Build the saving the dialog saves from `prev` (absent when adding) and the
 * given fields. Stored `amount` is this month's kroner also for a percent or
 * rest saving, so an export still shows a real figure.
 */
function buildSaving(
  blob: ExportPayload,
  id: string,
  prev: Saving | undefined,
  args: SavingFields,
  month: SavingsMonth,
): Saving {
  const savings = blob.savings ?? [];
  const name = (args.name ?? prev?.name ?? '').trim();
  if (!name) throw new Error('name must not be blank');
  const mode = args.mode ?? prev?.mode ?? 'amount';
  const paused = args.paused ?? !!prev?.paused;
  // What the saving moves now, carried across a change of unit as the dialog
  // does: sized with the new pause state (draftSavingsRows), so a resumed rest
  // row carries what it will move, not the stale kroner of its pause.
  const nowAmount = prev
    ? (resolveSavings(blob, draftSavingsRows(savings, prev, id, { ...prev, paused }), month)
      .find((s) => s.id === id)?.amount ?? prev.amount)
    : 0;

  let amount = args.amount ?? (prev ? nowAmount : undefined);
  let percent = args.percent ?? (mode === 'percent' && prev?.mode === 'percent' ? prev.percent : undefined);
  if (mode === 'percent' && percent === undefined && prev) {
    percent = percentOfSavingsBase(nowAmount, savingsBase(month.income, blob.fixedExpenses ?? []));
  }
  if (mode === 'amount' && !(amount !== undefined && amount > 0)) throw new Error('amount must be above 0 when mode is "amount"');
  if (mode === 'percent' && !(percent !== undefined && percent > 0)) throw new Error('percent must be above 0 when mode is "percent"');
  if (mode !== 'amount' && args.amount !== undefined) throw new Error('amount is only set when mode is "amount"');
  if (mode !== 'percent' && args.percent !== undefined) throw new Error('percent is only set when mode is "percent"');

  const destinationKind = args.destinationKind ?? prev?.destinationKind;
  if (!destinationKind) throw new Error('destinationKind is required');
  let savingsAccountId = args.destinationKind !== undefined ? args.savingsAccountId : (args.savingsAccountId ?? prev?.savingsAccountId);
  if (args.destinationKind === undefined && args.savingsAccountId !== undefined && destinationKind !== 'savingsAccount') {
    throw new Error('savingsAccountId needs destinationKind "savingsAccount"');
  }
  checkDestination(blob, { destinationKind, savingsAccountId }, prev);
  if (destinationKind !== 'savingsAccount') savingsAccountId = undefined;

  // A new destination, a new saving or a resume stamps the current month, so
  // the first move is next month and paused months are never back-posted. A
  // restamp moved nothing, so there is no posted amount to correct later.
  const sameDest = prev?.destinationKind === destinationKind && prev?.savingsAccountId === savingsAccountId;
  const keepStamp = sameDest && !(prev?.paused && !paused);

  const row: Saving = { ...(prev ?? {}), id, name, amount: 0, mode, destinationKind };
  setOpt(row, 'percent', mode === 'percent' ? percent : undefined);
  setOpt(row, 'savingsAccountId', savingsAccountId);
  setOpt(row, 'paused', paused || undefined);
  setOpt(row, 'lastPostedMonth', keepStamp ? prev?.lastPostedMonth : month.monthKey);
  setOpt(row, 'postedAmount', keepStamp ? prev?.postedAmount : undefined);
  if (args.accountNumber !== undefined) {
    setOpt(row, 'accountNumber', args.accountNumber ? checkedAccountNumber('accountNumber', args.accountNumber) : undefined);
  } else if (!sameDest) {
    // The number belongs to the destination, as in the dialog: a new one starts blank.
    setOpt(row, 'accountNumber', undefined);
  }
  if (mode === 'amount') {
    row.amount = amount!;
  } else {
    // A paused rest row takes no share; it keeps the kroner it had.
    const draft = { ...row, amount: prev?.amount ?? 0 };
    const list = prev ? savings.map((s) => (s.id === id ? draft : s)) : [...savings, draft];
    amount = resolveSavings(blob, list, month).find((s) => s.id === id)?.amount ?? 0;
    row.amount = amount;
  }
  return row;
}

/**
 * Add a recurring savings transfer, as the Budget page's saving dialog does. A
 * `bufferTargetAmount` makes it a buffer builder (BufferBuilderDialog): a fixed
 * amount to the buffer account that removes itself once the buffer reaches it.
 */
export function addSavingsTransfer(
  blob: ExportPayload,
  args: SavingFields & { id: string; name: string; destinationKind: SavingDestinationKind; bufferTargetAmount?: number },
  month: SavingsMonth,
): FieldChange[] {
  if (args.bufferTargetAmount !== undefined) {
    if (args.destinationKind !== 'bufferAccount' || (args.mode ?? 'amount') !== 'amount') {
      throw new Error('bufferTargetAmount needs destinationKind "bufferAccount" and mode "amount"');
    }
    if (!(args.bufferTargetAmount > (blob.assets.bufferAccount ?? 0))) {
      throw new Error('bufferTargetAmount must be above the current buffer account balance');
    }
  }
  const row = buildSaving(blob, args.id, undefined, args, month);
  if (args.bufferTargetAmount !== undefined) row.bufferTargetAmount = args.bufferTargetAmount;
  blob.savings = [...(blob.savings ?? []), row];
  return [diff(`savings[${row.id}]`, null, row)];
}

/** Change a savings transfer as the saving dialog does. Only given fields change. */
export function updateSavingsTransfer(
  blob: ExportPayload,
  args: SavingFields & { id: string },
  month: SavingsMonth,
): FieldChange[] {
  const { id, ...fields } = args;
  if (Object.values(fields).every((v) => v === undefined)) throw new Error('no savings transfer fields provided');
  const list = [...(blob.savings ?? [])];
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) throw new Error(`no savings transfer with id "${id}"`);
  const before = list[idx];
  const after = buildSaving(blob, id, before, fields, month);
  list[idx] = after;
  blob.savings = list;
  return rowChanges('savings', id, before, after);
}

export function deleteSavingsTransfer(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.savings ?? [], args.id, 'savings', 'savings transfer');
  blob.savings = list;
  return changes;
}

/**
 * Set (or with null, clear) what the savings transfers move in one month, as
 * FinanceContext.setSavingsMonthOverride does: whole kroner, at least 0. A past
 * month is recorded and read-only. When the current month's transfers already
 * posted, the balances they moved are corrected by the difference, so money not
 * saved never shows in a balance (this also writes `assets` and the transfers'
 * `postedAmount`).
 */
export function setSavingsMonthOverride(
  blob: ExportPayload,
  args: { month: string; amount: number | null },
  month: SavingsMonth,
): FieldChange[] {
  const nowKey = month.monthKey;
  if (args.month < nowKey) throw new Error(`${args.month} is a recorded month and can no longer be adjusted`);
  const next = args.amount === null ? undefined : Math.max(0, Math.round(args.amount));
  const overrides = blob.savingsMonthOverrides ?? {};
  const current = overrides[args.month];
  if (current === next) return [];
  const out = { ...overrides };
  if (next === undefined) delete out[args.month];
  else out[args.month] = next;
  blob.savingsMonthOverrides = out;
  const changes = [diff(`savingsMonthOverrides.${args.month}`, current ?? null, next ?? null)];
  if (args.month !== nowKey) return changes;

  const savings = blob.savings ?? [];
  const fixed = blob.fixedExpenses ?? [];
  const target = resolveSavingsForMonth(
    savings,
    savingsBase(month.income, fixed),
    blob.savingsTargetPercent ?? 20,
    next,
    planPaydownTotal(blob.savingsAllocations, fixed, blob.debts ?? [], blob.housingMode ?? 'first_buyer'),
    blob.assets.savingsAccounts ?? [],
  );
  const corrections: AutomationRule[] = [];
  const nowMoved: Record<string, number> = {};
  savings.forEach((sv, i) => {
    if (sv.paused || sv.lastPostedMonth !== nowKey || sv.postedAmount === undefined) return;
    nowMoved[sv.id] = target[i].amount;
    const delta = target[i].amount - sv.postedAmount;
    if (delta === 0) return;
    corrections.push({
      id: sv.id, name: sv.name, amount: delta,
      targetKind: sv.destinationKind, savingsAccountId: sv.savingsAccountId,
      startMonth: nowKey, lastPostedMonth: addMonthsKey(nowKey, -1),
    });
  });
  if (corrections.length) {
    const a = blob.assets;
    // Only savings targets post here: the loan fields of the state are unused.
    const state: AutomationState = {
      savings: Object.fromEntries((a.savingsAccounts ?? []).map((s) => [s.id, s.balance])),
      scalars: {
        bufferAccount: a.bufferAccount, portfolio: a.portfolio, bsu: a.bsu,
        pensionOtp: blob.pension?.otpBalance ?? 0, pensionIps: blob.pension?.ipsBalance ?? 0,
      },
      mortgage: 0,
      mortgageRate: 0,
      coOwners: a.coOwners,
      debts: {},
      housingMode: blob.housingMode ?? 'first_buyer',
      bsuUsed: a.bsuUsed,
    };
    // Applied as FinanceContext.applyPostingBalances does for these targets.
    let assets = { ...a };
    for (const p of computeAutomationPostings(corrections, state, nowKey)) {
      if (p.noChange) continue;
      if (p.targetKind === 'savingsAccount' && p.savingsAccountId) {
        assets.savingsAccounts = (assets.savingsAccounts ?? []).map((s) => (s.id === p.savingsAccountId ? { ...s, balance: p.newBalance } : s));
      } else if (p.targetKind === 'bufferAccount') {
        assets.bufferAccount = p.newBalance;
      } else if (p.targetKind === 'portfolio') {
        assets = { ...assets, portfolio: p.newBalance, ...markGainReview(assets, nowKey, p.newBalance - assets.portfolio), ...depositsAfterTransfer(assets, p.newBalance, sanitizeHoldings(blob.holdings)) };
      } else if (p.targetKind === 'bsu') {
        const deposited = bsuDepositedAfterPosting(assets.bsuTotalDeposited, assets.bsu, p.newBalance);
        assets = { ...assets, bsu: p.newBalance, ...(deposited !== undefined ? { bsuTotalDeposited: deposited } : {}) };
      }
    }
    for (const key of Object.keys(assets) as (keyof Assets)[]) {
      if (JSON.stringify(a[key]) !== JSON.stringify(assets[key])) changes.push(diff(`assets.${key}`, a[key] ?? null, assets[key]));
    }
    blob.assets = assets;
  }
  if (Object.keys(nowMoved).length) {
    const before = savings;
    blob.savings = savings.map((sv) => (sv.id in nowMoved ? { ...sv, postedAmount: nowMoved[sv.id] } : sv));
    blob.savings.forEach((sv, i) => changes.push(...rowChanges('savings', sv.id, before[i], sv)));
  }
  return changes;
}

export interface AllocationFields {
  destinationKind?: AllocationDestinationKind;
  savingsAccountId?: string;
  debtId?: string;
  mode?: AllocationMode;
  percent?: number;
  amount?: number;
}

/**
 * Add a row to the savings-target split (`savingsAllocations`), as the
 * allocation panel does. A plan only: it moves no money until the user turns
 * it into transfers in the app.
 */
export function addSavingsAllocation(
  blob: ExportPayload,
  args: AllocationFields & { id: string; destinationKind: AllocationDestinationKind },
): FieldChange[] {
  const mode = args.mode ?? 'percent';
  checkDestination(blob, args);
  if (mode === 'amount' && args.amount === undefined) throw new Error('amount is required when mode is "amount"');
  if (mode !== 'amount' && args.amount !== undefined) throw new Error('amount is only set when mode is "amount"');
  if (mode === 'rest' && args.percent !== undefined) throw new Error('a "rest" row takes no percent');
  const row: SavingsAllocation = {
    id: args.id,
    percent: args.percent ?? 0,
    ...(args.mode ? { mode: args.mode } : {}),
    ...(mode === 'amount' ? { amount: args.amount } : {}),
    destinationKind: args.destinationKind,
    ...(args.savingsAccountId ? { savingsAccountId: args.savingsAccountId } : {}),
    ...(args.debtId ? { debtId: args.debtId } : {}),
  };
  blob.savingsAllocations = [...(blob.savingsAllocations ?? []), row];
  return [diff(`savingsAllocations[${row.id}]`, null, row)];
}

/**
 * Change an allocation row as the panel does: a new destination replaces the
 * old ids. A mode change keeps what the row moves now: to "amount" it pins the
 * row's current kroner, to "percent" it takes the share that moves the same
 * kroner, and leaving "amount" drops the kroner. An explicit amount or percent
 * wins. A row that is not counted (sized at 0 kr) only changes its mode.
 */
export function updateSavingsAllocation(
  blob: ExportPayload,
  args: AllocationFields & { id: string },
  month: SavingsMonth,
): FieldChange[] {
  const { id, ...fields } = args;
  if (Object.values(fields).every((v) => v === undefined)) throw new Error('no savings allocation fields provided');
  const list = [...(blob.savingsAllocations ?? [])];
  const idx = list.findIndex((a) => a.id === id);
  if (idx === -1) throw new Error(`no savings allocation with id "${id}"`);
  const before = list[idx];
  const after: SavingsAllocation = { ...before };
  if (args.destinationKind !== undefined || args.savingsAccountId !== undefined || args.debtId !== undefined) {
    const kind = args.destinationKind ?? before.destinationKind;
    const dest = {
      destinationKind: kind,
      savingsAccountId: args.destinationKind !== undefined || args.savingsAccountId !== undefined ? args.savingsAccountId : before.savingsAccountId,
      debtId: args.destinationKind !== undefined || args.debtId !== undefined ? args.debtId : before.debtId,
    };
    if (kind !== 'savingsAccount' && args.destinationKind === undefined && args.savingsAccountId !== undefined) {
      throw new Error('savingsAccountId needs destinationKind "savingsAccount"');
    }
    if (kind !== 'debt' && args.destinationKind === undefined && args.debtId !== undefined) {
      throw new Error('debtId needs destinationKind "debt"');
    }
    checkDestination(blob, dest, before);
    after.destinationKind = kind;
    setOpt(after, 'savingsAccountId', dest.savingsAccountId);
    setOpt(after, 'debtId', dest.debtId);
  }
  const mode = args.mode ?? before.mode ?? 'percent';
  if (mode !== 'amount' && args.amount !== undefined) throw new Error('amount is only set when mode is "amount"');
  if (mode === 'rest' && args.percent !== undefined) throw new Error('a "rest" row takes no percent');
  if (args.mode !== undefined) {
    // As the panel's mode toggle: carry the row's current figure across, so
    // switching unit never changes what is saved. The row as sized now, with
    // the same sizing the panel shows (this month's income, the live fixed
    // expenses, the base target percent).
    const plan = sizeAllocation(
      blob.savingsAllocations ?? [], month.income, blob.fixedExpenses ?? [], blob.savingsTargetPercent ?? 20,
      undefined, blob.debts ?? [], blob.housingMode ?? 'first_buyer', blob.assets.savingsAccounts ?? [],
    ).plan;
    const row = plan.rows.find((r) => r.id === id);
    after.mode = args.mode;
    if (row && !row.excluded) {
      // A row sized at 0 kr because it isn't counted keeps its stored figures.
      setOpt(after, 'amount', args.mode === 'amount' ? row.amount : undefined);
      if (args.mode === 'percent' && args.mode !== (before.mode ?? 'percent')) {
        // A fixed row's own kroner were taken off the top, so they rejoin the
        // pool it becomes a share of (the panel's percentFor).
        const pool = plan.shareTarget + (before.mode === 'amount' ? row.amount : 0);
        if (pool > 0) after.percent = Math.round((row.amount / pool) * 1000) / 10;
      }
    }
  }
  if (args.amount !== undefined) after.amount = args.amount;
  if (args.percent !== undefined) after.percent = args.percent;
  if (mode === 'amount' && after.amount === undefined) throw new Error('amount is required when mode is "amount"');
  list[idx] = after;
  blob.savingsAllocations = list;
  return rowChanges('savingsAllocations', id, before, after);
}

export function deleteSavingsAllocation(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.savingsAllocations ?? [], args.id, 'savingsAllocations', 'savings allocation');
  blob.savingsAllocations = list;
  return changes;
}

// ── Rules (category / label / transfer) ─────────────────────────────────────

export type RuleType = 'category' | 'label' | 'transfer' | 'outlay';
export const RULE_TYPES: readonly RuleType[] = ['category', 'label', 'transfer', 'outlay'];
const RULE_KEY = { category: 'categoryRules', label: 'labelRules', transfer: 'transferRules', outlay: 'outlayRules' } as const;

/**
 * Add a rule. Mirrors FinanceContext.add*Rule: the match is trimmed, and an
 * existing rule with the same match (case-insensitive) is replaced.
 */
export function addRule(
  blob: ExportPayload,
  args: { id: string; type: RuleType; match: string; category?: CategoryKey; label?: string },
  today: Date = new Date(),
): FieldChange[] {
  const match = args.match.trim();
  if (!match) throw new Error('match must not be blank');
  const keep = <T extends { match: string }>(rules: T[]) =>
    rules.filter((r) => r.match.trim().toLowerCase() !== match.toLowerCase());
  let rule;
  if (args.type === 'category') {
    if (!args.category) throw new Error('category is required for a category rule');
    rule = { id: args.id, match, category: args.category };
    blob.categoryRules = [...keep(blob.categoryRules ?? []), rule];
  } else if (args.type === 'label') {
    const label = args.label?.trim();
    if (!label) throw new Error('label is required for a label rule');
    rule = { id: args.id, match, label };
    blob.labelRules = [...keep(blob.labelRules ?? []), rule];
  } else if (args.type === 'outlay') {
    // Marks new bank rows at sync (server/bank.js applyOutlayRules) and, as the
    // edit modal does, the matching unmarked rows after the last payday.
    rule = { id: args.id, match };
    blob.outlayRules = [...keep(blob.outlayRules ?? []), rule];
    const before = blob.dailyTransactions ?? [];
    const since = outlayBackApplySince(blob.payday ?? 0, today);
    const marked = outlayRuleTargets(before, rule, blob.transferRules ?? [], since);
    if (marked.length) {
      blob.dailyTransactions = applyOutlayRule(before, rule, blob.transferRules ?? [], since);
      return [
        diff(`${RULE_KEY[args.type]}[${args.id}]`, null, rule),
        ...marked.map((id) => diff(`dailyTransactions[${id}].segment`, null, 'outlay')),
      ];
    }
  } else {
    rule = { id: args.id, match };
    blob.transferRules = [...keep(blob.transferRules ?? []), rule];
  }
  return [diff(`${RULE_KEY[args.type]}[${args.id}]`, null, rule)];
}

export function deleteRule(blob: ExportPayload, args: { type: RuleType; id: string }): FieldChange[] {
  const key = RULE_KEY[args.type];
  const { list, changes } = removeById<{ id: string }>(blob[key] ?? [], args.id, key, `${args.type} rule`);
  (blob[key] as unknown) = list;
  return changes;
}

// ── Balances: assets, savings accounts, debts, loan ─────────────────────────

/** The numeric scalar fields of `assets` edit_assets action update_balances may touch. */
export const ASSET_KEYS = [
  'portfolio', 'unrealizedGain', 'shieldingDeduction', 'taxRate', 'bsu', 'bsuAnnualContribution', 'bsuTotalDeposited',
  'houseValue', 'houseDebt', 'crypto', 'cryptoUnrealizedGain', 'cryptoTaxRate', 'bufferAccount',
] as const satisfies readonly (keyof Assets)[];
export type AssetKey = (typeof ASSET_KEYS)[number];

/**
 * Update numeric asset fields as the app's own updateAsset does: houseValue is
 * mirrored into the `transition` slice, and houseDebt (the one stored mortgage
 * balance) stamps the month on the `homeowner` slice. restoreTaxRateDefaults is
 * the card's button (FinanceContext.restoreAssetTaxDefaults).
 */
export function updateAsset(
  blob: ExportPayload,
  { restoreTaxRateDefaults, ...given }: Partial<Record<AssetKey, number>> & { restoreTaxRateDefaults?: boolean },
  monthKey = osloMonthKey(),
): FieldChange[] {
  let fields = given;
  if (restoreTaxRateDefaults) {
    const both = (['taxRate', 'cryptoTaxRate'] as const).filter((k) => given[k] !== undefined);
    if (both.length > 0) throw new Error(`restoreTaxRateDefaults sets both tax rates to the default; do not also give ${both.join(', ')}`);
    const { stockTaxRate, cryptoTaxRate } = DEFAULT_TAX_RATES;
    fields = { ...given, ...(blob.assets.taxRate !== stockTaxRate ? { taxRate: stockTaxRate } : {}), ...(blob.assets.cryptoTaxRate !== cryptoTaxRate ? { cryptoTaxRate } : {}) };
  }
  const after = { ...blob.assets };
  const changes: FieldChange[] = [];
  for (const key of ASSET_KEYS) {
    const v = fields[key];
    if (v === undefined) continue;
    changes.push(diff(`assets.${key}`, blob.assets[key], v));
    after[key] = v;
  }
  if (restoreTaxRateDefaults) changes.push(...untouch(blob, ['assets.taxRate', 'assets.cryptoTaxRate']));
  else if (changes.length === 0) throw new Error('no asset fields provided');
  blob.assets = after;
  const { houseDebt, houseValue } = fields;
  if (houseDebt !== undefined && blob.homeowner) {
    changes.push(diff('homeowner.currentMortgageBalanceAsOf', blob.homeowner.currentMortgageBalanceAsOf, monthKey));
    blob.homeowner = { ...blob.homeowner, currentMortgageBalanceAsOf: monthKey };
  }
  if (houseValue !== undefined && blob.transition) {
    changes.push(diff('transition.currentHouseValue', blob.transition.currentHouseValue, houseValue));
    blob.transition = { ...blob.transition, currentHouseValue: houseValue };
  }
  return changes;
}

/**
 * The portfolio's account type and deposits left, typed in by the user
 * (FinanceContext.setPortfolioAccount). An absent field stays; null clears it,
 * and clearing the type clears the deposits too, as the app's dialog does. Given
 * deposits are dated `today`, so a later import can tell that it is newer.
 * The report is the account as the app reads it after the write, where a
 * holdings import wins over these fields.
 */
export function setPortfolioAccount(
  blob: ExportPayload, args: { type?: PortfolioAccountType | null; deposits?: number | null }, today: string,
): { changes: FieldChange[]; report: { portfolioAccount: ReturnType<typeof portfolioAccount> } } {
  if (args.type === undefined && args.deposits === undefined) throw new Error('give type or deposits');
  const { portfolioAccountType: oldType, portfolioDeposits: oldDeposits, portfolioDepositsAsOf: oldAsOf, ...rest } = blob.assets;
  const holdings = sanitizeHoldings(blob.holdings);
  // An import that knows the aksjesparekonto needs no type: only its deposits can be missing.
  const read = portfolioAccount(blob.assets, holdings);
  const importedAsk = read.typeSource === 'import' && read.type !== 'ordinary';
  const type = (args.type === undefined ? oldType : args.type) ?? undefined;
  if (args.deposits != null && type !== 'aksjesparekonto' && !(importedAsk && type === undefined)) {
    throw new Error('deposits are only for an aksjesparekonto: give type "aksjesparekonto" with them');
  }
  const fields = portfolioAccountFields(type, (args.deposits === undefined && args.type !== null ? oldDeposits : args.deposits) ?? undefined, args.deposits == null ? oldAsOf : today);
  const changes: FieldChange[] = [];
  if (oldType !== fields.portfolioAccountType) changes.push(diff('assets.portfolioAccountType', oldType ?? null, fields.portfolioAccountType ?? null));
  if (oldDeposits !== fields.portfolioDeposits) changes.push(diff('assets.portfolioDeposits', oldDeposits ?? null, fields.portfolioDeposits ?? null));
  if (oldAsOf !== fields.portfolioDepositsAsOf) changes.push(diff('assets.portfolioDepositsAsOf', oldAsOf ?? null, fields.portfolioDepositsAsOf ?? null));
  if (changes.length > 0) blob.assets = { ...rest, ...fields };
  return { changes, report: { portfolioAccount: portfolioAccount(blob.assets, holdings) } };
}

/**
 * Replace the buffer account's earmarks (parts set aside for known costs). A row
 * without an id gets a fresh one; an empty list removes them all.
 */
export function setBufferEarmarks(
  blob: ExportPayload,
  args: { earmarks: { id?: string; label: string; amount: number; until?: string }[] },
): FieldChange[] {
  const before = blob.assets.bufferEarmarks;
  const list: BufferEarmark[] = args.earmarks.map((e) => ({
    id: e.id ?? crypto.randomUUID(), label: e.label, amount: e.amount, ...(e.until ? { until: e.until } : {}),
  }));
  const ids = list.map((e) => e.id);
  if (new Set(ids).size !== ids.length) throw new Error('each earmark id must be unique');
  const { bufferEarmarks: _old, ...rest } = blob.assets;
  blob.assets = list.length ? { ...rest, bufferEarmarks: list } : rest;
  return [diff('assets.bufferEarmarks', before ?? [], list)];
}

/**
 * Create (create=true, caller supplies a fresh id) or update a savings account
 * in `assets.savingsAccounts`. Touches only `assets`.
 */
export function upsertSavingsAccount(
  blob: ExportPayload,
  args: { id: string; create: boolean; name?: string; balance?: number },
): FieldChange[] {
  const accounts = blob.assets.savingsAccounts ?? [];
  if (args.create) {
    if (!args.name) throw new Error('name is required to create a savings account');
    const account: SavingsAccount = { id: args.id, name: args.name, balance: args.balance ?? 0 };
    blob.assets = { ...blob.assets, savingsAccounts: [...accounts, account] };
    return [diff(`assets.savingsAccounts[${account.id}]`, null, account)];
  }
  const { list, changes } = patchById(
    accounts, args.id, { name: args.name, balance: args.balance }, 'assets.savingsAccounts', 'savings account',
  );
  blob.assets = { ...blob.assets, savingsAccounts: list };
  return changes;
}

export function deleteSavingsAccount(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(
    blob.assets.savingsAccounts ?? [], args.id, 'assets.savingsAccounts', 'savings account',
  );
  blob.assets = { ...blob.assets, savingsAccounts: list };
  return changes;
}

export const DEBT_TYPES: readonly DebtType[] = ['student', 'consumer', 'credit_card', 'other'];
const CARD_FIELDS = ['bankAccount', 'closingDay', 'paymentDay'] as const;
type CardField = (typeof CARD_FIELDS)[number];

type DebtFields = Partial<Omit<Debt, 'id' | 'interestFreeUntil' | CardField>> & {
  [K in CardField]?: Debt[K] | null;
} & {
  /** 'YYYY-MM', or null to end the interest-free period. */
  interestFreeUntil?: string | null;
  /** With `rate`: the month it applies from; the rate before it becomes a past rate. */
  rateFrom?: string;
};

/** The rate fields of a loan write: a new rate's month, or the whole list of past rates. */
function checkRateArgs(a: { rate?: number; from?: string; history?: PastRate[] }, rateName: string, fromName: string, monthKey: string): void {
  if (a.from !== undefined) {
    if (a.rate === undefined) throw new Error(`${fromName} needs ${rateName}`);
    if (a.history !== undefined) throw new Error(`give ${fromName} or rateHistory, not both`);
    if (!isValidYearMonth(a.from) || a.from > monthKey) throw new Error(`${fromName} must be 'YYYY-MM', this month or earlier`);
  }
  if (a.history?.some((r) => !(r.ratePct >= 0) || !isValidYearMonth(r.until) || r.until >= monthKey)) {
    throw new Error("rateHistory rows need ratePct 0 or more and until 'YYYY-MM' before this month");
  }
}

/**
 * Create (create=true, caller supplies a fresh id) or update a debt. On create,
 * name/type/balance are required, and rate/minPayment too unless revolving (a
 * revolving line stores 0 for both, as the debt form does). rate may also be
 * left out with rateUnknown: true (stored as 0). On update, a rate without
 * rateUnknown marks the rate known; interestFreeUntil: null removes the period.
 */
export function upsertDebt(blob: ExportPayload, args: { id: string; create: boolean } & DebtFields): FieldChange[] {
  const { bankAccount, closingDay, paymentDay, ...plain } = args;
  const card = { bankAccount, closingDay, paymentDay };
  if (CARD_FIELDS.every((k) => card[k] === undefined)) return upsertPlainDebt(blob, plain);
  const { id, create, ...given } = plain;
  const known = create || (blob.debts ?? []).some((d) => d.id === id);
  // Update with only card fields: nothing for the plain update to do.
  const changes = !known || create || Object.values(given).some((v) => v !== undefined) ? upsertPlainDebt(blob, plain) : [];
  const debts = [...blob.debts!];
  const i = debts.findIndex((d) => d.id === id);
  const next = { ...debts[i] };
  for (const k of CARD_FIELDS) {
    const v = card[k];
    if (v === undefined || (v === null && next[k] === undefined)) continue;
    if (!create) changes.push(diff(`debts[${id}].${k}`, next[k] ?? null, v));
    if (v === null) delete next[k];
    else Object.assign(next, { [k]: v });
  }
  if (next.bankAccount && !next.revolving) throw new Error('bankAccount is only for a card paid in full (revolving: true)');
  debts[i] = next;
  blob.debts = debts;
  return create ? [diff(`debts[${id}]`, null, next)] : changes;
}

function upsertPlainDebt(blob: ExportPayload, args: { id: string; create: boolean } & Omit<DebtFields, CardField>): FieldChange[] {
  const { id, create, interestFreeUntil, rateUnknown, rateFrom, ...rest } = args;
  const debts = blob.debts ?? [];
  const monthKey = osloMonthKey();
  checkRateArgs({ rate: rest.rate, from: rateFrom, history: rest.rateHistory }, 'rate', 'rateFrom', monthKey);
  if (!create) {
    const current = debts.find((d) => d.id === id);
    if (!current) throw new Error(`no debt with id "${id}"`);
    if (rest.balance !== undefined && isLinkedCard(current)) {
      throw new Error('the balance of a card linked to a bank account is worked out from its rows: set bankAccount to null first');
    }
    if (rateFrom && (current.rateUnknown || current.revolving)) throw new Error('rateFrom needs a debt with a known rate');
    const history = rateFrom ? withDebtRateChange(current, rest.rate!, rateFrom).rateHistory ?? [] : rest.rateHistory && sanitizeRateHistory(rest.rateHistory);
    const fields: Partial<Debt> = {
      ...rest, ...(history ? { rateHistory: history } : {}), ...(interestFreeUntil ? { interestFreeUntil } : {}), ...(rateUnknown ? { rateUnknown: true } : {}),
    };
    // The mark is stored only as true (absent = known, as the debt form stores
    // it). It goes when the caller says the rate is known, or saves a rate
    // without saying; rateUnknown: false on a debt without it changes nothing.
    const clearUnknown = current.rateUnknown === true
      && (rateUnknown === false || (rateUnknown === undefined && rest.rate !== undefined));
    const clearFree = interestFreeUntil === null && current.interestFreeUntil !== undefined;
    // A serial debt's payment follows a new balance or rate, unless it is given too.
    const kept = keepSerialPrincipal(current, {
      ...current, balance: fields.balance ?? current.balance, rate: fields.rate ?? current.rate, loanType: fields.loanType ?? current.loanType,
    }, monthKey);
    if (fields.minPayment === undefined && kept.minPayment !== current.minPayment) fields.minPayment = kept.minPayment;
    const patched = Object.values(fields).some((v) => v !== undefined)
      ? patchById(debts, id, fields, 'debts', 'debt')
      : { list: [...debts], changes: [] as FieldChange[] };
    if (patched.changes.length === 0 && !clearFree && !clearUnknown) {
      if (rateUnknown === false) return [];
      throw new Error('no debt fields provided');
    }
    const { list, changes } = patched;
    const i = list.findIndex((d) => d.id === id);
    // A saved payment is no longer unknown.
    if (fields.minPayment !== undefined && list[i].minPaymentUnknown) {
      changes.push(diff(`debts[${id}].minPaymentUnknown`, true, undefined));
      list[i] = clearPaymentUnknown(list[i]);
    }
    if (clearUnknown) {
      changes.push(diff(`debts[${id}].rateUnknown`, true, undefined));
      const { rateUnknown: _known, ...known } = list[i];
      list[i] = known;
    }
    if (clearFree) {
      changes.push(diff(`debts[${id}].interestFreeUntil`, current.interestFreeUntil, undefined));
      const { interestFreeUntil: _ended, ...ended } = list[i];
      list[i] = ended;
    }
    blob.debts = list;
    // An expense that followed the serial debt stops when it becomes another kind.
    changes.push(...setFollowers(blob, followersAfterLoanChange(blob.fixedExpenses ?? [],
      currentMortgage(blob.housingMode, blob.assets, blob.homeowner, blob.transition, monthKey), list, { share: 1, fee: 0 }, id)));
    return changes;
  }
  const { name, type, balance, revolving, rate, minPayment } = rest;
  if (rateFrom) throw new Error('rateFrom is for a rate change on an existing debt: give rateHistory instead');
  if (!name || !type || balance === undefined) throw new Error('name, type and balance are required to create a debt');
  if (!revolving && ((rate === undefined && !rateUnknown) || minPayment === undefined)) {
    throw new Error('rate (or rateUnknown: true) and minPayment are required unless the debt is revolving');
  }
  const debt: Debt = {
    id, name, type, balance,
    rate: revolving ? 0 : rate ?? 0,
    minPayment: revolving ? 0 : minPayment!,
    ...(revolving !== undefined ? { revolving } : {}),
    ...(rest.creditLimit !== undefined ? { creditLimit: rest.creditLimit } : {}),
    ...(interestFreeUntil && !revolving ? { interestFreeUntil } : {}),
    ...(rateUnknown && !revolving ? { rateUnknown: true } : {}),
    ...(rest.loanType && !revolving ? { loanType: rest.loanType } : {}),
    ...(rest.rateHistory?.length && !revolving ? { rateHistory: sanitizeRateHistory(rest.rateHistory) } : {}),
  };
  blob.debts = [...debts, debt];
  return [diff(`debts[${id}]`, null, debt)];
}

export function deleteDebt(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.debts ?? [], args.id, 'debts', 'debt');
  blob.debts = list;
  return changes;
}

/** The numeric scalar fields of `loan` edit_mortgage action update_loan_check may touch (gyldigTil is the one string). */
export const LOAN_NUMBER_KEYS = [
  'arslonn', 'eksisterendeGjeld', 'egenkapital', 'laanebelop', 'rente', 'nedbetalingstid',
  'termingebyr', 'etableringsgebyr', 'betingetLaan', 'kjoepesum',
] as const satisfies readonly (keyof LoanData)[];
export type LoanNumberKey = (typeof LOAN_NUMBER_KEYS)[number];

export function updateLoan(
  blob: ExportPayload,
  fields: Partial<Record<LoanNumberKey, number>> & { gyldigTil?: string; loanType?: LoanType },
): FieldChange[] {
  const after = { ...blob.loan };
  const changes: FieldChange[] = [];
  for (const key of [...LOAN_NUMBER_KEYS, 'gyldigTil', 'loanType'] as const) {
    const v = fields[key];
    if (v === undefined) continue;
    changes.push(diff(`loan.${key}`, blob.loan[key], v));
    (after[key] as unknown) = v;
  }
  if (changes.length === 0) throw new Error('no loan fields provided');
  blob.loan = after;
  return changes;
}

export interface CurrentMortgageFields {
  rente?: number;
  termingebyr?: number;
  startDate?: string;
  balance?: number;
  termYears?: number;
  termMonths?: number;
  originalLoanAmount?: number;
  /** The loan's account name; stored trimmed, '' clears it. */
  accountLabel?: string;
  /** The month the balance is as of ('YYYY-MM'). */
  balanceAsOf?: string;
  loanType?: LoanType;
  /** With `rente`: the month it applies from; the rate before it becomes a past rate. */
  renteFrom?: string;
  /** The whole list of past rates; replaces the stored one. */
  rateHistory?: PastRate[];
  /** Deductible interest this year on the loan before a completed move or a refinancing; null clears it. */
  priorLoanInterest?: number | null;
}

/**
 * Update the current mortgage (the `homeowner` slice). The remaining term is
 * years + months and stamps the month it was entered, so it counts down; the
 * balance is written to assets.houseDebt and stamps its month, as the app's
 * updateAsset does. A balanceAsOf in the same call is applied after that stamp,
 * as when the page's two rows are edited one after the other. `renteFrom` keeps
 * the old rate for the months before it, as the page's rate editor does.
 */
export function updateCurrentMortgage(
  blob: ExportPayload,
  args: CurrentMortgageFields,
  monthKey = osloMonthKey(),
): FieldChange[] {
  if (!blob.homeowner) throw new Error('no current mortgage to update');
  const { termYears, termMonths, balance } = args;
  if ((termYears === undefined) !== (termMonths === undefined)) {
    throw new Error('termYears and termMonths must be given together');
  }
  if (termYears !== undefined && !isValidTermParts(termYears, termMonths!)) {
    throw new Error('term must be whole years 0-50 and months 0-11, at least one month');
  }
  // A rate written after a notified rate took effect replaces it: consume the
  // notice so it can't override the new rate when read (notifiedRate.ts).
  checkRateArgs({ rate: args.rente, from: args.renteFrom, history: args.rateHistory }, 'rente', 'renteFrom', monthKey);
  const before = args.rente !== undefined || args.rateHistory !== undefined ? withNotifiedRate(blob.homeowner, monthKey) : blob.homeowner;
  const after = { ...before };
  const changes: FieldChange[] = [];
  if (before !== blob.homeowner) {
    changes.push(diff('homeowner.notifiedRate', blob.homeowner.notifiedRate, undefined));
    changes.push(diff('homeowner.notifiedRateFrom', blob.homeowner.notifiedRateFrom, undefined));
    if (args.rente === undefined) changes.push(diff('homeowner.rente', blob.homeowner.rente, before.rente));
  }
  if (args.startDate !== undefined && !isValidYearMonth(args.startDate)) throw new Error("startDate must be 'YYYY-MM'");
  if (args.balanceAsOf !== undefined && !isValidYearMonth(args.balanceAsOf)) throw new Error("balanceAsOf must be 'YYYY-MM'");
  const rateHistory = args.renteFrom !== undefined
    ? withRateChange(before, args.rente!, args.renteFrom).rateHistory ?? []
    : args.rateHistory !== undefined ? sanitizeRateHistory(args.rateHistory) : before.rateHistory;
  if (JSON.stringify(rateHistory ?? []) !== JSON.stringify(blob.homeowner.rateHistory ?? []) || args.rateHistory !== undefined) {
    changes.push(diff('homeowner.rateHistory', blob.homeowner.rateHistory ?? [], rateHistory ?? []));
    after.rateHistory = rateHistory;
  }
  const fields = { ...args, ...(args.accountLabel !== undefined ? { accountLabel: args.accountLabel.trim() } : {}) };
  for (const key of ['rente', 'termingebyr', 'startDate', 'originalLoanAmount', 'accountLabel', 'loanType'] as const) {
    const v = fields[key];
    if (v === undefined) continue;
    changes.push(diff(`homeowner.${key}`, before[key], v));
    (after[key] as unknown) = v;
  }
  if (args.priorLoanInterest !== undefined) {
    const year = monthKey.slice(0, 4);
    if (args.priorLoanInterest !== null && !loanYear(after, blob.residences, monthKey).asksPrior) {
      throw new Error('priorLoanInterest is for the year the loan is new (a completed move or a refinancing): give startDate this year with it');
    }
    const next = args.priorLoanInterest === null ? undefined : { year: Number(year), amount: args.priorLoanInterest };
    changes.push(diff('homeowner.priorLoanInterest', before.priorLoanInterest ?? null, next ?? null));
    after.priorLoanInterest = next;
  }
  if (termYears !== undefined) {
    const years = yearsFromParts(termYears, termMonths!);
    changes.push(diff('homeowner.nedbetalingstid', before.nedbetalingstid, years));
    after.nedbetalingstid = years;
    after.nedbetalingstidAsOf = monthKey;
  }
  const asOf = args.balanceAsOf ?? (balance !== undefined ? monthKey : undefined);
  if (asOf !== undefined) {
    changes.push(diff('homeowner.currentMortgageBalanceAsOf', before.currentMortgageBalanceAsOf, asOf));
    after.currentMortgageBalanceAsOf = asOf;
  }
  if (changes.length === 0) throw new Error('no mortgage fields provided');
  blob.homeowner = after;
  if (balance !== undefined) {
    changes.push(diff('assets.houseDebt', blob.assets.houseDebt, balance));
    blob.assets = { ...blob.assets, houseDebt: balance };
  }
  // An expense that followed the serial loan stops when it becomes an annuity.
  if (args.loanType !== undefined) {
    changes.push(...setFollowers(blob, followersAfterLoanChange(blob.fixedExpenses ?? [],
      currentMortgage(blob.housingMode, blob.assets, blob.homeowner, blob.transition, monthKey), blob.debts ?? [],
      { share: ownershipShares(blob.assets, monthKey).debt, fee: after.termingebyr })));
  }
  return changes;
}

const CO_OWNER_ERRORS: Record<CoOwnerError, string> = {
  range: 'ownershipPct and debtSharePct must be 0-100',
  sumOwnership: 'co-owners together own more than 100% of the home in some month',
  sumDebt: 'co-owners together carry more than 100% of the loan in some month',
  dates: "since/until must be 'YYYY-MM' with since <= until",
  twoSpouses: 'only one co-owner can be the spouse in the same month',
};

/**
 * Replace the whole co-owner list of the current home (`assets.coOwners`); the
 * shares must validate together, so there is no per-row upsert. The user's share
 * is what is left. Also rewrites every stored snapshot's co-owners from each
 * row's since/until, so history shows the share in force that month.
 */
export function setCoOwners(blob: ExportPayload, args: { coOwners: unknown[] }): FieldChange[] {
  // A new row without `since` owns from the current home's move-in, as in the
  // app; "always" would also halve the equity of earlier homes in history.
  const known = new Set((blob.assets.coOwners ?? []).map(c => c.id));
  const moveIn = currentResidence(blob.residences ?? [])?.moveInDate?.slice(0, 7);
  const list = sanitizeCoOwners(args.coOwners).map(c => (
    c.since || known.has(c.id) || !moveIn ? c : { ...c, since: moveIn }
  ));
  const v = validateCoOwners(list);
  if (!v.ok) throw new Error(CO_OWNER_ERRORS[v.error]);
  const changes = [diff('assets.coOwners', blob.assets.coOwners ?? [], list)];
  blob.assets = { ...blob.assets, coOwners: list };
  if (blob.balanceSnapshots) {
    const next = rewriteSnapshotCoOwners(blob.balanceSnapshots, list);
    for (const [month, snap] of Object.entries(next)) {
      const before = blob.balanceSnapshots[month]?.assets?.coOwners ?? [];
      const after = snap?.assets?.coOwners ?? [];
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      changes.push(diff(`balanceSnapshots.${month}.assets.coOwners`, before, after));
    }
    blob.balanceSnapshots = next;
  }
  return changes;
}

// ── Housing mode, sale and bridge costs, capacity overrides, BSU ────────────

export const HOUSING_MODES: readonly HousingMode[] = ['first_buyer', 'homeowner', 'transitioning'];

/**
 * Switch the housing mode as the Bolig page's mode control does
 * (FinanceContext.changeHousingMode): an owner mode stamps the mortgage
 * balance's month on `homeowner` when it has none. Only the stamp of
 * migrateMortgageBalance is applied: the stored blob may still hold the old
 * duplicate balance fields, which the app's load reconciles with every slice
 * at hand. The tool refuses it while a posting is due (assertPostingsSettled).
 */
export function setHousingMode(blob: ExportPayload, args: { mode: HousingMode }, monthKey = osloMonthKey()): FieldChange[] {
  if (!HOUSING_MODES.includes(args.mode)) throw new Error(`mode must be one of ${HOUSING_MODES.join(', ')}`);
  const before = blob.housingMode ?? 'first_buyer';
  if (before === args.mode) return [];
  const changes = [diff('housingMode', before, args.mode)];
  blob.housingMode = args.mode;
  const h = blob.homeowner ?? DEFAULT_HOMEOWNER;
  if (args.mode !== 'first_buyer' && !isValidYearMonth(h.currentMortgageBalanceAsOf ?? '')) {
    changes.push(diff('homeowner.currentMortgageBalanceAsOf', h.currentMortgageBalanceAsOf ?? null, monthKey));
    blob.homeowner = { ...h, currentMortgageBalanceAsOf: monthKey };
  }
  return changes;
}

/** The sale and bridge-loan fields of `transition` (the Bolig page's selling mode). */
export const TRANSITION_KEYS = [
  'agentFeePercent', 'documentFee', 'otherSaleCosts', 'bridgeMonths', 'bridgeLoanRate', 'nextHomeOwnershipPct',
] as const satisfies readonly (keyof TransitionData)[];
export type TransitionKey = (typeof TRANSITION_KEYS)[number];

/**
 * Change the sale and bridge-loan inputs as the page's editors do: each is 0 or
 * more, the share of the next home at most 100. The house value is
 * the houseValue of edit_assets action update_balances (mirrored here by the app). Touches only `transition`.
 */
export function updateTransition(blob: ExportPayload, fields: Partial<Record<TransitionKey, number>>): FieldChange[] {
  const cur: TransitionData = { ...DEFAULT_TRANSITION, ...blob.transition };
  const out: TransitionData = { ...(blob.transition ?? DEFAULT_TRANSITION) };
  const changes: FieldChange[] = [];
  for (const key of TRANSITION_KEYS) {
    const v = fields[key];
    if (v === undefined) continue;
    const max = key === 'nextHomeOwnershipPct' ? 100 : Infinity;
    if (!Number.isFinite(v) || v < 0 || v > max) throw new Error(`${key} must be ${max === 100 ? '0-100' : '0 or more'}`);
    changes.push(diff(`transition.${key}`, cur[key] ?? null, v));
    out[key] = v;
  }
  if (changes.length === 0) throw new Error('no transition fields provided');
  blob.transition = out;
  return changes;
}

/**
 * Set or reset the borrowing-capacity overrides (the Låneevne rows): a number
 * of 0 or more is the user's figure, null follows the value derived from the
 * data. Touches only `capacityOverrides`, stored whole as the app holds it.
 */
export function setCapacityOverrides(
  blob: ExportPayload,
  fields: Partial<Record<keyof CapacityOverrides, number | null>>,
): FieldChange[] {
  const cur: CapacityOverrides = { ...DEFAULT_CAPACITY_OVERRIDES, ...blob.capacityOverrides };
  const next = { ...cur };
  const changes: FieldChange[] = [];
  let given = false;
  for (const key of Object.keys(DEFAULT_CAPACITY_OVERRIDES) as (keyof CapacityOverrides)[]) {
    const v = fields[key];
    if (v === undefined) continue;
    given = true;
    if (v !== null && (!Number.isFinite(v) || v < 0)) throw new Error(`${key} must be 0 or more, or null`);
    if (v === cur[key]) continue;
    changes.push(diff(`capacityOverrides.${key}`, cur[key], v));
    next[key] = v;
  }
  if (!given) throw new Error('no capacity override fields provided');
  if (changes.length > 0) blob.capacityOverrides = next;
  return changes;
}

/**
 * Mark the BSU used (withdrawn for a home) or undo it, as the asset page does
 * (FinanceContext.setBsuUsed): used sets the balance to 0; undo only removes
 * the mark. Touches only `assets`. The tool refuses it while a posting is due.
 */
export function setBsuUsed(blob: ExportPayload, args: { used: boolean }): FieldChange[] {
  const { bsuUsed: wasUsed, ...rest } = blob.assets;
  if (Boolean(wasUsed) === args.used) return [];
  const changes = [diff('assets.bsuUsed', wasUsed ?? null, args.used || null)];
  if (args.used) {
    if (rest.bsu !== 0) changes.push(diff('assets.bsu', rest.bsu, 0));
    blob.assets = { ...rest, bsu: 0, bsuUsed: true };
  } else {
    blob.assets = rest;
  }
  return changes;
}

// ── Balance history (the history manager) ───────────────────────────────────

/** The balances the history manager's month editor has, all optional. */
export interface HistoryMonthFields {
  portfolio?: number;
  houseValue?: number;
  houseDebt?: number;
  crypto?: number;
  bsu?: number;
  bufferAccount?: number;
  otpBalance?: number;
  ipsBalance?: number;
  pkbBalance?: number;
  /** Balances of the month's savings accounts, by id. */
  savingsAccounts?: { id: string; balance: number }[];
  /** Balances of the month's debts, by id. */
  debts?: { id: string; balance: number }[];
  assumptions?: { savingsTargetPercent?: number; growthReturnRate?: number; houseGrowthRate?: number };
}

export const HISTORY_NUMBER_KEYS = [
  'portfolio', 'houseValue', 'houseDebt', 'crypto', 'bsu', 'bufferAccount', 'otpBalance', 'ipsBalance', 'pkbBalance',
] as const satisfies readonly (keyof SnapshotBalances & keyof HistoryMonthFields)[];

/** A stored month as the history manager shows it: source, net worth and the editor's balances. */
export function historyMonthSummary(snap: BalanceSnapshot) {
  const b = snapshotBalances(snap, { savingsTargetPercent: 0, growthReturnRate: 0, houseGrowthRate: 0 });
  return {
    source: snap.source === 'manual' ? 'manual' as const : 'auto' as const,
    netWorth: Math.round(netWorthFromSnapshot(snap)),
    ...Object.fromEntries(HISTORY_NUMBER_KEYS.map((k) => [k, b[k]])) as Record<(typeof HISTORY_NUMBER_KEYS)[number], number>,
    savingsAccounts: b.savingsAccounts.map((s) => ({ id: s.id, name: s.name, balance: s.balance })),
    debts: b.debts.map((d) => ({ id: d.id, name: d.name, balance: d.balance })),
    ...(snap.debts === undefined ? { debtsRecorded: false } : snap.debtsEstimated ? { debtsEstimated: true } : {}),
    assumptions: snap.assumptions ?? null,
  };
}

function requirePastMonth(month: string, nowKey: string): void {
  if (!isValidYearMonth(month)) throw new Error("month must be 'YYYY-MM'");
  if (month >= nowKey) throw new Error(`only a month before ${nowKey} can be edited; this month is recorded from today's balances`);
}

/**
 * Backfill or correct one past month, as the history manager's month editor
 * does (HistoryManagerModal + setManualSnapshot). The editor starts from the
 * month's own snapshot, else the nearest recorded month (older first), else
 * today's state; the given balances replace its values and the rest keep them.
 * The month is stored with source 'manual' (so it can be deleted later), the
 * mortgage balance dated to the month, the house value mirrored into
 * `transition`, and the co-owners in force that month. Assumptions are stored
 * only when the base recorded them or one is changed. Only
 * `balanceSnapshots[month]` changes; `netWorthHistory` is left as the app leaves it.
 */
export function setHistoryMonth(
  blob: ExportPayload,
  args: HistoryMonthFields & { month: string },
  nowKey = osloMonthKey(),
): FieldChange[] {
  const { month } = args;
  requirePastMonth(month, nowKey);
  const view = loadedState(blob, nowKey);
  const snapshots = view.balanceSnapshots ?? {};
  const live = {
    savingsTargetPercent: view.savingsTargetPercent ?? DEFAULT_SAVINGS_TARGET_PCT,
    growthReturnRate: view.growthReturnRate ?? DEFAULT_GROWTH_RATES.growthReturnRate,
    houseGrowthRate: view.houseGrowthRate ?? DEFAULT_GROWTH_RATES.houseGrowthRate,
  };
  const base: BalanceSnapshot = snapshots[month] ?? borrowedSnapshotBase(nearestSnapshot(snapshots, month) ?? {
    assets: view.assets!, loan: view.loan!, pension: view.pension!, homeowner: view.homeowner!, transition: view.transition!,
    housingMode: view.housingMode!, debts: view.debts!, fixedExpenses: view.fixedExpenses!, categoryBudgets: view.categoryBudgets!,
    assumptions: live, v: 2, source: 'manual',
  });
  const initial = snapshotBalances(base, live);
  const assumptions = definedOnly(args.assumptions);
  for (const [k, v] of Object.entries(assumptions)) {
    if (!Number.isFinite(v)) throw new Error(`assumptions.${k} must be a finite number`);
  }
  const edited: SnapshotBalances = { ...initial, assumptions: { ...initial.assumptions!, ...assumptions } };
  for (const key of HISTORY_NUMBER_KEYS) {
    const v = args[key];
    if (v === undefined) continue;
    if (!Number.isFinite(v)) throw new Error(`${key} must be a finite number`);
    edited[key] = v;
  }
  const patchRows = <T extends { id: string; balance: number }>(rows: T[], given: { id: string; balance: number }[] | undefined, what: string): T[] => {
    let out = rows;
    for (const g of given ?? []) {
      if (!out.some((r) => r.id === g.id)) throw new Error(`no ${what} with id "${g.id}" in ${month} (see get_assets view summary history)`);
      if (!Number.isFinite(g.balance)) throw new Error(`${what} balance must be a finite number`);
      out = out.map((r) => (r.id === g.id ? { ...r, balance: g.balance } : r));
    }
    return out;
  };
  edited.savingsAccounts = patchRows(initial.savingsAccounts, args.savingsAccounts, 'savings account');
  edited.debts = patchRows(initial.debts, args.debts, 'debt');
  const balances = { ...edited, assumptions: assumptionsToSave(base, initial, edited) };
  const coOwners = snapshotCoOwners(view.assets?.coOwners, month);
  // As the app stores it: JSON, so no undefined values.
  const before = blob.balanceSnapshots?.[month];
  // An empty list says the month had no debt, but never drops recorded debts.
  if (args.debts?.length === 0 && before?.debts?.length && !before.debtsEstimated) {
    throw new Error(`debts are recorded for ${month}, so debts: [] is refused: leave debts out to keep them, or give each one with balance 0 to say it was paid off`);
  }
  const noDebt = args.debts?.length === 0 ? { debts: [], debtsEstimated: undefined } : {};
  const snap = JSON.parse(JSON.stringify({ ...buildManualSnapshot(base, balances, month, coOwners), ...noDebt, source: 'manual', v: 2 })) as BalanceSnapshot;
  blob.balanceSnapshots = { ...blob.balanceSnapshots, [month]: snap };
  return [diff(`balanceSnapshots.${month}`, before ? historyMonthSummary(before) : null, historyMonthSummary(snap))];
}

/** Delete a month entered by hand, as the history manager does; recorded months stay. */
export function deleteHistoryMonth(blob: ExportPayload, args: { month: string }, nowKey = osloMonthKey()): FieldChange[] {
  requirePastMonth(args.month, nowKey);
  const snap = blob.balanceSnapshots?.[args.month];
  if (!snap) throw new Error(`no stored month ${args.month}`);
  if (snap.source !== 'manual') {
    throw new Error(`${args.month} was recorded by the app, not entered by hand; only a month entered by hand can be deleted (correct it with edit_assets action set_history_month)`);
  }
  const { [args.month]: _gone, ...rest } = blob.balanceSnapshots!;
  blob.balanceSnapshots = rest;
  return [diff(`balanceSnapshots.${args.month}`, historyMonthSummary(snap), null)];
}

/**
 * The history manager's "clear history": every recorded month goes from
 * `netWorthHistory` and `balanceSnapshots` except the current one, as
 * FinanceContext.clearHistory does.
 */
export function clearHistory(blob: ExportPayload, nowKey = osloMonthKey()): FieldChange[] {
  const changes: FieldChange[] = [];
  const nw = blob.netWorthHistory ?? {};
  const nwGone = Object.keys(nw).filter((m) => m !== nowKey).sort();
  if (nwGone.length > 0) {
    changes.push(diff('netWorthHistory', nwGone, nowKey in nw ? [nowKey] : []));
    blob.netWorthHistory = nowKey in nw ? { [nowKey]: nw[nowKey] } : {};
  }
  const answered = Object.keys(blob.netWorthHistoryDeductions ?? {}).sort();
  if (answered.length > 0) {
    changes.push(diff('netWorthHistoryDeductions', answered, []));
    blob.netWorthHistoryDeductions = {};
  }
  const snaps = blob.balanceSnapshots ?? {};
  const snapGone = Object.keys(snaps).filter((m) => m !== nowKey).sort();
  if (snapGone.length > 0) {
    changes.push(diff('balanceSnapshots', snapGone, snaps[nowKey] ? [nowKey] : []));
    blob.balanceSnapshots = snaps[nowKey] ? { [nowKey]: snaps[nowKey] } : {};
  }
  return changes;
}

// ── Income ──────────────────────────────────────────────────────────────────

/**
 * Set (amount) or remove (clear=true) the income override for one month. 0 is a
 * valid override (a month with no pay), so removal is an explicit flag.
 */
export function setMonthlyIncome(
  blob: ExportPayload,
  args: { month: string; amount?: number; clear?: boolean },
): FieldChange[] {
  if ((args.amount === undefined) === !args.clear) throw new Error('give exactly one of amount or clear=true');
  const incomes = { ...(blob.monthlyIncomes ?? {}) };
  const before = incomes[args.month] ?? null;
  if (args.clear) {
    if (before === null) throw new Error(`no income override for ${args.month}`);
    delete incomes[args.month];
  } else {
    incomes[args.month] = args.amount!;
  }
  blob.monthlyIncomes = incomes;
  return [diff(`monthlyIncomes.${args.month}`, before, args.clear ? null : args.amount)];
}

export const SALARY_CHANGE_TYPES: readonly SalaryChangeType[] = ['initial', 'raise', 'promotion', 'job_change', 'adjustment'];
export const BONUS_TYPES: readonly BonusType[] = ['annual', 'performance', 'signing', 'certification', 'holiday_pay', 'profit_share', 'commission', 'other'];

function requireJob(blob: ExportPayload, jobId: string) {
  if (!(blob.jobs ?? []).some((j) => j.id === jobId)) throw new Error(`no job with id "${jobId}"`);
}

export function addSalary(blob: ExportPayload, args: SalaryEntry): FieldChange[] {
  requireJob(blob, args.jobId);
  requireMonth(args.effectiveDate, 'effectiveDate');
  const salary: SalaryEntry = {
    id: args.id,
    jobId: args.jobId,
    effectiveDate: args.effectiveDate,
    grossAnnual: args.grossAnnual,
    changeType: args.changeType,
    ...(args.notes ? { notes: args.notes } : {}),
  };
  blob.salaries = [...(blob.salaries ?? []), salary];
  return [diff(`salaries[${salary.id}]`, null, salary)];
}

/** The holiday-pay choice as the record dialog stores it: left out when it is the type's default. */
const holidayPayChoice = (type: BonusType, holidayPay: boolean | undefined): { holidayPay?: boolean } =>
  (holidayPay === undefined || type === 'holiday_pay' || holidayPay === givesHolidayPay({ type }) ? {} : { holidayPay });

const COMMISSION_NEEDS_JOB = 'a commission needs jobId: the job that pays it';

/** Add a bonus or a commission as the record dialog does: a commission needs its job, and counts in the budget unless told not to. */
export function addBonus(blob: ExportPayload, args: BonusEntry): FieldChange[] {
  const commission = args.type === 'commission';
  if (commission && !args.jobId) throw new Error(COMMISSION_NEEDS_JOB);
  if (args.jobId) requireJob(blob, args.jobId);
  requireDay(args.date, 'date');
  const bonus: BonusEntry = {
    id: args.id,
    date: args.date,
    amount: args.amount,
    type: args.type,
    ...(args.jobId ? { jobId: args.jobId } : {}),
    ...(args.includeInBudget ?? commission ? { includeInBudget: true } : {}),
    ...holidayPayChoice(args.type, args.holidayPay),
    ...(args.notes ? { notes: args.notes } : {}),
  };
  blob.bonuses = [...(blob.bonuses ?? []), bonus];
  return [diff(`bonuses[${bonus.id}]`, null, bonus)];
}


// ── Jobs, salary rows, tax card, payday, payslips (Salary page) ─────────────

/** A 'YYYY-MM' with a month of 01-12, or an error naming the field. */
function requireMonth(value: string, field: string): void {
  if (!isValidYearMonth(value)) throw new Error(`${field} must be 'YYYY-MM' with a month of 01-12, got "${value}"`);
}

/** A real calendar day 'YYYY-MM-DD', or an error naming the field. */
function requireDay(value: string, field: string): void {
  if (!isValidYearMonthDay(value)) throw new Error(`${field} must be a real date 'YYYY-MM-DD', got "${value}"`);
}

/** Notes as the record dialog stores them: trimmed, and absent when blank. */
const cleanNotes = (notes: string | undefined): string | undefined => notes?.trim() || undefined;

/** Replace one row by id with `apply`'s result; the diff lists each changed field. */
function patchRow<T extends { id: string }>(
  list: T[] | undefined, id: string, path: string, what: string, apply: (row: T) => T,
): { list: T[]; changes: FieldChange[] } {
  const rows = [...(list ?? [])];
  const idx = rows.findIndex((r) => r.id === id);
  if (idx === -1) throw new Error(`no ${what} with id "${id}"`);
  const before = rows[idx];
  rows[idx] = apply({ ...before });
  return { list: rows, changes: rowChanges(path, id, before, rows[idx]) };
}

/** Throw when no field besides the id was given (an update that would change nothing). */
function requireFields(args: object, what: string): void {
  if (Object.entries(args).every(([k, v]) => k === 'id' || v === undefined)) throw new Error(`no ${what} fields provided`);
}

/** The editable fields of a job, as the Salary page's job dialog has them. */
export interface JobFields {
  employer?: string;
  role?: string;
  startDate?: string;
  /** Last month worked 'YYYY-MM'; null = a current job. */
  endDate?: string | null;
  contractedHoursPerWeek?: number;
  /** Extra gross per year from on-call; null = none. */
  onCallAnnual?: number | null;
  /** kr per hour the client pays, ex. VAT; null = none. */
  billingRate?: number | null;
  /** Commission as percent of what is invoiced; null = none. */
  commissionPct?: number | null;
}

function checkJob(job: JobEntry): void {
  if (!job.employer.trim()) throw new Error('employer must not be blank');
  requireMonth(job.startDate, 'startDate');
  // Imported data may store a current job's end as undefined or '' (the app
  // writes null); treat those as current so the job stays editable.
  if (job.endDate != null && job.endDate !== '') {
    requireMonth(job.endDate, 'endDate');
    if (job.endDate < job.startDate) throw new Error(`endDate ${job.endDate} is before startDate ${job.startDate}`);
  }
}

/**
 * Add a job as the job dialog does. An initial salary (above 0) also records a
 * salary entry of type "initial" from the start month (writes `salaries`). A new
 * current job (no endDate) ends every earlier current job the month before it
 * starts, unless endPreviousJobs is false (concurrent jobs), as the dialog's
 * checkbox does (checked by default).
 */
export function addJob(
  blob: ExportPayload,
  args: JobFields & {
    id: string; employer: string; startDate: string;
    initialSalary?: { id: string; grossAnnual: number };
    endPreviousJobs?: boolean;
  },
): FieldChange[] {
  const job: JobEntry = {
    id: args.id,
    startDate: args.startDate,
    endDate: args.endDate ?? null,
    employer: args.employer.trim(),
    role: (args.role ?? '').trim(),
    contractedHoursPerWeek: args.contractedHoursPerWeek ?? 37.5,
    onCallAnnual: args.onCallAnnual ?? null,
    ...(args.billingRate != null ? { billingRate: args.billingRate } : {}),
    ...(args.commissionPct != null ? { commissionPct: args.commissionPct } : {}),
  };
  checkJob(job);
  if (args.initialSalary && !(args.initialSalary.grossAnnual > 0)) throw new Error('initialSalary.grossAnnual must be above 0');
  const changes: FieldChange[] = [diff(`jobs[${job.id}]`, null, job)];
  let jobs = [...(blob.jobs ?? [])];
  if (job.endDate === null && args.endPreviousJobs !== false) {
    const prevEnd = addMonthsKey(job.startDate, -1);
    jobs = jobs.map((j) => {
      if (j.endDate || !(j.startDate < job.startDate)) return j;
      changes.push(diff(`jobs[${j.id}].endDate`, null, prevEnd));
      return { ...j, endDate: prevEnd };
    });
  }
  blob.jobs = [...jobs, job];
  if (args.initialSalary) {
    const salary: SalaryEntry = {
      id: args.initialSalary.id, jobId: job.id, effectiveDate: job.startDate,
      grossAnnual: args.initialSalary.grossAnnual, changeType: 'initial',
    };
    blob.salaries = [...(blob.salaries ?? []), salary];
    changes.push(diff(`salaries[${salary.id}]`, null, salary));
  }
  return changes;
}

/** Change a job as the job dialog does (endDate ends it, null makes it current again). Only given fields change. */
export function updateJob(blob: ExportPayload, args: JobFields & { id: string }): FieldChange[] {
  requireFields(args, 'job');
  const { list, changes } = patchRow(blob.jobs, args.id, 'jobs', 'job', (j) => {
    if (args.employer !== undefined) j.employer = args.employer.trim();
    if (args.role !== undefined) j.role = args.role.trim();
    if (args.startDate !== undefined) j.startDate = args.startDate;
    if (args.endDate !== undefined) j.endDate = args.endDate;
    if (args.contractedHoursPerWeek !== undefined) j.contractedHoursPerWeek = args.contractedHoursPerWeek;
    if (args.onCallAnnual !== undefined) j.onCallAnnual = args.onCallAnnual;
    if (args.billingRate !== undefined) setOpt(j, 'billingRate', args.billingRate ?? undefined);
    if (args.commissionPct !== undefined) setOpt(j, 'commissionPct', args.commissionPct ?? undefined);
    checkJob(j);
    return j;
  });
  blob.jobs = list;
  return changes;
}

/** The `pension` field changes between `before` and `after`, one per changed key. */
function pensionChanges(before: Pension, after: Pension): FieldChange[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])] as (keyof Pension)[];
  return keys
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => diff(`pension.${k}`, before[k] ?? null, after[k] ?? null));
}

/**
 * Remove a job as FinanceContext.removeJob does: its salary, bonus, overtime,
 * hours and billed-hours rows go too, OTP posted for its bonuses and overtime stops holding back
 * other pay, and an OTP scheme linked to it falls back to every job's pay from
 * the next unposted month (`pension`).
 */
export function deleteJob(blob: ExportPayload, args: { id: string }, monthKey = osloMonthKey()): FieldChange[] {
  const jobsBefore = blob.jobs ?? [];
  const salariesBefore = blob.salaries ?? [];
  const bonusesBefore = blob.bonuses ?? [];
  const overtimeBefore = blob.overtime ?? [];
  const { list, changes } = removeById(jobsBefore, args.id, 'jobs', 'job');
  blob.jobs = list;
  const salaries = splitJobRows(salariesBefore, args.id);
  if (salaries.removed.length > 0) {
    blob.salaries = salaries.kept;
    for (const r of salaries.removed) changes.push(diff(`salaries[${r.id}]`, r, null));
  }
  const bonuses = splitJobRows(bonusesBefore, args.id);
  if (bonuses.removed.length > 0) {
    blob.bonuses = bonuses.kept;
    for (const r of bonuses.removed) changes.push(diff(`bonuses[${r.id}]`, r, null));
  }
  const overtime = splitJobRows(overtimeBefore, args.id);
  if (overtime.removed.length > 0) {
    blob.overtime = overtime.kept;
    for (const r of overtime.removed) changes.push(diff(`overtime[${r.id}]`, r, null));
  }
  const hours = splitJobRows(blob.hoursSnapshots ?? [], args.id);
  if (hours.removed.length > 0) {
    blob.hoursSnapshots = hours.kept;
    for (const r of hours.removed) changes.push(diff(`hoursSnapshots[${r.id}]`, r, null));
  }
  const billed = splitJobRows(blob.billedHours ?? [], args.id);
  if (billed.removed.length > 0) {
    blob.billedHours = billed.kept;
    for (const r of billed.removed) changes.push(diff(`billedHours[${r.id}]`, r, null));
  }
  const pension = blob.pension;
  if (pension) {
    const next = pensionAfterJobRemoved(pension, args.id, salariesBefore, jobsBefore, bonusesBefore, overtimeBefore, monthKey);
    if (next !== pension) {
      blob.pension = next;
      changes.push(...pensionChanges(pension, next));
    }
  }
  return changes;
}

/**
 * After a bonus or overtime row is deleted or edited (`before` holds the rows
 * as they were), make an OTP record of older data per row on those rows, as
 * FinanceContext's bonus and overtime writers do (`pensionBeforePayChange`).
 */
function otpRecordPerRow(
  blob: ExportPayload,
  before: { bonuses: BonusEntry[]; overtime: OvertimeEntry[] },
  monthKey: string,
): FieldChange[] {
  const pension = blob.pension;
  if (!pension) return [];
  const jobs = blob.jobs ?? [];
  const pay = otpPayBasis({ salaries: blob.salaries ?? [], jobs, ...before }, monthKey);
  const next = pensionBeforePayChange(pension, pay, before.bonuses, before.overtime, jobs, monthKey);
  if (next === pension) return [];
  blob.pension = next;
  return pensionChanges(pension, next);
}

/** Change a salary entry as the record dialog does. Only given fields change; notes "" clears them. */
export function updateSalary(
  blob: ExportPayload,
  args: { id: string; jobId?: string; effectiveDate?: string; grossAnnual?: number; changeType?: SalaryChangeType; notes?: string },
): FieldChange[] {
  requireFields(args, 'salary');
  if (args.jobId !== undefined) requireJob(blob, args.jobId);
  if (args.effectiveDate !== undefined) requireMonth(args.effectiveDate, 'effectiveDate');
  const { list, changes } = patchRow(blob.salaries, args.id, 'salaries', 'salary entry', (s) => {
    if (args.jobId !== undefined) s.jobId = args.jobId;
    if (args.effectiveDate !== undefined) s.effectiveDate = args.effectiveDate;
    if (args.grossAnnual !== undefined) s.grossAnnual = args.grossAnnual;
    if (args.changeType !== undefined) s.changeType = args.changeType;
    if (args.notes !== undefined) setOpt(s, 'notes', cleanNotes(args.notes));
    return s;
  });
  blob.salaries = list;
  return changes;
}

export function deleteSalary(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.salaries ?? [], args.id, 'salaries', 'salary entry');
  blob.salaries = list;
  return changes;
}

/** The job link of a bonus, overtime or hours row: a job id, or null for unassigned. */
function applyJobLink<T extends { jobId?: string }>(blob: ExportPayload, row: T, jobId: string | null | undefined): void {
  if (jobId === undefined) return;
  if (jobId !== null) requireJob(blob, jobId);
  setOpt(row, 'jobId', (jobId ?? undefined) as T['jobId']);
}

/** Change a bonus as the record dialog does. jobId null makes it unassigned. Only given fields change. */
export function updateBonus(
  blob: ExportPayload,
  args: { id: string; date?: string; amount?: number; type?: BonusType; jobId?: string | null; includeInBudget?: boolean; holidayPay?: boolean; notes?: string },
  monthKey = osloMonthKey(),
): FieldChange[] {
  requireFields(args, 'bonus');
  const before = { bonuses: blob.bonuses ?? [], overtime: blob.overtime ?? [] };
  if (args.date !== undefined) requireDay(args.date, 'date');
  const { list, changes } = patchRow(blob.bonuses, args.id, 'bonuses', 'bonus', (b) => {
    if (args.date !== undefined) b.date = args.date;
    if (args.amount !== undefined) b.amount = args.amount;
    if (args.type !== undefined) b.type = args.type;
    applyJobLink(blob, b, args.jobId);
    // Only a change of type or job can make one; a payslip can store a commission with no job.
    if (b.type === 'commission' && !b.jobId && (args.type !== undefined || args.jobId !== undefined)) throw new Error(COMMISSION_NEEDS_JOB);
    if (args.includeInBudget !== undefined) setOpt(b, 'includeInBudget', args.includeInBudget || undefined);
    if (args.type !== undefined || args.holidayPay !== undefined) setOpt(b, 'holidayPay', holidayPayChoice(b.type, args.holidayPay ?? b.holidayPay).holidayPay);
    if (args.notes !== undefined) setOpt(b, 'notes', cleanNotes(args.notes));
    return b;
  });
  blob.bonuses = list;
  return [...changes, ...otpRecordPerRow(blob, before, monthKey)];
}

export function deleteBonus(blob: ExportPayload, args: { id: string }, monthKey = osloMonthKey()): FieldChange[] {
  const before = { bonuses: blob.bonuses ?? [], overtime: blob.overtime ?? [] };
  const { list, changes } = removeById(blob.bonuses ?? [], args.id, 'bonuses', 'bonus');
  blob.bonuses = list;
  return [...changes, ...otpRecordPerRow(blob, before, monthKey)];
}

export function addOvertime(blob: ExportPayload, args: OvertimeEntry): FieldChange[] {
  requireDay(args.date, 'date');
  if (args.jobId) requireJob(blob, args.jobId);
  const notes = cleanNotes(args.notes);
  const row: OvertimeEntry = {
    id: args.id,
    date: args.date,
    hours: args.hours,
    amount: args.amount,
    ...(args.kind ? { kind: args.kind } : {}),
    ...(args.jobId ? { jobId: args.jobId } : {}),
    ...(args.includeInBudget ? { includeInBudget: true } : {}),
    ...(notes ? { notes } : {}),
  };
  blob.overtime = [...(blob.overtime ?? []), row];
  return [diff(`overtime[${row.id}]`, null, row)];
}

/** Change an overtime row as the record dialog does. jobId null makes it unassigned, kind null makes it overtime. Only given fields change. */
export function updateOvertime(
  blob: ExportPayload,
  args: { id: string; date?: string; hours?: number; amount?: number; kind?: 'onCall' | null; jobId?: string | null; includeInBudget?: boolean; notes?: string },
  monthKey = osloMonthKey(),
): FieldChange[] {
  requireFields(args, 'overtime');
  const before = { bonuses: blob.bonuses ?? [], overtime: blob.overtime ?? [] };
  if (args.date !== undefined) requireDay(args.date, 'date');
  const { list, changes } = patchRow(blob.overtime, args.id, 'overtime', 'overtime row', (o) => {
    if (args.date !== undefined) o.date = args.date;
    if (args.hours !== undefined) o.hours = args.hours;
    if (args.amount !== undefined) o.amount = args.amount;
    if (args.kind !== undefined) setOpt(o, 'kind', args.kind ?? undefined);
    applyJobLink(blob, o, args.jobId);
    if (args.includeInBudget !== undefined) setOpt(o, 'includeInBudget', args.includeInBudget || undefined);
    if (args.notes !== undefined) setOpt(o, 'notes', cleanNotes(args.notes));
    return o;
  });
  blob.overtime = list;
  return [...changes, ...otpRecordPerRow(blob, before, monthKey)];
}

export function deleteOvertime(blob: ExportPayload, args: { id: string }, monthKey = osloMonthKey()): FieldChange[] {
  const before = { bonuses: blob.bonuses ?? [], overtime: blob.overtime ?? [] };
  const { list, changes } = removeById(blob.overtime ?? [], args.id, 'overtime', 'overtime row');
  blob.overtime = list;
  return [...changes, ...otpRecordPerRow(blob, before, monthKey)];
}

export function addHoursSnapshot(blob: ExportPayload, args: HoursSnapshot): FieldChange[] {
  requireMonth(args.periodMonth, 'periodMonth');
  if (args.jobId) requireJob(blob, args.jobId);
  const notes = cleanNotes(args.notes);
  const row: HoursSnapshot = {
    id: args.id,
    periodMonth: args.periodMonth,
    actualHoursPerWeek: args.actualHoursPerWeek,
    ...(args.jobId ? { jobId: args.jobId } : {}),
    ...(notes ? { notes } : {}),
  };
  blob.hoursSnapshots = [...(blob.hoursSnapshots ?? []), row];
  return [diff(`hoursSnapshots[${row.id}]`, null, row)];
}

/** Change an hours row as the record dialog does. jobId null makes it unassigned. Only given fields change. */
export function updateHoursSnapshot(
  blob: ExportPayload,
  args: { id: string; periodMonth?: string; actualHoursPerWeek?: number; jobId?: string | null; notes?: string },
): FieldChange[] {
  requireFields(args, 'hours');
  if (args.periodMonth !== undefined) requireMonth(args.periodMonth, 'periodMonth');
  const { list, changes } = patchRow(blob.hoursSnapshots, args.id, 'hoursSnapshots', 'hours row', (h) => {
    if (args.periodMonth !== undefined) h.periodMonth = args.periodMonth;
    if (args.actualHoursPerWeek !== undefined) h.actualHoursPerWeek = args.actualHoursPerWeek;
    applyJobLink(blob, h, args.jobId);
    if (args.notes !== undefined) setOpt(h, 'notes', cleanNotes(args.notes));
    return h;
  });
  blob.hoursSnapshots = list;
  return changes;
}

export function deleteHoursSnapshot(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.hoursSnapshots ?? [], args.id, 'hoursSnapshots', 'hours row');
  blob.hoursSnapshots = list;
  return changes;
}

export function addBilledHours(blob: ExportPayload, args: Omit<BilledHoursEntry, 'rate'> & { rate?: number }): FieldChange[] {
  requireMonth(args.periodMonth, 'periodMonth');
  requireJob(blob, args.jobId);
  const rate = args.rate ?? blob.jobs?.find((j) => j.id === args.jobId)?.billingRate;
  if (rate === undefined) throw new Error('rate is required: the job has no billingRate');
  const notes = cleanNotes(args.notes);
  const row: BilledHoursEntry = {
    id: args.id, jobId: args.jobId, periodMonth: args.periodMonth, hours: args.hours, rate, ...(notes ? { notes } : {}),
  };
  blob.billedHours = [...(blob.billedHours ?? []), row];
  return [diff(`billedHours[${row.id}]`, null, row)];
}

/** Change a billed-hours row as the record dialog does. Only given fields change. */
export function updateBilledHours(
  blob: ExportPayload,
  args: { id: string; periodMonth?: string; jobId?: string; hours?: number; rate?: number; notes?: string },
): FieldChange[] {
  requireFields(args, 'billed hours');
  if (args.periodMonth !== undefined) requireMonth(args.periodMonth, 'periodMonth');
  if (args.jobId !== undefined) requireJob(blob, args.jobId);
  const { list, changes } = patchRow(blob.billedHours, args.id, 'billedHours', 'billed-hours row', (h) => {
    if (args.periodMonth !== undefined) h.periodMonth = args.periodMonth;
    if (args.jobId !== undefined) h.jobId = args.jobId;
    if (args.hours !== undefined) h.hours = args.hours;
    if (args.rate !== undefined) h.rate = args.rate;
    if (args.notes !== undefined) setOpt(h, 'notes', cleanNotes(args.notes));
    return h;
  });
  blob.billedHours = list;
  return changes;
}

export function deleteBilledHours(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const { list, changes } = removeById(blob.billedHours ?? [], args.id, 'billedHours', 'billed-hours row');
  blob.billedHours = list;
  return changes;
}

export const PAY_PERIODS: readonly PayPeriod[] = ['month', '14d', 'week'];

/**
 * Set the skattekort as TaxCardSection does: a table card (four-digit table
 * number and pay period, default the stored period or monthly pay) or a percent
 * card (0-100), for `year` (default this year: the app only uses a card for its
 * own year). kind "none" removes it.
 */
export function setTaxCard(
  blob: ExportPayload,
  args: { kind: 'table' | 'percent' | 'none'; table?: string; period?: PayPeriod; pct?: number; year?: number },
  thisYear = Number(osloMonthKey().slice(0, 4)),
): FieldChange[] {
  const before = blob.taxCard ?? null;
  const year = args.year ?? thisYear;
  let card: TaxCard | null = null;
  if (args.kind === 'table') {
    if (args.pct !== undefined) throw new Error('pct is only for kind "percent"');
    if (args.table === undefined || !parseTableNumber(args.table)) throw new Error('table must be a tax table number Skatteetaten publishes: 8000-8400 or 9010-9400 in steps of 10, or a special table such as 7300 or 6300');
    const period = args.period ?? (before?.kind === 'table' ? before.period : undefined) ?? 'month';
    card = { kind: 'table', table: args.table.trim(), period, year };
  } else if (args.kind === 'percent') {
    if (args.table !== undefined || args.period !== undefined) throw new Error('table and period are only for kind "table"');
    if (args.pct === undefined) throw new Error('pct is required for kind "percent"');
    card = { kind: 'percent', pct: args.pct, year };
  } else if (args.table !== undefined || args.period !== undefined || args.pct !== undefined || args.year !== undefined) {
    throw new Error('kind "none" takes no other fields');
  }
  if (card && !sanitizeTaxCard(card)) throw new Error('not a valid tax card (year 2000-2100, percent 0-100)');
  blob.taxCard = card;
  return [diff('taxCard', before, card)];
}

/** Set the payday (day of month 1-31), or 0 to unset it, as PaydayField does. */
export function setPayday(blob: ExportPayload, args: { day: number }): FieldChange[] {
  if (!Number.isInteger(args.day) || args.day < 0 || args.day > 31) throw new Error('day must be a whole number 0-31 (0 unsets it)');
  const before = blob.payday ?? 0;
  blob.payday = args.day;
  return [diff('payday', before, args.day)];
}

/**
 * Store one month's payslip figures as PayslipImportModal does, and set that
 * month's income override to the net pay (writes `monthlyIncomes`), as the
 * import does. gross, tax and base default to 0; holidayPay is left out when not given.
 * `reimbursements` (the slip's expense refund lines) are stored on the payslip
 * and matched to open outlays paid on or before the month's payday, which are
 * marked refunded with source 'payslip', as the import does. The payday is the
 * slip's own pay date when the app's import stored it, else the nominal day the app shows (a day past the month's length lands on its last
 * day; no weekend shift), or the month's end without a payday. Omitted, the
 * lines already stored for the month stay and nothing is matched again; [] or
 * null replaces or removes them. When lines are replaced or removed, the
 * month's earlier payslip matches are opened first. The report lists matched
 * and unmatched lines, the outlay an unmatched line may pay back in part
 * (`suggested`, nothing is saved for it) and the earlier matches opened again.
 */
export function setPayslip(
  blob: ExportPayload,
  args: {
    month: string; net: number; gross?: number; tax?: number; base?: number; holidayPay?: number;
    reimbursements?: { ref: string; amount: number }[] | null;
  },
): { changes: FieldChange[]; report: { refunds: (PayslipRefundResult & { suggested?: { ref: string; amount: number; id: string }[] }) | null; reopened: string[] } } {
  requireMonth(args.month, 'month');
  const before = blob.payslips?.[args.month] ?? null;
  const lines = args.reimbursements === undefined
    ? before?.reimbursements
    : args.reimbursements?.map(({ ref, amount }) => ({ ref, amount }));
  const payslip: MonthlyPayslip = {
    gross: args.gross ?? 0, net: args.net, tax: args.tax ?? 0, base: args.base ?? 0,
    ...(args.holidayPay !== undefined ? { holidayPay: args.holidayPay } : {}),
    ...(lines ? { reimbursements: lines } : {}),
    ...(before?.payDate ? { payDate: before.payDate } : {}),
  };
  blob.payslips = { ...(blob.payslips ?? {}), [args.month]: payslip };
  const incomeBefore = blob.monthlyIncomes?.[args.month] ?? null;
  blob.monthlyIncomes = { ...(blob.monthlyIncomes ?? {}), [args.month]: args.net };
  const changes = [diff(`payslips.${args.month}`, before, payslip), diff(`monthlyIncomes.${args.month}`, incomeBefore, args.net)];
  if (args.reimbursements === undefined) return { changes, report: { refunds: null, reopened: [] } };

  const payDate = payslipPayDate(before, args.month, blob.payday ?? 0);
  const txBefore = blob.dailyTransactions ?? [];
  const { txs, result, reopened } = applyPayslipRefunds(txBefore, lines ?? [], args.month, payDate);
  if (txs !== txBefore) {
    blob.dailyTransactions = txs;
    txs.forEach((tx, i) => {
      if (tx !== txBefore[i]) changes.push(...rowChanges('dailyTransactions', tx.id, txBefore[i], tx));
    });
  }
  const suggested = result.unmatched.flatMap(({ ref, amount }) => {
    const row = suggestedPartialRefund(txs, { ref, amount }, payDate, args.month, lines ?? []);
    return row ? [{ ref, amount, id: row.id }] : [];
  });
  return { changes, report: { refunds: lines ? { ...result, ...(suggested.length ? { suggested } : {}) } : null, reopened } };
}

/** Remove one month's payslip, as the Budget page does. The month's income override stays. */
export function deletePayslip(blob: ExportPayload, args: { month: string }): FieldChange[] {
  const payslips = { ...(blob.payslips ?? {}) };
  const before = payslips[args.month];
  if (!before) throw new Error(`no payslip for ${args.month}`);
  delete payslips[args.month];
  blob.payslips = payslips;
  return [diff(`payslips.${args.month}`, before, null)];
}

// ── Pension page ────────────────────────────────────────────────────────────

/** The Pension page fields stored as given, with the range its inputs allow. */
export const PENSION_NUMBER_RANGES = {
  otpBalance: [-Infinity, Infinity],
  pkbBalance: [0, Infinity],
  otpEmployerPct: [0, 10],
  otpEmployeePct: [0, 5],
  otpGrowthRate: [0, 12],
  ipsBalance: [-Infinity, Infinity],
  ipsAnnualContribution: [0, ipsMaxDeduction()],
  ipsGrowthRate: [0, 12],
  folketrygdBeholdning: [0, Infinity],
  pensionPayoutYears: [5, 30],
  retirementAge: [62, 75],
  birthYear: [0, 2100],
} as const satisfies Partial<Record<keyof Pension, readonly [number, number]>>;
export type PensionNumberKey = keyof typeof PENSION_NUMBER_RANGES;
const PENSION_WHOLE: readonly PensionNumberKey[] = ['pensionPayoutYears', 'retirementAge', 'birthYear'];

/** What the OTP card's restore-defaults button sets back (restorePensionAssumptionDefaults). */
export const PENSION_ASSUMPTION_KEYS = [
  'otpEmployerPct', 'otpEmployeePct', 'otpGrowthRate', 'ipsGrowthRate', 'retirementAge',
] as const satisfies readonly PensionNumberKey[];

export type PensionFields = Partial<Record<PensionNumberKey, number>> & {
  folketrygdSingle?: boolean;
  afpEligible?: boolean;
  otpIncludesBonuses?: boolean;
  otpIncludesOvertime?: boolean;
  otpIncludesOnCall?: boolean;
  otpUsesLastYearPay?: boolean;
  /** A job id, or null for every job's pay. */
  otpJobId?: string | null;
  otpAutoPost?: boolean;
  ipsAutoPost?: boolean;
  restoreAssumptionDefaults?: boolean;
  /** The whole list of pension from abroad; a row without an id is new. */
  foreignPensions?: (Omit<ForeignPension, 'id'> & { id?: string })[];
};

/**
 * The given rows as the page's dialog stores them. A field the row's kind or tax
 * does not use, and one that is missing, is refused rather than dropped or guessed.
 */
function foreignPensionList(before: ForeignPension[], rows: NonNullable<PensionFields['foreignPensions']>): ForeignPension[] | undefined {
  const known = new Set(before.map((r) => r.id));
  const ids = rows.map((r) => r.id).filter((id) => id !== undefined);
  if (new Set(ids).size !== ids.length) throw new Error('foreignPensions has the same id twice');
  const list = rows.map((r) => {
    const refuse = (msg: string): never => { throw new Error(`foreignPensions "${r.name}": ${msg}`); };
    if (r.id !== undefined && !known.has(r.id)) refuse(`no row with id "${r.id}"; leave id out for a new row`);
    if (!r.name.trim() || !r.country.trim()) refuse('name and country are required');
    if (r.kind === 'account' && (r.growthRate === undefined || r.payoutYears === undefined)) refuse('an account needs growthRate and payoutYears');
    if (r.kind === 'account' && r.per !== undefined) refuse('per is only for kind income');
    if (r.kind === 'income' && r.per === undefined) refuse('an income needs per (month or year)');
    if (r.kind === 'income' && (r.growthRate !== undefined || r.payoutYears !== undefined || r.inWealthTax)) refuse('growthRate, payoutYears and inWealthTax are only for kind account');
    if ((r.tax === 'percent') !== (r.taxPct !== undefined)) refuse('taxPct goes with tax percent, and only then');
    return { ...r, id: r.id ?? crypto.randomUUID(), name: r.name.trim(), country: r.country.trim() };
  });
  return list.length > 0 ? readForeignPensions(list) : undefined;
}

/**
 * Change the Pension page's settings as the page does. Plain fields are stored
 * as given, in the page's ranges. The OTP base switches (bonuses, overtime,
 * on-call, last year's pay, the job link) go through changeOtpScheme one at a time, as the page's controls do,
 * so the auto-post record is rebased. Switching an auto-post on stamps the month
 * (and, for OTP, the bonus baseline) as the page's toggle does, and is refused
 * when the page disables the toggle (nothing to post). Order: plain fields
 * (rates included, so a rebase in the same call uses the new rates), then the
 * OTP base, then the auto-posts. Touches only `pension` and `touched` (the
 * balances given, and on a restore the paths it takes out). The tool also refuses
 * the posting fields while a posting is due (assertPensionPostingsSettled).
 */
export function updatePension(blob: ExportPayload, args: PensionFields, monthKey = osloMonthKey()): FieldChange[] {
  if (Object.values(args).every((v) => v === undefined)) throw new Error('no pension fields provided');
  const cur: Pension = { ...DEFAULT_PENSION, ...blob.pension };
  let p: Pension = { ...cur };
  if (args.restoreAssumptionDefaults) {
    const both = PENSION_ASSUMPTION_KEYS.filter((k) => args[k] !== undefined);
    if (both.length > 0) throw new Error(`restoreAssumptionDefaults sets ${both.join(', ')} to the default; do not also give them`);
    for (const k of PENSION_ASSUMPTION_KEYS) p = { ...p, [k]: DEFAULT_PENSION[k] };
  }
  for (const key of Object.keys(PENSION_NUMBER_RANGES) as PensionNumberKey[]) {
    const v = args[key];
    if (v === undefined) continue;
    const [min, max] = PENSION_NUMBER_RANGES[key];
    const whole = PENSION_WHOLE.includes(key);
    if (!Number.isFinite(v) || v < min || v > max || (whole && !Number.isInteger(v))) {
      const range = min === -Infinity ? 'a finite number' : max === Infinity ? `${min} or more` : `${min}-${max}`;
      throw new Error(`${key} must be ${whole ? 'a whole number ' : ''}${range}`);
    }
    p = { ...p, [key]: v };
  }
  if (args.birthYear !== undefined) {
    // The page shows the year read-only when the profile has a birth date; the same year is a no-op.
    if (blob.profile?.birthDate && args.birthYear !== cur.birthYear) throw new Error('the birth year comes from the profile birth date; change it with edit_settings action set_profile');
    if (args.birthYear !== 0 && args.birthYear < 1900) throw new Error('birthYear must be 0 (unset) or 1900-2100');
  }
  if (args.folketrygdSingle !== undefined) p = { ...p, folketrygdSingle: args.folketrygdSingle };
  if (args.afpEligible !== undefined) p = { ...p, afpEligible: args.afpEligible };
  if (args.foreignPensions !== undefined) p = { ...p, foreignPensions: foreignPensionList(readForeignPensions(cur.foreignPensions), args.foreignPensions) };

  const jobs = blob.jobs ?? [];
  const bonuses = blob.bonuses ?? [];
  const overtime = blob.overtime ?? [];
  const pay = { salaries: blob.salaries ?? [], jobs, bonuses, overtime };
  const basis = otpPayBasis(pay, monthKey);
  if (args.otpJobId && !jobs.some((j) => j.id === args.otpJobId)) throw new Error(`no job with id "${args.otpJobId}"`);
  const scheme: OtpBaseScheme[] = [];
  if (args.otpIncludesBonuses !== undefined && args.otpIncludesBonuses !== (p.otpIncludesBonuses === true)) {
    scheme.push({ otpIncludesBonuses: args.otpIncludesBonuses });
  }
  if (args.otpIncludesOvertime !== undefined && args.otpIncludesOvertime !== (p.otpIncludesOvertime === true)) {
    scheme.push({ otpIncludesOvertime: args.otpIncludesOvertime });
  }
  if (args.otpIncludesOnCall !== undefined && args.otpIncludesOnCall !== (p.otpIncludesOnCall !== false)) {
    scheme.push({ otpIncludesOnCall: args.otpIncludesOnCall });
  }
  if (args.otpUsesLastYearPay !== undefined && args.otpUsesLastYearPay !== (p.otpUsesLastYearPay === true)) {
    scheme.push({ otpUsesLastYearPay: args.otpUsesLastYearPay });
  }
  // The page's select shows the resolved link: a link to a job that is gone reads as every job.
  if (args.otpJobId !== undefined && (args.otpJobId || undefined) !== otpSchemeFor(p, jobs).otpJobId) {
    scheme.push({ otpJobId: args.otpJobId || undefined });
  }
  for (const patch of scheme) p = changeOtpScheme(p, patch, basis, bonuses, overtime, jobs, monthKey);

  if (args.otpAutoPost !== undefined && args.otpAutoPost !== p.otpAutoPost) {
    if (args.otpAutoPost) {
      const yearly = otpAnnualContribution(
        otpYearBase(pay, otpSchemeFor(p, jobs), monthKey).base, p.otpEmployerPct + p.otpEmployeePct, taxYearNow());
      if (!(yearly > 0)) throw new Error('OTP auto-post needs a recorded salary and an OTP rate above 0');
      const next = switchAutoPostOn(otpSchemeFor(p, jobs), 'otp', basis, bonuses, monthKey, overtime);
      p = {
        ...p, otpAutoPost: true, otpLastPostedMonth: next.otpLastPostedMonth,
        otpBonusPosted: next.otpBonusPosted, otpBonusPostedByYear: next.otpBonusPostedByYear,
      };
    } else {
      p = { ...p, otpAutoPost: false };
    }
  }
  if (args.ipsAutoPost !== undefined && args.ipsAutoPost !== p.ipsAutoPost) {
    if (args.ipsAutoPost) {
      if (!(Math.min(p.ipsAnnualContribution, ipsMaxDeduction()) > 0)) throw new Error('IPS auto-post needs a yearly IPS contribution above 0');
      p = { ...p, ipsAutoPost: true, ipsLastPostedMonth: switchAutoPostOn(p, 'ips', basis, bonuses, monthKey).ipsLastPostedMonth };
    } else {
      p = { ...p, ipsAutoPost: false };
    }
  }

  // Store only the fields that changed, on the slice as it was stored.
  const changes: FieldChange[] = [];
  const out: Record<string, unknown> = { ...(blob.pension ?? DEFAULT_PENSION) };
  const keys = [...new Set([...Object.keys(cur), ...Object.keys(p)])] as (keyof Pension)[];
  for (const k of keys) {
    if (JSON.stringify(cur[k]) === JSON.stringify(p[k])) continue;
    changes.push(diff(`pension.${k}`, cur[k] ?? null, p[k] ?? null));
    if (p[k] === undefined) delete out[k];
    else out[k] = p[k];
  }
  if (changes.length > 0) blob.pension = out as unknown as Pension;
  if (args.restoreAssumptionDefaults) changes.push(...untouch(blob, PENSION_ASSUMPTION_KEYS.map((k) => `pension.${k}`)));
  const balances = (['otpBalance', 'ipsBalance', 'pkbBalance'] as const).filter((k) => args[k] !== undefined);
  changes.push(...confirmPaths(blob, balances.map((k) => `pension.${k}`), monthKey));
  return changes;
}

// ── Company model (employer-cost page, Avansert) ────────────────────────────

export const COMPANY_GROUP_KINDS: readonly CompanyGroupKind[] = ['delivery', 'support'];
export const COMPANY_PAY_TYPES: readonly CompanyPayType[] = ['fixed', 'commission'];
export const COMMISSION_COVERS: readonly CommissionCovers[] = ['pay', 'all'];
export const COST_LINE_PERS: readonly CostLinePer[] = ['company', 'head', 'pctOfSalary'];
export type CompanyGroupFields = Partial<Omit<CompanyGroup, 'id'>>;
export type CompanyCostLineFields = Partial<Omit<CompanyCostLine, 'id'>>;

/** Every value that differs between two sanitized models, rows matched by id. */
export function companyChanges(before: CompanyModel, after: CompanyModel): FieldChange[] {
  const out: FieldChange[] = [];
  const field = (path: string, b: unknown, a: unknown) => {
    if (JSON.stringify(b) !== JSON.stringify(a)) out.push(diff(`companyModel.${path}`, b, a));
  };
  field('mode', before.mode, after.mode);
  field('selfGroupId', before.selfGroupId, after.selfGroupId);
  field('targetMarginPct', before.targetMarginPct ?? null, after.targetMarginPct ?? null);
  for (const part of ['hours', 'bonus', 'levers'] as const) {
    const b = before[part] as unknown as Record<string, unknown>;
    const a = after[part] as unknown as Record<string, unknown>;
    for (const k of Object.keys(a)) field(`${part}.${k}`, b[k], a[k]);
  }
  const rows = <T extends { id: string }>(path: string, b: T[], a: T[]) => {
    for (const x of b) {
      const y = a.find((r) => r.id === x.id);
      if (!y) out.push(diff(`companyModel.${path}[${x.id}]`, x, null));
      else for (const k of Object.keys(y) as (keyof T)[]) field(`${path}[${x.id}].${String(k)}`, x[k] ?? null, y[k]);
    }
    for (const y of a) if (!b.some((x) => x.id === y.id)) out.push(diff(`companyModel.${path}[${y.id}]`, null, y));
  };
  rows('groups', before.groups, after.groups);
  rows('costs', before.costs, after.costs);
  field('self.billablePct', before.self?.billablePct ?? null, after.self?.billablePct ?? null);
  field('self.hourlyRate', before.self?.hourlyRate ?? null, after.self?.hourlyRate ?? null);
  field('market.styrk', before.market?.styrk ?? null, after.market?.styrk ?? null);
  field('leave', before.leave ?? null, after.leave ?? null);
  for (const k of ['resale', 'depreciation', 'financeNet', 'payoutPct', 'owners', 'salaryTarget', 'clientLoss', 'hire', 'cash'] as const) field(k, before[k] ?? null, after[k] ?? null);
  const bq = before.quick;
  const aq = after.quick;
  if (!bq || !aq) field('quick', bq ?? null, aq ?? null);
  else {
    const answerKeys = new Set([...Object.keys(bq.answers), ...Object.keys(aq.answers)]) as Set<keyof typeof aq.answers>;
    for (const k of answerKeys) field(`quick.answers.${k}`, bq.answers[k] ?? null, aq.answers[k] ?? null);
    field('quick.uncertain', bq.uncertain, aq.uncertain);
    field('quick.dontKnow', bq.dontKnow, aq.dontKnow);
    field('quick.edited', bq.edited, aq.edited);
  }
  const ba = before.accounts;
  const aa = after.accounts;
  if (!ba || !aa) field('accounts', ba ?? null, aa ?? null);
  else {
    // The union of keys, so a fit marker (fittedAt, fitMoves) that is set or dropped shows in the diff.
    const keys = new Set([...Object.keys(ba), ...Object.keys(aa)]) as Set<keyof typeof aa>;
    for (const k of keys) field(`accounts.${k}`, ba[k] ?? null, aa[k] ?? null);
  }
  return out;
}

/**
 * Edit the stored company model (the default model when none is stored, as the
 * app shows it) and store the result sanitized, with your group kept a delivery
 * group. Touches only `companyModel`.
 */
function writeCompany(blob: ExportPayload, edit: (m: CompanyModel) => CompanyModel): FieldChange[] {
  const before = sanitizeCompanyModel(blob.companyModel);
  const edited = sanitizeCompanyModel(ensureDeliverySelf(edit(structuredClone(before))));
  // A change to the groups, the cost lines, your group, your own share or the bonus pool is a hand edit: the quick setup
  // then asks before it builds the model again. A write that changes none of them leaves the flag alone.
  const shape = (m: CompanyModel) => JSON.stringify([m.groups, m.costs, m.selfGroupId, m.self ?? null, m.bonus.poolPct, m.leave ?? null]);
  // Hours, the bonus holiday-pay setting, resale and depreciation are not hand edits, but they move the numbers the fit matched: drop the fit.
  // A resale with no cost moves nothing, so its mark-up alone keeps the fit.
  const numbers = (m: CompanyModel) => JSON.stringify([m.hours, m.bonus.includesHolidayPay, m.resale?.cost ? m.resale : null, m.depreciation ?? 0]);
  const after = shape(edited) !== shape(before) ? markQuickEdited(edited)
    : numbers(edited) !== numbers(before) ? clearAccountsFit(edited) : edited;
  // No stored model: the whole example model is stored now, so say so.
  const changes = blob.companyModel === undefined ? [diff('companyModel', null, after)] : companyChanges(before, after);
  blob.companyModel = after;
  return changes;
}

/** A % of salary cost line above 100 % is a typo for an amount in kr. */
function checkCostLine(line: { per: CostLinePer; amount: number }) {
  if (line.per === 'pctOfSalary' && line.amount > 100) {
    throw new Error('amount is a % of salary when per is "pctOfSalary", so it must be 100 or less');
  }
}

/**
 * Commission needs a delivery group and a %; a group that goes to fixed pay needs
 * a salary, or its people would be free. A new commission % on a group with fixed
 * pay would change nothing, so it is refused; the stored one may be sent back.
 */
function checkGroupPay(g: CompanyGroup, fields: CompanyGroupFields, prev?: CompanyGroup) {
  const changed = (['commissionPct', 'commissionCovers'] as const).filter((k) => fields[k] !== undefined && fields[k] !== prev?.[k]);
  // A support group's own stored row may be sent back too, but not a call that makes the group support and puts it on commission.
  const asked = fields.payType === 'commission' && (prev?.payType !== 'commission' || prev.kind === 'delivery');
  if (g.kind !== 'delivery' && (asked || changed.length > 0)) throw new Error('only a delivery group can be on commission: a support group has fixed pay');
  if (!onCommission(g) && changed.length > 0) throw new Error(`${changed.join(' and ')} is used only for a group on commission: send payType "commission" too`);
  if (onCommission(g) && g.commissionPct === undefined) throw new Error('commissionPct is required for payType "commission"');
  if (prev && onCommission(prev) && !onCommission(g) && fields.avgGross === undefined && g.avgGross <= 0) throw new Error('avgGross is required when the group goes from commission to fixed pay');
}

/**
 * Create (create=true, caller supplies a fresh id) or update a role group. On
 * create, name/kind/count/avgGross are required, and billablePct/hourlyRate too
 * for a delivery group (a support group defaults to 0 for both). A delivery
 * group on commission needs commissionPct in place of avgGross: the pay worked
 * out now (`ctx`, the levers at 0) is then stored as its resting fixed salary, so
 * its people are not free if it goes to fixed pay.
 */
export function upsertCompanyGroup(
  blob: ExportPayload,
  args: { id: string; create: boolean } & CompanyGroupFields,
  ctx?: CompanyContext,
): FieldChange[] {
  const { id, create, ...fields } = args;
  return writeCompany(blob, (m) => {
    if (!create) {
      const prev = m.groups.find((g) => g.id === id);
      // A group that becomes delivery needs a billable share and a rate, as on create.
      if (prev && prev.kind !== 'delivery' && fields.kind === 'delivery'
        && !((fields.billablePct ?? prev.billablePct) > 0 && (fields.hourlyRate ?? prev.hourlyRate) > 0)) {
        throw new Error('billablePct and hourlyRate are required for a delivery group');
      }
      const { list } = patchById(m.groups, id, fields, 'companyModel.groups', 'company group');
      checkGroupPay(list.find((g) => g.id === id)!, fields, prev);
      return { ...m, groups: list };
    }
    if (m.groups.some((g) => g.id === id)) throw new Error(`a company group with id "${id}" already exists`);
    const { name, kind, count, avgGross, billablePct, hourlyRate, realizationPct, payType, commissionPct, commissionCovers } = fields;
    if (!name || !kind || count === undefined || (avgGross === undefined && payType !== 'commission')) {
      throw new Error('name, kind, count and avgGross are required to create a company group');
    }
    if (kind === 'delivery' && (billablePct === undefined || hourlyRate === undefined)) {
      throw new Error('billablePct and hourlyRate are required for a delivery group');
    }
    const group: CompanyGroup = {
      id, name, kind, count, avgGross: avgGross ?? 0,
      billablePct: billablePct ?? 0,
      hourlyRate: hourlyRate ?? 0,
      realizationPct: realizationPct ?? 100,
      ...definedOnly<CompanyGroup>({ payType, commissionPct, commissionCovers }),
    };
    checkGroupPay(group, fields);
    if (avgGross === undefined) {
      group.avgGross = ctx ? Math.round(calcCompany({ ...m, groups: [group] }, ctx, NEUTRAL_LEVERS).groups[0].avgGross) : 0;
      if (group.avgGross <= 0) throw new Error('avgGross is required: the commission pay works out to 0 kr');
    }
    return { ...m, groups: [...m.groups, group] };
  });
}

/** Remove a role group. When it was your group, your group moves to the first delivery group. */
export function deleteCompanyGroup(blob: ExportPayload, args: { id: string }): FieldChange[] {
  return writeCompany(blob, (m) => ({ ...m, groups: removeById(m.groups, args.id, 'companyModel.groups', 'company group').list }));
}

/** Create (create=true, caller supplies a fresh id) or update a cost line. On create, label and amount are required. */
export function upsertCompanyCostLine(
  blob: ExportPayload,
  args: { id: string; create: boolean } & CompanyCostLineFields,
): FieldChange[] {
  const { id, create, ...fields } = args;
  return writeCompany(blob, (m) => {
    if (!create) {
      const { list } = patchById(m.costs, id, fields, 'companyModel.costs', 'company cost line');
      checkCostLine(list.find((c) => c.id === id)!);
      return { ...m, costs: list };
    }
    if (m.costs.some((c) => c.id === id)) throw new Error(`a company cost line with id "${id}" already exists`);
    const { label, amount, per } = fields;
    if (!label || amount === undefined) throw new Error('label and amount are required to create a company cost line');
    const line: CompanyCostLine = { id, label, amount, per: per ?? 'company' };
    checkCostLine(line);
    return { ...m, costs: [...m.costs, line] };
  });
}

export function deleteCompanyCostLine(blob: ExportPayload, args: { id: string }): FieldChange[] {
  return writeCompany(blob, (m) => ({ ...m, costs: removeById(m.costs, args.id, 'companyModel.costs', 'company cost line').list }));
}

export interface CompanySettingsFields {
  mode?: CompanyModel['mode'];
  selfGroupId?: string;
  hours?: Partial<CompanyModel['hours']>;
  bonus?: Partial<CompanyModel['bonus']>;
  levers?: Partial<CompanyLevers>;
  /** A ready scenario of "Hva om": sets its levers (before `levers` above) and turns the client loss on or off. */
  scenario?: CompanyScenarioKey;
  /** The fields of the scenario "clientLoss"; null removes them and turns it off. */
  clientLoss?: Partial<Omit<CompanyClientLoss, 'active'>> | null;
  /** "Penger på konto": only given fields change; null puts one field, or all of them, back to the default. An opening without a year is for the model's year. */
  cash?: { [K in keyof StoredCashFields]: K extends 'openingYear' ? number : number | null } | null;
  /** Target margin on you for the fair salary, % (0-60); null = the consulting margin before bonus (without resale and depreciation). */
  targetMarginPct?: number | null;
  /** Your own billable share and list rate where they differ from your group; null = use the group's. */
  self?: { billablePct?: number; hourlyRate?: number } | null;
  /** Your STYRK-08 occupation for the SSB market pay; null = the default (2512). */
  market?: { styrk: StyrkCode } | null;
  /** Parental leave: FTE on leave and whether the company pays full salary; null = none. */
  leave?: { count?: number; fullPay?: boolean } | null;
  /** "Lagre som utgangspunkt": write the levers (after `levers` above) into the groups and set them to 0. */
  applyLevers?: boolean;
  /** Subcontractors billed on to clients: cost per year and mark-up %; null = none. */
  resale?: { cost?: number; markupPct?: number } | null;
  /** Depreciation, kr per year; null = none. */
  depreciation?: number | null;
  /** Net finance cost, kr per year; null = none. */
  financeNet?: number | null;
  /** Share of the result after tax paid out as dividend, %; null = none. */
  payoutPct?: number | null;
  /** Who owns the company (replaces the list); null = none entered. */
  owners?: CompanyOwner[] | null;
  /** A salary to compare with today's, months on assignment and extra market figures; only given fields change, null removes it. */
  salaryTarget?: { gross?: number; monthsOnAssignment?: number | null; market?: Array<{ label: string; value: number }> } | null;
}

/** Only the defined fields of a patch, so an omitted field keeps its value. */
const definedOnly = <T extends object>(patch: Partial<T> | undefined): Partial<T> =>
  Object.fromEntries(Object.entries(patch ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;

/**
 * Choose a scenario and set the client-loss fields. The loss is never on with a
 * field nobody gave, and fields that would change no number are refused.
 */
function withScenario(m: CompanyModel, scenario: CompanyScenarioKey | undefined, clientLoss: CompanySettingsFields['clientLoss']): CompanyModel {
  if (clientLoss === null) {
    if (scenario === 'clientLoss') throw new Error('clientLoss null turns the client loss off, so it cannot go with scenario "clientLoss"');
    const off = { ...m, clientLoss: undefined };
    return scenario ? chooseScenario(off, scenario) : off;
  }
  const given = definedOnly<Omit<CompanyClientLoss, 'active'>>(clientLoss);
  const next = scenario ? chooseScenario(m, scenario) : m;
  const changed = (Object.keys(given) as (keyof typeof given)[]).some((k) => given[k] !== m.clientLoss?.[k]);
  if (!next.clientLoss?.active) {
    if (changed) throw new Error('clientLoss is used only by the scenario "clientLoss": send scenario "clientLoss" too');
    return next;
  }
  const missing = (['sharePct', 'months', 'fromMonth'] as const).filter((k) => (given[k] ?? m.clientLoss?.[k]) === undefined);
  if (missing.length) throw new Error(`scenario "clientLoss" needs clientLoss with ${missing.join(', ')}: none is stored yet`);
  return { ...next, clientLoss: { ...next.clientLoss, ...given } };
}

export interface CompanyHireFields {
  active: boolean;
  year?: number;
  groupId?: string;
  count?: number;
  fromMonth?: number;
  rampMonths?: number;
  onceEach?: number;
}

/**
 * "Ny ansettelse" on or off. On, it is for the model's year, and a new one needs
 * who, how many and when; the start-up time and the one-time cost begin at the
 * page's estimates. Off keeps the fields.
 */
export function setCompanyHire(blob: ExportPayload, args: CompanyHireFields): FieldChange[] {
  const { active, year, ...rest } = args;
  const given = definedOnly<Omit<CompanyHireFields, 'active' | 'year'>>(rest);
  return writeCompany(blob, (m) => {
    if (!active && !m.hire) throw new Error('no new hire is stored, so there is nothing to turn off');
    const now = taxYearNow();
    if (active && year !== undefined && year !== now) throw new Error(`the model shows ${now}, so a new hire can start in ${now} only (year ${year} was given)`);
    const missing = m.hire ? [] : (['groupId', 'count', 'fromMonth'] as const).filter((k) => given[k] === undefined);
    if (missing.length) throw new Error(`a new hire needs ${missing.join(', ')}: none is stored yet`);
    const next = { ...DEFAULT_HIRE, ...m.hire, ...given, active, year: active ? now : m.hire!.year } as CompanyHire;
    if ((active || given.groupId !== undefined) && !m.groups.some((g) => g.id === next.groupId && g.kind === 'delivery')) {
      throw new Error(`no delivery group with id "${next.groupId}": send a groupId from get_company_model model.groups`);
    }
    return { ...m, hire: next };
  });
}

/** The stored cash fields after a write. The money in the bank and its year go together. */
function withCashFields(stored: StoredCashFields | undefined, given: NonNullable<CompanySettingsFields['cash']>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...stored, ...definedOnly(given) };
  if (given.opening != null) next.openingYear = given.openingYear ?? taxYearNow();
  if (given.openingYear !== undefined && next.opening == null) throw new Error('openingYear needs opening: the money in the bank on 1 January of that year');
  // null = back to the default: the field is not stored.
  return Object.fromEntries(Object.entries(next).filter(([, v]) => v !== null));
}

/** Change the model's settings. Only given fields change; levers are clamped to their slider range. */
export function updateCompanySettings(blob: ExportPayload, args: CompanySettingsFields): FieldChange[] {
  const {
    mode, selfGroupId, hours, bonus, levers, targetMarginPct, self, market, leave, applyLevers: apply,
    resale, depreciation, financeNet, payoutPct, owners, salaryTarget, scenario, clientLoss, cash,
  } = args;
  if (mode === undefined && selfGroupId === undefined && hours === undefined && bonus === undefined
    && levers === undefined && targetMarginPct === undefined && self === undefined && market === undefined
    && leave === undefined && !apply && resale === undefined && depreciation === undefined && financeNet === undefined
    && payoutPct === undefined && owners === undefined && salaryTarget === undefined
    && scenario === undefined && clientLoss === undefined && cash === undefined) {
    throw new Error('no company settings provided');
  }
  return writeCompany(blob, (stored) => {
    const m = withScenario(stored, scenario, clientLoss);
    if (selfGroupId !== undefined && !m.groups.some((g) => g.id === selfGroupId && g.kind === 'delivery')) {
      throw new Error(`no delivery group with id "${selfGroupId}"`);
    }
    // Clamp the levers first, so "apply" writes what the sliders show.
    const next = sanitizeCompanyModel({
      ...m,
      ...(mode !== undefined ? { mode } : {}),
      ...(selfGroupId !== undefined ? { selfGroupId } : {}),
      ...(targetMarginPct !== undefined ? { targetMarginPct } : {}),
      hours: { ...m.hours, ...definedOnly(hours) },
      bonus: { ...m.bonus, ...definedOnly(bonus) },
      levers: { ...m.levers, ...definedOnly(levers) },
      self: self === null ? undefined : { ...m.self, ...definedOnly(self ?? {}) },
      market: market === null ? undefined : market ?? m.market,
      leave: leave === null ? undefined : leave === undefined ? m.leave : { count: 0, fullPay: true, ...m.leave, ...definedOnly(leave) },
      resale: resale === null ? undefined : resale === undefined ? m.resale : { cost: 0, markupPct: DEFAULT_RESALE_MARKUP_PCT, ...m.resale, ...definedOnly(resale) },
      cash: cash ? withCashFields(m.cash, cash) : cash === null ? undefined : m.cash,
      depreciation: depreciation === null ? undefined : depreciation ?? m.depreciation,
      financeNet: financeNet === null ? undefined : financeNet ?? m.financeNet,
      payoutPct: payoutPct === null ? undefined : payoutPct ?? m.payoutPct,
      owners: owners === null ? undefined : owners ?? m.owners,
      salaryTarget: salaryTarget === null ? undefined : salaryTarget === undefined ? m.salaryTarget
        : (({ monthsOnAssignment, ...rest }) => ({
          gross: 0, ...m.salaryTarget, ...definedOnly(rest),
          ...(monthsOnAssignment === null ? { monthsOnAssignment: undefined } : monthsOnAssignment !== undefined ? { monthsOnAssignment } : {}),
        }))(salaryTarget),
    });
    return apply ? applyLevers(next) : next;
  });
}

export interface CompanyQuickSetupArgs {
  /** The quick setup's answers; a missing answer keeps the stored one, else the default. */
  answers?: Partial<QuickAnswers>;
  /** Answers that are a guess ("usikker"); they get a range. Omitted: the stored list. */
  uncertain?: QuickGuessKey[];
  /** Answers that are not known ("vet ikke"); the industry value is used, with a wider range. Omitted: the stored list, without keys answered here. */
  dontKnow?: QuickGuessKey[];
  /** Needed when the groups or cost lines were changed by hand after the last setup. */
  confirmReplace?: boolean;
}

/**
 * "Hurtigoppsett" from chat: build the groups, cost lines and your own share from
 * the answers, as the page's "Bruk svarene" does. A missing answer keeps the
 * stored one (or the industry default on a first setup; parental leave comes from the model). A "vet ikke" answer uses the
 * industry value (an unknown office: one desk per FTE). After a hand edit it
 * refuses unless confirmReplace is true, because the rebuild replaces those edits.
 * Touches only `companyModel`.
 */
export function setupCompanyQuick(blob: ExportPayload, args: CompanyQuickSetupArgs): FieldChange[] {
  const before = sanitizeCompanyModel(blob.companyModel);
  if (quickReplacesHandEdits(before) && args.confirmReplace !== true) {
    throw new Error('the company groups, cost lines, your own share, the bonus pool or parental leave were changed by hand (or set up without the quick setup); '
      + 'the setup replaces those edits. Ask the user, then call again with confirmReplace: true');
  }
  // An omitted list keeps the stored flags. A typed answer is no longer "vet ikke", as in the form.
  const given = new Set(Object.entries(args.answers ?? {}).filter(([, v]) => v !== undefined).map(([k]) => k));
  const answerKeys: Record<QuickGuessKey, (keyof QuickAnswers)[]> = {
    salary: ['salaryLow', 'salaryHigh'], rateAverage: ['rateAverage'], ownBillablePct: ['ownBillablePct'],
    typicalBillablePct: ['typicalBillablePct'], realizationPct: ['realizationPct'], office: ['officeMode', 'desks', 'annualRent'],
  };
  const dontKnow = [...new Set(args.dontKnow ?? (before.quick?.dontKnow ?? []).filter((k) => !answerKeys[k].some((f) => given.has(f))))];
  const uncertain = [...new Set(args.uncertain ?? before.quick?.uncertain ?? [])].filter((k) => !dontKnow.includes(k));
  // A first setup starts from the industry values, with your rate from the calculator when it is set.
  // Parental leave is not in those values, so the model's own leave is kept: the setup must not drop it.
  const answers: QuickAnswers = before.quick
    ? { ...before.quick.answers }
    : {
      ...QUICK_DEFAULTS,
      rateYou: blob.billingConfig?.billedHourly ?? QUICK_DEFAULTS.rateYou,
      ...(before.leave ? { onLeave: before.leave.count, leaveFullPay: before.leave.fullPay } : {}),
    };
  for (const [k, v] of Object.entries(args.answers ?? {})) if (v !== undefined) (answers as unknown as Record<string, unknown>)[k] = v;
  // "vet ikke" resets the answer to the industry value, as the form does.
  for (const k of dontKnow) {
    if (k === 'salary') Object.assign(answers, { salaryLow: QUICK_DEFAULTS.salaryLow, salaryHigh: QUICK_DEFAULTS.salaryHigh });
    else if (k === 'office') { answers.officeMode = QUICK_DEFAULTS.officeMode; delete answers.desks; }
    else answers[k] = QUICK_DEFAULTS[k];
  }
  const labels = blob.lang === 'en' ? translations.en.companyModel.quickLabels : translations.nb.companyModel.quickLabels;
  const after = sanitizeCompanyModel(buildModelFromAnswers(sanitizeQuickAnswers(answers), before, { uncertain, dontKnow, labels }));
  const changes = blob.companyModel === undefined ? [diff('companyModel', null, after)] : companyChanges(before, after);
  blob.companyModel = after;
  return changes;
}

/** Why edit_company_model action calibrate refused, in words for the reader. */
const CALIBRATE_REFUSALS: Record<CalibrateFailure | 'noAccounts', string> = {
  noAccounts: 'no accounts are stored: pass orgnr to fetch them',
  noQuickSetup: 'there is no quick setup to adjust: run edit_company_model action quick_setup first',
  handEdited: 'the groups or cost lines were changed by hand after the quick setup, so its answers no longer describe the model; '
    + 'run edit_company_model action quick_setup again (confirmReplace: true) first',
  currency: 'the accounts are not in NOK, so they cannot be compared with the model',
  // Not reached: the fit marks salary and typicalBillablePct as guesses itself.
  nothingToMove: 'nothing is marked as a guess',
  noSolution: 'no solution within reasonable values (typical billable share 20-100 %, mean salary 300 000-3 000 000 kr); '
    + 'check the resale share (resaleSharePct), whether these are group (KONSERN) or holding accounts, and the number of non-billing staff. '
    + 'Nothing was saved',
};

export interface CalibrateCompanyArgs {
  /** The company model's outside inputs (as the page builds them). */
  ctx: CompanyContext;
  /** Newly fetched accounts to store with the fit; omitted: the stored accounts. */
  accounts?: CompanyAccounts;
}

/**
 * "Gjør modellen lik regnskapet" from chat: store the given accounts (when
 * given), mark salary and the typical billable share as guesses, move them so
 * the model meets the accounts, and mark the accounts as fitted
 * (fitModelToAccounts). Refuses, saving nothing, when there are no accounts or
 * quick setup, the model was edited by hand, the accounts are not in NOK, or
 * there is no solution. Touches only `companyModel`.
 */
export function calibrateCompanyFromAccounts(blob: ExportPayload, args: CalibrateCompanyArgs): FieldChange[] {
  const before = sanitizeCompanyModel(blob.companyModel);
  const accounts = args.accounts ? sanitizeAccounts(args.accounts) : before.accounts;
  if (!accounts) throw new Error(CALIBRATE_REFUSALS.noAccounts);
  const out = fitModelToAccounts({ ...before, accounts }, args.ctx, accounts);
  if (!out.ok) throw new Error(CALIBRATE_REFUSALS[out.reason]);
  const after = sanitizeCompanyModel(out.model);
  const changes = blob.companyModel === undefined ? [diff('companyModel', null, after)] : companyChanges(before, after);
  blob.companyModel = after;
  return changes;
}

// ── Bank account names ──────────────────────────────────────────────────────

/**
 * Give a bank account a custom name, or clear it with an empty name. Mirrors
 * FinanceContext.setAccountLabel: the name is trimmed, and a blank one removes
 * the label so the bank's own name shows again. The key must be an account the
 * app knows: one already named, one on a transaction, or one of `knownKeys`
 * (the connected accounts from the bank status). Touches only `accountLabels`.
 */
export function renameBankAccount(
  blob: ExportPayload,
  args: { key: string; name: string; knownKeys?: string[] },
): FieldChange[] {
  const before = blob.accountLabels ?? {};
  const known = new Set([
    ...Object.keys(before),
    ...(blob.dailyTransactions ?? []).map((t) => t.account).filter((a): a is string => !!a),
    ...(args.knownKeys ?? []),
  ]);
  if (!known.has(args.key)) throw new Error(`no bank account with key "${args.key}" (see get_bank)`);
  const name = args.name.trim();
  const next = { ...before };
  if (name) next[args.key] = name;
  else delete next[args.key];
  if (before[args.key] === next[args.key]) return [];
  blob.accountLabels = next;
  return [diff(`accountLabels[${args.key}]`, before[args.key] ?? null, next[args.key] ?? null)];
}

// ── Savings plan buttons (SavingsAllocationPanel) ───────────────────────────

/**
 * The incomes the allocation panel sizes against in the current month:
 * `planIncome` is the month's budget income (`budgetIncomes`), else the derived
 * net (the panel's `nowIncome`); `viewIncome` is the budget's income for the month (what
 * the month's savings are resolved with).
 */
export interface PlanMonth {
  monthKey: string;
  planIncome: number;
  viewIncome: number;
}

export interface PlanTransferRow {
  id: string;
  kind: 'saving' | 'expense';
  name: string;
  allocationId: string;
  destinationKind: string;
  savingsAccountId?: string;
  debtId?: string;
  mode?: SavingMode;
  amount: number;
  percent?: number;
}

const planSizing = (blob: ExportPayload, month: PlanMonth, creating?: ReadonlySet<string>) => sizeAllocation(
  blob.savingsAllocations ?? [], month.planIncome, blob.fixedExpenses ?? [], blob.savingsTargetPercent ?? 20,
  creating, blob.debts ?? [], blob.housingMode ?? 'first_buyer', blob.assets.savingsAccounts ?? [],
);

/**
 * Turn the savings plan rows that nothing moves to yet into live transfers, as
 * the panel's "create transfers" button does (buildActivation): a savings
 * target becomes a saving, the mortgage or a debt a fixed expense. The first
 * move is next month. Touches `savings` and `fixedExpenses`.
 */
export function createPlanTransfers(
  blob: ExportPayload,
  month: PlanMonth,
  newId: () => string = () => crypto.randomUUID(),
): { changes: FieldChange[]; created: PlanTransferRow[] } {
  const savings = blob.savings ?? [];
  const fixed = blob.fixedExpenses ?? [];
  const housingMode = blob.housingMode ?? 'first_buyer';
  const debts = blob.debts ?? [];
  const plan = planSizing(blob, month).plan;
  if (plan.overAllocated) throw new Error('the savings plan is over-allocated, so it cannot create transfers; fix the plan first');
  // What runs this month already: the month's savings as the budget resolves
  // them, and the live fixed expenses (the current month reads no snapshot).
  const monthSavings = savingsForMonth({
    savings, savingsTargetPercent: blob.savingsTargetPercent ?? 20, savingsMonthOverrides: blob.savingsMonthOverrides ?? {},
    balanceSnapshots: blob.balanceSnapshots ?? {}, fixedExpenses: fixed, savingsAllocations: blob.savingsAllocations, debts, housingMode,
    savingsAccounts: blob.assets.savingsAccounts ?? [],
  }, month.monthKey, month.monthKey, month.viewIncome);
  const creatable = creatableRows(
    plan,
    (blob.assets.savingsAccounts ?? []).map((s) => s.id),
    debts.filter((d) => !d.revolving).map((d) => d.id),
    committedByDestination(monthSavings, fixed, housingMode, {
      debts, savingsAccounts: blob.assets.savingsAccounts ?? [], allocations: blob.savingsAllocations ?? [],
    }),
    savings,
  );
  if (creatable.length === 0) throw new Error('every plan row already has a transfer (or none has a valid target and an amount above 0)');
  const t = blob.lang === 'en' ? translations.en : translations.nb;
  const options = allocationTargetOptions(t, {
    savingsAccounts: blob.assets.savingsAccounts ?? [], debts, housingMode,
    allocations: blob.savingsAllocations ?? [], bsuUsed: blob.assets.bsuUsed,
  });
  const labelFor = (row: { destinationKind: AllocationDestinationKind; savingsAccountId?: string; debtId?: string }) =>
    options.find((o) => o.v === destinationKey(row))?.l ?? t.savingsAllocation.targetMissing;
  const made = buildActivation(
    creatable,
    planSizing(blob, month, new Set(creatable.map((r) => r.id))),
    month.monthKey,
    labelFor,
    newId,
    fixed,
  );
  const changes: FieldChange[] = [];
  if (made.savings.length) {
    blob.savings = [...savings, ...made.savings];
    for (const s of made.savings) changes.push(diff(`savings[${s.id}]`, null, s));
  }
  if (made.expenses.length) {
    blob.fixedExpenses = [...fixed, ...made.expenses];
    for (const e of made.expenses) changes.push(diff(`fixedExpenses[${e.id}]`, null, e));
  }
  const created: PlanTransferRow[] = [
    ...made.savings.map((s) => ({
      id: s.id, kind: 'saving' as const, name: s.name, allocationId: s.allocationId!, destinationKind: s.destinationKind,
      ...(s.savingsAccountId ? { savingsAccountId: s.savingsAccountId } : {}),
      mode: s.mode, amount: s.amount, ...(s.percent !== undefined ? { percent: s.percent } : {}),
    })),
    ...made.expenses.map((e) => ({
      id: e.id, kind: 'expense' as const, name: e.name, allocationId: e.allocationId!, destinationKind: e.destinationKind!,
      ...(e.debtId ? { debtId: e.debtId } : {}), amount: e.amount,
    })),
  ];
  return { changes, created };
}

export interface PlanSyncChange extends AllocationSyncChange {
  name: string;
}

/**
 * Bring the transfers the savings plan created back in line with the plan, as
 * the panel's "sync amounts" button does (allocationSyncPlan): only transfers
 * linked to a plan row by `allocationId` change, never one set up by hand.
 * Touches `savings` and `fixedExpenses`.
 */
export function syncPlanAmounts(blob: ExportPayload, month: PlanMonth): { changes: FieldChange[]; synced: PlanSyncChange[] } {
  const savings = blob.savings ?? [];
  const fixed = blob.fixedExpenses ?? [];
  const sync = allocationSyncPlan(planSizing(blob, month), savings, fixed);
  if (sync.length === 0) throw new Error('the plan\'s transfers already match the plan; nothing to sync');
  const patch = new Map(sync.map((c) => [c.id, { [c.field]: c.to }]));
  if (sync.some((c) => c.kind === 'saving')) {
    blob.savings = savings.map((sv) => (patch.has(sv.id) ? { ...sv, ...patch.get(sv.id) } : sv));
  }
  if (sync.some((c) => c.kind === 'expense')) {
    blob.fixedExpenses = fixed.map((e) => (patch.has(e.id) ? { ...e, ...patch.get(e.id) } : e));
  }
  const nameOf = (id: string) => savings.find((sv) => sv.id === id)?.name ?? fixed.find((e) => e.id === id)?.name ?? '';
  const changes = sync.map((c) => diff(`${c.kind === 'saving' ? 'savings' : 'fixedExpenses'}[${c.id}].${c.field}`, c.from, c.to));
  return { changes, synced: sync.map((c) => ({ ...c, name: nameOf(c.id) })) };
}

/**
 * Answer the portfolio gain review, as the app's prompt does (resolveGainReview):
 * the figures read off the broker replace `unrealizedGain` and `portfolio`, or
 * `skip` leaves them; either way the review marker clears. Touches `assets`.
 */
export function resolveGainReview(
  blob: ExportPayload,
  args: { unrealizedGain?: number; portfolio?: number; skip?: boolean },
): FieldChange[] {
  const a = blob.assets;
  if (!a.gainReviewMonth) throw new Error('no portfolio gain review waits for an answer');
  const figures = args.unrealizedGain !== undefined || args.portfolio !== undefined;
  if (args.skip ? figures : !(args.unrealizedGain !== undefined && args.portfolio !== undefined)) {
    throw new Error('give both unrealizedGain and portfolio, or skip: true');
  }
  // A gain may be negative (a loss); a portfolio may not, as the prompt checks.
  if (!args.skip && (!Number.isFinite(args.unrealizedGain) || !Number.isFinite(args.portfolio) || args.portfolio! < 0)) {
    throw new Error('unrealizedGain must be a number and portfolio a number of 0 or more');
  }
  const { gainReviewMonth: _m, gainReviewAmount: _a, ...rest } = a;
  const next: Assets = args.skip ? rest : { ...rest, unrealizedGain: args.unrealizedGain!, portfolio: args.portfolio! };
  blob.assets = next;
  const changes: FieldChange[] = [];
  for (const key of ['unrealizedGain', 'portfolio', 'gainReviewMonth', 'gainReviewAmount'] as const) {
    if (a[key] !== next[key]) changes.push(diff(`assets.${key}`, a[key] ?? null, next[key] ?? null));
  }
  return changes;
}
