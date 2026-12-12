// Read-only advice that depends on the risk profile (see bufferBandFor):
// cash to hold before a planned income change, and when to move the money for
// a fund goal toward lower-risk funds. Both are shown in the app and in
// get_overview view recommendations.

import type { GoalSource, JobEntry } from '../context/FinanceContext';
import { addMonthsKey } from './date';
import { bufferBandFor, incomeStabilityOf, riskProfileOf, type Profile, type RiskProfile } from './profile';
import { monthDiff } from './property';
import { isValidYearMonth } from './validators';

/** How far ahead a dated job start or end counts as a planned income change. */
export const INCOME_CHANGE_HORIZON_MONTHS = 24;

export interface IncomeChangeBuffer {
  /** The month the income changes: a job's start month or the month after its last month. */
  changeMonth: string;
  /** 'jobStart': a job starts with no other job active; 'jobEnd': the last
   *  active job ends with nothing after it; 'jobChange': a job ends and another
   *  takes over within a month of it. */
  kind: 'jobStart' | 'jobEnd' | 'jobChange';
  /** Months from now until the change: at least 1, as a start counts only
   *  after this month and an end changes the income the month after. */
  monthsUntil: number;
  /** Months of essential expenses to hold around the change (the variable-income band minimum). */
  minMonths: number;
  /** Kroner the buffer should hold before the change. */
  targetAmount: number;
  /** Kroner still missing (0 when the buffer already covers it). */
  shortfall: number;
  /** Monthly set-aside that reaches the target by the change month, rounded up to 100 kr. 0 when nothing is missing. */
  suggestedMonthly: number;
  /** False when the set-aside is more than the monthly surplus: the target
   *  cannot be reached in time, and the shortfall is the figure to show. */
  reachable: boolean;
}

const ym = (s: string | null | undefined): string | null => {
  const k = s?.slice(0, 7) ?? '';
  return isValidYearMonth(k) ? k : null;
};

function activeIn(j: JobEntry, month: string): boolean {
  const start = ym(j.startDate);
  const end = ym(j.endDate);
  return start !== null && start <= month && (end === null || end >= month);
}

/**
 * Cash to hold before a planned income change. The app has no separate
 * "going self-employed" date, so the dated signal is the job list. Only a
 * change that puts the main income at risk counts:
 * - a job start when no other job is active that month ('jobStart'), or when
 *   it replaces a job that ends within a month of the start ('jobChange');
 * - a job end when no other job is active the month after and no job takes
 *   over ('jobEnd'), and not when the end is at or after the retirement year.
 * A side job that starts or ends while another job goes on does not count.
 * Around such a change the income is uncertain (a gap, a probation period, or
 * a new business with no steady pay yet), so the target uses the
 * variable-income band for the risk profile (bufferBandFor with
 * incomeStability 'variable': 6 months for medium, 9 for low).
 *
 * Only the nearest change within INCOME_CHANGE_HORIZON_MONTHS counts. Returns
 * null with no such change, with no essential expenses, or when the stored
 * income stability is already 'variable' (the normal band covers it then).
 */
export function incomeChangeBuffer(args: {
  jobs: readonly JobEntry[];
  bufferBalance: number;
  monthlyEssential: number;
  /** Income minus consumption a month (savingsBase): the most that can be set aside. */
  monthlySurplus: number;
  profile: Profile | undefined;
  monthKey: string;
  /** The year the user retires (pension birth year + retirement age); 0 or missing = unknown. */
  retirementYear?: number;
}): IncomeChangeBuffer | null {
  const { jobs, monthlyEssential, profile, monthKey } = args;
  if (!(monthlyEssential > 0) || incomeStabilityOf(profile) === 'variable') return null;
  const changes: { month: string; kind: IncomeChangeBuffer['kind'] }[] = [];
  for (const j of jobs) {
    const others = jobs.filter(k => k !== j);
    const start = ym(j.startDate);
    if (start && start > monthKey) {
      const replaces = others.some(k => {
        const end = ym(k.endDate);
        return end !== null && Math.abs(monthDiff(addMonthsKey(start, -1), end)) <= 1;
      });
      if (replaces) changes.push({ month: start, kind: 'jobChange' });
      else if (!others.some(k => activeIn(k, start))) changes.push({ month: start, kind: 'jobStart' });
    }
    const end = ym(j.endDate);
    if (end && end >= monthKey) {
      const stops = addMonthsKey(end, 1);
      const retiring = (args.retirementYear ?? 0) > 0 && Number(stops.slice(0, 4)) >= (args.retirementYear ?? 0);
      const takenOver = others.some(k => {
        const s = ym(k.startDate);
        return s !== null && Math.abs(monthDiff(stops, s)) <= 1;
      });
      // A take-over is counted once, as the new job's 'jobChange'.
      if (!retiring && !takenOver && !others.some(k => activeIn(k, stops))) changes.push({ month: stops, kind: 'jobEnd' });
    }
  }
  const next = changes
    .filter(c => monthDiff(monthKey, c.month) <= INCOME_CHANGE_HORIZON_MONTHS)
    .sort((a, b) => a.month.localeCompare(b.month))[0];
  if (!next) return null;
  const monthsUntil = monthDiff(monthKey, next.month);
  const { minMonths } = bufferBandFor({ ...profile, incomeStability: 'variable' });
  const targetAmount = Math.round(minMonths * monthlyEssential);
  const buffer = Number.isFinite(args.bufferBalance) ? args.bufferBalance : 0;
  const shortfall = Math.max(0, Math.round(targetAmount - buffer));
  const suggestedMonthly = shortfall > 0 ? Math.ceil(shortfall / Math.max(1, monthsUntil) / 100) * 100 : 0;
  const surplus = Number.isFinite(args.monthlySurplus) ? Math.max(0, args.monthlySurplus) : 0;
  return {
    changeMonth: next.month, kind: next.kind, monthsUntil, minMonths, targetAmount, shortfall, suggestedMonthly,
    reachable: suggestedMonthly <= surplus,
  };
}

