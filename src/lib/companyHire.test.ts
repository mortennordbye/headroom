import { describe, it, expect } from 'vitest';
import { companyCash } from './companyCash';
import { commission, ctx, example, LOSS } from './companyExample.testHelpers';
import {
  applyLevers, breakEvenUtilization, calcCompany, groupBreakEven, sanitizeCompanyModel, utilizationCurve, whatIfOf, youEconomics, NEUTRAL_LEVERS, type CompanyModel,
} from './companyCost';
import { companyFlow, guessGuide } from './companyFlow';
import { firstHireGroup, hireProblem, rampShare, HIRE_COST_ID, HIRE_GROUP_ID, type CompanyHire } from './companyHire';
import { companyHireResult, hireMonths, HIRE_MONTHS } from './companyHireResult';
import { chooseScenario, companyScenarios, SCENARIO_KEYS } from './companyScenarios';
import { companyRanges } from './companyRanges';
import { buildModelFromAnswers, QUICK_DEFAULTS } from './companySetup';

const HIRE: CompanyHire = { active: true, year: 2027, groupId: 'kons', count: 2, fromMonth: 4, rampMonths: 3, onceEach: 100_000 };
const hired = (m: CompanyModel, x: Partial<CompanyHire> = {}): CompanyModel => sanitizeCompanyModel({ ...m, hire: { ...HIRE, ...x } });
const oneMore = (m: CompanyModel, id = 'kons'): CompanyModel => ({ ...m, groups: m.groups.map((g) => (g.id === id ? { ...g, count: g.count + 1 } : g)) });
const result = (m: CompanyModel) => companyHireResult(m, ctx)!;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const finite = (v: unknown): boolean => (typeof v === 'number' ? Number.isFinite(v) : v && typeof v === 'object' ? Object.values(v).every(finite) : true);
/** Outlay, its month, pay-back and the change in the operating result, in whole kr. */
const figures = (m: CompanyModel) => {
  const r = result(m);
  return [Math.round(r.outlay?.amount ?? 0), r.outlay?.month, r.payBack && `${r.payBack.year}-${r.payBack.month}`, Math.round(r.change)];
};

describe('a new hire: the figures of the approved plan', () => {
  it('two consultants from April: 522 962 kr in July, earned back in January 2028, and nearly the same operating result', () => {
    const m = hired(example());
    const r = result(m);
    expect(figures(m)).toEqual([522962, 7, '2028-1', -949]);
    expect(r.payBack?.after).toBe(10);
    expect(Math.round(r.ebitWithout)).toBe(8272922);
    expect(Math.round(r.ebit)).toBe(8271973);
    expect(Math.round(r.nextYear)).toBe(1109909);
    expect(r.months.slice(0, 4).map((x) => x.share)).toEqual([0, 1 / 3, 2 / 3, 1]);
  });
  it.each<[string, CompanyModel, unknown[]]>([
    ['from January', hired(example(), { fromMonth: 1 }), [465895, 2, '2027-9', 275130]],
    ['from October', hired(example(), { fromMonth: 10 }), [465952, 12, '2028-5', -376634]],
    ['with the largest client gone from March', hired(example(LOSS)), [582763, 7, '2028-1', -49286]],
    ['seniors with fixed pay', hired(example(), { groupId: 'prov' }), [590328, 7, '2028-1', -49482]],
    ['seniors on 47 % commission', hired(example({}, commission), { groupId: 'prov' }), [212000, 4, '2027-8', 348839]],
    ['no start-up time', hired(example(), { rampMonths: 0 }), [67166, 4, '2027-5', 482429]],
  ])('%s', (_, m, expected) => expect(figures(m)).toEqual(expected));
  it('the bank: August goes from 2 859 377 to 2 236 097 kr', () => {
    const c = companyCash(hired(example()), ctx);
    expect(companyCash(example(), ctx).lowest).toEqual({ month: 8, balance: 2859377 });
    expect(c.lowest.month).toBe(8);
    expect(Math.abs(c.lowest.balance - 2236097)).toBeLessThanOrEqual(1);
    expect(c.goal / 1e6).toBeCloseTo(4.8, 1);
    expect(c.missing / 1e6).toBeCloseTo(2.5, 1);
    expect(Math.abs(companyCash(hired(example(LOSS)), ctx).lowest.balance - -2524852)).toBeLessThanOrEqual(1);
  });
});

