import { describe, it, expect } from 'vitest';
import {
  applyLevers, breakEvenUtilization, calcCompany, groupBreakEven, onCommission, quickReplacesHandEdits, sanitizeCompanyModel, shownCostParts, utilizationCurve, youEconomics,
  DEFAULT_COMPANY_MODEL, NEUTRAL_LEVERS,
  type CommissionCovers, type CompanyContext, type CompanyGroup, type CompanyModel, type CompanyResult,
} from './companyCost';
import { companyFlow, guessGuide } from './companyFlow';
import { answersFromModel } from './companyQuickFromModel';
import { calibrateToAccounts, fitModelToAccounts } from './companyCalibrate';
import { buildModelFromAnswers, QUICK_DEFAULTS } from './companySetup';
import { calcEmployerCost, DEFAULT_EMPLOYER_COST_CONFIG } from '../employerCost';
import type { CompanyAccounts } from './companyAccounts';

// The made-up example company of the approved plan, year 2027.
const ctx: CompanyContext = {
  year: 2027, hoursPerDay: 7.5, ownGross: 795_000, otpPct: 5,
  costConfig: DEFAULT_EMPLOYER_COST_CONFIG, holidayPayInSalary: true, otpCap: true,
};
const group = (g: Partial<CompanyGroup> & Pick<CompanyGroup, 'id' | 'kind' | 'count' | 'avgGross' | 'billablePct' | 'hourlyRate'>): CompanyGroup =>
  ({ name: g.id, realizationPct: 95, ...g });
const example = (pay: Partial<CompanyGroup> = {}, patch: Partial<CompanyModel> = {}): CompanyModel => ({
  ...structuredClone(DEFAULT_COMPANY_MODEL),
  groups: [
    group({ id: 'kons', kind: 'delivery', count: 30, avgGross: 820_000, billablePct: 84, hourlyRate: 1300 }),
    group({ id: 'prov', kind: 'delivery', count: 6, avgGross: 950_000, billablePct: 80, hourlyRate: 1500, ...pay }),
    group({ id: 'tl', kind: 'delivery', count: 4, avgGross: 950_000, billablePct: 60, hourlyRate: 1450 }),
    group({ id: 'led', kind: 'support', count: 3, avgGross: 1_200_000, billablePct: 10, hourlyRate: 1600 }),
    group({ id: 'stab', kind: 'support', count: 2, avgGross: 700_000, billablePct: 0, hourlyRate: 0 }),
  ],
  costs: DEFAULT_COMPANY_MODEL.costs.map((c) => (c.id === 'office' ? { ...c, amount: 2_900_000 } : c.id === 'services' ? { ...c, amount: 1_300_000 } : c)),
  payoutPct: 50,
  ...patch,
});
const commission = (commissionPct: number, commissionCovers: CommissionCovers = 'pay'): Partial<CompanyGroup> =>
  ({ payType: 'commission', commissionPct, commissionCovers });
const of = (r: CompanyResult, id = 'prov') => r.groups.find((g) => g.id === id)!;
const rounded = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v as number)]));
const numbers = (v: unknown): number[] => (typeof v === 'number' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(numbers) : []);
/** Only the commission group, no other costs. */
const alone = (pay: Partial<CompanyGroup>): CompanyModel =>
  ({ ...example(pay), groups: example(pay).groups.filter((g) => g.id === 'prov'), selfGroupId: 'prov', costs: [] });

