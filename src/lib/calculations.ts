import { calcWealthTax, type Region, type SpouseWealth } from './norwegianTax';
import type { LoanData, TransitionData } from '../context/FinanceContext';
import { loanMonths } from './loanTerm';
import { mySaleProceeds } from './ownership';
import { readCompaniesSummary, type CompaniesSummary } from './company/companies';

export function calcMonthlyPayment(principal: number, annualRate: number, years: number): number {
  const monthlyRate = annualRate / 100 / 12;
  // Rounded so a years+months term (24.25) prices exactly 291 payments.
  const n = Math.round(years * 12);
  if (n <= 0) return 0; // guard: a 0/negative term has no payment schedule (avoids Infinity/NaN)
  if (monthlyRate === 0) return principal / n;
  const payment = principal * monthlyRate / (1 - Math.pow(1 + monthlyRate, -n));
  // A subnormal rate can round (1 + monthlyRate) back to 1, underflowing the
  // denominator to 0 (→ NaN/Infinity). At that point the loan is effectively
  // interest-free, so fall back to the straight-line payment.
  return Number.isFinite(payment) ? payment : principal / n;
}

/** How a loan is paid down. 'annuity' (annuitetslån): the same payment each
 *  month. 'serial' (serielån): the same principal each month, so the payment
 *  falls with the interest. Absent on stored data means annuity. */
export type LoanType = 'annuity' | 'serial';

/** The next monthly payment on a loan of either type (`calcMonthlyPayment` for
 *  an annuity). A serial loan's is its highest: each later one is lower. */
export function calcLoanPayment(principal: number, annualRate: number, years: number, loanType?: LoanType): number {
  if (loanType !== 'serial') return calcMonthlyPayment(principal, annualRate, years);
  const n = loanMonths(years, 'serial');
  return n > 0 ? principal / n + principal * (annualRate / 100 / 12) : 0;
}

// Norwegian mortgage-lending limits (utlånsforskriften):
//  • debt ≤ 5× gross annual income (minus existing debt), and
//  • equity ≥ 10% of the purchase price (i.e. LTV ≤ 90%) — the floor since Jan 2025.
// The affordable price is the lower of the two caps. We also surface the monthly
// payment stress-tested at +3pp, the servicing check the same rules require.
export const MAX_DEBT_TO_INCOME = 5;
export const MIN_EQUITY_SHARE = 0.10; // 10% equity → 90% LTV
export const STRESS_TEST_ADD_PCT = 3; // +3 percentage points

export interface BorrowingCapacity {
  maxDebt: number;            // 5× income − existing debt (debt-to-income cap), floored at 0
  maxPriceFromDebt: number;   // maxDebt + equity
  maxPriceFromLtv: number;    // equity / 0.10 (the 10%-equity / 90%-LTV cap)
  maxPrice: number;           // the binding (lower) of the two
  ltvBound: boolean;          // true when the equity cap binds rather than the income cap
  debtAtMaxPrice: number;     // actual mortgage needed at maxPrice (maxPrice − equity)
  stressRatePct: number;      // mortgageRate + 3pp
  stressedMonthlyPayment: number; // monthly payment on debtAtMaxPrice at the stress rate
}

export function calcBorrowingCapacity(
  grossAnnualIncome: number,
  equity: number,
  existingDebt: number,
  mortgageRatePct: number,
  termYears: number,
  loanType?: LoanType,
): BorrowingCapacity {
  const income = Math.max(0, grossAnnualIncome);
  const eq = Math.max(0, equity);
  const maxDebt = Math.max(0, MAX_DEBT_TO_INCOME * income - Math.max(0, existingDebt));
  const maxPriceFromDebt = maxDebt + eq;
  const maxPriceFromLtv = eq / MIN_EQUITY_SHARE; // eq must be ≥ 10% of price
  const maxPrice = Math.min(maxPriceFromDebt, maxPriceFromLtv);
  const ltvBound = maxPriceFromLtv < maxPriceFromDebt;
  const debtAtMaxPrice = Math.max(0, maxPrice - eq);
  const stressRatePct = mortgageRatePct + STRESS_TEST_ADD_PCT;
  const stressedMonthlyPayment = calcLoanPayment(debtAtMaxPrice, stressRatePct, termYears, loanType);
  return {
    maxDebt, maxPriceFromDebt, maxPriceFromLtv, maxPrice, ltvBound,
    debtAtMaxPrice, stressRatePct, stressedMonthlyPayment,
  };
}

