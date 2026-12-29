import { describe, it, expect } from 'vitest';
import {
  reminderStatus, reminderStatuses, sanitizeReminders, shouldPush, effectiveSetting, daysSince, nextDay,
  EMPTY_REMINDERS, DEFAULT_SETTINGS, wallFrom, wallDay,
  type RemindersState, type ReminderSources, type Wall,
} from './reminders';

const at = (day: string, time = '12:00'): Wall =>
  wallFrom(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)), Number(time.slice(0, 2)), Number(time.slice(3, 5)));

const src = (over: Partial<ReminderSources> = {}): ReminderSources => ({
  payday: 20,
  payslipMonths: ['2026-10', '2026-11'],
  skatteetaten: { importedAt: '2026-11-12', lastMonth: '2026-10' },
  holdings: { importedAt: '2026-11-03', provider: 'nordnet' },
  ...over,
});

const withItem = (state: RemindersState, id: 'payslip' | 'skatteetaten' | 'holdings', over: Partial<typeof DEFAULT_SETTINGS.payslip>): RemindersState =>
  ({ ...state, items: { ...state.items, [id]: { ...DEFAULT_SETTINGS[id], ...over } } });

describe('payslip reminder (default: 1 day after payday, 09:00)', () => {
  it('is not due before the trigger time, and names the next one', () => {
    const s = reminderStatus('payslip', EMPTY_REMINDERS, src(), at('2026-12-21', '08:59'));
    expect(s.due).toBe(false);
    expect(s.period).toBe('2026-11-21');
    expect(s.missing).toBe(false); // November's slip is there
    expect(s.next && wallDay(s.next)).toBe('2026-12-21');
  });

  it('is due from the trigger time while the month has no payslip', () => {
    const s = reminderStatus('payslip', EMPTY_REMINDERS, src(), at('2026-12-21', '09:00'));
    expect(s.due).toBe(true);
    expect(s.month).toBe('2026-12');
    expect(s.period).toBe('2026-12-21');
  });

  it('is done once the payslip for that month exists', () => {
    const s = reminderStatus('payslip', EMPTY_REMINDERS, src({ payslipMonths: ['2026-11', '2026-12'] }), at('2026-12-28'));
    expect(s.due).toBe(false);
  });

  it('stays due into the next month until the slip comes, still asking for the same month', () => {
    const s = reminderStatus('payslip', EMPTY_REMINDERS, src(), at('2027-01-05'));
    expect(s.due).toBe(true);
    expect(s.month).toBe('2026-12');
  });

  it('a payday past the month end lands on the last day', () => {
    const s = reminderStatus('payslip', withItem(EMPTY_REMINDERS, 'payslip', { n: 0 }), src({ payday: 31, payslipMonths: ['2027-01'] }), at('2027-02-28', '10:00'));
    expect(s.period).toBe('2027-02-28');
    expect(s.month).toBe('2027-02');
    expect(s.due).toBe(true);
  });

  it('without a payday, "after payday" falls back to the 1st and asks for last month', () => {
    expect(effectiveSetting(EMPTY_REMINDERS, 'payslip', 0)).toMatchObject({ when: 'monthDay', n: 1 });
    const s = reminderStatus('payslip', EMPTY_REMINDERS, src({ payday: 0 }), at('2026-12-02'));
    expect(s.period).toBe('2026-12-01');
    expect(s.month).toBe('2026-11');
    expect(s.due).toBe(false);
  });

  it('a fixed day before payday asks for last month, after payday for this month', () => {
    const before = reminderStatus('payslip', withItem(EMPTY_REMINDERS, 'payslip', { when: 'monthDay', n: 15 }), src(), at('2026-12-16'));
    expect(before.month).toBe('2026-11');
    const after = reminderStatus('payslip', withItem(EMPTY_REMINDERS, 'payslip', { when: 'monthDay', n: 25 }), src(), at('2026-12-26'));
    expect(after.month).toBe('2026-12');
    expect(after.due).toBe(true);
  });
});

