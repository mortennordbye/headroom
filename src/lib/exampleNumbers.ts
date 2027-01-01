// A new user starts with an example income and example fixed expenses, so the
// budget shows how it works before anything is typed. They count in every figure,
// so the app says which ones are still examples until the user replaces them.

import type { FixedExpense } from '../context/FinanceContext';
import { DEFAULT_FIXED_EXPENSES } from './appDefaults';
import { EXAMPLE_INCOME } from './payloadRegistry';
import type { Touched } from './provenance';

const EXAMPLES = new Map(DEFAULT_FIXED_EXPENSES.map(e => [e.id, e]));

/** The touched path of a fixed expense's amount. */
export const expenseAmountPath = (id: string) => `fixedExpenses.${id}.amount`;

/**
 * A starter expense as the app made it, never set or confirmed by the user. One
 * with a category, a text match or a loan link is set up, so it is the user's,
 * also when its name and amount still equal the example.
 */
export function isExampleExpense(e: FixedExpense, touched: Touched): boolean {
  const seed = EXAMPLES.get(e.id);
  return !!seed && e.name === seed.name && e.amount === seed.amount && e.type === seed.type
    && !e.category && !e.match && !e.destinationKind && !e.lastPostedMonth && !(expenseAmountPath(e.id) in touched);
}

/** The base income is the example, never set by the user. */
export function isExampleIncome(income: number, touched: Touched): boolean {
  return income === EXAMPLE_INCOME && !('income' in touched);
}
