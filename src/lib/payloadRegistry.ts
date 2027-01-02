// Declarative payload-field registry (§8.10).
//
// `buildPayload`, `applyPayload`, `getDemoData` and the Settings export used to
// be four hand-synced copies of the same ~44-field list; adding a persisted
// field meant editing every one or it silently dropped from backup/restore
// (CLAUDE.md's documented hazard). This module is the single source of that
// list: one spec per field, carrying the resetMissing group, the demo-mode
// classification, the read (guard + coerce/transform), and the reset default.
//
// Exhaustiveness is compiler-enforced: the registry, the setter map and the
// built payload are all typed over `PersistedKey`, so a newly-added
// `ExportPayload` field FAILS TO COMPILE until it is registered everywhere.
//
// Pure and React-free on purpose (CLAUDE.md "pure logic in src/lib with tests"):
// FinanceContext binds the React state setters to the keys, and the round-trip
// tests exercise this module directly.
import { sanitizeBilledHours } from './billing';
import { sanitizeBufferEarmarks } from './bufferEarmarks';
import { readForeignPensions } from './foreignPension';
import type { ExportPayload, Pension } from '../context/FinanceContext';
import { DEFAULT_EMPLOYER_COST_CONFIG, DEFAULT_BILLING_CONFIG } from './employerCost';
import { DEFAULT_FORECAST_ASSUMPTIONS } from './forecastProjection';
import { DEFAULT_BOLIG_ASSUMPTIONS } from './secondHome';
import { CIVIL_STATUSES, DEFAULT_PROFILE, type Profile } from './profile';
import { DEFAULT_CAPACITY_OVERRIDES } from './capacityOverrides';
import { sanitizeOutlayFields } from './outlays';
import { dedupeBankTransactions, dropMixedFormatTwins } from './bankDedup';
import { migrateSavingsAccounts, migrateSnapshotSavings, partitionSavings, mergeStoredSavings } from './savingsMigration';
import { sanitizeCoOwners, sanitizeSnapshotCoOwners } from './ownership';
import { sanitizeTaxCard } from './forskuddstrekk';
import { sanitizeSkatteetatenData } from './skatteetaten/model';
import { sanitizeCompanyModel, DEFAULT_COMPANY_MODEL } from './company/companyCost';
import { coerceNumber } from './sanitizePayload';
import { EMPTY_HOLDINGS, sanitizeHoldings } from './holdings/model';
import { isPortfolioAccountType, portfolioAccountFields } from './holdings/askRoom';
import { isIsoDay } from './holdings/dates';
import { EMPTY_COMPANIES, sanitizeCompanies } from './company/companies';
import { EMPTY_REMINDERS, sanitizeReminders } from './reminders';
import { sanitizeTouched } from './provenance';

// Every persisted field. `currentMonth` is view state — added by the callers
// that need it, never built here — so it is the one `ExportPayload` key excluded.
export type PersistedKey = Exclude<keyof ExportPayload, 'currentMonth'>;

// State values are never `undefined` (each has a concrete default), so a field's
// applied value is its payload type minus `undefined`. `null` is deliberately
// KEPT: the manual-override fields use it as a meaningful value ("auto"), which
// must round-trip rather than read as absent.
type FieldValue<K extends PersistedKey> = Exclude<ExportPayload[K], undefined>;

// Sentinel returned by a read when the field isn't meaningfully present in the
// blob (distinct from a legitimately-falsy value like `0` or `''`).
export const ABSENT: unique symbol = Symbol('payload-absent');
export type Absent = typeof ABSENT;

// resetMissing behaviour. 'reset' fields drop to their `default` when absent on
// load (state is fresh); 'preserve' fields are only ever applied when present,
// never reset — the sole difference between the load and import callers.
export type FieldGroup = 'reset' | 'preserve';

// Demo-mode contract (finding 2.5): 'personal' fields MUST be set by getDemoData
// so no real value leaks into a demo; 'preference' fields are deliberately left
// as the presenter's (language, currency, region, nav, dismissed nudges).
export type DemoClass = 'personal' | 'preference';

export type FieldRead<K extends PersistedKey> = (data: Partial<ExportPayload>) => FieldValue<K> | Absent;