describe('skatteetaten reminder (default: the 10th, 09:00)', () => {
  it('is due on the 10th when last month is missing', () => {
    const s = reminderStatus('skatteetaten', EMPTY_REMINDERS, src(), at('2026-12-10', '09:00'));
    expect(s.due).toBe(true);
    expect(s.month).toBe('2026-11');
  });

  it('is not due when the newest a-melding is last month', () => {
    const s = reminderStatus('skatteetaten', EMPTY_REMINDERS, src({ skatteetaten: { importedAt: '2026-12-08', lastMonth: '2026-11' } }), at('2026-12-15'));
    expect(s.due).toBe(false);
  });

  it('before the 5th it only expects the month before last', () => {
    const s = reminderStatus('skatteetaten', withItem(EMPTY_REMINDERS, 'skatteetaten', { n: 2 }), src(), at('2026-12-03'));
    expect(s.month).toBe('2026-10');
    expect(s.due).toBe(false);
  });

  it('every N days counts from the last import', () => {
    const s = reminderStatus('skatteetaten', withItem(EMPTY_REMINDERS, 'skatteetaten', { when: 'everyDays', n: 30 }), src(), at('2026-12-12', '09:00'));
    expect(s.period).toBe('2026-12-12');
    expect(s.due).toBe(true);
  });
});

describe('holdings reminder (default: 30 days after the last import)', () => {
  it('is due 30 days after the import', () => {
    expect(reminderStatus('holdings', EMPTY_REMINDERS, src(), at('2026-12-03', '08:00')).due).toBe(false);
    const s = reminderStatus('holdings', EMPTY_REMINDERS, src(), at('2026-12-03', '09:00'));
    expect(s.due).toBe(true);
    expect(s.next).toBeNull();
  });

  it('a fixed day is due when the last import is older than that day', () => {
    const st = withItem(EMPTY_REMINDERS, 'holdings', { when: 'monthDay', n: 1 });
    expect(reminderStatus('holdings', st, src(), at('2026-12-01', '10:00')).due).toBe(true);
    expect(reminderStatus('holdings', st, src({ holdings: { importedAt: '2026-12-01' } }), at('2026-12-05')).due).toBe(false);
  });
});

describe('card bills', () => {
  const bill = { name: 'Visa', due: '2026-12-15', open: false };
  const nextBill = { name: 'Visa', due: '2027-01-15', open: true };

  it('reminds from two days before the payment day while the bill is not paid', () => {
    const cards = [bill, nextBill];
    expect(reminderStatus('card', EMPTY_REMINDERS, src({ cards }), at('2026-12-13', '08:59')).due).toBe(false);
    const s = reminderStatus('card', EMPTY_REMINDERS, src({ cards }), at('2026-12-13', '09:00'));
    expect(s).toMatchObject({ due: true, period: '2026-12-13', cards: [bill], next: { y: 2027, m: 1, d: 13 } });
    expect(reminderStatus('card', EMPTY_REMINDERS, src({ cards }), at('2026-12-28')).due).toBe(true);
  });

  it('is quiet when the bill is paid, and says when the next one comes', () => {
    const s = reminderStatus('card', EMPTY_REMINDERS, src({ cards: [nextBill] }), at('2026-12-28'));
    expect(s).toMatchObject({ used: true, due: false, next: { y: 2027, m: 1, d: 13 } });
  });

  it('starts a new period for a second card, so skipping the first does not hide it', () => {
    const cards = [{ name: 'B', due: '2026-12-20', open: false }, bill];
    const skipped: RemindersState = { ...EMPTY_REMINDERS, skipped: { card: '2026-12-13' } };
    expect(reminderStatus('card', skipped, src({ cards }), at('2026-12-14')).due).toBe(false);
    const s = reminderStatus('card', skipped, src({ cards }), at('2026-12-18'));
    expect(s.due).toBe(true);
    expect(s.cards?.map((c) => c.name)).toEqual(['Visa', 'B']);
  });
});

