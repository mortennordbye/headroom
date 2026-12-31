// Pensjon: the pension estimate, and what the Pension page can edit (one
// action, so its fields sit at the top, no action field). Thin wrappers over
// mcp/derive.ts and mcp/mutations.ts.

import { z } from 'zod';
import { osloMonthKey } from '../../src/lib/date';
import { latestInflationPct, DEFAULT_INFLATION_PCT } from '../../src/lib/inflation';
import { getData, getInflation } from '../client';
import { pensionSummary } from '../derive';
import { assertPensionPostingsSettled } from '../monthlyWork';
import { PENSION_NUMBER_RANGES, type PensionNumberKey, updatePension } from '../mutations';
import { FOREIGN_PENSION_RANGES, MAX_FOREIGN_PENSIONS, readForeignPensions } from '../../src/lib/foreignPension';
import { jsonResult } from '../util';
import { singleTool, view, type Area } from './types';

const kr = z.number().min(0);
const foreignRange = (key: keyof typeof FOREIGN_PENSION_RANGES) => z.number().min(FOREIGN_PENSION_RANGES[key][0]).max(FOREIGN_PENSION_RANGES[key][1]);
const pensionRange = (key: PensionNumberKey) => z.number().min(PENSION_NUMBER_RANGES[key][0]).max(PENSION_NUMBER_RANGES[key][1]);

