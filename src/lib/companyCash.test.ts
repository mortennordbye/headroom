import { describe, it, expect } from 'vitest';
import { cashDueDates, companyCash, openingOfOtherYear, type CashMonth } from './companyCash';
import { sanitizeCashFields } from './companyCashFields';
import {
  calcCompany, personCostParts, sanitizeCompanyModel, whatIfOf, DEFAULT_COMPANY_MODEL, NEUTRAL_LEVERS,
  type CompanyContext, type CompanyGroup, type CompanyModel,
} from './companyCost';
import { DEFAULT_EMPLOYER_COST_CONFIG } from './employerCost';

// The made-up example company of the approved plan, year 2027.
const ctx: CompanyContext = {
  year: 2027, hoursPerDay: 7.5, ownGross: 795_000, otpPct: 5,
  costConfig: DEFAULT_EMPLOYER_COST_CONFIG, holidayPayInSalary: true, otpCap: true,
};
const group = (id: string, kind: CompanyGroup['kind'], count: number, avgGross: number, billablePct: number, hourlyRate: number, x: Partial<CompanyGroup> = {}): CompanyGroup =>
  ({ id, name: id, kind, count, avgGross, billablePct, hourlyRate, realizationPct: 95, ...x });
const example = (patch: Partial<CompanyModel> = {}, senior: Partial<CompanyGroup> = {}): CompanyModel => sanitizeCompanyModel({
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
  cash: { opening: 6_000_000, openingYear: 2027 },
  ...patch,
});
const LOSS = { clientLoss: { active: true, sharePct: 20, months: 4, fromMonth: 3 } };
const commission: Partial<CompanyGroup> = { payType: 'commission', commissionPct: 47, commissionCovers: 'pay' };
/** The holiday pay on the bonus, which is paid with the rest of it. */
const calcBonusHoliday = (m: CompanyModel) => calcCompany(m, ctx).bonus / 1.12 / 1.141 * 0.12;
const total = (rows: CashMonth[], k: keyof CashMonth) => rows.reduce((s, r) => s + r[k], 0);
const col = (rows: CashMonth[], k: keyof CashMonth) => rows.map((r) => r[k]);

describe('companyCash: the figures of the approved plan', () => {
  it('the baseline, month by month', () => {
    const c = companyCash(example(), ctx);
    expect(col(c.months, 'in')).toEqual([6442446, 7158274, 7158274, 7158274, 7874101, 6800360, 7874101, 2505396, 6084533, 7874101, 7516187, 7874101]);
    expect(col(c.months, 'out')).toEqual([5125272, 7740968, 6660494, 7740968, 8568179, 8090723, 5282715, 6902530, 5125272, 5685623, 5125272, 7045692]);
    expect(col(c.months, 'balance')).toEqual([7317174, 6734480, 7232260, 6649566, 5955488, 4665125, 7256511, 2859377, 3818638, 6007116, 8398031, 9226440]);
    expect(c.months[7]).toMatchObject({ received: 2505396, salary: 3421250, vat: 2742050, otherCosts: 739230, change: -4397134, owed: 6084533 });
    expect(c.lowest).toEqual({ month: 8, balance: 2859377 });
    expect(c.owedMost).toEqual({ month: 4, amount: 7874101 });
    expect(c.change).toBe(3226440);
    expect(c.change).toBe(Math.round(calcCompany(example(), ctx).kept));
    expect(c.lowestInMonths).toBeCloseTo(0.617, 3);
    expect(c.goal / 1e6).toBeCloseTo(4.6, 1);
    expect(c.belowZero).toEqual([]);
  });
  it('the largest client gone from March', () => {
    const c = companyCash(example(LOSS), ctx);
    expect(c.lowest).toEqual({ month: 8, balance: -1841770 });
    expect(c.owedMost).toEqual({ month: 9, amount: 7874101 });
    expect(c.change).toBe(-1474710);
    expect(c.belowZero).toEqual([8, 9]);
    expect(c.missing / 1e6).toBeCloseTo(6.5, 1);
  });
  it('the due dates of 2027, as in the calendar of Skatteetaten', () => {
    expect(cashDueDates(2027)).toEqual({
      vat: ['2027-02-10', '2027-04-12', '2027-06-10', '2027-08-31', '2027-10-11', '2027-12-10'],
      employerTax: ['2027-01-15', '2027-03-15', '2027-05-18', '2027-07-15', '2027-09-15', '2027-11-15'],
      corporateTax: ['2027-02-15', '2027-04-15'],
    });
  });
});

