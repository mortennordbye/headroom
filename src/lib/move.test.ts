import { describe, it, expect } from 'vitest';
import type { CoOwner, HomeownerData, Residence } from '../context/FinanceContext';
import { DEFAULT_LOAN, DEFAULT_TRANSITION } from './appDefaults';
import { loanYear } from './loanYear';
import { oldLoanInterest, planMove, refinancedLoanInterest, savingsAdjustment, sellableHomes, suggestedNewLoan, type MoveInput, type MovePlan, type MoveState } from './move';
import { activeCoOwners, myHouseDebt, ownershipShares } from './ownership';
import { currentResidence } from './property';

const MONTH = '2026-05';
const IDS = { residence: 'res-new', coOwner: { id: 'coo-new', name: 'Medeier 1' } };
const OLD: Residence = { id: 'a', address: 'Lilleveien 4', moveInDate: '2010-01', moveOutDate: '2019-12', salePrice: 2_000_000 };
const NOW: Residence = { id: 'b', address: 'Prøvegata 12', purchasePrice: 3_000_000, rooms: 3, moveInDate: '2020-01', moveOutDate: null, notes: 'x' };

const state = (over: Partial<MoveState> = {}): MoveState => ({
  residences: [OLD, NOW],
  assets: { houseDebt: 2_000_000 },
  homeowner: {
    originalLoanAmount: 2_500_000, rente: 4, nedbetalingstid: 20, termingebyr: 40, startDate: '2020-01',
    accountLabel: 'Gammelt lån', notifiedRate: 9, notifiedRateFrom: '2026-01',
  },
  transition: { ...DEFAULT_TRANSITION, currentHouseValue: 4_000_000, agentFeePercent: 0, documentFee: 0, otherSaleCosts: 0 },
  loan: { ...DEFAULT_LOAN, kjoepesum: 6_000_000, egenkapital: 0, rente: 5.2, nedbetalingstid: 30, termingebyr: 55 },
  ...over,
});
const input = (over: Partial<MoveInput> = {}): MoveInput => ({
  moveOutDate: '2026-05-01', salePrice: 4_100_000, address: ' Nyveien 1 ', moveInDate: '2026-04-15', purchasePrice: 6_000_000, loanAmount: 4_000_000, ...over,
});
const plan = (s: MoveState = state(), i: MoveInput = input()): MovePlan => {
  const p = planMove(s, i, MONTH, IDS);
  if (!p.ok) throw new Error(p.error);
  return p;
};
const error = (s: MoveState, i: MoveInput) => { const p = planMove(s, i, MONTH, IDS); return p.ok ? null : p.error; };

