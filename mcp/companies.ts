// Companies the user owns (Formue → Selskaper) for the MCP tools: a read view
// and pure write builders. Every write goes through the app's own helpers and
// sanitizer (src/lib/company/companies.ts) and refreshes assets.companies, the summary
// net worth and the balance snapshots read, as the app does on each change.

import type { ExportPayload } from '../src/context/FinanceContext';
import {
  EMPTY_COMPANIES, ME_ID, MAX_COMPANIES, MAX_PLANS, MAX_OTHER_OWNERS, COMPANY_FORMS, COMPANY_ROLES,
  sanitizeCompanies, summarizeCompanies, directHoldings, ownersOf, ownedPct, overOwned, possibleOwners,
  setOwnership, removeOwnership, updateCompany, removeBox, withCompaniesSummary,
  type CompaniesState, type Company, type CompanyForm, type CompanyHours, type CompanyRole,
} from '../src/lib/company/companies';
import { hoursIncomes, takesHours } from '../src/lib/company/companyHours';
import { AGA_DEFAULT_PCT, FERIEPENGER_DEFAULT_PCT } from '../src/lib/employerCost';
import { osloMonthKey } from '../src/lib/date';
import { grossAnnualIncome } from './derive';
import { wealthTaxParams } from '../src/lib/norwegianTax';
import { planState, setPlanState, addPlanFromNow, renamePlan, removePlan, structureFigures, type HoursRates } from '../src/lib/company/companyPlans';
import { dividendPlan, THREE_PCT_RULE, GROUP_OWNERSHIP_PCT } from '../src/lib/company/companyDividends';
import { corporateTaxPct, personalDividendTaxPct } from '../src/lib/norwegianCalendar';
import { isValidOrgnr } from '../src/lib/validators';
import { diff, type FieldChange } from './util';

export { COMPANY_FORMS, COMPANY_ROLES, ME_ID };

function stateOf(blob: ExportPayload, planId?: string): CompaniesState {
  const all = sanitizeCompanies(blob.companies ?? EMPTY_COMPANIES);
  if (planId === undefined) return all;
  const plan = all.plans?.find((p) => p.id === planId);
  if (!plan) throw new Error(`no plan with id "${planId}"`);
  return planState(plan);
}

/**
 * Store `next` (today's structure, or the plan `planId`'s) and refresh the
 * summary on assets; report the summary's change too. A plan never changes it.
 */
function commit(blob: ExportPayload, next: CompaniesState, changes: FieldChange[], planId?: string): FieldChange[] {
  if (planId !== undefined) {
    blob.companies = setPlanState(sanitizeCompanies(blob.companies ?? EMPTY_COMPANIES), planId, next);
    return changes.map((c) => ({ ...c, field: c.field.replace(/^companies\./, `companies.plans[${planId}].`) }));
  }
  blob.companies = next;
  const before = blob.assets.companies;
  blob.assets = withCompaniesSummary(blob.assets, next);
  if (blob.assets.companies !== before) changes.push(diff('assets.companies', before, blob.assets.companies));
  return changes;
}

const label = (s: CompaniesState, id: string) => (id === ME_ID ? 'me' : s.companies.find((c) => c.id === id)?.name || s.others.find((o) => o.id === id)?.name || id);

/** What get_companies view dividends returns: the planned dividends paid in `year`, step by step, with the tax at each step. */
export function companyDividendsView(blob: ExportPayload, year: number, planId?: string) {
  const s = stateOf(blob, planId);
  const p = dividendPlan(s, year);
  const r = Math.round;
  return {
    year,
    rates: { corporateTaxPct: corporateTaxPct(year), personalDividendTaxPct: personalDividendTaxPct(year), threePctRule: THREE_PCT_RULE, groupOwnershipAbovePct: GROUP_OWNERSHIP_PCT },
    steps: p.steps.map((x) => ({
      payer: x.payer, payerName: label(s, x.payer), receiver: x.receiver, receiverName: label(s, x.receiver),
      month: x.month, pct: x.pct, amount: r(x.amount), rule: x.rule, shielding: r(x.shielding), tax: r(x.tax),
    })),
    toMe: { gross: r(p.toMe.gross), shielding: r(p.toMe.shielding), tax: r(p.toMe.tax), net: r(p.toMe.net) },
    companies: p.companies.map((x) => ({ id: x.company, name: label(s, x.company), received: r(x.received), tax: r(x.tax), paidOut: r(x.paidOut), kept: r(x.kept) })),
    totalTax: r(p.totalTax),
    holding: p.holding && { received: r(p.holding.received), taxWith: r(p.holding.taxWith), taxWithout: r(p.holding.taxWithout), deferred: r(p.holding.taxWithout - p.holding.taxWith) },
  };
}

