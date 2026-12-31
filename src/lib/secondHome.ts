/**
 * Second-home (sekundærbolig) economics: buy-to-rent cashflow and
 * renovate-and-refinance (BRRR), with the Norwegian tax picture a rental
 * secondary home triggers — rental-income tax, mortgage interest deduction,
 * wealth tax (formuesskatt) and capital gains on a future sale.
 *
 * Pure and React-free (CLAUDE.md: money math lives in src/lib with tests).
 * Reuses the shared mortgage helpers rather than re-deriving amortization, and
 * pulls the 22% capital-income rate from `TAX_PARAMS` so it tracks the tax year.
 *
 * Rules encoded (utlånsforskriften + skatt, 2025/2026):
 *   • total debt ≤ 5× gross income, LTV/equity handled by the shared borrowing
 *     helpers; the scenario carries its own `equityShare` (bank practice ~25% for
 *     a secondary home — the regulation floor of 10% is not the binding number).
 *   • rent: `calcRentTax` (skatteloven §§ 5-1, 6-1 and 7-2). Loan interest is
 *     deductible whether or not the rent is taxed (§ 6-40), and is counted there
 *     once. A loss lowers the tax on other income (`taxOnNet`).
 *   • formuesskatt: `calcWealthTaxChange` on the household's own balances, or a
 *     marginal rate the user gives (§ 4-10).
 *   • sale: 22% on (sale − purchase − improvements − sale costs), unless the owner
 *     has lived there long enough (`calcSaleExemption`, §§ 9-3 and 9-4).
 *
 * "Skatte-ABC" below is Skatteetaten's handbook, edition 2025/2026.
 */
import { calcAmortizationSchedule, calcDebtToIncome, MAX_DEBT_TO_INCOME, STRESS_TEST_ADD_PCT, type LoanType } from './calculations';
import {
  calcNorwegianTax, calcWealthTax, lettingTaxParams, rentefradragRatePct, valuePrimaryHome, wealthTaxParams,
  type WealthTaxComponents,
} from './norwegianTax';
import { lendingDebtTotal } from './debt';
import type { Debt } from '../context/FinanceContext';

/** Capital-income rate (skatt på alminnelig inntekt), as a percent — 22 today. The
 *  same rate rentefradrag uses; resolved per call so it follows the tax year. */
export const capitalIncomeRatePct = (year?: number): number => rentefradragRatePct(year);

/** Stress-test floor the lending rule requires: contract rate +3pp, minimum 7%. */
export const STRESS_TEST_MIN_PCT = 7;

/**
 * Share of gross rent a bank typically credits toward the 5×-income cap. Banks
 * vary a lot here (and many exclude rent from the *subject* property entirely, or
 * for a property with no letting history), so this is only a default the user can
 * adjust — not a guarantee. ~0.85 approximates the common "10 of 12 months" haircut.
 */
export const DEFAULT_RENTAL_BANK_FACTOR = 0.85;

export type SecondHomeStrategy = 'rent' | 'brrr';

/** How the owner uses the home: only lets it, lives there (the permanent home, not
 *  a commuter home: Skatte-ABC B-17-4.2), or uses it as a holiday home. */
export type HomeUse = 'let' | 'own' | 'holiday';
/** Each tenancy: 30 days or more, or shorter (§ 7-2). */
export type LetTerm = 'long' | 'short';
/** What an owner who lives there lets: a part, or all of it while they are away. */
export type LetScope = 'part' | 'whole';

/** The values each own-use field takes; also in server/payload.js, which checks them on save. */
export const HOME_USE_VALUES = { homeUse: ['let', 'own', 'holiday'], letTerm: ['long', 'short'], letScope: ['part', 'whole'] } as const;
/** The highest value of each own-use number; the lowest is 0. Also in server/payload.js. */
export const HOME_USE_MAX = { ownSharePct: 100, letMonths: 12, livedMonths: 24, holidayYears: 8 } as const;

export interface SecondHomeScenario {
  id: string;
  name: string;
  strategy: SecondHomeStrategy;
  // Purchase
  purchasePrice: number;
  dokumentavgiftPct: number;
  tinglysingsgebyr: number;
  otherPurchaseCosts: number;
  // Financing
  equityShare: number; // 0..1 share of price covered by equity
  mortgageRatePct: number;
  termYears: number;
  /** Absent = annuity. */
  loanType?: LoanType;
  // Rental
  monthlyRent: number;
  vacancyPct: number;
  monthlyOperatingCosts: number;
  deductibleCostsAnnual: number; // tax-deductible portion of running costs
  // The owner's own use. All optional; absent = a home that is only let.
  homeUse?: HomeUse;
  letTerm?: LetTerm; // homeUse own; absent = long
  letScope?: LetScope; // homeUse own; absent = part
  ownSharePct?: number; // homeUse own, letScope part: the owner's part by rental value; absent = 50
  letMonths?: number; // homeUse own or holiday: months let a year, 0-12; absent = `letMonthsOf`
  // BRRR
  renovationCost: number;
  afterRepairValue: number;
  refinanceLtvPct: number;
  // Optional ARV estimator inputs (SSB kr/m²). When postcode + size are set the
  // panel can suggest an after-repair value from the kommune's square-metre price.
  arvPostalCode?: string;
  arvSizeSqm?: number;
  // Future sale (capital gains)
  holdYears: number;
  annualAppreciationPct: number;
  saleAgentFeePct: number;
  documentedImprovements: number;
  livedMonths?: number; // months lived there in the last 24 before the sale; absent = `livedMonthsOf`
  holidayYears?: number; // homeUse holiday: years used in the last 8 before the sale; absent = 8
  // Tax context
  marginalWealthTaxPct: number;
  /** true = wealth tax from the household's balances; absent = `marginalWealthTaxPct`. */
  wealthTaxFromBalances?: boolean;
  // Portfolio: when true this property is treated as owned/committed, so its loan
  // stacks into the cumulative-debt / borrowing-headroom picture for the next buy.
  committed?: boolean;
}

