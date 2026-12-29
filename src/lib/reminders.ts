// Reminders: when Headroom asks the user to import a payslip, the Skatteetaten
// figures or the broker holdings, or to pay a credit card bill.
//
// Pure and clock-free: the caller passes "now" as a wall-clock time (local time
// in the browser, Europe/Oslo on the server), so the same rules drive the bell
// in the app and the push from the server.
//
// Each reminder has a schedule ("when" + time). The schedule only decides WHEN
// Headroom starts to remind; a reminder is due only while the data it asks for
// is still missing at the last scheduled time.

import type { CardDue } from './cardBills';

export const REMINDER_IDS = ['payslip', 'skatteetaten', 'holdings', 'card'] as const;
export type ReminderId = typeof REMINDER_IDS[number];

export type WhenType = 'afterPayday' | 'monthDay' | 'everyDays' | 'beforeDue';

export interface ReminderSetting {
  on: boolean;
  when: WhenType;
  /** Days after payday, day of the month, days after the last import, or days before the payment day. */
  n: number;
  /** 'HH:MM', local wall-clock time. */
  time: string;
  /** Push again every REPEAT_DAYS days while the import is still missing. */
  repeat: boolean;
}

export interface RemindersState {
  /** The user's settings. A missing item uses DEFAULT_SETTINGS. */
  items: Partial<Record<ReminderId, ReminderSetting>>;
  /** 'YYYY-MM-DD': "Senere" hides the reminder until this day. */
  snoozedUntil: Partial<Record<ReminderId, string>>;
  /** The period (trigger day) the user skipped; it shows again at the next one. */
  skipped: Partial<Record<ReminderId, string>>;
}

export const EMPTY_REMINDERS: RemindersState = { items: {}, snoozedUntil: {}, skipped: {} };

export const DEFAULT_SETTINGS: Record<ReminderId, ReminderSetting> = {
  payslip: { on: true, when: 'afterPayday', n: 1, time: '09:00', repeat: false },
  skatteetaten: { on: true, when: 'monthDay', n: 10, time: '09:00', repeat: false },
  holdings: { on: true, when: 'everyDays', n: 30, time: '09:00', repeat: false },
  card: { on: true, when: 'beforeDue', n: 2, time: '09:00', repeat: false },
};

/** The "when" types each reminder offers, in display order. A payslip has no
 *  import date, so "every N days after the last import" does not apply to it. */
export const ALLOWED_WHEN: Record<ReminderId, readonly WhenType[]> = {
  payslip: ['afterPayday', 'monthDay'],
  skatteetaten: ['monthDay', 'afterPayday', 'everyDays'],
  holdings: ['everyDays', 'monthDay', 'afterPayday'],
  card: ['beforeDue'],
};

/** Allowed `n` per type. Day 28 is the last day every month has. */
export const N_RANGE: Record<WhenType, readonly [number, number]> = {
  afterPayday: [0, 10],
  monthDay: [1, 28],
  everyDays: [7, 90],
  beforeDue: [0, 7],
};

/** The `n` a type starts at when the user switches to it. */
export const WHEN_DEFAULT_N: Record<WhenType, number> = { afterPayday: 1, monthDay: 1, everyDays: 30, beforeDue: 2 };

export const REPEAT_DAYS = 3;

/** Employers report the a-melding by the 5th; from then the month before is expected. */
export const A_MELDING_DAY = 5;

/** A wall-clock moment. `m` is 1–12. */
export interface Wall { y: number; m: number; d: number; h: number; mi: number }

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const pad = (n: number) => String(n).padStart(2, '0');

/** Minutes since the epoch of a wall time read as UTC. Only used to compare and add. */
export const wallMinutes = (w: Wall): number => Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi) / 60000;

/** Normalise a wall time whose fields may overflow (day 35, month 0). */
export function wallFrom(y: number, m: number, d: number, h = 0, mi = 0): Wall {
  const t = new Date(Date.UTC(y, m - 1, d, h, mi));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes() };
}

export const wallDay = (w: Wall): string => `${w.y}-${pad(w.m)}-${pad(w.d)}`;
export const wallMonth = (w: Wall): string => `${w.y}-${pad(w.m)}`;

/** The browser's local wall clock. */
export const localWall = (date: Date): Wall => ({
  y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate(), h: date.getHours(), mi: date.getMinutes(),
});

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

const monthShift = (y: number, m: number, k: number) => {
  const w = wallFrom(y, m + k, 1);
  return `${w.y}-${pad(w.m)}`;
};

function parseTime(time: string): [number, number] {
  return TIME_RE.test(time) ? [Number(time.slice(0, 2)), Number(time.slice(3, 5))] : [9, 0];
}

function parseDay(day: string): Wall | null {
  if (!DAY_RE.test(day)) return null;
  return wallFrom(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)));
}

