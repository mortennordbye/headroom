import { describe, it, expect } from 'vitest';
import { dividendPlan, dividendNetByMonth } from './companyDividends';
import { ME_ID, type CompaniesState, type Company } from './companies';

const co = (id: string, extra: Partial<Company> = {}): Company => ({ id, name: id, form: 'AS', role: 'other', ...extra });

// A holding owned 100 % by the user; Drift AS owned 100 % by the holding;
// Eiendom AS owned 50/50 by the holding and another owner.
const structure = (over: Partial<Record<'drift' | 'eiend' | 'hold', Partial<Company>>> = {}): CompaniesState => ({
  companies: [
    co('hold', { role: 'holding', dividend: 400_000, dividendMonth: '2026-06', shielding: 12_000, ...over.hold }),
    co('drift', { role: 'operating', dividend: 1_000_000, dividendMonth: '2026-05', ...over.drift }),
    co('eiend', { role: 'property', dividend: 200_000, dividendMonth: '2026-05', ...over.eiend }),
  ],
  others: [{ id: 'other', name: 'Medeier' }],
  links: [
    { owner: ME_ID, company: 'hold', pct: 100 },
    { owner: 'hold', company: 'drift', pct: 100 },
    { owner: 'hold', company: 'eiend', pct: 50 },
    { owner: 'other', company: 'eiend', pct: 50 },
  ],
});

describe('dividendPlan', () => {
  const p = dividendPlan(structure(), 2026);
  const step = (payer: string, receiver: string) => p.steps.find((s) => s.payer === payer && s.receiver === receiver)!;

  it('frees a dividend to a company that owns more than 90 % (same tax group)', () => {
    expect(step('drift', 'hold')).toMatchObject({ amount: 1_000_000, rule: 'group', tax: 0 });
  });

  it('taxes 3 % of a dividend to a company that owns 90 % or less, at 22 %', () => {
    expect(step('eiend', 'hold')).toMatchObject({ amount: 100_000, rule: 'threePct' });
    expect(step('eiend', 'hold').tax).toBeCloseTo(660, 6);
  });

  it('applies the 3 % rule at exactly 90 % (the group needs more than 90 %)', () => {
    const s = structure();
    s.links = s.links.map((l) => (l.owner === 'hold' && l.company === 'eiend' ? { ...l, pct: 90 } : l.owner === 'other' ? { ...l, pct: 10 } : l));
    expect(dividendPlan(s, 2026).steps.find((x) => x.payer === 'eiend' && x.receiver === 'hold')?.rule).toBe('threePct');
  });

  it('taxes a dividend to the user at 22 % × 1.72 after skjermingsfradrag', () => {
    // (400 000 − 12 000) × 37.84 % = 146 819.2
    expect(step('hold', ME_ID).tax).toBeCloseTo(146_819.2, 6);
    expect(p.toMe).toEqual({ gross: 400_000, shielding: 12_000, tax: expect.closeTo(146_819.2, 6), net: expect.closeTo(253_180.8, 6) });
  });

  it('shows the other owner\'s part without tax', () => {
    expect(step('eiend', 'other')).toMatchObject({ amount: 100_000, rule: 'other', tax: 0 });
  });

  it('keeps the rest in the holding', () => {
    // 1 100 000 received − 660 tax − 400 000 paid out = 699 340
    expect(p.companies.find((c) => c.company === 'hold')).toEqual({ company: 'hold', received: 1_100_000, tax: expect.closeTo(660, 6), paidOut: 400_000, kept: expect.closeTo(699_340, 6) });
  });

  it('compares with owning the companies directly, with the same skjerming', () => {
    expect(p.holding?.received).toBe(1_100_000);
    // 660 inside the holding + 146 819.2 on the 400 000 passed on to the user this year.
    expect(p.holding?.taxWith).toBeCloseTo(147_479.2, 6);
    // (1 100 000 − 12 000) × 37.84 %
    expect(p.holding?.taxWithout).toBeCloseTo(411_699.2, 6);
  });

  it('counts only the dividends paid in the year', () => {
    const next = dividendPlan(structure({ drift: { dividendMonth: '2027-05' } }), 2026);
    expect(next.steps.some((s) => s.payer === 'drift')).toBe(false);
    expect(dividendPlan(structure(), 2025).steps).toEqual([]);
  });

  it('caps the skjermingsfradrag at the dividend', () => {
    const q = dividendPlan(structure({ hold: { shielding: 900_000 } }), 2026);
    expect(q.toMe).toEqual({ gross: 400_000, shielding: 400_000, tax: 0, net: 400_000 });
  });

  it('splits an over-owned payer by the scaled shares', () => {
    const s = structure();
    s.links = s.links.map((l) => (l.owner === 'other' ? { ...l, pct: 150 } : l));
    // eiend owners: hold 50 + other 150 = 200 → hold gets 25 %.
    expect(dividendPlan(s, 2026).steps.find((x) => x.payer === 'eiend' && x.receiver === 'hold')?.amount).toBe(50_000);
  });
});

describe('dividendNetByMonth', () => {
  it('puts the user\'s dividend after tax in the month it is paid', () => {
    expect(dividendNetByMonth(structure())).toEqual({ '2026-06': 253_181 });
    expect(dividendNetByMonth({ companies: [], others: [], links: [] })).toEqual({});
  });
});
