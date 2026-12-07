import { describe, it, expect } from 'vitest';
import { nb, enUS } from 'date-fns/locale';
import { translations } from '../i18n/translations';
import { reminderCopy, type ReminderCopyContext } from './reminderCopy';
import { DEFAULT_SETTINGS, wallFrom, type ReminderStatus } from './reminders';

const now = wallFrom(2026, 12, 7, 12, 0);
const status = (id: ReminderStatus['id'], month?: string): ReminderStatus =>
  ({ id, setting: DEFAULT_SETTINGS[id], used: true, due: true, period: '2026-12-01', next: null, missing: true, month });

const ctx = (over: Partial<ReminderCopyContext> = {}): ReminderCopyContext => ({
  r: translations.nb.reminders,
  locale: nb,
  payday: 20,
  skatteetatenLastMonth: '2026-09',
  holdingsImportedAt: '2026-11-01',
  providerName: 'Nordnet',
  now,
  ...over,
});

describe('reminderCopy', () => {
  it('payslip names the month and the payday', () => {
    expect(reminderCopy(status('payslip', '2026-11'), ctx())).toEqual({
      title: 'Lønnsslippen for november mangler',
      body: 'Lønningsdag var 20. november. Ingen lønnsslipp er lagt inn.',
      action: 'Importer',
    });
  });

  it('payslip without a payday names only the month; payday 31 lands on the last day', () => {
    expect(reminderCopy(status('payslip', '2026-11'), ctx({ payday: 0 })).body).toBe('Ingen lønnsslipp er lagt inn for november.');
    expect(reminderCopy(status('payslip', '2026-11'), ctx({ payday: 31 })).body).toContain('30. november');
  });

  it('skatteetaten names the last and the expected month', () => {
    expect(reminderCopy(status('skatteetaten', '2026-10'), ctx()).body).toBe('Siste a-melding i Headroom: september. Oktober skal være klar.');
  });

  it('holdings names the provider, the date and the days since', () => {
    const c = reminderCopy(status('holdings'), ctx());
    expect(c.title).toBe('Oppdater beholdningene fra Nordnet');
    expect(c.body).toBe('Sist importert 1. november (36 dager siden).');
  });

  it('uses the English strings and locale', () => {
    const c = reminderCopy(status('payslip', '2026-11'), ctx({ r: translations.en.reminders, locale: enUS }));
    expect(c.title).toBe('The payslip for November is missing');
    expect(c.body).toBe('Payday was November 20. No payslip has been added.');
  });
});