/** Every combination that matters, by name. */
const MODELS: [string, CompanyModel][] = [
  ...SCENARIO_KEYS.map((k): [string, CompanyModel] => [`scenario ${k}`, chooseScenario(example(LOSS), k)]),
  ['all levers', example({ levers: { utilizationPp: 12, ratePct: -9, salaryPct: 14, realizationPp: -11 } })],
  ['levers and the loss', example({ ...LOSS, levers: { utilizationPp: -20, ratePct: 5, salaryPct: 3, realizationPp: 2 } })],
  ['the whole year lost', example({ clientLoss: { active: true, sharePct: 100, months: 12, fromMonth: 1 } })],
  ['commission', example({}, commission)],
  ['commission that covers all', example(LOSS, { ...commission, commissionCovers: 'all' })],
  ['commission above the pension cap', example({}, { ...commission, commissionPct: 100, hourlyRate: 3000 })],
  ['parental leave', example({ leave: { count: 2, fullPay: true } })],
  ['resale and finance cost', example({ resale: { cost: 4e6, markupPct: 10 }, depreciation: 3e5, financeNet: 2e5 })],
];
const HIRES: [string, Partial<CompanyHire>][] = [
  ['two from April', {}], ['January', { fromMonth: 1 }], ['December', { fromMonth: 12 }], ['December without start-up', { fromMonth: 12, rampMonths: 0 }],
  ['12 months of start-up', { rampMonths: 12 }], ['0 kr', { onceEach: 0 }], ['half a senior', { groupId: 'prov', count: 0.5 }], ['a senior team', { groupId: 'prov', count: 7, fromMonth: 7 }],
];

