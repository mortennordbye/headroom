// What a spouse changes in the user's own tax figures. The app models one
// person: a spouse is known only by a net-wealth figure and by the mark on their
// co-owner row, and nothing of theirs counts in the user's net worth or budget.
//
// Who counts: spouses and registered partners, from the year after the wedding
// (skatteloven § 2-12 letter a taxes them separately in the year itself) and
// while they are not separated (letter b). Cohabitants only when they are
// "meldepliktige samboere" (§ 2-16: one has a pension from folketrygden, and
// they have or had children together or were married to each other); then
// §§ 2-10 to 2-15 apply to them too. All other cohabitants are taxed as single.
//
// - Wealth tax: joint assessment, see `calcWealthTax` (norwegianTax.ts).
// - Interest: income is taxed separately (§ 2-11), but spouses choose who
//   deducts capital costs, whoever owes the debt (Skatte-ABC E-2-4.3.1). Business
//   debt is the exception (E-2-13.6); the app has none. Others who share a loan
//   deduct their own part only.
import type { Assets } from '../context/FinanceContext';
import { activeCoOwners, ownershipShares, spouseDebtShare } from './ownership';
import type { Region, SpouseWealth } from './norwegianTax';
import type { Profile } from './profile';

type SpouseFields = Pick<Profile, 'civilStatus' | 'spouseNetWealth' | 'interestSharePct'>;

/** True when the user is taxed as married. Norway only; an unknown value reads as single. */
export function taxedAsSpouses(profile: SpouseFields | null | undefined, region: Region = 'no'): boolean {
  return region === 'no' && profile?.civilStatus === 'married';
}

/** The `spouse` input of the wealth-tax calculations; undefined for a single person. */
export function spouseWealthOf(profile: SpouseFields | null | undefined, region: Region = 'no'): SpouseWealth | undefined {
  if (!taxedAsSpouses(profile, region)) return undefined;
  const v = profile?.spouseNetWealth;
  return { netWealth: typeof v === 'number' && Number.isFinite(v) ? v : null };
}

/** How spouses split the interest on the home's loan. */
export interface InterestSplit {
  /** The spouse's part (0..1) of the whole loan: the co-owner marked as spouse. */
  spouseDebtShare: number;
  /** The part of the couple's interest the user deducts, 0-100 %. */
  pct: number;
}

/** True when others have a part of the loan at `month` and none of them is marked
 *  as the spouse. Then the couple's interest is not known (the spouse can be one
 *  of them), so a chosen part is not used. */
export function spouseNotMarked(assets: Pick<Assets, 'coOwners'> | null | undefined, month?: string): boolean {
  const active = activeCoOwners(assets?.coOwners, month);
  return ownershipShares(assets, month).debt < 1 && !active.some(c => c.spouse);
}

/** The spouses' interest split at `month`, or null when the user is single, has
 *  not chosen one or must mark the spouse first (`spouseNotMarked`): then the
 *  user deducts the interest on their own part. */
export function interestSplitOf(
  profile: SpouseFields | null | undefined, region: Region, assets: Pick<Assets, 'coOwners'> | null | undefined, month?: string,
): InterestSplit | null {
  const pct = profile?.interestSharePct;
  if (!taxedAsSpouses(profile, region) || typeof pct !== 'number' || !Number.isFinite(pct)) return null;
  if (spouseNotMarked(assets, month)) return null;
  return { spouseDebtShare: spouseDebtShare(assets, month), pct: Math.min(100, Math.max(0, pct)) };
}

/** The part (0..1) of the whole loan's interest the user deducts. */
export function interestDeductionShare(
  profile: SpouseFields | null | undefined, region: Region, assets: Pick<Assets, 'coOwners'> | null | undefined, month?: string,
): number {
  const own = ownershipShares(assets, month).debt;
  const split = interestSplitOf(profile, region, assets, month);
  return split ? (own + split.spouseDebtShare) * (split.pct / 100) : own;
}
