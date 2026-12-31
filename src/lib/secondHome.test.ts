import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  DEFAULT_SECOND_HOME_SCENARIO,
  capitalIncomeRatePct,
  calcPurchaseCosts,
  calcRealBorrowingCapacity,
  DEFAULT_RENTAL_BANK_FACTOR,
  type RealBorrowingCapacityInput,
  taxOnNet,
  calcRentTax,
  calcSaleExemption,
  calcScenarioTax,
  calcWealthTaxChange,
  wealthValueOf,
  letMonthsOf,
  livedMonthsOf,
  type Household,
  calcRentalCashflow,
  calcWealthTaxImpact,
  calcPropertyCapitalGains,
  calcBrrr,
  stressRate,
  projectValue,
  scenarioLoan,
  summarizeScenario,
  calcPortfolio,
  portfolioExistingDebt,
  type SecondHomeScenario,
} from './secondHome';
import { LETTING_TAX_PARAMS, calcNorwegianTax, lettingTaxParams, wealthTaxParams } from './norwegianTax';
import type { Debt } from '../context/FinanceContext';

const scenario = (over: Partial<SecondHomeScenario> = {}): SecondHomeScenario => ({
  id: 's1',
  name: 'Test',
  ...DEFAULT_SECOND_HOME_SCENARIO,
  ...over,
});

describe('calcPurchaseCosts', () => {
  it('applies dokumentavgift as a percentage of price plus flat fees', () => {
    const c = calcPurchaseCosts(4_000_000, 2.5, 585, 0);
    expect(c.dokumentavgift).toBe(100_000);
    expect(c.tinglysing).toBe(585);
    expect(c.total).toBe(100_585);
  });

  it('clamps negative inputs to zero', () => {
    const c = calcPurchaseCosts(-100, -2, -50, -10);
    expect(c.total).toBe(0);
  });
});

describe('stressRate', () => {
  it('adds 3pp to the contract rate', () => {
    expect(stressRate(5.5)).toBeCloseTo(8.5);
  });
  it('floors at 7% when the contract rate is low', () => {
    expect(stressRate(2)).toBe(7);
  });
});

describe('taxOnNet', () => {
  it('taxes a net amount at the tax-year capital-income rate (22 %)', () => {
    expect(capitalIncomeRatePct()).toBe(22);
    expect(taxOnNet(100_000)).toBe(22_000);
    expect(taxOnNet(0)).toBe(0);
  });

  it('gives a loss its value as a deduction from other income (§§ 6-1 and 6-40)', () => {
    expect(taxOnNet(-50_000)).toBeCloseTo(-11_000);
    // 700 000 kr in salary has far more than 50 000 kr of taxable income to deduct from.
    expect(taxOnNet(-50_000, 22, { gross: 700_000, interest: 0 })).toBeCloseTo(-11_000);
    // The value is what calcNorwegianTax takes off for the same deduction.
    expect(calcNorwegianTax(700_000, 0, undefined, 50_000).totalTax - calcNorwegianTax(700_000).totalTax).toBeCloseTo(-11_000);
  });

  it('stops at the tax there is to save, and saves nothing without other income', () => {
    expect(taxOnNet(-5_000_000, 22, { gross: 700_000, interest: 0 })).toBeCloseTo(-calcNorwegianTax(700_000).inntektsskatt);
    expect(Object.is(taxOnNet(-50_000, 22, { gross: 0, interest: 0 }), 0)).toBe(true);
  });

  it('counts the interest the user already deducts before the loss', () => {
    // 2026: 450 000 - 95 700 (minstefradrag) - 114 540 (personfradrag) = 239 760, 22 % = 52 747.
    // 80 000 of interest already takes 17 600, so 35 147 is left to save.
    const own = { gross: 450_000, interest: 80_000 };
    const left = calcNorwegianTax(450_000).inntektsskatt - 17_600;
    expect(taxOnNet(-179_118, 22, own)).toBeCloseTo(-left);
    expect(taxOnNet(-50_000, 22, own)).toBeCloseTo(-11_000);
    const s = scenario({ monthlyRent: 0, committed: true });
    expect(calcScenarioTax(s, own).rent.tax).toBeCloseTo(-left);
    expect(summarizeScenario(s, own).afterTaxMonthlyCashflow).toBeCloseTo(calcRentalCashflow(s, 3_000_000, own).afterTaxMonthlyCashflow);
    expect(calcPortfolio([s, { ...s, id: 's2' }], 450_000, 0, 80_000).combinedMonthlyCashflow)
      .toBeCloseTo((2 * calcRentalCashflow(s, 3_000_000).preTaxAnnualCashflow + left) / 12);
  });
});

