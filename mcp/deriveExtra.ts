// Blob -> insight glue for the read gaps: what the Budget, Assets, Forecast and
// Salary pages show that the first read tools did not return. Same rules as
// derive.ts: only pure src/lib modules, and each derivation names the app code
// it mirrors, so MCP numbers match what the UI shows.

import type { ExportPayload, InflationPoint } from '../src/context/FinanceContext';
import { calcRecommendations } from '../src/lib/calculations';
import { computeEquityBreakdown, sumSavings } from '../src/lib/equity';
import { myHouseValue, ownershipShares } from '../src/lib/ownership';
import { withLinkedPayments } from '../src/lib/debt';
import { DEFAULT_GROWTH_RATES } from '../src/lib/appDefaults';
import { osloMonthKey, yearOf } from '../src/lib/date';
import { excludedTransferIds } from '../src/lib/transferRules';
import { withoutOneOffs } from '../src/lib/segments';
import { withoutOutlays } from '../src/lib/outlays';
import { discretionarySpendForMonth, envelopeCarryIn, reconcile } from '../src/lib/envelopes';
import { recordedFixedExpenses } from '../src/lib/snapshots';
import { leftToSpend } from '../src/lib/leftToSpend';
import { postingStatus } from '../src/lib/postingStatus';
import { assetGrowthProjection } from '../src/lib/assetProjection';
import { foreignWealthByYear } from '../src/lib/foreignPension';
import { forecastBands } from '../src/lib/scenarioBands';
import { fireFigures } from '../src/lib/fire';
import { EMPTY_SCENARIO, scenarioOver } from '../src/lib/forecastProjection';
import { billingByMonth, billingByYear, commissionOf } from '../src/lib/billing';
import { salaryMonthSeries, salaryYoyByYear, compByYear, compByJobYear, hasMultiJobYear, hoursVsHourlyByYear } from '../src/lib/salaryHistory';
import { mortgagePlanPaydown } from '../src/lib/savingsAllocation';
import {
  budgetPlan,
  projectionIncome,
  forecast,
  incomeStats,
  monthBudgetView,
  mortgageOwed,
  netWorth,
  savingsView,
  spouseWealth,
  type ForecastOverrides,
} from './derive';

const round = (n: number): number => Math.round(n);
const pct1 = (n: number): number => Math.round(n * 10) / 10;

const OSLO_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', day: 'numeric' });
/** Today's day of the month in Europe/Oslo (the MCP host may run in UTC). */
const osloDayOfMonth = (d: Date = new Date()): number => Number(OSLO_DAY.format(d));

// ---- budget: one month's can-spend and fixed-expense status ---------------

/**
 * The Budget page's figures for `monthKey`, as FinanceContext derives them for
 * the month on screen: a past month with a recorded snapshot reads that month's
 * fixed expenses and savings. `canSpend` is the "Kan bruke" figure
 * (calcRecommendations' recommendedSpending), `spentSoFar` the envelope-aware
 * discretionary spend (SpendVsPlan), `leftToSpend` the difference,
 * lower by what fixed costs and savings take above the income (then `canSpend` is 0),
 * except in a month with no purchase to count from, where it is the plan, 0.
 * `perDayLeft` is what is left to spend (0 when over) split over the days left
 * in the month, today included: all its days for a future month or when no
 * purchase is recorded this month or the month before, null for a month that is
 * over. Each fixed expense gets its posting status
 * (src/lib/postingStatus.ts) from today's destination, pause switch and stamp,
 * also for a recorded month, and, when linked to a category or match pattern,
 * its envelope for the month: a rollover envelope's room includes what it
 * `carried` in from last month (FinanceContext `envelopeCarry`), and so does the
 * envelope-aware `spentSoFar`. `todayDay` is today's day of the month in Oslo.
 */
