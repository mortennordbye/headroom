// Pensjon: what the Pension page can edit. One action, so its fields sit at
// the top (no action field). A thin wrapper over mcp/mutations.ts.

import { z } from 'zod';
import { osloMonthKey } from '../../src/lib/date';
import { assertPensionPostingsSettled } from '../monthlyWork';
import { PENSION_NUMBER_RANGES, type PensionNumberKey, updatePension } from '../mutations';
import { singleTool, type Area } from './types';

const kr = z.number().min(0);
const pensionRange = (key: PensionNumberKey) => z.number().min(PENSION_NUMBER_RANGES[key][0]).max(PENSION_NUMBER_RANGES[key][1]);

export const pensionArea: Area = {
  name: 'Pensjon',
  tools: [
    singleTool({
      kind: 'single',
      name: 'edit_pension',
      title: 'Change the pension settings',
      about: 'Change pension (Pensjon): OTP, IPS and PKB balances, the OTP rates and what pay the OTP counts, the IPS contribution, the auto-posts, folketrygd, AFP, payout years, birth year and retirement age, as the Pension page edits them. '
        + 'Only given fields change; ranges are the page\'s own. The current values are in get_pension settings.',
      purpose: 'pension balances, rates, contributions, auto-posts, folketrygd, AFP, retirement age.',
      notes: 'Rates are percent (5 = 5 %). A change to the OTP rates or to which pay the OTP counts applies from the next unposted month: bonus and overtime OTP already posted is neither posted again nor held back. '
        + 'An auto-post switched on starts this month (the first contribution posts next month; months it was off are not caught up) and is refused when there is nothing to post (get_pension autoPost); switched off, the balances stay. '
        + 'Order in one call: plain fields (rates included), then the OTP base, then the auto-posts, so a new IPS contribution and ipsAutoPost can go together. '
        + 'otpAutoPost, ipsAutoPost, otpIncludesBonuses, otpIncludesOvertime, otpJobId, otpEmployerPct, otpEmployeePct and restoreAssumptionDefaults are refused only while a monthly posting is due or a pension catch-up question waits (the refusal says so); balances, ages, folketrygd and the other fields always save.',
      shape: {
        otpBalance: z.number().optional().describe('OTP (employer pension) balance today, kr.'),
        pkbBalance: kr.optional().describe('Pensjonskapitalbevis (paid-up OTP from earlier jobs), kr.'),
        otpEmployerPct: pensionRange('otpEmployerPct').optional().describe('Employer OTP rate, % of pay (0-10). Default 5.'),
        otpEmployeePct: pensionRange('otpEmployeePct').optional().describe('Your own OTP top-up, % of pay (0-5). Default 0.'),
        otpGrowthRate: pensionRange('otpGrowthRate').optional().describe('Expected yearly OTP return, % (0-12). Default 5.'),
        otpIncludesBonuses: z.boolean().optional().describe('The scheme counts bonuses in the OTP base.'),
        otpIncludesOvertime: z.boolean().optional().describe('The scheme counts overtime in the OTP base.'),
        otpJobId: z.string().min(1).nullable().optional()
          .describe('The job whose employer runs the scheme: only its bonuses and overtime count. Job id from get_salary_and_tax jobs. null = every job.'),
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
      build: (blob, input) => {
        const month = osloMonthKey();
        assertPensionPostingsSettled(blob, input, month);
        return updatePension(blob, input, month);
      },
      example: { pkbBalance: 18000, afpEligible: true },
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    }),
  ],
};
