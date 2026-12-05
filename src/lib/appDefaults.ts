// The app's state defaults and its load path, React-free, so FinanceContext and
// the MCP read a stored blob the same way. FinanceContext re-exports the
// exported defaults, so pages keep importing them from the context.

import type {
  Assets, ExportPayload, FixedExpense, HomeownerData, LoanData, Pension, TransitionData,
} from '../context/FinanceContext';
import { makePayloadRegistry, applyPersistedFields, type BuiltPayload, type PayloadSetters, type PersistedKey } from './payloadRegistry';
import { sanitizePayload } from './sanitizePayload';
import { DEFAULT_EMPLOYER_COST_CONFIG, DEFAULT_BILLING_CONFIG } from './employerCost';
import { migrateMortgageBalance } from './mortgageSlices';
import { stampLegacyTerm } from './loanTerm';
import { stampLoadedPension } from './pensionAccrual';

export const DEFAULT_FIXED_EXPENSES: FixedExpense[] = [
  { id: '1', name: 'Huslån',          amount: 12000, type: 'fixed'        },
  { id: '2', name: 'Felleskostnader', amount: 3000,  type: 'fixed'        },
  { id: '3', name: 'Forsikring',      amount: 400,   type: 'insurance'    },
  { id: '4', name: 'Strøm',           amount: 1000,  type: 'fixed'        },
  { id: '5', name: 'Trening',         amount: 500,   type: 'subscription' },
  { id: '6', name: 'Mobil',           amount: 400,   type: 'subscription' },
  { id: '7', name: 'Mat',             amount: 5000,  type: 'variable'     },
];

// Data-based default assumptions. These are the researched starting points users
// can tune — and restore to via the per-section "restore defaults" controls.
export const DEFAULT_GROWTH_RATES = {
  growthReturnRate: 7,
  houseGrowthRate: 3,
  cashGrowthRate: 1,
  cryptoGrowthRate: 0,
};

export const DEFAULT_SAVINGS_TARGET_PCT = 20;

export const DEFAULT_TAX_RATES = {
  stockTaxRate: 37.84,
  cryptoTaxRate: 22,
  customTaxRatePct: 30,
};

export const DEFAULT_ASSETS: Assets = {
  portfolio: 0,
  unrealizedGain: 0,
  shieldingDeduction: 0,
  taxRate: DEFAULT_TAX_RATES.stockTaxRate,
  bsu: 0,
  bsuAnnualContribution: 0,
  // Retired scalar: kept at 0 here because DEFAULT_ASSETS doubles as the
  // sanitizePayload schema (number-typed keys mark what gets coerced), so an
  // imported blob with a string "savings" is still coerced before migration.
  savings: 0,
  savingsAccounts: [],
  houseValue: 0,
  houseDebt: 0,
  crypto: 0,
  cryptoUnrealizedGain: 0,
  cryptoTaxRate: DEFAULT_TAX_RATES.cryptoTaxRate,
  bufferAccount: 0,
};

export const DEFAULT_HOMEOWNER: HomeownerData = {
  originalLoanAmount: 3500000,
  rente: 5.5,
  nedbetalingstid: 25,
  termingebyr: 50,
};

export const DEFAULT_TRANSITION: TransitionData = {
  currentHouseValue: 4500000,
  agentFeePercent: 3,
  documentFee: 7500,
  otherSaleCosts: 0,
  bridgeMonths: 2,
  bridgeLoanRate: 6.5,
  nextHomeOwnershipPct: 100,
};

export const DEFAULT_LOAN: LoanData = {
  arslonn: 600000,
  eksisterendeGjeld: 0,
  egenkapital: 500000,
  laanebelop: 3000000,
  rente: 5.5,
  nedbetalingstid: 25,
  termingebyr: 50,
  etableringsgebyr: 0,
  betingetLaan: 2500000,
  kjoepesum: 3500000,
  gyldigTil: '1. jan 2027',
};

export const DEFAULT_PENSION: Pension = {
  otpBalance: 0,
  otpEmployerPct: 5,
  otpEmployeePct: 0,
  otpGrowthRate: 5,
  otpIncludesBonuses: false,
  otpIncludesOvertime: false,
  ipsBalance: 0,
  pkbBalance: 0,
  ipsAnnualContribution: 0,
  ipsGrowthRate: 7,
  birthYear: 0,
  retirementAge: 67,
  folketrygdBeholdning: 0,
  folketrygdSingle: true,
  pensionPayoutYears: 10,
  afpEligible: false,
  otpAutoPost: false,
  ipsAutoPost: false,
};

// Single source of the persisted-field list (§8.10). The object-field defaults
// (reused as sanitize schemas and by pages) are injected from the DEFAULT_*
// constants above. Built once at module scope: reads/defaults never change.
export const PAYLOAD_REGISTRY = makePayloadRegistry({
  assets: DEFAULT_ASSETS, loan: DEFAULT_LOAN, pension: DEFAULT_PENSION,
  homeowner: DEFAULT_HOMEOWNER, transition: DEFAULT_TRANSITION, fixedExpenses: DEFAULT_FIXED_EXPENSES,
});

/** The numeric schemas a stored or imported payload is coerced against. */
export const SANITIZE_SCHEMAS = {
  assets: DEFAULT_ASSETS, loan: DEFAULT_LOAN, pension: DEFAULT_PENSION,
  homeowner: DEFAULT_HOMEOWNER, transition: DEFAULT_TRANSITION,
  employerCostConfig: DEFAULT_EMPLOYER_COST_CONFIG, billingConfig: DEFAULT_BILLING_CONFIG,
  // Numeric levers of the second-home assumptions (nullable overrides coerce
  // to their default null via the registry's merge when dropped).
  boligAssumptions: { baseSalaryOverride: 0, bonusAnnual: 0, rentFactorPct: 0, creditFramesOverride: 0, liquidOverride: 0 },
};

/**
 * The load-only steps between sanitizing and applying a stored blob: move a
 * legacy mortgage balance onto assets.houseDebt, start a term saved before the
 * countdown existed from now, and stamp a pension auto-post switched on but
 * never stamped (nothing back-posts).
 */
export function prepareLoadedPayload(sanitized: Partial<ExportPayload>, month: string): Partial<ExportPayload> {
  const data = migrateMortgageBalance(sanitized, month);
  if (data.homeowner) data.homeowner = stampLegacyTerm(data.homeowner, month);
  return stampLoadedPension(data, undefined, DEFAULT_PENSION, month);
}

/**
 * The state the app holds after loading `raw` (FinanceContext.applyPayload with
 * resetMissing). A 'preserve' field absent from `raw` is absent here too: the
 * app then keeps its initial value.
 */
export function loadedState(raw: Partial<ExportPayload>, month: string): Partial<BuiltPayload> {
  const data = prepareLoadedPayload(sanitizePayload(raw, SANITIZE_SCHEMAS), month);
  const out: Partial<Record<PersistedKey, unknown>> = {};
  const setters = new Proxy({}, {
    get: (_t, key: string) => (v: unknown) => { out[key as PersistedKey] = v; },
  }) as PayloadSetters;
  applyPersistedFields(PAYLOAD_REGISTRY, setters, data, true);
  return out as Partial<BuiltPayload>;
}
