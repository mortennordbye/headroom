import { useMemo } from 'react';
import { useFinance } from '../context/FinanceContext';
import { intlLocale } from '../i18n/locale';
import { formatPct, formatSignedPct } from '../lib/format';

/** The percent formatters in the user's language: "3,9 %" in Norwegian, "3.9%" in English. */
export function usePct() {
  const locale = intlLocale(useFinance().lang);
  return useMemo(() => ({
    fmtPct: (v: number | null | undefined, digits?: number) => formatPct(v, locale, digits),
    fmtSignedPct: (v: number | null | undefined, digits?: number, unit?: string) => formatSignedPct(v, locale, digits, unit),
  }), [locale]);
}
