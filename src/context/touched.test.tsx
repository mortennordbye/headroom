// @vitest-environment happy-dom
// The context setters stamp the touched set (src/lib/provenance.ts). The settings
// setters reach the page through a renamed field in the context value, so a merge
// that drops the rename would silently stop stamping: these tests catch that.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance } from './FinanceContext';
import { currentMonthKey } from '../lib/date';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let latest: ReturnType<typeof useFinance> | null = null;
function Probe() {
  const ctx = useFinance();
  useEffect(() => { latest = ctx; });
  return null;
}

let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  // No server: every request fails, so the provider runs on its defaults and never saves.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  latest = null;
});

const ctx = () => latest!;

describe('touched stamping', () => {
  it('each settings setter stamps its path', () => {
    act(() => {
      ctx().setSavingsTargetPercent(30);
      ctx().setGrowthReturnRate(5);
      ctx().setHouseGrowthRate(2);
      ctx().setCashGrowthRate(3);
      ctx().setCryptoGrowthRate(10);
      ctx().setCustomTaxRatePct(25);
    });
    const month = currentMonthKey();
    expect(ctx().touched).toMatchObject({
      savingsTargetPercent: month, growthReturnRate: month, houseGrowthRate: month,
      cashGrowthRate: month, cryptoGrowthRate: month, customTaxRatePct: month,
    });
  });

  it('a value the app writes is not stamped', () => {
    act(() => {
      ctx().setSavingsTargetPercent(31, false);
      ctx().updateBillingConfig('billedHourly', 1200, false);
    });
    expect(ctx().savingsTargetPercent).toBe(31);
    expect(ctx().touched).not.toHaveProperty('savingsTargetPercent');
    expect(ctx().touched).not.toHaveProperty('billingConfig.billedHourly');
  });

  it('a holdings import stamps the figures it writes, also when they are unchanged', () => {
    const imp = {
      provider: 'nordnet' as const,
      accounts: [{ id: '1', type: 'Aksjesparekonto', target: 'portfolio' as const, holdings: [{ name: 'Fond', kind: 'fund' as const, value: 100_000, cost: 100_000 }] }],
    };
    act(() => ctx().applyHoldingsImport(imp));
    expect(ctx().touched['assets.portfolio']).toBe(currentMonthKey());
    expect(ctx().touched).not.toHaveProperty('pension.pkbBalance');
  });

  it('a savings account rename keeps its balance unstamped; a new balance stamps it', () => {
    act(() => ctx().addSavingsAccount('Konto', 10_000));
    const id = ctx().assets.savingsAccounts![0].id;
    const path = `assets.savingsAccounts.${id}.balance`;
    act(() => ctx().updateSavingsAccount(id, { name: 'Ny konto', balance: 10_000 }));
    expect(ctx().touched).not.toHaveProperty(path);
    act(() => ctx().updateSavingsAccount(id, { name: 'Ny konto', balance: 12_000 }));
    expect(ctx().touched[path]).toBe(currentMonthKey());
  });

  it('a deleted savings account, debt or fixed expense takes its paths with it', () => {
    act(() => ctx().addSavingsAccount('Konto', 10_000));
    const savId = ctx().assets.savingsAccounts![0].id;
    act(() => ctx().setDebts([{ id: 'd1', name: 'Lån', type: 'consumer', balance: 5_000, rate: 10, minPayment: 500 }]));
    const expenseId = ctx().fixedExpenses[0].id;
    act(() => ctx().markTouched(`assets.savingsAccounts.${savId}.balance`, 'debts.d1.balance', `fixedExpenses.${expenseId}.amount`, 'assets.bsu'));
    act(() => {
      ctx().removeSavingsAccount(savId);
      ctx().setDebts([]);
      ctx().setFixedExpenses(ctx().fixedExpenses.filter(e => e.id !== expenseId));
    });
    expect(Object.keys(ctx().touched)).toEqual(['assets.bsu']);
  });
});
