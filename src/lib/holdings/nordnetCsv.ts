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
// type, so every account starts as 'portfolio' and the user can change it.
import { parseLocaleNumber } from '../validators';
import type { Holding, HoldingsAccount, HoldingsImport } from './model';

export class NordnetCsvError extends Error {
  readonly code: 'not-nordnet' | 'empty';
  constructor(code: 'not-nordnet' | 'empty') { super(code); this.code = code; }
}

/** Decode the file bytes: UTF-16 LE/BE by BOM, else UTF-8. */
export function decodeCsvBytes(bytes: Uint8Array): string {
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  else text = new TextDecoder('utf-8').decode(bytes);
  return text.replace(/^\uFEFF/, '');
}

/** "1 234,56" / "-12,3" / "" → number or undefined. Spaces of any kind are thousands separators. */
export function parseNordnetNumber(s: string | undefined): number | undefined {
  if (s == null) return undefined;
  const cleaned = s.replace(/[\s\u00a0\u202f]/g, '').replace(/\u2212/g, '-');
  if (cleaned === '' || cleaned === '-') return undefined;
  const n = parseLocaleNumber(cleaned);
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
    const value = parseNordnetNumber(at(cells, iValue));
    if (!name || value === undefined) continue;
    const gain = parseNordnetNumber(at(cells, iGain));
    const costCol = parseNordnetNumber(at(cells, iCost));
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
  return out;
}

/**
 * Parse several Nordnet CSV files into one import. Files from the same account
 * (its stock table and its fund table) merge into one account.
 */
const positionKey = (h: Holding) => `${h.kind}|${h.isin ?? ''}|${h.name}`;

export function parseNordnetCsvFiles(files: { name: string; text: string }[]): HoldingsImport {
  const byId = new Map<string, HoldingsAccount>();
  for (const f of files) {
    const holdings = parseNordnetHoldingsCsv(f.text);
    const id = accountIdFromFileName(f.name) ?? f.name;
    const acc = byId.get(id) ?? { id, type: '', target: 'portfolio' as const, holdings: [] };
    // The same export dropped twice ("…csv" and "… (1).csv") must not count twice.
    const seen = new Set(acc.holdings.map(positionKey));
    acc.holdings.push(...holdings.filter(h => !seen.has(positionKey(h))));
    byId.set(id, acc);
  }
  return { provider: 'nordnet', accounts: [...byId.values()] };
}
