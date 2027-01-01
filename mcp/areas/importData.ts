// Import: Nordnet CSV exports (the Assets page's «Importer beholdning») and the
// Skatteetaten file (the Salary page's «Importer fra Skatteetaten»), with the
// app's own parsers and merge. Thin wrappers over mcp/holdings.ts and
// mcp/skatteetaten.ts.

import { z } from 'zod';
import { getData } from '../client';
import { assertPostingsSettled } from '../monthlyWork';
import {
  applyPreparedImport, holdingsImportPreview, MAX_IMPORT_BYTES, MAX_IMPORT_FILES, osloDay, postedFigures, prepareHoldingsImport,
} from '../holdings';
import {
  applySkatteetatenImport, MAX_SKATTEETATEN_BYTES, prepareSkatteetatenImport, skatteetatenImportPreview,
} from '../skatteetaten';
import { HOLDING_TARGETS, type HoldingTarget } from '../../src/lib/holdings/model';
import { osloMonthKey } from '../../src/lib/date';
import { run } from '../tools/write';
import { jsonResult } from '../util';
import { action, type Area } from './types';

const targetEnum = z.enum(HOLDING_TARGETS as unknown as [HoldingTarget, ...HoldingTarget[]]);
const dryRun = z.boolean().optional().describe('true = return the review and save nothing.');

async function importHoldings({ files, targets, dryRun: dry }: { files: { fileName: string; text: string }[]; targets?: Record<string, HoldingTarget>; dryRun?: boolean }) {
  const date = osloDay();
  const month = osloMonthKey();
  if (dry) {
    const { blob } = await getData();
    const { prev, imp, plan } = prepareHoldingsImport(blob, { files, targets }, date);
    let refused: string | null = null;
    try {
      assertPostingsSettled(blob, postedFigures(plan), ['portfolio', 'ips', 'otp'], 'any', month);
    } catch (e) {
      refused = (e as Error).message;
    }
    return jsonResult({ dryRun: true, ...holdingsImportPreview(blob, prev, imp, plan, date), refused });
  }
  return run((blob) => {
    const { prev, imp, plan } = prepareHoldingsImport(blob, { files, targets }, date);
    assertPostingsSettled(blob, postedFigures(plan), ['portfolio', 'ips', 'otp'], 'any', month);
    return applyPreparedImport(blob, prev, imp, plan, date);
  });
}

async function importSkatteetaten({ text, dryRun: dry }: { text: string; dryRun?: boolean }) {
  if (dry) {
    const { blob } = await getData();
    return jsonResult({ dryRun: true, ...skatteetatenImportPreview(prepareSkatteetatenImport(blob, text)) });
  }
  return run((blob) => applySkatteetatenImport(blob, prepareSkatteetatenImport(blob, text)));
}

export const importArea: Area = {
  name: 'Import',
  tools: [
    {
      kind: 'write',
      name: 'import_data',
      title: 'Import Nordnet holdings or the Skatteetaten file',
      about: 'Import files as the app does: Nordnet CSV exports (holdings and transactions, as the Assets page\'s «Importer beholdning») or the Skatteetaten file (payslips per month, tax card, settlements and forecast, as the Salary page\'s «Importer fra Skatteetaten»). '
        + 'Always run with dryRun: true first and show the review to the user.',
      purpose: 'Nordnet and Skatteetaten files',
      actions: [
        action({
          name: 'holdings',
          object: 'holdings',
          line: 'Nordnet CSV text. Holdings files (aksjelister_konto-<nr>_<date>.csv, fondslister_konto-<nr>_<date>.csv) replace the stored positions of the kinds they hold for that account; other accounts stay. '
            + 'Transactions files (Transaksjoner → Eksporter CSV) add deposits, withdrawals and dividends per account, merged row by row, so the same rows never count twice. '
            + 'It writes the holdings, and per target: assets.portfolio and unrealizedGain (an aksjesparekonto: value minus net deposits, which needs its transactions from the opening day; when not known, its part from an earlier import is held, else value minus cost as a marked estimate when a securities move without a value is the cause, else the gain stays), pension.pkbBalance, ipsBalance or otpBalance. When every portfolio account is in the files and its gain is known, it also answers a waiting gain review. '
            + 'A new account goes to the portfolio unless targets says otherwise; a known account keeps its last target. '
            + 'Refused while an automatic posting is due this month or a catch-up waits when it changes the portfolio, IPS or OTP balance (the dry run shows it as refused). '
            + `At most ${MAX_IMPORT_FILES} files and ${MAX_IMPORT_BYTES / 1024 / 1024} MB together.`,
          shape: {
            files: z.array(z.strictObject({
              fileName: z.string().min(1).max(200)
                .describe('The export\'s file name as Nordnet gives it. A holdings file needs the account number in it ("…konto-12345678…").'),
              text: z.string().max(MAX_IMPORT_BYTES).describe('The file content as text (tab-separated, decimal comma).'),
            })).min(1).max(MAX_IMPORT_FILES),
            targets: z.record(z.string(), targetEnum).optional()
              .describe('Account id → where its value goes: portfolio, pkb (pensjonskapitalbevis), ips, otp (EPK) or skip. As the review\'s select.'),
            dryRun,
          },
          call: importHoldings,
          example: { files: [{ fileName: 'fondslister_konto-12345678_2026-12-01.csv', text: 'Navn\tValuta\tAntall\tVerdi NOK\nIndeksfond\tNOK\t10\t1 200,00' }], dryRun: true },
        }),
        action({
          name: 'skatteetaten',
          object: 'skatteetaten',
          line: 'the file from Headroom\'s Skatteetaten console code («Fil» in the import window). Per month the a-melding gives gross pay and tax withheld, summed over employers. A month with a payslip gets the new gross and tax and keeps its base, holiday pay and net, '
            + 'except in a job change month: when one employer matches the payslip\'s gross and tax, the other employers\' cash pay − tax is added to net (and an income override that was the old net moves with it). A new month gets net = cash pay − tax; a month with no pay is left out, and so is a month whose a-melding is not due yet (before the 5th of the next month), as it may hold only part of its pay. '
            + 'It also stores a changed tax card, the settlements per year (shown on get_history view year_review) and the forecast (get_income view summary skatteetatenPrognosis). '
            + `A file that is not a Skatteetaten export returns the error and saves nothing. At most ${MAX_SKATTEETATEN_BYTES / 1024 / 1024} MB.`,
          shape: {
            text: z.string().min(1).max(MAX_SKATTEETATEN_BYTES).describe('The downloaded file\'s content as text (JSON, format "headroom-skatteetaten").'),
            dryRun,
          },
          call: importSkatteetaten,
          example: { text: '{"format":"headroom-skatteetaten","version":1,"fetchedAt":"2026-12-01","months":[],"assessments":[]}', dryRun: true },
        }),
      ],
      notes: 'dryRun: true returns the review the app shows before it saves (each figure from and to) and saves nothing.',
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
  ],
};
