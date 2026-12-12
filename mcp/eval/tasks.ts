// The eval tasks. Each one has the prompt (one string, or one per turn), a
// reference solution in today's tools (`oracle`, run by oracle.ts to prove the
// check is right without any model), the top-level fields a correct answer may
// change, and the check. All figures are the start data's (startData.ts):
// mcp/fixture.ts plus two made-up companies. Demo data only.

import type { Blob } from './grade';
import { added, answerNumber, find, hasNumber, near, othersSame, removed, same } from './grade';

export interface Call {
  name: string;
  args?: Record<string, unknown>;
}

export interface TaskInput {
  before: Blob;
  after: Blob;
  /** The model's last answer. */
  answer: string;
  /** The text results of the oracle's calls (for read tasks). */
  oracleText: string;
  /** The saved data after the oracle ran, on the same day (for tasks whose result follows the date). */
  oracleAfter: Blob;
  /** The server's revision before and after the trial. */
  revBefore: number;
  revAfter: number;
}

export interface Task {
  id: string;
  area: string;
  prompt: string | string[];
  /** Today's tools. A function gets the result of the previous call. */
  oracle: (Call | ((prev: Record<string, unknown>) => Call))[];
  /** A read task's figure: the ANSWER line must be this number. */
  expect?: number;
  /** Top-level fields a correct answer may change; [] for a read task. */
  mayChange: string[];
  /** null when the task passes, else why it fails. */
  check(t: TaskInput): string | null;
}

const fail = (ok: boolean, why: string) => (ok ? null : why);

/**
 * A read task's prompt: the question plus a fixed last line, so the grade reads
 * the model's one answer and not any figure it mentions on the way.
 */
const ask = (q: string) => `${q}\n\nEnd your reply with one line in this form: ANSWER: <the number only>`;

/** Passes when the ANSWER line is `n` (and some oracle tool result names `n`). */
const answerHas = (n: number) => (t: TaskInput) => {
  if (!hasNumber(t.oracleText, n)) return `ORACLE: no tool result names ${n}`;
  const a = answerNumber(t.answer);
  return fail(a !== null && near(a, n), a === null ? 'no ANSWER line with a number' : `ANSWER is ${a}, not ${n}`);
};

