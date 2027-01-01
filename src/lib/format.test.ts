import { describe, it, expect, vi, afterEach } from 'vitest';
import { formatPct, formatSignedPct, formatAxisInt, formatBytes, niceTicks, formatMoney, type MoneyDisplay, type MoneyFractionDigits } from './format';

describe('formatPct', () => {
  it('writes a decimal comma and a space in Norwegian, and neither in English', () => {
    expect(formatPct(3.94, 'nb-NO', 1)).toBe('3,9\u00a0%');
    expect(formatPct(3.94, 'en-GB', 1)).toBe('3.9%');
  });
  it('drops an empty decimal unless digits are asked for', () => {
    expect(formatPct(5, 'nb-NO')).toBe('5\u00a0%');
    expect(formatPct(5.5, 'nb-NO')).toBe('5,5\u00a0%');
    expect(formatPct(5, 'nb-NO', 1)).toBe('5,0\u00a0%');
  });
  it('is a dash without data', () => {
    expect(formatPct(null, 'nb-NO')).toBe('—');
    expect(formatPct(NaN, 'nb-NO')).toBe('—');
  });
});

describe('formatSignedPct', () => {
  it('always shows the sign', () => {
    expect(formatSignedPct(4.25, 'nb-NO')).toBe('+4,3\u00a0%');
    expect(formatSignedPct(0, 'nb-NO')).toBe('+0,0\u00a0%');
    expect(formatSignedPct(-1.34, 'nb-NO')).toBe('\u22121,3\u00a0%');
    expect(formatSignedPct(-1.34, 'en-GB')).toBe('-1.3%');
  });
  it('takes digits and a unit', () => {
    expect(formatSignedPct(2.5, 'en-GB', 0)).toBe('+3%');
    expect(formatSignedPct(1.27, 'nb-NO', 1, 'pp')).toBe('+1,3\u00a0pp');
    expect(formatSignedPct(1.2, 'nb-NO', 1, '')).toBe('+1,2');
  });
  it('is a dash without data', () => {
    expect(formatSignedPct(null, 'nb-NO')).toBe('—');
    expect(formatSignedPct(undefined, 'nb-NO')).toBe('—');
    expect(formatSignedPct(Infinity, 'nb-NO')).toBe('—');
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

// Intl output differs between ICU versions in the space (no-break or narrow
// no-break) and the minus sign (U+2212 or "-"). Normalise both, so the tests
// check sign, grouping, decimals and currency, not the exact code points.
const norm = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ').replace(/\u2212/g, '-');
const money = (val: number, s: MoneyDisplay, d: MoneyFractionDigits) => norm(formatMoney(val, s, d));

describe('formatMoney', () => {
  it('NOK nb', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, displayCurrency: 'NOK', locale: 'nb-NO'};
    expect(money(1234567.891, s, 'currency')).toBe('1 234 567,89 kr');
    expect(money(1234567.891, s, 'none')).toBe('1 234 568 kr');
    expect(money(-1500.5, s, 'currency')).toBe('-1 500,50 kr');
    expect(money(-1500.5, s, 'none')).toBe('-1 501 kr');
  });
  it('NOK en', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, displayCurrency: 'NOK', locale: 'en-US'};
    expect(money(1234567.891, s, 'currency')).toBe('NOK 1,234,567.89');
    expect(money(1234567.891, s, 'none')).toBe('NOK 1,234,568');
    expect(money(-1500.5, s, 'currency')).toBe('-NOK 1,500.50');
    expect(money(-1500.5, s, 'none')).toBe('-NOK 1,501');
  });
  it('USD', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, displayCurrency: 'USD', locale: 'nb-NO'};
    expect(money(1234567.891, s, 'currency')).toBe('$123,456.79');
    expect(money(1234567.891, s, 'none')).toBe('$123,457');
    expect(money(-1500.5, s, 'currency')).toBe('-$150.05');
    expect(money(-1500.5, s, 'none')).toBe('-$150');
  });
  it('custom eur', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: 'eur', customCurrencyRate: 0.085, displayCurrency: 'custom', locale: 'nb-NO'};
    expect(money(1234567.891, s, 'currency')).toBe('€104,938.27');
    expect(money(1234567.891, s, 'none')).toBe('€104,938');
    expect(money(-1500.5, s, 'currency')).toBe('-€127.54');
    expect(money(-1500.5, s, 'none')).toBe('-€128');
  });
  it('custom jpy keeps its own zero fraction digits', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: 'JPY', customCurrencyRate: 14, displayCurrency: 'custom', locale: 'en-US'};
    expect(money(1234567.891, s, 'currency')).toBe('¥17,283,950');
    expect(money(1234567.891, s, 'none')).toBe('¥17,283,950');
    expect(money(-1500.5, s, 'currency')).toBe('-¥21,007');
    expect(money(-1500.5, s, 'none')).toBe('-¥21,007');
  });
  it('bad code: the code, then the number grouped the same way with and without decimals', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: 'xx1', customCurrencyRate: 2, displayCurrency: 'custom', locale: 'en-US'};
    expect(money(1234567.891, s, 'currency')).toBe('XX1 2,469,135.78');
    expect(money(1234567.891, s, 'none')).toBe('XX1 2,469,136');
    expect(money(-1500.5, s, 'currency')).toBe('XX1 -3,001.00');
    expect(money(-1500.5, s, 'none')).toBe('XX1 -3,001');
  });
  it('bad code groups like a valid custom code, whatever the active locale', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: 'xx1', customCurrencyRate: 2, displayCurrency: 'custom', locale: 'nb-NO'};
    expect(money(1234567.891, s, 'currency')).toBe('XX1 2,469,135.78');
    expect(money(1234567.891, s, 'none')).toBe('XX1 2,469,136');
    expect(money(-1500.5, s, 'currency')).toBe('XX1 -3,001.00');
  });
  it('custom empty code', () => {
    const s: MoneyDisplay = {nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, displayCurrency: 'custom', locale: 'nb-NO'};
    expect(money(1234567.891, s, 'currency')).toBe('1 234 567,89 kr');
    expect(money(1234567.891, s, 'none')).toBe('1 234 568 kr');
    expect(money(-1500.5, s, 'currency')).toBe('-1 500,50 kr');
    expect(money(-1500.5, s, 'none')).toBe('-1 501 kr');
  });
});

