// The golden cases: at least one call for every tool the MCP server registers,
// run by golden.integration.test.ts against the same start data each time.
// What each call returned and saved is kept in recorded/<id>.json, so a
// refactor of the tools can prove it changed no behaviour.
//
// Demo data only: fullFixture() plus made-up companies, a made-up bank
// connection (seeded by the test) and a few extra transactions. The clock is
// frozen at GOLDEN_NOW, so "this month" is 2026-12 in every case.

import type { ExportPayload } from '../../src/context/FinanceContext';
import { sanitizeCompanies, withCompaniesSummary, type CompaniesState } from '../../src/lib/company/companies';
import type { ForeignPension } from '../../src/lib/foreignPension';
import { fullFixture } from '../fixture';

/** The frozen "now" of the test process (12 December 2026, 10:00 in Oslo). */
export const GOLDEN_NOW = '2026-12-12T09:00:00.000Z';

/** The seeded bank connection (expired consent, so a sync never goes out). */
export const BANK_CONNECTION_ID = 'a1b2c3d4-demo';
export const BANK_ACCOUNT_KEY = 'a1b2c3d4:acc-1';
/** An account that is in the transactions but no longer in a bank connection. */
export const OLD_ACCOUNT_KEY = 'old00000:acc-9';
/** Org numbers with a valid check digit that no real company has (they start with 1). */
export const ORGNR_CACHED = '100000008';
export const ORGNR_NOT_FOUND = '100000016';

type Args = Record<string, unknown>;
export interface GoldenCall { tool: string; args: Args }
export interface GoldenCase {
  /** Unique; also the recorded file's name. */
  id: string;
  tool: string;
  args: Args;
  setup?: {
    /** What the setup does, kept in the recorded file. */
    note: string;
    /** Changes the start data before it is saved (one extra revision). */
    blob?: (b: ExportPayload) => void;
    /** Tool calls made before the recorded call; each must succeed. */
    calls?: GoldenCall[];
  };
}

const COMPANIES: CompaniesState = {
  companies: [
    { id: 'co-hold', name: 'Demo Holding AS', form: 'AS', role: 'holding', equity: 2_000_000, annualResult: 150_000, accountsYear: 2025, taxValue: 1_800_000, yearlyCost: 20_000 },
    {
      id: 'co-ops', name: 'Demo Drift AS', form: 'AS', role: 'operating', equity: 900_000, annualResult: 400_000, accountsYear: 2025,
      taxValue: 850_000, dividend: 300_000, dividendMonth: '2026-06', shielding: 5_000, yearlyCost: 25_000,
    },
    { id: 'co-enk', name: 'Demo Konsulent', form: 'ENK', role: 'operating', taxValue: 50_000 },
  ],
  others: [{ id: 'oo-1', name: 'Partner Invest AS' }],
  links: [
    { owner: 'me', company: 'co-hold', pct: 100 },
    { owner: 'co-hold', company: 'co-ops', pct: 70 },
    { owner: 'oo-1', company: 'co-ops', pct: 30 },
    { owner: 'me', company: 'co-enk', pct: 100 },
  ],
  plans: [
    {
      id: 'plan-1', name: 'Second holding',
      companies: [
        { id: 'co-hold', name: 'Demo Holding AS', form: 'AS', role: 'holding', equity: 2_000_000, taxValue: 1_800_000, yearlyCost: 20_000 },
        { id: 'co-hold2', name: 'Demo Holding II AS', form: 'AS', role: 'holding', equity: 30_000, taxValue: 30_000, yearlyCost: 15_000 },
        { id: 'co-ops', name: 'Demo Drift AS', form: 'AS', role: 'operating', equity: 900_000, taxValue: 850_000, dividend: 300_000, dividendMonth: '2026-06' },
      ],
      others: [{ id: 'oo-1', name: 'Partner Invest AS' }],
      links: [
        { owner: 'me', company: 'co-hold', pct: 100 },
        { owner: 'me', company: 'co-hold2', pct: 100 },
        { owner: 'co-hold', company: 'co-ops', pct: 35 },
        { owner: 'co-hold2', company: 'co-ops', pct: 35 },
        { owner: 'oo-1', company: 'co-ops', pct: 30 },
      ],
    },
  ],
};

/** The start data every case begins from (one saved revision). */
export function startData(): ExportPayload {
  const b = fullFixture();
  b.residences = b.residences!.map((r) => (r.id === 'r1' ? { ...r, postalCode: '0570', sizeSqm: 40 } : r));
  b.dailyTransactions = [
    ...b.dailyTransactions,
    { id: 't4', date: '2026-11-20', description: 'Kiosk', amount: 89, category: 'groceries', kind: 'expense', account: OLD_ACCOUNT_KEY },
    { id: 't5', date: '2026-12-02', description: 'Grocery store', amount: 640, category: 'groceries', kind: 'expense', account: BANK_ACCOUNT_KEY },
    { id: 't6', date: '2026-12-05', description: 'Taxi to client', amount: 450, category: 'transport', kind: 'expense', segment: 'outlay' },
    { id: 't7', date: '2026-12-08', description: 'Cinema', amount: 300, category: 'entertainment', kind: 'expense' },
  ];
  b.accountLabels = { ...b.accountLabels, [BANK_ACCOUNT_KEY]: 'Brukskonto' };
  b.companies = structuredClone(COMPANIES);
  b.assets = withCompaniesSummary(b.assets, sanitizeCompanies(b.companies));
  return b;
}

// ── Import payloads (made up) ────────────────────────────────────────────────

const FUND_CSV = [
  'Navn\tValuta\tAntall\tKostpris\t1 dag %\tNAV\tBelåningsverdi\tKjøpsverdi NOK\tVerdi NOK\tAvkast. %\tAvkast. NOK',
  'Globalt indeksfond\tNOK\t612,4\t209,73\t0,1\t277,01\t0\t128 440,00\t169 640,00\t32,08\t41 200,00',
  'Teknologifond\tNOK\t81,9\t644,57\t−0,4\t857,14\t0\t52 790,00\t70 200,00\t32,98\t17 410,00',
].join('\r\n');
const FUNDS = { fileName: 'fondslister_konto-11112222_2026-08-15.csv', text: FUND_CSV };
const HOLDINGS_TX = {
  fileName: 'transactions_konto-11112222.csv',
  text: [
    'Id\tBokføringsdag\tPortefølje\tTransaksjonstype\tBeløp\tValuta',
    '1\t2020-01-10\t11112222\tINNSKUDD\t200 000,00\tNOK',
    '2\t2021-03-02\t11112222\tUTTAK INTERNET\t-20 000,00\tNOK',
  ].join('\r\n'),
};

const SKATTEETATEN = JSON.stringify({
  format: 'headroom-skatteetaten',
  version: 1,
  fetchedAt: '2026-12-06',
  months: [
    { period: '2025-12', employer: 'Firma A', gross: 70000, withheld: 12000, base: 70000, holidayPaid: 0 },
    { period: '2026-05', employer: 'Firma A', gross: 78000, withheld: 26000, base: 78000, holidayPaid: 0 },
    { period: '2026-06', employer: 'Firma A', gross: 80000, withheld: 27000, base: 78000, holidayPaid: 2000 },
  ],
  assessments: [{ year: 2025, assessedTax: 5000 }],
  taxCard: { year: 2026, kind: 'prosent', value: '33' },
  prognosis: { year: 2026, income: 900000, tax: 300000 },
});

const SALES = [3_800_000, 4_000_000, 4_200_000, 4_400_000].map((soldPrice, i) => ({
  address: `Testveien 3${'ABCE'[i]}`, postnr: '0570', bra: 40, soldPrice, soldOn: '2026-03-01',
}));
const LISTING = { url: 'https://example.com/ad/1', address: 'Annengata 2', postnr: '0570', bra: 60, askingPrice: 5_000_000 };

// ── Setups ───────────────────────────────────────────────────────────────────

