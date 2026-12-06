// @vitest-environment happy-dom
// An open window picks up a newer server write (another device, the bank sync,
// the server's morning monthly work) before the user edits, so the next save
// doesn't hit a 409 that drops the edit: on focus (with the banner) and on a
// periodic rev check (silent), never over unsaved local edits.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance } from './FinanceContext';
import { fullFixture } from '../../mcp/fixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let latest: ReturnType<typeof useFinance> | null = null;
function Probe() {
  const ctx = useFinance();
  useEffect(() => { latest = ctx; });
  return null;
}

// A tiny stateful /api/data: GET and HEAD carry the rev, POST stores and bumps it
// (or hangs when `holdPosts`, to keep a local edit unsaved).
let server: { blob: Record<string, unknown>; rev: number };
let holdPosts = false;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const headers = () => new Headers({ 'X-Data-Rev': String(server.rev) });
  if (url === '/api/config') return new Response(JSON.stringify({ demoMode: false }));
  if (url !== '/api/data') throw new Error('offline');
  const method = init?.method ?? 'GET';
  if (method === 'HEAD') return new Response(null, { headers: headers() });
  if (method === 'POST') {
    if (holdPosts) return new Promise<Response>(() => {});
    server = { blob: JSON.parse(init!.body as string), rev: server.rev + 1 };
    return new Response(JSON.stringify({ ok: true, rev: server.rev }), { headers: headers() });
  }
  return new Response(JSON.stringify(server.blob), { headers: headers() });
});

/** Another writer saves on the server. */
const remoteWrite = (pct: number) => { server = { blob: { ...server.blob, savingsTargetPercent: pct }, rev: server.rev + 1 }; };
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  server = { blob: { ...fullFixture(), savingsTargetPercent: 20 }, rev: 1 };
  holdPosts = false;
  vi.stubGlobal('fetch', fetchMock);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
  await settle();
  expect(latest!.savingsTargetPercent).toBe(20);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  latest = null;
});

describe('picking up server writes', () => {
  it('reloads on window focus and shows the notice', async () => {
    remoteWrite(35);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await settle();
    expect(latest!.savingsTargetPercent).toBe(35);
    expect(latest!.dataReloaded).toBe(true);
  });

  it('reloads silently on the periodic check while the window stays visible', async () => {
    remoteWrite(40);
    await settle();
    expect(latest!.savingsTargetPercent).toBe(20);
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(latest!.savingsTargetPercent).toBe(40);
    expect(latest!.dataReloaded).toBe(false);
  });

  it('only reads the rev when nothing changed', async () => {
    fetchMock.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    const calls = fetchMock.mock.calls.filter(([url]) => url === '/api/data');
    expect(calls.map(([, init]) => init?.method)).toEqual(['HEAD']);
  });

  it('never replaces unsaved local edits', async () => {
    holdPosts = true;
    act(() => latest!.setSavingsTargetPercent(25));
    remoteWrite(45);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(latest!.savingsTargetPercent).toBe(25);
  });
});
