// Sparing: the emergency fund and goal progress; savings goals, the monthly
// savings transfers and one month's adjustment, the savings plan's rows,
// savings accounts and the buffer's earmarks. Thin wrappers over mcp/derive.ts
// and mcp/mutations.ts.

import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { getData } from '../client';
import { effectiveIncome, savingsAndGoals } from '../derive';
import { jsonResult } from '../util';
import {
  GOAL_SOURCES, SAVING_DESTINATIONS, SAVING_MODES, ALLOCATION_DESTINATIONS, ALLOCATION_MODES,
  type GoalSource, type AllocationMode, type SavingsMonth,
  addGoal, updateGoal, deleteGoal, addSavingsTransfer, updateSavingsTransfer, deleteSavingsTransfer, setSavingsMonthOverride,
  addSavingsAllocation, updateSavingsAllocation, deleteSavingsAllocation, upsertSavingsAccount, deleteSavingsAccount, setBufferEarmarks,
} from '../mutations';
import type { SavingDestinationKind, SavingMode, AllocationDestinationKind } from '../../src/context/FinanceContext';
import { osloMonthKey } from '../../src/lib/date';
import { action, deleteKind, fieldsOf, recordId, recordKind, view, type Area } from './types';

const kr = z.number().min(0);
const pct = z.number().min(0).max(100);
const month12 = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const sourceEnum = z.enum(GOAL_SOURCES as unknown as [GoalSource, ...GoalSource[]]);
const savingDestinationEnum = z.enum(SAVING_DESTINATIONS as unknown as [SavingDestinationKind, ...SavingDestinationKind[]]);
const savingModeEnum = z.enum(SAVING_MODES as unknown as [SavingMode, ...SavingMode[]]);
const allocationDestinationEnum = z.enum(ALLOCATION_DESTINATIONS as unknown as [AllocationDestinationKind, ...AllocationDestinationKind[]]);
const allocationModeEnum = z.enum(ALLOCATION_MODES as unknown as [AllocationMode, ...AllocationMode[]]);

/** This month and its net income, which percent and rest transfers are sized against. */
const savingsMonth = (blob: ExportPayload): SavingsMonth => {
  const monthKey = osloMonthKey();
  return { monthKey, income: effectiveIncome(blob, monthKey) };
};

const savingsAccountIdHelp = 'from get_assets view summary assets.savingsAccounts';
const savingDestinationHelp =
  `Where the money goes: "bufferAccount" (the buffer/emergency account), "portfolio" (Aksjer og fond, the fund portfolio), "bsu", or "savingsAccount" with savingsAccountId (${savingsAccountIdHelp}).`;
const savingAccountNumberHelp =
  'The destination\'s account number: Norwegian (11 digits, "1234.56.78903", MOD11-checked) or an IBAN (mod-97-checked). '
  + 'With it, the cashflow and year review count imported payments to that account as this saving even when the amount or text differs from the plan (rows the user marked by hand excepted); rows without an account number still match by name. '
  + 'It matters mainly for an account that is not connected: moves between two connected accounts are already netted as transfers.';
const savingModeHelp =
  'How it is sized: "amount" = fixed kr per month (give amount), "percent" = a share of the month\'s income after fixed expenses, so it follows income (give percent), "rest" = what is left of the savings target after the other transfers.';

const goalFields = {
  savingsAccountId: z.string().min(1).optional().describe(`The savings account the goal tracks, ${savingsAccountIdHelp}. Only with source "savingsAccount".`),
  manualCurrent: kr.optional().describe('Current amount in kr. Only with source "manual" (default 0).'),
  deadline: z.string().regex(/^\d{4}-\d{2}$/).nullable().optional().describe("Target month 'YYYY-MM'. null removes it."),
  notes: z.string().max(2000).nullable().optional().describe('Free text. null or "" removes it.'),
};
const goalSourceHelp =
  'Where the current amount comes from: "manual" (manualCurrent), "bsu", "savings" (all savings accounts), "savingsAccount" (one account: give savingsAccountId), "bufferAccount", "portfolio" or "totalEquity". Default "manual" on create. '
  + 'A goal that leaves "manual" drops manualCurrent, one that leaves "savingsAccount" drops savingsAccountId. A used BSU (assets.bsuUsed) stays only on a goal that already tracks it.';