/** What the rules read from the app state. */
export interface ReminderSources {
  /** Day of the month the user is paid; 0 = not set. */
  payday: number;
  /** 'YYYY-MM' keys of the stored payslips. */
  payslipMonths: readonly string[];
  skatteetaten: { importedAt: string; lastMonth: string | null } | null;
  holdings: { importedAt?: string; provider?: string };
  /** The bills of the linked cards (`cardDues`). */
  cards?: readonly CardDue[];
}

/** The setting in force: defaults filled in, and "after payday" without a payday
 *  falls back to the 1st of the month. */
export function effectiveSetting(state: RemindersState, id: ReminderId, payday: number): ReminderSetting {
  const s = state.items[id] ?? DEFAULT_SETTINGS[id];
  if (s.when === 'afterPayday' && !(payday >= 1)) return { ...s, when: 'monthDay', n: 1 };
  return s;
}

/** The base day an "every N days" schedule counts from: the last import. */
function lastImportDay(id: ReminderId, src: ReminderSources): string | undefined {
  if (id === 'holdings') return src.holdings.importedAt;
  if (id === 'skatteetaten') return src.skatteetaten?.importedAt;
  return undefined;
}

/** Trigger times near `now`: the candidates the last and next are picked from. */
function candidates(s: ReminderSetting, now: Wall, payday: number, base: string | undefined, cards: readonly CardDue[]): Wall[] {
  const [h, mi] = parseTime(s.time);
  if (s.when === 'beforeDue') return cards.map((c) => cardTrigger(s, c));
  if (s.when === 'everyDays') {
    const b = base ? parseDay(base) : null;
    return b ? [wallFrom(b.y, b.m, b.d + s.n, h, mi)] : [];
  }
  const out: Wall[] = [];
  for (const k of [-2, -1, 0, 1]) {
    const first = wallFrom(now.y, now.m + k, 1);
    if (s.when === 'monthDay') {
      out.push(wallFrom(first.y, first.m, Math.min(s.n, daysInMonth(first.y, first.m)), h, mi));
    } else {
      const pd = Math.min(payday, daysInMonth(first.y, first.m));
      out.push(wallFrom(first.y, first.m, pd + s.n, h, mi));
    }
  }
  return out;
}

/** When the reminder for one card bill starts. */
function cardTrigger(s: ReminderSetting, card: CardDue): Wall {
  const [h, mi] = parseTime(s.time);
  const [y, m, d] = card.due.split('-').map(Number);
  return wallFrom(y, m, d - s.n, h, mi);
}

/** The pay month a payslip is expected for at `t`: this month from payday on, else last month. */
function payMonthAt(t: Wall, payday: number): string {
  const pd = payday >= 1 ? Math.min(payday, daysInMonth(t.y, t.m)) : 0;
  return pd >= 1 && t.d >= pd ? wallMonth(t) : monthShift(t.y, t.m, -1);
}

/** The newest a-melding month Skatteetaten should have at `t`. */
function expectedAMeldingMonth(t: Wall): string {
  return monthShift(t.y, t.m, t.d >= A_MELDING_DAY ? -1 : -2);
}

export interface ReminderStatus {
  id: ReminderId;
  setting: ReminderSetting;
  /** The user has used this source at least once. Unused sources never remind. */
  used: boolean;
  /** Shown in the bell now. */
  due: boolean;
  /** 'YYYY-MM-DD' of the last trigger at or before now; the key "skip" and push use. */
  period: string | null;
  /** The next trigger after now, or null when there is none (off, or not used). */
  next: Wall | null;
  /** The data still missing at the last trigger. */
  missing: boolean;
  /** For the copy: the month a payslip or an a-melding is expected for. */
  month?: string;
  /** For the copy: the card bills to pay now, the earliest first. */
  cards?: CardDue[];
}

function isUsed(id: ReminderId, src: ReminderSources): boolean {
  if (id === 'payslip') return src.payslipMonths.length > 0;
  if (id === 'skatteetaten') return src.skatteetaten != null;
  if (id === 'card') return !!src.cards?.length;
  return !!src.holdings.importedAt;
}

function missingAt(id: ReminderId, t: Wall, src: ReminderSources): { missing: boolean; month?: string } {
  if (id === 'payslip') {
    const month = payMonthAt(t, src.payday);
    return { missing: !src.payslipMonths.includes(month), month };
  }
  if (id === 'skatteetaten') {
    const month = expectedAMeldingMonth(t);
    const last = src.skatteetaten?.lastMonth;
    return { missing: !last || last < month, month };
  }
  // The bills in the list are the ones not paid, so one that has triggered is missing.
  if (id === 'card') return { missing: true };
  const at = src.holdings.importedAt;
  return { missing: !at || at < wallDay(t) };
}

