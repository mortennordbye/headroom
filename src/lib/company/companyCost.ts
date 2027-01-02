/**
 * Company model for the "Avansert" mode of the employer-cost page: your salary
 * inside a whole consultancy. What you really cost (your own cost plus your
 * share of the overhead), what one billable hour must pay for, and how the
 * company result moves with utilization, rates, salaries and realization.
 *
 * Every person's cost is `calcEmployerCost` with the flat overhead of the
 * simple mode switched off (the cost lines here replace it).
 *
 * Pay is fixed per group, or, for a delivery group, commission: a % of what the
 * group invoices (after realization, without VAT) and nothing else. The % is the
 * salary alone (`commissionCovers` "pay"), or all of the salary cost ("all").
 * Commission earns nothing in the holiday weeks, so the whole holiday-pay rate
 * comes on top (no ferietrekk). In the results `avgGross` is the worked-out pay,
 * so every reader of a group's pay must read the result, not the stored group.
 *
 * Hours come from the calendar: paid = weekdays × hours per day. Available =
 * (paid − weekday public holidays − holiday days) × (1 − sick % − internal %).
 * Billable = available × the group's billable share ("fakturerbar andel" always
 * means a share of AVAILABLE hours).
 *
 * Overhead pool = support groups' cost − their billed revenue + all cost lines.
 * It is shared per delivery FTE (your share) and also shown per billable hour.
 * The pool is not clamped; it can be below 0.
 *
 * Parental leave: FTE on leave bill nothing and count as heads. One leave FTE
 * stands for one parent on leave for the whole year, who takes the first 12
 * weeks of the foreldrepenger period (the only weeks with holiday pay). With full pay the company
 * pays the full person cost at your group's salary (holiday pay included, as the
 * salary is arbeidsvederlag), and NAV refunds the salary up to 6G and the
 * holiday pay on that refund for the first 12 weeks: cost per FTE = person cost
 * − min(salary, 6G) − holiday refund. Without full pay NAV pays the person, and
 * NAV (trygden), not the employer, pays the holiday pay on the benefit, so the
 * company's cost is 0. The cost goes into the overhead pool.
 *
 * Optional company-level items: resold subcontractors (revenue = cost × (1 +
 * mark-up), the cost is a cost), depreciation (a cost before bonus), net finance
 * cost (after EBIT), and a payout share (dividend). Without them the result is
 * the consultants' alone, as before.
 *
 * Bonus = max(0, result before bonus) × pool % × (1 + holiday pay %) × (1 + AGA).
 * Tax is an estimate: max(0, EBIT − net finance) × corporate tax % (that is not
 * the tax base). Dividend = max(0, result after tax) × payout %; the rest stays.
 *
 * Every division is guarded, so empty groups, count 0, 0 hours or a negative
 * pool give finite numbers, never NaN or Infinity.
 */

import { calcEmployerCost, calcFairGross, type EmployerCostConfig, type BillingRateConfig } from '../employerCost';
import { weekdaysInYear, weekdayHolidays, corporateTaxPct } from '../norwegianCalendar';
import { hoursKept, sanitizeClientLoss, type CompanyClientLoss } from './companyClientLoss';
import { hireHours, hireInUse, hirePartOfYear, sanitizeHire, HIRE_COST_ID, HIRE_GROUP_ID, type CompanyHire } from './companyHire';
import { sanitizeCashFields, type StoredCashFields } from './companyCashFields';
import { coerceNumber } from '../sanitizePayload';
import { sanitizeQuick, type CompanyQuick } from './companySetup';
import { sanitizeAccounts, type CompanyAccounts } from './companyAccounts';
import { isStyrkCode, type StyrkCode } from '../marketWage';
import { folketrygdParamsFor } from '../folketrygd';

export type CompanyGroupKind = 'delivery' | 'support';

export type CompanyPayType = 'fixed' | 'commission';
/** What the commission % covers: the salary alone, or salary, holiday pay, pension and AGA together. */
export type CommissionCovers = 'pay' | 'all';

export interface CompanyGroup {
  id: string;
  name: string;
  kind: CompanyGroupKind;
  count: number;          // FTE, decimals allowed
  avgGross: number;       // fixed pay per FTE
  billablePct: number;    // share of AVAILABLE hours
  hourlyRate: number;     // list price
  realizationPct: number; // share of the list price the client really pays
  /** Missing: fixed. Commission counts on a delivery group only (`onCommission`); `avgGross` then waits for a return to fixed pay. */
  payType?: CompanyPayType;
  /** Commission, % of what the group invoices. */
  commissionPct?: number;
  /** Missing: "pay". */
  commissionCovers?: CommissionCovers;
}

/** The commission a group starts at when its pay type is changed to commission. */
export const DEFAULT_COMMISSION_PCT = 47;

/** Whether the group's pay follows what it invoices. A support group always has fixed pay. */
export const onCommission = (g: Pick<CompanyGroup, 'kind' | 'payType'>) => g.kind === 'delivery' && g.payType === 'commission';

export type CostLinePer = 'company' | 'head' | 'pctOfSalary';

export interface CompanyCostLine {
  id: string;
  label: string;
  amount: number;         // kr, kr per head, or % of total salary
  per: CostLinePer;
}

export interface CompanyLevers {
  utilizationPp: number;  // delivery groups' billable share, percentage points
  ratePct: number;        // all hourly rates, %
  salaryPct: number;      // the groups' fixed salaries, % (yours comes from the salary page; commission follows the billing)
  realizationPp: number;  // all realization, percentage points
}

/** The levers, the loss of the largest client while that scenario is on, and a new hire while it is on. */
export interface CompanyWhatIf extends CompanyLevers {
  clientLoss?: CompanyClientLoss;
  /** Counts in its own year and with a delivery group only (`hireInUse`). */
  hire?: CompanyHire;
}

export interface CompanyModel {
  mode: 'simple' | 'advanced';
  groups: CompanyGroup[];
  selfGroupId: string | null; // your group (a delivery group); its count includes you
  hours: { sickPct: number; internalPct: number; holidayDays: number };
  costs: CompanyCostLine[];
  bonus: { poolPct: number; includesHolidayPay: boolean };
  levers: CompanyLevers;
  /** Target margin on you for "Rimelig lønn", %. Null or missing: the consulting margin before bonus (without resale and depreciation). */
  targetMarginPct?: number | null;
  /** You, where you differ from your group: billable share (of available hours) and list rate. */
  self?: CompanySelf;
  /** The quick setup's answers ("Hurtigoppsett"); the groups and cost lines built from them hold the maths. */
  quick?: CompanyQuick;
  /** Your occupation for the SSB market pay marker. Missing: DEFAULT_STYRK (2512). */
  market?: { styrk: StyrkCode };
  /** The company's public accounts from Brønnøysund, fetched on request; the model is compared with them. */
  accounts?: CompanyAccounts;
  /** Parental leave (foreldrepermisjon). Missing: none. */
  leave?: CompanyLeave;
  /** Subcontractors billed on to clients (videresalg). Missing: none. */
  resale?: CompanyResale;
  /** Depreciation (avskrivninger), kr per year. Missing: 0. */
  depreciation?: number;
  /** Net finance cost (interest paid less interest earned), kr per year, 0 or more. Missing: 0. */
  financeNet?: number;
  /** Share of the result after tax paid out as dividend, %. Missing: 0. */
  payoutPct?: number;
  /** Who owns the company, for the dividend split and the ownership tree. Missing: none entered. */
  owners?: CompanyOwner[];
  /** A salary to compare with today's, for "Your pay next to what you bring in". Missing: none. */
  salaryTarget?: CompanySalaryTarget;
  /** "Mister største kunde" (a scenario): beside the levers, never written into the groups. Missing: never chosen. */
  clientLoss?: CompanyClientLoss;
  /** "Ny ansettelse": beside the levers and the scenarios, never written into the groups. Missing: never chosen. */
  hire?: CompanyHire;
  /** "Penger på konto" (companyCash.ts): only the fields the user has set. It does not move the year's results. */
  cash?: StoredCashFields;
}

