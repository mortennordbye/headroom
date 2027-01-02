// Selskapsmodell: the company model behind the employer-cost page (Avansert),
// the employer-cost settings, the quick setup and the fit to the public
// accounts; its role groups and cost lines. Thin wrappers over mcp/mutations.ts
// and mcp/derive.ts.

import { z } from 'zod';
import { getBrreg, getData, getOccupationWage } from '../client';
import * as derive from '../derive';
import { companyContext, employerCost } from '../derive';
import { errorResult, jsonResult } from '../util';
import { run, settled } from '../tools/write';
import {
  COMPANY_GROUP_KINDS, COMPANY_PAY_TYPES, COMMISSION_COVERS, COST_LINE_PERS, upsertCompanyGroup, deleteCompanyGroup, upsertCompanyCostLine, deleteCompanyCostLine,
  updateCompanySettings, setCompanyHire, setupCompanyQuick, calibrateCompanyFromAccounts, updateEmployerCost, EMPLOYER_COST_RANGES, BILLING_RANGES, SOLVE_FOR,
} from '../mutations';
import { osloMonthKey } from '../../src/lib/date';
import { DEFAULT_STYRK, STYRK_CODES } from '../../src/lib/marketWage';
import type { CompanyAccounts } from '../../src/lib/company/companyAccounts';
import { isValidOrgnr } from '../../src/lib/validators';
import { QUICK_GUESS_KEYS, QUICK_RESALE_MAX_PCT, type QuickGuessKey } from '../../src/lib/company/companySetup';
import type { SolveFor } from '../../src/lib/employerCost';
import { CLIENT_LOSS_MAX_MONTHS } from '../../src/lib/company/companyClientLoss';
import { DEFAULT_HIRE, HIRE_RANGES } from '../../src/lib/company/companyHire';
import { CASH_RANGES, OPENING_YEAR_RANGE, type CompanyCashFields } from '../../src/lib/company/companyCashFields';
import { SCENARIO_KEYS, type CompanyScenarioKey } from '../../src/lib/company/companyScenarios';
import {
  LEVER_RANGES, BONUS_POOL_MAX_PCT, TARGET_MARGIN_RANGE, RESALE_MARKUP_MAX_PCT, DEFAULT_RESALE_MARKUP_PCT, MAX_OWNERS, MAX_MARKET_FIGURES, COMPANY_KR_MAX,
  type CompanyGroup, type CompanyGroupKind, type CompanyPayType, type CommissionCovers, type CostLinePer,
} from '../../src/lib/company/companyCost';
import { action, deleteKind, recordId, recordKind, view, type Area } from './types';

const kr = z.number().min(0);
const pct = z.number().min(0).max(100);

/** Fields of a company role group; shared with simulate view company. */
export const companyGroupFields = {
  name: z.string().min(1).max(200).optional().describe("Role name, e.g. 'Konsulenter'. Required on create."),
  kind: z.enum(COMPANY_GROUP_KINDS as unknown as [CompanyGroupKind, ...CompanyGroupKind[]]).optional()
    .describe('"delivery" bills clients and shares the overhead; "support" (management, HR) is overhead. Required on create. Your own group stays a delivery group: made support, your group moves to the first delivery group.'),
  count: z.number().min(0).max(100_000).optional().describe('FTE, decimals allowed. Your own group counts you too. Required on create.'),
  avgGross: kr.optional().describe('Average fixed gross salary per FTE in kr per year. Required on create, but not for a commission group: there it is not used, and is kept for a change to fixed pay (not given on create: the commission pay worked out at that moment is stored).'),
  billablePct: pct.optional().describe('Billable share of AVAILABLE hours (after holidays, sick and internal time), %. Required on create of a delivery group.'),
  hourlyRate: kr.optional().describe('List price per hour in kr. Required on create of a delivery group.'),
  realizationPct: pct.optional().describe('Share of the list price the client really pays, %. Default 100 on create.'),
  payType: z.enum(COMPANY_PAY_TYPES as unknown as [CompanyPayType, ...CompanyPayType[]]).optional()
    .describe('"fixed" (default): avgGross. "commission" (provisjon), a delivery group only: the pay is commissionPct of what the group invoices, with no fixed base pay, and the whole holiday-pay rate on top. It does not change your own pay, which comes from the salary page.'),
  commissionPct: pct.optional().describe('Commission, % of what the group invoices (hours x rate x realization, without VAT). Needed for payType "commission", and refused on a group with fixed pay unless payType "commission" is sent too.'),
  commissionCovers: z.enum(COMMISSION_COVERS as unknown as [CommissionCovers, ...CommissionCovers[]]).optional()
    .describe('What commissionPct covers. "pay" (default): the salary only; holiday pay, pension and employer tax come on top. "all": all of them are inside the %.'),
};

