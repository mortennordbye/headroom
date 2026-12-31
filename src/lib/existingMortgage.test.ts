import { describe, it, expect } from 'vitest';
import { currentMortgage, annualMortgageInterest, paydownMonthsSaved } from './existingMortgage';
import { calcAmortizationSchedule } from './calculations';

const NOW = '2026-10';
// The old homeowner/transition default, read only in legacy data.
const PLACEHOLDER_MORTGAGE_BALANCE = 3_000_000;
const ASSETS = { houseDebt: 2_000_000 };
const HOMEOWNER = {
  currentMortgageBalance: 2_000_000, rente: 5, nedbetalingstid: 25,
  nedbetalingstidAsOf: '2026-01', currentMortgageBalanceAsOf: '2026-01',
};
const TRANSITION = { currentMortgageBalance: 2_000_000 };
const yearOne = (balance: number, rate: number, years: number) =>
  calcAmortizationSchedule(balance, rate, years)[0].interestPaid;
// January to December 2026: the January payment came before the balance, so its
// interest is worked out backwards, and the next 11 months follow.
const r = 0.05 / 12;
const payment = 2_000_000 * r / (1 - (1 + r) ** -300);
const yearOf2026 = yearOne(2_000_000, 5, 25) + (2_000_000 + payment) / (1 + r) * r
  - (2_000_000 * (1 + r) ** 11 - payment * ((1 + r) ** 11 - 1) / r) * r;

describe('currentMortgage', () => {
  it('homeowner: the current loan, priced over the term as of the balance date', () => {
    expect(currentMortgage('homeowner', ASSETS, HOMEOWNER, TRANSITION, NOW)).toEqual({
      fullBalance: 2_000_000, balance: 2_000_000, debtShare: 1, ratePct: 5,
      paymentTermMonths: 300, remainingMonths: 291, balanceAsOf: '2026-01', amortises: true, yearInterest: expect.closeTo(yearOf2026, 6),
    });
  });

  it('a notified rate is the rate from its month on, so a stored slice reads the rate of its month', () => {
    // A snapshot (or a month backfilled from it) keeps the slice as entered.
    const h = { ...HOMEOWNER, rente: 4.11, notifiedRate: 6.37, notifiedRateFrom: '2026-10' };
    expect(currentMortgage('homeowner', ASSETS, h, TRANSITION, '2026-09').ratePct).toBe(4.11);
    expect(currentMortgage('homeowner', ASSETS, h, TRANSITION, '2026-10').ratePct).toBe(6.37);
    expect(currentMortgage('transitioning', ASSETS, h, TRANSITION, '2026-11').ratePct).toBe(6.37);
  });

  it('transitioning: the same current loan, rate and term from the homeowner slice', () => {
    expect(currentMortgage('transitioning', ASSETS, HOMEOWNER, TRANSITION, NOW)).toEqual(
      currentMortgage('homeowner', ASSETS, HOMEOWNER, TRANSITION, NOW),
    );
  });

  it('first_buyer: the Assets debt, held flat, with no rate or term', () => {
    expect(currentMortgage('first_buyer', { houseDebt: 1_500_000 }, HOMEOWNER, TRANSITION, NOW)).toEqual({
      fullBalance: 1_500_000, balance: 1_500_000, debtShare: 1, ratePct: 0,
      paymentTermMonths: 0, remainingMonths: 0, balanceAsOf: null, amortises: false,
    });
    expect(currentMortgage(undefined, { houseDebt: 1_500_000 }, HOMEOWNER, TRANSITION, NOW).amortises).toBe(false);
  });

  it('an unknown mode reads as first_buyer', () => {
    const unknown = 'renter' as unknown as Parameters<typeof currentMortgage>[0];
    expect(currentMortgage(unknown, { houseDebt: 1_500_000 }, HOMEOWNER, TRANSITION, NOW)).toEqual(
      currentMortgage('first_buyer', { houseDebt: 1_500_000 }, HOMEOWNER, TRANSITION, NOW),
    );
  });

  it('the stored balance is assets.houseDebt, a loan of exactly 3 000 000 included', () => {
    const h = { rente: 5, nedbetalingstid: 25, nedbetalingstidAsOf: '2026-01', currentMortgageBalanceAsOf: '2026-01' };
    for (const mode of ['homeowner', 'transitioning'] as const) {
      expect(currentMortgage(mode, { houseDebt: 3_000_000 }, h, { currentHouseValue: 4_000_000 }, NOW).fullBalance).toBe(3_000_000);
    }
  });

  it('legacy data: a stamped placeholder never hides the real Assets debt', () => {
    const h = { ...HOMEOWNER, currentMortgageBalance: PLACEHOLDER_MORTGAGE_BALANCE };
    const t = { currentMortgageBalance: PLACEHOLDER_MORTGAGE_BALANCE };
    expect(currentMortgage('transitioning', { houseDebt: 2_500_000 }, h, t, NOW).fullBalance).toBe(2_500_000);
    expect(currentMortgage('homeowner', { houseDebt: 2_500_000 }, h, t, NOW).fullBalance).toBe(2_500_000);
  });

  it('legacy data: drifted slices, the active mode wins, as on load', () => {
    const assets = { houseDebt: 3_400_000 };
    const h = { ...HOMEOWNER, currentMortgageBalance: 3_200_000 };
    const tr = { currentMortgageBalance: 3_100_000 };
    expect(currentMortgage('homeowner', assets, h, tr, NOW).fullBalance).toBe(3_200_000);
    expect(currentMortgage('transitioning', assets, h, tr, NOW).fullBalance).toBe(3_100_000);
    expect(currentMortgage('first_buyer', assets, h, tr, NOW).fullBalance).toBe(3_400_000);
  });

  it('legacy data: placeholder defaults never win over the Assets debt', () => {
    const h = { currentMortgageBalance: PLACEHOLDER_MORTGAGE_BALANCE, rente: 5.5, nedbetalingstid: 25 };
    const tr = { currentMortgageBalance: PLACEHOLDER_MORTGAGE_BALANCE };
    expect(currentMortgage('homeowner', { houseDebt: 0 }, h, tr, NOW).fullBalance).toBe(0);
    expect(currentMortgage('transitioning', { houseDebt: 1_000_000 }, h, tr, NOW).fullBalance).toBe(1_000_000);
  });

  it('an old blob without stamps: the balance counts as of the month asked about', () => {
    const h = { currentMortgageBalance: 2_000_000, rente: 5, nedbetalingstid: 20 };
    const m = currentMortgage('homeowner', { houseDebt: 2_000_000 }, h, undefined, NOW);
    expect(m).toMatchObject({ fullBalance: 2_000_000, paymentTermMonths: 240, remainingMonths: 240, balanceAsOf: NOW });
  });

  it('a balance entered 12 months ago is priced over the term it had then, not rolled forward', () => {
    const h = { ...HOMEOWNER, nedbetalingstidAsOf: '2025-10', currentMortgageBalanceAsOf: '2025-10' };
    const m = currentMortgage('homeowner', ASSETS, h, TRANSITION, NOW);
    expect(m.fullBalance).toBe(2_000_000);
    expect(m.paymentTermMonths).toBe(300);
    expect(m.remainingMonths).toBe(288);
  });

  it('the share is read at the month asked about', () => {
    const assets = { houseDebt: 2_000_000, coOwners: [{ id: 'c', name: 'S', ownershipPct: 50, since: '2026-06' }] };
    expect(currentMortgage('homeowner', assets, HOMEOWNER, TRANSITION, NOW).balance).toBe(1_000_000);
    expect(currentMortgage('homeowner', assets, HOMEOWNER, TRANSITION, '2026-05').balance).toBe(2_000_000);
    expect(currentMortgage('homeowner', assets, HOMEOWNER, TRANSITION, NOW).fullBalance).toBe(2_000_000);
  });

  it('missing or broken fields give finite numbers, never NaN', () => {
    for (const m of [
      currentMortgage('homeowner', undefined, undefined, undefined, NOW),
      currentMortgage('homeowner', { houseDebt: NaN }, { currentMortgageBalance: NaN, rente: NaN }, undefined, NOW),
      currentMortgage('transitioning', null, null, null, NOW),
      currentMortgage('homeowner', { houseDebt: -5 }, { currentMortgageBalance: -5, rente: 5, nedbetalingstid: 25 }, undefined, NOW),
    ]) {
      for (const v of [m.fullBalance, m.balance, m.ratePct, m.paymentTermMonths, m.remainingMonths]) {
        expect(Number.isFinite(v)).toBe(true);
      }
      expect(annualMortgageInterest(m)).toBe(0);
    }
  });
});

