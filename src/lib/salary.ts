import type { BonusEntry, SalaryEntry, JobEntry, HoursSnapshot, OvertimeEntry } from '../context/FinanceContext';
import { addMonthsKey } from './date';
import type { JobExtraPay } from './feriepenger';

/** Average weeks in a month (52 / 12), for converting weekly hours to monthly. */
export const WEEKS_PER_MONTH = 4.345;

/**
 * Nominal hourly rate: a month's total pay (base + on-call) over the hours
 * worked that month. On-call is regular pay for hours on rotation, so it counts.
 * Returns 0 when hours are non-positive (avoids divide-by-zero).
 */
export function nominalHourlyRate(monthlyGross: number, onCallMonthly: number, hoursPerWeek: number): number {
  if (hoursPerWeek <= 0) return 0;
  return (monthlyGross + onCallMonthly) / (WEEKS_PER_MONTH * hoursPerWeek);
}

/** Most recent salary in effect at the given month (inclusive), or null if none. */
export function salaryAt(month: string, salaries: SalaryEntry[]): SalaryEntry | null {
  const eligible = salaries.filter(s => s.effectiveDate <= month);
  if (eligible.length === 0) return null;
  return eligible.reduce((a, b) => (a.effectiveDate > b.effectiveDate ? a : b));
}

/** One job's contribution to a month's gross employment income. */
export interface ActiveJobContribution {
  jobId: string;
  /** The job record, when one still exists for this salary's `jobId`. */
  job: JobEntry | undefined;
  /** Gross annual base salary in effect that month. */
  base: number;
  /** On-call annual attached to the job (0 when none). */
  onCall: number;
  /** base + onCall — what this job adds to the month's gross. */
  gross: number;
}

/**
 * Every job contributing gross employment income in `monthKey`: the latest
 * applicable salary PER job, for each job that hasn't ended before this month.
 *
 * This is the single source of truth for "which jobs count this month" —
 * `calcActiveGrossAnnual` sums it, and the overlap warning reads it, so the
 * warning can never disagree with the figure it is warning about.
 *
 * A salary whose `jobId` has no job record still counts (there is no end date to
 * disqualify it), matching the long-standing behaviour.
 *
 * `endDate` is inclusive: the last month the job is worked. When a job that
 * started earlier ends in the very month a successor starts (one that does not
 * itself end that month), that is a job change, not two jobs at once, so only
 * the new job counts that month. (Older saved data ended the old job in the new
 * job's start month.) Jobs that start and end within the month all count.
 */
export function activeJobBreakdown(
  salaries: SalaryEntry[],
  jobs: JobEntry[],
  monthKey: string,
): ActiveJobContribution[] {
  const out: ActiveJobContribution[] = [];
  for (const jobId of new Set(salaries.map(s => s.jobId))) {
    const sal = salaryAt(monthKey, salaries.filter(s => s.jobId === jobId));
    if (!sal) continue;
    const job = jobs.find(j => j.id === jobId);
    if (job?.endDate && job.endDate < monthKey) continue;
    const base = sal.grossAnnual;
    const onCall = job?.onCallAnnual ?? 0;
    out.push({ jobId, job, base, onCall, gross: base + onCall });
  }
  return out.filter(c => !(
    c.job?.endDate === monthKey &&
    c.job.startDate < monthKey &&
    out.some(o => o !== c && o.job?.startDate === monthKey && o.job.endDate !== monthKey)
  ));
}

/**
 * The salary of the month's main job: of the jobs active then, the one with the
 * highest base (the newest salary when equal). With no active job, the newest
 * salary. With one job at a time it is `salaryAt`.
 */
export function mainSalaryAt(month: string, salaries: SalaryEntry[], jobs: JobEntry[]): SalaryEntry | null {
  const active = activeJobBreakdown(salaries, jobs, month);
  if (active.length === 0) return salaryAt(month, salaries);
  const highest = Math.max(...active.map(c => c.base));
  const main = new Set(active.filter(c => c.base === highest).map(c => c.jobId));
  return salaryAt(month, salaries.filter(s => main.has(s.jobId)));
}

