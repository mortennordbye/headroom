// Companies the user owns (Formue → Selskaper) for the MCP tools: a read view
// and pure write builders. Every write goes through the app's own helpers and
// sanitizer (src/lib/companies.ts) and refreshes assets.companies, the summary
// net worth and the balance snapshots read, as the app does on each change.

import type { ExportPayload } from '../src/context/FinanceContext';
import {
  EMPTY_COMPANIES, ME_ID, MAX_COMPANIES, MAX_OTHER_OWNERS, COMPANY_FORMS, COMPANY_ROLES,
  sanitizeCompanies, summarizeCompanies, directHoldings, ownersOf, ownedPct, overOwned, possibleOwners,
  setOwnership, removeOwnership, updateCompany, removeBox, withCompaniesSummary,
  type CompaniesState, type Company, type CompanyForm, type CompanyRole,
} from '../src/lib/companies';
import { WEALTH_PARAMS } from '../src/lib/norwegianTax';
import { dividendPlan, THREE_PCT_RULE, GROUP_OWNERSHIP_PCT } from '../src/lib/companyDividends';
import { corporateTaxPct, personalDividendTaxPct } from '../src/lib/norwegianCalendar';
import { isValidOrgnr } from '../src/lib/validators';
import { diff, type FieldChange } from './util';

export { COMPANY_FORMS, COMPANY_ROLES, ME_ID };

function stateOf(blob: ExportPayload): CompaniesState {
  return sanitizeCompanies(blob.companies ?? EMPTY_COMPANIES);
}

/** Store `next` and refresh the summary on assets; report the summary's change too. */
function commit(blob: ExportPayload, next: CompaniesState, changes: FieldChange[]): FieldChange[] {
  blob.companies = next;
  const before = blob.assets.companies;
  blob.assets = withCompaniesSummary(blob.assets, next);
  if (blob.assets.companies !== before) changes.push(diff('assets.companies', before, blob.assets.companies));
  return changes;
}

const label = (s: CompaniesState, id: string) => (id === ME_ID ? 'me' : s.companies.find((c) => c.id === id)?.name || s.others.find((o) => o.id === id)?.name || id);

/** What get_company_dividends returns: the planned dividends paid in `year`, step by step, with the tax at each step. */
export function companyDividendsView(blob: ExportPayload, year: number) {
  const s = stateOf(blob);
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

/** What get_owned_companies returns. */
export function ownedCompaniesView(blob: ExportPayload) {
  const s = stateOf(blob);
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
        dividend: c.dividend ?? null, dividendMonth: c.dividendMonth ?? null, shielding: c.shielding ?? null,
        ownedBy: ownersOf(s, c.id).map((l) => ({ owner: l.owner, name: label(s, l.owner), pct: l.pct })),
        ownersOver100: over.has(c.id),
        yourDirectShare: h ? { pct: h.pct, value: Math.round(h.value), taxValue: Math.round(h.taxValue), taxValueEstimated: h.taxValueEstimated } : null,
      };
    }),
    otherOwners: s.others.map((o) => ({ id: o.id, name: o.name })),
    summary: {
      ...summary,
      wealthTaxBase: Math.round(summary.wealthShares * WEALTH_PARAMS.sharesRate + summary.wealthOther),
      sharesRate: WEALTH_PARAMS.sharesRate,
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
}

const COMPANY_KEYS = ['name', 'orgnr', 'form', 'role', 'equity', 'annualResult', 'accountsYear', 'taxValue', 'value', 'dividend', 'dividendMonth', 'shielding'] as const;

