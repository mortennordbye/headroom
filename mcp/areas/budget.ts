// Budsjett: one month's plan, spending and cash flow; fixed expenses, category
// budgets, a month's income and the page's suggestions. Thin wrappers over
// mcp/derive.ts, mcp/mutations.ts and mcp/restMutations.ts.

import { z } from 'zod';
import {
  CATEGORY_KEYS, EXPENSE_TYPES, EXPENSE_DESTINATIONS, type CategoryKey, type ExpenseType,
  setCategoryBudget, addFixedExpense, updateFixedExpense, deleteFixedExpense, setMonthlyIncome,
} from '../mutations';
import { dismissSuggestion, SUGGESTION_KINDS } from '../restMutations';
import type { ExpenseDestinationKind } from '../../src/context/FinanceContext';
import { getData } from '../client';
import * as derive from '../derive';
import * as extra from '../deriveExtra';
import { osloMonthKey } from '../../src/lib/date';
import { jsonResult } from '../util';
import { WORK_DUE_HELP, workFlag } from './overview';
import { action, deleteKind, fieldsOf, recordId, recordKind, view, type Area } from './types';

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
  debtId: z.string().min(1).optional().describe('The debt this expense pays, from get_assets view summary debts. Only with destinationKind "debt".'),
  mortgagePaymentScope: z.enum(['whole', 'myShare']).optional()
    .describe('Mortgage with co-owners only: "whole" (default) = amount is the whole joint instalment, "myShare" = amount is only your share of it. Without co-owners carrying part of the loan it is ignored and the stored value is kept, as in the app.'),
  automationPaused: z.boolean().optional()
    .describe('true keeps the loan link but stops moving the balance. Setting it back to false resumes from next month; paused months are never back-posted.'),
  followsLoan: z.boolean().optional()
    .describe('Only when the linked loan has loanType "serial": true = the amount is the loan\'s payment (principal, interest and the mortgage\'s fee), worked out now and again at each monthly posting; leave out amount. false = a fixed amount. Absent on a new link = fixed. It ends by itself, at the loan\'s new monthly payment, when the loan becomes an annuity (the write\'s changes list it).'),
  rollover: z.boolean().optional()
    .describe('Envelope only (with category or match): true rolls the room left at month end into next month ("Overfør ubrukt"). Overspending does not carry. false turns it off (the default).'),
};

