// Where a fixed expense's automatic posting stands for one month, read from its
// stamp (`lastPostedMonth`, `uncoveredMonths`) and its pause switch. Pure.
import type { FixedExpense } from '../context/FinanceContext';
import { addMonthsKey } from './date';

/**
 * - `manual`: no destination, so nothing posts automatically.
 * - `paused`: the automation is paused; it posts nothing.
 * - `notStarted`: a destination that was never stamped. The runner starts such
 *   a rule the month after the current one (`buildAutomationRules`), so it has
 *   not posted yet; `startsMonth` is that month.
 * - `posted`: the stamp covers the month (it posted, or the month was stamped
 *   when the destination was set).
 * - `uncovered`: the stamp covers the month, but the payment did not cover the
 *   month's interest (a declined catch-up or a payment below the interest).
 * - `due`: the month is after the stamp; the monthly work posts it.
 */
export type PostingStatus = 'manual' | 'paused' | 'notStarted' | 'posted' | 'uncovered' | 'due';

export function postingStatus(
  e: Pick<FixedExpense, 'destinationKind' | 'automationPaused' | 'lastPostedMonth' | 'uncoveredMonths'>,
  monthKey: string,
  nowKey: string,
): { status: PostingStatus; startsMonth: string | null } {
  if (!e.destinationKind) return { status: 'manual', startsMonth: null };
  if (e.automationPaused) return { status: 'paused', startsMonth: null };
  if (e.lastPostedMonth === undefined) return { status: 'notStarted', startsMonth: addMonthsKey(nowKey, 1) };
  if (monthKey <= e.lastPostedMonth) {
    return { status: e.uncoveredMonths?.[monthKey] !== undefined ? 'uncovered' : 'posted', startsMonth: null };
  }
  return { status: 'due', startsMonth: null };
}
