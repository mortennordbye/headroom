import { describe, it, expect } from 'vitest';
import {
  accountTotals, avgMonthlySaving, depositsUnknown, dividendsInYear, knownReturn, mergeAccountFlows, netDeposits, sanitizeFlows, totalReturn, unknownMoves,
  type AccountFlows, type FlowKind,
} from './flows';
import {
  classifyTransaction, isNordnetTransactionsCsv, parseNordnetDate, parseNordnetExportFiles,
  parseNordnetTransactionsCsv, TRANSACTION_KEYWORDS,
} from './nordnetTransactions';
import { decodeCsvBytes, NordnetCsvError } from './nordnetCsv';
import {
  EMPTY_HOLDINGS, nextHoldingsAfterImport, nextHoldingsFlows, planHoldingsMerge, sanitizeHoldings, type HoldingsAccount, type HoldingsState,
} from './model';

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
  row({ date: '2023-01-05', account: '87654321', type: 'OVERFØRING UT', amount: '-300,00' }),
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
  it('rejects days that are not on the calendar', () => {
    expect(parseNordnetDate('31.02.2024')).toBeUndefined();
    expect(parseNordnetDate('2023-02-29')).toBeUndefined();
    expect(parseNordnetDate('29.02.2024')).toBe('2024-02-29');
  });
});

describe('parseNordnetTransactionsCsv', () => {
  it('reads a UTF-16 LE export with repeated Valuta columns into a summary per account', () => {
    const text = decodeCsvBytes(utf16le(TX_CSV));
    expect(isNordnetTransactionsCsv(text)).toBe(true);
    const [a, b] = parseNordnetTransactionsCsv(text, 'fallback');
    expect(a).toMatchObject({
      id: '12345678',
      read: 9, // 10 rows for the account, one cancelled
      ignored: 2, // KJØPT and the unknown type
      flows: { from: '2019-03-03', to: '2024-08-16' },
    });
    expect(a.flows.rows.map(({ d, k, a: amt }) => [d, k, amt])).toEqual([
      ['2019-03-03', 'in', 10000],
      ['2024-05-02', 'in', 2000.5],
      ['2024-06-10', 'out', 1500],
      ['2024-06-11', 'div', 400],
      ['2024-06-11', 'div', -60],
      ['2024-07-01', 'div', 20],
      ['2024-08-15', 'in', 1000],
    ]);
    expect(a.flows.cancelled).toEqual([a.flows.cancelled[0]]);
    expect(a.flows.cancelled[0].startsWith('2024-07-02')).toBe(true);
    expect(accountTotals(a.flows)).toEqual({ deposits: 13001, withdrawals: 1500, dividends: 360 }); // 13 000,50 rounded
    expect(b).toMatchObject({ id: '87654321', read: 1, flows: { rows: [{ d: '2023-01-05', k: 'out', a: 300 }] } });
  });
  it('keeps no transaction text', () => {
    const json = JSON.stringify(parseNordnetTransactionsCsv(TX_CSV, 'x'));
    expect(json).not.toContain('Privat');
    expect(json).not.toContain('KJØPT');
  });
  it('uses the fallback id without a Portefølje column, and a later date column when Bokføringsdag is missing', () => {
    const csv = ['Handelsdag;Transaksjonstype;Beløp', '2024-01-02;INNSKUDD;500'].join('\n');
    expect(parseNordnetTransactionsCsv(csv, '999')).toMatchObject([{ id: '999', flows: { rows: [{ d: '2024-01-02', k: 'in', a: 500 }] } }]);
  });
  it('throws on a file that is not a transactions export', () => {
    expect(() => parseNordnetTransactionsCsv('Navn\tVerdi NOK\nX\t1', 'x')).toThrow(NordnetCsvError);
    expect(() => parseNordnetTransactionsCsv('', 'x')).toThrow(NordnetCsvError);
  });
  it('throws bad-number on a dated row whose Beløp has digits but does not parse', () => {
    const csv = (amount: string) => ['Bokføringsdag;Portefølje;Transaksjonstype;Beløp', `2024-01-02;555;INNSKUDD;${amount}`].join('\n');
    const code = (text: string) => {
      try { parseNordnetExportFiles([{ name: 't.csv', text }]); } catch (e) { return e instanceof NordnetCsvError ? e.code : 'other'; }
      return 'none';
    };
    expect(code(csv('1 0x0'))).toBe('bad-number');
    expect(code(csv('12abc'))).toBe('bad-number');
    expect(code(csv(''))).toBe('none'); // empty and "-" cells are no amount, not a bad one
    expect(code(csv('-'))).toBe('none');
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
      return { ...tx[0], totals: accountTotals(tx[0].flows) };
    };

    it('sums two files for different periods, and the dates span both', () => {
      expect(only([late, early])).toMatchObject({
        id: '12345678', read: 4,
        flows: { from: '2023-01-10', to: '2024-06-10' }, totals: { deposits: 10000 },
      });
    });
    it('counts rows in overlapping files once', () => {
      expect(only([early, overlap, late])).toMatchObject({ read: 4, totals: { deposits: 10000 } });
    });
    it('counts the same file dropped twice once', () => {
      expect(only([early, early])).toEqual(only([early]));
    });
    it('dedupes on date, type, amount, ISIN and Verifikasjonsnummer without an Id column', () => {
      const noId = (rows: string[]) => ['Bokføringsdag;Portefølje;Transaksjonstype;Beløp;ISIN;Verifikasjonsnummer', ...rows].join('\n');
      const a = noId(['2024-01-02;555;INNSKUDD;500;;V1', '2024-01-02;555;INNSKUDD;500;;V2', '2024-02-01;555;UTBYTTE;50;NO0001;V3']);
      const b = noId(['2024-01-02;555;INNSKUDD;500;;V2', '2024-02-01;555;UTBYTTE;50;NO0001;V3', '2024-03-01;555;INNSKUDD;700;;V4']);
      expect(only([a, b])).toMatchObject({
        read: 4, flows: { from: '2024-01-02', to: '2024-03-01' }, totals: { deposits: 1700, dividends: 50 },
      });
    });
    it('keeps two equal rows inside one file, and still counts them once across a repeat', () => {
      const twins = ['Bokføringsdag;Portefølje;Transaksjonstype;Beløp', '2024-01-02;555;INNSKUDD;500', '2024-01-02;555;INNSKUDD;500'].join('\n');
      expect(only([twins])).toMatchObject({ read: 2, totals: { deposits: 1000 } });
      expect(only([twins, twins])).toMatchObject({ read: 2, totals: { deposits: 1000 } });
    });
  });
});