/** What get_companies view structure returns. */
export function ownedCompaniesView(blob: ExportPayload, planId?: string) {
  const s = stateOf(blob, planId);
  const summary = summarizeCompanies(s);
  const holdings = directHoldings(s);
  const over = new Set(overOwned(s));
  return {
    companies: s.companies.map((c) => {
      const h = holdings.find((x) => x.company.id === c.id);
      return {
        id: c.id, name: c.name, orgnr: c.orgnr ?? null, form: c.form, role: c.role,
        equity: c.equity ?? null, annualResult: c.annualResult ?? null, accountsYear: c.accountsYear ?? null,
        taxValue: c.taxValue ?? null, value: c.value ?? null,
        dividend: c.dividend ?? null, dividendMonth: c.dividendMonth ?? null, shielding: c.shielding ?? null, yearlyCost: c.yearlyCost ?? null,
        hours: c.hours ?? null,
        ownedBy: ownersOf(s, c.id).map((l) => ({ owner: l.owner, name: label(s, l.owner), pct: l.pct })),
        ownersOver100: over.has(c.id),
        yourDirectShare: h ? { pct: h.pct, value: Math.round(h.value), taxValue: Math.round(h.taxValue), taxValueEstimated: h.taxValueEstimated } : null,
      };
    }),
    otherOwners: s.others.map((o) => ({ id: o.id, name: o.name })),
    summary: {
      ...summary,
      wealthTaxBase: Math.round(summary.wealthShares * wealthTaxParams().sharesRate + summary.wealthOther),
      sharesRate: wealthTaxParams().sharesRate,
    },
  };
}

export interface OwnedCompanyFields {
  name?: string;
  orgnr?: string | null;
  form?: CompanyForm;
  role?: CompanyRole;
  equity?: number | null;
  annualResult?: number | null;
  accountsYear?: number | null;
  taxValue?: number | null;
  value?: number | null;
  dividend?: number | null;
  dividendMonth?: string | null;
  shielding?: number | null;
  yearlyCost?: number | null;
  /** Each key given changes that key of the company's hours; null clears the key. null for the whole clears them all. */
  hours?: { [K in keyof CompanyHours]?: number | null } | null;
}

const COMPANY_KEYS = ['name', 'orgnr', 'form', 'role', 'equity', 'annualResult', 'accountsYear', 'taxValue', 'value', 'dividend', 'dividendMonth', 'shielding', 'yearlyCost'] as const;

export function upsertOwnedCompany(
  blob: ExportPayload,
  args: { id: string; create: boolean; ownedByMePct?: number; planId?: string } & OwnedCompanyFields,
): FieldChange[] {
  const { id, create, ownedByMePct, planId, hours, ...fields } = args;
  const s = stateOf(blob, planId);
  if (fields.orgnr != null && !isValidOrgnr(fields.orgnr.replace(/\s/g, ''))) throw new Error(`"${fields.orgnr}" is not a valid organisation number`);
  const patch: Partial<Omit<Company, 'id'>> = {};
  for (const k of COMPANY_KEYS) {
    const v = fields[k];
    if (v === undefined) continue;
    (patch as Record<string, unknown>)[k] = v === null ? undefined : k === 'orgnr' ? String(v).replace(/\s/g, '') : v;
  }
  if (hours !== undefined) {
    if (planId === undefined) throw new Error('hours are only for a company in a plan: give planId');
    const current = create ? undefined : s.companies.find((c) => c.id === id);
    const target = { form: fields.form ?? current?.form ?? 'AS', role: fields.role ?? current?.role ?? 'other' };
    if (hours !== null && !takesHours({ id, name: '', ...target })) throw new Error('hours are only for an operating AS (form AS, role operating)');
    const merged: Record<string, number | undefined> = { ...(current?.hours ?? {}) };
    for (const [k, v] of Object.entries(hours ?? {})) merged[k] = v ?? undefined;
    patch.hours = hours === null ? undefined : merged;
  }
  if (create) {
    if (!fields.name) throw new Error('name is required to create a company');
    if (s.companies.length >= MAX_COMPANIES) throw new Error(`at most ${MAX_COMPANIES} companies`);
    const company: Company = { id, name: fields.name, form: fields.form ?? 'AS', role: fields.role ?? 'other', ...patch };
    let next = sanitizeCompanies({ ...s, companies: [...s.companies, company] });
    if (ownedByMePct !== undefined) next = setOwnership(next, ME_ID, id, ownedByMePct);
    const made = next.companies.find((c) => c.id === id);
    return commit(blob, next, [diff(`companies.companies[${id}]`, undefined, made)], planId);
  }
  const current = s.companies.find((c) => c.id === id);
  if (!current) throw new Error(`no company with id "${id}"`);
  if (Object.keys(patch).length === 0 && !COMPANY_KEYS.some((k) => fields[k] === null) && hours === undefined && ownedByMePct === undefined) {
    throw new Error('no company fields provided');
  }
  let next = updateCompany(s, id, patch);
  if (ownedByMePct !== undefined) next = setOwnership(next, ME_ID, id, ownedByMePct);
  const after = next.companies.find((c) => c.id === id)!;
  const changes = COMPANY_KEYS
    .filter((k) => current[k] !== after[k])
    .map((k) => diff(`companies.companies[${id}].${k}`, current[k], after[k]));
  if (JSON.stringify(current.hours) !== JSON.stringify(after.hours)) changes.push(diff(`companies.companies[${id}].hours`, current.hours, after.hours));
  if (ownedByMePct !== undefined) {
    const was = ownersOf(s, id).find((l) => l.owner === ME_ID)?.pct;
    const now = ownersOf(next, id).find((l) => l.owner === ME_ID)?.pct;
    if (was !== now) changes.push(diff(`companies.links[me>${id}].pct`, was, now));
  }
  return commit(blob, next, changes, planId);
}

