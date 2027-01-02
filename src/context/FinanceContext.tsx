import { createContext, useContext, useState, useEffect, useRef, useMemo, useCallback, type ReactNode, type Dispatch, type SetStateAction } from 'react';
import {
  getDaysInMonth,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  parseISO,
  format,
  subMonths
} from 'date-fns';
import { calcRecommendations, planMonthlySavingFor, typicalIncome } from '../lib/calculations';
import { savingsSplit, type SavingsSplit, savingsContributionTotal, savingsBase, resolveSavingsAmounts, resolveSavingsForMonth, savingsForMonth } from '../lib/savingsRate';
import { planPaydownTotal, type SavingsAllocation } from '../lib/savingsAllocation';
import type { ConservativeReason, LoanType } from '../lib/calculations';
import type { PastRate, PriorLoanInterest } from '../lib/rateHistory';
import { computeEquityBreakdown } from '../lib/equity';
import { ownershipShares, rewriteSnapshotCoOwners } from '../lib/ownership';
import {
  fillHistory as filledHistory, historyGaps as findHistoryGaps, totalsAfterDeductions,
  type HistoryFill, type HistoryGaps, type HistoryStores, type TotalDeductions,
} from '../lib/historyGaps';
import { movedFollowers, type MovePlan } from '../lib/move';
import type { TaxCard } from '../lib/forskuddstrekk';
import type { SkatteetatenData } from '../lib/skatteetaten/model';
import { DEFAULT_COMPANY_MODEL, type CompanyModel } from '../lib/company/companyCost';
import { EMPTY_REMINDERS, normalizeSetting, type RemindersState, type ReminderId, type ReminderSetting } from '../lib/reminders';
import { EMPTY_COMPANIES, withCompaniesSummary, type CompaniesState, type CompaniesSummary } from '../lib/company/companies';
import { dividendNetByMonth } from '../lib/company/companyDividends';
import { importAnswersGainReview } from '../lib/gainReview';
import { EMPTY_HOLDINGS, nextHoldingsAfterImport, planHoldingsMerge, type HoldingsImport, type HoldingsState } from '../lib/holdings/model';
import { depositsAfterImport, portfolioAccountFields, type PortfolioAccountType } from '../lib/holdings/askRoom';
import { holidayPayYear, type FeriepengerConfig, type HolidayPayYear } from '../lib/feriepenger';
import { calcBsuTaxCredit } from '../lib/bsu';
import type { SecondHomeScenario, BoligAssumptions } from '../lib/secondHome';
import { DEFAULT_BOLIG_ASSUMPTIONS } from '../lib/secondHome';
import { getDemoData } from '../lib/demoData';
import { type Profile, DEFAULT_PROFILE, birthYearFrom } from '../lib/profile';
import { type CapacityOverrides, DEFAULT_CAPACITY_OVERRIDES } from '../lib/capacityOverrides';
import { translations, type Language, type Translations } from '../i18n/translations';

// Re-exported so existing consumers can keep importing these from the context.
export type { Language } from '../i18n/translations';
import { autoCategorizeRows, type CategoryRule } from '../lib/categorize';
import { syncCardBalances } from '../lib/cardBills';
import type { LabelRule } from '../lib/labelRules';
import { excludedTransferIds, type TransferRule } from '../lib/transferRules';
import { isOneOff, withoutOneOffs, type TransactionSegment } from '../lib/segments';
import type { PayslipReimbursement } from '../lib/payslip/types';
import { applyOutlayRule, clearOutlaySegment, outlayAdjustedIncomes, withPayslipIncomes, outlayBackApplySince, outlayRuleTargets, withoutOutlays, type OutlayRefund, type OutlayRule } from '../lib/outlays';
import type { CategoryKey } from '../lib/categories';
import { reconcile, runningEnvelopeBalance, discretionarySpendForMonth, discretionarySpendFromReconciliation, envelopeCarryIn, type Reconciliation } from '../lib/envelopes';
import { fixedExpensesForMonth, recordedFixedExpenses } from '../lib/snapshots';
import { touchPaths, untouchPaths, pruneTouched, type Touched } from '../lib/provenance';
import { lastNMonthKeys, currentMonthKey, addMonthsKey, yearOf } from '../lib/date';
import { isDialogOpen, onDialogsClosed } from '../lib/openDialogs';
import { migrateMortgageBalance, migrateImportedMortgage } from '../lib/mortgageSlices';
import { currentMortgage, fullYearMortgageInterest as fullYearInterestOf, mortgageInterestByYear, type CurrentMortgage } from '../lib/existingMortgage';
import { interestSplitOf, spouseWealthOf, type InterestSplit } from '../lib/spouse';
import type { SpouseWealth } from '../lib/norwegianTax';
import { withNotifiedRate } from '../lib/notifiedRate';
import { grossFromNetAnnual } from '../lib/grossFromNet';
import {
  computeAutomationPostings, followersAfterLoanChange, recordDepartedPaydowns, pruneDepartedPaydowns, type PaydownStamp,
  monthlyPaydownPrincipal, type AutomationRule, type AutomationState, type ResolvedPosting,
} from '../lib/automation';
import {
  buildAutomationRules, buildAutomationState, planMonthlyRun, catchupsToAsk, answerCatchup as resolveCatchup, postToAssets, postToHomeowner, postToPension,
  postToDebts, stampSavings, stampFixedExpenses, stampPension, netWorthSnapshotValue,
  liveBalanceSnapshot as buildLiveBalanceSnapshot, type CatchupAnswers, type PendingCatchup,
} from '../lib/automationPlan';
import { cardYearMeanNet, netMonthlyIncome, projectionNetMonthlyIncome, recurringNetMonthlyIncome, seasonalShape, type NetIncomeInput } from '../lib/netIncome';
import { otpPayBasis } from '../lib/pension';
import { stampLoadedPension, pensionAfterJobRemoved, pensionAfterPayImport, pensionBeforePayChange, rebaseImportedJobLink, type OtpPostedRecord } from '../lib/pensionAccrual';
import { bufferBuilderIdsToRemove } from '../lib/bufferBuilder';
import { accountGroupLabel, accountGroupKey, withAccountOf } from '../lib/account';
import { sumDebtByType, lendingDebtTotal } from '../lib/debt';
import { dedupeBankTransactions, evictSupersededPending, dropMixedFormatTwins, addDeletedBankTombstones, forgetRestoredBankRows } from '../lib/bankDedup';
import { activeJobBreakdown, jobExtraPay, jobGrossFor, splitJobRows } from '../lib/salary';
import { stableStringify } from '../lib/stableStringify';
import { mergeBlob } from '../lib/mergeBlob';
import { sanitizePayload } from '../lib/sanitizePayload';
import {
  type EmployerCostConfig,
  type BillingRateConfig,
  DEFAULT_EMPLOYER_COST_CONFIG,
  DEFAULT_BILLING_CONFIG,
} from '../lib/employerCost';
import { makeId } from '../lib/savingsMigration';
import {
  DEFAULT_ASSETS, DEFAULT_LOAN, DEFAULT_PENSION, DEFAULT_HOMEOWNER, DEFAULT_TRANSITION, DEFAULT_FIXED_EXPENSES,
  DEFAULT_GROWTH_RATES, DEFAULT_SAVINGS_TARGET_PCT, DEFAULT_TAX_RATES, PAYLOAD_REGISTRY, SANITIZE_SCHEMAS, prepareLoadedPayload, loadedState,
} from '../lib/appDefaults';
import {
  applyPersistedFields,
  derivePayload,
  type PayloadSetters, EXAMPLE_INCOME,
} from '../lib/payloadRegistry';
import { DEFAULT_FORECAST_ASSUMPTIONS, type ForecastAssumptions } from '../lib/forecastProjection';
import { intlLocale } from '../i18n/locale';
import { formatMoney } from '../lib/format';
import type { ForeignPension } from '../lib/foreignPension';
import { comparableThroughDay } from '../lib/categoryStats';
import { IS_DESKTOP } from '../lib/platform';
import { isServerReplacing, registerSaveSettle, reloadApp, settleSaves as settleSavesBeforeReload } from '../lib/appReload';

// Writers whose revisions a refused save may merge into (server history sources).
const MERGEABLE_SOURCES = new Set(['ui', 'mcp', 'bank-sync', 'auto']);

// --- Types ---

// Category of a fixed expense — drives its colour role in the budget charts.
// Money *retained* rather than spent is not on this list: a saving is its own
// record type (`Saving` below), in its own array, so nothing has to infer intent
// from a type-plus-destination pair the way it did while the two shared a shape.
export type ExpenseType = 'fixed' | 'variable' | 'subscription' | 'insurance';

export interface FixedExpense {
  id: string;
  name: string;
  amount: number;
  type?: ExpenseType; // optional for back-compat with older stored/imported data
  /**
   * Optional link to a tracked transaction category (e.g. 'groceries'). When set,
   * this fixed expense becomes an *envelope*: its amount is still reserved up front,
   * but real transactions in that category draw down the envelope instead of hitting
   * the daily budget a second time (see src/lib/envelopes.ts). Absent on committed
   * bills that never appear as tracked spending (mortgage, insurance) and on all
   * legacy/imported data — those behave exactly as before.
   */
  category?: CategoryKey;
  /**
   * Optional merchant/text pattern that ties THIS fixed expense to its own
   * transactions (e.g. a mortgage's account number, or "Ruter"). More precise
   * than `category`: only transactions matching it draw this envelope down, so
   * a small budgeted line isn't falsely "over budget" from unrelated spend in a
   * broad category. When set, it takes priority over `category` for matching.
   */
  match?: string;
  /**
   * Envelope rollover ("Overfør ubrukt"), off when absent. When on, room this
   * envelope did not use last month adds to this month's room; overspending is
   * not carried (see `envelopeCarryIn` in src/lib/envelopes.ts). Only means
   * something together with `category` or `match`.
   */
  rollover?: boolean;
  /**
   * Optional paydown destination. When set, this recurring expense pays down the
   * mortgage or a debt by the principal portion every month (amortization-aware,
   * see src/lib/automation.ts). The expense's `amount` is what leaves; it's
   * already counted in the budget, so the money leaves free-to-spend and reduces
   * the balance — no double count.
   *
   * Paydown stays an expense on purpose: a `FixedExpense` holds the GROSS
   * payment, which is mostly interest, and the money does leave for good. Money
   * that stays yours is a `Saving` instead.
   */
  destinationKind?: ExpenseDestinationKind;
  debtId?: string;             // set iff destinationKind === 'debt'
  /** Mortgage destination with co-owners: whether `amount` is the whole joint
   *  instalment or the user's share of it. Absent = 'whole'. */
  mortgagePaymentScope?: 'whole' | 'myShare';
  /** The expense follows a serial loan: `amount` is the payment of the month
   *  (principal, interest and the mortgage's fee), which the monthly posting works
   *  out and writes. Absent = a fixed amount. No effect on an annuity loan. */
  followsLoan?: boolean;
  /**
   * Pause this expense's automation without losing its destination config: the
   * expense keeps its budget line, but stops moving the balance. Resuming
   * restamps `lastPostedMonth` to the current month, so the paused months are
   * never back-posted — a pause means the money genuinely didn't move.
   */
  automationPaused?: boolean;
  /** 'yyyy-MM' last month the automation posted; absent = never. Double-apply
   *  guard. Set to the current month when a destination is first assigned, so the
   *  first move happens the NEXT month. */
  lastPostedMonth?: string;
  /** 'yyyy-MM' → kr for months up to `lastPostedMonth` whose loan interest this
   *  expense did not cover: 0 when a declined catch-up skipped the month, else
   *  what it paid toward interest it couldn't cover. Another payment to the same
   *  loan still charges the rest. Absent = it covered every stamped month. */
  uncoveredMonths?: Record<string, number>;
  /** Plan paydowns only: 'yyyy-MM' → kr it moved off the loan in a month it
   *  posted free of interest, kept while another expense on the loan is behind
   *  (`AutomationRule.moved`). */
  moved?: Record<string, number>;
  /** Loan expenses: 'yyyy-MM' → kr it moved off the loan in a month whose
   *  interest was paid, kept while another expense on the loan is behind
   *  (`AutomationRule.movedCharged`). */
  movedCharged?: Record<string, number>;
  /** Id of the savings-allocation row that created this expense; absent on
   *  expenses made by hand. "Sync amounts" only ever touches linked rows. */
  allocationId?: string;
}

// The paydown destinations reachable from a fixed expense. A strict subset of
// `AutomationTargetKind` (src/lib/automation.ts): the pension targets are driven
// by the Pension page, not by a budget line, and the retention targets belong to
// `Saving` — so both are deliberately absent.
export type ExpenseDestinationKind = 'mortgage' | 'debt';

// Where a saving puts the money. Every one of these keeps the amount in the
// user's name, which is exactly what separates a `Saving` from a `FixedExpense`:
// paying down a loan is money gone, moving it to a fund is money moved.
export type SavingDestinationKind = 'savingsAccount' | 'bufferAccount' | 'portfolio' | 'bsu';

// Everywhere a destination can be either kind. The savings-target split
// (src/lib/savingsAllocation.ts) is the case: a plan row may point at a savings
// vehicle OR at the mortgage, and only on activation does it become a `Saving`
// or a `FixedExpense` accordingly.
export type AllocationDestinationKind = SavingDestinationKind | ExpenseDestinationKind;

/** How a saving is sized. Absent reads as 'amount' — the same default the
 *  allocation rows use (see `SavingsAllocation.mode`). */
export type SavingMode = 'amount' | 'percent' | 'rest';

/**
 * A recurring monthly transfer into a savings vehicle.
 *
 * Not a fixed expense, and no longer stored as one. It does leave free-to-spend
 * like a bill, so the budget still counts it — but it is not spend: the savings
 * rate must add it back, the emergency-fund runway must not treat it as a cost
 * you can't cancel, and pausing it is the first thing you do in a real emergency.
 * Fields a bill needs and a transfer doesn't (`type`, `category`, `match` — the
 * envelope machinery) are deliberately absent: reconciling a transfer to your own
 * account against "spending" was never meaningful.
 */
export interface Saving {
  id: string;
  name: string;
  /** This month's kroner. Derived by `resolveSavingsAmounts` unless mode is
   *  'amount'; stored anyway so an export/snapshot that never runs the resolver
   *  still shows a real figure. */
  amount: number;
  /** Absent = 'amount'. 'percent' and 'rest' are re-derived every month, so the
   *  transfer follows income instead of freezing at whatever it was created at. */
  mode?: SavingMode;
  /** Share of the month's savings base, in percent. Set iff mode is 'percent'. */
  percent?: number;
  /** Required: a saving with nowhere to go isn't a saving. */
  destinationKind: SavingDestinationKind;
  savingsAccountId?: string;   // set iff destinationKind === 'savingsAccount'
  /**
   * Pause the transfer without losing its setup: the saving stops moving the
   * balance and drops out of the budget totals (see savingsContributionTotal).
   * Resuming restamps `lastPostedMonth` to the current month, so the paused
   * months are never back-posted.
   */
  paused?: boolean;
  /** 'yyyy-MM' last month the automation posted; absent = never. Double-apply
   *  guard. Set to the current month on creation, so the first move happens the
   *  NEXT month. */
  lastPostedMonth?: string;
  /** Id of the savings-allocation row that created this saving; absent on
   *  savings made by hand. "Sync amounts" only ever touches linked rows. */
  allocationId?: string;
  /** Kroner the automation moved for `lastPostedMonth`; absent when that stamp
   *  came from creating or resuming the saving (nothing moved). Lets a month
   *  adjusted after it was posted correct the balance by the difference. */
  postedAmount?: number;
  /** Only for a `bufferAccount` saving created from the emergency-fund
   *  recommendation: the buffer balance at which this contribution has done its
   *  job and self-removes. Presence marks a "buffer builder"; once
   *  `assets.bufferAccount` reaches it, the saving is deleted automatically. */
  bufferTargetAmount?: number;
  /**
   * The destination's account number as `parseAccountNumber` gives it: 11
   * digits, or a foreign IBAN. When set, the cashflow and year review match
   * this saving to the imported outgoing rows whose `counterpartyAccountNumber`
   * is this account (savingsMatch.ts), with no name or amount check; rows
   * without a counterparty number still match by name. Absent = by name only.
   */
  accountNumber?: string;
}

// Non-mortgage debts (studielån, forbrukslån, kredittkort, …). Modeled separately
// from the mortgage (which lives in Assets.houseDebt) and reduce net worth.
export type DebtType = 'student' | 'consumer' | 'credit_card' | 'other';

export interface Debt {
  id: string;
  name: string;
  type: DebtType;
  balance: number;      // current outstanding principal
  rate: number;         // annual nominal interest rate, %
  minPayment: number;   // normal monthly payment
  /** The rates before `rate`, as on the mortgage. A caught-up payment uses the rate of its month. */
  rateHistory?: PastRate[];
  /**
   * The payment was never entered: loading filled an absent or unparseable
   * `minPayment` with 0 (see `sanitizePayload`). The 0 then stands in for an
   * unknown amount, so the debt row and the Budget debt-service line say so.
   * Saving a payment clears it.
   */
  minPaymentUnknown?: boolean;
  /**
   * A revolving balance paid in full every month (e.g. a credit card you always
   * clear). It's a real current liability — it still reduces net worth — but it
   * never amortizes and accrues no modelled interest, so it's excluded from the
   * payoff planner/projection. rate/minPayment are irrelevant when this is set.
   */
  revolving?: boolean;
  /**
   * The granted credit frame (innvilget kredittramme) for a revolving/credit-card
   * line. Norway's lending rule (gjeldsgrad, 5× income) counts the *full frame*,
   * not the drawn `balance` — a card with a 100k limit and 20k drawn counts 100k
   * toward borrowing capacity. Optional and only meaningful for a credit line;
   * net-worth math still uses the drawn `balance` (see `capacityDebt` vs `totalDebt`).
   */
  creditLimit?: number;
  /**
   * For a card paid in full: the synced bank account it is (`DailyTransaction.account`).
   * Its `balance` is then worked out from the rows (`syncCardBalances`), not typed.
   */
  bankAccount?: string;
  /** The day the bill closes, 1–28. Absent = the last day of the month. */
  closingDay?: number;
  /** The day of the month the bill is due, 1–31. */
  paymentDay?: number;
  /**
   * An interest-free period: `interestFreeUntil` (YYYY-MM) is the first month
   * interest is charged. Until then the payoff planner and the automation accrue
   * 0% interest; from then on `rate` applies, so `rate` is the rate after the
   * period. On a student loan (Lånekassen, while studying) the period is also
   * payment-deferred: no payment is due and the balance sits flat. On any other
   * debt the payment goes on as normal. Not used on a revolving line.
   */
  interestFreeUntil?: string;
  /** 'serial': the same principal each month, so the payment falls;
   *  `minPayment` is then the payment now. Absent = annuity. */
  loanType?: LoanType;
  /**
   * The rate was not known when the debt was entered, so its `rate` (often 0)
   * is a placeholder. With `interestFreeUntil` it is the rate after the period
   * that is unknown. Saving a known rate clears it. See `debtRateStatus`.
   */
  rateUnknown?: boolean;
}

export interface DailyTransaction {
  id: string;
  date: string; // ISO string
  description: string;
  amount: number;
  /**
   * On a bank row in another currency: the amount and currency (ISO 4217) the
   * bank sent. `amount` is then the kroner it was converted to when it was first
   * stored. Set by bank sync. Absent on rows in kroner, manual rows, and rows
   * from before the currency was stored (their `amount` was never converted).
   */
  originalAmount?: number;
  originalCurrency?: string;
  category?: string;
  /**
   * Whether this row is money out ('expense') or money in ('income'). Income is
   * excluded from "spent" / burn-rate / category charts and instead adds to the
   * running balance. Missing on legacy rows — treat undefined as 'expense'.
   */
  kind?: 'income' | 'expense';
  /** Cleaned counterparty name from the bank feed (richer than `description`). */
  merchant?: string;
  /** ISO 18245 merchant category code from the bank feed, when provided. */
  mcc?: string;
  /**
   * Which connected account/bank this row came from, for the per-account badge.
   * `account` is a stable key; `accountName`/`bank` are display strings. Display
   * only — set by bank sync, never touched by the money math. Absent on manual
   * rows and legacy imports.
   */
  account?: string;
  accountName?: string;
  bank?: string;
  /**
   * Account numbers from bank sync (an IBAN, a BBAN, or another identifier the
   * bank uses): this row's own account, and the other party's. Used to spot moves between the user's own
   * accounts (src/lib/transfers.ts). Absent on legacy rows, and when the bank doesn't
   * share them. A manual row has only the other party's, when the user gave it: it
   * matches the row to the saving with that number (src/lib/savingsMatch.ts).
   */
  accountNumber?: string;
  counterpartyAccountNumber?: string;
  /**
   * The bank account's ISO 20022 type from bank sync (CACC, SVGS, LOAN, CARD,
   * ...). A payment into a LOAN account never pairs as an internal transfer
   * (src/lib/transfers.ts). Absent when the bank doesn't say, and on manual rows.
   */
  accountType?: string;
  /**
   * How `category` was set. 'auto' = the rule engine; 'manual' = a user edit.
   * Manual labels are never overwritten by re-sync or re-categorization.
   * Missing on legacy rows — treat as 'auto'.
   */
  categorySource?: 'auto' | 'manual';
  /**
   * Provisional bank row (not yet booked). Set by bank sync when pending import
   * is enabled; shown muted, and evicted once its booked twin arrives. Absent on
   * booked, manual, and legacy rows.
   */
  pending?: boolean;
  /**
   * On a booked bank row: the id of the pending row it replaced, or '' when it had
   * none, so it never hides a later equal payment (`evictSupersededPending`).
   * Absent on rows from before it was stored.
   */
  replacedPending?: string;
  /**
   * The user's override for how this row counts (src/lib/segments.ts):
   * 'transfer' = own-account move, 'oneOff' = spending outside the normal month,
   * 'outlay' = paid for the employer and paid back (on income: the refund),
   * 'notTransfer' = ordinary, though the transfer matcher or a rule would net it.
   * Absent = ordinary spending. Carried across bank re-sync.
   */
  segment?: TransactionSegment;
  /**
   * On an outlay: the month it was refunded, how much, and where that mark came from
   * (src/lib/outlays.ts). Absent = still open. Carried across bank re-sync.
   */
  outlayRefund?: OutlayRefund;
  /**
   * Set when the user turned an outlay back into something else: an "always
   * outlay" rule never marks this row again. Carried across bank re-sync.
   */
  outlayOptOut?: true;
}

export interface TransactionTemplate {
  id: string;
  description: string;
  amount: number;
  category?: string;
}

// A named cash savings account (e.g. "Sparekonto", "Feriekonto"). Multiple are
// supported; each adds to net worth and can back a goal. The legacy scalar
// `savings` below is superseded by `savingsAccounts` once that array exists — see
// sumSavings() in lib/equity.ts, which prefers the accounts and falls back to the
// scalar for pre-migration/older snapshot data.
export interface SavingsAccount {
  id: string;
  name: string;
  balance: number;
}

/**
 * Part of the buffer account set aside for a known cost (e.g. holiday pay saved
 * for next year's holiday deduction). The money stays in the account and in net
 * worth, but the emergency-fund figures leave it out. `until` (YYYY-MM) is the
 * last month it is held; after that it no longer counts. See `bufferEarmarks.ts`.
 */
export interface BufferEarmark {
  id: string;
  label: string;
  amount: number;
  until?: string;
}

// A multi-month automation catch-up awaiting the user's confirmation (non-
// persisted view state). Single-month posts apply silently; a gap of ≥2 months
// surfaces here so the user can confirm a potentially large back-post.
export type { PendingCatchup } from '../lib/automationPlan';

export interface CoOwner {
  id: string;
  name: string;
  /** 0-100 of the property. */
  ownershipPct: number;
  /** 0-100 of the joint loan, as in the tax return. Absent = follows ownershipPct. */
  debtSharePct?: number;
  /** The user's spouse: only their part of the loan can be shared for the
   *  interest deduction (src/lib/spouse.ts). Only ever true or absent. */
  spouse?: true;
  /** 'YYYY-MM' first month as co-owner. Absent = always. */
  since?: string;
  /** 'YYYY-MM' last month as co-owner (sold their share / moved out). */
  until?: string;
}

export interface Assets {
  portfolio: number;
  unrealizedGain: number;
  /**
   * Accumulated, unused skjermingsfradrag on shares/funds in kr, as reported by
   * Skatteetaten (aksjeoppgaven / the ASK statement). Deducted from a gain
   * before latent tax; never deepens a loss. 0 = not tracked.
   */
  shieldingDeduction: number;
  /** The kind of account the portfolio is in, typed in by the user. Used only
   *  where a holdings import does not know it (src/lib/holdings/askRoom.ts).
   *  Absent = not entered. */
  portfolioAccountType?: PortfolioAccountType;
  /** Deposits left on the aksjesparekonto (deposits less withdrawals), kr, typed
   *  in by the user; automatic transfers into the portfolio add to it. Absent =
   *  not entered, never 0. */
  portfolioDeposits?: number;
  /** YYYY-MM-DD the deposits were typed in, to tell which is newer: they or an
   *  import. Only together with `portfolioDeposits`. */
  portfolioDepositsAsOf?: string;
  taxRate: number;
  bsu: number;
  bsuAnnualContribution: number;       // planned BSU deposit this year (drives the 10% tax credit)
  /** Total deposited into BSU so far, excluding interest (the 300 000 kr cap
   *  counts deposits). Absent = not entered; the lifetime room then falls back
   *  to the balance. */
  bsuTotalDeposited?: number;
  /** The BSU is used (withdrawn for a home). The account is closed and no new
   *  one can be opened: no tax credit, no postings, no new savings or goals to
   *  it. Absent = not used. */
  bsuUsed?: true;
  /**
   * Legacy single savings, superseded by savingsAccounts. Import-time input
   * only: applyPayload absorbs it into savingsAccounts and writes 0, so live
   * state (and every persisted blob after one load) always carries 0.
   */
  savings?: number;
  savingsAccounts?: SavingsAccount[];
  houseValue: number;
  houseDebt: number;
  /** Other owners of the current home. houseValue/houseDebt stay the full
   *  property and loan; the user's share is derived (src/lib/ownership.ts).
   *  Absent or [] = the user owns 100 % and carries 100 % of the loan. */
  coOwners?: CoOwner[];
  crypto: number;
  cryptoUnrealizedGain: number;
  cryptoTaxRate: number;
  bufferAccount: number;
  /** Parts of the buffer set aside for known costs. Absent or [] = none. */
  bufferEarmarks?: BufferEarmark[];
  /** Month (YYYY-MM) an automation paid into the portfolio and the unrealized
   *  gain still needs the user's eyes. Cleared when they answer or skip. */
  gainReviewMonth?: string;
  /** Total paid into the portfolio that month, for the prompt's copy. */
  gainReviewAmount?: number;
  /** By loan ('mortgage' or 'debt:<id>'): the merged stamp of paydown expenses
   *  that left the loan while another expense on it had not caught up, so the
   *  months they paid keep counting as interest-charged. */
  departedPaydowns?: Record<string, PaydownStamp>;
  /** Derived from the `companies` field (summarizeCompanies) and kept here, so
   *  net worth and each month's balance snapshot carry the companies too.
   *  Absent = no companies. */
  companies?: CompaniesSummary;
}

/** The scalar `Assets` fields — the ones `updateAsset` may write. */
export type NumericAssetKey = { [K in keyof Assets]-?: NonNullable<Assets[K]> extends number ? K : never }[keyof Assets];

