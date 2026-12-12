// Nordnet holdings CSV ("CSV eksport" above a holdings table on an account
// page). Nordnet writes UTF-16 LE with a BOM, tab-separated, decimal comma.
// Two layouts, told apart by their headers:
//   stocks (aksjelister_konto-<nr>_<date>.csv): Navn, Valuta, Antall, GAV,
//     I dag %, Siste kurs, Belåningsverdi, Verdi, Verdi NOK, Avkast. %,
//     Avkast. NOK, ISIN, Market
//   funds (fondslister_konto-<nr>_<date>.csv): Navn, Valuta, Antall, Kostpris,
//     1 dag %, NAV, Belåningsverdi, Kjøpsverdi NOK, Verdi NOK, Avkast. %,
//     Avkast. NOK
// The files carry the account number (in the file name) but not the account
// type, so every account starts as 'portfolio' and the user can change it. A
// file whose name has no account number is refused ('no-account').
import { parseLocaleNumber } from '../validators';
import type { Holding, HoldingKind, HoldingsAccount, HoldingsImport } from './model';

type NordnetCsvErrorCode =
  | 'not-nordnet'
  | 'empty'
  | 'bad-number'
  | 'no-account';

export class NordnetCsvError extends Error {
  readonly code: NordnetCsvErrorCode;
  constructor(code: NordnetCsvErrorCode) { super(code); this.code = code; }
}

/** Decode the file bytes: UTF-16 LE/BE by BOM, else UTF-8. */
export function decodeCsvBytes(bytes: Uint8Array): string {
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  else text = new TextDecoder('utf-8').decode(bytes);
  return text.replace(/^\uFEFF/, '');
}

/**
 * "1 234,56" / "12.345,67" / "12.345" / "-12,3" / "" → number or undefined.
 * Spaces of any kind and '.' between groups of three digits are thousands separators.
 */
export function parseNordnetNumber(s: string | undefined): number | undefined {
  if (s == null) return undefined;
  let cleaned = s.replace(/[\s\u00a0\u202f]/g, '').replace(/\u2212/g, '-');
  if (cleaned === '' || cleaned === '-') return undefined;
  // Nordnet writes a decimal comma, so a dot between groups of three is a thousands separator.
  if (/^[+-]?\d{1,3}(\.\d{3})+(,\d*)?$/.test(cleaned)) cleaned = cleaned.replace(/\./g, '');
  const n = parseLocaleNumber(cleaned, 'nb');
  return Number.isFinite(n) ? n : undefined;
}

export function splitRow(line: string, sep: string): string[] {
  // Nordnet does not quote fields, but strip a pair of quotes if one appears.
  return line.split(sep).map(c => {
    const t = c.trim();
    return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).replace(/""/g, '"') : t;
  });
}

/** Account number from a Nordnet export file name, if there is one. */
export function accountIdFromFileName(name: string): string | undefined {
  return /konto[-_](\d+)/i.exec(name)?.[1];
}

/** Parse one holdings CSV into holdings. Throws NordnetCsvError when the file isn't one. */
export function parseNordnetHoldingsCsv(text: string): Holding[] {
  return readHoldingsCsv(text).holdings;
}

/**
 * The holdings of one CSV and the kind of table it is. A row with a name whose
 * value or cost has digits that do not parse throws 'bad-number': skipping it
 * would lower the total.
 */
