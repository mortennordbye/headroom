// Import from Skatteetaten: what the «Headroom: Skatteetaten» bookmark sends
// in its link, or the file the console code downloads, from
// skatt.skatteetaten.no (see bookmarklet.ts), read, checked and
// planned against the stored payslips and tax card. Pure and React-free so the
// Salary page's import window and the MCP tool share one parser and one merge.
//
// What the file carries, per source:
// - a-melding (aorinnsyn): per month and employer, gross pay, withheld tax and
//   fixed salary. Summed over employers into one payslip per month.
// - fastsatt skattemelding: the year's assessed tax (beregnet skatt).
// - Min skatt: the current skattekort (prosenttrekk or tabelltrekk).
// - skattekort: Skatteetaten's forecast of this year's income and tax.
//
// A year's settlement is withheld (sum of that year's a-melding trekk) minus
// the assessed tax: positive = overskytende (refund), negative = restskatt. It
// leaves out rentegodtgjørelse and interest on restskatt, so it can differ from
// the skatteoppgjør letter by a few hundred kroner.

import type { MonthlyPayslip } from '../../context/FinanceContext';
import { sanitizeTaxCard, type TaxCard } from '../forskuddstrekk';
import { readLinkEnvelope } from '../bookmarklet/link';
import { A_MELDING_DAY } from '../reminders';

export const EXPORT_FORMAT = 'headroom-skatteetaten';
export const EXPORT_VERSION = 1;

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Upper bound on months and assessments in one export. */
const MAX_EXPORT_ROWS = 2000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** One employer's a-melding for one month, as the bookmarklet writes it. */
export interface ExportMonth {
  period: string;    // 'YYYY-MM'
  employer: string;  // display name, only shown in the review
  gross: number;     // sum of all income lines (Inntekt), payments in kind included
  cash: number;      // the cash part of gross (kontantytelse): what is paid out before tax
  withheld: number;  // forskuddstrekk, positive
  base: number;      // fastlønn
  holidayPaid: number; // feriepenger paid out this month (part of gross)
}

export interface SkatteetatenExport {
  fetchedAt: string; // 'YYYY-MM-DD'
  months: ExportMonth[];
  assessments: { year: number; assessedTax: number }[];
  taxCard: TaxCard | null;
  prognosis: TaxPrognosis | null;
}

/** Skatteetaten's forecast behind the skattekort. */
export interface TaxPrognosis {
  year: number;
  income: number; // personinntekt from pay the card assumes
  tax: number;    // total tax the card assumes
}

export interface TaxSettlement {
  year: number;
  income: number;      // gross pay from the a-melding
  withheld: number;    // forskuddstrekk from the a-melding
  assessedTax: number; // beregnet skatt
}

/** Persisted: what the last Skatteetaten import brought besides payslips. */
export interface SkatteetatenData {
  importedAt: string;       // 'YYYY-MM-DD'
  lastMonth: string | null; // the newest a-melding month in the import that is due (see aMeldingOpen)
  settlements: TaxSettlement[];
  prognosis: TaxPrognosis | null;
}

/** `old-version`: a file from an older bookmark or console code; the user should fetch a new one. */
export type SkatteetatenFormatErrorCode = 'format' | 'old-version';

export class SkatteetatenFormatError extends Error {
  readonly code: SkatteetatenFormatErrorCode;
  constructor(message: string, code: SkatteetatenFormatErrorCode = 'format') {
    super(message);
    this.code = code;
  }
}

/** withheld − assessed: > 0 refund (overskytende), < 0 restskatt. */
export const settlementResult = (s: TaxSettlement): number => s.withheld - s.assessedTax;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isYear = (v: unknown): v is number => finite(v) && Number.isInteger(v) && v >= 2000 && v <= 2100;
const round2 = (n: number) => Math.round(n * 100) / 100;

function fail(what: string): never {
  throw new SkatteetatenFormatError(`Filen ser ikke ut som en eksport fra Skatteetaten (${what}).`);
}

function readTaxCard(v: unknown): TaxCard | null {
  if (v == null) return null;
  // An odd card is read as no card, so it never blocks the months and settlements.
  if (!isObj(v) || !isYear(v.year) || typeof v.value !== 'string') return null;
  const value = v.value.trim().replace(',', '.');
  if (v.kind === 'prosent') return sanitizeTaxCard({ kind: 'percent', pct: Number(value), year: v.year });
  if (v.kind === 'tabell') return sanitizeTaxCard({ kind: 'table', table: value, year: v.year });
  return null; // frikort and other kinds: nothing Headroom models
}

