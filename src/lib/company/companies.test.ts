import { describe, it, expect } from 'vitest';
import {
  sanitizeCompanies, summarizeCompanies, directHoldings, companyValue, overOwned, ownedPct, readCompaniesSummary,
  possibleOwners, setOwnership, removeOwnership, updateCompany, removeBox, ownersOf, formFromBrreg, freePct, withCompaniesSummary, autoLayout, boardPositions, placeBoxes, BOARD_COL, BOARD_ROW,
  ME_ID, EMPTY_COMPANIES, MAX_COMPANIES, type CompaniesState, type Company, type CompaniesSummary,
} from './companies';

const co = (id: string, extra: Partial<Company> = {}): Company => ({ id, name: id, form: 'AS', role: 'other', ...extra });

// A holding owned by the user, an operating company and a property company
// below it (the latter half owned by someone else), and an ENK.
const sample: CompaniesState = {
  companies: [
    co('hold', { role: 'holding', equity: 3_400_000, taxValue: 3_100_000 }),
    co('drift', { role: 'operating', equity: 1_450_000, taxValue: 1_300_000 }),
    co('eiend', { role: 'property', equity: 900_000 }),
    co('enk', { form: 'ENK', equity: 120_000, taxValue: 100_000 }),
  ],
  others: [{ id: 'other', name: 'Medeier' }],
  links: [
    { owner: ME_ID, company: 'hold', pct: 100 },
    { owner: 'hold', company: 'drift', pct: 100 },
    { owner: 'hold', company: 'eiend', pct: 50 },
    { owner: 'other', company: 'eiend', pct: 50 },
    { owner: ME_ID, company: 'enk', pct: 100 },
  ],
};

describe('summarizeCompanies', () => {
  it('counts only what the user owns directly', () => {
    expect(summarizeCompanies(sample)).toEqual({ value: 3_520_000, wealthShares: 3_100_000, wealthOther: 100_000 });
  });

  it('is zero with no companies', () => {
    expect(summarizeCompanies(EMPTY_COMPANIES)).toEqual({ value: 0, wealthShares: 0, wealthOther: 0 });
  });

  it('takes the user\'s share of a part-owned company', () => {
    const s: CompaniesState = {
      companies: [co('a', { equity: 1_000_000, taxValue: 800_000 })],
      others: [{ id: 'o', name: 'X' }],
      links: [{ owner: ME_ID, company: 'a', pct: 30 }, { owner: 'o', company: 'a', pct: 70 }],
    };
    expect(summarizeCompanies(s)).toEqual({ value: 300_000, wealthShares: 240_000, wealthOther: 0 });
  });

  it('prefers the user\'s own value over egenkapital', () => {
    const s: CompaniesState = { companies: [co('a', { equity: 100_000, value: 2_000_000 })], others: [], links: [{ owner: ME_ID, company: 'a', pct: 100 }] };
    expect(summarizeCompanies(s).value).toBe(2_000_000);
  });

  it('uses egenkapital for a missing formuesverdi and flags it', () => {
    const s: CompaniesState = { companies: [co('a', { equity: 500_000 })], others: [], links: [{ owner: ME_ID, company: 'a', pct: 100 }] };
    expect(summarizeCompanies(s).wealthShares).toBe(500_000);
    expect(directHoldings(s)[0].taxValueEstimated).toBe(true);
  });

  it('scales owners above 100 % down to 100 %', () => {
    const s: CompaniesState = {
      companies: [co('a', { equity: 1_000_000 })],
      others: [{ id: 'o', name: 'X' }],
      links: [{ owner: ME_ID, company: 'a', pct: 80 }, { owner: 'o', company: 'a', pct: 80 }],
    };
    expect(overOwned(s)).toEqual(['a']);
    expect(directHoldings(s)[0].pct).toBe(50);
    expect(summarizeCompanies(s).value).toBe(500_000);
  });
});

describe('companyValue', () => {
  it('floors an AS at 0 and keeps a negative ENK', () => {
    expect(companyValue(co('a', { equity: -50_000 }))).toBe(0);
    expect(companyValue(co('e', { form: 'ENK', equity: -50_000 }))).toBe(-50_000);
    expect(companyValue(co('n'))).toBe(0);
  });
});