export function upsertOwnedCompany(
  blob: ExportPayload,
  args: { id: string; create: boolean; ownedByMePct?: number } & OwnedCompanyFields,
): FieldChange[] {
  const s = stateOf(blob);
  const { id, create, ownedByMePct, ...fields } = args;
  if (fields.orgnr != null && !isValidOrgnr(fields.orgnr.replace(/\s/g, ''))) throw new Error(`"${fields.orgnr}" is not a valid organisation number`);
  const patch: Partial<Omit<Company, 'id'>> = {};
  for (const k of COMPANY_KEYS) {
    const v = fields[k];
    if (v === undefined) continue;
    (patch as Record<string, unknown>)[k] = v === null ? undefined : k === 'orgnr' ? String(v).replace(/\s/g, '') : v;
  }
  if (create) {
    if (!fields.name) throw new Error('name is required to create a company');
    if (s.companies.length >= MAX_COMPANIES) throw new Error(`at most ${MAX_COMPANIES} companies`);
    const company: Company = { id, name: fields.name, form: fields.form ?? 'AS', role: fields.role ?? 'other', ...patch };
    let next = sanitizeCompanies({ ...s, companies: [...s.companies, company] });
    if (ownedByMePct !== undefined) next = setOwnership(next, ME_ID, id, ownedByMePct);
    const made = next.companies.find((c) => c.id === id);
    return commit(blob, next, [diff(`companies.companies[${id}]`, undefined, made)]);
  }
  const current = s.companies.find((c) => c.id === id);
  if (!current) throw new Error(`no company with id "${id}"`);
  if (Object.keys(patch).length === 0 && !COMPANY_KEYS.some((k) => fields[k] === null) && ownedByMePct === undefined) {
    throw new Error('no company fields provided');
  }
  let next = updateCompany(s, id, patch);
  if (ownedByMePct !== undefined) next = setOwnership(next, ME_ID, id, ownedByMePct);
  const after = next.companies.find((c) => c.id === id)!;
  const changes = COMPANY_KEYS
    .filter((k) => current[k] !== after[k])
    .map((k) => diff(`companies.companies[${id}].${k}`, current[k], after[k]));
  if (ownedByMePct !== undefined) {
    const was = ownersOf(s, id).find((l) => l.owner === ME_ID)?.pct;
    const now = ownersOf(next, id).find((l) => l.owner === ME_ID)?.pct;
    if (was !== now) changes.push(diff(`companies.links[me>${id}].pct`, was, now));
  }
  return commit(blob, next, changes);
}

export function deleteOwnedCompany(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const s = stateOf(blob);
  const current = s.companies.find((c) => c.id === args.id);
  if (!current) throw new Error(`no company with id "${args.id}"`);
  return commit(blob, removeBox(s, args.id), [diff(`companies.companies[${args.id}]`, current, undefined)]);
}

export function upsertCompanyOwner(blob: ExportPayload, args: { id: string; create: boolean; name: string }): FieldChange[] {
  const s = stateOf(blob);
  if (args.create) {
    if (s.others.length >= MAX_OTHER_OWNERS) throw new Error(`at most ${MAX_OTHER_OWNERS} other owners`);
    const next = sanitizeCompanies({ ...s, others: [...s.others, { id: args.id, name: args.name }] });
    return commit(blob, next, [diff(`companies.others[${args.id}]`, undefined, { id: args.id, name: args.name })]);
  }
  const current = s.others.find((o) => o.id === args.id);
  if (!current) throw new Error(`no other owner with id "${args.id}"`);
  const next = sanitizeCompanies({ ...s, others: s.others.map((o) => (o.id === args.id ? { ...o, name: args.name } : o)) });
  return commit(blob, next, [diff(`companies.others[${args.id}].name`, current.name, args.name)]);
}

export function deleteCompanyOwner(blob: ExportPayload, args: { id: string }): FieldChange[] {
  const s = stateOf(blob);
  const current = s.others.find((o) => o.id === args.id);
  if (!current) throw new Error(`no other owner with id "${args.id}"`);
  return commit(blob, removeBox(s, args.id), [diff(`companies.others[${args.id}]`, current, undefined)]);
}

export function setCompanyOwnership(blob: ExportPayload, args: { owner: string; company: string; pct: number }): FieldChange[] {
  const s = stateOf(blob);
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
  return commit(blob, next, changes);
}

export function removeCompanyOwnership(blob: ExportPayload, args: { owner: string; company: string }): FieldChange[] {
  const s = stateOf(blob);
  const existing = ownersOf(s, args.company).find((l) => l.owner === args.owner);
  if (!existing) throw new Error(`"${label(s, args.owner)}" does not own a company with id "${args.company}"`);
  if (s.companies.find((c) => c.id === args.company)?.form === 'ENK') throw new Error('an ENK is owned by the user alone; delete the company instead');
  return commit(blob, removeOwnership(s, args.owner, args.company), [diff(`companies.links[${args.owner}>${args.company}].pct`, existing.pct, undefined)]);
}