describe('commission: the figures of the approved plan', () => {
  it('fixed pay gives the plan\'s start', () => {
    expect(Math.round(calcCompany(example(), ctx).ebit)).toBe(8_272_922);
  });

  it('47 % of the billing as salary: every line to the krone', () => {
    const r = calcCompany(example(commission(47)), ctx);
    const g = of(r);
    expect(Math.round(g.revenuePerFte)).toBe(1_799_348);
    expect(rounded(g.costParts!)).toEqual({ gross: 845_693, holiday: 101_483, pension: 42_285, aga: 139_514, total: 1_128_975 });
    expect(Math.round(g.costPerFte)).toBe(1_128_975);
    expect(Math.round(g.avgGross)).toBe(845_693);
    // What is left is shown as the difference of the two rounded lines, so the lines on the page add up.
    expect(Math.round(g.revenuePerFte) - Math.round(g.costPerFte)).toBe(670_373);
    expect(Math.round(r.ebit)).toBe(8_446_307);
  });

  it('60 % for all salary costs: the whole cost is 60 % of the billing', () => {
    const r = calcCompany(example(commission(60, 'all')), ctx);
    const g = of(r);
    expect(Math.round(g.costPerFte)).toBe(1_079_609);
    expect(g.costPerFte).toBeCloseTo(g.revenuePerFte * 0.6, 6);
    expect(Math.round(g.avgGross)).toBe(808_714);
    // Holiday pay is its own line, at the whole rate, also when it is inside the %.
    expect(g.costParts!.holiday).toBeCloseTo(g.avgGross * 0.12, 6);
    expect(Math.round(r.ebit)).toBe(8_686_985);
  });
});

describe('commission: the cost', () => {
  it.each(['pay', 'all'] as const)('%s: the lines sum to the cost, and the cost is calcEmployerCost with the whole holiday-pay rate', (covers) => {
    for (const pct of [0, 1, 33, 47, 75, 99.5, 100]) {
      for (const rate of [900, 1500, 4000]) { // 4 000 kr/h puts the pay above 12G, where the pension stops
        const g = of(calcCompany(example({ ...commission(pct, covers), hourlyRate: rate }), ctx));
        const p = g.costParts!;
        expect(p.gross + p.holiday + p.pension + p.aga).toBeCloseTo(p.total, 6);
        const e = calcEmployerCost(g.avgGross, 5, { ...DEFAULT_EMPLOYER_COST_CONFIG, overheadAnnual: 0 }, false, 2027);
        expect(p.total).toBeCloseTo(e.totalEmployerCost, 6);
        expect(covers === 'pay' ? p.gross : p.total).toBeCloseTo(g.revenuePerFte * pct / 100, 5);
      }
    }
  });

  it('0 % costs nothing; 100 % of all costs keeps nothing', () => {
    expect(of(calcCompany(example(commission(0)), ctx)).costPerFte).toBe(0);
    expect(of(calcCompany(example(commission(0, 'all')), ctx)).costPerFte).toBe(0);
    const g = of(calcCompany(example(commission(100, 'all')), ctx));
    expect(g.revenuePerFte - g.costPerFte).toBeCloseTo(0, 6);
  });

  it('no billable hours: no pay and no cost, and every number is finite', () => {
    for (const covers of ['pay', 'all'] as const) {
      const m = example({ ...commission(47, covers), billablePct: 0 });
      const r = calcCompany(m, ctx);
      expect(of(r).costPerFte).toBe(0);
      expect(numbers([r, youEconomics(m, ctx, r), breakEvenUtilization(m, ctx), companyFlow(m, ctx, r)]).every(Number.isFinite)).toBe(true);
    }
  });

  it('a support group keeps its fixed pay', () => {
    const m = example();
    const led = { ...m, groups: m.groups.map((g) => (g.id === 'led' ? { ...g, ...commission(47) } : g)) };
    expect(onCommission(led.groups[3])).toBe(false);
    expect(calcCompany(led, ctx).ebit).toBe(calcCompany(m, ctx).ebit);
    expect(of(calcCompany(led, ctx), 'led').costParts).toBeUndefined();
  });

  it('back to fixed pay gives the old numbers', () => {
    const back = calcCompany(example({ ...commission(47), payType: 'fixed' }), ctx);
    expect(back.ebit).toBe(calcCompany(example(), ctx).ebit);
  });

  it('commission in your own group does not change your own pay', () => {
    const own = { selfGroupId: 'prov' };
    const fixed = calcCompany(example({}, own), ctx);
    const com = calcCompany(example(commission(47), own), ctx);
    expect(com.you.gross).toBe(795_000);
    expect(com.you.ownCost).toBe(fixed.you.ownCost);
    expect(com.you.billableHours).toBe(fixed.you.billableHours);
  });
});

