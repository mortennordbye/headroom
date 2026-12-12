/**
 * Input validation helpers shared by modal save handlers.
 * Each returns true when the input is valid.
 */

import type { Language } from '../i18n/translations';

/** 'YYYY-MM' with month in 01–12. */
export function isValidYearMonth(s: string): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  if (!m) return false;
  const month = parseInt(m[2], 10);
  return month >= 1 && month <= 12;
}

/** 'YYYY-MM-DD' that actually parses to the same date (rejects 2024-02-31 etc). */
export function isValidYearMonthDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** Optional YYYY-MM (empty string allowed). */
export function isOptionalYearMonth(s: string): boolean {
  return s === '' || isValidYearMonth(s);
}

/**
 * Parse a number from user input, accepting the Norwegian decimal comma
 * ("4,5" → 4.5) and space-grouped thousands ("1 250 000", also with the
 * non-breaking spaces that `toLocaleString('nb-NO')` prints). Returns NaN for
 * anything that isn't a clean number — including trailing garbage like
 * "4,5kr", which `parseFloat` would silently truncate to 4. Use this in every
 * text-input save handler instead of `parseFloat`.
 *
 * The grouping must be exact: one to three digits (not led by 0), then groups
 * of three ("12 000" → 12000, "12 00" → NaN, "0 500" → NaN), so a stray
 * space never turns into a different number. A '.' is always the decimal point, never a group mark.
 * Still STRICTER than `coerceNumber` in sanitizePayload.ts, which drops every
 * space when it salvages already-stored / imported blobs.
 *
 * `lang` 'en' reads English input instead: ',' groups thousands and '.' is
 * the decimal point ("700,000" → 700000, "1,234.5" → 1234.5). A comma that
 * is not an exact group ("700,5", "0,095") is NaN there, not a decimal comma.
 */
export function parseLocaleNumber(s: string, lang: Language = 'nb'): number {
  let cleaned = lang === 'en' ? s.trim() : s.trim().replace(',', '.');
  const groups = lang === 'en' ? /^[+-]?[1-9]\d{0,2}([, \u00a0\u202f]\d{3})+(\.\d*)?$/ : /^[+-]?[1-9]\d{0,2}([ \u00a0\u202f]\d{3})+(\.\d*)?$/;
  if (groups.test(cleaned)) cleaned = cleaned.replace(/[, \u00a0\u202f]/g, '');
  // Only an optional sign, digits and at most one decimal point — nothing else.
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return NaN;
  return parseFloat(cleaned);
}

/** A finite number ≥ 0 parsed with `parseLocaleNumber`, or null (accepts 0; rejects negatives, garbage and overflow to Infinity). */
export function parsePositiveNumber(val: string, lang: Language = 'nb'): number | null {
  const n = parseLocaleNumber(val, lang);
  if (isNaN(n) || !isFinite(n) || n < 0) return null;
  return n;
}

/** A finite number ≥ 0 (accepts 0; rejects negatives and garbage). */
export function isNonNegativeNumber(s: string, lang: Language = 'nb'): boolean {
  const n = parseLocaleNumber(s, lang);
  return !isNaN(n) && isFinite(n) && n >= 0;
}

export function isFiniteNumber(s: string, lang: Language = 'nb'): boolean {
  const n = parseLocaleNumber(s, lang);
  return !isNaN(n) && isFinite(n);
}

export function isNonEmpty(s: string): boolean {
  return s.trim().length > 0;
}

/**
 * A Norwegian organisation number: 9 digits whose last digit is the mod-11
 * check digit over the first 8 (weights 3, 2, 7, 6, 5, 4, 3, 2). A remainder
 * that gives check digit 10 is never issued, so it is invalid.
 *
 * TWIN: copied in server/brreg.js (CJS, the /api/brreg route), which can't
 * import from src/. Change both or neither; a test checks they agree.
 */
export function isValidOrgnr(s: string): boolean {
  if (!/^\d{9}$/.test(s)) return false;
  const weights = [3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((acc, w, i) => acc + w * Number(s[i]), 0);
  const check = (11 - (sum % 11)) % 11;
  return check !== 10 && check === Number(s[8]);
}
