/**
 * Where the client's money goes in the company model: the revenue as one line
 * (the "start here" equation), every krone split by who receives it, the costs
 * one by one, what is left after them, the owners' dividend, a guide to every
 * input with a typical band, and your own pay next to what you bring in.
 *
 * Everything here reads `calcCompany`'s result; nothing new is modelled. The
 * parts of `companyFlow` add up to the revenue exactly while the result after
 * tax is 0 or more. With a loss (`loss`) there is nothing to split, and the
 * flow says so instead.
 */

import {
  calcCompany, isBenchGroup, leaveGroupOf, onCommission, personCostParts, youEconomics, NEUTRAL_LEVERS,
  type CompanyContext, type CompanyModel, type CompanyResult, type YouEconomics, BONUS_POOL_MAX_PCT, DEFAULT_COMPANY_MODEL,
} from './companyCost';
import { buildModelFromAnswers, QUICK_DEFAULTS, type QuickGuessKey } from './companySetup';
import { corporateTaxPct, personalDividendTaxPct } from '../norwegianCalendar';

const fin = (v: number) => (Number.isFinite(v) ? v : 0);
const div = (a: number, b: number) => (b > 0 ? a / b : 0);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

// ── Start here ─────────────────────────────────────────────────────────────

/**
 * Revenue as one line: billing FTE × billed hours each × list price per hour ×
 * the share the client really pays = from own consultants. The averages are
 * weighted so the product is exact. Billing FTE are the delivery groups (the
 * bench and parental leave are not in them). Support groups that bill are
 * `otherBilling`; resold subcontractors are `resale`.
 */
export interface RevenueEquation {
  fte: number;
  hoursEach: number;
  listRate: number;
  realizationPct: number;
  fromConsultants: number;
  otherBilling: number;
  resale: number;
  revenue: number;
  costs: number;   // revenue − operating result
  ebit: number;
}

export function revenueEquation(r: CompanyResult): RevenueEquation {
  const del = r.groups.filter((g) => g.kind === 'delivery');
  const fte = sum(del, (g) => g.count);
  const hours = sum(del, (g) => g.billableHours * g.count);
  const listValue = sum(del, (g) => g.billableHours * g.count * g.hourlyRate);
  const fromConsultants = sum(del, (g) => g.revenue);
  return {
    fte,
    hoursEach: div(hours, fte),
    listRate: div(listValue, hours),
    realizationPct: div(fromConsultants, listValue) * 100,
    fromConsultants,
    otherBilling: r.consultingRevenue - fromConsultants,
    resale: r.resaleRevenue,
    revenue: r.revenue,
    costs: r.revenue - r.ebit,
    ebit: r.ebit,
  };
}

// ── Who gets the money ─────────────────────────────────────────────────────

export type Recipient = 'employees' | 'state' | 'suppliers' | 'accounting' | 'kept' | 'owners';
export const RECIPIENTS: readonly Recipient[] = ['employees', 'state', 'suppliers', 'accounting', 'kept', 'owners'];

export type FlowPartKind =
  | 'consultantPay' | 'supportPay' | 'holidayPension' | 'bonus'
  | 'employerTax' | 'companyTax'
  | 'subcontractors' | 'line'
  | 'depreciation' | 'interest'
  | 'kept' | 'dividend';

export interface FlowPart {
  key: string;
  kind: FlowPartKind;
  recipient: Recipient;
  /** A cost line's name; empty for the other parts (the UI names them). */
  label: string;
  value: number;
  /** Costs come before the operating result; the rest is what is left after them. */
  cost: boolean;
}

export interface OwnerShare {
  name: string;
  kind: 'person' | 'company';
  pct: number;
  amount: number;
  /** For a person: the dividend after personal dividend tax (before the shielding deduction). */
  afterTax: number | null;
  /** Other companies a company owner holds. */
  holdings: Array<{ name: string; pct: number }>;
}

export interface CompanyFlow {
  revenue: number;
  parts: FlowPart[];
  byRecipient: Record<Recipient, number>;
  /** The result after tax is below 0: nothing is left to split, the parts do not add up to the revenue. */
  loss: boolean;
  owners: OwnerShare[];
  /** The part of the dividend whose owners are not entered (shares below 100 %). */
  ownersUnlisted: number;
  personalDividendTaxPct: number;
}

