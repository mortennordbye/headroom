// @vitest-environment happy-dom
// The "leave setup?" confirmation used to get no focus, while the sheet's focus
// trap kept Tab inside the sheet and Escape only asked to leave again, so a
// keyboard user could not reach its buttons. It now holds its own focus trap.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { translations } from '../../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.en;
const completeOnboarding = vi.fn();
const ctx = {
  t,
  onboardingActive: true,
  onboardingNonce: 0,
  demoMode: false,
  toggleDemoMode: () => {},
  completeOnboarding,
  jobs: [],
  salaries: [],
  effectiveIncome: 0,
};

vi.mock('../../context/FinanceContext', () => ({ useFinance: () => ctx }));

const { default: OnboardingTour } = await import('./OnboardingTour');

let host: HTMLDivElement;
let root: Root;
const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');

const button = (name: string) =>
  [...document.querySelectorAll('button')].find(b => b.textContent === name || b.getAttribute('aria-label') === name) as HTMLButtonElement;
const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const key = (el: Element, k: string, shiftKey = false) =>
  act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true })); });

beforeEach(() => {
  completeOnboarding.mockReset();
  // happy-dom does no layout, so offsetParent is always null; the focus trap
  // uses it to skip hidden elements. Treat every element as visible.
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return document.body; } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<MemoryRouter><OnboardingTour /></MemoryRouter>));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  if (offsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', offsetParent);
  else delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
});

describe('OnboardingTour leave confirmation', () => {
  it('moves focus to its first button and keeps Tab inside it', () => {
    act(() => { button(t.onboarding.close).click(); });
    const dialog = confirmDialog()!;
    expect(dialog).not.toBeNull();
    const leave = button(t.onboarding.leaveAnyway);
    const stay = button(t.onboarding.continueSetup);
    expect(document.activeElement).toBe(leave);

    // Tab from the last button wraps to the first, and Shift+Tab back again.
    stay.focus();
    key(stay, 'Tab');
    expect(document.activeElement).toBe(leave);
    key(leave, 'Tab', true);
    expect(document.activeElement).toBe(stay);
  });

  it('closes on Escape and gives focus back to the sheet, without leaving setup', () => {
    act(() => { button(t.onboarding.close).click(); });
    key(document.activeElement!, 'Escape');
    expect(confirmDialog()).toBeNull();
    expect(completeOnboarding).not.toHaveBeenCalled();
    const sheet = document.querySelector('[role="dialog"]')!;
    expect(sheet.contains(document.activeElement)).toBe(true);
  });
});
