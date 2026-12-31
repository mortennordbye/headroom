import type { CoOwner } from '../context/FinanceContext';
import { calcAmortizationSchedule, calcMonthlyPayment } from './calculations';
import { extraPaymentSavings } from './debt';
import { effectiveRemainingMonths, paymentTermMonths, type TermFields } from './loanTerm';
import { migrateMortgageBalance, validHousingMode, type MortgageSliceFields } from './mortgageSlices';
import { withNotifiedRate, type NotifiedRateFields } from './notifiedRate';
import { ownershipShares } from './ownership';
import type { InterestSplit } from './spouse';

export type MortgageHousingMode = 'first_buyer' | 'homeowner' | 'transitioning';

/** The homeowner fields read here. Loose: imported blobs may lack any of them.
 *  `currentMortgageBalance` exists only on legacy data and stored snapshots. */
export interface HomeownerLoanFields extends TermFields, NotifiedRateFields {
  currentMortgageBalance?: number;
  currentMortgageBalanceAsOf?: string;
}

/** The assets fields read here. */
export interface MortgageAssetFields {
  houseDebt?: number;
  coOwners?: CoOwner[];
}

/**
 * The mortgage on the current home, one answer for every page and the MCP.
 *
 * Projections amortise `balance` from today over `paymentTermMonths` at
 * `ratePct`: the term as of the balance date, so a balance entered months ago
 * is not rolled forward (and today's net worth stays as entered).
 * `remainingMonths` is the term left at the month asked about, for display only.
 */
export interface CurrentMortgage {
  /** The whole loan, as the bank shows it. */
  fullBalance: number;
  /** The user's share of it at the month asked about (ownershipShares). */
  balance: number;
  ratePct: number;
  /** Months to price and amortise the balance over. 0 holds it flat. */
  paymentTermMonths: number;
  /** Term left at the month asked about (display). */
  remainingMonths: number;
  /** Month 'YYYY-MM' the balance was written, or null. */
  balanceAsOf: string | null;
  /** True for the owner modes: a loan being paid down, whose interest is
   *  deductible. A first buyer's Assets debt is held flat and deducts nothing. */
  amortises: boolean;
}

const finiteOr0 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * The mortgage owed on the current home at `monthKey`.
 *  • homeowner / transitioning: the current loan, with the homeowner slice's
 *    rate and term. In transitioning the planned `loan` is the next purchase
 *    and only drives the purchase maths, so it is never read here.
 *  • first_buyer: whatever debt the Assets page holds, flat (no rate, no term).
 *    The Loan page's loan is a plan, not a debt.
 * The rate is the one in force at `monthKey`: a notified rate whose month has
 * come is the rate (notifiedRate.ts), so a stored snapshot, which keeps the
 * slice as entered, reads the rate of its own month.
 * The balance is `assets.houseDebt`. Legacy data (an old blob or a stored
 * snapshot, which may still carry the homeowner and transition copies) is
 * migrated first (mortgageSlices.ts), so it gives the balance the app would
 * show after loading it. `transition` is read only for that.
 */
export function currentMortgage(
  mode: MortgageHousingMode | undefined,
  assets: MortgageAssetFields | null | undefined,
  homeowner: HomeownerLoanFields | null | undefined,
  transition: MortgageSliceFields['transition'] | null | undefined,
  monthKey: string,
): CurrentMortgage {
  const housingMode = validHousingMode(mode) ?? 'first_buyer';
  const r = migrateMortgageBalance({
    housingMode,
    assets: assets ?? undefined,
    homeowner: homeowner ?? undefined,
    transition: transition ?? undefined,
  }, monthKey);
  const h = withNotifiedRate(r.homeowner, monthKey);
  const fullBalance = Math.max(0, finiteOr0(r.assets?.houseDebt));
  const balance = fullBalance * ownershipShares(assets, monthKey).debt;
  if (housingMode === 'first_buyer') {
    return { fullBalance, balance, ratePct: 0, paymentTermMonths: 0, remainingMonths: 0, balanceAsOf: null, amortises: false };
  }
  return {
    fullBalance,
    balance,
    ratePct: finiteOr0(h?.rente),
    paymentTermMonths: paymentTermMonths(h),
    remainingMonths: effectiveRemainingMonths(h, monthKey),
    balanceAsOf: h?.currentMortgageBalanceAsOf ?? null,
    amortises: true,
  };
}

/** Year-one interest on the user's share of the mortgage owed today: the
 *  rentefradrag base. 0 for a first buyer's flat Assets debt. With `split`
 *  (spouses, src/lib/spouse.ts) it is the user's chosen part of the couple's
 *  interest instead. */
export function annualMortgageInterest(m: CurrentMortgage, split?: InterestSplit | null): number {
  if (split) return coupleMortgageInterest(m, split.spouseDebtShare) * (split.pct / 100);
  return yearOneInterest(m, m.balance);
}

/** Year-one interest the couple pays on the mortgage: the user's share and the
 *  spouse's (`spouseShare`, 0..1 of the whole loan). Other co-owners' part is not in it. */
export function coupleMortgageInterest(m: CurrentMortgage, spouseShare: number): number {
  return yearOneInterest(m, m.balance) + yearOneInterest(m, m.fullBalance * spouseShare);
}

function yearOneInterest(m: CurrentMortgage, balance: number): number {
  const years = m.paymentTermMonths / 12;
  if (!m.amortises || !(balance > 0) || !(m.ratePct > 0) || !(years > 0)) return 0;
  return calcAmortizationSchedule(balance, m.ratePct, years)[0]?.interestPaid ?? 0;
}

/** Months the plan's mortgage paydown (`mortgagePlanPaydown`, `extraMonthly` on
 *  top of the annuity) takes off a loan of `balance` over `termMonths`: the
 *  payoff date moves this much earlier. 0 with no paydown, balance or term. */
export function paydownMonthsSaved(balance: number, ratePct: number, termMonths: number, extraMonthly: number): number {
  if (!(extraMonthly > 0) || !(balance > 0) || !(termMonths > 0)) return 0;
  const s = extraPaymentSavings(balance, ratePct, calcMonthlyPayment(balance, ratePct, termMonths / 12), extraMonthly);
  return s.feasible && Number.isFinite(s.monthsSaved) ? Math.max(0, s.monthsSaved) : 0;
}