describe('planMove', () => {
  it('ends the sold home, adds the new one as current and leaves the rest of the history as it was', () => {
    const s = state();
    const before = structuredClone(s);
    const p = plan(s);
    expect(p.residences).toEqual([
      { id: 'res-new', address: 'Nyveien 1', purchasePrice: 6_000_000, moveInDate: '2026-04-15', moveOutDate: null },
      OLD,
      { ...NOW, moveOutDate: '2026-05-01', salePrice: 4_100_000 },
    ]);
    expect(currentResidence(p.residences)?.id).toBe('res-new');
    expect(s).toEqual(before);
  });

  it('puts the planned loan in place of the old one', () => {
    const p = plan();
    expect(p).toMatchObject({ houseValue: 6_000_000, houseDebt: 4_000_000, coOwners: [] });
    expect(p.homeowner).toEqual({
      originalLoanAmount: 4_000_000, rente: 5.2, nedbetalingstid: 30, termingebyr: 55, startDate: '2026-04',
      nedbetalingstidAsOf: MONTH, currentMortgageBalanceAsOf: MONTH, loanSince: MONTH,
      priorLoanInterest: { year: 2026, amount: expect.any(Number) },
    });
  });

  it('takes the planned loan\'s type and drops the old loan\'s past rates', () => {
    const s = state();
    s.homeowner = { ...s.homeowner!, loanType: 'serial', rateHistory: [{ ratePct: 4, until: '2026-01' }] };
    expect(plan(s).homeowner).not.toHaveProperty('loanType');
    expect(plan(s).homeowner).not.toHaveProperty('rateHistory');
    expect(plan({ ...s, loan: { ...s.loan, loanType: 'serial' } }).homeowner.loanType).toBe('serial');
  });

  it('cannot be done twice: the new home is then the current one', () => {
    const s = state({ residences: plan().residences });
    expect(error(s, input())).toBe('sameHome');
    // Naming the home already sold does not reopen it either.
    expect(error(s, input({ soldId: 'b' }))).toBe('noHome');
  });

  it('uses a new home already in the history instead of adding it again', () => {
    const next: Residence = { id: 'c', address: 'Nyveien  1', sizeSqm: 90, moveInDate: '2026-04' };
    const s = state({ residences: [NOW, next] });
    expect(error(s, input({ soldId: 'c' }))).toBe('sameHome');
    const p = plan(s, input({ soldId: 'b' }));
    expect(p.residences).toEqual([
      { ...next, purchasePrice: 6_000_000, moveInDate: '2026-04-15', moveOutDate: null },
      { ...NOW, moveOutDate: '2026-05-01', salePrice: 4_100_000 },
    ]);
    expect(p.homeBefore).toEqual(next);
  });

  it('moving back to an earlier address is a new period, not a change of the old one', () => {
    const p = plan(state(), input({ address: OLD.address }));
    expect(p.residences).toHaveLength(3);
    expect(p.residences).toContainEqual(OLD);
  });

  it('leaves a sale already in the history as it is', () => {
    const closed = { ...NOW, moveOutDate: '2026-04-30', salePrice: 4_050_000 };
    const s = state({ residences: [OLD, closed] });
    expect(error(s, input({ moveOutDate: '2026-04-30', salePrice: null }))).toBe('whichHome'); // never picked by default
    expect(plan(s, input({ soldId: 'b', moveOutDate: '2026-04-30', salePrice: null })).sold).toEqual(closed);
    expect(plan(s, input({ soldId: 'b', moveOutDate: '2026-04', salePrice: 4_050_000 })).sold).toEqual(closed);
    // An old sale (or any other) is never overwritten.
    expect(error(state({ residences: [OLD] }), input({ soldId: 'a' }))).toBe('closedSale');
    expect(error(s, input({ soldId: 'b', moveOutDate: '2026-04-30', salePrice: 4_100_000 }))).toBe('closedSale');
    // A price that is missing can be filled in.
    const unpriced = { ...closed, salePrice: null };
    expect(plan(state({ residences: [unpriced] }), input({ soldId: 'b', moveOutDate: '2026-04-30' })).sold).toEqual({ ...unpriced, salePrice: 4_100_000 });
  });

  it('asks which home is sold when several are open', () => {
    const cabin: Residence = { id: 'h', address: 'Fjellveien 9', dwellingType: 'hytte', moveInDate: '2022-01' };
    const s = state({ residences: [NOW, cabin] });
    expect(error(s, input())).toBe('whichHome');
    expect(plan(s, input({ soldId: 'b' })).residences).toContainEqual(cabin);
  });

  it('a cabin taken over the same day does not stop the new home from being current', () => {
    const cabin: Residence = { id: 'h', address: 'Fjellveien 9', dwellingType: 'hytte', moveInDate: '2026-04-15' };
    expect(currentResidence(plan(state({ residences: [NOW, cabin] }), input({ soldId: 'b' })).residences)?.id).toBe('res-new');
  });

  it('takes a missing sale price and a sold home without a move-in date', () => {
    const { moveInDate: _in, ...undated } = NOW;
    expect(plan(state({ residences: [undated] }), input({ salePrice: null })).sold).toMatchObject({ salePrice: null, moveOutDate: '2026-05-01' });
  });

  it('refuses what it cannot write', () => {
    expect(error(state({ residences: [] }), input())).toBe('noHome');
    expect(error(state({ residences: undefined }), input())).toBe('noHome');
    expect(error(state(), input({ soldId: 'a' }))).toBe('noHome');
    expect(error(state(), input({ address: '  ' }))).toBe('address');
    expect(error(state(), input({ moveOutDate: '' }))).toBe('date');
    expect(error(state(), input({ moveInDate: 'soon' }))).toBe('date');
    expect(error(state(), input({ moveInDate: '2026-06' }))).toBe('future');
    expect(error(state(), input({ moveOutDate: '2019-12' }))).toBe('dateOrder');
    expect(error(state(), input({ salePrice: NaN }))).toBe('salePrice');
    expect(error(state(), input({ purchasePrice: NaN }))).toBe('purchasePrice');
    expect(error(state(), input({ purchasePrice: 0 }))).toBe('purchasePrice');
    expect(error(state(), input({ loanAmount: NaN }))).toBe('loan');
    const cabin: Residence = { id: 'h', address: 'Fjellveien 9', dwellingType: 'hytte', moveInDate: '2026-05' };
    expect(error(state({ residences: [NOW, cabin] }), input({ soldId: 'b' }))).toBe('notCurrent');
  });

  it('a month-only date in the same month as the take-over is not out of order', () => {
    const s = state({ residences: [{ ...NOW, moveInDate: '2026-03-20' }] });
    expect(error(s, input({ moveOutDate: '2026-03' }))).toBeNull();
  });
});