/** Fields of a company cost line; shared with simulate view company. */
export const companyCostLineFields = {
  label: z.string().min(1).max(200).optional().describe('Required on create.'),
  amount: kr.optional().describe('kr per year (per="company"), kr per head per year (per="head"), or % of total salary (per="pctOfSalary", 100 or less). Required on create.'),
  per: z.enum(COST_LINE_PERS as unknown as [CostLinePer, ...CostLinePer[]]).optional().describe('Default "company" on create.'),
};

/** "Ny ansettelse"; shared with simulate view company. */
export const companyHireFields = {
  active: z.boolean().describe('true: on, for the model\'s year. false: off; the fields are kept.'),
  year: z.number().int().optional().describe('Leave out, or the model\'s year: a hire of another year is not used.'),
  groupId: z.string().min(1).optional().describe('The delivery group they start in (from get_company_model model.groups): its pay, rate and billable share are used. Required the first time.'),
  count: z.number().min(HIRE_RANGES.count.min).max(HIRE_RANGES.count.max).optional().describe('People, decimals allowed. Required the first time.'),
  fromMonth: z.number().int().min(HIRE_RANGES.fromMonth.min).max(HIRE_RANGES.fromMonth.max).optional().describe('First month at work, 1 = January. Required the first time.'),
  rampMonths: z.number().int().min(HIRE_RANGES.rampMonths.min).max(HIRE_RANGES.rampMonths.max).optional()
    .describe(`Months until they bill as the group, in an even rise from 0. The first time ${DEFAULT_HIRE.rampMonths} (an estimate); 0 = from the first day.`),
  onceEach: z.number().min(HIRE_RANGES.onceEach.min).max(HIRE_RANGES.onceEach.max).optional()
    .describe(`One-time cost per person in the first month (recruiting, equipment, training), kr. The first time ${DEFAULT_HIRE.onceEach} (an estimate).`),
};

export const companyLeversSchema = z.strictObject({
  utilizationPp: z.number().optional().describe(`Delivery groups' billable share, percentage points (${LEVER_RANGES.utilizationPp.min} to ${LEVER_RANGES.utilizationPp.max}; clamped).`),
  ratePct: z.number().optional().describe(`All hourly rates, % (${LEVER_RANGES.ratePct.min} to ${LEVER_RANGES.ratePct.max}; clamped).`),
  salaryPct: z.number().optional().describe(`The groups' fixed salaries, % (${LEVER_RANGES.salaryPct.min} to ${LEVER_RANGES.salaryPct.max}; clamped). Commission pay does not move with it. Your own salary comes from the salary page.`),
  realizationPp: z.number().optional().describe(`All realization, percentage points (${LEVER_RANGES.realizationPp.min} to ${LEVER_RANGES.realizationPp.max}; clamped).`),
});

/** The scenario choice and the client-loss fields; shared with simulate view company. */
export const companyScenarioFields = {
  scenario: z.enum(SCENARIO_KEYS as [CompanyScenarioKey, ...CompanyScenarioKey[]]).optional()
    .describe('A ready scenario ("Hva om", estimates): replaces all levers (each one\'s are in get_company_model scenarios); levers in the same call apply after it. "clientLoss" ("Mister største kunde"): levers 0 and clientLoss on; the others turn it off.'),
  clientLoss: z.strictObject({
    sharePct: pct.optional().describe('Share of the billed hours at the client, %.'),
    months: z.number().int().min(0).max(CLIENT_LOSS_MAX_MONTHS).optional().describe('Months without a new assignment, in this year only.'),
    fromMonth: z.number().int().min(1).max(12).optional().describe('First month without the client, 1 = January.'),
  }).nullable().optional()
    .describe('For scenario "clientLoss", else refused: the billed hours of those months fall (by working days, holiday in July, August and December); fixed pay goes on. All three fields the first time. null removes it.'),
};

