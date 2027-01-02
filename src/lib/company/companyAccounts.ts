/**
 * The company's public annual accounts from Brønnøysund (GET /api/brreg/:orgnr,
 * server/brreg.js), saved on the company model as `companyModel.accounts` so
 * Avansert can compare the model with them. Only the numbers the comparison
 * needs and the facts behind the warnings are kept.
 *
 * This module imports nothing from companyCost.ts at run time, so the sanitizer
 * there can use `sanitizeAccounts` without an import cycle.
 */

import { coerceNumber } from '../sanitizePayload';
import { isValidOrgnr } from '../validators';
import type { CalibrateMove } from './companyCalibrate';

export type AccountsType = 'SELSKAP' | 'KONSERN';

export interface CompanyAccounts {
  orgnr: string;
  name: string;
  /** The accounting year (the year the period ends). */
  year: number;
  /** SELSKAP: the company's own accounts; KONSERN: the group's. */
  type: AccountsType;
  /** ISO code; the model is in NOK. */
  currency: string;
  /** Sum of operating income (sum driftsinntekter), kr. */
  revenue: number;
  /** Operating result (driftsresultat), kr. */
  operatingResult: number;
  /** Net finance (nettoFinans: finance income less finance costs), kr; missing when not filed. */
  netFinance?: number;
  /** Result before tax (ordinært resultat før skattekostnad), kr; missing when not filed. */
  resultBeforeTax?: number;
  /** Result after tax (årsresultat), kr; missing when not filed. */
  annualResult?: number;
  /** Equity at the end of the year (sum egenkapital), kr; missing when not filed. */
  equity?: number;
  /** Persons registered as employees (not FTE), or null when not registered. */
  employees: number | null;
  /** Organisation form code, e.g. AS, ASA, ENK. */
  formCode: string;
  /** Main NACE code (næringskode 1), e.g. 62.020. */
  naceCode: string;
  /** Has a parent entity in the register (overordnet enhet). */
  hasParent: boolean;
  /** Registered as part of a group (konsern). */
  inGroup: boolean;
  /** ISO time the app fetched it. */
  fetchedAt: string;
  /**
   * ISO time of the last "Gjør modellen lik regnskapet" (fitModelToAccounts in
   * companyCalibrate.ts). Missing: the model was not fitted to these accounts,
   * or the answers or groups changed after the fit (markQuickEdited and
   * buildModelFromAnswers drop it).
   */
  fittedAt?: string;
  /** What that fit moved; present together with fittedAt. */
  fitMoves?: CalibrateMove[];
}

/** What one lookup gave, for the card. */
export type BrregLookup =
  | { kind: 'accounts'; accounts: CompanyAccounts; stale: boolean }
  | { kind: 'noAccounts'; name: string; formCode: string }
  | { kind: 'notFound' }
  | { kind: 'invalid' }
  | { kind: 'unavailable' };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

const FIT_KEYS = new Set(['typicalBillablePct', 'salary']);

/** The stored fit's moves repaired: known keys, finite numbers, at most one per key. */
function sanitizeFitMoves(v: unknown): CalibrateMove[] {
  if (!Array.isArray(v)) return [];
  const out: CalibrateMove[] = [];
  for (const m of v) {
    if (!isObj(m) || !FIT_KEYS.has(m.key as string) || out.some((x) => x.key === m.key)) continue;
    const from = finite(m.from);
    const to = finite(m.to);
    if (from !== undefined && to !== undefined) out.push({ key: m.key as CalibrateMove['key'], from, to });
  }
  return out;
}

/** The accounts without the fit marker (fittedAt, fitMoves). */
export function withoutFit(a: CompanyAccounts): CompanyAccounts {
  const { fittedAt: _at, fitMoves: _moves, ...rest } = a;
  return rest;
}