describe('sanitizeCompanies', () => {
  it('keeps a valid structure as is', () => {
    expect(sanitizeCompanies(sample)).toEqual(sample);
  });

  it('repairs junk to empty', () => {
    for (const v of [null, 'x', 3, [], { companies: 'no' }]) {
      expect(sanitizeCompanies(v)).toEqual(EMPTY_COMPANIES);
    }
  });

  it('drops duplicate, reserved and empty ids', () => {
    const s = sanitizeCompanies({ companies: [co('a'), co('a'), co(ME_ID), { id: '', name: 'x' }], others: [{ id: 'a', name: 'dup' }] });
    expect(s.companies.map((c) => c.id)).toEqual(['a']);
    expect(s.others).toEqual([]);
  });

  it('caps the number of companies', () => {
    const many = Array.from({ length: MAX_COMPANIES + 5 }, (_, i) => co(`c${i}`));
    expect(sanitizeCompanies({ companies: many }).companies).toHaveLength(MAX_COMPANIES);
  });

  it('keeps only a valid organisation number', () => {
    const s = sanitizeCompanies({ companies: [co('a', { orgnr: '999 888 771' }), co('b', { orgnr: '123456789' })] });
    expect(s.companies[0].orgnr).toBe('999888771');
    expect(s.companies[1].orgnr).toBeUndefined();
  });

  it('coerces numbers and drops non-finite ones', () => {
    const s = sanitizeCompanies({ companies: [{ id: 'a', name: 'A', equity: '1 200 000', taxValue: -5, value: 'x', accountsYear: 2025.5, annualResult: NaN }] });
    expect(s.companies[0]).toEqual({ id: 'a', name: 'A', form: 'AS', role: 'other', equity: 1_200_000, taxValue: 0 });
  });

  it('drops links that point at nothing, repeat, or have a bad share', () => {
    const s = sanitizeCompanies({
      companies: [co('a'), co('b')],
      links: [
        { owner: ME_ID, company: 'a', pct: 60 },
        { owner: ME_ID, company: 'a', pct: 40 },
        { owner: 'ghost', company: 'a', pct: 10 },
        { owner: ME_ID, company: 'ghost', pct: 10 },
        { owner: ME_ID, company: 'b', pct: 0 },
        { owner: ME_ID, company: 'b', pct: 101 },
        { owner: 'a', company: 'a', pct: 50 },
      ],
    });
    expect(s.links).toEqual([{ owner: ME_ID, company: 'a', pct: 60 }]);
  });

  it('drops a link that closes an ownership loop', () => {
    const s = sanitizeCompanies({
      companies: [co('a'), co('b'), co('c')],
      links: [
        { owner: 'a', company: 'b', pct: 100 },
        { owner: 'b', company: 'c', pct: 100 },
        { owner: 'c', company: 'a', pct: 10 },
      ],
    });
    expect(s.links).toHaveLength(2);
  });

  it('lets only the user own an ENK, at 100 %, and an ENK own nothing', () => {
    const s = sanitizeCompanies({
      companies: [co('e', { form: 'ENK' }), co('a')],
      others: [{ id: 'o', name: 'X' }],
      links: [
        { owner: 'o', company: 'e', pct: 50 },
        { owner: 'e', company: 'a', pct: 50 },
      ],
    });
    expect(s.links).toEqual([{ owner: ME_ID, company: 'e', pct: 100 }]);
  });

  it('keeps board positions and drops bad ones', () => {
    const s = sanitizeCompanies({ companies: [co('a', { pos: { x: 10, y: 20 } }), { ...co('b'), pos: { x: 'q', y: 1 } }], mePos: { x: 1e9, y: 0 } });
    expect(s.companies[0].pos).toEqual({ x: 10, y: 20 });
    expect(s.companies[1].pos).toBeUndefined();
    expect(s.mePos).toEqual({ x: 100_000, y: 0 });
  });
});

describe('ownedPct', () => {
  it('sums every owner of a company', () => {
    expect(ownedPct(sample, 'eiend')).toBe(100);
    expect(ownedPct(sample, 'drift')).toBe(100);
  });
});