// Skatteloven § 7-2. No interest and 10 000 kr in costs, so each figure is easy to follow.
describe('calcRentTax', () => {
  const s = (over: Partial<SecondHomeScenario>) => scenario({ deductibleCostsAnnual: 10_000, ...over });

  it('has the amounts of § 7-2 for 2025 and later', () => {
    expect(LETTING_TAX_PARAMS[2025]).toEqual({ ownHomeLimit: 20_000, flatRateFree: 15_000, flatRateShare: 0.85 });
    expect(lettingTaxParams(2027)).toBe(LETTING_TAX_PARAMS[2025]);
  });

  it('taxes a home that is only let after costs, whatever the length of the tenancies', () => {
    expect(calcRentTax(s({}), 180_000)).toEqual({ rule: 'net', taxableRent: 170_000 });
    // Not the owner's home, so the short-let rule does not apply (Skatte-ABC B-17-4.2.1).
    expect(calcRentTax(s({ homeUse: 'let', letTerm: 'short' }), 180_000)).toEqual({ rule: 'net', taxableRent: 170_000 });
    expect(calcRentTax(s({}), 0)).toEqual({ rule: 'net', taxableRent: -10_000 });
  });

  it('is tax-free when the owner uses at least half by rental value, whatever the rent', () => {
    for (const rent of [0, 180_000, 50_000_000]) {
      expect(calcRentTax(s({ homeUse: 'own', ownSharePct: 50 }), rent)).toEqual({ rule: 'ownHalf', taxableRent: 0 });
    }
    expect(calcRentTax(s({ homeUse: 'own' }), 180_000).rule).toBe('ownHalf');
    expect(calcRentTax(s({ homeUse: 'own', ownSharePct: 49.9 }), 180_000).rule).toBe('ownOverLimit');
  });

  it('taxes all the rent, not the part above, when most of the home is let for more than 20 000 kr', () => {
    const most = s({ homeUse: 'own', ownSharePct: 30 });
    expect(calcRentTax(most, 20_000)).toEqual({ rule: 'ownUnderLimit', taxableRent: 0 });
    expect(calcRentTax(most, 20_001)).toEqual({ rule: 'ownOverLimit', taxableRent: 10_001 });
    const away = s({ homeUse: 'own', letScope: 'whole', letMonths: 2 });
    expect(calcRentTax(away, 20_000).rule).toBe('ownUnderLimit');
    expect(calcRentTax(away, 40_000)).toEqual({ rule: 'ownOverLimit', taxableRent: 30_000 });
  });

  it('taxes 85 % of short-let rent above 15 000 kr in the owner\'s home, with no costs deducted', () => {
    const short = s({ homeUse: 'own', letTerm: 'short', letMonths: 3 });
    expect(calcRentTax(short, 0)).toEqual({ rule: 'flatFree', taxableRent: 0 });
    expect(calcRentTax(short, 15_000)).toEqual({ rule: 'flatFree', taxableRent: 0 });
    expect(calcRentTax(short, 15_100)).toEqual({ rule: 'flatTaxed', taxableRent: 85 });
    // (115 000 - 15 000) x 85 %
    expect(calcRentTax(short, 115_000).taxableRent).toBeCloseTo(85_000);
    expect(calcRentTax(short, 10_015_000).taxableRent).toBeCloseTo(8_500_000);
  });

  it('uses the same rule for the owner\'s holiday home, and the main rule when it is let all year', () => {
    expect(calcRentTax(s({ homeUse: 'holiday', letMonths: 4 }), 55_000)).toEqual({ rule: 'flatTaxed', taxableRent: 34_000 });
    expect(calcRentTax(s({ homeUse: 'holiday' }), 55_000).rule).toBe('flatTaxed');
    expect(calcRentTax(s({ homeUse: 'own', letScope: 'whole' }), 55_000).rule).toBe('ownOverLimit');
    expect(calcRentTax(s({ homeUse: 'holiday', letMonths: 12 }), 55_000)).toEqual({ rule: 'netAllYear', taxableRent: 45_000 });
    expect(calcRentTax(s({ homeUse: 'own', letScope: 'whole', letMonths: 12 }), 55_000).rule).toBe('netAllYear');
    // A part can be let all year: the owner still lives in the rest.
    expect(calcRentTax(s({ homeUse: 'own', letMonths: 12 }), 55_000).rule).toBe('ownHalf');
  });
});

describe('letMonthsOf', () => {
  it('starts at 2 where the owner must use the home between the lets, else at 12; a given value wins', () => {
    expect(letMonthsOf(scenario({ homeUse: 'holiday' }))).toBe(2);
    expect(letMonthsOf(scenario({ homeUse: 'own', letScope: 'whole' }))).toBe(2);
    expect(letMonthsOf(scenario({ homeUse: 'own' }))).toBe(12);
    expect(letMonthsOf(scenario({}))).toBe(12);
    for (const letMonths of [0, 5, 12]) expect(letMonthsOf(scenario({ homeUse: 'holiday', letMonths }))).toBe(letMonths);
  });
});

