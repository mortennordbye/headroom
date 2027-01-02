import { describe, it, expect } from 'vitest';
import { calcCompany, personCostParts, youEconomics, DEFAULT_COMPANY_MODEL, type CompanyContext, type CompanyModel } from './companyCost';
import {
  companyFlow, costParts, flowGraph, guessGuide, guideCounts, ownerShares, ownersPctTotal, payComparison, revenueEquation, runningCostReference, GUIDE_BANDS, RECIPIENTS,
} from './companyFlow';
import { DEFAULT_EMPLOYER_COST_CONFIG } from '../employerCost';
import {
  buildModelFromAnswers, QUICK_DEFAULTS, QUICK_KR_COURSES, QUICK_KR_EVENTS, QUICK_KR_INSURANCE, QUICK_KR_IT, QUICK_KR_PER_DESK,
  QUICK_KR_PER_TRIP, QUICK_KR_SERVICES, QUICK_OTP_ADMIN_PCT,
} from './companySetup';
import type { CompanyAccounts } from './companyAccounts';

const ctx: CompanyContext = {
  year: 2026,
  hoursPerDay: 7.5,
  ownGross: 768_000,
  otpPct: 5,
  costConfig: DEFAULT_EMPLOYER_COST_CONFIG,
  holidayPayInSalary: true,
  otpCap: true,
};

const model = (patch: Partial<CompanyModel> = {}): CompanyModel => ({ ...structuredClone(DEFAULT_COMPANY_MODEL), ...patch });
// Made-up numbers: every optional item at once.
const full = () => model({
  resale: { cost: 4_000_000, markupPct: 10 },
  depreciation: 300_000,
  financeNet: 100_000,
  payoutPct: 30,
  leave: { count: 2, fullPay: true },
  owners: [
    { name: 'Eier Holding AS', pct: 90, kind: 'company', holdings: [{ name: 'Søster AS', pct: 100 }] },
    { name: 'Kari', pct: 5, kind: 'person' },
  ],
});
const total = (xs: { value: number }[]) => xs.reduce((s, x) => s + x.value, 0);

describe('revenueEquation', () => {
  it('multiplies out to the consultants\' revenue, and adds the rest to the revenue', () => {
    const r = calcCompany(full(), ctx);
    const e = revenueEquation(r);
    expect(e.fte * e.hoursEach * e.listRate * e.realizationPct / 100).toBeCloseTo(e.fromConsultants, 4);
    // The example's leadership group bills 10 %: that is other billing, not the consultants.
    expect(e.otherBilling).toBeGreaterThan(0);
    expect(e.fromConsultants + e.otherBilling + e.resale).toBeCloseTo(r.revenue, 4);
    expect(e.resale).toBeCloseTo(4_400_000, 6);
    expect(e.costs + e.ebit).toBeCloseTo(r.revenue, 6);
  });

  it('is finite without delivery groups', () => {
    const e = revenueEquation(calcCompany(model({ groups: [], selfGroupId: null }), ctx));
    expect(Object.values(e).every(Number.isFinite)).toBe(true);
  });
});