export interface FieldSpec<K extends PersistedKey = PersistedKey> {
  group: FieldGroup;
  demo: DemoClass;
  read: FieldRead<K>;
  /** Applied when a 'reset' field is absent on load. Unused for 'preserve'. */
  default?: FieldValue<K>;
}

export type PayloadRegistry = { [K in PersistedKey]: FieldSpec<K> };
export type PayloadSetters = { [K in PersistedKey]: (value: FieldValue<K>) => void };
/** A fully-populated snapshot of every persisted field (what buildPayload emits). */
export type BuiltPayload = { [K in PersistedKey]: FieldValue<K> };

// ── Read combinators (pure, unit-tested) ────────────────────────────────────
// Each mirrors exactly one guard shape from the old applyPayload if-chain.

/** `data.x !== undefined` */
export const whenDefined = <K extends PersistedKey>(key: K): FieldRead<K> =>
  (data) => { const v = data[key]; return v === undefined ? ABSENT : (v as FieldValue<K>); };

/** `if (data.x)` — truthy. Note arrays (incl. empty `[]`) are truthy, matching the original. */
export const whenTruthy = <K extends PersistedKey>(key: K): FieldRead<K> =>
  (data) => { const v = data[key]; return v ? (v as FieldValue<K>) : ABSENT; };

/** `typeof data.x === 'boolean'` */
export const whenBoolean = <K extends PersistedKey>(key: K): FieldRead<K> =>
  (data) => { const v = data[key]; return typeof v === 'boolean' ? (v as FieldValue<K>) : ABSENT; };

/** `typeof data.x === 'string'` */
export const whenString = <K extends PersistedKey>(key: K): FieldRead<K> =>
  (data) => { const v = data[key]; return typeof v === 'string' ? (v as FieldValue<K>) : ABSENT; };

/** `typeof data.x === 'number'` */
export const whenNumber = <K extends PersistedKey>(key: K): FieldRead<K> =>
  (data) => { const v = data[key]; return typeof v === 'number' ? (v as FieldValue<K>) : ABSENT; };

/** `Array.isArray(data.x)` */
export const whenArray = <K extends PersistedKey>(key: K): FieldRead<K> =>
  (data) => { const v = data[key]; return Array.isArray(v) ? (v as FieldValue<K>) : ABSENT; };

/** `data.x === a || data.x === b` — a small allow-list (region). */
export const whenOneOf = <K extends PersistedKey>(key: K, allowed: readonly FieldValue<K>[]): FieldRead<K> =>
  (data) => { const v = data[key]; return allowed.includes(v as FieldValue<K>) ? (v as FieldValue<K>) : ABSENT; };

/** `if (data.x) set({ ...DEFAULT, ...data.x })` — truthy guard, merge over a default. */
export const mergedWith = <K extends PersistedKey>(key: K, base: FieldValue<K>): FieldRead<K> =>
  (data) => { const v = data[key]; return v ? ({ ...(base as object), ...(v as object) } as FieldValue<K>) : ABSENT; };

/** Optional `assets.bsuTotalDeposited`: a finite, non-negative amount is kept
 *  (a numeric string coerced), anything else is dropped so the BSU lifetime
 *  room falls back to the balance. Absent stays absent. */
function readBsuTotalDeposited(v: unknown): { bsuTotalDeposited?: number } {
  const n = coerceNumber(v);
  return n !== undefined && n >= 0 ? { bsuTotalDeposited: n } : {};
}

/** The pension merged over its default. A row of pension from abroad the server would
 *  refuse (`isForeignPensions` in server/payload.js) is repaired or dropped here. */
const readPension = (base: Pension): FieldRead<'pension'> => (data) => {
  const p = mergedWith('pension', base)(data);
  return p === ABSENT || p.foreignPensions === undefined
    ? p : { ...p, foreignPensions: readForeignPensions(p.foreignPensions) };
};

/** The profile with its spouse fields (src/lib/spouse.ts) as the server accepts
 *  them (`isProfile` in server/payload.js), or left out: a bad one from a
 *  hand-edited backup would else make it refuse every save. */
function readProfile({ civilStatus, spouseNetWealth, interestSharePct, ...rest }: Profile): Profile {
  const wealth = coerceNumber(spouseNetWealth);
  const pct = coerceNumber(interestSharePct);
  return {
    ...rest,
    ...(civilStatus && CIVIL_STATUSES.includes(civilStatus) ? { civilStatus } : {}),
    ...(wealth !== undefined ? { spouseNetWealth: wealth } : {}),
    ...(pct !== undefined && pct >= 0 && pct <= 100 ? { interestSharePct: pct } : {}),
  };
}