describe('readCompaniesSummary', () => {
  it('reads a stored summary and repairs a bad one', () => {
    expect(readCompaniesSummary({ value: 10, wealthShares: 20, wealthOther: 30 })).toEqual({ value: 10, wealthShares: 20, wealthOther: 30 });
    expect(readCompaniesSummary(undefined)).toEqual({ value: 0, wealthShares: 0, wealthOther: 0 });
    expect(readCompaniesSummary({ value: 'x', wealthShares: -5 })).toEqual({ value: 0, wealthShares: 0, wealthOther: 0 });
  });
});

describe('editing helpers', () => {
  it('lists who may own a company, leaving out loops, ENK and existing owners', () => {
    // drift is owned by hold; hold may not get drift as an owner (loop), enk never owns.
    expect(possibleOwners(sample, 'hold')).toEqual(['other']);
    expect(possibleOwners(sample, 'drift')).toEqual([ME_ID, 'eiend', 'other']);
    expect(possibleOwners(sample, 'enk')).toEqual([]);
  });

  it('adds, changes and removes an ownership line', () => {
    let s = setOwnership(sample, 'other', 'drift', 20);
    expect(ownersOf(s, 'drift')).toEqual([{ owner: 'hold', company: 'drift', pct: 100 }, { owner: 'other', company: 'drift', pct: 20 }]);
    s = setOwnership(s, 'hold', 'drift', 80);
    expect(ownersOf(s, 'drift').map((l) => l.pct)).toEqual([80, 20]);
    s = removeOwnership(s, 'other', 'drift');
    expect(ownersOf(s, 'drift')).toEqual([{ owner: 'hold', company: 'drift', pct: 80 }]);
  });

  it('refuses a line that makes a loop', () => {
    expect(setOwnership(sample, 'drift', 'hold', 10)).toEqual(sample);
  });

  it('turns a company into an ENK owned only by the user', () => {
    const s = updateCompany(sample, 'eiend', { form: 'ENK' });
    expect(ownersOf(s, 'eiend')).toEqual([{ owner: ME_ID, company: 'eiend', pct: 100 }]);
  });

  it('removes a box and every line to and from it', () => {
    const s = removeBox(sample, 'hold');
    expect(s.companies.map((c) => c.id)).toEqual(['drift', 'eiend', 'enk']);
    expect(s.links).toEqual([
      { owner: 'other', company: 'eiend', pct: 50 },
      { owner: ME_ID, company: 'enk', pct: 100 },
    ]);
    expect(removeBox(sample, 'other').others).toEqual([]);
  });
});

describe('formFromBrreg', () => {
  it('maps the register codes', () => {
    expect(formFromBrreg('AS')).toBe('AS');
    expect(formFromBrreg('ENK')).toBe('ENK');
    expect(formFromBrreg('ASA')).toBe('other');
    expect(formFromBrreg('')).toBe('other');
  });
});

describe('board layout', () => {
  it('puts the user on top and each company a row below its lowest owner', () => {
    const p = autoLayout(sample);
    expect(p[ME_ID]).toEqual({ x: 0, y: 0 });
    expect(p.hold.y).toBe(BOARD_ROW);
    expect(p.enk.y).toBe(BOARD_ROW);
    expect(p.drift.y).toBe(2 * BOARD_ROW);
    expect(p.eiend.y).toBe(2 * BOARD_ROW);
    expect(p.other.y).toBe(BOARD_ROW);
    // Row 1 holds hold, enk and other, centred on 0.
    expect([p.hold.x, p.enk.x, p.other.x]).toEqual([-BOARD_COL, 0, BOARD_COL]);
  });

  it('keeps saved places and fills the rest from the layout', () => {
    const s = placeBoxes(sample, { hold: { x: 5, y: 6 }, [ME_ID]: { x: 1, y: 2 } });
    const p = boardPositions(s);
    expect(p.hold).toEqual({ x: 5, y: 6 });
    expect(p[ME_ID]).toEqual({ x: 1, y: 2 });
    expect(p.drift).toEqual(autoLayout(sample).drift);
  });

  it('places an owner of nothing on the top row', () => {
    const s: CompaniesState = { companies: [], others: [{ id: 'o', name: 'X' }], links: [] };
    expect(autoLayout(s)).toEqual({ [ME_ID]: { x: -BOARD_COL / 2, y: 0 }, o: { x: BOARD_COL / 2, y: 0 } });
  });
});