describe('companyFlow', () => {
  it('splits every krone of the revenue, also by recipient', () => {
    const m = full();
    const r = calcCompany(m, ctx);
    const f = companyFlow(m, ctx, r);
    expect(f.loss).toBe(false);
    expect(total(f.parts)).toBeCloseTo(r.revenue, 4);
    expect(RECIPIENTS.reduce((s, k) => s + f.byRecipient[k], 0)).toBeCloseTo(r.revenue, 4);
    expect(f.byRecipient.owners).toBeCloseTo(r.payout, 6);
    expect(f.byRecipient.kept).toBeCloseTo(r.kept, 6);
    expect(f.byRecipient.accounting).toBeCloseTo(300_000 + 100_000, 6);
    // Employer tax and company tax go to the state; with the costs before the result they are the costs.
    const before = f.parts.filter((p) => p.cost);
    expect(total(before)).toBeCloseTo(r.revenue - r.ebit, 4);
    expect(f.parts.find((p) => p.kind === 'companyTax')?.value).toBeCloseTo(r.tax, 6);
  });

  it('counts the bonus\'s employer tax as the state\'s, the rest as the employees\'', () => {
    const m = model();
    const r = calcCompany(m, ctx);
    const f = companyFlow(m, ctx, r);
    const bonus = f.parts.find((p) => p.kind === 'bonus')!.value;
    expect(bonus * (1 + DEFAULT_EMPLOYER_COST_CONFIG.payrollTaxPct / 100)).toBeCloseTo(r.bonus, 6);
  });

  it('takes the NAV refund (salary and its holiday pay) off the pay of people on leave', () => {
    const m = model({ leave: { count: 1, fullPay: true } });
    const withLeave = calcCompany(m, ctx);
    const without = calcCompany(model(), ctx);
    const part = (mm: CompanyModel, r: typeof without, kind: string) => companyFlow(mm, ctx, r).parts.find((x) => x.kind === kind)!.value;
    const p = personCostParts(withLeave.leave.gross, ctx);
    const nav = withLeave.leave.refundPerFte + withLeave.leave.holidayRefundPerFte;
    expect(withLeave.leave.holidayRefundPerFte).toBeGreaterThan(0);
    const payExtra = part(m, withLeave, 'supportPay') - part(model(), without, 'supportPay');
    const holidayExtra = part(m, withLeave, 'holidayPension') - part(model(), without, 'holidayPension');
    expect(payExtra).toBeCloseTo(Math.max(0, p.gross - nav), 6);
    expect(payExtra + holidayExtra).toBeCloseTo(p.gross + p.holiday + p.pension - nav, 6);
  });

  it('no part goes below 0 when the refund is larger than the leave pay and its holiday pay', () => {
    // Holiday pay in the salary at the 10.2 % minimum and no OTP: the holiday-pay part is near 0,
    // and a salary under 6G is refunded in full, so the holiday-pay refund must come off AGA.
    const c: CompanyContext = { ...ctx, holidayPayInSalary: true, otpPct: 0, costConfig: { ...ctx.costConfig, feriepengesatsPct: 10.2 } };
    const m = model({ leave: { count: 1, fullPay: true } });
    // Only the leave: one group with no one at work, so the leave alone fills each part.
    m.groups = [{ ...m.groups.find((g) => g.id === m.selfGroupId)!, count: 0, avgGross: 500_000 }];
    const r = calcCompany(m, c);
    expect(r.leave.holidayRefundPerFte).toBeGreaterThan(0);
    const f = companyFlow(m, c, r);
    for (const x of f.parts.filter((x) => x.cost)) expect(x.value).toBeGreaterThanOrEqual(0);
    expect(f.parts.find((x) => x.kind === 'supportPay')!.value).toBe(0);
  });

  it('says loss when the result after tax is below 0', () => {
    const m = model({ depreciation: 1e9 });
    const f = companyFlow(m, ctx, calcCompany(m, ctx));
    expect(f.loss).toBe(true);
    expect(f.parts.every((p) => Number.isFinite(p.value))).toBe(true);
  });

  it('costParts lists the costs, biggest first, without empty ones', () => {
    const m = full();
    const parts = costParts(companyFlow(m, ctx, calcCompany(m, ctx)));
    expect(parts.every((p) => p.cost && p.value > 0)).toBe(true);
    expect(parts.map((p) => p.value)).toEqual([...parts.map((p) => p.value)].sort((a, b) => b - a));
    expect(parts.some((p) => p.kind === 'subcontractors')).toBe(true);
    expect(parts.some((p) => p.kind === 'companyTax' || p.kind === 'kept')).toBe(false);
  });
});

describe('flowGraph', () => {
  it('sends every krone from the sources through the revenue to the recipients and their parts', () => {
    const m = full();
    const r = calcCompany(m, ctx);
    const f = companyFlow(m, ctx, r);
    const g = flowGraph(f, revenueEquation(r))!;
    const into = (i: number) => g.links.filter((l) => l.target === i).reduce((s, l) => s + l.value, 0);
    const out = (i: number) => g.links.filter((l) => l.source === i).reduce((s, l) => s + l.value, 0);
    const rev = g.nodes.findIndex((n) => n.kind === 'revenue');
    expect(into(rev)).toBeCloseTo(r.revenue, 4);
    expect(out(rev)).toBeCloseTo(r.revenue, 4);
    // Every recipient but "stays" passes all its money on.
    g.nodes.forEach((n, i) => {
      if (n.kind === 'recipient' && n.recipient !== 'kept') expect(out(i)).toBeCloseTo(n.value, 4);
    });
    expect(g.nodes.filter((n) => n.kind === 'owner').map((n) => n.owner)).toEqual([0, 1, -1]);
    expect(g.links.every((l) => l.value > 0 && l.source < g.nodes.length && l.target < g.nodes.length)).toBe(true);
  });

  it('is null with a loss', () => {
    const m = model({ depreciation: 1e9 });
    const r = calcCompany(m, ctx);
    expect(flowGraph(companyFlow(m, ctx, r), revenueEquation(r))).toBeNull();
  });
});