describe('companyCash: the payment follows the due date and the fields', () => {
  it('a due date at the end of August on a Saturday is paid in September', () => {
    expect(cashDueDates(2030).vat[3]).toBe('2030-09-02');
    const c = companyCash(example(), { ...ctx, year: 2030 });
    expect(c.months[7].vat).toBe(0);
    expect(c.months[8].vat).toBeGreaterThan(0);
  });
  it('commission is paid the month after the work, with its whole holiday pay in June', () => {
    const m = example({}, commission);
    const r = calcCompany(m, ctx);
    const senior = r.groups[1];
    const c = companyCash(m, ctx);
    // July has 7 working days of the year's 230, so August's pay is low.
    const fixedPay = r.groups.filter((g) => g.id !== 'prov').reduce((s, g) => s + g.avgGross * g.count, 0) / 12;
    const pension = 1.05;
    expect(c.months[7].salary).toBeCloseTo((fixedPay + senior.costParts!.gross * 6 * 7 / 230) * pension, -1);
    const fixedHoliday = personCostParts(950_000, ctx).holiday;
    const inJune = (c.months[5].holiday - calcBonusHoliday(m)) - (companyCash(example(), ctx).months[5].holiday - calcBonusHoliday(example()));
    expect(inJune).toBeCloseTo((senior.costParts!.gross * 0.12 - fixedHoliday) * 6, -1);
    expect(c.change).toBe(Math.round(r.kept));
  });
  it('the money on 1 January moves every balance, and nothing else', () => {
    const a = companyCash(example(), ctx);
    const b = companyCash(example({ cash: { opening: 7_000_000, openingYear: 2027 } }), ctx);
    expect(b.months.map((x, i) => x.balance - a.months[i].balance)).toEqual(Array(12).fill(1_000_000));
    expect(b.change).toBe(a.change);
  });
  it('the money on 1 January counts only in its own year', () => {
    const old = example({ cash: { opening: 6_000_000, openingYear: 2026, payDays: 45 } });
    const empty = example({ cash: { payDays: 45 } });
    expect(companyCash(old, ctx)).toEqual(companyCash(empty, ctx));
    expect(companyCash(old, { ...ctx, year: 2026 }).opening).toBe(6_000_000);
    // The old amount is kept, and the other fields still count.
    expect(old.cash).toEqual({ opening: 6_000_000, openingYear: 2026, payDays: 45 });
    expect(openingOfOtherYear(old, 2027)).toEqual({ opening: 6_000_000, year: 2026 });
    expect(openingOfOtherYear(old, 2026)).toBeNull();
    expect(openingOfOtherYear(empty, 2027)).toBeNull();
  });
  it('a longer payment time moves money between months, and the year is the same', () => {
    const at = (payDays: number) => companyCash(example({ cash: { opening: 6_000_000, openingYear: 2027, payDays } }), ctx);
    const [d0, d30, d45, d60, d365] = [0, 30, 45, 60, 365].map(at);
    for (const c of [d0, d45, d60, d365]) expect(c.change).toBe(d30.change);
    expect(d0.owedMost.amount).toBe(0);
    expect(col(d0.months, 'received')).toEqual(col(d0.months, 'invoiced'));
    expect(d45.owedMost.amount).toBeGreaterThan(d30.owedMost.amount);
    expect(d60.owedMost.amount).toBeGreaterThan(d45.owedMost.amount);
    // 45 days: half after one month, half after two.
    expect(d45.months[4].received).toBeCloseTo((d30.months[4].received + d60.months[4].received) / 2, -1);
  });
  it('holiday pay, bonus and dividend go out in the chosen months', () => {
    const c = companyCash(example({ cash: { holidayMonth: 7, bonusMonth: 2, dividendMonth: 12 } }), ctx);
    const paid = (k: keyof CashMonth) => c.months.filter((x) => x[k] !== 0).map((x) => x.month);
    expect([paid('holiday'), paid('bonus'), paid('dividend')]).toEqual([[7], [2], [12]]);
    expect(c.opening).toBe(0);
  });
});

