// Bolig: the mortgage the user has, the planned loan, the borrowing checks, the
// housing mode, the sale, the co-owners and the BSU mark; the residence history
// and the second-home scenarios. Thin wrappers over mcp/derive.ts,
// mcp/mutations.ts and mcp/restMutations.ts.

import { z } from 'zod';
import type { ExportPayload, HousingMode, PropertyType, DwellingType } from '../../src/context/FinanceContext';
import { DEFAULT_BOLIG_ASSUMPTIONS, HOME_USE_MAX, HOME_USE_VALUES, type SecondHomeStrategy } from '../../src/lib/secondHome';
import { osloMonthKey } from '../../src/lib/date';
import { makeId } from '../../src/lib/savingsMigration';
import { computeEquityBreakdown, sumSavings } from '../../src/lib/equity';
import { creditFrameBreakdown } from '../../src/lib/debt';
import { currentResidence, sortResidences } from '../../src/lib/property';
import { getData, getPolicyRate } from '../client';
import * as derive from '../derive';
import { jsonResult } from '../util';
import { run, runReport } from '../tools/write';
import { assertPostingsSettled, MORTGAGE_POSTING_FIELDS, mortgagePostingFields } from '../monthlyWork';
import {
  HOUSING_MODES, updateCurrentMortgage, updateLoan, setCapacityOverrides, setHousingMode, updateTransition, setCoOwners, setBsuUsed,
} from '../mutations';
import {
  PROPERTY_TYPES, DWELLING_TYPES, SECOND_HOME_STRATEGIES,
  addResidence, updateResidence, deleteResidence, completeMove, addSecondHomeScenario, updateSecondHomeScenario, deleteSecondHomeScenario, updateBorrowingCheck, refinancingNote,
} from '../restMutations';
import { action, deleteKind, fieldsOf, recordId, recordKind, view, type Area } from './types';

const kr = z.number().min(0);
const yearMonth = z.string().regex(/^\d{4}-\d{2}$/);
const month12 = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const propertyTypeEnum = z.enum(PROPERTY_TYPES as unknown as [PropertyType, ...PropertyType[]]);
const dwellingTypeEnum = z.enum(DWELLING_TYPES as unknown as [DwellingType, ...DwellingType[]]);
const strategyEnum = z.enum(SECOND_HOME_STRATEGIES as unknown as [SecondHomeStrategy, ...SecondHomeStrategy[]]);

/** The borrowing check's inputs as stored, and the figures the panel uses (an override, else the app's own figure). */
function borrowingCheck(blob: ExportPayload, monthKey: string) {
  const stored = { ...DEFAULT_BOLIG_ASSUMPTIONS, ...blob.boligAssumptions };
  const liquid = sumSavings(blob.assets) + blob.assets.bufferAccount + computeEquityBreakdown(blob.assets, monthKey).netInvestment;
  return {
    stored,
    inUse: {
      baseSalary: stored.baseSalaryOverride ?? Math.round(derive.grossAnnualIncome(blob, monthKey)),
      bonusAnnual: stored.bonusAnnual,
      includeBonus: stored.includeBonus,
      rentFactorPct: stored.rentFactorPct,
      creditFrames: stored.creditFramesOverride ?? Math.round(creditFrameBreakdown(blob.debts ?? []).creditFrameTotal),
      liquidAssets: stored.liquidOverride ?? Math.round(liquid),
    },
  };
}

/** Refused while a posting waits, so the refusal can say what to do; never a reason to run the monthly work first. */
const waitsHelp = 'refused only while a monthly posting is due or a catch-up question waits (the refusal says so); otherwise it saves at once';

