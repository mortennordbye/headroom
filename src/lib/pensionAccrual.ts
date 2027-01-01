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
import { otpAnnualContribution, otpBonusShareToDate, otpCountedPay, otpPayBasis, otpSchemeFor, type OtpBaseScheme, type OtpPayBasis } from './pension';
import type { BonusEntry, ExportPayload, JobEntry, OvertimeEntry, Pension, SalaryEntry } from '../context/FinanceContext';

type OtpBonus = Pick<BonusEntry, 'date' | 'amount' | 'type' | 'jobId'> & { id?: string };
type OtpOvertime = Pick<OvertimeEntry, 'date' | 'amount' | 'jobId' | 'kind'> & { id?: string };

/**
 * One bonus or overtime row in the OTP record (`Pension.otpBonusPosted`), keyed
 * by the row (`bonus:<id>` or `overtime:<id>`). `pay` is how much of the row's
 * pay is settled and `otp` the OTP share posted for it (or counted as already in
 * the balance). `owed` is a share a settings change left owed for a month
 * already posted; the next posting pays it. `kind`, `type` (bonuses), `date`
 * and `jobId` are the row's as last seen: they find a deleted row typed in
 * again, and drop the entry once its year can no longer settle.
 */
export interface OtpPostedEntry {
  kind: 'bonus' | 'overtime';
  type?: string;
  date: string;
  jobId?: string;
  pay: number;
  otp: number;
  owed?: number;
}

/**
 * The fixed pay OTP is taken on: a plain yearly amount, or the pay basis that
 * gives it per year and says which rows belong to next year's base instead (a
 * plan that uses last year's pay). The app always passes the basis.
 */
export type OtpFixedPay = number | OtpPayBasis;

const fixedIn = (pay: OtpFixedPay, scheme: OtpBaseScheme, year: number): number =>
  (typeof pay === 'number' ? pay : pay.fixed(scheme, year));

