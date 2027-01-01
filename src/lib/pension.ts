// Pension wealth projection, shared by PensionPage (year-by-year series) and
// ForecastPage (final value only). Pure + unit-tested. Contributions land at the
// END of each year and then grow; the closed form matches the iterative
// year-by-year recurrence `next = prev * (1 + r) + contribution`.

import { folketrygdParamsFor } from './folketrygd';
import { addMonthsKey } from './date';
import { foreignAccountsBalance, foreignAccountsTotal, type ForeignPension, type ForeignPensionPerson } from './foreignPension';
import { activeJobBreakdown, employerKey } from './salary';
import type { BonusEntry, JobEntry, OvertimeEntry, SalaryEntry } from '../context/FinanceContext';

/** OTP contributions are calculated on pay up to 12G (innskuddspensjonsloven § 5-2). */
export const OTP_CONTRIBUTION_CAP_G = 12;

/** The pay (kr) above which no OTP contribution is due: 12G for `year`. */
export function otpContributionCap(year: number): number {
  return OTP_CONTRIBUTION_CAP_G * folketrygdParamsFor(year).grunnbelop;
}

/**
 * Annual OTP contribution (employer + employee) at `totalPct` percent of
 * pensionable income, with the base capped at 12G for `year`.
 */
export function otpAnnualContribution(pensionableIncome: number, totalPct: number, year: number): number {
  const base = Math.min(Math.max(0, pensionableIncome), otpContributionCap(year));
  return base * totalPct / 100;
}

/** A bonus or overtime payment as the OTP base counts it. Overtime has no `type`. */
export type OtpPay = { date: string; amount: number; type?: string };

/** The `Pension` settings that decide which pay is in the OTP base. */
export interface OtpBaseScheme {
  otpIncludesBonuses?: boolean;
  otpIncludesOvertime?: boolean;
  /** Read as `!== false`: on-call counts unless the plan leaves it out. */
  otpIncludesOnCall?: boolean;
  /** Read as `=== true`: the base is last year's pay (see `otpPayBasis`). */
  otpUsesLastYearPay?: boolean;
  otpJobId?: string;
}

/**
 * `scheme` with a job link that names no job in `jobs` dropped, so a link left
 * over from an import or a deleted job reads as unset (every job's pay) rather
 * than silently counting nothing. Every caller resolves the link through this.
 */
export function otpSchemeFor<S extends OtpBaseScheme>(scheme: S, jobs: readonly { id: string }[]): S {
  if (!scheme.otpJobId || jobs.some(j => j.id === scheme.otpJobId)) return scheme;
  return { ...scheme, otpJobId: undefined };
}

/**
 * The bonus and overtime payments the scheme counts in the OTP base. By law the
 * base is all pay received in the contribution year (innskuddspensjonsloven
 * § 5-5 første ledd), overtime included, but a scheme may leave out varying or
 * temporary supplements (§ 5-5 annet ledd bokstav a), and many base it on fixed
 * salary. Commission (a bonus row of type `commission`) is pay from the company
 * like the rest, and it varies, so it follows the bonus choice.
 * So bonuses count only with `otpIncludesBonuses` and overtime only with
 * `otpIncludesOvertime` (both read as `=== true`). An overtime row of kind
 * `onCall` is on-call pay, so it follows `otpIncludesOnCall` as the job's yearly
 * on-call pay does. With `otpJobId` set only pay
 * from that job counts, since the scheme is that employer's, and a payment not
 * linked to a job is left out; without it every job's payments count.
 *
 * The link does not narrow fixed pay or on-call. Each employer with an OTP duty
 * pays on its own fixed pay, and the app holds all of it as one balance and one
 * rate, so leaving a second job's fixed pay out would drop a contribution that is
 * paid. It would also make the base 0 from the month the linked job ends until
 * the user links the new one. Bonuses and overtime are what plans treat
 * differently, so only those follow the link.
 */