describe('co-owned homes', () => {
  const partner: CoOwner = { id: 'coo-1', name: 'Partner', ownershipPct: 50, since: '2020-01' };
  const owned = (coOwners: CoOwner[], nextPct?: number) => state({
    assets: { houseDebt: 2_000_000, coOwners },
    transition: { ...state().transition, nextHomeOwnershipPct: nextPct },
  });

  it('the same share keeps the co-owners; the suggested loan is the whole one', () => {
    const s = owned([partner], 50);
    // Sale 4.0m - loan 2.0m, half is mine: 1.0m into my 3.0m half = 2.0m of my own, 4.0m in all.
    expect(suggestedNewLoan(s, MONTH)).toBe(4_000_000);
    const p = plan(s, input({ loanAmount: suggestedNewLoan(s, MONTH) }));
    expect(p.coOwners).toEqual([partner]);
    expect(myHouseDebt({ houseDebt: p.houseDebt, coOwners: p.coOwners }, MONTH)).toBe(2_000_000);
  });

  it('buying alone ends every co-owner last month, so earlier months keep the split', () => {
    const p = plan(owned([{ ...partner, ownershipPct: 30 }, { ...partner, id: 'coo-2', ownershipPct: 20 }], 100));
    expect(p.coOwners.map(c => c.until)).toEqual(['2026-04', '2026-04']);
  });

  it('no share set means the whole next home, as the calculator reads it', () => {
    expect(plan(owned([partner])).coOwners).toEqual([{ ...partner, until: '2026-04' }]);
  });

  it('buying with someone after owning alone adds a co-owner from this month', () => {
    expect(plan(owned([], 60)).coOwners).toEqual([{ id: 'coo-new', name: 'Medeier 1', ownershipPct: 40, since: MONTH }]);
  });

  it('several co-owners and a new share become one row for the rest', () => {
    const p = plan(owned([{ ...partner, ownershipPct: 30 }, { ...partner, id: 'coo-2', ownershipPct: 20 }], 60));
    expect(p.coOwners.at(-1)).toEqual({ id: 'coo-new', name: 'Medeier 1', ownershipPct: 40, since: MONTH });
    expect(p.coOwners).toHaveLength(3);
  });

  it('says when the spouse must be marked again', () => {
    const spouse: CoOwner = { ...partner, ownershipPct: 30, spouse: true };
    const parent: CoOwner = { ...partner, id: 'coo-2', ownershipPct: 20 };
    // One row holds the rest for two people: who it is cannot be known.
    const lost = plan(owned([spouse, parent], 60));
    expect(lost.coOwners.at(-1)).not.toHaveProperty('spouse');
    expect(lost.spouseMarkLost).toBe(true);
    // The mark is kept with the same share or with one co-owner, and not needed when buying alone.
    for (const [list, pct] of [[[spouse, parent], 50], [[spouse], 60], [[spouse, parent], 100], [[partner], 60]] as const) {
      expect(plan(owned([...list], pct)).spouseMarkLost).toBe(false);
    }
    expect(plan(owned([spouse], 60)).coOwners.at(-1)?.spouse).toBe(true);
  });

  it('a changed share drops the old loan share, and the suggested loan stays within the price', () => {
    const s = owned([{ ...partner, debtSharePct: 70 }], 60);
    const loan = suggestedNewLoan(s, MONTH);
    expect(loan).toBeLessThanOrEqual(6_000_000);
    expect(plan(s).coOwners).toEqual([
      { ...partner, debtSharePct: 70, until: '2026-04' },
      { id: 'coo-new', name: 'Partner', ownershipPct: 40, since: MONTH },
    ]);
    // Same share, uneven loan: the scaled-up figure is capped too.
    expect(suggestedNewLoan(owned([{ ...partner, debtSharePct: 95 }], 50), MONTH)).toBe(6_000_000);
  });

  it.each([50, 60, 100])('no future date of the old home reaches the new one (share %i)', (pct) => {
    const cases: CoOwner[][] = [
      [{ ...partner, until: '2026-08' }],
      [{ ...partner, until: MONTH }],
      [partner, { id: 'coo-2', name: 'Senere', ownershipPct: 50, since: '2026-08' }],
      [{ ...partner, since: '2026-08' }],
    ];
    for (const list of cases) {
      const next = plan(owned(list, pct)).coOwners;
      for (const m of [MONTH, '2026-06', '2026-08', '2030-01']) expect(ownershipShares({ coOwners: next }, m).own).toBeCloseTo(pct / 100, 9);
      // Every earlier month keeps its split.
      for (const m of ['2019-12', '2020-01', '2026-04']) expect(ownershipShares({ coOwners: next }, m)).toEqual(ownershipShares({ coOwners: list }, m));
      expect(activeCoOwners(next, '2026-08')).toEqual(activeCoOwners(next, MONTH));
    }
  });

  it('a share of 0 or a broken share never gives NaN', () => {
    expect(Number.isFinite(suggestedNewLoan(owned([partner], 0), MONTH))).toBe(true);
    expect(Number.isFinite(suggestedNewLoan(owned([partner], NaN), MONTH))).toBe(true);
    expect(plan(owned([partner], NaN)).coOwners).toEqual([{ ...partner, until: '2026-04' }]);
  });
});

