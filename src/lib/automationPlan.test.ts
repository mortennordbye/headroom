import { describe, it, expect, beforeAll } from 'vitest';
import { EMPTY_HOLDINGS } from './holdings/model';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Assets, Debt, ExportPayload, FixedExpense, HomeownerData, Pension, Saving, JobEntry, SalaryEntry,
} from '../context/FinanceContext';
import {
  buildAutomationRules, buildAutomationState, planMonthlyRun, catchupPostings, postToAssets, postsMortgage, postToPension,
  postToDebts, stampSavings, stampFixedExpenses, stampPension, liveBalanceSnapshot, netWorthSnapshotValue,
  type AutomationRulesInput, type PendingCatchup,
} from './automationPlan';
import { netMonthlyIncome, type NetIncomeInput } from './netIncome';
import {
  automationMortgage, computeAutomationPostings, departedPaydownRules,
  type AutomationRule, type AutomationState, type ResolvedPosting, type HousingMode,
} from './automation';
import { currentMortgage, annualMortgageInterest } from './existingMortgage';
import { addMonthsKey, currentMonthKey, yearOf } from './date';
import { savingsBase, resolveSavingsAmounts, resolveSavingsForMonth } from './savingsRate';
import { planPaydownTotal } from './savingsAllocation';
import {
  pensionAccrualRules, isPensionRuleId, applyOtpRecordChange, PENSION_OTP_RULE_ID, PENSION_IPS_RULE_ID,
} from './pensionAccrual';
import { otpSchemeFor } from './pension';
import { calcTaxByRegion, ipsMaxDeduction } from './norwegianTax';
import { cardNetForMonth } from './forskuddstrekk';
import { holidayPayYear } from './feriepenger';
import { activeJobBreakdown, jobExtraPay, jobGrossFor } from './salary';
import { markGainReview } from './gainReview';
import { bsuDepositedAfterPosting, calcBsuTaxCredit } from './bsu';
import { computeEquityBreakdown } from './equity';
import { snapshotCoOwners } from './ownership';
import { outlayAdjustedIncomes } from './outlays';
import { stableStringify } from './stableStringify';
import { getDemoData } from './demoData';
import { translations } from '../i18n/translations';

// Golden test for moving the automation out of FinanceContext. The `old*`
// functions below are frozen copies of the inline code FinanceContext held
// before the move (useMemo bodies, the runner effect, applyPostingBalances and
// stampPosted as setter calls). Each is run against the new lib functions on
// the demo data and the seed data, as they are and with every stamp rewound
// one and three months, and must give the same rules, state, postings and
// written slices.

const NOW = currentMonthKey();
const LABELS = { otp: translations.nb.pensionAutomation.otpRuleName, ips: translations.nb.pensionAutomation.ipsRuleName };
const PENSION_DEFAULTS: Pension = {
  otpBalance: 0, otpEmployerPct: 5, otpEmployeePct: 0, otpGrowthRate: 5, otpIncludesBonuses: false, otpIncludesOvertime: false,
  ipsBalance: 0, pkbBalance: 0, ipsAnnualContribution: 0, ipsGrowthRate: 7, birthYear: 0, retirementAge: 67,
  folketrygdBeholdning: 0, folketrygdSingle: true, pensionPayoutYears: 10, afpEligible: false, otpAutoPost: false, ipsAutoPost: false,
};

// ── Frozen copies of the old FinanceContext code ────────────────────────────

const oldGross = (salaries: SalaryEntry[], jobs: JobEntry[], m: string) =>
  activeJobBreakdown(salaries, jobs, m).reduce((sum, c) => sum + c.gross, 0);