/** New-scenario defaults (id + name supplied by the caller). */
export const DEFAULT_SECOND_HOME_SCENARIO: Omit<SecondHomeScenario, 'id' | 'name'> = {
  strategy: 'rent',
  purchasePrice: 4_000_000,
  dokumentavgiftPct: 2.5,
  tinglysingsgebyr: 585,
  otherPurchaseCosts: 0,
  equityShare: 0.25,
  mortgageRatePct: 5.5,
  termYears: 25,
  monthlyRent: 15_000,
  vacancyPct: 5,
  monthlyOperatingCosts: 3_000,
  deductibleCostsAnnual: 36_000,
  renovationCost: 0,
  afterRepairValue: 4_000_000,
  refinanceLtvPct: 75,
  holdYears: 10,
  annualAppreciationPct: 3,
  saleAgentFeePct: 3,
  documentedImprovements: 0,
  // The formuesskatt rate just above the bunnfradrag (1.0 % for 2025 to 2027).
  marginalWealthTaxPct: wealthTaxParams().brackets[0].rate * 100,
  wealthTaxFromBalances: true,
  committed: false,
};

/**
 * Household-level what-if levers for the real-borrowing-capacity check. Seeded
 * from the app's live data (base salary, credit frames, liquid assets) but
 * persisted so they survive a reload. The three `*Override` fields fall back to
 * the live/auto figure when `null`, so a change in the underlying data still
 * flows through until the user pins a value.
 */
export interface BoligAssumptions {
  /** Gross annual base salary; `null` → the app's derived gross income. */
  baseSalaryOverride: number | null;
  bonusAnnual: number;
  includeBonus: boolean;
  /** Share of gross rent the bank credits toward income, as a percent. */
  rentFactorPct: number;
  /** Granted credit frames counted in full; `null` → sum of recorded `creditLimit`s. */
  creditFramesOverride: number | null;
  /** Liquid assets available for the cash need; `null` → the app-derived figure. */
  liquidOverride: number | null;
}

export const DEFAULT_BOLIG_ASSUMPTIONS: BoligAssumptions = {
  baseSalaryOverride: null,
  bonusAnnual: 0,
  includeBonus: false,
  rentFactorPct: Math.round(DEFAULT_RENTAL_BANK_FACTOR * 100),
  creditFramesOverride: null,
  liquidOverride: null,
};

// ── Purchase costs ──────────────────────────────────────────────────────────

export interface PurchaseCosts {
  dokumentavgift: number; // 2.5% of price for a selveier (0 for borettslag)
  tinglysing: number;
  other: number;
  total: number;
}

export function calcPurchaseCosts(
  price: number,
  dokumentavgiftPct: number,
  tinglysingsgebyr: number,
  otherPurchaseCosts: number,
): PurchaseCosts {
  const dokumentavgift = Math.max(0, price) * (Math.max(0, dokumentavgiftPct) / 100);
  const tinglysing = Math.max(0, tinglysingsgebyr);
  const other = Math.max(0, otherPurchaseCosts);
  return { dokumentavgift, tinglysing, other, total: dokumentavgift + tinglysing + other };
}

/** Compound a value forward at an annual percentage over `years`. */
export function projectValue(value: number, annualPct: number, years: number): number {
  return value * Math.pow(1 + annualPct / 100, Math.max(0, years));
}

/** Stress rate the servicing check uses: contract rate +3pp, floored at 7%. */
export function stressRate(mortgageRatePct: number): number {
  return Math.max(STRESS_TEST_MIN_PCT, mortgageRatePct + STRESS_TEST_ADD_PCT);
}

// ── Rental income tax ───────────────────────────────────────────────────────

const within = (v: number | undefined, fallback: number, max: number): number =>
  Math.min(max, Math.max(0, typeof v === 'number' && Number.isFinite(v) ? v : fallback));

const letsAllOfOwn = (s: SecondHomeScenario): boolean => s.homeUse === 'own' && s.letScope === 'whole';

/** Months a year the home is let. A home that is only let has its empty months in `vacancyPct`.
 *  Not given: 2 where the owner uses the home between the lets, else 12. */
