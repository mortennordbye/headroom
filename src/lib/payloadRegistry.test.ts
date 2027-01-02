import { describe, it, expect } from 'vitest';
import {
  makePayloadRegistry,
  applyPersistedFields,
  derivePayload,
  persistedKeys,
  ABSENT,
  whenDefined,
  whenTruthy,
  whenBoolean,
  whenString,
  whenNumber,
  whenArray,
  whenOneOf,
  mergedWith,
  type PayloadDefaults,
  type PayloadRegistry,
  type PayloadSetters,
  type PersistedKey,
  type BuiltPayload,
} from './payloadRegistry';
import { DEFAULT_EMPLOYER_COST_CONFIG, DEFAULT_BILLING_CONFIG } from './employerCost';
import { DEFAULT_COMPANY_MODEL } from './company/companyCost';
import { getDemoData } from './demoData';
import type {
  ExportPayload, Assets, LoanData, Pension, HomeownerData, TransitionData,
  FixedExpense, Debt, DailyTransaction, TransactionTemplate, BalanceSnapshot,
  MonthlyPayslip, JobEntry, SalaryEntry, BonusEntry, OvertimeEntry, HoursSnapshot, BilledHoursEntry, Goal, Residence,
} from '../context/FinanceContext';
import type { CategoryRule } from './categorize';
import type { LabelRule } from './labelRules';
import type { TransferRule } from './transferRules';
import type { SecondHomeScenario } from './secondHome';

// ── Injection defaults for the registry. Recognizable (all-9s) so the reset
// test can assert a 'reset' object field dropped to exactly this value. ──
const defAssets: Assets = {
  portfolio: 9, unrealizedGain: 9, shieldingDeduction: 9, taxRate: 9, bsu: 9, bsuAnnualContribution: 9, savings: 0, savingsAccounts: [],
  houseValue: 9, houseDebt: 9, crypto: 9, cryptoUnrealizedGain: 9, cryptoTaxRate: 9, bufferAccount: 9,
};
const defLoan: LoanData = {
  arslonn: 9, eksisterendeGjeld: 9, egenkapital: 9, laanebelop: 9, rente: 9, nedbetalingstid: 9,
  termingebyr: 9, etableringsgebyr: 9, betingetLaan: 9, kjoepesum: 9, gyldigTil: 'x',
};
const defPension: Pension = {
  otpBalance: 9, otpEmployerPct: 9, otpEmployeePct: 9, otpGrowthRate: 9, otpIncludesBonuses: false, otpIncludesOvertime: false,
  ipsBalance: 9, pkbBalance: 9, ipsAnnualContribution: 9, ipsGrowthRate: 9, birthYear: 9, retirementAge: 9,
  folketrygdBeholdning: 9, folketrygdSingle: true, pensionPayoutYears: 9, afpEligible: false,
  otpAutoPost: false, ipsAutoPost: false,
};
const defHomeowner: HomeownerData = {
  originalLoanAmount: 9, rente: 9, nedbetalingstid: 9, termingebyr: 9,
};
const defTransition: TransitionData = {
  currentHouseValue: 9, agentFeePercent: 9, documentFee: 9,
  otherSaleCosts: 9, bridgeMonths: 9, bridgeLoanRate: 9,
};
const defFixed: FixedExpense[] = [{ id: 'def-fx', name: 'Def', amount: 9, type: 'fixed' }];

const testDefaults: PayloadDefaults = {
  assets: defAssets, loan: defLoan, pension: defPension,
  homeowner: defHomeowner, transition: defTransition, fixedExpenses: defFixed,
};

const registry: PayloadRegistry = makePayloadRegistry(testDefaults);
const KEYS = persistedKeys(registry);