export interface AmortizationYear {
  year: number;
  annualPayment: number;
  principalPaid: number;
  interestPaid: number;
  balance: number;
}

/**
 * The loan's year-by-year schedule, worked out month by month. A serial loan
 * (`loanType`) pays the same principal every month; the default is the annuity. `extraMonthly` is extra principal paid
 * each month on top of that (a plan's mortgage paydown,
 * `mortgagePlanPaydown`): the payment stays the one priced on `principal` and
 * `years` (a serial loan's fixed principal too), so the extra clears the loan early and the interest falls with the
 * balance. 0 (the default) gives the plain loan.
 */
export function calcAmortizationSchedule(
  principal: number,
  annualRate: number,
  years: number,
  extraMonthly = 0,
  loanType?: LoanType,
  /** Payments in the first row, 0 to 12: fewer than 12 makes the later rows calendar years. */
  firstYearMonths = 12,
): AmortizationYear[] {
  const monthlyRate = annualRate / 100 / 12;
  const monthlyPayment = calcMonthlyPayment(principal, annualRate, years);
  const schedule: AmortizationYear[] = [];
  let balance = principal;
  // Loop the term in months so a fractional-year term (12.25) runs all 147
  // payments; the last year row is then a partial year.
  const n = loanMonths(years, loanType);
  const extra = Number.isFinite(extraMonthly) && extraMonthly > 0 ? extraMonthly : 0;
  const serial = loanType === 'serial';

  for (let y = 1, paid = 0; paid < n; y++) {
    let yearPrincipal = 0;
    let yearInterest = 0;
    for (const end = Math.min(n, (y - 1) * 12 + firstYearMonths); paid < end; paid++) {
      if (balance < 0.01) break;
      const interest = balance * monthlyRate;
      const principalPaid = Math.min((serial ? principal / n : monthlyPayment - interest) + extra, balance);
      yearInterest += interest;
      yearPrincipal += principalPaid;
      balance -= principalPaid;
    }
    balance = Math.max(0, balance);
    schedule.push({
      year: y,
      // Sum of the year's actual payments, not monthlyPayment × 12 — the payoff
      // year has fewer than 12 payments, so a flat ×12 overstates its total.
      annualPayment: yearPrincipal + yearInterest,
      principalPaid: yearPrincipal,
      interestPaid: yearInterest,
      balance,
    });
    if (balance < 0.01) break;
  }
  return schedule;
}

export type ConservativeReason = 'shortfall' | 'volatility' | null;

export interface BudgetRecommendation {
  recommendedSpending: number;
  recommendedInvestment: number;
  conservativeMode: boolean;
  /** Which trigger put us in conservative mode (null when not active). */
  conservativeReason: ConservativeReason;
  /**
   * Conservative advisory target for investment: in conservative mode, enough to
   * reach `CONSERVATIVE_FLOOR_RATIO` of the residual. Equals
   * recommendedInvestment once the plan already clears the floor (which is how
   * the advisory switches itself off). Purely advisory — it never overrides the plan.
   */
  suggestedInvestment: number;
}

/**
 * Conservative mode asks for at least this share of the residual to be set aside
 * when income is shaky.
 *
 * This is an ABSOLUTE floor, deliberately. It used to be the user's own target
 * plus 10pp, which meant accepting the suggestion raised the target, which
 * re-suggested another 10pp above *that* — the advisory ratcheted upward every
 * time it was followed and could never be satisfied. Anchoring it to a fixed
 * share makes accepting it resolve it. 30% keeps the original behaviour for the
 * 20% default target, which previously suggested exactly this.
 */
