import { describe, it, expect } from 'vitest';
import { DEFAULT_FIXED_EXPENSES } from './appDefaults';
import { expenseAmountPath, isExampleExpense, isExampleIncome } from './exampleNumbers';
import { groupByExpenseType } from './fixedExpenseTotals';
import { EXAMPLE_INCOME } from './payloadRegistry';

const loan = DEFAULT_FIXED_EXPENSES[0];

describe('isExampleExpense', () => {
  it('is true for every starter expense a new user gets', () => {
    expect(DEFAULT_FIXED_EXPENSES.every(e => isExampleExpense(e, {}))).toBe(true);
  });
  it('is false once the name or the amount is the user\'s', () => {
    expect(isExampleExpense({ ...loan, name: 'Husleie' }, {})).toBe(false);
    expect(isExampleExpense({ ...loan, amount: loan.amount + 1 }, {})).toBe(false);
  });
  it('is false once the user confirmed it, also with the example amount', () => {
    expect(isExampleExpense(loan, { [expenseAmountPath(loan.id)]: '2027-01' })).toBe(false);
  });
  it('is false for a starter expense the user has set up', () => {
    for (const setUp of [
      { category: 'housing' as const }, { match: 'bank' }, { destinationKind: 'mortgage' as const }, { lastPostedMonth: '2026-12' }, { type: 'variable' as const },
    ]) expect(isExampleExpense({ ...loan, ...setUp }, {})).toBe(false);
  });
  it('is false for an expense the user added with the same name and amount', () => {
    expect(isExampleExpense({ ...loan, id: 'own' }, {})).toBe(false);
  });
});

describe('isExampleIncome', () => {
  it('is true only for the untouched example', () => {
    expect(isExampleIncome(EXAMPLE_INCOME, {})).toBe(true);
    expect(isExampleIncome(EXAMPLE_INCOME, { income: '2027-01' })).toBe(false);
    expect(isExampleIncome(40_000, {})).toBe(false);
    expect(isExampleIncome(0, {})).toBe(false);
  });
});

describe('groupByExpenseType', () => {
  it('keeps the type order, counts an untyped row as fixed and drops empty types', () => {
    const rows = [{ id: 'a', type: 'insurance' as const }, { id: 'b' }, { id: 'c', type: 'fixed' as const }];
    expect(groupByExpenseType(rows).map(g => [g.type, g.expenses.map(e => e.id)])).toEqual([['fixed', ['b', 'c']], ['insurance', ['a']]]);
  });
});