/**
 * Read and check the downloaded file. Throws SkatteetatenFormatError with a
 * Norwegian message on anything that is not a complete, current-version export,
 * so an import never writes half a file.
 */
export function parseSkatteetatenExport(text: string): SkatteetatenExport {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail('ikke JSON');
  }
  return readExport(raw);
}

/** What a bookmark link gives: see {@link parseSkatteetatenLink}. */
export type SkatteetatenLinkResult = { exp: SkatteetatenExport; bookmarkVersion: number } | 'changed' | 'outdated' | null;

/**
 * Read the decoded payload of a bookmark link (`{ v: 1, bv, src, exp }`, see
 * bookmarklet.ts). `exp` is checked as strictly as the file. Returns null when
 * the link can't be read at all, and `'changed'` when it carries an export that
 * fails the check (Skatteetaten changed its JSON, or an odd bookmark read it),
 * and `'outdated'` when the export has an older format (an old bookmark).
 */
export function parseSkatteetatenLink(raw: unknown): SkatteetatenLinkResult {
  const env = readLinkEnvelope(raw, 'skatteetaten');
  if (!env || !isObj(env.record.exp)) return null;
  try {
    return { exp: readExport(env.record.exp), bookmarkVersion: env.bookmarkVersion };
  } catch (e) {
    return e instanceof SkatteetatenFormatError && e.code === 'old-version' ? 'outdated' : 'changed';
  }
}

/** The check both entries share, on the parsed export. Throws SkatteetatenFormatError. */
function readExport(raw: unknown): SkatteetatenExport {
  if (!isObj(raw) || raw.format !== EXPORT_FORMAT) fail('feil format');
  if (typeof raw.version === 'number' && raw.version < EXPORT_VERSION) {
    throw new SkatteetatenFormatError(
      'Filen er fra et eldre bokmerke eller en eldre kode. Hent en ny fil med koden fra Headroom.',
      'old-version',
    );
  }
  if (raw.version !== EXPORT_VERSION) fail(`versjon ${String(raw.version)}`);
  if (typeof raw.fetchedAt !== 'string' || !DAY_RE.test(raw.fetchedAt.slice(0, 10))) fail('dato');
  if (!Array.isArray(raw.months) || !Array.isArray(raw.assessments)) fail('mangler data');
  // Nine years of a-melding from a few employers is a few hundred rows; refuse far more.
  if (raw.months.length > MAX_EXPORT_ROWS || raw.assessments.length > MAX_EXPORT_ROWS) fail('for mange rader');

  const months: ExportMonth[] = raw.months.map((m) => {
    if (!isObj(m) || typeof m.period !== 'string' || !MONTH_RE.test(m.period)) fail('måned');
    if (!finite(m.gross) || !finite(m.withheld) || !finite(m.base) || !finite(m.holidayPaid)) fail(`beløp i ${m.period}`);
    if (m.cash !== undefined && !finite(m.cash)) fail(`beløp i ${m.period}`);
    return {
      period: m.period,
      employer: typeof m.employer === 'string' ? m.employer.slice(0, 120) : '',
      gross: m.gross,
      cash: finite(m.cash) ? m.cash : m.gross,
      withheld: m.withheld,
      base: m.base,
      holidayPaid: m.holidayPaid,
    };
  });
  const assessments = raw.assessments.map((a) => {
    if (!isObj(a) || !isYear(a.year) || !finite(a.assessedTax) || a.assessedTax < 0) fail('beregnet skatt');
    return { year: a.year, assessedTax: a.assessedTax };
  });
  let prognosis: TaxPrognosis | null = null;
  if (raw.prognosis != null) {
    const p = raw.prognosis;
    if (!isObj(p) || !isYear(p.year) || !finite(p.income) || !finite(p.tax) || p.income < 0 || p.tax < 0) fail('prognose');
    prognosis = { year: p.year, income: p.income, tax: p.tax };
  }
  return { fetchedAt: raw.fetchedAt.slice(0, 10), months, assessments, taxCard: readTaxCard(raw.taxCard), prognosis };
}

/** One month summed over employers. */
export interface MonthTotal {
  month: string;
  gross: number;
  cash: number;
  tax: number;
  base: number;
  holidayPaid: number;
  employers: string[];
}

