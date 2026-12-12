// @vitest-environment happy-dom
// Save races that lost data: a bank sync adopting a rev without its data, an
// aborted save the server still committed, a tab-close flush that never left
// the page, and a demo-mode 409 that let an old snapshot save over newer data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance, type DailyTransaction } from './FinanceContext';
import { markAppReload } from '../lib/appReload';
import { fullFixture } from '../../mcp/fixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let latest: ReturnType<typeof useFinance> | null = null;
function Probe() {
  const ctx = useFinance();
  useEffect(() => { latest = ctx; });
  return null;
}

// A stateful /api/data with the server's rev check, X-After-Save included. A
// POST is committed or rejected (409) when it arrives; with `hold` on, its
// response waits for release(), and an abort rejects the request the way fetch
// does, even though the server already committed it.
type Post = { rev: string | null; after: string | null; keepalive: boolean; status: number };
let server: { blob: Record<string, unknown>; rev: number };
let lastAppSave: { id: string; rev: number; baseRev: number } | null;
let posts: Post[];
let hold = false;
let offline = false;
let held: (() => void)[] = [];
const release = () => { const h = held; held = []; h.forEach((r) => r()); };
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const headers = () => new Headers({ 'X-Data-Rev': String(server.rev) });
  if (url === '/api/config') return new Response(JSON.stringify({ demoMode: false }));
  if (url !== '/api/data') throw new Error('offline');
  const method = init?.method ?? 'GET';
  if (method === 'POST' && offline) throw new TypeError('Failed to fetch');
  if (method === 'HEAD') return new Response(null, { headers: headers() });
  if (method === 'GET') return new Response(JSON.stringify(server.blob), { headers: headers() });
  const h = new Headers(init!.headers);
  const rev = h.get('X-Data-Rev');
  const after = h.get('X-After-Save');
  const afterOwn = !!after && lastAppSave?.id === after && lastAppSave.rev === server.rev && lastAppSave.baseRev === Number(rev);
  let res: Response;
  if (rev != null && Number(rev) !== server.rev && !afterOwn) {
    res = new Response(JSON.stringify({ currentRev: server.rev, current: server.blob }), { status: 409 });
  } else {
    server = { blob: JSON.parse(init!.body as string), rev: server.rev + 1 };
    const id = h.get('X-Save-Id');
    lastAppSave = id ? { id, rev: server.rev, baseRev: Number(rev) } : null;
    res = new Response(JSON.stringify({ ok: true, rev: server.rev }), { headers: headers() });
  }
  posts.push({ rev, after, keepalive: !!init!.keepalive, status: res.status });
  if (!hold) return res;
  return new Promise<Response>((resolve, reject) => {
    held.push(() => resolve(res));
    init!.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
});

/** Another writer (MCP, phone, the morning job) saves on the server. */
const remoteWrite = (patch: Record<string, unknown>) => {
  server = { blob: { ...server.blob, ...patch }, rev: server.rev + 1 };
  lastAppSave = null;
};
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
// Lets pending promises run without reaching the 500 ms autosave debounce.
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(50); });
let visibility: DocumentVisibilityState = 'visible';
const setVisibility = (v: DocumentVisibilityState) => {
  visibility = v;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};
const row = (i: number): DailyTransaction => ({ id: `eb-${i}`, date: '2026-12-01', description: `Butikk ${i}`, amount: -100, account: 'acc' });

let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  server = { blob: { ...fullFixture(), savingsTargetPercent: 20, payday: 1 }, rev: 1 };
  posts = [];
  lastAppSave = null;
  hold = false;
  offline = false;
  held = [];
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  // What sendBeacon does with a real-size blob (over its 64 KiB limit).
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: vi.fn(() => false) });
  vi.stubGlobal('fetch', fetchMock);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
  await settle();
  expect(latest!.payday).toBe(1);
  posts = [];
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  latest = null;
});

describe('bank sync result', () => {
  it('reloads the whole blob when the sync was written on top of a write this tab never saw', async () => {
    remoteWrite({ savingsTargetPercent: 35 });
    const prevRev = server.rev;
    const txs = [...(server.blob.dailyTransactions as DailyTransaction[]), row(1)];
    remoteWrite({ dailyTransactions: txs });
    await act(async () => { await latest!.applyBankSync(txs, server.rev, prevRev); });
    await settle();
    act(() => latest!.setPayday(25));
    await settle();
    expect(server.blob.savingsTargetPercent).toBe(35);
    expect(server.blob.payday).toBe(25);
    expect(latest!.savingsTargetPercent).toBe(35);
    expect(latest!.dailyTransactions.some((t) => t.id === 'eb-1')).toBe(true);
  });

  it('adopts the new rev and applies only the rows when the tab holds the rev the sync started from', async () => {
    const prevRev = server.rev;
    const txs = [...(server.blob.dailyTransactions as DailyTransaction[]), row(2)];
    remoteWrite({ dailyTransactions: txs });
    fetchMock.mockClear();
    await act(async () => { await latest!.applyBankSync(txs, server.rev, prevRev); });
    expect(fetchMock.mock.calls.filter(([u, i]) => u === '/api/data' && (i?.method ?? 'GET') === 'GET')).toEqual([]);
    act(() => latest!.setPayday(26));
    await settle();
    expect(posts.map((p) => p.status)).not.toContain(409);
    expect(server.blob.payday).toBe(26);
    expect((server.blob.dailyTransactions as DailyTransaction[]).some((t) => t.id === 'eb-2')).toBe(true);
  });
});

