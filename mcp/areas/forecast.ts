// Prognose: the Forecast page's year-by-year projection. The saved scenarios
// are changed with edit_settings (settings.ts). A thin wrapper over
// mcp/derive.ts and mcp/deriveExtra.ts.

import { z } from 'zod';
import { latestInflationPct, DEFAULT_INFLATION_PCT } from '../../src/lib/inflation';
import { getData, getInflation } from '../client';
import { forecast } from '../derive';
import { forecastExtras } from '../deriveExtra';
import { jsonResult } from '../util';
import { view, type Area } from './types';

export const forecastArea: Area = {
  name: 'Prognose',
  tools: [
    {
      kind: 'read',
      name: 'get_forecast',
      title: 'Net-worth forecast',
      about: 'Net-worth forecast (Prognose): year by year gross, net, savings, net worth (nominal and real), mortgage and wealth tax, plus the recorded net-worth history (missing marks a month not to compare, estimated one the user filled in: get_history view history_gaps). Each lever defaults to the saved forecast scenario, else the app\'s data-driven seed; pass a lever for a what-if. '
        + 'Reads the latest CPI change from SSB when no inflation is saved.',
      purpose: 'net-worth forecast',
      views: [
        view({
          name: 'forecast',
          line: 'bands gives the chart\'s bear/bull band per year (net worth with the return 3 points lower and higher). scenarioB is the page\'s compare scenario: its saved levers, the unset ones following scenario A (what-if levers included), its projection and the final net worth of A and B (compareOn says whether the page shows it). '
            + 'fire is the FIRE tile: annualEssential (fixed expenses without savings transfers, a year), fiNumber (25 x that), progressPct (net worth today against it) and fiYear / yearsToFi (first year the real net worth reaches it; null = not within the years); null without fixed expenses. '
            + 'wealthTaxSpouse (only when married) is the spouse the wealth tax counts, held flat; netWealth null = not entered, taken as equal to the user\'s. '
            + 'Change the saved scenarios with edit_settings action update_forecast_scenarios.',
          args: {
            years: z.number().int().min(1).max(60).optional(),
            raisePct: z.number().min(-20).max(30).optional().describe('Annual salary growth %.'),
            savingsPct: z.number().min(0).max(100).optional().describe('Share of net income saved, %.'),
            returnPct: z.number().min(-20).max(30).optional().describe('Annual investment return %.'),
            inflationPct: z.number().min(-5).max(20).optional().describe('Annual inflation %; defaults to the saved assumption, else the latest 12-month CPI change (Norway), else 3.'),
          },
          run: async (overrides) => {
            const { blob } = await getData();
            // The page's inflation seed: the latest CPI change (it only loads CPI for Norway).
            const inflationPct = overrides.inflationPct ?? blob.forecastAssumptions?.a?.inflationPct
              ?? ((blob.region ?? 'no') === 'no' ? latestInflationPct(await getInflation()) : DEFAULT_INFLATION_PCT);
            const a = forecast(blob, { ...overrides, inflationPct });
            return jsonResult({ ...a, ...forecastExtras(blob, a) });
          },
          example: { years: 20, returnPct: 6 },
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
  ],
};
