// @vitest-environment happy-dom
// The plan card's editable figures: opening one and leaving it without a change
// must save nothing. The pill drafts start from the rounded kroner, so a save
// on blur used to write the rounded figure over the real one; the savings %
// badge re-saved the same percent and marked it as set by the user.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { translations } from '../i18n/translations';
import { calcRecommendations } from '../lib/calculations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const ctx = {
  t,
  lang: 'nb' as 'nb' | 'en',
  averageIncome: 50_000,
  incomeSeries: [],
  totalFixedExpenses: 20_000,
  recommendedSpending: 24_000.4,
  recommendedInvestment: 6_000,
  savingsContributions: 0,
  planPaydown: 0,
  suggestedInvestment: 6_000,
  conservativeMode: false,
  conservativeReason: null as null | 'shortfall' | 'volatility',
  currentMonth: new Date(),
  conservativeNudgeDismissedMonth: null,
  dismissConservativeNudge: vi.fn(),
  monthlyIncomes: {},
  savingsTargetPercent: 20,
  setSavingsTargetPercent: vi.fn(),
  savingsMonthOverrides: {},
  setSavingsMonthOverride: vi.fn(),
  planMonthlySaving: 6_000,
  formatCurrencyShort: (n: number) => `${Math.round(n)} kr`,
  effectiveIncome: 50_000,
};

vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));

const { default: SmartRecommendations } = await import('./SmartRecommendations');

let host: HTMLDivElement;
let root: Root;
const button = (text: string) => {
  const b = [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
  if (!b) throw new Error(`no button "${text}"`);
  return b;
};
const input = () => host.querySelector('input') as HTMLInputElement;
const type = (value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
  input().dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = () => act(() => { input().focus(); input().blur(); });

beforeEach(() => {
  ctx.lang = 'nb';
  ctx.recommendedSpending = 24_000.4;
  ctx.savingsTargetPercent = 20;
  Object.assign(ctx, { conservativeMode: false, conservativeReason: null, recommendedInvestment: 6_000, suggestedInvestment: 6_000 });
  ctx.setSavingsTargetPercent.mockReset();
  ctx.setSavingsMonthOverride.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<SmartRecommendations />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('SmartRecommendations: edits save only a change', () => {
  it('saves nothing when a pill is opened and left as it was', () => {
    act(() => { button('24000 kr').click(); });
    expect(input().value).toBe('24000');
    blur();
    expect(ctx.setSavingsMonthOverride).not.toHaveBeenCalled();
  });

  it('follows a refetch while a pill is open and untouched, and a blur then saves nothing', () => {
    act(() => { button('24000 kr').click(); });
    ctx.recommendedSpending = 26_000;
    act(() => root.render(<SmartRecommendations />));
    expect(input().value).toBe('26000');
    blur();
    expect(ctx.setSavingsMonthOverride).not.toHaveBeenCalled();
  });

  it('follows a refetch while the savings % is open and untouched, and a blur then saves nothing', () => {
    act(() => { button('20\u00a0%').click(); });
    ctx.savingsTargetPercent = 25;
    act(() => root.render(<SmartRecommendations />));
    expect(input().value).toBe('25');
    blur();
    expect(ctx.setSavingsTargetPercent).not.toHaveBeenCalled();
  });

  it('saves a pill value the user changed', () => {
    act(() => { button('6000 kr').click(); });
    type('5000');
    blur();
    expect(ctx.setSavingsMonthOverride).toHaveBeenCalledTimes(1);
  });

  it('saves nothing when the savings % is opened and left as it was', () => {
    act(() => { button('20\u00a0%').click(); });
    blur();
    expect(ctx.setSavingsTargetPercent).not.toHaveBeenCalled();
  });

  it('saves a savings % the user changed', () => {
    act(() => { button('20\u00a0%').click(); });
    type('25');
    blur();
    expect(ctx.setSavingsTargetPercent).toHaveBeenCalledWith(25);
  });

  it('reads a pill and the savings % in the UI language', () => {
    ctx.lang = 'en';
    act(() => root.render(<SmartRecommendations />));
    act(() => { button('24000 kr').click(); });
    type('7,000');
    blur();
    // 50 000 income − 20 000 fixed = 30 000 to split; 7 000 to spend leaves 23 000 saved.
    expect(ctx.setSavingsMonthOverride).toHaveBeenCalledWith(expect.any(String), 23_000);
    act(() => { button('20%').click(); });
    type('22.5');
    blur();
    expect(ctx.setSavingsTargetPercent).toHaveBeenCalledWith(22.5);
  });

  it('reads a Norwegian decimal comma in the savings %', () => {
    act(() => { button('20\u00a0%').click(); });
    type('2,5');
    blur();
    expect(ctx.setSavingsTargetPercent).toHaveBeenCalledWith(2.5);
  });
});

describe('SmartRecommendations: the advice to save at least 30 %', () => {
  const plan = (target: number, transfers = 0) => {
    const r = calcRecommendations(50_000, 60_000, 20_000 + transfers, 0, target, transfers);
    Object.assign(ctx, r, { savingsTargetPercent: target });
    act(() => root.render(<SmartRecommendations />));
    return host.textContent;
  };
  it('shows in a month below average when the plan saves less', () => {
    expect(plan(20)).toContain(t.conservativeWarning);
  });
  it('does not show when the target or the transfers already reach it', () => {
    expect(plan(65)).not.toContain(t.conservativeWarning);
    expect(plan(30)).not.toContain(t.conservativeWarning);
    expect(plan(20, 12_000)).not.toContain(t.conservativeWarning);
    // Transfers rounded to whole kroner, 1 kr under 30 %.
    expect(plan(20, 8_999)).not.toContain(t.conservativeWarning);
  });
});