// Skatteloven §§ 9-3 and 9-4.
describe('calcSaleExemption', () => {
  const rule = (over: Partial<SecondHomeScenario>) => calcSaleExemption(scenario(over));

  it('taxes a home that was only let', () => {
    expect(rule({})).toEqual({ rule: 'taxable', exemptShare: 0 });
  });

  it('needs one year lived there of the last two', () => {
    expect(rule({ livedMonths: 11 }).exemptShare).toBe(0);
    expect(rule({ livedMonths: 12 })).toEqual({ rule: 'lived', exemptShare: 1 });
    expect(rule({ homeUse: 'own' })).toEqual({ rule: 'lived', exemptShare: 1 });
  });

  it('does not count the months the whole home is let as lived there', () => {
    const whole = (over: Partial<SecondHomeScenario>) => scenario({ homeUse: 'own', letScope: 'whole', ...over });
    expect(livedMonthsOf(whole({}))).toBe(20);
    expect(calcSaleExemption(whole({ letMonths: 6 })).rule).toBe('lived'); // 24 - 12
    expect(calcSaleExemption(whole({ letMonths: 7 })).rule).toBe('taxable'); // 24 - 14
    expect(livedMonthsOf(whole({ letMonths: 12 }))).toBe(0);
    // Owned 18 months and let 6 of 12: lived there 9.
    expect(livedMonthsOf(whole({ letMonths: 6, holdYears: 1.5 }))).toBe(9);
    // The user knows better: a short absence does not stop the time (Skatte-ABC B-15-4.3.8).
    expect(calcSaleExemption(whole({ letMonths: 10, livedMonths: 12 })).rule).toBe('lived');
    // A part that is let does not move the owner out.
    expect(livedMonthsOf(scenario({ homeUse: 'own', letMonths: 10 }))).toBe(24);
    // Let 10 months a year: the gain is taxed.
    const { sale } = calcScenarioTax(whole({ letMonths: 10 }));
    expect(sale.tax).toBeCloseTo(sale.gain * 0.22);
    // 4 000 000 x 1.03^10 less 3 %, less 4 100 585.
    expect(sale.gain).toBeCloseTo(4_000_000 * 1.03 ** 10 * 0.97 - 4_100_585);
    expect(sale.gain).toBeGreaterThan(1_000_000);
  });

  it('needs more than one year of ownership', () => {
    expect(rule({ homeUse: 'own', holdYears: 1 }).exemptShare).toBe(0);
    expect(rule({ homeUse: 'own', holdYears: 1.5 }).exemptShare).toBe(1);
    expect(rule({ homeUse: 'own', holdYears: 0 }).exemptShare).toBe(0);
  });

  it('frees only the owner\'s part when they used less than half', () => {
    expect(rule({ homeUse: 'own', ownSharePct: 50 })).toEqual({ rule: 'lived', exemptShare: 1 });
    expect(rule({ homeUse: 'own', ownSharePct: 40 })).toEqual({ rule: 'livedShare', exemptShare: 0.4 });
    expect(rule({ homeUse: 'own', letScope: 'whole', letMonths: 2, ownSharePct: 0 }).exemptShare).toBe(1);
  });

  it('needs more than five years of ownership and five of the last eight in use for a holiday home', () => {
    const h = { homeUse: 'holiday' as const, letMonths: 3 };
    expect(rule({ ...h, holdYears: 5 })).toEqual({ rule: 'holidayTaxable', exemptShare: 0 });
    expect(rule({ ...h, holdYears: 6 })).toEqual({ rule: 'holidayUsed', exemptShare: 1 });
    expect(rule({ ...h, holdYears: 10, holidayYears: 4 }).exemptShare).toBe(0);
    expect(rule({ ...h, holdYears: 10, holidayYears: 5 }).exemptShare).toBe(1);
    expect(rule({ ...h, letMonths: 12, holdYears: 10 }).exemptShare).toBe(0);
  });
});

describe('calcScenarioTax', () => {
  it('keeps the interest deduction when the rent is tax-free', () => {
    const s = scenario({ homeUse: 'own', equityShare: 0.5 });
    const { rent } = calcScenarioTax(s);
    expect(rent.taxableRent).toBe(0);
    expect(rent.interest).toBeGreaterThan(50_000);
    expect(rent.tax).toBeCloseTo(-rent.interest * 0.22);
  });

  it('uses the interest of a serial loan for the rent tax, the loss and its cap, and the same debt for wealth', () => {
    // 3 000 000 over 25 years at 5.5 %: 10 000 of principal a month. The interest of year one is on
    // 3 000 000, 2 990 000, ... 2 890 000, so 35 340 000 x 5.5 % / 12 = 161 975.
    const s = scenario({ loanType: 'serial' });
    const own = { gross: 450_000, interest: 80_000 };
    const cf = calcRentalCashflow(s, 3_000_000, own);
    expect(cf.annualInterest).toBeCloseTo(161_975);
    expect(cf.annualPrincipal).toBeCloseTo(120_000);
    // Rent 171 000 - costs 36 000 - interest = a loss of 26 975, 22 % of it is 5 934.50.
    expect(cf.rentalIncomeTax).toBeCloseTo(-5_934.5);
    // 171 000 - 36 000 running costs - 281 975 to the bank + 5 934.50.
    expect(cf.afterTaxAnnualCashflow).toBeCloseTo(-141_040.5);
    // Tax-free rent: only the interest counts, 22 % of 161 975 = 35 634.50, more than the
    // 35 147.20 there is to save on 450 000 with 80 000 of interest (2026).
    const free = { ...s, homeUse: 'own' as const };
    expect(calcScenarioTax(free).rent.tax).toBeCloseTo(-35_634.5);
    const cap = calcNorwegianTax(450_000, 0, 2026).inntektsskatt - 17_600;
    expect(cap).toBeCloseTo(35_147.2);
    vi.useFakeTimers({ now: new Date('2026-06-15') });
    expect(calcScenarioTax(free, own).rent.tax).toBeCloseTo(-cap);
    vi.useRealTimers();
    // The debt on the day of the purchase is the same as with an annuity.
    const h: Household = { primaryHomeValue: 0, homeValue: 0, spouseHomeShare: 0, shares: 0, funds: 0, otherAssets: 5_000_000, cash: 5_000_000, debt: 0 };
    expect(calcScenarioTax(s, own, h).wealth.tax).toBeCloseTo(-1_005.85);
  });

  it('counts the rent only for the months it is let', () => {
    const cf = calcRentalCashflow(scenario({ homeUse: 'own', letScope: 'whole', letMonths: 2, monthlyRent: 10_000, vacancyPct: 0 }), 0);
    expect(cf.grossAnnualRent).toBe(20_000);
    expect(cf.rentTax.rule).toBe('ownUnderLimit');
    // letMonths belongs to a home the owner uses; a let home has vacancyPct.
    expect(calcRentalCashflow(scenario({ letMonths: 2, monthlyRent: 10_000 }), 0).grossAnnualRent).toBe(120_000);
  });

  it('taxes a sale by the years owned and lived there', () => {
    // Price and costs 4 100 585, sold for 5 000 000 less 3 %: gain 749 415, tax 164 871.
    const base = { annualAppreciationPct: 25, holdYears: 1 };
    const taxed = calcScenarioTax(scenario({ ...base, homeUse: 'own' })).sale;
    expect(taxed.gain).toBeCloseTo(749_415);
    expect(taxed.tax).toBeCloseTo(164_871.3);
    const free = calcScenarioTax(scenario({ ...base, homeUse: 'own', holdYears: 2 })).sale;
    expect(free.gain).toBeGreaterThan(749_415);
    expect(free.tax).toBe(0);
    const part = calcScenarioTax(scenario({ ...base, homeUse: 'own', holdYears: 2, ownSharePct: 40 })).sale;
    expect(part.tax).toBeCloseTo(part.gain * 0.6 * 0.22);
  });

  it('deducts a loss only when a gain would be taxable (§ 9-4)', () => {
    // Sold at cost price: the loss is the costs, 100 585 + 120 000 = 220 585.
    const taxed = calcScenarioTax(scenario({ annualAppreciationPct: 0 })).sale;
    expect(taxed.gain).toBeCloseTo(-220_585);
    expect(taxed.tax).toBeCloseTo(-48_528.7);
    const free = calcScenarioTax(scenario({ annualAppreciationPct: 0, homeUse: 'own' })).sale;
    expect(free.gain).toBeCloseTo(-220_585);
    expect(free.tax).toBe(0);
  });
});