function readHoldingsCsv(text: string): { kind: HoldingKind; holdings: Holding[] } {
  const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
  if (lines.length === 0) throw new NordnetCsvError('empty');
  const sep = lines[0].includes('\t') ? '\t' : lines[0].includes(';') ? ';' : ',';
  const header = splitRow(lines[0], sep);
  const col = (name: string) => header.findIndex(h => h.toLowerCase() === name.toLowerCase());
  const iName = col('Navn');
  const iValue = col('Verdi NOK');
  const iGain = col('Avkast. NOK');
  if (iName < 0 || iValue < 0) throw new NordnetCsvError('not-nordnet');
  const isFund = col('Kjøpsverdi NOK') >= 0 || col('NAV') >= 0;
  const iCost = col('Kjøpsverdi NOK');
  const iQty = col('Antall');
  const iAvg = isFund ? col('Kostpris') : col('GAV');
  const iLast = isFund ? col('NAV') : col('Siste kurs');
  const iCur = col('Valuta');
  const iIsin = col('ISIN');
  const iMarket = col('Market');
  const at = (cells: string[], i: number) => (i >= 0 ? cells[i] : undefined);

  const out: Holding[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitRow(line, sep);
    const name = at(cells, iName) ?? '';
    const valueCell = at(cells, iValue);
    const value = parseNordnetNumber(valueCell);
    // A cell with digits that do not parse is an amount we cannot read; an
    // empty or "-" cell is a row with no value, which counts nothing.
    if (name && value === undefined && valueCell && /\d/.test(valueCell)) throw new NordnetCsvError('bad-number');
    if (!name || value === undefined) continue;
    const gain = parseNordnetNumber(at(cells, iGain));
    const costCol = parseNordnetNumber(at(cells, iCost));
    // The cost comes from Kjøpsverdi NOK, else from the gain; the same rule
    // applies there, and an empty or "-" cell falls back.
    const costCell = iCost >= 0 ? at(cells, iCost) : at(cells, iGain);
    if (costCell && /\d/.test(costCell) && (iCost >= 0 ? costCol : gain) === undefined) throw new NordnetCsvError('bad-number');
    const cost = costCol ?? (gain !== undefined ? value - gain : value);
    const h: Holding = { name, kind: isFund ? 'fund' : 'stock', value, cost };
    const qty = parseNordnetNumber(at(cells, iQty)); if (qty !== undefined) h.quantity = qty;
    const avg = parseNordnetNumber(at(cells, iAvg)); if (avg !== undefined) h.avgPrice = avg;
    const last = parseNordnetNumber(at(cells, iLast)); if (last !== undefined) h.lastPrice = last;
    const cur = at(cells, iCur); if (cur) h.currency = cur;
    const isin = at(cells, iIsin); if (isin) h.isin = isin;
    const market = at(cells, iMarket); if (market) h.market = market;
    out.push(h);
  }
  return { kind: isFund ? 'fund' : 'stock', holdings: out };
}

/** The export date in a Nordnet file name ("…_2026-12-05.csv"), or '' when there is none. */
const exportDate = (name: string) => /(\d{4}-\d{2}-\d{2})/.exec(name)?.[1] ?? '';

/**
 * Parse several Nordnet CSV files into one import. Files from the same account
 * (its stock table and its fund table) merge into one account. Two files with
 * the same table for the same account are two snapshots, not two halves: only
 * the newest (by the date in the file name; the later file on a tie) is used,
 * so the same export dropped twice does not count twice and an old snapshot
 * does not mix into a new one. `covers` records which kinds each account's
 * files hold, so a re-import of one table keeps the rest.
 */
export function parseNordnetCsvFiles(files: { name: string; text: string }[]): HoldingsImport {
  const tables = new Map<string, { id: string; kind: HoldingKind; date: string; holdings: Holding[] }>();
  for (const f of files) {
    const { kind, holdings } = readHoldingsCsv(f.text);
    // Without the number the same export saved twice ("fondslister.csv",
    // "fondslister (1).csv") would become two accounts and count twice.
    const id = accountIdFromFileName(f.name);
    if (!id) throw new NordnetCsvError('no-account');
    const date = exportDate(f.name);
    const k = `${id}|${kind}`;
    const prev = tables.get(k);
    if (!prev || date >= prev.date) tables.set(k, { id, kind, date, holdings });
  }
  const byId = new Map<string, HoldingsAccount>();
  const covers = new Map<string, Set<HoldingKind>>();
  for (const { id, kind, holdings } of tables.values()) {
    covers.set(id, (covers.get(id) ?? new Set<HoldingKind>()).add(kind));
    const acc = byId.get(id) ?? { id, type: '', target: 'portfolio' as const, holdings: [] };
    acc.holdings.push(...holdings);
    byId.set(id, acc);
  }
  return {
    provider: 'nordnet',
    accounts: [...byId.values()],
    covers: [...covers].map(([id, kinds]) => ({ id, kinds: [...kinds] })),
  };
}
