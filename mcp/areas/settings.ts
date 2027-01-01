// Innstillinger: the settings that change a number, the planning assumptions,
// the Forecast page's saved scenarios, the profile and the AI context notes.
// Thin wrappers over mcp/derive.ts and mcp/mutations.ts.

import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import type { Region } from '../../src/lib/norwegianTax';
import type { Language } from '../../src/i18n/translations';
import { getData } from '../client';
import { interestShareWarning, settings } from '../derive';
import {
  updateAssumptions, ASSUMPTION_RANGES, type AssumptionKey, updateSettings, REGIONS, LANGUAGES, DISPLAY_CURRENCIES,
  CUSTOM_TAX_RATE_RANGE, CURRENCY_CODE_MAX, DEFAULT_NOK_TO_USD, updateForecastScenarios, FORECAST_RANGES, setAiContext, setProfile,
} from '../mutations';
import { osloWall } from '../holdings';
import { setReminder, showTipsAgain } from '../restMutations';
import { REMINDER_IDS, type WhenType } from '../../src/lib/reminders';
import { run, settled } from '../tools/write';
import { jsonResult } from '../util';
import { action, view, type Area } from './types';

type DisplayCurrency = NonNullable<ExportPayload['displayCurrency']>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const assumption = (key: AssumptionKey) => z.number().min(ASSUMPTION_RANGES[key][0]).max(ASSUMPTION_RANGES[key][1]);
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

const WHEN_TYPES = ['afterPayday', 'monthDay', 'everyDays', 'beforeDue'] as const satisfies readonly WhenType[];

/** What a waiting posting does to a setting that decides what posts this month. */
const waitsHelp = 'refused while an automatic posting is due this month or any catch-up question waits (the refusal says so)';

