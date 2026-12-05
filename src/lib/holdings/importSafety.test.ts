// Imports must never lose money silently: a partial CSV keeps the rest of the
// account, a row that does not parse stops the import, and a sold-out
// portfolio still writes its history point.
import { describe, it, expect } from 'vitest';
import {
  largestStock, nextHoldingsState, planHoldingsMerge, returnPct, shareOfTotal, withKnownAccounts,
  type HoldingsState,
} from './model';
import { NordnetCsvError, parseNordnetCsvFiles, parseNordnetHoldingsCsv, parseNordnetNumber } from './nordnetCsv';

const STOCK_HEADER = 'Navn\tValuta\tAntall\tGAV\tI dag %\tSiste kurs\tBelåningsverdi\tVerdi\tVerdi NOK\tAvkast. %\tAvkast. NOK\tISIN\tMarket';
const FUND_HEADER = 'Navn\tValuta\tAntall\tKostpris\t1 dag %\tNAV\tBelåningsverdi\tKjøpsverdi NOK\tVerdi NOK\tAvkast. %\tAvkast. NOK';
const stockRow = (name: string, value: string, gain = '0,00') =>
  `${name}\tNOK\t10\t1\t0\t1\t0\t${value}\t${value}\t0\t${gain}\tNO0000000001\tOslo Børs`;
const fundRow = (name: string, cost: string, value: string) =>
  `${name}\tNOK\t10\t1\t0\t1\t0\t${cost}\t${value}\t0\t0`;

// What a bookmark import stored for account 123: stocks, funds and cash.
const stored: HoldingsState = {
  provider: 'nordnet',
  importedAt: '2026-11-01',
  accounts: [{
    id: '123', type: 'Aksjesparekonto', target: 'portfolio', holdings: [
      { name: 'Aksje', kind: 'stock', value: 200_000, cost: 150_000 },
      { name: 'Fond', kind: 'fund', value: 300_000, cost: 250_000 },
      { name: '', kind: 'cash', value: 10_000, cost: 10_000 },
    ],
  }],
  history: [{ date: '2026-11-01', value: 510_000, cost: 410_000 }],
};

describe('a CSV of one table keeps the other kinds of a known account', () => {
  const csv = parseNordnetCsvFiles([{ name: 'aksjelister_konto-123_2026-12-01.csv', text: [STOCK_HEADER, stockRow('Aksje', '210 000,00', '60 000,00')].join('\n') }]);

  it('records which kinds the files cover', () => {
    expect(csv.covers).toEqual([{ id: '123', kinds: ['stock'] }]);
    const both = parseNordnetCsvFiles([
      { name: 'aksjelister_konto-123.csv', text: [STOCK_HEADER, stockRow('Aksje', '1,00')].join('\n') },
      { name: 'fondslister_konto-123.csv', text: FUND_HEADER },
    ]);
    expect(both.covers).toEqual([{ id: '123', kinds: ['stock', 'fund'] }]);
  });

  it('replaces the stocks and keeps the funds and cash', () => {
    const imp = withKnownAccounts(csv, stored);
    expect(imp.covers).toBeUndefined();
    expect(imp.accounts[0].holdings.map(h => [h.kind, h.value]).sort()).toEqual([
      ['cash', 10_000], ['fund', 300_000], ['stock', 210_000],
    ]);
    expect(planHoldingsMerge(stored, imp).portfolio).toBe(520_000);
    const next = nextHoldingsState(stored, imp, '2026-12-01');
    expect(next.history.at(-1)).toEqual({ date: '2026-12-01', value: 520_000, cost: 410_000 });
    expect('covers' in next).toBe(false);
  });

  it('an empty fund table removes the stored funds only', () => {
    const funds = parseNordnetCsvFiles([{ name: 'fondslister_konto-123.csv', text: FUND_HEADER }]);
    const imp = withKnownAccounts(funds, stored);
    expect(imp.accounts[0].holdings.map(h => h.kind).sort()).toEqual(['cash', 'stock']);
  });

  it('a bookmark import still replaces the whole account', () => {
    const bookmark = { provider: 'nordnet', accounts: [{ id: '123', type: 'Aksjesparekonto', target: 'portfolio' as const, holdings: [{ name: 'Aksje', kind: 'stock' as const, value: 1, cost: 1 }] }] };
    expect(withKnownAccounts(bookmark, stored).accounts[0].holdings).toHaveLength(1);
  });

  it('drops covers for another provider too', () => {
    expect(withKnownAccounts(csv, { ...stored, provider: 'other' }).covers).toBeUndefined();
  });
});

