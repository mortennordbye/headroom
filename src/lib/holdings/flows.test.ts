import { describe, it, expect } from 'vitest';
import {
  avgMonthlySaving, dividendsInYear, netDeposits, sanitizeFlows, totalReturn, type AccountFlows,
} from './flows';
import {
  classifyTransaction, isNordnetTransactionsCsv, parseNordnetDate, parseNordnetExportFiles,
  parseNordnetTransactionsCsv, TRANSACTION_KEYWORDS,
} from './nordnetTransactions';
import { decodeCsvBytes, NordnetCsvError } from './nordnetCsv';
import { nextHoldingsAfterImport, nextHoldingsFlows, sanitizeHoldings, type HoldingsState } from './model';

const HEADER = [
  'Id', 'Bokføringsdag', 'Handelsdag', 'Oppgjørsdag', 'Portefølje', 'Transaksjonstype', 'Verdipapir', 'ISIN',
  'Antall', 'Kurs', 'Rente', 'Totale Avgifter', 'Valuta', 'Beløp', 'Valuta', 'Kjøpsverdi', 'Valuta', 'Resultat',
  'Valuta', 'Totalt antall', 'Saldo', 'Vekslingskurs', 'Transaksjonstekst', 'Makuleringsdato', 'Sluttseddelnummer',
  'Verifikasjonsnummer', 'Kurtasje', 'Valuta', 'Valutakurs', 'Innledende rente',
];

/** One row with the named columns set and the rest empty. */
const row = (v: { date: string; account?: string; type: string; amount: string; cancelled?: string; id?: string }) => {
  const cells = HEADER.map(() => '');
  const set = (name: string, value: string) => { cells[HEADER.indexOf(name)] = value; };
  set('Id', v.id ?? '1'); set('Bokføringsdag', v.date); set('Handelsdag', v.date); set('Oppgjørsdag', v.date);
  set('Portefølje', v.account ?? '12345678'); set('Transaksjonstype', v.type); set('Beløp', v.amount);
  set('Valuta', 'NOK'); set('Transaksjonstekst', 'Privat tekst som ikke skal lagres');
  if (v.cancelled) set('Makuleringsdato', v.cancelled);
  return cells.join('\t');
};

const TX_CSV = [
  HEADER.join('\t'),
  row({ date: '2019-03-03', type: 'INNSKUDD', amount: '10 000,00' }),
  row({ date: '2019-03-04', type: 'KJØPT', amount: '-9 000,00' }),
  row({ date: '2024-05-02', type: 'OVERFØRING VIA TRUSTLY', amount: '2 000,50' }),
  row({ date: '2024-06-10', type: 'UTTAK INTERNET', amount: '-1 500,00' }),
  row({ date: '2024-06-11', type: 'UTBYTTE', amount: '400,00' }),
  row({ date: '2024-06-11', type: 'UTBYTTESKATT', amount: '-60,00' }),
  row({ date: '2024-07-01', type: 'TILBAKEBETALING AV KILDESKATT', amount: '20,00' }),
  // Cancelled: must not count.
  row({ date: '2024-07-02', type: 'INNSKUDD', amount: '99 999,00', cancelled: '2024-07-03' }),
  // dd.MM.yyyy date, and an unknown type.
  row({ date: '15.08.2024', type: 'INNSKUDD', amount: '1 000,00' }),
  row({ date: '16.08.2024', type: 'NOE NYTT', amount: '5,00' }),
  // Second account in the same file.
  row({ date: '2023-01-05', account: '87654321', type: 'OVERFØRING UT', amount: '300,00' }),
].join('\r\n');

const utf16le = (s: string) => {
  const out = new Uint8Array(2 + s.length * 2);
  out[0] = 0xff; out[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[2 + i * 2] = c & 0xff; out[3 + i * 2] = c >> 8; }
  return out;
};

