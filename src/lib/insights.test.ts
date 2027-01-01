import { describe, it, expect } from 'vitest';
import type { DailyTransaction } from '../context/FinanceContext';
import { topSpendInsight } from './insights';

const tx = (over: Partial<DailyTransaction>): DailyTransaction => ({
  id: Math.random().toString(36),
  date: '2026-07-05',
  description: 'x',
  amount: 100,
  kind: 'expense',
  ...over,
});

const PRIOR = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];

describe('topSpendInsight', () => {
  it('returns null when there is no spend anywhere', () => {
    expect(topSpendInsight([], '2026-07', PRIOR)).toBeNull();
  });

  it('surfaces a category that dropped well below its trailing average', () => {
    const txs: DailyTransaction[] = [
      // groceries ~1000/mo for six months, then 500 this month → 50% less
      ...PRIOR.map((m) => tx({ date: `${m}-10`, amount: 1000, category: 'groceries' })),
      tx({ date: '2026-07-10', amount: 500, category: 'groceries' }),
    ];
    const r = topSpendInsight(txs, '2026-07', PRIOR)!;
    expect(r.kind).toBe('category-delta');
    expect(r.category).toBe('groceries');
    expect(r.direction).toBe('less');
    expect(r.pct).toBe(50);
    expect(r.amount).toBe(500);
  });

  it('picks the biggest deviation when several categories move', () => {
    const txs: DailyTransaction[] = [
      ...PRIOR.map((m) => tx({ date: `${m}-10`, amount: 1000, category: 'groceries' })),
      ...PRIOR.map((m) => tx({ date: `${m}-11`, amount: 1000, category: 'dining' })),
      tx({ date: '2026-07-10', amount: 1100, category: 'groceries' }), // +10%
      tx({ date: '2026-07-11', amount: 2000, category: 'dining' }),    // +100%
    ];
    const r = topSpendInsight(txs, '2026-07', PRIOR)!;
    expect(r.category).toBe('dining');
    expect(r.direction).toBe('more');
    expect(r.pct).toBe(100);
  });

  it('ignores tiny categories below the significance floor', () => {
    const txs: DailyTransaction[] = [
      ...PRIOR.map((m) => tx({ date: `${m}-10`, amount: 50, category: 'subscriptions' })),
      tx({ date: '2026-07-10', amount: 200, category: 'subscriptions' }), // 300% but avg < 300 kr
      ...PRIOR.map((m) => tx({ date: `${m}-12`, amount: 4000, category: 'housing' })),
      tx({ date: '2026-07-12', amount: 4000, category: 'housing' }),      // flat
    ];
    const r = topSpendInsight(txs, '2026-07', PRIOR);
    // subscriptions filtered (avg too small), housing flat → no category-delta;
    // total this month (4200) vs avg (4050) is within the delta floor → fallback.
    expect(r?.kind).toBe('top-category');
    expect(r?.category).toBe('housing');
  });

  it('flags a category that dropped out entirely this month', () => {
    const txs: DailyTransaction[] = [
      ...PRIOR.map((m) => tx({ date: `${m}-11`, amount: 400, category: 'transport' })),
      // no transport in July → 100% drop, the strongest swing
      ...PRIOR.map((m) => tx({ date: `${m}-10`, amount: 400, category: 'groceries' })),
      tx({ date: '2026-07-10', amount: 700, category: 'groceries' }), // +75%
    ];
    const r = topSpendInsight(txs, '2026-07', PRIOR)!;
    expect(r.category).toBe('transport');
    expect(r.direction).toBe('less');
    expect(r.pct).toBe(100);
  });

  it('falls back to the overall total when moves are spread thin across categories', () => {
    // Five categories each nudge up +150 (below the 200 kr per-category floor),
    // so none qualifies alone, but the total jump (+750) clears the floor.
    const cats = ['groceries', 'transport', 'dining', 'shopping', 'entertainment'] as const;
    const txs: DailyTransaction[] = [
      ...PRIOR.flatMap((m) => cats.map((c) => tx({ date: `${m}-10`, amount: 400, category: c }))),
      ...cats.map((c) => tx({ date: '2026-07-10', amount: 550, category: c })),
    ];
    const r = topSpendInsight(txs, '2026-07', PRIOR)!;
    expect(r.kind).toBe('total-delta');
    expect(r.direction).toBe('more');
    expect(r.amount).toBe(2750);
  });

  it('excludes income from spend math', () => {
    const txs: DailyTransaction[] = [
      ...PRIOR.map((m) => tx({ date: `${m}-10`, amount: 1000, category: 'groceries' })),
      tx({ date: '2026-07-10', amount: 1000, category: 'groceries' }),
      tx({ date: '2026-07-15', amount: 50000, category: 'income', kind: 'income' }),
    ];
    const r = topSpendInsight(txs, '2026-07', PRIOR);
    // groceries flat, income ignored → nothing notable → top-category groceries
    expect(r?.kind).toBe('top-category');
    expect(r?.category).toBe('groceries');
  });

  it('compares a month in progress with the same days of the earlier months', () => {
    // Dining ~1000 a month, all of it late in the month. On day 10 nothing has
    // been spent on dining yet; that is not "100 % less".
    const txs: DailyTransaction[] = [
      ...PRIOR.map((m) => tx({ date: `${m}-08`, amount: 1000, category: 'groceries' })),
      ...PRIOR.map((m) => tx({ date: `${m}-25`, amount: 1000, category: 'dining' })),
      tx({ date: '2026-07-08', amount: 1000, category: 'groceries' }),
    ];
    // Whole earlier months: the false drop.
    expect(topSpendInsight(txs, '2026-07', PRIOR)).toMatchObject({ kind: 'category-delta', category: 'dining', direction: 'less', pct: 100 });
    // Cut at day 10: groceries are flat, dining is not counted yet.
    const r = topSpendInsight(txs, '2026-07', PRIOR, 10);
    expect(r).toMatchObject({ kind: 'top-category', category: 'groceries' });
  });

  it('cuts the trailing total at the day too', () => {
    const txs: DailyTransaction[] = [
      ...PRIOR.map((m) => tx({ date: `${m}-05`, amount: 250, category: 'groceries' })),
      ...PRIOR.map((m) => tx({ date: `${m}-05`, amount: 250, category: 'transport' })),
      ...PRIOR.map((m) => tx({ date: `${m}-20`, amount: 2000, category: 'shopping' })),
      tx({ date: '2026-07-05', amount: 250, category: 'groceries' }),
      tx({ date: '2026-07-05', amount: 250, category: 'transport' }),
    ];
    // Up to day 10 the earlier months spent 500, the same as now.
    expect(topSpendInsight(txs, '2026-07', PRIOR, 10)?.kind).toBe('top-category');
  });

  it('counts a full month whose spending comes later than the day, as 0 up to that day', () => {
    // Day 2: six full months, only three of them with groceries this early.
    // 3000 kr over six months is 500, so 2000 is 300% more.
    const txs: DailyTransaction[] = [
      ...PRIOR.map((m) => tx({ date: `${m}-20`, amount: 8000, category: 'groceries' })),
      ...PRIOR.slice(3).map((m) => tx({ date: `${m}-02`, amount: 1000, category: 'groceries' })),
      tx({ date: '2025-12-28', amount: 100, category: 'groceries' }),
      tx({ date: '2026-07-02', amount: 2000, category: 'groceries' }),
    ];
    expect(topSpendInsight(txs, '2026-07', PRIOR, 2)).toMatchObject({ kind: 'category-delta', direction: 'more', pct: 300, months: 6 });
  });

  it('leaves out the month tracking started in, when it started after the day', () => {
    // The first row ever is 20 March: March has no data for its first two days.
    const txs: DailyTransaction[] = [
      tx({ date: '2026-03-20', amount: 8000, category: 'groceries' }),
      ...PRIOR.slice(3).map((m) => tx({ date: `${m}-02`, amount: 1000, category: 'groceries' })),
      tx({ date: '2026-07-02', amount: 2000, category: 'groceries' }),
    ];
    expect(topSpendInsight(txs, '2026-07', PRIOR, 2)).toMatchObject({ pct: 100, months: 3 });
    // Started on the day itself: the month is comparable.
    txs.push(tx({ date: '2026-03-02', amount: 1000, category: 'groceries' }));
    expect(topSpendInsight(txs, '2026-07', PRIOR, 2)).toMatchObject({ pct: 100, months: 4 });
  });

  it('leaves months without any spending out of the average', () => {
    const txs: DailyTransaction[] = [
      // Tracking started in April: 1000 a month since, and 1200 now is 20% more, not 140%.
      ...PRIOR.slice(3).map((m) => tx({ date: `${m}-10`, amount: 1000, category: 'groceries' })),
      tx({ date: '2026-07-10', amount: 1200, category: 'groceries' }),
    ];
    expect(topSpendInsight(txs, '2026-07', PRIOR)).toMatchObject({ kind: 'category-delta', pct: 20, months: 3 });
  });

  it('says only the largest category when fewer than three months have spending', () => {
    const txs: DailyTransaction[] = [
      ...PRIOR.slice(4).map((m) => tx({ date: `${m}-10`, amount: 1000, category: 'groceries' })),
      tx({ date: '2026-07-10', amount: 3000, category: 'groceries' }),
    ];
    expect(topSpendInsight(txs, '2026-07', PRIOR)).toMatchObject({ kind: 'top-category', category: 'groceries' });
  });
});
