import type { BonusEntry, JobEntry, OvertimeEntry, SalaryEntry } from '../context/FinanceContext';
import { activeJobBreakdown, jobGrossFor } from './salary';
import { calcTaxByRegion, type Region } from './norwegianTax';
import { cardNetForMonth } from './forskuddstrekk';
import { holidayPayYear } from './feriepenger';

/** What the month's net income is derived from. The caller resolves each value
 *  (the app from its state, the MCP from the stored data). */
export interface NetIncomeInput {
  salaries: SalaryEntry[];
  jobs: JobEntry[];
  /** The static monthly net, used when no salary is active. */
  income: number;
  region: Region;
  customTaxRatePct: number;
  ipsAnnualContribution: number;
  /** Year-one mortgage interest (rentefradrag). */
  annualMortgageInterest: number;
  bsuCredit: number;
  bonuses: BonusEntry[];
  overtime: OvertimeEntry[];
  taxCard: unknown;
  feriepengesatsPct: number;
}

/**
 * Net monthly income derived from the salary system for a month, including that
 * month's budget-opted bonus and overtime after tax. Falls back to the static
 * `income` without an active salary. The one derivation FinanceContext
 * (`derivedNetMonthlyFor`) and the MCP (`netMonthlyFor`) both use.
 */
export function netMonthlyIncome(i: NetIncomeInput, mKey: string): number {
  if (i.salaries.length === 0) return i.income;
  const gross = (k: string) => activeJobBreakdown(i.salaries, i.jobs, k).reduce((sum, c) => sum + c.gross, 0);
  const totalAnnual = gross(mKey);
  if (totalAnnual === 0) return i.income;
  // The year's holiday pay above salary is income too, taxed with the salary.
  const hp = i.region === 'no' ? holidayPayYear(Number(mKey.slice(0, 4)), jobGrossFor(i.salaries, i.jobs), i.feriepengesatsPct) : null;
  const surplus = hp?.surplus ?? 0;
  const tax = (annual: number) =>
    calcTaxByRegion(annual, i.region, i.customTaxRatePct, i.ipsAnnualContribution, i.annualMortgageInterest, i.bsuCredit).netAnnual;
  const baseNetAnnual = tax(totalAnnual + surplus);
  // Bonus/overtime entries opted into the budget: fold this month's opted-in
  // gross into the annual gross (so it's taxed at the marginal rate) and deliver
  // the after-tax value in the month it lands, not smeared across the year.
  const extraGross =
    i.bonuses.reduce((s, b) => (b.includeInBudget && b.date.startsWith(mKey) ? s + b.amount : s), 0) +
    i.overtime.reduce((s, o) => (o.includeInBudget && o.date.startsWith(mKey) ? s + o.amount : s), 0);
  // With a skattekort for this month's year, the budget uses the card's
  // withholding instead of the modelled annual tax (still a flat figure).
  const onCard = cardNetForMonth(i.taxCard, i.region, mKey, totalAnnual, extraGross, i.ipsAnnualContribution, surplus, hp?.exitPayouts);
  if (onCard != null) return onCard;
  if (extraGross <= 0) return Math.round(baseNetAnnual / 12);
  const netWithExtra = tax(totalAnnual + surplus + extraGross);
  return Math.round(baseNetAnnual / 12 + (netWithExtra - baseNetAnnual));
}
