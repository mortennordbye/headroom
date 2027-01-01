// @vitest-environment happy-dom
// The category budget editor: "1 500" used to parse as NaN and delete the
// budget, and the uncontrolled field never showed a change made elsewhere
// (undo, import, MCP). Text that is not a number now goes back to the stored
// budget; only an emptied field removes it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const ctx = {
  t,
  lang: 'nb' as const,
  currentMonth: new Date(),
  visibleBudgetTransactions: [],
  categoryBudgets: { groceries: 4_000 } as Record<string, number>,
  setCategoryBudget: vi.fn(),
  formatCurrencyShort: (n: number) => `${Math.round(n)} kr`,
  reconciliation: { envelopedCategories: new Set<string>() },
};

vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));

const { CategoryBudgets } = await import('./CategoryBudgets');

let host: HTMLDivElement;
let root: Root;
const render = () => act(() => root.render(<CategoryBudgets />));
const groceries = () => {
  const l = [...host.querySelectorAll('label')].find(el => el.textContent?.includes(t.categoryLabels.groceries));
  if (!l) throw new Error('no groceries row');
  return l.querySelector('input') as HTMLInputElement;
};
const type = (value: string) => act(() => {
  groceries().focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(groceries(), value);
  groceries().dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = () => act(() => { groceries().focus(); groceries().blur(); });

beforeEach(() => {
  ctx.categoryBudgets = { groceries: 4_000 };
  ctx.setCategoryBudget.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  render();
  const edit = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(t.setBudgets))!;
  act(() => { edit.click(); });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('CategoryBudgets editor', () => {
  it('saves "1 500" as 1500 instead of deleting the budget', () => {
    type('1 500');
    blur();
    expect(ctx.setCategoryBudget).toHaveBeenCalledWith('groceries', 1_500);
  });

  it('puts the budget back on text that is not a number', () => {
    type('abc');
    blur();
    expect(ctx.setCategoryBudget).not.toHaveBeenCalled();
    expect(groceries().value).toBe('4000');
  });

  it('removes the budget only when the field is emptied', () => {
    type('');
    blur();
    expect(ctx.setCategoryBudget).toHaveBeenCalledWith('groceries', null);
  });

  it('does not save on a blur that changed nothing', () => {
    blur();
    expect(ctx.setCategoryBudget).not.toHaveBeenCalled();
  });

  it('does not write the old budget back over a change that arrived while the field had focus', () => {
    act(() => { groceries().focus(); });
    ctx.categoryBudgets = { groceries: 5_000 };
    render();
    expect(groceries().value).toBe('5000');
    blur();
    expect(ctx.setCategoryBudget).not.toHaveBeenCalled();
  });

  it('saves a typed budget when Done closes the editor before a blur', () => {
    type('4500');
    const done = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(t.done))!;
    act(() => { done.click(); });
    expect(ctx.setCategoryBudget).toHaveBeenCalledWith('groceries', 4_500);
  });

  it('shows a budget changed elsewhere', () => {
    ctx.categoryBudgets = { groceries: 5_000 };
    render();
    expect(groceries().value).toBe('5000');
  });
});
