// Data-safety fleet (pure, no server).
//
// The overriding rule for this money-app: a write must change EXACTLY its target
// slice and leave every other field byte-identical. Losing a user's data is the
// worst outcome, so these tests hammer that invariant against a near-complete
// fixture — if any builder drops or reshapes an unrelated field, a test fails.

import { describe, it, expect } from 'vitest';
import { taxYearNow } from '../src/lib/norwegianTax';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture, topLevelKeys } from './fixture';
import type { FieldChange } from './util';
import {
  setCategoryBudget,
  addGoal,
  updateGoal,
  addFixedExpense,
  updateFixedExpense,
  updateAssumptions,
  setAiContext,
  setProfile,
  deleteGoal,
  deleteFixedExpense,
  addTransaction,
  updateTransaction,
  deleteTransaction,
  addRule,
  deleteRule,
  markOutlaysRefunded,
  updateAsset,
  upsertSavingsAccount,
  deleteSavingsAccount,
  upsertDebt,
  setBufferEarmarks,
  deleteDebt,
  updateLoan,
  updateCurrentMortgage,
  setCoOwners,
  setMonthlyIncome,
  addSalary,
  addBonus, addBilledHours, updateBilledHours, deleteBilledHours,
  upsertCompanyGroup,
  deleteCompanyGroup,
  upsertCompanyCostLine,
  deleteCompanyCostLine,
  updateCompanySettings,
  setCompanyHire,
  setupCompanyQuick,
  calibrateCompanyFromAccounts,
  companyChanges,
  renameBankAccount,
  addSavingsTransfer,
  updateSavingsTransfer,
  deleteSavingsTransfer,
  setSavingsMonthOverride,
  addSavingsAllocation,
  updateSavingsAllocation,
  deleteSavingsAllocation,
  addJob,
  updateJob,
  deleteJob,
  updateSalary,
  deleteSalary,
  updateBonus,
  deleteBonus,
  addOvertime,
  updateOvertime,
  deleteOvertime,
  addHoursSnapshot,
  updateHoursSnapshot,
  deleteHoursSnapshot,
  setTaxCard,
  setPayday,
  setPayslip,
  deletePayslip,
  updatePension,
  setHousingMode,
  updateTransition,
  setCapacityOverrides,
  setBsuUsed,
  setPortfolioAccount,
  setHistoryMonth,
  deleteHistoryMonth,
  clearHistory,
  updateSettings,
  updateEmployerCost,
  updateForecastScenarios,
  DEFAULT_NOK_TO_USD,
  type SavingsMonth,
} from './mutations';
import { DEFAULT_NOK_TO_USD as APP_DEFAULT_NOK_TO_USD } from '../src/context/FinanceContext';
import { DEFAULT_EMPLOYER_COST_CONFIG, DEFAULT_BILLING_CONFIG, type SolveFor } from '../src/lib/employerCost';
import { DEFAULT_PENSION, DEFAULT_TRANSITION, DEFAULT_SAVINGS_TARGET_PCT, DEFAULT_TAX_RATES } from '../src/lib/appDefaults';
import { buildManualSnapshot, snapshotBalances } from '../src/lib/snapshots';
import { changeOtpScheme, switchAutoPostOn } from '../src/lib/pensionAccrual';
import { otpSchemeFor } from '../src/lib/pension';

// The month the savings and paydown builders stamp, and its net income (the
// fixture's June override), so the tests never depend on today's date.
const JUNE = '2026-06';
const JUNE_MONTH: SavingsMonth = { monthKey: JUNE, income: 60000 };
// The employer-cost calculator's values a solve-for switch would freeze (made up).
const SOLVED = { grossAnnual: 720000, hourlyRate: 1100, marginPct: 20 };
import type { CompanyAccounts } from '../src/lib/company/companyAccounts';
import { companyContext, companyModelSummary, employerCost } from './derive';
import {
  calcCompany,
  youEconomics,
  sanitizeCompanyModel,
  DEFAULT_COMPANY_MODEL,
  LEVER_RANGES,
  NEUTRAL_LEVERS,
} from '../src/lib/company/companyCost';
import { buildModelFromAnswers, QUICK_DEFAULTS } from '../src/lib/company/companySetup';

// Made-up public accounts for edit_company_model calibrate: the quick setup's
// own revenue and EBIT at a typical billable share of 80 % and a mean salary of
// 1 000 000 kr, so the fit has a solution.
function madeUpAccounts(b: ExportPayload): CompanyAccounts {
  const ctx = companyContext(b);
  const truth = buildModelFromAnswers({ ...QUICK_DEFAULTS, typicalBillablePct: 80, salaryLow: 850_000, salaryHigh: 1_150_000 }, sanitizeCompanyModel(b.companyModel));
  const r = calcCompany(truth, ctx, NEUTRAL_LEVERS);
  return {
    orgnr: '999900003', name: 'Eksempel Konsulent AS', year: 2025, type: 'SELSKAP', currency: 'NOK',
    revenue: Math.round(r.revenue), operatingResult: Math.round(r.ebit), employees: 52, formCode: 'AS', naceCode: '62.020',
    hasParent: false, inGroup: false, fetchedAt: '2026-11-01T10:00:00.000Z',
  };
}

// Run a builder on a fresh clone; return the before-snapshot, the mutated blob, and the diff.
function applyOn(mutate: (blob: ExportPayload) => FieldChange[]) {
  const after = structuredClone(fullFixture());
  const before = structuredClone(after);
  const changes = mutate(after);
  return { before, after, changes };
}

// Assert every top-level key except `touched` is byte-identical.
function expectPreserved(before: ExportPayload, after: ExportPayload, touched: string[]) {
  for (const key of topLevelKeys()) {
    if (touched.includes(key)) continue;
    expect(after[key as keyof ExportPayload], `field "${key}" must be untouched`).toEqual(
      before[key as keyof ExportPayload],
    );
  }
}

// Assert the blob still satisfies the server's required-shape (isValidFinancePayload).
function expectValidShape(blob: ExportPayload) {
  expect(typeof blob.income).toBe('number');
  expect(blob.assets && typeof blob.assets === 'object').toBe(true);
  expect(Array.isArray(blob.fixedExpenses)).toBe(true);
  expect(Array.isArray(blob.dailyTransactions)).toBe(true);
}

// Assert nothing non-JSON crept in (no undefined values, functions, etc.).
function expectJsonStable(blob: ExportPayload) {
  expect(JSON.parse(JSON.stringify(blob))).toEqual(blob);
}

