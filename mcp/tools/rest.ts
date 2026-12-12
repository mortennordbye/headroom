// Residences, second-home scenarios, the borrowing check, transaction templates,
// the transaction log's bulk actions and removing an old account's rows. Thin
// zod wrappers over mcp/restMutations.ts; every write is one rev-checked
// run(), so undo_change reverts it.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { getBankStatus, getData, getPolicyRate } from '../client';
import { grossAnnualIncome } from '../derive';
import { osloMonthKey } from '../../src/lib/date';
import { computeEquityBreakdown, sumSavings } from '../../src/lib/equity';
import { creditFrameBreakdown } from '../../src/lib/debt';
import { currentResidence, sortResidences } from '../../src/lib/property';
import { DEFAULT_BOLIG_ASSUMPTIONS } from '../../src/lib/secondHome';
import { CATEGORY_KEYS, type CategoryKey } from '../../src/lib/categories';
import type { PropertyType, DwellingType } from '../../src/context/FinanceContext';
import type { SecondHomeStrategy } from '../../src/lib/secondHome';
import { jsonResult, errorResult } from '../util';
import { run } from './write';
import {
  PROPERTY_TYPES, DWELLING_TYPES, SECOND_HOME_STRATEGIES,
  addResidence, updateResidence, deleteResidence,
  addSecondHomeScenario, updateSecondHomeScenario, deleteSecondHomeScenario,
  updateBorrowingCheck,
  addTransactionTemplate, updateTransactionTemplate, deleteTransactionTemplate,
  setTransactionsCategory, deleteTransactions, removeAccountData,
} from '../restMutations';

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
const readWrite = { readOnlyHint: false, openWorldHint: false } as const;
const kr = z.number().min(0);
const propertyTypeEnum = z.enum(PROPERTY_TYPES as unknown as [PropertyType, ...PropertyType[]]);
const dwellingTypeEnum = z.enum(DWELLING_TYPES as unknown as [DwellingType, ...DwellingType[]]);
const strategyEnum = z.enum(SECOND_HOME_STRATEGIES as unknown as [SecondHomeStrategy, ...SecondHomeStrategy[]]);
/** The categories the transaction log offers: income is set by the kind, not chosen. */
const spendCategoryEnum = z.enum(CATEGORY_KEYS.filter((k) => k !== 'income') as unknown as [CategoryKey, ...CategoryKey[]]);
const ids = z.array(z.string().min(1)).min(1).max(1000);
/** More rows than this need confirm: true on delete_transactions. */
const BULK_DELETE_CONFIRM_OVER = 20;

const residenceFields = {
  address: z.string().max(300).optional().describe('Street address; required on add.'),
  propertyType: propertyTypeEnum.optional().describe('Eierform. Default "selveier" on add.'),
  dwellingType: dwellingTypeEnum.optional().describe('Boligtype. Default "leilighet" on add.'),
  rooms: kr.nullable().optional(),
  sizeSqm: kr.nullable().optional().describe('m² (BRA or primærrom).'),
  postalCode: z.string().max(20).nullable().optional().describe('Postnummer; gives the SSB value estimate its kommune.'),
  purchasePrice: kr.nullable().optional().describe('Kjøpesum, kr.'),
  purchaseCosts: kr.nullable().optional().describe('Omkostninger (dokumentavgift, tinglysing), kr.'),
  jointDebtShare: kr.nullable().optional().describe('Fellesgjeld at purchase, kr (borettslag, aksjeleilighet).'),
  moveInDate: z.string().max(20).nullable().optional().describe('Move-in, YYYY-MM or YYYY-MM-DD.'),
  moveOutDate: z.string().max(20).nullable().optional().describe('Move-out, YYYY-MM or YYYY-MM-DD; null or "" = the current home.'),
  salePrice: kr.nullable().optional().describe('Kr; needs a move-out date, given here or already stored.'),
  notes: z.string().max(1000).nullable().optional(),
};