describe('savingsAdjustment', () => {
  it('is what the sale and the new loan leave, or what the savings must cover', () => {
    // Sale 4.0m - old loan 2.0m = 2.0m; a loan of 3.5m for a 6.0m home needs 0.5m from savings.
    const covers = input({ salePrice: 4_000_000, loanAmount: 3_500_000 });
    expect(savingsAdjustment(state(), plan(state(), covers), MONTH)).toBe(-500_000);
    // A cheaper home: 1.0m is left over.
    const left = input({ salePrice: 4_000_000, purchasePrice: 3_000_000, loanAmount: 2_000_000 });
    expect(savingsAdjustment(state(), plan(state(), left), MONTH)).toBe(1_000_000);
  });

  it('takes the sale costs, and counts only the user\'s shares', () => {
    const i = input({ salePrice: 4_000_000, loanAmount: 4_000_000 });
    const s = state({
      assets: { houseDebt: 2_000_000, coOwners: [{ id: 'c', name: 'P', ownershipPct: 50, since: '2020-01' }] },
      transition: { ...state().transition, nextHomeOwnershipPct: 50, agentFeePercent: 2, documentFee: 20_000 },
    });
    // (4.0m - 0.1m - 2.0m) / 2 + 2.0m loan - 3.0m price.
    expect(savingsAdjustment(s, plan(s, i), MONTH)).toBe(-50_000);
  });

  it('is unknown without a sale price', () => {
    const i = input({ salePrice: null });
    expect(savingsAdjustment(state(), plan(state(), i), MONTH)).toBeNull();
  });
});

describe('sellableHomes', () => {
  it('lists the current home first, then other open homes; the last closed one when none is open', () => {
    const cabin: Residence = { id: 'h', address: 'Fjellveien 9', moveInDate: '2015-01' };
    expect(sellableHomes([OLD, cabin, NOW]).map(r => r.id)).toEqual(['b', 'h']);
    expect(sellableHomes([OLD]).map(r => r.id)).toEqual(['a']);
    expect(sellableHomes([])).toEqual([]);
  });
});