describe('commission: every reader of a group\'s pay', () => {
  const m = example(commission(47), { leave: { count: 2, fullPay: true }, selfGroupId: 'prov' });
  const r = calcCompany(m, ctx);
  const pay = of(r).avgGross;

  it('total salary, and the cost lines in % of salary', () => {
    const others = r.groups.filter((g) => g.id !== 'prov').reduce((s, g) => s + g.avgGross * g.count, 0);
    expect(r.salaryTotal).toBeCloseTo(others + pay * (6 + 2), 4);
    expect(r.lines.find((l) => l.per === 'pctOfSalary')!.total).toBeCloseTo(r.salaryTotal * 0.007, 6);
  });

  it('parental leave uses the commission pay and its whole cost', () => {
    expect(r.leave.gross).toBe(pay);
    expect(r.leave.costPerFte).toBeCloseTo(of(r).costPerFte - r.leave.refundPerFte - r.leave.holidayRefundPerFte, 6);
  });

  it('the salary share of the company in the top card', () => {
    const del = r.groups.filter((g) => g.kind === 'delivery');
    const sum = (f: (g: typeof del[number]) => number) => del.reduce((s, g) => s + f(g) * g.count, 0);
    expect(youEconomics(m, ctx, r).companySalarySharePct).toBeCloseTo(sum((g) => g.avgGross) / sum((g) => g.revenuePerFte) * 100, 9);
  });

  it.each(['pay', 'all'] as const)('the money flow splits every krone (%s)', (covers) => {
    const x = { ...m, groups: m.groups.map((g) => (g.id === 'prov' ? { ...g, commissionCovers: covers } : g)) };
    const res = calcCompany(x, ctx);
    const f = companyFlow(x, ctx, res);
    expect(f.parts.reduce((s, p) => s + p.value, 0)).toBeCloseTo(res.revenue, 3);
  });

  it('the guess guide averages the commission pay, and its salary step moves fixed pay only', () => {
    const row = guessGuide(m, ctx).find((x) => x.key === 'salary')!;
    const base = calcCompany(m, ctx, NEUTRAL_LEVERS);
    expect(row.value).toBeCloseTo((30 * 820_000 + 6 * pay + 4 * 950_000) / 40, 6);
    expect(row.commission).toBe(true);
    const raised = { ...m, groups: m.groups.map((g) => (g.kind === 'delivery' ? { ...g, avgGross: g.avgGross + 10_000 } : g)) };
    expect(row.nudge!.ebitDelta).toBeCloseTo(calcCompany(raised, ctx, NEUTRAL_LEVERS).ebit - base.ebit, 6);
    // With no fixed pay to move there is no step; without commission the row is as before.
    expect(guessGuide(alone(commission(47)), ctx).find((x) => x.key === 'salary')!.nudge).toBeNull();
    expect(guessGuide(example(), ctx).find((x) => x.key === 'salary')).not.toHaveProperty('commission');
  });

  it('the quick setup\'s answers read the commission pay', () => {
    expect(answersFromModel(m, ctx).salaryLow).toBe(Math.round((30 * 820_000 + 6 * pay + 4 * 950_000) / 40 / 1000) * 1000);
  });
});

describe('commission: the levers', () => {
  const m = example(commission(47));
  const at = (l: Partial<typeof NEUTRAL_LEVERS>, x = m) => calcCompany(x, ctx, { ...NEUTRAL_LEVERS, ...l });
  const base = of(at({}));

  it('the pay lever does not move commission pay, only the fixed groups', () => {
    const up = at({ salaryPct: 10 });
    expect(of(up).costPerFte).toBe(base.costPerFte);
    expect(of(up, 'kons').avgGross).toBeCloseTo(902_000, 6);
  });

  it('the price lever moves the pay by the same %', () => {
    expect(of(at({ ratePct: 10 })).avgGross).toBeCloseTo(base.avgGross * 1.1, 6);
  });

  it('the utilization and realization levers move the pay with the billing', () => {
    expect(of(at({ utilizationPp: -8 })).avgGross).toBeCloseTo(base.avgGross * 72 / 80, 6);
    expect(of(at({ realizationPp: -5 })).avgGross).toBeCloseTo(base.avgGross * 90 / 95, 6);
  });

  it('saving the levers as the baseline does not change the results', () => {
    const moved = { ...m, levers: { utilizationPp: -8, ratePct: 5, salaryPct: 4, realizationPp: -2 } };
    const applied = applyLevers(moved);
    // The resting fixed salary is not in use, so the salary lever leaves it as it is stored.
    expect(applied.groups[1]).toMatchObject({ ...commission(47), avgGross: 950_000 });
    expect(applied.groups[0].avgGross).toBeCloseTo(820_000 * 1.04, 6);
    expect(calcCompany(applied, ctx).ebit).toBeCloseTo(calcCompany(moved, ctx).ebit, 4);
  });
});