describe('companyCash: a split of calcCompany\'s year', () => {
  let seed = 20270101;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const u = (a: number, b: number) => a + rnd() * (b - a);
  const p = (x: number) => rnd() < x;
  const randomModel = () => sanitizeCompanyModel({
    ...DEFAULT_COMPANY_MODEL,
    selfGroupId: 'g0',
    groups: Array.from({ length: Math.floor(u(0, 6)) }, (_, i) => ({
      ...group(`g${i}`, p(0.6) ? 'delivery' : 'support', p(0.1) ? 0 : u(0, 40), u(3e5, 2e6), u(0, 100), u(500, 2500)),
      ...(p(0.4) ? { payType: 'commission', commissionPct: u(5, 80), commissionCovers: p(0.5) ? 'all' : 'pay' } : {}),
    })),
    hours: { sickPct: u(0, 10), internalPct: u(0, 10), holidayDays: p(0.1) ? 0 : u(20, 60) },
    bonus: { poolPct: u(0, 40), includesHolidayPay: p(0.5) },
    levers: p(0.5) ? NEUTRAL_LEVERS : { utilizationPp: u(-20, 10), ratePct: u(-10, 10), salaryPct: u(-5, 10), realizationPp: u(-10, 5) },
    ...(p(0.5) ? { clientLoss: { active: true, sharePct: u(0, 100), months: Math.floor(u(0, 13)), fromMonth: Math.floor(u(1, 13)) } } : {}),
    ...(p(0.5) ? { leave: { count: u(0, 3), fullPay: p(0.7) } } : {}),
    ...(p(0.5) ? { resale: { cost: u(0, 1e7), markupPct: u(0, 30) } } : {}),
    depreciation: p(0.5) ? u(0, 1e6) : 0, financeNet: p(0.5) ? u(0, 1e6) : 0, payoutPct: u(0, 100),
    cash: { opening: u(-1e6, 1e7), openingYear: 2027, payDays: u(0, 120), bufferMonths: u(0, 4), holidayMonth: u(1, 12), bonusMonth: u(1, 12), dividendMonth: u(1, 12) },
  });
  const contextOf = (): CompanyContext => ({ ...ctx, year: p(0.5) ? 2026 : 2030, costConfig: { ...ctx.costConfig, feriepengesatsPct: u(8, 14), payrollTaxPct: p(0.2) ? 0 : u(0, 14.1) }, holidayPayInSalary: p(0.8) });

  it('after a year like it, each part adds up to the year, and the change is what the company keeps', () => {
    for (let n = 0; n < 300; n++) {
      const m = randomModel();
      const x = contextOf();
      const w = whatIfOf(m);
      const r = calcCompany(m, x);
      const c = companyCash(m, x, w, w);
      const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(31);
      near(total(c.months, 'invoiced'), r.revenue * 1.25);
      near(total(c.months, 'received'), r.revenue * 1.25);
      near(total(c.months, 'salary') + total(c.months, 'holiday') + total(c.months, 'bonus') + total(c.months, 'employerTax') - total(c.months, 'leaveRefund'), r.peopleCost + r.bonus);
      near(total(c.months, 'otherCosts'), r.linesTotal * 1.15);
      near(total(c.months, 'subcontractors'), r.resaleCost * 1.25);
      near(total(c.months, 'vat'), (r.revenue - r.resaleCost) * 0.25 - r.linesTotal * 0.15);
      near(total(c.months, 'interest'), r.interest);
      near(total(c.months, 'tax'), r.tax);
      near(total(c.months, 'dividend'), r.payout);
      expect(Math.abs(c.change - (r.kept + r.depreciation))).toBeLessThanOrEqual(0.51);
    }
  });
  it('a scenario takes this year\'s work and costs, and what the baseline year left', () => {
    for (let n = 0; n < 100; n++) {
      const m = randomModel();
      const x = contextOf();
      const [now, base] = [calcCompany(m, x), calcCompany(m, x, NEUTRAL_LEVERS)];
      const c = companyCash(m, x);
      expect(Math.abs(total(c.months, 'invoiced') - now.revenue * 1.25)).toBeLessThan(31);
      expect(Math.abs(total(c.months, 'otherCosts') - now.linesTotal * 1.15)).toBeLessThan(31);
      expect(Math.abs(total(c.months, 'tax') - base.tax)).toBeLessThan(3);
      expect(Math.abs(total(c.months, 'dividend') - base.payout)).toBeLessThan(3);
      // The balances follow the changes, and each change is money in less money out.
      let bal = c.opening;
      for (const r of c.months) { bal += r.change; expect(r.change).toBe(r.in - r.out); expect(r.balance).toBe(bal); }
    }
  });
});