export const letMonthsOf = (s: SecondHomeScenario): number => {
  if (s.homeUse !== 'own' && s.homeUse !== 'holiday') return 12;
  return within(s.letMonths, s.homeUse === 'holiday' || letsAllOfOwn(s) ? 2 : 12, 12);
};

/** The owner's own part of the home (0-100 %), by rental value. */
export const ownSharePctOf = (s: SecondHomeScenario): number => within(s.ownSharePct, 50, 100);

/**
 * True when all of the home is let all year. It is then not a home the owner uses
 * that year, whatever they plan: "egen bolig" needs use in a part of the year
 * (Skatte-ABC B-17-4.2.1), a holiday home normal holiday use (B-17-5.2).
 */
export const letAllYear = (s: SecondHomeScenario): boolean =>
  letMonthsOf(s) >= 12 && (s.homeUse === 'holiday' || letsAllOfOwn(s));

/** Why the rent is taxed or not:
 *  - `net`: only let, any length of tenancy. Taxed after costs.
 *  - `netAllYear`: the same, for a home the owner says they use but lets all year.
 *  - `ownHalf`: the owner uses at least half. Tax-free.
 *  - `ownUnderLimit` / `ownOverLimit`: all or most of the owner's home is let, for
 *    up to / over the yearly limit. Tax-free / taxed from the first krone after costs.
 *  - `flatFree` / `flatTaxed`: short lets of the owner's home, or a holiday home, up
 *    to / over the free amount. */
export type RentTaxRule = 'net' | 'netAllYear' | 'ownHalf' | 'ownUnderLimit' | 'ownOverLimit' | 'flatFree' | 'flatTaxed';

export interface RentTax {
  rule: RentTaxRule;
  /** What counts as income before interest: the rent less costs (may be negative), or the taxable part of it. */
  taxableRent: number;
}

/**
 * The rent as taxable income, before interest.
 *
 * - Main rule, §§ 5-1 and 6-1: rent less costs. A home the owner does not live in is
 *   never "egen bolig", so short lets of it follow this rule too.
 * - § 7-2 first paragraph, tenancies of 30 days or more in the owner's home: tax-free
 *   when the owner uses at least half by rental value (a), or when all or most of it is
 *   let for no more than the limit in the year (b). Above the limit all rent is taxable,
 *   not only the part above (Skatte-ABC B-17-4.5).
 * - § 7-2 second paragraph, shorter tenancies in the owner's home and every let of the
 *   owner's holiday home: 85 % of the rent above the free amount. Costs are in the
 *   85 %, so none are deducted (B-17-4.3, B-17-5.4).
 *
 * Not covered: a building with three or more homes and letting run as a business
 * (§ 7-2 third paragraph).
 */
export function calcRentTax(s: SecondHomeScenario, annualRent: number, year?: number): RentTax {
  const rent = Math.max(0, annualRent);
  const net = rent - Math.max(0, s.deductibleCostsAnnual);
  const P = lettingTaxParams(year);
  if (letAllYear(s)) return { rule: 'netAllYear', taxableRent: net };
  if (s.homeUse === 'holiday' || (s.homeUse === 'own' && s.letTerm === 'short')) {
    return rent > P.flatRateFree
      ? { rule: 'flatTaxed', taxableRent: (rent - P.flatRateFree) * P.flatRateShare }
      : { rule: 'flatFree', taxableRent: 0 };
  }
  if (s.homeUse !== 'own') return { rule: 'net', taxableRent: net };
  if (s.letScope !== 'whole' && ownSharePctOf(s) >= 50) return { rule: 'ownHalf', taxableRent: 0 };
  return rent > P.ownHomeLimit
    ? { rule: 'ownOverLimit', taxableRent: net }
    : { rule: 'ownUnderLimit', taxableRent: 0 };
}

/** The user's other income a loss can be deducted from: a yearly salary, and the interest they already deduct (their own mortgage). */
export interface OwnIncome { gross: number; interest: number }

/**
 * Tax on a net amount of ordinary income (alminnelig inntekt). A loss gives a
 * negative tax: it is deducted from other income (§§ 6-1, 6-40 and 9-4). With
 * `own` the saving stops at the tax there is to save on it. The rest is not counted:
 * the part above the income goes to a spouse (§ 6-3 third paragraph) or a later year
 * (§ 14-6), the part inside the personal allowance is lost.
 */
export function taxOnNet(net: number, ratePct: number = capitalIncomeRatePct(), own?: OwnIncome): number {
  const tax = net * (ratePct / 100);
  if (net >= 0 || !own) return tax;
  return Math.max(tax, 0 - calcNorwegianTax(own.gross, 0, undefined, own.interest).inntektsskatt);
}

// ── Rental cashflow (strategy A) ────────────────────────────────────────────