describe('commission: break-even', () => {
  it('a company with fixed pay beside the commission keeps a break-even where the result is 0', () => {
    const m = example(commission(47));
    const be = breakEvenUtilization(m, ctx)!;
    expect(calcCompany(m, ctx, { ...NEUTRAL_LEVERS, utilizationPp: be.shiftPp! }).preBonus).toBeCloseTo(0, 2);
    expect(be.utilizationPct).toBeGreaterThan(0);
    expect(be.maxUtilizationPct).toBeUndefined();
  });

  it('commission that loses money on each hour has no solution, also with a cost line to earn back', () => {
    for (const pct of [76, 90, 100]) {
      const m = alone(commission(pct));
      const g = of(calcCompany(m, ctx));
      expect(g.costPerFte).toBeGreaterThan(g.revenuePerFte);
      expect(breakEvenUtilization({ ...m, costs: example().costs }, ctx)).toBeNull();
    }
    const g = of(calcCompany(example(commission(74)), ctx));
    expect(g.costPerFte).toBeLessThan(g.revenuePerFte);
  });

  it('all of the billing to the staff never earns back a cost line', () => {
    expect(breakEvenUtilization({ ...alone(commission(100, 'all')), costs: example().costs }, ctx)).toBeNull();
  });

  it('finds the point in the middle when the result rises and then falls', () => {
    // One fixed group that reaches 100 % early, and a commission group that loses money on every hour after that.
    const m: CompanyModel = {
      ...example(), costs: [], levers: { ...NEUTRAL_LEVERS },
      groups: [
        group({ id: 'a', kind: 'delivery', count: 1, avgGross: 900_000, billablePct: 95, hourlyRate: 1200 }),
        group({ id: 'b', kind: 'delivery', count: 4, avgGross: 0, billablePct: 20, hourlyRate: 1500, ...commission(100) }),
      ],
      selfGroupId: 'a',
    };
    const at = (s: number) => calcCompany(m, ctx, { ...NEUTRAL_LEVERS, utilizationPp: s }).preBonus;
    const be = breakEvenUtilization(m, ctx)!;
    expect(at(100)).toBeLessThan(0);
    expect(at(be.shiftPp!)).toBeCloseTo(0, 2);
    expect(at(be.shiftPp! - 1)).toBeLessThan(0);
    // The profit ends again further up.
    expect(be.maxUtilizationPct).toBeGreaterThan(be.utilizationPct!);
    expect(utilizationCurve(m, ctx).flatMap(numbers).every(Number.isFinite)).toBe(true);
  });

  // Resale gives a fixed profit, and the commission loses money on every hour: profit at low utilization only.
  const resale = (pay: Partial<CompanyGroup> = {}, patch: Partial<CompanyModel> = {}): CompanyModel => ({
    ...example(), costs: [], levers: { ...NEUTRAL_LEVERS }, resale: { cost: 5_000_000, markupPct: 12 }, selfGroupId: 'a',
    groups: [group({ id: 'a', kind: 'delivery', count: 5, avgGross: 800_000, billablePct: 80, hourlyRate: 1500, ...commission(80), ...pay })],
    ...patch,
  });
  const profitAt = (m: CompanyModel, utilizationPct: number) =>
    calcCompany(m, ctx, { ...NEUTRAL_LEVERS, utilizationPp: utilizationPct - m.groups[0].billablePct }).preBonus;

  it('a result that falls with utilization gives a maximum, from both sides of it', () => {
    for (const billablePct of [40, 76, 80, 95]) {
      const m = resale({ billablePct });
      const be = breakEvenUtilization(m, ctx)!;
      expect(be).toMatchObject({ utilizationPct: null, shiftPp: null });
      expect(be.maxUtilizationPct!).toBeGreaterThan(76);
      expect(be.maxUtilizationPct!).toBeLessThan(80);
      expect(profitAt(m, be.maxUtilizationPct! - 0.1)).toBeGreaterThan(0);
      expect(profitAt(m, be.maxUtilizationPct! + 0.1)).toBeLessThan(0);
      expect(be.severalRanges).toBeUndefined();
    }
  });

  it('with several profit ranges it gives the one the company is in, or the nearest one', () => {
    // Above 12G the pension stops, and 86 % then earns on the hours it lost on before: profit, loss, profit.
    const m = (billablePct: number) => resale({ hourlyRate: 6000, realizationPct: 100, billablePct, commissionPct: 76.5 }, { resale: { cost: 2_000_000, markupPct: 5 } });
    const low = breakEvenUtilization(m(3), ctx)!;
    const high = breakEvenUtilization(m(95), ctx)!;
    expect(low).toMatchObject({ utilizationPct: null, severalRanges: true });
    expect(high.severalRanges).toBe(true);
    expect(high.maxUtilizationPct).toBeUndefined();
    expect(high.utilizationPct!).toBeGreaterThan(low.maxUtilizationPct!);
    const [a, b] = [low.maxUtilizationPct!, high.utilizationPct!];
    expect(profitAt(m(95), (a + b) / 2)).toBeLessThan(0);
    expect(breakEvenUtilization(m(a + (b - a) * 0.2), ctx)!.maxUtilizationPct).toBeCloseTo(a, 4);
    expect(breakEvenUtilization(m(a + (b - a) * 0.8), ctx)!.utilizationPct).toBeCloseTo(b, 4);
  });

  it('the nearest range is measured on the mean billable share, not on the lever', () => {
    // A big group already at 100 % stops the mean from following the lever upwards.
    const pay = { ...commission(76.5), hourlyRate: 6000, realizationPct: 100 };
    const m = (billablePct: number): CompanyModel => ({
      ...resale({ ...pay, billablePct, count: 1 }), resale: { cost: 5_000_000, markupPct: 0.5 },
      groups: [
        group({ id: 'a', kind: 'delivery', count: 1, avgGross: 0, billablePct, ...pay }),
        group({ id: 'b', kind: 'delivery', count: 4, avgGross: 0, billablePct: 100, hourlyRate: 0 }),
      ],
    });
    let checked = 0;
    for (let share = 10; share <= 40; share += 2) {
      const mean = calcCompany(m(share), ctx).meanUtilizationPct;
      const be = breakEvenUtilization(m(share), ctx)!;
      if (!be.severalRanges || calcCompany(m(share), ctx).preBonus >= 0) continue;
      checked++;
      const at = (x: number) => calcCompany(m(share), ctx, { ...NEUTRAL_LEVERS, utilizationPp: x });
      const edges: number[] = [];
      for (let x = -40; x < 40; x += 0.2) if ((at(x).preBonus >= 0) !== (at(x + 0.2).preBonus >= 0)) edges.push(at(x).meanUtilizationPct);
      const away = (v: number) => Math.abs(v - mean);
      const named = Math.min(...[be.utilizationPct, be.maxUtilizationPct].filter((v) => v != null).map(away));
      expect(named).toBeLessThan(Math.min(...edges.map(away)) + 0.21);
    }
    expect(checked).toBeGreaterThan(3);
  });

  it('the group alone: no solution when each hour loses, a solution when the pay passes 12G', () => {
    const loss = example(commission(80));
    expect(groupBreakEven(loss, ctx, 'prov')).toBeNull();
    // The company around it still has one.
    expect(breakEvenUtilization(loss, ctx)).not.toBeNull();
    const high = example({ ...commission(76), hourlyRate: 3000, realizationPct: 100, billablePct: 60 });
    const g = of(calcCompany(high, ctx));
    expect(g.costPerFte).toBeGreaterThan(g.revenuePerFte);
    expect(groupBreakEven(high, ctx, 'prov')!.utilizationPct).toBeCloseTo(69, 0);
    expect(groupBreakEven(high, ctx, 'nope')).toBeNull();
  });
});