describe('saves in a row', () => {
  it('waits for the save in flight and sends the newest edit on top of it', async () => {
    hold = true;
    act(() => latest!.setPayday(10));
    await settle();
    act(() => latest!.setPayday(11));
    await settle();
    hold = false;
    release();
    await settle();
    await settle();
    expect(posts.map((p) => p.status)).not.toContain(409);
    expect(server.blob.payday).toBe(11);
    expect(latest!.payday).toBe(11);
  });

  it('gives up on a stalled save, shows the failure, and the retry is not a 409 when it had committed', async () => {
    hold = true; // the answer never comes, though the server committed it
    act(() => latest!.setPayday(30));
    await settle();
    expect(posts).toHaveLength(1);
    // "Sync now" waits for the save in flight; it must not hang with it.
    let synced = false;
    void latest!.applyBankSync(server.blob.dailyTransactions as DailyTransaction[], server.rev, server.rev).then(() => { synced = true; });
    hold = false;
    act(() => latest!.setPayday(31));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(latest!.saveFailed).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(synced).toBe(true);
    expect(posts.map((p) => p.status)).not.toContain(409);
    expect(posts.at(-1)!.after).not.toBeNull();
    expect(server.blob.payday).toBe(31);
    expect(latest!.saveFailed).toBe(false);
  });
});

describe('leaving the page', () => {
  it('sends a pending edit at once with a normal POST when the tab is hidden', async () => {
    act(() => latest!.setPayday(12));
    setVisibility('hidden');
    await tick();
    expect(server.blob.payday).toBe(12);
    expect(posts.at(-1)!.keepalive).toBe(true);
    // The rev from that save is kept, so the next save is not a false 409.
    setVisibility('visible');
    act(() => latest!.setPayday(13));
    await settle();
    expect(posts.map((p) => p.status)).not.toContain(409);
    expect(server.blob.payday).toBe(13);
  });

  it('does not use keepalive for a body over 64 KiB', async () => {
    const many = Array.from({ length: 800 }, (_, i) => row(100 + i));
    act(() => latest!.setDailyTransactions(many));
    setVisibility('hidden');
    await tick();
    expect((server.blob.dailyTransactions as DailyTransaction[]).length).toBe(800);
    expect(posts.at(-1)!.keepalive).toBe(false);
  });

  it('sends the newest edit at once when hidden during a save, on top of that save', async () => {
    hold = true; // the first save's answer never comes (the page goes away)
    act(() => latest!.setPayday(40));
    await settle();
    act(() => latest!.setPayday(41));
    setVisibility('hidden');
    await tick();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ keepalive: true, status: 200 });
    expect(posts[1].after).not.toBeNull();
    expect(server.blob.payday).toBe(41);
  });

  it('that send still cannot overwrite a write made after the save in flight', async () => {
    hold = true;
    act(() => latest!.setPayday(42));
    await settle();
    remoteWrite({ savingsTargetPercent: 50 });
    act(() => latest!.setPayday(43));
    setVisibility('hidden');
    await tick();
    expect(posts.at(-1)!.status).toBe(409);
    expect(server.blob.savingsTargetPercent).toBe(50);
  });

  const beforeUnload = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('on close, flushes an edit still in the debounce without asking to stay', async () => {
    act(() => latest!.setPayday(14));
    expect(beforeUnload()).toBe(false);
    await tick();
    expect(server.blob.payday).toBe(14);
    expect(posts.at(-1)!.keepalive).toBe(true);
  });

  it('on close, asks to stay when the last save failed', async () => {
    offline = true;
    act(() => latest!.setPayday(15));
    await settle();
    expect(latest!.saveFailed).toBe(true);
    expect(beforeUnload()).toBe(true);
  });

  it('on close, asks to stay when the flush is too big for keepalive', () => {
    act(() => latest!.setDailyTransactions(Array.from({ length: 800 }, (_, i) => row(100 + i))));
    expect(beforeUnload()).toBe(true);
  });

  it('on close, never asks after a save went through', async () => {
    act(() => latest!.setPayday(16));
    await settle();
    expect(server.blob.payday).toBe(16);
    expect(beforeUnload()).toBe(false);
  });
});

describe('demo mode', () => {
  it('a save rejected during demo mode does not let the old snapshot overwrite newer data', async () => {
    remoteWrite({ savingsTargetPercent: 35 });
    hold = true;
    act(() => latest!.setPayday(15));
    await settle();
    act(() => latest!.toggleDemoMode());
    const demoPct = latest!.savingsTargetPercent;
    release();
    await settle();
    expect(latest!.demoMode).toBe(true);
    expect(latest!.savingsTargetPercent).toBe(demoPct);
    hold = false;
    act(() => latest!.toggleDemoMode());
    await settle();
    await settle();
    expect(server.blob.savingsTargetPercent).toBe(35);
    expect(latest!.savingsTargetPercent).toBe(35);
  });

  it('picks up a write made during demo mode on exit', async () => {
    act(() => latest!.toggleDemoMode());
    remoteWrite({ savingsTargetPercent: 40 });
    act(() => latest!.toggleDemoMode());
    await settle();
    expect(latest!.savingsTargetPercent).toBe(40);
    expect(server.blob.savingsTargetPercent).toBe(40);
  });
});

// Last in the file: the reload mark stays set for the module, as for a page that is going away.
describe('a reload the app starts itself', () => {
  it('does not ask to stay, even with a failed save', async () => {
    offline = true;
    act(() => latest!.setPayday(17));
    await settle();
    expect(latest!.saveFailed).toBe(true);
    markAppReload();
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });
});
