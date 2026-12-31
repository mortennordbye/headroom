// Historikk: the saved revisions, one past revision and the year review; undo
// one change or restore a past revision. Revisions and undo live on the
// server (/api/history); the year review is a derivation in mcp/derive.ts.

import { z } from 'zod';
import { getData, getHistoryRevision, listHistory, restoreRevision, undoRevision } from '../client';
import { yearReviewSummary } from '../derive';
import { historyGapsView } from '../historyFill';
import { jsonResult } from '../util';
import { action, view, type Area } from './types';

const rev = z.number().int().describe('Revision number, from a write\'s result or get_history view revisions.');

export const historyArea: Area = {
  name: 'Historikk',
  tools: [
    {
      kind: 'read',
      name: 'get_history',
      title: 'Saved revisions and the year review',
      about: 'History (Historikk): the saved revisions of the whole data (who made each change, what it changed, whether undo can revert it), the data as it was at one revision, the year in review, and the past months whose net worth lacks debt or an own share.',
      purpose: 'revisions, a past revision, year review, history gaps',
      views: [
        view({
          name: 'revisions',
          line: 'the saved revisions, newest first, kept 90 days: rev, timestamp, size, source (ui, mcp, import, bank-sync, auto (the server\'s morning monthly work), restore, undo), a label, the top-level keys it changed and undoable. Use a rev with view revision or with undo.',
          args: {},
          run: async () => jsonResult(await listHistory()),
          example: {},
        }),
        view({
          name: 'revision',
          line: 'the whole data as it was at revision rev, to see or explain what changed.',
          args: { rev },
          run: async ({ rev: r }) => jsonResult(await getHistoryRevision(r)),
          example: { rev: 3 },
        }),
        view({
          name: 'year_review',
          line: 'a calendar year: total income, tax paid, savings rate, top spending categories and net-worth change. Saving (savings transfers and plan loan paydowns) is apart from spending: `totalSpending` and each month\'s `expenses` leave it out, `totalSaved` and `saved` hold it, and `totalNet` / `net` is income minus spending minus saving. '
            + '`savingsRate` is (income - spending) / income over the months with imported transactions only (`rateMonths` of them; a month without them has no day-to-day spending), null when there are none; `netWorthStartMonth` is the month `netWorthStart` was recorded; `netWorthLeftOut` lists the months left out of the change (view history_gaps); `netWorthEstimated`: it starts or ends in a month the user filled in, so call it an estimate; `netWorthChange` is null with only one month to compare. Own-account transfers are netted out and the year stops at the current month. `availableYears` lists the years. '
            + '`taxSettlement` is the year\'s skatteoppgjør from the last Skatteetaten import (income, withheld, assessedTax, result = withheld − assessedTax: > 0 refund, < 0 restskatt, before interest) or null.',
          args: { year: z.number().int().optional().describe('Calendar year, e.g. 2025. Defaults to the most recent year with data.') },
          run: async ({ year }) => jsonResult(yearReviewSummary((await getData()).blob, year)),
          example: { year: 2025 },
        }),
        view({
          name: 'history_gaps',
          line: 'the past months whose net worth cannot be compared with the others, in groups that are filled in together: missing "debt" (recorded before debts were, or a total nobody has said includes debt) or "share" (a total that may hold a co-owner\'s part of the home). They are left out of every growth figure. '
            + 'Each group has the proposal for edit_assets action fill_history: each debt\'s balance worked out back from the recorded month workedOutFrom (level: true = held level, its rate or payment is not known, it is a card, or it was gone by then), the co-owner\'s part (null = the user must give it), and ask, the questions only the user can answer. A serial loan is taken as serial all the way back. The figures are estimates, not records. filledBefore: true = filled in already, can be filled again. Other reads mark a filled-in month estimated: true.',
          args: {},
          run: async () => jsonResult(historyGapsView((await getData()).blob)),
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'undo',
      title: 'Undo a change or restore a past revision',
      about: 'Undo: revert one change (any write\'s rev, a delete too), or roll the whole data back to a past revision. Each is itself a new revision, so it can be undone too.',
      purpose: 'undo a change, restore a revision',
      actions: [
        action({
          name: 'undo',
          object: 'revision',
          line: 'revert only what revision rev changed, keeping everything saved after it (the user\'s own edits and bank syncs too). Refused with the conflicting fields when one of them changed again since: then undo the later revisions first, or use action restore. A changed transaction deleted since stays deleted: skipped lists those ids.',
          shape: { rev },
          call: async ({ rev: r }) => {
            const { skipped = [], ...done } = await undoRevision(r); // an older server sends no list
            return jsonResult({
              ok: true, ...done,
              ...(skipped.length ? { skipped, note: `Changed transactions that were deleted since, and stay deleted: ${skipped.length}. The rest is undone.` } : {}),
            });
          },
          example: { rev: 7 },
        }),
        action({
          name: 'restore',
          object: 'revision',
          line: 'roll the WHOLE data back to revision rev, dropping everything saved after it. Prefer action undo for one change.',
          shape: { rev },
          call: async ({ rev: r }) => jsonResult({ ok: true, ...(await restoreRevision(r)) }),
          example: { rev: 4 },
        }),
      ],
      notes: 'Undo cannot reverse disconnect_bank, bank action set_auto_sync or import_market_data: they are not changes to the finance data.',
      undoLine: '',
      alwaysLoad: true,
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ],
};
