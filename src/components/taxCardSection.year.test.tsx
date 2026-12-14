// The skattekort note names the year of the withholding tables the card is
// computed with: a 2027 card uses the 2027 tables, so the note says 2027.
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { translations } from '../i18n/translations';
import type { JobEntry, SalaryEntry } from '../context/FinanceContext';

const jobs: JobEntry[] = [{ id: 'j', startDate: '2020-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 }];
const salaries: SalaryEntry[] = [{ id: 's', jobId: 'j', effectiveDate: '2020-01', grossAnnual: 750_000, changeType: 'initial' }];

const mockCtx = {
  t: translations.nb, lang: 'nb', formatCurrency: (n: number) => `kr ${Math.round(n)}`,
  taxCard: { kind: 'table', table: '8000', year: 2027 }, setTaxCard: () => {},
  salaries, jobs, bonuses: [], overtime: [], holidayPayFor: () => null, payslips: {},
};
vi.mock('../context/FinanceContext', () => ({ useFinance: () => mockCtx }));

afterEach(() => { vi.useRealTimers(); });

// The component reads the date at render, not at import, so the slow import of
// its graph happens here, under the hook's own timeout rather than the test's.
let TaxCardSection: typeof import('./TaxCardSection').TaxCardSection;
beforeAll(async () => { ({ TaxCardSection } = await import('./TaxCardSection')); }, 30_000);

describe('TaxCardSection note', () => {
  it('names the 2027 withholding tables for a 2027 card', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-15T12:00:00'));
    const html = renderToStaticMarkup(<TaxCardSection />);
    expect(html).toContain('trekktabeller for 2027');
  });
});