/** The owners' shares together, %. Above 100 the dividend is split as if they were scaled down to 100. */
export function ownersPctTotal(model: Pick<CompanyModel, 'owners'>): number {
  return sum(model.owners ?? [], (o) => o.pct);
}

/**
 * The owners' shares of the dividend, and the part no listed owner gets.
 * Shares that add up to more than 100 % are scaled down to 100 %, so the
 * owners never get more than the dividend.
 */
export function ownerShares(model: CompanyModel, r: CompanyResult, year: number) {
  const tax = personalDividendTaxPct(year);
  const total = ownersPctTotal(model);
  const scale = total > 100 ? 100 / total : 1;
  const owners: OwnerShare[] = (model.owners ?? []).map((o) => {
    const amount = r.payout * (o.pct * scale / 100);
    return {
      name: o.name, kind: o.kind, pct: o.pct, amount,
      afterTax: o.kind === 'person' ? amount * (1 - tax / 100) : null,
      holdings: o.holdings ?? [],
    };
  });
  return { owners, ownersUnlisted: r.payout * ((100 - Math.min(100, total)) / 100), personalDividendTaxPct: tax };
}

export function companyFlow(model: CompanyModel, ctx: CompanyContext, r: CompanyResult): CompanyFlow {
  let consultantPay = 0;
  let supportPay = 0;
  let holidayPension = 0;
  let aga = 0;
  for (const g of r.groups) {
    const p = g.costParts ?? personCostParts(g.avgGross, ctx);
    if (g.kind === 'delivery') consultantPay += p.gross * g.count; else supportPay += p.gross * g.count;
    holidayPension += (p.holiday + p.pension) * g.count;
    aga += p.aga * g.count;
  }
  // Leave with full pay: the company pays the person and NAV refunds the salary up to 6G
  // and the holiday pay on that refund for 12 weeks. The refund comes off the pay first,
  // then holiday pay and pension, then AGA, so no part goes below 0 (the leave cost is ≥ 0).
  if (r.leave.count > 0 && r.leave.costPerFte > 0) {
    const p = leaveGroupOf(r.groups, model.selfGroupId)?.costParts ?? personCostParts(r.leave.gross, ctx);
    let navLeft = (r.leave.refundPerFte + r.leave.holidayRefundPerFte) * r.leave.count;
    const afterNav = (v: number) => { const t = Math.min(v, navLeft); navLeft -= t; return v - t; };
    supportPay += afterNav(p.gross * r.leave.count);
    holidayPension += afterNav((p.holiday + p.pension) * r.leave.count);
    aga += afterNav(p.aga * r.leave.count);
  }
  // The bonus earns AGA on the pot and its holiday pay; the rest goes to the employees.
  const bonusToEmployees = r.bonus / (1 + Math.max(0, fin(ctx.costConfig.payrollTaxPct)) / 100);
  aga += r.bonus - bonusToEmployees;

  const part = (key: string, kind: FlowPartKind, recipient: Recipient, value: number, cost: boolean, label = ''): FlowPart =>
    ({ key, kind, recipient, label, value: fin(value), cost });
  const parts: FlowPart[] = [
    part('consultantPay', 'consultantPay', 'employees', consultantPay, true),
    part('supportPay', 'supportPay', 'employees', supportPay, true),
    part('holidayPension', 'holidayPension', 'employees', holidayPension, true),
    part('bonus', 'bonus', 'employees', bonusToEmployees, true),
    part('employerTax', 'employerTax', 'state', aga, true),
    part('subcontractors', 'subcontractors', 'suppliers', r.resaleCost, true),
    ...r.lines.map((l) => part(`line-${l.id}`, 'line', 'suppliers', l.total, true, l.label)),
    part('depreciation', 'depreciation', 'accounting', r.depreciation, true),
    part('interest', 'interest', 'accounting', r.interest, false),
    part('companyTax', 'companyTax', 'state', r.tax, false),
    part('dividend', 'dividend', 'owners', r.payout, false),
    part('kept', 'kept', 'kept', r.kept, false),
  ];
  const byRecipient = Object.fromEntries(RECIPIENTS.map((k) => [k, sum(parts.filter((p) => p.recipient === k), (p) => p.value)])) as Record<Recipient, number>;
  return { revenue: r.revenue, parts, byRecipient, loss: r.afterTax < 0, ...ownerShares(model, r, ctx.year) };
}

