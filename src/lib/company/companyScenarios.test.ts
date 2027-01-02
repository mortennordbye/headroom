import { describe, it, expect } from 'vitest';
import {
  applyLevers, breakEvenUtilization, calcCompany, sanitizeCompanyModel, utilizationCurve, youEconomics,
  DEFAULT_COMPANY_MODEL, NEUTRAL_LEVERS,
  type CompanyContext, type CompanyGroup, type CompanyModel,
} from './companyCost';
import { DEFAULT_CLIENT_LOSS, hoursKept, monthHourShares, type CompanyClientLoss } from './companyClientLoss';
import { activeScenario, chooseScenario, companyScenarios, SCENARIO_KEYS, SCENARIO_LEVERS } from './companyScenarios';
import { buildModelFromAnswers, QUICK_DEFAULTS } from './companySetup';
import { companyRanges } from './companyRanges';
import { DEFAULT_EMPLOYER_COST_CONFIG } from '../employerCost';
import { weekdayHolidays, weekdaysInYear } from '../norwegianCalendar';

// The made-up example company of the approved plan, year 2027.
const ctx: CompanyContext = {
  year: 2027, hoursPerDay: 7.5, ownGross: 795_000, otpPct: 5,
  costConfig: DEFAULT_EMPLOYER_COST_CONFIG, holidayPayInSalary: true, otpCap: true,
};
const group = (id: string, kind: CompanyGroup['kind'], count: number, avgGross: number, billablePct: number, hourlyRate: number, x: Partial<CompanyGroup> = {}): CompanyGroup =>
  ({ id, name: id, kind, count, avgGross, billablePct, hourlyRate, realizationPct: 95, ...x });
const example = (senior: Partial<CompanyGroup> = {}, patch: Partial<CompanyModel> = {}): CompanyModel => ({
  ...structuredClone(DEFAULT_COMPANY_MODEL),
  groups: [
    group('kons', 'delivery', 30, 820_000, 84, 1300),
    group('prov', 'delivery', 6, 950_000, 80, 1500, senior),
    group('tl', 'delivery', 4, 950_000, 60, 1450),
    group('led', 'support', 3, 1_200_000, 10, 1600),
    group('stab', 'support', 2, 700_000, 0, 0),
  ],
  costs: DEFAULT_COMPANY_MODEL.costs.map((c) => (c.id === 'office' ? { ...c, amount: 2_900_000 } : c.id === 'services' ? { ...c, amount: 1_300_000 } : c)),
  payoutPct: 50,
  ...patch,
});
const loss = (x: Partial<CompanyClientLoss> = {}): Partial<CompanyModel> => ({ clientLoss: { active: true, sharePct: 20, months: 4, fromMonth: 3, ...x } });
const ebit = (m: CompanyModel) => calcCompany(m, ctx).ebit;

describe('scenarios: the figures of the approved plan', () => {
  it('each choice gives the operating result and the difference of the picture', () => {
    const rows = companyScenarios(example(), ctx);
    expect(rows.map((r) => r.key)).toEqual(['baseline', 'quietMarket', 'costlierPeople', 'goodYear', 'clientLoss']);
    const mill = (v: number) => (v / 1e6).toFixed(1);
    expect(rows.map((r) => mill(r.ebit))).toEqual(['8.3', '0.6', '7.0', '11.8', '4.5']);
    expect(rows.map((r) => mill(r.change))).toEqual(['0.0', '-7.6', '-1.3', '3.5', '-3.8']);
    expect(Math.round(rows[0].ebit)).toBe(8_272_922);
    expect(rows.filter((r) => r.active).map((r) => r.key)).toEqual(['baseline']);
  });

  it('the largest client gone: 4 472 928 kr, 75 % billable, 7,3 % margin and 1 058 kr/h', () => {
    const m = chooseScenario(example(), 'clientLoss');
    const r = calcCompany(m, ctx);
    const base = calcCompany(m, ctx, NEUTRAL_LEVERS);
    expect(Math.round(r.ebit)).toBe(4_472_928);
    expect(Math.round(base.ebit - r.ebit)).toBe(3_799_994);
    expect([Math.round(base.meanUtilizationPct), Math.round(r.meanUtilizationPct)]).toEqual([81, 75]);
    expect(r.marginPct.toFixed(1)).toBe('7.3');
    expect((base.marginPct - r.marginPct).toFixed(1)).toBe('5.2');
    expect(Math.round(r.you.breakEvenRate)).toBe(1058);
    expect(Math.round(r.you.breakEvenRate - base.you.breakEvenRate)).toBe(76);
  });
});