export const settingsArea: Area = {
  name: 'Innstillinger',
  tools: [
    {
      kind: 'read',
      name: 'get_settings',
      title: 'Settings',
      about: 'Settings (Innstillinger): the settings that change a number, with the app\'s default where none is stored. The whole saved data as it is stored is get_raw_data.',
      purpose: 'settings',
      views: [
        view({
          name: 'settings',
          line: 'region and the flat tax rate (region "generic"), the balance-automation switch, language, display currency (with the USD rate and the custom currency), the growth and savings assumptions, '
            + 'the employer-cost page\'s cost and billing settings and salary override (employerCost; null = the salary page\'s), and the Forecast page\'s scenarios (forecastScenarios; a lever that is null follows the page\'s seed), and the import and card reminders (reminders: the stored choice; inForce when another schedule runs until a payday is set; used: false = the source is not used, so it never reminds). '
            + 'Change them with edit_settings, and the employer cost with edit_company_model action update_employer_cost.',
          args: {},
          run: async () => jsonResult(settings((await getData()).blob)),
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_settings',
      title: 'Change settings, assumptions, forecast scenarios, profile and AI context',
      about: 'Change settings (Innstillinger): region, flat tax rate, automation switch, language and display currency; the growth and savings assumptions; the Forecast page\'s saved scenarios; the user\'s profile; the AI context notes; and the reminders. '
        + 'Only given fields change; ranges are the pages\' own. Current values: get_settings (the profile and notes: get_raw_data profile, aiContext).',
      purpose: 'settings, assumptions, forecast scenarios, profile, AI notes, reminders',
      actions: [
        action({
          name: 'update_settings',
          object: 'settings',
          line: `the Settings page's region, flat tax rate, automation switch, language and display currency. region, customTaxRatePct and automationEnabled change what posts this month, so a change to them is ${waitsHelp}. `
            + 'Turning automationEnabled off stops every automatic transfer, loan paydown and pension post; balances stay. Turning it on posts nothing by itself: monthly_work action run then posts the rules due for one month and asks a catch-up question for rules due two months or more. '
            + 'lang and the currency only change how the app shows text and amounts; the MCP always reports kr.',
          shape: {
            region: z.enum(REGIONS as unknown as [Region, ...Region[]]).optional()
              .describe('"no" = Norway (Norwegian tax rules, SSB data, holiday pay), "generic" = a flat tax rate (customTaxRatePct) and no Norway-only data. Default "no".'),
            customTaxRatePct: z.number().int().min(CUSTOM_TAX_RATE_RANGE[0]).max(CUSTOM_TAX_RATE_RANGE[1]).optional()
              .describe(`Flat income tax, whole % (${CUSTOM_TAX_RATE_RANGE[0]}-${CUSTOM_TAX_RATE_RANGE[1]}). Default 30. Only in region "generic" (it can be set in the same call as region).`),
            restoreCustomTaxRateDefault: z.literal(true).optional().describe('The flat tax card\'s "restore defaults" button: customTaxRatePct goes back to the default and is no longer marked as set by the user. Not together with it.'),
            automationEnabled: z.boolean().optional().describe('The balance-automation master switch. Default true.'),
            lang: z.enum(LANGUAGES as unknown as [Language, ...Language[]]).optional().describe('App language: "nb" (Norwegian, default) or "en".'),
            displayCurrency: z.enum(DISPLAY_CURRENCIES as unknown as [DisplayCurrency, ...DisplayCurrency[]]).optional()
              .describe('Currency the app shows amounts in: "NOK" (default), "USD" (at nokToUsd) or "custom" (needs a custom currency, stored or given as customCurrency).'),
            nokToUsd: z.number().positive().optional().describe(`USD for 1 NOK, above 0. Default ${DEFAULT_NOK_TO_USD}.`),
            customCurrency: z.strictObject({
              code: z.string().min(1).max(CURRENCY_CODE_MAX).describe(`Currency code, up to ${CURRENCY_CODE_MAX} characters (stored in capitals), e.g. "EUR".`),
              rate: z.number().positive().describe('Units of that currency for 1 NOK, above 0.'),
            }).optional().describe('The custom currency card\'s OK button: stores the code and rate and switches the display to it.'),
          },
          guard: settled,
          build: (blob, input) => updateSettings(blob, input),
          example: { lang: 'en' },
        }),
        action({
          name: 'update_assumptions',
          object: 'assumptions',
          line: 'the Settings page\'s «Growth & savings» card; rates are percent per year. savingsTargetPercent sizes "rest" savings transfers, so a change to it is '
            + `${waitsHelp}; a call that changes only growth rates always saves, one that also changes savingsTargetPercent is refused as a whole.`,
          shape: {
            savingsTargetPercent: assumption('savingsTargetPercent').optional().describe('Savings target, % of net income (0-100). Default 20.'),
            growthReturnRate: assumption('growthReturnRate').optional().describe('Expected yearly investment return, % (0-30). Default 7.'),
            houseGrowthRate: assumption('houseGrowthRate').optional().describe('Expected yearly house price growth, % (0-20). Default 3.'),
            cashGrowthRate: assumption('cashGrowthRate').optional().describe('Expected yearly interest on cash, % (0-15). Default 1.'),
            cryptoGrowthRate: assumption('cryptoGrowthRate').optional().describe('Expected yearly crypto growth, % (0-100). Default 0.'),
            restoreDefaults: z.boolean().optional()
              .describe('true = the card\'s "restore defaults" button: every growth rate and the savings target go back to the default. Not together with those fields.'),
          },
          guard: settled,
          build: (blob, input) => updateAssumptions(blob, input),
          example: { houseGrowthRate: 2 },
        }),
        action({
          name: 'update_forecast_scenarios',
          object: 'forecast_scenarios',
          line: 'the Forecast page\'s saved scenarios: a (what get_forecast and simulate view what_if use), the compare scenario b, and whether compare is on; ranges are the sliders\'. '
            + 'A lever never set follows a seed: in a, the live data (raise from the salary history but at most 4.5, savings share from the savings plan, return from growthReturnRate, inflation from SSB; 15 years; 5000 kr extra); in b, the value in a. null sets a lever back to its seed.',
          shape: {
            a: z.strictObject({
              ...scenarioLevers,
              extraMonthly: lever('extraMonthly', 'Extra mortgage payment per month in the prepay-or-invest card, kr'),
            }).optional().describe('Scenario a.'),
            b: z.strictObject({
              ...scenarioLevers,
              extraMonthly: z.null().optional().describe('Only null, as get_settings forecastScenarios.b reads it: b uses a\'s.'),
            }).optional().describe('Compare scenario b. It has no extraMonthly of its own: it uses a\'s.'),
            compareOn: z.boolean().optional().describe('Show scenario b next to a.'),
          },
          build: (blob, { b, ...rest }) => {
            const { extraMonthly: _ignored, ...levers } = b ?? {};
            return updateForecastScenarios(blob, { ...rest, ...(b ? { b: levers } : {}) });
          },
          example: { a: { years: 25 }, compareOn: true },
        }),
        action({
          name: 'set_profile',
          object: 'profile',
          line: 'the user\'s optional profile. birthDate also sets the pension birth year. riskProfile and incomeStability set the emergency-fund band in get_savings and get_overview view recommendations: '
            + 'low 6 to 9 months, medium (or unset) 3 to 6, high 3 to 4, and variable income adds 3 months to both ends. The risk profile also sets when a portfolio goal\'s glide path starts (7/5/3 years before the deadline) and the job-change buffer. civilStatus, spouseNetWealth and interestSharePct change the user\'s own tax; read them in get_overview profile.',
          shape: {
            name: z.string().optional().describe("The user's display name."),
            birthDate: isoDate.optional().describe("Date of birth as 'YYYY-MM-DD'."),
            riskProfile: z.enum(['low', 'medium', 'high']).nullable().optional().describe('How much risk the user accepts. null clears it (then read as medium).'),
            incomeStability: z.enum(['stable', 'variable']).nullable().optional().describe('"variable" for self-employed or commission pay. null clears it (then read as stable).'),
            civilStatus: z.enum(['single', 'married']).optional()
              .describe('For tax (Norway). "married" = spouses and registered partners from the year after the wedding, and cohabitants where one has a folketrygd pension (uføretrygd does not count) and they have or had children together or were married to each other. Separated spouses and other cohabitants are "single" (default).'),
            spouseNetWealth: z.number().nullable().optional()
              .describe('Married only: the spouse\'s own net wealth for tax in kr, from their tax return (negative when the debt is larger). Only the wealth tax uses it. null = not known (then taken as equal to the user\'s).'),
            interestSharePct: z.number().min(0).max(100).nullable().optional()
              .describe('Married only: the part of the couple\'s mortgage interest the user deducts, 0-100 %. The couple\'s interest is the user\'s loan share plus that of the co-owner marked spouse (edit_mortgage action set_co_owners); with co-owners on the loan and none marked it is not used, and the result warns. null = the user\'s own loan share.'),
          },
          build: (blob, input) => setProfile(blob, input),
          warn: (blob) => interestShareWarning(blob),
          example: { riskProfile: 'medium' },
        }),
        action({
          name: 'set_ai_context',
          object: 'ai_context',
          line: 'replace the user\'s free-text notes on plans and goals (for example going independent). It overwrites: read the notes first (get_overview notes) to add to them.',
          shape: { text: z.string().describe('The full notes text to store.') },
          build: (blob, input) => setAiContext(blob, input),
          example: { text: 'Wants to pay off the car loan before 2028.' },
        }),
        action({
          name: 'show_tips_again',
          line: 'the Settings page\'s «Vis tips igjen»: every tip the user hid shows again. No fields.',
          shape: {},
          call: () => run(showTipsAgain),
        }),
        action({
          name: 'set_reminder',
          object: 'reminder',
          line: 'one reminder of the Settings page\'s «Påminnelser» card, and the bell\'s «Senere» (snoozedUntil) and «Ikke denne gangen» (skip). Only given fields change; current values: get_settings reminders. Which device gets a push is set in the browser on that device.',
          shape: {
            id: z.enum(REMINDER_IDS).describe('"payslip", "skatteetaten" (tax data import), "holdings" (holdings import) or "card" (credit card bill).'),
            on: z.boolean().optional(),
            when: z.enum(WHEN_TYPES).optional()
              .describe('"afterPayday" (n days after payday), "monthDay" (day n), "everyDays" (n days after the last import), "beforeDue" (n days before the card bill is due). payslip: the first two; skatteetaten, holdings: the first three; card: only beforeDue.'),
            n: z.number().int().min(0).max(90).optional().describe('afterPayday 0-10, monthDay 1-28, everyDays 7-90, beforeDue 0-7. A new when without n starts at its default.'),
            time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe("Time of day, 'HH:MM'."),
            repeat: z.boolean().optional().describe('Push again every 3 days while it still shows.'),
            snoozedUntil: isoDate.nullable().optional().describe("Hide it until this day, after today ('YYYY-MM-DD'; the bell's button uses tomorrow). null shows it again."),
            skip: z.literal(true).optional().describe('Skip it this time; it shows again at the next time. Only while it shows now.'),
          },
          build: (blob, input) => setReminder(blob, input, osloWall()),
          example: { id: 'skatteetaten', when: 'monthDay', n: 12 },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
  ],
};
