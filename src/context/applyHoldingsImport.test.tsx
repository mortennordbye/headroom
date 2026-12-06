// @vitest-environment happy-dom
// applyHoldingsImport reads the holdings it builds on and the figures it writes
// from one source, so two applies before a re-render agree with each other.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance } from './FinanceContext';
import type { HoldingsImport } from '../lib/holdings/model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const oneAccount = (id: string, value: number): HoldingsImport => ({
  provider: 'nordnet',
  accounts: [{ id, type: 'Aksjesparekonto', target: 'portfolio', holdings: [{ name: 'Fond', kind: 'fund', value, cost: value }] }],
});

let latest: ReturnType<typeof useFinance> | null = null;
function Probe() {
  const ctx = useFinance();
  useEffect(() => { latest = ctx; });
  return null;
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  // No server: every request fails, so the provider runs on its defaults and never saves.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  latest = null;
});

describe('applyHoldingsImport', () => {
  it('two applies before a re-render both count in the portfolio figure', async () => {
    // Let the provider's mount fetches fail and settle before applying.
    await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
    const apply = latest!.applyHoldingsImport;
    act(() => {
      apply(oneAccount('111', 100_000));
      apply(oneAccount('222', 50_000));
    });
    expect(latest!.holdings.accounts.map(a => a.id).sort()).toEqual(['111', '222']);
    expect(latest!.assets.portfolio).toBe(150_000);
  });
  it('an aksjesparekonto without transactions writes value minus cost as an estimate', async () => {
    await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
    const imp = oneAccount('111', 100_000);
    imp.accounts[0].holdings[0].cost = 40_000;
    act(() => latest!.applyHoldingsImport(imp));
    expect(latest!.assets.portfolio).toBe(100_000);
    expect(latest!.assets.unrealizedGain).toBe(60_000);
  });
  it('an aksjesparekonto alone with neither transactions nor a cost leaves the unrealized gain as it was', async () => {
    await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
    const before = latest!.assets.unrealizedGain;
    act(() => latest!.applyHoldingsImport(oneAccount('111', 100_000)));
    expect(latest!.assets.portfolio).toBe(100_000);
    expect(latest!.assets.unrealizedGain).toBe(before);
  });
});