export function deleteOwnedCompany(blob: ExportPayload, args: { id: string; planId?: string }): FieldChange[] {
  const s = stateOf(blob, args.planId);
  const current = s.companies.find((c) => c.id === args.id);
  if (!current) throw new Error(`no company with id "${args.id}"`);
  return commit(blob, removeBox(s, args.id), [diff(`companies.companies[${args.id}]`, current, undefined)], args.planId);
}

export function upsertCompanyOwner(blob: ExportPayload, args: { id: string; create: boolean; name: string; planId?: string }): FieldChange[] {
  const s = stateOf(blob, args.planId);
  if (args.create) {
    if (s.others.length >= MAX_OTHER_OWNERS) throw new Error(`at most ${MAX_OTHER_OWNERS} other owners`);
    const next = sanitizeCompanies({ ...s, others: [...s.others, { id: args.id, name: args.name }] });
    return commit(blob, next, [diff(`companies.others[${args.id}]`, undefined, { id: args.id, name: args.name })], args.planId);
  }
  const current = s.others.find((o) => o.id === args.id);
  if (!current) throw new Error(`no other owner with id "${args.id}"`);
  const next = sanitizeCompanies({ ...s, others: s.others.map((o) => (o.id === args.id ? { ...o, name: args.name } : o)) });
  return commit(blob, next, [diff(`companies.others[${args.id}].name`, current.name, args.name)], args.planId);
}

export function deleteCompanyOwner(blob: ExportPayload, args: { id: string; planId?: string }): FieldChange[] {
  const s = stateOf(blob, args.planId);
  const current = s.others.find((o) => o.id === args.id);
  if (!current) throw new Error(`no other owner with id "${args.id}"`);
  return commit(blob, removeBox(s, args.id), [diff(`companies.others[${args.id}]`, current, undefined)], args.planId);
}

export function setCompanyOwnership(blob: ExportPayload, args: { owner: string; company: string; pct: number; planId?: string }): FieldChange[] {
  const s = stateOf(blob, args.planId);
  const target = s.companies.find((c) => c.id === args.company);
  if (!target) throw new Error(`no company with id "${args.company}"`);
  if (!(args.pct > 0 && args.pct <= 100)) throw new Error('pct must be above 0 and at most 100');
  const existing = ownersOf(s, args.company).find((l) => l.owner === args.owner);
  if (!existing && !possibleOwners(s, args.company).includes(args.owner)) {
    const known = args.owner === ME_ID || s.companies.some((c) => c.id === args.owner) || s.others.some((o) => o.id === args.owner);
    throw new Error(!known
      ? `no owner with id "${args.owner}" (use "me", a company id or an other owner's id)`
      : target.form === 'ENK'
        ? 'an ENK is owned by the user alone'
        : s.companies.find((c) => c.id === args.owner)?.form === 'ENK'
          ? 'an ENK cannot own a company'
          : `"${label(s, args.owner)}" cannot own "${target.name}": it is owned by it, directly or through others`);
  }
  if (target.form === 'ENK') throw new Error('an ENK is owned by the user alone, at 100 %');
  const next = setOwnership(s, args.owner, args.company, args.pct);
  const changes = [diff(`companies.links[${args.owner}>${args.company}].pct`, existing?.pct, args.pct)];
  if (ownedPct(next, args.company) > 100 + 1e-9) {
    changes.push(diff(`companies.companies[${args.company}].ownersOver100`, false, true));
  }
  return commit(blob, next, changes, args.planId);
}

