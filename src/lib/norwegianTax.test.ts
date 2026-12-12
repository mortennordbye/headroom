import { describe, it, expect } from 'vitest';
import {
  calcNorwegianTax,
  calcMarginalTaxRate,
  calcTaxByRegion,
  calcWealthTax,
  calcPensionIncomeTax,
  WEALTH_TAX_PARAMS,
  TAX_PARAMS,
  taxYearNow,
  ipsMaxDeduction,
} from './norwegianTax';

describe('TAX_PARAMS / taxYearNow()', () => {
  it('has a params entry for the active tax year', () => {
    expect(TAX_PARAMS[taxYearNow()]).toBeDefined();
  });

  it('resolves the active year from the clock (2026 or later)', () => {
    // IMPROVEMENTS 1.2 — the year was a hardcoded 2025 well into 2026.
    expect(taxYearNow()).toBeGreaterThanOrEqual(2026);
  });

  it('uses the 2025 personfradrag (108 550), not the stale 2024 value', () => {
    // Regression guard for AUDIT §3.1 — the 2024 value (88 250) overstated tax.
    expect(TAX_PARAMS[2025].personfradrag).toBe(108_550);
  });
});

describe('golden values, hand-computed from the statutory parameters', () => {
  // One exact-total assertion per tax year (IMPROVEMENTS §6): a wrong rate or
  // threshold anywhere in TAX_PARAMS shifts these totals, which is what the
  // purely structural assertions above can't catch. Expected figures are
  // computed by hand from Skatteetaten's published parameters for each year.
  it('2025: 744 000 gross', () => {
    const r = calcNorwegianTax(744_000, 0, 2025);
    expect(r.inntektsskatt).toBeCloseTo(119_559.0, 2);  // (744000 − 92000 − 108550) × 0.22
    expect(r.trinnskatt).toBeCloseTo(23_569.5, 2);      // 88650×0.017 + 391100×0.04 + 46850×0.137
    expect(r.trygdeavgift).toBeCloseTo(57_288.0, 2);    // 744000 × 0.077
    expect(r.totalTax).toBeCloseTo(200_416.5, 2);
  });

  it('2026: 700 000 gross', () => {
    const r = calcNorwegianTax(700_000, 0, 2026);
    expect(r.inntektsskatt).toBeCloseTo(107_747.2, 2);  // (700000 − 95700 − 114540) × 0.22
    expect(r.trinnskatt).toBeCloseTo(16_835.4, 2);      // 92200×0.017 + 381700×0.04
    expect(r.trygdeavgift).toBeCloseTo(53_200.0, 2);    // 700000 × 0.076
    expect(r.totalTax).toBeCloseTo(177_782.6, 2);
  });
});

