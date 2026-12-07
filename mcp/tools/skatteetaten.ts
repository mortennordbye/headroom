// Skatteetaten tool: import the file Headroom's Skatteetaten console code
// («Fil» in the import window) downloads, as the Salary page's «Importer fra Skatteetaten» does.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getData } from '../client';
import {
  applySkatteetatenImport, MAX_SKATTEETATEN_BYTES, prepareSkatteetatenImport, skatteetatenImportPreview,
} from '../skatteetaten';
import { jsonResult, errorResult } from '../util';
import { run } from './write';

export function registerSkatteetatenTools(server: McpServer) {
  server.registerTool(
    'import_skatteetaten',
    {
      title: 'Import from Skatteetaten',
      description:
        'Import the file from Headroom\'s Skatteetaten console code («Fil» in the import window; a-melding per month, assessed tax per year, tax card and Skatteetaten\'s forecast), as the Salary page\'s «Importer fra Skatteetaten» does, with the app\'s own parser and merge. ' +
        'Per month the a-melding gives gross pay and tax withheld, summed over employers. A month that already has a payslip gets the new gross and tax and keeps its base and holiday pay. It keeps its net too, except in a job change month: when one employer in the month\'s a-melding matches the payslip\'s gross and tax, the other employers\' cash pay − tax is added to net, and the month\'s income override moves with it if it was the old net (an override typed to another amount stays). A new month gets net = cash pay − tax; a new month with no pay (only trekk or a correction) is left out. ' +
        'It also stores the tax card when the file has a different one, and the settlements per year (withheld against assessed tax, shown on the year review) and the forecast (get_salary_and_tax skatteetatenPrognosis). ' +
        'dryRun: true returns the review (months new, changed and the same; the new and changed months with gross, tax and net before and after; the tax card before and after; the settlement years; the forecast) and saves nothing. Always do that first and show it to the user. ' +
        `A file that does not read as a Skatteetaten export returns the error and saves nothing. At most ${MAX_SKATTEETATEN_BYTES / 1024 / 1024} MB.`,
      inputSchema: {
        text: z.string().min(1).max(MAX_SKATTEETATEN_BYTES).describe('The downloaded file\'s content as text (JSON, format "headroom-skatteetaten").'),
        dryRun: z.boolean().optional().describe('true = return the review and save nothing.'),
      },
      annotations: { title: 'Import from Skatteetaten', readOnlyHint: false, openWorldHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ text, dryRun }) => {
      if (dryRun) {
        try {
          const { blob } = await getData();
          return jsonResult({ dryRun: true, ...skatteetatenImportPreview(prepareSkatteetatenImport(blob, text)) });
        } catch (e) {
          return errorResult(String((e as Error).message));
        }
      }
      return run((blob) => applySkatteetatenImport(blob, prepareSkatteetatenImport(blob, text)));
    },
  );
}
