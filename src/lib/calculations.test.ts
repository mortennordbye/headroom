import { describe, it, expect } from 'vitest';
import {
  calcMonthlyPayment,
  calcAmortizationSchedule,
  calcHouseEquityByYear,
  calcMortgageBalanceByYear,
  calcRecommendations,
  typicalIncome,
  planMonthlySavingFor,
  calcEmergencyFundStatus,
  bufferRecommendation,
  calcDebtToIncome,
  calcBorrowingCapacity,
  calcNetSaleProceeds,
  calcBridgeLoanCost,
  calcTransitionNewLoan,
  calcHomeownerMortgageStatus,
  calcNetWorthProjectionByBucket,
} from './calculations';

describe('calcMonthlyPayment', () => {
  it('returns 0 for a zero or negative term (no schedule)', () => {
    expect(calcMonthlyPayment(1_000_000, 5, 0)).toBe(0);
    expect(calcMonthlyPayment(1_000_000, 5, -3)).toBe(0);
  });

  it('splits principal evenly at a 0% rate', () => {
    expect(calcMonthlyPayment(120_000, 0, 10)).toBeCloseTo(120_000 / 120, 6);
  });

  it('matches the annuity formula for a known case', () => {
    // 1,000,000 @ 5% over 25 years ≈ 5,845.9 kr/mo.
    expect(calcMonthlyPayment(1_000_000, 5, 25)).toBeCloseTo(5845.9, 0);
  });
});

describe('calcAmortizationSchedule', () => {
  it('pays the loan down to (near) zero', () => {
    const s = calcAmortizationSchedule(1_000_000, 5, 25);
    expect(s[s.length - 1].balance).toBeLessThan(1);
  });

  it("payoff-year invariant: annualPayment == principal + interest for every row", () => {
    // AUDIT §3.10 — the final year has fewer than 12 payments, so annualPayment
    // must be the sum of actual payments, not monthlyPayment × 12.
    const s = calcAmortizationSchedule(1_000_000, 5, 25);
    for (const row of s) {
      expect(row.annualPayment).toBeCloseTo(row.principalPaid + row.interestPaid, 4);
    }
  });

  it('handles a 0% rate (interest columns are all zero)', () => {
    const s = calcAmortizationSchedule(120_000, 0, 10);
    expect(s.reduce((sum, r) => sum + r.interestPaid, 0)).toBeCloseTo(0, 6);
  });

  it('runs a years+months term to zero, with a partial last year', () => {
    const s = calcAmortizationSchedule(1_000_000, 5, 12.25);
    expect(s).toHaveLength(13);
    expect(s[12].balance).toBeLessThan(1);
    // 3 payments in the last row, each the 147-month annuity.
    expect(s[12].annualPayment).toBeCloseTo(calcMonthlyPayment(1_000_000, 5, 147 / 12) * 3, 4);
  });
});

describe('calcMonthlyPayment with a fractional term', () => {
  it('prices 12 y 3 m as the 147-month annuity', () => {
    const r = 0.05 / 12;
    const expected = 1_000_000 * r / (1 - Math.pow(1 + r, -147));
    expect(calcMonthlyPayment(1_000_000, 5, 12.25)).toBeCloseTo(expected, 6);
  });
});

describe('calcHouseEquityByYear', () => {
  it('grows equity as the mortgage amortizes', () => {
    const eq = calcHouseEquityByYear(5_000_000, 4_000_000, 3, 5, 25, 5);
    expect(eq[0]).toBeCloseTo(1_000_000, 6); // value - debt today
    expect(eq[5]).toBeGreaterThan(eq[0]);
  });

  it('does NOT vanish the debt when the term is 0 (AUDIT §3.11)', () => {
    // No amortization schedule (term ≤ 0) must carry the debt forward, so equity
    // doesn't jump by the full debt between year 0 and 1.
    const eq = calcHouseEquityByYear(5_000_000, 4_000_000, 0, 5, 0, 3);
    expect(eq[0]).toBeCloseTo(1_000_000, 6);
    expect(eq[1]).toBeCloseTo(1_000_000, 6); // debt still 4M, value flat
  });
});

