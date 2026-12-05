// Where a fixed expense's automatic posting stands for one month, read from its
// stamp (`lastPostedMonth`, `uncoveredMonths`) and its pause switch. Pure.
import type { FixedExpense } from '../context/FinanceContext';

/**
 * - `manual`: no destination, so nothing posts automatically.
 * - `paused`: the automation is paused; it posts nothing.
 * - `posted`: the stamp covers the month (it posted, or the month was stamped
 *   when the destination was set).
 * - `uncovered`: the stamp covers the month, but the payment did not cover the
 *   month's interest (a declined catch-up or a payment below the interest).
 * - `due`: the month is after the stamp; the monthly work posts it.
 */
export type PostingStatus = 'manual' | 'paused' | 'posted' | 'uncovered' | 'due';

export function postingStatus(
  e: Pick<FixedExpense, 'destinationKind' | 'automationPaused' | 'lastPostedMonth' | 'uncoveredMonths'>,
  monthKey: string,
): PostingStatus {
  if (!e.destinationKind) return 'manual';
  if (e.automationPaused) return 'paused';
  if (e.lastPostedMonth !== undefined && monthKey <= e.lastPostedMonth) {
    return e.uncoveredMonths?.[monthKey] !== undefined ? 'uncovered' : 'posted';
  }
  return 'due';
}
