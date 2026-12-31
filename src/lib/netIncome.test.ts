import { describe, it, expect } from 'vitest';
import { budgetTax, cardYearMeanNet, commissionInBudget, estimatedMonthIncome, netMonthlyIncome, projectionNetMonthlyIncome, recurringNetMonthlyIncome, seasonalShape, type NetIncomeInput } from './netIncome';
import { calcNorwegianTax, calcTaxByRegion } from './norwegianTax';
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

  // The new employer pays no holiday pay in June but takes the whole holiday's
  // fratrekk (5 weeks of 720 000 kr), more than June's 60 000 kr salary. Pay
  // cannot go below 0: June stops at 0 and the rest comes off July.
  for (const card of [
    { kind: 'table', table: '8130', year: 2026 },
    { kind: 'percent', pct: 38, year: 2026 },
  ] as TaxCard[]) {
    it(`stops June at 0 when the fratrekk is larger than June's pay (${card.kind})`, () => {
      const jobs: JobEntry[] = [
        { id: 'old', startDate: '2020-01', endDate: '2026-03', employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 },
        { id: 'new', startDate: '2026-04', endDate: null, employer: 'B', role: 'R', contractedHoursPerWeek: 37.5 },
      ];
      const salaries: SalaryEntry[] = [
        { id: 's1', jobId: 'old', effectiveDate: '2020-01', grossAnnual: 600000, changeType: 'initial' },
        { id: 's2', jobId: 'new', effectiveDate: '2026-04', grossAnnual: 720000, changeType: 'initial' },
      ];
      const i = input(salaries, jobs, card);
      const hp = holidayPayYear(2026, jobGrossFor(salaries, jobs), 12);
      const rows = cardMonths(i, card);
      expect(hp.junePay - hp.juneDeduction).toBeLessThan(-60000);
      expect(rows[5].gross).toBe(0);
      expect(netMonthlyIncome(i, '2026-06')).toBe(0);
      // July carries the rest: its gross is the salary less what June could not take.
      expect(rows[6].gross).toBeCloseTo(60000 + (hp.junePay - hp.juneDeduction + 60000), 6);
      expect(netMonthlyIncome(i, '2026-07')).toBe(Math.round(rows[6].gross - rows[6].withheld));
      // July's trekk is on the lower pay, so less than August's.
      expect(rows[6].withheld).toBeLessThan(rows[7].withheld);
      // The year's gross is unchanged.
      const yearGross = rows.reduce((s, r) => s + r.gross, 0);
      const exit = hp.exitPayouts.reduce((s, p) => s + p.lastYearPart + p.thisYearPart, 0);
      expect(yearGross).toBeCloseTo(600000 / 4 + 720000 * 0.75 + exit + hp.junePay - hp.juneDeduction, 6);
      months.forEach((m) => expect(netMonthlyIncome(i, m)).toBeGreaterThanOrEqual(0));
    });
  }
});

describe('cardYearMeanNet', () => {
  const card: TaxCard = { kind: 'table', table: '8130', year: 2026 };
  const mean = (i: NetIncomeInput) => months.reduce((sum, m) => sum + netMonthlyIncome(i, m), 0) / 12;

  it('is the mean month of a steady card year, for any month on the card', () => {
    const i = input(oneSalary, oneJob, card, [], 12000);
    for (const m of ['2026-01', '2026-06', '2026-12']) expect(cardYearMeanNet(i, m)).toBeCloseTo(mean(i), 6);
    // June and December lift the mean above a normal month.
    expect(cardYearMeanNet(i, '2026-03')!).toBeGreaterThan(netMonthlyIncome(i, '2026-03'));
  });

  it('uses the month\'s own pay, so a raise earlier in the year does not pull it down', () => {
    const salaries: SalaryEntry[] = [...oneSalary, { id: 's2', jobId: 'j', effectiveDate: '2026-10', grossAnnual: 900000, changeType: 'raise' }];
    const steady = input([{ ...oneSalary[0], grossAnnual: 900000 }], oneJob, card);
    expect(cardYearMeanNet(input(salaries, oneJob, card), '2026-11')).toBeCloseTo(mean(steady), 6);
    expect(cardYearMeanNet(input(salaries, oneJob, card), '2026-05')).toBeCloseTo(cardYearMeanNet(input(oneSalary, oneJob, card), '2026-05')!, 6);
  });

  it('uses a full year at the pay after a job start, not the months before it', () => {
    const jobs: JobEntry[] = [{ ...oneJob[0], startDate: '2026-09' }];
    const salaries: SalaryEntry[] = [{ ...oneSalary[0], effectiveDate: '2026-09' }];
    expect(cardYearMeanNet(input(salaries, jobs, card), '2026-12')).toBeCloseTo(mean(input(oneSalary, oneJob, card)), 6);
  });

  it('leaves bonuses out', () => {
    const bonus: BonusEntry[] = [{ id: 'b', date: '2026-03-15', amount: 50000, includeInBudget: true } as BonusEntry];
    expect(cardYearMeanNet(input(oneSalary, oneJob, card, bonus), '2026-03')).toBeCloseTo(cardYearMeanNet(input(oneSalary, oneJob, card), '2026-03')!, 6);
  });

  it('is null off the card or with no salary that month', () => {
    expect(cardYearMeanNet(input(oneSalary, oneJob, card), '2025-06')).toBeNull();
    expect(cardYearMeanNet({ ...input(oneSalary, oneJob, card), taxCard: null }, '2026-06')).toBeNull();
    expect(cardYearMeanNet({ ...input(oneSalary, oneJob, card), region: 'generic' }, '2026-06')).toBeNull();
    const jobs: JobEntry[] = [{ ...oneJob[0], startDate: '2026-09' }];
    expect(cardYearMeanNet(input([{ ...oneSalary[0], effectiveDate: '2026-09' }], jobs, card), '2026-03')).toBeNull();
  });
});