// Skatteloven §§ 2-10, 4-10. Bought for 4 000 000 + 100 585 with a loan of 3 000 000:
// 1 100 585 of the user's own money leaves the bank.
describe('calcWealthTaxChange', () => {
  // The amounts are worked out by hand with the bunnfradrag of 2026.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  // All of `otherAssets` is cash and all `shares` are funds, unless a test says otherwise.
  const today = (over: Partial<Household> = {}): Household => {
    const h = { primaryHomeValue: 0, shares: 0, otherAssets: 5_000_000, debt: 0, ...over };
    return { cash: h.otherAssets, funds: h.shares, homeValue: h.primaryHomeValue, spouseHomeShare: 0, ...h };
  };

  it('is the lost purchase costs when the money moves from the bank to a secondary home', () => {
    // Net wealth falls by 100 585, all of it taxed at 1 %.
    expect(calcWealthTaxChange(scenario(), today())).toBeCloseTo(-1_005.85);
  });

  it('is 0 for a household below the bunnfradrag, where the marginal rate says 10 000', () => {
    const s = scenario();
    expect(calcWealthTaxChange(s, today({ otherAssets: 1_200_000 }))).toBe(0);
    expect(calcScenarioTax({ ...s, wealthTaxFromBalances: false }, undefined, today({ otherAssets: 1_200_000 })).wealth)
      .toEqual({ tax: 10_000, fromBalances: false, rule: 'secondary' });
    expect(calcScenarioTax(s, undefined, today({ otherAssets: 1_200_000 })).wealth).toEqual({ tax: 0, fromBalances: true, rule: 'secondary' });
    expect(calcScenarioTax(s).wealth.fromBalances).toBe(false);
  });

  it('counts shares at full value once they are sold for the purchase', () => {
    // Wealth before: 0.8 x 5 000 000 = 4 000 000. After: 0.8 x 3 899 415 + 4 000 000, less the
    // debt of 3 000 000 reduced by 20 % x 3 899 415 / 7 899 415: 4 415 703.
    const debt = 3_000_000 * (1 - 0.2 * 3_899_415 / 7_899_415);
    expect(calcWealthTaxChange(scenario(), today({ otherAssets: 0, shares: 5_000_000 })))
      .toBeCloseTo((0.8 * 3_899_415 + 4_000_000 - debt - 4_000_000) * 0.01);
  });

  it('counts money the household does not have as debt', () => {
    // The home is worth 3 000 000 for wealth tax; the purchase only loses the costs.
    const poor = today({ otherAssets: 0, primaryHomeValue: 12_000_000 });
    expect(calcWealthTaxChange(scenario(), poor)).toBeCloseTo(-1_005.85);
  });

  it('makes the new home the primary one and today\'s home a secondary one when the owner moves in', () => {
    const t = today({ primaryHomeValue: 6_000_000 });
    // Before: 1 500 000 + 5 000 000. After: 1 000 000 + 6 000 000 + 3 899 415 - 3 000 000.
    expect(calcWealthTaxChange(scenario({ homeUse: 'own' }), t)).toBeCloseTo((7_899_415 - 6_500_000) * 0.01);
  });

  it('takes the money from cash, then funds, and not from locked savings or unlisted shares', () => {
    // 1 100 585 needed: 100 000 cash, 200 000 funds, and 800 585 the household does not have.
    // Untouched: 4 900 000 locked (BSU, foreign pension) and 1 000 000 in a company.
    const h = today({ shares: 1_200_000, cash: 100_000, funds: 200_000 });
    const net = (shares: number, other: number, debt: number) =>
      0.8 * shares + other - debt * (1 - 0.2 * shares / (shares + other));
    const after = net(1_000_000, 4_900_000 + 4_000_000, 3_000_000 + 800_585);
    expect(calcWealthTaxChange(scenario(), h)).toBeCloseTo((after - net(1_200_000, 5_000_000, 0)) * 0.01);
  });

  it('revalues the part of today\'s home the spouse owns when the couple moves', () => {
    // Before: 25 % of the user's 4 500 000 + 2 500 000 - 1 000 000 = 2 625 000, and the spouse's
    // 1 500 000: 4 125 000, 325 000 above the couple's 3 800 000 = 3 250 kr.
    // After: 25 % of 7 000 000 + 574 415 + 4 500 000 - 6 250 000 = 574 415, and the spouse's
    // 1 500 000 + 75 % of 4 500 000 = 4 875 000: 1 649 415 above = 16 494 kr.
    const h = today({
      primaryHomeValue: 4_500_000, primaryHomeShare: 0.5, homeValue: 9_000_000, spouseHomeShare: 0.5,
      otherAssets: 2_500_000, debt: 1_000_000, spouse: { netWealth: 1_500_000 },
    });
    const s = scenario({ homeUse: 'own', purchasePrice: 7_000_000 });
    expect(calcWealthTaxChange(s, h)).toBeCloseTo(13_244.15);
    // Another co-owner is not part of the household, nor is a spouse who is taxed alone.
    expect(calcWealthTaxChange(s, { ...h, spouseHomeShare: 0 })).toBeCloseTo(-3_250);
    expect(calcWealthTaxChange(s, { ...h, spouse: undefined })).toBeCloseTo(calcWealthTaxChange(s, { ...h, spouse: undefined, spouseHomeShare: 0 }));
    // Today's home stays the primary one when nobody moves.
    const rental = scenario({ purchasePrice: 7_000_000 });
    expect(calcWealthTaxChange(rental, h)).toBeCloseTo(calcWealthTaxChange(rental, { ...h, spouseHomeShare: 0 }));
  });

  it('is the joint tax for spouses, and holds an unknown spouse at today\'s figure', () => {
    const t = today({ otherAssets: 1_500_000 });
    // One person: below the bunnfradrag before and after.
    expect(calcWealthTaxChange(scenario(), t)).toBe(0);
    // With a spouse who has 3 000 000, the couple is above the doubled bunnfradrag.
    expect(calcWealthTaxChange(scenario(), { ...t, spouse: { netWealth: 3_000_000 } })).toBeCloseTo(-1_005.85);
    // Unknown = the same as the user's 5 000 000 before; it must not follow the purchase.
    expect(calcWealthTaxChange(scenario(), today({ spouse: { netWealth: null } }))).toBeCloseTo(-1_005.85);
  });

  it('values each use as § 4-10 does', () => {
    expect(wealthValueOf(scenario(), 4_000_000)).toBe(4_000_000);
    expect(wealthValueOf(scenario({ homeUse: 'own' }), 4_000_000)).toBe(1_000_000);
    expect(wealthValueOf(scenario({ homeUse: 'holiday', letMonths: 2 }), 4_000_000)).toBe(1_200_000);
    // Let all year: a home is no longer the primary one, a cabin is still a cabin (Skatte-ABC B-11-2.5).
    expect(wealthValueOf(scenario({ homeUse: 'own', letScope: 'whole', letMonths: 12 }), 4_000_000)).toBe(4_000_000);
    expect(wealthValueOf(scenario({ homeUse: 'holiday', letMonths: 12 }), 4_000_000)).toBe(1_200_000);
  });

  it('values a cabin that is let all year at 30 %', () => {
    // Own money 825 585. Before: 2 250 000 + 1 600 000 + 3 000 000 - 2 000 000 x (1 - 0.2 x 2/14) = 4 907 143.
    // After: 2 250 000 + 1 600 000 + 2 174 415 + 900 000 - 4 250 000 x (1 - 0.2 x 2/14.074415) = 2 795 200.
    const h = today({ primaryHomeValue: 9_000_000, shares: 2_000_000, otherAssets: 3_000_000, debt: 2_000_000 });
    const cabin = scenario({ homeUse: 'holiday', letMonths: 12, purchasePrice: 3_000_000 });
    expect(Math.round(calcWealthTaxChange(cabin, h))).toBe(-21_119);
  });

  it('puts money a refinancing pays out in the bank', () => {
    // Bought for 2 000 000 + 50 585, renovated for 100 000, refinanced at 75 % of 4 000 000.
    const s = scenario({ strategy: 'brrr', purchasePrice: 2_000_000, renovationCost: 100_000, afterRepairValue: 4_000_000 });
    // The value rises by 4 000 000 - 2 150 585.
    expect(calcWealthTaxChange(s, today())).toBeCloseTo((4_000_000 - 2_150_585) * 0.01);
  });
});

