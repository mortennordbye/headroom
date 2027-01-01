// The Budget page's two suggestion boxes. Shared by the page and the MCP server,
// so both see the same rows and a suggestion the user sees can be dismissed.
import type { DailyTransaction, FixedExpense } from '../context/FinanceContext';
import { suggestEnvelopeLinks } from './envelopes';
import { withoutOutlays } from './outlays';
import { detectRecurring } from './recurring';
import { normalizeMatchText } from './text';

/**
 * Merchants that look like a fixed expense, and fixed expenses that look like a
 * spending category, for a month, without the ones the user dismissed. Outlays
 * for the employer are not the user's own payments, so they never count.
 */
export function budgetSuggestions(
  transactions: DailyTransaction[], fixedExpenses: FixedExpense[], monthKey: string,
  dismissed: { recurring: readonly string[]; links: readonly string[] },
) {
  const own = withoutOutlays(transactions);
  // A dismissal stored before the keys were normalized still counts.
  const dismissedKeys = new Set(dismissed.recurring.map(normalizeMatchText));
  return {
    recurring: detectRecurring(own, fixedExpenses, monthKey).filter((s) => !dismissedKeys.has(s.key)),
    links: suggestEnvelopeLinks(fixedExpenses, own, monthKey).filter((s) => !dismissed.links.includes(s.expenseId)),
  };
}
