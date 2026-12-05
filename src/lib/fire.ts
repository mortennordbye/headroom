// Financial independence (the 4 % rule), as the Forecast page's FIRE tile shows
// it. Pure, so the page and the MCP server give the same figures.
import type { ForecastRow } from './forecastProjection';

export interface FireFigures {
  /** Yearly consumption the pot must cover. */
  annualEssential: number;
  /** 25 x annualEssential. */
  fiNumber: number;
  /** Net worth today as a share of fiNumber, 0..100. */
  progressPct: number;
  /** First projected year whose real (today's kroner) net worth reaches fiNumber; null when none does. */
  fiYear: number | null;
  /** Years from now to fiYear (0 = reached); null when not reached. */
  yearsToFi: number | null;
}

/**
 * FI number = 25 x annual consumption. `monthlyConsumption` is the fixed
 * expenses without the savings transfers: a transfer stops the day you stop
 * earning, so it is no cost the pot must fund. Subscriptions stay in (you keep
 * paying them in retirement), so this is not `essentialMonthlyExpenses`.
 * Null when there is no consumption to anchor the target on.
 */
export function fireFigures(monthlyConsumption: number, netWorth: number, projection: Pick<ForecastRow, 'netWorthReal' | 'yearLabel' | 'yearIndex'>[]): FireFigures | null {
  const annualEssential = Math.max(0, monthlyConsumption) * 12;
  const fiNumber = 25 * annualEssential;
  if (!(fiNumber > 0)) return null;
  // Net worth (debt included), the same basis as the projection the FI year reads.
  const progressPct = Math.max(0, Math.min(100, (netWorth / fiNumber) * 100));
  const hit = projection.find((p) => p.netWorthReal >= fiNumber);
  return {
    annualEssential,
    fiNumber,
    progressPct,
    fiYear: hit ? hit.yearLabel : null,
    yearsToFi: hit ? hit.yearIndex : null,
  };
}
