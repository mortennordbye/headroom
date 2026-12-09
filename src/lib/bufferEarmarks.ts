// Parts of the buffer account set aside for known costs (holiday pay saved for
// next year's holiday deduction, a tax bill, a planned repair). The money stays
// in the account and in net worth; only the emergency-fund figures (months
// covered, shortfall) leave it out, so the buffer does not look larger than it is.

import type { BufferEarmark } from '../context/FinanceContext';
import { coerceNumber } from './sanitizePayload';

const isMonthKey = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const finite = (n: number | undefined): number => (Number.isFinite(n) ? (n as number) : 0);

/** An earmark still counts through its `until` month; one with no `until` always counts. */
export function earmarkActive(e: BufferEarmark, monthKey: string): boolean {
  return !e.until || e.until >= monthKey;
}

/** Sum of the active earmarks in kr (a negative or broken amount counts as 0). */
export function earmarkedTotal(earmarks: readonly BufferEarmark[] | undefined, monthKey: string): number {
  return (earmarks ?? []).reduce((s, e) => (earmarkActive(e, monthKey) ? s + Math.max(0, finite(e.amount)) : s), 0);
}

export interface BufferSplit {
  /** The account balance. */
  balance: number;
  /** The part the active earmarks hold (never more than the balance). */
  earmarked: number;
  /** What is left for the unexpected: the figure the emergency fund uses. */
  free: number;
}

/** The buffer balance split into earmarked and free. Free never goes below 0. */
export function bufferSplit(balance: number, earmarks: readonly BufferEarmark[] | undefined, monthKey: string): BufferSplit {
  const b = Math.max(0, finite(balance));
  const earmarked = Math.min(b, earmarkedTotal(earmarks, monthKey));
  return { balance: finite(balance), earmarked, free: b - earmarked };
}

/**
 * Clean a stored `assets.bufferEarmarks` list on load: keep rows that are
 * objects, coerce the amount (unparseable = 0), keep `until` only when it is a
 * valid YYYY-MM, and give an id-less row a stable id.
 */
export function sanitizeBufferEarmarks(raw: unknown): BufferEarmark[] {
  if (!Array.isArray(raw)) return [];
  const rows = raw.filter(r => r && typeof r === 'object') as Record<string, unknown>[];
  const taken = new Set(rows.map(r => r.id).filter((id): id is string => typeof id === 'string' && id !== ''));
  const freshId = (i: number): string => {
    let id = `earmark-${i + 1}`;
    while (taken.has(id)) id += '-x';
    taken.add(id);
    return id;
  };
  return rows.map((r, i): BufferEarmark => {
    const out: BufferEarmark = {
      id: typeof r.id === 'string' && r.id ? r.id : freshId(i),
      label: typeof r.label === 'string' ? r.label : '',
      amount: Math.max(0, coerceNumber(r.amount) ?? 0),
    };
    if (isMonthKey(r.until)) out.until = r.until;
    return out;
  });
}
