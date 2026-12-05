import { describe, it, expect } from 'vitest';
import { isIsoDay } from './dates';

describe('isIsoDay', () => {
  it('accepts real days, leap days included', () => {
    expect(isIsoDay('2024-01-31')).toBe(true);
    expect(isIsoDay('2024-02-29')).toBe(true);
  });
  it('rejects impossible days, wrong shapes and non-strings', () => {
    expect(isIsoDay('2024-02-31')).toBe(false);
    expect(isIsoDay('2023-02-29')).toBe(false);
    expect(isIsoDay('2024-13-01')).toBe(false);
    expect(isIsoDay('2024-00-10')).toBe(false);
    expect(isIsoDay('2024-1-1')).toBe(false);
    expect(isIsoDay('2024-01-01T00:00')).toBe(false);
    expect(isIsoDay(20240101)).toBe(false);
    expect(isIsoDay(undefined)).toBe(false);
  });
});