export interface CompanyResale {
  cost: number;      // what the subcontractors cost, kr per year
  markupPct: number; // what the client pays on top of that cost, %
}

export interface CompanyOwner {
  name: string;
  pct: number;       // share of this company, %
  kind: 'person' | 'company';
  /** Other companies a company owner holds (sister companies), with its share in each. */
  holdings?: Array<{ name: string; pct: number }>;
}

export interface CompanySalaryTarget {
  gross: number;
  /** Months on assignment so far this year, for "billed so far". */
  monthsOnAssignment?: number;
  /** Market figures beside SSB's, e.g. a union's statistics. */
  market?: Array<{ label: string; value: number }>;
}

export interface CompanyLeave {
  count: number;    // FTE on leave over the year
  fullPay: boolean; // the company pays full salary and gets NAV's refund (up to 6G)
}

export interface CompanySelf {
  billablePct?: number;
  hourlyRate?: number;
}

/** Inputs from outside the model (salary page, cost and billing settings). */
export interface CompanyContext {
  year: number;
  hoursPerDay: number;
  /** Your gross salary (the salary page, or its override on this page). */
  ownGross: number;
  /** The part of `ownGross` the pension plan leaves out (on-call from the salary page). Absent = none. */
  ownOtpLeftOut?: number;
  otpPct: number;
  /** Holiday pay and AGA. Its flat overhead fields are ignored here. */
  costConfig: EmployerCostConfig;
  holidayPayInSalary: boolean;
  otpCap: boolean;
  /** Your billable hours when set (> 0); otherwise your group's hours. */
  selfBillableHoursOverride?: number | null;
}

export const NEUTRAL_LEVERS: CompanyLevers = { utilizationPp: 0, ratePct: 0, salaryPct: 0, realizationPp: 0 };

/** Slider range of each lever; the sanitizer clamps stored levers to it. */
export const LEVER_RANGES: Record<keyof CompanyLevers, { min: number; max: number }> = {
  utilizationPp: { min: -25, max: 12 },
  ratePct: { min: -15, max: 15 },
  salaryPct: { min: -10, max: 15 },
  realizationPp: { min: -15, max: 7 },
};

/** Upper limit of the bonus pool, % of the result before bonus. */
export const BONUS_POOL_MAX_PCT = 50;

/** Range of a stored target margin on you, %. */
export const TARGET_MARGIN_RANGE = { min: 0, max: 60 } as const;

/** Upper limit of the mark-up on resold subcontractors, %, and the mark-up a new resale starts at. */
export const RESALE_MARKUP_MAX_PCT = 200;
export const DEFAULT_RESALE_MARKUP_PCT = 10;
/**
 * Ceiling on a company-level amount in kr (resale cost, depreciation, net
 * finance, a target salary, a market figure): far above any real company, and
 * low enough that the sums stay finite.
 */
export const COMPANY_KR_MAX = 1e12;
/** Most owners (and holdings per owner) and extra market figures the model keeps; longest name. */
export const MAX_OWNERS = 20;
export const MAX_MARKET_FIGURES = 10;
const MAX_NAME = 120;

// Made-up example company (role groups only), as in the approved plan.
export const DEFAULT_COMPANY_MODEL: CompanyModel = {
  mode: 'simple',
  groups: [
    { id: 'kons', name: 'Konsulenter', kind: 'delivery', count: 38, avgGross: 820_000, billablePct: 84, hourlyRate: 1300, realizationPct: 93 },
    { id: 'tl', name: 'Teamledere', kind: 'delivery', count: 6, avgGross: 950_000, billablePct: 60, hourlyRate: 1450, realizationPct: 93 },
    { id: 'led', name: 'Ledelse', kind: 'support', count: 4, avgGross: 1_200_000, billablePct: 10, hourlyRate: 1600, realizationPct: 93 },
    { id: 'stab', name: 'Stab (HR, marked)', kind: 'support', count: 2, avgGross: 700_000, billablePct: 0, hourlyRate: 0, realizationPct: 93 },
  ],
  selfGroupId: 'kons',
  // 25 holiday days = 5 weeks of weekdays, the avtalefestet ferie that matches
  // the 12 % feriepenger default (FERIEPENGER_DEFAULT_PCT).
  hours: { sickPct: 4, internalPct: 4.5, holidayDays: 25 },
  costs: [
    { id: 'office', label: 'Kontor (leie, strøm, renhold)', amount: 3_200_000, per: 'company' },
    { id: 'it', label: 'IT, telefon, lisenser', amount: 25_000, per: 'head' },
    { id: 'insurance', label: 'Forsikring (yrkesskade, helse)', amount: 12_000, per: 'head' },
    { id: 'social', label: 'Turer og arrangementer', amount: 20_000, per: 'head' },
    { id: 'courses', label: 'Kurs og konferanser', amount: 15_000, per: 'head' },
    { id: 'services', label: 'Regnskap, revisjon, rekruttering, marked', amount: 1_500_000, per: 'company' },
    { id: 'otpAdmin', label: 'OTP-administrasjon og risikodekning', amount: 0.7, per: 'pctOfSalary' },
  ],
  bonus: { poolPct: 15, includesHolidayPay: true },
  levers: { ...NEUTRAL_LEVERS },
  targetMarginPct: null,
};

// ── Results ────────────────────────────────────────────────────────────────

export interface CompanyHours {
  weekdays: number;
  paid: number;            // weekdays × hours per day
  publicHolidayHours: number;
  holidayHours: number;    // holiday days (ferie) × hours per day
  sick: number;
  internal: number;
  available: number;
}

/** A person's yearly cost in parts. */
export interface PersonCostParts {
  gross: number;
  holiday: number;
  pension: number;
  aga: number;
  total: number;
}

/** `avgGross` is the pay used: the fixed salary with the levers, or the worked-out commission. */
export interface GroupResult extends CompanyGroup {
  billableHours: number;   // per FTE
  costPerFte: number;
  revenuePerFte: number;
  cost: number;
  revenue: number;
  /** A commission group only: `costPerFte` line by line. */
  costParts?: PersonCostParts;
}

export interface CostLineResult extends CompanyCostLine {
  total: number;           // kr per year
}

export interface LeaveResult {
  count: number;
  gross: number;           // the salary used: your group's (else the first delivery group's), with the levers
  refundPerFte: number;    // NAV's refund of the salary, min(gross, 6G); 0 without full pay
  holidayRefundPerFte: number; // NAV's refund of the holiday pay on refundPerFte; 0 without full pay
  costPerFte: number;      // what the company pays per FTE on leave
  cost: number;
}

