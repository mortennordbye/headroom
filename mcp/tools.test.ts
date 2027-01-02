import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import type { ExportPayload, Saving } from '../src/context/FinanceContext';
import { DEFAULT_EMPLOYER_COST_CONFIG } from '../src/lib/employerCost';
import * as derive from './derive';
import { computeEquityBreakdown, sumSavings } from '../src/lib/equity';
import { essentialMonthlyExpenses, fixedExpenseTotalsByType } from '../src/lib/fixedExpenseTotals';
import { calcDebtToIncome } from '../src/lib/calculations';
import { lendingDebtTotal } from '../src/lib/debt';
import { DEFAULT_SECOND_HOME_SCENARIO } from '../src/lib/secondHome';
import { spendByCategory } from '../src/lib/categoryStats';
import { excludedTransferIds } from '../src/lib/transferRules';
import { calcAmortizationSchedule, calcMortgageBalanceByYear, calcTransitionNewLoan } from '../src/lib/calculations';
import { currentMortgage } from '../src/lib/existingMortgage';
import { myHouseDebt, ownershipShares } from '../src/lib/ownership';
import { calcPensionIncomeTax, calcTaxByRegion, taxYearNow } from '../src/lib/norwegianTax';
import { fullFixture } from './fixture';
import { updateCompanySettings } from './mutations';
import { assetProjection, budgetMonth } from './deriveExtra';
import { prepayVsInvestFor } from '../src/lib/prepayVsInvest';
import { DEFAULT_FORECAST_ASSUMPTIONS, EMPTY_SCENARIO } from '../src/lib/forecastProjection';
import { retirementIncomeInTodaysKroner } from '../src/lib/retirementIncome';
import { buildActivation, sizeAllocation } from '../src/lib/allocationSync';
import type { SavingsAllocation } from '../src/lib/savingsAllocation';
import {
  calcCompany,
  breakEvenUtilization,
  sanitizeCompanyModel,
  youEconomics,
  DEFAULT_COMPANY_MODEL,
  LEVER_RANGES,
  NEUTRAL_LEVERS,
  type CompanyContext,
} from '../src/lib/company/companyCost';
import { buildModelFromAnswers, QUICK_DEFAULTS } from '../src/lib/company/companySetup';
import { companyRanges } from '../src/lib/company/companyRanges';
import { companyFlow, revenueEquation } from '../src/lib/company/companyFlow';

const MONTH = '2026-06';

// A realistic-but-small fixture. Only the four server-required keys are strictly
// needed (income/assets/fixedExpenses/dailyTransactions); the rest exercises the
// derivations.
function fixture(): ExportPayload {
  return {
    income: 60000,
    assets: {
      portfolio: 500000,
      unrealizedGain: 100000,
      taxRate: 37.84,
      crypto: 50000,
      cryptoUnrealizedGain: 10000,
      cryptoTaxRate: 37.84,
      bsu: 30000,
      savings: 0,
      savingsAccounts: [{ id: 's1', name: 'Rainy day', balance: 80000 }],
      houseValue: 4000000,
      houseDebt: 2500000,
      bufferAccount: 120000,
    },
    fixedExpenses: [
      { id: 'f1', name: 'Mortgage', amount: 14000, type: 'fixed' },
      { id: 'f2', name: 'Streaming', amount: 150, type: 'subscription' },
      { id: 'f3', name: 'Insurance', amount: 1200, type: 'insurance' },
    ],
    dailyTransactions: [
      { id: 't1', date: '2026-06-03', description: 'Grocery store', amount: 5000, category: 'groceries', kind: 'expense' },
      { id: 't2', date: '2026-06-10', description: 'Restaurant', amount: 2000, category: 'dining', kind: 'expense' },
      { id: 't3', date: '2026-06-12', description: 'Bus pass', amount: 1500, category: 'transport', kind: 'expense' },
      { id: 't4', date: '2026-05-04', description: 'Grocery store', amount: 4500, category: 'groceries', kind: 'expense' },
      { id: 't5', date: '2026-05-18', description: 'Restaurant', amount: 1800, category: 'dining', kind: 'expense' },
      { id: 't6', date: '2026-04-06', description: 'Grocery store', amount: 4800, category: 'groceries', kind: 'expense' },
    ],
    debts: [
      { id: 'd1', name: 'Student loan', type: 'student', balance: 200000, rate: 0, minPayment: 2000 },
      { id: 'd2', name: 'Credit card', type: 'credit_card', balance: 40000, rate: 20, minPayment: 1500 },
    ],
    goals: [{ id: 'g1', name: 'Down payment', target: 600000, source: 'bufferAccount' }],
    profile: { name: 'Alex Doe', birthDate: '1990-05-01' },
    savingsTargetPercent: 25,
    region: 'no',
  } as ExportPayload;
}

/** January to December 2026 on the fixture's loan (5.5 %, 25 years left after
 *  the June payment), by hand: the annuity run back to December 2025 and on again. */
function interestOf2026(june: number): number {
  const r = 0.055 / 12;
  const payment = june * r / (1 - (1 + r) ** -300);
  let balance = june;
  for (let i = 0; i < 6; i++) balance = (balance + payment) / (1 + r);
  let interest = 0;
  for (let i = 0; i < 12; i++) { interest += balance * r; balance = balance * (1 + r) - payment; }
  return interest;
}