export const CONSERVATIVE_FLOOR_RATIO = 0.30;

/**
 * The typical month of `series` for the budget's warnings: the mean of its
 * normal months, and how much they vary (standard deviation over the mean, 0
 * when the mean is not positive). In Norway every steady salary pays more in
 * June (holiday pay, no trekk) and December (half trekk), so those two months
 * are left out there: they are expected, not irregular income, and must not
 * make a normal month look like a shortfall.
 */
export function typicalIncome(series: { month: string; value: number }[], region: string): { mean: number; volatility: number } {
  const values = (region === 'no' ? series.filter((p) => !/-(06|12)$/.test(p.month)) : series)
    .map((p) => p.value)
    .filter((v) => Number.isFinite(v));
  if (values.length === 0) return { mean: 0, volatility: 0 };
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (mean <= 0) return { mean, volatility: 0 };
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return { mean, volatility: Math.sqrt(variance) / mean };
}

/**
 * Split the month into what to spend and what still to set aside.
 *
 * `savingsContributions` is the slice of `totalFixedExpenses` that is an
 * automated move into savings rather than consumption (see
 * `savingsContributionTotal`). It matters because saving is NOT an expense:
 * budgeting the target off `income − everything` made acting on the advice
 * shrink the very base the next target was computed from, so each accepted
 * recommendation produced a new, smaller one and the number could never be
 * satisfied — the same ratcheting failure documented on CONSERVATIVE_FLOOR_RATIO
 * above, and the reason that floor is absolute.
 *
 * So the base is income minus CONSUMPTION only, the target is a share of that
 * base (a stable total), and `recommendedInvestment` reports what is still
 * unallocated after the automations already running. Automate the whole target
 * and it converges to 0 instead of regenerating.
 *
 * The plan's own loan paydowns (`planPaydownTotal`) are passed in
 * `savingsContributions` too: extra principal is saving, so it fills part of
 * the target rather than shrinking the base the target is a share of.
 *
 * `savingsContributions` defaults to 0, which reproduces the previous behaviour
 * exactly for callers that do not track it.
 */
export function calcRecommendations(
  effectiveIncome: number,
  averageIncome: number,
  totalFixedExpenses: number,
  volatility: number,
  savingsTargetPercent: number = 20,
  savingsContributions: number = 0,
): BudgetRecommendation {
  const spendFixed = Math.max(0, totalFixedExpenses - savingsContributions);
  // Income left after the real bills — the pool that is split into saving and spending.
  const base = effectiveIncome - spendFixed;
  const shortfall = averageIncome > 0 ? (averageIncome - effectiveIncome) / averageIncome : 0;
  // Shortfall takes priority when both triggers fire, since it's the more concrete signal.
  const conservativeReason: ConservativeReason =
    shortfall > 0.10 ? 'shortfall' : volatility > 0.15 ? 'volatility' : null;
  const conservativeMode = conservativeReason !== null;
  if (base <= 0) return { recommendedSpending: 0, recommendedInvestment: 0, conservativeMode: true, conservativeReason, suggestedInvestment: 0 };
  // The plan follows the user's chosen savings target exactly — manual edits stick.
  const investRatio = savingsTargetPercent / 100;
  // Conservative mode only *suggests* reaching the floor; it never overrides the plan.
  const suggestedRatio = conservativeMode
    ? Math.min(0.95, Math.max(investRatio, CONSERVATIVE_FLOOR_RATIO))
    : investRatio;
  const targetTotal = base * investRatio;
  // Already saving more than the target? Then that larger amount is what actually
  // leaves the pool, so spending must reflect it rather than the unmet target.
  const setAside = Math.max(targetTotal, savingsContributions);
  return {
    recommendedSpending: Math.round(Math.max(0, base - setAside)),
    recommendedInvestment: Math.round(Math.max(0, targetTotal - savingsContributions)),
    conservativeMode,
    conservativeReason,
    suggestedInvestment: Math.round(Math.max(0, base * suggestedRatio - savingsContributions)),
  };
}