describe('ownerShares', () => {
  it('splits the dividend by share, taxes a person at 37.84 % and leaves the unlisted part apart', () => {
    const m = full();
    const r = calcCompany(m, ctx);
    const o = ownerShares(m, r, 2026);
    expect(o.owners[0].amount).toBeCloseTo(r.payout * 0.9, 6);
    expect(o.owners[0].afterTax).toBeNull();
    expect(o.owners[0].holdings).toEqual([{ name: 'Søster AS', pct: 100 }]);
    expect(o.owners[1].afterTax).toBeCloseTo(r.payout * 0.05 * (1 - 0.3784), 6);
    expect(o.ownersUnlisted).toBeCloseTo(r.payout * 0.05, 6);
  });

  it('scales shares that add up to more than 100 % down to 100 %, so the owners get the dividend and no more', () => {
    const m = model({ payoutPct: 50, owners: [{ name: 'A', pct: 60, kind: 'company' }, { name: 'B', pct: 60, kind: 'company' }] });
    const r = calcCompany(m, ctx);
    const o = ownerShares(m, r, 2026);
    expect(ownersPctTotal(m)).toBe(120);
    expect(o.ownersUnlisted).toBe(0);
    expect(o.owners[0].pct).toBe(60);
    expect(o.owners[0].amount).toBeCloseTo(r.payout / 2, 6);
    expect(total(o.owners.map((x) => ({ value: x.amount })))).toBeCloseTo(r.payout, 6);
    // The flow still balances: the owners' node holds the dividend exactly.
    const g = flowGraph(companyFlow(m, ctx, r), revenueEquation(r))!;
    const owners = g.nodes.findIndex((n) => n.id === 'recipient-owners');
    expect(total(g.links.filter((l) => l.source === owners))).toBeCloseTo(r.payout, 4);
  });
});