const noPurchases = { note: 'no purchase is recorded, so the plan runs over all the month\'s days', blob: (b: ExportPayload) => { b.dailyTransactions = b.dailyTransactions.filter((tx) => tx.kind === 'income'); } };
const postingDue = { note: 'the savings transfer s1 last posted 2026-11, so this month is due', blob: (b: ExportPayload) => { b.savings[0].lastPostedMonth = '2026-11'; } };
const catchUpWaiting = { note: 'the savings transfer s1 last posted 2026-09: three months behind, a catch-up question', blob: (b: ExportPayload) => { b.savings[0].lastPostedMonth = '2026-09'; } };
const loanCatchUpsWaiting = {
  note: 'a plan paydown and a smaller instalment on the mortgage last posted 2026-09: two catch-up questions on one loan',
  blob: (b: ExportPayload) => {
    const row = { type: 'fixed' as const, destinationKind: 'mortgage' as const, lastPostedMonth: '2026-09' };
    b.savingsAllocations = [...(b.savingsAllocations ?? []), { id: 'a3', percent: 0, mode: 'amount', amount: 9000, destinationKind: 'mortgage' }];
    b.fixedExpenses = [...b.fixedExpenses,
      { id: 'f-extra', name: 'Extra', amount: 9000, allocationId: 'a3', ...row }, { id: 'f-inst', name: 'Instalment', amount: 4000, ...row }];
  },
};
const gainReviewWaiting = {
  note: 'a gain review waits for 2026-12 (5000 kr posted into the portfolio)',
  blob: (b: ExportPayload) => { b.assets.gainReviewMonth = '2026-12'; b.assets.gainReviewAmount = 5000; },
};
const setByUser = {
  note: 'a tax rate the user set',
  blob: (b: ExportPayload) => { b.assets.taxRate = 22; b.touched = { ...b.touched, 'assets.taxRate': '2026-11' }; },
};
const autoRow = {
  note: 'an automatic category that no rule gives any more, and a rule for the text',
  blob: (b: ExportPayload) => { b.dailyTransactions.push({ id: 'x1', date: '2026-12-03', description: 'REMA demo', amount: 200, category: 'health', categorySource: 'auto', kind: 'expense' }); },
};
const insuranceSpend = {
  note: 'an insurance payment this month, so the fixed expense f3 looks like the category insurance',
  blob: (b: ExportPayload) => { b.dailyTransactions.push({ id: 'x1', date: '2026-12-03', description: 'Demo insurer', amount: 1200, category: 'insurance', kind: 'expense' }); },
};
const oneWrite = { note: 'one write first (set_category_budget transport 1500)', calls: [{ tool: 'set_category_budget', args: { category: 'transport', amount: 1500 } }] };
const billedHours = {
  note: 'job j1 bills 1200 an hour with 5 % commission, two billed months, and a commission paid 2026-12',
  blob: (b: ExportPayload) => {
    b.jobs = b.jobs!.map((j) => (j.id === 'j1' ? { ...j, billingRate: 1200, commissionPct: 5 } : j));
    b.billedHours = [
      { id: 'bh1', jobId: 'j1', periodMonth: '2026-11', hours: 120, rate: 1200 },
      { id: 'bh2', jobId: 'j1', periodMonth: '2026-10', hours: 100, rate: 1100 },
    ];
    b.bonuses = [...b.bonuses!, { id: 'b2', date: '2026-12-15', amount: 7200, type: 'commission', jobId: 'j1', includeInBudget: true }];
  },
};
const twoJobs = {
  note: 'a second job j2 from 2026-07, with its own salary',
  blob: (b: ExportPayload) => {
    b.jobs = [{ ...b.jobs![0], endDate: '2026-06' }, { id: 'j2', startDate: '2026-07', endDate: null, employer: 'Demo Consulting AS', role: 'Senior', contractedHoursPerWeek: 37.5 }];
    b.salaries = [...b.salaries!, { id: 'sal2', jobId: 'j2', effectiveDate: '2026-07', grossAnnual: 840000, changeType: 'job_change' }];
  },
};
const overlappingJobs = {
  note: 'a side job j2 at 120000 a year from 2026-07, beside j1',
  blob: (b: ExportPayload) => {
    b.jobs = [...b.jobs!, { id: 'j2', startDate: '2026-07', endDate: null, employer: 'Demo Side AS', role: 'Advisor', contractedHoursPerWeek: 7.5 }];
    b.salaries = [...b.salaries!, { id: 'sal2', jobId: 'j2', effectiveDate: '2026-07', grossAnnual: 120000, changeType: 'initial' }];
  },
};
const quickSetup = {
  note: 'quick setup of the company model first',
  calls: [{
    tool: 'setup_company_quick',
    args: { answers: { totalFte: 30, nonBilling: 3, onBench: 2, salaryLow: 650000, salaryHigh: 850000, rateAverage: 1200, rateYou: 1300 }, confirmReplace: true },
  }],
};
const quickSetupEdited = {
  note: 'quick setup, then a group changed by hand (quick.edited)',
  calls: [...quickSetup.calls, { tool: 'upsert_company_group', args: { name: 'Hand-made group', kind: 'delivery', count: 1, avgGross: 700000, billablePct: 70, hourlyRate: 1100, realizationPct: 95 } }],
};
const manyRows = {
  note: '21 extra transactions x1..x21',
  blob: (b: ExportPayload) => {
    for (let i = 1; i <= 21; i++) {
      b.dailyTransactions.push({ id: `x${i}`, date: '2026-11-15', description: `Row ${i}`, amount: 10 * i, category: 'other', kind: 'expense' });
    }
  },
};
const MANY_IDS = Array.from({ length: 21 }, (_, i) => `x${i + 1}`);

// ── The cases ────────────────────────────────────────────────────────────────

const foreignPensions: ForeignPension[] = [
  { id: 'fp-1', name: 'IRA', country: 'USA', kind: 'account', amount: 500000, startAge: 65, growthRate: 5, payoutYears: 20, tax: 'free', inWealthTax: true },
  { id: 'fp-2', name: 'State pension', country: 'UK', kind: 'income', amount: 6000, per: 'month', startAge: 68, tax: 'pension' },
];
/** A co-owner of half the home, in every past month too. */
const coOwned = {
  note: 'a co-owner who owns half the home',
  blob: (b: ExportPayload) => { b.assets.coOwners = [{ id: 'co-x', name: 'Kari Nordmann', ownershipPct: 50 }]; },
};

const c = (id: string, tool: string, args: Args = {}, setup?: GoldenCase['setup']): GoldenCase => ({ id, tool, args, ...(setup ? { setup } : {}) });