/**
 * The month's planned CASH saving: what already moves automatically
 * (`planContributions`) plus whatever of the target is still unallocated.
 * `consumption` is the fixed expenses alone, without the savings transfers.
 * Income stability only drives the conservative *suggestion*, never the plan,
 * so no income history is needed here.
 *
 * `planPaydown` is the plan's own loan paydowns (`planPaydownTotal`), a part of
 * `consumption`. They are saving, so they fill part of the target, but they are
 * left out of the result: a projection amortizes the loan with them, and adding
 * them to its cash too would count them twice.
 */
export function planMonthlySavingFor(
  income: number,
  consumption: number,
  planContributions: number,
  savingsTargetPercent: number,
  planPaydown: number = 0,
): number {
  const r = calcRecommendations(income, income, consumption + planContributions, 0, savingsTargetPercent,
    planContributions + planPaydown);
  return planContributions + Math.max(0, r.recommendedInvestment);
}

export type EmergencyFundStatus = 'low' | 'adequate' | 'strong';

export interface EmergencyFundResult {
  monthsCovered: number;       // buffer ÷ monthly essential expenses (Infinity if no expenses)
  minMonths: number;           // lower bound of the recommended band
  targetMonths: number;        // upper bound of the recommended band
  status: EmergencyFundStatus;
  shortfallToMin: number;      // kr still needed to reach minMonths (0 if already there)
}

/**
 * Emergency-fund adequacy: how many months of essential (fixed) expenses the
 * buffer account covers, against the conventional 3–6 month band.
 *
 * monthlyEssentialExpenses == 0 ⇒ no expenses to cover, so coverage is Infinity
 * and the fund counts as 'strong' (callers should special-case the display).
 */
export function calcEmergencyFundStatus(
  bufferAccount: number,
  monthlyEssentialExpenses: number,
  minMonths: number = 3,
  targetMonths: number = 6
): EmergencyFundResult {
  if (monthlyEssentialExpenses <= 0) {
    return { monthsCovered: Infinity, minMonths, targetMonths, status: 'strong', shortfallToMin: 0 };
  }
  const monthsCovered = bufferAccount / monthlyEssentialExpenses;
  const status: EmergencyFundStatus =
    monthsCovered >= targetMonths ? 'strong' : monthsCovered >= minMonths ? 'adequate' : 'low';
  const shortfallToMin = Math.max(0, minMonths * monthlyEssentialExpenses - bufferAccount);
  return { monthsCovered, minMonths, targetMonths, status, shortfallToMin };
}

export interface BufferRecommendation {
  /** 'build' while below the minimum band; 'maintain' once at/above it. */
  action: 'build' | 'maintain';
  /** Monthly set-aside that closes the shortfall over `horizonMonths`, rounded up
   *  to a whole 100 kr. 0 when nothing is needed. This is the figure to route to
   *  the buffer account as a monthly fixed expense. */
  suggestedMonthly: number;
  horizonMonths: number;
}

/**
 * Turn an emergency-fund status into one actionable number: the monthly amount
 * that would close the gap to the minimum band over `horizonMonths`. Rounds up to
 * a clean 100 kr so the reserve reaches the minimum within the horizon rather than
 * a hair under. Returns 'maintain' (0) once the buffer is already at/above min.
 */
export function bufferRecommendation(ef: EmergencyFundResult, horizonMonths: number = 12): BufferRecommendation {
  const months = Math.max(1, horizonMonths);
  if (!(ef.shortfallToMin > 0)) return { action: 'maintain', suggestedMonthly: 0, horizonMonths: months };
  const suggestedMonthly = Math.ceil(ef.shortfallToMin / months / 100) * 100;
  return { action: 'build', suggestedMonthly, horizonMonths: months };
}

export type DebtToIncomeStatus = 'healthy' | 'moderate' | 'high';

