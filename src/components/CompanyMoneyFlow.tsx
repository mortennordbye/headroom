import { useMemo } from 'react';
import { Sankey, Tooltip, Layer, Rectangle, type SankeyLinkProps, type SankeyNodeProps } from 'recharts';
import { ResponsiveContainer } from './charts/ResponsiveContainer';
import ChartTooltip from './ChartTooltip';
import { useFinance } from '../context/FinanceContext';
import { CHART } from '../lib/chartColors';
import { flowGraph, RECIPIENTS, type CompanyFlow, type FlowNode, type RevenueEquation } from '../lib/companyFlow';
import { RECIPIENT_CHART, useCompanyFormat } from './companyFormat';
import { Legend } from './CompanyMoneyBlocks';

/** A node with its name and amount, on the side away from the flow's middle. */
function FlowNodeShape({ x, y, width, height, index, payload, maxDepth }: SankeyNodeProps & { maxDepth: number }) {
  const node = payload as unknown as { name: string; color: string; depth: number };
  const right = node.depth === maxDepth;
  const left = node.depth === 0;
  return (
    <Layer key={`node-${index}`}>
      <Rectangle x={x} y={y} width={width} height={height} fill={node.color} fillOpacity={0.9} radius={2} />
      <text
        x={left ? x - 6 : x + width + 6}
        y={y + height / 2}
        textAnchor={left ? 'end' : 'start'}
        dominantBaseline="middle"
        fontSize={11}
        fill={right || left ? CHART.textSoft : CHART.text1}
        paintOrder="stroke"
        stroke={CHART.bgCard}
        strokeWidth={3}
        strokeLinejoin="round"
      >
        {node.name}
      </text>
    </Layer>
  );
}

/** A link in the colour of the node it flows into. */
function FlowLink({ sourceX, targetX, sourceY, targetY, sourceControlX, targetControlX, linkWidth, payload, onMouseEnter, onMouseLeave }: SankeyLinkProps) {
  const color = (payload.target as unknown as { color?: string }).color ?? CHART.slate;
  return (
    <path
      d={`M${sourceX},${sourceY}C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`}
      fill="none"
      stroke={color}
      strokeOpacity={0.28}
      strokeWidth={Math.max(1, linkWidth)}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    />
  );
}

/**
 * Money flow through the company: where the revenue comes from, who gets it,
 * and their parts, with the dividend per owner. The same numbers as "by who
 * gets it" and the cost list.
 */
export function CompanyMoneyFlow({ flow, eq }: { flow: CompanyFlow; eq: RevenueEquation }) {
  const { t } = useFinance();
  const c = t.companyModel;
  const f = useCompanyFormat();

  const data = useMemo(() => {
    const g = flowGraph(flow, eq);
    if (!g) return null;
    const name = (n: FlowNode): string => {
      if (n.kind === 'revenue') return c.flowRevenue;
      if (n.kind === 'source') return c.flowSources[n.source!];
      if (n.kind === 'recipient') return c.recipients[n.recipient!];
      if (n.kind === 'owner') return n.owner! < 0 ? c.flowUnlisted : flow.owners[n.owner!].name || '–';
      return f.partLabel(n.part!);
    };
    const nodes = g.nodes.map((n) => ({
      name: `${name(n)} · ${f.mill(n.value)}`,
      color: n.kind === 'source' || n.kind === 'revenue' ? CHART.textSoft : RECIPIENT_CHART[n.recipient!],
    }));
    // The tallest column sets the height: the recipients, or their parts and the owners.
    const column = (k: FlowNode['kind']) => g.nodes.filter((n) => n.kind === k).length;
    return { nodes, links: g.links, rows: Math.max(column('recipient'), column('part') + column('owner'), column('source')) };
  }, [flow, eq, c, f]);

  if (!data) {
    const loss = eq.ebit < 0 ? c.flowLoss.replace('{v}', f.mill(-eq.ebit)) : c.flowLossAfterInterest.replace('{v}', f.mill(Math.abs(flow.byRecipient.kept)));
    return <p className="text-[13px]" style={{ color: 'var(--negative)' }} data-testid="flow-loss">{loss}</p>;
  }
  const aria = c.flowAria.replace('{revenue}', f.mill(flow.revenue))
    .replace(/\{(\w+)\}/g, (m, k: string) => ((RECIPIENTS as readonly string[]).includes(k) ? f.mill(flow.byRecipient[k as (typeof RECIPIENTS)[number]]) : m));
  // Owners add a fourth column.
  const maxDepth = flow.byRecipient.owners > 0 || flow.parts.some((p) => p.recipient !== 'kept' && p.recipient !== 'owners' && p.value > 0) ? 3 : 2;
  const height = Math.max(360, data.rows * 34 + 40);

  return (
    <div>
      <p className="text-[12px] mb-3" style={{ color: 'var(--text-3)' }}>{c.flowIntro}</p>
      <Legend keys={RECIPIENTS.filter((k) => flow.byRecipient[k] > 0)} />
      <div role="img" aria-label={aria} className="w-full mt-3 overflow-x-auto" data-testid="money-flow">
        <div style={{ minWidth: 860, height }}>
          <ResponsiveContainer width="100%" height="100%">
            <Sankey
              data={data}
              node={(p: SankeyNodeProps) => <FlowNodeShape {...p} maxDepth={maxDepth} />}
              nodePadding={14}
              nodeWidth={10}
              link={(p: SankeyLinkProps) => <FlowLink {...p} />}
              margin={{ top: 8, right: 270, bottom: 8, left: 240 }}
              iterations={64}
            >
              <Tooltip content={<ChartTooltip hideLabel valueFormatter={(v) => f.mill(v)} />} />
            </Sankey>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
