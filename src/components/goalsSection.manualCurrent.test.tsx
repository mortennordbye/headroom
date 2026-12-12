// @vitest-environment happy-dom
// A manual goal's current amount was saved as `parseLocaleNumber(v) || 0`
// without a check, so text the field could not read (a number input hands back
// '' for "50 000" in Firefox and Safari) saved the goal at 0. It is now checked
// like the target, with an error.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const ctx = {
  t,
  lang: 'nb' as 'nb' | 'en',
  goals: [],
  addGoal: vi.fn(),
  updateGoal: vi.fn(),
  removeGoal: vi.fn(),
  assets: { savingsAccounts: [] },
  netWorth: 0,
  formatCurrency: (n: number) => `${Math.round(n)} kr`,
  balanceSnapshots: [],
  profile: {},
};

vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));

const { default: GoalsSection } = await import('./GoalsSection');

let host: HTMLDivElement;
let root: Root;
const field = (label: string) => {
  const l = [...document.querySelectorAll('label')].find(el => el.textContent?.trim() === label);
  if (!l) throw new Error(`no label "${label}"`);
  return document.getElementById(l.htmlFor) as HTMLInputElement;
};
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const save = () => act(() => {
  const form = field(t.goals.name).closest('form')!;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});

beforeEach(() => {
  ctx.lang = 'nb';
  ctx.addGoal.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<GoalsSection />));
  const add = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(t.goals.addGoal))!;
  act(() => { add.click(); });
  type(field(t.goals.name), 'Ferie');
  type(field(t.goals.target), '100000');
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('GoalsSection: manual current amount', () => {
  it('refuses an empty or unreadable amount instead of saving 0', () => {
    for (const bad of ['', 'abc']) {
      type(field(t.goals.manualCurrent), bad);
      save();
      expect(ctx.addGoal).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain(t.goals.manualCurrent + t.validation.positiveAmountSuffix);
    }
  });

  it('saves a readable amount', () => {
    type(field(t.goals.manualCurrent), '50 000');
    save();
    expect(ctx.addGoal).toHaveBeenCalledWith(expect.objectContaining({ source: 'manual', manualCurrent: 50_000 }));
  });

  it('reads the amounts in the UI language', () => {
    type(field(t.goals.manualCurrent), '2,5');
    save();
    expect(ctx.addGoal).toHaveBeenLastCalledWith(expect.objectContaining({ manualCurrent: 2.5 }));
  });
});

describe('GoalsSection in English', () => {
  it('reads "700,000" as 700000', () => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    ctx.lang = 'en';
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<GoalsSection />));
    const add = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(t.goals.addGoal))!;
    act(() => { add.click(); });
    type(field(t.goals.name), 'Ferie');
    type(field(t.goals.target), '1,000,000');
    type(field(t.goals.manualCurrent), '700,000');
    save();
    expect(ctx.addGoal).toHaveBeenLastCalledWith(expect.objectContaining({ target: 1_000_000, manualCurrent: 700_000 }));
  });
});