const amount = z.number().positive();
const yearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const budgetArea: Area = {
  name: 'Budsjett',
  tools: [
    {
      kind: 'read',
      name: 'get_budget',
      title: 'One month\'s budget and spending',
      about: 'One month\'s budget (Budsjett): what the plan leaves to spend, the fixed expenses and their status, the savings transfers, the cash flow, and spending by category against the category budgets. '
        + 'The big picture is get_overview; single transactions are query_transactions.',
      purpose: 'a month\'s plan, can-spend, cash flow, spending',
      views: [
        view({
          name: 'summary',
          line: 'net income vs fixed and variable expenses, fixed totals per type, this month\'s savings transfers as monthlySavings (transfers only; monthAdjustment is this month\'s one-month adjustment, savingsMonthAdjustments every adjusted month), the plan loan paydowns as planLoanPaydown (saving, though counted inside totalFixedExpenses), '
            + 'the last 12 months\' cash flow up to the month (saving as `saved`, apart from `expenses`; net = income - expenses - saved) and savings-rate health: savingsRate.trailingRate is a share of income, so compare it with savingsRateTargetOfIncomePct, not savingsTargetPercent (a share of what is left after expenses). '
            + 'month (default this month): a recorded past month reads its own fixed expenses and savings (fixedExpensesFromSnapshot); any other month uses today\'s with that month\'s income. '
            + 'canSpend is the page\'s «Kan bruke»: canSpend, spentSoFar (spend outside the fixed-expense envelopes plus what overran one), leftToSpend (negative = over; when fixed costs and saving are above the income, canSpend is 0 and that gap is taken off here too, except in a month with no purchase to count from, where it stays 0), daysLeft (today included; all the month\'s days for a future month, or when no purchase is recorded this month or the month before) and perDayLeft (null when daysLeft is 0). '
            + 'fixedExpenseStatus lists the month\'s fixed expenses with status manual (no automatic paydown), paused, notStarted (startsMonth is the first post), posted, uncovered (the payment did not cover the interest) or due (the monthly work posts it, or the answer to a catch-up question on its loan); destination and status follow today\'s settings. '
            + 'envelope is the month\'s category or match envelope (budgeted, carried, spent, left = budgeted + carried - spent, status under/near/over; shared = several expenses feed it) or null; carried is the unused room a rollover envelope brought from the month before.',
          args: { month: yearMonth.optional().describe("'YYYY-MM'; defaults to the current month.") },
          run: async ({ month }) => {
            const { blob } = await getData();
            const monthKey = month ?? osloMonthKey();
            return jsonResult({ ...derive.budgetSummary(blob, monthKey), ...extra.budgetMonth(blob, monthKey), ...workFlag(blob) });
          },
          example: { month: '2026-11' },
        }),
        view({
          name: 'spending',
          line: 'this month\'s spend by category, month-over-month deltas (while the month is in progress, the months before it count only up to today\'s day, for the deltas and the insight), budget vs actual per category budget, the top spending insight, untracked recurring merchants (recurringUntracked) and fixed expenses that look like a spending category (expenseLinkSuggestions), both without the dismissed ones, and openOutlays: outlays paid for the employer that wait for their refund (any month; not in the spending figures), with the total still to come back; a row refunded in part also has refunded and remaining.',
          args: {},
          run: async () => {
            const { blob } = await getData();
            return jsonResult({ ...derive.spendingAnalysis(blob), ...workFlag(blob) });
          },
          example: {},
        }),
      ],
      notes: WORK_DUE_HELP,
      alwaysLoad: true,
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_budget',
      title: 'Change fixed expenses, category budgets and a month\'s income',
      about: 'Change the budget (Budsjett): add or change a fixed expense (a recurring bill: rent, insurance, subscription, loan payment), set a category budget (the monthly spending limit of one category, as in "my grocery budget"), or set one month\'s net income.',
      purpose: 'fixed expenses, category budgets, a month\'s income, suggestions',
      kinds: [
        recordKind({
          name: 'fixed_expense',
          line: 'a recurring bill line (ids in get_assets view summary fixedExpenses). On create: name and amount. A category\'s monthly spending limit ("my grocery budget") is not a fixed expense, even when one is linked to that category: use edit_budget action set_category_budget. Money that stays yours (to savings, the buffer or funds) is not an expense: edit_savings savings_transfer. '
            + 'A loan link (destinationKind) makes the payment bring that balance down; a new link, or automationPaused true to false, starts next month, so no month posts twice. On update null clears category, match or the loan link.',
          create: {
            name: z.string().min(1).describe('Required on create.'),
            amount: amount.optional().describe('Monthly amount in kr, above 0. Required on create, except with followsLoan.'),
            type: typeEnum.optional().describe('Default "fixed" on create. "subscription" is excluded from the emergency-fund runway.'),
            category: categoryEnum.optional().describe('Link to a spending category to make this an envelope; on update null removes the link.'),
            ...expenseLinkFields,
          },
          update: {
            id: z.string().min(1).describe('For update only: the expense\'s id (from get_assets view summary fixedExpenses).'),
            name: z.string().min(1).optional().describe('Required on create.'),
            amount: amount.optional().describe('Monthly amount in kr, above 0. Required on create, except with followsLoan.'),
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
        action({
          name: 'dismiss_suggestion',
          object: 'suggestion',
          line: 'hide one of the Budget page\'s suggestions for good («Skjul»), when the user says no to it (from get_budget view spending). To say yes instead, create a fixed_expense with the merchant as match, or update the expense\'s category.',
          shape: {
            kind: z.enum(SUGGESTION_KINDS).describe('"recurring" (a merchant in recurringUntracked) or "link" (an expense in expenseLinkSuggestions).'),
            id: z.string().min(1).describe('The recurring row\'s key, or the link row\'s expenseId.'),
          },
          build: (blob, input) => {
            const s = derive.spendingAnalysis(blob);
            return dismissSuggestion(blob, input, input.kind === 'recurring' ? s.recurringUntracked.map((r) => r.key) : s.expenseLinkSuggestions.map((r) => r.expenseId));
          },
          example: { kind: 'link', id: 'f3' },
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
