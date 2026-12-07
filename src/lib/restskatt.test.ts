import { describe, it, expect } from 'vitest';
import { restskattEstimate, restskattStatus } from './restskatt';
import type { MonthlyPayslip } from '../context/FinanceContext';

const slip = (gross: number, tax: number): MonthlyPayslip => ({
  gross, tax, net: gross - tax, base: gross,
});

// A flat 30% "expected tax" function keeps the arithmetic easy to reason about.
const flatTax = (rate: number) => (gross: number) => gross * rate;

describe('restskattEstimate', () => {
  it('flags a restskatt when withholding trails the expected tax', () => {
    // 4 months at 50k gross, only 10k withheld (20%) but the year owes 30%.
    const payslips = { '2026-01': slip(50000, 10000), '2026-02': slip(50000, 10000), '2026-03': slip(50000, 10000), '2026-04': slip(50000, 10000) };
    const r = restskattEstimate(payslips, 2026, flatTax(0.3))!;
    expect(r.monthsRecorded).toBe(4);
    expect(r.projectedAnnualGross).toBeCloseTo(600000, 5);   // 50k × 12
    expect(r.projectedAnnualWithholding).toBeCloseTo(120000, 5);
    expect(r.expectedAnnualTax).toBeCloseTo(180000, 5);
    expect(r.gap).toBeCloseTo(60000, 5);
    expect(r.status).toBe('restskatt');
  });

  it('flags a refund when withholding runs ahead of expected tax', () => {
    const payslips = { '2026-01': slip(50000, 20000), '2026-02': slip(50000, 20000), '2026-03': slip(50000, 20000) };
    const r = restskattEstimate(payslips, 2026, flatTax(0.3))!;
    expect(r.gap).toBeLessThan(0);
    expect(r.status).toBe('refund');
  });

  it('reports onTrack when withholding matches expected tax', () => {
    const payslips = { '2026-01': slip(50000, 15000), '2026-02': slip(50000, 15000) };
    const r = restskattEstimate(payslips, 2026, flatTax(0.3))!;
    expect(r.gap).toBeCloseTo(0, 5);
    expect(r.status).toBe('onTrack');
  });

  it('only counts payslips for the requested year', () => {
    const payslips = { '2025-11': slip(99999, 0), '2026-01': slip(50000, 15000), '2026-02': slip(50000, 15000) };
    const r = restskattEstimate(payslips, 2026, flatTax(0.3))!;
    expect(r.monthsRecorded).toBe(2);
    expect(r.grossToDate).toBeCloseTo(100000, 5);
  });

  it('returns null below the minimum recorded months', () => {
    const payslips = { '2026-01': slip(50000, 15000) };
    expect(restskattEstimate(payslips, 2026, flatTax(0.3))).toBeNull();
  });

  it('does not flag a gap within the materiality threshold', () => {
    // Expected 180k tax, withhold 179k → 1k gap is under the 3% (5.4k) floor.
    const payslips = { '2026-01': slip(50000, 179000 / 12), '2026-02': slip(50000, 179000 / 12) };
    const r = restskattEstimate(payslips, 2026, flatTax(0.3))!;
    expect(r.status).toBe('onTrack');
  });
});

describe('restskattStatus', () => {
  it('ignores gaps under the larger of 2 000 kr and 3% of expected tax', () => {
    expect(restskattStatus(1999, 10000)).toBe('onTrack');
    expect(restskattStatus(2001, 10000)).toBe('restskatt');
    expect(restskattStatus(-2001, 10000)).toBe('refund');
    expect(restskattStatus(5000, 200000)).toBe('onTrack');
    expect(restskattStatus(6001, 200000)).toBe('restskatt');
  });
});

