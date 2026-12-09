import { useMemo } from 'react';
import { RadialBarChart, RadialBar, PolarAngleAxis } from 'recharts';
import { ResponsiveContainer } from './ResponsiveContainer';
import { useFinance } from '../../context/FinanceContext';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { calcEmergencyFundStatus } from '../../lib/calculations';
import { essentialMonthlyExpenses } from '../../lib/fixedExpenseTotals';
import { bufferSplit } from '../../lib/bufferEarmarks';
import { currentMonthKey } from '../../lib/date';
import { bufferBandFor } from '../../lib/profile';
import { CHART } from '../../lib/chartColors';

const STATUS_COLOR = { low: CHART.rust, adequate: CHART.brass, strong: CHART.forestLight } as const;

/**
 * Emergency-fund runway as a radial gauge: months of *essential* expenses the
 * buffer account covers, against the 3–6 month band (or the band the risk profile sets, see bufferBandFor). Discretionary
 * subscriptions are excluded from the denominator (you'd cancel them in a real
 * emergency), so the runway reflects the spend you actually can't drop.
 */
export default function EmergencyFundGauge() {
  const { t, assets, fixedExpenses, profile } = useFinance();
  const reduced = useReducedMotion();

  const nowKey = currentMonthKey();
  const ef = useMemo(
    // Only the free part of the buffer: earmarks are set aside for known costs.
    () => {
      const band = bufferBandFor(profile);
      return calcEmergencyFundStatus(
        bufferSplit(assets.bufferAccount, assets.bufferEarmarks, nowKey).free,
        essentialMonthlyExpenses(fixedExpenses),
        band.minMonths,
        band.targetMonths,
      );
    },
    [assets.bufferAccount, assets.bufferEarmarks, fixedExpenses, profile, nowKey],
  );

  const finite = Number.isFinite(ef.monthsCovered);
  const color = STATUS_COLOR[ef.status];
  const shown = finite ? Math.min(ef.monthsCovered, ef.targetMonths) : ef.targetMonths;
  const data = [{ name: 'covered', value: shown, fill: color }];
  const mo = t.common.moAbbr;

  return (
    <div className="relative h-full w-full">
      <div role="img" aria-label={t.charts.aria.emergencyFund} className="h-full w-full">
      <ResponsiveContainer width="100%" height="100%">
        <RadialBarChart
          data={data}
          startAngle={220}
          endAngle={-40}
          innerRadius="72%"
          outerRadius="100%"
          barSize={12}
        >
          <PolarAngleAxis type="number" domain={[0, ef.targetMonths]} angleAxisId={0} tick={false} />
          <RadialBar isAnimationActive={!reduced} dataKey="value" cornerRadius={8} background={{ fill: CHART.track }} angleAxisId={0} />
        </RadialBarChart>
      </ResponsiveContainer>
      </div>
      <div className="absolute inset-0 grid place-items-center pointer-events-none">
        <div className="text-center">
          <div className="text-[24px] font-mono font-semibold leading-none" style={{ color: 'var(--text-1)' }}>
            {finite ? `${ef.monthsCovered.toFixed(1)}` : '∞'}
          </div>
          <div className="text-[10px] uppercase tracking-[0.08em] mt-1" style={{ color: 'var(--text-3)' }}>
            {mo} · {t.charts.covered}
          </div>
        </div>
      </div>
    </div>
  );
}