export interface RentalCashflow {
  grossAnnualRent: number;
  effectiveRent: number; // after vacancy
  annualInterest: number; // year-1 interest on the loan
  annualPrincipal: number; // year-1 principal repaid
  annualDebtService: number; // interest + principal
  annualOperatingCosts: number;
  netOperatingIncome: number; // effective rent − operating (pre-financing)
  rentTax: RentTax;
  /** Taxable rent less the loan interest: what the tax below is on. Negative = a loss. */
  taxableNet: number;
  /** Negative = the tax the loss saves on other income. */
  rentalIncomeTax: number;
  preTaxAnnualCashflow: number; // NOI − debt service
  afterTaxAnnualCashflow: number;
  afterTaxMonthlyCashflow: number;
  grossYieldPct: number; // gross rent / price
  netYieldPct: number; // NOI / total property cost (price + purchase costs)
}

/**
 * Year-one rental cashflow at a given loan amount (the down-payment / financing
 * split is the caller's; BRRR passes the refinanced balance). Yields are guarded
 * to 0 when the denominator is non-positive, matching `calcDebtToIncome`.
 * `own` limits what a loss can save (`taxOnNet`).
 */
export function calcRentalCashflow(s: SecondHomeScenario, loanAmount: number, own?: OwnIncome): RentalCashflow {
  const loan = Math.max(0, loanAmount);
  const grossAnnualRent = Math.max(0, s.monthlyRent) * letMonthsOf(s);
  const effectiveRent = grossAnnualRent * (1 - Math.min(1, Math.max(0, s.vacancyPct) / 100));
  const schedule = loan > 0 && s.termYears > 0 ? calcAmortizationSchedule(loan, s.mortgageRatePct, s.termYears, 0, s.loanType) : [];
  const annualInterest = schedule[0]?.interestPaid ?? 0;
  const annualPrincipal = schedule[0]?.principalPaid ?? 0;
  const annualDebtService = annualInterest + annualPrincipal;
  const annualOperatingCosts = Math.max(0, s.monthlyOperatingCosts) * 12;
  const netOperatingIncome = effectiveRent - annualOperatingCosts;
  const rentTax = calcRentTax(s, effectiveRent);
  const taxableNet = rentTax.taxableRent - Math.max(0, annualInterest);
  const rentalIncomeTax = taxOnNet(taxableNet, capitalIncomeRatePct(), own);
  const preTaxAnnualCashflow = netOperatingIncome - annualDebtService;
  const afterTaxAnnualCashflow = preTaxAnnualCashflow - rentalIncomeTax;
  const totalPropertyCost =
    Math.max(0, s.purchasePrice) +
    calcPurchaseCosts(s.purchasePrice, s.dokumentavgiftPct, s.tinglysingsgebyr, s.otherPurchaseCosts).total;
  return {
    grossAnnualRent,
    effectiveRent,
    annualInterest,
    annualPrincipal,
    annualDebtService,
    annualOperatingCosts,
    netOperatingIncome,
    rentTax,
    taxableNet,
    rentalIncomeTax,
    preTaxAnnualCashflow,
    afterTaxAnnualCashflow,
    afterTaxMonthlyCashflow: afterTaxAnnualCashflow / 12,
    grossYieldPct: s.purchasePrice > 0 ? (grossAnnualRent / s.purchasePrice) * 100 : 0,
    netYieldPct: s.purchasePrice > 0 && totalPropertyCost > 0 ? (netOperatingIncome / totalPropertyCost) * 100 : 0,
  };
}

// ── Wealth tax (formuesskatt) marginal impact ───────────────────────────────

export interface WealthTaxImpact {
  addedTaxableWealth: number; // 100% market value − loan debt (can be negative)
  marginalWealthTax: number; // taxed only on positive added wealth
}

export type WealthValueRule = 'secondary' | 'primary' | 'holiday';

/**
 * How the home is valued for wealth tax (§ 4-10): a home the owner does not live in as a
 * secondary home, their permanent home as the primary one, a cabin as a holiday home. A
 * cabin stays one when it is let all year: the kind of building decides, not the use
 * (Skatte-ABC B-11-2.5). So a year-round home used for holidays is a secondary home; the
 * app does not ask, and the page says so.
 */
export function wealthRuleOf(s: SecondHomeScenario): WealthValueRule {
  if (s.homeUse === 'holiday') return 'holiday';
  return s.homeUse === 'own' && !letAllYear(s) ? 'primary' : 'secondary';
}

/** The wealth-tax value: 100 % of market value, the primary-home value, or the most a holiday home can be valued at. */
export function wealthValueOf(s: SecondHomeScenario, marketValue: number): number {
  const value = Math.max(0, marketValue);
  switch (wealthRuleOf(s)) {
    case 'primary': return valuePrimaryHome(value);
    case 'holiday': return value * wealthTaxParams().holidayHomeMaxRate;
    default: return value;
  }
}

/**
 * Marginal formuesskatt from adding this property at its wealth-tax value
 * (`wealthValueOf`), net of its mortgage debt. The marginal rate is user-supplied
 * (assumes the household is already above the bunnfradrag, so every added krone is
 * taxed).
 */
export function calcWealthTaxImpact(
  marketValue: number,
  loanBalance: number,
  marginalRatePct: number,
): WealthTaxImpact {
  const addedTaxableWealth = Math.max(0, marketValue) - Math.max(0, loanBalance);
  return {
    addedTaxableWealth,
    marginalWealthTax: Math.max(0, addedTaxableWealth) * (Math.max(0, marginalRatePct) / 100),
  };
}