describe('freePct', () => {
  it('is the share no owner holds yet, and 0 when full or over', () => {
    expect(freePct(sample, 'drift')).toBe(0);
    expect(freePct(setOwnership(sample, 'hold', 'drift', 60), 'drift')).toBe(40);
    const over: CompaniesState = { ...sample, links: [...sample.links, { owner: 'other', company: 'drift', pct: 10 }] };
    expect(freePct(over, 'drift')).toBe(0);
  });
});

describe('boardPositions', () => {
  it('moves a box without a place off a saved box it would cover', () => {
    // hold is saved where the auto layout would put the new company.
    const one: CompaniesState = { companies: [co('hold', { pos: { x: 0, y: BOARD_ROW } })], others: [], links: [{ owner: ME_ID, company: 'hold', pct: 100 }] };
    const two = sanitizeCompanies({ ...one, companies: [...one.companies, co('new')], links: [...one.links, { owner: ME_ID, company: 'new', pct: 100 }] });
    const p = boardPositions(two);
    expect(p.hold).toEqual({ x: 0, y: BOARD_ROW });
    expect(p.new.y).toBe(BOARD_ROW);
    expect(Math.abs(p.new.x - p.hold.x)).toBeGreaterThanOrEqual(BOARD_COL * 0.9);
  });
});

describe('withCompaniesSummary', () => {
  const a: { portfolio: number; companies?: CompaniesSummary } = { portfolio: 1 };
  it('adds the summary, keeps the object when it matches, and drops it with no companies', () => {
    const withCo = withCompaniesSummary(a, sample);
    expect(withCo).toEqual({ portfolio: 1, companies: { value: 3_520_000, wealthShares: 3_100_000, wealthOther: 100_000 } });
    expect(withCompaniesSummary(withCo, sample)).toBe(withCo);
    expect(withCompaniesSummary(withCo, EMPTY_COMPANIES)).toEqual({ portfolio: 1 });
    expect(withCompaniesSummary(a, EMPTY_COMPANIES)).toBe(a);
  });
});

describe('sanitizeCompanies hours', () => {
  it('keeps billed hours on an AS, clamps them and drops them on an ENK', () => {
    const s = sanitizeCompanies({
      companies: [
        { id: 'a', name: 'A', form: 'AS', role: 'operating', hours: { rate: 1000, weeks: 99, hoursPerWeek: -5, salary: '500000', pensionPct: 50, junk: 1 } },
        { id: 'e', name: 'E', form: 'ENK', role: 'operating', hours: { rate: 1000, weeks: 40 } },
        { id: 'b', name: 'B', form: 'AS', role: 'operating', hours: { rate: 'x' } },
      ],
      others: [], links: [],
    });
    expect(s.companies[0].hours).toEqual({ rate: 1000, weeks: 53, hoursPerWeek: 0, salary: 500_000, pensionPct: 30 });
    expect(s.companies[1].hours).toBeUndefined();
    expect(s.companies[2].hours).toBeUndefined();
  });
});

describe('sanitizeCompanies dividend fields', () => {
  it('keeps a valid dividend plan and drops it on an ENK or with a bad month', () => {
    const s = sanitizeCompanies({
      companies: [
        { id: 'a', name: 'A', form: 'AS', role: 'other', dividend: 100, dividendMonth: '2027-06', shielding: 5 },
        { id: 'e', name: 'E', form: 'ENK', role: 'other', dividend: 100, dividendMonth: '2027-06', shielding: 5 },
        { id: 'b', name: 'B', form: 'AS', role: 'other', dividend: -1, dividendMonth: '2027-6' },
      ],
      others: [], links: [],
    });
    expect(s.companies[0]).toMatchObject({ dividend: 100, dividendMonth: '2027-06', shielding: 5 });
    for (const c of s.companies.slice(1)) {
      expect(c.dividendMonth).toBeUndefined();
      expect(c.shielding).toBeUndefined();
    }
    expect(s.companies[1].dividend).toBeUndefined();
  });
});
