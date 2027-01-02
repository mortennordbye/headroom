import { useSyncExternalStore } from 'react';
import {
  BarChart, Bar, Cell, LabelList, ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ReferenceDot,
} from 'recharts';
import { ResponsiveContainer } from '../charts/ResponsiveContainer';
import ChartTooltip from '../ChartTooltip';
import { useFinance } from '../../context/FinanceContext';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { CHART, AXIS_PROPS, AXIS_PROPS_Y, GRID_PROPS } from '../../lib/chartColors';
import { niceTicks } from '../../lib/format';
import type { CompanyCashYear } from '../../lib/company/companyCash';
import type { CompanyHireResult } from '../../lib/company/companyHireResult';
import { useCompanyFormat } from './companyFormat';
import type { BreakEven, HourWaterfall, CurvePoint } from '../../lib/company/companyCost';
import { intlLocale } from '../../i18n/locale';

const NARROW = '(max-width: 639px)';
const subscribeNarrow = (cb: () => void) => {
  const mq = window.matchMedia(NARROW);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
/** True below Tailwind's `sm` breakpoint, where 8 columns do not fit. */
function useNarrow(): boolean {
  return useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);
}

interface Step {
  label: string;
  hint: string;
  value: number;          // signed kr per hour
  range: [number, number];
  color: string;
  valueLabel: string;
}

