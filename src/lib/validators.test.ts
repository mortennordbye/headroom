import { describe, it, expect } from 'vitest';
import { isValidOrgnr as serverIsValidOrgnr } from '../../server/brreg.js';
import {
  isValidOrgnr,
  parseLocaleNumber,
  parsePositiveNumber,
  isNonNegativeNumber,
  isFiniteNumber,
  isValidYearMonth,
  isValidYearMonthDay,
} from './validators';

describe('parseLocaleNumber', () => {
  it('parses plain numbers', () => {
    expect(parseLocaleNumber('4')).toBe(4);
    expect(parseLocaleNumber('4.5')).toBe(4.5);
    expect(parseLocaleNumber('-3.2')).toBe(-3.2);
    expect(parseLocaleNumber('.5')).toBe(0.5);
  });

  it('accepts the Norwegian decimal comma (AUDIT §3.13)', () => {
    expect(parseLocaleNumber('4,5')).toBe(4.5);
    expect(parseLocaleNumber('  12,75 ')).toBe(12.75);
  });

  it('rejects trailing garbage instead of truncating like parseFloat', () => {
    // parseFloat('4,5kr') === 4 — the bug this guards against.
    expect(parseLocaleNumber('4,5kr')).toBeNaN();
    expect(parseLocaleNumber('1,2,3')).toBeNaN();
    expect(parseLocaleNumber('abc')).toBeNaN();
    expect(parseLocaleNumber('')).toBeNaN();
  });

  it('accepts space-grouped thousands, as typed or as nb-NO formats them', () => {
    expect(parseLocaleNumber('1 500')).toBe(1500);
    expect(parseLocaleNumber('1 250 000')).toBe(1250000);
    expect(parseLocaleNumber('12 000,50')).toBe(12000.5);
    expect(parseLocaleNumber('-36 994,31')).toBe(-36994.31);
    expect(parseLocaleNumber('1\u00a0250\u00a0000')).toBe(1250000);
    expect(parseLocaleNumber('1\u202f500')).toBe(1500);
    expect(parseLocaleNumber((1250000).toLocaleString('nb-NO'))).toBe(1250000);
  });

  it('rejects spaces that are not exact groups of three', () => {
    expect(parseLocaleNumber('12 00')).toBeNaN();
    expect(parseLocaleNumber('1 5')).toBeNaN();
    expect(parseLocaleNumber('1234 567')).toBeNaN();
    expect(parseLocaleNumber('1 500 0')).toBeNaN();
    expect(parseLocaleNumber('1  500')).toBeNaN();
    expect(parseLocaleNumber('1 500,5 0')).toBeNaN();
    expect(parseLocaleNumber('1.500 000')).toBeNaN();
  });
});

describe('parseLocaleNumber in English', () => {
  it('reads , as the thousands mark and . as the decimal point', () => {
    expect(parseLocaleNumber('700,000', 'en')).toBe(700000);
    expect(parseLocaleNumber('1,234.5', 'en')).toBe(1234.5);
    expect(parseLocaleNumber('1,250,000', 'en')).toBe(1250000);
    expect(parseLocaleNumber('4.5', 'en')).toBe(4.5);
    expect(parseLocaleNumber('-2,500', 'en')).toBe(-2500);
    expect(parseLocaleNumber((1250000.5).toLocaleString('en-US'), 'en')).toBe(1250000.5);
  });

  it('rejects a comma that is not an exact group instead of reading it as a decimal', () => {
    expect(parseLocaleNumber('700,5', 'en')).toBeNaN();
    expect(parseLocaleNumber('1,23', 'en')).toBeNaN();
    expect(parseLocaleNumber('1,234,5', 'en')).toBeNaN();
    expect(parseLocaleNumber('1.234,5', 'en')).toBeNaN();
  });

  it('never reads a group led by 0 as thousands', () => {
    expect(parseLocaleNumber('0,095', 'en')).toBeNaN();
    expect(parseLocaleNumber('0.095', 'en')).toBe(0.095);
    expect(parseLocaleNumber('0 500')).toBeNaN();
    expect(parseLocaleNumber('0,095')).toBe(0.095);
  });

  it('keeps the Norwegian rules as the default', () => {
    expect(parseLocaleNumber('700,000')).toBe(700);
    expect(parseLocaleNumber('700,000', 'nb')).toBe(700);
    expect(parseLocaleNumber('1 500,5', 'nb')).toBe(1500.5);
    expect(parseLocaleNumber('1,234.5', 'nb')).toBeNaN();
  });
});

