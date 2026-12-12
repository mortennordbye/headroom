// Holdings tools: read the imported broker holdings with their transaction
// flows, and import a Nordnet CSV export as the Assets page's import does.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getData } from '../client';
import { assertPostingsSettled } from '../monthlyWork';
import {
  applyPreparedImport, holdingsImportPreview, holdingsView, MAX_IMPORT_BYTES, MAX_IMPORT_FILES, osloDay, postedFigures,
  prepareHoldingsImport,
} from '../holdings';
import { HOLDING_TARGETS, type HoldingTarget } from '../../src/lib/holdings/model';
import { osloMonthKey } from '../../src/lib/date';
import { jsonResult, errorResult } from '../util';
import { run } from './write';

const targetEnum = z.enum(HOLDING_TARGETS as unknown as [HoldingTarget, ...HoldingTarget[]]);

export function registerHoldingsTools(server: McpServer) {
  server.registerTool(
    'get_holdings',
    {
      title: 'Imported holdings and flows',
      description:
        'The broker holdings from the last import (Assets page «Beholdning»): every account with id, type (e.g. Aksjesparekonto), target (portfolio, pkb, ips, otp), positions and totals; ' +
        'netDepositsFromProvider (an aksjesparekonto\'s net deposits as the provider sent them, null when it did not); ' +
        '`flows` per account from imported transactions (period, deposits, withdrawals, net deposits, dividends); ' +
        '`portfolioFlows`, the holdings card\'s tiles over the portfolio accounts with transactions (net deposits, total return, dividends this year, average monthly saving); ' +
        'returnSinceStart, the import history and the figures the last import wrote (`applied`, `appliedAt`). Every value is as of the import, not a live price. Null when nothing was imported.',
      inputSchema: {},
      annotations: { title: 'Imported holdings and flows', readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return jsonResult(holdingsView((await getData()).blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'import_holdings',
    {
      title: 'Import holdings from a Nordnet CSV export',
      description:
        'Import Nordnet CSV exports as the Assets page\'s «Importer beholdning» does with CSV files, with the app\'s own parser and merge. ' +
        'Holdings files (aksjelister_konto-<nr>_<date>.csv, fondslister_konto-<nr>_<date>.csv) replace the stored positions of the kinds they hold for that account; other accounts stay. ' +
        'Transactions files (Transaksjoner → Eksporter CSV) add deposits, withdrawals and dividends per account, merged row by row with earlier imports, so the same rows never count twice. ' +
        'It writes the holdings, and for each target the import carries: assets.portfolio and unrealizedGain (for an aksjesparekonto: value minus net deposits, which needs its transactions exported today from the opening day. When they are not known: its part from an earlier import is held as it was; else, when a securities move without a value is the cause, value minus cost is used as a marked estimate; else the whole gain stays as it is), pension.pkbBalance, ipsBalance or otpBalance. ' +
        'A new account goes to the portfolio unless `targets` says otherwise; a known account keeps the target chosen last time. ' +
        'dryRun: true returns the review the app shows before «Oppdater» (accounts, transactions, each figure from and to) and saves nothing; do that first and show it to the user. ' +
        'Refused while an automatic posting is due this month or a catch-up waits when the import changes the portfolio, IPS or OTP balance: call monthly_work action run (and monthly_work action answer_catch_up) first. ' +
        `Only Nordnet CSV text; at most ${MAX_IMPORT_FILES} files and ${MAX_IMPORT_BYTES / 1024 / 1024} MB together.`,
      inputSchema: {
        files: z.array(z.object({
          fileName: z.string().min(1).max(200)
            .describe('The export\'s file name as Nordnet gives it. A holdings file needs the account number in it ("…konto-12345678…").'),
          text: z.string().max(MAX_IMPORT_BYTES).describe('The file content as text (tab-separated, decimal comma).'),
        })).min(1).max(MAX_IMPORT_FILES),
        targets: z.record(z.string(), targetEnum).optional()
          .describe('Account id → where its value goes: portfolio, pkb (pensjonskapitalbevis), ips, otp (EPK) or skip. As the review\'s select.'),
        dryRun: z.boolean().optional().describe('true = return the review and save nothing.'),
      },
      annotations: { title: 'Import holdings from a Nordnet CSV export', readOnlyHint: false, openWorldHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ files, targets, dryRun }) => {
      const date = osloDay();
      const month = osloMonthKey();
      if (dryRun) {
        try {
          const { blob } = await getData();
          const { prev, imp, plan } = prepareHoldingsImport(blob, { files, targets }, date);
          let refused: string | null = null;
          try {
            assertPostingsSettled(blob, postedFigures(plan), ['portfolio', 'ips', 'otp'], 'any', month);
          } catch (e) {
            refused = (e as Error).message;
          }
          return jsonResult({ dryRun: true, ...holdingsImportPreview(blob, prev, imp, plan, date), refused });
        } catch (e) {
          return errorResult(String((e as Error).message));
        }
      }
      return run((blob) => {
        const { prev, imp, plan } = prepareHoldingsImport(blob, { files, targets }, date);
        assertPostingsSettled(blob, postedFigures(plan), ['portfolio', 'ips', 'otp'], 'any', month);
        return applyPreparedImport(blob, prev, imp, plan, date);
      });
    },
  );
}