describe('the client loss', () => {
  it('weighs each month by its working days, with the holiday in July, August and December', () => {
    const w = monthHourShares(2027, 25);
    const days = weekdaysInYear(2027) - weekdayHolidays(2027) - 25;
    // The plan's calendar: 20 working days in January, 7 left in July.
    expect(w.map((x) => Math.round(x * days))).toEqual([20, 20, 20, 22, 19, 22, 7, 17, 22, 21, 22, 18]);
    expect(w.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
    expect(ebit(example({}, loss({ months: 1, fromMonth: 7 })))).toBeGreaterThan(ebit(example({}, loss({ months: 1, fromMonth: 6 }))));
    for (const days of [0, 60, 366]) expect(monthHourShares(2026, days).every((x) => Number.isFinite(x) && x >= 0)).toBe(true);
  });

  it('0 months or 0 % changes nothing; months after December are outside the year; all hours gone bills nothing', () => {
    for (const x of [{ months: 0 }, { sharePct: 0 }]) expect(calcCompany(example({}, loss(x)), ctx)).toEqual(calcCompany(example(), ctx));
    const kept = (x: Partial<CompanyClientLoss>) => hoursKept({ ...DEFAULT_CLIENT_LOSS, ...x }, 2027, 25);
    expect(kept({ fromMonth: 11, months: 9 })).toBe(kept({ fromMonth: 11, months: 2 }));
    const none = example({}, loss({ sharePct: 100, months: 12, fromMonth: 1 }));
    const r = calcCompany(none, ctx);
    expect(r.meanUtilizationPct).toBeCloseTo(0, 9);
    expect(r.groups.find((g) => g.id === 'led')!.revenue).toBeGreaterThan(0);
    expect(breakEvenUtilization(none, ctx)).toBeNull();
    const flat = (v: unknown): number[] => (typeof v === 'number' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(flat) : []);
    expect(flat([r, youEconomics(none, ctx, r), utilizationCurve(none, ctx)]).every(Number.isFinite)).toBe(true);
  });

  it('fixed pay goes on, and commission follows what is billed', () => {
    const cost = (m: CompanyModel, id: string) => calcCompany(m, ctx).groups.find((g) => g.id === id)!.costPerFte;
    const com = { payType: 'commission', commissionPct: 47, commissionCovers: 'pay' } as const;
    const kept = hoursKept(DEFAULT_CLIENT_LOSS, 2027, 25);
    expect(cost(example(com, loss()), 'kons')).toBe(cost(example(com), 'kons'));
    expect(cost(example(com, loss()), 'prov')).toBeCloseTo(cost(example(com), 'prov') * kept, 4);
    const fall = (x: Partial<CompanyGroup>) => ebit(example(x)) - ebit(example(x, loss()));
    expect(fall(com)).toBeLessThan(fall({}));
  });

  it('takes your own hours too, and leaves the calls with given levers alone', () => {
    const m = example({}, { ...loss(), self: { billablePct: 90 } });
    const kept = hoursKept(m.clientLoss!, 2027, 25);
    expect(calcCompany(m, ctx).you.billableHours).toBeCloseTo(calcCompany(m, ctx, NEUTRAL_LEVERS).you.billableHours * kept, 6);
    expect(calcCompany(m, ctx, NEUTRAL_LEVERS)).toEqual(calcCompany({ ...m, clientLoss: undefined }, ctx, NEUTRAL_LEVERS));
  });
});

describe('the choice', () => {
  it('is read from the model: a moved lever leaves the ready ones, and the same levers mark it again', () => {
    for (const key of SCENARIO_KEYS) expect(activeScenario(chooseScenario(example(), key))).toBe(key);
    const quiet = chooseScenario(example(), 'quietMarket');
    expect(quiet.levers).toEqual(SCENARIO_LEVERS.quietMarket);
    expect(activeScenario({ ...quiet, levers: { ...quiet.levers, ratePct: -4 } })).toBeNull();
    // The client loss stays on when a lever moves, and its row then is the result as it is now.
    const lost = chooseScenario(example(), 'clientLoss');
    const moved = { ...lost, levers: { ...lost.levers, ratePct: 5 } };
    expect(activeScenario(moved)).toBe('clientLoss');
    expect(companyScenarios(moved, ctx).find((r) => r.active)!.ebit).toBe(ebit(moved));
  });

  it('keeps the groups, and the loss fields when another one is chosen', () => {
    const lost = chooseScenario(example({}, loss({ active: false, sharePct: 35 })), 'clientLoss');
    expect(lost.clientLoss).toEqual({ active: true, sharePct: 35, months: 4, fromMonth: 3 });
    const base = chooseScenario(lost, 'baseline');
    expect(base.clientLoss).toEqual({ active: false, sharePct: 35, months: 4, fromMonth: 3 });
    expect(base.groups).toEqual(example().groups);
    expect(ebit(base)).toBe(ebit(example()));
    expect('clientLoss' in chooseScenario(example(), 'goodYear')).toBe(false);
  });

  it('saving as the baseline writes the levers and never the loss', () => {
    const m = { ...example({}, loss()), levers: { ...NEUTRAL_LEVERS, ratePct: 5, utilizationPp: -3 } };
    const saved = applyLevers(m);
    expect(saved.groups[0]).toMatchObject({ billablePct: 81, hourlyRate: 1365 });
    expect(saved.clientLoss).toEqual(m.clientLoss);
    expect(ebit(saved)).toBeCloseTo(ebit(m), 4);
  });

  it('the quick setup turns it off, and the ranges count it', () => {
    const quick = buildModelFromAnswers(QUICK_DEFAULTS, example({}, loss()), { uncertain: ['salary'] });
    expect(activeScenario(quick)).toBe('baseline');
    const on = { ...quick, ...loss() };
    const swing = (m: CompanyModel) => companyRanges(m, ctx)!.keep;
    expect(swing(on).mid).toBeLessThan(swing(quick).mid!);
    expect(swing(on).low!).toBeLessThan(swing(on).mid!);
  });
});

describe('break-even and the curve with a client loss', () => {
  it('the now-dot lies on the curve, and the result is 0 at the break-even', () => {
    const m = example({}, loss());
    const now = calcCompany(m, ctx);
    const curve = utilizationCurve(m, ctx);
    const i = curve.findIndex((p) => p.utilizationPct > now.meanUtilizationPct);
    const [a, b] = [curve[i - 1], curve[i]];
    const onLine = a.ebit + (b.ebit - a.ebit) * (now.meanUtilizationPct - a.utilizationPct) / (b.utilizationPct - a.utilizationPct);
    expect(Math.abs(onLine - now.ebit)).toBeLessThan(20_000);
    const base = calcCompany(m, ctx, NEUTRAL_LEVERS);
    const j = curve.findIndex((p) => p.utilizationPct > base.meanUtilizationPct);
    expect(base.ebit).toBeGreaterThanOrEqual(curve[j - 1].baselineEbit);
    expect(base.ebit).toBeLessThan(curve[j].baselineEbit);
    const be = breakEvenUtilization(m, ctx)!;
    expect(Math.round(be.utilizationPct!)).toBe(68);
    expect(calcCompany(m, ctx, { ...NEUTRAL_LEVERS, clientLoss: m.clientLoss, utilizationPp: be.shiftPp! }).preBonus).toBeCloseTo(0, 2);
    expect(curve.at(-1)!.utilizationPct).toBeLessThanOrEqual(95);
  });

  it('a maximum stays a maximum, and a loss can then lift the result', () => {
    const m = example({}, { ...loss(), selfGroupId: 'a', costs: [], resale: { cost: 5_000_000, markupPct: 12 },
      groups: [group('a', 'delivery', 5, 800_000, 80, 1500, { payType: 'commission', commissionPct: 80, commissionCovers: 'pay' })] });
    expect(calcCompany(m, ctx, NEUTRAL_LEVERS).ebit).toBeLessThan(0);
    expect(ebit(m)).toBeGreaterThan(0);
    const be = breakEvenUtilization(m, ctx)!;
    expect(be.utilizationPct).toBeNull();
    expect(be.maxUtilizationPct!).toBeCloseTo(breakEvenUtilization(m, ctx, NEUTRAL_LEVERS)!.maxUtilizationPct!, 4);
  });
});

describe('what is stored', () => {
  it('nothing on older models; bad values are repaired, and a guessed value is never on', () => {
    expect('clientLoss' in sanitizeCompanyModel(example())).toBe(false);
    expect('clientLoss' in sanitizeCompanyModel({ ...example(), clientLoss: 'x' })).toBe(false);
    const read = (clientLoss: unknown) => sanitizeCompanyModel({ ...example(), clientLoss }).clientLoss;
    expect(read({ active: true, sharePct: '35', months: 20, fromMonth: 0 })).toEqual({ active: true, sharePct: 35, months: 12, fromMonth: 1 });
    expect(read({ active: true, sharePct: null, months: 2.6, fromMonth: 5 })).toEqual({ active: false, sharePct: 20, months: 3, fromMonth: 5 });
    expect(read({ active: 'yes', sharePct: NaN, months: -4, fromMonth: 99 })).toEqual({ active: false, sharePct: 20, months: 0, fromMonth: 12 });
    const m = sanitizeCompanyModel(example({}, loss()));
    expect(sanitizeCompanyModel(JSON.parse(JSON.stringify(m)))).toEqual(m);
  });
});
