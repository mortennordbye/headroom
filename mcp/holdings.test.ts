import { describe, it, expect } from 'vitest';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture, topLevelKeys } from './fixture';
import {
  applyPreparedImport, holdingsImportPreview, holdingsView, MAX_IMPORT_BYTES, osloDay, prepareHoldingsImport, type CsvFile,
  type HoldingsImportArgs,
} from './holdings';
import { nextHoldingsAfterImport, planHoldingsMerge, sanitizeHoldings, withKnownAccounts } from '../src/lib/holdings/model';
import { parseNordnetExportFiles } from '../src/lib/holdings/nordnetTransactions';

// Made-up exports in Nordnet's layout (from the parser's own test fixtures):
// tab-separated, decimal comma, space thousands. No real data.
const STOCK_CSV = [
  'Navn\tValuta\tAntall\tGAV\tI dag %\tSiste kurs\tBelåningsverdi\tVerdi\tVerdi NOK\tAvkast. %\tAvkast. NOK\tISIN\tMarket',
  'Norsk aksje\tNOK\t270\t106,67\t0\t130,00\t91,00\t35 100,00\t35 100,00\t21,88\t6 300,00\tNO0000000001\tOslo Børs',
].join('\r\n');
const FUND_CSV = [
  'Navn\tValuta\tAntall\tKostpris\t1 dag %\tNAV\tBelåningsverdi\tKjøpsverdi NOK\tVerdi NOK\tAvkast. %\tAvkast. NOK',
  'Globalt indeksfond\tNOK\t612,4\t209,73\t0,1\t277,01\t0\t128 440,00\t169 640,00\t32,08\t41 200,00',
  'Teknologifond\tNOK\t81,9\t644,57\t−0,4\t857,14\t0\t52 790,00\t70 200,00\t32,98\t17 410,00',
].join('\r\n');
const TX_HEADER = 'Id\tBokføringsdag\tPortefølje\tTransaksjonstype\tVerdipapir\tISIN\tBeløp\tValuta\tMakuleringsdato';
const tx = (rows: string[]) => [TX_HEADER, ...rows].join('\r\n');

const DATE = '2026-08-15';
const STOCKS: CsvFile = { fileName: 'aksjelister_konto-11112222_2026-08-15.csv', text: STOCK_CSV };
const FUNDS: CsvFile = { fileName: 'fondslister_konto-11112222_2026-08-15.csv', text: FUND_CSV };
const VALUE = 35100 + 169640 + 70200;
const COST = (35100 - 6300) + 128440 + 52790;

/** Prepare and apply on the blob, as the tool does. */
function importInto(blob: ExportPayload, args: HoldingsImportArgs, date = DATE) {
  const { prev, imp, plan } = prepareHoldingsImport(blob, args, date);
  return applyPreparedImport(blob, prev, imp, plan, date);
}

