import { describe, it, expect } from 'vitest';
// The Norges Bank policy-rate client lives in the CommonJS server engine
// (server/norgesBank.js); its pure parts are tested here via Vitest.
import { parseSdmxJson, buildUrl, buildRatesUrl, parseExchangeRates, rateOn } from '../../server/norgesBank.js';

// Minimal SDMX-JSON shape matching a real Norges Bank IR/B.KPRA.SD.R response:
// one series, observations keyed by index, periods under the TIME_PERIOD
// observation dimension.
const sdmx = (periods: string[], values: (string | number | null)[]) => ({
  data: {
    dataSets: [
      {
        series: {
          '0:0:0:0': {
            observations: Object.fromEntries(values.map((v, i) => [String(i), [v]])),
          },
        },
      },
    ],
    structure: {
      dimensions: {
        observation: [{ id: 'TIME_PERIOD', values: periods.map((p) => ({ id: p })) }],
      },
    },
  },
});

describe('parseSdmxJson', () => {
  it('maps observations to sorted { period, rate } points', () => {
    const data = sdmx(['2026-07-14', '2026-07-15', '2026-07-16'], ['4.25', '4.25', '4.50']);
    expect(parseSdmxJson(data)).toEqual([
      { period: '2026-07-14', rate: 4.25 },
      { period: '2026-07-15', rate: 4.25 },
      { period: '2026-07-16', rate: 4.5 },
    ]);
  });

  it('sorts out-of-order observations by period', () => {
    const data = sdmx(['2026-07-16', '2026-07-14'], ['4.50', '4.25']);
    expect(parseSdmxJson(data).map((p) => p.period)).toEqual(['2026-07-14', '2026-07-16']);
  });

  it('drops non-numeric / missing observations', () => {
    const data = sdmx(['2026-07-14', '2026-07-15'], [null, '4.25']);
    expect(parseSdmxJson(data)).toEqual([{ period: '2026-07-15', rate: 4.25 }]);
  });

  it('throws when the series has no observations', () => {
    expect(() => parseSdmxJson({ data: { dataSets: [{}], structure: {} } })).toThrow(/observations/);
  });
});

describe('buildUrl', () => {
  it('targets the IR/B.KPRA.SD.R series with a lastNObservations window', () => {
    const url = buildUrl(10);
    expect(url).toContain('/api/data/IR/B.KPRA.SD.R');
    expect(url).toContain('format=sdmx-json');
    expect(url).toContain('lastNObservations=10');
  });
});

// The shape of a real EXR response: one series per currency, the unit multiplier
// as a series attribute.
const exr = (series: { cur: string; mult?: string; quote?: string; values: (string | null)[] }[], days: string[]) => ({
  data: {
    dataSets: [{
      series: Object.fromEntries(series.map((s, i) => [`0:${i}:${i}:0`, {
        attributes: [0, i], observations: Object.fromEntries(s.values.map((v, d) => [String(d), [v]])),
      }])),
    }],
    structure: {
      dimensions: {
        series: [
          { id: 'FREQ', values: [{ id: 'B' }] }, { id: 'BASE_CUR', values: series.map((s) => ({ id: s.cur })) },
          { id: 'QUOTE_CUR', values: series.map((s) => ({ id: s.quote ?? 'NOK' })) }, { id: 'TENOR', values: [{ id: 'SP' }] },
        ],
        observation: [{ id: 'TIME_PERIOD', values: days.map((id) => ({ id })) }],
      },
      attributes: { series: [{ id: 'DECIMALS', values: [{ id: '4' }] }, { id: 'UNIT_MULT', values: series.map((s) => ({ id: s.mult })) }] },
    },
  },
});

describe('exchange rates', () => {
  it('gives NOK for one unit, whatever number of units the rate is quoted for', () => {
    const points = parseExchangeRates(exr([{ cur: 'EUR', mult: '0', values: ['10.609'] }, { cur: 'SEK', mult: '2', values: ['94.26'] }], ['2026-12-22']));
    expect(points.map((p) => [p.currency, p.date, Number(p.rate.toFixed(6))])).toEqual([['EUR', '2026-12-22', 10.609], ['SEK', '2026-12-22', 0.9426]]);
  });

  it('leaves out a series with no unit, another quote currency or an unusable value', () => {
    const days = ['2026-12-22', '2026-12-23', 'never'];
    expect(parseExchangeRates(exr([
      { cur: 'EUR', values: ['10'] }, { cur: 'USD', mult: '99', values: ['6'] }, { cur: 'GBP', mult: '0', quote: 'EUR', values: ['1.1'] },
      { cur: '<b>', mult: '0', values: ['1'] }, { cur: 'DKK', mult: '0', values: [null, '-3', '4'] }, { cur: 'CHF', mult: '0', values: ['0', 'x'] },
    ], days))).toEqual([]);
  });

  it.each(['1e308', '1e-300', '1001', '0.000001'])('leaves out a rate of %s, which no currency has', (v) => {
    expect(parseExchangeRates(exr([{ cur: 'EUR', mult: '0', values: [v] }], ['2026-12-22']))).toEqual([]);
  });

  it.each([null, {}, { data: { dataSets: [{ series: {} }], structure: {} } }, { data: 'x' }])('refuses %j', (body) => {
    expect(() => parseExchangeRates(body)).toThrow(/Norges Bank/);
  });

  it('takes the latest rate before a day without one, but not an old one', () => {
    const points = [{ currency: 'EUR', date: '2026-12-23', rate: 10.6 }, { currency: 'EUR', date: '2026-12-28', rate: 10.7 }];
    expect(rateOn(points, 'EUR', '2026-12-28')).toBe(10.7);
    expect(rateOn(points, 'EUR', '2026-12-27')).toBe(10.6);
    expect(rateOn(points, 'EUR', '2026-12-22')).toBeNull();
    expect(rateOn(points, 'EUR', '2027-02-01')).toBeNull();
    expect(rateOn(points, 'SEK', '2026-12-28')).toBeNull();
  });

  it('asks for currency codes and dates only', () => {
    expect(buildRatesUrl(['EUR', 'SEK'], '2026-12-26', '2026-12-28'))
      .toBe('https://data.norges-bank.no/api/data/EXR/B.EUR+SEK.NOK.SP?format=sdmx-json&startPeriod=2026-12-12&endPeriod=2026-12-28');
    expect(() => buildRatesUrl(['EUR/../x'], '2026-12-26', '2026-12-28')).toThrow();
    expect(() => buildRatesUrl(['EUR'], '2026-12-26&x=1', '2026-12-28')).toThrow();
  });
});
