import type { Assets, CoOwner, Debt, FixedExpense, HomeownerData, LoanData, Residence, TransitionData } from '../context/FinanceContext';
import { followersAfterLoanChange } from './automation';
import { calcNetSaleProceeds, calcTransitionNewLoan } from './calculations';
import { addMonthsKey, currentMonthKey } from './date';
import { normalizeMonthOrDay } from './dateInput';
import { currentMortgage, type MortgageSnapshots } from './existingMortgage';
import { loanYear } from './loanYear';
import { rateAt } from './rateHistory';
import type { Region } from './norwegianTax';
import { activeCoOwners, mySaleProceeds, nextHomeCoOwners, ownershipShares } from './ownership';
import { currentResidence, isOpenResidence, sortResidences } from './property';
import type { Profile } from './profile';
import { interestDeductionShare } from './spouse';

// Completing a move ("Kjøpe & selge"): the sold home gets its end date and sale
// price in the residence history, the new home becomes the current one, and the
// slices that describe the current home (value, mortgage, co-owners) follow it.
// Pure: the page shows the plan for confirmation and then applies it, and the
// MCP applies the same plan.

/** The slices a move reads. Loose: a stored blob may lack any of them. */
export interface MoveState {
  residences?: Residence[];
  assets: Pick<Assets, 'houseDebt' | 'coOwners'>;
  homeowner?: HomeownerData;
  transition: TransitionData;
  loan: LoanData;
  /** `balanceSnapshots`, `profile` and `region`: for the interest on the old loan. */
  snapshots?: MortgageSnapshots;
  profile?: Profile;
  region?: Region;
}

export interface MoveInput {
  /** The home being sold; may be left out only when exactly one home is open. */
  soldId?: string;
  /** 'YYYY-MM' or 'YYYY-MM-DD'. For a sale already in the history: its own date. */
  moveOutDate: string;
  /** Sale price of the whole home; null = unknown. */
  salePrice: number | null;
  /** The new home. An address already in the history as a home not moved out of is that entry. */
  address: string;
  /** Takeover of the new home. */
  moveInDate: string;
  /** Price of the whole new home; also its value from now. */
  purchasePrice: number;
  /** The whole new mortgage. */
  loanAmount: number;
  /** What the user can deduct of this year's interest on the loans before the
   *  new one, kr. Left out = worked out (`oldLoanInterest`). */
  priorLoanInterest?: number;
}

export type MoveError =
  | 'noHome' | 'whichHome' | 'closedSale' | 'address' | 'sameHome' | 'date' | 'future' | 'dateOrder' | 'salePrice' | 'purchasePrice' | 'loan' | 'priorInterest' | 'notCurrent' | 'coOwners';

/** What a move writes; everything else stays as it is. */
export interface MovePlan {
  ok: true;
  /** The sold home as it will be stored. */
  sold: Residence;
  /** The sold home as it is stored now. */
  soldBefore: Residence;
  /** The new home as it will be stored. */
  home: Residence;
  /** The new home's entry as it is now, when it was already in the history. */
  homeBefore?: Residence;
  residences: Residence[];
  houseValue: number;
  houseDebt: number;
  coOwners: CoOwner[];
  /** The spouse was a marked co-owner, and the new home's one row for several
   *  people cannot be known to be them: the user must mark the spouse again. */
  spouseMarkLost: boolean;
  homeowner: HomeownerData;
}

const finiteOr0 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const sameAddress = (a: string, b: string) => {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(a) === norm(b);
};
/** Date keys compared at the precision both have ('2026-05' equals '2026-05-20'). */
const isBefore = (a: string, b: string) => {
  const n = Math.min(a.length, b.length);
  return a.slice(0, n) < b.slice(0, n);
};

/** The homes the user can be selling: every home not moved out of, the current
 *  one first; when all are closed, the one the app still reads as current. Its
 *  sale is then already recorded, and a move leaves it as it is. */
export function sellableHomes(residences: Residence[]): Residence[] {
  const current = currentResidence(residences);
  if (!current) return [];
  return [current, ...sortResidences(residences).filter(r => r !== current && isOpenResidence(r))];
}

/** Your share of the next home, 0..1, as the page's loan calculator uses it. */
const nextShare = (s: MoveState) => calcTransitionNewLoan(s.transition, finiteOr0(s.assets.houseDebt), s.loan, ownershipShares(s.assets)).nextHomeShare;

/**
 * The whole new mortgage to suggest. The page's "nytt lånebehov" is the user's
 * own part, so with co-owners it is scaled up by the loan share they will have.
 * Never more than the price: an uneven loan share would else scale it past that.
 */
