// @vitest-environment happy-dom
// A tab open over New Year: the company model's tax year moves to 2027 on the
// next render, though nothing else changed (the memo has the year in its deps).
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { translations } from '../i18n/translations';
import { DEFAULT_BILLING_CONFIG, DEFAULT_EMPLOYER_COST_CONFIG } from '../lib/employerCost';
import { DEFAULT_COMPANY_MODEL } from '../lib/company/companyCost';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const seen: number[] = [];
vi.mock('../components/company/CompanyModelPanel', () => ({
  CompanyModelPanel: ({ ctx }: { ctx: { year: number } }) => { seen.push(ctx.year); return null; },
}));

const noop = () => {};
const mockCtx = {
  t: translations.nb, lang: 'nb', region: 'no', formatCurrency: (n: number) => `kr ${Math.round(n)}`, formatCurrencyShort: (n: number) => `kr ${Math.round(n)}`,
  salaries: [], jobs: [], pension: { otpEmployerPct: 5 },
  employerCostConfig: DEFAULT_EMPLOYER_COST_CONFIG, updateEmployerCostConfig: noop,
  billingConfig: DEFAULT_BILLING_CONFIG, updateBillingConfig: noop, restoreEmployerCostDefaults: noop,
  employerSalaryOverride: 700_000, setEmployerSalaryOverride: noop,
  companyModel: { ...DEFAULT_COMPANY_MODEL, mode: 'advanced' }, setCompanyModel: noop, touched: {},
};
vi.mock('../context/FinanceContext', () => ({ useFinance: () => mockCtx, calcActiveGrossAnnual: () => 0 }));

afterEach(() => { vi.useRealTimers(); });

// The page reads the date at render, not at import, so the slow import of its
// graph happens here, under the hook's own timeout rather than the test's.
let EmployerCostPage: typeof import('./EmployerCostPage').default;
beforeAll(async () => { ({ default: EmployerCostPage } = await import('./EmployerCostPage')); }, 30_000);

describe('EmployerCostPage tax year', () => {
  it('moves the company model to 2027 at New Year without other changes', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T23:00:00'));
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<EmployerCostPage />));
    expect(seen.at(-1)).toBe(2026);
    vi.setSystemTime(new Date('2027-01-01T01:00:00'));
    act(() => root.render(<EmployerCostPage />));
    expect(seen.at(-1)).toBe(2027);
    act(() => root.unmount());
  });
});
