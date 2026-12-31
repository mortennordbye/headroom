// Optional user profile — a small identity block that's mostly extra context for
// the AI assistant. Kept in src/lib (not FinanceContext) so payloadRegistry can
// import DEFAULT_PROFILE without a circular value import.

export interface Profile {
  /** Display name; blank by default. */
  name?: string;
  /** Full date of birth 'YYYY-MM-DD'. Age is derived, never stored; the year is
   *  the single source for the Pension page's birth year. */
  birthDate?: string;
  /** How much risk the user accepts. Unset reads as 'medium', so the advice
   *  for a user who never picked one is the same as before the field existed. */
  riskProfile?: RiskProfile;
  /** 'variable' for self-employed or commission pay. Unset reads as 'stable'. */
  incomeStability?: IncomeStability;
  /** 'married' = taxed as spouses (src/lib/spouse.ts). Unset reads as 'single'. */
  civilStatus?: CivilStatus;
  /** The spouse's own net wealth for tax, kr (negative when they owe more than
   *  they own). Unset = not known. */
  spouseNetWealth?: number;
  /** The part of the couple's mortgage interest the user deducts, 0-100 %.
   *  Unset = the user's own share of the loan. */
  interestSharePct?: number;
}

export type CivilStatus = 'single' | 'married';
export const CIVIL_STATUSES: readonly CivilStatus[] = ['single', 'married'];

export type RiskProfile = 'low' | 'medium' | 'high';
export type IncomeStability = 'stable' | 'variable';
export const RISK_PROFILES: readonly RiskProfile[] = ['low', 'medium', 'high'];
export const INCOME_STABILITIES: readonly IncomeStability[] = ['stable', 'variable'];

export const DEFAULT_PROFILE: Profile = {};

/** Four-digit birth year from a 'YYYY-MM-DD' string, or 0 when absent/invalid. */
export function birthYearFrom(birthDate: string | undefined): number {
  if (!birthDate) return 0;
  const year = Number(birthDate.slice(0, 4));
  return Number.isInteger(year) && year > 1900 ? year : 0;
}

/** The stored risk profile, or null when unset or unknown (then read as 'medium'). */
export function riskProfileOf(profile: Pick<Profile, 'riskProfile'> | undefined): RiskProfile | null {
  const v = profile?.riskProfile;
  return v && RISK_PROFILES.includes(v) ? v : null;
}

/** The stored income stability, or null when unset or unknown (then read as 'stable'). */
export function incomeStabilityOf(profile: Pick<Profile, 'incomeStability'> | undefined): IncomeStability | null {
  const v = profile?.incomeStability;
  return v && INCOME_STABILITIES.includes(v) ? v : null;
}

export interface BufferBand {
  /** Months of expenses the buffer should cover at least. */
  minMonths: number;
  /** Months of expenses where the buffer counts as strong. */
  targetMonths: number;
}

/**
 * The emergency-fund band, in months of expenses, for a risk profile.
 *
 * The common personal-finance guidance (Norwegian banks and most consumer
 * sources) is a buffer of 3 to 6 months of necessary expenses. That band is
 * the 'medium' profile and the value for an unset profile, so nothing changes
 * for a user who has not picked one.
 * - 'low' (wants safety first): at least 6 months, strong at 9.
 * - 'high' (accepts more risk): the 3-month floor stays, strong at 4, so less
 *   cash is held back from investing.
 * - Variable income (self-employed, commission) adds 3 months to both ends: the
 *   income itself can drop for months, and the self-employed have no sick pay for
 *   the first 16 days and no unemployment benefit from NAV, so the usual advice
 *   for them is 6 to 12 months.
 * An unknown value (for example from an old or hand-edited backup) reads as unset.
 */
export function bufferBandFor(profile: Pick<Profile, 'riskProfile' | 'incomeStability'> | undefined): BufferBand {
  const risk = riskProfileOf(profile);
  const base: BufferBand =
    risk === 'low' ? { minMonths: 6, targetMonths: 9 }
    : risk === 'high' ? { minMonths: 3, targetMonths: 4 }
    : { minMonths: 3, targetMonths: 6 };
  const extra = incomeStabilityOf(profile) === 'variable' ? 3 : 0;
  return { minMonths: base.minMonths + extra, targetMonths: base.targetMonths + extra };
}