const cases: {
  name: string;
  touched: string[];
  mutate: (blob: ExportPayload) => FieldChange[];
  assertChange: (blob: ExportPayload, changes: FieldChange[]) => void;
}[] = [
  {
    name: 'edit_budget action set_category_budget (set)',
    touched: ['categoryBudgets'],
    mutate: (b) => setCategoryBudget(b, { category: 'transport', amount: 1800 }),
    assertChange: (b) => expect(b.categoryBudgets?.transport).toBe(1800),
  },
  {
    name: 'edit_budget action set_category_budget (clear with 0)',
    touched: ['categoryBudgets'],
    mutate: (b) => setCategoryBudget(b, { category: 'groceries', amount: 0 }),
    assertChange: (b) => expect('groceries' in (b.categoryBudgets ?? {})).toBe(false),
  },
  {
    name: 'edit_savings create goal',
    touched: ['goals'],
    mutate: (b) => addGoal(b, { id: 'new-goal', name: 'Car', target: 250000 }),
    assertChange: (b) => {
      const g = b.goals?.find((x) => x.id === 'new-goal');
      expect(g).toMatchObject({ name: 'Car', target: 250000, source: 'manual' });
    },
  },
  {
    name: 'edit_savings update goal (single field)',
    touched: ['goals'],
    mutate: (b) => updateGoal(b, { id: 'g1', target: 700000 }),
    assertChange: (b) => {
      expect(b.goals?.find((x) => x.id === 'g1')?.target).toBe(700000);
      // sibling goal untouched
      expect(b.goals?.find((x) => x.id === 'g2')?.manualCurrent).toBe(120000);
    },
  },
  {
    name: 'edit_budget create fixed_expense',
    touched: ['fixedExpenses'],
    mutate: (b) => addFixedExpense(b, { id: 'new-fx', name: 'Gym', amount: 400, type: 'subscription' }),
    assertChange: (b) => expect(b.fixedExpenses.find((e) => e.id === 'new-fx')?.amount).toBe(400),
  },
  {
    name: 'edit_budget update fixed_expense',
    touched: ['fixedExpenses'],
    mutate: (b) => updateFixedExpense(b, { id: 'f1', amount: 14500 }),
    assertChange: (b) => expect(b.fixedExpenses.find((e) => e.id === 'f1')?.amount).toBe(14500),
  },
  {
    name: 'edit_budget update fixed_expense (envelope rollover)',
    touched: ['fixedExpenses'],
    mutate: (b) => updateFixedExpense(b, { id: 'f4', rollover: true }),
    assertChange: (b) => expect(b.fixedExpenses.find((e) => e.id === 'f4')?.rollover).toBe(true),
  },
  {
    name: 'edit_settings action update_assumptions (one field)',
    touched: ['savingsTargetPercent'],
    mutate: (b) => updateAssumptions(b, { savingsTargetPercent: 30 }),
    assertChange: (b) => expect(b.savingsTargetPercent).toBe(30),
  },
  {
    name: 'edit_settings action update_assumptions (several fields)',
    touched: ['growthReturnRate', 'houseGrowthRate'],
    mutate: (b) => updateAssumptions(b, { growthReturnRate: 8, houseGrowthRate: 4 }),
    assertChange: (b) => {
      expect(b.growthReturnRate).toBe(8);
      expect(b.houseGrowthRate).toBe(4);
    },
  },
  {
    name: 'edit_settings action set_ai_context',
    touched: ['aiContext'],
    mutate: (b) => setAiContext(b, { text: 'New plan: sabbatical in 2028.' }),
    assertChange: (b) => expect(b.aiContext).toBe('New plan: sabbatical in 2028.'),
  },
  {
    name: 'edit_settings action set_profile (single field, preserves the other)',
    touched: ['profile'],
    mutate: (b) => setProfile(b, { name: 'Sam Roe' }),
    assertChange: (b) => {
      expect(b.profile?.name).toBe('Sam Roe');
      expect(b.profile?.birthDate).toBe('1990-05-01'); // untouched
    },
  },
  {
    name: 'edit_settings action set_profile (risk profile and income stability)',
    touched: ['profile'],
    mutate: (b) => setProfile(b, { riskProfile: 'low', incomeStability: 'variable' }),
    assertChange: (b) => {
      expect(b.profile).toMatchObject({ name: 'Alex Doe', riskProfile: 'low', incomeStability: 'variable' });
    },
  },
  {
    name: 'edit_settings action set_profile (null clears the risk profile)',
    touched: ['profile'],
    mutate: (b) => {
      b.profile = { ...b.profile, riskProfile: 'high', incomeStability: 'variable' };
      return setProfile(b, { riskProfile: null });
    },
    assertChange: (b) => {
      expect(b.profile && 'riskProfile' in b.profile).toBe(false);
      expect(b.profile?.incomeStability).toBe('variable'); // untouched
    },
  },
  {
    name: 'edit_settings action set_profile (married, with the spouse\'s wealth and the interest part)',
    touched: ['profile'],
    mutate: (b) => setProfile(b, { civilStatus: 'married', spouseNetWealth: -200_000, interestSharePct: 70 }),
    assertChange: (b) => {
      expect(b.profile).toEqual({ name: 'Alex Doe', birthDate: '1990-05-01', civilStatus: 'married', spouseNetWealth: -200_000, interestSharePct: 70 });
    },
  },
  {
    name: 'edit_settings action set_profile (null clears a spouse field)',
    touched: ['profile'],
    mutate: (b) => {
      b.profile = { ...b.profile, civilStatus: 'married', spouseNetWealth: 5, interestSharePct: 70 };
      return setProfile(b, { interestSharePct: null });
    },
    assertChange: (b) => {
      expect(b.profile && 'interestSharePct' in b.profile).toBe(false);
      expect(b.profile?.spouseNetWealth).toBe(5); // untouched
    },
  },
  {
    name: 'edit_settings action set_profile (birth date also sets the pension birth year, as the app does)',
    touched: ['profile', 'pension'],
    mutate: (b) => setProfile(b, { birthDate: '1985-03-02' }),
    assertChange: (b) => {
      expect(b.profile?.birthDate).toBe('1985-03-02');
      expect(b.pension?.birthYear).toBe(1985);
      expect(b.pension?.otpBalance).toBe(fullFixture().pension?.otpBalance); // rest of pension untouched
    },
  },
  {
    name: 'edit_budget update fixed_expense (category)',
    touched: ['fixedExpenses'],
    mutate: (b) => updateFixedExpense(b, { id: 'f2', category: 'subscriptions' }),
    assertChange: (b) => expect(b.fixedExpenses.find((e) => e.id === 'f2')?.category).toBe('subscriptions'),
  },
  {
    name: 'delete_record kind goal',
    touched: ['goals'],
    mutate: (b) => deleteGoal(b, { id: 'g1' }),
    assertChange: (b) => expect(b.goals?.map((g) => g.id)).toEqual(['g2']),
  },
  {
    name: 'delete_record kind fixed_expense',
    touched: ['fixedExpenses'],
    mutate: (b) => deleteFixedExpense(b, { id: 'f2' }),
    assertChange: (b) => expect(b.fixedExpenses.map((e) => e.id)).toEqual(['f1', 'f3', 'f4']),
  },
  {
    name: 'edit_transactions create transaction',
    touched: ['dailyTransactions'],
    mutate: (b) => addTransaction(b, { id: 'new-tx', date: '2026-06-20', description: 'Bus', amount: 40, category: 'transport' }),
    assertChange: (b) => expect(b.dailyTransactions.find((t) => t.id === 'new-tx')).toEqual({
      id: 'new-tx', date: '2026-06-20', description: 'Bus', amount: 40, category: 'transport', categorySource: 'manual', kind: 'expense',
    }),
  },
  {
    name: 'edit_transactions update transaction (category marks manual)',
    touched: ['dailyTransactions'],
    mutate: (b) => updateTransaction(b, { id: 't2', category: 'entertainment' }),
    assertChange: (b) => {
      expect(b.dailyTransactions.find((t) => t.id === 't2')).toMatchObject({
        category: 'entertainment', categorySource: 'manual', amount: 2000, description: 'Restaurant',
      });
    },
  },
  {
    name: 'delete_record kind transaction (manual row leaves deletedBankIds and deletedBankTombstones alone)',
    touched: ['dailyTransactions'],
    mutate: (b) => deleteTransaction(b, { id: 't1' }),
    assertChange: (b) => expect(b.dailyTransactions.some((t) => t.id === 't1')).toBe(false),
  },
  {
    name: 'edit_transactions action add_rule (category)',
    touched: ['categoryRules'],
    mutate: (b) => addRule(b, { id: 'cr-new', type: 'category', match: 'Ruter', category: 'transport' }),
    assertChange: (b) => expect(b.categoryRules).toEqual([
      { id: 'cr1', match: 'REMA', category: 'groceries' },
      { id: 'cr-new', match: 'Ruter', category: 'transport' },
    ]),
  },
  {
    name: 'edit_transactions action add_rule (category, same match replaces)',
    touched: ['categoryRules'],
    mutate: (b) => addRule(b, { id: 'cr-new', type: 'category', match: ' rema ', category: 'shopping' }),
    assertChange: (b) => expect(b.categoryRules).toEqual([{ id: 'cr-new', match: 'rema', category: 'shopping' }]),
  },
  {
    name: 'edit_transactions action add_rule (label)',
    touched: ['labelRules'],
    mutate: (b) => addRule(b, { id: 'lr-new', type: 'label', match: 'VIPPS*', label: 'Vipps' }),
    assertChange: (b) => expect(b.labelRules?.at(-1)).toEqual({ id: 'lr-new', match: 'VIPPS*', label: 'Vipps' }),
  },
  {
    name: 'edit_transactions action add_rule (transfer)',
    touched: ['transferRules'],
    mutate: (b) => addRule(b, { id: 'tr-new', type: 'transfer', match: 'Sparekonto' }),
    assertChange: (b) => expect(b.transferRules?.at(-1)).toEqual({ id: 'tr-new', match: 'Sparekonto' }),
  },
  {
    name: 'edit_transactions action add_rule (outlay)',
    touched: ['outlayRules'],
    mutate: (b) => addRule(b, { id: 'or-new', type: 'outlay', match: 'Lunsjkollektivet' }),
    assertChange: (b) => expect(b.outlayRules?.at(-1)).toEqual({ id: 'or-new', match: 'Lunsjkollektivet' }),
  },
  {
    name: 'edit_transactions action mark_refunded',
    touched: ['dailyTransactions'],
    mutate: (b) => {
      b.dailyTransactions = b.dailyTransactions.map((t) => (t.id === 't2' ? { ...t, segment: 'outlay' as const } : t));
      return markOutlaysRefunded(b, { ids: ['t2'], month: '2026-06' });
    },
    assertChange: (b) => expect(b.dailyTransactions.find((t) => t.id === 't2')?.outlayRefund).toEqual({ month: '2026-06', source: 'manual' }),
  },
  {
    name: 'delete_record kind rule (label)',
    touched: ['labelRules'],
    mutate: (b) => deleteRule(b, { type: 'label', id: 'lr1' }),
    assertChange: (b) => expect(b.labelRules).toEqual([]),
  },
  {
    name: 'edit_assets action update_balances (portfolio only)',
    touched: ['assets'],
    mutate: (b) => updateAsset(b, { portfolio: 550000, unrealizedGain: -5000 }),
    assertChange: (b) => {
      expect(b.assets.portfolio).toBe(550000);
      expect(b.assets.unrealizedGain).toBe(-5000);
      expect(b.assets.savingsAccounts).toEqual([{ id: 's1', name: 'Rainy day', balance: 80000 }]);
    },
  },
  {
    name: 'edit_assets action update_balances (houseDebt stamps the homeowner date, houseValue mirrors into transition)',
    touched: ['assets', 'homeowner', 'transition'],
    mutate: (b) => updateAsset(b, { houseDebt: 2400000, houseValue: 4200000 }, '2026-07'),
    assertChange: (b) => {
      expect(b.assets.houseDebt).toBe(2400000);
      expect(b.homeowner?.currentMortgageBalanceAsOf).toBe('2026-07');
      expect(b.transition?.currentHouseValue).toBe(4200000);
      expect(b.homeowner?.rente).toBe(5.5); // rest of the slice untouched
    },
  },
  {
    name: 'edit_assets action update_balances (BSU total deposited)',
    touched: ['assets'],
    mutate: (b) => updateAsset(b, { bsuTotalDeposited: 25000 }),
    assertChange: (b) => {
      expect(b.assets.bsuTotalDeposited).toBe(25000);
      expect(b.assets.bsu).toBe(30000); // balance untouched
    },
  },
  {
    name: 'edit_assets action set_portfolio_account',
    touched: ['assets'],
    mutate: (b) => setPortfolioAccount(b, { type: 'aksjesparekonto', deposits: 320000 }, '2026-06-15').changes,
    assertChange: (b) => {
      expect(b.assets).toEqual({ ...fullFixture().assets, portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 320000, portfolioDepositsAsOf: '2026-06-15' });
    },
  },
  {
    name: 'edit_savings savings_account (create)',
    touched: ['assets'],
    mutate: (b) => upsertSavingsAccount(b, { id: 'sa-new', create: true, name: 'Holiday', balance: 5000 }),
    assertChange: (b) => expect(b.assets.savingsAccounts?.at(-1)).toEqual({ id: 'sa-new', name: 'Holiday', balance: 5000 }),
  },
  {
    name: 'edit_savings savings_account (update balance)',
    touched: ['assets'],
    mutate: (b) => upsertSavingsAccount(b, { id: 's1', create: false, balance: 90000 }),
    assertChange: (b) => {
      expect(b.assets.savingsAccounts).toEqual([{ id: 's1', name: 'Rainy day', balance: 90000 }]);
      expect(b.assets.portfolio).toBe(500000);
    },
  },
  {
    name: 'delete_record kind savings_account',
    touched: ['assets'],
    mutate: (b) => deleteSavingsAccount(b, { id: 's1' }),
    assertChange: (b) => expect(b.assets.savingsAccounts).toEqual([]),
  },
  {
    name: 'edit_debts debt (create)',
    touched: ['debts'],
    mutate: (b) => upsertDebt(b, { id: 'd-new', create: true, name: 'Car loan', type: 'consumer', balance: 90000, rate: 9, minPayment: 2500 }),
    assertChange: (b) => expect(b.debts?.at(-1)).toEqual({
      id: 'd-new', name: 'Car loan', type: 'consumer', balance: 90000, rate: 9, minPayment: 2500,
    }),
  },
  {
    name: 'edit_debts debt (create revolving zeroes rate/minPayment)',
    touched: ['debts'],
    mutate: (b) => upsertDebt(b, { id: 'd-new', create: true, name: 'Card', type: 'credit_card', balance: 3000, revolving: true, creditLimit: 50000 }),
    assertChange: (b) => expect(b.debts?.at(-1)).toMatchObject({ rate: 0, minPayment: 0, revolving: true, creditLimit: 50000 }),
  },
  {
    name: 'edit_debts debt (link a card to its bank account)',
    touched: ['debts'],
    mutate: (b) => upsertDebt(b, { id: 'd-new', create: true, name: 'Card', type: 'credit_card', balance: 0, revolving: true, bankAccount: 'c:1', paymentDay: 15 }),
    assertChange: (b) => expect(b.debts?.at(-1)).toMatchObject({ bankAccount: 'c:1', paymentDay: 15, revolving: true }),
  },
  {
    name: 'edit_debts debt (update balance)',
    touched: ['debts'],
    mutate: (b) => upsertDebt(b, { id: 'd1', create: false, balance: 190000 }),
    assertChange: (b) => expect(b.debts?.find((d) => d.id === 'd1')).toMatchObject({ balance: 190000, interestFreeUntil: '2027-01' }),
  },
  {
    name: 'edit_debts debt (create with an unknown rate)',
    touched: ['debts'],
    mutate: (b) => upsertDebt(b, { id: 'd-new', create: true, name: 'Loan', type: 'other', balance: 9000, minPayment: 500, rateUnknown: true }),
    assertChange: (b) => expect(b.debts?.at(-1)).toEqual({
      id: 'd-new', name: 'Loan', type: 'other', balance: 9000, rate: 0, minPayment: 500, rateUnknown: true,
    }),
  },
  {
    name: 'edit_debts debt (create an interest-free consumer loan)',
    touched: ['debts'],
    mutate: (b) => upsertDebt(b, { id: 'd-new', create: true, name: 'Sofa', type: 'consumer', balance: 20000, rate: 19.9, minPayment: 1000, interestFreeUntil: '2027-03' }),
    assertChange: (b) => expect(b.debts?.at(-1)).toMatchObject({ rate: 19.9, interestFreeUntil: '2027-03' }),
  },
  {
    name: 'edit_debts debt (a saved rate clears the unknown mark)',
    touched: ['debts'],
    mutate: (b) => {
      b.debts = b.debts!.map((d) => (d.id === 'd2' ? { ...d, rateUnknown: true } : d));
      return upsertDebt(b, { id: 'd2', create: false, rate: 21 });
    },
    assertChange: (b) => {
      const d = b.debts?.find((x) => x.id === 'd2');
      expect(d?.rate).toBe(21);
      expect(d && 'rateUnknown' in d).toBe(false);
    },
  },
  {
    name: 'edit_debts debt (interestFreeUntil null ends the period)',
    touched: ['debts'],
    mutate: (b) => upsertDebt(b, { id: 'd1', create: false, interestFreeUntil: null }),
    assertChange: (b) => {
      const d = b.debts?.find((x) => x.id === 'd1');
      expect(d && 'interestFreeUntil' in d).toBe(false);
      expect(d?.balance).toBe(200000);
    },
  },
  {
    name: 'edit_savings action set_buffer_earmarks',
    touched: ['assets'],
    mutate: (b) => setBufferEarmarks(b, { earmarks: [{ id: 'e1', label: 'Holiday pay', amount: 25000, until: '2027-06' }, { label: 'Car service', amount: 6000 }] }),
    assertChange: (b) => {
      expect(b.assets.bufferEarmarks?.[0]).toEqual({ id: 'e1', label: 'Holiday pay', amount: 25000, until: '2027-06' });
      expect(b.assets.bufferEarmarks?.[1]).toMatchObject({ label: 'Car service', amount: 6000 });
      expect(b.assets.bufferEarmarks?.[1].id).toEqual(expect.any(String));
      expect(b.assets.bufferAccount).toBe(120000);
    },
  },
  {
    name: 'delete_record kind debt',
    touched: ['debts'],
    mutate: (b) => deleteDebt(b, { id: 'd2' }),
    assertChange: (b) => expect(b.debts?.map((d) => d.id)).toEqual(['d1']),
  },
  {
    name: 'edit_mortgage action update_loan_check',
    touched: ['loan'],
    mutate: (b) => updateLoan(b, { rente: 5.1, gyldigTil: '2027-03' }),
    assertChange: (b) => expect(b.loan).toMatchObject({ rente: 5.1, gyldigTil: '2027-03', laanebelop: 2500000 }),
  },
  {
    name: 'edit_mortgage action update_mortgage (term stamps its month, rate only touches homeowner)',
    touched: ['homeowner'],
    mutate: (b) => updateCurrentMortgage(b, { rente: 5.2, termYears: 24, termMonths: 3 }, '2026-07'),
    assertChange: (b) => expect(b.homeowner).toMatchObject({
      rente: 5.2, nedbetalingstid: 24.25, nedbetalingstidAsOf: '2026-07',
      currentMortgageBalanceAsOf: '2026-06',
    }),
  },
  {
    name: 'edit_mortgage action update_mortgage (balance goes to assets.houseDebt and stamps its month)',
    touched: ['homeowner', 'assets'],
    mutate: (b) => updateCurrentMortgage(b, { balance: 2450000 }, '2026-07'),
    assertChange: (b) => {
      expect(b.homeowner).toMatchObject({ currentMortgageBalanceAsOf: '2026-07', nedbetalingstidAsOf: '2026-06' });
      expect(b.assets.houseDebt).toBe(2450000);
    },
  },
  {
    name: 'edit_mortgage action update_mortgage (original amount, account name and balance date)',
    touched: ['homeowner'],
    mutate: (b) => updateCurrentMortgage(b, { originalLoanAmount: 3200000, accountLabel: '  Boliglån ung ', balanceAsOf: '2026-05' }, '2026-07'),
    assertChange: (b) => expect(b.homeowner).toMatchObject({ originalLoanAmount: 3200000, accountLabel: 'Boliglån ung', currentMortgageBalanceAsOf: '2026-05' }),
  },
  {
    name: 'edit_mortgage action set_mode',
    touched: ['housingMode'],
    mutate: (b) => setHousingMode(b, { mode: 'transitioning' }, '2026-07'),
    assertChange: (b) => {
      expect(b.housingMode).toBe('transitioning');
      // The balance already has a month: no new stamp.
      expect(b.homeowner?.currentMortgageBalanceAsOf).toBe('2026-06');
    },
  },
  {
    name: 'edit_mortgage action update_transition',
    touched: ['transition'],
    mutate: (b) => updateTransition(b, { agentFeePercent: 2, bridgeMonths: 4, nextHomeOwnershipPct: 50 }),
    assertChange: (b) => expect(b.transition).toEqual({ ...fullFixture().transition, agentFeePercent: 2, bridgeMonths: 4, nextHomeOwnershipPct: 50 }),
  },
  {
    name: 'edit_mortgage action set_capacity_overrides',
    touched: ['capacityOverrides'],
    mutate: (b) => setCapacityOverrides(b, { arslonn: 800000 }),
    assertChange: (b) => expect(b.capacityOverrides).toEqual({ arslonn: 800000, gjeld: null, egenkapital: null }),
  },
  {
    name: 'edit_mortgage action set_bsu_used',
    touched: ['assets'],
    mutate: (b) => setBsuUsed(b, { used: true }),
    assertChange: (b) => expect(b.assets).toEqual({ ...fullFixture().assets, bsu: 0, bsuUsed: true }),
  },
  {
    name: 'edit_assets action set_history_month (backfill a missing month)',
    touched: ['balanceSnapshots'],
    mutate: (b) => setHistoryMonth(b, { month: '2026-05', portfolio: 480000 }, '2026-07'),
    assertChange: (b) => {
      expect(b.balanceSnapshots?.['2026-05']).toMatchObject({ source: 'manual', v: 2, assets: { portfolio: 480000 } });
      expect(b.balanceSnapshots?.['2026-06']).toEqual(fullFixture().balanceSnapshots?.['2026-06']);
    },
  },
  {
    name: 'delete_record kind history_month',
    touched: ['balanceSnapshots'],
    mutate: (b) => deleteHistoryMonth(b, { month: '2026-06' }, '2026-07'),
    assertChange: (b) => expect(b.balanceSnapshots).toEqual({}),
  },
  {
    name: 'delete_record kind all_history',
    touched: ['netWorthHistory', 'balanceSnapshots'],
    mutate: (b) => clearHistory(b, '2026-06'),
    assertChange: (b) => {
      expect(b.netWorthHistory).toEqual({ '2026-06': 2152160 });
      expect(Object.keys(b.balanceSnapshots ?? {})).toEqual(['2026-06']);
    },
  },
  {
    name: 'edit_mortgage action set_co_owners (writes the list and the stored history)',
    touched: ['assets', 'balanceSnapshots'],
    mutate: (b) => setCoOwners(b, { coOwners: [{ id: 'coo-1', name: 'Samboer', ownershipPct: 50, since: '2026-01' }] }),
    assertChange: (b) => {
      expect(b.assets.coOwners).toEqual([{ id: 'coo-1', name: 'Samboer', ownershipPct: 50, since: '2026-01' }]);
      expect(b.assets.houseValue).toBe(fullFixture().assets.houseValue); // full amounts untouched
      expect(b.balanceSnapshots?.['2026-06'].assets.coOwners).toEqual([{ id: 'coo-1', name: 'Samboer', ownershipPct: 50 }]);
    },
  },
  {
    name: 'edit_mortgage action set_co_owners (a new row without since owns from the current move-in)',
    touched: ['assets', 'balanceSnapshots'],
    mutate: (b) => setCoOwners(b, { coOwners: [{ name: 'Samboer', ownershipPct: 50 }] }),
    assertChange: (b) => expect(b.assets.coOwners?.[0]).toMatchObject({ name: 'Samboer', since: '2020-01' }),
  },
  {
    name: 'edit_budget action set_month_income (set, including 0)',
    touched: ['monthlyIncomes'],
    mutate: (b) => setMonthlyIncome(b, { month: '2026-07', amount: 0 }),
    assertChange: (b) => expect(b.monthlyIncomes).toEqual({ '2026-05': 61000, '2026-06': 60000, '2026-07': 0 }),
  },
  {
    name: 'edit_budget action set_month_income (clear)',
    touched: ['monthlyIncomes'],
    mutate: (b) => setMonthlyIncome(b, { month: '2026-05', clear: true }),
    assertChange: (b) => expect(b.monthlyIncomes).toEqual({ '2026-06': 60000 }),
  },
  {
    name: 'edit_income create salary',
    touched: ['salaries'],
    mutate: (b) => addSalary(b, { id: 'sal-new', jobId: 'j1', effectiveDate: '2026-07', grossAnnual: 760000, changeType: 'raise' }),
    assertChange: (b) => expect(b.salaries?.at(-1)).toEqual({
      id: 'sal-new', jobId: 'j1', effectiveDate: '2026-07', grossAnnual: 760000, changeType: 'raise',
    }),
  },
  {
    name: 'edit_income create bonus',
    touched: ['bonuses'],
    mutate: (b) => addBonus(b, { id: 'b-new', date: '2026-06-15', amount: 20000, type: 'performance', jobId: 'j1', includeInBudget: true }),
    assertChange: (b) => expect(b.bonuses?.at(-1)).toEqual({
      id: 'b-new', date: '2026-06-15', amount: 20000, type: 'performance', jobId: 'j1', includeInBudget: true,
    }),
  },
  {
    name: 'edit_company_model_rows company_group (create delivery)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyGroup(b, { id: 'cg-new', create: true, name: 'Juniors', kind: 'delivery', count: 4, avgGross: 600000, billablePct: 80, hourlyRate: 1000 }),
    assertChange: (b) => expect(b.companyModel?.groups.at(-1)).toEqual({
      id: 'cg-new', name: 'Juniors', kind: 'delivery', count: 4, avgGross: 600000, billablePct: 80, hourlyRate: 1000, realizationPct: 100,
    }),
  },
  {
    name: 'edit_company_model_rows company_group (create support defaults billable and rate to 0)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyGroup(b, { id: 'cg-new', create: true, name: 'HR', kind: 'support', count: 1, avgGross: 650000 }),
    assertChange: (b) => expect(b.companyModel?.groups.at(-1)).toMatchObject({ billablePct: 0, hourlyRate: 0, realizationPct: 100 }),
  },
  {
    name: 'edit_company_model_rows company_group (update one field)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyGroup(b, { id: 'cg2', create: false, count: 4 }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.groups.find((g) => g.id === 'cg2')).toMatchObject({ count: 4, avgGross: 950000 });
      expect(changes).toEqual([{ field: 'companyModel.groups[cg2].count', before: 3, after: 4 }]);
    },
  },
  {
    name: 'edit_company_model_rows company_group (create on commission needs no avgGross)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyGroup(b, { id: 'cg-new', create: true, name: 'Freelancers', kind: 'delivery', count: 2, billablePct: 80, hourlyRate: 1400, payType: 'commission', commissionPct: 50, commissionCovers: 'all' }, { ...companyContext(b, '2026-07'), year: 2026 }),
    // On the 228 working days of 2026 (2027 has 230, so the same commission is 658 487 there).
    // The pay worked out now is stored as the resting fixed salary, so nobody is free when the group goes to fixed pay.
    assertChange: (b) => expect(b.companyModel?.groups.at(-1)).toEqual({
      id: 'cg-new', name: 'Freelancers', kind: 'delivery', count: 2, avgGross: 652_761, billablePct: 80, hourlyRate: 1400, realizationPct: 100,
      payType: 'commission', commissionPct: 50, commissionCovers: 'all',
    }),
  },
  {
    name: 'edit_company_model_rows company_group (a resting commission % does not stop other edits)',
    touched: ['companyModel'],
    mutate: (b) => {
      upsertCompanyGroup(b, { id: 'cg2', create: false, payType: 'commission', commissionPct: 47, commissionCovers: 'all' });
      upsertCompanyGroup(b, { id: 'cg2', create: false, payType: 'fixed' });
      // The stored values sent back change nothing, so they are no reason to refuse.
      return upsertCompanyGroup(b, { id: 'cg2', create: false, count: 4, commissionPct: 47, commissionCovers: 'all' });
    },
    assertChange: (b, changes) => {
      expect(b.companyModel?.groups.find((g) => g.id === 'cg2')).toMatchObject({ count: 4, avgGross: 950000, payType: 'fixed', commissionPct: 47 });
      expect(changes).toEqual([{ field: 'companyModel.groups[cg2].count', before: 3, after: 4 }]);
    },
  },
  {
    name: 'edit_company_model_rows company_group (a support group takes its own stored row back)',
    touched: ['companyModel'],
    mutate: (b) => {
      upsertCompanyGroup(b, { id: 'cg2', create: false, payType: 'commission', commissionPct: 47 });
      upsertCompanyGroup(b, { id: 'cg2', create: false, kind: 'support' });
      const row = b.companyModel!.groups.find((g) => g.id === 'cg2')!;
      return upsertCompanyGroup(b, { ...row, create: false, count: 4 });
    },
    assertChange: (b, changes) => {
      expect(b.companyModel?.groups.find((g) => g.id === 'cg2')).toMatchObject({ kind: 'support', count: 4, payType: 'commission', commissionPct: 47 });
      expect(changes).toEqual([{ field: 'companyModel.groups[cg2].count', before: 3, after: 4 }]);
    },
  },
  {
    name: 'edit_company_model update_model_settings (a scenario sets its levers, then the given ones)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, { scenario: 'quietMarket', levers: { ratePct: -5 } }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.levers).toEqual({ utilizationPp: -8, ratePct: -5, salaryPct: 0, realizationPp: -2 });
      expect('clientLoss' in b.companyModel!).toBe(false);
      expect(changes.map((c) => c.field)).toEqual(['companyModel.levers.utilizationPp', 'companyModel.levers.ratePct', 'companyModel.levers.realizationPp']);
    },
  },
  {
    name: 'edit_company_model update_model_settings (the client loss: on, one field, saved levers, off)',
    touched: ['companyModel'],
    mutate: (b) => {
      const groups = structuredClone(b.companyModel!.groups);
      updateCompanySettings(b, { scenario: 'clientLoss', clientLoss: { sharePct: 20, months: 4, fromMonth: 3 } });
      expect(b.companyModel).toMatchObject({ groups, clientLoss: { active: true, sharePct: 20, months: 4, fromMonth: 3 } });
      updateCompanySettings(b, { clientLoss: { months: 6 } });
      updateCompanySettings(b, { levers: { ratePct: 10 }, applyLevers: true });
      // The levers went into the groups, the loss did not.
      expect(b.companyModel!.groups[0]).toMatchObject({ billablePct: groups[0].billablePct, hourlyRate: groups[0].hourlyRate * 1.1 });
      return updateCompanySettings(b, { scenario: 'baseline' });
    },
    assertChange: (b, changes) => {
      expect(b.companyModel?.clientLoss).toEqual({ active: false, sharePct: 20, months: 6, fromMonth: 3 });
      expect(changes).toEqual([{ field: 'companyModel.clientLoss', before: { active: true, sharePct: 20, months: 6, fromMonth: 3 }, after: { active: false, sharePct: 20, months: 6, fromMonth: 3 } }]);
      // The kept fields are enough the next time; null removes them.
      updateCompanySettings(b, { scenario: 'clientLoss' });
      expect(b.companyModel?.clientLoss?.active).toBe(true);
      updateCompanySettings(b, { clientLoss: null });
      expect('clientLoss' in b.companyModel!).toBe(false);
    },
  },
  {
    name: 'edit_company_model_rows set_new_hire (on with the page\'s estimates, one field, beside a scenario, off)',
    touched: ['companyModel'],
    mutate: (b) => {
      const before = structuredClone(b.companyModel!);
      setCompanyHire(b, { active: true, groupId: 'cg2', count: 2, fromMonth: 4 });
      const hire = { active: true, year: taxYearNow(), groupId: 'cg2', count: 2, fromMonth: 4, rampMonths: 3, onceEach: 100_000 };
      expect(b.companyModel).toEqual({ ...before, hire });
      setCompanyHire(b, { active: true, onceEach: 0 });
      updateCompanySettings(b, { scenario: 'goodYear' });
      updateCompanySettings(b, { scenario: 'baseline' });
      expect(b.companyModel?.hire).toEqual({ ...hire, onceEach: 0 });
      return setCompanyHire(b, { active: false });
    },
    assertChange: (b, changes) => {
      const kept = { active: false, year: taxYearNow(), groupId: 'cg2', count: 2, fromMonth: 4, rampMonths: 3, onceEach: 0 };
      expect(b.companyModel?.hire).toEqual(kept);
      expect(changes).toEqual([{ field: 'companyModel.hire', before: { ...kept, active: true }, after: kept }]);
      // One of an old year is for the model's year when it is turned on again.
      b.companyModel!.hire = { ...kept, year: taxYearNow() - 1 };
      setCompanyHire(b, { active: true });
      expect(b.companyModel?.hire).toMatchObject({ active: true, year: taxYearNow() });
    },
  },
  {
    name: 'edit_company_model update_model_settings (the monthly cash fields: set, one changed, one and all removed)',
    touched: ['companyModel'],
    mutate: (b) => {
      updateCompanySettings(b, { cash: { opening: 500_000, openingYear: 2025, payDays: 30, bonusMonth: 4 } });
      expect(b.companyModel?.cash).toEqual({ opening: 500_000, openingYear: 2025, payDays: 30, bonusMonth: 4 });
      return updateCompanySettings(b, { cash: { payDays: 45 } });
    },
    assertChange: (b, changes) => {
      const cash = { opening: 500_000, openingYear: 2025, payDays: 45, bonusMonth: 4 };
      expect(changes).toEqual([{ field: 'companyModel.cash', before: { ...cash, payDays: 30 }, after: cash }]);
      // null puts one field back to its default; the amount takes its year with it.
      updateCompanySettings(b, { cash: { payDays: null } });
      expect(b.companyModel?.cash).toEqual({ opening: 500_000, openingYear: 2025, bonusMonth: 4 });
      updateCompanySettings(b, { cash: { opening: null } });
      expect(b.companyModel?.cash).toEqual({ bonusMonth: 4 });
      expect(() => updateCompanySettings(b, { cash: { openingYear: 2026 } })).toThrow(/openingYear needs opening/);
      // An amount without a year is for the model's year.
      updateCompanySettings(b, { cash: { opening: 700_000 } });
      expect(b.companyModel?.cash).toEqual({ opening: 700_000, openingYear: taxYearNow(), bonusMonth: 4 });
      updateCompanySettings(b, { cash: null });
      expect('cash' in b.companyModel!).toBe(false);
    },
  },
  {
    name: 'edit_company_model_rows company_group (to commission; the fixed pay is kept)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyGroup(b, { id: 'cg2', create: false, payType: 'commission', commissionPct: 47 }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.groups.find((g) => g.id === 'cg2')).toMatchObject({ avgGross: 950000, payType: 'commission', commissionPct: 47 });
      expect(changes).toEqual([
        { field: 'companyModel.groups[cg2].payType', before: null, after: 'commission' },
        { field: 'companyModel.groups[cg2].commissionPct', before: null, after: 47 },
      ]);
    },
  },
  {
    name: 'edit_company_model_rows company_group (your group made support moves your group)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyGroup(b, { id: 'cg1', create: false, kind: 'support' }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.selfGroupId).toBe('cg2');
      expect(changes).toContainEqual({ field: 'companyModel.selfGroupId', before: 'cg1', after: 'cg2' });
    },
  },
  {
    name: 'delete_record company_group (your group)',
    touched: ['companyModel'],
    mutate: (b) => deleteCompanyGroup(b, { id: 'cg1' }),
    assertChange: (b) => {
      expect(b.companyModel?.groups.map((g) => g.id)).toEqual(['cg2', 'cg3']);
      expect(b.companyModel?.selfGroupId).toBe('cg2');
    },
  },
  {
    name: 'edit_company_model_rows company_cost_line (create, per defaults to company)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyCostLine(b, { id: 'cc-new', create: true, label: 'Travel', amount: 200000 }),
    assertChange: (b) => expect(b.companyModel?.costs.at(-1)).toEqual({ id: 'cc-new', label: 'Travel', amount: 200000, per: 'company' }),
  },
  {
    name: 'edit_company_model_rows company_cost_line (update)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyCostLine(b, { id: 'cc2', create: false, amount: 30000, per: 'head' }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.costs.find((c) => c.id === 'cc2')).toEqual({ id: 'cc2', label: 'IT', amount: 30000, per: 'head' });
      // per is unchanged, so only the amount is reported.
      expect(changes).toEqual([{ field: 'companyModel.costs[cc2].amount', before: 25000, after: 30000 }]);
    },
  },
  {
    name: 'delete_record company_cost_line',
    touched: ['companyModel'],
    mutate: (b) => deleteCompanyCostLine(b, { id: 'cc1' }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.costs.map((c) => c.id)).toEqual(['cc2', 'cc3']);
      expect(changes).toEqual([{
        field: 'companyModel.costs[cc1]', before: { id: 'cc1', label: 'Office', amount: 1500000, per: 'company' }, after: null,
      }]);
    },
  },
  {
    name: 'edit_company_model_rows company_group (support made delivery keeps its billable share and rate)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyGroup(b, { id: 'cg3', create: false, kind: 'delivery' }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.groups.find((g) => g.id === 'cg3')).toMatchObject({ kind: 'delivery', billablePct: 10, hourlyRate: 1600 });
      expect(changes).toEqual([{ field: 'companyModel.groups[cg3].kind', before: 'support', after: 'delivery' }]);
    },
  },
  {
    name: 'edit_company_model_rows company_cost_line (pctOfSalary at 100)',
    touched: ['companyModel'],
    mutate: (b) => upsertCompanyCostLine(b, { id: 'cc3', create: false, amount: 100 }),
    assertChange: (b) => expect(b.companyModel?.costs.find((c) => c.id === 'cc3')?.amount).toBe(100),
  },
  {
    name: 'edit_company_model update_model_settings (only given fields change)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, { mode: 'simple', hours: { sickPct: 5 }, bonus: { poolPct: 20 } }),
    assertChange: (b) => expect(b.companyModel).toMatchObject({
      mode: 'simple',
      hours: { sickPct: 5, internalPct: 5, holidayDays: 25 },
      bonus: { poolPct: 20, includesHolidayPay: true },
      levers: { utilizationPp: 2, ratePct: 3, salaryPct: 0, realizationPp: 0 },
    }),
  },
  {
    name: 'edit_company_model update_model_settings (levers clamp to the slider range)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, { levers: { ratePct: 40, utilizationPp: -99 } }),
    assertChange: (b) => expect(b.companyModel?.levers).toEqual({
      utilizationPp: LEVER_RANGES.utilizationPp.min, ratePct: LEVER_RANGES.ratePct.max, salaryPct: 0, realizationPp: 0,
    }),
  },
  {
    name: 'edit_company_model update_model_settings (targetMarginPct is set, listed and reset to null)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, { targetMarginPct: 18 }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.targetMarginPct).toBe(18);
      expect(changes).toEqual([{ field: 'companyModel.targetMarginPct', before: null, after: 18 }]);
      expect(updateCompanySettings(b, { targetMarginPct: null })).toEqual([{ field: 'companyModel.targetMarginPct', before: 18, after: null }]);
      expect(b.companyModel?.targetMarginPct).toBeNull();
    },
  },
  {
    name: 'edit_company_model update_model_settings (leave is set, listed, patched and removed with null)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, { leave: { count: 2 } }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.leave).toEqual({ count: 2, fullPay: true });
      expect(changes).toContainEqual({ field: 'companyModel.leave', before: null, after: { count: 2, fullPay: true } });
      updateCompanySettings(b, { leave: { fullPay: false } });
      expect(b.companyModel?.leave).toEqual({ count: 2, fullPay: false });
      updateCompanySettings(b, { leave: null });
      expect(b.companyModel?.leave).toBeUndefined();
    },
  },
  {
    name: 'edit_company_model update_model_settings (market.styrk is set, listed and reset to null)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, { market: { styrk: '2511' } }),
    assertChange: (b, changes) => {
      expect(b.companyModel?.market).toEqual({ styrk: '2511' });
      expect(changes).toEqual([{ field: 'companyModel.market.styrk', before: null, after: '2511' }]);
      expect(updateCompanySettings(b, { market: null })).toEqual([{ field: 'companyModel.market.styrk', before: '2511', after: null }]);
      expect(b.companyModel?.market).toBeUndefined();
    },
  },
  {
    name: 'edit_company_model update_model_settings (money settings, owners and the salary target are set, listed, patched and removed with null)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, {
      resale: { cost: 1_000_000 }, depreciation: 200_000, financeNet: 50_000, payoutPct: 30,
      owners: [{ name: 'Eier Holding AS', pct: 90, kind: 'company', holdings: [{ name: 'Søster AS', pct: 100 }] }],
      salaryTarget: { gross: 900_000, monthsOnAssignment: 6 },
    }),
    assertChange: (b, changes) => {
      const m = b.companyModel!;
      expect(m.resale).toEqual({ cost: 1_000_000, markupPct: 10 });
      expect(m).toMatchObject({ depreciation: 200_000, financeNet: 50_000, payoutPct: 30 });
      expect(m.owners).toEqual([{ name: 'Eier Holding AS', pct: 90, kind: 'company', holdings: [{ name: 'Søster AS', pct: 100 }] }]);
      expect(m.salaryTarget).toEqual({ gross: 900_000, monthsOnAssignment: 6 });
      expect(changes).toContainEqual({ field: 'companyModel.payoutPct', before: null, after: 30 });
      expect(changes).toContainEqual({ field: 'companyModel.resale', before: null, after: { cost: 1_000_000, markupPct: 10 } });
      // Only given fields change.
      updateCompanySettings(b, { resale: { markupPct: 15 }, salaryTarget: { monthsOnAssignment: null, market: [{ label: 'Fagforening', value: 950_000 }] } });
      expect(b.companyModel!.resale).toEqual({ cost: 1_000_000, markupPct: 15 });
      expect(b.companyModel!.salaryTarget).toEqual({ gross: 900_000, market: [{ label: 'Fagforening', value: 950_000 }] });
      updateCompanySettings(b, { resale: null, depreciation: null, financeNet: null, payoutPct: null, owners: null, salaryTarget: null });
      for (const k of ['resale', 'depreciation', 'financeNet', 'payoutPct', 'owners', 'salaryTarget'] as const) expect(b.companyModel![k]).toBeUndefined();
    },
  },
  {
    name: 'edit_company_model update_model_settings (selfGroupId)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, { selfGroupId: 'cg2' }),
    assertChange: (b) => expect(b.companyModel?.selfGroupId).toBe('cg2'),
  },
  {
    name: 'edit_company_model quick_setup (first setup builds the model from the answers)',
    touched: ['companyModel'],
    mutate: (b) => setupCompanyQuick(b, { answers: { totalFte: 20, nonBilling: 2, onBench: 1 }, uncertain: ['salary'], confirmReplace: true }),
    assertChange: (b, changes) => {
      const m = b.companyModel!;
      expect(m.groups.find((g) => g.id === 'kons')?.count).toBe(17);
      expect(m.quick).toMatchObject({ uncertain: ['salary'], dontKnow: [], edited: false });
      expect(m.levers).toEqual(NEUTRAL_LEVERS);
      expect(sanitizeCompanyModel(m)).toEqual(m);
      expect(changes).toContainEqual(expect.objectContaining({ field: 'companyModel.quick', before: null }));
    },
  },
  {
    name: 'edit_company_model quick_setup (a first setup keeps the parental leave already in the model)',
    touched: ['companyModel'],
    mutate: (b) => {
      updateCompanySettings(b, { leave: { count: 2, fullPay: false } });
      return setupCompanyQuick(b, { answers: { rateAverage: 1500 }, confirmReplace: true });
    },
    assertChange: (b) => {
      const m = b.companyModel!;
      expect(m.leave).toEqual({ count: 2, fullPay: false });
      expect(m.quick?.answers).toMatchObject({ onLeave: 2, leaveFullPay: false, rateAverage: 1500 });
    },
  },
  {
    name: 'edit_company_model quick_setup (dontKnow uses the industry value)',
    touched: ['companyModel'],
    mutate: (b) => setupCompanyQuick(b, { answers: { realizationPct: 80 }, dontKnow: ['realizationPct'], confirmReplace: true }),
    assertChange: (b) => {
      expect(b.companyModel?.quick?.answers.realizationPct).toBe(QUICK_DEFAULTS.realizationPct);
      expect(b.companyModel?.quick?.dontKnow).toEqual(['realizationPct']);
    },
  },
  {
    name: 'edit_company_model calibrate (stores the accounts and fits the guesses)',
    touched: ['companyModel'],
    mutate: (b) => {
      setupCompanyQuick(b, { uncertain: ['salary'], dontKnow: ['typicalBillablePct'], confirmReplace: true });
      return calibrateCompanyFromAccounts(b, { ctx: companyContext(b), accounts: madeUpAccounts(b) });
    },
    assertChange: (b, changes) => {
      const m = b.companyModel!;
      expect(m.accounts).toMatchObject({ orgnr: '999900003', year: 2025, type: 'SELSKAP' });
      expect(m.quick!.answers.typicalBillablePct).toBeCloseTo(80, 0);
      expect(Math.abs((m.quick!.answers.salaryLow + m.quick!.answers.salaryHigh) / 2 - 1_000_000)).toBeLessThan(2_000);
      expect(m.quick!.dontKnow).toEqual([]);
      expect(sanitizeCompanyModel(m)).toEqual(m);
      expect(changes).toContainEqual(expect.objectContaining({ field: 'companyModel.accounts', before: null }));
      expect(changes).toContainEqual(expect.objectContaining({ field: 'companyModel.quick.answers.typicalBillablePct' }));
      expect(m.accounts!.fittedAt).toEqual(expect.any(String));
      expect(m.accounts!.fitMoves!.map((x) => x.key)).toEqual(['typicalBillablePct', 'salary']);
      expect(companyModelSummary(b)).toMatchObject({ basis: 'accounts', accountsMatch: 'match' });
    },
  },
  {
    name: 'edit_company_model update_model_settings (hours or bonus holiday pay drop the accounts fit, not a hand edit)',
    touched: ['companyModel'],
    mutate: (b) => {
      setupCompanyQuick(b, { uncertain: ['salary'], confirmReplace: true });
      calibrateCompanyFromAccounts(b, { ctx: companyContext(b), accounts: madeUpAccounts(b) });
      expect(b.companyModel!.accounts!.fittedAt).toEqual(expect.any(String));
      return updateCompanySettings(b, { hours: { holidayDays: 30 } });
    },
    assertChange: (b, changes) => {
      const m = b.companyModel!;
      expect(m.accounts!.fittedAt).toBeUndefined();
      expect(m.quick!.edited).toBe(false);
      expect(changes).toContainEqual(expect.objectContaining({ field: 'companyModel.accounts.fittedAt', after: null }));
      expect(companyModelSummary(b).basis).toBe('guesses');
      // The bonus holiday-pay setting does the same.
      calibrateCompanyFromAccounts(b, { ctx: companyContext(b) });
      expect(b.companyModel!.accounts!.fittedAt).toEqual(expect.any(String));
      updateCompanySettings(b, { bonus: { includesHolidayPay: !b.companyModel!.bonus.includesHolidayPay } });
      expect(b.companyModel!.accounts!.fittedAt).toBeUndefined();
      expect(b.companyModel!.quick!.edited).toBe(false);
      // So do resale and depreciation; the payout share does not touch the operating result, so it keeps the fit.
      calibrateCompanyFromAccounts(b, { ctx: companyContext(b) });
      updateCompanySettings(b, { payoutPct: 40 });
      expect(b.companyModel!.accounts!.fittedAt).toEqual(expect.any(String));
      // A mark-up with no resale cost moves nothing either.
      updateCompanySettings(b, { resale: { markupPct: 15 } });
      expect(b.companyModel!.resale).toEqual({ cost: 0, markupPct: 15 });
      expect(b.companyModel!.accounts!.fittedAt).toEqual(expect.any(String));
      updateCompanySettings(b, { depreciation: 100_000 });
      expect(b.companyModel!.accounts!.fittedAt).toBeUndefined();
      expect(b.companyModel!.quick!.edited).toBe(false);
    },
  },
  {
    name: 'edit_company_model calibrate (marks salary and the typical share as guesses itself)',
    touched: ['companyModel'],
    mutate: (b) => {
      setupCompanyQuick(b, { uncertain: ['rateAverage'], dontKnow: [], confirmReplace: true });
      b.companyModel = { ...b.companyModel!, accounts: madeUpAccounts(b) };
      expect(companyModelSummary(b)).toMatchObject({ basis: 'guesses' });
      return calibrateCompanyFromAccounts(b, { ctx: companyContext(b) });
    },
    assertChange: (b, changes) => {
      const m = b.companyModel!;
      expect(m.quick!.uncertain).toEqual(expect.arrayContaining(['rateAverage', 'salary', 'typicalBillablePct']));
      expect(changes).toContainEqual(expect.objectContaining({ field: 'companyModel.accounts.fittedAt', before: null }));
      // A later hand edit drops the fit marker, and the diff says so.
      const later = upsertCompanyGroup(b, { id: 'kons', create: false, count: 3 });
      expect(b.companyModel!.accounts!.fittedAt).toBeUndefined();
      expect(later).toContainEqual(expect.objectContaining({ field: 'companyModel.accounts.fittedAt', after: null }));
      expect(companyModelSummary(b).basis).toBe('guesses');
    },
  },
  {
    name: 'edit_company_model update_model_settings (applyLevers writes them into the groups)',
    touched: ['companyModel'],
    mutate: (b) => updateCompanySettings(b, { applyLevers: true }),
    assertChange: (b) => {
      expect(b.companyModel?.levers).toEqual(NEUTRAL_LEVERS);
      expect(b.companyModel?.groups.find((g) => g.id === 'cg1')).toMatchObject({ billablePct: 87, hourlyRate: 1287.5 });
    },
  },
  {
    name: 'edit_budget create fixed_expense (mortgage link stamps this month)',
    touched: ['fixedExpenses'],
    mutate: (b) => addFixedExpense(b, { id: 'fx-loan', name: 'Boliglån', amount: 15000, destinationKind: 'mortgage', match: ' 1234.56.78901 ' }, JUNE),
    assertChange: (b) => expect(b.fixedExpenses.at(-1)).toEqual({
      id: 'fx-loan', name: 'Boliglån', amount: 15000, match: '1234.56.78901', destinationKind: 'mortgage', lastPostedMonth: JUNE,
    }),
  },
  {
    name: 'edit_budget update fixed_expense (link to a debt, clear category)',
    touched: ['fixedExpenses'],
    mutate: (b) => updateFixedExpense(b, { id: 'f4', category: null, destinationKind: 'debt', debtId: 'd1' }, JUNE),
    assertChange: (b) => expect(b.fixedExpenses.find((e) => e.id === 'f4')).toEqual({
      id: 'f4', name: 'Groceries envelope', amount: 6000, type: 'variable', destinationKind: 'debt', debtId: 'd1', lastPostedMonth: JUNE,
    }),
  },
  {
    name: 'edit_transactions create transaction (segment)',
    touched: ['dailyTransactions'],
    mutate: (b) => addTransaction(b, { id: 'tx-seg', date: '2026-06-20', description: 'Sofa', amount: 9000, segment: 'oneOff' }),
    assertChange: (b) => expect(b.dailyTransactions.at(-1)).toEqual({
      id: 'tx-seg', date: '2026-06-20', description: 'Sofa', amount: 9000, kind: 'expense', segment: 'oneOff',
    }),
  },
  {
    name: 'edit_transactions update transaction (clear category, set segment)',
    touched: ['dailyTransactions'],
    mutate: (b) => updateTransaction(b, { id: 't2', category: null, segment: 'transfer' }),
    assertChange: (b) => expect(b.dailyTransactions.find((t) => t.id === 't2')).toEqual({
      id: 't2', date: '2026-06-10', description: 'Restaurant', amount: 2000, kind: 'expense', segment: 'transfer',
    }),
  },
  {
    name: 'edit_savings create savings_transfer (fixed amount to a savings account)',
    touched: ['savings'],
    mutate: (b) => addSavingsTransfer(b, { id: 'sv-new', name: ' Holiday ', amount: 1500, destinationKind: 'savingsAccount', savingsAccountId: 's1' }, JUNE_MONTH),
    assertChange: (b) => expect(b.savings?.at(-1)).toEqual({
      id: 'sv-new', name: 'Holiday', amount: 1500, mode: 'amount', destinationKind: 'savingsAccount', savingsAccountId: 's1', lastPostedMonth: JUNE,
    }),
  },
  {
    name: 'edit_savings create savings_transfer (percent stores this month\'s kr)',
    touched: ['savings'],
    // Base 60 000 - 21 350 fixed = 38 650; 10 % of it.
    mutate: (b) => addSavingsTransfer(b, { id: 'sv-pct', name: 'Funds', mode: 'percent', percent: 10, destinationKind: 'portfolio' }, JUNE_MONTH),
    assertChange: (b) => expect(b.savings?.at(-1)).toEqual({
      id: 'sv-pct', name: 'Funds', amount: 3865, mode: 'percent', percent: 10, destinationKind: 'portfolio', lastPostedMonth: JUNE,
    }),
  },
  {
    name: 'edit_savings create savings_transfer (rest takes what the target leaves)',
    touched: ['savings'],
    // Target 25 % of 38 650 = 9 663, less the 2 000 the buffer transfer claims.
    mutate: (b) => addSavingsTransfer(b, { id: 'sv-rest', name: 'Rest', mode: 'rest', destinationKind: 'portfolio' }, JUNE_MONTH),
    assertChange: (b) => expect(b.savings?.at(-1)).toMatchObject({ amount: 7663, mode: 'rest' }),
  },
  {
    name: 'edit_savings create savings_transfer (buffer builder)',
    touched: ['savings'],
    mutate: (b) => addSavingsTransfer(b, { id: 'sv-bb', name: 'Buffer', amount: 3000, destinationKind: 'bufferAccount', bufferTargetAmount: 200000 }, JUNE_MONTH),
    assertChange: (b) => expect(b.savings?.at(-1)).toMatchObject({ amount: 3000, mode: 'amount', destinationKind: 'bufferAccount', bufferTargetAmount: 200000 }),
  },
  {
    name: 'edit_savings update savings_transfer (new destination restamps)',
    touched: ['savings'],
    mutate: (b) => updateSavingsTransfer(b, { id: 's1', destinationKind: 'portfolio' }, JUNE_MONTH),
    assertChange: (b, changes) => {
      expect(b.savings?.[0]).toEqual({ id: 's1', name: 'Emergency fund', amount: 2000, mode: 'amount', destinationKind: 'portfolio', lastPostedMonth: JUNE });
      expect(changes.map((c) => c.field)).toEqual(['savings[s1].destinationKind', 'savings[s1].lastPostedMonth']);
    },
  },
  {
    name: 'delete_record kind savings_transfer',
    touched: ['savings'],
    mutate: (b) => deleteSavingsTransfer(b, { id: 's1' }),
    assertChange: (b) => expect(b.savings).toEqual([]),
  },
  {
    name: 'edit_savings action set_month_override (a later month)',
    touched: ['savingsMonthOverrides'],
    mutate: (b) => setSavingsMonthOverride(b, { month: '2026-08', amount: 499.6 }, JUNE_MONTH),
    assertChange: (b) => expect(b.savingsMonthOverrides).toEqual({ '2099-01': 1000, '2026-08': 500 }),
  },
  {
    name: 'edit_savings action set_month_override (clear)',
    touched: ['savingsMonthOverrides'],
    mutate: (b) => setSavingsMonthOverride(b, { month: '2099-01', amount: null }, JUNE_MONTH),
    assertChange: (b) => expect(b.savingsMonthOverrides).toEqual({}),
  },
  {
    name: 'edit_savings create savings_allocation',
    touched: ['savingsAllocations'],
    mutate: (b) => addSavingsAllocation(b, { id: 'a-new', destinationKind: 'debt', debtId: 'd1', mode: 'amount', amount: 1000 }),
    assertChange: (b) => expect(b.savingsAllocations?.at(-1)).toEqual({ id: 'a-new', percent: 0, mode: 'amount', amount: 1000, destinationKind: 'debt', debtId: 'd1' }),
  },
  {
    name: 'edit_savings update savings_allocation (new destination drops the old account id)',
    touched: ['savingsAllocations'],
    mutate: (b) => updateSavingsAllocation(b, { id: 'a2', destinationKind: 'bufferAccount', percent: 30 }, JUNE_MONTH),
    assertChange: (b) => expect(b.savingsAllocations?.[1]).toEqual({ id: 'a2', percent: 30, destinationKind: 'bufferAccount' }),
  },
  {
    name: 'delete_record kind savings_allocation',
    touched: ['savingsAllocations'],
    mutate: (b) => deleteSavingsAllocation(b, { id: 'a1' }),
    assertChange: (b) => expect(b.savingsAllocations?.map((a) => a.id)).toEqual(['a2']),
  },
  {
    name: 'edit_income create job (ends the earlier current job the month before)',
    touched: ['jobs'],
    mutate: (b) => addJob(b, { id: 'j2', employer: ' Beta ', role: 'Lead', startDate: '2026-09' }),
    assertChange: (b) => expect(b.jobs).toEqual([
      { id: 'j1', startDate: '2020-01', endDate: '2026-08', employer: 'Acme', role: 'Engineer', contractedHoursPerWeek: 37.5, onCallAnnual: 0 },
      { id: 'j2', startDate: '2026-09', endDate: null, employer: 'Beta', role: 'Lead', contractedHoursPerWeek: 37.5, onCallAnnual: null },
    ]),
  },
  {
    name: 'edit_income create job (concurrent, with an initial salary)',
    touched: ['jobs', 'salaries'],
    mutate: (b) => addJob(b, {
      id: 'j2', employer: 'Beta', startDate: '2026-09', contractedHoursPerWeek: 20, onCallAnnual: 12000,
      endPreviousJobs: false, initialSalary: { id: 'sal-j2', grossAnnual: 400000 },
    }),
    assertChange: (b) => {
      expect(b.jobs?.[0].endDate).toBeNull();
      expect(b.jobs?.[1]).toMatchObject({ id: 'j2', role: '', contractedHoursPerWeek: 20, onCallAnnual: 12000 });
      expect(b.salaries?.at(-1)).toEqual({ id: 'sal-j2', jobId: 'j2', effectiveDate: '2026-09', grossAnnual: 400000, changeType: 'initial' });
    },
  },
  {
    name: 'edit_income update job (end it)',
    touched: ['jobs'],
    mutate: (b) => updateJob(b, { id: 'j1', endDate: '2026-11', onCallAnnual: null }),
    assertChange: (b, changes) => {
      expect(b.jobs?.[0]).toMatchObject({ endDate: '2026-11', onCallAnnual: null });
      expect(changes.map((c) => c.field)).toEqual(['jobs[j1].endDate', 'jobs[j1].onCallAnnual']);
    },
  },
  {
    name: 'delete_record kind job (its salaries, bonuses, overtime and hours go too)',
    touched: ['jobs', 'salaries', 'bonuses', 'overtime', 'hoursSnapshots'],
    mutate: (b) => deleteJob(b, { id: 'j1' }, JUNE),
    assertChange: (b, changes) => {
      expect(b.jobs).toEqual([]);
      expect(b.salaries).toEqual([]);
      expect(b.bonuses).toEqual([]);
      expect(b.overtime).toEqual([]);
      expect(b.hoursSnapshots).toEqual([]);
      expect(changes.map((c) => c.field)).toEqual(
        expect.arrayContaining(['salaries[sal1]', 'bonuses[b1]', 'overtime[ot1]', 'hoursSnapshots[hs1]']),
      );
    },
  },
  {
    name: 'edit_income update salary',
    touched: ['salaries'],
    mutate: (b) => updateSalary(b, { id: 'sal1', grossAnnual: 730000, changeType: 'adjustment', notes: ' fixed ' }),
    assertChange: (b) => expect(b.salaries?.[0]).toEqual({
      id: 'sal1', jobId: 'j1', effectiveDate: '2020-01', grossAnnual: 730000, changeType: 'adjustment', notes: 'fixed',
    }),
  },
  {
    name: 'delete_record kind salary',
    touched: ['salaries'],
    mutate: (b) => deleteSalary(b, { id: 'sal1' }),
    assertChange: (b) => expect(b.salaries).toEqual([]),
  },
  {
    name: 'edit_income update bonus (unassign, count in budget)',
    touched: ['bonuses'],
    mutate: (b) => updateBonus(b, { id: 'b1', jobId: null, includeInBudget: true, amount: 31000 }),
    assertChange: (b) => expect(b.bonuses?.[0]).toEqual({ id: 'b1', date: '2026-03-15', amount: 31000, type: 'annual', includeInBudget: true }),
  },
  {
    name: 'delete_record kind bonus',
    touched: ['bonuses'],
    mutate: (b) => deleteBonus(b, { id: 'b1' }),
    assertChange: (b) => expect(b.bonuses).toEqual([]),
  },
  {
    name: 'edit_income create overtime',
    touched: ['overtime'],
    mutate: (b) => addOvertime(b, { id: 'ot-new', date: '2026-07-31', hours: 5, amount: 2500, includeInBudget: true, notes: '  ' }),
    assertChange: (b) => expect(b.overtime?.at(-1)).toEqual({ id: 'ot-new', date: '2026-07-31', hours: 5, amount: 2500, includeInBudget: true }),
  },
  {
    name: 'edit_income create overtime as on-call pay',
    touched: ['overtime'],
    mutate: (b) => addOvertime(b, { id: 'ot-new', date: '2026-07-31', hours: 0, amount: 6000, kind: 'onCall' }),
    assertChange: (b) => expect(b.overtime?.at(-1)).toEqual({ id: 'ot-new', date: '2026-07-31', hours: 0, amount: 6000, kind: 'onCall' }),
  },
  {
    name: 'edit_income update overtime to on-call and back (null clears the kind, other edits keep it)',
    touched: ['overtime'],
    mutate: (b) => {
      const changes = updateOvertime(b, { id: 'ot1', kind: 'onCall' });
      updateOvertime(b, { id: 'ot1', hours: 0 });
      expect(b.overtime?.[0]).toMatchObject({ kind: 'onCall', hours: 0 });
      return [...changes, ...updateOvertime(b, { id: 'ot1', kind: null })];
    },
    assertChange: (b) => expect(b.overtime?.[0]).not.toHaveProperty('kind'),
  },
  {
    name: 'edit_income update overtime (includeInBudget false is stored as absent)',
    touched: ['overtime'],
    mutate: (b) => updateOvertime(b, { id: 'ot1', hours: 12, includeInBudget: false }),
    assertChange: (b) => expect(b.overtime?.[0]).toEqual({ id: 'ot1', date: '2026-06-01', hours: 12, amount: 5000, jobId: 'j1' }),
  },
  {
    name: 'delete_record kind overtime',
    touched: ['overtime'],
    mutate: (b) => deleteOvertime(b, { id: 'ot1' }),
    assertChange: (b) => expect(b.overtime).toEqual([]),
  },
  {
    name: 'edit_income create hours_snapshot',
    touched: ['hoursSnapshots'],
    mutate: (b) => addHoursSnapshot(b, { id: 'hs-new', periodMonth: '2026-08', actualHoursPerWeek: 42.5, jobId: 'j1', notes: 'busy' }),
    assertChange: (b) => expect(b.hoursSnapshots?.at(-1)).toEqual({ id: 'hs-new', periodMonth: '2026-08', actualHoursPerWeek: 42.5, jobId: 'j1', notes: 'busy' }),
  },
  {
    name: 'edit_income update hours_snapshot',
    touched: ['hoursSnapshots'],
    mutate: (b) => updateHoursSnapshot(b, { id: 'hs1', actualHoursPerWeek: 38, periodMonth: '2026-07' }),
    assertChange: (b) => expect(b.hoursSnapshots?.[0]).toEqual({ id: 'hs1', periodMonth: '2026-07', actualHoursPerWeek: 38, jobId: 'j1' }),
  },
  {
    name: 'delete_record kind hours_snapshot',
    touched: ['hoursSnapshots'],
    mutate: (b) => deleteHoursSnapshot(b, { id: 'hs1' }),
    assertChange: (b) => expect(b.hoursSnapshots).toEqual([]),
  },
  {
    name: 'edit_income create bonus (a commission counts in the budget unless told not to)',
    touched: ['bonuses'],
    mutate: (b) => [
      ...addBonus(b, { id: 'c1', date: '2026-12-15', amount: 7200, type: 'commission', jobId: 'j1' }),
      ...addBonus(b, { id: 'c2', date: '2026-12-15', amount: 100, type: 'commission', jobId: 'j1', includeInBudget: false }),
    ],
    assertChange: (b) => {
      expect(b.bonuses?.at(-2)).toEqual({ id: 'c1', date: '2026-12-15', amount: 7200, type: 'commission', jobId: 'j1', includeInBudget: true });
      expect(b.bonuses?.at(-1)?.includeInBudget).toBeFalsy();
      expect(() => updateBonus(b, { id: 'c1', jobId: null })).toThrow(/needs jobId/);
      expect(() => updateBonus(b, { id: 'c1', type: 'annual', jobId: null })).not.toThrow();
      expect(() => updateBonus(b, { id: 'c1', type: 'commission' })).toThrow(/needs jobId/);
      expect(b.bonuses?.at(-2)).toMatchObject({ type: 'annual' });
      expect(() => addBonus(b, { id: 'c3', date: '2026-12-15', amount: 1, type: 'commission' })).toThrow(/needs jobId/);
    },
  },
  {
    name: 'edit_income create and update bonus (holidayPay stored only when it is not the type default)',
    touched: ['bonuses'],
    mutate: (b) => [
      ...addBonus(b, { id: 'h1', date: '2026-12-15', amount: 100, type: 'performance', holidayPay: true }),
      ...addBonus(b, { id: 'h2', date: '2026-12-15', amount: 100, type: 'commission', jobId: 'j1', holidayPay: true }),
      ...addBonus(b, { id: 'h3', date: '2026-12-15', amount: 100, type: 'commission', jobId: 'j1', holidayPay: false }),
    ],
    assertChange: (b) => {
      const choice = (id: string) => b.bonuses?.find((x) => x.id === id)?.holidayPay;
      expect(['h1', 'h2', 'h3'].map(choice)).toEqual([true, undefined, false]);
      updateBonus(b, { id: 'h1', holidayPay: false });
      updateBonus(b, { id: 'h3', type: 'annual' });
      expect(['h1', 'h3'].map(choice)).toEqual([undefined, undefined]);
      updateBonus(b, { id: 'h3', amount: 5 });
      expect('holidayPay' in b.bonuses!.find((x) => x.id === 'h3')!).toBe(false);
    },
  },
  {
    name: 'edit_income update job, create, update and delete billed_hours',
    touched: ['jobs', 'billedHours'],
    mutate: (b) => {
      expect(() => addBilledHours(b, { id: 'x', jobId: 'j1', periodMonth: '2026-11', hours: 1 })).toThrow(/rate is required/);
      return [
        ...updateJob(b, { id: 'j1', billingRate: 1200, commissionPct: 5 }),
        ...addBilledHours(b, { id: 'bh1', jobId: 'j1', periodMonth: '2026-11', hours: 120 }),
        ...updateJob(b, { id: 'j1', billingRate: 1300, commissionPct: null }),
        ...addBilledHours(b, { id: 'bh2', jobId: 'j1', periodMonth: '2026-12', hours: 100 }),
        ...addBilledHours(b, { id: 'bh3', jobId: 'j1', periodMonth: '2026-12', hours: 5, rate: 900, notes: 'x' }),
        ...updateBilledHours(b, { id: 'bh2', hours: 110 }),
        ...deleteBilledHours(b, { id: 'bh3' }),
      ];
    },
    assertChange: (b) => {
      // A new rate on the job leaves the stored month's rate alone.
      expect(b.billedHours).toEqual([
        { id: 'bh1', jobId: 'j1', periodMonth: '2026-11', hours: 120, rate: 1200 },
        { id: 'bh2', jobId: 'j1', periodMonth: '2026-12', hours: 110, rate: 1300 },
      ]);
      expect(b.jobs?.[0].billingRate).toBe(1300);
      expect('commissionPct' in b.jobs![0]).toBe(false);
      deleteJob(b, { id: 'j1' }, JUNE);
      expect(b.billedHours).toEqual([]);
    },
  },
  {
    name: 'edit_income action set_tax_card (table, monthly pay by default)',
    touched: ['taxCard'],
    mutate: (b) => setTaxCard(b, { kind: 'table', table: '8000' }, 2026),
    assertChange: (b) => expect(b.taxCard).toEqual({ kind: 'table', table: '8000', period: 'month', year: 2026 }),
  },
  {
    name: 'edit_income action set_tax_card (percent)',
    touched: ['taxCard'],
    mutate: (b) => setTaxCard(b, { kind: 'percent', pct: 32.5, year: 2027 }, 2026),
    assertChange: (b) => expect(b.taxCard).toEqual({ kind: 'percent', pct: 32.5, year: 2027 }),
  },
  {
    name: 'edit_income action set_payday',
    touched: ['payday'],
    mutate: (b) => setPayday(b, { day: 12 }),
    assertChange: (b) => expect(b.payday).toBe(12),
  },
  {
    name: 'edit_income action set_payslip (also sets the month income to the net pay)',
    touched: ['payslips', 'monthlyIncomes'],
    mutate: (b) => setPayslip(b, { month: '2026-07', gross: 80000, net: 53000, tax: 27000, base: 78000 }).changes,
    assertChange: (b) => {
      expect(b.payslips?.['2026-07']).toEqual({ gross: 80000, net: 53000, tax: 27000, base: 78000 });
      expect(b.payslips?.['2026-06']).toBeDefined();
      expect(b.monthlyIncomes?.['2026-07']).toBe(53000);
    },
  },
  {
    name: 'delete_record kind payslip (the income override stays)',
    touched: ['payslips'],
    mutate: (b) => deletePayslip(b, { month: '2026-06' }),
    assertChange: (b) => expect(b.payslips).toEqual({}),
  },
  {
    name: 'edit_pension (plain fields)',
    touched: ['pension', 'touched'],
    mutate: (b) => updatePension(b, { otpBalance: 260000, otpEmployerPct: 6, ipsAnnualContribution: 10000, retirementAge: 70, afpEligible: true, folketrygdSingle: false }, JUNE),
    assertChange: (b, changes) => {
      expect(b.pension).toMatchObject({ otpBalance: 260000, otpEmployerPct: 6, ipsAnnualContribution: 10000, retirementAge: 70, afpEligible: true, folketrygdSingle: false });
      expect(b.pension?.ipsBalance).toBe(40000);
      expect(changes.map((c) => c.field)).toEqual([
        'pension.otpBalance', 'pension.otpEmployerPct', 'pension.ipsAnnualContribution', 'pension.retirementAge', 'pension.folketrygdSingle', 'pension.afpEligible',
        'touched.pension.otpBalance',
      ]);
      expect(b.touched?.['pension.otpBalance']).toBe(JUNE);
    },
  },
  {
    name: 'edit_pension (pension from abroad)',
    touched: ['pension'],
    mutate: (b) => updatePension(b, { foreignPensions: [{ name: ' IRA ', country: 'USA', kind: 'account', amount: 100, startAge: 65, growthRate: 5, payoutYears: 10, tax: 'free', inWealthTax: true }] }, JUNE),
    assertChange: (b, changes) => {
      expect(b.pension?.foreignPensions).toEqual([{ id: expect.any(String), name: 'IRA', country: 'USA', kind: 'account', amount: 100, startAge: 65, growthRate: 5, payoutYears: 10, tax: 'free', inWealthTax: true }]);
      expect(changes.map((c) => c.field)).toEqual(['pension.foreignPensions']);
    },
  },
  {
    name: 'edit_pension (auto-post on stamps the month)',
    touched: ['pension'],
    mutate: (b) => updatePension(b, { otpAutoPost: true, ipsAutoPost: true }, JUNE),
    assertChange: (b) => expect(b.pension).toMatchObject({ otpAutoPost: true, ipsAutoPost: true, otpLastPostedMonth: JUNE, ipsLastPostedMonth: JUNE }),
  },
  {
    name: 'edit_settings action update_assumptions (restore defaults)',
    touched: ['savingsTargetPercent'],
    mutate: (b) => updateAssumptions(b, { restoreDefaults: true }),
    assertChange: (b, changes) => {
      expect(b.savingsTargetPercent).toBe(DEFAULT_SAVINGS_TARGET_PCT);
      // The fixture's growth rates are the defaults already: no change for them.
      expect(changes.map((c) => c.field)).toEqual(['savingsTargetPercent']);
    },
  },
  {
    name: 'edit_settings action update_settings (region, flat rate, automation, language)',
    touched: ['region', 'customTaxRatePct', 'automationEnabled', 'lang'],
    mutate: (b) => updateSettings(b, { region: 'generic', customTaxRatePct: 28, automationEnabled: false, lang: 'en' }),
    assertChange: (b) => expect(b).toMatchObject({ region: 'generic', customTaxRatePct: 28, automationEnabled: false, lang: 'en' }),
  },
  {
    name: 'edit_settings action update_settings (custom currency, as the OK button)',
    touched: ['customCurrencyCode', 'customCurrencyRate', 'displayCurrency'],
    mutate: (b) => updateSettings(b, { customCurrency: { code: ' sek ', rate: 0.95 } }),
    assertChange: (b) => expect(b).toMatchObject({ customCurrencyCode: 'SEK', customCurrencyRate: 0.95, displayCurrency: 'custom' }),
  },
  {
    name: 'edit_company_model action update_employer_cost (cost, billing and salary override)',
    touched: ['employerCostConfig', 'billingConfig', 'employerSalaryOverride'],
    mutate: (b) => updateEmployerCost(b, { feriepengesatsPct: 10.2, overheadAnnual: 70000, utilizationPct: 75, billedHourly: 1200, salaryOverride: 800000 }, SOLVED),
    assertChange: (b) => {
      expect(b.employerCostConfig).toEqual({ ...fullFixture().employerCostConfig, feriepengesatsPct: 10.2, overheadAnnual: 70000 });
      expect(b.billingConfig).toEqual({ ...fullFixture().billingConfig, utilizationPct: 75, billedHourly: 1200 });
      expect(b.employerSalaryOverride).toBe(800000);
    },
  },
  {
    name: 'edit_settings action update_forecast_scenarios',
    touched: ['forecastAssumptions'],
    mutate: (b) => updateForecastScenarios(b, { a: { years: 25, raisePct: null }, b: { returnPct: 5 }, compareOn: true }),
    assertChange: (b, changes) => {
      expect(b.forecastAssumptions).toEqual({
        a: { ...fullFixture().forecastAssumptions!.a, years: 25, raisePct: null },
        b: { ...fullFixture().forecastAssumptions!.b, returnPct: 5 },
        compareOn: true,
      });
      expect(changes.map((c) => c.field)).toEqual([
        'forecastAssumptions.a.raisePct', 'forecastAssumptions.a.years', 'forecastAssumptions.b.returnPct', 'forecastAssumptions.compareOn',
      ]);
    },
  },
];