/** Flows from [day, kind, amount] rows, each with its own key. */
const fl = (from: string, to: string, rows: [string, FlowKind, number][], cancelled: string[] = []): AccountFlows => ({
  from, to, rows: rows.map(([d, k, a], i) => ({ d, k, a, key: `${d}|${k}|${a}|${i}` })), cancelled,
});
const flowsA = fl('2019-03-03', '2026-11-30', [
  ['2019-03-03', 'in', 170000],
  ['2025-06-20', 'div', 1000],
  ['2025-11-05', 'in', 9999],
  ['2025-12-05', 'in', 3000],
  ['2026-03-05', 'out', 20000],
  ['2026-03-20', 'div', 1500],
  ['2026-06-05', 'in', 26000],
  ['2026-06-06', 'out', 20000], // net 6000
  ['2026-11-05', 'in', 3000],
  ['2026-12-01', 'in', 7777],
]);
const flowsB = fl('2021-01-01', '2026-11-30', [['2021-01-05', 'in', 8800], ['2026-11-05', 'in', 1200], ['2026-11-20', 'div', -100]]);
const FLOWS = { a: flowsA, b: flowsB };

describe('flow calcs', () => {
  it('netDeposits sums deposits minus withdrawals and takes the earliest from-date', () => {
    // a: 219 776 in − 40 000 out; b: 10 000 in.
    expect(netDeposits(FLOWS, ['a', 'b', 'missing'])).toEqual({ amount: 189776, from: '2019-03-03', known: ['a', 'b'], unknown: [] });
    expect(netDeposits(FLOWS, ['missing'])).toBeNull();
    expect(netDeposits(FLOWS, [])).toBeNull();
  });
  it('netDeposits clamps deposits and withdrawals at 0 when only a reversal is stored', () => {
    // The deposit fell out of the stored rows; only its reversal (−5 000 in) is left.
    const lone = { r: fl('2026-01-01', '2026-02-28', [['2026-02-10', 'in', -5000], ['2026-02-11', 'out', -200]]) };
    expect(netDeposits(lone, ['r'])).toEqual({ amount: 0, from: '2026-01-01', known: ['r'], unknown: [] });
  });
  it('accountTotals rounds the sums to whole kr', () => {
    expect(accountTotals(fl('2026-01-01', '2026-01-31', [['2026-01-02', 'in', 0.3], ['2026-01-03', 'in', 0.3], ['2026-01-04', 'div', 10.6]])))
      .toEqual({ deposits: 1, withdrawals: 0, dividends: 11 });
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
    // Window Dec 2025 – Nov 2026: 3000 − 20000 + 6000 + 3000 + 1200 over 12 months. Nov 2025 and Dec 2026 fall outside.
    expect(avgMonthlySaving(FLOWS, ['a', 'b'], new Date(2026, 11, 5))).toBe(-6800 / 12);
  });
  it('avgMonthlySaving only counts months the transactions cover', () => {
    const young = { c: fl('2026-09-15', '2026-11-20', [['2026-09-20', 'in', 900], ['2026-11-03', 'in', 500], ['2026-11-04', 'out', 200]]) };
    expect(avgMonthlySaving(young, ['c'], new Date(2026, 11, 5))).toBe(400); // Sep, Oct, Nov
    expect(avgMonthlySaving(young, ['c'], new Date(2026, 8, 20))).toBeNull(); // no full month yet
    expect(avgMonthlySaving(young, ['x'], new Date(2026, 11, 5))).toBeNull();
  });
  it('avgMonthlySaving counts months after the last booking as 0', () => {
    // Saved 12 000 in Jan 2026, nothing booked after Mar; export in Dec.
    const stopped = { d: fl('2026-01-10', '2026-03-02', [['2026-01-12', 'in', 12000]]) };
    expect(avgMonthlySaving(stopped, ['d'], new Date(2026, 11, 5))).toBe(12000 / 11); // Jan–Nov
  });
});

