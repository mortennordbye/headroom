import { describe, it, expect } from 'vitest';
import { runInNewContext, Script } from 'node:vm';
import { createHash } from 'node:crypto';
import {
  accountLabel, allocationByKind, defaultTarget, EMPTY_HOLDINGS, heldGainFrom, holdingsFor, nextHoldingsAfterImport, nextHoldingsFlows, nextHoldingsState, planHoldingsImport, planHoldingsMerge,
  estimateHoldings, returnSinceStart, sanitizeHoldings, sanitizeHoldingsAccount, withKnownAccounts, yearlyFundFee,
  type Holding, type HoldingsAccount, type HoldingsImport, type HoldingsState,
} from './model';
import {
  accountIdFromFileName, decodeCsvBytes, NordnetCsvError, parseNordnetCsvFiles, parseNordnetHoldingsCsv, parseNordnetNumber,
} from './nordnetCsv';
import { BOOKMARK_VERSION, buildNordnetBookmarklet, decodeNordnetLinkPayload, parseNordnetLinkPayload } from './nordnetLink';
import { translations } from '../../i18n/translations';

const STOCK_CSV = [
  'Navn\tValuta\tAntall\tGAV\tI dag %\tSiste kurs\tBelåningsverdi\tVerdi\tVerdi NOK\tAvkast. %\tAvkast. NOK\tISIN\tMarket',
  'Norsk aksje\tNOK\t270\t106,67\t0\t130,00\t91,00\t35 100,00\t35 100,00\t21,88\t6 300,00\tNO0000000001\tOslo Børs',
].join('\r\n');

const FUND_CSV = [
  'Navn\tValuta\tAntall\tKostpris\t1 dag %\tNAV\tBelåningsverdi\tKjøpsverdi NOK\tVerdi NOK\tAvkast. %\tAvkast. NOK',
  'Globalt indeksfond\tNOK\t612,4\t209,73\t0,1\t277,01\t0\t128 440,00\t169 640,00\t32,08\t41 200,00',
  'Teknologifond\tNOK\t81,9\t644,57\t−0,4\t857,14\t0\t52 790,00\t70 200,00\t32,98\t17 410,00',
].join('\r\n');

const utf16le = (s: string) => {
  const out = new Uint8Array(2 + s.length * 2);
  out[0] = 0xff; out[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[2 + i * 2] = c & 0xff; out[3 + i * 2] = c >> 8; }
  return out;
};

describe('parseNordnetNumber', () => {
  it('reads comma decimals, space and nbsp thousands, and the minus sign', () => {
    expect(parseNordnetNumber('1 234,56')).toBe(1234.56);
    expect(parseNordnetNumber('1 234 567,5')).toBe(1234567.5);
    expect(parseNordnetNumber('−12,3')).toBe(-12.3);
    expect(parseNordnetNumber('-0,5')).toBe(-0.5);
  });
  it('returns undefined for empty and garbage', () => {
    expect(parseNordnetNumber('')).toBeUndefined();
    expect(parseNordnetNumber('-')).toBeUndefined();
    expect(parseNordnetNumber('abc')).toBeUndefined();
    expect(parseNordnetNumber(undefined)).toBeUndefined();
  });
});

describe('decodeCsvBytes', () => {
  it('decodes UTF-16 LE with BOM (the Nordnet export) and UTF-8', () => {
    expect(decodeCsvBytes(utf16le('Navn\tBelåning'))).toBe('Navn\tBelåning');
    expect(decodeCsvBytes(new TextEncoder().encode('﻿Navn'))).toBe('Navn');
  });
});

describe('parseNordnetHoldingsCsv', () => {
  it('reads the stock layout: cost is value minus return', () => {
    const [h] = parseNordnetHoldingsCsv(STOCK_CSV);
    expect(h).toMatchObject({
      name: 'Norsk aksje', kind: 'stock', value: 35100, cost: 28800, quantity: 270,
      avgPrice: 106.67, lastPrice: 130, currency: 'NOK', isin: 'NO0000000001', market: 'Oslo Børs',
    });
  });
  it('reads the fund layout: cost is Kjøpsverdi NOK, last price is NAV', () => {
    const rows = parseNordnetHoldingsCsv(FUND_CSV);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ name: 'Globalt indeksfond', kind: 'fund', value: 169640, cost: 128440, lastPrice: 277.01, avgPrice: 209.73 });
  });
  it('rejects a file that is not a holdings export', () => {
    expect(() => parseNordnetHoldingsCsv('Id\tBokføringsdag\tBeløp\n1\t2026-01-01\t5')).toThrow(NordnetCsvError);
    expect(() => parseNordnetHoldingsCsv('')).toThrow(NordnetCsvError);
  });
  it('skips rows without a name or value, and an extra empty column', () => {
    const csv = FUND_CSV + '\r\n\t\t\t\t\t\t\t\t\t\t\t\n' + 'Uten verdi\tNOK\t1\t1\t0\t1\t0\t1\t\t0\t0';
    expect(parseNordnetHoldingsCsv(csv)).toHaveLength(2);
  });
});

describe('parseNordnetCsvFiles', () => {
  it('merges the stock and fund file of one account by the number in the file name', () => {
    expect(accountIdFromFileName('aksjelister_konto-12345678_2026-12-05.csv')).toBe('12345678');
    const imp = parseNordnetCsvFiles([
      { name: 'aksjelister_konto-111_2026-12-05.csv', text: STOCK_CSV },
      { name: 'fondslister_konto-111_2026-12-05.csv', text: FUND_CSV },
      { name: 'fondslister_konto-222_2026-12-05.csv', text: FUND_CSV },
    ]);
    expect(imp.accounts.map(a => [a.id, a.holdings.length, a.target])).toEqual([['111', 3, 'portfolio'], ['222', 2, 'portfolio']]);
  });
});

describe('defaultTarget', () => {
  it('maps Nordnet account types', () => {
    expect(defaultTarget('Aksjesparekonto')).toBe('portfolio');
    expect(defaultTarget('Investeringskonto Zero')).toBe('portfolio');
    expect(defaultTarget('Pensjonskapitalbevis')).toBe('pkb');
    expect(defaultTarget('IPS')).toBe('ips');
    expect(defaultTarget('Egen pensjonskonto')).toBe('otp');
  });
  it('knows an EPK by its name, since Nordnet types it Pensjonskapitalbevis', () => {
    expect(defaultTarget('Pensjonskapitalbevis', 'EPK Aktiv')).toBe('otp');
    expect(defaultTarget('Pensjonskapitalbevis', 'epk passiv')).toBe('otp');
    expect(defaultTarget('Pensjonskapitalbevis', 'PKB')).toBe('pkb');
    expect(defaultTarget('Aksjesparekonto', 'Depot')).toBe('portfolio');
    expect(defaultTarget('Aksjesparekonto', 'Sparing ved siden av EPK')).toBe('portfolio');
    expect(defaultTarget('', 'Sparing ved siden av EPK')).toBe('portfolio');
  });
});

