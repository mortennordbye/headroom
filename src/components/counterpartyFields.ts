import type { Translations } from '../i18n/translations';
import { formatAccountNumber, normalizeAccountNumber, parseAccountNumber } from '../lib/transfers';
import type { ModalField } from './EditModal';

const OTHER = 'other';

/**
 * The other account of a manual transaction in the add and edit dialogs: one of the
 * user's savings accounts (`own`, from `savingsAccountNumbers`), or a typed number.
 */
export function counterpartyFields(t: Translations, own: { accountNumber: string; label: string }[], current?: string): ModalField[] {
  const now = normalizeAccountNumber(current);
  const known = own.some((a) => a.accountNumber === now);
  return [
    {
      key: 'counterparty', label: t.budgetPage.counterpartyAccount, type: 'select', value: !now ? '' : known ? now : OTHER,
      options: [
        { value: '', label: t.budgetPage.counterpartyNone },
        ...own.map((a) => ({ value: a.accountNumber, label: `${a.label} · ${formatAccountNumber(a.accountNumber)}` })),
        { value: OTHER, label: t.budgetPage.counterpartyOther },
      ],
      hint: t.budgetPage.counterpartyHint,
    },
    {
      key: 'counterpartyNumber', label: t.budgetPage.counterpartyNumber, type: 'text', value: now && !known ? formatAccountNumber(now) : '',
      placeholder: '1234.56.78903', showWhen: (v) => v.counterparty === OTHER,
    },
  ];
}

/** The number chosen in `counterpartyFields`: undefined for none, null when the typed one is not valid. */
export function readCounterparty(vals: Record<string, string>): string | undefined | null {
  if (vals.counterparty !== OTHER) return vals.counterparty || undefined;
  return parseAccountNumber(vals.counterpartyNumber);
}
