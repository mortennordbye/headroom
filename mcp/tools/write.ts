// Tier 2: write/mutation tools. Thin zod wrappers over the pure builders in
// mcp/mutations.ts. Each does a rev-guarded read-modify-write via applyMutation
// (409-retry) and returns a before/after diff. The whole rest of the blob is
// preserved; the server's isValidFinancePayload / preserveUserFields / reconcile
// guards still run. The data-safety invariants are tested against mutations.ts.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { applyMutation, RevConflictError, restoreRevision, undoRevision, getBrreg, getData } from '../client';
import { budgetIncomes, companyContext, effectiveIncome, employerCost, netMonthlyFor } from '../derive';
import {
  runMonthlyWork, answerCatchUp, assertPensionPostingsSettled, assertPostingsSettled, assertSettingsSettled, MORTGAGE_POSTING_FIELDS,
} from '../monthlyWork';
import { osloMonthKey } from '../../src/lib/date';
import { TRANSACTION_SEGMENTS, type TransactionSegment } from '../../src/lib/segments';
import { outlayRefundMonth } from '../../src/lib/outlays';
import { makeId } from '../../src/lib/savingsMigration';
import { jsonResult, errorResult, type FieldChange } from '../util';
import {
  CATEGORY_KEYS,
  GOAL_SOURCES,
  EXPENSE_TYPES,
  type CategoryKey,
  type GoalSource,
  type ExpenseType,
  setCategoryBudget,
  addGoal,
  updateGoal,
  addFixedExpense,
  updateFixedExpense,
  updateAssumptions,
  ASSUMPTION_RANGES,
  type AssumptionKey,
  updateSettings,
  REGIONS,
  LANGUAGES,
  DISPLAY_CURRENCIES,
  CUSTOM_TAX_RATE_RANGE,
  CURRENCY_CODE_MAX,
  DEFAULT_NOK_TO_USD,
  updateEmployerCost,
  EMPLOYER_COST_RANGES,
  BILLING_RANGES,
  SOLVE_FOR,
  updateForecastScenarios,
  FORECAST_RANGES,
  setAiContext,
  setProfile,
  deleteGoal,
  deleteFixedExpense,
  addTransaction,
  updateTransaction,
  deleteTransaction,
  RULE_TYPES,
  type RuleType,
  addRule,
  deleteRule,
  markOutlaysRefunded,
  updateAsset,
  setBufferEarmarks,
  upsertSavingsAccount,
  deleteSavingsAccount,
  DEBT_TYPES,
  upsertDebt,
  deleteDebt,
  updateLoan,
  updateCurrentMortgage,
  setCoOwners,
  setMonthlyIncome,
  SALARY_CHANGE_TYPES,
  BONUS_TYPES,
  addSalary,
  addBonus,
  addJob,
  updateJob,
  deleteJob,
  updateSalary,
  deleteSalary,
  updateBonus,
  deleteBonus,
  addOvertime,
  updateOvertime,
  deleteOvertime,
  addHoursSnapshot,
  updateHoursSnapshot,
  deleteHoursSnapshot,
  PAY_PERIODS,
  setTaxCard,
  setPayday,
  setPayslip,
  deletePayslip,
  PENSION_NUMBER_RANGES,
  type PensionNumberKey,
  updatePension,
  HOUSING_MODES,
  setHousingMode,
  updateTransition,
  setCapacityOverrides,
  setBsuUsed,
  setHistoryMonth,
  deleteHistoryMonth,
  clearHistory,
  COMPANY_GROUP_KINDS,
  COST_LINE_PERS,
  upsertCompanyGroup,
  deleteCompanyGroup,
  upsertCompanyCostLine,
  deleteCompanyCostLine,
  updateCompanySettings,
  setupCompanyQuick,
  calibrateCompanyFromAccounts,
  EXPENSE_DESTINATIONS,
  SAVING_DESTINATIONS,
  SAVING_MODES,
  ALLOCATION_DESTINATIONS,
  ALLOCATION_MODES,
  type AllocationMode,
  type SavingsMonth,
  addSavingsTransfer,
  updateSavingsTransfer,
  deleteSavingsTransfer,
  setSavingsMonthOverride,
  addSavingsAllocation,
  updateSavingsAllocation,
  deleteSavingsAllocation,
  createPlanTransfers,
  syncPlanAmounts,
  resolveGainReview,
  type PlanMonth,
} from '../mutations';
import type { CompanyAccounts } from '../../src/lib/companyAccounts';
import { isValidOrgnr } from '../../src/lib/validators';
import { QUICK_GUESS_KEYS, QUICK_RESALE_MAX_PCT, type QuickGuessKey } from '../../src/lib/companySetup';
import { STYRK_CODES } from '../../src/lib/marketWage';
import type { PayPeriod } from '../../src/lib/forskuddstrekk';
import type { Region } from '../../src/lib/norwegianTax';
import type { Language } from '../../src/i18n/translations';
import type { SolveFor } from '../../src/lib/employerCost';
import type {
  DebtType, SalaryChangeType, BonusType, ExpenseDestinationKind, SavingDestinationKind, SavingMode, AllocationDestinationKind, HousingMode,
} from '../../src/context/FinanceContext';
import {
  LEVER_RANGES, BONUS_POOL_MAX_PCT, TARGET_MARGIN_RANGE, RESALE_MARKUP_MAX_PCT, DEFAULT_RESALE_MARKUP_PCT, MAX_OWNERS, MAX_MARKET_FIGURES, COMPANY_KR_MAX,
  type CompanyGroupKind, type CostLinePer,
} from '../../src/lib/companyCost';

const readWrite = { readOnlyHint: false, openWorldHint: false } as const;
const categoryEnum = z.enum(CATEGORY_KEYS as unknown as [CategoryKey, ...CategoryKey[]]);
const sourceEnum = z.enum(GOAL_SOURCES as unknown as [GoalSource, ...GoalSource[]]);
const typeEnum = z.enum(EXPENSE_TYPES as unknown as [ExpenseType, ...ExpenseType[]]);
const yearMonth = z.string().regex(/^\d{4}-\d{2}$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** 'YYYY-MM' with a month of 01-12. */
const month12 = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const ruleTypeEnum = z.enum(RULE_TYPES as unknown as [RuleType, ...RuleType[]]);
const debtTypeEnum = z.enum(DEBT_TYPES as unknown as [DebtType, ...DebtType[]]);
const salaryChangeEnum = z.enum(SALARY_CHANGE_TYPES as unknown as [SalaryChangeType, ...SalaryChangeType[]]);
const bonusTypeEnum = z.enum(BONUS_TYPES as unknown as [BonusType, ...BonusType[]]);
const kindEnum = z.enum(['expense', 'income']);
const payPeriodEnum = z.enum(PAY_PERIODS as unknown as [PayPeriod, ...PayPeriod[]]);
const kr = z.number().min(0);
const pct = z.number().min(0).max(100);
const segmentEnum = z.enum(TRANSACTION_SEGMENTS as unknown as [TransactionSegment, ...TransactionSegment[]]);
const segmentHelp =
  'How the row counts: "transfer" = a move between your own accounts (not spending, not income), "oneOff" = spending outside the normal month (expenses only), "outlay" = paid for the employer and paid back (on an expense: an outlay, open until mark_outlays_refunded; on income: the refund of one). Outlays count as neither spending nor income. "notTransfer" = ordinary spending or income that the transfer matcher or a transfer rule would net out; the other leg of a matched pair counts again too, unless it is marked "transfer". Absent = ordinary.';
const expenseDestinationEnum = z.enum(EXPENSE_DESTINATIONS as unknown as [ExpenseDestinationKind, ...ExpenseDestinationKind[]]);
const savingDestinationEnum = z.enum(SAVING_DESTINATIONS as unknown as [SavingDestinationKind, ...SavingDestinationKind[]]);
const savingModeEnum = z.enum(SAVING_MODES as unknown as [SavingMode, ...SavingMode[]]);
const allocationDestinationEnum = z.enum(ALLOCATION_DESTINATIONS as unknown as [AllocationDestinationKind, ...AllocationDestinationKind[]]);
const allocationModeEnum = z.enum(ALLOCATION_MODES as unknown as [AllocationMode, ...AllocationMode[]]);

/** The loan-link and matching fields of a fixed expense (ExpenseDialog). */
const expenseLinkFields = {
  match: z.string().max(200).nullable().optional()
    .describe('Merchant or text pattern (for example an account number or "Ruter"): only transactions that contain it draw this expense down. Takes priority over category. null or "" removes it.'),
  destinationKind: expenseDestinationEnum.optional()
    .describe('"mortgage" or "debt" (with debtId): the payment brings that loan balance down each month by its principal part. The mortgage is only offered when housingMode is not "first_buyer".'),
  debtId: z.string().min(1).optional().describe('The debt this expense pays, from get_assets_and_debts debts. Only with destinationKind "debt".'),
  mortgagePaymentScope: z.enum(['whole', 'myShare']).optional()
    .describe('Mortgage with co-owners only: "whole" (default) = amount is the whole joint instalment, "myShare" = amount is only your share of it. Without co-owners carrying part of the loan it is ignored and the stored value is kept, as in the app.'),
  automationPaused: z.boolean().optional()
    .describe('true keeps the loan link but stops moving the balance. Setting it back to false resumes from next month; paused months are never back-posted.'),
  rollover: z.boolean().optional()
    .describe('Envelope only (with category or match): true rolls the room left at month end into next month ("Overfør ubrukt"). Overspending does not carry. false turns it off (the default).'),
};

const savingDestinationHelp =
  'Where the money goes: "bufferAccount" (the buffer/emergency account), "portfolio" (Aksjer og fond, the fund portfolio), "bsu", or "savingsAccount" with savingsAccountId (from get_assets_and_debts assets.savingsAccounts).';
const savingAccountNumberHelp =
  'The destination\'s account number: Norwegian (11 digits, "1234.56.78903", MOD11-checked) or an IBAN (mod-97-checked). ' +
  'With it, the cashflow and year review count imported payments to that account as this saving even when the amount or text differs from the plan (rows the user marked by hand excepted); rows without an account number still match by name. ' +
  'It matters mainly for an account that is not connected: moves between two connected accounts are already netted as transfers.';
const savingModeHelp =
  'How it is sized: "amount" = fixed kr per month (give amount), "percent" = a share of the month\'s income after fixed expenses, so it follows income (give percent), "rest" = what is left of the savings target after the other transfers.';

/** This month and its net income, which percent and rest transfers are sized against. */
const savingsMonth = (blob: ExportPayload): SavingsMonth => {
  const monthKey = osloMonthKey();
  return { monthKey, income: effectiveIncome(blob, monthKey) };
};

/** Fields of a company role group; shared with simulate_company. */
export const companyGroupFields = {
  name: z.string().min(1).max(200).optional().describe("Role name, e.g. 'Konsulenter'."),
  kind: z.enum(COMPANY_GROUP_KINDS as unknown as [CompanyGroupKind, ...CompanyGroupKind[]]).optional()
    .describe('"delivery" bills clients and shares the overhead; "support" (management, HR) is overhead.'),
  count: z.number().min(0).max(100_000).optional().describe('FTE, decimals allowed. Your own group counts you too.'),
  avgGross: kr.optional().describe('Average fixed gross salary per FTE in kr per year.'),
  billablePct: pct.optional().describe('Billable share of AVAILABLE hours (after holidays, sick and internal time), %.'),
  hourlyRate: kr.optional().describe('List price per hour in kr.'),
  realizationPct: pct.optional().describe('Share of the list price the client really pays, %. Default 100 on create.'),
};

/** Fields of a company cost line; shared with simulate_company. */
export const companyCostLineFields = {
  label: z.string().min(1).max(200).optional(),
  amount: kr.optional().describe('kr per year (per="company"), kr per head per year (per="head"), or % of total salary (per="pctOfSalary", 100 or less).'),
  per: z.enum(COST_LINE_PERS as unknown as [CostLinePer, ...CostLinePer[]]).optional().describe('Default "company" on create.'),
};

const leverFields = {
  utilizationPp: z.number().optional().describe(`Delivery groups' billable share, percentage points (${LEVER_RANGES.utilizationPp.min} to ${LEVER_RANGES.utilizationPp.max}; clamped).`),
  ratePct: z.number().optional().describe(`All hourly rates, % (${LEVER_RANGES.ratePct.min} to ${LEVER_RANGES.ratePct.max}; clamped).`),
  salaryPct: z.number().optional().describe(`The groups' salaries, % (${LEVER_RANGES.salaryPct.min} to ${LEVER_RANGES.salaryPct.max}; clamped). Your own salary comes from the salary page.`),
  realizationPp: z.number().optional().describe(`All realization, percentage points (${LEVER_RANGES.realizationPp.min} to ${LEVER_RANGES.realizationPp.max}; clamped).`),
};
export const companyLeversSchema = z.object(leverFields);

/** The company-level money settings: resale, depreciation, net finance and the payout share. */
export const companyMoneyFields = {
  resale: z.object({
    cost: z.number().min(0).max(COMPANY_KR_MAX).optional().describe('What the resold subcontractors cost, kr per year.'),
    markupPct: z.number().min(0).max(RESALE_MARKUP_MAX_PCT).optional().describe(`What the client pays on top of that cost, % (0-${RESALE_MARKUP_MAX_PCT}).`),
  }).nullable().optional()
    .describe(`Subcontractors billed on to clients (videresalg): revenue = cost x (1 + mark-up), the cost is a cost before bonus. Only given fields change (a new one starts at mark-up ${DEFAULT_RESALE_MARKUP_PCT}); null removes it.`),
  depreciation: z.number().min(0).max(COMPANY_KR_MAX).nullable().optional().describe('Depreciation (avskrivninger), kr per year: a cost before bonus. null removes it.'),
  financeNet: z.number().min(0).max(COMPANY_KR_MAX).nullable().optional().describe('Net finance cost (interest paid less earned), kr per year, after the operating result and before tax. null removes it.'),
  payoutPct: z.number().min(0).max(100).nullable().optional().describe('Share of the result after tax paid out as dividend, %. null removes it (0).'),
};

export async function run(build: (blob: ExportPayload) => FieldChange[]) {
  try {
    let changes: FieldChange[] = [];
    const { rev, unchanged } = await applyMutation(
      (blob) => {
        changes = build(blob);
        return blob;
      },
      // The changed fields without row ids (debts[<uuid>].balance → debts.balance):
      // the history label is for people scanning the list, and ids are noise there.
      () => [...new Set(changes.map((c) => c.field.replace(/\[[^\]]*\]/g, '')))].join(', '),
    );
    if (unchanged) return jsonResult({ ok: true, rev, unchanged: true, note: 'already set; nothing was saved' });
    return jsonResult({ ok: true, rev, changed: changes, undo: `undo_change with rev ${rev}` });
  } catch (e) {
    if (e instanceof RevConflictError) {
      return errorResult('the data changed on the server during the write; nothing was saved, try again');
    }
    return errorResult(String((e as Error).message));
  }
}