/** What says that two jobs are at the same employer: the name, without case or outer spaces. Empty = unknown. */
export const employerKey = (job: JobEntry): string => (job.employer ?? '').trim().toLowerCase();

/**
 * Each job's gross that month with its end date, for the per-job holiday-pay
 * split (`holidayPayYear`). Reads the same jobs as `activeJobBreakdown`. An old
 * job that ends in the month its successor starts (older saved data) does not
 * count that month, so its last month, the exit month, is the month before.
 *
 * A new role at the same employer (a job there with pay that starts in the
 * month this one ends or the month after) is the same employment: holiday pay
 * is earned from the employer, not the role (ferieloven § 10 (1)), and the
 * employment does not end (§ 11 (3)). So the jobs share the last job's id and
 * end date, and the role change is no exit and no job change.
 */
export function jobGrossFor(salaries: SalaryEntry[], jobs: JobEntry[]) {
  const { employment, lastMonth } = employmentsOf(salaries, jobs);
  return (monthKey: string) => activeJobBreakdown(salaries, jobs, monthKey)
    .map(c => {
      const job = c.job && employment(c.job);
      return { jobId: job?.id ?? c.jobId, gross: c.gross, endDate: lastMonth(job) };
    });
}

/** Whether a bonus row gives holiday pay: the user's choice, else yes for a commission and no for the rest. Holiday pay itself never does. */
export const givesHolidayPay = (b: Pick<BonusEntry, 'type' | 'holidayPay'>): boolean =>
  b.type !== 'holiday_pay' && (b.holidayPay ?? b.type === 'commission');

/**
 * Overtime and the bonus rows that give holiday pay (`givesHolidayPay`), for the
 * holiday-pay split, on the employment that paid them, as `jobGrossFor` names
 * it. A row without a job goes to the month's main job (`mainSalaryAt`): of
 * several active jobs, the one with the highest base.
 */
export function jobExtraPay(
  salaries: SalaryEntry[], jobs: JobEntry[], bonuses: readonly BonusEntry[], overtime: readonly OvertimeEntry[],
): JobExtraPay[] {
  const rows = [...bonuses.filter(givesHolidayPay), ...overtime].filter(r => typeof r.date === 'string');
  if (rows.length === 0) return [];
  const { employment, lastMonth } = employmentsOf(salaries, jobs);
  return rows.flatMap(r => {
    const month = r.date.slice(0, 7);
    const jobId = r.jobId || mainSalaryAt(month, salaries, jobs)?.jobId;
    if (!jobId) return [];
    const own = jobs.find(j => j.id === jobId);
    const job = own && employment(own);
    return [{ jobId: job?.id ?? jobId, month, amount: r.amount, endDate: lastMonth(job) }];
  });
}

/** A job's employment (its last role at the same employer) and an employment's last month. */
function employmentsOf(salaries: SalaryEntry[], jobs: JobEntry[]) {
  const lastMonth = (job: JobEntry | undefined): string | null => {
    const end = job?.endDate;
    if (!job || !end) return null;
    const handedOver = job.startDate < end && jobs.some(o =>
      o.id !== job.id && o.startDate === end && o.endDate !== end && salaries.some(s => s.jobId === o.id && s.effectiveDate <= end));
    return handedOver ? addMonthsKey(end, -1) : end;
  };
  const nextRole = (job: JobEntry): JobEntry | undefined => {
    const end = job.endDate;
    if (!end || !employerKey(job)) return undefined;
    return jobs.find(o => o.id !== job.id && o.startDate > job.startDate && employerKey(o) === employerKey(job)
      && (o.startDate === end || o.startDate === addMonthsKey(end, 1)) && salaries.some(s => s.jobId === o.id));
  };
  const employment = (job: JobEntry): JobEntry => {
    let last = job;
    for (let next = nextRole(last); next; next = nextRole(last)) last = next;
    return last;
  };
  return { employment, lastMonth };
}

