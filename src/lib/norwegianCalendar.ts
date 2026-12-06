/**
 * Norwegian calendar and constants for the company model (companyCost.ts): the
 * public holidays that fall on a weekday (computed for any year), and the
 * year-keyed corporate tax rate. The rate tables follow `TAX_PARAMS` in
 * norwegianTax.ts: add next year's entry here.
 */

// Public holidays (helligdager and the two høytidsdager 1 and 17 May), computed
// for any year. Sources: lov om helligdager og helligdagsfred § 2
// (https://lovdata.no/dokument/NL/lov/1995-02-24-12) for the days, lov om
// 1. og 17. mai som høgtidsdager (https://lovdata.no/dokument/NL/lov/1947-04-26-1).
// The movable days follow from Easter Sunday (§ 2).

/** Easter Sunday (Gregorian, anonymous Meeus/Butcher algorithm) as a UTC date. */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1));
}

/**
 * All public holidays in `year` as sorted ISO dates, weekends included. A date
 * that is two holidays (17 May 2027 is also Andre pinsedag) is listed once.
 */
export function publicHolidays(year: number): string[] {
  const easter = easterSunday(year);
  const fromEaster = (days: number) =>
    new Date(Date.UTC(year, easter.getUTCMonth(), easter.getUTCDate() + days)).toISOString().slice(0, 10);
  const fixed = (month: number, day: number) =>
    new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
  return [...new Set([
    fixed(1, 1), // Første nyttårsdag
    fromEaster(-3), // Skjærtorsdag
    fromEaster(-2), // Langfredag
    fromEaster(0), // Første påskedag
    fromEaster(1), // Andre påskedag
    fixed(5, 1), // Offentlig høytidsdag
    fixed(5, 17), // Grunnlovsdag
    fromEaster(39), // Kristi himmelfartsdag
    fromEaster(49), // Første pinsedag
    fromEaster(50), // Andre pinsedag
    fixed(12, 25), // Første juledag
    fixed(12, 26), // Andre juledag
  ])].sort();
}

// Corporate income tax (skatt på alminnelig inntekt for selskap), percent.
// Source: regjeringen.no, Skattesatser 2026
// (https://www.regjeringen.no/no/tema/okonomi-og-budsjett/skatter-og-avgifter/skattesatser-2026/id3121978/).
export const CORPORATE_TAX_PCT: Record<number, number> = {
  2025: 22,
  2026: 22,
};

// Upward adjustment factor (oppjusteringsfaktor) for dividends paid to a person.
// The dividend is multiplied by it and taxed at the ordinary 22 %, so the
// effective rate is 37.84 %. Source: Skatteetaten, faktor for oppjustering av
// gevinst/tap eller utbytte på aksjer
// (https://www.skatteetaten.no/en/rates/factor-for-upward-adjustment-of-gainloss-or-dividend-on-shares/).
export const DIVIDEND_UPWARD_FACTOR: Record<number, number> = {
  2025: 1.72,
  2026: 1.72,
};

/** The newest year at or before `year` that has an entry in `table`, else the oldest. */
function knownYear(table: Record<number, unknown>, year: number): number {
  const years = Object.keys(table).map(Number).sort((a, b) => a - b);
  const past = years.filter((y) => y <= year);
  return past.length > 0 ? past[past.length - 1] : years[0];
}

const isWeekday = (d: Date) => d.getUTCDay() !== 0 && d.getUTCDay() !== 6;

/** Monday–Friday days in a calendar year (2026: 261). */
export function weekdaysInYear(year: number): number {
  let n = 0;
  for (let d = new Date(Date.UTC(year, 0, 1)); d.getUTCFullYear() === year; d.setUTCDate(d.getUTCDate() + 1)) {
    if (isWeekday(d)) n++;
  }
  return n;
}

/** Public holidays that fall on a weekday (2026: 8, 2027: 6). */
export function weekdayHolidays(year: number): number {
  return publicHolidays(year).filter((iso) => isWeekday(new Date(`${iso}T00:00:00Z`))).length;
}

/** Corporate tax % for `year` (the newest known year when not listed). */
export function corporateTaxPct(year: number): number {
  return CORPORATE_TAX_PCT[knownYear(CORPORATE_TAX_PCT, year)];
}

/**
 * Tax % on a dividend paid to a person, before the shielding deduction
 * (skjermingsfradrag): 22 % × the upward adjustment factor (2026: 37.84).
 */
export function personalDividendTaxPct(year: number): number {
  return Math.round(corporateTaxPct(year) * DIVIDEND_UPWARD_FACTOR[knownYear(DIVIDEND_UPWARD_FACTOR, year)] * 100) / 100;
}
