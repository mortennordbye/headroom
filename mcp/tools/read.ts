// Tier 1: read/insight tools. Each pulls the whole blob once, runs a derivation
// (mcp/derive.ts, which reuses src/lib), and returns structured JSON.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getData, listHistory, getHistoryRevision, getInflation, getOccupationWage } from '../client';
import { DEFAULT_STYRK } from '../../src/lib/marketWage';
import { latestInflationPct, DEFAULT_INFLATION_PCT } from '../../src/lib/inflation';
import { jsonResult, errorResult } from '../util';
import * as derive from '../derive';
import * as extra from '../deriveExtra';
import { monthlyWorkStatus, readFlags, statusFlags } from '../monthlyWork';
import { osloMonthKey } from '../../src/lib/date';
import { CATEGORY_KEYS } from '../../src/lib/categories';
import { companyGroupFields, companyCostLineFields, companyLeversSchema, companyMoneyFields } from './write';

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
const yearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const monthOrDay = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/);

/** The monthly-work flags for a read; never writes, never makes the read fail. */
const workFlag = (blob: Parameters<typeof readFlags>[0]) => readFlags(blob, osloMonthKey());
const WORK_DUE_HELP =
  ' monthlyWorkDue true means the work the app does when it is opened (bank-row categories, this month\'s automatic transfers and loan paydowns, snapshots) has not run on the stored data: call run_monthly_work first, then read again; monthlyWorkReason says why.' +
  ' questionsWaiting true means the app would ask the user something (a catch-up for months that were missed, or the portfolio gain after a fund transfer): see get_pending_questions, then answer with answer_catch_up or resolve_gain_review.';