function oldDerivedNetMonthlyFor(i: NetIncomeInput, mKey: string): number {
  const { salaries, jobs, income, region, customTaxRatePct, bonuses, overtime, taxCard } = i;
  // Holiday pay follows the per-job split (holidayPayYear) that replaced the
  // one-employer base after this copy was frozen, overtime in it since.
  const holidaySurplusFor = (year: number): number => (
    region === 'no' ? holidayPayYear(year, jobGrossFor(salaries, jobs), i.feriepengesatsPct, jobExtraPay(salaries, jobs, bonuses, overtime)).surplus : 0
  );
  if (salaries.length === 0) return income;
  const totalAnnual = oldGross(salaries, jobs, mKey);
  if (totalAnnual === 0) return income;
  const bsuCredit = i.bsuCredit;
  const surplus = holidaySurplusFor(Number(mKey.slice(0, 4)));
  // Each month is taxed with its own year's figures since the 2027 figures came in.
  const year = Number(mKey.slice(0, 4));
  const interest = typeof i.annualMortgageInterest === 'number' ? i.annualMortgageInterest : i.annualMortgageInterest(year);
  const baseNetAnnual = calcTaxByRegion(totalAnnual + surplus, region, customTaxRatePct, i.ipsAnnualContribution, interest, bsuCredit, year).netAnnual;
  const extraGross =
    bonuses.reduce((s, b) => (b.includeInBudget && b.date.startsWith(mKey) ? s + b.amount : s), 0) +
    overtime.reduce((s, o) => (o.includeInBudget && o.date.startsWith(mKey) ? s + o.amount : s), 0);
  // The card path takes the holiday pay year since the card became month by
  // month; the demo and seed data carry no card, so it returns null here.
  const onCard = cardNetForMonth(taxCard, region, mKey, totalAnnual, extraGross, i.ipsAnnualContribution,
    region === 'no' ? holidayPayYear(Number(mKey.slice(0, 4)), jobGrossFor(salaries, jobs), i.feriepengesatsPct, jobExtraPay(salaries, jobs, bonuses, overtime)) : null);
  if (onCard != null) return onCard;
  if (extraGross <= 0) return Math.round(baseNetAnnual / 12);
  const netWithExtra = calcTaxByRegion(totalAnnual + surplus + extraGross, region, customTaxRatePct, i.ipsAnnualContribution, interest, bsuCredit, year).netAnnual;
  return Math.round(baseNetAnnual / 12 + (netWithExtra - baseNetAnnual));
}

function oldAutomationRules(i: AutomationRulesInput & { salaries: SalaryEntry[] }): AutomationRule[] {
  const { savings, savingsMonthOverrides, fixedExpenses, budgetMonthlyIncomes, savingsTargetPercent, savingsAllocations, debts, housingMode, pension, jobs, bonuses, overtime } = i;
  const derivedNetMonthlyFor = i.netIncomeFor;
  const nowKey = i.currentMonth;
  const livePaydown = planPaydownTotal(savingsAllocations, fixedExpenses, debts, housingMode);
  const postingSavings = resolveSavingsAmounts(
    savings,
    savingsBase(budgetMonthlyIncomes[nowKey] ?? derivedNetMonthlyFor(nowKey), fixedExpenses),
    savingsTargetPercent,
    livePaydown,
  );
  const adjusted = Object.entries(savingsMonthOverrides).map(([m, kr]) => [m, resolveSavingsForMonth(
    savings,
    savingsBase(budgetMonthlyIncomes[m] ?? derivedNetMonthlyFor(m), fixedExpenses),
    savingsTargetPercent,
    kr,
  )] as const);
  const savingRules: AutomationRule[] = postingSavings
    .map((sv, idx) => ({ sv, amountByMonth: adjusted.length
      ? Object.fromEntries(adjusted.map(([m, rows]) => [m, rows[idx].amount]))
      : undefined }))
    .filter(({ sv }) => !sv.paused)
    .map(({ sv, amountByMonth }) => ({
      id: sv.id, name: sv.name, amount: sv.amount, amountByMonth,
      targetKind: sv.destinationKind, savingsAccountId: sv.savingsAccountId,
      startMonth: addMonthsKey(nowKey, 1), lastPostedMonth: sv.lastPostedMonth,
    }));
  const expenseRules: AutomationRule[] = fixedExpenses
    .filter(e => e.destinationKind)
    .map(e => ({
      ...(e.automationPaused ? { paused: true } : {}),
      id: e.id, name: e.name, amount: e.amount, targetKind: e.destinationKind!, debtId: e.debtId,
      mortgagePaymentScope: e.mortgagePaymentScope, startMonth: addMonthsKey(nowKey, 1),
      lastPostedMonth: e.lastPostedMonth, uncoveredMonths: e.uncoveredMonths,
      ...(e.moved ? { moved: e.moved } : {}),
      ...(e.movedCharged ? { movedCharged: e.movedCharged } : {}),
    }));
  return [
    ...savingRules,
    ...expenseRules,
    ...departedPaydownRules(i.departedPaydowns),
    ...pensionAccrualRules({
      otpAutoPost: pension.otpAutoPost,
      ipsAutoPost: pension.ipsAutoPost,
      otpEmployerPct: pension.otpEmployerPct,
      otpEmployeePct: pension.otpEmployeePct,
      ipsAnnualContribution: Math.min(pension.ipsAnnualContribution, ipsMaxDeduction(yearOf(nowKey))),
      otpLastPostedMonth: pension.otpLastPostedMonth,
      ipsLastPostedMonth: pension.ipsLastPostedMonth,
      pensionableIncome: oldGross(i.salaries, jobs, nowKey),
      otpIncludesBonuses: pension.otpIncludesBonuses,
      otpIncludesOvertime: pension.otpIncludesOvertime,
      otpJobId: otpSchemeFor(pension, jobs).otpJobId,
      otpBonusPosted: pension.otpBonusPosted,
      otpBonusPostedByYear: pension.otpBonusPostedByYear,
      bonuses, overtime, currentMonth: nowKey,
    }, LABELS),
  ];
}

