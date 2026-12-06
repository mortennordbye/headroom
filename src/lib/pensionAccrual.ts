// Pension contributions as automation rules.
//
// OTP and IPS both add to a balance every month, but neither passes through the
// budget: OTP is paid by the employer, and IPS is configured as a yearly figure
// on the Pension page. So they can't be modelled as destination-bearing fixed
// expenses like a savings transfer or a mortgage paydown. This module projects
// them onto the same `AutomationRule` shape instead, so the one runner in
// automation.ts posts them with the same double-apply guard, catch-up prompt and
// stacking behaviour as everything else.
//
// Only CONTRIBUTIONS are expressed here — never the assumed growth rates
// (`otpGrowthRate`/`ipsGrowthRate`). A contribution is a known amount; a return
// is a guess, and compounding a guess into a stored balance would launder it
// into recorded net worth (and then into `balanceSnapshots`, permanently).
// Growth stays where it belongs: in the projection on the Pension page.
import { addMonthsKey } from './date';
import type { AutomationRule } from './automation';
import { otpAnnualContribution, otpBonusShareToDate, otpCountedPay, otpSchemeFor, type OtpBaseScheme, type OtpPay } from './pension';
import type { BonusEntry, ExportPayload, JobEntry, OvertimeEntry, Pension, SalaryEntry } from '../context/FinanceContext';
import { activeJobBreakdown } from './salary';

type OtpBonus = Pick<BonusEntry, 'date' | 'amount' | 'type' | 'jobId'>;
type OtpOvertime = Pick<OvertimeEntry, 'date' | 'amount' | 'jobId'>;

export const PENSION_OTP_RULE_ID = 'pension:otp';
export const PENSION_IPS_RULE_ID = 'pension:ips';

/** True for a rule id this module owns (routes stamping away from fixedExpenses). */
export function isPensionRuleId(id: string): boolean {
  return id === PENSION_OTP_RULE_ID || id === PENSION_IPS_RULE_ID;
}

export interface PensionAccrualInput {
  /** Per-target opt-in. Both default false — nothing posts until the user says so. */
  otpAutoPost: boolean;
  ipsAutoPost: boolean;
  otpEmployerPct: number;
  otpEmployeePct: number;
  /** kr/year, already clamped to the NAV deduction cap by the caller. */
  ipsAnnualContribution: number;
  otpLastPostedMonth?: string;
  ipsLastPostedMonth?: string;
  /** Gross annual fixed pay (salary + on-call) across active jobs. */
  pensionableIncome: number;
  /** The scheme counts bonuses in the OTP base (`Pension.otpIncludesBonuses`). */
  otpIncludesBonuses?: boolean;
  /** The scheme counts overtime in the OTP base (`Pension.otpIncludesOvertime`). */
  otpIncludesOvertime?: boolean;
  /** The scheme's job (`Pension.otpJobId`): only its bonuses and overtime count. */
  otpJobId?: string;
  /** Bonus entries; their OTP share posts once the month they are dated is due. */
  bonuses?: readonly OtpBonus[];
  /** Overtime entries, posted like bonuses. */
  overtime?: readonly OtpOvertime[];
  /** `Pension.otpBonusPostedByYear`: bonus share already in the balance, per year. */
  otpBonusPostedByYear?: Record<string, number>;
  currentMonth: string;
}

/** Display names for the catch-up prompt, passed in so this stays i18n-free. */
export interface PensionAccrualLabels {
  otp: string;
  ips: string;
}

/**
 * The enabled pension contributions as automation rules, newest state only.
 * A rule with a non-positive monthly amount is omitted rather than posted as a
 * no-op: a 0% OTP rate or an unset salary means there is nothing to record, and
 * an omitted rule leaves `lastPostedMonth` untouched so it resumes cleanly once
 * the salary or the percentage is filled in.
 *
 * `startMonth` is a fallback only — enabling a toggle stamps `lastPostedMonth`
 * to the current month, so the first post lands the month after. It resolves to
 * next month so an unstamped rule (imported data) can never back-post a jump.
 */