describe('derive (pure, no server)', () => {
  const blob = fixture();

  it('overview: net worth = total equity minus non-mortgage debt', () => {
    const o = derive.overview(blob, MONTH);
    const expected = Math.round(computeEquityBreakdown(blob.assets).totalEquity - (200000 + 40000));
    expect(o.netWorth).toBe(expected);
    expect(o.debt.nonMortgage).toBe(240000);
    expect(o.debt.mortgage).toBe(2500000);
  });

  it('overview: debt-to-income includes the mortgage, gross falls back to the gross of income*12', () => {
    const o = derive.overview(blob, MONTH);
    // No salaries: the gross whose net is 60,000 * 12.
    expect(o.grossAnnualIncome).toBe(1048264);
    const dti = calcDebtToIncome(2500000 + 240000, 1048264);
    expect(o.debt.debtToIncome.ratio).toBeCloseTo(dti.ratio, 6);
  });

  it('without salaries, gross is the gross that nets the monthly income, not net * 12', () => {
    const b = { ...fixture(), salaries: [], jobs: [], income: 40000 };
    const gross = derive.grossAnnualIncome(b, MONTH);
    expect(gross).toBeGreaterThan(480000);
    expect(derive.taxFor(b, gross, Number(MONTH.slice(0, 4))).netAnnual).toBeCloseTo(480000, -1);
  });

  it('overview: surfaces the profile and a compact goals summary with live progress', () => {
    const o = derive.overview(blob, MONTH);
    expect(o.profile.name).toBe('Alex Doe');
    // Down-payment goal (bufferAccount): 120000 / 600000 = 20%
    const g = o.goals.find((x) => x.name === 'Down payment');
    expect(g?.progressPct).toBe(20);
    expect(g?.deadline).toBeNull();
  });

  it('budget: essential expenses exclude subscriptions', () => {
    const b = derive.budgetSummary(blob, MONTH);
    expect(b.essentialMonthlyExpenses).toBe(essentialMonthlyExpenses(blob.fixedExpenses));
    expect(b.essentialMonthlyExpenses).toBe(15200); // 14000 + 1200, not the 150 streaming
    expect(b.totalFixedExpenses).toBe(15350);
    expect(b.cashflowLast12).toHaveLength(12);
  });

  it('spending: category totals match spendByCategory for the month', () => {
    const s = derive.spendingAnalysis(blob, MONTH);
    expect(s.byCategory).toEqual(spendByCategory(blob.dailyTransactions, MONTH));
    const groceries = s.byCategory.find((c) => c.category === 'groceries');
    expect(groceries?.amount).toBe(5000);
  });

  it('spending: a month in progress is compared with the same days of the month before', () => {
    const txs: ExportPayload['dailyTransactions'] = [
      { id: 'm1', date: '2026-05-04', description: 'Kafe', amount: 300, category: 'dining', kind: 'expense' },
      { id: 'm2', date: '2026-05-26', description: 'Restaurant', amount: 900, category: 'dining', kind: 'expense' },
      { id: 'm3', date: '2026-06-03', description: 'Kafe', amount: 300, category: 'dining', kind: 'expense' },
    ];
    const b: ExportPayload = { ...blob, dailyTransactions: txs };
    const dining = (s: ReturnType<typeof derive.spendingAnalysis>) => s.monthOverMonth.find((r) => r.category === 'dining');
    // Day 10 of June: May up to the 10th.
    expect(dining(derive.spendingAnalysis(b, '2026-06', '2026-06-10'))).toMatchObject({ current: 300, previous: 300, pct: 0 });
    // June read after it ended: whole May.
    expect(dining(derive.spendingAnalysis(b, '2026-06', '2026-07-02'))).toMatchObject({ current: 300, previous: 1200 });
  });

  it('spending: nets out own-account transfers (transferRules), matching the app', () => {
    const withTransfer: ExportPayload = {
      ...blob,
      dailyTransactions: [
        ...blob.dailyTransactions,
        { id: 'x1', date: '2026-06-20', description: 'Til: Sparekonto', amount: 9000, category: 'transfers', kind: 'expense' },
      ],
      transferRules: [{ id: 'r1', match: 'Til: Sparekonto' }],
    };
    const s = derive.spendingAnalysis(withTransfer, MONTH);
    const excluded = excludedTransferIds(withTransfer.dailyTransactions, withTransfer.transferRules!);
    const netted = withTransfer.dailyTransactions.filter((t) => !excluded.has(t.id));
    // Totals match the transfer-netted ledger, NOT the raw one — the rule-matched
    // 9000 row never lands in a category.
    expect(s.byCategory).toEqual(spendByCategory(netted, MONTH));
    expect(s.byCategory.find((c) => c.category === 'transfers')).toBeUndefined();
  });

  it('spending: leaves outlays out and lists the open ones from any month', () => {
    const withOutlays: ExportPayload = {
      ...blob,
      dailyTransactions: [
        ...blob.dailyTransactions,
        { id: 'o1', date: '2026-06-24', description: 'Lunsj', amount: 400, category: 'dining', kind: 'expense', segment: 'outlay' },
        { id: 'o2', date: '2026-04-02', description: 'Konferanse', amount: 2500.5, category: 'other', kind: 'expense', segment: 'outlay' },
        { id: 'o3', date: '2026-06-01', description: 'Lunsj', amount: 300, kind: 'expense', segment: 'outlay', outlayRefund: { month: '2026-06', source: 'manual' } },
      ],
    };
    const s = derive.spendingAnalysis(withOutlays, MONTH);
    expect(s.byCategory).toEqual(derive.spendingAnalysis(blob, MONTH).byCategory);
    expect(s.openOutlays).toEqual({
      total: 2900.5,
      rows: [
        { id: 'o2', date: '2026-04-02', description: 'Konferanse', merchant: undefined, amount: 2500.5 },
        { id: 'o1', date: '2026-06-24', description: 'Lunsj', merchant: undefined, amount: 400 },
      ],
    });
  });

  it('spending: a part refund leaves the rest in openOutlays; a settled rest is spending everywhere', () => {
    const refund = { month: '2026-06', source: 'manual' as const, amount: 150 };
    const blobWith = (settled: boolean): ExportPayload => ({
      ...blob,
      dailyTransactions: [
        { id: 'o1', date: '2026-06-24', description: 'Hotell', amount: 400, category: 'travel', kind: 'expense', segment: 'outlay', outlayRefund: settled ? { ...refund, settled: '2026-06' } : refund },
      ],
    });
    const open = derive.spendingAnalysis(blobWith(false), MONTH);
    expect(open.openOutlays).toMatchObject({ total: 250, rows: [{ id: 'o1', amount: 400, refunded: 150, remaining: 250 }] });
    expect(open.byCategory).toEqual([]);
    const settled = derive.spendingAnalysis(blobWith(true), MONTH);
    expect(settled.openOutlays).toEqual({ total: 0, rows: [] });
    expect(settled.byCategory).toMatchObject([{ category: 'travel', amount: 250 }]);
    expect(derive.queryTransactions(blobWith(true), {})).toMatchObject({ totalExpenses: 250, transactions: [{ id: 'o1', amount: 250 }] });
  });

  it('income: a payslip month is reduced by the outlays refunded in it, a typed month is not', () => {
    const refunded = (month: string) => ({
      id: `r-${month}`, date: '2026-04-02', description: 'Lunsj', amount: 1500, kind: 'expense' as const,
      segment: 'outlay' as const, outlayRefund: { month, source: 'manual' as const },
    });
    const payslipMonth: ExportPayload = {
      ...blob,
      monthlyIncomes: { '2026-05': 61000, '2026-06': 52000 },
      payslips: { '2026-06': { gross: 78000, net: 52000, tax: 26000, base: 78000 } },
      dailyTransactions: [...blob.dailyTransactions, refunded('2026-06'), refunded('2026-05')],
    };
    expect(derive.effectiveIncome(payslipMonth, '2026-06')).toBe(50500);
    // 2026-05 has no payslip: its typed income stays.
    expect(derive.effectiveIncome(payslipMonth, '2026-05')).toBe(61000);
    // A typed 2026-06 income (it differs from the payslip net) is left alone.
    expect(derive.effectiveIncome({ ...payslipMonth, monthlyIncomes: { '2026-06': 60000 } }, '2026-06')).toBe(60000);
  });

  it('income: a payslip month with no stored income uses the payslip net, not the estimate', () => {
    const imported: ExportPayload = {
      ...blob,
      monthlyIncomes: {},
      payslips: { '2026-06': { gross: 78000, net: 52000, tax: 26000, base: 78000 } },
    };
    expect(derive.effectiveIncome(imported, '2026-06')).toBe(52000);
  });

  it('year review: caps at the current month, nets transfers, ranks top categories', () => {
    const r = derive.yearReviewSummary(blob, 2026, MONTH);
    expect(r.year).toBe(2026);
    expect(r.availableYears).toContain(2026);
    expect(r.months[r.months.length - 1]).toBe(MONTH); // no future months
    // 2026 groceries: 5000 (Jun) + 4500 (May) + 4800 (Apr) = 14300, the biggest spend.
    expect(r.topCategories[0]?.category).toBe('groceries');
    expect(r.topCategories.some((c) => c.category === 'transfers')).toBe(false);
  });

  it('year review: defaults to the most recent year with data', () => {
    const r = derive.yearReviewSummary(blob, undefined, MONTH);
    expect(r.year).toBe(2026);
  });

  it('debt: extra payment saves months and interest on the credit card', () => {
    const d = derive.debtAnalysis(blob, 3000, 'avalanche', MONTH);
    expect(d.baseline.feasible).toBe(true);
    expect(d.withExtra.feasible).toBe(true);
    expect(d.withExtra.months).toBeLessThan(d.baseline.months);
    expect(d.interestSaved).toBeGreaterThan(0);
  });

  // The same 5 000/mo expense either paying the student loan (d1, 2 000/mo
  // minimum) or going nowhere, so the budget is identical and only the debt
  // payment differs.
  const withPayment = (linked: boolean, over: Partial<ExportPayload['fixedExpenses'][number]> = {}): ExportPayload => ({
    ...blob,
    fixedExpenses: [
      ...blob.fixedExpenses,
      { id: 'pay-d1', name: 'Loan payment', amount: 5000, type: 'fixed', ...(linked ? { destinationKind: 'debt', debtId: 'd1' } : {}), ...over },
    ],
  });

  it('debt: a linked expense sets the baseline payment, the extra goes on top', () => {
    const unlinked = derive.debtAnalysis(withPayment(false), 3000, 'avalanche', MONTH);
    const linked = derive.debtAnalysis(withPayment(true), 3000, 'avalanche', MONTH);
    expect(linked.baseline.months).toBeLessThan(unlinked.baseline.months);
    expect(linked.withExtra.months).toBeLessThan(linked.baseline.months);
    // A paused expense pays nothing, so the debt falls back to its minimum.
    expect(derive.debtAnalysis(withPayment(true, { automationPaused: true }), 3000, 'avalanche', MONTH).baseline)
      .toEqual(unlinked.baseline);
  });

  it('debt: a deferred loan reports the payment it gets now, as the plan pays it', () => {
    // d1 (2 000/mo minimum) made interest-free until 2027-01, after MONTH.
    const deferred = (b: ExportPayload): ExportPayload =>
      ({ ...b, debts: b.debts!.map((d) => (d.id === 'd1' ? { ...d, interestFreeUntil: '2027-01' } : d)) });
    const pay = (b: ExportPayload, m = MONTH) =>
      derive.debtAnalysis(deferred(b), 0, 'avalanche', m).debts.find((d) => d.id === 'd1')?.monthlyPayment;
    expect(pay(blob)).toBe(0);
    expect(pay(withPayment(true))).toBe(5000);
    const linked = derive.debtAnalysis(deferred(withPayment(true)), 0, 'avalanche', MONTH);
    expect(linked.baseline.balanceSeries[1].total).toBeLessThan(linked.baseline.balanceSeries[0].total);
    // Once the deferment is over, the payment is the minimum or the larger link.
    expect(pay(blob, '2027-01')).toBe(2000);
    expect(pay(withPayment(true), '2027-01')).toBe(5000);
  });

  it('what-if extra debt payment: starts from the linked payment, not the minimum', () => {
    // 200 000 at 0 %: 40 months at 5 000, 25 with 3 000 extra; 100 at the 2 000 minimum.
    const linked = derive.whatIfExtraDebtPayment(withPayment(true), 'd1', 3000);
    expect(linked.baseMonths).toBe(40);
    expect(linked.extraMonths).toBe(25);
    expect(derive.whatIfExtraDebtPayment(withPayment(false), 'd1', 3000).baseMonths).toBe(100);
  });

  it('what-if extra debt payment: a debt stored without rate or payment gives finite figures', () => {
    // The MCP reads the blob unsanitized, so these fields can be absent.
    const raw = { ...blob, debts: [{ id: 'dx', name: 'Loan', type: 'other', balance: 12000 }] } as unknown as ExportPayload;
    const r = derive.whatIfExtraDebtPayment(raw, 'dx', 1000);
    // 12 000 at 0 % with 1 000 a month: paid off in 12 months.
    expect(r.extraMonths).toBe(12);
    expect(r.extraInterest).toBe(0);
    expect(r.debt.rate).toBe(0);
    const noBalance = { ...blob, debts: [{ id: 'dy', name: 'Loan', type: 'other', rate: 5, minPayment: 100 }] } as unknown as ExportPayload;
    expect(derive.totalNonMortgageDebt(noBalance)).toBe(0);
    expect(derive.whatIfExtraDebtPayment(noBalance, 'dy', 1000).debt.balance).toBe(0);
  });

  it('debt: an unknown payment is flagged in the analysis, the what-if and assets & debts', () => {
    const flagged: ExportPayload = {
      ...blob,
      debts: [{ id: 'dx', name: 'Loan', type: 'other', balance: 12000, rate: 5, minPayment: 0, minPaymentUnknown: true }, ...blob.debts!],
    };
    const a = derive.debtAnalysis(flagged, 0, 'avalanche', MONTH);
    expect(a.debts.find((d) => d.id === 'dx')?.minPaymentUnknown).toBe(true);
    expect(a.debts.find((d) => d.id === 'd1')).toMatchObject({ minPaymentUnknown: false, monthlyPayment: 2000 });
    expect(derive.whatIfExtraDebtPayment(flagged, 'dx', 1000).debt.minPaymentUnknown).toBe(true);
    expect(derive.assetsAndDebts(flagged).debts?.find((d) => d.id === 'dx')?.minPaymentUnknown).toBe(true);
  });

  it('debt: a raw blob debt with no payment stored reads as unknown, a linked one does not', () => {
    // The MCP reads the blob without sanitizePayload, so minPayment can be absent.
    const raw = { ...blob, debts: [{ id: 'dx', name: 'Loan', type: 'other', balance: 12000, rate: 5 }] } as unknown as ExportPayload;
    expect(derive.debtAnalysis(raw, 0, 'avalanche', MONTH).debts[0]).toMatchObject({ monthlyPayment: 0, minPaymentUnknown: true });
    expect(derive.whatIfExtraDebtPayment(raw, 'dx', 1000).debt.minPaymentUnknown).toBe(true);
    expect(derive.assetsAndDebts(raw).debts?.[0].minPaymentUnknown).toBe(true);
    // A linked fixed expense pays it: known everywhere, at the linked amount.
    const linked = {
      ...raw,
      debts: [{ id: 'dx', name: 'Loan', type: 'other', balance: 12000, rate: 5, minPaymentUnknown: true }],
      fixedExpenses: [...blob.fixedExpenses, { id: 'pay-dx', name: 'Loan payment', amount: 1500, type: 'fixed', destinationKind: 'debt', debtId: 'dx' }],
    } as unknown as ExportPayload;
    expect(derive.debtAnalysis(linked, 0, 'avalanche', MONTH).debts[0]).toMatchObject({ monthlyPayment: 1500, minPaymentUnknown: false });
    expect(derive.whatIfExtraDebtPayment(linked, 'dx', 1000).debt.minPaymentUnknown).toBe(false);
    expect(derive.assetsAndDebts(linked).debts?.[0].minPaymentUnknown).toBeUndefined();
  });

  it('debt: the payoff plan treats a broken stored balance as 0, not a string to add', () => {
    const raw = { ...blob, debts: [{ id: 'dx', name: 'Loan', type: 'other', balance: '12000', rate: 5, minPayment: 1000 }] } as unknown as ExportPayload;
    const a = derive.debtAnalysis(raw, 0, 'avalanche', MONTH);
    expect(a.baseline.balanceSeries.every((p) => typeof p.total === 'number' && Number.isFinite(p.total))).toBe(true);
    expect(a.baseline).toMatchObject({ months: 0, totalInterest: 0, feasible: true });
  });

  it('assets & debts: a stored unknown-payment mark goes when a linked expense pays the debt', () => {
    const linked = {
      ...blob,
      debts: [{ id: 'dx', name: 'Loan', type: 'other', balance: 12000, rate: 5, minPayment: 0, minPaymentUnknown: true }],
      fixedExpenses: [...blob.fixedExpenses, { id: 'pay-dx', name: 'Loan payment', amount: 1500, type: 'fixed', destinationKind: 'debt', debtId: 'dx' }],
    } as ExportPayload;
    const d = derive.assetsAndDebts(linked).debts?.[0];
    expect(d && 'minPaymentUnknown' in d).toBe(false);
    // The stored row is otherwise as stored: the payment stays the entered 0.
    expect(d?.minPayment).toBe(0);
  });

  it('savings & goals: exposes both emergency-fund measures and goal progress', () => {
    const g = derive.savingsAndGoals(blob, MONTH);
    expect(g.emergencyFund.vsEssentialRunway.monthsCovered).toBeCloseTo(120000 / 15200, 4);
    expect(g.emergencyFund.vsTotalFixed.monthsCovered).toBeCloseTo(120000 / 15350, 4);
    // The monthly amounts behind each months-covered figure.
    expect(g.emergencyFund.monthlyTotalFixed).toBe(15350);
    expect(g.emergencyFund.monthlyEssential).toBe(15200);
    const goal = g.goals[0];
    expect(goal.current).toBe(120000); // source bufferAccount
    expect(goal.progressPct).toBe(20); // 120000 / 600000
  });

  it('savings & goals: a net-worth goal counts all debt, and every tracked goal gets a pace', () => {
    const snapAt = (bufferAccount: number) =>
      ({ assets: { ...blob.assets, bufferAccount }, debts: blob.debts } as unknown as NonNullable<ExportPayload['balanceSnapshots']>[string]);
    const b: ExportPayload = {
      ...blob,
      goals: [
        { id: 'nw', name: 'Net worth', target: 5_000_000, source: 'totalEquity' },
        { id: 'buf', name: 'Buffer', target: 600_000, source: 'bufferAccount' },
      ],
      balanceSnapshots: { '2026-04': snapAt(100000), '2026-05': snapAt(110000) },
    };
    const g = derive.savingsAndGoals(b, MONTH);
    // As the Goals card: net worth after the non-mortgage debt, not equity before it.
    expect(g.goals[0].current).toBe(Math.round(derive.netWorth(b, MONTH)));
    // The buffer grew 10 000 a month in the snapshots; before, only a net-worth goal had a pace.
    expect(g.goals[1].pace.monthlyPace).toBeCloseTo(10000, 0);
  });

  it('savings & goals: the emergency fund counts only the buffer not set aside', () => {
    const b: ExportPayload = {
      ...blob,
      assets: {
        ...blob.assets,
        bufferEarmarks: [
          { id: 'e1', label: 'Holiday-pay deduction', amount: 30000, until: '2027-06' },
          { id: 'e2', label: 'Old tax bill', amount: 5000, until: '2026-05' }, // ended before MONTH
        ],
      },
    };
    const g = derive.savingsAndGoals(b, MONTH);
    expect(g.bufferAccount).toBe(120000);
    expect(g.bufferEarmarked).toBe(30000);
    expect(g.bufferFree).toBe(90000);
    expect(g.bufferEarmarks.map((e) => e.active)).toEqual([true, false]);
    expect(g.emergencyFund.vsEssentialRunway.monthsCovered).toBeCloseTo(90000 / 15200, 4);
    expect(g.emergencyFund.vsTotalFixed.monthsCovered).toBeCloseTo(90000 / 15350, 4);
    // The goal on the buffer still tracks the whole balance.
    expect(g.goals[0].current).toBe(120000);
  });

  it('debt: rateStatus, the interest-free warning and the paid-in-full balance', () => {
    const b: ExportPayload = {
      ...blob,
      debts: [
        { id: 'free', name: 'Sofa', type: 'consumer', balance: 20000, rate: 19.9, minPayment: 1000, interestFreeUntil: '2026-08' },
        { id: 'unk', name: 'Loan', type: 'other', balance: 10000, rate: 0, minPayment: 500, rateUnknown: true },
        { id: 'card', name: 'Card', type: 'credit_card', balance: 8000, rate: 0, minPayment: 0, revolving: true },
      ],
    };
    const a = derive.debtAnalysis(b, 0, 'avalanche', MONTH);
    expect(a.debts.find((d) => d.id === 'free')).toMatchObject({
      rateStatus: 'interestFree', interestFreeUntil: '2026-08', interestFreeEndsInMonths: 2, monthlyPayment: 1000,
    });
    expect(a.debts.find((d) => d.id === 'unk')).toMatchObject({ rateStatus: 'unknown', interestFreeEndsInMonths: null });
    expect(a.debts.find((d) => d.id === 'card')).toMatchObject({ rateStatus: 'known', revolving: true });
    expect(a.totalBalance).toBe(38000);
    expect(a.paidInFullBalance).toBe(8000);
    // The card stays out of the plan: only the two others are paid down.
    expect(a.baseline.balanceSeries[0].total).toBe(30000);
    // Not a warning any more once the period is further out.
    expect(derive.debtAnalysis(b, 0, 'avalanche', '2026-01').debts[0].interestFreeEndsInMonths).toBeNull();
    // The stored rows carry the status too.
    expect(derive.assetsAndDebts(b, MONTH).debts?.map((d) => d.rateStatus)).toEqual(['interestFree', 'unknown', 'known']);
  });

  it('debt: an unknown rate is flagged per debt and makes the plan partial', () => {
    const debts: NonNullable<ExportPayload['debts']> = [
      { id: 'known', name: 'Car', type: 'other', balance: 50000, rate: 8, minPayment: 2000 },
      { id: 'unk', name: 'Loan', type: 'other', balance: 10000, rate: 0, minPayment: 500, rateUnknown: true },
      // Interest-free now, the rate after the period not known.
      { id: 'freeUnk', name: 'Sofa', type: 'consumer', balance: 20000, rate: 0, minPayment: 1000, interestFreeUntil: '2027-01', rateUnknown: true },
      { id: 'card', name: 'Card', type: 'credit_card', balance: 8000, rate: 0, minPayment: 0, revolving: true, rateUnknown: true },
    ];
    const a = derive.debtAnalysis({ ...blob, debts }, 0, 'avalanche', MONTH);
    expect(a.planPartial).toBe(true);
    expect(a.debts.map((d) => [d.id, d.rateUnknown])).toEqual([
      ['known', false], ['unk', true], ['freeUnk', true], ['card', false],
    ]);
    expect(a.debts.find((d) => d.id === 'freeUnk')?.rateStatus).toBe('interestFree');
    // Only known rates (or an unknown rate on a paid-off or revolving debt): complete.
    const complete = debts.map((d) => (d.id === 'unk' || d.id === 'freeUnk' ? { ...d, balance: 0 } : d));
    expect(derive.debtAnalysis({ ...blob, debts: complete }, 0, 'avalanche', MONTH).planPartial).toBe(false);
  });

  it('recommendations: the buffer target counts only the buffer not set aside', () => {
    const b: ExportPayload = {
      ...blob,
      assets: { ...blob.assets, bufferEarmarks: [{ id: 'e1', label: 'Holiday-pay deduction', amount: 30000, until: '2027-06' }] },
    };
    const r = derive.recommendations(b, MONTH).bufferTarget;
    expect(r.monthsCovered).toBe(Math.round((90000 / 15200) * 10) / 10);
  });

  it('savings & goals and recommendations: an unset risk profile keeps the 3 to 6 month band', () => {
    const unset = { ...blob, profile: { name: 'A' } } as ExportPayload;
    const medium = { ...blob, profile: { name: 'A', riskProfile: 'medium', incomeStability: 'stable' } } as ExportPayload;
    const g = derive.savingsAndGoals(unset, MONTH);
    expect(g.emergencyFund.vsTotalFixed).toMatchObject({ minMonths: 3, targetMonths: 6 });
    expect(g.emergencyFund.vsEssentialRunway).toMatchObject({ minMonths: 3, targetMonths: 6 });
    expect(g.emergencyFund.riskProfile).toBeNull();
    // 'medium' + 'stable' give the same numbers as unset.
    const { riskProfile: _a, incomeStability: _b, ...unsetRest } = g.emergencyFund;
    const { riskProfile: _c, incomeStability: _d, ...mediumRest } = derive.savingsAndGoals(medium, MONTH).emergencyFund;
    expect(mediumRest).toEqual(unsetRest);
    const r = derive.recommendations(unset, MONTH).bufferTarget;
    expect(r).toMatchObject({ riskProfile: null, incomeStability: null, minMonths: 3, targetMonths: 6, minAmount: 3 * 15200 });
    expect(r.monthsCovered).toBeCloseTo(120000 / 15200, 1);
    expect(derive.overview(unset, MONTH).profile).toMatchObject({ riskProfile: null, incomeStability: null });
  });

  it('savings & goals and recommendations: the risk profile and variable income move the buffer band', () => {
    const withProfile = (riskProfile: string, incomeStability?: string) =>
      ({ ...blob, profile: { riskProfile, incomeStability } }) as ExportPayload;
    // Buffer 120 000 over 15 200 essential is about 7.9 months.
    const low = derive.recommendations(withProfile('low'), MONTH).bufferTarget;
    expect(low).toMatchObject({ minMonths: 6, targetMonths: 9, status: 'adequate', shortfallToMin: 0 });
    const high = derive.recommendations(withProfile('high'), MONTH).bufferTarget;
    expect(high).toMatchObject({ minMonths: 3, targetMonths: 4, status: 'strong' });
    const lowVariable = derive.recommendations(withProfile('low', 'variable'), MONTH).bufferTarget;
    expect(lowVariable).toMatchObject({ riskProfile: 'low', incomeStability: 'variable', minMonths: 9, targetMonths: 12, status: 'low' });
    expect(lowVariable.shortfallToMin).toBe(9 * 15200 - 120000);
    expect(lowVariable.recommendation.action).toBe('build');
    const g = derive.savingsAndGoals(withProfile('low', 'variable'), MONTH).emergencyFund;
    expect(g.vsEssentialRunway).toMatchObject({ minMonths: 9, targetMonths: 12, status: 'low' });
    // The advice follows the app's measure (essential expenses), as bufferTarget does.
    expect(g.vsEssentialRunway.recommendation).toEqual(lowVariable.recommendation);
    expect(g.vsTotalFixed).not.toHaveProperty('recommendation');
  });

  it('housing: the second-home portfolio stacks onto the mortgage you keep', () => {
    const b: ExportPayload = {
      ...blob,
      secondHomeScenarios: [{ id: 'sh1', name: 'Flat', ...DEFAULT_SECOND_HOME_SCENARIO, committed: true }],
    };
    const p = derive.housing(b, MONTH).secondHome.portfolio;
    const debtWithout = p.cumulativeDebt - p.totalLoan;
    expect(debtWithout).toBe(b.assets.houseDebt + lendingDebtTotal(b.debts ?? []));
  });

  it('assets: no BSU room once the BSU is used, as the Formue page', () => {
    expect(derive.assetsAndDebts(blob, MONTH).bsuRoom).not.toBeNull();
    expect(derive.assetsAndDebts({ ...blob, assets: { ...blob.assets, bsu: 0, bsuUsed: true } }, MONTH).bsuRoom).toBeNull();
  });

  it('recommendations: buffer before a planned job change and glide paths for portfolio goals', () => {
    const plan = (b: ExportPayload) => derive.recommendations(b, MONTH);
    const nextMonth = (k: number) => {
      const [y, m] = MONTH.split('-').map(Number);
      const total = y * 12 + (m - 1) + k;
      return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
    };
    const base = { ...blob, jobs: [], goals: [] } as ExportPayload;
    expect(plan(base).incomeChangeBuffer).toBeNull();
    expect(plan(base).goalGlidePaths).toEqual([]);
    const planned = {
      ...base,
      profile: { riskProfile: 'low' },
      jobs: [{ id: 'j2', startDate: nextMonth(6), endDate: null, employer: 'Own AS', role: 'Owner', contractedHoursPerWeek: 37.5 }],
      goals: [
        { id: 'g1', name: 'House', target: 50_000_000, source: 'portfolio', deadline: nextMonth(30) },
        { id: 'g2', name: 'Car', target: 100000, source: 'savings', deadline: nextMonth(12) },
      ],
    } as ExportPayload;
    const r = plan(planned);
    // Low risk + variable income: 9 months of the 15 200 essential.
    expect(r.incomeChangeBuffer).toMatchObject({ kind: 'jobStart', changeMonth: nextMonth(6), monthsUntil: 6, minMonths: 9, targetAmount: 9 * 15200 });
    expect(r.incomeChangeBuffer?.shortfall).toBe(9 * 15200 - 120000);
    expect(r.goalGlidePaths).toHaveLength(1);
    expect(r.goalGlidePaths[0]).toMatchObject({ goalId: 'g1', phase: 'shift', glideStartYears: 7, maxEquityPct: 25 });
    // A completed portfolio goal gets no glide path.
    const done = { ...planned, goals: [{ id: 'g1', name: 'Done', target: 1, source: 'portfolio', deadline: nextMonth(30) }] } as ExportPayload;
    expect(plan(done).goalGlidePaths).toEqual([]);
    // Income already marked variable: the normal band covers the change.
    const variable = { ...planned, profile: { riskProfile: 'low', incomeStability: 'variable' } } as ExportPayload;
    expect(plan(variable).incomeChangeBuffer).toBeNull();
  });

  it('unknown stored risk values read as null in every read tool', () => {
    const odd = { ...blob, profile: { riskProfile: 'yolo', incomeStability: 'odd' } } as unknown as ExportPayload;
    expect(derive.overview(odd, MONTH).profile).toMatchObject({ riskProfile: null, incomeStability: null });
    expect(derive.savingsAndGoals(odd, MONTH).emergencyFund).toMatchObject({ riskProfile: null, incomeStability: null, vsTotalFixed: { minMonths: 3, targetMonths: 6 } });
    expect(derive.recommendations(odd, MONTH).bufferTarget).toMatchObject({ riskProfile: null, incomeStability: null, minMonths: 3 });
  });

  it('simulate view what_if prepay_vs_invest returns a winner', () => {
    const r = derive.whatIfPrepayVsInvest(blob, 5000, 15, 7);
    expect(['invest', 'prepay', 'tie']).toContain(r.winner);
  });

  it('simulate view what_if prepay_vs_invest defaults to the saved Forecast scenario', () => {
    const b: ExportPayload = {
      ...blob,
      growthReturnRate: 7,
      forecastAssumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS, a: { ...EMPTY_SCENARIO, returnPct: 4, years: 25 } },
    };
    expect(derive.whatIfPrepayVsInvest(b, 5000)).toEqual(derive.whatIfPrepayVsInvest(b, 5000, 25, 4));
    expect(derive.whatIfPrepayVsInvest(b, 5000)).not.toEqual(derive.whatIfPrepayVsInvest(b, 5000, 15, 7));
  });

  it('simulate view what_if prepay_vs_invest gives the Forecast page answer', () => {
    // A first-time buyer in generic mode: the page uses the planned loan's rate,
    // the flat rate as the deduction, and taxes gains at assets.taxRate.
    const b: ExportPayload = {
      ...blob,
      housingMode: 'first_buyer',
      region: 'generic',
      customTaxRatePct: 30,
      homeowner: { ...blob.homeowner!, rente: 4 },
      loan: { ...blob.loan, rente: 6 },
      assets: { ...blob.assets, taxRate: 37.84 },
    };
    const page = prepayVsInvestFor({
      mortgage: { amortises: false, ratePct: 0 },
      loanRatePct: 6,
      region: 'generic',
      customTaxRatePct: 30,
      investGainsTaxPct: 37.84,
    }, 5000, 7, 15);
    expect(derive.whatIfPrepayVsInvest(b, 5000, 15, 7)).toEqual(page);
    expect(page.afterTaxMortgageRatePct).toBeCloseTo(6 * 0.7, 6);
  });
});