// ── A fully-populated, canonical payload: every persisted field carries a
// distinct non-default value, and the transform-bearing fields (assets,
// snapshots, dailyTransactions, merged configs) are already in the exact shape
// their read produces, so applyPayload→buildPayload is a pure identity. ──
const canonicalAssets: Assets = {
  portfolio: 111, unrealizedGain: 222, shieldingDeduction: 123, taxRate: 30, bsu: 333, bsuAnnualContribution: 0, savings: 0,
  savingsAccounts: [{ id: 'sav-1', name: 'Sparekonto', balance: 444 }],
  houseValue: 555, houseDebt: 666, crypto: 777, cryptoUnrealizedGain: 888, cryptoTaxRate: 20, bufferAccount: 999,
  coOwners: [{ id: 'coo-1', name: 'Medeier 1', ownershipPct: 50, debtSharePct: 40, since: '2024-03', until: '2026-01' }],
  bufferEarmarks: [{ id: 'em-1', label: 'Feriepengetrekk', amount: 25000, until: '2027-06' }, { id: 'em-2', label: 'Bilservice', amount: 6000 }],
  bsuTotalDeposited: 321,
  portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 101, portfolioDepositsAsOf: '2026-05-03',
  bsuUsed: true,
};
const canonicalLoan: LoanData = {
  arslonn: 700000, eksisterendeGjeld: 1, egenkapital: 400000, laanebelop: 2500000, rente: 4.5, nedbetalingstid: 20,
  termingebyr: 60, etableringsgebyr: 2, betingetLaan: 2000000, kjoepesum: 3000000, gyldigTil: '1. jan 2030',
};
const canonicalPension: Pension = {
  otpBalance: 100, otpEmployerPct: 6, otpEmployeePct: 1, otpGrowthRate: 4, otpIncludesBonuses: true, otpIncludesOvertime: true, otpIncludesOnCall: false, otpUsesLastYearPay: true, otpJobId: 'j1',
  ipsBalance: 200, pkbBalance: 400, ipsAnnualContribution: 300, ipsGrowthRate: 6, birthYear: 1988, retirementAge: 68,
  folketrygdBeholdning: 850000, folketrygdSingle: false, pensionPayoutYears: 12, afpEligible: true,
  otpAutoPost: true, ipsAutoPost: true, otpLastPostedMonth: '2026-05', ipsLastPostedMonth: '2026-05',
  otpBonusPostedByYear: { '2025': 1200, '2026': 0 },
};
const canonicalHomeowner: HomeownerData = {
  originalLoanAmount: 2600000, rente: 5, nedbetalingstid: 22, termingebyr: 55,
};
const canonicalTransition: TransitionData = {
  currentHouseValue: 5000000, agentFeePercent: 2.5, documentFee: 8000,
  otherSaleCosts: 100, bridgeMonths: 3, bridgeLoanRate: 6, nextHomeOwnershipPct: 60,
};
const canonicalSnapshot: BalanceSnapshot = {
  assets: { ...canonicalAssets, savings: 0, savingsAccounts: [{ id: 'sav-s1', name: 'S', balance: 1000 }] },
  loan: canonicalLoan, pension: canonicalPension, homeowner: canonicalHomeowner,
  transition: canonicalTransition, housingMode: 'homeowner',
  debts: [{ id: 'snap-debt-1', name: 'D', type: 'consumer', balance: 5000, rate: 10, minPayment: 500 }],
  v: 2,
  source: 'auto',
  fixedExpenses: [{ id: 'snap-fx-1', name: 'Huslån', amount: 16500, type: 'fixed' }],
  assumptions: { savingsTargetPercent: 20, growthReturnRate: 7, houseGrowthRate: 3 },
  categoryBudgets: { groceries: 4000 },
};
const canonicalTx: DailyTransaction[] = [
  { id: 'tx-1', date: '2026-01-05', description: 'A', amount: 100, category: 'groceries', categorySource: 'auto' },
  { id: 'tx-2', date: '2026-01-06', description: 'B', amount: 200, kind: 'expense' },
  { id: 'tx-3', date: '2026-01-07', description: 'Lunsj', amount: 300, kind: 'expense', segment: 'outlay', outlayRefund: { month: '2026-02', source: 'manual' } },
];
const canonicalDebts: Debt[] = [{ id: 'debt-1', name: 'Studielån', type: 'student', balance: 200000, rate: 4.9, minPayment: 3000 }];
const canonicalTemplates: TransactionTemplate[] = [{ id: 'rt-1', description: 'Kaffe', amount: 49, category: 'dining' }];
const canonicalCategoryRules: CategoryRule[] = [{ id: 'cr-1', match: 'rema', category: 'groceries' }];
const canonicalLabelRules: LabelRule[] = [{ id: 'lr-1', match: 'rema', label: 'Rema 1000' }];
const canonicalTransferRules: TransferRule[] = [{ id: 'tr-1', match: 'morrow bank' }];
const canonicalPayslips: Record<string, MonthlyPayslip> = { '2026-01': { gross: 60000, net: 42000, tax: 18000, base: 58000 } };
const canonicalJobs: JobEntry[] = [{ id: 'job-1', startDate: '2024-01', endDate: null, employer: 'E', role: 'R', contractedHoursPerWeek: 37.5, billingRate: 1200, commissionPct: 5 }];
const canonicalSalaries: SalaryEntry[] = [{ id: 'sal-1', jobId: 'job-1', effectiveDate: '2024-01', grossAnnual: 700000, changeType: 'initial' }];
const canonicalBonuses: BonusEntry[] = [{ id: 'bon-1', date: '2026-01-01', amount: 40000, type: 'annual', holidayPay: true }];
const canonicalOvertime: OvertimeEntry[] = [{ id: 'ot-1', date: '2026-01-02', hours: 10, amount: 5000 }, { id: 'ot-2', date: '2026-01-02', hours: 0, amount: 6000, kind: 'onCall' }];
const canonicalHours: HoursSnapshot[] = [{ id: 'hs-1', periodMonth: '2026-01', actualHoursPerWeek: 40 }];
const canonicalBilled: BilledHoursEntry[] = [{ id: 'bil-1', jobId: 'job-1', periodMonth: '2026-01', hours: 130, rate: 1200 }];
const canonicalGoals: Goal[] = [{ id: 'goal-1', name: 'Buffer', target: 100000, source: 'bufferAccount' }];
const canonicalResidences: Residence[] = [{ id: 'res-1', address: 'Storgata 1', propertyType: 'borettslag', purchasePrice: 3800000, purchaseCosts: 12000, jointDebtShare: 350000, moveInDate: '2021-03', moveOutDate: null, salePrice: null, notes: '2-roms' }];
const canonicalSecondHome: SecondHomeScenario[] = [{
  id: 'sh-1', name: 'Utleie', strategy: 'rent',
  purchasePrice: 4000000, dokumentavgiftPct: 2.5, tinglysingsgebyr: 585, otherPurchaseCosts: 0,
  equityShare: 0.25, mortgageRatePct: 5.5, termYears: 25,
  monthlyRent: 15000, vacancyPct: 5, monthlyOperatingCosts: 3000, deductibleCostsAnnual: 36000,
  renovationCost: 0, afterRepairValue: 4000000, refinanceLtvPct: 75,
  holdYears: 10, annualAppreciationPct: 3, saleAgentFeePct: 3, documentedImprovements: 0,
  marginalWealthTaxPct: 0.85, wealthTaxFromBalances: true,
  homeUse: 'own', letTerm: 'long', letScope: 'part', ownSharePct: 60, letMonths: 11, livedMonths: 24, holidayYears: 5,
}];

