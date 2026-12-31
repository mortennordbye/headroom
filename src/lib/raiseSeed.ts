// The yearly raise the forecast starts from until the user sets one. The page
// and the MCP forecast tool share it.
import type { SalaryEntry } from '../context/FinanceContext';

/** The start value without a salary history, and the most a history can give. */
export const DEFAULT_RAISE_PCT = 4.5;

/**
 * The average yearly raise from the first to the last registered salary, with
 * one decimal. Null without two salaries some time apart, or when pay fell.
 */
export function historicRaisePct(salaries: Pick<SalaryEntry, 'effectiveDate' | 'grossAnnual'>[]): number | null {
  const sorted = [...salaries].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  if (sorted.length < 2) return null;
  const first = sorted[0], last = sorted[sorted.length - 1];
  const [fy, fm] = first.effectiveDate.split('-').map(Number);
  const [ly, lm] = last.effectiveDate.split('-').map(Number);
  const years = ((ly - fy) * 12 + (lm - fm)) / 12;
  if (years <= 0 || first.grossAnnual <= 0) return null;
  const pct = (Math.pow(last.grossAnnual / first.grossAnnual, 1 / years) - 1) * 100;
  return Number.isFinite(pct) && pct > 0 ? Math.round(pct * 10) / 10 : null;
}

/**
 * The start value: the history, but never above the default. A few years with
 * job changes and promotions give a rate that nobody keeps up for 15 years.
 */
export function raiseSeedPct(salaries: Pick<SalaryEntry, 'effectiveDate' | 'grossAnnual'>[]): number {
  return Math.min(historicRaisePct(salaries) ?? DEFAULT_RAISE_PCT, DEFAULT_RAISE_PCT);
}
