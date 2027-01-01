// Headless render smoke for the allocation panel's target select. A row set up
// as a homeowner to pay down the mortgage, with the housing mode then switched
// to first-buyer, had no matching <option>: the select showed "Bufferkonto" as
// if that were the target. It now keeps the mortgage option, marked invalid.
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HousingMode } from '../context/FinanceContext';
import type { SavingsAllocation } from '../lib/savingsAllocation';
import { translations } from '../i18n/translations';

const t = translations.nb;
const mortgageLabel = `${t.expenseDestination.mortgage} (${t.savingsAllocation.notCountedFirstBuyer})`;

const mockCtx = {
  t,
  lang: 'nb' as const,
  assets: { savingsAccounts: [] },
  debts: [],
  housingMode: 'first_buyer' as HousingMode,
  formatCurrencyShort: (n: number) => `${Math.round(n)} kr`,
  currentMonth: new Date(),
  savingsAllocations: [] as SavingsAllocation[],
  addSavingsAllocation: vi.fn(),
  updateSavingsAllocation: vi.fn(),
  removeSavingsAllocation: vi.fn(),
  fixedExpenses: [],
  setFixedExpenses: vi.fn(),
  savings: [],
  setSavings: vi.fn(),
  viewSavings: [],
  viewFixedExpenses: [],
  automationEnabled: true,
  effectiveIncome: 50_000,
  monthlyIncomes: {},
  derivedNetMonthlyFor: () => 50_000,
  savingsTargetPercent: 20,
};

vi.mock('../context/FinanceContext', () => ({
  useFinance: () => mockCtx,
}));

const { SavingsAllocationPanel } = await import('./SavingsAllocationPanel');

const MORTGAGE_ROW: SavingsAllocation = { id: 'r-1', percent: 100, destinationKind: 'mortgage' };

const render = (housingMode: HousingMode, rows: SavingsAllocation[]) => {
  mockCtx.housingMode = housingMode;
  mockCtx.savingsAllocations = rows;
  return renderToStaticMarkup(<SavingsAllocationPanel />);
};

const selectedValue = (html: string) => html.match(/<option[^>]*value="([^"]*)"[^>]*selected=""/)?.[1];

describe('SavingsAllocationPanel — mortgage target in first-buyer mode', () => {
  it('keeps a mortgage row on the mortgage, not the first option', () => {
    const html = render('first_buyer', [MORTGAGE_ROW]);
    expect(selectedValue(html)).toBe('mortgage');
  });

  it('marks that option invalid and the select in the negative colour', () => {
    const html = render('first_buyer', [MORTGAGE_ROW]);
    expect(html).toMatch(/<option[^>]*value="mortgage"[^>]*disabled=""/);
    expect(html).toContain(mortgageLabel);
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('color:var(--negative)');
  });

  it('does not offer to create a transfer for that row', () => {
    const html = render('first_buyer', [MORTGAGE_ROW]);
    expect(html).not.toContain(t.savingsAllocation.create.replace('{count}', '1'));
  });

  it('shows 0 kr for that row', () => {
    const html = render('first_buyer', [{ ...MORTGAGE_ROW, percent: 50 }]);
    expect(html.match(/<span class="ml-auto[^>]*>([^<]*)<\/span>/)?.[1]).toBe('0 kr');
    expect(html).not.toContain('5000 kr');
  });

  it('lists no mortgage option in first-buyer mode without a mortgage row', () => {
    const html = render('first_buyer', [{ id: 'r-1', percent: 100, destinationKind: 'portfolio' }]);
    expect(html).not.toContain('value="mortgage"');
  });

  it('lists the mortgage as an ordinary target for a homeowner', () => {
    const html = render('homeowner', [MORTGAGE_ROW]);
    expect(selectedValue(html)).toBe('mortgage');
    expect(html).not.toContain(mortgageLabel);
    expect(html).not.toContain('aria-invalid');
  });
});

describe('SavingsAllocationPanel — a savings account or debt that is gone', () => {
  const amounts = (html: string) => [...html.matchAll(/<span class="ml-auto[^>]*>([^<]*)<\/span>/g)].map(m => m[1]);

  it('keeps a row on its deleted savings account, disabled and red, not the buffer account', () => {
    const html = render('homeowner', [{ id: 'r-1', percent: 100, destinationKind: 'savingsAccount', savingsAccountId: 'gone' }]);
    expect(selectedValue(html)).toBe('savingsAccount:gone');
    expect(html).toMatch(/<option[^>]*value="savingsAccount:gone"[^>]*disabled=""[^>]*>Målet finnes ikke lenger</);
    expect(html).toContain('aria-invalid="true"');
  });

  it('keeps a row on its deleted debt, disabled, with the select marked invalid', () => {
    const html = render('homeowner', [{ id: 'r-1', percent: 100, destinationKind: 'debt', debtId: 'gone' }]);
    expect(selectedValue(html)).toBe('debt:gone');
    expect(html).toMatch(/<option[^>]*value="debt:gone"[^>]*disabled=""/);
    expect(html).toMatch(/<select[^>]*aria-invalid="true"/);
  });

  it('sizes that row at 0 kr, says it is not counted, and gives its share to the others', () => {
    const html = render('homeowner', [
      { id: 'r-1', percent: 50, destinationKind: 'debt', debtId: 'gone' },
      { id: 'r-2', percent: 50, mode: 'rest', destinationKind: 'portfolio' },
    ]);
    // Target: 50 000 × 20 % = 10 000, all of it on the rest row.
    expect(amounts(html)).toEqual(['0 kr', '10000 kr']);
    expect(html).toContain(t.savingsAllocation.notCountedMissing);
  });

  it('lists the missing option only in the select of the row that points there', () => {
    const html = render('homeowner', [
      { id: 'r-1', percent: 50, destinationKind: 'debt', debtId: 'gone' },
      { id: 'r-2', percent: 50, destinationKind: 'portfolio' },
    ]);
    expect(html.match(/value="debt:gone"/g)).toHaveLength(1);
  });

  it('keeps the valid options in the normal text colour inside a red select', () => {
    const html = render('homeowner', [{ id: 'r-1', percent: 100, destinationKind: 'debt', debtId: 'gone' }]);
    expect(html).toMatch(/<option value="portfolio" style="color:var\(--text-1\)"/);
    expect(html).not.toMatch(/<option[^>]*value="debt:gone"[^>]*style=/);
  });
});