/**
 * Years before a goal's deadline to start moving the money for the goal from
 * equity funds toward lower-risk funds, per risk profile. The common guidance
 * is that money needed within about 3 years should mostly be out of equity
 * funds, because a market fall can take years to recover. The glide path here:
 * the equity share falls in a straight line from 100 % at the start to 0 % one
 * year before the deadline, and the last year the money sits in interest funds
 * or on an account. 'medium' (and unset) starts 5 years before, so the share
 * is down to half 3 years before; 'low' starts at 7 and 'high' at 3.
 */
export const GLIDE_START_YEARS: Record<RiskProfile, number> = { low: 7, medium: 5, high: 3 };
/** Months before the deadline the money for the goal should be out of equity funds. */
export const GLIDE_SAFE_MONTHS = 12;

export interface GoalGlidePath {
  /** 'hold': before the glide path; 'shift': moving out of equity funds;
   *  'safe': the last year, no equity funds; 'due': the deadline month or the month after. */
  phase: 'hold' | 'shift' | 'safe' | 'due';
  glideStartYears: number;
  /** The month the glide path starts. */
  startMonth: string;
  /** Months until the deadline (negative when past). */
  monthsLeft: number;
  /** Highest share of the money for THIS goal to keep in equity funds now,
   *  0-100. The app cannot see the fund mix the user holds, so this is the
   *  advice only, not a comparison. */
  maxEquityPct: number;
}

/**
 * The glide path for a goal funded by the fund portfolio (source 'portfolio')
 * with a deadline. Null for other goals, without a valid deadline, for a
 * completed goal, or more than one month past the deadline.
 */
export function goalGlidePath(
  goal: { source: GoalSource; deadline?: string; target: number },
  current: number,
  profile: Profile | undefined,
  monthKey: string,
): GoalGlidePath | null {
  if (goal.source !== 'portfolio' || !goal.deadline || !isValidYearMonth(goal.deadline)) return null;
  if (current >= goal.target) return null;
  const monthsLeft = monthDiff(monthKey, goal.deadline);
  if (monthsLeft < -1) return null;
  const glideStartYears = GLIDE_START_YEARS[riskProfileOf(profile) ?? 'medium'];
  const glideMonths = glideStartYears * 12;
  const startMonth = addMonthsKey(goal.deadline, -glideMonths);
  const base = { glideStartYears, startMonth, monthsLeft };
  if (monthsLeft <= 0) return { ...base, phase: 'due', maxEquityPct: 0 };
  if (monthsLeft <= GLIDE_SAFE_MONTHS) return { ...base, phase: 'safe', maxEquityPct: 0 };
  if (monthsLeft >= glideMonths) return { ...base, phase: 'hold', maxEquityPct: 100 };
  const pct = Math.round((100 * (monthsLeft - GLIDE_SAFE_MONTHS)) / (glideMonths - GLIDE_SAFE_MONTHS));
  return { ...base, phase: 'shift', maxEquityPct: pct };
}

/** The year the user retires: pension birth year + retirement age (default 67), or 0 when the birth year is unknown. */
export function retirementYearOf(pension: { birthYear?: number; retirementAge?: number } | undefined): number {
  const born = pension?.birthYear ?? 0;
  if (!(born > 1900)) return 0;
  const age = pension?.retirementAge;
  return born + (typeof age === 'number' && age > 0 ? age : 67);
}
