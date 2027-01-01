import { useFinance } from '../../context/FinanceContext';
import type { Provenance } from '../../lib/provenance';

/** What the badge can say: a provenance, or an example a new user starts with. */
type BadgeKind = Provenance | 'example';

const toneFor: Record<BadgeKind, { bg: string; color: string }> = {
  default: { bg: 'var(--warning-bg)', color: 'var(--warning)' },
  example: { bg: 'var(--warning-bg)', color: 'var(--warning)' },
  custom: { bg: 'var(--positive-bg)', color: 'var(--positive)' },
  estimate: { bg: 'var(--surface-5)', color: 'var(--text-2)' },
};

interface ProvenanceBadgeProps {
  /** Default, Example, Yours or Estimate. Leave out to show only the age. */
  kind?: BadgeKind;
  /** Months since a balance was last changed or confirmed. Pass it only when the
   *  balance is stale; it then shows as a quiet "updated N months ago". */
  staleMonths?: number;
  className?: string;
}

/** Small pill telling the user whether a value is a Default, their own (Yours),
 *  or an Estimate, and for a stale balance how long ago it was last updated. */
export function ProvenanceBadge({ kind, staleMonths, className = '' }: ProvenanceBadgeProps) {
  const { t } = useFinance();
  const p = t.provenance;
  const age = staleMonths !== undefined && staleMonths > 0 ? (
    <span
      className={`text-[10px] font-normal whitespace-nowrap ${kind ? '' : className}`}
      style={{ color: 'var(--text-3)' }}
      title={p.staleHint}
    >
      {p.updatedAgo.replace('{n}', String(staleMonths))}
    </span>
  ) : null;
  if (!kind) return age;

  const label = p[kind];
  const hint = p[`${kind}Hint`];
  const tone = toneFor[kind];

  const pill = (
    <span
      className={`inline-flex items-center rounded-[4px] font-semibold h-[18px] px-[7px] text-[10px] ${age ? '' : className}`}
      style={{ background: tone.bg, color: tone.color }}
      title={hint}
    >
      {label}
    </span>
  );
  return age ? <span className={`inline-flex items-center gap-1.5 ${className}`}>{pill}{age}</span> : pill;
}
