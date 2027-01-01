import { useMemo } from 'react';
import { Sankey, Tooltip } from 'recharts';
import { ResponsiveContainer } from './ResponsiveContainer';
import { SankeyNodeShape } from './SankeyNodeShape';
import { useFinance, calcActiveGrossAnnual } from '../../context/FinanceContext';
import { monthKeyFromDate } from '../../lib/date';
import { budgetTax } from '../../lib/netIncome';
import ChartTooltip from '../ChartTooltip';
import { CHART } from '../../lib/chartColors';

// Node colour by name (order-independent).
const NODE_COLOR: Record<string, string> = {
  gross: CHART.brass,
  net: CHART.forestLight,
  tax: CHART.rust,
  wealthTax: CHART.rust,
  fixed: CHART.teal,
  savings: CHART.forest,
  discretionary: CHART.slate,
};

interface NodeProps {
  x: number; y: number; width: number; height: number;
  index: number;
  payload: { name: string; label: string; color: string; value: number };
  containerWidth: number;
}

function SankeyNode({ x, y, width, height, index, payload, containerWidth }: NodeProps) {
  // recharts doesn't always pass containerWidth to a custom node; when it's
  // missing, fall back to index 0 (the gross source) so its label renders on
  // the flow side instead of overflowing off the left edge.
  const isLeft = containerWidth ? x < containerWidth / 2 : index === 0;
  return (
    <SankeyNodeShape x={x} y={y} width={width} height={height} index={index} color={payload.color} label={payload.label} labelSide={payload.name === 'net' ? 'top' : isLeft ? 'right' : 'left'} />
  );
}

/**
 * Where a month's gross salary flows: gross → tax + net, then net → fixed
 * expenses, wealth tax, savings, and discretionary. Monthly figures from the
 * app's tax model and budget. The wealth tax (`wealthTaxAnnual`, a twelfth a
 * month) leaves the net pay: the model's income tax does not have it, and the
 * budget has no line for it.
 */
