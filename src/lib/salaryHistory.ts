// The Salary page's history: a month-by-month series from the first salary row
// to now, and the per-year views built on it (total comp, salary vs CPI, hours
// and effective hourly). Pure, so the page and the MCP server read the same
// figures.
import type { BonusEntry, HoursSnapshot, InflationPoint, JobEntry, OvertimeEntry, SalaryEntry } from '../context/FinanceContext';
import { monthsBetween, yearOf } from './date';
import { activeJobBreakdown, hoursAt, mainSalaryAt, nominalHourlyRate, salaryAt, WEEKS_PER_MONTH } from './salary';

export interface SalaryMonthPoint {
  month: string;
  /** Every job paid that month (`activeJobBreakdown`, as the budget counts it), kr for the month. */
  jobs: { jobId: string; base: number; onCall: number }[];
  workedHoursPerWeek: number; // hours in all those jobs; 0 without one
  grossAnnual: number;        // base salary only, of the month's main job (`mainSalaryAt`)
  totalAnnual: number;        // base + on-call (what affects the paycheck)
  monthlyGross: number;
  onCallMonthly: number;
  hoursPerWeek: number;
  nominalHourly: number;
  realHourly: number | null;
  cpiIndex: number | null;
}

/**
 * Hours a week in all the month's jobs. Actual hours entered without a job are
 * the whole week; else each job has its own actual or contracted hours.
 */
function workedHours(month: string, active: { jobId: string }[], salaries: SalaryEntry[], jobs: JobEntry[], snapshots: HoursSnapshot[], main: SalaryEntry | null): number {
  if (active.length === 0) return 0;
  if (active.length === 1) return hoursAt(month, snapshots, jobs, main);
  const shared = snapshots.filter(h => h.jobId == null);
  if (shared.some(h => h.periodMonth <= month)) return hoursAt(month, shared, jobs, main);
  return active.reduce((sum, a) => sum + hoursAt(month, snapshots, jobs, salaryAt(month, salaries.filter(s => s.jobId === a.jobId))), 0);
}

/**
 * One point per month from the first salary row to `nowKey` (or to that first
 * row's month when it lies ahead). Real hourly is anchored on the CPI of the
 * first month; null without CPI for both months.
 */
export function salaryMonthSeries(
  salaries: SalaryEntry[],
  jobs: JobEntry[],
  hoursSnapshots: HoursSnapshot[],
  inflation: InflationPoint[],
  nowKey: string,
): SalaryMonthPoint[] {
  const sorted = [...salaries].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  if (sorted.length === 0) return [];
  const cpiByMonth = new Map<string, number>();
  inflation.forEach(p => cpiByMonth.set(p.month, p.cpiIndex));
  const jobsById = new Map<string, JobEntry>();
  jobs.forEach(j => jobsById.set(j.id, j));
  const startMonth = sorted[0].effectiveDate;
  const endMonth = nowKey > startMonth ? nowKey : startMonth;
  const baseCpi = cpiByMonth.get(startMonth) ?? null;

  return monthsBetween(startMonth, endMonth).map(month => {
    const salary = mainSalaryAt(month, sorted, jobs);
    const grossAnnual = salary?.grossAnnual ?? 0;
    const active = activeJobBreakdown(salaries, jobs, month);
    const hours = hoursAt(month, hoursSnapshots, jobs, salary);
    const monthlyGross = grossAnnual / 12;
    const job = salary ? jobsById.get(salary.jobId) : undefined;
    const onCallAnnual = job?.onCallAnnual ?? 0;
    const onCallMonthly = onCallAnnual / 12;
    const totalAnnual = grossAnnual + onCallAnnual;
    const nominalHourly = nominalHourlyRate(monthlyGross, onCallMonthly, hours);
    const cpi = cpiByMonth.get(month) ?? null;
    const realHourly = cpi && baseCpi ? nominalHourly * (baseCpi / cpi) : null;
    return {
      month,
      jobs: active.map(a => ({ jobId: a.jobId, base: a.base / 12, onCall: a.onCall / 12 })),
      workedHoursPerWeek: workedHours(month, active, sorted, jobs, hoursSnapshots, salary),
      grossAnnual, totalAnnual, monthlyGross, onCallMonthly, hoursPerWeek: hours, nominalHourly, realHourly, cpiIndex: cpi,
    };
  });
}

export interface SalaryYoyRow { year: number; salaryPct: number; cpiPct: number; gap: number }

/** Each year's average total pay and CPI against the year before, to one decimal.
 *  A year without a year before it in the series is left out. */
