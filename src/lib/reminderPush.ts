// Which push notifications the server sends now. Pure: the server passes the
// stored blob, its devices and the wall-clock time; this returns the messages.
// The same rules (reminders.ts) and words (reminderCopy.ts) as the bell.
import { translations, type Language } from '../i18n/translations';
import { dateFnsLocale } from '../i18n/locale';
import { sanitizeSkatteetatenData } from './skatteetaten/model';
import { PROVIDER_NAME } from './holdings/model';
import { reminderCopy } from './reminderCopy';
import { cardDues } from './cardBills';
import type { DailyTransaction, Debt } from '../context/FinanceContext';
import type { TransferRule } from './transferRules';
import {
  reminderStatuses, sanitizeReminders, shouldPush, wallDay,
  type ReminderId, type ReminderSources, type RemindersState, type Wall,
} from './reminders';

export interface PushDevice {
  endpoint: string;
  /** 'HH:MM' local; both null = no quiet hours. */
  quietStart: string | null;
  quietEnd: string | null;
  /** The last push per reminder to this device. */
  sent: Partial<Record<ReminderId, { period: string; day: string }>>;
}

export interface PushMessage {
  endpoint: string;
  id: ReminderId;
  period: string;
  day: string;
  title: string;
  body: string;
  /** Where a tap opens the app: the bell opens the import for this reminder. */
  url: string;
  /** Same tag per reminder, so a repeat replaces the old notification. */
  tag: string;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Whether `now` falls in the quiet hours [start, end). A window may cross
 *  midnight (22:00–07:00). Equal or missing times mean no quiet hours. */
export function inQuietHours(now: Wall, start: string | null, end: string | null): boolean {
  if (!start || !end || !TIME_RE.test(start) || !TIME_RE.test(end) || start === end) return false;
  const n = now.h * 60 + now.mi;
  const s = minutes(start);
  const e = minutes(end);
  return s < e ? n >= s && n < e : n >= s || n < e;
}

export const isQuietTime = (t: unknown): t is string => typeof t === 'string' && TIME_RE.test(t);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const objects = <T>(v: unknown): T[] => (Array.isArray(v) ? v.filter(isObj) as T[] : []);

function storedCardDues(b: Record<string, unknown>, today: string) {
  return cardDues(
    objects<Debt>(b.debts),
    objects<DailyTransaction>(b.dailyTransactions).filter((t) => typeof t.date === 'string'),
    objects<TransferRule>(b.transferRules),
    isObj(b.accountLabels) ? b.accountLabels as Record<string, string> : {},
    today,
  );
}

/** What the reminder rules read, taken from a stored blob. The card bills need `now`. */
export function reminderInputs(blob: unknown, now?: Wall): { state: RemindersState; sources: ReminderSources; lang: Language; providerName: string } {
  const b = isObj(blob) ? blob : {};
  const sk = sanitizeSkatteetatenData(b.skatteetaten);
  const h = isObj(b.holdings) ? b.holdings : {};
  const importedAt = typeof h.importedAt === 'string' && DAY_RE.test(h.importedAt) ? h.importedAt : undefined;
  const provider = typeof h.provider === 'string' ? h.provider : undefined;
  return {
    state: sanitizeReminders(b.reminders),
    sources: {
      payday: typeof b.payday === 'number' && Number.isFinite(b.payday) ? b.payday : 0,
      payslipMonths: isObj(b.payslips) ? Object.keys(b.payslips) : [],
      skatteetaten: sk ? { importedAt: sk.importedAt, lastMonth: sk.lastMonth } : null,
      holdings: { importedAt, provider },
      cards: now ? storedCardDues(b, wallDay(now)) : [],
    },
    lang: b.lang === 'en' ? 'en' : 'nb',
    providerName: (provider && PROVIDER_NAME[provider]) ?? provider ?? '',
  };
}

/** The pushes to send at `now`: per device, each due reminder not yet sent for
 *  its period (or due again with "repeat"), outside the device's quiet hours. */
export function planPushes(blob: unknown, devices: readonly PushDevice[], now: Wall): PushMessage[] {
  if (devices.length === 0) return [];
  const { state, sources, lang, providerName } = reminderInputs(blob, now);
  const due = reminderStatuses(state, sources, now).filter((s) => s.due && s.period);
  if (due.length === 0) return [];
  const ctx = {
    r: translations[lang].reminders,
    locale: dateFnsLocale(lang),
    payday: sources.payday,
    skatteetatenLastMonth: sources.skatteetaten?.lastMonth ?? null,
    holdingsImportedAt: sources.holdings.importedAt,
    providerName,
    now,
  };
  const out: PushMessage[] = [];
  for (const device of devices) {
    if (inQuietHours(now, device.quietStart, device.quietEnd)) continue;
    for (const s of due) {
      if (!shouldPush(s, device.sent[s.id], now)) continue;
      const copy = reminderCopy(s, ctx);
      out.push({
        endpoint: device.endpoint,
        id: s.id,
        period: s.period as string,
        day: wallDay(now),
        title: copy.title,
        body: copy.body,
        url: `/#reminder=${s.id}`,
        tag: `headroom-reminder-${s.id}`,
      });
    }
  }
  return out;
}