/** "Hvor går timeprisen?": one billable hour from list price to the result before bonus and tax. */
export function HourWaterfallChart({ w, salaryHint, realizationPct }: { w: HourWaterfall; salaryHint: string; realizationPct: number }) {
  const { t, lang } = useFinance();
  const c = t.companyModel;
  const reduced = useReducedMotion();
  const narrow = useNarrow();
  const locale = intlLocale(lang);
  const nf = (v: number) => Math.round(Math.abs(v)).toLocaleString(locale);
  const signed = (v: number) => `${v < 0 ? '−' : '+'}${nf(v)}`;

  const steps: Step[] = [];
  let run = 0;
  const total = (label: string, hint: string, v: number, color: string, showSign = false) => {
    run = v;
    steps.push({ label, hint, value: v, range: [Math.min(0, v), Math.max(0, v)], color, valueLabel: showSign ? signed(v) : nf(v) });
  };
  const delta = (label: string, hint: string, v: number, color: string) => {
    const next = run + v;
    steps.push({ label, hint, value: v, range: [Math.min(run, next), Math.max(run, next)], color, valueLabel: signed(v) });
    run = next;
  };
  total(c.wfList, c.wfListHint, w.listRate, CHART.brass);
  delta(c.wfRealization, c.wfRealizationHint.replace('{pct}', String(Math.round(realizationPct))), -w.realizationLoss, CHART.rust);
  total(c.wfBilled, c.wfBilledHint, w.billed, CHART.brass);
  delta(c.wfSalary, salaryHint, -w.salary, CHART.text1);
  delta(c.wfOnCosts, c.wfOnCostsHint, -w.onCosts, CHART.teal);
  delta(c.wfSupport, c.wfSupportHint, -w.support, CHART.teal);
  delta(c.wfOther, c.wfOtherHint, -w.other, CHART.teal);
  const resultPct = w.billed > 0 ? Math.round(w.result / w.billed * 100) : 0;
  total(c.wfResult, c.wfResultHint.replace('{pct}', String(resultPct)), w.result, w.result >= 0 ? CHART.forestLight : CHART.rust, true);

  const wfTicks = niceTicks(Math.min(...steps.map((s) => s.range[0])), Math.max(...steps.map((s) => s.range[1])), 4);

  const tooltip = ({ active, payload }: { active?: boolean; payload?: ReadonlyArray<{ payload?: Step }> }) => {
    const s = payload?.[0]?.payload;
    if (!active || !s) return null;
    return (
      <ChartTooltip
        active
        payload={[{ value: s.value }]}
        title={s.label}
        hideNames
        valueFormatter={(v) => `${signed(v)} kr/${t.common.hourUnit}`}
        extra={s.hint}
      />
    );
  };

  if (narrow) {
    return (
      <div style={{ height: steps.length * 34 + 16 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={steps} layout="vertical" margin={{ top: 4, right: 52, left: 4, bottom: 4 }}>
            <XAxis type="number" hide domain={['dataMin', 'dataMax']} />
            <YAxis type="category" dataKey="label" {...AXIS_PROPS} width={112} interval={0} />
            <Tooltip content={tooltip} cursor={{ fill: CHART.surface2 }} />
            <Bar dataKey="range" isAnimationActive={!reduced} radius={3} barSize={14}>
              {steps.map((s) => <Cell key={s.label} fill={s.color} />)}
              <LabelList dataKey="valueLabel" position="right" style={{ fontSize: 11, fill: CHART.text1, fontWeight: 600 }} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    );
  }

  return (
    <div style={{ height: 300 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={steps} margin={{ top: 24, right: 8, left: 4, bottom: 4 }}>
          <CartesianGrid {...GRID_PROPS} vertical={false} />
          <XAxis dataKey="label" {...AXIS_PROPS} interval={0} tick={{ fontSize: 11, fill: CHART.textSoft }} height={40} />
          <YAxis
            {...AXIS_PROPS_Y} width={48} ticks={wfTicks} domain={[wfTicks[0], wfTicks[wfTicks.length - 1]]}
            tickFormatter={(v: number) => Math.round(v).toLocaleString(locale)}
          />
          <Tooltip content={tooltip} cursor={{ fill: CHART.surface2 }} />
          <ReferenceLine y={0} stroke={CHART.textDim} />
          <Bar dataKey="range" isAnimationActive={!reduced} radius={3} maxBarSize={64}>
            {steps.map((s) => <Cell key={s.label} fill={s.color} />)}
            <LabelList dataKey="valueLabel" position="top" style={{ fontSize: 11, fill: CHART.text1, fontWeight: 600 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** EBIT against the delivery staff's mean billable share, now (with levers) and at the baseline. */
export function UtilizationCurveChart({
  points, nowUtil, nowEbit, baseUtil, baseEbit, breakEven,
}: {
  points: CurvePoint[];
  nowUtil: number;
  nowEbit: number;
  baseUtil: number;
  baseEbit: number;
  breakEven: BreakEven | null;
}) {
  const { t, lang, formatCurrencyShort } = useFinance();
  const c = t.companyModel;
  const { amount, nf } = useCompanyFormat();
  const reduced = useReducedMotion();
  const locale = intlLocale(lang);
  const values = points.flatMap((p) => [p.ebit, p.baselineEbit]);
  const yTicks = niceTicks(Math.min(...values), Math.max(...values));
  const lo = yTicks[0];
  const hi = yTicks[yTicks.length - 1];
  // No-break space, so Recharts does not wrap "−10 mill" onto two lines.
  const millions = (v: number) => c.millions.replace('{v}', (v / 1e6).toLocaleString(locale, { maximumFractionDigits: 1 })).replace(/ /g, ' ');
  // Where 0 sits in the area's own range (its values only), to split green / rust.
  const aHi = Math.max(...points.map((p) => p.ebit), 0);
  const aLo = Math.min(...points.map((p) => p.ebit), 0);
  const zeroAt = aHi - aLo > 0 ? aHi / (aHi - aLo) : 1;
  const from = points[0]?.utilizationPct ?? 50;
  const to = points[points.length - 1]?.utilizationPct ?? 95;
  const inRange = (u: number) => u >= from && u <= to;
  // Where the profit starts and, on a commission that costs more than the hour brings in, where it ends.
  const limits = ([
    { x: breakEven?.utilizationPct, text: c.curveBreakEven, position: 'insideTopRight' },
    { x: breakEven?.maxUtilizationPct, text: c.curveProfitMax, position: 'insideBottomRight' },
  ] as const).flatMap((l) => (l.x != null && inRange(l.x) ? [{ ...l, x: l.x }] : []));

  return (
    <div role="img" aria-label={c.curveAria.replace('{ebit}', amount(nowEbit)).replace('{pct}', nf(nowUtil))} style={{ height: 280 }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={points} margin={{ top: 22, right: 12, left: 4, bottom: 4 }}>
          <defs>
            <linearGradient id="companyEbitSplit" x1="0" y1="0" x2="0" y2="1">
              <stop offset={zeroAt} stopColor={CHART.forest} stopOpacity={0.6} />
              <stop offset={zeroAt} stopColor={CHART.rust} stopOpacity={0.4} />
            </linearGradient>
          </defs>
          <CartesianGrid {...GRID_PROPS} vertical={false} />
          <XAxis
            dataKey="utilizationPct" type="number" domain={[from, to]} {...AXIS_PROPS}
            ticks={[0, 10, 20, 30, 40, 50, 60, 70, 80, 90].filter(inRange)} tickFormatter={(v: number) => `${v} %`}
          />
          <YAxis {...AXIS_PROPS_Y} width={60} domain={[lo, hi]} ticks={yTicks} tickFormatter={millions} />
          <Tooltip
            content={
              <ChartTooltip
                valueFormatter={(v) => formatCurrencyShort(v)}
                labelFormatter={(l) => c.curveTooltip.replace('{pct}', String(Math.round(Number(l))))}
              />
            }
          />
          <ReferenceLine y={0} stroke={CHART.textDim} />
          <Area
            dataKey="ebit" name={c.curveNow} type="linear" stroke="none" fill="url(#companyEbitSplit)"
            baseValue={0} isAnimationActive={!reduced} tooltipType="none"
          />
          <Line dataKey="baselineEbit" name={c.curveBaseline} type="linear" stroke={CHART.textSoft} strokeWidth={1.5} strokeDasharray="5 4" dot={false} isAnimationActive={!reduced} />
          <Line dataKey="ebit" name={c.curveNow} type="linear" stroke={CHART.forestLight} strokeWidth={2} dot={false} isAnimationActive={!reduced} />
          {limits.map(({ x, text, position }) => (
            <ReferenceLine
              key={position} x={x} stroke={CHART.rust} strokeDasharray="3 3"
              label={{ value: text.replace('{pct}', String(Math.round(x))), position, fill: CHART.rustLight, fontSize: 11 }}
            />
          ))}
          {inRange(baseUtil) && <ReferenceDot x={baseUtil} y={baseEbit} r={4} fill={CHART.bgCard} stroke={CHART.textSoft} strokeWidth={1.5} />}
          {inRange(nowUtil) && <ReferenceDot x={nowUtil} y={nowEbit} r={6} fill={CHART.brass} stroke={CHART.bgCard} strokeWidth={2} />}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/** "Saldo ved månedens slutt": a bar per month, the buffer goal, and the baseline when it is not the same. The lowest month has its figure. */
export function CashBalanceChart({ cash, baseline }: { cash: CompanyCashYear; baseline: CompanyCashYear | null }) {
  const { t, formatCurrencyShort } = useFinance();
  const c = t.companyModel;
  const { month, mill, amount, nf } = useCompanyFormat();
  const reduced = useReducedMotion();
  const narrow = useNarrow();
  const data = cash.months.map((m, i) => ({ month: m.month, balance: m.balance, baseline: baseline?.months[i].balance }));
  const values = [cash.goal, ...data.flatMap((d) => [d.balance, d.baseline ?? 0])];
  const yTicks = niceTicks(Math.min(...values), Math.max(...values));
  // No-break space, so Recharts does not wrap "−10 mill" onto two lines.
  const tick = (v: number) => mill(v, Number.isInteger(v / 1e6) ? 0 : 1).replace(/ /g, '\u00a0');
  // Below 0,1 mill a tick in millions says nothing, so a small company gets whole kroner.
  const small = Math.max(...values.map(Math.abs)) < 500_000;

  return (
    <div
      role="img" style={{ height: narrow ? 220 : 240 }}
      aria-label={c.cash.chartAria.replace('{balance}', amount(cash.lowest.balance)).replace('{month}', month(cash.lowest.month))}
    >
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 16, right: 8, left: 4, bottom: 4 }}>
          <CartesianGrid {...GRID_PROPS} vertical={false} />
          <XAxis dataKey="month" {...AXIS_PROPS} interval={0} tickFormatter={(m: number) => (narrow ? month(m)[0].toUpperCase() : month(m, true))} />
          <YAxis {...AXIS_PROPS_Y} width={56} domain={[yTicks[0], yTicks[yTicks.length - 1]]} ticks={yTicks} tickFormatter={small ? (v: number) => nf(v) : tick} />
          <Tooltip
            cursor={{ fill: CHART.surface2 }}
            content={<ChartTooltip valueFormatter={(v) => formatCurrencyShort(v)} labelFormatter={(m) => month(Number(m))} />}
          />
          <Bar dataKey="balance" name={c.cash.balance} radius={3} maxBarSize={62} isAnimationActive={!reduced}>
            {data.map((d) => <Cell key={d.month} fill={d.balance < 0 ? CHART.rust : CHART.forest} />)}
            <LabelList
              dataKey="balance"
              content={({ x, y, width, height, index }) => (data[index ?? -1]?.month !== cash.lowest.month ? null : (
                <text
                  x={Number(x) + Number(width) / 2} y={Math.min(Number(y), Number(y) + Number(height)) - 7} textAnchor="middle"
                  fontSize={11} fontWeight={600} fill={CHART.text1} stroke={CHART.bgCard} strokeWidth={4} style={{ paintOrder: 'stroke' }}
                >
                  {amount(cash.lowest.balance)}
                </text>
              ))}
            />
          </Bar>
          <ReferenceLine y={0} stroke={CHART.textSoft} />
          {cash.goal > 0 && <ReferenceLine y={cash.goal} stroke={CHART.brass} strokeDasharray="5 4" />}
          {baseline && <Line dataKey="baseline" name={c.curveBaseline} type="linear" stroke={CHART.textSoft} strokeWidth={1.5} strokeDasharray="5 4" dot={false} isAnimationActive={!reduced} />}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/** At least this many months in the hire's chart; else to two months after the pay-back. */
const HIRE_CHART_MONTHS = 12;
/** The width the label "tjent inn" needs, px. */
const HIRE_LABEL = 60;

/** "Hva ansettelsen har gitt til nå": the running sum per month, with its lowest month and the pay-back marked. */
export function HireChart({ result }: { result: CompanyHireResult }) {
  const { t, formatCurrencyShort } = useFinance();
  const c = t.companyModel.hire;
  const { month, mill, nf, k } = useCompanyFormat();
  const reduced = useReducedMotion();
  const narrow = useNarrow();
  const { months, outlay, payBack } = result;
  const name = (m: { year: number; month: number }) => `${month(m.month)} ${m.year}`;
  const data = months.slice(0, payBack ? Math.max(HIRE_CHART_MONTHS, payBack.after + 2) : months.length).map((m, i) => ({ i, total: m.total }));
  const lowAt = outlay ? months.findIndex((m) => m.year === outlay.year && m.month === outlay.month) : -1;
  // Earned back from the first month: every bar is above 0, so there is nothing to mark.
  const backAt = payBack && outlay ? payBack.after - 1 : -1;
  const yTicks = niceTicks(Math.min(0, ...data.map((d) => d.total)), Math.max(0, ...data.map((d) => d.total)));
  // Steps below 0,1 mill need whole kroner. No-break space, so Recharts does not wrap "−0,6 mill" onto two lines.
  const tick = yTicks[1] - yTicks[0] < 100_000 ? (v: number) => nf(v) : (v: number) => mill(v).replace(/ /g, '\u00a0');

  return (
    <div
      role="img" style={{ height: narrow ? 200 : 210 }}
      aria-label={c.chartAria.replace('{low}', outlay ? `${formatCurrencyShort(-outlay.amount)}, ${name(outlay)}` : formatCurrencyShort(0)).replace('{back}', payBack ? name(payBack) : c.never)}
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 16, right: 8, left: 4, bottom: 4 }}>
          <CartesianGrid {...GRID_PROPS} vertical={false} />
          <XAxis
            dataKey="i" {...AXIS_PROPS} interval={data.length > 18 ? 2 : 0}
            tickFormatter={(i: number) => (narrow ? month(months[i].month)[0].toUpperCase() : month(months[i].month, true))}
          />
          <YAxis {...AXIS_PROPS_Y} width={60} domain={[yTicks[0], yTicks[yTicks.length - 1]]} ticks={yTicks} tickFormatter={tick} />
          <Tooltip
            cursor={{ fill: CHART.surface2 }}
            content={<ChartTooltip valueFormatter={(v) => formatCurrencyShort(v)} labelFormatter={(i) => name(months[Number(i)])} />}
          />
          <Bar dataKey="total" name={c.chartTotal} radius={3} maxBarSize={62} isAnimationActive={!reduced}>
            {data.map((d) => <Cell key={d.i} fill={d.total < 0 ? CHART.rust : CHART.forest} />)}
            <LabelList
              dataKey="total"
              content={({ x, y, width, height, index }) => {
                if (index === undefined || (index !== lowAt && index !== backAt)) return null;
                const [left, w] = [Number(x), Number(width)];
                const isBack = index === backAt;
                // The bars after the pay-back are higher, so on narrow bars its label ends at its own bar, over the ones below 0.
                const beside = isBack && w < HIRE_LABEL;
                // Close to the lowest month's label it goes one line up, and it stays clear of the axis.
                const lift = beside && (backAt - lowAt) * w < 1.5 * HIRE_LABEL ? 17 : 0;
                const fromFirst = beside ? left - index * w * 1.25 + HIRE_LABEL : 0;
                // The last bars have no room to the right of them.
                const atEnd = !isBack && w < HIRE_LABEL && index >= data.length - 2;
                return (
                  <text
                    x={beside ? Math.max(left + w, fromFirst) : atEnd ? left + w : left + w / 2} y={Math.min(Number(y), Number(y) + Number(height)) - 7 - lift} textAnchor={beside || atEnd ? 'end' : 'middle'}
                    fontSize={11} fontWeight={600} fill={CHART.text1} stroke={CHART.bgCard} strokeWidth={4} style={{ paintOrder: 'stroke' }}
                  >
                    {isBack ? c.chartLabel : data[index].total <= -1e6 ? mill(data[index].total) : k(data[index].total)}
                  </text>
                );
              }}
            />
          </Bar>
          <ReferenceLine y={0} stroke={CHART.textSoft} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
