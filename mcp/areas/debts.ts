// Gjeld: debts other than the mortgage and their payoff plan. Thin wrappers
// over mcp/derive.ts and mcp/mutations.ts.

import { z } from 'zod';
import type { DebtType } from '../../src/context/FinanceContext';
import { getData } from '../client';
import { debtAnalysis } from '../derive';
import { DEBT_TYPES, upsertDebt, deleteDebt } from '../mutations';
import { jsonResult } from '../util';
import { deleteKind, recordId, recordKind, view, type Area } from './types';

const kr = z.number().min(0);

const yearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

const debtFields = {
  name: z.string().min(1).optional().describe('Required on create.'),
  type: z.enum(DEBT_TYPES as unknown as [DebtType, ...DebtType[]]).optional().describe('Required on create.'),
  balance: kr.optional().describe('Outstanding principal in kr. Required on create.'),
  rate: z.number().min(0).optional()
    .describe('Annual nominal interest rate %. With interestFreeUntil, the rate after the period. Required on create unless revolving or rateUnknown: true. On update a rate marks the rate known unless rateUnknown is given.'),
  rateFrom: yearMonth.optional()
    .describe('On update with rate: the month the new rate applies from, this month or earlier. The old rate is kept in rateHistory for the months before. Leave out only to correct a wrong rate.'),
  rateHistory: z.array(z.strictObject({
    ratePct: z.number().min(0).describe('Nominal rate %.'),
    until: yearMonth.describe("Last month it applied 'YYYY-MM', before this month."),
  })).max(600).optional().describe('The whole list of earlier rates (get_debts rateHistory; absent = none). It replaces the stored list; [] clears it. Not with rateFrom. A payment caught up for an earlier month uses the rate of that month.'),
  rateUnknown: z.boolean().optional().describe('true: the rate (or, with interestFreeUntil, the rate after the period) is not known, so rate is a placeholder.'),
  minPayment: kr.optional().describe('Normal monthly payment in kr. Required on create unless revolving. On update it also clears minPaymentUnknown. For a serial loan, a new balance or rate alone keeps the principal and works the payment out again.'),
  loanType: z.enum(['annuity', 'serial']).optional()
    .describe('"serial" = the same principal every month, so the payment falls; minPayment is then this month\'s payment. Never set = annuity (the same payment every month). Not used on a revolving card.'),
  revolving: z.boolean().optional()
    .describe('A card paid in full every month (not debt being paid down): rate and minPayment are stored as 0. It still counts as a liability in net worth, but not in the payoff plan or the paydown targets.'),
  creditLimit: kr.optional().describe('Granted credit frame in kr, for a card or credit line.'),
  bankAccount: z.string().min(1).nullable().optional()
    .describe('The synced bank account this card is: an account key from get_bank. Only for revolving: true. The balance is then worked out from the rows and cannot be set. null unlinks it.'),
  closingDay: z.number().int().min(1).max(28).nullable().optional().describe('The day the card bill closes. null or never set = the last day of the month.'),
  paymentDay: z.number().int().min(1).max(31).nullable().optional().describe('The day of the month the card bill is due. null removes it.'),
  interestFreeUntil: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional()
    .describe("'YYYY-MM': the first month interest is charged (interest from this month, not until it), the end of an interest-free period (any debt type; a student loan also needs no payment until then, any other debt is paid as normal). null removes the period."),
};

export const debtsArea: Area = {
  name: 'Gjeld',
  tools: [
    {
      kind: 'read',
      name: 'get_debts',
      title: 'Debts and payoff plan',
      about: 'Debts (Gjeld) other than the mortgage, with their ids, and the payoff plan (avalanche or snowball): baseline vs an optional extra monthly payment, with the months and interest saved.',
      purpose: 'debts, payoff plan',
      views: [
        view({
          name: 'debts',
          line: 'debts lists each debt with its id and the monthly payment the plan uses; minPaymentUnknown is true when no payment was ever entered, so its 0 is a placeholder. rateStatus says what rate means: "known", "unknown" (rate is a placeholder) or "interestFree" (interest from interestFreeUntil, the first month interest is charged; rate is the rate after the period). '
            + 'rateUnknown is true when rate is a placeholder, also for an interest-free debt whose later rate is not known. planPartial is true when any debt in the plan has rateUnknown: then the totals, the avalanche order and interestSaved are incomplete (too low); say so with the figures. '
            + 'interestFreeEndsInMonths is set when the period ends within 3 months: warn the user. loanType is "serial" for a serial loan (monthlyPayment is its next, highest payment), absent for an annuity. rateHistory lists earlier rates, when recorded. revolving: true is a card paid in full every month: it is in totalBalance (and paidInFullBalance) and in net worth, but it is a bill that is due, not debt being paid down, and the plan leaves it out. '
            + 'card is set on a card linked to a bank account: used, left and usedPct of creditLimit, open (the period so far and its payment day), unpaid (the oldest bill to pay) and bills (closed periods, newest first; state paid, part, waiting, late or none).',
          args: {
            extraMonthly: z.number().min(0).optional().describe('Extra kr/month above the minimums to throw at the debts (default 0).'),
            strategy: z.enum(['avalanche', 'snowball']).optional().describe('avalanche = highest rate first (default); snowball = smallest balance first.'),
          },
          run: async ({ extraMonthly, strategy }) => jsonResult(debtAnalysis((await getData()).blob, extraMonthly ?? 0, strategy ?? 'avalanche')),
          example: { extraMonthly: 1500, strategy: 'snowball' },
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_debts',
      title: 'Change debts',
      about: 'Change debts (Gjeld) other than the mortgage: add or change a loan, card or credit line, its balance, rate, payment, credit frame, interest-free period, and a card\'s bank account, closing day and payment day.',
      purpose: 'debts other than the mortgage',
      kinds: [
        recordKind({
          name: 'debt',
          line: 'a debt that is not the mortgage (ids in get_debts or get_assets view summary debts). On create: name, type, balance, and rate and minPayment unless revolving (rate may be left out with rateUnknown: true). On update only the given fields change.',
          create: debtFields,
          update: { id: z.string().min(1).describe('For update only: the debt\'s id (from get_debts or get_assets view summary debts).'), ...debtFields },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => upsertDebt(blob, input),
          example: { create: { name: 'Car loan', type: 'consumer', balance: 150000, rate: 7.5, minPayment: 3000 }, update: { id: 'd2', creditLimit: 50000 } },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'debt',
      line: 'a debt that is not the mortgage.',
      keys: { id: recordId },
      build: (blob, keys) => deleteDebt(blob, keys),
      example: { id: 'd2' },
    }),
  ],
};