function fullPayload(): ExportPayload {
  return {
    income: 62000,
    monthlyIncomes: { '2026-01': 61000 },
    savingsMonthOverrides: { '2026-02': 0 },
    payslips: canonicalPayslips,
    netWorthHistory: { '2026-01': 1234567 },
    netWorthHistoryDeductions: { '2026-01': { debt: 1000 } },
    balanceSnapshots: { '2026-01': canonicalSnapshot },
    fixedExpenses: [{ id: 'fx-1', name: 'Huslån', amount: 16500, type: 'fixed' }],
    savings: [{ id: 'sv-1', name: 'Bufferkonto', amount: 2000, mode: 'amount' as const, destinationKind: 'bufferAccount' as const }],
    dailyTransactions: canonicalTx,
    deletedBankIds: ['eb-old-1'],
    deletedBankTombstones: [{ id: 'eb-old-1', date: '2026-01-05', amount: 120, description: 'Old bank row', kind: 'expense' }],
    accountLabels: { 'ab12:u1': 'My Card' },
    categoryRules: canonicalCategoryRules,
    labelRules: canonicalLabelRules,
    transferRules: canonicalTransferRules,
    outlayRules: [{ id: 'or-1', match: 'Lunsjkollektivet' }],
    categoryBudgets: { groceries: 4000 },
    debts: canonicalDebts,
    assets: canonicalAssets,
    loan: canonicalLoan,
    pension: canonicalPension,
    recurringTemplates: canonicalTemplates,
    housingMode: 'homeowner',
    homeowner: canonicalHomeowner,
    transition: canonicalTransition,
    lang: 'en',
    savingsTargetPercent: 25,
    growthReturnRate: 8,
    forecastAssumptions: {
      a: { raisePct: 5, savingsPct: 30, returnPct: 7, inflationPct: 3, years: 20, extraMonthly: 4000 },
      b: { raisePct: null, savingsPct: null, returnPct: 9, inflationPct: null, years: null, extraMonthly: null },
      compareOn: true,
    },
    houseGrowthRate: 4,
    cashGrowthRate: 2,
    cryptoGrowthRate: 1,
    displayCurrency: 'USD',
    nokToUsd: 0.095,
    customCurrencyCode: 'SEK',
    customCurrencyRate: 1.05,
    jobs: canonicalJobs,
    salaries: canonicalSalaries,
    residences: canonicalResidences,
    secondHomeScenarios: canonicalSecondHome,
    boligAssumptions: { baseSalaryOverride: 650000, bonusAnnual: 50000, includeBonus: true, rentFactorPct: 80, creditFramesOverride: 120000, liquidOverride: 300000 },
    bonuses: canonicalBonuses,
    overtime: canonicalOvertime,
    hoursSnapshots: canonicalHours,
    billedHours: canonicalBilled,
    goals: canonicalGoals,
    savingsAllocations: [
      { id: 'al-1', percent: 60, destinationKind: 'portfolio' as const },
      { id: 'al-2', percent: 40, destinationKind: 'savingsAccount' as const, savingsAccountId: 'sav-1' },
    ],
    region: 'generic',
    customTaxRatePct: 28,
    taxCard: { kind: 'table', table: '8130', year: 2026 },
    skatteetaten: { importedAt: '2026-12-06', lastMonth: '2026-10', settlements: [{ year: 2025, income: 400000, withheld: 90000, assessedTax: 85000 }], prognosis: { year: 2026, income: 500000, tax: 120000 } },
    employerCostConfig: { ...DEFAULT_EMPLOYER_COST_CONFIG },
    billingConfig: { ...DEFAULT_BILLING_CONFIG },
    // Non-default on purpose, so a round trip is told apart from a reset.
    companyModel: {
      ...DEFAULT_COMPANY_MODEL, mode: 'advanced', selfGroupId: 'tl',
      levers: { utilizationPp: 3, ratePct: 5, salaryPct: 0, realizationPp: -1 },
    },
    holdings: {
      provider: 'nordnet', importedAt: '2026-12-05',
      accounts: [{ id: '111', type: 'Aksjesparekonto', target: 'portfolio', holdings: [
        { name: 'Fond', kind: 'fund', isin: 'NO1', currency: 'NOK', quantity: 2.5, avgPrice: 100, lastPrice: 120, value: 300, cost: 250, feePct: 0.2 },
      ] }],
      history: [{ date: '2026-12-05', value: 300, cost: 250 }],
      applied: { portfolio: 300, unrealizedGain: 50 },
      appliedAt: { portfolio: '2026-12-05', unrealizedGain: '2026-12-05' },
      flows: { '111': {
        from: '2019-03-03', to: '2026-12-01',
        rows: [
          { d: '2019-03-03', k: 'in', a: 240, key: 'k1' },
          { d: '2026-11-02', k: 'out', a: 10, key: 'k2' },
          { d: '2026-11-20', k: 'div', a: 4.5, key: 'k3' },
        ],
        cancelled: ['k4'],
      } },
    },
    companies: {
      companies: [
        { id: 'c1', name: 'Holding AS', orgnr: '999888771', form: 'AS', role: 'holding', equity: 500000, taxValue: 450000, accountsYear: 2025, pos: { x: 10, y: 120 } },
        { id: 'c2', name: 'Drift AS', form: 'AS', role: 'operating', equity: 200000, annualResult: 90000, value: 400000 },
      ],
      others: [{ id: 'o1', name: 'Medeier', pos: { x: 300, y: 120 } }],
      links: [{ owner: 'me', company: 'c1', pct: 100 }, { owner: 'c1', company: 'c2', pct: 60 }, { owner: 'o1', company: 'c2', pct: 40 }],
      mePos: { x: 10, y: 0 },
    },
    hiddenNavItems: ['forecast'],
    onboardingCompleted: true,
    assumptionsNudgeDismissed: true,
    incomeReminderDismissedMonth: '2026-01',
    conservativeNudgeDismissedMonth: '2026-01',
    payday: 25,
    reminders: {
      items: { payslip: { on: true, when: 'monthDay', n: 22, time: '08:30', repeat: true } },
      snoozedUntil: { holdings: '2026-02-02' },
      skipped: { skatteetaten: '2026-01-10' },
    },
    aiContext: 'Go independent in ~3 years.',
    profile: { name: 'Alex Doe', birthDate: '1990-05-01' },
    // Non-null overrides on purpose: `null` is the default, so a null here would
    // not distinguish "round-tripped" from "reset to default".
    capacityOverrides: { arslonn: 720000, gjeld: 150000, egenkapital: 900000 },
    employerSalaryOverride: 810000,
    dismissedLinkSuggestions: ['fe-1'],
    dismissedRecurringSuggestions: ['spotify'],
    transferHintDismissed: true,
    automationEnabled: false,
    projectionIncludeGrowth: true,
    touched: { 'pension.otpGrowthRate': '2026-05' },
  };
}