/** Optional `assets.bsuUsed`: only `true` is kept. Anything else (false, a
 *  string, null) reads as not used and is dropped, so absent stays absent. */
const readBsuUsed = (v: unknown): { bsuUsed?: true } => (v === true ? { bsuUsed: true } : {});

/** Optional `assets.portfolioAccountType`, `assets.portfolioDeposits` and the day
 *  they were typed in: a known type, a finite, non-negative amount and a real day are kept, anything else reads as not
 *  entered and is dropped, so absent stays absent. */
function readPortfolioAccount(type: unknown, deposits: unknown, asOf: unknown) {
  const kr = coerceNumber(deposits);
  return portfolioAccountFields(isPortfolioAccountType(type) ? type : undefined, kr !== undefined && kr >= 0 ? kr : undefined, isIsoDay(asOf) ? asOf : undefined);
}

// The object defaults live in FinanceContext (also imported by pages and used as
// sanitize schemas), so they are injected rather than moved — keeping this module
// free of any value import from the context (no import cycle).
/** The monthly income a new user starts with, until a salary or their own income is in. */
export const EXAMPLE_INCOME = 55000;

export interface PayloadDefaults {
  assets: FieldValue<'assets'>;
  loan: FieldValue<'loan'>;
  pension: FieldValue<'pension'>;
  homeowner: FieldValue<'homeowner'>;
  transition: FieldValue<'transition'>;
  fixedExpenses: FieldValue<'fixedExpenses'>;
}

/**
 * Build the field registry. Every read/default/group/demo here reproduces the
 * corresponding line of the original applyPayload/buildPayload verbatim; the
 * `{ [K in PersistedKey]: FieldSpec<K> }` return type is what makes the list
 * exhaustive at compile time.
 */
