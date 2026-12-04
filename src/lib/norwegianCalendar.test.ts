import { describe, it, expect } from 'vitest';
import { weekdayHolidays, weekdaysInYear } from './norwegianCalendar';

describe('weekdayHolidays', () => {
  it('counts 2026 weekday holidays', () => {
    expect(weekdayHolidays(2026)).toBe(8);
  });

  it('counts 2027 weekday holidays (17 May is also Andre pinsedag)', () => {
    expect(weekdayHolidays(2027)).toBe(6);
  });

  it('falls back to the newest known year', () => {
    expect(weekdayHolidays(2030)).toBe(weekdayHolidays(2027));
  });
});

describe('weekdaysInYear', () => {
  it('counts 2027 weekdays', () => {
    expect(weekdaysInYear(2027)).toBe(261);
  });
});
