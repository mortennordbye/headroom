// @vitest-environment happy-dom
// A balance dialog open while the balance moves (a posting, another client):
// saved untouched it confirms the live balance, not the one it opened with.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BalanceAge } from '../lib/balanceStaleness';
import { translations } from '../i18n/translations';
import { isDialogOpen } from '../lib/openDialogs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const ctx = {
  t, lang: 'nb' as const, formatCurrency: (n: number) => `${n} kr`, debts: [],
  assets: { portfolio: 100, unrealizedGain: 10, gainReviewMonth: '2026-12', gainReviewAmount: 5 },
  setDebts: vi.fn(), updateAsset: vi.fn(), updateSavingsAccount: vi.fn(), updatePension: vi.fn(), markTouched: vi.fn(),
  resolveGainReview: vi.fn(),
  pendingCatchups: [{ expenseId: 'e', name: 'A', monthsDue: 3, monthsShort: 0, deltaFull: -100 }],
};
const age = (value: number): BalanceAge => ({
  ref: { type: 'asset', key: 'portfolio' }, path: 'assets.portfolio', value, monthsOld: 9, stale: true, growthPct: null,
} as unknown as BalanceAge);
let ages = new Map<string, BalanceAge>();

vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
vi.mock('../hooks/useBalanceAges', () => ({ useBalanceAges: () => ages }));

const { default: BalanceCheckCard } = await import('./BalanceCheckCard');
const { default: GainReviewPrompt } = await import('./GainReviewPrompt');
const { default: CatchupPrompt } = await import('./CatchupPrompt');

let host: HTMLDivElement;
let root: Root;
const render = (node: ReactNode) => act(() => root.render(node));
const click = (text: string) => act(() => {
  [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text).at(-1)!.click();
});
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  ages = new Map([['assets.portfolio', age(100)]]);
  ctx.assets.portfolio = 100;
  ctx.updateAsset.mockReset();
  ctx.resolveGainReview.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('the balance check', () => {
  it.each([[undefined, 2100], ['500', 500]])('typed %s over a balance that moved writes %i', (typed, written) => {
    render(<BalanceCheckCard />);
    click(t.balanceCheck.edit);
    if (typed) type(document.querySelector('[role=dialog] input')!, typed);
    ages = new Map([['assets.portfolio', age(2100)]]);
    render(<BalanceCheckCard />);
    click(t.save);
    expect(ctx.updateAsset).toHaveBeenCalledWith('portfolio', written);
  });
});

describe('the gain review', () => {
  it.each([[undefined, 2100], ['500', 500]])('typed %s over a portfolio that moved writes %i', (typed, portfolio) => {
    render(<GainReviewPrompt />);
    if (typed) type([...document.querySelectorAll<HTMLInputElement>('[role=dialog] input')][1], typed);
    ctx.assets = { ...ctx.assets, portfolio: 2100 };
    render(<GainReviewPrompt />);
    click(t.save);
    expect(ctx.resolveGainReview).toHaveBeenCalledWith({ unrealizedGain: 10, portfolio });
  });
});

describe('an open dialog and a new month', () => {
  it('a dialog with a draft holds the month\'s work back, the catch-up question does not', () => {
    render(<CatchupPrompt />);
    expect(document.querySelector('[role=dialog]')).not.toBeNull();
    expect(isDialogOpen()).toBe(false);
    render(<GainReviewPrompt />);
    expect(isDialogOpen()).toBe(true);
  });
});
