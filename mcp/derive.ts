// Blob -> insight glue. Reproduces how the app's pages/context derive the inputs
// the pure src/lib functions expect, so MCP numbers match what the UI shows.
// Each derivation notes the app call-site it mirrors.
//
// Only pure src/lib modules are imported here (never FinanceContext.tsx, which
// pulls in React); calcActiveGrossAnnual is reimplemented below for that reason.

import type {
  ExportPayload,
  FixedExpense,
  DailyTransaction,
  Pension,
  TransitionData,
} from '../src/context/FinanceContext';
import { historyOf } from './historyFill';
import { computeEquityBreakdown, sumSavings } from '../src/lib/equity';
import { sanitizeCompanies } from '../src/lib/companies';
import { dividendNetByMonth, forecastDividends } from '../src/lib/companyDividends';
import { activeCoOwners, myHouseDebt, myHouseValue, ownershipShares } from '../src/lib/ownership';
import { monthlyPaydownPrincipal } from '../src/lib/automation';
import { buildAutomationState } from '../src/lib/automationPlan';
import { ageFromBirthDate } from '../src/lib/date';
import { interestDeductionShare, interestSplitOf, spouseNotMarked, spouseWealthOf, taxedAsSpouses } from '../src/lib/spouse';
import { wealthTaxFor, secondHomeHousehold } from '../src/lib/wealthTax';
import { bufferBandFor, incomeStabilityOf, riskProfileOf } from '../src/lib/profile';
import { goalGlidePath, incomeChangeBuffer, retirementYearOf } from '../src/lib/riskAdvice';
import {
  calcDebtToIncome,
  calcEmergencyFundStatus,
  bufferRecommendation,
  calcRecommendations,
  calcHomeownerMortgageStatus,
  calcAmortizationSchedule,
  calcBorrowingCapacity,
  calcLoanPayment,
  calcTransitionNewLoan,
  typicalIncome,
} from '../src/lib/calculations';
import { planPayoff, extraPaymentSavings, unknownRateDebtIds, sumDebtByType, lendingDebtTotal, withLinkedPayments, finiteDebt, paymentUnknown, clearPaymentUnknown, paymentDeferred, debtRateStatus, interestFreeEndingSoon, type PayoffStrategy } from '../src/lib/debt';
import { cardStatus, isLinkedCard } from '../src/lib/cardBills';
import { bufferSplit, earmarkActive } from '../src/lib/bufferEarmarks';
import { essentialMonthlyExpenses, fixedExpenseTotalsByType } from '../src/lib/fixedExpenseTotals';
import { monthlyCashflow } from '../src/lib/monthlyCashflow';
import { savingsRateStatus } from '../src/lib/savingsRate';
import { cashflowSavingsForMonth } from '../src/lib/savingsMatch';
import { spendByCategory, categoryMoM, budgetProgress, comparableThroughDay } from '../src/lib/categoryStats';
import { topSpendInsight } from '../src/lib/insights';
import { budgetSuggestions } from '../src/lib/budgetSuggestions';
import { balanceAges, growthSuggestion, trackedBalances, type BalanceAge } from '../src/lib/balanceStaleness';
import { reminderInputs } from '../src/lib/reminderPush';
import { DEFAULT_SETTINGS, reminderStatuses, type Wall } from '../src/lib/reminders';
import { prepayVsInvestFor, type PrepayVsInvestSettings } from '../src/lib/prepayVsInvest';
import { computeHistoryInsights } from '../src/lib/historyInsights';
import { goalPace } from '../src/lib/goalPace';
import { goalCurrentValue, goalSourceSeries } from '../src/lib/goalProgress';
import { activeJobBreakdown, jobExtraPay, jobGrossFor } from '../src/lib/salary';
import { isSpend } from '../src/lib/spend';
import { excludedTransferIds } from '../src/lib/transferRules';
import { withoutOneOffs } from '../src/lib/segments';
import { openOutlays, outlayAdjustedIncomes, outlayRefunded, outlayRemainder, outlayTotal, withoutOutlays, withPayslipIncomes } from '../src/lib/outlays';
import { yearReview, availableReportYears, reviewMonthIncome } from '../src/lib/yearReview';
import { osloMonthKey, lastNMonthKeys, addMonthsKey, monthsBetween, yearOf } from '../src/lib/date';
import { effectiveRemainingMonths, paymentTermMonths, splitTermMonths, termMonthsFromYears } from '../src/lib/loanTerm';
import { currentMortgage, fullYearMortgageInterest as fullYearInterestOf, mortgageInterestByYear, paydownMonthsSaved } from '../src/lib/existingMortgage';
import { loanYear } from '../src/lib/loanYear';
import { priorLoanInterestOf } from '../src/lib/rateHistory';
import { withNotifiedRate } from '../src/lib/notifiedRate';
import {
  calcMarginalTaxRate,
  ipsMaxDeduction,
  rentefradragRatePct,
  taxYearNow,
} from '../src/lib/norwegianTax';
import { restskattEstimate } from '../src/lib/restskatt';
import { taxCardYearMonths } from '../src/lib/taxCardYear';
import { grossFromNetAnnual } from '../src/lib/grossFromNet';
import { sanitizeTaxCard } from '../src/lib/forskuddstrekk';
import { ameldingThrough, skatteetatenSalaryFields, taxSettlementFor } from './skatteetaten';
import { osloDay, osloWall } from './holdings';
import { holidayPayYear, type HolidayPayYear } from '../src/lib/feriepenger';
import { budgetTax, cardYearMeanNet, estimatedMonthIncome, netMonthlyIncome, projectionNetMonthlyIncome, recurringNetMonthlyIncome, seasonalShape, type NetIncomeInput } from '../src/lib/netIncome';
import { DEFAULT_PENSION, DEFAULT_GROWTH_RATES, DEFAULT_SAVINGS_TARGET_PCT } from '../src/lib/appDefaults';
import { DEFAULT_CAPACITY_OVERRIDES } from '../src/lib/capacityOverrides';
import { otpAnnualContribution as otpContribution, otpCountedPay, otpFixedPay, otpOnCallLeftOut, otpPotBalance, otpSchemeFor, otpProjectedPensionableIncome, otpYearBase, privatePensionBalance, projectPensionWealth } from '../src/lib/pension';
import { DEFAULT_INFLATION_PCT } from '../src/lib/inflation';
import { pensionSeriesFrom } from '../src/lib/snapshotSeries';
import { portfolioAccount } from '../src/lib/holdings/askRoom';
import { allocationByKind, changeSinceLastImport, holdingsFor, returnPct, sanitizeHoldings, sumHoldings, yearlyFundFee, type Holding, type HoldingsState } from '../src/lib/holdings/model';
import { retirementIncomeInTodaysKroner, retirementIncomeTax } from '../src/lib/retirementIncome';
import { foreignPayouts, foreignTaxedWealth, readForeignPensions } from '../src/lib/foreignPension';
import { estimateBeholdning, projectBeholdning, annualFolketrygdPension } from '../src/lib/folketrygd';
import { estimateAfpGrunnlag, annualAfp } from '../src/lib/afp';
import { projectForecast, forecastMortgage, DEFAULT_FORECAST_ASSUMPTIONS } from '../src/lib/forecastProjection';
import { netWorthFromSnapshot } from '../src/lib/netWorth';
import { fixedExpensesForMonth } from '../src/lib/snapshots';
import { paydownVsPlan } from '../src/lib/paydown';
import { currentResidence, residenceMetrics, loanTimeline } from '../src/lib/property';
import { summarizeScenario, calcPortfolio, calcScenarioTax, portfolioExistingDebt } from '../src/lib/secondHome';
import {
  calcEmployerCost,
  calcBillableHours,
  calcBillingRate,
  calcBilledRate,
  calcFairGross,
  DEFAULT_EMPLOYER_COST_CONFIG,
  FERIEPENGER_DEFAULT_PCT,
  DEFAULT_BILLING_CONFIG,
} from '../src/lib/employerCost';
import { bsuStatus, calcBsuTaxCredit } from '../src/lib/bsu';
import {
  savingsBase,
  resolveSavingsAmounts,
  resolveSavingsForMonth,
  savingsContributionTotal,
  savingsForMonth,
  savingsSplit,
  targetRateOfIncome,
  planSavingsRateSeries,
} from '../src/lib/savingsRate';
import { planPaydownTotal, mortgagePlanPaydown } from '../src/lib/savingsAllocation';
import {
  calcCompany,
  breakEvenUtilization,
  sanitizeCompanyModel,
  youEconomics,
  NEUTRAL_LEVERS,
  whatIfOf,
  type CompanyWhatIf,
  type CompanyContext,
  type CompanyLevers,
  type CompanyModel,
} from '../src/lib/companyCost';
import { cashDueDates, cashFieldsOf, companyCash, openingOfOtherYear, VAT_COST_SHARE_PCT } from '../src/lib/companyCash';
import { CASH_KEYS } from '../src/lib/companyCashFields';
import { DEFAULT_CLIENT_LOSS } from '../src/lib/companyClientLoss';
import { hireInUse, hireProblem } from '../src/lib/companyHire';
import { companyHireResult } from '../src/lib/companyHireResult';
import { activeScenario, companyScenarios, type CompanyScenarioKey } from '../src/lib/companyScenarios';
import { companyRanges, rangesUnavailable } from '../src/lib/companyRanges';
import { companyFlow, guessGuide, payComparison, revenueEquation } from '../src/lib/companyFlow';
import { accountsStatus } from '../src/lib/companyCalibrate';
import { marketWage } from '../src/lib/marketWage';
import {
  upsertCompanyGroup,
  deleteCompanyGroup,
  upsertCompanyCostLine,
  deleteCompanyCostLine,
  setCompanyHire,
  updateCompanySettings,
  type CompanyGroupFields,
  type CompanyCostLineFields,
  type CompanyHireFields,
  type CompanySettingsFields,
  historyMonthSummary,
  DEFAULT_NOK_TO_USD,
} from './mutations';

// ---- shared helpers -------------------------------------------------------

const monthIndex = (key: string): number => {
  const [y, m] = key.split('-').map(Number);
  return y * 12 + (m - 1);
};

/** Anchor `Date` for lastNMonthKeys, built from a 'YYYY-MM' key (no clock use in tests). */
function monthAnchor(monthKey: string): Date {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m - 1, 15);
}

// ---- core scalars ---------------------------------------------------------

/** Gross annual from the salary system alone (0 when none). Mirrors calcActiveGrossAnnual. */
export function activeGrossAnnual(blob: ExportPayload, monthKey: string): number {
  return activeJobBreakdown(blob.salaries ?? [], blob.jobs ?? [], monthKey).reduce((s, c) => s + c.gross, 0);
}

/**
 * Gross annual income. Mirrors FinanceContext `grossAnnualIncome`: active jobs'
 * salary + on-call, else the gross that nets the monthly-net `income` * 12.
 */
export function grossAnnualIncome(blob: ExportPayload, monthKey: string): number {
  const fromSalaries = activeGrossAnnual(blob, monthKey);
  if (fromSalaries > 0) return fromSalaries;
  return grossFromNetAnnual(
    (blob.income ?? 0) * 12,
    blob.region ?? 'no',
    customTaxRate(blob),
    blob.pension?.ipsAnnualContribution ?? 0,
    fullYearMortgageInterest(blob),
    bsuCredit(blob),
    yearOf(monthKey),
  );
}

/**
 * The current home's mortgage at `monthKey`. Mirrors FinanceContext
 * `currentMortgageNow`, with the app's defaults (5.5 %, 25 years) for a rate or
 * term an old blob lacks, as the app's load merges them in.
 */
export function mortgageOwed(blob: ExportPayload, monthKey = osloMonthKey()) {
  return currentMortgage(blob.housingMode, blob.assets, homeownerOf(blob), blob.transition, monthKey, blob.balanceSnapshots);
}
const homeownerOf = ({ homeowner: h }: ExportPayload) => ({ ...h, rente: h?.rente ?? 5.5, nedbetalingstid: h?.nedbetalingstid ?? 25 });

/** The mortgage interest deducted in a calendar year. Mirrors FinanceContext `mortgageInterestFor`. */
const mortgageInterestFor = (blob: ExportPayload) => mortgageInterestByYear({
  housingMode: blob.housingMode, assets: blob.assets, homeowner: homeownerOf(blob), transition: blob.transition,
  snapshots: blob.balanceSnapshots, profile: blob.profile, region: blob.region,
}, osloMonthKey());

/** The same for a normal year, for a projection. Mirrors FinanceContext `fullYearMortgageInterest`. */
const fullYearMortgageInterest = (blob: ExportPayload) => fullYearInterestOf(mortgageOwed(blob), interestSplit(blob));

/** The spouses' interest split (null = none). Mirrors FinanceContext `interestSplit`. */
const interestSplit = (blob: ExportPayload, monthKey = osloMonthKey()) =>
  interestSplitOf(blob.profile, blob.region ?? 'no', blob.assets, monthKey);

/** For the result of a write: a chosen interest part that is not used. */
export function interestShareWarning(blob: ExportPayload, monthKey = osloMonthKey()): string | undefined {
  if (!taxedAsSpouses(blob.profile, blob.region ?? 'no') || blob.profile?.interestSharePct === undefined) return undefined;
  return spouseNotMarked(blob.assets, monthKey)
    ? 'interestSharePct is saved but not used: others share the loan and no co-owner is marked as the spouse. Until one is (edit_mortgage action set_co_owners, spouse true; a spouse who is not a co-owner is added with 0 %), the user deducts the interest on their own loan share.'
    : undefined;
}

/** The spouse in the wealth tax (undefined = single). Mirrors FinanceContext `spouseWealth`. */
export const spouseWealth = (blob: ExportPayload) => spouseWealthOf(blob.profile, blob.region ?? 'no');

/** The user's part of the whole loan's tax deduction, plus the one on the loan
 *  before a move this year (their own part already). Mirrors BoligPage. */
const userTaxDeduction = (blob: ExportPayload, wholeLoan: number, monthKey: string) =>
  wholeLoan * interestDeductionShare(blob.profile, blob.region ?? 'no', blob.assets, monthKey)
  + (mortgageOwed(blob, monthKey).priorLoanInterest ?? 0) * rentefradragRatePct() / 100;

/** BSU tax credit for the year. Mirrors the credit inside FinanceContext `derivedNetMonthlyFor`. */
function bsuCredit(blob: ExportPayload): number {
  const birthYear = blob.pension?.birthYear ?? 0;
  return calcBsuTaxCredit(blob.assets.bsuAnnualContribution ?? 0, {
    age: birthYear > 1900 ? new Date().getFullYear() - birthYear : -1,
    ownsHome: (blob.housingMode ?? 'first_buyer') !== 'first_buyer',
    used: blob.assets.bsuUsed,
  });
}

/** The flat rate for region 'generic'. Mirrors DEFAULT_TAX_RATES.customTaxRatePct. */
const customTaxRate = (blob: ExportPayload): number => blob.customTaxRatePct ?? 30;

/** Income tax on a gross annual for a tax year, with every deduction the budget applies
 *  (`budgetTax`): that year's mortgage interest, or a normal year's for a projection. */
export function taxFor(blob: ExportPayload, grossAnnual: number, year: number, normalYear = false) {
  return budgetTax({
    region: blob.region ?? 'no',
    customTaxRatePct: customTaxRate(blob),
    ipsAnnualContribution: blob.pension?.ipsAnnualContribution ?? 0,
    annualMortgageInterest: normalYear ? fullYearMortgageInterest(blob) : mortgageInterestFor(blob),
    bsuCredit: bsuCredit(blob),
  }, grossAnnual, year);
}