describe('write builders preserve all other data', () => {
  for (const c of cases) {
    it(`${c.name}: applies the change`, () => {
      const { after, changes } = applyOn(c.mutate);
      c.assertChange(after, changes);
      expect(changes.length).toBeGreaterThan(0);
    });

    it(`${c.name}: leaves every other field byte-identical`, () => {
      const { before, after } = applyOn(c.mutate);
      expectPreserved(before, after, c.touched);
    });

    it(`${c.name}: keeps a valid, JSON-stable payload`, () => {
      const { after } = applyOn(c.mutate);
      expectValidShape(after);
      expectJsonStable(after);
    });
  }
});

describe('write builders never mutate the caller-visible snapshot in place', () => {
  it('edit_savings update goal replaces the element, not the shared array member', () => {
    const blob = structuredClone(fullFixture());
    const snapshot = structuredClone(blob);
    updateGoal(blob, { id: 'g1', target: 999999 });
    // The independent snapshot is unaffected — proves no aliasing back into prior state.
    expect(snapshot.goals?.find((g) => g.id === 'g1')?.target).toBe(600000);
  });
});

describe('write builders reject bad references loudly (no silent no-op)', () => {
  it('edit_savings update goal on a missing id throws', () => {
    expect(() => updateGoal(structuredClone(fullFixture()), { id: 'nope', target: 1 })).toThrow(/no goal/);
  });
  it('edit_budget update fixed_expense on a missing id throws', () => {
    expect(() => updateFixedExpense(structuredClone(fullFixture()), { id: 'nope', amount: 1 })).toThrow(/no fixed expense/);
  });
  it('edit_budget update fixed_expense refuses rollover on an expense that is no envelope', () => {
    expect(() => updateFixedExpense(structuredClone(fullFixture()), { id: 'f1', rollover: true })).toThrow(/rollover needs/);
  });
  it('edit_budget update fixed_expense sets rollover on every expense that shares the category envelope', () => {
    const blob = structuredClone(fullFixture());
    addFixedExpense(blob, { id: 'mat2', name: 'Mat ekstra', amount: 500, category: 'groceries' });
    const changes = updateFixedExpense(blob, { id: 'f4', rollover: true });
    expect(blob.fixedExpenses.find((e) => e.id === 'mat2')?.rollover).toBe(true);
    expect(changes.some((c) => c.field.startsWith('fixedExpenses[mat2]'))).toBe(true);
    updateFixedExpense(blob, { id: 'mat2', rollover: false });
    expect(blob.fixedExpenses.find((e) => e.id === 'f4')).not.toHaveProperty('rollover');
  });
  it('edit_budget update fixed_expense drops rollover when the envelope link goes', () => {
    const blob = structuredClone(fullFixture());
    updateFixedExpense(blob, { id: 'f4', rollover: true });
    updateFixedExpense(blob, { id: 'f4', category: null });
    expect(blob.fixedExpenses.find((e) => e.id === 'f4')?.rollover).toBeUndefined();
  });
  it('edit_settings action update_assumptions with no fields throws', () => {
    expect(() => updateAssumptions(structuredClone(fullFixture()), {})).toThrow(/no assumption/);
  });
  it('edit_settings action set_profile with no fields throws', () => {
    expect(() => setProfile(structuredClone(fullFixture()), {})).toThrow(/no profile/);
  });

  const fresh = () => structuredClone(fullFixture());
  it.each([
    ['delete_record kind goal', () => deleteGoal(fresh(), { id: 'nope' }), /no goal/],
    ['delete_record kind fixed_expense', () => deleteFixedExpense(fresh(), { id: 'nope' }), /no fixed expense/],
    ['edit_transactions update transaction', () => updateTransaction(fresh(), { id: 'nope', amount: 1 }), /no transaction/],
    ['edit_transactions update transaction (no fields)', () => updateTransaction(fresh(), { id: 't1' }), /no transaction fields/],
    ['delete_record kind transaction', () => deleteTransaction(fresh(), { id: 'nope' }), /no transaction/],
    ['edit_transactions action add_rule (category without category)', () => addRule(fresh(), { id: 'x', type: 'category', match: 'A' }), /category is required/],
    ['edit_transactions action add_rule (label without label)', () => addRule(fresh(), { id: 'x', type: 'label', match: 'A' }), /label is required/],
    ['edit_transactions action add_rule (blank match)', () => addRule(fresh(), { id: 'x', type: 'transfer', match: '  ' }), /blank/],
    ['delete_record kind rule (id of another rule type)', () => deleteRule(fresh(), { type: 'category', id: 'lr1' }), /no category rule/],
    ['edit_assets action update_balances (no fields)', () => updateAsset(fresh(), {}), /no asset fields/],
    ['edit_savings savings_account (create without name)', () => upsertSavingsAccount(fresh(), { id: 'x', create: true }), /name is required/],
    ['edit_savings savings_account (unknown id)', () => upsertSavingsAccount(fresh(), { id: 'nope', create: false, balance: 1 }), /no savings account/],
    ['delete_record kind savings_account', () => deleteSavingsAccount(fresh(), { id: 'nope' }), /no savings account/],
    ['edit_debts debt (create without type)', () => upsertDebt(fresh(), { id: 'x', create: true, name: 'A', balance: 1 }), /required/],
    ['edit_debts debt (bank account on a loan)', () => upsertDebt(fresh(), { id: 'd1', create: false, bankAccount: 'c:1' }), /only for a card paid in full/],
    ['edit_debts debt (balance of a linked card)', () => {
      const b = fresh();
      upsertDebt(b, { id: 'x', create: true, name: 'A', type: 'credit_card', balance: 0, revolving: true, bankAccount: 'c:1' });
      return upsertDebt(b, { id: 'x', create: false, balance: 5 });
    }, /worked out from its rows/],
    ['edit_debts debt (card field on an unknown id)', () => upsertDebt(fresh(), { id: 'nope', create: false, paymentDay: 5 }), /no debt with id/],
    ['edit_debts debt (create without rate, not revolving)', () => upsertDebt(fresh(), { id: 'x', create: true, name: 'A', type: 'other', balance: 1 }), /rate \(or rateUnknown: true\) and minPayment/],
    ['edit_debts debt (unknown id)', () => upsertDebt(fresh(), { id: 'nope', create: false, balance: 1 }), /no debt/],
    ['delete_record kind debt', () => deleteDebt(fresh(), { id: 'nope' }), /no debt/],
    ['edit_mortgage action update_loan_check (no fields)', () => updateLoan(fresh(), {}), /no loan fields/],
    ['edit_mortgage action update_mortgage (no fields)', () => updateCurrentMortgage(fresh(), {}), /no mortgage fields/],
    ['edit_mortgage action update_mortgage (years without months)', () => updateCurrentMortgage(fresh(), { termYears: 20 }), /together/],
    ['edit_mortgage action update_mortgage (zero term)', () => updateCurrentMortgage(fresh(), { termYears: 0, termMonths: 0 }), /at least one month/],
    ['edit_mortgage action set_co_owners (since after until)', () => setCoOwners(fresh(), { coOwners: [{ name: 'A', ownershipPct: 10, since: '2026-05', until: '2026-01' }] }), /since <= until/],
    ['edit_settings action set_profile (a spouse field for a single user)', () => setProfile(fresh(), { spouseNetWealth: 1 }), /set civilStatus "married"/],
    ['edit_mortgage action set_co_owners (two spouses)', () => setCoOwners(fresh(), { coOwners: [{ name: 'A', ownershipPct: 10, spouse: true }, { name: 'B', ownershipPct: 10, spouse: true }] }), /only one co-owner/],
    ['edit_mortgage action set_co_owners (over 100 %)', () => setCoOwners(fresh(), { coOwners: [{ name: 'A', ownershipPct: 60 }, { name: 'B', ownershipPct: 50 }] }), /more than 100%/],
    ['edit_budget action set_month_income (neither)', () => setMonthlyIncome(fresh(), { month: '2026-07' }), /exactly one/],
    ['edit_budget action set_month_income (both)', () => setMonthlyIncome(fresh(), { month: '2026-07', amount: 1, clear: true }), /exactly one/],
    ['edit_budget action set_month_income (clear missing)', () => setMonthlyIncome(fresh(), { month: '2020-01', clear: true }), /no income override/],
    ['edit_income create salary (unknown job)', () => addSalary(fresh(), { id: 'x', jobId: 'nope', effectiveDate: '2026-07', grossAnnual: 1, changeType: 'raise' }), /no job/],
    ['edit_income create bonus (unknown job)', () => addBonus(fresh(), { id: 'x', date: '2026-07-01', amount: 1, type: 'other', jobId: 'nope' }), /no job/],
    ['edit_company_model_rows company_group (unknown id)', () => upsertCompanyGroup(fresh(), { id: 'nope', create: false, count: 1 }), /no company group/],
    ['edit_company_model_rows company_group (no fields)', () => upsertCompanyGroup(fresh(), { id: 'cg1', create: false }), /no company group fields/],
    ['edit_company_model_rows company_group (create with a taken id)', () => upsertCompanyGroup(fresh(), { id: 'cg1', create: true, name: 'A', kind: 'support', count: 1, avgGross: 1 }), /already exists/],
    ['edit_company_model_rows company_group (create without avgGross)', () => upsertCompanyGroup(fresh(), { id: 'x', create: true, name: 'A', kind: 'support', count: 1 }), /required/],
    ['edit_company_model_rows company_group (delivery without rate)', () => upsertCompanyGroup(fresh(), { id: 'x', create: true, name: 'A', kind: 'delivery', count: 1, avgGross: 1, billablePct: 80 }), /billablePct and hourlyRate/],
    ['edit_company_model_rows company_group (support on commission)', () => upsertCompanyGroup(fresh(), { id: 'cg3', create: false, payType: 'commission', commissionPct: 47 }), /only a delivery group/],
    ['edit_company_model_rows company_group (made support with commission in one call)', () => {
      const b = fresh();
      upsertCompanyGroup(b, { id: 'cg2', create: false, payType: 'commission', commissionPct: 47 });
      return upsertCompanyGroup(b, { id: 'cg2', create: false, kind: 'support', payType: 'commission' });
    }, /only a delivery group/],
    ['edit_company_model update_model_settings (a client loss with no fields)', () => updateCompanySettings(fresh(), { scenario: 'clientLoss' }), /needs clientLoss with sharePct, months, fromMonth/],
    ['edit_company_model update_model_settings (a client loss with half its fields)', () => updateCompanySettings(fresh(), { scenario: 'clientLoss', clientLoss: { sharePct: 20 } }), /needs clientLoss with months, fromMonth/],
    ['edit_company_model update_model_settings (client-loss fields without the scenario)', () => updateCompanySettings(fresh(), { clientLoss: { sharePct: 20, months: 4, fromMonth: 3 } }), /send scenario "clientLoss" too/],
    ['edit_company_model update_model_settings (client-loss fields with another scenario)', () => updateCompanySettings(fresh(), { scenario: 'goodYear', clientLoss: { sharePct: 20 } }), /send scenario "clientLoss" too/],
    ['edit_company_model_rows set_new_hire (half its fields)', () => setCompanyHire(fresh(), { active: true, count: 2 }), /needs groupId, fromMonth/],
    ['edit_company_model_rows set_new_hire (a support group)', () => setCompanyHire(fresh(), { active: true, groupId: 'cg3', count: 1, fromMonth: 2 }), /no delivery group with id "cg3"/],
    ['edit_company_model_rows set_new_hire (another year)', () => setCompanyHire(fresh(), { active: true, year: taxYearNow() + 1, groupId: 'cg2', count: 1, fromMonth: 2 }), /can start in/],
    ['edit_company_model_rows set_new_hire (off with none stored)', () => setCompanyHire(fresh(), { active: false }), /no new hire is stored/],
    ['edit_company_model update_model_settings (the client loss on and removed)', () => updateCompanySettings(fresh(), { scenario: 'clientLoss', clientLoss: null }), /cannot go with/],
    ['edit_company_model_rows company_group (commission without a %)', () => upsertCompanyGroup(fresh(), { id: 'cg2', create: false, payType: 'commission' }), /commissionPct is required/],
    ['edit_company_model_rows company_group (from commission to fixed pay with no salary)', () => {
      const b = fresh();
      upsertCompanyGroup(b, { id: 'x', create: true, name: 'A', kind: 'delivery', count: 1, billablePct: 80, hourlyRate: 1000, payType: 'commission', commissionPct: 50, avgGross: 0 });
      return upsertCompanyGroup(b, { id: 'x', create: false, payType: 'fixed' });
    }, /avgGross is required/],
    ['edit_company_model_rows company_group (create on 0 % commission with no salary)', () => upsertCompanyGroup(fresh(), { id: 'x', create: true, name: 'A', kind: 'delivery', count: 1, billablePct: 80, hourlyRate: 1000, payType: 'commission', commissionPct: 0 }, companyContext(fresh(), '2026-07')), /avgGross is required/],
    ['edit_company_model_rows company_group (a commission % on fixed pay)', () => upsertCompanyGroup(fresh(), { id: 'cg2', create: false, commissionPct: 47 }), /send payType "commission" too/],
    ['edit_company_model_rows company_group (commission covers on fixed pay)', () => upsertCompanyGroup(fresh(), { id: 'cg2', create: false, commissionCovers: 'all' }), /send payType "commission" too/],
    ['edit_company_model_rows company_group (a commission % on support)', () => upsertCompanyGroup(fresh(), { id: 'cg3', create: false, commissionPct: 47 }), /only a delivery group/],
    ['edit_company_model_rows company_group (create with a commission % and fixed pay)', () => upsertCompanyGroup(fresh(), { id: 'x', create: true, name: 'A', kind: 'delivery', count: 1, avgGross: 1, billablePct: 80, hourlyRate: 1000, commissionPct: 47 }), /send payType "commission" too/],
    ['delete_record company_group', () => deleteCompanyGroup(fresh(), { id: 'nope' }), /no company group/],
    ['edit_company_model_rows company_cost_line (unknown id)', () => upsertCompanyCostLine(fresh(), { id: 'nope', create: false, amount: 1 }), /no company cost line/],
    ['edit_company_model_rows company_cost_line (create without amount)', () => upsertCompanyCostLine(fresh(), { id: 'x', create: true, label: 'A' }), /required/],
    ['delete_record company_cost_line', () => deleteCompanyCostLine(fresh(), { id: 'nope' }), /no company cost line/],
    ['edit_company_model_rows company_cost_line (create pctOfSalary over 100)', () => upsertCompanyCostLine(fresh(), { id: 'x', create: true, label: 'A', amount: 101, per: 'pctOfSalary' }), /100 or less/],
    ['edit_company_model_rows company_cost_line (update amount of a pctOfSalary line over 100)', () => upsertCompanyCostLine(fresh(), { id: 'cc3', create: false, amount: 150 }), /100 or less/],
    ['edit_company_model_rows company_cost_line (update per to pctOfSalary on a kr line)', () => upsertCompanyCostLine(fresh(), { id: 'cc2', create: false, per: 'pctOfSalary' }), /100 or less/],
    ['edit_company_model_rows company_group (support made delivery without a rate)', () => {
      const b = fresh();
      upsertCompanyGroup(b, { id: 'hr', create: true, name: 'HR', kind: 'support', count: 1, avgGross: 1 });
      return upsertCompanyGroup(b, { id: 'hr', create: false, kind: 'delivery', billablePct: 50 });
    }, /billablePct and hourlyRate/],
    ['edit_company_model update_model_settings (no fields)', () => updateCompanySettings(fresh(), {}), /no company settings/],
    ['edit_company_model quick_setup (after a hand edit, without confirmReplace)', () => {
      const b = fresh();
      setupCompanyQuick(b, { confirmReplace: true });
      upsertCompanyGroup(b, { id: 'kons', create: false, count: 3 });
      return setupCompanyQuick(b, { answers: { totalFte: 10 } });
    }, /changed by hand.*confirmReplace: true/],
    ['edit_company_model quick_setup (no quick setup, groups differ from the example, without confirmReplace)', () => setupCompanyQuick(fresh(), {}), /changed by hand.*confirmReplace: true/],
    ['edit_company_model calibrate (no accounts stored or given)', () => {
      const b = fresh();
      setupCompanyQuick(b, { uncertain: ['salary'], confirmReplace: true });
      return calibrateCompanyFromAccounts(b, { ctx: companyContext(b) });
    }, /no accounts are stored/],
    ['edit_company_model calibrate (accounts not in NOK)', () => {
      const b = fresh();
      setupCompanyQuick(b, { uncertain: ['salary'], confirmReplace: true });
      return calibrateCompanyFromAccounts(b, { ctx: companyContext(b), accounts: { ...madeUpAccounts(b), currency: 'SEK' } });
    }, /not in NOK/],
    ['edit_company_model calibrate (no solution)', () => {
      const b = fresh();
      setupCompanyQuick(b, { uncertain: ['salary', 'typicalBillablePct'], confirmReplace: true });
      const a = madeUpAccounts(b);
      return calibrateCompanyFromAccounts(b, { ctx: companyContext(b), accounts: { ...a, revenue: a.revenue * 10 } });
    }, /no solution.*Nothing was saved/],
    ['edit_company_model calibrate (hand edited)', () => {
      const b = fresh();
      setupCompanyQuick(b, { uncertain: ['salary'], confirmReplace: true });
      upsertCompanyGroup(b, { id: 'kons', create: false, count: 3 });
      return calibrateCompanyFromAccounts(b, { ctx: companyContext(b), accounts: madeUpAccounts(b) });
    }, /changed by hand/],
    ['edit_company_model update_model_settings (support group as yours)', () => updateCompanySettings(fresh(), { selfGroupId: 'cg3' }), /no delivery group/],
    ['edit_company_model update_model_settings (unknown group as yours)', () => updateCompanySettings(fresh(), { selfGroupId: 'nope' }), /no delivery group/],
  ] as const)('%s throws', (_name, call, msg) => {
    expect(call).toThrow(msg);
  });
});

