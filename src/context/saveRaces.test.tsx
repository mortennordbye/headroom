// @vitest-environment happy-dom
// Save races that lost data: a bank sync adopting a rev without its data, an
// aborted save the server still committed, a tab-close flush that never left
// the page, and a demo-mode 409 that let an old snapshot save over newer data.
// A 409 merges this tab's unsaved edits with the newer server copy.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance, type DailyTransaction, type Goal } from './FinanceContext';
import { navKeysForFields } from '../components/navItems';
import { reloadApp, setServerReplacing } from '../lib/appReload';
import { dialogOpened } from '../lib/openDialogs';
import { addMonthsKey, currentMonthKey } from '../lib/date';
import { netWorthSnapshotValue } from '../lib/automationPlan';
import { fullFixture } from '../../mcp/fixture';
import { mapEBTransactions, mergeTransactions, withNokAmounts } from '../../server/bank.js';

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
type Post = { rev: string | null; after: string | null; source: string | null; keepalive: boolean; status: number };
let server: { blob: Record<string, unknown>; rev: number };
let lastAppSave: { id: string; rev: number; baseRev: number } | null;
let posts: Post[];
let hold = false;
let offline = false;
let held: (() => void)[] = [];
// Runs when a POST reaches the server, before the rev check, with the number of
// POSTs before it: lets a test put another writer's save in between.
let beforePost: ((n: number) => void) | null = null;
// The source the mock server names in a 409 (who wrote since the client's rev).
let currentSource: string | null = 'mcp';
const release = () => { const h = held; held = []; h.forEach((r) => r()); };
/** Answer only the i-th POST held so far (in the order they were sent). */
const releaseAt = (i: number) => { held[i](); };
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const headers = () => new Headers({ 'X-Data-Rev': String(server.rev) });
  if (url === '/api/config') return new Response(JSON.stringify({ demoMode: false }));
  if (url !== '/api/data') throw new Error('offline');
  const method = init?.method ?? 'GET';
  if (method === 'POST' && offline) throw new TypeError('Failed to fetch');
  if (method === 'HEAD') return new Response(null, { headers: headers() });
  if (method === 'GET') return new Response(JSON.stringify(server.blob), { headers: headers() });
  beforePost?.(posts.length);
  const h = new Headers(init!.headers);
  const rev = h.get('X-Data-Rev');
  const after = h.get('X-After-Save');
  const afterOwn = !!lastAppSave && (after ?? '').split(',').includes(lastAppSave.id)
    && lastAppSave.rev === server.rev && lastAppSave.baseRev === Number(rev);
  let res: Response;
  if (rev != null && Number(rev) !== server.rev && !afterOwn) {
    res = new Response(JSON.stringify({ currentRev: server.rev, current: server.blob, currentSource }), { status: 409 });
  } else {
    server = { blob: JSON.parse(init!.body as string), rev: server.rev + 1 };
    const id = h.get('X-Save-Id');
    lastAppSave = id ? { id, rev: server.rev, baseRev: Number(rev) } : null;
    res = new Response(JSON.stringify({ ok: true, rev: server.rev }), { headers: headers() });
  }
  posts.push({ rev, after, source: h.get('X-Headroom-Source'), keepalive: !!init!.keepalive, status: res.status });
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
  beforePost = null;
  currentSource = 'mcp';
  setServerReplacing(false);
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

describe('account fields filled in on older rows', () => {
  it('reach a row that is edited here when the answer arrives, and stay after the save', async () => {
    const old = row(5);
    const rows = [...(server.blob.dailyTransactions as DailyTransaction[]), old];
    await act(async () => { await latest!.applyBankSync(rows, server.rev, server.rev); });
    await settle();
    const prevRev = server.rev;
    const own = { bank: 'Bank A', accountNumber: '12345678903', counterpartyAccountNumber: '12345678911' };
    const filled = (server.blob.dailyTransactions as DailyTransaction[]).map((t) => (t.id === old.id ? { ...t, ...own } : t));
    remoteWrite({ dailyTransactions: filled });
    act(() => latest!.setDailyTransactions(latest!.dailyTransactions.map((t) => (t.id === old.id ? { ...t, category: 'travel', categorySource: 'manual' } : t))));
    await act(async () => { await latest!.applyBankSync(filled, server.rev, prevRev); });
    await settle();
    const saved = (server.blob.dailyTransactions as DailyTransaction[]).find((t) => t.id === old.id);
    expect(saved).toMatchObject({ ...own, category: 'travel', categorySource: 'manual' });
  });
});

describe('a pending row the bank sync dropped', () => {
  it('is gone in this tab too, and the next save does not put it back', async () => {
    const before = server.blob.dailyTransactions as DailyTransaction[];
    const pending = { ...row(7), pending: true };
    await act(async () => { await latest!.applyBankSync([...before, pending], server.rev, server.rev); });
    await settle();
    expect(latest!.dailyTransactions.some((t) => t.id === 'eb-7')).toBe(true);
    const prevRev = server.rev;
    remoteWrite({ dailyTransactions: before });
    await act(async () => { await latest!.applyBankSync(before, server.rev, prevRev); });
    act(() => latest!.setPayday(27));
    await settle();
    expect(server.blob.payday).toBe(27);
    expect((server.blob.dailyTransactions as DailyTransaction[]).some((t) => t.id === 'eb-7')).toBe(false);
  });
});