describe('sanitizeFlows', () => {
  it('drops hostile rows and keys, sorts the rows, and orders from/to', () => {
    const ok = { d: '2024-01-05', k: 'in', a: 10.5, key: 'k1' };
    const out = sanitizeFlows({
      ok: {
        from: '2024-05-01', to: '2024-01-01',
        rows: [
          { d: '2024-03-01', k: 'div', a: -3, key: 'k2', text: 'Privat' },
          ok,
          { ...ok, d: '2024-02-31' }, { ...ok, d: '2024-1-5' }, { ...ok, k: 'fee' }, { ...ok, k: '__proto__' },
          { ...ok, a: NaN }, { ...ok, a: Infinity }, { ...ok, a: 1e13 }, { ...ok, a: '5' },
          { ...ok, key: '' }, { ...ok, key: 7 }, { ...ok, key: 'x'.repeat(301) },
          null, 'x', [ok], 7,
        ],
        cancelled: ['c1', '', 5, null, 'x'.repeat(301), 'c0'],
      },
      noDates: { rows: [] },
      noRows: { from: '2024-01-01', to: '2024-01-01', rows: 'x' },
      junk: 'x',
      '': { from: '2024-01-01', to: '2024-01-01', rows: [] },
    });
    expect(out).toEqual({
      ok: {
        from: '2024-01-01', to: '2024-05-01',
        rows: [ok, { d: '2024-03-01', k: 'div', a: -3, key: 'k2' }],
        cancelled: ['c0', 'c1'],
      },
    });
    expect(sanitizeFlows('junk')).toEqual({});
    expect(sanitizeFlows([1, 2])).toEqual({});
  });
  it('drops an account whose from or to is no calendar day', () => {
    // "2024-02-31" made format(parseISO()) throw in the holdings card.
    expect(sanitizeFlows({ a: { from: '2024-02-31', to: '2024-03-01', rows: [] } })).toEqual({});
    expect(sanitizeFlows({ a: { from: '2024-01-01', to: '2024-04-31', rows: [] } })).toEqual({});
  });
  it('drops the earlier monthly shape, and reads a missing cancelled list as empty', () => {
    expect(sanitizeFlows({ a: { from: '2024-01-01', to: '2024-02-01', months: { '2024-01': { in: 5, out: 0, div: 0 } } } })).toEqual({});
    expect(sanitizeFlows({ a: { from: '2024-01-01', to: '2024-02-01', rows: [] } })).toEqual({ a: { from: '2024-01-01', to: '2024-02-01', rows: [], cancelled: [] } });
  });
  it('keeps the newest 5000 rows and 2000 cancelled keys', () => {
    const day = (i: number) => new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10);
    const rows = Array.from({ length: 6000 }, (_, i) => ({ d: day(i), k: 'in', a: 1, key: `${day(i)}|r` }));
    const cancelled = Array.from({ length: 2500 }, (_, i) => `${day(i)}|c`);
    const out = sanitizeFlows({ a: { from: '2000-01-01', to: '2030-01-01', rows: [...rows].reverse(), cancelled } });
    expect(out.a.rows).toHaveLength(5000);
    expect(out.a.rows[0].d).toBe(day(1000));
    expect(out.a.rows[4999].d).toBe(day(5999));
    expect(out.a.cancelled).toHaveLength(2000);
    expect(out.a.cancelled[0]).toBe(`${day(500)}|c`);
  });
  it('keeps a __proto__ id as data, not a prototype', () => {
    const out = sanitizeFlows(JSON.parse('{"__proto__":{"from":"2024-01-01","to":"2024-01-01","rows":[]}}'));
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(['__proto__']);
  });
  it('round-trips through sanitizeHoldings, and is absent when empty', () => {
    expect(sanitizeHoldings({ accounts: [], history: [], flows: FLOWS }).flows).toEqual(FLOWS);
    expect(sanitizeHoldings({ accounts: [], history: [], flows: 'junk' })).not.toHaveProperty('flows');
  });
});

