import type { BonusEntry, BonusType, JobEntry } from '../../context/FinanceContext';
import type { PayslipBonus } from './types';
import { addMonthsKey } from '../date';
import { guessBonusType } from './bonusType';

/** How a payslip line compares with the rows already stored in its month. */
export interface MonthMatch {
  /** The month already has this line, or a stored total that stands for it: not saved again. */
  registered: boolean;
  /** Set when no single stored row has the line's amount: the job's stored total in the month
   *  that stands for it, and what the slip's lines for it add up to. */
  storedAmount?: number;
  slipAmount?: number;
}

/** One bonus line of an imported payslip, ready to be saved as a bonus. */
export interface PayslipBonusDraft extends MonthMatch {
  text: string;
  amount: number;
  /** The type the line's text points to (the user can change it). */
  type: BonusType;
  /** 'YYYY-MM-DD' the bonus is saved on. */
  date: string;
  /** The job it is saved on; null = unassigned. */
  jobId: string | null;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

const activeJobs = (month: string, jobs: readonly JobEntry[]): JobEntry[] =>
  jobs.filter((j) => j.startDate <= month && (j.endDate == null || j.endDate >= month));

/**
 * Whether a stored row is a final payout on the wrong job: the slip is for a job
 * that has ended (`jobId`), and the row is on one active in the month. Imports
 * used to save it there, so a row with exactly the line's amount is that line.
 */
export function onActiveJobInstead(month: string, jobId: string | null, jobs: readonly JobEntry[]): (row: { jobId?: string }) => boolean {
  const active = new Set(activeJobs(month, jobs).map((j) => j.id));
  return (row) => jobId !== null && !active.has(jobId) && row.jobId !== undefined && active.has(row.jobId);
}

/** How many months after a job's end its employer may still pay the last of it. */
const FINAL_PAY_MONTHS = 3;

/**
 * The job a payslip's pay belongs to: the active job in `month` whose employer
 * name and the slip's contain each other. When no active one does, a job of
 * that employer that ended at most `FINAL_PAY_MONTHS` before (a final payout).
 * With no name to go by, the one active job, or null when there are several.
 */
export function jobFor(month: string, employer: string, jobs: readonly JobEntry[]): string | null {
  const active = activeJobs(month, jobs);
  const slip = norm(employer);
  const sameEmployer = (j: JobEntry) => {
    const name = norm(j.employer);
    return slip !== '' && name !== '' && (slip.includes(name) || name.includes(slip));
  };
  const named = active.filter(sameEmployer);
  if (named.length === 1) return named[0].id;
  if (named.length === 0) {
    const ended = jobs
      .filter((j) => j.endDate != null && j.endDate < month && j.endDate >= addMonthsKey(month, -FINAL_PAY_MONTHS) && sameEmployer(j))
      .sort((a, b) => b.endDate!.localeCompare(a.endDate!));
    if (ended.length > 0) return ended[0].id;
  }
  return active.length === 1 ? active[0].id : null;
}

/**
 * The date a payslip's bonus is saved on: the slip's pay date, else the
 * payday in the month (capped at its last day), else the month's last day.
 */
export function dateFor(month: string, payDate: string | null, payday: number): string {
  if (payDate && payDate.startsWith(month)) return payDate;
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  const day = payday >= 1 ? Math.min(Math.floor(payday), last) : last;
  return `${month}-${String(day).padStart(2, '0')}`;
}

/**
 * Marks a line registered when a stored row that `fits` has the same amount.
 * Returns the rows left, without the one that answered.
 */
export function pairAmount<S extends { amount: number }>(
  d: MonthMatch & { amount: number }, stored: readonly S[], fits: (row: S) => boolean = () => true,
): S[] {
  const hit = d.registered ? undefined : stored.find((r) => fits(r) && Math.abs(r.amount - d.amount) < 0.005);
  if (hit) d.registered = true;
  return stored.filter((r) => r !== hit);
}

/**
 * Compares the lines left with the stored rows left as the month's total. When
 * both sides have some, every line is marked registered, with both totals.
 * Returns whether it did.
 */
export function matchMonthTotal(drafts: readonly (MonthMatch & { amount: number })[], stored: readonly { amount: number }[]): boolean {
  const sum = (rows: readonly { amount: number }[]) => Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
  const left = drafts.filter((d) => !d.registered);
  if (left.length === 0 || stored.length === 0) return false;
  const totals = { storedAmount: sum(stored), slipAmount: sum(left) };
  left.forEach((d) => Object.assign(d, { registered: true, ...totals }));
  return true;
}

/**
 * The bonus lines of one payslip as bonuses to save. A line is `registered`
 * when a stored bonus dated in the same month has the same amount, on the same
 * job or with no job on one side; a row of the same type is taken first. Each
 * stored bonus answers for one line only, so two equal lines need two of them.
 *
 * Commission is compared first, and as the month's total for the slip's job: one
 * stored amount can be two lines on the slip and the other way round, and a
 * typed amount can differ from the slip's. When both sides still have commission
 * after equal amounts are paired, none of those lines is saved, because it would
 * count the same commission twice; the draft tells both totals.
 * A final payout also pairs with an equal amount on the job active that month
 * (`onActiveJobInstead`). Returns [] when `month` is not 'YYYY-MM'. Pure.
 */
export function payslipBonusDrafts(
  slip: { month: string; payDate: string | null; employer: string; bonuses: readonly PayslipBonus[] },
  jobs: readonly JobEntry[],
  existing: readonly BonusEntry[],
  payday: number,
): PayslipBonusDraft[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(slip.month) || slip.bonuses.length === 0) return [];
  let pool = existing.filter((b) => typeof b.date === 'string' && b.date.startsWith(`${slip.month}-`));
  const date = dateFor(slip.month, slip.payDate, payday);
  const jobId = jobFor(slip.month, slip.employer, jobs);
  const drafts = slip.bonuses.map((line): PayslipBonusDraft => (
    { text: line.text, amount: line.amount, type: guessBonusType(line.text), date, jobId, registered: false }
  ));
  // Pairs a line with a stored bonus of the same amount, and takes both out.
  const pair = (d: PayslipBonusDraft, fits: (b: BonusEntry) => boolean) => { pool = pairAmount(d, pool, fits); };

  // Another job's bonus says nothing about this slip's.
  const own = (b: BonusEntry) => !b.jobId || !jobId || b.jobId === jobId;
  const moved = onActiveJobInstead(slip.month, jobId, jobs);
  const ownCommission = (b: BonusEntry) => b.type === 'commission' && own(b);
  const commissions = drafts.filter((d) => d.type === 'commission');
  commissions.forEach((d) => pair(d, ownCommission));
  commissions.forEach((d) => pair(d, (b) => b.type === 'commission' && moved(b)));
  if (matchMonthTotal(commissions, pool.filter(ownCommission))) pool = pool.filter((b) => !ownCommission(b));
  drafts.forEach((d) => pair(d, (b) => own(b) && b.type === d.type));
  drafts.forEach((d) => pair(d, own));
  drafts.forEach((d) => pair(d, (b) => moved(b) && b.type === d.type));
  drafts.forEach((d) => pair(d, moved));
  return drafts;
}
