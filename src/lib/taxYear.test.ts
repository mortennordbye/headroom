// The tax year follows the clock and the month being computed, across New Year.
// Each test sets the clock, then imports the tax modules fresh, so a value
// fixed when a module loads shows up here as it does in a tab or an MCP server
// that runs over 1 January.
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { JobEntry, SalaryEntry } from '../context/FinanceContext';
import type { TaxCard } from './forskuddstrekk';

const job: JobEntry[] = [{ id: 'j', startDate: '2020-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 }];
const salary: SalaryEntry[] = [{ id: 's', jobId: 'j', effectiveDate: '2020-01', grossAnnual: 750_000, changeType: 'initial' }];

async function load(now: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  vi.resetModules();
  return {
    tax: await import('./norwegianTax'),
    restskatt: await import('./restskatt'),
    cardYear: await import('./taxCardYear'),
    feriepenger: await import('./feriepenger'),
    salary: await import('./salary'),
    netIncome: await import('./netIncome'),
    trekk: await import('./forskuddstrekk'),
  };
}

afterEach(() => { vi.useRealTimers(); });

// Hand-computed from regjeringen.no "Skattesatser 2027" at 750 000 kr wage:
// minstefradrag min(345 000, 99 550) = 99 550; (750 000 − 99 550 − 121 155) × 22 % = 116 444.90;
// trinnskatt (331 050 − 235 150) × 1.7 % + (750 000 − 331 050) × 4 % = 18 388.30;
// trygdeavgift 750 000 × 7.5 % = 56 250. Total 191 083.20.
const TAX_2027_AT_750K = 191_083.2;
// The same with the 2026 figures: 118 747.20 + trinnskatt 21 255.55 (750 000 kr is
// above the 725 050 kr trinn 3 threshold) + 57 000 = 197 002.75.
const TAX_2026_AT_750K = 197_002.75;

describe('2027 tax figures', () => {
  it('taxes a 2027 wage with the 2027 figures', async () => {
    const { tax } = await load('2026-12-12T12:00:00');
    expect(tax.calcNorwegianTax(750_000, 0, 2027).totalTax).toBeCloseTo(TAX_2027_AT_750K, 2);
    expect(tax.calcNorwegianTax(750_000, 0, 2026).totalTax).toBeCloseTo(TAX_2026_AT_750K, 2);
  });

  it('matches the wage figures in Skatteetaten’s 2027 withholding tables', async () => {
    const { tax, trekk } = await load('2026-12-12T12:00:00');
    const P = tax.TAX_PARAMS[2027];
    const T = trekk.TREKK_PARAMS[2027];
    expect(P.personfradrag).toBe(T.personfradrag);
    expect(P.trinnskatt.slice(1).map((b) => [b.from, Math.round(b.rate * 1000) / 10])).toEqual(T.trinn.map((b) => [b.from, b.ratePct]));
    expect(P.trygdeavgiftRate * 100).toBeCloseTo(T.trygdeHighPct, 10);
    expect(P.trygdeavgiftLowerLimit).toBe(T.trygdeFree);
    // The table's own minstefradrag is adjusted; the seamen's one is the statutory 46 % and cap.
    expect(P.minstefradragMax).toBe(T.sjoMinstefradragMax);
    expect(P.minstefradragRate * 100).toBe(T.sjoMinstefradragPct);
    expect(P.skattAlminneligRate * 100).toBe(T.fellesPct);
  });

  it('has the 2027 pension and wealth tax figures', async () => {
    const { tax } = await load('2026-12-12T12:00:00');
    expect(tax.PENSION_TAX_PARAMS[2027]).toMatchObject({
      minstefradragMax: 77_950, skattefradragMax: 40_750, skattefradragT1From: 306_250, skattefradragT2From: 457_550,
    });
    expect(tax.calcWealthTax({ primaryHomeValue: 0, shares: 0, otherAssets: 3_000_000, debt: 0 }, 2027).tax)
      .toBeCloseTo((3_000_000 - 1_990_000) * 0.01, 2);
  });
});

describe('restskatt warning on a 2027 skattekort', () => {
  // A 2027 table card at 750 000 kr: the card withholds on the 2027 tables, so
  // the expected tax must be the 2027 tax too, or the gap is a false warning.
  async function estimate(now: string, passYear: boolean) {
    const m = await load(now);
    const card: TaxCard = { kind: 'table', table: '8000', year: 2027 };
    const holiday = m.feriepenger.holidayPayYear(2027, m.salary.jobGrossFor(salary, job), 12);
    const cardMonths = m.cardYear.taxCardYearMonths({ card, salaries: salary, jobs: job, bonuses: [], overtime: [], holiday });
    const taxFor = (g: number) => (passYear
      ? m.tax.calcTaxByRegion(g, 'no', 0, 0, 0, 0, 2027)
      : m.tax.calcTaxByRegion(g, 'no', 0, 0, 0, 0)).totalTax;
    return m.restskatt.restskattEstimate({}, 2027, taxFor, cardMonths)!;
  }

  it('is on track in January 2027', async () => {
    expect((await estimate('2027-01-15T12:00:00', false)).status).toBe('onTrack');
    expect((await estimate('2027-01-15T12:00:00', true)).status).toBe('onTrack');
  });
});

describe('a month is taxed with its own year', () => {
  it('keeps a 2026 month on the 2026 figures and a 2027 month on the 2027 figures', async () => {
    const m = await load('2027-01-15T12:00:00');
    const i = {
      salaries: salary, jobs: job, income: 0, region: 'no' as const, customTaxRatePct: 0, ipsAnnualContribution: 0,
      annualMortgageInterest: 0, bsuCredit: 0, bonuses: [], overtime: [], taxCard: null, feriepengesatsPct: 12,
    };
    const netFor = (month: string) => {
      const surplus = m.feriepenger.holidayPayYear(Number(month.slice(0, 4)), m.salary.jobGrossFor(salary, job), 12).surplus;
      return Math.round(m.tax.calcNorwegianTax(750_000 + surplus, 0, Number(month.slice(0, 4))).netAnnual / 12);
    };
    expect(m.netIncome.recurringNetMonthlyIncome(i, '2026-05')).toBe(netFor('2026-05'));
    expect(m.netIncome.recurringNetMonthlyIncome(i, '2027-05')).toBe(netFor('2027-05'));
    expect(netFor('2027-05')).not.toBe(netFor('2026-05'));
  });
});

describe('the tax year follows the clock after the module loads', () => {
  it('moves to 2027 at New Year without a reload', async () => {
    const { tax } = await load('2026-12-31T23:00:00');
    expect(tax.calcNorwegianTax(750_000).totalTax).toBeCloseTo(TAX_2026_AT_750K, 2);
    vi.setSystemTime(new Date('2027-01-01T01:00:00'));
    expect(tax.taxYearNow()).toBe(2027);
    expect(tax.calcNorwegianTax(750_000).totalTax).toBeCloseTo(TAX_2027_AT_750K, 2);
    expect(tax.calcTaxByRegion(750_000, 'no', 0).totalTax).toBeCloseTo(TAX_2027_AT_750K, 2);
    expect(tax.wealthTaxParams().bunnfradrag).toBe(1_990_000);
  });
});

describe('a year without its own figures', () => {
  it('uses the newest year at or before it', async () => {
    const { tax } = await load('2026-12-12T12:00:00');
    const wealth = { primaryHomeValue: 0, shares: 0, otherAssets: 3_000_000, debt: 0 };
    expect(tax.calcWealthTax(wealth, 2030).bunnfradrag).toBe(tax.WEALTH_TAX_PARAMS[2027].bunnfradrag);
    expect(tax.calcNorwegianTax(750_000, 0, 2030).totalTax).toBeCloseTo(TAX_2027_AT_750K, 2);
    expect(tax.calcPensionIncomeTax(400_000, 2030).totalTax).toBeCloseTo(tax.calcPensionIncomeTax(400_000, 2027).totalTax, 6);
  });

  it('uses the oldest year before the first one', async () => {
    const { tax } = await load('2026-12-12T12:00:00');
    const wealth = { primaryHomeValue: 0, shares: 0, otherAssets: 3_000_000, debt: 0 };
    expect(tax.calcWealthTax(wealth, 2024).bunnfradrag).toBe(tax.WEALTH_TAX_PARAMS[2025].bunnfradrag);
    expect(tax.calcNorwegianTax(750_000, 0, 2024).totalTax).toBeCloseTo(tax.calcNorwegianTax(750_000, 0, 2025).totalTax, 6);
  });

  it('loads with a clock before the first year', async () => {
    const { tax } = await load('2024-06-01T12:00:00');
    expect(tax.taxYearNow()).toBe(2025);
    expect(tax.calcNorwegianTax(750_000).totalTax).toBeCloseTo(tax.calcNorwegianTax(750_000, 0, 2025).totalTax, 6);
  });
});