export default function MoneyFlowSankey({ wealthTaxAnnual = 0 }: { wealthTaxAnnual?: number }) {
  const {
    t, region, grossAnnualIncome, customTaxRatePct, pension, mortgageInterestFor, fullYearMortgageInterest, bsuTaxCredit,
    totalFixedExpenses, savingsContributions, plannedMonthlySaving, planPaydown, formatCurrencyShort: formatCurrency,
    salaries, jobs, currentMonth, holidaySurplusFor,
  } = useFinance();

  // The year's holiday pay above salary is taxed income on top of it, as in the
  // budget. Only with real salaries: a gross backed out of a flat net has it.
  const monthKey = monthKeyFromDate(currentMonth);
  const year = Number(monthKey.slice(0, 4));
  const salaried = calcActiveGrossAnnual(salaries, jobs, monthKey) > 0;
  const holidaySurplus = salaried ? holidaySurplusFor(year) : 0;
  const annualMortgageInterest = salaried ? mortgageInterestFor : fullYearMortgageInterest;

  const data = useMemo(() => {
    const grossAnnual = grossAnnualIncome + holidaySurplus;
    // The month's own tax year and every deduction the budget uses, as the budget's net for the month.
    const b = budgetTax(
      { region, customTaxRatePct, ipsAnnualContribution: pension.ipsAnnualContribution, annualMortgageInterest, bsuCredit: bsuTaxCredit },
      grossAnnual, year,
    );
    const grossM = grossAnnual / 12;
    const taxM = b.totalTax / 12;
    const netM = b.netMonthly;
    // The whole point of this diagram is where the money goes, so a savings
    // transfer must flow to `savings`, not hide inside `fixed`. `totalFixedExpenses`
    // holds both, and `recommendedInvestment` is only the not-yet-allocated
    // remainder — using that pair drew "Faste utgifter 45 685 → Sparing 1 494"
    // for a plan that actually spends 31 741 and saves 15 438.
    // The plan's own loan paydowns are saving too, so they flow there.
    const fixed = Math.min(Math.max(0, totalFixedExpenses - savingsContributions - planPaydown), netM);
    const wealthTax = Math.min(Math.max(0, wealthTaxAnnual / 12), Math.max(0, netM - fixed));
    const savings = Math.min(plannedMonthlySaving + planPaydown, Math.max(0, netM - fixed - wealthTax));
    const discretionary = Math.max(0, netM - fixed - wealthTax - savings);

    // Round the remainder bucket LAST so the net node's outflows sum exactly to
    // its inflow, and drop zero links entirely — a genuinely empty bucket must
    // not render as a fabricated 1 kr flow.
    const roundedTax = Math.round(taxM);
    const roundedNet = Math.round(netM);
    const roundedFixed = Math.round(fixed);
    const roundedWealthTax = Math.round(wealthTax);
    const roundedSavings = Math.round(savings);
    const roundedDiscretionary = discretionary > 0
      ? Math.max(0, roundedNet - roundedFixed - roundedWealthTax - roundedSavings)
      : 0;

    const c = t.charts;
    const allNodes = [
      { name: 'gross', label: c.gross, color: NODE_COLOR.gross },
      { name: 'tax', label: c.tax, color: NODE_COLOR.tax },
      { name: 'net', label: c.netTakeHome, color: NODE_COLOR.net },
      { name: 'fixed', label: c.fixedExpenses, color: NODE_COLOR.fixed },
      { name: 'wealthTax', label: t.wealthTax.title, color: NODE_COLOR.wealthTax },
      { name: 'savings', label: c.savings, color: NODE_COLOR.savings },
      { name: 'discretionary', label: c.discretionary, color: NODE_COLOR.discretionary },
    ];
    const rawLinks = [
      { source: 0, target: 1, value: roundedTax },
      { source: 0, target: 2, value: roundedNet },
      { source: 2, target: 3, value: roundedFixed },
      { source: 2, target: 4, value: roundedWealthTax },
      { source: 2, target: 5, value: roundedSavings },
      { source: 2, target: 6, value: roundedDiscretionary },
    ].filter(l => l.value > 0);
    // Nodes left without any flow are removed, so link indices must be remapped.
    const usedIdx = [...new Set(rawLinks.flatMap(l => [l.source, l.target]))].sort((a, b) => a - b);
    const remap = new Map(usedIdx.map((oldIdx, newIdx) => [oldIdx, newIdx]));
    const nodes = usedIdx.map(i => allNodes[i]);
    const links = rawLinks.map(l => ({ ...l, source: remap.get(l.source)!, target: remap.get(l.target)! }));
    return { nodes, links, grossM };
  }, [region, grossAnnualIncome, holidaySurplus, customTaxRatePct, pension.ipsAnnualContribution, annualMortgageInterest, bsuTaxCredit, totalFixedExpenses, savingsContributions, plannedMonthlySaving, planPaydown, wealthTaxAnnual, t, year]);

  if (!(data.grossM > 0)) {
    return (
      <div className="h-full w-full grid place-items-center text-[12px]" style={{ color: 'var(--text-3)' }}>
        {t.charts.buildsOverTime}
      </div>
    );
  }

  return (
    <div role="img" aria-label={t.charts.aria.moneyFlow} className="w-full h-full">
    <ResponsiveContainer width="100%" height="100%">
      <Sankey
        data={{ nodes: data.nodes, links: data.links }}
        node={<SankeyNode {...({} as NodeProps)} />}
        nodePadding={26}
        nodeWidth={10}
        link={{ stroke: CHART.slate, strokeOpacity: 0.18 }}
        margin={{ top: 20, right: 90, bottom: 10, left: 12 }}
      >
        <Tooltip content={<ChartTooltip hideLabel valueFormatter={(v) => formatCurrency(v)} />} />
      </Sankey>
    </ResponsiveContainer>
    </div>
  );
}
