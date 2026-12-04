import { describe, it, expect, vi, afterEach } from 'vitest';
import { formatSignedPct, formatAxisInt, formatBytes, niceTicks, formatMoney, type MoneyDisplay } from './format';

describe('formatSignedPct', () => {
  it('prefixes + for zero and positive values, nothing extra for negative', () => {
    expect(formatSignedPct(4.25)).toBe('+4.3%');
    expect(formatSignedPct(0)).toBe('+0.0%');
    expect(formatSignedPct(-1.34)).toBe('-1.3%');
  });

  it('supports digits and unit overrides', () => {
    expect(formatSignedPct(2.5, 0)).toBe('+3%');
    expect(formatSignedPct(1.27, 1, 'pp')).toBe('+1.3pp');
    expect(formatSignedPct(1.2, 1, '')).toBe('+1.2');
  });

  it('renders null/undefined/non-finite as an em dash', () => {
    expect(formatSignedPct(null)).toBe('—');
    expect(formatSignedPct(undefined)).toBe('—');
    expect(formatSignedPct(NaN)).toBe('—');
    expect(formatSignedPct(Infinity)).toBe('—');
  });
});

describe('formatAxisInt', () => {
  it('renders millions with one decimal and an M suffix', () => {
    expect(formatAxisInt(1_500_000)).toBe('1.5M');
    expect(formatAxisInt(1_000_000)).toBe('1.0M');
    expect(formatAxisInt(-2_300_000)).toBe('-2.3M');
  });

  it('renders thousands as a rounded integer with a k suffix', () => {
    expect(formatAxisInt(12_000)).toBe('12k');
    expect(formatAxisInt(1_000)).toBe('1k');
    expect(formatAxisInt(1_499)).toBe('1k');
    expect(formatAxisInt(1_500)).toBe('2k');
    expect(formatAxisInt(-12_000)).toBe('-12k');
  });

  it('renders values below 1000 as the raw integer string', () => {
    expect(formatAxisInt(0)).toBe('0');
    expect(formatAxisInt(999)).toBe('999');
    expect(formatAxisInt(-500)).toBe('-500');
  });
});

describe('formatBytes', () => {
  it('renders raw bytes below 1 KiB', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(900)).toBe('900 B');
    expect(formatBytes(1023)).toBe('1023 B');
  });

  it('renders KB with one decimal up to 1 MiB', () => {
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(12_800)).toBe('12.5 KB');
  });

  it('renders MB with two decimals at and above 1 MiB', () => {
    expect(formatBytes(1024 * 1024)).toBe('1.00 MB');
    expect(formatBytes(3_500_000)).toBe('3.34 MB');
  });

  it('renders an em dash for non-finite or negative input', () => {
    expect(formatBytes(NaN)).toBe('—');
    expect(formatBytes(-5)).toBe('—');
  });
});

describe('niceTicks', () => {
  it('gives round ticks that include 0 and cover the range', () => {
    expect(niceTicks(0, 1300)).toEqual([0, 500, 1000, 1500]);
    expect(niceTicks(-26_900_000, 17_400_000)).toEqual([-30e6, -20e6, -10e6, 0, 10e6, 20e6]);
    expect(niceTicks(-50, -10)).toEqual([-50, -40, -30, -20, -10, 0]);
  });

  it('stays finite for an empty or broken range', () => {
    expect(niceTicks(0, 0)).toEqual([0]);
    expect(niceTicks(Number.NaN, Number.POSITIVE_INFINITY)).toEqual([0]);
  });
});