export function removeCompanyOwnership(blob: ExportPayload, args: { owner: string; company: string; planId?: string }): FieldChange[] {
  const s = stateOf(blob, args.planId);
  const existing = ownersOf(s, args.company).find((l) => l.owner === args.owner);
  if (!existing) throw new Error(`"${label(s, args.owner)}" does not own a company with id "${args.company}"`);
  if (s.companies.find((c) => c.id === args.company)?.form === 'ENK') throw new Error('an ENK is owned by the user alone; delete the company instead');
  return commit(blob, removeOwnership(s, args.owner, args.company), [diff(`companies.links[${args.owner}>${args.company}].pct`, existing.pct, undefined)], args.planId);
}

/** The salary and rates billed hours use: the salary page's gross and the employer-cost settings, as Planer does. */
function hoursRates(blob: ExportPayload): HoursRates {
  return {
    fallbackSalary: grossAnnualIncome(blob, osloMonthKey()),
    feriepengesatsPct: blob.employerCostConfig?.feriepengesatsPct ?? FERIEPENGER_DEFAULT_PCT,
    payrollTaxPct: blob.employerCostConfig?.payrollTaxPct ?? AGA_DEFAULT_PCT,
  };
}

/** What get_companies view plans returns: each plan with its figures beside today's, for `year`'s dividends and billed hours. */
export function companyPlansView(blob: ExportPayload, year: number) {
  const all = stateOf(blob);
  const rates = hoursRates(blob);
  const r = (f: ReturnType<typeof structureFigures>) => ({
    companies: f.companies, value: Math.round(f.value), wealthBase: Math.round(f.wealthBase), yearlyCost: Math.round(f.yearlyCost),
    dividendNet: Math.round(f.dividendNet), dividendTax: Math.round(f.dividendTax),
    hoursRevenue: Math.round(f.hoursRevenue), hoursSalaryNet: Math.round(f.hoursSalaryNet), hoursResultAfterTax: Math.round(f.hoursResultAfterTax),
  });
  const round1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
  const hoursOf = (s: CompaniesState) => hoursIncomes(s, { ...rates, year }).map(({ company: c, x }) => {
    const k = (v: number) => Math.round(v);
    return {
      companyId: c.id, name: c.name,
      rate: x.rate, weeks: x.weeks, hoursPerWeek: x.hoursPerWeek, hours: k(x.hours), revenue: k(x.revenue),
      salary: k(x.salary), salaryFromSalaryPage: x.salaryFromSalaryPage, pensionPct: x.pensionPct,
      salaryExtras: k(x.salaryExtras), runningCost: k(x.runningCost), resultBeforeTax: k(x.resultBeforeTax),
      corporateTaxPct: x.corporateTaxPct, corporateTax: k(x.corporateTax), resultAfterTax: k(x.resultAfterTax),
      salaryTax: k(x.salaryTax), salaryNet: k(x.salaryNet),
      weeksInYear: round1(x.weeksInYear), breakEvenWeeks: round1(x.breakEvenWeeks), breakEvenHours: x.breakEvenHours === null ? null : k(x.breakEvenHours),
      profitWeeks: round1(x.profitWeeks), idleWeeks: round1(x.idleWeeks),
    };
  });
  return {
    year,
    note: 'Plans change nothing in net worth; only today\'s structure counts. Read a plan\'s structure with get_companies view structure { planId }.',
    now: r(structureFigures(all, year, rates)),
    plans: (all.plans ?? []).map((p) => ({
      id: p.id, name: p.name,
      companies: p.companies.map((c) => ({ id: c.id, name: c.name, form: c.form, role: c.role })),
      figures: r(structureFigures(planState(p), year, rates)),
      hours: hoursOf(planState(p)),
    })),
  };
}

/** Create a plan as a copy of today's structure, or rename one. */
export function upsertCompanyPlan(blob: ExportPayload, args: { id: string; create: boolean; name: string }): FieldChange[] {
  const s = stateOf(blob);
  if (args.create) {
    if ((s.plans?.length ?? 0) >= MAX_PLANS) throw new Error(`at most ${MAX_PLANS} plans`);
    const next = addPlanFromNow(s, args.id, args.name);
    return commit(blob, next, [diff(`companies.plans[${args.id}]`, undefined, { id: args.id, name: args.name, companies: next.plans?.find((p) => p.id === args.id)?.companies.length })]);
  }
  const current = s.plans?.find((p) => p.id === args.id);
  if (!current) throw new Error(`no plan with id "${args.id}"`);
  return commit(blob, renamePlan(s, args.id, args.name), [diff(`companies.plans[${args.id}].name`, current.name, args.name)]);
}

export function deleteCompanyPlan(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const s = stateOf(blob);
  const current = s.plans?.find((p) => p.id === args.id);
  if (!current) throw new Error(`no plan with id "${args.id}"`);
  return commit(blob, removePlan(s, args.id), [diff(`companies.plans[${args.id}]`, { id: current.id, name: current.name }, undefined)]);
}