const pctHelp = (what: string) => `${what}, %.`;
const scenarioFields = {
  name: z.string().max(200).optional(),
  strategy: strategyEnum.optional().describe('"rent" = buy to let; "brrr" = buy, renovate, refinance, rent.'),
  committed: z.boolean().optional().describe('true = counted as owned, so its loan stacks into the next scenario\'s borrowing room.'),
  purchasePrice: kr.optional(),
  dokumentavgiftPct: kr.optional().describe(pctHelp('Dokumentavgift')),
  tinglysingsgebyr: kr.optional(),
  otherPurchaseCosts: kr.optional(),
  equityShare: z.number().optional().describe('Equity as a share of the price, 0-1 (0.25 = 25 %); clamped.'),
  mortgageRatePct: kr.optional(),
  termYears: kr.optional(),
  monthlyRent: kr.optional(),
  vacancyPct: kr.optional(),
  monthlyOperatingCosts: kr.optional(),
  deductibleCostsAnnual: kr.optional().describe('Tax-deductible running costs, kr per year.'),
  renovationCost: kr.optional().describe('BRRR.'),
  afterRepairValue: kr.optional().describe('BRRR: value after the renovation.'),
  refinanceLtvPct: kr.optional().describe('BRRR: loan-to-value at the refinance, %.'),
  arvPostalCode: z.string().max(20).optional().describe('BRRR value estimate: postnummer (digits kept, 4 at most).'),
  arvSizeSqm: kr.optional().describe('BRRR value estimate: m².'),
  holdYears: kr.optional(),
  annualAppreciationPct: z.number().optional().describe('Yearly price change, % (may be negative).'),
  saleAgentFeePct: kr.optional(),
  documentedImprovements: kr.optional(),
  marginalWealthTaxPct: kr.optional(),
};

/** The borrowing check's inputs as stored, and the figures the panel uses (an override, else the app's own figure). */
function borrowingCheck(blob: ExportPayload, monthKey: string) {
  const stored = { ...DEFAULT_BOLIG_ASSUMPTIONS, ...blob.boligAssumptions };
  const liquid = sumSavings(blob.assets) + blob.assets.bufferAccount + computeEquityBreakdown(blob.assets, monthKey).netInvestment;
  return {
    stored,
    inUse: {
      baseSalary: stored.baseSalaryOverride ?? Math.round(grossAnnualIncome(blob, monthKey)),
      bonusAnnual: stored.bonusAnnual,
      includeBonus: stored.includeBonus,
      rentFactorPct: stored.rentFactorPct,
      creditFrames: stored.creditFramesOverride ?? Math.round(creditFrameBreakdown(blob.debts ?? []).creditFrameTotal),
      liquidAssets: stored.liquidOverride ?? Math.round(liquid),
    },
  };
}