const residenceFields = {
  address: z.string().max(300).optional().describe('Street address. Required on create.'),
  propertyType: propertyTypeEnum.optional().describe('Eierform. Default "selveier" on create.'),
  dwellingType: dwellingTypeEnum.optional().describe('Boligtype. Default "leilighet" on create.'),
  rooms: kr.nullable().optional(),
  sizeSqm: kr.nullable().optional().describe('m² (BRA or primærrom).'),
  postalCode: z.string().max(20).nullable().optional().describe('Postnummer; gives the SSB value estimate its kommune.'),
  purchasePrice: kr.nullable().optional().describe('Kjøpesum, kr.'),
  purchaseCosts: kr.nullable().optional().describe('Omkostninger (dokumentavgift, tinglysing), kr.'),
  jointDebtShare: kr.nullable().optional().describe('Fellesgjeld at purchase, kr (borettslag, aksjeleilighet).'),
  moveInDate: z.string().max(20).nullable().optional().describe('Move-in, YYYY-MM or YYYY-MM-DD.'),
  moveOutDate: z.string().max(20).nullable().optional().describe('Move-out, YYYY-MM or YYYY-MM-DD; null or "" = the current home. Cleared on update, it also drops the sale price.'),
  salePrice: kr.nullable().optional().describe('Kr; needs a move-out date, given here or already stored.'),
  notes: z.string().max(1000).nullable().optional(),
};

const pctHelp = (what: string) => `${what}, %.`;
const scenarioFields = {
  name: z.string().max(200).optional().describe('Default «Scenario n» on create.'),
  strategy: strategyEnum.optional().describe('"rent" = buy to let; "brrr" = buy, renovate, refinance, rent.'),
  committed: z.boolean().optional().describe('true = counted as owned, so its loan stacks into the next scenario\'s borrowing room.'),
  purchasePrice: kr.optional(),
  dokumentavgiftPct: kr.optional().describe(pctHelp('Dokumentavgift')),
  tinglysingsgebyr: kr.optional(),
  otherPurchaseCosts: kr.optional(),
  equityShare: z.number().optional().describe('Equity as a share of the price, 0-1 (0.25 = 25 %); clamped.'),
  mortgageRatePct: kr.optional().describe('Default on create: the policy rate + 2 points (when known).'),
  termYears: kr.optional(),
  loanType: z.enum(['annuity', 'serial']).optional().describe('"serial" = the same principal every month, so the payment falls. Never set = annuity.'),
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
  annualAppreciationPct: z.number().optional().describe('Yearly price change, % (may be negative). Default on create: the house growth assumption.'),
  saleAgentFeePct: kr.optional(),
  documentedImprovements: kr.optional(),
  marginalWealthTaxPct: kr.optional().describe('The user\'s own marginal wealth-tax rate, %. Giving it sets wealthTaxFromBalances false.'),
  wealthTaxFromBalances: z.boolean().optional().describe('true = wealth tax worked out from the household\'s balances (a married user: jointly). Default true on create; a stored scenario without it uses marginalWealthTaxPct.'),
  homeUse: z.enum(HOME_USE_VALUES.homeUse).optional().describe('"let" = only let out (never set = this); "own" = the user\'s permanent home, partly or at times let (not a commuter home); "holiday" = the user\'s own holiday home. Decides how rent, wealth and a sale are taxed.'),
  letTerm: z.enum(HOME_USE_VALUES.letTerm).optional().describe('homeUse own: each tenancy is "long" (30 days or more; default) or "short".'),
  letScope: z.enum(HOME_USE_VALUES.letScope).optional().describe('homeUse own: "part" of the home is let (default), or the "whole" home while the user is away.'),
  ownSharePct: kr.max(HOME_USE_MAX.ownSharePct).optional().describe('homeUse own, letScope part: the part the user lives in, % of the home\'s rental value. Default 50.'),
  letMonths: kr.max(HOME_USE_MAX.letMonths).optional().describe('homeUse own or holiday: months a year it is let; monthlyRent counts for these. Default 12, or 2 for the whole or a holiday home; those let 12 months have their rent taxed as only let.'),
  livedMonths: kr.max(HOME_USE_MAX.livedMonths).nullable().optional().describe('homeUse let or own: months the user lives there in the last 24 before the sale. Default 24 for own, less the months the whole home is let; 0 for let. null = the default.'),
  holidayYears: kr.max(HOME_USE_MAX.holidayYears).optional().describe('homeUse holiday: years of own use in the last 8 before the sale. Default 8, or the years owned.'),
};