export function salaryYoyByYear(series: SalaryMonthPoint[]): SalaryYoyRow[] {
  type Acc = { grossSum: number; grossN: number; cpiSum: number; cpiN: number };
  const byYear = new Map<number, Acc>();
  series.forEach(p => {
    const y = yearOf(p.month);
    if (!byYear.has(y)) byYear.set(y, { grossSum: 0, grossN: 0, cpiSum: 0, cpiN: 0 });
    const acc = byYear.get(y)!;
    acc.grossSum += p.totalAnnual;
    acc.grossN += 1;
    if (p.cpiIndex != null) {
      acc.cpiSum += p.cpiIndex;
      acc.cpiN += 1;
    }
  });
  const years = [...byYear.keys()].sort((a, b) => a - b);
  const out: SalaryYoyRow[] = [];
  for (const y of years) {
    const cur = byYear.get(y)!;
    const prev = byYear.get(y - 1);
    if (!prev || prev.grossN === 0 || cur.grossN === 0) continue;
    const curAvg = cur.grossSum / cur.grossN;
    const prevAvg = prev.grossSum / prev.grossN;
    const salaryPct = ((curAvg / prevAvg) - 1) * 100;
    const cpiPct = (prev.cpiN > 0 && cur.cpiN > 0)
      ? (((cur.cpiSum / cur.cpiN) / (prev.cpiSum / prev.cpiN)) - 1) * 100
      : 0;
    out.push({
      year: y,
      salaryPct: Number(salaryPct.toFixed(1)),
      cpiPct: Number(cpiPct.toFixed(1)),
      gap: Number((salaryPct - cpiPct).toFixed(1)),
    });
  }
  return out;
}

export interface CompYearRow { year: number; base: number; onCall: number; bonus: number; commission: number; overtime: number; total: number }

/** Gross pay per calendar year: base and on-call of every job paid each month, plus every bonus, commission and overtime row (an on-call row under on-call). */
export function compByYear(series: SalaryMonthPoint[], bonuses: BonusEntry[], overtime: OvertimeEntry[]): CompYearRow[] {
  type Row = Omit<CompYearRow, 'total'>;
  const map = new Map<number, Row>();
  const ensure = (y: number): Row => {
    if (!map.has(y)) map.set(y, { year: y, base: 0, onCall: 0, bonus: 0, commission: 0, overtime: 0 });
    return map.get(y)!;
  };
  series.forEach(p => {
    const row = ensure(yearOf(p.month));
    p.jobs.forEach(j => {
      row.base += j.base;
      row.onCall += j.onCall;
    });
  });
  bonuses.forEach(b => { ensure(yearOf(b.date))[b.type === 'commission' ? 'commission' : 'bonus'] += b.amount; });
  overtime.forEach(o => { ensure(yearOf(o.date))[o.kind === 'onCall' ? 'onCall' : 'overtime'] += o.amount; });
  return Array.from(map.values())
    .sort((a, b) => a.year - b.year)
    .map(r => ({ ...r, total: r.base + r.onCall + r.bonus + r.commission + r.overtime }));
}

/** A year's gross pay split per job. `byJob` is keyed by job id, '' for rows without a job; only jobs with pay that year. */
export interface CompJobYearRow { year: number; byJob: Record<string, number>; total: number }

/**
 * `compByYear` split per job: each month's base and on-call on the job that
 * paid it, and each bonus, commission and overtime row on its
 * own job. A year's jobs add up to its `compByYear` total.
 */
export function compByJobYear(series: SalaryMonthPoint[], bonuses: BonusEntry[], overtime: OvertimeEntry[]): CompJobYearRow[] {
  const map = new Map<number, CompJobYearRow>();
  const add = (year: number, jobId: string | null | undefined, kr: number) => {
    let row = map.get(year);
    if (!row) map.set(year, row = { year, byJob: {}, total: 0 });
    row.total += kr;
    if (kr > 0) row.byJob[jobId || ''] = (row.byJob[jobId || ''] ?? 0) + kr;
  };
  series.forEach(p => p.jobs.forEach(j => add(yearOf(p.month), j.jobId, j.base + j.onCall)));
  bonuses.forEach(b => add(yearOf(b.date), b.jobId, b.amount));
  overtime.forEach(o => add(yearOf(o.date), o.jobId, o.amount));
  return [...map.values()].sort((a, b) => a.year - b.year);
}

/** Whether any year has pay from more than one job (rows without a job do not count as one). */
export const hasMultiJobYear = (rows: CompJobYearRow[]): boolean =>
  rows.some(r => Object.keys(r.byJob).filter(id => id !== '').length > 1);

/**
 * Average hours a week and the effective hourly pay (all comp over the hours)
 * per year. Normalised by the months with pay in the year, so a partial year
 * (this one, or the first job year) does not deflate the rate.
 */
export function hoursVsHourlyByYear(comp: CompYearRow[], series: SalaryMonthPoint[]): { year: number; hoursPerWeek: number; hourly: number }[] {
  return comp.map(y => {
    const yearMonths = series.filter(p => yearOf(p.month) === y.year && p.jobs.length > 0);
    const avgHours = yearMonths.length > 0
      ? yearMonths.reduce((s, p) => s + p.workedHoursPerWeek, 0) / yearMonths.length
      : 0;
    const totalGross = y.base + y.onCall + y.bonus + y.commission + y.overtime;
    // Each month ≈ 4.345 weeks; only count months we actually have data for.
    const totalActualHours = avgHours * WEEKS_PER_MONTH * yearMonths.length;
    const hourly = totalActualHours > 0 ? totalGross / totalActualHours : 0;
    return { year: y.year, hoursPerWeek: Number(avgHours.toFixed(1)), hourly: Math.round(hourly) };
  });
}