describe('estimatedMonthIncome', () => {
  const netFor = (m: string) => (m.startsWith('2026-') ? 40000 + Number(m.slice(5, 7)) : 30000);
  const seasonal = { grossAnnual: 600000, feriepengesatsPct: 12, taxAnnual: 120000 };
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

describe('netMonthlyIncome with a planned dividend', () => {
  it('adds the dividend after tax in its month only', () => {
    const card: TaxCard = { kind: 'percent', pct: 38, year: 2026 };
    const i = input(oneSalary, oneJob, card);
    const withDividend = { ...i, dividends: { '2026-06': 250_000 } };
    expect(netMonthlyIncome(withDividend, '2026-06')).toBe(netMonthlyIncome(i, '2026-06') + 250_000);
    expect(netMonthlyIncome(withDividend, '2026-07')).toBe(netMonthlyIncome(i, '2026-07'));
    expect(recurringNetMonthlyIncome(withDividend, '2026-06')).toBe(netMonthlyIncome(i, '2026-06'));
    // Also without a salary: the static income plus the dividend.
    expect(netMonthlyIncome({ ...withDividend, salaries: [], income: 30_000 }, '2026-06')).toBe(280_000);
  });
});

describe('estimatedMonthIncome with a planned dividend', () => {
  it('shapes the month without the dividend, then adds it back', () => {
    const seasonal = { grossAnnual: 600_000, feriepengesatsPct: 12, taxAnnual: 120_000 };
    const flat = (_: string) => 40_000;
    const withDividend = (m: string) => 40_000 + (m === '2026-12' ? 250_000 : 0);
    const plain = estimatedMonthIncome(flat, undefined, 'no', seasonal);
    const est = estimatedMonthIncome(withDividend, undefined, 'no', seasonal, { '2026-12': 250_000 });
    expect(est('2026-12')).toBe(plain('2026-12') + 250_000);
    expect(est('2026-05')).toBe(plain('2026-05'));
  });
});

// A 750 000 kr salary through 2026, no skattekort, 12% holiday pay.
const salary750: SalaryEntry[] = [{ ...oneSalary[0], grossAnnual: 750_000 }];
const noCard = (over: Partial<NetIncomeInput> = {}): NetIncomeInput =>
  ({ ...input(salary750, oneJob, null as unknown as TaxCard), taxCard: null, ...over });
const surplus2026 = holidayPayYear(2026, jobGrossFor(salary750, oneJob), 12).surplus;

describe('budgetTax', () => {
  const i = noCard({ annualMortgageInterest: 100_000, bsuCredit: 2_750, ipsAnnualContribution: 10_000 });

  it('applies every deduction the budget uses', () => {
    const full = budgetTax(i, 750_000, 2026);
    expect(full.totalTax).toBeCloseTo(calcTaxByRegion(750_000, 'no', 0, 10_000, 100_000, 2_750, 2026).totalTax, 6);
    // The BSU credit and the rentefradrag each lower the tax.
    expect(calcTaxByRegion(750_000, 'no', 0, 10_000, 100_000, 0, 2026).netAnnual - full.netAnnual).toBeCloseTo(-2_750, 6);
    expect(calcTaxByRegion(750_000, 'no', 0, 10_000, 0, 2_750, 2026).netAnnual - full.netAnnual).toBeCloseTo(-22_000, 6);
  });

  it('gives the budget\'s net for a month (holiday pay above salary included)', () => {
    expect(Math.round(budgetTax(i, 750_000 + surplus2026, 2026).netAnnual / 12)).toBe(netMonthlyIncome(i, '2026-03'));
  });
});

describe('the December half trekk (seasonalShape)', () => {
  const months2026 = months;

  it('lifts December by half a month of the year\'s real tax', () => {
    const i = noCard();
    const shape = seasonalShape(i, 750_000, surplus2026, 2026)!;
    const est = estimatedMonthIncome((m) => netMonthlyIncome(i, m), null, 'no', shape);
    const flat = netMonthlyIncome(i, '2026-12');
    const realTax = calcNorwegianTax(750_000 + surplus2026, 0, 2026).totalTax;
    expect(est('2026-12') - flat).toBeCloseTo(realTax / 24, 6);
    // About 8 531 kr; backing the tax out of the flat net gave about 7 786.
    expect(Math.round(est('2026-12') - flat)).toBe(8_531);
  });

  it('is not shrunk by the holiday-pay surplus or grown by IPS in the flat net', () => {
    const i = noCard({ ipsAnnualContribution: 25_000 });
    const shape = seasonalShape(i, 750_000, surplus2026, 2026)!;
    expect(shape.taxAnnual).toBeCloseTo(calcNorwegianTax(750_000 + surplus2026, 25_000, 2026).totalTax, 6);
  });

  it('keeps the year\'s total: only the shape changes', () => {
    const i = noCard({ annualMortgageInterest: 60_000, bsuCredit: 2_750, ipsAnnualContribution: 25_000 });
    const est = estimatedMonthIncome((m) => netMonthlyIncome(i, m), null, 'no', seasonalShape(i, 750_000, surplus2026, 2026));
    const shaped = months2026.reduce((s, m) => s + est(m), 0);
    const flat = months2026.reduce((s, m) => s + netMonthlyIncome(i, m), 0);
    expect(shaped).toBeCloseTo(flat, 6);
  });

  it('is null outside Norway', () => {
    expect(seasonalShape(noCard({ region: 'generic' }), 750_000, 0, 2026)).toBeNull();
  });
});

describe('a commission in the budget', () => {
  const card: TaxCard = { kind: 'percent', pct: 38, year: 2026 };
  const commission: BonusEntry = { id: 'c', date: '2026-03-15', amount: 40000, type: 'commission', jobId: 'j', includeInBudget: true };

  it('adds its amount less the tax card\'s percent in its month', () => {
    const plain = input(oneSalary, oneJob, card);
    const paid = input(oneSalary, oneJob, card, [commission]);
    // 40 000 less 38 %.
    expect(netMonthlyIncome(paid, '2026-03') - netMonthlyIncome(plain, '2026-03')).toBeCloseTo(24800, 0);
    expect(netMonthlyIncome(paid, '2026-09')).toBe(netMonthlyIncome(plain, '2026-09'));
    expect(netMonthlyIncome(input(oneSalary, oneJob, card, [{ ...commission, includeInBudget: false }]), '2026-03')).toBe(netMonthlyIncome(plain, '2026-03'));
  });

  it('is left out of the income a projection multiplies by 12', () => {
    const plain = input(oneSalary, oneJob, card);
    const paid = input(oneSalary, oneJob, card, [commission]);
    expect(commissionInBudget(paid.bonuses, '2026-03')).toBe(true);
    expect(commissionInBudget(paid.bonuses, '2026-04')).toBe(false);
    expect(projectionNetMonthlyIncome(paid, '2026-03')).toBe(recurringNetMonthlyIncome(plain, '2026-03'));
    expect(recurringNetMonthlyIncome(paid, '2026-03')).toBeGreaterThan(recurringNetMonthlyIncome(plain, '2026-03'));
  });

  it('leaves an ordinary bonus as it was in the projection', () => {
    const i = input(oneSalary, oneJob, card, [{ ...commission, type: 'performance' }]);
    expect(projectionNetMonthlyIncome(i, '2026-03')).toBe(recurringNetMonthlyIncome(i, '2026-03'));
  });
});

describe('the card year mean and last year\'s commission', () => {
  const card: TaxCard = { kind: 'percent', pct: 38, year: 2026 };
  const paid = (date: string, jobId = 'j'): BonusEntry => ({ id: date, date, amount: 100000, type: 'commission', jobId });
  const mean = (bonuses: BonusEntry[], jobs = oneJob) => cardYearMeanNet(input(oneSalary, jobs, card, bonuses), '2026-10')!;

  it('holds the holiday pay on it, as the projection without a card does', () => {
    // 12 % of 100 000 less 38 %, over 12 months.
    expect(mean([paid('2025-05-15')]) - mean([])).toBeCloseTo((12000 * 0.62) / 12, 0);
    const noCard = (bonuses: BonusEntry[]) => projectionNetMonthlyIncome({ ...input(oneSalary, oneJob, card, bonuses), taxCard: null }, '2026-10');
    expect(noCard([paid('2025-05-15')])).toBeGreaterThan(noCard([]));
  });

  it('holds nothing for this year\'s commission, or for one from a job that ended before the year', () => {
    expect(mean([paid('2026-05-15')])).toBe(mean([]));
    const old: JobEntry = { id: 'old', startDate: '2024-01', endDate: '2025-06', employer: 'B', role: 'R', contractedHoursPerWeek: 37.5 };
    expect(mean([paid('2025-05-15', 'old')], [...oneJob, old])).toBe(mean([], [...oneJob, old]));
  });
});