describe('gain on an aksjesparekonto', () => {
  const fund = (value: number, cost: number) => ({ name: 'F', kind: 'fund' as const, value, cost });
  // Value 292 000, cost 262 000 after a fund switch inside the account.
  const ask: HoldingsAccount = { id: 'ask', type: 'Aksjesparekonto', target: 'portfolio', holdings: [fund(200_000, 180_000), fund(92_000, 82_000)] };
  const depot: HoldingsAccount = { id: 'dep', type: 'Aksje- og fondskonto', target: 'portfolio', holdings: [fund(50_000, 40_000)] };
  const flows = (asOf: string, to = '2026-12-01', fileFrom = '2021-01-04') => ({ ask: {
    from: '2021-01-04', to, asOf, fileFrom, cancelled: [],
    rows: [
      { d: '2021-01-04', k: 'in' as const, a: 200_000, key: 'a' },
      { d: '2024-03-01', k: 'in' as const, a: 40_000, key: 'b' },
      { d: '2025-06-01', k: 'out' as const, a: 15_000, key: 'c' },
      { d: '2025-06-10', k: 'div' as const, a: 3_000, key: 'd' },
    ],
  } });

  it('is value minus net deposits, not value minus cost', () => {
    expect(planHoldingsImport([ask], flows('2026-12-05'), '2026-12-05')).toEqual({
      portfolio: 292_000, unrealizedGain: 67_000, askDeposits: 225_000, askPeriod: { from: '2021-01-04', to: '2026-12-01' },
    });
  });
  it('is unknown without transactions, with transactions imported on an earlier day, or with a gap between files', () => {
    // A new import of the full transactions fixes it, so no estimate is written.
    const unknown = { portfolio: 292_000, gainUnknown: true, unknownAsks: [{ id: 'ask', part: 'unknown', moves: [], moreMoves: 0 }] };
    expect(planHoldingsImport([ask], {}, '2026-12-05')).toEqual(unknown);
    // A deposit after 1 Dec would count as gain.
    expect(planHoldingsImport([ask], flows('2026-12-01'), '2026-12-05')).toEqual(unknown);
    // Today's file starts in November; the stored rows before it may have a gap.
    expect(planHoldingsImport([ask], flows('2026-12-05', '2026-12-01', '2026-11-05'), '2026-12-05')).toEqual(unknown);
    // Stored before fileFrom existed.
    const old = flows('2026-12-05');
    delete (old.ask as { fileFrom?: string }).fileFrom;
    expect(planHoldingsImport([ask], old, '2026-12-05')).toEqual(unknown);
  });
  it('a full export imported today counts, even when the last booking is years old', () => {
    expect(planHoldingsImport([ask], flows('2026-12-05', '2025-06-10'), '2026-12-05'))
      .toMatchObject({ unrealizedGain: 67_000, askPeriod: { from: '2021-01-04', to: '2025-06-10' } });
  });
  it('a short file merged onto an old one leaves a gap and is not trusted', () => {
    const june = { from: '2021-01-04', to: '2026-06-30', cancelled: [], rows: [{ d: '2021-01-04', k: 'in' as const, a: 200_000, key: 'a' }] };
    const nov = { from: '2026-11-05', to: '2026-12-04', cancelled: [], rows: [{ d: '2026-11-05', k: 'in' as const, a: 2_500, key: 'n' }] };
    let st = nextHoldingsFlows(EMPTY_HOLDINGS, { transactions: [{ id: 'ask', read: 1, ignored: 0, flows: june }] }, '2026-06-30');
    st = nextHoldingsFlows(st, { transactions: [{ id: 'ask', read: 1, ignored: 0, flows: nov }] }, '2026-12-05');
    expect(st.flows!.ask).toMatchObject({ from: '2021-01-04', asOf: '2026-12-05', fileFrom: '2026-11-05' });
    expect(planHoldingsImport([ask], st.flows, '2026-12-05')).toMatchObject({ gainUnknown: true, unknownAsks: [{ id: 'ask', part: 'unknown' }] });
    // The full export again today closes the gap.
    st = nextHoldingsFlows(st, { transactions: [{ id: 'ask', read: 2, ignored: 0, flows: { ...june, to: '2026-12-04', rows: [...june.rows, ...nov.rows] } }] }, '2026-12-05');
    expect(planHoldingsImport([ask], st.flows, '2026-12-05')).toMatchObject({ askDeposits: 202_500 });
  });
  it('with two aksjesparekontoer the period shows the weakest coverage', () => {
    const ask2: HoldingsAccount = { ...ask, id: 'ask2', holdings: [fund(10_000, 10_000)] };
    const f = { ...flows('2026-12-05'), ask2: { ...flows('2026-12-05').ask, from: '2026-11-01', fileFrom: '2026-11-01', to: '2026-12-03' } };
    expect(planHoldingsImport([ask, ask2], f, '2026-12-05')).toMatchObject({ askPeriod: { from: '2026-11-01', to: '2026-12-01' } });
  });
  it('never takes the net deposits below 0', () => {
    const f = flows('2026-12-05');
    f.ask.rows.push({ d: '2026-11-20', k: 'out' as const, a: 300_000, key: 'e' });
    expect(planHoldingsImport([ask], f, '2026-12-05')).toMatchObject({ unrealizedGain: 292_000, askDeposits: 0 });
  });
  it('adds value minus cost for other accounts', () => {
    expect(planHoldingsImport([ask, depot], flows('2026-12-05'), '2026-12-05'))
      .toMatchObject({ portfolio: 342_000, unrealizedGain: 77_000, askDeposits: 225_000 });
    expect(planHoldingsImport([depot])).toEqual({ portfolio: 50_000, unrealizedGain: 10_000 });
  });
  it('counts the transactions that come in the same import', () => {
    const imp: HoldingsImport = {
      provider: 'nordnet', accounts: [ask],
      transactions: [{ id: 'ask', read: 4, ignored: 0, flows: flows('2026-12-05').ask }],
    };
    expect(planHoldingsMerge(EMPTY_HOLDINGS, imp, '2026-12-05')).toMatchObject({ unrealizedGain: 67_000, askDeposits: 225_000 });
  });
  it('an unknown gain keeps the figure and the marker of the last import that wrote it', () => {
    const first = nextHoldingsState(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [depot] }, '2026-11-05');
    const next = nextHoldingsState(first, { provider: 'nordnet', accounts: [depot, ask] }, '2026-12-05');
    expect(next.applied).toEqual({ portfolio: 342_000, unrealizedGain: 10_000, gainByAccount: { dep: { gain: 10_000, at: '2026-11-05' } } });
    expect(next.appliedAt).toEqual({ portfolio: '2026-12-05', unrealizedGain: '2026-11-05' });
  });
  describe('a securities move without its deposit (no new import can fix it)', () => {
    // Full, current transactions, but one INNLEGG VP has no value.
    const moved = () => ({ ask: {
      from: '2021-01-04', to: '2026-12-01', asOf: '2026-12-05', fileFrom: '2021-01-04', cancelled: [],
      rows: [
        { d: '2021-01-04', k: 'in' as const, a: 200_000, key: '2021-01-04|INNSKUDD|200000||V1' },
        { d: '2023-01-05', k: 'in' as const, a: 0, key: '2023-01-05|INNLEGG VP||NO1|V2', s: true as const, u: true as const },
      ],
    } });
    it('uses value minus cost as a marked estimate, and updates the rest', () => {
      expect(planHoldingsImport([ask, depot], moved(), '2026-12-05')).toEqual({
        portfolio: 342_000, unrealizedGain: 30_000 + 10_000,
        unknownAsks: [{ id: 'ask', part: 'estimate', moves: [{ d: '2023-01-05', type: 'INNLEGG VP' }], moreMoves: 0 }],
      });
      // The estimate is not stored as a part: the next import works it out again.
      const next = nextHoldingsAfterImport(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [ask, depot], transactions: [{ id: 'ask', read: 2, ignored: 0, flows: moved().ask }] }, '2026-12-05');
      expect(next.applied?.gainByAccount).toEqual({ dep: { gain: 10_000, at: '2026-12-05' } });
    });
    it('without a cost basis leaves the whole gain as it is, never a total without the ASK', () => {
      const bare: HoldingsAccount = { ...ask, holdings: [fund(292_000, 292_000)] };
      expect(planHoldingsImport([bare, depot], moved(), '2026-12-05')).toEqual({
        portfolio: 342_000, gainUnknown: true,
        unknownAsks: [{ id: 'ask', part: 'unknown', moves: [{ d: '2023-01-05', type: 'INNLEGG VP' }], moreMoves: 0 }],
      });
      // A holding with its average price has a cost basis even when cost equals value.
      expect(planHoldingsImport([{ ...bare, holdings: [{ ...fund(292_000, 292_000), avgPrice: 10 }] }], moved(), '2026-12-05'))
        .toMatchObject({ unrealizedGain: 0, unknownAsks: [{ part: 'estimate' }] });
    });
  });
});