export const CASES: GoldenCase[] = [
  // Overview, budget, spending
  c('get_overview', 'get_overview'),
  c('get_overview-posting-due', 'get_overview', {}, postingDue),
  c('get_budget_summary', 'get_budget_summary'),
  c('get_budget_summary-past-month', 'get_budget_summary', { month: '2026-06' }),
  c('get_budget_summary-no-purchases', 'get_budget_summary', {}, noPurchases),
  c('get_spending_analysis', 'get_spending_analysis'),
  c('get_pending_questions', 'get_pending_questions'),
  c('get_pending_questions-catch-up', 'get_pending_questions', {}, catchUpWaiting),
  c('get_pending_questions-loan-catch-ups', 'get_pending_questions', {}, loanCatchUpsWaiting),
  c('get_pending_questions-gain-review', 'get_pending_questions', {}, gainReviewWaiting),
  c('get_recommendations', 'get_recommendations'),
  c('get_savings_and_goals', 'get_savings_and_goals'),
  c('get_debt_analysis', 'get_debt_analysis'),
  c('get_debt_analysis-rate-history', 'get_debt_analysis', {}, {
    note: 'the first debt has an earlier rate',
    blob: (b) => { b.debts![0] = { ...b.debts![0], rateHistory: [{ ratePct: 4, until: '2026-05' }] }; },
  }),
  c('get_debt_analysis-snowball-extra', 'get_debt_analysis', { extraMonthly: 2000, strategy: 'snowball' }),
  c('get_year_review', 'get_year_review'),
  c('get_year_review-2025', 'get_year_review', { year: 2025 }),

  // Scenarios
  c('what_if-prepay-defaults', 'what_if', { mode: 'prepay_vs_invest', extraMonthly: 3000 }),
  c('what_if-prepay-levers', 'what_if', { mode: 'prepay_vs_invest', extraMonthly: 3000, years: 10, investReturnPct: 6 }),
  c('what_if-extra-debt', 'what_if', { mode: 'extra_debt_payment', extraMonthly: 1000, debtId: 'd2' }),
  c('what_if-extra-debt-no-id', 'what_if', { mode: 'extra_debt_payment', extraMonthly: 1000 }),
  c('what_if-extra-debt-unknown', 'what_if', { mode: 'extra_debt_payment', extraMonthly: 1000, debtId: 'nope' }),

  // Income
  c('get_salary_and_tax', 'get_salary_and_tax'),
  c('get_salary_and_tax-month', 'get_salary_and_tax', { month: '2026-06' }),
  c('list_payslips', 'list_payslips'),
  c('get_salary_history', 'get_salary_history'),
  c('get_salary_history-year', 'get_salary_history', { year: 2026 }),
  c('get_salary_history-commission', 'get_salary_history', { year: 2026 }, billedHours),
  c('get_salary_history-two-jobs', 'get_salary_history', { year: 2026 }, twoJobs),
  c('get_salary_history-overlapping-jobs', 'get_salary_history', { year: 2026 }, overlappingJobs),
  c('get_income-billing', 'get_income', { view: 'billing' }, billedHours),
  c('get_income-billing-none', 'get_income', { view: 'billing' }),
  c('get_pension', 'get_pension'),
  c('get_pension-foreign', 'get_pension', {}, { note: 'pension from abroad', blob: (b) => { b.pension!.foreignPensions = foreignPensions; } }),
  c('get_forecast', 'get_forecast'),
  c('get_forecast-levers', 'get_forecast', { years: 10, raisePct: 2, savingsPct: 30, returnPct: 5, inflationPct: 2.5 }),
  c('get_forecast-cpi', 'get_forecast', { years: 5 }, {
    note: 'no saved inflation lever, so the latest CPI change (seeded cache) is used',
    blob: (b) => { b.forecastAssumptions!.a.inflationPct = null; },
  }),

  // Housing
  c('get_mortgage', 'get_mortgage'),
  c('get_mortgage-serial-rate-history', 'get_mortgage', {}, {
    note: 'a serial loan whose rate changed in 2026-07',
    blob: (b) => { b.homeowner = { ...b.homeowner!, loanType: 'serial', rateHistory: [{ ratePct: 4.5, until: '2026-06' }] }; },
  }),
  c('get_mortgage-prior-interest', 'get_mortgage', {}, {
    note: 'a move completed in August 2026, with the interest on the loan before it',
    blob: (b) => { b.homeowner = { ...b.homeowner!, startDate: '2026-08', loanSince: '2026-08', priorLoanInterest: { year: 2026, amount: 37000 } }; },
  }),
  c('get_mortgage-first-buyer', 'get_mortgage', {}, { note: 'housing mode first_buyer (planned loan)', blob: (b) => { b.housingMode = 'first_buyer'; } }),
  c('get_housing', 'get_housing'),
  c('get_housing-own-use', 'get_housing', {}, {
    note: 'the owner lives in the second home and lets most of it; married, with the household\'s wealth tax',
    calls: [
      { tool: 'set_profile', args: { civilStatus: 'married', spouseNetWealth: 5_000_000 } },
      { tool: 'update_second_home_scenario', args: { id: 'sh1', homeUse: 'own', ownSharePct: 40, letMonths: 10, wealthTaxFromBalances: true } },
    ],
  }),
  c('get_residences_and_scenarios', 'get_residences_and_scenarios'),

  // Employer cost and company model
  c('get_employer_cost', 'get_employer_cost'),
  c('get_company_model', 'get_company_model'),
  c('get_company_model-after-quick', 'get_company_model', {}, quickSetup),
  c('get_company_model-commission', 'get_company_model', {}, {
    note: 'the consultants on 47 % commission',
    calls: [{ tool: 'upsert_company_group', args: { id: 'cg1', payType: 'commission', commissionPct: 47 } }],
  }),
  c('get_company_model-client-loss', 'get_company_model', {}, {
    note: 'the largest client gone from March',
    calls: [{ tool: 'update_company_settings', args: { scenario: 'clientLoss', clientLoss: { sharePct: 20, months: 4, fromMonth: 3 } } }],
  }),
  c('get_company_model-cash', 'get_company_model', { view: 'cash' }, {
    note: 'the largest client gone from March, 1,5 mill in the bank and clients who pay after 45 days',
    calls: [{ tool: 'update_company_settings', args: { scenario: 'clientLoss', clientLoss: { sharePct: 20, months: 4, fromMonth: 3 }, cash: { opening: 1_500_000, payDays: 45 } } }],
  }),
  c('get_company_model-hire', 'get_company_model', {}, {
    note: 'two new consultants from March, with the largest client gone',
    calls: [
      { tool: 'update_company_settings', args: { scenario: 'clientLoss', clientLoss: { sharePct: 20, months: 4, fromMonth: 3 } } },
      { tool: 'edit_company_model_rows', args: { action: 'set_new_hire', company_hire: { active: true, groupId: 'cg1', count: 2, fromMonth: 3 } } },
    ],
  }),
  c('get_company_model-hire-cash', 'get_company_model', { view: 'cash' }, {
    note: 'two new consultants from March',
    calls: [{ tool: 'edit_company_model_rows', args: { action: 'set_new_hire', company_hire: { active: true, groupId: 'cg1', count: 2, fromMonth: 3 } } }],
  }),
  c('simulate-company-hire', 'simulate', { view: 'company', hire: { active: true, groupId: 'cg2', count: 1, fromMonth: 3, rampMonths: 2, onceEach: 150_000 } }),
  c('simulate_company-scenario', 'simulate_company', { scenario: 'quietMarket' }),
  c('simulate_company-client-loss', 'simulate_company', { scenario: 'clientLoss', clientLoss: { sharePct: 25, months: 3, fromMonth: 9 } }),
  c('simulate_company-levers', 'simulate_company', { levers: { utilizationPp: 5, ratePct: 2 } }),
  c('simulate_company-patches', 'simulate_company', {
    groups: [
      { id: 'cg3', remove: true },
      { id: 'cg2', count: 5 },
      { name: 'Juniors', kind: 'delivery', count: 4, avgGross: 600000, billablePct: 80, hourlyRate: 1000, realizationPct: 95 },
    ],
    costs: [{ id: 'cc2', amount: 30000 }, { label: 'Travel', amount: 200000, per: 'company' }],
    resale: { cost: 1000000, markupPct: 10 },
  }),
  c('simulate_company-commission', 'simulate_company', { groups: [{ id: 'cg1', payType: 'commission', commissionPct: 47 }, { id: 'cg2', payType: 'commission', commissionPct: 60, commissionCovers: 'all' }] }),
  c('simulate_company-unknown-group', 'simulate_company', { groups: [{ id: 'nope', count: 1 }] }),

  // Assets, transactions, history, settings, raw
  c('get_assets_and_debts', 'get_assets_and_debts'),
  c('get_forecast-married', 'get_forecast', { years: 3 }, {
    note: 'married first, the spouse\'s wealth and an interest part given',
    calls: [{ tool: 'set_profile', args: { civilStatus: 'married', spouseNetWealth: 5_000_000, interestSharePct: 80 } }],
  }),
  c('get_asset_projection', 'get_asset_projection'),
  c('get_asset_projection-5y', 'get_asset_projection', { years: 5 }),
  c('query_transactions', 'query_transactions'),
  c('query_transactions-filters', 'query_transactions', { from: '2026-06', to: '2026-06', category: 'groceries' }),
  c('query_transactions-text-limit', 'query_transactions', { text: 'grocery', limit: 1 }),
  c('query_transactions-all-rows', 'query_transactions', { excludeTransfers: false, kind: 'expense', minAmount: 100, maxAmount: 3000 }),
  c('query_transactions-foreign', 'query_transactions', { text: 'hotel' }, {
    note: 'a bank row in euro, converted to kr by the sync',
    blob: (b) => { b.dailyTransactions.push({ id: 'eb-a1b2c3d4-9', date: '2026-12-09', description: 'Hotel', amount: 1062.5, originalAmount: 100, originalCurrency: 'EUR', category: 'travel', kind: 'expense', account: BANK_ACCOUNT_KEY, replacedPending: '' }); },
  }),
  c('query_transactions-rules', 'query_transactions', { view: 'rules' }),
  c('list_transaction_templates', 'list_transaction_templates'),
  c('list_history', 'list_history', {}, oneWrite),
  c('get_history_revision', 'get_history_revision', { rev: 1 }),
  c('get_history_revision-missing', 'get_history_revision', { rev: 999 }),
  c('get_settings', 'get_settings'),
  c('get_raw_data', 'get_raw_data'),

  // Holdings
  c('get_holdings', 'get_holdings'),
  c('get_holdings-after-import', 'get_holdings', {}, { note: 'a Nordnet import first', calls: [{ tool: 'import_holdings', args: { files: [FUNDS, HOLDINGS_TX] } }] }),
  c('import_holdings-dry-run', 'import_holdings', { files: [FUNDS], dryRun: true }),
  c('import_holdings', 'import_holdings', { files: [FUNDS, HOLDINGS_TX] }),
  c('import_holdings-targets', 'import_holdings', { files: [FUNDS], targets: { 11112222: 'ips' } }),
  c('import_holdings-refused-posting-due', 'import_holdings', { files: [FUNDS] }, postingDue),
  c('import_holdings-other-format', 'import_holdings', { files: [{ fileName: 'export_konto-1.csv', text: 'Dato;Beløp\n2026-01-01;5' }] }),

  // Skatteetaten
  c('import_skatteetaten-dry-run', 'import_skatteetaten', { text: SKATTEETATEN, dryRun: true }),
  c('import_skatteetaten', 'import_skatteetaten', { text: SKATTEETATEN }),
  c('import_skatteetaten-not-export', 'import_skatteetaten', { text: '{"format":"other"}' }),

  // Owned companies and plans
  c('get_owned_companies', 'get_owned_companies'),
  c('get_owned_companies-plan', 'get_owned_companies', { planId: 'plan-1' }),
  c('get_owned_companies-unknown-plan', 'get_owned_companies', { planId: 'nope' }),
  c('get_company_dividends', 'get_company_dividends'),
  c('get_company_dividends-plan', 'get_company_dividends', { year: 2026, planId: 'plan-1' }),
  c('get_company_dividends-2027', 'get_company_dividends', { year: 2027 }),
  c('get_company_plans', 'get_company_plans'),
  c('get_company_plans-2027', 'get_company_plans', { year: 2027 }),
  c('upsert_owned_company-create', 'upsert_owned_company', { name: 'Demo Eiendom AS', form: 'AS', role: 'property', taxValue: 500000, equity: 600000, ownedByMePct: 100 }),
  c('upsert_owned_company-update', 'upsert_owned_company', { id: 'co-ops', dividend: 400000, dividendMonth: '2026-12', equity: null }),
  c('upsert_owned_company-plan', 'upsert_owned_company', { name: 'Plan Eiendom AS', role: 'property', planId: 'plan-1' }),
  c('upsert_owned_company-hours-plan', 'upsert_owned_company', { id: 'co-ops', hours: { rate: 1200, weeks: 42, salary: 700000 }, planId: 'plan-1' }),
  c('upsert_owned_company-hours-today', 'upsert_owned_company', { id: 'co-ops', hours: { rate: 1200 } }),
  c('upsert_owned_company-bad-orgnr', 'upsert_owned_company', { id: 'co-hold', orgnr: '123456780' }),
  c('upsert_owned_company-unknown', 'upsert_owned_company', { id: 'nope', name: 'Nobody AS' }),
  c('delete_owned_company', 'delete_owned_company', { id: 'co-enk' }),
  c('delete_owned_company-plan', 'delete_owned_company', { id: 'co-hold2', planId: 'plan-1' }),
  c('delete_owned_company-unknown', 'delete_owned_company', { id: 'nope' }),
  c('upsert_company_owner-create', 'upsert_company_owner', { name: 'Demo Partner' }),
  c('upsert_company_owner-rename', 'upsert_company_owner', { id: 'oo-1', name: 'Partner Holding AS' }),
  c('upsert_company_owner-create-plan', 'upsert_company_owner', { name: 'Plan Partner', planId: 'plan-1' }),
  c('upsert_company_owner-rename-plan', 'upsert_company_owner', { id: 'oo-1', name: 'Plan Partner AS', planId: 'plan-1' }),
  c('delete_company_owner', 'delete_company_owner', { id: 'oo-1' }),
  c('delete_company_owner-plan', 'delete_company_owner', { id: 'oo-1', planId: 'plan-1' }),
  c('delete_company_owner-unknown', 'delete_company_owner', { id: 'nope' }),
  c('set_company_ownership', 'set_company_ownership', { owner: 'me', company: 'co-ops', pct: 10 }),
  c('set_company_ownership-plan', 'set_company_ownership', { owner: 'oo-1', company: 'co-hold2', pct: 20, planId: 'plan-1' }),
  c('set_company_ownership-loop', 'set_company_ownership', { owner: 'co-ops', company: 'co-hold', pct: 50 }),
  c('set_company_ownership-enk-owner', 'set_company_ownership', { owner: 'co-enk', company: 'co-ops', pct: 5 }),
  c('remove_company_ownership', 'remove_company_ownership', { owner: 'oo-1', company: 'co-ops' }),
  c('remove_company_ownership-plan', 'remove_company_ownership', { owner: 'oo-1', company: 'co-ops', planId: 'plan-1' }),
  c('remove_company_ownership-missing', 'remove_company_ownership', { owner: 'me', company: 'co-ops' }),
  c('upsert_company_plan-create', 'upsert_company_plan', { name: 'Alternative' }),
  c('upsert_company_plan-rename', 'upsert_company_plan', { id: 'plan-1', name: 'Renamed plan' }),
  c('delete_company_plan', 'delete_company_plan', { id: 'plan-1' }),
  c('delete_company_plan-unknown', 'delete_company_plan', { id: 'nope' }),

  // Monthly work
  c('run_monthly_work-dry-run', 'run_monthly_work', { dryRun: true }),
  c('run_monthly_work', 'run_monthly_work'),
  c('run_monthly_work-due-dry-run', 'run_monthly_work', { dryRun: true }, postingDue),
  c('run_monthly_work-due', 'run_monthly_work', {}, postingDue),
  c('run_monthly_work-catch-up', 'run_monthly_work', {}, catchUpWaiting),
  c('answer_catch_up-rule-all', 'answer_catch_up', { ruleId: 's1', choice: 'all' }, catchUpWaiting),
  c('answer_catch_up-every-one', 'answer_catch_up', { all: true, choice: 'one' }, catchUpWaiting),
  c('answer_catch_up-loan-together', 'answer_catch_up', { answers: [{ ruleId: 'f-extra', choice: 'one' }, { ruleId: 'f-inst', choice: 'all' }] }, loanCatchUpsWaiting),
  c('answer_catch_up-loan-part', 'answer_catch_up', { ruleId: 'f-extra', choice: 'all' }, loanCatchUpsWaiting),
  c('answer_catch_up-none-waiting', 'answer_catch_up', { ruleId: 's1', choice: 'all' }),
  c('resolve_gain_review', 'resolve_gain_review', { unrealizedGain: 120000, portfolio: 520000 }, gainReviewWaiting),
  c('resolve_gain_review-skip', 'resolve_gain_review', { skip: true }, gainReviewWaiting),
  c('resolve_gain_review-none-waiting', 'resolve_gain_review', { skip: true }),
  c('create_plan_transfers', 'create_plan_transfers'),
  c('create_plan_transfers-again', 'create_plan_transfers', {}, { note: 'the plan rows already have transfers', calls: [{ tool: 'create_plan_transfers', args: {} }] }),
  c('sync_plan_amounts', 'sync_plan_amounts', {}, {
    note: 'transfers made from the plan, then the plan changed to 50/50',
    calls: [
      { tool: 'create_plan_transfers', args: {} },
      { tool: 'update_savings_allocation', args: { id: 'a1', percent: 50 } },
      { tool: 'update_savings_allocation', args: { id: 'a2', percent: 50 } },
    ],
  }),
  c('sync_plan_amounts-nothing', 'sync_plan_amounts'),

  // Budget writes
  c('set_category_budget', 'set_category_budget', { category: 'transport', amount: 1500 }),
  c('set_category_budget-clear', 'set_category_budget', { category: 'dining', amount: 0 }),
  c('set_category_budget-unchanged', 'set_category_budget', { category: 'groceries', amount: 6000 }),
  c('add_fixed_expense', 'add_fixed_expense', { name: 'Gym', amount: 500, type: 'subscription', category: 'health' }),
  c('add_fixed_expense-debt', 'add_fixed_expense', { name: 'Card payoff', amount: 1000, destinationKind: 'debt', debtId: 'd2' }),
  c('add_fixed_expense-follows-serial', 'add_fixed_expense', { name: 'Mortgage', destinationKind: 'mortgage', followsLoan: true }, {
    note: 'a serial mortgage: the amount is worked out from the loan',
    blob: (b) => { b.homeowner = { ...b.homeowner!, loanType: 'serial' }; },
  }),
  c('add_fixed_expense-mortgage', 'add_fixed_expense', { name: 'Extra mortgage', amount: 2000, destinationKind: 'mortgage', mortgagePaymentScope: 'whole' }),
  c('update_fixed_expense', 'update_fixed_expense', { id: 'f2', amount: 199, match: 'STREAMCO' }),
  c('update_fixed_expense-rollover', 'update_fixed_expense', { id: 'f4', rollover: true }),
  c('update_fixed_expense-unknown', 'update_fixed_expense', { id: 'nope', amount: 1 }),
  c('update_fixed_expense-loan-waits', 'update_fixed_expense', { id: 'f-inst', amount: 5000 }, loanCatchUpsWaiting),
  c('delete_fixed_expense', 'delete_fixed_expense', { id: 'f3' }),
  c('delete_fixed_expense-unknown', 'delete_fixed_expense', { id: 'nope' }),
  c('delete_fixed_expense-loan-waits', 'delete_fixed_expense', { id: 'f-extra' }, loanCatchUpsWaiting),
  c('set_monthly_income', 'set_monthly_income', { month: '2026-12', amount: 62000 }),
  c('set_monthly_income-clear', 'set_monthly_income', { month: '2026-05', clear: true }),

  // Transactions
  c('add_transaction', 'add_transaction', { date: '2026-12-10', description: 'Bookshop', amount: 299, category: 'shopping' }),
  c('add_transaction-income', 'add_transaction', { date: '2026-12-11', description: 'Refund', amount: 500, kind: 'income' }),
  c('add_transaction-outlay', 'add_transaction', { date: '2026-12-11', description: 'Hotel for client', amount: 1800, category: 'travel', segment: 'outlay' }),
  c('update_transaction', 'update_transaction', { id: 't2', amount: 2100, category: 'groceries' }),
  c('update_transaction-segment', 'update_transaction', { id: 't1', segment: 'oneOff' }),
  c('add_transaction-to-account', 'add_transaction', { date: '2026-12-10', description: 'Moved to savings', amount: 1500, counterpartyAccountNumber: '1234.56.78903' }),
  c('update_transaction-account-clear', 'update_transaction', { id: 't7', counterpartyAccountNumber: null }, {
    note: 'the row has the other account\'s number',
    blob: (b) => { b.dailyTransactions = b.dailyTransactions.map((t) => (t.id === 't7' ? { ...t, counterpartyAccountNumber: '12345678903' } : t)); },
  }),
  c('update_transaction-account-invalid', 'update_transaction', { id: 't7', counterpartyAccountNumber: '12345678901' }),
  c('update_transaction-unknown', 'update_transaction', { id: 'nope', amount: 1 }),
  c('delete_transaction', 'delete_transaction', { id: 't3' }),
  c('delete_transaction-unknown', 'delete_transaction', { id: 'nope' }),
  c('set_transactions_category', 'set_transactions_category', { ids: ['t1', 't3'], category: 'dining' }),
  c('set_transactions_category-clear', 'set_transactions_category', { ids: ['t2'], category: null }),
  c('set_transactions_category-unknown', 'set_transactions_category', { ids: ['nope'], category: 'dining' }),
  c('delete_transactions', 'delete_transactions', { ids: ['t1', 't2'] }),
  c('delete_transactions-over-20-no-confirm', 'delete_transactions', { ids: MANY_IDS }, manyRows),
  c('delete_transactions-over-20-confirm', 'delete_transactions', { ids: MANY_IDS, confirm: true }, manyRows),
  c('mark_outlays_refunded', 'mark_outlays_refunded', { ids: ['t6'] }),
  c('mark_outlays_refunded-month', 'mark_outlays_refunded', { ids: ['t6'], month: '2026-11' }),
  c('mark_outlays_refunded-clear', 'mark_outlays_refunded', { ids: ['t6'], clear: true }, { note: 't6 marked refunded first', calls: [{ tool: 'mark_outlays_refunded', args: { ids: ['t6'] } }] }),
  c('mark_outlays_refunded-partial', 'mark_outlays_refunded', { ids: ['t6'], amount: 200, month: '2026-11', ref: '17-2026' }),
  c('mark_outlays_refunded-too-much', 'mark_outlays_refunded', { ids: ['t6'], amount: 451 }),
  c('mark_outlays_refunded-settle', 'mark_outlays_refunded', { ids: ['t6'], settle: true }, { note: 't6 refunded in part first', calls: [{ tool: 'mark_outlays_refunded', args: { ids: ['t6'], amount: 200 } }] }),
  c('mark_outlays_refunded-not-outlay', 'mark_outlays_refunded', { ids: ['t1'] }),
  c('add_rule-category', 'add_rule', { type: 'category', match: 'KIWI', category: 'groceries' }),
  c('add_rule-label', 'add_rule', { type: 'label', match: 'VIPPS', label: 'Vipps' }),
  c('add_rule-transfer', 'add_rule', { type: 'transfer', match: 'Sparekonto' }),
  c('add_rule-outlay', 'add_rule', { type: 'outlay', match: 'Taxi' }),
  c('add_rule-category-missing', 'add_rule', { type: 'category', match: 'KIWI' }),
  c('delete_rule-category', 'delete_rule', { type: 'category', id: 'cr1' }),
  c('delete_rule-label', 'delete_rule', { type: 'label', id: 'lr1' }),
  c('delete_rule-transfer', 'delete_rule', { type: 'transfer', id: 'tr1' }),
  c('delete_rule-unknown', 'delete_rule', { type: 'outlay', id: 'nope' }),
  c('add_transaction_template', 'add_transaction_template', { description: 'Lunch', amount: 120, category: 'dining' }),
  c('update_transaction_template', 'update_transaction_template', { id: 'rt1', amount: 50, category: null }),
  c('update_transaction_template-unknown', 'update_transaction_template', { id: 'nope', amount: 1 }),
  c('delete_transaction_template', 'delete_transaction_template', { id: 'rt1' }),

  // Savings
  c('add_goal', 'add_goal', { name: 'Holiday', target: 40000, source: 'manual', manualCurrent: 5000, deadline: '2027-07', notes: 'Summer trip' }),
  c('add_goal-savings-account', 'add_goal', { name: 'Account goal', target: 100000, source: 'savingsAccount', savingsAccountId: 's1' }),
  c('add_goal-unknown-account', 'add_goal', { name: 'Bad goal', target: 1000, source: 'savingsAccount', savingsAccountId: 'nope' }),
  c('update_goal', 'update_goal', { id: 'g2', target: 250000, deadline: null }),
  c('update_goal-source', 'update_goal', { id: 'g2', source: 'bufferAccount' }),
  c('update_goal-unknown', 'update_goal', { id: 'nope', target: 1 }),
  c('delete_goal', 'delete_goal', { id: 'g1' }),
  c('delete_goal-unknown', 'delete_goal', { id: 'nope' }),
  c('add_savings_transfer', 'add_savings_transfer', { name: 'BSU', destinationKind: 'bsu', mode: 'amount', amount: 2000 }),
  c('add_savings_transfer-percent', 'add_savings_transfer', { name: 'Funds', destinationKind: 'portfolio', mode: 'percent', percent: 10 }),
  c('add_savings_transfer-buffer-target', 'add_savings_transfer', { name: 'Buffer builder', destinationKind: 'bufferAccount', mode: 'amount', amount: 1000, bufferTargetAmount: 150000 }),
  c('update_savings_transfer', 'update_savings_transfer', { id: 's1', amount: 2500 }),
  c('update_savings_transfer-paused', 'update_savings_transfer', { id: 's1', paused: true }),
  c('update_savings_transfer-posting-due', 'update_savings_transfer', { id: 's1', amount: 2500 }, postingDue),
  c('delete_savings_transfer', 'delete_savings_transfer', { id: 's1' }),
  c('set_savings_month_override', 'set_savings_month_override', { month: '2027-01', amount: 500 }),
  c('set_savings_month_override-clear', 'set_savings_month_override', { month: '2099-01', amount: null }),
  c('add_savings_allocation', 'add_savings_allocation', { destinationKind: 'debt', debtId: 'd1', mode: 'amount', amount: 1000 }),
  c('add_savings_allocation-revolving-debt', 'add_savings_allocation', { destinationKind: 'debt', debtId: 'd2', mode: 'amount', amount: 1000 }),
  c('add_savings_allocation-over', 'add_savings_allocation', { destinationKind: 'bsu', mode: 'percent', percent: 10 }),
  c('update_savings_allocation', 'update_savings_allocation', { id: 'a1', percent: 50 }),
  c('update_savings_allocation-unknown', 'update_savings_allocation', { id: 'nope', percent: 5 }),
  c('delete_savings_allocation', 'delete_savings_allocation', { id: 'a2' }),
  c('upsert_savings_account-create', 'upsert_savings_account', { name: 'Holiday account', balance: 15000 }),
  c('upsert_savings_account-update', 'upsert_savings_account', { id: 's1', balance: 85000 }),
  c('upsert_savings_account-unknown', 'upsert_savings_account', { id: 'nope', balance: 1 }),
  c('delete_savings_account', 'delete_savings_account', { id: 's1' }),
  c('set_buffer_earmarks', 'set_buffer_earmarks', { earmarks: [{ label: 'Car repair', amount: 20000, until: '2027-03' }, { id: 'em-keep', label: 'Dentist', amount: 5000 }] }),
  c('set_buffer_earmarks-clear', 'set_buffer_earmarks', { earmarks: [] }, {
    note: 'one earmark set first',
    calls: [{ tool: 'set_buffer_earmarks', args: { earmarks: [{ id: 'em-1', label: 'Car repair', amount: 20000, until: '2027-03' }] } }],
  }),
  c('set_buffer_earmarks-unchanged', 'set_buffer_earmarks', { earmarks: [] }),
  c('update_asset', 'update_asset', { portfolio: 520000, unrealizedGain: 110000, bufferAccount: 125000 }),
  c('update_asset-house', 'update_asset', { houseValue: 4100000, houseDebt: 2480000, bsu: 32000, crypto: 45000 }),
  c('update_asset-posting-due', 'update_asset', { bufferAccount: 125000 }, postingDue),
  c('set_history_month', 'set_history_month', { month: '2026-10', portfolio: 480000, houseValue: 4000000, houseDebt: 2520000 }),
  c('set_history_month-details', 'set_history_month', {
    month: '2026-06', otpBalance: 255000, savingsAccounts: [{ id: 's1', balance: 79000 }],
    assumptions: { savingsTargetPercent: 20, growthReturnRate: 6, houseGrowthRate: 2 },
  }),
  c('set_history_month-unknown-debt', 'set_history_month', { month: '2026-06', debts: [{ id: 'd2', balance: 41000 }] }),
  c('set_history_month-current-month', 'set_history_month', { month: '2026-12', portfolio: 1 }),
  c('delete_history_month', 'delete_history_month', { month: '2026-06' }),
  c('delete_history_month-net-worth-only', 'delete_history_month', { month: '2026-04' }),
  c('delete_history_month-unknown', 'delete_history_month', { month: '2020-01' }),
  c('delete_history_month-recorded-by-app', 'delete_history_month', { month: '2026-05' }, {
    note: 'a snapshot for 2026-05 that the app recorded (source auto)',
    blob: (b) => { b.balanceSnapshots!['2026-05'] = { ...structuredClone(b.balanceSnapshots!['2026-06']), source: 'auto' }; },
  }),
  c('clear_history', 'clear_history'),

  // Debts
  c('upsert_debt-create', 'upsert_debt', { name: 'Car loan', type: 'consumer', balance: 150000, rate: 7.5, minPayment: 3000 }),
  c('upsert_debt-serial', 'upsert_debt', { name: 'Car loan', type: 'consumer', balance: 150000, rate: 7.5, minPayment: 3000, loanType: 'serial' }),
  c('upsert_debt-rate-from', 'upsert_debt', { id: 'd1', rate: 5.1, rateFrom: '2026-10' }),
  c('upsert_debt-update', 'upsert_debt', { id: 'd1', balance: 195000, interestFreeUntil: null }),
  c('upsert_debt-card', 'upsert_debt', { id: 'd2', rateUnknown: true, creditLimit: 50000 }),
  c('upsert_debt-unknown', 'upsert_debt', { id: 'nope', balance: 1 }),
  c('delete_debt', 'delete_debt', { id: 'd1' }),
  c('delete_debt-unknown', 'delete_debt', { id: 'nope' }),

  // Jobs, salaries, bonuses, overtime, hours
  c('add_job', 'add_job', { employer: 'Demo Consulting AS', role: 'Senior', startDate: '2027-01', initialSalary: 800000, endPreviousJobs: true }),
  c('add_job-minimal', 'add_job', { employer: 'Side gig', startDate: '2026-09' }),
  c('update_job', 'update_job', { id: 'j1', role: 'Lead engineer', onCallAnnual: 12000 }),
  c('update_job-end', 'update_job', { id: 'j1', endDate: '2026-12' }),
  c('update_job-unknown', 'update_job', { id: 'nope', role: 'x' }),
  c('delete_job', 'delete_job', { id: 'j1' }),
  c('add_salary', 'add_salary', { jobId: 'j1', effectiveDate: '2026-07', grossAnnual: 760000, changeType: 'raise', notes: 'Annual raise' }),
  c('add_salary-unknown-job', 'add_salary', { jobId: 'nope', effectiveDate: '2026-07', grossAnnual: 760000, changeType: 'raise' }),
  c('update_salary', 'update_salary', { id: 'sal1', grossAnnual: 730000 }),
  c('update_salary-unknown', 'update_salary', { id: 'nope', grossAnnual: 1 }),
  c('delete_salary', 'delete_salary', { id: 'sal1' }),
  c('add_bonus', 'add_bonus', { date: '2026-12-15', amount: 20000, type: 'performance', jobId: 'j1', includeInBudget: true }),
  c('update_bonus', 'update_bonus', { id: 'b1', amount: 35000, includeInBudget: true }),
  c('update_bonus-unknown', 'update_bonus', { id: 'nope', amount: 1 }),
  c('delete_bonus', 'delete_bonus', { id: 'b1' }),
  c('add_overtime', 'add_overtime', { date: '2026-12-03', hours: 5, amount: 2500, jobId: 'j1' }),
  c('add_overtime-on-call', 'add_overtime', { date: '2026-12-03', hours: 0, amount: 6000, kind: 'onCall', jobId: 'j1' }),
  c('update_overtime', 'update_overtime', { id: 'ot1', hours: 12, amount: 6000 }),
  c('delete_overtime', 'delete_overtime', { id: 'ot1' }),
  c('add_hours_snapshot', 'add_hours_snapshot', { periodMonth: '2026-12', actualHoursPerWeek: 42, jobId: 'j1' }),
  c('update_hours_snapshot', 'update_hours_snapshot', { id: 'hs1', actualHoursPerWeek: 38 }),
  c('delete_hours_snapshot', 'delete_hours_snapshot', { id: 'hs1' }),
  c('delete_hours_snapshot-unknown', 'delete_hours_snapshot', { id: 'nope' }),
  c('add_bonus-commission', 'add_bonus', { date: '2026-12-15', amount: 7200, type: 'commission', jobId: 'j1' }),
  c('add_bonus-gives-holiday-pay', 'add_bonus', { date: '2026-12-15', amount: 20000, type: 'performance', jobId: 'j1', holidayPay: true }),
  c('add_bonus-commission-no-job', 'add_bonus', { date: '2026-12-15', amount: 7200, type: 'commission' }),
  c('update_bonus-commission-no-job', 'update_bonus', { id: 'b2', jobId: null }, billedHours),
  c('update_job-billing', 'update_job', { id: 'j1', billingRate: 1250, commissionPct: null }, billedHours),
  c('edit_income-create-billed_hours', 'edit_income', { action: 'create', billed_hours: { jobId: 'j1', periodMonth: '2026-12', hours: 90 } }, billedHours),
  c('edit_income-create-billed_hours-no-rate', 'edit_income', { action: 'create', billed_hours: { jobId: 'j1', periodMonth: '2026-12', hours: 90 } }),
  c('edit_income-update-billed_hours', 'edit_income', { action: 'update', billed_hours: { id: 'bh1', hours: 130 } }, billedHours),
  c('delete_record-billed_hours', 'delete_record', { kind: 'billed_hours', id: 'bh1' }, billedHours),
  c('delete_record-billed_hours-unknown', 'delete_record', { kind: 'billed_hours', id: 'nope' }, billedHours),

  // Payslips, tax card, payday
  c('set_payslip', 'set_payslip', { month: '2026-11', net: 53000, gross: 79000, tax: 26000, base: 78000, holidayPay: 0 }),
  c('set_payslip-net-only', 'set_payslip', { month: '2026-06', net: 52500 }),
  c('set_payslip-reimbursement-partial', 'set_payslip', { month: '2026-12', net: 53000, reimbursements: [{ ref: '18', amount: 200 }] }),
  c('set_payslip-reimbursement', 'set_payslip', { month: '2026-12', net: 53000, reimbursements: [{ ref: '17', amount: 450 }] }),
  c('delete_payslip', 'delete_payslip', { month: '2026-06' }),
  c('delete_payslip-unknown', 'delete_payslip', { month: '2020-01' }),
  c('set_tax_card-table', 'set_tax_card', { kind: 'table', table: '8100', period: 'month', year: 2026 }),
  c('set_tax_card-percent', 'set_tax_card', { kind: 'percent', pct: 35 }),
  c('set_tax_card-none', 'set_tax_card', { kind: 'none' }),
  c('set_tax_card-table-missing', 'set_tax_card', { kind: 'table' }),
  c('set_payday', 'set_payday', { day: 20 }),
  c('set_payday-last-day', 'set_payday', { day: 0 }),

  // Pension
  c('update_pension', 'update_pension', { otpBalance: 260000, ipsAnnualContribution: 12000, pkbBalance: 12000 }),
  c('update_pension-ips-over-limit', 'update_pension', { ipsAnnualContribution: 25001 }),
  c('update_pension-defaults', 'update_pension', { restoreAssumptionDefaults: true }),
  c('update_pension-base', 'update_pension', { otpIncludesOnCall: false, otpUsesLastYearPay: true }),
  c('update_pension-foreign', 'update_pension', { foreignPensions: [...foreignPensions.map((f) => ({ ...f, amount: 700000 })), { name: 'Workplace pension', country: 'Sweden', kind: 'account', amount: 90000, startAge: 65, growthRate: 4, payoutYears: 15, tax: 'percent', taxPct: 15 }] },
    { note: 'two rows kept with their id, one new', blob: (b) => { b.pension!.foreignPensions = foreignPensions; } }),
  c('update_pension-foreign-refused', 'update_pension', { foreignPensions: [{ name: 'State pension', country: 'UK', kind: 'income', amount: 6000, startAge: 67, tax: 'pension' }] }),
  c('update_pension-auto-post', 'update_pension', { otpAutoPost: true, otpJobId: 'j1' }),

  // Mortgage and housing writes
  c('update_loan', 'update_loan', { rente: 5.2, kjoepesum: 4200000, gyldigTil: '2027-03' }),
  c('update_current_mortgage', 'update_current_mortgage', { rente: 5.4, balance: 2450000, balanceAsOf: '2026-12' }),
  c('update_current_mortgage-rate-from', 'update_current_mortgage', { rente: 5.1, renteFrom: '2026-10' }),
  c('update_current_mortgage-rate-history', 'update_current_mortgage', { loanType: 'serial', rateHistory: [{ ratePct: 4.5, until: '2025-06' }] }),
  c('update_current_mortgage-prior-interest', 'update_current_mortgage', { priorLoanInterest: 37000 }, {
    note: 'a move completed in August 2026', blob: (b) => { b.homeowner = { ...b.homeowner!, startDate: '2026-08', loanSince: '2026-08' }; },
  }),
  c('update_current_mortgage-prior-interest-no-move', 'update_current_mortgage', { priorLoanInterest: 37000 }),
  c('update_current_mortgage-refinanced', 'update_current_mortgage', { startDate: '2026-08' }),
  c('update_current_mortgage-rate-from-later', 'update_current_mortgage', { rente: 5.1, renteFrom: '2027-02' }),
  c('update_current_mortgage-term', 'update_current_mortgage', { termYears: 20, termMonths: 6, accountLabel: 'Huslån' }),
  c('set_housing_mode-transitioning', 'set_housing_mode', { mode: 'transitioning' }),
  c('set_housing_mode-first-buyer', 'set_housing_mode', { mode: 'first_buyer' }),
  c('update_transition', 'update_transition', { agentFeePercent: 2, bridgeMonths: 4, nextHomeOwnershipPct: 50 }),
  c('set_capacity_overrides', 'set_capacity_overrides', { arslonn: 800000, gjeld: null, egenkapital: 900000 }),
  c('set_bsu_used', 'set_bsu_used', { used: true }),
  c('set_co_owners', 'set_co_owners', { coOwners: [{ name: 'Partner', ownershipPct: 50, debtSharePct: 40, since: '2020-01' }] }),
  c('set_co_owners-none', 'set_co_owners', { coOwners: [] }),
  c('set_co_owners-spouse-not-marked', 'set_co_owners', { coOwners: [{ name: 'Partner', ownershipPct: 50, since: '2020-01' }] }, {
    note: 'married with an interest part first: it is not used until the spouse is marked',
    calls: [{ tool: 'set_profile', args: { civilStatus: 'married', interestSharePct: 80 } }],
  }),
  c('update_borrowing_check', 'update_borrowing_check', { bonusAnnual: 30000, includeBonus: true, rentFactorPct: 80 }),
  c('update_borrowing_check-overrides', 'update_borrowing_check', { baseSalaryOverride: 800000, creditFramesOverride: 0, liquidOverride: null }),
  c('add_residence', 'add_residence', {
    address: 'Testveien 5', propertyType: 'borettslag', dwellingType: 'leilighet', rooms: 3, sizeSqm: 70, postalCode: '0570',
    purchasePrice: 4500000, jointDebtShare: 300000, moveInDate: '2027-02',
  }),
  c('update_residence', 'update_residence', { id: 'r1', sizeSqm: 42, notes: 'Measured again' }),
  c('update_residence-moved-out', 'update_residence', { id: 'r1', moveOutDate: '2026-11', salePrice: 4100000 }),
  c('update_residence-sale-no-move-out', 'update_residence', { id: 'r1', salePrice: 4100000 }),
  c('update_residence-unknown', 'update_residence', { id: 'nope', rooms: 1 }),
  c('delete_residence', 'delete_residence', { id: 'r1' }),
  c('complete_move', 'edit_residences', {
    action: 'complete_move',
    move: { moveOutDate: '2026-11-30', salePrice: 4150000, address: 'Testveien 5', purchasePrice: 5300000, loanAmount: 3400000 },
  }, { note: 'housing mode transitioning', blob: (b) => { b.housingMode = 'transitioning'; } }),
  c('complete_move-prior-interest', 'edit_residences', {
    action: 'complete_move',
    move: { moveOutDate: '2026-11-30', salePrice: 4150000, address: 'Testveien 5', purchasePrice: 5300000, loanAmount: 3400000, priorLoanInterest: 41000 },
  }, { note: 'housing mode transitioning', blob: (b) => { b.housingMode = 'transitioning'; } }),
  c('complete_move-not-transitioning', 'edit_residences', {
    action: 'complete_move',
    move: { moveOutDate: '2026-11-30', salePrice: null, address: 'Testveien 5', purchasePrice: 5300000, loanAmount: 3400000 },
  }),
  c('add_second_home_scenario-defaults', 'add_second_home_scenario', {}),
  c('add_second_home_scenario-brrr', 'add_second_home_scenario', { name: 'BRRR test', strategy: 'brrr', mortgageRatePct: 5.5, renovationCost: 300000, afterRepairValue: 3600000 }),
  c('update_second_home_scenario', 'update_second_home_scenario', { id: 'sh1', monthlyRent: 16000, committed: false }),
  c('update_second_home_scenario-serial', 'update_second_home_scenario', { id: 'sh1', loanType: 'serial' }),
  c('update_second_home_scenario-own-use', 'update_second_home_scenario', { id: 'sh1', homeUse: 'holiday', letMonths: 3, holidayYears: 6, wealthTaxFromBalances: true }),
  c('update_second_home_scenario-serial-own-use', 'update_second_home_scenario', { id: 'sh1', loanType: 'serial', homeUse: 'own', letScope: 'whole', letTerm: 'short', letMonths: 3, livedMonths: 20 }),
  c('update_second_home_scenario-over-range', 'update_second_home_scenario', { id: 'sh1', letMonths: 13 }),
  c('update_second_home_scenario-unknown', 'update_second_home_scenario', { id: 'nope', monthlyRent: 1 }),
  c('delete_second_home_scenario', 'delete_second_home_scenario', { id: 'sh1' }),

  // Company model writes
  c('upsert_company_group-create', 'upsert_company_group', { name: 'Juniors', kind: 'delivery', count: 5, avgGross: 600000, billablePct: 80, hourlyRate: 1000, realizationPct: 95 }),
  c('upsert_company_group-update', 'upsert_company_group', { id: 'cg2', count: 4 }),
  c('upsert_company_group-commission-create', 'upsert_company_group', { name: 'Freelancers', kind: 'delivery', count: 2, billablePct: 80, hourlyRate: 1400, payType: 'commission', commissionPct: 50, commissionCovers: 'all' }),
  c('upsert_company_group-commission-update', 'upsert_company_group', { id: 'cg2', payType: 'commission', commissionPct: 47 }),
  c('upsert_company_group-commission-support', 'upsert_company_group', { id: 'cg3', payType: 'commission', commissionPct: 47 }),
  c('upsert_company_group-unknown', 'upsert_company_group', { id: 'nope', count: 1 }),
  c('delete_company_group', 'delete_company_group', { id: 'cg3' }),
  c('delete_company_group-self', 'delete_company_group', { id: 'cg1' }),
  c('upsert_company_cost_line-create', 'upsert_company_cost_line', { label: 'Travel', amount: 200000, per: 'company' }),
  c('upsert_company_cost_line-update', 'upsert_company_cost_line', { id: 'cc1', amount: 1600000 }),
  c('delete_company_cost_line', 'delete_company_cost_line', { id: 'cc2' }),
  c('delete_company_cost_line-unknown', 'delete_company_cost_line', { id: 'nope' }),
  c('update_company_settings', 'update_company_settings', { hours: { sickPct: 5 }, bonus: { poolPct: 10 }, targetMarginPct: 15 }),
  c('update_company_settings-client-loss', 'update_company_settings', { scenario: 'clientLoss', clientLoss: { sharePct: 20, months: 4, fromMonth: 3 } }),
  c('edit_company_model_rows-hire', 'edit_company_model_rows', { action: 'set_new_hire', company_hire: { active: true, groupId: 'cg1', count: 2, fromMonth: 3 } }),
  c('edit_company_model_rows-hire-half', 'edit_company_model_rows', { action: 'set_new_hire', company_hire: { active: true, count: 2 } }),
  c('edit_company_model_rows-hire-support-group', 'edit_company_model_rows', { action: 'set_new_hire', company_hire: { active: true, groupId: 'cg3', count: 2, fromMonth: 3 } }),
  c('update_company_settings-cash', 'update_company_settings', { cash: { opening: 1_500_000, payDays: 45, bufferMonths: 2, dividendMonth: 6 } }),
  c('update_company_settings-cash-bad-month', 'update_company_settings', { cash: { bonusMonth: 13 } }),
  c('update_company_settings-client-loss-half', 'update_company_settings', { scenario: 'clientLoss', clientLoss: { sharePct: 20 } }),
  c('update_company_settings-mode', 'update_company_settings', { mode: 'simple', selfGroupId: 'cg2' }),
  c('update_company_settings-apply-levers', 'update_company_settings', { applyLevers: true }),
  c('update_company_settings-extras', 'update_company_settings', {
    self: { billablePct: 90, hourlyRate: 1400 }, market: { styrk: '2511' }, leave: { count: 1, fullPay: true },
    resale: { cost: 500000, markupPct: 12 }, owners: [{ name: 'Partner Invest AS', pct: 100, kind: 'company' }], salaryTarget: { gross: 900000 },
  }),
  c('setup_company_quick-model-by-hand', 'setup_company_quick', { answers: { totalFte: 30 } }),
  c('setup_company_quick', 'setup_company_quick', {
    answers: { totalFte: 30, nonBilling: 3, onBench: 2, salaryLow: 650000, salaryHigh: 850000, rateAverage: 1200, rateYou: 1300 },
    uncertain: ['salary'], dontKnow: ['realizationPct'], confirmReplace: true,
  }),
  c('setup_company_quick-again', 'setup_company_quick', { answers: { rateYou: 1400, officeMode: 'rent', annualRent: 1200000 } }, quickSetup),
  c('setup_company_quick-edited-refused', 'setup_company_quick', { answers: { totalFte: 32 } }, quickSetupEdited),
  c('setup_company_quick-edited-confirm', 'setup_company_quick', { answers: { totalFte: 32 }, confirmReplace: true }, quickSetupEdited),
  c('calibrate_company_from_accounts-orgnr', 'calibrate_company_from_accounts', { orgnr: ORGNR_CACHED }, quickSetup),
  c('calibrate_company_from_accounts-stored', 'calibrate_company_from_accounts', {}, {
    note: 'quick setup, then a calibration that stored the accounts',
    calls: [...quickSetup.calls, { tool: 'calibrate_company_from_accounts', args: { orgnr: ORGNR_CACHED } }],
  }),
  c('calibrate_company_from_accounts-no-accounts', 'calibrate_company_from_accounts', {}, quickSetup),
  c('calibrate_company_from_accounts-no-quick', 'calibrate_company_from_accounts', { orgnr: ORGNR_CACHED }),
  c('calibrate_company_from_accounts-bad-orgnr', 'calibrate_company_from_accounts', { orgnr: '123456780' }),
  c('calibrate_company_from_accounts-not-found', 'calibrate_company_from_accounts', { orgnr: ORGNR_NOT_FOUND }, quickSetup),
  c('update_employer_cost', 'update_employer_cost', { overheadAnnual: 60000, utilizationPct: 75, solveFor: 'margin', billedHourly: 1300 }),
  c('update_employer_cost-defaults', 'update_employer_cost', { restoreDefaults: true }),

  // Settings
  c('update_assumptions', 'update_assumptions', { growthReturnRate: 6, houseGrowthRate: 2.5, savingsTargetPercent: 20 }),
  c('update_assumptions-defaults', 'update_assumptions', { restoreDefaults: true }),
  c('update_settings', 'update_settings', { lang: 'en', displayCurrency: 'USD', nokToUsd: 0.1 }),
  c('update_settings-generic', 'update_settings', { region: 'generic', customTaxRatePct: 30 }),
  c('update_settings-automation-off', 'update_settings', { automationEnabled: false }),
  c('update_settings-custom-currency', 'update_settings', { customCurrency: { code: 'sek', rate: 1.02 } }),
  c('update_settings-posting-due', 'update_settings', { automationEnabled: false }, postingDue),
  c('update_forecast_scenarios', 'update_forecast_scenarios', { a: { raisePct: 2.5, extraMonthly: 1000 }, b: { returnPct: 5 }, compareOn: true }),
  c('update_forecast_scenarios-clear', 'update_forecast_scenarios', { a: { raisePct: null } }),
  c('set_profile', 'set_profile', { name: 'Sam Demo', birthDate: '1988-02-01', riskProfile: 'high', incomeStability: 'variable' }),
  c('set_profile-clear', 'set_profile', { riskProfile: null, incomeStability: null }, {
    note: 'risk profile and income stability set first',
    calls: [{ tool: 'set_profile', args: { riskProfile: 'low', incomeStability: 'variable' } }],
  }),
  c('set_profile-married', 'set_profile', { civilStatus: 'married', spouseNetWealth: 5_000_000, interestSharePct: 80 }),
  c('set_profile-spouse-of-single', 'set_profile', { spouseNetWealth: 5_000_000 }),
  c('set_profile-unchanged', 'set_profile', { riskProfile: null, incomeStability: null }),
  c('set_ai_context', 'set_ai_context', { text: 'Demo context: saving for a cabin.' }),
  c('set_ai_context-empty', 'set_ai_context', { text: '' }),

  // Bank (a seeded connection whose consent has run out)
  c('get_bank_status', 'get_bank_status'),
  c('get_bank_status-items', 'get_bank_status', { includeItems: true }),
  c('set_bank_auto_sync-on', 'set_bank_auto_sync', { enabled: true }),
  c('set_bank_auto_sync-off', 'set_bank_auto_sync', { enabled: false }, {
    note: 'the daily sync turned on first',
    calls: [{ tool: 'set_bank_auto_sync', args: { enabled: true } }],
  }),
  c('set_bank_auto_sync-off-already', 'set_bank_auto_sync', { enabled: false }),
  c('sync_bank-consent-expired', 'sync_bank'),
  c('bank_fill_older_rows-nothing-missing', 'bank', { action: 'fill_older_rows' }),
  c('bank_fill_older_rows-consent-expired', 'bank', { action: 'fill_older_rows' }, {
    note: 'a bank row with no account',
    blob: (b) => { b.dailyTransactions.push({ id: 'eb-a1b2c3d4-8', date: '2026-01-09', description: 'Move', amount: 500, kind: 'expense' }); },
  }),
  c('rename_bank_account', 'rename_bank_account', { key: BANK_ACCOUNT_KEY, name: 'Daily account' }),
  c('rename_bank_account-clear', 'rename_bank_account', { key: BANK_ACCOUNT_KEY, name: '' }),
  c('rename_bank_account-old-account', 'rename_bank_account', { key: OLD_ACCOUNT_KEY, name: 'Old card' }),
  c('rename_bank_account-unknown', 'rename_bank_account', { key: 'nope', name: 'x' }),
  c('disconnect_bank', 'disconnect_bank', { id: BANK_CONNECTION_ID, confirm: true }),
  c('disconnect_bank-unknown', 'disconnect_bank', { id: 'nope', confirm: true }),
  c('disconnect_bank-no-confirm', 'disconnect_bank', { id: BANK_CONNECTION_ID }),
  c('remove_account_data', 'remove_account_data', { key: OLD_ACCOUNT_KEY, confirm: true }),
  c('remove_account_data-connected', 'remove_account_data', { key: BANK_ACCOUNT_KEY, confirm: true }),
  c('remove_account_data-unknown', 'remove_account_data', { key: 'nope', confirm: true }),

  // Portfolio account typed in by hand
  c('edit_assets-portfolio-account', 'edit_assets', { action: 'set_portfolio_account', portfolio_account: { type: 'aksjesparekonto', deposits: 320000 } }),
  c('edit_assets-portfolio-account-refused', 'edit_assets', { action: 'set_portfolio_account', portfolio_account: { deposits: 320000 } }),

  // Past months without debts or an own share
  c('get_history-history_gaps', 'get_history', { view: 'history_gaps' }),
  c('get_history-history_gaps-co-owner', 'get_history', { view: 'history_gaps' }, coOwned),
  c('edit_assets-fill_history', 'edit_assets', { action: 'fill_history', history_fill: { from: '2026-04', to: '2026-06', debts: [{ id: 'd2', from: '2026-05', balance: 12000 }], totalHasDebt: false } }),
  c('edit_assets-fill_history-co-owner', 'edit_assets', { action: 'fill_history', history_fill: { from: '2026-04', to: '2026-05', totalHasDebt: true, totalIsMine: false } }, coOwned),
  c('edit_assets-fill_history-not-answered', 'edit_assets', { action: 'fill_history', history_fill: { from: '2026-04', to: '2026-06' } }),
  c('undo_change-fill_history', 'undo_change', { rev: 2 }, {
    note: 'three past months filled in first',
    calls: [{ tool: 'edit_assets', args: { action: 'fill_history', history_fill: { from: '2026-04', to: '2026-06', totalHasDebt: false } } }],
  }),

  // Rules run again over automatic categories
  c('edit_transactions-recategorize', 'edit_transactions', { action: 'recategorize' }, autoRow),

  // Restore defaults, hidden tips
  c('edit_assets-restore-tax-rates', 'edit_assets', { action: 'update_balances', balances: { restoreTaxRateDefaults: true } }, setByUser),
  c('edit_settings-show-tips', 'edit_settings', { action: 'show_tips_again' }),

  // Balance check, budget suggestions, reminders
  c('edit_assets-confirm-balances', 'edit_assets', { action: 'confirm_balances', balance_check: { paths: ['assets.crypto', 'assets.houseDebt'] } }),
  c('edit_assets-confirm-balances-unknown', 'edit_assets', { action: 'confirm_balances', balance_check: { paths: ['assets.nope'] } }),
  c('edit_budget-dismiss-suggestion', 'edit_budget', { action: 'dismiss_suggestion', suggestion: { kind: 'link', id: 'f3' } }, insuranceSpend),
  c('edit_budget-dismiss-suggestion-unknown', 'edit_budget', { action: 'dismiss_suggestion', suggestion: { kind: 'recurring', id: 'nope' } }),
  c('edit_settings-reminder', 'edit_settings', { action: 'set_reminder', reminder: { id: 'skatteetaten', when: 'everyDays', time: '08:30', snoozedUntil: '2026-12-15' } }),
  c('edit_settings-reminder-refused', 'edit_settings', { action: 'set_reminder', reminder: { id: 'card', when: 'monthDay' } }),

  // History: undo and restore
  c('undo_change', 'undo_change', { rev: 2 }, oneWrite),
  c('undo_change-conflict', 'undo_change', { rev: 2 }, {
    note: 'transport budget set twice, then the first write undone',
    calls: [...oneWrite.calls, { tool: 'set_category_budget', args: { category: 'transport', amount: 1800 } }],
  }),
  c('undo_change-skipped', 'undo_change', { rev: 2 }, {
    note: 'two transactions given a category, then one of them deleted',
    calls: [{ tool: 'set_transactions_category', args: { ids: ['t1', 't2'], category: 'travel' } }, { tool: 'delete_transaction', args: { id: 't1' } }],
  }),
  c('undo_change-missing', 'undo_change', { rev: 999 }),
  c('restore_revision', 'restore_revision', { rev: 1 }, oneWrite),
  c('restore_revision-missing', 'restore_revision', { rev: 999 }),

  // Market data (turned on in the start data's server)
  c('get_home_valuation-ssb', 'get_home_valuation'),
  c('get_home_valuation-comparables', 'get_home_valuation', {}, { note: 'four sold homes nearby imported first', calls: [{ tool: 'import_sales', args: { sales: SALES } }] }),
  c('get_home_valuation-no-size', 'get_home_valuation', {}, { note: 'the current home has no size', blob: (b) => { delete b.residences![0].sizeSqm; } }),
  c('import_sales', 'import_sales', { sales: SALES }),
  c('import_sales-duplicates', 'import_sales', { sales: SALES }, { note: 'the same sales imported first', calls: [{ tool: 'import_sales', args: { sales: SALES } }] }),
  c('import_listings', 'import_listings', { listings: [LISTING], seenOn: '2026-09-28' }),
  c('import_listings-price-change', 'import_listings', { listings: [{ ...LISTING, askingPrice: 4_800_000 }], seenOn: '2026-10-25' }, {
    note: 'the listing imported first at 5 000 000',
    calls: [{ tool: 'import_listings', args: { listings: [LISTING], seenOn: '2026-09-28' } }],
  }),
  c('import_listings-unknown-field', 'import_listings', { listings: [{ url: 'https://example.com/ad/2', description: 'Lys og fin' }], seenOn: '2026-09-28' }),
];