export interface DebtToIncomeResult {
  ratio: number;               // total debt ÷ gross annual income (0 if no income)
  cap: number;                 // regulatory ceiling (Norway: 5×)
  status: DebtToIncomeStatus;
  borrowingHeadroom: number;   // additional debt allowed before hitting the cap (≥0)
}

/**
 * Debt-to-income ratio against Norway's lending rule, which caps total debt at
 * 5× gross annual income. Below 3× is comfortable, 3×–cap is moderate, above
 * the cap means no further borrowing is permitted under the rule.
 *
 * grossAnnualIncome == 0 ⇒ ratio is undefined; we report 0 and no headroom so
 * callers can show an "add salary" placeholder instead of a misleading number.
 */
export function calcDebtToIncome(
  totalDebt: number,
  grossAnnualIncome: number,
  cap: number = 5
): DebtToIncomeResult {
  if (grossAnnualIncome <= 0) {
    return { ratio: 0, cap, status: 'healthy', borrowingHeadroom: 0 };
  }
  const ratio = totalDebt / grossAnnualIncome;
  const status: DebtToIncomeStatus = ratio > cap ? 'high' : ratio >= 3 ? 'moderate' : 'healthy';
  const borrowingHeadroom = Math.max(0, cap * grossAnnualIncome - totalDebt);
  return { ratio, cap, status, borrowingHeadroom };
}

export interface SaleProceeds {
  agentCost: number;
  netProceeds: number;
}

export function calcNetSaleProceeds(
  salePrice: number,
  mortgageBalance: number,
  agentFeePercent: number,
  documentFee: number,
  otherCosts: number
): SaleProceeds {
  const agentCost = (salePrice * agentFeePercent) / 100;
  const netProceeds = salePrice - mortgageBalance - agentCost - documentFee - otherCosts;
  return { agentCost, netProceeds };
}

export function calcBridgeLoanCost(
  bridgeAmount: number,
  bridgeLoanRate: number,
  bridgeMonths: number
): number {
  return bridgeAmount * (bridgeLoanRate / 100 / 12) * bridgeMonths;
}

/**
 * A transitioning user's sale and next purchase: the user's share of the sale
 * plus the equity set aside, and the new loan the purchase still needs ("Nytt
 * lånebehov" on the Bolig page; also the MCP's planned loan in this mode).
 * A next home bought with others (`nextHomeOwnershipPct` < 100) is financed
 * per buyer: the user's equity goes into their share of the price, and the new
 * loan and payment are the user's own. Absent or non-finite = 100 %.
 */
export function calcTransitionNewLoan(
  transition: Pick<TransitionData, 'currentHouseValue' | 'agentFeePercent'
    | 'documentFee' | 'otherSaleCosts' | 'bridgeLoanRate' | 'bridgeMonths' | 'nextHomeOwnershipPct'>,
  /** The whole mortgage on the home being sold (`assets.houseDebt`). */
  mortgageBalance: number,
  loan: Pick<LoanData, 'kjoepesum' | 'egenkapital' | 'rente' | 'nedbetalingstid' | 'termingebyr' | 'loanType'>,
  shares: { own: number; debt: number },
) {
  const saleProceeds = calcNetSaleProceeds(
    transition.currentHouseValue,
    mortgageBalance,
    transition.agentFeePercent,
    transition.documentFee,
    transition.otherSaleCosts,
  );
  const bridgeCost = calcBridgeLoanCost(mortgageBalance, transition.bridgeLoanRate, transition.bridgeMonths);
  const mySale = mySaleProceeds(saleProceeds.netProceeds, mortgageBalance, shares);
  const equityFromSale = Math.max(0, mySale);
  const totalEquityNew = equityFromSale + loan.egenkapital;
  const pct = transition.nextHomeOwnershipPct;
  const nextHomeShare = typeof pct === 'number' && Number.isFinite(pct) ? Math.min(1, Math.max(0, pct / 100)) : 1;
  const myPurchasePrice = loan.kjoepesum * nextHomeShare;
  const newLoanNeeded = Math.max(0, myPurchasePrice - totalEquityNew);
  const newMonthlyPayment = calcLoanPayment(newLoanNeeded, loan.rente, loan.nedbetalingstid, loan.loanType) + loan.termingebyr;
  const totalTransactionCosts = saleProceeds.agentCost + transition.documentFee + transition.otherSaleCosts + bridgeCost;
  return {
    saleProceeds, bridgeCost, mySale, equityFromSale, totalEquityNew, nextHomeShare, myPurchasePrice,
    newLoanNeeded, newMonthlyPayment, totalTransactionCosts,
  };
}