// Run a blob through the registry (apply → derive) over a mutable state store,
// exactly as FinanceContext does with the React setters bound instead.
function roundTrip(data: Partial<ExportPayload>, resetMissing: boolean, seed: Partial<Record<PersistedKey, unknown>> = {}) {
  const state: Record<string, unknown> = { ...seed };
  const setters = Object.fromEntries(
    KEYS.map((k) => [k, (v: unknown) => { state[k] = v; }]),
  ) as unknown as PayloadSetters;
  applyPersistedFields(registry, setters, data, resetMissing);
  return state;
}

describe('payloadRegistry — exhaustiveness', () => {
  it('registers exactly the 74 persisted fields (currentMonth excluded)', () => {
    expect(KEYS).toHaveLength(74);
    expect(KEYS).not.toContain('currentMonth');
  });

  it('partitions every field into reset (49) or preserve (25)', () => {
    const reset = KEYS.filter((k) => registry[k].group === 'reset');
    const preserve = KEYS.filter((k) => registry[k].group === 'preserve');
    expect(reset).toHaveLength(49);
    expect(preserve).toHaveLength(25);
    // The load/import distinction, locked field-for-field.
    expect(new Set(preserve)).toEqual(new Set([
      'lang', 'savingsTargetPercent', 'growthReturnRate', 'forecastAssumptions', 'houseGrowthRate',
      'cashGrowthRate', 'cryptoGrowthRate', 'displayCurrency', 'nokToUsd', 'customCurrencyCode',
      'customCurrencyRate', 'jobs', 'salaries', 'residences', 'secondHomeScenarios', 'bonuses', 'overtime', 'hoursSnapshots', 'billedHours', 'goals', 'savingsAllocations', 'region',
      'customTaxRatePct', 'hiddenNavItems', 'profile',
    ]));
  });

  it('every reset field has a default; no preserve field does', () => {
    for (const k of KEYS) {
      if (registry[k].group === 'reset') expect(registry[k].default, k).not.toBeUndefined();
      else expect(registry[k].default, k).toBeUndefined();
    }
  });
});

