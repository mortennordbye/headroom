// Nordnet transactions CSV (Transaksjoner → "Eksporter CSV"). Same file style
// as the holdings export: UTF-16 LE with BOM (sometimes UTF-8), tab-separated,
// decimal comma. About 30 columns; the ones read here are found by header name
// because the exact layout has not been checked against a real file:
//   Bokføringsdag (or Handelsdag / Oppgjørsdag), Portefølje (account number),
//   Transaksjonstype, Beløp (signed, account currency), Makuleringsdato, and
//   Kjøpsverdi with the Valuta column after it (the value of securities moved).
// "Valuta" repeats in the header; the first match of a name wins.
// Only a per-account summary leaves this module (see flows.ts).
import { isIsoDay } from './dates';
import {
  capAccountFlows, MAX_FLOW_AMOUNT, MAX_FLOW_KEY, mergeTransactionFiles, type FlowRow, type TransactionsSummary, type UnknownRow,
} from './flows';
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
  // "INNLØSN. UTTAK VP" is a fund redemption (a sale), not cash taken out.
  { keyword: 'INNLØSN', kind: 'other' },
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

/** One kept row, reduced to what the summary needs. Never leaves this module. */
interface TxRow {
  account: string;
  date: string;
  type: string;
  amount: number | undefined;
  /** The row names a security (Verdipapir or ISIN): a trade, a corporate action or securities moved, not cash. */
  security: boolean;
  /** Kjøpsverdi in kr, when the row has one in NOK (or with no currency given). */
  value: number | undefined;
  /** Same transaction in two files → same key. */
  key: string;
}

/**
 * Read the rows of one transactions CSV, undated rows left out. The key is the
 * row's content: date + type + amount + ISIN + Verifikasjonsnummer (the last two
 * when present). Not the Nordnet Id, so a file with and a file without the Id
 * column still match. Cancelled rows (Makuleringsdato set) are returned apart,
 * so a later export that cancels a row also removes it from an older export.
 * Throws NordnetCsvError when the file is not a transactions export,
 * 'no-account' when a dated row has no Portefølje and there is no `fallbackId`
 * (flows stored under anything else would never match an account), and
 * 'bad-number' when a dated row's Beløp has digits but does not parse.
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
  const iSecurity = col('Verdipapir');
  // The real export spells it "Verifikationsnummer".
  const iVerification = col('Verifikationsnummer', 'Verifikasjonsnummer');
  const iValue = col('Kjøpsverdi');
  // Its currency is the Valuta column right after it, when there is one.
  const iValueCur = iValue >= 0 && header[iValue + 1] === 'valuta' ? iValue + 1 : -1;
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
    const amountCell = cell(cells, iAmount);
    const amount = parseNordnetNumber(amountCell);
    // Skipping a Beløp that has digits but does not parse would change the sums.
    if (amount === undefined && /\d/.test(amountCell)) throw new NordnetCsvError('bad-number');
    const key = [date, type, amount ?? amountCell, cell(cells, iIsin), cell(cells, iVerification)]
      .join('|').slice(0, MAX_FLOW_KEY);
    const security = cell(cells, iSecurity) !== '' || cell(cells, iIsin) !== '';
    const valueCur = cell(cells, iValueCur).toUpperCase();
    const value = valueCur === '' || valueCur === 'NOK' ? parseNordnetNumber(cell(cells, iValue)) : undefined;
    (cell(cells, iCancelled) !== '' ? cancelled : out).push({ account, date, type, amount, security, value, key });
  }
  return { rows: out, cancelled };
}

/** Securities moved in or out: these exact types, OVERFØRING INN / UT, and a
 *  plain OVERFØRING. Any other row with a security (a trade, a redemption, a
 *  corporate action) is no move. */
const SECURITIES_IN = 'INNLEGG VP';
const SECURITIES_OUT = 'UTTAK VP';

const usable = (n: number | undefined): n is number => n !== undefined && n !== 0 && Math.abs(n) <= MAX_FLOW_AMOUNT;
const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * A row with a security that moves securities in or out of the account: a
 * deposit or withdrawal at their value, as cash would be, so value minus net
 * deposits stays the gain. With a Beløp the row is signed as cash is (a
 * reversal takes the move back off). Without one, Kjøpsverdi (in kr) is the
 * value, marked `c`: it is the cost, so for an aksjesparekonto it is not the
 * deposit moved and its deposits are unknown. Without a value, or a plain
 * transfer without a Beløp (no direction), the row is kept with `u`. Every
 * row is marked `s`. Null when the row is no move.
 */