describe('delete_record kind transaction on a bank-imported row', () => {
  // The documented two-key exception: without the deletedBankIds entry the
  // server's reconcileBankTransactions would re-add the row on the next write.
  function withBankRow() {
    const blob = structuredClone(fullFixture());
    blob.dailyTransactions = [
      ...blob.dailyTransactions,
      { id: 'eb-abc12345-1', date: '2026-06-11', description: 'Card purchase', amount: 300, kind: 'expense' },
    ];
    return blob;
  }

  it('removes the row and records its id in deletedBankIds and its fingerprint in deletedBankTombstones', () => {
    const blob = withBankRow();
    const changes = deleteTransaction(blob, { id: 'eb-abc12345-1' });
    expect(blob.dailyTransactions.some((t) => t.id === 'eb-abc12345-1')).toBe(false);
    expect(blob.deletedBankIds).toEqual(['eb-old-1', 'eb-abc12345-1']);
    expect(blob.deletedBankTombstones?.map((t) => t.id)).toEqual(['eb-old-1', 'eb-abc12345-1']);
    expect(blob.deletedBankTombstones?.[1]).toMatchObject({ date: '2026-06-11', amount: 300, description: 'Card purchase' });
    expect(changes.map((c) => c.field)).toEqual(['dailyTransactions[eb-abc12345-1]', 'deletedBankIds', 'deletedBankTombstones']);
  });

  it('touches only dailyTransactions, deletedBankIds and deletedBankTombstones', () => {
    const after = withBankRow();
    const before = structuredClone(after);
    deleteTransaction(after, { id: 'eb-abc12345-1' });
    expectPreserved(before, after, ['dailyTransactions', 'deletedBankIds', 'deletedBankTombstones']);
    expectJsonStable(after);
  });

  it('does not duplicate an id already in deletedBankIds', () => {
    const blob = withBankRow();
    blob.deletedBankIds = ['eb-abc12345-1'];
    deleteTransaction(blob, { id: 'eb-abc12345-1' });
    expect(blob.deletedBankIds).toEqual(['eb-abc12345-1']);
  });
});

describe('edit_debts debt and the unknown-rate mark', () => {
  const fresh = () => structuredClone(fullFixture());
  it('rateUnknown: false on a debt without the mark reports no change', () => {
    const b = fresh();
    const before = structuredClone(b.debts);
    expect(upsertDebt(b, { id: 'd1', create: false, rateUnknown: false })).toEqual([]);
    expect(b.debts).toEqual(before);
  });
  it('rateUnknown: false next to another field reports only that field', () => {
    const b = fresh();
    const changes = upsertDebt(b, { id: 'd1', create: false, rateUnknown: false, balance: 1000 });
    expect(changes.map((c) => c.field)).toEqual(['debts[d1].balance']);
    const d1 = b.debts?.find((d) => d.id === 'd1');
    expect(d1).toBeDefined();
    expect(d1).not.toHaveProperty('rateUnknown');
  });
  it('rateUnknown: false on a marked debt removes the mark and reports it', () => {
    const b = fresh();
    b.debts = b.debts!.map((d) => (d.id === 'd1' ? { ...d, rateUnknown: true } : d));
    const changes = upsertDebt(b, { id: 'd1', create: false, rateUnknown: false });
    expect(changes).toEqual([expect.objectContaining({ field: 'debts[d1].rateUnknown' })]);
    const d1 = b.debts?.find((d) => d.id === 'd1');
    expect(d1).toBeDefined();
    expect(d1).not.toHaveProperty('rateUnknown');
  });
});

describe('edit_mortgage action update_mortgage and a notified rate', () => {
  const fixture = () => {
    const b = structuredClone(fullFixture());
    b.homeowner = { ...b.homeowner!, rente: 5.5, notifiedRate: 5.7, notifiedRateFrom: '2026-08' };
    return b;
  };
  it('keeps a notice that is not due yet', () => {
    const b = fixture();
    updateCurrentMortgage(b, { rente: 5.2 }, '2026-07');
    expect(b.homeowner).toMatchObject({ rente: 5.2, notifiedRate: 5.7, notifiedRateFrom: '2026-08' });
  });

  it('a rate written after the notice took effect replaces it', () => {
    const b = fixture();
    const changes = updateCurrentMortgage(b, { rente: 5.2 }, '2026-09');
    expect(b.homeowner?.rente).toBe(5.2);
    expect(b.homeowner).not.toHaveProperty('notifiedRate');
    expect(b.homeowner).not.toHaveProperty('notifiedRateFrom');
    // The diff starts from the rate in force (the notified one).
    expect(changes).toContainEqual({ field: 'homeowner.rente', before: 5.7, after: 5.2 });
    // The rate before the notice is a past rate now.
    expect(b.homeowner?.rateHistory).toEqual([{ ratePct: 5.5, until: '2026-07' }]);
  });

  it('renteFrom keeps the old rate for the months before it', () => {
    const b = fixture();
    const changes = updateCurrentMortgage(b, { rente: 5.2, renteFrom: '2026-05' }, '2026-07');
    expect(b.homeowner).toMatchObject({ rente: 5.2, rateHistory: [{ ratePct: 5.5, until: '2026-04' }], notifiedRate: 5.7 });
    expect(changes).toContainEqual({ field: 'homeowner.rateHistory', before: [], after: [{ ratePct: 5.5, until: '2026-04' }] });
  });

  it('rateHistory replaces the whole list, and a due notice is written as the rate', () => {
    const b = fixture();
    const changes = updateCurrentMortgage(b, { rateHistory: [{ ratePct: 5.5, until: '2026-07' }, { ratePct: 4, until: '2025-01' }] }, '2026-09');
    expect(b.homeowner).toMatchObject({ rente: 5.7, rateHistory: [{ ratePct: 4, until: '2025-01' }, { ratePct: 5.5, until: '2026-07' }] });
    expect(changes).toContainEqual({ field: 'homeowner.rente', before: 5.5, after: 5.7 });
    updateCurrentMortgage(b, { rateHistory: [] }, '2026-09');
    expect(b.homeowner?.rateHistory).toEqual([]);
  });

  it('refuses a rate month that is later, alone or with a list, and a past rate that is not past', () => {
    const month = '2026-07';
    for (const [args, message] of [
      [{ renteFrom: '2026-05' }, /needs rente/],
      [{ rente: 5, renteFrom: '2026-08' }, /this month or earlier/],
      [{ rente: 5, renteFrom: '2026-05', rateHistory: [] }, /not both/],
      [{ rateHistory: [{ ratePct: 5, until: month }] }, /before this month/],
    ] as const) {
      const b = fixture();
      const before = structuredClone(b);
      expect(() => updateCurrentMortgage(b, args as Parameters<typeof updateCurrentMortgage>[1], month)).toThrow(message);
      expect(b).toEqual(before);
    }
  });

  it('priorLoanInterest is stored for the year the loan is new, and null clears it', () => {
    const b = fixture();
    b.homeowner = { ...b.homeowner!, startDate: '2020-01' };
    expect(() => updateCurrentMortgage(b, { priorLoanInterest: 30_000 }, '2026-09')).toThrow(/refinancing/);
    // Refinanced in the same home: its start month is this year, also when given in the same call.
    updateCurrentMortgage(b, { startDate: '2026-06', priorLoanInterest: 60_000 }, '2026-09');
    expect(b.homeowner).toMatchObject({ startDate: '2026-06', priorLoanInterest: { year: 2026, amount: 60_000 } });
    b.homeowner = { ...b.homeowner, startDate: '2020-01', priorLoanInterest: undefined };
    b.homeowner = { ...b.homeowner, loanSince: '2026-05' };
    updateCurrentMortgage(b, { priorLoanInterest: 30_000 }, '2026-09');
    expect(b.homeowner?.priorLoanInterest).toEqual({ year: 2026, amount: 30_000 });
    updateCurrentMortgage(b, { priorLoanInterest: null }, '2026-09');
    expect(b.homeowner?.priorLoanInterest).toBeUndefined();
    expect(() => updateCurrentMortgage(b, { priorLoanInterest: 30_000 }, '2027-01')).toThrow(/refinancing/);
  });

  it('a non-rate edit leaves the notice alone', () => {
    const b = fixture();
    updateCurrentMortgage(b, { termingebyr: 70 }, '2026-09');
    expect(b.homeowner).toMatchObject({ rente: 5.5, notifiedRate: 5.7 });
  });
});

