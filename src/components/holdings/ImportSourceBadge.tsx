import { format, parseISO } from 'date-fns';
import { useFinance } from '../../context/FinanceContext';
import { dateFnsLocale } from '../../i18n/locale';
import type { AppliedKey } from '../../lib/holdings/model';

const PROVIDER_NAME: Record<string, string> = { nordnet: 'Nordnet' };

/**
 * "Nordnet · 5. des." next to a figure the last holdings import wrote. It shows
 * only while the figure still equals what the import wrote: a later edit by
 * hand makes it the user's own number again, and the tag goes away.
 */
export function ImportSourceBadge({ field, current }: { field: AppliedKey; current: number }) {
  const { t, lang, holdings } = useFinance();
  const applied = holdings.applied?.[field];
  // The date of the import that wrote this figure; older blobs only have the last import's.
  const at = holdings.appliedAt?.[field] ?? holdings.importedAt;
  if (applied === undefined || !at || Math.round(current) !== Math.round(applied)) return null;
  const provider = PROVIDER_NAME[holdings.provider ?? ''] ?? holdings.provider ?? '';
  const date = format(parseISO(at), 'd. MMM', { locale: dateFnsLocale(lang) });
  return (
    <span
      className="inline-flex items-center rounded-[4px] font-semibold h-[18px] px-[7px] text-[10px] whitespace-nowrap"
      style={{ background: 'var(--positive-bg)', color: 'var(--positive)' }}
    >
      {t.holdings.sourceBadge.replace('{provider}', provider).replace('{date}', date)}
    </span>
  );
}
