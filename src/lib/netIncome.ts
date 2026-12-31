import type { BonusEntry, JobEntry, OvertimeEntry, SalaryEntry } from '../context/FinanceContext';
import { activeJobBreakdown, jobExtraPay, jobGrossFor } from './salary';
import { calcTaxByRegion, type NorwegianTaxBreakdown, type Region } from './norwegianTax';
import { cardAppliesTo, cardNetForMonth } from './forskuddstrekk';
import { feriepengerMonthlyNet, holidayPayYear, type FeriepengerConfig } from './feriepenger';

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
  /** The mortgage interest (rentefradrag): of the year taxed (`mortgageInterestByYear`),
   *  or one figure for every year (`fullYearMortgageInterest`). */
  annualMortgageInterest: number | ((year: number) => number);
  bsuCredit: number;
  bonuses: BonusEntry[];
  overtime: OvertimeEntry[];
  taxCard: unknown;
  feriepengesatsPct: number;
  /** Planned dividends to the user after tax, kr by month (`dividendNetByMonth`). Unset: none. */
  dividends?: Record<string, number>;
}

/** The deductions the budget's net income is taxed with. */
export type BudgetTaxInput = Pick<
  NetIncomeInput, 'region' | 'customTaxRatePct' | 'ipsAnnualContribution' | 'annualMortgageInterest' | 'bsuCredit'
>;

/**
 * Tax on a gross annual for a tax year with every deduction the budget's net
 * uses: IPS, the mortgage interest (rentefradrag) and the BSU credit. A page
 * that shows a net for a month calls this, so it shows the budget's net.
 */
export function budgetTax(i: BudgetTaxInput, grossAnnual: number, year: number): NorwegianTaxBreakdown {
  const interest = typeof i.annualMortgageInterest === 'number' ? i.annualMortgageInterest : i.annualMortgageInterest(year);
  return calcTaxByRegion(grossAnnual, i.region, i.customTaxRatePct, i.ipsAnnualContribution, interest, i.bsuCredit, year);
}

/**
 * Net monthly income derived from the salary system for a month, including that
 * month's budget-opted bonus and overtime after tax. Falls back to the static
 * `income` without an active salary. The one derivation FinanceContext
 * (`derivedNetMonthlyFor`) and the MCP (`netMonthlyFor`) both use.
 */
export function netMonthlyIncome(i: NetIncomeInput, mKey: string): number {
  // A planned dividend from the user's companies lands, after tax, in the month it is paid.
  return recurringNetMonthlyIncome(i, mKey) + (i.dividends?.[mKey] ?? 0);
}

/**
 * `netMonthlyIncome` without a planned dividend: the income a yearly view (one
 * month × 12) uses, so a one-time dividend is not counted twelve times.
 */
export function recurringNetMonthlyIncome(i: NetIncomeInput, mKey: string): number {
  if (i.salaries.length === 0) return i.income;
  const gross = (k: string) => activeJobBreakdown(i.salaries, i.jobs, k).reduce((sum, c) => sum + c.gross, 0);
  const totalAnnual = gross(mKey);
  if (totalAnnual === 0) return i.income;
  // The year's holiday pay above salary is income too, taxed with the salary.
  const year = Number(mKey.slice(0, 4));
  const hp = i.region === 'no' ? holidayPayYear(year, jobGrossFor(i.salaries, i.jobs), i.feriepengesatsPct, jobExtraPay(i.salaries, i.jobs, i.bonuses, i.overtime)) : null;
  const surplus = hp?.surplus ?? 0;
  // Taxed with the month's own year, so a past month keeps its year's figures.
  const tax = (annual: number) => budgetTax(i, annual, year).netAnnual;
  const baseNetAnnual = tax(totalAnnual + surplus);
  // Bonus/overtime entries opted into the budget: fold this month's opted-in
  // gross into the annual gross (so it's taxed at the marginal rate) and deliver
  // the after-tax value in the month it lands, not smeared across the year.
  const extraGross =
    i.bonuses.reduce((s, b) => (b.includeInBudget && b.date.startsWith(mKey) ? s + b.amount : s), 0) +
    i.overtime.reduce((s, o) => (o.includeInBudget && o.date.startsWith(mKey) ? s + o.amount : s), 0);
  // With a skattekort for this month's year, the budget uses the month's own
  // take-home on the card instead of the modelled annual tax. June and December
  // are already in it (no trekk, half trekk, holiday pay).
  const onCard = cardNetForMonth(i.taxCard, i.region, mKey, totalAnnual, extraGross, i.ipsAnnualContribution, hp,
    gross(`${mKey.slice(0, 4)}-06`) / 12);
  if (onCard != null) return onCard;
  if (extraGross <= 0) return Math.round(baseNetAnnual / 12);
  const netWithExtra = tax(totalAnnual + surplus + extraGross);
  return Math.round(baseNetAnnual / 12 + (netWithExtra - baseNetAnnual));
}

