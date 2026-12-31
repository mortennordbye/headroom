// Billed hours per job and month: what the client is invoiced against what the
// job pays, and a commission worked out as a share of the invoiced amount. Pure,
// so the Salary page and the MCP server read the same figures.
import type { BilledHoursEntry, BonusEntry, JobEntry, OvertimeEntry, SalaryEntry } from '../context/FinanceContext';
import { activeJobBreakdown } from './salary';
import { coerceNumber } from './sanitizePayload';
import { isValidYearMonth } from './validators';

const amount = (v: unknown): number => Math.max(0, coerceNumber(v) ?? 0);

/** Stored rows from untrusted data: a row without an id, a job or a real month is dropped, and hours and rate are 0 or more. */
export function sanitizeBilledHours(v: unknown): BilledHoursEntry[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((r): r is BilledHoursEntry => !!r && typeof r === 'object' && typeof r.id === 'string'
      && typeof r.jobId === 'string' && typeof r.periodMonth === 'string' && isValidYearMonth(r.periodMonth))
    .map(r => ({ ...r, hours: amount(r.hours), rate: amount(r.rate) }));
}

/** What a row invoices, ex. VAT. */
export const invoicedOf = (r: Pick<BilledHoursEntry, 'hours' | 'rate'>): number => amount(r.hours) * amount(r.rate);

/** Commission as `pct` percent of an invoiced amount, in whole kroner. */
export const commissionOf = (invoiced: number, pct: number): number => Math.round(amount(invoiced) * amount(pct) / 100);

/** One job's invoiced value and pay over a period. */
export interface BillingRow {
  jobId: string;
  hours: number;
  /** Hours × rate, ex. VAT. */
  invoiced: number;
  /** Gross pay from the job: salary, on-call, bonus, commission and overtime. Not holiday pay, payroll tax or pension. */
  pay: number;
  /** Pay as a percent of invoiced; null when nothing was invoiced. */
  paySharePct: number | null;
}
export interface BillingMonth extends BillingRow { month: string }
/** `months` = the number of months with billed hours. Hours, invoiced and pay are for those months, and `pay`
 *  also holds `otherCommission`: the job's commission paid in the year's other months. */
export interface BillingYear extends BillingRow { year: number; months: number; otherCommission: number }

const share = (pay: number, invoiced: number): number | null => (invoiced > 0 ? (pay / invoiced) * 100 : null);

/**
 * One row per job and month with billed hours, newest month first. A month's
 * rows for the same job (several clients) are added up. The pay is what the job
 * paid in that month, so a commission counts in the month it is paid, which can
 * be later than the hours behind it. Only months with billed hours get a row;
 * `billingByYear` adds the commission paid in the others. Rows of a job that no
 * longer exists are left out.
 */
export function billingByMonth(
  rows: readonly BilledHoursEntry[],
  pay: { salaries: SalaryEntry[]; jobs: JobEntry[]; bonuses: readonly BonusEntry[]; overtime: readonly OvertimeEntry[] },
): BillingMonth[] {
  const byKey = new Map<string, BillingMonth>();
  for (const r of sanitizeBilledHours(rows)) {
    if (!pay.jobs.some(j => j.id === r.jobId)) continue;
    const key = `${r.periodMonth}|${r.jobId}`;
    let m = byKey.get(key);
    if (!m) byKey.set(key, m = { month: r.periodMonth, jobId: r.jobId, hours: 0, invoiced: 0, pay: 0, paySharePct: null });
    m.hours += r.hours;
    m.invoiced += invoicedOf(r);
  }
  for (const m of byKey.values()) {
    const inMonth = (e: { date: string; jobId?: string }) => e.jobId === m.jobId && e.date.startsWith(m.month);
    m.pay = amount(activeJobBreakdown(pay.salaries, pay.jobs, m.month).find(c => c.jobId === m.jobId)?.gross) / 12
      // A holiday-pay row is not pay on top: the salary already stands for it.
      + pay.bonuses.reduce((s, b) => (b.type !== 'holiday_pay' && inMonth(b) ? s + amount(b.amount) : s), 0)
      + pay.overtime.reduce((s, o) => (inMonth(o) ? s + amount(o.amount) : s), 0);
    m.paySharePct = share(m.pay, m.invoiced);
  }
  return [...byKey.values()].sort((a, b) => b.month.localeCompare(a.month) || a.jobId.localeCompare(b.jobId));
}

/**
 * `billingByMonth` added up per year and job, newest year first. A commission of
 * the job counts in the year it is paid, whatever month that is: it is often
 * paid after the hours, also in a month with none. A year without billed hours
 * for the job has no row.
 */
export function billingByYear(months: readonly BillingMonth[], bonuses: readonly BonusEntry[]): BillingYear[] {
  const byKey = new Map<string, BillingYear>();
  for (const m of months) {
    const year = Number(m.month.slice(0, 4));
    const key = `${year}|${m.jobId}`;
    let y = byKey.get(key);
    if (!y) byKey.set(key, y = { year, jobId: m.jobId, months: 0, hours: 0, invoiced: 0, pay: 0, otherCommission: 0, paySharePct: null });
    y.months += 1;
    y.hours += m.hours;
    y.invoiced += m.invoiced;
    y.pay += m.pay;
  }
  const billed = new Set(months.map(m => `${m.month}|${m.jobId}`));
  for (const b of bonuses) {
    const y = b.type === 'commission' ? byKey.get(`${Number(b.date.slice(0, 4))}|${b.jobId}`) : undefined;
    if (!y || billed.has(`${b.date.slice(0, 7)}|${b.jobId}`)) continue;
    y.otherCommission += amount(b.amount);
    y.pay += amount(b.amount);
  }
  return [...byKey.values()]
    .map(y => ({ ...y, paySharePct: share(y.pay, y.invoiced) }))
    .sort((a, b) => b.year - a.year || a.jobId.localeCompare(b.jobId));
}