describe('payloadRegistry — co-owners', () => {
  it('leaves coOwners absent when the stored blob has none (a plain load stays clean)', () => {
    const { coOwners: _drop, ...noCo } = canonicalAssets;
    const state = roundTrip({ ...fullPayload(), assets: noCo }, true);
    expect('coOwners' in (state.assets as Assets)).toBe(false);
  });
});

describe('payloadRegistry — buffer earmarks', () => {
  it('leaves bufferEarmarks absent when the stored blob has none', () => {
    const { bufferEarmarks: _drop, ...none } = canonicalAssets;
    const state = roundTrip({ ...fullPayload(), assets: none }, true);
    expect('bufferEarmarks' in (state.assets as Assets)).toBe(false);
  });

  it('cleans a broken stored row on load', () => {
    const state = roundTrip({
      ...fullPayload(),
      assets: { ...canonicalAssets, bufferEarmarks: [{ id: 'em-1', label: 'Ferie', amount: '1 000', until: 'soon' }] } as unknown as Assets,
    }, true);
    expect((state.assets as Assets).bufferEarmarks).toEqual([{ id: 'em-1', label: 'Ferie', amount: 1000 }]);
  });
});

describe('payloadRegistry — BSU total deposited', () => {
  const withDeposited = (v: unknown) =>
    roundTrip({ ...fullPayload(), assets: { ...canonicalAssets, bsuTotalDeposited: v } as Assets }, true).assets as Assets;

  it('leaves bsuTotalDeposited absent when the stored blob has none (older blobs stay unchanged)', () => {
    const { bsuTotalDeposited: _drop, ...noDeposited } = canonicalAssets;
    const state = roundTrip({ ...fullPayload(), assets: noDeposited }, true);
    expect('bsuTotalDeposited' in (state.assets as Assets)).toBe(false);
  });

  it('keeps a valid amount, including 0', () => {
    expect(withDeposited(120000).bsuTotalDeposited).toBe(120000);
    expect(withDeposited(0).bsuTotalDeposited).toBe(0);
  });

  it('coerces a numeric string and drops a non-finite or negative value', () => {
    expect(withDeposited('120 000').bsuTotalDeposited).toBe(120000);
    for (const bad of [NaN, -1, 'abc', null]) {
      expect('bsuTotalDeposited' in withDeposited(bad), String(bad)).toBe(false);
    }
  });
});

describe('payloadRegistry — BSU used', () => {
  const withUsed = (v: unknown) =>
    roundTrip({ ...fullPayload(), assets: { ...canonicalAssets, bsuUsed: v } as Assets }, true).assets as Assets;

  it('keeps true and drops anything else, so an older blob stays unchanged', () => {
    expect(withUsed(true).bsuUsed).toBe(true);
    for (const v of [undefined, false, 'true', 1, null]) {
      expect('bsuUsed' in withUsed(v), String(v)).toBe(false);
    }
  });
});