/**
 * Like run(), for a write that reports more than the diff (the monthly work, a
 * plan button). One rev-checked write, so undo_change reverts all of it. The
 * result lists the changed top-level fields and the builder's own report
 * instead of every before/after value (a categorized month of bank rows would
 * be thousands of lines).
 */
export async function runReport<R extends object>(build: (blob: ExportPayload) => { changes: FieldChange[]; report: R }) {
  try {
    let out: { changes: FieldChange[]; report: R } = { changes: [], report: {} as R };
    const fields = () => [...new Set(out.changes.map((c) => c.field.replace(/\[[^\]]*\]/g, '').split('.')[0]))];
    const { rev, unchanged } = await applyMutation(
      (blob) => {
        out = build(blob);
        return blob;
      },
      () => fields().join(', '),
    );
    if (unchanged) return jsonResult({ ok: true, rev, unchanged: true, ...out.report });
    return jsonResult({ ok: true, rev, changedFields: fields(), ...out.report, undo: `undo_change with rev ${rev}` });
  } catch (e) {
    if (e instanceof RevConflictError) {
      return errorResult('the data changed on the server during the write; nothing was saved, try again');
    }
    return errorResult(String((e as Error).message));
  }
}

type DisplayCurrency = NonNullable<ExportPayload['displayCurrency']>;

/**
 * Wrap a settings builder: refuse it (nothing saved) when it changes a setting
 * that decides what posts this month while a posting or catch-up waits.
 */
const settled = (build: (blob: ExportPayload) => FieldChange[]) => (blob: ExportPayload): FieldChange[] => {
  const before = structuredClone(blob);
  const changes = build(blob);
  assertSettingsSettled(before, changes, osloMonthKey());
  return changes;
};

/** The current month as the allocation panel sizes it (see PlanMonth). */
const planMonth = (blob: ExportPayload): PlanMonth => {
  const monthKey = osloMonthKey();
  return { monthKey, planIncome: budgetIncomes(blob)[monthKey] ?? netMonthlyFor(blob, monthKey), viewIncome: effectiveIncome(blob, monthKey) };
};

