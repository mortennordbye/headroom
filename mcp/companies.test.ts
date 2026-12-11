import { describe, it, expect } from 'vitest';
import { fullFixture } from './fixture';
import {
  ownedCompaniesView, upsertOwnedCompany, deleteOwnedCompany, upsertCompanyOwner, deleteCompanyOwner,
  setCompanyOwnership, removeCompanyOwnership,
} from './companies';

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