describe('common rules', () => {
  it('a source never used never reminds', () => {
    const s = src({ payslipMonths: [], skatteetaten: null, holdings: {} });
    expect(reminderStatuses(EMPTY_REMINDERS, s, at('2026-12-28')).map((r) => r.due)).toEqual([false, false, false, false]);
    expect(reminderStatuses(EMPTY_REMINDERS, s, at('2026-12-28')).map((r) => r.next)).toEqual([null, null, null, null]);
  });

  it('off never reminds', () => {
    const s = reminderStatus('payslip', withItem(EMPTY_REMINDERS, 'payslip', { on: false }), src(), at('2026-12-28'));
    expect(s.due).toBe(false);
    expect(s.next).toBeNull();
  });

  it('"Senere" hides it until the next day', () => {
    const now = at('2026-12-21', '10:00');
    const st: RemindersState = { ...EMPTY_REMINDERS, snoozedUntil: { payslip: nextDay(now) } };
    expect(reminderStatus('payslip', st, src(), now).due).toBe(false);
    expect(reminderStatus('payslip', st, src(), at('2026-12-22')).due).toBe(true);
  });

  it('skipping a period hides it until the next trigger', () => {
    const st: RemindersState = { ...EMPTY_REMINDERS, skipped: { payslip: '2026-12-21' } };
    expect(reminderStatus('payslip', st, src(), at('2026-12-30')).due).toBe(false);
    expect(reminderStatus('payslip', st, src(), at('2027-01-21', '09:00')).due).toBe(true);
  });

  it('daysSince counts whole days', () => {
    expect(daysSince('2026-11-03', at('2026-12-07', '23:00'))).toBe(34);
    expect(daysSince('bad', at('2026-12-07'))).toBeNull();
  });
});

describe('shouldPush', () => {
  const due = reminderStatus('payslip', EMPTY_REMINDERS, src(), at('2026-12-21', '09:00'));
  it('sends once per period', () => {
    expect(shouldPush(due, undefined, at('2026-12-21', '09:00'))).toBe(true);
    expect(shouldPush(due, { period: '2026-12-21', day: '2026-12-21' }, at('2026-12-25', '09:00'))).toBe(false);
    expect(shouldPush(due, { period: '2026-11-21', day: '2026-11-21' }, at('2026-12-21', '09:00'))).toBe(true);
  });

  it('with repeat, sends again every 3 days at the set time', () => {
    const rep = reminderStatus('payslip', withItem(EMPTY_REMINDERS, 'payslip', { repeat: true }), src(), at('2026-12-24', '09:00'));
    const sent = { period: '2026-12-21', day: '2026-12-21' };
    expect(shouldPush(rep, sent, at('2026-12-23', '10:00'))).toBe(false);
    expect(shouldPush(rep, sent, at('2026-12-24', '08:00'))).toBe(false);
    expect(shouldPush(rep, sent, at('2026-12-24', '09:00'))).toBe(true);
  });

  it('never sends a reminder that is not due', () => {
    const notDue = reminderStatus('payslip', EMPTY_REMINDERS, src(), at('2026-12-20'));
    expect(shouldPush(notDue, undefined, at('2026-12-20'))).toBe(false);
  });
});

describe('sanitizeReminders', () => {
  it('returns empty state for junk', () => {
    expect(sanitizeReminders(null)).toEqual(EMPTY_REMINDERS);
    expect(sanitizeReminders([1])).toEqual(EMPTY_REMINDERS);
  });

  it('keeps valid settings and repairs bad fields', () => {
    const out = sanitizeReminders({
      items: {
        payslip: { on: false, when: 'everyDays', n: 999, time: '25:00', repeat: 'yes' },
        holdings: { on: true, when: 'everyDays', n: 3, time: '19:30', repeat: true },
        other: { on: true },
      },
      snoozedUntil: { payslip: '2026-12-22', holdings: 'tomorrow' },
      skipped: { skatteetaten: '2026-12-10' },
    });
    // everyDays is not allowed for a payslip → back to its default type.
    expect(out.items.payslip).toEqual({ on: false, when: 'afterPayday', n: 10, time: '09:00', repeat: false });
    expect(out.items.holdings).toEqual({ on: true, when: 'everyDays', n: 7, time: '19:30', repeat: true });
    expect(Object.keys(out.items)).toEqual(['payslip', 'holdings']);
    expect(out.snoozedUntil).toEqual({ payslip: '2026-12-22' });
    expect(out.skipped).toEqual({ skatteetaten: '2026-12-10' });
  });
});