describe('companyCash: the edges', () => {
  const finite = (m: CompanyModel) => {
    const c = companyCash(m, ctx);
    for (const r of c.months) for (const v of Object.values(r)) expect(Number.isFinite(v)).toBe(true);
    return c;
  };
  it('no groups, no delivery group, a loss and a client that is everything give finite figures', () => {
    const none = finite(example({ groups: [], costs: [] }));
    expect(none).toMatchObject({ change: 0, lowestInMonths: null, goal: 0, lowest: { month: 1, balance: 6_000_000 } });
    // Costs and no sales: the VAT on them comes back.
    const support = finite(example({ groups: [group('stab', 'support', 2, 700_000, 0, 0)] }));
    expect(support.months[1].vat).toBeLessThan(0);
    expect(support.months[1].tax).toBe(0);
    const lossYear = example({ groups: [group('a', 'delivery', 10, 900_000, 20, 900)] });
    expect(finite(lossYear).change).toBe(Math.round(calcCompany(lossYear, ctx).kept));
    expect(finite(example({ clientLoss: { active: true, sharePct: 100, months: 12, fromMonth: 1 } })).months[11].received).toBeGreaterThan(0); // support groups that bill
  });
  it('the fields are repaired: out of range is moved in, unreadable gets the default', () => {
    expect(sanitizeCashFields({ opening: 'x', payDays: -5, bufferMonths: 99, holidayMonth: 13, bonusMonth: NaN, dividendMonth: 5.4, other: 1 }))
      .toEqual({ payDays: 0, bufferMonths: 24, holidayMonth: 12, dividendMonth: 5 });
    // The amount and its year go together: one without the other says nothing.
    expect(sanitizeCashFields({ opening: 5, openingYear: 2026.4 })).toEqual({ opening: 5, openingYear: 2026 });
    for (const bad of [{ opening: 5 }, { openingYear: 2026 }, { opening: 5, openingYear: 'x' }, { opening: 5, openingYear: 12 }]) expect(sanitizeCashFields(bad)).toBeNull();
    for (const bad of [null, 'x', [], {}, { opening: null }]) expect(sanitizeCashFields(bad)).toBeNull();
    expect('cash' in sanitizeCompanyModel({ cash: { payDays: 'soon' } })).toBe(false);
  });
});
