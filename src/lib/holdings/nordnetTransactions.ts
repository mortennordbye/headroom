// Nordnet transactions CSV (Transaksjoner → "Eksporter CSV"). Same file style
// as the holdings export: UTF-16 LE with BOM (sometimes UTF-8), tab-separated,
// decimal comma. About 30 columns; the ones read here are found by header name
// because the exact layout has not been checked against a real file:
//   Bokføringsdag (or Handelsdag / Oppgjørsdag), Portefølje (account number),
//   Transaksjonstype, Beløp (signed, account currency), Makuleringsdato.
// "Valuta" repeats in the header; the first match of a name wins.
// Only a per-account summary leaves this module (see flows.ts).
import { isIsoDay } from './dates';
import { capMonths, type MonthFlows, type TransactionsSummary } from './flows';
import type { HoldingsImport } from './model';
import { accountIdFromFileName, NordnetCsvError, parseNordnetCsvFiles, parseNordnetNumber, splitRow } from './nordnetCsv';

export type TransactionKind = 'deposit' | 'withdrawal' | 'transfer' | 'dividend' | 'other';

/**
 * Transaction type → kind, first match wins (so the tax rows come before
 * "UTBYTTE", and "OVERFØRING INN/UT" before plain "OVERFØRING"). A keyword
 * matches anywhere in the upper-cased type.
 * - deposit: Beløp adds to money in, so a negative reversal takes it back off.
 * - withdrawal: −Beløp adds to money out (Beløp is negative; a positive reversal takes it back off).
 * - transfer: direction from the sign of Beløp.
 * - dividend: summed with its sign, so withholding tax reduces it and a refund adds back.
 */
export const TRANSACTION_KEYWORDS: { keyword: string; kind: TransactionKind }[] = [
  { keyword: 'UTBYTTESKATT', kind: 'dividend' },
  { keyword: 'KUPONGSKATT', kind: 'dividend' },
  { keyword: 'KILDESKATT', kind: 'dividend' },
  { keyword: 'KUPSKATT', kind: 'dividend' }, // "UTL. KUPSKATT": foreign withholding tax
  { keyword: 'UTBYTTE', kind: 'dividend' },
  { keyword: 'OVERFØRING INN', kind: 'deposit' },
  { keyword: 'OVERFØRING UT', kind: 'withdrawal' },
  { keyword: 'INNSKUDD', kind: 'deposit' },
  { keyword: 'UTTAK', kind: 'withdrawal' },
  { keyword: 'OVERFØRING', kind: 'transfer' },
];

export function classifyTransaction(type: string): TransactionKind {
  const t = type.normalize('NFC').toUpperCase();
  return TRANSACTION_KEYWORDS.find(k => t.includes(k.keyword))?.kind ?? 'other';
}

/** "2024-03-01", "2024-03-01 10:00:00" or "01.03.2024" → "2024-03-01". */
export function parseNordnetDate(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const t = s.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  const nor = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(t);
  const [y, mo, d] = iso ? [iso[1], iso[2], iso[3]] : nor ? [nor[3], nor[2], nor[1]] : [];
  if (!y) return undefined;
  const day = `${y}-${mo}-${d}`;
  return isIsoDay(day) ? day : undefined;
}

const norm = (s: string) => s.normalize('NFC').trim().toLowerCase();

function lines(text: string): string[] {
  return text.split(/\r?\n/).filter(l => l.trim() !== '');
}

function separator(headerLine: string): string {
  return headerLine.includes('\t') ? '\t' : headerLine.includes(';') ? ';' : ',';
}

/** True when the file's header has a Transaksjonstype column. */
export function isNordnetTransactionsCsv(text: string): boolean {
  const first = lines(text)[0];
  if (!first) return false;
  return splitRow(first, separator(first)).some(h => norm(h) === 'transaksjonstype');
}

interface Acc {
  read: number; ignored: number; from: string; to: string;
  months: Map<string, MonthFlows>;
}

/** One kept row, reduced to what the summary needs. Never leaves this module. */
interface TxRow {
  account: string;
  date: string;
  type: string;
  amount: number | undefined;
  /** Same transaction in two files → same key. */
  key: string;
}

/**
 * Read the rows of one transactions CSV, undated rows left out. The key is the
 * row's content: date + type + amount + ISIN + Verifikasjonsnummer (the last two
 * when present). Not the Nordnet Id, so a file with and a file without the Id
 * column still match. Cancelled rows (Makuleringsdato set) are returned apart,
 * so a later export that cancels a row also removes it from an older export.
 * Throws NordnetCsvError when the file is not a transactions export, and
 * 'no-account' when a dated row has no Portefølje and there is no `fallbackId`
 * (flows stored under anything else would never match an account).
 */