describe('guessGuide', () => {
  const row = (rows: ReturnType<typeof guessGuide>, key: string) => rows.find((x) => x.key === key)!;

  it('compares the billable share with the bench counted', () => {
    const groups = [
      { id: 'kons', name: 'Konsulenter', kind: 'delivery' as const, count: 9, avgGross: 900_000, billablePct: 90, hourlyRate: 1500, realizationPct: 96 },
      { id: 'benk', name: 'Benk', kind: 'support' as const, count: 1, avgGross: 900_000, billablePct: 0, hourlyRate: 1500, realizationPct: 96 },
    ];
    const rows = guessGuide(model({ groups, selfGroupId: 'kons' }), ctx);
    const b = row(rows, 'billable');
    expect(b.value).toBe(90);
    expect(b.compared).toBeCloseTo(81, 6); // 90 % × 9 of 10
    expect(b.verdict).toBe('typical');
    // One on the bench of ten: within 3-10 %.
    expect(row(rows, 'bench').value).toBe(1);
    expect(row(rows, 'bench').band).toEqual([0.3, 1]);
  });

  it('marks values outside the band as low or high, and law rows as law', () => {
    const rows = guessGuide(model({ hours: { sickPct: 2, internalPct: 9, holidayDays: 25 } }), ctx);
    expect(row(rows, 'sick').verdict).toBe('low');
    expect(row(rows, 'internal').verdict).toBe('high');
    expect(row(rows, 'employerTax').verdict).toBe('law');
    expect(row(rows, 'companyTax').value).toBe(22);
    expect(row(rows, 'holidayDays').verdict).toBe('law');
    expect(row(guessGuide(model({ hours: { sickPct: 4, internalPct: 4, holidayDays: 20 } }), ctx), 'holidayDays').verdict).toBe('low');
  });

  it('gives the salary a band only with the market figures', () => {
    expect(row(guessGuide(model(), ctx), 'salary').verdict).toBe('yours');
    const withMarket = row(guessGuide(model(), ctx, { marketBand: { low: 700_000, high: 800_000 } }), 'salary');
    expect(withMarket.band).toEqual([700_000, 800_000]);
    expect(withMarket.verdict).toBe('high'); // the example's consultants and team leads average about 838 000
  });

  it('says where a value comes from', () => {
    const quick = { answers: { ...QUICK_DEFAULTS }, uncertain: [], dontKnow: ['rateAverage' as const], edited: false };
    const accounts: CompanyAccounts = {
      orgnr: '999900003', name: 'Eksempel AS', year: 2025, type: 'SELSKAP', currency: 'NOK', revenue: 1, operatingResult: 1,
      employees: null, formCode: 'AS', naceCode: '62.020', hasParent: false, inGroup: false, fetchedAt: '2026-11-01T10:00:00.000Z',
      fittedAt: '2026-11-02T10:00:00.000Z', fitMoves: [{ key: 'salary', from: 800_000, to: 850_000 }],
    };
    const rows = guessGuide(model({ quick, accounts }), ctx);
    expect(row(rows, 'rate').source).toBe('default');
    expect(row(rows, 'salary').source).toBe('accounts');
    expect(row(rows, 'realization').source).toBe('answer');
    expect(row(rows, 'pension').source).toBe('settings');
    expect(row(rows, 'companyTax').source).toBe('law');
  });

  it('prices a small step against the operating result', () => {
    const m = model();
    const base = calcCompany(m, ctx).ebit;
    const rows = guessGuide(m, ctx);
    const rate = row(rows, 'rate');
    const up = model();
    up.groups.forEach((g) => { if (g.kind === 'delivery') g.hourlyRate += 50; });
    expect(rate.nudge?.ebitDelta).toBeCloseTo(calcCompany(up, ctx).ebit - base, 4);
    expect(rate.nudge!.ebitDelta).toBeGreaterThan(0);
    expect(row(rows, 'pension').nudge!.ebitDelta).toBeLessThan(0);
    expect(row(rows, 'payout').nudge).toBeNull();
    expect(row(rows, 'employerTax').nudge).toBeNull();
  });

  it('shows the mark-up only with resold subcontractors, and running costs against the quick setup\'s defaults', () => {
    expect(guessGuide(model(), ctx).some((x) => x.key === 'markup')).toBe(false);
    const rows = guessGuide(model({ resale: { cost: 1_000_000, markupPct: 25 } }), ctx);
    expect(row(rows, 'markup').verdict).toBe('high');
    const ref = runningCostReference(ctx);
    expect(row(rows, 'running').band).toEqual([ref * GUIDE_BANDS.runningFactor[0], ref * GUIDE_BANDS.runningFactor[1]]);
  });

  it('takes the running-cost reference from the model the quick setup builds, trips included', () => {
    const r = calcCompany(buildModelFromAnswers(QUICK_DEFAULTS, DEFAULT_COMPANY_MODEL), ctx);
    expect(runningCostReference(ctx)).toBeCloseTo(r.linesTotal / r.heads, 6);
    // One desk, the per-head lines with the default trips, and the OTP admin share of the salaries.
    const perHead = QUICK_KR_PER_DESK + QUICK_KR_IT + QUICK_KR_INSURANCE + QUICK_DEFAULTS.tripsPerYear * QUICK_KR_PER_TRIP
      + QUICK_KR_EVENTS + QUICK_KR_COURSES + QUICK_KR_SERVICES;
    expect(runningCostReference(ctx)).toBeCloseTo(perHead + r.salaryTotal / r.heads * QUICK_OTP_ADMIN_PCT / 100, 6);
  });

  it('counts typical values and values outside their band', () => {
    const rows = guessGuide(model({ hours: { sickPct: 2, internalPct: 9, holidayDays: 25 } }), ctx);
    const n = guideCounts(rows);
    expect(n.off).toBe(rows.filter((x) => x.verdict === 'low' || x.verdict === 'high').length);
    expect(n.off).toBeGreaterThanOrEqual(2);
    expect(n.typical).toBe(rows.filter((x) => x.verdict === 'typical').length);
  });

  it('judges the inputs as saved, not with the what-if levers', () => {
    const plain = guessGuide(model(), ctx);
    const moved = guessGuide(model({ levers: { utilizationPp: 5, ratePct: 10, salaryPct: 5, realizationPp: 2 } }), ctx);
    for (const key of ['rate', 'billable', 'realization']) {
      expect(row(moved, key).value).toBe(row(plain, key).value);
      expect(row(moved, key).nudge).toEqual(row(plain, key).nudge);
    }
  });

  it('has no band for the bench when the model has no bench group', () => {
    const groups = [{ id: 'kons', name: 'Konsulenter', kind: 'delivery' as const, count: 9, avgGross: 900_000, billablePct: 90, hourlyRate: 1500, realizationPct: 96 }];
    const bench = row(guessGuide(model({ groups, selfGroupId: 'kons' }), ctx), 'bench');
    expect(bench.band).toBeNull();
    expect(bench.verdict).toBe('yours');
  });

  it('is finite for an empty model', () => {
    const rows = guessGuide(model({ groups: [], selfGroupId: null, costs: [] }), ctx);
    expect(rows.every((x) => Number.isFinite(x.value) && Number.isFinite(x.compared) && (x.nudge == null || Number.isFinite(x.nudge.ebitDelta)))).toBe(true);
  });
});