/** A run of consecutive months in which the same two or more jobs all count. */
export interface JobOverlapRange {
  /** First month of the run ('yyyy-MM'). */
  start: string;
  /** Last month of the run ('yyyy-MM', inclusive). */
  end: string;
  /** The jobs counting in every month of the run. */
  jobIds: string[];
}

/** Safety cap on the scan, so a mistyped far-future date can't loop for ages. */
const MAX_SCAN_MONTHS = 1200;

/**
 * Every run of months where more than one job counts towards gross income,
 * scanned from the first salary up to `untilMonth`, or later when salaries or
 * job dates are set in the future. Uses `activeJobBreakdown`, so it agrees with
 * the summed income month by month. Runs are in chronological order; a change
 * in which jobs overlap starts a new run.
 */
export function jobOverlapRanges(
  salaries: SalaryEntry[],
  jobs: JobEntry[],
  untilMonth: string,
): JobOverlapRange[] {
  if (salaries.length === 0) return [];
  const month7 = (d: string) => d.slice(0, 7);
  let month = salaries.map(s => month7(s.effectiveDate)).reduce((a, b) => (b < a ? b : a));
  let last = untilMonth;
  for (const d of [...salaries.map(s => s.effectiveDate), ...jobs.flatMap(j => [j.startDate, j.endDate ?? ''])]) {
    if (d && month7(d) > last) last = month7(d);
  }

  const ranges: JobOverlapRange[] = [];
  for (let i = 0; i < MAX_SCAN_MONTHS && month <= last; i++, month = addMonthsKey(month, 1)) {
    const active = activeJobBreakdown(salaries, jobs, month);
    if (active.length < 2) continue;
    const jobIds = active.map(c => c.jobId).sort();
    const prev = ranges[ranges.length - 1];
    if (prev && addMonthsKey(prev.end, 1) === month && prev.jobIds.join('|') === jobIds.join('|')) prev.end = month;
    else ranges.push({ start: month, end: month, jobIds });
  }
  return ranges;
}

/**
 * True when salaries have started but no job adds gross income in `monthKey`
 * (every job with a salary has ended). The budget then falls back to the flat
 * monthly `income` field instead of the salary system (`derivedNetMonthlyFor`),
 * which is easy to miss, so the pages warn about it.
 */
export function allSalariedJobsEnded(
  salaries: SalaryEntry[],
  jobs: JobEntry[],
  monthKey: string,
): boolean {
  if (!salaries.some(s => s.effectiveDate <= monthKey)) return false;
  return activeJobBreakdown(salaries, jobs, monthKey).reduce((sum, c) => sum + c.gross, 0) === 0;
}

/** How a salary-change amount is entered when recording a raise/adjustment. */
export type SalaryEntryMode = 'percent' | 'kr' | 'total';

/**
 * The new gross annual for a salary change, given the entry mode and the prior
 * salary it builds on. `percent` grows `prevGross` by `amount`%, `kr` adds
 * `amount` kroner, `total` uses `amount` verbatim. Rounded to whole kroner.
 * `prevGross` is ignored in `total` mode (used when there is no prior salary).
 */
export function computeNewGross(mode: SalaryEntryMode, amount: number, prevGross: number): number {
  if (mode === 'total') return Math.round(amount);
  if (mode === 'kr') return Math.round(prevGross + amount);
  return Math.round(prevGross * (1 + amount / 100));
}

/**
 * The salary entry a raise builds on: the latest one for a job strictly before
 * `month`, ignoring `excludeId` (the entry being edited). Null when the job has
 * no earlier salary — i.e. this is its first (initial) entry.
 */
export function priorSalaryForJob(
  salaries: SalaryEntry[],
  jobId: string,
  month: string,
  excludeId?: string,
): SalaryEntry | null {
  const earlier = salaries.filter(
    s => s.jobId === jobId && s.id !== excludeId && s.effectiveDate < month,
  );
  if (earlier.length === 0) return null;
  return earlier.reduce((a, b) => (a.effectiveDate > b.effectiveDate ? a : b));
}

