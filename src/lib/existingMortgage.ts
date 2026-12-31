import type { CoOwner } from '../context/FinanceContext';
import { calcAmortizationSchedule, calcLoanPayment, type LoanType } from './calculations';
import { extraPaymentSavings } from './debt';
import { effectiveRemainingMonths, paymentTermMonths, type TermFields } from './loanTerm';
import { migrateMortgageBalance, validHousingMode, type MortgageSliceFields } from './mortgageSlices';
import { withNotifiedRate, type NotifiedRateFields } from './notifiedRate';
import { ownershipShares } from './ownership';
import type { Region } from './norwegianTax';
import type { Profile } from './profile';
import { interestSplitOf, type InterestSplit } from './spouse';
import { priorLoanInterestOf, sanitizeRateHistory, yearInterest, type PastRate } from './rateHistory';

/** Stored months, as far as the mortgage is read from them. */
export type MortgageSnapshots = Record<string, {
  housingMode?: MortgageHousingMode;
  assets?: MortgageAssetFields;
  homeowner?: HomeownerLoanFields;
  transition?: MortgageSliceFields['transition'];
}>;

export type MortgageHousingMode = 'first_buyer' | 'homeowner' | 'transitioning';

/** The homeowner fields read here. Loose: imported blobs may lack any of them.
 *  `currentMortgageBalance` exists only on legacy data and stored snapshots. */
export interface HomeownerLoanFields extends TermFields, NotifiedRateFields {
  currentMortgageBalance?: number;
  currentMortgageBalanceAsOf?: string;
  loanType?: LoanType;
  startDate?: string;
  loanSince?: string;
  priorLoanInterest?: unknown;
  termingebyr?: unknown;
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
  /** That share, 0..1. */
  debtShare: number;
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
  /** 'serial' for a serial loan; absent = annuity. */
  loanType?: 'serial';
  /** A serial loan's fee per payment (`homeowner.termingebyr`). */
  serialFee?: number;
  /** The rates before today's, oldest first; absent when none is recorded. */
  rateHistory?: PastRate[];
  /** The interest on the whole loan in the calendar year of the month asked
   *  about, also for a loan paid off in it (the months until then, from the last
   *  recorded balance). Absent when nothing is owed or there is no balance date (a
   *  load gives a balance without one this month's date, mortgageSlices.ts). */
  yearInterest?: number;
  /** The interest deducted on the loan before a move in that year, already the
   *  user's own part (`homeowner.priorLoanInterest`). Absent = none, or not known. */
  priorLoanInterest?: number;
}

const finiteOr0 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The first month whose recorded balance is of this loan, when it is known. */
const loanFrom = (h: HomeownerLoanFields | null | undefined) =>
  [h?.startDate, h?.loanSince].filter(d => typeof d === 'string' && d !== '').map(d => d!.slice(0, 7)).sort().pop();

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
 * `snapshots` (`balanceSnapshots`) gives the year's interest the balances
 * recorded earlier in the year. `until` is the last month the loan was paid, for
 * a loan that a move ends (move.ts).
 */
