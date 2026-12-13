import { describe, it, expect } from 'vitest';
import type { Assets, BalanceSnapshot, Goal } from '../context/FinanceContext';
import { goalCurrentValue, goalSourceSeries } from './goalProgress';
import { netWorthFromSnapshot } from './netWorth';

const goal = (over: Partial<Goal>): Goal => ({ id: 'g', name: 'G', target: 1000, source: 'manual', ...over });
const snap = (assets: Record<string, unknown>, debts?: { balance: number }[]): BalanceSnapshot =>
  ({ assets, debts } as unknown as BalanceSnapshot);
const assets = { portfolio: 700, bufferAccount: 180, bsu: 0, savingsAccounts: [{ id: 's1', name: 'S', balance: 20 }] } as unknown as Assets;

describe('goalCurrentValue', () => {
  it('reads each source, and net worth (after all debt) for a net-worth goal', () => {
    expect(goalCurrentValue(goal({ source: 'portfolio' }), assets, 5)).toBe(700);
    expect(goalCurrentValue(goal({ source: 'bufferAccount' }), assets, 5)).toBe(180);
    expect(goalCurrentValue(goal({ source: 'savingsAccount', savingsAccountId: 's1' }), assets, 5)).toBe(20);
    expect(goalCurrentValue(goal({ source: 'totalEquity' }), assets, 1450)).toBe(1450);
    expect(goalCurrentValue(goal({ source: 'manual', manualCurrent: 42 }), assets, 5)).toBe(42);
  });
});

describe('goalSourceSeries', () => {
  const snapshots = {
    '2026-11': snap({ portfolio: 600, bufferAccount: 150 }, [{ balance: 100 }]),
    '2026-10': snap({ portfolio: 500, bufferAccount: 140 }, [{ balance: 50 }]),
  };

  it('gives a pace series for every tracked source, in month order', () => {
    expect(goalSourceSeries(goal({ source: 'portfolio' }), snapshots)).toEqual([
      { monthKey: '2026-10', value: 500 }, { monthKey: '2026-11', value: 600 },
    ]);
    expect(goalSourceSeries(goal({ source: 'bufferAccount' }), snapshots).map(p => p.value)).toEqual([140, 150]);
  });

  it('measures a net-worth goal after debt, like its current value', () => {
    expect(goalSourceSeries(goal({ source: 'totalEquity' }), snapshots).map(p => p.value))
      .toEqual([netWorthFromSnapshot(snapshots['2026-10']), netWorthFromSnapshot(snapshots['2026-11'])]);
  });

  it('has no series for a manual goal', () => {
    expect(goalSourceSeries(goal({ source: 'manual' }), snapshots)).toEqual([]);
  });
});