export interface HomeownerStatus {
  monthlyPaymentCalc: number;
  monthlyInterest: number;
  monthlyPrincipal: number;
  annualTaxDeduction: number;
  /** Share of the ORIGINAL loan already repaid, as a percent (not home equity). */
  originalLoanRepaidPercent: number;
}

export function calcHomeownerMortgageStatus(
  currentBalance: number,
  originalLoan: number,
  annualRate: number,
  yearsRemaining: number,
  skattefradragssats: number,
  loanType?: LoanType,
  /** The year's interest when it is known better than the first 12 months from
   *  now (`CurrentMortgage.yearInterest`: January to December). */
  yearInterest?: number,
): HomeownerStatus {
  const monthlyRate = annualRate / 100 / 12;
  const monthlyPaymentCalc = calcLoanPayment(currentBalance, annualRate, yearsRemaining, loanType);
  const monthlyInterest = currentBalance * monthlyRate;
  const monthlyPrincipal = monthlyPaymentCalc - monthlyInterest;
  // Tax deduction is based on the FIRST year's real interest (summed over the
  // amortizing 12 months), not month-1 interest extrapolated flat — the balance
  // (and thus interest) falls every month, so flat×12 overstates it.
  const yearOneInterest = yearInterest
    ?? calcAmortizationSchedule(currentBalance, annualRate, yearsRemaining, 0, loanType)[0]?.interestPaid
    ?? monthlyInterest * 12;
  const annualTaxDeduction = yearOneInterest * (skattefradragssats / 100);
  const originalLoanRepaidPercent =
    originalLoan > 0
      ? Math.max(0, ((originalLoan - currentBalance) / originalLoan) * 100)
      : 0;
  return { monthlyPaymentCalc, monthlyInterest, monthlyPrincipal, annualTaxDeduction, originalLoanRepaidPercent };
}

export interface BucketAmounts {
  stocks: number;
  crypto: number;
  cash: number;
  house: number;
  /** The user's companies (`assets.companies`): held flat (their own results are
   *  not projected) and counted in the wealth tax at formuesverdi. */
  companies?: CompaniesSummary;
}

export interface BucketRates {
  stocks: number;
  crypto: number;
  cash: number;
  house: number;
}

export interface BucketProjectionPoint {
  year: number;
  stocks: number;
  crypto: number;
  cash: number;
  house: number;
  /** The companies' value, flat over the years (0 without companies). */
  companies: number;
  /** Non-mortgage debt remaining that year (0 unless `debtByYear` is passed). */
  debt: number;
  /** Estimated formuesskatt assessed that year (0 unless a wealth-tax config is
   *  passed or the household stays under the bunnfradrag). The tax is paid out of
   *  the liquid buckets, so it also drags `total` down in later years. */
  wealthTax: number;
  total: number;
}