/** The stored accounts repaired, or undefined when they are not usable. */
export function sanitizeAccounts(v: unknown): CompanyAccounts | undefined {
  if (!isObj(v)) return undefined;
  const orgnr = typeof v.orgnr === 'string' ? v.orgnr : '';
  const year = coerceNumber(v.year);
  const revenue = coerceNumber(v.revenue);
  const operatingResult = coerceNumber(v.operatingResult);
  if (!isValidOrgnr(orgnr) || year === undefined || !Number.isInteger(year) || year < 1900 || year > 2200
    || revenue === undefined || operatingResult === undefined) return undefined;
  const employees = coerceNumber(v.employees);
  const below = Object.fromEntries((['netFinance', 'resultBeforeTax', 'annualResult', 'equity'] as const)
    .map((k) => [k, coerceNumber(v[k])] as const).filter(([, n]) => n !== undefined));
  const fittedAt = typeof v.fittedAt === 'string' && !Number.isNaN(Date.parse(v.fittedAt)) ? v.fittedAt : undefined;
  return {
    orgnr,
    name: str(v.name, 200),
    year,
    type: v.type === 'KONSERN' ? 'KONSERN' : 'SELSKAP',
    // A garbled currency is '' (not NOK), so the fit refuses it.
    currency: typeof v.currency === 'string' && /^[A-Z]{3}$/.test(v.currency) ? v.currency : '',
    revenue,
    operatingResult,
    ...below,
    employees: employees !== undefined && employees >= 0 ? Math.round(employees) : null,
    formCode: str(v.formCode, 10),
    naceCode: str(v.naceCode, 10),
    hasParent: v.hasParent === true,
    inGroup: v.inGroup === true,
    fetchedAt: typeof v.fetchedAt === 'string' && !Number.isNaN(Date.parse(v.fetchedAt)) ? v.fetchedAt : new Date(0).toISOString(),
    ...(fittedAt ? { fittedAt, fitMoves: sanitizeFitMoves(v.fitMoves) } : {}),
  };
}

/**
 * Read one answer of GET /api/brreg/:orgnr. A body that is not the expected
 * shape counts as "unavailable", never as numbers.
 */
export function parseBrregResponse(status: number, data: unknown, orgnr: string): BrregLookup {
  if (status === 400) return { kind: 'invalid' };
  if (status === 404) return { kind: 'notFound' };
  if (status !== 200 || !isObj(data) || data.available !== true || !isObj(data.entity)) return { kind: 'unavailable' };
  const e = data.entity;
  if (data.noAccounts === true) return { kind: 'noAccounts', name: str(e.name, 200), formCode: str(e.formCode, 10) };
  const a = isObj(data.accounts) ? data.accounts : null;
  if (!a || finite(a.revenue) === undefined || finite(a.operatingResult) === undefined) return { kind: 'unavailable' };
  const accounts = sanitizeAccounts({
    orgnr,
    name: e.name,
    year: a.year,
    type: a.type,
    currency: a.currency,
    revenue: a.revenue,
    operatingResult: a.operatingResult,
    netFinance: a.netFinance,
    resultBeforeTax: a.resultBeforeTax,
    annualResult: a.annualResult,
    equity: a.equity,
    employees: e.employees ?? null,
    formCode: e.formCode,
    naceCode: e.naceCode,
    hasParent: e.hasParent,
    inGroup: e.inGroup,
    fetchedAt: typeof data.fetchedAt === 'string' ? data.fetchedAt : new Date().toISOString(),
  });
  return accounts ? { kind: 'accounts', accounts, stale: data.stale === true } : { kind: 'unavailable' };
}

/** Look up one organisation number through the app's /api/brreg route. A network failure is "unavailable". */
export async function fetchBrreg(orgnr: string): Promise<BrregLookup> {
  try {
    const res = await fetch(`/api/brreg/${encodeURIComponent(orgnr)}`);
    return parseBrregResponse(res.status, await res.json().catch(() => null), orgnr);
  } catch {
    return { kind: 'unavailable' };
  }
}

/**
 * The warnings the card shows under the comparison, in order:
 * - year: the accounts are for an earlier year than the model (always shown);
 * - konsern: these are the group's accounts, not one company's;
 * - holding: the entity looks like a holding company or part of a group
 *   (NACE 64.2, a parent entity, or registered in a group);
 * - resale: resold subcontractors inflate revenue (always shown);
 * - persons: the register counts persons, not FTE;
 * - currency: the accounts are not in NOK.
 */
export type AccountsWarning = 'year' | 'konsern' | 'holding' | 'resale' | 'persons' | 'currency';

export function accountsWarnings(a: CompanyAccounts): AccountsWarning[] {
  const out: AccountsWarning[] = ['year'];
  if (a.type === 'KONSERN') out.push('konsern');
  if (/^64\.2/.test(a.naceCode) || a.hasParent || a.inGroup) out.push('holding');
  out.push('resale');
  if (a.employees != null) out.push('persons');
  if (a.currency !== 'NOK') out.push('currency');
  return out;
}

