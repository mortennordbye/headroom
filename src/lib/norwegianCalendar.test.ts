import { describe, it, expect } from 'vitest';
import { easterSunday, publicHolidays, weekdayHolidays, weekdaysInYear } from './norwegianCalendar';

describe('easterSunday', () => {
  it.each([
    [2024, '2024-03-31'],
    [2025, '2025-04-20'],
    [2026, '2026-04-05'],
    [2027, '2027-03-28'],
    [2028, '2028-04-16'],
    [2030, '2030-04-21'],
  ])('%i is %s', (year, iso) => {
    expect(easterSunday(year).toISOString().slice(0, 10)).toBe(iso);
  });
});

describe('publicHolidays', () => {
  it('lists the 2026 days', () => {
    expect(publicHolidays(2026)).toEqual([
      '2026-01-01', '2026-04-02', '2026-04-03', '2026-04-05', '2026-04-06', '2026-05-01',
      '2026-05-14', '2026-05-17', '2026-05-24', '2026-05-25', '2026-12-25', '2026-12-26',
    ]);
  });

  it('lists 17 May 2027 once (also Andre pinsedag)', () => {
    expect(publicHolidays(2027)).toEqual([
      '2027-01-01', '2027-03-25', '2027-03-26', '2027-03-28', '2027-03-29', '2027-05-01',
      '2027-05-06', '2027-05-16', '2027-05-17', '2027-12-25', '2027-12-26',
    ]);
  });
});

describe('weekdayHolidays', () => {
  it('counts 2026 weekday holidays', () => {
    expect(weekdayHolidays(2026)).toBe(8);
  });

  it('counts 2027 weekday holidays (17 May is also Andre pinsedag)', () => {
    expect(weekdayHolidays(2027)).toBe(6);
  });

  it('computes a year after 2027 (2028: Easter on 16 April)', () => {
    // 1 Jan is a Saturday. Weekdays: Skjærtorsdag, Langfredag, Andre påskedag,
    // 1 May (Mon), 17 May (Wed), Kristi himmelfartsdag (25 May), Andre pinsedag
    // (5 June), 25 and 26 Dec (Mon, Tue).
    expect(weekdayHolidays(2028)).toBe(9);
  });
});

describe('weekdaysInYear', () => {
  it('counts 2027 weekdays', () => {
    expect(weekdaysInYear(2027)).toBe(261);
  });
});