describe('calcRecommendations — savings is not an expense', () => {
  // The real dataset that exposed the ratchet: 55 667 income, 47 468 of "fixed
  // expenses" of which 15 727 is automated saving (15 227 to funds + 500 to a
  // savings account), 65% target. Consumption is therefore 31 741.
  const INCOME = 55_667;
  const CONSUMPTION = 31_741;
  const AUTOMATED = 15_727;
  const PCT = 65;

  it('bases the target on consumption only, so automating does not shrink it', () => {
    const before = calcRecommendations(INCOME, INCOME, CONSUMPTION + 500, 0, PCT, 500);
    const after = calcRecommendations(INCOME, INCOME, CONSUMPTION + AUTOMATED, 0, PCT, AUTOMATED);
    // Same base (23 926) and therefore the same total target in both states.
    expect(before.recommendedInvestment + 500).toBe(15_552);
    expect(after.recommendedInvestment + AUTOMATED).toBe(AUTOMATED); // already past target
  });

  it('converges to 0 once the target is fully automated, instead of regenerating', () => {
    const r = calcRecommendations(INCOME, INCOME, CONSUMPTION + AUTOMATED, 0, PCT, AUTOMATED);
    expect(r.recommendedInvestment).toBe(0);
  });

  it('does not count automated saving against what is left to spend twice', () => {
    const r = calcRecommendations(INCOME, INCOME, CONSUMPTION + AUTOMATED, 0, PCT, AUTOMATED);
    // base 23 926 − 15 727 actually set aside = 8 199 spendable.
    expect(r.recommendedSpending).toBe(8_199);
  });

  it('reports only the UNALLOCATED remainder of the target', () => {
    // 10 000 of a 15 552 target already automated → 5 552 still to allocate.
    const r = calcRecommendations(INCOME, INCOME, CONSUMPTION + 10_000, 0, PCT, 10_000);
    expect(r.recommendedInvestment).toBe(5_552);
  });

  it('applying the recommendation is a fixed point (no treadmill)', () => {
    let contributions = 0;
    let last = calcRecommendations(INCOME, INCOME, CONSUMPTION, 0, PCT, 0);
    // Act on the advice repeatedly; it must settle rather than keep asking.
    for (let i = 0; i < 5; i++) {
      contributions += last.recommendedInvestment;
      last = calcRecommendations(INCOME, INCOME, CONSUMPTION + contributions, 0, PCT, contributions);
    }
    expect(last.recommendedInvestment).toBe(0);
    expect(contributions).toBe(15_552);
  });

  it('never drives spending negative when saving already exceeds the base', () => {
    const r = calcRecommendations(40_000, 40_000, 30_000 + 25_000, 0, 20, 25_000);
    expect(r.recommendedSpending).toBe(0);
    expect(r.recommendedInvestment).toBe(0);
  });

  it('leaves the conservative advisory unallocated-only too', () => {
    // Volatile income, 20% target → 30% floor of a 20 000 base = 6 000, less the
    // 2 000 already automated.
    const r = calcRecommendations(50_000, 50_000, 30_000 + 2_000, 0.2, 20, 2_000);
    expect(r.conservativeMode).toBe(true);
    expect(r.suggestedInvestment).toBe(4_000);
  });
});

describe('planMonthlySavingFor', () => {
  // Same household as above: 31 741 consumption, 65% target → 15 552 total target.
  it('is the automated transfers plus the unallocated rest of the target', () => {
    expect(planMonthlySavingFor(55_667, 31_741, 500, 65)).toBe(15_552);
  });

  it('is what is already automated once that exceeds the target', () => {
    expect(planMonthlySavingFor(55_667, 31_741, 15_727, 65)).toBe(15_727);
  });

  it('is only the automated transfers when income does not cover consumption', () => {
    expect(planMonthlySavingFor(20_000, 25_000, 1_000, 20)).toBe(1_000);
  });

  it("counts the plan's loan paydown toward the target but leaves it out of the cash", () => {
    // income 50 000, consumption 12 000 of which 2 000 is the plan's paydown:
    // target 20 % of 40 000 = 8 000. 1 000 automated, 2 000 paid down, 5 000 left.
    expect(planMonthlySavingFor(50_000, 12_000, 1_000, 20, 2_000)).toBe(6_000);
    // Without the paydown as saving, the target would be a share of 38 000.
    expect(planMonthlySavingFor(50_000, 12_000, 1_000, 20)).toBe(7_600);
  });
});

describe('calcRecommendations: the plan\'s loan paydown is saving', () => {
  it('fills part of the target instead of shrinking the base it is a share of', () => {
    // fixed 10 000 + paydown 2 000 + transfers 3 000; target 20 % of 40 000.
    const r = calcRecommendations(50_000, 50_000, 15_000, 0, 20, 3_000 + 2_000);
    expect(r.recommendedInvestment).toBe(3_000);
    expect(r.recommendedSpending).toBe(32_000);
  });
});

