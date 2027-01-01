import { format } from 'date-fns';
import { useFinance } from '../context/FinanceContext';
import { isExampleExpense, isExampleIncome } from '../lib/exampleNumbers';
import { activeJobBreakdown } from '../lib/salary';

/** Which of a new user's example numbers still count in the month in view. None in demo mode: all of it is sample data. */
export function useExampleNumbers() {
  const {
    income, salaries, jobs, storedMonthlyIncomes, payslips, fixedExpenses, touched, demoMode, dataReady, currentMonth,
  } = useFinance();
  const monthKey = format(currentMonth, 'yyyy-MM');
  // Until the stored data is in, the state holds these same start values for everyone.
  const ready = dataReady && !demoMode;
  // The budget falls back to the base income only in a month with no salary.
  const usesBase = ready && activeJobBreakdown(salaries, jobs, monthKey).length === 0;
  const baseIncome = usesBase && isExampleIncome(income, touched);
  const monthIncome = baseIncome && storedMonthlyIncomes[monthKey] === undefined && payslips[monthKey] === undefined;
  // The message leaves out the income of a user who has a salary or types the months by hand.
  const incomeInMessage = monthIncome && salaries.length === 0
    && Object.keys(storedMonthlyIncomes).length === 0 && Object.keys(payslips).length === 0;
  const expenses = ready ? fixedExpenses.filter(e => isExampleExpense(e, touched)) : [];
  return {
    /** The base income is the example: the form offers to replace it. */
    baseIncome,
    /** The base income is the user's own, and no salary replaces it. */
    ownBaseIncome: usesBase && 'income' in touched,
    /** The month in view counts the example income. */
    monthIncome,
    incomeInMessage,
    expenses,
    /** There is something to say in the message. */
    any: incomeInMessage || expenses.length > 0,
    /** The month's figures rest on an example. */
    inFigures: monthIncome || expenses.length > 0,
  };
}