export function suggestedNewLoan(s: MoveState, month: string = currentMonthKey()): number {
  const mine = calcTransitionNewLoan(s.transition, finiteOr0(s.assets.houseDebt), s.loan, ownershipShares(s.assets, month)).newLoanNeeded;
  const next = nextHomeCoOwners(s.assets.coOwners ?? [], nextShare(s) * 100, month, { id: 'next', name: '' });
  const share = next ? ownershipShares({ coOwners: next }, month).debt : 1;
  return Math.round(Math.min(finiteOr0(share > 0 ? mine / share : mine), finiteOr0(s.loan.kjoepesum)));
}

/**
 * What the user can deduct on the old loan in the year of the move: its interest
 * from January to the month it was sold (`end`), with its past rates and
 * recorded balances, at the user's share of it then. An earlier move in the same
 * year is added. Undefined when it is not known: the balance was already set to
 * 0 with no month recorded before it, or the loan is new this year and the
 * interest before it was never given.
 */
export function oldLoanInterest(s: MoveState, end: string, month: string): number | undefined {
  const year = month.slice(0, 4);
  const old = currentMortgage('transitioning', s.assets, s.homeowner, s.transition, month, s.snapshots, end);
  if (loanYear(s.homeowner, s.residences, month).priorMissing) return undefined;
  const earlier = old.priorLoanInterest ?? 0;
  if (end < year || (old.fullBalance === 0 && !Object.entries(s.snapshots ?? {}).some(([m, snap]) => (
    m >= addMonthsKey(`${year}-01`, -1) && finiteOr0(snap?.assets?.houseDebt) > 0)))) return earlier;
  if (old.yearInterest === undefined) return undefined;
  return Math.round(old.yearInterest * interestDeductionShare(s.profile, s.region ?? 'no', s.assets, end) + earlier);
}

/**
 * The figure to suggest for the interest on the loan before this one, when the
 * user sets the start month `startDate` of a loan they had already (they
 * refinanced it in the same home): the interest until then, from the terms in
 * `s`, as they were before the change, and the rates it was worked out at (the user
 * can have typed the new one already). Undefined when there is nothing to
 * suggest: not this year, a figure is stored, or the loan was new this year.
 */
export function refinancedLoanInterest(s: MoveState, startDate: string, month: string): { amount: number; ratesPct: number[] } | undefined {
  if (startDate.slice(0, 4) !== month.slice(0, 4) || startDate > month || loanYear(s.homeowner, s.residences, month).asksPrior) return undefined;
  if (!loanYear({ ...s.homeowner, startDate }, s.residences, month).priorMissing) return undefined;
  const end = startDate.slice(0, 7);
  const amount = oldLoanInterest(s, end, month);
  if (!amount) return undefined;
  const { ratePct, rateHistory } = currentMortgage('homeowner', s.assets, s.homeowner, s.transition, month);
  const months = Array.from({ length: Number(end.slice(5)) }, (_, i) => addMonthsKey(end, -i)).reverse();
  return { amount, ratesPct: [...new Set(months.map(m => rateAt(rateHistory, ratePct, m)))] };
}

/**
 * Plan a completed move in `month` (today's month: the balances written are
 * today's). Nothing is guessed: a move that would rewrite the wrong home, make
 * a second entry for the new one or leave another home as the current one is
 * refused.
 */