export function registerRestTools(server: McpServer) {
  // ── Read ──────────────────────────────────────────────────────────────────

  server.registerTool(
    'get_residences_and_scenarios',
    {
      title: 'Residences, second-home scenarios and borrowing check',
      description:
        'The inputs behind the Bolig page that get_housing does not list: every residence (newest move-in first; `current` marks the current home), every second-home scenario with all its inputs (get_housing has their results), and the borrowing check («Reell låneevne»): `stored` (null overrides follow the app\'s own figure) and `inUse` (the figures the check uses).',
      inputSchema: {},
      annotations: { title: 'Residences, second-home scenarios and borrowing check', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        const monthKey = osloMonthKey();
        const residences = blob.residences ?? [];
        const current = currentResidence(residences);
        return jsonResult({
          monthKey,
          residences: sortResidences(residences).map((r) => ({ ...r, current: r.id === current?.id })),
          secondHomeScenarios: blob.secondHomeScenarios ?? [],
          borrowingCheck: borrowingCheck(blob, monthKey),
        });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'list_transaction_templates',
    {
      title: 'Transaction templates',
      description: 'The saved templates of the add-transaction dialog («Lagrede maler»): id, description, amount and category.',
      inputSchema: {},
      annotations: { title: 'Transaction templates', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult({ templates: blob.recurringTemplates ?? [] });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  // ── Residences ────────────────────────────────────────────────────────────

  server.registerTool(
    'add_residence',
    {
      title: 'Add a residence',
      description:
        'Add a home to the residence history, as the Bolig page\'s residence editor does. The home with no move-out date is the current home (its purchase price and date drive the value-vs-purchase figures). Dates may be YYYY-MM or YYYY-MM-DD.',
      inputSchema: { ...residenceFields, address: z.string().min(1).max(300) },
      annotations: { title: 'Add a residence', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addResidence(blob, args)),
  );

  server.registerTool(
    'update_residence',
    {
      title: 'Update a residence',
      description: 'Change a residence (id from get_residences_and_scenarios). Only given fields change; null clears an optional field. Clearing moveOutDate makes it the current home and drops the sale price.',
      inputSchema: { id: z.string().min(1), ...residenceFields },
      annotations: { title: 'Update a residence', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateResidence(blob, args)),
  );

  server.registerTool(
    'delete_residence',
    {
      title: 'Delete a residence',
      description: 'Remove a residence from the history (id from get_residences_and_scenarios).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a residence', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteResidence(blob, args)),
  );

  // ── Second-home scenarios and the borrowing check ─────────────────────────

  server.registerTool(
    'add_second_home_scenario',
    {
      title: 'Add a second-home scenario',
      description:
        'Add a second-home (rental) scenario, as «Nytt scenario» does: the default inputs, named «Scenario n», with the mortgage rate set to the policy rate + 2 points (when known) and the appreciation to the house growth assumption. Given fields override the defaults. Results: get_housing.',
      inputSchema: scenarioFields,
      annotations: { title: 'Add a second-home scenario', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      // Only needed for the default rate, and the app loads it only in Norway.
      const policyRate = args.mortgageRatePct === undefined
        ? await getData().then((d) => ((d.blob.region ?? 'no') === 'no' ? getPolicyRate() : null), () => null)
        : null;
      return run((blob) => addSecondHomeScenario(blob, args, policyRate));
    },
  );

  server.registerTool(
    'update_second_home_scenario',
    {
      title: 'Update a second-home scenario',
      description: 'Change inputs of a second-home scenario (id from get_residences_and_scenarios). Only given fields change.',
      inputSchema: { id: z.string().min(1), ...scenarioFields },
      annotations: { title: 'Update a second-home scenario', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateSecondHomeScenario(blob, args)),
  );

  server.registerTool(
    'delete_second_home_scenario',
    {
      title: 'Delete a second-home scenario',
      description: 'Remove a second-home scenario (id from get_residences_and_scenarios).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a second-home scenario', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteSecondHomeScenario(blob, args)),
  );

  server.registerTool(
    'update_borrowing_check',
    {
      title: 'Update the borrowing-check inputs',
      description:
        'Change the inputs of the second-home panel\'s borrowing check («Reell låneevne»), shared by every scenario. Only given fields change. baseSalaryOverride, creditFramesOverride and liquidOverride take null to follow the app\'s own figure again (gross income, the debts\' credit limits, liquid savings).',
      inputSchema: {
        baseSalaryOverride: kr.nullable().optional().describe('Gross base salary, kr per year.'),
        bonusAnnual: kr.optional().describe('Bonus, kr per year.'),
        includeBonus: z.boolean().optional().describe('Count the bonus as income.'),
        rentFactorPct: z.number().min(0).max(100).optional().describe('Share of the gross rent the bank counts as income, %.'),
        creditFramesOverride: kr.nullable().optional().describe('Granted credit frames, kr (counted in full).'),
        liquidOverride: kr.nullable().optional().describe('Liquid assets for the cash need, kr.'),
      },
      annotations: { title: 'Update the borrowing-check inputs', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateBorrowingCheck(blob, args)),
  );

  // ── Transaction templates ─────────────────────────────────────────────────

  server.registerTool(
    'add_transaction_template',
    {
      title: 'Add a transaction template',
      description: 'Save a template for the add-transaction dialog, as «Lagre som mal» does: description, amount, optional category (not "income").',
      inputSchema: { description: z.string().min(1).max(200), amount: kr, category: spendCategoryEnum.optional() },
      annotations: { title: 'Add a transaction template', ...readWrite, destructiveHint: false, idempotentHint: false },
    },
    (args) => run((blob) => addTransactionTemplate(blob, { id: crypto.randomUUID(), ...args })),
  );

  server.registerTool(
    'update_transaction_template',
    {
      title: 'Update a transaction template',
      description: 'Change a template (id from list_transaction_templates). Only given fields change; category null removes it.',
      inputSchema: { id: z.string().min(1), description: z.string().min(1).max(200).optional(), amount: kr.optional(), category: spendCategoryEnum.nullable().optional() },
      annotations: { title: 'Update a transaction template', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => updateTransactionTemplate(blob, args)),
  );

  server.registerTool(
    'delete_transaction_template',
    {
      title: 'Delete a transaction template',
      description: 'Remove a template (id from list_transaction_templates).',
      inputSchema: { id: z.string().min(1) },
      annotations: { title: 'Delete a transaction template', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => deleteTransactionTemplate(blob, args)),
  );

  // ── Bulk transaction actions ──────────────────────────────────────────────

  server.registerTool(
    'set_transactions_category',
    {
      title: 'Set the category of many transactions',
      description:
        'The transaction log\'s bulk «Sett kategori»: give every listed transaction (ids from query_transactions) the category, marked as a manual choice so bank sync and rules leave it alone; null makes them uncategorized. Every id must exist, or nothing changes.',
      inputSchema: { ids, category: spendCategoryEnum.nullable() },
      annotations: { title: 'Set the category of many transactions', ...readWrite, destructiveHint: true, idempotentHint: true },
    },
    (args) => run((blob) => setTransactionsCategory(blob, args)),
  );

  server.registerTool(
    'delete_transactions',
    {
      title: 'Delete many transactions',
      description:
        'The transaction log\'s bulk «Slett»: remove every listed transaction (ids from query_transactions). Bank-imported rows are remembered as deleted, so a sync does not bring them back. Every id must exist, or nothing changes. ' +
        `More than ${BULK_DELETE_CONFIRM_OVER} ids need confirm: true, as the log asks before a delete. undo_change reverts it.`,
      inputSchema: {
        ids,
        confirm: z.literal(true).optional().describe(`Required when more than ${BULK_DELETE_CONFIRM_OVER} ids: the user has agreed to the delete.`),
      },
      annotations: { title: 'Delete many transactions', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    async ({ ids: list, confirm }) => {
      if (list.length > BULK_DELETE_CONFIRM_OVER && confirm !== true) {
        return errorResult(`deleting ${list.length} transactions needs confirm: true, after the user has agreed`);
      }
      return run((blob) => deleteTransactions(blob, { ids: list }));
    },
  );

  // ── Remove an old account's rows ──────────────────────────────────────────

  server.registerTool(
    'remove_account_data',
    {
      title: 'Delete an old account\'s transactions',
      description:
        'Settings › bank, «Tidligere kontoer» › «Slett kontoens data»: delete every transaction of an account that is no longer in a bank connection (key = a transaction\'s account; get_bank_status lists the connected ones, which are refused), and the account\'s name. Bank-imported rows are remembered as deleted, so a sync does not bring them back. Set confirm to true after the user has agreed; undo_change brings it all back.',
      inputSchema: { key: z.string().min(1), confirm: z.literal(true).describe('Must be true: the user has agreed to delete the rows.') },
      annotations: { title: 'Delete an old account\'s transactions', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    async ({ key }) => {
      let connectedKeys: string[];
      try {
        connectedKeys = (await getBankStatus()).connections.flatMap((c) => c.accounts.map((a) => a.key));
      } catch (e) {
        return errorResult(`could not read the bank status to check that the account is not connected: ${(e as Error).message}`);
      }
      return run((blob) => removeAccountData(blob, { key, connectedKeys }));
    },
  );
}