/**
 * The share of the accounts' revenue to take off as resold subcontractors: none
 * when the model holds the resale itself (`resale` with a cost), else the quick
 * setup's answer.
 */
export function accountsResaleSharePct(model: { resale?: { cost: number }; quick?: { answers: { resaleSharePct?: number } } }): number {
  return (model.resale?.cost ?? 0) > 0 ? 0 : model.quick?.answers.resaleSharePct ?? 0;
}

/**
 * What the resold subcontractors cost, from the accounts' revenue and the quick
 * setup's resale share: the resold part of the revenue is cost × (1 + mark-up).
 */
export function resaleCostFromAccounts(a: Pick<CompanyAccounts, 'revenue'>, resaleSharePct: number, markupPct: number): number {
  const pct = Number.isFinite(resaleSharePct) ? Math.min(100, Math.max(0, resaleSharePct)) : 0;
  const markup = Number.isFinite(markupPct) ? Math.max(0, markupPct) : 0;
  return Math.max(0, a.revenue) * pct / 100 / (1 + markup / 100);
}

/**
 * The tax the filed accounts imply: result before tax less the year's result
 * (tax cost, skattekostnad). Null when either is not filed.
 */
export function filedTax(a: Pick<CompanyAccounts, 'resultBeforeTax' | 'annualResult'>): number | null {
  return a.resultBeforeTax != null && a.annualResult != null ? a.resultBeforeTax - a.annualResult : null;
}

/** The revenue the model can be compared with: the accounts' revenue less resold subcontractors. */
export function consultingRevenue(a: Pick<CompanyAccounts, 'revenue'>, resaleSharePct: number): number {
  const pct = Number.isFinite(resaleSharePct) ? Math.min(100, Math.max(0, resaleSharePct)) : 0;
  return a.revenue * (1 - pct / 100);
}

/** One compared figure: the model's value, the accounts' value, and model − accounts. */
export interface ComparedFigure {
  model: number;
  accounts: number;
  diff: number;
}

/**
 * The model against the accounts, for the card's table and the match check.
 * Revenue is the accounts' revenue less resold subcontractors (consultingRevenue);
 * costs are revenue − operating result on both sides.
 */
export function compareWithAccounts(
  model: { revenue: number; ebit: number },
  accounts: Pick<CompanyAccounts, 'revenue' | 'operatingResult'>,
  resaleSharePct = 0,
): { revenue: ComparedFigure; operatingResult: ComparedFigure; costs: ComparedFigure } {
  const fig = (m: number, a: number): ComparedFigure => ({ model: m, accounts: a, diff: m - a });
  const revenue = consultingRevenue(accounts, resaleSharePct);
  return {
    revenue: fig(model.revenue, revenue),
    operatingResult: fig(model.ebit, accounts.operatingResult),
    costs: fig(model.revenue - model.ebit, revenue - accounts.operatingResult),
  };
}

/** Largest gap, as a share of the accounts' revenue, that still counts as a match. */
export const ACCOUNTS_MATCH_TOLERANCE = 0.1;

export type AccountsMatch = 'match' | 'mismatch' | 'unknown';

/**
 * Whether the model agrees with the accounts. Mismatch when the operating
 * result or the revenue differs by more than 10 % of the accounts' revenue
 * (after resale). Unknown when there are no accounts, they are not in NOK,
 * or they have no revenue.
 */
export function accountsMatch(
  model: { revenue: number; ebit: number },
  accounts: Pick<CompanyAccounts, 'revenue' | 'operatingResult' | 'currency'> | null | undefined,
  resaleSharePct = 0,
): AccountsMatch {
  if (!accounts || accounts.currency !== 'NOK') return 'unknown';
  const f = compareWithAccounts(model, accounts, resaleSharePct);
  if (!(f.revenue.accounts > 0) || !Number.isFinite(f.revenue.diff) || !Number.isFinite(f.operatingResult.diff)) return 'unknown';
  const tolerance = f.revenue.accounts * ACCOUNTS_MATCH_TOLERANCE;
  return Math.abs(f.operatingResult.diff) > tolerance || Math.abs(f.revenue.diff) > tolerance ? 'mismatch' : 'match';
}
