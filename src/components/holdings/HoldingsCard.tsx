import { useEffect, useMemo, useState } from 'react';
import { Briefcase, Download } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, Line, Tooltip, XAxis, YAxis } from 'recharts';
import { format, isToday, parseISO } from 'date-fns';
import { useFinance } from '../../context/FinanceContext';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { SectionLabel } from '../ui/SectionLabel';
import { SummaryTile } from '../ui/SummaryTile';
import { ResponsiveContainer } from '../charts/ResponsiveContainer';
import ChartTooltip from '../ChartTooltip';
import { AXIS_PROPS, AXIS_PROPS_Y, CHART, GRID_PROPS } from '../../lib/chartColors';
import { dateFnsLocale, intlLocale } from '../../i18n/locale';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import {
  accountLabel, changeSinceLastImport, estimateHoldings, holdingsFor, isAksjesparekonto, PROVIDER_NAME, type PriceQuote, returnPct, returnSinceStart, shareOfTotal, sumHoldings, yearlyFundFee,
} from '../../lib/holdings/model';
import { avgMonthlySaving, dividendsInYear, netDeposits, totalReturn } from '../../lib/holdings/flows';
import { HoldingIcon } from './HoldingIcon';

/** A gain in green, a loss in red, no colour when there is no figure. */
const toneColor = (v: number | null | undefined) =>
  v === null || v === undefined ? undefined : v >= 0 ? 'var(--positive)' : 'var(--negative)';

/**
 * The imported portfolio: value, return, change since the last import, fund
 * fees, a chart of value and cost per import, and every position. Hidden until
 * a portfolio import exists. Prices are from the import date.
 */