/** Sum the a-melding per month over employers; months with no pay and no trekk drop out. */
export function monthTotals(exp: SkatteetatenExport): MonthTotal[] {
  const by = new Map<string, MonthTotal>();
  for (const m of exp.months) {
    const t = by.get(m.period) ?? { month: m.period, gross: 0, cash: 0, tax: 0, base: 0, holidayPaid: 0, employers: [] };
    t.gross += m.gross;
    t.cash += m.cash;
    t.tax += m.withheld;
    t.base += m.base;
    t.holidayPaid += m.holidayPaid;
    if (m.employer && !t.employers.includes(m.employer)) t.employers.push(m.employer);
    by.set(m.period, t);
  }
  return [...by.values()]
    .map((t) => ({ ...t, gross: round2(t.gross), cash: round2(t.cash), tax: round2(t.tax), base: round2(t.base), holidayPaid: round2(t.holidayPaid) }))
    .filter((t) => t.gross !== 0 || t.tax !== 0)
    .sort((a, b) => a.month.localeCompare(b.month));
}

/** A settlement per assessed year that also has a-melding months. */
export function settlementsFrom(exp: SkatteetatenExport): TaxSettlement[] {
  const totals = monthTotals(exp);
  const out: TaxSettlement[] = [];
  for (const a of exp.assessments) {
    const months = totals.filter((t) => t.month.startsWith(`${a.year}-`));
    if (months.length === 0) continue;
    out.push({
      year: a.year,
      income: round2(months.reduce((s, t) => s + t.gross, 0)),
      withheld: round2(months.reduce((s, t) => s + t.tax, 0)),
      assessedTax: a.assessedTax,
    });
  }
  return out.sort((a, b) => a.year - b.year);
}

export type MonthChangeKind = 'new' | 'changed' | 'same';

export interface MonthChange {
  month: string;
  kind: MonthChangeKind;
  before: { gross: number; tax: number; net: number } | null;
  /**
   * net: a new month's cash pay − tax. A stored month keeps its net, plus the
   * cash pay − tax of every other employer when one employer in the month's
   * a-melding matches the stored payslip (a job change month: the payslip is
   * from one employer, the a-melding has both).
   */
  after: { gross: number; tax: number; net: number };
  employers: string[];
  holidayPaid: number;
}