describe('a new hire: one calculation', () => {
  it.each(MODELS)('the months of the year add up to what the hire changes in calcCompany: %s', (_, model) => {
    for (const [, x] of HIRES) {
      const m = hired(model, x);
      const [now, without] = [calcCompany(m, ctx), calcCompany(m, ctx, { ...whatIfOf(m), hire: undefined })];
      const year = hireMonths(m, ctx)!.filter((r) => r.year === 2027);
      expect(year).toHaveLength(13 - m.hire!.fromMonth);
      expect(sum(year.map((r) => r.net))).toBeCloseTo(now.preBonus - without.preBonus, 2);
      expect(sum(year.map((r) => r.invoiced))).toBeCloseTo(now.revenue - without.revenue, 2);
      expect(sum(year.map((r) => r.people))).toBeCloseTo(now.peopleCost - without.peopleCost, 2);
      expect(sum(year.map((r) => r.other + r.once))).toBeCloseTo(now.linesTotal - without.linesTotal, 2);
      expect(finite([companyHireResult(m, ctx), companyCash(m, ctx), utilizationCurve(m, ctx), now])).toBe(true);
      // The money flow still splits all of the revenue.
      const flow = companyFlow(m, ctx, now);
      if (!flow.loss) expect(sum(Object.values(flow.byRecipient))).toBeCloseTo(now.revenue, 2);
    }
  });

  it('one from January with no start-up time and 0 kr is one more in the group', () => {
    for (const [, model] of MODELS) {
      for (const groupId of ['kons', 'prov']) {
        const a = calcCompany(hired(model, { groupId, count: 1, fromMonth: 1, rampMonths: 0, onceEach: 0 }), ctx);
        const b = calcCompany(oneMore(model, groupId), ctx);
        for (const k of ['revenue', 'peopleCost', 'linesTotal', 'heads', 'deliveryFte', 'preBonus', 'bonus', 'ebit', 'tax', 'kept', 'meanUtilizationPct'] as const) expect(a[k]).toBeCloseTo(b[k], 3);
        expect(a.you.realCost).toBeCloseTo(b.you.realCost, 3);
      }
    }
  });

  it('in the bank it is one more in the group too, less what one more was owed for the year before', () => {
    const [a, b] = [hired(example(), { count: 1, fromMonth: 1, rampMonths: 0, onceEach: 0 }), oneMore(example())].map((m) => companyCash(m, ctx).months);
    // The same work, pay and costs in every month, to the krone. (December's other costs take the rounding rest of the year.)
    for (const k of ['invoiced', 'otherCosts', 'salary'] as const) a.slice(0, 11).forEach((m, i) => expect(Math.abs(m[k] - b[i][k])).toBeLessThanOrEqual(1));
    // One more in the group was there last year as well, so June has holiday pay for that year: 29 543 kr. Its
    // employer tax (14.1 %, 4 166 kr) is due in July. From August the changes are the same.
    expect(b[5].holiday - a[5].holiday).toBe(29543);
    expect(b[6].employerTax - a[6].employerTax).toBe(4166);
    for (let i = 7; i < 12; i++) expect(Math.abs(a[i].change - b[i].change)).toBeLessThanOrEqual(8);
  });

  it('off, for another year, with 0 people, or without its group changes nothing', () => {
    for (const [, model] of MODELS) {
      const all = (m: CompanyModel) => [calcCompany(m, ctx), companyCash(m, ctx), utilizationCurve(m, ctx), breakEvenUtilization(m, ctx), companyFlow(m, ctx, calcCompany(m, ctx))];
      const plain = all(model);
      for (const x of [{ active: false }, { year: 2026 }, { count: 0 }, { groupId: 'gone' }, { groupId: 'stab' }]) {
        const m = hired(model, x);
        expect(all(m)).toEqual(plain);
        expect(companyHireResult(m, ctx)).toBeNull();
      }
    }
  }, 30_000); // every model five times: over 5 s on a slow CI runner

  it('stays out of the baseline, the scenario list and the guess guide, and saving the levers keeps it', () => {
    const m = hired(example({ levers: { ...NEUTRAL_LEVERS, ratePct: 5 } }));
    const plain = { ...m, hire: undefined };
    expect(calcCompany(m, ctx, NEUTRAL_LEVERS)).toEqual(calcCompany(plain, ctx, NEUTRAL_LEVERS));
    expect(companyScenarios(m, ctx)).toEqual(companyScenarios(plain, ctx));
    expect(guessGuide(m, ctx)).toEqual(guessGuide(plain, ctx));
    expect(groupBreakEven(m, ctx, 'kons')).toEqual(groupBreakEven(plain, ctx, 'kons'));
    const saved = applyLevers(m);
    expect(saved.hire).toEqual(m.hire);
    expect(calcCompany(saved, ctx).ebit).toBeCloseTo(calcCompany(m, ctx).ebit, 3);
  });

  it('has its own rows in the result', () => {
    const r = calcCompany(hired(example()), ctx);
    expect(r.groups.at(-1)).toMatchObject({ id: HIRE_GROUP_ID, name: 'kons', count: 1.5, avgGross: 820_000 });
    expect(r.lines.at(-1)).toMatchObject({ id: HIRE_COST_ID, total: 200_000 });
    expect(calcCompany(hired(example(), { onceEach: 0 }), ctx).lines).toHaveLength(7);
  });

  it('the "now" dot lies on the curve, and the result is 0 at the break-even', () => {
    for (const [, model] of MODELS) {
      const m = hired(model);
      const r = calcCompany(m, ctx);
      const curve = utilizationCurve(m, ctx);
      const [a, b] = [curve.findLast((p) => p.utilizationPct <= r.meanUtilizationPct), curve.find((p) => p.utilizationPct >= r.meanUtilizationPct)];
      if (a && b && r.meanUtilizationPct >= 50) {
        const t = b.utilizationPct > a.utilizationPct ? (r.meanUtilizationPct - a.utilizationPct) / (b.utilizationPct - a.utilizationPct) : 0;
        // The levers move the groups together, so only a clamped group gives a small bend.
        expect(Math.abs(a.ebit + t * (b.ebit - a.ebit) - r.ebit)).toBeLessThan(20_000);
      }
      const even = breakEvenUtilization(m, ctx);
      if (even?.shiftPp != null && even.shiftPp > -100) expect(calcCompany(m, ctx, { ...whatIfOf(m), utilizationPp: even.shiftPp }).preBonus).toBeCloseTo(0, 0);
    }
  });

  it('the top card and the ranges follow it', () => {
    const m = hired(buildModelFromAnswers(QUICK_DEFAULTS, example()), { groupId: 'kons' });
    const flagged = { ...m, quick: { ...m.quick!, uncertain: ['typicalBillablePct' as const] } };
    const y = youEconomics(m, ctx, calcCompany(m, ctx));
    expect(y.keep).not.toBe(youEconomics(m, ctx, calcCompany(m, ctx, NEUTRAL_LEVERS)).keep);
    expect(companyRanges(flagged, ctx)?.keep.mid).toBeCloseTo(y.keep, 3);
  });
});