describe('calcRecommendations', () => {
  it('returns zeros when fixed expenses exceed income', () => {
    const r = calcRecommendations(30_000, 30_000, 40_000, 0, 20);
    expect(r.recommendedSpending).toBe(0);
    expect(r.recommendedInvestment).toBe(0);
    expect(r.conservativeMode).toBe(true);
  });

  it('splits the residual by the savings target', () => {
    const r = calcRecommendations(50_000, 50_000, 30_000, 0, 20);
    expect(r.recommendedInvestment).toBe(Math.round(20_000 * 0.2));
    expect(r.recommendedSpending).toBe(Math.round(20_000 * 0.8));
  });

  it('flags conservative mode on a large income shortfall', () => {
    const r = calcRecommendations(40_000, 50_000, 20_000, 0, 20);
    expect(r.conservativeReason).toBe('shortfall');
  });

  it('flags conservative mode on high volatility', () => {
    const r = calcRecommendations(50_000, 50_000, 20_000, 0.5, 20);
    expect(r.conservativeReason).toBe('volatility');
  });

  it('suggests the conservative floor when the target is under it', () => {
    // Volatile income, target 20% of a 30k residual → advisory asks for 30%.
    const r = calcRecommendations(50_000, 50_000, 20_000, 0.5, 20);
    expect(r.recommendedInvestment).toBe(6_000);
    expect(r.suggestedInvestment).toBe(9_000);
  });

  it('stops suggesting once the plan already clears the floor', () => {
    const r = calcRecommendations(50_000, 50_000, 20_000, 0.5, 45);
    // suggested === recommended is what hides the advisory in the UI.
    expect(r.suggestedInvestment).toBe(r.recommendedInvestment);
  });

  it('resolves instead of ratcheting when the suggestion is accepted', () => {
    // The old formula was target + 10pp, so accepting the advisory raised the
    // target and re-suggested another 10pp above it, forever. Accepting must
    // now settle: one round trip, then no further ask.
    const residual = 30_000;
    const first = calcRecommendations(50_000, 50_000, 20_000, 0.5, 20);
    const acceptedPct = (first.suggestedInvestment / residual) * 100;
    const second = calcRecommendations(50_000, 50_000, 20_000, 0.5, acceptedPct);
    expect(second.suggestedInvestment).toBe(second.recommendedInvestment);
    expect(second.suggestedInvestment).toBe(first.suggestedInvestment);
  });

  it('never suggests above the 95% cap', () => {
    const r = calcRecommendations(50_000, 50_000, 20_000, 0.5, 99);
    expect(r.suggestedInvestment).toBeLessThanOrEqual(Math.round(30_000 * 0.95));
  });

  it('leaves the suggestion equal to the plan outside conservative mode', () => {
    const r = calcRecommendations(50_000, 50_000, 20_000, 0, 10);
    expect(r.conservativeMode).toBe(false);
    expect(r.suggestedInvestment).toBe(r.recommendedInvestment);
  });
});

describe('calcEmergencyFundStatus', () => {
  it('treats zero essential expenses as strong / infinite coverage', () => {
    const r = calcEmergencyFundStatus(100_000, 0);
    expect(r.monthsCovered).toBe(Infinity);
    expect(r.status).toBe('strong');
  });

  it('classifies below/within/above the band', () => {
    expect(calcEmergencyFundStatus(20_000, 10_000).status).toBe('low');
    expect(calcEmergencyFundStatus(40_000, 10_000).status).toBe('adequate');
    expect(calcEmergencyFundStatus(70_000, 10_000).status).toBe('strong');
  });

  it('reports the shortfall to the minimum band', () => {
    expect(calcEmergencyFundStatus(20_000, 10_000).shortfallToMin).toBe(10_000);
  });
});

describe('bufferRecommendation', () => {
  it('suggests a monthly set-aside that closes the shortfall over the horizon, rounded up to 100', () => {
    const ef = calcEmergencyFundStatus(20_000, 10_000); // shortfall 10 000 to reach 3 mo
    const r = bufferRecommendation(ef, 12);
    expect(r.action).toBe('build');
    expect(r.suggestedMonthly).toBe(900);               // ceil(10000/12/100)*100 = 900
    expect(r.horizonMonths).toBe(12);
  });

  it('maintains (0) once the buffer is at or above the minimum', () => {
    const r = bufferRecommendation(calcEmergencyFundStatus(40_000, 10_000));
    expect(r.action).toBe('maintain');
    expect(r.suggestedMonthly).toBe(0);
  });

  it('floors the horizon at 1 month so it never divides by zero', () => {
    const r = bufferRecommendation(calcEmergencyFundStatus(0, 10_000), 0);
    expect(r.horizonMonths).toBe(1);
    expect(r.suggestedMonthly).toBe(30_000);            // full 3-mo shortfall in one month
  });
});

