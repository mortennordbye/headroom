import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { ArrowRight, LineChart } from 'lucide-react';
import { usePct } from '../hooks/usePct';
import { useFinance, type Residence } from '../context/FinanceContext';
import { Sparkline, DeltaChip } from './ui';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { estimatedPropertyValue } from '../lib/propertyEstimate';
import { bedroomsFromRooms, valuationFromSales } from '../lib/marketValuation';
import { useMarketData } from '../hooks/useMarketData';

interface Props {
  /** The current residence — its postalCode + dwellingType + sizeSqm drive the estimate. */
  residence: Residence | undefined;
  /** The user's own current value for the home, for the vs-estimate delta. */
  currentValue: number;
  /** Switches the Bolig page to its Marked tab (sold homes, homes for sale). */
  onOpenMarket?: () => void;
}

/**
 * Estimated market value of the current home. With housing-market data on and
 * at least three comparable sales imported (Bolig page → Marked), the mid of
 * the comparables range (src/lib/marketValuation.ts); otherwise SSB
 * square-metre prices (table 14310): sizeSqm × the kommune's average kr/m² for
 * the dwelling type, a rough kommune-average ballpark labelled as such.
 */
export function PropertyValueEstimate({ residence, currentValue, onOpenMarket }: Props) {
  const { t, formatCurrencyShort: formatCurrency, kvmpris, kvmprisStale, loadKvmpris, refreshKvmpris, demoMode } = useFinance();
  const { fmtSignedPct } = usePct();
  const lp = t.loanPage;

  const postnr = residence?.postalCode;
  const type = residence?.dwellingType;
  const sizeSqm = residence?.sizeSqm;

  const [refreshing, setRefreshing] = useState(false);
  // Demo mode shows a made-up home; never mix the user's real imported sales into it.
  const { status: market, sales } = useMarketData(demoMode ? undefined : postnr);

  useEffect(() => {
    void loadKvmpris(postnr, type);
  }, [postnr, type, loadKvmpris]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshKvmpris();
    } finally {
      setRefreshing(false);
    }
  };

  const header = (
    <div className="flex items-center gap-2 pb-4 border-b border-[var(--border)]">
      <LineChart size={14} strokeWidth={2} className="text-[var(--text-2)]" />
      <SectionLabel as="h2">{lp.estValueTitle}</SectionLabel>
    </div>
  );

  // No postnummer yet — prompt for one rather than showing an empty card.
  if (!postnr || postnr.replace(/\D/g, '').length !== 4) {
    return (
      <Card padding="none" className="p-5 md:p-7 space-y-5">
        {header}
        <p className="text-[13px] text-[var(--text-2)]">{lp.estValueNoPostal}</p>
      </Card>
    );
  }

  const ssbEstimate = estimatedPropertyValue(sizeSqm, kvmpris?.latestPrice);
  const comps = residence
    ? valuationFromSales(
        { address: residence.address, postnr, sizeSqm, bedrooms: bedroomsFromRooms(residence.rooms), fellesgjeld: residence.jointDebtShare },
        sales,
        { asOf: format(new Date(), 'yyyy-MM-dd'), index: kvmpris?.points },
      )
    : null;
  const estimate = comps ? comps.mid : ssbEstimate;
  const priceSeries = (kvmpris?.points ?? [])
    .map((p) => p.price)
    .filter((v): v is number => typeof v === 'number');

  const delta = estimate != null && currentValue > 0 ? estimate - currentValue : null;
  const deltaPct = delta != null ? (delta / currentValue) * 100 : null;

  return (
    <Card padding="none" className="p-5 md:p-7 space-y-5">
      {header}

      {estimate == null ? (
        <p className="text-[13px] text-[var(--text-2)]">{lp.estValueNoData}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="text-[26px] font-mono font-semibold text-[var(--text-1)] leading-none">
                {formatCurrency(estimate)}
              </div>
              {comps ? (
                <div className="mt-1.5 text-[12px] text-[var(--text-2)]">
                  {lp.estCompsRange} {formatCurrency(comps.low)} – {formatCurrency(comps.high)}
                  {' · '}{(comps.scope === 'street' ? lp.estCompsStreet : lp.estCompsPostnr).replace('{count}', String(comps.count))}
                </div>
              ) : (
                <div className="mt-1.5 text-[12px] text-[var(--text-2)]">
                  {formatCurrency(kvmpris!.latestPrice!)}{lp.estValuePerSqmUnit}
                  {kvmpris?.poststed ? ` · ${kvmpris.poststed}` : ''} · {lp.estValueBasis}
                </div>
              )}
            </div>
            {delta != null && (
              <DeltaChip tone={delta >= 0 ? 'positive' : 'negative'} showArrow>
                {`${delta >= 0 ? '+' : ''}${formatCurrency(delta)}${
                  deltaPct != null ? ` (${fmtSignedPct(deltaPct, 1)})` : ''
                }`}
              </DeltaChip>
            )}
          </div>

          {delta != null && (
            <div className="text-[11px] text-[var(--text-2)]">{lp.estValueVsCurrent}</div>
          )}

          {!comps && priceSeries.length >= 2 && (
            <Sparkline values={priceSeries} tone="auto" height={36} />
          )}

          {!comps && kvmpris?.latestSales != null && kvmpris.latestQuarter && (
            <div className="text-[11px] text-[var(--text-2)]">
              {kvmpris.latestSales} {lp.estValueSalesLabel} · {kvmpris.latestQuarter}
            </div>
          )}
        </>
      )}

      {kvmprisStale && (
        <p className="text-[11px] flex items-center gap-2" style={{ color: 'var(--warning)' }}>
          <span>{lp.estValueOffline}</span>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="underline underline-offset-2 hover:opacity-80 transition-opacity disabled:opacity-60 disabled:no-underline"
          >
            {refreshing ? lp.estValueRefreshing : lp.estValueRefresh}
          </button>
        </p>
      )}

      {onOpenMarket && market && !demoMode && (
        <button
          type="button"
          onClick={onOpenMarket}
          className="inline-flex items-center gap-1.5 text-[12px] font-medium hover:opacity-80 transition-opacity"
          style={{ color: 'var(--accent)' }}
        >
          {market.enabled ? lp.estCompsOpen : lp.estCompsOff}
          <ArrowRight size={13} />
        </button>
      )}

      <p className="text-[11px] text-[var(--text-3)] leading-relaxed">{comps ? lp.estCompsSource : lp.estValueSource}</p>
    </Card>
  );
}