/** This year's skattekort months (Jan–Dec), or null without a card for `year`. Mirrors SalaryPage's restskatt. */
function cardMonthsFor(blob: ExportPayload, year: number) {
  const card = sanitizeTaxCard(blob.taxCard);
  if (!card || card.year !== year) return null;
  return taxCardYearMonths({
    card, salaries: blob.salaries ?? [], jobs: blob.jobs ?? [],
    bonuses: blob.bonuses ?? [], overtime: blob.overtime ?? [], holiday: holidayPay(blob, year),
  });
}

/** Holiday pay for an income year, split per job; null outside Norway. Mirrors FinanceContext `holidayPayFor`. */
export function holidayPay(blob: ExportPayload, year: number): HolidayPayYear | null {
  if ((blob.region ?? 'no') !== 'no') return null;
  const sats = blob.employerCostConfig?.feriepengesatsPct ?? FERIEPENGER_DEFAULT_PCT;
  return holidayPayYear(year, jobGrossFor(blob.salaries ?? [], blob.jobs ?? []), sats, jobExtraPay(blob.salaries ?? [], blob.jobs ?? [], blob.bonuses ?? [], blob.overtime ?? []));
}

/** Holiday pay above salary for an income year. Mirrors FinanceContext `holidaySurplusFor`. */
export function holidaySurplus(blob: ExportPayload, year: number): number {
  return holidayPay(blob, year)?.surplus ?? 0;
}

/**
 * Net monthly income derived from the salary system for a month, including that
 * month's budget-opted bonus/overtime after tax. Mirrors FinanceContext
 * `derivedNetMonthlyFor`; falls back to the static `income` without salaries.
 */
/** What the month's net income is derived from. Mirrors FinanceContext `netIncomeInput`. */
function netIncomeInputOf(blob: ExportPayload): NetIncomeInput {
  return {
    salaries: blob.salaries ?? [],
    jobs: blob.jobs ?? [],
    income: blob.income ?? 0,
    region: blob.region ?? 'no',
    customTaxRatePct: customTaxRate(blob),
    ipsAnnualContribution: blob.pension?.ipsAnnualContribution ?? 0,
    annualMortgageInterest: mortgageInterestFor(blob),
    bsuCredit: bsuCredit(blob),
    bonuses: blob.bonuses ?? [],
    overtime: blob.overtime ?? [],
    taxCard: blob.taxCard,
    feriepengesatsPct: blob.employerCostConfig?.feriepengesatsPct ?? FERIEPENGER_DEFAULT_PCT,
    dividends: dividendNetByMonth(sanitizeCompanies(blob.companies)),
  };
}

/** `netIncomeInputOf` with a normal year's mortgage interest. Mirrors FinanceContext `projectionIncomeInput`. */
const projectionIncomeInputOf = (blob: ExportPayload): NetIncomeInput =>
  ({ ...netIncomeInputOf(blob), annualMortgageInterest: fullYearMortgageInterest(blob) });

export function netMonthlyFor(blob: ExportPayload, monthKey: string): number {
  return netMonthlyIncome(netIncomeInputOf(blob), monthKey);
}

/** The month-income overrides the budget uses: a payslip month less the outlays
 *  refunded in it, and the payslip's net for a payslip month with no stored
 *  income (src/lib/outlays.ts). Mirrors FinanceContext `budgetMonthlyIncomes`. */
export function budgetIncomes(blob: ExportPayload): Record<string, number> {
  const payslips = blob.payslips ?? {};
  return outlayAdjustedIncomes(withPayslipIncomes(blob.monthlyIncomes ?? {}, payslips), payslips, blob.dailyTransactions ?? []);
}

/** The month's net income: its manual override, else the derived figure. Mirrors `effectiveIncome`. */
export function effectiveIncome(blob: ExportPayload, monthKey: string): number {
  return budgetIncomes(blob)[monthKey] ?? netMonthlyFor(blob, monthKey);
}

/**
 * The month's savings plan resolved to kroner, honouring a one-month adjustment
 * (`savingsMonthOverrides`). Mirrors FinanceContext savingsPool / viewSavings /
 * savingsContributions / totalFixedExpenses for a live month.
 */
export function savingsView(blob: ExportPayload, monthKey: string, income = effectiveIncome(blob, monthKey)) {
  const fixed = blob.fixedExpenses ?? [];
  const pool = savingsBase(income, fixed);
  const target = blob.savingsTargetPercent ?? 20;
  const savings = blob.savings ?? [];
  const monthSaving = blob.savingsMonthOverrides?.[monthKey];
  // The plan's own loan paydowns: saving, not consumption. Mirrors `planPaydown`.
  const planPaydown = planPaydownTotal(blob.savingsAllocations, fixed, blob.debts ?? [], blob.housingMode ?? 'first_buyer');
  const accounts = blob.assets.savingsAccounts ?? [];
  const plan = resolveSavingsAmounts(savings, pool, target, planPaydown, accounts);
  const view = monthSaving === undefined ? plan : resolveSavingsForMonth(savings, pool, target, monthSaving, planPaydown, accounts);
  const contributions = savingsContributionTotal(view);
  const planContributions = savingsContributionTotal(plan);
  const fixedTotal = fixed.reduce((s, e) => s + e.amount, 0);
  return {
    income,
    pool,
    target,
    monthSaving,
    planPaydown,
    savings: view,
    planSavings: plan,
    contributions,
    planContributions,
    fixedTotal,
    totalFixed: fixedTotal + contributions,
  };
}

/**
 * The month on the Budget page, as FinanceContext derives it for the month on
 * screen: a past month with a recorded snapshot reads that month's fixed
 * expenses, housing mode and savings (`viewFixedExpenses`, `viewHousingMode`,
 * `viewSavings`); any other month uses today's, resolved against the month's
 * income. For `nowKey` itself this matches `savingsView`.
 */
export function monthBudgetView(blob: ExportPayload, monthKey: string, nowKey = osloMonthKey()) {
  const snapshots = blob.balanceSnapshots ?? {};
  const live = blob.fixedExpenses ?? [];
  const fixed = fixedExpensesForMonth(snapshots, live, monthKey, nowKey);
  const fromSnapshot = monthKey < nowKey && snapshots[monthKey]?.fixedExpenses !== undefined;
  const housingMode = blob.housingMode ?? 'first_buyer';
  // A recorded month keeps the housing mode it had (FinanceContext `viewHousingMode`).
  const viewHousingMode = monthKey < nowKey ? snapshots[monthKey]?.housingMode ?? housingMode : housingMode;
  const income = effectiveIncome(blob, monthKey);
  const pool = savingsBase(income, fixed);
  const planPaydown = planPaydownTotal(blob.savingsAllocations, fixed, blob.debts ?? [], viewHousingMode);
  const target = blob.savingsTargetPercent ?? 20;
  const monthSaving = blob.savingsMonthOverrides?.[monthKey];
  const savings = savingsForMonth(
    {
      savings: blob.savings ?? [],
      savingsTargetPercent: target,
      savingsMonthOverrides: blob.savingsMonthOverrides ?? {},
      balanceSnapshots: snapshots,
      fixedExpenses: live,
      savingsAllocations: blob.savingsAllocations,
      debts: blob.debts ?? [],
      housingMode,
      savingsAccounts: blob.assets.savingsAccounts ?? [],
    },
    monthKey, nowKey, income,
  );
  const contributions = savingsContributionTotal(savings);
  // The month's plan before any adjustment (FinanceContext `planViewSavings`):
  // a recorded month's savings as captured, else today's plan resolved.
  const planSavings = fromSnapshot
    ? snapshots[monthKey].savings ?? []
    : resolveSavingsAmounts(blob.savings ?? [], pool, target, planPaydown, blob.assets.savingsAccounts ?? []);
  const planContributions = savingsContributionTotal(planSavings);
  const fixedTotal = fixed.reduce((s, e) => s + e.amount, 0);
  return {
    fixed,
    fromSnapshot,
    income,
    pool,
    target,
    monthSaving,
    planPaydown,
    contributions,
    planContributions,
    fixedTotal,
    totalFixed: fixedTotal + contributions,
  };
}

/**
 * Last-12-month net income series: its mean (`averageIncome`), and the mean and
 * volatility of its normal months (`typicalIncome`), which the shortfall and
 * volatility warnings use. Mirrors `incomeSeries`/`averageIncome`/`typical`.
 */
export function incomeStats(blob: ExportPayload, monthKey: string) {
  const series = lastNMonthKeys(monthAnchor(monthKey), 12).map(
    (m) => ({ month: m, value: budgetIncomes(blob)[m] ?? recurringNetMonthlyIncome(netIncomeInputOf(blob), m) }),
  );
  const mean = series.reduce((s, p) => s + p.value, 0) / series.length;
  const typical = typicalIncome(series, blob.region ?? 'no');
  return { average: Math.round(mean), typical: typical.mean, volatility: typical.volatility };
}

/**
 * The income a yearly view (one month's saving × 12) uses: the month's income
 * set by hand, else the card year's mean when the skattekort sets the month,
 * else the month's own net without a commission paid in it and with a normal
 * year's mortgage interest. An income set by hand or from a payslip keeps any
 * commission in it. Mirrors FinanceContext `projectionMonthlySaving`
 * and `currentPlanMonthlySaving`.
 */
export function projectionIncome(blob: ExportPayload, monthKey: string): number {
  return budgetIncomes(blob)[monthKey]
    ?? cardYearMeanNet(netIncomeInputOf(blob), monthKey)
    ?? projectionNetMonthlyIncome(projectionIncomeInputOf(blob), monthKey);
}

/**
 * The budget plan for a month plus the whole month's planned saving. Mirrors
 * FinanceContext calcRecommendations / plannedMonthlySaving / planMonthlySaving.
 * `income` replaces the month's income, for yearly views (`projectionIncome`).
 */
export function budgetPlan(blob: ExportPayload, monthKey: string, income?: number) {
  const v = savingsView(blob, monthKey, income);
  const { typical, volatility } = incomeStats(blob, monthKey);
  const targetPool = v.pool + v.planPaydown;
  const monthTargetPct = v.monthSaving === undefined
    ? v.target
    : targetPool > 0 ? Math.min(100, ((v.monthSaving + v.planPaydown) / targetPool) * 100) : 0;
  const plan = calcRecommendations(v.income, typical, v.totalFixed, volatility, monthTargetPct, v.contributions + v.planPaydown);
  // Cash only, as in the app: projections amortize the loans with the paydowns.
  let planMonthlySaving = v.contributions + Math.max(0, plan.recommendedInvestment);
  if (v.monthSaving !== undefined) {
    const base = calcRecommendations(v.income, typical, v.fixedTotal + v.planContributions, volatility, v.target,
      v.planContributions + v.planPaydown);
    planMonthlySaving = v.planContributions + Math.max(0, base.recommendedInvestment);
  }
  return { view: v, plan, planMonthlySaving };
}

/** Total non-mortgage debt. Mirrors FinanceContext.tsx:1834. */
export function totalNonMortgageDebt(blob: ExportPayload): number {
  return (blob.debts ?? []).reduce((s, d) => s + Math.max(0, finiteDebt(d).balance), 0);
}

/** Net worth. Mirrors FinanceContext.tsx:1831-1835. `monthKey` picks the
 *  co-owners in force (default: this month in Oslo). */
export function netWorth(blob: ExportPayload, monthKey = osloMonthKey()): number {
  const { totalEquity } = computeEquityBreakdown(blob.assets, monthKey);
  return totalEquity - totalNonMortgageDebt(blob);
}

/**
 * Everything reserved before free-to-spend: the fixed expenses plus the month's
 * resolved savings transfers. Mirrors the app's `totalFixedExpenses` — savings do
 * leave the account, so the budget reserves them, even though they are not spend.
 */
export function totalFixedExpenses(blob: ExportPayload, monthKey = osloMonthKey()): number {
  return savingsView(blob, monthKey).totalFixed;
}

// ---- tool payloads --------------------------------------------------------

export function overview(blob: ExportPayload, monthKey = osloMonthKey()) {
  const gross = grossAnnualIncome(blob, monthKey);
  const nonMortgageDebt = totalNonMortgageDebt(blob);
  const breakdown = computeEquityBreakdown(blob.assets, monthKey);
  // DTI includes the mortgage and counts revolving lines at their full credit
  // frame (capacityDebt), mirroring DashboardPage.tsx: the headline uses the
  // user's share of a joint mortgage, `dtiFullLoan` the whole loan (the bank's view).
  const myDebt = myHouseDebt(blob.assets, monthKey);
  const dti = calcDebtToIncome(myDebt + lendingDebtTotal(blob.debts ?? []), gross);
  const dtiFullLoan = calcDebtToIncome(blob.assets.houseDebt + lendingDebtTotal(blob.debts ?? []), gross);
  // The current loan in the owner modes. A first buyer's Assets debt is held
  // flat with no rate or term, so it has no payment status.
  const m = mortgageOwed(blob, monthKey);
  const mortgageStatus = m.amortises && m.fullBalance > 0
    ? calcHomeownerMortgageStatus(
        m.fullBalance,
        blob.homeowner?.originalLoanAmount ?? m.fullBalance,
        m.ratePct,
        m.paymentTermMonths / 12,
        rentefradragRatePct(),
        m.loanType,
        m.yearInterest,
      )
    : null;
  const mortgage = mortgageStatus
    ? { ...mortgageStatus, annualTaxDeduction: userTaxDeduction(blob, mortgageStatus.annualTaxDeduction, monthKey) }
    : null;
  const currentJob = (blob.jobs ?? []).find((j) => !j.endDate);
  return {
    monthKey,
    // Optional user profile — identity context the user set in Settings. `currentJob`
    // is derived from the active (open-ended) job, not stored on the profile.
    profile: {
      name: blob.profile?.name || '',
      age: ageFromBirthDate(blob.profile?.birthDate),
      // null = not set; the advice then treats it as 'medium' / 'stable'.
      riskProfile: riskProfileOf(blob.profile),
      incomeStability: incomeStabilityOf(blob.profile),
      // Only when married (edit_settings action set_profile): how a spouse counts in the
      // user's tax. null = not entered (wealth taken as equal to the user's; interest as the loan share).
      ...(taxedAsSpouses(blob.profile, blob.region ?? 'no') ? {
        civilStatus: 'married' as const,
        spouseNetWealth: spouseWealth(blob)?.netWealth ?? null,
        interestSharePct: blob.profile?.interestSharePct ?? null,
        // A chosen part is not used while others share the loan and none is marked as the spouse.
        ...(blob.profile?.interestSharePct !== undefined ? { interestShareUsed: interestSplit(blob, monthKey) !== null } : {}),
      } : {}),
      currentJob: currentJob ? [currentJob.role, currentJob.employer].filter(Boolean).join(' · ') : '',
    },
    // Free-text context the user keeps about their plans / long-term goals. Read
    // it before advising; use edit_settings action set_ai_context to record new context.
    notes: blob.aiContext ?? '',
    // The user's savings goals with live progress (see get_savings for detail).
    goals: (blob.goals ?? []).map((g) => ({
      name: g.name,
      target: g.target,
      deadline: g.deadline ?? null,
      progressPct: g.target > 0 ? Math.round((goalCurrentValue(g, blob.assets, netWorth(blob, monthKey)) / g.target) * 100) : 0,
    })),
    netWorth: Math.round(netWorth(blob, monthKey)),
    grossAnnualIncome: Math.round(gross),
    monthlyNetIncome: Math.round(effectiveIncome(blob, monthKey)),
    equityBreakdown: breakdown,
    debt: {
      nonMortgage: Math.round(nonMortgageDebt),
      // The user's share of the mortgage; mortgageFullLoan is the whole joint loan.
      mortgage: Math.round(myDebt),
      mortgageFullLoan: Math.round(blob.assets.houseDebt),
      studentLoan: Math.round(sumDebtByType(blob.debts ?? [], 'student')),
      debtToIncome: dti,
      debtToIncomeFullLoan: dtiFullLoan,
    },
    mortgage,
  };
}

