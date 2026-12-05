// Nordnet transactions CSV (Transaksjoner → "Eksporter CSV"). Same file style
// as the holdings export: UTF-16 LE with BOM (sometimes UTF-8), tab-separated,
// decimal comma. About 30 columns; the ones read here are found by header name
// because the exact layout has not been checked against a real file:
//   Bokføringsdag (or Handelsdag / Oppgjørsdag), Portefølje (account number),
//   Transaksjonstype, Beløp (signed, account currency), Makuleringsdato.
// "Valuta" repeats in the header; the first match of a name wins.
// Only a per-account summary leaves this module (see flows.ts).
import { MAX_FLOW_MONTHS, type TransactionsSummary } from './flows';
import type { HoldingsImport } from './model';
import { accountIdFromFileName, NordnetCsvError, parseNordnetCsvFiles, parseNordnetNumber, splitRow } from './nordnetCsv';

export type TransactionKind = 'deposit' | 'withdrawal' | 'transfer' | 'dividend' | 'other';

/**
 * Transaction type → kind, first match wins (so the tax rows come before
 * "UTBYTTE", and "OVERFØRING INN/UT" before plain "OVERFØRING"). A keyword
 * matches anywhere in the upper-cased type.
 * - deposit / withdrawal: money in / out, whatever the sign of Beløp.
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
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  return `${y}-${mo}-${d}`;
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
  deposits: number; withdrawals: number;
  dividends: Map<string, number>; months: Map<string, number>;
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

const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

/**
 * Read the rows of one transactions CSV, undated rows left out. The key is the
 * row's content: date + type + amount + ISIN + Verifikasjonsnummer (the last two
 * when present). Not the Nordnet Id, so a file with and a file without the Id
 * column still match. Cancelled rows (Makuleringsdato set) are returned apart,
 * so a later export that cancels a row also removes it from an older export.
 * Throws NordnetCsvError when the file is not a transactions export.
 */
function readTransactionRows(text: string, fallbackId: string): { rows: TxRow[]; cancelled: TxRow[] } {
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
    const account = (iAccount >= 0 ? cells[iAccount] : '') || fallbackId;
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
      a = { read: 0, ignored: 0, from: date, to: date, deposits: 0, withdrawals: 0, dividends: new Map(), months: new Map() };
      byId.set(account, a);
    }
    a.read++;
    if (date < a.from) a.from = date;
    if (date > a.to) a.to = date;

    const kind = classifyTransaction(type);
    if (kind === 'other' || amount === undefined || amount === 0) { a.ignored++; continue; }
    if (kind === 'dividend') { add(a.dividends, date.slice(0, 4), amount); continue; }
    const into = kind === 'deposit' || (kind === 'transfer' && amount > 0);
    const abs = Math.abs(amount);
    if (into) a.deposits += abs; else a.withdrawals += abs;
    add(a.months, date.slice(0, 7), into ? abs : -abs);
  }

  const round = (m: Map<string, number>, max: number) =>
    Object.fromEntries([...m.entries()].sort((x, y) => x[0].localeCompare(y[0])).slice(-max).map(([k, v]) => [k, Math.round(v)]));
  return [...byId.entries()].map(([id, a]) => ({
    id,
    read: a.read,
    ignored: a.ignored,
    flows: {
      from: a.from,
      to: a.to,
      deposits: Math.round(a.deposits),
      withdrawals: Math.round(a.withdrawals),
      dividendsByYear: round(a.dividends, 100),
      netDepositsByMonth: round(a.months, MAX_FLOW_MONTHS),
    },
  }));
}

/**
 * Parse one transactions CSV into a summary per account. `fallbackId` names
 * the account when the file has no Portefølje column or the cell is empty.
 * Throws NordnetCsvError when the file is not a transactions export.
 */
export function parseNordnetTransactionsCsv(text: string, fallbackId: string): TransactionsSummary[] {
  return summarizeTransactions(readTransactionRows(text, fallbackId).rows);
}

/**
 * Rows of several files with the same transaction counted once. A row counts
 * as already read when an earlier file had its key: per account and key, the
 * kept count is the most any one file has. So overlapping periods and the same
 * file twice count once, and two equal rows inside one file both count.
 */
function mergeTransactionFiles(files: { rows: TxRow[]; cancelled: TxRow[] }[]): TxRow[] {
  const keyOf = (r: TxRow) => `${r.account}\u0000${r.key}`;
  const cancelled = new Set(files.flatMap(f => f.cancelled.map(keyOf)));
  const kept = new Map<string, number>();
  const out: TxRow[] = [];
  for (const { rows } of files) {
    const seen = new Map<string, number>();
    for (const r of rows) {
      const k = keyOf(r);
      if (cancelled.has(k)) continue;
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      if (n > (kept.get(k) ?? 0)) out.push(r);
    }
    for (const [k, n] of seen) kept.set(k, Math.max(n, kept.get(k) ?? 0));
  }
  return out;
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
    .map(f => readTransactionRows(f.text, accountIdFromFileName(f.name) ?? f.name)));
  const transactions = summarizeTransactions(rows);
  return transactions.length > 0 ? { ...imp, transactions } : imp;
}
