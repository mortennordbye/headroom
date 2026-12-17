// Income from billed hours in a planned operating AS (Formue → Selskaper →
// Planer): revenue = weeks × hours a week × rate. The company pays the owner a
// salary (with holiday pay, employer pension and employer tax, as
// calcEmployerCost counts them) and its yearly running cost; the rest is the
// result, taxed at the corporate rate. Break-even weeks are the weeks of work
// that pay the salary and the running cost.
//
// A full year only. The weeks in the year come from the calendar: weekdays −
// weekday public holidays − 25 holiday days (5 weeks), divided by 5.
//
// The tax on the owner's salary is the app's income tax on that salary alone,
// without the user's other deductions (mortgage interest, IPS, BSU).

import type { CompaniesState, Company } from './companies';
import { calcEmployerCost } from './employerCost';
import { calcNorwegianTax } from './norwegianTax';
import { corporateTaxPct, weekdayHolidays, weekdaysInYear } from './norwegianCalendar';

export const DEFAULT_HOURS_PER_WEEK = 37.5;
/** The OTP minimum: an owner who works in the company is covered by the OTP law. */
export const DEFAULT_OWNER_PENSION_PCT = 2;
/** Five weeks of holiday (ferieloven's 4 weeks + 1, as in most agreements). */
export const HOLIDAY_DAYS = 25;

export interface HoursContext {
  year: number;
  /** The salary page's gross, kr a year: the owner's salary when the company has none of its own. */
  fallbackSalary: number;
  /** Holiday pay % and employer tax % (the employer-cost settings). */
  feriepengesatsPct: number;
  payrollTaxPct: number;
}

export interface HoursIncome {
  rate: number;
  weeks: number;
  hoursPerWeek: number;
  hours: number;
  revenue: number;
  salary: number;
  /** True when `salary` is the salary page's gross. */
  salaryFromSalaryPage: boolean;
  pensionPct: number;
  /** Holiday pay, employer pension and employer tax on the salary. */
  salaryExtras: number;
  /** salary + salaryExtras. */
  salaryCost: number;
  runningCost: number;
  resultBeforeTax: number;
  corporateTaxPct: number;
  corporateTax: number;
  resultAfterTax: number;
  salaryTax: number;
  salaryNet: number;
  /** Weeks of work possible in the year, after holiday and public holidays. */
  weeksInYear: number;
  /** Weeks of work that pay the salary and the running cost; null when a week earns nothing. */
  breakEvenWeeks: number | null;
  breakEvenHours: number | null;
  /** Of `weeks`: the weeks that pay the salary and costs, and the weeks above that. */
  coveringWeeks: number;
  profitWeeks: number;
  /** Weeks in the year without billed work. */
  idleWeeks: number;
}

const fin = (n: number | undefined, fallback: number) => (n !== undefined && Number.isFinite(n) ? Math.max(0, n) : fallback);

/** True when the company can carry income from hours: an operating AS. */
export function takesHours(c: Company): boolean {
  return c.form === 'AS' && c.role === 'operating';
}

/** Weeks of work possible in `year`: (weekdays − weekday public holidays − holiday days) / 5. */
export function workWeeksInYear(year: number): number {
  return Math.max(0, weekdaysInYear(year) - weekdayHolidays(year) - HOLIDAY_DAYS) / 5;
}

/** The figures for a company's billed hours, or null when it has no rate and no weeks. */
export function hoursIncome(c: Company, ctx: HoursContext): HoursIncome | null {
  const h = c.hours;
  if (!h || !takesHours(c) || !((h.rate ?? 0) > 0 || (h.weeks ?? 0) > 0)) return null;
  const rate = fin(h.rate, 0);
  const weeks = fin(h.weeks, 0);
  const hoursPerWeek = fin(h.hoursPerWeek, DEFAULT_HOURS_PER_WEEK);
  const salaryFromSalaryPage = h.salary === undefined;
  const salary = salaryFromSalaryPage ? fin(ctx.fallbackSalary, 0) : fin(h.salary, 0);
  const pensionPct = fin(h.pensionPct, DEFAULT_OWNER_PENSION_PCT);

  const hours = weeks * hoursPerWeek;
  const revenue = hours * rate;
  const cost = calcEmployerCost(
    salary, pensionPct,
    { feriepengesatsPct: ctx.feriepengesatsPct, payrollTaxPct: ctx.payrollTaxPct, overheadAnnual: 0, overheadPct: 0 },
    true, ctx.year,
  );
  const salaryCost = cost.totalEmployerCost;
  const runningCost = fin(c.yearlyCost, 0);
  const resultBeforeTax = revenue - salaryCost - runningCost;
  const taxPct = corporateTaxPct(ctx.year);
  const corporateTax = Math.max(0, resultBeforeTax) * (taxPct / 100);
  const salaryTax = salary > 0 ? calcNorwegianTax(salary, 0, ctx.year).totalTax : 0;

  const weeksInYear = workWeeksInYear(ctx.year);
  const perWeek = rate * hoursPerWeek;
  const breakEvenWeeks = perWeek > 0 ? (salaryCost + runningCost) / perWeek : null;
  const coveringWeeks = breakEvenWeeks === null ? weeks : Math.min(weeks, breakEvenWeeks);

  return {
    rate, weeks, hoursPerWeek, hours, revenue,
    salary, salaryFromSalaryPage, pensionPct,
    salaryExtras: salaryCost - salary,
    salaryCost, runningCost,
    resultBeforeTax, corporateTaxPct: taxPct, corporateTax, resultAfterTax: resultBeforeTax - corporateTax,
    salaryTax, salaryNet: salary - salaryTax,
    weeksInYear,
    breakEvenWeeks,
    breakEvenHours: breakEvenWeeks === null ? null : breakEvenWeeks * hoursPerWeek,
    coveringWeeks,
    profitWeeks: Math.max(0, weeks - coveringWeeks),
    idleWeeks: Math.max(0, weeksInYear - weeks),
  };
}

/** A structure's billed hours, summed over its operating AS: revenue, the owner's salary after tax, and the result after tax. */
export interface HoursTotals {
  revenue: number;
  salaryNet: number;
  resultAfterTax: number;
}

/** The sums over every company with billed hours. */
export function hoursTotals(state: CompaniesState, ctx: HoursContext): HoursTotals {
  const out: HoursTotals = { revenue: 0, salaryNet: 0, resultAfterTax: 0 };
  for (const c of state.companies) {
    const x = hoursIncome(c, ctx);
    if (!x) continue;
    out.revenue += x.revenue;
    out.salaryNet += x.salaryNet;
    out.resultAfterTax += x.resultAfterTax;
  }
  return out;
}
