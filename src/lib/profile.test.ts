import { describe, it, expect } from 'vitest';
import { birthYearFrom, bufferBandFor } from './profile';

describe('birthYearFrom', () => {
  it('parses the four-digit year from a YYYY-MM-DD string', () => {
    expect(birthYearFrom('1990-05-12')).toBe(1990);
  });

  it('returns 0 when absent, invalid, or at/before 1900', () => {
    expect(birthYearFrom(undefined)).toBe(0);
    expect(birthYearFrom('not-a-date')).toBe(0);
    expect(birthYearFrom('1900-01-01')).toBe(0);
  });
});

describe('bufferBandFor', () => {
  it('unset profile keeps the 3 to 6 month band used before the field existed', () => {
    expect(bufferBandFor(undefined)).toEqual({ minMonths: 3, targetMonths: 6 });
    expect(bufferBandFor({})).toEqual({ minMonths: 3, targetMonths: 6 });
    expect(bufferBandFor({ incomeStability: 'stable' })).toEqual({ minMonths: 3, targetMonths: 6 });
  });

  it('gives each risk profile its band', () => {
    expect(bufferBandFor({ riskProfile: 'low' })).toEqual({ minMonths: 6, targetMonths: 9 });
    expect(bufferBandFor({ riskProfile: 'medium' })).toEqual({ minMonths: 3, targetMonths: 6 });
    expect(bufferBandFor({ riskProfile: 'high' })).toEqual({ minMonths: 3, targetMonths: 4 });
  });

  it('adds 3 months to both ends for variable income', () => {
    expect(bufferBandFor({ incomeStability: 'variable' })).toEqual({ minMonths: 6, targetMonths: 9 });
    expect(bufferBandFor({ riskProfile: 'low', incomeStability: 'variable' })).toEqual({ minMonths: 9, targetMonths: 12 });
    expect(bufferBandFor({ riskProfile: 'high', incomeStability: 'variable' })).toEqual({ minMonths: 6, targetMonths: 7 });
  });

  it('reads an unknown stored value as unset', () => {
    expect(bufferBandFor({ riskProfile: 'yolo' as never, incomeStability: 'odd' as never })).toEqual({ minMonths: 3, targetMonths: 6 });
  });
});
