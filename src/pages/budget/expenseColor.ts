import type { ExpenseType } from '../../context/FinanceContext';
import { CHART } from '../../lib/chartColors';

// Fixed-expense type → role colour (matches the reference legend).
const EXPENSE_TYPE_COLOR: Record<ExpenseType, string> = {
  fixed: CHART.teal,        // recurring/structural
  variable: CHART.forest,   // variable spend
  subscription: CHART.slate, // subscriptions
  insurance: CHART.rust,    // insurance
};
export const expenseColor = (type?: ExpenseType) => EXPENSE_TYPE_COLOR[type ?? 'fixed'];
