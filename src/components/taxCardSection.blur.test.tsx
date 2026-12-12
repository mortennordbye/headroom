// @vitest-environment happy-dom
// Last year's tax card: a plain focus and blur of the field must not save it
// again with this year, which would hide the "enter this year's tax card"
// warning without the user entering anything. Typing the number, or Enter,
// still keeps it for this year.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TaxCard } from '../lib/forskuddstrekk';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sp = translations.nb.salaryPage;
const year = new Date().getFullYear();
const LAST_YEAR: TaxCard = { kind: 'table', table: '8130', year: year - 1 };

const ctx = {
  t: translations.nb,
  lang: 'nb' as 'nb' | 'en',
  formatCurrency: (n: number) => `${Math.round(n)} kr`,
  taxCard: LAST_YEAR as TaxCard | null,
  setTaxCard: vi.fn(),
  salaries: [],
  jobs: [],
  bonuses: [],
  overtime: [],
  holidayPayFor: () => 0,
  payslips: {},
};

vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));

const { TaxCardSection } = await import('./TaxCardSection');

let host: HTMLDivElement;
let root: Root;
const field = () => {
  const l = [...host.querySelectorAll('label')].find(el => el.textContent?.trim() === sp.taxCardTableLabel);
  if (!l) throw new Error('no table field');
  return document.getElementById(l.htmlFor) as HTMLInputElement;
};
const type = (value: string) => act(() => {
  field().focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
  field().dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = () => act(() => { field().focus(); field().blur(); });
const staleText = sp.taxCardStale.replace('{year}', String(year - 1));

beforeEach(() => {
  ctx.lang = 'nb';
  ctx.taxCard = LAST_YEAR;
  ctx.setTaxCard.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<TaxCardSection />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('TaxCardSection: last year\'s card', () => {
  it('does not save it with this year on a plain focus and blur', () => {
    expect(host.textContent).toContain(staleText);
    blur();
    expect(ctx.setTaxCard).not.toHaveBeenCalled();
  });

  it('keeps it for this year when the user types the same number', () => {
    type('813');
    type('8130');
    blur();
    expect(ctx.setTaxCard).toHaveBeenCalledWith({ kind: 'table', table: '8130', period: 'month', year });
  });

  // Every way the draft comes back without typing must forget the typing
  // before it, or a later plain blur saves the card with this year.
  const pick = (label: string) => act(() => {
    const b = [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === label);
    if (!b) throw new Error(`no button "${label}"`);
    b.click();
  });

  it('does not save it after the field was emptied and the mode switched away and back', () => {
    type('');
    blur();
    pick(sp.taxCardPercent);
    pick(sp.taxCardTable);
    expect(field().value).toBe('8130');
    blur();
    expect(ctx.setTaxCard).not.toHaveBeenCalled();
  });

  it('does not save it after typing, then switching the mode away and back', () => {
    type('8131');
    pick(sp.taxCardPercent);
    pick(sp.taxCardTable);
    blur();
    expect(ctx.setTaxCard).not.toHaveBeenCalled();
  });

  it('follows a card changed elsewhere while the field has focus, and a blur then saves nothing', () => {
    act(() => { field().focus(); });
    ctx.taxCard = { kind: 'table', table: '8100', year: year - 1 };
    act(() => root.render(<TaxCardSection />));
    expect(field().value).toBe('8100');
    blur();
    expect(ctx.setTaxCard).not.toHaveBeenCalled();
  });

  it('does not save it after typing, then the card changing elsewhere', () => {
    type('8131');
    ctx.taxCard = { kind: 'table', table: '8100', year: year - 1 };
    act(() => root.render(<TaxCardSection />));
    expect(field().value).toBe('8100');
    blur();
    expect(ctx.setTaxCard).not.toHaveBeenCalled();
  });

  it('keeps it for this year on Enter', () => {
    act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(ctx.setTaxCard).toHaveBeenCalledWith({ kind: 'table', table: '8130', period: 'month', year });
  });

  it('reads a percent card in the UI language', () => {
    const pctField = () => {
      const l = [...host.querySelectorAll('label')].find(el => el.textContent?.trim() === sp.taxCardPercentLabel);
      return document.getElementById(l!.htmlFor) as HTMLInputElement;
    };
    const typePct = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(pctField(), value);
      pctField().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const enter = () => act(() => { pctField().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const pick = (label: string) => act(() => {
      [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === label)!.click();
    });
    pick(sp.taxCardPercent);
    typePct('30,5');
    enter();
    expect(ctx.setTaxCard).toHaveBeenLastCalledWith({ kind: 'percent', pct: 30.5, year });
    ctx.lang = 'en';
    act(() => root.render(<TaxCardSection />));
    pick(sp.taxCardPercent);
    typePct('31.5');
    enter();
    expect(ctx.setTaxCard).toHaveBeenLastCalledWith({ kind: 'percent', pct: 31.5, year });
    const calls = ctx.setTaxCard.mock.calls.length;
    typePct('31,5');
    enter();
    expect(ctx.setTaxCard).toHaveBeenCalledTimes(calls);
    expect(host.textContent).toContain(sp.taxCardInvalidPercent);
  });
});