function securitiesRow(r: TxRow): FlowRow | null {
  const base = { d: r.date, key: r.key, s: true as const };
  let k: 'in' | 'out';
  if (r.type === SECURITIES_IN || r.type.includes('OVERFØRING INN')) k = 'in';
  else if (r.type === SECURITIES_OUT || r.type.includes('OVERFØRING UT')) k = 'out';
  else if (classifyTransaction(r.type) === 'transfer') {
    if (!usable(r.amount)) return { ...base, k: 'in', a: 0, u: true };
    const a = cents(r.amount);
    return a > 0 ? { ...base, k: 'in', a } : { ...base, k: 'out', a: -a };
  } else return null;
  if (usable(r.amount)) return { ...base, k, a: k === 'in' ? cents(r.amount) : -cents(r.amount) };
  if (usable(r.value)) return { ...base, k, a: cents(Math.abs(r.value)), c: true };
  return { ...base, k, a: 0, u: true };
}

/**
 * A row as stored: its signed cash effect, or null when it is no deposit,
 * withdrawal or dividend (or has no usable amount).
 */
function flowRow(r: TxRow): FlowRow | null {
  const kind = classifyTransaction(r.type);
  if (r.security && kind !== 'dividend') return securitiesRow(r);
  if (kind === 'other' || !usable(r.amount)) return null;
  const a = Math.round(r.amount * 100) / 100;
  // Signed: a reversal (INNSKUDD −10 000) undoes its deposit instead of adding one.
  if (kind === 'dividend') return { d: r.date, k: 'div', a, key: r.key };
  if (kind === 'deposit' || (kind === 'transfer' && a > 0)) return { d: r.date, k: 'in', a, key: r.key };
  return { d: r.date, k: 'out', a: -a, key: r.key };
}

/**
 * The rows of one or more files, combined per account with mergeTransactionFiles
 * (duplicate rows counted once, cancellations applied across files), into one
 * summary per account in first-seen order. An account whose only rows are
 * cancelled deposits, withdrawals or dividends still gets a summary, so the
 * cancellation also reaches the stored rows.
 */
function summarizeFiles(files: { rows: TxRow[]; cancelled: TxRow[] }[]): TransactionsSummary[] {
  const byId = new Map<string, { rows: TxRow[]; cancelled: TxRow[] }[]>();
  files.forEach((f, i) => {
    const add = (r: TxRow, field: 'rows' | 'cancelled') => {
      let perFile = byId.get(r.account);
      if (!perFile) {
        perFile = files.map(() => ({ rows: [], cancelled: [] }));
        byId.set(r.account, perFile);
      }
      perFile[i][field].push(r);
    };
    for (const r of f.rows) add(r, 'rows');
    for (const r of f.cancelled) add(r, 'cancelled');
  });

  const out: TransactionsSummary[] = [];
  for (const [id, perFile] of byId) {
    const merged = mergeTransactionFiles(perFile);
    const rows: FlowRow[] = [];
    const unknown: UnknownRow[] = [];
    for (const tx of merged.rows) {
      const row = flowRow(tx);
      if (!row) continue;
      rows.push(row);
      if (row.u || row.c) unknown.push({ d: tx.date, type: tx.type, ...(row.c ? { cost: true as const } : {}) });
    }
    const cancelled = merged.cancelled.filter(r => flowRow(r) !== null).map(r => r.key);
    if (merged.rows.length === 0 && cancelled.length === 0) continue;
    const dates = [...merged.rows, ...merged.cancelled].map(r => r.date).sort();
    out.push({
      id,
      read: merged.rows.length,
      ignored: merged.rows.length - rows.length,
      flows: capAccountFlows({ from: dates[0], to: dates[dates.length - 1], rows, cancelled }),
      ...(unknown.length > 0 ? { unknown } : {}),
    });
  }
  return out;
}

/**
 * Parse one transactions CSV into a summary per account. `fallbackId` (the
 * konto number in the file name) names the account when the file has no
 * Portefølje column or the cell is empty. Throws NordnetCsvError when the file
 * is not a transactions export, ('no-account') when a row has no account, or
 * ('bad-number') when an amount does not parse.
 */
export function parseNordnetTransactionsCsv(text: string, fallbackId?: string): TransactionsSummary[] {
  return summarizeFiles([readTransactionRows(text, fallbackId)]);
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
  const transactions = summarizeFiles(files
    .filter(f => isNordnetTransactionsCsv(f.text))
    .map(f => readTransactionRows(f.text, accountIdFromFileName(f.name))));
  return transactions.length > 0 ? { ...imp, transactions } : imp;
}
