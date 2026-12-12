// The reads of residences, second-home scenarios and the borrowing check, and
// of the transaction templates, and removing an old account's rows. The writes
// are in mcp/areas/ (edit_residences, edit_mortgage); this one is a thin zod
// wrapper over mcp/restMutations.ts, one rev-checked run(), so undo_change
// reverts it.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ExportPayload } from '../../src/context/FinanceContext';
import { getBankStatus, getData } from '../client';
import { grossAnnualIncome } from '../derive';
import { osloMonthKey } from '../../src/lib/date';
import { computeEquityBreakdown, sumSavings } from '../../src/lib/equity';
import { creditFrameBreakdown } from '../../src/lib/debt';
import { currentResidence, sortResidences } from '../../src/lib/property';
import { DEFAULT_BOLIG_ASSUMPTIONS } from '../../src/lib/secondHome';
import { jsonResult, errorResult } from '../util';
import { run } from './write';
import { removeAccountData } from '../restMutations';

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
const readWrite = { readOnlyHint: false, openWorldHint: false } as const;

/** The borrowing check's inputs as stored, and the figures the panel uses (an override, else the app's own figure). */
function borrowingCheck(blob: ExportPayload, monthKey: string) {
  const stored = { ...DEFAULT_BOLIG_ASSUMPTIONS, ...blob.boligAssumptions };
  const liquid = sumSavings(blob.assets) + blob.assets.bufferAccount + computeEquityBreakdown(blob.assets, monthKey).netInvestment;
  return {
    stored,
    inUse: {
      baseSalary: stored.baseSalaryOverride ?? Math.round(grossAnnualIncome(blob, monthKey)),
      bonusAnnual: stored.bonusAnnual,
      includeBonus: stored.includeBonus,
      rentFactorPct: stored.rentFactorPct,
      creditFrames: stored.creditFramesOverride ?? Math.round(creditFrameBreakdown(blob.debts ?? []).creditFrameTotal),
      liquidAssets: stored.liquidOverride ?? Math.round(liquid),
    },
  };
}

export function registerRestTools(server: McpServer) {
  // ── Read ──────────────────────────────────────────────────────────────────

  server.registerTool(
    'get_residences_and_scenarios',
    {
      title: 'Residences, second-home scenarios and borrowing check',
      description:
        'The inputs behind the Bolig page that get_housing does not list: every residence (newest move-in first; `current` marks the current home), every second-home scenario with all its inputs (get_housing has their results), and the borrowing check («Reell låneevne»): `stored` (null overrides follow the app\'s own figure) and `inUse` (the figures the check uses).',
      inputSchema: {},
      annotations: { title: 'Residences, second-home scenarios and borrowing check', ...readOnly },
    },
    async () => {
      try {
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
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'list_transaction_templates',
    {
      title: 'Transaction templates',
      description: 'The saved templates of the add-transaction dialog («Lagrede maler»): id, description, amount and category.',
      inputSchema: {},
      annotations: { title: 'Transaction templates', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult({ templates: blob.recurringTemplates ?? [] });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  // ── Remove an old account's rows ──────────────────────────────────────────

  server.registerTool(
    'remove_account_data',
    {
      title: 'Delete an old account\'s transactions',
      description:
        'Settings › bank, «Tidligere kontoer» › «Slett kontoens data»: delete every transaction of an account that is no longer in a bank connection (key = a transaction\'s account; get_bank_status lists the connected ones, which are refused), and the account\'s name. Bank-imported rows are remembered as deleted, so a sync does not bring them back. Set confirm to true after the user has agreed; undo_change brings it all back.',
      inputSchema: { key: z.string().min(1), confirm: z.literal(true).describe('Must be true: the user has agreed to delete the rows.') },
      annotations: { title: 'Delete an old account\'s transactions', ...readWrite, destructiveHint: true, idempotentHint: false },
    },
    async ({ key }) => {
      let connectedKeys: string[];
      try {
        connectedKeys = (await getBankStatus()).connections.flatMap((c) => c.accounts.map((a) => a.key));
      } catch (e) {
        return errorResult(`could not read the bank status to check that the account is not connected: ${(e as Error).message}`);
      }
      return run((blob) => removeAccountData(blob, { key, connectedKeys }));
    },
  );
}