describe('import_data action holdings: what the app writes', () => {
  it('a new account goes to the portfolio; only holdings, assets and the confirmed month change', () => {
    const before = fullFixture();
    const b = fullFixture();
    const changes = importInto(b, { files: [STOCKS, FUNDS] });
    expect(b.assets.portfolio).toBe(VALUE);
    expect(b.assets.unrealizedGain).toBe(VALUE - COST);
    expect(b.holdings).toMatchObject({ provider: 'nordnet', importedAt: DATE, history: [{ date: DATE, value: VALUE, cost: COST }] });
    expect(b.holdings!.accounts).toHaveLength(1);
    expect(b.holdings!.accounts[0]).toMatchObject({ id: '11112222', target: 'portfolio' });
    expect(changes.map((c) => c.field)).toEqual(expect.arrayContaining(['holdings.accounts', 'assets.portfolio', 'assets.unrealizedGain']));
    // A fresh reading: the figure counts as confirmed in the month of the import.
    expect(b.touched).toEqual({ ...before.touched, 'assets.portfolio': DATE.slice(0, 7) });
    for (const key of topLevelKeys()) {
      if (key === 'holdings' || key === 'assets') continue;
      expect(b[key as keyof ExportPayload], key).toEqual(before[key as keyof ExportPayload]);
    }
    expect({ ...b.assets, portfolio: 0, unrealizedGain: 0 }).toEqual({ ...before.assets, portfolio: 0, unrealizedGain: 0 });
  });

  it('gives the same result as the app path (parse, withKnownAccounts, plan, next)', () => {
    const b = fullFixture();
    importInto(b, { files: [STOCKS, FUNDS] });
    const raw = parseNordnetExportFiles([STOCKS, FUNDS].map((f) => ({ name: f.fileName, text: f.text })));
    const imp = withKnownAccounts(raw, sanitizeHoldings(undefined));
    expect(b.holdings).toEqual(nextHoldingsAfterImport(sanitizeHoldings(undefined), imp, DATE));
    expect(b.assets.portfolio).toBe(planHoldingsMerge(sanitizeHoldings(undefined), imp, DATE).portfolio);
  });

  it('a leading BOM in the text is read as the app reads the decoded file', () => {
    const b = fullFixture();
    importInto(b, { files: [{ ...FUNDS, text: `\uFEFF${FUND_CSV}` }] });
    expect(b.assets.portfolio).toBe(169640 + 70200);
  });

  it('the same files again change nothing', () => {
    const b = fullFixture();
    importInto(b, { files: [STOCKS, FUNDS] });
    const once = structuredClone(b);
    expect(importInto(b, { files: [STOCKS, FUNDS] })).toEqual([]);
    expect(b).toEqual(once);
  });

  it('a fund-only re-import keeps the stored stocks of that account', () => {
    const b = fullFixture();
    importInto(b, { files: [STOCKS, FUNDS] });
    const lower = { ...FUNDS, text: FUND_CSV.replace('169 640,00', '160 000,00') };
    importInto(b, { files: [lower] }, '2026-08-20');
    expect(b.holdings!.accounts[0].holdings.map((h) => h.name).sort()).toEqual(['Globalt indeksfond', 'Norsk aksje', 'Teknologifond']);
    expect(b.assets.portfolio).toBe(VALUE - 9640);
    expect(b.holdings!.history.map((p) => p.date)).toEqual([DATE, '2026-08-20']);
  });

  it('a target sends the value to the pension and leaves the portfolio alone; a known account keeps it', () => {
    const b = fullFixture();
    importInto(b, { files: [FUNDS], targets: { '11112222': 'pkb' } });
    expect(b.pension!.pkbBalance).toBe(169640 + 70200);
    expect(b.assets).toEqual(fullFixture().assets);
    importInto(b, { files: [{ ...FUNDS, text: FUND_CSV.replace('70 200,00', '80 200,00') }] }, '2026-08-20');
    expect(b.pension!.pkbBalance).toBe(169640 + 80200);
    expect(b.holdings!.accounts[0].target).toBe('pkb');
  });

  it('skip on the only account in the import with nothing stored is refused: nothing to import', () => {
    expect(() => importInto(fullFixture(), { files: [FUNDS], targets: { '11112222': 'skip' } })).toThrow(/nothing to import/);
  });
});