describe('the validators read the UI language', () => {
  it('reads English and Norwegian input by their own rules', () => {
    expect(parsePositiveNumber('700,000', 'en')).toBe(700000);
    expect(parsePositiveNumber('2,5', 'nb')).toBe(2.5);
    expect(isNonNegativeNumber('700,000', 'en')).toBe(true);
    expect(isNonNegativeNumber('700,5', 'en')).toBe(false);
    expect(isFiniteNumber('-1,234.5', 'en')).toBe(true);
    expect(isFiniteNumber('2,5', 'nb')).toBe(true);
  });
});

describe('isNonNegativeNumber / isFiniteNumber', () => {
  it('accepts comma decimals', () => {
    expect(isNonNegativeNumber('4,5')).toBe(true);
    expect(isFiniteNumber('-4,5')).toBe(true);
  });

  it('accepts 0 (name reflects that it allows non-negative, not strictly > 0)', () => {
    expect(isNonNegativeNumber('0')).toBe(true);
  });

  it('rejects negatives for isNonNegativeNumber', () => {
    expect(isNonNegativeNumber('-1')).toBe(false);
    expect(isNonNegativeNumber('4,5kr')).toBe(false);
  });
});

describe('date validators', () => {
  it('validates YYYY-MM', () => {
    expect(isValidYearMonth('2026-07')).toBe(true);
    expect(isValidYearMonth('2026-13')).toBe(false);
    expect(isValidYearMonth('2026-7')).toBe(false);
  });

  it('rejects impossible calendar days', () => {
    expect(isValidYearMonthDay('2024-02-29')).toBe(true); // leap year
    expect(isValidYearMonthDay('2025-02-29')).toBe(false);
    expect(isValidYearMonthDay('2025-04-31')).toBe(false);
  });
});

describe('isValidOrgnr', () => {
  it('accepts 9 digits with a correct mod-11 check digit', () => {
    expect(isValidOrgnr('923609016')).toBe(true);
    expect(isValidOrgnr('999900003')).toBe(true);
  });

  it('rejects a wrong check digit, the wrong length and anything but digits', () => {
    expect(isValidOrgnr('923609017')).toBe(false);
    expect(isValidOrgnr('92360901')).toBe(false);
    expect(isValidOrgnr('9236090160')).toBe(false);
    expect(isValidOrgnr('923 609 016')).toBe(false);
    expect(isValidOrgnr('92360901a')).toBe(false);
    expect(isValidOrgnr('')).toBe(false);
  });

  it('rejects a number whose check digit would be 10', () => {
    const weights = [3, 2, 7, 6, 5, 4, 3, 2];
    const prefixes = Array.from({ length: 100 }, (_, i) => `100000${String(i).padStart(2, '0')}`)
      .filter((p) => (11 - (weights.reduce((a, w, i) => a + w * Number(p[i]), 0) % 11)) % 11 === 10);
    expect(prefixes.length).toBeGreaterThan(0);
    for (const p of prefixes) for (let d = 0; d <= 9; d++) expect(isValidOrgnr(`${p}${d}`)).toBe(false);
  });

  it('agrees with the server twin on every check digit of many prefixes', () => {
    for (let n = 0; n < 2000; n++) {
      const prefix = String(10_000_000 + n * 44_987).slice(0, 8);
      for (let d = 0; d <= 9; d++) {
        const s = `${prefix}${d}`;
        expect(serverIsValidOrgnr(s), s).toBe(isValidOrgnr(s));
      }
    }
  });
});

describe('parsePositiveNumber', () => {
  it('returns the number for zero and positive input, with a decimal comma', () => {
    expect(parsePositiveNumber('0')).toBe(0);
    expect(parsePositiveNumber('123')).toBe(123);
    expect(parsePositiveNumber('4,5')).toBe(4.5);
  });
  it('returns null for negative or non-numeric input', () => {
    expect(parsePositiveNumber('-1')).toBeNull();
    expect(parsePositiveNumber('')).toBeNull();
    expect(parsePositiveNumber('4,5kr')).toBeNull();
    expect(parsePositiveNumber('9'.repeat(400))).toBeNull(); // overflows to Infinity
  });
});