export function pensionAccrualRules(
  input: PensionAccrualInput,
  labels: PensionAccrualLabels,
): AutomationRule[] {
  const startMonth = addMonthsKey(input.currentMonth, 1);
  const rules: AutomationRule[] = [];

  // Fixed pay posts a twelfth of the yearly contribution every month, each due
  // month on its own year's 12G cap, so a catch-up across New Year is right.
  // Bonuses are settled against what was already posted for their year
  // (`otpBonusPostedByYear`): the newest due month carries whatever bonus share
  // is earned to date and not yet posted. A bonus entered after its month was
  // posted, or dated back, lands in the next posting; nothing posts twice; and
  // a bonus edited down is never clawed back, it only holds further bonus posts
  // until the share to date passes what was posted. A deleted bonus or overtime
  // row is not clawed back either, but deleting it rebases the record so it
  // holds nothing back (`pensionAfterPayRemoved`).
  const otpPct = input.otpEmployerPct + input.otpEmployeePct;
  const fixedMonthly = (m: string) => otpAnnualContribution(input.pensionableIncome, otpPct, Number(m.slice(0, 4))) / 12;
  const otpMonthly = fixedMonthly(input.currentMonth);
  const otpByMonth: Record<string, number> = {};
  const from = input.otpLastPostedMonth ? addMonthsKey(input.otpLastPostedMonth, 1) : startMonth;
  for (let m = from; m < input.currentMonth; m = addMonthsKey(m, 1)) {
    const amount = fixedMonthly(m);
    if (amount !== otpMonthly) otpByMonth[m] = amount;
  }
  // Overtime the scheme counts settles the same way, in the same record. With
  // neither counted nothing extra posts, but the years stay tracked (0 added).
  // A change to which pay counts rebases the record (`changeOtpScheme`), so it
  // applies from the next unposted month on. The caller resolves the job link
  // (`otpSchemeFor`).
  const counted = otpCountedPay(input.bonuses ?? [], input.overtime ?? [], input);
  const bonusByYear = otpBonusDue(
    input.pensionableIncome, counted, otpPct, input.currentMonth, input.otpBonusPostedByYear, input.otpLastPostedMonth);
  const bonusDue = Object.values(bonusByYear).reduce((a, b) => a + b, 0);
  if (bonusDue > 0) otpByMonth[input.currentMonth] = otpMonthly + bonusDue;
  if (input.otpAutoPost && (otpMonthly > 0 || bonusDue > 0)) {
    rules.push({
      id: PENSION_OTP_RULE_ID,
      name: labels.otp,
      amount: otpMonthly,
      ...(Object.keys(otpByMonth).length ? { amountByMonth: otpByMonth } : {}),
      ...(Object.keys(bonusByYear).length ? { otpBonusByYear: bonusByYear } : {}),
      targetKind: 'pensionOtp',
      startMonth,
      lastPostedMonth: input.otpLastPostedMonth,
    });
  }

  const ipsMonthly = input.ipsAnnualContribution / 12;
  if (input.ipsAutoPost && ipsMonthly > 0) {
    rules.push({
      id: PENSION_IPS_RULE_ID,
      name: labels.ips,
      amount: ipsMonthly,
      targetKind: 'pensionIps',
      startMonth,
      lastPostedMonth: input.ipsLastPostedMonth,
    });
  }

  return rules;
}

const postedFor = (posted: Record<string, number> | undefined, year: number): number | undefined => {
  const v = posted?.[String(year)];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};

/**
 * The contribution years an OTP posting in `month` settles, each with the bonus
 * share already posted for it. They run from the older of last year and the
 * stamp's year (`stamp`, `otpLastPostedMonth`) up to this year, so a catch-up
 * across two or more year changes settles every year between. This year counts
 * as tracked with nothing posted when it has no record. An earlier year is
 * tracked when it has a record, or when the stamp is before it (none of its
 * months is posted yet, so none of its share is in the balance). An earlier
 * year with neither was never tracked and is left out, so turning the setting
 * on never back-posts it.
 */