// What the model gave before own use, losses and the household's wealth tax were in it.
// A scenario stored then has none of the new fields.
describe('a scenario stored before the own-use fields', () => {
  const legacyRentTax = (rent: number, costs: number, interest: number) => Math.max(0, rent - costs - interest) * 0.22;
  let seed = 20261231;
  const rnd = (min: number, max: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.round(min + (seed / 2_147_483_648) * (max - min));
  };

  it('keeps every figure, except that a loss now saves tax', () => {
    let profits = 0, losses = 0, saleLosses = 0;
    for (let i = 0; i < 2_000; i++) {
      const { wealthTaxFromBalances: _new, ...defaults } = DEFAULT_SECOND_HOME_SCENARIO;
      const s: SecondHomeScenario = {
        ...defaults, id: 'x', name: 'x', strategy: rnd(0, 1) ? 'rent' : 'brrr',
        purchasePrice: rnd(500_000, 9_000_000), equityShare: rnd(0, 100) / 100, mortgageRatePct: rnd(1, 9), termYears: rnd(5, 30),
        monthlyRent: rnd(0, 45_000), vacancyPct: rnd(0, 30), monthlyOperatingCosts: rnd(0, 6_000), deductibleCostsAnnual: rnd(0, 70_000),
        renovationCost: rnd(0, 600_000), afterRepairValue: rnd(500_000, 11_000_000), holdYears: rnd(0, 20),
        annualAppreciationPct: rnd(-3, 7), documentedImprovements: rnd(0, 300_000), marginalWealthTaxPct: rnd(0, 11) / 10,
      };
      const loan = scenarioLoan(s);
      const cf = calcRentalCashflow(s, loan);
      const was = legacyRentTax(s.monthlyRent * 12 * (1 - s.vacancyPct / 100), s.deductibleCostsAnnual, cf.annualInterest);
      if (cf.taxableNet >= 0) { profits++; expect(cf.rentalIncomeTax).toBeCloseTo(was, 6); }
      else { losses++; expect(was).toBe(0); expect(cf.rentalIncomeTax).toBeCloseTo(cf.taxableNet * 0.22, 6); }
      expect(cf.afterTaxAnnualCashflow).toBeCloseTo(cf.preTaxAnnualCashflow - cf.rentalIncomeTax, 6);

      const market = s.strategy === 'brrr' ? s.afterRepairValue : s.purchasePrice;
      const costs = calcPurchaseCosts(s.purchasePrice, 2.5, 585, 0).total;
      const improvements = s.documentedImprovements + (s.strategy === 'brrr' ? s.renovationCost : 0);
      const sold = projectValue(market, s.annualAppreciationPct, s.holdYears);
      const gain = sold - s.purchasePrice - costs - improvements - sold * 0.03;
      const tax = calcScenarioTax(s, undefined, { primaryHomeValue: 5_000_000, homeValue: 5_000_000, spouseHomeShare: 0, shares: 0, funds: 0, otherAssets: 9_000_000, cash: 9_000_000, debt: 0 });
      if (gain < 0) saleLosses++;
      expect(tax.sale.tax).toBeCloseTo(gain * 0.22, 4);
      expect(tax.wealth).toEqual({ tax: Math.max(0, market - loan) * (s.marginalWealthTaxPct / 100), fromBalances: false, rule: 'secondary' });
    }
    expect(Math.min(profits, losses, saleLosses)).toBeGreaterThan(100);
  }, 30_000);
});