export function budgetMonth(blob: ExportPayload, monthKey: string, nowKey = osloMonthKey(), todayDay = osloDayOfMonth()) {
  const live = blob.fixedExpenses ?? [];
  const { fixed: viewFixed, fromSnapshot, income, pool, planPaydown, target, monthSaving, contributions, totalFixed } =
    monthBudgetView(blob, monthKey, nowKey);
  const { typical, volatility } = incomeStats(blob, monthKey);
  // A month adjustment restated as the percent calcRecommendations takes (FinanceContext `monthSavingsTargetPercent`).
  const targetPool = pool + planPaydown;
  const monthTargetPct = monthSaving === undefined
    ? target
    : targetPool > 0 ? Math.min(100, ((monthSaving + planPaydown) / targetPool) * 100) : 0;
  const plan = calcRecommendations(income, typical, totalFixed, volatility, monthTargetPct, contributions + planPaydown);

  // The spend set: transfers netted out, outlays and one-offs left out (FinanceContext `budgetTransactions`).
  const txs = blob.dailyTransactions ?? [];
  const excluded = excludedTransferIds(txs, blob.transferRules ?? []);
  const purchases = withoutOutlays(txs.filter((tx) => !excluded.has(tx.id)));
  const budgetTx = withoutOneOffs(purchases);
  const snapshots = blob.balanceSnapshots ?? {};
  const { carry } = envelopeCarryIn(budgetTx, viewFixed, monthKey, (m) => recordedFixedExpenses(snapshots, m, nowKey, live));
  const spent = discretionarySpendForMonth(budgetTx, viewFixed, monthKey, carry);
  const rec = reconcile(viewFixed, budgetTx, monthKey, carry);
  const left = leftToSpend({ plan: plan.recommendedSpending, spent, income, reserved: totalFixed, purchases, monthKey, nowKey, todayDay });

  const liveById = new Map(live.map((e) => [e.id, e]));
  return {
    fixedExpensesFromSnapshot: fromSnapshot,
    canSpend: {
      canSpend: left.plan,
      spentSoFar: left.spent,
      leftToSpend: left.left,
      perDayLeft: left.perDay,
      daysLeft: left.daysLeft,
      conservativeMode: plan.conservativeMode,
      conservativeReason: plan.conservativeReason,
    },
    fixedExpenseStatus: viewFixed.map((e) => {
      // The live stamp is the one the monthly work moves; a snapshot copy may be older.
      const stamp = liveById.get(e.id) ?? e;
      const env = rec.byExpenseId.get(e.id);
      const posting = postingStatus(stamp, monthKey, nowKey);
      return {
        id: e.id,
        name: e.name,
        amount: round(e.amount),
        type: e.type,
        destination: stamp.destinationKind ?? null,
        status: posting.status,
        startsMonth: posting.startsMonth,
        lastPostedMonth: stamp.lastPostedMonth ?? null,
        envelope: env
          ? { budgeted: round(env.budgeted), carried: round(env.carried), spent: round(env.actual), left: round(env.remaining), status: env.status, shared: env.expenseIds.length > 1 }
          : null,
      };
    }),
  };
}

// ---- assets: the growth projection ---------------------------------------

/**
 * The Assets page's growth projection for the live month: each bucket, the
 * debt, the wealth tax and the total with its bear/bull band, per year.
 * Mirrors AssetPage (src/lib/assetProjection.ts); the yearly saving is the
 * current month's planned saving (FinanceContext `currentPlanMonthlySaving`).
 */
export function assetProjection(blob: ExportPayload, years = 15, nowKey = osloMonthKey()) {
  const assets = blob.assets;
  const eq = computeEquityBreakdown(assets, nowKey);
  const m = mortgageOwed(blob, nowKey);
  const annualSavings = Math.max(0, budgetPlan(blob, nowKey, projectionIncome(blob, nowKey)).planMonthlySaving * 12);
  const rates = {
    stocks: blob.growthReturnRate ?? DEFAULT_GROWTH_RATES.growthReturnRate,
    crypto: blob.cryptoGrowthRate ?? DEFAULT_GROWTH_RATES.cryptoGrowthRate,
    cash: blob.cashGrowthRate ?? DEFAULT_GROWTH_RATES.cashGrowthRate,
    house: blob.houseGrowthRate ?? DEFAULT_GROWTH_RATES.houseGrowthRate,
  };
  const { points } = assetGrowthProjection({
    start: { stocks: eq.netInvestment, crypto: eq.netCrypto, cash: sumSavings(assets) + assets.bsu + assets.bufferAccount, house: eq.houseEquity, companies: assets.companies },
    homeValue: myHouseValue(assets, nowKey),
    mortgage: {
      balance: m.balance, ratePct: m.ratePct, termYears: m.paymentTermMonths / 12, loanType: m.loanType,
      extraMonthly: mortgagePlanPaydown(m, blob.fixedExpenses ?? [], blob.savingsAllocations),
    },
    annualSavings,
    rates,
    debts: withLinkedPayments(blob.debts ?? [], blob.fixedExpenses ?? [], blob.savingsAllocations),
    monthKey: nowKey,
    region: blob.region ?? 'no',
    ownShare: ownershipShares(assets, nowKey).own,
    spouse: spouseWealth(blob),
    foreignWealthByYear: foreignWealthByYear(blob.pension, Number(nowKey.slice(0, 4)), years),
    years,
  });
  const spouse = spouseWealth(blob);
  return {
    ratesPct: rates,
    annualSavings: round(annualSavings),
    // The spouse the wealth tax counts, held flat; netWealth null = taken as equal to the user's.
    ...(spouse ? { wealthTaxSpouse: spouse } : {}),
    points: points.map((p) => ({
      year: p.year,
      stocks: p.stocks,
      crypto: p.crypto,
      cash: p.cash,
      homeEquity: p.house,
      companies: p.companies,
      debt: p.debt,
      wealthTax: p.wealthTax,
      total: p.total,
      bandLow: round(p.band[0]),
      bandHigh: round(p.band[1]),
    })),
  };
}