export interface CompanyResult {
  hours: CompanyHours;
  groups: GroupResult[];
  leave: LeaveResult;
  heads: number;
  deliveryFte: number;
  salaryTotal: number;
  lines: CostLineResult[];
  linesTotal: number;
  revenue: number;         // consultingRevenue + resaleRevenue
  consultingRevenue: number; // the groups' billed hours × rate × realization
  resaleRevenue: number;   // resale cost × (1 + mark-up)
  resaleCost: number;
  depreciation: number;
  peopleCost: number;
  supportNet: number;      // support cost − support revenue + leave cost
  pool: number;            // supportNet + linesTotal
  preBonus: number;
  bonus: number;
  ebit: number;
  interest: number;        // net finance cost
  pretax: number;          // ebit − interest
  tax: number;
  afterTax: number;
  payout: number;          // dividend: max(0, afterTax) × payout %
  kept: number;            // afterTax − payout
  marginPct: number;       // EBIT / revenue
  meanUtilizationPct: number; // FTE-weighted billable share of the delivery groups
  overheadPerBillableHour: number;
  you: {
    gross: number;
    ownCost: number;
    share: number;         // pool / delivery FTE
    realCost: number;
    billableHours: number;
    breakEvenRate: number; // realCost / billableHours
    listRate: number;
    realizationPct: number;
  };
  kpis: {
    revenuePerFte: number;
    grossMarginPerFte: number; // in your group (else the first delivery group)
    deliverySharePct: number;
  };
}

const fin = (v: number) => (Number.isFinite(v) ? v : 0);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, fin(v)));
const div = (a: number, b: number) => (b > 0 ? a / b : 0);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

/** Paid and available hours per FTE for the year. */
export function companyHours(model: CompanyModel, year: number, hoursPerDay: number): CompanyHours {
  const hpd = Math.max(0, fin(hoursPerDay));
  const weekdays = weekdaysInYear(year);
  const paid = weekdays * hpd;
  const publicHolidayHours = weekdayHolidays(year) * hpd;
  const holidayHours = Math.max(0, fin(model.hours.holidayDays)) * hpd;
  const afterFree = Math.max(0, paid - publicHolidayHours - holidayHours);
  const sick = afterFree * clamp(model.hours.sickPct, 0, 100) / 100;
  const internal = afterFree * clamp(model.hours.internalPct, 0, 100) / 100;
  const available = Math.max(0, afterFree - sick - internal);
  return { weekdays, paid, publicHolidayHours, holidayHours, sick, internal, available };
}

const withoutOverhead = (ctx: CompanyContext): EmployerCostConfig => ({ ...ctx.costConfig, overheadAnnual: 0, overheadPct: 0 });

/**
 * A person's yearly cost in parts: salary, holiday pay, OTP and AGA. No flat overhead. `otpLeftOut` is pay without OTP.
 * `holidayPayInSalary` false puts the whole holiday-pay rate on top (commission).
 */
export function personCostParts(gross: number, ctx: CompanyContext, otpLeftOut = 0, holidayPayInSalary = ctx.holidayPayInSalary): PersonCostParts {
  const e = calcEmployerCost(gross, ctx.otpPct, withoutOverhead(ctx), holidayPayInSalary, ctx.year, ctx.otpCap, otpLeftOut);
  return { gross: fin(e.gross), holiday: fin(e.feriepenger), pension: fin(e.employerPension), aga: fin(e.payrollTax), total: fin(e.totalEmployerCost) };
}

/**
 * The cost lines in whole kroner, so that what is shown adds up to the shown
 * total. The employer tax takes the rounding rest (the pay when there is no tax).
 */
export function shownCostParts(p: PersonCostParts): PersonCostParts {
  const s = { gross: Math.round(p.gross), holiday: Math.round(p.holiday), pension: Math.round(p.pension), aga: Math.round(p.aga), total: Math.round(p.total) };
  s[p.aga > 0 ? 'aga' : 'gross'] += s.total - s.gross - s.holiday - s.pension - s.aga;
  return s;
}

/** A commission group's cost per FTE from what one FTE invoices. With "all" the salary is the one whose whole cost is the commission. */
function commissionCostParts(g: CompanyGroup, revenuePerFte: number, ctx: CompanyContext): PersonCostParts {
  const commission = revenuePerFte * clamp(g.commissionPct ?? 0, 0, 100) / 100;
  if (g.commissionCovers !== 'all') return personCostParts(commission, ctx, 0, false);
  const gross = calcFairGross(commission, 1, ctx.otpPct, withoutOverhead(ctx), 0, false, ctx.year, ctx.otpCap);
  // The whole cost is the commission itself, so it is set as such and has no rounding noise from the way back.
  return { ...personCostParts(gross, ctx, 0, false), total: commission };
}

/** A person's yearly cost: salary, holiday pay, OTP, AGA. No flat overhead. */
function personCost(gross: number, ctx: CompanyContext, otpLeftOut = 0): number {
  return personCostParts(gross, ctx, otpLeftOut).total;
}

/** 6G for the year: the most NAV pays in parental benefit per year. */
export const leaveRefundCap = (year: number) => 6 * folketrygdParamsFor(year).grunnbelop;

/**
 * NAV's holiday pay on parental benefit. Ferieloven § 10 nr. 4: trygden pays
 * holiday pay on foreldrepenger "i inntil 12 uker med full sats, eller inntil 15
 * uker med 80 prosent av full sats", at the statutory 10.2 % (§ 10 nr. 2). When
 * the employer pays the salary and gets the refund, NAV refunds that holiday pay
 * to the employer (nav.no/arbeidsgiver/feriepenger). 15 weeks at 80 % is the same
 * amount as 12 weeks at 100 %, so the coverage choice does not change it. NAV
 * counts 260 benefit days a year, so 12 weeks (60 days) = 12/52 of the yearly
 * benefit. The weeks are the first 12 of the whole foreldrepenger period, so
 * this assumes each leave FTE is one parent who takes them; two parents who
 * share 1 FTE do not get a second 12-week refund. Not modelled: the extra 2.3 points for an employee over 60.
 */
export const LEAVE_HOLIDAY_PAY_PCT = 10.2;
export const LEAVE_HOLIDAY_PAY_WEEKS = 12;
export const leaveHolidayRefund = (benefit: number) =>
  Math.max(0, fin(benefit)) * LEAVE_HOLIDAY_PAY_PCT / 100 * LEAVE_HOLIDAY_PAY_WEEKS / 52;

/** The group whose pay a person on leave has: yours, else the first delivery group. */
export const leaveGroupOf = (groups: GroupResult[], selfGroupId: string | null) =>
  groups.find((g) => g.id === selfGroupId) ?? groups.find((g) => g.kind === 'delivery');

/** What the model is calculated with now: its levers, and the client loss and the new hire while they are on. */
export const whatIfOf = (model: CompanyModel): CompanyWhatIf =>
  (model.clientLoss?.active || model.hire?.active
    ? { ...model.levers, ...(model.clientLoss?.active ? { clientLoss: model.clientLoss } : {}), ...(model.hire?.active ? { hire: model.hire } : {}) }
    : model.levers);

