import { useFinance } from '../../context/FinanceContext';
import { CHART } from '../../lib/chartColors';
import type { FlowPart, Recipient } from '../../lib/company/companyFlow';
import { HIRE_COST_ID } from '../../lib/company/companyHire';
import { intlLocale } from '../../i18n/locale';

/** Colour per recipient: CSS tokens for HTML, their chart mirrors for SVG. Costs and money flow use the same ones. */
export const RECIPIENT_COLOR: Record<Recipient, string> = {
  employees: 'var(--teal)',
  state: 'var(--rust)',
  suppliers: 'var(--slate)',
  accounting: 'var(--chart-6)',
  kept: 'var(--forest-light)',
  owners: 'var(--brass)',
};
export const RECIPIENT_CHART: Record<Recipient, string> = {
  employees: CHART.teal,
  state: CHART.rust,
  suppliers: CHART.slate,
  accounting: CHART.other,
  kept: CHART.forestLight,
  owners: CHART.brass,
};

/** Number formats shared by the company model's views. */
export function useCompanyFormat() {
  const { t, lang, formatCurrencyShort } = useFinance();
  const c = t.companyModel;
  const locale = intlLocale(lang);
  const kr = formatCurrencyShort;
  const nf = (v: number, d = 0) => (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });
  /** One decimal, without a trailing zero: 2,5 and 3 (FTE, %, days). */
  const short = (v: number) => nf(v, 1).replace(/[,.]0$/, '');
  /** Thousands with a k: 820k. */
  const k = (v: number) => `${v < 0 ? '−' : ''}${nf(Math.abs(v) / 1000)}k`;
  const mill = (v: number, d = 1) => c.millions.replace('{v}', `${v < 0 ? '−' : ''}${nf(Math.abs(v) / 1e6, d)}`);
  /** Millions, and whole kroner below 0,1 mill, where millions would only say 0,0. */
  const amount = (v: number) => (Math.abs(v) < 100_000 ? kr(Math.round(v)) : mill(v));
  /** A share in %, with one decimal below 1 %. */
  const pct = (part: number, whole: number) => {
    const p = whole > 0 ? part / whole * 100 : 0;
    return `${nf(p, Math.abs(p) < 1 && p !== 0 ? 1 : 0)} %`;
  };
  /** Kroner of every 100 kr: 23,4 kr. */
  const per100 = (v: number, d = 1) => c.per100Value.replace('{v}', nf(v, d));
  const perHour = (v: number) => `${kr(v)}/${t.common.hourUnit}`;
  /** A month (1-12) by name; `short` is three letters. */
  const month = (m: number, short = false) => {
    const name = new Date(2020, m - 1, 1).toLocaleDateString(locale, { month: 'long' });
    return short ? name.slice(0, 3) : name;
  };
  const signed = (v: number, f: (x: number) => string) => `${v < 0 ? '−' : '+'}${f(Math.abs(v))}`;
  const partLabel = (p: FlowPart) => (p.key === `line-${HIRE_COST_ID}` ? c.hire.onceLine : p.kind === 'line' ? p.label || c.parts.line : c.parts[p.kind]);
  return { locale, nf, kr, short, k, mill, amount, pct, per100, perHour, month, signed, partLabel };
}