/** Today's balances (`secondHomeHousehold`, wealthTax.ts): the user's own, and what a purchase
 *  can be paid with and moves. */
export interface Household extends WealthTaxComponents {
  /** The part of `otherAssets` that is money in the bank. */
  cash: number;
  /** The part of `shares` that can be sold: not unlisted companies. */
  funds: number;
  /** All of today's home, and the spouse's part (0..1) of it. */
  homeValue: number;
  spouseHomeShare: number;
}

/**
 * The change in the household's yearly wealth tax when the home is bought: `calcWealthTax`
 * on today's balances and on the balances after the purchase. For
 * spouses it is the couple's joint tax, so it does not matter who of them owns the home.
 *
 * - The user's own money (price, costs and renovation less the loan) leaves the bank first,
 *   then the funds. What they do not have there counts as debt.
 * - One household has one primary home (§ 4-10). When the owner moves in, today's home
 *   becomes a secondary home at 100 %, also the part the spouse owns: it is in their net
 *   wealth at the primary-home value, so the difference is added.
 */
export function calcWealthTaxChange(s: SecondHomeScenario, today: Household): number {
  const { cash, funds, homeValue, spouseHomeShare, ...balances } = today;
  const before = calcWealthTax(balances);
  const { loan, marketValue } = scenarioBalances(s);
  const outlay = Math.max(0, s.purchasePrice)
    + calcPurchaseCosts(s.purchasePrice, s.dokumentavgiftPct, s.tinglysingsgebyr, s.otherPurchaseCosts).total
    + (s.strategy === 'brrr' ? Math.max(0, s.renovationCost) : 0);
  const ownMoney = outlay - loan; // negative when a refinancing pays out more than was put in
  const fromCash = Math.min(Math.max(0, cash), ownMoney);
  const fromFunds = Math.min(Math.max(0, funds), ownMoney - fromCash);
  const movesIn = wealthRuleOf(s) === 'primary';
  const spouseRise = movesIn ? (Math.max(0, homeValue) - valuePrimaryHome(homeValue)) * spouseHomeShare : 0;
  const after = calcWealthTax({
    ...balances,
    ...(movesIn ? { primaryHomeValue: marketValue, primaryHomeShare: 1 } : {}),
    shares: today.shares - fromFunds,
    otherAssets: today.otherAssets - fromCash + (movesIn ? Math.max(0, today.primaryHomeValue) : wealthValueOf(s, marketValue)),
    debt: today.debt + loan + (ownMoney - fromCash - fromFunds),
    // An unknown spouse is taken as equal to the user before the purchase, not after it.
    spouse: before.couple && { netWealth: before.couple.spouseNetWealth + spouseRise },
  });
  return (after.couple ?? after).tax - (before.couple ?? before).tax;
}

// ── Sale ────────────────────────────────────────────────────────────────────

/** Months lived there in the last 24 before the sale; never more than the time owned. Not
 *  given: all of it for the owner's home, less the months all of it is let. A short absence
 *  does not stop the time (Skatte-ABC B-15-4.3.8), so the user can give more. */
export const livedMonthsOf = (s: SecondHomeScenario): number => {
  const owned = Math.min(24, Math.max(0, s.holdYears) * 12);
  const lived = s.homeUse !== 'own' ? 0 : letsAllOfOwn(s) ? (owned * (12 - letMonthsOf(s))) / 12 : owned;
  return Math.min(within(s.livedMonths, lived, 24), owned);
};

/** Years used as the owner's holiday home in the last 8 before the sale; never more than the time owned. */
export const holidayYearsOf = (s: SecondHomeScenario): number =>
  Math.min(within(s.holidayYears, letAllYear(s) ? 0 : 8, 8), Math.max(0, s.holdYears));

/** Why a gain is taxed or not. `taxable` / `holidayTaxable`: the time rule is not met.
 *  `lived` / `holidayUsed`: it is. `livedShare`: it is, for the owner's part of the home only. */
export type SaleTaxRule = 'taxable' | 'lived' | 'livedShare' | 'holidayTaxable' | 'holidayUsed';

export interface SaleExemption {
  rule: SaleTaxRule;
  /** The part (0..1) of a gain that is tax-free, and of a loss that is not deductible. */
  exemptShare: number;
}

/**
 * The tax-free part of a gain on the sale, § 9-3.
 *
 * - Second paragraph: owned for more than one year, and lived in for at least one of the
 *   last two years before the sale.
 * - Third paragraph: also when the owner used at least half by rental value and let the
 *   rest as a home. With less than half, only the owner's part is tax-free (Skatte-ABC
 *   B-15-3.6.2).
 * - Fourth paragraph, holiday home: owned for more than five years, and used as the
 *   owner's holiday home for at least five of the last eight.
 *
 * Time the owner could not live there for work or health also counts (second paragraph
 * letter b), and a commuter home has its own rule (B-15-4.3.9). They need more facts than
 * the app asks for, so the page says so in text.
 */