export const pensionArea: Area = {
  name: 'Pensjon',
  tools: [
    {
      kind: 'read',
      name: 'get_pension',
      title: 'Pension',
      about: 'Pension (Pensjon): OTP, IPS and PKB balances and contributions, the projection to retirement, and the retirement income (folketrygd, AFP, OTP, IPS) gross and after tax, with the replacement rate. Reads the latest CPI change from SSB.',
      purpose: 'pension estimate',
      views: [
        view({
          name: 'pension',
          line: 'pkbBalance is the pensjonskapitalbevis, counted in balanceNow and grown with the OTP pot; pkbHoldings lists its imported positions as of `importedAt` (the last broker import, not live prices) or is null. '
            + 'All retirement income (retirementIncomeAnnual, netPensionMonthly, replacementRatePct) is in today\'s kroner, as the Pension page shows it: OTP/IPS payouts are discounted by the current CPI rate, folketrygd and AFP are at today\'s G; inTodaysKroner repeats them. Balances and the projection are nominal. '
            + 'settings holds every stored pension field (what edit_pension changes). folketrygd gives the NAV beholdning used (stored or estimated), the estimate the page offers, and the delingstall. '
            + 'otpBase is the pay this year\'s OTP is taken on; otpJobsWithoutLastYear lists the job ids that use this year\'s pay although otpUsesLastYearPay is on. '
            + 'autoPost gives each auto-post switch, what it posts a month, the last posted month and why it cannot be switched on (blockedReason). balanceHistory lists the recorded OTP/IPS/PKB balances per month. '
            + 'settings.foreignPensions (only when there are any) is pension from abroad: accounts count in the balances and the projection. foreignPayouts gives what each row pays a year; only status paid counts in retirementIncomeAnnual; later = starts after the retirement age, ended = the last payment is before it (paid until endAge), so annual is 0. notPension = its payout gives no trygdeavgift.',
          args: {},
          run: async () => {
            const { blob } = await getData();
            // Same CPI rate the app uses; it only loads CPI for Norway, else the default.
            const inflationPct = (blob.region ?? 'no') === 'no' ? latestInflationPct(await getInflation()) : DEFAULT_INFLATION_PCT;
            return jsonResult(pensionSummary(blob, undefined, inflationPct));
          },
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    singleTool({
      kind: 'single',
      name: 'edit_pension',
      title: 'Change the pension settings',
      about: 'Change pension (Pensjon): OTP, IPS and PKB balances, the OTP rates and what pay the OTP counts, the IPS contribution, the auto-posts, pension from abroad (401(k), IRA, foreign state pension), folketrygd, AFP, payout years, birth year and retirement age, as the Pension page edits them. '
        + 'Only given fields change; ranges are the page\'s own. The current values are in get_pension settings. foreignPensions replaces the whole list: a row left out is deleted, and the result warns which.',
      purpose: 'pension settings',
      notes: 'Rates are percent (5 = 5 %). A change to the OTP rates or to which pay the OTP counts applies from the next unposted month. For the rates, bonuses, overtime, on-call and the job link, bonus and overtime OTP already posted is neither posted again nor held back. '
        + 'otpUsesLastYearPay moves bonuses and overtime to the base of the year after they are paid, so a switch in the middle of a year can count one in two years or in none; full years after it are right. '
        + 'An auto-post switched on starts this month (the first contribution posts next month; months it was off are not caught up) and is refused when there is nothing to post (get_pension autoPost); switched off, the balances stay. '
        + 'Order in one call: plain fields (rates included), then the OTP base, then the auto-posts, so a new IPS contribution and ipsAutoPost can go together. '
        + 'otpAutoPost, ipsAutoPost, otpIncludesBonuses, otpIncludesOvertime, otpIncludesOnCall, otpUsesLastYearPay, otpJobId, otpEmployerPct, otpEmployeePct and restoreAssumptionDefaults are refused only while a monthly posting is due or a pension catch-up question waits (the refusal says so); balances, ages, folketrygd and the other fields always save.',
      shape: {
        otpBalance: z.number().optional().describe('OTP (employer pension) balance today, kr.'),
        pkbBalance: kr.optional().describe('Pensjonskapitalbevis (paid-up OTP from earlier jobs), kr.'),
        otpEmployerPct: pensionRange('otpEmployerPct').optional().describe('Employer OTP rate, % of pay (0-10). Default 5.'),
        otpEmployeePct: pensionRange('otpEmployeePct').optional().describe('Your own OTP top-up, % of pay (0-5). Default 0.'),
        otpGrowthRate: pensionRange('otpGrowthRate').optional().describe('Expected yearly OTP return, % (0-12). Default 5.'),
        otpIncludesBonuses: z.boolean().optional().describe('The scheme counts bonuses in the OTP base.'),
        otpIncludesOvertime: z.boolean().optional().describe('The scheme counts overtime in the OTP base.'),
        otpIncludesOnCall: z.boolean().optional().describe('The scheme counts on-call pay in the OTP base. Default true.'),
        otpUsesLastYearPay: z.boolean().optional()
          .describe('The plan takes the contribution on last year\'s pay instead of this year\'s. A job without pay in every month of last year uses this year\'s (get_pension otpJobsWithoutLastYear). Default false.'),
        otpJobId: z.string().min(1).nullable().optional()
          .describe('The job whose employer runs the scheme: only its bonuses and overtime count; fixed pay and on-call from every job still do. Job id from get_income view summary jobs. null = every job.'),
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
          .describe('Birth year, 0 = unset. Refused when the profile has a birth date: then change it with edit_settings action set_profile.'),
        retirementAge: pensionRange('retirementAge').int().optional().describe('Retirement age (62-75). Default 67.'),
        foreignPensions: z.array(z.strictObject({
          id: z.string().min(1).optional().describe('Keep the id of an existing row (get_pension settings.foreignPensions); leave out for a new one.'),
          name: z.string().min(1),
          country: z.string().min(1),
          kind: z.enum(['account', 'income']).describe('account = a balance (401(k), IRA, workplace pension); income = a lifelong pension from an age (state pension).'),
          amount: kr.describe('kr. account: the balance today. income: the pension per `per`, before tax, in today\'s kroner. The app does not convert currency.'),
          per: z.enum(['month', 'year']).optional().describe('income only, required there.'),
          startAge: foreignRange('startAge').int().describe('Age at the first payment.'),
          growthRate: foreignRange('growthRate').optional().describe('account only, required there: expected yearly return, %. After tax for an account the user controls (IRA, 401(k)): dividends and interest are taxed as they come, gains when sold, and no figure subtracts that tax.'),
          payoutYears: foreignRange('payoutYears').int().optional().describe('account only, required there.'),
          tax: z.enum(['pension', 'free', 'percent']).describe('Tax on the payout: as other pension, tax-free, or taxPct. The tax treaty decides. free on an account = the withdrawal is not pension (usual in Norway for an IRA or 401(k) the user controls). percent on an account with inWealthTax = not pension either, and taxPct is its only tax. free on an income, and any other percent, are pension: in Norway they still give trygdeavgift and a smaller pension tax credit. A pension account a treaty exempts: percent with taxPct 0, without inWealthTax.'),
          taxPct: foreignRange('taxPct').optional().describe('Total income tax, %, after the deduction for tax paid in the other country (do not add the two), without trygdeavgift. Only with tax percent.'),
          inWealthTax: z.boolean().optional().describe('account only: the balance counts in the wealth tax (an account the user controls, such as an IRA or 401(k)). With tax percent it also makes the payout not pension (see tax). Never in net worth. Default false.'),
          currency: z.string().optional().describe('Note only, e.g. USD.'),
          foreignAmount: kr.optional().describe('Note only: the amount in that currency.'),
        })).max(MAX_FOREIGN_PENSIONS).optional()
          .describe('The whole list of pension from abroad; [] removes all. Pass every row of get_pension settings.foreignPensions back with its id: a row left out is deleted.'),
        restoreAssumptionDefaults: z.boolean().optional()
          .describe('true = the OTP card\'s "restore defaults" button: otpEmployerPct, otpEmployeePct, otpGrowthRate, ipsGrowthRate and retirementAge go back to their defaults. Not together with those fields.'),
      },
      build: (blob, input) => {
        const month = osloMonthKey();
        assertPensionPostingsSettled(blob, input, month);
        return updatePension(blob, input, month);
      },
      warn: (changes) => {
        const list = changes.find((c) => c.field === 'pension.foreignPensions');
        const left = new Set(readForeignPensions(list?.after).map((r) => r.id));
        const gone = readForeignPensions(list?.before).filter((r) => !left.has(r.id));
        return gone.length > 0 ? `foreignPensions replaced the whole list; removed: ${gone.map((r) => `"${r.name}" (id ${r.id})`).join(', ')}` : undefined;
      },
      example: { pkbBalance: 18000, afpEligible: true },
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    }),
  ],
};
