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
import { fixedExpensesForMonth } from '../src/lib/snapshots';
import { savingsBase, savingsContributionTotal, savingsForMonth } from '../src/lib/savingsRate';
import { planPaydownTotal } from '../src/lib/savingsAllocation';
import { excludedTransferIds } from '../src/lib/transferRules';
import { isOutlay, withoutOneOffs } from '../src/lib/segments';
import { discretionarySpendForMonth, reconcile } from '../src/lib/envelopes';
import { postingStatus } from '../src/lib/postingStatus';
import { assetGrowthProjection } from '../src/lib/assetProjection';
import { forecastBands } from '../src/lib/scenarioBands';
import { fireFigures } from '../src/lib/fire';
import { EMPTY_SCENARIO, scenarioOver } from '../src/lib/forecastProjection';
import { salaryMonthSeries, salaryYoyByYear, compByYear, hoursVsHourlyByYear } from '../src/lib/salaryHistory';
import {
  budgetPlan,
  effectiveIncome,
  forecast,
  incomeStats,
  mortgageOwed,
  netWorth,
  savingsView,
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
 * discretionary spend (SpendVsPlan), `leftToSpend` the difference.
 * `perDayLeft` is what is left to spend (0 when over) split over the days left
 * in the month, today included: all its days for a future month, null for a
 * month that is over. Each fixed expense gets its posting status
 * (src/lib/postingStatus.ts) from today's destination, pause switch and stamp,
 * also for a recorded month, and, when linked to a category or match pattern,
 * its envelope for the month. `todayDay` is today's day of the month in Oslo.
 */
export function budgetMonth(blob: ExportPayload, monthKey: string, nowKey = osloMonthKey(), todayDay = osloDayOfMonth()) {
  const snapshots = blob.balanceSnapshots ?? {};
  const live = blob.fixedExpenses ?? [];
  const viewFixed = fixedExpensesForMonth(snapshots, live, monthKey, nowKey);
  const fromSnapshot = monthKey < nowKey && snapshots[monthKey]?.fixedExpenses !== undefined;
  const housingMode = blob.housingMode ?? 'first_buyer';
  // A recorded month keeps the housing mode it had (FinanceContext `viewHousingMode`).
  const viewHousingMode = monthKey < nowKey ? snapshots[monthKey]?.housingMode ?? housingMode : housingMode;

  const income = effectiveIncome(blob, monthKey);
  const pool = savingsBase(income, viewFixed);
  const planPaydown = planPaydownTotal(blob.savingsAllocations, viewFixed, blob.debts ?? [], viewHousingMode);
  const target = blob.savingsTargetPercent ?? 20;
  const overrides = blob.savingsMonthOverrides ?? {};
  const viewSavings = savingsForMonth(
    {
      savings: blob.savings ?? [],
      savingsTargetPercent: target,
      savingsMonthOverrides: overrides,
      balanceSnapshots: snapshots,
      fixedExpenses: live,
      savingsAllocations: blob.savingsAllocations,
      debts: blob.debts ?? [],
      housingMode,
      savingsAccounts: blob.assets.savingsAccounts ?? [],
    },
    monthKey, nowKey, income,
  );
  const contributions = savingsContributionTotal(viewSavings);
  const totalFixed = viewFixed.reduce((s, e) => s + e.amount, 0) + contributions;
  const { average, volatility } = incomeStats(blob, monthKey);
  // A month adjustment restated as the percent calcRecommendations takes (FinanceContext `monthSavingsTargetPercent`).
  const monthSaving = overrides[monthKey];
  const targetPool = pool + planPaydown;
  const monthTargetPct = monthSaving === undefined
    ? target
    : targetPool > 0 ? Math.min(100, ((monthSaving + planPaydown) / targetPool) * 100) : 0;
  const plan = calcRecommendations(income, average, totalFixed, volatility, monthTargetPct, contributions + planPaydown);

  // The spend set: transfers netted out, outlays and one-offs left out (FinanceContext `budgetTransactions`).
  const txs = blob.dailyTransactions ?? [];
  const excluded = excludedTransferIds(txs, blob.transferRules ?? []);
  const budgetTx = withoutOneOffs(txs.filter((tx) => !excluded.has(tx.id) && !isOutlay(tx)));
  const spent = discretionarySpendForMonth(budgetTx, viewFixed, monthKey);
  const rec = reconcile(viewFixed, budgetTx, monthKey);
  const [y, m] = monthKey.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const canSpend = round(plan.recommendedSpending);
  const leftToSpend = canSpend - round(spent);
  const daysLeft = monthKey < nowKey ? 0 : monthKey > nowKey ? daysInMonth : daysInMonth - todayDay + 1;

  const liveById = new Map(live.map((e) => [e.id, e]));
  return {
    fixedExpensesFromSnapshot: fromSnapshot,
    canSpend: {
      canSpend,
      spentSoFar: round(spent),
      leftToSpend,
      perDayLeft: daysLeft > 0 ? round(Math.max(0, leftToSpend) / daysLeft) : null,
      daysLeft,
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
          ? { budgeted: round(env.budgeted), spent: round(env.actual), left: round(env.remaining), status: env.status, shared: env.expenseIds.length > 1 }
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
  const annualSavings = Math.max(0, budgetPlan(blob, nowKey).planMonthlySaving * 12);
  const rates = {
    stocks: blob.growthReturnRate ?? DEFAULT_GROWTH_RATES.growthReturnRate,
    crypto: blob.cryptoGrowthRate ?? DEFAULT_GROWTH_RATES.cryptoGrowthRate,
    cash: blob.cashGrowthRate ?? DEFAULT_GROWTH_RATES.cashGrowthRate,
    house: blob.houseGrowthRate ?? DEFAULT_GROWTH_RATES.houseGrowthRate,
  };
  const { points } = assetGrowthProjection({
    start: { stocks: eq.netInvestment, crypto: eq.netCrypto, cash: sumSavings(assets) + assets.bsu + assets.bufferAccount, house: eq.houseEquity },
    homeValue: myHouseValue(assets, nowKey),
    mortgage: { balance: m.balance, ratePct: m.ratePct, termYears: m.paymentTermMonths / 12 },
    annualSavings,
    rates,
    debts: withLinkedPayments(blob.debts ?? [], blob.fixedExpenses ?? [], blob.savingsAllocations),
    monthKey: nowKey,
    region: blob.region ?? 'no',
    ownShare: ownershipShares(assets, nowKey).own,
    years,
  });
  return {
    ratesPct: rates,
    annualSavings: round(annualSavings),
    points: points.map((p) => ({
      year: p.year,
      stocks: p.stocks,
      crypto: p.crypto,
      cash: p.cash,
      homeEquity: p.house,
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
 * overtime), the change against the year before with CPI next to it, and the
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
  const yoy = new Map(salaryYoyByYear(series).map((r) => [r.year, r]));
  const hours = new Map(hoursVsHourlyByYear(comp, series).map((r) => [r.year, r]));
  const years = comp.map((r) => {
    const change = yoy.get(r.year);
    return {
      year: r.year,
      base: round(r.base),
      onCall: round(r.onCall),
      bonus: round(r.bonus),
      overtime: round(r.overtime),
      total: round(r.total),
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
