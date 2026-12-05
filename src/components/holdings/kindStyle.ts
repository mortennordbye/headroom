import type { HoldingKind } from '../../lib/holdings/model';

/** Colour token per holding type: the same hue in the icon, the bar and the dot. */
export const KIND_COLOR: Record<HoldingKind, string> = {
  fund: 'var(--forest-light)',
  stock: 'var(--teal)',
  cash: 'var(--slate)',
  other: 'var(--text-3)',
};

/** Colours for splits that are not by type (by account, by position). */
export const SPLIT_COLORS = ['var(--forest-light)', 'var(--teal)', 'var(--slate)', 'var(--brass)', 'var(--forest)', 'var(--text-3)'];