/** The company-level money settings: resale, depreciation, net finance and the payout share. */
export const companyMoneyFields = {
  resale: z.strictObject({
    cost: z.number().min(0).max(COMPANY_KR_MAX).optional().describe('What the resold subcontractors cost, kr per year.'),
    markupPct: z.number().min(0).max(RESALE_MARKUP_MAX_PCT).optional().describe('What the client pays on top of that cost, %.'),
  }).nullable().optional()
    .describe(`Subcontractors billed on to clients (videresalg): revenue = cost x (1 + mark-up), the cost is a cost before bonus. A new one starts at mark-up ${DEFAULT_RESALE_MARKUP_PCT}; null removes it. A change drops a fit to the accounts.`),
  depreciation: z.number().min(0).max(COMPANY_KR_MAX).nullable().optional().describe('Depreciation (avskrivninger), kr per year: a cost before bonus. null removes it. A change drops a fit to the accounts.'),
  financeNet: z.number().min(0).max(COMPANY_KR_MAX).nullable().optional().describe('Net finance cost (interest paid less earned), kr per year, after the operating result and before tax. null removes it.'),
  payoutPct: z.number().min(0).max(100).nullable().optional().describe('Share of the result after tax paid out as dividend, %. null removes it (0).'),
};

const cashField = (key: keyof CompanyCashFields) => {
  const { min, max, whole } = CASH_RANGES[key];
  return (whole ? z.number().int() : z.number()).min(min).max(max).nullable().optional();
};
/** "Penger på konto, måned for måned". */
const companyCashShape = z.strictObject({
  opening: cashField('opening'),
  openingYear: z.number().int().min(OPENING_YEAR_RANGE.min).max(OPENING_YEAR_RANGE.max).optional(),
  payDays: cashField('payDays'),
  bufferMonths: cashField('bufferMonths'),
  holidayMonth: cashField('holidayMonth'),
  bonusMonth: cashField('bonusMonth'),
  dividendMonth: cashField('dividendMonth'),
}).nullable().optional().describe('For get_company_model view cash; moves no yearly result. opening: kr in the bank on 1 January of openingYear (omitted: the model\'s year; another year\'s is not used); payDays: from invoice to payment, last year\'s invoices too, so with a later payment lower opening as well; bufferMonths: the goal, in months of costs; the others: the month it is paid. null = the default, for one field or all.');

const pageRange = ([min, max]: readonly [number, number]) => (max === Infinity ? z.number().min(min) : z.number().min(min).max(max));
const guessKey = z.enum(QUICK_GUESS_KEYS as unknown as [QuickGuessKey, ...QuickGuessKey[]]);