/** Whether a commission paid in `mKey` counts in that month's budget income. */
export function commissionInBudget(bonuses: readonly BonusEntry[], mKey: string): boolean {
  return bonuses.some(b => b.type === 'commission' && b.includeInBudget === true && b.date.startsWith(mKey));
}

/**
 * `recurringNetMonthlyIncome` for a view that multiplies the month by 12. A
 * commission paid that month is left out: next month's is another amount, and a
 * large one would count twelve times. Its holiday pay the year after stays, as
 * that is spread over the year. Only for a derived month: a net typed or taken
 * from a payslip is used as it is, with any commission in it, because the net
 * alone does not tell what tax was withheld on that part (nor if it is in it).
 */
export function projectionNetMonthlyIncome(i: NetIncomeInput, mKey: string): number {
  if (!commissionInBudget(i.bonuses, mKey)) return recurringNetMonthlyIncome(i, mKey);
  const bonuses = i.bonuses.map(b => (b.type === 'commission' ? { ...b, includeInBudget: false } : b));
  return recurringNetMonthlyIncome({ ...i, bonuses }, mKey);
}

/**
 * The June/December shaping for a chart's estimated months (Norway only, else
 * null), from the viewed month's gross annual salary. Its tax is that year's
 * tax with the budget's deductions and the holiday pay above salary
 * (`holidaySurplus`, 0 when the gross is backed out of a flat net).
 */
export function seasonalShape(
  i: BudgetTaxInput & Pick<NetIncomeInput, 'feriepengesatsPct'>,
  grossAnnual: number,
  holidaySurplus: number,
  year: number,
): FeriepengerConfig | null {
  if (i.region !== 'no') return null;
  return {
    grossAnnual,
    feriepengesatsPct: i.feriepengesatsPct,
    taxAnnual: budgetTax(i, grossAnnual + holidaySurplus, year).totalTax,
  };
}

/**
 * The income a chart month without a payslip or set income is estimated at:
 * that month's own net (`netFor`, as `netMonthlyIncome`), shaped for the June
 * holiday pay and the December half trekk by `seasonal`, unless the skattekort
 * sets the month. The card's month already holds June and December, so shaping
 * it again would count them twice.
 */
export function estimatedMonthIncome(
  netFor: (monthKey: string) => number,
  taxCard: unknown,
  region: string,
  seasonal: FeriepengerConfig | null | undefined,
  /** Planned dividends after tax by month, inside `netFor`: left out of the shaping and added back. */
  dividends?: Record<string, number>,
): (monthKey: string) => number {
  return (m) => {
    const dividend = dividends?.[m] ?? 0;
    const net = netFor(m) - dividend;
    return (seasonal && !cardAppliesTo(taxCard, region, m) ? feriepengerMonthlyNet(m, net, seasonal) : net) + dividend;
  };
}

/**
 * The income a yearly view (a projection that multiplies one month by 12)
 * should use for `mKey` when the skattekort sets it: the mean month of the card
 * year at this month's own pay, with the holiday pay of a full year at that pay.
 * June and December are not a normal month, and a raise or a job start earlier
 * in the year must not pull the year's mean down. Bonuses and overtime are left
 * out, but not the holiday pay on what was paid last year (`jobExtraPay`).
 * `null` off the card or with no salary: the caller keeps the month's income.
 */
export function cardYearMeanNet(i: NetIncomeInput, mKey: string): number | null {
  if (!cardAppliesTo(i.taxCard, i.region, mKey)) return null;
  const annual = activeJobBreakdown(i.salaries, i.jobs, mKey).reduce((sum, c) => sum + c.gross, 0);
  if (!(annual > 0)) return null;
  const year = mKey.slice(0, 4);
  // Last year's overtime, commission and bonus give holiday pay this year; a job
  // that ended before the year paid its own then.
  const extraPay = jobExtraPay(i.salaries, i.jobs, i.bonuses, i.overtime)
    .filter(c => c.month < `${year}-01` && !(c.endDate && c.endDate < `${year}-01`))
    .map(c => ({ ...c, jobId: 'steady', endDate: null }));
  const hp = holidayPayYear(Number(year), () => [{ jobId: 'steady', gross: annual, endDate: null }], i.feriepengesatsPct, extraPay);
  let sum = 0;
  for (let m = 1; m <= 12; m++) {
    const net = cardNetForMonth(i.taxCard, i.region, `${year}-${String(m).padStart(2, '0')}`, annual, 0,
      i.ipsAnnualContribution, hp, annual / 12);
    sum += net ?? 0;
  }
  return sum / 12;
}
