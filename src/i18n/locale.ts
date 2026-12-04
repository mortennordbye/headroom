import { nb, enUS } from 'date-fns/locale';
import type { Locale } from 'date-fns';
import type { Language } from './translations';

/** BCP 47 tag for `Intl` and `toLocaleString`. */
export function intlLocale(lang: Language): string {
  return lang === 'nb' ? 'nb-NO' : 'en-US';
}

/** date-fns locale for `format` and `formatDistanceToNow`. */
export function dateFnsLocale(lang: Language): Locale {
  return lang === 'nb' ? nb : enUS;
}
