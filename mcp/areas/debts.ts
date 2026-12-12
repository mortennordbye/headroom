// Gjeld: debts other than the mortgage. Thin wrappers over mcp/mutations.ts.

import { z } from 'zod';
import type { DebtType } from '../../src/context/FinanceContext';
import { DEBT_TYPES, upsertDebt, deleteDebt } from '../mutations';
import { deleteKind, recordId, recordKind, type Area } from './types';

const kr = z.number().min(0);

const debtFields = {
  name: z.string().min(1).optional().describe('Required on create.'),
  type: z.enum(DEBT_TYPES as unknown as [DebtType, ...DebtType[]]).optional().describe('Required on create.'),
  balance: kr.optional().describe('Outstanding principal in kr. Required on create.'),
  rate: z.number().min(0).optional()
    .describe('Annual nominal interest rate %. With interestFreeUntil, the rate after the period. Required on create unless revolving or rateUnknown: true. On update a rate marks the rate known unless rateUnknown is given.'),
  rateUnknown: z.boolean().optional().describe('true: the rate (or, with interestFreeUntil, the rate after the period) is not known, so rate is a placeholder.'),
  minPayment: kr.optional().describe('Normal monthly payment in kr. Required on create unless revolving. On update it also clears minPaymentUnknown.'),
  revolving: z.boolean().optional()
    .describe('A card paid in full every month (not debt being paid down): rate and minPayment are stored as 0. It still counts as a liability in net worth, but not in the payoff plan or the paydown targets.'),
  creditLimit: kr.optional().describe('Granted credit frame in kr, for a card or credit line.'),
  interestFreeUntil: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional()
    .describe("'YYYY-MM': the first month interest is charged (interest from this month, not until it), the end of an interest-free period (any debt type; a student loan also needs no payment until then, any other debt is paid as normal). null removes the period."),
};

export const debtsArea: Area = {
  name: 'Gjeld',
  tools: [
    {
      kind: 'write',
      name: 'edit_debts',
      title: 'Change debts',
      about: 'Change debts (Gjeld) other than the mortgage: add or change a loan, card or credit line, its balance, rate, payment, credit frame and interest-free period.',
      purpose: 'debts other than the mortgage (loans, cards, credit lines).',
      kinds: [
        recordKind({
          name: 'debt',
          line: 'a debt that is not the mortgage (ids in get_debt_analysis or get_assets_and_debts debts). On create: name, type, balance, and rate and minPayment unless revolving (rate may be left out with rateUnknown: true). On update only the given fields change.',
          create: debtFields,
          update: { id: z.string().min(1).describe('For update only: the debt\'s id (from get_debt_analysis or get_assets_and_debts debts).'), ...debtFields },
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