describe('payComparison', () => {
  it('prices today and the target against what the client pays for you', () => {
    const m = model({ salaryTarget: { gross: 868_000, monthsOnAssignment: 6 } });
    const r = calcCompany(m, ctx);
    const p = payComparison(m, ctx, r);
    expect(p.revenue).toBeCloseTo(r.you.billableHours * r.you.listRate * r.you.realizationPct / 100, 6);
    const now = personCostParts(768_000, ctx);
    const target = personCostParts(868_000, ctx);
    expect(p.now.cost).toBeCloseTo(now.total, 6);
    expect(p.now.pay + p.now.aga).toBeCloseTo(now.total, 6);
    expect(p.now.left).toBeCloseTo(p.revenue - now.total, 6);
    expect(p.now.per100).toBeCloseTo(768_000 / p.revenue * 100, 6);
    expect(p.change!.salary).toBe(100_000);
    expect(p.change!.cost).toBeCloseTo(target.total - now.total, 6);
    expect(p.change!.hours).toBeCloseTo(p.change!.cost / p.billedPerHour, 6);
    expect(p.change!.weeks).toBeCloseTo(p.change!.hours / 37.5, 6);
    expect(p.billedSoFar).toBeCloseTo(p.revenue / 2, 6);
  });

  it('reads today from youEconomics, and gives the same with or without it passed in', () => {
    const m = model({ salaryTarget: { gross: 868_000 } });
    const r = calcCompany(m, ctx);
    const y = youEconomics(m, ctx, r);
    const p = payComparison(m, ctx, r, y);
    expect(p).toEqual(payComparison(m, ctx, r));
    expect(p.revenue).toBe(y.revenue);
    expect(p.now.cost).toBe(y.ownCost);
    expect(p.now.per100).toBe(y.salarySharePct);
    expect(p.target!.per100).toBeCloseTo(youEconomics(m, ctx, r, 868_000).salarySharePct, 9);
  });

  it('gives the salary change in % and splits each 100 kr the client pays', () => {
    const m = model({ salaryTarget: { gross: 868_000 } });
    const p = payComparison(m, ctx, calcCompany(m, ctx));
    expect(p.change!.salaryPct).toBeCloseTo((868_000 / 768_000 - 1) * 100, 9);
    for (const s of [p.now, p.target!]) {
      expect(s.split.pay).toBeCloseTo(s.pay / p.revenue * 100, 9);
      expect(s.split.aga).toBeCloseTo(s.aga / p.revenue * 100, 9);
      expect(s.split.left).toBeCloseTo(s.left / p.revenue * 100, 9);
      expect(s.split.pay + s.split.aga + s.split.left).toBeCloseTo(100, 6);
    }
    const down = model({ salaryTarget: { gross: 691_200 } });
    expect(payComparison(down, ctx, calcCompany(down, ctx)).change!.salaryPct).toBeCloseTo(-10, 9);
  });

  it('shows a loss as a negative left in the split, which still adds up to 100', () => {
    // A salary far above what the client pays leaves less than nothing.
    const m = model({ salaryTarget: { gross: 50_000_000 } });
    const p = payComparison(m, ctx, calcCompany(m, ctx));
    const s = p.target!.split;
    expect(p.target!.left).toBeLessThan(0);
    expect(s.left).toBeLessThan(0);
    expect(s.left).toBeCloseTo(p.target!.left / p.revenue * 100, 9);
    expect(s.pay + s.aga + s.left).toBeCloseTo(100, 6);
  });

  it('stays finite with no salary today and with no revenue', () => {
    const noSalary = { ...ctx, ownGross: 0 };
    const m = model({ salaryTarget: { gross: 868_000 } });
    const p = payComparison(m, noSalary, calcCompany(m, noSalary));
    expect(p.now.gross).toBe(0);
    expect(p.change!.salaryPct).toBe(0);

    const idle = model({ groups: [], selfGroupId: null, salaryTarget: { gross: 868_000 } });
    const q = payComparison(idle, ctx, calcCompany(idle, ctx));
    expect(q.revenue).toBe(0);
    for (const s of [q.now, q.target!]) expect(Object.values(s.split)).toEqual([0, 0, 0]);
    expect(Object.values(q.change!).every(Number.isFinite)).toBe(true);
  });

  it('has no target and no "so far" without them', () => {
    const p = payComparison(model(), ctx, calcCompany(model(), ctx));
    expect(p.target).toBeNull();
    expect(p.change).toBeNull();
    expect(p.billedSoFar).toBeNull();
  });
});
