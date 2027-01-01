import { describe, it, expect } from 'vitest';
import { fullFixture } from './fixture';
import {
  ownedCompaniesView, upsertOwnedCompany, deleteOwnedCompany, upsertCompanyOwner, deleteCompanyOwner,
  setCompanyOwnership, removeCompanyOwnership, companyDividendsView,
  companyPlansView, upsertCompanyPlan, deleteCompanyPlan,
} from './companies';
import { effectiveIncome, incomeStats, netMonthlyFor, projectionIncome } from './derive';

// Build a holding owned by the user with an operating company below it.
function withStructure() {
  const blob = fullFixture();
  upsertOwnedCompany(blob, { id: 'h', create: true, name: 'Holding AS', role: 'holding', equity: 1_000_000, taxValue: 900_000, ownedByMePct: 100 });
  upsertOwnedCompany(blob, { id: 'd', create: true, name: 'Drift AS', role: 'operating', equity: 500_000 });
  setCompanyOwnership(blob, { owner: 'h', company: 'd', pct: 100 });
  return blob;
}

describe('owned companies (MCP)', () => {
  it('creates companies and ownership, and keeps the summary on assets', () => {
    const blob = withStructure();
    expect(blob.companies?.links).toEqual([
      { owner: 'me', company: 'h', pct: 100 },
      { owner: 'h', company: 'd', pct: 100 },
    ]);
    // Only the direct holding counts; Drift AS is inside the holding's equity.
    expect(blob.assets.companies).toEqual({ value: 1_000_000, wealthShares: 900_000, wealthOther: 0 });
    const view = ownedCompaniesView(blob);
    expect(view.summary.wealthTaxBase).toBe(720_000);
    expect(view.companies.find((c) => c.id === 'd')?.ownedBy).toEqual([{ owner: 'h', name: 'Holding AS', pct: 100 }]);
    expect(view.companies.find((c) => c.id === 'd')?.yourDirectShare).toBeNull();
  });

  it('leaves every other field of the blob as it was', () => {
    const before = fullFixture();
    const blob = withStructure();
    const { companies: _c, assets, ...rest } = blob;
    const { companies: _b, assets: assetsBefore, ...restBefore } = before;
    expect(rest).toEqual(restBefore);
    const { companies: _s, ...assetsRest } = assets;
    expect(assetsRest).toEqual(assetsBefore);
  });

  it('changes and clears fields, and reports each change', () => {
    const blob = withStructure();
    const changes = upsertOwnedCompany(blob, { id: 'h', create: false, taxValue: null, value: 2_000_000 });
    expect(changes.map((c) => c.field)).toEqual(['companies.companies[h].taxValue', 'companies.companies[h].value', 'assets.companies']);
    // Without a formuesverdi, egenkapital stands in.
    expect(blob.assets.companies).toEqual({ value: 2_000_000, wealthShares: 1_000_000, wealthOther: 0 });
  });

  it('refuses a loop, an ENK owner and a bad share with a reason', () => {
    const blob = withStructure();
    expect(() => setCompanyOwnership(blob, { owner: 'd', company: 'h', pct: 10 })).toThrow(/owned by it/);
    upsertOwnedCompany(blob, { id: 'e', create: true, name: 'Enk', form: 'ENK' });
    expect(() => setCompanyOwnership(blob, { owner: 'e', company: 'd', pct: 10 })).toThrow(/ENK cannot own/);
    expect(() => setCompanyOwnership(blob, { owner: 'h', company: 'e', pct: 10 })).toThrow(/ENK is owned by the user alone/);
    expect(() => setCompanyOwnership(blob, { owner: 'h', company: 'd', pct: 0 })).toThrow(/pct/);
    expect(() => setCompanyOwnership(blob, { owner: 'ghost', company: 'd', pct: 5 })).toThrow(/no owner/);
    expect(() => upsertOwnedCompany(blob, { id: 'x', create: true, name: 'X', orgnr: '123456789' })).toThrow(/organisation number/);
  });

  it('adds and removes other owners and their lines', () => {
    const blob = withStructure();
    upsertCompanyOwner(blob, { id: 'o', create: true, name: 'Medeier' });
    setCompanyOwnership(blob, { owner: 'o', company: 'd', pct: 20 });
    setCompanyOwnership(blob, { owner: 'h', company: 'd', pct: 80 });
    expect(blob.companies?.links.filter((l) => l.company === 'd').map((l) => l.pct)).toEqual([80, 20]);
    removeCompanyOwnership(blob, { owner: 'o', company: 'd' });
    expect(blob.companies?.links.some((l) => l.owner === 'o')).toBe(false);
    upsertCompanyOwner(blob, { id: 'o', create: false, name: 'Ny' });
    expect(blob.companies?.others).toEqual([{ id: 'o', name: 'Ny' }]);
    deleteCompanyOwner(blob, { id: 'o' });
    expect(blob.companies?.others).toEqual([]);
  });

  it('deletes a company with its lines, and drops the summary with the last one', () => {
    const blob = withStructure();
    deleteOwnedCompany(blob, { id: 'h' });
    expect(blob.companies?.links).toEqual([]);
    deleteOwnedCompany(blob, { id: 'd' });
    expect(blob.assets.companies).toBeUndefined();
    expect(() => deleteOwnedCompany(blob, { id: 'd' })).toThrow(/no company/);
  });
});