export function calcSaleExemption(s: SecondHomeScenario): SaleExemption {
  if (s.homeUse === 'holiday') {
    return s.holdYears > 5 && holidayYearsOf(s) >= 5
      ? { rule: 'holidayUsed', exemptShare: 1 }
      : { rule: 'holidayTaxable', exemptShare: 0 };
  }
  if (!(s.holdYears > 1 && livedMonthsOf(s) >= 12)) return { rule: 'taxable', exemptShare: 0 };
  const share = s.homeUse === 'own' && s.letScope !== 'whole' ? ownSharePctOf(s) : 100;
  return share >= 50 ? { rule: 'lived', exemptShare: 1 } : { rule: 'livedShare', exemptShare: share / 100 };
}

export interface CapitalGains {
  salePrice: number;
  saleCosts: number; // agent fee
  gain: number; // may be negative
  /** Negative = the tax a deductible loss saves (§ 9-4); what one year's income cannot use is carried forward. */
  tax: number;
  netProceeds: number; // sale price − sale costs − tax (before mortgage payoff)
}

export function calcPropertyCapitalGains(
  salePrice: number,
  purchasePrice: number,
  purchaseCosts: number,
  documentedImprovements: number,
  saleAgentFeePct: number,
  ratePct: number = capitalIncomeRatePct(),
  exemptShare: number = 0,
): CapitalGains {
  const price = Math.max(0, salePrice);
  const saleCosts = price * (Math.max(0, saleAgentFeePct) / 100);
  const gain =
    price -
    Math.max(0, purchasePrice) -
    Math.max(0, purchaseCosts) -
    Math.max(0, documentedImprovements) -
    saleCosts;
  const tax = exemptShare >= 1 ? 0 : taxOnNet(gain * (1 - exemptShare), ratePct);
  return { salePrice: price, saleCosts, gain, tax, netProceeds: price - saleCosts - tax };
}

// ── BRRR: renovate & refinance (strategy B) ─────────────────────────────────

export interface BrrrResult {
  purchaseCosts: number;
  initialEquity: number; // price × equityShare (cash down)
  initialLoan: number; // price − initialEquity
  renovation: number;
  cashInvested: number; // equity + purchase costs + renovation (out of pocket)
  totalInvested: number; // price + purchase costs + renovation
  arv: number; // after-repair value
  maxRefiLoan: number; // arv × refinanceLtvPct
  cashOut: number; // pulled out on refinance (floored ≥0)
  capitalLeftIn: number; // cash still tied up after cash-out (floored ≥0)
  postRefiLtvPct: number;
}

/**
 * Buy → renovate → revalue (ARV) → refinance up to the bank's LTV cap and pull
 * equity back out. `cashOut` is the extra borrowing beyond the original loan;
 * `capitalLeftIn` is the out-of-pocket cash that couldn't be recovered. Both are
 * floored at 0 (a bank won't hand you more than you invested here).
 */
export function calcBrrr(s: SecondHomeScenario): BrrrResult {
  const price = Math.max(0, s.purchasePrice);
  const purchaseCosts = calcPurchaseCosts(price, s.dokumentavgiftPct, s.tinglysingsgebyr, s.otherPurchaseCosts).total;
  const equityShare = Math.min(1, Math.max(0, s.equityShare));
  const initialEquity = price * equityShare;
  const initialLoan = price - initialEquity;
  const renovation = Math.max(0, s.renovationCost);
  const cashInvested = initialEquity + purchaseCosts + renovation;
  const totalInvested = price + purchaseCosts + renovation;
  const arv = Math.max(0, s.afterRepairValue);
  const maxRefiLoan = arv * (Math.min(100, Math.max(0, s.refinanceLtvPct)) / 100);
  const cashOut = Math.max(0, maxRefiLoan - initialLoan);
  const capitalLeftIn = Math.max(0, cashInvested - cashOut);
  return {
    purchaseCosts,
    initialEquity,
    initialLoan,
    renovation,
    cashInvested,
    totalInvested,
    arv,
    maxRefiLoan,
    cashOut,
    capitalLeftIn,
    postRefiLtvPct: arv > 0 ? (maxRefiLoan / arv) * 100 : 0,
  };
}

// ── Per-scenario summary + portfolio aggregation (owning home 2, 3, 4…) ──────

/** The mortgage balance a scenario carries: the refinanced loan for BRRR, else the
 *  purchase loan after equity. */
export function scenarioLoan(s: SecondHomeScenario): number {
  if (s.strategy === 'brrr') return calcBrrr(s).maxRefiLoan;
  return Math.max(0, s.purchasePrice) * (1 - Math.min(1, Math.max(0, s.equityShare)));
}

/** The loan and the market value a scenario carries once it is bought (after the refinancing for BRRR). */
function scenarioBalances(s: SecondHomeScenario): { loan: number; marketValue: number } {
  return { loan: scenarioLoan(s), marketValue: s.strategy === 'brrr' ? calcBrrr(s).arv : Math.max(0, s.purchasePrice) };
}