describe('mergeAccountFlows', () => {
  const r = (d: string, a: number, key: string) => ({ d, k: 'in' as const, a, key });
  it('takes the union of the rows, counts a shared row once, and spans both periods', () => {
    const stored: AccountFlows = { from: '2026-01-01', to: '2026-02-28', rows: [r('2026-01-05', 100, 'x'), r('2026-02-05', 200, 'y')], cancelled: [] };
    const newer: AccountFlows = { from: '2026-02-01', to: '2026-03-31', rows: [r('2026-02-05', 200, 'y'), r('2026-03-05', 300, 'z')], cancelled: [] };
    expect(mergeAccountFlows(stored, newer)).toEqual({
      from: '2026-01-01', to: '2026-03-31', rows: [r('2026-01-05', 100, 'x'), r('2026-02-05', 200, 'y'), r('2026-03-05', 300, 'z')], cancelled: [],
    });
    expect(mergeAccountFlows(newer, stored)).toEqual(mergeAccountFlows(stored, newer));
  });
  it('a key cancelled on either side stays cancelled, as many times as it was cancelled', () => {
    const twins: AccountFlows = { from: '2026-01-01', to: '2026-01-31', rows: [r('2026-01-05', 100, 'x'), r('2026-01-05', 100, 'x')], cancelled: [] };
    const oneCancelled: AccountFlows = { ...twins, rows: [r('2026-01-05', 100, 'x')], cancelled: ['x'] };
    expect(mergeAccountFlows(twins, oneCancelled)).toMatchObject({ rows: [r('2026-01-05', 100, 'x')], cancelled: ['x'] });
    expect(mergeAccountFlows(oneCancelled, twins)).toMatchObject({ rows: [r('2026-01-05', 100, 'x')], cancelled: ['x'] });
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
  const tx = { id: 'a', read: 1, ignored: 0, flows: fl('2026-12-02', '2026-12-04', [['2026-12-03', 'in', 1]]) };
  const merged = mergeAccountFlows(flowsA, { ...tx.flows, asOf: '2026-12-05', fileFrom: tx.flows.from });
  it('a transactions-only import changes only the flows of that account', () => {
    const next = nextHoldingsAfterImport(prev, { provider: 'nordnet', accounts: [], transactions: [tx] }, '2026-12-05');
    expect(next).toEqual({ ...prev, flows: { a: merged, b: flowsB } });
    expect(merged.rows).toHaveLength(flowsA.rows.length + 1);
  });
  it('a holdings-only import keeps the stored flows', () => {
    const next = nextHoldingsAfterImport(prev, { provider: 'nordnet', accounts: prev.accounts }, '2026-12-05');
    expect(next.flows).toEqual(prev.flows);
    expect(next.importedAt).toBe('2026-12-05');
  });
  it('a combined import writes the holdings and the flows', () => {
    const next = nextHoldingsAfterImport(prev, { provider: 'nordnet', accounts: prev.accounts, transactions: [tx] }, '2026-12-05');
    expect(next.flows).toEqual({ a: merged, b: flowsB });
    expect(next.importedAt).toBe('2026-12-05');
  });
});

describe('nextHoldingsFlows', () => {
  const file = (...rows: string[]) => [HEADER.join('\t'), ...rows].join('\n');
  const parse = (text: string) => parseNordnetExportFiles([{ name: 't.csv', text }]);
  const dep = (date: string, amount: string, cancelled?: string) => row({ date, type: 'INNSKUDD', amount, cancelled });
  const importAll = (...texts: string[]) => texts.reduce<HoldingsState>((s, t) => nextHoldingsFlows(s, parse(t)), { accounts: [], history: [] });
  const deposits = (s: HoldingsState) => accountTotals(s.flows!['12345678']).deposits;

  it('returns the same state without transactions, and keeps a __proto__ id as data', () => {
    const prev: HoldingsState = { accounts: [], history: [] };
    expect(nextHoldingsFlows(prev, {})).toBe(prev);
    const next = nextHoldingsFlows(prev, { transactions: [{ id: '__proto__', read: 1, ignored: 0, flows: flowsB }] });
    expect(Object.getPrototypeOf(next.flows)).toBe(Object.prototype);
    expect(Object.keys(next.flows ?? {})).toEqual(['__proto__']);
  });
  it('a later import of the last 30 days does not wipe the full history', () => {
    const next = importAll(file(dep('2019-03-03', '100 000'), dep('2026-10-25', '2 500')), file(dep('2026-11-25', '2 500')));
    expect(netDeposits(next.flows ?? {}, ['12345678'])).toEqual({ amount: 105000, from: '2019-03-03', known: ['12345678'], unknown: [] });
    expect(next.flows?.['12345678'].to).toBe('2026-11-25');
  });
  it('a re-import that starts mid-month keeps the earlier days of that month', () => {
    // Nordnet's "last 12 months" export starts mid-month: the 3 Nov deposit is only in the first export.
    const first = file(dep('2026-11-03', '1 000'), dep('2026-11-20', '2 500'));
    const recent = file(dep('2026-11-20', '2 500'), dep('2026-12-01', '2 500'));
    expect(deposits(importAll(first, recent))).toBe(6000);
    expect(deposits(importAll(recent, first))).toBe(6000);
  });
  it('an older export imported after a newer one does not bring back a row the newer one cancelled', () => {
    const older = file(dep('2026-01-05', '500'), dep('2026-01-06', '100'));
    const newer = file(dep('2026-01-05', '500', '2026-01-07'), dep('2026-01-06', '100'), dep('2026-02-01', '300'));
    expect(deposits(importAll(newer, older))).toBe(400);
    expect(deposits(importAll(older, newer))).toBe(400);
  });
  it('the same export imported twice changes nothing', () => {
    const f = file(dep('2026-01-05', '500'), dep('2026-01-05', '500'), dep('2026-01-05', '500', '2026-01-06'), dep('2026-02-01', '300'));
    expect(importAll(f, f)).toEqual(importAll(f));
    expect(deposits(importAll(f))).toBe(1300);
  });
  it('two equal real deposits on one day both count, also after a re-import', () => {
    const twins = file(dep('2026-01-05', '500'), dep('2026-01-05', '500'));
    expect(deposits(importAll(twins))).toBe(1000);
    expect(deposits(importAll(twins, twins))).toBe(1000);
    // A later export that also has them, plus a newer row.
    expect(deposits(importAll(twins, file(dep('2026-01-05', '500'), dep('2026-01-05', '500'), dep('2026-03-01', '50'))))).toBe(1050);
  });
  it('an export whose only row for the account is a cancellation still cancels the stored row', () => {
    const next = importAll(file(dep('2026-01-05', '500'), dep('2026-01-09', '100')), file(dep('2026-01-05', '500', '2026-01-08')));
    expect(deposits(next)).toBe(100);
  });
  it('stores no transaction text', () => {
    const json = JSON.stringify(importAll(TX_CSV));
    expect(json).not.toContain('Privat');
    expect(json).not.toContain('KJØPT');
  });
});

describe('combining transactions files: review fixes', () => {
  const file = (...rows: string[]) => [HEADER.join('\t'), ...rows].join('\n');
  const deposits = (files: string[]) => {
    const tx = parseNordnetExportFiles(files.map((text, i) => ({ name: `t${i}.csv`, text }))).transactions?.[0];
    return tx && accountTotals(tx.flows).deposits;
  };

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
    expect(accountTotals(imp.transactions![0].flows).dividends).toBe(85);
  });
});