/** Feriepenger/half-trekk shaping of un-overridden months (Norway only). Mirrors FinanceContext `seasonalIncomeShape`. */
function seasonalConfig(blob: ExportPayload, monthKey: string) {
  const year = yearOf(monthKey);
  const salaried = activeGrossAnnual(blob, monthKey) > 0;
  return seasonalShape(
    salaried ? netIncomeInputOf(blob) : projectionIncomeInputOf(blob),
    grossAnnualIncome(blob, monthKey),
    salaried ? holidaySurplus(blob, year) : 0,
    year,
  );
}

/** Each chart month's income estimate with no payslip or set income, as the app's charts. */
function monthIncomeEstimate(blob: ExportPayload, monthKey: string) {
  return estimatedMonthIncome((m) => netMonthlyFor(blob, m), blob.taxCard, blob.region ?? 'no', seasonalConfig(blob, monthKey), netIncomeInputOf(blob).dividends);
}

/** The equity-building part of the month's paydown expenses (`fixed`). Mirrors FinanceContext `paydownPrincipal`. */
function paydownPrincipal(blob: ExportPayload, monthKey: string, fixed: FixedExpense[]): number {
  const state = buildAutomationState({
    assets: blob.assets,
    pension: { ...DEFAULT_PENSION, ...blob.pension },
    debts: (blob.debts ?? []).map(finiteDebt),
    housingMode: blob.housingMode ?? 'first_buyer',
    mortgage: mortgageOwed(blob, monthKey),
  });
  return monthlyPaydownPrincipal(fixed, state, monthKey, blob.savingsAllocations);
}

/**
 * Trailing savings-rate health, plan-based like BudgetPage's banner: income and
 * planned fixed expenses only, measured against the target restated as a share
 * of income (the stored percent is a share of what's left after expenses).
 */
function savingsRateHealth(
  blob: ExportPayload,
  monthKey: string,
  v: Pick<ReturnType<typeof savingsView>, 'income' | 'fixedTotal' | 'planContributions' | 'planPaydown' | 'target'>,
  fixed: FixedExpense[] = blob.fixedExpenses ?? [],
) {
  const months = lastNMonthKeys(monthAnchor(monthKey), 12);
  const principal = paydownPrincipal(blob, monthKey, fixed);
  const targetRateOfIncomePct = targetRateOfIncome({
    income: v.income,
    fixedTotal: v.fixedTotal,
    planContributions: v.planContributions,
    planPaydown: v.planPaydown,
    paydownPrincipal: principal,
    targetPct: v.target,
  });
  const rows = planSavingsRateSeries(months, budgetIncomes(blob), monthIncomeEstimate(blob, monthKey), v.fixedTotal - principal);
  return { targetRateOfIncomePct, status: savingsRateStatus(rows, targetRateOfIncomePct) };
}

export function budgetSummary(blob: ExportPayload, monthKey = osloMonthKey(), nowKey = osloMonthKey()) {
  // The plan figures for the month on screen: a recorded past month reads its
  // own fixed expenses and savings, as `budgetMonth`'s canSpend does.
  const m = monthBudgetView(blob, monthKey, nowKey);
  const months = lastNMonthKeys(monthAnchor(monthKey), 12);
  const income = Math.round(m.income);
  // Cashflow, as CashflowChart: transfers netted out, budgeted bills reconciled
  // against their imported payments, each month against its own fixed expenses.
  // Each month's own savings are reported apart as `saved`, not as spending.
  const { fixedFor, fixedTotalFor, savings } = perMonthFixed(blob, nowKey);
  const rows = monthlyCashflow(
    months,
    nonTransferTransactions(blob),
    budgetIncomes(blob),
    monthIncomeEstimate(blob, monthKey),
    fixedTotalFor,
    fixedFor,
    savings,
  );
  const health = savingsRateHealth(blob, monthKey, m, m.fixed);
  return {
    monthKey,
    monthlyNetIncome: income,
    totalFixedExpenses: Math.round(m.totalFixed),
    essentialMonthlyExpenses: Math.round(essentialMonthlyExpenses(m.fixed)),
    fixedByType: fixedExpenseTotalsByType(m.fixed),
    savingsTargetPercent: m.target,
    // This month's savings TRANSFERS only, resolved to kroner. `monthAdjustment`
    // is the one-month amount the user set for those transfers (null = follows
    // the plan). The allocation plan's own loan paydowns are saving too but are
    // fixed expenses, reported apart as `planLoanPaydown` (inside
    // `totalFixedExpenses`).
    monthlySavings: Math.round(m.contributions),
    planLoanPaydown: Math.round(m.planPaydown),
    monthAdjustment: m.monthSaving ?? null,
    // Every month with an adjustment, 'YYYY-MM' -> kr (edit_savings action set_month_override).
    savingsMonthAdjustments: blob.savingsMonthOverrides ?? {},
    // `savingsRate.trailingRate` is a share of income: compare it with
    // `savingsRateTargetOfIncomePct`, not with `savingsTargetPercent`.
    savingsRateTargetOfIncomePct: Math.round(health.targetRateOfIncomePct * 10) / 10,
    savingsRate: health.status,
    cashflowLast12: rows,
  };
}

/** Per-month fixed-expense resolvers, as CashflowChart and YearReviewPage build them:
 *  a past month's recorded list when it has one, else the live list, and that
 *  month's own savings (resolved against the month's effective income).
 *  `savings` carries each month's savings and the netted transfer rows, so a
 *  one-legged savings transfer is matched the same way in both. */
function perMonthFixed(blob: ExportPayload, nowKey: string) {
  const snapshots = blob.balanceSnapshots ?? {};
  const live = blob.fixedExpenses ?? [];
  const savingsData = {
    savings: blob.savings ?? [],
    savingsTargetPercent: blob.savingsTargetPercent ?? 20,
    savingsMonthOverrides: blob.savingsMonthOverrides ?? {},
    balanceSnapshots: snapshots,
    fixedExpenses: live,
    savingsAllocations: blob.savingsAllocations,
    debts: blob.debts ?? [],
    housingMode: blob.housingMode ?? 'first_buyer',
    savingsAccounts: blob.assets.savingsAccounts ?? [],
  };
  const fixedFor = (month: string) => fixedExpensesForMonth(snapshots, live, month, nowKey);
  const fixedTotalFor = (month: string) => fixedFor(month).reduce((sum, item) => sum + item.amount, 0);
  const txs = blob.dailyTransactions ?? [];
  const excluded = excludedTransferIds(txs, blob.transferRules ?? []);
  const savings = {
    forMonth: (month: string) => cashflowSavingsForMonth(savingsData, month, nowKey, effectiveIncome(blob, month)),
    netted: txs.filter((tx) => excluded.has(tx.id)),
  };
  return { fixedFor, fixedTotalFor, savings };
}

/** Transactions with internal (own-account) transfers netted out, mirroring the
 *  app's `nonTransferTransactions` (two-legged pairs + transferRule matches).
 *  Outlays for the employer and their refunds are left out too; of a settled
 *  outlay the part that was not refunded stays. */
function nonTransferTransactions(blob: ExportPayload) {
  const txs = blob.dailyTransactions ?? [];
  const excluded = excludedTransferIds(txs, blob.transferRules ?? []);
  return withoutOutlays(txs.filter((tx) => !excluded.has(tx.id)));
}

function openOutlaysSummary(blob: ExportPayload) {
  const open = openOutlays(blob.dailyTransactions ?? []);
  return {
    total: Math.round(outlayTotal(open) * 100) / 100,
    rows: open.map((tx) => ({
      id: tx.id, date: tx.date, description: tx.description, merchant: tx.merchant, amount: tx.amount,
      ...(outlayRefunded(tx) > 0 ? { refunded: outlayRefunded(tx), remaining: outlayRemainder(tx) } : {}),
    })),
  };
}

export function spendingAnalysis(blob: ExportPayload, monthKey = osloMonthKey(), today = osloDay()) {
  // Net out own-account transfers exactly as the app's budget analysis does
  // (transferRules + auto-detected pairs), so category totals aren't inflated by
  // card payments / savings moves that show up as an expense + a matching income.
  // One-offs are left out too, as in the app's spending analysis.
  const txs = withoutOneOffs(nonTransferTransactions(blob));
  const prior6 = lastNMonthKeys(monthAnchor(addMonthsKey(monthKey, -1)), 6);
  // A month in progress is compared with the same days of the months before it.
  const throughDay = comparableThroughDay(monthKey, today);
  const suggestions = budgetSuggestions(blob.dailyTransactions ?? [], blob.fixedExpenses ?? [], monthKey, {
    recurring: blob.dismissedRecurringSuggestions ?? [], links: blob.dismissedLinkSuggestions ?? [],
  });
  return {
    monthKey,
    byCategory: spendByCategory(txs, monthKey),
    monthOverMonth: categoryMoM(txs, monthKey, addMonthsKey(monthKey, -1), throughDay),
    budgetProgress: budgetProgress(txs, monthKey, blob.categoryBudgets ?? {}),
    headline: topSpendInsight(txs, monthKey, prior6, throughDay),
    // The Budget page's two suggestion boxes, without the ones the user dismissed.
    recurringUntracked: suggestions.recurring,
    expenseLinkSuggestions: suggestions.links,
    // Outlays paid for the employer, from any month, not refunded yet. Not part
    // of the spending above; mark them with edit_transactions action mark_refunded.
    openOutlays: openOutlaysSummary(blob),
  };
}

/**
 * Consolidated annual review for a calendar year: income, tax paid, savings rate,
 * top spending categories, and net-worth change. Mirrors YearReviewPage — nets
 * out transfers and caps at the current month. `year` defaults to the most recent
 * year with data. Monthly net income is the per-month override when present, else
 * the salary-derived net for that month, as the page does. Saving (savings
 * transfers and plan loan paydowns) is `totalSaved` / `saved`, apart from
 * spending, as in `budgetSummary`'s `cashflowLast12`; net is income minus both.
 */
export function yearReviewSummary(
  blob: ExportPayload,
  year?: number,
  monthKey = osloMonthKey(),
) {
  const txs = nonTransferTransactions(blob);
  const payslips = blob.payslips ?? {};
  const snapshots = blob.balanceSnapshots ?? {};
  const { totals: history, gaps, isFilled } = historyOf(blob, monthKey);
  const years = availableReportYears({
    transactions: txs, payslips, snapshots, netWorthHistory: history, nowMonthKey: monthKey,
  });
  const targetYear = year && years.includes(year) ? year : (years[0] ?? yearOf(monthKey));

  const incomeByMonth: Record<string, number> = {};
  const incomes = budgetIncomes(blob);
  for (const m of monthsBetween(`${targetYear}-01`, `${targetYear}-12`)) {
    incomeByMonth[m] = reviewMonthIncome(incomes[m], payslips[m]?.net, () => netMonthlyFor(blob, m));
  }

  const { fixedFor, fixedTotalFor, savings } = perMonthFixed(blob, monthKey);
  const review = yearReview(targetYear, {
    transactions: txs,
    incomeByMonth,
    totalFixedExpenses: fixedTotalFor,
    fixedExpenses: fixedFor,
    savings,
    payslips,
    snapshots,
    netWorthHistory: history,
    historyGaps: gaps,
    isFilled,
    currentNetWorth: netWorth(blob, monthKey),
    nowMonthKey: monthKey,
  });
  // The year's skatteoppgjør from the last Skatteetaten import (null without one).
  return { availableYears: years, ...review, taxSettlement: taxSettlementFor(blob, targetYear) };
}

export function debtAnalysis(
  blob: ExportPayload,
  extraMonthly = 0,
  strategy: PayoffStrategy = 'avalanche',
  monthKey = osloMonthKey(),
  today = osloDay(),
) {
  const cardIds = (blob.debts ?? []).some(isLinkedCard)
    ? excludedTransferIds(blob.dailyTransactions ?? [], blob.transferRules ?? []) : new Set<string>();
  const debts = withLinkedPayments(blob.debts ?? [], blob.fixedExpenses ?? [], blob.savingsAllocations);
  // The blob is read unsanitized, so a missing balance, rate or payment counts as 0.
  const finiteDebts = debts.map(finiteDebt);
  const baseline = planPayoff(finiteDebts, 0, strategy, monthKey);
  const withExtra = planPayoff(finiteDebts, extraMonthly, strategy, monthKey);
  return {
    monthKey,
    strategy,
    extraMonthly,
    totalBalance: Math.round(totalNonMortgageDebt(blob)),
    // The part of totalBalance on revolving lines paid in full every month: a
    // bill that is due, not debt being paid down. It counts in net worth but
    // stays out of the payoff plan.
    paidInFullBalance: Math.round(
      (blob.debts ?? []).reduce((s, d) => (d.revolving ? s + Math.max(0, finiteDebt(d).balance) : s), 0),
    ),
    // Each debt as the plan pays it (linked expenses included). minPaymentUnknown:
    // no payment was ever entered, so its 0 stands in for an unknown amount.
    debts: debts.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      balance: finiteDebt(d).balance,
      rate: finiteDebt(d).rate,
      ...(d.loanType === 'serial' && !d.revolving ? { loanType: d.loanType } : {}),
      ...(d.rateHistory?.length && !d.revolving ? { rateHistory: d.rateHistory } : {}),
      // What rate means: 'interestFree' (rate is the rate after the period),
      // 'unknown' (rate is a placeholder) or 'known'.
      rateStatus: debtRateStatus(d, monthKey),
      // The rate is not known (also after an interest-free period): rate is a
      // placeholder, so this debt's interest in the plan is too low.
      rateUnknown: d.rateUnknown === true && !d.revolving,
      interestFreeUntil: d.revolving ? null : d.interestFreeUntil ?? null,
      // Months left of the interest-free period when it ends within 3 months.
      interestFreeEndsInMonths: interestFreeEndingSoon(d, monthKey),
      // What it is paid now: a loan still deferred takes only its voluntary
      // payment (`paidWhileDeferred`), as the payoff plan pays it.
      monthlyPayment: paymentDeferred(d, monthKey)
        ? Math.max(0, Number.isFinite(d.paidWhileDeferred) ? d.paidWhileDeferred! : 0)
        : finiteDebt(d).minPayment,
      revolving: d.revolving === true,
      ...(isLinkedCard(d) ? {
        bankAccount: d.bankAccount,
        creditLimit: d.creditLimit ?? null,
        closingDay: d.closingDay ?? null,
        paymentDay: d.paymentDay ?? null,
        card: cardStatus(d, blob.dailyTransactions ?? [], cardIds, blob.accountLabels ?? {}, today),
      } : {}),
      // Read before finiteDebt fills a missing payment with 0.
      minPaymentUnknown: paymentUnknown(d),
    })),
    // true when a debt in the plan has an unknown rate: the plan runs it at its
    // placeholder rate, so the totals, the avalanche order and interestSaved
    // are incomplete. Say so with the figures.
    planPartial: unknownRateDebtIds(finiteDebts).length > 0,
    baseline,
    withExtra,
    monthsSaved: baseline.feasible && withExtra.feasible ? baseline.months - withExtra.months : 0,
    interestSaved:
      baseline.feasible && withExtra.feasible
        ? Math.round(baseline.totalInterest - withExtra.totalInterest)
        : 0,
  };
}

