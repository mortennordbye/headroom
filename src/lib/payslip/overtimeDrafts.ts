import type { JobEntry, OvertimeEntry } from '../../context/FinanceContext';
import type { PayslipOvertime } from './types';
import { dateFor, jobFor, matchMonthTotal, onActiveJobInstead, pairAmount, type MonthMatch } from './bonusDrafts';

/** One overtime or on-call line of an imported payslip, ready to be saved as overtime. */
export interface PayslipOvertimeDraft extends PayslipOvertime, MonthMatch {
  /** 'YYYY-MM-DD' the overtime is saved on. */
  date: string;
  /** The job it is saved on; null = unassigned. */
  jobId: string | null;
  /** The job's yearly on-call pay already counts this on-call line, so it is not saved unless the user asks. */
  covered: boolean;
}

/**
 * The overtime and on-call lines of one payslip as overtime to save, dated when
 * they are paid, as the bonus lines. Equal amounts stored in the month are
 * paired one to one, the same kind first. When both sides still have overtime
 * after that, none of those lines is saved: one typed total can stand for
 * several lines, and the draft tells both totals. Stored on-call pay stands for
 * on-call lines only, and a line the yearly on-call pay covers is left out of
 * the total of the rest. Returns [] when `month` is not 'YYYY-MM'. Pure.
 */
export function payslipOvertimeDrafts(
  slip: { month: string; payDate: string | null; employer: string; overtime: readonly PayslipOvertime[] },
  jobs: readonly JobEntry[],
  existing: readonly OvertimeEntry[],
  payday: number,
): PayslipOvertimeDraft[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(slip.month) || slip.overtime.length === 0) return [];
  const date = dateFor(slip.month, slip.payDate, payday);
  const jobId = jobFor(slip.month, slip.employer, jobs);
  // With no certain job, any active job's yearly on-call pay may hold the line.
  const onCallCounted = jobs.some((j) => (j.onCallAnnual ?? 0) > 0
    && (jobId ? j.id === jobId : j.startDate <= slip.month && (j.endDate == null || j.endDate >= slip.month)));
  const drafts = slip.overtime.map((line): PayslipOvertimeDraft => (
    { ...line, date, jobId, covered: line.kind !== 'overtime' && onCallCounted, registered: false }
  ));
  // Another job's overtime says nothing about this slip's.
  const inMonth = existing.filter((o) => typeof o.date === 'string' && o.date.startsWith(`${slip.month}-`));
  let pool = inMonth.filter((o) => !o.jobId || !jobId || o.jobId === jobId);
  const isOnCall = (r: { kind?: string }) => r.kind === 'onCall';
  for (const d of drafts) pool = pairAmount(d, pool, (o) => isOnCall(o) === isOnCall(d));
  for (const d of drafts) pool = pairAmount(d, pool);
  // But an equal amount on the active job can be this final payout, saved there before.
  let moved = inMonth.filter(onActiveJobInstead(slip.month, jobId, jobs));
  for (const d of drafts) moved = pairAmount(d, moved);
  matchMonthTotal(drafts.filter(isOnCall), pool.filter(isOnCall));
  matchMonthTotal(drafts.filter((d) => !d.covered), pool.filter((o) => !isOnCall(o)));
  return drafts;
}

/**
 * The stored row for a draft, or null while its hours or amount are not known.
 * `hours` on a stored row are hours worked, and the Salary page divides pay by
 * them. Being on call is not work, so an on-call line is saved with 0 hours (as
 * the job's yearly on-call pay adds none); `notes` keeps what the slip said.
 * Work on a call-out is overtime. Not in the budget income: the slip's net pay, set for the month, holds it.
 */
export function overtimeEntryOf(d: PayslipOvertimeDraft, notes: string): Omit<OvertimeEntry, 'id'> | null {
  const hours = d.kind === 'onCall' ? 0 : d.hours;
  if (hours == null || !Number.isFinite(hours) || hours < 0 || !Number.isFinite(d.amount) || d.amount <= 0) return null;
  return { date: d.date, hours, amount: d.amount, ...(d.kind === 'onCall' ? { kind: 'onCall' as const } : {}), jobId: d.jobId ?? undefined, includeInBudget: false, notes };
}