export function currentMortgage(
  mode: MortgageHousingMode | undefined,
  assets: MortgageAssetFields | null | undefined,
  homeowner: HomeownerLoanFields | null | undefined,
  transition: MortgageSliceFields['transition'] | null | undefined,
  monthKey: string,
  snapshots?: MortgageSnapshots,
  until?: string,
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
  const debtShare = ownershipShares(assets, monthKey).debt;
  const balance = fullBalance * debtShare;
  if (housingMode === 'first_buyer') {
    return { fullBalance, balance, debtShare, ratePct: 0, paymentTermMonths: 0, remainingMonths: 0, balanceAsOf: null, amortises: false };
  }
  const ratePct = finiteOr0(h?.rente);
  const termMonths = paymentTermMonths(h);
  const loanType = h?.loanType === 'serial' ? h.loanType : undefined;
  const rateHistory = sanitizeRateHistory(h?.rateHistory);
  const balanceAsOf = h?.currentMortgageBalanceAsOf ?? null;
  // A loan counts from its pay-out month; the months recorded before a completed
  // move (`since`) are of the loan it replaced, also when the new one was paid out earlier.
  const since = loanFrom(h);
  const startDate = typeof h?.startDate === 'string' && h.startDate ? h.startDate : h?.loanSince;
  const year = Number(monthKey.slice(0, 4));
  const prior = priorLoanInterestOf(h, year);
  // Paid off: the loan as last recorded, paid until the month its balance became 0.
  const paidOff = fullBalance === 0 && balanceAsOf !== null
    ? lastOwed(snapshots, [`${year - 1}-12`, since ?? ''].sort()[1], [balanceAsOf, `${year}-12`].sort()[0]) : undefined;
  const interest = balanceAsOf === null ? null : yearInterest({
    balance: fullBalance, balanceAsOf, monthsLeft: termMonths, ...paidOff, ratePct, rateHistory, loanType, startDate,
    until: paidOff && !(until && until < balanceAsOf) ? balanceAsOf : until,
    // A month counts when its balance was written in that month, on this loan.
    recorded: (m) => {
      const snap = snapshots?.[m];
      if (!snap || (since && m < since)) return undefined;
      const then = currentMortgage(snap.housingMode, snap.assets, snap.homeowner, snap.transition, m);
      return then.amortises && then.balanceAsOf === m && then.fullBalance > 0 ? then.fullBalance : undefined;
    },
  }, year);
  return {
    fullBalance,
    balance,
    debtShare,
    ratePct,
    paymentTermMonths: termMonths,
    remainingMonths: effectiveRemainingMonths(h, monthKey),
    balanceAsOf,
    amortises: true,
    ...(loanType ? { loanType, serialFee: Math.max(0, finiteOr0(h?.termingebyr)) } : {}),
    ...(rateHistory.length ? { rateHistory } : {}),
    ...(interest !== null ? { yearInterest: interest } : {}),
    ...(prior !== undefined ? { priorLoanInterest: prior } : {}),
  };
}

/** The loan as recorded in the last month from `from` to `to` that something was owed. */
function lastOwed(snapshots: MortgageSnapshots | undefined, from: string, to: string) {
  for (const m of Object.keys(snapshots ?? {}).filter(k => k >= from && k <= to).sort().reverse()) {
    const { housingMode, assets, homeowner, transition } = snapshots![m];
    const then = currentMortgage(housingMode, assets, homeowner, transition, m);
    if (then.amortises && then.fullBalance > 0) return { balance: then.fullBalance, balanceAsOf: then.balanceAsOf ?? m, monthsLeft: then.paymentTermMonths };
  }
  return undefined;
}

/** The year's interest on the user's share of the mortgage: the rentefradrag
 *  base. January to December (`yearInterest`), or the first 12 months from now
 *  when the balance date is not known. 0 for a first buyer's flat Assets debt. With `split`
 *  (spouses, src/lib/spouse.ts) it is the user's chosen part of the couple's
 *  interest instead. The interest on the loan before a move this year is added. */
export function annualMortgageInterest(m: CurrentMortgage, split?: InterestSplit | null): number {
  const own = split ? coupleMortgageInterest(m, split.spouseDebtShare) * (split.pct / 100) : yearOneInterest(m, m.debtShare);
  return own + (m.priorLoanInterest ?? 0);
}

/** The year's interest the couple pays on the mortgage: the user's share and the
 *  spouse's (`spouseShare`, 0..1 of the whole loan). Other co-owners' part is not in it,
 *  and neither is a loan before a move: only the user's own part of that is known. */
export function coupleMortgageInterest(m: CurrentMortgage, spouseShare: number): number {
  return yearOneInterest(m, m.debtShare) + yearOneInterest(m, spouseShare);
}

/**
 * The deduction of a normal year on the loan as it is now: the interest of the
 * next 12 months, without a loan before a move. For a projection, or a month
 * multiplied by 12: a year the loan was paid out or paid off in is not one.
 */
