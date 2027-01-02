// The year-by-year forecast recurrence behind the Forecast page — extracted from
// the page so two scenarios (A/B compare) can run the *same* math, and so it's
// unit-testable. Pure. Compounds salary (raise), net (tax), net worth (return +
// savings contribution) and mortgage paydown one year at a time.
import { foreignWealthByYear, type ForeignPensionPerson } from './foreignPension';
import type { Debt } from '../context/FinanceContext';
import { calcTaxByRegion, calcWealthTax, type Region, type SpouseWealth } from './norwegianTax';
import { calcAmortizationSchedule, calcMortgageBalanceByYear, type LoanType } from './calculations';
import { calcDebtBalanceByYear } from './debt';
import { annualMortgageInterest, type CurrentMortgage } from './existingMortgage';
import type { InterestSplit } from './spouse';
import { savingsSharesRatio, type SavingsSplit } from './savingsRate';
import { feriepengerSurplus, holidayPayYear, type JobExtraPay, type JobGross } from './feriepenger';
import { readCompaniesSummary, type CompaniesSummary } from './company/companies';

/** One saved forecast scenario. Each assumption is null until the user drags its
 *  slider, so the page can keep seeding it from live data until then. */
export interface ForecastScenario {
  raisePct: number | null;
  savingsPct: number | null;
  returnPct: number | null;
  inflationPct: number | null;
  years: number | null;
  extraMonthly: number | null;
}

/** Scenario A, an optional compare scenario B, and whether compare is on. */
export interface ForecastAssumptions {
  a: ForecastScenario;
  b: ForecastScenario;
  compareOn: boolean;
}

export const EMPTY_SCENARIO: ForecastScenario = {
  raisePct: null, savingsPct: null, returnPct: null, inflationPct: null, years: null, extraMonthly: null,
};

export const DEFAULT_FORECAST_ASSUMPTIONS: ForecastAssumptions = {
  a: EMPTY_SCENARIO,
  b: EMPTY_SCENARIO,
  compareOn: false,
};

/** The resolved (non-null) assumptions a projection actually runs on. */
export interface EffectiveScenario {
  raisePct: number;
  savingsPct: number;
  returnPct: number;
  inflationPct: number;
  years: number;
  extraMonthly: number;
}

/** A saved scenario over `base`: each lever the user has not set follows `base`.
 *  Scenario B resolves over A this way, so "compare" opens as a copy of A. */
export function scenarioOver(s: ForecastScenario, base: EffectiveScenario): EffectiveScenario {
  return {
    raisePct: s.raisePct ?? base.raisePct,
    savingsPct: s.savingsPct ?? base.savingsPct,
    returnPct: s.returnPct ?? base.returnPct,
    inflationPct: s.inflationPct ?? base.inflationPct,
    years: s.years ?? base.years,
    extraMonthly: s.extraMonthly ?? base.extraMonthly,
  };
}

/** Non-assumption inputs shared by every scenario (the user's real position). */
/** The home's mortgage, the user's share, from `currentMortgage`
 *  (existingMortgage.ts). One balance series feeds both net worth and the
 *  mortgage tile, so they always agree. */
export interface ForecastMortgage {
  balance: number;
  ratePct: number;
  /** Years it amortises over from today; 0 holds it flat. */
  termYears: number;
  /** Owner modes: the loan whose interest is deducted (rentefradrag) and shown
   *  on the mortgage tile. A first buyer's Assets debt is neither: it only
   *  counts, flat, in net worth. */
  amortises: boolean;
  /** Extra principal a month on top of the annuity: the plan's mortgage
   *  paydown (`mortgagePlanPaydown`). Absent or 0 gives the plain annuity. */
  extraMonthly?: number;
  /** Spouses who share the interest deduction: the spouse's part of the loan and
   *  the part (%) of both's interest the user deducts. Absent = the user deducts
   *  the interest on `balance`. */
  deduction?: { spouseBalance: number; pct: number };
  /** 'serial' for a serial loan; absent = annuity. */
  loanType?: LoanType;
  /** This calendar year's interest per krone of the balance
   *  (`CurrentMortgage.yearInterest`): year 0's deduction, as in the budget. */
  yearInterestPerKr?: number;
  /** Month of the balance, set with `yearInterestPerKr`: the later years are
   *  then calendar years too. */
  balanceAsOf?: string;
  /** Year 0's deduction on a loan that is gone: the one before a move this year
   *  (`CurrentMortgage.priorLoanInterest`), or one paid off this year. */
  priorLoanInterest?: number;
}

