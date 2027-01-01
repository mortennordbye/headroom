import { describe, it, expect } from 'vitest';
import { calcNorwegianTax, calcWealthTax, SPOUSE_THRESHOLD_FACTOR, WEALTH_TAX_PARAMS, type SpouseWealth } from './norwegianTax';
import { annualMortgageInterest, coupleMortgageInterest, currentMortgage } from './existingMortgage';
import { forecastMortgage, projectForecast, type EffectiveScenario, type ForecastInputs } from './forecastProjection';
import { calcNetWorthProjectionByBucket } from './calculations';
import { interestDeductionShare, interestSplitOf, spouseNotMarked, spouseWealthOf, taxedAsSpouses } from './spouse';
import { spouseDebtShare } from './ownership';
import type { Profile } from './profile';

const cash = (otherAssets: number, spouse?: SpouseWealth, year = 2026, debt = 0) =>
  calcWealthTax({ primaryHomeValue: 0, shares: 0, otherAssets, debt, spouse }, year);

describe('wealth tax for spouses (skatteloven §§ 2-10, 2-13)', () => {
  it('doubles every threshold as Stortingets skattevedtak §§ 2-1 and 2-3 state it', () => {
    const couple = (y: number) => [
      WEALTH_TAX_PARAMS[y].bunnfradrag * SPOUSE_THRESHOLD_FACTOR, WEALTH_TAX_PARAMS[y].brackets[1].from * SPOUSE_THRESHOLD_FACTOR,
    ];
    expect(couple(2025)).toEqual([3_520_000, 41_400_000]);
    expect(couple(2026)).toEqual([3_800_000, 43_000_000]);
    expect(couple(2027)).toEqual([3_980_000, 43_000_000]);
  });

  it('taxes the joint net wealth and splits the tax by each one\'s net wealth', () => {
    // 6.0M + 4.0M = 10.0M; (10.0M - 3.8M) x 1.0 % = 62 000, of which 60 %.
    const r = cash(6_000_000, { netWealth: 4_000_000 });
    expect(r.bunnfradrag).toBe(3_800_000);
    expect(r.taxableBase).toBe(6_200_000);
    expect(r.couple).toEqual({ ownNetWealth: 6_000_000, spouseNetWealth: 4_000_000, assumed: false, netWealth: 10_000_000, tax: 62_000 });
    expect(r.tax).toBeCloseTo(37_200, 6);
    // The spouse's part from their side: the two add up to the couple's tax.
    expect(r.tax + cash(4_000_000, { netWealth: 6_000_000 }).tax).toBeCloseTo(62_000, 6);
  });

  it('uses the higher rate only above the doubled threshold', () => {
    // 2027: (43.0M - 3.98M) x 1.0 % + (50.0M - 43.0M) x 1.1 % = 390 200 + 77 000.
    const r = cash(30_000_000, { netWealth: 20_000_000 }, 2027);
    expect(r.couple?.tax).toBeCloseTo(467_200, 4);
    expect(r.tax).toBeCloseTo(467_200 * 0.6, 4);
  });

  it('gives a spouse with nothing the whole deduction\'s room to the user', () => {
    // 3.8M alone is untaxed for a couple, but 19 000 for a single person.
    expect(cash(3_800_000, { netWealth: 0 }).tax).toBe(0);
    expect(cash(3_800_000).tax).toBeCloseTo(19_000, 6);
  });

  it('moves the excess debt of one spouse to the other (§ 4-30 third paragraph)', () => {
    // The user takes the whole tax on 6.0M - 1.0M = 5.0M: 12 000.
    const r = cash(6_000_000, { netWealth: -1_000_000 });
    expect(r.couple?.netWealth).toBe(5_000_000);
    expect(r.tax).toBeCloseTo(12_000, 6);
    // From the other side: the one in debt pays nothing, but the couple does.
    const d = cash(0, { netWealth: 6_000_000 }, 2026, 1_000_000);
    expect(d.tax).toBe(0);
    expect(d.netWealth).toBe(0);
    expect(d.couple?.tax).toBeCloseTo(12_000, 6);
  });

  it('takes an unknown spouse as equal to the user: the same tax as a single person', () => {
    for (const w of [0, 1_000_000, 3_000_000, 30_000_000]) {
      const r = cash(w, { netWealth: null });
      expect(r.couple?.assumed).toBe(true);
      expect(r.tax).toBeCloseTo(cash(w).tax, 6);
    }
    expect(cash(3_000_000, { netWealth: NaN }).couple?.assumed).toBe(true);
  });

  it('has the own net wealth with its sign, so the joint lines add up', () => {
    for (const [own, spouse] of [[-1_000_000, 6_000_000], [-1_000_000, null], [6_000_000, -1_000_000], [5_000_000, null]] as const) {
      const r = cash(Math.max(0, own), { netWealth: spouse }, 2026, Math.max(0, -own));
      const c = r.couple!;
      expect(c.ownNetWealth).toBe(own);
      expect(c.spouseNetWealth).toBe(spouse ?? own);
      expect(r.taxableBase).toBe(Math.max(0, c.ownNetWealth + c.spouseNetWealth - r.bunnfradrag));
    }
  });

  it('gives finite figures when nobody has any wealth', () => {
    for (const s of [0, -5_000_000, null]) {
      const r = cash(0, { netWealth: s }, 2026, 2_000_000);
      expect([r.tax, r.effectiveRatePct, r.couple?.tax]).toEqual([0, 0, 0]);
    }
  });

  it('leaves a single person\'s breakdown without a couple', () => {
    expect(cash(3_000_000)).not.toHaveProperty('couple');
    expect(cash(3_000_000).bunnfradrag).toBe(1_900_000);
  });
});

