/**
 * "Ny ansettelse": people who start in a month of the model year. They have pay
 * from the first day and bill little at first. The pay, the rate and the billable
 * share are the group's own; the start-up time, its even rise and the one-time
 * cost are estimates from the approved plan.
 *
 * It is a what-if beside the levers, never written into the groups. `calcCompany`
 * adds it to the year as rows of its own (ids below).
 */
import { monthHourShares, lostShare, type CompanyClientLoss } from './companyClientLoss';
import type { CompanyGroup, CompanyModel } from './companyCost';
import { coerceNumber } from '../sanitizePayload';

export interface CompanyHire {
  /** On. Off: the fields wait for the next time. */
  active: boolean;
  /** The model year `fromMonth` is in. In another year the hire is not used. */
  year: number;
  /** A delivery group. */
  groupId: string;
  /** People, decimals allowed. */
  count: number;
  /** 1-12. */
  fromMonth: number;
  /** Months until they bill as the group (whole months). 0: from the first day. */
  rampMonths: number;
  /** Recruiting, equipment and training, kr per person, in the first month. */
  onceEach: number;
}

export const DEFAULT_HIRE: Omit<CompanyHire, 'year' | 'groupId'> = { active: false, count: 1, fromMonth: 4, rampMonths: 3, onceEach: 100_000 };
export const HIRE_RANGES = {
  count: { min: 0, max: 1_000 },
  fromMonth: { min: 1, max: 12 },
  rampMonths: { min: 0, max: 12 },
  onceEach: { min: 0, max: 1e9 },
} as const;
type HireNumber = keyof typeof HIRE_RANGES;

/** The ids of the hire's own rows in a result: the people, and the one-time cost. */
export const HIRE_GROUP_ID = '__hire';
export const HIRE_COST_ID = '__hire-once';

/** A field's value moved into its range. */
export function clampHireField(key: HireNumber, v: number): number {
  const { min, max } = HIRE_RANGES[key];
  const n = Math.min(max, Math.max(min, v));
  return key === 'fromMonth' || key === 'rampMonths' ? Math.round(n) : n;
}

/** Why a hire that is on does not count: another year, or no such delivery group. Null when it counts, or is off. */
export function hireProblem(hire: CompanyHire | undefined, groups: CompanyGroup[], year: number): 'year' | 'group' | null {
  if (!hire?.active) return null;
  if (hire.year !== year) return 'year';
  return groups.some((g) => g.id === hire.groupId && g.kind === 'delivery') ? null : 'group';
}

/** The hire that counts in the model year, with its group; null when none does. */
export function hireInUse(hire: CompanyHire | undefined, groups: CompanyGroup[], year: number): { hire: CompanyHire; group: CompanyGroup } | null {
  const group = groups.find((g) => g.id === hire?.groupId);
  return hire?.active && hire.count > 0 && group && hireProblem(hire, groups, year) === null ? { hire, group } : null;
}

/** The delivery group a new hire starts with: yours, else the first one. */
export const firstHireGroup = (model: Pick<CompanyModel, 'groups' | 'selfGroupId'>) =>
  (model.groups.find((g) => g.id === model.selfGroupId && g.kind === 'delivery') ?? model.groups.find((g) => g.kind === 'delivery'))?.id ?? null;

/** What they bill in month `k` from the start (0 = the first), as a part of the group's share: 0, 1/3, 2/3 and 1 with 3 months. */
export const rampShare = (hire: Pick<CompanyHire, 'rampMonths'>, k: number): number =>
  (k < 0 ? 0 : hire.rampMonths <= 0 ? 1 : Math.min(1, k / hire.rampMonths));

/** The part of the year they are employed, 0-1. */
export const hirePartOfYear = (hire: Pick<CompanyHire, 'fromMonth'>) => (13 - hire.fromMonth) / 12;

/** The part of a full year's billed hours that is billed in each month (0 = January) of the model year. */
export function hireHours(hire: CompanyHire, loss: CompanyClientLoss | undefined, year: number, holidayDays: number): number[] {
  return monthHourShares(year, holidayDays).map((h, m) => h * rampShare(hire, m - hire.fromMonth + 1) * (1 - lostShare(loss, m)));
}

/** A stored hire in range, or null when there is none. Never on with a value that had to be guessed. */
export function sanitizeHire(v: unknown): CompanyHire | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const x = v as Record<string, unknown>;
  const keys = Object.keys(HIRE_RANGES) as HireNumber[];
  const read = Object.fromEntries(keys.map((k) => [k, coerceNumber(x[k])])) as Record<HireNumber, number | undefined>;
  const year = coerceNumber(x.year);
  const field = (k: HireNumber) => clampHireField(k, read[k] ?? DEFAULT_HIRE[k]);
  return {
    active: x.active === true && typeof x.groupId === 'string' && year !== undefined && keys.every((k) => read[k] !== undefined),
    year: Math.round(year ?? 0),
    groupId: typeof x.groupId === 'string' ? x.groupId : '',
    count: field('count'), fromMonth: field('fromMonth'), rampMonths: field('rampMonths'), onceEach: field('onceEach'),
  };
}