describe('commission: the shown lines', () => {
  it('add up to the shown cost, and the approved picture stays to the krone', () => {
    const shown = shownCostParts(of(calcCompany(example(commission(47)), ctx)).costParts!);
    expect(shown).toEqual({ gross: 845_693, holiday: 101_483, pension: 42_285, aga: 139_514, total: 1_128_975 });
    for (const covers of ['pay', 'all'] as const) {
      for (const payrollTaxPct of [14.1, 0]) {
        for (let hourlyRate = 1000; hourlyRate < 3000; hourlyRate += 37) {
          const p = of(calcCompany(example({ ...commission(47, covers), hourlyRate }), { ...ctx, costConfig: { ...ctx.costConfig, payrollTaxPct } })).costParts!;
          const s = shownCostParts(p);
          expect(s.gross + s.holiday + s.pension + s.aga).toBe(s.total);
          expect(s.total).toBe(Math.round(p.total));
          for (const k of ['gross', 'holiday', 'pension', 'aga'] as const) expect(Math.abs(s[k] - p[k])).toBeLessThan(2.01);
          if (payrollTaxPct === 0) expect(s.aga).toBe(0);
        }
      }
    }
  });
});

describe('commission: saved models and the quick setup', () => {
  it('keeps the fields when they are given, and adds none to an older model', () => {
    const g = (raw: object) => sanitizeCompanyModel({ groups: [{ id: 'a', kind: 'delivery', avgGross: 1, ...raw }] }).groups[0];
    expect(g(commission(47, 'all'))).toMatchObject(commission(47, 'all'));
    expect(g({ payType: 'commission', commissionPct: '150' })).toMatchObject({ payType: 'commission', commissionPct: 100 });
    expect(g({ payType: 'fixed', commissionPct: -3, commissionCovers: 'nope' })).toEqual(expect.objectContaining({ payType: 'fixed', commissionPct: 0 }));
    for (const raw of [{}, { payType: 'other' }, { payType: 'commission' }, { payType: 'commission', commissionPct: 'x' }]) {
      expect(Object.keys(g(raw))).toEqual(['id', 'name', 'kind', 'count', 'avgGross', 'billablePct', 'hourlyRate', 'realizationPct']);
    }
  });

  it('a rebuild from the quick setup, and the fit to the accounts, must ask before commission is replaced', () => {
    const built = buildModelFromAnswers(QUICK_DEFAULTS, structuredClone(DEFAULT_COMPANY_MODEL));
    const accounts: CompanyAccounts = {
      orgnr: '100000008', name: 'Eksempel AS', year: 2026, type: 'SELSKAP', currency: 'NOK', revenue: 80_000_000, operatingResult: 5_000_000,
    } as CompanyAccounts;
    expect(fitModelToAccounts(built, ctx, accounts)).not.toMatchObject({ reason: 'handEdited' });
    // A saved model that carries commission but says it was not edited by hand.
    const m = sanitizeCompanyModel({ ...built, groups: built.groups.map((g) => (g.id === 'kons' ? { ...g, ...commission(47) } : g)) });
    expect(quickReplacesHandEdits(m)).toBe(true);
    expect(fitModelToAccounts(m, ctx, accounts)).toMatchObject({ ok: false, reason: 'handEdited' });
    expect(calibrateToAccounts(m, ctx, accounts)).toMatchObject({ ok: false, reason: 'handEdited' });
    // Before any quick setup the groups differ from the example, so it asks too.
    expect(quickReplacesHandEdits(example(commission(47)))).toBe(true);
    expect(buildModelFromAnswers(QUICK_DEFAULTS, m).groups.some(onCommission)).toBe(false);
  });
});