describe('an aksjesparekonto with unknown deposits does not freeze the rest of the gain', () => {
  const fund = (value: number, cost: number) => ({ name: 'F', kind: 'fund' as const, value, cost });
  const ask = (value: number, id = 'ask'): HoldingsAccount => ({ id, type: 'Aksjesparekonto', target: 'portfolio', holdings: [fund(value, 262_000)] });
  const depot = (value: number): HoldingsAccount => ({ id: 'dep', type: 'Aksje- og fondskonto', target: 'portfolio', holdings: [fund(value, 40_000)] });
  const askFlows = { from: '2021-01-04', to: '2026-11-01', cancelled: [], rows: [{ d: '2021-01-04', k: 'in' as const, a: 225_000, key: 'a' }] };
  // Both accounts and the full ASK transactions, imported on 5 Nov: ASK 67 000 + depot 10 000.
  const first = nextHoldingsAfterImport(EMPTY_HOLDINGS, {
    provider: 'nordnet', accounts: [ask(292_000), depot(50_000)], transactions: [{ id: 'ask', read: 1, ignored: 0, flows: askFlows }],
  }, '2026-11-05');

  it('stores the gain per account with its day', () => {
    expect(first.applied).toMatchObject({
      unrealizedGain: 77_000,
      gainByAccount: { ask: { gain: 67_000, at: '2026-11-05' }, dep: { gain: 10_000, at: '2026-11-05' } },
    });
  });
  it('a depot-only import a month later updates the depot part and holds the ASK part', () => {
    const imp: HoldingsImport = { provider: 'nordnet', accounts: [depot(60_000)] };
    expect(planHoldingsMerge(first, imp, '2026-12-05')).toEqual({
      portfolio: 352_000, unrealizedGain: 87_000, gainKeptFrom: '2026-11-05',
      unknownAsks: [{ id: 'ask', part: 'held', at: '2026-11-05', moves: [], moreMoves: 0 }],
    });
    const next = nextHoldingsState(first, imp, '2026-12-05');
    expect(next.applied?.gainByAccount).toEqual({ ask: { gain: 67_000, at: '2026-11-05' }, dep: { gain: 20_000, at: '2026-12-05' } });
    expect(next.appliedAt?.unrealizedGain).toBe('2026-12-05');
  });
  it('a monthly saver with holdings-only imports keeps the held ASK gain: new money is not gain', () => {
    // 5 000 a month put in, so the value grows by that without any gain.
    let st = first;
    for (const [i, day] of ['2026-12-05', '2027-01-05', '2027-02-05'].entries()) {
      const imp: HoldingsImport = { provider: 'nordnet', accounts: [ask(292_000 + 5_000 * (i + 1)), depot(50_000)] };
      expect(planHoldingsMerge(st, imp, day)).toMatchObject({ unrealizedGain: 77_000, gainKeptFrom: '2026-11-05' });
      st = nextHoldingsState(st, imp, day);
    }
    expect(st.applied?.gainByAccount?.ask).toEqual({ gain: 67_000, at: '2026-11-05' });
  });
  it('securities moved in without a value do not raise the gain', () => {
    const moved = { d: '2026-12-01', k: 'in' as const, a: 0, key: 'm', s: true as const, u: true as const };
    const imp: HoldingsImport = {
      provider: 'nordnet', accounts: [ask(392_000), depot(50_000)],
      transactions: [{ id: 'ask', read: 2, ignored: 0, flows: { ...askFlows, to: '2026-12-01', rows: [...askFlows.rows, moved] } }],
    };
    expect(planHoldingsMerge(first, imp, '2026-12-05')).toMatchObject({ unrealizedGain: 77_000, gainKeptFrom: '2026-11-05' });
  });
  it('with two held ASK parts the note shows the oldest day', () => {
    const prev: HoldingsState = {
      provider: 'nordnet', importedAt: '2026-11-01', history: [], accounts: [ask(100, 'a1'), ask(100, 'a2')],
      applied: { unrealizedGain: 0, gainByAccount: { a1: { gain: 10, at: '2026-11-01' }, a2: { gain: 20, at: '2026-10-01' } } },
    };
    expect(planHoldingsMerge(prev, { provider: 'nordnet', accounts: [ask(150, 'a1')] }, '2026-12-05'))
      .toMatchObject({ unrealizedGain: 30, gainKeptFrom: '2026-10-01' });
  });
  it('a new ASK with no stored part and no transactions leaves the whole gain as it is', () => {
    expect(planHoldingsMerge(first, { provider: 'nordnet', accounts: [ask(292_000, 'ask2'), depot(60_000)] }, '2026-12-05')).toMatchObject({
      gainUnknown: true, unknownAsks: [{ id: 'ask', part: 'held' }, { id: 'ask2', part: 'unknown' }],
    });
  });
  it('a blob from before the parts were stored: a holdings-only import leaves the gain as it was', () => {
    const old = { ...first, applied: { portfolio: 342_000, unrealizedGain: 77_000 } };
    const imp: HoldingsImport = { provider: 'nordnet', accounts: [depot(60_000)] };
    expect(planHoldingsMerge(old, imp, '2026-12-05')).toMatchObject({ gainUnknown: true, unknownAsks: [{ id: 'ask', part: 'unknown', moves: [], moreMoves: 0 }] });
    expect(nextHoldingsState(old, imp, '2026-12-05').applied?.unrealizedGain).toBe(77_000);
  });
  it('another provider never reuses the parts, and its import drops them', () => {
    const other = { ...first, provider: 'other' };
    expect(planHoldingsMerge(other, { provider: 'nordnet', accounts: [ask(292_000), depot(60_000)] }, '2026-12-05'))
      .toMatchObject({ gainUnknown: true, unknownAsks: [{ id: 'ask', part: 'unknown', moves: [], moreMoves: 0 }] });
    expect(nextHoldingsState(other, { provider: 'nordnet', accounts: [ask(292_000)] }, '2026-12-05').applied?.gainByAccount).toBeUndefined();
    expect(nextHoldingsState(other, { provider: 'nordnet', accounts: [depot(60_000)] }, '2026-12-05').applied?.gainByAccount)
      .toEqual({ dep: { gain: 20_000, at: '2026-12-05' } });
  });
  it('the gain is the sum of the rounded parts', () => {
    const imp: HoldingsImport = { provider: 'nordnet', accounts: [acc('a', 'portfolio', [[100.4, 100]]), acc('b', 'portfolio', [[100.4, 100]])] };
    const next = nextHoldingsState(EMPTY_HOLDINGS, imp, '2026-12-05');
    const parts = Object.values(next.applied!.gainByAccount!).reduce((s, p) => s + p.gain, 0);
    expect(next.applied!.unrealizedGain).toBe(0);
    expect(parts).toBe(0);
  });
  it('heldGainFrom gives the oldest held day, for the source badge', () => {
    const next = nextHoldingsState(first, { provider: 'nordnet', accounts: [depot(60_000)] }, '2026-12-05');
    expect(heldGainFrom(next)).toBe('2026-11-05');
    expect(heldGainFrom(first)).toBeUndefined();
    expect(heldGainFrom(EMPTY_HOLDINGS)).toBeUndefined();
  });
  it('sanitizes the stored parts', () => {
    const s = sanitizeHoldings({ accounts: [], history: [], applied: { unrealizedGain: 5, gainByAccount: {
      a: { gain: 3, at: '2026-12-05' }, c: { gain: Infinity, at: '2026-12-05' }, d: { gain: 1, at: 'bad' }, e: 4, '': { gain: 1, at: '2026-12-05' },
    } } });
    expect(s.applied).toEqual({ unrealizedGain: 5, gainByAccount: { a: { gain: 3, at: '2026-12-05' } } });
    expect(sanitizeHoldings({ accounts: [], history: [], applied: { gainByAccount: [1] } }).applied).toEqual({});
  });
});

