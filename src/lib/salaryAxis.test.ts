import { describe, it, expect } from 'vitest';
import { salaryAxis } from './salaryAxis';

describe('salaryAxis', () => {
  it('pads the salaries and puts the ends on a round step', () => {
    const a = salaryAxis([800_000, 1_000_000]);
    // Spread 200 000, padded by 100 000 each side: 400 000 wide, so steps of 100 000.
    expect(a.step).toBe(100_000);
    expect(a.lo).toBe(700_000);
    expect(a.hi).toBe(1_100_000);
    expect(a.ticks).toEqual([700_000, 800_000, 900_000, 1_000_000, 1_100_000]);
    expect(a.x(900_000)).toBe(50);
  });

  it('clamps a value outside the axis to its ends', () => {
    const a = salaryAxis([800_000, 1_000_000]);
    expect(a.x(0)).toBe(0);
    expect(a.x(5_000_000)).toBe(100);
  });

  it('pads a wide spread by a quarter of it, and never goes below 0', () => {
    const a = salaryAxis([150_000, 2_150_000]);
    expect(a.lo).toBe(0);
    expect(a.hi).toBeGreaterThanOrEqual(2_150_000 + 500_000);
    expect(a.ticks.length).toBeLessThanOrEqual(6);
  });

  it('ignores missing, zero and non-finite values, and runs 0 to 1 million without any', () => {
    expect(salaryAxis([null, undefined, 0, NaN, Infinity])).toMatchObject({ lo: 0, hi: 1_000_000 });
    const a = salaryAxis([]);
    expect(Number.isFinite(a.x(500_000))).toBe(true);
    expect(a.ticks[0]).toBe(0);
    expect(a.ticks[a.ticks.length - 1]).toBe(1_000_000);
    expect(salaryAxis([null, 900_000])).toEqual(expect.objectContaining({ lo: salaryAxis([900_000]).lo, hi: salaryAxis([900_000]).hi }));
  });
});
