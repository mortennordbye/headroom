// Beregn: what-if for debt and mortgage, and the company model simulation.
// Saves nothing. Thin wrappers over mcp/derive.ts.

import { z } from 'zod';
import { getData } from '../client';
import * as derive from '../derive';
import { errorResult, jsonResult } from '../util';
import { companyCostLineFields, companyGroupFields, companyLeversSchema, companyScenarioFields, companyHireFields, companyMoneyFields } from './companyModel';
import { view, type Area } from './types';

/** The money settings, marked as arguments of view company. */
const viewCompany = <T extends z.ZodType>(s: T) => s.describe(`View company: ${s.description ?? ''}`);
const forViewCompany = {
  resale: viewCompany(companyMoneyFields.resale),
  depreciation: viewCompany(companyMoneyFields.depreciation),
  financeNet: viewCompany(companyMoneyFields.financeNet),
  payoutPct: viewCompany(companyMoneyFields.payoutPct),
};

export const simulateArea: Area = {
  name: 'Beregn',
  tools: [
    {
      kind: 'read',
      name: 'simulate',
      title: 'What-if and company simulation',
      about: 'What-if scenarios and simulation, nothing saved: pay extra on the mortgage or invest it, pay extra on one debt, or try changes to the company model.',
      purpose: 'what-if for mortgage, debt and company; saves nothing',
      views: [
        view({
          name: 'what_if',
          line: 'mode "prepay_vs_invest": paying extra on the mortgage against investing it (after tax). mode "extra_debt_payment": months and interest saved by paying extra on one debt (needs debtId).',
          args: {
            mode: z.enum(['prepay_vs_invest', 'extra_debt_payment']).describe('The scenario. simulate view what_if needs it.'),
            extraMonthly: z.number().min(0).describe('Extra kr/month to apply in the scenario. simulate view what_if needs it.'),
            years: z.number().min(1).optional().describe('simulate view what_if, prepay_vs_invest: horizon in years; defaults to the saved Forecast horizon (else 15).'),
            investReturnPct: z.number().optional().describe('simulate view what_if, prepay_vs_invest: expected annual investment return %; defaults to the saved Forecast return (else the app growth assumption).'),
            debtId: z.string().optional().describe('simulate view what_if, extra_debt_payment: the id of the debt (see get_debts).'),
          },
          run: async ({ mode, extraMonthly, years, investReturnPct, debtId }) => {
            const { blob } = await getData();
            if (mode === 'prepay_vs_invest') return jsonResult(derive.whatIfPrepayVsInvest(blob, extraMonthly, years, investReturnPct));
            if (!debtId) return errorResult('extra_debt_payment requires debtId');
            return jsonResult(derive.whatIfExtraDebtPayment(blob, debtId, extraMonthly));
          },
          example: { mode: 'extra_debt_payment', extraMonthly: 1000, debtId: 'd2' },
        }),
        view({
          name: 'company',
          line: 'changes to the company model. levers replace the given stored lever values (clamped). scenario and clientLoss try a ready scenario as edit_company_model action update_model_settings would set it. groups and costs are patches: without id adds a row (same required fields as on create in edit_company_model_rows; '
            + 'an add must not pass an id), with id and remove=true (no other fields) removes it, with id and fields changes those fields. Added rows get the ids sim-group-N / sim-cost-N '
            + '(N = the patch\'s place in its list, from 1); they cannot be changed or removed in the same call. resale, depreciation, financeNet and payoutPct are tried as edit_company_model action update_model_settings would set them. '
            + 'Returns current, simulated and delta (simulated minus current) for the main numbers (break-even utilization, its maximum and severalRanges as in get_company_model view model), the lowest money in the bank and its month (lowestBalance, lowestBalanceMonth: get_company_model view cash; from 0 when no opening is set for this year), the simulated model, and ranges for both from the quick setup\'s guesses. Save with edit_company_model and edit_company_model_rows.',
          args: {
            levers: companyLeversSchema.optional().describe('View company: lever values that replace the stored ones (clamped).'),
            scenario: viewCompany(companyScenarioFields.scenario),
            clientLoss: viewCompany(companyScenarioFields.clientLoss),
            hire: z.strictObject(companyHireFields).optional().describe('View company: a new hire, as edit_company_model_rows action set_new_hire would set it; its pay-back is in hire.'),
            groups: z.array(z.strictObject({
              id: z.string().min(1).optional().describe('An existing group id to change or remove. Omit to add a group.'),
              remove: z.boolean().optional().describe('true removes the group with this id; pass no other fields.'),
              ...companyGroupFields,
            })).max(100).optional().describe('View company: role group patches.'),
            costs: z.array(z.strictObject({
              id: z.string().min(1).optional().describe('An existing cost line id to change or remove. Omit to add a cost line.'),
              remove: z.boolean().optional().describe('true removes the cost line with this id; pass no other fields.'),
              ...companyCostLineFields,
            })).max(100).optional().describe('View company: cost line patches.'),
            ...forViewCompany,
          },
          run: async (sim) => jsonResult(derive.simulateCompany((await getData()).blob, sim)),
          example: { levers: { utilizationPp: 5, ratePct: 2 } },
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  ],
};