describe('fixed expenses: the loan link mirrors the edit dialog', () => {
  const fresh = () => structuredClone(fullFixture());

  it('followsLoan works the amount out from a serial loan, keeps it, and gives way to a fixed amount', () => {
    const blob = fresh();
    blob.fixedExpenses = [];
    blob.debts = [{ id: 's', name: 'Car', type: 'consumer', balance: 12_000, rate: 12, minPayment: 1_120, loanType: 'serial' }, { id: 'a', name: 'B', type: 'other', balance: 1_000, rate: 5, minPayment: 100 }];
    const link = { destinationKind: 'debt', debtId: 's' } as const;
    addFixedExpense(blob, { id: 'e', name: 'Car', ...link, followsLoan: true }, '2026-07');
    expect(blob.fixedExpenses[0]).toMatchObject({ amount: 1_120, followsLoan: true, lastPostedMonth: '2026-07' });
    updateFixedExpense(blob, { id: 'e', name: 'Car loan' }, '2026-07');
    updateFixedExpense(blob, { id: 'e', automationPaused: true }, '2026-07');
    expect(blob.fixedExpenses[0]).toMatchObject({ amount: 1_120, followsLoan: true });
    for (const [args, message] of [
      [{ id: 'e', amount: 900 }, /follows the serial loan/],
      [{ id: 'e', amount: 900, automationPaused: false }, /follows the serial loan/],
    ] as const) expect(() => updateFixedExpense(blob, args, '2026-07')).toThrow(message);
    expect(() => addFixedExpense(blob, { id: 'f', name: 'F', ...link, followsLoan: true }, '2026-07')).toThrow(/already follows/);
    expect(() => addFixedExpense(blob, { id: 'f', name: 'F', amount: 5, ...link, followsLoan: true }, '2026-07')).toThrow(/leave out amount/);
    expect(() => addFixedExpense(blob, { id: 'f', name: 'F', destinationKind: 'debt', debtId: 'a', followsLoan: true }, '2026-07')).toThrow(/serial/);
    expect(() => addFixedExpense(blob, { id: 'f', name: 'F' }, '2026-07')).toThrow(/amount is required/);
    updateFixedExpense(blob, { id: 'e', amount: 900, followsLoan: false }, '2026-07');
    expect(blob.fixedExpenses[0]).toMatchObject({ amount: 900 });
    expect(blob.fixedExpenses[0]).not.toHaveProperty('followsLoan');
  });

  it('rateFrom keeps a debt\'s old rate, rateHistory replaces the list, and neither writes on a refusal', () => {
    const blob = fresh();
    const debt = { id: 's', name: 'Car', type: 'consumer', balance: 12_000, rate: 12, minPayment: 1_120, loanType: 'serial' } as const;
    blob.debts = [debt];
    upsertDebt(blob, { id: 's', create: false, rate: 24, rateFrom: '2026-02' });
    // The principal stays 1 000: 240 interest now.
    expect(blob.debts[0]).toMatchObject({ rate: 24, minPayment: 1_240, rateHistory: [{ ratePct: 12, until: '2026-01' }] });
    upsertDebt(blob, { id: 's', create: false, rateHistory: [{ ratePct: 9, until: '2025-06' }] });
    expect(blob.debts[0].rateHistory).toEqual([{ ratePct: 9, until: '2025-06' }]);
    for (const [args, message] of [
      [{ rateFrom: '2026-02' }, /rateFrom needs rate/],
      [{ rate: 5, rateFrom: '2999-01' }, /this month or earlier/],
      [{ rateHistory: [{ ratePct: 5, until: '2999-01' }] }, /before this month/],
    ] as const) {
      const before = structuredClone(blob);
      expect(() => upsertDebt(blob, { id: 's', create: false, ...args } as Parameters<typeof upsertDebt>[1])).toThrow(message);
      expect(blob).toEqual(before);
    }
  });

  it('a serial debt keeps its principal when only its balance is written', () => {
    const blob = fresh();
    blob.debts = [{ id: 's', name: 'Car', type: 'consumer', balance: 12_000, rate: 12, minPayment: 1_120, loanType: 'serial' }];
    const changes = upsertDebt(blob, { id: 's', create: false, balance: 6_000 });
    expect(blob.debts[0]).toMatchObject({ balance: 6_000, minPayment: 1_060 });
    expect(changes).toContainEqual({ field: 'debts[s].minPayment', before: 1_120, after: 1_060 });
  });

  it('an unchanged link keeps its stamp; a resume restamps to this month', () => {
    const blob = fresh();
    blob.fixedExpenses[0] = { ...blob.fixedExpenses[0], destinationKind: 'mortgage', lastPostedMonth: '2026-04', automationPaused: true };
    updateFixedExpense(blob, { id: 'f1', amount: 14500, mortgagePaymentScope: 'whole' }, JUNE);
    expect(blob.fixedExpenses[0]).toMatchObject({ amount: 14500, lastPostedMonth: '2026-04', automationPaused: true });
    expect('mortgagePaymentScope' in blob.fixedExpenses[0]).toBe(false);
    updateFixedExpense(blob, { id: 'f1', automationPaused: false }, JUNE);
    expect(blob.fixedExpenses[0].lastPostedMonth).toBe(JUNE);
    expect('automationPaused' in blob.fixedExpenses[0]).toBe(false);
  });

  it('a new expense on a loan another expense is behind on records the unpaid months', () => {
    const blob = fresh();
    blob.fixedExpenses[0] = { ...blob.fixedExpenses[0], destinationKind: 'mortgage', lastPostedMonth: '2026-04' };
    blob.assets.coOwners = [{ id: 'c1', name: 'Partner', ownershipPct: 50 }];
    addFixedExpense(blob, { id: 'fx', name: 'Extra', amount: 1000, destinationKind: 'mortgage', mortgagePaymentScope: 'myShare' }, JUNE);
    expect(blob.fixedExpenses.at(-1)).toMatchObject({
      lastPostedMonth: JUNE, mortgagePaymentScope: 'myShare', uncoveredMonths: { '2026-05': 0, '2026-06': 0 },
    });
  });

  it('without co-owners the scope is not offered, so the stored value is kept, as in the dialog', () => {
    const blob = fresh();
    addFixedExpense(blob, { id: 'fx', name: 'Loan', amount: 1000, destinationKind: 'mortgage', mortgagePaymentScope: 'myShare' }, JUNE);
    expect('mortgagePaymentScope' in blob.fixedExpenses.at(-1)!).toBe(false);
    blob.fixedExpenses[0] = { ...blob.fixedExpenses[0], destinationKind: 'mortgage', mortgagePaymentScope: 'myShare' };
    updateFixedExpense(blob, { id: 'f1', mortgagePaymentScope: 'whole' }, JUNE);
    expect(blob.fixedExpenses[0].mortgagePaymentScope).toBe('myShare');
  });

  describe('moving a loan link', () => {
    // f1 pays d1 up to May; f2 on the same debt is behind it (April).
    const onDebt = () => {
      const blob = fresh();
      blob.fixedExpenses[0] = { ...blob.fixedExpenses[0], destinationKind: 'debt', debtId: 'd1', lastPostedMonth: '2026-05' };
      blob.fixedExpenses[1] = { ...blob.fixedExpenses[1], destinationKind: 'debt', debtId: 'd1', lastPostedMonth: '2026-04' };
      return blob;
    };

    it.each([
      ['to the mortgage', { destinationKind: 'mortgage' as const }, { destinationKind: 'mortgage' }],
      ['to another debt', { destinationKind: 'debt' as const, debtId: 'd2' }, { destinationKind: 'debt', debtId: 'd2' }],
      ['to another debt by debtId alone', { debtId: 'd2' }, { destinationKind: 'debt', debtId: 'd2' }],
    ])('%s restamps and leaves its stamp on the old loan', (_, args, link) => {
      const blob = onDebt();
      const before = structuredClone(blob);
      const changes = updateFixedExpense(blob, { id: 'f1', ...args }, JUNE);
      expect(blob.fixedExpenses[0]).toEqual({ id: 'f1', name: 'Mortgage', amount: 14000, type: 'fixed', ...link, lastPostedMonth: JUNE });
      expect(blob.assets.departedPaydowns).toEqual({ 'debt:d1': { lastPostedMonth: '2026-05' } });
      expect(changes.at(-1)?.field).toBe('assets.departedPaydowns');
      expectPreserved(before, blob, ['fixedExpenses', 'assets']);
      expectJsonStable(blob);
    });
  });

  it('clearing the link drops the stamp and keeps it on the loan when another expense is behind', () => {
    const blob = fresh();
    blob.fixedExpenses = blob.fixedExpenses.map((e) => (e.id === 'f1'
      ? { ...e, destinationKind: 'mortgage' as const, lastPostedMonth: '2026-05' }
      : e.id === 'f2' ? { ...e, destinationKind: 'mortgage' as const, lastPostedMonth: '2026-06' } : e));
    const before = structuredClone(blob);
    const changes = updateFixedExpense(blob, { id: 'f2', destinationKind: null }, JUNE);
    expect(blob.fixedExpenses[1]).toEqual({ id: 'f2', name: 'Streaming', amount: 150, type: 'subscription' });
    expect(blob.assets.departedPaydowns).toEqual({ mortgage: { lastPostedMonth: '2026-06' } });
    expect(changes.map((c) => c.field)).toEqual([
      'fixedExpenses[f2].destinationKind', 'fixedExpenses[f2].lastPostedMonth', 'assets.departedPaydowns',
    ]);
    expectPreserved(before, blob, ['fixedExpenses', 'assets']);
    expectJsonStable(blob);
  });

  it('match null or blank clears it', () => {
    const blob = fresh();
    updateFixedExpense(blob, { id: 'f4', match: 'REMA' });
    expect(blob.fixedExpenses[3].match).toBe('REMA');
    updateFixedExpense(blob, { id: 'f4', match: '  ' });
    expect('match' in blob.fixedExpenses[3]).toBe(false);
  });

  it.each([
    ['a debt that does not exist', { destinationKind: 'debt' as const, debtId: 'nope' }, /no debt/],
    ['a debt link without debtId', { destinationKind: 'debt' as const }, /debtId is required/],
    ['debtId without a debt link', { debtId: 'd1' }, /debtId needs/],
    ['a scope on a debt link', { destinationKind: 'debt' as const, debtId: 'd1', mortgagePaymentScope: 'myShare' as const }, /mortgagePaymentScope needs/],
    ['a pause with no link', { automationPaused: true }, /automationPaused needs/],
  ])('rejects %s', (_, args, err) => {
    expect(() => updateFixedExpense(fresh(), { id: 'f1', ...args }, JUNE)).toThrow(err);
  });

  it('rejects the mortgage for a first-time buyer', () => {
    const blob = { ...fresh(), housingMode: 'first_buyer' as const };
    expect(() => addFixedExpense(blob, { id: 'x', name: 'Loan', amount: 1, destinationKind: 'mortgage' }, JUNE)).toThrow(/first_buyer/);
  });
});

describe('transactions: the other account', () => {
  const row = { id: 'x', date: '2026-06-01', description: 'Moved', amount: 1000 };
  it('stores a valid number on a manual row in one form, changes it and clears it', () => {
    const blob = structuredClone(fullFixture());
    addTransaction(blob, { ...row, counterpartyAccountNumber: '1234.56.78903' });
    const stored = () => blob.dailyTransactions.find((t) => t.id === 'x')!;
    expect(stored().counterpartyAccountNumber).toBe('12345678903');
    updateTransaction(blob, { id: 'x', counterpartyAccountNumber: 'NO71 1234 5678 903' });
    expect(stored().counterpartyAccountNumber).toBe('12345678903');
    updateTransaction(blob, { id: 'x', counterpartyAccountNumber: null });
    expect(stored()).not.toHaveProperty('counterpartyAccountNumber');
  });
  it('refuses a number that is not valid, and any number on a bank row', () => {
    const blob = structuredClone(fullFixture());
    expect(() => addTransaction(blob, { ...row, counterpartyAccountNumber: '12345678901' })).toThrow(/counterpartyAccountNumber must be a valid/);
    expect(() => updateTransaction(blob, { id: 't1', counterpartyAccountNumber: 'x' })).toThrow(/must be a valid/);
    blob.dailyTransactions.push({ ...row, id: 'eb-1' });
    expect(() => updateTransaction(blob, { id: 'eb-1', counterpartyAccountNumber: '12345678903' })).toThrow(/only for a manual/);
  });
});

describe('transactions: segment and category clearing', () => {
  const fresh = () => structuredClone(fullFixture());
  it('a oneOff income row is refused', () => {
    expect(() => addTransaction(fresh(), { id: 'x', date: '2026-06-01', description: 'Pay', amount: 1, kind: 'income', segment: 'oneOff' })).toThrow(/oneOff/);
    expect(() => updateTransaction(fresh(), { id: 't1', kind: 'income', segment: 'oneOff' })).toThrow(/oneOff/);
  });
  it('turning a oneOff row into income drops the segment, as the edit modal does', () => {
    const blob = fresh();
    updateTransaction(blob, { id: 't1', segment: 'oneOff' });
    updateTransaction(blob, { id: 't1', kind: 'income' });
    expect('segment' in blob.dailyTransactions[0]).toBe(false);
  });
  it('segment null makes the row ordinary again', () => {
    const blob = fresh();
    updateTransaction(blob, { id: 't1', segment: 'transfer' });
    updateTransaction(blob, { id: 't1', segment: null });
    expect(blob.dailyTransactions[0]).toEqual(fresh().dailyTransactions[0]);
  });
  it('a row can be marked as not a transfer, on money out and money in', () => {
    const blob = fresh();
    updateTransaction(blob, { id: 't1', segment: 'notTransfer' });
    expect(blob.dailyTransactions[0].segment).toBe('notTransfer');
    updateTransaction(blob, { id: 't1', kind: 'income' });
    expect(blob.dailyTransactions[0].segment).toBe('notTransfer');
  });
});

