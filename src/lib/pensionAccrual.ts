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

type OtpBonus = Pick<BonusEntry, 'date' | 'amount' | 'type' | 'jobId'> & { id?: string };
type OtpOvertime = Pick<OvertimeEntry, 'date' | 'amount' | 'jobId'> & { id?: string };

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
  /** `Pension.otpBonusFixedGross` and `otpBonusPct`: what that record is measured on. */
  otpBonusFixedGross?: number;
  otpBonusPct?: number;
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
  // posted, or dated back, lands in the next posting; and nothing posts twice.
  // A bonus or overtime row deleted or edited down is never clawed back, but it
  // holds nothing back either: the change rebases the record
  // (`pensionAfterPayChanged`).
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
  // (`otpSchemeFor`). A change to the fixed pay or the OTP rate since the record
  // was written is rebased here (`rebaseToCurrentBasis`), the same way, and the
  // stamp stores the rebased record.
  const counted = otpCountedPay(input.bonuses ?? [], input.overtime ?? [], input);
  const now = { fixedGross: input.pensionableIncome, pct: otpPct, pay: counted };
  const record = rebaseToCurrentBasis(input, now, input.currentMonth);
  const bonusByYear = otpBonusDue(
    input.pensionableIncome, counted, otpPct, input.currentMonth, record, input.otpLastPostedMonth);
  const bonusDue = Object.values(bonusByYear).reduce((a, b) => a + b, 0);
  if (bonusDue > 0) otpByMonth[input.currentMonth] = otpMonthly + bonusDue;
  if (input.otpAutoPost && (otpMonthly > 0 || bonusDue > 0)) {
    rules.push({
      id: PENSION_OTP_RULE_ID,
      name: labels.otp,
      amount: otpMonthly,
      ...(Object.keys(otpByMonth).length ? { amountByMonth: otpByMonth } : {}),
      ...(Object.keys(bonusByYear).length ? { otpBonusByYear: bonusByYear } : {}),
      otpBonusBasis: { postedByYear: record ?? {}, fixedGross: input.pensionableIncome, pct: otpPct },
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

/** What a bonus share is measured on: fixed pay, total OTP rate and the counted bonus and overtime pay. */
interface OtpShareBasis {
  fixedGross: number;
  pct: number;
  pay: readonly OtpPay[];
}

/** The pension fields that hold the OTP bonus record; a rebase writes all three. */
export const OTP_RECORD_KEYS = ['otpBonusPostedByYear', 'otpBonusFixedGross', 'otpBonusPct'] as const;

type OtpRecordFields = {
  otpLastPostedMonth?: string;
  otpBonusPostedByYear?: Record<string, number>;
  otpBonusFixedGross?: number;
  otpBonusPct?: number;
};

/**
 * The one rebase every change to the OTP bonus record goes through. `record`
 * was posted with the stamp at `stamp` under basis `from`; the result is the
 * record under basis `to`, per year that can still settle (`settlingYears`).
 * With S the share through the stamp under each basis:
 *
 * - `'settings'` (fixed pay, rate or which pay counts changed):
 *   `S(to) − max(0, S(from) − posted)`. Pay through the stamp counts as settled
 *   under the new basis, so nothing back-posts or is held back, and a share
 *   still owed under the old basis (a late entry) stays owed in full. That can
 *   take the record below 0, which the next posting pays out.
 * - `'pay'` (bonus or overtime rows deleted or edited): `min(posted, S(to))`.
 *   OTP posted for pay that is gone stays in the balance but holds nothing
 *   back, and the share of a late entry that is gone is no longer owed.
 */
function rebaseRecord(
  record: Record<string, number> | undefined,
  stamp: string,
  month: string,
  from: OtpShareBasis,
  to: OtpShareBasis,
  mode: 'settings' | 'pay',
): Record<string, number> {
  const share = (b: OtpShareBasis, y: number) => {
    const through = postedThrough(stamp, y);
    return through ? otpBonusShareToDate(b.fixedGross, b.pay, b.pct, through) : 0;
  };
  const out: Record<string, number> = {};
  for (const [y, posted] of settlingYears(record, stamp, month)) {
    out[String(y)] = mode === 'settings'
      ? share(to, y) - Math.max(0, share(from, y) - posted)
      : Math.min(posted, share(to, y));
  }
  return out;
}

/**
 * The basis `pension`'s record is measured on, with `pay` as the counted pay.
 * A record saved before the basis was stored reads as measured on `fixedGross`
 * and the pension's own rate.
 */
function recordBasis(pension: OtpRecordFields & { otpEmployerPct: number; otpEmployeePct: number }, fixedGross: number, pay: readonly OtpPay[]): OtpShareBasis {
  const f = pension.otpBonusFixedGross;
  const p = pension.otpBonusPct;
  return {
    fixedGross: typeof f === 'number' && Number.isFinite(f) ? f : fixedGross,
    pct: typeof p === 'number' && Number.isFinite(p) ? p : pension.otpEmployerPct + pension.otpEmployeePct,
    pay,
  };
}

/**
 * The record rebased from its stored basis to the fixed pay and rate in force
 * now (`now`), as a posting in `month` sees it. A record with no stored basis,
 * or one already on `now`'s fixed pay and rate, is returned as is.
 */
function rebaseToCurrentBasis(
  input: Pick<PensionAccrualInput, 'otpLastPostedMonth' | 'otpBonusPostedByYear' | 'otpBonusFixedGross' | 'otpBonusPct'>,
  now: OtpShareBasis,
  month: string,
): Record<string, number> | undefined {
  const stamp = input.otpLastPostedMonth;
  const f = input.otpBonusFixedGross;
  const p = input.otpBonusPct;
  if (!stamp || typeof f !== 'number' || typeof p !== 'number' || !Number.isFinite(f) || !Number.isFinite(p)) {
    return input.otpBonusPostedByYear;
  }
  if (f === now.fixedGross && p === now.pct) return input.otpBonusPostedByYear;
  return rebaseRecord(input.otpBonusPostedByYear, stamp, month, { ...now, fixedGross: f, pct: p }, now, 'settings');
}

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
  otpBonusFixedGross?: number; otpBonusPct?: number;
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
  const pct = pension.otpEmployerPct + pension.otpEmployeePct;
  return {
    ...pension,
    ...(otp ? {
      otpLastPostedMonth: month,
      otpBonusPostedByYear: otpBonusBaseline(fixedGross, baselinePay, pct, month),
      otpBonusFixedGross: fixedGross,
      otpBonusPct: pct,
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
 * is rebased per year (`rebaseRecord`, `'settings'`) to
 *
 *   new settings' share through the stamp − max(0, old settings' share through the stamp − posted)
 *
 * So nothing the balance already holds back-posts, pay dated after the stamp
 * posts in full, and a share the old settings still owed for a settled month (a
 * late entry typed in after its month posted) stays owed in full, even when the
 * new settings would leave that pay out (the record can go below 0 for it).
 * Turning a kind on mid-year settles that kind's pay dated through the stamp.
 * Rebasing with auto-post off matters because switching it back on within the
 * stamp's month keeps the record. The old share is taken on the fixed pay and
 * rate the record is measured on, so a pending fixed pay or rate change is
 * rebased in the same step, and the record is then measured on `fixedGross`.
 *
 * Bonuses and overtime share the 12G room above fixed pay as one pool, with no
 * per-kind split. At the cap, never back-posting wins: pay settled through the
 * stamp can use up room that pay dated later would otherwise have had.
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
  const from = recordBasis(pension, fixedGross, otpCountedPay(bonuses, overtime, otpSchemeFor(pension, jobs)));
  const to = { fixedGross, pct, pay: otpCountedPay(bonuses, overtime, otpSchemeFor(next, jobs)) };
  const record = rebaseRecord(pension.otpBonusPostedByYear, stamp, month, from, to, 'settings');
  return { ...next, otpBonusPostedByYear: record, otpBonusFixedGross: fixedGross, otpBonusPct: pct };
}

/**
 * A row edited to a later date in the same year keeps its old date here: its
 * share through the stamp did not go away, it was posted, so the cap must not
 * free it to post again at the new date.
 */
function keepEarlierDates<T extends { id?: string; date: string }>(after: readonly T[], before: readonly T[]): T[] {
  const old = new Map(before.filter(r => r.id !== undefined).map(r => [r.id, r]));
  return after.map((r) => {
    const o = r.id !== undefined ? old.get(r.id) : undefined;
    return o && typeof o.date === 'string' && typeof r.date === 'string'
      && o.date.slice(0, 4) === r.date.slice(0, 4) && o.date < r.date ? { ...r, date: o.date } : r;
  });
}

/**
 * The pension after bonus or overtime rows are deleted or edited in `month`:
 * `before` and `after` are the rows on each side of the change. OTP already
 * posted for pay that is gone (a deleted row, an amount edited down, a row
 * moved out of the counted job or kind) stays in the balance, never clawed
 * back, but it must not hold back the share of the pay that remains. So each
 * year's posted figure is capped at the share of the pay after the change
 * through the stamp (`rebaseRecord`, `'pay'`):
 *
 *   min(posted, share of the pay after the change through the stamp)
 *
 * The share of the pay that is gone counts as unposted first. That matters for
 * a late entry still owed: deleted (and typed in again), its owed share goes
 * with it, and none of the remaining pay posts a second time. When the pay
 * that is gone had posted and the remaining pay still owed a late share, the
 * record cannot tell the two apart, and the owed share counts as posted, as it
 * did before the change. An edit up needs nothing: the extra share posts at the
 * next posting. A pending fixed pay or rate change is rebased first, as
 * `changeOtpScheme` does.
 *
 * Returns `pension` itself when nothing is stamped, the counted pay does not
 * change, or the record stays the same. `jobs` resolves the job link (see
 * `otpSchemeFor`).
 */
export function pensionAfterPayChanged<P extends Parameters<typeof stampUnstampedAutoPost>[0]>(
  pension: P,
  fixedGross: number,
  before: { bonuses: readonly OtpBonus[]; overtime: readonly OtpOvertime[] },
  after: { bonuses: readonly OtpBonus[]; overtime: readonly OtpOvertime[] },
  jobs: readonly { id: string }[],
  month: string,
): P {
  const stamp = pension.otpLastPostedMonth;
  if (!stamp || !pension.otpBonusPostedByYear) return pension;
  const scheme = otpSchemeFor(pension, jobs);
  const payBefore = otpCountedPay(before.bonuses, before.overtime, scheme);
  const payAfter = otpCountedPay(
    keepEarlierDates(after.bonuses, before.bonuses), keepEarlierDates(after.overtime, before.overtime), scheme);
  const same = (a: readonly OtpPay[], b: readonly OtpPay[]) =>
    a.length === b.length && a.every((p, i) => p.date === b[i].date && p.amount === b[i].amount && p.type === b[i].type);
  if (same(payBefore, payAfter)) return pension;
  const pct = pension.otpEmployerPct + pension.otpEmployeePct;
  const now = { fixedGross, pct, pay: payBefore };
  const current = rebaseRecord(pension.otpBonusPostedByYear, stamp, month, recordBasis(pension, fixedGross, payBefore), now, 'settings');
  const record = rebaseRecord(current, stamp, month, now, { ...now, pay: payAfter }, 'pay');
  const unchanged = JSON.stringify(record) === JSON.stringify(pension.otpBonusPostedByYear)
    && pension.otpBonusFixedGross === fixedGross && pension.otpBonusPct === pct;
  return unchanged ? pension : { ...pension, otpBonusPostedByYear: record, otpBonusFixedGross: fixedGross, otpBonusPct: pct };
}

/**
 * The pension after the job `jobId` is removed with its bonus and overtime rows
 * (`bonuses` and `overtime` are the rows before the removal). The deleted rows
 * rebase the record first (`pensionAfterPayChanged`), so OTP posted for them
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
  const rebased = pensionAfterPayChanged(pension, fixedGross, { bonuses, overtime }, kept, before, month);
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
  const { otpLastPostedMonth, ipsLastPostedMonth, otpBonusPostedByYear, otpBonusFixedGross, otpBonusPct } = stamped;
  return {
    ...data,
    pension: {
      ...data.pension,
      ...(otpLastPostedMonth !== merged.otpLastPostedMonth
        ? { otpLastPostedMonth, otpBonusPostedByYear, otpBonusFixedGross, otpBonusPct } : {}),
      ...(ipsLastPostedMonth !== merged.ipsLastPostedMonth ? { ipsLastPostedMonth } : {}),
    },
  };
}