function settlingYears(posted: Record<string, number> | undefined, stamp: string | undefined, month: string): [number, number][] {
  const year = Number(month.slice(0, 4));
  const first = stamp ? Math.min(Number(stamp.slice(0, 4)), year - 1) : year - 1;
  const out: [number, number][] = [];
  for (let y = first; y <= year; y++) {
    const p = postedFor(posted, y);
    if (p !== undefined) out.push([y, p]);
    else if (y === year || (stamp !== undefined && stamp < `${y}-01`)) out.push([y, 0]);
  }
  return out;
}

/** The last month of year `y` already posted with the stamp at `stamp`, or undefined when none is. */
const postedThrough = (stamp: string, y: number): string | undefined =>
  (stamp < `${y}-01` ? undefined : (stamp < `${y}-12` ? stamp : `${y}-12`));

/**
 * Bonus share to post in `month`, per contribution year (see `settlingYears`):
 * this year's share to date less what was posted for it, and each earlier
 * year's full share less what was posted for it, so a December bonus entered in
 * January still lands. A year whose posted figure is ahead (a bonus edited
 * down) adds nothing. Years with nothing due are kept with 0 so the stamp
 * starts tracking them. `stamp` is the month posted last (`otpLastPostedMonth`).
 */
export function otpBonusDue(
  fixedGross: number,
  bonuses: readonly OtpPay[],
  totalPct: number,
  month: string,
  posted: Record<string, number> | undefined,
  stamp?: string,
): Record<string, number> {
  const year = Number(month.slice(0, 4));
  const out: Record<string, number> = {};
  for (const [y, p] of settlingYears(posted, stamp, month)) {
    const share = otpBonusShareToDate(fixedGross, bonuses, totalPct, y === year ? month : `${y}-12`);
    out[String(y)] = Math.max(0, share - p);
  }
  return out;
}

/**
 * `otpBonusPostedByYear` when OTP auto-post is switched on in `month`: the bonus
 * share already earned this year and last year counts as already in the balance
 * the user entered, so only bonuses from here on post. `bonuses` is the pay to
 * count (see `stampUnstampedAutoPost` for which).
 */
export function otpBonusBaseline(
  fixedGross: number,
  bonuses: readonly OtpPay[],
  totalPct: number,
  month: string,
): Record<string, number> {
  const year = Number(month.slice(0, 4));
  return {
    [String(year - 1)]: otpBonusShareToDate(fixedGross, bonuses, totalPct, `${year - 1}-12`),
    [String(year)]: otpBonusShareToDate(fixedGross, bonuses, totalPct, month),
  };
}

/**
 * The new `otpBonusPostedByYear` after an OTP posting in `month` that carried
 * `byYear`: each year's posted figure grows by what was posted, the years
 * between included. The posting stamps `month`, so from now on only this year
 * and last year can settle (see `settlingYears`); older years are dropped.
 */
export function addOtpBonusPosted(
  posted: Record<string, number> | undefined,
  byYear: Record<string, number>,
  month: string,
): Record<string, number> {
  const year = Number(month.slice(0, 4));
  const out: Record<string, number> = {};
  for (const y of [year - 1, year]) {
    const before = postedFor(posted, y);
    const add = byYear[String(y)];
    if (before === undefined && add === undefined) continue;
    out[String(y)] = (before ?? 0) + (add ?? 0);
  }
  return out;
}

/**
 * A loaded pension with auto-post on but never stamped (saved before switching
 * on stamped the month) would never post: an unstamped rule's start month is
 * always next month. Stamp it to `month` the way switching on does, with the
 * bonus baseline for OTP, so the first post lands next month and nothing
 * back-posts. Anything already stamped, or switched off, is returned as is.
 *
 * The baseline is the share of the pay the scheme counts now (`pension`'s
 * settings, with the job link already resolved by the caller via
 * `otpSchemeFor`). A later change to those settings rebases the record through
 * `changeOtpScheme`, so nothing needs counting "as if" here.
 */
