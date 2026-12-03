import { useFinance } from '../context/FinanceContext';
import { CHART } from '../lib/chartColors';
import type { FlowPart, Recipient } from '../lib/companyFlow';

/** Colour per recipient: CSS tokens for HTML, their chart mirrors for SVG. Costs and money flow use the same ones. */
export const RECIPIENT_COLOR: Record<Recipient, string> = {
  employees: 'var(--teal)',
  state: 'var(--rust)',
  suppliers: 'var(--slate)',
  accounting: 'var(--text-3)',
  kept: 'var(--forest-light)',
  owners: 'var(--brass)',
};
export const RECIPIENT_CHART: Record<Recipient, string> = {
  employees: CHART.teal,
  state: CHART.rust,
  suppliers: CHART.slate,
  accounting: CHART.textDim,
  kept: CHART.forestLight,
  owners: CHART.brass,
};

/** Number formats shared by the company model's money views. */
export function useCompanyFormat() {
  const { t, lang, formatCurrencyShort } = useFinance();
  const c = t.companyModel;
  const locale = lang === 'nb' ? 'nb-NO' : 'en-US';
  const nf = (v: number, d = 0) => (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });
  const mill = (v: number) => c.millions.replace('{v}', `${v < 0 ? '−' : ''}${nf(Math.abs(v) / 1e6, 1)}`);
  /** A share in %, with one decimal below 1 %. */
  const pct = (part: number, whole: number) => {
    const p = whole > 0 ? part / whole * 100 : 0;
    return `${nf(p, Math.abs(p) < 1 && p !== 0 ? 1 : 0)} %`;
  };
  const fte = (v: number) => nf(v, 1).replace(/[,.]0$/, '');
  const signed = (v: number, f: (x: number) => string) => `${v < 0 ? '−' : '+'}${f(Math.abs(v))}`;
  const partLabel = (p: FlowPart) => (p.kind === 'line' ? p.label || c.parts.line : c.parts[p.kind]);
  return { locale, nf, kr: formatCurrencyShort, mill, pct, fte, signed, partLabel };
}
