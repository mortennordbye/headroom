// Oversikt: the big picture, the questions the app would ask now, and the
// recommendations. Each view pulls the whole blob once and runs a derivation
// in mcp/derive.ts.

import type { ExportPayload } from '../../src/context/FinanceContext';
import { getData } from '../client';
import * as derive from '../derive';
import { monthlyWorkStatus, readFlags, statusFlags } from '../monthlyWork';
import { osloMonthKey } from '../../src/lib/date';
import { jsonResult } from '../util';
import { view, type Area } from './types';

/** The monthly-work flags for a read; never writes, never makes the read fail. */
export const workFlag = (blob: ExportPayload) => readFlags(blob, osloMonthKey());

/** What the flags in the overview and budget reads mean. */
export const WORK_DUE_HELP = 'monthlyWorkDue true: the work the app does when it is opened (bank-row categories, this month\'s automatic transfers and loan paydowns, snapshots) has not run on the stored data, so figures that depend on it can lag; '
  + 'monthly_work action run does it when the user asks (monthlyWorkReason says why, and names a loan that posts nothing until its catch-up question is answered). questionsWaiting true: the app would ask the user something (get_overview view questions).';

export const overviewArea: Area = {
  name: 'Oversikt',
  tools: [
    {
      kind: 'read',
      name: 'get_overview',
      title: 'Overview, open questions and recommendations',
      about: 'The big picture (Oversikt): net worth, gross annual income, equity, debt-to-income and the mortgage at a glance; the questions the app would ask now; and the recommendations. '
        + 'One month\'s budget is get_budget; every balance with its id is get_assets.',
      purpose: 'net worth at a glance, open questions, recommendations',
      defaultView: 'overview',
      views: [
        view({
          name: 'overview',
          line: 'net worth, gross annual income, equity breakdown, debt-to-income (with borrowingHeadroom on top of the current mortgage), mortgage status and the user\'s notes (context for the AI).',
          args: {},
          run: async () => {
            const { blob } = await getData();
            return jsonResult({ ...derive.overview(blob), ...workFlag(blob) });
          },
          example: {},
        }),
        view({
          name: 'questions',
          line: 'catchUps: automatic transfers or loan paydowns two months or more behind (ruleId, name, targetKind, monthsDue, amountAll = what answering "all" moves on the target, kr, monthsShort = months whose loan interest the payment cannot cover). On a loan with more payments: answerTogether = the rules to answer in one call (amountAll is then the loan\'s change with all of them), alsoPosts = payments that wait and post with the answer, heldBy = the rule that kept this one from posting (it is not behind: answer "all" for it when it was paid every month, since "one" drops the months that waited). Answer with monthly_work action answer_catch_up. '
            + 'gainReview: after a transfer into the fund portfolio, the month and amount whose real gain the user should read off the broker (null when none); answer with monthly_work action resolve_gain_review.',
          args: {},
          run: async () => {
            const { blob } = await getData();
            // One dry run gives both the questions and the flags.
            const st = monthlyWorkStatus(blob, osloMonthKey());
            return jsonResult({ ...st.questions, ...statusFlags(st) });
          },
          example: {},
        }),
        view({
          name: 'recommendations',
          line: 'the budget plan (recommended spend vs invest, conservative-mode flag), plannedMonthlySaving (automated transfers, the plan loan paydowns as planLoanPaydown, plus the unallocated target), savings-rate health vs savingsRateTargetOfIncomePct, '
            + 'bufferTarget (the emergency-fund band in months of essential expenses from the profile riskProfile and incomeStability, with the kroner minimum, shortfall and monthly build suggestion), '
            + 'incomeChangeBuffer (cash to hold before the nearest job change that puts the main income at risk within 24 months: a start with no other job, a job replaced by another, or the end of the last job, not at retirement; variable-income band, monthly build suggestion, reachable=false when the set-aside is more than the monthly surplus; null when none or when the income is already marked variable), '
            + 'goalGlidePaths (open portfolio goals with a deadline: when to start moving their money to lower-risk funds, 7/5/3 years before for low/medium/high risk, reaching 0 % equity one year before the deadline; maxEquityPct is the highest equity share to keep now. The app cannot see the fund mix, so compare it yourself) '
            + 'and history-based insights (mortgage or debt ahead of plan, equity change).',
          args: {},
          run: async () => jsonResult(derive.recommendations((await getData()).blob)),
          example: {},
        }),
      ],
      notes: WORK_DUE_HELP,
      alwaysLoad: true,
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  ],
};