describe('who is taxed as a spouse', () => {
  it('is single unless married is chosen, and only under Norwegian rules', () => {
    expect(taxedAsSpouses({})).toBe(false);
    expect(taxedAsSpouses(undefined)).toBe(false);
    expect(taxedAsSpouses({ civilStatus: 'single', spouseNetWealth: 1 })).toBe(false);
    expect(taxedAsSpouses({ civilStatus: 'x' } as unknown as Profile)).toBe(false);
    expect(taxedAsSpouses({ civilStatus: 'married' })).toBe(true);
    expect(taxedAsSpouses({ civilStatus: 'married' }, 'generic')).toBe(false);
    expect(spouseWealthOf({ civilStatus: 'single', spouseNetWealth: 5 })).toBeUndefined();
    expect(spouseWealthOf({ civilStatus: 'married' })).toEqual({ netWealth: null });
    expect(spouseWealthOf({ civilStatus: 'married', spouseNetWealth: -5 })).toEqual({ netWealth: -5 });
  });
});

describe('the interest deduction between spouses', () => {
  const M = '2026-10';
  // The user has 50 % of the loan, the spouse 30 % and a parent 20 %.
  const assets = {
    houseDebt: 4_000_000,
    coOwners: [
      { id: 'a', name: 'Partner', ownershipPct: 40, debtSharePct: 30, spouse: true as const, since: '2026-01' },
      { id: 'b', name: 'Parent', ownershipPct: 10, debtSharePct: 20 },
    ],
  };
  const loan = { rente: 5, nedbetalingstid: 25, nedbetalingstidAsOf: M, currentMortgageBalanceAsOf: M };
  const m = currentMortgage('homeowner', assets, loan, undefined, M);
  const own = annualMortgageInterest(m);
  const married = (interestSharePct?: number): Profile => ({ civilStatus: 'married', interestSharePct });

  it('keeps today\'s deduction until a part is chosen', () => {
    for (const p of [{}, { interestSharePct: 80 }, married(), married(NaN)]) {
      expect(interestSplitOf(p, 'no', assets, M)).toBeNull();
      expect(annualMortgageInterest(m, interestSplitOf(p, 'no', assets, M))).toBe(own);
      expect(interestDeductionShare(p, 'no', assets, M)).toBeCloseTo(0.5, 12);
    }
    expect(interestSplitOf(married(80), 'generic', assets, M)).toBeNull();
  });

  it('splits only the couple\'s interest, never another co-owner\'s', () => {
    const couple = coupleMortgageInterest(m, spouseDebtShare(assets, M));
    expect(couple).toBeCloseTo((own / 0.5) * 0.8, 0); // 80 % of the loan, not 100 %
    for (const pct of [0, 25, 62.5, 100]) {
      expect(annualMortgageInterest(m, interestSplitOf(married(pct), 'no', assets, M))).toBeCloseTo(couple * pct / 100, 6);
    }
    expect(interestDeductionShare(married(100), 'no', assets, M)).toBeCloseTo(0.8, 12);
    // Out of range (a hand-edited file): never more than the couple paid, never negative.
    expect(annualMortgageInterest(m, interestSplitOf(married(500), 'no', assets, M))).toBeCloseTo(couple, 6);
    expect(annualMortgageInterest(m, interestSplitOf(married(-5), 'no', assets, M))).toBe(0);
  });

  it('counts the spouse\'s part only while they are a co-owner, and only when marked', () => {
    expect(spouseDebtShare(assets, '2025-12')).toBe(0);
    expect(spouseDebtShare({ coOwners: assets.coOwners.map(c => ({ ...c, spouse: undefined })) }, M)).toBe(0);
  });

  it('ignores the part while co-owners share the loan and none is marked as the spouse', () => {
    const unmarked = { ...assets, coOwners: assets.coOwners.map(c => ({ ...c, spouse: undefined })) };
    expect(spouseNotMarked(unmarked, M)).toBe(true);
    for (const pct of [0, 50, 100]) {
      expect(interestSplitOf(married(pct), 'no', unmarked, M)).toBeNull();
      expect(annualMortgageInterest(m, interestSplitOf(married(pct), 'no', unmarked, M))).toBe(own);
      expect(interestDeductionShare(married(pct), 'no', unmarked, M)).toBeCloseTo(0.5, 12);
    }
    expect(spouseNotMarked(assets, M)).toBe(false);
  });

  it('uses the part when nobody else is on the loan', () => {
    const past = { ...assets.coOwners[1], until: '2026-01' };
    const noLoan = { ...assets.coOwners[1], debtSharePct: 0 };
    for (const coOwners of [undefined, [], [past], [noLoan]]) {
      const a = { houseDebt: 4_000_000, coOwners };
      expect(spouseNotMarked(a, M)).toBe(false);
      const m2 = currentMortgage('homeowner', a, loan, undefined, M);
      expect(annualMortgageInterest(m2, interestSplitOf(married(40), 'no', a, M))).toBeCloseTo(annualMortgageInterest(m2) * 0.4, 6);
    }
  });

  it('lets a user with no part of the loan deduct the spouse\'s interest', () => {
    const a = { houseDebt: 2_000_000, coOwners: [{ id: 'a', name: 'P', ownershipPct: 50, debtSharePct: 100, spouse: true as const }] };
    const m2 = currentMortgage('homeowner', a, loan, undefined, M);
    expect(annualMortgageInterest(m2)).toBe(0);
    expect(annualMortgageInterest(m2, interestSplitOf(married(100), 'no', a, M))).toBeGreaterThan(90_000);
  });

  it('gives a first buyer nothing to split', () => {
    const fb = currentMortgage('first_buyer', assets, loan, undefined, M);
    expect(annualMortgageInterest(fb, interestSplitOf(married(100), 'no', assets, M))).toBe(0);
  });

  it('the forecast deducts the same interest as the budget in year 0, and the paydown lowers the user\'s part only', () => {
    const split = interestSplitOf(married(100), 'no', assets, M);
    const s: EffectiveScenario = { raisePct: 0, savingsPct: 20, returnPct: 0, inflationPct: 0, years: 3, extraMonthly: 0 };
    const net = (extra: number, sp = split) => projectForecast({ ...base, mortgage: forecastMortgage(m, extra, sp) }, s).map(r => r.net);
    expect(net(0)[0]).toBe(Math.round(calcNorwegianTax(900_000, 0, 2026, annualMortgageInterest(m, split)).netAnnual));
    expect(net(0)[0]).toBeGreaterThan(net(0, null)[0]);
    expect(net(2_000)[0]).toBe(net(0)[0]);
    expect(net(2_000)[2]).toBeLessThan(net(0)[2]);
    // The split changes the tax, never the loan or the home's debt.
    expect(projectForecast({ ...base, mortgage: forecastMortgage(m, 0, split) }, s).map(r => r.homeDebt))
      .toEqual(projectForecast({ ...base, mortgage: forecastMortgage(m) }, s).map(r => r.homeDebt));
  });
});