export type FlowNodeKind = 'source' | 'revenue' | 'recipient' | 'part' | 'owner';
export interface FlowNode {
  id: string;
  kind: FlowNodeKind;
  recipient?: Recipient;
  /** For a source: own / other / resale. For a part: its FlowPart. For an owner: its index, or -1 for owners not entered. */
  source?: 'own' | 'other' | 'resale';
  part?: FlowPart;
  owner?: number;
  value: number;
}

/**
 * The money flow as nodes and links for a Sankey diagram: where the revenue
 * comes from, the recipients, their parts, and the dividend per owner. Empty
 * nodes are left out. Null with a loss: there is nothing to split.
 */
export function flowGraph(flow: CompanyFlow, eq: RevenueEquation): { nodes: FlowNode[]; links: Array<{ source: number; target: number; value: number }> } | null {
  if (flow.loss || !(flow.revenue > 0)) return null;
  const nodes: FlowNode[] = [];
  const links: Array<{ source: number; target: number; value: number }> = [];
  const add = (n: FlowNode) => { nodes.push(n); return nodes.length - 1; };
  const revenue = add({ id: 'revenue', kind: 'revenue', value: flow.revenue });
  ([['own', eq.fromConsultants], ['other', eq.otherBilling], ['resale', eq.resale]] as const).forEach(([source, value]) => {
    if (value > 0) links.push({ source: add({ id: `source-${source}`, kind: 'source', source, value }), target: revenue, value });
  });
  for (const recipient of RECIPIENTS) {
    const value = flow.byRecipient[recipient];
    if (!(value > 0)) continue;
    const at = add({ id: `recipient-${recipient}`, kind: 'recipient', recipient, value });
    links.push({ source: revenue, target: at, value });
    if (recipient === 'owners') {
      flow.owners.forEach((o, i) => {
        if (o.amount > 0) links.push({ source: at, target: add({ id: `owner-${i}`, kind: 'owner', recipient, owner: i, value: o.amount }), value: o.amount });
      });
      if (flow.ownersUnlisted > 0 && flow.owners.length) {
        links.push({ source: at, target: add({ id: 'owner-unlisted', kind: 'owner', recipient, owner: -1, value: flow.ownersUnlisted }), value: flow.ownersUnlisted });
      }
    } else if (recipient !== 'kept') {
      for (const p of flow.parts) {
        if (p.recipient === recipient && p.value > 0) links.push({ source: at, target: add({ id: `part-${p.key}`, kind: 'part', recipient, part: p, value: p.value }), value: p.value });
      }
    }
  }
  return { nodes, links };
}

/** The costs one by one, biggest first, without the empty ones. */
export function costParts(flow: CompanyFlow): FlowPart[] {
  return flow.parts.filter((p) => p.cost && p.value > 0).sort((a, b) => b.value - a.value);
}

// ── Guess guide ────────────────────────────────────────────────────────────

/**
 * Typical bands for a Norwegian IT consultancy. Rules of thumb, not
 * statistics, except where a source is named.
 */
export const GUIDE_BANDS = {
  /** List price per hour, kr, without VAT. */
  rate: [1300, 1800],
  /** Billable share of the whole delivery staff, the bench counted, %. */
  billable: [80, 90],
  /** Share of the list price the client really pays, %. */
  realization: [95, 100],
  /** Bench as a share of the delivery staff with the bench, yearly average, %. */
  benchShare: [3, 10],
  /** Sick leave, % of working time. About SSB's sickness absence for information and communication. */
  sick: [4, 5],
  /** Courses and internal time, % of working time. */
  internal: [2, 6],
  /** Employer pension (OTP), % of salary. The law's minimum is 2 %. */
  pension: [5, 7],
  /** Running costs per person, as a factor of the quick setup's per-person defaults. */
  runningFactor: [0.8, 1.2],
  /** Mark-up on resold subcontractors, %. */
  markup: [5, 20],
} as const;

/** Holiday days per year by law (ferieloven); 25 is common. */
export const LAW_HOLIDAY_DAYS = 21;

/** The running costs per person of the model the quick setup builds from its defaults. */
export function runningCostReference(ctx: CompanyContext): number {
  const r = calcCompany(buildModelFromAnswers(QUICK_DEFAULTS, DEFAULT_COMPANY_MODEL), ctx);
  return div(r.linesTotal, r.heads);
}