describe('calcRentalCashflow', () => {
  it('computes gross/net yield and after-tax cashflow', () => {
    const s = scenario({ purchasePrice: 4_000_000, monthlyRent: 15_000, vacancyPct: 0, monthlyOperatingCosts: 3_000 });
    const cf = calcRentalCashflow(s, 3_000_000);
    expect(cf.grossAnnualRent).toBe(180_000);
    expect(cf.effectiveRent).toBe(180_000);
    expect(cf.grossYieldPct).toBeCloseTo(4.5); // 180k / 4M
    expect(cf.annualOperatingCosts).toBe(36_000);
    expect(cf.netOperatingIncome).toBe(144_000);
    // NOI 144k / (4M + purchase costs) ~ just under 3.6%
    expect(cf.netYieldPct).toBeGreaterThan(3);
    expect(cf.netYieldPct).toBeLessThan(3.6);
    expect(cf.annualInterest).toBeGreaterThan(0);
    expect(cf.afterTaxAnnualCashflow).toBe(cf.preTaxAnnualCashflow - cf.rentalIncomeTax);
    expect(cf.afterTaxMonthlyCashflow).toBeCloseTo(cf.afterTaxAnnualCashflow / 12);
  });

  it('applies vacancy to the effective rent', () => {
    const cf = calcRentalCashflow(scenario({ monthlyRent: 10_000, vacancyPct: 10 }), 0);
    expect(cf.grossAnnualRent).toBe(120_000);
    expect(cf.effectiveRent).toBeCloseTo(108_000);
  });

  it('guards yields to 0 when the price is 0', () => {
    const cf = calcRentalCashflow(scenario({ purchasePrice: 0 }), 0);
    expect(cf.grossYieldPct).toBe(0);
    expect(cf.netYieldPct).toBe(0);
  });

  it('pays a serial loan with fixed principal', () => {
    // 2 400 000 over 20 years at 6 %: 10 000 principal a month; interest
    // 12 000 falling 50 a month: 12 x 12 000 - 50 x 66 = 140 700.
    const s = scenario({ purchasePrice: 3_200_000, equityShare: 0.25, mortgageRatePct: 6, termYears: 20, loanType: 'serial' });
    const cf = calcRentalCashflow(s, 2_400_000);
    expect(cf.annualPrincipal).toBeCloseTo(120_000, 6);
    expect(cf.annualInterest).toBeCloseTo(140_700, 6);
    expect(summarizeScenario(s).afterTaxMonthlyCashflow).toBe(cf.afterTaxMonthlyCashflow);
    expect(calcRentalCashflow({ ...s, loanType: 'annuity' }, 2_400_000)).toEqual(calcRentalCashflow({ ...s, loanType: undefined }, 2_400_000));
  });

  it('has no debt service when there is no loan', () => {
    const cf = calcRentalCashflow(scenario(), 0);
    expect(cf.annualInterest).toBe(0);
    expect(cf.annualPrincipal).toBe(0);
    expect(cf.annualDebtService).toBe(0);
  });
});