export function makePayloadRegistry(d: PayloadDefaults): PayloadRegistry {
  return {
    // ── Group A: default-on-absent (load) / leave-on-absent (import) ──
    income: { group: 'reset', demo: 'personal', read: whenDefined('income'), default: EXAMPLE_INCOME },
    monthlyIncomes: { group: 'reset', demo: 'personal', read: whenDefined('monthlyIncomes'), default: {} },
    savingsMonthOverrides: { group: 'reset', demo: 'personal', read: whenDefined('savingsMonthOverrides'), default: {} },
    payslips: { group: 'reset', demo: 'personal', read: whenDefined('payslips'), default: {} },
    netWorthHistory: { group: 'reset', demo: 'personal', read: whenDefined('netWorthHistory'), default: {} },
    netWorthHistoryDeductions: { group: 'reset', demo: 'personal', read: whenDefined('netWorthHistoryDeductions'), default: {} },
    balanceSnapshots: {
      group: 'reset', demo: 'personal', default: {},
      read: (data) => (data.balanceSnapshots !== undefined
        ? sanitizeSnapshotCoOwners(migrateSnapshotSavings(data.balanceSnapshots))
        : ABSENT),
    },
    fixedExpenses: {
      group: 'reset', demo: 'personal', default: d.fixedExpenses,
      read: (data) => (data.fixedExpenses ? partitionSavings(data.fixedExpenses).expenses : ABSENT),
    },
    // Savings used to live inline in `fixedExpenses`, so a stored blob may hold
    // them in either place — both reads run `partitionSavings` over the same
    // input and take opposite halves, which is what makes the split a pure
    // re-filing rather than a data change. ABSENT only when NEITHER key is
    // present, so an import that carries just one of them still applies.
    savings: {
      group: 'reset', demo: 'personal', default: [],
      read: (data) => (data.savings || data.fixedExpenses
        ? mergeStoredSavings(data.savings, data.fixedExpenses)
        : ABSENT),
    },
    dailyTransactions: {
      group: 'reset', demo: 'personal', default: [],
      // A malformed outlay mark is dropped, so the row reads as an open outlay.
      read: (data) => (data.dailyTransactions ? dropMixedFormatTwins(dedupeBankTransactions(sanitizeOutlayFields(data.dailyTransactions))) : ABSENT),
    },
    deletedBankIds: { group: 'reset', demo: 'preference', read: whenDefined('deletedBankIds'), default: [] },
    deletedBankTombstones: { group: 'reset', demo: 'preference', read: whenDefined('deletedBankTombstones'), default: [] },
    accountLabels: { group: 'reset', demo: 'personal', read: whenDefined('accountLabels'), default: {} },
    categoryRules: { group: 'reset', demo: 'personal', read: whenDefined('categoryRules'), default: [] },
    labelRules: { group: 'reset', demo: 'personal', read: whenDefined('labelRules'), default: [] },
    transferRules: { group: 'reset', demo: 'personal', read: whenDefined('transferRules'), default: [] },
    outlayRules: { group: 'reset', demo: 'personal', read: whenDefined('outlayRules'), default: [] },
    categoryBudgets: { group: 'reset', demo: 'personal', read: whenDefined('categoryBudgets'), default: {} },
    debts: { group: 'reset', demo: 'personal', read: whenTruthy('debts'), default: [] },
    assets: {
      group: 'reset', demo: 'personal', default: d.assets,
      read: (data) => {
        if (!data.assets) return ABSENT;
        const { bsuTotalDeposited, bsuUsed, portfolioAccountType, portfolioDeposits, portfolioDepositsAsOf, ...a } = data.assets;
        return {
          ...d.assets, ...a, savings: 0, savingsAccounts: migrateSavingsAccounts(a),
          // Absent stays absent, so loading an older blob doesn't dirty it.
          ...(a.coOwners !== undefined ? { coOwners: sanitizeCoOwners(a.coOwners) } : {}),
          ...(a.bufferEarmarks !== undefined ? { bufferEarmarks: sanitizeBufferEarmarks(a.bufferEarmarks) } : {}),
          ...readBsuTotalDeposited(bsuTotalDeposited),
          ...readBsuUsed(bsuUsed),
          ...readPortfolioAccount(portfolioAccountType, portfolioDeposits, portfolioDepositsAsOf),
        };
      },
    },
    loan: { group: 'reset', demo: 'personal', read: whenTruthy('loan'), default: d.loan },
    pension: { group: 'reset', demo: 'personal', read: readPension(d.pension), default: d.pension },
    recurringTemplates: { group: 'reset', demo: 'personal', read: whenDefined('recurringTemplates'), default: [] },
    housingMode: { group: 'reset', demo: 'personal', read: whenOneOf('housingMode', ['first_buyer', 'homeowner', 'transitioning']), default: 'first_buyer' },
    homeowner: { group: 'reset', demo: 'personal', read: mergedWith('homeowner', d.homeowner), default: d.homeowner },
    transition: { group: 'reset', demo: 'personal', read: mergedWith('transition', d.transition), default: d.transition },
    employerCostConfig: {
      group: 'reset', demo: 'personal', default: DEFAULT_EMPLOYER_COST_CONFIG,
      read: mergedWith('employerCostConfig', DEFAULT_EMPLOYER_COST_CONFIG),
    },
    billingConfig: {
      group: 'reset', demo: 'personal', default: DEFAULT_BILLING_CONFIG,
      read: mergedWith('billingConfig', DEFAULT_BILLING_CONFIG),
    },
    // Company model behind the employer-cost page's Avansert mode. A malformed
    // model is repaired to a valid one, not dropped.
    companyModel: {
      group: 'reset', demo: 'personal', default: DEFAULT_COMPANY_MODEL,
      read: (data) => (data.companyModel === undefined ? ABSENT : sanitizeCompanyModel(data.companyModel)),
    },
    // Broker holdings (src/lib/holdings). A malformed blob is repaired, not dropped.
    holdings: {
      group: 'reset', demo: 'personal', default: EMPTY_HOLDINGS,
      read: (data) => (data.holdings === undefined ? ABSENT : sanitizeHoldings(data.holdings)),
    },
    // Companies the user owns (src/lib/company/companies). A malformed blob is repaired, not dropped.
    companies: {
      group: 'reset', demo: 'personal', default: EMPTY_COMPANIES,
      read: (data) => (data.companies === undefined ? ABSENT : sanitizeCompanies(data.companies)),
    },
    // Legacy blobs pre-date this flag — absent → treated as onboarded (true) on
    // load so existing users never re-trigger the first-run tour.
    onboardingCompleted: { group: 'reset', demo: 'preference', read: whenBoolean('onboardingCompleted'), default: true },
    assumptionsNudgeDismissed: { group: 'reset', demo: 'preference', read: whenBoolean('assumptionsNudgeDismissed'), default: false },
    incomeReminderDismissedMonth: { group: 'reset', demo: 'preference', read: whenString('incomeReminderDismissedMonth'), default: '' },
    conservativeNudgeDismissedMonth: { group: 'reset', demo: 'preference', read: whenString('conservativeNudgeDismissedMonth'), default: '' },
    payday: { group: 'reset', demo: 'preference', read: whenNumber('payday'), default: 0 },
    // Import reminder settings (src/lib/reminders). Bad values are repaired, not dropped.
    reminders: {
      group: 'reset', demo: 'preference', default: EMPTY_REMINDERS,
      read: (data) => (data.reminders === undefined ? ABSENT : sanitizeReminders(data.reminders)),
    },
    aiContext: { group: 'reset', demo: 'personal', read: whenString('aiContext'), default: '' },
    profile: { group: 'preserve', demo: 'personal', read: (data) => (data.profile ? { ...DEFAULT_PROFILE, ...readProfile(data.profile) } : ABSENT) },
    // Manual overrides of an auto-derived figure. `null` means "follow auto" and
    // is a real value, so these read with `whenDefined` (not `whenTruthy`, which
    // would swallow both null and a legitimate 0).
    capacityOverrides: {
      group: 'reset', demo: 'personal', default: DEFAULT_CAPACITY_OVERRIDES,
      read: mergedWith('capacityOverrides', DEFAULT_CAPACITY_OVERRIDES),
    },
    employerSalaryOverride: { group: 'reset', demo: 'personal', read: whenDefined('employerSalaryOverride'), default: null },
    // Budget suggestion dismissals — user judgements ("this is not a recurring
    // bill"), grouped with the other dismissal flags above.
    dismissedLinkSuggestions: { group: 'reset', demo: 'preference', read: whenArray('dismissedLinkSuggestions'), default: [] },
    dismissedRecurringSuggestions: { group: 'reset', demo: 'preference', read: whenArray('dismissedRecurringSuggestions'), default: [] },
    transferHintDismissed: { group: 'reset', demo: 'preference', read: whenBoolean('transferHintDismissed'), default: false },
    // Whether a projected month adds assumed growth to the automated transfers.
    // A preference, not personal data, so a demo keeps the presenter's choice.
    projectionIncludeGrowth: { group: 'reset', demo: 'preference', read: whenBoolean('projectionIncludeGrowth'), default: false },
    // Pre-feature blobs have no flag — absent → true on load, so the fixed-expense
    // destinations that already posted before the master switch existed keep working.
    automationEnabled: { group: 'reset', demo: 'preference', read: whenBoolean('automationEnabled'), default: true },
    // The fields the user has set or confirmed, with the month (src/lib/provenance.ts).
    // Older blobs have none: provenance then falls back to the value check.
    touched: {
      group: 'reset', demo: 'personal', default: {},
      read: (data) => (data.touched === undefined ? ABSENT : (sanitizeTouched(data.touched) ?? {})),
    },

    // ── Group B: apply only when present (identical on load + import) ──
    lang: { group: 'preserve', demo: 'preference', read: whenTruthy('lang') },
    savingsTargetPercent: { group: 'preserve', demo: 'personal', read: whenDefined('savingsTargetPercent') },
    growthReturnRate: { group: 'preserve', demo: 'preference', read: whenDefined('growthReturnRate') },
    forecastAssumptions: { group: 'preserve', demo: 'preference', read: mergedWith('forecastAssumptions', DEFAULT_FORECAST_ASSUMPTIONS) },
    houseGrowthRate: { group: 'preserve', demo: 'preference', read: whenDefined('houseGrowthRate') },
    cashGrowthRate: { group: 'preserve', demo: 'preference', read: whenDefined('cashGrowthRate') },
    cryptoGrowthRate: { group: 'preserve', demo: 'preference', read: whenDefined('cryptoGrowthRate') },
    displayCurrency: { group: 'preserve', demo: 'preference', read: whenTruthy('displayCurrency') },
    nokToUsd: { group: 'preserve', demo: 'preference', read: whenDefined('nokToUsd') },
    customCurrencyCode: { group: 'preserve', demo: 'preference', read: whenDefined('customCurrencyCode') },
    customCurrencyRate: { group: 'preserve', demo: 'preference', read: whenDefined('customCurrencyRate') },
    jobs: { group: 'preserve', demo: 'personal', read: whenArray('jobs') },
    salaries: { group: 'preserve', demo: 'personal', read: whenArray('salaries') },
    residences: { group: 'preserve', demo: 'personal', read: whenArray('residences') },
    secondHomeScenarios: { group: 'preserve', demo: 'personal', read: whenArray('secondHomeScenarios') },
    boligAssumptions: {
      group: 'reset', demo: 'personal', default: DEFAULT_BOLIG_ASSUMPTIONS,
      read: mergedWith('boligAssumptions', DEFAULT_BOLIG_ASSUMPTIONS),
    },
    bonuses: { group: 'preserve', demo: 'personal', read: whenArray('bonuses') },
    overtime: { group: 'preserve', demo: 'personal', read: whenArray('overtime') },
    hoursSnapshots: { group: 'preserve', demo: 'personal', read: whenArray('hoursSnapshots') },
    billedHours: { group: 'preserve', demo: 'personal', read: (data) => (Array.isArray(data.billedHours) ? sanitizeBilledHours(data.billedHours) : ABSENT) },
    goals: { group: 'preserve', demo: 'personal', read: whenArray('goals') },
    savingsAllocations: { group: 'preserve', demo: 'personal', read: whenArray('savingsAllocations') },
    region: { group: 'preserve', demo: 'preference', read: whenOneOf('region', ['no', 'generic']) },
    customTaxRatePct: { group: 'preserve', demo: 'preference', read: whenNumber('customTaxRatePct') },
    // `null` = no skattekort entered. A malformed card reads as null, not absent.
    taxCard: {
      group: 'reset', demo: 'personal', default: null,
      read: (data) => (data.taxCard === undefined ? ABSENT : sanitizeTaxCard(data.taxCard)),
    },
    // `null` = nothing imported from Skatteetaten. A malformed value reads as null.
    skatteetaten: {
      group: 'reset', demo: 'personal', default: null,
      read: (data) => (data.skatteetaten === undefined ? ABSENT : sanitizeSkatteetatenData(data.skatteetaten)),
    },
    // Migrate the pre-rename '/loan' path to '/bolig' so a hidden tab stays hidden.
    hiddenNavItems: {
      group: 'preserve', demo: 'preference',
      read: (data) => (Array.isArray(data.hiddenNavItems)
        ? (data.hiddenNavItems.map((p) => (p === '/loan' ? '/bolig' : p)))
        : ABSENT),
    },
  };
}

