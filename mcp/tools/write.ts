// Tier 2: write/mutation tools. Thin zod wrappers over the pure builders in
// mcp/mutations.ts. Each does a rev-guarded read-modify-write via applyMutation
// (409-retry) and returns a before/after diff. The whole rest of the blob is
// preserved; the server's isValidFinancePayload / preserveUserFields / reconcile
// guards still run. The data-safety invariants are tested against mutations.ts.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { applyMutation, RevConflictError, restoreRevision, undoRevision } from '../client';
import {
  assertPensionPostingsSettled, assertPostingsSettled, assertSettingsSettled, MORTGAGE_POSTING_FIELDS,
} from '../monthlyWork';
import { osloMonthKey } from '../../src/lib/date';
import { makeId } from '../../src/lib/savingsMigration';
import { jsonResult, errorResult, type FieldChange } from '../util';
import {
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
  updateForecastScenarios,
  FORECAST_RANGES,
  setAiContext,
  setProfile,
  updateAsset,
  updateLoan,
  updateCurrentMortgage,
  setCoOwners,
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
} from '../mutations';
import type { PayPeriod } from '../../src/lib/forskuddstrekk';
import type { Region } from '../../src/lib/norwegianTax';
import type { Language } from '../../src/i18n/translations';
import type {
  SalaryChangeType, BonusType, HousingMode,
} from '../../src/context/FinanceContext';

const readWrite = { readOnlyHint: false, openWorldHint: false } as const;
const yearMonth = z.string().regex(/^\d{4}-\d{2}$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** 'YYYY-MM' with a month of 01-12. */
const month12 = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const salaryChangeEnum = z.enum(SALARY_CHANGE_TYPES as unknown as [SalaryChangeType, ...SalaryChangeType[]]);
const bonusTypeEnum = z.enum(BONUS_TYPES as unknown as [BonusType, ...BonusType[]]);
const payPeriodEnum = z.enum(PAY_PERIODS as unknown as [PayPeriod, ...PayPeriod[]]);
const kr = z.number().min(0);
const pct = z.number().min(0).max(100);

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
export const settled = (build: (blob: ExportPayload) => FieldChange[]) => (blob: ExportPayload): FieldChange[] => {
  const before = structuredClone(blob);
  const changes = build(blob);
  assertSettingsSettled(before, changes, osloMonthKey());
  return changes;
};

export function registerWriteTools(server: McpServer) {
  const assumption = (key: AssumptionKey) => z.number().min(ASSUMPTION_RANGES[key][0]).max(ASSUMPTION_RANGES[key][1]);
  server.registerTool(
    'update_assumptions',
    {
      title: 'Update planning assumptions',
      description:
        'Change the Settings page\'s "Growth & savings" card. Only given fields change; ranges are the card\'s own. Rates are percent per year. The current values are in get_settings assumptions. ' +
        'savingsTargetPercent sizes "rest" savings transfers, so a change to it is refused while an automatic posting is due this month or any catch-up question waits: call monthly_work action run (and monthly_work action answer_catch_up) first. A call that changes only growth rates is always allowed; a call that also changes savingsTargetPercent is refused as a whole.',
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
        'region, customTaxRatePct and automationEnabled change what posts this month, so a change to them is refused while an automatic posting is due this month or any catch-up question waits: call monthly_work action run (and monthly_work action answer_catch_up) first. ' +
        'Turning automationEnabled off stops every automatic transfer, loan paydown and pension post; balances stay. Turning it on posts nothing by itself: monthly_work action run then posts the rules due for one month and asks a catch-up question (monthly_work action answer_catch_up) for rules due two months or more, as the app does when the switch is turned on. ' +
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
        'Change the Forecast page\'s saved scenarios: scenario a (what get_forecast and simulate view what_if use), the compare scenario b, and whether compare is on. Only given levers change; ranges are the page\'s sliders. ' +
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

  // ── Balances ──────────────────────────────────────────────────────────────

  server.registerTool(
    'update_asset',
    {
      title: 'Update asset balances',
      description:
        'Change numeric asset fields. Only provided fields change. houseDebt is the current mortgage balance and stamps its month; houseValue is also mirrored into the transition housing data, as the app does. Savings accounts use edit_savings savings_account; marking the BSU used is set_bsu_used. ' +
        'houseDebt is refused while an automatic posting is due this month or any catch-up question waits (the app posts those before the balance can be edited): call monthly_work action run (and monthly_work action answer_catch_up) first.',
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
        'rente, balance and balanceAsOf are refused while an automatic posting is due this month or any catch-up question waits (the app posts those first, at the old figures): call monthly_work action run (and monthly_work action answer_catch_up) first.',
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
        'As in the app, an owner mode dates the mortgage balance to this month when it has no date; the balance itself (assets.houseDebt) and every other field stay. In first_buyer no mortgage paydown posts; a fixed expense linked to the mortgage keeps its link and catches up through monthly_work action answer_catch_up when an owner mode comes back. ' +
        'Refused while an automatic posting is due this month or a catch-up question waits: call monthly_work action run (and monthly_work action answer_catch_up) first. The current mode is in get_housing housingMode.',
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
        'Refused while an automatic posting is due this month or any catch-up question waits (the BSU mark changes net income, which sizes the waiting postings): call monthly_work action run (and monthly_work action answer_catch_up) first.',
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
        'Only months before this month; this month is recorded from today\'s balances by monthly_work action run. Every month with its balances, account and debt ids is in get_assets_and_debts history.',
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
      description: 'Remove one month\'s stored payslip, as the Budget page does. The month\'s income override stays; remove it with edit_budget action set_month_income, clear: true.',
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
        'otpAutoPost, ipsAutoPost, otpIncludesBonuses, otpIncludesOvertime, otpJobId, otpEmployerPct, otpEmployeePct and restoreAssumptionDefaults are refused while an automatic posting is due this month or a pension catch-up question waits: call monthly_work action run (and monthly_work action answer_catch_up) first. Balances, ages, folketrygd and the other fields are always allowed.',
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