describe('a holdings row that does not parse stops the import', () => {
  const thrown = (text: string) => {
    try { parseNordnetHoldingsCsv(text); } catch (e) { return e instanceof NordnetCsvError ? e.code : 'other'; }
    return null;
  };

  it('throws bad-number on a value that does not parse', () => {
    expect(thrown([STOCK_HEADER, stockRow('Aksje', '12x,00')].join('\n'))).toBe('bad-number');
    expect(thrown([STOCK_HEADER, stockRow('Aksje', '1.2.3')].join('\n'))).toBe('bad-number');
    // An empty value is a row with nothing to count, not a misread amount.
    expect(thrown([STOCK_HEADER, stockRow('Aksje', '')].join('\n'))).toBeNull();
  });

  it('throws bad-number on a cost or gain cell with digits that do not parse', () => {
    expect(thrown([FUND_HEADER, fundRow('Fond', '1 0x0,00', '100,00')].join('\n'))).toBe('bad-number');
    expect(thrown([STOCK_HEADER, stockRow('Aksje', '100,00', '1x,0')].join('\n'))).toBe('bad-number');
  });

  it('an empty or "-" gain still falls back to the value', () => {
    expect(parseNordnetHoldingsCsv([STOCK_HEADER, stockRow('Aksje', '100,00', '-')].join('\n'))[0].cost).toBe(100);
  });

  it('has a message in both languages', async () => {
    const { translations } = await import('../../i18n/translations');
    expect(translations.nb.holdings.modal.csvBadNumber).toContain('{file}');
    expect(translations.en.holdings.modal.csvBadNumber).toContain('{file}');
  });
});

describe('parseNordnetNumber with dot thousands', () => {
  it('reads "12.345,67" and still reads space thousands', () => {
    expect(parseNordnetNumber('12.345,67')).toBe(12345.67);
    expect(parseNordnetNumber('-1.234.567,5')).toBe(-1234567.5);
    expect(parseNordnetNumber('1 234,56')).toBe(1234.56);
    expect(parseNordnetNumber('12,5')).toBe(12.5);
  });
  it('rejects dots that are not thousands groups', () => {
    expect(parseNordnetNumber('12.34,5')).toBeUndefined();
  });
});

describe('a portfolio sold out or moved away writes a 0 point', () => {
  it('writes { value: 0, cost: 0 } when no portfolio account is left', () => {
    const moved = { provider: 'nordnet', accounts: [{ ...stored.accounts[0], target: 'ips' as const }] };
    const next = nextHoldingsState(stored, moved, '2026-12-01');
    expect(planHoldingsMerge(stored, moved).portfolio).toBe(0);
    expect(next.history.at(-1)).toEqual({ date: '2026-12-01', value: 0, cost: 0 });
  });
});