const acc = (id: string, target: HoldingsAccount['target'], values: [number, number][]): HoldingsAccount =>
  ({ id, type: '', target, holdings: values.map(([value, cost]) => ({ name: id, kind: 'fund', value, cost })) });

describe('planHoldingsImport', () => {
  it('sums value and gain per target and leaves absent targets out', () => {
    const plan = planHoldingsImport([
      acc('ask', 'portfolio', [[169640, 128440], [70200, 52790]]),
      acc('zero', 'portfolio', []),
      acc('pkb1', 'pkb', [[41800, 30000]]),
      acc('pkb2', 'pkb', [[32500, 25000]]),
      acc('x', 'skip', [[999, 1]]),
    ]);
    expect(plan).toEqual({ portfolio: 239840, unrealizedGain: 58610, pkb: 74300 });
  });
  it('an import with only pension accounts does not touch the portfolio', () => {
    expect(planHoldingsImport([acc('pkb', 'pkb', [[100, 90]])])).toEqual({ pkb: 100 });
  });
  it('rounds to whole kroner and a loss gives a negative gain', () => {
    expect(planHoldingsImport([acc('a', 'portfolio', [[100.4, 120.6]])])).toEqual({ portfolio: 100, unrealizedGain: -20 });
  });
});

describe('nextHoldingsState', () => {
  const imp = (v: number): HoldingsImport => ({ provider: 'nordnet', accounts: [acc('ask', 'portfolio', [[v, 100]]), acc('empty', 'portfolio', [])] });
  it('replaces accounts, drops empty ones, and writes one history point per day', () => {
    let s = nextHoldingsState({ accounts: [], history: [] }, imp(150), '2026-11-05');
    s = nextHoldingsState(s, imp(160), '2026-12-05');
    s = nextHoldingsState(s, imp(170), '2026-12-05');
    expect(s.accounts.map(a => a.id)).toEqual(['ask']);
    expect(s.history).toEqual([{ date: '2026-11-05', value: 150, cost: 100 }, { date: '2026-12-05', value: 170, cost: 100 }]);
    expect(s.importedAt).toBe('2026-12-05');
    expect(s.applied).toEqual({ portfolio: 170, unrealizedGain: 70, gainByAccount: { ask: { gain: 70, at: '2026-12-05' } } });
  });
});

describe('sanitizeHoldings', () => {
  it('repairs a hostile blob', () => {
    const s = sanitizeHoldings({
      provider: 'nordnet', importedAt: 'yesterday',
      accounts: [{ id: '', holdings: [] }, { id: 'a', target: 'evil', holdings: [{ name: 1, value: 'x' }, { name: 'ok', kind: 'nope', value: 5, cost: NaN }] }],
      history: [{ date: '2026-12-05', value: 5 }, { date: 'bad', value: 1 }, null],
      applied: { portfolio: Infinity, pkb: 3 },
    });
    expect(s.importedAt).toBeUndefined();
    expect(s.accounts).toEqual([{ id: 'a', type: '', target: 'portfolio', holdings: [{ name: 'ok', kind: 'other', value: 5, cost: 5 }] }]);
    expect(s.history).toEqual([{ date: '2026-12-05', value: 5, cost: 5 }]);
    expect(s.applied).toEqual({ pkb: 3 });
    expect(sanitizeHoldings(null)).toEqual({ accounts: [], history: [] });
  });

  it('keeps valid per-figure dates and drops hostile ones', () => {
    const s = sanitizeHoldings({
      accounts: [], history: [],
      appliedAt: { portfolio: '2026-12-05', pkb: 'yesterday', ips: 5, otp: null, unrealizedGain: '2026-12-05', evil: '2026-01-01' },
    });
    expect(s.appliedAt).toEqual({ portfolio: '2026-12-05', unrealizedGain: '2026-12-05' });
    expect(sanitizeHoldings({ accounts: [], history: [], appliedAt: 'x' }).appliedAt).toBeUndefined();
    expect(sanitizeHoldings({ accounts: [], history: [], appliedAt: { pkb: 'bad' } }).appliedAt).toBeUndefined();
  });

  it('reads an old blob without appliedAt', () => {
    const s = sanitizeHoldings({ provider: 'nordnet', importedAt: '2026-11-01', accounts: [], history: [], applied: { pkb: 3 } });
    expect(s.applied).toEqual({ pkb: 3 });
    expect(s.appliedAt).toBeUndefined();
    expect(s.importedAt).toBe('2026-11-01');
  });
});