export default function HoldingsCard({ onImport }: { onImport: () => void }) {
  const { t, lang, holdings, demoMode, formatCurrencyShort } = useFinance();
  const reduced = useReducedMotion();
  const c = t.holdings.card;
  const dateLocale = dateFnsLocale(lang);
  const numberFmt = useMemo(() => new Intl.NumberFormat(intlLocale(lang), { maximumFractionDigits: 2 }), [lang]);
  const pctFmt = useMemo(() => new Intl.NumberFormat(intlLocale(lang), { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'always' }), [lang]);
  const signedPct = (v: number | null) => (v === null || !Number.isFinite(v) ? '—' : `${pctFmt.format(v)} %`);
  const shortDate = (d: string) => format(parseISO(d), 'd. MMM', { locale: dateLocale });

  // Today's prices for the portfolio's ISINs (GET /api/prices). Display only:
  // the estimate is never stored. On failure the card keeps the imported prices.
  const isinKey = useMemo(() => [...new Set(holdingsFor(holdings, 'portfolio').map(i => i.holding.isin).filter(Boolean))].sort().join(','), [holdings]);
  const [quotes, setQuotes] = useState<Record<string, PriceQuote>>({});
  // Outcome of the last price check: when Yahoo last answered, or failed.
  const [check, setCheck] = useState<{ checkedAt: string } | 'failed' | null>(null);
  useEffect(() => {
    if (demoMode || !isinKey) return;
    let cancelled = false;
    fetch(`/api/prices?isin=${encodeURIComponent(isinKey)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled) return;
        if (!d || typeof d.prices !== 'object' || d.prices === null) { setCheck('failed'); return; }
        setQuotes(d.prices);
        setCheck(!d.stale && typeof d.checkedAt === 'string' ? { checkedAt: d.checkedAt } : 'failed');
      })
      .catch(() => { if (!cancelled) setCheck('failed'); });
    return () => { cancelled = true; };
  }, [isinKey, demoMode]);
  const estimate = useMemo(() => estimateHoldings(holdings.accounts, quotes, holdings.importedAt), [holdings.accounts, quotes, holdings.importedAt]);
  const estimated = estimate.priced.size > 0;
  const shown = useMemo(() => ({ ...holdings, accounts: estimate.accounts }), [holdings, estimate.accounts]);

  const items = useMemo(() => holdingsFor(shown, 'portfolio'), [shown]);
  const importedValue = useMemo(() => sumHoldings(holdingsFor(holdings, 'portfolio').map(i => i.holding)).value, [holdings]);
  const totals = useMemo(() => sumHoldings(items.map(i => i.holding)), [items]);
  const fee = useMemo(() => yearlyFundFee(items.map(i => i.holding)), [items]);
  const change = useMemo(() => changeSinceLastImport(holdings.history), [holdings.history]);
  const chartData = useMemo(
    () => holdings.history.map(p => ({ label: shortDate(p.date), value: p.value, cost: p.cost })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- shortDate only depends on dateLocale
    [holdings.history, dateLocale],
  );
  const rows = useMemo(() => [...items].sort((a, b) => b.holding.value - a.holding.value), [items]);
  // Value minus the provider's net deposits: the gain since the account opened.
  const sinceStart = useMemo(() => returnSinceStart(shown.accounts), [shown.accounts]);
  // Cash-flow tiles, over the portfolio accounts a transactions import covers.
  const flowTiles = useMemo(() => {
    const flows = holdings.flows ?? {};
    const accounts = shown.accounts.filter(a => a.target === 'portfolio' && Object.prototype.hasOwnProperty.call(flows, a.id));
    const ids = accounts.map(a => a.id);
    const net = netDeposits(flows, ids, new Set(accounts.filter(isAksjesparekonto).map(a => a.id)));
    if (!net) return null;
    // Net deposits and return over the accounts whose deposits are known; the others are named.
    const value = sumHoldings(accounts.filter(a => net.known.includes(a.id)).flatMap(a => a.holdings)).value;
    const unknown = accounts.filter(a => net.unknown.includes(a.id)).map(a => accountLabel(a, t.holdings.modal.accountFallback)).join(', ');
    const now = new Date();
    return {
      net,
      unknown,
      total: net.known.length > 0 ? totalReturn(value, net.amount) : null,
      dividends: dividendsInYear(flows, ids, now.getFullYear()),
      saving: avgMonthlySaving(flows, ids, now),
    };
  }, [holdings.flows, shown.accounts, t.holdings.modal.accountFallback]);

  if (items.length === 0) return null;

  const positionCount = items.filter(i => i.holding.kind !== 'cash').length;
  const gainPct = returnPct(items.map(i => i.holding));
  const signed = (v: number) => `${v >= 0 ? '+' : '−'}${formatCurrencyShort(Math.abs(v))}`;
  const provider = PROVIDER_NAME[holdings.provider ?? ''] ?? holdings.provider ?? '';
  const approx = (s: string) => (estimated ? `≈ ${s}` : s);
  const priceDay = (at: string) => (isToday(parseISO(at)) ? c.today : shortDate(at.slice(0, 10)));
  const pricesAt = estimate.at ? ` · ${c.pricesAt.replace('{when}', `${priceDay(estimate.at)} ${format(parseISO(estimate.at), 'HH:mm')}`)}` : '';
  const dot = (color: string) => <span aria-hidden className="inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle" style={{ background: color }} />;
  const checkLabel = estimated || !check ? null : check === 'failed'
    ? <> · <span style={{ color: 'var(--text-2)' }}>{dot('var(--warning)')}{c.pricesFailed}</span></>
    : <> · <span style={{ color: 'var(--text-2)' }}>{dot('var(--positive)')}{c.pricesChecked.replace('{time}', format(parseISO(check.checkedAt), 'HH:mm'))}</span></>;
  const note = estimated ? c.estimatedNote : check === 'failed' ? c.failedNote : check ? c.checkedNote : c.staleNote;

  return (
    <Card padding="none" className="p-5 md:p-7 space-y-6">
      <div className="flex items-center justify-between gap-3 pb-4 border-b border-[var(--border)] flex-wrap">
        <div className="flex items-center gap-2">
          <Briefcase size={14} strokeWidth={2} className="text-[var(--text-2)]" />
          <SectionLabel>{c.title}</SectionLabel>
        </div>
        <div className="flex items-center gap-3">
          {holdings.importedAt && (
            <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>
              {c.lastImport.replace('{date}', format(parseISO(holdings.importedAt), 'd. MMM yyyy', { locale: dateLocale })).replace('{provider}', provider)}{estimated && pricesAt}{checkLabel}
            </span>
          )}
          <Button size="sm" variant="secondary" leadingIcon={<Download size={13} />} onClick={onImport}>{c.reimport}</Button>
        </div>
      </div>

      <div className={`grid gap-6 ${chartData.length >= 2 ? 'lg:grid-cols-[1.3fr_1fr]' : ''}`}>
        {chartData.length >= 2 && (
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] mb-3" style={{ color: 'var(--text-2)' }}>{c.history}</div>
            <div role="img" aria-label={c.history} className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 8, left: 4, bottom: 4 }}>
                  <CartesianGrid {...GRID_PROPS} vertical={false} />
                  <XAxis dataKey="label" {...AXIS_PROPS} interval="preserveStartEnd" minTickGap={24} />
                  <YAxis tickFormatter={formatCurrencyShort} {...AXIS_PROPS_Y} width={64} domain={['auto', 'auto']} />
                  <Tooltip content={<ChartTooltip valueFormatter={formatCurrencyShort} labelFormatter={(l) => String(l)} />} />
                  <Area isAnimationActive={!reduced} type="monotone" dataKey="value" name={c.historyValue} stroke={CHART.forestLight} strokeWidth={2} fill={CHART.forest} fillOpacity={0.35} dot={{ r: 3, fill: CHART.forestLight }} />
                  <Line isAnimationActive={!reduced} type="monotone" dataKey="cost" name={c.historyCost} stroke={CHART.textSoft} strokeWidth={1.5} strokeDasharray="4 4" dot={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="flex gap-4 text-[11px] mt-1" style={{ color: 'var(--text-2)' }}>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: 'var(--forest-light)' }} />{c.historyValue}</span>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: 'var(--text-2)' }} />{c.historyCost}</span>
              <span style={{ color: 'var(--text-3)' }}>{c.historyHint}</span>
            </div>
          </div>
        )}
        <div className={`grid gap-3 content-start ${chartData.length >= 2 ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
          <SummaryTile
            label={c.marketValue}
            value={approx(formatCurrencyShort(totals.value))}
            sub={estimated
              ? c.estimatedSub.replace('{value}', formatCurrencyShort(importedValue))
              : c.marketValueSub.replace('{cost}', formatCurrencyShort(totals.cost)).replace('{n}', String(positionCount))}
          />
          {sinceStart !== null ? (
            <SummaryTile
              label={c.sinceStart}
              value={approx(signed(sinceStart))}
              sub={c.sinceStartSub.replace('{gain}', signed(totals.gain)).replace('{pct}', signedPct(gainPct))}
              color={toneColor(sinceStart)}
              subColor={toneColor(sinceStart)}
            />
          ) : (
            <SummaryTile
              label={c.unrealized}
              value={approx(signed(totals.gain))}
              sub={signedPct(gainPct)}
              color={toneColor(totals.gain)}
              subColor={toneColor(totals.gain)}
            />
          )}
          <SummaryTile
            label={c.sinceLast}
            value={change ? signed(change.delta) : '—'}
            sub={change ? `${shortDate(change.from)} → ${shortDate(change.to)}` : c.sinceLastNone}
            color={toneColor(change?.delta)}
            subColor={toneColor(change?.delta)}
          />
          <SummaryTile
            label={c.fee}
            value={fee ? `≈ ${formatCurrencyShort(fee.kr)}` : '—'}
            sub={fee ? c.feeSub.replace('{pct}', `${numberFmt.format(Math.round(fee.avgPct * 100) / 100)} %`) : c.feeUnknown}
          />
        </div>
      </div>

      {flowTiles && (
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
          <SummaryTile
            label={c.netDeposits}
            value={flowTiles.net.known.length > 0 ? formatCurrencyShort(flowTiles.net.amount) : '—'}
            sub={flowTiles.unknown ? c.depositsUnknownSub.replace('{accounts}', flowTiles.unknown) : c.netDepositsSub}
          />
          {sinceStart === null && <SummaryTile
            label={c.totalReturn}
            value={flowTiles.total === null ? '—' : signed(flowTiles.total)}
            sub={[
              flowTiles.net.from ? c.totalReturnSub.replace('{date}', format(parseISO(flowTiles.net.from), 'd. MMMM yyyy', { locale: dateLocale })) : '',
              flowTiles.unknown ? c.depositsUnknownSub.replace('{accounts}', flowTiles.unknown) : '',
            ].filter(Boolean).join(' ')}
            color={toneColor(flowTiles.total)}
            subColor={toneColor(flowTiles.total)}
          />}
          <SummaryTile label={c.dividends} value={formatCurrencyShort(flowTiles.dividends ?? 0)} sub={c.dividendsSub} />
          <SummaryTile label={c.saving} value={flowTiles.saving === null ? '—' : formatCurrencyShort(flowTiles.saving)} sub={c.savingSub} />
        </div>
      )}

      <div>
        <div className="text-[11px] font-semibold uppercase tracking-[0.12em] mb-2" style={{ color: 'var(--text-2)' }}>{c.positionsTitle}</div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] min-w-[720px]">
            <thead>
              <tr className="text-[10px] font-semibold uppercase tracking-[0.1em] border-b border-[var(--border)]" style={{ color: 'var(--text-3)' }}>
                <th className="text-left font-semibold py-2">{c.colName}</th>
                <th className="text-left font-semibold py-2">{c.colAccount}</th>
                <th className="text-right font-semibold py-2">{c.colQty}</th>
                <th className="text-right font-semibold py-2">{c.colAvg}</th>
                <th className="text-right font-semibold py-2">{c.colLast}</th>
                <th className="text-right font-semibold py-2">{c.colValue}</th>
                <th className="text-right font-semibold py-2">{c.colShare}</th>
                <th className="text-right font-semibold py-2">{c.colReturn}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ account, holding: hd }, i) => {
                const gain = hd.value - hd.cost;
                const pct = returnPct([hd]);
                const share = shareOfTotal(hd.value, totals.value);
                const name = hd.kind === 'cash' ? t.holdings.kinds.cash : hd.name || t.holdings.kindSingular[hd.kind];
                const sub = [t.holdings.kindSingular[hd.kind], hd.market ?? hd.currency].filter(Boolean).join(' · ');
                const dash = <span style={{ color: 'var(--text-3)' }}>–</span>;
                const live = estimate.priced.has(hd);
                return (
                  <tr key={`${account.id}-${i}`} className="border-b border-[var(--border)] last:border-0">
                    <td className="py-2.5 pr-3">
                      <span className="flex items-center gap-2.5">
                        <HoldingIcon kind={hd.kind} />
                        <span className="min-w-0">
                          <span className="block text-[var(--text-1)] [overflow-wrap:anywhere]">{name}</span>
                          {hd.kind !== 'cash' && <span className="block text-[10px] font-semibold uppercase tracking-[0.04em]" style={{ color: 'var(--text-3)' }}>{sub}</span>}
                        </span>
                      </span>
                    </td>
                    <td className="py-2.5 pr-3" style={{ color: 'var(--text-2)' }}>{accountLabel(account, t.holdings.modal.accountFallback)}</td>
                    <td className="py-2.5 text-right font-mono">{hd.quantity !== undefined ? numberFmt.format(hd.quantity) : dash}</td>
                    <td className="py-2.5 text-right font-mono">{hd.avgPrice !== undefined ? numberFmt.format(hd.avgPrice) : dash}</td>
                    <td className="py-2.5 text-right font-mono">
                      {hd.lastPrice !== undefined ? numberFmt.format(hd.lastPrice) : dash}
                      {live && estimate.at && <span className="block text-[10px]" style={{ color: 'var(--accent)' }}>{priceDay(quotes[hd.isin ?? '']?.at ?? estimate.at)}</span>}
                    </td>
                    <td className="py-2.5 text-right font-mono text-[var(--text-1)] whitespace-nowrap">{live ? `≈ ${formatCurrencyShort(hd.value)}` : formatCurrencyShort(hd.value)}</td>
                    <td className="py-2.5 text-right font-mono whitespace-nowrap">
                      <span className="inline-block w-10 h-1 rounded-full mr-2 align-middle overflow-hidden" style={{ background: 'var(--bg-raised)' }}>
                        <span className="block h-full" style={{ width: `${share * 100}%`, background: 'var(--forest-light)' }} />
                      </span>
                      {Math.round(share * 100)} %
                    </td>
                    <td className="py-2.5 text-right font-mono whitespace-nowrap">
                      {pct === null ? dash : (
                        <>
                          <span className="block" style={{ color: gain >= 0 ? 'var(--positive)' : 'var(--negative)' }}>{signed(gain)}</span>
                          <span className="block text-[10px]" style={{ color: gain >= 0 ? 'var(--positive)' : 'var(--negative)' }}>{signedPct(pct)}</span>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] mt-3" style={{ color: 'var(--text-3)' }}>{note}</p>
      </div>
    </Card>
  );
}