export function otpCountedPay(
  bonuses: readonly Pick<BonusEntry, 'date' | 'amount' | 'type' | 'jobId'>[],
  overtime: readonly Pick<OvertimeEntry, 'date' | 'amount' | 'jobId' | 'kind'>[],
  scheme: OtpBaseScheme,
): OtpPay[] {
  const job = scheme.otpJobId;
  const fromJob = (e: { jobId?: string }) => !job || e.jobId === job;
  return [
    ...(scheme.otpIncludesBonuses === true ? bonuses.filter(fromJob) : []),
    ...overtime
      .filter(o => (o.kind === 'onCall' ? scheme.otpIncludesOnCall !== false : scheme.otpIncludesOvertime === true && fromJob(o)))
      .map(o => ({ date: o.date, amount: o.amount })),
  ];
}

/**
 * Sum of the payments dated with `prefix` ('yyyy-' or 'yyyy-MM'), skipping
 * `skip` types and entries with no date or a non-positive/NaN amount.
 */
function sumBonuses(bonuses: readonly OtpPay[], prefix: string, skip: readonly string[]): number {
  return bonuses.reduce(
    (s, b) => (typeof b.date === 'string' && b.date.startsWith(prefix) && !(b.type && skip.includes(b.type))
      && typeof b.amount === 'number' && Number.isFinite(b.amount) && b.amount > 0
      ? s + b.amount
      : s),
    0,
  );
}

/** Holiday pay is not a bonus, and the fixed salary already stands for it. */
const NOT_BONUS: readonly string[] = ['holiday_pay'];
/**
 * A signing or certification bonus is paid once, for the hire or for the
 * certificate, so it is not expected to come back next year.
 */
const NOT_RECURRING: readonly string[] = ['holiday_pay', 'signing', 'certification'];

/**
 * The pay an OTP contribution is calculated on for `year`: fixed pay plus the
 * `counted` bonus and overtime payments (see `otpCountedPay`) dated in `year`.
 * Holiday-pay entries are left out because `fixedGross` already covers that pay
 * and they are not bonuses, not because the law excludes them. The 12G cap is
 * applied later, by `otpAnnualContribution`.
 */
export function otpPensionableIncome(
  fixedGross: number,
  counted: readonly OtpPay[],
  year: number,
): number {
  return Math.max(0, fixedGross) + sumBonuses(counted, `${year}-`, NOT_BONUS);
}

/**
 * Gross annual fixed pay in the OTP base in `month`: every active job's salary,
 * with its on-call pay unless the scheme leaves it out (a varying supplement a
 * plan may leave out, § 5-5 annet ledd bokstav a).
 */
export function otpFixedPay(
  salaries: readonly SalaryEntry[],
  jobs: readonly JobEntry[],
  scheme: OtpBaseScheme,
  month: string,
): number {
  return activeJobBreakdown([...salaries], [...jobs], month)
    .reduce((s, c) => s + (scheme.otpIncludesOnCall === false ? c.base : c.gross), 0);
}

/**
 * The on-call part of the gross pay in `month` that the scheme leaves out of the
 * OTP base: 0 when it counts.
 */
export function otpOnCallLeftOut(
  salaries: readonly SalaryEntry[],
  jobs: readonly JobEntry[],
  scheme: OtpBaseScheme,
  month: string,
): number {
  if (scheme.otpIncludesOnCall !== false) return 0;
  return activeJobBreakdown([...salaries], [...jobs], month).reduce((s, c) => s + c.onCall, 0);
}

/**
 * Job id → the id that stands for the whole employment. Jobs with pay at the
 * same employer (`employerKey`) that overlap, or follow each other without a
 * month between, are one employment: the OTP base is the pay from the company,
 * not from a role. Its id is the job that ends last. After a break it is a new
 * employment.
 */