interface Slices {
  assets: Assets; pension: Pension; debts: Debt[]; homeowner: HomeownerData; savings: Saving[]; fixedExpenses: FixedExpense[];
}

function oldAutomationState(s: Slices, housingMode: HousingMode, mortgage: ReturnType<typeof currentMortgage>): AutomationState {
  const { assets, pension, debts } = s;
  return {
    savings: Object.fromEntries((assets.savingsAccounts ?? []).map(sa => [sa.id, sa.balance])),
    scalars: {
      bufferAccount: assets.bufferAccount, portfolio: assets.portfolio, bsu: assets.bsu,
      pensionOtp: pension.otpBalance, pensionIps: pension.ipsBalance,
    },
    ...automationMortgage(mortgage),
    coOwners: assets.coOwners,
    debts: Object.fromEntries(debts.map(d => [d.id, { balance: d.balance, rate: d.rate, revolving: d.revolving, minPayment: d.minPayment }])),
    housingMode,
    bsuUsed: assets.bsuUsed,
  };
}

/** The old applyPostingBalances, its setters run against a plain state object. */
function oldApply(st: Slices, postings: ResolvedPosting[], month: string) {
  const setAssets = (f: (p: Assets) => Assets) => { st.assets = f(st.assets); };
  const updateSavingsAccount = (id: string, patch: { balance: number }) =>
    setAssets(prev => ({ ...prev, savingsAccounts: (prev.savingsAccounts ?? []).map(x => (x.id === id ? { ...x, ...patch } : x)) }));
  const updateAsset = (key: 'bufferAccount' | 'houseDebt', value: number) => {
    setAssets(prev => ({ ...prev, [key]: value }));
    if (key === 'houseDebt') st.homeowner = { ...st.homeowner, currentMortgageBalanceAsOf: month };
  };
  const updatePension = (key: 'otpBalance' | 'ipsBalance', value: number) => { st.pension = { ...st.pension, [key]: value }; };
  const debts = st.debts;
  const debtPatch: Record<string, number> = {};
  let hasDebtPatch = false;
  for (const p of postings) {
    if (p.noChange) continue;
    if (p.targetKind === 'savingsAccount' && p.savingsAccountId) {
      updateSavingsAccount(p.savingsAccountId, { balance: p.newBalance });
    } else if (p.targetKind === 'bufferAccount') {
      updateAsset('bufferAccount', p.newBalance);
    } else if (p.targetKind === 'portfolio') {
      setAssets(prev => ({ ...prev, portfolio: p.newBalance, ...markGainReview(prev, month, p.newBalance - prev.portfolio) }));
    } else if (p.targetKind === 'bsu') {
      setAssets(prev => {
        const deposited = bsuDepositedAfterPosting(prev.bsuTotalDeposited, prev.bsu, p.newBalance);
        return { ...prev, bsu: p.newBalance, ...(deposited !== undefined ? { bsuTotalDeposited: deposited } : {}) };
      });
    } else if (p.targetKind === 'pensionOtp') {
      updatePension('otpBalance', p.newBalance);
    } else if (p.targetKind === 'pensionIps') {
      updatePension('ipsBalance', p.newBalance);
    } else if (p.targetKind === 'mortgage') {
      updateAsset('houseDebt', p.newBalance);
    } else if (p.targetKind === 'debt' && p.debtId) {
      debtPatch[p.debtId] = p.newBalance;
      hasDebtPatch = true;
    }
  }
  if (hasDebtPatch) st.debts = debts.map(d => (d.id in debtPatch ? { ...d, balance: debtPatch[d.id] } : d));
}