export type GuideKey =
  | 'rate' | 'billable' | 'realization' | 'salary' | 'bench' | 'leave' | 'sick' | 'internal' | 'pension'
  | 'running' | 'supportSalary' | 'markup' | 'bonus' | 'payout' | 'employerTax' | 'companyTax' | 'holidayDays';
export type GuideUnit = 'krPerHour' | 'pct' | 'kr' | 'fte' | 'days';
export type GuideVerdict = 'typical' | 'low' | 'high' | 'yours' | 'law';
export type GuideSource = 'answer' | 'default' | 'accounts' | 'settings' | 'law';
/** Where the input is edited: a block of the page, and the field in it when it has its own. */
export type GuideEdit = 'people' | 'hoursSick' | 'hoursInternal' | 'hoursHoliday' | 'costs' | 'costsBonus' | 'costsMarkup' | 'ownersPayout';

export interface GuideRow {
  key: GuideKey;
  unit: GuideUnit;
  value: number;
  /** The figure the band is compared with, when it is not `value` (billable share: the bench counted). */
  compared: number;
  band: readonly [number, number] | null;
  verdict: GuideVerdict;
  source: GuideSource;
  /** A small step up and what it does to the operating result (after bonus); null when it changes nothing there. */
  nudge: { step: number; ebitDelta: number } | null;
  /** The salary row only: commission pay is in the average, and the step moves fixed salaries only. */
  commission?: true;
  edit: GuideEdit | null;
}

/** Answers whose quick-setup key can be "don't know" or moved by the fit to the accounts. */
const QUICK_KEY: Partial<Record<GuideKey, QuickGuessKey>> = {
  rate: 'rateAverage', billable: 'typicalBillablePct', realization: 'realizationPct', salary: 'salary', running: 'office',
};

/**
 * Every input of the model with what is normal and what a small change does.
 * `marketBand` is the SSB middle half for your occupation (the salary band);
 * without it the average salary has no band.
 */