/** The forecast's mortgage input from the shared resolver (Forecast page and
 *  MCP), with the plan's paydown (`mortgagePlanPaydown`) as extra principal and
 *  the spouses' interest split (`interestSplitOf`). */
export function forecastMortgage(m: CurrentMortgage, extraMonthly = 0, split?: InterestSplit | null): ForecastMortgage {
  const gone = m.fullBalance > 0 ? m.priorLoanInterest ?? 0 : annualMortgageInterest(m, split);
  return {
    balance: m.balance, ratePct: m.ratePct, termYears: m.paymentTermMonths / 12, amortises: m.amortises,
    ...(m.amortises && extraMonthly > 0 ? { extraMonthly } : {}),
    ...(m.amortises && split ? { deduction: { spouseBalance: m.fullBalance * split.spouseDebtShare, pct: split.pct } } : {}),
    ...(m.loanType ? { loanType: m.loanType } : {}),
    ...(m.yearInterest !== undefined && m.fullBalance > 0 ? { yearInterestPerKr: m.yearInterest / m.fullBalance, balanceAsOf: m.balanceAsOf ?? undefined } : {}),
    ...(gone ? { priorLoanInterest: gone } : {}),
  };
}

export interface ForecastInputs {
  currentGross: number;
  mortgage: ForecastMortgage;
  region: Region;
  customTaxRatePct: number;
  ipsAnnualContribution: number;
  startYear: number;
  /**
   * Starting balance sheet. Net worth is carried in three parts, so year 0 equals
   * the Dashboard's `totalEquity − totalDebt`:
   *  - financial assets (`startShares + startOtherAssets`, net of latent tax),
   *    compounding at the return plus savings minus wealth tax;
   *  - the home (`startHomeValue − mortgage.balance`, the user's share), growing
   *    at `houseGrowthPct` while the mortgage amortises, as `calcHouseEquityByYear`;
   *  - non-mortgage `debts`, paid down at their payments (`calcDebtBalanceByYear`).
   * Shares and other assets start at today's amounts, new saving is split between
   * them by `savingsSplit`, and both grow at the scenario's one return, for
   * the wealth tax's 80 % share valuation. Wealth tax is skipped outside the
   * Norwegian region.
   */
  startHomeValue: number;
  /** The user's ownership share (0..1) when `startHomeValue` / `mortgage` are
   *  their share of a co-owned home, so the wealth-tax threshold applies to the
   *  whole home. Default 1. */
  homeOwnShare?: number;
  houseGrowthPct: number;
  startShares: number;
  startOtherAssets: number;
  /** Where the planned saving goes (savingsRate.ts). Its shares part is used at
   *  any savings rate. Unset: today's ratio of shares to other assets. */
  savingsSplit?: SavingsSplit;
  /** A spouse taxed together with the user (`spouseWealthOf`), held flat over the
   *  years like the tax thresholds. Unset: single. */
  spouse?: SpouseWealth;
  /** Non-mortgage debts, projected with `calcDebtBalanceByYear` from `monthKey`.
   *  Pass them through `withLinkedPayments` so a linked expense sets the payment. */
  debts: Debt[];
  monthKey?: string;
  /** Holiday pay above salary in `startYear` (`holidaySurplusFor`), taxed with
   *  year 0's salary so year 0 matches the budget's net income. Default 0. */
  startHolidaySurplus?: number;
  /** Holiday-pay rate (%) for the later years' surplus, from each year's
   *  projected salary and the year before. 0 or unset (and outside Norway) adds none. */
  feriepengesatsPct?: number;
  /** Each job's gross per month from the salary history (`jobGrossFor`). When
   *  set, later years' holiday pay is split per job (`holidayPayYear`), so a job
   *  change pays at exit and the new job's first June is on its own pay only.
   *  Pay after `startYear` grows with the scenario's raise. Unset: one employer. */
  jobsFor?: (monthKey: string) => JobGross[];
  /** Pay outside the salary that gives holiday pay (`jobExtraPay`): this year's gives it next year. */
  extraPay?: readonly JobExtraPay[];
  /** The user's companies (`assets.companies`): their value is held flat in net
   *  worth (the companies' own results are not projected), and their formuesverdi
   *  counts in each year's wealth tax. Unset: no companies. */
  companies?: CompaniesSummary;
  /** Planned dividends to the user by year (`forecastDividends`): `gross` leaves
   *  the companies' value (and their formuesverdi) for good, `net` joins the
   *  financial assets. One in `startYear` counts in year 1, so year 0 stays today. */
  dividends?: Record<number, { gross: number; net: number }>;
  /** The user's pension: accounts abroad marked for it count in the wealth tax, not in net worth. */
  foreignPension?: ForeignPensionPerson;
}