describe('signed deposits and withdrawals', () => {
  const file = (...rows: string[]) => [HEADER.join('\t'), ...rows].join('\n');
  const totals = (text: string) => {
    const tx = parseNordnetExportFiles([{ name: 't.csv', text }]).transactions?.[0];
    return tx && accountTotals(tx.flows);
  };
  it('a reversed deposit takes the deposit back off', () => {
    expect(totals(file(
      row({ date: '2026-01-05', type: 'INNSKUDD', amount: '10 000' }),
      row({ date: '2026-01-06', type: 'INNSKUDD', amount: '-10 000' }),
      row({ date: '2026-01-07', type: 'INNSKUDD', amount: '3 000' }),
    ))).toMatchObject({ deposits: 3000, withdrawals: 0 });
  });
  it('a reversed withdrawal takes the withdrawal back off', () => {
    expect(totals(file(
      row({ date: '2026-01-05', type: 'UTTAK INTERNET', amount: '-4 000' }),
      row({ date: '2026-01-06', type: 'UTTAK INTERNET', amount: '4 000' }),
      row({ date: '2026-01-07', type: 'UTTAK INTERNET', amount: '-1 000' }),
    ))).toMatchObject({ deposits: 0, withdrawals: 1000 });
  });
  it('a reversal pair across two months nets to zero over the file', () => {
    const text = file(
      row({ date: '2026-01-31', type: 'INNSKUDD', amount: '5 000' }),
      row({ date: '2026-02-01', type: 'INNSKUDD', amount: '-5 000' }),
    );
    const tx = parseNordnetExportFiles([{ name: 't.csv', text }]).transactions?.[0];
    expect(tx?.flows.rows.map(r => [r.d, r.k, r.a])).toEqual([['2026-01-31', 'in', 5000], ['2026-02-01', 'in', -5000]]);
    expect(totals(text)).toMatchObject({ deposits: 0 });
  });
});

describe('cancellations count per row', () => {
  const file = (...rows: string[]) => [HEADER.join('\t'), ...rows].join('\n');
  const dep = (cancelled?: string) => row({ date: '2026-01-05', type: 'INNSKUDD', amount: '5 000', cancelled });
  const deposits = (files: string[]) => {
    const tx = parseNordnetExportFiles(files.map((text, i) => ({ name: `t${i}.csv`, text }))).transactions?.[0];
    return tx ? accountTotals(tx.flows).deposits : 0;
  };
  it('two equal deposits on one day, one cancelled, count once', () => {
    expect(deposits([file(dep(), dep('2026-01-06'))])).toBe(5000);
  });
  it('an older file shows it active and a newer file cancelled: zero', () => {
    expect(deposits([file(dep()), file(dep('2026-01-06'))])).toBe(0);
    expect(deposits([file(dep('2026-01-06')), file(dep())])).toBe(0);
  });
  it('the same file twice is unchanged', () => {
    const f = file(dep(), dep(), dep('2026-01-06'));
    expect(deposits([f])).toBe(10000); // three equal rows, one cancelled
    expect(deposits([f, f])).toBe(10000);
  });
});

describe('a transactions file without an account number', () => {
  const noAccount = ['Bokføringsdag;Transaksjonstype;Beløp', '2024-01-02;INNSKUDD;500'].join('\n');
  const code = (fn: () => unknown) => {
    try { fn(); } catch (e) { return e instanceof NordnetCsvError ? e.code : 'other'; }
    return 'none';
  };
  it('is refused with no-account when neither a Portefølje cell nor the file name gives one', () => {
    expect(code(() => parseNordnetExportFiles([{ name: 'transactions.csv', text: noAccount }]))).toBe('no-account');
    expect(code(() => parseNordnetTransactionsCsv(noAccount))).toBe('no-account');
    const emptyCell = ['Bokføringsdag;Portefølje;Transaksjonstype;Beløp', '2024-01-02;;INNSKUDD;500'].join('\n');
    expect(code(() => parseNordnetExportFiles([{ name: 't.csv', text: emptyCell }]))).toBe('no-account');
  });
  it('takes the konto number from the file name', () => {
    const imp = parseNordnetExportFiles([{ name: 'transaksjoner_konto-55512345.csv', text: noAccount }]);
    expect(imp.transactions?.map(t => t.id)).toEqual(['55512345']);
  });
});