function employmentIds(salaries: readonly SalaryEntry[], jobs: readonly JobEntry[]): Map<string, string> {
  const paid = jobs
    .filter(j => employerKey(j) && salaries.some(s => s.jobId === j.id))
    .sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0));
  const last = (j: JobEntry) => j.endDate || '9999-12';
  const groups: { employer: string; end: string; id: string; members: string[] }[] = [];
  for (const j of paid) {
    // In start order, a job joins the employment that is still running when it starts.
    const g = groups.find(x => x.employer === employerKey(j) && (x.end === '9999-12' || j.startDate <= addMonthsKey(x.end, 1)));
    if (!g) {
      groups.push({ employer: employerKey(j), end: last(j), id: j.id, members: [j.id] });
      continue;
    }
    g.members.push(j.id);
    if (last(j) >= g.end) { g.end = last(j); g.id = j.id; }
  }
  return new Map(groups.flatMap(g => g.members.map(m => [m, g.id] as const)));
}

type OtpBonusRow = Pick<BonusEntry, 'date' | 'amount' | 'type' | 'jobId'>;
type OtpOvertimeRow = Pick<OvertimeEntry, 'date' | 'amount' | 'jobId' | 'kind'>;

/** What `otpPayBasis` reads. */
export interface OtpPayInput {
  salaries: readonly SalaryEntry[];
  jobs: readonly JobEntry[];
  bonuses: readonly OtpBonusRow[];
  overtime: readonly OtpOvertimeRow[];
}

/** Which year's pay each part of the OTP base comes from, for a given scheme. */
export interface OtpPayBasis {
  /** The part of contribution year `year`'s base known up front, so it is paid in equal twelfths. */
  fixed(scheme: OtpBaseScheme, year: number): number;
  /** True when the payment is in next year's base instead of the year it is dated in. */
  onLastYear(scheme: OtpBaseScheme, row: { date: string; jobId?: string }): boolean;
  /** The active jobs whose fixed pay in `year` is last year's (`used`), and those that would be but lack a full last year (`missing`). */
  lastYearJobs(scheme: OtpBaseScheme, year: number): { used: string[]; missing: string[] };
}

/**
 * The OTP base's pay as seen in `month`. By default a contribution year is based
 * on that year's own pay (innskuddspensjonsloven § 5-5 første ledd): the fixed
 * part is the pay in effect in `month`, and bonuses and overtime come on top in
 * the year they are paid.
 *
 * With `otpUsesLastYearPay` the plan says "siste års lønn skal legges til grunn"
 * (§ 5-5 annet ledd bokstav b). Pay is what the member gets from that company
 * (første ledd), so this is read per employment (`employmentIds`), every role at
 * the employer included: the salary in effect in each month of last year plus last year's counted bonuses and overtime, holiday pay
 * left out as always. All of it is known on 1 January and posts in twelfths; a
 * payment made this year is in next year's base.
 *
 * The law does not say what the base is for someone without a full last year at
 * the company. Then this year's pay is used for that job, so a new job or a
 * salary history that starts late never gives a zero or part-year base.
 * `lastYearJobs` names those jobs for the pages to show. An ended job adds
 * nothing. A payment not linked to a job follows last year's pay when a job
 * active in its month does.
 */
