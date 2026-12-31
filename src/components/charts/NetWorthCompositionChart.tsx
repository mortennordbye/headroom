import { useMemo } from 'react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { ResponsiveContainer } from './ResponsiveContainer';
import { format, parse } from 'date-fns';
import { useFinance } from '../../context/FinanceContext';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { computeEquityBreakdown } from '../../lib/equity';
import ChartTooltip from '../ChartTooltip';
import { CHART, ASSET_CHART, AXIS_PROPS, AXIS_PROPS_Y, GRID_PROPS } from '../../lib/chartColors';
import { dateFnsLocale } from '../../i18n/locale';
import { formatAxisInt } from '../../lib/format';

/**
 * How net-worth composition (stocks / house equity / crypto / cash) has shifted
 * over time, from monthly balance snapshots plus the live current month. Only
 * months with a recorded snapshot appear, so the series is sparse until a few
 * months accumulate.
 */
export default function NetWorthCompositionChart() {
  const { t, lang, balanceSnapshots, assets, currentMonth } = useFinance();
  const reduced = useReducedMotion();
  const dateLocale = dateFnsLocale(lang);

  const data = useMemo(() => {
    const curKey = format(currentMonth, 'yyyy-MM');
    const keys = Array.from(new Set([...Object.keys(balanceSnapshots), curKey])).sort();
    return keys.map(key => {
      const a = key === curKey ? assets : (balanceSnapshots[key]?.assets ?? assets);
      const eq = computeEquityBreakdown(a);
      return {
        label: format(parse(key, 'yyyy-MM', new Date()), 'MMM yy', { locale: dateLocale }),
        stocks: Math.round(eq.netInvestment),
        house: Math.round(eq.houseEquity),
        crypto: Math.round(eq.netCrypto),
        cash: Math.round(eq.savingsTotal + a.bsu + a.bufferAccount),
        companies: Math.round(eq.companies),
      };
    });
  }, [balanceSnapshots, assets, currentMonth, dateLocale]);

  if (data.length < 2) {
    return (
      <div className="h-full w-full grid place-items-center text-center text-[12px] px-6" style={{ color: 'var(--text-3)' }}>
        {t.charts.buildsOverTime}
      </div>
    );
  }

  const areas: Array<{ key: 'stocks' | 'house' | 'crypto' | 'cash' | 'companies'; name: string; color: string }> = [
    { key: 'house', name: t.charts.house, color: ASSET_CHART.house },
    { key: 'stocks', name: t.charts.stocks, color: ASSET_CHART.stocks },
    { key: 'cash', name: t.charts.cash, color: ASSET_CHART.cash },
    { key: 'crypto', name: t.charts.crypto, color: ASSET_CHART.crypto },
    // Only once some month has companies, so the legend stays as it was without them.
    ...(data.some(d => d.companies !== 0) ? [{ key: 'companies' as const, name: t.charts.companies, color: ASSET_CHART.companies }] : []),
  ];

  return (
    <div role="img" aria-label={t.charts.aria.netWorthComposition} className="w-full h-full">
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 4, bottom: 4 }}>
        <CartesianGrid {...GRID_PROPS} vertical={false} />
        <XAxis dataKey="label" {...AXIS_PROPS} />
        <YAxis tickFormatter={formatAxisInt} {...AXIS_PROPS_Y} width={44} />
        <Tooltip cursor={{ stroke: CHART.rule }} content={<ChartTooltip />} />
        {areas.map(a => (
          <Area
            key={a.key}
            isAnimationActive={!reduced}
            type="monotone"
            dataKey={a.key}
            name={a.name}
            stackId="1"
            stroke={a.color}
            fill={a.color}
            fillOpacity={0.28}
            strokeWidth={1.5}
          />
        ))}
      </AreaChart>
    </ResponsiveContainer>
    </div>
  );
}