describe('calcWealthTaxImpact', () => {
  it('values a secondary home at 100% of market value net of debt', () => {
    const w = calcWealthTaxImpact(4_000_000, 3_000_000, 0.85);
    expect(w.addedTaxableWealth).toBe(1_000_000);
    expect(w.marginalWealthTax).toBeCloseTo(8_500);
  });

  it('floors negative added wealth to 0 tax', () => {
    const w = calcWealthTaxImpact(2_000_000, 3_000_000, 1);
    expect(w.addedTaxableWealth).toBe(-1_000_000);
    expect(w.marginalWealthTax).toBe(0);
  });
});

describe('calcPropertyCapitalGains', () => {
  it('taxes the gain at 22% net of costs and improvements', () => {
    // gain = 5.5M − 4M − 100k − 200k − (5.5M×3%=165k) = 1_035_000
    const g = calcPropertyCapitalGains(5_500_000, 4_000_000, 100_000, 200_000, 3, 22);
    expect(g.saleCosts).toBe(165_000);
    expect(g.gain).toBe(1_035_000);
    expect(g.tax).toBeCloseTo(227_700);
    expect(g.netProceeds).toBeCloseTo(5_500_000 - 165_000 - 227_700);
  });

  it('gives a deductible loss its tax value, and an exempt one nothing (§ 9-4)', () => {
    // 3 000 000 - 4 000 000 - 100 000 - 90 000 = -1 190 000
    const g = calcPropertyCapitalGains(3_000_000, 4_000_000, 100_000, 0, 3);
    expect(g.gain).toBe(-1_190_000);
    expect(g.tax).toBeCloseTo(-261_800);
    expect(calcPropertyCapitalGains(3_000_000, 4_000_000, 100_000, 0, 3, 22, 1).tax).toBe(0);
  });
});

describe('calcBrrr', () => {
  it('computes cash-out and capital left in after a revalue', () => {
    // price 4M, 25% equity → equity 1M, loan 3M. reno 500k. ARV 5M, refi 75% → 3.75M
    const r = calcBrrr(scenario({ purchasePrice: 4_000_000, equityShare: 0.25, renovationCost: 500_000, afterRepairValue: 5_000_000, refinanceLtvPct: 75 }));
    expect(r.initialEquity).toBe(1_000_000);
    expect(r.initialLoan).toBe(3_000_000);
    expect(r.maxRefiLoan).toBe(3_750_000);
    expect(r.cashOut).toBe(750_000); // 3.75M − 3M
    // cashInvested = 1M equity + purchase costs + 500k reno
    expect(r.capitalLeftIn).toBeCloseTo(r.cashInvested - 750_000);
    expect(r.postRefiLtvPct).toBe(75);
  });

  it('floors cash-out at 0 when ARV is below cost', () => {
    const r = calcBrrr(scenario({ purchasePrice: 4_000_000, equityShare: 0.25, afterRepairValue: 3_000_000, refinanceLtvPct: 75 }));
    expect(r.maxRefiLoan).toBe(2_250_000); // below the 3M initial loan
    expect(r.cashOut).toBe(0);
    expect(r.capitalLeftIn).toBe(r.cashInvested);
  });

  it('guards post-refi LTV to 0 when ARV is 0', () => {
    const r = calcBrrr(scenario({ afterRepairValue: 0 }));
    expect(r.postRefiLtvPct).toBe(0);
  });
});

describe('projectValue', () => {
  it('compounds forward at the annual rate', () => {
    expect(projectValue(1_000_000, 3, 10)).toBeCloseTo(1_343_916.379, 0);
  });
});

describe('scenarioLoan', () => {
  it('uses the purchase loan after equity for a rental', () => {
    expect(scenarioLoan(scenario({ strategy: 'rent', purchasePrice: 4_000_000, equityShare: 0.25 }))).toBe(3_000_000);
  });
  it('uses the refinanced balance for BRRR', () => {
    // ARV 5M × 75% refi = 3.75M
    expect(scenarioLoan(scenario({ strategy: 'brrr', afterRepairValue: 5_000_000, refinanceLtvPct: 75 }))).toBe(3_750_000);
  });
});

describe('summarizeScenario', () => {
  it('rolls up loan, cash needed, yield and LTV', () => {
    const sum = summarizeScenario(scenario({ purchasePrice: 4_000_000, equityShare: 0.25, monthlyRent: 15_000, vacancyPct: 0 }));
    expect(sum.loan).toBe(3_000_000);
    expect(sum.ltvPct).toBeCloseTo(75);
    expect(sum.grossYieldPct).toBeCloseTo(4.5);
    // cash needed = 1M equity + purchase costs (100_585)
    expect(sum.cashNeeded).toBeCloseTo(1_100_585);
  });
});

describe('calcPortfolio', () => {
  it('stacks only committed scenarios onto existing debt', () => {
    const scenarios = [
      scenario({ id: 'a', committed: true, purchasePrice: 4_000_000, equityShare: 0.25 }),   // loan 3M
      scenario({ id: 'b', committed: true, purchasePrice: 2_000_000, equityShare: 0.25 }),   // loan 1.5M
      scenario({ id: 'c', committed: false, purchasePrice: 5_000_000, equityShare: 0.25 }),  // ignored
    ];
    // existing debt 2M, income 900k → 5× = 4.5M cap
    const p = calcPortfolio(scenarios, 900_000, 2_000_000, 0);
    expect(p.committedCount).toBe(2);
    expect(p.totalLoan).toBe(4_500_000);          // 3M + 1.5M
    expect(p.cumulativeDebt).toBe(6_500_000);     // + 2M existing
    expect(p.dtiRatio).toBeCloseTo(6_500_000 / 900_000);
    expect(p.borrowingHeadroom).toBe(0);          // already over the 5× cap
  });

  it('reports positive headroom when under the cap', () => {
    const p = calcPortfolio([scenario({ committed: true, purchasePrice: 2_000_000, equityShare: 0.5 })], 1_000_000, 0, 0);
    // loan 1M, cap 5M → headroom 4M
    expect(p.totalLoan).toBe(1_000_000);
    expect(p.borrowingHeadroom).toBe(4_000_000);
  });

  it('is all-zero when nothing is committed', () => {
    const p = calcPortfolio([scenario({ committed: false })], 900_000, 0, 0);
    expect(p.committedCount).toBe(0);
    expect(p.totalLoan).toBe(0);
    expect(p.combinedMonthlyCashflow).toBe(0);
  });
});