/** The part of the delivery groups' billed hours that a client loss leaves, 0-1. */
const keptHours = (model: CompanyModel, ctx: CompanyContext, l: CompanyWhatIf) =>
  (l.clientLoss ? hoursKept(l.clientLoss, ctx.year, fin(model.hours.holidayDays)) : 1);

/** The groups with the levers applied (the "what if"), clamped to valid ranges. `kept`: a client loss, on the delivery groups. */
function leveredGroup(g: CompanyGroup, l: CompanyLevers, kept = 1): CompanyGroup {
  return {
    ...g,
    // On commission the fixed salary only waits, so the salary lever leaves it.
    avgGross: Math.max(0, fin(g.avgGross) * (onCommission(g) ? 1 : 1 + fin(l.salaryPct) / 100)),
    hourlyRate: Math.max(0, fin(g.hourlyRate) * (1 + fin(l.ratePct) / 100)),
    realizationPct: clamp(fin(g.realizationPct) + fin(l.realizationPp), 0, 100),
    billablePct: g.kind === 'delivery'
      ? clamp(fin(g.billablePct) + fin(l.utilizationPp), 0, 100) * kept
      : clamp(g.billablePct, 0, 100),
  };
}

/** The new hire's group row: its people as FTE over the year, and the mean share they bill while they are employed. Null: no hire. */
function hireRow(model: CompanyModel, ctx: CompanyContext, l: CompanyWhatIf) {
  const use = hireInUse(l.hire, model.groups, ctx.year);
  if (!use) return null;
  const part = hirePartOfYear(use.hire);
  const billed = sum(hireHours(use.hire, l.clientLoss, ctx.year, fin(model.hours.holidayDays)), (h) => h) / part;
  return { raw: { ...use.group, id: HIRE_GROUP_ID, count: use.hire.count * part }, billed, once: use.hire.onceEach * use.hire.count };
}

/** The whole model with the given levers, client loss and new hire (default: the model as it is now). */
export function calcCompany(model: CompanyModel, ctx: CompanyContext, levers: CompanyWhatIf = whatIfOf(model)): CompanyResult {
  const kept = keptHours(model, ctx, levers);
  const hours = companyHours(model, ctx.year, ctx.hoursPerDay);
  const A = hours.available;

  const hire = hireRow(model, ctx, levers);
  const groups: GroupResult[] = [...model.groups, ...(hire ? [hire.raw] : [])].map((raw) => {
    const g = leveredGroup(raw, levers, raw === hire?.raw ? hire.billed : kept);
    const count = Math.max(0, fin(g.count));
    const billableHours = A * g.billablePct / 100;
    const revenuePerFte = billableHours * g.hourlyRate * g.realizationPct / 100;
    const costParts = onCommission(g) ? commissionCostParts(g, revenuePerFte, ctx) : null;
    const costPerFte = costParts ? costParts.total : personCost(g.avgGross, ctx);
    return {
      ...g, count, billableHours, costPerFte, revenuePerFte, cost: costPerFte * count, revenue: revenuePerFte * count,
      ...(costParts ? { avgGross: costParts.gross, costParts } : {}),
    };
  });
  const delivery = groups.filter((g) => g.kind === 'delivery');

  const leaveCount = Math.max(0, fin(model.leave?.count ?? 0));
  const fullPay = model.leave?.fullPay ?? true;
  const leaveGroup = leaveGroupOf(groups, model.selfGroupId);
  const leaveGross = leaveGroup?.avgGross ?? 0;
  const refundPerFte = fullPay ? Math.min(leaveGross, leaveRefundCap(ctx.year)) : 0;
  const holidayRefundPerFte = leaveHolidayRefund(refundPerFte);
  const leaveCostPerFte = fullPay ? Math.max(0, (leaveGroup?.costParts?.total ?? personCost(leaveGross, ctx)) - refundPerFte - holidayRefundPerFte) : 0;
  const leave: LeaveResult = {
    count: leaveCount, gross: leaveGross, refundPerFte, holidayRefundPerFte, costPerFte: leaveCostPerFte, cost: leaveCostPerFte * leaveCount,
  };

  const heads = sum(groups, (g) => g.count) + leaveCount;
  const deliveryFte = sum(delivery, (g) => g.count);
  // Salary paid by the company: on leave with full pay it pays the salary, and NAV refunds part of it.
  const salaryTotal = sum(groups, (g) => g.avgGross * g.count) + (fullPay ? leaveGross * leaveCount : 0);

  const once: CompanyCostLine[] = hire && hire.once > 0 ? [{ id: HIRE_COST_ID, label: '', amount: hire.once, per: 'company' }] : [];
  const lines: CostLineResult[] = [...model.costs, ...once].map((c) => {
    const amount = fin(c.amount);
    const total = c.per === 'company' ? amount : c.per === 'head' ? amount * heads : salaryTotal * amount / 100;
    return { ...c, amount, total };
  });
  const linesTotal = sum(lines, (c) => c.total);

  const consultingRevenue = sum(groups, (g) => g.revenue);
  const resaleCost = Math.max(0, fin(model.resale?.cost ?? 0));
  const resaleRevenue = resaleCost * (1 + Math.max(0, fin(model.resale?.markupPct ?? 0)) / 100);
  const depreciation = Math.max(0, fin(model.depreciation ?? 0));
  const revenue = consultingRevenue + resaleRevenue;
  const peopleCost = sum(groups, (g) => g.cost) + leave.cost;
  const supportNet = sum(groups.filter((g) => g.kind === 'support'), (g) => g.cost - g.revenue) + leave.cost;
  const pool = supportNet + linesTotal;
  const preBonus = revenue - peopleCost - linesTotal - resaleCost - depreciation;
  const holidayPct = model.bonus.includesHolidayPay ? Math.max(0, fin(ctx.costConfig.feriepengesatsPct)) : 0;
  const bonus = Math.max(0, preBonus) * clamp(model.bonus.poolPct, 0, BONUS_POOL_MAX_PCT) / 100
    * (1 + holidayPct / 100) * (1 + Math.max(0, fin(ctx.costConfig.payrollTaxPct)) / 100);
  const ebit = preBonus - bonus;
  const interest = Math.max(0, fin(model.financeNet ?? 0));
  const pretax = ebit - interest;
  const tax = Math.max(0, pretax) * corporateTaxPct(ctx.year) / 100;
  const afterTax = pretax - tax;
  const payout = Math.max(0, afterTax) * (clamp(model.payoutPct ?? 0, 0, 100) / 100);

  const self = groups.find((g) => g.id === model.selfGroupId);
  // You: your group, with your own billable share and rate where set, and the same levers.
  const selfRaw = model.groups.find((g) => g.id === model.selfGroupId);
  const you = selfRaw ? leveredGroup({
    ...selfRaw,
    billablePct: model.self?.billablePct ?? selfRaw.billablePct,
    hourlyRate: model.self?.hourlyRate ?? selfRaw.hourlyRate,
  }, levers, kept) : undefined;
  // Your salary always comes from the salary page; the salary lever moves the groups only.
  const gross = Math.max(0, fin(ctx.ownGross));
  const ownCost = personCost(gross, ctx, ctx.ownOtpLeftOut);
  const share = div(pool, deliveryFte);
  const override = ctx.selfBillableHoursOverride;
  const youHours = override != null && override > 0 ? override : (you ? A * you.billablePct / 100 : 0);
  const realCost = ownCost + share;

  const deliveryHours = sum(delivery, (g) => g.billableHours * g.count);
  const marginGroup = self ?? delivery[0];

  return {
    hours, groups, leave, heads, deliveryFte, salaryTotal, lines, linesTotal,
    revenue, consultingRevenue, resaleRevenue, resaleCost, depreciation,
    peopleCost, supportNet, pool, preBonus, bonus, ebit, interest, pretax, tax, afterTax, payout, kept: afterTax - payout,
    marginPct: div(ebit, revenue) * 100,
    meanUtilizationPct: div(sum(delivery, (g) => g.billablePct * g.count), deliveryFte),
    overheadPerBillableHour: div(pool, deliveryHours),
    you: {
      gross, ownCost, share, realCost,
      billableHours: youHours,
      breakEvenRate: div(realCost, youHours),
      listRate: you?.hourlyRate ?? 0,
      realizationPct: you?.realizationPct ?? 0,
    },
    kpis: {
      revenuePerFte: div(revenue, heads),
      grossMarginPerFte: marginGroup ? marginGroup.revenuePerFte - marginGroup.costPerFte : 0,
      deliverySharePct: div(deliveryFte, heads) * 100,
    },
  };
}

