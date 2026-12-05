// Read tools for what the app shows that the first read tools did not return:
// the Salary page's year history and the Assets page's growth projection.
// Each pulls the whole blob once and runs a derivation in mcp/deriveExtra.ts.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getData, getInflation } from '../client';
import { jsonResult, errorResult } from '../util';
import * as extra from '../deriveExtra';

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

export function registerReadExtraTools(server: McpServer) {
  server.registerTool(
    'get_salary_history',
    {
      title: 'Salary history',
      description:
        'The Salary page\'s history for every year since the first salary row: per year the gross base, on-call, bonus, overtime and total; salaryChangePct and cpiChangePct (average pay and CPI against the year before, null for the first year; CPI 0 when not available, see cpiAvailable) and realGapPct (salary minus CPI); hoursPerWeek and effectiveHourly (all pay over the hours worked). ' +
        'Pass year for that year\'s detail: each month\'s base and total annual pay, hours and nominal and real hourly pay, and the year\'s salary rows, bonuses, overtime and actual-hours rows (ids feed the salary write tools). get_salary_and_tax has today\'s jobs, tax and this year\'s rows.',
      inputSchema: { year: z.number().int().min(1950).max(2100).optional().describe('A year for the detail; leave out for the per-year table only.') },
      annotations: { title: 'Salary history', ...readOnly },
    },
    async ({ year }) => {
      try {
        const { blob } = await getData();
        // Twelve years of CPI, as the app loads it; only for Norway.
        const inflation = (blob.region ?? 'no') === 'no' ? await getInflation(12 * 12) : [];
        return jsonResult(extra.salaryHistory(blob, inflation, year));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_asset_projection',
    {
      title: 'Asset growth projection',
      description:
        'The Assets page\'s growth projection, one row a year from this year: stocks (net of latent tax, plus the planned yearly saving), crypto, cash (savings accounts, BSU, buffer), homeEquity (the user\'s share, the mortgage amortised), non-mortgage debt, wealthTax and total (assets less all debt), with bandLow / bandHigh (the total with the stock and crypto return 3 points lower and higher). ' +
        'ratesPct are the growth rates used (the Assets page settings), annualSavings the yearly saving added to stocks. The page shows 15 years; pass years to change it. get_forecast is the separate salary-driven forecast.',
      inputSchema: { years: z.number().int().min(1).max(40).optional().describe('Years ahead; defaults to 15, as the page.') },
      annotations: { title: 'Asset growth projection', ...readOnly },
    },
    async ({ years }) => {
      try {
        const { blob } = await getData();
        return jsonResult(extra.assetProjection(blob, years));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );
}