describe('transactions: outlays', () => {
  const fresh = () => structuredClone(fullFixture());
  const withOutlay = () => {
    const blob = fresh();
    updateTransaction(blob, { id: 't2', segment: 'outlay' });
    return blob;
  };
  const row = (b: ExportPayload, id: string) => b.dailyTransactions.find((t) => t.id === id)!;

  it('an income row can be marked as the refund of an outlay', () => {
    const blob = fresh();
    addTransaction(blob, { id: 'r', date: '2026-06-25', description: 'Refusjon', amount: 400, kind: 'income', segment: 'outlay' });
    expect(row(blob, 'r').segment).toBe('outlay');
  });

  it('marks refunded, moves the month on a second mark, and clear opens it again', () => {
    const blob = withOutlay();
    const changes = markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-06' });
    expect(changes.map((c) => c.field)).toEqual(['dailyTransactions[t2].outlayRefund']);
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-07' });
    expect(row(blob, 't2').outlayRefund?.month).toBe('2026-07');
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-07', clear: true });
    expect('outlayRefund' in row(blob, 't2')).toBe(false);
  });

  it('refunds a part, adds the rest later, and settles what the employer refuses', () => {
    const blob = withOutlay();
    const full = row(blob, 't2').amount;
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-06', amount: 100, ref: '7-2026' });
    expect(row(blob, 't2').outlayRefund).toEqual({ month: '2026-06', source: 'manual', ref: '7-2026', amount: 100 });
    expect(() => markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-07', amount: full })).toThrow(/more than the/);
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-07', amount: 50, settle: true, nowKey: '2026-09' });
    expect(row(blob, 't2').outlayRefund).toEqual({
      month: '2026-07', source: 'manual', amount: 50, settled: '2026-09',
      earlier: [{ month: '2026-06', source: 'manual', ref: '7-2026', amount: 100 }],
    });
    expect(() => markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-07', settle: true })).toThrow(/nothing open/);
    // The employer pays the rest after all.
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-08' });
    expect(row(blob, 't2').outlayRefund?.earlier).toHaveLength(2);
    expect(row(blob, 't2').outlayRefund?.amount).toBeUndefined();
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-08', clear: true });
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-08', settle: true });
    expect(row(blob, 't2')).toEqual({ ...row(fresh(), 't2'), outlayOptOut: true });
  });

  it('the same refund sent twice counts once, by its claim number', () => {
    const blob = withOutlay();
    const args = { ids: ['t2'], month: '2026-06', amount: 100, ref: '7-2026' };
    markOutlaysRefunded(blob, args);
    const once = structuredClone(row(blob, 't2'));
    markOutlaysRefunded(blob, args);
    expect(row(blob, 't2')).toEqual(once);
    markOutlaysRefunded(blob, { ...args, amount: 120 });
    expect(row(blob, 't2').outlayRefund).toEqual({ month: '2026-06', source: 'manual', ref: '7-2026', amount: 120 });
  });

  it('a duplicate id is one id', () => {
    const blob = withOutlay();
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-05', amount: 100 });
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-06' });
    const changes = markOutlaysRefunded(blob, { ids: ['t2', 't2'], month: '2026-07' });
    expect(changes).toHaveLength(1);
    expect(row(blob, 't2').outlayRefund).toEqual({ month: '2026-07', source: 'manual', earlier: [{ month: '2026-05', source: 'manual', amount: 100 }] });
  });

  it('refuses an amount under 0.01 and keeps the refund', () => {
    const blob = withOutlay();
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-06' });
    const before = structuredClone(row(blob, 't2'));
    expect(() => markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-06', amount: 0.001 })).toThrow(/at least 0.01/);
    expect(row(blob, 't2')).toEqual(before);
  });

  it('a part marked before the payslip is set is not counted twice, in either order', () => {
    const slip = { month: '2026-06', net: 52_000, reimbursements: [{ ref: '9-2026', amount: 100 }] };
    const outlayBlob = () => {
      const b = withOutlay();
      b.dailyTransactions = b.dailyTransactions.map((t) => (t.id === 't2' ? { ...t, date: '2026-06-01', amount: 200 } : t));
      return b;
    };
    const mark = { ids: ['t2'], month: '2026-06', amount: 100 };
    const want = { month: '2026-06', source: 'manual', ref: '9-2026', amount: 100 };
    const first = outlayBlob();
    markOutlaysRefunded(first, mark);
    expect(setPayslip(first, slip).report.refunds).toEqual({ matched: [], unmatched: [] });
    expect(row(first, 't2').outlayRefund).toEqual(want);
    const second = outlayBlob();
    setPayslip(second, slip);
    markOutlaysRefunded(second, mark);
    expect(row(second, 't2').outlayRefund).toEqual(want);
  });

  it('refuses arguments that do not go together', () => {
    const mark = (args: object) => () => markOutlaysRefunded(withOutlay(), { ids: ['t2'], month: '2026-06', ...args });
    expect(mark({ clear: true, amount: 1 })).toThrow(/clear takes no/);
    expect(mark({ ids: ['t2', 't1'], amount: 1 })).toThrow(/one outlay/);
    expect(mark({ settle: true, ref: '1' })).toThrow(/ref belongs/);
  });

  it('refuses an unknown id or a row that is not an outlay expense', () => {
    expect(() => markOutlaysRefunded(withOutlay(), { ids: ['nope'], month: '2026-06' })).toThrow(/no transaction/);
    expect(() => markOutlaysRefunded(withOutlay(), { ids: ['t1'], month: '2026-06' })).toThrow(/not an outlay/);
    expect(() => markOutlaysRefunded(withOutlay(), { ids: [], month: '2026-06' })).toThrow(/empty/);
  });

  it('setting the row back to ordinary drops the segment and the refunded mark, and opts it out of rules', () => {
    const blob = withOutlay();
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-06' });
    updateTransaction(blob, { id: 't2', segment: null });
    expect(row(blob, 't2')).toEqual({ ...row(fresh(), 't2'), outlayOptOut: true });
    // Made an outlay again, the opt-out goes.
    updateTransaction(blob, { id: 't2', segment: 'outlay' });
    expect('outlayOptOut' in row(blob, 't2')).toBe(false);
  });

  it('edit_transactions action add_rule outlay marks the unmarked rows after the last payday, not earlier or opted-out ones', () => {
    const blob = fresh();
    blob.payday = 25;
    blob.dailyTransactions = [
      { id: 'a', date: '2026-06-26', description: 'Lunsj AS', amount: 400, kind: 'expense' },
      { id: 'b', date: '2026-06-24', description: 'Lunsj AS', amount: 300, kind: 'expense' },
      { id: 'c', date: '2026-07-01', description: 'Lunsj AS', amount: 200, kind: 'expense', outlayOptOut: true },
    ];
    const changes = addRule(blob, { id: 'or', type: 'outlay', match: 'lunsj' }, new Date(2026, 6, 3));
    expect(changes.map((c) => c.field)).toEqual(['outlayRules[or]', 'dailyTransactions[a].segment']);
    expect(blob.dailyTransactions.map((t) => t.segment)).toEqual(['outlay', undefined, undefined]);
  });

  it('an outlay turned into income loses the mark', () => {
    const blob = withOutlay();
    markOutlaysRefunded(blob, { ids: ['t2'], month: '2026-06' });
    updateTransaction(blob, { id: 't2', kind: 'income' });
    expect('segment' in row(blob, 't2')).toBe(false);
    expect('outlayRefund' in row(blob, 't2')).toBe(false);
  });
});

describe('savings transfers mirror the saving dialog', () => {
  const fresh = () => structuredClone(fullFixture());
  const posted = () => {
    const blob = fresh();
    blob.savings = [{ ...blob.savings[0], lastPostedMonth: JUNE, postedAmount: 2000 }];
    return blob;
  };

  it('a change that keeps the destination keeps the stamp and the posted amount', () => {
    const blob = posted();
    updateSavingsTransfer(blob, { id: 's1', name: 'Buffer', amount: 2500 }, JUNE_MONTH);
    expect(blob.savings[0]).toMatchObject({ name: 'Buffer', amount: 2500, lastPostedMonth: JUNE, postedAmount: 2000 });
  });

  it('a new destination restamps and drops the posted amount, so the month is not posted twice', () => {
    const blob = posted();
    blob.savings[0].lastPostedMonth = '2026-05';
    updateSavingsTransfer(blob, { id: 's1', destinationKind: 'savingsAccount', savingsAccountId: 's1' }, JUNE_MONTH);
    expect(blob.savings[0]).toEqual({
      id: 's1', name: 'Emergency fund', amount: 2000, mode: 'amount', destinationKind: 'savingsAccount', savingsAccountId: 's1', lastPostedMonth: JUNE,
    });
  });

  it('moving to another savings account by savingsAccountId alone restamps', () => {
    const blob = posted();
    blob.assets.savingsAccounts = [...blob.assets.savingsAccounts!, { id: 's2', name: 'Other', balance: 0 }];
    blob.savings[0] = { ...blob.savings[0], destinationKind: 'savingsAccount', savingsAccountId: 's1', lastPostedMonth: '2026-05' };
    updateSavingsTransfer(blob, { id: 's1', savingsAccountId: 's2' }, JUNE_MONTH);
    expect(blob.savings[0]).toMatchObject({ savingsAccountId: 's2', lastPostedMonth: JUNE });
    expect('postedAmount' in blob.savings[0]).toBe(false);
  });

  it('a resume with a mode change carries what the row will move, not its paused kroner', () => {
    const blob = fresh();
    blob.savings = [...blob.savings, { id: 'r', name: 'Rest', amount: 111, mode: 'rest', destinationKind: 'portfolio', paused: true }];
    // Target 9 663 less the 2 000 the buffer transfer claims.
    updateSavingsTransfer(blob, { id: 'r', paused: false, mode: 'amount' }, JUNE_MONTH);
    expect(blob.savings[1]).toMatchObject({ mode: 'amount', amount: 7663, lastPostedMonth: JUNE });
  });

  it('resuming from a pause restamps; pausing keeps the stamp', () => {
    const blob = posted();
    blob.savings[0].lastPostedMonth = '2026-03';
    updateSavingsTransfer(blob, { id: 's1', paused: true }, JUNE_MONTH);
    expect(blob.savings[0]).toMatchObject({ paused: true, lastPostedMonth: '2026-03' });
    updateSavingsTransfer(blob, { id: 's1', paused: false }, JUNE_MONTH);
    expect(blob.savings[0].lastPostedMonth).toBe(JUNE);
    expect('paused' in blob.savings[0]).toBe(false);
    expect('postedAmount' in blob.savings[0]).toBe(false);
  });

  it('sets, keeps and clears the account number', () => {
    const blob = fresh();
    updateSavingsTransfer(blob, { id: 's1', accountNumber: 'NO71 1234 5678 903' }, JUNE_MONTH);
    expect(blob.savings[0].accountNumber).toBe('12345678903');
    updateSavingsTransfer(blob, { id: 's1', name: 'Buffer' }, JUNE_MONTH);
    expect(blob.savings[0].accountNumber).toBe('12345678903');
    updateSavingsTransfer(blob, { id: 's1', accountNumber: null }, JUNE_MONTH);
    expect('accountNumber' in blob.savings[0]).toBe(false);
    addSavingsTransfer(blob, { id: 'n', name: 'Ferie', amount: 500, destinationKind: 'portfolio', accountNumber: '1234.56.78903' }, JUNE_MONTH);
    expect(blob.savings.at(-1)?.accountNumber).toBe('12345678903');
    updateSavingsTransfer(blob, { id: 's1', accountNumber: 'SE45 5000 0000 0583 9825 7466' }, JUNE_MONTH);
    expect(blob.savings[0].accountNumber).toBe('SE4550000000058398257466');
    expect(() => updateSavingsTransfer(blob, { id: 's1', accountNumber: '1234.56.78901' }, JUNE_MONTH)).toThrow(/valid Norwegian account number/);
    expect(() => updateSavingsTransfer(blob, { id: 's1', accountNumber: 'NO93 1234 5678 903' }, JUNE_MONTH)).toThrow(/IBAN/);
  });

  it('clears the account number with a new destination, unless a new one is given', () => {
    const blob = fresh();
    updateSavingsTransfer(blob, { id: 's1', accountNumber: '1234.56.78903' }, JUNE_MONTH);
    updateSavingsTransfer(blob, { id: 's1', destinationKind: 'portfolio' }, JUNE_MONTH);
    expect('accountNumber' in blob.savings[0]).toBe(false);
    updateSavingsTransfer(blob, { id: 's1', destinationKind: 'bufferAccount', accountNumber: '9710.05.12347' }, JUNE_MONTH);
    expect(blob.savings[0].accountNumber).toBe('97100512347');
  });

  it('switching to percent without a percent keeps the kroner it moves', () => {
    const blob = fresh();
    updateSavingsTransfer(blob, { id: 's1', mode: 'percent' }, JUNE_MONTH);
    expect(blob.savings[0]).toMatchObject({ mode: 'percent', percent: 5.1746, amount: 2000 });
    updateSavingsTransfer(blob, { id: 's1', mode: 'amount' }, JUNE_MONTH);
    expect(blob.savings[0]).toMatchObject({ mode: 'amount', amount: 2000 });
    expect('percent' in blob.savings[0]).toBe(false);
  });

  it.each([
    ['an unknown savings account', { destinationKind: 'savingsAccount' as const, savingsAccountId: 'nope' }, /no savings account/],
    ['a savings account without its id', { destinationKind: 'savingsAccount' as const }, /savingsAccountId is required/],
    ['an account id on another destination', { destinationKind: 'portfolio' as const, savingsAccountId: 's1' }, /savingsAccountId needs/],
    ['a percent on an amount transfer', { percent: 5 }, /percent is only set/],
    ['mode percent with 0', { mode: 'percent' as const, percent: 0 }, /percent must be above 0/],
    ['a blank name', { name: '  ' }, /name must not be blank/],
    ['no fields', {}, /no savings transfer fields/],
  ])('rejects %s', (_, args, err) => {
    expect(() => updateSavingsTransfer(fresh(), { id: 's1', ...args }, JUNE_MONTH)).toThrow(err);
  });

  it('rejects a used BSU, a buffer builder target below the buffer and a missing id', () => {
    const used = fresh();
    used.assets.bsuUsed = true;
    expect(() => addSavingsTransfer(used, { id: 'x', name: 'B', amount: 1, destinationKind: 'bsu' }, JUNE_MONTH)).toThrow(/BSU is used/);
    expect(() => addSavingsTransfer(fresh(), { id: 'x', name: 'B', amount: 1, destinationKind: 'bufferAccount', bufferTargetAmount: 100000 }, JUNE_MONTH))
      .toThrow(/above the current buffer/);
    expect(() => addSavingsTransfer(fresh(), { id: 'x', name: 'B', amount: 1, destinationKind: 'portfolio', bufferTargetAmount: 900000 }, JUNE_MONTH))
      .toThrow(/bufferTargetAmount needs/);
    expect(() => deleteSavingsTransfer(fresh(), { id: 'nope' })).toThrow(/no savings transfer/);
  });
});

describe('edit_savings action set_month_override mirrors FinanceContext.setSavingsMonthOverride', () => {
  const fresh = () => structuredClone(fullFixture());

  it('a past month is read-only', () => {
    expect(() => setSavingsMonthOverride(fresh(), { month: '2026-05', amount: 0 }, JUNE_MONTH)).toThrow(/recorded month/);
  });

  it('the same value again changes nothing', () => {
    expect(setSavingsMonthOverride(fresh(), { month: '2099-01', amount: 1000 }, JUNE_MONTH)).toEqual([]);
  });

  it('this month: a posted transfer\'s balance is corrected by the difference', () => {
    const blob = fresh();
    blob.savings = [{ ...blob.savings[0], lastPostedMonth: JUNE, postedAmount: 2000 }];
    const before = structuredClone(blob);
    const changes = setSavingsMonthOverride(blob, { month: JUNE, amount: 500 }, JUNE_MONTH);
    expect(blob.savingsMonthOverrides?.[JUNE]).toBe(500);
    expect(blob.assets.bufferAccount).toBe(118500);
    expect(blob.savings[0].postedAmount).toBe(500);
    expect(changes.map((c) => c.field)).toEqual(['savingsMonthOverrides.2026-06', 'assets.bufferAccount', 'savings[s1].postedAmount']);
    expectPreserved(before, blob, ['savingsMonthOverrides', 'assets', 'savings']);
    // Clearing it puts the money back.
    setSavingsMonthOverride(blob, { month: JUNE, amount: null }, JUNE_MONTH);
    expect(blob.assets.bufferAccount).toBe(120000);
    expect(blob.savings[0].postedAmount).toBe(2000);
  });

  it('this month: a portfolio correction marks the gain for review, as a posting does', () => {
    const blob = fresh();
    blob.savings = [{ ...blob.savings[0], destinationKind: 'portfolio', lastPostedMonth: JUNE, postedAmount: 2000 }];
    setSavingsMonthOverride(blob, { month: JUNE, amount: 0 }, JUNE_MONTH);
    expect(blob.assets).toMatchObject({ portfolio: 498000, gainReviewMonth: JUNE, gainReviewAmount: -2000 });
  });

  it('this month: a savings-account transfer corrects that account only', () => {
    const blob = fresh();
    blob.assets.savingsAccounts = [...blob.assets.savingsAccounts!, { id: 's2', name: 'Other', balance: 1000 }];
    blob.savings = [{ ...blob.savings[0], destinationKind: 'savingsAccount', savingsAccountId: 's1', lastPostedMonth: JUNE, postedAmount: 2000 }];
    setSavingsMonthOverride(blob, { month: JUNE, amount: 500 }, JUNE_MONTH);
    expect(blob.assets.savingsAccounts).toEqual([
      { id: 's1', name: 'Rainy day', balance: 78500 },
      { id: 's2', name: 'Other', balance: 1000 },
    ]);
    expect(blob.assets.bufferAccount).toBe(120000);
    expect(blob.savings[0].postedAmount).toBe(500);
  });

  it('this month: a BSU correction moves the balance and the tracked deposit total', () => {
    const blob = fresh();
    blob.assets.bsuTotalDeposited = 25000;
    blob.savings = [{ ...blob.savings[0], destinationKind: 'bsu', lastPostedMonth: JUNE, postedAmount: 2000 }];
    setSavingsMonthOverride(blob, { month: JUNE, amount: 0 }, JUNE_MONTH);
    expect(blob.assets).toMatchObject({ bsu: 28000, bsuTotalDeposited: 23000 });
  });

  it('this month: a paused transfer is skipped, even when it posted', () => {
    const blob = fresh();
    blob.savings = [{ ...blob.savings[0], paused: true, lastPostedMonth: JUNE, postedAmount: 2000 }];
    const before = structuredClone(blob);
    setSavingsMonthOverride(blob, { month: JUNE, amount: 0 }, JUNE_MONTH);
    expectPreserved(before, blob, ['savingsMonthOverrides']);
  });

  it('this month: nothing posted yet means no balance moves', () => {
    const blob = fresh();
    const before = structuredClone(blob);
    setSavingsMonthOverride(blob, { month: JUNE, amount: 0 }, JUNE_MONTH);
    expectPreserved(before, blob, ['savingsMonthOverrides']);
  });
});

describe('savings allocations mirror the allocation panel', () => {
  const fresh = () => structuredClone(fullFixture());

  // Fixture sizing: base 60 000 - 21 350 = 38 650, target 25 % = 9 663.
  it('switching to amount without an amount pins the row\'s current kroner', () => {
    const blob = fresh();
    blob.savingsAllocations = [blob.savingsAllocations![0], { ...blob.savingsAllocations![1], mode: 'rest' }];
    // a1 takes 60 % = 5 798 kr; the rest row a2 takes the other 3 865 kr.
    updateSavingsAllocation(blob, { id: 'a2', mode: 'amount' }, JUNE_MONTH);
    expect(blob.savingsAllocations[1]).toEqual({ id: 'a2', percent: 40, mode: 'amount', amount: 3865, destinationKind: 'savingsAccount', savingsAccountId: 's1' });
  });

  it('switching amount to percent converts the kroner, not a stale stored percent', () => {
    const blob = fresh();
    blob.savingsAllocations = [{ id: 'a1', percent: 0, mode: 'amount', amount: 3000, destinationKind: 'portfolio' }, blob.savingsAllocations![1]];
    // 3 000 of the 9 663 pool it rejoins = 31 %.
    updateSavingsAllocation(blob, { id: 'a1', mode: 'percent' }, JUNE_MONTH);
    expect(blob.savingsAllocations[0]).toEqual({ id: 'a1', percent: 31, mode: 'percent', destinationKind: 'portfolio' });
  });

  it('a given amount or percent wins over the carried figure', () => {
    const blob = fresh();
    updateSavingsAllocation(blob, { id: 'a1', mode: 'amount', amount: 1234 }, JUNE_MONTH);
    expect(blob.savingsAllocations![0]).toMatchObject({ mode: 'amount', amount: 1234 });
    updateSavingsAllocation(blob, { id: 'a1', mode: 'percent', percent: 45 }, JUNE_MONTH);
    expect(blob.savingsAllocations![0]).toEqual({ id: 'a1', percent: 45, mode: 'percent', destinationKind: 'portfolio' });
  });

  it('a row that is not counted only changes its mode', () => {
    const blob = fresh();
    blob.savingsAllocations = [{ id: 'a9', percent: 10, mode: 'amount', amount: 500, destinationKind: 'debt', debtId: 'd2' }];
    updateSavingsAllocation(blob, { id: 'a9', mode: 'percent' }, JUNE_MONTH);
    expect(blob.savingsAllocations[0]).toEqual({ id: 'a9', percent: 10, mode: 'percent', amount: 500, destinationKind: 'debt', debtId: 'd2' });
  });

  it('a row whose savings account is gone takes nothing, so switching it pins no kroner', () => {
    const blob = fresh();
    blob.assets.savingsAccounts = [];
    blob.savingsAllocations = [blob.savingsAllocations![0], { ...blob.savingsAllocations![1], percent: 7, mode: 'rest' }];
    // Counted, the rest row would take 3 865 kr and switch to 40 %.
    updateSavingsAllocation(blob, { id: 'a2', mode: 'percent' }, JUNE_MONTH);
    expect(blob.savingsAllocations[1]).toEqual({ id: 'a2', percent: 7, mode: 'percent', destinationKind: 'savingsAccount', savingsAccountId: 's1' });
  });

  it('leaving mode amount drops the kroner and keeps the stored percent', () => {
    const blob = fresh();
    updateSavingsAllocation(blob, { id: 'a1', mode: 'amount', amount: 3000 }, JUNE_MONTH);
    expect(blob.savingsAllocations![0]).toEqual({ id: 'a1', percent: 60, mode: 'amount', amount: 3000, destinationKind: 'portfolio' });
    updateSavingsAllocation(blob, { id: 'a1', mode: 'rest' }, JUNE_MONTH);
    expect(blob.savingsAllocations![0]).toEqual({ id: 'a1', percent: 60, mode: 'rest', destinationKind: 'portfolio' });
  });

  it.each([
    ['a revolving debt', { destinationKind: 'debt' as const, debtId: 'd2' }, /revolving/],
    ['an unknown account', { destinationKind: 'savingsAccount' as const, savingsAccountId: 'nope' }, /no savings account/],
    ['a percent on a rest row', { mode: 'rest' as const, percent: 5 }, /rest/],
    ['no fields', {}, /no savings allocation fields/],
    ['an unknown id', { id: 'nope', percent: 5 }, /no savings allocation/],
  ])('rejects %s', (_, args, err) => {
    expect(() => updateSavingsAllocation(fresh(), { id: 'a1', ...args }, JUNE_MONTH)).toThrow(err);
  });

  it('a row that already points at a revolving debt keeps it on other edits', () => {
    const blob = fresh();
    blob.savingsAllocations = [{ id: 'a9', percent: 10, destinationKind: 'debt', debtId: 'd2' }];
    updateSavingsAllocation(blob, { id: 'a9', percent: 20 }, JUNE_MONTH);
    expect(blob.savingsAllocations[0]).toEqual({ id: 'a9', percent: 20, destinationKind: 'debt', debtId: 'd2' });
  });

  it('rejects the mortgage for a first-time buyer', () => {
    const blob = { ...fresh(), housingMode: 'first_buyer' as const };
    expect(() => addSavingsAllocation(blob, { id: 'x', destinationKind: 'mortgage' })).toThrow(/first_buyer/);
  });
});

describe('delete_record kind fixed_expense on a paydown expense', () => {
  // 'f1' last paid May with a catch-up still to come; 'f2' paid June.
  function withPaydowns() {
    const blob = structuredClone(fullFixture());
    blob.fixedExpenses = blob.fixedExpenses.map((e) => (e.id === 'f1'
      ? { ...e, destinationKind: 'mortgage' as const, lastPostedMonth: '2026-05' }
      : e.id === 'f2' ? { ...e, destinationKind: 'mortgage' as const, lastPostedMonth: '2026-06', uncoveredMonths: { '2026-06': 100 } } : e));
    return blob;
  }

  it('keeps its stamp on the loan, so the months it paid are not charged again', () => {
    const blob = withPaydowns();
    const changes = deleteFixedExpense(blob, { id: 'f2' });
    expect(blob.assets.departedPaydowns).toEqual({ mortgage: { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-06': 100 } } });
    expect(changes.map((c) => c.field)).toEqual(['fixedExpenses[f2]', 'assets.departedPaydowns']);
  });

  it("records a plan paydown's stamp as extra principal, with what it moved", () => {
    const blob = withPaydowns();
    blob.housingMode = 'homeowner';
    blob.savingsAllocations = [{ id: 'row', percent: 10, destinationKind: 'mortgage' }];
    blob.fixedExpenses = blob.fixedExpenses.map((e) => (e.id === 'f2' ? { ...e, allocationId: 'row' } : e));
    deleteFixedExpense(blob, { id: 'f2' });
    const amount = fullFixture().fixedExpenses.find((e) => e.id === 'f2')!.amount;
    expect(blob.assets.departedPaydowns).toEqual({ mortgage: {
      lastPostedMonth: '2026-06', uncoveredMonths: { '2026-06': 100 }, extraPrincipal: true,
    } });
    // f2 moved nothing free of interest; f3 did, and May is before f1 (behind since May) needs it.
    blob.fixedExpenses.push({ ...fullFixture().fixedExpenses.find((e) => e.id === 'f2')!, id: 'f3', destinationKind: 'mortgage',
      lastPostedMonth: '2026-07', allocationId: 'row', moved: { '2026-05': amount, '2026-06': amount, '2026-07': amount } });
    delete blob.assets.departedPaydowns;
    deleteFixedExpense(blob, { id: 'f3' });
    expect(blob.assets.departedPaydowns).toEqual({ mortgage: {
      lastPostedMonth: '2026-07', extraPrincipal: true, moved: { '2026-06': amount, '2026-07': amount },
    } });
  });

  it('touches only fixedExpenses and assets, and only departedPaydowns within assets', () => {
    const after = withPaydowns();
    const before = structuredClone(after);
    deleteFixedExpense(after, { id: 'f2' });
    expectPreserved(before, after, ['fixedExpenses', 'assets']);
    const { departedPaydowns: _d, ...rest } = after.assets;
    expect(rest).toEqual(before.assets);
    expectJsonStable(after);
  });

  it('records nothing when no other expense on the loan is behind it', () => {
    const blob = withPaydowns();
    deleteFixedExpense(blob, { id: 'f1' });
    expect(blob.assets.departedPaydowns).toBeUndefined();
    expect('departedPaydowns' in blob.assets).toBe(false);
  });
});

describe('company model writes store a sanitized model', () => {
  const ctx = companyContext(fullFixture(), '2026-06');

  it('the fixture model is already sanitized, so a write changes only what it names', () => {
    expect(sanitizeCompanyModel(fullFixture().companyModel)).toEqual(fullFixture().companyModel);
  });

  it('repairs a broken stored model while writing', () => {
    const blob = structuredClone(fullFixture());
    (blob as unknown as { companyModel: unknown }).companyModel = {
      ...blob.companyModel, hours: { sickPct: 'x', internalPct: 500 }, levers: { ratePct: 99 },
    };
    upsertCompanyCostLine(blob, { id: 'cc1', create: false, amount: 1 });
    expect(blob.companyModel).toEqual(sanitizeCompanyModel(blob.companyModel));
    expect(blob.companyModel?.hours).toEqual({ sickPct: 4, internalPct: 100, holidayDays: 25 });
    expect(blob.companyModel?.levers.ratePct).toBe(LEVER_RANGES.ratePct.max);
  });

  it('writes the default model plus the change when none is stored, and reports the whole model', () => {
    const blob = structuredClone(fullFixture());
    delete blob.companyModel;
    const changes = updateCompanySettings(blob, { mode: 'advanced' });
    expect(blob.companyModel).toEqual({ ...DEFAULT_COMPANY_MODEL, mode: 'advanced' });
    expect(changes).toEqual([{ field: 'companyModel', before: null, after: blob.companyModel }]);
  });

  it('applyLevers keeps every result the same, also with your own share and rate', () => {
    const blob = structuredClone(fullFixture());
    blob.companyModel = { ...blob.companyModel!, self: { billablePct: 90, hourlyRate: 1400 } };
    const before = calcCompany(blob.companyModel, ctx);
    const yBefore = youEconomics(blob.companyModel, ctx, before);
    updateCompanySettings(blob, { applyLevers: true });
    const after = calcCompany(blob.companyModel, ctx);
    const yAfter = youEconomics(blob.companyModel, ctx, after);
    expect(after.ebit).toBeCloseTo(before.ebit, 6);
    expect(after.you.realCost).toBeCloseTo(before.you.realCost, 6);
    expect(after.revenue).toBeCloseTo(before.revenue, 6);
    expect(after.you.billableHours).toBeCloseTo(before.you.billableHours, 6);
    expect(after.you.listRate).toBeCloseTo(before.you.listRate, 6);
    expect(yAfter.keep).toBeCloseTo(yBefore.keep, 4);
  });

  it('self: given fields change, null clears, bounds hold, and the change list says so', () => {
    const blob = structuredClone(fullFixture());
    const set = updateCompanySettings(blob, { self: { billablePct: 92 } });
    expect(blob.companyModel?.self).toEqual({ billablePct: 92 });
    expect(set).toEqual([{ field: 'companyModel.self.billablePct', before: null, after: 92 }]);
    updateCompanySettings(blob, { self: { hourlyRate: 1600 } });
    expect(blob.companyModel?.self).toEqual({ billablePct: 92, hourlyRate: 1600 });
    updateCompanySettings(blob, { self: { billablePct: 140 } });
    expect(blob.companyModel?.self?.billablePct).toBe(100);
    const cleared = updateCompanySettings(blob, { self: null });
    expect(blob.companyModel).not.toHaveProperty('self');
    expect(cleared).toContainEqual({ field: 'companyModel.self.hourlyRate', before: 1600, after: null });
  });

  it('given levers are applied after they are set and clamped', () => {
    const blob = structuredClone(fullFixture());
    updateCompanySettings(blob, { levers: { ratePct: 50 }, applyLevers: true });
    expect(blob.companyModel?.groups.find((g) => g.id === 'cg1')?.hourlyRate).toBeCloseTo(1250 * (1 + LEVER_RANGES.ratePct.max / 100), 6);
    expect(blob.companyModel?.levers).toEqual(NEUTRAL_LEVERS);
  });

  describe('quick setup', () => {
    const withQuick = () => {
      const blob = structuredClone(fullFixture());
      blob.companyModel = buildModelFromAnswers(QUICK_DEFAULTS, blob.companyModel!);
      return blob;
    };

    it.each([
      ['edit_company_model_rows company_group', (b: ExportPayload) => upsertCompanyGroup(b, { id: 'kons', create: false, count: 30 })],
      ['delete_record company_group', (b: ExportPayload) => deleteCompanyGroup(b, { id: 'benk' })],
      ['edit_company_model_rows company_cost_line', (b: ExportPayload) => upsertCompanyCostLine(b, { id: 'office', create: false, amount: 1 })],
      ['delete_record company_cost_line', (b: ExportPayload) => deleteCompanyCostLine(b, { id: 'it' })],
      ['edit_company_model update_model_settings applyLevers', (b: ExportPayload) => updateCompanySettings(b, { levers: { ratePct: 5 }, applyLevers: true })],
    ])('%s marks the quick setup as hand-edited, and the change list says so', (_name, write) => {
      const blob = withQuick();
      const changes = write(blob);
      expect(blob.companyModel?.quick?.edited).toBe(true);
      expect(changes).toContainEqual({ field: 'companyModel.quick.edited', before: false, after: true });
    });

    it('a selfGroupId change marks the quick setup as hand-edited', () => {
      const blob = withQuick();
      upsertCompanyGroup(blob, { id: 'tl', create: true, name: 'Team leads', kind: 'delivery', count: 0, avgGross: 1, billablePct: 50, hourlyRate: 1 });
      blob.companyModel = { ...blob.companyModel!, quick: { ...blob.companyModel!.quick!, edited: false } };
      updateCompanySettings(blob, { selfGroupId: 'tl' });
      expect(blob.companyModel?.quick?.edited).toBe(true);
    });

    it('an upsert that changes nothing, or applyLevers with the levers at 0, keeps edited false', () => {
      const blob = withQuick();
      const count = blob.companyModel!.groups[0].count;
      upsertCompanyGroup(blob, { id: 'kons', create: false, count });
      upsertCompanyCostLine(blob, { id: 'it', create: false, amount: blob.companyModel!.costs.find((c) => c.id === 'it')!.amount });
      updateCompanySettings(blob, { applyLevers: true });
      expect(blob.companyModel?.quick?.edited).toBe(false);
    });

    it('a settings change that does not touch groups or costs keeps edited false', () => {
      const blob = withQuick();
      updateCompanySettings(blob, { hours: { sickPct: 5 } });
      expect(blob.companyModel?.quick?.edited).toBe(false);
    });

    it('edit_company_model quick_setup replaces hand edits only with confirmReplace, and keeps omitted answers and flags', () => {
      const blob = withQuick();
      setupCompanyQuick(blob, { uncertain: ['rateAverage'], dontKnow: ['office'], confirmReplace: false });
      upsertCompanyGroup(blob, { id: 'kons', create: false, count: 30 });
      expect(blob.companyModel?.quick?.edited).toBe(true);
      const snap = structuredClone(blob);
      expect(() => setupCompanyQuick(blob, { answers: { onBench: 4 }, confirmReplace: false })).toThrow(/confirmReplace/);
      expect(blob).toEqual(snap);
      const changes = setupCompanyQuick(blob, { answers: { onBench: 4, desks: 40 }, confirmReplace: true });
      const q = blob.companyModel!.quick!;
      expect(q.edited).toBe(false);
      expect(q.answers).toMatchObject({ onBench: 4, desks: 40, totalFte: QUICK_DEFAULTS.totalFte });
      expect(q.uncertain).toEqual(['rateAverage']);
      // A typed office answer is no longer "vet ikke".
      expect(q.dontKnow).toEqual([]);
      expect(blob.companyModel!.groups.find((g) => g.id === 'kons')?.count).toBe(QUICK_DEFAULTS.totalFte - QUICK_DEFAULTS.nonBilling - 4);
      expect(changes).toContainEqual({ field: 'companyModel.quick.edited', before: true, after: false });
    });

    it('edit_company_model quick_setup takes your rate from the billing settings on a first setup', () => {
      const blob = structuredClone(fullFixture());
      blob.billingConfig = { ...blob.billingConfig!, billedHourly: 1725 };
      setupCompanyQuick(blob, { confirmReplace: true });
      expect(blob.companyModel?.quick?.answers.rateYou).toBe(1725);
      expect(blob.companyModel?.self?.hourlyRate).toBe(1725);
    });

    it('edit_company_model quick_setup needs no confirmReplace on the untouched example model', () => {
      const { companyModel: _omit, ...rest } = structuredClone(fullFixture());
      const blob = rest as ExportPayload;
      expect(() => setupCompanyQuick(blob, {})).not.toThrow();
      expect(blob.companyModel?.quick?.edited).toBe(false);
      const b2 = structuredClone(fullFixture());
      b2.companyModel = structuredClone(DEFAULT_COMPANY_MODEL);
      expect(() => setupCompanyQuick(b2, {})).not.toThrow();
    });

    it('a real change to self or the bonus pool marks the quick setup as hand-edited; the same value does not', () => {
      const same = withQuick();
      updateCompanySettings(same, { bonus: { poolPct: same.companyModel!.bonus.poolPct }, self: { billablePct: same.companyModel!.self!.billablePct } });
      expect(same.companyModel?.quick?.edited).toBe(false);
      const pool = withQuick();
      expect(updateCompanySettings(pool, { bonus: { poolPct: 20 } })).toContainEqual({ field: 'companyModel.quick.edited', before: false, after: true });
      const self = withQuick();
      updateCompanySettings(self, { self: { hourlyRate: 1999 } });
      expect(self.companyModel?.quick?.edited).toBe(true);
      const cleared = withQuick();
      updateCompanySettings(cleared, { self: null });
      expect(cleared.companyModel?.quick?.edited).toBe(true);
    });

    it('companyChanges lists quick and self changes', () => {
      const plain = sanitizeCompanyModel(fullFixture().companyModel);
      const built = buildModelFromAnswers(QUICK_DEFAULTS, plain, { uncertain: ['salary'] });
      // No quick setup before: one change with the whole setup.
      expect(companyChanges(plain, built)).toContainEqual({ field: 'companyModel.quick', before: null, after: built.quick });
      expect(companyChanges(plain, built)).toContainEqual({ field: 'companyModel.self.billablePct', before: null, after: QUICK_DEFAULTS.ownBillablePct });
      const next = buildModelFromAnswers({ ...QUICK_DEFAULTS, totalFte: 60 }, built, { dontKnow: ['office'] });
      const changes = companyChanges(built, next);
      expect(changes).toContainEqual({ field: 'companyModel.quick.answers.totalFte', before: 50, after: 60 });
      expect(changes).toContainEqual({ field: 'companyModel.quick.uncertain', before: ['salary'], after: [] });
      expect(changes).toContainEqual({ field: 'companyModel.quick.dontKnow', before: [], after: ['office'] });
      // A write on a model without a quick setup says nothing about it.
      const blob = structuredClone(fullFixture());
      expect(upsertCompanyGroup(blob, { id: 'cg2', create: false, count: 4 }).some((c) => c.field.startsWith('companyModel.quick'))).toBe(false);
    });
  });
});

describe('renameBankAccount', () => {
  it('renames a named account, trims the name, and touches only accountLabels', () => {
    const { before, after, changes } = applyOn((b) => renameBankAccount(b, { key: '1234.56.78901', name: '  Brukskonto  ' }));
    expect(after.accountLabels).toEqual({ '1234.56.78901': 'Brukskonto' });
    expect(changes).toEqual([{ field: 'accountLabels[1234.56.78901]', before: 'Everyday account', after: 'Brukskonto' }]);
    expectPreserved(before, after, ['accountLabels']);
    expectValidShape(after);
    expectJsonStable(after);
  });

  it('names an account seen on a transaction or in the connected banks', () => {
    const fromTx = applyOn((b) => {
      b.dailyTransactions = [...b.dailyTransactions, { id: 'eb-x', date: '2026-06-01', description: 'Shop', amount: 10, kind: 'expense', account: 'aaaa1111:acc' }];
      return renameBankAccount(b, { key: 'aaaa1111:acc', name: 'Felles' });
    });
    expect(fromTx.after.accountLabels?.['aaaa1111:acc']).toBe('Felles');
    const fromStatus = applyOn((b) => renameBankAccount(b, { key: 'bbbb2222:acc', name: 'Sparing', knownKeys: ['bbbb2222:acc'] }));
    expect(fromStatus.after.accountLabels?.['bbbb2222:acc']).toBe('Sparing');
  });

  it('an empty name removes the label, as in the app', () => {
    const { after, changes } = applyOn((b) => renameBankAccount(b, { key: '1234.56.78901', name: '   ' }));
    expect(after.accountLabels).toEqual({});
    expect(changes).toEqual([{ field: 'accountLabels[1234.56.78901]', before: 'Everyday account', after: null }]);
  });

  it('refuses an unknown key and changes nothing', () => {
    const blob = structuredClone(fullFixture());
    expect(() => renameBankAccount(blob, { key: 'nope', name: 'X' })).toThrow(/no bank account/);
    expect(blob).toEqual(fullFixture());
  });

  it('the same name again is no change', () => {
    const { before, after, changes } = applyOn((b) => renameBankAccount(b, { key: '1234.56.78901', name: 'Everyday account' }));
    expect(changes).toEqual([]);
    expect(after).toEqual(before);
  });
});

describe('salary page writes mirror the app', () => {
  const fresh = () => structuredClone(fullFixture());

  it('edit_income create job only ends current jobs that started before the new one', () => {
    const b = fresh();
    b.jobs!.push({ id: 'jp', startDate: '2018-01', endDate: '2019-12', employer: 'Old', role: '', contractedHoursPerWeek: 37.5 });
    b.jobs!.push({ id: 'jl', startDate: '2027-01', endDate: null, employer: 'Later', role: '', contractedHoursPerWeek: 37.5 });
    addJob(b, { id: 'j2', employer: 'Beta', startDate: '2026-09' });
    expect(b.jobs!.map((j) => [j.id, j.endDate])).toEqual([['j1', '2026-08'], ['jp', '2019-12'], ['jl', null], ['j2', null]]);
  });

  it('edit_income create job with an end date ends no other job', () => {
    const b = fresh();
    addJob(b, { id: 'j2', employer: 'Beta', startDate: '2024-01', endDate: '2024-06' });
    expect(b.jobs![0].endDate).toBeNull();
  });

  it('a balance given counts as confirmed this month, also when it is the same; a rate does not', () => {
    const b = fullFixture();
    const otpBalance = b.pension!.otpBalance;
    updatePension(b, { otpEmployerPct: 6 }, JUNE);
    expect(b.touched?.['pension.otpBalance']).toBeUndefined();
    expect(updatePension(b, { otpBalance }, JUNE)).toEqual([{ field: 'touched.pension.otpBalance', before: null, after: JUNE }]);
    expect(updatePension(b, { otpBalance }, JUNE)).toEqual([]);
  });

  it('edit_pension stores the on-call and last-year settings, and only a real change', () => {
    const b = fresh();
    const { pension: _p, ...rest } = structuredClone(b);
    expect(updatePension(b, { otpIncludesOnCall: true, otpUsesLastYearPay: false }, JUNE)).toEqual([]);
    const changes = updatePension(b, { otpIncludesOnCall: false, otpUsesLastYearPay: true }, JUNE);
    expect(changes.map((c) => c.field).sort()).toEqual(['pension.otpIncludesOnCall', 'pension.otpUsesLastYearPay']);
    expect(b.pension).toMatchObject({ otpIncludesOnCall: false, otpUsesLastYearPay: true });
    const { pension: _q, ...after } = b;
    expect(after).toEqual(rest);
  });

  it('delete_record kind job clears an OTP scheme linked to the job, as removeJob does', () => {
    const b = fresh();
    b.pension = { ...b.pension!, otpJobId: 'j1' };
    const changes = deleteJob(b, { id: 'j1' }, JUNE);
    expect(b.pension.otpJobId).toBeUndefined();
    expect(changes.map((c) => c.field)).toContain('pension.otpJobId');
  });

  it('delete and update of a bonus or overtime row make an older per-year OTP record per row first, as the app does', () => {
    const stamped = (b: ExportPayload) => {
      b.pension = {
        ...b.pension!, otpAutoPost: true, otpIncludesBonuses: true, otpIncludesOvertime: true,
        otpLastPostedMonth: JUNE, otpBonusPostedByYear: { '2026': 1_750 },
      };
    };
    // b1 (30 000) and ot1 (5 000) posted 1 750 of OTP between them.
    const perRow = {
      'bonus:b1': { kind: 'bonus', type: 'annual', date: '2026-03-15', jobId: 'j1', pay: 30_000, otp: 1_500 },
      'overtime:ot1': { kind: 'overtime', date: '2026-06-01', jobId: 'j1', pay: 5_000, otp: 250 },
    };
    const fields = ['pension.otpBonusPosted', 'pension.otpBonusPostedByYear'];
    for (const [name, mutate, field] of [
      ['delete_record kind bonus', (b: ExportPayload) => deleteBonus(b, { id: 'b1' }, JUNE), 'bonuses[b1]'],
      ['delete_record kind overtime', (b: ExportPayload) => deleteOvertime(b, { id: 'ot1' }, JUNE), 'overtime[ot1]'],
      ['edit_income update bonus', (b: ExportPayload) => updateBonus(b, { id: 'b1', amount: 10_000 }, JUNE), 'bonuses[b1].amount'],
      ['edit_income update overtime', (b: ExportPayload) => updateOvertime(b, { id: 'ot1', amount: 1_000 }, JUNE), 'overtime[ot1].amount'],
      ['delete_record kind job', (b: ExportPayload) => deleteJob(b, { id: 'j1' }, JUNE), 'jobs[j1]'],
    ] as const) {
      const b = fresh();
      stamped(b);
      const changes = mutate(b).map((c) => c.field);
      expect(changes, name).toEqual(expect.arrayContaining([field, ...fields]));
      expect(b.pension!.otpBonusPosted, name).toEqual(perRow);
      expect(b.pension!.otpBonusPostedByYear, name).toBeUndefined();
    }
    // A per-row record, or no stamp, is left as it is.
    const kept = fresh();
    stamped(kept);
    deleteBonus(kept, { id: 'b1' }, JUNE);
    expect(updateOvertime(kept, { id: 'ot1', amount: 1_000 }, JUNE).map((c) => c.field)).toEqual(['overtime[ot1].amount']);
    expect(deleteBonus(fresh(), { id: 'b1' }, JUNE).map((c) => c.field)).toEqual(['bonuses[b1]']);
  });

  it("delete_record kind job keeps another job's rows and unassigned rows", () => {
    const b = fresh();
    addJob(b, { id: 'j2', employer: 'Beta', startDate: '2024-01', endDate: '2024-06' });
    b.salaries!.push({ id: 'sal2', jobId: 'j2', effectiveDate: '2024-01', grossAnnual: 600000, changeType: 'initial' });
    b.bonuses!.push({ id: 'b2', date: '2024-03-15', amount: 1000, type: 'annual', jobId: 'j2' }, { id: 'b3', date: '2024-04-15', amount: 2000, type: 'annual' });
    b.overtime!.push({ id: 'ot2', date: '2024-02-01', hours: 1, amount: 500, jobId: 'j2' }, { id: 'ot3', date: '2024-03-01', hours: 2, amount: 900 });
    b.hoursSnapshots!.push({ id: 'hs2', periodMonth: '2024-02', actualHoursPerWeek: 38, jobId: 'j2' }, { id: 'hs3', periodMonth: '2024-03', actualHoursPerWeek: 39 });
    deleteJob(b, { id: 'j1' }, JUNE);
    expect(b.jobs!.map((j) => j.id)).toEqual(['j2']);
    expect(b.salaries!.map((r) => r.id)).toEqual(['sal2']);
    expect(b.bonuses!.map((r) => r.id)).toEqual(['b2', 'b3']);
    expect(b.overtime!.map((r) => r.id)).toEqual(['ot2', 'ot3']);
    expect(b.hoursSnapshots!.map((r) => r.id)).toEqual(['hs2', 'hs3']);
  });

  it('edit_income update bonus with notes "" removes the notes', () => {
    const b = fresh();
    updateBonus(b, { id: 'b1', notes: 'kept' });
    updateBonus(b, { id: 'b1', notes: '' });
    expect('notes' in b.bonuses![0]).toBe(false);
  });

  it('edit_income update job edits an imported current job stored without null', () => {
    const b = fresh();
    for (const end of [undefined, ''] as const) {
      (b.jobs![0] as { endDate?: string | null }).endDate = end;
      updateJob(b, { id: 'j1', role: 'Lead' });
      expect(b.jobs![0].role).toBe('Lead');
    }
  });

  it('edit_income update job can make an ended job current again', () => {
    const b = fresh();
    updateJob(b, { id: 'j1', endDate: '2025-12' });
    updateJob(b, { id: 'j1', endDate: null });
    expect(b.jobs![0].endDate).toBeNull();
  });

  it('assigning an unassigned row sets its jobId; null unassigns it again', () => {
    const b = fresh();
    updateHoursSnapshot(b, { id: 'hs1', jobId: null });
    expect('jobId' in b.hoursSnapshots![0]).toBe(false);
    updateHoursSnapshot(b, { id: 'hs1', jobId: 'j1' });
    expect(b.hoursSnapshots![0].jobId).toBe('j1');
  });

  it('edit_income action set_tax_card keeps the stored pay period when a table changes, and none removes the card', () => {
    const b = fresh();
    setTaxCard(b, { kind: 'table', table: '8000', period: '14d' }, 2026);
    setTaxCard(b, { kind: 'table', table: '8130' }, 2026);
    expect(b.taxCard).toEqual({ kind: 'table', table: '8130', period: '14d', year: 2026 });
    setTaxCard(b, { kind: 'none' }, 2026);
    expect(b.taxCard).toBeNull();
  });

  it('edit_income action set_payslip keeps holidayPay when given and replaces the month', () => {
    const b = fresh();
    setPayslip(b, { month: '2026-06', net: 50000, holidayPay: 1200 });
    expect(b.payslips!['2026-06']).toEqual({ gross: 0, net: 50000, tax: 0, base: 0, holidayPay: 1200 });
    expect(b.monthlyIncomes!['2026-06']).toBe(50000);
  });

  it('edit_income action set_payslip stores reimbursement lines and marks the matched outlays refunded', () => {
    const b = fresh();
    b.payday = 20;
    b.dailyTransactions = [
      { id: 'o1', date: '2026-06-03', description: 'Taxi', amount: 812.4, kind: 'expense', segment: 'outlay' },
      { id: 'o2', date: '2026-06-25', description: 'Hotell', amount: 500, kind: 'expense', segment: 'outlay' },
      { id: 'o3', date: '2026-06-10', description: 'Lunsj', amount: 99, kind: 'expense', segment: 'outlay' },
    ];
    const lines = [{ ref: '12-2026', amount: 812.4 }, { ref: '13-2026', amount: 500 }];
    const { changes, report } = setPayslip(b, { month: '2026-06', net: 50000, reimbursements: lines });
    expect(b.payslips!['2026-06'].reimbursements).toEqual(lines);
    // o2 is after the payday, so it is not paid back by this slip.
    expect(report.refunds).toEqual({ matched: [{ ref: '12-2026', amount: 812.4, ids: ['o1'] }], unmatched: [{ ref: '13-2026', amount: 500 }] });
    expect(b.dailyTransactions.find((t) => t.id === 'o1')!.outlayRefund).toEqual({ month: '2026-06', source: 'payslip', ref: '12-2026' });
    expect(b.dailyTransactions.find((t) => t.id === 'o2')!.outlayRefund).toBeUndefined();
    expect(changes.map((c) => c.field)).toContain('dailyTransactions[o1].outlayRefund');
    // A second call for the month starts over and gives the same result.
    expect(report.reopened).toEqual([]);
    expect(setPayslip(b, { month: '2026-06', net: 50000, reimbursements: lines }).report).toEqual(report);

    // Omitted: the stored lines and marks stay.
    const kept = setPayslip(b, { month: '2026-06', net: 50100 });
    expect(kept.report).toEqual({ refunds: null, reopened: [] });
    expect(b.payslips!['2026-06'].reimbursements).toEqual(lines);
    expect(b.dailyTransactions.find((t) => t.id === 'o1')!.outlayRefund).toBeDefined();

    // []: the slip has none; the earlier match is opened again.
    const none = setPayslip(b, { month: '2026-06', net: 50000, reimbursements: [] });
    expect(none.report).toEqual({ refunds: { matched: [], unmatched: [] }, reopened: ['o1'] });
    expect(b.payslips!['2026-06'].reimbursements).toEqual([]);
    expect(b.dailyTransactions.find((t) => t.id === 'o1')!.outlayRefund).toBeUndefined();

    // null: the lines are removed, and earlier matches opened.
    setPayslip(b, { month: '2026-06', net: 50000, reimbursements: lines });
    const removed = setPayslip(b, { month: '2026-06', net: 50000, reimbursements: null });
    expect(removed.report).toEqual({ refunds: null, reopened: ['o1'] });
    expect('reimbursements' in b.payslips!['2026-06']).toBe(false);
  });

  it('edit_income action set_payslip matches up to the payday, clamped to the month like the app shows it', () => {
    const b = fresh();
    b.payday = 31;
    b.dailyTransactions = [{ id: 'o1', date: '2026-06-30', description: 'Taxi', amount: 100, kind: 'expense', segment: 'outlay' }];
    expect(setPayslip(b, { month: '2026-06', net: 1, reimbursements: [{ ref: 'a', amount: 100 }] }).report.refunds!.matched).toHaveLength(1);
    const c = fresh();
    c.payday = 0;
    c.dailyTransactions = [{ id: 'o1', date: '2026-06-30', description: 'Taxi', amount: 100, kind: 'expense', segment: 'outlay' }];
    expect(setPayslip(c, { month: '2026-06', net: 1, reimbursements: [{ ref: 'a', amount: 100 }] }).report.refunds!.matched).toHaveLength(1);
  });

  it('edit_income action set_payslip without reimbursement lines leaves the ledger alone', () => {
    const b = fresh();
    const txs = b.dailyTransactions;
    expect(setPayslip(b, { month: '2026-06', net: 50000 }).report).toEqual({ refunds: null, reopened: [] });
    expect(b.dailyTransactions).toBe(txs);
    expect('reimbursements' in b.payslips!['2026-06']).toBe(false);
  });

  it.each([
    ['edit_income create job (blank employer)', () => addJob(fresh(), { id: 'x', employer: '  ', startDate: '2026-01' }), /employer/],
    ['edit_income create job (month 13)', () => addJob(fresh(), { id: 'x', employer: 'A', startDate: '2026-13' }), /01-12/],
    ['edit_income create job (end before start)', () => addJob(fresh(), { id: 'x', employer: 'A', startDate: '2026-05', endDate: '2026-04' }), /before startDate/],
    ['edit_income create job (initial salary 0)', () => addJob(fresh(), { id: 'x', employer: 'A', startDate: '2026-05', initialSalary: { id: 's', grossAnnual: 0 } }), /above 0/],
    ['edit_income update job (unknown id)', () => updateJob(fresh(), { id: 'nope', role: 'A' }), /no job/],
    ['edit_income update job (no fields)', () => updateJob(fresh(), { id: 'j1' }), /no job fields/],
    ['edit_income update job (end before start)', () => updateJob(fresh(), { id: 'j1', endDate: '2019-12' }), /before startDate/],
    ['delete_record kind job (unknown id)', () => deleteJob(fresh(), { id: 'nope' }, JUNE), /no job/],
    ['edit_income create salary (month 00)', () => addSalary(fresh(), { id: 'x', jobId: 'j1', effectiveDate: '2026-00', grossAnnual: 1, changeType: 'raise' }), /01-12/],
    ['edit_income update salary (unknown job)', () => updateSalary(fresh(), { id: 'sal1', jobId: 'nope' }), /no job/],
    ['edit_income update salary (unknown id)', () => updateSalary(fresh(), { id: 'nope', grossAnnual: 1 }), /no salary entry/],
    ['edit_income update salary (no fields)', () => updateSalary(fresh(), { id: 'sal1' }), /no salary fields/],
    ['delete_record kind salary', () => deleteSalary(fresh(), { id: 'nope' }), /no salary entry/],
    ['edit_income create bonus (31 February)', () => addBonus(fresh(), { id: 'x', date: '2026-02-31', amount: 1, type: 'other' }), /real date/],
    ['edit_income update bonus (unknown job)', () => updateBonus(fresh(), { id: 'b1', jobId: 'nope' }), /no job/],
    ['edit_income update bonus (unknown id)', () => updateBonus(fresh(), { id: 'nope', amount: 1 }), /no bonus/],
    ['delete_record kind bonus', () => deleteBonus(fresh(), { id: 'nope' }), /no bonus/],
    ['edit_income create overtime (bad date)', () => addOvertime(fresh(), { id: 'x', date: '2026-13-01', hours: 1, amount: 1 }), /real date/],
    ['edit_income create overtime (unknown job)', () => addOvertime(fresh(), { id: 'x', date: '2026-07-01', hours: 1, amount: 1, jobId: 'nope' }), /no job/],
    ['edit_income update overtime (no fields)', () => updateOvertime(fresh(), { id: 'ot1' }), /no overtime fields/],
    ['delete_record kind overtime', () => deleteOvertime(fresh(), { id: 'nope' }), /no overtime row/],
    ['edit_income create hours_snapshot (month 13)', () => addHoursSnapshot(fresh(), { id: 'x', periodMonth: '2026-13', actualHoursPerWeek: 1 }), /01-12/],
    ['edit_income update hours_snapshot (unknown id)', () => updateHoursSnapshot(fresh(), { id: 'nope', actualHoursPerWeek: 1 }), /no hours row/],
    ['delete_record kind hours_snapshot', () => deleteHoursSnapshot(fresh(), { id: 'nope' }), /no hours row/],
    ['edit_income action set_tax_card (table without number)', () => setTaxCard(fresh(), { kind: 'table' }, 2026), /tax table number/],
    ['edit_income action set_tax_card (table not published)', () => setTaxCard(fresh(), { kind: 'table', table: '7100' }, 2026), /tax table number/],
    ['edit_income action set_tax_card (table with pct)', () => setTaxCard(fresh(), { kind: 'table', table: '8000', pct: 30 }, 2026), /only for kind "percent"/],
    ['edit_income action set_tax_card (percent without pct)', () => setTaxCard(fresh(), { kind: 'percent' }, 2026), /pct is required/],
    ['edit_income action set_tax_card (percent with period)', () => setTaxCard(fresh(), { kind: 'percent', pct: 30, period: 'week' }, 2026), /only for kind "table"/],
    ['edit_income action set_tax_card (percent over 100)', () => setTaxCard(fresh(), { kind: 'percent', pct: 101 }, 2026), /not a valid tax card/],
    ['edit_income action set_tax_card (none with fields)', () => setTaxCard(fresh(), { kind: 'none', pct: 1 }, 2026), /no other fields/],
    ['edit_income action set_payday (32)', () => setPayday(fresh(), { day: 32 }), /0-31/],
    ['edit_income action set_payday (fraction)', () => setPayday(fresh(), { day: 1.5 }), /0-31/],
    ['edit_income action set_payslip (month 13)', () => setPayslip(fresh(), { month: '2026-13', net: 1 }), /01-12/],
    ['delete_record kind payslip (none stored)', () => deletePayslip(fresh(), { month: '2020-01' }), /no payslip/],
    ['edit_budget create fixed_expense (amount 0)', () => addFixedExpense(fresh(), { id: 'x', name: 'A', amount: 0 }), /above 0/],
    ['edit_budget update fixed_expense (amount 0)', () => updateFixedExpense(fresh(), { id: 'f1', amount: 0 }), /above 0/],
  ])('%s throws', (_name, fn, re) => {
    expect(fn).toThrow(re);
  });
});

describe('edit_pension mirrors the Pension page', () => {
  const fresh = () => structuredClone(fullFixture());

  it('switching OTP auto-post on stamps the month and the bonus baseline, as the toggle does', () => {
    const b = fresh();
    b.pension = { ...b.pension!, otpIncludesBonuses: true };
    const expected = switchAutoPostOn(otpSchemeFor(b.pension, b.jobs!), 'otp', 720000, b.bonuses!, JUNE, b.overtime);
    updatePension(b, { otpAutoPost: true }, JUNE);
    expect(b.pension.otpAutoPost).toBe(true);
    expect(b.pension.otpLastPostedMonth).toBe(JUNE);
    expect(b.pension.otpBonusPosted).toEqual(expected.otpBonusPosted);
    expect(b.pension.otpBonusPosted?.['bonus:b1']?.otp).toBeGreaterThan(0);
  });

  it('an auto-post already on is not stamped again; switching off keeps the stamps', () => {
    const b = fresh();
    b.pension = { ...b.pension!, otpAutoPost: true, otpLastPostedMonth: '2026-04', ipsAutoPost: true, ipsLastPostedMonth: '2026-04' };
    const before = structuredClone(b);
    expect(updatePension(b, { otpAutoPost: true, ipsAutoPost: true }, JUNE)).toEqual([]);
    expect(b).toEqual(before);
    updatePension(b, { otpAutoPost: false, ipsAutoPost: false }, JUNE);
    expect(b.pension).toMatchObject({ otpAutoPost: false, ipsAutoPost: false, otpLastPostedMonth: '2026-04', ipsLastPostedMonth: '2026-04' });
  });

  it('switching on again in a later month starts from that month (no catch-up)', () => {
    const b = fresh();
    b.pension = { ...b.pension!, ipsAutoPost: false, ipsLastPostedMonth: '2026-02' };
    updatePension(b, { ipsAutoPost: true }, JUNE);
    expect(b.pension.ipsLastPostedMonth).toBe(JUNE);
  });

  it('OTP base changes rebase the auto-post record one control at a time, as changeOtpScheme does', () => {
    const b = fresh();
    b.pension = { ...b.pension!, otpAutoPost: true, otpLastPostedMonth: JUNE, otpBonusPostedByYear: { 2026: 0 } };
    const step1 = changeOtpScheme(b.pension, { otpIncludesBonuses: true }, 720000, b.bonuses!, b.overtime!, b.jobs!, JUNE);
    const step2 = changeOtpScheme(step1, { otpIncludesOvertime: true }, 720000, b.bonuses!, b.overtime!, b.jobs!, JUNE);
    const changes = updatePension(b, { otpIncludesBonuses: true, otpIncludesOvertime: true }, JUNE);
    expect(b.pension).toEqual(step2);
    expect(changes.map((c) => c.field)).toContain('pension.otpBonusPosted');
  });

  it('a rate and a scheme change in one call: the scheme change sees the new rate', () => {
    const b = fresh();
    b.pension = { ...b.pension!, otpAutoPost: true, otpLastPostedMonth: JUNE, otpBonusPostedByYear: { 2026: 0 } };
    const args = [{ otpIncludesBonuses: true }, 720000, b.bonuses!, b.overtime!, b.jobs!, JUNE] as const;
    const newRate = changeOtpScheme({ ...b.pension, otpEmployerPct: 7 }, ...args);
    updatePension(b, { otpEmployerPct: 7, otpIncludesBonuses: true }, JUNE);
    expect(b.pension).toEqual(newRate);
  });

  it('a scheme change and otpAutoPost on in one call: the baseline uses the new scheme', () => {
    const b = fresh();
    const expected = switchAutoPostOn(otpSchemeFor({ ...b.pension!, otpIncludesBonuses: true }, b.jobs!), 'otp', 720000, b.bonuses!, JUNE, b.overtime);
    updatePension(b, { otpIncludesBonuses: true, otpAutoPost: true }, JUNE);
    expect(b.pension).toMatchObject({ otpIncludesBonuses: true, otpAutoPost: true, otpLastPostedMonth: JUNE });
    expect(b.pension?.otpBonusPosted).toEqual(expected.otpBonusPosted);
    expect(b.pension?.otpBonusPosted?.['bonus:b1']?.otp).toBeGreaterThan(0);
  });

  it('off and on again in the same month keeps the stamp and the bonus record', () => {
    const b = fresh();
    b.pension = { ...b.pension!, otpIncludesBonuses: true, otpAutoPost: true, otpLastPostedMonth: JUNE, otpBonusPostedByYear: { 2026: 1234 } };
    updatePension(b, { otpAutoPost: false }, JUNE);
    updatePension(b, { otpAutoPost: true }, JUNE);
    expect(b.pension).toMatchObject({ otpAutoPost: true, otpLastPostedMonth: JUNE, otpBonusPostedByYear: { 2026: 1234 } });
  });

  it('the stored birth year with a profile birth date is a no-op', () => {
    const b = fresh();
    const before = structuredClone(b);
    expect(updatePension(b, { birthYear: 1990 }, JUNE)).toEqual([]);
    expect(b).toEqual(before);
  });

  it('the job link takes a job id or null; an unknown id is refused and a link to a removed job reads as every job', () => {
    const b = fresh();
    updatePension(b, { otpJobId: 'j1' }, JUNE);
    expect(b.pension?.otpJobId).toBe('j1');
    updatePension(b, { otpJobId: null }, JUNE);
    expect('otpJobId' in b.pension!).toBe(false);
    expect(() => updatePension(b, { otpJobId: 'nope' }, JUNE)).toThrow(/no job/);
    b.pension = { ...b.pension!, otpJobId: 'gone' };
    expect(updatePension(b, { otpJobId: null }, JUNE)).toEqual([]);
  });

  it('an IPS contribution and its auto-post can be set in one call', () => {
    const b = fresh();
    b.pension = { ...b.pension!, ipsAnnualContribution: 0 };
    expect(() => updatePension(b, { ipsAutoPost: true }, JUNE)).toThrow(/IPS contribution above 0/);
    updatePension(b, { ipsAnnualContribution: 12000, ipsAutoPost: true }, JUNE);
    expect(b.pension).toMatchObject({ ipsAnnualContribution: 12000, ipsAutoPost: true, ipsLastPostedMonth: JUNE });
  });

  it('OTP auto-post is refused without a salary or with a rate of 0, as the page disables it', () => {
    const b = fresh();
    b.salaries = [];
    expect(() => updatePension(b, { otpAutoPost: true }, JUNE)).toThrow(/recorded salary/);
    expect(() => updatePension(fresh(), { otpEmployerPct: 0, otpAutoPost: true }, JUNE)).toThrow(/OTP rate above 0/);
  });

  it('the birth year follows the profile when it has a birth date', () => {
    const b = fresh();
    expect(() => updatePension(b, { birthYear: 1980 }, JUNE)).toThrow(/edit_settings action set_profile/);
    delete b.profile!.birthDate;
    updatePension(b, { birthYear: 1980 }, JUNE);
    expect(b.pension?.birthYear).toBe(1980);
    updatePension(b, { birthYear: 0 }, JUNE);
    expect(b.pension?.birthYear).toBe(0);
    expect(() => updatePension(b, { birthYear: 1850 }, JUNE)).toThrow(/1900-2100/);
  });

  it('restoreAssumptionDefaults is the restore-defaults button', () => {
    const b = fresh();
    updatePension(b, { otpEmployerPct: 7, otpEmployeePct: 2, otpGrowthRate: 3, ipsGrowthRate: 9, retirementAge: 70 }, JUNE);
    updatePension(b, { restoreAssumptionDefaults: true }, JUNE);
    expect(b.pension).toMatchObject({
      otpEmployerPct: DEFAULT_PENSION.otpEmployerPct, otpEmployeePct: DEFAULT_PENSION.otpEmployeePct, otpGrowthRate: DEFAULT_PENSION.otpGrowthRate,
      ipsGrowthRate: DEFAULT_PENSION.ipsGrowthRate, retirementAge: DEFAULT_PENSION.retirementAge,
    });
  });

  it('a blob without a pension slice gets the defaults with the change', () => {
    const b = fresh();
    delete b.pension;
    updatePension(b, { ipsBalance: 1000 }, JUNE);
    expect(b.pension).toEqual({ ...DEFAULT_PENSION, ipsBalance: 1000 });
  });

  it.each([
    ['no fields', {}, /no pension fields/],
    ['employer rate over 10', { otpEmployerPct: 11 }, /otpEmployerPct must be 0-10/],
    ['employee rate over 5', { otpEmployeePct: 6 }, /0-5/],
    ['growth over 12', { ipsGrowthRate: 13 }, /0-12/],
    ['IPS over the cap', { ipsAnnualContribution: 25001 }, /0-25000/],
    ['negative PKB', { pkbBalance: -1 }, /0 or more/],
    ['negative beholdning', { folketrygdBeholdning: -1 }, /0 or more/],
    ['retirement age 61', { retirementAge: 61 }, /62-75/],
    ['retirement age 67.5', { retirementAge: 67.5 }, /whole number/],
    ['payout years 4', { pensionPayoutYears: 4 }, /5-30/],
    ['NaN balance', { otpBalance: NaN }, /finite/],
    ['defaults with a rate', { restoreAssumptionDefaults: true, otpGrowthRate: 4 }, /not also give them/],
  ])('%s is refused before anything is written', (_name, args, re) => {
    const b = fresh();
    const before = structuredClone(b);
    expect(() => updatePension(b, args, JUNE)).toThrow(re);
    expect(b).toEqual(before);
  });
});

describe('goals mirror the goal dialog', () => {
  const fresh = () => structuredClone(fullFixture());

  it('a savings-account goal stores the link, and changing the source drops it and a manual amount', () => {
    const b = fresh();
    addGoal(b, { id: 'g3', name: ' Car ', target: 250000, source: 'savingsAccount', savingsAccountId: 's1', deadline: '2027-01', notes: ' new car ' });
    expect(b.goals?.at(-1)).toEqual({ id: 'g3', name: 'Car', target: 250000, source: 'savingsAccount', savingsAccountId: 's1', deadline: '2027-01', notes: 'new car' });
    updateGoal(b, { id: 'g3', source: 'bufferAccount' });
    expect(b.goals?.at(-1)).toEqual({ id: 'g3', name: 'Car', target: 250000, source: 'bufferAccount', deadline: '2027-01', notes: 'new car' });
    updateGoal(b, { id: 'g2', source: 'portfolio' });
    expect(b.goals?.find((g) => g.id === 'g2')).not.toHaveProperty('manualCurrent');
  });

  it('a manual goal stores 0 as the dialog does when no amount is given', () => {
    const b = fresh();
    addGoal(b, { id: 'g3', name: 'Car', target: 1 });
    expect(b.goals?.at(-1)).toEqual({ id: 'g3', name: 'Car', target: 1, source: 'manual', manualCurrent: 0 });
  });

  it('null or empty clears the deadline and notes', () => {
    const b = fresh();
    updateGoal(b, { id: 'g2', notes: 'x' });
    const changes = updateGoal(b, { id: 'g2', deadline: null, notes: '' });
    expect(b.goals?.find((g) => g.id === 'g2')).toEqual({ id: 'g2', name: 'Emergency fund', target: 200000, source: 'manual', manualCurrent: 120000 });
    expect(changes.map((c) => c.field)).toEqual(['goals[g2].deadline', 'goals[g2].notes']);
  });

  it('a goal that tracks a used BSU keeps it; a new one cannot start', () => {
    const b = fresh();
    addGoal(b, { id: 'g3', name: 'BSU', target: 1, source: 'bsu' });
    setBsuUsed(b, { used: true });
    expect(() => updateGoal(b, { id: 'g3', name: 'BSU goal' })).not.toThrow();
    expect(() => addGoal(b, { id: 'g4', name: 'x', target: 1, source: 'bsu' })).toThrow(/BSU is used/);
    expect(() => updateGoal(b, { id: 'g1', source: 'bsu' })).toThrow(/BSU is used/);
  });

  it.each([
    ['blank name', () => addGoal(fresh(), { id: 'x', name: '  ', target: 1 }), /blank/],
    ['account source without an account', () => addGoal(fresh(), { id: 'x', name: 'A', target: 1, source: 'savingsAccount' }), /needs savingsAccountId/],
    ['unknown account', () => addGoal(fresh(), { id: 'x', name: 'A', target: 1, source: 'savingsAccount', savingsAccountId: 'nope' }), /no savings account/],
    ['account on a manual goal', () => updateGoal(fresh(), { id: 'g2', savingsAccountId: 's1' }), /only for source "savingsAccount"/],
    ['manual amount on a tracked goal', () => updateGoal(fresh(), { id: 'g1', manualCurrent: 5 }), /only for source "manual"/],
    ['month 13', () => updateGoal(fresh(), { id: 'g1', deadline: '2027-13' }), /YYYY-MM/],
    ['no fields', () => updateGoal(fresh(), { id: 'g1' }), /no goal fields/],
  ] as const)('%s is refused', (_name, call, re) => {
    expect(call).toThrow(re);
  });
});

describe('the portfolio account typed in by hand', () => {
  const DAY = '2026-06-15';
  const fresh = () => structuredClone(fullFixture());
  const imported = (type: string, netDeposits?: number) => {
    const b = fresh();
    b.assets.portfolio = 400000; // as the import wrote it
    b.holdings = {
      provider: 'nordnet', importedAt: '2026-06-01', history: [],
      accounts: [{ id: '1', type, target: 'portfolio', holdings: [{ name: 'Fond', kind: 'fund', value: 400000, cost: 300000 }], ...(netDeposits === undefined ? {} : { netDeposits, netDepositsAt: '2026-06-01' }) }],
    };
    return b;
  };

  it('the report gives the room and says the values are typed in', () => {
    const { report } = setPortfolioAccount(fresh(), { type: 'aksjesparekonto', deposits: 320000 }, DAY);
    expect(report.portfolioAccount).toMatchObject({ typeSource: 'manual', depositsSource: 'manual', deposits: 320000, taxFreeRoom: 320000 });
  });

  it('an import that knows the deposits wins, and the report says so', () => {
    const { changes, report } = setPortfolioAccount(imported('Aksjesparekonto', 250000), { type: 'aksjesparekonto', deposits: 320000 }, DAY);
    expect(changes).toHaveLength(3);
    expect(report.portfolioAccount).toMatchObject({ typeSource: 'import', depositsSource: 'import', deposits: 250000, depositsAsOf: '2026-06-01', taxFreeRoom: 250000 });
  });

  it('deposits alone are enough when the import knows the aksjesparekonto', () => {
    const { report } = setPortfolioAccount(imported('Aksjesparekonto'), { deposits: 320000 }, DAY);
    expect(report.portfolioAccount).toMatchObject({ typeSource: 'import', depositsSource: 'manual', taxFreeRoom: 320000 });
  });

  it('one field alone keeps the other; "ordinary" and null clear the deposits; the same values change nothing', () => {
    const b = fresh();
    setPortfolioAccount(b, { type: 'aksjesparekonto', deposits: 100 }, DAY);
    expect(setPortfolioAccount(b, { type: 'aksjesparekonto' }, DAY).changes).toEqual([]);
    setPortfolioAccount(b, { deposits: 200 }, DAY);
    expect(b.assets).toMatchObject({ portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 200 });
    setPortfolioAccount(b, { deposits: null }, DAY);
    expect('portfolioDeposits' in b.assets).toBe(false);
    setPortfolioAccount(b, { deposits: 200 }, DAY);
    setPortfolioAccount(b, { type: 'ordinary' }, DAY);
    expect('portfolioDeposits' in b.assets).toBe(false);
    setPortfolioAccount(b, { type: null }, DAY);
    expect(b.assets).toEqual(fullFixture().assets);
  });

  it('the deposits are dated the day they are given; the type alone keeps the date', () => {
    const b = fresh();
    setPortfolioAccount(b, { type: 'aksjesparekonto', deposits: 100 }, DAY);
    expect(setPortfolioAccount(b, { type: 'aksjesparekonto' }, '2026-07-01').changes).toEqual([]);
    expect(b.assets.portfolioDepositsAsOf).toBe(DAY);
    setPortfolioAccount(b, { deposits: 100 }, '2026-07-01');
    expect(b.assets.portfolioDepositsAsOf).toBe('2026-07-01');
    setPortfolioAccount(b, { deposits: null }, '2026-07-02');
    expect('portfolioDepositsAsOf' in b.assets).toBe(false);
  });

  it('refuses deposits without an aksjesparekonto, and an empty call', () => {
    expect(() => setPortfolioAccount(fresh(), { deposits: 1 }, DAY)).toThrow(/only for an aksjesparekonto/);
    expect(() => setPortfolioAccount(fresh(), { type: 'ordinary', deposits: 1 }, DAY)).toThrow(/only for an aksjesparekonto/);
    expect(() => setPortfolioAccount(fresh(), {}, DAY)).toThrow(/give type or deposits/);
  });
});

describe('housing writes mirror the Bolig and asset pages', () => {
  const fresh = () => structuredClone(fullFixture());

  it('an owner mode stamps a balance month that is missing, first_buyer does not', () => {
    const b = fresh();
    b.housingMode = 'first_buyer';
    delete b.homeowner!.currentMortgageBalanceAsOf;
    const same = structuredClone(b);
    expect(setHousingMode(same, { mode: 'first_buyer' }, '2026-07')).toEqual([]);
    expect(same).toEqual(b);
    const changes = setHousingMode(b, { mode: 'homeowner' }, '2026-07');
    expect(b.homeowner?.currentMortgageBalanceAsOf).toBe('2026-07');
    expect(changes.map((c) => c.field)).toEqual(['housingMode', 'homeowner.currentMortgageBalanceAsOf']);
  });

  it('a balance and a balance date in one call: the date given wins', () => {
    const b = fresh();
    updateCurrentMortgage(b, { balance: 2400000, balanceAsOf: '2026-04' }, '2026-07');
    expect(b.homeowner?.currentMortgageBalanceAsOf).toBe('2026-04');
    expect(b.assets.houseDebt).toBe(2400000);
  });

  it('a capacity override is reset with null', () => {
    const b = fresh();
    setCapacityOverrides(b, { gjeld: 100000, egenkapital: 0 });
    setCapacityOverrides(b, { gjeld: null });
    expect(b.capacityOverrides).toEqual({ arslonn: null, gjeld: null, egenkapital: 0 });
  });

  it('a blob without a transition slice gets the defaults with the change', () => {
    const b = fresh();
    delete b.transition;
    updateTransition(b, { documentFee: 0 });
    expect(b.transition).toEqual({ ...DEFAULT_TRANSITION, documentFee: 0 });
  });

  it('undoing a used BSU removes only the mark; the balance stays 0', () => {
    const b = fresh();
    setBsuUsed(b, { used: true });
    setBsuUsed(b, { used: false });
    expect(b.assets).toEqual({ ...fullFixture().assets, bsu: 0 });
    expect(setBsuUsed(b, { used: false })).toEqual([]);
  });

  it.each([
    ['unknown mode', () => setHousingMode(fresh(), { mode: 'renter' as never }), /mode must be/],
    ['balance date month 13', () => updateCurrentMortgage(fresh(), { balanceAsOf: '2026-13' }), /balanceAsOf/],
    ['NaN fee', () => updateTransition(fresh(), { documentFee: NaN }), /0 or more/],
    ['next-home share over 100', () => updateTransition(fresh(), { nextHomeOwnershipPct: 101 }), /0-100/],
    ['negative bridge months', () => updateTransition(fresh(), { bridgeMonths: -1 }), /0 or more/],
    ['no transition fields', () => updateTransition(fresh(), {}), /no transition fields/],
    ['negative override', () => setCapacityOverrides(fresh(), { arslonn: -1 }), /0 or more, or null/],
    ['no override fields', () => setCapacityOverrides(fresh(), {}), /no capacity override/],
  ] as const)('%s is refused', (_name, call, re) => {
    expect(call).toThrow(re);
  });
});

describe('balance history mirrors the history manager', () => {
  const fresh = () => structuredClone(fullFixture());
  const NOW = '2026-07';

  it('a missing month starts from the nearest recorded month, as the editor does', () => {
    const b = fresh();
    setHistoryMonth(b, { month: '2026-03', bsu: 20000, savingsAccounts: [{ id: 's1', balance: 70000 }] }, NOW);
    const base = fullFixture().balanceSnapshots!['2026-06'];
    const balances = snapshotBalances(base, { savingsTargetPercent: 25, growthReturnRate: 7, houseGrowthRate: 3 });
    balances.bsu = 20000;
    balances.savingsAccounts = [{ id: 's1', name: 'Rainy day', balance: 70000 }];
    // The base recorded no assumptions and none changed: none are stored.
    const expected = buildManualSnapshot(base, { ...balances, assumptions: undefined }, '2026-03', []);
    expect(b.balanceSnapshots?.['2026-03']).toEqual(JSON.parse(JSON.stringify({ ...expected, source: 'manual', v: 2 })));
    expect(b.balanceSnapshots?.['2026-03']?.homeowner?.currentMortgageBalanceAsOf).toBe('2026-03');
    expect(b.netWorthHistory).toEqual(fullFixture().netWorthHistory);
  });

  it('a changed assumption is stored; the others keep today\'s values', () => {
    const b = fresh();
    setHistoryMonth(b, { month: '2026-06', assumptions: { growthReturnRate: 5 } }, NOW);
    expect(b.balanceSnapshots?.['2026-06']?.assumptions).toEqual({ savingsTargetPercent: 25, growthReturnRate: 5, houseGrowthRate: 3 });
  });

  it('correcting an auto month makes it a month entered by hand; the house value is mirrored', () => {
    const b = fresh();
    b.balanceSnapshots!['2026-06'].source = 'auto';
    expect(() => deleteHistoryMonth(structuredClone(b), { month: '2026-06' }, NOW)).toThrow(/recorded by the app/);
    setHistoryMonth(b, { month: '2026-06', houseValue: 4100000 }, NOW);
    expect(b.balanceSnapshots?.['2026-06']).toMatchObject({ source: 'manual', assets: { houseValue: 4100000 }, transition: { currentHouseValue: 4100000 } });
  });

  it('with no snapshots at all the month starts from today\'s state, without the companies and the pension from abroad', () => {
    const b = fresh();
    b.balanceSnapshots = {};
    b.assets.companies = { value: 900000, wealthShares: 0, wealthOther: 0 };
    b.pension!.foreignPensions = [{ id: 'a', name: 'IRA', country: 'USA', kind: 'account', amount: 100000, startAge: 67, growthRate: 5, payoutYears: 10, tax: 'free' }];
    setHistoryMonth(b, { month: '2026-01' }, NOW);
    expect(b.balanceSnapshots['2026-01'].assets).not.toHaveProperty('companies');
    expect(b.balanceSnapshots['2026-01'].pension).not.toHaveProperty('foreignPensions');
    expect(b.balanceSnapshots['2026-01']).toMatchObject({ source: 'manual', v: 2, assets: { portfolio: 500000, houseDebt: 2500000 } });
  });

  it.each([
    ['this month', () => setHistoryMonth(fresh(), { month: NOW }, NOW), /before 2026-07/],
    ['a future month', () => setHistoryMonth(fresh(), { month: '2026-09' }, NOW), /before 2026-07/],
    ['month 13', () => setHistoryMonth(fresh(), { month: '2026-13' }, NOW), /YYYY-MM/],
    ['unknown account', () => setHistoryMonth(fresh(), { month: '2026-05', savingsAccounts: [{ id: 'nope', balance: 1 }] }, NOW), /no savings account/],
    ['unknown debt', () => setHistoryMonth(fresh(), { month: '2026-05', debts: [{ id: 'nope', balance: 1 }] }, NOW), /no debt/],
    ['NaN balance', () => setHistoryMonth(fresh(), { month: '2026-05', bsu: NaN }, NOW), /finite/],
    ['delete a missing month', () => deleteHistoryMonth(fresh(), { month: '2026-05' }, NOW), /no stored month/],
    ['delete this month', () => deleteHistoryMonth(fresh(), { month: NOW }, NOW), /before 2026-07/],
  ] as const)('%s is refused', (_name, call, re) => {
    expect(call).toThrow(re);
  });
});

describe('settings writes mirror the Settings, employer-cost and Forecast pages', () => {
  const fresh = () => structuredClone(fullFixture());

  it('the nokToUsd default matches the app\'s', () => {
    expect(DEFAULT_NOK_TO_USD).toBe(APP_DEFAULT_NOK_TO_USD);
  });

  it('a value given but unchanged is no change, so the write saves nothing', () => {
    // The fixture stores no automationEnabled; the app reads that as on, and the write stores it.
    expect(updateSettings(fresh(), { region: 'no', lang: 'nb', automationEnabled: true }))
      .toEqual([{ field: 'automationEnabled', before: null, after: true }]);
    expect(updateAssumptions(fresh(), { growthReturnRate: 7 })).toEqual([]);
    expect(updateForecastScenarios(fresh(), { compareOn: false })).toEqual([]);
    expect(updateEmployerCost(fresh(), { payrollTaxPct: 14.1 }, SOLVED)).toEqual([]);
  });

  it('the flat tax rate needs region generic, in the blob or the same call', () => {
    expect(() => updateSettings(fresh(), { customTaxRatePct: 25 })).toThrow(/region "generic"/);
    const b = fresh();
    updateSettings(b, { region: 'generic' });
    updateSettings(b, { customTaxRatePct: 25 });
    expect(b.customTaxRatePct).toBe(25);
  });

  it('display "custom" needs a stored or given custom currency', () => {
    const b = fresh();
    delete b.customCurrencyCode;
    expect(() => updateSettings(b, { displayCurrency: 'custom' })).toThrow(/needs a custom currency/);
    const c = fresh();
    updateSettings(c, { displayCurrency: 'custom' });
    expect(c.displayCurrency).toBe('custom');
  });

  it('restoreDefaults on the employer-cost page resets both configs and keeps the salary override', () => {
    const b = fresh();
    b.employerSalaryOverride = 900000;
    updateEmployerCost(b, { restoreDefaults: true }, SOLVED);
    expect(b.employerCostConfig).toEqual(DEFAULT_EMPLOYER_COST_CONFIG);
    expect(b.billingConfig).toEqual(DEFAULT_BILLING_CONFIG);
    expect(b.employerSalaryOverride).toBe(900000);
  });

  it('a solveFor switch in Enkel freezes the solved value, as the page does; a given value wins', () => {
    const simple = (solveFor: SolveFor) => {
      const b = fresh();
      b.companyModel = { ...b.companyModel!, mode: 'simple' };
      b.billingConfig = { ...b.billingConfig!, solveFor };
      return b;
    };
    const solved = { grossAnnual: 812345.6, hourlyRate: 1234.4, marginPct: 27.66 };
    const fromRate = simple('rate');
    updateEmployerCost(fromRate, { solveFor: 'margin' }, solved);
    expect(fromRate.billingConfig).toMatchObject({ solveFor: 'margin', billedHourly: 1234 });
    const fromSalary = simple('salary');
    updateEmployerCost(fromSalary, { solveFor: 'rate' }, solved);
    expect(fromSalary.employerSalaryOverride).toBe(812346);
    const fromMargin = simple('margin');
    updateEmployerCost(fromMargin, { solveFor: 'rate' }, solved);
    expect(fromMargin.billingConfig?.targetMarginPct).toBe(27.7);
    const clamped = simple('margin');
    updateEmployerCost(clamped, { solveFor: 'rate' }, { ...solved, marginPct: 120 });
    expect(clamped.billingConfig?.targetMarginPct).toBe(95);
    const given = simple('rate');
    updateEmployerCost(given, { solveFor: 'margin', billedHourly: 1500 }, solved);
    expect(given.billingConfig?.billedHourly).toBe(1500);
    // Avansert (the fixture): only the switch.
    expect(updateEmployerCost(fresh(), { solveFor: 'margin' }, solved).map((c) => c.field)).toEqual(['billingConfig.solveFor']);
  });

  it('the freeze stores what get_company_model view employer_cost shows before the switch', () => {
    const b = fresh();
    b.companyModel = { ...b.companyModel!, mode: 'simple' };
    const shown = employerCost(b, JUNE);
    updateEmployerCost(b, { solveFor: 'salary' }, shown);
    expect(b.billingConfig?.billedHourly).toBe(shown.hourlyRate);
    expect(employerCost(b, JUNE).hourlyRate).toBe(shown.hourlyRate);
  });

  it('forecast scenario b has no extra-payment lever', () => {
    expect(() => updateForecastScenarios(fresh(), { b: { extraMonthly: 1000 } })).toThrow(/no extraMonthly/);
  });

  it.each([
    ['growth return above the slider', () => updateAssumptions(fresh(), { growthReturnRate: 31 }), /0-30/],
    ['negative cash growth', () => updateAssumptions(fresh(), { cashGrowthRate: -1 }), /0-15/],
    ['restore with a field', () => updateAssumptions(fresh(), { restoreDefaults: true, houseGrowthRate: 2 }), /do not also give/],
    ['unknown region', () => updateSettings(fresh(), { region: 'se' as never }), /region must be/],
    ['flat rate not whole', () => updateSettings(fresh(), { region: 'generic', customTaxRatePct: 22.5 }), /whole number 0-70/],
    ['flat rate above 70', () => updateSettings(fresh(), { region: 'generic', customTaxRatePct: 71 }), /0-70/],
    ['unknown language', () => updateSettings(fresh(), { lang: 'de' as never }), /lang must be/],
    ['USD rate 0', () => updateSettings(fresh(), { nokToUsd: 0 }), /above 0/],
    ['empty currency code', () => updateSettings(fresh(), { customCurrency: { code: '  ', rate: 1 } }), /1-5 characters/],
    ['custom currency with NOK display', () => updateSettings(fresh(), { customCurrency: { code: 'EUR', rate: 0.09 }, displayCurrency: 'NOK' }), /do not also give/],
    ['no settings', () => updateSettings(fresh(), {}), /no settings/],
    ['holiday pay above 16', () => updateEmployerCost(fresh(), { feriepengesatsPct: 17 }, SOLVED), /0-16/],
    ['margin above 95', () => updateEmployerCost(fresh(), { targetMarginPct: 96 }, SOLVED), /0-95/],
    ['billable hours 0', () => updateEmployerCost(fresh(), { billableHoursOverride: 0 }, SOLVED), /above 0, or null/],
    ['negative salary override', () => updateEmployerCost(fresh(), { salaryOverride: -1 }, SOLVED), /0 or more/],
    ['restore with a config field', () => updateEmployerCost(fresh(), { restoreDefaults: true, utilizationPct: 70 }, SOLVED), /do not also give/],
    ['no employer-cost settings', () => updateEmployerCost(fresh(), {}, SOLVED), /no employer-cost/],
    ['return below -2', () => updateForecastScenarios(fresh(), { a: { returnPct: -3 } }), /-2-12/],
    ['years not whole', () => updateForecastScenarios(fresh(), { a: { years: 10.5 } }), /whole number/],
    ['no forecast settings', () => updateForecastScenarios(fresh(), { a: {} }), /no forecast/],
  ] as const)('%s is refused', (_name, call, re) => {
    expect(call).toThrow(re);
  });
});

describe('edit_debts debt and an unknown payment', () => {
  const flagged = () => {
    const b = structuredClone(fullFixture());
    b.debts = b.debts!.map((d) => (d.id === 'd1' ? { ...d, minPayment: 0, minPaymentUnknown: true } : d));
    return b;
  };

  it('a saved minPayment clears the mark', () => {
    const b = flagged();
    const changes = upsertDebt(b, { id: 'd1', create: false, minPayment: 1800 });
    const d1 = b.debts!.find((d) => d.id === 'd1')!;
    expect(d1.minPayment).toBe(1800);
    expect('minPaymentUnknown' in d1).toBe(false);
    expect(changes.map((c) => c.field)).toContain('debts[d1].minPaymentUnknown');
  });

  it('another field leaves the mark in place', () => {
    const b = flagged();
    upsertDebt(b, { id: 'd1', create: false, balance: 150000 });
    expect(b.debts!.find((d) => d.id === 'd1')?.minPaymentUnknown).toBe(true);
  });
});

describe('restore defaults takes the "set by you" mark away, as the pages do', () => {
  const marked = (paths: string[]) => {
    const b = structuredClone(fullFixture());
    b.touched = Object.fromEntries(['assets.crypto', ...paths].map((p) => [p, '2026-05']));
    return b;
  };
  const LEFT = { 'assets.crypto': '2026-05' };

  it('the portfolio tax rates', () => {
    const b = marked(['assets.taxRate', 'assets.cryptoTaxRate']);
    b.assets = { ...b.assets, taxRate: 10, cryptoTaxRate: DEFAULT_TAX_RATES.cryptoTaxRate };
    const changes = updateAsset(b, { restoreTaxRateDefaults: true });
    expect(b.assets).toMatchObject({ taxRate: DEFAULT_TAX_RATES.stockTaxRate, cryptoTaxRate: DEFAULT_TAX_RATES.cryptoTaxRate });
    expect(b.touched).toEqual(LEFT);
    expect(changes.map((c) => c.field)).toEqual(['assets.taxRate', 'touched.assets.taxRate', 'touched.assets.cryptoTaxRate']);
    expect(() => updateAsset(b, { restoreTaxRateDefaults: true, taxRate: 5 })).toThrow(/do not also give taxRate/);
  });

  it('the flat tax rate, the assumptions, the pension and the employer cost', () => {
    const flat = marked(['customTaxRatePct']);
    updateSettings(flat, { region: 'generic', customTaxRatePct: 12 });
    updateSettings(flat, { restoreCustomTaxRateDefault: true });
    expect(flat).toMatchObject({ customTaxRatePct: DEFAULT_TAX_RATES.customTaxRatePct, touched: LEFT });
    expect(() => updateSettings(flat, { restoreCustomTaxRateDefault: true, customTaxRatePct: 5 })).toThrow(/do not also give/);
    expect(() => updateSettings(fullFixture(), { region: 'no', restoreCustomTaxRateDefault: true })).toThrow(/region "generic"/);

    const growth = marked(['growthReturnRate', 'savingsTargetPercent']);
    updateAssumptions(growth, { restoreDefaults: true });
    expect(growth.touched).toEqual(LEFT);
    const pension = marked(['pension.otpGrowthRate']);
    updatePension(pension, { restoreAssumptionDefaults: true });
    expect(pension.touched).toEqual(LEFT);
    const cost = marked(['employerCostConfig.payrollTaxPct', 'billingConfig.utilizationPct']);
    updateEmployerCost(cost, { restoreDefaults: true }, SOLVED);
    expect(cost.touched).toEqual(LEFT);
  });
});

describe('edit_pension foreignPensions', () => {
  const income = { name: 'State pension', country: 'UK', kind: 'income' as const, amount: 5000, per: 'month' as const, startAge: 68, tax: 'pension' as const };
  it('keeps a row given with its id, deletes one left out, and [] drops the field', () => {
    const b = fullFixture();
    updatePension(b, { foreignPensions: [income, { ...income, name: 'Other' }] }, JUNE);
    const [first] = b.pension!.foreignPensions!;
    updatePension(b, { foreignPensions: [{ ...first, amount: 6000 }] }, JUNE);
    expect(b.pension!.foreignPensions).toEqual([{ ...first, amount: 6000 }]);
    updatePension(b, { foreignPensions: [] }, JUNE);
    expect(b.pension).not.toHaveProperty('foreignPensions');
  });
  it('refuses a row whose fields do not go together, and saves nothing', () => {
    const b = fullFixture();
    const before = JSON.stringify(b);
    const refused = (row: object, msg: RegExp) => expect(() => updatePension(b, { foreignPensions: [{ ...income, ...row }] }, JUNE)).toThrow(msg);
    refused({ id: 'nope' }, /no row with id/);
    refused({ per: undefined }, /needs per/);
    refused({ growthRate: 5 }, /only for kind account/);
    refused({ kind: 'account', per: undefined }, /needs growthRate and payoutYears/);
    refused({ tax: 'percent' }, /taxPct/);
    refused({ taxPct: 10 }, /taxPct/);
    refused({ country: ' ' }, /name and country/);
    expect(JSON.stringify(b)).toBe(before);
  });
});

describe('an expense that follows a loan that stops being serial', () => {
  const serial = () => {
    const b = structuredClone(fullFixture());
    b.assets = { ...b.assets, houseDebt: 3_000_000, coOwners: [] };
    b.housingMode = 'homeowner';
    b.homeowner = { ...b.homeowner!, rente: 5, loanType: 'serial', termingebyr: 50, nedbetalingstid: 25, nedbetalingstidAsOf: '2026-12', currentMortgageBalanceAsOf: '2026-12', notifiedRate: undefined };
    b.debts = [{ id: 'd', name: 'Car', type: 'consumer', balance: 100_000, rate: 6, minPayment: 2_500, loanType: 'serial' }];
    b.fixedExpenses = [
      { id: 'e', name: 'Mortgage', amount: 22_600, destinationKind: 'mortgage', followsLoan: true, lastPostedMonth: '2026-12' },
      { id: 'c', name: 'Car loan', amount: 2_500, destinationKind: 'debt', debtId: 'd', followsLoan: true, lastPostedMonth: '2026-12' },
    ];
    return b;
  };

  it('gets the annuity payment as a fixed amount, which can then be changed', () => {
    const b = serial();
    const changes = updateCurrentMortgage(b, { loanType: 'annuity' }, '2026-12');
    expect(b.fixedExpenses[0]).toEqual({ id: 'e', name: 'Mortgage', amount: 17_588, destinationKind: 'mortgage', lastPostedMonth: '2026-12' });
    expect(changes.map((c) => c.field)).toEqual(expect.arrayContaining(['fixedExpenses[e].amount', 'fixedExpenses[e].followsLoan']));
    expect(b.fixedExpenses[1].followsLoan).toBe(true);
    updateFixedExpense(b, { id: 'e', amount: 17_600 }, '2026-12');
    expect(b.fixedExpenses[0].amount).toBe(17_600);
    const kept = serial();
    updateCurrentMortgage(kept, { termingebyr: 60, loanType: 'serial' }, '2026-12');
    expect(kept.fixedExpenses).toEqual(serial().fixedExpenses);
  });

  it('gets the debt\'s own payment', () => {
    const b = serial();
    const changes = upsertDebt(b, { id: 'd', create: false, loanType: 'annuity', minPayment: 2_100 });
    expect(b.fixedExpenses[1]).toEqual({ id: 'c', name: 'Car loan', amount: 2_100, destinationKind: 'debt', debtId: 'd', lastPostedMonth: '2026-12' });
    expect(changes.map((c) => c.field)).toContain('fixedExpenses[c].followsLoan');
    expect(b.fixedExpenses[0].followsLoan).toBe(true);
  });
});