describe('classifyTransaction', () => {
  it.each([
    ['INNSKUDD', 'deposit'], ['Innskudd flytting', 'deposit'], ['OVERFØRING INN', 'deposit'],
    ['UTTAK INTERNET', 'withdrawal'], ['OVERFØRING UT', 'withdrawal'],
    ['OVERFØRING VIA TRUSTLY', 'transfer'], ['overføring', 'transfer'],
    ['UTBYTTE', 'dividend'], ['UTBYTTESKATT', 'dividend'], ['KUPONGSKATT', 'dividend'],
    ['TILBAKEBETALING AV KILDESKATT', 'dividend'], ['UTL. KUPSKATT', 'dividend'],
    ['KJØPT', 'other'], ['SOLGT', 'other'], ['AVGIFT', 'other'], ['DEBETRENTE', 'other'], ['', 'other'],
  ])('%s → %s', (type, kind) => {
    expect(classifyTransaction(type)).toBe(kind);
  });
  it('lists the tax rows before UTBYTTE and the directed transfers before OVERFØRING', () => {
    const idx = (k: string) => TRANSACTION_KEYWORDS.findIndex(e => e.keyword === k);
    expect(idx('UTBYTTESKATT')).toBeLessThan(idx('UTBYTTE'));
    expect(idx('OVERFØRING INN')).toBeLessThan(idx('OVERFØRING'));
    expect(idx('OVERFØRING UT')).toBeLessThan(idx('OVERFØRING'));
  });
});

describe('parseNordnetDate', () => {
  it('reads ISO, ISO with time, and dd.MM.yyyy', () => {
    expect(parseNordnetDate('2024-03-01')).toBe('2024-03-01');
    expect(parseNordnetDate('2024-03-01 10:00:00')).toBe('2024-03-01');
    expect(parseNordnetDate('01.03.2024')).toBe('2024-03-01');
  });
  it('rejects garbage', () => {
    expect(parseNordnetDate('')).toBeUndefined();
    expect(parseNordnetDate('2024-13-01')).toBeUndefined();
    expect(parseNordnetDate('1/3/2024')).toBeUndefined();
    expect(parseNordnetDate(undefined)).toBeUndefined();
  });
});

describe('parseNordnetTransactionsCsv', () => {
  it('reads a UTF-16 LE export with repeated Valuta columns into a summary per account', () => {
    const text = decodeCsvBytes(utf16le(TX_CSV));
    expect(isNordnetTransactionsCsv(text)).toBe(true);
    const [a, b] = parseNordnetTransactionsCsv(text, 'fallback');
    expect(a).toEqual({
      id: '12345678',
      read: 9, // 10 rows for the account, one cancelled
      ignored: 2, // KJØPT and the unknown type
      flows: {
        from: '2019-03-03',
        to: '2024-08-16',
        deposits: 13001, // 10 000 + 2 000,50 + 1 000, rounded
        withdrawals: 1500,
        dividendsByYear: { 2024: 360 }, // 400 − 60 + 20
        netDepositsByMonth: { '2019-03': 10000, '2024-05': 2001, '2024-06': -1500, '2024-08': 1000 },
      },
    });
    expect(b).toMatchObject({ id: '87654321', read: 1, flows: { deposits: 0, withdrawals: 300 } });
  });
  it('keeps no transaction text', () => {
    const json = JSON.stringify(parseNordnetTransactionsCsv(TX_CSV, 'x'));
    expect(json).not.toContain('Privat');
    expect(json).not.toContain('KJØPT');
  });
  it('uses the fallback id without a Portefølje column, and a later date column when Bokføringsdag is missing', () => {
    const csv = ['Handelsdag;Transaksjonstype;Beløp', '2024-01-02;INNSKUDD;500'].join('\n');
    expect(parseNordnetTransactionsCsv(csv, '999')).toMatchObject([{ id: '999', flows: { deposits: 500 } }]);
  });
  it('throws on a file that is not a transactions export', () => {
    expect(() => parseNordnetTransactionsCsv('Navn\tVerdi NOK\nX\t1', 'x')).toThrow(NordnetCsvError);
    expect(() => parseNordnetTransactionsCsv('', 'x')).toThrow(NordnetCsvError);
  });
});

