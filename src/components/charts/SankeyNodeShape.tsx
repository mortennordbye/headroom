import { Layer, Rectangle } from 'recharts';
import { CHART } from '../../lib/chartColors';

/**
 * A Sankey node: its bar, and its label beside it or over it (`labelSide`). `halo` puts
 * the card colour behind the text, for labels that sit over the links.
 */
export function SankeyNodeShape({ x, y, width, height, index, color, label, labelSide, textColor = CHART.textSoft, halo = false }: {
  x: number;
  y: number;
  width: number;
  height: number;
  index: number;
  color: string;
  label: string;
  labelSide: 'left' | 'right' | 'top';
  textColor?: string;
  halo?: boolean;
}) {
  const left = labelSide === 'left';
  const top = labelSide === 'top';
  return (
    <Layer key={`node-${index}`}>
      <Rectangle x={x} y={y} width={width} height={height} fill={color} fillOpacity={0.9} radius={2} />
      <text
        x={top ? x + width / 2 : left ? x - 6 : x + width + 6}
        y={top ? y - 8 : y + height / 2}
        textAnchor={top ? 'middle' : left ? 'end' : 'start'}
        dominantBaseline="middle"
        fontSize={11}
        fill={textColor}
        paintOrder={halo ? 'stroke' : undefined}
        stroke={halo ? CHART.bgCard : undefined}
        strokeWidth={halo ? 3 : undefined}
        strokeLinejoin={halo ? 'round' : undefined}
      >
        {label}
      </text>
    </Layer>
  );
}