// Expected strings were taken from the formatters this replaced (FinanceContext
// formatCurrency / formatCurrencyShort). \u00a0 is a no-break space and \u2212
// a minus sign: Intl output for nb-NO.
describe('formatMoney', () => {
  it('NOK nb', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, displayCurrency: 'NOK', locale: 'nb-NO'};
    expect(formatMoney(1234567.891, s, 2)).toBe('1\u00a0234\u00a0567,89\u00a0kr');
    expect(formatMoney(1234567.891, s, 0)).toBe('1\u00a0234\u00a0568\u00a0kr');
    expect(formatMoney(-1500.5, s, 2)).toBe('\u22121\u00a0500,50\u00a0kr');
    expect(formatMoney(-1500.5, s, 0)).toBe('\u22121\u00a0501\u00a0kr');
  });
  it('NOK en', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, displayCurrency: 'NOK', locale: 'en-US'};
    expect(formatMoney(1234567.891, s, 2)).toBe('NOK\u00a01,234,567.89');
    expect(formatMoney(1234567.891, s, 0)).toBe('NOK\u00a01,234,568');
    expect(formatMoney(-1500.5, s, 2)).toBe('-NOK\u00a01,500.50');
    expect(formatMoney(-1500.5, s, 0)).toBe('-NOK\u00a01,501');
  });
  it('USD', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, displayCurrency: 'USD', locale: 'nb-NO'};
    expect(formatMoney(1234567.891, s, 2)).toBe('$123,456.79');
    expect(formatMoney(1234567.891, s, 0)).toBe('$123,457');
    expect(formatMoney(-1500.5, s, 2)).toBe('-$150.05');
    expect(formatMoney(-1500.5, s, 0)).toBe('-$150');
  });
  it('custom eur', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: 'eur', customCurrencyRate: 0.085, displayCurrency: 'custom', locale: 'nb-NO'};
    expect(formatMoney(1234567.891, s, 2)).toBe('\u20ac104,938.27');
    expect(formatMoney(1234567.891, s, 0)).toBe('\u20ac104,938');
    expect(formatMoney(-1500.5, s, 2)).toBe('-\u20ac127.54');
    expect(formatMoney(-1500.5, s, 0)).toBe('-\u20ac128');
  });
  it('custom jpy', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: 'JPY', customCurrencyRate: 14, displayCurrency: 'custom', locale: 'en-US'};
    expect(formatMoney(1234567.891, s, 2)).toBe('\u00a517,283,950');
    expect(formatMoney(1234567.891, s, 0)).toBe('\u00a517,283,950');
    expect(formatMoney(-1500.5, s, 2)).toBe('-\u00a521,007');
    expect(formatMoney(-1500.5, s, 0)).toBe('-\u00a521,007');
  });
  it('bad code', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: 'xx1', customCurrencyRate: 2, displayCurrency: 'custom', locale: 'en-US'};
    expect(formatMoney(1234567.891, s, 2)).toBe('XX1 2469135.78');
    expect(formatMoney(1234567.891, s, 0)).toBe('XX1 2,469,136');
    expect(formatMoney(-1500.5, s, 2)).toBe('XX1 -3001.00');
    expect(formatMoney(-1500.5, s, 0)).toBe('XX1 -3,001');
  });
  it('custom empty code', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, displayCurrency: 'custom', locale: 'nb-NO'};
    expect(formatMoney(1234567.891, s, 2)).toBe('1\u00a0234\u00a0567,89\u00a0kr');
    expect(formatMoney(1234567.891, s, 0)).toBe('1\u00a0234\u00a0568\u00a0kr');
    expect(formatMoney(-1500.5, s, 2)).toBe('\u22121\u00a0500,50\u00a0kr');
    expect(formatMoney(-1500.5, s, 0)).toBe('\u22121\u00a0501\u00a0kr');
  });
});

describe('formatMoney edge cases', () => {
  const nok: MoneyDisplay = { displayCurrency: 'NOK', nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, locale: 'nb-NO' };
  afterEach(() => { vi.restoreAllMocks(); });

  it('renders an em dash for a value that is not finite', () => {
    expect(formatMoney(NaN, nok, 2)).toBe('—');
    expect(formatMoney(Infinity, nok, 0)).toBe('—');
    expect(formatMoney(100, { ...nok, displayCurrency: 'USD', nokToUsd: NaN }, 2)).toBe('—');
    expect(formatMoney(100, { ...nok, displayCurrency: 'custom', customCurrencyCode: 'EUR', customCurrencyRate: NaN }, 0)).toBe('—');
  });

  it('works on engines before Intl.NumberFormat v3 (max below the default min throws)', () => {
    const Real = Intl.NumberFormat;
    vi.spyOn(Intl, 'NumberFormat').mockImplementation((function (locale: string, o: Intl.NumberFormatOptions = {}) {
      if (o.style === 'currency' && o.maximumFractionDigits !== undefined && o.maximumFractionDigits < (o.minimumFractionDigits ?? 2)) {
        throw new RangeError('maximumFractionDigits value is out of range.');
      }
      return new Real(locale, o);
    }) as unknown as typeof Intl.NumberFormat);
    expect(formatMoney(1234.5, nok, 0)).toBe('1 235 kr');
    expect(formatMoney(1234.5, { ...nok, displayCurrency: 'USD' }, 0)).toBe('$123');
    expect(formatMoney(1234.5, { ...nok, displayCurrency: 'custom', customCurrencyCode: 'EUR' }, 0)).toBe('€1,235');
  });
});
