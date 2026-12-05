import { describe, it, expect } from 'vitest';
import { fireFigures } from './fire';

const rows = [
  { yearIndex: 0, yearLabel: 2026, netWorthReal: 1_000_000 },
  { yearIndex: 1, yearLabel: 2027, netWorthReal: 2_000_000 },
  { yearIndex: 2, yearLabel: 2028, netWorthReal: 3_200_000 },
];

describe('fireFigures', () => {
  it('sizes the pot at 25x a year of consumption and finds the first real year that reaches it', () => {
    // 10 000 a month -> 120 000 a year -> 3 000 000.
    expect(fireFigures(10_000, 1_500_000, rows)).toEqual({
      annualEssential: 120_000,
      fiNumber: 3_000_000,
      progressPct: 50,
      fiYear: 2028,
      yearsToFi: 2,
    });
  });

  it('caps progress at 0..100 and reports no year when the projection never gets there', () => {
    const f = fireFigures(20_000, -100, rows);
    expect(f).toMatchObject({ progressPct: 0, fiYear: null, yearsToFi: null });
    expect(fireFigures(1_000, 10_000_000, rows)?.progressPct).toBe(100);
  });

  it('is null without consumption or with a non-finite one', () => {
    expect(fireFigures(0, 1, rows)).toBeNull();
    expect(fireFigures(-5, 1, rows)).toBeNull();
    expect(fireFigures(NaN, 1, rows)).toBeNull();
  });
});
