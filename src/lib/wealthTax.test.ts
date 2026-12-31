import { describe, it, expect } from 'vitest';
import { secondHomeHousehold, wealthTaxFor } from './wealthTax';
import { projectForecast, type ForecastInputs } from './forecastProjection';
import { calcNetWorthProjectionByBucket } from './calculations';
import type { Assets } from '../context/FinanceContext';

const assets = { portfolio: 0, crypto: 0, bsu: 0, bufferAccount: 3_000_000, savingsAccounts: [], houseValue: 0, houseDebt: 0 } as unknown as Assets;
const account = { id: 'a', name: 'IRA', country: 'USA', kind: 'account', amount: 500_000, startAge: 67, growthRate: 0, payoutYears: 10, tax: 'free' } as const;

describe('pension account abroad in the wealth tax', () => {
  it('adds the balance in full, and nothing by default', () => {
    const without = wealthTaxFor(assets, 0, undefined, 2026);
    const withIt = wealthTaxFor(assets, 0, undefined, 2026, undefined, 500_000);
    // Both are over the deduction and in the first bracket: 1.0 % of 500 000.
    expect(withIt.tax - without.tax).toBeCloseTo(5_000, 6);
  });

  const inputs = (inWealthTax?: boolean): ForecastInputs => ({
    currentGross: 0, mortgage: { balance: 0, ratePct: 0, termYears: 0, amortises: false }, region: 'no', customTaxRatePct: 22,
    ipsAnnualContribution: 0, startYear: 2026, startHomeValue: 0, houseGrowthPct: 0, startShares: 0, startOtherAssets: 3_000_000, debts: [],
    foreignPension: { birthYear: 1990, retirementAge: 67, foreignPensions: [{ ...account, ...(inWealthTax ? { inWealthTax } : {}) }] },
  });
  const scenario = { raisePct: 0, savingsPct: 0, returnPct: 0, inflationPct: 0, years: 2, extraMonthly: 0 };

  it('raises the forecast\'s wealth tax only when marked, and never joins net worth', () => {
    const plain = projectForecast({ ...inputs(), foreignPension: undefined }, scenario);
    expect(projectForecast(inputs(), scenario)).toEqual(plain);
    const marked = projectForecast(inputs(true), scenario);
    expect(marked[0].netWorth).toBe(plain[0].netWorth);
    expect(marked[1].wealthTax - plain[1].wealthTax).toBe(5_000);
    expect(marked[1].netWorth).toBe(plain[1].netWorth - 5_000);
  });

  it('raises the asset projection\'s wealth tax the same way', () => {
    const run = (foreignWealthByYear?: number[]) => calcNetWorthProjectionByBucket(
      { stocks: 0, crypto: 0, cash: 3_000_000, house: 0 }, 0, { stocks: 0, crypto: 0, cash: 0, house: 0 }, 1, undefined, undefined,
      { mortgageByYear: [], region: 'no', year: 2026, foreignWealthByYear },
    );
    expect(run([500_000, 500_000])[0].wealthTax - run()[0].wealthTax).toBe(5_000);
    expect(run([500_000, 500_000])[0].total).toBe(run()[0].total);
  });
});

describe('the household behind a second home', () => {
  it('splits what can pay for it from locked savings and companies, and finds the spouse\'s part of the home', () => {
    const a: Assets = {
      ...assets, houseValue: 9_000_000, portfolio: 400_000, bsu: 300_000, bufferAccount: 100_000, crypto: 50_000,
      savingsAccounts: [{ id: 's', name: 'S', balance: 200_000 }],
      coOwners: [{ id: 'c', name: 'C', ownershipPct: 40, spouse: true }, { id: 'd', name: 'D', ownershipPct: 10 }],
    };
    const h = secondHomeHousehold(a, 0, { netWealth: 0 }, '2026-01', 500_000);
    expect(h).toMatchObject({ cash: 300_000, funds: 400_000, homeValue: 9_000_000, spouseHomeShare: 0.4, primaryHomeValue: 4_500_000, primaryHomeShare: 0.5 });
    expect(h.otherAssets).toBe(300_000 + 300_000 + 50_000 + 500_000);
    expect(secondHomeHousehold({ ...a, coOwners: [{ id: 'd', name: 'D', ownershipPct: 50 }] }, 0).spouseHomeShare).toBe(0);
  });
});