export function otpPayBasis(pay: OtpPayInput, month: string): OtpPayBasis {
  const jobs = [...pay.jobs];
  const salaries = [...pay.salaries];
  const employments = employmentIds(salaries, jobs);
  const employmentId = (jobId: string) => employments.get(jobId) ?? jobId;
  /** Annual gross per employment in `m`. */
  const grossIn = (scheme: OtpBaseScheme, m: string): Map<string, number> => {
    const out = new Map<string, number>();
    for (const c of activeJobBreakdown(salaries, jobs, m)) {
      const id = employmentId(c.jobId);
      out.set(id, (out.get(id) ?? 0) + (scheme.otpIncludesOnCall === false ? c.base : c.gross));
    }
    return out;
  };
  // Fixed pay per employment with pay in every month of a year, kept per scheme and year.
  const cache = new Map<string, Map<string, number>>();
  const fullYear = (scheme: OtpBaseScheme, year: number): Map<string, number> => {
    const key = `${scheme.otpIncludesOnCall === false}:${year}`;
    let full = cache.get(key);
    if (!full) {
      full = new Map(grossIn(scheme, `${year}-01`));
      for (const id of full.keys()) full.set(id, 0);
      for (let m = 1; m <= 12; m++) {
        const gross = grossIn(scheme, `${year}-${String(m).padStart(2, '0')}`);
        for (const [id, sum] of full) {
          const g = gross.get(id) ?? 0;
          if (g > 0) full.set(id, sum + g / 12);
          else full.delete(id);
        }
      }
      cache.set(key, full);
    }
    return full;
  };
  // A year before `month`'s is read as it ended.
  const monthIn = (year: number) => (year < Number(month.slice(0, 4)) ? `${year}-12` : month);

  return {
    fixed(scheme, year) {
      if (scheme.otpUsesLastYearPay !== true) return otpFixedPay(salaries, jobs, scheme, month);
      const full = fullYear(scheme, year - 1);
      const active = grossIn(scheme, monthIn(year));
      let sum = 0;
      for (const [id, gross] of active) sum += full.get(id) ?? gross;
      const anyFull = [...active.keys()].some(id => full.has(id));
      const fromLastYear = (r: { jobId?: string }) => {
        if (!r.jobId) return anyFull;
        const id = employmentId(r.jobId);
        return active.has(id) && full.has(id);
      };
      const counted = otpCountedPay(pay.bonuses.filter(fromLastYear), pay.overtime.filter(fromLastYear), scheme);
      return sum + sumBonuses(counted, `${year - 1}-`, NOT_BONUS);
    },
    onLastYear(scheme, row) {
      if (scheme.otpUsesLastYearPay !== true || typeof row.date !== 'string') return false;
      const full = fullYear(scheme, Number(row.date.slice(0, 4)) - 1);
      if (row.jobId) return full.has(employmentId(row.jobId));
      return [...grossIn(scheme, row.date.slice(0, 7)).keys()].some(id => full.has(id));
    },
    lastYearJobs(scheme, year) {
      if (scheme.otpUsesLastYearPay !== true) return { used: [], missing: [] };
      const full = fullYear(scheme, year - 1);
      const active = [...grossIn(scheme, monthIn(year)).keys()];
      return { used: active.filter(id => full.has(id)), missing: active.filter(id => !full.has(id)) };
    },
  };
}

/**
 * The OTP base in `month` for `scheme` (its job link already resolved, see
 * `otpSchemeFor`): the part paid in equal twelfths, the whole year's base, and
 * the jobs on last year's pay (see `OtpPayBasis.lastYearJobs`).
 */
export function otpYearBase(pay: OtpPayInput, scheme: OtpBaseScheme, month: string): {
  fixed: number; base: number; lastYearJobs: { used: string[]; missing: string[] };
} {
  const year = Number(month.slice(0, 4));
  const basis = otpPayBasis(pay, month);
  const thisYear = (r: { date: string; jobId?: string }) => !basis.onLastYear(scheme, r);
  const fixed = basis.fixed(scheme, year);
  return {
    fixed,
    base: otpPensionableIncome(fixed, otpCountedPay(pay.bonuses.filter(thisYear), pay.overtime.filter(thisYear), scheme), year),
    lastYearJobs: basis.lastYearJobs(scheme, year),
  };
}

/**
 * The yearly OTP base to project forward from `year` until retirement. One
 * year's bonuses or overtime are not a promise of the same every year, so the
 * recurring estimate is the previous full calendar year's `counted` payments,
 * leaving out signing and certification bonuses (one-off) and holiday pay (covered by `fixedGross`).
 * `fixedGross` is today's fixed pay (`otpFixedPay`) also when the plan uses last
 * year's pay: from next year on that base is what is earned now.
 */
export function otpProjectedPensionableIncome(
  fixedGross: number,
  counted: readonly OtpPay[],
  year: number,
): number {
  return Math.max(0, fixedGross) + sumBonuses(counted, `${year - 1}-`, NOT_RECURRING);
}