export function stampUnstampedAutoPost<P extends OtpBaseScheme & {
  otpAutoPost?: boolean; ipsAutoPost?: boolean; otpEmployerPct: number; otpEmployeePct: number;
  otpLastPostedMonth?: string; ipsLastPostedMonth?: string; otpBonusPostedByYear?: Record<string, number>;
}>(
  pension: P,
  fixedGross: number,
  bonuses: readonly OtpBonus[],
  month: string,
  overtime: readonly OtpOvertime[] = [],
): P {
  const otp = pension.otpAutoPost === true && !pension.otpLastPostedMonth;
  const ips = pension.ipsAutoPost === true && !pension.ipsLastPostedMonth;
  if (!otp && !ips) return pension;
  const baselinePay = otpCountedPay(bonuses, overtime, pension);
  return {
    ...pension,
    ...(otp ? {
      otpLastPostedMonth: month,
      otpBonusPostedByYear: otpBonusBaseline(fixedGross, baselinePay, pension.otpEmployerPct + pension.otpEmployeePct, month),
    } : {}),
    ...(ips ? { ipsLastPostedMonth: month } : {}),
  };
}

/**
 * The pension after switching `target` auto-post on in `month`. A switch-on
 * re-stamps to `month` (and, for OTP, takes a fresh bonus baseline), as a fixed
 * expense does when it resumes: the months it was off are not caught up, since
 * the balance is the user's to keep right while it is off. A stamp already at
 * `month` is kept with its bonus record, so a quick off/on within the month
 * can't swallow a bonus added since the last posting.
 */
export function switchAutoPostOn<P extends Parameters<typeof stampUnstampedAutoPost>[0]>(
  pension: P,
  target: 'otp' | 'ips',
  fixedGross: number,
  bonuses: readonly OtpBonus[],
  month: string,
  overtime: readonly OtpOvertime[] = [],
): P {
  if (target === 'otp') {
    const on = { ...pension, otpAutoPost: true };
    if (pension.otpLastPostedMonth === month) return on;
    return stampUnstampedAutoPost({ ...on, otpLastPostedMonth: undefined }, fixedGross, bonuses, month, overtime);
  }
  const on = { ...pension, ipsAutoPost: true };
  if (pension.ipsLastPostedMonth === month) return on;
  return stampUnstampedAutoPost({ ...on, ipsLastPostedMonth: undefined }, fixedGross, bonuses, month, overtime);
}

/**
 * The pension after changing its OTP base settings (`patch`: bonuses, overtime,
 * the job link) in `month`. The change applies from the next unposted month on,
 * so pay dated through the stamp (`otpLastPostedMonth`) stays settled under the
 * OLD settings, and pay dated after it follows the new ones.
 *
 * Whenever there is a stamp, with auto-post on or off, `otpBonusPostedByYear`
 * is rebased per year to
 *
 *   new settings' share through the stamp − max(0, old settings' share through the stamp − posted)
 *
 * floored at 0. So nothing the balance already holds back-posts, pay dated after
 * the stamp posts in full, and a share the old settings still owed for a settled
 * month (a late entry typed in after its month posted) stays owed in full, even
 * when the new settings would leave that pay out. Turning a kind on mid-year
 * settles that kind's pay dated through the stamp. Rebasing with auto-post off
 * matters because switching it back on within the stamp's month keeps the record.
 *
 * Bonuses and overtime share the 12G room above fixed pay as one pool, with no
 * per-kind split. At the cap, never back-posting wins: pay settled through the
 * stamp can use up room that pay dated later would otherwise have had, and an
 * owed share only posts as far as the new settings' share to date reaches.
 * `jobs` resolves the job link before and after (see `otpSchemeFor`).
 */