export function savingsAndGoals(blob: ExportPayload, monthKey = osloMonthKey()) {
  // The emergency fund counts only the free part: earmarks are set aside for known costs.
  const split = bufferSplit(blob.assets.bufferAccount ?? 0, blob.assets.bufferEarmarks, monthKey);
  const buffer = split.free;
  const fixedTotal = totalFixedExpenses(blob, monthKey);
  const essential = essentialMonthlyExpenses(blob.fixedExpenses ?? []);
  // The risk profile and income stability set the months band (unset = 3 to 6).
  const band = bufferBandFor(blob.profile);
  // The app (Dashboard and EmergencyFundGauge.tsx) measures the buffer against
  // the essential expenses; the total-fixed measure (savings transfers included)
  // is kept for reference only, so the recommendation follows the app's measure.
  const efTotalFixed = calcEmergencyFundStatus(buffer, fixedTotal, band.minMonths, band.targetMonths);
  const efRunway = calcEmergencyFundStatus(buffer, essential, band.minMonths, band.targetMonths);

  // Measured as the Goals card does: net worth after all debt for a net-worth
  // goal, and each goal's pace from its own source in the recorded snapshots.
  const nw = netWorth(blob, monthKey);
  const { gaps, isFilled } = historyOf(blob, monthKey);

  const goals = (blob.goals ?? []).map((g) => {
    const current = goalCurrentValue(g, blob.assets, nw);
    const remaining = Math.max(0, g.target - current);
    const deadlineMonths =
      g.deadline && g.deadline >= monthKey ? monthIndex(g.deadline) - monthIndex(monthKey) : null;
    const pace = goalPace(goalSourceSeries(g, blob.balanceSnapshots ?? {}, gaps, isFilled), remaining, deadlineMonths);
    return {
      id: g.id,
      name: g.name,
      source: g.source,
      target: g.target,
      current: Math.round(current),
      remaining: Math.round(remaining),
      progressPct: g.target > 0 ? Math.round((current / g.target) * 100) : 0,
      deadline: g.deadline ?? null,
      // The stored link and notes (what edit_savings goal sets).
      savingsAccountId: g.savingsAccountId ?? null,
      manualCurrent: g.source === 'manual' ? g.manualCurrent ?? 0 : null,
      notes: g.notes ?? null,
      pace,
    };
  });

  return {
    monthKey,
    bufferAccount: Math.round(split.balance),
    // Parts of the buffer set aside for known costs (active: still counted this month).
    bufferEarmarks: (blob.assets.bufferEarmarks ?? []).map((e) => ({
      ...e, active: earmarkActive(e, monthKey),
    })),
    bufferEarmarked: Math.round(split.earmarked),
    bufferFree: Math.round(split.free),
    emergencyFund: {
      // What set the minMonths/targetMonths band below (null = not set, read as medium / stable).
      riskProfile: riskProfileOf(blob.profile),
      incomeStability: incomeStabilityOf(blob.profile),
      // The monthly amounts each monthsCovered divides the buffer by.
      monthlyTotalFixed: Math.round(fixedTotal),
      monthlyEssential: Math.round(essential),
      vsTotalFixed: efTotalFixed,
      vsEssentialRunway: { ...efRunway, recommendation: bufferRecommendation(efRunway) },
    },
    goals,
  };
}

export function recommendations(blob: ExportPayload, monthKey = osloMonthKey()) {
  const { view: v, plan, planMonthlySaving } = budgetPlan(blob, monthKey);
  const health = savingsRateHealth(blob, monthKey, v);
  const recorded = historyOf(blob, monthKey);
  // The Dashboard's emergency-fund card: the buffer against essential expenses,
  // with the months band the risk profile and income stability set. Only the
  // free part of the buffer counts: earmarks are set aside for known costs.
  const band = bufferBandFor(blob.profile);
  const buffer = bufferSplit(blob.assets.bufferAccount ?? 0, blob.assets.bufferEarmarks, monthKey).free;
  const essential = essentialMonthlyExpenses(blob.fixedExpenses ?? []);
  const ef = calcEmergencyFundStatus(buffer, essential, band.minMonths, band.targetMonths);
  return {
    monthKey,
    budgetPlan: plan,
    bufferTarget: {
      riskProfile: riskProfileOf(blob.profile),
      incomeStability: incomeStabilityOf(blob.profile),
      minMonths: band.minMonths,
      targetMonths: band.targetMonths,
      monthsCovered: Number.isFinite(ef.monthsCovered) ? Math.round(ef.monthsCovered * 10) / 10 : null,
      status: ef.status,
      // Kroner the buffer should hold at least (minMonths of essential expenses).
      minAmount: Math.round(band.minMonths * essential),
      shortfallToMin: Math.round(ef.shortfallToMin),
      recommendation: bufferRecommendation(ef),
    },
    // Cash to hold before the nearest job change that puts the main income at
    // risk (within 24 months), with the variable-income band for the risk
    // profile. null = none planned, or the income is already marked variable.
    // The set-aside is not reachable when it is more than the monthly surplus (income minus consumption).
    incomeChangeBuffer: incomeChangeBuffer({
      jobs: blob.jobs ?? [], bufferBalance: buffer, monthlyEssential: essential, monthlySurplus: v.pool,
      profile: blob.profile, monthKey, retirementYear: retirementYearOf(blob.pension),
    }),
    // Portfolio-funded goals with a deadline: when to move the money for the
    // goal toward lower-risk funds (start set by the risk profile) and the
    // highest share of it in equity funds now. Not for completed goals.
    goalGlidePaths: (blob.goals ?? []).flatMap((g) => {
      const path = goalGlidePath(g, goalCurrentValue(g, blob.assets, netWorth(blob, monthKey)), blob.profile, monthKey);
      return path ? [{ goalId: g.id, name: g.name, deadline: g.deadline, ...path }] : [];
    }),
    // The whole saving, as the app's Saving pill: transfers, the plan's loan
    // paydowns (extra principal) and the unallocated rest.
    plannedMonthlySaving: Math.round(planMonthlySaving + v.planPaydown),
    planLoanPaydown: Math.round(v.planPaydown),
    savingsRateTargetOfIncomePct: Math.round(health.targetRateOfIncomePct * 10) / 10,
    savingsRate: health.status,
    history: computeHistoryInsights(
      blob.balanceSnapshots ?? {},
      recorded.totals,
      netWorth(blob, monthKey),
      monthKey,
      recorded.gaps,
      recorded.isFilled,
    ),
  };
}

// ---- what-if scenarios ----------------------------------------------------

/** The settings the Forecast page passes to prepayVsInvestFor, read from the blob. */
export function prepayVsInvestSettings(blob: ExportPayload): PrepayVsInvestSettings {
  return {
    mortgage: mortgageOwed(blob),
    loanRatePct: blob.loan?.rente,
    region: blob.region ?? 'no',
    customTaxRatePct: customTaxRate(blob),
    investGainsTaxPct: blob.assets.taxRate ?? 0,
  };
}

/** Unset return and horizon default to the saved Forecast scenario A, as on the page. */
export function whatIfPrepayVsInvest(
  blob: ExportPayload,
  extraMonthly: number,
  years?: number,
  investReturnPct?: number,
) {
  const a = blob.forecastAssumptions?.a;
  const returnPct = investReturnPct ?? a?.returnPct ?? blob.growthReturnRate ?? 7;
  const horizon = years ?? a?.years ?? 15;
  return prepayVsInvestFor(prepayVsInvestSettings(blob), extraMonthly, returnPct, horizon);
}

export function whatIfExtraDebtPayment(
  blob: ExportPayload,
  debtId: string,
  extraMonthly: number,
) {
  const found = withLinkedPayments(blob.debts ?? [], blob.fixedExpenses ?? [], blob.savingsAllocations).find((d) => d.id === debtId);
  if (!found) throw new Error(`no debt with id "${debtId}"`);
  // The MCP reads the stored blob without sanitizePayload, so a missing or
  // broken balance, rate or payment counts as 0 here rather than reaching the maths.
  const debt = finiteDebt(found);
  // The linked expenses' payment (never under the minimum); the extra goes on top.
  const basePayment = debt.minPayment;
  return {
    debt: { id: debt.id, name: debt.name, balance: debt.balance, rate: debt.rate, minPaymentUnknown: paymentUnknown(found) },
    ...extraPaymentSavings(debt.balance, debt.rate, basePayment, extraMonthly, debt.loanType),
  };
}

// ---- salary, tax, pension, forecast, housing, employer cost --------------

/**
 * Salary and income tax for a month. Mirrors SalaryPage (active jobs, marginal
 * rate, restskatt) and FinanceContext (net monthly, with every deduction).
 */
export function salaryAndTax(blob: ExportPayload, monthKey = osloMonthKey()) {
  const region = blob.region ?? 'no';
  const jobs = activeJobBreakdown(blob.salaries ?? [], blob.jobs ?? [], monthKey);
  // Salary-system gross only: the `income * 12` fallback is annualised NET pay,
  // so taxing it would invent a breakdown. Without salaries there is none.
  const gross = activeGrossAnnual(blob, monthKey);
  const year = yearOf(monthKey);
  // The year's holiday pay above salary is taxed with it, as the budget does.
  const hp = gross > 0 ? holidayPay(blob, year) : null;
  const surplus = hp?.surplus ?? 0;
  const tax = gross > 0 ? taxFor(blob, gross + surplus, year) : null;
  const ips = blob.pension?.ipsAnnualContribution ?? 0;
  const payslips = blob.payslips ?? {};
  return {
    monthKey,
    region,
    activeJobs: jobs.map((c) => ({
      jobId: c.jobId,
      employer: c.job?.employer ?? '',
      role: c.job?.role ?? '',
      baseAnnual: c.base,
      onCallAnnual: c.onCall,
      grossAnnual: c.gross,
    })),
    // Several active jobs at once is either real concurrent work or a job change
    // whose old end date was never set; the Salary page warns on it.
    overlappingJobs: jobs.length > 1,
    grossAnnual: Math.round(gross),
    holidaySurplusAnnual: Math.round(surplus),
    // The year's holiday pay per job: June payout and fratrekk, and what a job
    // that ends pays at exit. After a job change the new employer's June payout
    // only covers its own pay last year; the exit payout covers the gap.
    holidayPay: hp && {
      junePay: Math.round(hp.junePay),
      juneDeduction: Math.round(hp.juneDeduction),
      deductionGap: Math.round(hp.deductionGap),
      exitPayouts: hp.exitPayouts.map((p) => ({
        jobId: p.jobId,
        employer: (blob.jobs ?? []).find((j) => j.id === p.jobId)?.employer ?? '',
        month: p.month,
        amount: Math.round(p.amount),
      })),
      jobChange: hp.jobChange,
    },
    tax,
    // Rate on the next krone of combined gross, after the mortgage-interest
    // deduction. SalaryPage shows it for the latest salary without that deduction,
    // so the two differ with concurrent jobs or a large interest deduction.
    marginalTaxRatePct: gross <= 0
      ? null
      : region === 'no'
        ? calcMarginalTaxRate(gross, ips, year, mortgageInterestFor(blob)(year))
        : customTaxRate(blob),
    annualMortgageInterestDeduction: Math.round(mortgageInterestFor(blob)(year)),
    netMonthlyDerived: netMonthlyFor(blob, monthKey),
    netMonthlyEffective: Math.round(effectiveIncome(blob, monthKey)),
    netMonthlyOverridden: blob.monthlyIncomes?.[monthKey] !== undefined,
    payslip: payslips[monthKey] ?? null,
    restskatt: region === 'no'
      ? restskattEstimate(payslips, year, (g) => taxFor(blob, g, year).totalTax, cardMonthsFor(blob, year), ameldingThrough(blob))
      : null,
    // Skatteetaten's forecast behind the tax card, and when it was imported (both null without an import).
    ...skatteetatenSalaryFields(blob),
    // Every job, past ones included, so a jobId in the rows below always resolves.
    jobs: [...(blob.jobs ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate)),
    salaryHistory: [...(blob.salaries ?? [])].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate)),
    bonusesThisYear: (blob.bonuses ?? []).filter((b) => b.date.startsWith(String(year))),
    overtimeThisYear: (blob.overtime ?? []).filter((o) => o.date.startsWith(String(year))),
    hoursSnapshots: [...(blob.hoursSnapshots ?? [])].sort((a, b) => a.periodMonth.localeCompare(b.periodMonth)),
    // The skattekort as the app reads it (null when none or not valid).
    taxCard: sanitizeTaxCard(blob.taxCard),
    payday: blob.payday ?? 0,
  };
}

/** Every stored payslip, newest month first, with the month's income override. */
export function payslipList(blob: ExportPayload) {
  return Object.entries(blob.payslips ?? {})
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([month, p]) => ({ month, ...p, incomeOverride: blob.monthlyIncomes?.[month] ?? null }));
}

/** Percent to one decimal, or null. */
const pct1 = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10);

/**
 * The stored holdings run through the app's sanitizer (the blob is not
 * trusted), or null when nothing was ever imported.
 */
function importedHoldings(blob: ExportPayload): HoldingsState | null {
  const s = sanitizeHoldings(blob.holdings);
  return s.importedAt ? s : null;
}

/** Totals and positions of the accounts that feed one target, as on the Assets page holdings card. */
function holdingsBlock(state: HoldingsState, target: 'portfolio' | 'pkb') {
  const rows = holdingsFor(state, target);
  const all: Holding[] = rows.map((r) => r.holding);
  const totals = sumHoldings(all);
  const fee = yearlyFundFee(all);
  return {
    value: Math.round(totals.value),
    cost: Math.round(totals.cost),
    unrealizedGain: Math.round(totals.gain),
    // Of what was paid, cash left out.
    returnPct: pct1(returnPct(all)),
    yearlyFundFee: fee ? { kr: Math.round(fee.kr), avgPct: Math.round(fee.avgPct * 100) / 100 } : null,
    allocationByKind: allocationByKind(all).map((a) => ({ kind: a.kind, value: Math.round(a.value), sharePct: pct1(a.share * 100) })),
    positions: rows.map(({ account, holding: h }) => {
      const t = sumHoldings([h]);
      return {
        accountId: account.id,
        accountType: account.type,
        name: h.name,
        kind: h.kind,
        isin: h.isin ?? null,
        currency: h.currency ?? null,
        quantity: h.quantity ?? null,
        value: Math.round(t.value),
        cost: Math.round(t.cost),
        gain: Math.round(t.gain),
        returnPct: pct1(returnPct([h])),
        feePct: h.feePct ?? null,
      };
    }),
  };
}

/**
 * Imported broker holdings (portfolio accounts) for get_assets view summary, or
 * null with no import. Every figure is as of `importedAt`, not a live price.
 */
export function holdingsSummary(blob: ExportPayload) {
  const s = importedHoldings(blob);
  if (!s) return null;
  const change = changeSinceLastImport(s.history);
  return {
    provider: s.provider ?? null,
    importedAt: s.importedAt!,
    portfolio: {
      ...holdingsBlock(s, 'portfolio'),
      changeSinceLastImport: change ? { delta: Math.round(change.delta), from: change.from, to: change.to } : null,
    },
  };
}

