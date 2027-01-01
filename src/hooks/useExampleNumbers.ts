import { useFinance } from '../context/FinanceContext';
import { isExampleExpense, isExampleIncome } from '../lib/exampleNumbers';

/** Which of a new user's example numbers still count in the budget. None in demo mode: all of it is sample data. */
export function useExampleNumbers() {
  const { income, salaries, storedMonthlyIncomes, payslips, fixedExpenses, touched, demoMode, dataReady } = useFinance();
  // Until the stored data is in, the state holds these same start values for everyone.
  const ready = dataReady && !demoMode;
  /** The base income is the example, so a month without its own income shows it. */
  const baseIncome = ready && isExampleIncome(income, salaries, touched);
  // A user who sets each month's income by hand has their own numbers in.
  const incomeIsExample = baseIncome && Object.keys(storedMonthlyIncomes).length === 0 && Object.keys(payslips).length === 0;
  const expenses = ready ? fixedExpenses.filter(e => isExampleExpense(e, touched)) : [];
  return { baseIncome, income: incomeIsExample, expenses, any: incomeIsExample || expenses.length > 0 };
}