const base: ForecastInputs = {
  currentGross: 900_000, mortgage: { balance: 0, ratePct: 0, termYears: 0, amortises: false },
  region: 'no', customTaxRatePct: 30, ipsAnnualContribution: 0, startYear: 2026,
  startHomeValue: 0, houseGrowthPct: 0, startShares: 0, startOtherAssets: 6_000_000, debts: [],
};

describe('the projections with a spouse', () => {
  const flat: EffectiveScenario = { raisePct: 0, savingsPct: 0, returnPct: 0, inflationPct: 0, years: 1, extraMonthly: 0 };

  it('charge the user\'s part of the couple\'s tax', () => {
    expect(projectForecast(base, flat)[1].wealthTax).toBe(41_000);
    expect(projectForecast({ ...base, spouse: { netWealth: null } }, flat)[1].wealthTax).toBe(41_000);
    expect(projectForecast({ ...base, spouse: { netWealth: 4_000_000 } }, flat)[1].wealthTax).toBe(37_200);
  });

  it('do so in the Assets projection too', () => {
    const p = (spouse?: SpouseWealth) => calcNetWorthProjectionByBucket(
      { stocks: 0, crypto: 0, cash: 6_000_000, house: 0 }, 0, { stocks: 0, crypto: 0, cash: 0, house: 0 }, 1,
      undefined, undefined, { mortgageByYear: [], region: 'no', year: 2026, spouse })[0].wealthTax;
    expect([p(), p({ netWealth: null }), p({ netWealth: 4_000_000 })]).toEqual([41_000, 41_000, 37_200]);
  });
});