describe('import_data action holdings: an aksjesparekonto and its transactions', () => {
  /** A blob with the account stored as an aksjesparekonto (the type comes from an earlier bookmark import). */
  function askBlob(): ExportPayload {
    const b = fullFixture();
    b.holdings = {
      provider: 'nordnet', importedAt: '2026-07-01', history: [],
      accounts: [{ id: '11112222', type: 'Aksjesparekonto', target: 'portfolio', holdings: [{ name: 'Gammelt fond', kind: 'fund', value: 1000, cost: 1000 }] }],
    };
    return b;
  }
  const TX = { fileName: 'transactions_konto-11112222.csv', text: tx([
    '1\t2020-01-10\t11112222\tINNSKUDD\t\t\t200 000,00\tNOK\t',
    '2\t2021-03-02\t11112222\tUTTAK INTERNET\t\t\t-20 000,00\tNOK\t',
    '3\t2022-05-03\t11112222\tUTBYTTE\tNorsk aksje\tNO0000000001\t500,00\tNOK\t',
    '4\t2022-06-01\t11112222\tINNSKUDD\t\t\t99 999,00\tNOK\t2022-06-02',
  ]) };

  it('deposits typed in earlier are dropped when the import knows them, and the diff says so', () => {
    const typed = (day: string) => { const b = askBlob(); Object.assign(b.assets, { portfolioDeposits: 400000, portfolioDepositsAsOf: day }); return b; };
    // The file has a booking of that day, so it knows the day.
    const today = { ...TX, text: `${TX.text}\r\n9\t${DATE}\t11112222\tINNSKUDD\t\t\t1 000,00\tNOK\t` };
    const b = typed(DATE);
    const changes = importInto(b, { files: [FUNDS, today] });
    expect(changes).toContainEqual({ field: 'assets.portfolioDeposits', before: 400000, after: null });
    expect('portfolioDeposits' in b.assets).toBe(false);
    const older = typed('2026-08-14');
    importInto(older, { files: [FUNDS, today] });
    expect('portfolioDeposits' in older.assets).toBe(false);
    // The file's last booking is before the typed-in day.
    const newer = typed(DATE);
    importInto(newer, { files: [FUNDS, TX] });
    expect(newer.assets.portfolioDeposits).toBe(400000);
  });

  it('without transactions the gain stays as it is, and the preview says how to fix it', () => {
    const b = askBlob();
    const { prev, imp, plan } = prepareHoldingsImport(b, { files: [FUNDS] }, DATE);
    expect(plan.gainUnknown).toBe(true);
    expect(plan.unknownAsks).toEqual([{ id: '11112222', part: 'unknown', moves: [], moreMoves: 0 }]);
    const preview = holdingsImportPreview(b, prev, imp, plan, DATE);
    const gain = preview.changes.find((c) => c.figure === 'assets.unrealizedGain')!;
    expect(gain).toMatchObject({ to: null });
    expect(gain.note).toMatch(/whole gain stays as it is.*transactions CSV/);
    applyPreparedImport(b, prev, imp, plan, DATE);
    expect(b.assets.unrealizedGain).toBe(fullFixture().assets.unrealizedGain);
  });

  it('a securities move as the cause is named, not a request for the CSV again', () => {
    const b = askBlob();
    const moved = { fileName: 'transactions_konto-11112222.csv', text: tx([
      '1\t2020-01-10\t11112222\tINNSKUDD\t\t\t200 000,00\tNOK\t',
      ...[2, 3, 4, 5].map((i) => `${i}\t2023-01-0${i}\t11112222\tINNLEGG VP\tFond\tNO000000000${i}\t\tNOK\t`),
    ]) };
    const { prev, imp, plan } = prepareHoldingsImport(b, { files: [FUNDS, moved] }, DATE);
    const preview = holdingsImportPreview(b, prev, imp, plan, DATE);
    const note = preview.changes.find((c) => c.figure === 'assets.unrealizedGain')!.note!;
    expect(note).toContain('INNLEGG VP 2023-01-02, INNLEGG VP 2023-01-03, INNLEGG VP 2023-01-04 and 1 more');
    expect(note).not.toMatch(/transactions CSV/);
    expect(preview.transactions[0]).toMatchObject({ unknownRows: [{ date: '2023-01-02' }, { date: '2023-01-03' }, { date: '2023-01-04' }], moreUnknownRows: 1 });
  });

  it('with transactions in the same import the gain is value minus net deposits', () => {
    const b = askBlob();
    importInto(b, { files: [STOCKS, FUNDS, TX] });
    expect(b.assets.portfolio).toBe(VALUE);
    expect(b.assets.unrealizedGain).toBe(VALUE - 180000);
    expect(b.holdings!.flows!['11112222']).toMatchObject({ from: '2020-01-10', to: '2022-06-01', asOf: DATE });
  });

  it('answers a waiting gain review only when the gain is known for every account', () => {
    const waiting = () => { const b = askBlob(); Object.assign(b.assets, { gainReviewMonth: '2026-08', gainReviewAmount: 5000 }); return b; };
    const known = waiting();
    expect(importInto(known, { files: [STOCKS, FUNDS, TX] })).toContainEqual({ field: 'assets.gainReviewMonth', before: '2026-08', after: null });
    expect(known.assets).not.toHaveProperty('gainReviewMonth');
    expect(known.assets).not.toHaveProperty('gainReviewAmount');
    // An account stored before and not in the files: its figures are old.
    const partial = waiting();
    importInto(partial, { files: [STOCKS, FUNDS, TX] });
    Object.assign(partial.assets, { gainReviewMonth: '2026-08', gainReviewAmount: 5000 });
    partial.holdings!.accounts.push({ id: '99998888', type: 'Aksje- og fondskonto', target: 'portfolio', holdings: [{ name: 'Fond', kind: 'fund', value: 100, cost: 50 }] });
    importInto(partial, { files: [STOCKS, FUNDS, TX] });
    expect(partial.assets).toMatchObject({ gainReviewMonth: '2026-08', gainReviewAmount: 5000 });
    const unknown = waiting();
    importInto(unknown, { files: [FUNDS] });
    expect(unknown.assets).toMatchObject({ gainReviewMonth: '2026-08', gainReviewAmount: 5000 });
  });

  it('securities moved in without a value: net deposits unknown, dividends still shown', () => {
    const b = askBlob();
    const moved = { fileName: 'transactions_konto-11112222.csv', text: tx([
      '1\t2020-01-10\t11112222\tINNSKUDD\t\t\t200 000,00\tNOK\t',
      '2\t2022-05-03\t11112222\tUTBYTTE\tNorsk aksje\tNO0000000001\t500,00\tNOK\t',
      '3\t2023-01-05\t11112222\tINNLEGG VP\tFond\tNO0000000002\t\tNOK\t',
    ]) };
    const { prev, imp, plan } = prepareHoldingsImport(b, { files: [moved] }, DATE);
    expect(holdingsImportPreview(b, prev, imp, plan, DATE).transactions[0])
      .toMatchObject({ netDeposits: null, unknownRows: [{ date: '2023-01-05', type: 'INNLEGG VP' }], moreUnknownRows: 0 });
    const changes = importInto(b, { files: [moved] });
    expect(changes.find((c) => c.field === 'holdings.flows')?.after).toMatchObject({ 11112222: { depositsUnknown: true } });
    const view = holdingsView(b, new Date('2026-08-16T12:00:00Z'))!;
    expect(view.flows).toEqual([expect.objectContaining({ netDeposits: null })]);
    expect(view.portfolioFlows).toMatchObject({
      netDeposits: null, totalReturn: null, dividendsThisYear: 0, since: null,
      depositsUnknownAccounts: [{ id: '11112222', label: expect.any(String) }],
    });
  });

  it('a transactions-only import stores the flows and changes no figure; overlapping files count once', () => {
    const b = askBlob();
    importInto(b, { files: [TX] });
    importInto(b, { files: [TX] }, '2026-08-16');
    expect(b.assets).toEqual(fullFixture().assets);
    const view = holdingsView(b, new Date('2026-08-16T12:00:00Z'))!;
    expect(view.flows).toEqual([expect.objectContaining({ accountId: '11112222', deposits: 200000, withdrawals: 20000, netDeposits: 180000, dividends: 500 })]);
    expect(view.portfolioFlows).toMatchObject({ netDeposits: 180000, since: '2020-01-10', totalReturn: 1000 - 180000 });
    expect(view.accounts[0]).toMatchObject({ isAksjesparekonto: true, netDepositsFromProvider: null });
  });
});