export const housingArea: Area = {
  name: 'Bolig',
  tools: [
    {
      kind: 'read',
      name: 'get_housing',
      title: 'Mortgage, borrowing capacity and residences',
      about: 'Housing (Bolig): the mortgage, the borrowing capacity for a purchase with the second-home scenarios\' results, and the residence history with the scenarios\' inputs and the borrowing check.',
      purpose: 'mortgage, borrowing capacity, residences',
      defaultView: 'home',
      views: [
        view({
          name: 'mortgage',
          line: 'the mortgage the housing mode follows: loanKind "current" is a homeowner\'s real mortgage, "planned" the loan for a purchase (first-buyer, transitioning). Balance, rate, term, payment, remaining interest and yearly amortization; for homeowners also the payoff timeline, loan-to-value and purchase vs value. '
            + 'termYears, remainingMonths, remainingTerm and timeline are the contract term. A homeowner\'s amortization, remaining interest and payoffMonth include the extra paydown from the savings plan; planPaydown (only when there is one) has the monthly amount, the months it saves, the remaining months and term with it, and the contract payoff month. '
            + 'Also the paydown vs plan from recorded snapshots, and ownership (the user\'s share, coOwners with ids, activeCoOwners). When transitioning, `current` is the loan still owed on the home being sold and `planned` the purchase loan (both null in the other modes); '
            + 'sale (transitioning only, else null) has the sale and bridge-loan settings (edit_mortgage action update_transition) with the agent cost, net proceeds, your part and the bridge cost. currentLoan has the stored current-loan fields (account name, original amount, balance date, start month, fee, loanType when set, and rateHistory: earlier rates with the last month each applied, when recorded) or null. In a year the rate changed, the tax deduction in status counts each month at its own rate. In the year the loan is new (its start month or a completed move is this year) currentLoan has priorLoanInterest too: the deductible interest on the loan before it, after a move or a refinancing, counted in the tax deduction (null = not known, so only the new loan counts, from its start month). '
            + 'loanType "serial" at the top = a serial loan: monthlyPayment is the next one and falls every month; absent = annuity.',
          args: {},
          run: async () => jsonResult(derive.mortgage((await getData()).blob)),
          example: {},
        }),
        view({
          name: 'home',
          line: 'the borrowing capacity for a purchase, as the Bolig page\'s calculator (5x income and 15 % equity rules, stress test, the planned loan\'s rate and term), from live data with the user\'s overrides (borrowingCapacity.overrides, null = derived; edit_mortgage action set_capacity_overrides). '
            + 'Existing debt here is non-mortgage debt only: it sizes a purchase that replaces the current home; room to borrow on top of the current mortgage is get_overview debt.debtToIncome.borrowingHeadroom. '
            + 'Also housingMode, the planned purchase, and the second-home and rental scenarios\' results with their portfolio aggregate. Each scenario has tax: the yearly tax on the rent after interest, the wealth tax and the tax on the sale, each with the rule used (negative = tax saved by a deductible loss).',
          args: {},
          run: async () => jsonResult(derive.housing((await getData()).blob)),
          example: {},
        }),
        view({
          name: 'residences',
          line: 'every residence with its id (newest move-in first; `current` marks the current home), every second-home scenario with its id and all its inputs, and the borrowing check («Reell låneevne»): `stored` (null overrides follow the app\'s own figure) and `inUse` (the figures the check uses).',
          args: {},
          run: async () => {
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
          },
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_mortgage',
      title: 'Change the mortgage, loan checks, housing mode, sale, co-owners and BSU mark',
      about: 'Change housing and the mortgage (Bolig): the current mortgage (rate, balance, term), the planned purchase loan, the borrowing checks, the housing mode, the sale and bridge-loan costs, the co-owners of the home, and the BSU used mark.',
      purpose: 'mortgage, loan checks, mode, sale, co-owners, BSU mark',
      actions: [
        action({
          name: 'update_mortgage',
          object: 'current_mortgage',
          line: 'change the mortgage the user already has (the homeowner slice; while transitioning, the current home\'s loan until the sale). Only given fields change. '
            + `rente, rateHistory, balance and balanceAsOf are ${waitsHelp}. The planned purchase loan is action update_loan_check.`,
          shape: {
            rente: z.number().min(0).optional().describe('Nominal interest rate %, today\'s.'),
            renteFrom: month12.optional().describe("With rente: the month 'YYYY-MM' the new rate applies from, this month or earlier. The old rate is kept in rateHistory for the months before. Leave out only to correct a wrong rate."),
            rateHistory: z.array(z.strictObject({
              ratePct: z.number().min(0).describe('Nominal rate %.'),
              until: month12.describe("Last month it applied 'YYYY-MM', before this month."),
            })).max(600).optional().describe('The whole list of earlier rates (get_housing view mortgage currentLoan.rateHistory; absent = none). It replaces the stored list; [] clears it. Not with renteFrom.'),
            loanType: z.enum(['annuity', 'serial']).optional().describe('"annuity" (the same payment every month) or "serial" (serielån: the same principal every month, so the payment falls; a monthly posting of an extra payment shortens the term). Never set = annuity. From serial to annuity, a fixed expense that followed the loan gets the new monthly payment as a fixed amount: tell the user.'),
            termingebyr: kr.optional().describe('Fee per instalment in kr.'),
            startDate: month12.optional().describe("Loan start month 'YYYY-MM'. Interest counts from the month after it. This year for a refinanced loan: the interest before it then needs priorLoanInterest; the result says what the old terms give."),
            balance: kr.optional().describe('Remaining balance (restgjeld) in kr. Written to assets.houseDebt, the one stored mortgage balance, and dated to this month.'),
            balanceAsOf: month12.optional().describe("The month the balance is from 'YYYY-MM' (the page's \"balance as of\"); it wins over the date balance sets."),
            termYears: z.number().int().min(0).max(50).optional().describe('Remaining term, whole years, counted from this month. Requires termMonths.'),
            termMonths: z.number().int().min(0).max(11).optional().describe('Remaining term, extra months 0-11. Requires termYears.'),
            originalLoanAmount: kr.optional().describe('The amount first borrowed, kr (the page\'s "original loan amount").'),
            priorLoanInterest: kr.nullable().optional().describe('Only in the year the loan is new (startDate this year, or a completed move): the interest the user can deduct this year on the loan before it, in the old home or refinanced, kr (their own part, or the part they deduct of both spouses\'). 0 = there was no loan. null = not known.'),
            accountLabel: z.string().max(200).optional().describe('The bank account name of the loan, e.g. "Boliglån ung". "" removes it.'),
          },
          call: (input) => {
            let note: string | undefined;
            return run((blob) => {
              const month = osloMonthKey();
              assertPostingsSettled(blob, input, mortgagePostingFields(blob), 'any', month);
              note = refinancingNote(blob, input, month);
              return updateCurrentMortgage(blob, input, month);
            }, () => note);
          },
          example: { termingebyr: 65 },
        }),
        action({
          name: 'update_loan_check',
          object: 'loan_check',
          line: 'change the planned-loan calculator inputs used in the first-buyer and buy-and-sell modes (the loan slice). Only given fields change. Not the mortgage the user has (action update_mortgage).',
          shape: {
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
            loanType: z.enum(['annuity', 'serial']).optional().describe('"annuity" or "serial" (serielån). Never set = annuity.'),
            gyldigTil: yearMonth.optional().describe("Financing certificate valid until 'YYYY-MM'."),
          },
          build: (blob, input) => updateLoan(blob, input),
          example: { egenkapital: 650000, nedbetalingstid: 25 },
        }),
        action({
          name: 'update_borrowing_check',
          object: 'borrowing_check',
          line: 'change the second-home panel\'s borrowing check («Reell låneevne»), shared by every scenario. Only given fields change; null on an override follows the app\'s own figure again (gross income, the debts\' credit limits, liquid savings).',
          shape: {
            baseSalaryOverride: kr.nullable().optional().describe('Gross base salary, kr per year. null = the app\'s own figure.'),
            bonusAnnual: kr.optional().describe('Bonus, kr per year.'),
            includeBonus: z.boolean().optional().describe('Count the bonus as income.'),
            rentFactorPct: z.number().min(0).max(100).optional().describe('Share of the gross rent the bank counts as income, %.'),
            creditFramesOverride: kr.nullable().optional().describe('Granted credit frames, kr (counted in full). null = the app\'s own figure.'),
            liquidOverride: kr.nullable().optional().describe('Liquid assets for the cash need, kr. null = the app\'s own figure.'),
          },
          build: (blob, input) => updateBorrowingCheck(blob, input),
          example: { rentFactorPct: 75 },
        }),
        action({
          name: 'set_capacity_overrides',
          object: 'capacity_overrides',
          line: 'set your own figures for the Bolig page\'s borrowing capacity (Låneevne) in place of the derived ones: a number overrides, null follows the data again. Only given fields change. The values in use: get_housing view home borrowingCapacity.inputs.',
          shape: {
            arslonn: kr.nullable().optional().describe('Gross yearly income, kr. null = from the salary data.'),
            gjeld: kr.nullable().optional().describe('Existing debt as the bank counts it, kr. null = the debts\' full credit frames.'),
            egenkapital: kr.nullable().optional().describe('Equity, kr. null = BSU + savings + buffer + net portfolio.'),
          },
          build: (blob, input) => setCapacityOverrides(blob, input),
          example: { egenkapital: 750000 },
        }),
        action({
          name: 'set_mode',
          object: 'housing_mode',
          line: 'set the saved housing situation, which the whole app uses: the Bolig page opens in it, and the budget, assets, forecast and loan paydown follow it. An owner mode dates an undated mortgage balance to this month; the balance and every other field stay. In first_buyer no mortgage paydown posts. '
            + `A mode change is ${waitsHelp}. The current mode: get_housing view home housingMode.`,
          shape: {
            mode: z.enum(HOUSING_MODES as unknown as [HousingMode, ...HousingMode[]])
              .describe('"first_buyer" (no home yet; plan a purchase), "homeowner" (owns a home with a mortgage), "transitioning" (selling the current home and buying the next).'),
          },
          build: (blob, input) => {
            const month = osloMonthKey();
            if ((blob.housingMode ?? 'first_buyer') !== input.mode) assertPostingsSettled(blob, { housingMode: input.mode }, ['housingMode'], 'any', month);
            return setHousingMode(blob, input, month);
          },
          example: { mode: 'transitioning' },
        }),
        action({
          name: 'update_transition',
          object: 'transition',
          line: 'change the transitioning mode\'s inputs: the costs of selling the current home, the bridge loan between buying and selling, and your share of the next home. Only given fields change. '
            + 'The current home\'s value is edit_assets action update_balances houseValue, its loan action update_mortgage, the next home\'s price and loan action update_loan_check. Results: get_housing view mortgage sale.',
          shape: {
            agentFeePercent: z.number().min(0).optional().describe('Estate agent fee, % of the sale price.'),
            documentFee: kr.optional().describe('Fixed sale costs (takst, marketing and the like), kr.'),
            otherSaleCosts: kr.optional().describe('Other sale costs, kr.'),
            bridgeMonths: z.number().int().min(0).optional().describe('Months the bridge loan runs (both homes owned).'),
            bridgeLoanRate: z.number().min(0).optional().describe('Bridge loan interest rate %.'),
            nextHomeOwnershipPct: z.number().min(0).max(100).optional().describe('Your share of the next home, % (0-100). Default 100.'),
          },
          build: (blob, input) => updateTransition(blob, input),
          example: { documentFee: 25000 },
        }),
        action({
          name: 'set_co_owners',
          object: 'co_owners',
          line: 'replace the whole list of other owners of the current home ([] removes them all). Read get_housing view mortgage ownership.coOwners (not activeCoOwners) and pass every row back with its id: a row left out is deleted from the stored history too. '
            + 'houseValue and houseDebt stay the whole property and loan; your share is 100 % minus the co-owners active that month.',
          shape: {
            coOwners: z.array(z.strictObject({
              id: z.string().min(1).optional().describe('Keep the existing id when editing a row; leave out for a new one.'),
              name: z.string().describe("Free text, e.g. 'Samboer'."),
              ownershipPct: z.number().min(0).max(100).describe('Their share of the property, %.'),
              debtSharePct: z.number().min(0).max(100).optional().describe('Their share of the joint loan as in the tax return, %. Leave out = same as ownershipPct.'),
              spouse: z.literal(true).optional().describe('true = the user\'s spouse: their part of the loan then counts in the couple\'s interest that edit_settings action set_profile interestSharePct splits. Leave out for anyone else.'),
              since: yearMonth.optional().describe("First month as co-owner 'YYYY-MM'. Leave out on a new row = the current home's move-in month."),
              until: yearMonth.optional().describe("Last month as co-owner 'YYYY-MM' (for example after selling their share)."),
            })).describe('The whole list.'),
          },
          build: (blob, input) => setCoOwners(blob, input),
          warn: (blob) => derive.interestShareWarning(blob),
          example: { coOwners: [{ name: 'Sibling', ownershipPct: 25, since: '2021-01' }] },
        }),
        action({
          name: 'set_bsu_used',
          object: 'bsu_used',
          line: 'used true marks the BSU used (withdrawn for a home purchase), as the asset page does: the balance is set to 0, the account closed, and no BSU tax deduction, transfer or goal uses it. used false undoes the mark; the balance stays 0 (edit_assets action update_balances bsu). '
            + `A change is ${waitsHelp}.`,
          shape: { used: z.boolean().describe('true = the BSU is used.') },
          build: (blob, input) => {
            if (Boolean(blob.assets.bsuUsed) !== input.used) assertPostingsSettled(blob, { bsuUsed: input.used }, ['bsuUsed'], 'any', osloMonthKey());
            return setBsuUsed(blob, input);
          },
          example: { used: true },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_residences',
      title: 'Change residences and second-home scenarios',
      about: 'Change homes (Bolig): the residence history (address, purchase, move-in and move-out, sale), a completed move to a new home, and second-home (rental) scenarios.',
      purpose: 'residences, completed move, second-home scenarios',
      kinds: [
        recordKind({
          name: 'residence',
          line: 'a home in the residence history, as the Bolig page\'s residence editor (ids in get_housing view residences). On create: address. The home with no move-out date is the current home (its purchase price and date drive the value-vs-purchase figures). '
            + 'null clears an optional field.',
          create: { ...residenceFields, address: z.string().min(1).max(300).describe('Street address. Required on create.') },
          update: { id: z.string().min(1).describe('For update only: the residence\'s id (from get_housing view residences).'), ...residenceFields },
          newId: () => makeId('res'),
          build: (blob, input) => {
            if (!input.create) return updateResidence(blob, fieldsOf(input));
            const { id, ...fields } = fieldsOf(input);
            return addResidence(blob, fields, id);
          },
          example: { create: { address: 'Parkveien 12', moveInDate: '2014-08', moveOutDate: '2019-12' }, update: { id: 'r1', rooms: 3 } },
        }),
        recordKind({
          name: 'second_home_scenario',
          line: 'a second-home (rental) scenario (ids in get_housing view residences; results in get_housing view home). Create works as «Nytt scenario»: the default inputs, and the given fields override them.',
          create: scenarioFields,
          update: { id: z.string().min(1).describe('For update only: the scenario\'s id (from get_housing view residences).'), ...scenarioFields },
          newId: () => makeId('sh'),
          // Only the create's default rate needs it, and the app loads it only in Norway.
          prepare: (input) => (input.create && input.mortgageRatePct === undefined
            ? getData().then((d) => ((d.blob.region ?? 'no') === 'no' ? getPolicyRate() : null), () => null)
            : Promise.resolve(null)),
          build: (blob, input, policyRate) => {
            if (!input.create) return updateSecondHomeScenario(blob, fieldsOf(input));
            const { id, ...fields } = fieldsOf(input);
            return addSecondHomeScenario(blob, fields, (policyRate as number | null | undefined) ?? null, id);
          },
          example: { create: { name: 'Cabin let', purchasePrice: 2400000, monthlyRent: 11000 }, update: { id: 'sh1', vacancyPct: 8 } },
        }),
      ],
      actions: [
        action({
          name: 'complete_move',
          object: 'move',
          line: 'finish a sale and purchase, as the page\'s «Fullfør flyttingen» (mode "transitioning" only, so a repeat is refused). It ends the sold home in the history, makes the new home the current one (an open home with the same address is used, not added again), '
            + 'and moves the home value, mortgage balance, loan terms (from the planned loan) and co-owners to the new home, then sets the mode "homeowner". The user\'s share of the new home is edit_mortgage action update_transition nextHomeOwnershipPct; not set means 100 %, which ends every co-owner. Savings, other fixed expenses and past months stay; an expense that followed the old serial loan (followsLoan) gets the new loan\'s payment. '
            + 'The result has netWorth before and after, and savingsAdjustment: the kr the user should add to savings (negative = take out), before bridge loan and purchase costs; null without a sale price. Tell the user; it is not written. priorLoanInterest is the interest on the old loan this year that was stored for the tax deduction (null = not known: ask the user for it). A warning says when the spouse must be marked as co-owner again. '
            + `Tell the user what it changes and get a yes first. It is ${waitsHelp}.`,
          shape: {
            soldId: z.string().min(1).optional().describe('The home being sold (id from get_housing view residences). Required unless exactly one home has no move-out date.'),
            moveOutDate: z.string().max(20).describe('Move-out from the sold home, YYYY-MM or YYYY-MM-DD, not after this month. For a sale already in the history: its stored date.'),
            salePrice: kr.nullable().describe('What the whole home was sold for, kr. null = unknown; do not pass the estimate.'),
            address: z.string().min(1).max(300).describe('Street address of the new home.'),
            moveInDate: z.string().max(20).optional().describe('Takeover of the new home, YYYY-MM or YYYY-MM-DD, not after this month. Default moveOutDate.'),
            purchasePrice: z.number().positive().describe('Price of the whole new home, kr; also its value from now.'),
            loanAmount: kr.describe('The whole new mortgage, kr (0 = none).'),
            priorLoanInterest: kr.optional().describe('What the user can deduct of this year\'s interest on the loan before the new one, kr. Leave out: the app works it out from January to the move-out month.'),
          },
          call: (input) => runReport((blob) => {
            const month = osloMonthKey();
            assertPostingsSettled(blob, { houseDebt: input.loanAmount }, MORTGAGE_POSTING_FIELDS, 'any', month);
            return completeMove(blob, input, month);
          }),
          example: { moveOutDate: '2026-11-30', salePrice: 4150000, address: 'Bjørkeveien 8', purchasePrice: 5300000, loanAmount: 3400000 },
        }),
      ],
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
  ],
  deletes: [
    deleteKind({
      name: 'residence',
      line: 'a home in the residence history.',
      keys: { id: recordId },
      build: (blob, keys) => deleteResidence(blob, keys),
      example: { id: 'r1' },
    }),
    deleteKind({
      name: 'second_home_scenario',
      line: 'a second-home scenario.',
      keys: { id: recordId },
      build: (blob, keys) => deleteSecondHomeScenario(blob, keys),
      example: { id: 'sh1' },
    }),
  ],
};