/** Every number reachable in a tool payload is finite (no NaN/Infinity leaking into money math). */
function assertFinite(value: unknown, path = '$'): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} = ${value}`).toBe(true);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => assertFinite(v, `${path}[${i}]`));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) assertFinite(v, `${path}.${k}`);
  }
}

describe('derive: salary, pension, forecast, housing, transactions', () => {
  const blob = fullFixture();
  // The four keys the server requires and nothing else: a brand-new user.
  const empty = {
    income: 0,
    fixedExpenses: [],
    dailyTransactions: [],
    assets: {
      portfolio: 0, unrealizedGain: 0, taxRate: 0, crypto: 0, cryptoUnrealizedGain: 0, cryptoTaxRate: 0,
      bsu: 0, savings: 0, houseValue: 0, houseDebt: 0, bufferAccount: 0,
    },
  } as unknown as ExportPayload;

  const tools = {
    overview: (b: ExportPayload) => derive.overview(b, MONTH),
    budgetSummary: (b: ExportPayload) => derive.budgetSummary(b, MONTH),
    recommendations: (b: ExportPayload) => derive.recommendations(b, MONTH),
    salaryAndTax: (b: ExportPayload) => derive.salaryAndTax(b, MONTH),
    pensionSummary: (b: ExportPayload) => derive.pensionSummary(b, MONTH),
    forecast: (b: ExportPayload) => derive.forecast(b, {}, MONTH),
    mortgage: (b: ExportPayload) => derive.mortgage(b, MONTH),
    housing: (b: ExportPayload) => derive.housing(b, MONTH),
    employerCost: (b: ExportPayload) => derive.employerCost(b, MONTH),
    companyModel: (b: ExportPayload) => derive.companyModelSummary(b, MONTH),
    simulateCompany: (b: ExportPayload) => derive.simulateCompany(b, { levers: { utilizationPp: -5 } }, MONTH),
    assetsAndDebts: (b: ExportPayload) => derive.assetsAndDebts(b),
    queryTransactions: (b: ExportPayload) => derive.queryTransactions(b, {}),
  };

  for (const [name, fn] of Object.entries(tools)) {
    it(`${name}: finite numbers on the full fixture and on an empty blob`, () => {
      assertFinite(fn(blob));
      assertFinite(fn(empty));
    });
  }

  it('salary & tax: the mortgage-interest deduction lowers the tax on the salary', () => {
    const s = derive.salaryAndTax(blob, '2026-07');
    expect(s.grossAnnual).toBe(720000);
    expect(s.activeJobs).toHaveLength(1);
    // The year's interest on the homeowner loan, deducted from alminnelig inntekt.
    const interest = interestOf2026(2500000);
    expect(s.annualMortgageInterestDeduction).toBe(Math.round(interest));
    // The tax is on salary plus the year's holiday pay above it, as the budget's.
    expect(s.holidaySurplusAnnual).toBe(Math.round(derive.holidaySurplus(blob, 2026)));
    const noDeduction = calcTaxByRegion(720000 + derive.holidaySurplus(blob, 2026), 'no', 37.84, 15000, 0, 0, 2026);
    expect(noDeduction.totalTax - s.tax!.totalTax).toBeCloseTo(interest * 0.22, 0);
    expect(s.netMonthlyOverridden).toBe(false);
    expect(s.payslip).toBeNull();
  });

  it('salary & tax: the restskatt estimate counts the BSU credit in expected tax', () => {
    const withBsu = (contribution: number) => {
      const b = fullFixture();
      b.housingMode = 'first_buyer';
      b.pension = { ...b.pension, birthYear: new Date().getFullYear() - 25 } as ExportPayload['pension'];
      b.assets = { ...b.assets, bsuAnnualContribution: contribution };
      b.payslips = {
        '2026-01': { gross: 60000, tax: 18000, net: 42000, base: 60000 },
        '2026-02': { gross: 60000, tax: 18000, net: 42000, base: 60000 },
      };
      return derive.salaryAndTax(b, '2026-07').restskatt!;
    };
    // 10% of a 27 500 kr contribution comes off the year's tax.
    expect(withBsu(0).expectedAnnualTax - withBsu(27500).expectedAnnualTax).toBeCloseTo(2750, 0);
  });

  it('net income counts holiday pay above salary as taxed income', () => {
    const withSats = (sats: number) => {
      const b = fullFixture();
      b.employerCostConfig = { ...DEFAULT_EMPLOYER_COST_CONFIG, ...b.employerCostConfig, feriepengesatsPct: sats };
      return b;
    };
    const surplus = derive.holidaySurplus(withSats(12), 2026);
    expect(surplus).toBeGreaterThan(0);
    const gain = (derive.netMonthlyFor(withSats(12), '2026-03') - derive.netMonthlyFor(withSats(0), '2026-03')) * 12;
    // The surplus arrives net of tax at the marginal rate: more than nothing, less than all of it.
    expect(gain).toBeGreaterThan(surplus * 0.4);
    expect(gain).toBeLessThan(surplus);
  });

  it('budget: a month on the tax card is that month\'s take-home on the card, also in the cashflow', () => {
    const b = fullFixture();
    b.region = 'no';
    b.employerCostConfig = { ...DEFAULT_EMPLOYER_COST_CONFIG, ...b.employerCostConfig, feriepengesatsPct: 12 };
    b.taxCard = { kind: 'table', table: '8130', year: 2026 };
    b.monthlyIncomes = {};
    b.payslips = {};
    const dec = derive.netMonthlyFor(b, '2026-12');
    const oct = derive.netMonthlyFor(b, '2026-10');
    // Half trekk in December, none in June: both above a normal month.
    expect(dec).toBeGreaterThan(oct);
    expect(derive.netMonthlyFor(b, '2026-06')).toBeGreaterThan(oct);
    expect(derive.budgetSummary(b, '2026-12').monthlyNetIncome).toBe(dec);
    // The cashflow does not shape the card's June and December a second time.
    const rows = derive.budgetSummary(b, '2026-12').cashflowLast12;
    expect(rows.find((r) => r.month === '2026-06')?.income).toBe(derive.netMonthlyFor(b, '2026-06'));
    expect(rows.find((r) => r.month === '2026-10')?.income).toBe(oct);
    // Yearly views use the card year's mean, so June and December do not inflate them.
    const steady = { ...b, salaries: b.salaries?.filter((s) => s.effectiveDate <= '2026-01') };
    const mean = Array.from({ length: 12 }, (_, i) => derive.netMonthlyFor(steady, `2026-${String(i + 1).padStart(2, '0')}`))
      .reduce((s, v) => s + v, 0) / 12;
    for (const m of ['2026-06', '2026-10', '2026-12']) expect(derive.projectionIncome(steady, m)).toBeCloseTo(mean, 0);
    b.forecastAssumptions = undefined;
    expect(derive.forecast(b, {}, '2026-06').scenario.savingsPct).toBe(derive.forecast(b, {}, '2026-10').scenario.savingsPct);
    // A steady salary on the card is neither irregular nor short in a normal month.
    const stats = derive.incomeStats(steady, '2026-12');
    expect(stats.volatility).toBeLessThan(0.15);
    expect(stats.typical).toBeCloseTo(oct, -1);
  });

  it('salary & tax: a job change pays the old job\'s holiday pay at exit', () => {
    const b = fullFixture();
    b.region = 'no';
    b.employerCostConfig = { ...DEFAULT_EMPLOYER_COST_CONFIG, ...b.employerCostConfig, feriepengesatsPct: 12 };
    b.jobs = [
      { id: 'old', startDate: '2024-01', endDate: '2026-03', employer: 'Old AS', role: '', contractedHoursPerWeek: 37.5 },
      { id: 'new', startDate: '2026-04', endDate: null, employer: 'New AS', role: '', contractedHoursPerWeek: 37.5 },
    ];
    b.salaries = [
      { id: 's1', jobId: 'old', effectiveDate: '2024-01', grossAnnual: 600000, changeType: 'initial' },
      { id: 's2', jobId: 'new', effectiveDate: '2026-04', grossAnnual: 700000, changeType: 'job_change' },
    ];
    const s = derive.salaryAndTax(b, '2026-07');
    expect(s.holidayPay).toMatchObject({
      junePay: 0,
      juneDeduction: Math.round((700000 * 5) / 52),
      deductionGap: Math.round((700000 * 5) / 52),
      exitPayouts: [{ jobId: 'old', employer: 'Old AS', month: '2026-03', amount: 90000 }],
      jobChange: true,
    });
    expect(s.holidaySurplusAnnual).toBe(Math.round(90000 - (700000 * 5) / 52));
    // The forecast's next year: the new employer pays on its 9 months only, so
    // less than a job held all year at the same salary.
    const held = structuredClone(b);
    held.jobs = [held.jobs![1]];
    held.salaries = [{ id: 's2', jobId: 'new', effectiveDate: '2024-01', grossAnnual: 700000, changeType: 'initial' }];
    const next = (x: ExportPayload) => derive.forecast(x, { raisePct: 0 }, '2026-07').projection[1].net;
    expect(next(b)).toBeLessThan(next(held));
  });

  it('forecast year one nets the same as the budget income times twelve', () => {
    const b = fullFixture();
    delete b.monthlyIncomes;
    expect(derive.holidaySurplus(b, 2026)).toBeGreaterThan(0);
    const year0 = derive.forecast(b, {}, '2026-03').projection[0];
    expect(Math.abs(year0.net - derive.netMonthlyFor(b, '2026-03') * 12)).toBeLessThanOrEqual(12);
  });

  it('salary & tax: no salary entries means no invented tax breakdown', () => {
    const b = fullFixture();
    b.salaries = [];
    const s = derive.salaryAndTax(b, '2026-07');
    expect(s.grossAnnual).toBe(0);
    expect(s.tax).toBeNull();
    expect(s.marginalTaxRatePct).toBeNull();
    expect(s.netMonthlyDerived).toBe(60000); // the static income
  });

  it('salary & tax: an override wins as effective income and the payslip is surfaced', () => {
    const s = derive.salaryAndTax(blob, MONTH);
    expect(s.netMonthlyOverridden).toBe(true);
    expect(s.netMonthlyEffective).toBe(60000);
    expect(s.payslip?.gross).toBe(78000);
  });

  it('net income folds in a budget-opted bonus after tax, only in its month', () => {
    const b = fullFixture();
    b.bonuses = [{ id: 'b1', date: '2026-07-15', amount: 30000, type: 'annual', includeInBudget: true }];
    const base = derive.netMonthlyFor(fullFixture(), '2026-07');
    const withBonus = derive.netMonthlyFor(b, '2026-07');
    expect(withBonus).toBeGreaterThan(base);
    expect(withBonus - base).toBeLessThan(30000); // taxed
    expect(derive.netMonthlyFor(b, '2026-08')).toBe(base);
  });

  it('budget summary honours a one-month saving adjustment', () => {
    const b = fullFixture();
    expect(derive.budgetSummary(b, MONTH).monthlySavings).toBe(2000);
    expect(derive.budgetSummary(b, MONTH).monthAdjustment).toBeNull();
    b.savingsMonthOverrides = { [MONTH]: 500 };
    const adjusted = derive.budgetSummary(b, MONTH);
    expect(adjusted.monthlySavings).toBe(500);
    expect(adjusted.monthAdjustment).toBe(500);
    // fixed 21350 + the adjusted 500 saving
    expect(adjusted.totalFixedExpenses).toBe(21850);
  });

  it('pension: a partial stored pension is merged over the defaults, as the app does', () => {
    const b = fullFixture();
    b.pension = { otpBalance: 100000 } as ExportPayload['pension'];
    const p = derive.pensionSummary(b, MONTH);
    assertFinite(p);
    if (!p.configured) throw new Error('expected a configured pension');
    expect(p.otpAnnualContribution).toBe(36000); // 720000 * 5% default employer share
  });

  it('pension: the year\'s bonuses join the OTP base only when the scheme counts them', () => {
    const b = fullFixture();
    b.pension = { otpBalance: 100000, otpIncludesBonuses: true } as ExportPayload['pension'];
    const p = derive.pensionSummary(b, MONTH);
    if (!p.configured) throw new Error('expected a configured pension');
    expect(p.otpAnnualContribution).toBe(37500); // (720000 + 30000 bonus) * 5%
    expect(p.otpIncludesBonuses).toBe(true);
    expect(p.otpBase).toBe(750000);
    // No 2025 bonuses in the fixture, so the recurring estimate adds nothing.
    expect(p.otpProjectionBase).toBe(720000);
  });

  it('pension: overtime joins the OTP base when counted, only from the linked job, and an unknown link reads as unset', () => {
    const b = fullFixture();
    b.pension = { otpBalance: 100000, otpIncludesOvertime: true, otpJobId: 'j1' } as ExportPayload['pension'];
    const p = derive.pensionSummary(b, MONTH);
    if (!p.configured) throw new Error('expected a configured pension');
    expect(p.otpIncludesOvertime).toBe(true);
    expect(p.otpJobId).toBe('j1');
    expect(p.otpBase).toBe(725000);                 // 720000 + ot1 (5000, on j1)
    expect(p.otpAnnualContribution).toBe(36250);
    b.overtime = [...(b.overtime ?? []), { id: 'ot2', date: '2026-05-01', hours: 4, amount: 2000, jobId: 'j2' }];
    const linked = derive.pensionSummary(b, MONTH);
    if (!linked.configured) throw new Error('expected a configured pension');
    expect(linked.otpBase).toBe(725000);            // j2's overtime is left out
    b.pension = { otpBalance: 100000, otpIncludesOvertime: true, otpJobId: 'gone' } as ExportPayload['pension'];
    const unknown = derive.pensionSummary(b, MONTH);
    if (!unknown.configured) throw new Error('expected a configured pension');
    expect(unknown.otpJobId).toBeNull();
    expect(unknown.otpBase).toBe(727000);           // every job's overtime
  });

  it('pension: on-call can be left out, and last year\'s pay can be the base', () => {
    const b = fullFixture();
    b.jobs![0].onCallAnnual = 24000;
    b.salaries = [...b.salaries!, { id: 'sal2', jobId: 'j1', effectiveDate: '2026-01', grossAnnual: 780000, changeType: 'raise' }];
    const of = (over: object) => {
      b.pension = { otpBalance: 100000, ...over } as ExportPayload['pension'];
      const p = derive.pensionSummary(b, MONTH);
      if (!p.configured) throw new Error('expected a configured pension');
      return p;
    };
    expect(of({})).toMatchObject({ otpBase: 804000, otpIncludesOnCall: true, otpUsesLastYearPay: false, otpJobsWithoutLastYear: [] });
    expect(of({ otpIncludesOnCall: false })).toMatchObject({ otpBase: 780000, otpProjectionBase: 780000, pensionableIncome: 804000 });
    const last = of({ otpUsesLastYearPay: true, otpIncludesBonuses: true });
    expect(last).toMatchObject({ otpBase: 744000, otpProjectionBase: 804000, otpJobsWithoutLastYear: [] });
    expect(last.autoPost.otp.monthly).toBe(3100);
    b.salaries = [{ id: 'sal1', jobId: 'j1', effectiveDate: '2026-02', grossAnnual: 780000, changeType: 'initial' }];
    expect(of({ otpUsesLastYearPay: true })).toMatchObject({ otpBase: 804000, otpJobsWithoutLastYear: ['j1'] });
  });

  it('pension: headline income is in today\'s kroner and equals the inTodaysKroner block', () => {
    const real = derive.pensionSummary(blob, MONTH, 3);
    const flat = derive.pensionSummary(blob, MONTH, 0);
    if (!real.configured || !flat.configured) throw new Error('expected a configured pension');
    expect(real.netPensionMonthly).toBe(real.inTodaysKroner.netMonthly);
    expect(real.replacementRatePct).toBe(real.inTodaysKroner.replacementRatePct);
    expect(real.retirementIncomeAnnual.gross).toBe(real.inTodaysKroner.grossAnnual);
    // Inflation discounts the OTP/IPS payouts, so the headline falls with it.
    expect(real.netPensionMonthly).toBeLessThan(flat.netPensionMonthly);
  });

  it('pension: headline income matches the Pension page for the same blob', () => {
    // The page's pipeline (PensionPage.tsx): the nominal OTP/IPS payout from the
    // projected balance, through retirementIncomeInTodaysKroner, taxed as pension income.
    const inflationPct = 3;
    const b = fullFixture();
    const p = derive.pensionSummary(b, MONTH, inflationPct);
    if (!p.configured) throw new Error('expected a configured pension');
    const last = p.projection[p.projection.length - 1];
    const payoutYears = Math.max(1, p.settings.pensionPayoutYears || 10);
    const income = retirementIncomeInTodaysKroner({
      folketrygdAnnual: p.retirementIncomeAnnual.folketrygd,
      afpAnnual: p.retirementIncomeAnnual.afp,
      otpAnnualPayout: last.otp / payoutYears,
      ipsAnnualPayout: last.ips / payoutYears,
      yearsToRetire: p.yearsToRetire,
      inflationPct,
    });
    const net = calcPensionIncomeTax(income.gross, taxYearNow()).netAnnual;
    // Today's net pay includes the year's holiday pay above salary, as the page's,
    // taxed with the month's year and the budget's deductions.
    const year = Number(MONTH.slice(0, 4));
    const currentNet = derive.taxFor(b, p.pensionableIncome + derive.holidaySurplus(b, year), year).netAnnual;
    expect(Math.abs(p.retirementIncomeAnnual.otp - income.otp)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.retirementIncomeAnnual.gross - income.gross)).toBeLessThanOrEqual(2);
    expect(Math.abs(p.netPensionMonthly - net / 12)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.replacementRatePct - (net / currentNet) * 100)).toBeLessThanOrEqual(0.1);
  });

  it('pension: projects to retirement and taxes the payout as pension income', () => {
    const p = derive.pensionSummary(blob, MONTH);
    if (!p.configured) throw new Error('expected a configured pension');
    expect(p.yearsToRetire).toBe(67 - (2026 - 1990));
    expect(p.projection).toHaveLength(p.yearsToRetire + 1);
    // Within a krone: the reported gross is itself rounded.
    const expectedNet = calcPensionIncomeTax(p.retirementIncomeAnnual.gross, taxYearNow()).netAnnual;
    expect(Math.abs(p.retirementIncomeAnnual.net - expectedNet)).toBeLessThanOrEqual(1);
    expect(derive.pensionSummary(empty, MONTH).configured).toBe(false);
  });

  it('forecast: saved assumptions drive the scenario, overrides win', () => {
    const f = derive.forecast(blob, {}, MONTH);
    expect(f.scenario).toMatchObject({ raisePct: 3, savingsPct: 25, years: 20 });
    expect(f.netWorthHistory.map((h) => h.month)).toEqual(['2026-04', '2026-05', '2026-06']);
    const g = derive.forecast(blob, { years: 5, returnPct: 4 }, MONTH);
    expect(g.scenario).toMatchObject({ years: 5, returnPct: 4 });
    expect(g.projection[g.projection.length - 1].yearIndex).toBe(5);
  });

  it('forecast: a linked expense pays the debt down faster than its minimum', () => {
    // fullFixture's d1 (student loan, 2 000/mo minimum, interest-free until
    // 2027-01). The same expense either pays it or goes nowhere, so only the debt differs.
    const payment = (linked: boolean): ExportPayload => ({
      ...blob,
      fixedExpenses: [
        ...blob.fixedExpenses,
        { id: 'pay-d1', name: 'Loan payment', amount: 5000, type: 'fixed', ...(linked ? { destinationKind: 'debt', debtId: 'd1' } : {}) },
      ],
    });
    const min = derive.forecast(payment(false), { years: 5 }, MONTH).projection;
    const paid = derive.forecast(payment(true), { years: 5 }, MONTH).projection;
    expect(paid[0].netWorth).toBe(min[0].netWorth);
    expect(paid[3].netWorth).toBeGreaterThan(min[3].netWorth);
  });

  it('mortgage: the homeowner loan amortizes to zero over its term', () => {
    const m = derive.mortgage(blob, MONTH);
    expect(m.loanKind).toBe('current');
    expect(m.balance).toBe(2500000);
    expect(m.amortizationByYear).toHaveLength(25);
    expect(m.amortizationByYear[24].balance).toBeCloseTo(0, 0);
    const principal = m.amortizationByYear.reduce((s, y) => s + y.principalPaid, 0);
    expect(principal).toBeCloseTo(2500000, 0);
    expect(m.loanToValuePct).toBe(62.5);
    expect(m.timeline).not.toBeNull();
  });

  it('mortgage: the plan\'s paydown shortens the schedule and the payoff month; none leaves it as it was', () => {
    const b = fullFixture();
    b.housingMode = 'homeowner';
    // A hand-made mortgage expense is the regular instalment: nothing changes.
    const plain = derive.mortgage(b, MONTH);
    b.fixedExpenses = [...b.fixedExpenses, { id: 'i', name: 'Instalment', amount: 15000, type: 'fixed', destinationKind: 'mortgage' }];
    expect(derive.mortgage(b, MONTH)).toEqual(plain);
    expect(plain).not.toHaveProperty('planPaydown');
    b.savingsAllocations = [{ id: 'm', percent: 100, destinationKind: 'mortgage' }];
    b.fixedExpenses = [...b.fixedExpenses, { id: 'p', name: 'Paydown', amount: 4000, type: 'fixed', destinationKind: 'mortgage', allocationId: 'm' }];
    const paid = derive.mortgage(b, MONTH);
    expect(paid.planPaydown?.monthly).toBe(4000);
    // The contract term stays; the paydown's remaining months sit beside it.
    expect(paid.remainingMonths).toBe(plain.remainingMonths);
    expect(paid.timeline).toEqual(plain.timeline);
    expect(paid.planPaydown!.remainingMonths).toBe(plain.remainingMonths - paid.planPaydown!.monthsSaved);
    expect(paid.planPaydown!.contractPayoffMonth).toBe(plain.payoffMonth);
    expect(paid.amortizationByYear).toEqual(calcAmortizationSchedule(2500000, paid.ratePct, 25, 4000));
    expect(paid.amortizationByYear.length).toBeLessThan(plain.amortizationByYear.length);
    expect(paid.totalInterestRemaining).toBeLessThan(plain.totalInterestRemaining);
    expect(paid.payoffMonth! < plain.payoffMonth!).toBe(true);
  });

  it('mortgage: the remaining term counts down while the payment holds', () => {
    // blob = the full fixture: term 25 y entered 2026-06, balance written 2026-06.
    const now = derive.mortgage(blob, MONTH);
    expect(now.remainingMonths).toBe(300);
    expect(now.remainingTerm).toEqual({ years: 25, months: 0 });
    expect(now.payoffMonth).toBe('2051-06');
    const later = derive.mortgage(blob, '2027-09');
    expect(later.remainingMonths).toBe(285);
    expect(later.remainingTerm).toEqual({ years: 23, months: 9 });
    expect(later.payoffMonth).toBe('2051-06');
    expect(later.monthlyPayment).toBe(now.monthlyPayment);
    // The deduction is the interest of the year asked about, so 2027's is lower.
    expect(later.status!.annualTaxDeduction).toBeLessThan(now.status!.annualTaxDeduction);
  });

  it('mortgage: the notified rate becomes the rate from its month on', () => {
    const b = fullFixture();
    b.homeowner = { ...b.homeowner!, rente: 5.5, notifiedRate: 5.7, notifiedRateFrom: '2026-08' };
    const before = derive.mortgage(b, '2026-07');
    expect(before.ratePct).toBe(5.5);
    expect(before.notifiedRate).toEqual({ ratePct: 5.7, from: '2026-08' });
    const after = derive.mortgage(b, '2026-08');
    expect(after.ratePct).toBe(5.7);
    expect(after.notifiedRate).toBeNull();
    expect(after.monthlyPayment).toBeGreaterThan(before.monthlyPayment);
  });

  it('mortgage: a 50 % co-owner halves my share, not the loan or its LTV', () => {
    const b = fullFixture();
    const solo = derive.mortgage(b, MONTH);
    b.assets.coOwners = [{ id: 'coo-1', name: 'Samboer', ownershipPct: 50, since: '2026-01' }];
    const m = derive.mortgage(b, MONTH);
    expect(m.balance).toBe(solo.balance);
    expect(m.monthlyPayment).toBe(solo.monthlyPayment);
    expect(m.loanToValuePct).toBe(solo.loanToValuePct);
    expect(m.ownership).toMatchObject({ ownershipPct: 50, debtSharePct: 50 });
    expect(m.ownership.myHouseDebt).toBe(Math.round(b.assets.houseDebt / 2));
    expect(m.ownership.myHouseValue).toBe(Math.round(b.assets.houseValue / 2));
    expect(m.ownership.myMonthlyPayment).toBe(Math.round((solo.monthlyPayment) / 2));
    expect(m.status!.annualTaxDeduction).toBeCloseTo(solo.status!.annualTaxDeduction / 2, 6);
    // Before `since` the user owned it alone.
    expect(derive.mortgage(b, '2025-12').ownership.ownershipPct).toBe(100);

    const o = derive.overview(b, MONTH);
    expect(o.debt.mortgage).toBe(Math.round(b.assets.houseDebt / 2));
    expect(o.debt.mortgageFullLoan).toBe(b.assets.houseDebt);
    expect(o.debt.debtToIncome.ratio).toBeLessThan(o.debt.debtToIncomeFullLoan.ratio);
  });

  it('co-owners: get_housing view mortgage returns the full stored list, and the active subset separately', () => {
    const b = fullFixture();
    b.assets.coOwners = [
      { id: 'old', name: 'Ex', ownershipPct: 50, since: '2020-01', until: '2026-03' },
      { id: 'new', name: 'Ny', ownershipPct: 30, since: '2026-05' },
    ];
    const m = derive.mortgage(b, MONTH);
    expect(m.ownership.coOwners.map((c) => c.id)).toEqual(['old', 'new']);
    expect(m.ownership.activeCoOwners.map((c) => c.id)).toEqual(['new']);
  });

  it('rentefradrag: none for a first buyer, the current loan when transitioning', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T12:00:00Z') });
    onTestFinished(() => { vi.useRealTimers(); });
    const b = fullFixture();
    b.loan.laanebelop = 4000000; // the planned purchase loan
    b.assets.houseDebt = 1800000;
    b.housingMode = 'first_buyer';
    expect(derive.salaryAndTax(b, '2026-07').annualMortgageInterestDeduction).toBe(0);
    expect(derive.forecast(b, {}, MONTH).projection[0].mortgage).toBe(0);
    b.housingMode = 'transitioning';
    const interest = interestOf2026(1800000);
    expect(derive.salaryAndTax(b, '2026-07').annualMortgageInterestDeduction).toBe(Math.round(interest));
    expect(derive.forecast(b, {}, MONTH).projection[0].mortgage).toBe(1800000);
    // Seen from the year after, a first buyer of today who owned a home then (June's snapshot) keeps the deduction of that year.
    b.housingMode = 'first_buyer';
    vi.setSystemTime(new Date('2027-01-02T12:00:00Z'));
    expect(derive.salaryAndTax(b, '2026-07').annualMortgageInterestDeduction).toBe(Math.round(interestOf2026(2500000)));
    expect(derive.salaryAndTax(b, '2027-01').annualMortgageInterestDeduction).toBe(0);
  });

  // The Dashboard / Assets / Forecast pages project the home's mortgage from
  // FinanceContext `currentMortgage`: the current loan in the owner modes,
  // a first buyer's Assets debt held flat.
  const pageHomeDebt = (b: ExportPayload, years: number) => {
    const h = b.homeowner;
    const m = currentMortgage(b.housingMode, b.assets, { ...h, rente: h?.rente ?? 5.5, nedbetalingstid: h?.nedbetalingstid ?? 25 }, b.transition, MONTH);
    return calcMortgageBalanceByYear(m.balance, m.ratePct, m.paymentTermMonths / 12, years);
  };

  it('forecast: a first buyer\'s Assets debt is held flat, not amortised on the planned loan', () => {
    const b = fullFixture();
    b.housingMode = 'first_buyer';
    b.assets = { ...b.assets, houseValue: 4800000, houseDebt: 3400000, coOwners: [] };
    b.loan = { ...b.loan, rente: 5.65, nedbetalingstid: 25 };
    const rows = derive.forecast(b, { years: 10 }, MONTH).projection;
    expect(rows.every((r) => r.homeDebt === 3400000)).toBe(true);
    expect(rows.every((r) => r.mortgage === 0)).toBe(true);
  });

  it('forecast: transitioning projects the current loan at its own rate and term, not the planned loan', () => {
    const b = fullFixture();
    b.housingMode = 'transitioning';
    b.homeowner = { ...b.homeowner!, rente: 4 };
    b.loan = { ...b.loan, rente: 5.65, nedbetalingstid: 20 };
    const rows = derive.forecast(b, { years: 10 }, MONTH).projection;
    expect(rows.map((r) => r.homeDebt)).toEqual(calcMortgageBalanceByYear(2500000, 4, 25, 10));
    // The mortgage tile is the same series.
    expect(rows.map((r) => r.mortgage)).toEqual(rows.map((r) => r.homeDebt));
  });

  it('forecast: home debt matches the page inputs in every mode, also without a stored term', () => {
    for (const mode of ['first_buyer', 'homeowner', 'transitioning'] as const) {
      const b = fullFixture();
      b.housingMode = mode;
      const rows = derive.forecast(b, { years: 15 }, MONTH).projection;
      expect(rows.map((r) => r.homeDebt)).toEqual(pageHomeDebt(b, 15));
    }
    const old = fullFixture();
    old.housingMode = 'homeowner';
    old.homeowner = { ...old.homeowner!, nedbetalingstid: undefined as unknown as number, nedbetalingstidAsOf: undefined };
    const rows = derive.forecast(old, { years: 15 }, MONTH).projection;
    expect(rows.map((r) => r.homeDebt)).toEqual(calcMortgageBalanceByYear(myHouseDebt(old.assets, MONTH), 5.5, 25, 15));
  });

  it('forecast and asset projection: the plan\'s mortgage paydown is extra principal, at the user\'s share', () => {
    const b = fullFixture();
    b.housingMode = 'homeowner';
    b.assets.coOwners = [{ id: 'c', name: 'Samboer', ownershipPct: 50, since: '2020-01' }];
    b.savingsAllocations = [{ id: 'm', percent: 100, destinationKind: 'mortgage' }];
    b.fixedExpenses = [...b.fixedExpenses, { id: 'p', name: 'Paydown', amount: 4000, type: 'fixed', destinationKind: 'mortgage', allocationId: 'm' }];
    const h = b.homeowner;
    const m = currentMortgage(b.housingMode, b.assets, { ...h, rente: h?.rente ?? 5.5, nedbetalingstid: h?.nedbetalingstid ?? 25 }, b.transition, MONTH);
    // A 'whole' payment pays the user's half down by 2000 a month.
    const expected = calcMortgageBalanceByYear(m.balance, m.ratePct, m.paymentTermMonths / 12, 15, 2000);
    const rows = derive.forecast(b, { years: 15 }, MONTH).projection;
    expect(rows.map((r) => r.homeDebt)).toEqual(expected);
    expect(rows[5].homeDebt).toBeLessThan(pageHomeDebt(b, 15)[5]);
    const points = assetProjection(b, 15, MONTH).points;
    const plain = assetProjection({ ...b, savingsAllocations: [] }, 15, MONTH).points;
    expect(points[5].homeEquity).toBeGreaterThan(plain[5].homeEquity);
  });

  it('forecast: the mortgage tile and the net-worth home debt agree, at the user\'s share', () => {
    for (const mode of ['homeowner', 'transitioning'] as const) {
      const b = fullFixture();
      b.housingMode = mode;
      b.assets.coOwners = [{ id: 'c', name: 'Samboer', ownershipPct: 50, since: '2020-01' }];
      const rows = derive.forecast(b, { years: 15 }, MONTH).projection;
      expect(rows.map((r) => r.mortgage)).toEqual(rows.map((r) => r.homeDebt));
      expect(rows[0].homeDebt).toBe(1250000);
    }
  });

  it('co-owners: rentefradrag and wealth tax use the share', () => {
    const b = fullFixture();
    const solo = { s: derive.salaryAndTax(b, '2026-07'), a: derive.assetsAndDebts(b) };
    b.assets.coOwners = [{ id: 'c', name: 'Samboer', ownershipPct: 50, since: '2020-01' }];
    const s = derive.salaryAndTax(b, '2026-07');
    expect(Math.abs(s.annualMortgageInterestDeduction - solo.s.annualMortgageInterestDeduction / 2)).toBeLessThanOrEqual(1);
    const a = derive.assetsAndDebts(b);
    expect(a.wealthTax!.valuedAssets).toBeLessThan(solo.a.wealthTax!.valuedAssets);
    expect(a.equityBreakdown.houseEquity).toBeCloseTo(solo.a.equityBreakdown.houseEquity / 2, 6);
  });

  it('assets & debts: BSU lifetime room uses total deposited when set, else the balance', () => {
    const b = fullFixture();
    const floor = derive.assetsAndDebts(b).bsuRoom!;
    expect(floor.lifetimeBasis).toBe('balance');
    expect(floor.lifetimeRoomLeft).toBe(300000 - b.assets.bsu);
    b.assets.bsuTotalDeposited = b.assets.bsu - 2000; // 2 000 of the balance is interest
    const exact = derive.assetsAndDebts(b).bsuRoom!;
    expect(exact.lifetimeBasis).toBe('deposits');
    expect(exact.lifetimeRoomLeft).toBe(floor.lifetimeRoomLeft + 2000);
  });

  describe('holdings', () => {
    const imported = (): ExportPayload['holdings'] => ({
      provider: 'nordnet',
      importedAt: '2026-06-10',
      accounts: [
        {
          id: '12345678', type: 'Aksjesparekonto', target: 'portfolio', holdings: [
            { name: 'Global Index', kind: 'fund', isin: 'NO0000000001', currency: 'NOK', quantity: 100.5, value: 60000, cost: 50000, feePct: 0.2 },
            { name: 'Equinor', kind: 'stock', currency: 'NOK', quantity: 10, value: 30000.4, cost: 33000 },
            { name: '', kind: 'cash', value: 10000, cost: 10000 },
          ],
        },
        { id: '99998888', type: 'Pensjonskapitalbevis', target: 'pkb', holdings: [{ name: 'Pension Fund', kind: 'fund', value: 80000, cost: 70000, feePct: 0.5 }] },
        { id: '55554444', type: 'IPS', target: 'ips', holdings: [{ name: 'IPS Fund', kind: 'fund', value: 5000, cost: 4000 }] },
      ],
      history: [{ date: '2026-05-10', value: 95000, cost: 90000 }, { date: '2026-06-10', value: 100000, cost: 93000 }],
      applied: { portfolio: 100000, unrealizedGain: 7000, pkb: 80000 },
    });

    it('assets & debts: holdings are null with no import, and existing fields are unchanged', () => {
      const b = fullFixture();
      const before = derive.assetsAndDebts(b);
      expect(before.holdings).toBeNull();
      b.holdings = imported();
      const after = derive.assetsAndDebts(b);
      expect(after.holdings).not.toBeNull();
      // The import also gives the kind of account the portfolio is in.
      expect(after.portfolioAccount).toMatchObject({ type: 'aksjesparekonto', typeSource: 'import', deposits: null, taxFreeRoom: null });
      expect({ ...after, holdings: null, portfolioAccount: before.portfolioAccount }).toEqual(before);
    });

    it('assets & debts: portfolio positions, totals, allocation, fee and change since the last import', () => {
      const b = fullFixture();
      b.holdings = imported();
      const h = derive.assetsAndDebts(b).holdings!;
      assertFinite(h);
      expect(h.provider).toBe('nordnet');
      expect(h.importedAt).toBe('2026-06-10');
      const p = h.portfolio;
      expect(p.value).toBe(100000);
      expect(p.cost).toBe(93000);
      expect(p.unrealizedGain).toBe(7000);
      // (90000.4 - 83000) / 83000, cash left out.
      expect(p.returnPct).toBe(8.4);
      expect(p.yearlyFundFee).toEqual({ kr: 120, avgPct: 0.2 });
      expect(p.changeSinceLastImport).toEqual({ delta: 5000, from: '2026-05-10', to: '2026-06-10' });
      expect(p.allocationByKind).toEqual([
        { kind: 'fund', value: 60000, sharePct: 60 },
        { kind: 'stock', value: 30000, sharePct: 30 },
        { kind: 'cash', value: 10000, sharePct: 10 },
      ]);
      // Only portfolio accounts: PKB goes to get_pension, IPS is left out here.
      expect(p.positions).toHaveLength(3);
      expect(p.positions[0]).toEqual({
        accountId: '12345678', accountType: 'Aksjesparekonto', name: 'Global Index', kind: 'fund', isin: 'NO0000000001',
        currency: 'NOK', quantity: 100.5, value: 60000, cost: 50000, gain: 10000, returnPct: 20, feePct: 0.2,
      });
      expect(p.positions[1]).toMatchObject({ isin: null, gain: -3000, returnPct: -9.1, feePct: null });
      expect(p.positions[2]).toMatchObject({ kind: 'cash', returnPct: null, quantity: null });
    });

    it('assets & debts: a malformed holdings blob is sanitized, never NaN', () => {
      const b = fullFixture();
      b.holdings = {
        provider: 'nordnet',
        importedAt: '2026-06-10',
        accounts: [
          { id: 'a1', type: 'ASK', target: 'portfolio', holdings: [
            { name: 'Bad', kind: 'fund', value: 'x', cost: 1 },
            { name: 'NoCost', kind: 'weird', value: 1000, cost: null, feePct: NaN, quantity: Infinity },
            null,
          ] },
          { type: 'missing id', target: 'portfolio', holdings: [{ name: 'X', kind: 'fund', value: 5, cost: 5 }] },
          'junk',
        ],
        history: [{ date: 'yesterday', value: 1, cost: 1 }, { date: '2026-06-10', value: NaN, cost: 1 }],
        flows: { unknown: true },
      } as unknown as ExportPayload['holdings'];
      const h = derive.assetsAndDebts(b).holdings!;
      assertFinite(h);
      expect(h.portfolio.positions).toEqual([{
        accountId: 'a1', accountType: 'ASK', name: 'NoCost', kind: 'other', isin: null, currency: null,
        quantity: null, value: 1000, cost: 1000, gain: 0, returnPct: 0, feePct: null,
      }]);
      expect(h.portfolio.changeSinceLastImport).toBeNull();
      expect(h.portfolio.yearlyFundFee).toBeNull();
      // Not an object at all, or no import date: no section.
      b.holdings = 'garbage' as unknown as ExportPayload['holdings'];
      expect(derive.assetsAndDebts(b).holdings).toBeNull();
      b.holdings = { accounts: [], history: [] };
      expect(derive.assetsAndDebts(b).holdings).toBeNull();
    });

    it('pension: rows from abroad count in the balances and the income, and add no key without them', () => {
      const b = fullFixture();
      const none = derive.pensionSummary(b, MONTH);
      if (!none.configured) throw new Error('no pension');
      expect(none).not.toHaveProperty('foreignPayouts');
      expect(none.retirementIncomeAnnual).not.toHaveProperty('foreign');
      b.pension = { ...b.pension!, foreignPensions: [
        { id: 'a', name: 'IRA', country: 'USA', kind: 'account', amount: 100_000, startAge: 70, growthRate: 0, payoutYears: 10, tax: 'free', inWealthTax: true },
        { id: 'i', name: 'State pension', country: 'UK', kind: 'income', amount: 5_000, per: 'month', startAge: 60, tax: 'free' },
      ] };
      const p = derive.pensionSummary(b, MONTH);
      if (!p.configured) throw new Error('no pension');
      expect(p.balanceNow).toBe(none.balanceNow + 100_000);
      expect(p.balanceAtRetirement).toBe(none.balanceAtRetirement + 100_000);
      expect(p.retirementIncomeAnnual).toMatchObject({ foreign: 60_000, gross: none.retirementIncomeAnnual.gross + 60_000 });
      // The tax-free pension still gives trygdeavgift (5.1 %) and a smaller pension tax credit.
      expect(p.retirementIncomeAnnual.net).toBeLessThan(none.retirementIncomeAnnual.net + 60_000 - 3_059);
      expect(p.foreignPayouts?.map((f) => [f.id, f.status])).toEqual([['a', 'later'], ['i', 'paid']]);
      expect(derive.balanceAgesOf(b, MONTH).map((x) => x.path)).toContain('pension.foreignPensions.a.amount');
    });

    it('pension: pkbBalance counts in balanceNow, and the PKB positions are listed as of the import', () => {
      const b = fullFixture();
      const none = derive.pensionSummary(b, MONTH);
      if (!none.configured) throw new Error('expected a configured pension');
      expect(none.pkbBalance).toBe(0);
      expect(none.pkbHoldings).toBeNull();
      b.pension = { ...b.pension!, pkbBalance: 80000 };
      b.holdings = imported();
      const p = derive.pensionSummary(b, MONTH);
      if (!p.configured) throw new Error('expected a configured pension');
      assertFinite(p);
      expect(p.pkbBalance).toBe(80000);
      expect(p.balanceNow).toBe(none.balanceNow + 80000);
      expect(p.pkbHoldings).toMatchObject({ provider: 'nordnet', importedAt: '2026-06-10', value: 80000, cost: 70000, unrealizedGain: 10000, returnPct: 14.3 });
      expect(p.pkbHoldings!.positions.map((x) => x.name)).toEqual(['Pension Fund']);
      // A bad stored PKB balance reads as 0, as otpPotBalance does.
      b.pension = { ...b.pension, pkbBalance: NaN };
      const bad = derive.pensionSummary(b, MONTH);
      if (!bad.configured) throw new Error('expected a configured pension');
      expect(bad.pkbBalance).toBe(0);
      expect(bad.balanceNow).toBe(none.balanceNow);
    });
  });

  it('co-owners: overview reads equity and debt at the same month', () => {
    const b = fullFixture();
    b.assets.coOwners = [{ id: 'c', name: 'Samboer', ownershipPct: 50, since: '2026-05' }];
    const before = derive.overview(b, '2026-04');
    expect(before.equityBreakdown.houseEquity).toBe(b.assets.houseValue - b.assets.houseDebt);
    expect(before.debt.mortgage).toBe(b.assets.houseDebt);
    const after = derive.overview(b, MONTH);
    expect(after.equityBreakdown.houseEquity).toBe((b.assets.houseValue - b.assets.houseDebt) / 2);
  });

  it('no co-owners: every number matches the solo figures', () => {
    const b = fullFixture();
    const before = { o: derive.overview(b, MONTH), f: derive.forecast(b, {}, MONTH), a: derive.assetsAndDebts(b) };
    b.assets.coOwners = [];
    expect(derive.overview(b, MONTH)).toEqual(before.o);
    expect(derive.forecast(b, {}, MONTH)).toEqual(before.f);
    expect(derive.assetsAndDebts(b).wealthTax).toEqual(before.a.wealthTax);
  });

  it('mortgage: outside homeowner mode the loan is a plan, with no LTV or residence metrics', () => {
    const b = fullFixture();
    b.housingMode = 'transitioning';
    const m = derive.mortgage(b, MONTH);
    expect(m.loanKind).toBe('planned');
    expect(m.loanToValuePct).toBeNull();
    expect(m.residence).toBeNull();
  });

  it('mortgage: transitioning returns the current loan and the planned one side by side', () => {
    const b = fullFixture();
    b.housingMode = 'transitioning';
    b.homeowner = { ...b.homeowner!, rente: 4 };
    const m = derive.mortgage(b, MONTH);
    // Existing fields still describe the planned loan: the Bolig page's new loan
    // need after the sale ("Nytt lånebehov"), not the stored laanebelop.
    const need = calcTransitionNewLoan(b.transition!, b.assets.houseDebt, b.loan, ownershipShares(b.assets, MONTH));
    expect(need.newLoanNeeded).not.toBe(b.loan.laanebelop);
    expect(m.loanKind).toBe('planned');
    expect(m.balance).toBe(Math.round(need.newLoanNeeded));
    expect(m.monthlyPayment).toBe(Math.round(need.newMonthlyPayment));
    const c = currentMortgage('transitioning', b.assets, b.homeowner, b.transition, MONTH);
    expect(m.current).toMatchObject({ balance: 2500000, ratePct: 4, remainingMonths: c.remainingMonths, balanceAsOf: '2026-06' });
    expect(m.planned).toMatchObject({
      balance: Math.round(need.newLoanNeeded), ratePct: b.loan.rente, monthlyPayment: Math.round(need.newMonthlyPayment),
    });
    b.housingMode = 'homeowner';
    expect(derive.mortgage(b, MONTH)).toMatchObject({ current: null, planned: null });
  });

  it('mortgage: transitioning with missing sale-cost fields uses the app defaults, not zero proceeds', () => {
    const b = fullFixture();
    b.housingMode = 'transitioning';
    const value = b.transition!.currentHouseValue;
    b.transition = { currentHouseValue: value } as typeof b.transition;
    // The app merges a stored transition slice over its defaults on load.
    const app = { currentHouseValue: value, agentFeePercent: 3, documentFee: 7500, otherSaleCosts: 0, bridgeMonths: 2, bridgeLoanRate: 6.5 };
    const need = calcTransitionNewLoan(app, b.assets.houseDebt, b.loan, ownershipShares(b.assets, MONTH));
    expect(need.equityFromSale).toBeGreaterThan(0);
    expect(derive.mortgage(b, MONTH).balance).toBe(Math.round(need.newLoanNeeded));
  });

  it('mortgage: a planned loan without a rate uses the app default 5.5 %', () => {
    const b = fullFixture();
    b.housingMode = 'first_buyer';
    delete (b.loan as Partial<typeof b.loan>).rente;
    expect(derive.mortgage(b, MONTH).ratePct).toBe(5.5);
  });

  it('housing: manual capacity overrides replace the live inputs', () => {
    const b = fullFixture();
    b.capacityOverrides = { arslonn: 900000, gjeld: null, egenkapital: 1000000 };
    const h = derive.housing(b, MONTH);
    expect(h.borrowingCapacity.inputs).toMatchObject({ grossAnnualIncome: 900000, equity: 1000000 });
    expect(h.borrowingCapacity.inputs.overridden).toEqual({ income: true, debt: false, equity: true });
    // Live debt: student loan 200000 + the credit card counted at its balance (no frame set).
    expect(h.borrowingCapacity.inputs.existingDebt).toBe(240000);
    // 5x income minus existing debt caps the loan.
    expect(h.borrowingCapacity.result.maxDebt).toBe(900000 * 5 - 240000);
    expect(h.secondHome.portfolio.committedCount).toBe(1);
  });

  it('employer cost: solving for rate hits the target margin', () => {
    const e = derive.employerCost(blob, MONTH);
    expect(e.grossAnnual).toBe(720000);
    expect(e.billableHoursPerYear).toBe(1560); // 1950 * 80%
    expect(e.billed.marginPct).toBeCloseTo(20, 0);
  });

  it('employer cost: on-call the plan leaves out has no OTP when the salary comes from the salary page', () => {
    const b = fullFixture();
    b.jobs![0].onCallAnnual = 24000;
    const of = (over: Partial<ExportPayload>, otpIncludesOnCall?: boolean) => {
      const next = { ...b, ...over, pension: { ...b.pension!, otpIncludesOnCall } };
      return { cost: derive.employerCost(next, MONTH).employerCost, ctx: derive.companyContext(next, MONTH) };
    };
    expect(of({}).cost.employerPension).toBe(37200);       // 744000 * 5%
    expect(of({}, true)).toEqual(of({}));
    const without = of({}, false);
    expect(without.cost.employerPension).toBe(36000);      // 720000 * 5%, as the Pension page
    expect(without.cost.gross).toBe(744000);
    expect(without.ctx.ownOtpLeftOut).toBe(24000);
    // A typed salary has no known on-call part.
    expect(of({ employerSalaryOverride: 744000 }, false)).toEqual(of({ employerSalaryOverride: 744000 }));
    // Solving the rate, then the salary or the margin at that rate, gives the same salary back.
    const at = (billing: object, over: Partial<ExportPayload> = {}) => derive.employerCost(
      { ...b, ...over, billingConfig: { ...b.billingConfig!, targetMarginPct: 30, ...billing }, pension: { ...b.pension!, otpIncludesOnCall: false } }, MONTH);
    for (const grossAnnual of [720000, 1000]) {
      const salaries = [{ ...b.salaries![0], grossAnnual }];
      const today = at({ solveFor: 'rate' }, { salaries });
      const billedHourly = today.billing.targetHourly;
      expect(at({ solveFor: 'salary', billedHourly }, { salaries }).grossAnnual).toBe(today.grossAnnual);
      expect(at({ solveFor: 'margin', billedHourly }, { salaries }).fairGrossAtTargetMargin).toBe(today.grossAnnual);
    }
    const typed = { employerSalaryOverride: 800000 };
    const typedRate = at({ solveFor: 'rate' }, typed).billing.targetHourly;
    expect(at({ solveFor: 'salary', billedHourly: typedRate }, typed).grossAnnual).toBe(800000);
  });

  describe('company model', () => {
    const ctx: CompanyContext = {
      year: taxYearNow(), hoursPerDay: 7.5, ownGross: 720000, otpPct: 5,
      costConfig: { ...DEFAULT_EMPLOYER_COST_CONFIG, ...blob.employerCostConfig },
      holidayPayInSalary: true, otpCap: true,
    };

    it('builds the page\'s inputs: gross from the salary system, else the page override', () => {
      expect(derive.companyContext(blob, MONTH)).toEqual({ ...ctx, ownOtpLeftOut: 0 });
      expect(derive.companyContext({ ...blob, employerSalaryOverride: 900000 }, MONTH).ownGross).toBe(900000);
    });

    it('get_company_model: the numbers are calcCompany\'s on the stored model', () => {
      const s = derive.companyModelSummary(blob, MONTH);
      const r = calcCompany(blob.companyModel!, ctx);
      expect(s.mode).toBe('advanced');
      expect(s.model).toEqual(blob.companyModel);
      expect(s.result).toEqual(r);
      expect(s.summary).toMatchObject({
        realCost: r.you.realCost, ownCost: r.you.ownCost, share: r.you.share, breakEvenRate: r.you.breakEvenRate,
        overheadPerBillableHour: r.overheadPerBillableHour, revenue: r.revenue, peopleCost: r.peopleCost,
        bonus: r.bonus, ebit: r.ebit, marginPct: r.marginPct, tax: r.tax,
        breakEvenUtilizationPct: breakEvenUtilization(blob.companyModel!, ctx)!.utilizationPct,
      });
      const base = calcCompany(blob.companyModel!, ctx, NEUTRAL_LEVERS);
      expect(s.vsBaseline.delta.ebit).toBeCloseTo(r.ebit - base.ebit, 6);
      expect(s.vsBaseline.delta.ebit).not.toBe(0); // the fixture's levers are off 0
      const y = youEconomics(blob.companyModel!, ctx, r);
      expect(s.forYou).toEqual({
        revenue: y.revenue, keep: y.keep, keepPct: y.keepPct, fairGross: y.fairGross, ceilingGross: y.ceilingGross,
        salarySharePct: y.salarySharePct, companySalarySharePct: y.companySalarySharePct, raise: y.raise,
        targetMarginPct: y.targetMarginPct, targetIsCompanyPreBonus: true, targetClampedToZero: false, companyPreBonusMarginPct: y.companyPreBonusMarginPct,
      });
      expect(s.forYou.targetMarginPct).toBeCloseTo(r.preBonus / r.revenue * 100, 9);
    });

    it('get_company_model money: the flow, guide and pay are the page\'s', () => {
      const withMoney = { ...blob, companyModel: { ...blob.companyModel!, resale: { cost: 1_000_000, markupPct: 10 }, payoutPct: 30, salaryTarget: { gross: 800_000 } } };
      const s = derive.companyModelSummary(withMoney, MONTH);
      const m = withMoney.companyModel;
      const r = calcCompany(m, ctx);
      expect(s.summary).toMatchObject({ resaleRevenue: r.resaleRevenue, payout: r.payout, kept: r.kept, interest: 0 });
      expect(s.money.equation).toEqual(revenueEquation(r));
      expect(s.money.parts).toEqual(companyFlow(m, ctx, r).parts);
      expect(s.money.parts.reduce((a, p) => a + p.value, 0)).toBeCloseTo(r.revenue, 4);
      expect(s.money.guide.map((g) => g.key)).toContain('markup');
      expect(s.money.pay.target?.gross).toBe(800_000);
      // Pay and the guide use your own figures: the what-if levers do not move them.
      const moved = derive.companyModelSummary({ ...withMoney, companyModel: { ...m, levers: { utilizationPp: 5, ratePct: 10, salaryPct: 0, realizationPp: 0 } } }, MONTH);
      expect(moved.money.pay).toEqual(s.money.pay);
      expect(moved.money.guide).toEqual(s.money.guide);
    });

    it('simulate view company: tries the money settings without saving them', () => {
      const sim = derive.simulateCompany(blob, { depreciation: 500_000, payoutPct: 50 }, MONTH);
      expect(sim.simulatedModel).toMatchObject({ depreciation: 500_000, payoutPct: 50 });
      expect(sim.delta.ebit).toBeLessThan(0);
      expect(sim.simulated.payout).toBeGreaterThan(0);
      expect(blob.companyModel).not.toHaveProperty('depreciation');
    });

    it('get_company_model: no stored model gives the default model, as the app shows it', () => {
      const { companyModel: _omit, ...rest } = blob;
      expect(derive.companyModelSummary(rest, MONTH).model).toEqual(DEFAULT_COMPANY_MODEL);
    });

    it('get_company_model market: the SSB median moved to the model year, or null', () => {
      const raw = { code: '2512', available: true, label: 'Programvareutviklere', year: 2025, median: 912_720, p25: 751_920, p75: 1_089_240, measure: 'AvtaltManedslonn', source: 'ssb-cache' };
      expect(derive.companyMarket('2512', raw, 2026)).toEqual({ code: '2512', year: 2025, median: 912_720, projected: 949_229 });
      expect(derive.companyMarket('2512', null, 2026)).toBeNull();
      expect(derive.companyMarket('2512', { code: '2512', available: false }, 2026)).toBeNull();
    });

    it('simulate view company: matches calcCompany on the same model and saves nothing', () => {
      const input = structuredClone(blob);
      const sim = derive.simulateCompany(input, {
        levers: { ratePct: 5, utilizationPp: 99 },
        groups: [
          { id: 'cg3', remove: true },
          { id: 'cg2', count: 5 },
          { name: 'Juniors', kind: 'delivery', count: 2, avgGross: 600000, billablePct: 80, hourlyRate: 1000 },
        ],
        costs: [{ id: 'cc1', amount: 1_000_000 }, { label: 'Travel', amount: 100000, per: 'company' }],
      }, MONTH);
      expect(input).toEqual(blob); // nothing written to the blob

      const m = sanitizeCompanyModel({
        ...blob.companyModel,
        groups: [
          { ...blob.companyModel!.groups[0] },
          { ...blob.companyModel!.groups[1], count: 5 },
          { id: 'sim-group-3', name: 'Juniors', kind: 'delivery', count: 2, avgGross: 600000, billablePct: 80, hourlyRate: 1000, realizationPct: 100 },
        ],
        costs: [
          { ...blob.companyModel!.costs[0], amount: 1_000_000 },
          ...blob.companyModel!.costs.slice(1),
          { id: 'sim-cost-2', label: 'Travel', amount: 100000, per: 'company' },
        ],
        levers: { ...blob.companyModel!.levers, ratePct: 5, utilizationPp: 99 }, // clamped by the sanitizer
      });
      expect(sim.simulatedModel).toEqual(m);
      expect(m.levers.utilizationPp).toBe(LEVER_RANGES.utilizationPp.max);
      const r = calcCompany(m, ctx);
      expect(sim.simulated).toMatchObject({ realCost: r.you.realCost, ebit: r.ebit, revenue: r.revenue, overheadPerBillableHour: r.overheadPerBillableHour });
      expect(sim.current.ebit).toBe(calcCompany(blob.companyModel!, ctx).ebit);
      expect(sim.delta.ebit).toBeCloseTo(sim.simulated.ebit - sim.current.ebit, 6);
    });

    it('get_company_model and simulate view company give the ranges of the quick setup\'s guesses', () => {
      expect(derive.companyModelSummary(blob, MONTH).ranges).toBeNull();
      const withQuick = {
        ...blob,
        companyModel: buildModelFromAnswers(QUICK_DEFAULTS, sanitizeCompanyModel(blob.companyModel), { uncertain: ['salary'], dontKnow: ['office'] }),
      };
      const s = derive.companyModelSummary(withQuick, MONTH);
      expect(s.ranges).toEqual(companyRanges(withQuick.companyModel, derive.companyContext(withQuick, MONTH)));
      expect(s.ranges!.guesses).toBe(2);
      expect(s.ranges!.drivers.map((d) => d.key).sort()).toEqual(['office', 'salary']);
      expect(s.ranges!.fairGross.low!).toBeLessThan(s.ranges!.fairGross.high!);
      const sim = derive.simulateCompany(withQuick, {}, MONTH);
      expect(sim.ranges.current).toEqual(s.ranges);
      expect(sim.ranges.simulated).toEqual(s.ranges);
      expect(s.rangesUnavailable).toBeNull();
      expect(derive.companyModelSummary(blob, MONTH).rangesUnavailable).toMatch(/no quick setup/);
    });

    it('get_company_model and simulate view company give no ranges after a hand edit, and say why', () => {
      const built = buildModelFromAnswers(QUICK_DEFAULTS, sanitizeCompanyModel(blob.companyModel), { uncertain: ['salary'] });
      const edited = { ...blob, companyModel: { ...built, quick: { ...built.quick!, edited: true } } };
      const s = derive.companyModelSummary(edited, MONTH);
      expect(s.ranges).toBeNull();
      expect(s.rangesUnavailable).toMatch(/changed by hand/);
      // A simulated group change marks the simulated model as hand-edited too.
      const sim = derive.simulateCompany({ ...blob, companyModel: built }, { groups: [{ id: 'kons', count: 10 }] }, MONTH);
      expect(sim.ranges.current).not.toBeNull();
      expect(sim.ranges.simulated).toBeNull();
      expect(sim.ranges.simulatedUnavailable).toMatch(/changed by hand/);
    });


    it('a new hire: the read, the cash months and simulate give the same figures, and say why one does not count', () => {
      const hire = { active: true, year: taxYearNow(), groupId: 'cg1', count: 2, fromMonth: 3, rampMonths: 3, onceEach: 100_000 };
      const at = (h: object) => ({ ...blob, companyModel: { ...blob.companyModel!, levers: { ...NEUTRAL_LEVERS }, hire: { ...hire, ...h } } });
      const s = derive.companyModelSummary(at({}), MONTH);
      const cash = derive.companyCashSummary(at({}), MONTH);
      expect(s.hire).toMatchObject({ inUse: true, ebit: { withHire: s.summary.ebit, without: s.vsBaseline.baseline.ebit }, lowestBalance: { withHire: cash.lowest, without: cash.baseline.lowest } });
      expect(cash.hire).toMatchObject(hire);
      const { year: _year, ...given } = hire;
      const sim = derive.simulateCompany(at({ active: false }), { hire: given }, MONTH);
      expect(sim.hire).toEqual(s.hire);
      expect(sim.delta.ebit).toBeCloseTo(s.vsBaseline.delta.ebit!, 6);
      expect(derive.companyModelSummary(at({ year: taxYearNow() - 1 }), MONTH).hire).toMatchObject({ inUse: false, why: expect.stringMatching(/in no figure/) });
      expect(derive.companyModelSummary(at({ groupId: 'cg3' }), MONTH).hire).toMatchObject({ inUse: false, why: expect.stringMatching(/no delivery group/) });
      expect(derive.companyModelSummary(at({ active: false }), MONTH)).not.toHaveProperty('hire');
      expect(derive.companyCashSummary(at({ groupId: 'cg3' }), MONTH)).not.toHaveProperty('hire');
    });

    it('get_company_model view cash and simulate: the months, and the lowest balance', () => {
      const m = { ...blob.companyModel!, levers: { ...NEUTRAL_LEVERS }, cash: { opening: 1_000_000, openingYear: taxYearNow() } };
      const at = { ...blob, companyModel: m };
      const s = derive.companyCashSummary(at, MONTH);
      expect(s.months).toHaveLength(12);
      expect(s).toMatchObject({ scenario: 'baseline', opening: 1_000_000, fields: { opening: 1_000_000, payDays: 30 }, defaultFields: ['payDays', 'bufferMonths', 'holidayMonth', 'bonusMonth', 'dividendMonth'] });
      expect(s.lowest.balance).toBe(Math.min(...s.months.map((x) => x.balance)));
      expect(s.baseline).toEqual({ lowest: s.lowest, change: s.change });
      const r = derive.companyModelSummary(at, MONTH).result;
      expect(s.change).toBe(Math.round(r.kept + r.depreciation));

      const sim = derive.simulateCompany(at, { scenario: 'clientLoss', clientLoss: { sharePct: 30, months: 6, fromMonth: 1 } }, MONTH);
      expect(sim.current).toMatchObject({ lowestBalance: s.lowest.balance, lowestBalanceMonth: s.lowest.month });
      expect(sim.simulated.lowestBalance).toBeLessThan(s.lowest.balance);
      expect(sim.delta.lowestBalance).toBe(sim.simulated.lowestBalance - s.lowest.balance);
      const lost = derive.companyCashSummary({ ...blob, companyModel: sim.simulatedModel }, MONTH);
      expect(lost).toMatchObject({ scenario: 'clientLoss', lowest: { balance: sim.simulated.lowestBalance, month: sim.simulated.lowestBalanceMonth }, baseline: { lowest: s.lowest } });
    });

    it('get_company_model view cash: the money on 1 January is not used in the next year', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-12-31T12:00:00'));
        const at = structuredClone({ ...blob, companyModel: { ...blob.companyModel!, cash: { payDays: 45 } } });
        updateCompanySettings(at, { cash: { opening: 6_000_000 } });
        const before = derive.companyCashSummary(at);
        expect(before).toMatchObject({ year: 2026, opening: 6_000_000, fields: { opening: 6_000_000, openingYear: 2026 } });
        expect(before).not.toHaveProperty('openingOtherYear');

        vi.setSystemTime(new Date('2027-01-01T12:00:00'));
        const s = derive.companyCashSummary(at);
        expect(s).toMatchObject({ year: 2027, opening: 0, fields: { opening: 0, payDays: 45 }, openingOtherYear: { year: 2026, opening: 6_000_000, note: expect.stringMatching(/1 January 2027/) } });
        expect(s.defaultFields).toContain('opening');
        expect(s.fields).not.toHaveProperty('openingYear');
        updateCompanySettings(at, { cash: { opening: 4_000_000 } });
        expect(derive.companyCashSummary(at)).toMatchObject({ opening: 4_000_000, fields: { openingYear: 2027 } });
      } finally { vi.useRealTimers(); }
    });

    it('get_company_model and simulate: the ready scenarios, and every result with the one that is on', () => {
      const read = (m: Partial<NonNullable<ExportPayload['companyModel']>>) => derive.companyModelSummary({ ...blob, companyModel: { ...blob.companyModel!, ...m } }, MONTH);
      const s = read({});
      expect(s.scenario).toBeNull(); // the fixture's levers are its own
      expect(s.scenarios.map((x) => x.key)).toEqual(['baseline', 'quietMarket', 'costlierPeople', 'goodYear', 'clientLoss']);
      expect(s.scenarios[0].ebit).toBe(s.vsBaseline.baseline.ebit);
      expect(s.scenarios[4]).toMatchObject({ active: false, exampleFields: true, clientLoss: { sharePct: 20, months: 4, fromMonth: 3 } });

      const on = read({ levers: { ...NEUTRAL_LEVERS }, clientLoss: { active: true, sharePct: 30, months: 6, fromMonth: 1 } });
      expect(on.scenario).toBe('clientLoss');
      expect(on.scenarios[4]).toMatchObject({ active: true, ebit: on.summary.ebit, clientLoss: { sharePct: 30, months: 6, fromMonth: 1 } });
      expect('exampleFields' in on.scenarios[4]).toBe(false);
      expect(on.result.ebit).toBe(on.summary.ebit);
      expect(on.vsBaseline.delta.ebit).toBeCloseTo(on.scenarios[4].change, 6);
      expect(on.vsBaseline.delta.meanUtilizationPct!).toBeLessThan(0);

      const sim = derive.simulateCompany(blob, { scenario: 'clientLoss', clientLoss: { sharePct: 30, months: 6, fromMonth: 1 } }, MONTH);
      expect(sim.simulated.ebit).toBeCloseTo(on.summary.ebit, 6);
      expect(derive.simulateCompany(blob, { scenario: 'goodYear' }, MONTH).simulated.ebit).toBeCloseTo(s.scenarios[3].ebit, 6);
      expect(() => derive.simulateCompany(blob, { scenario: 'clientLoss' }, MONTH)).toThrow(/needs clientLoss/);
    });

    it('get_company_model and simulate: a profit that ends further up is a maximum, not a missing solution', () => {
      const group = { id: 'cg1', name: 'A', kind: 'delivery' as const, count: 5, avgGross: 800_000, billablePct: 80, hourlyRate: 1500, realizationPct: 95 };
      const companyModel = { ...blob.companyModel!, groups: [group], selfGroupId: 'cg1', costs: [], levers: { ...NEUTRAL_LEVERS }, resale: { cost: 5_000_000, markupPct: 12 } };
      const pay = { payType: 'commission' as const, commissionPct: 80, commissionCovers: 'pay' as const };
      const s = derive.companyModelSummary({ ...blob, companyModel: { ...companyModel, groups: [{ ...group, ...pay }] } }, MONTH);
      expect(s.summary.breakEvenUtilizationPct).toBeNull();
      expect(s.summary.breakEvenMaxUtilizationPct).toBeCloseTo(s.breakEvenUtilization!.maxUtilizationPct!, 9);
      expect(s.summary.breakEvenMaxUtilizationPct!).toBeGreaterThan(70);
      expect(s.summary.breakEvenMaxUtilizationPct!).toBeLessThan(80);

      const sim = derive.simulateCompany({ ...blob, companyModel }, { groups: [{ id: 'cg1', ...pay }] }, MONTH);
      expect('breakEvenMaxUtilizationPct' in sim.current).toBe(false);
      expect(sim.simulated.breakEvenMaxUtilizationPct).toBeCloseTo(s.summary.breakEvenMaxUtilizationPct!, 9);
      expect(() => derive.simulateCompany({ ...blob, companyModel }, { groups: [{ id: 'cg1', commissionPct: 80 }] }, MONTH)).toThrow(/send payType "commission" too/);
      // Above 12G the pension stops, so there is a profit both at a low and at a high share.
      const two = { ...companyModel, resale: { cost: 2_000_000, markupPct: 5 }, groups: [{ ...group, hourlyRate: 6000, realizationPct: 100, billablePct: 95 }] };
      const several = derive.simulateCompany({ ...blob, companyModel: two }, { groups: [{ id: 'cg1', ...pay, commissionPct: 76.5 }] }, MONTH);
      expect(several.simulated.severalRanges).toBe(true);
      expect('severalRanges' in several.current).toBe(false);
      expect('severalRanges' in several.delta).toBe(false);
      // A new group with no avgGross rests on the commission pay worked out now.
      const added = derive.simulateCompany(blob, { groups: [{ name: 'B', kind: 'delivery', count: 1, billablePct: 80, hourlyRate: 1000, payType: 'commission', commissionPct: 50 }] }, MONTH);
      const g = added.simulatedModel.groups.at(-1)!;
      expect(g.avgGross).toBe(Math.round(calcCompany({ ...added.simulatedModel, levers: { ...NEUTRAL_LEVERS } }, ctx).groups.at(-1)!.avgGross));
      expect(g.avgGross).toBeGreaterThan(0);
    });

    it('simulate view company: no changes give a zero delta, and a bad id errors', () => {
      const sim = derive.simulateCompany(blob, {}, MONTH);
      expect(sim.simulated).toEqual(sim.current);
      expect(() => derive.simulateCompany(blob, { groups: [{ id: 'nope', count: 1 }] }, MONTH)).toThrow(/no company group/);
      expect(() => derive.simulateCompany(blob, { costs: [{ remove: true }] }, MONTH)).toThrow(/needs the id/);
      expect(() => derive.simulateCompany(blob, { groups: [{ id: 'cg1', remove: true, count: 2 }] }, MONTH)).toThrow(/takes only the id/);
      expect(() => derive.simulateCompany(blob, { costs: [{ id: 'cc1', remove: true, amount: 1 }] }, MONTH)).toThrow(/takes only the id/);
      // An added row cannot be targeted in the same call: its id does not exist yet.
      expect(() => derive.simulateCompany(blob, {
        costs: [{ label: 'Travel', amount: 1 }, { id: 'sim-cost-1', amount: 2 }],
      }, MONTH)).toThrow(/no company cost line/);
    });
  });

  it('query transactions: filters combine and totals cover all matches', () => {
    const all = derive.queryTransactions(blob, {});
    expect(all.count).toBe(3);
    expect(all.transactions[0].id).toBe('t2'); // newest first
    const june = derive.queryTransactions(blob, { from: '2026-06', to: '2026-06', limit: 1 });
    expect(june.count).toBe(2);
    expect(june.returned).toBe(1);
    expect(june.totalExpenses).toBe(7000);
    expect(june.expensesByCategory).toEqual({ groceries: 5000, dining: 2000 });
    expect(derive.queryTransactions(blob, { text: 'grocery', minAmount: 4800 }).count).toBe(1);
    expect(derive.queryTransactions(blob, { to: '2026-06-03' }).count).toBe(2);
  });

  it('query transactions: a legacy row categorised income counts as income, as the app does', () => {
    const b = fullFixture();
    b.dailyTransactions = [...b.dailyTransactions, { id: 'i1', date: '2026-06-25', description: 'Salary', amount: 50000, category: 'income' }];
    const q = derive.queryTransactions(b, {});
    expect(q.totalIncome).toBe(50000);
    expect(q.totalExpenses).toBe(11500);
    expect(q.expensesByCategory.income).toBeUndefined();
    expect(derive.queryTransactions(b, { kind: 'income' }).count).toBe(1);
  });

  it('year review: months without an override or payslip use the salary-derived net, not the static income', () => {
    const b = fullFixture();
    b.monthlyIncomes = {};
    b.payslips = {};
    const r = derive.yearReviewSummary(b, 2026, MONTH);
    const net = derive.netMonthlyFor(b, '2026-01');
    expect(net).not.toBe(60000);
    expect(r.totalIncome).toBe(net * 6);
  });

  it('year review: a month with a payslip but no override uses the payslip net', () => {
    const b = fullFixture();
    b.monthlyIncomes = {};
    b.payslips = { '2026-02': { gross: 70000, tax: 21000, net: 49000, base: 65000 } };
    const r = derive.yearReviewSummary(b, 2026, MONTH);
    expect(r.totalIncome).toBe(derive.netMonthlyFor(b, '2026-01') * 5 + 49000);
  });

  it('budget and year review measure a past month against its recorded fixed expenses', () => {
    const b = fullFixture();
    // May recorded a smaller list: only the 14 000 mortgage line.
    b.balanceSnapshots = {
      ...b.balanceSnapshots,
      '2026-05': { ...b.balanceSnapshots!['2026-06'], fixedExpenses: [b.fixedExpenses[0]] },
    };
    const live = derive.budgetSummary(b, MONTH);
    // Same formula as CashflowChart: the month's own list, with its own savings
    // reported apart, and May's snapshot recorded no savings list, so it moved nothing.
    const may = live.cashflowLast12.find((r) => r.month === '2026-05')!;
    const june = live.cashflowLast12.find((r) => r.month === '2026-06')!;
    expect(may.expenses).toBe(14000 + 4500);
    expect(may.saved).toBe(0);
    expect(june.expenses).toBe(live.totalFixedExpenses - live.monthlySavings + 2000);
    expect(june.saved).toBe(live.monthlySavings);

    // The year review splits saving from spending the same way.
    const review = derive.yearReviewSummary(b, 2026, MONTH);
    expect(review.monthly.find((r) => r.month === '2026-05')).toEqual(may);
    expect(review.monthly.find((r) => r.month === '2026-06')).toEqual(june);
  });

  it('budget summary plans a recorded past month from its own fixed expenses and savings', () => {
    const b = fullFixture();
    // May recorded only the 14 000 mortgage line and no savings; today has more of both.
    b.balanceSnapshots = {
      ...b.balanceSnapshots,
      '2026-05': { ...b.balanceSnapshots!['2026-06'], fixedExpenses: [b.fixedExpenses[0]], savings: [] },
    };
    const may = derive.budgetSummary(b, '2026-05', MONTH);
    expect(may.totalFixedExpenses).toBe(14000);
    expect(may.monthlySavings).toBe(0);
    expect(may.fixedByType).toEqual(fixedExpenseTotalsByType([b.fixedExpenses[0]]));
    expect(may.essentialMonthlyExpenses).toBe(Math.round(essentialMonthlyExpenses([b.fixedExpenses[0]])));
    // The same view as the month's canSpend.
    expect(budgetMonth(b, '2026-05', MONTH).fixedExpensesFromSnapshot).toBe(true);
    // The live month still uses today's list and plan.
    const june = derive.budgetSummary(b, MONTH, MONTH);
    expect(june.totalFixedExpenses).toBe(derive.totalFixedExpenses(b, MONTH));
    expect(june.monthlySavings).toBe(2000);
  });

  it('budget summary measures a recorded past month\'s savings-rate health against that month\'s plan', () => {
    const b = fullFixture();
    b.balanceSnapshots = {
      ...b.balanceSnapshots,
      '2026-05': { ...b.balanceSnapshots!['2026-06'], fixedExpenses: [b.fixedExpenses[0]], savings: [] },
    };
    const may = derive.budgetSummary(b, '2026-05', MONTH);
    // The same month seen live with the list and plan it recorded gives the same health.
    const asLive = derive.budgetSummary({ ...b, fixedExpenses: [b.fixedExpenses[0]], savings: [] }, '2026-05', '2026-05');
    expect(may.savingsRateTargetOfIncomePct).toBe(asLive.savingsRateTargetOfIncomePct);
    expect(may.savingsRate).toEqual(asLive.savingsRate);
    // Today's plan would give another target.
    expect(may.savingsRateTargetOfIncomePct).not.toBe(derive.budgetSummary(b, MONTH, MONTH).savingsRateTargetOfIncomePct);
  });

  it('budget and year review charge each month its own savings', () => {
    const b = fullFixture();
    // May was adjusted down to 500 kr; June follows the 2 000 kr plan.
    b.savingsMonthOverrides = { '2026-05': 500 };
    const live = derive.budgetSummary(b, MONTH);
    const fixedTotal = live.totalFixedExpenses - live.monthlySavings;
    const may = live.cashflowLast12.find((r) => r.month === '2026-05')!;
    const june = live.cashflowLast12.find((r) => r.month === '2026-06')!;
    expect(live.monthlySavings).toBe(2000);
    // May's grocery spend sits inside its envelope; June adds the unenveloped dining.
    // Each month's own savings are reported apart from spending.
    expect(may.expenses).toBe(fixedTotal);
    expect(may.saved).toBe(500);
    expect(june.expenses).toBe(fixedTotal + 2000);
    expect(june.saved).toBe(2000);
    expect(june.net).toBe(june.income - june.expenses - june.saved);

    const review = derive.yearReviewSummary(b, 2026, MONTH);
    expect(review.monthly.find((r) => r.month === '2026-05')).toEqual(may);
    expect(review.monthly.find((r) => r.month === '2026-06')).toEqual(june);
  });

  it('budget summary and year review count a one-legged savings transfer once, as saved', () => {
    // June is the current month, so its savings list is the one that applied.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-28T12:00:00Z'));
    try {
      const june = (blob: ExportPayload) => ({
        budget: derive.budgetSummary(blob, MONTH).cashflowLast12.find((r) => r.month === MONTH)!,
        review: derive.yearReviewSummary(blob, 2026, MONTH).monthly.find((r) => r.month === MONTH)!,
      });
      const withRow = (description: string) => {
        const b = fullFixture();
        b.dailyTransactions = [
          ...b.dailyTransactions,
          { id: 't-save', date: '2026-06-25', description, amount: 2000, kind: 'expense', account: 'acc-1' },
        ];
        return june(b);
      };
      const before = june(fullFixture());
      // Only the outgoing leg of the 2 000 kr "Emergency fund" saving is imported.
      const matched = withRow('Til: 9876.54.32109 Emergency fund');
      expect(matched.budget.saved).toBe(2000);
      expect(matched.budget.expenses).toBe(before.budget.expenses);
      expect(matched.budget.variable).toBe(before.budget.variable);
      expect(matched.review.expenses).toBe(before.review.expenses);
      expect(matched.review).toEqual(matched.budget);
      // A same-sized transfer that doesn't name the saving stays spending, in both.
      const other = withRow('Nettgiro til: 9876.54.32109 snekker');
      expect(other.budget.expenses).toBe(before.budget.expenses + 2000);
      expect(other.review.expenses).toBe(before.review.expenses + 2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('recommendations and budget summary agree on savings-rate health', () => {
    const b = fullFixture();
    b.monthlyIncomes = {};
    const budget = derive.budgetSummary(b, MONTH);
    const recs = derive.recommendations(b, MONTH);
    expect(recs.savingsRate).toEqual(budget.savingsRate);
    expect(recs.savingsRateTargetOfIncomePct).toBe(budget.savingsRateTargetOfIncomePct);
  });

  it('the principal part of a mortgage payment counts as kept in the savings rate', () => {
    const b = fullFixture();
    b.monthlyIncomes = {};
    b.housingMode = 'homeowner';
    const before = derive.budgetSummary(b, MONTH);
    b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'f1' ? { ...e, destinationKind: 'mortgage' as const } : e));
    const after = derive.budgetSummary(b, MONTH);
    // 14 000 a month against the fixture's 2 500 000 at 5.5 %.
    const principal = 14000 - 2_500_000 * 0.055 / 12;
    const income = before.monthlyNetIncome;
    expect(after.savingsRateTargetOfIncomePct - before.savingsRateTargetOfIncomePct)
      .toBeCloseTo((principal / income) * 100, 0);
    expect(after.totalFixedExpenses).toBe(before.totalFixedExpenses);
  });

  it('a lone plan paydown counts wholly as principal, as the runner posts it', () => {
    const b = fullFixture();
    b.monthlyIncomes = {};
    // 100 000 at 12 %: 1000 interest a month, paid by the lender's instalment outside the app.
    b.debts = [{ id: 'car', name: 'Car', type: 'consumer', balance: 100_000, rate: 12, minPayment: 2000 }];
    b.savingsAllocations = [{ id: 'row', percent: 10, destinationKind: 'debt', debtId: 'car' }];
    b.fixedExpenses = [...b.fixedExpenses,
      { id: 'fp', name: 'Car extra', amount: 3000, destinationKind: 'debt', debtId: 'car', allocationId: 'row' }];
    const withInstalment = derive.budgetSummary(b, MONTH);
    // Without an instalment the paydown carries the month's interest.
    b.debts = [{ ...b.debts[0], minPayment: 0 }];
    const without = derive.budgetSummary(b, MONTH);
    expect(withInstalment.savingsRateTargetOfIncomePct - without.savingsRateTargetOfIncomePct)
      .toBeCloseTo((1000 / withInstalment.monthlyNetIncome) * 100, 1);
  });

  it('a fixed expense paying a revolving card adds nothing to the savings rate', () => {
    const b = fullFixture();
    b.monthlyIncomes = {};
    b.debts = [{ id: 'card', name: 'Card', type: 'credit_card', balance: 15000, rate: 0, minPayment: 0, revolving: true }];
    b.fixedExpenses = [...b.fixedExpenses, { id: 'fc', name: 'Card', amount: 15000 }];
    const plain = derive.budgetSummary(b, MONTH).savingsRateTargetOfIncomePct;
    b.fixedExpenses = b.fixedExpenses.map((e) => (e.id === 'fc' ? { ...e, destinationKind: 'debt' as const, debtId: 'card' } : e));
    expect(derive.budgetSummary(b, MONTH).savingsRateTargetOfIncomePct).toBe(plain);
    // The same card without the flag is paid down, so the target moves.
    b.debts = [{ ...b.debts[0], revolving: false }];
    expect(derive.budgetSummary(b, MONTH).savingsRateTargetOfIncomePct).toBeGreaterThan(plain);
  });

  it('region generic taxes at the default 30% flat rate when none is stored', () => {
    const b = fullFixture();
    b.region = 'generic';
    delete b.customTaxRatePct;
    const s = derive.salaryAndTax(b, '2026-07');
    // Flat 30% on gross less the IPS contribution and the year's mortgage interest.
    const interest = interestOf2026(2500000);
    expect(s.tax!.totalTax).toBeCloseTo((720000 - 15000 - interest) * 0.3, 0);
    expect(s.marginalTaxRatePct).toBe(30);
  });
});

describe('derive: "now" is the Oslo month, whatever the host zone', () => {
  const prevTz = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = 'UTC';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-31T23:30:00Z')); // still October in UTC, 1 Nov in Oslo
  });
  afterEach(() => {
    vi.useRealTimers();
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  });

  it('drops a co-owner whose `until` is the UTC month but no longer the Oslo month', () => {
    const b = fullFixture();
    const solo = derive.assetsAndDebts(b, '2026-11');
    b.assets.coOwners = [{ id: 'c', name: 'Samboer', ownershipPct: 50, since: '2020-01', until: '2026-10' }];
    expect(new Date().getMonth()).toBe(9); // the host clock reads October
    expect(derive.assetsAndDebts(b, '2026-10').equityBreakdown.houseEquity).not.toBe(solo.equityBreakdown.houseEquity);
    const a = derive.assetsAndDebts(b);
    expect(a.equityBreakdown.houseEquity).toBe(solo.equityBreakdown.houseEquity);
    expect(a.netWorth).toBe(solo.netWorth);
    expect(derive.overview(b).netWorth).toBe(solo.netWorth);
  });
});

describe('derive: a plan-linked loan paydown is saving, as in the app', () => {
  // income 50 000, rent 10 000, 20 % target; the plan pays 2 000 extra on the
  // student loan and puts the rest in BSU. Activated the way the panel does it.
  function planned(): { blob: ExportPayload; target: number } {
    const b = fixture();
    b.monthlyIncomes = { [MONTH]: 50000 };
    b.savingsTargetPercent = 20;
    const rent = { id: 'rent', name: 'Rent', amount: 10000 };
    const allocs: SavingsAllocation[] = [
      { id: 'd', percent: 0, mode: 'amount', amount: 2000, destinationKind: 'debt', debtId: 'd1' },
      { id: 'r', percent: 0, mode: 'rest', destinationKind: 'bsu' },
    ];
    const sizing = sizeAllocation(allocs, 50000, [rent], 20);
    let n = 0;
    const made = buildActivation(sizing.plan.rows, sizeAllocation(allocs, 50000, [rent], 20, new Set(['d', 'r'])),
      MONTH, () => 'x', () => `n${n++}`, [rent]);
    b.fixedExpenses = [rent, ...made.expenses];
    b.savings = made.savings;
    b.savingsAllocations = allocs;
    return { blob: b, target: sizing.target };
  }

  it('does not count a mortgage paydown as saving for a first-time buyer', () => {
    const b = fixture();
    b.housingMode = 'first_buyer';
    b.monthlyIncomes = { [MONTH]: 50000 };
    b.savingsAllocations = [{ id: 'm', percent: 100, destinationKind: 'mortgage' }];
    b.fixedExpenses = [{ id: 'p', name: 'Paydown', amount: 2000, type: 'fixed', destinationKind: 'mortgage', allocationId: 'm' }];
    expect(derive.budgetSummary(b, MONTH).planLoanPaydown).toBe(0);
    b.housingMode = 'homeowner';
    expect(derive.budgetSummary(b, MONTH).planLoanPaydown).toBe(2000);
  });

  it("the MCP's saving and unallocated match the allocation panel's target", () => {
    const { blob, target } = planned();
    const recs = derive.recommendations(blob, MONTH);
    expect(target).toBe(8000);
    expect(recs.budgetPlan.recommendedInvestment).toBe(0);
    expect(recs.plannedMonthlySaving).toBe(target);
    expect(recs.planLoanPaydown).toBe(2000);
    expect(recs.budgetPlan.recommendedSpending).toBe(50000 - 10000 - target);
    // The transfers alone: the paydown is a fixed expense, not a transfer.
    expect(derive.budgetSummary(blob, MONTH).monthlySavings).toBe(6000);
    expect(derive.budgetSummary(blob, MONTH).planLoanPaydown).toBe(2000);
  });

  it('the cashflow reports the paydown as saved, not as an expense, as CashflowChart does', () => {
    const { blob } = planned();
    const row = derive.budgetSummary(blob, MONTH).cashflowLast12.find((r) => r.month === MONTH)!;
    // Paused, the same 2 000 kr row moves nothing onto the loan and stays a plain expense.
    const pausedBlob = { ...blob, fixedExpenses: blob.fixedExpenses.map((e) => (e.allocationId === 'd' ? { ...e, automationPaused: true } : e)) };
    const paused = derive.budgetSummary(pausedBlob, MONTH).cashflowLast12.find((r) => r.month === MONTH)!;
    expect(row.saved).toBe(6000 + 2000);
    expect(row.expenses).toBe(paused.expenses - 2000);
    expect(row.net).toBe(row.income - row.expenses - row.saved);
    // The year review reports the paydown once, as saved, like the budget summary.
    const review = derive.yearReviewSummary(blob, Number(MONTH.slice(0, 4)), MONTH);
    expect(review.monthly.find((r) => r.month === MONTH)).toEqual(row);
  });

  it('the forecast seeds its cash saving without the paydown it amortizes the loan with', () => {
    const { blob } = planned();
    blob.forecastAssumptions = undefined;
    const f = derive.forecast(blob, {}, MONTH);
    // No salaries in the fixture, so no holiday pay on top of the gross.
    const net = derive.taxFor(blob, derive.grossAnnualIncome(blob, MONTH), Number(MONTH.slice(0, 4))).netAnnual;
    expect(f.scenario.savingsPct).toBe(Math.min(90, Math.round((6000 * 12 / net) * 100)));
  });
});

describe('the forecast\'s wealth tax and the savings plan', () => {
  const MONTH = '2026-12';
  const rich = (savings: Saving[]) => {
    const b = structuredClone(fullFixture());
    return { ...b, savings, assets: { ...b.assets, portfolio: 4_000_000, bufferAccount: 2_000_000 } };
  };
  const move = (id: string, destinationKind: Saving['destinationKind'], amount: number) => ({ id, name: id, amount, destinationKind }) as Saving;
  const tax = (b: ExportPayload, m = MONTH) => derive.forecast(b, { years: 20 }, m).projection.reduce((s, r) => s + r.wealthTax, 0);
  const planned = (b: ExportPayload) => derive.budgetPlan(b, MONTH, derive.projectionIncome(b, MONTH)).planMonthlySaving;

  it('splits only the transfers by the plan; the part not set up follows today\'s ratio', () => {
    const one = rich([move('a', 'bufferAccount', 2_000)]);
    const rest = planned(one) - 2_000;
    expect(rest).toBeGreaterThan(1_000);
    const eq = computeEquityBreakdown(one.assets, MONTH);
    const today = eq.netInvestment / (eq.netInvestment + eq.netCrypto + sumSavings(one.assets) + one.assets.bsu + one.assets.bufferAccount);
    // The same plan with the rest set up by hand at today's ratio.
    const all = rich([move('a', 'bufferAccount', 2_000), move('b', 'portfolio', rest * today), move('c', 'bufferAccount', rest * (1 - today))]);
    expect(planned(all)).toBeCloseTo(planned(one), 6);
    expect(Math.abs(tax(one) - tax(all))).toBeLessThan(5);
    // A buffer transfer raises the tax a little; it does not send the whole plan to the buffer.
    const bufferOnly = rich([move('a', 'bufferAccount', planned(one))]);
    expect(tax(rich([]))).toBeLessThan(tax(one));
    expect(tax(one)).toBeLessThan(tax(bufferOnly));
  });

  it('gives the same tax whichever month it is read in, also with a percentage transfer', () => {
    // On a tax card June and December are not normal months; the plan uses the card year's mean.
    const b = rich([{ ...move('p', 'portfolio', 0), mode: 'percent', percent: 10 }, move('a', 'bufferAccount', 2_000)]);
    b.debts = [];
    b.housingMode = 'first_buyer';
    b.monthlyIncomes = {};
    b.payslips = {};
    b.taxCard = { kind: 'table', table: '8130', year: 2026 };
    b.salaries = b.salaries?.filter((s) => s.effectiveDate <= '2026-01');
    b.bonuses = [];
    b.overtime = [];
    expect(derive.netMonthlyFor(b, '2026-12')).not.toBeCloseTo(derive.netMonthlyFor(b, '2026-10'), -2);
    for (const m of ['2026-06', '2026-12']) expect(tax(b, m)).toBe(tax(b, '2026-10'));
  });
});

describe('a mortgage paid out late in the year', () => {
  // 3 000 000 kr at 5 % over 25 years from November 2026, seen in December: one
  // payment in 2026, a full year (148 575 kr of interest) in 2027.
  const late = () => {
    const b = fullFixture();
    Object.assign(b, { housingMode: 'homeowner', balanceSnapshots: {}, monthlyIncomes: {}, payslips: {}, taxCard: undefined, profile: undefined });
    b.assets = { ...b.assets, houseDebt: 3_000_000, coOwners: [] };
    b.homeowner = {
      ...b.homeowner!, rente: 5, nedbetalingstid: 25, nedbetalingstidAsOf: '2026-12', currentMortgageBalanceAsOf: '2026-12', startDate: '2026-11', loanSince: undefined,
    };
    return b;
  };
  const on = (day: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${day}T12:00:00Z`)); };
  afterEach(() => { vi.useRealTimers(); });

  it("a month's net pay has the interest of its own year, also seen from the other side of New Year", () => {
    on('2026-12-12');
    const b = late();
    const deduction = (m: string) => derive.salaryAndTax(b, m).annualMortgageInterestDeduction;
    expect(deduction('2026-12')).toBeCloseTo(12_522, -1);
    expect(Math.abs(deduction('2027-01') - 148_575)).toBeLessThan(100);
    const [dec, jan] = [derive.netMonthlyFor(b, '2026-12'), derive.netMonthlyFor(b, '2027-01')];
    on('2027-01-05');
    expect(derive.netMonthlyFor(b, '2026-12')).toBe(dec);
    expect(derive.netMonthlyFor(b, '2027-01')).toBe(jan);
  });

  it('a projection carries a normal year, not the first one', () => {
    on('2026-12-12');
    const b = late();
    const first = assetProjection(b, 15).annualSavings;
    b.homeowner = { ...b.homeowner!, startDate: '2020-01' };
    expect(first).toBe(assetProjection(b, 15).annualSavings);
    expect(derive.projectionIncome(b, '2026-12')).toBeGreaterThan(derive.netMonthlyFor(late(), '2026-12') + 2_000);
  });
});