export function guessGuide(
  model: CompanyModel,
  ctx: CompanyContext,
  opts: { marketBand?: { low: number; high: number } | null } = {},
): GuideRow[] {
  // The guide judges the inputs as saved, so the what-if levers stay out of it.
  const r = calcCompany(model, ctx, NEUTRAL_LEVERS);
  const eq = revenueEquation(r);
  const del = r.groups.filter((g) => g.kind === 'delivery');
  const bench = r.groups.filter((g) => g.kind === 'support' && isBenchGroup(g));
  const support = r.groups.filter((g) => g.kind === 'support' && !isBenchGroup(g));
  const benchFte = sum(bench, (g) => g.count);
  const meanOf = (gs: typeof del, f: (g: (typeof del)[number]) => number) => div(sum(gs, (g) => f(g) * g.count), sum(gs, (g) => g.count));

  const source = (key: GuideKey): GuideSource => {
    const q = QUICK_KEY[key];
    if (q && model.accounts?.fitMoves?.some((m) => m.key === q)) return 'accounts';
    if (q && model.quick?.dontKnow.includes(q)) return 'default';
    return 'answer';
  };
  const verdict = (v: number, band: readonly [number, number] | null): GuideVerdict =>
    !band ? 'yours' : v < band[0] - 1e-9 ? 'low' : v > band[1] + 1e-9 ? 'high' : 'typical';
  const nudge = (step: number, mut: (m: CompanyModel) => void, c: CompanyContext = ctx) => {
    const m = structuredClone(model);
    mut(m);
    return { step, ebitDelta: calcCompany(m, c, NEUTRAL_LEVERS).ebit - r.ebit };
  };
  const delivery = (m: CompanyModel, f: (g: CompanyModel['groups'][number]) => void) => m.groups.forEach((g) => { if (g.kind === 'delivery') f(g); });

  const rows: GuideRow[] = [];
  const add = (row: Omit<GuideRow, 'compared' | 'verdict'> & { compared?: number; verdict?: GuideVerdict }) =>
    rows.push({ ...row, compared: row.compared ?? row.value, verdict: row.verdict ?? verdict(row.compared ?? row.value, row.band) });

  if (del.length) {
    add({
      key: 'rate', unit: 'krPerHour', value: eq.listRate, band: GUIDE_BANDS.rate, source: source('rate'), edit: 'people',
      nudge: nudge(50, (m) => { delivery(m, (g) => { g.hourlyRate += 50; }); if (m.self?.hourlyRate != null) m.self.hourlyRate += 50; }),
    });
    add({
      key: 'billable', unit: 'pct', value: r.meanUtilizationPct, band: GUIDE_BANDS.billable, source: source('billable'), edit: 'people',
      compared: div(sum(del, (g) => g.billablePct * g.count), r.deliveryFte + benchFte),
      nudge: nudge(1, (m) => {
        delivery(m, (g) => { g.billablePct = Math.min(100, g.billablePct + 1); });
        if (m.self?.billablePct != null) m.self.billablePct = Math.min(100, m.self.billablePct + 1);
      }),
    });
    add({
      key: 'realization', unit: 'pct', value: eq.realizationPct, band: GUIDE_BANDS.realization, source: source('realization'), edit: 'people',
      nudge: nudge(1, (m) => delivery(m, (g) => { g.realizationPct = Math.min(100, g.realizationPct + 1); })),
    });
    const salaryBand = opts.marketBand ? [opts.marketBand.low, opts.marketBand.high] as const : null;
    add({
      key: 'salary', unit: 'kr', value: meanOf(del, (g) => g.avgGross), band: salaryBand, source: source('salary'), edit: 'people',
      // Commission follows the billing, so a salary step moves the groups with fixed pay only.
      nudge: del.every(onCommission) ? null : nudge(10_000, (m) => delivery(m, (g) => { g.avgGross += 10_000; })),
      ...(del.some(onCommission) ? { commission: true as const } : {}),
    });
    const benchBase = r.deliveryFte + benchFte;
    add({
      key: 'bench', unit: 'fte', value: benchFte, source: 'answer', edit: 'people',
      // Without a bench group there is nothing to compare or change here.
      band: bench.length ? [benchBase * GUIDE_BANDS.benchShare[0] / 100, benchBase * GUIDE_BANDS.benchShare[1] / 100] : null,
      nudge: bench.length ? nudge(1, (m) => { const g = m.groups.find((x) => x.id === bench[0].id); if (g) g.count += 1; }) : null,
    });
  }
  add({
    key: 'leave', unit: 'fte', value: r.leave.count, band: null, source: 'answer', edit: 'people',
    nudge: nudge(1, (m) => { m.leave = { count: (m.leave?.count ?? 0) + 1, fullPay: m.leave?.fullPay ?? true }; }),
  });
  add({
    key: 'sick', unit: 'pct', value: model.hours.sickPct, band: GUIDE_BANDS.sick, source: 'answer', edit: 'hoursSick',
    nudge: nudge(1, (m) => { m.hours.sickPct = Math.min(100, m.hours.sickPct + 1); }),
  });
  add({
    key: 'internal', unit: 'pct', value: model.hours.internalPct, band: GUIDE_BANDS.internal, source: 'answer', edit: 'hoursInternal',
    nudge: nudge(1, (m) => { m.hours.internalPct = Math.min(100, m.hours.internalPct + 1); }),
  });
  add({
    key: 'pension', unit: 'pct', value: ctx.otpPct, band: GUIDE_BANDS.pension, source: 'settings', edit: null,
    nudge: nudge(1, () => {}, { ...ctx, otpPct: ctx.otpPct + 1 }),
  });
  const ref = runningCostReference(ctx);
  add({
    key: 'running', unit: 'kr', value: div(r.linesTotal, r.heads), band: [ref * GUIDE_BANDS.runningFactor[0], ref * GUIDE_BANDS.runningFactor[1]],
    source: source('running'), edit: 'costs',
    nudge: nudge(10, (m) => { m.costs.forEach((c) => { c.amount *= 1.1; }); }),
  });
  if (support.length) {
    add({
      key: 'supportSalary', unit: 'kr', value: meanOf(support, (g) => g.avgGross), band: null, source: 'answer', edit: 'people',
      nudge: nudge(100_000, (m) => m.groups.forEach((g) => { if (g.kind === 'support' && !isBenchGroup(g)) g.avgGross += 100_000; })),
    });
  }
  if ((model.resale?.cost ?? 0) > 0) {
    add({
      key: 'markup', unit: 'pct', value: model.resale!.markupPct, band: GUIDE_BANDS.markup, source: 'answer', edit: 'costsMarkup',
      nudge: nudge(1, (m) => { if (m.resale) m.resale.markupPct += 1; }),
    });
  }
  add({
    key: 'bonus', unit: 'pct', value: model.bonus.poolPct, band: null, source: 'answer', edit: 'costsBonus',
    nudge: nudge(1, (m) => { m.bonus.poolPct = Math.min(BONUS_POOL_MAX_PCT, m.bonus.poolPct + 1); }),
  });
  add({ key: 'payout', unit: 'pct', value: model.payoutPct ?? 0, band: null, source: 'answer', edit: 'ownersPayout', nudge: null });
  add({ key: 'employerTax', unit: 'pct', value: ctx.costConfig.payrollTaxPct, band: null, verdict: 'law', source: 'law', edit: null, nudge: null });
  add({ key: 'companyTax', unit: 'pct', value: corporateTaxPct(ctx.year), band: null, verdict: 'law', source: 'law', edit: null, nudge: null });
  add({
    key: 'holidayDays', unit: 'days', value: model.hours.holidayDays, band: null, source: 'law', edit: 'hoursHoliday',
    verdict: model.hours.holidayDays < LAW_HOLIDAY_DAYS ? 'low' : 'law',
    nudge: nudge(1, (m) => { m.hours.holidayDays += 1; }),
  });
  return rows;
}