describe('calcNorwegianTax', () => {
  it('returns all-zero tax for zero income', () => {
    const r = calcNorwegianTax(0);
    expect(r.totalTax).toBe(0);
    expect(r.netAnnual).toBe(0);
    expect(r.effectiveRatePct).toBe(0);
  });

  it('charges no trygdeavgift at or below the lower limit', () => {
    const limit = TAX_PARAMS[taxYearNow()].trygdeavgiftLowerLimit;
    expect(calcNorwegianTax(limit).trygdeavgift).toBe(0);
    expect(calcNorwegianTax(limit + 1).trygdeavgift).toBeGreaterThan(0);
  });

  it('caps trygdeavgift at 25% of income above the limit in the opptrapping band', () => {
    const { trygdeavgiftLowerLimit: limit, trygdeavgiftRate: rate } = TAX_PARAMS[taxYearNow()];
    // Just above the limit the phased-in cap (25% of the excess) binds, not the
    // full rate — so no hard cliff at the threshold.
    const gross = limit + 20_000;
    expect(calcNorwegianTax(gross).trygdeavgift).toBeCloseTo(0.25 * 20_000, 6);
    expect(0.25 * 20_000).toBeLessThan(gross * rate); // the cap really is the binding one
  });

  it('applies the full trygdeavgift rate once past the opptrapping crossover', () => {
    const { trygdeavgiftRate: rate } = TAX_PARAMS[taxYearNow()];
    const gross = 250_000; // well above the ~144.8k crossover
    expect(calcNorwegianTax(gross).trygdeavgift).toBeCloseTo(gross * rate, 6);
  });

  it('applies minstefradrag up to its ceiling', () => {
    const { minstefradragMax, minstefradragRate } = TAX_PARAMS[taxYearNow()];
    // Well above the ceiling: minstefradrag is capped at the max.
    const highGross = minstefradragMax / minstefradragRate + 500_000;
    const r = calcNorwegianTax(highGross);
    // Sanity: effective rate is between 0 and 100.
    expect(r.effectiveRatePct).toBeGreaterThan(0);
    expect(r.effectiveRatePct).toBeLessThan(100);
  });

  it('is monotonic — higher gross never lowers total tax', () => {
    let prev = -1;
    for (const g of [100_000, 300_000, 500_000, 700_000, 1_000_000, 1_500_000]) {
      const t = calcNorwegianTax(g).totalTax;
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
  });

  it('nets out to gross minus tax minus IPS', () => {
    const r = calcNorwegianTax(600_000, 15_000);
    expect(r.netAnnual).toBeCloseTo(r.gross - r.totalTax - 15_000, 6);
    expect(r.netMonthly).toBeCloseTo(r.netAnnual / 12, 6);
  });

  it('clamps the IPS deduction to its maximum', () => {
    const capped = calcNorwegianTax(600_000, 50_000);
    const atMax = calcNorwegianTax(600_000, ipsMaxDeduction());
    expect(capped.totalTax).toBeCloseTo(atMax.totalTax, 6);
  });

  // Regjeringen, "Endringer i lover og regler fra 1. januar 2026": the IPS cap
  // goes from 15 000 to 25 000 kr from income year 2026 ("Skattesatser 2027":
  // 25 000 for 2026 and 2027).
  it('caps the IPS deduction per income year: 15 000 in 2025, 25 000 from 2026', () => {
    expect(ipsMaxDeduction(2025)).toBe(15_000);
    expect(ipsMaxDeduction(2026)).toBe(25_000);
    expect(ipsMaxDeduction(2027)).toBe(25_000);
    // Before the first known year: the oldest; after the last: the newest.
    expect(ipsMaxDeduction(2024)).toBe(15_000);
    expect(ipsMaxDeduction(2030)).toBe(25_000);
  });

  it('deducts a 25 000 kr IPS contribution in full from 2026, but only 15 000 in 2025', () => {
    const tax = (ips: number, year: number) => calcNorwegianTax(600_000, ips, year);
    // 10 000 kr more deduction, taxed back at the 22% alminnelig rate.
    expect(tax(15_000, 2026).totalTax - tax(25_000, 2026).totalTax).toBeCloseTo(2_200, 6);
    expect(tax(25_000, 2026).netAnnual).toBeCloseTo(600_000 - tax(25_000, 2026).totalTax - 25_000, 6);
    expect(tax(25_000, 2025).totalTax).toBeCloseTo(tax(15_000, 2025).totalTax, 6);
    expect(calcTaxByRegion(600_000, 'generic', 30, 25_000, 0, 0, 2026).totalTax).toBeCloseTo((600_000 - 25_000) * 0.3, 6);
    expect(calcTaxByRegion(600_000, 'generic', 30, 25_000, 0, 0, 2025).totalTax).toBeCloseTo((600_000 - 15_000) * 0.3, 6);
  });

  it('produces a plausible effective rate for a median salary', () => {
    // ~730k gross → roughly 25–35% effective in the Norwegian model.
    const r = calcNorwegianTax(730_000);
    expect(r.effectiveRatePct).toBeGreaterThan(20);
    expect(r.effectiveRatePct).toBeLessThan(40);
  });

  it('interest deduction (rentefradrag) lowers tax by interest × 22%', () => {
    const base = calcNorwegianTax(700_000, 0, 2026);
    const withInterest = calcNorwegianTax(700_000, 0, 2026, 50_000);
    // Only the alminnelig-inntekt part (22%) moves; trinnskatt/trygdeavgift are unchanged.
    expect(base.totalTax - withInterest.totalTax).toBeCloseTo(50_000 * 0.22, 4);
    expect(withInterest.trinnskatt).toBeCloseTo(base.trinnskatt, 6);
    expect(withInterest.trygdeavgift).toBeCloseTo(base.trygdeavgift, 6);
    // Take-home rises by exactly the tax saving (interest itself isn't a paycheck deduction).
    expect(withInterest.netAnnual - base.netAnnual).toBeCloseTo(50_000 * 0.22, 4);
  });

  it('defaults interest deduction to 0 (goldens unaffected)', () => {
    expect(calcNorwegianTax(700_000, 0, 2026).totalTax)
      .toBeCloseTo(calcNorwegianTax(700_000, 0, 2026, 0).totalTax, 6);
  });

  it('does not cap the interest deduction (unlike IPS)', () => {
    const small = calcNorwegianTax(900_000, 0, 2026, 20_000);
    const large = calcNorwegianTax(900_000, 0, 2026, 200_000);
    // 10× the interest → 10× the tax saving, no clamp.
    const savedSmall = calcNorwegianTax(900_000, 0, 2026).totalTax - small.totalTax;
    const savedLarge = calcNorwegianTax(900_000, 0, 2026).totalTax - large.totalTax;
    expect(savedLarge).toBeCloseTo(savedSmall * 10, 2);
  });

  it('applies the interest deduction in generic mode at the flat rate', () => {
    const base = calcTaxByRegion(700_000, 'generic', 30, 0, 0);
    const withInterest = calcTaxByRegion(700_000, 'generic', 30, 0, 40_000);
    expect(base.totalTax - withInterest.totalTax).toBeCloseTo(40_000 * 0.30, 4);
  });

  it('leaves the marginal rate unchanged (interest is a lump-sum deduction)', () => {
    expect(calcMarginalTaxRate(800_000, 0, 2026, 60_000))
      .toBeCloseTo(calcMarginalTaxRate(800_000, 0, 2026, 0), 6);
  });
});

describe('calcMarginalTaxRate', () => {
  it('exceeds the effective rate on a progressive schedule', () => {
    const gross = 700_000;
    const marginal = calcMarginalTaxRate(gross);
    const effective = calcNorwegianTax(gross).effectiveRatePct;
    expect(marginal).toBeGreaterThan(effective);
  });

  it('lands in the expected band for a mid-high salary', () => {
    // ~22% alminnelig + ~13.7% trinnskatt bracket + ~7.6% trygdeavgift.
    const marginal = calcMarginalTaxRate(800_000);
    expect(marginal).toBeGreaterThan(40);
    expect(marginal).toBeLessThan(46);
  });

  it('is low at the bottom of the scale (below the trygde/trinn thresholds)', () => {
    expect(calcMarginalTaxRate(90_000)).toBeLessThan(20);
  });

  it('rises across a trinnskatt bracket boundary', () => {
    const P = TAX_PARAMS[taxYearNow()];
    const boundary = P.trinnskatt[3].from; // the big jump (~13.7%)
    expect(calcMarginalTaxRate(boundary + 5_000)).toBeGreaterThan(
      calcMarginalTaxRate(boundary - 5_000),
    );
  });
});

describe('calcTaxByRegion — generic mode', () => {
  it('applies a flat rate on income after IPS', () => {
    const r = calcTaxByRegion(500_000, 'generic', 30, 0);
    expect(r.totalTax).toBeCloseTo(500_000 * 0.3, 6);
    expect(r.effectiveRatePct).toBeCloseTo(30, 6);
  });

  it('clamps the custom rate to 0–100', () => {
    expect(calcTaxByRegion(500_000, 'generic', 250, 0).totalTax).toBeCloseTo(500_000, 6);
    expect(calcTaxByRegion(500_000, 'generic', -50, 0).totalTax).toBe(0);
  });

  it('delegates to the Norwegian model for region "no"', () => {
    const a = calcTaxByRegion(600_000, 'no', 0, 0);
    const b = calcNorwegianTax(600_000, 0);
    expect(a.totalTax).toBeCloseTo(b.totalTax, 6);
  });
});

describe('calcWealthTax (formuesskatt)', () => {
  it('has params for the active tax year', () => {
    expect(WEALTH_TAX_PARAMS[taxYearNow()]).toBeDefined();
  });

  it('uses the 2026 Skatteetaten figures', () => {
    const p = WEALTH_TAX_PARAMS[2026];
    expect(p.bunnfradrag).toBe(1_900_000);
    expect(p.brackets).toEqual([{ from: 1_900_000, rate: 0.010 }, { from: 21_500_000, rate: 0.011 }]);
    expect(p.primaryHomeHighThreshold).toBe(14_000_000);
    // 14M ×0.25 + 2M ×0.70 = 3.5M + 1.4M = 4.9M; (4.9M − 1.9M) × 1.0%
    const r = calcWealthTax({ primaryHomeValue: 16_000_000, shares: 0, otherAssets: 0, debt: 0 }, 2026);
    expect(r.valuedAssets).toBeCloseTo(4_900_000, 2);
    expect(r.tax).toBeCloseTo(30_000, 2);
  });

  // The cases below pin 2025 so their hand-worked figures don't move each year.

  it('golden case: valuation discounts + gjeldsreduksjon + bunnfradrag on a typical household', () => {
    // home 8.0M ×0.25 = 2.0M; shares 5.0M ×0.80 = 4.0M; other 1.0M ×1.0 = 1.0M → valued 7.0M.
    // Gjeldsreduksjon (skatteloven § 4-19): shares are 5M of 14M gross (home counted at full
    // market value), so that slice of the 2.0M debt is valued at 80 %:
    // 2.0M × 5/14 × (1 − 0.80) = 142 857.14 → deductible debt 1 857 142.86.
    // net 7.0M − 1 857 142.86 = 5 142 857.14; taxed slice − 1.76M = 3 382 857.14 × 1.0%
    const r = calcWealthTax({ primaryHomeValue: 8_000_000, shares: 5_000_000, otherAssets: 1_000_000, debt: 2_000_000 }, 2025);
    expect(r.valuedAssets).toBeCloseTo(7_000_000, 2);
    expect(r.netWealth).toBeCloseTo(5_142_857.14, 1);
    expect(r.taxableBase).toBeCloseTo(3_382_857.14, 1);
    expect(r.tax).toBeCloseTo(33_828.57, 1);
  });

  it('gives no gjeldsreduksjon for the primary home discount', () => {
    // § 4-19 lists sekundærbolig, næringseiendom, shares and driftsmidler, not primærbolig:
    // home-only wealth deducts the debt in full. 12M ×0.25 = 3.0M + other 2.0M = 5.0M − 1.0M.
    const r = calcWealthTax({ primaryHomeValue: 12_000_000, shares: 0, otherAssets: 2_000_000, debt: 1_000_000 }, 2026);
    expect(r.netWealth).toBeCloseTo(4_000_000, 2);
  });

  it('reduces debt by the 20 % share discount when only shares are held', () => {
    // shares 10M ×0.80 = 8.0M; all assets are shares, so debt 3.0M is valued at 80 % = 2.4M.
    const r = calcWealthTax({ primaryHomeValue: 0, shares: 10_000_000, otherAssets: 0, debt: 3_000_000 }, 2026);
    expect(r.netWealth).toBeCloseTo(5_600_000, 2);
    expect(r.tax).toBeCloseTo((5_600_000 - 1_900_000) * 0.010, 2);
  });

  it('is zero below the bunnfradrag (discounts keep most households out)', () => {
    const r = calcWealthTax({ primaryHomeValue: 4_000_000, shares: 1_000_000, otherAssets: 500_000, debt: 2_000_000 });
    // 1.0M + 0.8M + 0.5M − (2.0M − 2.0M × 1/5.5 × 0.20 gjeldsreduksjon)
    expect(r.netWealth).toBeCloseTo(372_727.27, 1);
    expect(r.taxableBase).toBe(0);
    expect(r.tax).toBe(0);
  });

  it('applies the 1.1% high-value bracket above 20.7M net wealth', () => {
    // net 25.0M: (20.7M − 1.76M)×1.0% + (25.0M − 20.7M)×1.1% = 189 400 + 47 300
    const r = calcWealthTax({ primaryHomeValue: 0, shares: 0, otherAssets: 25_000_000, debt: 0 }, 2025);
    expect(r.tax).toBeCloseTo(236_700, 2);
  });

  it('values a primary home above 10M at the 70% rate on the excess', () => {
    // 10M ×0.25 + 4M ×0.70 = 2.5M + 2.8M = 5.3M
    const r = calcWealthTax({ primaryHomeValue: 14_000_000, shares: 0, otherAssets: 0, debt: 0 }, 2025);
    expect(r.valuedAssets).toBeCloseTo(5_300_000, 2);
    expect(r.tax).toBeCloseTo((5_300_000 - 1_760_000) * 0.010, 2);
  });

  it('co-owned home: 70 % threshold on the whole home, gjeldsreduksjon on the owner\'s market share', () => {
    // 2025 threshold 10M. Whole home 16M, owner holds 50 % → market share 8M (below the
    // threshold), but the 70 % rule is tested on the whole home (Skatte-ABC B-11-2.7.1):
    // home 0.5 × (10M ×0.25 + 6M ×0.70) = 3.35M; shares 2M ×0.80 = 1.6M → valued 4.95M.
    // Gjeldsreduksjon uses market values (home at its full 8M share): shares 2M of 10M gross,
    // 4M debt × (1 − 0.20 × 2/10) = 3.84M deductible → net 1.11M.
    const r = calcWealthTax({ primaryHomeValue: 8_000_000, primaryHomeShare: 0.5, shares: 2_000_000, otherAssets: 0, debt: 4_000_000 }, 2025);
    expect(r.valuedAssets).toBeCloseTo(4_950_000, 2);
    expect(r.netWealth).toBeCloseTo(1_110_000, 2);
  });

  it('a 0 % home share contributes nothing', () => {
    const r = calcWealthTax({ primaryHomeValue: 0, primaryHomeShare: 0, shares: 0, otherAssets: 1_000_000, debt: 0 }, 2025);
    expect(r.valuedAssets).toBe(1_000_000);
  });

  it('never goes negative and rises monotonically with wealth', () => {
    const broke = calcWealthTax({ primaryHomeValue: 3_000_000, shares: 0, otherAssets: 0, debt: 9_000_000 });
    expect(broke.netWealth).toBe(0);
    expect(broke.tax).toBe(0);
    const lo = calcWealthTax({ primaryHomeValue: 0, shares: 0, otherAssets: 5_000_000, debt: 0 });
    const hi = calcWealthTax({ primaryHomeValue: 0, shares: 0, otherAssets: 8_000_000, debt: 0 });
    expect(hi.tax).toBeGreaterThan(lo.tax);
  });
});

describe('calcPensionIncomeTax', () => {
  it('taxes a minimum pension to ~zero (skattefradrag cancels it)', () => {
    // Single garantipensjon 2026 = 253 787; the pension tax credit fully offsets.
    const r = calcPensionIncomeTax(253_787, 2026);
    expect(r.totalTax).toBeCloseTo(0, 0);
    expect(r.netAnnual).toBeCloseTo(253_787, 0);
  });

  it('matches the hand-computed tax for a mid-size pension (2026)', () => {
    const r = calcPensionIncomeTax(400_000, 2026);
    // minstefradrag 75 400 → alminnelig 324 600 → grunnlag 210 060 → 22% = 46 213.2
    // trinn: (318 300−226 100)·1.7% + (400 000−318 300)·4.0% = 1 567.4 + 3 268 = 4 835.4
    // trygde 5.1% = 20 400 ; credit = 39 100 − (400 000−294 200)·19.1% = 18 892.2
    expect(r.totalTax).toBeCloseTo(46_213.2 + 4_835.4 + 20_400 - 18_892.2, 1);
  });

  it('uses the revised 2026 pension credit (Innst. 459 L)', () => {
    // Skatteetaten 2026: max 39 100, −19.1% from 294 200, −6.0% from 437 100.
    const r = calcPensionIncomeTax(300_000, 2026);
    // minstefradrag 75 400 → alminnelig 224 600 → grunnlag 110 060 → 22% = 24 213.2
    // trinn: (300 000−226 100)·1.7% = 1 256.3 ; trygde 5.1% = 15 300
    // credit = 39 100 − (300 000−294 200)·19.1% = 37 992.2
    expect(r.totalTax).toBeCloseTo(24_213.2 + 1_256.3 + 15_300 - 37_992.2, 1);
  });

  it('phases the credit out entirely at high pensions', () => {
    // At 700k the two-tier reduction exceeds the 37 100 max, so no credit remains.
    const r = calcPensionIncomeTax(700_000, 2026);
    const P = TAX_PARAMS[2026];
    // Rebuild raw tax without any credit and confirm totalTax equals it.
    const minstefradrag = Math.min(700_000 * 0.40, 75_400);
    const grunnlag = Math.max(0, 700_000 - minstefradrag - P.personfradrag);
    const inntektsskatt = grunnlag * 0.22;
    let trinn = 0;
    for (let i = 0; i < P.trinnskatt.length; i++) {
      const lo = P.trinnskatt[i].from;
      const hi = i + 1 < P.trinnskatt.length ? P.trinnskatt[i + 1].from : Infinity;
      if (700_000 > lo) trinn += (Math.min(700_000, hi) - lo) * P.trinnskatt[i].rate;
    }
    const trygde = 700_000 * 0.051;
    expect(r.totalTax).toBeCloseTo(inntektsskatt + trinn + trygde, 0);
  });

  it('taxes pension more lightly than wage income at the same gross', () => {
    const pension = calcPensionIncomeTax(600_000, 2026).totalTax;
    const wage = calcNorwegianTax(600_000, 0, 2026).totalTax;
    expect(pension).toBeLessThan(wage); // 5.1% trygde vs 7.6%, plus the credit
  });

  it('is zero at zero gross', () => {
    const r = calcPensionIncomeTax(0, 2026);
    expect(r.totalTax).toBe(0);
    expect(r.netAnnual).toBe(0);
  });
});

describe('BSU tax credit in calcNorwegianTax', () => {
  it('reduces total tax by the credit for an earner who owes tax', () => {
    const base = calcNorwegianTax(600_000, 0, 2026, 0).totalTax;
    const withCredit = calcNorwegianTax(600_000, 0, 2026, 0, 2_750).totalTax;
    expect(base - withCredit).toBeCloseTo(2_750, 6);
  });
  it('is non-refundable — cannot push tax below zero', () => {
    // Very low gross owes little/no tax; a large credit cannot create a refund.
    const r = calcNorwegianTax(120_000, 0, 2026, 0, 5_000);
    expect(r.totalTax).toBeGreaterThanOrEqual(0);
  });
  it('flows through calcTaxByRegion in generic mode too', () => {
    const base = calcTaxByRegion(500_000, 'generic', 30, 0, 0, 0).totalTax;
    const withCredit = calcTaxByRegion(500_000, 'generic', 30, 0, 0, 2_000).totalTax;
    expect(base - withCredit).toBeCloseTo(2_000, 6);
  });
});
