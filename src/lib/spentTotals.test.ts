import { describe, it, expect } from 'vitest';
import { sumLedgerSpent, sumDiscretionarySpent, endPeriodBalance } from './spentTotals';

const days = [
  { spent: 500, discretionary: 200 }, // 300 envelope-covered
  { spent: 0, discretionary: 0 },
  { spent: 150, discretionary: 150 }, // fully discretionary
];

describe('spentTotals', () => {
  it('ledger spend counts everything that left the account', () => {
    expect(sumLedgerSpent(days)).toBe(650);
  });

  it('discretionary spend counts only what drew down the daily budget', () => {
    expect(sumDiscretionarySpent(days)).toBe(350);
  });

  it('both are 0 on an empty month', () => {
    expect(sumLedgerSpent([])).toBe(0);
    expect(sumDiscretionarySpent([])).toBe(0);
  });
});

describe('endPeriodBalance', () => {
  it('is the last day\'s balance', () => {
    expect(endPeriodBalance([{ balance: 100 }, { balance: -40 }])).toBe(-40);
  });

  it('is 0 with no days, as the running balance opens at 0', () => {
    expect(endPeriodBalance([])).toBe(0);
  });

  it('is 0 when the last balance is not a finite number', () => {
    expect(endPeriodBalance([{ balance: NaN }])).toBe(0);
  });
});
