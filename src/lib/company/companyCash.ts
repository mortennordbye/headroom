/**
 * "Penger på konto, måned for måned": when the money of the company model's year
 * comes in and goes out. It is no second model: every amount is a part of
 * `calcCompany`'s year, moved to the month in which it is paid.
 *
 * The year before counts as the baseline (the levers at 0, no client loss). What
 * was earned then and is not paid on 1 January comes in this year: what clients
 * owe, VAT, employer tax, holiday pay, bonus, corporate tax and dividend. So when
 * this year is the baseline too, the 12 changes add up to what the company keeps
 * plus depreciation (which is no payment).
 *
 * When each part is paid:
 * - Clients: `payDays` after the invoice, which has the month of the work. 30 days
 *   are one month, 45 days half in the next month and half in the one after.
 * - Fixed pay and pension: a twelfth each month, with the tax withheld, which is
 *   due the first working day after the pay (skattebetalingsloven § 10-10 (1),
 *   from 1 January 2026).
 * - Commission: the month after the work, when the invoiced amount is known.
 * - Holiday pay for the year before: in the chosen month. For fixed pay it is only
 *   the part above ordinary pay, which may be paid with the June salary
 *   (ferieloven § 11 (1)); on commission it is the whole rate. It is worked out
 *   from the pay of the year before (§§ 4 and 10).
 * - VAT: 25 % on all sales, by invoice date (merverdiavgiftsloven § 15-9), in six
 *   terms. Due one month and ten days after the term, the third one on 31 August
 *   (skattebetalingsloven § 10-30, skatteforvaltningsforskriften § 8-3-10). More
 *   paid than charged is money back in the same month (within three weeks,
 *   skattebetalingsloven § 10-60 (4)).
 * - Employer tax: the 15th of every other month, for what was paid in the two
 *   months before (skattebetalingsloven § 10-10 (2)).
 * - Corporate tax for the year before: half on 15 February, half on 15 April
 *   (skattebetalingsloven § 10-20 (3)).
 * - A due date on a weekend or a public holiday moves to the next working day (§ 10-2).
 * - Parental leave with full pay: NAV's refund of the salary the month after (an
 *   estimate), and of the holiday pay in June (NAV works it out in May the year after,
 *   nav.no/arbeidsgiver/feriepenger).
 * - Other costs and net finance: a twelfth each month. Subcontractors: with the
 *   working days, paid in the month of the work.
 * - A new hire (companyHire.ts): pay, invoices and costs from its first month, by the
 *   rules above, and the one-time cost in that month. Its holiday pay, bonus and tax are
 *   paid the year after.
 *
 * Laws read on lovdata.no on 31 December 2026.
 */
import { calcCompany, leaveGroupOf, onCommission, personCostParts, whatIfOf, NEUTRAL_LEVERS, type CompanyContext, type CompanyModel, type CompanyResult, type CompanyWhatIf } from './companyCost';
import { CASH_DEFAULTS, type CompanyCashFields } from './companyCashFields';
import { lostShare, monthHourShares } from './companyClientLoss';
import { hireMonths } from './companyHireResult';
import { publicHolidays } from '../norwegianCalendar';

/** VAT rate, %, and the share of the other costs that has VAT: an estimate from the approved plan. */
const VAT_PCT = 25;
export const VAT_COST_SHARE_PCT = 60;

const fin = (v: number) => (Number.isFinite(v) ? v : 0);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const MONTHS = Array.from({ length: 12 }, (_, m) => m);

/** The money in the bank that was entered for the 1 January of another year; null when there is none. It is not used. */
export function openingOfOtherYear(model: CompanyModel, year: number): { opening: number; year: number } | null {
  const { opening, openingYear } = model.cash ?? {};
  return opening !== undefined && openingYear !== undefined && openingYear !== year ? { opening, year: openingYear } : null;
}

/** The fields for the model's year, with their defaults: money entered for another 1 January counts as not set. */
export function cashFieldsOf(model: CompanyModel, year: number): CompanyCashFields {
  const { openingYear, ...stored } = model.cash ?? {};
  return { ...CASH_DEFAULTS, ...stored, opening: openingYear === year ? stored.opening ?? CASH_DEFAULTS.opening : CASH_DEFAULTS.opening };
}