describe('fees and allocation', () => {
  const hs = [
    { name: 'a', kind: 'fund' as const, value: 1000, cost: 1, feePct: 0.2 },
    { name: 'b', kind: 'fund' as const, value: 1000, cost: 1, feePct: 1 },
    { name: 'c', kind: 'stock' as const, value: 500, cost: 1 },
    { name: '', kind: 'cash' as const, value: 0, cost: 0 },
  ];
  it('computes the yearly fund fee', () => {
    const fee = yearlyFundFee(hs)!;
    expect(fee.kr).toBeCloseTo(12);
    expect(fee.avgPct).toBeCloseTo(0.6);
    expect(yearlyFundFee([hs[2]])).toBeNull();
  });
  it('splits by kind, largest first, and drops zero', () => {
    expect(allocationByKind(hs)).toEqual([{ kind: 'fund', value: 2000, share: 0.8 }, { kind: 'stock', value: 500, share: 0.2 }]);
  });
});

describe('Nordnet bookmark payload', () => {
  const payload = {
    v: 1, src: 'nordnet', acc: [
      { id: 111, type: 'Aksjesparekonto', cash: 17540, pos: [
        { n: 'Globalt indeksfond', i: 'NO123', g: 'FND', c: 'NOK', q: 612.4, p: 277.01, a: 209.73, v: 169640, k: 128440, f: 0.2 },
        { n: 'Norsk aksje', g: 'EQ', v: 35100, k: 28800 },
      ] },
      { id: '222', type: 'Pensjonskapitalbevis', cash: 0, pos: [{ n: 'Kombifond', g: 'FND', v: 41800, k: 30000 }] },
      { id: '333', type: 'Investeringskonto Zero', cash: 0, pos: [] },
    ],
  };
  it('maps accounts, kinds, cash and default targets', () => {
    const imp = parseNordnetLinkPayload(payload) as HoldingsImport;
    expect(imp.accounts.map(a => [a.id, a.target, a.holdings.length])).toEqual([['111', 'portfolio', 3], ['222', 'pkb', 1], ['333', 'portfolio', 0]]);
    expect(imp.accounts[0].holdings[0]).toMatchObject({ kind: 'fund', feePct: 0.2, quantity: 612.4, avgPrice: 209.73, lastPrice: 277.01 });
    expect(imp.accounts[0].holdings[1]).toMatchObject({ kind: 'stock', value: 35100, cost: 28800 });
    expect(imp.accounts[0].holdings[2]).toEqual({ name: '', kind: 'cash', value: 17540, cost: 17540 });
    // An aksjesparekonto without transactions: the gain is unknown, not value minus cost.
    expect(planHoldingsImport(imp.accounts)).toMatchObject({ portfolio: 222280, gainUnknown: true, pkb: 41800, unknownAsks: [{ id: '111', part: 'unknown' }] });
  });
  it('reads the account name, labels the account with it and sends an EPK to OTP', () => {
    const imp = parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc: [
      { id: '1', type: 'Pensjonskapitalbevis', name: 'EPK Aktiv', cash: 6800, pos: [] },
      { id: '2', type: 'Pensjonskapitalbevis', name: 'PKB', pos: [{ n: 'F', g: 'FND', v: 10, k: 5 }] },
      { id: '3', type: 'Pensjonskapitalbevis', pos: [] },
    ] }) as HoldingsImport;
    expect(imp.accounts.map(a => [a.name, a.target])).toEqual([['EPK Aktiv', 'otp'], ['PKB', 'pkb'], [undefined, 'pkb']]);
    expect(accountLabel(imp.accounts[0], 'Konto {id}')).toBe('EPK Aktiv');
    expect(accountLabel(imp.accounts[2], 'Konto {id}')).toBe('Pensjonskapitalbevis');
  });
  it('estimates value at the latest price only when the price is newer and in the same currency', () => {
    const h = (patch: Partial<Holding>): Holding => ({ name: 'F', kind: 'fund', isin: 'NO0000000001', currency: 'NOK', value: 1000, cost: 800, lastPrice: 100, quantity: 10, ...patch });
    const acc = (holdings: Holding[]): HoldingsAccount => ({ id: '1', type: 'Aksjesparekonto', target: 'portfolio', holdings });
    const q = (price: number, at = '2026-12-06T15:00:00.000Z', currency = 'NOK') => ({ NO0000000001: { price, currency, at } });
    const one = (holding: Holding, quotes: ReturnType<typeof q>, imported = '2026-12-05') => {
      const e = estimateHoldings([acc([holding])], quotes, imported);
      return { h: e.accounts[0].holdings[0], priced: e.priced.size, at: e.at };
    };
    expect(one(h({}), q(110))).toMatchObject({ h: { value: 1100, cost: 800, lastPrice: 110, quantity: 10 }, priced: 1, at: '2026-12-06T15:00:00.000Z' });
    // A foreign fund: the import's currency rate carries over (value in NOK, price in USD).
    expect(one(h({ currency: 'USD', value: 10_500, lastPrice: 105 }), q(110, undefined, 'USD')).h.value).toBe(11_000);
    expect(one(h({}), q(110, undefined, 'USD')).priced).toBe(0);
    expect(one(h({}), q(110, '2026-12-04T15:00:00.000Z')).priced).toBe(0);
    expect(one(h({}), q(100, '2026-12-05T15:00:00.000Z')).priced).toBe(0);
    expect(one(h({}), q(101, '2026-12-05T15:00:00.000Z')).h.value).toBeCloseTo(1010);
    for (const patch of [{ isin: undefined }, { lastPrice: undefined }, { lastPrice: 0 }, { currency: undefined }, { kind: 'cash' as const }]) {
      expect(one(h(patch), q(110)).priced).toBe(0);
    }
    expect(estimateHoldings([acc([h({})])], q(110), undefined).priced.size).toBe(0);
    expect(one(h({}), q(Number.NaN)).priced).toBe(0);
    expect(estimateHoldings([acc([h({})])], {}, '2026-12-05')).toMatchObject({ priced: new Set(), at: null });
  });
  it('labels a share account by its type, since Nordnet names it after the owner', () => {
    expect(accountLabel({ id: '1', type: 'Aksjesparekonto', name: 'OLA NORDMANN' }, 'Konto {id}')).toBe('Aksjesparekonto');
    expect(accountLabel({ id: '1', type: 'Pensjonskapitalbevis', name: 'PKB' }, 'Konto {id}')).toBe('PKB');
    expect(accountLabel({ id: '1', type: '', name: 'Min konto' }, 'Konto {id}')).toBe('Min konto');
    expect(accountLabel({ id: '12345', type: '' }, 'Konto {id}')).toBe('Konto …2345');
  });
  it('return since start needs the deposits of every portfolio account that holds something', () => {
    const f = (value: number, cost: number) => ({ name: 'F', kind: 'fund' as const, value, cost });
    const ask: HoldingsAccount = { id: '1', type: 'Aksjesparekonto', target: 'portfolio', netDeposits: 225_000, holdings: [f(285_000, 223_000)] };
    const empty: HoldingsAccount = { id: '2', type: 'Investeringskonto Zero', target: 'portfolio', holdings: [] };
    const pkb: HoldingsAccount = { id: '3', type: 'Pensjonskapitalbevis', target: 'pkb', holdings: [f(76_000, 55_000)] };
    expect(returnSinceStart([ask, empty, pkb])).toBe(60_000);
    expect(returnSinceStart([{ ...ask, netDeposits: -10 }])).toBe(285_000);
    expect(returnSinceStart([ask, { ...empty, holdings: [f(50_000, 40_000)] }])).toBeNull();
    expect(returnSinceStart([pkb])).toBeNull();
  });
  it('a CSV import keeps the stored account name', () => {
    const stored = nextHoldingsState(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [{ id: '1', type: 'Pensjonskapitalbevis', name: 'EPK Aktiv', target: 'otp', holdings: [] }] }, '2026-12-01');
    const csv = withKnownAccounts({ provider: 'nordnet', accounts: [{ id: '1', type: '', target: 'portfolio', holdings: [] }] }, { ...stored, accounts: [{ id: '1', type: 'Pensjonskapitalbevis', name: 'EPK Aktiv', target: 'otp', holdings: [] }] });
    expect(csv.accounts[0]).toMatchObject({ name: 'EPK Aktiv', target: 'otp', type: 'Pensjonskapitalbevis' });
  });
  it('takes an aksjesparekonto\'s gain from the net deposits the bookmark sends', () => {
    const imp = parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc: [
      { id: '1', type: 'Aksjesparekonto', dep: 225_000, pos: [{ n: 'F', g: 'FND', v: 292_000, k: 262_000 }] },
      { id: '2', type: 'Aksje- og fondskonto', dep: 1, pos: [{ n: 'G', g: 'FND', v: 50_000, k: 40_000 }] },
    ] }) as HoldingsImport;
    expect(imp.accounts[0].netDeposits).toBe(225_000);
    // No transactions and no date needed; the depot keeps value minus cost.
    expect(planHoldingsImport(imp.accounts)).toEqual({ portfolio: 342_000, unrealizedGain: 77_000, askDeposits: 225_000 });
    // Withdrawals above the deposits floor the basis at 0.
    expect(planHoldingsImport([{ ...imp.accounts[0], netDeposits: -30_000 }])).toMatchObject({ unrealizedGain: 292_000, askDeposits: 0 });
  });
  it('a bookmark without the deposits, or with a bad one, falls back to the transactions', () => {
    const imp = parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc: [
      { id: '1', type: 'Aksjesparekonto', dep: 'x', pos: [{ n: 'F', g: 'FND', v: 292_000, k: 262_000 }] },
    ] }) as HoldingsImport;
    expect(imp.accounts[0].netDeposits).toBeUndefined();
    expect(planHoldingsImport(imp.accounts)).toMatchObject({ gainUnknown: true, unknownAsks: [{ id: '1', part: 'unknown' }] });
  });
  it('a CSV re-import of the account drops the deposits sent with the older holdings', () => {
    const stored = nextHoldingsState(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [
      { id: '1', type: 'Aksjesparekonto', target: 'portfolio', netDeposits: 225_000, holdings: [{ name: 'F', kind: 'fund', value: 292_000, cost: 262_000 }] },
    ] }, '2026-12-01');
    expect(stored.accounts[0].netDeposits).toBe(225_000);
    const csv = withKnownAccounts({ provider: 'nordnet', accounts: [{ id: '1', type: '', target: 'portfolio', holdings: [{ name: 'F', kind: 'fund', value: 300_000, cost: 262_000 }] }] }, stored);
    expect(csv.accounts[0].netDeposits).toBeUndefined();
  });
  it('the bookmark reads the deposits only for an aksjesparekonto and never stops on them', () => {
    const src = decodeURIComponent(buildNordnetBookmarklet('https://h.example/assets', { notNordnet: 'a', failed: 'b', changed: 'c' }).slice('javascript:'.length));
    expect(src).toContain("a.type!=='Aksjesparekonto'");
    expect(src).toContain('/nnxapi/authorization/v1/tokens');
    expect(src).toMatch(/catch\{return\}/);
    expect(() => new Script(src)).not.toThrow();
  });
  it('round-trips through the base64 fragment, including non-ASCII names', () => {
    const p = { v: 1, src: 'nordnet', acc: [{ id: '1', type: 'Aksjesparekonto', pos: [{ n: 'Næringsbygg ÆØÅ', g: 'EQ', v: 10, k: 5 }] }] };
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(p))));
    expect((decodeNordnetLinkPayload(encoded) as HoldingsImport).accounts[0].holdings[0].name).toBe('Næringsbygg ÆØÅ');
  });
  it('rejects anything else', () => {
    expect(decodeNordnetLinkPayload('not base64 !!')).toBeNull();
    expect(parseNordnetLinkPayload({ v: 2, src: 'nordnet', acc: [] })).toBeNull();
    expect(parseNordnetLinkPayload({ v: 1, src: 'other', acc: [] })).toBeNull();
    expect(parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc: [] })).toBeNull();
  });
  it('builds a javascript: URL that targets the given Headroom address', () => {
    const url = buildNordnetBookmarklet('https://h.example/assets', { notNordnet: 'Åpne Nordnet', failed: 'Feil', changed: 'Endret' });
    expect(url).toMatch(/^javascript:\(async/);
    const src = decodeURIComponent(url.slice('javascript:'.length));
    expect(src).toContain('"https://h.example/assets"');
    expect(src).toContain('#holdings-import=');
    expect(() => new Script(src)).not.toThrow();
  });
});

