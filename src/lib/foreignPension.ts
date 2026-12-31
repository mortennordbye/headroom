// Pension earned in another country: an account with a balance (for example a
// 401(k), an IRA or a workplace pension) or a pension that is paid from an age
// (for example a state pension). It joins the OTP/IPS/PKB figures and the
// retirement income; the user types kroner. Pure + unit-tested.
//
// Tax. A resident of Norway is taxed on pension from abroad (skatteloven § 5-1,
// § 5-40 and § 5-42), so a row is taxed as the other pension unless the user
// says otherwise. The tax treaty with the country can give the tax to the other
// state or split it (skatteetaten.no, samhandlingsrutine Nav-Skatteetaten utland,
// "Særlig om pensjon og uføreytelse"). There is no treaty engine here: the user
// picks tax-free or a percent instead. Such a pension still counts in the pension
// tax credit and the trygdeavgift (calcPensionIncomeTax). An account that is not
// pension (`isNotPension`) counts in neither.
//
// Wealth. The right to a pension is not taxable wealth (skatteloven § 4-2), as
// for OTP. An account the owner controls is another case: Skatteklagenemnda,
// stor avdeling, 01 NS 16/2016 found that a US IRA is neither pension nor IPS, so
// a withdrawal is not taxed, the return is taxed as it comes, and the balance
// counts in the wealth tax. That yearly tax is not in any figure, so the user
// types the return after tax. Skatteetaten's exit-tax page puts IRA and 401(k)
// accounts in the same group when they are seen as a regular investment account. So
// `inWealthTax` is a choice per account, off by default. The balance counts in full.
// Like OTP it stays out of net worth: it is locked until the start age.

import { coerceNumber } from './sanitizePayload';
import { inTodaysKroner } from './inflation';

export type ForeignPensionTax = 'pension' | 'free' | 'percent';

export interface ForeignPension {
  id: string;
  name: string;
  country: string;
  kind: 'account' | 'income';
  /** kr. An account's balance today, or an income's pension per `per` in today's kroner. */
  amount: number;
  /** Income only. Absent = 'year'. */
  per?: 'month' | 'year';
  /** Age at the first payment. */
  startAge: number;
  /** Account only: expected yearly return, %. */
  growthRate?: number;
  /** Account only: years it is paid out over. */
  payoutYears?: number;
  tax: ForeignPensionTax;
  /** With tax 'percent': the income tax in all countries, % of the payout. Trygdeavgift comes on top. */
  taxPct?: number;
  /** Account only: the balance counts in the wealth tax. Absent = no. */
  inWealthTax?: boolean;
  /** The user's note of the foreign amount. Not used in any figure. */
  currency?: string;
  foreignAmount?: number;
}

export const FOREIGN_PENSION_RANGES = {
  startAge: [50, 80],
  growthRate: [0, 12],
  payoutYears: [1, 40],
  taxPct: [0, 100],
} as const;
export const FOREIGN_PENSION_DEFAULTS = { startAge: 67, growthRate: 5, payoutYears: 10 } as const;
export const MAX_FOREIGN_PENSIONS = 50;

/** The name or country of a stored row that has none, so that it can be shown and sent back. */
const UNNAMED = '–';

const TAXES: readonly ForeignPensionTax[] = ['pension', 'free', 'percent'];

const inRange = (v: unknown, [min, max]: readonly [number, number], fallback: number): number => {
  const n = coerceNumber(v);
  return n === undefined ? fallback : Math.min(max, Math.max(min, n));
};

const textOr = (v: unknown) => (typeof v === 'string' && v.trim() ? v : UNNAMED);

/**
 * The stored rows as usable figures: a row without an id is dropped, numbers are
 * coerced into their range, and fields the row's kind or tax does not use are
 * left out. Every reader goes through this, so a hand-edited blob gives no NaN.
 */
export function readForeignPensions(raw: unknown): ForeignPension[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_FOREIGN_PENSIONS).flatMap((row): ForeignPension[] => {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) return [];
    const kind = row.kind === 'income' ? 'income' : 'account';
    const tax = TAXES.includes(row.tax) ? row.tax as ForeignPensionTax : 'pension';
    const foreignAmount = coerceNumber(row.foreignAmount);
    return [{
      id: row.id,
      name: textOr(row.name),
      country: textOr(row.country),
      kind,
      amount: Math.max(0, coerceNumber(row.amount) ?? 0),
      startAge: Math.round(inRange(row.startAge, FOREIGN_PENSION_RANGES.startAge, FOREIGN_PENSION_DEFAULTS.startAge)),
      tax,
      ...(tax === 'percent' ? { taxPct: inRange(row.taxPct, FOREIGN_PENSION_RANGES.taxPct, 0) } : {}),
      ...(kind === 'account'
        ? {
            growthRate: inRange(row.growthRate, FOREIGN_PENSION_RANGES.growthRate, FOREIGN_PENSION_DEFAULTS.growthRate),
            payoutYears: Math.round(inRange(row.payoutYears, FOREIGN_PENSION_RANGES.payoutYears, FOREIGN_PENSION_DEFAULTS.payoutYears)),
            ...(row.inWealthTax === true ? { inWealthTax: true } : {}),
          }
        : { per: row.per === 'month' ? 'month' : 'year' }),
      ...(typeof row.currency === 'string' && row.currency ? { currency: row.currency } : {}),
      ...(foreignAmount !== undefined && foreignAmount >= 0 ? { foreignAmount } : {}),
    }];
  });
}

/**
 * An account that is an investment account and not pension (01 NS 16/2016): the
 * user marked the withdrawal tax-free, or gave it a percent and lets the balance
 * count in the wealth tax. The percent is then its only tax. The right to a pension
 * is not taxable wealth (skatteloven § 4-2), so a percent without that mark is pension.
 */