describe('new saving in the forecast\'s wealth tax', () => {
  const s: EffectiveScenario = { raisePct: 0, savingsPct: 50, returnPct: 0, inflationPct: 0, years: 2, extraMonthly: 0 };
  const inputs = { ...base, startShares: 3_000_000, startOtherAssets: 3_000_000 };
  // `r` = the part of the transfers that goes to shares; undefined = no plan.
  const tax = (r?: number) => projectForecast({ ...inputs, savingsSplit: r === undefined ? undefined : { toShares: r, toOther: 1 - r, unallocated: 0 } }, s)[2].wealthTax;

  it('follows the savings plan: shares are valued at 80 %, deposits in full', () => {
    const saved = projectForecast(inputs, s)[1].contribution;
    // Moving the year's saving from deposits to shares takes 20 % of it out of the 1 % base.
    expect(tax(0) - tax(1)).toBeCloseTo(saved * 0.2 * 0.01, -1);
    expect(tax(0)).toBeGreaterThan(tax(0.5));
  });

  it('keeps today\'s ratio when no transfers are set up, or when the plan has the same split', () => {
    expect(tax(0.5)).toBe(tax());
    expect(projectForecast({ ...inputs, savingsSplit: { toShares: 0, toOther: 0, unallocated: 5_000 } }, s)[2].wealthTax).toBe(tax());
  });

  it('a dividend from the user\'s companies is not in the plan: it follows today\'s ratio', () => {
    const dividends = { 2027: { gross: 0, net: 1_000_000 } };
    const at = (toShares: number) => projectForecast({ ...inputs, dividends, savingsSplit: { toShares, toOther: 1 - toShares, unallocated: 0 } }, { ...s, savingsPct: 0 })[2].wealthTax;
    expect(at(1)).toBe(at(0));
  });
});