describe('a Nordnet change fails loudly', () => {
  const link = (acc: unknown) => parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc });
  it('a position without a numeric value fails the whole link', () => {
    expect(link([{ id: '1', type: 'ASK', pos: [{ n: 'A', v: 10 }, { n: 'B' }] }])).toBe('changed');
    expect(link([{ id: '1', type: 'ASK', pos: [{ n: 'A', v: '10' }] }])).toBe('changed');
    expect(link([{ id: '1', type: 'ASK', pos: [null] }])).toBe('changed');
    expect(link([{ id: '1', type: 'ASK', pos: { n: 'A', v: 10 } }])).toBe('changed');
    expect(link([{ id: '1', type: 'ASK' }])).toBe('changed');
  });
  it('an account with no positions is still fine', () => {
    expect((link([{ id: '1', type: 'ASK', cash: 5, pos: [] }]) as HoldingsImport).accounts[0].holdings).toEqual([{ name: '', kind: 'cash', value: 5, cost: 5 }]);
  });
  it('garbage that is not a payload stays unreadable', () => {
    expect(parseNordnetLinkPayload(null)).toBeNull();
    expect(parseNordnetLinkPayload('x')).toBeNull();
    expect(parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc: 'x' })).toBeNull();
    expect(parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc: [null, 3] })).toBeNull();
    expect(decodeNordnetLinkPayload(btoa('{"v":1,'))).toBeNull();
  });

  // Run the real bookmark script against fake Nordnet answers.
  const run = async (answers: Record<string, unknown>) => {
    const alerts: string[] = [];
    const location = { hostname: 'www.nordnet.no', href: '' };
    const fetch = (u: string) => {
      const body = answers[u.replace('/api/2/', '')];
      return Promise.resolve(body === undefined ? { status: 204, ok: true } : { status: 200, ok: true, json: () => Promise.resolve(body) });
    };
    const src = decodeURIComponent(buildNordnetBookmarklet('https://h.example/assets', { notNordnet: 'n', failed: 'f', changed: 'CHANGED' }).replace(/^javascript:/, ''));
    await runInNewContext(src, { location, fetch, alert: (m: string) => alerts.push(m), window: { open: () => null }, btoa });
    return { alerts, href: location.href };
  };
  const pos = { instrument: { name: 'F', instrument_group_type: 'FND' }, qty: 2, market_value_acc: { value: 100 }, acq_price_acc: { value: 40 } };

  it('sends the import when the shape is as expected', async () => {
    const r = await run({ accounts: [{ accid: 1, accno: 9, type: 'ASK' }], 'accounts/1/positions': [pos], 'accounts/1/info': [{ account_sum: { value: 3 } }] });
    expect(r.alerts).toEqual([]);
    const imp = decodeNordnetLinkPayload(r.href.split('#holdings-import=')[1]) as HoldingsImport;
    expect(imp.accounts[0].holdings.map(h => h.value)).toEqual([100, 3]);
  });
  it.each([
    ['accounts is not an array', { accounts: { accid: 1 } }],
    ['an account has no accid', { accounts: [{ id: 1 }] }],
    ['an account has no accno', { accounts: [{ accid: 1, type: 'ASK' }], 'accounts/1/positions': [pos], 'accounts/1/info': [{}] }],
    ['positions is not an array', { accounts: [{ accid: 1, accno: 9 }], 'accounts/1/positions': { items: [pos] } }],
    ['a position has no numeric value', { accounts: [{ accid: 1, accno: 9 }], 'accounts/1/positions': [{ ...pos, market_value_acc: { amount: 100 } }] }],
  ])('alerts the changed message when %s', async (_, answers) => {
    const r = await run(answers);
    expect(r.alerts).toEqual(['CHANGED']);
    expect(r.href).toBe('');
  });
  it('opens Headroom (not the changed message) when the user has no accounts', async () => {
    const r = await run({ accounts: [] });
    expect(r.alerts).toEqual([]);
    expect(decodeNordnetLinkPayload(r.href.split('#holdings-import=')[1])).toBeNull(); // Headroom shows the link error
  });
  it('sends its version, and an old bookmark reads as version 0', () => {
    const src = decodeURIComponent(buildNordnetBookmarklet('https://h.example/assets', { notNordnet: 'a', failed: 'b', changed: 'c' }).slice('javascript:'.length));
    expect(src).toContain(`bv:${BOOKMARK_VERSION}`);
    const acc = [{ id: '1', type: 'Aksjesparekonto', pos: [{ n: 'F', g: 'FND', v: 10, k: 5 }] }];
    expect((parseNordnetLinkPayload({ v: 1, bv: BOOKMARK_VERSION, src: 'nordnet', acc }) as HoldingsImport).bookmarkVersion).toBe(BOOKMARK_VERSION);
    expect((parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc }) as HoldingsImport).bookmarkVersion).toBe(0);
    expect((parseNordnetLinkPayload({ v: 1, bv: 'x', src: 'nordnet', acc }) as HoldingsImport).bookmarkVersion).toBe(0);
  });
  // If this fails, the bookmark's code changed: raise BOOKMARK_VERSION and add
  // the new fingerprint as a new line. Never change an existing line (the test
  // can't see that; review must): bookmarks made before would get no warning.
  it('has a new version for every change to the bookmark code', () => {
    const FINGERPRINTS: Record<number, string> = {
      2: 'a4214b9bba7c46ab',
    };
    // One line per version from 2 (the first with a number) up to the current one.
    expect(Object.keys(FINGERPRINTS).map(Number)).toEqual(Array.from({ length: BOOKMARK_VERSION - 1 }, (_, i) => i + 2));
    const src = buildNordnetBookmarklet('https://h.example/assets', { notNordnet: 'a', failed: 'b', changed: 'c' });
    expect(createHash('sha256').update(src).digest('hex').slice(0, 16)).toBe(FINGERPRINTS[BOOKMARK_VERSION]);
  });
  // Browsers take far longer javascript: bookmarks; this only catches runaway growth.
  it('stays short enough to drag to the bookmarks bar', () => {
    expect(buildNordnetBookmarklet('https://headroom.example.com/assets', translations.nb.holdings.bookmarklet).length).toBeLessThan(3500);
  });
});

