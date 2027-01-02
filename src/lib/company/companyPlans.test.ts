import { describe, it, expect } from 'vitest';
import { addPlanFromNow, setPlanState, renamePlan, removePlan, planState, structureFigures, dividendYears } from './companyPlans';
import { ME_ID, MAX_PLANS, sanitizeCompanies, summarizeCompanies, setOwnership, updateCompany, type CompaniesState } from './companies';

const now: CompaniesState = {
  companies: [
    { id: 'a', name: 'Eksempel AS', form: 'AS', role: 'operating', equity: 600_000, taxValue: 500_000, yearlyCost: 30_000, dividend: 100_000, dividendMonth: '2030-06' },
  ],
  others: [],
  links: [{ owner: ME_ID, company: 'a', pct: 100 }],
};

describe('company plans', () => {
  it('copies today\'s structure into a new plan and leaves today as it was', () => {
    const s = addPlanFromNow(now, 'p1', 'Med holding');
    expect(s.plans).toHaveLength(1);
    expect(planState(s.plans![0])).toEqual(now);
    expect(s.companies).toEqual(now.companies);
    expect(summarizeCompanies(s)).toEqual(summarizeCompanies(now));
  });

  it('changes a plan without touching today or net worth', () => {
    let s = addPlanFromNow(now, 'p1', 'Med holding');
    const plan = planState(s.plans![0]);
    const withHolding = sanitizeCompanies({
      ...plan,
      companies: [...plan.companies, { id: 'h', name: 'Holding AS', form: 'AS', role: 'holding', equity: 600_000, taxValue: 500_000, yearlyCost: 20_000 }],
      links: [{ owner: ME_ID, company: 'h', pct: 100 }, { owner: 'h', company: 'a', pct: 100 }],
    });
    s = setPlanState(s, 'p1', withHolding);
    expect(s.plans![0].name).toBe('Med holding');
    expect(s.plans![0].companies).toHaveLength(2);
    expect(s.companies).toEqual(now.companies);
    expect(summarizeCompanies(s)).toEqual(summarizeCompanies(now));
  });

  it('keeps plans when today\'s structure is edited through the helpers', () => {
    const s = addPlanFromNow(now, 'p1', 'Plan');
    expect(updateCompany(s, 'a', { name: 'Nytt navn' }).plans).toHaveLength(1);
    expect(setOwnership(s, ME_ID, 'a', 60).plans).toHaveLength(1);
  });

  it('renames and removes a plan, and drops the key when none is left', () => {
    let s = addPlanFromNow(now, 'p1', 'Plan');
    s = renamePlan(s, 'p1', 'Plan B');
    expect(s.plans![0].name).toBe('Plan B');
    s = removePlan(s, 'p1');
    expect(s.plans).toBeUndefined();
  });

  it('stops at MAX_PLANS', () => {
    let s = now;
    for (let i = 0; i < MAX_PLANS + 2; i++) s = addPlanFromNow(s, `p${i}`, `Plan ${i}`);
    expect(s.plans).toHaveLength(MAX_PLANS);
  });

  it('drops malformed plans and repeats', () => {
    const s = sanitizeCompanies({ ...now, plans: [null, { id: 'x', name: 'X', companies: [], others: [], links: [] }, { id: 'x', name: 'again' }, { name: 'no id' }] });
    expect(s.plans).toEqual([{ id: 'x', name: 'X', companies: [], others: [], links: [] }]);
  });
});

describe('structureFigures', () => {
  it('sums what Planer compares', () => {
    expect(structureFigures(now, 2030)).toEqual({
      companies: 1,
      value: 600_000,
      wealthBase: 400_000,
      yearlyCost: 30_000,
      dividendNet: expect.closeTo(100_000 * (1 - 0.3784), 6),
      dividendTax: expect.closeTo(37_840, 6),
      hoursRevenue: 0,
      hoursSalaryNet: 0,
      hoursResultAfterTax: 0,
    });
  });
});

describe('dividendYears', () => {
  it('lists this year and every later year either structure pays in', () => {
    const later = updateCompany(now, 'a', { dividendMonth: '2032-06' });
    const past = updateCompany(now, 'a', { dividendMonth: '2020-06' });
    expect(dividendYears([now, later], 2026)).toEqual([2026, 2030, 2032]);
    expect(dividendYears([past], 2026)).toEqual([2026]);
    expect(dividendYears([updateCompany(now, 'a', { dividend: 0 })], 2026)).toEqual([2026]);
  });
});