export function registerWriteTools(server: McpServer) {
  server.registerTool(
    'run_monthly_work',
    {
      title: 'Run the monthly work',
      description:
        'Do the work the app does by itself when it is opened in a browser, on the stored data, in the same order and with the same code: ' +
        'drop old paydown stamps, categorize bank rows with the app\'s own categorizer across all history: rows without a category, rows auto-labelled «other», auto labels an older ruleset got wrong, and any row a category rule matches get relabelled; rows the user labelled by hand never change, ' +
        'post this month\'s automatic transfers and loan paydowns for every rule due for exactly one month, mark a portfolio posting for a gain review, ' +
        'remove a buffer builder that reached its target, and save this month\'s net-worth and balance snapshots. ' +
        'A rule due for two months or more posts nothing: it comes back in pendingQuestions.catchUps, answer it with answer_catch_up. ' +
        'Nothing posts while automation is off (automationEnabled false). Running it twice in a month changes nothing the second time. ' +
        'Call it first whenever a read tool returns monthlyWorkDue: true. dryRun true returns the same summary and writes nothing. One undoable write.',
      inputSchema: { dryRun: z.boolean().optional().describe('true = report what would change, write nothing.') },
      annotations: { title: 'Run the monthly work', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    async ({ dryRun }) => {
      const month = osloMonthKey();
      if (dryRun) {
        try {
          const { blob } = await getData();
          const { changes, summary } = runMonthlyWork(structuredClone(blob), month);
          return jsonResult({ ok: true, dryRun: true, wouldChangeFields: [...new Set(changes.map((c) => c.field))], ...summary });
        } catch (e) {
          return errorResult(String((e as Error).message));
        }
      }
      return runReport((blob) => {
        const { changes, summary } = runMonthlyWork(blob, month);
        return { changes, report: summary };
      });
    },
  );

  server.registerTool(
    'answer_catch_up',
    {
      title: 'Answer a catch-up question',
      description:
        'Answer an automatic transfer or loan paydown that is two months or more behind (get_pending_questions catchUps), as the app\'s prompt does. ' +
        'choice "all" posts every month that is due; "one" posts only one month and skips the rest. Either way the rule is then up to date, so it does not ask again. ' +
        'Give ruleId for one question, or all: true for every waiting question (answered one after another). Call run_monthly_work first. One undoable write.',
      inputSchema: {
        ruleId: z.string().min(1).optional().describe('ruleId from get_pending_questions catchUps.'),
        all: z.boolean().optional().describe('true = answer every waiting catch-up question with the same choice.'),
        choice: z.enum(['all', 'one']),
      },
      annotations: { title: 'Answer a catch-up question', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    (args) => runReport((blob) => {
      const { changes, answered } = answerCatchUp(blob, args, osloMonthKey());
      return { changes, report: { answered } };
    }),
  );

  server.registerTool(
    'resolve_gain_review',
    {
      title: 'Answer the portfolio gain review',
      description:
        'After an automatic transfer into the fund portfolio the app asks the user to read the real figures off the broker, because a deposit does not change the gain (get_pending_questions gainReview). ' +
        'Give both unrealizedGain (may be negative) and portfolio (the total value) as the user reads them, or skip: true to keep the figures. Either way the question clears. One undoable write.',
      inputSchema: {
        unrealizedGain: z.number().optional().describe('Unrealized gain in kr; negative for a loss.'),
        portfolio: kr.optional().describe('Total portfolio value in kr.'),
        skip: z.boolean().optional().describe('true = keep the figures, only clear the question.'),
      },
      annotations: { title: 'Answer the portfolio gain review', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    (args) => run((blob) => resolveGainReview(blob, args)),
  );

  server.registerTool(
    'create_plan_transfers',
    {
      title: 'Create transfers from the savings plan',
      description:
        'Turn the savings plan rows (savingsAllocations) that nothing moves to yet into live transfers, as the plan\'s «Aktiver fordelingen» button does: ' +
        'a savings target becomes a savings transfer, the mortgage or a debt a fixed expense that pays it down. The first move is next month. ' +
        'Refused when the plan is over-allocated or every row already has a transfer. Returns the created transfers. One undoable write.',
      inputSchema: {},
      annotations: { title: 'Create transfers from the savings plan', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    () => runReport((blob) => {
      const { changes, created } = createPlanTransfers(blob, planMonth(blob));
      return { changes, report: { created } };
    }),
  );

  server.registerTool(
    'sync_plan_amounts',
    {
      title: 'Sync the savings plan amounts',
      description:
        'Bring the transfers the savings plan created back in line with the plan after it was edited, as the plan\'s «Oppdater beløpene» button does. ' +
        'Only transfers made from a plan row change, never one set up by hand; a percent transfer gets a new percent, the others a new amount. ' +
        'Returns each change (name, field, from, to). Refused when nothing differs. One undoable write.',
      inputSchema: {},
      annotations: { title: 'Sync the savings plan amounts', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    () => runReport((blob) => {
      const { changes, synced } = syncPlanAmounts(blob, planMonth(blob));
      return { changes, report: { synced } };
    }),
  );

  server.registerTool(
    'set_category_budget',
    {
      title: 'Set a category budget',
      description: 'Set (or clear, with amount 0) the monthly budget for one spending category.',
      inputSchema: { category: categoryEnum, amount: z.number().min(0).describe('Monthly budget in kr; 0 clears it.') },
      annotations: { title: 'Set a category budget', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    ({ category, amount }) => run((blob) => setCategoryBudget(blob, { category, amount })),
  );

  const goalSourceHelp =
    'source is where the goal\'s current amount comes from: "manual" (manualCurrent), "bsu", "savings" (all savings accounts), "savingsAccount" (one account: give savingsAccountId), "bufferAccount", "portfolio" or "totalEquity". A used BSU (assets.bsuUsed) stays only on a goal that already tracks it.';
  const goalFields = {
    savingsAccountId: z.string().min(1).optional()
      .describe('The savings account the goal tracks, from get_assets_and_debts assets.savingsAccounts. Only with source "savingsAccount".'),
    manualCurrent: kr.optional().describe('Current amount in kr. Only with source "manual" (default 0).'),
    deadline: yearMonth.nullable().optional().describe("Target month 'YYYY-MM'. null removes it."),
    notes: z.string().max(2000).nullable().optional().describe('Free text. null or "" removes it.'),
  };

  server.registerTool(
    'add_goal',
    {
      title: 'Add a savings goal',
      description: `Create a new goal, as the goal dialog does. ${goalSourceHelp}`,
      inputSchema: {
        name: z.string().min(1),
        target: kr.describe('Target amount in kr.'),
        source: sourceEnum.optional().describe('Default "manual".'),
        ...goalFields,
      },
      annotations: { title: 'Add a savings goal', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addGoal(blob, { id: crypto.randomUUID(), ...args })),
  );

  server.registerTool(
    'update_goal',
    {
      title: 'Update a savings goal',
      description:
        `Change fields of an existing goal (id from get_savings_and_goals). Only provided fields change. ${goalSourceHelp} ` +
        'As in the goal dialog, a goal that leaves "manual" drops manualCurrent, and one that leaves "savingsAccount" drops savingsAccountId.',
      inputSchema: {
        id: z.string().min(1),
        name: z.string().min(1).optional(),
        target: kr.optional().describe('Target amount in kr.'),
        source: sourceEnum.optional(),
        ...goalFields,
      },
      annotations: { title: 'Update a savings goal', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateGoal(blob, args)),
  );

  server.registerTool(
    'add_fixed_expense',
    {
      title: 'Add a fixed expense',
      description:
        'Add a recurring budget line (rent, insurance, subscription, loan payment, etc.). Money that stays yours (a transfer to savings, the buffer or funds) is not an expense: use add_savings_transfer. ' +
        'To make the payment bring a loan balance down each month, set destinationKind ("mortgage", or "debt" with debtId from get_assets_and_debts). The first move is next month, so the current balance is not paid down twice.',
      inputSchema: {
        name: z.string().min(1),
        amount: z.number().positive().describe('Monthly amount in kr, above 0.'),
        type: typeEnum.optional().describe('Default "fixed". "subscription" is excluded from the emergency-fund runway.'),
        category: categoryEnum.optional().describe('Link to a spending category to make this an envelope.'),
        ...expenseLinkFields,
      },
      annotations: { title: 'Add a fixed expense', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addFixedExpense(blob, { id: crypto.randomUUID(), ...args })),
  );

  server.registerTool(
    'update_fixed_expense',
    {
      title: 'Update a fixed expense',
      description:
        'Change an existing fixed expense (id and current fields from get_assets_and_debts fixedExpenses). Only provided fields change; null clears category, match or the loan link. ' +
        'A new loan link, or automationPaused true to false, starts the automation from next month: months the balance already includes are never posted again.',
      inputSchema: {
        id: z.string().min(1),
        name: z.string().min(1).optional(),
        amount: z.number().positive().optional().describe('Monthly amount in kr, above 0.'),
        type: typeEnum.optional(),
        category: categoryEnum.nullable().optional().describe('Link to a spending category to make this an envelope; null removes the link.'),
        ...expenseLinkFields,
        destinationKind: expenseDestinationEnum.nullable().optional()
          .describe('"mortgage" or "debt" (with debtId): the payment brings that loan balance down each month. null removes the link.'),
      },
      annotations: { title: 'Update a fixed expense', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateFixedExpense(blob, args)),
  );

  const assumption = (key: AssumptionKey) => z.number().min(ASSUMPTION_RANGES[key][0]).max(ASSUMPTION_RANGES[key][1]);
  server.registerTool(
    'update_assumptions',
    {
      title: 'Update planning assumptions',
      description:
        'Change the Settings page\'s "Growth & savings" card. Only given fields change; ranges are the card\'s own. Rates are percent per year. The current values are in get_settings assumptions. ' +
        'savingsTargetPercent sizes "rest" savings transfers, so a change to it is refused while an automatic posting is due this month or any catch-up question waits: call run_monthly_work (and answer_catch_up) first. A call that changes only growth rates is always allowed; a call that also changes savingsTargetPercent is refused as a whole.',
      inputSchema: {
        savingsTargetPercent: assumption('savingsTargetPercent').optional().describe('Savings target, % of net income (0-100). Default 20.'),
        growthReturnRate: assumption('growthReturnRate').optional().describe('Expected yearly investment return, % (0-30). Default 7.'),
        houseGrowthRate: assumption('houseGrowthRate').optional().describe('Expected yearly house price growth, % (0-20). Default 3.'),
        cashGrowthRate: assumption('cashGrowthRate').optional().describe('Expected yearly interest on cash, % (0-15). Default 1.'),
        cryptoGrowthRate: assumption('cryptoGrowthRate').optional().describe('Expected yearly crypto growth, % (0-100). Default 0.'),
        restoreDefaults: z.boolean().optional()
          .describe('true = the card\'s "restore defaults" button: every growth rate and the savings target go back to the default. Not together with those fields.'),
      },
      annotations: { title: 'Update planning assumptions', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (fields) => run(settled((blob) => updateAssumptions(blob, fields))),
  );

  server.registerTool(
    'update_settings',
    {
      title: 'Update the app settings',
      description:
        'Change the Settings page\'s region, flat tax rate, balance-automation switch, language and display currency. Only given fields change. The current values are in get_settings. ' +
        'region, customTaxRatePct and automationEnabled change what posts this month, so a change to them is refused while an automatic posting is due this month or any catch-up question waits: call run_monthly_work (and answer_catch_up) first. ' +
        'Turning automationEnabled off stops every automatic transfer, loan paydown and pension post; balances stay. Turning it on posts nothing by itself: run_monthly_work then posts the rules due for one month and asks a catch-up question (answer_catch_up) for rules due two months or more, as the app does when the switch is turned on. ' +
        'lang and the currency settings only change how the app shows text and amounts; the MCP always reports kr.',
      inputSchema: {
        region: z.enum(REGIONS as unknown as [Region, ...Region[]]).optional()
          .describe('"no" = Norway (Norwegian tax rules, SSB data, holiday pay), "generic" = a flat tax rate (customTaxRatePct) and no Norway-only data. Default "no".'),
        customTaxRatePct: z.number().int().min(CUSTOM_TAX_RATE_RANGE[0]).max(CUSTOM_TAX_RATE_RANGE[1]).optional()
          .describe(`Flat income tax, whole % (${CUSTOM_TAX_RATE_RANGE[0]}-${CUSTOM_TAX_RATE_RANGE[1]}). Default 30. Only in region "generic" (it can be set in the same call as region).`),
        automationEnabled: z.boolean().optional().describe('The balance-automation master switch. Default true.'),
        lang: z.enum(LANGUAGES as unknown as [Language, ...Language[]]).optional().describe('App language: "nb" (Norwegian, default) or "en".'),
        displayCurrency: z.enum(DISPLAY_CURRENCIES as unknown as [DisplayCurrency, ...DisplayCurrency[]]).optional()
          .describe('Currency the app shows amounts in: "NOK" (default), "USD" (at nokToUsd) or "custom" (needs a custom currency, stored or given as customCurrency).'),
        nokToUsd: z.number().positive().optional().describe(`USD for 1 NOK, above 0. Default ${DEFAULT_NOK_TO_USD}.`),
        customCurrency: z.object({
          code: z.string().min(1).max(CURRENCY_CODE_MAX).describe(`Currency code, up to ${CURRENCY_CODE_MAX} characters (stored in capitals), e.g. "EUR".`),
          rate: z.number().positive().describe('Units of that currency for 1 NOK, above 0.'),
        }).optional().describe('The custom currency card\'s OK button: stores the code and rate and switches the display to it.'),
      },
      annotations: { title: 'Update the app settings', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run(settled((blob) => updateSettings(blob, args))),
  );

  const pageRange = ([min, max]: readonly [number, number]) => (max === Infinity ? z.number().min(min) : z.number().min(min).max(max));
  server.registerTool(
    'update_employer_cost',
    {
      title: 'Update the employer-cost settings',
      description:
        'Change the employer-cost page\'s settings: the cost assumptions (holiday pay, employer tax, overhead), the billing assumptions (hours, utilization, margin, billed rate), what the calculator solves for, and the salary override. Only given fields change; ranges are the page\'s own. The current values are in get_settings employerCost (get_employer_cost has the results). ' +
        'A solveFor switch first stores the value that was solved for, as the page does in Enkel: from "rate" the hourly rate goes into billedHourly, from "salary" the salary into salaryOverride, from "margin" the margin into targetMarginPct. Then the given fields apply, so a value given in the same call wins. In Avansert (companyModel.mode "advanced") the switch stores nothing, and the company model supplies the overhead and the billable hours. ' +
        'feriepengesatsPct is also the holiday-pay rate of the budget\'s net income, so a change to it is refused while an automatic posting is due this month or any catch-up question waits: call run_monthly_work (and answer_catch_up) first.',
      inputSchema: {
        feriepengesatsPct: pageRange(EMPLOYER_COST_RANGES.feriepengesatsPct).optional().describe('Holiday pay (feriepenger), % of gross (0-16). In region "generic": benefits and leave %. Default 12.'),
        payrollTaxPct: pageRange(EMPLOYER_COST_RANGES.payrollTaxPct).optional().describe('Employer tax (arbeidsgiveravgift), % (0-20). Default 14.1.'),
        overheadAnnual: pageRange(EMPLOYER_COST_RANGES.overheadAnnual).optional().describe('Flat overhead (equipment, software, office, insurance), kr per year, 0 or more. Default 90000.'),
        overheadPct: pageRange(EMPLOYER_COST_RANGES.overheadPct).optional().describe('Extra overhead, % of gross (0-50). Default 0.'),
        workHoursPerYear: pageRange(BILLING_RANGES.workHoursPerYear).optional().describe('Contracted work hours per year, 0 or more. Default 1950.'),
        utilizationPct: pageRange(BILLING_RANGES.utilizationPct).optional().describe('Billable share of the work hours, % (0-100). Default 80.'),
        billableHoursOverride: z.number().positive().nullable().optional().describe('Billable hours per year in place of work hours x utilization, above 0. null = derived.'),
        targetMarginPct: pageRange(BILLING_RANGES.targetMarginPct).optional().describe('Target margin, % of revenue (0-95). Default 30.'),
        hoursPerDay: pageRange(BILLING_RANGES.hoursPerDay).optional().describe('Hours per day, for the day rate, 0 or more. Default 7.5.'),
        billedHourly: kr.nullable().optional().describe('What the client is billed per hour for the user, kr. null = not known.'),
        solveFor: z.enum(SOLVE_FOR as unknown as [SolveFor, ...SolveFor[]]).optional()
          .describe('What the calculator derives from the other two: "rate" (default), "salary" or "margin".'),
        salaryOverride: kr.nullable().optional().describe('Gross salary per year for this page and the company model in place of the salary page\'s. null = follow the salary page.'),
        restoreDefaults: z.boolean().optional()
          .describe('true = the assumptions card\'s "restore defaults" button: every cost and billing setting (solveFor and billedHourly too) goes back to the default; the salary override stays. Not together with those fields.'),
      },
      annotations: { title: 'Update the employer-cost settings', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run(settled((blob) => updateEmployerCost(blob, args, employerCost(blob, osloMonthKey())))),
  );

  const lever = (key: keyof typeof FORECAST_RANGES, what: string) => {
    const [min, max] = FORECAST_RANGES[key];
    const n = z.number().min(min).max(max);
    return (key === 'years' ? n.int() : n).nullable().optional().describe(`${what} (${min} to ${max}). null = follow the page's seed again.`);
  };
  const scenarioLevers = {
    raisePct: lever('raisePct', 'Yearly pay raise, %'),
    savingsPct: lever('savingsPct', 'Share of net income saved, %'),
    returnPct: lever('returnPct', 'Yearly return on savings, %'),
    inflationPct: lever('inflationPct', 'Yearly inflation, %'),
    years: lever('years', 'Years to project, whole'),
  };
  server.registerTool(
    'update_forecast_scenarios',
    {
      title: 'Update the forecast scenarios',
      description:
        'Change the Forecast page\'s saved scenarios: scenario a (what get_forecast and what_if use), the compare scenario b, and whether compare is on. Only given levers change; ranges are the page\'s sliders. ' +
        'A lever that was never set follows a seed: in a, the live data (raise from the salary history, savings share from the savings plan, return from the growthReturnRate assumption, inflation from SSB; 15 years; 5000 kr extra); in b, the value in a. null sets a lever back to its seed. The current values are in get_settings forecastScenarios (null = seed).',
      inputSchema: {
        a: z.object({
          ...scenarioLevers,
          extraMonthly: lever('extraMonthly', 'Extra mortgage payment per month in the prepay-or-invest card, kr'),
        }).optional().describe('Scenario a.'),
        b: z.object(scenarioLevers).strict().optional().describe('Compare scenario b. It has no extraMonthly: it uses a\'s.'),
        compareOn: z.boolean().optional().describe('Show scenario b next to a.'),
      },
      annotations: { title: 'Update the forecast scenarios', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateForecastScenarios(blob, args)),
  );

  server.registerTool(
    'set_ai_context',
    {
      title: 'Set AI context notes',
      description:
        "Replace the user's free-text context/plans notes (long-term goals, e.g. going independent). This OVERWRITES — read the existing notes via get_overview or get_raw_data first if you mean to append.",
      inputSchema: { text: z.string().describe('The full notes text to store.') },
      annotations: { title: 'Set AI context notes', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    ({ text }) => run((blob) => setAiContext(blob, { text })),
  );

  server.registerTool(
    'set_profile',
    {
      title: 'Set user profile',
      description:
        "Update the user's optional profile. Only provided fields change (the others are left as-is). `birthDate` also drives the pension birth year. `riskProfile` and `incomeStability` set the emergency-fund band in get_savings_and_goals and get_recommendations: low 6 to 9 months, medium (or unset) 3 to 6, high 3 to 4, and variable income adds 3 months to both ends. The risk profile also sets when a portfolio goal glide path starts (7/5/3 years before the deadline), and the job-change buffer in get_recommendations.",
      inputSchema: {
        name: z.string().optional().describe("The user's display name."),
        birthDate: isoDate.optional().describe("Date of birth as 'YYYY-MM-DD'."),
        riskProfile: z.enum(['low', 'medium', 'high']).nullable().optional()
          .describe('How much risk the user accepts. null clears it (then read as medium).'),
        incomeStability: z.enum(['stable', 'variable']).nullable().optional()
          .describe('"variable" for self-employed or commission pay. null clears it (then read as stable).'),
      },
      annotations: { title: 'Set user profile', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (fields) => run((blob) => setProfile(blob, fields)),
  );

  server.registerTool(
    'delete_goal',
    {
      title: 'Delete a savings goal',
      description: 'Remove a goal (id from get_savings_and_goals).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a savings goal', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteGoal(blob, args)),
  );

  server.registerTool(
    'delete_fixed_expense',
    {
      title: 'Delete a fixed expense',
      description: 'Remove a recurring budget line (id from get_assets_and_debts fixedExpenses).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a fixed expense', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteFixedExpense(blob, args)),
  );

  // ── Transactions ──────────────────────────────────────────────────────────

  server.registerTool(
    'add_transaction',
    {
      title: 'Add a transaction',
      description: 'Record a manual transaction. amount is always positive; kind says whether it is money out or in.',
      inputSchema: {
        date: isoDate.describe("'YYYY-MM-DD'."),
        description: z.string().min(1),
        amount: z.number().positive().describe('Amount in kr, positive.'),
        category: categoryEnum.optional(),
        kind: kindEnum.optional().describe('Default "expense".'),
        segment: segmentEnum.optional().describe(segmentHelp),
      },
      annotations: { title: 'Add a transaction', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addTransaction(blob, { id: crypto.randomUUID(), ...args })),
  );

  server.registerTool(
    'update_transaction',
    {
      title: 'Update a transaction',
      description:
        'Change fields of a transaction (id from query_transactions or get_raw_data). Only provided fields change. Setting category marks it as a manual choice, so bank sync and rules leave it alone; category null makes it uncategorized. A row changed to income loses a "oneOff" segment; an "outlay" whose kind flips loses it too. A row that stops being an outlay expense loses its refunded mark.',
      inputSchema: {
        id: z.string().min(1),
        date: isoDate.optional(),
        description: z.string().min(1).optional(),
        amount: z.number().positive().optional(),
        category: categoryEnum.nullable().optional(),
        kind: kindEnum.optional(),
        segment: segmentEnum.nullable().optional().describe(`${segmentHelp} null makes it ordinary spending again.`),
      },
      annotations: { title: 'Update a transaction', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateTransaction(blob, args)),
  );

  server.registerTool(
    'delete_transaction',
    {
      title: 'Delete a transaction',
      description:
        'Remove a transaction (id from get_raw_data). A bank-imported row is also remembered as deleted so the next bank sync does not bring it back.',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a transaction', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteTransaction(blob, args)),
  );

  // ── Savings transfers, month adjustment, allocation plan ─────────────────

  server.registerTool(
    'add_savings_transfer',
    {
      title: 'Add a savings transfer',
      description:
        'Add a recurring monthly transfer of money that stays yours (to the buffer account, the fund portfolio, BSU or a savings account), as the Budget page saving dialog does. ' +
        'The budget counts it as saving, not spending. The first move is next month, so the balance is not raised for the current month. ' +
        'bufferTargetAmount makes it a buffer builder: a fixed amount to the buffer account that removes itself once the buffer balance reaches the target.',
      inputSchema: {
        name: z.string().min(1).max(200),
        destinationKind: savingDestinationEnum.describe(savingDestinationHelp),
        savingsAccountId: z.string().min(1).optional().describe('Only with destinationKind "savingsAccount".'),
        mode: savingModeEnum.optional().describe(`${savingModeHelp} Default "amount".`),
        amount: z.number().positive().optional().describe('kr per month; required when mode is "amount".'),
        percent: z.number().positive().max(100).optional().describe('% of the month\'s income after fixed expenses; required when mode is "percent".'),
        paused: z.boolean().optional().describe('true = set up but not moving money yet.'),
        bufferTargetAmount: z.number().positive().optional()
          .describe('Buffer builder only (destinationKind "bufferAccount", mode "amount"): the buffer balance in kr, above today\'s, at which the transfer removes itself.'),
        accountNumber: z.string().max(40).optional().describe(savingAccountNumberHelp),
      },
      annotations: { title: 'Add a savings transfer', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addSavingsTransfer(blob, { id: crypto.randomUUID(), ...args }, savingsMonth(blob))),
  );

  server.registerTool(
    'update_savings_transfer',
    {
      title: 'Update a savings transfer',
      description:
        'Change a savings transfer (id from get_assets_and_debts savingsTransfers). Only provided fields change. ' +
        'Changing the mode keeps what it moves now: to "percent" without percent takes the share that moves the same kr, to "amount" without amount keeps the current kr. ' +
        'A new destination, or paused true to false, starts it from next month, so no month is posted twice.',
      inputSchema: {
        id: z.string().min(1),
        name: z.string().min(1).max(200).optional(),
        destinationKind: savingDestinationEnum.optional().describe(savingDestinationHelp),
        savingsAccountId: z.string().min(1).optional().describe('Required with destinationKind "savingsAccount"; alone it moves a savings-account transfer to another account.'),
        mode: savingModeEnum.optional().describe(savingModeHelp),
        amount: z.number().positive().optional().describe('kr per month; only when the mode is "amount".'),
        percent: z.number().positive().max(100).optional().describe('% of the month\'s income after fixed expenses; only when the mode is "percent".'),
        paused: z.boolean().optional().describe('true stops it without losing its setup; false resumes it from next month.'),
        accountNumber: z.string().max(40).nullable().optional().describe(`${savingAccountNumberHelp} null clears it; a new destination clears it too unless a number is given with it.`),
      },
      annotations: { title: 'Update a savings transfer', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateSavingsTransfer(blob, args, savingsMonth(blob))),
  );

  server.registerTool(
    'delete_savings_transfer',
    {
      title: 'Delete a savings transfer',
      description: 'Remove a savings transfer (id from get_assets_and_debts savingsTransfers). Balances it already moved stay as they are.',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a savings transfer', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteSavingsTransfer(blob, args)),
  );

  server.registerTool(
    'set_savings_month_override',
    {
      title: 'Adjust one month\'s saving',
      description:
        'Set what the savings transfers move in one month instead of the plan (for example 0 in a tight month), or clear it with amount null so the month follows the plan again. ' +
        'Only the current or a later month; a past month is recorded. The plan\'s loan paydowns are fixed expenses and come on top. ' +
        'If this month\'s transfers already posted, the balances they moved are corrected by the difference. The months set now are in get_budget_summary savingsMonthAdjustments.',
      inputSchema: {
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe("'YYYY-MM' (month 01-12), the current month or later."),
        amount: z.number().min(0).nullable().describe('kr the transfers move that month (rounded to whole kr); null clears the adjustment.'),
      },
      annotations: { title: 'Adjust one month\'s saving', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setSavingsMonthOverride(blob, args, savingsMonth(blob))),
  );

  const allocationFields = {
    destinationKind: allocationDestinationEnum
      .describe(`${savingDestinationHelp} Also "mortgage" (not for a first-time buyer) or "debt" with debtId (not a revolving debt): extra paydown.`),
    savingsAccountId: z.string().min(1).optional().describe('Only with destinationKind "savingsAccount".'),
    debtId: z.string().min(1).optional().describe('Only with destinationKind "debt" (id from get_assets_and_debts debts).'),
    mode: allocationModeEnum.optional()
      .describe('"percent" (default) = a share of the savings target, "amount" = fixed kr per month taken off the top, "rest" = what the other rows leave.'),
    percent: pct.optional().describe('Share of the savings target in %, for mode "percent". Default 0 on add.'),
    amount: kr.optional().describe('kr per month; required for mode "amount".'),
  };

  server.registerTool(
    'add_savings_allocation',
    {
      title: 'Add a savings-plan row',
      description:
        'Add a row to the plan that splits the monthly savings target across destinations (the Budget page allocation panel). It is a plan only: no money moves until the user creates the transfers from it in the app. The rows are in get_assets_and_debts savingsAllocations.',
      inputSchema: allocationFields,
      annotations: { title: 'Add a savings-plan row', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addSavingsAllocation(blob, { id: crypto.randomUUID(), ...args })),
  );

  server.registerTool(
    'update_savings_allocation',
    {
      title: 'Update a savings-plan row',
      description:
        'Change a savings-plan row (id from get_assets_and_debts savingsAllocations). Only provided fields change. A new destination replaces the old account or debt id. ' +
        'A mode change keeps what the row moves now, as the app does: to "amount" without amount pins its current kr, to "percent" without percent takes the share of the target that moves the same kr, leaving "amount" drops its kr. A given amount or percent wins. A row that is not counted (paused, revolving debt, no mortgage) only changes its mode.',
      inputSchema: { id: z.string().min(1), ...allocationFields, destinationKind: allocationFields.destinationKind.optional() },
      annotations: { title: 'Update a savings-plan row', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateSavingsAllocation(blob, args, savingsMonth(blob))),
  );

  server.registerTool(
    'delete_savings_allocation',
    {
      title: 'Delete a savings-plan row',
      description: 'Remove a savings-plan row (id from get_assets_and_debts savingsAllocations). Transfers already created from it stay.',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a savings-plan row', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteSavingsAllocation(blob, args)),
  );

  // ── Rules ─────────────────────────────────────────────────────────────────

  server.registerTool(
    'add_rule',
    {
      title: 'Add a transaction rule',
      description:
        'Add a rule that matches transaction text (case-insensitive substring of merchant/description). type "category" sets a category (needs category), "label" sets a display name (needs label), "transfer" marks matches as own-account transfers (not spending), "outlay" marks matching rows as outlays for the employer: new bank rows at sync, and stored unmarked expense rows dated after the last payday (a transfer rule wins; a row the user set back from outlay is never marked). An existing rule of the same type with the same match is replaced.',
      inputSchema: {
        type: ruleTypeEnum,
        match: z.string().min(1).describe('Text to match, e.g. a merchant name.'),
        category: categoryEnum.optional().describe('Required when type="category".'),
        label: z.string().min(1).optional().describe('Required when type="label".'),
      },
      annotations: { title: 'Add a transaction rule', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addRule(blob, { id: crypto.randomUUID(), ...args })),
  );

  server.registerTool(
    'delete_rule',
    {
      title: 'Delete a transaction rule',
      description: 'Remove a category, label, transfer or outlay rule (id from get_raw_data: categoryRules / labelRules / transferRules / outlayRules).',
      inputSchema: { type: ruleTypeEnum, id: z.string().min(1) },
      annotations: { title: 'Delete a transaction rule', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteRule(blob, args)),
  );

  // ── Outlays ───────────────────────────────────────────────────────────────

  server.registerTool(
    'mark_outlays_refunded',
    {
      title: 'Mark outlays as refunded',
      description:
        'Mark outlays (transactions with segment "outlay", money out) as refunded by the employer, or with clear=true make them open again. ids from get_spending_analysis openOutlays, or query_transactions with excludeTransfers=false (by default it hides outlays). The refund counts in `month` (default: the month of the last payday, since the refund came with that salary): when that month\'s income is an imported payslip\'s net, the refunded total is taken out of it, since the payslip includes the refund.',
      inputSchema: {
        ids: z.array(z.string().min(1)).min(1),
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe("'YYYY-MM' the refund came in. Default: the month of the last payday (payday setting), else the current month."),
        clear: z.boolean().optional().describe('true = undo: the outlays are open again.'),
      },
      annotations: { title: 'Mark outlays as refunded', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => markOutlaysRefunded(blob, {
      ids: args.ids, month: args.month ?? outlayRefundMonth(blob.payday ?? 0, new Date()), clear: args.clear,
    })),
  );

  // ── Balances ──────────────────────────────────────────────────────────────

  server.registerTool(
    'update_asset',
    {
      title: 'Update asset balances',
      description:
        'Change numeric asset fields. Only provided fields change. houseDebt is the current mortgage balance and stamps its month; houseValue is also mirrored into the transition housing data, as the app does. Savings accounts use upsert_savings_account; marking the BSU used is set_bsu_used. ' +
        'houseDebt is refused while an automatic posting is due this month or any catch-up question waits (the app posts those before the balance can be edited): call run_monthly_work (and answer_catch_up) first.',
      inputSchema: {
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
      annotations: { title: 'Update asset balances', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (fields) => run((blob) => {
      const month = osloMonthKey();
      assertPostingsSettled(blob, fields, MORTGAGE_POSTING_FIELDS, 'any', month);
      return updateAsset(blob, fields, month);
    }),
  );

  server.registerTool(
    'set_buffer_earmarks',
    {
      title: 'Set the buffer earmarks',
      description:
        'Replace the list of parts of the buffer account set aside for a known cost (for example holiday pay saved for next year\'s holiday deduction). The money stays in the buffer and in net worth, but the emergency-fund figures in get_savings_and_goals count only the free part (bufferFree). ' +
        'Give the whole list each time: keep an existing earmark by its id (from get_savings_and_goals bufferEarmarks), leave id out for a new one, and leave a row out to remove it. An empty list removes all.',
      inputSchema: {
        earmarks: z.array(z.object({
          id: z.string().min(1).optional(),
          label: z.string().min(1).describe('What the money is for.'),
          amount: kr.describe('Amount set aside in kr.'),
          until: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe("'YYYY-MM': the last month it is held. After that it no longer counts."),
        })),
      },
      annotations: { title: 'Set the buffer earmarks', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setBufferEarmarks(blob, args)),
  );

  server.registerTool(
    'upsert_savings_account',
    {
      title: 'Create or update a savings account',
      description:
        'Without id: create a savings account (name required, balance defaults to 0). With id (from get_raw_data assets.savingsAccounts): change its name and/or balance.',
      inputSchema: {
        id: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        balance: kr.optional().describe('Balance in kr.'),
      },
      annotations: { title: 'Create or update a savings account', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    ({ id, ...rest }) => run((blob) => upsertSavingsAccount(blob, { id: id ?? crypto.randomUUID(), create: !id, ...rest })),
  );

  server.registerTool(
    'delete_savings_account',
    {
      title: 'Delete a savings account',
      description: 'Remove a savings account (id from get_raw_data assets.savingsAccounts).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a savings account', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteSavingsAccount(blob, args)),
  );

  server.registerTool(
    'upsert_debt',
    {
      title: 'Create or update a debt',
      description:
        'Without id: create a non-mortgage debt (name, type, balance required; rate and minPayment too unless revolving, and rate may be left out with rateUnknown: true). With id (from get_debt_analysis or get_raw_data): change only the provided fields; a minPayment also clears minPaymentUnknown, and a rate marks the rate known unless rateUnknown is given. ' +
        'An interest-free period (interestFreeUntil) makes rate the rate after the period; a student loan also needs no payment until then, any other debt is paid as normal. ' +
        'A card paid in full every month is revolving: true. It still counts as a liability in net worth, but not in the payoff plan or the paydown targets.',
      inputSchema: {
        id: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        type: debtTypeEnum.optional(),
        balance: kr.optional().describe('Outstanding principal in kr.'),
        rate: z.number().min(0).optional().describe('Annual nominal interest rate %. With interestFreeUntil, the rate after the period.'),
        rateUnknown: z.boolean().optional().describe('true: the rate (or, with interestFreeUntil, the rate after the period) is not known, so rate is a placeholder.'),
        minPayment: kr.optional().describe('Normal monthly payment in kr.'),
        revolving: z.boolean().optional().describe('A card paid in full every month (not debt being paid down); rate/minPayment are stored as 0.'),
        creditLimit: kr.optional().describe('Granted credit frame in kr, for a card or credit line.'),
        interestFreeUntil: month12.nullable().optional().describe("'YYYY-MM': the first month interest is charged (interest from this month, not until it), the end of an interest-free period (any debt type; a student loan's repayment also starts then). null removes the period."),
      },
      annotations: { title: 'Create or update a debt', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    ({ id, ...rest }) => run((blob) => upsertDebt(blob, { id: id ?? crypto.randomUUID(), create: !id, ...rest })),
  );

  server.registerTool(
    'delete_debt',
    {
      title: 'Delete a debt',
      description: 'Remove a non-mortgage debt (id from get_debt_analysis or get_raw_data).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a debt', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteDebt(blob, args)),
  );

  server.registerTool(
    'update_loan',
    {
      title: 'Update mortgage application inputs',
      description:
        'Change the planned-loan calculator inputs used in first-buyer and buy-and-sell modes (the `loan` slice). Only provided fields change. For the mortgage the user already has, use update_current_mortgage.',
      inputSchema: {
        arslonn: kr.optional().describe('Annual gross income in kr.'),
        eksisterendeGjeld: kr.optional().describe('Existing debt in kr.'),
        egenkapital: kr.optional().describe('Equity (down payment) in kr.'),
        laanebelop: kr.optional().describe('Loan amount in kr.'),
        rente: z.number().min(0).optional().describe('Nominal interest rate %.'),
        nedbetalingstid: z.number().min(0).optional().describe('Repayment period in years.'),
        termingebyr: kr.optional().describe('Fee per instalment in kr.'),
        etableringsgebyr: kr.optional().describe('Set-up fee in kr.'),
        betingetLaan: kr.optional().describe('Conditional loan amount in kr.'),
        kjoepesum: kr.optional().describe('Purchase price in kr.'),
        gyldigTil: yearMonth.optional().describe("Financing certificate valid until 'YYYY-MM'."),
      },
      annotations: { title: 'Update mortgage application inputs', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (fields) => run((blob) => updateLoan(blob, fields)),
  );

  server.registerTool(
    'update_current_mortgage',
    {
      title: 'Update the current mortgage',
      description:
        'Change the mortgage the user already has (the `homeowner` slice): a homeowner\'s loan, and while transitioning the current home\'s loan owed until the sale (its rate and term drive the projections until the mode is switched). Only provided fields change. The remaining term is given as termYears + termMonths (both together) and counts down from the current month. balance is written to assets.houseDebt, the one stored mortgage balance, and dates it to this month; balanceAsOf sets that date (it wins when both are given). For the planned purchase loan use update_loan. ' +
        'rente, balance and balanceAsOf are refused while an automatic posting is due this month or any catch-up question waits (the app posts those first, at the old figures): call run_monthly_work (and answer_catch_up) first.',
      inputSchema: {
        rente: z.number().min(0).optional().describe('Nominal interest rate %.'),
        termingebyr: kr.optional().describe('Fee per instalment in kr.'),
        startDate: month12.optional().describe("Loan start month 'YYYY-MM'."),
        balance: kr.optional().describe('Remaining balance (restgjeld) in kr.'),
        balanceAsOf: month12.optional().describe("The month the balance is from 'YYYY-MM' (the page's \"balance as of\")."),
        termYears: z.number().int().min(0).max(50).optional().describe('Remaining term, whole years. Requires termMonths.'),
        termMonths: z.number().int().min(0).max(11).optional().describe('Remaining term, extra months 0-11. Requires termYears.'),
        originalLoanAmount: kr.optional().describe('The amount first borrowed, kr (the page\'s "original loan amount").'),
        accountLabel: z.string().max(200).optional().describe('The bank account name of the loan, e.g. "Boliglån ung". "" removes it.'),
      },
      annotations: { title: 'Update the current mortgage', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (fields) => run((blob) => {
      const month = osloMonthKey();
      assertPostingsSettled(blob, fields, MORTGAGE_POSTING_FIELDS, 'any', month);
      return updateCurrentMortgage(blob, fields, month);
    }),
  );

  server.registerTool(
    'set_housing_mode',
    {
      title: 'Set the housing mode',
      description:
        'Switch the Bolig page\'s mode: "first_buyer" (no home yet; plan a purchase), "homeowner" (owns a home with a mortgage), "transitioning" (selling the current home and buying the next). ' +
        'As in the app, an owner mode dates the mortgage balance to this month when it has no date; the balance itself (assets.houseDebt) and every other field stay. In first_buyer no mortgage paydown posts; a fixed expense linked to the mortgage keeps its link and catches up through answer_catch_up when an owner mode comes back. ' +
        'Refused while an automatic posting is due this month or a catch-up question waits: call run_monthly_work (and answer_catch_up) first. The current mode is in get_housing housingMode.',
      inputSchema: {
        mode: z.enum(HOUSING_MODES as unknown as [HousingMode, ...HousingMode[]]),
      },
      annotations: { title: 'Set the housing mode', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => {
      const month = osloMonthKey();
      if ((blob.housingMode ?? 'first_buyer') !== args.mode) assertPostingsSettled(blob, { housingMode: args.mode }, ['housingMode'], 'any', month);
      return setHousingMode(blob, args, month);
    }),
  );

  server.registerTool(
    'update_transition',
    {
      title: 'Update the sale and bridge-loan costs',
      description:
        'Change the inputs of the Bolig page\'s "transitioning" mode (the `transition` slice): the costs of selling the current home, the bridge loan between buying and selling, and the share of the next home you will own. Only provided fields change; each is 0 or more. ' +
        'The current home\'s value is update_asset houseValue (mirrored here), its loan is update_current_mortgage, and the next home\'s price and loan are update_loan. get_mortgage sale shows the results.',
      inputSchema: {
        agentFeePercent: z.number().min(0).optional().describe('Estate agent fee, % of the sale price.'),
        documentFee: kr.optional().describe('Fixed sale costs (takst, marketing and the like), kr.'),
        otherSaleCosts: kr.optional().describe('Other sale costs, kr.'),
        bridgeMonths: z.number().int().min(0).optional().describe('Months the bridge loan runs (both homes owned).'),
        bridgeLoanRate: z.number().min(0).optional().describe('Bridge loan interest rate %.'),
        nextHomeOwnershipPct: z.number().min(0).max(100).optional().describe('Your share of the next home, % (0-100). Default 100.'),
      },
      annotations: { title: 'Update the sale and bridge-loan costs', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (fields) => run((blob) => updateTransition(blob, fields)),
  );

  server.registerTool(
    'set_capacity_overrides',
    {
      title: 'Set the borrowing-capacity overrides',
      description:
        'Set your own figures for the Bolig page\'s borrowing capacity (Låneevne) in place of the ones derived from the data, or reset them. A number (0 or more) overrides; null follows the derived value again. Only provided fields change. ' +
        'get_housing borrowingCapacity.inputs shows the values in use and which are overridden.',
      inputSchema: {
        arslonn: kr.nullable().optional().describe('Gross yearly income, kr. null = from the salary data.'),
        gjeld: kr.nullable().optional().describe('Existing debt as the bank counts it, kr. null = the debts\' full credit frames.'),
        egenkapital: kr.nullable().optional().describe('Equity, kr. null = BSU + savings + buffer + net portfolio.'),
      },
      annotations: { title: 'Set the borrowing-capacity overrides', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (fields) => run((blob) => setCapacityOverrides(blob, fields)),
  );

  server.registerTool(
    'set_bsu_used',
    {
      title: 'Mark the BSU used',
      description:
        'used: true marks the BSU used (withdrawn for a home purchase), as the asset page does: the balance is set to 0, the account is closed, no BSU tax deduction or transfer posts, and no new transfer or goal can use it. used: false undoes the mark; the balance stays 0 (set it with update_asset bsu). ' +
        'Refused while an automatic posting is due this month or any catch-up question waits (the BSU mark changes net income, which sizes the waiting postings): call run_monthly_work (and answer_catch_up) first.',
      inputSchema: { used: z.boolean() },
      annotations: { title: 'Mark the BSU used', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => {
      if (Boolean(blob.assets.bsuUsed) !== args.used) assertPostingsSettled(blob, { bsuUsed: args.used }, ['bsuUsed'], 'any', osloMonthKey());
      return setBsuUsed(blob, args);
    }),
  );

  server.registerTool(
    'set_co_owners',
    {
      title: 'Set the co-owners of the current home',
      description:
        "Replace the whole list of other owners of the current home (assets.coOwners); pass [] to remove them all. Deliberately replace-all, unlike the upsert_* tools: the shares must add up together. assets.houseValue and houseDebt stay the whole property and loan; the user's share is 100% minus the co-owners active that month. debtSharePct is the co-owner's share of the joint loan as in the tax return (omit to follow ownershipPct). since/until bound when they owned it (until = their last month, e.g. after selling their share); a new row without since owns from the current home's move-in. Stored history is rewritten to match. Read the full current list from get_mortgage ownership.coOwners (not activeCoOwners) and pass every row back, with its id: a row left out is deleted from history too.",
      inputSchema: {
        coOwners: z.array(z.object({
          id: z.string().min(1).optional().describe('Keep the existing id when editing a row; omit for a new one.'),
          name: z.string().describe("Free text, e.g. 'Samboer'."),
          ownershipPct: z.number().min(0).max(100).describe('Their share of the property, %.'),
          debtSharePct: z.number().min(0).max(100).optional().describe('Their share of the loan, %. Omit = same as ownershipPct.'),
          since: yearMonth.optional().describe("First month as co-owner 'YYYY-MM'. Omit on a new row = the current home's move-in month."),
          until: yearMonth.optional().describe("Last month as co-owner 'YYYY-MM'."),
        })),
      },
      annotations: { title: 'Set the co-owners of the current home', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setCoOwners(blob, args)),
  );

  // ── Balance history (the history manager) ─────────────────────────────────

  const historyBalance = z.number().describe('kr');
  server.registerTool(
    'set_history_month',
    {
      title: 'Backfill or correct a past month',
      description:
        'Store the balances of one past month, as the history manager\'s month editor does ("add" on a missing month, "edit" on a recorded one). The balance pages, the net-worth chart, the BSU yearly room and the paydown-vs-plan chart read these months. ' +
        'The editor starts from the month\'s own record, else the nearest recorded month (older first), else today\'s balances; the given fields replace those values and every other value is kept. Give nothing but month to backfill a missing month with those starting values. ' +
        'The month is stored as entered by hand (source "manual", which delete_history_month can remove), with the mortgage balance dated to that month and the co-owners in force then. An auto-recorded month that is corrected becomes a month entered by hand. ' +
        'Only months before this month; this month is recorded from today\'s balances by run_monthly_work. Every month with its balances, account and debt ids is in get_assets_and_debts history.',
      inputSchema: {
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
        savingsAccounts: z.array(z.object({ id: z.string().min(1), balance: z.number() })).optional()
          .describe('Balances of that month\'s savings accounts by id (the ids that month has; see get_assets_and_debts history).'),
        debts: z.array(z.object({ id: z.string().min(1), balance: z.number() })).optional()
          .describe('Balances of that month\'s debts by id (the ids that month has).'),
        assumptions: z.object({
          savingsTargetPercent: z.number().optional(),
          growthReturnRate: z.number().optional(),
          houseGrowthRate: z.number().optional(),
        }).optional().describe('The forward assumptions in force that month (the editor\'s advanced section). Stored only when the month recorded them or one is changed.'),
      },
      annotations: { title: 'Backfill or correct a past month', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setHistoryMonth(blob, args)),
  );

  server.registerTool(
    'delete_history_month',
    {
      title: 'Delete a month entered by hand',
      description:
        'Remove one past month from the balance history, as the history manager\'s delete button does. Only a month entered by hand (source "manual") can go; a month the app recorded is corrected with set_history_month instead. The net-worth figure the app recorded for the month stays, as in the app.',
      inputSchema: { month: month12 },
      annotations: { title: 'Delete a month entered by hand', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    (args) => run((blob) => deleteHistoryMonth(blob, args)),
  );

  server.registerTool(
    'clear_history',
    {
      title: 'Clear the balance history',
      description:
        'The history manager\'s "clear history": remove every recorded month (balance snapshots and net-worth figures, auto and by hand) except this month. Use it only when the user asks to start the history over. One revision: undo_change brings it all back.',
      inputSchema: {},
      annotations: { title: 'Clear the balance history', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    () => run((blob) => clearHistory(blob)),
  );

  // ── Income ────────────────────────────────────────────────────────────────

  server.registerTool(
    'set_monthly_income',
    {
      title: 'Set a month\'s income',
      description:
        'Override the net income for one month, or remove the override with clear=true (the month then falls back to the default income). Give exactly one of amount or clear. 0 is a valid amount (a month with no pay).',
      inputSchema: {
        month: yearMonth.describe("'YYYY-MM'."),
        amount: kr.optional().describe('Net income for the month in kr.'),
        clear: z.boolean().optional().describe('true removes the override.'),
      },
      annotations: { title: 'Set a month\'s income', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setMonthlyIncome(blob, args)),
  );

  server.registerTool(
    'add_salary',
    {
      title: 'Add a salary entry',
      description: 'Record a salary level for a job from a month on (jobId from get_salary_and_tax jobs; must exist). Change or remove one with update_salary / delete_salary.',
      inputSchema: {
        jobId: z.string().min(1),
        effectiveDate: month12.describe("'YYYY-MM' the salary applies from."),
        grossAnnual: kr.describe('Gross annual salary in kr.'),
        changeType: salaryChangeEnum,
        notes: z.string().optional(),
      },
      annotations: { title: 'Add a salary entry', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addSalary(blob, { id: crypto.randomUUID(), ...args })),
  );

  server.registerTool(
    'add_bonus',
    {
      title: 'Add a bonus',
      description: 'Record a bonus payment. jobId (from get_salary_and_tax jobs) is optional, but must exist when given.',
      inputSchema: {
        date: isoDate.describe("'YYYY-MM-DD'."),
        amount: kr.describe('Gross amount in kr.'),
        type: bonusTypeEnum,
        jobId: z.string().min(1).optional(),
        includeInBudget: z.boolean().optional().describe("Count this toward that month's budget income."),
        notes: z.string().optional(),
      },
      annotations: { title: 'Add a bonus', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    // An app-made id holds the time the row was made, which the OTP record reads (pensionAccrual otpRecordOf).
    (args) => run((blob) => addBonus(blob, { id: makeId('bon'), ...args })),
  );

  // ── Salary page: jobs, salary rows, tax card, payday, payslips ────────────

  const jobIdHelp = 'Job id from get_salary_and_tax jobs.';
  const rowJobIdHelp = `${jobIdHelp} null makes the row unassigned (it then shows under "Unassigned" on the Salary page).`;
  const notesHelp = 'Free text; "" removes the notes.';

  server.registerTool(
    'add_job',
    {
      title: 'Add a job',
      description:
        'Add a job (employment) as the Salary page\'s job dialog does. Give initialSalary to also record its first salary entry (type "initial", from startDate); otherwise add salaries later with add_salary. ' +
        'A new current job (no endDate) ends every earlier current job the month before it starts (endDate = the last month worked), as the dialog\'s "end the previous job" box does by default; set endPreviousJobs false for concurrent jobs.',
      inputSchema: {
        employer: z.string().trim().min(1).max(200),
        role: z.string().max(200).optional().describe('Job title. Default "".'),
        startDate: month12.describe("First month worked 'YYYY-MM'."),
        endDate: month12.optional().describe("Last month worked 'YYYY-MM'. Omit for a current job."),
        contractedHoursPerWeek: z.number().min(0).max(168).optional().describe('Contracted hours per week. Default 37.5.'),
        onCallAnnual: kr.optional().describe('Extra gross kr per year from on-call (vakt). Omit for none.'),
        initialSalary: z.number().positive().optional().describe('Gross annual salary in kr at the start; records a salary entry of type "initial".'),
        endPreviousJobs: z.boolean().optional().describe('Default true. Only used when the new job has no endDate.'),
      },
      annotations: { title: 'Add a job', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    ({ initialSalary, ...args }) => run((blob) => addJob(blob, {
      id: crypto.randomUUID(),
      ...args,
      ...(initialSalary !== undefined ? { initialSalary: { id: crypto.randomUUID(), grossAnnual: initialSalary } } : {}),
    })),
  );

  server.registerTool(
    'update_job',
    {
      title: 'Update or end a job',
      description:
        `Change a job (${jobIdHelp}). Only given fields change. To end a job (you left it), set endDate to the last month worked; endDate null makes it a current job again. Ending a job does not touch its salary, bonus, overtime or hours rows.`,
      inputSchema: {
        id: z.string().min(1).describe(jobIdHelp),
        employer: z.string().trim().min(1).max(200).optional(),
        role: z.string().max(200).optional(),
        startDate: month12.optional().describe("First month worked 'YYYY-MM'."),
        endDate: month12.nullable().optional().describe("Last month worked 'YYYY-MM'; null = a current job."),
        contractedHoursPerWeek: z.number().min(0).max(168).optional(),
        onCallAnnual: kr.nullable().optional().describe('Extra gross kr per year from on-call; null = none.'),
      },
      annotations: { title: 'Update or end a job', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateJob(blob, args)),
  );

  server.registerTool(
    'delete_job',
    {
      title: 'Delete a job',
      description:
        `Delete a job (${jobIdHelp}) as the Salary page does: its salary entries, bonuses, overtime and hours rows are deleted too, and an OTP pension scheme linked to the job falls back to the pay of every job from the next unposted month. ` +
        'Unassigned rows and other jobs\' rows stay. OTP already posted for the deleted bonuses and overtime stays in the balance, and the OTP share of the remaining pay still posts in full. To record that you left a job, use update_job with endDate instead.',
      inputSchema: { id: z.string().min(1).describe(jobIdHelp) },
      annotations: { title: 'Delete a job', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    ({ id }) => run((blob) => deleteJob(blob, { id })),
  );

  server.registerTool(
    'update_salary',
    {
      title: 'Update a salary entry',
      description: 'Change a salary entry (id from get_salary_and_tax salaryHistory). Only given fields change.',
      inputSchema: {
        id: z.string().min(1),
        jobId: z.string().min(1).optional().describe(jobIdHelp),
        effectiveDate: month12.optional().describe("'YYYY-MM' the salary applies from."),
        grossAnnual: kr.optional().describe('Gross annual salary in kr.'),
        changeType: salaryChangeEnum.optional(),
        notes: z.string().max(1000).optional().describe(notesHelp),
      },
      annotations: { title: 'Update a salary entry', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateSalary(blob, args)),
  );

  server.registerTool(
    'delete_salary',
    {
      title: 'Delete a salary entry',
      description: 'Delete one salary entry (id from get_salary_and_tax salaryHistory).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a salary entry', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    ({ id }) => run((blob) => deleteSalary(blob, { id })),
  );

  server.registerTool(
    'update_bonus',
    {
      title: 'Update a bonus',
      description:
        'Change a bonus (id from get_salary_and_tax bonusesThisYear, or get_raw_data bonuses for older years). Only given fields change. Set jobId to assign an unassigned bonus to a job. ' +
        'OTP already posted for it is not taken back when it is edited down, and holds back no other pay. Edited up, only the extra pay posts, within the 12G room left for the year; a new date or job does not make it post again.',
      inputSchema: {
        id: z.string().min(1),
        date: isoDate.optional().describe("Payout date 'YYYY-MM-DD'."),
        amount: kr.optional().describe('Gross amount in kr.'),
        type: bonusTypeEnum.optional(),
        jobId: z.string().min(1).nullable().optional().describe(rowJobIdHelp),
        includeInBudget: z.boolean().optional().describe("Count this toward that month's budget income."),
        notes: z.string().max(1000).optional().describe(notesHelp),
      },
      annotations: { title: 'Update a bonus', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateBonus(blob, args)),
  );

  server.registerTool(
    'delete_bonus',
    {
      title: 'Delete a bonus',
      description:
        'Delete one bonus (id from get_salary_and_tax bonusesThisYear, or get_raw_data bonuses). ' +
        'OTP already posted for it stays in the balance and holds back no other pay. A row typed in again with the same date, job and type takes over what was posted for it (a smaller row only its part), so it does not post twice.',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a bonus', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    ({ id }) => run((blob) => deleteBonus(blob, { id })),
  );

  const overtimeFields = {
    hours: z.number().min(0).max(10_000).describe('Overtime hours worked.'),
    amount: kr.describe('Gross amount paid in kr.'),
    includeInBudget: z.boolean().optional().describe("Count this toward that month's budget income."),
    notes: z.string().max(1000).optional().describe(notesHelp),
  };

  server.registerTool(
    'add_overtime',
    {
      title: 'Add overtime',
      description: 'Record an overtime payout, as the Salary page\'s record dialog does.',
      inputSchema: {
        date: isoDate.describe("Payout date 'YYYY-MM-DD'."),
        ...overtimeFields,
        jobId: z.string().min(1).optional().describe(`${jobIdHelp} Omit for unassigned.`),
      },
      annotations: { title: 'Add overtime', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addOvertime(blob, { id: makeId('ot'), ...args })),
  );

  server.registerTool(
    'update_overtime',
    {
      title: 'Update overtime',
      description:
        'Change an overtime row (id from get_salary_and_tax overtimeThisYear, or get_raw_data overtime for older years). Only given fields change. Set jobId to assign an unassigned row to a job. ' +
        'OTP already posted for it is not taken back when it is edited down, and holds back no other pay. Edited up, only the extra pay posts, within the 12G room left for the year; a new date or job does not make it post again.',
      inputSchema: {
        id: z.string().min(1),
        date: isoDate.optional().describe("Payout date 'YYYY-MM-DD'."),
        hours: overtimeFields.hours.optional(),
        amount: overtimeFields.amount.optional(),
        jobId: z.string().min(1).nullable().optional().describe(rowJobIdHelp),
        includeInBudget: overtimeFields.includeInBudget,
        notes: overtimeFields.notes,
      },
      annotations: { title: 'Update overtime', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateOvertime(blob, args)),
  );

  server.registerTool(
    'delete_overtime',
    {
      title: 'Delete overtime',
      description:
        'Delete one overtime row (id from get_salary_and_tax overtimeThisYear, or get_raw_data overtime). ' +
        'OTP already posted for it stays in the balance and holds back no other pay. A row typed in again with the same date and job takes over what was posted for it (a smaller row only its part), so it does not post twice.',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete overtime', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    ({ id }) => run((blob) => deleteOvertime(blob, { id })),
  );

  server.registerTool(
    'add_hours_snapshot',
    {
      title: 'Record actual hours',
      description:
        'Record the hours per week you actually worked from a month on (the Salary page\'s "hours change"), used for the real hourly pay. Give the jobId of the job active that month.',
      inputSchema: {
        periodMonth: month12.describe("'YYYY-MM' the hours apply from."),
        actualHoursPerWeek: z.number().min(0).max(168).describe('Hours actually worked per week.'),
        jobId: z.string().min(1).optional().describe(`${jobIdHelp} Omit for unassigned.`),
        notes: z.string().max(1000).optional().describe(notesHelp),
      },
      annotations: { title: 'Record actual hours', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addHoursSnapshot(blob, { id: crypto.randomUUID(), ...args })),
  );

  server.registerTool(
    'update_hours_snapshot',
    {
      title: 'Update actual hours',
      description:
        'Change an hours row (id from get_salary_and_tax hoursSnapshots). Only given fields change. To assign an unassigned row, give the jobId of the job active in its month, as the Salary page\'s "assign" does.',
      inputSchema: {
        id: z.string().min(1),
        periodMonth: month12.optional().describe("'YYYY-MM' the hours apply from."),
        actualHoursPerWeek: z.number().min(0).max(168).optional(),
        jobId: z.string().min(1).nullable().optional().describe(rowJobIdHelp),
        notes: z.string().max(1000).optional().describe(notesHelp),
      },
      annotations: { title: 'Update actual hours', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateHoursSnapshot(blob, args)),
  );

  server.registerTool(
    'delete_hours_snapshot',
    {
      title: 'Delete actual hours',
      description: 'Delete one hours row (id from get_salary_and_tax hoursSnapshots).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete actual hours', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    ({ id }) => run((blob) => deleteHoursSnapshot(blob, { id })),
  );

  server.registerTool(
    'set_tax_card',
    {
      title: 'Set the tax card',
      description:
        'Set the skattekort (Norwegian tax deduction card) the Salary page uses for this year\'s withholding and budget income. ' +
        'kind "table": a tabelltrekk card, give table (the four-digit number on the card: 8000-8400 or 9010-9400 in steps of 10, or a special table such as 7300, 7350, 7500, 7700, 6300 or 0100) and optionally period. kind "percent": a prosenttrekk card, give pct. kind "none" removes the card. ' +
        'The current card is in get_salary_and_tax taxCard.',
      inputSchema: {
        kind: z.enum(['table', 'percent', 'none']),
        table: z.string().regex(/^\s*\d{4}\s*$/).optional().describe('Tax table number, four digits. kind "table" only.'),
        period: payPeriodEnum.optional().describe('Pay period of the table: "month" (monthly pay), "14d" or "week". kind "table" only; default the stored period, else "month".'),
        pct: pct.optional().describe('Withholding percent 0-100. kind "percent" only.'),
        year: z.number().int().min(2000).max(2100).optional().describe('The income year the card is for. Default this year; the app only applies a card in its own year. Not with kind "none".'),
      },
      annotations: { title: 'Set the tax card', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setTaxCard(blob, args)),
  );

  server.registerTool(
    'set_payday',
    {
      title: 'Set the payday',
      description: 'Set the day of the month salary is paid (1-31), or 0 to unset it. It decides when the app asks for the month\'s income. The current value is in get_salary_and_tax payday.',
      inputSchema: { day: z.number().int().min(0).max(31) },
      annotations: { title: 'Set the payday', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setPayday(blob, args)),
  );

  server.registerTool(
    'set_payslip',
    {
      title: 'Set a month\'s payslip',
      description:
        'Store the figures of one month\'s payslip, as the payslip import does, and set that month\'s income override to the net pay (the real take-home). ' +
        'Replaces a payslip already stored for the month. Figures are for the pay period, in kr. Existing payslips: list_payslips.',
      inputSchema: {
        month: month12.describe("The pay month 'YYYY-MM'."),
        net: kr.describe('Net pay (Netto til utbetaling). Also becomes the month\'s income override.'),
        gross: kr.optional().describe('Gross pay for the period (Bruttolønn). Default 0.'),
        tax: kr.optional().describe('Tax withheld for the period (Forskuddstrekk), as a positive number. Default 0.'),
        base: kr.optional().describe('Base monthly salary (Månedslønn). Default 0.'),
        holidayPay: kr.optional().describe('Holiday pay (feriepenger) accrued so far this year, as the payslip shows it. Omit if not on the payslip.'),
        reimbursements: z.array(z.object({
          ref: z.string().min(1).max(100).describe('The line\'s reference, e.g. the claim number «318-2026».'),
          amount: z.number().positive().describe('Kr paid back on the line.'),
        })).max(100).nullable().optional().describe(
          'Expense refund lines on the payslip (Tripletex «Ansattutlegg nummer …»), all part of net. Stored on the payslip; the budget then takes exactly their total out of the month\'s income. ' +
          'Each line is matched to open outlays paid on or before the month\'s payday (nominal day, no weekend shift; month end without a payday): one of the same amount, else the smallest set that adds up. Those are marked refunded. ' +
          'Omit to keep the lines already stored for the month (nothing is matched again). [] says the slip has none; null removes the lines so the month falls back to the outlays marked by hand. When lines are replaced or removed, the month\'s earlier payslip matches are opened first. ' +
          'The result has refunds { matched, unmatched } (null when no lines were given) and reopened (ids of earlier matches open again).',
        ),
      },
      annotations: { title: 'Set a month\'s payslip', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => runReport((blob) => setPayslip(blob, args)),
  );

  server.registerTool(
    'delete_payslip',
    {
      title: 'Delete a month\'s payslip',
      description: 'Remove one month\'s stored payslip, as the Budget page does. The month\'s income override stays; remove it with set_monthly_income clear=true.',
      inputSchema: { month: month12.describe("'YYYY-MM'.") },
      annotations: { title: 'Delete a month\'s payslip', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deletePayslip(blob, args)),
  );

  // ── Pension page ──────────────────────────────────────────────────────────

  const pensionRange = (key: PensionNumberKey) => z.number().min(PENSION_NUMBER_RANGES[key][0]).max(PENSION_NUMBER_RANGES[key][1]);
  server.registerTool(
    'update_pension',
    {
      title: 'Update the pension settings',
      description:
        'Change what the Pension page can edit. Only given fields change; ranges are the page\'s own. The current values are in get_pension settings. ' +
        'Rates are percent (5 = 5 %). Changing the OTP rates or which pay the OTP counts (otpIncludesBonuses, otpIncludesOvertime, otpJobId) applies from the next unposted month, as on the page: bonus and overtime OTP already posted is neither posted again nor held back. ' +
        'Switching an auto-post on starts from this month: the first contribution posts next month and the months it was off are not caught up; it is refused when there is nothing to post (see get_pension autoPost). Switching it off keeps the balances. ' +
        'Order in one call: plain fields (rates included), then the OTP base, then the auto-posts. So a rebase in the same call uses the new rates, and a new IPS contribution and ipsAutoPost can go together. ' +
        'otpAutoPost, ipsAutoPost, otpIncludesBonuses, otpIncludesOvertime, otpJobId, otpEmployerPct, otpEmployeePct and restoreAssumptionDefaults are refused while an automatic posting is due this month or a pension catch-up question waits: call run_monthly_work (and answer_catch_up) first. Balances, ages, folketrygd and the other fields are always allowed.',
      inputSchema: {
        otpBalance: z.number().optional().describe('OTP (employer pension) balance today, kr.'),
        pkbBalance: kr.optional().describe('Pensjonskapitalbevis (paid-up OTP from earlier jobs), kr.'),
        otpEmployerPct: pensionRange('otpEmployerPct').optional().describe('Employer OTP rate, % of pay (0-10). Default 5.'),
        otpEmployeePct: pensionRange('otpEmployeePct').optional().describe('Your own OTP top-up, % of pay (0-5). Default 0.'),
        otpGrowthRate: pensionRange('otpGrowthRate').optional().describe('Expected yearly OTP return, % (0-12). Default 5.'),
        otpIncludesBonuses: z.boolean().optional().describe('The scheme counts bonuses in the OTP base.'),
        otpIncludesOvertime: z.boolean().optional().describe('The scheme counts overtime in the OTP base.'),
        otpJobId: z.string().min(1).nullable().optional()
          .describe(`The job whose employer runs the scheme: only its bonuses and overtime count. ${jobIdHelp} null = every job.`),
        otpAutoPost: z.boolean().optional().describe('Post the OTP contribution into otpBalance each month.'),
        ipsBalance: z.number().optional().describe('IPS balance today, kr.'),
        ipsAnnualContribution: pensionRange('ipsAnnualContribution').optional()
          .describe(`Yearly IPS contribution, kr (0-${PENSION_NUMBER_RANGES.ipsAnnualContribution[1]}, the yearly tax-deductible cap).`),
        ipsGrowthRate: pensionRange('ipsGrowthRate').optional().describe('Expected yearly IPS return, % (0-12). Default 7.'),
        ipsAutoPost: z.boolean().optional().describe('Post the IPS contribution into ipsBalance each month.'),
        folketrygdBeholdning: kr.optional()
          .describe('Pensjonsbeholdning in folketrygden from NAV today, kr. 0 = estimate it from age and income (get_pension folketrygd.beholdningEstimate is the estimate the page offers).'),
        folketrygdSingle: z.boolean().optional().describe('true = single (enslig), false = married or cohabiting. Sets the garantipensjon rate.'),
        pensionPayoutYears: pensionRange('pensionPayoutYears').int().optional().describe('Years OTP and IPS are paid out over (5-30). Default 10.'),
        afpEligible: z.boolean().optional().describe('Qualifies for private AFP (self-certified).'),
        birthYear: pensionRange('birthYear').int().optional()
          .describe('Birth year, 0 = unset. Refused when the profile has a birth date: then change it with set_profile.'),
        retirementAge: pensionRange('retirementAge').int().optional().describe('Retirement age (62-75). Default 67.'),
        restoreAssumptionDefaults: z.boolean().optional()
          .describe('true = the OTP card\'s "restore defaults" button: otpEmployerPct, otpEmployeePct, otpGrowthRate, ipsGrowthRate and retirementAge go back to their defaults. Not together with those fields.'),
      },
      annotations: { title: 'Update the pension settings', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => {
      const month = osloMonthKey();
      assertPensionPostingsSettled(blob, args, month);
      return updatePension(blob, args, month);
    }),
  );

  // ── Company model (employer-cost page, Avansert) ──────────────────────────

  server.registerTool(
    'upsert_company_group',
    {
      title: 'Create or update a company role group',
      description:
        'Without id: add a role group to the company model (name, kind, count, avgGross required; billablePct and hourlyRate too for a delivery group). With id (from get_company_model model.groups): change only the provided fields. Your own group stays a delivery group: if it becomes support, your group moves to the first delivery group.',
      inputSchema: { id: z.string().min(1).optional(), ...companyGroupFields },
      annotations: { title: 'Create or update a company role group', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    ({ id, ...rest }) => run((blob) => upsertCompanyGroup(blob, { id: id ?? crypto.randomUUID(), create: !id, ...rest })),
  );

  server.registerTool(
    'delete_company_group',
    {
      title: 'Delete a company role group',
      description: 'Remove a role group (id from get_company_model model.groups). If it was your group, your group moves to the first delivery group.',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a company role group', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteCompanyGroup(blob, args)),
  );

  server.registerTool(
    'upsert_company_cost_line',
    {
      title: 'Create or update a company cost line',
      description:
        'Without id: add a cost line to the company model (label and amount required, per defaults to "company"). With id (from get_company_model model.costs): change only the provided fields. Cost lines plus the support groups make the overhead pool.',
      inputSchema: { id: z.string().min(1).optional(), ...companyCostLineFields },
      annotations: { title: 'Create or update a company cost line', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    ({ id, ...rest }) => run((blob) => upsertCompanyCostLine(blob, { id: id ?? crypto.randomUUID(), create: !id, ...rest })),
  );

  server.registerTool(
    'delete_company_cost_line',
    {
      title: 'Delete a company cost line',
      description: 'Remove a cost line (id from get_company_model model.costs).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a company cost line', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteCompanyCostLine(blob, args)),
  );

  server.registerTool(
    'update_company_settings',
    {
      title: 'Update company model settings',
      description:
        'Change the company model settings. Only provided fields change. leave sets parental leave: count = FTE on leave over the year (they bill nothing and count as heads), fullPay = the company pays full salary and NAV refunds up to 6G plus the holiday pay on it for the first 12 weeks of the leave period; each leave FTE counts as one parent who takes those first 12 weeks (false: NAV pays the person and their holiday pay, salary cost 0); null removes it. A leave change counts as a hand edit (quick.edited). targetMarginPct sets the target margin for the fair salary; null goes back to the consulting margin before bonus (without resale and depreciation). mode "advanced" makes the employer-cost page use the company model (Avansert), "simple" the flat overhead (Enkel). Levers are stored as the page sliders and are clamped to their range. self sets your own billable share and rate (null clears it). market.styrk is your STYRK-08 occupation for the SSB market pay on the page (null goes back to 2512). A change to selfGroupId, or applyLevers, counts as a hand edit of the groups (quick.edited). applyLevers=true is "Lagre som utgangspunkt": it writes the levers (after any given here) into the groups and sets them to 0, so the results stay the same. resale, depreciation, financeNet and payoutPct are the company-level money settings (a resale or depreciation change drops a fit to the accounts, like hours); owners and salaryTarget feed the owners view and "Your pay next to what you bring in". Try changes first with simulate_company.',
      inputSchema: {
        mode: z.enum(['simple', 'advanced']).optional(),
        selfGroupId: z.string().min(1).optional().describe('Your group: the id of a delivery group (from get_company_model model.groups).'),
        hours: z.object({
          sickPct: pct.optional().describe('Sick leave, % of the hours left after holidays.'),
          internalPct: pct.optional().describe('Internal (non-billable) time, % of the hours left after holidays.'),
          holidayDays: z.number().min(0).max(366).optional().describe('Holiday (ferie) weekdays per year.'),
        }).optional(),
        bonus: z.object({
          poolPct: z.number().min(0).max(BONUS_POOL_MAX_PCT).optional().describe(`Bonus pool, % of the result before bonus (0-${BONUS_POOL_MAX_PCT}).`),
          includesHolidayPay: z.boolean().optional().describe('The bonus also earns holiday pay.'),
        }).optional(),
        levers: companyLeversSchema.optional(),
        targetMarginPct: z.number().min(TARGET_MARGIN_RANGE.min).max(TARGET_MARGIN_RANGE.max).nullable().optional()
          .describe(`Target margin on you for the fair salary ("Rimelig lønn"), % (${TARGET_MARGIN_RANGE.min}-${TARGET_MARGIN_RANGE.max}). null = the consulting margin before bonus, without resale and depreciation (the default).`),
        self: z.object({
          billablePct: pct.optional().describe('Your own billable share, % of available hours.'),
          hourlyRate: z.number().min(0).max(100_000).optional().describe('Your own list rate, kr/hour.'),
        }).nullable().optional()
          .describe('Your own billable share and rate where they differ from your group. Only given fields change; null clears both, so you use your group\'s values.'),
        market: z.object({
          styrk: z.enum(STYRK_CODES).describe('STYRK-08 code: 25 IKT-rådgivere (all), 2511 system analysts/architects, 2512 software developers, 2513 web and multimedia developers, 2514 application programmers, 2519 other software developers, 2521 database designers/administrators, 2522 system administrators, 2529 security analysts etc.'),
        }).nullable().optional()
          .describe('Your occupation for the SSB market pay marker ("Marked"). null = the default, 2512.'),
        leave: z.object({
          count: z.number().min(0).max(100_000).optional().describe('FTE on parental leave over the year. 1 person for 49 weeks is about 1 FTE.'),
          fullPay: z.boolean().optional().describe('true (default): the company pays full salary and gets NAV\'s refund up to 6G, plus the holiday pay on it for the first 12 weeks (each leave FTE counts as one parent who takes them). false: NAV pays the person and their holiday pay.'),
        }).nullable().optional().describe('Parental leave (foreldrepermisjon). Only given fields change; null removes it.'),
        applyLevers: z.boolean().optional().describe('true: write the levers into the groups and set them to 0.'),
        ...companyMoneyFields,
        owners: z.array(z.object({
          name: z.string().max(120),
          pct: z.number().min(0).max(100).describe('Share of this company, %.'),
          kind: z.enum(['person', 'company']),
          holdings: z.array(z.object({ name: z.string().max(120), pct: z.number().min(0).max(100) })).max(MAX_OWNERS).optional()
            .describe('Other companies a company owner holds (sister companies), with its share in each.'),
        })).max(MAX_OWNERS).nullable().optional()
          .describe('Who owns the company, for the dividend split and the ownership tree. Replaces the list; null removes it. Shares above 100 % in total are scaled down to 100 % in the split. Owner names can identify the employer.'),
        salaryTarget: z.object({
          gross: z.number().min(0).max(COMPANY_KR_MAX).optional().describe('A yearly salary to compare with today\'s.'),
          monthsOnAssignment: z.number().min(0).max(12).nullable().optional().describe('Months on assignment so far this year, for "billed so far"; null clears it.'),
          market: z.array(z.object({ label: z.string().max(120), value: z.number().min(0).max(COMPANY_KR_MAX) })).max(MAX_MARKET_FIGURES).optional()
            .describe('Market figures beside SSB\'s, e.g. a union\'s statistics (replaces the list).'),
        }).nullable().optional()
          .describe('"Your pay next to what you bring in": only given fields change; null removes it.'),
      },
      annotations: { title: 'Update company model settings', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    (fields) => run((blob) => updateCompanySettings(blob, fields)),
  );

  const guessKey = z.enum(QUICK_GUESS_KEYS as unknown as [QuickGuessKey, ...QuickGuessKey[]]);
  server.registerTool(
    'setup_company_quick',
    {
      title: 'Quick setup of the company model',
      description:
        'The employer-cost page\'s quick setup ("Hurtigoppsett"): build the company model\'s role groups (consultants, bench, leadership/HR/marketing), '
        + 'cost lines and your own billable share and rate from a few plain answers, as the page\'s "Bruk svarene" button does. '
        + 'Every answer is optional: a missing one keeps the stored answer (on a first setup: an industry default, your rate from the billing settings, and the parental leave already in the model). '
        + 'uncertain and dontKnow mark answers that are a guess; get_company_model and simulate_company then give ranges and the "what matters most" list. '
        + 'A dontKnow answer uses the industry value even when you pass a number for it. Hours, the target margin and the mode are kept; the levers go to 0. '
        + 'When quick.edited is true (get_company_model), groups or cost lines were changed by hand and this replaces them: ask the user first, then pass confirmReplace: true. '
        + 'One undoable write that touches only companyModel.',
      inputSchema: {
        answers: z.object({
          totalFte: z.number().min(0).max(100_000).optional().describe('FTE (årsverk) in the company, everyone included.'),
          nonBilling: z.number().min(0).max(100_000).optional().describe('FTE that never bill: leadership, HR, marketing.'),
          onBench: z.number().min(0).max(100_000).optional().describe('Consultants without a client (the bench), average over the year.'),
          onLeave: z.number().min(0).max(100_000).optional().describe('FTE on parental leave over the year. They come out of the consultants and bill nothing.'),
          leaveFullPay: z.boolean().optional().describe('The company pays full salary on leave and gets NAV\'s refund up to 6G, plus the holiday pay on it for the first 12 weeks (each leave FTE counts as one parent who takes them) (default true).'),
          salaryLow: kr.max(100_000_000).optional().describe('Consultants\' gross salary, low end, kr per year. The model uses the midpoint of low and high.'),
          salaryHigh: kr.max(100_000_000).optional().describe('Consultants\' gross salary, high end, kr per year (not below salaryLow).'),
          rateAverage: kr.max(100_000).optional().describe('Average list rate in the company, kr per hour.'),
          rateYou: kr.max(100_000).optional().describe('Your own list rate, kr per hour.'),
          ownBillablePct: pct.optional().describe('Your billable share of available hours, %.'),
          typicalBillablePct: pct.optional().describe('A typical consultant\'s billable share of available hours, %.'),
          realizationPct: pct.optional().describe('Share of the list price clients really pay, %.'),
          bonusPct: z.number().min(0).max(BONUS_POOL_MAX_PCT).optional().describe(`Bonus pool, % of the result before bonus (0-${BONUS_POOL_MAX_PCT}).`),
          officeMode: z.enum(['desks', 'rent']).optional().describe('"desks": office cost = desks x an industry price per desk; "rent": the yearly rent.'),
          desks: z.number().min(0).max(100_000).optional().describe('Number of desks (officeMode "desks"). Missing: one per FTE.'),
          annualRent: kr.max(1_000_000_000).optional().describe('Office rent, kr per year (officeMode "rent").'),
          tripsPerYear: z.number().min(0).max(52).optional().describe('Company trips per year.'),
          resaleSharePct: z.number().min(0).max(QUICK_RESALE_MAX_PCT).optional()
            .describe(`Share of revenue that is resold subcontractors (videresalg), % (0-${QUICK_RESALE_MAX_PCT}). Only lowers the accounts' revenue in calibrate_company_from_accounts and the accounts check, and is ignored once the model holds the resale itself (update_company_settings resale with a cost); the model is unchanged.`),
        }).optional(),
        uncertain: z.array(guessKey).max(QUICK_GUESS_KEYS.length).optional()
          .describe('Answers that are a guess ("usikker"). salary ±10 %, rateAverage ±5 %, ownBillablePct and typicalBillablePct ±5 pp, realizationPct ±3 pp, office ±20 %. Omitted: the stored list.'),
        dontKnow: z.array(guessKey).max(QUICK_GUESS_KEYS.length).optional()
          .describe('Answers the user does not know ("vet ikke"): the industry value, with twice the "uncertain" swing. Omitted: the stored list, without keys answered in this call.'),
        confirmReplace: z.boolean().optional().describe('true: replace groups and cost lines that were changed by hand (quick.edited). Only after the user said yes.'),
      },
      annotations: { title: 'Quick setup of the company model', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setupCompanyQuick(blob, args)),
  );

  server.registerTool(
    'calibrate_company_from_accounts',
    {
      title: 'Fit the company model to the public accounts',
      description:
        'The accounts card\'s "Gjør modellen lik regnskapet" on the employer-cost page: mark salary and typicalBillablePct as uncertain '
        + '(a dontKnow stays dontKnow), then move these two guesses so the model gives the revenue and '
        + 'operating result in the company\'s public annual accounts (Brønnøysund). Only two answers move: '
        + 'typicalBillablePct (fitted to revenue less the resold-subcontractor share quick.answers.resaleSharePct) and the consultants\' mean salary '
        + '(salaryLow and salaryHigh move together, fitted to the operating result). A fitted dontKnow answer becomes uncertain. '
        + 'The result is an estimate from the accounts ("anslått fra regnskapet"), not a proof: two unknowns fitted to two numbers always match. '
        + 'Without orgnr it uses the accounts stored on the model (get_company_model model.accounts). With orgnr it fetches the newest accounts '
        + 'through the app (cached 24 h) and stores them with the fit. The org number names the user\'s employer: pass it only when the user gave it. '
        + 'It stores model.accounts.fittedAt and fitMoves; a later change of the answers or groups drops them, and get_company_model then says basis: guesses. '
        + 'Refuses, saving nothing, when there is no quick setup, the model was edited by hand, the accounts are not in NOK, '
        + 'or there is no solution. Check model.accounts in get_company_model for the year, type (KONSERN = group accounts) and employees (persons, not FTE). '
        + 'One undoable write that touches only companyModel.',
      inputSchema: {
        orgnr: z.string().regex(/^\d{9}$/).optional().describe('9-digit organisation number to fetch the accounts for. Omitted: the stored accounts.'),
      },
      annotations: { title: 'Fit the company model to the public accounts', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    async ({ orgnr }) => {
      let accounts: CompanyAccounts | undefined;
      if (orgnr !== undefined) {
        if (!isValidOrgnr(orgnr)) return errorResult('orgnr is not a valid organisation number (9 digits with the mod-11 check digit)');
        try {
          const lookup = await getBrreg(orgnr);
          if (lookup.kind === 'notFound') return errorResult('Brønnøysund does not know this organisation number');
          if (lookup.kind === 'invalid') return errorResult('orgnr is not a valid organisation number');
          if (lookup.kind === 'noAccounts') {
            return errorResult('no filed annual accounts for this organisation number: sole proprietorships (ENK) file none, and a new company has not filed yet');
          }
          if (lookup.kind === 'unavailable') return errorResult('Brønnøysund could not be reached and nothing is cached; try again later');
          accounts = lookup.accounts;
        } catch (e) {
          return errorResult(String((e as Error).message));
        }
      }
      return run((blob) => calibrateCompanyFromAccounts(blob, { ctx: companyContext(blob), accounts }));
    },
  );

  server.registerTool(
    'restore_revision',
    {
      title: 'Restore a past revision',
      description:
        'Roll the WHOLE dataset back to a past revision (rev from list_history), discarding everything saved after it. Prefer undo_change to revert one change. The restore is itself saved as a new revision, so it can be undone.',
      inputSchema: { rev: z.number().int().describe('Revision number to restore, from list_history.') },
      annotations: { title: 'Restore a past revision', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    async ({ rev }) => {
      try {
        const out = await restoreRevision(rev);
        return jsonResult({ ok: true, ...out });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'undo_change',
    {
      title: 'Undo one change',
      description:
        'Revert only what one revision changed (rev from a write result or list_history), keeping everything saved after it, including the user\'s own edits and bank syncs. Refuses with the conflicting fields if any of them changed again since; then undo the later revisions first, or use restore_revision. The undo is itself a revision and can be undone.',
      inputSchema: { rev: z.number().int().describe('Revision to undo.') },
      annotations: { title: 'Undo one change', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    async ({ rev }) => {
      try {
        const out = await undoRevision(rev);
        return jsonResult({ ok: true, ...out });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );
}