/** The old stampPosted. */
function oldStamp(st: Slices, ids: Set<string>, month: string, posted: ResolvedPosting[] = []) {
  const rowIds = new Set([...ids].filter(id => !isPensionRuleId(id)));
  const moved = new Map(posted.map(p => [p.rule.id, p.rule.amountByMonth?.[month] ?? p.rule.amount]));
  const uncovered = new Map(posted.filter(p => p.uncoveredMonths).map(p => [p.rule.id, p.uncoveredMonths!]));
  if (rowIds.size) {
    st.savings = st.savings.map(sv => (rowIds.has(sv.id) ? { ...sv, lastPostedMonth: month, postedAmount: moved.get(sv.id) } : sv));
    // The recorded moves are rewritten like the uncovered months.
    const moves = (e: FixedExpense) => {
      const p = posted.find(x => x.rule.id === e.id);
      let out = e;
      for (const k of ['moved', 'movedCharged'] as const) {
        if (!p?.[k]) continue;
        const { [k]: _old, ...rest } = out;
        out = { ...rest, ...(Object.keys(p[k]).length ? { [k]: p[k] } : {}) };
      }
      return out;
    };
    st.fixedExpenses = st.fixedExpenses.map(e => {
      if (!rowIds.has(e.id)) return e;
      if (!uncovered.has(e.id)) return moves({ ...e, lastPostedMonth: month });
      const { uncoveredMonths: _old, ...rest } = e;
      const months = uncovered.get(e.id)!;
      return moves({ ...rest, lastPostedMonth: month, ...(Object.keys(months).length ? { uncoveredMonths: months } : {}) });
    });
  }
  const otp = ids.has(PENSION_OTP_RULE_ID);
  const ips = ids.has(PENSION_IPS_RULE_ID);
  const change = posted.find(p => p.rule.id === PENSION_OTP_RULE_ID)?.rule.otpBonusRecord;
  if (otp || ips) {
    const prev = st.pension;
    st.pension = {
      ...prev,
      ...(otp ? { otpLastPostedMonth: month } : {}),
      ...(otp && change ? { otpBonusPosted: applyOtpRecordChange(prev.otpBonusPosted, change), otpBonusPostedByYear: undefined } : {}),
      ...(ips ? { ipsLastPostedMonth: month } : {}),
    };
  }
}

/** The old runner effect: what it set as pending, and the slices after it. */
function oldRunner(st: Slices, rules: AutomationRule[], state: AutomationState, currentMonth: string, enabled: boolean) {
  const postings = enabled ? computeAutomationPostings(rules, state, currentMonth) : [];
  const multi = postings.filter(p => p.monthsDue >= 2 && !p.noChange);
  const pending: PendingCatchup[] = multi.map(batched => {
    const [p = batched] = computeAutomationPostings([batched.rule], state, currentMonth, undefined, rules);
    const base = p.targetKind === 'savingsAccount' ? (state.savings[p.savingsAccountId!] ?? 0)
      : p.targetKind === 'mortgage' ? state.mortgage
      : p.targetKind === 'debt' ? (state.debts[p.debtId!]?.balance ?? 0)
      : state.scalars[p.targetKind];
    return {
      expenseId: p.rule.id, name: p.rule.name, targetKind: p.targetKind, monthsDue: p.monthsDue,
      deltaFull: p.newBalance - base, monthsShort: p.monthsShort ?? 0,
    };
  });
  const immediateIds = new Set(postings.filter(p => p.monthsDue === 1 || p.noChange).map(p => p.rule.id));
  if (immediateIds.size === 0) return { pending, immediate: [] as ResolvedPosting[] };
  const immediate = computeAutomationPostings(
    rules.filter(r => immediateIds.has(r.id)), state, currentMonth, undefined, rules);
  oldApply(st, immediate, currentMonth);
  oldStamp(st, new Set(immediate.map(p => p.rule.id)), currentMonth, immediate);
  return { pending, immediate };
}

// ── The new path, as FinanceContext now runs it ─────────────────────────────

function newApply(st: Slices, postings: ResolvedPosting[], month: string) {
  st.assets = postToAssets(st.assets, postings, month, EMPTY_HOLDINGS);
  if (postsMortgage(postings)) st.homeowner = { ...st.homeowner, currentMortgageBalanceAsOf: month };
  st.pension = postToPension(st.pension, postings);
  st.debts = postToDebts(st.debts, postings);
}
function newStamp(st: Slices, ids: Set<string>, month: string, posted: ResolvedPosting[]) {
  st.savings = stampSavings(st.savings, ids, month, posted);
  st.fixedExpenses = stampFixedExpenses(st.fixedExpenses, ids, month, posted);
  st.pension = stampPension(st.pension, ids, month, posted);
}

// ── Data sets ───────────────────────────────────────────────────────────────

