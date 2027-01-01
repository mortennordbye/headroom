// Månedlig arbeid: the work the app does when it is opened, the questions it
// asks after it (catch-ups, the portfolio gain review) and the savings plan's
// two buttons. Thin wrappers over mcp/monthlyWork.ts and mcp/mutations.ts.

import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { getData } from '../client';
import { budgetIncomes, effectiveIncome, netMonthlyFor } from '../derive';
import { runMonthlyWork, answerCatchUp } from '../monthlyWork';
import { createPlanTransfers, syncPlanAmounts, resolveGainReview, type PlanMonth } from '../mutations';
import { osloMonthKey } from '../../src/lib/date';
import { errorResult, jsonResult } from '../util';
import { runReport } from '../tools/write';
import { action, type Area } from './types';

/** The current month as the allocation panel sizes it (see PlanMonth). */
export const planMonth = (blob: ExportPayload): PlanMonth => {
  const monthKey = osloMonthKey();
  return { monthKey, planIncome: budgetIncomes(blob)[monthKey] ?? netMonthlyFor(blob, monthKey), viewIncome: effectiveIncome(blob, monthKey) };
};

async function runMonth({ dryRun }: { dryRun?: boolean }) {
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
  }, { postsLoans: true });
}

export const monthlyWorkArea: Area = {
  name: 'Månedlig arbeid',
  tools: [
    {
      kind: 'write',
      name: 'monthly_work',
      title: 'Monthly work, its questions and the savings plan buttons',
      about: 'Monthly work (månedlig arbeid): the work the app does when it is opened (bank-row categories, this month\'s automatic transfers and loan paydowns, snapshots), the catch-up and portfolio gain-review questions, and the savings plan\'s transfers.',
      purpose: 'run the month, answer its questions, savings plan buttons',
      actions: [
        action({
          name: 'run',
          object: 'run',
          line: 'do what the app does when it is opened, with the same code and order: drop old paydown stamps; categorize bank rows across all history (rows without a category, auto «other», auto labels an older ruleset got wrong, rows a category rule matches; rows the user labelled by hand never change); '
            + 'post this month\'s automatic transfers and loan paydowns for every rule due for exactly one month; mark a portfolio posting for a gain review; remove a buffer builder that reached its target; save this month\'s net-worth and balance snapshots. '
            + 'A rule two months or more behind posts nothing and becomes a catch-up question (pendingQuestions.catchUps); while one waits on a loan, nothing posts to that loan (loansWaiting). Nothing posts while automation is off. A second run in a month changes nothing. dryRun true reports and writes nothing. '
            + 'Run it when the user asks, or when a write is refused because a posting is due.',
          shape: { dryRun: z.boolean().optional().describe('true = report what would change, write nothing.') },
          mayOmit: true,
          call: runMonth,
          example: { dryRun: true },
        }),
        action({
          name: 'answer_catch_up',
          object: 'catch_up',
          line: 'answer a transfer or loan paydown two months or more behind (get_overview view questions catchUps), as the app\'s prompt does: choice "all" posts every due month, "one" posts one month and skips the rest; either way the rule is then up to date. '
            + 'Give ruleId or all: true with one choice, or answers with a choice per rule. Questions with answerTogether are on one loan: answer all of them in one call, they post in one calculation. Until a loan\'s question is answered, a write that changes or deletes a payment on the loan, or changes the loan\'s balance, rate or terms, is refused; undo and restore still work. Needs action run first.',
          shape: {
            ruleId: z.string().min(1).optional().describe('RuleId from get_overview view questions catchUps.'),
            all: z.boolean().optional().describe('true = answer every waiting catch-up question with the same choice.'),
            choice: z.enum(['all', 'one']).optional().describe('"all" posts every due month, "one" posts one month and skips the rest. Required with ruleId or all; not with answers.'),
            answers: z.array(z.strictObject({
              ruleId: z.string().min(1).describe('RuleId from get_overview view questions catchUps.'),
              choice: z.enum(['all', 'one']).describe('As choice, for this rule.'),
            })).min(1).max(100).optional().describe('One choice per rule, for the questions on one loan or several. Instead of ruleId, all and choice.'),
          },
          call: (args) => runReport((blob) => {
            const { changes, answered } = answerCatchUp(blob, args, osloMonthKey());
            return { changes, report: { answered } };
          }, { postsLoans: true }),
          example: { ruleId: 's1', choice: 'all' },
        }),
        action({
          name: 'resolve_gain_review',
          object: 'gain_review',
          line: 'after an automatic transfer into the fund portfolio the app asks for the real figures from the broker, because a deposit does not change the gain (get_overview view questions gainReview). '
            + 'Give both unrealizedGain and portfolio as the user reads them, or skip: true to keep the figures. Either way the question clears.',
          shape: {
            unrealizedGain: z.number().optional().describe('Unrealized gain in kr; negative for a loss. Required with portfolio, unless skip is true.'),
            portfolio: z.number().min(0).optional().describe('Total portfolio value in kr. Required with unrealizedGain, unless skip is true.'),
            skip: z.boolean().optional().describe('true = keep the figures, only clear the question; then give neither figure.'),
          },
          build: (blob, input) => resolveGainReview(blob, input),
          example: { unrealizedGain: 120000, portfolio: 520000 },
        }),
        action({
          name: 'create_plan_transfers',
          line: 'the savings plan\'s «Aktiver fordelingen»: each plan row (savingsAllocations) that nothing moves to yet becomes a live transfer; a savings target a savings transfer, the mortgage or a debt a fixed expense that pays it down. '
            + 'The first move is next month. Refused when the plan is over-allocated or every row has a transfer (a paused one counts). Returns the created transfers.',
          shape: {},
          call: () => runReport((blob) => {
            const { changes, created } = createPlanTransfers(blob, planMonth(blob));
            return { changes, report: { created } };
          }),
        }),
        action({
          name: 'sync_plan_amounts',
          line: 'the savings plan\'s «Oppdater beløpene»: bring the transfers made from plan rows back in line after the plan was edited (never one set up by hand); a percent transfer gets a new percent, the others a new amount. '
            + 'Returns each change (name, field, from, to). Refused when nothing differs.',
          shape: {},
          call: () => runReport((blob) => {
            const { changes, synced } = syncPlanAmounts(blob, planMonth(blob));
            return { changes, report: { synced } };
          }),
        }),
      ],
      notes: 'Each action is one undoable write; action run writes nothing with dryRun.',
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ],
};