describe('position helpers', () => {
  it('returnPct of one position, null for cash', () => {
    expect(returnPct([{ name: 'A', kind: 'stock', value: 120, cost: 100 }])).toBeCloseTo(20);
    expect(returnPct([{ name: '', kind: 'cash', value: 50, cost: 50 }])).toBeNull();
  });
  it('shareOfTotal guards a zero total and NaN', () => {
    expect(shareOfTotal(25, 100)).toBe(0.25);
    expect(shareOfTotal(25, 0)).toBe(0);
    expect(shareOfTotal(NaN, 100)).toBe(0);
  });
  it('largestStock names the largest stock and its share of all holdings', () => {
    expect(largestStock(stored.accounts[0].holdings)).toEqual({ name: 'Aksje', share: 200_000 / 510_000 });
    expect(largestStock([{ name: 'Fond', kind: 'fund', value: 1, cost: 1 }])).toBeNull();
    expect(largestStock([{ name: 'A', kind: 'stock', value: 0, cost: 0 }])).toBeNull();
  });
});

describe('a holdings CSV without an account number in its name is refused', () => {
  it('throws no-account instead of using the file name as the account', () => {
    const text = [FUND_HEADER, fundRow('Fond', '100,00', '120,00')].join('\n');
    const code = (name: string) => {
      try { parseNordnetCsvFiles([{ name, text }]); } catch (e) { return e instanceof NordnetCsvError ? e.code : 'other'; }
      return null;
    };
    expect(code('fondslister.csv')).toBe('no-account');
    expect(code('fondslister (1).csv')).toBe('no-account');
    expect(code('fondslister_konto-5.csv')).toBeNull();
  });
});

describe('a bookmark import keeps the stored target of a known account', () => {
  const moved: HoldingsState = {
    provider: 'nordnet',
    accounts: [{ id: '5', type: 'Investeringskonto', target: 'ips', holdings: [{ name: 'Fond', kind: 'fund', value: 100_000, cost: 80_000 }] }],
    history: [],
  };
  const bookmark = {
    provider: 'nordnet',
    accounts: [{ id: '5', type: 'Investeringskonto', target: 'portfolio' as const, holdings: [{ name: 'Fond', kind: 'fund' as const, value: 110_000, cost: 80_000 }] }],
  };

  it('keeps target ips and the type the import carries', () => {
    const imp = withKnownAccounts(bookmark, moved);
    expect(imp.accounts[0]).toMatchObject({ id: '5', type: 'Investeringskonto', target: 'ips' });
    expect(imp.accounts[0].holdings.map(h => h.value)).toEqual([110_000]);
  });

  it('writes ips and leaves the portfolio alone', () => {
    expect(planHoldingsMerge(moved, withKnownAccounts(bookmark, moved))).toEqual({ ips: 110_000 });
  });

  it('keeps the stored type when the import has none', () => {
    const csvLike = { ...bookmark, accounts: [{ ...bookmark.accounts[0], type: '' }] };
    expect(withKnownAccounts(csvLike, moved).accounts[0]).toMatchObject({ type: 'Investeringskonto', target: 'ips' });
  });
});

describe('final review fixes: CSV snapshots and numbers', () => {
  const stocks = (rows: [string, string][]) => [
    'Navn\tValuta\tAntall\tGAV\tSiste kurs\tVerdi NOK\tAvkast. NOK\tISIN',
    ...rows.map(([n, v]) => `${n}\tNOK\t1\t1\t1\t${v}\t0\tNO${n}`),
  ].join('\n');

  it('two snapshots of one table use only the newest', () => {
    const imp = parseNordnetCsvFiles([
      { name: 'aksjelister_konto-123_2026-12-01.csv', text: stocks([['Y', '120 000'], ['Z', '30 000']]) },
      { name: 'aksjelister_konto-123_2026-11-01.csv', text: stocks([['X', '50 000'], ['Y', '100 000']]) },
    ]);
    expect(imp.accounts[0].holdings.map(h => [h.name, h.value])).toEqual([['Y', 120000], ['Z', 30000]]);
  });

  it('reads a dot thousands separator without a decimal part', () => {
    expect(parseNordnetNumber('12.345')).toBe(12345);
    expect(parseNordnetNumber('1.234.567,5')).toBe(1234567.5);
    expect(parseNordnetNumber('1,5')).toBe(1.5);
  });
});