const modelSettingsShape = {
  mode: z.enum(['simple', 'advanced']).optional().describe('"advanced" makes the employer-cost page use the company model (Avansert), "simple" the flat overhead (Enkel).'),
  selfGroupId: z.string().min(1).optional().describe('Your group: the id of a delivery group (from get_company_model model.groups). A change counts as a hand edit (quick.edited).'),
  hours: z.strictObject({
    sickPct: pct.optional().describe('Sick leave, % of the hours left after holidays.'),
    internalPct: pct.optional().describe('Internal (non-billable) time, % of the hours left after holidays.'),
    holidayDays: z.number().min(0).max(366).optional().describe('Holiday (ferie) weekdays per year.'),
  }).optional().describe('A change drops a fit to the accounts.'),
  bonus: z.strictObject({
    poolPct: z.number().min(0).max(BONUS_POOL_MAX_PCT).optional().describe('Bonus pool, % of the result before bonus.'),
    includesHolidayPay: z.boolean().optional().describe('The bonus also earns holiday pay.'),
  }).optional(),
  levers: companyLeversSchema.optional().describe('Stored as the page sliders, clamped to their range.'),
  ...companyScenarioFields,
  cash: companyCashShape,
  targetMarginPct: z.number().min(TARGET_MARGIN_RANGE.min).max(TARGET_MARGIN_RANGE.max).nullable().optional()
    .describe(`Target margin on you for the fair salary ("Rimelig lønn"), %. null = the consulting margin before bonus, without resale and depreciation (the default).`),
  self: z.strictObject({
    billablePct: pct.optional().describe('Your own billable share, % of available hours.'),
    hourlyRate: z.number().min(0).max(100_000).optional().describe('Your own list rate, kr/hour.'),
  }).nullable().optional()
    .describe('Your own billable share and rate where they differ from your group. null clears both.'),
  market: z.strictObject({
    styrk: z.enum(STYRK_CODES).describe('STYRK-08 code: 25 all IKT-rådgivere, 2511 system analysts/architects, 2512 software, 2513 web and multimedia, 2514 application programmers, 2519 other developers, 2521 database, 2522 system administrators, 2529 security etc.'),
  }).nullable().optional()
    .describe('Your occupation for the SSB market pay marker ("Marked"). null = the default, 2512.'),
  leave: z.strictObject({
    count: z.number().min(0).max(100_000).optional().describe('FTE on parental leave over the year (they bill nothing and count as heads). 49 weeks is about 1 FTE.'),
    fullPay: z.boolean().optional().describe('true (default): the company pays full salary and gets NAV\'s refund up to 6G, and the holiday pay on it for the first 12 weeks (each leave FTE counts as one parent). false: NAV pays the person and their holiday pay, salary cost 0.'),
  }).nullable().optional().describe('Parental leave (foreldrepermisjon). null removes it. A change counts as a hand edit (quick.edited).'),
  applyLevers: z.boolean().optional().describe('true is "Lagre som utgangspunkt": write the levers (after any given here) into the groups and set them to 0, so the results stay the same. A client loss is never written into them. Counts as a hand edit (quick.edited).'),
  ...companyMoneyFields,
  owners: z.array(z.strictObject({
    name: z.string().max(120),
    pct: z.number().min(0).max(100).describe('Share of this company, %.'),
    kind: z.enum(['person', 'company']),
    holdings: z.array(z.strictObject({ name: z.string().max(120), pct: z.number().min(0).max(100) })).max(MAX_OWNERS).optional()
      .describe('Other companies a company owner holds (sister companies), with its share in each.'),
  })).max(MAX_OWNERS).nullable().optional()
    .describe('Who owns the company, for the dividend split and the ownership tree. Replaces the list; null removes it. Shares above 100 % in total are scaled down. Owner names can identify the employer.'),
  salaryTarget: z.strictObject({
    gross: z.number().min(0).max(COMPANY_KR_MAX).optional().describe('A yearly salary to compare with today\'s.'),
    monthsOnAssignment: z.number().min(0).max(12).nullable().optional().describe('Months on assignment so far this year, for "billed so far"; null clears it.'),
    market: z.array(z.strictObject({ label: z.string().max(120), value: z.number().min(0).max(COMPANY_KR_MAX) })).max(MAX_MARKET_FIGURES).optional()
      .describe('Market figures beside SSB\'s, e.g. a union\'s statistics (replaces the list).'),
  }).nullable().optional()
    .describe('"Your pay next to what you bring in". null removes it.'),
};