export function planMove(
  s: MoveState,
  input: MoveInput,
  month: string,
  ids: { residence: string; coOwner: { id: string; name: string } },
): MovePlan | { ok: false; error: MoveError } {
  const fail = (error: MoveError) => ({ ok: false as const, error });
  const residences = s.residences ?? [];
  const sellable = sellableHomes(residences);
  if (sellable.length === 0) return fail('noHome');
  if (input.soldId === undefined && (sellable.length > 1 || !isOpenResidence(sellable[0]))) return fail('whichHome');
  const sold = input.soldId === undefined ? sellable[0] : sellable.find(r => r.id === input.soldId);
  if (!sold) return fail('noHome');

  const address = input.address.trim();
  if (!address) return fail('address');
  if (sameAddress(address, sold.address)) return fail('sameHome');

  const moveOutDate = normalizeMonthOrDay(input.moveOutDate, 'day');
  const moveInDate = normalizeMonthOrDay(input.moveInDate, 'day');
  if (!moveOutDate || !moveInDate) return fail('date');
  if (moveOutDate.slice(0, 7) > month || moveInDate.slice(0, 7) > month) return fail('future');
  // A recorded sale is a fact: only a missing price can be filled in.
  const closed = !isOpenResidence(sold);
  if (closed && (isBefore(moveOutDate, sold.moveOutDate!) || isBefore(sold.moveOutDate!, moveOutDate)
    || (input.salePrice !== null && sold.salePrice != null && input.salePrice !== sold.salePrice))) return fail('closedSale');
  if (!closed && sold.moveInDate && isBefore(moveOutDate, sold.moveInDate)) return fail('dateOrder');

  if (input.salePrice !== null && !isAmount(input.salePrice)) return fail('salePrice');
  // The price becomes the home's value, so 0 would wipe it from net worth.
  if (!isAmount(input.purchasePrice) || input.purchasePrice === 0) return fail('purchasePrice');
  if (!isAmount(input.loanAmount)) return fail('loan');
  if (input.priorLoanInterest !== undefined && !isAmount(input.priorLoanInterest)) return fail('priorInterest');

  const soldAfter: Residence = { ...sold, moveOutDate: closed ? sold.moveOutDate : moveOutDate, salePrice: input.salePrice ?? sold.salePrice ?? null };
  const known = residences.find(r => r !== sold && isOpenResidence(r) && sameAddress(r.address, address));
  const homeFields = { purchasePrice: input.purchasePrice, moveInDate, moveOutDate: null };
  const home: Residence = known ? { ...known, ...homeFields } : { id: ids.residence, address, ...homeFields };
  // First in the list: on the same take-over date the first one is the current home.
  const next = [home, ...residences.filter(r => r !== known).map(r => (r === sold ? soldAfter : r))];
  if (currentResidence(next) !== home) return fail('notCurrent');

  const coOwners = nextHomeCoOwners(s.assets.coOwners ?? [], nextShare(s) * 100, month, ids.coOwner);
  if (!coOwners) return fail('coOwners');

  const marked = (list: CoOwner[] | undefined) => activeCoOwners(list, month).some(c => c.spouse);
  const spouseMarkLost = marked(s.assets.coOwners) && activeCoOwners(coOwners, month).length > 0 && !marked(coOwners);

  const priorInterest = input.priorLoanInterest ?? oldLoanInterest(s, soldAfter.moveOutDate!.slice(0, 7), month);

  // The old loan's account name, type, past rates and notified rate go with it.
  const { accountLabel: _label, notifiedRate: _rate, notifiedRateFrom: _from, rateHistory: _past, loanType: _type, priorLoanInterest: _prior, ...kept } = s.homeowner ?? ({} as HomeownerData);
  return {
    ok: true,
    sold: soldAfter,
    soldBefore: sold,
    home,
    ...(known ? { homeBefore: known } : {}),
    residences: next,
    houseValue: input.purchasePrice,
    houseDebt: input.loanAmount,
    coOwners,
    spouseMarkLost,
    homeowner: {
      ...kept,
      originalLoanAmount: input.loanAmount,
      rente: finiteOr0(s.loan.rente),
      nedbetalingstid: finiteOr0(s.loan.nedbetalingstid),
      termingebyr: finiteOr0(s.loan.termingebyr),
      ...(s.loan.loanType === 'serial' ? { loanType: s.loan.loanType } : {}),
      nedbetalingstidAsOf: month,
      currentMortgageBalanceAsOf: month,
      startDate: moveInDate.slice(0, 7),
      loanSince: month,
      ...(priorInterest !== undefined ? { priorLoanInterest: { year: Number(month.slice(0, 4)), amount: priorInterest } } : {}),
    },
  };
}

/** The fixed expenses after the move: one that followed the old loan follows a serial new
 *  one, or stops at the new monthly payment (followersAfterLoanChange). */
export function movedFollowers(expenses: FixedExpense[], plan: MovePlan, debts: readonly Debt[], month: string): FixedExpense[] {
  const assets = { houseDebt: plan.houseDebt, coOwners: plan.coOwners };
  return followersAfterLoanChange(expenses, currentMortgage('homeowner', assets, plan.homeowner, undefined, month), debts,
    { share: ownershipShares(assets, month).debt, fee: plan.homeowner.termingebyr, replaced: true });
}

/**
 * What the move leaves for the user's savings, kr: their part of the sale (after
 * the sale costs and the old loan) plus their part of the new loan, less their
 * part of the price. Negative = taken from savings; null without a sale price.
 * Bridge loan and purchase costs are not in it. Shown, never written: the app
 * does not know which account the money goes through.
 */
export function savingsAdjustment(s: MoveState, plan: MovePlan, month: string): number | null {
  const price = plan.sold.salePrice;
  if (price == null) return null;
  const oldLoan = finiteOr0(s.assets.houseDebt);
  const { netProceeds } = calcNetSaleProceeds(
    price, oldLoan, finiteOr0(s.transition.agentFeePercent), finiteOr0(s.transition.documentFee), finiteOr0(s.transition.otherSaleCosts),
  );
  const mine = ownershipShares({ coOwners: plan.coOwners }, month);
  return Math.round(mySaleProceeds(netProceeds, oldLoan, ownershipShares(s.assets, month)) + plan.houseDebt * mine.debt - plan.houseValue * mine.own);
}