// "Sync now" in this tab: the bank's feed through the server's merge, then
// applied here and saved, as many times as the test asks.
describe('rows a bank sync drops', () => {
  const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10);
  const ACCOUNT = 'abab1212:1';
  const id = (ref: string) => `eb-abab1212-${ref}`;
  const raw = (ref: string, daysAgo: number, status: 'PDNG' | 'BOOK', amount: string, currency = 'NOK', name = 'Shop') => ({
    entry_reference: ref, status, booking_date: day(daysAgo), credit_debit_indicator: 'DBIT' as const,
    transaction_amount: { currency, amount }, creditor: { name },
  });
  type Raw = ReturnType<typeof raw>;
  const rowsOf = (blob: Record<string, unknown>) => blob.dailyTransactions as DailyTransaction[];
  /** The server's part of a sync; returns what the tab applies. */
  const serverSync = (feed: Raw[]) => {
    const prevRev = server.rev;
    const rows = withNokAmounts(
      mapEBTransactions(feed, { idPrefix: 'eb-abab1212-', account: ACCOUNT, includePending: true }),
      new Map(feed.map((t) => [`EUR|${t.booking_date}`, 11])),
    );
    const txs = mergeTransactions(
      rowsOf(server.blob) as never, rows, server.blob.deletedBankIds as string[], server.blob.deletedBankTombstones as never,
      ['eb-abab1212-'], [ACCOUNT], [], { [ACCOUNT]: { from: day(8), overlapFrom: day(8) } },
    ) as DailyTransaction[];
    remoteWrite({ dailyTransactions: txs });
    return () => act(async () => { await latest!.applyBankSync(txs, server.rev, prevRev); });
  };
  let payday = 1;
  const save = async () => { payday += 1; act(() => latest!.setPayday(payday)); await settle(); expect(server.blob.payday).toBe(payday); };
  const syncNow = async (feed: Raw[]) => { await serverSync(feed)(); await save(); };
  const refs = () => rowsOf(server.blob).filter((t) => t.account === ACCOUNT).map((t) => t.id.replace('eb-abab1212-', '')).sort();
  const deletedIds = () => [
    ...(server.blob.deletedBankIds as string[]),
    ...(server.blob.deletedBankTombstones as { id: string }[]).map((t) => t.id),
  ];
  beforeEach(async () => { payday = 1; await save(); });

  it('imports a euro payment that books under its own id after the sync dropped its pending row', async () => {
    await syncNow([raw('hotel', 9, 'PDNG', '100', 'EUR')]);
    expect(refs()).toEqual(['hotel']);
    await syncNow([]);
    expect(refs()).toEqual([]);
    expect(deletedIds()).not.toContain(id('hotel'));
    await syncNow([raw('hotel', 0, 'BOOK', '100', 'EUR')]);
    expect(refs()).toEqual(['hotel']);
  });

  it('imports the second of two equal tickets when it books after a sync without it', async () => {
    await syncNow([raw('t1', 1, 'BOOK', '44')]);
    await syncNow([raw('t1', 1, 'BOOK', '44'), raw('t2', 0, 'PDNG', '44')]);
    expect(refs()).toEqual(['t1', 't2']);
    await syncNow([raw('t1', 1, 'BOOK', '44')]);
    expect(refs()).toEqual(['t1']);
    expect(deletedIds()).not.toContain(id('t2'));
    await syncNow([raw('t1', 1, 'BOOK', '44'), raw('t2', 0, 'BOOK', '44')]);
    expect(refs()).toEqual(['t1', 't2']);
  });

  it('does not record a pending row that its booked row replaced', async () => {
    await syncNow([raw('p1', 1, 'PDNG', '44')]);
    await syncNow([raw('b1', 0, 'BOOK', '44'), raw('p1', 1, 'PDNG', '44')]);
    expect(refs()).toEqual(['b1']);
    expect(deletedIds()).not.toContain(id('p1'));
    await syncNow([raw('b1', 0, 'BOOK', '44'), raw('p1', 1, 'PDNG', '44')]);
    expect(refs()).toEqual(['b1']);
  });

  it.each(['PDNG', 'BOOK'] as const)('keeps a row (%s) deleted that the user deletes while the sync runs', async (status) => {
    const feed = [raw('t1', 1, 'BOOK', '44'), raw('mine', 1, status, '70')];
    await syncNow(feed);
    const apply = serverSync(feed);
    act(() => latest!.setDailyTransactions(latest!.dailyTransactions.filter((t) => t.id !== id('mine'))));
    await apply();
    await save();
    expect(refs()).toEqual(['t1']);
    expect(deletedIds().filter((x) => x === id('mine'))).toHaveLength(2);
    await syncNow(feed);
    expect(refs()).toEqual(['t1']);
  });

  // The bank sends one booked payment under a numeric reference and then under a
  // tagged one. The numeric row is dropped for good: once the user changes or
  // deletes the tagged row, nothing else says that the two are one payment.
  it.each(['edits', 'deletes'])('keeps a dropped twin away when the user %s the other and the bank sends it again', async (how) => {
    const numeric = raw('12345', 1, 'BOOK', '90', 'NOK', 'Shop');
    await syncNow([numeric]);
    await syncNow([raw('enc!!abc', 1, 'BOOK', '90', 'NOK', 'Shop, Main Street')]);
    expect(refs()).toEqual(['enc!!abc']);
    await syncNow([numeric]);
    expect(refs()).toEqual(['enc!!abc']);
    act(() => latest!.setDailyTransactions(latest!.dailyTransactions.flatMap((t) => {
      if (t.id !== id('enc!!abc')) return [t];
      return how === 'edits' ? [{ ...t, amount: 30 }] : [];
    })));
    await save();
    await syncNow([numeric]);
    expect(refs()).toEqual(how === 'edits' ? ['enc!!abc'] : []);
  });

  it('keeps a dropped twin with an old bare id away', async () => {
    const bare = { id: 'eb-ref1', date: day(1), description: 'Shop', amount: 90, kind: 'expense' as const, account: ACCOUNT };
    act(() => latest!.setDailyTransactions([...latest!.dailyTransactions, bare]));
    await save();
    for (let i = 0; i < 2; i += 1) {
      await syncNow([raw('ref1', 1, 'BOOK', '90')]);
      expect(refs()).toEqual(['ref1']);
    }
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

  it('shows the failure when a save stalls', async () => {
    hold = true;
    act(() => latest!.setPayday(29));
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(latest!.saveFailed).toBe(true);
  });

  it('gives up on a stalled save, "Sync now" does not hang, and the retry is not a 409 when it had committed', async () => {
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

describe('second review', () => {
  it('a retry that never reached the server still names the earlier save that did commit', async () => {
    hold = true; // committed, but the answer never comes
    act(() => latest!.setPayday(60));
    await settle();
    act(() => latest!.setPayday(61));
    hold = false;
    offline = true; // the first retry never reaches the server
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(latest!.saveFailed).toBe(true);
    offline = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(posts.map((p) => p.status)).not.toContain(409);
    expect(server.blob.payday).toBe(61);
    expect(latest!.payday).toBe(61);
  });

  it('a reload the app starts itself saves first, and still asks to stay when that save fails', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    act(() => latest!.setPayday(62));
    await act(async () => { await reloadApp(); });
    expect(server.blob.payday).toBe(62);
    expect(reload).toHaveBeenCalled();
    offline = true;
    act(() => latest!.setPayday(63));
    await act(async () => { await reloadApp(); });
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    reload.mockRestore();
  });

  it('never sends the same big payload twice on hide, pagehide and beforeunload', async () => {
    hold = true;
    act(() => latest!.setDailyTransactions(Array.from({ length: 800 }, (_, i) => row(200 + i))));
    setVisibility('hidden');
    await tick();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    await tick();
    expect(posts).toHaveLength(1);
  });

  it('"Sync now" with an edit in the debounce after another write shows the rows at once', async () => {
    remoteWrite({ savingsTargetPercent: 35 });
    const prevRev = server.rev;
    const txs = [...(server.blob.dailyTransactions as DailyTransaction[]), row(3)];
    remoteWrite({ dailyTransactions: txs });
    act(() => latest!.setPayday(64));
    await act(async () => { await latest!.applyBankSync(txs, server.rev, prevRev); });
    expect(latest!.dailyTransactions.some((t) => t.id === 'eb-3')).toBe(true);
    expect(latest!.savingsTargetPercent).toBe(35);
    expect(latest!.dataMerged).toEqual({ conflicts: [] });
    expect(server.blob.savingsTargetPercent).toBe(35);
  });

  it('does not adopt its own save in flight as another writer\'s', async () => {
    hold = true;
    act(() => latest!.setPayday(65));
    await settle();
    // The edit is undone while its save is out; the server already holds 65.
    act(() => latest!.setPayday(1));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await tick();
    expect(latest!.payday).toBe(1);
    hold = false;
    release();
    await settle();
    expect(latest!.payday).toBe(1);
    expect(server.blob.payday).toBe(1);
  });

  it('an edit made while a replaced save is still out goes out after the newer save', async () => {
    hold = true;
    act(() => latest!.setPayday(70));
    await settle(); // save A, held
    act(() => latest!.setPayday(71));
    setVisibility('hidden');
    await tick(); // save B replaces A, held
    setVisibility('visible');
    act(() => latest!.setPayday(72));
    await settle(); // waits for B
    hold = false;
    releaseAt(1); // B answers; A never does
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(server.blob.payday).toBe(72);
    expect(latest!.saveFailed).toBe(false);
  });
});

describe('third review', () => {
  it('an edit undone after its save committed without an answer is still saved', async () => {
    hold = true; // 65 commits, the answer never comes
    act(() => latest!.setPayday(65));
    await settle();
    act(() => latest!.setPayday(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    hold = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(server.blob.payday).toBe(1);
    expect(latest!.saveFailed).toBe(false);
  });

  it('an edit undone while its save is in flight is sent when the page closes', async () => {
    hold = true;
    act(() => latest!.setPayday(65));
    await settle();
    act(() => latest!.setPayday(1));
    window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    await tick();
    expect(server.blob.payday).toBe(1);
  });

  it('an import made while a save is in flight is still sent as an import', async () => {
    hold = true;
    act(() => latest!.setPayday(66));
    await settle();
    act(() => latest!.importAll({ savingsTargetPercent: 44 }));
    hold = false;
    release();
    await settle();
    expect(server.blob.savingsTargetPercent).toBe(44);
    expect(posts.at(-1)!.source).toBe('import');
  });

  it('"Sync now" waiting on a save keeps rows deleted or edited meanwhile', async () => {
    hold = true;
    act(() => latest!.setPayday(67));
    await settle(); // committed at the next rev, answer held
    const prevRev = server.rev;
    const txs = [...(server.blob.dailyTransactions as DailyTransaction[]), row(9)];
    remoteWrite({ dailyTransactions: txs }); // the sync, on top of that save
    let synced = false;
    void latest!.applyBankSync(txs, server.rev, prevRev).then(() => { synced = true; });
    act(() => latest!.setDailyTransactions(latest!.dailyTransactions
      .filter((t) => t.id !== 't1')
      .map((t) => (t.id === 't2' ? { ...t, description: 'Edited' } : t))));
    await settle();
    hold = false;
    release();
    await settle();
    await settle();
    expect(synced).toBe(true);
    const ids = latest!.dailyTransactions.map((t) => t.id);
    expect(ids).not.toContain('t1');
    expect(ids).toContain('eb-9');
    expect(latest!.dailyTransactions.find((t) => t.id === 't2')!.description).toBe('Edited');
    expect(posts.map((p) => p.status)).not.toContain(409);
    const saved = server.blob.dailyTransactions as DailyTransaction[];
    expect(saved.map((t) => t.id)).not.toContain('t1');
    expect(saved.find((t) => t.id === 't2')!.description).toBe('Edited');
  });
});

describe('fourth review', () => {
  it('"Sync now" keeps a row edited before the sync answered, and takes the synced version of unchanged rows', async () => {
    act(() => latest!.setDailyTransactions(latest!.dailyTransactions
      .map((t) => (t.id === 't2' ? { ...t, description: 'Edited' } : t))));
    // The sync ran on the server copy, which has the old t2 and a stamped t3.
    const prevRev = server.rev;
    const txs = (server.blob.dailyTransactions as DailyTransaction[])
      .map((t) => (t.id === 't3' ? { ...t, accountType: 'loan' } : t))
      .concat(row(11));
    remoteWrite({ dailyTransactions: txs });
    await act(async () => { await latest!.applyBankSync(txs, server.rev, prevRev); });
    await settle();
    const byId = new Map(latest!.dailyTransactions.map((t) => [t.id, t]));
    expect(byId.get('t2')!.description).toBe('Edited');
    expect(byId.get('t3')!.accountType).toBe('loan');
    expect(byId.has('eb-11')).toBe(true);
    expect((server.blob.dailyTransactions as DailyTransaction[]).find((t) => t.id === 't2')!.description).toBe('Edited');
  });

  // A save is out, and the sync is written on top of it: the tab waits for it.
  const syncOnTopOfHeldSave = async () => {
    hold = true;
    act(() => latest!.setPayday(90));
    await settle();
    const prevRev = server.rev;
    const txs = [...(server.blob.dailyTransactions as DailyTransaction[]), row(12)];
    remoteWrite({ dailyTransactions: txs });
    void latest!.applyBankSync(txs, server.rev, prevRev);
  };

  it('an app reload during that wait saves the newest edit on the synced rev first', async () => {
    await syncOnTopOfHeldSave();
    act(() => latest!.setPayday(91));
    let paydayAtReload: unknown = null;
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => { paydayAtReload = server.blob.payday; });
    let reloaded = false;
    void reloadApp().then(() => { reloaded = true; });
    await tick();
    hold = false;
    release();
    await settle();
    expect(reloaded).toBe(true);
    expect(paydayAtReload).toBe(91);
    expect(posts.map((p) => p.status)).not.toContain(409);
    reload.mockRestore();
  });

  it('hiding the tab during that wait does not send the edit on the old rev', async () => {
    await syncOnTopOfHeldSave();
    act(() => latest!.setPayday(92));
    setVisibility('hidden');
    await tick();
    setVisibility('visible');
    hold = false;
    release();
    await settle();
    await settle();
    expect(posts.map((p) => p.status)).not.toContain(409);
    expect(server.blob.payday).toBe(92);
    expect(latest!.payday).toBe(92);
  });

  it('gives a big body more time before a save counts as failed', async () => {
    hold = true;
    const big = Array.from({ length: 2000 }, (_, i) => ({ ...row(1000 + i), description: 'x'.repeat(1500) }));
    act(() => latest!.setDailyTransactions(big));
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(latest!.saveFailed).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(70_000); });
    expect(latest!.saveFailed).toBe(true);
  });
});

describe('merge on 409', () => {
  const goal = (id: string): Goal => ({ id, name: `Mål ${id}`, target: 10_000, source: 'manual', manualCurrent: 0 });
  const goalIds = (goals: unknown) => (goals as Goal[]).map((g) => g.id);

  it('"Sync now" after another write keeps the unsaved payday edit and the other write, with the green notice', async () => {
    remoteWrite({ savingsTargetPercent: 35 });
    const prevRev = server.rev;
    const txs = [...(server.blob.dailyTransactions as DailyTransaction[]), row(20)];
    remoteWrite({ dailyTransactions: txs });
    act(() => latest!.setPayday(20));
    await act(async () => { await latest!.applyBankSync(txs, server.rev, prevRev); });
    await settle();
    expect(server.blob.payday).toBe(20);
    expect(server.blob.savingsTargetPercent).toBe(35);
    expect((server.blob.dailyTransactions as DailyTransaction[]).some((t) => t.id === 'eb-20')).toBe(true);
    expect(latest!.payday).toBe(20);
    expect(latest!.savingsTargetPercent).toBe(35);
    expect(latest!.dataMerged).toEqual({ conflicts: [] });
    expect(latest!.dataReloaded).toBe(false);
  });

  it('two clients editing different fields: both edits stay', async () => {
    act(() => latest!.setPayday(20));
    remoteWrite({ goals: [...((server.blob.goals as Goal[] | undefined) ?? []), goal('phone')] });
    await settle();
    await settle();
    expect(posts.map((p) => p.status)).toEqual([409, 200]);
    expect(server.blob.payday).toBe(20);
    expect(goalIds(server.blob.goals)).toContain('phone');
    expect(latest!.payday).toBe(20);
    expect(goalIds(latest!.goals)).toContain('phone');
    expect(latest!.dataMerged).toEqual({ conflicts: [] });
  });

  it('the same field edited differently keeps the server value and names its page; the rest is saved', async () => {
    act(() => latest!.setPayday(20));
    act(() => latest!.setSavingsTargetPercent(25));
    remoteWrite({ payday: 7 });
    await settle();
    await settle();
    expect(server.blob.payday).toBe(7);
    expect(server.blob.savingsTargetPercent).toBe(25);
    expect(latest!.payday).toBe(7);
    expect(latest!.dataMerged).toEqual({ conflicts: ['payday'] });
    expect(navKeysForFields(latest!.dataMerged!.conflicts)).toEqual(['salary']);
  });

  it('a warning about a lost edit stays when a later merge is clean', async () => {
    act(() => latest!.setPayday(20));
    remoteWrite({ payday: 7 });
    await settle();
    await settle();
    expect(latest!.dataMerged).toEqual({ conflicts: ['payday'] });
    // Later, a clean merge (different fields on each side).
    act(() => latest!.setSavingsTargetPercent(25));
    remoteWrite({ goals: [...((server.blob.goals as Goal[] | undefined) ?? []), goal('later')] });
    await settle();
    await settle();
    expect(server.blob.savingsTargetPercent).toBe(25);
    expect(latest!.dataMerged).toEqual({ conflicts: ['payday'] });
  });

  it('merges again when a third writer saves during the merged save', async () => {
    act(() => latest!.setPayday(20));
    remoteWrite({ goals: [...((server.blob.goals as Goal[] | undefined) ?? []), goal('phone')] });
    beforePost = (n) => { if (n === 1) remoteWrite({ savingsTargetPercent: 35 }); };
    await settle();
    await settle();
    // The merged save, then at most the follow-up of the month's snapshot.
    expect(posts.slice(0, 3).map((p) => p.status)).toEqual([409, 409, 200]);
    expect(posts.slice(3).map((p) => p.status)).not.toContain(409);
    expect(server.blob.payday).toBe(20);
    expect(server.blob.savingsTargetPercent).toBe(35);
    expect(goalIds(server.blob.goals)).toContain('phone');
    expect(latest!.dataMerged).toEqual({ conflicts: [] });
  });

  it('after three merged saves are refused in a row, takes the server copy as before', async () => {
    act(() => latest!.setPayday(20));
    remoteWrite({ savingsTargetPercent: 30 });
    beforePost = (n) => { if (n >= 1 && n <= 3) remoteWrite({ savingsTargetPercent: 30 + n }); };
    await settle();
    await settle();
    expect(posts.slice(0, 4).map((p) => p.status)).toEqual([409, 409, 409, 409]);
    expect(posts.slice(4).map((p) => p.status)).not.toContain(409);
    expect(server.blob.payday).toBe(1);
    expect(latest!.payday).toBe(1);
    expect(latest!.savingsTargetPercent).toBe(33);
    expect(latest!.dataReloaded).toBe(true);
    expect(latest!.dataMerged).toBeNull();
    // The next edit saves as usual.
    act(() => latest!.setPayday(22));
    await settle();
    expect(posts.at(-1)!.status).toBe(200);
    expect(server.blob.payday).toBe(22);
  });

  it('a 409 with no edits left to keep takes the server copy and says so', async () => {
    remoteWrite({ savingsTargetPercent: 35 });
    hold = true;
    act(() => latest!.setPayday(65));
    await settle(); // refused (409), answer held
    act(() => latest!.setPayday(1)); // the edit is undone
    hold = false;
    release();
    await settle();
    expect(posts.map((p) => p.status)).toEqual([409]);
    expect(latest!.savingsTargetPercent).toBe(35);
    expect(latest!.payday).toBe(1);
    expect(latest!.dataReloaded).toBe(true);
    expect(latest!.dataMerged).toBeNull();
  });

  it('a refused import is not merged: the server copy is taken and the notice shown', async () => {
    act(() => latest!.importAll({ payday: 21 }));
    remoteWrite({ savingsTargetPercent: 35 });
    await settle();
    await settle();
    expect(posts[0].status).toBe(409);
    expect(server.blob.payday).toBe(1);
    expect(latest!.payday).toBe(1);
    expect(latest!.savingsTargetPercent).toBe(35);
    expect(latest!.dataReloaded).toBe(true);
    expect(latest!.dataMerged).toBeNull();
  });

  it('a row synced by "Sync now" and deleted before the next save stays deleted after a 409', async () => {
    const prevRev = server.rev;
    const txs = [...(server.blob.dailyTransactions as DailyTransaction[]), row(30)];
    remoteWrite({ dailyTransactions: txs });
    await act(async () => { await latest!.applyBankSync(txs, server.rev, prevRev); });
    act(() => latest!.setDailyTransactions(latest!.dailyTransactions.filter((t) => t.id !== 'eb-30')));
    remoteWrite({ savingsTargetPercent: 35 });
    await settle();
    await settle();
    expect((server.blob.dailyTransactions as DailyTransaction[]).map((t) => t.id)).not.toContain('eb-30');
    expect(server.blob.deletedBankIds).toContain('eb-30');
    expect(server.blob.savingsTargetPercent).toBe(35);
    expect(latest!.dailyTransactions.map((t) => t.id)).not.toContain('eb-30');
  });

  it('bank rows deleted on both sides stay deleted: both tombstones are kept', async () => {
    const withRows = [...(server.blob.dailyTransactions as DailyTransaction[]), row(40), row(41)];
    remoteWrite({ dailyTransactions: withRows });
    act(() => { window.dispatchEvent(new Event('focus')); });
    await settle();
    await settle(); // the auto-categorized rows are saved
    expect(latest!.dailyTransactions.map((t) => t.id)).toContain('eb-41');
    posts = [];
    act(() => latest!.setDailyTransactions(latest!.dailyTransactions.filter((t) => t.id !== 'eb-40')));
    remoteWrite({
      dailyTransactions: (server.blob.dailyTransactions as DailyTransaction[]).filter((t) => t.id !== 'eb-41'),
      deletedBankIds: [...((server.blob.deletedBankIds as string[] | undefined) ?? []), 'eb-41'],
    });
    await settle();
    await settle();
    expect(posts[0].status).toBe(409);
    expect(server.blob.deletedBankIds).toEqual(expect.arrayContaining(['eb-40', 'eb-41']));
    const ids = (server.blob.dailyTransactions as DailyTransaction[]).map((t) => t.id);
    expect(ids).not.toContain('eb-40');
    expect(ids).not.toContain('eb-41');
    expect(latest!.dataMerged).toEqual({ conflicts: [] });
  });

  it('does not merge while a save of ours has no answer: it may have committed', async () => {
    hold = true; // S1 adds the row and commits, but its answer never comes
    act(() => latest!.setDailyTransactions([...latest!.dailyTransactions, row(50)]));
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(latest!.saveFailed).toBe(true);
    hold = false;
    act(() => latest!.setDailyTransactions(latest!.dailyTransactions.filter((t) => t.id !== 'eb-50')));
    remoteWrite({ savingsTargetPercent: 35 });
    await settle();
    await settle();
    expect(posts.map((p) => p.status)).toContain(409);
    expect(latest!.dataMerged).toBeNull();
    expect(latest!.dataReloaded).toBe(true);
    expect(latest!.savingsTargetPercent).toBe(35);
  });

  it('a fixed expense edited here and a budget on the server: both kept, and this month\'s snapshot is computed again', async () => {
    const month = currentMonthKey();
    type Snap = { fixedExpenses: { id: string; amount: number }[]; categoryBudgets: Record<string, number> };
    act(() => latest!.setFixedExpenses(latest!.fixedExpenses.map((e) => (e.id === 'f2' ? { ...e, amount: 999 } : e))));
    // The other client's edit also rewrote this month's snapshot.
    const snaps = server.blob.balanceSnapshots as Record<string, Snap>;
    const budgets = { groceries: 7000, dining: 2500 };
    remoteWrite({ categoryBudgets: budgets, balanceSnapshots: { ...snaps, [month]: { ...snaps[month], categoryBudgets: budgets } } });
    await settle();
    await settle();
    expect(latest!.dataMerged).toEqual({ conflicts: [] });
    expect(server.blob.categoryBudgets).toEqual(budgets);
    expect((server.blob.fixedExpenses as { id: string; amount: number }[]).find((e) => e.id === 'f2')!.amount).toBe(999);
    const snap = (server.blob.balanceSnapshots as Record<string, Snap>)[month];
    expect(snap.categoryBudgets).toEqual(budgets);
    expect(snap.fixedExpenses.find((e) => e.id === 'f2')!.amount).toBe(999);
  });

  it('this month\'s net worth is computed again after a merge took the server\'s value', async () => {
    const month = currentMonthKey();
    act(() => latest!.updateAsset('bufferAccount', (latest!.assets.bufferAccount ?? 0) + 50_000));
    await tick();
    const mineNetWorth = latest!.netWorthHistory[month];
    remoteWrite({ categoryBudgets: { groceries: 7000, dining: 2500 } });
    await settle();
    await settle();
    expect(latest!.dataMerged).toEqual({ conflicts: [] });
    expect(latest!.netWorthHistory[month]).toBe(mineNetWorth);
    expect((server.blob.netWorthHistory as Record<string, number>)[month]).toBe(mineNetWorth);
  });

  it('this month\'s net worth is computed again on return when the merge happened while a past month was shown', async () => {
    const month = currentMonthKey();
    const now = new Date();
    act(() => latest!.setCurrentMonth(new Date(now.getFullYear(), now.getMonth() - 2, 1)));
    await tick();
    act(() => latest!.updateAsset('bufferAccount', (latest!.assets.bufferAccount ?? 0) + 50_000));
    await tick();
    remoteWrite({ categoryBudgets: { groceries: 7000, dining: 2500 } });
    await settle();
    await settle();
    act(() => latest!.setCurrentMonth(now));
    await settle();
    expect(latest!.netWorthHistory[month]).toBe(netWorthSnapshotValue(latest!.assets, latest!.debts));
  });

  it('a net worth that is not a number is never stored and does not loop', async () => {
    const month = currentMonthKey();
    const before = latest!.netWorthHistory[month];
    act(() => latest!.updateAsset('bufferAccount', Number.NaN));
    await settle();
    expect(Number.isNaN(netWorthSnapshotValue(latest!.assets, latest!.debts))).toBe(true);
    expect(latest!.netWorthHistory[month]).toBe(before);
  });

  it('a restore started here is not merged with a pending edit: the server keeps the restored copy', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    act(() => latest!.setPayday(77)); // still in the debounce
    // RestorePointsCard: flag, then the restore writes an older copy on the server.
    setServerReplacing(true);
    remoteWrite({ savingsTargetPercent: 44 });
    await act(async () => { await reloadApp(); });
    await settle();
    expect(reload).toHaveBeenCalled();
    expect(posts[0].status).toBe(409);
    expect(server.blob.payday).toBe(1);
    expect(server.blob.savingsTargetPercent).toBe(44);
    expect(latest!.dataMerged).toBeNull();
    reload.mockRestore();
  });

  it.each(['restore', 'undo', 'import', null, 'something-new'])('a 409 after a %s write elsewhere takes the server copy, no merge', async (src) => {
    act(() => latest!.setPayday(20));
    remoteWrite({ savingsTargetPercent: 44 });
    currentSource = src;
    await settle();
    await settle();
    expect(posts[0].status).toBe(409);
    expect(server.blob.payday).toBe(1);
    expect(latest!.payday).toBe(1);
    expect(latest!.savingsTargetPercent).toBe(44);
    expect(latest!.dataMerged).toBeNull();
    expect(latest!.dataReloaded).toBe(true);
  });

  it('a copy without the fields the app fills in is no change: the real edit here survives', async () => {
    act(() => latest!.setFixedExpenses(latest!.fixedExpenses.map((e) => (e.id === 'f2' ? { ...e, amount: 999 } : e))));
    // Another writer saves a copy without fields the app fills with defaults
    // on load, and adds a goal.
    const pension = { ...(server.blob.pension as Record<string, unknown>) };
    expect(pension.pkbBalance).toBe(0); // the default
    delete pension.pkbBalance;
    server = { blob: { ...server.blob, pension, goals: [...((server.blob.goals as Goal[] | undefined) ?? []), goal('phone')] }, rev: server.rev + 1 };
    lastAppSave = null;
    await settle();
    await settle();
    expect(posts[0].status).toBe(409);
    expect(latest!.dataMerged).toEqual({ conflicts: [] });
    expect((server.blob.fixedExpenses as { id: string; amount: number }[]).find((e) => e.id === 'f2')!.amount).toBe(999);
    expect(goalIds(server.blob.goals)).toContain('phone');
  });
});

describe('catch-up questions on one loan', () => {
  const back = (n: number) => addMonthsKey(currentMonthKey(), -n);
  const loanBlob = () => ({
    ...fullFixture(), savings: [], savingsAllocations: [], automationEnabled: true,
    debts: [{ id: 'loan', name: 'Loan', type: 'consumer', balance: 100_000, rate: 12, minPayment: 2000 }],
    fixedExpenses: ['A', 'B'].map((id, i) => ({
      id, name: id, amount: [900, 600][i], type: 'fixed', destinationKind: 'debt', debtId: 'loan', lastPostedMonth: back(3),
    })),
  });
  const open = async (blob?: Record<string, unknown>) => {
    act(() => root.unmount());
    if (blob) remoteWrite(blob);
    root = createRoot(host);
    await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
    await settle();
  };
  const questions = () => latest!.pendingCatchups.map((p) => p.expenseId);
  const owed = () => (server.blob.debts as { balance: number }[])[0].balance;
  const stamps = () => (server.blob.fixedExpenses as { lastPostedMonth: string }[]).map((e) => e.lastPostedMonth);
  // 100 000 at 1 % a month, 1500 paid in each of three months.
  const CAUGHT_UP = Math.round([1, 2, 3].reduce((bal) => bal * 1.01 - 1500, 100_000));

  it('save nothing until the last answer, then everything in one save', async () => {
    await open(loanBlob());
    const before = structuredClone(server.blob);
    posts = [];
    act(() => latest!.confirmCatchup('A'));
    await settle();
    expect(questions()).toEqual(['B']);
    expect(posts).toEqual([]);
    act(() => latest!.confirmCatchup('B'));
    await settle();
    expect(questions()).toEqual([]);
    expect(posts.map((p) => p.status)).toEqual([200]);
    expect(owed()).toBe(CAUGHT_UP);
    expect(stamps()).toEqual([back(0), back(0)]);
    // One revision to undo: the blob before it asks both questions again.
    await open(before);
    expect(questions()).toEqual(['A', 'B']);
    expect(owed()).toBe(100_000);
  });

  it('ask again after a reload in the middle', async () => {
    await open(loanBlob());
    act(() => latest!.declineCatchup('A'));
    await settle();
    await open();
    expect(questions()).toEqual(['A', 'B']);
    expect(owed()).toBe(100_000);
  });

  it('start from a balance changed between two answers, and ask again about a changed expense', async () => {
    await open(loanBlob());
    act(() => latest!.confirmCatchup('A'));
    act(() => latest!.setDebts(latest!.debts.map((d) => ({ ...d, balance: 50_000 }))));
    await settle();
    expect(questions()).toEqual(['B']);
    act(() => latest!.setFixedExpenses(latest!.fixedExpenses.map((e) => (e.id === 'A' ? { ...e, amount: 1900 } : e))));
    await settle();
    expect(questions()).toEqual(['A', 'B']);
    act(() => latest!.confirmCatchup('A'));
    act(() => latest!.confirmCatchup('B'));
    await settle();
    expect(owed()).toBe(Math.round([1, 2, 3].reduce((bal) => bal * 1.01 - 2500, 50_000)));
  });

  it('a question that goes away after the others were answered leaves one to answer, not a loop', async () => {
    const blob = loanBlob();
    const third = { ...blob.fixedExpenses[1], id: 'C', name: 'C', amount: 300 };
    await open({ ...blob, fixedExpenses: [...blob.fixedExpenses, third] });
    act(() => latest!.confirmCatchup('A'));
    act(() => latest!.confirmCatchup('B'));
    await settle();
    expect(questions()).toEqual(['C']);
    act(() => latest!.setFixedExpenses(latest!.fixedExpenses.filter((e) => e.id !== 'C')));
    await settle();
    expect(questions()).toHaveLength(1);
    act(() => latest!.confirmCatchup(questions()[0]));
    await settle();
    expect(questions()).toEqual([]);
    expect(owed()).toBe(CAUGHT_UP);
  });

  it('are asked in a tab left open into a new month, before anything can be edited', async () => {
    const soon = loanBlob();
    await open({ ...soon, fixedExpenses: soon.fixedExpenses.map((e, i) => ({ ...e, lastPostedMonth: i ? back(0) : back(1) })) });
    expect(questions()).toEqual([]);
    const now = new Date();
    vi.setSystemTime(new Date(now.getFullYear(), now.getMonth() + 2, 2));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await settle();
    expect(questions()).toEqual(['A', 'B']);
  });

  // One payment a month on the loan, posted this month; the clock then moves to the next month.
  const nextMonth = async (setup: () => void | (() => void)) => {
    const b = loanBlob();
    await open({ ...b, fixedExpenses: b.fixedExpenses.map((e) => ({ ...e, lastPostedMonth: back(0) })) });
    const undo = setup();
    const now = new Date();
    vi.setSystemTime(new Date(now.getFullYear(), now.getMonth() + 1, 2));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await settle();
    return undo;
  };

  it('a new month posts nothing under an open dialog, and posts when the last one closes', async () => {
    const close: (() => void)[] = [];
    await nextMonth(() => {
      close.push(dialogOpened(), dialogOpened());
      // Another client's edit comes in under the dialog: that is no reason to post either.
      remoteWrite({ savingsTargetPercent: 33 });
    });
    expect(latest!.savingsTargetPercent).toBe(33);
    expect(latest!.debts[0].balance).toBe(100_000);
    act(() => close[0]());
    await settle();
    expect(owed()).toBe(100_000);
    act(() => close[1]());
    await settle();
    await settle();
    expect(owed()).toBe(Math.round(100_000 * 1.01 - 1500));
  });

  it('a new month still posts when the server never answered a check', async () => {
    await nextMonth(() => {
      fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
        init!.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }));
    });
    expect(owed()).toBe(100_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await settle();
    expect(owed()).toBe(Math.round(100_000 * 1.01 - 1500));
  });

  it('a new month another client already posted is taken over, not posted again', async () => {
    await nextMonth(() => {
      const next = addMonthsKey(currentMonthKey(), 1);
      remoteWrite({
        debts: (server.blob.debts as object[]).map((d) => ({ ...d, balance: 99_000 })),
        fixedExpenses: (server.blob.fixedExpenses as object[]).map((e) => ({ ...e, lastPostedMonth: next })),
      });
      posts = [];
    });
    expect(latest!.debts[0].balance).toBe(99_000);
    expect(owed()).toBe(99_000);
    expect(posts.filter((p) => p.status === 409)).toEqual([]);
  });
});