describe('final review fixes', () => {
  const r = (d: string, a: number) => ({ d, k: 'in' as const, a, key: `${d}|INNSKUDD|${a}` });

  it('the saving average stops at the last import, not at today', () => {
    // 2 500 a month Jan–May 2026, imported in June; viewed in December.
    const f: AccountFlows = {
      from: '2026-01-05', to: '2026-05-05', asOf: '2026-06-10', cancelled: [],
      rows: ['01', '02', '03', '04', '05'].map(m => r(`2026-${m}-05`, 2500)),
    };
    expect(avgMonthlySaving({ x: f }, ['x'], new Date(2026, 11, 5))).toBe(2500);
  });

  it('the import stamps the day on the flows', () => {
    const tx = { id: 'x', read: 1, ignored: 0, flows: { from: '2026-01-05', to: '2026-01-05', rows: [r('2026-01-05', 1)], cancelled: [] } };
    expect(nextHoldingsFlows({ accounts: [], history: [] }, { transactions: [tx] }, '2026-06-10').flows?.x.asOf).toBe('2026-06-10');
  });

  it('"since" moves forward when old rows are capped away', () => {
    const rows = Array.from({ length: 5001 }, (_, i) => r(`2000-01-01`, i + 1));
    rows[5000] = r('2026-01-01', 1);
    const out = sanitizeFlows({ x: { from: '1999-01-01', to: '2026-01-01', rows, cancelled: [] } });
    expect(out.x.rows).toHaveLength(5000);
    expect(out.x.from).toBe('2000-01-01');
  });
});