/** The imported PKB (pensjonskapitalbevis) positions for get_pension, or null. */
function pkbHoldings(blob: ExportPayload) {
  const s = importedHoldings(blob);
  if (!s || holdingsFor(s, 'pkb').length === 0) return null;
  return { provider: s.provider ?? null, importedAt: s.importedAt!, ...holdingsBlock(s, 'pkb') };
}

/**
 * Pension projection and retirement income. Mirrors PensionPage. All retirement
 * income (`retirementIncomeAnnual`, `netPensionMonthly`, `replacementRatePct`, and
 * the equal `inTodaysKroner` block) is in today's kroner: OTP/IPS payouts are
 * discounted by `inflationPct` (the app's current CPI rate) over the years to
 * retirement; folketrygd/AFP are already at today's G. Balances and `projection`
 * stay nominal (kroner of each year).
 */
export function pensionSummary(blob: ExportPayload, monthKey = osloMonthKey(), inflationPct = DEFAULT_INFLATION_PCT) {
  if (!blob.pension) return { configured: false as const };
  const p: Pension = { ...DEFAULT_PENSION, ...blob.pension };
  const region = blob.region ?? 'no';
  const customRate = customTaxRate(blob);
  const currentYear = yearOf(monthKey);
  const hasBirthYear = p.birthYear > 1900;
  const yearsToRetire = hasBirthYear ? Math.max(0, p.retirementAge - (currentYear - p.birthYear)) : 0;
  const pensionableIncome = activeGrossAnnual(blob, monthKey);
  // As PensionPage: this year's base for the yearly figure, a recurring estimate
  // (last year's bonuses and overtime, no signing bonus) for the projection.
  const otpIncludesBonuses = p.otpIncludesBonuses === true;
  const otpIncludesOvertime = p.otpIncludesOvertime === true;
  const otpScheme = otpSchemeFor(p, blob.jobs ?? []);
  const otpCounted = otpCountedPay(blob.bonuses ?? [], blob.overtime ?? [], otpScheme);
  const otpPay = { salaries: blob.salaries ?? [], jobs: blob.jobs ?? [], bonuses: blob.bonuses ?? [], overtime: blob.overtime ?? [] };
  const { fixed: otpFixed, base: otpBase, lastYearJobs } = otpYearBase(otpPay, otpScheme, monthKey);
  const otpProjectionBase = otpProjectedPensionableIncome(
    otpFixedPay(otpPay.salaries, otpPay.jobs, otpScheme, monthKey), otpCounted, currentYear);
  const otpAnnualContribution = otpContribution(otpBase, p.otpEmployerPct + p.otpEmployeePct, taxYearNow());
  const otpProjectedContribution = otpContribution(otpProjectionBase, p.otpEmployerPct + p.otpEmployeePct, taxYearNow());
  const ipsAnnualContribution = Math.min(p.ipsAnnualContribution, ipsMaxDeduction(currentYear));
  const ipsDeductionRate = region === 'generic' ? customRate / 100 : rentefradragRatePct(currentYear) / 100;
  const projection = projectPensionWealth({
    otpBalance: otpPotBalance(p),
    ipsBalance: p.ipsBalance,
    otpAnnualContribution: otpProjectedContribution,
    ipsAnnualContribution,
    otpGrowthRate: p.otpGrowthRate,
    ipsGrowthRate: p.ipsGrowthRate,
    yearsToRetire,
    startYear: currentYear,
    foreign: p,
  });
  const atRetirement = projection.length > 0 ? projection[projection.length - 1] : null;
  const currentBeholdning = p.folketrygdBeholdning > 0
    ? p.folketrygdBeholdning
    : estimateBeholdning({ birthYear: p.birthYear, currentYear, annualIncome: pensionableIncome });
  const beholdningAtRetire = projectBeholdning(currentBeholdning, pensionableIncome, yearsToRetire, taxYearNow());
  const folketrygd = annualFolketrygdPension({
    beholdning: beholdningAtRetire,
    birthYear: p.birthYear,
    retirementAge: p.retirementAge,
    single: p.folketrygdSingle ?? true,
    year: taxYearNow(),
  });
  const payoutYears = Math.max(1, p.pensionPayoutYears || 10);
  const otpAnnualPayout = (atRetirement?.otp ?? otpPotBalance(p)) / payoutYears;
  const ipsAnnualPayout = (atRetirement?.ips ?? p.ipsBalance) / payoutYears;
  const afpAnnualAmount = p.afpEligible
    ? annualAfp({
        grunnlag: estimateAfpGrunnlag({ birthYear: p.birthYear, annualIncome: pensionableIncome, year: taxYearNow() }),
        birthYear: p.birthYear,
        retirementAge: p.retirementAge,
      })
    : 0;
  // Everything in today's kroner, as the Pension page: folketrygd and AFP are at
  // today's G, and the OTP/IPS payouts are discounted by inflation to retirement.
  const foreignRows = readForeignPensions(p.foreignPensions);
  const foreign = foreignPayouts(p, currentYear, inflationPct);
  const income = retirementIncomeInTodaysKroner({
    folketrygdAnnual: folketrygd.annual,
    afpAnnual: afpAnnualAmount,
    otpAnnualPayout,
    ipsAnnualPayout,
    yearsToRetire,
    inflationPct,
    foreign,
  });
  const pensionTax = retirementIncomeTax(income.gross, foreign, region, customRate, taxYearNow());
  const holidayPay = pensionableIncome > 0 ? holidaySurplus(blob, yearOf(monthKey)) : 0;
  const currentNetAnnual = taxFor(blob, pensionableIncome + holidayPay, yearOf(monthKey), true).netAnnual;
  const replacementRatePct = currentNetAnnual > 0 ? Math.round((pensionTax.net / currentNetAnnual) * 1000) / 10 : 0;
  const beholdningEstimate = estimateBeholdning({ birthYear: p.birthYear, currentYear, annualIncome: pensionableIncome });
  // The auto-post toggles: what each posts a month, and why the page disables it.
  const otpMonthly = otpContribution(otpFixed, p.otpEmployerPct + p.otpEmployeePct, taxYearNow()) / 12;
  return {
    configured: true as const,
    settings: p.foreignPensions ? { ...p, foreignPensions: foreignRows } : p,
    // When the profile has a birth date, the birth year follows it (edit_settings action set_profile).
    birthYearFromProfile: Boolean(blob.profile?.birthDate),
    hasBirthYear,
    yearsToRetire,
    pensionableIncome: Math.round(pensionableIncome),
    otpIncludesBonuses,
    otpIncludesOvertime,
    otpIncludesOnCall: p.otpIncludesOnCall !== false,
    otpUsesLastYearPay: p.otpUsesLastYearPay === true,
    // Jobs on this year's pay although the plan uses last year's: pay is not recorded for every month of last year.
    otpJobsWithoutLastYear: lastYearJobs.missing,
    // Set when only this job's bonuses and overtime count toward the OTP base.
    otpJobId: otpScheme.otpJobId ?? null,
    // The pay the OTP contribution is taken on, before the 12G cap: this year's
    // (fixed + this year's bonuses and overtime if counted, or last year's pay) and the recurring one the projection uses.
    otpBase: Math.round(otpBase),
    otpProjectionBase: Math.round(otpProjectionBase),
    otpAnnualContribution: Math.round(otpAnnualContribution),
    ipsAnnualContribution: Math.round(ipsAnnualContribution),
    ipsAnnualTaxSaving: Math.round(ipsAnnualContribution * ipsDeductionRate),
    balanceNow: Math.round(privatePensionBalance(p)),
    // Pensjonskapitalbevis; counted in balanceNow and grown with the OTP pot.
    pkbBalance: Math.round(otpPotBalance({ otpBalance: 0, pkbBalance: p.pkbBalance })),
    // The imported PKB positions as of the import date, or null with none.
    pkbHoldings: pkbHoldings(blob),
    balanceAtRetirement: Math.round(atRetirement?.total ?? privatePensionBalance(p)),
    projection,
    // Pension from abroad, when there is any: what each row pays (settings.foreignPensions has the stored rows).
    ...(foreignRows.length > 0 ? { foreignPayouts: foreign.map((f) => ({ ...f, annual: Math.round(f.annual) })) } : {}),
    // Retirement income in today's kroner (OTP/IPS discounted at `inflationPct`).
    retirementIncomeAnnual: {
      folketrygd: Math.round(income.folketrygd),
      afp: Math.round(income.afp),
      otp: Math.round(income.otp),
      ips: Math.round(income.ips),
      ...(foreignRows.length > 0 ? { foreign: Math.round(income.foreign) } : {}),
      gross: Math.round(income.gross),
      net: Math.round(pensionTax.net),
    },
    netPensionMonthly: Math.round(pensionTax.net / 12),
    pensionTaxAnnual: Math.round(pensionTax.tax),
    replacementRatePct,
    folketrygd: {
      // The NAV beholdning used today: the stored one, else the estimate.
      beholdningNow: Math.round(currentBeholdning),
      beholdningIsEstimate: !(p.folketrygdBeholdning > 0),
      // The page's "use estimate" figure (from age and income).
      beholdningEstimate: Math.round(beholdningEstimate),
      beholdningAtRetirement: Math.round(beholdningAtRetire),
      annual: Math.round(folketrygd.annual),
      delingstall: folketrygd.delingstall,
    },
    autoPost: {
      // When false, nothing posts even with a switch on.
      automationEnabled: blob.automationEnabled ?? true,
      otp: {
        on: p.otpAutoPost,
        lastPostedMonth: p.otpLastPostedMonth ?? null,
        monthly: Math.round(otpMonthly),
        blockedReason: otpAnnualContribution > 0 ? null : 'needs a recorded salary and an OTP rate above 0',
      },
      ips: {
        on: p.ipsAutoPost,
        lastPostedMonth: p.ipsLastPostedMonth ?? null,
        monthly: Math.round(ipsAnnualContribution / 12),
        blockedReason: ipsAnnualContribution > 0 ? null : 'needs a yearly IPS contribution above 0',
      },
    },
    // Recorded OTP/IPS/PKB balances per month (the page's balance history chart).
    balanceHistory: pensionSeriesFrom(blob.balanceSnapshots ?? {}),
    // Kept for existing consumers: the same today's-kroner figures as above.
    inTodaysKroner: {
      inflationPct,
      grossAnnual: Math.round(income.gross),
      netMonthly: Math.round(pensionTax.net / 12),
      replacementRatePct,
    },
  };
}

/**
 * Copy of FinanceContext DEFAULT_TRANSITION (that module pulls in React). The
 * app merges a stored transition slice over it on load, so missing sale costs
 * read as the defaults rather than as NaN (which collapses the sale proceeds to
 * 0); this does the same.
 */
const DEFAULT_TRANSITION: TransitionData = {
  currentHouseValue: 4500000, agentFeePercent: 3, documentFee: 7500,
  otherSaleCosts: 0, bridgeMonths: 2, bridgeLoanRate: 6.5, nextHomeOwnershipPct: 100,
};

/**
 * The mortgage the active housing mode shows (the planned loan outside homeowner
 * mode), for the mortgage tool. `termYears`
 * prices the payment (homeowner: the term as of the balance's month);
 * `remainingMonths` is the term left at `monthKey` (loanTerm.ts). In
 * transitioning the planned loan is the Bolig page's new loan need after the
 * sale (`calcTransitionNewLoan`), not the stored `laanebelop`.
 */
function activeMortgage(blob: ExportPayload, monthKey: string) {
  const mode = blob.housingMode ?? 'first_buyer';
  const homeowner = mode === 'homeowner';
  const h = withNotifiedRate(blob.homeowner, monthKey);
  const loanRate = blob.loan?.rente ?? 5.5;
  const loanTerm = blob.loan?.nedbetalingstid ?? 25;
  const hasTerm = h?.nedbetalingstid != null;
  const plannedBalance = mode === 'transitioning' && blob.transition
    ? transitionPlan(blob, monthKey).newLoanNeeded
    : blob.loan?.laanebelop;
  return {
    balance: (homeowner ? mortgageOwed(blob, monthKey).fullBalance : plannedBalance) ?? 0,
    ratePct: homeowner ? h?.rente ?? 5.5 : loanRate,
    termYears: homeowner ? (hasTerm ? paymentTermMonths(h) / 12 : 25) : loanTerm,
    remainingMonths: homeowner ? (hasTerm ? effectiveRemainingMonths(h, monthKey) : 300) : termMonthsFromYears(loanTerm),
    loanType: homeowner ? h?.loanType : blob.loan?.loanType,
  };
}

export interface ForecastOverrides {
  years?: number;
  raisePct?: number;
  savingsPct?: number;
  returnPct?: number;
  inflationPct?: number;
}

/**
 * Net-worth forecast. Mirrors ForecastPage scenario A: each lever is the user's
 * stored assumption, else the page's data-driven seed. CPI isn't in the blob, so
 * the inflation seed is the page's 3% fallback unless overridden.
 */
export function forecast(blob: ExportPayload, overrides: ForecastOverrides = {}, monthKey = osloMonthKey()) {
  const a = blob.forecastAssumptions?.a;
  const currentGross = grossAnnualIncome(blob, monthKey);
  const sorted = [...(blob.salaries ?? [])].sort((x, y) => x.effectiveDate.localeCompare(y.effectiveDate));
  let raiseSeed = 4.5;
  if (sorted.length >= 2) {
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const [fy, fm] = first.effectiveDate.split('-').map(Number);
    const [ly, lm] = last.effectiveDate.split('-').map(Number);
    const yrs = ((ly - fy) * 12 + (lm - fm)) / 12;
    if (yrs > 0 && first.grossAnnual > 0) {
      const cagr = (Math.pow(last.grossAnnual / first.grossAnnual, 1 / yrs) - 1) * 100;
      if (Number.isFinite(cagr) && cagr > 0) raiseSeed = Math.round(cagr * 10) / 10;
    }
  }
  // Holiday pay above salary, as ForecastPage: only with real salaries.
  const fromSalaries = activeGrossAnnual(blob, monthKey) > 0;
  const startHolidaySurplus = fromSalaries ? holidaySurplus(blob, yearOf(monthKey)) : 0;
  const feriepengesatsPct = fromSalaries && (blob.region ?? 'no') === 'no'
    ? blob.employerCostConfig?.feriepengesatsPct ?? FERIEPENGER_DEFAULT_PCT
    : 0;
  const net = taxFor(blob, currentGross + startHolidaySurplus, yearOf(monthKey), true).netAnnual;
  const { view, planMonthlySaving } = budgetPlan(blob, monthKey, projectionIncome(blob, monthKey));
  const spouse = spouseWealth(blob);
  const savingsPctRaw = net > 0 ? (planMonthlySaving * 12 / net) * 100 : 0;
  const savingsSeed = Number.isFinite(savingsPctRaw) && savingsPctRaw > 0 ? Math.min(90, Math.round(savingsPctRaw)) : 25;

  const scenario = {
    raisePct: overrides.raisePct ?? a?.raisePct ?? raiseSeed,
    savingsPct: overrides.savingsPct ?? a?.savingsPct ?? savingsSeed,
    returnPct: overrides.returnPct ?? a?.returnPct ?? blob.growthReturnRate ?? 7,
    inflationPct: overrides.inflationPct ?? a?.inflationPct ?? 3,
    years: overrides.years ?? a?.years ?? 15,
    extraMonthly: a?.extraMonthly ?? 5000,
  };
  // Mirrors ForecastPage: the user's share of the mortgage and of the home.
  const owed = mortgageOwed(blob, monthKey);
  const eq = computeEquityBreakdown(blob.assets, monthKey);
  const shares = ownershipShares(blob.assets, monthKey);
  const rows = projectForecast(
    {
      currentGross,
      mortgage: forecastMortgage(owed, mortgagePlanPaydown(owed, blob.fixedExpenses ?? [], blob.savingsAllocations), interestSplit(blob, monthKey)),
      region: blob.region ?? 'no',
      customTaxRatePct: customTaxRate(blob),
      ipsAnnualContribution: blob.pension?.ipsAnnualContribution ?? 0,
      startYear: yearOf(monthKey),
      startHomeValue: myHouseValue(blob.assets, monthKey),
      homeOwnShare: shares.own,
      houseGrowthPct: blob.houseGrowthRate ?? 3,
      startShares: eq.netInvestment,
      startOtherAssets: eq.netCrypto + sumSavings(blob.assets) + blob.assets.bsu + blob.assets.bufferAccount,
      savingsSplit: savingsSplit(view.planSavings, planMonthlySaving),
      spouse,
      debts: withLinkedPayments(blob.debts ?? [], blob.fixedExpenses ?? [], blob.savingsAllocations),
      monthKey,
      startHolidaySurplus,
      feriepengesatsPct,
      jobsFor: fromSalaries ? jobGrossFor(blob.salaries ?? [], blob.jobs ?? []) : undefined,
      extraPay: fromSalaries ? jobExtraPay(blob.salaries ?? [], blob.jobs ?? [], blob.bonuses ?? [], blob.overtime ?? []) : undefined,
      companies: blob.assets.companies,
      dividends: forecastDividends(sanitizeCompanies(blob.companies), monthKey),
      foreignPension: blob.pension,
    },
    scenario,
  );
  const recorded = historyOf(blob, monthKey);
  const snaps = blob.balanceSnapshots ?? {};
  const history = Object.entries(recorded.totals)
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([month, value]) => ({
      month,
      // The month's balances count before the total, as in the app: debts filled in
      // or corrected later are only there.
      value: snaps[month]?.debts ? netWorthFromSnapshot(snaps[month]) : value,
      ...historyMarks(recorded, month),
    }));
  // The spouse the wealth tax counts, held flat; netWealth null = taken as equal to the user's.
  return { monthKey, scenario, projection: rows, ...(spouse ? { wealthTaxSpouse: spouse } : {}), netWorthHistory: history };
}