describe('the interest on the old loan in the year of the move', () => {
  const JUNE = '2026-06';
  /** Homeowner C: 3.0M at 5 % with 240 payments left at new year, a co-owner with half. */
  const r = 0.05 / 12;
  const pay = 3_000_000 * r / (1 - (1 + r) ** -240);
  const balanceAfter = (k: number) => 3_000_000 * (1 + r) ** k - pay * ((1 + r) ** k - 1) / r;
  const paid = (k: number) => k * pay - (3_000_000 - balanceAfter(k));
  const partner = (over: Partial<CoOwner> = {}): CoOwner => ({ id: 'p', name: 'Partner', ownershipPct: 50, ...over });
  const c = (over: Partial<MoveState> = {}): MoveState => state({
    assets: { houseDebt: balanceAfter(6), coOwners: [partner()] },
    homeowner: { originalLoanAmount: 3_500_000, rente: 5, nedbetalingstid: 234 / 12, nedbetalingstidAsOf: JUNE, currentMortgageBalanceAsOf: JUNE, termingebyr: 0, startDate: '2020-01' },
    ...over,
  });
  const june = input({ moveOutDate: '2026-06-15', moveInDate: '2026-06-15' });
  const prior = (s: MoveState, i: MoveInput = june, month = JUNE) => {
    const p = planMove(s, i, month, IDS);
    if (!p.ok) throw new Error(p.error);
    return p.homeowner.priorLoanInterest;
  };

  it('is January to the move month, for the user\'s share, as by hand', () => {
    // Payment 19 798.67; six of them are 118 792, of which 44 251 is principal.
    expect(pay).toBeCloseTo(19_798.67, 2);
    expect(paid(6)).toBeCloseTo(74_541, 0);
    expect(prior(c())).toEqual({ year: 2026, amount: Math.round(paid(6) / 2) });
    expect(prior(c({ assets: { houseDebt: balanceAfter(6) } }))?.amount).toBe(Math.round(paid(6)));
  });

  it('uses the share of the old loan, not of the new one', () => {
    const s = c({ assets: { houseDebt: balanceAfter(6), coOwners: [partner({ debtSharePct: 25 })] } });
    expect(plan(s, input()).coOwners).toBeDefined();
    expect(prior({ ...s, transition: { ...s.transition, nextHomeOwnershipPct: 100 } })?.amount).toBe(Math.round(paid(6) * 0.75));
    // A co-owner who left the old home when it was sold still had their half until then.
    const left = c({ assets: { houseDebt: balanceAfter(6), coOwners: [partner({ until: '2026-04' })] } });
    expect(prior(left, input({ moveOutDate: '2026-04-20', moveInDate: '2026-04-20' }))?.amount).toBe(Math.round(paid(4) / 2));
  });

  it('follows the old loan\'s past rates and recorded balances', () => {
    const s = c();
    s.homeowner = { ...s.homeowner!, rateHistory: [{ ratePct: 6, until: '2026-03' }] };
    expect(prior(s)!.amount).toBeGreaterThan(paid(6) / 2 + 3_000_000 * 0.01 * 3 / 12 / 2 * 0.98);
    // An extra payment in March: the months before it had the recorded, larger balance.
    const snapshots = { '2026-02': { housingMode: 'transitioning' as const, assets: { houseDebt: 3_400_000 }, homeowner: { ...c().homeowner!, nedbetalingstid: 238 / 12, nedbetalingstidAsOf: '2026-02', currentMortgageBalanceAsOf: '2026-02' } } };
    const more = prior(c({ snapshots }))!.amount - prior(c())!.amount;
    expect(more).toBeGreaterThan(3 * 400_000 * r / 2 * 0.95);
    expect(more).toBeLessThan(3 * 440_000 * r / 2);
  });

  it('ends with the sale and leaves the bridge months to both loans', () => {
    // Taken over in April, sold in June, completed in June: January to June on the old loan.
    expect(prior(c(), input({ moveInDate: '2026-04-10', moveOutDate: '2026-06-15' }))?.amount).toBe(Math.round(paid(6) / 2));
    // Sold in April and completed in June: January to April.
    expect(prior(c(), input({ moveInDate: '2026-04-10', moveOutDate: '2026-04-15' }))?.amount).toBe(Math.round(paid(4) / 2));
    // Sold last year: nothing this year, and that is known.
    expect(prior(c(), input({ moveInDate: '2025-11-10', moveOutDate: '2025-11-15' }))).toEqual({ year: 2026, amount: 0 });
  });

  it('is the user\'s chosen part of both\'s interest for spouses', () => {
    const s = c({ assets: { houseDebt: balanceAfter(6), coOwners: [partner({ spouse: true })] }, region: 'no', profile: { civilStatus: 'married', interestSharePct: 80 } });
    expect(prior(s)?.amount).toBe(Math.round(paid(6) * 0.8));
    expect(prior({ ...s, region: 'generic' })?.amount).toBe(Math.round(paid(6) / 2));
  });

  it('adds a second move in the same year, and drops an earlier year\'s figure', () => {
    const s = c();
    const one = Math.round(paid(6) / 2);
    s.homeowner = { ...s.homeowner!, priorLoanInterest: { year: 2026, amount: 20_000 } };
    expect(prior(s)?.amount).toBe(Math.round(paid(6) / 2 + 20_000));
    s.homeowner = { ...s.homeowner, priorLoanInterest: { year: 2025, amount: 20_000 } };
    expect(prior(s)?.amount).toBe(one);
    // The loan in between counts from its own pay-out: May and June only.
    s.homeowner = { ...s.homeowner, startDate: '2026-04', loanSince: '2026-04', priorLoanInterest: { year: 2026, amount: 20_000 } };
    expect(prior(s)?.amount).toBe(Math.round((paid(6) - paid(4)) / 2 + 20_000));
  });

  it('takes the amount the user typed, for the year', () => {
    expect(prior(c(), { ...june, priorLoanInterest: 41_500 })).toEqual({ year: 2026, amount: 41_500 });
    expect(prior(c(), { ...june, priorLoanInterest: 0 })).toEqual({ year: 2026, amount: 0 });
    for (const bad of [NaN, -1]) expect(error(c(), input({ priorLoanInterest: bad }))).toBe('priorInterest');
  });

  it('is 0 for a home without a loan, and unknown when the balance was already set to 0', () => {
    const s = c({ assets: { houseDebt: 0 } });
    expect(prior(s)).toEqual({ year: 2026, amount: 0 });
    const paidOff = { ...s, snapshots: { '2026-03': { housingMode: 'homeowner' as const, assets: { houseDebt: 2_900_000 } } } };
    expect(prior(paidOff)).toBeUndefined();
    expect(prior({ ...s, snapshots: { '2025-12': { assets: { houseDebt: 2_900_000 } } } })).toBeUndefined();
  });

  it('is worked out from the last recorded balance when the balance was set to 0', () => {
    // 210 000 kr serial over 21 months at 6 %, recorded in March: 10 000 kr principal a month.
    const loan = { originalLoanAmount: 1, rente: 6, nedbetalingstid: 21 / 12, nedbetalingstidAsOf: '2026-03', termingebyr: 0, loanType: 'serial' as const, startDate: '2020-01' };
    const s = c({
      assets: { houseDebt: 0 }, homeowner: { ...loan, currentMortgageBalanceAsOf: JUNE },
      snapshots: { '2026-03': { housingMode: 'homeowner', assets: { houseDebt: 210_000 }, homeowner: { ...loan, currentMortgageBalanceAsOf: '2026-03' } } },
    });
    // Before the payments of January to June: 240, 230, 220, 210, 200 and 190 thousand.
    expect(prior(s)?.amount).toBe(1_290_000 * 0.005);
  });

  it('a second move this year keeps an unknown first figure unknown, unless the user gives it', () => {
    const s = c();
    s.homeowner = { ...s.homeowner!, startDate: '2026-04', loanSince: '2026-04' };
    expect(prior(s)).toBeUndefined();
    expect(oldLoanInterest(s, JUNE, JUNE)).toBeUndefined();
    expect(prior(s, { ...june, priorLoanInterest: 60_000 })?.amount).toBe(60_000);
    // Bought this year as the first home: there was no loan before it.
    const first: MoveState = { ...c(), residences: [{ id: 'a', address: 'Gata 1', moveInDate: '2026-04-01' }] };
    first.homeowner = { ...first.homeowner!, startDate: '2026-04' };
    expect(prior(first)?.amount).toBe(Math.round((paid(6) - paid(4)) / 2));
    // Refinanced this year in the same home, and never given.
    const again = c();
    again.homeowner = { ...again.homeowner!, startDate: '2026-04' };
    expect(prior(again)).toBeUndefined();
  });

  it('suggests the interest before a refinancing when the start month is set to this year', () => {
    const solo = c({ assets: { houseDebt: balanceAfter(6) } });
    // January to April on the old loan; May and June are the new one's.
    expect(refinancedLoanInterest(solo, '2026-04', JUNE)?.amount).toBe(Math.round(paid(4)));
    expect(refinancedLoanInterest(c(), '2026-04', JUNE)?.amount).toBe(Math.round(paid(4) / 2));
    expect(refinancedLoanInterest({ ...solo, homeowner: { ...solo.homeowner!, startDate: undefined } }, '2026-04', JUNE)?.amount).toBe(Math.round(paid(4)));
    expect(refinancedLoanInterest(solo, '2025-04', JUNE)).toBeUndefined();
    expect(refinancedLoanInterest(solo, '2026-07', JUNE)).toBeUndefined();
    const over = (h: Partial<HomeownerData>) => ({ ...solo, homeowner: { ...solo.homeowner!, ...h } });
    expect(refinancedLoanInterest(over({ startDate: '2026-02' }), '2026-04', JUNE)).toBeUndefined();
    expect(refinancedLoanInterest(over({ priorLoanInterest: { year: 2026, amount: 0 } }), '2026-04', JUNE)).toBeUndefined();
    // It names the rates of January to April, not one that ended before or began after.
    const rates = (rateHistory?: HomeownerData['rateHistory']) => refinancedLoanInterest(over({ rente: 5, rateHistory }), '2026-04', JUNE)?.ratesPct;
    expect(rates()).toEqual([5]);
    expect(rates([{ ratePct: 3, until: '2025-12' }, { ratePct: 4, until: '2026-02' }, { ratePct: 4.5, until: '2026-04' }])).toEqual([4, 4.5]);
    // Bought this year as a first home: a start month is no refinancing.
    expect(refinancedLoanInterest({ ...solo, residences: [{ id: 'a', address: 'Gata 1', moveInDate: '2026-04-01' }] }, '2026-04', JUNE)).toBeUndefined();
  });
});