describe('annualMortgageInterest', () => {
  it('the calendar year\'s interest on the share, in both owner modes', () => {
    for (const mode of ['homeowner', 'transitioning'] as const) {
      expect(annualMortgageInterest(currentMortgage(mode, ASSETS, HOMEOWNER, TRANSITION, NOW)))
        .toBeCloseTo(yearOf2026, 6);
    }
    const half = { ...ASSETS, coOwners: [{ id: 'c', name: 'S', ownershipPct: 50 }] };
    expect(annualMortgageInterest(currentMortgage('homeowner', half, HOMEOWNER, TRANSITION, NOW)))
      .toBeCloseTo(yearOf2026 / 2, 6);
  });

  it('a missing balance date is this month, as after a load; without one the first 12 months stand', () => {
    const { currentMortgageBalanceAsOf: _unknown, ...h } = HOMEOWNER;
    const at = (homeowner: object) => currentMortgage('homeowner', ASSETS, homeowner, null, NOW);
    expect(at(h).yearInterest).toBe(at({ ...h, currentMortgageBalanceAsOf: NOW }).yearInterest);
    const { yearInterest: _none, ...unknown } = at(h);
    expect(annualMortgageInterest(unknown)).toBeCloseTo(yearOne(2_000_000, 5, at(h).paymentTermMonths / 12), 6);
  });

  it('none for a first buyer, even with debt on Assets', () => {
    expect(annualMortgageInterest(currentMortgage('first_buyer', ASSETS, HOMEOWNER, TRANSITION, NOW))).toBe(0);
  });
});

describe('paydownMonthsSaved', () => {
  it('is 0 with no paydown, balance or term', () => {
    expect(paydownMonthsSaved(2_000_000, 5, 300, 0)).toBe(0);
    expect(paydownMonthsSaved(2_000_000, 5, 300, NaN)).toBe(0);
    expect(paydownMonthsSaved(0, 5, 300, 4000)).toBe(0);
    expect(paydownMonthsSaved(2_000_000, 5, 0, 4000)).toBe(0);
  });

  it('matches the schedule with the extra principal, also at a 0 rate', () => {
    const saved = paydownMonthsSaved(2_000_000, 5, 300, 4000);
    expect(saved).toBeGreaterThan(0);
    const years = calcAmortizationSchedule(2_000_000, 5, 25, 4000).length;
    expect(Math.ceil((300 - saved) / 12)).toBe(years);
    // 0 %: 6 667/month annuity + 6 667 extra clears 2 M in 150 months.
    expect(paydownMonthsSaved(2_000_000, 0, 300, 2_000_000 / 300)).toBe(150);
  });
});
