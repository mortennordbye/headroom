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
 * Whether `text` names the figure `n`, written the Norwegian or the English
 * way: "2 100 000", "2 100 000 kr", "2,100,000", "5,7 %", "5.7%". JavaScript's
 * \s also matches the no-break spaces that Norwegian number formats use.
 */
export function hasNumber(text: string, n: number): boolean {
  const found = text.match(/\d[\d\s.,]*/g) ?? [];
  return found.some((raw) => {
    const t = raw.replace(/\s/g, '').replace(/[.,]$/, '');
    const variants = [
      t.replace(/,/g, ''), // 2,100,000 or 5.7
      t.replace(/\./g, '').replace(',', '.'), // 2.100.000 or 5,7
    ];
    return variants.some((v) => v !== '' && !Number.isNaN(Number(v)) && Math.abs(Number(v) - n) < 1e-9);
  });
}