describe('payloadRegistry — portfolio account', () => {
  const read = (type: unknown, deposits: unknown, asOf?: unknown) => {
    const { portfolioAccountType: _t, portfolioDeposits: _d, portfolioDepositsAsOf: _o, ...rest } = canonicalAssets;
    const a = roundTrip({ ...fullPayload(), assets: { ...rest, portfolioAccountType: type, portfolioDeposits: deposits, portfolioDepositsAsOf: asOf } as Assets }, true).assets as Assets;
    return { ...('portfolioAccountType' in a ? { type: a.portfolioAccountType } : {}), ...('portfolioDeposits' in a ? { deposits: a.portfolioDeposits } : {}), ...('portfolioDepositsAsOf' in a ? { asOf: a.portfolioDepositsAsOf } : {}) };
  };

  it('keeps valid values and drops the rest, so not entered stays absent', () => {
    expect(read('aksjesparekonto', 0)).toEqual({ type: 'aksjesparekonto', deposits: 0 });
    expect(read('ordinary', undefined)).toEqual({ type: 'ordinary' });
    expect(read(undefined, undefined)).toEqual({});
    for (const bad of [-1, NaN, 'abc', null, {}]) expect(read('other', bad), JSON.stringify(bad)).toEqual({});
    expect(read('aksjesparekonto', 5, '2026-05-03')).toEqual({ type: 'aksjesparekonto', deposits: 5, asOf: '2026-05-03' });
    for (const bad of ['2026-02-31', '2026-05', 5, null]) expect(read('aksjesparekonto', 5, bad), String(bad)).toEqual({ type: 'aksjesparekonto', deposits: 5 });
    expect(read('aksjesparekonto', undefined, '2026-05-03')).toEqual({ type: 'aksjesparekonto' });
  });
});

describe('payloadRegistry — round-trip (apply → derive is identity)', () => {
  it('preserves every field of a fully-populated payload, byte-for-byte', () => {
    const input = fullPayload();
    const state = roundTrip(input, false);
    const built = derivePayload(registry, state as BuiltPayload);
    expect(built).toEqual(input);
    // Nothing extra, nothing missing.
    expect(Object.keys(built).sort()).toEqual(Object.keys(input).sort());
  });

  it('is identical whether loaded (resetMissing) or imported when the blob is complete', () => {
    const input = fullPayload();
    const loaded = derivePayload(registry, roundTrip(input, true) as BuiltPayload);
    const imported = derivePayload(registry, roundTrip(input, false) as BuiltPayload);
    expect(loaded).toEqual(imported);
    expect(loaded).toEqual(input);
  });
});

describe('payloadRegistry — resetMissing semantics', () => {
  const seed: Record<PersistedKey, unknown> = Object.fromEntries(
    KEYS.map((k) => [k, `SEED_${k}`]),
  ) as Record<PersistedKey, unknown>;

  it('load (resetMissing=true) drops absent reset fields to their default, leaves preserve fields', () => {
    const state = roundTrip({}, true, seed);
    // reset fields → their registry default
    expect(state.income).toBe(55000);
    expect(state.housingMode).toBe('first_buyer');
    expect(state.onboardingCompleted).toBe(true);
    expect(state.assumptionsNudgeDismissed).toBe(false);
    expect(state.incomeReminderDismissedMonth).toBe('');
    expect(state.assets).toBe(defAssets);
    expect(state.loan).toBe(defLoan);
    expect(state.pension).toBe(defPension);
    expect(state.fixedExpenses).toBe(defFixed);
    expect(state.debts).toEqual([]);
    expect(state.employerCostConfig).toBe(DEFAULT_EMPLOYER_COST_CONFIG);
    expect(state.companyModel).toBe(DEFAULT_COMPANY_MODEL);
    // preserve fields → untouched (kept the seed)
    for (const k of KEYS) {
      if (registry[k].group === 'preserve') expect(state[k], k).toBe(`SEED_${k}`);
    }
  });

  it('import (resetMissing=false) leaves ALL absent fields untouched', () => {
    const state = roundTrip({}, false, seed);
    for (const k of KEYS) expect(state[k], k).toBe(`SEED_${k}`);
  });

  it('a single missing reset field resets on load but is preserved on import', () => {
    const input: Partial<ExportPayload> = { ...fullPayload() };
    delete input.income;
    expect(roundTrip(input, true, seed).income).toBe(55000);
    expect(roundTrip(input, false, seed).income).toBe('SEED_income');
  });

  it('a missing preserve field is never reset, on either path', () => {
    const input: Partial<ExportPayload> = { ...fullPayload() };
    delete input.savingsTargetPercent;
    expect(roundTrip(input, true, seed).savingsTargetPercent).toBe('SEED_savingsTargetPercent');
    expect(roundTrip(input, false, seed).savingsTargetPercent).toBe('SEED_savingsTargetPercent');
  });
});