describe('parseNordnetExportFiles', () => {
  const holdingsCsv = 'Navn\tValuta\tAntall\tKostpris\t1 dag %\tNAV\tBelåningsverdi\tKjøpsverdi NOK\tVerdi NOK\tAvkast. %\tAvkast. NOK\nFond\tNOK\t1\t100\t0\t120\t0\t100\t120\t20\t20';
  it('splits holdings and transactions files', () => {
    const imp = parseNordnetExportFiles([
      { name: 'fondslister_konto-12345678_2024.csv', text: holdingsCsv },
      { name: 'transactions.csv', text: TX_CSV },
    ]);
    expect(imp.accounts.map(a => a.id)).toEqual(['12345678']);
    expect(imp.transactions?.map(t => t.id)).toEqual(['12345678', '87654321']);
  });
  it('gives no accounts for a transactions file alone', () => {
    const imp = parseNordnetExportFiles([{ name: 't.csv', text: TX_CSV }]);
    expect(imp.accounts).toEqual([]);
    expect(imp.transactions).toHaveLength(2);
  });

  describe('two transactions files for one account', () => {
    const file = (rows: string[]) => decodeCsvBytes(utf16le([HEADER.join('\t'), ...rows].join('\r\n')));
    const r = (id: string, date: string, amount: string) => row({ id, date, type: 'INNSKUDD', amount });
    const early = file([r('101', '2023-01-10', '1 000,00'), r('102', '2023-06-10', '2 000,00')]);
    const late = file([r('103', '2024-01-10', '3 000,00'), r('104', '2024-06-10', '4 000,00')]);
    const overlap = file([r('102', '2023-06-10', '2 000,00'), r('103', '2024-01-10', '3 000,00')]);
    const only = (files: string[]) => {
      const tx = parseNordnetExportFiles(files.map((text, i) => ({ name: `t${i}.csv`, text }))).transactions ?? [];
      expect(tx).toHaveLength(1);
      return tx[0];
    };

    it('sums two files for different periods, and the dates span both', () => {
      expect(only([late, early])).toMatchObject({
        id: '12345678', read: 4,
        flows: { from: '2023-01-10', to: '2024-06-10', deposits: 10000 },
      });
    });
    it('counts rows in overlapping files once', () => {
      expect(only([early, overlap, late])).toMatchObject({ read: 4, flows: { deposits: 10000 } });
    });
    it('counts the same file dropped twice once', () => {
      expect(only([early, early])).toEqual(only([early]));
    });
    it('dedupes on date, type, amount, ISIN and Verifikasjonsnummer without an Id column', () => {
      const noId = (rows: string[]) => ['Bokføringsdag;Portefølje;Transaksjonstype;Beløp;ISIN;Verifikasjonsnummer', ...rows].join('\n');
      const a = noId(['2024-01-02;555;INNSKUDD;500;;V1', '2024-01-02;555;INNSKUDD;500;;V2', '2024-02-01;555;UTBYTTE;50;NO0001;V3']);
      const b = noId(['2024-01-02;555;INNSKUDD;500;;V2', '2024-02-01;555;UTBYTTE;50;NO0001;V3', '2024-03-01;555;INNSKUDD;700;;V4']);
      expect(only([a, b])).toMatchObject({
        read: 4, flows: { from: '2024-01-02', to: '2024-03-01', deposits: 1700, dividendsByYear: { 2024: 50 } },
      });
    });
    it('keeps two equal rows inside one file, and still counts them once across a repeat', () => {
      const twins = ['Bokføringsdag;Portefølje;Transaksjonstype;Beløp', '2024-01-02;555;INNSKUDD;500', '2024-01-02;555;INNSKUDD;500'].join('\n');
      expect(only([twins])).toMatchObject({ read: 2, flows: { deposits: 1000 } });
      expect(only([twins, twins])).toMatchObject({ read: 2, flows: { deposits: 1000 } });
    });
  });
});

const flowsA: AccountFlows = {
  from: '2019-03-03', to: '2026-11-30', deposits: 200000, withdrawals: 20000,
  dividendsByYear: { 2025: 1000, 2026: 1500 },
  netDepositsByMonth: { '2025-11': 9999, '2025-12': 3000, '2026-06': 6000, '2026-11': 3000, '2026-12': 7777 },
};
const flowsB: AccountFlows = {
  from: '2021-01-01', to: '2026-11-30', deposits: 10000, withdrawals: 0,
  dividendsByYear: { 2026: -100 }, netDepositsByMonth: { '2026-11': 1200 },
};
const FLOWS = { a: flowsA, b: flowsB };

