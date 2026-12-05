import { Banknote, ChartCandlestick, Circle, Layers } from 'lucide-react';
import type { HoldingKind } from '../../lib/holdings/model';
import { KIND_COLOR } from './kindStyle';

const ICON = { fund: Layers, stock: ChartCandlestick, cash: Banknote, other: Circle } as const;

/** Tinted square with the type icon: fund, stock, cash or other. */
export function HoldingIcon({ kind, size = 'md' }: { kind: HoldingKind; size?: 'sm' | 'md' }) {
  const Icon = ICON[kind];
  const color = KIND_COLOR[kind];
  const box = size === 'sm' ? 'w-[22px] h-[22px] rounded-[4px]' : 'w-8 h-8 rounded-[6px]';
  return (
    <span
      aria-hidden
      className={`grid place-items-center shrink-0 ${box}`}
      style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}
    >
      <Icon size={size === 'sm' ? 12 : 16} />
    </span>
  );
}