// ---- forecast: scenario B, bands and FIRE ----------------------------------

/**
 * What the Forecast page adds around scenario A: the bear/bull band per year
 * (src/lib/scenarioBands.ts `forecastBands`), scenario B (its unset levers
 * follow A, `scenarioOver`), and the FIRE tile (src/lib/fire.ts). `a` is the
 * result of `forecast` for the same blob, month and overrides.
 */
export function forecastExtras(blob: ExportPayload, a: ReturnType<typeof forecast>, monthKey = osloMonthKey()) {
  const fa = blob.forecastAssumptions;
  const bLevers = scenarioOver(fa?.b ?? EMPTY_SCENARIO, a.scenario);
  const overridesB: ForecastOverrides = {
    raisePct: bLevers.raisePct,
    savingsPct: bLevers.savingsPct,
    returnPct: bLevers.returnPct,
    inflationPct: bLevers.inflationPct,
    years: bLevers.years,
  };
  const b = forecast(blob, overridesB, monthKey);
  const bands = forecastBands(a.projection, a.scenario.returnPct, a.scenario.years);
  const aFinal = a.projection[a.projection.length - 1]?.netWorth ?? 0;
  const bFinal = b.projection[b.projection.length - 1]?.netWorth ?? 0;
  // Consumption only: the fixed expenses without the savings transfers (ForecastPage).
  const fire = fireFigures(savingsView(blob, monthKey).fixedTotal, netWorth(blob, monthKey), a.projection);
  return {
    bands: a.projection.map((p, i) => ({ yearLabel: p.yearLabel, low: round(bands[i][0]), high: round(bands[i][1]) })),
    scenarioB: {
      compareOn: fa?.compareOn ?? false,
      scenario: { ...b.scenario, extraMonthly: bLevers.extraMonthly },
      projection: b.projection.map((p) => ({
        yearLabel: p.yearLabel,
        gross: round(p.gross),
        net: round(p.net),
        netWorth: round(p.netWorth),
        netWorthReal: round(p.netWorthReal),
      })),
      finalNetWorthA: round(aFinal),
      finalNetWorthB: round(bFinal),
      aMinusB: round(aFinal - bFinal),
    },
    fire: fire
      ? {
          annualEssential: round(fire.annualEssential),
          fiNumber: round(fire.fiNumber),
          progressPct: pct1(fire.progressPct),
          fiYear: fire.fiYear,
          yearsToFi: fire.yearsToFi,
        }
      : null,
  };
}

// ---- salary: history for every year ---------------------------------------

/**
 * The Salary page's year views: total comp per year (base, on-call, bonus,
 * commission when there is any, overtime; per job when a year has more than one), the change against the year before with CPI next to it, and the
 * hours a week and effective hourly pay. With `year`, also that year's months,
 * salary rows, bonuses, overtime and actual-hours rows. `inflation` is the SSB
 * CPI series (empty outside Norway or when SSB is out of reach: the CPI fields
 * are then 0 or null, as on the page).
 */
