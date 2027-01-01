import { format, parseISO } from 'date-fns';
import { useFinance } from '../../context/FinanceContext';
import { dateFnsLocale } from '../../i18n/locale';
import { heldGainFrom, PROVIDER_NAME, type AppliedKey } from '../../lib/holdings/model';

/**
 * "Nordnet · 5. des." next to a figure the last holdings import wrote. It shows
 * only while the figure still equals what the import wrote: a later edit by
 * hand makes it the user's own number again, and the tag goes away.
 */
export function ImportSourceBadge({ field, current }: { field: AppliedKey; current: number }) {
  const { holdings } = useFinance();
  const applied = holdings.applied?.[field];
  // The date of the import that wrote this figure; older blobs only have the last import's.
  const at = holdings.appliedAt?.[field] ?? holdings.importedAt;
  if (applied === undefined || !at || Math.round(current) !== Math.round(applied)) return null;
  // The gain may hold an aksjesparekonto's part from an earlier import: show its day too.
  const held = field === 'unrealizedGain' ? heldGainFrom(holdings) : undefined;
  return <ImportBadge at={at} held={held} />;
}

/** The tag itself: the provider and the day of the import, for a figure the import gives. */
export function ImportBadge({ at, held }: { at: string; held?: string }) {
  const { t, lang, holdings } = useFinance();
  const provider = PROVIDER_NAME[holdings.provider ?? ''] ?? holdings.provider ?? '';
  const fmt = (d: string) => format(parseISO(d), 'd. MMM', { locale: dateFnsLocale(lang) });
  return (
    <span
      className="inline-flex items-center rounded-[4px] font-semibold h-[18px] px-[7px] text-[10px] whitespace-nowrap"
      style={{ background: 'var(--positive-bg)', color: 'var(--positive)' }}
    >
      {(held ? t.holdings.sourceBadgeHeld.replace('{held}', fmt(held)) : t.holdings.sourceBadge).replace('{provider}', provider).replace('{date}', fmt(at))}
    </span>
  );
}
