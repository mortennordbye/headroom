import { describe, it, expect } from 'vitest';
import { assetGrowthProjection, type AssetProjectionInput } from './assetProjection';
import { calcHouseEquityByYear, calcMortgageBalanceByYear, calcNetWorthProjectionByBucket } from './calculations';
import { calcDebtBalanceByYear } from './debt';
import { withTotalBand, BAND_DELTA_PP } from './scenarioBands';

const input: AssetProjectionInput = {
  start: { stocks: 400_000, crypto: 30_000, cash: 150_000, house: 1_500_000 },
  homeValue: 4_000_000,
  mortgage: { balance: 2_500_000, ratePct: 5, termYears: 25 },
  annualSavings: 120_000,
  rates: { stocks: 7, crypto: 10, cash: 3, house: 3 },
  debts: [{ id: 'd1', name: 'Car', type: 'consumer', balance: 100_000, rate: 8, minPayment: 3000 }],
  monthKey: '2026-06',
  region: 'no',
  ownShare: 1,
  years: 15,
};

describe('assetGrowthProjection', () => {
  it('is the page\'s bucket projection with the bear/bull band, built from the same helpers', () => {
    const house = calcHouseEquityByYear(4_000_000, 2_500_000, 3, 5, 25, 15);
    const debt = calcDebtBalanceByYear(input.debts, 15, '2026-06');
    const mortgageByYear = calcMortgageBalanceByYear(2_500_000, 5, 25, 15);
    const run = (r: AssetProjectionInput['rates']) => calcNetWorthProjectionByBucket(
      input.start, 120_000, r, 15, house, debt, { mortgageByYear, region: 'no', ownShare: 1, year: 2026 });
    const expected = withTotalBand(run(input.rates), input.rates, BAND_DELTA_PP, run);

    const got = assetGrowthProjection(input);
    expect(got.points).toEqual(expected);
    expect(got.mortgageByYear).toEqual(mortgageByYear);
    expect(got.points).toHaveLength(16);
  });

  it('keeps the total inside its band every year', () => {
    for (const p of assetGrowthProjection(input).points) {
      expect(p.band[0]).toBeLessThanOrEqual(p.total);
      expect(p.band[1]).toBeGreaterThanOrEqual(p.total);
      expect(Number.isFinite(p.total)).toBe(true);
    }
  });

  it('follows the years asked for', () => {
    expect(assetGrowthProjection({ ...input, years: 5 }).points).toHaveLength(6);
  });
});
