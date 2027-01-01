/**
 * What a new hire gives month by month from its first one, and when it is earned
 * back. The months of the model year add up to what the hire changes in
 * `calcCompany`'s result before bonus. After December the same figures go on,
 * without the client loss, which is a loss in the model year only.
 */
import { calcCompany, onCommission, personCostParts, whatIfOf, type CompanyContext, type CompanyModel, type CompanyWhatIf } from './companyCost';
import { lostShare, monthHourShares } from './companyClientLoss';
import { hireInUse, rampShare, HIRE_GROUP_ID, type CompanyHire } from './companyHire';

/** How far ahead the pay-back is looked for. */
export const HIRE_MONTHS = 36;

export interface HireMonth {
  year: number;
  month: number;      // 1-12
  /** What they bill, as a part of the group's share, 0-1. */
  share: number;
  invoiced: number;   // without VAT
  pay: number;
  pension: number;
  people: number;     // pay, holiday pay, pension and employer tax
  other: number;      // the cost lines per head and in % of salary
  once: number;
  net: number;        // before bonus and tax
  total: number;      // net, summed from the first month
  commission: boolean;
}

const fin = (v: number) => (Number.isFinite(v) ? v : 0);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

/** The first HIRE_MONTHS months of the hire; null when no hire counts in the model year. */
export function hireMonths(model: CompanyModel, ctx: CompanyContext, whatIf: CompanyWhatIf = whatIfOf(model)): HireMonth[] | null {
  const use = hireInUse(whatIf.hire, model.groups, ctx.year);
  if (!use) return null;
  const { hire } = use;
  const loss = whatIf.clientLoss;
  const commission = onCommission(use.group);
  const costs = (levers: CompanyWhatIf, id: string) => {
    const g = calcCompany(model, ctx, levers).groups.find((x) => x.id === id)!;
    return { revenue: g.revenuePerFte, parts: g.costParts ?? personCostParts(g.avgGross, ctx), fte: g.count };
  };
  // A whole year at the group's share, and the model year as calcCompany has it.
  const full = { ...costs({ ...whatIf, clientLoss: undefined, hire: undefined }, hire.groupId), fte: hire.count };
  const first = costs(whatIf, HIRE_GROUP_ID);

  const hours = monthHourShares(ctx.year, fin(model.hours.holidayDays));
  const months = Array.from({ length: HIRE_MONTHS }, (_, k) => {
    const i = hire.fromMonth - 1 + k;
    const share = rampShare(hire, k);
    return { k, i, share, invoiced: full.revenue * full.fte * hours[i % 12] * share * (i < 12 ? 1 - lostShare(loss, i) : 1) };
  });
  const invoicedFirst = sum(months.filter((m) => m.i < 12).map((m) => m.invoiced));

  const perHead = sum(model.costs.filter((c) => c.per === 'head').map((c) => fin(c.amount)));
  const pctOfSalary = sum(model.costs.filter((c) => c.per === 'pctOfSalary').map((c) => fin(c.amount))) / 100;
  let total = 0;
  return months.map(({ k, i, share, invoiced }): HireMonth => {
    const year = i < 12 ? first : full;
    // Fixed pay is a twelfth each month; commission follows what is invoiced.
    const invoicedYear = i < 12 ? invoicedFirst : full.revenue * full.fte;
    const part = !commission ? hire.count / 12 : invoicedYear > 0 ? year.fte * invoiced / invoicedYear : 0;
    const pay = year.parts.gross * part;
    const people = year.parts.total * part;
    const other = perHead * hire.count / 12 + pctOfSalary * pay;
    const once = k === 0 ? hire.onceEach * hire.count : 0;
    const net = invoiced - people - other - once;
    total += net;
    return { year: ctx.year + Math.floor(i / 12), month: i % 12 + 1, share, invoiced, pay, pension: year.parts.pension * part, people, other, once, net, total, commission };
  });
}

export interface CompanyHireResult {
  hire: CompanyHire;
  months: HireMonth[];
  /** The most the company has paid out on the hire (0 or more), and the month; null when it never does. */
  outlay: { amount: number; year: number; month: number } | null;
  /** The first month from which the hire has paid for itself, `after` months from the start; null: not in HIRE_MONTHS. */
  payBack: { year: number; month: number; after: number } | null;
  /** The operating result of the model year, after bonus, with and without the hire. */
  ebit: number;
  ebitWithout: number;
  change: number;
  /** What the hire gives in the calendar year after, before bonus. */
  nextYear: number;
}

/** Null when no hire counts in the model year. */
export function companyHireResult(model: CompanyModel, ctx: CompanyContext, whatIf: CompanyWhatIf = whatIfOf(model)): CompanyHireResult | null {
  const months = hireMonths(model, ctx, whatIf);
  if (!months || !whatIf.hire) return null;
  const low = months.reduce((a, b) => (b.total < a.total ? b : a));
  let back = months.length;
  while (back > 0 && months[back - 1].total >= 0) back--;
  const paid = months[back];
  const ebit = calcCompany(model, ctx, whatIf).ebit;
  const ebitWithout = calcCompany(model, ctx, { ...whatIf, hire: undefined }).ebit;
  return {
    hire: whatIf.hire,
    months,
    outlay: low.total < 0 ? { amount: -low.total, year: low.year, month: low.month } : null,
    payBack: paid ? { year: paid.year, month: paid.month, after: back + 1 } : null,
    ebit, ebitWithout, change: ebit - ebitWithout,
    nextYear: sum(months.filter((m) => m.year === ctx.year + 1).map((m) => m.net)),
  };
}