export function changeOtpScheme<P extends Parameters<typeof stampUnstampedAutoPost>[0]>(
  pension: P,
  patch: OtpBaseScheme,
  fixedGross: number,
  bonuses: readonly OtpBonus[],
  overtime: readonly OtpOvertime[],
  jobs: readonly { id: string }[],
  month: string,
): P {
  const next = { ...pension, ...patch };
  const stamp = pension.otpLastPostedMonth;
  if (!stamp) return next;
  const pct = pension.otpEmployerPct + pension.otpEmployeePct;
  const oldPay = otpCountedPay(bonuses, overtime, otpSchemeFor(pension, jobs));
  const newPay = otpCountedPay(bonuses, overtime, otpSchemeFor(next, jobs));
  const record: Record<string, number> = {};
  for (const [y, posted] of settlingYears(pension.otpBonusPostedByYear, stamp, month)) {
    const through = postedThrough(stamp, y);
    const share = (pay: readonly OtpPay[]) => (through ? otpBonusShareToDate(fixedGross, pay, pct, through) : 0);
    const owedOld = Math.max(0, share(oldPay) - posted);
    record[String(y)] = Math.max(0, share(newPay) - owedOld);
  }
  return { ...next, otpBonusPostedByYear: record };
}

/**
 * The pension after bonus or overtime rows are deleted in `month`: `kept` is
 * the pay that remains, `removed` the deleted rows. OTP already posted for a
 * deleted row stays in the balance (never clawed back), but it must not hold
 * back the share of the pay that remains. So each recorded year's posted figure
 * is capped at the remaining pay's share through the stamp:
 *
 *   min(posted, share of the remaining pay through the stamp)
 *
 * This is the scheme-change rebase (`changeOtpScheme`) with the deleted rows'
 * share counted as unposted first. That matters for a late entry still owed:
 * deleted (and typed in again), its owed share goes with it, and none of the
 * remaining pay posts a second time. When the deleted rows had posted and the
 * remaining pay still owed a late share, the record cannot tell the two apart,
 * and the owed share counts as posted, as it did before the delete.
 *
 * A year with no record stays without one (never tracked). Returns `pension`
 * itself when no deleted row is pay the scheme counts, or nothing changes.
 * `jobs` resolves the job link (see `otpSchemeFor`).
 */
export function pensionAfterPayRemoved<P extends Parameters<typeof stampUnstampedAutoPost>[0]>(
  pension: P,
  fixedGross: number,
  kept: { bonuses: readonly OtpBonus[]; overtime: readonly OtpOvertime[] },
  removed: { bonuses?: readonly OtpBonus[]; overtime?: readonly OtpOvertime[] },
  jobs: readonly { id: string }[],
  month: string,
): P {
  const stamp = pension.otpLastPostedMonth;
  const record = pension.otpBonusPostedByYear;
  if (!stamp || !record) return pension;
  const scheme = otpSchemeFor(pension, jobs);
  if (otpCountedPay(removed.bonuses ?? [], removed.overtime ?? [], scheme).length === 0) return pension;
  const pay = otpCountedPay(kept.bonuses, kept.overtime, scheme);
  const pct = pension.otpEmployerPct + pension.otpEmployeePct;
  const next: Record<string, number> = { ...record };
  let changed = false;
  for (const [y, posted] of settlingYears(record, stamp, month)) {
    if (postedFor(record, y) === undefined) continue;
    const through = postedThrough(stamp, y);
    const capped = Math.min(posted, through ? otpBonusShareToDate(fixedGross, pay, pct, through) : 0);
    if (capped !== posted) { next[String(y)] = capped; changed = true; }
  }
  return changed ? { ...pension, otpBonusPostedByYear: next } : pension;
}

/**
 * The pension after the job `jobId` is removed with its bonus and overtime rows
 * (`bonuses` and `overtime` are the rows before the removal). The deleted rows
 * rebase the record first (`pensionAfterPayRemoved`), so OTP posted for them
 * does not hold back the other jobs' pay. Then a scheme linked to that job falls
 * back to every job's pay, applied as a settings change (`changeOtpScheme`).
 * The fixed pay is what the remaining jobs earn, as the next posting will use.
 * The old link is resolved as if the job still exists (it does until this
 * removal), whether `jobs` is the list before or after it. A pension that
 * neither step changes is returned as is.
 */
