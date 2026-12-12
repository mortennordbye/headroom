// @vitest-environment happy-dom
// Turning the password off from a host name the server would then refuse (421)
// is refused by the server; the Access card must say why, not "could not save".
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setAuthConfig = vi.fn();
const ctx = { t: translations.en, authEnabled: true, authSource: 'app', setAuthConfig, logout: vi.fn() };
vi.mock('../context/FinanceContext', () => ({ useFinanceSettings: () => ctx }));

const { AuthSettings } = await import('./AuthSettings');

afterEach(() => { document.body.innerHTML = ''; });

async function turnOff() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<AuthSettings />));
  const off = [...document.querySelectorAll('button')].find((b) => b.textContent === translations.en.auth.disable)!;
  // The click starts an async save; let its promise settle inside act.
  await act(async () => { off.click(); await Promise.resolve(); });
  return host.textContent;
}

describe('AuthSettings: turning the password off', () => {
  it('names ALLOWED_HOSTS when the server refuses for this host name', async () => {
    setAuthConfig.mockResolvedValue({ ok: false, error: 'cannot turn the password off from a host name that is not in ALLOWED_HOSTS' });
    expect(await turnOff()).toContain(translations.en.auth.offNeedsAllowedHost);
  });

  it('keeps the general message for other failures', async () => {
    setAuthConfig.mockResolvedValue({ ok: false });
    expect(await turnOff()).toContain(translations.en.auth.saveError);
  });
});