describe('flow calcs', () => {
  it('netDeposits sums deposits minus withdrawals and takes the earliest from-date', () => {
    expect(netDeposits(FLOWS, ['a', 'b', 'missing'])).toEqual({ amount: 190000, from: '2019-03-03' });
    expect(netDeposits(FLOWS, ['missing'])).toBeNull();
    expect(netDeposits(FLOWS, [])).toBeNull();
  });
  it('totalReturn is value minus net deposits, null on NaN', () => {
    expect(totalReturn(285000, 190000)).toBe(95000);
    expect(totalReturn(100, 150)).toBe(-50);
    expect(totalReturn(NaN, 1)).toBeNull();
    expect(totalReturn(1, Infinity)).toBeNull();
  });
  it('dividendsInYear sums the year over the accounts', () => {
    expect(dividendsInYear(FLOWS, ['a', 'b'], 2026)).toBe(1400);
    expect(dividendsInYear(FLOWS, ['a'], 2020)).toBe(0);
    expect(dividendsInYear(FLOWS, ['x'], 2026)).toBeNull();
  });
  it('avgMonthlySaving averages the last 12 full months, not the current one', () => {
    // Window Dec 2025 – Nov 2026: 3000 + 6000 + 3000 + 1200 over 12 months. Nov 2025 and Dec 2026 fall outside.
    expect(avgMonthlySaving(FLOWS, ['a', 'b'], new Date(2026, 11, 5))).toBe(13200 / 12);
  });
  it('avgMonthlySaving only counts months the transactions cover', () => {
    const young = { c: { ...flowsB, from: '2026-09-15', to: '2026-11-20', netDepositsByMonth: { '2026-09': 900, '2026-11': 300 } } };
    expect(avgMonthlySaving(young, ['c'], new Date(2026, 11, 5))).toBe(400); // Sep, Oct, Nov
    expect(avgMonthlySaving(young, ['c'], new Date(2026, 8, 20))).toBeNull(); // no full month yet
    expect(avgMonthlySaving(young, ['x'], new Date(2026, 11, 5))).toBeNull();
  });
  it('avgMonthlySaving counts months after the last booking as 0', () => {
    // Saved 12 000 in Jan 2026, nothing booked after Mar; export in Dec.
    const stopped = { d: { ...flowsB, from: '2026-01-10', to: '2026-03-02', netDepositsByMonth: { '2026-01': 12000 } } };
    expect(avgMonthlySaving(stopped, ['d'], new Date(2026, 11, 5))).toBe(12000 / 11); // Jan–Nov
  });
});

describe('sanitizeFlows', () => {
  it('drops malformed accounts and keys, rounds and clamps', () => {
    const out = sanitizeFlows({
      ok: { from: '2024-05-01', to: '2024-01-01', deposits: 10.6, withdrawals: -5, dividendsByYear: { 2024: 1.4, x: 2, 2025: 'a' }, netDepositsByMonth: { '2024-01': 3, '2024-13': 4, '2024-02': NaN } },
      noDates: { deposits: 1 },
      junk: 'x',
      '': { from: '2024-01-01', to: '2024-01-01' },
    });
    expect(out).toEqual({
      ok: { from: '2024-01-01', to: '2024-05-01', deposits: 11, withdrawals: 0, dividendsByYear: { 2024: 1 }, netDepositsByMonth: { '2024-01': 3 } },
    });
    expect(sanitizeFlows('junk')).toEqual({});
    expect(sanitizeFlows([1, 2])).toEqual({});
  });
  it('keeps the newest 240 months', () => {
    const months: Record<string, number> = {};
    for (let i = 0; i < 300; i++) months[`${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`] = 1;
    const out = sanitizeFlows({ a: { from: '2000-01-01', to: '2024-12-31', netDepositsByMonth: months } });
    const keys = Object.keys(out.a.netDepositsByMonth);
    expect(keys).toHaveLength(240);
    expect(keys[keys.length - 1]).toBe('2024-12');
  });
  it('keeps a __proto__ id as data, not a prototype', () => {
    const out = sanitizeFlows(JSON.parse('{"__proto__":{"from":"2024-01-01","to":"2024-01-01"}}'));
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(['__proto__']);
  });
  it('round-trips through sanitizeHoldings, and is absent when empty', () => {
    expect(sanitizeHoldings({ accounts: [], history: [], flows: FLOWS }).flows).toEqual(FLOWS);
    expect(sanitizeHoldings({ accounts: [], history: [], flows: 'junk' })).not.toHaveProperty('flows');
  });
});