/** Every tax figure of a scenario, each with the rule behind it. */
export interface ScenarioTax {
  rent: RentTax & {
    interest: number;
    /** On `taxableRent` less `interest`; negative = tax saved on other income. */
    tax: number;
  };
  /** `fromBalances`: the household's own figures, else the user's marginal rate. */
  wealth: { tax: number; fromBalances: boolean; rule: WealthValueRule };
  sale: SaleExemption & CapitalGains;
}

/** Without `household` the marginal wealth-tax rate is used. */
export function calcScenarioTax(
  s: SecondHomeScenario, own?: OwnIncome, household?: Household | null,
): ScenarioTax {
  const { loan, marketValue } = scenarioBalances(s);
  const cf = calcRentalCashflow(s, loan, own);
  const fromBalances = !!household && s.wealthTaxFromBalances === true;
  const exemption = calcSaleExemption(s);
  return {
    rent: { ...cf.rentTax, interest: cf.annualInterest, tax: cf.rentalIncomeTax },
    wealth: {
      tax: fromBalances
        ? calcWealthTaxChange(s, household)
        : calcWealthTaxImpact(wealthValueOf(s, marketValue), loan, s.marginalWealthTaxPct).marginalWealthTax,
      fromBalances,
      rule: wealthRuleOf(s),
    },
    sale: {
      ...exemption,
      ...calcPropertyCapitalGains(
        projectValue(marketValue, s.annualAppreciationPct, s.holdYears), s.purchasePrice,
        calcPurchaseCosts(s.purchasePrice, s.dokumentavgiftPct, s.tinglysingsgebyr, s.otherPurchaseCosts).total,
        s.documentedImprovements + (s.strategy === 'brrr' ? s.renovationCost : 0),
        s.saleAgentFeePct, capitalIncomeRatePct(), exemption.exemptShare,
      ),
    },
  };
}

export interface ScenarioSummary {
  loan: number;
  marketValue: number;
  cashNeeded: number; // equity + purchase costs (+ renovation for BRRR)
  afterTaxMonthlyCashflow: number;
  grossYieldPct: number;
  netYieldPct: number;
  ltvPct: number;
}

/** A compact one-line summary of a scenario, for the comparison table and the
 *  portfolio aggregate. */
export function summarizeScenario(s: SecondHomeScenario, own?: OwnIncome): ScenarioSummary {
  const isBrrr = s.strategy === 'brrr';
  const { loan, marketValue } = scenarioBalances(s);
  const cf = calcRentalCashflow(s, loan, own);
  const purchaseCosts = calcPurchaseCosts(s.purchasePrice, s.dokumentavgiftPct, s.tinglysingsgebyr, s.otherPurchaseCosts).total;
  const equity = Math.max(0, s.purchasePrice) * Math.min(1, Math.max(0, s.equityShare));
  const cashNeeded = equity + purchaseCosts + (isBrrr ? Math.max(0, s.renovationCost) : 0);
  return {
    loan,
    marketValue,
    cashNeeded,
    afterTaxMonthlyCashflow: cf.afterTaxMonthlyCashflow,
    grossYieldPct: cf.grossYieldPct,
    netYieldPct: cf.netYieldPct,
    ltvPct: marketValue > 0 ? (loan / marketValue) * 100 : 0,
  };
}

export interface PortfolioSummary {
  committedCount: number;
  totalPropertyValue: number;
  totalLoan: number; // sum of committed loans
  cumulativeDebt: number; // existing debt + committed loans
  totalEquityInvested: number; // sum of cash needed
  combinedMonthlyCashflow: number;
  borrowingHeadroom: number; // 5× income − cumulative debt (≥0)
  dtiRatio: number;
}

/**
 * The debt a second-home purchase stacks onto: the home's mortgage, which you
 * keep, plus the other debt at what the bank counts (`lendingDebtTotal`, credit
 * frames in full). The same debt `calcRealBorrowingCapacity` starts from.
 */
export function portfolioExistingDebt(houseDebt: number, debts: Debt[]): number {
  return Math.max(0, Number.isFinite(houseDebt) ? houseDebt : 0) + lendingDebtTotal(debts);
}

/**
 * Aggregate the scenarios flagged `committed` into one portfolio picture, so
 * buying property #2 → #3 → #4 scales: each committed loan stacks onto your
 * existing debt, shrinking the 5×-income headroom while its cashflow adds up.
 * `ownInterest` is the interest on the user's own mortgage (`OwnIncome`).
 */