import { changeSinceLastImport, shareOf } from './model';

describe('shareOf and changeSinceLastImport', () => {
  it('computes shares and drops non-positive values', () => {
    expect(shareOf([{ value: 1 }, { value: 3 }, { value: 0 }, { value: NaN }])).toEqual([{ value: 3, share: 0.75 }, { value: 1, share: 0.25 }]);
    expect(shareOf([])).toEqual([]);
  });
  it('gives the change between the last two imports', () => {
    expect(changeSinceLastImport([{ date: '2026-11-05', value: 100, cost: 1 }])).toBeNull();
    expect(changeSinceLastImport([
      { date: '2026-10-05', value: 90, cost: 1 }, { date: '2026-11-05', value: 100, cost: 1 }, { date: '2026-12-05', value: 107, cost: 1 },
    ])).toEqual({ delta: 7, from: '2026-11-05', to: '2026-12-05' });
  });
});

import { returnPct } from './model';

describe('returnPct', () => {
  it('is the gain over what was paid, cash left out', () => {
    expect(returnPct([
      { name: 'a', kind: 'fund', value: 150, cost: 100 },
      { name: '', kind: 'cash', value: 1000, cost: 1000 },
    ])).toBe(50);
    expect(returnPct([{ name: '', kind: 'cash', value: 5, cost: 5 }])).toBeNull();
  });
});

