// @vitest-environment happy-dom
// "Left to spend" through the real FinanceProvider, next to the MCP get_budget
// figures for the same data: the app and the tool must give one answer.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance, type DailyTransaction, type ExportPayload } from '../context/FinanceContext';
import { fullFixture } from '../../mcp/fixture';
import { budgetMonth } from '../../mcp/deriveExtra';
import { translations } from '../i18n/translations';
import { useLeftToSpend } from './useLeftToSpend';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const NOW = '2026-06';

let ctx: ReturnType<typeof useFinance> | null = null;
let left: ReturnType<typeof useLeftToSpend> | null = null;
function Probe() {
  const c = useFinance();
  const l = useLeftToSpend();
  useEffect(() => { ctx = c; left = l; });
  return null;
}

let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // Never unstubbed: the provider retries its load on a timer, which can outlive the test.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  ctx = left = null;
});

const buy = (id: string, date: string, amount: number, o: Partial<DailyTransaction> = {}): DailyTransaction =>
  ({ id, date, description: 'Butikk', amount, category: 'other', kind: 'expense', ...o });

/** The app's figures for `month` on `day` of June 2026, checked against the MCP tool's. */
async function show(change: (blob: ExportPayload) => void = () => {}, { month = NOW, day = 11 } = {}) {
  const blob = fullFixture();
  blob.lang = 'nb';
  change(blob);
  vi.setSystemTime(new Date(2026, 5, day, 12));
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
  act(() => ctx!.importAll(blob));
  act(() => ctx!.setCurrentMonth(new Date(`${month}-01T00:00:00`)));
  const mcp = budgetMonth(blob, month, NOW, day).canSpend;
  expect({ plan: left!.plan, spent: left!.spent, left: left!.left })
    .toEqual({ plan: mcp.canSpend, spent: mcp.spentSoFar, left: mcp.leftToSpend });
  return { ...left!, sub: left!.sub.replace(/[\u00a0\u202f]/g, ' '), mcp };
}

describe('useLeftToSpend', () => {
  it('in the month in progress: the plan less the spend outside the envelopes, per day left', async () => {
    const r = await show();
    expect(r).toMatchObject({ label: t.leftToSpend.title, spent: 2000, daysLeft: 20, over: false });
    expect(r.perDay).toBe(r.mcp.perDayLeft);
    expect(r.sub).toMatch(/^av .+ kr · .+ kr per dag i 20 dager$/);
  });

  it('counts every day on the first, and says so on the last', async () => {
    expect((await show(undefined, { day: 1 })).daysLeft).toBe(30);
    act(() => root.unmount());
    const last = await show(undefined, { day: 30 });
    expect(last).toMatchObject({ daysLeft: 1, perDay: last.left });
    expect(last.sub).toContain(t.leftToSpend.lastDay);
  });

  it('is negative when overspent, with no amount per day', async () => {
    const r = await show(b => { b.dailyTransactions.push(buy('tv', '2026-06-09', 100_000)); });
    expect(r).toMatchObject({ label: t.leftToSpend.title, over: true, perDay: 0 });
    expect(r.sub).toMatch(/^Du har brukt mer enn planen på /);
  });

  it('a past month shows what was left, or the plan when no purchase was recorded', async () => {
    const past = await show(undefined, { month: '2026-05' });
    expect(past).toMatchObject({ label: t.leftToSpend.titlePast, perDay: null });
    expect(past.sub).toMatch(/^av [\d ]+ kr$/);
    act(() => root.unmount());
    const empty = await show(b => { b.dailyTransactions.push(buy('pay', '2026-04-15', 40_000, { kind: 'income', category: 'income' })); }, { month: '2026-04' });
    expect(empty).toMatchObject({ label: t.leftToSpend.titlePlanPast, sub: t.leftToSpend.notRecorded });
  });

  it('a future month shows the plan, or what is left of it after a purchase dated ahead', async () => {
    const next = await show(undefined, { month: '2026-07' });
    expect(next).toMatchObject({ label: t.canSpend, spent: 0, daysLeft: 31, perDay: next.mcp.perDayLeft });
    act(() => root.unmount());
    const ahead = await show(b => { b.dailyTransactions.push(buy('trip', '2026-07-20', 900)); }, { month: '2026-07' });
    expect(ahead).toMatchObject({ label: t.leftToSpend.title, spent: 900 });
  });

  it('without any purchase it shows the plan over the whole month', async () => {
    const r = await show(b => { b.dailyTransactions = []; });
    expect(r).toMatchObject({ label: t.canSpend, spent: 0, left: r.plan, daysLeft: 30 });
  });

  it('without income there is no plan, and every purchase is over it', async () => {
    const r = await show(b => { b.monthlyIncomes = { ...b.monthlyIncomes, [NOW]: 0 }; });
    expect(r).toMatchObject({ plan: 0, left: -2000, over: true, perDay: 0 });
  });

  it('takes the whole planned saving off, also the part no transfer is set up for', async () => {
    const set = (savings: ExportPayload['savings']) => (b: ExportPayload) => { b.savings = savings; b.savingsTargetPercent = 20; };
    const none = await show(set([]));
    act(() => root.unmount());
    const some = await show(set([{ id: 's1', name: 'Buffer', amount: 2000, mode: 'amount', destinationKind: 'bufferAccount' }]));
    expect(none.plan).toBeGreaterThan(0);
    expect(some.left).toBe(none.left);
  });

  it('counts only what overruns an envelope, and less with room rolled over from last month', async () => {
    const extra = buy('g2', '2026-06-09', 1200, { category: 'groceries' });
    expect((await show(b => { b.dailyTransactions.push(extra); })).spent).toBe(2200);
    act(() => root.unmount());
    const rolled = await show(b => {
      b.dailyTransactions.push(extra);
      const food = { ...b.fixedExpenses.find(e => e.id === 'f4')!, rollover: true };
      b.fixedExpenses = b.fixedExpenses.map(e => (e.id === 'f4' ? food : e));
      b.balanceSnapshots!['2026-05'] = { ...b.balanceSnapshots!['2026-06'], fixedExpenses: [food] };
    });
    expect(rolled.spent).toBe(2000);
  });
});