export const isNotPension = (r: ForeignPension) =>
  r.kind === 'account' && (r.tax === 'free' || (r.tax === 'percent' && r.inWealthTax === true));

/** The pension fields that place a payout in time. */
export interface ForeignPensionPerson {
  birthYear: number;
  retirementAge: number;
  foreignPensions?: ForeignPension[];
}

/** The age now, or null when no birth year is set. */
const ageIn = (p: { birthYear: number }, year: number) => (p.birthYear > 1900 ? year - p.birthYear : null);

/** The account's age at the first payment still to come, and at the end of the payout. */
function payoutSpan(row: ForeignPension, age: number) {
  const end = row.startAge + (row.payoutYears ?? FOREIGN_PENSION_DEFAULTS.payoutYears);
  return { first: Math.max(row.startAge, age), end };
}

/**
 * An account's balance `years` from now. It grows until the first payment, then
 * falls in equal parts to 0, with no return while it is paid out (as the
 * OTP/IPS payout). With no birth year (`age` null) it only grows. So does a balance
 * left after the payout period (`payoutPeriodOver`): the ages are out of date, and
 * the money is still there.
 */
function accountBalance(row: ForeignPension, age: number | null, years: number): number {
  const growth = row.growthRate ?? FOREIGN_PENSION_DEFAULTS.growthRate;
  const grown = (y: number) => row.amount * (1 + growth / 100) ** y;
  if (age === null) return grown(years);
  const { first, end } = payoutSpan(row, age);
  if (age + years <= first || end <= first) return grown(years);
  return grown(first - age) * Math.max(0, end - (age + years)) / (end - first);
}

/** An account that still has a balance although its payout period is over: the user must correct one of them. */
export function payoutPeriodOver(row: ForeignPension, birthYear: number, currentYear: number): boolean {
  const age = ageIn({ birthYear }, currentYear);
  return row.kind === 'account' && row.amount > 0 && age !== null && payoutSpan(row, age).end <= age;
}

/** The accounts' summed balance today. */
export function foreignAccountsBalance(raw: unknown): number {
  return readForeignPensions(raw).reduce((s, r) => s + (r.kind === 'account' ? r.amount : 0), 0);
}

/** The accounts' summed balance `years` from now. */
export function foreignAccountsTotal(p: ForeignPensionPerson, currentYear: number, years: number): number {
  return readForeignPensions(p.foreignPensions)
    .filter(r => r.kind === 'account')
    .reduce((s, r) => s + accountBalance(r, ageIn(p, currentYear), years), 0);
}

/** The accounts' balance today that counts in the wealth tax. */
export function foreignTaxedWealth(raw: unknown): number {
  return readForeignPensions(raw).reduce((s, r) => s + (r.inWealthTax ? r.amount : 0), 0);
}

/** The same for year 0 (today) to `years`. [] when no account counts. */
export function foreignWealthByYear(p: ForeignPensionPerson | undefined, currentYear: number, years: number): number[] {
  const rows = readForeignPensions(p?.foreignPensions).filter(r => r.inWealthTax);
  if (!p || rows.length === 0) return [];
  const age = ageIn(p, currentYear);
  return Array.from({ length: years + 1 }, (_, y) => rows.reduce((s, r) => s + accountBalance(r, age, y), 0));
}

export interface ForeignPayout {
  id: string;
  name: string;
  kind: ForeignPension['kind'];
  startAge: number;
  tax: ForeignPensionTax;
  taxPct?: number;
  /** See `isNotPension`. Absent = pension. */
  notPension?: true;
  /** Before tax, in today's kroner. For a 'later' row: what it pays when it starts. */
  annual: number;
  /** Whether it is paid at the retirement age (at today's age, when that is higher):
   *  only a 'paid' row counts in the retirement income. */
  status: 'paid' | 'later' | 'ended';
  /** On an 'ended' row: the age the payout ends at, at or before the retirement age. */
  endAge?: number;
}

/** What each row pays a year at retirement. [] without a birth year. */
export function foreignPayouts(p: ForeignPensionPerson, currentYear: number, inflationPct: number): ForeignPayout[] {
  const age = ageIn(p, currentYear);
  if (age === null) return [];
  const retired = Math.max(age, p.retirementAge);
  return readForeignPensions(p.foreignPensions).map((row) => {
    const { id, name, kind, startAge, tax, taxPct } = row;
    const base = { id, name, kind, startAge, tax, ...(taxPct !== undefined ? { taxPct } : {}), ...(isNotPension(row) ? { notPension: true as const } : {}) };
    const later = retired < startAge;
    if (kind === 'income') {
      return { ...base, annual: row.amount * (row.per === 'month' ? 12 : 1), status: later ? 'later' : 'paid' };
    }
    const { first, end } = payoutSpan(row, age);
    if (retired >= end) return { ...base, annual: 0, status: 'ended', endAge: end };
    // The payout is a fixed amount from the first payment, so it is worth less each year.
    const nominal = accountBalance(row, age, first - age) / (end - first);
    return {
      ...base,
      annual: inTodaysKroner(nominal, (later ? first : retired) - age, inflationPct),
      status: later ? 'later' : 'paid',
    };
  });
}

/** The list with one row's amount changed (a new balance reading). */
export function withForeignAmount(list: ForeignPension[] | undefined, id: string, amount: number): ForeignPension[] {
  return (list ?? []).map(r => (r.id === id ? { ...r, amount } : r));
}

/** The touched-set path of a row's amount. */
export const foreignAmountPath = (id: string) => `pension.foreignPensions.${id}.amount`;