export function fullYearMortgageInterest(m: CurrentMortgage, split?: InterestSplit | null): number {
  const { yearInterest: _year, priorLoanInterest: _prior, ...ahead } = m;
  return annualMortgageInterest(ahead, split);
}

/** What `mortgageInterestByYear` reads: the stored slices and months. */
export interface MortgageInterestState {
  housingMode: MortgageHousingMode | undefined;
  assets: MortgageAssetFields | null | undefined;
  homeowner: HomeownerLoanFields | null | undefined;
  transition: MortgageSliceFields['transition'] | null | undefined;
  snapshots: MortgageSnapshots | undefined;
  profile: Profile | undefined;
  region: Region | undefined;
}

/**
 * The deduction (`annualMortgageInterest`) of any calendar year, seen from `now`.
 * A later year follows the loan forward. An earlier one is worked out from the
 * loan of today when it was there then, else from the last month recorded in
 * that year; 0 when neither is known.
 */
export function mortgageInterestByYear(s: MortgageInterestState, now: string): (year: number) => number {
  const snapshots = s.snapshots ?? {};
  const of = (at: MortgageSnapshots[string], month: string) => annualMortgageInterest(
    currentMortgage(at.housingMode, at.assets, at.homeowner, at.transition, month, snapshots),
    interestSplitOf(s.profile, s.region ?? 'no', { coOwners: at.assets?.coOwners ?? [] }, month),
  );
  // A balance without a date is today's, whatever year is asked about.
  const live = migrateMortgageBalance({
    housingMode: s.housingMode, assets: s.assets ?? undefined, homeowner: s.homeowner ?? undefined, transition: s.transition ?? undefined,
  }, now);
  const work = (year: number) => {
    const thisYear = Number(now.slice(0, 4));
    if (year === thisYear) return of(live, now);
    const december = `${year}-12`;
    if (year > thisYear) return of(live, december);
    const month = Object.keys(snapshots).filter(m => m.slice(0, 4) === String(year)).sort().pop();
    const since = loanFrom(live.homeowner);
    const wasOwner = month === undefined || validHousingMode(snapshots[month].housingMode) !== 'first_buyer';
    const sameLoan = validHousingMode(live.housingMode) !== undefined && live.housingMode !== 'first_buyer' && (since ? since <= december : wasOwner);
    return sameLoan ? of(live, december) : month ? of(snapshots[month], month) : 0;
  };
  const cache = new Map<number, number>();
  return (year) => {
    if (!cache.has(year)) cache.set(year, work(year));
    return cache.get(year)!;
  };
}

/** The interest on `share` (0..1) of the loan. */
function yearOneInterest(m: CurrentMortgage, share: number): number {
  if (m.yearInterest !== undefined) return m.yearInterest * share;
  const balance = m.fullBalance * share;
  const years = m.paymentTermMonths / 12;
  if (!m.amortises || !(balance > 0) || !(m.ratePct > 0) || !(years > 0)) return 0;
  return calcAmortizationSchedule(balance, m.ratePct, years, 0, m.loanType)[0]?.interestPaid ?? 0;
}

/** Months the plan's mortgage paydown (`mortgagePlanPaydown`, `extraMonthly` on
 *  top of the annuity) takes off a loan of `balance` over `termMonths`: the
 *  payoff date moves this much earlier. 0 with no paydown, balance or term. */
export function paydownMonthsSaved(balance: number, ratePct: number, termMonths: number, extraMonthly: number, loanType?: LoanType): number {
  if (!(extraMonthly > 0) || !(balance > 0) || !(termMonths > 0)) return 0;
  const s = extraPaymentSavings(balance, ratePct, calcLoanPayment(balance, ratePct, termMonths / 12, loanType), extraMonthly, loanType);
  return s.feasible && Number.isFinite(s.monthsSaved) ? Math.max(0, s.monthsSaved) : 0;
}