/** One reminder's state at `now`. */
export function reminderStatus(id: ReminderId, state: RemindersState, src: ReminderSources, now: Wall): ReminderStatus {
  const setting = effectiveSetting(state, id, src.payday);
  const used = isUsed(id, src);
  const nowMin = wallMinutes(now);
  const list = candidates(setting, now, src.payday, lastImportDay(id, src), src.cards ?? []);
  let last: Wall | null = null;
  let next: Wall | null = null;
  for (const c of list) {
    const cm = wallMinutes(c);
    if (cm <= nowMin && (!last || cm > wallMinutes(last))) last = c;
    if (cm > nowMin && (!next || cm < wallMinutes(next))) next = c;
  }
  const period = last ? wallDay(last) : null;
  const miss = last ? missingAt(id, last, src) : { missing: false };
  const today = wallDay(now);
  const snoozed = (state.snoozedUntil[id] ?? '') > today;
  const skipped = period != null && state.skipped[id] === period;
  return {
    id,
    setting,
    used,
    due: setting.on && used && miss.missing && !snoozed && !skipped,
    period,
    next: setting.on && used ? next : null,
    missing: miss.missing,
    month: miss.month,
    ...(id === 'card' ? {
      cards: (src.cards ?? [])
        .filter((c) => !c.open && wallMinutes(cardTrigger(setting, c)) <= nowMin)
        .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0)),
    } : {}),
  };
}

/** Every reminder's state at `now`, in REMINDER_IDS order. */
export function reminderStatuses(state: RemindersState, src: ReminderSources, now: Wall): ReminderStatus[] {
  return REMINDER_IDS.map((id) => reminderStatus(id, state, src, now));
}

/** The day after `now`, for "Senere". */
export const nextDay = (now: Wall): string => wallDay(wallFrom(now.y, now.m, now.d + 1));

/** Whole days from `day` ('YYYY-MM-DD') to `now`. */
export function daysSince(day: string, now: Wall): number | null {
  const d = parseDay(day);
  if (!d) return null;
  return Math.floor((wallMinutes(wallFrom(now.y, now.m, now.d)) - wallMinutes(d)) / 1440);
}

/**
 * Whether the server should send a push for this reminder now.
 * `lastSent`: the period of the last push and when it went out ('YYYY-MM-DD').
 * A push goes once per period; with `repeat`, again every REPEAT_DAYS days
 * while the reminder stays due.
 */
export function shouldPush(status: ReminderStatus, lastSent: { period: string; day: string } | undefined, now: Wall): boolean {
  if (!status.due || !status.period) return false;
  if (!lastSent || lastSent.period !== status.period) return true;
  if (!status.setting.repeat) return false;
  const since = daysSince(lastSent.day, now);
  if (since == null || since < REPEAT_DAYS) return false;
  // A repeat goes at the reminder's own time of day.
  const [h, mi] = parseTime(status.setting.time);
  return now.h * 60 + now.mi >= h * 60 + mi;
}

// ── Sanitize (load boundary) ───────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function sanitizeSetting(id: ReminderId, v: unknown): ReminderSetting | null {
  if (!isObj(v)) return null;
  const def = DEFAULT_SETTINGS[id];
  const when = typeof v.when === 'string' && (ALLOWED_WHEN[id] as readonly string[]).includes(v.when) ? v.when as WhenType : def.when;
  const [lo, hi] = N_RANGE[when];
  const rawN = typeof v.n === 'number' && Number.isFinite(v.n) ? Math.round(v.n) : (when === def.when ? def.n : lo);
  return {
    on: typeof v.on === 'boolean' ? v.on : def.on,
    when,
    n: Math.min(hi, Math.max(lo, rawN)),
    time: typeof v.time === 'string' && TIME_RE.test(v.time) ? v.time : def.time,
    repeat: typeof v.repeat === 'boolean' ? v.repeat : def.repeat,
  };
}

function dayMap(v: unknown): Partial<Record<ReminderId, string>> {
  const out: Partial<Record<ReminderId, string>> = {};
  if (!isObj(v)) return out;
  for (const id of REMINDER_IDS) {
    const day = v[id];
    if (typeof day === 'string' && DAY_RE.test(day)) out[id] = day;
  }
  return out;
}

/** Repair a stored value: unknown keys go, bad values fall back to defaults. */
export function sanitizeReminders(v: unknown): RemindersState {
  if (!isObj(v)) return EMPTY_REMINDERS;
  const items: Partial<Record<ReminderId, ReminderSetting>> = {};
  if (isObj(v.items)) {
    for (const id of REMINDER_IDS) {
      const s = sanitizeSetting(id, v.items[id]);
      if (s) items[id] = s;
    }
  }
  return { items, snoozedUntil: dayMap(v.snoozedUntil), skipped: dayMap(v.skipped) };
}

/** Clamp an edited setting to what its reminder allows. */
export function normalizeSetting(id: ReminderId, s: ReminderSetting): ReminderSetting {
  return sanitizeSetting(id, s) ?? DEFAULT_SETTINGS[id];
}
