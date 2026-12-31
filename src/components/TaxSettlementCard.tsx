import { useMemo } from 'react';
import { BarChart, Bar, Cell, LabelList, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts';
import { Landmark } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';
import { DeltaChip } from './ui/DeltaChip';
import { ResponsiveContainer } from './charts/ResponsiveContainer';
import ChartTooltip from './ChartTooltip';
import { CHART, AXIS_PROPS, AXIS_PROPS_Y, GRID_PROPS } from '../lib/chartColors';
import { formatAxisInt } from '../lib/format';
import { averageSettlement, formatSignedThousands, hadTax, settlementRows } from '../lib/skatteetaten/settlements';
import { intlLocale } from '../i18n/locale';

const BAR_GAP = 2;

/**
 * The year review's «Skatteoppgjør»: per year the tax withheld against the
 * assessed tax, from the last Skatteetaten import. Renders nothing without
 * settlements. `year` is the page's selected year, drawn at full strength.
 */
export default function TaxSettlementCard({ year }: { year: number }) {
  const { t, lang, formatCurrencyShort, skatteetaten } = useFinance();
  const ty = t.yearReview;
  const reduced = useReducedMotion();
  const locale = intlLocale(lang);

  const rows = useMemo(() => settlementRows(skatteetaten?.settlements), [skatteetaten]);
  const avg = useMemo(() => averageSettlement(skatteetaten?.settlements), [skatteetaten]);
  const chartData = useMemo(() => rows.filter(hadTax).map((r) => ({
    label: String(r.year),
    year: r.year,
    assessedTax: Math.round(r.assessedTax),
    withheld: Math.round(r.withheld),
    result: r.result,
  })), [rows]);

  if (rows.length === 0) return null;

  const signedKr = (n: number) => {
    const r = Math.round(n);
    return r === 0 ? formatCurrencyShort(0) : `${r > 0 ? '+' : '−'}${formatCurrencyShort(Math.abs(r))}`;
  };
  const resultColor = (n: number) => (Math.round(n) > 0 ? 'var(--positive)' : Math.round(n) < 0 ? 'var(--negative)' : 'var(--text-2)');
  const opacity = (y: number) => (y === year ? 1 : 0.4);

  // The result label sits over the middle of a year's pair of bars, drawn by
  // whichever bar is taller so it clears both.
  const resultLabel = (series: 'assessedTax' | 'withheld') => function ResultLabel(props: {
    x?: number | string; y?: number | string; width?: number | string; index?: number;
  }) {
    const d = chartData[props.index ?? -1];
    if (!d) return null;
    const taller = d.withheld >= d.assessedTax ? 'withheld' : 'assessedTax';
    if (series !== taller) return null;
    const x = Number(props.x), w = Number(props.width), y = Number(props.y);
    const cx = series === 'assessedTax' ? x + w + BAR_GAP / 2 : x - BAR_GAP / 2;
    const r = Math.round(d.result);
    const fill = r > 0 ? CHART.forestLight : r < 0 ? CHART.rustLight : CHART.textSoft;
    return (
      <text x={cx} y={y - 6} textAnchor="middle" fontSize={11} fontWeight={600} fill={fill} opacity={opacity(d.year)}>
        {formatSignedThousands(d.result, locale)}
      </text>
    );
  };

  const pillText = avg && (avg.average >= 0 ? ty.settlementAvgRefund : ty.settlementAvgRestskatt)
    .replace('{from}', String(avg.firstYear))
    .replace('{to}', String(avg.lastYear))
    .replace('{amount}', avg.average >= 0 ? signedKr(avg.average) : formatCurrencyShort(Math.abs(Math.round(avg.average))));

  return (
    <Card padding="lg">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4 mb-4 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="min-w-0">
          <SectionLabel as="h2" icon={<Landmark />}>{ty.settlementTitle}</SectionLabel>
          <p className="mt-1 text-[13px]" style={{ color: 'var(--text-2)' }}>{ty.settlementSub}</p>
        </div>
        {avg && pillText && <DeltaChip tone={avg.average >= 0 ? 'positive' : 'warning'}>{pillText}</DeltaChip>}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {chartData.length > 0 && (
          <div role="img" aria-label={ty.settlementChartAria} className="w-full h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 22, right: 8, left: 4, bottom: 4 }} barGap={BAR_GAP}>
                <CartesianGrid {...GRID_PROPS} vertical={false} />
                <XAxis dataKey="label" {...AXIS_PROPS} />
                <YAxis tickFormatter={formatAxisInt} {...AXIS_PROPS_Y} width={44} />
                <Tooltip cursor={{ fill: CHART.track }} content={<ChartTooltip />} />
                <Legend wrapperStyle={{ fontSize: 11 }} itemSorter={null} />
                <Bar isAnimationActive={!reduced} name={ty.settlementAssessed} dataKey="assessedTax" fill={CHART.teal} radius={[2, 2, 0, 0]} maxBarSize={22}>
                  {chartData.map((d) => <Cell key={d.year} fillOpacity={opacity(d.year)} />)}
                  <LabelList content={resultLabel('assessedTax')} />
                </Bar>
                <Bar isAnimationActive={!reduced} name={ty.settlementWithheld} dataKey="withheld" fill={CHART.forestLight} radius={[2, 2, 0, 0]} maxBarSize={22}>
                  {chartData.map((d) => <Cell key={d.year} fillOpacity={opacity(d.year)} />)}
                  <LabelList content={resultLabel('withheld')} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}

        <div className="min-w-0">
          <div className="overflow-x-auto">
            <table className="w-full text-[12px] tabular-nums">
              <thead>
                <tr style={{ color: 'var(--text-3)' }} className="text-left">
                  <th scope="col" className="font-medium pb-2">{ty.year}</th>
                  <th scope="col" className="font-medium pb-2 pl-3 text-right">{ty.income}</th>
                  <th scope="col" className="font-medium pb-2 pl-3 text-right">{ty.settlementAssessedShort}</th>
                  <th scope="col" className="font-medium pb-2 pl-3 text-right">{ty.settlementWithheld}</th>
                  <th scope="col" className="font-medium pb-2 pl-3 text-right">{ty.settlementResult}</th>
                </tr>
              </thead>
              <tbody>
                {[...rows].reverse().map((r) => (
                  <tr key={r.year} className="border-t" style={{ borderColor: 'var(--border)' }}>
                    <td className="py-1.5" style={{ color: r.year === year ? 'var(--text-1)' : 'var(--text-2)', fontWeight: r.year === year ? 600 : undefined }}>{r.year}</td>
                    <td className="py-1.5 pl-3 text-right font-mono whitespace-nowrap" style={{ color: 'var(--text-2)' }}>{formatCurrencyShort(Math.round(r.income))}</td>
                    <td className="py-1.5 pl-3 text-right font-mono whitespace-nowrap" style={{ color: 'var(--text-2)' }}>{formatCurrencyShort(Math.round(r.assessedTax))}</td>
                    <td className="py-1.5 pl-3 text-right font-mono whitespace-nowrap" style={{ color: 'var(--text-2)' }}>{formatCurrencyShort(Math.round(r.withheld))}</td>
                    <td className="py-1.5 pl-3 text-right font-mono whitespace-nowrap" style={{ color: resultColor(r.result) }}>{signedKr(r.result)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[11px]" style={{ color: 'var(--text-3)' }}>{ty.settlementNote}</p>
        </div>
      </div>
    </Card>
  );
}