export function salaryHistory(blob: ExportPayload, inflation: InflationPoint[], year?: number, nowKey = osloMonthKey()) {
  const series = salaryMonthSeries(blob.salaries ?? [], blob.jobs ?? [], blob.hoursSnapshots ?? [], inflation, nowKey);
  const bonuses = blob.bonuses ?? [];
  const overtime = blob.overtime ?? [];
  const comp = compByYear(series, bonuses, overtime);
  const perJob = compByJobYear(series, bonuses, overtime);
  const byJob = hasMultiJobYear(perJob) ? new Map(perJob.map((r) => [r.year, r.byJob])) : null;
  const yoy = new Map(salaryYoyByYear(series).map((r) => [r.year, r]));
  const hours = new Map(hoursVsHourlyByYear(comp, series).map((r) => [r.year, r]));
  const years = comp.map((r) => {
    const change = yoy.get(r.year);
    return {
      year: r.year,
      base: round(r.base),
      onCall: round(r.onCall),
      bonus: round(r.bonus),
      ...(r.commission > 0 ? { commission: round(r.commission) } : {}),
      overtime: round(r.overtime),
      total: round(r.total),
      // The total per job, as the page's "per job" chart; jobId null = rows without a job.
      ...(byJob ? { byJob: Object.entries(byJob.get(r.year) ?? {}).map(([jobId, kr]) => ({ jobId: jobId || null, total: round(kr) })) } : {}),
      salaryChangePct: change?.salaryPct ?? null,
      cpiChangePct: change?.cpiPct ?? null,
      realGapPct: change?.gap ?? null,
      hoursPerWeek: hours.get(r.year)?.hoursPerWeek ?? 0,
      effectiveHourly: hours.get(r.year)?.hourly ?? 0,
    };
  });
  const inYear = (date: string) => year !== undefined && yearOf(date) === year;
  return {
    cpiAvailable: inflation.length > 0,
    years,
    detail: year === undefined
      ? null
      : {
          year,
          months: series.filter((p) => inYear(p.month)).map((p) => ({
            month: p.month,
            baseAnnual: round(p.grossAnnual),
            totalAnnual: round(p.totalAnnual),
            hoursPerWeek: p.hoursPerWeek,
            nominalHourly: round(p.nominalHourly),
            realHourly: p.realHourly === null ? null : round(p.realHourly),
          })),
          salaryRows: (blob.salaries ?? []).filter((s) => inYear(s.effectiveDate)).sort((x, z) => x.effectiveDate.localeCompare(z.effectiveDate)),
          bonuses: bonuses.filter((b) => inYear(b.date)).sort((x, z) => x.date.localeCompare(z.date)),
          overtime: overtime.filter((o) => inYear(o.date)).sort((x, z) => x.date.localeCompare(z.date)),
          hoursSnapshots: (blob.hoursSnapshots ?? []).filter((h) => inYear(h.periodMonth)).sort((x, z) => x.periodMonth.localeCompare(z.periodMonth)),
        },
  };
}

/**
 * The Salary page's billed hours: every stored row, and what each job invoiced
 * against what it paid, per month and per year (a year's pay also holds the
 * commission paid in its months without billed hours, `otherCommission`). `commissionAtPct` is the job's
 * commission percent of the month's invoiced amount (null without a percent).
 */
export function billing(blob: ExportPayload) {
  const jobs = blob.jobs ?? [];
  const months = billingByMonth(blob.billedHours ?? [], {
    salaries: blob.salaries ?? [], jobs, bonuses: blob.bonuses ?? [], overtime: blob.overtime ?? [],
  });
  const figures = (r: { hours: number; invoiced: number; pay: number; paySharePct: number | null }) => ({
    hours: r.hours, invoiced: round(r.invoiced), pay: round(r.pay),
    paySharePct: r.paySharePct === null ? null : Math.round(r.paySharePct * 10) / 10,
  });
  return {
    jobs: jobs.map((j) => ({ id: j.id, employer: j.employer, role: j.role, billingRate: j.billingRate ?? null, commissionPct: j.commissionPct ?? null })),
    rows: [...(blob.billedHours ?? [])].sort((a, b) => b.periodMonth.localeCompare(a.periodMonth)),
    months: months.map((m) => {
      const pct = jobs.find((j) => j.id === m.jobId)?.commissionPct;
      return { month: m.month, jobId: m.jobId, ...figures(m), commissionAtPct: pct ? commissionOf(m.invoiced, pct) : null };
    }),
    years: billingByYear(months, blob.bonuses ?? []).map((y) => ({ year: y.year, jobId: y.jobId, months: y.months, ...figures(y), otherCommission: round(y.otherCommission) })),
  };
}