export interface Pension {
  otpBalance: number;                  // OTP (employer-mandated) current balance in kr
  otpEmployerPct: number;              // % of gross salary employer pays (typ 2–7)
  otpEmployeePct: number;              // optional employee top-up % (0 default)
  otpGrowthRate: number;               // annual return % (default 5%)
  /** The scheme counts bonuses paid in the year in the OTP base. Off by default:
   *  many schemes use fixed salary only (innskuddspensjonsloven § 5-5 annet ledd a). */
  otpIncludesBonuses: boolean;
  /** The scheme counts overtime paid in the year in the OTP base. The law counts it
   *  (§ 5-5 første ledd) unless the plan leaves it out, but this is off by default
   *  so turning it on is the user's call and no saved figure changes on its own. */
  otpIncludesOvertime: boolean;
  /** False = the scheme leaves on-call pay out of the OTP base, as a plan may for
   *  varying supplements (§ 5-5 annet ledd a). Absent = it counts. */
  otpIncludesOnCall?: boolean;
  /** The plan takes the contribution on last year's pay (§ 5-5 annet ledd b)
   *  instead of the contribution year's. Absent = off. See `otpPayBasis`. */
  otpUsesLastYearPay?: boolean;
  /** The job whose employer runs the scheme: only its bonuses and overtime count.
   *  Unset = every job's. */
  otpJobId?: string;
  ipsBalance: number;                 // IPS (voluntary) current balance in kr
  /** Pensjonskapitalbevis (paid-up OTP from earlier jobs) in kr. Grows with the
   *  OTP rate, takes no contributions, and is paid out with the OTP. Absent = 0. */
  pkbBalance?: number;
  /** Pension earned in another country (src/lib/foreignPension.ts). Absent = none. */
  foreignPensions?: ForeignPension[];
  ipsAnnualContribution: number;       // kr/year (deduction cap per year: ipsMaxDeduction)
  ipsGrowthRate: number;               // annual return % (default 7%)
  birthYear: number;                   // 0 = unset
  retirementAge: number;               // default 67
  folketrygdBeholdning: number;        // NAV pensjonsbeholdning today in kr (0 = estimate from age+income)
  folketrygdSingle: boolean;           // garantipensjon floor: true = enslig (høy sats), false = gift/samboer
  pensionPayoutYears: number;          // years OTP/IPS are drawn down over (default 10)
  afpEligible: boolean;                // qualifies for ny privat AFP (self-certified)
  /**
   * Per-target opt-in for the monthly contribution automation (see
   * src/lib/pensionAccrual.ts). Off by default so an existing user's balances are
   * never touched until they ask. Only CONTRIBUTIONS post; the growth rates above
   * stay in the projection and are never written into a stored balance.
   */
  otpAutoPost: boolean;
  ipsAutoPost: boolean;
  /** 'yyyy-MM' last month each contribution posted; absent = never. Double-apply
   *  guard, mirroring `FixedExpense.lastPostedMonth`. */
  otpLastPostedMonth?: string;
  ipsLastPostedMonth?: string;
  /** The OTP share of each bonus and overtime row already in the balance
   *  (posted, or earned before auto-post was switched on), keyed by row (see
   *  `OtpPostedEntry`). Lets a row entered after its month was posted catch up
   *  without posting twice, and keeps an edited or deleted row from posting
   *  again or holding back other rows. */
  otpBonusPosted?: OtpPostedRecord;
  /** Older data: 'yyyy' → kr of bonus OTP share already in the balance. Read
   *  only when `otpBonusPosted` is absent, and dropped once it is written. */
  otpBonusPostedByYear?: Record<string, number>;
}

/** The number-valued `Pension` fields — the ones a numeric input may write. */
export type NumericPensionKey = { [K in keyof Pension]-?: NonNullable<Pension[K]> extends number ? K : never }[keyof Pension];

export interface LoanData {
  arslonn: number;
  eksisterendeGjeld: number;
  egenkapital: number;
  laanebelop: number;
  rente: number;
  nedbetalingstid: number;
  termingebyr: number;
  etableringsgebyr: number;
  betingetLaan: number;
  kjoepesum: number;
  gyldigTil: string;
  /** Absent = annuity. */
  loanType?: LoanType;
}


export type Region = 'no' | 'generic';

export type HousingMode = 'first_buyer' | 'homeowner' | 'transitioning';

export interface HomeownerData {
  originalLoanAmount: number;
  rente: number;
  /** Remaining term in years as of `nedbetalingstidAsOf`; a multiple of 1/12
   *  when months were entered. Read through src/lib/loanTerm.ts, never raw. */
  nedbetalingstid: number;
  termingebyr: number;
  /** Month 'YYYY-MM' the term was entered; the remaining term counts down from it. */
  nedbetalingstidAsOf?: string;
  /** Month 'YYYY-MM' the mortgage balance (`assets.houseDebt`) was last
   *  written; prices the payment. */
  currentMortgageBalanceAsOf?: string;
  /** Bank account name for the loan, e.g. "Boliglån ung" (free text). */
  accountLabel?: string;
  /** Loan origination month 'YYYY-MM' — anchors payoff date and elapsed/remaining. */
  startDate?: string;
  /** Month 'YYYY-MM' a completed move put this loan in place of the old home's
   *  (move.ts). Absent = no move recorded; the paydown history reads it. */
  loanSince?: string;
  /** The year of a completed move: what the user can deduct of the interest on
   *  the old home's loan. Absent = not known. Read through src/lib/rateHistory.ts. */
  priorLoanInterest?: PriorLoanInterest;
  /** 'serial' = the same principal each month (serielån). Absent = annuity. */
  loanType?: LoanType;
  /** The rates before `rente`, each with the last month it applied, oldest
   *  first. Read through src/lib/rateHistory.ts. */
  rateHistory?: PastRate[];
  /** Notified upcoming nominal rate ("Varslet nominell rente"). From its month on
   *  it is the current rate: read the live slice through notifiedRate.ts. */
  notifiedRate?: number;
  /** Month 'YYYY-MM' the notified rate applies from. */
  notifiedRateFrom?: string;
}

/** Ownership form (eierform). */
export type PropertyType = 'selveier' | 'borettslag' | 'aksjeleilighet' | 'other';

/** Physical dwelling type (boligtype) — drives the icon shown for the home. */
export type DwellingType = 'leilighet' | 'enebolig' | 'rekkehus' | 'tomannsbolig' | 'hytte' | 'other';

/** A home the user has owned/lived in. The entry with no `moveOutDate` is the
 *  current home (drives purchase-vs-value metrics); earlier entries form the
 *  "where you lived" history timeline. */
export interface Residence {
  id: string;
  address: string;
  propertyType?: PropertyType;  // eierform (selveier/borettslag/…)
  dwellingType?: DwellingType;  // boligtype (leilighet/enebolig/…)
  rooms?: number;               // antall rom
  sizeSqm?: number;             // størrelse i m² (BRA/primærrom)
  postalCode?: string;          // postnummer — resolves to a kommune for the SSB value estimate
  purchasePrice?: number;       // kjøpesum
  purchaseCosts?: number;       // omkostninger (dokumentavgift/tinglysing)
  jointDebtShare?: number;      // fellesgjeld ved kjøp (borettslag)
  moveInDate?: string;          // 'YYYY-MM' or 'YYYY-MM-DD' (overtakelse/innflytting)
  moveOutDate?: string | null;  // null/absent = current home
  salePrice?: number | null;    // set when sold
  notes?: string;
}

export interface TransitionData {
  currentHouseValue: number;
  agentFeePercent: number;
  documentFee: number;
  otherSaleCosts: number;
  bridgeMonths: number;
  bridgeLoanRate: number;
  /** The user's ownership share of the next home, in percent; absent = 100. */
  nextHomeOwnershipPct?: number;
}

// --- Salary tracker types ---

export interface JobEntry {
  id: string;
  startDate: string;              // 'YYYY-MM'
  endDate: string | null;         // null = current
  employer: string;
  role: string;
  contractedHoursPerWeek: number; // e.g. 37.5
  onCallAnnual?: number | null;   // extra gross income per year from on-call rotation
  billingRate?: number;           // kr per hour the client pays (ex. VAT): fills in the rate of a new billed-hours row
  commissionPct?: number;         // commission as % of what is invoiced: works out a commission amount
  notes?: string;
}

export type SalaryChangeType = 'initial' | 'raise' | 'promotion' | 'job_change' | 'adjustment';

export interface SalaryEntry {
  id: string;
  jobId: string;
  effectiveDate: string;          // 'YYYY-MM'
  grossAnnual: number;            // NOK
  changeType: SalaryChangeType;
  notes?: string;
}

/**
 * Total gross annual employment income (base + on-call) active in a given month.
 * Picks the latest applicable salary PER job (so salary history works) and SUMS
 * across all jobs that are still active that month (so concurrent jobs count).
 * Must aggregate before tax — progressive brackets apply to combined income.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function calcActiveGrossAnnual(
  salaries: SalaryEntry[],
  jobs: JobEntry[],
  monthKey: string,
): number {
  // Selection lives in `activeJobBreakdown` so the Salary page's overlap warning
  // reads exactly the same set of jobs this sums.
  return activeJobBreakdown(salaries, jobs, monthKey).reduce((sum, c) => sum + c.gross, 0);
}

export type BonusType = 'annual' | 'performance' | 'signing' | 'certification' | 'holiday_pay' | 'profit_share' | 'commission' | 'other';

export interface BonusEntry {
  id: string;
  date: string;                   // 'YYYY-MM-DD'
  amount: number;                 // gross NOK
  type: BonusType;
  jobId?: string;                 // optional FK to JobEntry — undefined = unassigned
  includeInBudget?: boolean;      // count this gross toward the month's budget income
  holidayPay?: boolean;           // gives holiday pay (feriepenger); undefined = yes for a commission, no for the rest
  notes?: string;
}

export interface OvertimeEntry {
  id: string;
  date: string;                   // 'YYYY-MM-DD'
  hours: number;                  // hours worked; 0 for time on call
  amount: number;                 // gross NOK paid
  kind?: 'onCall';                // pay for being on call (vakt); undefined = overtime
  jobId?: string;                 // optional FK to JobEntry — undefined = unassigned
  includeInBudget?: boolean;      // count this gross toward the month's budget income
  notes?: string;
}

export interface HoursSnapshot {
  id: string;
  periodMonth: string;            // 'YYYY-MM'
  actualHoursPerWeek: number;
  jobId?: string;                 // optional FK to JobEntry — undefined = unassigned
  notes?: string;
}

/** Hours billed to a client in one month. A job can have several rows in a month
 *  (one per client). The rate is the row's own, so a new job rate leaves past months alone. */
export interface BilledHoursEntry {
  id: string;
  jobId: string;                  // FK to JobEntry
  periodMonth: string;            // 'YYYY-MM' the hours were worked
  hours: number;
  rate: number;                   // kr per hour, ex. VAT
  notes?: string;
}

/**
 * A payslip's actual figures for one month, imported from a PDF and stored
 * per month (keyed 'YYYY-MM') to give the budget real numbers instead of
 * tax-estimated ones. `net` also drives that month's budget income (via a
 * matching monthly-income override set at import time).
 */
export interface MonthlyPayslip {
  gross: number;        // period gross pay (Bruttolønn)
  net: number;          // period net pay (Netto til utbetaling)
  tax: number;          // period tax withheld (Forskuddstrekk), positive
  base: number;         // base monthly salary (Månedslønn)
  holidayPay?: number;  // holiday pay accrued this year (period column)
  /**
   * Expense reimbursements the slip lists, all part of `net`. Absent when the
   * slip's provider has no such lines (or it was imported before they were
   * read); then the budget falls back to the outlays refunded in the month.
   */
  reimbursements?: PayslipReimbursement[];
  /** The slip's own pay date ('YYYY-MM-DD'), when the import read one. */
  payDate?: string;
}

export interface InflationPoint {
  month: string;                  // 'YYYY-MM'
  cpiIndex: number;
  yoyPercent: number;
}

/** One quarter of SSB table 14310 (avg m² price + number of sales) for a kommune. */
export interface KvmprisPoint {
  quarter: string;                // 'YYYYKn' e.g. '2026K2'
  price: number | null;           // avg NOK per m² (null when SSB has no cell)
  sales: number | null;           // number of sales that quarter
}

/** Result of an SSB square-metre-price lookup for one residence. */
export interface KvmprisData {
  poststed: string;               // place name for the postnummer (display)
  points: KvmprisPoint[];         // quarterly trend, ascending
  latestPrice: number | null;     // most recent non-null price/m²
  latestSales: number | null;
  latestQuarter: string | null;
  stale: boolean;
}

export type GoalSource = 'manual' | 'bsu' | 'savings' | 'savingsAccount' | 'totalEquity' | 'portfolio' | 'bufferAccount';

export interface Goal {
  id: string;
  name: string;
  target: number;                 // NOK
  source: GoalSource;
  manualCurrent?: number;         // used when source === 'manual'
  savingsAccountId?: string;      // used when source === 'savingsAccount'
  deadline?: string;              // optional 'YYYY-MM'
  notes?: string;
}

export interface WageStatPoint {
  year: number;
  median: number;                 // gross annual NOK, national median for full-time employees
}


// The state defaults and the payload registry live in src/lib/appDefaults.ts so
// the MCP reads a stored blob the same way; re-exported here for the pages.
export { DEFAULT_GROWTH_RATES, DEFAULT_SAVINGS_TARGET_PCT, DEFAULT_TAX_RATES, DEFAULT_PENSION } from '../lib/appDefaults';
export const DEFAULT_NOK_TO_USD = 0.093;

// --- Context ---

