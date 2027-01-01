import type { DailyDataEntry } from '../context/FinanceContext';

// `sumLedgerSpent` is the raw expense total, envelope-covered spend included:
// what actually left the account. The Budget ledger uses it because it is a
// faithful record of money out. "Left to spend" (src/lib/leftToSpend.ts) uses
// `discretionarySpendForMonth` instead, which leaves out what an envelope
// covers: that is already inside totalFixedExpenses.

type SpendDay = Pick<DailyDataEntry, 'spent'>;

export function sumLedgerSpent(days: SpendDay[]): number {
  return days.reduce((sum, d) => sum + d.spent, 0);
}

/**
 * The running balance at the end of the period: the last day's balance. The
 * running balance opens at 0 (see `runningEnvelopeBalance`), so a period with no
 * days, or a non-finite last balance, ends at 0.
 */
export function endPeriodBalance(days: Pick<DailyDataEntry, 'balance'>[]): number {
  const last = days[days.length - 1]?.balance;
  return Number.isFinite(last) ? last : 0;
}