export interface CashDueDates {
  /** ISO dates. VAT: the terms from November-December the year before to September-October. */
  vat: string[];
  /** Employer tax for the two months before each date, from November-December the year before. */
  employerTax: string[];
  /** Corporate tax for the year before. */
  corporateTax: string[];
}

/** The due dates in `year`, moved to the next working day where needed. */
export function cashDueDates(year: number): CashDueDates {
  const free = new Set(publicHolidays(year));
  const due = (month: number, day: number) => {
    const d = new Date(Date.UTC(year, month - 1, day));
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || free.has(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  };
  return {
    vat: [due(2, 10), due(4, 10), due(6, 10), due(8, 31), due(10, 10), due(12, 10)],
    employerTax: [1, 3, 5, 7, 9, 11].map((m) => due(m, 15)),
    corporateTax: [due(2, 15), due(4, 15)],
  };
}
const monthOf = (iso: string) => Number(iso.slice(5, 7)) - 1;

/** One year of the model, by the month (0-11) in which it is earned. */
interface YearParts {
  /** Without VAT. */
  invoiced: number[];
  resaleCost: number[];
  commission: { pay: number; pension: number }[];
  fixed: { pay: number; pension: number }[];
  otherCosts: number[];
  interest: number;
  leaveRefund: number;
  /** Paid once, the year after. */
  holiday: number;
  leaveHolidayRefund: number;
  bonus: number;
  bonusHoliday: number;
  tax: number;
  payout: number;
}

function yearParts(model: CompanyModel, ctx: CompanyContext, r: CompanyResult, whatIf: CompanyWhatIf): YearParts {
  const hours = monthHourShares(ctx.year, fin(model.hours.holidayDays));
  // A client loss takes its part out of its own months; the year's total is calcCompany's.
  const left = hours.map((h, m) => h * (1 - lostShare(whatIf.clientLoss, m)));
  const leftTotal = sum(left, (h) => h);
  const delivery = left.map((h) => (leftTotal > 0 ? h / leftTotal : 0));

  const groups = r.groups.map((g) => ({ g, p: g.costParts ?? personCostParts(g.avgGross, ctx) }));
  const commission = groups.filter(({ g }) => onCommission(g));
  const fixed = groups.filter(({ g }) => !onCommission(g));
  // On leave with full pay: a fixed salary, also in a commission group.
  const leaveGroup = leaveGroupOf(r.groups, model.selfGroupId);
  const onLeave = leaveGroup && (model.leave?.fullPay ?? true)
    ? [{ g: { ...leaveGroup, count: r.leave.count }, p: leaveGroup.costParts ?? personCostParts(r.leave.gross, ctx) }]
    : [];
  // calcCompany never lets the refund be more than the cost, so the parts follow its cost.
  const refund = sum(onLeave, ({ g, p }) => p.total * g.count - r.leave.cost);
  const salaryRefund = Math.min(refund, r.leave.refundPerFte * r.leave.count);

  const holidayRate = model.bonus.includesHolidayPay ? Math.max(0, fin(ctx.costConfig.feriepengesatsPct)) / 100 : 0;
  const bonus = r.bonus / ((1 + holidayRate) * (1 + employerTaxRate(ctx)));
  const perYear = (rows: typeof groups, part: 'gross' | 'pension' | 'holiday') => sum(rows, ({ g, p }) => p[part] * g.count);
  const byDelivery = sum(r.groups.filter((g) => g.kind === 'delivery'), (g) => g.revenue);

  return {
    invoiced: MONTHS.map((m) => byDelivery * delivery[m] + (r.revenue - byDelivery) * hours[m]),
    resaleCost: MONTHS.map((m) => r.resaleCost * hours[m]),
    commission: MONTHS.map((m) => ({ pay: perYear(commission, 'gross') * delivery[m], pension: perYear(commission, 'pension') * delivery[m] })),
    fixed: MONTHS.map(() => ({ pay: perYear([...fixed, ...onLeave], 'gross') / 12, pension: perYear([...fixed, ...onLeave], 'pension') / 12 })),
    otherCosts: MONTHS.map(() => r.linesTotal / 12),
    interest: r.interest / 12,
    leaveRefund: salaryRefund / 12,
    holiday: perYear([...groups, ...onLeave], 'holiday'),
    leaveHolidayRefund: refund - salaryRefund,
    bonus,
    bonusHoliday: bonus * holidayRate,
    tax: r.tax,
    payout: r.payout,
  };
}
const employerTaxRate = (ctx: CompanyContext) => Math.max(0, fin(ctx.costConfig.payrollTaxPct)) / 100;

/** The payments of a month, all in whole kr. Each is money out, but `received` and `leaveRefund`. */
export interface CashParts {
  received: number;     // from the clients, with VAT
  leaveRefund: number;  // from NAV
  salary: number;       // pay and pension, with the tax withheld
  holiday: number;      // with the holiday pay on the bonus
  bonus: number;
  employerTax: number;
  vat: number;          // below 0: money back
  otherCosts: number;   // with VAT
  subcontractors: number; // with VAT
  interest: number;
  tax: number;
  dividend: number;
}
export interface CashMonth extends CashParts {
  month: number;        // 1-12
  invoiced: number;     // this month's work, with VAT
  in: number;
  out: number;
  change: number;
  balance: number;      // at the end of the month
  owed: number;         // what clients owe at the end of the month, with VAT
}

export interface CompanyCashYear {
  opening: number;
  months: CashMonth[];
  lowest: { month: number; balance: number };
  owedMost: { month: number; amount: number };
  /** The balance on 31 December less the opening balance. */
  change: number;
  /** Running costs per month: people, other costs, subcontractors and net finance, without bonus and tax. */
  monthlyCosts: number;
  /** The buffer goal in kr. */
  goal: number;
  /** The lowest balance in months of running costs; null without costs. */
  lowestInMonths: number | null;
  /** What is missing to hold the goal all year; 0 when it holds. */
  missing: number;
  /** Months (1-12) that end below 0. */
  belowZero: number[];
}

const OUT: (keyof CashParts)[] = ['salary', 'holiday', 'bonus', 'employerTax', 'vat', 'otherCosts', 'subcontractors', 'interest', 'tax', 'dividend'];
const IN: (keyof CashParts)[] = ['received', 'leaveRefund'];

/**
 * The model's year month by month, with `whatIf` (default: as it is now) after a
 * year with `before` (default: the baseline).
 */
export function companyCash(model: CompanyModel, ctx: CompanyContext, whatIf: CompanyWhatIf = whatIfOf(model), before: CompanyWhatIf = NEUTRAL_LEVERS): CompanyCashYear {
  const f = cashFieldsOf(model, ctx.year);
  const result = calcCompany(model, ctx, whatIf);
  // A new hire has its own months, so the even split is of the year without it.
  const hired = hireMonths(model, ctx, whatIf)?.filter((h) => h.year === ctx.year) ?? [];
  const now = yearParts(model, ctx, hired.length ? calcCompany(model, ctx, { ...whatIf, hire: undefined }) : result, whatIf);
  for (const h of hired) {
    const m = h.month - 1;
    now.invoiced[m] += h.invoiced;
    now.otherCosts[m] += h.other + h.once;
    const pay = (h.commission ? now.commission : now.fixed)[m];
    pay.pay += h.pay;
    pay.pension += h.pension;
  }
  const last = yearParts(model, ctx, calcCompany(model, ctx, before), before);
  // Months run from January the year before (0) to December this year (23); earlier ones are as the year before.
  const yearOf = (i: number) => (i >= 12 ? now : last);
  const monthIn = (i: number) => ((i % 12) + 12) % 12;
  const vatOn = 1 + VAT_PCT / 100;
  const invoiced = (i: number) => yearOf(i).invoiced[monthIn(i)] * vatOn;
  const inputVat = (i: number) => (yearOf(i).otherCosts[monthIn(i)] * VAT_COST_SHARE_PCT / 100 + yearOf(i).resaleCost[monthIn(i)]) * VAT_PCT / 100;

  const lag = Math.max(0, fin(f.payDays)) / 30;
  const whole = Math.floor(lag);
  const part = lag - whole;

  const pay = (i: number) => {
    const y = yearOf(i);
    const worked = yearOf(i - 1).commission[monthIn(i - 1)];
    const m = monthIn(i) + 1;
    return {
      salary: y.fixed[monthIn(i)].pay + y.fixed[monthIn(i)].pension + worked.pay + worked.pension,
      holiday: m === f.holidayMonth ? last.holiday + last.bonusHoliday : 0,
      bonus: m === f.bonusMonth ? last.bonus : 0,
    };
  };
  const due = cashDueDates(ctx.year);
  /** What is due in month m, summed over the terms with their date in it. */
  const dueIn = (dates: string[], m: number, amount: (term: number) => number) => sum(dates.map((_, k) => k).filter((k) => monthOf(dates[k]) === m), amount);

  const exact = MONTHS.map((m): CashParts & { invoiced: number; owed: number } => {
    const i = m + 12;
    const owedMonths = Array.from({ length: whole }, (_, j) => invoiced(i - j));
    return {
      ...pay(i),
      invoiced: invoiced(i),
      received: (1 - part) * invoiced(i - whole) + part * invoiced(i - whole - 1),
      owed: sum(owedMonths, (v) => v) + part * invoiced(i - whole),
      leaveRefund: yearOf(i - 1).leaveRefund + (m === 5 ? last.leaveHolidayRefund : 0),
      employerTax: dueIn(due.employerTax, m, (k) => {
        const [a, b] = [pay(10 + 2 * k), pay(11 + 2 * k)];
        return (a.salary + a.holiday + a.bonus + b.salary + b.holiday + b.bonus) * employerTaxRate(ctx);
      }),
      vat: dueIn(due.vat, m, (k) => sum([10 + 2 * k, 11 + 2 * k], (j) => invoiced(j) * VAT_PCT / (100 + VAT_PCT) - inputVat(j))),
      otherCosts: now.otherCosts[m] * (1 + VAT_COST_SHARE_PCT / 100 * VAT_PCT / 100),
      subcontractors: now.resaleCost[m] * vatOn,
      interest: now.interest,
      tax: dueIn(due.corporateTax, m, () => last.tax / 2),
      dividend: m + 1 === f.dividendMonth ? last.payout : 0,
    };
  });

  // Whole kroner that add up. Where the year's change is what the company keeps, the rounding
  // rest goes into December's other costs, so it equals the figure shown for that.
  const whole0 = (v: number) => Math.round(fin(v)) + 0;
  const net = (p: CashParts) => sum(IN, (k) => p[k]) - sum(OUT, (k) => p[k]);
  const rounded = exact.map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, whole0(v)])) as unknown as typeof p);
  const keeps = result.kept + result.depreciation;
  if (Math.abs(sum(exact, net) - keeps) < 0.5) rounded[11].otherCosts += sum(rounded, net) - whole0(keeps);

  const opening = whole0(f.opening);
  let balance = opening;
  const months = rounded.map((p, m): CashMonth => {
    const change = net(p);
    balance += change;
    return { month: m + 1, ...p, in: sum(IN, (k) => p[k]), out: sum(OUT, (k) => p[k]), change, balance };
  });

  const low = months.reduce((a, b) => (b.balance < a.balance ? b : a));
  const owed = months.reduce((a, b) => (b.owed > a.owed ? b : a));
  // What a new hire costs once is no running cost.
  const monthlyCosts = fin(result.peopleCost + result.linesTotal - sum(hired, (h) => h.once) + result.resaleCost + result.interest) / 12;
  const goal = monthlyCosts * f.bufferMonths;
  return {
    opening,
    months,
    lowest: { month: low.month, balance: low.balance },
    owedMost: { month: owed.month, amount: owed.owed },
    change: balance - opening,
    monthlyCosts,
    goal,
    lowestInMonths: monthlyCosts > 0 ? low.balance / monthlyCosts : null,
    missing: Math.max(0, goal - low.balance),
    belowZero: months.filter((x) => x.balance < 0).map((x) => x.month),
  };
}
