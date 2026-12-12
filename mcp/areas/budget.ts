// Budsjett: fixed expenses, category budgets and a month's income. Thin
// wrappers over mcp/mutations.ts.

import { z } from 'zod';
import {
  CATEGORY_KEYS, EXPENSE_TYPES, EXPENSE_DESTINATIONS, type CategoryKey, type ExpenseType,
  setCategoryBudget, addFixedExpense, updateFixedExpense, deleteFixedExpense, setMonthlyIncome,
} from '../mutations';
import type { ExpenseDestinationKind } from '../../src/context/FinanceContext';
import { action, deleteKind, fieldsOf, recordId, recordKind, type Area } from './types';

export const categoryEnum = z.enum(CATEGORY_KEYS as unknown as [CategoryKey, ...CategoryKey[]]);
const typeEnum = z.enum(EXPENSE_TYPES as unknown as [ExpenseType, ...ExpenseType[]]);
const destinationEnum = z.enum(EXPENSE_DESTINATIONS as unknown as [ExpenseDestinationKind, ...ExpenseDestinationKind[]]);
const kr = z.number().min(0);

/** The loan-link and matching fields of a fixed expense (ExpenseDialog). */
const expenseLinkFields = {
  match: z.string().max(200).nullable().optional()
    .describe('Merchant or text pattern (for example an account number or "Ruter"): only transactions that contain it draw this expense down. Takes priority over category. null or "" removes it.'),
  destinationKind: destinationEnum.optional()
    .describe('"mortgage" or "debt" (with debtId): the payment brings that loan balance down each month by its principal part. The mortgage is only offered when housingMode is not "first_buyer".'),
  debtId: z.string().min(1).optional().describe('The debt this expense pays, from get_assets_and_debts debts. Only with destinationKind "debt".'),
  mortgagePaymentScope: z.enum(['whole', 'myShare']).optional()
    .describe('Mortgage with co-owners only: "whole" (default) = amount is the whole joint instalment, "myShare" = amount is only your share of it. Without co-owners carrying part of the loan it is ignored and the stored value is kept, as in the app.'),
  automationPaused: z.boolean().optional()
    .describe('true keeps the loan link but stops moving the balance. Setting it back to false resumes from next month; paused months are never back-posted.'),
  rollover: z.boolean().optional()
    .describe('Envelope only (with category or match): true rolls the room left at month end into next month ("Overfør ubrukt"). Overspending does not carry. false turns it off (the default).'),
};

const amount = z.number().positive();

export const budgetArea: Area = {
  name: 'Budsjett',
  tools: [
    {
      kind: 'write',
      name: 'edit_budget',
      title: 'Change fixed expenses, category budgets and a month\'s income',
      about: 'Change the budget (Budsjett): add or change a fixed expense (a recurring bill: rent, insurance, subscription, loan payment), set a category budget (the monthly spending limit of one category, as in "my grocery budget"), or set one month\'s net income.',
      purpose: 'fixed expenses (recurring bills), category budgets (monthly spending limits), one month\'s income.',
      kinds: [
        recordKind({
          name: 'fixed_expense',
          line: 'a recurring bill line (ids in get_assets_and_debts fixedExpenses). On create: name and amount. A category\'s monthly spending limit ("my grocery budget") is not a fixed expense, even when one is linked to that category: use edit_budget action set_category_budget. Money that stays yours (to savings, the buffer or funds) is not an expense: edit_savings savings_transfer. '
            + 'A loan link (destinationKind) makes the payment bring that balance down; a new link, or automationPaused true to false, starts next month, so no month posts twice. On update null clears category, match or the loan link.',
          create: {
            name: z.string().min(1).describe('Required on create.'),
            amount: amount.describe('Monthly amount in kr, above 0. Required on create.'),
            type: typeEnum.optional().describe('Default "fixed" on create. "subscription" is excluded from the emergency-fund runway.'),
            category: categoryEnum.optional().describe('Link to a spending category to make this an envelope; on update null removes the link.'),
            ...expenseLinkFields,
          },
          update: {
            id: z.string().min(1).describe('For update only: the expense\'s id (from get_assets_and_debts fixedExpenses).'),
            name: z.string().min(1).optional().describe('Required on create.'),
            amount: amount.optional().describe('Monthly amount in kr, above 0. Required on create.'),
            type: typeEnum.optional().describe('Default "fixed" on create. "subscription" is excluded from the emergency-fund runway.'),
            category: categoryEnum.nullable().optional().describe('Link to a spending category to make this an envelope; on update null removes the link.'),
            ...expenseLinkFields,
            destinationKind: destinationEnum.nullable().optional()
              .describe('"mortgage" or "debt" (with debtId): the payment brings that loan balance down each month by its principal part. Not "mortgage" while housingMode is "first_buyer". On update null removes the link.'),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => (input.create ? addFixedExpense(blob, fieldsOf(input)) : updateFixedExpense(blob, fieldsOf(input))),
          example: { create: { name: 'Phone plan', amount: 350, type: 'subscription' }, update: { id: 'f4', amount: 450 } },
        }),
      ],
      actions: [
        action({
          name: 'set_category_budget',
          object: 'category_budget',
          line: 'set the monthly spending limit of one category ("my grocery budget"); amount 0 clears it. This is the category budget, not a fixed expense: it changes no bill line, not even one linked to the category.',
          shape: {
            category: categoryEnum.describe('The spending category.'),
            amount: kr.describe('Monthly budget in kr; 0 clears it.'),
          },
          build: (blob, input) => setCategoryBudget(blob, input),
          example: { category: 'transport', amount: 1500 },
        }),
        action({
          name: 'set_month_income',
          object: 'month_income',
          line: 'override the net income of one month (amount; 0 is a month with no pay), or remove the override with clear: true so the month falls back to the default income. Exactly one of amount or clear.',
          shape: {
            month: z.string().regex(/^\d{4}-\d{2}$/).describe("'YYYY-MM'."),
            amount: kr.optional().describe('Net income for the month in kr.'),
            clear: z.boolean().optional().describe('true removes the override.'),
          },
          build: (blob, input) => setMonthlyIncome(blob, input),
          example: { month: '2027-01', amount: 62000 },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'fixed_expense',
      line: 'a recurring budget line; a loan link\'s stamp stays in assets.departedPaydowns.',
      keys: { id: recordId },
      build: (blob, keys) => deleteFixedExpense(blob, keys),
      example: { id: 'f1' },
    }),
  ],
};