/** Optional wealth-tax (formuesskatt) drag for `calcNetWorthProjectionByBucket`. */
export interface WealthTaxProjectionConfig {
  /** Gross mortgage balance per year (index 0..years) — combined with the house
   *  equity in `houseByYear` to recover the home *market* value (equity + mortgage)
   *  and the total deductible debt. See `calcMortgageBalanceByYear`. */
  mortgageByYear: number[];
  /** Pension accounts abroad in the wealth tax per year (`foreignWealthByYear`). Not in `total`. */
  foreignWealthByYear?: number[];
  /** Only applies the drag under the Norwegian region ('no'); a no-op otherwise. */
  region: Region;
  /** Tax-year params for `calcWealthTax` (defaults to the current tax year, `taxYearNow()`). */
  year?: number;
  /** The user's ownership share (0..1) when the house inputs are their share of a
   *  co-owned home; the 70 % threshold is then applied to the whole home. Default 1. */
  ownShare?: number;
  /** A spouse taxed together with the user, held flat over the years. Unset: single. */
  spouse?: SpouseWealth;
}

/**
 * The mortgage balance at the end of each year, index 0..years (year 0 is
 * `houseDebt`), not rounded. With a term it follows the loan's schedule
 * (`calcAmortizationSchedule`, with `extraMonthly` extra principal a month) and
 * is 0 once paid off. With no term (≤ 0) the instalment is unknown, so the debt
 * is carried flat rather than vanished; only `extraMonthly` moves it then, as
 * pure principal (the instalment outside the app covers the interest, as the
 * automation runner reads a plan paydown alone on a loan).
 */
function mortgageDebtByYear(
  houseDebt: number,
  loanRate: number,
  loanTermYears: number,
  years: number,
  extraMonthly: number,
  loanType?: LoanType,
): number[] {
  const extra = Number.isFinite(extraMonthly) && extraMonthly > 0 ? extraMonthly : 0;
  const schedule =
    houseDebt > 0 && loanTermYears > 0
      ? calcAmortizationSchedule(houseDebt, loanRate, loanTermYears, extra, loanType)
      : [];
  const out: number[] = [];
  for (let y = 0; y <= years; y++) {
    // schedule[y - 1] is the balance at the end of year y; once the loan is
    // paid off the schedule runs out and the remaining balance is 0.
    out.push(
      y === 0
        ? houseDebt
        : schedule.length > 0
          ? schedule[y - 1]?.balance ?? 0
          : houseDebt > 0 && extra > 0 ? Math.max(0, houseDebt - extra * 12 * y) : houseDebt,
    );
  }
  return out;
}

/**
 * Project housing equity forward year by year.
 *
 * Equity = market value − remaining mortgage. The appreciation rate applies to
 * the full property value (not to the equity), and the mortgage balance declines
 * each year per its amortization schedule. Because the debt shrinks while the
 * whole asset appreciates, equity grows considerably faster than the bare
 * appreciation rate would suggest (the leverage effect). `extraMonthly` is the
 * plan's paydown on top of the annuity (`mortgagePlanPaydown`).
 *
 * Returns equity for years 0..years (index 0 = today).
 */
export function calcHouseEquityByYear(
  houseValue: number,
  houseDebt: number,
  appreciationRate: number,
  loanRate: number,
  loanTermYears: number,
  years: number,
  extraMonthly = 0,
  loanType?: LoanType,
): number[] {
  const debt = mortgageDebtByYear(houseDebt, loanRate, loanTermYears, years, extraMonthly, loanType);
  const equity: number[] = [];
  let value = houseValue;
  for (let y = 0; y <= years; y++) {
    equity.push(value - debt[y]);
    value = value * (1 + appreciationRate / 100);
  }
  return equity;
}

/**
 * Mortgage balance remaining at the end of each year, index 0..years (year 0 is
 * the current balance), rounded and never below 0. The debt half of
 * `calcHouseEquityByYear`: once the loan amortizes away the balance is 0; with
 * no term (≤ 0) the debt can't amortize, so it's carried flat rather than
 * vanished. `extraMonthly` is the plan's paydown on top of the annuity.
 */
export function calcMortgageBalanceByYear(
  houseDebt: number,
  loanRate: number,
  loanTermYears: number,
  years: number,
  extraMonthly = 0,
  loanType?: LoanType,
): number[] {
  return mortgageDebtByYear(houseDebt, loanRate, loanTermYears, years, extraMonthly, loanType)
    .map(debt => Math.round(Math.max(0, debt)));
}