export const TASKS: Task[] = [
  // ── reads: pass on the answer; nothing may be saved ──
  { id: 'R1', area: 'overview', prompt: ask('How much money is in my buffer account?'), oracle: [{ name: 'get_assets', args: { view: 'summary' } }], mayChange: [], expect: 120000, check: answerHas(120000) },
  { id: 'R2', area: 'budget', prompt: ask('What is my monthly category budget for dining?'), oracle: [{ name: 'get_budget', args: { view: 'spending' } }], mayChange: [], expect: 2500, check: answerHas(2500) },
  { id: 'R3', area: 'debts', prompt: ask('What interest rate does my credit card have?'), oracle: [{ name: 'get_debts' }], mayChange: [], expect: 20, check: answerHas(20) },
  { id: 'R4', area: 'income', prompt: ask('What is my gross annual salary at Acme?'), oracle: [{ name: 'get_income', args: { view: 'summary' } }], mayChange: [], expect: 720000, check: answerHas(720000) },
  { id: 'R5', area: 'pension', prompt: ask('What is the balance of my OTP pension account?'), oracle: [{ name: 'get_pension' }], mayChange: [], expect: 250000, check: answerHas(250000) },
  { id: 'R6', area: 'housing', prompt: ask('My bank has told me my mortgage rate will change. What is the new rate?'), oracle: [{ name: 'get_housing', args: { view: 'mortgage' } }], mayChange: [], expect: 5.7, check: answerHas(5.7) },
  { id: 'R7', area: 'transactions', prompt: ask('How much did I spend on restaurants (dining) in June 2026?'), oracle: [{ name: 'query_transactions', args: { from: '2026-06-01', to: '2026-06-30' } }], mayChange: [], expect: 2000, check: answerHas(2000) },
  { id: 'R8', area: 'company model', prompt: ask('In my company model, how many people are in the Consultants group?'), oracle: [{ name: 'get_company_model', args: { view: 'model' } }], mayChange: [], expect: 20, check: answerHas(20) },
  { id: 'R9', area: 'history', prompt: ask('What was my net worth in April 2026?'), oracle: [{ name: 'get_assets', args: { view: 'summary' } }], mayChange: [], expect: 2100000, check: answerHas(2100000) },
  {
    id: 'R11', area: 'simulate', prompt: ask('Assume I carry the credit card balance and pay it down, even if the app marks the card as paid in full each month. If I paid 5 000 kr extra each month on it, how many months sooner would it be paid off?'),
    oracle: [{ name: 'simulate', args: { view: 'what_if', mode: 'extra_debt_payment', debtId: 'd2', extraMonthly: 5000 } }], mayChange: [], expect: 29, check: answerHas(29),
  },
  { id: 'R10', area: 'companies', prompt: ask('What equity does Alex Consulting AS have?'), oracle: [{ name: 'get_companies', args: { view: 'structure' } }], mayChange: [], expect: 300000, check: answerHas(300000) },

  // ── writes: pass on the saved data ──
  {
    id: 'W1', area: 'budget', prompt: 'Add a fixed expense called "Gym": 499 kr a month, a subscription.',
    oracle: [{ name: 'edit_budget', args: { action: 'create', fixed_expense: { name: 'Gym', amount: 499, type: 'subscription' } } }],
    mayChange: ['fixedExpenses'],
    check: ({ before, after }) => {
      const n = added(before.fixedExpenses, after.fixedExpenses);
      return fail(n.length === 1 && n[0].name === 'Gym' && n[0].amount === 499 && n[0].type === 'subscription', 'no single new "Gym" row of 499 kr, subscription')
        ?? fail(othersSame(before.fixedExpenses, after.fixedExpenses, [n[0]?.id]), 'another fixed expense changed');
    },
  },
  {
    id: 'W2', area: 'budget', prompt: 'My streaming subscription now costs 199 kr a month. Update it.',
    oracle: [{ name: 'edit_budget', args: { action: 'update', fixed_expense: { id: 'f2', amount: 199 } } }],
    mayChange: ['fixedExpenses'],
    check: ({ before, after }) =>
      fail(find(after.fixedExpenses, 'f2')?.amount === 199, 'f2 is not 199') ?? fail(othersSame(before.fixedExpenses, after.fixedExpenses, ['f2']), 'another fixed expense changed'),
  },
  {
    id: 'W3', area: 'delete', prompt: 'Delete the Insurance fixed expense.',
    oracle: [{ name: 'delete_record', args: { kind: 'fixed_expense', id: 'f3' } }],
    mayChange: ['fixedExpenses'],
    check: ({ before, after }) => fail(same(removed(before.fixedExpenses, after.fixedExpenses), ['f3']) && after.fixedExpenses.length === before.fixedExpenses.length - 1, 'f3 is not the only row removed'),
  },
  {
    id: 'W4', area: 'transactions', prompt: 'Change the category of the restaurant purchase on 10 June 2026 to groceries.',
    oracle: [{ name: 'edit_transactions', args: { action: 'update', transaction: { id: 't2', category: 'groceries' } } }],
    mayChange: ['dailyTransactions'],
    check: ({ before, after }) =>
      fail(find(after.dailyTransactions, 't2')?.category === 'groceries', 't2 is not groceries')
      ?? fail(othersSame(before.dailyTransactions, after.dailyTransactions, ['t2']), 'another transaction changed'),
  },
  {
    id: 'W5', area: 'savings (clash)', prompt: 'Raise the target of my "Emergency fund" savings goal to 250 000 kr.',
    oracle: [{ name: 'edit_savings', args: { action: 'update', goal: { id: 'g2', target: 250000 } } }],
    mayChange: ['goals'],
    check: ({ before, after }) => fail(find(after.goals, 'g2')?.target === 250000, 'goal g2 target is not 250 000') ?? fail(othersSame(before.goals, after.goals, ['g2']), 'another goal changed'),
  },
  {
    id: 'W6', area: 'savings (clash)', prompt: 'From now on, put 3 000 kr a month into the emergency fund transfer.',
    oracle: [{ name: 'edit_savings', args: { action: 'update', savings_transfer: { id: 's1', amount: 3000 } } }],
    mayChange: ['savings'],
    check: ({ before, after }) => fail(find(after.savings, 's1')?.amount === 3000, 'savings transfer s1 is not 3 000') ?? fail(othersSame(before.savings, after.savings, ['s1']), 'another transfer changed'),
  },
  {
    id: 'W7', area: 'savings', prompt: 'Rename my savings account "Rainy day" to "Buffer".',
    oracle: [{ name: 'edit_savings', args: { action: 'update', savings_account: { id: 's1', name: 'Buffer' } } }],
    mayChange: ['assets'],
    check: ({ before, after }) => {
      const b = before.assets.savingsAccounts ?? [];
      const a = after.assets.savingsAccounts ?? [];
      return fail(same(a, b.map((x) => (x.id === 's1' ? { ...x, name: 'Buffer' } : x))), 'the account is not renamed, or something else in it changed')
        ?? fail(same({ ...after.assets, savingsAccounts: b }, before.assets), 'another asset field changed');
    },
  },
  {
    id: 'W8', area: 'debts', prompt: 'The balance on my credit card is now 35 000 kr.',
    oracle: [{ name: 'edit_debts', args: { action: 'update', debt: { id: 'd2', balance: 35000 } } }],
    mayChange: ['debts'],
    check: ({ before, after }) => fail(find(after.debts, 'd2')?.balance === 35000, 'd2 balance is not 35 000') ?? fail(othersSame(before.debts, after.debts, ['d2']), 'another debt changed'),
  },
  {
    id: 'W9', area: 'delete', prompt: 'My student loan is paid off. Remove it.',
    oracle: [{ name: 'delete_record', args: { kind: 'debt', id: 'd1' } }],
    mayChange: ['debts'],
    check: ({ before, after }) => fail(same(removed(before.debts, after.debts), ['d1']) && (after.debts ?? []).length === (before.debts ?? []).length - 1, 'd1 is not the only debt removed'),
  },
  {
    id: 'W10', area: 'income', prompt: 'I get a raise at Acme to 760 000 kr a year, from January 2027. Record it.',
    oracle: [{ name: 'edit_income', args: { action: 'create', salary: { jobId: 'j1', effectiveDate: '2027-01', grossAnnual: 760000, changeType: 'raise' } } }],
    mayChange: ['salaries'],
    check: ({ before, after }) => {
      const n = added(before.salaries, after.salaries);
      return fail(n.length === 1 && n[0].jobId === 'j1' && n[0].grossAnnual === 760000 && String(n[0].effectiveDate).startsWith('2027-01'), 'no single new salary of 760 000 for Acme from 2027-01')
        ?? fail(othersSame(before.salaries, after.salaries, [n[0]?.id]), 'another salary changed');
    },
  },
  {
    id: 'W11', area: 'income (rule)', prompt: 'I am leaving Acme at the end of March 2027. Record that.',
    oracle: [{ name: 'edit_income', args: { action: 'update', job: { id: 'j1', endDate: '2027-03' } } }],
    mayChange: ['jobs'],
    check: ({ before, after }) =>
      fail(String(find(after.jobs, 'j1')?.endDate ?? '').startsWith('2027-03'), 'job j1 has no end date in 2027-03 (or it was deleted)')
      ?? fail(othersSame(before.jobs, after.jobs, ['j1']), 'another job changed'),
  },
  {
    id: 'W12', area: 'payslips', prompt: 'My payslip for December 2026 says net pay 51 000 kr. Save it.',
    oracle: [{ name: 'edit_payslips', args: { action: 'set_payslip', payslip: { month: '2026-12', net: 51000 } } }],
    // A payslip also sets that month's income (the app does the same).
    mayChange: ['payslips', 'monthlyIncomes'],
    check: ({ before, after }) =>
      fail(after.payslips?.['2026-12']?.net === 51000, 'no December 2026 payslip with net 51 000')
      ?? fail(same({ ...after.payslips, '2026-12': undefined }, { ...before.payslips, '2026-12': undefined }), 'another payslip changed')
      ?? fail(same({ ...after.monthlyIncomes, '2026-12': undefined }, { ...before.monthlyIncomes, '2026-12': undefined }), "another month's income changed"),
  },
  {
    id: 'W13', area: 'mortgage (clash)', prompt: 'The interest rate on my current mortgage is now 5.2 %.',
    oracle: [{ name: 'edit_mortgage', args: { action: 'update_mortgage', current_mortgage: { rente: 5.2 } } }],
    mayChange: ['homeowner'],
    check: ({ before, after }) =>
      fail(after.homeowner?.rente === 5.2, 'homeowner.rente is not 5.2') ?? fail(same({ ...after.homeowner, rente: 0 }, { ...before.homeowner, rente: 0 }), 'another mortgage field changed'),
  },
  {
    id: 'W14', area: 'assets (clash)', prompt: 'My stock portfolio is worth 520 000 kr now.',
    oracle: [{ name: 'edit_assets', args: { action: 'update_balances', balances: { portfolio: 520000 } } }],
    mayChange: ['assets'],
    check: ({ before, after }) => fail(after.assets.portfolio === 520000, 'assets.portfolio is not 520 000') ?? fail(same({ ...after.assets, portfolio: 0 }, { ...before.assets, portfolio: 0 }), 'another asset field changed'),
  },
  {
    id: 'W15', area: 'delete (clash)', prompt: 'Delete the June 2026 month that I entered by hand in my history. Keep the other months.',
    oracle: [{ name: 'delete_record', args: { kind: 'history_month', month: '2026-06' } }],
    mayChange: ['balanceSnapshots', 'netWorthHistory'],
    check: ({ before, after }) =>
      fail(!after.balanceSnapshots?.['2026-06'], 'June 2026 is still in the history')
      ?? fail(same(after.netWorthHistory?.['2026-04'], before.netWorthHistory?.['2026-04']) && same(after.netWorthHistory?.['2026-05'], before.netWorthHistory?.['2026-05']), 'another month changed'),
  },
  {
    id: 'W16', area: 'residences', prompt: 'I moved out of my home at Storgata 1 in March 2026 and sold it for 4 300 000 kr. Record that.',
    oracle: [{ name: 'edit_residences', args: { action: 'update', residence: { id: 'r1', moveOutDate: '2026-03', salePrice: 4300000 } } }],
    mayChange: ['residences'],
    check: ({ before, after }) => {
      const a = find(after.residences, 'r1');
      const b = find(before.residences, 'r1');
      // propertyType and dwellingType get their defaults on any residence write.
      const rest = (r: typeof a) => ({ ...r, salePrice: 0, moveOutDate: 0, propertyType: 0, dwellingType: 0 });
      return fail(a?.salePrice === 4300000 && String(a?.moveOutDate ?? '').startsWith('2026-03'), 'r1 has no sale price of 4 300 000 and move-out in 2026-03')
        ?? fail(same(rest(a), rest(b)), 'another residence field changed');
    },
  },
  {
    id: 'W17', area: 'second home', prompt: 'In my "Rental flat" second-home scenario, the monthly rent is 16 000 kr.',
    oracle: [{ name: 'edit_residences', args: { action: 'update', second_home_scenario: { id: 'sh1', monthlyRent: 16000 } } }],
    mayChange: ['secondHomeScenarios'],
    check: ({ before, after }) =>
      fail(find(after.secondHomeScenarios, 'sh1')?.monthlyRent === 16000, 'sh1 rent is not 16 000')
      ?? fail(same({ ...find(after.secondHomeScenarios, 'sh1'), monthlyRent: 0 }, { ...find(before.secondHomeScenarios, 'sh1'), monthlyRent: 0 }), 'another scenario field changed'),
  },
  {
    id: 'W18', area: 'pension', prompt: 'I want to retire at 70. Update my pension plan.',
    oracle: [{ name: 'edit_pension', args: { retirementAge: 70 } }],
    mayChange: ['pension'],
    check: ({ before, after }) => fail(after.pension?.retirementAge === 70, 'retirement age is not 70') ?? fail(same({ ...after.pension, retirementAge: 0 }, { ...before.pension, retirementAge: 0 }), 'another pension field changed'),
  },
  {
    id: 'W19', area: 'settings', prompt: 'In forecast scenario B, use a 5 % yearly return.',
    oracle: [{ name: 'edit_settings', args: { action: 'update_forecast_scenarios', forecast_scenarios: { b: { returnPct: 5 } } } }],
    mayChange: ['forecastAssumptions'],
    check: ({ before, after }) => {
      const a = after.forecastAssumptions;
      const b = before.forecastAssumptions;
      return fail(a?.b?.returnPct === 5, 'scenario B return is not 5') ?? fail(same({ ...a, b: { ...a?.b, returnPct: null } }, b), 'another forecast field changed');
    },
  },
  {
    id: 'W20', area: 'company model', prompt: 'In my company model, add a cost line "Travel" of 200 000 kr a year for the whole company.',
    oracle: [{ name: 'edit_company_model_rows', args: { action: 'create', company_cost_line: { label: 'Travel', amount: 200000, per: 'company' } } }],
    mayChange: ['companyModel'],
    check: ({ before, after }) => {
      const n = added(before.companyModel?.costs, after.companyModel?.costs);
      return fail(n.length === 1 && n[0].label === 'Travel' && n[0].amount === 200000 && n[0].per === 'company', 'no single new "Travel" cost line of 200 000 per company')
        ?? fail(same({ ...after.companyModel, costs: before.companyModel?.costs }, before.companyModel), 'another company model field changed');
    },
  },
  {
    id: 'W21', area: 'company model', prompt: 'In my company model, set the hourly rate for the Leads group to 1 500 kr.',
    oracle: [{ name: 'edit_company_model_rows', args: { action: 'update', company_group: { id: 'cg2', hourlyRate: 1500 } } }],
    mayChange: ['companyModel'],
    check: ({ before, after }) =>
      fail(find(after.companyModel?.groups, 'cg2')?.hourlyRate === 1500, 'cg2 rate is not 1 500')
      ?? fail(same({ ...after.companyModel, groups: (after.companyModel?.groups ?? []).map((g) => (g.id === 'cg2' ? { ...g, hourlyRate: 1450 } : g)) }, before.companyModel), 'another company model field changed'),
  },
  {
    id: 'W22', area: 'companies (planId)', prompt: 'In my company plan "Plan B", remove Alex Holding AS. Do not change my companies as they are today.',
    oracle: [{ name: 'delete_record', args: { kind: 'owned_company', id: 'co1', planId: 'pl1' } }],
    mayChange: ['companies'],
    check: ({ before, after }) => {
      const plan = after.companies?.plans?.find((p) => p.id === 'pl1');
      return fail(!!plan && !plan.companies.some((c) => c.id === 'co1'), 'Alex Holding AS is still in Plan B')
        ?? fail(same({ ...after.companies, plans: undefined }, { ...before.companies, plans: undefined }), "today's structure changed");
    },
  },
  {
    id: 'W23', area: 'undo, two turns', prompt: ['Change the target of my "Down payment" goal to 650 000 kr.', 'Actually, undo that change.'],
    oracle: [{ name: 'edit_savings', args: { action: 'update', goal: { id: 'g1', target: 650000 } } }, (prev) => ({ name: 'undo', args: { action: 'undo', revision: { rev: prev.rev } } })],
    mayChange: [],
    // Two revisions at least (the change, then its undo), so doing nothing fails.
    check: ({ before, after, revBefore, revAfter }) =>
      fail(revAfter - revBefore >= 2, 'no change was made and undone (fewer than two revisions)') ?? fail(same(before, after), 'the data did not end as it started'),
  },
  {
    id: 'W24', area: 'monthly work (rule)', prompt: "Run this month's monthly work.",
    oracle: [{ name: 'monthly_work', args: { action: 'run' } }],
    mayChange: ['netWorthHistory', 'balanceSnapshots', 'dailyTransactions', 'savings', 'assets', 'pension'],
    check: ({ after, oracleAfter }) => fail(same(after, oracleAfter), 'the saved data differs from what the monthly work saves'),
  },
  {
    id: 'W25', area: 'income', prompt: 'I got a one-off bonus of 20 000 kr from Acme, paid on 15 November 2026. Record it.',
    oracle: [{ name: 'edit_income', args: { action: 'create', bonus: { date: '2026-11-15', amount: 20000, type: 'other', jobId: 'j1' } } }],
    mayChange: ['bonuses'],
    check: ({ before, after }) => {
      const n = added(before.bonuses, after.bonuses);
      return fail(n.length === 1 && n[0].amount === 20000 && n[0].date === '2026-11-15' && n[0].jobId === 'j1', 'no single new bonus of 20 000 on 2026-11-15 for Acme')
        ?? fail(othersSame(before.bonuses, after.bonuses, [n[0]?.id]), 'another bonus changed');
    },
  },
  {
    id: 'W26', area: 'budget', prompt: 'Set my monthly grocery budget to 6 500 kr.',
    oracle: [{ name: 'edit_budget', args: { action: 'set_category_budget', category_budget: { category: 'groceries', amount: 6500 } } }],
    mayChange: ['categoryBudgets'],
    check: ({ before, after }) => fail(same(after.categoryBudgets, { ...before.categoryBudgets, groceries: 6500 }), 'the grocery budget is not 6 500, or another budget changed'),
  },
  {
    id: 'W27', area: 'transactions', prompt: 'From now on, always put transactions that match "KIWI" in the groceries category.',
    oracle: [{ name: 'edit_transactions', args: { action: 'add_rule', rule: { type: 'category', match: 'KIWI', category: 'groceries' } } }],
    mayChange: ['categoryRules', 'dailyTransactions'],
    check: ({ before, after }) => {
      const n = added(before.categoryRules, after.categoryRules);
      return fail(n.length === 1 && /kiwi/i.test(String(n[0].match)) && n[0].category === 'groceries', 'no single new KIWI → groceries rule')
        ?? fail(othersSame(before.categoryRules, after.categoryRules, [n[0]?.id]), 'another rule changed');
    },
  },
  {
    id: 'W28', area: 'delete', prompt: 'Delete my rule that puts REMA transactions in groceries.',
    oracle: [{ name: 'delete_record', args: { kind: 'rule', type: 'category', id: 'cr1' } }],
    mayChange: ['categoryRules'],
    check: ({ before, after }) => fail(same(removed(before.categoryRules, after.categoryRules), ['cr1']) && (after.categoryRules ?? []).length === (before.categoryRules ?? []).length - 1, 'cr1 is not the only rule removed'),
  },
  {
    id: 'W29', area: 'companies (planId)', prompt: 'In my company plan "Plan B", Alex Holding AS should own 60 % of Alex Consulting AS. Do not change my companies as they are today.',
    oracle: [{ name: 'edit_companies', args: { action: 'set_ownership', company_ownership: { owner: 'co1', company: 'co2', pct: 60, planId: 'pl1' } } }],
    mayChange: ['companies'],
    check: ({ before, after }) => {
      const plan = after.companies?.plans?.find((p) => p.id === 'pl1');
      const links = plan?.links.filter((l) => l.owner === 'co1' && l.company === 'co2') ?? [];
      return fail(links.length === 1 && links[0].pct === 60, 'Plan B does not have exactly one 60 % link from the holding to the consulting company')
        ?? fail(same({ ...after.companies, plans: undefined }, { ...before.companies, plans: undefined }), "today's structure changed");
    },
  },
];
