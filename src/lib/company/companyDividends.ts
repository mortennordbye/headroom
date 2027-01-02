// Dividends through the user's company structure (Formue → Selskaper → Utbytte).
//
// Each company with a planned dividend pays it to its owners by their shares
// (scaled down to 100 % when the owners hold more). The tax at each step:
//
// - To a company (fritaksmetoden): the dividend is tax free, but 3 % of it is
//   taxable income at the corporate rate (skatteloven § 2-38 sjette ledd
//   bokstav a), so 0.66 % at 22 %. Not when the receiving company owns more
//   than 90 % of the payer: they are then in the same tax group (§ 2-38 sjette
//   ledd bokstav c, which uses the group test in § 10-4 første ledd: «mer enn
//   ni tideler av aksjene» and the same share of the votes). Simplified: only
//   the receiver's direct share counts, and votes are taken to follow shares.
// - To the user: (dividend − skjermingsfradrag) × the upward adjustment factor
//   × the corporate rate (skatteloven § 10-11 and § 5-1, 2026: 1.72 × 22 % =
//   37.84 %), via `personalDividendTaxPct`.
// - To another owner: shown, not taxed here (not the user's tax).
//
// The dividend counts in the year and month it is paid (`dividendMonth`).

import {
  ME_ID, ownedPct, ownersOf,
  type CompaniesState, type Company,
} from './companies';
import { corporateTaxPct, personalDividendTaxPct } from '../norwegianCalendar';

/** Share of a dividend between companies that is taxable under the 3 % rule. */
export const THREE_PCT_RULE = 0.03;
/** A receiving company that owns MORE than this % of the payer is in the same tax group. */
export const GROUP_OWNERSHIP_PCT = 90;

export type DividendRule = 'group' | 'threePct' | 'person' | 'other';

export interface DividendStep {
  payer: string;
  /** ME_ID, a company id or an other owner's id. */
  receiver: string;
  /** The receiver's share of the payer, %, after scaling an over-owned payer to 100 %. */
  pct: number;
  /** The whole dividend the payer pays, kr. */
  payerTotal: number;
  /** The receiver's part, kr. */
  amount: number;
  rule: DividendRule;
  /** Skjermingsfradrag used (only to the user), kr. */
  shielding: number;
  /** The receiver's tax on this part, kr (0 for another owner). */
  tax: number;
  month: string;
}

export interface CompanyCash {
  company: string;
  /** Dividends received, kr. */
  received: number;
  /** Tax on them (3 % rule), kr. */
  tax: number;
  /** The company's own dividend paid out, kr. */
  paidOut: number;
  /** Left in the company: received − tax − paid out, kr. */
  kept: number;
}

export interface DividendPlan {
  year: number;
  steps: DividendStep[];
  toMe: { gross: number; shielding: number; tax: number; net: number };
  /** Every company that receives or pays a dividend this year. */
  companies: CompanyCash[];
  /** Tax on all steps this year (the user's and their companies'), kr. */
  totalTax: number;
  /**
   * The user's share of what their directly owned companies receive from the
   * companies below. `taxWith`: the tax on it this year (inside the companies,
   * and the user's own on the part passed on to them). `taxWithout`: the tax
   * had the user owned those companies directly and taken it all out. Both
   * with the same skjermingsfradrag. Null when the user's companies receive nothing.
   */
  holding: { received: number; taxWith: number; taxWithout: number } | null;
}

const isCompany = (s: CompaniesState, id: string) => s.companies.some((c) => c.id === id);