describe('formatMoney edge cases', () => {
  const nok: MoneyDisplay = { displayCurrency: 'NOK', nokToUsd: 0.1, customCurrencyCode: '', customCurrencyRate: 1, locale: 'nb-NO' };
  afterEach(() => { vi.restoreAllMocks(); });

  // A fresh copy of the module, so its formatter cache starts empty.
  async function freshFormatMoney() {
    vi.resetModules();
    return (await import('./format')).formatMoney;
  }

  it('renders an em dash for a value that is not finite', () => {
    expect(formatMoney(NaN, nok, 'currency')).toBe('—');
    expect(formatMoney(Infinity, nok, 'none')).toBe('—');
    expect(formatMoney(100, { ...nok, displayCurrency: 'USD', nokToUsd: NaN }, 'currency')).toBe('—');
    expect(formatMoney(100, { ...nok, displayCurrency: 'custom', customCurrencyCode: 'EUR', customCurrencyRate: NaN }, 'none')).toBe('—');
  });

  it('works on engines before Intl.NumberFormat v3 (max below the default min throws)', async () => {
    const Real = Intl.NumberFormat;
    vi.spyOn(Intl, 'NumberFormat').mockImplementation((function (locale: string, o: Intl.NumberFormatOptions = {}) {
      if (o.style === 'currency' && o.maximumFractionDigits !== undefined && o.maximumFractionDigits < (o.minimumFractionDigits ?? 2)) {
        throw new RangeError('maximumFractionDigits value is out of range.');
      }
      return new Real(locale, o);
    }) as unknown as typeof Intl.NumberFormat);
    const fm = await freshFormatMoney();
    expect(norm(fm(1234.5, nok, 'none'))).toBe('1 235 kr');
    expect(fm(1234.5, { ...nok, displayCurrency: 'USD' }, 'none')).toBe('$123');
    expect(fm(1234.5, { ...nok, displayCurrency: 'custom', customCurrencyCode: 'EUR' }, 'none')).toBe('€1,235');
    expect(norm(fm(-0.4, nok, 'none'))).toBe('0 kr');
    expect(fm(-0.4, { ...nok, displayCurrency: 'custom', customCurrencyCode: 'EUR' }, 'none')).toBe('€0');
  });

  it('shows an amount that rounds to zero without a minus', () => {
    const eur = { ...nok, displayCurrency: 'custom' as const, customCurrencyCode: 'EUR', customCurrencyRate: 0.1 };
    expect(money(-0.4, nok, 'none')).toBe('0 kr');
    expect(money(-0.004, nok, 'currency')).toBe('0,00 kr');
    expect(money(-0, nok, 'currency')).toBe('0,00 kr');
    expect(money(-0.006, nok, 'currency')).toBe('-0,01 kr');
    expect(money(-0.6, nok, 'none')).toBe('-1 kr');
    expect(money(-4, { ...nok, displayCurrency: 'USD' }, 'none')).toBe('$0');
    expect(money(-4, eur, 'none')).toBe('€0');
    expect(money(-4, { ...eur, customCurrencyCode: 'JPY' }, 'currency')).toBe('¥0');
    expect(money(-4, { ...eur, customCurrencyCode: 'XX1' }, 'none')).toBe('XX1 0');
    expect(money(-0.04, { ...eur, customCurrencyCode: 'XX1' }, 'currency')).toBe('XX1 0.00');
  });

  it('builds one Intl.NumberFormat per locale, currency and digits, not one per value', async () => {
    const Real = Intl.NumberFormat;
    const spy = vi.spyOn(Intl, 'NumberFormat').mockImplementation((function (locale: string, o?: Intl.NumberFormatOptions) {
      return new Real(locale, o);
    }) as unknown as typeof Intl.NumberFormat);
    const fm = await freshFormatMoney();
    for (const v of [1, 2, 3]) fm(v, nok, 'currency');
    expect(spy).toHaveBeenCalledTimes(1);
    fm(4, nok, 'none');
    fm(5, { ...nok, locale: 'en-US' }, 'currency');
    expect(spy).toHaveBeenCalledTimes(3);
    // A rejected code is cached too: one failed currency build, then one decimal build.
    for (const v of [1, 2]) fm(v, { ...nok, displayCurrency: 'custom', customCurrencyCode: 'XX1' }, 'currency');
    expect(spy).toHaveBeenCalledTimes(5);
  });
});
