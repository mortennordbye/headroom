// Grading helpers for the eval. A write task passes when the saved data shows
// the asked change and nothing else; a read task passes when the answer holds
// the figure and nothing was saved.

import { isDeepStrictEqual } from 'node:util';
import type { ExportPayload } from '../../src/context/FinanceContext';

export type Blob = ExportPayload & Record<string, unknown>;
type Row = { id: string };

/** Top-level fields that differ between two blobs. */
export function changedKeys(before: Blob, after: Blob): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => !isDeepStrictEqual(before[k], after[k])).sort();
}

export const same = (a: unknown, b: unknown) => isDeepStrictEqual(a, b);

/** Rows of `after` whose id is not in `before`. */
export function added<T extends Row>(before: T[] | undefined, after: T[] | undefined): T[] {
  const ids = new Set((before ?? []).map((r) => r.id));
  return (after ?? []).filter((r) => !ids.has(r.id));
}

/** Ids in `before` that are gone from `after`. */
export function removed<T extends Row>(before: T[] | undefined, after: T[] | undefined): string[] {
  const ids = new Set((after ?? []).map((r) => r.id));
  return (before ?? []).filter((r) => !ids.has(r.id)).map((r) => r.id);
}

export const find = <T extends Row>(rows: T[] | undefined, id: string): T | undefined => (rows ?? []).find((r) => r.id === id);

/** The rows other than `except`, unchanged and in place. */
export function othersSame<T extends Row>(before: T[] | undefined, after: T[] | undefined, except: string[]): boolean {
  const keep = (rows: T[] | undefined) => (rows ?? []).filter((r) => !except.includes(r.id));
  return same(keep(before), keep(after));
}

/**
 * A number written the Norwegian or the English way: "2 100 000", "2,100,000",
 * "2.100.000", "5,7", "5.7", "120 000 kr", "20 %". Groups of three after a space,
 * comma or dot are thousands; any other comma or dot is the decimal mark.
 * JavaScript's \s also matches the no-break spaces of Norwegian formats.
 */
export function parseNumber(raw: string): number | null {
  const t = raw.replace(/[^\d\s.,-]/g, '').trim();
  const m = /^-?\d{1,3}(?:[\s.,]\d{3})+(?:[.,]\d+)?$|^-?\d+(?:[.,]\d+)?$/.exec(t);
  if (!m) return null;
  const grouped = /^-?\d{1,3}(?:[\s.,]\d{3})+/.exec(t)?.[0] ?? '';
  const rest = t.slice(grouped.length);
  const whole = (grouped || t.replace(/[.,]\d+$/, '')).replace(/[\s.,]/g, '');
  const frac = /[.,](\d+)$/.exec(grouped ? rest : t)?.[1];
  const v = Number(frac ? `${whole}.${frac}` : whole);
  return Number.isFinite(v) ? v : null;
}

/** Every number in `text` (see parseNumber); a year next to an amount stays apart. */
export function numbersIn(text: string): number[] {
  const found = text.match(/\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g) ?? [];
  return found.map(parseNumber).filter((n): n is number => n !== null);
}

export const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** Whether `text` names `n` anywhere (to check that a tool result holds a figure). */
export const hasNumber = (text: string, n: number) => numbersIn(text).some((x) => near(x, n));

/** The number on the last "ANSWER: <number>" line of `text`, or null. */
export function answerNumber(text: string): number | null {
  const lines = text.split('\n').filter((l) => /^\W*ANSWER\W*:/i.test(l.trim()));
  const line = lines.at(-1);
  if (!line) return null;
  return parseNumber(line.replace(/^\W*ANSWER\W*:/i, '').replace(/[*_`]/g, '').trim());
}
