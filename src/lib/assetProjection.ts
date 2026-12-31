// The Assets page's growth projection: each bucket (stocks, crypto, cash, the
// home's equity) grown at its own rate, the plan's yearly saving added, the
// non-mortgage debt paid down, wealth tax charged, and a bear/bull band around
// the total. Pure, so the page and the MCP server give the same figures.
import type { Debt } from '../context/FinanceContext';
import {
  calcHouseEquityByYear,
  calcMortgageBalanceByYear,
  calcNetWorthProjectionByBucket,
  type BucketAmounts,
  type BucketProjectionPoint,
  type BucketRates,
  type LoanType,
} from './calculations';
import { calcDebtBalanceByYear } from './debt';
import { withTotalBand, BAND_DELTA_PP } from './scenarioBands';
import type { Region, SpouseWealth } from './norwegianTax';

export interface AssetProjectionInput {
  /** Start of each bucket: net investments, net crypto, cash (savings, BSU, buffer), home equity. */
  start: BucketAmounts;
  /** The user's share of the home's value. */
  homeValue: number;
  /** The mortgage the projection amortises (the user's share), its rate and
   *  term, and the plan's paydown on top of the annuity (`mortgagePlanPaydown`). */
  mortgage: { balance: number; ratePct: number; termYears: number; extraMonthly?: number; loanType?: LoanType };
  /** Saving a year, added to stocks. */
  annualSavings: number;
  rates: BucketRates;
  /** Non-mortgage debts with their linked payments (`withLinkedPayments`). */
  debts: Debt[];
  monthKey: string;
  region: Region;
  /** The user's share of the home (wealth tax). */
  ownShare: number;
  /** A spouse taxed together with the user (`spouseWealthOf`). Unset: single. */
  spouse?: SpouseWealth;
  /** Pension accounts abroad in the wealth tax per year. */
  foreignWealthByYear?: number[];
  years: number;
}

export interface AssetProjection {
  points: (BucketProjectionPoint & { band: [number, number] })[];
  /** The mortgage balance per year, index 0..years. */
  mortgageByYear: number[];
}

export function assetGrowthProjection(i: AssetProjectionInput): AssetProjection {
  const { mortgage: m, years } = i;
  // Projected on the user's share: amortization is linear in the principal, so
  // scaling the inputs is exact.
  const houseByYear = calcHouseEquityByYear(i.homeValue, m.balance, i.rates.house, m.ratePct, m.termYears, years, m.extraMonthly, m.loanType);
  const debtByYear = calcDebtBalanceByYear(i.debts, years, i.monthKey);
  const mortgageByYear = calcMortgageBalanceByYear(m.balance, m.ratePct, m.termYears, years, m.extraMonthly, m.loanType);
  const run = (r: BucketRates) => calcNetWorthProjectionByBucket(
    i.start,
    i.annualSavings,
    r,
    years,
    houseByYear,
    debtByYear,
    // Wealth tax on the figures of the start month's year.
    { mortgageByYear, region: i.region, ownShare: i.ownShare, spouse: i.spouse, foreignWealthByYear: i.foreignWealthByYear, year: Number(i.monthKey.slice(0, 4)) },
  );
  // A bear/bull band around the total (the Forecast's ±3 pp spread, rerun
  // through this chart's own model per leg).
  return { points: withTotalBand(run(i.rates), i.rates, BAND_DELTA_PP, run), mortgageByYear };
}