// ── What the company earns on you ──────────────────────────────────────────

/** Largest gross the salary solvers search; above it there is "no solution". */
const SOLVE_GROSS_MAX = 50_000_000;
/** The raise that "what a raise costs" prices. */
export const RAISE_STEP = 100_000;

/** A support group that is the bench (consultants without a client), by its name. Used for colour only. */
export const isBenchGroup = (g: { id: string; name: string }) => /^(benk|bench)$/i.test(g.id) || /\b(benk|bench)/i.test(g.name);
/** A cost line that is the office, by its id or name. */
export const isOfficeLine = (l: { id: string; label: string }) =>
  /^(office|kontor)$/i.test(l.id) || /^(kontor|office|husleie)\b/i.test(l.label) || /^rent\b/i.test(l.label);

export interface YouBreakdownPart {
  key: string;
  kind: 'salary' | 'onCosts' | 'bench' | 'support' | 'leave' | 'office' | 'other' | 'kept';
  label: string;          // a group's name for support parts, else empty (the UI names it)
  value: number;          // kr per year; may be below 0 (a group that bills more than it costs, or a loss)
}

export interface YouEconomics {
  gross: number;
  revenue: number;        // your billable hours × your rate × realization
  ownCost: number;
  share: number;          // your share of the overhead pool
  keep: number;           // revenue − own cost − share
  keepPct: number;        // keep / revenue
  /** The consulting margin before bonus: without resale and depreciation, which are not in `share`. */
  companyPreBonusMarginPct: number;
  targetMarginPct: number;
  targetIsCompany: boolean;
  /** The consulting margin before bonus is 0 or below, so the default target is 0 (fair salary = ceiling). */
  targetClamped: boolean;
  fairGross: number | null;     // gross where keep % = target
  ceilingGross: number | null;  // gross where keep = 0
  salarySharePct: number;       // your gross / your revenue
  companySalarySharePct: number; // delivery salaries / delivery revenue
  raise: { amount: number; cost: number; bonusDrop: number };
  /** One year for you, in kr: the parts after "invoiced" sum to `revenue` exactly. */
  breakdown: YouBreakdownPart[];
}

/**
 * The gross in [0, SOLVE_GROSS_MAX] where f(gross) = 0, for f falling in gross.
 * Null when f has the same sign at both ends (no solution in the bounds).
 */
function solveGross(f: (g: number) => number): number | null {
  let lo = 0;
  let hi = SOLVE_GROSS_MAX;
  const flo = f(lo);
  const fhi = f(hi);
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo < 0 || fhi > 0) return null;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * What the company keeps on you, the fair salary and the salary ceiling.
 * `gross` is the salary to evaluate (default: yours; the page's "what if"
 * slider passes another). Fair salary and ceiling do not depend on it.
 *
 * Keep = your revenue − (own cost + your share of the pool). Your salary is
 * not in the groups, so revenue and share do not change with it. Fair salary
 * is the gross where keep / revenue = the target margin (default: the consulting
 * margin before bonus, without resale and depreciation, so an average
 * consultant's fair salary is the group's average salary). Ceiling is the gross
 * where keep = 0.
 *
 * `solved` passes fair salary and ceiling from an earlier call on the same
 * model and context, so a "what if" salary does not solve them again.
 */
export function youEconomics(
  model: CompanyModel,
  ctx: CompanyContext,
  r: CompanyResult,
  gross: number = r.you.gross,
  solved?: Pick<YouEconomics, 'fairGross' | 'ceilingGross'>,
): YouEconomics {
  const g0 = Math.max(0, fin(gross));
  const revenue = r.you.billableHours * r.you.listRate * r.you.realizationPct / 100;
  const share = r.you.share;
  const ownCost = personCost(g0, ctx, ctx.ownOtpLeftOut);
  const keep = revenue - ownCost - share;

  // The default target is the consulting margin before bonus. Resale and depreciation are not in your
  // share of the pool, so with them in the margin they would move the fair salary but not your keep.
  const consultingPreBonus = r.preBonus - (r.resaleRevenue - r.resaleCost) + r.depreciation;
  const companyPreBonusMarginPct = div(consultingPreBonus, r.consultingRevenue) * 100;
  const stored = model.targetMarginPct;
  const targetIsCompany = stored == null || !Number.isFinite(stored);
  // A target below 0 would put the fair salary above the ceiling, so the default stops at 0.
  const targetClamped = targetIsCompany && companyPreBonusMarginPct <= 0;
  const targetMarginPct = targetIsCompany
    ? Math.max(0, companyPreBonusMarginPct)
    : clamp(stored, TARGET_MARGIN_RANGE.min, TARGET_MARGIN_RANGE.max);

  const at = (target: number) => solveGross((g) => revenue * (1 - target / 100) - share - personCost(g, ctx, ctx.ownOtpLeftOut));
  const fairGross = solved ? solved.fairGross : revenue > 0 ? at(targetMarginPct) : null;
  const ceilingGross = solved ? solved.ceilingGross : revenue > 0 ? at(0) : null;

  const delivery = r.groups.filter((g) => g.kind === 'delivery');
  const companySalarySharePct = div(sum(delivery, (g) => g.avgGross * g.count), sum(delivery, (g) => g.revenue)) * 100;

  const raiseCost = personCost(g0 + RAISE_STEP, ctx, ctx.ownOtpLeftOut) - ownCost;
  const holidayPct = model.bonus.includesHolidayPay ? Math.max(0, fin(ctx.costConfig.feriepengesatsPct)) : 0;
  const bonusDrop = r.preBonus > 0
    ? Math.min(r.bonus, raiseCost * clamp(model.bonus.poolPct, 0, BONUS_POOL_MAX_PCT) / 100
      * (1 + holidayPct / 100) * (1 + Math.max(0, fin(ctx.costConfig.payrollTaxPct)) / 100))
    : 0;

  const perFte = (v: number) => div(v, r.deliveryFte);
  const parts: YouBreakdownPart[] = [
    { key: 'salary', kind: 'salary', label: '', value: g0 },
    { key: 'onCosts', kind: 'onCosts', label: '', value: ownCost - g0 },
    ...r.groups.filter((g) => g.kind === 'support').map((g): YouBreakdownPart => ({
      key: `group-${g.id}`, kind: isBenchGroup(g) ? 'bench' : 'support', label: g.name, value: perFte(g.cost - g.revenue),
    })),
    ...(r.leave.cost > 0 ? [{ key: 'leave', kind: 'leave' as const, label: '', value: perFte(r.leave.cost) }] : []),
    { key: 'office', kind: 'office', label: '', value: perFte(sum(r.lines.filter(isOfficeLine), (l) => l.total)) },
    { key: 'other', kind: 'other', label: '', value: perFte(sum(r.lines.filter((l) => !isOfficeLine(l)), (l) => l.total)) },
  ];
  // Kept is the rest, so the parts add up to what you invoice exactly.
  parts.push({ key: 'kept', kind: 'kept', label: '', value: revenue - sum(parts, (p) => p.value) });

  return {
    gross: g0, revenue, ownCost, share, keep,
    keepPct: div(keep, revenue) * 100,
    companyPreBonusMarginPct, targetMarginPct, targetIsCompany, targetClamped,
    fairGross, ceilingGross,
    salarySharePct: div(g0, revenue) * 100,
    companySalarySharePct,
    raise: { amount: RAISE_STEP, cost: raiseCost, bonusDrop },
    breakdown: parts,
  };
}

