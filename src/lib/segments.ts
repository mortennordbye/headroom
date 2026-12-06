// A per-row override for how a transaction counts, for the odd row the rules
// can't classify. 'transfer' is money moving between the user's own accounts:
// it drops out of spend, the savings rate and the charts, exactly like a matched
// transfer (excludedTransferIds). 'oneOff' is real spending outside the normal
// month (a car, a deposit): it still counts in cashflow and the savings rate,
// but not in budget pacing or the spending analysis. 'outlay' is money the user
// lays out for the employer and gets back (src/lib/outlays.ts): on an expense row
// it is an outlay, on an income row the refund of one. Either way it is not the
// user's own money flow, so it leaves spend, cashflow and the savings rate, like
// a transfer, but it is not a transfer (the ledger does not mark it ⇄).
// 'notTransfer' is ordinary spending or income that the transfer matcher or a
// transfer rule would net out: the user's "this is not a move between my own
// accounts" (excludedTransferIds takes it, and the other leg of its pair, out).
// Absent = ordinary spending.
import type { DailyTransaction } from '../context/FinanceContext';
import { isSpend } from './spend';

export type TransactionSegment = 'transfer' | 'oneOff' | 'outlay' | 'notTransfer';

export const TRANSACTION_SEGMENTS: readonly TransactionSegment[] = ['transfer', 'oneOff', 'outlay', 'notTransfer'];

export function isTransactionSegment(v: unknown): v is TransactionSegment {
  return typeof v === 'string' && (TRANSACTION_SEGMENTS as readonly string[]).includes(v);
}

export function isOneOff(tx: Pick<DailyTransaction, 'segment'>): boolean {
  return tx.segment === 'oneOff';
}

/** The rows that make up a normal month's spending (one-offs left out). */
export function withoutOneOffs<T extends Pick<DailyTransaction, 'segment'>>(txs: T[]): T[] {
  return txs.some(isOneOff) ? txs.filter((tx) => !isOneOff(tx)) : txs;
}

/** Total spent on rows marked as one-offs (income rows never count). */
export function oneOffSpend(txs: DailyTransaction[]): number {
  return txs.reduce((sum, tx) => (isOneOff(tx) && isSpend(tx) ? sum + tx.amount : sum), 0);
}

export function isOutlay(tx: Pick<DailyTransaction, 'segment'>): boolean {
  return tx.segment === 'outlay';
}

/** The rows without outlays and their refunds: the user's own money flow. */
export function withoutOutlays<T extends Pick<DailyTransaction, 'segment'>>(txs: T[]): T[] {
  return txs.some(isOutlay) ? txs.filter((tx) => !isOutlay(tx)) : txs;
}

/**
 * The segment a row keeps after an edit. A one-off is only for money going out.
 * An 'outlay' means "outlay" on an expense and "refund of an outlay" on income,
 * so a row whose direction flips loses the mark instead of changing meaning.
 */
export function resolveSegment(
  prev: Pick<DailyTransaction, 'kind' | 'segment'>,
  nextKind: DailyTransaction['kind'],
  next: TransactionSegment | undefined,
): TransactionSegment | undefined {
  const income = nextKind === 'income';
  if (next === 'oneOff' && income) return undefined;
  if (next === 'outlay' && prev.segment === 'outlay' && (prev.kind === 'income') !== income) return undefined;
  return next;
}