export interface SkatteetatenImportPlan {
  months: MonthChange[];
  taxCard: { before: TaxCard | null; after: TaxCard } | null; // null = unchanged or none in the file
  data: SkatteetatenData;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1;

/**
 * True while the month's a-melding is not due yet on `day`: employers must
 * deliver it by the 5th of the next month (A_MELDING_DAY, the day the
 * reminders start to expect it), so until then a month can hold only part of
 * its pay, such as a late line from a former employer.
 */
export function aMeldingOpen(month: string, day: string): boolean {
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return day < `${next}-${String(A_MELDING_DAY).padStart(2, '0')}`;
}

const sameCard = (a: TaxCard | null, b: TaxCard) => a != null && JSON.stringify(a) === JSON.stringify(b);

/** What an import would change, for the review. Writes nothing. */
export function planSkatteetatenImport(
  exp: SkatteetatenExport,
  payslips: Record<string, MonthlyPayslip>,
  taxCard: TaxCard | null,
): SkatteetatenImportPlan {
  const totals = monthTotals(exp);
  const due = totals.filter((t) => !aMeldingOpen(t.month, exp.fetchedAt));
  // A month Headroom does not have, with no pay (only trekk or a correction),
  // would become a zero or negative payslip: it is left out. So is a month
  // whose a-melding is not due yet: it may hold only part of its pay so far.
  const months: MonthChange[] = due.filter((t) => payslips[t.month] || t.gross > 0).map((t) => {
    const cur = payslips[t.month];
    if (!cur) {
      const after = { gross: t.gross, tax: t.tax, net: round2(t.cash - t.tax) };
      return { month: t.month, kind: 'new', before: null, after, employers: t.employers, holidayPaid: t.holidayPaid };
    }
    const before = { gross: cur.gross, tax: cur.tax, net: cur.net };
    const kind: MonthChangeKind = near(cur.gross, t.gross) && near(cur.tax, t.tax) ? 'same' : 'changed';
    const net = kind === 'changed' ? round2(cur.net + otherEmployersNet(exp, t.month, cur)) : cur.net;
    return { month: t.month, kind, before, after: { gross: t.gross, tax: t.tax, net }, employers: t.employers, holidayPaid: t.holidayPaid };
  });
  return {
    months,
    taxCard: exp.taxCard && !sameCard(taxCard, exp.taxCard) ? { before: taxCard, after: exp.taxCard } : null,
    data: {
      importedAt: exp.fetchedAt,
      // The newest month that is due, so an open one never reads as reported.
      lastMonth: due.length ? due[due.length - 1].month : null,
      settlements: settlementsFrom(exp),
      prognosis: exp.prognosis,
    },
  };
}

/**
 * Cash pay − tax of the employers in the month's a-melding that are not on the
 * stored payslip. 0 unless exactly one employer matches the payslip's gross
 * and tax: with no match (a corrected a-melding, say) Headroom cannot tell
 * which pay the payslip's net already holds.
 */
function otherEmployersNet(exp: SkatteetatenExport, month: string, cur: MonthlyPayslip): number {
  const by = new Map<string, { gross: number; cash: number; tax: number }>();
  for (const m of exp.months) {
    if (m.period !== month) continue;
    const e = by.get(m.employer) ?? { gross: 0, cash: 0, tax: 0 };
    e.gross += m.gross;
    e.cash += m.cash;
    e.tax += m.withheld;
    by.set(m.employer, e);
  }
  const groups = [...by.values()];
  const matches = groups.filter((e) => near(e.gross, cur.gross) && near(e.tax, cur.tax));
  if (groups.length < 2 || matches.length !== 1) return 0;
  return groups.filter((e) => e !== matches[0]).reduce((s, e) => s + e.cash - e.tax, 0);
}

/**
 * The payslips after the import. A month already stored gets the a-melding's
 * gross and tax, the net the plan worked out (see MonthChange.after), and
 * keeps everything else (base, holiday pay accrued, reimbursements). A new
 * month gets net = cash pay − tax, since the a-melding has no net pay. Months
 * marked 'same' are left as they are.
 */
export function applySkatteetatenPayslips(
  payslips: Record<string, MonthlyPayslip>,
  plan: SkatteetatenImportPlan,
  totals: MonthTotal[],
): Record<string, MonthlyPayslip> {
  const next = { ...payslips };
  const byMonth = new Map(totals.map((t) => [t.month, t]));
  for (const c of plan.months) {
    if (c.kind === 'same') continue;
    const cur = next[c.month];
    if (cur) {
      next[c.month] = { ...cur, gross: c.after.gross, tax: c.after.tax, net: c.after.net };
    } else {
      next[c.month] = { gross: c.after.gross, tax: c.after.tax, net: c.after.net, base: byMonth.get(c.month)?.base ?? 0 };
    }
  }
  return next;
}

/**
 * Budget income after the import: a month whose net the import changed gets
 * the new net, but only when its income was the old net (set from the payslip).
 * An income typed to something else, or a month with none, is left alone.
 */
export function applySkatteetatenIncomes(
  incomes: Record<string, number>,
  plan: SkatteetatenImportPlan,
): Record<string, number> {
  let next = incomes;
  for (const c of plan.months) {
    if (c.kind !== 'changed' || !c.before || near(c.before.net, c.after.net)) continue;
    const cur = incomes[c.month];
    if (cur === undefined || !near(cur, c.before.net)) continue;
    if (next === incomes) next = { ...incomes };
    next[c.month] = c.after.net;
  }
  return next;
}

/** Persisted-field guard: a malformed value reads as null. */
export function sanitizeSkatteetatenData(v: unknown): SkatteetatenData | null {
  if (!isObj(v) || typeof v.importedAt !== 'string' || !DAY_RE.test(v.importedAt)) return null;
  const lastMonth = typeof v.lastMonth === 'string' && MONTH_RE.test(v.lastMonth) ? v.lastMonth : null;
  const settlements = Array.isArray(v.settlements)
    ? v.settlements.filter((s): s is TaxSettlement => isObj(s) && isYear(s.year)
      && finite(s.income) && finite(s.withheld) && finite(s.assessedTax))
      .map((s) => ({ year: s.year, income: s.income, withheld: s.withheld, assessedTax: s.assessedTax }))
    : [];
  const p = v.prognosis;
  const prognosis = isObj(p) && isYear(p.year) && finite(p.income) && finite(p.tax)
    ? { year: p.year, income: p.income, tax: p.tax } : null;
  return { importedAt: v.importedAt, lastMonth, settlements, prognosis };
}

/**
 * Skatteetaten's forecast income next to this year's projected gross, when
 * they differ by more than `thresholdPct` of the forecast. Null when there is
 * no forecast for `year`, or the two agree. A large gap means the skattekort
 * was set for a different income, so the trekk will be off.
 */
export function prognosisIncomeGap(
  prognosis: TaxPrognosis | null,
  year: number,
  projectedAnnualGross: number,
  thresholdPct = 5,
): { prognosisIncome: number; projectedIncome: number } | null {
  if (!prognosis || prognosis.year !== year || !(prognosis.income > 0) || !finite(projectedAnnualGross)) return null;
  const gapPct = (Math.abs(prognosis.income - projectedAnnualGross) / prognosis.income) * 100;
  return gapPct > thresholdPct ? { prognosisIncome: prognosis.income, projectedIncome: projectedAnnualGross } : null;
}