/** One billable hour of yours, from list price to the result before bonus and tax. */
export interface HourWaterfall {
  listRate: number;
  realizationLoss: number;
  billed: number;
  salary: number;
  onCosts: number;       // holiday pay, OTP, AGA
  support: number;       // support staff, per delivery FTE
  other: number;         // cost lines, per delivery FTE
  result: number;        // billed − all costs
}

export function hourWaterfall(r: CompanyResult): HourWaterfall {
  const H = r.you.billableHours;
  const listRate = H > 0 ? r.you.listRate : 0;
  const billed = listRate * r.you.realizationPct / 100;
  const salary = div(r.you.gross, H);
  const onCosts = div(r.you.ownCost - r.you.gross, H);
  const support = div(div(r.supportNet, r.deliveryFte), H);
  const other = div(div(r.linesTotal, r.deliveryFte), H);
  return {
    listRate, realizationLoss: listRate - billed, billed, salary, onCosts, support, other,
    result: billed - salary - onCosts - support - other,
  };
}

export interface BreakEven {
  /** The delivery groups' mean billable share from which there is a profit; null when the profit has a maximum only. */
  utilizationPct: number | null;
  /** The utilization shift (lever) that gives it. */
  shiftPp: number | null;
  /** The mean billable share where the profit ends again, on commission that costs more than the hour brings in. */
  maxUtilizationPct?: number;
  /** There is a profit in another range too; this one holds the current utilization, or is the nearest to it. */
  severalRanges?: true;
}

/** A result this close to 0 kr is 0: rounding noise is not a loss, and no work is not a profit. */
const ZERO_KR = 0.005;

/**
 * The delivery groups' mean billable share at which EBIT is 0, on top of the
 * current levers. Fixed pay makes the result before bonus rise with utilization,
 * and EBIT has its sign (bonus is a share of a positive result only), so a
 * bisection over the utilization shift finds it. With a client loss on, the share
 * is the mean with the lost hours taken out, as in the results. Null when there is no delivery
 * group or the company loses money even at 100 %.
 *
 * A commission that costs more than the hour brings in makes the result fall
 * with utilization, so with a commission group the search steps through the
 * shifts for the ranges with a profit. A range can have a minimum, a maximum or
 * both. With more than one range it gives the one the company is in now, or the
 * nearest one. Null when there is no profit at any utilization.
 */
export function breakEvenUtilization(
  model: CompanyModel,
  ctx: CompanyContext,
  levers: CompanyWhatIf = whatIfOf(model),
): BreakEven | null {
  const at = (shift: number) => calcCompany(model, ctx, { ...levers, utilizationPp: shift });
  /** Between a loss and no loss: the edge on the side with no loss. */
  const edge = (loss: number, ok: number) => {
    for (let i = 0; i < 60; i++) {
      const mid = (loss + ok) / 2;
      if (at(mid).preBonus < 0) loss = mid; else ok = mid;
    }
    return ok;
  };
  const min = (shiftPp: number) => ({ utilizationPct: at(shiftPp).meanUtilizationPct, shiftPp });
  if (at(0).deliveryFte <= 0) return null;
  if (!model.groups.some(onCommission)) {
    if (at(100).preBonus < 0) return null;
    return min(at(-100).preBonus >= 0 ? -100 : edge(-100, 100));
  }

  const now = clamp(levers.utilizationPp, -100, 100);
  const steps = [...new Set([...Array.from({ length: 201 }, (_, i) => i - 100), now])].sort((a, b) => a - b)
    .map((shift) => ({ shift, result: at(shift).preBonus }));
  if (steps.every((s) => s.result >= -ZERO_KR)) return min(-100);
  // The ranges with no loss, as step numbers; one that only touches 0 has no profit.
  const ranges: { from: number; to: number; profit: boolean }[] = [];
  steps.forEach(({ result }, i) => {
    if (result < -ZERO_KR) return;
    const last = ranges.at(-1);
    const range = last?.to === i - 1 ? last : { from: i, to: i, profit: false };
    if (range !== last) ranges.push(range);
    range.to = i;
    range.profit ||= result > ZERO_KR;
  });
  const profits = ranges.filter((r) => r.profit);
  if (profits.length === 0) return null;
  const limits = ({ from, to }: { from: number; to: number }): BreakEven => ({
    ...(from === 0 ? { utilizationPct: null, shiftPp: null } : min(edge(steps[from - 1].shift, steps[from].shift))),
    ...(to < steps.length - 1 ? { maxUtilizationPct: at(edge(steps[to + 1].shift, steps[to].shift)).meanUtilizationPct } : {}),
  });
  if (profits.length === 1) return limits(profits[0]);
  // The distance is in the mean billable share, which is what is shown: a group at 100 % makes it move slower than the lever.
  const mean = at(now).meanUtilizationPct;
  const away = (b: BreakEven) => Math.max((b.utilizationPct ?? -Infinity) - mean, mean - (b.maxUtilizationPct ?? Infinity), 0);
  const nearest = profits.map(limits).reduce((best, b) => (away(b) < away(best) ? b : best));
  return { ...nearest, severalRanges: true };
}

/** The break-even of one group by itself: what it invoices against its own pay and employer costs. */
export function groupBreakEven(model: CompanyModel, ctx: CompanyContext, groupId: string): BreakEven | null {
  return breakEvenUtilization({
    ...model, groups: model.groups.filter((g) => g.id === groupId).map((g) => ({ ...g, count: 1 })), costs: [], leave: undefined, resale: undefined, depreciation: undefined, hire: undefined,
  }, ctx);
}

export interface CurvePoint {
  utilizationPct: number;
  ebit: number;          // with the current levers
  baselineEbit: number;  // with the levers at 0 (the groups as saved)
}

