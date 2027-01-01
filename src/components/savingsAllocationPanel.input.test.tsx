// @vitest-environment happy-dom
// The allocation panel's % and kr fields used to save `Number(value) || 0` on
// every keystroke: "2," saved 0, "2." lost the dot, and an emptied field saved
// 0. They now keep a draft and save the parsed value on blur.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { HousingMode, Saving } from '../context/FinanceContext';
import type { SavingsAllocation } from '../lib/savingsAllocation';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const sa = t.savingsAllocation;
const LIVE: Saving = { id: 's-1', name: 'Fond', amount: 2_000, mode: 'amount', destinationKind: 'portfolio' };

const ctx = {
  t,
  lang: 'nb' as const,
  assets: { savingsAccounts: [] },
  debts: [],
  housingMode: 'homeowner' as HousingMode,
  formatCurrencyShort: (n: number) => `${Math.round(n)} kr`,
  currentMonth: new Date(),
  savingsAllocations: [{ id: 'r-1', percent: 40, destinationKind: 'bufferAccount' }] as SavingsAllocation[],
  addSavingsAllocation: vi.fn(),
  updateSavingsAllocation: vi.fn(),
  removeSavingsAllocation: vi.fn(),
  fixedExpenses: [],
  setFixedExpenses: vi.fn(),
  savings: [LIVE],
  setSavings: vi.fn(),
  viewSavings: [LIVE],
  viewFixedExpenses: [],
  automationEnabled: true,
  effectiveIncome: 50_000,
  monthlyIncomes: {},
  derivedNetMonthlyFor: () => 50_000,
  savingsTargetPercent: 20,
};

vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));

const { SavingsAllocationPanel } = await import('./SavingsAllocationPanel');
const { ModalShell } = await import('./ui/ModalShell');

// As on the Budget page: the panel inside a modal that Escape closes.
function InModal() {
  const [open, setOpen] = useState(true);
  return open ? (
    <ModalShell title="Sparing" onClose={() => setOpen(false)} closeLabel="Lukk" panelClassName="">
      <SavingsAllocationPanel bare />
    </ModalShell>
  ) : null;
}