describe('planned dividends (MCP)', () => {
  it('stores a dividend plan, shows the steps and adds the net to the month\'s budget income', () => {
    const blob = withStructure();
    const before = netMonthlyFor(blob, '2030-06');
    upsertOwnedCompany(blob, { id: 'd', create: false, dividend: 300_000, dividendMonth: '2030-05' });
    upsertOwnedCompany(blob, { id: 'h', create: false, dividend: 100_000, dividendMonth: '2030-06', shielding: 10_000 });
    const v = companyDividendsView(blob, 2030);
    expect(v.steps.map((x) => [x.payerName, x.receiverName, x.amount, x.rule, x.tax])).toEqual([
      ['Holding AS', 'me', 100_000, 'person', Math.round(90_000 * v.rates.personalDividendTaxPct / 100)],
      ['Drift AS', 'Holding AS', 300_000, 'group', 0],
    ]);
    expect(v.toMe.net).toBe(100_000 - v.toMe.tax);
    expect(v.companies.find((x) => x.id === 'h')).toMatchObject({ received: 300_000, paidOut: 100_000, kept: 200_000 });
    expect(netMonthlyFor(blob, '2030-06') - before).toBe(v.toMe.net);
    expect(effectiveIncome(blob, '2030-07')).toBe(netMonthlyFor(blob, '2030-07'));
    // A yearly view (one month × 12) leaves the one-time dividend out.
    const plain = withStructure();
    expect(projectionIncome(blob, '2030-06')).toBe(projectionIncome(plain, '2030-06'));
    // Nor is it normal income in the 12-month mean.
    expect(incomeStats(blob, '2030-07')).toEqual(incomeStats(plain, '2030-07'));
  });

  it('refuses a dividend month that is not YYYY-MM by dropping it', () => {
    const blob = withStructure();
    upsertOwnedCompany(blob, { id: 'd', create: false, dividend: 1, dividendMonth: '2030-13' });
    expect(blob.companies?.companies.find((c) => c.id === 'd')?.dividendMonth).toBeUndefined();
  });
});

