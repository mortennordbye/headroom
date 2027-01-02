// @vitest-environment happy-dom
// The calculator's gross salary field used to save on every keystroke, with 0
// for an emptied or unreadable field, which also switched the salary from auto
// to manual. It now saves on blur, and only a changed, readable salary.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DEFAULT_BILLING_CONFIG, DEFAULT_EMPLOYER_COST_CONFIG } from '../lib/employerCost';
import { DEFAULT_COMPANY_MODEL } from '../lib/company/companyCost';
import { DEFAULT_PENSION } from '../lib/appDefaults';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ctx = {
  t: translations.nb,
  lang: 'nb' as 'nb' | 'en',
  region: 'no' as const,
  formatCurrency: (n: number) => `${Math.round(n)} kr`,
  formatCurrencyShort: (n: number) => `${Math.round(n)} kr`,
  salaries: [],
  jobs: [],
  pension: DEFAULT_PENSION,
  employerCostConfig: DEFAULT_EMPLOYER_COST_CONFIG,
  updateEmployerCostConfig: vi.fn(),
  billingConfig: { ...DEFAULT_BILLING_CONFIG, solveFor: 'rate' as const },
  updateBillingConfig: vi.fn(),
  restoreEmployerCostDefaults: vi.fn(),
  employerSalaryOverride: null as number | null,
  setEmployerSalaryOverride: vi.fn(),
  companyModel: DEFAULT_COMPANY_MODEL,
  setCompanyModel: vi.fn(),
  touched: {},
};

vi.mock('../context/FinanceContext', () => ({
  useFinance: () => ctx,
  calcActiveGrossAnnual: () => 600_000,
}));

const { default: EmployerCostPage } = await import('./EmployerCostPage');

let host: HTMLDivElement;
let root: Root;
const gross = () => document.getElementById('calc-gross') as HTMLInputElement;
const type = (value: string) => act(() => {
  gross().focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(gross(), value);
  gross().dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = () => act(() => { gross().focus(); gross().blur(); });

beforeEach(() => {
  ctx.lang = 'nb';
  ctx.employerSalaryOverride = null;
  ctx.setEmployerSalaryOverride.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<EmployerCostPage />));
});
const rerender = () => act(() => root.render(<EmployerCostPage />));

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('EmployerCostPage: gross salary field', () => {
  it('does not save 0 for an emptied field, and keeps auto mode', () => {
    type('');
    blur();
    expect(ctx.setEmployerSalaryOverride).not.toHaveBeenCalled();
    expect(gross().value).toBe('600000');
  });

  it('does not save on a blur that changed nothing', () => {
    blur();
    expect(ctx.setEmployerSalaryOverride).not.toHaveBeenCalled();
  });

  it('saves nothing while typing, then the salary on blur', () => {
    type('7');
    type('700 000');
    expect(ctx.setEmployerSalaryOverride).not.toHaveBeenCalled();
    blur();
    expect(ctx.setEmployerSalaryOverride).toHaveBeenCalledWith(700_000);
  });

  it('reads "700,000" as 700000 when the app is in English', () => {
    ctx.lang = 'en';
    rerender();
    type('700,000');
    blur();
    expect(ctx.setEmployerSalaryOverride).toHaveBeenCalledWith(700_000);
  });
});