describe('payloadRegistry — special-case reads preserved', () => {
  it('assets: zeroes the legacy savings scalar and migrates savingsAccounts', () => {
    const state = roundTrip({ assets: { ...canonicalAssets, savings: 12345, savingsAccounts: [] } }, false);
    const a = state.assets as Assets;
    expect(a.savings).toBe(0);
    // empty array + nonzero scalar → one migrated account
    expect(a.savingsAccounts).toEqual([{ id: expect.any(String), name: 'Sparekonto', balance: 12345 }]);
  });

  it('pension/homeowner/transition merge over their default (missing keys filled)', () => {
    // A partial pension keeps the default for keys it omits.
    const state = roundTrip({ pension: { otpBalance: 500 } as Pension }, false);
    expect(state.pension).toEqual({ ...defPension, otpBalance: 500 });
  });

  it('pension.foreignPensions round-trips, a broken row is repaired, and absent stays absent', () => {
    const rows = [
      { id: 'a', name: '401(k)', country: 'USA', kind: 'account', amount: 500_000, startAge: 65, growthRate: 5, payoutYears: 20, tax: 'free', inWealthTax: true, currency: 'USD', foreignAmount: 48_000 },
      { id: 'i', name: 'State pension', country: 'UK', kind: 'income', amount: 6_000, per: 'month', startAge: 68, tax: 'percent', taxPct: 15 },
    ] as Pension['foreignPensions'];
    expect((roundTrip({ pension: { ...defPension, foreignPensions: rows } }, false).pension as Pension).foreignPensions).toEqual(rows);
    expect('foreignPensions' in (roundTrip({ pension: defPension }, true).pension as Pension)).toBe(false);
    const broken = [{ ...rows![0], amount: '1 000', startAge: 200 }] as unknown as Pension['foreignPensions'];
    expect((roundTrip({ pension: { ...defPension, foreignPensions: broken } }, true).pension as Pension).foreignPensions).toEqual([{ ...rows![0], amount: 1000, startAge: 80 }]);
  });

  it('pension.pkbBalance round-trips, and an older pension without it gets the default', () => {
    expect((roundTrip({ pension: { ...defPension, pkbBalance: 74300 } }, false).pension as Pension).pkbBalance).toBe(74300);
    const { pkbBalance: _omit, ...older } = defPension;
    expect((roundTrip({ pension: older }, true).pension as Pension).pkbBalance).toBe(defPension.pkbBalance);
  });

  it('region only accepts the allow-list', () => {
    expect(roundTrip({ region: 'no' }, false).region).toBe('no');
    expect(roundTrip({ region: 'generic' }, false).region).toBe('generic');
    // an invalid region is ignored (field never set)
    expect('region' in roundTrip({ region: 'xx' as 'no' }, false)).toBe(false);
  });

  it('housingMode only accepts the known modes (an unknown one loads as first_buyer)', () => {
    expect(roundTrip({ housingMode: 'transitioning' }, false).housingMode).toBe('transitioning');
    expect('housingMode' in roundTrip({ housingMode: 'renter' as 'homeowner' }, false)).toBe(false);
    expect(roundTrip({ housingMode: 'renter' as 'homeowner' }, true).housingMode).toBe('first_buyer');
  });

  // HISTORY_PLAN §7 downgrade safety: snapshots are stored/re-applied as whole
  // objects (never field-projected), so a field a *newer* client added survives a
  // round-trip through an older reader. Simulate that with an unknown future field.
  it('passes unknown/future snapshot fields through verbatim (downgrade safety)', () => {
    const future = { ...canonicalSnapshot, v: 99, futureField: { nested: 1 } } as unknown as BalanceSnapshot;
    const state = roundTrip({ balanceSnapshots: { '2026-01': future } }, false);
    const out = (state.balanceSnapshots as Record<string, Record<string, unknown>>)['2026-01'];
    expect(out.v).toBe(99);
    expect(out.futureField).toEqual({ nested: 1 });
    // v2 fields survive too.
    expect(out.assumptions).toEqual(canonicalSnapshot.assumptions);
    expect(out.fixedExpenses).toEqual(canonicalSnapshot.fixedExpenses);
  });
});

describe('payloadRegistry — demo coverage (finding 2.5)', () => {
  it('getDemoData sets every personal field and no preference field', () => {
    const demoKeys = new Set(Object.keys(getDemoData()));
    for (const k of KEYS) {
      if (registry[k].demo === 'personal') {
        expect(demoKeys.has(k), `demo must set personal field '${k}'`).toBe(true);
      } else {
        expect(demoKeys.has(k), `demo must NOT set preference field '${k}'`).toBe(false);
      }
    }
  });
});