export function registerReadTools(server: McpServer) {
  server.registerTool(
    'get_overview',
    {
      title: 'Financial overview',
      description:
        'Net worth, gross annual income, equity breakdown, debt-to-income, and mortgage status.' + WORK_DUE_HELP,
      inputSchema: {},
      annotations: { title: 'Financial overview', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult({ ...derive.overview(blob), ...workFlag(blob) });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_budget_summary',
    {
      title: 'Budget summary',
      description:
        'Monthly net income vs fixed/variable expenses, per-type fixed totals, this month\'s savings transfers as monthlySavings (transfers only; any one-month adjustment applies to them; monthAdjustment is this month\'s, savingsMonthAdjustments lists every adjusted month) and the allocation plan loan paydowns as planLoanPaydown (saving, though counted inside totalFixedExpenses), last-12-month cashflow up to the month (each row reports savings transfers as `saved`, apart from `expenses`; net = income - expenses - saved), and plan-based savings-rate health. savingsRate.trailingRate is a share of income: compare it with savingsRateTargetOfIncomePct, not savingsTargetPercent (which is a share of what is left after expenses).' +
        ' With month, a recorded past month reads its own fixed expenses and savings (fixedExpensesFromSnapshot) for the plan figures (totalFixedExpenses, essentialMonthlyExpenses, fixedByType, monthlySavings, planLoanPaydown), canSpend and fixedExpenseStatus; any other month uses today\'s fixed expenses and savings plan with that month\'s income.' +
        ' canSpend is the Budget page\'s "Kan bruke" for the month: canSpend (what the plan leaves to spend), spentSoFar (spend outside the fixed-expense envelopes, plus what overran an envelope), leftToSpend (canSpend - spentSoFar, negative = over), daysLeft (days left in the month, today included; all its days for a future month, 0 for a month that is over) and perDayLeft (leftToSpend, 0 when over, divided by daysLeft; null when daysLeft is 0). fixedExpenseStatus lists the month\'s fixed expenses (a recorded past month reads its snapshot: fixedExpensesFromSnapshot) with status: manual (no automatic paydown), paused, notStarted (a destination never stamped; startsMonth is the month it first posts), posted (the paydown stamp covers the month), uncovered (stamped, but the payment did not cover the month\'s interest) or due (after the stamp; the monthly work posts it). destination and status always use today\'s destination, pause switch and stamp, also for a recorded past month; envelope is the month\'s category or match envelope (budgeted, carried, spent, left, status under/near/over; shared = several expenses feed it), or null. carried is the room a rollover envelope brought in unused from the month before (0 without rollover, and for a month after the current one); left = budgeted + carried - spent, and status measures spent against budgeted + carried.' + WORK_DUE_HELP,
      inputSchema: { month: yearMonth.optional().describe("'YYYY-MM'; defaults to the current month.") },
      annotations: { title: 'Budget summary', ...readOnly },
    },
    async ({ month }) => {
      try {
        const { blob } = await getData();
        const monthKey = month ?? osloMonthKey();
        return jsonResult({ ...derive.budgetSummary(blob, monthKey), ...extra.budgetMonth(blob, monthKey), ...workFlag(blob) });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_spending_analysis',
    {
      title: 'Spending analysis',
      description:
        'Spend by category for the current month, month-over-month deltas, budget-vs-actual, the top spending insight, untracked recurring merchants, and openOutlays: outlays paid for the employer that wait for their refund (any month; not part of the spending figures), with their total.' + WORK_DUE_HELP,
      inputSchema: {},
      annotations: { title: 'Spending analysis', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult({ ...derive.spendingAnalysis(blob), ...workFlag(blob) });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_pending_questions',
    {
      title: 'Pending questions',
      description:
        'The questions the app would ask the user now. catchUps: automatic transfers or loan paydowns two months or more behind (ruleId, name, targetKind, monthsDue, amountAll = what answering "all" moves on the target, kr, monthsShort = months whose loan interest the payment cannot cover); answer with answer_catch_up. ' +
        'gainReview: after a transfer into the fund portfolio, the month and amount whose real gain the user should read off the broker (null when none); answer with resolve_gain_review.' + WORK_DUE_HELP,
      inputSchema: {},
      annotations: { title: 'Pending questions', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        // One dry run gives both the questions and the flags.
        const st = monthlyWorkStatus(blob, osloMonthKey());
        return jsonResult({ ...st.questions, ...statusFlags(st) });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_debt_analysis',
    {
      title: 'Debt payoff analysis',
      description:
        'Non-mortgage debt payoff plan (avalanche or snowball), baseline vs an optional extra monthly payment, with months and interest saved. debts lists each debt with its id and the monthly payment the plan uses; minPaymentUnknown is true when no payment was ever entered, so its 0 is a placeholder. rateStatus says what rate means: "known", "unknown" (rate is a placeholder) or "interestFree" (interest from interestFreeUntil, the first month interest is charged; rate is the rate after the period). rateUnknown is true when rate is a placeholder, also for an interest-free debt whose rate after the period is not known. planPartial is true when any debt in the plan has rateUnknown: then the totals, the avalanche order and interestSaved are incomplete (too low); say so with the figures. interestFreeEndsInMonths is set when the period ends within 3 months: warn the user. revolving: true is a card paid in full every month: it is in totalBalance (and paidInFullBalance) and in net worth, but it is a bill that is due, not debt being paid down, and the plan leaves it out.',
      inputSchema: {
        extraMonthly: z
          .number()
          .min(0)
          .optional()
          .describe('Extra kr/month above the minimums to throw at the debts (default 0).'),
        strategy: z
          .enum(['avalanche', 'snowball'])
          .optional()
          .describe('avalanche = highest rate first (default); snowball = smallest balance first.'),
      },
      annotations: { title: 'Debt payoff analysis', ...readOnly },
    },
    async ({ extraMonthly, strategy }) => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.debtAnalysis(blob, extraMonthly ?? 0, strategy ?? 'avalanche'));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_savings_and_goals',
    {
      title: 'Savings & goals',
      description:
        'Emergency-fund adequacy (both the total-fixed and essential-runway measures, with the monthly amounts they divide the buffer by: monthlyTotalFixed and monthlyEssential; the minMonths-targetMonths band follows the profile riskProfile and incomeStability, set with set_profile), buffer recommendation, the buffer split into bufferEarmarked (parts set aside for known costs, listed in bufferEarmarks with label, amount, until and active; set them with set_buffer_earmarks) and bufferFree, which is what the emergency-fund figures use, and per-goal progress with pace/required-monthly. Each goal also has its stored savingsAccountId (source savingsAccount), manualCurrent (source manual) and notes.',
      inputSchema: {},
      annotations: { title: 'Savings & goals', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.savingsAndGoals(blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_recommendations',
    {
      title: 'Recommendations',
      description:
        'Budget plan (recommended spend vs invest, conservative-mode flag), plannedMonthlySaving (automated transfers, the allocation plan loan paydowns as planLoanPaydown, plus the unallocated target), savings-rate health vs savingsRateTargetOfIncomePct, bufferTarget (the emergency-fund band in months of essential expenses from the profile riskProfile and incomeStability, with the kroner minimum, shortfall and monthly build suggestion), incomeChangeBuffer (cash to hold before the nearest job change that puts the main income at risk within 24 months: a start with no other job, a job replaced by another, or the end of the last job, not at retirement; variable-income band, monthly build suggestion, reachable=false when the set-aside is more than the monthly surplus; null when none or when the income is already marked variable), goalGlidePaths (open portfolio goals with a deadline: when to start moving the money for the goal to lower-risk funds, 7/5/3 years before for low/medium/high risk, reaching 0% equity one year before the deadline; maxEquityPct is the highest share of the money for this goal to keep in equity funds now. The app cannot see the fund mix the user holds, so compare it yourself), and history-based insights (mortgage/debt ahead-of-plan, equity change).',
      inputSchema: {},
      annotations: { title: 'Recommendations', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.recommendations(blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_year_review',
    {
      title: 'Annual review',
      description:
        'Consolidated year-in-review for a calendar year: total income, tax paid, savings rate, top spending categories, and net-worth change. Saving (savings transfers and plan loan paydowns) is reported apart from spending, as in get_budget_summary\'s cashflow: `totalSpending` and each month\'s `expenses` leave it out, `totalSaved` and `saved` hold it, and `totalNet` / `net` is income minus spending minus saving. `savingsRate` is the share of income not spent, (income - spending) / income. Own-account transfers are netted out and the year is capped at the current month. Omit `year` for the most recent year with data; `availableYears` lists the choices. `taxSettlement` is the year\'s skatteoppgjør from the last Skatteetaten import: income, withheld, assessedTax and result (withheld − assessedTax; > 0 refund, < 0 restskatt, before interest), or null when not imported.',
      inputSchema: {
        year: z
          .number()
          .int()
          .optional()
          .describe('Calendar year, e.g. 2025. Defaults to the most recent year with data.'),
      },
      annotations: { title: 'Annual review', ...readOnly },
    },
    async ({ year }) => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.yearReviewSummary(blob, year));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'what_if',
    {
      title: 'What-if scenario',
      description:
        'Run a financial scenario. mode="prepay_vs_invest": compare paying extra on the mortgage vs investing it (after-tax). mode="extra_debt_payment": months/interest saved by paying extra on one debt (needs debtId).',
      inputSchema: {
        mode: z.enum(['prepay_vs_invest', 'extra_debt_payment']),
        extraMonthly: z.number().min(0).describe('Extra kr/month to apply in the scenario.'),
        years: z
          .number()
          .min(1)
          .optional()
          .describe('Horizon in years for prepay_vs_invest; defaults to the saved Forecast horizon (else 15).'),
        investReturnPct: z
          .number()
          .optional()
          .describe('Expected annual investment return %; defaults to the saved Forecast return (else the app growth assumption).'),
        debtId: z
          .string()
          .optional()
          .describe('For extra_debt_payment: the id of the debt (see get_debt_analysis).'),
      },
      annotations: { title: 'What-if scenario', ...readOnly },
    },
    async ({ mode, extraMonthly, years, investReturnPct, debtId }) => {
      try {
        const { blob } = await getData();
        if (mode === 'prepay_vs_invest') {
          return jsonResult(
            derive.whatIfPrepayVsInvest(blob, extraMonthly, years, investReturnPct),
          );
        }
        if (!debtId) return errorResult('extra_debt_payment requires debtId');
        return jsonResult(derive.whatIfExtraDebtPayment(blob, debtId, extraMonthly));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_salary_and_tax',
    {
      title: 'Salary & tax',
      description:
        'Active jobs, gross annual, the full income-tax breakdown (with IPS, mortgage-interest and BSU deductions), marginal rate, derived vs effective net monthly income, the month\'s payslip, a restskatt (back-tax) estimate from this year\'s payslips, Skatteetaten\'s forecast behind the tax card (`skatteetatenPrognosis`: year, income, tax; null when not imported) and when it was imported (`skatteetatenImportedAt`), ' +
        'every job (`jobs`, past ones included: employer, role, start and end month, hours, on-call), salary history, this year\'s bonuses and overtime, all actual-hours rows (`hoursSnapshots`), the tax card (`taxCard`, null = none) and the payday (`payday`, 0 = unset). Rows without a jobId are unassigned. Ids here feed the salary write tools.',
      inputSchema: { month: yearMonth.optional().describe("'YYYY-MM'; defaults to the current month.") },
      annotations: { title: 'Salary & tax', ...readOnly },
    },
    async ({ month }) => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.salaryAndTax(blob, month));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'list_payslips',
    {
      title: 'Payslips',
      description:
        'Every stored payslip, newest month first: month, gross, net, tax withheld, base salary, holiday pay (when stored), expense refund lines (`reimbursements`, when stored: ref and amount, part of net), and the month\'s income override (`incomeOverride`, null = none). Change one with set_payslip, remove one with delete_payslip.',
      inputSchema: {},
      annotations: { title: 'Payslips', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.payslipList(blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_pension',
    {
      title: 'Pension',
      description:
        'OTP/IPS/PKB balances and contributions (pkbBalance is the pensjonskapitalbevis, counted in balanceNow and grown with the OTP pot; pkbHoldings lists its imported positions as of `importedAt`, the last broker import date, not live prices, or is null), year-by-year projection to retirement, and estimated retirement income (folketrygd, AFP, OTP, IPS) gross and after tax, with the replacement rate vs today\'s net salary. All retirement income (retirementIncomeAnnual, netPensionMonthly, replacementRatePct) is in today\'s kroner, as the Pension page shows it: OTP/IPS payouts are discounted by the current CPI rate, folketrygd and AFP are at today\'s G. inTodaysKroner repeats the same figures. Balances and the projection are nominal. ' +
        'settings holds every stored pension field (what update_pension changes). folketrygd gives the NAV beholdning used (stored or estimated), the estimate the page offers, and the delingstall. autoPost gives each auto-post switch, what it posts a month, the last posted month and why it cannot be switched on (blockedReason). balanceHistory lists the recorded OTP/IPS/PKB balances per month.',
      inputSchema: {},
      annotations: { title: 'Pension', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        // Same CPI rate the app uses; it only loads CPI for Norway, else the default.
        const inflationPct = (blob.region ?? 'no') === 'no' ? latestInflationPct(await getInflation()) : DEFAULT_INFLATION_PCT;
        return jsonResult(derive.pensionSummary(blob, undefined, inflationPct));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_forecast',
    {
      title: 'Net-worth forecast',
      description:
        'Year-by-year projection of gross, net, savings, net worth (nominal and real), mortgage and wealth tax, plus recorded net-worth history. Each lever defaults to the user\'s saved forecast assumption, else the app\'s data-driven seed; pass a lever to run a what-if. ' +
        'bands gives the chart\'s bear/bull band per year (net worth with the return 3 points lower and higher). scenarioB is the page\'s compare scenario: its saved levers, the unset ones following scenario A (what-if levers included), its projection and the final net worth of A and B (compareOn says whether the page shows it). fire is the FIRE tile: annualEssential (fixed expenses without savings transfers, a year), fiNumber (25 x that), progressPct (net worth today against it) and fiYear / yearsToFi (first year the real net worth reaches it; null = not within the years); null without fixed expenses.',
      inputSchema: {
        years: z.number().int().min(1).max(60).optional(),
        raisePct: z.number().min(-20).max(30).optional().describe('Annual salary growth %.'),
        savingsPct: z.number().min(0).max(100).optional().describe('Share of net income saved, %.'),
        returnPct: z.number().min(-20).max(30).optional().describe('Annual investment return %.'),
        inflationPct: z.number().min(-5).max(20).optional().describe('Annual inflation %; defaults to the saved assumption, else the latest 12-month CPI change (Norway), else 3.'),
      },
      annotations: { title: 'Net-worth forecast', ...readOnly },
    },
    async (overrides) => {
      try {
        const { blob } = await getData();
        // The page's inflation seed: the latest CPI change (it only loads CPI for Norway).
        const inflationPct = overrides.inflationPct ?? blob.forecastAssumptions?.a?.inflationPct
          ?? ((blob.region ?? 'no') === 'no' ? latestInflationPct(await getInflation()) : DEFAULT_INFLATION_PCT);
        const a = derive.forecast(blob, { ...overrides, inflationPct });
        return jsonResult({ ...a, ...extra.forecastExtras(blob, a) });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_mortgage',
    {
      title: 'Mortgage',
      description:
        'The mortgage the housing mode follows: loanKind "current" is a homeowner\'s real mortgage, "planned" is the loan being planned for a purchase (first-buyer / transitioning). Balance, rate, term, monthly payment, remaining interest and yearly amortization; for homeowners also payoff timeline, loan-to-value and purchase-vs-value metrics. termYears, remainingMonths, remainingTerm and timeline are the contract term. A homeowner\'s amortization, remaining interest and payoffMonth include the extra mortgage paydown from the savings target split, read from the live fixed expenses; planPaydown (present only when there is one) has the monthly amount, the months it saves, the remaining months and term with it, and the contract payoff month. Includes actual paydown vs plan from recorded snapshots. When transitioning, `current` is the loan still owed on the home being sold (balance, rate, remaining term, payment) and `planned` the purchase loan; both are null in the other modes. sale (transitioning only, else null) has the sale and bridge-loan settings (update_transition) with the agent cost, net sale proceeds, your part of them and the bridge cost. currentLoan has the stored current-loan fields in every mode (account name, original loan amount, balance date, start month, fee), or null.',
      inputSchema: {},
      annotations: { title: 'Mortgage', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.mortgage(blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_housing',
    {
      title: 'Housing & borrowing capacity',
      description:
        'Borrowing capacity for a purchase, as the Bolig page\'s calculator computes it (5x income and 15% equity rules, stress test, the planned loan\'s rate and term), from live data with the user\'s manual overrides. Existing debt here is non-mortgage debt only: it sizes a purchase that replaces the current home. For room to borrow on top of the current mortgage, use get_overview debt.debtToIncome.borrowingHeadroom. Also the planned purchase and second-home / rental scenarios with their portfolio aggregate. borrowingCapacity.overrides are the stored overrides (set_capacity_overrides; null = derived).',
      inputSchema: {},
      annotations: { title: 'Housing & borrowing capacity', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.housing(blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_employer_cost',
    {
      title: 'Employer cost & billing',
      description:
        'What the user costs their employer (salary, holiday pay, employer tax, pension, overhead), break-even and target hourly rates, the billed rate\'s margin, and the fair salary at the target margin. Follows the solve-for mode saved on the page. It always gives the Enkel (simple) calculation; when companyModel.mode is "advanced" the page uses the real cost and the model\'s billable hours instead, so use get_company_model for those numbers.',
      inputSchema: {},
      annotations: { title: 'Employer cost & billing', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.employerCost(blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_settings',
    {
      title: 'Settings',
      description:
        'The settings that change a number, with the app\'s default where none is stored: region and the flat tax rate (region "generic"), the balance-automation switch, language, display currency (with the USD rate and the custom currency), the growth and savings assumptions, the employer-cost page\'s cost and billing settings and salary override (null = the salary page\'s), and the Forecast page\'s scenarios (a lever that is null follows the page\'s seed). ' +
        'Change them with update_settings, update_assumptions, update_employer_cost and update_forecast_scenarios.',
      inputSchema: {},
      annotations: { title: 'Settings', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.settings(blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_company_model',
    {
      title: 'Company model',
      description:
        'The company model behind the employer-cost page\'s Avansert mode: role groups, cost lines, hours, bonus and levers (with ids for the company write tools), and its results. summary has your own cost, your share of the overhead, your real cost, break-even hourly rate and utilization, overhead per billable hour, revenue, people cost, bonus, EBIT, margin and an estimated tax; result has every line (groups, cost lines, hours, KPIs). vsBaseline is the change against the levers at 0. forYou is the top card on the page: keep and keepPct (what the company keeps on you), fairGross (gross where keepPct = targetMarginPct, default the consulting margin before bonus, without resale and depreciation) and ceilingGross (keep = 0), null when there is no solution; salarySharePct and companySalarySharePct (lønnsandel); raise (employer cost of +100 000 kr gross and the bonus-pool drop). Your gross comes from the salary page (or its override on the employer-cost page), as in get_employer_cost. model.self is your own billable share and list rate where they differ from your group. quick is the page\'s quick setup (answers, uncertain and dontKnow keys, edited = groups or cost lines were changed by hand after it), or null when it was never used. mode says which mode the page shows. model.market.styrk is your STYRK-08 occupation (missing: 2512). market is SSB table 11418 for that code (private sector, full time, agreed monthly wage without bonus, × 12): year is the SSB year, median its median, projected the median moved to the model year at 4 % a year; null when the app has not loaded it yet (open the Avansert page once) or the region is not Norway. It is a median for all ages, not your own market pay. model.accounts (missing until fetched) is the company\'s newest public annual accounts from Brønnøysund: orgnr, name, year, type (SELSKAP = the company, KONSERN = the group), currency, revenue (sum operating income), operatingResult, netFinance, resultBeforeTax, annualResult and equity when filed, employees (persons, not FTE), formCode, naceCode, hasParent, inGroup, fetchedAt. model.accounts.fittedAt (with fitMoves) is set when the model was fitted to these accounts and dropped when the answers or groups change after. quick.answers.resaleSharePct is the share of revenue that is resold subcontractors. accountsMatch is the model (levers at 0) against the accounts: mismatch when the operating result or the revenue (less resale) differs by more than 10 % of the accounts\' revenue, unknown without accounts, in another currency or with no revenue. basis is "accounts" when the model was fitted and still matches, else "guesses" (the page then says the numbers about you rest on guesses). calibrate_company_from_accounts fits the guesses to the accounts. model.resale, depreciation, financeNet, payoutPct, owners and salaryTarget are optional company-level settings (see update_company_settings); money is where the revenue goes, the guess guide and your pay against what you bring in (see notes).',
      inputSchema: {},
      annotations: { title: 'Company model', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        const summary = derive.companyModelSummary(blob);
        // SSB market pay is Norwegian statistics, so only for region "no", as on the page.
        const code = summary.model.market?.styrk ?? DEFAULT_STYRK;
        const market = (blob.region ?? 'no') === 'no'
          ? derive.companyMarket(code, await getOccupationWage(code), summary.inputs.year)
          : null;
        return jsonResult({ ...summary, market });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'simulate_company',
    {
      title: 'Simulate the company model',
      description:
        'Try changes to the company model without saving anything. levers replace the given stored lever values (clamped to their range). groups and costs are patches: without id adds a row (same required fields as upsert_company_group / upsert_company_cost_line; an add must not pass an id), with id and remove=true (and no other fields) removes it, with id and fields changes those fields. Added rows get the ids sim-group-N / sim-cost-N (N = the patch\'s place in its list, from 1); they cannot be changed or removed in the same call. resale, depreciation, financeNet and payoutPct are tried as update_company_settings would set them. Returns current, simulated and delta (simulated minus current) for the main numbers, and the simulated model. Save with the company write tools.',
      inputSchema: {
        levers: companyLeversSchema.optional(),
        groups: z.array(z.object({
          id: z.string().min(1).optional().describe('An existing group id to change or remove. Omit to add a group.'),
          remove: z.boolean().optional().describe('true removes the group with this id; pass no other fields.'),
          ...companyGroupFields,
        })).max(100).optional(),
        costs: z.array(z.object({
          id: z.string().min(1).optional().describe('An existing cost line id to change or remove. Omit to add a cost line.'),
          remove: z.boolean().optional().describe('true removes the cost line with this id; pass no other fields.'),
          ...companyCostLineFields,
        })).max(100).optional(),
        ...companyMoneyFields,
      },
      annotations: { title: 'Simulate the company model', ...readOnly },
    },
    async (sim) => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.simulateCompany(blob, sim));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_assets_and_debts',
    {
      title: 'Assets & debts',
      description:
        'Every balance with its id: assets (incl. savings accounts), equity breakdown, debts, mortgage/loan settings, savingsTransfers (recurring transfers to savings), savingsAllocations (the plan that splits the savings target), fixedExpenses (with any match pattern and loan link: destinationKind, debtId, mortgagePaymentScope, automationPaused, and lastPostedMonth, the last month the automation posted), BSU room against the annual and lifetime caps (lifetimeBasis says whether it counts entered deposits or falls back to the balance), the wealth-tax estimate and the last 12 snapshots\' net worth. history lists every recorded month, newest first: recordedNetWorth (the figure the app saved that month) and snapshot (source auto or manual, net worth, and the balances, savings-account and debt ids set_history_month edits; null for a month with only a net-worth figure). assets.bsuUsed is true once the BSU is marked used (set_bsu_used). `holdings` (null when no broker import exists) lists the imported portfolio positions with value, cost, gain, return % (of cost, cash left out), fund fee %, the allocation by kind, the yearly fund fee and the change since the previous import: every figure is as of `importedAt`, the last import date, not a live price. Each debt has rateStatus ("known", "unknown" or "interestFree"; see get_debt_analysis). A debt with minPaymentUnknown: true has no entered payment and no linked fixed expense paying it, so its stored minPayment (0 or missing) is a placeholder; upsert_debt with a minPayment clears it. Use the debt, savings-account, savings-transfer, savings-allocation and fixed-expense ids with the matching write tools.',
      inputSchema: {},
      annotations: { title: 'Assets & debts', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.assetsAndDebts(blob));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'query_transactions',
    {
      title: 'Query transactions',
      description:
        'Search transactions, newest first. All filters are optional and combine. Amounts are positive; direction is `kind` (rows categorised income count as income). Totals and per-category sums cover every match, not just the returned rows. Own-account transfers, outlays for the employer and their refunds are excluded unless excludeTransfers=false.',
      inputSchema: {
        from: monthOrDay.optional().describe("Inclusive start, 'YYYY-MM' or 'YYYY-MM-DD'."),
        to: monthOrDay.optional().describe("Inclusive end, 'YYYY-MM' or 'YYYY-MM-DD'."),
        category: z.enum(CATEGORY_KEYS as [string, ...string[]]).optional(),
        text: z.string().optional().describe('Case-insensitive match on description or merchant.'),
        minAmount: z.number().optional(),
        maxAmount: z.number().optional(),
        kind: z.enum(['income', 'expense']).optional(),
        excludeTransfers: z.boolean().optional().describe('Default true: hides own-account transfers, and outlays for the employer and their refunds. false shows every row.'),
        limit: z.number().int().min(1).max(1000).optional().describe('Rows to return (default 100).'),
      },
      annotations: { title: 'Query transactions', ...readOnly },
    },
    async (q) => {
      try {
        const { blob } = await getData();
        return jsonResult(derive.queryTransactions(blob, q));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'list_history',
    {
      title: 'List saved revisions',
      description:
        'Saved revisions of the whole dataset (newest first, kept 90 days): timestamp, size, who made it (source: ui, mcp, import, bank-sync, auto (the server\'s morning monthly work), restore, undo), a label, and the top-level keys it changed. Use a rev with get_history_revision, undo_change (revert one change) or restore_revision (roll everything back).',
      inputSchema: {},
      annotations: { title: 'List saved revisions', ...readOnly },
    },
    async () => {
      try {
        return jsonResult(await listHistory());
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_history_revision',
    {
      title: 'Get a past revision',
      description:
        'The full dataset as it was at a past revision (rev from list_history). Use it to see or explain what changed.',
      inputSchema: { rev: z.number().int().describe('Revision number from list_history.') },
      annotations: { title: 'Get a past revision', ...readOnly },
    },
    async ({ rev }) => {
      try {
        return jsonResult(await getHistoryRevision(rev));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'get_raw_data',
    {
      title: 'Raw finance data',
      description:
        'The complete persisted app-state blob (ExportPayload). Escape hatch for anything the curated tools do not cover; reason over it directly.',
      inputSchema: {},
      annotations: { title: 'Raw finance data', ...readOnly },
    },
    async () => {
      try {
        const { blob } = await getData();
        return jsonResult(blob);
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );
}