/**
 * The bonus and overtime part of the year's OTP contribution earned up to and
 * including `month` ('yyyy-MM'): `totalPct` of the `counted` payments dated in
 * that year up to the month, counted only for the room left under that year's
 * 12G once the full year's `fixedGross` is in. Added to twelve fixed twelfths it
 * gives `otpAnnualContribution(otpPensionableIncome(...))` for the year.
 */
export function otpBonusShareToDate(
  fixedGross: number,
  bonuses: readonly OtpPay[],
  totalPct: number,
  month: string,
): number {
  const year = Number(month.slice(0, 4));
  const fixed = Math.max(0, fixedGross);
  const toDate = bonuses.filter(b => typeof b.date === 'string' && b.date.slice(0, 7) <= month);
  const bonusTotal = sumBonuses(toDate, `${year}-`, NOT_BONUS);
  return otpAnnualContribution(fixed + bonusTotal, totalPct, year) - otpAnnualContribution(fixed, totalPct, year);
}

/**
 * Balance after `years` full years of annual growth at `ratePct` percent with a
 * fixed end-of-year contribution. `years <= 0` returns `start`; a ~0% rate
 * degrades to linear accumulation (no annuity denominator).
 */
export function pensionFutureValue(start: number, contribution: number, ratePct: number, years: number): number {
  const r = ratePct / 100;
  if (years <= 0) return start;
  if (Math.abs(r) < 1e-9) return start + contribution * years;
  return start * Math.pow(1 + r, years) + contribution * (Math.pow(1 + r, years) - 1) / r;
}

/**
 * The OTP-type balance today: the current OTP plus pensjonskapitalbevis (PKB),
 * the paid-up OTP from earlier jobs. PKB is invested and paid out like OTP but
 * takes no new contributions, so it grows inside the OTP bucket at the OTP rate.
 * A missing, negative or non-finite PKB counts as 0.
 */
export function otpPotBalance(p: { otpBalance: number; pkbBalance?: number }): number {
  const pkb = p.pkbBalance;
  return p.otpBalance + (typeof pkb === 'number' && Number.isFinite(pkb) && pkb > 0 ? pkb : 0);
}

/** All private pension balances today: OTP, PKB, IPS and pension accounts abroad. */
export function privatePensionBalance(p: { otpBalance: number; ipsBalance: number; pkbBalance?: number; foreignPensions?: ForeignPension[] }): number {
  return otpPotBalance(p) + p.ipsBalance + foreignAccountsBalance(p.foreignPensions);
}

export interface PensionProjectionParams {
  otpBalance: number;
  ipsBalance: number;
  otpAnnualContribution: number;
  ipsAnnualContribution: number;
  otpGrowthRate: number; // percent
  ipsGrowthRate: number; // percent
  yearsToRetire: number;
  startYear: number;
  /** Pension accounts abroad and the person who has them. */
  foreign?: ForeignPensionPerson;
}

export interface PensionYear {
  year: number;
  otp: number;
  ips: number;
  /** Only with a pension account abroad. */
  foreign?: number;
  total: number;
}

/**
 * Year-by-year OTP + IPS balances, plus accounts abroad, from now (year 0 = today's balances) through
 * retirement, inclusive. Rounded at the output edge; `total` is rounded from the
 * unrounded sum so it always equals what the chart's stacked bars display.
 */
export function projectPensionWealth(p: PensionProjectionParams): PensionYear[] {
  const out: PensionYear[] = [];
  const hasForeign = foreignAccountsBalance(p.foreign?.foreignPensions) > 0;
  for (let y = 0; y <= p.yearsToRetire; y++) {
    const otp = pensionFutureValue(p.otpBalance, p.otpAnnualContribution, p.otpGrowthRate, y);
    const ips = pensionFutureValue(p.ipsBalance, p.ipsAnnualContribution, p.ipsGrowthRate, y);
    const foreign = hasForeign ? foreignAccountsTotal(p.foreign!, p.startYear, y) : 0;
    out.push({
      year: p.startYear + y, otp: Math.round(otp), ips: Math.round(ips),
      ...(hasForeign ? { foreign: Math.round(foreign) } : {}),
      total: Math.round(otp + ips + foreign),
    });
  }
  return out;
}
