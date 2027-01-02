import { useEffect, useState } from 'react';
import { useFinance } from '../context/FinanceContext';
import { DEFAULT_STYRK, marketWage } from '../lib/marketWage';
import type { CompanyModel } from '../lib/company/companyCost';

export type MarketWageState = ReturnType<typeof useMarketWage>;

/**
 * SSB market pay for the company model's occupation (model.market.styrk),
 * moved to the model year. Public statistics with no identifier, so it also
 * loads in demo mode. Norway only: `show` is false in other regions.
 */
export function useMarketWage(model: CompanyModel, year: number) {
  const { region } = useFinance();
  const styrk = model.market?.styrk ?? DEFAULT_STYRK;
  const show = region === 'no';
  const [fetched, setFetched] = useState<{ code: string; raw: unknown; failed: boolean } | null>(null);
  useEffect(() => {
    if (!show) return;
    const ac = new AbortController();
    fetch(`/api/wage-stats/occupation?code=${encodeURIComponent(styrk)}`, { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((raw) => setFetched({ code: styrk, raw, failed: raw == null }))
      .catch(() => { if (!ac.signal.aborted) setFetched({ code: styrk, raw: null, failed: true }); });
    return () => ac.abort();
  }, [styrk, show]);
  const current = show && fetched?.code === styrk ? fetched : null;
  const market = current ? marketWage(current.raw, year) : null;
  return {
    styrk,
    show,
    market,
    failed: !!current && (current.failed || market == null),
    // A model year before the SSB year is not projected back: the value is labelled with the SSB year.
    projected: market != null && year > market.year,
    median: market?.projected.median ?? null,
    band: market && market.projected.p25 != null && market.projected.p75 != null
      ? { low: market.projected.p25, high: market.projected.p75 }
      : null,
  };
}