describe('loanYear', () => {
  const home = (moveInDate: string, over: Partial<Residence> = {}): Residence => ({ id: moveInDate, address: moveInDate, moveInDate, ...over });
  const at = (h: object, residences: Residence[] = [home('2020-01-01')]) => loanYear(h, residences, '2026-09');
  it('a loan from an earlier year asks for nothing', () => {
    expect(at({ startDate: '2020-01' })).toEqual({ asksPrior: false, priorMissing: false, startMissing: false });
  });
  it('a loan that starts this year asks for the interest before it, also after refinancing', () => {
    expect(at({ startDate: '2026-04' })).toEqual({ asksPrior: true, priorMissing: true, startsIn: '2026-04', startMissing: false });
    expect(at({ startDate: '2020-01', loanSince: '2026-05' })).toMatchObject({ asksPrior: true, priorMissing: true });
    expect(at({ startDate: '2026-04', priorLoanInterest: { year: 2026, amount: 0 } })).toMatchObject({ asksPrior: true, priorMissing: false });
    expect(at({ startDate: '2025-04', priorLoanInterest: { year: 2025, amount: 5 } })).toMatchObject({ asksPrior: false, priorMissing: false });
  });
  it('a first home this year has no loan before it; one bought after another home can', () => {
    expect(at({ startDate: '2026-06' }, [home('2026-06-01')])).toEqual({ asksPrior: true, priorMissing: false, startsIn: '2026-06', startMissing: false });
    expect(at({ startDate: '2026-06' }, [home('2026-06-01'), home('2018-01-01', { moveOutDate: '2024-01-01' })]).priorMissing).toBe(false);
    expect(at({ startDate: '2026-06' }, [home('2026-06-01'), home('2018-01-01', { moveOutDate: '2026-06-01' })]).priorMissing).toBe(true);
  });
  it('says when a home bought this year has no start month', () => {
    expect(at({}, [home('2026-06-01')])).toEqual({ asksPrior: false, priorMissing: false, startMissing: true });
    expect(at({ startDate: '' }, [home('2026-06-01')]).startMissing).toBe(true);
    expect(at({}).startMissing).toBe(false);
    expect(loanYear(undefined, undefined, '2026-09')).toEqual({ asksPrior: false, priorMissing: false, startMissing: false });
  });
});