// The context is split into three slices (§4.1) so a change to one doesn't
// re-render consumers of the others: `Settings` (prefs, display, view-month,
// formatters, onboarding, app status), `Data` (persisted domain state + its
// mutations + demo/persist), and `Derived` (computed values). `useFinance()`
// merges all three for backward compatibility; new code can subscribe to a
// single slice via useFinanceSettings/useFinanceData/useFinanceDerived.
interface FinanceSettingsContextType {
  lang: Language;
  setLang: (lang: Language) => void;
  t: Translations;
  displayCurrency: 'NOK' | 'USD' | 'custom';
  setDisplayCurrency: (c: 'NOK' | 'USD' | 'custom') => void;
  nokToUsd: number;
  setNokToUsd: (rate: number) => void;
  customCurrencyCode: string;
  setCustomCurrencyCode: (code: string) => void;
  customCurrencyRate: number;
  setCustomCurrencyRate: (rate: number) => void;
  currentMonth: Date;
  setCurrentMonth: (date: Date) => void;
  /** On a projected (future) month, whether to compound the assumed growth rates
   *  on top of the automated transfers. Off by default: a projection made only of
   *  transfers you configured is reproducible by hand, one built on a slider is
   *  not. Persisted, so the choice survives a reload like any other preference. */
  projectionIncludeGrowth: boolean;
  setProjectionIncludeGrowth: (v: boolean) => void;
  savingsTargetPercent: number;
  /** `byUser` false: the app wrote the value (e.g. rounding), so it is not stamped as the user's. */
  setSavingsTargetPercent: (val: number, byUser?: boolean) => void;
  growthReturnRate: number;
  setGrowthReturnRate: (val: number) => void;
  /** Saved Forecast assumptions (scenario A, compare scenario B, compare on/off). */
  forecastAssumptions: ForecastAssumptions;
  setForecastAssumptions: (val: ForecastAssumptions) => void;
  houseGrowthRate: number;
  setHouseGrowthRate: (val: number) => void;
  cashGrowthRate: number;
  setCashGrowthRate: (val: number) => void;
  cryptoGrowthRate: number;
  setCryptoGrowthRate: (val: number) => void;
  region: Region;
  setRegion: (r: Region) => void;
  customTaxRatePct: number;
  setCustomTaxRatePct: (v: number) => void;
  /** The user's skattekort (tax table or percentage), or null when not entered. */
  taxCard: TaxCard | null;
  setTaxCard: (c: TaxCard | null) => void;
  /** What the last Skatteetaten import brought besides payslips (settlements, forecast), or null. */
  skatteetaten: SkatteetatenData | null;
  /** Apply a reviewed Skatteetaten import: payslips, tax card (when the file has one) and the import data, in one go. */
  /** monthlyIncomes: the budget incomes after the import (applySkatteetatenIncomes). */
  applySkatteetatenImport: (r: { payslips: Record<string, MonthlyPayslip>; monthlyIncomes: Record<string, number>; taxCard: TaxCard | null; data: SkatteetatenData }) => void;
  /** Free-text notes about the user's plans / long-term goals (AI context). */
  aiContext: string;
  setAiContext: (v: string) => void;
  /** Optional user profile (name, birthday). Mostly extra context for the AI;
   *  the birthday is also the single source for the pension birth year. */
  profile: Profile;
  updateProfile: (patch: Partial<Profile>) => void;
  /** Manual overrides of the auto-derived Låneevne inputs (null = follow auto). */
  capacityOverrides: CapacityOverrides;
  setCapacityOverride: (key: keyof CapacityOverrides, value: number | null) => void;
  /** Manual gross-salary override on the employer-cost page (null = follow auto). */
  employerSalaryOverride: number | null;
  setEmployerSalaryOverride: (v: number | null) => void;
  /** Dismissed envelope-link suggestions, by fixed-expense id. */
  dismissedLinkSuggestions: string[];
  dismissLinkSuggestion: (expenseId: string) => void;
  /** Dismissed recurring-payment suggestions, by detector key. */
  dismissedRecurringSuggestions: string[];
  dismissRecurringSuggestion: (key: string) => void;
  /** Budget "these transfers still count as spend" hint — dismissed for good. */
  transferHintDismissed: boolean;
  dismissTransferHint: () => void;
  hiddenNavItems: string[];
  toggleNavItem: (path: string) => void;
  /** Dashboard "market assumptions still on defaults" nudge — dismissed for good. */
  assumptionsNudgeDismissed: boolean;
  dismissAssumptionsNudge: () => void;
  /** Budget "set this month's income" reminder — holds the 'yyyy-MM' the user
   *  last dismissed it for, so it reappears once a new month begins. */
  incomeReminderDismissedMonth: string;
  dismissIncomeReminder: (monthKey: string) => void;
  /** Budget conservative-mode warning ("income below average / irregular") —
   *  holds the 'yyyy-MM' last dismissed, so it returns next month if still flagged. */
  conservativeNudgeDismissedMonth: string;
  dismissConservativeNudge: (monthKey: string) => void;
  /** Re-enable every dismissed in-app tip/nudge (assumptions, income reminder,
   *  conservative warning) so they can show again — the inverse of the dismissals. */
  restoreDismissedTips: () => void;
  /** Day of month (1–31) the user's salary lands; 0 = unset. On the current
   *  month, the income reminder and savings-rate warning stay quiet until this
   *  day, so the month isn't judged before the paycheck has arrived. */
  payday: number;
  setPayday: (day: number) => void;
  /** Import reminder settings: per reminder schedule, plus snooze and skip. */
  reminders: RemindersState;
  /** Change one reminder's settings. */
  setReminderSetting: (id: ReminderId, setting: ReminderSetting) => void;
  /** "Senere": hide a reminder until the given day ('YYYY-MM-DD'). */
  snoozeReminder: (id: ReminderId, untilDay: string) => void;
  /** Skip a reminder's current period; it shows again at the next trigger. */
  skipReminder: (id: ReminderId, period: string) => void;
  formatCurrency: (val: number) => string;
  formatCurrencyShort: (val: number) => string;
  restoreGrowthRateDefaults: () => void;
  restoreCustomTaxRateDefault: () => void;
  restoreSavingsTargetDefault: () => void;
  demoMode: boolean;
  toggleDemoMode: () => void;
  /** True on a public demo instance (server DEMO_MODE): demo mode is permanent —
   *  there is no real data behind it to go back to, and the server refuses every
   *  write. The UI hides anything that would exit demo mode, expose the owner's
   *  deployment, or fail against a read-only API. */
  demoLocked: boolean;
  /** Put the demo dataset back the way it started, after a visitor has clicked
   *  around and changed things. Only meaningful while `demoLocked`. */
  resetDemo: () => void;
  /** First-run guided setup. `onboardingCompleted` persists; `onboardingActive`
   *  drives the tour overlay. `startOnboarding` opens it (Settings "replay"),
   *  `completeOnboarding` marks it done and closes it. */
  onboardingCompleted: boolean;
  onboardingActive: boolean;
  /** 'welcome' opens the essentials-first intro; 'hub' opens the full topic hub. */
  onboardingEntry: 'welcome' | 'hub';
  /** Bumped on every open/reset so the guide remounts fresh. */
  onboardingNonce: number;
  startOnboarding: (entry?: 'welcome' | 'hub') => void;
  /** Full reset: reopen from the welcome and mark the guide not-done. */
  resetGuide: () => void;
  completeOnboarding: () => void;
  dataLoadFailed: boolean;
  /** Optional password auth (default off). `authRequired` gates the whole app
   *  behind the login screen; `authEnabled`/`authSource` drive the Settings UI. */
  authRequired: boolean;
  authEnabled: boolean;
  authSource: 'env' | 'app' | 'none';
  login: (password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  setAuthConfig: (enabled: boolean, password?: string) => Promise<{ ok: boolean; error?: string }>;
  /** True when the most recent save failed and changes are pending a retry. */
  saveFailed: boolean;
  /** Briefly true right after a change was persisted — drives the transient "saved" tick. */
  justSaved: boolean;
  /** Manually re-attempt a failed save (used by the "not saved" banner). */
  retrySave: () => void;
  /** True after a newer server version was adopted (concurrent write elsewhere). */
  dataReloaded: boolean;
  /** Set after this tab's edits were merged with a newer server version and saved:
   *  `conflicts` lists the persisted keys where the server's value was kept. */
  dataMerged: { conflicts: string[] } | null;
  /** True once the stored data (or the demo data) is in state. Before that, state holds empty defaults. */
  dataReady: boolean;
  /** Dismiss the "data reloaded" banner. */
  dismissDataReloaded: () => void;
  /** Dismiss the "data merged" banner. */
  dismissDataMerged: () => void;
}

interface FinanceDataContextType {
  income: number;
  setIncome: (val: number) => void;
  /** The month incomes the budget uses: a payslip month less the outlays refunded with it. */
  monthlyIncomes: Record<string, number>;
  /** The month incomes as typed or imported (what the income editor shows and saves). */
  storedMonthlyIncomes: Record<string, number>;
  setMonthlyIncomeForMonth: (monthKey: string, amount: number) => void;
  clearMonthlyIncomeForMonth: (monthKey: string) => void;
  /** 'yyyy-MM' → kroner saved that month instead of the plan (a month with no
   *  room to save). Only that month changes; the plan stays for the rest. */
  savingsMonthOverrides: Record<string, number>;
  /** Set (or with null, clear) one month's saving. */
  setSavingsMonthOverride: (monthKey: string, amount: number | null) => void;
  payslips: Record<string, MonthlyPayslip>;
  setPayslip: (monthKey: string, data: MonthlyPayslip) => void;
  removePayslip: (monthKey: string) => void;
  /** The recorded totals, less what the user said to take out of them (`fillHistory`). */
  netWorthHistory: Record<string, number>;
  /** The history as stored, for the fill dialog (src/lib/historyGaps.ts). */
  historyStores: HistoryStores;
  /** Past months whose net worth lacks debt or an own share: not for comparisons. */
  historyGaps: HistoryGaps;
  /** Fill in the debts, or correct the totals, of a range of past months. */
  fillHistory: (fill: HistoryFill) => void;
  balanceSnapshots: Record<string, BalanceSnapshot>;
  /** Today's balances in snapshot shape — the record the capture effect stores,
   *  and the base a projected future month grows forward from. */
  liveBalanceSnapshot: BalanceSnapshot;
  /** The automation rule set and the balances it acts on. Exposed so a future
   *  month can be projected with the same pure runner that posts the real one;
   *  the runner itself is driven off the real clock and ignores the picked month. */
  automationRules: AutomationRule[];
  automationState: AutomationState;
  /** Backfill/edit a manual snapshot for a past month (source forced to 'manual'). */
  setManualSnapshot: (monthKey: string, snapshot: BalanceSnapshot) => void;
  /** Delete a manual snapshot. Auto snapshots are left alone (they re-capture). */
  deleteManualSnapshot: (monthKey: string) => void;
  /** Wipe all recorded history except the live current month. */
  clearHistory: () => void;
  fixedExpenses: FixedExpense[];
  setFixedExpenses: (val: FixedExpense[]) => void;
  /** Recurring transfers into a savings vehicle. Their own array, not a slice of
   *  `fixedExpenses` — see the `Saving` type. */
  savings: Saving[];
  setSavings: (val: Saving[]) => void;
  debts: Debt[];
  setDebts: (val: Debt[]) => void;
  dailyTransactions: DailyTransaction[];
  setDailyTransactions: (val: DailyTransaction[]) => void;
  accountLabels: Record<string, string>;
  setAccountLabel: (accountKey: string, name: string) => void;
  applyBankSync: (txs: DailyTransaction[], rev?: number, prevRev?: number) => Promise<void>;
  categoryRules: CategoryRule[];
  addCategoryRule: (match: string, category: CategoryKey) => void;
  removeCategoryRule: (id: string) => void;
  labelRules: LabelRule[];
  addLabelRule: (match: string, label: string) => void;
  removeLabelRule: (id: string) => void;
  transferRules: TransferRule[];
  addTransferRule: (match: string) => void;
  removeTransferRule: (id: string) => void;
  /** Merchants whose payments are always outlays (set on new bank rows at sync). */
  outlayRules: OutlayRule[];
  /** Add an outlay rule; it also marks this merchant's unmarked payments after the last payday. Returns their ids. */
  addOutlayRule: (match: string) => string[];
  /** Undo of that back-apply: the rows are ordinary again. */
  unmarkOutlays: (ids: string[]) => void;
  removeOutlayRule: (id: string) => void;
  removeAccountData: (accountKey: string) => void;
  // Per-account view (Budget page): grouping, current filter, and the analysed
  // transaction set (internal transfers netted out + account filter applied).
  accountGroups: { key: string; label: string; count: number }[];
  dataAccounts: { key: string; bank?: string; accountName?: string }[];
  accountFilter: string | null;
  setAccountFilter: (label: string | null) => void;
  internalTransferIds: Set<string>;
  nonTransferTransactions: DailyTransaction[];
  visibleBudgetTransactions: DailyTransaction[];
  categoryBudgets: Partial<Record<CategoryKey, number>>;
  setCategoryBudget: (category: CategoryKey, amount: number | null) => void;
  recurringTemplates: TransactionTemplate[];
  setRecurringTemplates: (val: TransactionTemplate[]) => void;
  assets: Assets;
  updateAsset: (key: NumericAssetKey, value: number) => void;
  /** Set the BSU deposit total, or clear it (undefined) to fall back to the balance. */
  setBsuTotalDeposited: (value: number | undefined) => void;
  /** Set the portfolio's account type and deposits left; undefined = not entered. */
  setPortfolioAccount: (type: PortfolioAccountType | undefined, deposits: number | undefined) => void;
  /** Mark the BSU as used (balance to 0, flag on), or undo it (flag off; the balance stays). */
  setBsuUsed: (used: boolean) => void;
  addSavingsAccount: (name: string, balance: number) => void;
  updateSavingsAccount: (id: string, patch: Partial<Omit<SavingsAccount, 'id'>>) => void;
  removeSavingsAccount: (id: string) => void;
  /** Replace the co-owner list (validate with validateCoOwners first) and
   *  rewrite every stored snapshot's share to match. */
  setCoOwners: (list: CoOwner[]) => void;
  /** Replace the buffer account's earmarks (parts set aside for known costs). */
  setBufferEarmarks: (list: BufferEarmark[]) => void;
  loan: LoanData;
  updateLoan: (key: keyof LoanData, value: number | string) => void;
  pension: Pension;
  updatePension: <K extends keyof Pension>(key: K, value: Pension[K]) => void;
  housingMode: HousingMode;
  setHousingMode: (mode: HousingMode) => void;
  homeowner: HomeownerData;
  updateHomeowner: (key: keyof HomeownerData, value: number | string | PastRate[] | PriorLoanInterest | undefined) => void;
  transition: TransitionData;
  updateTransition: (key: keyof TransitionData, value: number) => void;
  residences: Residence[];
  addResidence: (entry: Omit<Residence, 'id'>) => string;
  updateResidence: (id: string, patch: Partial<Omit<Residence, 'id'>>) => void;
  removeResidence: (id: string) => void;
  /** Write a completed move the user has confirmed (planMove in move.ts). */
  completeMove: (plan: MovePlan) => void;
  secondHomeScenarios: SecondHomeScenario[];
  addSecondHomeScenario: (entry: Omit<SecondHomeScenario, 'id'>) => string;
  updateSecondHomeScenario: (id: string, patch: Partial<Omit<SecondHomeScenario, 'id'>>) => void;
  removeSecondHomeScenario: (id: string) => void;
  /** Persisted household what-if levers for the second-home borrowing-capacity check. */
  boligAssumptions: BoligAssumptions;
  updateBoligAssumptions: (patch: Partial<BoligAssumptions>) => void;
  jobs: JobEntry[];
  addJob: (job: Omit<JobEntry, 'id'>) => string;
  updateJob: (id: string, patch: Partial<Omit<JobEntry, 'id'>>) => void;
  removeJob: (id: string) => void;
  salaries: SalaryEntry[];
  addSalary: (entry: Omit<SalaryEntry, 'id'>) => string;
  updateSalary: (id: string, patch: Partial<Omit<SalaryEntry, 'id'>>) => void;
  removeSalary: (id: string) => void;
  bonuses: BonusEntry[];
  addBonus: (entry: Omit<BonusEntry, 'id'>) => void;
  updateBonus: (id: string, patch: Partial<Omit<BonusEntry, 'id'>>) => void;
  removeBonus: (id: string) => void;
  overtime: OvertimeEntry[];
  addOvertime: (entry: Omit<OvertimeEntry, 'id'>) => void;
  updateOvertime: (id: string, patch: Partial<Omit<OvertimeEntry, 'id'>>) => void;
  removeOvertime: (id: string) => void;
  /** Saves the bonus and overtime rows of imported payslips, and their OTP records with them. */
  addPayslipPay: (pay: { bonuses: Omit<BonusEntry, 'id'>[]; overtime: Omit<OvertimeEntry, 'id'>[] }) => void;
  hoursSnapshots: HoursSnapshot[];
  addHoursSnapshot: (entry: Omit<HoursSnapshot, 'id'>) => void;
  updateHoursSnapshot: (id: string, patch: Partial<Omit<HoursSnapshot, 'id'>>) => void;
  removeHoursSnapshot: (id: string) => void;
  billedHours: BilledHoursEntry[];
  addBilledHours: (entry: Omit<BilledHoursEntry, 'id'>) => void;
  updateBilledHours: (id: string, patch: Partial<Omit<BilledHoursEntry, 'id'>>) => void;
  removeBilledHours: (id: string) => void;
  goals: Goal[];
  addGoal: (g: Omit<Goal, 'id'>) => void;
  updateGoal: (id: string, patch: Partial<Omit<Goal, 'id'>>) => void;
  removeGoal: (id: string) => void;
  /** How the savings target splits across destinations (a plan, not a mover —
   *  see src/lib/savingsAllocation.ts). */
  savingsAllocations: SavingsAllocation[];
  addSavingsAllocation: (a: Omit<SavingsAllocation, 'id'>) => void;
  updateSavingsAllocation: (id: string, patch: Partial<Omit<SavingsAllocation, 'id'>>) => void;
  removeSavingsAllocation: (id: string) => void;
  /** Multi-month automation catch-ups awaiting confirmation (fixed-expense
   *  destinations that fell behind — see the automation runner). */
  /** Master switch for every balance automation. Off = nothing posts and nothing
   *  prompts, but each rule keeps its config and stamp so it resumes on re-enable. */
  automationEnabled: boolean;
  setAutomationEnabled: (on: boolean) => void;
  pendingCatchups: PendingCatchup[];
  confirmCatchup: (expenseId: string) => void;
  declineCatchup: (expenseId: string) => void;
  /** Answer the outstanding portfolio gain review: `next` writes the figures the
   *  user read off the broker, `null` skips. Either way the marker clears. */
  resolveGainReview: (next: { unrealizedGain: number; portfolio: number } | null) => void;
  employerCostConfig: EmployerCostConfig;
  updateEmployerCostConfig: (key: keyof EmployerCostConfig, value: number) => void;
  billingConfig: BillingRateConfig;
  /** `byUser` false: a calculated value frozen by the app, not stamped as the user's. */
  updateBillingConfig: <K extends keyof BillingRateConfig>(key: K, value: BillingRateConfig[K], byUser?: boolean) => void;
  /** The employer-cost page's company model (Enkel/Avansert mode, groups, costs, levers). */
  companyModel: CompanyModel;
  /** Imported broker holdings. Empty until the first import. */
  holdings: HoldingsState;
  /** Companies the user owns (Formue → Selskaper). Empty until the first one is added. */
  companies: CompaniesState;
  setCompanies: Dispatch<SetStateAction<CompaniesState>>;
  /** Apply a confirmed holdings import: holdings, portfolio, gain and pension balances. */
  /** `date` (YYYY-MM-DD, default today) is the day the review was computed for. */
  applyHoldingsImport: (imp: HoldingsImport, date?: string) => void;
  setCompanyModel: Dispatch<SetStateAction<CompanyModel>>;
  inflation: InflationPoint[];
  inflationStale: boolean;
  /** Force a fresh SSB inflation fetch, bypassing the server's attempt cooldown. */
  refreshInflation: () => Promise<void>;
  /** SSB square-metre-price lookup for the current residence, or null. */
  kvmpris: KvmprisData | null;
  kvmprisStale: boolean;
  /** Load the SSB m² price for a postnummer + dwelling type (deduped by key). */
  loadKvmpris: (postnr?: string, type?: string, force?: boolean) => Promise<void>;
  /** Force a fresh SSB m² fetch for the last-loaded residence. */
  refreshKvmpris: () => Promise<void>;
  /** Norges Bank key policy rate (styringsrente), percent, or null. */
  policyRate: number | null;
  policyRateAsOf: string | null;
  policyRateStale: boolean;
  /** Force a fresh Norges Bank policy-rate fetch. */
  refreshPolicyRate: () => Promise<void>;
  wageStats: WageStatPoint[];
  wageStatsStale: boolean;
  importAll: (data: Partial<ExportPayload>) => void;
  buildPayload: () => ExportPayload;
  resetAll: () => void;
  restoreAssetTaxDefaults: () => void;
  restorePensionAssumptionDefaults: () => void;
  restoreEmployerCostDefaults: () => void;
  /** Fields the user has set or confirmed, path → 'yyyy-MM' (src/lib/provenance.ts). */
  touched: Touched;
  /** Stamp fields as set or confirmed by the user this month. */
  markTouched: (...paths: string[]) => void;
}

interface FinanceDerivedContextType {
  /** Today's date ('YYYY-MM-DD'), renewed in a window left open. */
  today: string;
  derivedMonthlyIncome: number;
  grossAnnualIncome: number;
  isMonthlyIncomeOverridden: boolean;
  prevMonthSpending: number;
  /** This month's discretionary spend, transfer-netted — pair with prevMonthSpending. */
  currentMonthSpending: number;
  effectiveIncome: number;
  averageIncome: number;
  /** Last-12-months net income (override or derived), oldest → newest, keyed by month. */
  incomeSeries: { month: string; value: number }[];
  /** Net monthly income implied for any 'yyyy-MM' from salary history + bonuses
   *  (before manual overrides). Used to reconstruct income for past months. */
  derivedNetMonthlyFor: (monthKey: string) => number;
  /** Planned dividends to the user after tax, kr by month (inside `derivedNetMonthlyFor`). */
  plannedDividends: Record<string, number>;
  recommendedSpending: number;
  /** Only the UNALLOCATED remainder of the savings target — 0 once it is fully
   *  automated. For "how much is saved each month", use `plannedMonthlySaving`. */
  recommendedInvestment: number;
  /** Automated contributions + the unallocated remainder: the selected month's
   *  CASH saving, including a one-month adjustment. Add `planPaydown` for the
   *  whole saving a saving/spending split shows. */
  plannedMonthlySaving: number;
  /** The same figure from the plan alone, ignoring a one-month adjustment: what
   *  any projection should annualise, so one skipped month doesn't flatten the
   *  future. Equals `plannedMonthlySaving` when the month isn't adjusted. Cash
   *  only: a projection amortizes the loans with `planPaydown` instead. */
  planMonthlySaving: number;
  /** `planMonthlySaving` for the real current month, whatever month is being
   *  viewed. For views that project from today (Assets). */
  currentPlanMonthlySaving: number;
  /** `planMonthlySaving` for views that multiply it by 12: a skattekort month uses the card year's mean income. */
  projectionMonthlySaving: number;
  /** Where `projectionMonthlySaving` goes, on the same income (the forecast's wealth tax). */
  projectionSavingsSplit: SavingsSplit;
  /** The plan's transfers for the selected month, ignoring a one-month
   *  adjustment. Equals `savingsContributions` when the month isn't adjusted. */
  planSavingsContributions: number;
  /** The selected month's loan paydowns the savings allocation set up
   *  (`planPaydownTotal`). Saving, not spending: they fill part of the savings
   *  target. Not in `plannedMonthlySaving`, which is cash. */
  planPaydown: number;
  /** The selected month's savings target as a percent of the savings base:
   *  `savingsTargetPercent`, or the month's adjustment restated as a percent. */
  monthSavingsTargetPercent: number;
  suggestedInvestment: number;
  conservativeMode: boolean;
  conservativeReason: ConservativeReason;
  totalDebt: number;
  capacityDebt: number;
  netWorth: number;
  studentDebt: number;
  /** The current home's mortgage today (`currentMortgage`): the one source of
   *  its balance, rate and term for every projection. A first buyer's Assets
   *  debt is held flat (`amortises: false`). */
  currentMortgage: CurrentMortgage;
  /** The rentefradrag base: the interest on the user's part of the mortgage, or
   *  the part of the couple's a married user chose (`interestSplit`), in a calendar year. */
  mortgageInterestFor: (year: number) => number;
  /** The same for a normal year from now: for a projection, or a month × 12. */
  fullYearMortgageInterest: number;
  /** The spouses' interest split; null = none chosen, or single. */
  interestSplit: InterestSplit | null;
  /** The spouse in the wealth tax; undefined = single. */
  spouseWealth: SpouseWealth | undefined;
  /** The year's BSU tax credit (10%, under-34, non-homeowner); 0 when not eligible. */
  bsuTaxCredit: number;
  /** Holiday pay for an income year split per job (`holidayPayYear`); null outside Norway. */
  holidayPayFor: (year: number) => HolidayPayYear | null;
  /** Holiday pay above salary for an income year (`holidayPayYear`); 0 outside Norway. */
  holidaySurplusFor: (year: number) => number;
  /** The June/December shaping of the charts' estimated months for the viewed
   *  month (`seasonalShape`); null outside Norway. */
  seasonalIncomeShape: FeriepengerConfig | null;
  /** Everything that leaves free-to-spend every month: the fixed expenses PLUS
   *  the savings transfers. Savings are not consumption, but they do leave the
   *  account, so the budget still has to reserve them. */
  totalFixedExpenses: number;
  /** The part of `totalFixedExpenses` that is a move into savings rather than
   *  spend — i.e. the savings list's total. */
  savingsContributions: number;
  /** The principal the month's mortgage/debt paydown expenses move off the
   *  loans (the user's share; monthlyPaydownPrincipal). Still an expense, but
   *  it builds equity, so the savings rate counts it as kept. From today's
   *  balances, also when viewing another month. */
  paydownPrincipal: number;
  /** Savings for the selected month: live config with derived amounts resolved,
   *  or the recorded snapshot's savings when viewing a past month (read-only). */
  viewSavings: Saving[];
  /** Fixed expenses for the selected month: live config, or the recorded
   *  snapshot's expenses when viewing a past month (read-only). */
  viewFixedExpenses: FixedExpense[];
  /** True when `viewFixedExpenses` came from a past month's snapshot rather than
   *  live config — Budget shows a "recorded" vs "not recorded" cue accordingly. */
  fixedExpensesFromSnapshot: boolean;
  monthlyBudget: number;
  dailyData: DailyDataEntry[];
  reconciliation: Reconciliation;
  totalEquity: number;
  taxOnGain: number;
  netInvestment: number;
  houseEquity: number;
  cryptoTaxOnGain: number;
  netCrypto: number;
}

type FinanceContextType = FinanceSettingsContextType & FinanceDataContextType & FinanceDerivedContextType;

// A full capture of the balance-relevant state as of a given month, so the
// balance pages can be viewed historically once snapshots accumulate. Keyed by
// 'yyyy-MM'. Recorded automatically for the current calendar month.
export interface BalanceSnapshot {
  assets: Assets;
  loan: LoanData;
  pension: Pension;
  homeowner: HomeownerData;
  transition: TransitionData;
  housingMode: HousingMode;
  /** Non-mortgage debts as of that month. Absent on snapshots recorded before
   *  debt historization — those months render equity-only, matching what
   *  `netWorthHistory` recorded at the time (see `historyGaps`). */
  debts?: Debt[];
  /** `debts` were filled in later as an estimate, not recorded that month. */
  debtsEstimated?: boolean;
  /** Snapshot shape version. Absent = v1 (pre-completeness; only the fields
   *  above). v2 adds the optional fields below; v3 splits the savings out of
   *  `fixedExpenses` into their own array. New fields stay optional and guarded
   *  at read time so a v1 month never NaN-poisons a reader. */
  v?: number;
  /** Fixed-expense envelopes/budget composition as of that month, so historical
   *  budget-vs-actual uses the amounts that were in force then, not today's.
   *  On a pre-v3 snapshot this also held that month's savings; they are moved
   *  out at load by `migrateSnapshotSavings`, amounts untouched. */
  fixedExpenses?: FixedExpense[];
  /** Savings as of that month (v3+), so a historical month's savings rate and
   *  target reflect what was actually running then. */
  savings?: Saving[];
  /** Forward assumptions as of that month, so history-mode projections use the
   *  rates that were set then instead of the live ones. */
  assumptions?: {
    savingsTargetPercent: number;
    growthReturnRate: number;
    houseGrowthRate: number;
  };
  /** Per-category budgets as of that month. */
  categoryBudgets?: Partial<Record<CategoryKey, number>>;
  /** How the snapshot was recorded: 'auto' (the capture effect) or 'manual'
   *  (the backfill editor, Phase 2). Absent = 'auto'. */
  source?: 'auto' | 'manual';
}

/**
 * What a deleted bank row looked like, kept beside its id in `deletedBankIds` so
 * the first sync after a re-link can recognise it under a new reference format
 * (server/bank.js `dropRelinkFormatTwins`).
 */
export interface DeletedBankTombstone {
  id: string;
  date: string;
  amount: number;
  account?: string;
  /** Finds the account again when its key changed. Absent on older tombstones. */
  accountNumber?: string;
  description: string;
  kind?: 'income' | 'expense';
  pending?: boolean;
  /** On a row in another currency: what the bank sent, which rows are matched on. */
  originalAmount?: number;
  originalCurrency?: string;
}

export interface ExportPayload {
  income: number;
  fixedExpenses: FixedExpense[];
  savings: Saving[];
  dailyTransactions: DailyTransaction[];
  deletedBankIds?: string[];
  deletedBankTombstones?: DeletedBankTombstone[];
  /** User-chosen friendly names for connected accounts, keyed by account key. */
  accountLabels?: Record<string, string>;
  /** User-defined categorization rules (merchant/text → category). */
  categoryRules?: CategoryRule[];
  /** User-defined display names for transactions (merchant/text → label). */
  labelRules?: LabelRule[];
  /** User-marked "own account" destinations (merchant/text → not spending). */
  transferRules?: TransferRule[];
  /** Merchants whose new payments are marked as outlays (merchant/text). */
  outlayRules?: OutlayRule[];
  categoryBudgets?: Partial<Record<CategoryKey, number>>;
  debts?: Debt[];
  assets: Assets;
  loan: LoanData;
  pension?: Pension;
  recurringTemplates: TransactionTemplate[];
  monthlyIncomes?: Record<string, number>;
  payslips?: Record<string, MonthlyPayslip>;
  netWorthHistory?: Record<string, number>;
  /** What the user said to take out of a month's recorded total, kr. */
  netWorthHistoryDeductions?: Record<string, TotalDeductions>;
  balanceSnapshots?: Record<string, BalanceSnapshot>;
  housingMode?: HousingMode;
  homeowner?: HomeownerData;
  transition?: TransitionData;
  residences?: Residence[];
  secondHomeScenarios?: SecondHomeScenario[];
  boligAssumptions?: BoligAssumptions;
  lang?: Language;
  currentMonth?: string;
  savingsTargetPercent?: number;
  growthReturnRate?: number;
  forecastAssumptions?: ForecastAssumptions;
  houseGrowthRate?: number;
  cashGrowthRate?: number;
  cryptoGrowthRate?: number;
  displayCurrency?: 'NOK' | 'USD' | 'custom';
  nokToUsd?: number;
  customCurrencyCode?: string;
  customCurrencyRate?: number;
  jobs?: JobEntry[];
  salaries?: SalaryEntry[];
  bonuses?: BonusEntry[];
  overtime?: OvertimeEntry[];
  hoursSnapshots?: HoursSnapshot[];
  billedHours?: BilledHoursEntry[];
  goals?: Goal[];
  savingsAllocations?: SavingsAllocation[];
  region?: Region;
  customTaxRatePct?: number;
  taxCard?: TaxCard | null;
  skatteetaten?: SkatteetatenData | null;
  employerCostConfig?: EmployerCostConfig;
  billingConfig?: BillingRateConfig;
  companyModel?: CompanyModel;
  /** Investment holdings imported from a broker (see src/lib/holdings). */
  holdings?: HoldingsState;
  /** Companies the user owns and who owns what (see src/lib/company/companies). */
  companies?: CompaniesState;
  hiddenNavItems?: string[];
  onboardingCompleted?: boolean;
  assumptionsNudgeDismissed?: boolean;
  incomeReminderDismissedMonth?: string;
  conservativeNudgeDismissedMonth?: string;
  savingsMonthOverrides?: Record<string, number>;
  payday?: number;
  /** Import reminder settings (src/lib/reminders). */
  reminders?: RemindersState;
  /** Free-text context the user (or an AI assistant) keeps about their plans and
   *  long-term goals — e.g. "want to start my own company in ~3 years". Purely
   *  narrative; not used in any calculation, exposed to the MCP server for context. */
  aiContext?: string;
  profile?: Profile;
  /** Manual overrides of the auto-derived Låneevne inputs (null = follow auto). */
  capacityOverrides?: CapacityOverrides;
  /** Manual gross-salary override on the employer-cost page (null = follow auto). */
  employerSalaryOverride?: number | null;
  /** Dismissed envelope-link suggestions, by fixed-expense id. */
  dismissedLinkSuggestions?: string[];
  /** Dismissed recurring-payment suggestions, by detector key. */
  dismissedRecurringSuggestions?: string[];
  /** Budget "these transfers still count as spend" hint — dismissed for good. */
  transferHintDismissed?: boolean;
  projectionIncludeGrowth?: boolean;
  /** Fields the user has set or confirmed, path → 'yyyy-MM' (src/lib/provenance.ts). */
  touched?: Touched;
  /** Master switch for the balance automations. Absent on pre-feature blobs →
   *  defaults to true, so existing destination-bearing expenses keep posting. */
  automationEnabled?: boolean;
}

export interface DailyDataEntry {
  date: Date;
  dateStr: string;
  spent: number;         // raw expense total that day (what actually left the account)
  discretionary: number; // portion that drew down the daily budget (spillover + non-enveloped)
  balance: number;
  transactions: DailyTransaction[];
}

// `makeId` (imported from lib/savingsMigration) is module-level so id-minting
// actions stay referentially stable (no closure over component state).

// The add/update/remove triple shared by every id-keyed array entity (jobs,
// salaries, bonuses, overtime, hours snapshots, goals). `add` mints an id and
// returns it (callers that don't need it, e.g. bonuses, ignore the return).
// Built once from a stable useState setter, so the actions stay referentially
// stable (memoize the result with empty deps).
type ArraySetter<T> = (updater: (prev: T[]) => T[]) => void;
function makeCrud<T extends { id: string }>(setter: ArraySetter<T>, prefix: string) {
  return {
    add: (entry: Omit<T, 'id'>): string => {
      const id = makeId(prefix);
      setter(prev => [...prev, { ...entry, id } as T]);
      return id;
    },
    update: (id: string, patch: Partial<Omit<T, 'id'>>): void =>
      setter(prev => prev.map(x => (x.id === id ? { ...x, ...patch } : x))),
    remove: (id: string): void => setter(prev => prev.filter(x => x.id !== id)),
  };
}

// `migrateSavingsAccounts` / `migrateSnapshotSavings` moved to
// lib/savingsMigration.ts so the payload registry (and its tests) can apply them
// without pulling in React; the registry now owns the assets/snapshot reads.

const FinanceSettingsContext = createContext<FinanceSettingsContextType | undefined>(undefined);
const FinanceDataContext = createContext<FinanceDataContextType | undefined>(undefined);
const FinanceDerivedContext = createContext<FinanceDerivedContextType | undefined>(undefined);

// How often a visible window checks the server's data rev (see refetchIfNewer).
const REV_CHECK_MS = 5 * 60_000;
// The browser's cap on a keepalive request body (fetch spec: 64 KiB in flight).
const KEEPALIVE_MAX_BYTES = 64 * 1024;
// A save with no answer by then counts as failed (banner + retry), so a request
// stalled by sleep or a network change can't hold up every later save. A big
// body gets more time per MiB, so a slow upload is not cut off.
const SAVE_TIMEOUT_MS = 30_000;
const SAVE_TIMEOUT_PER_MIB_MS = 20_000;
// Most unanswered save ids a save names in X-After-Save (the server takes as many).
const MAX_UNANSWERED = 20;

/** A random id for X-Save-Id. getRandomValues also works over plain http on a LAN. */
function newSaveId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function FinanceProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Language>('nb');
  const [displayCurrency, setDisplayCurrency] = useState<'NOK' | 'USD' | 'custom'>('NOK');
  const [nokToUsd, setNokToUsdState] = useState<number>(DEFAULT_NOK_TO_USD);
  const [customCurrencyCode, setCustomCurrencyCode] = useState<string>('');
  const [customCurrencyRate, setCustomCurrencyRate] = useState<number>(1);

  const setNokToUsd = (rate: number) => setNokToUsdState(rate);

  const t = translations[lang];