/** Both loans of a transitioning user; null for the other modes. */
/** The Bolig page's selling-mode figures (sale proceeds, bridge cost, the next home's loan). */
function transitionPlan(blob: ExportPayload, monthKey: string) {
  return calcTransitionNewLoan({ ...DEFAULT_TRANSITION, ...blob.transition }, mortgageOwed(blob, monthKey).fullBalance, {
    kjoepesum: blob.loan?.kjoepesum ?? 0, egenkapital: blob.loan?.egenkapital ?? 0,
    rente: blob.loan?.rente ?? 5.5, nedbetalingstid: blob.loan?.nedbetalingstid ?? 25, termingebyr: blob.loan?.termingebyr ?? 0,
    loanType: blob.loan?.loanType,
  }, ownershipShares(blob.assets, monthKey));
}

function transitionLoans(blob: ExportPayload, monthKey: string) {
  if (blob.housingMode !== 'transitioning') return { current: null, planned: null, sale: null };
  const c = mortgageOwed(blob, monthKey);
  const remaining = splitTermMonths(c.remainingMonths);
  const p = activeMortgage(blob, monthKey);
  const plan = transitionPlan(blob, monthKey);
  return {
    // The sale and bridge-loan inputs (edit_mortgage action update_transition) and what the page computes from them.
    sale: {
      settings: { ...DEFAULT_TRANSITION, ...blob.transition },
      agentCost: Math.round(plan.saleProceeds.agentCost),
      netSaleProceeds: Math.round(plan.saleProceeds.netProceeds),
      mySaleProceeds: Math.round(plan.mySale),
      bridgeCost: Math.round(plan.bridgeCost),
    },
    current: {
      balance: Math.round(c.fullBalance),
      myBalance: Math.round(c.balance),
      balanceAsOf: c.balanceAsOf,
      ratePct: c.ratePct,
      remainingMonths: c.remainingMonths,
      remainingTerm: { years: remaining.years, months: remaining.months },
      monthlyPayment: Math.round(calcLoanPayment(c.fullBalance, c.ratePct, c.paymentTermMonths / 12, c.loanType) + (blob.homeowner?.termingebyr ?? 0)),
    },
    planned: {
      balance: Math.round(p.balance),
      ratePct: p.ratePct,
      termYears: p.termYears,
      monthlyPayment: Math.round(calcLoanPayment(p.balance, p.ratePct, p.termYears, p.loanType) + (blob.loan?.termingebyr ?? 0)),
    },
  };
}

/** Mortgage details: amortization, payoff timeline, paydown vs plan. Mirrors BoligPage (homeowner). */
export function mortgage(blob: ExportPayload, monthKey = osloMonthKey()) {
  const housingMode = blob.housingMode ?? 'first_buyer';
  const m = activeMortgage(blob, monthKey);
  const remaining = splitTermMonths(m.remainingMonths);
  // The current loan only: the plan's mortgage paydown on the whole loan, extra
  // principal on top of the annuity, as BoligPage's schedule and payoff date.
  // Read from the live fixed expenses and allocations, whatever monthKey is.
  const planPaydown = housingMode === 'homeowner'
    ? mortgagePlanPaydown(mortgageOwed(blob, monthKey), blob.fixedExpenses ?? [], blob.savingsAllocations, { wholeLoan: true })
    : 0;
  const paydownSaved = paydownMonthsSaved(m.balance, m.ratePct, m.termYears * 12, planPaydown, m.loanType);
  const paydownRemaining = Math.max(0, m.remainingMonths - paydownSaved);
  // The contract timeline (term elapsed is against it); the payoff month follows the paydown.
  const timeline = housingMode === 'homeowner'
    ? loanTimeline(blob.homeowner?.startDate, m.remainingMonths / 12, monthKey)
    : null;
  const payoffWithPaydown = housingMode === 'homeowner' && paydownSaved > 0
    ? loanTimeline(blob.homeowner?.startDate, paydownRemaining / 12, monthKey).payoffDate
    : timeline?.payoffDate ?? null;
  const schedule = m.balance > 0 && m.termYears > 0 ? calcAmortizationSchedule(m.balance, m.ratePct, m.termYears, planPaydown, m.loanType) : [];
  const houseValue = blob.assets.houseValue;
  const monthlyFee = housingMode === 'homeowner' ? blob.homeowner?.termingebyr ?? 0 : blob.loan?.termingebyr ?? 0;
  const monthlyPayment = calcLoanPayment(m.balance, m.ratePct, m.termYears, m.loanType) + monthlyFee;
  const shares = ownershipShares(blob.assets, monthKey);
  // The rate as of monthKey: a notified rate whose month has come is the rate.
  const h = withNotifiedRate(blob.homeowner, monthKey);
  const prior = priorLoanInterestOf(blob.homeowner, Number(monthKey.slice(0, 4)));
  const status = housingMode === 'homeowner' && h
    ? calcHomeownerMortgageStatus(
        mortgageOwed(blob, monthKey).fullBalance,
        h.originalLoanAmount,
        h.rente,
        paymentTermMonths(h) / 12,
        rentefradragRatePct(),
        h.loanType,
        mortgageOwed(blob, monthKey).yearInterest,
      )
    : null;
  return {
    monthKey,
    housingMode,
    // 'current' = the homeowner's real mortgage; 'planned' = the loan being planned
    // for a purchase (first-buyer / transitioning), not a debt that exists yet.
    loanKind: housingMode === 'homeowner' ? 'current' : 'planned',
    ...(m.loanType === 'serial' ? { loanType: m.loanType } : {}),
    balance: Math.round(m.balance),
    ratePct: m.ratePct,
    // Contract term left at monthKey (counts down for the current mortgage).
    termYears: Math.round((m.remainingMonths / 12) * 100) / 100,
    remainingMonths: m.remainingMonths,
    remainingTerm: { years: remaining.years, months: remaining.months },
    // With the plan's paydown when there is one (see planPaydown), else the contract's.
    payoffMonth: housingMode === 'homeowner' ? payoffWithPaydown : null,
    // The plan's extra paydown in the schedule and payoff month (absent when none):
    // the remaining months with it, beside the contract's above.
    ...(paydownSaved > 0 ? {
      planPaydown: {
        monthly: Math.round(planPaydown),
        monthsSaved: paydownSaved,
        remainingMonths: paydownRemaining,
        remainingTerm: splitTermMonths(paydownRemaining),
        contractPayoffMonth: timeline?.payoffDate ?? null,
      },
    } : {}),
    // Balance, payment and LTV are the whole property's (as the bank sees it). The
    // ownership block is the user's share; rentefradrag follows the loan share.
    monthlyPayment: Math.round(monthlyPayment),
    ownership: {
      ownershipPct: Math.round(shares.own * 1000) / 10,
      debtSharePct: Math.round(shares.debt * 1000) / 10,
      // The full stored list (pass it back whole to edit_mortgage action set_co_owners); `active`
      // is the subset in force at monthKey.
      coOwners: blob.assets.coOwners ?? [],
      activeCoOwners: activeCoOwners(blob.assets.coOwners, monthKey),
      myHouseValue: Math.round(myHouseValue(blob.assets, monthKey)),
      myHouseDebt: Math.round(myHouseDebt(blob.assets, monthKey)),
      myMonthlyPayment: housingMode === 'homeowner' ? Math.round(monthlyPayment * shares.debt) : null,
    },
    status: status ? { ...status, annualTaxDeduction: userTaxDeduction(blob, status.annualTaxDeduction, monthKey) } : null,
    notifiedRate: h?.notifiedRate != null
      ? { ratePct: h.notifiedRate, from: h.notifiedRateFrom ?? null }
      : null,
    // The stored current-loan fields (edit_mortgage action update_mortgage), in every mode.
    currentLoan: blob.homeowner
      ? {
          accountLabel: blob.homeowner.accountLabel || null,
          originalLoanAmount: blob.homeowner.originalLoanAmount,
          balanceAsOf: blob.homeowner.currentMortgageBalanceAsOf ?? null,
          startDate: blob.homeowner.startDate ?? null,
          termingebyr: blob.homeowner.termingebyr,
          // Absent = annuity, and no earlier rate recorded.
          ...(h?.loanType ? { loanType: h.loanType } : {}),
          ...(h?.rateHistory?.length ? { rateHistory: h.rateHistory } : {}),
          ...(loanYear(blob.homeowner, blob.residences, monthKey).asksPrior ? { priorLoanInterest: prior ?? null } : {}),
        }
      : null,
    timeline,
    // Only an owned home has a value to measure against (BoligPage shows these to homeowners only).
    loanToValuePct: housingMode === 'homeowner' && houseValue > 0 ? Math.round((m.balance / houseValue) * 1000) / 10 : null,
    residence: housingMode === 'homeowner'
      ? residenceMetrics(currentResidence(blob.residences ?? []), houseValue, monthKey)
      : null,
    // Transitioning: the loan owed until the sale (`current`, the same resolver
    // the app's projections use) next to the purchase loan (`planned`, which is
    // what the top-level fields above describe in this mode).
    ...transitionLoans(blob, monthKey),
    paydownVsPlan: paydownVsPlan(blob.balanceSnapshots ?? {}),
    totalInterestRemaining: Math.round(schedule.reduce((s, y) => s + y.interestPaid, 0)),
    amortizationByYear: schedule,
  };
}

/**
 * Borrowing capacity and second-home scenarios. Mirrors BoligPage's capacity
 * (live inputs, with the user's manual overrides) and SecondHomePanel's
 * portfolio / comparison.
 */
export function housing(blob: ExportPayload, monthKey = osloMonthKey()) {
  const eq = computeEquityBreakdown(blob.assets, monthKey);
  const o = blob.capacityOverrides;
  const capacityDebt = lendingDebtTotal(blob.debts ?? []);
  const liquidEquity = Math.round(blob.assets.bsu + sumSavings(blob.assets) + blob.assets.bufferAccount + eq.netInvestment);
  const gross = grossAnnualIncome(blob, monthKey);
  const inputs = {
    grossAnnualIncome: o?.arslonn ?? gross,
    existingDebt: o?.gjeld ?? capacityDebt,
    equity: o?.egenkapital ?? liquidEquity,
    ratePct: blob.loan?.rente ?? 5.5,
    termYears: blob.loan?.nedbetalingstid ?? 25,
    overridden: { income: o?.arslonn != null, debt: o?.gjeld != null, equity: o?.egenkapital != null },
  };
  const scenarios = blob.secondHomeScenarios ?? [];
  const own = { gross, interest: fullYearMortgageInterest(blob) };
  // As the panel: the household's own balances, in Norway only.
  const household = (blob.region ?? 'no') === 'no'
    ? secondHomeHousehold(blob.assets, totalNonMortgageDebt(blob), spouseWealth(blob), monthKey, foreignTaxedWealth(blob.pension?.foreignPensions)) : null;
  return {
    monthKey,
    housingMode: blob.housingMode ?? 'first_buyer',
    borrowingCapacity: {
      inputs,
      // The stored overrides (edit_mortgage action set_capacity_overrides); null = derived from the data.
      overrides: { ...DEFAULT_CAPACITY_OVERRIDES, ...o },
      result: calcBorrowingCapacity(inputs.grossAnnualIncome, inputs.equity, inputs.existingDebt, inputs.ratePct, inputs.termYears, blob.loan?.loanType),
    },
    plannedPurchase: blob.loan ?? null,
    secondHome: {
      portfolio: calcPortfolio(scenarios, gross, portfolioExistingDebt(blob.assets.houseDebt, blob.debts ?? []), own.interest),
      scenarios: scenarios.map((s) => ({ id: s.id, name: s.name, strategy: s.strategy, summary: summarizeScenario(s, own), tax: calcScenarioTax(s, own, household) })),
    },
  };
}

/** The on-call part of your salary the pension plan leaves out, when the salary comes from the salary page (not an override). */
function ownOtpLeftOut(blob: ExportPayload, monthKey: string): number {
  return blob.employerSalaryOverride != null ? 0 : otpOnCallLeftOut(blob.salaries ?? [], blob.jobs ?? [], blob.pension ?? {}, monthKey);
}