/**
 * Most recent hours snapshot at the given month; falls back to the contracted
 * hours of the active salary's job, then to a 37.5h default.
 *
 * A snapshot assigned to a specific job (`jobId`) only applies while that job is
 * the active one — otherwise an old job's part-time snapshot would leak into a
 * later, unrelated job's hourly maths. Unassigned snapshots (`jobId` undefined)
 * are global and apply to whichever job is active.
 */
export function hoursAt(
  month: string,
  hoursSnapshots: HoursSnapshot[],
  jobs: JobEntry[],
  salary: SalaryEntry | null,
): number {
  const jobId = salary?.jobId;
  const snap = hoursSnapshots
    .filter(h => h.periodMonth <= month && (h.jobId == null || h.jobId === jobId))
    .reduce<HoursSnapshot | null>((a, b) => (a && a.periodMonth > b.periodMonth ? a : b), null);
  if (snap) return snap.actualHoursPerWeek;
  if (salary) {
    const job = jobs.find(j => j.id === salary.jobId);
    if (job) return job.contractedHoursPerWeek;
  }
  return 37.5;
}

/**
 * The job an unassigned hours snapshot belongs to: the main job of its month
 * (`mainSalaryAt`, the same salary `hoursAt` is evaluated against). Undefined when
 * no salary was active then, so the snapshot stays unassigned.
 */
export function jobIdForHoursSnapshot(snapshot: HoursSnapshot, salaries: SalaryEntry[], jobs: JobEntry[]): string | undefined {
  return mainSalaryAt(snapshot.periodMonth, salaries, jobs)?.jobId || undefined;
}

/**
 * Split a job's rows (salaries, bonuses, overtime or hours) from the rest when
 * the job is deleted: `removed` are the rows linked to `jobId`, which go with
 * the job; `kept` are other jobs' rows and unassigned rows.
 */
export function splitJobRows<T extends { jobId?: string | null }>(rows: T[], jobId: string): { kept: T[]; removed: T[] } {
  const kept: T[] = [];
  const removed: T[] = [];
  for (const row of rows) (row.jobId === jobId ? removed : kept).push(row);
  return { kept, removed };
}

/** One month of the salary series, as far as the CPI comparison is concerned. */
export interface SalaryCpiPoint {
  totalAnnual: number;
  /**
   * SSB's CPI index for the month. Null/absent for months SSB hasn't published
   * yet — both spellings occur across the callers, and both are falsy, which is
   * exactly what the pairing check below tests for.
   */
  cpiIndex?: number | null;
}

/**
 * Year-over-year salary growth, and the CPI growth to compare it against.
 *
 * The CPI side is anchored on the newest month that actually HAS an index,
 * not on the newest month of the series. SSB publishes a month's CPI about ten
 * days after that month ends, so the last month or two of the series never has
 * one. Reading `cpiIndex` straight off the final point yields undefined, and
 * treating that as 0 asserts that inflation was flat — which silently inflates
 * the "beats CPI" gap and states something false about the user's money.
 *
 * `cpi` is null when no comparable pair exists, so callers can omit the
 * comparison rather than present a wrong one. Returns null when the series is
 * too short to span a year.
 */
export function salaryVsCpiYoy(series: SalaryCpiPoint[]): { salary: number; cpi: number | null } | null {
  if (series.length < 13) return null;
  const last = series[series.length - 1];
  const prior = series[series.length - 13];
  const salary = prior.totalAnnual > 0 ? ((last.totalAnnual / prior.totalAnnual) - 1) * 100 : 0;

  let cpi: number | null = null;
  for (let i = series.length - 1; i >= 12; i--) {
    const now = series[i].cpiIndex;
    const then = series[i - 12].cpiIndex;
    if (now && then) { cpi = ((now / then) - 1) * 100; break; }
  }
  return { salary, cpi };
}
