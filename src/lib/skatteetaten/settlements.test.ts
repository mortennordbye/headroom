import { describe, it, expect } from 'vitest';
import { averageSettlement, formatSignedThousands, settlementRows } from './settlements';

// Made-up figures.
const s = (year: number, withheld: number, assessedTax: number, income = 500000) => ({ year, income, withheld, assessedTax });

describe('settlementRows', () => {
  it('adds the result and sorts oldest first', () => {
    expect(settlementRows([s(2025, 120000, 110000), s(2023, 100000, 104000)])).toEqual([
      { ...s(2023, 100000, 104000), result: -4000 },
      { ...s(2025, 120000, 110000), result: 10000 },
    ]);
  });
  it('reads nothing as no rows', () => {
    expect(settlementRows(null)).toEqual([]);
    expect(settlementRows(undefined)).toEqual([]);
  });
});

describe('averageSettlement', () => {
  it('averages the last four years that had tax', () => {
    const avg = averageSettlement([
      s(2020, 50000, 0), s(2021, 10000, 6000), s(2022, 10000, 12000), s(2023, 10000, 4000), s(2024, 10000, 8000), s(2025, 0, 0),
    ]);
    // 2025 had no tax; 2020 is outside the last four.
    expect(avg).toEqual({ average: (4000 - 2000 + 6000 + 2000) / 4, firstYear: 2021, lastYear: 2024, years: 4 });
  });
  it('uses fewer years when fewer had tax', () => {
    expect(averageSettlement([s(2024, 0, 3000)])).toEqual({ average: -3000, firstYear: 2024, lastYear: 2024, years: 1 });
  });
  it('is null when no year had tax', () => {
    expect(averageSettlement([s(2024, 0, 0)])).toBeNull();
    expect(averageSettlement([])).toBeNull();
    expect(averageSettlement(null)).toBeNull();
  });
});

describe('formatSignedThousands', () => {
  it('signs and rounds to one decimal in thousands', () => {
    expect(formatSignedThousands(10_123, 'en-US')).toBe('+10.1 k');
    expect(formatSignedThousands(-3_449, 'en-US')).toBe('−3.4 k');
    expect(formatSignedThousands(10_123, 'nb-NO')).toBe('+10,1 k');
  });
  it('shows a small or missing result as zero', () => {
    expect(formatSignedThousands(40, 'en-US')).toBe('0 k');
    expect(formatSignedThousands(Number.NaN, 'en-US')).toBe('0 k');
  });
});