/** Employer cost, billing rate and margin. Mirrors EmployerCostPage, incl. its solve-for mode. */
export function employerCost(blob: ExportPayload, monthKey = osloMonthKey()) {
  const costConfig = { ...DEFAULT_EMPLOYER_COST_CONFIG, ...blob.employerCostConfig };
  const billing = { ...DEFAULT_BILLING_CONFIG, ...blob.billingConfig };
  const derivedGross = activeGrossAnnual(blob, monthKey);
  const storedGross = blob.employerSalaryOverride ?? derivedGross;
  const storedRate = billing.billedHourly ?? 0;
  const otpPct = blob.pension?.otpEmployerPct ?? 5;
  const isNo = (blob.region ?? 'no') === 'no';
  const hours = calcBillableHours(billing);
  const otpLeftOut = ownOtpLeftOut(blob, monthKey);
  const gross = billing.solveFor === 'salary'
    ? calcFairGross(storedRate, hours, otpPct, costConfig, billing.targetMarginPct, isNo, taxYearNow(), isNo, otpLeftOut)
    : storedGross;
  const cost = calcEmployerCost(gross, otpPct, costConfig, isNo, taxYearNow(), isNo, otpLeftOut);
  const breakEven = calcBillingRate(cost.totalEmployerCost, billing);
  const rate = billing.solveFor === 'rate' ? breakEven.targetHourly : storedRate;
  const result = calcBilledRate(rate, hours, cost.totalEmployerCost);
  return {
    monthKey,
    solveFor: billing.solveFor,
    grossAnnual: Math.round(gross),
    salaryFromOverride: blob.employerSalaryOverride != null,
    billableHoursPerYear: hours,
    hourlyRate: Math.round(rate),
    dailyRate: Math.round(rate * Math.max(0, billing.hoursPerDay)),
    marginPct: billing.solveFor === 'margin' ? result.marginPct : billing.targetMarginPct,
    markupOverBreakEvenPct: breakEven.breakEvenHourly > 0 ? (rate / breakEven.breakEvenHourly - 1) * 100 : 0,
    fairGrossAtTargetMargin: billing.solveFor === 'margin'
      ? Math.round(calcFairGross(rate, hours, otpPct, costConfig, billing.targetMarginPct, isNo, taxYearNow(), isNo, otpLeftOut))
      : null,
    employerCost: cost,
    billing: breakEven,
    billed: result,
    config: { employerCost: costConfig, billing },
  };
}

/**
 * The settings that change a number, as the app holds them (the app's default
 * where the blob has none). What the settings and employer-cost writes of
 * edit_settings and edit_company_model change.
 */
export function settings(blob: ExportPayload, now: Wall = osloWall()) {
  return {
    region: blob.region ?? 'no',
    customTaxRatePct: customTaxRate(blob),
    automationEnabled: blob.automationEnabled ?? true,
    lang: blob.lang || 'nb',
    displayCurrency: blob.displayCurrency || 'NOK',
    nokToUsd: blob.nokToUsd ?? DEFAULT_NOK_TO_USD,
    customCurrency: blob.customCurrencyCode ? { code: blob.customCurrencyCode, rate: blob.customCurrencyRate ?? 1 } : null,
    assumptions: {
      savingsTargetPercent: blob.savingsTargetPercent ?? DEFAULT_SAVINGS_TARGET_PCT,
      growthReturnRate: blob.growthReturnRate ?? DEFAULT_GROWTH_RATES.growthReturnRate,
      houseGrowthRate: blob.houseGrowthRate ?? DEFAULT_GROWTH_RATES.houseGrowthRate,
      cashGrowthRate: blob.cashGrowthRate ?? DEFAULT_GROWTH_RATES.cashGrowthRate,
      cryptoGrowthRate: blob.cryptoGrowthRate ?? DEFAULT_GROWTH_RATES.cryptoGrowthRate,
    },
    employerCost: {
      config: { ...DEFAULT_EMPLOYER_COST_CONFIG, ...blob.employerCostConfig },
      billing: { ...DEFAULT_BILLING_CONFIG, ...blob.billingConfig },
      salaryOverride: blob.employerSalaryOverride ?? null,
    },
    forecastScenarios: { ...DEFAULT_FORECAST_ASSUMPTIONS, ...blob.forecastAssumptions },
    reminders: reminders(blob, now),
  };
}

/** Each reminder as Settings › Reminders shows it (the stored choice), and whether the bell shows it now. */
function reminders(blob: ExportPayload, now: Wall) {
  const { state, sources } = reminderInputs(blob, now);
  return reminderStatuses(state, sources, now).map((s) => {
    const stored = state.items[s.id] ?? DEFAULT_SETTINGS[s.id];
    return {
      id: s.id,
      ...stored,
      // "After payday" without a payday runs on another schedule until one is set.
      ...(s.setting.when !== stored.when ? { inForce: { when: s.setting.when, n: s.setting.n } } : {}),
      used: s.used,
      showsNow: s.due,
      snoozedUntil: state.snoozedUntil[s.id] ?? null,
    };
  });
}

/** Every balance the user types in, with its age, as the dashboard's balance check reads it (useBalanceAges). */
export function balanceAgesOf(blob: ExportPayload, monthKey = osloMonthKey()): BalanceAge[] {
  const rates = settings(blob).assumptions;
  return balanceAges(
    trackedBalances(blob.assets, { ...DEFAULT_PENSION, ...blob.pension }, blob.debts ?? [], rates),
    blob.balanceSnapshots ?? {}, blob.touched ?? {}, monthKey,
  );
}

function balanceCheck(blob: ExportPayload, monthKey: string) {
  return balanceAgesOf(blob, monthKey).map((b) => ({
    path: b.path,
    name: 'name' in b.ref ? b.ref.name : b.ref.key,
    value: b.value,
    lastSet: b.lastTouched,
    monthsOld: b.monthsOld,
    stale: b.stale,
    // What it would be now at its expected return; a suggestion, never posted.
    ...(b.stale ? { suggestedValue: growthSuggestion(b.value, b.growthPct, b.monthsOld) } : {}),
  }));
}

/** What a read says about a past month's net worth: what it `missing`, or that it is `estimated`. */
function historyMarks({ gaps, isFilled }: ReturnType<typeof historyOf>, month: string) {
  return { ...(gaps[month] ? { missing: gaps[month] } : {}), ...(isFilled(month) ? { estimated: true } : {}) };
}

/**
 * Every recorded month, newest first, as the history manager lists it: the
 * stored snapshot's source, net worth and balances (what edit_assets action set_history_month
 * edits), and the net-worth figure the app recorded that month. A month with
 * only a net-worth figure has `snapshot: null`. `missing` marks one whose net
 * worth lacks debt or an own share, and `correctedNetWorth` is a total less what
 * the user said to take out of it.
 */
function balanceHistory(blob: ExportPayload, recorded: ReturnType<typeof historyOf>) {
  const snaps = blob.balanceSnapshots ?? {};
  const nw = blob.netWorthHistory ?? {};
  const months = [...new Set([...Object.keys(snaps), ...Object.keys(nw)])].sort().reverse();
  return months.map((month) => ({
    month,
    recordedNetWorth: nw[month] ?? null,
    ...(!snaps[month] && recorded.totals[month] !== nw[month] ? { correctedNetWorth: recorded.totals[month] } : {}),
    snapshot: snaps[month] ? historyMonthSummary(snaps[month]) : null,
    ...historyMarks(recorded, month),
  }));
}

/**
 * The stored debts, with minPaymentUnknown as get_debts reads it: set on
 * a debt with no entered payment (marked, or none stored) that no linked fixed
 * expense pays, and left off every other debt.
 */
function debtsWithPaymentFlag(blob: ExportPayload, monthKey: string) {
  const debts = blob.debts ?? [];
  const unknown = new Set(
    withLinkedPayments(debts, blob.fixedExpenses ?? [], blob.savingsAllocations).filter(paymentUnknown).map((d) => d.id),
  );
  return debts.map((d) => ({
    ...(unknown.has(d.id) ? { ...d, minPaymentUnknown: true } : clearPaymentUnknown(d)),
    rateStatus: debtRateStatus(d, monthKey),
  }));
}

/** Every balance with its id, for the write tools, plus recent snapshots and wealth tax. */
export function assetsAndDebts(blob: ExportPayload, monthKey = osloMonthKey()) {
  const eq = computeEquityBreakdown(blob.assets, monthKey);
  const recorded = historyOf(blob, monthKey);
  const snapshots = Object.keys(blob.balanceSnapshots ?? {}).sort().slice(-12);
  const nonMortgageDebt = totalNonMortgageDebt(blob);
  return {
    assets: blob.assets,
    // BSU room against the annual and lifetime caps, as AssetPage shows it.
    // A used BSU is closed: no room to save in, as the Formue page shows.
    bsuRoom: blob.assets.bsuUsed ? null : bsuStatus(blob.assets.bsu, blob.balanceSnapshots ?? {}, yearOf(monthKey), blob.assets.bsuTotalDeposited),
    equityBreakdown: eq,
    netWorth: Math.round(netWorth(blob, monthKey)),
    debts: debtsWithPaymentFlag(blob, monthKey),
    mortgage: { housingMode: blob.housingMode ?? 'first_buyer', homeowner: blob.homeowner ?? null, loan: blob.loan ?? null },
    savingsTransfers: blob.savings ?? [],
    // The plan that splits the savings target (ids for the savings-allocation tools).
    savingsAllocations: blob.savingsAllocations ?? [],
    fixedExpenses: blob.fixedExpenses ?? [],
    // Formuesskatt estimate as AssetPage shows it (Norway only).
    wealthTax: (blob.region ?? 'no') === 'no'
      ? wealthTaxFor(blob.assets, nonMortgageDebt, spouseWealth(blob), taxYearNow(), monthKey, foreignTaxedWealth(blob.pension?.foreignPensions))
      : null,
    balanceCheck: balanceCheck(blob, monthKey),
    recentSnapshots: snapshots.map((m) => ({ month: m, netWorth: netWorthFromSnapshot(blob.balanceSnapshots![m]), ...historyMarks(recorded, m) })),
    history: balanceHistory(blob, recorded),
    // Account type, deposits left and the tax-free room of an aksjesparekonto (Norway only).
    portfolioAccount: (blob.region ?? 'no') === 'no' ? portfolioAccount(blob.assets, sanitizeHoldings(blob.holdings)) : null,
    // Imported positions as of the import date (not live prices); null with no import.
    holdings: holdingsSummary(blob),
  };
}

export interface TransactionQuery {
  from?: string;
  to?: string;
  category?: string;
  text?: string;
  minAmount?: number;
  maxAmount?: number;
  kind?: 'income' | 'expense';
  excludeTransfers?: boolean;
  limit?: number;
}

/** Filter transactions, newest first, with totals over every match (not just the returned page). */
export function queryTransactions(blob: ExportPayload, q: TransactionQuery) {
  const source = q.excludeTransfers === false ? blob.dailyTransactions ?? [] : nonTransferTransactions(blob);
  const text = q.text?.toLowerCase();
  const matches = source.filter((tx: DailyTransaction) => {
    // Compare at the bound's own precision, so 'YYYY-MM' and 'YYYY-MM-DD' both work inclusively.
    if (q.from && tx.date.slice(0, q.from.length) < q.from) return false;
    if (q.to && tx.date.slice(0, q.to.length) > q.to) return false;
    if (q.category && (tx.category || 'other') !== q.category) return false;
    if (q.kind && (isSpend(tx) ? 'expense' : 'income') !== q.kind) return false;
    if (q.minAmount != null && tx.amount < q.minAmount) return false;
    if (q.maxAmount != null && tx.amount > q.maxAmount) return false;
    if (text && !`${tx.description} ${tx.merchant ?? ''}`.toLowerCase().includes(text)) return false;
    return true;
  });
  matches.sort((a, b) => b.date.localeCompare(a.date));
  const byCategory: Record<string, number> = {};
  let expenses = 0;
  let income = 0;
  for (const tx of matches) {
    if (!isSpend(tx)) {
      income += tx.amount;
    } else {
      expenses += tx.amount;
      const c = tx.category || 'other';
      byCategory[c] = (byCategory[c] ?? 0) + tx.amount;
    }
  }
  const limit = q.limit ?? 100;
  return {
    count: matches.length,
    returned: Math.min(limit, matches.length),
    totalExpenses: Math.round(expenses),
    totalIncome: Math.round(income),
    expensesByCategory: Object.fromEntries(Object.entries(byCategory).map(([k, v]) => [k, Math.round(v)])),
    // Bookkeeping of the bank sync, of no use to a reader.
    transactions: matches.slice(0, limit).map(({ replacedPending: _r, ...tx }) => tx),
  };
}

// ---- company model (employer-cost page, Avansert) ---------------------------

/**
 * The company model's outside inputs, as EmployerCostPage builds them: your
 * gross from the salary system or this page's override, hours per day from the
 * billing settings, holiday pay and AGA from the cost settings.
 */
export function companyContext(blob: ExportPayload, monthKey = osloMonthKey()): CompanyContext {
  const isNo = (blob.region ?? 'no') === 'no';
  return {
    year: taxYearNow(),
    hoursPerDay: { ...DEFAULT_BILLING_CONFIG, ...blob.billingConfig }.hoursPerDay,
    ownGross: blob.employerSalaryOverride ?? activeGrossAnnual(blob, monthKey),
    ownOtpLeftOut: ownOtpLeftOut(blob, monthKey),
    otpPct: blob.pension?.otpEmployerPct ?? 5,
    costConfig: { ...DEFAULT_EMPLOYER_COST_CONFIG, ...blob.employerCostConfig },
    holidayPayInSalary: isNo,
    otpCap: isNo,
  };
}

/** The headline numbers of one model run, for current / simulated / baseline comparisons. */
function companyNumbers(model: CompanyModel, ctx: CompanyContext, levers: CompanyWhatIf) {
  const breakEven = breakEvenUtilization(model, ctx, levers);
  const r = calcCompany(model, ctx, levers);
  return {
    realCost: r.you.realCost,
    ownCost: r.you.ownCost,
    share: r.you.share,
    billableHours: r.you.billableHours,
    breakEvenRate: r.you.breakEvenRate,
    breakEvenUtilizationPct: breakEven?.utilizationPct ?? null,
    // Only when the profit ends again further up (a commission that costs more than the hour brings in).
    ...(breakEven?.maxUtilizationPct != null ? { breakEvenMaxUtilizationPct: breakEven.maxUtilizationPct } : {}),
    overheadPerBillableHour: r.overheadPerBillableHour,
    meanUtilizationPct: r.meanUtilizationPct,
    revenue: r.revenue,
    consultingRevenue: r.consultingRevenue,
    resaleRevenue: r.resaleRevenue,
    resaleCost: r.resaleCost,
    peopleCost: r.peopleCost,
    linesTotal: r.linesTotal,
    depreciation: r.depreciation,
    pool: r.pool,
    bonus: r.bonus,
    ebit: r.ebit,
    marginPct: r.marginPct,
    interest: r.interest,
    pretax: r.pretax,
    tax: r.tax,
    afterTax: r.afterTax,
    payout: r.payout,
    kept: r.kept,
    revenuePerFte: r.kpis.revenuePerFte,
    grossMarginPerFte: r.kpis.grossMarginPerFte,
  };
}
type CompanyNumbers = ReturnType<typeof companyNumbers>;

const severalRanges = (model: CompanyModel, ctx: CompanyContext): { severalRanges?: true } =>
  (breakEvenUtilization(model, ctx)?.severalRanges ? { severalRanges: true } : {});

function companyDelta(from: CompanyNumbers, to: CompanyNumbers) {
  return Object.fromEntries(Object.entries(to).map(([k, v]) => {
    const b = from[k as keyof CompanyNumbers];
    return [k, v != null && b != null ? v - b : null];
  })) as Record<keyof CompanyNumbers, number | null>;
}

/** Why ranges is null, in words for the reader; null when there are ranges. */
function rangesWhy(model: CompanyModel): string | null {
  const why = rangesUnavailable(model);
  if (why === 'noQuickSetup') return 'no quick setup: use edit_company_model action quick_setup';
  if (why === 'handEdited') return 'groups, cost lines, your own share, the bonus pool or parental leave were changed by hand after the quick setup, '
    + 'so its guesses no longer describe the model; run edit_company_model action quick_setup again (confirmReplace: true) to get ranges back';
  return null;
}