function seedBlob(): ExportPayload {
  const dir = mkdtempSync(join(tmpdir(), 'hr-seed-'));
  try {
    execFileSync(process.execPath, [join(import.meta.dirname, '../../server/seed.js')], {
      env: { ...process.env, DATA_DIR: dir }, stdio: 'ignore',
    });
    const require = createRequire(join(import.meta.dirname, '../../server/package.json'));
    type Db = { prepare(sql: string): { get(...args: unknown[]): unknown }; close(): void };
    const Database = require('better-sqlite3') as new (path: string, opts: { readonly: boolean }) => Db;
    const db = new Database(join(dir, 'database.sqlite'), { readonly: true });
    const row = db.prepare('SELECT content FROM finance_data WHERE id = ?').get('headroom') as { content: string };
    db.close();
    return JSON.parse(row.content) as ExportPayload;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The blob with every automation stamp set `back` months before NOW (and
 *  pension auto-post on), so rules are due. */
function rewound(blob: Partial<ExportPayload>, back: number): Partial<ExportPayload> {
  const stamp = addMonthsKey(NOW, -back);
  return {
    ...blob,
    savings: (blob.savings ?? []).map(s => ({ ...s, lastPostedMonth: stamp })),
    fixedExpenses: (blob.fixedExpenses ?? []).map((e, i) => (i === 0 && !e.destinationKind
      ? { ...e, destinationKind: 'mortgage' as const, lastPostedMonth: stamp }
      : { ...e, lastPostedMonth: stamp })),
    pension: {
      ...PENSION_DEFAULTS, ...blob.pension, otpAutoPost: true, ipsAutoPost: true, ipsAnnualContribution: 15000,
      otpLastPostedMonth: stamp, ipsLastPostedMonth: stamp,
    },
  };
}

/**
 * `rewound` plus the paths the plain data sets miss: two paydown expenses on a
 * debt (one already carrying uncoveredMonths, one due a month earlier), a
 * departed paydown stamp on the same debt, an OTP bonus opted into the budget
 * and the pension base, and a BSU tax credit (a young first-time buyer).
 */
function rich(blob: Partial<ExportPayload>, back: number): Partial<ExportPayload> {
  const base = rewound(blob, back);
  const stamp = (n: number) => addMonthsKey(NOW, -n);
  const jobId = (base.jobs ?? [])[0]?.id;
  return {
    ...base,
    housingMode: 'first_buyer',
    assets: {
      ...base.assets!,
      bsuAnnualContribution: 27500,
      departedPaydowns: { 'debt:gd1': { lastPostedMonth: stamp(back - 1 > 0 ? back - 1 : 1), uncoveredMonths: { [stamp(back + 1)]: 500 } } },
    },
    debts: [...(base.debts ?? []), { id: 'gd1', name: 'Billån', type: 'consumer', balance: 150000, rate: 6, minPayment: 3000 }],
    fixedExpenses: [
      ...(base.fixedExpenses ?? []),
      { id: 'g-debt-a', name: 'Billån', amount: 3000, type: 'fixed', destinationKind: 'debt', debtId: 'gd1',
        lastPostedMonth: stamp(back), uncoveredMonths: { [stamp(back + 1)]: 0 } },
      { id: 'g-debt-b', name: 'Ekstra billån', amount: 1000, type: 'fixed', destinationKind: 'debt', debtId: 'gd1',
        lastPostedMonth: stamp(back + 1) },
    ],
    pension: { ...base.pension!, birthYear: Number(NOW.slice(0, 4)) - 25, otpIncludesBonuses: true, otpJobId: jobId, otpBonusPostedByYear: {} },
    bonuses: [...(base.bonuses ?? []), { id: 'g-bonus', date: `${stamp(1)}-10`, amount: 40000, type: 'annual', jobId, includeInBudget: true }],
  };
}

function inputsFor(blob: Partial<ExportPayload>) {
  const housingMode = (blob.housingMode ?? 'first_buyer');
  const homeowner = { ...blob.homeowner, rente: blob.homeowner?.rente ?? 5.5, nedbetalingstid: blob.homeowner?.nedbetalingstid ?? 25 } as HomeownerData;
  const slices: Slices = {
    assets: blob.assets!,
    pension: { ...PENSION_DEFAULTS, ...blob.pension },
    debts: blob.debts ?? [],
    homeowner,
    savings: blob.savings ?? [],
    fixedExpenses: blob.fixedExpenses ?? [],
  };
  const mortgage = currentMortgage(housingMode, slices.assets, homeowner, blob.transition, NOW);
  const net: NetIncomeInput = {
    salaries: blob.salaries ?? [], jobs: blob.jobs ?? [], income: blob.income ?? 0, region: (blob.region ?? 'no'),
    customTaxRatePct: blob.customTaxRatePct ?? 30, ipsAnnualContribution: slices.pension.ipsAnnualContribution,
    annualMortgageInterest: annualMortgageInterest(mortgage),
    // As FinanceContext's bsuTaxCredit.
    bsuCredit: calcBsuTaxCredit(slices.assets.bsuAnnualContribution, {
      age: slices.pension.birthYear > 1900 ? new Date().getFullYear() - slices.pension.birthYear : -1,
      ownsHome: housingMode !== 'first_buyer',
      used: slices.assets.bsuUsed,
    }),
    bonuses: (blob.bonuses ?? []), overtime: (blob.overtime ?? []), taxCard: blob.taxCard,
    feriepengesatsPct: blob.employerCostConfig?.feriepengesatsPct ?? 12,
  };
  const ruleInput = (netIncomeFor: (m: string) => number): AutomationRulesInput & { salaries: SalaryEntry[] } => ({
    currentMonth: NOW,
    savings: slices.savings,
    savingsMonthOverrides: blob.savingsMonthOverrides ?? {},
    fixedExpenses: slices.fixedExpenses,
    budgetMonthlyIncomes: outlayAdjustedIncomes(blob.monthlyIncomes ?? {}, blob.payslips ?? {}, blob.dailyTransactions ?? []),
    netIncomeFor,
    savingsTargetPercent: blob.savingsTargetPercent ?? 20,
    savingsAllocations: blob.savingsAllocations ?? [],
    debts: slices.debts,
    housingMode,
    pension: slices.pension,
    pensionableIncome: oldGross(blob.salaries ?? [], blob.jobs ?? [], NOW),
    salaries: blob.salaries ?? [],
    jobs: blob.jobs ?? [],
    bonuses: (blob.bonuses ?? []),
    overtime: (blob.overtime ?? []),
    departedPaydowns: slices.assets.departedPaydowns,
    pensionRuleNames: LABELS,
  });
  return { slices, housingMode, mortgage, net, ruleInput };
}

const clone = <T,>(v: T): T => structuredClone(v);

let seed: ExportPayload;
beforeAll(() => { seed = seedBlob(); }, 30000);

const SETS: [string, () => Partial<ExportPayload>][] = [
  ['demo', () => getDemoData()],
  ['demo, stamps 1 month back', () => rewound(getDemoData(), 1)],
  ['demo, stamps 3 months back', () => rewound(getDemoData(), 3)],
  ['seed', () => seed],
  ['seed, stamps 1 month back', () => rewound(seed, 1)],
  ['seed, stamps 3 months back', () => rewound(seed, 3)],
  ['demo with debt paydowns, departed stamp, OTP bonus and BSU credit, 1 month back', () => rich(getDemoData(), 1)],
  ['demo with debt paydowns, departed stamp, OTP bonus and BSU credit, 3 months back', () => rich(getDemoData(), 3)],
  ['seed with debt paydowns, departed stamp, OTP bonus and BSU credit, 1 month back', () => rich(seed, 1)],
  ['seed with debt paydowns, departed stamp, OTP bonus and BSU credit, 3 months back', () => rich(seed, 3)],
];

// The old code posted each expense on a loan by itself. Several on one loan now
// post together (loanCatchUpOrder.test.ts), so one of the two is left out here.
const onePerLoan = (rules: AutomationRule[]) => rules.filter(r => r.id !== 'g-debt-b');

describe.each(SETS)('the moved automation equals the old inline code: %s', (_name, data) => {
  it('derives the same net income for every month of the year', () => {
    const { net } = inputsFor(data());
    for (let m = addMonthsKey(NOW, -14); m <= addMonthsKey(NOW, 2); m = addMonthsKey(m, 1)) {
      expect(netMonthlyIncome(net, m)).toBe(oldDerivedNetMonthlyFor(net, m));
    }
  });

  it('builds the same rules and state', () => {
    const { slices, housingMode, mortgage, net, ruleInput } = inputsFor(data());
    const oldRules = oldAutomationRules(ruleInput(m => oldDerivedNetMonthlyFor(net, m)));
    const newRules = buildAutomationRules(ruleInput(m => netMonthlyIncome(net, m)));
    expect(newRules).toEqual(oldRules);
    expect(buildAutomationState({ ...slices, housingMode, mortgage })).toEqual(oldAutomationState(slices, housingMode, mortgage));
  });

  it.each([true, false])('the runner gives the same pending prompts, postings and written slices (automation on: %s)', (enabled) => {
    const { slices, housingMode, mortgage, net, ruleInput } = inputsFor(data());
    const rules = onePerLoan(buildAutomationRules(ruleInput(m => netMonthlyIncome(net, m))));
    const state = buildAutomationState({ ...slices, housingMode, mortgage });
    const oldSt = clone(slices);
    const old = oldRunner(oldSt, rules, state, NOW, enabled);
    const run = planMonthlyRun(rules, state, NOW, enabled);
    expect(run.pending).toEqual(old.pending);
    expect(run.immediate).toEqual(old.immediate);
    const newSt = clone(slices);
    if (run.immediate.length) {
      newApply(newSt, run.immediate, NOW);
      newStamp(newSt, new Set(run.immediate.map(p => p.rule.id)), NOW, run.immediate);
    }
    expect(newSt).toEqual(oldSt);
  });

  it.each(['all', 'one'] as const)('answering every catch-up with "%s" writes the same slices', (choice) => {
    const { slices, housingMode, mortgage, net, ruleInput } = inputsFor(data());
    const rules = onePerLoan(buildAutomationRules(ruleInput(m => netMonthlyIncome(net, m))));
    const state = buildAutomationState({ ...slices, housingMode, mortgage });
    for (const p of planMonthlyRun(rules, state, NOW, true).pending) {
      const [old] = computeAutomationPostings(
        rules.filter(r => r.id === p.expenseId), state, NOW, choice === 'one' ? 1 : undefined, rules);
      const [posting] = catchupPostings(rules, state, NOW, { [p.expenseId]: choice });
      expect(posting).toEqual(old);
      const oldSt = clone(slices);
      if (old) oldApply(oldSt, [old], NOW);
      oldStamp(oldSt, new Set([p.expenseId]), NOW, old ? [old] : []);
      const newSt = clone(slices);
      if (posting) newApply(newSt, [posting], NOW);
      newStamp(newSt, new Set([p.expenseId]), NOW, posting ? [posting] : []);
      expect(newSt).toEqual(oldSt);
    }
  });

  it('builds the same month snapshots', () => {
    const blob = data();
    const { slices, housingMode } = inputsFor(blob);
    const debts = slices.debts;
    const totalDebt = debts.reduce((s, d) => s + Math.max(0, d.balance), 0);
    expect(netWorthSnapshotValue(slices.assets, debts)).toBe(Math.round(computeEquityBreakdown(slices.assets).totalEquity - totalDebt));
    const assets = slices.assets;
    const old = {
      assets: assets.coOwners === undefined ? assets : { ...assets, coOwners: snapshotCoOwners(assets.coOwners, NOW) },
      loan: blob.loan, pension: slices.pension, homeowner: slices.homeowner, transition: blob.transition, housingMode, debts,
      v: 3,
      fixedExpenses: slices.fixedExpenses,
      savings: slices.savings,
      assumptions: { savingsTargetPercent: 20, growthReturnRate: 7, houseGrowthRate: 3 },
      categoryBudgets: blob.categoryBudgets ?? {},
      source: 'auto',
    };
    const snap = liveBalanceSnapshot({
      assets, loan: blob.loan!, pension: slices.pension, homeowner: slices.homeowner, transition: blob.transition!, housingMode, debts,
      fixedExpenses: slices.fixedExpenses, savings: slices.savings, savingsTargetPercent: 20, growthReturnRate: 7, houseGrowthRate: 3,
      categoryBudgets: blob.categoryBudgets ?? {},
    }, NOW);
    expect(stableStringify(snap)).toBe(stableStringify(old));
  });
});

describe('the rich data sets exercise the paths they are for', () => {
  it.each([() => getDemoData(), () => seed])('debt postings, the departed rule, the uncovered rewrite, the OTP bonus and the BSU credit', (get) => {
    const one = inputsFor(rich(get(), 1));
    expect(one.net.bsuCredit).toBeGreaterThan(0);
    const rules1 = buildAutomationRules(one.ruleInput(m => netMonthlyIncome(one.net, m)));
    expect(rules1.some(r => r.id === 'departed:debt:gd1' && r.paused)).toBe(true);
    const state1 = buildAutomationState({ ...one.slices, housingMode: one.housingMode, mortgage: one.mortgage });
    const run1 = planMonthlyRun(onePerLoan(rules1), state1, NOW, true);
    // The bonus month is due in the one-month run: the OTP posting carries its share.
    expect(run1.immediate.find(p => p.rule.id === PENSION_OTP_RULE_ID)?.rule.otpBonusByYear).toBeTruthy();
    const st = clone(one.slices);
    newApply(st, run1.immediate, NOW);
    newStamp(st, new Set(run1.immediate.map(p => p.rule.id)), NOW, run1.immediate);
    expect(st.debts.find(d => d.id === 'gd1')!.balance).toBeLessThan(150000);
    expect(Object.keys(st.pension.otpBonusPosted ?? {})).not.toHaveLength(0);

    const three = inputsFor(rich(get(), 3));
    const rules3 = buildAutomationRules(three.ruleInput(m => netMonthlyIncome(three.net, m)));
    const state3 = buildAutomationState({ ...three.slices, housingMode: three.housingMode, mortgage: three.mortgage });
    expect(planMonthlyRun(rules3, state3, NOW, true).pending.some(p => p.expenseId === 'g-debt-a')).toBe(true);
    // Declining the debt catch-up skips months another rule on the loan still owes, so they are recorded.
    const declined = catchupPostings(rules3, state3, NOW, { 'g-debt-a': 'one', 'g-debt-b': 'all' }).find(p => p.rule.id === 'g-debt-a');
    expect(Object.keys(declined?.uncoveredMonths ?? {}).length).toBeGreaterThan(0);
  });
});

describe('the data sets exercise the runner', () => {
  it('a one-month rewind posts at once and a three-month rewind asks first', () => {
    for (const blob of [getDemoData(), seed]) {
      for (const [back, wantImmediate, wantPending] of [[1, true, false], [3, false, true]] as const) {
        const { slices, housingMode, mortgage, net, ruleInput } = inputsFor(rewound(blob, back));
        const rules = buildAutomationRules(ruleInput(m => netMonthlyIncome(net, m)));
        const run = planMonthlyRun(rules, buildAutomationState({ ...slices, housingMode, mortgage }), NOW, true);
        expect(run.immediate.some(p => !p.noChange)).toBe(wantImmediate);
        expect(run.pending.length > 0).toBe(wantPending);
      }
    }
  });
});

describe('buildAutomationRules marks a plan paydown as extra principal', () => {
  it('flags the expense its allocation row governs, not the regular instalment', () => {
    const { ruleInput, net } = inputsFor(getDemoData());
    const expense = (over: Partial<FixedExpense>): FixedExpense =>
      ({ id: 'x', name: 'Loan', amount: 1000, destinationKind: 'debt', debtId: 'd1', ...over });
    const rules = buildAutomationRules({
      ...ruleInput(m => netMonthlyIncome(net, m)),
      housingMode: 'homeowner',
      debts: [{ id: 'd1', name: 'Loan', balance: 50_000, rate: 12, minPayment: 2000 } as Debt],
      savingsAllocations: [{ id: 'row', percent: 10, destinationKind: 'debt', debtId: 'd1' }],
      fixedExpenses: [
        expense({ id: 'plan', allocationId: 'row' }), expense({ id: 'regular' }),
        expense({ id: 'pausedPlan', allocationId: 'row', automationPaused: true, lastPostedMonth: '2026-04' }),
      ],
    });
    expect(rules.find(r => r.id === 'plan')?.extraPrincipal).toBe(true);
    expect(rules.find(r => r.id === 'regular')?.extraPrincipal).toBeUndefined();
    // A paused plan paydown's stamp still counts as extra principal, not as an instalment.
    expect(rules.find(r => r.id === 'pausedPlan')).toMatchObject({ paused: true, extraPrincipal: true });
  });
});

describe('stampFixedExpenses records what a plan paydown moved free of interest', () => {
  it("writes the posting's record and drops an empty one", () => {
    const e: FixedExpense = { id: 'plan', name: 'Plan', amount: 2000, destinationKind: 'debt', debtId: 'd1', lastPostedMonth: '2026-04' };
    const posting = (moved: Record<string, number>) =>
      [{ rule: { id: 'plan' }, moved }] as unknown as Parameters<typeof stampFixedExpenses>[3];
    const [stamped] = stampFixedExpenses([e], new Set(['plan']), '2026-07', posting({ '2026-05': 2000 }));
    expect(stamped).toMatchObject({ lastPostedMonth: '2026-07', moved: { '2026-05': 2000 } });
    const [cleared] = stampFixedExpenses([stamped], new Set(['plan']), '2026-08', posting({}));
    expect('moved' in cleared).toBe(false);
    const charged = [{ rule: { id: 'plan' }, movedCharged: { '2026-08': 4500 } }] as unknown as Parameters<typeof stampFixedExpenses>[3];
    const [withCharged] = stampFixedExpenses([cleared], new Set(['plan']), '2026-08', charged);
    expect(withCharged.movedCharged).toEqual({ '2026-08': 4500 });
  });
});

describe('the order of the catch-up questions', () => {
  it('is loans before savings, instalments before plan paydowns, then the largest amount', () => {
    const rule = (id: string, amount: number, over: Partial<AutomationRule>): AutomationRule =>
      ({ id, name: id, amount, targetKind: 'debt', debtId: id, startMonth: NOW, lastPostedMonth: addMonthsKey(NOW, -3), ...over });
    const rules = [
      rule('buffer', 900, { targetKind: 'bufferAccount', debtId: undefined }),
      rule('plan', 9000, { extraPrincipal: true }),
      rule('small', 1000, {}),
      rule('portfolio', 5000, { targetKind: 'portfolio', debtId: undefined }),
      rule('big', 3000, {}),
      rule('home', 2000, { targetKind: 'mortgage', debtId: undefined }),
    ];
    const debts = Object.fromEntries(['plan', 'small', 'big'].map(id => [id, { balance: 50_000, rate: 6, minPayment: 2000 }]));
    const state: AutomationState = {
      savings: {}, scalars: { bufferAccount: 0, portfolio: 0, bsu: 0, pensionOtp: 0, pensionIps: 0 },
      mortgage: 100_000, mortgageRate: 5, debts, housingMode: 'homeowner',
    };
    expect(planMonthlyRun(rules, state, NOW, true).pending.map(p => p.expenseId))
      .toEqual(['big', 'home', 'small', 'plan', 'buffer', 'portfolio']);
  });
});
