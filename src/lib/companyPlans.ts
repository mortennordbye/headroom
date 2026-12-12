// Planned company structures (Formue → Selskaper → Planer). A plan starts as a
// copy of today's structure; the user changes it and compares it with today.
// Plans are stored in `companies.plans` and never reach net worth: only today's
// structure is summarised onto `assets.companies`.

import {
  MAX_PLANS, sanitizeCompanies, summarizeCompanies,
  type CompaniesState, type CompanyPlan,
} from './companies';
import { dividendPlan } from './companyDividends';
import { wealthTaxParams } from './norwegianTax';

/** A plan's structure in the shape the editors and calculations take. */
export function planState(plan: CompanyPlan): CompaniesState {
  const { id: _id, name: _name, ...structure } = plan;
  return structure;
}

/** Add a plan named `name` that copies today's structure. Unchanged when there are MAX_PLANS. */
export function addPlanFromNow(state: CompaniesState, id: string, name: string): CompaniesState {
  const plans = state.plans ?? [];
  if (plans.length >= MAX_PLANS) return state;
  const { plans: _p, ...now } = state;
  return sanitizeCompanies({ ...state, plans: [...plans, { id, name, ...structuredClone(now) }] });
}

/** Replace a plan's structure, keeping its id and name. */
export function setPlanState(state: CompaniesState, id: string, next: CompaniesState): CompaniesState {
  const { plans: _p, ...structure } = next;
  return sanitizeCompanies({ ...state, plans: (state.plans ?? []).map((p) => (p.id === id ? { id: p.id, name: p.name, ...structure } : p)) });
}

export function renamePlan(state: CompaniesState, id: string, name: string): CompaniesState {
  return sanitizeCompanies({ ...state, plans: (state.plans ?? []).map((p) => (p.id === id ? { ...p, name } : p)) });
}

export function removePlan(state: CompaniesState, id: string): CompaniesState {
  return sanitizeCompanies({ ...state, plans: (state.plans ?? []).filter((p) => p.id !== id) });
}

/** The figures Planer compares between today and a plan. */
export interface StructureFigures {
  companies: number;
  /** The user's direct share of the companies' value, kr. */
  value: number;
  /** The companies' part of the wealth-tax base (shares at the 80 % valuation), kr. */
  wealthBase: number;
  /** Sum of the companies' yearly running costs, kr. */
  yearlyCost: number;
  /** The planned dividends in `year`: to the user after tax, and all tax on them, kr. */
  dividendNet: number;
  dividendTax: number;
}

export function structureFigures(state: CompaniesState, year: number): StructureFigures {
  const sum = summarizeCompanies(state);
  const div = dividendPlan(state, year);
  return {
    companies: state.companies.length,
    value: sum.value,
    wealthBase: sum.wealthShares * wealthTaxParams(year).sharesRate + sum.wealthOther,
    yearlyCost: state.companies.reduce((s, c) => s + (c.yearlyCost ?? 0), 0),
    dividendNet: div.toMe.net,
    dividendTax: div.totalTax,
  };
}

/** The years from `fromYear` on in which any of `structures` pays a dividend, and `fromYear`, ascending. */
export function dividendYears(structures: CompaniesState[], fromYear: number): number[] {
  const years = new Set<number>([fromYear]);
  for (const s of structures) {
    for (const c of s.companies) {
      const y = (c.dividend ?? 0) > 0 && c.dividendMonth ? Number(c.dividendMonth.slice(0, 4)) : NaN;
      if (y >= fromYear) years.add(y);
    }
  }
  return [...years].sort((a, b) => a - b);
}