describe('company plans (MCP)', () => {
  it('copies today into a plan, changes only the plan and leaves net worth alone', () => {
    const blob = withStructure();
    const summary = blob.assets.companies;
    upsertCompanyPlan(blob, { id: 'p', create: true, name: 'Uten holding' });
    // In the plan, the user owns Drift AS directly and the holding goes.
    const changes = deleteOwnedCompany(blob, { id: 'h', planId: 'p' });
    expect(changes[0].field).toBe('companies.plans[p].companies[h]');
    setCompanyOwnership(blob, { owner: 'me', company: 'd', pct: 100, planId: 'p' });
    upsertOwnedCompany(blob, { id: 'd', create: false, yearlyCost: 15_000, planId: 'p' });

    expect(blob.companies?.companies.map((c) => c.id)).toEqual(['h', 'd']);
    expect(blob.assets.companies).toEqual(summary);
    const v = companyPlansView(blob, 2030);
    expect(v.now.companies).toBe(2);
    expect(v.plans).toEqual([{ id: 'p', name: 'Uten holding', companies: [{ id: 'd', name: 'Drift AS', form: 'AS', role: 'operating' }],
      figures: { companies: 1, value: 500_000, wealthBase: 400_000, yearlyCost: 15_000, dividendNet: 0, dividendTax: 0, hoursRevenue: 0, hoursSalaryNet: 0, hoursResultAfterTax: 0 },
      hours: [] }]);
    expect(ownedCompaniesView(blob, 'p').companies.map((c) => c.id)).toEqual(['d']);
  });

  it('sets billed hours key by key in a plan, and shows them in view plans', () => {
    const blob = withStructure();
    upsertCompanyPlan(blob, { id: 'p', create: true, name: 'A' });
    upsertOwnedCompany(blob, { id: 'd', create: false, hours: { rate: 1000, weeks: 40, salary: 600_000 }, planId: 'p' });
    const changes = upsertOwnedCompany(blob, { id: 'd', create: false, hours: { weeks: 30, salary: null }, planId: 'p' });
    expect(changes.map((c) => c.field)).toEqual(['companies.plans[p].companies[d].hours']);
    const plan = blob.companies?.plans?.[0];
    expect(plan?.companies.find((c) => c.id === 'd')?.hours).toEqual({ rate: 1000, weeks: 30 });
    expect(blob.companies?.companies.find((c) => c.id === 'd')?.hours).toBeUndefined();

    const v = companyPlansView(blob, 2027).plans[0];
    expect(v.hours).toHaveLength(1);
    expect(v.hours[0]).toMatchObject({ companyId: 'd', rate: 1000, weeks: 30, hours: 1125, revenue: 1_125_000, salaryFromSalaryPage: true, weeksInYear: 46, idleWeeks: 16 });
    expect(v.figures.hoursRevenue).toBe(1_125_000);
    expect(ownedCompaniesView(blob, 'p').companies.find((c) => c.id === 'd')?.hours).toEqual({ rate: 1000, weeks: 30 });

    upsertOwnedCompany(blob, { id: 'd', create: false, hours: null, planId: 'p' });
    expect(blob.companies?.plans?.[0].companies.find((c) => c.id === 'd')?.hours).toBeUndefined();
  });

  it('refuses billed hours outside a plan and outside an operating AS', () => {
    const blob = withStructure();
    upsertCompanyPlan(blob, { id: 'p', create: true, name: 'A' });
    expect(() => upsertOwnedCompany(blob, { id: 'd', create: false, hours: { rate: 1000 } })).toThrow(/planId/);
    expect(() => upsertOwnedCompany(blob, { id: 'h', create: false, hours: { rate: 1000 }, planId: 'p' })).toThrow(/operating AS/);
    expect(() => upsertOwnedCompany(blob, { id: 'n', create: true, name: 'Ny AS', role: 'operating', hours: { rate: 900, weeks: 20 }, planId: 'p' })).not.toThrow();
  });

  it('renames and deletes a plan, and refuses an unknown plan', () => {
    const blob = withStructure();
    upsertCompanyPlan(blob, { id: 'p', create: true, name: 'A' });
    upsertCompanyPlan(blob, { id: 'p', create: false, name: 'B' });
    expect(blob.companies?.plans?.[0].name).toBe('B');
    expect(() => upsertOwnedCompany(blob, { id: 'x', create: true, name: 'X', planId: 'nope' })).toThrow(/no plan/);
    deleteCompanyPlan(blob, { id: 'p' });
    expect(blob.companies?.plans).toBeUndefined();
  });

  it('keeps plans when today is changed', () => {
    const blob = withStructure();
    upsertCompanyPlan(blob, { id: 'p', create: true, name: 'A' });
    upsertOwnedCompany(blob, { id: 'h', create: false, name: 'Ny Holding AS' });
    expect(blob.companies?.plans?.map((p) => p.id)).toEqual(['p']);
    expect(blob.companies?.plans?.[0].companies.find((c) => c.id === 'h')?.name).toBe('Holding AS');
  });
});