describe('the real Nordnet export layout (synthetic values)', () => {
  // Column names and type names as in a real 2026 export; every value here is made up.
  const REAL = HEADER.map(h => (h === 'Verifikasjonsnummer' ? 'Verifikationsnummer' : h));
  const line = (type: string, amount: string, security = '', verif = '', value = '', valueCur = '') => {
    const c = REAL.map(() => '');
    const set = (n: string, v: string) => { c[REAL.indexOf(n)] = v; };
    set('Id', '1'); set('Bokføringsdag', '2026-03-02'); set('Portefølje', '12345678');
    set('Transaksjonstype', type); set('Beløp', amount); set('Verdipapir', security); set('Verifikationsnummer', verif);
    set('Kjøpsverdi', value); c[REAL.indexOf('Kjøpsverdi') + 1] = valueCur;
    return c.join('\t');
  };
  const parse = (...rows: string[]) =>
    parseNordnetExportFiles([{ name: 'transactions-and-notes-export.csv', text: [REAL.join('\t'), ...rows].join('\r\n') }]).transactions![0];

  it('counts deposits, Trustly, internal withdrawals and dividends, and nothing else', () => {
    const tx = parse(
      line('INNSKUDD', '1000'), line('Overføring via Trustly', '500'), line('UTTAK INTERNT', '-200'),
      line('UTBYTTE', '30', 'Fond A'), line('KJØPT', '-900', 'Fond A'), line('SALG', '400', 'Fond A'),
      line('PLATTFORMAVGIFT', '-9'), line('PLATTFORMAVG KORR', '9'), line('TILBAKEBET. FOND AVG', '3', 'Fond A'),
      line('TILBAKEBETALING', '4', 'Fond A'), line('INNLØSN. UTTAK VP', '700', 'Fond B'), line('INNL. VP LIKVID', '700', 'Fond B'),
    );
    expect(accountTotals(tx.flows)).toEqual({ deposits: 1500, withdrawals: 200, dividends: 30 });
    expect(tx.read).toBe(12);
  });

  it('a fund redemption is never a withdrawal', () => {
    expect(classifyTransaction('INNLØSN. UTTAK VP')).toBe('other');
  });

  it('only explicit move types count: a deposit or withdrawal type with a security does not', () => {
    expect(accountTotals(parse(line('INNSKUDD', '5000', 'Fond C')).flows).deposits).toBe(0);
    expect(parse(line('UTTAK INTERNT', '-300', 'Fond C')).flows.rows).toEqual([]);
    expect(parse(line('BYTTE INNLEGG VP', '', 'Fond B', '', '900'), line('FUSJON UTTAK VP', '', 'Fond A', 'V2', '900')).flows.rows).toEqual([]);
  });

  it('securities moved in count as deposits at their value', () => {
    // No cash amount: the Kjøpsverdi the move was booked at, marked as a cost.
    const tx = parse(line('INNLEGG VP', '', 'Fond C', 'V1', '12 000,00', 'NOK'), line('INNSKUDD', '1000', '', 'V2'), line('OVERFØRING INN', '2000', 'Fond D', 'V3'));
    expect(accountTotals(tx.flows)).toEqual({ deposits: 15_000, withdrawals: 0, dividends: 0 });
    expect(depositsUnknown(tx.flows)).toBe(false);
    expect(unknownMoves(tx.flows)).toEqual({ rows: [], more: 0 });
    expect(unknownMoves(tx.flows, true)).toEqual({ rows: [{ d: '2026-03-02', type: 'INNLEGG VP' }], more: 0 });
  });

  it('on an aksjesparekonto a move valued at Kjøpsverdi leaves the deposits unknown', () => {
    const tx = parse(line('INNLEGG VP', '', 'Fond C', 'V1', '12 000,00'));
    expect(depositsUnknown(tx.flows)).toBe(false);
    expect(depositsUnknown(tx.flows, true)).toBe(true);
    expect(netDeposits({ x: tx.flows }, ['x'], new Set(['x']))).toMatchObject({ known: [], unknown: ['x'] });
  });

  it('securities moved out count as withdrawals at their value', () => {
    const tx = parse(line('INNSKUDD', '10000', '', 'V1'), line('UTTAK VP', '', 'Fond C', 'V2', '4 000,00'), line('OVERFØRING UT', '-500', 'Fond C', 'V3'));
    expect(accountTotals(tx.flows)).toMatchObject({ deposits: 10_000, withdrawals: 4_500 });
  });

  it('securities moved with no value make the deposits unknown, but not the dividends or saving', () => {
    for (const tx of [
      parse(line('INNLEGG VP', '', 'Fond C')),
      parse(line('INNLEGG VP', '', 'Fond C', '', '500', 'USD')),
      parse(line('UTTAK VP', '0', 'Fond C')),
    ]) {
      expect(depositsUnknown(tx.flows)).toBe(true);
      expect(unknownMoves(tx.flows).rows).toHaveLength(1);
      expect(netDeposits({ x: tx.flows }, ['x'])).toEqual({ amount: 0, from: null, known: [], unknown: ['x'] });
    }
    const tx = parse(line('INNLEGG VP', '', 'Fond C', 'V1'), line('UTBYTTE', '30', 'Fond A', 'V2'), line('INNSKUDD', '100', '', 'V3'));
    expect(dividendsInYear({ x: tx.flows }, ['x'], 2026)).toBe(30);
    expect(avgMonthlySaving({ x: tx.flows }, ['x'], new Date(2026, 3, 15))).toBe(100);
  });

  it('net deposits sum the known accounts and name the unknown ones', () => {
    const known = parse(line('INNSKUDD', '100'));
    const unknown = parse(line('INNLEGG VP', '', 'Fond C'));
    expect(netDeposits({ k: known.flows, u: unknown.flows }, ['k', 'u'])).toEqual({ amount: 100, from: '2026-03-02', known: ['k'], unknown: ['u'] });
  });

  it('a plain transfer of securities without a Beløp has no direction, so the deposits are unknown', () => {
    const none = parse(line('OVERFØRING', '', 'Fond C', 'V1', '12 000,00'));
    expect(none.flows.rows).toEqual([expect.objectContaining({ a: 0, u: true, s: true })]);
    const out = parse(line('OVERFØRING', '-500', 'Fond C'));
    expect(accountTotals(out.flows)).toMatchObject({ deposits: 0, withdrawals: 500 });
    expect(depositsUnknown(out.flows)).toBe(false);
  });

  it('a reversed securities move takes the deposit back off', () => {
    const tx = parse(line('INNLEGG VP', '5000', 'Fond C', 'V1'), line('INNLEGG VP', '-5000', 'Fond C', 'V2'));
    expect(accountTotals(tx.flows).deposits).toBe(0);
  });

  it('securities moved in are not monthly saving', () => {
    const tx = parse(line('INNSKUDD', '1000', '', 'V1'), line('INNLEGG VP', '', 'Fond C', 'V2', '12 000,00'));
    expect(accountTotals(tx.flows).deposits).toBe(13_000);
    expect(avgMonthlySaving({ x: tx.flows }, ['x'], new Date(2026, 3, 15))).toBe(1000);
    // The markers survive storage.
    expect(sanitizeFlows({ x: tx.flows }).x.rows.filter(r => r.s && r.c)).toHaveLength(1);
  });

  it('an unknown-value row survives storage and merging, and a cancellation clears it', () => {
    const tx = parse(line('INNLEGG VP', '', 'Fond C', 'V1'));
    const stored = sanitizeFlows({ x: tx.flows }).x;
    expect(depositsUnknown(stored)).toBe(true);
    expect(depositsUnknown(mergeAccountFlows(stored, { ...stored, rows: [] }))).toBe(true);
    expect(depositsUnknown(mergeAccountFlows(stored, { ...stored, rows: [], cancelled: [stored.rows[0].key] }))).toBe(false);
    // Only `true` is kept from a stored blob.
    expect(sanitizeFlows({ x: { ...stored, rows: [{ ...stored.rows[0], u: 'yes' }] } }).x.rows[0].u).toBeUndefined();
  });

  it('an ASK with securities moved in without a value, or at cost, has unknown deposits, and the move is named', () => {
    const ask: HoldingsAccount = { id: '12345678', type: 'Aksjesparekonto', target: 'portfolio', holdings: [{ name: 'F', kind: 'fund', value: 5000, cost: 3000 }] };
    for (const tx of [
      parse(line('INNSKUDD', '1000', '', 'V1'), line('INNLEGG VP', '', 'Fond C', 'V2')),
      parse(line('INNSKUDD', '1000', '', 'V1'), line('INNLEGG VP', '', 'Fond C', 'V2', '3 000,00')),
    ]) {
      expect(planHoldingsMerge(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [ask], transactions: [tx] }, '2026-03-02')).toMatchObject({
        unrealizedGain: 2000,
        unknownAsks: [{ id: '12345678', part: 'estimate', moves: [{ d: '2026-03-02', type: 'INNLEGG VP' }], moreMoves: 0 }],
      });
    }
  });

  it('a reversed move valued at Kjøpsverdi takes it back off', () => {
    const tx = parse(line('INNLEGG VP', '', 'Fond C', 'V1', '12 000,00'), line('INNLEGG VP', '', 'Fond C', 'V2', '-12 000,00'));
    expect(accountTotals(tx.flows).deposits).toBe(0);
  });

  it('names the first three moves and counts the rest', () => {
    const tx = parse(...[1, 2, 3, 4, 5].map(i => line('INNLEGG VP', '', 'Fond C', `V${i}`)));
    const m = unknownMoves(tx.flows);
    expect(m.rows).toHaveLength(3);
    expect(m.more).toBe(2);
  });

  it('knownReturn sums the known accounts and lists the others', () => {
    const known = parse(line('INNSKUDD', '100'));
    const cost = parse(line('INNLEGG VP', '', 'Fond C', '', '400'));
    const flows = { k: known.flows, c: cost.flows };
    // A move at cost counts for a plain depot ...
    expect(knownReturn(flows, [{ id: 'k', value: 150, ask: false }, { id: 'c', value: 500, ask: false }]))
      .toEqual({ netDeposits: 500, totalReturn: 150, from: '2026-03-02', unknown: [] });
    // ... but not for an aksjesparekonto.
    expect(knownReturn(flows, [{ id: 'k', value: 150, ask: false }, { id: 'c', value: 500, ask: true }]))
      .toEqual({ netDeposits: 100, totalReturn: 50, from: '2026-03-02', unknown: ['c'] });
    expect(knownReturn(flows, [{ id: 'c', value: 500, ask: true }])).toEqual({ netDeposits: null, totalReturn: null, from: null, unknown: ['c'] });
    expect(knownReturn(flows, [{ id: 'none', value: 1, ask: false }])).toBeNull();
  });

  it('capping keeps a move with no value, within the cap, and drops the oldest other rows', () => {
    const rows = Array.from({ length: 5001 }, (_, i) => ({ d: `2025-01-${String(1 + (i % 28)).padStart(2, '0')}`, k: 'in' as const, a: 1, key: `2025-01-01|INNSKUDD|${i}` }));
    rows[0] = { d: '2000-01-01', k: 'in' as const, a: 0, key: '2000-01-01|INNLEGG VP|', u: true, s: true } as typeof rows[0];
    rows[1] = { d: '2000-01-02', k: 'in' as const, a: 500, key: '2000-01-02|INNLEGG VP||NO1|', c: true, s: true } as typeof rows[0];
    const out = sanitizeFlows({ x: { from: '2000-01-01', to: '2025-01-28', rows, cancelled: [] } }).x;
    expect(out.rows).toHaveLength(5000);
    expect(depositsUnknown(out)).toBe(true);
    expect(unknownMoves(out).rows).toEqual([{ d: '2000-01-01', type: 'INNLEGG VP' }]);
    // A cost-valued move is not kept past the cap; the period moves forward instead.
    expect(out.rows.some(r => r.c)).toBe(false);
    expect(out.from > '2000-01-02').toBe(true);
  });

  it('when moves with no value fill the whole cap, the period starts at its end', () => {
    const rows = Array.from({ length: 5001 }, (_, i) => ({ d: '2025-01-01', k: 'in' as const, a: 0, key: `2025-01-01|INNLEGG VP|${i}`, u: true, s: true }));
    rows.push({ d: '2024-06-01', k: 'in' as const, a: 100, key: '2024-06-01|INNSKUDD|cash' } as typeof rows[0]);
    const out = sanitizeFlows({ x: { from: '2024-01-01', to: '2025-01-28', rows, cancelled: [] } }).x;
    expect(out.rows.some(r => !r.u)).toBe(false);
    expect(out.from).toBe('2025-01-28');
  });

  it('cost-valued moves that cancel out do not leave the deposits unknown', () => {
    const tx = parse(line('INNLEGG VP', '', 'Fond C', 'V1', '12 000,00'), line('INNLEGG VP', '', 'Fond C', 'V2', '-12 000,00'));
    expect(depositsUnknown(tx.flows, true)).toBe(false);
    expect(unknownMoves(tx.flows, true)).toEqual({ rows: [], more: 0 });
    const open = parse(line('INNLEGG VP', '', 'Fond C', 'V1', '12 000,00'), line('INNLEGG VP', '', 'Fond C', 'V2', '-5 000,00'));
    expect(depositsUnknown(open.flows, true)).toBe(true);
  });

  it('the real spelling Verifikationsnummer is part of the match key', () => {
    const tx = parse(line('INNSKUDD', '100', '', 'V1'), line('INNSKUDD', '100', '', 'V2'));
    expect(accountTotals(tx.flows).deposits).toBe(200);
  });
});