describe('a new hire: the pay-back', () => {
  it('50 000 kr more per person is 100 000 kr more for two', () => {
    const [a, b] = [100_000, 150_000].map((onceEach) => result(hired(example(), { onceEach })).outlay!.amount);
    expect(b - a).toBeCloseTo(100_000, 6);
  });
  it('never in 36 months, when they cost more than they bring in', () => {
    const m = hired(example());
    const r = result({ ...m, groups: m.groups.map((g) => (g.id === 'kons' ? { ...g, hourlyRate: 700 } : g)) });
    expect(r.payBack).toBeNull();
    expect(r.months).toHaveLength(HIRE_MONTHS);
    expect(r.outlay).toMatchObject({ year: 2030, month: 3 });
  });
  it('nothing paid out, when they pay for themselves from the first month', () => {
    const r = result(hired(example({}, commission), { groupId: 'prov', rampMonths: 0, onceEach: 0 }));
    expect(r.outlay).toBeNull();
    expect(r.payBack).toEqual({ year: 2027, month: 4, after: 1 });
  });
  it('the start-up is an even rise', () => {
    expect([0, 1, 2, 3, 4].map((k) => rampShare({ rampMonths: 4 }, k))).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(rampShare({ rampMonths: 0 }, 0)).toBe(1);
  });
});

describe('a new hire: what is stored', () => {
  it('is nothing on an older model, and is repaired', () => {
    expect(sanitizeCompanyModel(example())).not.toHaveProperty('hire');
    expect(sanitizeCompanyModel({ ...example(), hire: 'x' })).not.toHaveProperty('hire');
    expect(sanitizeCompanyModel({ ...example(), hire: { ...HIRE, count: '2', fromMonth: 14, rampMonths: 2.6, onceEach: -5 } }).hire)
      .toEqual({ ...HIRE, fromMonth: 12, rampMonths: 3, onceEach: 0 });
  });
  it('is never on with a value that had to be guessed', () => {
    for (const k of ['year', 'groupId', 'count', 'fromMonth', 'rampMonths', 'onceEach']) {
      expect(sanitizeCompanyModel({ ...example(), hire: { ...HIRE, [k]: undefined } }).hire?.active).toBe(false);
    }
  });
  it('says why it does not count: another year, or no such delivery group', () => {
    const { groups } = example();
    expect(hireProblem(HIRE, groups, 2027)).toBeNull();
    expect(hireProblem(HIRE, groups, 2028)).toBe('year');
    expect(hireProblem({ ...HIRE, groupId: 'stab' }, groups, 2027)).toBe('group');
    expect(hireProblem({ ...HIRE, active: false }, [], 2028)).toBeNull();
    expect(firstHireGroup(example())).toBe('kons');
    expect(firstHireGroup({ groups: groups.filter((g) => g.kind === 'support'), selfGroupId: null })).toBeNull();
  });
  it('the quick setup turns it off', () => {
    expect(buildModelFromAnswers(QUICK_DEFAULTS, hired(example())).hire).toEqual({ ...HIRE, active: false });
  });
});
