import { describe, it, expect } from 'vitest';
import { estimatedMonthIncome, netMonthlyIncome, type NetIncomeInput } from './netIncome';
import { taxCardYearMonths } from './taxCardYear';
import { feriepengerMonthlyNet, holidayPayYear } from './feriepenger';
import { jobGrossFor } from './salary';
import type { BonusEntry, JobEntry, SalaryEntry } from '../context/FinanceContext';
import type { TaxCard } from './forskuddstrekk';

// With a skattekort for the month's year, a budget month without a payslip is
// that month's take-home on the card: the Skattekort card's month (gross less
// what the card withholds), less IPS.
const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);

function input(salaries: SalaryEntry[], jobs: JobEntry[], card: TaxCard, bonuses: BonusEntry[] = [], ips = 0): NetIncomeInput {
  return {
    salaries, jobs, income: 0, region: 'no', customTaxRatePct: 0, ipsAnnualContribution: ips,
    annualMortgageInterest: 0, bsuCredit: 0, bonuses, overtime: [], taxCard: card, feriepengesatsPct: 12,
  };
}

function cardMonths(i: NetIncomeInput, card: TaxCard) {
  const holiday = holidayPayYear(card.year, jobGrossFor(i.salaries, i.jobs), i.feriepengesatsPct);
  const bonuses = i.bonuses.filter((b) => b.includeInBudget);
  return taxCardYearMonths({ card, salaries: i.salaries, jobs: i.jobs, bonuses, overtime: [], holiday });
}

const oneJob: JobEntry[] = [{ id: 'j', startDate: '2020-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 }];
const oneSalary: SalaryEntry[] = [{ id: 's', jobId: 'j', effectiveDate: '2020-01', grossAnnual: 720000, changeType: 'initial' }];

describe('netMonthlyIncome on a skattekort', () => {
  for (const card of [
    { kind: 'table', table: '8130', year: 2026 },
    { kind: 'table', table: '7350', year: 2026 },
    { kind: 'percent', pct: 38, year: 2026 },
  ] as TaxCard[]) {
    it(`is each month's own take-home on the card (${card.kind === 'table' ? `table ${card.table}` : `${card.pct} %`})`, () => {
      const i = input(oneSalary, oneJob, card, [], 12000);
      const rows = cardMonths(i, card);
      months.forEach((m, idx) => expect(netMonthlyIncome(i, m)).toBe(Math.round(rows[idx].gross - rows[idx].withheld - 1000)));
    });
  }

  it('is higher in June and December than in a normal month on a 10.5-month table', () => {
    const i = input(oneSalary, oneJob, { kind: 'table', table: '8130', year: 2026 });
    const oct = netMonthlyIncome(i, '2026-10');
    expect(netMonthlyIncome(i, '2026-06')).toBeGreaterThan(oct);
    expect(netMonthlyIncome(i, '2026-12')).toBeGreaterThan(oct);
  });

  it('counts only bonuses opted into the budget, in their month', () => {
    const card: TaxCard = { kind: 'table', table: '8130', year: 2026 };
    const bonuses: BonusEntry[] = [
      { id: 'b1', date: '2026-03-15', amount: 40000, type: 'performance', includeInBudget: true },
      { id: 'b2', date: '2026-09-15', amount: 40000, type: 'performance' },
    ];
    const i = input(oneSalary, oneJob, card, bonuses);
    const rows = cardMonths(i, card);
    months.forEach((m, idx) => expect(netMonthlyIncome(i, m)).toBe(Math.round(rows[idx].gross - rows[idx].withheld)));
    expect(netMonthlyIncome(i, '2026-09')).toBe(netMonthlyIncome(i, '2026-10'));
  });

  it('pays the old job\'s holiday pay in the exit month after a job change', () => {
    const card: TaxCard = { kind: 'table', table: '8130', year: 2026 };
    const jobs: JobEntry[] = [
      { id: 'old', startDate: '2020-01', endDate: '2026-03', employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 },
      { id: 'new', startDate: '2026-04', endDate: null, employer: 'B', role: 'R', contractedHoursPerWeek: 37.5 },
    ];
    const salaries: SalaryEntry[] = [
      { id: 's1', jobId: 'old', effectiveDate: '2020-01', grossAnnual: 600000, changeType: 'initial' },
      { id: 's2', jobId: 'new', effectiveDate: '2026-04', grossAnnual: 720000, changeType: 'initial' },
    ];
    const i = input(salaries, jobs, card);
    const rows = cardMonths(i, card);
    months.forEach((m, idx) => expect(netMonthlyIncome(i, m)).toBe(Math.round(rows[idx].gross - rows[idx].withheld)));
    expect(netMonthlyIncome(i, '2026-03')).toBeGreaterThan(netMonthlyIncome(i, '2026-02') + 50000);
  });
});

describe('estimatedMonthIncome', () => {
  const netFor = (m: string) => (m.startsWith('2026-') ? 40000 + Number(m.slice(5, 7)) : 30000);
  const seasonal = { grossAnnual: 600000, feriepengesatsPct: 12 };
  const card: TaxCard = { kind: 'table', table: '8130', year: 2026 };

  it('takes a month on the card as is, with no second June and December shape', () => {
    const est = estimatedMonthIncome(netFor, card, 'no', seasonal);
    for (const m of ['2026-03', '2026-06', '2026-12']) expect(est(m)).toBe(netFor(m));
  });

  it('shapes a month off the card from that month\'s own net', () => {
    const est = estimatedMonthIncome(netFor, card, 'no', seasonal);
    expect(est('2025-06')).toBe(feriepengerMonthlyNet('2025-06', 30000, seasonal));
    expect(estimatedMonthIncome(netFor, null, 'no', seasonal)('2026-12')).toBe(feriepengerMonthlyNet('2026-12', 40012, seasonal));
  });

  it('leaves every month flat without a seasonal model, and ignores a card in another region', () => {
    expect(estimatedMonthIncome(netFor, null, 'no', null)('2026-06')).toBe(40006);
    expect(estimatedMonthIncome(netFor, card, 'generic', null)('2026-06')).toBe(40006);
  });
});
