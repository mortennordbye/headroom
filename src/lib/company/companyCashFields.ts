/**
 * The six fields of "Penger på konto, måned for måned" (companyCash.ts). Each is
 * stored only when the user has set it; the rest follow CASH_DEFAULTS.
 */
import { coerceNumber } from '../sanitizePayload';

export interface CompanyCashFields {
  /** Money in the bank on 1 January, kr. */
  opening: number;
  /** Days from the invoice to the client's payment. */
  payDays: number;
  /** The buffer to hold, in months of running costs. */
  bufferMonths: number;
  /** The months (1-12) in which holiday pay, bonus and dividend for the year before are paid. */
  holidayMonth: number;
  bonusMonth: number;
  dividendMonth: number;
}

export const CASH_DEFAULTS: CompanyCashFields = { opening: 0, payDays: 30, bufferMonths: 1, holidayMonth: 6, bonusMonth: 3, dividendMonth: 5 };

/** What is stored: only the fields the user has set. The money in the bank has the year whose 1 January it is for. */
export type StoredCashFields = Partial<CompanyCashFields> & { openingYear?: number };
export const OPENING_YEAR_RANGE = { min: 2000, max: 2100 };

/** Lowest and highest value of each field; `whole` ones are rounded. */
export const CASH_RANGES: Record<keyof CompanyCashFields, { min: number; max: number; whole?: true }> = {
  opening: { min: -1e12, max: 1e12 },
  payDays: { min: 0, max: 365, whole: true },
  bufferMonths: { min: 0, max: 24 },
  holidayMonth: { min: 1, max: 12, whole: true },
  bonusMonth: { min: 1, max: 12, whole: true },
  dividendMonth: { min: 1, max: 12, whole: true },
};
export const CASH_KEYS = Object.keys(CASH_RANGES) as (keyof CompanyCashFields)[];

export function clampCashField(key: keyof CompanyCashFields, v: number): number {
  const { min, max, whole } = CASH_RANGES[key];
  const n = Math.min(max, Math.max(min, v));
  return whole ? Math.round(n) : n;
}

/**
 * The stored fields in range; one that cannot be read is dropped and gets its default.
 * The amount on 1 January needs its year, and the year its amount. Null when none is left.
 */
export function sanitizeCashFields(v: unknown): StoredCashFields | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: StoredCashFields = {};
  for (const k of CASH_KEYS) {
    const n = coerceNumber((v as Record<string, unknown>)[k]);
    if (n !== undefined) out[k] = clampCashField(k, n);
  }
  const year = Math.round(coerceNumber((v as Record<string, unknown>).openingYear) ?? NaN);
  if (out.opening !== undefined && year >= OPENING_YEAR_RANGE.min && year <= OPENING_YEAR_RANGE.max) out.openingYear = year;
  else delete out.opening;
  return Object.keys(out).length ? out : null;
}
