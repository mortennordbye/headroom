// Read-only advice that depends on the risk profile (see bufferBandFor):
// cash to hold before a planned income change, and when to move a fund goal
// toward lower-risk funds. Both are shown in the app and in get_recommendations.

import type { GoalSource, JobEntry } from '../context/FinanceContext';
import { addMonthsKey } from './date';
import { bufferBandFor, type Profile, type RiskProfile } from './profile';
import { monthDiff } from './property';
import { isValidYearMonth } from './validators';

/** How far ahead a dated job start or end counts as a planned income change. */
export const INCOME_CHANGE_HORIZON_MONTHS = 24;

export interface IncomeChangeBuffer {
  /** The month the income changes: a job's start month or the month after its last month. */
  changeMonth: string;
  /** 'jobChange' when one job ends and another starts in the same month. */
  kind: 'jobStart' | 'jobEnd' | 'jobChange';
  /** Months from now until the change (0 = this month). */
  monthsUntil: number;
  /** Months of essential expenses to hold around the change (the variable-income band minimum). */
  minMonths: number;
  /** Kroner the buffer should hold before the change. */
  targetAmount: number;
  /** Kroner still missing (0 when the buffer already covers it). */
  shortfall: number;
  /** Monthly set-aside that reaches the target by the change month, rounded up to 100 kr. 0 when nothing is missing. */
  suggestedMonthly: number;
}

/**
 * Cash to hold before a planned income change. The app has no separate
 * "going self-employed" date, so the dated signal is the job list: a job that
 * starts in a future month, or a current job with an end month. Around such a
 * change the income is uncertain (a gap between jobs, a probation period, or a
 * new business with no steady pay yet), so the buffer target uses the
 * variable-income band for the user's risk profile (bufferBandFor with
 * incomeStability 'variable': 6 months for medium, 9 for low).
 * Only the nearest change within INCOME_CHANGE_HORIZON_MONTHS counts. Returns
 * null with no such change or with no essential expenses to cover.
 */
export function incomeChangeBuffer(
  jobs: readonly JobEntry[],
  bufferBalance: number,
  monthlyEssential: number,
  profile: Profile | undefined,
  monthKey: string,
): IncomeChangeBuffer | null {
  if (!(monthlyEssential > 0)) return null;
  const changes: { month: string; kind: IncomeChangeBuffer['kind'] }[] = [];
  for (const j of jobs) {
    if (isValidYearMonth(j.startDate?.slice(0, 7) ?? '') && j.startDate.slice(0, 7) > monthKey) {
      changes.push({ month: j.startDate.slice(0, 7), kind: 'jobStart' });
    }
    const end = j.endDate?.slice(0, 7) ?? '';
    // endDate is the last month worked; the income stops the month after.
    if (isValidYearMonth(end) && end >= monthKey) changes.push({ month: addMonthsKey(end, 1), kind: 'jobEnd' });
  }
  const next = changes
    .filter(c => monthDiff(monthKey, c.month) <= INCOME_CHANGE_HORIZON_MONTHS)
    .sort((a, b) => a.month.localeCompare(b.month))[0];
  if (!next) return null;
  const sameMonth = new Set(changes.filter(c => c.month === next.month).map(c => c.kind));
  const kind: IncomeChangeBuffer['kind'] = sameMonth.size > 1 ? 'jobChange' : next.kind;
  const monthsUntil = Math.max(0, monthDiff(monthKey, next.month));
  const { minMonths } = bufferBandFor({ ...profile, incomeStability: 'variable' });
  const targetAmount = Math.round(minMonths * monthlyEssential);
  const buffer = Number.isFinite(bufferBalance) ? bufferBalance : 0;
  const shortfall = Math.max(0, Math.round(targetAmount - buffer));
  const suggestedMonthly = shortfall > 0 ? Math.ceil(shortfall / Math.max(1, monthsUntil) / 100) * 100 : 0;
  return { changeMonth: next.month, kind, monthsUntil, minMonths, targetAmount, shortfall, suggestedMonthly };
}

/**
 * Years before a goal's deadline to start moving its money from equity funds
 * to lower-risk funds (interest or money-market funds), per risk profile.
 * Common guidance is to keep money needed within about 3 years out of equity
 * funds, because a market fall can take years to recover. 'medium' (and unset)
 * uses that 3 years; 'low' starts at 5 to lock in more of the gain early;
 * 'high' waits until 2 years and accepts more risk of a late fall.
 */
export const GLIDE_START_YEARS: Record<RiskProfile, number> = { low: 5, medium: 3, high: 2 };

export interface GoalGlidePath {
  /** 'hold': before the glide path; 'shift': inside it; 'due': the deadline is here or past. */
  phase: 'hold' | 'shift' | 'due';
  glideStartYears: number;
  /** The month the glide path starts. */
  startMonth: string;
  /** Months until the deadline (negative when past). */
  monthsLeft: number;
  /** Highest share in equity funds the advice allows now, 0-100. It falls in a
   *  straight line from 100 at the start month to 0 at the deadline. */
  maxEquityPct: number;
}

/**
 * The glide path for a goal funded by the fund portfolio (source 'portfolio')
 * with a deadline. Null for other goals or without a valid deadline.
 */
export function goalGlidePath(
  goal: { source: GoalSource; deadline?: string },
  profile: Profile | undefined,
  monthKey: string,
): GoalGlidePath | null {
  if (goal.source !== 'portfolio' || !goal.deadline || !isValidYearMonth(goal.deadline)) return null;
  const risk = profile?.riskProfile;
  const glideStartYears = risk === 'low' || risk === 'high' ? GLIDE_START_YEARS[risk] : GLIDE_START_YEARS.medium;
  const glideMonths = glideStartYears * 12;
  const monthsLeft = monthDiff(monthKey, goal.deadline);
  const startMonth = addMonthsKey(goal.deadline, -glideMonths);
  if (monthsLeft <= 0) return { phase: 'due', glideStartYears, startMonth, monthsLeft, maxEquityPct: 0 };
  if (monthsLeft >= glideMonths) return { phase: 'hold', glideStartYears, startMonth, monthsLeft, maxEquityPct: 100 };
  return { phase: 'shift', glideStartYears, startMonth, monthsLeft, maxEquityPct: Math.round((100 * monthsLeft) / glideMonths) };
}