describe('imports merge by account', () => {
  const fund = (value: number, cost = value) => ({ name: 'F', kind: 'fund' as const, value, cost });
  const full: HoldingsImport = { provider: 'nordnet', accounts: [
    { id: '1', type: 'ASK', target: 'portfolio', holdings: [fund(100, 80)] },
    { id: '2', type: 'Investeringskonto', target: 'portfolio', holdings: [fund(50, 50)] },
    { id: '3', type: 'Pensjonskapitalbevis', target: 'pkb', holdings: [fund(30)] },
  ] };
  const base = nextHoldingsState(EMPTY_HOLDINGS, full, '2026-12-01');

  it('one account by CSV keeps the others in the portfolio total', () => {
    const one: HoldingsImport = { provider: 'nordnet', accounts: [{ id: '1', type: '', target: 'portfolio', holdings: [fund(120, 80)] }] };
    expect(planHoldingsMerge(base, one)).toEqual({ portfolio: 170, unrealizedGain: 40 });
    const next = nextHoldingsState(base, one, '2026-12-05');
    expect(next.accounts.map(a => a.id).sort()).toEqual(['1', '2', '3']);
    expect(next.history.at(-1)).toEqual({ date: '2026-12-05', value: 170, cost: 130 });
    expect(next.applied).toEqual({ portfolio: 170, unrealizedGain: 40, pkb: 30, gainByAccount: { 1: { gain: 40, at: '2026-12-05' }, 2: { gain: 0, at: '2026-12-05' } } });
  });

  it('a pension-only import leaves the portfolio, its history point and its marker alone', () => {
    const pkb: HoldingsImport = { provider: 'nordnet', accounts: [{ id: '3', type: '', target: 'pkb', holdings: [fund(35)] }] };
    expect(planHoldingsMerge(base, pkb)).toEqual({ pkb: 35 });
    const next = nextHoldingsState(base, pkb, '2026-12-01');
    expect(next.history).toEqual(base.history);
    expect(next.applied?.portfolio).toBe(150);
    expect(holdingsFor(next, 'portfolio')).toHaveLength(2);
  });

  it('a portfolio-only import after a full import keeps the PKB date', () => {
    const one: HoldingsImport = { provider: 'nordnet', accounts: [{ id: '1', type: '', target: 'portfolio', holdings: [fund(120, 80)] }] };
    expect(base.appliedAt).toEqual({ portfolio: '2026-12-01', unrealizedGain: '2026-12-01', pkb: '2026-12-01' });
    const next = nextHoldingsState(base, one, '2026-12-05');
    expect(next.importedAt).toBe('2026-12-05');
    expect(next.appliedAt).toEqual({ portfolio: '2026-12-05', unrealizedGain: '2026-12-05', pkb: '2026-12-01' });
  });

  it('an old blob without appliedAt gives its figures the old import date on the next import', () => {
    const old = { ...base, appliedAt: undefined };
    const one: HoldingsImport = { provider: 'nordnet', accounts: [{ id: '1', type: '', target: 'portfolio', holdings: [fund(120, 80)] }] };
    const next = nextHoldingsState(sanitizeHoldings(old), one, '2026-12-05');
    expect(next.appliedAt).toEqual({ portfolio: '2026-12-05', unrealizedGain: '2026-12-05', pkb: '2026-12-01' });
  });

  it('a skipped account is removed and its old target recomputed', () => {
    const skip: HoldingsImport = { provider: 'nordnet', accounts: [{ id: '2', type: 'Investeringskonto', target: 'skip', holdings: [fund(50)] }] };
    expect(planHoldingsMerge(base, skip)).toEqual({ portfolio: 100, unrealizedGain: 20 });
    expect(nextHoldingsState(base, skip, '2026-12-05').accounts.map(a => a.id)).toEqual(['1', '3']);
  });

  it('a CSV account gets the stored type and target', () => {
    const csv: HoldingsImport = { provider: 'nordnet', accounts: [{ id: '3', type: '', target: 'portfolio', holdings: [fund(35)] }] };
    expect(withKnownAccounts(csv, base).accounts[0]).toMatchObject({ type: 'Pensjonskapitalbevis', target: 'pkb' });
  });
});

describe('hostile amounts', () => {
  it('drops values that would sum to Infinity and fees outside 0–100', () => {
    const acc = sanitizeHoldingsAccount({ id: '1', target: 'portfolio', holdings: [
      { name: 'x', kind: 'fund', value: 1e308, cost: 1 },
      { name: 'y', kind: 'fund', value: 10, cost: 1e308, feePct: 1e9 },
    ] });
    expect(acc?.holdings).toEqual([{ name: 'y', kind: 'fund', value: 10, cost: 10 }]);
  });
});

describe('duplicate CSV files', () => {
  it('count each position once', () => {
    const text = 'Navn\tValuta\tAntall\tGAV\tSiste kurs\tVerdi NOK\tAvkast. NOK\tISIN\r\nA\tNOK\t1\t1\t1\t100\t10\tNO1\r\n';
    const imp = parseNordnetCsvFiles([
      { name: 'aksjelister_konto-9_2026-12-05.csv', text },
      { name: 'aksjelister_konto-9_2026-12-05 (1).csv', text },
    ]);
    expect(imp.accounts[0].holdings).toHaveLength(1);
  });
});

describe('bookmark popup fallback', () => {
  it('opens in the same tab when the popup is blocked', () => {
    const src = decodeURIComponent(buildNordnetBookmarklet('https://h.example/assets', { notNordnet: 'a', failed: 'b', changed: 'c' }).slice('javascript:'.length));
    expect(src).toContain("if(!window.open(u,'_blank'))location.href=u");
  });
});

describe('a target with no account left goes to 0', () => {
  const fund = (value: number) => ({ name: 'F', kind: 'fund' as const, value, cost: value });
  const base = nextHoldingsState(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [
    { id: '1', type: 'ASK', target: 'portfolio', holdings: [fund(100)] },
    { id: '2', type: 'PKB', target: 'pkb', holdings: [fund(50)] },
  ] }, '2026-12-01');

  it('moving the PKB account to the portfolio clears the PKB figure', () => {
    expect(planHoldingsMerge(base, { provider: 'nordnet', accounts: [{ id: '2', type: 'PKB', target: 'portfolio', holdings: [fund(50)] }] }))
      .toEqual({ portfolio: 150, unrealizedGain: 0, pkb: 0 });
  });

  it('skipping or emptying the only portfolio account clears the portfolio', () => {
    const plan = { portfolio: 0, unrealizedGain: 0 };
    expect(planHoldingsMerge(base, { provider: 'nordnet', accounts: [{ id: '1', type: 'ASK', target: 'skip', holdings: [fund(100)] }] })).toEqual(plan);
    expect(planHoldingsMerge(base, { provider: 'nordnet', accounts: [{ id: '1', type: 'ASK', target: 'portfolio', holdings: [] }] })).toEqual(plan);
  });
});

describe('stored dates must be real days', () => {
  it('drops an impossible date instead of crashing the page later', () => {
    const out = sanitizeHoldings({ importedAt: '2026-13-45', accounts: [], history: [{ date: '2026-02-30', value: 1, cost: 1 }, { date: '2026-02-28', value: 2, cost: 2 }] });
    expect(out.importedAt).toBeUndefined();
    expect(out.history.map(p => p.date)).toEqual(['2026-02-28']);
  });
});

describe('the link payload is never cut', () => {
  it('fails instead of dropping accounts or positions over the limit', () => {
    const pos = Array.from({ length: 2001 }, () => ({ n: 'F', g: 'FND', v: 1, k: 1 }));
    expect(parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc: [{ id: 1, type: 'ASK', cash: 0, pos }] })).toBeNull();
    const acc = Array.from({ length: 201 }, (_, i) => ({ id: i, type: 'ASK', cash: 0, pos: [] }));
    expect(parseNordnetLinkPayload({ v: 1, src: 'nordnet', acc })).toBeNull();
  });
});