const RANGES_NOTE = 'ranges (null when rangesUnavailable says why): low / mid / high of keep, keepPct, fairGross, ceilingGross and companyPreBonusMarginPct. '
  + 'Each uncertain or dontKnow answer goes to its low and high value one at a time (dontKnow twice as wide), the swings are combined by '
  + 'root-sum-square, down and up apart; no guesses = zero width. drivers is "what matters most": the guesses sorted by how much they move '
  + 'fairGross (down <= 0, up >= 0, kr); rankedBy says "keep" when there is no fair salary and the list is sorted by keep instead.';

const MONEY_NOTE = 'money: where the revenue goes. equation is the revenue as one line (billing FTE x billed hours each x list rate x realization % = '
  + 'fromConsultants; + otherBilling by support groups + resale = revenue; costs = revenue - ebit). parts split every krone by recipient '
  + '(employees, state, suppliers, accounting = depreciation and interest, kept, owners); cost=true parts come before the operating result. '
  + 'byRecipient sums them; loss=true means the result after tax is below 0, and the parts then do not add up. owners is the dividend per owner '
  + '(afterTax: for a person, after the personal dividend tax %, before the shielding deduction); ownersUnlisted is the part no entered owner gets; shares above 100 % in total are scaled down to 100 %. '
  + 'guide is every input with a typical band (rules of thumb; salary has no band here, the page uses SSB\'s middle half), verdict '
  + '(typical/low/high/yours/law), source and the change in the operating result (after bonus) of a small step. pay is your pay today and at '
  + 'model.salaryTarget against what the client pays for you (pay = salary + holiday pay + pension; left = revenue - your cost, before shared costs). '
  + 'now.split and target.split are pay, aga and left per 100 kr the client pays for you; they add up to 100, left is negative when your cost is above '
  + 'that revenue, and all are 0 with no revenue. change.salaryPct is the target salary against today\'s in % (0 when there is no salary today).';

/** The stored company model and its full result. Mirrors CompanyModelPanel. */
export function companyModelSummary(blob: ExportPayload, monthKey = osloMonthKey()) {
  const model = sanitizeCompanyModel(blob.companyModel);
  const ctx = companyContext(blob, monthKey);
  const result = calcCompany(model, ctx);
  const now = companyNumbers(model, ctx, whatIfOf(model));
  const baseline = companyNumbers(model, ctx, NEUTRAL_LEVERS);
  const neutral = calcCompany(model, ctx, NEUTRAL_LEVERS);
  const y = youEconomics(model, ctx, result);
  const status = accountsStatus(model, ctx);
  return {
    monthKey,
    mode: model.mode,
    model,
    // What the numbers rest on: 'accounts' when the model was fitted to the stored accounts and still matches them.
    basis: status.basis,
    // The model (levers at 0) against the stored accounts: unknown without accounts, in another currency, or with no revenue.
    accountsMatch: status.match,
    // The quick setup's answers and flags ("Hurtigoppsett"), or null when it was never used.
    quick: model.quick ?? null,
    inputs: { ownGross: ctx.ownGross, salaryFromOverride: blob.employerSalaryOverride != null, hoursPerDay: ctx.hoursPerDay, year: ctx.year },
    result,
    breakEvenUtilization: breakEvenUtilization(model, ctx),
    summary: now,
    // What the company earns on you (the page's top card), with the current levers.
    forYou: {
      revenue: y.revenue,
      keep: y.keep,
      keepPct: y.keepPct,
      fairGross: y.fairGross,
      ceilingGross: y.ceilingGross,
      salarySharePct: y.salarySharePct,
      companySalarySharePct: y.companySalarySharePct,
      raise: y.raise,
      targetMarginPct: y.targetMarginPct,
      targetIsCompanyPreBonus: y.targetIsCompany,
      targetClampedToZero: y.targetClamped,
      companyPreBonusMarginPct: y.companyPreBonusMarginPct,
    },
    // Ranges from the quick setup's guesses, and the guesses ranked by how much they move the fair salary.
    ranges: companyRanges(model, ctx),
    rangesUnavailable: rangesWhy(model),
    // The ready scenarios of "Hva om" with the operating result of each, and the one that is on (null: levers of your own).
    scenario: activeScenario(model),
    scenarios: companyScenarios(model, ctx).map((s) => {
      if (s.key !== 'clientLoss') return s;
      const { active: _active, ...clientLoss } = model.clientLoss ?? DEFAULT_CLIENT_LOSS;
      return { ...s, clientLoss, ...(model.clientLoss ? {} : { exampleFields: true }) };
    }),
    // The levers at 0, no client loss and no new hire: the groups as saved. Delta is now minus baseline.
    vsBaseline: { baseline, delta: companyDelta(baseline, now) },
    // "Ny ansettelse", when it is on.
    ...(model.hire?.active ? { hire: companyHireSummary(model, ctx) } : {}),
    // Where the money goes, the guess guide and your pay against what you bring in (the page's money blocks).
    money: {
      equation: revenueEquation(result),
      ...companyFlow(model, ctx, result),
      guide: guessGuide(model, ctx),
      pay: payComparison(model, ctx, neutral),
    },
    notes: 'tax is an estimate: max(0, EBIT - net finance) x corporate tax %; payout = max(0, afterTax) x payoutPct; kept = afterTax - payout. '
      + 'revenue = consultingRevenue + resaleRevenue (resold subcontractors: cost x (1 + mark-up)); resale cost and depreciation are costs before bonus. '
      + 'share = overhead pool / delivery FTE; realCost = ownCost + share. '
      + 'forYou: keep = your revenue (billable hours x rate x realization) - realCost; fairGross = the gross where keepPct = targetMarginPct '
      + '(default: the consulting margin before bonus, without resale and depreciation); ceilingGross = the gross where keep = 0; null = no solution. salarySharePct = gross / your revenue; '
      + 'companySalarySharePct = delivery salaries / delivery revenue. raise = employer cost of +100 000 kr gross and the bonus pool drop. '
      + RANGES_NOTE + ' ' + MONEY_NOTE,
  };
}

/**
 * get_company_model's market: the SSB median for your occupation and the same
 * moved to the model year (MARKET_WAGE_GROWTH_PCT a year), or null when the
 * app had no usable answer.
 */
export function companyMarket(code: string, raw: unknown, modelYear: number) {
  const m = marketWage(raw, modelYear);
  return m ? { code, year: m.year, median: m.median, projected: m.projected.median } : null;
}

export type CompanyGroupPatch = { id?: string; remove?: boolean } & CompanyGroupFields;
export type CompanyCostLinePatch = { id?: string; remove?: boolean } & CompanyCostLineFields;
/** The page's block "Penger på konto": the model's year month by month, with the scenario that is on, and the baseline beside it. */
export function companyCashSummary(blob: ExportPayload, monthKey = osloMonthKey()) {
  const model = sanitizeCompanyModel(blob.companyModel);
  const ctx = companyContext(blob, monthKey);
  const { opening, months, monthlyCosts, goal, missing, ...cash } = companyCash(model, ctx);
  const baseline = companyCash(model, ctx, NEUTRAL_LEVERS);
  const hired = hireInUse(model.hire, model.groups, ctx.year);
  const other = openingOfOtherYear(model, ctx.year);
  const openingYear = other ? undefined : model.cash?.openingYear;
  return {
    year: ctx.year,
    scenario: activeScenario(model),
    ...(hired ? { hire: { ...hired.hire, note: 'This new hire is in the months; view model hire has what it gives. change is then not kept + depreciation: its holiday pay, bonus and tax are paid the year after.' } } : {}),
    fields: { ...cashFieldsOf(model, ctx.year), ...(openingYear !== undefined ? { openingYear } : {}) },
    // The fields nobody has set: they are at the default.
    defaultFields: CASH_KEYS.filter((k) => model.cash?.[k] === undefined || (k === 'opening' && other !== null)),
    // Money entered for another 1 January: kept, not used.
    ...(other ? { openingOtherYear: { ...other, note: `The stored opening is for 1 January ${other.year}, so it is not used and the account starts at 0. Ask the user for the money in the bank on 1 January ${ctx.year}, and set cash.opening.` } } : {}),
    opening,
    ...cash,
    monthlyCosts: Math.round(monthlyCosts),
    goal: Math.round(goal),
    missing: Math.round(missing),
    baseline: { lowest: baseline.lowest, change: baseline.change },
    dueDates: cashDueDates(ctx.year),
    months,
    notes: 'kr, whole. The year before counts as the baseline, so what was unpaid on 1 January (clients, VAT, employer tax, holiday pay, bonus, tax, dividend) comes from it; with no scenario change = kept + depreciation. '
      + `Estimates: all sales have 25 % VAT, ${VAT_COST_SHARE_PCT} % of other costs have VAT, holiday is 3 weeks in July, 1 in August and 1 in December, NAV refunds the month after. `
      + 'salary has the pension and the tax withheld; commission is paid the month after the work. vat below 0 is money back. owed is what clients owe at the end of the month. '
      + 'lowestInMonths = lowest balance / monthlyCosts; goal = bufferMonths x monthlyCosts; missing = what it takes to hold the goal. An overdraft and its interest are not included.',
  };
}

/** "Ny ansettelse" as the page shows it, or why it does not count. For a hire that is on. */
function companyHireSummary(model: CompanyModel, ctx: CompanyContext) {
  const r = companyHireResult(model, ctx);
  if (!r) {
    const problem = hireProblem(model.hire, model.groups, ctx.year);
    return {
      inUse: false,
      why: problem === 'year' ? `The hire is for ${model.hire?.year} and the model shows ${ctx.year}, so it is in no figure. If they work there now, raise the group's count; to plan a new one, set it again.`
        : problem === 'group' ? `The group "${model.hire?.groupId}" is no delivery group in the model, so the hire is in no figure. Set another groupId.`
          : 'count is 0, so the hire changes nothing.',
    };
  }
  return {
    inUse: true,
    outlay: r.outlay,
    payBack: r.payBack,
    ebit: { withHire: r.ebit, without: r.ebitWithout, change: r.change },
    nextYear: r.nextYear,
    lowestBalance: { withHire: companyCash(model, ctx).lowest, without: companyCash(model, ctx, { ...whatIfOf(model), hire: undefined }).lowest },
    notes: 'An estimate for the people in model.hire: pay (or commission) from the first day, the group\'s pay, rate and billable share, billing that rises evenly from 0 to full in rampMonths, and onceEach kr per person in the first month. '
      + 'It is in every result but scenarios, vsBaseline.baseline, accountsMatch, money.guide and money.pay. In result it is the group __hire (count = FTE over the year) and the cost line __hire-once; neither is a stored row. '
      + 'outlay = the most the company has paid out on them, before bonus and tax (null: never below 0); payBack = the first month from which they have paid for themselves, `after` months from the start (null: not in 36 months); '
      + 'nextYear = what they give in the year after, before bonus. After December the same figures go on, without a client loss. Their holiday pay, bonus and tax are paid the year after, so this year\'s bank balance does not have them. '
      + 'A guaranteed pay for people on commission is not included.',
  };
}

export interface CompanySimulation {
  /** As edit_company_model_rows action set_new_hire would set it. */
  hire?: CompanyHireFields;
  levers?: Partial<CompanyLevers>;
  /** As in edit_company_model: a ready scenario (its levers first, then `levers`), and the fields of "clientLoss". */
  scenario?: CompanyScenarioKey;
  clientLoss?: CompanySettingsFields['clientLoss'];
  /** Subcontractors billed on to clients; null = none. */
  resale?: { cost?: number; markupPct?: number } | null;
  depreciation?: number | null;
  financeNet?: number | null;
  payoutPct?: number | null;
  groups?: CompanyGroupPatch[];
  costs?: CompanyCostLinePatch[];
}

/**
 * The company model with lever values and group / cost-line patches applied,
 * through the same builders and sanitizer the write tools use. Saves nothing.
 * A patch without id adds a row (id `sim-group-N` / `sim-cost-N`, N its place
 * in the list), with id and remove=true (and nothing else) removes it, and with
 * id and fields changes it.
 */
export function simulateCompany(blob: ExportPayload, sim: CompanySimulation, monthKey = osloMonthKey()) {
  const ctx = companyContext(blob, monthKey);
  const current = sanitizeCompanyModel(blob.companyModel);
  // A scratch blob: the builders touch only companyModel.
  const scratch = { companyModel: structuredClone(current) } as ExportPayload;
  const noFieldsOnRemove = (fields: object, what: string) => {
    if (Object.values(fields).some((v) => v !== undefined)) {
      throw new Error(`a ${what} patch with remove=true takes only the id`);
    }
  };
  // A change or remove targets a stored row only, never a row added in this call.
  const stored = (rows: { id: string }[], id: string, what: string) => {
    if (!rows.some((r) => r.id === id)) throw new Error(`no company ${what} with id "${id}"`);
  };
  (sim.groups ?? []).forEach(({ id, remove, ...fields }, i) => {
    if (id) stored(current.groups, id, 'group');
    if (remove) {
      if (!id) throw new Error('remove needs the id of the group');
      noFieldsOnRemove(fields, 'group');
      deleteCompanyGroup(scratch, { id });
    } else {
      upsertCompanyGroup(scratch, { id: id ?? `sim-group-${i + 1}`, create: !id, ...fields }, ctx);
    }
  });
  (sim.costs ?? []).forEach(({ id, remove, ...fields }, i) => {
    if (id) stored(current.costs, id, 'cost line');
    if (remove) {
      if (!id) throw new Error('remove needs the id of the cost line');
      noFieldsOnRemove(fields, 'cost line');
      deleteCompanyCostLine(scratch, { id });
    } else {
      upsertCompanyCostLine(scratch, { id: id ?? `sim-cost-${i + 1}`, create: !id, ...fields });
    }
  });
  const { levers, scenario, clientLoss } = sim;
  if (levers || scenario || clientLoss !== undefined) updateCompanySettings(scratch, { levers, scenario, clientLoss });
  if (sim.hire) setCompanyHire(scratch, sim.hire);
  const money = { resale: sim.resale, depreciation: sim.depreciation, financeNet: sim.financeNet, payoutPct: sim.payoutPct };
  if (Object.values(money).some((v) => v !== undefined)) updateCompanySettings(scratch, money);
  const simulated = sanitizeCompanyModel(scratch.companyModel);
  const [cashBefore, cashAfter] = [current, simulated].map((m) => companyCash(m, ctx).lowest);
  const before = companyNumbers(current, ctx, whatIfOf(current));
  const after = companyNumbers(simulated, ctx, whatIfOf(simulated));
  return {
    monthKey,
    saved: false,
    // severalRanges as in get_company_model's breakEvenUtilization: only when true, and not a number, so not in delta.
    current: { ...before, ...severalRanges(current, ctx), lowestBalance: cashBefore.balance, lowestBalanceMonth: cashBefore.month },
    simulated: { ...after, ...severalRanges(simulated, ctx), lowestBalance: cashAfter.balance, lowestBalanceMonth: cashAfter.month },
    delta: { ...companyDelta(before, after), lowestBalance: cashAfter.balance - cashBefore.balance },
    ranges: {
      current: companyRanges(current, ctx),
      simulated: companyRanges(simulated, ctx),
      currentUnavailable: rangesWhy(current),
      simulatedUnavailable: rangesWhy(simulated),
    },
    notes: RANGES_NOTE,
    ...(simulated.hire?.active ? { hire: companyHireSummary(simulated, ctx) } : {}),
    simulatedModel: simulated,
  };
}