const transferName = z.string().min(1).max(200);
const transferAmount = z.number().positive().describe('kr per month; required when the mode is "amount", only then.');
const transferPercent = z.number().positive().max(100).describe('% of the month\'s income after fixed expenses; required when the mode is "percent", only then.');

const allocationFields = {
  destinationKind: allocationDestinationEnum
    .describe(`${savingDestinationHelp} Also "mortgage" (not for a first-time buyer) or "debt" with debtId (not a revolving debt): extra paydown. Required on create; on update a new destination replaces the old account or debt id.`),
  savingsAccountId: z.string().min(1).optional().describe('Only with destinationKind "savingsAccount".'),
  debtId: z.string().min(1).optional().describe('Only with destinationKind "debt" (id from get_assets view summary debts).'),
  mode: allocationModeEnum.optional()
    .describe('"percent" (default) = a share of the savings target, "amount" = fixed kr per month taken off the top, "rest" = what the other rows leave. '
      + 'A mode change on update keeps what the row moves now: to "amount" without amount pins its current kr, to "percent" without percent takes the share that moves the same kr; a given amount or percent wins.'),
  percent: pct.optional().describe('Share of the savings target in %, for mode "percent". Default 0 on create.'),
  amount: kr.optional().describe('kr per month; required for mode "amount".'),
};