describe('restskattEstimate with the skattekort months', () => {
  // A year of 50k a month; the card withholds 21.5k a month, half (10.75k) in December.
  const card = Array.from({ length: 12 }, (_, i) => ({ gross: 50000, withheld: i === 11 ? 10750 : 21500 }));
  const year = (n: number, slipFor: (m: number) => MonthlyPayslip) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`2026-${String(i + 1).padStart(2, '0')}`, slipFor(i + 1)]));

  it('counts the real payslip months and the card only for the rest', () => {
    // Jan–Nov paid 60k and withheld 15k each; December comes from the card.
    const r = restskattEstimate(year(11, () => slip(60000, 15000)), 2026, flatTax(0.3), card)!;
    expect(r.projectedAnnualGross).toBe(11 * 60000 + 50000);
    expect(r.projectedAnnualWithholding).toBe(11 * 15000 + 10750);
    expect(r.remainingWithholding).toBe(10750);
    expect(r.monthsFromCard).toBe(1);
    expect(r.expectedAnnualTax).toBe((11 * 60000 + 50000) * 0.3);
  });
  it('uses the card for a missing month in the middle of the year too', () => {
    const slips = year(11, () => slip(60000, 15000));
    delete slips['2026-03'];
    const r = restskattEstimate(slips, 2026, flatTax(0.3), card)!;
    expect(r.monthsFromCard).toBe(2);
    expect(r.projectedAnnualWithholding).toBe(10 * 15000 + 21500 + 10750);
  });
  it('counts a month the a-melding covers but has no payslip as unpaid, not from the card', () => {
    // A Skatteetaten import through October has no July: nothing was paid then.
    const slips = year(10, () => slip(60000, 15000));
    delete slips['2026-07'];
    const r = restskattEstimate(slips, 2026, flatTax(0.3), card, '2026-10')!;
    expect(r.monthsFromCard).toBe(2);
    expect(r.projectedAnnualGross).toBe(9 * 60000 + 2 * 50000);
    expect(r.projectedAnnualWithholding).toBe(9 * 15000 + 21500 + 10750);
  });
  it('takes nothing from the card when the a-melding reaches past the year', () => {
    const slips = year(12, () => slip(60000, 15000));
    delete slips['2026-12'];
    const r = restskattEstimate(slips, 2026, flatTax(0.3), card, '2027-01')!;
    expect(r.monthsFromCard).toBe(0);
    expect(r.monthsUnpaid).toBe(1);
    expect(r.monthsProjected).toBe(0);
    expect(r.projectedAnnualGross).toBe(11 * 60000);
  });
  it('projects linearly without a card, as before', () => {
    const r = restskattEstimate(year(11, () => slip(60000, 15000)), 2026, flatTax(0.3))!;
    expect(r.projectedAnnualWithholding).toBe(12 * 15000);
    expect(r.monthsFromCard).toBe(0);
    expect(r.monthsProjected).toBe(1);
  });
  it('projects only the months after the a-melding without a card', () => {
    // Import through October with no July: Nov and Dec take the payslip average.
    const slips = year(10, () => slip(60000, 15000));
    delete slips['2026-07'];
    const r = restskattEstimate(slips, 2026, flatTax(0.3), null, '2026-10')!;
    expect(r.monthsUnpaid).toBe(1);
    expect(r.monthsProjected).toBe(2);
    expect(r.projectedAnnualGross).toBe(11 * 60000);
    expect(r.projectedAnnualWithholding).toBe(11 * 15000);
  });
  it('projects nothing without a card when the a-melding covers the year', () => {
    const slips = year(12, () => slip(60000, 15000));
    delete slips['2026-06'];
    const r = restskattEstimate(slips, 2026, flatTax(0.3), null, '2026-12')!;
    expect(r.monthsProjected).toBe(0);
    expect(r.projectedAnnualGross).toBe(11 * 60000);
    expect(r.projectedAnnualWithholding).toBe(11 * 15000);
  });
});

describe('restskattEstimate on the card alone', () => {
  it('needs no payslip when the card covers the year', () => {
    const card = Array.from({ length: 12 }, () => ({ gross: 50000, withheld: 20000 }));
    const r = restskattEstimate({}, 2026, flatTax(0.3), card)!;
    expect(r.monthsRecorded).toBe(0);
    expect(r.monthsFromCard).toBe(12);
    expect(r.gap).toBe(600000 * 0.3 - 240000);
  });
  it('gives nothing for a card year with no gross', () => {
    const card = Array.from({ length: 12 }, () => ({ gross: 0, withheld: 0 }));
    expect(restskattEstimate({}, 2026, flatTax(0.3), card)).toBeNull();
  });
});
