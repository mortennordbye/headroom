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
  expect({ plan: left!.plan, spent: left!.spent, left: left!.left, daysLeft: left!.daysLeft, perDay: left!.perDay })
    .toEqual({ plan: mcp.canSpend, spent: mcp.spentSoFar, left: mcp.leftToSpend, daysLeft: mcp.daysLeft, perDay: mcp.perDayLeft });
  const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
  const f = left!.figures;
  const card = f && { ...f, value: plain(f.value), note: f.note && plain(f.note) };
  return { ...left!, sub: plain(left!.sub), card, mcp };
}

describe('useLeftToSpend', () => {
  it('in the month in progress: the plan less the spend outside the envelopes, per day left', async () => {
    const r = await show();
    expect(r).toMatchObject({ label: t.leftToSpend.title, spent: 2000, daysLeft: 20, over: false });
    expect(r.sub).toMatch(/^Brukt 2 000 kr · .+ kr per dag i 20 dager$/);
    expect(r.card).toMatchObject({ leftLabel: t.leftToSpend.leftNow, leftPct: (r.left / r.plan) * 100, note: null });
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
    expect(r.sub).toBe('Brukt 102 000 kr');
  });

  it('a past month shows what was left, or the plan when no purchase was recorded', async () => {
    const past = await show(undefined, { month: '2026-05' });
    expect(past).toMatchObject({ label: t.leftToSpend.titlePast, perDay: null });
    expect(past.sub).toMatch(/^Brukt [\d ]+ kr$/);
    expect(past.card).toMatchObject({ leftLabel: t.leftToSpend.titlePast });
    act(() => root.unmount());
    const empty = await show(b => { b.dailyTransactions.push(buy('pay', '2026-04-15', 40_000, { kind: 'income', category: 'income' })); }, { month: '2026-04' });
    expect(empty).toMatchObject({ label: t.leftToSpend.titlePlanPast, sub: t.leftToSpend.notRecorded, card: null });
  });

  it('a future month shows the plan, or what is left of it after a purchase dated ahead', async () => {
    const next = await show(undefined, { month: '2026-07' });
    expect(next).toMatchObject({ label: t.canSpend, spent: 0, daysLeft: 31, card: null });
    expect(next.sub).toMatch(/^[\d ]+ kr per dag i snitt$/);
    act(() => root.unmount());
    const ahead = await show(b => { b.dailyTransactions.push(buy('trip', '2026-07-20', 900)); }, { month: '2026-07' });
    expect(ahead).toMatchObject({ label: t.leftToSpend.title, spent: 900 });
    expect(ahead.sub).toMatch(/^Brukt 900 kr · [\d ]+ kr per dag i snitt$/);
  });

  it('without any purchase it shows the plan over the whole month', async () => {
    const r = await show(b => { b.dailyTransactions = []; });
    expect(r).toMatchObject({ label: t.canSpend, spent: 0, left: r.plan, daysLeft: 30 });
    expect(r.sub).toMatch(/^[\d ]+ kr per dag i snitt$/);
  });

  it('without income there is no plan, and the text gives the fixed costs and saving as the reason', async () => {
    const r = await show(b => { b.monthlyIncomes = { ...b.monthlyIncomes, [NOW]: 0 }; });
    expect(r).toMatchObject({ plan: 0, start: -r.shortfall, left: -r.shortfall - 2000, over: true, perDay: 0 });
    expect(r.card!.note).toMatch(/^Startet i minus: faste utgifter og sparing er [\d ]+ kr mer enn inntekten$/);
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

  it.each([
    ['fixed costs', 66_100, 6200, 13_884],
    ['a large transfer', 21_100, 51_200, 13_884],
    ['fixed costs, with no purchase', 66_100, 6200, 0],
  ])('gives the reason when the income does not cover the plan: %s', async (_, fixed, saving, spent) => {
    const r = await show(b => {
      b.monthlyIncomes = { ...b.monthlyIncomes, [NOW]: 55_000 };
      b.fixedExpenses = [{ id: 'f', name: 'Lån', amount: fixed, type: 'fixed' }];
      b.savings = [{ id: 's1', name: 'Buffer', amount: saving, mode: 'amount', destinationKind: 'bufferAccount' }];
      b.savingsAllocations = [];
      b.dailyTransactions = spent ? [buy('t', '2026-06-05', spent)] : [];
    });
    expect(r).toMatchObject({ plan: 0, left: spent ? -17_300 - spent : 0, over: spent > 0, shortfall: 17_300 });
    const why = 'aste utgifter og sparing er 17 300 kr mer enn inntekten';
    if (spent) expect(r.card).toMatchObject({ value: expect.stringMatching(/^.17 300 kr$/), leftPct: null, note: `Startet i minus: f${why}` });
    else expect(r).toMatchObject({ card: null, sub: `F${why}` });
  });

  it('does not count days for own transfers, outlays for the employer or an old purchase', async () => {
    const r = await show(b => {
      b.dailyTransactions = [
        buy('old', '2026-04-03', 300),
        buy('own', '2026-06-03', 4000, { description: 'Overføring egen konto' }),
        buy('out', '2026-06-04', 700, { segment: 'outlay' }),
      ];
    });
    expect(r).toMatchObject({ kind: 'plan', label: t.canSpend, daysLeft: 30 });
  });

  it('moves to the next day, and past new year, in a window left open', async () => {
    const at = async (date: Date) => {
      vi.setSystemTime(date);
      await act(async () => { window.dispatchEvent(new Event('focus')); await new Promise(r => setTimeout(r, 0)); });
    };
    await show();
    await at(new Date(2026, 11, 17, 23, 59));
    const blob = fullFixture();
    blob.dailyTransactions = [buy('t', '2026-12-05', 500)];
    act(() => ctx!.importAll(blob));
    act(() => ctx!.setCurrentMonth(new Date('2026-12-01T00:00:00')));
    expect(left).toMatchObject({ kind: 'now', daysLeft: 15 });
    await at(new Date(2026, 11, 18, 0, 1));
    expect(left).toMatchObject({ kind: 'now', daysLeft: 14 });
    await at(new Date(2026, 11, 31, 23, 59));
    expect(left).toMatchObject({ kind: 'now', daysLeft: 1 });
    await at(new Date(2027, 0, 1, 0, 1));
    expect(left).toMatchObject({ kind: 'past', daysLeft: 0 });
    act(() => ctx!.setCurrentMonth(new Date('2027-01-01T00:00:00')));
    expect(left).toMatchObject({ kind: 'now', daysLeft: 31 });
  });
});