describe('nextHoldingsAfterImport', () => {
  const prev: HoldingsState = {
    provider: 'nordnet', importedAt: '2026-11-01',
    accounts: [{ id: 'a', type: 'ASK', target: 'portfolio', holdings: [{ name: 'F', kind: 'fund', value: 100, cost: 80 }] }],
    history: [{ date: '2026-11-01', value: 100, cost: 80 }],
    applied: { portfolio: 100, unrealizedGain: 20 },
    flows: { a: flowsA, b: flowsB },
  };
  const tx = { id: 'a', read: 3, ignored: 0, flows: { ...flowsA, deposits: 1 } };
  it('a transactions-only import changes only the flows, replacing that account', () => {
    const next = nextHoldingsAfterImport(prev, { provider: 'nordnet', accounts: [], transactions: [tx] }, '2026-12-05');
    expect(next).toEqual({ ...prev, flows: { a: tx.flows, b: flowsB } });
  });
  it('a holdings-only import keeps the stored flows', () => {
    const next = nextHoldingsAfterImport(prev, { provider: 'nordnet', accounts: prev.accounts }, '2026-12-05');
    expect(next.flows).toEqual(prev.flows);
    expect(next.importedAt).toBe('2026-12-05');
  });
  it('a combined import writes the holdings and the flows', () => {
    const next = nextHoldingsAfterImport(prev, { provider: 'nordnet', accounts: prev.accounts, transactions: [tx] }, '2026-12-05');
    expect(next.flows).toEqual({ a: tx.flows, b: flowsB });
    expect(next.importedAt).toBe('2026-12-05');
  });
});

describe('nextHoldingsFlows', () => {
  it('returns the same state without transactions, and keeps a __proto__ id as data', () => {
    const prev: HoldingsState = { accounts: [], history: [] };
    expect(nextHoldingsFlows(prev, {})).toBe(prev);
    const next = nextHoldingsFlows(prev, { transactions: [{ id: '__proto__', read: 1, ignored: 0, flows: flowsB }] });
    expect(Object.getPrototypeOf(next.flows)).toBe(Object.prototype);
    expect(Object.keys(next.flows ?? {})).toEqual(['__proto__']);
  });
});

describe('combining transactions files: review fixes', () => {
  const file = (...rows: string[]) => [HEADER.join('\t'), ...rows].join('\n');
  const deposits = (files: string[]) =>
    parseNordnetExportFiles(files.map((text, i) => ({ name: `t${i}.csv`, text }))).transactions?.[0]?.flows.deposits;

  it('a row cancelled in a later export is removed from an older one too', () => {
    const older = file(row({ id: '7', date: '2026-01-05', type: 'INNSKUDD', amount: '500' }), row({ id: '8', date: '2026-01-06', type: 'INNSKUDD', amount: '100' }));
    const newer = file(row({ id: '7', date: '2026-01-05', type: 'INNSKUDD', amount: '500', cancelled: '2026-01-07' }), row({ id: '8', date: '2026-01-06', type: 'INNSKUDD', amount: '100' }));
    expect(deposits([older, newer])).toBe(100);
    expect(deposits([newer, older])).toBe(100);
  });

  it('a file with and a file without the Id column match on content', () => {
    const withId = file(row({ id: '7', date: '2026-01-05', type: 'INNSKUDD', amount: '500' }));
    const noIdHeader = HEADER.filter(h => h !== 'Id');
    const noId = [noIdHeader.join('\t'), row({ date: '2026-01-05', type: 'INNSKUDD', amount: '500' }).split('\t').slice(1).join('\t')].join('\n');
    expect(deposits([withId, noId])).toBe(500);
  });

  it('two different rows that share an Id both count', () => {
    const a = file(row({ id: '7', date: '2026-01-05', type: 'UTBYTTE', amount: '100' }));
    const b = file(row({ id: '7', date: '2026-01-05', type: 'UTL. KUPSKATT', amount: '-15' }));
    const imp = parseNordnetExportFiles([{ name: 'a.csv', text: a }, { name: 'b.csv', text: b }]);
    expect(imp.transactions?.[0]?.flows.dividendsByYear['2026']).toBe(85);
  });
});