  const [currentMonth, setCurrentMonth] = useState<Date>(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), 1);
  });
  // Defaults to the reproducible, contributions-only view; persisted from there.
  const [projectionIncludeGrowth, setProjectionIncludeGrowth] = useState(false);
  const [touched, setTouched] = useState<Touched>({});

  const [income, setIncome] = useState<number>(EXAMPLE_INCOME);
  const [monthlyIncomes, setMonthlyIncomes] = useState<Record<string, number>>({});
  const [savingsMonthOverrides, setSavingsMonthOverrides] = useState<Record<string, number>>({});
  const [payslips, setPayslips] = useState<Record<string, MonthlyPayslip>>({});
  const [netWorthHistory, setNetWorthHistory] = useState<Record<string, number>>({});
  const [netWorthHistoryDeductions, setNetWorthHistoryDeductions] = useState<Record<string, TotalDeductions>>({});
  const [balanceSnapshots, setBalanceSnapshots] = useState<Record<string, BalanceSnapshot>>({});
  const [savingsTargetPercent, setSavingsTargetPercent] = useState<number>(DEFAULT_SAVINGS_TARGET_PCT);
  const [fixedExpenses, setFixedExpenses] = useState<FixedExpense[]>(DEFAULT_FIXED_EXPENSES);
  const [savings, setSavings] = useState<Saving[]>([]);
  const [debts, setDebts] = useState<Debt[]>([]);
  const [dailyTransactions, setDailyTransactions] = useState<DailyTransaction[]>([]);
  // Ids of bank-imported (eb-) rows the user deleted. Persisted so the server's
  // sync/reconcile can't resurrect them (see server/bank.js mergeTransactions).
  const [deletedBankIds, setDeletedBankIds] = useState<string[]>([]);
  // Fingerprints of those deleted rows, for the re-link match (addDeletedBankTombstones).
  const [deletedBankTombstones, setDeletedBankTombstones] = useState<DeletedBankTombstone[]>([]);
  // Friendly names for connected accounts, keyed by the transaction `account`
  // key (e.g. 'ab12:uid-1'). Empty string clears back to the bank-provided name.
  const [accountLabels, setAccountLabels] = useState<Record<string, string>>({});
  // User-defined categorization rules (merchant/text → category), applied ahead
  // of the built-in engine at the ingest/backfill chokepoint.
  const [categoryRules, setCategoryRules] = useState<CategoryRule[]>([]);
  // Custom transaction display names (merchant/text → label), applied at render.
  const [labelRules, setLabelRules] = useState<LabelRule[]>([]);
  // Destinations the user marked as their own account (merchant/text): payments
  // to these are internal transfers, netted out of spend/savings-rate/charts.
  const [transferRules, setTransferRules] = useState<TransferRule[]>([]);
  // Merchants whose payments are always outlays for the employer: stamped on
  // new bank rows at sync (server/bank.js), so a row set back to «Vanlig» stays so.
  const [outlayRules, setOutlayRules] = useState<OutlayRule[]>([]);
  const [categoryBudgets, setCategoryBudgets] = useState<Partial<Record<CategoryKey, number>>>({});
  const [recurringTemplates, setRecurringTemplates] = useState<TransactionTemplate[]>([]);
  const [assets, setAssets] = useState<Assets>(DEFAULT_ASSETS);
  const [loan, setLoan] = useState<LoanData>(DEFAULT_LOAN);
  const [pension, setPension] = useState<Pension>(DEFAULT_PENSION);
  const [housingMode, setHousingMode] = useState<HousingMode>('first_buyer');
  const [homeowner, setHomeowner] = useState<HomeownerData>(DEFAULT_HOMEOWNER);
  const [transition, setTransition] = useState<TransitionData>(DEFAULT_TRANSITION);
  const [residences, setResidences] = useState<Residence[]>([]);
  const [secondHomeScenarios, setSecondHomeScenarios] = useState<SecondHomeScenario[]>([]);
  const [boligAssumptions, setBoligAssumptions] = useState<BoligAssumptions>(DEFAULT_BOLIG_ASSUMPTIONS);
  const [growthReturnRate, setGrowthReturnRate] = useState<number>(DEFAULT_GROWTH_RATES.growthReturnRate);
  const [forecastAssumptions, setForecastAssumptions] = useState<ForecastAssumptions>(DEFAULT_FORECAST_ASSUMPTIONS);
  const [houseGrowthRate, setHouseGrowthRate] = useState<number>(DEFAULT_GROWTH_RATES.houseGrowthRate);
  const [cashGrowthRate, setCashGrowthRate] = useState<number>(DEFAULT_GROWTH_RATES.cashGrowthRate);
  const [cryptoGrowthRate, setCryptoGrowthRate] = useState<number>(DEFAULT_GROWTH_RATES.cryptoGrowthRate);
  const [jobs, setJobs] = useState<JobEntry[]>([]);
  const [salaries, setSalaries] = useState<SalaryEntry[]>([]);
  const [bonuses, setBonuses] = useState<BonusEntry[]>([]);
  const [overtime, setOvertime] = useState<OvertimeEntry[]>([]);
  const [hoursSnapshots, setHoursSnapshots] = useState<HoursSnapshot[]>([]);
  const [billedHours, setBilledHours] = useState<BilledHoursEntry[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [savingsAllocations, setSavingsAllocations] = useState<SavingsAllocation[]>([]);
  const [inflation, setInflation] = useState<InflationPoint[]>([]);
  const [inflationStale, setInflationStale] = useState<boolean>(false);
  const [kvmpris, setKvmpris] = useState<KvmprisData | null>(null);
  const [kvmprisStale, setKvmprisStale] = useState<boolean>(false);
  const lastKvmprisKey = useRef<string | null>(null);
  const [policyRate, setPolicyRate] = useState<number | null>(null);
  const [policyRateAsOf, setPolicyRateAsOf] = useState<string | null>(null);
  const [policyRateStale, setPolicyRateStale] = useState<boolean>(false);
  const [wageStats, setWageStats] = useState<WageStatPoint[]>([]);
  const [wageStatsStale, setWageStatsStale] = useState<boolean>(false);
  const [region, setRegion] = useState<Region>('no');
  const [customTaxRatePct, setCustomTaxRatePct] = useState<number>(DEFAULT_TAX_RATES.customTaxRatePct);
  const [taxCard, setTaxCard] = useState<TaxCard | null>(null);
  const [skatteetaten, setSkatteetaten] = useState<SkatteetatenData | null>(null);
  const [employerCostConfig, setEmployerCostConfig] = useState<EmployerCostConfig>(DEFAULT_EMPLOYER_COST_CONFIG);
  const [billingConfig, setBillingConfig] = useState<BillingRateConfig>(DEFAULT_BILLING_CONFIG);
  const [companyModel, setCompanyModel] = useState<CompanyModel>(DEFAULT_COMPANY_MODEL);
  const [holdings, setHoldings] = useState<HoldingsState>(EMPTY_HOLDINGS);
  const [companies, setCompanies] = useState<CompaniesState>(EMPTY_COMPANIES);
  const [hiddenNavItems, setHiddenNavItems] = useState<string[]>([]);
  const [assumptionsNudgeDismissed, setAssumptionsNudgeDismissed] = useState(false);
  const [incomeReminderDismissedMonth, setIncomeReminderDismissedMonth] = useState('');
  const [conservativeNudgeDismissedMonth, setConservativeNudgeDismissedMonth] = useState('');
  const [payday, setPayday] = useState<number>(0);
  const [reminders, setReminders] = useState<RemindersState>(EMPTY_REMINDERS);
  const [aiContext, setAiContext] = useState('');
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const [capacityOverrides, setCapacityOverrides] = useState<CapacityOverrides>(DEFAULT_CAPACITY_OVERRIDES);
  const [employerSalaryOverride, setEmployerSalaryOverride] = useState<number | null>(null);
  const [dismissedLinkSuggestions, setDismissedLinkSuggestions] = useState<string[]>([]);
  const [dismissedRecurringSuggestions, setDismissedRecurringSuggestions] = useState<string[]>([]);
  const [transferHintDismissed, setTransferHintDismissed] = useState(false);
  const [automationEnabled, setAutomationEnabled] = useState(true);
  const [demoMode, setDemoMode] = useState(false);
  // demoMode for async code that outlives a render (a save response, a bank
  // sync): set together with setDemoMode, so it is current at once.
  const demoModeRef = useRef(false);
  // Public demo instance (server DEMO_MODE, read at boot from /api/config). Demo
  // mode is then permanent: there is no real data to restore and every write is
  // refused server-side, so the exit affordances are hidden rather than shown
  // and left to fail.
  const [demoLocked, setDemoLocked] = useState(false);
  // First-run guided setup. `onboardingCompleted` is the persisted flag;
  // `onboardingActive` (not persisted) is whether the tour overlay is showing.
  const [onboardingCompleted, setOnboardingCompleted] = useState(false);
  const [onboardingActive, setOnboardingActive] = useState(false);
  // Where the guide opens: 'welcome' = the short essentials-first intro (new
  // users / reset), 'hub' = straight to the full topic hub (manual replay).
  const [onboardingEntry, setOnboardingEntry] = useState<'welcome' | 'hub'>('welcome');
  // Bumped on every open/reset so the guide panel always remounts fresh (picks
  // up the right entry phase) even when it was already open.
  const [onboardingNonce, setOnboardingNonce] = useState(0);

  const loaded = useRef(false);
  // Holds the user's real data while demo mode is active, so it can be restored
  // on exit. In-memory only — a page reload exits demo mode and reloads the real
  // data from the backend (which demo mode never overwrites).
  const demoSnapshot = useRef<Partial<ExportPayload> | null>(null);
  const [dataLoadFailed, setDataLoadFailed] = useState(false);
  // Optional password auth. `authRequired` = a request came back 401 and the user
  // must log in; `authEnabled`/`authSource` reflect /api/auth/status for Settings.
  const [authRequired, setAuthRequired] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authSource, setAuthSource] = useState<'env' | 'app' | 'none'>('none');
  const [saveFailed, setSaveFailed] = useState(false);
  // Briefly flipped true after a successful persist to flash a "saved" tick.
  const [justSaved, setJustSaved] = useState(false);
  const savedFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Optimistic-concurrency revision last seen from the server; echoed on every
  // save so a stale write is rejected instead of clobbering a newer one.
  const revRef = useRef(0);
  // Source the next save is attributed to in the revision history. An import or
  // reset is tagged so it never folds into the editing session before it, which
  // keeps the state just before it as its own restore point.
  const saveSourceRef = useRef<'ui' | 'import'>('ui');
  // Stable-stringified content the server is known to hold (set on load, on
  // adopting a newer version, and after each successful save). The autosave skips the
  // POST when the built payload matches it, so merely opening the app doesn't
  // bump the rev and trigger 409s in other open clients (3.2) — while load-time
  // migrations/sanitize fixes still differ and therefore still self-persist.
  const lastSyncedRef = useRef<string | null>(null);
  // True after we adopted a newer server version (another tab/device or the bank
  // cron wrote in between) — surfaced as a dismissable banner.
  const [dataReloaded, setDataReloaded] = useState(false);
  // Set after a 409 merged this tab's edits with the newer server copy.
  const [dataMerged, setDataMerged] = useState<{ conflicts: string[] } | null>(null);
  // A merge notice that names lost edits stays when the data is reloaded; a plain
  // "merged and saved" notice gives way to the reload notice.
  const keepConflictNotice = (prev: { conflicts: string[] } | null) => (prev?.conflicts.length ? prev : null);
  const [dataReady, setDataReady] = useState(false);

  // Exposed setter that records soft-deletes: when a bank-imported (eb-) row is
  // removed, remember its id in `deletedBankIds` so the server won't re-add it on
  // the next sync/reconcile, and forget it again when the row comes back (undo).
  // Edits (row still present) are unaffected. With `bySync` a bank sync removed the
  // rows, not the user: a pending one is then not recorded, because the payment can
  // still book under the same id. A booked one is the twin of another row, and stays
  // away also when the user later changes or deletes that row.
  const setDailyTransactionsTracked = useCallback((val: DailyTransaction[], bySync = false) => {
    const nextIds = new Set(val.map((t) => t.id));
    const removedEb = dailyTransactions
      .filter((t) => typeof t.id === 'string' && t.id.startsWith('eb-') && !nextIds.has(t.id) && !(bySync && t.pending));
    if (removedEb.length) {
      setDeletedBankIds((ids) => Array.from(new Set([...ids, ...removedEb.map((t) => t.id)])));
      setDeletedBankTombstones((prev) => addDeletedBankTombstones(prev, removedEb));
    }
    setDeletedBankIds((ids) => forgetRestoredBankRows(ids, nextIds));
    setDeletedBankTombstones((prev) => forgetRestoredBankRows(prev, nextIds));
    setDailyTransactions(val);
  }, [dailyTransactions]);

  // Exposed setter that keeps a paydown's stamp when the expense leaves its loan
  // (deleted, pointed elsewhere, destination cleared): the months it paid had
  // their interest charged, so another expense's catch-up must not charge them again.
  const setFixedExpensesTracked = useCallback((val: FixedExpense[]) => {
    const departed = recordDepartedPaydowns(assets.departedPaydowns, fixedExpenses, val,
      { allocations: savingsAllocations, debts, housingMode });
    if (departed !== assets.departedPaydowns) setAssets(prev => ({ ...prev, departedPaydowns: departed }));
    setFixedExpenses(val);
  }, [fixedExpenses, assets.departedPaydowns, savingsAllocations, debts, housingMode]);

  // Drop a departed stamp once no catch-up can charge its months again (or its debt is gone).
  useEffect(() => {
    if (!loaded.current) return;
    const pruned = pruneDepartedPaydowns(assets.departedPaydowns, fixedExpenses, debts.map(d => d.id));
    if (pruned === assets.departedPaydowns) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAssets(prev => {
      const { departedPaydowns: _old, ...rest } = prev;
      return pruned ? { ...rest, departedPaydowns: pruned } : rest;
    });
  }, [assets.departedPaydowns, fixedExpenses, debts]);

  // Keep the companies' summary on `assets` in step with the companies, so net
  // worth and the month's balance snapshot count them. Writes only on a real
  // change (a load with a matching summary writes nothing); no companies and a
  // zero summary drop the key, so a blob without companies stays as it was.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAssets(prev => withCompaniesSummary(prev, companies));
  }, [companies, assets.companies]);

  // ── Persist payload: single source of shape (§4.2) ──────────────────────────
  // The one place that projects app state → the persisted/exported blob. Used by
  // autosave, the demo snapshot, and Settings export. `currentMonth` is view
  // state and is added by the callers that need it, not here.
  // The field literal is projected through the registry (`derivePayload`), so its
  // key type is `BuiltPayload` — omitting any persisted field FAILS TO COMPILE.
  const buildPayload = useCallback((): ExportPayload => derivePayload(PAYLOAD_REGISTRY, {
    income, monthlyIncomes, payslips, netWorthHistory, netWorthHistoryDeductions, balanceSnapshots, fixedExpenses, savings,
    dailyTransactions, deletedBankIds, deletedBankTombstones, accountLabels, categoryRules, labelRules, transferRules, outlayRules, categoryBudgets, debts, assets, loan, pension, recurringTemplates,
    housingMode, homeowner, transition, residences, secondHomeScenarios, boligAssumptions, lang,
    savingsTargetPercent, growthReturnRate, forecastAssumptions, houseGrowthRate, cashGrowthRate, cryptoGrowthRate,
    displayCurrency, nokToUsd, customCurrencyCode, customCurrencyRate,
    jobs, salaries, bonuses, overtime, hoursSnapshots, billedHours, goals, savingsAllocations,
    region, customTaxRatePct, taxCard, skatteetaten, employerCostConfig, billingConfig, companyModel, holdings, companies, hiddenNavItems, onboardingCompleted,
    assumptionsNudgeDismissed, incomeReminderDismissedMonth, conservativeNudgeDismissedMonth, savingsMonthOverrides, payday, reminders, aiContext, profile,
    capacityOverrides, employerSalaryOverride,
    dismissedLinkSuggestions, dismissedRecurringSuggestions, transferHintDismissed, automationEnabled,
    projectionIncludeGrowth, touched,
  }), [income, monthlyIncomes, payslips, netWorthHistory, netWorthHistoryDeductions, balanceSnapshots, fixedExpenses, savings,
    dailyTransactions, deletedBankIds, deletedBankTombstones, accountLabels, categoryRules, labelRules, transferRules, outlayRules, categoryBudgets, debts, assets, loan, pension, recurringTemplates,
    housingMode, homeowner, transition, residences, secondHomeScenarios, boligAssumptions, lang, savingsTargetPercent, growthReturnRate, forecastAssumptions,
    houseGrowthRate, cashGrowthRate, cryptoGrowthRate, displayCurrency, nokToUsd,
    customCurrencyCode, customCurrencyRate, jobs, salaries, bonuses, overtime, hoursSnapshots, billedHours,
    goals, savingsAllocations, region, customTaxRatePct, taxCard, skatteetaten, employerCostConfig, billingConfig, companyModel, holdings, companies, hiddenNavItems, onboardingCompleted,
    assumptionsNudgeDismissed, incomeReminderDismissedMonth, conservativeNudgeDismissedMonth, savingsMonthOverrides, payday, reminders, aiContext, profile,
    capacityOverrides, employerSalaryOverride,
    dismissedLinkSuggestions, dismissedRecurringSuggestions, transferHintDismissed, automationEnabled,
    projectionIncludeGrowth, touched]);

  // The one place that applies a loaded/imported blob → app state (§4.2), with
  // sanitization at the boundary (§1.5). `resetMissing` is the ONLY difference
  // between the two callers: on load (resetMissing=true) an absent Group-A field
  // resets to its default (state is fresh); on import/demo (false) it's left as
  // the current value. Group-B fields apply only when present in both paths.
  const applyPayload = useCallback((
    raw: Partial<ExportPayload> | null,
    resetMissing: boolean,
    // Import only: the state the payload overlays, for the mortgage reconcile.
    // Also the pay and bonuses an import keeps, for the pension auto-post stamp.
    current?: Pick<ExportPayload, 'housingMode' | 'assets' | 'homeowner' | 'transition' | 'pension' | 'salaries' | 'jobs' | 'bonuses' | 'overtime'>,
  ) => {
    if (raw == null) return; // first-run (null DB) / no snapshot → keep current state
    const sanitized = sanitizePayload(raw, SANITIZE_SCHEMAS);
    // Bind the persisted-field registry to the raw React state setters (the
    // `PayloadSetters` type makes this map exhaustive — a new field won't compile
    // until it's wired). `currentMonth` is view state and is in neither map.
    const setters: PayloadSetters = {
      income: setIncome, monthlyIncomes: setMonthlyIncomes, payslips: setPayslips,
      netWorthHistory: setNetWorthHistory, netWorthHistoryDeductions: setNetWorthHistoryDeductions, balanceSnapshots: setBalanceSnapshots,
      fixedExpenses: setFixedExpenses, savings: setSavings, dailyTransactions: setDailyTransactions,
      deletedBankIds: setDeletedBankIds, deletedBankTombstones: setDeletedBankTombstones, accountLabels: setAccountLabels, categoryRules: setCategoryRules,
      labelRules: setLabelRules, transferRules: setTransferRules, outlayRules: setOutlayRules, categoryBudgets: setCategoryBudgets, debts: setDebts, assets: setAssets,
      loan: setLoan, pension: setPension, recurringTemplates: setRecurringTemplates,
      housingMode: setHousingMode, homeowner: setHomeowner, transition: setTransition, residences: setResidences,
      secondHomeScenarios: setSecondHomeScenarios, boligAssumptions: setBoligAssumptions, lang: setLang,
      savingsTargetPercent: setSavingsTargetPercent, growthReturnRate: setGrowthReturnRate,
      forecastAssumptions: setForecastAssumptions,
      houseGrowthRate: setHouseGrowthRate, cashGrowthRate: setCashGrowthRate, cryptoGrowthRate: setCryptoGrowthRate,
      displayCurrency: setDisplayCurrency, nokToUsd: setNokToUsdState, customCurrencyCode: setCustomCurrencyCode,
      customCurrencyRate: setCustomCurrencyRate, jobs: setJobs, salaries: setSalaries, bonuses: setBonuses,
      overtime: setOvertime, hoursSnapshots: setHoursSnapshots, billedHours: setBilledHours, goals: setGoals,
      savingsAllocations: setSavingsAllocations, region: setRegion,
      customTaxRatePct: setCustomTaxRatePct, taxCard: setTaxCard, skatteetaten: setSkatteetaten, employerCostConfig: setEmployerCostConfig,
      billingConfig: setBillingConfig, companyModel: setCompanyModel, holdings: setHoldings, companies: setCompanies, hiddenNavItems: setHiddenNavItems,
      onboardingCompleted: setOnboardingCompleted, assumptionsNudgeDismissed: setAssumptionsNudgeDismissed,
      incomeReminderDismissedMonth: setIncomeReminderDismissedMonth,
      conservativeNudgeDismissedMonth: setConservativeNudgeDismissedMonth,
      savingsMonthOverrides: setSavingsMonthOverrides, payday: setPayday, reminders: setReminders,
      aiContext: setAiContext, profile: setProfile,
      capacityOverrides: setCapacityOverrides, employerSalaryOverride: setEmployerSalaryOverride,
      dismissedLinkSuggestions: setDismissedLinkSuggestions,
      dismissedRecurringSuggestions: setDismissedRecurringSuggestions,
      transferHintDismissed: setTransferHintDismissed, automationEnabled: setAutomationEnabled,
      projectionIncludeGrowth: setProjectionIncludeGrowth, touched: setTouched,
    };
    // Load and import only, so registry reads stay clock-free; stored snapshots are
    // left alone (a missing stamp there means "as recorded"; readers migrate them).
    // First move a legacy mortgage balance onto assets.houseDebt
    // (mortgageSlices.ts). An import overlays the current state with the imported
    // balance taking precedence; a slice it changes but did not carry is added to
    // the overlay.
    // A load also starts a legacy term from now and stamps an unstamped pension
    // auto-post (prepareLoadedPayload, shared with the MCP).
    let data = sanitized;
    if (resetMissing) data = prepareLoadedPayload(sanitized, currentMonthKey());
    else {
      if (current) {
        const r = migrateImportedMortgage(current, sanitized, currentMonthKey());
        data = { ...sanitized };
        for (const key of ['assets', 'homeowner', 'transition'] as const) {
          if (sanitized[key] !== undefined || r[key] !== current[key]) Object.assign(data, { [key]: r[key] });
        }
        // An import that drops the job the OTP scheme links to clears the link from
        // the next unposted month on, as removing the job does.
        data = rebaseImportedJobLink(data, current, currentMonthKey());
      }
      // Pension auto-post switched on before switching on stamped the month starts
      // from now; nothing back-posts.
      data = stampLoadedPension(data, current, DEFAULT_PENSION, currentMonthKey());
    }
    applyPersistedFields(PAYLOAD_REGISTRY, setters, data, resetMissing);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const ATTEMPTS = 3;

    // A public demo instance never touches /api/data: the dataset is generated
    // in the browser, so each visitor gets their own sandbox and their edits
    // stay local. `loaded.current` deliberately stays false, which — alongside
    // the `demoMode` guard — means the autosave path can never fire, and the
    // server refuses writes anyway. Ordered before the data load so a demo
    // visitor never sees an empty app flash into demo data.
    const bootDemo = async () => {
      const cfg = await fetch('/api/config')
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
      if (cancelled || !cfg?.demoMode) return false;
      setDemoLocked(true);
      demoModeRef.current = true;
      setDemoMode(true);
      applyPayload(getDemoData(), false);
      setDataReady(true);
      return true;
    };

    // Retry the initial load a few times: a transient miss (e.g. a network
    // hiccup around service-worker activation) otherwise leaves the app showing
    // empty defaults until a manual refresh. Crucially, `loaded.current` is set
    // ONLY on a successful response — including a genuinely empty DB (data ===
    // null on first run, which should be allowed to seed). If every attempt
    // fails we leave it false so the auto-save effect can never overwrite the
    // stored data with empty defaults.
    const load = async () => {
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        try {
          const r = await fetch('/api/data');
          // Auth on + no valid session → show the login screen, don't retry as a
          // load failure (and never mark loaded, so autosave can't clobber).
          if (r.status === 401) { if (!cancelled) setAuthRequired(true); return; }
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const data = await r.json();
          if (cancelled) return;
          revRef.current = Number(r.headers.get('X-Data-Rev') ?? 0);
          lastSyncedRef.current = data === null ? null : stableStringify(data);
          applyPayload(data, true);
          loaded.current = true;
          setDataReady(true);
          // Launch the first-run guided setup for a brand-new user (empty DB →
          // data === null) or one who reloaded mid-tour (flag explicitly false).
          // First-run always opens the gentle essentials-first welcome.
          if (data === null || data?.onboardingCompleted === false) {
            setOnboardingEntry('welcome');
            setOnboardingNonce(n => n + 1);
            setOnboardingActive(true);
          }
          return;
        } catch {
          if (attempt < ATTEMPTS) {
            await new Promise(res => setTimeout(res, attempt * 400));
          }
        }
      }
      if (!cancelled) setDataLoadFailed(true);
    };

    void bootDemo().then((isDemo) => { if (!isDemo && !cancelled) void load(); });
    return () => { cancelled = true; };
  }, [applyPayload]);

  // Auth status (independent of the data load): tells the Settings UI whether a
  // password is set and from where, and gates the app if a session is required.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/status')
      .then(r => (r.ok ? r.json() : null))
      .then((s) => {
        if (cancelled || !s) return;
        setAuthEnabled(!!s.authEnabled);
        setAuthSource(s.source ?? 'none');
        if (s.authEnabled && !s.authenticated) setAuthRequired(true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // A successful login/logout reloads the page: the cookie is now set (or cleared)
  // so re-running the whole load with it is simpler and more robust than surgically
  // re-fetching, and it replays any changes that were pending behind a 401.
  const login = useCallback(async (password: string): Promise<boolean> => {
    try {
      const r = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
      });
      if (r.ok) { void reloadApp(); return true; }
      return false;
    } catch { return false; }
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    // Save pending edits while the session still allows it.
    await settleSavesBeforeReload();
    try { await fetch('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    void reloadApp();
  }, []);

  const setAuthConfig = useCallback(async (enabled: boolean, password?: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const r = await fetch('/api/auth/config', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled, password }),
      });
      if (!r.ok) { const e = await r.json().catch(() => ({})); return { ok: false, error: e.error }; }
      const s = await fetch('/api/auth/status').then(x => (x.ok ? x.json() : null)).catch(() => null);
      if (s) { setAuthEnabled(!!s.authEnabled); setAuthSource(s.source ?? 'none'); }
      return { ok: true };
    } catch { return { ok: false }; }
  }, []);

  // Fetch SSB wage statistics when region is Norway. Hidden in generic mode.
  useEffect(() => {
    if (region !== 'no') {
      // Intentional reset of fetched data when leaving Norway region.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setWageStats([]);
      setWageStatsStale(false);
      return;
    }
    fetch('/api/wage-stats')
      .then(r => r.ok ? r.json() : null)
      .then((data) => {
        if (data && Array.isArray(data.points)) {
          setWageStats(data.points);
          setWageStatsStale(Boolean(data.stale));
        } else setWageStatsStale(true);
      })
      .catch(() => setWageStatsStale(true));
  }, [region]);

  // Fetch SSB inflation data when region is Norway. In 'generic' mode we
  // don't have inflation source for the user's country, so we skip the call
  // and the UI hides inflation-dependent features.
  const loadInflation = useCallback(async (force = false) => {
    const to = currentMonthKey();
    const from = addMonthsKey(to, -12 * 12);
    try {
      const r = await fetch(`/api/inflation?from=${from}&to=${to}${force ? '&force=1' : ''}`);
      if (!r.ok) { setInflationStale(true); return; }
      const data = await r.json();
      if (!data) { setInflationStale(true); return; }
      if (Array.isArray(data.points)) setInflation(data.points);
      // Clear the stale flag when the server served a fresh fetch (relevant on a
      // manual refresh that finally reaches SSB), set it when it's still cached.
      setInflationStale(Boolean(data.stale));
    } catch {
      setInflationStale(true);
    }
  }, []);

  // A manual refresh forces past the server's per-hour SSB attempt cooldown.
  const refreshInflation = useCallback(() => loadInflation(true), [loadInflation]);

  // SSB square-metre price for a residence's kommune (via its postnummer) and
  // dwelling type. Unlike inflation this is per-residence, so the loader takes
  // the postnummer + type and dedups on that key to avoid refetching on every
  // render. `force` bypasses the dedup and the server's per-query cooldown.
  const loadKvmpris = useCallback(async (postnr?: string, type?: string, force = false) => {
    const clean = (postnr || '').replace(/\D/g, '');
    if (clean.length !== 4) {
      setKvmpris(null);
      setKvmprisStale(false);
      lastKvmprisKey.current = null;
      return;
    }
    const key = `${clean}:${type || ''}`;
    if (!force && key === lastKvmprisKey.current) return;
    lastKvmprisKey.current = key;
    try {
      const r = await fetch(`/api/kvmpris?postnr=${clean}&type=${encodeURIComponent(type || '')}${force ? '&force=1' : ''}`);
      if (!r.ok) {
        // Unknown postnummer or a server error — no estimate to show.
        setKvmpris(null);
        setKvmprisStale(false);
        return;
      }
      const data = await r.json();
      setKvmpris({
        poststed: data.poststed ?? '',
        points: Array.isArray(data.points) ? data.points : [],
        latestPrice: typeof data.latestPrice === 'number' ? data.latestPrice : null,
        latestSales: typeof data.latestSales === 'number' ? data.latestSales : null,
        latestQuarter: data.latestQuarter ?? null,
        stale: Boolean(data.stale),
      });
      setKvmprisStale(Boolean(data.stale));
    } catch {
      setKvmprisStale(true);
    }
  }, []);

  const refreshKvmpris = useCallback(() => {
    const key = lastKvmprisKey.current;
    if (!key) return Promise.resolve();
    const [postnr, type] = key.split(':');
    return loadKvmpris(postnr, type, true);
  }, [loadKvmpris]);

  // Norges Bank key policy rate (styringsrente) — a single global series.
  const loadPolicyRate = useCallback(async (force = false) => {
    try {
      const r = await fetch(`/api/policyrate${force ? '?force=1' : ''}`);
      if (!r.ok) { setPolicyRateStale(true); return; }
      const data = await r.json();
      setPolicyRate(typeof data.current === 'number' ? data.current : null);
      setPolicyRateAsOf(data.asOf ?? null);
      setPolicyRateStale(Boolean(data.stale));
    } catch {
      setPolicyRateStale(true);
    }
  }, []);

  const refreshPolicyRate = useCallback(() => loadPolicyRate(true), [loadPolicyRate]);

  useEffect(() => {
    if (region !== 'no') {
      // Intentional reset of fetched data when leaving Norway region.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setInflation([]);
      setInflationStale(false);
      return;
    }
    void loadInflation(false);
  }, [region, loadInflation]);

  useEffect(() => {
    if (region !== 'no') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPolicyRate(null);
      setPolicyRateAsOf(null);
      setPolicyRateStale(false);
      return;
    }
    void loadPolicyRate(false);
  }, [region, loadPolicyRate]);

  // Auto-save: one small queue, and every path goes through it.
  // - payloadRef holds the newest payload (the effect below sets it on change).
  // - inFlight is the one request whose answer counts. A request goes out only
  //   when the newest payload differs from what is in flight, else from the
  //   server's copy (lastSyncedRef), so the same content is never sent twice.
  //   While a save is unanswered there is always something to send: it may have
  //   committed, so even a payload equal to lastSyncedRef (an undone edit) goes.
  // - pumpSave sends the newest payload when nothing is in flight. It runs on the
  //   debounce, on the backoff retry, and after each success, so an edit made
  //   during a save goes out next, on the rev that save returned. No abort: an
  //   aborted save may still commit, and the next one would get a 409.
  // - flushSave (tab hidden, page hide or close) sends the newest payload at once,
  //   also while a save is in flight: waiting would lose it at teardown. The save
  //   it replaces is then unanswered: its answer is ignored, the newer one decides.
  // - unanswered lists the saves sent since the last answer that we never got an
  //   answer for (timed out, network failed, replaced by a flush). Any of them may
  //   have committed, so each save names them in X-After-Save, and the server
  //   accepts it when one of them is the only write since this tab's rev. A
  //   success or a 409 (the server's verdict on that list) clears it.
  // - Each request carries the source it was tagged with (an import must stay its
  //   own restore point). Sending takes the tag; a save that does not land gives
  //   an import tag back for the retry.
  // Each request times out (SAVE_TIMEOUT_MS) into the failure banner and a backoff
  // retry, and goes as keepalive (it outlives the page) when the body fits.
  type SentSave = { id: string; payload: ExportPayload; stable: string; source: 'ui' | 'import'; keepalive: boolean; done: Promise<void> };
  const payloadRef = useRef<ExportPayload | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<SentSave | null>(null);
  const unanswered = useRef<string[]>([]);
  // Bytes of keepalive bodies in flight: the browser allows 64 KiB in all.
  const keepaliveBytes = useRef(0);
  const saveRetries = useRef(0);
  // 409s merged in a row without a successful save (see the 409 branch).
  const mergesInRow = useRef(0);
  // Lets a save's answer and the backoff timer call the latest pumpSave.
  const pumpSaveRef = useRef<() => void>(() => {});
  // Set while applyBankSync waits to apply a sync result: no save goes out until
  // the rows and rev are in, or it would be a 409 on the rev the sync wrote.
  // flushSave skips (the apply sends right after) and settleSaves waits for it.
  const syncWait = useRef<Promise<void> | null>(null);

  const failSave = useCallback(() => {
    setSaveFailed(true);
    // Exponential backoff, capped at 30s.
    saveRetries.current += 1;
    const delay = Math.min(30_000, 1_000 * 2 ** (saveRetries.current - 1));
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { pumpSaveRef.current(); }, delay);
  }, []);

  const sendSave = useCallback((payload: ExportPayload, stable: string): Promise<void> => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const json = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(json).length;
    const keepalive = keepaliveBytes.current + bytes <= KEEPALIVE_MAX_BYTES;
    const id = newSaveId();
    // This request takes the pending tag, and keeps an import tag of the save it replaces.
    const source = inFlight.current?.source === 'import' ? 'import' : saveSourceRef.current;
    saveSourceRef.current = 'ui';
    const giveBackSource = () => { if (source === 'import') saveSourceRef.current = 'import'; };
    if (inFlight.current) unanswered.current = [...unanswered.current, inFlight.current.id].slice(-MAX_UNANSWERED);
    const after = unanswered.current;
    const done = (async () => {
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), SAVE_TIMEOUT_MS + (bytes / 1_048_576) * SAVE_TIMEOUT_PER_MIB_MS);
      if (keepalive) keepaliveBytes.current += bytes;
      let res: Response | null;
      let conflict: { current?: Partial<ExportPayload>; currentRev?: number; currentSource?: string | null } | null = null;
      try {
        res = await fetch('/api/data', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json', 'X-Data-Rev': String(revRef.current), 'X-Headroom-Source': source,
            'X-Save-Id': id, ...(after.length ? { 'X-After-Save': after.join(',') } : {}),
          },
          body: json,
          keepalive,
          signal: timeout.signal,
        });
        if (res.status === 409) conflict = await res.json().catch(() => null);
      } catch {
        res = null;
      } finally {
        clearTimeout(timer);
        if (keepalive) keepaliveBytes.current -= bytes;
      }
      // Replaced by a newer save (flush): that one's answer decides.
      if (inFlight.current?.id !== id) return;
      inFlight.current = null;
      if (!res) {
        // No answer (timeout, network): it may still have committed.
        unanswered.current = [...unanswered.current, id].slice(-MAX_UNANSWERED);
        giveBackSource();
        failSave();
        return;
      }
      if (res.status === 401) {
        // Session expired mid-use. Keep the pending changes and gate the app;
        // a re-login + reload replays them.
        giveBackSource();
        setAuthRequired(true);
        return;
      }
      if (res.status === 409) {
        // A save of ours with no answer may have committed: the base then lacks it,
        // and a merge could bring back what this tab deleted since. Adopt instead.
        const hadUnanswered = after.length > 0 || unanswered.current.length > 0;
        unanswered.current = [];
        // A newer write landed (another tab/device or the bank cron). Not while
        // demo data is on screen: that would replace it, and the rev adopted here
        // would later let the older demo snapshot save over the newer data. Demo
        // exit applies the snapshot with the old rev, so that save gets this 409.
        if (conflict?.current && !demoModeRef.current) {
          // As in pullIfNewer: no queued save may send the old payload on the new rev.
          if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
          saveRetries.current = 0;
          setSaveFailed(false);
          // Merge this tab's newest edits (not only this request's body) with the
          // server copy, against the server copy they were made on (mergeBlob.ts).
          let base: unknown = null;
          try { base = lastSyncedRef.current ? JSON.parse(lastSyncedRef.current) : null; } catch { /* no base: adopt */ }
          const hasBase = !!base && typeof base === 'object' && !Array.isArray(base);
          const mine = payloadRef.current ?? payload;
          // Compare like with like: each copy as this tab would hold it after
          // loading it (sanitized, defaults filled; a field a copy leaves out as
          // this tab holds it), so a filled default never counts as an edit.
          const month = currentMonthKey();
          const normalize = (raw: Partial<ExportPayload>) => ({ ...mine, ...loadedState(raw, month) });
          const baseN = hasBase ? normalize(base as Partial<ExportPayload>) : null;
          const mineN = normalize(mine);
          const unchanged = !!baseN && stableStringify(mineN) === stableStringify(baseN);
          const server = conflict.current;
          revRef.current = Number(conflict.currentRev ?? revRef.current);
          lastSyncedRef.current = stableStringify(server);
          // An import or restore is not merged: keeping server values would not
          // restore. It is adopted as before, so the user can import again.
          // Nor is one that meets a restore, undo or import: started here
          // (appReload.ts) or elsewhere. The server names the writer in
          // currentSource; only a known edit source is merged, and an unknown or
          // missing one (null: the history cannot tell) takes the server copy.
          const importing = source === 'import' || saveSourceRef.current === 'import' || isServerReplacing()
            || !MERGEABLE_SOURCES.has(conflict.currentSource ?? '');
          if (baseN && !unchanged && !importing && !hadUnanswered && mergesInRow.current < 3) {
            mergesInRow.current += 1;
            const { merged, conflicts } = mergeBlob(baseN, mineN, normalize(server), month);
            applyPayload(merged, true);
            payloadRef.current = merged;
            // A notice about edits that were lost stays until the user closes it:
            // conflicts add to the ones shown, and the reload notice is kept.
            setDataMerged((prev) => ({ conflicts: [...new Set([...(prev?.conflicts ?? []), ...conflicts])] }));
            // Save the merged copy now, on the new rev, with this request's tag.
            giveBackSource();
            pumpSaveRef.current();
            return;
          }
          // No edits of ours to keep, no base to merge on, an import or restore, a save with
          // no answer, or three merges in a row did not save: adopt the server
          // copy and say so.
          mergesInRow.current = 0;
          saveSourceRef.current = 'ui';
          applyPayload(server, true);
          setDataMerged(keepConflictNotice);
          setDataReloaded(true);
        }
        return;
      }
      if (!res.ok) { giveBackSource(); failSave(); return; }
      unanswered.current = [];
      mergesInRow.current = 0;
      revRef.current = Number(res.headers.get('X-Data-Rev') ?? revRef.current + 1);
      lastSyncedRef.current = stable;
      saveRetries.current = 0;
      setSaveFailed(false);
      // A real change persisted — flash the "saved" tick briefly.
      setJustSaved(true);
      if (savedFlashTimer.current) clearTimeout(savedFlashTimer.current);
      savedFlashTimer.current = setTimeout(() => setJustSaved(false), 1800);
      // An edit made while this save was out goes now.
      pumpSaveRef.current();
    })();
    inFlight.current = { id, payload, stable, source, keepalive, done };
    return done;
  }, [applyPayload, failSave]);

  const pumpSave = useCallback(() => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    // A save in flight calls pumpSave again when it succeeds; a sync result
    // being applied does when it is in.
    if (inFlight.current || syncWait.current) return;
    const payload = payloadRef.current;
    if (!payload) return;
    // No-op save: state churn (load, adopt, snapshot effects) re-triggers the
    // autosave path with content the server already has — skip the network.
    // Not while a save is unanswered (see above).
    const stable = stableStringify(payload);
    if (stable === lastSyncedRef.current && unanswered.current.length === 0) {
      saveRetries.current = 0;
      mergesInRow.current = 0;
      saveSourceRef.current = 'ui'; // nothing to attribute: don't tag the next edit
      return;
    }
    void sendSave(payload, stable);
  }, [sendSave]);
  useEffect(() => { pumpSaveRef.current = pumpSave; }, [pumpSave]);

  // Send the newest payload now, even with a save in flight (see above).
  const flushSave = useCallback(() => {
    if (!loaded.current || demoModeRef.current || syncWait.current) return;
    const payload = payloadRef.current;
    if (!payload || inFlight.current?.payload === payload) return;
    const stable = stableStringify(payload);
    const sent = inFlight.current ? inFlight.current.stable : unanswered.current.length ? null : lastSyncedRef.current;
    if (stable === sent) return;
    void sendSave(payload, stable);
  }, [sendSave]);

  // Save what is pending now and wait until no save is out (or one failed).
  const settleSaves = useCallback(async () => {
    while (syncWait.current) await syncWait.current;
    pumpSave();
    while (inFlight.current) await inFlight.current.done;
  }, [pumpSave]);
  useEffect(() => registerSaveSettle(settleSaves), [settleSaves]);

  // True when this tab holds edits the server has not confirmed yet: a save is
  // out without an answer, or the payload differs from the server's copy.
  const hasUnsavedEdits = useCallback(() => (
    !!inFlight.current || unanswered.current.length > 0
    || (!!payloadRef.current && stableStringify(payloadRef.current) !== lastSyncedRef.current)
  ), []);

  // Adopt the server's copy when its rev is newer than this tab's. A HEAD request
  // reads the rev first, so an idle check moves no blob. Skipped while this tab
  // has unsaved edits or a save out (in flight or unanswered: the newer rev may be
  // its own), checked again after each request, so we never silently discard the
  // user's work — that case is left to the save-time 409 handler.
  // Off while demo data is on screen; demo exit calls it.
  const pullIfNewer = useCallback(async (notify: boolean) => {
    const busy = () => !loaded.current || demoModeRef.current || !!inFlight.current || unanswered.current.length > 0 || hasUnsavedEdits();
    if (busy()) return;
    // A request that never answers must not hold back a new month's work for good.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(),
      SAVE_TIMEOUT_MS + ((lastSyncedRef.current?.length ?? 0) / 1_048_576) * SAVE_TIMEOUT_PER_MIB_MS);
    try {
      const head = await fetch('/api/data', { method: 'HEAD', signal: timeout.signal });
      if (!head.ok || Number(head.headers.get('X-Data-Rev') ?? 0) <= revRef.current) return;
      const r = await fetch('/api/data', { signal: timeout.signal });
      if (!r.ok) return;
      const serverRev = Number(r.headers.get('X-Data-Rev') ?? 0);
      if (serverRev > revRef.current && !busy()) {
        const data = await r.json();
        if (busy()) return;
        // A debounce that is still pending holds the old payload: drop it, or it
        // could go out with the new rev before the adopted state renders.
        if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
        revRef.current = serverRev;
        lastSyncedRef.current = data === null ? null : stableStringify(data);
        applyPayload(data, true);
        if (notify) {
          setDataMerged(keepConflictNotice);
          setDataReloaded(true);
        }
      }
    } catch { /* offline or no answer: ignore */ } finally { clearTimeout(timer); }
  }, [applyPayload, hasUnsavedEdits]);

  // Today's date and the real month. A tab left open into a new month runs that
  // month's work when it is looked at, so a question is asked before anything it
  // counts on is edited.
  const [today, setToday] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const realMonth = today.slice(0, 7);
  const pulling = useRef(0);

  // Pull the latest before this window can autosave stale data over a newer
  // write (another tab or device, the bank sync, the server's morning monthly
  // work): when a backgrounded tab becomes visible or the window gets focus
  // (banner), and every few minutes while it stays visible (silent, since
  // nothing local is lost: an always-visible desktop window never fires the
  // other two). A new month's work runs after that, on the data another client
  // or the server may have posted already, and never under an open dialog: it
  // waits until the dialog closes.
  useEffect(() => {
    const refetchIfNewer = async (notify: boolean) => {
      if (document.visibilityState !== 'visible') return;
      pulling.current++;
      await pullIfNewer(notify);
      pulling.current--;
      if (pulling.current === 0 && !isDialogOpen()) setToday(format(new Date(), 'yyyy-MM-dd'));
    };
    const onShow = () => { void refetchIfNewer(true); };
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow);
    const timer = setInterval(() => { void refetchIfNewer(false); }, REV_CHECK_MS);
    // Only for a month that waited: closing a dialog is no reason to ask the server.
    const unsubscribe = onDialogsClosed(() => { if (currentMonthKey() !== realMonth) void refetchIfNewer(false); });
    return () => {
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('focus', onShow);
      clearInterval(timer);
      unsubscribe();
    };
  }, [pullIfNewer, realMonth]);

  // Manual retry from the banner.
  const retrySave = useCallback(() => { saveRetries.current = 0; pumpSave(); }, [pumpSave]);

  useEffect(() => {
    if (!loaded.current) return;
    // Never persist while showing demo data — that would clobber the user's real
    // data on the backend. The real data stays safe in `demoSnapshot` until exit.
    if (demoMode) return;
    payloadRef.current = buildPayload();
    // Debounce: reschedule on every change; the trailing call flushes once quiet.
    saveRetries.current = 0;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { pumpSave(); }, 500);
    // NB: `currentMonth` is deliberately NOT persisted or in these deps — it's
    // view state, so paging the month picker must not fire saves, and two devices
    // shouldn't fight over which month is "current".
    // buildPayload changes whenever any persisted field changes, so it's the
    // single trigger for a save — no need to re-list every field here.
  }, [buildPayload, demoMode, pumpSave]);

  // Flush pending changes when the tab is hidden or closed (flushSave). Not
  // sendBeacon: its 64 KiB cap is below a real blob, and its answer can't update
  // the rev, so the next save got a 409.
  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === 'hidden') flushSave(); };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!loaded.current || demoMode) return;
      flushSave();
      // Ask to stay only when the newest edit can't leave with the page: a save
      // failed, or the save out is too big for keepalive.
      if (!hasUnsavedEdits()) return;
      const sent = inFlight.current;
      // In the desktop app the server stops with the window, so keepalive can't help.
      if (!saveFailed && !IS_DESKTOP && sent?.payload === payloadRef.current && sent.keepalive) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('pagehide', flushSave);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [demoMode, flushSave, saveFailed, hasUnsavedEdits]);

  // Auto-categorize the single ingest chokepoint for bank-synced rows, imports,
  // and legacy backfill (`autoCategorizeRows`: manual labels are never touched).
  // Loop-safe: it only writes when a row actually changes, so once nothing more
  // can be matched it stops.
  useEffect(() => {
    const next = autoCategorizeRows(dailyTransactions, categoryRules);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (next !== dailyTransactions) setDailyTransactions(next);
  }, [dailyTransactions, categoryRules]);

  // --- Calculations ---

  // The month incomes every budget figure uses. Same as the stored overrides,
  // except a month whose income is an imported payslip's net: that net includes
  // the outlays refunded with the salary, so the refunds marked in that month
  // come back out (src/lib/outlays.ts). A month with a payslip but no stored
  // income uses the payslip's net. The stored map stays as typed/imported.
  const budgetMonthlyIncomes = useMemo(
    () => outlayAdjustedIncomes(withPayslipIncomes(monthlyIncomes, payslips), payslips, dailyTransactions),
    [monthlyIncomes, payslips, dailyTransactions],
  );

  const monthKey = format(currentMonth, 'yyyy-MM');
  const prevMonthKey = format(subMonths(currentMonth, 1), 'yyyy-MM');


  // The homeowner slice as of today: a notified rate whose month has come is the
  // current rate (notifiedRate.ts). The pages read this; the stored slice and
  // this month's snapshot keep it as entered (currentMortgage applies the notice
  // at the month it is read for), so a month backfilled from them before the
  // notice keeps the old rate. Recomputed when the slice changes, like
  // currentMortgageNow: a tab open across the switch month updates on reload.
  const homeownerNow = useMemo(() => withNotifiedRate(homeowner, currentMonthKey()), [homeowner]);

  // The current home's mortgage today: the current loan in the owner modes
  // (homeowner rate and term, also while transitioning), a first buyer's Assets
  // debt held flat. Every projection and the rentefradrag read it.
  const currentMortgageNow = useMemo(
    () => currentMortgage(housingMode, assets, homeowner, transition, currentMonthKey(), balanceSnapshots),
    [housingMode, assets, homeowner, transition, balanceSnapshots],
  );

  // The mortgage interest (rentefradrag) reduces alminnelig inntekt at 22%, so it's
  // fed into every income-tax calc as an interest deduction: a month's tax with the
  // interest of its own year, a yearly projection with that of a normal year.
  const interestSplit = useMemo(
    () => interestSplitOf(profile, region, assets, currentMonthKey()),
    [profile, region, assets],
  );
  const mortgageInterestFor = useMemo(
    () => mortgageInterestByYear({ housingMode, assets, homeowner, transition, snapshots: balanceSnapshots, profile, region }, currentMonthKey()),
    [housingMode, assets, homeowner, transition, balanceSnapshots, profile, region],
  );
  const fullYearMortgageInterest = useMemo(
    () => fullYearInterestOf(currentMortgageNow, interestSplit),
    [currentMortgageNow, interestSplit],
  );
  const spouseWealth = useMemo(() => spouseWealthOf(profile, region), [profile, region]);

  // BSU tax credit (10%, under-34, non-homeowner) reduces the year's tax.
  const bsuTaxCredit = useMemo(() => calcBsuTaxCredit(assets.bsuAnnualContribution, {
    age: pension.birthYear > 1900 ? new Date().getFullYear() - pension.birthYear : -1,
    ownsHome: housingMode !== 'first_buyer',
    used: assets.bsuUsed,
  }), [assets.bsuAnnualContribution, pension.birthYear, housingMode, assets.bsuUsed]);

  // Holiday pay above salary for an income year (Norway only): taxable income
  // on top of the 12 months of salary. Split per job, so a job change pays the
  // old employer's holiday pay at exit.
  const holidayPayFor = useCallback((year: number): HolidayPayYear | null => (
    region === 'no'
      ? holidayPayYear(year, jobGrossFor(salaries, jobs), employerCostConfig.feriepengesatsPct, jobExtraPay(salaries, jobs, bonuses, overtime))
      : null
  ), [region, salaries, jobs, bonuses, overtime, employerCostConfig.feriepengesatsPct]);
  const holidaySurplusFor = useCallback((year: number): number => holidayPayFor(year)?.surplus ?? 0, [holidayPayFor]);

  // Net monthly income derived from the salary system for an arbitrary month
  // (falls back to the legacy static `income` when no salaries exist).
  const companyDividends = useMemo(() => dividendNetByMonth(companies), [companies]);
  const netIncomeInput = useMemo((): NetIncomeInput => ({
    salaries, jobs, income, region, customTaxRatePct,
    ipsAnnualContribution: pension.ipsAnnualContribution,
    annualMortgageInterest: mortgageInterestFor,
    bsuCredit: bsuTaxCredit,
    bonuses, overtime, taxCard,
    feriepengesatsPct: employerCostConfig.feriepengesatsPct,
    dividends: companyDividends,
  }), [salaries, jobs, region, customTaxRatePct, income, pension.ipsAnnualContribution, bonuses, overtime, mortgageInterestFor, bsuTaxCredit, taxCard, employerCostConfig.feriepengesatsPct, companyDividends]);
  const projectionIncomeInput = useMemo((): NetIncomeInput => ({ ...netIncomeInput, annualMortgageInterest: fullYearMortgageInterest }), [netIncomeInput, fullYearMortgageInterest]);
  const derivedNetMonthlyFor = useCallback((mKey: string): number => netMonthlyIncome(netIncomeInput, mKey), [netIncomeInput]);

  const derivedMonthlyIncome = useMemo(
    () => derivedNetMonthlyFor(monthKey),
    [derivedNetMonthlyFor, monthKey],
  );

  // Gross annual employment income active this month (before tax). Without
  // salaries, the gross whose net (same deductions) is the static monthly-net
  // `income` annualised.
  const grossAnnualIncome = useMemo(() => {
    const fromSalaries = calcActiveGrossAnnual(salaries, jobs, monthKey);
    if (fromSalaries > 0) return fromSalaries;
    return grossFromNetAnnual(income * 12, region, customTaxRatePct, pension.ipsAnnualContribution, fullYearMortgageInterest, bsuTaxCredit, yearOf(monthKey));
  }, [salaries, jobs, monthKey, income, region, customTaxRatePct, pension.ipsAnnualContribution, fullYearMortgageInterest, bsuTaxCredit]);

  // The holiday pay above salary is taxed income on top of a real salary; a
  // gross backed out of a flat net already holds it, and is taxed as it was backed out.
  const seasonalIncomeShape = useMemo(() => {
    const salaried = calcActiveGrossAnnual(salaries, jobs, monthKey) > 0;
    return seasonalShape(
      salaried ? netIncomeInput : projectionIncomeInput,
      grossAnnualIncome,
      salaried ? holidaySurplusFor(yearOf(monthKey)) : 0,
      yearOf(monthKey),
    );
  }, [netIncomeInput, projectionIncomeInput, grossAnnualIncome, salaries, jobs, monthKey, holidaySurplusFor]);

  const isMonthlyIncomeOverridden = monthlyIncomes[monthKey] !== undefined;

  const effectiveIncome = useMemo(() =>
    budgetMonthlyIncomes[monthKey] ?? derivedMonthlyIncome,
  [budgetMonthlyIncomes, monthKey, derivedMonthlyIncome]);

  // The fixed expenses to *view* for the selected month. Live config for the
  // current (and future) month; for a past month with a recorded snapshot, that
  // month's captured expenses, so budget/envelope math reflects what was actually
  // fixed then rather than today's amounts. Editors always mutate live
  // `fixedExpenses`; this is read-only view data (see BudgetPage's read-only gate).
  const fixedExpensesFromSnapshot = monthKey < currentMonthKey()
    && balanceSnapshots[monthKey]?.fixedExpenses !== undefined;
  const viewFixedExpenses = fixedExpensesForMonth(balanceSnapshots, fixedExpenses, monthKey, currentMonthKey());

  // Income minus consumption — the pool a percentage saving is a share of, and
  // the pool the savings target is measured against. Derived from the expenses
  // alone: a saving is not a cost, so taking it off here would make the plan a
  // share of a pool it had already been removed from.
  const savingsPool = useMemo(
    () => savingsBase(effectiveIncome, viewFixedExpenses),
    [effectiveIncome, viewFixedExpenses],
  );
  // The accounts a saving can still reach: one to a deleted account moves
  // nothing, so it is no saving (`resolveSavingsAmounts`). Memoized because the
  // `?? []` fallback is a fresh array each render.
  const savingsAccountList = useMemo(() => assets.savingsAccounts ?? [], [assets.savingsAccounts]);
  // The plan's own loan paydowns: saving, so they count toward the target and
  // stay out of the consumption it is a share of (see planPaydownTotal).
  // A recorded past month keeps the housing mode it had: selling a home later
  // doesn't undo the paydowns that month posted.
  const viewHousingMode = monthKey < currentMonthKey()
    ? balanceSnapshots[monthKey]?.housingMode ?? housingMode
    : housingMode;
  const planPaydown = useMemo(
    () => planPaydownTotal(savingsAllocations, viewFixedExpenses, debts, viewHousingMode),
    [savingsAllocations, viewFixedExpenses, debts, viewHousingMode],
  );

  // Percentage- and rest-based savings are resolved to kroner here, so every
  // total, chart and the automation runner below read one derived amount rather
  // than each recomputing it. A snapshot is NOT resolved: it captured what
  // actually applied in that month, and re-deriving it against today's income
  // would rewrite history.
  const liveSavings = useMemo(
    () => resolveSavingsAmounts(savings, savingsPool, savingsTargetPercent, planPaydown, savingsAccountList),
    [savings, savingsPool, savingsTargetPercent, planPaydown, savingsAccountList],
  );
  // Memoized because the snapshot branch's `?? []` fallback is a fresh array on
  // every render, which would invalidate every memo keyed on this.
  const planViewSavings = useMemo(
    () => (fixedExpensesFromSnapshot ? (balanceSnapshots[monthKey].savings ?? []) : liveSavings),
    [fixedExpensesFromSnapshot, balanceSnapshots, monthKey, liveSavings],
  );
  // The selected month's savings, honouring its own adjustment when the user set
  // one. A recorded month is only capped (its snapshot is never re-resolved); a
  // live one is resolved against the adjustment so a 'rest' row gives way first.
  // The same resolver gives every other month its own savings (CashflowChart,
  // YearReviewPage, the MCP summaries).
  const monthSaving = savingsMonthOverrides[monthKey];
  const viewSavings = useMemo(
    () => savingsForMonth(
      { savings, savingsTargetPercent, savingsMonthOverrides, balanceSnapshots, fixedExpenses, savingsAllocations, debts, housingMode, savingsAccounts: savingsAccountList },
      monthKey, currentMonthKey(), effectiveIncome,
    ),
    [savings, savingsTargetPercent, savingsMonthOverrides, balanceSnapshots, fixedExpenses, savingsAllocations, debts, housingMode, savingsAccountList, monthKey, effectiveIncome],
  );

  // What moves into savings rather than being spent. Budgeting treats it like a
  // fixed expense (it does leave free-to-spend), but the savings rate must add it
  // back or automating more savings reads as a *worse* rate. See savingsRate.ts.
  const savingsContributions = useMemo(() =>
    savingsContributionTotal(viewSavings),
  [viewSavings]);

  // Everything reserved before free-to-spend: bills plus transfers. Savings were
  // part of this total back when they lived in the expense array, and every
  // reader (Dashboard, Assets, Forecast, the Sankey) still means the same thing
  // by it — so the split changes where the number comes from, not what it is.
  const totalFixedExpenses = useMemo(() =>
    viewFixedExpenses.reduce((sum, item) => sum + item.amount, 0) + savingsContributions,
  [viewFixedExpenses, savingsContributions]);

  // Last-12-months income series (relative to the selected month): each month is
  // its manual override if set, otherwise the income derived for THAT month. This
  // reflects real income history — averaging only the overrides map (any months
  // ever set, including the future) badly skews the mean and volatility.
  const incomeSeries = useMemo(
    () => lastNMonthKeys(currentMonth, 12).map((mKey) => ({
      month: mKey,
      // A one-time dividend is not normal income: left out of the mean and volatility.
      value: budgetMonthlyIncomes[mKey] ?? recurringNetMonthlyIncome(netIncomeInput, mKey),
    })),
    [budgetMonthlyIncomes, currentMonth, netIncomeInput],
  );

  const averageIncome = useMemo(
    () => Math.round(incomeSeries.reduce((s, p) => s + p.value, 0) / incomeSeries.length),
    [incomeSeries],
  );

  // The normal months' mean and spread, for the shortfall and volatility
  // warnings: June and December are left out in Norway (see typicalIncome).
  const typical = useMemo(() => typicalIncome(incomeSeries, region), [incomeSeries, region]);
  const incomeVolatility = typical.volatility;
  const typicalMonthIncome = typical.mean;

  // An adjusted month's kroner restated as the percent calcRecommendations takes,
  // against the same pool (income − consumption) it divides by. The plan's
  // paydowns are saving, so they are in that pool and on top of the adjustment.
  const targetPool = savingsPool + planPaydown;
  const monthSavingsTargetPercent = monthSaving === undefined
    ? savingsTargetPercent
    : targetPool > 0 ? Math.min(100, ((monthSaving + planPaydown) / targetPool) * 100) : 0;

  const { recommendedSpending, recommendedInvestment, suggestedInvestment, conservativeMode, conservativeReason } = useMemo(() =>
    // savingsContributions is passed so the target is a share of CONSUMPTION,
    // not of everything: automating a transfer must not shrink the base the next
    // target is computed from. See calcRecommendations. The plan's paydowns are
    // saving too, so they count as set aside.
    calcRecommendations(effectiveIncome, typicalMonthIncome, totalFixedExpenses, incomeVolatility, monthSavingsTargetPercent,
      savingsContributions + planPaydown),
  [effectiveIncome, typicalMonthIncome, totalFixedExpenses, incomeVolatility, monthSavingsTargetPercent, savingsContributions, planPaydown]);

  // The whole month's saving: what already moves automatically PLUS whatever is
  // still unallocated. `recommendedInvestment` alone is only the remainder, so
  // long-range projections that used it went to zero for the most disciplined
  // case — a fully automated target — and understated net worth by the entire
  // contribution. Anything asking "how much do they save a month?" wants this,
  // plus `planPaydown` (cash only here: projections amortize the loans with it).
  const plannedMonthlySaving = savingsContributions + Math.max(0, recommendedInvestment);

  const planSavingsContributions = useMemo(() => savingsContributionTotal(planViewSavings), [planViewSavings]);
  const planMonthlySaving = useMemo(() => {
    if (monthSaving === undefined) return plannedMonthlySaving;
    const planContributions = planSavingsContributions;
    const consumption = totalFixedExpenses - savingsContributions;
    const plan = calcRecommendations(effectiveIncome, typicalMonthIncome, consumption + planContributions,
      incomeVolatility, savingsTargetPercent, planContributions + planPaydown);
    return planContributions + Math.max(0, plan.recommendedInvestment);
  }, [monthSaving, plannedMonthlySaving, planSavingsContributions, totalFixedExpenses, savingsContributions,
      effectiveIncome, typicalMonthIncome, incomeVolatility, savingsTargetPercent, planPaydown]);

  // The same plan for the real current month, so a view that projects from today
  // (Assets) doesn't follow the month being browsed elsewhere. The current month
  // always uses the live expenses and plan, never a snapshot or an adjustment.
  // A skattekort month uses the card year's mean (see cardYearMeanNet): the
  // Assets projection multiplies this by 12, so a planned dividend and a
  // commission paid this month are left out of a derived month, and its mortgage
  // interest is that of a normal year. A net set by hand or from a payslip is
  // used as it is, a commission or bonus in it too.
  const currentPlanMonthlySaving = useMemo(() => {
    const nowKey = currentMonthKey();
    const income = budgetMonthlyIncomes[nowKey]
      ?? cardYearMeanNet(netIncomeInput, nowKey)
      ?? projectionNetMonthlyIncome(projectionIncomeInput, nowKey);
    const consumption = fixedExpenses.reduce((sum, item) => sum + item.amount, 0);
    const paydown = planPaydownTotal(savingsAllocations, fixedExpenses, debts, housingMode);
    const planContributions = savingsContributionTotal(
      resolveSavingsAmounts(savings, savingsBase(income, fixedExpenses), savingsTargetPercent, paydown, savingsAccountList),
    );
    return planMonthlySavingFor(income, consumption, planContributions, savingsTargetPercent, paydown);
  }, [budgetMonthlyIncomes, netIncomeInput, projectionIncomeInput, fixedExpenses, savings, savingsTargetPercent, savingsAllocations, debts, housingMode, savingsAccountList]);

  // `planMonthlySaving` for views that multiply it by 12 (Dashboard projection,
  // Forecast seed). A skattekort month with no income set by hand has June's
  // holiday pay or December's half trekk in it, so it uses the card year's mean.
  // Any other month is taxed with the mortgage interest of a normal year, without
  // a planned dividend or a commission, unless its income is set by hand or from
  // a payslip: that net is used as it is.
  const { monthly: projectionMonthlySaving, split: projectionSavingsSplit } = useMemo(() => {
    const plan = (monthly: number, transfers: Saving[]) => ({ monthly, split: savingsSplit(transfers, monthly) });
    const mean = budgetMonthlyIncomes[monthKey] === undefined
      ? cardYearMeanNet(netIncomeInput, monthKey)
        ?? projectionNetMonthlyIncome(projectionIncomeInput, monthKey)
      : null;
    if (mean === null || mean === effectiveIncome) return plan(planMonthlySaving, planViewSavings);
    const consumption = viewFixedExpenses.reduce((sum, item) => sum + item.amount, 0);
    const transfers = fixedExpensesFromSnapshot
      ? planViewSavings
      : resolveSavingsAmounts(savings, savingsBase(mean, viewFixedExpenses), savingsTargetPercent, planPaydown, savingsAccountList);
    return plan(planMonthlySavingFor(mean, consumption, savingsContributionTotal(transfers), savingsTargetPercent, planPaydown), transfers);
  }, [budgetMonthlyIncomes, monthKey, netIncomeInput, projectionIncomeInput, effectiveIncome, planMonthlySaving, viewFixedExpenses,
      fixedExpensesFromSnapshot, planViewSavings, savings, savingsTargetPercent, planPaydown, savingsAccountList]);

  const setMonthlyIncomeForMonth = useCallback((key: string, amount: number) => {
    setMonthlyIncomes(prev => ({ ...prev, [key]: amount }));
  }, []);

  const clearMonthlyIncomeForMonth = useCallback((key: string) => {
    setMonthlyIncomes(prev => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const setPayslip = useCallback((key: string, data: MonthlyPayslip) => {
    setPayslips(prev => ({ ...prev, [key]: data }));
  }, []);

  // One reviewed Skatteetaten import. The caller computed the payslips from the
  // plan (applySkatteetatenPayslips); a null card means the file had none or it
  // was unchanged, so the stored card stays.
  const applySkatteetatenImport = useCallback((r: { payslips: Record<string, MonthlyPayslip>; monthlyIncomes: Record<string, number>; taxCard: TaxCard | null; data: SkatteetatenData }) => {
    setPayslips(r.payslips);
    setMonthlyIncomes(r.monthlyIncomes);
    if (r.taxCard) setTaxCard(r.taxCard);
    setSkatteetaten(r.data);
  }, []);

  const removePayslip = useCallback((key: string) => {
    setPayslips(prev => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  // Backfill/edit a manual snapshot for a past month. Forces source:'manual' and
  // v:2 so it's distinguishable from auto captures and safe to delete later. The
  // auto-capture effect only ever targets the real current month, so a manual
  // snapshot for any other month is never overwritten.
  const setManualSnapshot = useCallback((monthKey: string, snapshot: BalanceSnapshot) => {
    setBalanceSnapshots(prev => ({ ...prev, [monthKey]: { ...snapshot, source: 'manual', v: 2 } }));
  }, []);

  const deleteManualSnapshot = useCallback((monthKey: string) => {
    setBalanceSnapshots(prev => {
      if (prev[monthKey]?.source !== 'manual') return prev; // never delete auto captures
      const next = { ...prev };
      delete next[monthKey];
      return next;
    });
  }, []);

  // Discard all recorded history, keeping only the live current month. Used to
  // start the graphs clean after a change to how net worth is computed leaves
  // older snapshots inconsistent. The current month stays correct on its own
  // (the auto-capture effects always target it), so we preserve it rather than
  // leave a gap until the next slice change re-captures it.
  const clearHistory = useCallback(() => {
    const nowKey = currentMonthKey();
    setNetWorthHistory(prev => (nowKey in prev ? { [nowKey]: prev[nowKey] } : {}));
    setNetWorthHistoryDeductions({});
    setBalanceSnapshots(prev => (prev[nowKey] ? { [nowKey]: prev[nowKey] } : {}));
  }, []);

  const monthlyBudget = recommendedSpending;
  const daysInMonth = getDaysInMonth(currentMonth);
  const dailyBudget = monthlyBudget / daysInMonth;

  const monthInterval = useMemo(() => {
    const start = startOfMonth(currentMonth);
    const end = endOfMonth(currentMonth);
    return eachDayOfInterval({ start, end });
  }, [currentMonth]);

  // Money moved between two of the user's own connected accounts double-counts
  // as an expense + an income; net those pairs out of the budget analysis.
  // Two-legged pairs the matcher can prove automatically, plus one-legged moves
  // to destinations the user marked as their own account (transferRules) — the
  // payments (card/savings/loan) whose counterpart leg isn't imported. Shared
  // with the MCP server via the pure `excludedTransferIds` helper.
  const internalTransferIds = useMemo(
    () => excludedTransferIds(dailyTransactions, transferRules),
    [dailyTransactions, transferRules],
  );
  // A linked card's balance follows its synced rows. Loop-safe like the
  // categories: it writes only when a balance changes. The monthly work on the
  // server does the same (mcp/monthlyWork.ts).
  useEffect(() => {
    const next = syncCardBalances(debts, dailyTransactions, internalTransferIds, accountLabels);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (next !== debts) setDebts(next);
  }, [debts, dailyTransactions, internalTransferIds, accountLabels]);
  // All accounts, internal transfers removed — for whole-finance surfaces (e.g.
  // the savings rate) that shouldn't be narrowed to one account. Outlays for the
  // employer and their refunds leave too: that money is not the user's own (what
  // the employer refused to pay back is, and stays).
  const nonTransferTransactions = useMemo(
    () => withoutOutlays(dailyTransactions.filter((tx) => !internalTransferIds.has(tx.id))),
    [dailyTransactions, internalTransferIds],
  );
  // The normal month's spending: also without the rows marked as one-offs. The
  // budget pacing and the spending analysis measure this; cashflow and the
  // savings rate keep the one-offs, since that money did leave.
  const budgetTransactions = useMemo(() => withoutOneOffs(nonTransferTransactions), [nonTransferTransactions]);

  // Every row dated in the viewed month — INCLUDING internal transfers, because
  // the ledger still shows them (marked ⇄). Display only: never feed this to the
  // spend arithmetic, or a transfer's expense leg counts as spending.
  const transactionsForMonth = useMemo(() => {
    return dailyTransactions.filter(t => {
      const date = parseISO(t.date);
      return date >= startOfMonth(currentMonth) && date <= endOfMonth(currentMonth);
    });
  }, [dailyTransactions, currentMonth]);

  // The same month, transfer-netted and without one-offs — the set every spend
  // figure is measured on, so the running balance agrees with the category/trend
  // surfaces (which use `budgetTransactions`).
  const spendTransactionsForMonth = useMemo(
    () => withoutOutlays(transactionsForMonth.filter((tx) => !internalTransferIds.has(tx.id) && !isOneOff(tx))),
    [transactionsForMonth, internalTransferIds],
  );

  // Envelope reconciliation: fixed expenses linked to a tracked category are
  // reserved up front (in totalFixedExpenses) AND their real transactions draw the
  // envelope down instead of hitting the daily budget a second time. Single source
  // of truth shared with the budget UI and charts (src/lib/envelopes.ts).
  // Rollover envelopes bring last month's unused room in (src/lib/envelopes.ts
  // `envelopeCarryIn`), read from the recorded months only. Empty when no
  // envelope rolls over, so nothing changes until the user turns it on.
  // The chain reads only the finished months' fixed-expense lists. Their text is
  // the memo key, so the live capture of the current month's snapshot (which
  // replaces `balanceSnapshots` whenever a balance moves) does not rerun it.
  const recordedFixedKey = useMemo(() => {
    const nowKey = currentMonthKey();
    const lists: Record<string, FixedExpense[]> = {};
    for (const m of Object.keys(balanceSnapshots)) {
      const list = recordedFixedExpenses(balanceSnapshots, m, nowKey, fixedExpenses);
      if (list) lists[m] = list;
    }
    return stableStringify(lists);
  }, [balanceSnapshots, fixedExpenses]);
  const recordedFixed = useMemo(() => {
    const lists = JSON.parse(recordedFixedKey) as Record<string, FixedExpense[]>;
    return (m: string) => lists[m];
  }, [recordedFixedKey]);
  const envelopeChain = useMemo(
    () => envelopeCarryIn(budgetTransactions, viewFixedExpenses, monthKey, recordedFixed),
    [budgetTransactions, viewFixedExpenses, monthKey, recordedFixed],
  );
  const envelopeCarry = envelopeChain.carry;
  const reconciliation = useMemo(
    () => reconcile(viewFixedExpenses, budgetTransactions, monthKey, envelopeCarry),
    [viewFixedExpenses, budgetTransactions, monthKey, envelopeCarry],
  );

  // Both sides of the "vs last month" chip, measured identically: income and
  // internal transfers excluded, envelope-covered spend excluded — only
  // discretionary spend counts, so the chip compares like with like instead of
  // counting salary deposits or own-account moves as spending.
  // A recorded month before reuses the chain's reconciliation (with its own carry).
  // While the viewed month is in progress, the month before counts only up to
  // today's day, so the chip doesn't compare part of a month with a whole one.
  const prevMonthSpending = useMemo(() => {
    const throughDay = comparableThroughDay(monthKey, today);
    return envelopeChain.prevRec
      ? discretionarySpendFromReconciliation(envelopeChain.prevRec, budgetTransactions, prevMonthKey, throughDay)
      : discretionarySpendForMonth(
        budgetTransactions,
        fixedExpensesForMonth(balanceSnapshots, fixedExpenses, prevMonthKey, currentMonthKey()),
        prevMonthKey,
        undefined,
        throughDay,
      );
  }, [envelopeChain, budgetTransactions, balanceSnapshots, fixedExpenses, monthKey, prevMonthKey, today]);
  const currentMonthSpending = useMemo(
    () => discretionarySpendForMonth(budgetTransactions, viewFixedExpenses, monthKey, envelopeCarry),
    [budgetTransactions, viewFixedExpenses, monthKey, envelopeCarry],
  );

  // Per-account view (Budget page only, not persisted). Accounts are grouped by
  // their display label, so giving two accounts the same name merges them here.
  const [accountFilter, setAccountFilter] = useState<string | null>(null);
  const accountGroups = useMemo(() => {
    // Group by the specific account (key), display its label. Accounts merge only
    // when they share a custom label (that becomes their shared key).
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const tx of dailyTransactions) {
      const key = accountGroupKey(tx, accountLabels);
      if (!key) continue;
      const existing = map.get(key);
      // A row whose account was filled in later (server backfillRows) has no account name.
      if (existing && tx.accountName) existing.label = accountGroupLabel(tx, accountLabels) || key;
      if (existing) existing.count++;
      else map.set(key, { key, label: accountGroupLabel(tx, accountLabels) || key, count: 1 });
    }
    const groups = [...map.values()].sort((a, b) => b.count - a.count);
    // Disambiguate accounts that show the same label but are different accounts
    // (e.g. two unlabeled accounts under the same holder name) by a short suffix.
    const labelCounts = new Map<string, number>();
    for (const g of groups) labelCounts.set(g.label, (labelCounts.get(g.label) ?? 0) + 1);
    for (const g of groups) {
      if ((labelCounts.get(g.label) ?? 0) > 1 && g.key.includes(':')) g.label = `${g.label} · ${(g.key.split(':').pop() ?? '').slice(-4)}`;
    }
    return groups;
  }, [dailyTransactions, accountLabels]);
  // Distinct account identities seen in the transaction data (key + bank + the
  // bank-provided name). Includes historical/orphaned accounts no longer in a
  // live connection, so they can still be renamed/merged.
  const dataAccounts = useMemo(() => {
    const seen = new Map<string, { key: string; bank?: string; accountName?: string }>();
    for (const tx of dailyTransactions) {
      if (tx.account && !seen.get(tx.account)?.accountName) seen.set(tx.account, { key: tx.account, bank: tx.bank, accountName: tx.accountName });
    }
    return [...seen.values()];
  }, [dailyTransactions]);
  // The transaction set the Budget spending analysis uses: internal transfers and
  // one-offs removed, then narrowed to the selected account group (all when unset).
  const visibleBudgetTransactions = useMemo(
    () => (accountFilter == null
      ? budgetTransactions
      : budgetTransactions.filter((tx) => accountGroupKey(tx, accountLabels) === accountFilter)),
    [budgetTransactions, accountFilter, accountLabels],
  );

  const dailyData: DailyDataEntry[] = useMemo(() => {
    const orderedDays = monthInterval.map(day => format(day, 'yyyy-MM-dd'));
    // Envelope-covered spend is excluded from the running balance; only the
    // discretionary portion (spillover past a full envelope + all non-enveloped
    // spend) draws it down.
    const points = runningEnvelopeBalance(orderedDays, spendTransactionsForMonth, dailyBudget, reconciliation);
    return monthInterval.map((day, i) => {
      const dateStr = orderedDays[i];
      const point = points[i];
      return {
        date: day,
        dateStr,
        spent: point.spent,
        discretionary: point.discretionary,
        balance: point.balance,
        transactions: transactionsForMonth.filter(t => t.date === dateStr),
      };
    });
  }, [monthInterval, transactionsForMonth, spendTransactionsForMonth, dailyBudget, reconciliation]);

  // Latent tax floored at 0: a loss (negative gain) is not a liquid asset, so it
  // must not inflate net worth. The UI clamps inputs ≥0 but JSON import does not.
  const { taxOnGain, netInvestment, houseEquity, cryptoTaxOnGain, netCrypto, totalEquity } = computeEquityBreakdown(assets);
  // `totalEquity` is the asset-side figure (mortgage already netted in houseEquity).
  // Non-mortgage debts reduce it further to give true net worth.
  const totalDebt = debts.reduce((s, d) => s + Math.max(0, d.balance), 0);
  const netWorth = totalEquity - totalDebt;
  // Debt as it counts toward the lending rule (gjeldsgrad / 5×): a revolving credit
  // line counts at its full granted frame, not the drawn balance. Distinct from
  // `totalDebt` (net worth), which always uses the drawn balance.
  const capacityDebt = lendingDebtTotal(debts);
  // Student loans are "soft" debt (low-interest, human-capital) whose real bite
  // is on borrowing capacity, not wealth. Surface net worth excluding it so a big
  // studielån doesn't make the headline equity read poorer than it feels; it
  // still counts fully in totalDebt (so gjeldsgrad/låneevne are unaffected).
  const studentDebt = sumDebtByType(debts, 'student');

  // Snapshot current month's net worth (equity − non-mortgage debt, matching the
  // Dashboard headline) whenever it changes (only for the current real month)
  useEffect(() => {
    if (!loaded.current) return;
    if (monthKey !== currentMonthKey()) return;
    // Deliberate: snapshot the current month's net worth into persisted state when it changes.
    // Returning `prev` unchanged when the value already matches keeps a plain
    // load/reload from dirtying the data (3.2).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNetWorthHistory(prev => {
      const v = netWorthSnapshotValue(assets, debts);
      // A value that is not a number is never stored (and NaN !== NaN would
      // make a new object on every run of this effect).
      if (!Number.isFinite(v)) return prev;
      return prev[monthKey] === v ? prev : { ...prev, [monthKey]: v };
    });
  // Also when the stored value changes: a 409 merge takes the server's value for
  // this month (mergeBlob), and it is computed again here. And on a return to
  // this month, when that merge happened while a past month was shown.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [netWorth, netWorthHistory, monthKey]);

  // Today's balances in snapshot shape. Two readers: the capture effect below
  // stores it as this month's record, and a projected future month grows it
  // forward (see `useBalanceHistory`). One memo so the two can never disagree
  // about which fields make up "the balance state".
  const liveBalanceSnapshot = useMemo<BalanceSnapshot>(() => buildLiveBalanceSnapshot({
    assets, loan, pension, homeowner, transition, housingMode, debts,
    fixedExpenses, savings, savingsTargetPercent, growthReturnRate, houseGrowthRate, categoryBudgets,
  }, currentMonthKey()), [assets, loan, pension, homeowner, transition, housingMode, debts,
       fixedExpenses, savings, savingsTargetPercent, growthReturnRate, houseGrowthRate, categoryBudgets]);

  const historyStores = useMemo<HistoryStores>(() => ({
    snapshots: balanceSnapshots, totals: netWorthHistory, deductions: netWorthHistoryDeductions,
    live: liveBalanceSnapshot, coOwners: assets.coOwners,
  }), [balanceSnapshots, netWorthHistory, netWorthHistoryDeductions, liveBalanceSnapshot, assets.coOwners]);
  const historyGaps = useMemo(() => findHistoryGaps(historyStores, currentMonthKey()), [historyStores]);
  const correctedTotals = useMemo(
    () => totalsAfterDeductions({ totals: netWorthHistory, deductions: netWorthHistoryDeductions, coOwners: assets.coOwners }),
    [netWorthHistory, netWorthHistoryDeductions, assets.coOwners],
  );
  const fillHistory = useCallback((fill: HistoryFill) => {
    const { snapshots, deductions } = filledHistory(historyStores, fill, currentMonthKey());
    setBalanceSnapshots(snapshots);
    setNetWorthHistoryDeductions(deductions);
  }, [historyStores]);

  // Capture the full balance state for the current calendar month whenever it
  // changes, so the balance pages can be viewed historically later. This state is
  // not month-scoped, so we always target the real current month regardless of the
  // selected month.
  useEffect(() => {
    if (!loaded.current) return;
    const nowKey = currentMonthKey();
    const snap = liveBalanceSnapshot;
    // Skip the rewrite when the stored snapshot is structurally identical —
    // the slices get fresh identities on every load/adopt, and rewriting the
    // entry anyway would dirty the data on a plain open (3.2).
    setBalanceSnapshots(prev => (
      prev[nowKey] && stableStringify(prev[nowKey]) === stableStringify(snap)
        ? prev
        : { ...prev, [nowKey]: snap }
    ));
  }, [liveBalanceSnapshot]);

  // The user set or confirmed these fields this month (provenance and balance age).
  const markTouched = useCallback((...paths: string[]) => {
    setTouched(prev => touchPaths(prev, paths, currentMonthKey()));
  }, []);

  // A deleted savings account, debt or fixed expense takes its paths with it,
  // however it was deleted (a page, the guide, an import or the MCP).
  // Returns `prev` unchanged when nothing is gone, so a plain load stays clean.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTouched(prev => pruneTouched(prev, {
      'assets.savingsAccounts': (assets.savingsAccounts ?? []).map(a => a.id),
      'pension.foreignPensions': (pension.foreignPensions ?? []).map(f => f.id),
      debts: debts.map(d => d.id),
      fixedExpenses: fixedExpenses.map(e => e.id),
    }));
  }, [assets.savingsAccounts, pension.foreignPensions, debts, fixedExpenses]);

  // The mortgage balance is stored once, in assets.houseDebt; writing it stamps
  // the month on the homeowner slice. The house value is still held twice
  // (assets.houseValue and transition.currentHouseValue) and mirrored here.
  const updateAsset = useCallback((key: NumericAssetKey, value: number) => {
    setAssets(prev => ({ ...prev, [key]: value }));
    markTouched(`assets.${key}`);
    if (key === 'houseDebt') {
      setHomeowner(prev => ({ ...prev, currentMortgageBalanceAsOf: currentMonthKey() }));
    }
    if (key === 'houseValue') {
      setTransition(prev => ({ ...prev, currentHouseValue: value }));
    }
  }, [markTouched]);

  const setBsuTotalDeposited = useCallback((value: number | undefined) => {
    setAssets(({ bsuTotalDeposited: _old, ...rest }) => (value === undefined ? rest : { ...rest, bsuTotalDeposited: value }));
  }, []);

  const setPortfolioAccount = useCallback((type: PortfolioAccountType | undefined, deposits: number | undefined) => {
    const today = format(new Date(), 'yyyy-MM-dd');
    setAssets(({ portfolioAccountType: _type, portfolioDeposits: _deposits, portfolioDepositsAsOf: _asOf, ...rest }) => ({ ...rest, ...portfolioAccountFields(type, deposits, today) }));
  }, []);

  const setBsuUsed = useCallback((used: boolean) => {
    setAssets(({ bsuUsed: _old, ...rest }) => (used ? { ...rest, bsu: 0, bsuUsed: true } : rest));
  }, []);

  // savingsAccounts is nested in `assets`; adapt setAssets to the array-setter
  // shape so it shares the same CRUD triple as the top-level entities.
  const savingsCrud = useMemo(
    () => makeCrud<SavingsAccount>(
      updater => setAssets(prev => ({ ...prev, savingsAccounts: updater(prev.savingsAccounts ?? []) })),
      'sav',
    ),
    [],
  );
  const addSavingsAccount = useCallback((name: string, balance: number) => {
    savingsCrud.add({ name, balance });
  }, [savingsCrud]);
  // A balance is stamped only when it changes, so a rename keeps its age; a
  // confirmation of an unchanged balance stamps it itself (BalanceCheckCard).
  const updateSavingsAccount = useCallback((id: string, patch: Partial<Omit<SavingsAccount, 'id'>>) => {
    const stored = assets.savingsAccounts?.find(a => a.id === id)?.balance;
    savingsCrud.update(id, patch);
    if (patch.balance !== undefined && patch.balance !== stored) markTouched(`assets.savingsAccounts.${id}.balance`);
  }, [savingsCrud, markTouched, assets.savingsAccounts]);
  const removeSavingsAccount = savingsCrud.remove;

  // Co-owners are edited as a whole list (the shares must validate together).
  // Each change rewrites the stored snapshots from each row's since/until, so
  // history shows the share in force that month rather than a step today.
  const setCoOwners = useCallback((list: CoOwner[]) => {
    setAssets(prev => ({ ...prev, coOwners: list }));
    setBalanceSnapshots(prev => rewriteSnapshotCoOwners(prev, list));
  }, []);

  const setBufferEarmarks = useCallback((list: BufferEarmark[]) => {
    setAssets(({ bufferEarmarks: _old, ...rest }) => (list.length ? { ...rest, bufferEarmarks: list } : rest));
  }, []);

  const updateLoan = useCallback((key: keyof LoanData, value: number | string) => {
    setLoan(prev => ({ ...prev, [key]: value }));
    if (typeof value === 'number') markTouched(`loan.${key}`);
  }, [markTouched]);

  const updatePension = useCallback(<K extends keyof Pension>(key: K, value: Pension[K]) => {
    setPension(prev => ({ ...prev, [key]: value }));
    if (typeof value === 'number') markTouched(`pension.${key}`);
  }, [markTouched]);

  // A confirmed holdings import. Only the figures the import carries change: an
  // import with just pension accounts leaves the portfolio as it was.
  // The plan and the new holdings both come from holdingsRef, which the apply
  // updates at once, so two applies before a re-render build on each other.
  // The effect keeps the ref in step when holdings change any other way.
  const holdingsRef = useRef(holdings);
  useEffect(() => { holdingsRef.current = holdings; }, [holdings]);
  const applyHoldingsImport = useCallback((imp: HoldingsImport, date?: string) => {
    const today = date ?? format(new Date(), 'yyyy-MM-dd');
    const plan = planHoldingsMerge(holdingsRef.current, imp, today);
    const answersReview = importAnswersGainReview(plan, imp, holdingsRef.current.accounts);
    const next = nextHoldingsAfterImport(holdingsRef.current, imp, today);
    holdingsRef.current = next;
    setHoldings(next);
    setAssets(prev => depositsAfterImport(prev, next, today));
    if (plan.portfolio !== undefined) {
      setAssets(prev => ({
        ...prev, portfolio: plan.portfolio!, unrealizedGain: plan.unrealizedGain ?? prev.unrealizedGain,
        ...(answersReview ? { gainReviewMonth: undefined, gainReviewAmount: undefined } : {}),
      }));
    }
    if (plan.pkb !== undefined || plan.ips !== undefined || plan.otp !== undefined) {
      setPension(prev => ({
        ...prev,
        ...(plan.pkb !== undefined ? { pkbBalance: plan.pkb } : {}),
        ...(plan.ips !== undefined ? { ipsBalance: plan.ips } : {}),
        ...(plan.otp !== undefined ? { otpBalance: plan.otp } : {}),
      }));
    }
    // An import is a fresh reading, also when a figure is unchanged.
    const read = [
      plan.portfolio !== undefined && 'assets.portfolio',
      plan.pkb !== undefined && 'pension.pkbBalance',
      plan.ips !== undefined && 'pension.ipsBalance',
      plan.otp !== undefined && 'pension.otpBalance',
    ].filter((p): p is string => typeof p === 'string');
    if (read.length > 0) markTouched(...read);
  }, [markTouched]);

  // Profile is the single source for the pension birth year: setting the birthday
  // writes the derived year through to `pension.birthYear`, so every existing
  // pension reader keeps working unchanged.
  const updateProfile = useCallback((patch: Partial<Profile>) => {
    setProfile(prev => ({ ...prev, ...patch }));
    if ('birthDate' in patch) {
      const year = birthYearFrom(patch.birthDate);
      if (year) setPension(prev => ({ ...prev, birthYear: year }));
    }
  }, []);

  const setCapacityOverride = useCallback((key: keyof CapacityOverrides, value: number | null) => {
    setCapacityOverrides(prev => ({ ...prev, [key]: value }));
  }, []);

  // Dismissals are append-only sets of ids; re-dismissing is a no-op.
  const dismissLinkSuggestion = useCallback((expenseId: string) => {
    setDismissedLinkSuggestions(prev => (prev.includes(expenseId) ? prev : [...prev, expenseId]));
  }, []);

  const dismissRecurringSuggestion = useCallback((key: string) => {
    setDismissedRecurringSuggestions(prev => (prev.includes(key) ? prev : [...prev, key]));
  }, []);

  const dismissTransferHint = useCallback(() => setTransferHintDismissed(true), []);

  const updateEmployerCostConfig = useCallback((key: keyof EmployerCostConfig, value: number) => {
    setEmployerCostConfig(prev => ({ ...prev, [key]: value }));
    markTouched(`employerCostConfig.${key}`);
  }, [markTouched]);

  const updateBillingConfig = useCallback(<K extends keyof BillingRateConfig>(key: K, value: BillingRateConfig[K], byUser = true) => {
    setBillingConfig(prev => ({ ...prev, [key]: value }));
    if (byUser && typeof value === 'number') markTouched(`billingConfig.${key}`);
  }, [markTouched]);

  const toggleNavItem = useCallback((path: string) => {
    setHiddenNavItems(prev => prev.includes(path) ? prev.filter(p => p !== path) : [...prev, path]);
  }, []);

  const dismissAssumptionsNudge = useCallback(() => setAssumptionsNudgeDismissed(true), []);

  const dismissIncomeReminder = useCallback((monthKey: string) => setIncomeReminderDismissedMonth(monthKey), []);
  const dismissConservativeNudge = useCallback((monthKey: string) => setConservativeNudgeDismissedMonth(monthKey), []);
  const setReminderSetting = useCallback((id: ReminderId, setting: ReminderSetting) =>
    setReminders(prev => ({ ...prev, items: { ...prev.items, [id]: normalizeSetting(id, setting) } })), []);
  const snoozeReminder = useCallback((id: ReminderId, untilDay: string) =>
    setReminders(prev => ({ ...prev, snoozedUntil: { ...prev.snoozedUntil, [id]: untilDay } })), []);
  const skipReminder = useCallback((id: ReminderId, period: string) =>
    setReminders(prev => ({ ...prev, skipped: { ...prev.skipped, [id]: period } })), []);
  const restoreDismissedTips = useCallback(() => {
    setAssumptionsNudgeDismissed(false);
    setIncomeReminderDismissedMonth('');
    setConservativeNudgeDismissedMonth('');
  }, []);

  const updateHomeowner = useCallback((key: keyof HomeownerData, value: number | string | PastRate[] | PriorLoanInterest | undefined) => {
    // The term carries the month it was written (see loanTerm.ts).
    const stamp = key === 'nedbetalingstid' ? { nedbetalingstidAsOf: currentMonthKey() } : {};
    // Edit the slice as it reads today, so a rate typed after a notified rate
    // took effect replaces it instead of being overridden by it.
    setHomeowner(prev => ({ ...withNotifiedRate(prev, currentMonthKey()), [key]: value, ...stamp }));
    // An expense that followed a serial loan stops when it becomes an annuity.
    if (key === 'loanType') {
      const month = currentMonthKey();
      const next = { ...withNotifiedRate(homeowner, month), loanType: value as LoanType };
      setFixedExpenses(prev => followersAfterLoanChange(prev, currentMortgage(housingMode, assets, next, transition, month), debts,
        { share: ownershipShares(assets, month).debt, fee: next.termingebyr }));
    }
    if (typeof value === 'number') markTouched(`homeowner.${key}`);
  }, [markTouched, homeowner, housingMode, assets, transition, debts]);

  const updateTransition = useCallback((key: keyof TransitionData, value: number) => {
    setTransition(prev => ({ ...prev, [key]: value }));
    // The transition slice describes the same current home as assets: mirror its value.
    if (key === 'currentHouseValue') {
      setAssets(prev => ({ ...prev, houseValue: value }));
      markTouched('assets.houseValue');
    }
    markTouched(`transition.${key}`);
  }, [markTouched]);

  // User-facing housing-mode switch. The balance stays assets.houseDebt; an
  // owner mode stamps its date if it has none, as a load does. Internal load
  // paths use the raw setHousingMode so they don't trigger this side effect.
  const changeHousingMode = useCallback((mode: HousingMode) => {
    setHousingMode(mode);
    const next = migrateMortgageBalance({ housingMode: mode, homeowner }, currentMonthKey());
    if (next.homeowner !== homeowner) setHomeowner(next.homeowner);
  }, [homeowner]);

  // useState setters are stable, so each CRUD bundle is built once.
  const jobsCrud = useMemo(() => makeCrud<JobEntry>(setJobs, 'job'), []);
  const salariesCrud = useMemo(() => makeCrud<SalaryEntry>(setSalaries, 'sal'), []);
  const bonusesCrud = useMemo(() => makeCrud<BonusEntry>(setBonuses, 'bon'), []);
  const overtimeCrud = useMemo(() => makeCrud<OvertimeEntry>(setOvertime, 'ot'), []);
  const hoursCrud = useMemo(() => makeCrud<HoursSnapshot>(setHoursSnapshots, 'hrs'), []);
  const billedHoursCrud = useMemo(() => makeCrud<BilledHoursEntry>(setBilledHours, 'bil'), []);
  const goalsCrud = useMemo(() => makeCrud<Goal>(setGoals, 'goal'), []);
  const allocationsCrud = useMemo(() => makeCrud<SavingsAllocation>(setSavingsAllocations, 'alloc'), []);
  const residencesCrud = useMemo(() => makeCrud<Residence>(setResidences, 'res'), []);
  const secondHomeCrud = useMemo(() => makeCrud<SecondHomeScenario>(setSecondHomeScenarios, 'sh'), []);

  const addJob = jobsCrud.add;
  const updateJob = jobsCrud.update;
  const removeJob = useCallback((id: string) => {
    jobsCrud.remove(id);
    // Cascade: the job's salary, bonus, overtime, hours and billed-hours rows go with it
    setSalaries(prev => splitJobRows(prev, id).kept);
    setBonuses(prev => splitJobRows(prev, id).kept);
    setOvertime(prev => splitJobRows(prev, id).kept);
    setHoursSnapshots(prev => splitJobRows(prev, id).kept);
    setBilledHours(prev => splitJobRows(prev, id).kept);
    // OTP posted for the deleted bonuses and overtime stays and holds nothing
    // back, and the OTP scheme linked to this job falls back to every job's pay,
    // from the next unposted month on.
    setPension(prev => pensionAfterJobRemoved(prev, id, salaries, jobs, bonuses, overtime, currentMonthKey()));
  }, [jobsCrud, salaries, jobs, bonuses, overtime]);

  const addSalary = salariesCrud.add;
  const updateSalary = salariesCrud.update;
  const removeSalary = salariesCrud.remove;

  const addResidence = residencesCrud.add;
  const updateResidence = residencesCrud.update;
  const removeResidence = residencesCrud.remove;
  // Only the fields the plan carries: a bank sync may have changed other assets.
  // Stored snapshots stay: the co-owner rows change from this month on only.
  const completeMove = useCallback((plan: MovePlan) => {
    setResidences(plan.residences);
    setAssets(prev => ({
      ...prev, houseValue: plan.houseValue, houseDebt: plan.houseDebt,
      ...(prev.coOwners || plan.coOwners.length ? { coOwners: plan.coOwners } : {}),
    }));
    setTransition(prev => ({ ...prev, currentHouseValue: plan.houseValue }));
    setHomeowner(plan.homeowner);
    setFixedExpenses(prev => movedFollowers(prev, plan, debts, currentMonthKey()));
    setHousingMode('homeowner');
    markTouched(
      'assets.houseValue', 'assets.houseDebt', 'transition.currentHouseValue', 'homeowner.originalLoanAmount',
      'homeowner.rente', 'homeowner.nedbetalingstid', 'homeowner.termingebyr',
    );
  }, [markTouched, debts]);

  const addSecondHomeScenario = secondHomeCrud.add;
  const updateSecondHomeScenario = secondHomeCrud.update;
  const removeSecondHomeScenario = secondHomeCrud.remove;
  const updateBoligAssumptions = useCallback(
    (patch: Partial<BoligAssumptions>) => setBoligAssumptions((prev) => ({ ...prev, ...patch })),
    [],
  );

  // Before a bonus or overtime row is deleted or edited, an OTP record of older
  // data (one total per year) is made per row while the rows still match what
  // was posted (see pensionBeforePayChange).
  const otpRecordPerRow = useCallback(() => {
    const month = currentMonthKey();
    setPension(prev => pensionBeforePayChange(prev, otpPayBasis({ salaries, jobs, bonuses, overtime }, month), bonuses, overtime, jobs, month));
  }, [salaries, jobs, bonuses, overtime]);

  const addBonus = bonusesCrud.add;
  const updateBonus = useCallback((id: string, patch: Partial<Omit<BonusEntry, 'id'>>) => {
    otpRecordPerRow();
    bonusesCrud.update(id, patch);
  }, [bonusesCrud, otpRecordPerRow]);
  const removeBonus = useCallback((id: string) => {
    otpRecordPerRow();
    bonusesCrud.remove(id);
  }, [bonusesCrud, otpRecordPerRow]);

  const addOvertime = overtimeCrud.add;
  const updateOvertime = useCallback((id: string, patch: Partial<Omit<OvertimeEntry, 'id'>>) => {
    otpRecordPerRow();
    overtimeCrud.update(id, patch);
  }, [overtimeCrud, otpRecordPerRow]);
  const removeOvertime = useCallback((id: string) => {
    otpRecordPerRow();
    overtimeCrud.remove(id);
  }, [overtimeCrud, otpRecordPerRow]);

  const addPayslipPay = useCallback((pay: { bonuses: Omit<BonusEntry, 'id'>[]; overtime: Omit<OvertimeEntry, 'id'>[] }) => {
    // The OTP record is keyed by row id, so the ids are made here and not in the CRUD adders.
    const added = {
      bonuses: pay.bonuses.map((b): BonusEntry => ({ ...b, id: makeId('bon') })),
      overtime: pay.overtime.map((o): OvertimeEntry => ({ ...o, id: makeId('ot') })),
    };
    if (added.bonuses.length === 0 && added.overtime.length === 0) return;
    const month = currentMonthKey();
    const basis = otpPayBasis({ salaries, jobs, bonuses, overtime }, month);
    setBonuses(prev => [...prev, ...added.bonuses]);
    setOvertime(prev => [...prev, ...added.overtime]);
    setPension(prev => pensionAfterPayImport(prev, added, touched['pension.otpBalance'], basis, bonuses, overtime, jobs, month));
  }, [salaries, jobs, bonuses, overtime, touched]);

  const addHoursSnapshot = hoursCrud.add;
  const updateHoursSnapshot = hoursCrud.update;
  const removeHoursSnapshot = hoursCrud.remove;

  const addBilledHours = billedHoursCrud.add;
  const updateBilledHours = billedHoursCrud.update;
  const removeBilledHours = billedHoursCrud.remove;

  const addGoal = goalsCrud.add;
  const updateGoal = goalsCrud.update;
  const removeGoal = goalsCrud.remove;

  const addSavingsAllocation = allocationsCrud.add;
  const updateSavingsAllocation = allocationsCrud.update;
  const removeSavingsAllocation = allocationsCrud.remove;

  // ── Fixed-expense automations (a recurring expense that moves a balance) ──────
  // A fixed expense with a `destinationKind` grows a savings account or pays down
  // the mortgage / a debt each month by its amount. See src/lib/automation.ts.

  // Multi-month catch-ups awaiting confirmation (view state, not persisted).
  const [waitingCatchups, setPendingCatchups] = useState<PendingCatchup[]>([]);
  // Answers on a loan with more questions wait here until its last one, then post together.
  const [catchupAnswers, setCatchupAnswers] = useState<CatchupAnswers>({});

  // The runner's rules (src/lib/automationPlan.ts). The runner always targets the
  // real current month, so pensionable income is read there too, not at the
  // month the user happens to be viewing.
  const automationRules = useMemo<AutomationRule[]>(() => {
    const nowKey = currentMonthKey();
    return buildAutomationRules({
      currentMonth: nowKey,
      savings,
      savingsMonthOverrides,
      fixedExpenses,
      budgetMonthlyIncomes,
      netIncomeFor: derivedNetMonthlyFor,
      savingsTargetPercent,
      savingsAllocations,
      debts,
      housingMode,
      pension,
      pensionableIncome: otpPayBasis({ salaries, jobs, bonuses, overtime }, nowKey),
      jobs,
      bonuses,
      overtime,
      departedPaydowns: assets.departedPaydowns,
      savingsAccounts: savingsAccountList,
      pensionRuleNames: { otp: t.pensionAutomation.otpRuleName, ips: t.pensionAutomation.ipsRuleName },
    });
  // `realMonth`: the rules are built for the real month, read above.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savings, savingsMonthOverrides, fixedExpenses, budgetMonthlyIncomes, derivedNetMonthlyFor, savingsTargetPercent, savingsAllocations, debts, housingMode, pension, salaries, jobs, bonuses, overtime, t, assets.departedPaydowns, savingsAccountList, realMonth]);

  // Build the runner's balance/rate snapshot from live state (memoized so the
  // effect and the confirm/decline handlers share one source).
  const automationState = useMemo<AutomationState>(() => buildAutomationState({
    assets, pension, debts, housingMode, mortgage: currentMortgageNow,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [assets.savingsAccounts, assets.bufferAccount, assets.portfolio, assets.bsu, assets.coOwners,
      pension.otpBalance, pension.ipsBalance, housingMode, currentMortgageNow, debts, assets.bsuUsed]);

  // The equity-building part of the viewed month's paydown expenses.
  const paydownPrincipal = useMemo(
    () => monthlyPaydownPrincipal(viewFixedExpenses, automationState, currentMonthKey(), savingsAllocations),
    [viewFixedExpenses, automationState, savingsAllocations],
  );

  // Apply resolved postings' absolute new balances to the right slices. Debt
  // writes are one setDebts to avoid stale-closure clobber; the other slices use
  // functional setters and compose safely. A mortgage write stamps its month on
  // the homeowner slice, as updateAsset does.
  const applyPostingBalances = useCallback((postings: ResolvedPosting[]) => {
    const month = currentMonthKey();
    setAssets(prev => postToAssets(prev, postings, month, holdings));
    setHomeowner(prev => postToHomeowner(prev, postings, month));
    setPension(prev => postToPension(prev, postings));
    const nextDebts = postToDebts(debts, postings);
    if (nextDebts !== debts) setDebts(nextDebts);
  }, [debts, holdings]);

  // Stamp lastPostedMonth on the posted rules (see the stamp* helpers).
  const stampPosted = useCallback((ids: Set<string>, month: string, posted: ResolvedPosting[] = []) => {
    setSavings(prev => stampSavings(prev, ids, month, posted));
    setFixedExpenses(prev => stampFixedExpenses(prev, ids, month, posted));
    setPension(prev => stampPension(prev, ids, month, posted));
  }, []);

  // The monthly runner. Modeled on the balanceSnapshots effect: gated by
  // `loaded.current`, targets the real current month, and only writes when there
  // is something to do (so a plain load/reload never dirties data). Single-month
  // posts apply immediately; a ≥2-month gap is deferred to `pendingCatchups`.
  // The master switch off resolves to no postings at all, which clears any
  // prompt and skips every write; each rule keeps its stamp, so flipping it back
  // on resumes rather than restarts.
  useEffect(() => {
    if (!loaded.current) return;
    const currentMonth = currentMonthKey();
    // A new month waits for the open dialog to close (see `realMonth`).
    if (currentMonth !== realMonth && isDialogOpen()) return;
    const { pending, immediate } = planMonthlyRun(automationRules, automationState, currentMonth, automationEnabled);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingCatchups(prev => (stableStringify(prev) === stableStringify(pending) ? prev : pending));
    if (immediate.length === 0) return;
    // Deliberate: post this month's automations into persisted state. The
    // lastPostedMonth stamp + no-op guard make a re-run converge (monthsDue → 0),
    // same shape as the balance-snapshot effect above.
    applyPostingBalances(immediate);
    stampPosted(new Set(immediate.map(p => p.rule.id)), currentMonth, immediate);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [automationRules, automationState, automationEnabled]);

  // The prompts still to answer.
  const pendingCatchups = useMemo(
    () => catchupsToAsk(waitingCatchups, automationRules, automationState, currentMonthKey(), catchupAnswers),
    [waitingCatchups, automationRules, automationState, catchupAnswers],
  );

  // Answer a catch-up prompt: confirm posts every due month, decline posts one
  // and stamps to current so the skipped months don't re-prompt. On a loan with
  // more questions, the answer to the last one posts them all in one calculation.
  const answerCatchup = useCallback((expenseId: string, choice: 'all' | 'one') => {
    const currentMonth = currentMonthKey();
    const { pending } = planMonthlyRun(automationRules, automationState, currentMonth, automationEnabled);
    const { answers, postings, ids } = resolveCatchup(
      pending, automationRules, automationState, currentMonth, catchupAnswers, expenseId, choice);
    setCatchupAnswers(answers);
    if (ids.size === 0) return;
    applyPostingBalances(postings);
    stampPosted(ids, currentMonth, postings);
    setPendingCatchups(prev => prev.filter(p => !ids.has(p.expenseId)));
  }, [automationRules, automationState, automationEnabled, catchupAnswers, applyPostingBalances, stampPosted]);
  const confirmCatchup = useCallback((expenseId: string) => answerCatchup(expenseId, 'all'), [answerCatchup]);
  const declineCatchup = useCallback((expenseId: string) => answerCatchup(expenseId, 'one'), [answerCatchup]);

  // Adjust (or with null, reset) one month's saving. When the current month's
  // transfers were already posted, the balances are corrected by the difference
  // between what moved and what the month now asks for, so money that was not
  // saved never shows up in a savings balance — and resetting puts it back.
  // What the setter last wrote, per month, until the state catches up. Two
  // commits in one tick (Enter, then the input's blur) both see the old state,
  // and the balance correction is not idempotent, so the second must no-op.
  const pendingMonthOverrides = useRef<Record<string, number | undefined>>({});
  useEffect(() => { pendingMonthOverrides.current = {}; }, [savingsMonthOverrides]);
  const setSavingsMonthOverride = useCallback((month: string, value: number | null) => {
    const next = value === null || !Number.isFinite(value) ? undefined : Math.max(0, Math.round(value));
    const pending = pendingMonthOverrides.current;
    const current = month in pending ? pending[month] : savingsMonthOverrides[month];
    if (current === next) return;
    pending[month] = next;
    setSavingsMonthOverrides(prev => {
      if (prev[month] === next) return prev;
      const out = { ...prev };
      if (next === undefined) delete out[month];
      else out[month] = next;
      return out;
    });
    const nowKey = currentMonthKey();
    if (month !== nowKey) return;
    const target = resolveSavingsForMonth(
      savings,
      savingsBase(budgetMonthlyIncomes[nowKey] ?? derivedNetMonthlyFor(nowKey), fixedExpenses),
      savingsTargetPercent,
      next,
      planPaydownTotal(savingsAllocations, fixedExpenses, debts, housingMode),
      savingsAccountList,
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
    if (corrections.length) applyPostingBalances(computeAutomationPostings(corrections, automationState, nowKey));
    if (Object.keys(nowMoved).length) {
      setSavings(prev => prev.map(sv => (sv.id in nowMoved ? { ...sv, postedAmount: nowMoved[sv.id] } : sv)));
    }
  }, [savingsMonthOverrides, savings, budgetMonthlyIncomes, derivedNetMonthlyFor, fixedExpenses, savingsTargetPercent, savingsAllocations, debts, housingMode, savingsAccountList, automationState, applyPostingBalances]);

  // One write for both figures and the marker, so answering the prompt can't
  // land as three separate saves (or leave the marker set if one of them fails).
  const resolveGainReview = useCallback((next: { unrealizedGain: number; portfolio: number } | null) => {
    setAssets(prev => ({
      ...prev,
      ...(next ?? {}),
      gainReviewMonth: undefined,
      gainReviewAmount: undefined,
    }));
  }, []);

  // A buffer-builder contribution (created from the emergency-fund recommendation)
  // self-removes once the buffer reaches its target. Watching the balance — not
  // just monthly postings — means a manual top-up also completes it. Only ever
  // deletes flagged buffer builders; other savings are never touched.
  useEffect(() => {
    if (!loaded.current) return;
    const done = bufferBuilderIdsToRemove(savings, assets.bufferAccount);
    if (done.length === 0) return;
    const drop = new Set(done);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSavings(prev => prev.filter(sv => !drop.has(sv.id)));
  }, [savings, assets.bufferAccount]);

  // Set (or clear, with null / ≤0) a category's monthly budget cap.
  const setCategoryBudget = useCallback((category: CategoryKey, amount: number | null) => {
    setCategoryBudgets(prev => {
      const next = { ...prev };
      if (amount == null || amount <= 0) delete next[category];
      else next[category] = amount;
      return next;
    });
  }, []);

  // Rename a connected account. An empty/blank name clears back to the
  // bank-provided name (the entry is removed from the map).
  const setAccountLabel = useCallback((accountKey: string, name: string) => {
    setAccountLabels(prev => {
      const next = { ...prev };
      const trimmed = name.trim();
      if (trimmed) next[accountKey] = trimmed;
      else delete next[accountKey];
      return next;
    });
  }, []);

  // Add a categorization rule (merchant/text → category). Re-applying is handled
  // by the backfill effect (categoryRules is a dep). A blank match is a no-op;
  // an existing rule for the same match is replaced so its category updates.
  const addCategoryRule = useCallback((match: string, category: CategoryKey) => {
    const m = match.trim();
    if (!m) return;
    setCategoryRules(prev => [
      ...prev.filter(r => r.match.trim().toLowerCase() !== m.toLowerCase()),
      { id: makeId('rule'), match: m, category },
    ]);
  }, []);

  const removeCategoryRule = useCallback((id: string) => {
    setCategoryRules(prev => prev.filter(r => r.id !== id));
  }, []);

  // Add a display-name rule (merchant/text → label). Same-match rules are
  // replaced so the label updates; blank match/label is a no-op.
  const addLabelRule = useCallback((match: string, label: string) => {
    const m = match.trim();
    const l = label.trim();
    if (!m || !l) return;
    setLabelRules(prev => [
      ...prev.filter(r => r.match.trim().toLowerCase() !== m.toLowerCase()),
      { id: makeId('label'), match: m, label: l },
    ]);
  }, []);

  const removeLabelRule = useCallback((id: string) => {
    setLabelRules(prev => prev.filter(r => r.id !== id));
  }, []);

  // Mark a destination as an own-account transfer (merchant/text → not spending).
  // Same-match rules are de-duped; a blank match is a no-op.
  const addTransferRule = useCallback((match: string) => {
    const m = match.trim();
    if (!m) return;
    setTransferRules(prev => [
      ...prev.filter(r => r.match.trim().toLowerCase() !== m.toLowerCase()),
      { id: makeId('transfer'), match: m },
    ]);
  }, []);

  const removeTransferRule = useCallback((id: string) => {
    setTransferRules(prev => prev.filter(r => r.id !== id));
  }, []);

  // Mark a merchant as "always outlay". Same-match rules are de-duped; a blank
  // match is a no-op. New bank rows get the mark at sync; here it also marks the
  // merchant's unmarked payments after the last payday (earlier ones came back
  // with that salary). Returns the ids it marked, for the toast and its undo.
  const addOutlayRule = useCallback((match: string): string[] => {
    const m = match.trim();
    if (!m) return [];
    const rule = { id: makeId('outlay'), match: m };
    setOutlayRules(prev => [...prev.filter(r => r.match.trim().toLowerCase() !== m.toLowerCase()), rule]);
    const since = outlayBackApplySince(payday, new Date());
    const ids = outlayRuleTargets(dailyTransactions, rule, transferRules, since);
    setDailyTransactions(prev => applyOutlayRule(prev, rule, transferRules, since));
    return ids;
  }, [transferRules, payday, dailyTransactions]);

  const unmarkOutlays = useCallback((ids: string[]) => {
    setDailyTransactions(prev => clearOutlaySegment(prev, ids));
  }, []);

  const removeOutlayRule = useCallback((id: string) => {
    setOutlayRules(prev => prev.filter(r => r.id !== id));
  }, []);

  // Remove all transactions belonging to one account (its key) and drop its
  // label — for clearing out an old/historical account no longer in use. The
  // tracked setter records deleted eb- ids so a sync can't resurrect them.
  const removeAccountData = useCallback((accountKey: string) => {
    setDailyTransactionsTracked(dailyTransactions.filter((t) => t.account !== accountKey));
    setAccountLabels((prev) => {
      const next = { ...prev };
      delete next[accountKey];
      return next;
    });
  }, [dailyTransactions, setDailyTransactionsTracked]);

  // Apply the transactions a bank sync just persisted, and adopt the server's new
  // data revision so this (initiating) tab doesn't see its own sync as an
  // external change and trigger a "data changed elsewhere" reload. Only when the
  // sync was written on top of the rev this tab holds (prevRev): else another
  // writer saved in between, and adopting the new rev without that write would
  // let the next autosave revert it. Then the whole blob is reloaded instead.
  // The rows are merged into the list as it is after any wait, read from a ref.
  // A row this tab has not changed since the server's copy it last saw takes the
  // synced version; a row changed here (even an edit not saved yet) keeps the
  // change; a row the server had but this tab no longer has stays deleted.
  const bankSyncLatest = useRef({ dailyTransactions, deletedBankIds, setDailyTransactionsTracked });
  useEffect(() => { bankSyncLatest.current = { dailyTransactions, deletedBankIds, setDailyTransactionsTracked }; });
  const applyBankSync = useCallback(async (txs: DailyTransaction[], rev?: number, prevRev?: number) => {
    // Demo data is on screen: leave it. Demo exit picks up the synced rows.
    if (demoModeRef.current) return;
    let applied = false;
    const apply = (async () => {
      // A save in flight may be the write the sync went on top of: get its rev first.
      while (inFlight.current) await inFlight.current.done;
      if (typeof rev !== 'number' || !Number.isFinite(rev) || prevRev !== revRef.current) return;
      // No save of ours landed after this rev, so none is unanswered any more.
      unanswered.current = [];
      revRef.current = rev;
      const { dailyTransactions: current, deletedBankIds: deletedIds, setDailyTransactionsTracked: setTracked } = bankSyncLatest.current;
      const known = new Map<string, string>();
      let last: Partial<ExportPayload> | null = null;
      try {
        last = lastSyncedRef.current ? JSON.parse(lastSyncedRef.current) as Partial<ExportPayload> : null;
        for (const t of last?.dailyTransactions ?? []) known.set(t.id, stableStringify(t));
      } catch { /* no server copy to compare with: keep every local row */ }
      // The server copy at the sync's rev: the sync wrote only the rows. A later
      // 409 merges against it (mergeBlob), so it must hold the synced rows.
      if (last) lastSyncedRef.current = stableStringify({ ...last, dailyTransactions: txs });
      const deleted = new Set(deletedIds);
      const synced = new Map(txs.map((t) => [t.id, t]));
      const have = new Set(current.map((t) => t.id));
      const kept = current
        // A pending row the sync dropped is gone here too, or the next save puts it back.
        .filter((t) => !(t.pending && !synced.has(t.id) && known.get(t.id) === stableStringify(t)))
        // A row edited here since the last save stays as it is, but takes the account
        // fields it has none of: they are filled in once, and a save would drop them.
        .map((t) => (known.get(t.id) === stableStringify(t) ? synced.get(t.id) ?? t : withAccountOf(t, synced.get(t.id))));
      const added = txs.filter((t) => !have.has(t.id) && !known.has(t.id) && !deleted.has(t.id));
      setTracked(evictSupersededPending(dropMixedFormatTwins(dedupeBankTransactions([...kept, ...added]))), true);
      applied = true;
    })();
    syncWait.current = apply;
    try { await apply; } finally { if (syncWait.current === apply) syncWait.current = null; }
    if (applied) {
      // Edits held during the wait go out on the new rev, after the merged rows render.
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => { pumpSaveRef.current(); }, 500);
      return;
    }
    // Another write came first. A pending edit goes out now. It lands only when
    // that write was this tab's own unanswered save (X-After-Save). After a write
    // from another client it gets a 409, and the tab merges the edit with the
    // server copy and saves that, as for any save on an old rev. Then pull
    // whatever is newer.
    await settleSaves();
    await pullIfNewer(true);
  }, [pullIfNewer, settleSaves]);

  // --- Demo mode: swap real data for a fictional dataset, then restore it ---
  // The real data is held in `demoSnapshot` (memory) and the auto-save effect is
  // suspended while demoMode is true, so the backend keeps the real data intact.
  // Refs so demo enter/exit stay referentially stable — they'd otherwise depend
  // on buildPayload/currentMonth (which change with state), which would churn the
  // Settings slice on every edit. Reading the latest via refs lets demoMode live
  // in Settings so Layout (settings-only) doesn't re-render on data changes.
  const buildPayloadRef = useRef(buildPayload);
  const currentMonthRef = useRef(currentMonth);
  useEffect(() => {
    buildPayloadRef.current = buildPayload;
    currentMonthRef.current = currentMonth;
  });

  // Import / demo-restore: overlay the present fields, leaving absent ones as the
  // current value (resetMissing=false). Shares the single apply path with load;
  // the current state is passed so the mortgage slices reconcile over it.
  const importAll = useCallback((data: Partial<ExportPayload>) => {
    saveSourceRef.current = 'import';
    applyPayload(data, false, buildPayloadRef.current());
  }, [applyPayload]);

  const enableDemoMode = useCallback(() => {
    if (demoMode) return;
    demoSnapshot.current = { ...buildPayloadRef.current(), currentMonth: format(currentMonthRef.current, 'yyyy-MM') };
    demoModeRef.current = true;
    setDemoMode(true);
    // applyPayload, not importAll: swapping demo data in and out is not a user
    // import, so it must not tag the next real save as one.
    applyPayload(getDemoData(), false);
  }, [demoMode, applyPayload]);

  const disableDemoMode = useCallback(() => {
    if (!demoMode) return;
    const snapshot = demoSnapshot.current;
    demoModeRef.current = false;
    setDemoMode(false);
    if (snapshot) applyPayload(snapshot, false, buildPayloadRef.current());
    demoSnapshot.current = null;
    // The rev check was off while demo data was on screen: pick up what other
    // writers saved meanwhile. With unsaved edits in the snapshot it skips, and
    // their save, still on the old rev, gets a 409 instead of overwriting.
    void pullIfNewer(true);
  }, [demoMode, applyPayload, pullIfNewer]);

  const toggleDemoMode = useCallback(() => {
    // On a public demo there is nothing to toggle back to: no snapshot was taken
    // and the server holds no real data. Ignore rather than drop the visitor
    // into an empty app.
    if (demoLocked) return;
    if (demoMode) disableDemoMode();
    else enableDemoMode();
  }, [demoLocked, demoMode, disableDemoMode, enableDemoMode]);

  // Re-apply the pristine demo dataset. `resetMissing: false` (the same overlay
  // the demo boots with) is a complete data reset in practice: getDemoData sets
  // every field that can hold data, so each is overwritten wholesale. What it
  // deliberately omits — language, currency, region, nav visibility — is exactly
  // what the visitor should keep across a reset.
  const resetDemo = useCallback(() => {
    applyPayload(getDemoData(), false);
  }, [applyPayload]);

  const resetAll = useCallback(() => {
    saveSourceRef.current = 'import';
    setIncome(0);
    setMonthlyIncomes({});
    setPayslips({});
    setNetWorthHistory({});
    setNetWorthHistoryDeductions({});
    setBalanceSnapshots({});
    setFixedExpenses([]);
    setDebts([]);
    setDailyTransactions([]);
    setDeletedBankIds([]);
    setDeletedBankTombstones([]);
    setAccountLabels({});
    setCategoryRules([]);
    setLabelRules([]);
    setTransferRules([]);
    setOutlayRules([]);
    setCategoryBudgets({});
    setRecurringTemplates([]);
    setAssets(DEFAULT_ASSETS);
    setLoan({
      arslonn: 0, eksisterendeGjeld: 0, egenkapital: 0,
      laanebelop: 0, rente: 0, nedbetalingstid: 0, termingebyr: 0,
      etableringsgebyr: 0,
      betingetLaan: 0, kjoepesum: 0, gyldigTil: '',
    });
    setHomeowner({
      originalLoanAmount: 0,
      rente: 0, nedbetalingstid: 0, termingebyr: 0,
    });
    setTransition({
      currentHouseValue: 0,
      agentFeePercent: 0, documentFee: 0, otherSaleCosts: 0,
      bridgeMonths: 0, bridgeLoanRate: 0,
    });
    setPension(DEFAULT_PENSION);
    setJobs([]);
    setSalaries([]);
    setResidences([]);
    setBonuses([]);
    setOvertime([]);
    setHoursSnapshots([]);
    setBilledHours([]);
    setGoals([]);
    setEmployerCostConfig(DEFAULT_EMPLOYER_COST_CONFIG);
    setBillingConfig(DEFAULT_BILLING_CONFIG);
    setCompanyModel(DEFAULT_COMPANY_MODEL);
    setAiContext('');
    setTouched({});
    // A full wipe is effectively a fresh start — re-run the guided setup from the top.
    setOnboardingCompleted(false);
    setAssumptionsNudgeDismissed(false);
    setIncomeReminderDismissedMonth('');
    setOnboardingEntry('welcome');
    setOnboardingNonce(n => n + 1);
    setOnboardingActive(true);
  }, []);

  // --- First-run guided setup controls ---
  // Manual open (header ?, Settings replay) jumps to the full hub by default;
  // pass 'welcome' to start from the gentle intro.
  const startOnboarding = useCallback((entry: 'welcome' | 'hub' = 'hub') => {
    setOnboardingEntry(entry);
    setOnboardingNonce(n => n + 1);
    setOnboardingActive(true);
  }, []);
  // Full reset: mark the guide un-done AND reopen it from the welcome, so it
  // behaves exactly like a first run (and auto-launches again on next load).
  const resetGuide = useCallback(() => {
    setOnboardingCompleted(false);
    setOnboardingEntry('welcome');
    setOnboardingNonce(n => n + 1);
    setOnboardingActive(true);
  }, []);
  const completeOnboarding = useCallback(() => {
    setOnboardingCompleted(true);
    setOnboardingActive(false);
  }, []);

  // --- Restore data-based defaults (assumptions only — never touches balances/data) ---
  // A restored default is a default again, so its path leaves the touched set.
  const untouch = useCallback((paths: string[]) => setTouched(prev => untouchPaths(prev, paths)), []);

  const restoreGrowthRateDefaults = useCallback(() => {
    setGrowthReturnRate(DEFAULT_GROWTH_RATES.growthReturnRate);
    setHouseGrowthRate(DEFAULT_GROWTH_RATES.houseGrowthRate);
    setCashGrowthRate(DEFAULT_GROWTH_RATES.cashGrowthRate);
    setCryptoGrowthRate(DEFAULT_GROWTH_RATES.cryptoGrowthRate);
    untouch(Object.keys(DEFAULT_GROWTH_RATES));
  }, [untouch]);

  const restoreSavingsTargetDefault = useCallback(() => {
    setSavingsTargetPercent(DEFAULT_SAVINGS_TARGET_PCT);
    untouch(['savingsTargetPercent']);
  }, [untouch]);

  const restoreAssetTaxDefaults = useCallback(() => {
    setAssets(prev => ({ ...prev, taxRate: DEFAULT_TAX_RATES.stockTaxRate, cryptoTaxRate: DEFAULT_TAX_RATES.cryptoTaxRate }));
    untouch(['assets.taxRate', 'assets.cryptoTaxRate']);
  }, [untouch]);

  const restoreCustomTaxRateDefault = useCallback(() => {
    setCustomTaxRatePct(DEFAULT_TAX_RATES.customTaxRatePct);
    untouch(['customTaxRatePct']);
  }, [untouch]);

  const restorePensionAssumptionDefaults = useCallback(() => {
    const keys = ['otpEmployerPct', 'otpEmployeePct', 'otpGrowthRate', 'ipsGrowthRate', 'retirementAge'] as const;
    setPension(prev => ({ ...prev, ...Object.fromEntries(keys.map(k => [k, DEFAULT_PENSION[k]])) }));
    untouch(keys.map(k => `pension.${k}`));
  }, [untouch]);

  const restoreEmployerCostDefaults = useCallback(() => {
    setEmployerCostConfig(DEFAULT_EMPLOYER_COST_CONFIG);
    setBillingConfig(DEFAULT_BILLING_CONFIG);
    untouch([
      ...Object.keys(DEFAULT_EMPLOYER_COST_CONFIG).map(k => `employerCostConfig.${k}`),
      ...Object.keys(DEFAULT_BILLING_CONFIG).map(k => `billingConfig.${k}`),
    ]);
  }, [untouch]);

  // The settings a user sets directly: each write stamps its path, unless the
  // caller says the app wrote it (`byUser` false).
  const touchedSetter = useCallback(
    (set: (v: number) => void, path: string) => (v: number, byUser = true) => { set(v); if (byUser) markTouched(path); },
    [markTouched],
  );
  const setSavingsTargetPercentByUser = useMemo(() => touchedSetter(setSavingsTargetPercent, 'savingsTargetPercent'), [touchedSetter]);
  const setGrowthReturnRateByUser = useMemo(() => touchedSetter(setGrowthReturnRate, 'growthReturnRate'), [touchedSetter]);
  const setHouseGrowthRateByUser = useMemo(() => touchedSetter(setHouseGrowthRate, 'houseGrowthRate'), [touchedSetter]);
  const setCashGrowthRateByUser = useMemo(() => touchedSetter(setCashGrowthRate, 'cashGrowthRate'), [touchedSetter]);
  const setCryptoGrowthRateByUser = useMemo(() => touchedSetter(setCryptoGrowthRate, 'cryptoGrowthRate'), [touchedSetter]);
  const setCustomTaxRatePctByUser = useMemo(() => touchedSetter(setCustomTaxRatePct, 'customTaxRatePct'), [touchedSetter]);

  const money = useMemo(() => ({
    displayCurrency, nokToUsd, customCurrencyCode, customCurrencyRate, locale: intlLocale(lang),
  }), [displayCurrency, nokToUsd, customCurrencyCode, customCurrencyRate, lang]);
  const formatCurrency = useCallback((val: number) => formatMoney(val, money, 'currency'), [money]);
  // Like formatCurrency but without decimals — for chart labels/legends where
  // 2-decimal precision is noise. Respects the user's display currency so
  // converted values (USD/custom) stay correct.
  const formatCurrencyShort = useCallback((val: number) => formatMoney(val, money, 'none'), [money]);

  const dismissDataReloaded = useCallback(() => setDataReloaded(false), []);
  const dismissDataMerged = useCallback(() => setDataMerged(null), []);

  const settingsValue = useMemo<FinanceSettingsContextType>(() => ({
    lang, setLang, t, displayCurrency, setDisplayCurrency, nokToUsd, setNokToUsd,
    customCurrencyCode, setCustomCurrencyCode, customCurrencyRate, setCustomCurrencyRate,
    currentMonth, setCurrentMonth,
    projectionIncludeGrowth, setProjectionIncludeGrowth,
    savingsTargetPercent, setSavingsTargetPercent: setSavingsTargetPercentByUser,
    growthReturnRate, setGrowthReturnRate: setGrowthReturnRateByUser, forecastAssumptions, setForecastAssumptions,
    houseGrowthRate, setHouseGrowthRate: setHouseGrowthRateByUser,
    cashGrowthRate, setCashGrowthRate: setCashGrowthRateByUser, cryptoGrowthRate, setCryptoGrowthRate: setCryptoGrowthRateByUser,
    region, setRegion, customTaxRatePct, setCustomTaxRatePct: setCustomTaxRatePctByUser, taxCard, setTaxCard,
    skatteetaten, applySkatteetatenImport,
    aiContext, setAiContext,
    profile, updateProfile,
    capacityOverrides, setCapacityOverride,
    employerSalaryOverride, setEmployerSalaryOverride,
    dismissedLinkSuggestions, dismissLinkSuggestion,
    dismissedRecurringSuggestions, dismissRecurringSuggestion,
    transferHintDismissed, dismissTransferHint,
    hiddenNavItems, toggleNavItem,
    assumptionsNudgeDismissed, dismissAssumptionsNudge,
    incomeReminderDismissedMonth, dismissIncomeReminder,
    conservativeNudgeDismissedMonth, dismissConservativeNudge,
    restoreDismissedTips,
    payday, setPayday,
    reminders, setReminderSetting, snoozeReminder, skipReminder,
    formatCurrency, formatCurrencyShort,
    restoreGrowthRateDefaults, restoreCustomTaxRateDefault, restoreSavingsTargetDefault,
    demoMode, toggleDemoMode, demoLocked, resetDemo,
    onboardingCompleted, onboardingActive, onboardingEntry, onboardingNonce,
    startOnboarding, resetGuide, completeOnboarding,
    dataLoadFailed, authRequired, authEnabled, authSource, login, logout, setAuthConfig,
    saveFailed, justSaved, retrySave, dataReloaded, dismissDataReloaded, dataMerged, dismissDataMerged, dataReady,
  }), [
    lang, t, displayCurrency, nokToUsd, customCurrencyCode, customCurrencyRate,
    currentMonth, projectionIncludeGrowth, savingsTargetPercent, growthReturnRate, forecastAssumptions, houseGrowthRate,
    cashGrowthRate, cryptoGrowthRate, region, customTaxRatePct, taxCard, skatteetaten, applySkatteetatenImport, aiContext, profile, updateProfile,
    setSavingsTargetPercentByUser, setGrowthReturnRateByUser, setHouseGrowthRateByUser,
    setCashGrowthRateByUser, setCryptoGrowthRateByUser, setCustomTaxRatePctByUser, restoreSavingsTargetDefault,
    capacityOverrides, setCapacityOverride, employerSalaryOverride, setEmployerSalaryOverride,
    dismissedLinkSuggestions, dismissLinkSuggestion, dismissedRecurringSuggestions, dismissRecurringSuggestion,
    transferHintDismissed, dismissTransferHint, hiddenNavItems, toggleNavItem,
    assumptionsNudgeDismissed, dismissAssumptionsNudge,
    incomeReminderDismissedMonth, dismissIncomeReminder,
    conservativeNudgeDismissedMonth, dismissConservativeNudge,
    restoreDismissedTips,
    payday, setPayday,
    reminders, setReminderSetting, snoozeReminder, skipReminder,
    formatCurrency, formatCurrencyShort, restoreGrowthRateDefaults, restoreCustomTaxRateDefault,
    demoMode, toggleDemoMode, demoLocked, resetDemo,
    onboardingCompleted, onboardingActive, onboardingEntry, onboardingNonce,
    startOnboarding, resetGuide, completeOnboarding,
    dataLoadFailed, authRequired, authEnabled, authSource, login, logout, setAuthConfig,
    saveFailed, justSaved, retrySave, dataReloaded, dismissDataReloaded, dataMerged, dismissDataMerged, dataReady,
  ]);

  const dataValue = useMemo<FinanceDataContextType>(() => ({
    income, setIncome,
    monthlyIncomes: budgetMonthlyIncomes, storedMonthlyIncomes: monthlyIncomes, setMonthlyIncomeForMonth, clearMonthlyIncomeForMonth,
    savingsMonthOverrides, setSavingsMonthOverride,
    payslips, setPayslip, removePayslip,
    netWorthHistory: correctedTotals, historyStores, historyGaps, fillHistory, balanceSnapshots, liveBalanceSnapshot,
    automationRules, automationState,
    setManualSnapshot, deleteManualSnapshot, clearHistory,
    fixedExpenses, setFixedExpenses: setFixedExpensesTracked,
    savings, setSavings,
    debts, setDebts,
    dailyTransactions, setDailyTransactions: setDailyTransactionsTracked,
    accountLabels, setAccountLabel, applyBankSync,
    categoryRules, addCategoryRule, removeCategoryRule, labelRules, addLabelRule, removeLabelRule,
    transferRules, addTransferRule, removeTransferRule, outlayRules, addOutlayRule, unmarkOutlays, removeOutlayRule, removeAccountData,
    accountGroups, dataAccounts, accountFilter, setAccountFilter, internalTransferIds, nonTransferTransactions, visibleBudgetTransactions,
    categoryBudgets, setCategoryBudget,
    recurringTemplates, setRecurringTemplates,
    assets, updateAsset, setBsuTotalDeposited, setPortfolioAccount, setBsuUsed, addSavingsAccount, updateSavingsAccount, removeSavingsAccount, setCoOwners, setBufferEarmarks,
    loan, updateLoan, pension, updatePension,
    housingMode, setHousingMode: changeHousingMode, homeowner: homeownerNow, updateHomeowner, transition, updateTransition,
    residences, addResidence, updateResidence, removeResidence, completeMove,
    secondHomeScenarios, addSecondHomeScenario, updateSecondHomeScenario, removeSecondHomeScenario,
    boligAssumptions, updateBoligAssumptions,
    jobs, addJob, updateJob, removeJob,
    salaries, addSalary, updateSalary, removeSalary,
    bonuses, addBonus, updateBonus, removeBonus,
    overtime, addOvertime, updateOvertime, removeOvertime, addPayslipPay,
    hoursSnapshots, addHoursSnapshot, updateHoursSnapshot, removeHoursSnapshot,
    billedHours, addBilledHours, updateBilledHours, removeBilledHours,
    goals, addGoal, updateGoal, removeGoal,
    savingsAllocations, addSavingsAllocation, updateSavingsAllocation, removeSavingsAllocation,
    automationEnabled, setAutomationEnabled, pendingCatchups, confirmCatchup, declineCatchup,
    resolveGainReview,
    employerCostConfig, updateEmployerCostConfig, billingConfig, updateBillingConfig,
    companyModel, setCompanyModel,
    holdings, applyHoldingsImport, companies, setCompanies,
    inflation, inflationStale, refreshInflation, wageStats, wageStatsStale,
    kvmpris, kvmprisStale, loadKvmpris, refreshKvmpris,
    policyRate, policyRateAsOf, policyRateStale, refreshPolicyRate,
    importAll, buildPayload, resetAll,
    restoreAssetTaxDefaults, restorePensionAssumptionDefaults, restoreEmployerCostDefaults,
    touched, markTouched,
  }), [
    income, budgetMonthlyIncomes, monthlyIncomes, setMonthlyIncomeForMonth, clearMonthlyIncomeForMonth,
    savingsMonthOverrides, setSavingsMonthOverride,
    payslips, setPayslip, removePayslip, correctedTotals, historyStores, historyGaps, fillHistory, savings,
    balanceSnapshots, liveBalanceSnapshot, automationRules, automationState,
    setManualSnapshot, deleteManualSnapshot, clearHistory,
    fixedExpenses, debts, dailyTransactions,
    setDailyTransactionsTracked, setFixedExpensesTracked, accountLabels, setAccountLabel, applyBankSync,
    categoryRules, addCategoryRule, removeCategoryRule, labelRules, addLabelRule, removeLabelRule,
    transferRules, addTransferRule, removeTransferRule, outlayRules, addOutlayRule, unmarkOutlays, removeOutlayRule, removeAccountData,
    accountGroups, dataAccounts, accountFilter, setAccountFilter, internalTransferIds, nonTransferTransactions, visibleBudgetTransactions,
    categoryBudgets, setCategoryBudget, recurringTemplates,
    assets, updateAsset, setBsuTotalDeposited, setPortfolioAccount, setBsuUsed, addSavingsAccount, updateSavingsAccount, removeSavingsAccount, setCoOwners, setBufferEarmarks,
    loan, updateLoan, pension, updatePension, housingMode,
    changeHousingMode, homeownerNow, updateHomeowner, transition, updateTransition,
    residences, addResidence, updateResidence, removeResidence, completeMove,
    secondHomeScenarios, addSecondHomeScenario, updateSecondHomeScenario, removeSecondHomeScenario,
    boligAssumptions, updateBoligAssumptions,
    jobs, addJob, updateJob, removeJob, salaries, addSalary, updateSalary, removeSalary,
    bonuses, addBonus, updateBonus, removeBonus, overtime, addOvertime, updateOvertime,
    removeOvertime, addPayslipPay, hoursSnapshots, addHoursSnapshot, updateHoursSnapshot, removeHoursSnapshot,
    billedHours, addBilledHours, updateBilledHours, removeBilledHours,
    goals, addGoal, updateGoal, removeGoal,
    savingsAllocations, addSavingsAllocation, updateSavingsAllocation, removeSavingsAllocation,
    automationEnabled, setAutomationEnabled, pendingCatchups, confirmCatchup, declineCatchup,
    resolveGainReview,
    employerCostConfig, updateEmployerCostConfig,
    billingConfig, updateBillingConfig, companyModel, holdings, applyHoldingsImport, companies, inflation, inflationStale, refreshInflation, wageStats, wageStatsStale,
    kvmpris, kvmprisStale, loadKvmpris, refreshKvmpris,
    policyRate, policyRateAsOf, policyRateStale, refreshPolicyRate,
    importAll, buildPayload, resetAll, restoreAssetTaxDefaults,
    restorePensionAssumptionDefaults, restoreEmployerCostDefaults,
    touched, markTouched,
  ]);

  const derivedValue = useMemo<FinanceDerivedContextType>(() => ({
    today, derivedMonthlyIncome, grossAnnualIncome, isMonthlyIncomeOverridden,
    prevMonthSpending, currentMonthSpending, effectiveIncome, averageIncome, incomeSeries,
    derivedNetMonthlyFor, plannedDividends: companyDividends,
    recommendedSpending, recommendedInvestment, plannedMonthlySaving, planMonthlySaving, currentPlanMonthlySaving, projectionMonthlySaving, projectionSavingsSplit, planSavingsContributions, planPaydown, monthSavingsTargetPercent,
    suggestedInvestment, conservativeMode, conservativeReason,
    totalDebt, capacityDebt, netWorth, studentDebt, currentMortgage: currentMortgageNow, mortgageInterestFor, fullYearMortgageInterest, interestSplit, spouseWealth, bsuTaxCredit, holidayPayFor, holidaySurplusFor, seasonalIncomeShape,
    totalFixedExpenses, savingsContributions, paydownPrincipal, viewSavings, viewFixedExpenses, fixedExpensesFromSnapshot,
    monthlyBudget, dailyData, reconciliation,
    totalEquity, taxOnGain, netInvestment, houseEquity, cryptoTaxOnGain, netCrypto,
  }), [
    today, derivedMonthlyIncome, grossAnnualIncome, isMonthlyIncomeOverridden,
    prevMonthSpending, currentMonthSpending, effectiveIncome, averageIncome, incomeSeries,
    derivedNetMonthlyFor, companyDividends,
    recommendedSpending, recommendedInvestment, plannedMonthlySaving, planMonthlySaving, currentPlanMonthlySaving, projectionMonthlySaving, projectionSavingsSplit, planSavingsContributions, planPaydown, monthSavingsTargetPercent,
    suggestedInvestment, conservativeMode, conservativeReason,
    totalDebt, capacityDebt, netWorth, studentDebt, currentMortgageNow, mortgageInterestFor, fullYearMortgageInterest, interestSplit, spouseWealth, bsuTaxCredit, holidayPayFor, holidaySurplusFor, seasonalIncomeShape,
    totalFixedExpenses, savingsContributions, paydownPrincipal, viewSavings, viewFixedExpenses, fixedExpensesFromSnapshot,
    monthlyBudget, dailyData, reconciliation,
    totalEquity, taxOnGain, netInvestment, houseEquity, cryptoTaxOnGain, netCrypto,
  ]);

  return (
    <FinanceSettingsContext.Provider value={settingsValue}>
      <FinanceDataContext.Provider value={dataValue}>
        <FinanceDerivedContext.Provider value={derivedValue}>
          {children}
        </FinanceDerivedContext.Provider>
      </FinanceDataContext.Provider>
    </FinanceSettingsContext.Provider>
  );
}

function useSlice<T>(ctx: React.Context<T | undefined>, hook: string): T {
  const value = useContext(ctx);
  if (value === undefined) throw new Error(`${hook} must be used within a FinanceProvider`);
  return value;
}

// Granular subscriptions — a component that reads only one slice re-renders only
// when that slice changes. Prefer these in hot components; useFinance() below
// stays as the backward-compatible union for everything else.
// eslint-disable-next-line react-refresh/only-export-components
export const useFinanceSettings = () => useSlice(FinanceSettingsContext, 'useFinanceSettings');
// eslint-disable-next-line react-refresh/only-export-components
export const useFinanceData = () => useSlice(FinanceDataContext, 'useFinanceData');
// eslint-disable-next-line react-refresh/only-export-components
export const useFinanceDerived = () => useSlice(FinanceDerivedContext, 'useFinanceDerived');

// Backward-compatible combined view. The merged object is memoized on the three
// slice identities, so it only changes when a slice actually changes.
// eslint-disable-next-line react-refresh/only-export-components
export function useFinance(): FinanceContextType {
  const settings = useFinanceSettings();
  const data = useFinanceData();
  const derived = useFinanceDerived();
  return useMemo(() => ({ ...settings, ...data, ...derived }), [settings, data, derived]);
}
