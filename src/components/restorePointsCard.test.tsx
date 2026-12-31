// @vitest-environment happy-dom
// The restore-points card after an undo: it says how many transactions were skipped.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ctx: { t: typeof translations.nb; lang: 'nb' | 'en' } = { t: translations.nb, lang: 'nb' };
vi.mock('../context/FinanceContext', () => ({ useFinanceSettings: () => ctx }));
const reloadApp = vi.fn(() => Promise.resolve());
vi.mock('../lib/appReload', () => ({ reloadApp: () => reloadApp(), setServerReplacing: vi.fn() }));
const { RestorePointsCard } = await import('./RestorePointsCard');

let host: HTMLDivElement;
let root: Root;
const mount = async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<RestorePointsCard />); await Promise.resolve(); });
};
const unmount = () => { act(() => root.unmount()); host.remove(); };
const click = (label: string) => act(async () => {
  [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
  await Promise.resolve();
});
const undoAnswers = (skipped: string[]) => vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(new Response(JSON.stringify(
  url === '/api/history'
    ? { revisions: [{ rev: 2, ts: '2026-06-01T10:00:00.000Z', bytes: 10, source: 'ui', label: null, keys: ['dailyTransactions'], undoable: true }] }
    : { ok: true, rev: 3, undid: 2, keys: ['dailyTransactions'], skipped },
), { status: 200 }))));

beforeEach(() => { sessionStorage.clear(); reloadApp.mockClear(); });
afterEach(() => { unmount(); vi.unstubAllGlobals(); });

describe('RestorePointsCard', () => {
  it.each(['nb', 'en'] as const)('says once, after the reload, how many transactions an undo skipped (%s)', async (lang) => {
    Object.assign(ctx, { t: translations[lang], lang });
    const rp = translations[lang].settings.restorePoints;
    undoAnswers(['a', 'b']);
    await mount();
    expect(host.querySelector('[role="status"]')).toBeNull();
    await click(rp.undo);
    await click(rp.undo);
    expect(reloadApp).toHaveBeenCalledOnce();
    unmount();
    await mount();
    expect(host.querySelector('[role="status"]')!.textContent).toBe(rp.undoSkipped.replace('{n}', '2'));
    unmount();
    await mount();
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('says nothing when none was skipped', async () => {
    undoAnswers([]);
    await mount();
    await click(ctx.t.settings.restorePoints.undo);
    await click(ctx.t.settings.restorePoints.undo);
    expect(reloadApp).toHaveBeenCalledOnce();
    expect(sessionStorage.length).toBe(0);
  });
});
