/**
 * "Mister største kunde": a share of the billed hours is gone for some months of
 * the model year. The months do not weigh the same: each one counts with its
 * working days, with the holiday taken in July (3 of 5 weeks), August (1) and
 * December (1). An estimate, the same one the approved plan uses.
 */
import { publicHolidays } from '../norwegianCalendar';
import { coerceNumber } from '../sanitizePayload';

export interface CompanyClientLoss {
  /** The scenario is on. Off: the fields wait for the next time it is chosen. */
  active: boolean;
  /** Share of the delivery groups' hours at the client, %. */
  sharePct: number;
  /** Months without a new assignment (whole months). */
  months: number;
  /** The first month without the client, 1-12. Months after December are outside the model year. */
  fromMonth: number;
}

/** What the fields start at the first time the scenario is chosen. */
export const DEFAULT_CLIENT_LOSS: CompanyClientLoss = { active: false, sharePct: 20, months: 4, fromMonth: 3 };
export const CLIENT_LOSS_MAX_MONTHS = 12;

/** Share of the holiday days taken in a month (0 = January). */
const HOLIDAY_SHARE: Record<number, number> = { 6: 3 / 5, 7: 1 / 5, 11: 1 / 5 };

/** Each month's share of the year's working hours; the 12 add up to 1. */
export function monthHourShares(year: number, holidayDays: number): number[] {
  const free = new Set(publicHolidays(year));
  const days = Array<number>(12).fill(0);
  for (let d = new Date(Date.UTC(year, 0, 1)); d.getUTCFullYear() === year; d.setUTCDate(d.getUTCDate() + 1)) {
    const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
    if (!weekend && !free.has(d.toISOString().slice(0, 10))) days[d.getUTCMonth()] += 1;
  }
  const worked = days.map((n, m) => Math.max(0, n - Math.max(0, holidayDays) * (HOLIDAY_SHARE[m] ?? 0)));
  const total = worked.reduce((s, n) => s + n, 0);
  return worked.map((n) => (total > 0 ? n / total : 1 / 12));
}

/** The part of a month's hours (0 = January) that the loss takes, 0-1. */
export const lostShare = (loss: Omit<CompanyClientLoss, 'active'> | undefined, month: number): number =>
  (loss && month >= loss.fromMonth - 1 && month < loss.fromMonth - 1 + loss.months ? loss.sharePct / 100 : 0);

/** The part of the year's billed hours that is left, 0-1. */
export function hoursKept(loss: Omit<CompanyClientLoss, 'active'>, year: number, holidayDays: number): number {
  const gone = monthHourShares(year, holidayDays).slice(loss.fromMonth - 1, loss.fromMonth - 1 + loss.months);
  return Math.max(0, 1 - gone.reduce((s, w) => s + w, 0) * loss.sharePct / 100);
}

/** A stored loss in range, or null when there is none. Never on with a value that had to be guessed. */
export function sanitizeClientLoss(v: unknown): CompanyClientLoss | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const x = v as Record<string, unknown>;
  const read = { sharePct: coerceNumber(x.sharePct), months: coerceNumber(x.months), fromMonth: coerceNumber(x.fromMonth) };
  const within = (n: number | undefined, fallback: number, lo: number, hi: number) => (n === undefined ? fallback : Math.min(hi, Math.max(lo, n)));
  return {
    active: x.active === true && Object.values(read).every((n) => n !== undefined),
    sharePct: within(read.sharePct, DEFAULT_CLIENT_LOSS.sharePct, 0, 100),
    months: Math.round(within(read.months, DEFAULT_CLIENT_LOSS.months, 0, CLIENT_LOSS_MAX_MONTHS)),
    fromMonth: Math.round(within(read.fromMonth, DEFAULT_CLIENT_LOSS.fromMonth, 1, 12)),
  };
}