/** The persisted-field key list, derived from a registry (single source). */
export function persistedKeys(registry: PayloadRegistry): PersistedKey[] {
  return Object.keys(registry) as PersistedKey[];
}

// Apply one field: set the read value if present, else reset a 'reset' field to
// its default when the caller asked (load). Type-erased on purpose — per-field
// types are checked where the registry and setters are defined; the loop can't
// re-correlate the K across the two maps.
function applyOne(spec: FieldSpec, set: (v: unknown) => void, data: Partial<ExportPayload>, resetMissing: boolean): void {
  const v = spec.read(data);
  if (v !== ABSENT) set(v);
  else if (resetMissing && spec.group === 'reset') set(spec.default);
}

/**
 * Apply a sanitized blob to the bound setters. `resetMissing` true = load (fresh
 * state, absent 'reset' fields drop to default); false = import/demo (absent
 * fields keep their current value). This is the whole of applyPayload's body.
 */
export function applyPersistedFields(
  registry: PayloadRegistry,
  setters: PayloadSetters,
  data: Partial<ExportPayload>,
  resetMissing: boolean,
): void {
  for (const key of persistedKeys(registry)) {
    applyOne(registry[key], setters[key] as (v: unknown) => void, data, resetMissing);
  }
}

/** Project a full state snapshot to the persisted payload (buildPayload's core). */
export function derivePayload(registry: PayloadRegistry, values: BuiltPayload): ExportPayload {
  const out = {} as Record<PersistedKey, unknown>;
  for (const key of persistedKeys(registry)) out[key] = values[key];
  return out as ExportPayload;
}