/** How many inputs are typical, and how many lie outside their band. */
export function guideCounts(rows: GuideRow[]): { typical: number; off: number } {
  return { typical: rows.filter((r) => r.verdict === 'typical').length, off: rows.filter((r) => r.verdict === 'low' || r.verdict === 'high').length };
}

// ── Your pay next to what you bring in ─────────────────────────────────────

export interface PaySide {
  gross: number;
  /** Salary, holiday pay and pension. */
  pay: number;
  aga: number;
  cost: number;
  /** What the company has left of what the client pays for you, before shared costs. */
  left: number;
  /** Salary per 100 kr the client pays for you. */
  per100: number;
  /**
   * Pay, employer's tax and what is left, per 100 kr the client pays for you.
   * They add up to 100; left is below 0 when your cost is above what the client pays (0 each with no revenue).
   */
  split: { pay: number; aga: number; left: number };
}

export interface PayComparison {
  /** What the client pays for you in a year: your billable hours × list rate × realization. */
  revenue: number;
  hours: number;
  billedPerHour: number;
  now: PaySide;
  target: PaySide | null;
  /** salaryPct: the target salary against today's, in % (0 when there is no salary today). */
  change: { salary: number; salaryPct: number; cost: number; hours: number; weeks: number; sharePct: number } | null;
  /** What you have billed so far this year, from the months on assignment. */
  billedSoFar: number | null;
}

/**
 * Your pay today and at the target salary, against what the client pays for
 * you. Built on `youEconomics`: pass the page's result for today (`atNow`) so
 * it is not solved again.
 */
export function payComparison(
  model: CompanyModel,
  ctx: CompanyContext,
  r: CompanyResult,
  atNow: YouEconomics = youEconomics(model, ctx, r),
): PayComparison {
  const hours = r.you.billableHours;
  const billedPerHour = r.you.listRate * r.you.realizationPct / 100;
  const revenue = atNow.revenue;
  const side = (gross: number): PaySide => {
    const y = gross === atNow.gross ? atNow : youEconomics(model, ctx, r, gross, atNow);
    const p = personCostParts(y.gross, ctx, ctx.ownOtpLeftOut);
    const pay = p.gross + p.holiday + p.pension;
    const left = y.revenue - y.ownCost;
    const per100 = (v: number) => div(v, revenue) * 100;
    return {
      gross: y.gross, pay, aga: p.aga, cost: y.ownCost, left, per100: y.salarySharePct,
      split: { pay: per100(pay), aga: per100(p.aga), left: per100(left) },
    };
  };
  const now = side(atNow.gross);
  const t = model.salaryTarget;
  const target = t && t.gross > 0 ? side(t.gross) : null;
  const change = target ? (() => {
    const cost = target.cost - now.cost;
    const h = div(cost, billedPerHour);
    const salaryPct = now.gross > 0 ? (target.gross / now.gross - 1) * 100 : 0;
    return { salary: target.gross - now.gross, salaryPct, cost, hours: h, weeks: div(h, ctx.hoursPerDay * 5), sharePct: div(cost, revenue) * 100 };
  })() : null;
  const months = t?.monthsOnAssignment;
  return { revenue, hours, billedPerHour, now, target, change, billedSoFar: months != null ? revenue * months / 12 : null };
}