const employerCostShape = {
  feriepengesatsPct: pageRange(EMPLOYER_COST_RANGES.feriepengesatsPct).optional()
    .describe('Holiday pay (feriepenger), % of gross. In region "generic": benefits and leave %. Default 12. The budget\'s net income uses it too, so a change is refused while an automatic posting is due or a catch-up question waits: call monthly_work action run (and monthly_work action answer_catch_up) first.'),
  payrollTaxPct: pageRange(EMPLOYER_COST_RANGES.payrollTaxPct).optional().describe('Employer tax (arbeidsgiveravgift), %. Default 14.1.'),
  overheadAnnual: pageRange(EMPLOYER_COST_RANGES.overheadAnnual).optional().describe('Flat overhead (equipment, software, office, insurance), kr per year. Default 90000.'),
  overheadPct: pageRange(EMPLOYER_COST_RANGES.overheadPct).optional().describe('Extra overhead, % of gross. Default 0.'),
  workHoursPerYear: pageRange(BILLING_RANGES.workHoursPerYear).optional().describe('Contracted work hours per year. Default 1950.'),
  utilizationPct: pageRange(BILLING_RANGES.utilizationPct).optional().describe('Billable share of the work hours, %. Default 80.'),
  billableHoursOverride: z.number().positive().nullable().optional().describe('Billable hours per year in place of work hours x utilization. null = derived.'),
  targetMarginPct: pageRange(BILLING_RANGES.targetMarginPct).optional().describe('Target margin, % of revenue. Default 30.'),
  hoursPerDay: pageRange(BILLING_RANGES.hoursPerDay).optional().describe('Hours per day, for the day rate. Default 7.5.'),
  billedHourly: kr.nullable().optional().describe('What the client is billed per hour for the user, kr. null = not known.'),
  solveFor: z.enum(SOLVE_FOR as unknown as [SolveFor, ...SolveFor[]]).optional()
    .describe('What the calculator derives from the other two: "rate" (default), "salary" or "margin". In Enkel a switch first stores the value that was solved for: "rate" in billedHourly, "salary" in salaryOverride, "margin" in targetMarginPct; a value given in the same call wins. In Avansert (companyModel.mode "advanced") it stores nothing.'),
  salaryOverride: kr.nullable().optional().describe('Gross salary per year for this page and the company model in place of the salary page\'s. null = follow the salary page.'),
  restoreDefaults: z.boolean().optional()
    .describe('true = the assumptions card\'s "restore defaults" button: every cost and billing setting (solveFor and billedHourly too) goes back to the default; the salary override stays. Not together with those fields.'),
};

const quickSetupShape = {
  answers: z.strictObject({
    totalFte: z.number().min(0).max(100_000).optional().describe('FTE (årsverk) in the company, everyone included.'),
    nonBilling: z.number().min(0).max(100_000).optional().describe('FTE that never bill: leadership, HR, marketing.'),
    onBench: z.number().min(0).max(100_000).optional().describe('Consultants without a client (the bench), average over the year.'),
    onLeave: z.number().min(0).max(100_000).optional().describe('FTE on parental leave over the year. They come out of the consultants and bill nothing.'),
    leaveFullPay: z.boolean().optional().describe('As leave.fullPay in edit_company_model action update_model_settings (default true).'),
    salaryLow: kr.max(100_000_000).optional().describe('Consultants\' gross salary, low end, kr per year. The model uses the midpoint of low and high.'),
    salaryHigh: kr.max(100_000_000).optional().describe('Consultants\' gross salary, high end, kr per year (not below salaryLow).'),
    rateAverage: kr.max(100_000).optional().describe('Average list rate in the company, kr per hour.'),
    rateYou: kr.max(100_000).optional().describe('Your own list rate, kr per hour.'),
    ownBillablePct: pct.optional().describe('Your billable share of available hours, %.'),
    typicalBillablePct: pct.optional().describe('A typical consultant\'s billable share of available hours, %.'),
    realizationPct: pct.optional().describe('Share of the list price clients really pay, %.'),
    bonusPct: z.number().min(0).max(BONUS_POOL_MAX_PCT).optional().describe('Bonus pool, % of the result before bonus.'),
    officeMode: z.enum(['desks', 'rent']).optional().describe('"desks": office cost = desks x an industry price per desk; "rent": the yearly rent.'),
    desks: z.number().min(0).max(100_000).optional().describe('Number of desks (officeMode "desks"). Missing: one per FTE.'),
    annualRent: kr.max(1_000_000_000).optional().describe('Office rent, kr per year (officeMode "rent").'),
    tripsPerYear: z.number().min(0).max(52).optional().describe('Company trips per year.'),
    resaleSharePct: z.number().min(0).max(QUICK_RESALE_MAX_PCT).optional()
      .describe(`Share of revenue that is resold subcontractors (videresalg), %. Only lowers the accounts' revenue in edit_company_model action calibrate and the accounts check; ignored once the model has a resale cost. The model is unchanged.`),
  }).optional().describe('Every answer is optional: a missing one keeps the stored answer (first setup: an industry default, your rate from the billing settings, the leave in the model).'),
  uncertain: z.array(guessKey).max(QUICK_GUESS_KEYS.length).optional()
    .describe('Answers that are a guess ("usikker"); get_company_model and simulate then give ranges. salary ±10 %, rateAverage ±5 %, ownBillablePct and typicalBillablePct ±5 pp, realizationPct ±3 pp, office ±20 %. Omitted: the stored list.'),
  dontKnow: z.array(guessKey).max(QUICK_GUESS_KEYS.length).optional()
    .describe('Answers the user does not know ("vet ikke"): the industry value even when a number is given, with twice the "uncertain" swing. Omitted: the stored list, without keys answered in this call.'),
  confirmReplace: z.boolean().optional().describe('true: replace groups and cost lines that were changed by hand (quick.edited). Only after the user said yes.'),
};

