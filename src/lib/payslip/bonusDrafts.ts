import type { BonusEntry, BonusType, JobEntry } from '../../context/FinanceContext';
import type { PayslipBonus } from './types';
import { guessBonusType } from './bonusType';

/** One bonus line of an imported payslip, ready to be saved as a bonus. */
export interface PayslipBonusDraft {
  text: string;
  amount: number;
  /** The type the line's text points to (the user can change it). */
  type: BonusType;
  /** 'YYYY-MM-DD' the bonus is saved on. */
  date: string;
  /** The job it is saved on; null = unassigned. */
  jobId: string | null;
  /** The month already has this bonus, or commission that stands for it: not saved again. */
  registered: boolean;
  /** Set when no single stored row has the line's amount: the job's stored commission in the month
   *  that stands for it, and what the slip's lines for it add up to. */
  storedAmount?: number;
  slipAmount?: number;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The job a payslip's bonus belongs to: the one job active in `month`, or,
 * when several are (a job change month), the one whose employer name and the
 * slip's employer name contain each other. Null when none fits.
 */
function jobFor(month: string, employer: string, jobs: readonly JobEntry[]): string | null {
  const active = jobs.filter((j) => j.startDate <= month && (j.endDate == null || j.endDate >= month));
  if (active.length === 1) return active[0].id;
  const slip = norm(employer);
  const named = slip ? active.filter((j) => {
    const name = norm(j.employer);
    return name !== '' && (slip.includes(name) || name.includes(slip));
  }) : [];
  return named.length === 1 ? named[0].id : null;
}

/**
 * The date a payslip's bonus is saved on: the slip's pay date, else the
 * payday in the month (capped at its last day), else the month's last day.
 */
function dateFor(month: string, payDate: string | null, payday: number): string {
  if (payDate && payDate.startsWith(month)) return payDate;
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  const day = payday >= 1 ? Math.min(Math.floor(payday), last) : last;
  return `${month}-${String(day).padStart(2, '0')}`;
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
 * Returns [] when `month` is not 'YYYY-MM'. Pure.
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
  const pair = (d: PayslipBonusDraft, fits: (b: BonusEntry) => boolean) => {
    const hit = d.registered ? undefined : pool.find((b) => fits(b) && Math.abs(b.amount - d.amount) < 0.005);
    if (!hit) return;
    pool = pool.filter((b) => b !== hit);
    d.registered = true;
  };
  const sum = (rows: readonly { amount: number }[]) => Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100;

  // Another job's bonus says nothing about this slip's.
  const own = (b: BonusEntry) => !b.jobId || !jobId || b.jobId === jobId;
  const ownCommission = (b: BonusEntry) => b.type === 'commission' && own(b);
  const commissions = drafts.filter((d) => d.type === 'commission');
  commissions.forEach((d) => pair(d, ownCommission));
  const linesLeft = commissions.filter((d) => !d.registered);
  const storedLeft = pool.filter(ownCommission);
  if (linesLeft.length > 0 && storedLeft.length > 0) {
    const [storedAmount, slipAmount] = [sum(storedLeft), sum(linesLeft)];
    linesLeft.forEach((d) => Object.assign(d, { registered: true, storedAmount, slipAmount }));
    pool = pool.filter((b) => !storedLeft.includes(b));
  }
  drafts.forEach((d) => pair(d, (b) => own(b) && b.type === d.type));
  drafts.forEach((d) => pair(d, own));
  return drafts;
}