export interface ForecastRow {
  yearIndex: number;
  yearLabel: number;
  gross: number;
  net: number;
  contribution: number;
  netWorth: number;
  /** The financial-assets part of `netWorth` (excludes home equity and debt);
   *  the only part the return applies to. */
  financial: number;
  netWorthReal: number;
  /** The deductible mortgage still owed this year (the tile): `homeDebt` in the
   *  owner modes, 0 for a first buyer. */
  mortgage: number;
  /** The home's mortgage (the user's share) still owed this year: the debt side
   *  of the home in `netWorth`. */
  homeDebt: number;
  /** Estimated formuesskatt charged this year (paid out of net worth). 0 at year
   *  0 and whenever the household is under the bunnfradrag or region ≠ 'no'. */
  wealthTax: number;
}

/**
 * Project net worth, salary, tax and mortgage over `s.years` years. Year 0 is
 * today (no growth applied yet); each subsequent year applies the raise, mortgage
 * paydown (`calcMortgageBalanceByYear` with the plan's extra principal, the
 * Dashboard's schedule), savings
 * contribution and investment return, then deflates to today's kroner by the
 * inflation assumption.
 */
export function projectForecast(inputs: ForecastInputs, s: EffectiveScenario): ForecastRow[] {
  const { currentGross, mortgage: m,
    region, customTaxRatePct, ipsAnnualContribution, startYear,
    startHomeValue, houseGrowthPct, startShares, startOtherAssets,
    debts, monthKey, homeOwnShare = 1,
    startHolidaySurplus = 0, feriepengesatsPct = 0, jobsFor } = inputs;
  const co = readCompaniesSummary(inputs.companies);
  // The companies' value and formuesverdi, lowered by each dividend taken out.
  let coValue = co.value;
  let coShares = co.wealthShares;
  let coOther = co.wealthOther;
  // The interest actually paid each year on the amortising schedule, the plan's
  // paydown included, so it falls as the extra principal lowers the balance: the
  // rentefradrag base. Year 0 is today's tax, so it keeps the app's
  // `annualMortgageInterest` (without the plan's paydown), as the budget does.
  const extraMonthly = m.amortises ? m.extraMonthly ?? 0 : 0;
  // With a balance date the years are calendar years: the first row is what is
  // left of the balance's year, and years before `startYear` are dropped.
  const [asOfYear, asOfMonth] = m.balanceAsOf ? m.balanceAsOf.split('-').map(Number) : [startYear, 0];
  const interestOn = (balance: number, extra: number) => {
    const years = m.amortises && balance > 0 && m.ratePct > 0 && m.termYears > 0
      ? calcAmortizationSchedule(balance, m.ratePct, m.termYears, extra, m.loanType, 12 - asOfMonth)
        .slice(Math.max(0, startYear - asOfYear)).map(y => y.interestPaid)
      : [];
    if (m.yearInterestPerKr !== undefined) years[0] = m.yearInterestPerKr * balance;
    return years;
  };
  let interestByYear = interestOn(m.balance, extraMonthly);
  if (interestByYear.length > 0 && extraMonthly > 0) interestByYear[0] = interestOn(m.balance, 0)[0] ?? 0;
  if (m.deduction) {
    // The plan's paydown is on the user's part; the spouse's part follows the annuity.
    const { spouseBalance, pct } = m.deduction;
    const own = interestByYear;
    const spouse = interestOn(spouseBalance, 0);
    interestByYear = Array.from({ length: Math.max(own.length, spouse.length) },
      (_, y) => ((own[y] ?? 0) + (spouse[y] ?? 0)) * (pct / 100));
  }
  if (m.priorLoanInterest) interestByYear[0] = (interestByYear[0] ?? 0) + m.priorLoanInterest;
  const financialBase = Math.max(0, startShares + startOtherAssets);
  const sharesRatio = financialBase > 0 ? Math.max(0, startShares) / financialBase : 0;
  const homeDebtByYear = calcMortgageBalanceByYear(m.balance, m.ratePct, m.amortises ? m.termYears : 0, s.years, extraMonthly, m.loanType);
  const otherDebtByYear = calcDebtBalanceByYear(debts, s.years, monthKey);
  const foreignWealth = foreignWealthByYear(inputs.foreignPension, startYear, s.years);
  const out: ForecastRow[] = [];
  let gross = currentGross;
  let financial = startShares + startOtherAssets;
  // The shares-and-funds part of `financial`. New money follows the savings plan.
  let sharesPart = Math.max(0, financial) * sharesRatio;
  const newMoneyRatio = savingsSharesRatio(inputs.savingsSplit, sharesRatio);
  let homeValue = startHomeValue;
  // Formuesskatt assessed on last year's ending wealth, charged this year. 0 at
  // year 0 so the first plotted point equals today's net worth.
  let wealthTaxDue = 0;

  for (let y = 0; y <= s.years; y++) {
    const homeDebt = homeDebtByYear[y] ?? 0;
    // This year's rentefradrag base, declining as the mortgage amortizes.
    const mortgageInterest = interestByYear[y] ?? 0;
    const prevGross = gross;
    if (y > 0) {
      gross = gross * (1 + s.raisePct / 100);
      homeValue = homeValue * (1 + houseGrowthPct / 100);
    }
    // Holiday pay above salary is taxable income on top of it: today's from the
    // real salary history, later years' from this year's and last year's salary.
    const year = startYear + y;
    const holidaySurplus = y === 0
      ? startHolidaySurplus
      : region === 'no'
        ? jobsFor
          ? holidayPayYear(year, (k) => {
            const grown = (1 + s.raisePct / 100) ** Math.max(0, Number(k.slice(0, 4)) - startYear);
            return jobsFor(k).map(j => ({ ...j, gross: j.gross * grown }));
          }, feriepengesatsPct, inputs.extraPay).surplus
          : feriepengerSurplus(year, (k) => (k < `${year}-01` ? prevGross : gross), feriepengesatsPct)
        : 0;
    // Taxed on the start year's figures, held flat over the projection.
    const net = calcTaxByRegion(gross + holidaySurplus, region, customTaxRatePct, ipsAnnualContribution, mortgageInterest, 0, startYear).netAnnual;
    const contribution = Math.max(0, net * (s.savingsPct / 100));
    if (y > 0) {
      // Wealth tax leaves the pot before it can compound further.
      const beforeTax = financial * (1 + s.returnPct / 100) + contribution;
      financial = Math.max(0, beforeTax - wealthTaxDue);
      // The tax is paid from both parts, by their size.
      sharesPart = beforeTax > 0
        ? (sharesPart * (1 + s.returnPct / 100) + contribution * newMoneyRatio) * (financial / beforeTax)
        : 0;
      for (const dy of y === 1 ? [startYear, year] : [year]) {
        const d = inputs.dividends?.[dy];
        if (!d) continue;
        financial += d.net;
        sharesPart += d.net * sharesRatio; // not in the savings plan
        coValue = Math.max(0, coValue - d.gross);
        const fromShares = Math.min(coShares, d.gross);
        coShares -= fromShares;
        coOther = Math.max(0, coOther - (d.gross - fromShares));
      }
    }
    const otherDebt = otherDebtByYear[y] ?? 0;
    const netWorth = financial + homeValue - homeDebt - otherDebt + coValue;
    const realDeflator = Math.pow(1 + s.inflationPct / 100, y);
    out.push({
      yearIndex: y,
      yearLabel: startYear + y,
      gross: Math.round(gross),
      net: Math.round(net),
      contribution: Math.round(contribution),
      netWorth: Math.round(netWorth),
      financial: Math.round(financial),
      netWorthReal: Math.round(netWorth / realDeflator),
      mortgage: m.amortises ? homeDebt : 0,
      homeDebt,
      wealthTax: Math.round(wealthTaxDue),
    });
    // Assess next year's wealth tax on this year's ending composition: the 80 %
    // valuation applies to the shares part only.
    if (region === 'no') {
      wealthTaxDue = calcWealthTax({
        primaryHomeValue: homeValue,
        primaryHomeShare: homeOwnShare,
        shares: sharesPart + coShares,
        otherAssets: financial - sharesPart + coOther + (foreignWealth[y] ?? 0),
        debt: homeDebt + otherDebt,
        spouse: inputs.spouse,
      }, startYear).tax;
    } else {
      wealthTaxDue = 0;
    }
  }
  return out;
}