function readTransactionRows(text: string, fallbackId: string | undefined): { rows: TxRow[]; cancelled: TxRow[] } {
  const rows = lines(text);
  if (rows.length === 0) throw new NordnetCsvError('empty');
  const sep = separator(rows[0]);
  const header = splitRow(rows[0], sep).map(norm);
  const col = (...names: string[]) => {
    for (const n of names) { const i = header.indexOf(norm(n)); if (i >= 0) return i; }
    return -1;
  };
  const iType = col('Transaksjonstype');
  const iAmount = col('Beløp');
  const iDate = col('Bokføringsdag', 'Handelsdag', 'Oppgjørsdag');
  if (iType < 0 || iAmount < 0 || iDate < 0) throw new NordnetCsvError('not-nordnet');
  const iAccount = col('Portefølje');
  const iCancelled = col('Makuleringsdato');
  const iIsin = col('ISIN');
  const iVerification = col('Verifikasjonsnummer');
  const cell = (cells: string[], i: number) => (i >= 0 ? (cells[i] ?? '').trim() : '');

  const out: TxRow[] = [];
  const cancelled: TxRow[] = [];
  for (const line of rows.slice(1)) {
    const cells = splitRow(line, sep);
    const date = parseNordnetDate(cells[iDate]);
    if (!date) continue;
    const account = cell(cells, iAccount) || fallbackId;
    if (!account) throw new NordnetCsvError('no-account');
    const type = (cells[iType] ?? '').normalize('NFC').trim().toUpperCase();
    const amount = parseNordnetNumber(cells[iAmount]);
    const key = [date, type, amount ?? cell(cells, iAmount), cell(cells, iIsin), cell(cells, iVerification)].join('\u0000');
    (cell(cells, iCancelled) !== '' ? cancelled : out).push({ account, date, type, amount, key });
  }
  return { rows: out, cancelled };
}

/** Summarize rows into one summary per account, in first-seen order. */
function summarizeTransactions(rows: TxRow[]): TransactionsSummary[] {
  const byId = new Map<string, Acc>();
  for (const { account, date, type, amount } of rows) {
    let a = byId.get(account);
    if (!a) {
      a = { read: 0, ignored: 0, from: date, to: date, months: new Map() };
      byId.set(account, a);
    }
    a.read++;
    if (date < a.from) a.from = date;
    if (date > a.to) a.to = date;

    const kind = classifyTransaction(type);
    if (kind === 'other' || amount === undefined || amount === 0) { a.ignored++; continue; }
    const key = date.slice(0, 7);
    const m = a.months.get(key) ?? { in: 0, out: 0, div: 0 };
    a.months.set(key, m);
    // Signed: a reversal (INNSKUDD −10 000) undoes its deposit instead of adding one.
    if (kind === 'dividend') m.div += amount;
    else if (kind === 'deposit' || (kind === 'transfer' && amount > 0)) m.in += amount;
    else m.out -= amount;
  }

  return [...byId.entries()].map(([id, a]) => ({
    id,
    read: a.read,
    ignored: a.ignored,
    flows: {
      from: a.from,
      to: a.to,
      months: capMonths(Object.fromEntries([...a.months.entries()].map(([k, m]) => [
        k, { in: Math.round(m.in), out: Math.round(m.out), div: Math.round(m.div) },
      ]))),
    },
  }));
}

/**
 * Parse one transactions CSV into a summary per account. `fallbackId` (the
 * konto number in the file name) names the account when the file has no
 * Portefølje column or the cell is empty. Throws NordnetCsvError when the file
 * is not a transactions export, or ('no-account') when a row has no account.
 */
export function parseNordnetTransactionsCsv(text: string, fallbackId?: string): TransactionsSummary[] {
  return summarizeTransactions(readTransactionRows(text, fallbackId).rows);
}

/**
 * Rows of several files with the same transaction counted once. Per account
 * and key: total = the most rows (active + cancelled) any one file has,
 * cancelled = the most cancelled rows any one file has, and total − cancelled
 * active rows are kept. So overlapping periods and the same file twice count
 * once, two equal rows inside one file both count, one of two equal rows being
 * cancelled leaves the other, and a row that a later export cancels is removed
 * from an older export that still shows it active.
 */
function mergeTransactionFiles(files: { rows: TxRow[]; cancelled: TxRow[] }[]): TxRow[] {
  const keyOf = (r: TxRow) => `${r.account}\u0000${r.key}`;
  const byKey = new Map<string, { total: number; cancelled: number; active: TxRow[] }>();
  for (const { rows, cancelled } of files) {
    const count = new Map<string, { active: number; cancelled: number }>();
    const tally = (r: TxRow, field: 'active' | 'cancelled') => {
      const k = keyOf(r);
      const c = count.get(k) ?? { active: 0, cancelled: 0 };
      c[field]++;
      count.set(k, c);
      const s = byKey.get(k) ?? { total: 0, cancelled: 0, active: [] };
      if (field === 'active') s.active.push(r);
      byKey.set(k, s);
    };
    for (const r of rows) tally(r, 'active');
    for (const r of cancelled) tally(r, 'cancelled');
    for (const [k, c] of count) {
      const s = byKey.get(k)!;
      s.total = Math.max(s.total, c.active + c.cancelled);
      s.cancelled = Math.max(s.cancelled, c.cancelled);
    }
  }
  return [...byKey.values()].flatMap(s => s.active.slice(0, Math.max(0, s.total - s.cancelled)));
}

/**
 * Parse a mix of Nordnet exports: holdings files become accounts, transactions
 * files become flow summaries. The rows of every transactions file are combined
 * per account before the summary, with duplicate rows counted once, so two
 * exports for different or overlapping periods give one summary that spans
 * both. Throws NordnetCsvError on a file that is neither.
 */
export function parseNordnetExportFiles(files: { name: string; text: string }[]): HoldingsImport {
  const holdingsFiles = files.filter(f => !isNordnetTransactionsCsv(f.text));
  const imp = holdingsFiles.length > 0 ? parseNordnetCsvFiles(holdingsFiles) : { provider: 'nordnet', accounts: [] };
  const rows = mergeTransactionFiles(files
    .filter(f => isNordnetTransactionsCsv(f.text))
    .map(f => readTransactionRows(f.text, accountIdFromFileName(f.name))));
  const transactions = summarizeTransactions(rows);
  return transactions.length > 0 ? { ...imp, transactions } : imp;
}
