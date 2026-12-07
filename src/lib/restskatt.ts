// Restskatt early warning: compare the tax withheld from this year's payslips
// against what the year's income is likely to owe, months before the
// skatteoppgjør. Pure + unit-tested so the Salary tile can reuse it.
//
// The year is built month by month. A month with a payslip counts what was
// really paid and withheld. With a skattekort for the year, every other month
// counts the salary model's gross and the card's withholding for that month
// (`taxCardYearMonths`: no trekk in June and half in December on a table card).
// A month a Skatteetaten import already covers (up to its newest a-melding
// month) and that still has no payslip had no pay, so the card doesn't fill it.
// Without a card each open month counts the payslips' average (with no import
// that is recorded average × 12), which runs high on withholding as June and December aren't modeled. Either
// way the estimate is a nudge, not a tax return.

import type { MonthlyPayslip } from '../context/FinanceContext';
import type { CardMonth } from './taxCardYear';

/** Finite-or-0: keeps a hand-edited undefined/NaN out of the money math. */
const finite = (n: number | undefined): number => (Number.isFinite(n) ? (n as number) : 0);

export interface RestskattEstimate {
  year: number;
  monthsRecorded: number;
  grossToDate: number;
  withheldToDate: number;
  /** The year's gross: payslips, plus the card months or a linear projection. */
  projectedAnnualGross: number;
  /** The year's withholding, built the same way. */
  projectedAnnualWithholding: number;
  /** projectedAnnualWithholding − withheldToDate: what the rest of the year adds. */
  remainingWithholding: number;
  /** How many months came from the skattekort. */
  monthsFromCard: number;
  /** How many months were filled with the payslips' average (no card). */
  monthsProjected: number;
  /** Months the a-melding covers that have no payslip: no pay, counted as 0. */
  monthsUnpaid: number;
  expectedAnnualTax: number;           // caller's tax fn on the projected gross
  /** expectedAnnualTax − projectedAnnualWithholding. >0 = under-withheld (restskatt). */
  gap: number;
  status: 'restskatt' | 'refund' | 'onTrack';
}

/**
 * Classify a tax − withholding gap, ignoring anything under the materiality
 * threshold (max of a flat floor and a percent of expected tax) so small
 * timing noise doesn't cry wolf.
 */
export function restskattStatus(gap: number, expectedAnnualTax: number, materialityPct = 3): RestskattEstimate['status'] {
  const threshold = Math.max(2000, (expectedAnnualTax * materialityPct) / 100);
  return gap > threshold ? 'restskatt' : gap < -threshold ? 'refund' : 'onTrack';
}

/**
 * `taxForGross` computes the expected annual tax for a gross figure (the caller
 * wires in region + deductions, e.g. `calcTaxByRegion(...).totalTax`). A gap is
 * only flagged past a materiality threshold (max of a flat floor and a percent
 * of expected tax) so small timing noise doesn't cry wolf. Returns null when
 * there are fewer than `minMonths` recorded payslips for the year and no card,
 * too little to project from. `cardMonths` (Jan–Dec, from `taxCardYearMonths`
 * for this year's card) fills the months without a payslip, so it needs no
 * payslip at all; null projects linearly. `ameldingThrough` ('YYYY-MM', the
 * Skatteetaten import's newest a-melding month) marks the months the a-melding
 * already settled: one of those without a payslip counts as unpaid instead.
 */
export function restskattEstimate(
  payslips: Record<string, MonthlyPayslip>,
  year: number,
  taxForGross: (gross: number) => number,
  cardMonths: CardMonth[] | null = null,
  ameldingThrough: string | null = null,
  minMonths = 2,
  materialityPct = 3,
): RestskattEstimate | null {
  const prefix = `${year}-`;
  const months = Object.keys(payslips).filter(k => k.startsWith(prefix)).sort();
  const useCard = cardMonths != null && cardMonths.length === 12;
  if (months.length < (useCard ? 0 : minMonths)) return null;

  let grossToDate = 0;
  let withheldToDate = 0;
  for (const m of months) {
    grossToDate += Math.max(0, finite(payslips[m].gross));
    withheldToDate += Math.max(0, finite(payslips[m].tax));
  }

  const n = months.length;
  // The open months: no payslip, and not yet covered by the a-melding.
  const open: number[] = [];
  let monthsUnpaid = 0;
  for (let i = 0; i < 12; i++) {
    const key = `${prefix}${String(i + 1).padStart(2, '0')}`;
    if (payslips[key]) continue;
    if (ameldingThrough != null && key <= ameldingThrough) monthsUnpaid += 1;
    else open.push(i);
  }
  let projectedAnnualGross = grossToDate;
  let projectedAnnualWithholding = withheldToDate;
  let monthsFromCard = 0;
  let monthsProjected = 0;
  if (useCard) {
    for (const i of open) {
      projectedAnnualGross += Math.max(0, finite(cardMonths[i].gross));
      projectedAnnualWithholding += Math.max(0, finite(cardMonths[i].withheld));
    }
    monthsFromCard = open.length;
    if (!(projectedAnnualGross > 0)) return null;
  } else if (n > 0) {
    projectedAnnualGross += (grossToDate / n) * open.length;
    projectedAnnualWithholding += (withheldToDate / n) * open.length;
    monthsProjected = open.length;
  }
  const expectedAnnualTax = Math.max(0, taxForGross(projectedAnnualGross));
  const gap = expectedAnnualTax - projectedAnnualWithholding;

  const status = restskattStatus(gap, expectedAnnualTax, materialityPct);

  return {
    year,
    monthsRecorded: n,
    grossToDate,
    withheldToDate,
    projectedAnnualGross,
    projectedAnnualWithholding,
    remainingWithholding: projectedAnnualWithholding - withheldToDate,
    monthsFromCard,
    monthsProjected,
    monthsUnpaid,
    expectedAnnualTax,
    gap,
    status,
  };
}