/** The dividends paid in `year` and where they go. */
export function dividendPlan(state: CompaniesState, year: number): DividendPlan {
  const corp = corporateTaxPct(year) / 100;
  const personal = personalDividendTaxPct(year) / 100;
  const payers = state.companies.filter((c): c is Company & { dividend: number; dividendMonth: string } =>
    c.form !== 'ENK' && (c.dividend ?? 0) > 0 && typeof c.dividendMonth === 'string' && c.dividendMonth.startsWith(`${year}-`));
  const steps: DividendStep[] = [];
  for (const c of payers) {
    const total = ownedPct(state, c.id);
    for (const l of ownersOf(state, c.id)) {
      const pct = total > 100 ? (l.pct * 100) / total : l.pct;
      const amount = (c.dividend * pct) / 100;
      let rule: DividendRule;
      let tax = 0;
      let shielding = 0;
      if (l.owner === ME_ID) {
        rule = 'person';
        shielding = Math.min(amount, c.shielding ?? 0);
        tax = (amount - shielding) * personal;
      } else if (isCompany(state, l.owner)) {
        rule = pct > GROUP_OWNERSHIP_PCT ? 'group' : 'threePct';
        tax = rule === 'group' ? 0 : amount * THREE_PCT_RULE * corp;
      } else {
        rule = 'other';
      }
      steps.push({ payer: c.id, receiver: l.owner, pct, payerTotal: c.dividend, amount, rule, shielding, tax, month: c.dividendMonth });
    }
  }

  const mine = steps.filter((s) => s.receiver === ME_ID);
  const gross = mine.reduce((s, x) => s + x.amount, 0);
  const shield = mine.reduce((s, x) => s + x.shielding, 0);
  const myTax = mine.reduce((s, x) => s + x.tax, 0);

  const ids = new Set([...payers.map((c) => c.id), ...steps.filter((s) => isCompany(state, s.receiver)).map((s) => s.receiver)]);
  const companies: CompanyCash[] = state.companies.filter((c) => ids.has(c.id)).map((c) => {
    const inSteps = steps.filter((s) => s.receiver === c.id);
    const received = inSteps.reduce((s, x) => s + x.amount, 0);
    const tax = inSteps.reduce((s, x) => s + x.tax, 0);
    const paidOut = payers.find((p) => p.id === c.id)?.dividend ?? 0;
    return { company: c.id, received, tax, paidOut, kept: received - tax - paidOut };
  });

  // With the holding: the tax inside it, plus the user's own tax this year on
  // the part of it the holding passes on. Without: all of it taxed as the
  // user's dividend. The same skjermingsfradrag in both.
  let received = 0;
  let taxWith = 0;
  let taxWithout = 0;
  for (const l of state.links.filter((x) => x.owner === ME_ID)) {
    const cash = companies.find((x) => x.company === l.company);
    if (!cash || cash.received === 0) continue;
    const total = ownedPct(state, l.company);
    const share = (total > 100 ? (l.pct * 100) / total : l.pct) / 100;
    const mine = cash.received * share;
    const paid = steps.filter((s) => s.payer === l.company && s.receiver === ME_ID);
    const paidAmount = paid.reduce((s, x) => s + x.amount, 0);
    const paidTax = paid.reduce((s, x) => s + x.tax, 0);
    const shieldingUsed = paid.reduce((s, x) => s + x.shielding, 0);
    received += mine;
    taxWith += cash.tax * share + (paidAmount > 0 ? paidTax * Math.min(1, mine / paidAmount) : 0);
    const shielding = Math.min(mine, paidAmount > 0 ? shieldingUsed : state.companies.find((c) => c.id === l.company)?.shielding ?? 0);
    taxWithout += (mine - shielding) * personal;
  }

  return {
    year,
    steps,
    toMe: { gross, shielding: shield, tax: myTax, net: gross - myTax },
    companies,
    totalTax: steps.reduce((s, x) => s + x.tax, 0),
    holding: received > 0 ? { received, taxWith, taxWithout } : null,
  };
}

/** The dividend to the user after tax, kr, by the month it is paid (every year). */
export function dividendNetByMonth(state: CompaniesState): Record<string, number> {
  const years = new Set(state.companies.map((c) => c.dividendMonth?.slice(0, 4)).filter((y): y is string => !!y));
  const out: Record<string, number> = {};
  for (const y of years) {
    for (const s of dividendPlan(state, Number(y)).steps) {
      if (s.receiver !== ME_ID) continue;
      out[s.month] = (out[s.month] ?? 0) + s.amount - s.tax;
    }
  }
  for (const k of Object.keys(out)) out[k] = Math.round(out[k]);
  return out;
}

/**
 * The dividends to the user that Prognose moves out of the companies, by year:
 * those paid in `fromMonth` (YYYY-MM) or later. `gross` leaves the companies,
 * `net` (after the user's tax) lands in their financial assets.
 */
export function forecastDividends(state: CompaniesState, fromMonth: string): Record<number, { gross: number; net: number }> {
  const out: Record<number, { gross: number; net: number }> = {};
  const years = new Set(state.companies.map((c) => c.dividendMonth?.slice(0, 4)).filter((y): y is string => !!y));
  for (const y of years) {
    for (const s of dividendPlan(state, Number(y)).steps) {
      if (s.receiver !== ME_ID || s.month < fromMonth) continue;
      const row = (out[Number(y)] ??= { gross: 0, net: 0 });
      row.gross += s.amount;
      row.net += s.amount - s.tax;
    }
  }
  return out;
}