/**
 * EBIT against the delivery groups' mean billable share, one point per whole %
 * target in [from, to]. Each point's x is the real mean that calcCompany gives
 * at that shift (groups clamp at 0 and 100 %), so the points, the "now" dot and
 * the break-even line use one measure. The utilization lever does not change
 * other levers' effect on the mean, so "now" and the baseline share each x.
 *
 * A client loss takes a part of every share, so the curve then ends where all
 * groups bill 100 % of what is left, and each x gets its own shift for "now" and
 * for the baseline. So does a new hire, who is in the mean of "now" only.
 */
export function utilizationCurve(model: CompanyModel, ctx: CompanyContext, from = 50, to = 95): CurvePoint[] {
  const base = calcCompany(model, ctx, NEUTRAL_LEVERS).meanUtilizationPct;
  const points: CurvePoint[] = [];
  const now = whatIfOf(model);
  const kept = keptHours(model, ctx, now);
  // With next to nothing left there is no curve to draw, so it then shows the levers alone.
  const hire = hireRow(model, ctx, now);
  if ((kept < 1 || hire) && kept > 0.02 && base > 0) {
    const delivery = model.groups.filter((g) => g.kind === 'delivery');
    const mean = (shift: number) => div(sum(delivery, (g) => clamp(fin(g.billablePct) + shift, 0, 100) * fin(g.count)), sum(delivery, (g) => fin(g.count)));
    const solve = (f: (shift: number) => number) => (target: number) => {
      let lo = -100;
      let hi = 100;
      for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (f(mid) < target) lo = mid; else hi = mid; }
      return hi;
    };
    const shiftFor = solve(mean);
    // Without a hire the mean of "now" is the baseline's times what the loss leaves.
    const fte = sum(delivery, (g) => fin(g.count));
    const meanNow = (shift: number) => (hire
      ? div(mean(shift) * kept * fte + clamp(fin(hire.raw.billablePct) + shift, 0, 100) * hire.billed * hire.raw.count, fte + hire.raw.count)
      : mean(shift) * kept);
    const shiftNow = hire ? solve(meanNow) : (target: number) => shiftFor(target / kept);
    const top = Math.min(to, hire ? meanNow(100) : 100 * kept);
    const start = top > from + 10 ? from : top / 2;
    for (let x = start; ; x = Math.min(top, x + 1)) {
      const r = calcCompany(model, ctx, { ...now, utilizationPp: shiftNow(x) });
      points.push({ utilizationPct: x, ebit: r.ebit, baselineEbit: calcCompany(model, ctx, { ...NEUTRAL_LEVERS, utilizationPp: shiftFor(x) }).ebit });
      if (x >= top) return points;
    }
  }
  for (let u = from; u <= to; u++) {
    const shift = u - base;
    const r = calcCompany(model, ctx, { ...model.levers, utilizationPp: shift });
    points.push({
      utilizationPct: r.meanUtilizationPct,
      ebit: r.ebit,
      baselineEbit: calcCompany(model, ctx, { ...NEUTRAL_LEVERS, utilizationPp: shift }).ebit,
    });
  }
  return points;
}

/**
 * "Lagre som utgangspunkt": write the levers into the groups and set them to 0.
 * The levers only ever move the groups, so the results do not change. A client
 * loss and a new hire are not part of the levers: they stay beside the groups, on or off as they were.
 */
export function applyLevers(model: CompanyModel): CompanyModel {
  const l = model.levers;
  const s = model.self;
  // Your own share and rate move with the levers as your group does (calcCompany), so they are written too.
  const self: CompanySelf | undefined = s && {
    ...(s.billablePct != null ? { billablePct: clamp(fin(s.billablePct) + fin(l.utilizationPp), 0, 100) } : {}),
    ...(s.hourlyRate != null ? { hourlyRate: Math.max(0, fin(s.hourlyRate) * (1 + fin(l.ratePct) / 100)) } : {}),
  };
  return {
    ...model,
    groups: model.groups.map((g) => leveredGroup(g, l)),
    levers: { ...NEUTRAL_LEVERS },
    ...(self ? { self } : {}),
  };
}

/**
 * Whether building the model from the quick setup's answers would replace hand
 * edits: the setup's `edited` flag, or (before any quick setup) groups or cost
 * lines that differ from the example model.
 */
export function quickReplacesHandEdits(model: CompanyModel): boolean {
  if (model.quick) return model.quick.edited;
  return JSON.stringify([model.groups, model.costs]) !== JSON.stringify([DEFAULT_COMPANY_MODEL.groups, DEFAULT_COMPANY_MODEL.costs]);
}

/**
 * Your group must be a delivery group: keep `selfGroupId` when it names one,
 * else move it to the first delivery group, or null when there is none.
 */
export function ensureDeliverySelf(model: CompanyModel): CompanyModel {
  const ok = model.groups.some((g) => g.id === model.selfGroupId && g.kind === 'delivery');
  if (ok) return model;
  return { ...model, selfGroupId: model.groups.find((g) => g.kind === 'delivery')?.id ?? null };
}

/**
 * What the salary/rate/margin calculator runs on. Enkel: the simple settings,
 * unchanged (the same objects). Avansert: your share of the overhead in place of
 * the flat overhead, and your billable hours from the model. A share below 0
 * cannot be a cost here (calcEmployerCost clamps overhead at 0), so it is
 * applied as 0 and `shareClamped` says so.
 */
export function calculatorInputs(
  advanced: boolean,
  costConfig: EmployerCostConfig,
  billingConfig: BillingRateConfig,
  company: CompanyResult,
): { costConfig: EmployerCostConfig; billing: BillingRateConfig; shareClamped: boolean } {
  if (!advanced) return { costConfig, billing: billingConfig, shareClamped: false };
  const H = company.you.billableHours;
  return {
    costConfig: { ...costConfig, overheadAnnual: Math.max(0, company.you.share), overheadPct: 0 },
    billing: { ...billingConfig, workHoursPerYear: 0, billableHoursOverride: H > 0 ? H : null },
    shareClamped: company.you.share < 0,
  };
}

// ── Sanitizer ──────────────────────────────────────────────────────────────

const num = (v: unknown, fallback: number, lo = -Infinity, hi = Infinity): number => {
  const n = coerceNumber(v);
  return n === undefined ? fallback : Math.min(hi, Math.max(lo, n));
};
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Unique non-empty ids, so edit and remove always hit one row. */
function uniqueId(v: unknown, prefix: string, i: number, seen: Set<string>): string {
  let id = typeof v === 'string' && v.trim() !== '' ? v : `${prefix}-${i + 1}`;
  while (seen.has(id)) id = `${id}-${i + 1}`;
  seen.add(id);
  return id;
}

/**
 * A group's pay-type fields, each kept only when it was given, so older saves
 * keep their shape. Commission without a readable % is dropped: the group then
 * has its fixed pay, not free labour.
 */
function sanitizeGroupPay(g: Record<string, unknown>): Pick<CompanyGroup, 'payType' | 'commissionPct' | 'commissionCovers'> {
  const pct = coerceNumber(g.commissionPct);
  return {
    ...(g.payType === 'fixed' || (g.payType === 'commission' && pct !== undefined) ? { payType: g.payType } : {}),
    ...(pct !== undefined ? { commissionPct: clamp(pct, 0, 100) } : {}),
    ...(g.commissionCovers === 'pay' || g.commissionCovers === 'all' ? { commissionCovers: g.commissionCovers } : {}),
  };
}