const calibrateShape = {
  orgnr: z.string().regex(/^\d{9}$/).optional()
    .describe('9-digit organisation number to fetch the newest accounts for (cached 24 h); stored with the fit. It names the user\'s employer: pass it only when the user gave it. Omitted: the accounts stored on the model (get_company_model model.accounts).'),
};

/** The calibration: the accounts from Brønnøysund when orgnr is given, then one write. */
async function calibrate({ orgnr }: { orgnr?: string }) {
  let accounts: CompanyAccounts | undefined;
  if (orgnr !== undefined) {
    if (!isValidOrgnr(orgnr)) return errorResult('orgnr is not a valid organisation number (9 digits with the mod-11 check digit)');
    const lookup = await getBrreg(orgnr);
    if (lookup.kind === 'notFound') return errorResult('Brønnøysund does not know this organisation number');
    if (lookup.kind === 'invalid') return errorResult('orgnr is not a valid organisation number');
    if (lookup.kind === 'noAccounts') {
      return errorResult('no filed annual accounts for this organisation number: sole proprietorships (ENK) file none, and a new company has not filed yet');
    }
    if (lookup.kind === 'unavailable') return errorResult('Brønnøysund could not be reached and nothing is cached; try again later');
    accounts = lookup.accounts;
  }
  return run((blob) => calibrateCompanyFromAccounts(blob, { ctx: companyContext(blob), accounts }));
}