export const savingsArea: Area = {
  name: 'Sparing',
  tools: [
    {
      kind: 'read',
      name: 'get_savings',
      title: 'Emergency fund and savings goals',
      about: 'Savings (Sparing): is the emergency fund big enough, how the buffer is split, and each savings goal\'s progress and pace. Savings transfers, accounts and the savings plan rows with their ids are in get_assets view summary.',
      purpose: 'emergency fund, goal progress',
      views: [
        view({
          name: 'savings',
          line: 'emergency-fund adequacy by two measures (vsEssentialRunway, the one the app shows and the buffer recommendation follows, and vsTotalFixed for reference, with the monthly amounts they divide the buffer by: monthlyEssential and monthlyTotalFixed; the minMonths-targetMonths band follows the profile riskProfile and incomeStability, set with edit_settings action set_profile), '
            + 'the buffer split into bufferEarmarked (parts set aside for known costs, listed in bufferEarmarks with label, amount, until and active; set them with edit_savings action set_buffer_earmarks) and bufferFree, which the emergency-fund figures use, '
            + 'and per-goal progress with pace and required monthly saving. Each goal also has its id, savingsAccountId (source savingsAccount), manualCurrent (source manual) and notes.',
          args: {},
          run: async () => jsonResult(savingsAndGoals((await getData()).blob)),
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_savings',
      title: 'Change savings goals, transfers, the savings plan, accounts and the buffer',
      about: 'Change savings (Sparing): savings goals, the monthly savings transfers (to the buffer, funds, BSU or a savings account) and one month\'s adjustment, the savings plan (allocations), savings accounts and the buffer\'s earmarks.',
      purpose: 'goals, transfers, savings plan, accounts, buffer earmarks',
      kinds: [
        recordKind({
          name: 'goal',
          line: 'a savings goal, as the goal dialog (ids in get_savings). On create: name and target.',
          create: {
            name: z.string().min(1).describe('Required on create.'),
            target: kr.describe('Target amount in kr. Required on create.'),
            source: sourceEnum.optional().describe(goalSourceHelp),
            ...goalFields,
          },
          update: {
            id: z.string().min(1).describe('For update only: the goal\'s id (from get_savings).'),
            name: z.string().min(1).optional().describe('Required on create.'),
            target: kr.optional().describe('Target amount in kr. Required on create.'),
            source: sourceEnum.optional().describe(goalSourceHelp),
            ...goalFields,
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => (input.create ? addGoal(blob, fieldsOf(input)) : updateGoal(blob, fieldsOf(input))),
          example: { create: { name: 'Holiday', target: 40000 }, update: { id: 'g2', deadline: '2027-12' } },
        }),
        recordKind({
          name: 'savings_transfer',
          line: 'a recurring monthly transfer of money that stays yours, as the Budget page\'s saving dialog (ids in get_assets view summary savingsTransfers). The budget counts it as saving, not spending. On create: name and destinationKind. '
            + 'A new transfer, a new destination, or paused true to false starts next month, so no month posts twice. On update a mode change keeps what it moves now.',
          create: {
            name: transferName.describe('Required on create.'),
            destinationKind: savingDestinationEnum.describe(`${savingDestinationHelp} Required on create.`),
            savingsAccountId: z.string().min(1).optional().describe('Only with destinationKind "savingsAccount"; alone on update it moves a savings-account transfer to another account.'),
            mode: savingModeEnum.optional().describe(`${savingModeHelp} Default "amount" on create.`),
            amount: transferAmount.optional(),
            percent: transferPercent.optional(),
            paused: z.boolean().optional().describe('true = set up, or stopped, without moving money; false resumes it from next month.'),
            bufferTargetAmount: z.number().positive().optional()
              .describe('Create only. A buffer builder (destinationKind "bufferAccount", mode "amount"): the buffer balance in kr, above today\'s, at which the transfer removes itself.'),
            accountNumber: z.string().max(40).optional().describe(savingAccountNumberHelp),
          },
          update: {
            id: z.string().min(1).describe('For update only: the transfer\'s id (from get_assets view summary savingsTransfers).'),
            name: transferName.optional().describe('Required on create.'),
            destinationKind: savingDestinationEnum.optional().describe(`${savingDestinationHelp} Required on create.`),
            savingsAccountId: z.string().min(1).optional().describe('Only with destinationKind "savingsAccount"; alone on update it moves a savings-account transfer to another account.'),
            mode: savingModeEnum.optional().describe(`${savingModeHelp} Default "amount" on create.`),
            amount: transferAmount.optional(),
            percent: transferPercent.optional(),
            paused: z.boolean().optional().describe('true = set up, or stopped, without moving money; false resumes it from next month.'),
            accountNumber: z.string().max(40).nullable().optional().describe(`${savingAccountNumberHelp} On update null clears it; a new destination clears it too unless a number is given with it.`),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => (input.create
            ? addSavingsTransfer(blob, fieldsOf(input), savingsMonth(blob))
            : updateSavingsTransfer(blob, fieldsOf(input), savingsMonth(blob))),
          example: { create: { name: 'BSU', destinationKind: 'bsu', mode: 'amount', amount: 2000 }, update: { id: 's1', amount: 2500 } },
        }),
        recordKind({
          name: 'savings_allocation',
          line: 'a row of the savings plan that splits the monthly savings target across destinations (the Budget page\'s allocation panel; ids in get_assets view summary savingsAllocations). '
            + 'A plan only: no money moves until monthly_work action create_plan_transfers. On create: destinationKind. A row that is not counted (paused, revolving debt, no mortgage) only changes its mode.',
          create: allocationFields,
          update: {
            id: z.string().min(1).describe('For update only: the row\'s id (from get_assets view summary savingsAllocations).'),
            ...allocationFields,
            destinationKind: allocationFields.destinationKind.optional(),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => (input.create
            ? addSavingsAllocation(blob, fieldsOf(input))
            : updateSavingsAllocation(blob, fieldsOf(input), savingsMonth(blob))),
          example: { create: { destinationKind: 'debt', debtId: 'd1', mode: 'amount', amount: 1000 }, update: { id: 'a1', percent: 50 } },
        }),
        recordKind({
          name: 'savings_account',
          line: `a savings account (ids ${savingsAccountIdHelp}): its name and balance. On create: name; balance 0 by default.`,
          create: {
            name: z.string().min(1).optional().describe('Required on create.'),
            balance: kr.optional().describe('Balance in kr.'),
          },
          update: {
            id: z.string().min(1).describe(`For update only: the account's id (${savingsAccountIdHelp}).`),
            name: z.string().min(1).optional().describe('Required on create.'),
            balance: kr.optional().describe('Balance in kr.'),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => upsertSavingsAccount(blob, input),
          example: { create: { name: 'Holiday account', balance: 15000 }, update: { id: 's1', balance: 85000 } },
        }),
      ],
      actions: [
        action({
          name: 'set_month_override',
          object: 'month_override',
          line: 'set what the savings transfers move in one month instead of the plan (for example 0 in a tight month), or clear it with amount null. Only the current or a later month. '
            + 'The plan\'s loan paydowns are fixed expenses and come on top. When this month\'s transfers already posted, their balances are corrected by the difference. The set months are in get_budget view summary savingsMonthAdjustments.',
          shape: {
            month: month12.describe("'YYYY-MM' (month 01-12), the current month or later."),
            amount: z.number().min(0).nullable().describe('kr the transfers move that month (rounded to whole kr); null clears the adjustment.'),
          },
          build: (blob, input) => setSavingsMonthOverride(blob, input, savingsMonth(blob)),
          example: { month: '2027-01', amount: 500 },
        }),
        action({
          name: 'set_buffer_earmarks',
          object: 'buffer_earmarks',
          line: 'replace the list of parts of the buffer account set aside for a known cost (for example holiday pay saved for next year). The money stays in the buffer and in net worth, but the emergency-fund figures in get_savings count only the free part (bufferFree). '
            + 'Give the whole list each time: keep an earmark by its id (get_savings bufferEarmarks), leave id out for a new one, leave a row out to remove it; an empty list removes all.',
          shape: {
            earmarks: z.array(z.strictObject({
              id: z.string().min(1).optional().describe('An existing earmark\'s id, to keep it; leave out for a new one.'),
              label: z.string().min(1).describe('What the money is for.'),
              amount: kr.describe('Amount set aside in kr.'),
              until: month12.optional().describe("'YYYY-MM': the last month it is held. After that it no longer counts."),
              active: z.boolean().optional().describe('From the read (get_savings bufferEarmarks); ignored.'),
            })).describe('The whole list.'),
          },
          // A row copied from the read keeps its active flag: it is derived, so it is not stored.
          build: (blob, input) => setBufferEarmarks(blob, { earmarks: input.earmarks.map(({ active: _active, ...e }) => e) }),
          example: { earmarks: [{ label: 'Car repair', amount: 20000, until: '2027-03' }] },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'goal',
      line: 'a savings goal.',
      keys: { id: recordId },
      build: (blob, keys) => deleteGoal(blob, keys),
      example: { id: 'g1' },
    }),
    deleteKind({
      name: 'savings_transfer',
      line: 'a savings transfer; balances it already moved stay.',
      keys: { id: recordId },
      build: (blob, keys) => deleteSavingsTransfer(blob, keys),
      example: { id: 's1' },
    }),
    deleteKind({
      name: 'savings_allocation',
      line: 'a savings-plan row; transfers already made from it stay.',
      keys: { id: recordId },
      build: (blob, keys) => deleteSavingsAllocation(blob, keys),
      example: { id: 'a2' },
    }),
    deleteKind({
      name: 'savings_account',
      line: 'a savings account.',
      keys: { id: recordId },
      build: (blob, keys) => deleteSavingsAccount(blob, keys),
      example: { id: 's1' },
    }),
  ],
};
