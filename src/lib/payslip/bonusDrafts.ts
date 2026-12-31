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
  /** A bonus of the same amount is already stored in the month: not saved again. */
  registered: boolean;
  /** The stored commission of the month that stands for this line, when its amount differs. */
  storedAmount?: number;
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
 * when a stored bonus dated in the same month has the same amount; each stored
 * bonus answers for one line only, so two equal lines need two stored bonuses.
 * A commission line with no equal amount is also `registered` when the month has
 * a stored commission left: a typed amount can differ from the slip's, and
 * saving both would count the commission twice.
 * Returns [] when `month` is not 'YYYY-MM'. Pure.
 */
export function payslipBonusDrafts(
  slip: { month: string; payDate: string | null; employer: string; bonuses: readonly PayslipBonus[] },
  jobs: readonly JobEntry[],
  existing: readonly BonusEntry[],
  payday: number,
): PayslipBonusDraft[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(slip.month) || slip.bonuses.length === 0) return [];
  const pool = existing.filter((b) => typeof b.date === 'string' && b.date.startsWith(`${slip.month}-`));
  const date = dateFor(slip.month, slip.payDate, payday);
  const jobId = jobFor(slip.month, slip.employer, jobs);
  const drafts = slip.bonuses.map((line): PayslipBonusDraft => {
    const hit = pool.findIndex((b) => Math.abs(b.amount - line.amount) < 0.005);
    if (hit !== -1) pool.splice(hit, 1);
    return { text: line.text, amount: line.amount, type: guessBonusType(line.text), date, jobId, registered: hit !== -1 };
  });
  return drafts.map((d) => {
    if (d.registered || d.type !== 'commission') return d;
    // Another employer's commission says nothing about this slip's.
    const hit = pool.findIndex((b) => b.type === 'commission' && (!b.jobId || !jobId || b.jobId === jobId));
    if (hit === -1) return d;
    const [stored] = pool.splice(hit, 1);
    return { ...d, registered: true, storedAmount: stored.amount };
  });
}