let host: HTMLDivElement;
let root: Root;
const fields = (label: string) => [...host.querySelectorAll(`input[aria-label="${label}"]`)] as HTMLInputElement[];
const type = (el: HTMLInputElement, value: string) => act(() => {
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = (el: HTMLInputElement) => act(() => { el.focus(); el.blur(); });

beforeEach(() => {
  ctx.savingsAllocations = [{ id: 'r-1', percent: 40, destinationKind: 'bufferAccount' }];
  ctx.savings = [LIVE];
  ctx.viewSavings = [LIVE];
  ctx.updateSavingsAllocation.mockReset();
  ctx.setSavings.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<SavingsAllocationPanel />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('SavingsAllocationPanel: number fields', () => {
  it('keeps "2," and "2." while typing and saves 2.5 on blur', () => {
    const [pct] = fields(sa.percentLabel);
    type(pct, '2,');
    expect(pct.value).toBe('2,');
    type(pct, '2.');
    expect(pct.value).toBe('2.');
    type(pct, '2,5');
    expect(ctx.updateSavingsAllocation).not.toHaveBeenCalled();
    blur(pct);
    expect(ctx.updateSavingsAllocation).toHaveBeenCalledWith('r-1', { percent: 2.5 });
  });

  it('puts the stored value back on an emptied plan field instead of saving 0', () => {
    const [pct] = fields(sa.percentLabel);
    type(pct, '');
    blur(pct);
    expect(ctx.updateSavingsAllocation).not.toHaveBeenCalled();
    expect(pct.value).toBe('40');
  });

  it('puts a running saving\'s amount back on an emptied field, and reads "2 500"', () => {
    const [kr] = fields(sa.amountLabel);
    type(kr, '');
    blur(kr);
    expect(ctx.setSavings).not.toHaveBeenCalled();
    expect(kr.value).toBe('2000');
    type(kr, '2 500');
    blur(kr);
    expect(ctx.setSavings).toHaveBeenCalledWith([{ ...LIVE, amount: 2_500 }]);
  });

  // The fields show this month's resolved figure but edit the stored one, so
  // typing the shown figure must make it the stored one.
  it('saves a running saving\'s shown amount when it differs from the stored one', () => {
    ctx.viewSavings = [{ ...LIVE, amount: 1_500 }];
    act(() => root.render(<SavingsAllocationPanel />));
    const [kr] = fields(sa.amountLabel);
    expect(kr.value).toBe('1500');
    type(kr, '150');
    type(kr, '1500');
    blur(kr);
    expect(ctx.setSavings).toHaveBeenCalledWith([{ ...LIVE, amount: 1_500 }]);
  });

  it('saves a plan row\'s shown amount when it differs from the stored one', () => {
    // The plan sizes a kr row in whole kroner.
    ctx.savingsAllocations = [{ id: 'r-2', percent: 0, mode: 'amount', amount: 1_500.4, destinationKind: 'bufferAccount' }];
    act(() => root.render(<SavingsAllocationPanel />));
    const kr = fields(sa.amountLabel).find(el => el.value !== '2000')!;
    expect(kr.value).toBe('1500');
    type(kr, '150');
    type(kr, '1500');
    blur(kr);
    expect(ctx.updateSavingsAllocation).toHaveBeenCalledWith('r-2', { amount: 1_500 });
  });

  // Escape unmounts the panel with the field focused and fires no blur. The
  // fields used to save on every keystroke, so a typed value must not be lost.
  it('saves a typed % when Escape closes the modal before a blur', () => {
    act(() => root.render(<InModal />));
    const pct = document.querySelector(`input[aria-label="${sa.percentLabel}"]`) as HTMLInputElement;
    type(pct, '2');
    type(pct, '25');
    act(() => { pct.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.querySelector(`input[aria-label="${sa.percentLabel}"]`)).toBeNull();
    expect(ctx.updateSavingsAllocation).toHaveBeenCalledWith('r-1', { percent: 25 });
  });

  it('drops an unreadable draft when Escape closes the modal', () => {
    act(() => root.render(<InModal />));
    const pct = document.querySelector(`input[aria-label="${sa.percentLabel}"]`) as HTMLInputElement;
    type(pct, 'abc');
    act(() => { pct.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(ctx.updateSavingsAllocation).not.toHaveBeenCalled();
  });

  // A field that unmounts with a typed figure saves it. When the row went away
  // because another client or MCP deleted it, that save must not bring it back.
  it('does not bring back a saving deleted elsewhere while its field had a typed figure', () => {
    const [kr] = fields(sa.amountLabel);
    type(kr, '2500');
    ctx.savings = [];
    ctx.viewSavings = [];
    act(() => root.render(<SavingsAllocationPanel />));
    expect(fields(sa.amountLabel)).toHaveLength(0);
    expect(ctx.setSavings).not.toHaveBeenCalled();
  });

  // The kr and % fields sit at the same place in the row. A mode change must
  // not carry a kr draft over into the % field.
  it('does not undo a mode changed elsewhere while its field had a typed figure', () => {
    const [kr] = fields(sa.amountLabel);
    type(kr, '2500');
    const asPercent: Saving = { ...LIVE, mode: 'percent', percent: 10 };
    ctx.savings = [asPercent];
    ctx.viewSavings = [asPercent];
    act(() => root.render(<SavingsAllocationPanel />));
    act(() => root.render(<></>));
    for (const call of ctx.setSavings.mock.calls) {
      expect(call[0]).toEqual([asPercent]);
    }
  });

  it('does not save a plan row\'s typed kr figure as % when the mode changes', () => {
    ctx.savingsAllocations = [{ id: 'r-2', percent: 0, mode: 'amount', amount: 1_000, destinationKind: 'bufferAccount' }];
    act(() => root.render(<SavingsAllocationPanel />));
    const kr = fields(sa.amountLabel).find(el => el.value === '1000')!;
    type(kr, '1500');
    ctx.savingsAllocations = [{ id: 'r-2', percent: 30, mode: 'percent', destinationKind: 'bufferAccount' }];
    act(() => root.render(<SavingsAllocationPanel />));
    const [pct] = fields(sa.percentLabel);
    expect(pct.value).toBe('30');
    blur(pct);
    expect(ctx.updateSavingsAllocation).not.toHaveBeenCalledWith('r-2', { percent: 1_500 });
  });

  // A saving set to % with no share yet shows the kr field; a figure typed
  // there must be saved, not dropped by a guard that asks a different question.
  it('saves a kr figure on a saving set to % with no share yet', () => {
    const noShare: Saving = { ...LIVE, mode: 'percent', percent: 0 };
    ctx.savings = [noShare];
    ctx.viewSavings = [noShare];
    act(() => root.render(<SavingsAllocationPanel />));
    const [kr] = fields(sa.amountLabel);
    type(kr, '2500');
    blur(kr);
    expect(ctx.setSavings).toHaveBeenCalledWith([{ ...noShare, amount: 2_500 }]);
  });
});