describe('import_data action holdings: refused input', () => {
  const refuse = (files: CsvFile[], re: RegExp) => expect(() => prepareHoldingsImport(fullFixture(), { files }, DATE)).toThrow(re);

  it('a file that is not a Nordnet export', () => {
    refuse([{ fileName: 'bank_konto-1.csv', text: 'Dato;Forklaring;Beløp\n2026-01-01;Kaffe;-45' }], /bank_konto-1\.csv is not a Nordnet/);
    refuse([{ fileName: 'x_konto-1.xlsx', text: 'PK\u0003\u0004binary' }], /is not a Nordnet/);
  });
  it('a holdings file without an account number in its name', () => {
    refuse([{ fileName: 'fondslister.csv', text: FUND_CSV }], /fondslister\.csv has no account number/);
  });
  it('an amount that does not parse', () => {
    refuse([{ ...FUNDS, text: FUND_CSV.replace('169 640,00', '169x640') }], /does not read as a number/);
  });
  it('an empty file', () => {
    refuse([{ ...FUNDS, text: '\n\n' }], /is empty/);
  });
  it('more than the size cap together', () => {
    const half = { ...FUNDS, text: 'x'.repeat(MAX_IMPORT_BYTES / 2 + 1) };
    refuse([half, half], /the limit is/);
  });
  it('a target for an account not in the files', () => {
    expect(() => prepareHoldingsImport(fullFixture(), { files: [FUNDS], targets: { '999': 'ips' } }, DATE)).toThrow(/no account "999"/);
  });
});

describe('holdingsView', () => {
  it('is null with nothing imported', () => {
    expect(holdingsView(fullFixture())).toBeNull();
  });
  it('lists every account, also pension ones, with positions', () => {
    const b = fullFixture();
    importInto(b, { files: [STOCKS] });
    importInto(b, { files: [{ ...FUNDS, fileName: 'fondslister_konto-33334444_2026-08-15.csv' }], targets: { '33334444': 'ips' } });
    const v = holdingsView(b)!;
    expect(v.accounts.map((a) => [a.id, a.target])).toEqual([['11112222', 'portfolio'], ['33334444', 'ips']]);
    expect(v.accounts[1].positions).toHaveLength(2);
    expect(v.applied).toMatchObject({ portfolio: 35100, ips: 169640 + 70200 });
    expect(b.pension!.ipsBalance).toBe(169640 + 70200);
  });
});

it('osloDay is the day in Oslo, not UTC', () => {
  expect(osloDay(new Date('2026-08-15T22:30:00Z'))).toBe('2026-08-16');
});