export type OtpPostedRecord = Record<string, OtpPostedEntry>;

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
  /** The fixed pay across active jobs (`otpPayBasis`). */
  pensionableIncome: OtpFixedPay;
  /** The scheme counts bonuses in the OTP base (`Pension.otpIncludesBonuses`). */
  otpIncludesBonuses?: boolean;
  /** The scheme counts overtime in the OTP base (`Pension.otpIncludesOvertime`). */
  otpIncludesOvertime?: boolean;
  /** False when the scheme leaves on-call out (`Pension.otpIncludesOnCall`). */
  otpIncludesOnCall?: boolean;
  /** The scheme's base is last year's pay (`Pension.otpUsesLastYearPay`). */
  otpUsesLastYearPay?: boolean;
  /** The scheme's job (`Pension.otpJobId`): only its bonuses and overtime count. */
  otpJobId?: string;
  /** Bonus entries; their OTP share posts once the month they are dated is due. */
  bonuses?: readonly OtpBonus[];
  /** Overtime entries, posted like bonuses. */
  overtime?: readonly OtpOvertime[];
  /** `Pension.otpBonusPosted`: the OTP share already in the balance, per row. */
  otpBonusPosted?: OtpPostedRecord;
  /** `Pension.otpBonusPostedByYear`: the per-year record of older data, read when `otpBonusPosted` is absent. */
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
  // Bonus and overtime pay the scheme counts is settled per row against the OTP
  // record (`settleOtpPay`): the newest due month carries the share of every
  // row not yet posted. The caller resolves the job link (`otpSchemeFor`).
  const otpPct = input.otpEmployerPct + input.otpEmployeePct;
  const fixedMonthly = (m: string) =>
    otpAnnualContribution(fixedIn(input.pensionableIncome, input, yearOf(m)), otpPct, yearOf(m)) / 12;
  const otpMonthly = fixedMonthly(input.currentMonth);
  const otpByMonth: Record<string, number> = {};
  const from = input.otpLastPostedMonth ? addMonthsKey(input.otpLastPostedMonth, 1) : startMonth;
  for (let m = from; m < input.currentMonth; m = addMonthsKey(m, 1)) {
    const amount = fixedMonthly(m);
    if (amount !== otpMonthly) otpByMonth[m] = amount;
  }
  const rows = otpRows(input.bonuses ?? [], input.overtime ?? []);
  const legacy = !input.otpBonusPosted;
  const record = otpRecordOf(input, rows, input, input.pensionableIncome, input.currentMonth);
  const settled = settleOtpPay(record, rows, input, input.pensionableIncome, otpPct, input.currentMonth, input.otpLastPostedMonth);
  const bonusDue = Object.values(settled.byYear).reduce((a, b) => a + b, 0);
  if (bonusDue > 0) otpByMonth[input.currentMonth] = otpMonthly + bonusDue;
  if (input.otpAutoPost && (otpMonthly > 0 || bonusDue > 0)) {
    rules.push({
      id: PENSION_OTP_RULE_ID,
      name: labels.otp,
      amount: otpMonthly,
      ...(Object.keys(otpByMonth).length ? { amountByMonth: otpByMonth } : {}),
      otpBonusByYear: settled.byYear,
      otpBonusRecord: { set: settled.set, drop: settled.drop, ...(legacy ? { base: record } : {}) },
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

/** A bonus or overtime row as the OTP record sees it. */
interface OtpRow {
  key: string;
  kind: 'bonus' | 'overtime';
  date: string;
  amount: number;
  type?: string;
  jobId?: string;
  /** When the row was made, read from an id the app made (`makeId`); undefined for other ids. */
  created?: number;
  /** The row in the shape `otpCountedPay` reads, to ask whether a scheme counts it. */
  bonus?: OtpBonus;
  overtime?: OtpOvertime;
}

/** The time in an id the app made (`makeId`: `<prefix>-<ms in base 36>-<random>`); undefined for any other id. */
function createdAt(id: string | undefined): number | undefined {
  const m = id ? /^[a-z]+-([0-9a-z]{6,})-[0-9a-z]+$/.exec(id) : null;
  return m ? parseInt(m[1], 36) : undefined;
}

/** The rows with their record keys. A row without an id (test data) is keyed by its fields. */
function otpRows(bonuses: readonly OtpBonus[], overtime: readonly OtpOvertime[]): OtpRow[] {
  return [
    ...bonuses.map((b): OtpRow => ({
      key: `bonus:${b.id ?? `${b.date}:${b.amount}:${b.type}:${b.jobId ?? ''}`}`,
      kind: 'bonus', date: b.date, amount: b.amount, type: b.type, jobId: b.jobId, created: createdAt(b.id), bonus: b,
    })),
    ...overtime.map((o): OtpRow => ({
      key: `overtime:${o.id ?? `${o.date}:${o.amount}:${o.jobId ?? ''}`}`,
      kind: 'overtime', date: o.date, amount: o.amount, jobId: o.jobId, created: createdAt(o.id), overtime: o,
    })),
  ].filter(r => typeof r.date === 'string');
}

/**
 * True when `scheme` counts the row in the OTP base of the year it is dated in
 * (see `otpCountedPay`). A row in next year's base posts there, with the fixed pay.
 */
const counts = (scheme: OtpBaseScheme, r: OtpRow, fixedPay: OtpFixedPay): boolean =>
  otpCountedPay(r.bonus ? [r.bonus] : [], r.overtime ? [r.overtime] : [], scheme).length > 0
  && !(typeof fixedPay !== 'number' && fixedPay.onLastYear(scheme, r));

const yearOf = (key: string) => Number(key.slice(0, 4));

/** The first year a posting in `month` settles: last year, or the stamp's year when it is older. */
const firstSettlingYear = (stamp: string | undefined, month: string) =>
  (stamp ? Math.min(yearOf(stamp), yearOf(month) - 1) : yearOf(month) - 1);

/** The last month of year `y` already posted with the stamp at `stamp`, or undefined when none is. */
const postedThrough = (stamp: string, y: number): string | undefined =>
  (stamp < `${y}-01` ? undefined : (stamp < `${y}-12` ? stamp : `${y}-12`));

/** The rows dated in year `y` up to and including `through` ('yyyy-MM'), in date order. */
function rowsIn(rows: readonly OtpRow[], y: number, through: string): OtpRow[] {
  return rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.date.startsWith(`${y}-`) && r.date.slice(0, 7) <= through)
    .sort((a, b) => (a.r.date < b.r.date ? -1 : a.r.date > b.r.date ? 1 : a.i - b.i))
    .map(({ r }) => r);
}

/**
 * Each row's OTP share in year `y` (rows dated through `through`): `pct` of its
 * pay, with the room left under that year's 12G once the full year's fixed pay
 * is in handed out in date order. Only rows `scheme` counts get a share.
 */
function rowShares(rows: readonly OtpRow[], scheme: OtpBaseScheme, fixedPay: OtpFixedPay, pct: number, y: number, through: string) {
  const out = new Map<string, number>();
  const fixedGross = fixedIn(fixedPay, scheme, y);
  const prefix: { date: string; amount: number; type?: string }[] = [];
  let before = 0;
  for (const r of rowsIn(rows, y, through)) {
    if (!counts(scheme, r, fixedPay)) continue;
    prefix.push({ date: r.date, amount: r.amount, type: r.type });
    const share = otpBonusShareToDate(fixedGross, prefix, pct, `${y}-12`);
    out.set(r.key, Math.max(0, share - before));
    before = share;
  }
  return out;
}

const entryFor = (r: OtpRow, pay: number, otp: number, owed?: number): OtpPostedEntry => ({
  kind: r.kind, ...(r.type ? { type: r.type } : {}), date: r.date, ...(r.jobId ? { jobId: r.jobId } : {}), pay, otp, ...(owed && owed > 0 ? { owed } : {}),
});

/** `e` scaled to the part `pay` of its settled pay. */
const partOf = (e: OtpPostedEntry, pay: number): OtpPostedEntry => {
  const f = e.pay > 0 ? Math.min(1, pay / e.pay) : 1;
  return { ...e, pay: e.pay * f, otp: e.otp * f, ...(e.owed ? { owed: e.owed * f } : {}) };
};

/**
 * The OTP share to post in `month` for bonus and overtime pay, per row:
 *
 * - a row with no record posts its share (a new row, a late entry or one dated
 *   back), and is recorded with its pay;
 * - a recorded row posts only for pay above what is recorded as settled (an
 *   amount edited up), at most `pct` of that extra pay and never past its share;
 * - a recorded row with an owed share posts that share, scaled down when the
 *   row was edited down since;
 * - anything else posts nothing: a row edited down, moved to another date or
 *   job, or deleted keeps the OTP already posted for it (never clawed back). A
 *   fixed pay or rate change does not re-price a row already settled.
 *
 * What new and extra pay posts in a year is capped by the room left: the year's
 * share for the pay of the rows the scheme counts, less the share for the part
 * of that pay already settled (each row at most its pay now), both at today's
 * rate and fixed pay. So a late row dated before a posted one, or an earlier
 * row edited up, never takes the year past 12G. A row the cap holds back is
 * recorded as settled only in part, so it posts the rest once room comes back
 * (a counted row deleted or edited down). A deleted row holds nothing back, and
 * a row edited down only its pay now. Owed shares are outside the cap: the old
 * settings owed them.
 *
 * A row with no record takes over the record of a deleted row of the same kind,
 * bonus type, date and job (one with the same pay first), so a row deleted and
 * typed in again does not post twice; a row with less pay takes over only that
 * part, and the rest is left for another row (a bonus split in two). Rows dated
 * before the first year the posting settles (`firstSettlingYear`) are left
 * alone. Returns what posts per year, the record entries to write and the keys
 * to drop: entries of a year that can no longer settle once `month` is the
 * stamp, and the old key of an entry taken over in full.
 */
function settleOtpPay(
  record: OtpPostedRecord,
  rows: readonly OtpRow[],
  scheme: OtpBaseScheme,
  fixedPay: OtpFixedPay,
  pct: number,
  month: string,
  stamp: string | undefined,
): { byYear: Record<string, number>; set: OtpPostedRecord; drop: string[] } {
  const year = yearOf(month);
  const byYear: Record<string, number> = {};
  const set: OtpPostedRecord = {};
  const drop: string[] = [];
  const live = new Set(rows.map(r => r.key));
  const orphans = Object.entries(record).filter(([key]) => !live.has(key));
  /** The deleted row's record `r` takes over, or undefined. */
  const adopt = (r: OtpRow): OtpPostedEntry | undefined => {
    const same = orphans
      .map((o, i) => ({ o, i }))
      .filter(({ o: [, e] }) => e.kind === r.kind && e.date === r.date
        && (e.type ?? '') === (r.type ?? '') && (e.jobId ?? '') === (r.jobId ?? ''));
    const hit = same.find(({ o: [, e] }) => e.pay === r.amount) ?? same[0];
    if (!hit) return undefined;
    const [key, e] = hit.o;
    const taken = partOf(e, r.amount);
    if (e.pay > r.amount) {
      const rest: OtpPostedEntry = { ...e, pay: e.pay - taken.pay, otp: e.otp - taken.otp };
      if (e.owed) rest.owed = e.owed - (taken.owed ?? 0);
      orphans[hit.i] = [key, rest];
      set[key] = rest;
    } else {
      orphans.splice(hit.i, 1);
      delete set[key];
      drop.push(key);
    }
    return taken;
  };
  for (let y = firstSettlingYear(stamp, month); y <= year; y++) {
    const through = y === year ? month : `${y}-12`;
    const shares = rowShares(rows, scheme, fixedPay, pct, y, through);
    const inYear = rowsIn(rows, y, through);
    const entries = new Map<string, OtpPostedEntry>();
    for (const r of inYear) {
      const e = record[r.key] ?? adopt(r);
      if (!e) continue;
      entries.set(r.key, e);
      if (!record[r.key]) set[r.key] = e;
    }
    // The room left this year: the share of the counted rows' pay less the share of
    // the part already settled (at most the pay a row has now), both at today's rate.
    const counted = inYear.filter(r => shares.has(r.key));
    const settled = counted.map(r => ({ date: r.date, type: r.type, amount: Math.min(r.amount, entries.get(r.key)?.pay ?? 0) }));
    let room = Math.max(0, [...shares.values()].reduce((a, b) => a + b, 0)
      - otpBonusShareToDate(fixedIn(fixedPay, scheme, y), settled, pct, `${y}-12`));
    let added = 0;
    for (const r of inYear) {
      const e = entries.get(r.key);
      const share = shares.get(r.key);
      if (!e) {
        if (share === undefined) continue;
        const add = Math.min(share, room);
        room -= add;
        set[r.key] = entryFor(r, add < share ? r.amount * (add / share) : r.amount, add);
        added += add;
        continue;
      }
      const due = share !== undefined && r.amount > e.pay
        ? Math.min((pct / 100) * (r.amount - e.pay), Math.max(0, share - e.otp))
        : 0;
      const extra = Math.min(due, room);
      room -= extra;
      const owed = (e.owed ?? 0) * (e.pay > 0 ? Math.min(1, r.amount / e.pay) : 1);
      const pay = extra < due ? e.pay + (r.amount - e.pay) * (extra / due) : Math.max(e.pay, r.amount);
      const next = entryFor(r, pay, e.otp + owed + extra);
      if (JSON.stringify(next) !== JSON.stringify(e)) set[r.key] = next;
      added += owed + extra;
    }
    byYear[String(y)] = added;
  }
  // Once `month` is the stamp, rows dated before last year can no longer settle.
  for (const [key, e] of Object.entries({ ...record, ...set })) {
    if (yearOf(e.date) >= year - 1) continue;
    delete set[key];
    if (key in record && !drop.includes(key)) drop.push(key);
  }
  return { byYear, set, drop };
}

/** Margin after the UTC month end: a client's month ends at most 12 h later (UTC−12); 14 h is a safe upper bound. */
const MAX_ZONE_MS = 14 * 3600_000;

/**
 * The per-row OTP record of `pension`. Data saved before the record was kept
 * per row has only a total per year (`otpBonusPostedByYear`), shared out over
 * the rows the scheme counts dated through the stamp. An id the app made
 * (`makeId`) holds the time the row was made; other ids (older MCP rows) do not.
 *
 * - No total this year: nothing posted, so every row is a late entry and posts.
 * - A row made after the stamp's month ended is a late entry: no posting saw it,
 *   since one would have moved the stamp. It stays unrecorded and posts.
 * - The total goes first to the other rows with a time, in the order they were
 *   made, each up to its share, as the postings saw them. A row it does not
 *   reach stays unrecorded (a late entry); one it covers in part posts the rest.
 * - Rows without a time share what is left by share, at most their share each,
 *   and all count as settled. It cannot be told which of them posted, so a late
 *   entry among them may never post its share, but no edit or delete can make a
 *   row post a second time.
 * - A total above the rows' shares (pay deleted or edited down) is dropped, so
 *   it holds nothing back.
 *
 * A year before this one with no total was never tracked: its rows count as
 * settled with nothing posted, so they never back-post.
 */
function otpRecordOf(
  pension: { otpLastPostedMonth?: string; otpBonusPosted?: OtpPostedRecord; otpBonusPostedByYear?: Record<string, number> },
  rows: readonly OtpRow[],
  scheme: OtpBaseScheme & { otpEmployerPct: number; otpEmployeePct: number },
  fixedPay: OtpFixedPay,
  month: string,
): OtpPostedRecord {
  if (pension.otpBonusPosted) return pension.otpBonusPosted;
  const stamp = pension.otpLastPostedMonth;
  if (!stamp) return {};
  const pct = scheme.otpEmployerPct + scheme.otpEmployeePct;
  const year = yearOf(month);
  // The end of the stamp's month in any time zone: a row made after it is late.
  const stampEnd = Date.UTC(yearOf(stamp), Number(stamp.slice(5, 7)), 1) + MAX_ZONE_MS;
  const out: OtpPostedRecord = {};
  for (let y = firstSettlingYear(stamp, month); y <= year; y++) {
    const through = postedThrough(stamp, y);
    if (!through) continue;
    const v = pension.otpBonusPostedByYear?.[String(y)];
    const total = typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : (y === year ? 0 : undefined);
    const shares = rowShares(rows, scheme, fixedPay, pct, y, through);
    const counted = rowsIn(rows, y, through).filter(r => shares.has(r.key));
    const shareOf = (r: OtpRow) => shares.get(r.key) ?? 0;
    if (total === undefined) {
      for (const r of counted) out[r.key] = entryFor(r, r.amount, 0);
      continue;
    }
    const timed = counted
      .filter(r => r.created !== undefined && r.created < stampEnd)
      .sort((a, b) => (a.created ?? 0) - (b.created ?? 0));
    const untimed = counted.filter(r => r.created === undefined);
    let left = total;
    for (const r of timed) {
      const share = shareOf(r);
      const give = Math.min(share, left);
      left -= give;
      if (give > 0 || share === 0) out[r.key] = entryFor(r, share > 0 ? r.amount * (give / share) : r.amount, give);
    }
    const untimedSum = untimed.reduce((a, r) => a + shareOf(r), 0);
    const part = untimedSum > 0 ? Math.min(1, left / untimedSum) : 1;
    for (const r of untimed) {
      if (total > 0 || shareOf(r) === 0) out[r.key] = entryFor(r, r.amount, shareOf(r) * part);
    }
  }
  return out;
}

/**
 * The OTP record after a posting in `month` that carried `change`
 * (`AutomationRule.otpBonusRecord`), applied to the record as it is now:
 * `drop` removed, `set` written. `base` is the record the posting read when the
 * pension had no per-row record yet (older data).
 */
export function applyOtpRecordChange(
  live: OtpPostedRecord | undefined,
  change: { set: OtpPostedRecord; drop: readonly string[]; base?: OtpPostedRecord },
): OtpPostedRecord {
  const out = { ...(live ?? change.base ?? {}) };
  for (const key of change.drop) delete out[key];
  return Object.assign(out, change.set);
}

/**
 * The OTP record when auto-post is switched on in `month`: the share of every
 * row the scheme counts, dated this year and last year up to `month`, counts as
 * already in the balance the user entered, so only pay from here on posts.
 * `scheme` carries the counted pay settings and the rate.
 */
export function otpBonusBaseline(
  fixedPay: OtpFixedPay,
  bonuses: readonly OtpBonus[],
  overtime: readonly OtpOvertime[],
  scheme: OtpBaseScheme & { otpEmployerPct: number; otpEmployeePct: number },
  month: string,
): OtpPostedRecord {
  const year = yearOf(month);
  const rows = otpRows(bonuses, overtime);
  const pct = scheme.otpEmployerPct + scheme.otpEmployeePct;
  const out: OtpPostedRecord = {};
  for (const y of [year - 1, year]) {
    const through = y === year ? month : `${y}-12`;
    const shares = rowShares(rows, scheme, fixedPay, pct, y, through);
    for (const r of rowsIn(rows, y, through)) {
      const share = shares.get(r.key);
      if (share !== undefined) out[r.key] = entryFor(r, r.amount, share);
    }
  }
  return out;
}

type OtpRecordPension = OtpBaseScheme & {
  otpAutoPost?: boolean; ipsAutoPost?: boolean; otpEmployerPct: number; otpEmployeePct: number;
  otpLastPostedMonth?: string; ipsLastPostedMonth?: string;
  otpBonusPosted?: OtpPostedRecord; otpBonusPostedByYear?: Record<string, number>;
};

/** The pension fields that hold the OTP record; a writer sets both (the per-year one to undefined). */
export const OTP_RECORD_KEYS = ['otpBonusPosted', 'otpBonusPostedByYear'] as const;

/** `pension` with `record` as its OTP record, the per-year record of older data dropped. */
const withRecord = <P extends OtpRecordPension>(pension: P, record: OtpPostedRecord): P =>
  ({ ...pension, otpBonusPosted: record, otpBonusPostedByYear: undefined });

/**
 * A loaded pension with auto-post on but never stamped (saved before switching
 * on stamped the month) would never post: an unstamped rule's start month is
 * always next month. Stamp it to `month` the way switching on does, with the
 * bonus baseline for OTP, so the first post lands next month and nothing
 * back-posts. Anything already stamped, or switched off, is returned as is.
 *
 * The baseline is the share of the pay the scheme counts now (`pension`'s
 * settings, with the job link already resolved by the caller via
 * `otpSchemeFor`). A later change to those settings goes through
 * `changeOtpScheme`, so nothing needs counting "as if" here.
 */
export function stampUnstampedAutoPost<P extends OtpRecordPension>(
  pension: P,
  fixedPay: OtpFixedPay,
  bonuses: readonly OtpBonus[],
  month: string,
  overtime: readonly OtpOvertime[] = [],
): P {
  const otp = pension.otpAutoPost === true && !pension.otpLastPostedMonth;
  const ips = pension.ipsAutoPost === true && !pension.ipsLastPostedMonth;
  if (!otp && !ips) return pension;
  const stamped = otp
    ? withRecord({ ...pension, otpLastPostedMonth: month }, otpBonusBaseline(fixedPay, bonuses, overtime, pension, month))
    : pension;
  return { ...stamped, ...(ips ? { ipsLastPostedMonth: month } : {}) };
}

/**
 * The pension after switching `target` auto-post on in `month`. A switch-on
 * re-stamps to `month` (and, for OTP, takes a fresh bonus baseline), as a fixed
 * expense does when it resumes: the months it was off are not caught up, since
 * the balance is the user's to keep right while it is off. A stamp already at
 * `month` is kept with its bonus record, so a quick off/on within the month
 * can't swallow a bonus added since the last posting.
 */
export function switchAutoPostOn<P extends OtpRecordPension>(
  pension: P,
  target: 'otp' | 'ips',
  fixedPay: OtpFixedPay,
  bonuses: readonly OtpBonus[],
  month: string,
  overtime: readonly OtpOvertime[] = [],
): P {
  if (target === 'otp') {
    const on = { ...pension, otpAutoPost: true };
    if (pension.otpLastPostedMonth === month) return on;
    return stampUnstampedAutoPost({ ...on, otpLastPostedMonth: undefined }, fixedPay, bonuses, month, overtime);
  }
  const on = { ...pension, ipsAutoPost: true };
  if (pension.ipsLastPostedMonth === month) return on;
  return stampUnstampedAutoPost({ ...on, ipsLastPostedMonth: undefined }, fixedPay, bonuses, month, overtime);
}

/**
 * The pension after changing its OTP base settings (`patch`: bonuses, overtime,
 * on-call, last year's pay, the job link) in `month`. The change applies from the next unposted month on,
 * so pay dated through the stamp (`otpLastPostedMonth`) stays settled under the
 * OLD settings, and pay dated after it follows the new ones. Whenever there is
 * a stamp, with auto-post on or off, each row dated through the stamp with pay
 * not yet settled (no record, or pay above what is recorded) is recorded:
 *
 * - counted by the new settings but not the old: settled with nothing posted,
 *   so turning a kind on mid-year or relinking never back-posts;
 * - counted by the old settings but not the new: a late entry the old settings
 *   still owed, recorded with its share under the old settings as owed, so the
 *   next posting pays it in full (unless the row is deleted first).
 *
 * A row counted by both posts at the next posting, as any late entry does. Recording with auto-post off matters
 * because switching it back on within the stamp's month keeps the record.
 * Bonuses and overtime share the 12G room above fixed pay as one pool: pay
 * settled through the stamp keeps the room it takes, in date order.
 * On-call and last year's pay also change the fixed twelfth, from the next one on.
 * Last year's pay moves a payment to the year after, so switching it on mid-year
 * can count a payment in two years, and switching it off in none. Full years
 * after the switch are what the plan gives.
 * `jobs` resolves the job link before and after (see `otpSchemeFor`).
 */
export function changeOtpScheme<P extends OtpRecordPension>(
  pension: P,
  patch: OtpBaseScheme,
  fixedPay: OtpFixedPay,
  bonuses: readonly OtpBonus[],
  overtime: readonly OtpOvertime[],
  jobs: readonly { id: string }[],
  month: string,
): P {
  const next = { ...pension, ...patch };
  const stamp = pension.otpLastPostedMonth;
  if (!stamp) return next;
  const oldScheme = otpSchemeFor(pension, jobs);
  const newScheme = otpSchemeFor(next, jobs);
  const rows = otpRows(bonuses, overtime);
  const record = { ...otpRecordOf(pension, rows, oldScheme, fixedPay, month) };
  const pct = pension.otpEmployerPct + pension.otpEmployeePct;
  for (let y = firstSettlingYear(stamp, month); y <= yearOf(month); y++) {
    const through = postedThrough(stamp, y);
    if (!through) continue;
    const oldShares = rowShares(rows, oldScheme, fixedPay, pct, y, through);
    for (const r of rowsIn(rows, y, through)) {
      const e = record[r.key];
      if (e && r.amount <= e.pay) continue;
      const oldShare = oldShares.get(r.key);
      const inNew = counts(newScheme, r, fixedPay);
      if (inNew === (oldShare !== undefined)) continue;
      // The pay not yet settled: the whole row, or the part above what is recorded.
      const owed = oldShare === undefined ? 0
        : e ? Math.min((pct / 100) * (r.amount - e.pay), Math.max(0, oldShare - e.otp)) : oldShare;
      record[r.key] = entryFor(r, r.amount, e?.otp ?? 0, (e?.owed ?? 0) + owed);
    }
  }
  return withRecord(next, record);
}

/**
 * The pension before bonus or overtime rows are deleted or edited:
 * `bonuses` and `overtime` are the rows as they are before the change. A
 * per-row record needs nothing (see `settleOtpPay` for how a deleted or edited
 * row posts). A per-year record of older data is turned into the per-row record
 * first (`otpRecordOf`), while the rows still match what was posted, so the
 * change cannot shift the total onto other rows. Returns `pension` itself when
 * there is nothing to turn. `jobs` resolves the job link.
 */
export function pensionBeforePayChange<P extends OtpRecordPension>(
  pension: P,
  fixedPay: OtpFixedPay,
  bonuses: readonly OtpBonus[],
  overtime: readonly OtpOvertime[],
  jobs: readonly { id: string }[],
  month: string,
): P {
  if (pension.otpBonusPosted || !pension.otpLastPostedMonth || !pension.otpBonusPostedByYear) return pension;
  return withRecord(pension, otpRecordOf(pension, otpRows(bonuses, overtime), otpSchemeFor(pension, jobs), fixedPay, month));
}

/**
 * The pension after a payslip import adds the rows `added`. A row dated before
 * `confirmedMonth`, the month the user last entered the OTP balance, is in that
 * balance already, so it is recorded as settled with nothing posted. The others
 * stay unrecorded and post, as any new row does. `bonuses` and `overtime` are
 * the rows before the import: a record of older data is made per row from them
 * first. Never stamped = nothing to do, as switching auto-post on takes its own
 * baseline. A row in a year that can no longer settle needs no record. Returns
 * `pension` itself when no row is settled. `jobs` resolves the job link.
 */
export function pensionAfterPayImport<P extends OtpRecordPension>(
  pension: P,
  added: { bonuses: readonly OtpBonus[]; overtime: readonly OtpOvertime[] },
  confirmedMonth: string | undefined,
  fixedPay: OtpFixedPay,
  bonuses: readonly OtpBonus[],
  overtime: readonly OtpOvertime[],
  jobs: readonly { id: string }[],
  month: string,
): P {
  const stamp = pension.otpLastPostedMonth;
  if (!stamp || !confirmedMonth) return pension;
  const settled = otpRows(added.bonuses, added.overtime)
    .filter(r => r.date.slice(0, 7) < confirmedMonth && yearOf(r.date) >= firstSettlingYear(stamp, month));
  if (settled.length === 0) return pension;
  const record = otpRecordOf(pension, otpRows(bonuses, overtime), otpSchemeFor(pension, jobs), fixedPay, month);
  return withRecord(pension, { ...record, ...Object.fromEntries(settled.map(r => [r.key, entryFor(r, r.amount, 0)])) });
}

/**
 * The pension after the job `jobId` is removed with its bonus and overtime rows
 * (`bonuses` and `overtime` are the rows before the removal). The record is
 * made per row first (`pensionBeforePayChange`); the deleted rows' records stay
 * as OTP already posted, hold nothing back, and are taken over if the rows are
 * typed in again. Then a scheme linked to that job falls back to every job's
 * pay, applied as a settings change (`changeOtpScheme`) on the rows that
 * remain. The fixed pay is what the remaining jobs earn, as the next posting
 * will use. The old link is resolved as if the job still exists (it does until
 * this removal), whether `jobs` is the list before or after it. A pension that
 * neither step changes is returned as is.
 */
export function pensionAfterJobRemoved<P extends OtpRecordPension>(
  pension: P,
  jobId: string,
  salaries: readonly SalaryEntry[],
  jobs: readonly JobEntry[],
  bonuses: readonly OtpBonus[],
  overtime: readonly OtpOvertime[],
  month: string,
): P {
  const before = [...jobs.filter(j => j.id !== jobId), { id: jobId }];
  const fixedBefore = otpPayBasis({ salaries, jobs, bonuses, overtime }, month);
  const perRow = pensionBeforePayChange(pension, fixedBefore, bonuses, overtime, before, month);
  if (pension.otpJobId !== jobId) return perRow;
  const remaining = jobs.filter(j => j.id !== jobId);
  const rest = {
    salaries: salaries.filter(s => s.jobId !== jobId), jobs: remaining,
    bonuses: bonuses.filter(b => b.jobId !== jobId), overtime: overtime.filter(o => o.jobId !== jobId),
  };
  return changeOtpScheme(
    perRow, { otpJobId: undefined }, otpPayBasis(rest, month), rest.bonuses, rest.overtime, before, month,
  );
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
  const pay = {
    salaries: data.salaries ?? current.salaries ?? [], jobs: data.jobs,
    bonuses: data.bonuses ?? current.bonuses ?? [], overtime: data.overtime ?? current.overtime ?? [],
  };
  const rebased = changeOtpScheme(
    pension, { otpJobId: undefined }, otpPayBasis(pay, month), pay.bonuses, pay.overtime, current.jobs ?? [], month,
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
  const resolved = otpSchemeFor(merged, jobs);
  const stamped = stampUnstampedAutoPost(resolved, otpPayBasis({ salaries, jobs, bonuses, overtime }, month), bonuses, month, overtime);
  if (stamped === resolved) return data;
  const { otpLastPostedMonth, ipsLastPostedMonth, otpBonusPosted, otpBonusPostedByYear } = stamped;
  return {
    ...data,
    pension: {
      ...data.pension,
      ...(otpLastPostedMonth !== merged.otpLastPostedMonth
        ? { otpLastPostedMonth, otpBonusPosted, otpBonusPostedByYear } : {}),
      ...(ipsLastPostedMonth !== merged.ipsLastPostedMonth ? { ipsLastPostedMonth } : {}),
    },
  };
}
