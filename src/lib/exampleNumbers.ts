// A new user starts with an example income and example fixed expenses, so the
// budget shows how it works before anything is typed. They count in every figure,
// so the app says which ones are still examples until the user replaces them.

import type { FixedExpense, SalaryEntry } from '../context/FinanceContext';
import { DEFAULT_FIXED_EXPENSES } from './appDefaults';
import { EXAMPLE_INCOME } from './payloadRegistry';
import type { Touched } from './provenance';

const EXAMPLES = new Map(DEFAULT_FIXED_EXPENSES.map(e => [e.id, e]));

/** The touched path of a fixed expense's amount. */
export const expenseAmountPath = (id: string) => `fixedExpenses.${id}.amount`;

/** A starter expense with its example name and amount, never set or confirmed by the user. */
export function isExampleExpense(e: FixedExpense, touched: Touched): boolean {
  const seed = EXAMPLES.get(e.id);
  return !!seed && e.name === seed.name && e.amount === seed.amount && !(expenseAmountPath(e.id) in touched);
}

/** The budget's base income is the example: no salary, and never set by the user. */
export function isExampleIncome(income: number, salaries: readonly SalaryEntry[], touched: Touched): boolean {
  return salaries.length === 0 && income === EXAMPLE_INCOME && !('income' in touched);
}
