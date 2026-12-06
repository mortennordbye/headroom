// Display helpers for the stored Skatteetaten settlements (the year review's
// «Skatteoppgjør» card and the MCP read tools). Pure and React-free.

import { settlementResult, type TaxSettlement } from './model';

export interface SettlementRow extends TaxSettlement {
  /** withheld − assessedTax: > 0 overskytende, < 0 restskatt. */
  result: number;
}

/** One row per settlement with its result, oldest year first. */
export function settlementRows(settlements: readonly TaxSettlement[] | null | undefined): SettlementRow[] {
  return (settlements ?? [])
    .map((s) => ({ year: s.year, income: s.income, withheld: s.withheld, assessedTax: s.assessedTax, result: settlementResult(s) }))
    .sort((a, b) => a.year - b.year);
}

/** A year that had any tax: something withheld or something assessed. */
export const hadTax = (s: TaxSettlement): boolean => s.withheld > 0 || s.assessedTax > 0;

export interface SettlementAverage {
  average: number;
  firstYear: number;
  lastYear: number;
  years: number;
}

/**
 * The mean result over the last up to `span` years that had any tax, with the
 * first and last year it covers. Null when no year had tax.
 */
export function averageSettlement(settlements: readonly TaxSettlement[] | null | undefined, span = 4): SettlementAverage | null {
  const rows = settlementRows(settlements).filter(hadTax).slice(-span);
  if (rows.length === 0) return null;
  const sum = rows.reduce((s, r) => s + r.result, 0);
  return { average: sum / rows.length, firstYear: rows[0].year, lastYear: rows[rows.length - 1].year, years: rows.length };
}

/** A result in thousands with one decimal and its sign: «+10,1 k», «−3,4 k», «0 k». */
export function formatSignedThousands(n: number, locale: string): string {
  const k = Math.round(n / 100) / 10;
  if (!Number.isFinite(k) || k === 0) return '0 k';
  const abs = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(k));
  return `${k > 0 ? '+' : '−'}${abs} k`;
}