describe('calcRealBorrowingCapacity', () => {
  const base: RealBorrowingCapacityInput = {
    baseAnnualSalary: 800_000,
    bonusAnnual: 100_000,
    includeBonus: false,
    grossAnnualRent: 180_000, // 15k/mo
    rentalBankFactor: DEFAULT_RENTAL_BANK_FACTOR, // 0.85
    existingMortgage: 3_200_000,
    otherDebt: 0,
    creditFrames: 110_000,
    newLoan: 3_000_000,
    cashRequired: 1_100_000,
    liquidAssets: 1_500_000,
  };

  it('credits rent at the bank factor and applies the 5× cap on all debt', () => {
    const r = calcRealBorrowingCapacity(base);
    expect(r.acceptedRentalIncome).toBeCloseTo(153_000, 0); // 180k × 0.85
    expect(r.totalAcceptedIncome).toBeCloseTo(953_000, 0); // base + accepted rent (bonus excluded)
    expect(r.maxTotalDebt).toBeCloseTo(4_765_000, 0); // × 5
    expect(r.existingDebtLoad).toBe(3_310_000); // mortgage + credit frames (full limit)
    expect(r.remainingCapacity).toBeCloseTo(1_455_000, 0);
    expect(r.loanFits).toBe(false); // 3.0M > 1.455M remaining
  });

  it('counts credit frames at their full limit, not the drawn balance', () => {
    const withFrame = calcRealBorrowingCapacity(base);
    const noFrame = calcRealBorrowingCapacity({ ...base, creditFrames: 0 });
    expect(noFrame.remainingCapacity - withFrame.remainingCapacity).toBe(110_000);
  });

  it('including the bonus raises capacity by 5× the bonus', () => {
    const off = calcRealBorrowingCapacity(base);
    const on = calcRealBorrowingCapacity({ ...base, includeBonus: true });
    expect(on.maxTotalDebt - off.maxTotalDebt).toBeCloseTo(500_000, 0); // 100k × 5
  });

  it('a modest loan fits and reports the DTI after purchase', () => {
    const r = calcRealBorrowingCapacity({ ...base, newLoan: 1_000_000, creditFrames: 0 });
    expect(r.loanFits).toBe(true);
    // (3.2M + 1.0M) / 953k ≈ 4.41×
    expect(r.dtiAfterPurchase).toBeCloseTo((3_200_000 + 1_000_000) / 953_000, 4);
  });

  it('flags a liquidity shortfall when cash needed exceeds liquid assets', () => {
    const short = calcRealBorrowingCapacity({ ...base, cashRequired: 2_000_000, liquidAssets: 1_500_000 });
    expect(short.hasEnoughCash).toBe(false);
    expect(short.liquidityGap).toBe(500_000);
    const ok = calcRealBorrowingCapacity({ ...base, cashRequired: 1_000_000, liquidAssets: 1_500_000 });
    expect(ok.hasEnoughCash).toBe(true);
    expect(ok.liquidityGap).toBe(-500_000);
  });

  it('guards zero income (no divide-by-zero in DTI)', () => {
    const r = calcRealBorrowingCapacity({
      ...base, baseAnnualSalary: 0, includeBonus: false, grossAnnualRent: 0,
    });
    expect(r.totalAcceptedIncome).toBe(0);
    expect(r.maxTotalDebt).toBe(0);
    expect(r.dtiAfterPurchase).toBe(0);
    expect(r.loanFits).toBe(false);
  });
});

describe('DEFAULT_SECOND_HOME_SCENARIO', () => {
  it('defaults the marginal wealth-tax rate to the statutory rate above the bunnfradrag', () => {
    // Skatteetaten 2026: 0.35 % kommune + 0.65 % stat = 1.00 % above the innslagspunkt.
    expect(DEFAULT_SECOND_HOME_SCENARIO.marginalWealthTaxPct).toBeCloseTo(wealthTaxParams().brackets[0].rate * 100, 10);
    expect(DEFAULT_SECOND_HOME_SCENARIO.marginalWealthTaxPct).toBeCloseTo(1, 10);
  });
});

describe('portfolioExistingDebt', () => {
  it('counts the mortgage you keep and each credit line at its frame', () => {
    const debts = [
      { id: 'c', name: 'Card', type: 'credit_card', balance: 5_000, creditLimit: 50_000, rate: 0, minPayment: 0, revolving: true },
      { id: 'l', name: 'Loan', type: 'consumer', balance: 20_000, rate: 10, minPayment: 500 },
    ] as Debt[];
    expect(portfolioExistingDebt(3_000_000, debts)).toBe(3_070_000);
    expect(portfolioExistingDebt(Number.NaN, [])).toBe(0);
  });
});