/**
 * Repair a stored or imported company model into a valid one. A non-object
 * gives the default model; a missing part gives that part's default; every
 * number is finite and in range.
 */
export function sanitizeCompanyModel(v: unknown): CompanyModel {
  if (!isObj(v)) return structuredClone(DEFAULT_COMPANY_MODEL);
  const d = DEFAULT_COMPANY_MODEL;

  const groupIds = new Set<string>();
  const groups: CompanyGroup[] = Array.isArray(v.groups)
    ? v.groups.filter(isObj).map((g, i): CompanyGroup => ({
      id: uniqueId(g.id, 'group', i, groupIds),
      name: str(g.name, ''),
      kind: g.kind === 'support' ? 'support' : 'delivery',
      count: num(g.count, 0, 0, 100_000),
      avgGross: num(g.avgGross, 0, 0),
      billablePct: num(g.billablePct, 0, 0, 100),
      hourlyRate: num(g.hourlyRate, 0, 0),
      realizationPct: num(g.realizationPct, 100, 0, 100),
      ...sanitizeGroupPay(g),
    }))
    : structuredClone(d.groups);

  const selfGroupId = typeof v.selfGroupId === 'string' && groups.some((g) => g.id === v.selfGroupId && g.kind === 'delivery')
    ? v.selfGroupId
    : (groups.find((g) => g.kind === 'delivery')?.id ?? null);

  const h = isObj(v.hours) ? v.hours : {};
  const hours = {
    sickPct: num(h.sickPct, d.hours.sickPct, 0, 100),
    internalPct: num(h.internalPct, d.hours.internalPct, 0, 100),
    holidayDays: num(h.holidayDays, d.hours.holidayDays, 0, 366),
  };

  const costIds = new Set<string>();
  const costs: CompanyCostLine[] = Array.isArray(v.costs)
    ? v.costs.filter(isObj).map((c, i) => ({
      id: uniqueId(c.id, 'cost', i, costIds),
      label: str(c.label, ''),
      amount: num(c.amount, 0, 0),
      per: c.per === 'head' || c.per === 'pctOfSalary' ? c.per : 'company',
    }))
    : structuredClone(d.costs);

  const b = isObj(v.bonus) ? v.bonus : {};
  const l = isObj(v.levers) ? v.levers : {};
  const s = isObj(v.self) ? v.self : {};
  const selfBillable = coerceNumber(s.billablePct);
  const selfRate = coerceNumber(s.hourlyRate);
  const self: CompanySelf = {
    ...(selfBillable !== undefined ? { billablePct: clamp(selfBillable, 0, 100) } : {}),
    ...(selfRate !== undefined ? { hourlyRate: Math.max(0, selfRate) } : {}),
  };
  const quick = sanitizeQuick(v.quick);
  const accounts = sanitizeAccounts(v.accounts);
  const lv = isObj(v.leave) ? v.leave : null;
  const rs = isObj(v.resale) ? v.resale : null;
  const st = isObj(v.salaryTarget) ? v.salaryTarget : null;
  const clientLoss = sanitizeClientLoss(v.clientLoss);
  const hire = sanitizeHire(v.hire);
  const cash = sanitizeCashFields(v.cash);
  const optional = (key: 'depreciation' | 'financeNet' | 'payoutPct', hi = COMPANY_KR_MAX) => {
    const n = coerceNumber(v[key]);
    return n === undefined ? {} : { [key]: clamp(n, 0, hi) };
  };
  const pctName = (x: Record<string, unknown>) => ({ name: str(x.name, '').slice(0, MAX_NAME), pct: num(x.pct, 0, 0, 100) });
  const owners = Array.isArray(v.owners)
    ? v.owners.filter(isObj).slice(0, MAX_OWNERS).map((o): CompanyOwner => {
      const kind = o.kind === 'person' ? 'person' : 'company';
      const holdings = kind === 'company' && Array.isArray(o.holdings) ? o.holdings.filter(isObj).slice(0, MAX_OWNERS).map(pctName) : [];
      return { ...pctName(o), kind, ...(holdings.length ? { holdings } : {}) };
    })
    : null;
  const months = st ? coerceNumber(st.monthsOnAssignment) : undefined;
  const market = st && Array.isArray(st.market)
    ? st.market.filter(isObj).slice(0, MAX_MARKET_FIGURES).map((x) => ({ label: str(x.label, '').slice(0, MAX_NAME), value: num(x.value, 0, 0, COMPANY_KR_MAX) }))
    : [];
  return {
    mode: v.mode === 'advanced' ? 'advanced' : 'simple',
    groups,
    selfGroupId,
    hours,
    costs,
    bonus: {
      poolPct: num(b.poolPct, d.bonus.poolPct, 0, BONUS_POOL_MAX_PCT),
      includesHolidayPay: typeof b.includesHolidayPay === 'boolean' ? b.includesHolidayPay : d.bonus.includesHolidayPay,
    },
    levers: {
      utilizationPp: num(l.utilizationPp, 0, LEVER_RANGES.utilizationPp.min, LEVER_RANGES.utilizationPp.max),
      ratePct: num(l.ratePct, 0, LEVER_RANGES.ratePct.min, LEVER_RANGES.ratePct.max),
      salaryPct: num(l.salaryPct, 0, LEVER_RANGES.salaryPct.min, LEVER_RANGES.salaryPct.max),
      realizationPp: num(l.realizationPp, 0, LEVER_RANGES.realizationPp.min, LEVER_RANGES.realizationPp.max),
    },
    targetMarginPct: v.targetMarginPct == null
      ? null
      : (() => { const n = coerceNumber(v.targetMarginPct); return n === undefined ? null : clamp(n, TARGET_MARGIN_RANGE.min, TARGET_MARGIN_RANGE.max); })(),
    ...(Object.keys(self).length ? { self } : {}),
    // The quick setup builds fixed pay only, so commission is always a hand edit: a rebuild must ask first.
    ...(quick ? { quick: groups.some(onCommission) ? { ...quick, edited: true } : quick } : {}),
    ...(isObj(v.market) && isStyrkCode(v.market.styrk) ? { market: { styrk: v.market.styrk } } : {}),
    ...(accounts ? { accounts } : {}),
    ...(lv ? { leave: { count: num(lv.count, 0, 0, 100_000), fullPay: typeof lv.fullPay === 'boolean' ? lv.fullPay : true } } : {}),
    ...(rs ? { resale: { cost: num(rs.cost, 0, 0, COMPANY_KR_MAX), markupPct: num(rs.markupPct, DEFAULT_RESALE_MARKUP_PCT, 0, RESALE_MARKUP_MAX_PCT) } } : {}),
    ...optional('depreciation'),
    ...optional('financeNet'),
    ...optional('payoutPct', 100),
    ...(owners ? { owners } : {}),
    ...(st ? {
      salaryTarget: {
        gross: num(st.gross, 0, 0, COMPANY_KR_MAX),
        ...(months !== undefined ? { monthsOnAssignment: clamp(months, 0, 12) } : {}),
        ...(market.length ? { market } : {}),
      },
    } : {}),
    ...(clientLoss ? { clientLoss } : {}),
    ...(hire ? { hire } : {}),
    ...(cash ? { cash } : {}),
  };
}
