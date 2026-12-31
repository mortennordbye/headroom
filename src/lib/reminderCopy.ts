// The words of an import reminder: the bell in the app and the push from the
// server use the same title and body. Pure: the caller passes the locale's
// strings and date-fns locale.
import { format, type Locale } from 'date-fns';
import type { Translations } from '../i18n/translations';
import { daysSince, type ReminderStatus, type Wall } from './reminders';

export interface ReminderCopyContext {
  r: Translations['reminders'];
  locale: Locale;
  payday: number;
  /** Newest a-melding month in the stored Skatteetaten import. */
  skatteetatenLastMonth: string | null;
  /** 'YYYY-MM-DD' of the last holdings import. */
  holdingsImportedAt: string | undefined;
  /** Display name of the holdings provider ("Nordnet"). */
  providerName: string;
  now: Wall;
}

export interface ReminderCopy {
  title: string;
  body: string;
  /** The label of the button that opens the import. */
  action: string;
}

const monthDate = (month: string) => new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
const dayDate = (day: string) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function reminderCopy(s: ReminderStatus, c: ReminderCopyContext): ReminderCopy {
  const { r, locale } = c;
  const monthName = (month: string) => (month ? format(monthDate(month), 'LLLL', { locale }) : '–');
  const dayLabel = (day: string) => (day ? format(dayDate(day), r.dayFormat, { locale }) : '–');

  if (s.id === 'payslip') {
    const month = s.month ?? '';
    if (c.payday >= 1 && month) {
      const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
      const day = `${month}-${String(Math.min(c.payday, last)).padStart(2, '0')}`;
      return {
        title: r.payslip.title.replace('{month}', monthName(month)),
        body: r.payslip.bodyPayday.replace('{date}', dayLabel(day)),
        action: r.payslip.action,
      };
    }
    return {
      title: r.payslip.title.replace('{month}', monthName(month)),
      body: r.payslip.body.replace('{month}', monthName(month)),
      action: r.payslip.action,
    };
  }
  if (s.id === 'skatteetaten') {
    return {
      title: r.skatteetaten.title,
      body: r.skatteetaten.body
        .replace('{last}', c.skatteetatenLastMonth ? monthName(c.skatteetatenLastMonth) : '–')
        .replace('{month}', capitalize(monthName(s.month ?? ''))),
      action: r.skatteetaten.action,
    };
  }
  if (s.id === 'card') {
    const cards = s.cards ?? [];
    return {
      title: cards.length > 1 ? r.card.titleMany.replace('{n}', String(cards.length)) : r.card.title.replace('{name}', cards[0]?.name ?? ''),
      body: cards.map((b) => r.card.body.replace('{name}', b.name).replace('{date}', dayLabel(b.due))).join(' '),
      action: r.card.action,
    };
  }
  const at = c.holdingsImportedAt ?? '';
  return {
    title: r.holdings.title.replace('{provider}', c.providerName),
    body: r.holdings.body.replace('{date}', dayLabel(at)).replace('{days}', String(at ? daysSince(at, c.now) ?? 0 : 0)),
    action: r.holdings.action,
  };
}