describe('calcDebtToIncome', () => {
  it('reports no headroom and healthy status for zero income', () => {
    const r = calcDebtToIncome(500_000, 0);
    expect(r.ratio).toBe(0);
    expect(r.borrowingHeadroom).toBe(0);
  });

  it('classifies against the 5× cap', () => {
    expect(calcDebtToIncome(2 * 600_000, 600_000).status).toBe('healthy');
    expect(calcDebtToIncome(4 * 600_000, 600_000).status).toBe('moderate');
    expect(calcDebtToIncome(6 * 600_000, 600_000).status).toBe('high');
  });

  it('computes remaining borrowing headroom', () => {
    expect(calcDebtToIncome(2_000_000, 600_000).borrowingHeadroom).toBe(5 * 600_000 - 2_000_000);
  });
});

describe('calcMortgageBalanceByYear', () => {
  it('starts at the current debt and amortizes to 0 by the end of the term', () => {
    const b = calcMortgageBalanceByYear(1_000_000, 5, 10, 15);
    expect(b).toHaveLength(16); // years 0..15 inclusive
    expect(b[0]).toBe(1_000_000);
    expect(b[10]).toBe(0);
    expect(b[15]).toBe(0);
  });

  it('is monotonically non-increasing', () => {
    const b = calcMortgageBalanceByYear(2_500_000, 4.5, 25, 15);
    for (let i = 1; i < b.length; i++) {
      expect(b[i]).toBeLessThanOrEqual(b[i - 1]);
    }
  });

  it('carries the debt flat when there is no amortizing term', () => {
    const b = calcMortgageBalanceByYear(500_000, 5, 0, 5);
    expect(b).toEqual([500_000, 500_000, 500_000, 500_000, 500_000, 500_000]);
  });

  it('is all zeros when there is no debt', () => {
    expect(calcMortgageBalanceByYear(0, 5, 20, 4)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('mortgage projection with a plan paydown (extra principal)', () => {
  it('gives exactly the plain annuity with no paydown', () => {
    for (const [debt, rate, term] of [[2_500_000, 4.5, 25], [1_000_000, 0, 10], [500_000, 5, 0], [0, 5, 20], [3_000_000, 6, 24.25]]) {
      expect(calcMortgageBalanceByYear(debt, rate, term, 30, 0)).toEqual(calcMortgageBalanceByYear(debt, rate, term, 30));
      expect(calcHouseEquityByYear(4_000_000, debt, 3, rate, term, 30, 0)).toEqual(calcHouseEquityByYear(4_000_000, debt, 3, rate, term, 30));
      expect(calcAmortizationSchedule(debt, rate, term, 0)).toEqual(calcAmortizationSchedule(debt, rate, term));
    }
  });

  it('shortens the payoff and lowers the interest', () => {
    const plain = calcAmortizationSchedule(2_000_000, 5, 25);
    const extra = calcAmortizationSchedule(2_000_000, 5, 25, 3000);
    expect(extra.length).toBeLessThan(plain.length);
    const interest = (s: typeof plain) => s.reduce((sum, y) => sum + y.interestPaid, 0);
    expect(interest(extra)).toBeLessThan(interest(plain));
    // The first year already pays less interest, and every later balance is lower.
    expect(extra[0].interestPaid).toBeLessThan(plain[0].interestPaid);
    const b0 = calcMortgageBalanceByYear(2_000_000, 5, 25, 25);
    const b1 = calcMortgageBalanceByYear(2_000_000, 5, 25, 25, 3000);
    for (let y = 1; y <= 25; y++) expect(b1[y]).toBeLessThanOrEqual(b0[y]);
    expect(b1[1]).toBeLessThan(b0[1]);
    const payoff = b1.findIndex(b => b === 0);
    expect(payoff).toBeGreaterThan(0);
    expect(payoff).toBeLessThan(b0.findIndex(b => b === 0));
    // The same principal moves equity: the house side follows the balance.
    const eq0 = calcHouseEquityByYear(3_000_000, 2_000_000, 0, 5, 25, 5);
    const eq1 = calcHouseEquityByYear(3_000_000, 2_000_000, 0, 5, 25, 5, 3000);
    expect(eq1[0]).toBe(eq0[0]);
    expect(eq1[5]).toBeGreaterThan(eq0[5]);
  });

  it('never takes the balance below 0, even with a paydown larger than the loan', () => {
    const b = calcMortgageBalanceByYear(100_000, 5, 25, 5, 1_000_000);
    expect(b).toEqual([100_000, 0, 0, 0, 0, 0]);
    const s = calcAmortizationSchedule(100_000, 5, 25, 1_000_000);
    expect(s).toHaveLength(1);
    expect(s[0].balance).toBe(0);
    expect(s[0].principalPaid).toBeCloseTo(100_000, 6);
    expect(calcHouseEquityByYear(200_000, 100_000, 0, 5, 25, 3, 1_000_000)).toEqual([100_000, 200_000, 200_000, 200_000]);
  });

  it('is finite with a 0 rate, a 0 balance or no term', () => {
    const zeroRate = calcMortgageBalanceByYear(1_200_000, 0, 10, 12, 5000);
    expect(zeroRate.every(Number.isFinite)).toBe(true);
    // 10 000/month annuity + 5 000 extra: 180 000 a year.
    expect(zeroRate[1]).toBe(1_020_000);
    expect(calcAmortizationSchedule(1_200_000, 0, 10, 5000).every(y => y.interestPaid === 0)).toBe(true);
    expect(calcMortgageBalanceByYear(0, 5, 20, 3, 5000)).toEqual([0, 0, 0, 0]);
    expect(calcHouseEquityByYear(1_000_000, 0, 2, 0, 0, 2, 5000).every(Number.isFinite)).toBe(true);
    // No term: the instalment is unknown, so only the paydown moves the debt.
    expect(calcMortgageBalanceByYear(200_000, 5, 0, 3, 5000)).toEqual([200_000, 140_000, 80_000, 20_000]);
    expect(calcMortgageBalanceByYear(200_000, 5, 0, 5, 5000)[4]).toBe(0);
    // A broken paydown adds nothing.
    expect(calcMortgageBalanceByYear(1_000_000, 5, 10, 3, NaN)).toEqual(calcMortgageBalanceByYear(1_000_000, 5, 10, 3));
  });
});

describe('calcBorrowingCapacity', () => {
  it('is income-bound when equity is ample', () => {
    // income 600k → maxDebt 3.0M; equity 2M → LTV cap = 2M/0.10 = 20M.
    // Income cap (3M+2M=5M) is lower, so it binds.
    const c = calcBorrowingCapacity(600_000, 2_000_000, 0, 5, 25);
    expect(c.maxDebt).toBe(3_000_000);
    expect(c.maxPrice).toBe(5_000_000);
    expect(c.ltvBound).toBe(false);
    expect(c.debtAtMaxPrice).toBe(3_000_000);
  });

  it('is LTV-bound when equity is thin relative to income', () => {
    // income 1.2M → maxDebt 6M; equity 400k → LTV cap = 400k/0.10 = 4.0M,
    // below the income cap (6.4M), so the 10%-equity rule binds.
    const c = calcBorrowingCapacity(1_200_000, 400_000, 0, 5, 25);
    expect(c.ltvBound).toBe(true);
    expect(c.maxPrice).toBeCloseTo(400_000 / 0.10, 4);
    // debt at the LTV cap is price − equity, i.e. 90% of price
    expect(c.debtAtMaxPrice).toBeCloseTo(c.maxPrice - 400_000, 4);
  });

  it('subtracts existing debt from the 5× income headroom', () => {
    const c = calcBorrowingCapacity(600_000, 2_000_000, 500_000, 5, 25);
    expect(c.maxDebt).toBe(2_500_000); // 3.0M − 0.5M
  });

  it('stress-tests the payment at +3pp', () => {
    const c = calcBorrowingCapacity(600_000, 2_000_000, 0, 5, 25);
    expect(c.stressRatePct).toBe(8);
    expect(c.stressedMonthlyPayment).toBeCloseTo(calcMonthlyPayment(c.debtAtMaxPrice, 8, 25), 6);
  });

  it('never returns negative capacity when debt swamps income', () => {
    const c = calcBorrowingCapacity(300_000, 0, 5_000_000, 5, 25);
    expect(c.maxDebt).toBe(0);
    expect(c.maxPrice).toBe(0);
    expect(c.stressedMonthlyPayment).toBe(0);
  });
});

describe('calcNetSaleProceeds', () => {
  it('nets out mortgage, agent fee and fixed costs', () => {
    const r = calcNetSaleProceeds(4_200_000, 2_950_000, 3, 7_500, 10_000);
    expect(r.agentCost).toBe(126_000);
    expect(r.netProceeds).toBe(4_200_000 - 2_950_000 - 126_000 - 7_500 - 10_000);
  });

  it('goes negative when the mortgage exceeds the sale price (no silent clamp)', () => {
    const r = calcNetSaleProceeds(2_000_000, 2_500_000, 0, 0, 0);
    expect(r.netProceeds).toBe(-500_000);
  });
});

describe('calcBridgeLoanCost', () => {
  it('charges simple monthly interest on the bridged amount', () => {
    // 1 000 000 at 6%/yr for 2 months = 1 000 000 × 0.005 × 2.
    expect(calcBridgeLoanCost(1_000_000, 6, 2)).toBeCloseTo(10_000, 6);
  });

  it('is zero with no months or no amount', () => {
    expect(calcBridgeLoanCost(1_000_000, 6, 0)).toBe(0);
    expect(calcBridgeLoanCost(0, 6, 2)).toBe(0);
  });
});

describe('calcTransitionNewLoan', () => {
  // The demo seed's transition and loan.
  const transition = {
    currentHouseValue: 4_800_000, agentFeePercent: 1.8,
    documentFee: 25_000, otherSaleCosts: 15_000, bridgeLoanRate: 7.0, bridgeMonths: 3,
  };
  const loan = { kjoepesum: 4_000_000, egenkapital: 500_000, rente: 5.65, nedbetalingstid: 25, termingebyr: 50 };

  it('is the purchase price less the sale equity and the equity set aside', () => {
    const r = calcTransitionNewLoan(transition, 3_200_000, loan, { own: 1, debt: 1 });
    expect(r.saleProceeds.netProceeds).toBeCloseTo(1_473_600, 6);
    expect(r.equityFromSale).toBeCloseTo(1_473_600, 6);
    expect(r.newLoanNeeded).toBeCloseTo(2_026_400, 6);
    expect(Math.round(r.newMonthlyPayment)).toBe(12_676);
    expect(r.totalTransactionCosts).toBeCloseTo(86_400 + 25_000 + 15_000 + calcBridgeLoanCost(3_200_000, 7, 3), 6);
  });

  it('uses only the user\'s share of the sale and never goes below 0', () => {
    const half = calcTransitionNewLoan(transition, 3_200_000, loan, { own: 0.5, debt: 0.5 });
    expect(half.newLoanNeeded).toBeCloseTo(4_000_000 - 1_473_600 / 2 - 500_000, 6);
    expect(calcTransitionNewLoan(transition, 3_200_000, { ...loan, kjoepesum: 1_000_000 }, { own: 1, debt: 1 }).newLoanNeeded).toBe(0);
  });

  it('finances only the user\'s share of the next home', () => {
    const r = calcTransitionNewLoan({ ...transition, nextHomeOwnershipPct: 50 }, 3_200_000, loan, { own: 1, debt: 1 });
    expect(r.myPurchasePrice).toBe(2_000_000);
    expect(r.totalEquityNew).toBeCloseTo(1_473_600 + 500_000, 6);
    expect(r.newLoanNeeded).toBeCloseTo(2_000_000 - 1_473_600 - 500_000, 6);
    expect(r.newMonthlyPayment).toBeCloseTo(calcMonthlyPayment(r.newLoanNeeded, 5.65, 25) + 50, 6);
  });

  it('treats an absent or broken next-home share as 100 %', () => {
    const whole = calcTransitionNewLoan(transition, 3_200_000, loan, { own: 1, debt: 1 });
    expect(whole.myPurchasePrice).toBe(4_000_000);
    for (const bad of [NaN, Infinity, -10, 150]) {
      const r = calcTransitionNewLoan({ ...transition, nextHomeOwnershipPct: bad }, 3_200_000, loan, { own: 1, debt: 1 });
      expect(Number.isFinite(r.newLoanNeeded)).toBe(true);
      expect(r.newLoanNeeded).toBe(bad === -10 ? 0 : whole.newLoanNeeded);
    }
  });
});

describe('calcHomeownerMortgageStatus', () => {
  it('splits the payment into interest and principal that sum back exactly', () => {
    const s = calcHomeownerMortgageStatus(2_000_000, 2_500_000, 5, 20, 22);
    expect(s.monthlyInterest).toBeCloseTo(2_000_000 * 0.05 / 12, 6);
    expect(s.monthlyInterest + s.monthlyPrincipal).toBeCloseTo(s.monthlyPaymentCalc, 6);
    // % of the original loan repaid (20% of 2.5M paid down to 2.0M).
    expect(s.originalLoanRepaidPercent).toBeCloseTo(20, 6);
  });

  it('bases the tax deduction on year-one amortized interest, below the flat ×12 figure', () => {
    const s = calcHomeownerMortgageStatus(2_000_000, 2_500_000, 5, 20, 22);
    const flatTwelve = s.monthlyInterest * 12 * 0.22;
    expect(s.annualTaxDeduction).toBeGreaterThan(0);
    expect(s.annualTaxDeduction).toBeLessThan(flatTwelve);
  });

  it('falls back to flat ×12 interest when there is no amortization schedule', () => {
    // yearsRemaining 0 → no schedule → monthlyInterest × 12 × sats.
    const s = calcHomeownerMortgageStatus(2_000_000, 2_500_000, 5, 0, 22);
    expect(s.annualTaxDeduction).toBeCloseTo(2_000_000 * 0.05 * 0.22, 6);
  });

  it('clamps repaid share to 0 and handles a zero original loan', () => {
    expect(calcHomeownerMortgageStatus(2_600_000, 2_500_000, 5, 20, 22).originalLoanRepaidPercent).toBe(0);
    expect(calcHomeownerMortgageStatus(2_000_000, 0, 5, 20, 22).originalLoanRepaidPercent).toBe(0);
  });
});

describe('calcNetWorthProjectionByBucket', () => {
  const start = { stocks: 100_000, crypto: 50_000, cash: 20_000, house: 1_000_000 };
  const rates = { stocks: 10, crypto: 0, cash: 0, house: 2 };

  it('starts at the given amounts and returns years+1 points', () => {
    const p = calcNetWorthProjectionByBucket(start, 0, rates, 5);
    expect(p).toHaveLength(6);
    expect(p[0]).toMatchObject({ stocks: 100_000, crypto: 50_000, cash: 20_000, house: 1_000_000 });
    expect(p[0].total).toBe(1_170_000);
  });

  it('accrues annual savings into the stocks bucket only', () => {
    const flat = { stocks: 0, crypto: 0, cash: 0, house: 0 };
    const zero = { stocks: 0, crypto: 0, cash: 0, house: 0 };
    const p = calcNetWorthProjectionByBucket(flat, 12_000, zero, 3);
    expect(p.map(pt => pt.stocks)).toEqual([0, 12_000, 24_000, 36_000]);
    expect(p.every(pt => pt.crypto === 0 && pt.cash === 0 && pt.house === 0)).toBe(true);
  });

  it('holds the companies flat in the total and counts their formuesverdi in the wealth tax', () => {
    const zero = { stocks: 0, crypto: 0, cash: 0, house: 0 };
    const wt = { mortgageByYear: [0, 0, 0], region: 'no' as const };
    // 3M of listed shares alone: 2.4M valued, 0.5M above the 1.9M bunnfradrag.
    const listed = calcNetWorthProjectionByBucket({ ...zero, stocks: 3_000_000 }, 0, zero, 2, undefined, undefined, wt);
    // The same 3M split into listed and unlisted shares, plus a company value.
    const p = calcNetWorthProjectionByBucket(
      { ...zero, stocks: 2_375_000, companies: { value: 700_000, wealthShares: 625_000, wealthOther: 0 } },
      0, zero, 2, undefined, undefined, wt,
    );
    expect(p.map(pt => pt.companies)).toEqual([700_000, 700_000, 700_000]);
    expect(p[0].total).toBe(3_075_000);
    expect(p[0].wealthTax).toBe(listed[0].wealthTax);
    expect(p[0].wealthTax).toBeGreaterThan(0);
  });

  it('compounds each bucket at its own rate', () => {
    const p = calcNetWorthProjectionByBucket(start, 0, rates, 2);
    expect(p[1].stocks).toBe(110_000);
    expect(p[2].stocks).toBe(121_000);
    expect(p[1].crypto).toBe(50_000); // 0% rate
    expect(p[1].house).toBe(1_020_000);
  });

  it('uses houseByYear verbatim when provided (appreciation + paydown model)', () => {
    const houseByYear = [1_000_000, 1_100_000, 1_210_000];
    const p = calcNetWorthProjectionByBucket(start, 0, rates, 2, houseByYear);
    expect(p.map(pt => pt.house)).toEqual(houseByYear);
  });

  it('nets debtByYear out of total so the projection starts at net worth', () => {
    const debtByYear = [100_000, 60_000, 0];
    const p = calcNetWorthProjectionByBucket(start, 0, rates, 2, undefined, debtByYear);
    expect(p.map(pt => pt.debt)).toEqual(debtByYear);
    expect(p[0].total).toBe(1_170_000 - 100_000);
    expect(p[1].total).toBe(p[1].stocks + p[1].crypto + p[1].cash + p[1].house - 60_000);
  });

  it('defaults debt to 0 when debtByYear is not provided', () => {
    const p = calcNetWorthProjectionByBucket(start, 0, rates, 1);
    expect(p.every(pt => pt.debt === 0)).toBe(true);
    expect(p[0].total).toBe(1_170_000);
  });

  it('leaves wealthTax at 0 and total unchanged when no config is passed', () => {
    const p = calcNetWorthProjectionByBucket(start, 0, rates, 2);
    expect(p.every(pt => pt.wealthTax === 0)).toBe(true);
  });

  describe('wealth-tax drag', () => {
    const zero = { stocks: 0, crypto: 0, cash: 0, house: 0 };
    // 3M in listed shares → valued at 80% = 2.4M, 0.64M above the 2025 1.76M bunnfradrag
    // → 6 400/yr at the first bracket (1.0%).
    const rich = { stocks: 3_000_000, crypto: 0, cash: 0, house: 0 };

    it('assesses tax on the valued wealth above the bunnfradrag and pays it from the pot', () => {
      const p = calcNetWorthProjectionByBucket(rich, 0, zero, 2, undefined, undefined, {
        mortgageByYear: [0, 0, 0], region: 'no', year: 2025,
      });
      expect(p[0].wealthTax).toBe(6_400);          // 0.64M × 1.0%
      expect(p[0].total).toBe(3_000_000);          // year 0 = today, pre-deduction
      expect(p[1].total).toBe(2_993_600);          // last year's 6 400 left the pot
      expect(p[1].wealthTax).toBe(6_349);          // reassessed on the smaller base
    });

    it('is a no-op below the bunnfradrag', () => {
      const modest = { stocks: 1_000_000, crypto: 0, cash: 0, house: 0 }; // valued 0.8M < 1.76M
      const p = calcNetWorthProjectionByBucket(modest, 0, zero, 2, undefined, undefined, {
        mortgageByYear: [0, 0, 0], region: 'no',
      });
      expect(p.every(pt => pt.wealthTax === 0)).toBe(true);
      expect(p[2].total).toBe(1_000_000);
    });

    it('values a co-owned home on the whole home, not on the share alone', () => {
      // Half of a 16 MNOK home, no debt: the house bucket holds the 8 M share.
      const half = { stocks: 0, crypto: 0, cash: 0, house: 8_000_000 };
      const tax = (own?: number) => calcNetWorthProjectionByBucket(half, 0, zero, 0, undefined, undefined, {
        mortgageByYear: [0], region: 'no', year: 2025, ownShare: own,
      })[0].wealthTax;
      // own 0.5: valued (10M × 0.25 + 6M × 0.7) / 2 = 3.35M → (3.35M − 1.76M) × 1 %
      expect(tax(0.5)).toBe(15_900);
      // Default (own 1) values the 8 M as a whole home: 2.0M → 2 400.
      expect(tax()).toBe(2_400);
    });

    it('is a no-op outside the Norwegian region', () => {
      const p = calcNetWorthProjectionByBucket(rich, 0, zero, 2, undefined, undefined, {
        mortgageByYear: [0, 0, 0], region: 'generic',
      });
      expect(p.every(pt => pt.wealthTax === 0)).toBe(true);
      expect(p.every(pt => pt.total === 3_000_000)).toBe(true);
    });

    it('recovers the home market value from equity + mortgage', () => {
      // 17M equity + 3M mortgage = 20M market value → valued 10M×25% + 10M×70% = 9.5M,
      // less 3M debt = 6.5M net wealth; 4.74M above the 2025 bunnfradrag × 1.0% = 47 400.
      const p = calcNetWorthProjectionByBucket(zero, 0, zero, 0, [17_000_000], [0], {
        mortgageByYear: [3_000_000], region: 'no', year: 2025,
      });
      expect(p[0].wealthTax).toBe(47_400);
    });
  });
});

describe('typicalIncome', () => {
  const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
  // A steady high salary on a 10.5-month table: June and December pay much more.
  const card = months.map((month) => ({ month, value: month.endsWith('-06') ? 150000 : month.endsWith('-12') ? 95000 : 70000 }));

  it('leaves June and December out in Norway, so a steady card year is neither irregular nor short', () => {
    const t = typicalIncome(card, 'no');
    expect(t).toEqual({ mean: 70000, volatility: 0 });
    // With the plain 12-month mean, a normal month would read as a >10 % shortfall.
    const all = card.reduce((s, p) => s + p.value, 0) / 12;
    expect(calcRecommendations(70000, all, 20000, 0, 20).conservativeReason).toBe('shortfall');
    expect(calcRecommendations(70000, t.mean, 20000, t.volatility, 20).conservativeReason).toBeNull();
  });

  it('keeps every month elsewhere', () => {
    expect(typicalIncome(card, 'generic').volatility).toBeGreaterThan(0.15);
  });

  it('still sees irregular income in the other months', () => {
    const uneven = months.map((month, i) => ({ month, value: i % 2 === 0 ? 20000 : 60000 }));
    expect(typicalIncome(uneven, 'no').volatility).toBeGreaterThan(0.15);
  });

  it('is 0 for an empty series, a non-positive mean, or only non-finite values', () => {
    expect(typicalIncome([], 'no')).toEqual({ mean: 0, volatility: 0 });
    expect(typicalIncome([{ month: '2026-01', value: -5 }], 'no').volatility).toBe(0);
    expect(typicalIncome([{ month: '2026-01', value: NaN }], 'no')).toEqual({ mean: 0, volatility: 0 });
  });
});