describe('payloadRegistry — read combinators', () => {
  const d = (v: unknown): Partial<ExportPayload> => ({ income: v as number });
  it('whenDefined: present unless undefined (0 and null count as present)', () => {
    expect(whenDefined('income')(d(0))).toBe(0);
    expect(whenDefined('income')(d(undefined))).toBe(ABSENT);
    expect(whenDefined('income')({})).toBe(ABSENT);
  });
  it('whenTruthy: falsy is absent, but a non-empty/empty array is truthy', () => {
    expect(whenTruthy('debts')({ debts: [] })).toEqual([]);
    expect(whenTruthy('fixedExpenses')({ fixedExpenses: undefined })).toBe(ABSENT);
    expect(whenTruthy('lang')({ lang: '' as 'en' })).toBe(ABSENT);
  });
  it('whenBoolean / whenString / whenNumber gate on typeof', () => {
    expect(whenBoolean('onboardingCompleted')({ onboardingCompleted: false })).toBe(false);
    expect(whenBoolean('onboardingCompleted')({ onboardingCompleted: 1 as unknown as boolean })).toBe(ABSENT);
    expect(whenString('incomeReminderDismissedMonth')({ incomeReminderDismissedMonth: '' })).toBe('');
    expect(whenNumber('customTaxRatePct')({ customTaxRatePct: 0 })).toBe(0);
    expect(whenNumber('customTaxRatePct')({ customTaxRatePct: '5' as unknown as number })).toBe(ABSENT);
  });
  it('whenArray gates on Array.isArray', () => {
    expect(whenArray('jobs')({ jobs: [] })).toEqual([]);
    expect(whenArray('jobs')({ jobs: {} as unknown as [] })).toBe(ABSENT);
  });
  it('whenOneOf accepts only allow-listed values', () => {
    expect(whenOneOf('region', ['no', 'generic'])({ region: 'no' })).toBe('no');
    expect(whenOneOf('region', ['no', 'generic'])({ region: 'xx' as 'no' })).toBe(ABSENT);
  });
  it('mergedWith spreads the value over the base, absent when falsy', () => {
    expect(mergedWith('pension', defPension)({ pension: { otpBalance: 5 } as Pension }))
      .toEqual({ ...defPension, otpBalance: 5 });
    expect(mergedWith('pension', defPension)({})).toBe(ABSENT);
  });
});

describe('payloadRegistry — holdings', () => {
  it('is absent when missing and repaired when malformed', () => {
    const read = registry.holdings.read;
    expect(read({})).toBe(ABSENT);
    expect(read({ holdings: 'junk' as unknown as ExportPayload['holdings'] })).toEqual({ accounts: [], history: [] });
  });
});

describe('payloadRegistry — companyModel', () => {
  it('repairs a malformed model on read instead of dropping it', () => {
    const read = registry.companyModel.read;
    expect(read({})).toBe(ABSENT);
    expect(read({ companyModel: 'junk' as unknown as ExportPayload['companyModel'] })).toEqual(DEFAULT_COMPANY_MODEL);
    const fixed = read({ companyModel: { mode: 'advanced', groups: [] } as unknown as ExportPayload['companyModel'] });
    expect(fixed).not.toBe(ABSENT);
    expect(fixed).toMatchObject({ mode: 'advanced', groups: [], selfGroupId: null, costs: DEFAULT_COMPANY_MODEL.costs });
  });
  it('keeps a group\'s commission, the client loss and the cash fields through save, export and import', () => {
    const [first, ...rest] = DEFAULT_COMPANY_MODEL.groups;
    const stored = { ...DEFAULT_COMPANY_MODEL, groups: [{ ...first, payType: 'commission' as const, commissionPct: 47, commissionCovers: 'all' as const }, ...rest], clientLoss: { active: true, sharePct: 20, months: 4, fromMonth: 3 }, hire: { active: true, year: 2026, groupId: first.id, count: 2, fromMonth: 4, rampMonths: 3, onceEach: 100_000 }, cash: { opening: 500_000, openingYear: 2026, payDays: 45 } };
    expect(registry.companyModel.read(JSON.parse(JSON.stringify({ companyModel: stored })))).toEqual(stored);
  });
});

describe('payloadRegistry — profile', () => {
  const read = (profile: unknown) => registry.profile.read({ profile } as Partial<ExportPayload>);
  it('drops spouse figures the server refuses, so an import cannot block every save', () => {
    const rest = { name: 'A', riskProfile: 'low' };
    for (const bad of [
      { civilStatus: 'x' }, { civilStatus: null }, { spouseNetWealth: null }, { spouseNetWealth: 'much' }, { spouseNetWealth: NaN },
      { interestSharePct: 120 }, { interestSharePct: -1 }, { interestSharePct: null },
    ]) expect(read({ ...rest, ...bad })).toEqual(rest);
  });
  it('keeps the usable ones, numbers written as text included', () => {
    expect(read({ civilStatus: 'married', spouseNetWealth: '-5000000', interestSharePct: '60' }))
      .toEqual({ civilStatus: 'married', spouseNetWealth: -5_000_000, interestSharePct: 60 });
    expect(read({ civilStatus: 'single', spouseNetWealth: 0, interestSharePct: 0 }))
      .toEqual({ civilStatus: 'single', spouseNetWealth: 0, interestSharePct: 0 });
    expect(read(undefined)).toBe(ABSENT);
  });
});