export function pensionAfterJobRemoved<P extends Parameters<typeof stampUnstampedAutoPost>[0]>(
  pension: P,
  jobId: string,
  salaries: readonly SalaryEntry[],
  jobs: readonly JobEntry[],
  bonuses: readonly OtpBonus[],
  overtime: readonly OtpOvertime[],
  month: string,
): P {
  const remaining = jobs.filter(j => j.id !== jobId);
  const fixedGross = activeJobBreakdown(salaries.filter(s => s.jobId !== jobId), remaining, month)
    .reduce((s, c) => s + c.gross, 0);
  const before = [...remaining, { id: jobId }];
  const kept = { bonuses: bonuses.filter(b => b.jobId !== jobId), overtime: overtime.filter(o => o.jobId !== jobId) };
  const removed = { bonuses: bonuses.filter(b => b.jobId === jobId), overtime: overtime.filter(o => o.jobId === jobId) };
  const rebased = pensionAfterPayRemoved(pension, fixedGross, kept, removed, before, month);
  if (pension.otpJobId !== jobId) return rebased;
  return changeOtpScheme(rebased, { otpJobId: undefined }, fixedGross, kept.bonuses, kept.overtime, before, month);
}

type LoadSlice = Pick<ExportPayload, 'pension' | 'salaries' | 'jobs' | 'bonuses' | 'overtime'>;

/**
 * Import step: an import that brings `jobs` but not `pension` can drop the job
 * the current OTP scheme links to. That is a settings change like removing the
 * job (`pensionAfterJobRemoved`): the link is cleared and the record rebased,
 * resolving the old link against the jobs before the import and taking fixed
 * pay, bonuses and overtime from what the app holds after it. Returns `data`
 * itself when nothing changes.
 */
export function rebaseImportedJobLink<D extends Partial<LoadSlice>>(
  data: D,
  current: Partial<LoadSlice>,
  month: string,
): D {
  const pension = current.pension;
  const link = pension?.otpJobId;
  if (!pension || !link || data.pension || !data.jobs) return data;
  if (data.jobs.some(j => j.id === link) || !(current.jobs ?? []).some(j => j.id === link)) return data;
  const salaries = data.salaries ?? current.salaries ?? [];
  const fixedGross = activeJobBreakdown(salaries, data.jobs, month).reduce((s, c) => s + c.gross, 0);
  const rebased = changeOtpScheme(
    pension, { otpJobId: undefined }, fixedGross,
    data.bonuses ?? current.bonuses ?? [], data.overtime ?? current.overtime ?? [], current.jobs ?? [], month,
  );
  return { ...data, pension: rebased };
}

/**
 * Load/import step: a `data.pension` with auto-post on but never stamped is
 * stamped to `month` (see `stampUnstampedAutoPost`). The bonus baseline reads
 * the pay and bonuses the app will hold after this load: `data`'s where it
 * carries them, else `current`'s (an import of only some sections overlays the
 * current state). Returns `data` itself when there is nothing to stamp.
 */
export function stampLoadedPension<D extends Partial<LoadSlice>>(
  data: D,
  current: Partial<LoadSlice> | undefined,
  defaults: Pension,
  month: string,
): D {
  if (!data.pension) return data;
  const merged = { ...defaults, ...data.pension };
  const salaries = data.salaries ?? current?.salaries ?? [];
  const jobs = data.jobs ?? current?.jobs ?? [];
  const bonuses = data.bonuses ?? current?.bonuses ?? [];
  const overtime = data.overtime ?? current?.overtime ?? [];
  const fixedGross = activeJobBreakdown(salaries, jobs, month).reduce((s, c) => s + c.gross, 0);
  const resolved = otpSchemeFor(merged, jobs);
  const stamped = stampUnstampedAutoPost(resolved, fixedGross, bonuses, month, overtime);
  if (stamped === resolved) return data;
  const { otpLastPostedMonth, ipsLastPostedMonth, otpBonusPostedByYear } = stamped;
  return {
    ...data,
    pension: {
      ...data.pension,
      ...(otpLastPostedMonth !== merged.otpLastPostedMonth ? { otpLastPostedMonth, otpBonusPostedByYear } : {}),
      ...(ipsLastPostedMonth !== merged.ipsLastPostedMonth ? { ipsLastPostedMonth } : {}),
    },
  };
}