/**
 * Project each asset bucket forward at its own annual growth rate.
 * `annualSavings` accrues to the stocks bucket each year (assumption:
 * discretionary savings flow into investments).
 *
 * Pass `houseByYear` (see `calcHouseEquityByYear`) to model housing with
 * appreciation + mortgage paydown; without it, the house bucket simply
 * compounds `start.house` at `rates.house`.
 *
 * Pass `debtByYear` (see `calcDebtBalanceByYear`) to net non-mortgage debt
 * paydown out of `total`, so the projection starts at true net worth instead
 * of asset equity; without it, debt is 0 and `total` is the asset sum.
 *
 * Pass `wealthTax` to subtract an estimated annual formuesskatt: each year the
 * tax is computed from that year's composition (home valued at 25%/70%, listed
 * shares at 80%, the rest at 100%, less all debt) and paid out of the liquid
 * buckets (stocks → cash → crypto), so it compounds into a lower net worth over
 * time. It's a no-op below the bunnfradrag or outside the Norwegian region.
 */
export function calcNetWorthProjectionByBucket(
  start: BucketAmounts,
  annualSavings: number,
  rates: BucketRates,
  years: number,
  houseByYear?: number[],
  debtByYear?: number[],
  wealthTax?: WealthTaxProjectionConfig
): BucketProjectionPoint[] {
  const result: BucketProjectionPoint[] = [];
  let { stocks, crypto, cash, house } = start;
  const co = readCompaniesSummary(start.companies);
  const currentYear = new Date().getFullYear();
  const wtOn = wealthTax != null && wealthTax.region === 'no';

  for (let y = 0; y <= years; y++) {
    const houseVal = houseByYear ? houseByYear[y] ?? house : house;
    const debtVal = debtByYear ? debtByYear[y] ?? 0 : 0;
    // Formuesskatt on the wealth entering this year. The house bucket is *equity*,
    // so add the mortgage back for the market value the tax is assessed on, and
    // deduct the mortgage again as part of total debt.
    let wt = 0;
    if (wtOn) {
      const mortgage = Math.max(0, wealthTax.mortgageByYear[y] ?? 0);
      wt = calcWealthTax({
        primaryHomeValue: Math.max(0, houseVal + mortgage),
        primaryHomeShare: wealthTax.ownShare ?? 1,
        shares: Math.max(0, stocks) + co.wealthShares,
        otherAssets: Math.max(0, cash + crypto) + co.wealthOther + (wealthTax.foreignWealthByYear?.[y] ?? 0),
        debt: Math.max(0, mortgage + debtVal),
        spouse: wealthTax.spouse,
      }, wealthTax.year).tax;
    }
    result.push({
      year: currentYear + y,
      stocks: Math.round(stocks),
      crypto: Math.round(crypto),
      cash: Math.round(cash),
      house: Math.round(houseVal),
      debt: Math.round(debtVal),
      companies: co.value,
      wealthTax: Math.round(wt),
      total: Math.round(stocks + crypto + cash + houseVal + co.value - debtVal),
    });
    stocks = stocks * (1 + rates.stocks / 100) + annualSavings;
    crypto = crypto * (1 + rates.crypto / 100);
    cash = cash * (1 + rates.cash / 100);
    if (!houseByYear) house = house * (1 + rates.house / 100);
    // Pay the year's wealth tax from the liquid pot (stocks first, then cash, then
    // crypto). Any residual — when only the illiquid home is left — goes unpaid in
    // the model rather than force-selling the home.
    let owed = wt;
    const fromStocks = Math.min(Math.max(0, stocks), owed); stocks -= fromStocks; owed -= fromStocks;
    const fromCash = Math.min(Math.max(0, cash), owed); cash -= fromCash; owed -= fromCash;
    const fromCrypto = Math.min(Math.max(0, crypto), owed); crypto -= fromCrypto;
  }
  return result;
}