export const companyModelArea: Area = {
  name: 'Selskapsmodell',
  tools: [
    {
      kind: 'read',
      name: 'get_company_model',
      title: 'Company model and employer cost',
      about: 'Company model and employer cost (the employer-cost page): what the user costs, break-even and target hourly rates, the fair salary, and the company model\'s groups, cost lines, results and ranges.',
      purpose: 'company model, employer cost',
      defaultView: 'model',
      views: [
        view({
          name: 'model',
          line: 'the page\'s Avansert mode: role groups, cost lines, hours, bonus and levers (ids for edit_company_model_rows), and its results. '
            + 'summary: your own cost, your share of the overhead, your real cost, break-even rate and utilization, overhead per billable hour, revenue, people cost, bonus, EBIT, margin, estimated tax; breakEvenUtilizationPct: the billable share from which there is a profit. breakEvenMaxUtilizationPct is there only when commission costs more than the hour brings in: the profit ends above it (alone with breakEvenUtilizationPct null = a profit only below it). Both missing or null = no solution. breakEvenUtilization has the same as utilizationPct and maxUtilizationPct; severalRanges = a profit in another range too; this is the nearest. result.groups avgGross is the pay used, for a commission group the worked-out pay (its cost in costParts). '
            + 'scenarios: the operating result (ebit) of each ready scenario and its change against the baseline; scenario: the one that is on (null = levers of your own); every result here is with it, except money.guide, money.pay and accountsMatch. exampleFields = no client loss is set, so its fields are the page\'s start values. '
            + 'vsBaseline: the change against the levers at 0, no client loss and no new hire. forYou: keep and keepPct (what the company keeps on you), fairGross (gross where keepPct = targetMarginPct) and ceilingGross (keep = 0), null with no solution; '
            + 'salarySharePct, companySalarySharePct (lønnsandel); raise (employer cost of +100 000 kr gross and the bonus-pool drop). Your gross is the salary page\'s (or its override), as in get_company_model view employer_cost. '
            + 'model.self: your own share and rate where they differ from your group. quick: the quick setup (answers, uncertain, dontKnow, edited = changed by hand after it), or null. '
            + 'market: SSB table 11418 for model.market.styrk (default 2512): year, median, projected (moved to the model year at 4 % a year); a median for all ages, not your own market pay; null when not loaded yet or the region is not Norway. '
            + 'model.accounts (once fetched): the newest public accounts from Brønnøysund (type SELSKAP or KONSERN; employees are persons; fittedAt and fitMoves after a fit). '
            + 'accountsMatch: the model (levers at 0) against the accounts, mismatch above 10 % of revenue, unknown without them. basis: "accounts" when fitted and still matching, else "guesses". '
            + 'model.resale, depreciation, financeNet, payoutPct, owners, salaryTarget: company-level settings; money: see notes. hire: a new hire that is on (see its notes).',
          args: {},
          run: async () => {
            const { blob } = await getData();
            const summary = derive.companyModelSummary(blob);
            // SSB market pay is Norwegian statistics, so only for region "no", as on the page.
            const code = summary.model.market?.styrk ?? DEFAULT_STYRK;
            const market = (blob.region ?? 'no') === 'no'
              ? derive.companyMarket(code, await getOccupationWage(code), summary.inputs.year)
              : null;
            return jsonResult({ ...summary, market });
          },
          example: {},
        }),
        view({
          name: 'cash',
          line: 'money in the bank, month by month ("Penger på konto"): in, out, balance and what clients owe; lowest balance, buffer goal, change in the year, due dates. With the scenario that is on; baseline is without it. openingOtherYear: an opening for another year, not used. Set its fields with edit_company_model model_settings.cash.',
          args: {},
          run: async () => jsonResult(derive.companyCashSummary((await getData()).blob)),
          example: { view: 'cash' },
        }),
        view({
          name: 'employer_cost',
          line: 'what the user costs the employer (salary, holiday pay, employer tax, pension, overhead), break-even and target hourly rates, the billed rate\'s margin, and the fair salary at the target margin. '
            + 'Follows the saved solve-for mode. Always the Enkel (simple) calculation; in "advanced" mode the page uses the real cost and the model\'s billable hours: get_company_model view model.',
          args: {},
          run: async () => jsonResult(derive.employerCost((await getData()).blob)),
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    {
      kind: 'write',
      name: 'edit_company_model',
      title: 'Change the company model and employer-cost settings',
      about: 'Change the company model and employer-cost settings (the employer-cost page): model settings, cost and billing settings, the quick setup ("Hurtigoppsett") and the fit to the public accounts.',
      purpose: 'model settings, employer cost, quick setup, calibration',
      actions: [
        action({
          name: 'update_model_settings',
          object: 'model_settings',
          line: 'every setting of the model but its groups and cost lines: levers, a ready scenario or client loss, monthly cash, parental leave, owners, salary target and more. Only given fields change, in nested objects too. Try changes first with simulate view company.',
          shape: modelSettingsShape,
          build: (blob, input) => updateCompanySettings(blob, input),
          example: { hours: { sickPct: 5 }, targetMarginPct: 15 },
        }),
        action({
          name: 'update_employer_cost',
          object: 'employer_cost',
          line: 'the employer-cost page\'s cost and billing settings, what the calculator solves for, and the salary override. Only given fields change. Current values: get_settings employerCost.',
          shape: employerCostShape,
          guard: settled,
          build: (blob, input) => updateEmployerCost(blob, input, employerCost(blob, osloMonthKey())),
          example: { overheadAnnual: 60000, utilizationPct: 75 },
        }),
        action({
          name: 'quick_setup',
          object: 'quick_setup',
          mayOmit: true,
          line: 'the page\'s quick setup ("Bruk svarene"): role groups (consultants, bench, leadership/HR/marketing), cost lines and your own share and rate from a few plain answers. Hours, target margin and mode are kept; the levers go to 0. '
            + 'When quick.edited is true (get_company_model), hand edits are replaced: ask the user first, then pass confirmReplace: true.',
          shape: quickSetupShape,
          build: (blob, input) => setupCompanyQuick(blob, input),
          example: { answers: { totalFte: 30, nonBilling: 3, onBench: 2, salaryLow: 650000, salaryHigh: 850000 }, uncertain: ['salary'] },
        }),
        action({
          name: 'calibrate',
          object: 'calibrate',
          mayOmit: true,
          line: 'the accounts card\'s "Gjør modellen lik regnskapet": marks salary and typicalBillablePct as uncertain, then moves those two guesses so the model gives the revenue (less quick.answers.resaleSharePct) and operating result in the public annual accounts (Brønnøysund). '
            + 'A fitted dontKnow answer becomes uncertain. An estimate, not a proof: two unknowns fitted to two numbers always match. Stores model.accounts.fittedAt and fitMoves; a later change of the answers or groups drops them. '
            + 'Refused, nothing saved, with no quick setup, a hand-edited model, accounts not in NOK, or no solution.',
          shape: calibrateShape,
          call: calibrate,
          example: {},
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    {
      kind: 'write',
      name: 'edit_company_model_rows',
      title: 'Change company model groups and cost lines',
      about: 'Change the company model\'s rows: add or change a role group (company_group) or a cost line (company_cost_line), or try a new hire beside them.',
      purpose: 'groups, cost lines, a new hire',
      kinds: [
        recordKind({
          name: 'company_group',
          line: 'a role group (ids in get_company_model model.groups). On create: name, kind, count, avgGross; a delivery group also billablePct and hourlyRate. A delivery group on commission: payType "commission" and commissionPct in place of avgGross.',
          create: companyGroupFields,
          update: { id: z.string().min(1).describe('For update only: the group\'s id (from get_company_model model.groups).'), ...companyGroupFields },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => upsertCompanyGroup(blob, input, companyContext(blob)),
          warn: (input, changes) => (input.create && input.payType === 'commission' && input.avgGross === undefined
            ? `avgGross was not given, so the commission pay as it is now, ${(changes[0].after as CompanyGroup).avgGross} kr a year per FTE, is stored as the resting fixed salary. It is used only if the group goes to fixed pay; send avgGross to change it.`
            : undefined),
          example: { create: { name: 'Juniors', kind: 'delivery', count: 5, avgGross: 600000, billablePct: 80, hourlyRate: 1000 }, update: { id: 'cg2', count: 4 } },
        }),
        recordKind({
          name: 'company_cost_line',
          line: 'a cost line (ids in get_company_model model.costs); cost lines plus the support groups make the overhead pool. On create: label and amount.',
          create: companyCostLineFields,
          update: { id: z.string().min(1).describe('For update only: the cost line\'s id (from get_company_model model.costs).'), ...companyCostLineFields },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => upsertCompanyCostLine(blob, input),
          example: { create: { label: 'Software', amount: 150000, per: 'company' }, update: { id: 'cc1', amount: 1600000 } },
        }),
      ],
      actions: [
        action({
          name: 'set_new_hire',
          object: 'company_hire',
          line: '"Ny ansettelse" in "Hva om": what new people cost before they pay off, on top of the groups, which do not change (people who work there already: change the group\'s count). Goes with any scenario. The result is in get_company_model hire; try one without saving in simulate view company.',
          shape: companyHireFields,
          build: (blob, input) => setCompanyHire(blob, input),
          example: { active: true, groupId: 'cg2', count: 1, fromMonth: 9 },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'company_group',
      line: 'a role group; if it was your group, your group moves to the first delivery group.',
      keys: { id: recordId },
      build: (blob, keys) => deleteCompanyGroup(blob, keys),
      example: { id: 'cg3' },
    }),
    deleteKind({
      name: 'company_cost_line',
      line: 'a cost line of the company model.',
      keys: { id: recordId },
      build: (blob, keys) => deleteCompanyCostLine(blob, keys),
      example: { id: 'cc2' },
    }),
  ],
};
