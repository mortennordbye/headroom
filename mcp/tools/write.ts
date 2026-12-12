// Tier 2: write/mutation tools. Thin zod wrappers over the pure builders in
// mcp/mutations.ts. Each does a rev-guarded read-modify-write via applyMutation
// (409-retry) and returns a before/after diff. The whole rest of the blob is
// preserved; the server's isValidFinancePayload / preserveUserFields / reconcile
// guards still run. The data-safety invariants are tested against mutations.ts.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { applyMutation, RevConflictError, restoreRevision, undoRevision } from '../client';
import { assertSettingsSettled } from '../monthlyWork';
import { osloMonthKey } from '../../src/lib/date';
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
} from '../mutations';
import type { Region } from '../../src/lib/norwegianTax';
import type { Language } from '../../src/i18n/translations';

const readWrite = { readOnlyHint: false, openWorldHint: false } as const;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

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