export function calcPortfolio(
  scenarios: SecondHomeScenario[],
  grossAnnualIncome: number,
  existingDebt: number,
  ownInterest: number,
): PortfolioSummary {
  const own: OwnIncome = { gross: grossAnnualIncome, interest: ownInterest };
  const committed = scenarios.filter((s) => s.committed);
  let totalLoan = 0, totalPropertyValue = 0, totalEquityInvested = 0, combinedMonthlyCashflow = 0;
  let taxableNet = 0, taxEach = 0;
  for (const s of committed) {
    const sum = summarizeScenario(s, own);
    const cf = calcRentalCashflow(s, sum.loan, own);
    taxableNet += cf.taxableNet;
    taxEach += cf.rentalIncomeTax;
    totalLoan += sum.loan;
    totalPropertyValue += sum.marketValue;
    totalEquityInvested += sum.cashNeeded;
    combinedMonthlyCashflow += sum.afterTaxMonthlyCashflow;
  }
  // The homes are taxed together: one home's loss is used against another's profit
  // first, and they share the one income a loss can be deducted from.
  combinedMonthlyCashflow += (taxEach - taxOnNet(taxableNet, capitalIncomeRatePct(), own)) / 12;
  const cumulativeDebt = Math.max(0, existingDebt) + totalLoan;
  const dti = calcDebtToIncome(cumulativeDebt, grossAnnualIncome);
  return {
    committedCount: committed.length,
    totalPropertyValue,
    totalLoan,
    cumulativeDebt,
    totalEquityInvested,
    combinedMonthlyCashflow,
    borrowingHeadroom: dti.borrowingHeadroom,
    dtiRatio: dti.ratio,
  };
}

// ── Real borrowing capacity (the full 5×-income picture) ────────────────────

export interface RealBorrowingCapacityInput {
  /** Gross annual base salary (bonus excluded). */
  baseAnnualSalary: number;
  /** Gross annual bonus, only counted when `includeBonus` is true. */
  bonusAnnual: number;
  includeBonus: boolean;
  /** Gross annual rent for THIS property (monthlyRent × 12). */
  grossAnnualRent: number;
  /** Share of gross rent the bank credits toward income (0..1). See DEFAULT_RENTAL_BANK_FACTOR. */
  rentalBankFactor: number;
  /** Existing home mortgage already carried (assets.houseDebt). */
  existingMortgage: number;
  /** Other non-mortgage debt (consumer, student, credit-card balances). */
  otherDebt: number;
  /** Granted credit frames counted IN FULL by the bank (kredittkort/rammekreditt limits). */
  creditFrames: number;
  /** The new loan this purchase adds. */
  newLoan: number;
  /** Cash needed up front (equity + purchase costs, + renovation for BRRR). */
  cashRequired: number;
  /** Liquid assets available to cover the cash need. */
  liquidAssets: number;
}

export interface RealBorrowingCapacity {
  acceptedRentalIncome: number; // grossAnnualRent × factor
  totalAcceptedIncome: number; // base (+ bonus) + accepted rent
  maxTotalDebt: number; // income × 5
  existingDebtLoad: number; // mortgage + other debt + credit frames (pre-purchase)
  remainingCapacity: number; // maxTotalDebt − existingDebtLoad (may be negative)
  totalDebtAfter: number; // existingDebtLoad + newLoan
  loanFits: boolean; // newLoan ≤ remainingCapacity
  capacityAfterPurchase: number; // remainingCapacity − newLoan
  dtiAfterPurchase: number; // totalDebtAfter ÷ income (0 when no income)
  liquidityGap: number; // cashRequired − liquidAssets (>0 ⇒ short)
  hasEnoughCash: boolean;
}

/**
 * The bank's real lending check for a secondary-home purchase: total accepted
 * income × 5 is the debt ceiling, against which ALL debt counts — the existing
 * mortgage, other debt, credit frames (counted at their full granted limit, not
 * the drawn balance) and the new loan. Optionally credits part of the rent toward
 * income (bank practice varies; see DEFAULT_RENTAL_BANK_FACTOR). This is the DTI
 * cap only — pair it with the stress-test serviceability check (`stressRate`) for
 * the full picture, and with the liquidity check below for the cash side.
 */
export function calcRealBorrowingCapacity(i: RealBorrowingCapacityInput): RealBorrowingCapacity {
  const base = Math.max(0, i.baseAnnualSalary);
  const bonus = i.includeBonus ? Math.max(0, i.bonusAnnual) : 0;
  const factor = Math.min(1, Math.max(0, i.rentalBankFactor));
  const acceptedRentalIncome = Math.max(0, i.grossAnnualRent) * factor;
  const totalAcceptedIncome = base + bonus + acceptedRentalIncome;
  const maxTotalDebt = totalAcceptedIncome * MAX_DEBT_TO_INCOME;
  const existingDebtLoad =
    Math.max(0, i.existingMortgage) + Math.max(0, i.otherDebt) + Math.max(0, i.creditFrames);
  const remainingCapacity = maxTotalDebt - existingDebtLoad;
  const newLoan = Math.max(0, i.newLoan);
  const totalDebtAfter = existingDebtLoad + newLoan;
  const cashRequired = Math.max(0, i.cashRequired);
  const liquidAssets = Math.max(0, i.liquidAssets);
  return {
    acceptedRentalIncome,
    totalAcceptedIncome,
    maxTotalDebt,
    existingDebtLoad,
    remainingCapacity,
    totalDebtAfter,
    loanFits: newLoan <= remainingCapacity,
    capacityAfterPurchase: remainingCapacity - newLoan,
    dtiAfterPurchase: totalAcceptedIncome > 0 ? totalDebtAfter / totalAcceptedIncome : 0,
    liquidityGap: cashRequired - liquidAssets,
    hasEnoughCash: liquidAssets >= cashRequired,
  };
}
