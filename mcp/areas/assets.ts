// Formue: today's balances and the balance history (the history manager).
// Thin wrappers over mcp/mutations.ts.

import { z } from 'zod';
import { osloMonthKey } from '../../src/lib/date';
import { assertPostingsSettled, MORTGAGE_POSTING_FIELDS } from '../monthlyWork';
import { updateAsset, setHistoryMonth, deleteHistoryMonth, clearHistory } from '../mutations';
import { action, confirmKey, deleteKind, recordMonth, type Area } from './types';

const kr = z.number().min(0);
const month12 = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const historyBalance = z.number().describe('kr');

/** A balance row of a past month, as get_assets_and_debts history lists it (the name is the read's, not stored). */
const historyRow = (what: string) => z.strictObject({
  id: z.string().min(1).describe(`The ${what}'s id that month.`),
  name: z.string().optional().describe('From the read (get_assets_and_debts history); ignored.'),
  balance: z.number().describe('kr'),
});
const withoutName = (rows: { id: string; balance: number; name?: string }[] | undefined) => rows?.map(({ name: _name, ...r }) => r);

export const assetsArea: Area = {
  name: 'Formue',
  tools: [
    {
      kind: 'write',
      name: 'edit_assets',
      title: 'Change balances and past months of the balance history',
      about: 'Change assets (Formue): today\'s balances (funds and shares, unrealized gain, BSU, home value, mortgage balance, crypto, buffer account) and past months of the balance history.',
      purpose: 'today\'s balances (portfolio, BSU, home value, mortgage balance, crypto, buffer), past months of the balance history.',
      actions: [
        action({
          name: 'update_balances',
          object: 'balances',
          line: 'set today\'s balances. Each given field is set alone and nothing else follows: a new portfolio value leaves unrealizedGain as it is (give it only when the user gives it). '
            + 'houseDebt is the one stored mortgage balance and dates it to this month; houseValue is also mirrored into the sale inputs, as the app does. houseDebt is refused only while a monthly posting is due or a catch-up question waits (the refusal says so). '
            + 'Savings accounts are edit_savings savings_account; the BSU used mark is edit_mortgage action set_bsu_used.',
          shape: {
            portfolio: kr.optional().describe('Funds/shares market value in kr.'),
            unrealizedGain: z.number().optional().describe('Unrealized gain on the portfolio in kr (may be negative).'),
            shieldingDeduction: kr.optional().describe('Unused skjermingsfradrag on shares/funds in kr.'),
            taxRate: z.number().min(0).max(100).optional().describe('Tax rate % on portfolio gains.'),
            bsu: kr.optional(),
            bsuAnnualContribution: kr.optional().describe('Planned BSU deposit this year in kr.'),
            bsuTotalDeposited: kr.optional().describe('Total deposited into BSU so far in kr, excluding interest. The 300 000 kr lifetime cap counts deposits.'),
            houseValue: kr.optional(),
            houseDebt: kr.optional().describe('Mortgage balance in kr.'),
            crypto: kr.optional(),
            cryptoUnrealizedGain: z.number().optional(),
            cryptoTaxRate: z.number().min(0).max(100).optional(),
            bufferAccount: kr.optional().describe('Buffer/emergency account balance in kr.'),
          },
          build: (blob, input) => {
            const month = osloMonthKey();
            assertPostingsSettled(blob, input, MORTGAGE_POSTING_FIELDS, 'any', month);
            return updateAsset(blob, input, month);
          },
          example: { crypto: 18000 },
        }),
        action({
          name: 'set_history_month',
          object: 'history_month',
          line: 'store the balances of one past month, as the history manager\'s month editor ("add" on a missing month, "edit" on a recorded one). It starts from the month\'s own record, else the nearest recorded month (older first), else today\'s balances; the given fields replace those values. '
            + 'Give only month to backfill a missing month with those values. The month is stored as entered by hand (source "manual"); only months before this month (this month is recorded from today\'s balances). Every month, with its account and debt ids: get_assets_and_debts history.',
          shape: {
            month: month12.describe("The month 'YYYY-MM', before this month."),
            portfolio: historyBalance.optional(),
            houseValue: historyBalance.optional(),
            houseDebt: historyBalance.optional().describe('Mortgage balance that month, kr.'),
            crypto: historyBalance.optional(),
            bsu: historyBalance.optional(),
            bufferAccount: historyBalance.optional(),
            otpBalance: historyBalance.optional(),
            ipsBalance: historyBalance.optional(),
            pkbBalance: historyBalance.optional().describe('Pensjonskapitalbevis, kr.'),
            savingsAccounts: z.array(historyRow('savings account')).optional()
              .describe('Balances of that month\'s savings accounts by id (the ids that month has; see get_assets_and_debts history).'),
            debts: z.array(historyRow('debt')).optional()
              .describe('Balances of that month\'s debts by id (the ids that month has).'),
            assumptions: z.strictObject({
              savingsTargetPercent: z.number().optional(),
              growthReturnRate: z.number().optional(),
              houseGrowthRate: z.number().optional(),
            }).optional().describe('The forward assumptions in force that month (the editor\'s advanced section). Stored only when the month recorded them or one is changed.'),
          },
          // A row copied from the read keeps its name: the month's own name is kept, so it is not stored.
          build: (blob, input) => setHistoryMonth(blob, { ...input, savingsAccounts: withoutName(input.savingsAccounts), debts: withoutName(input.debts) }),
          example: { month: '2026-03', bufferAccount: 95000 },
        }),
      ],
      notes: 'delete_record kind all_history (with confirm: true) clears every recorded month but this one; use it only when the user asks to start the history over.',
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'history_month',
      line: 'one past month entered by hand (source "manual"); a month the app recorded is corrected with edit_assets action set_history_month instead.',
      keys: { month: recordMonth },
      build: (blob, keys) => deleteHistoryMonth(blob, keys),
      example: { month: '2026-05' },
    }),
    deleteKind({
      name: 'all_history',
      line: 'every recorded month (balances and net-worth figures, auto and by hand) except this month; only when the user asks to start the history over.',
      keys: { confirm: confirmKey },
      build: (blob) => clearHistory(blob),
      example: { confirm: true },
    }),
  ],
};
