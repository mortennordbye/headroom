import { describe, it, expect } from 'vitest';
import type { Assets, BalanceSnapshot, Debt, Pension } from '../context/FinanceContext';
import { DEFAULT_ASSETS, DEFAULT_PENSION } from './appDefaults';
import { lastChangedMonth } from './snapshots';
import {
  STALE_AFTER_MONTHS, balanceAges, growthSuggestion, isStale, trackedBalances, type TrackedBalance,
} from './balanceStaleness';

const snap = (portfolio: number | undefined, extra: Partial<BalanceSnapshot> = {}): BalanceSnapshot =>
  ({ assets: portfolio === undefined ? {} : { portfolio }, pension: {}, ...extra } as unknown as BalanceSnapshot);
const readPortfolio = (s: BalanceSnapshot) => s.assets?.portfolio;

describe('lastChangedMonth', () => {
  it('is the first month of the run that holds the live value', () => {
    const snaps = { '2026-06': snap(100), '2026-07': snap(200), '2026-08': snap(200), '2026-09': snap(200) };
    expect(lastChangedMonth(snaps, readPortfolio, 200, '2026-09')).toBe('2026-07');
  });

  it('is now when the live value is newer than the stored months', () => {
    const snaps = { '2026-07': snap(200), '2026-08': snap(200) };
    expect(lastChangedMonth(snaps, readPortfolio, 250, '2026-09')).toBe('2026-09');
  });

  it('is now when there is no history', () => {
    expect(lastChangedMonth({}, readPortfolio, 200, '2026-09')).toBe('2026-09');
  });

  it('steps over months that were never recorded', () => {
    const snaps = { '2026-01': snap(200), '2026-05': snap(200), '2026-09': snap(200) };
    expect(lastChangedMonth(snaps, readPortfolio, 200, '2026-09')).toBe('2026-01');
  });

  it('stops at a month without the field (an account that did not exist yet)', () => {
    const snaps = { '2026-01': snap(undefined), '2026-02': snap(200), '2026-03': snap(200) };
    expect(lastChangedMonth(snaps, readPortfolio, 200, '2026-03')).toBe('2026-02');
  });

  it('ignores months after now', () => {
    const snaps = { '2026-02': snap(200), '2026-03': snap(200), '2026-04': snap(999) };
    expect(lastChangedMonth(snaps, readPortfolio, 200, '2026-03')).toBe('2026-02');
  });
});

describe('isStale', () => {
  it('is stale only past the threshold for the kind', () => {
    expect(isStale('cash', STALE_AFTER_MONTHS.cash)).toBe(false);
    expect(isStale('cash', STALE_AFTER_MONTHS.cash + 1)).toBe(true);
    expect(isStale('pension', 3)).toBe(false);
    expect(isStale('pension', 7)).toBe(true);
    expect(isStale('house', 11)).toBe(false);
    expect(isStale('house', 13)).toBe(true);
  });
});

const portfolioBalance = (value: number): TrackedBalance => ({
  path: 'assets.portfolio', ref: { type: 'asset', key: 'portfolio' }, kind: 'market', value, growthPct: 7, read: readPortfolio,
});

describe('balanceAges', () => {
  const snaps = { '2026-06': snap(200), '2026-07': snap(200), '2026-08': snap(200), '2026-09': snap(200) };

  it('ages a balance from its last change', () => {
    const [a] = balanceAges([portfolioBalance(200)], snaps, {}, '2026-09');
    expect(a.lastTouched).toBe('2026-06');
    expect(a.monthsOld).toBe(3);
    expect(a.stale).toBe(true);
  });

  it('counts a later confirmation as a touch', () => {
    const [a] = balanceAges([portfolioBalance(200)], snaps, { 'assets.portfolio': '2026-08' }, '2026-09');
    expect(a.lastTouched).toBe('2026-08');
    expect(a.monthsOld).toBe(1);
    expect(a.stale).toBe(false);
  });

  it('keeps the snapshot month when the confirmation is older', () => {
    const [a] = balanceAges([portfolioBalance(200)], snaps, { 'assets.portfolio': '2026-01' }, '2026-09');
    expect(a.lastTouched).toBe('2026-06');
  });
});

describe('trackedBalances', () => {
  const rates = { growthReturnRate: 7, cashGrowthRate: 1, cryptoGrowthRate: 0, houseGrowthRate: 3 };

  it('lists the non-zero typed-in balances with their paths', () => {
    const assets: Assets = {
      ...DEFAULT_ASSETS, portfolio: 1000, bufferAccount: 50, houseValue: 4_000_000,
      savingsAccounts: [{ id: 's1', name: 'Sparekonto', balance: 10 }, { id: 's2', name: 'Tom', balance: 0 }],
    };
    const pension: Pension = { ...DEFAULT_PENSION, otpBalance: 300 };
    const debts = [{ id: 'd1', name: 'Studielån', balance: 5000 }] as Debt[];
    const paths = trackedBalances(assets, pension, debts, rates).map(b => b.path);
    expect(paths).toEqual([
      'assets.portfolio', 'assets.savingsAccounts.s1.balance', 'assets.bufferAccount', 'assets.houseValue',
      'pension.otpBalance', 'debts.d1.balance',
    ]);
  });

  it('reads each balance back out of a snapshot', () => {
    const assets: Assets = { ...DEFAULT_ASSETS, savingsAccounts: [{ id: 's1', name: 'Spar', balance: 10 }] };
    const [b] = trackedBalances(assets, DEFAULT_PENSION, [], rates);
    const s = snap(undefined, { assets: { savingsAccounts: [{ id: 's1', name: 'Spar', balance: 7 }] } as Assets });
    expect(b.read(s)).toBe(7);
  });
});

describe('growthSuggestion', () => {
  it('compounds the annual rate over the months, rounded to 100', () => {
    // 100 000 at 7 % for 12 months.
    expect(growthSuggestion(100_000, 7, 12)).toBe(107_000);
    // 6 months: 100 000 × 1.07^0.5 = 103 440.8 → 103 400.
    expect(growthSuggestion(100_000, 7, 6)).toBe(103_400);
  });

  it('suggests nothing without growth', () => {
    expect(growthSuggestion(100_000, undefined, 6)).toBeNull();
    expect(growthSuggestion(100_000, 0, 6)).toBeNull();
    expect(growthSuggestion(100_000, 7, 0)).toBeNull();
    expect(growthSuggestion(0, 7, 6)).toBeNull();
    expect(growthSuggestion(Number.NaN, 7, 6)).toBeNull();
  });

  it('suggests nothing when the change rounds away', () => {
    expect(growthSuggestion(1000, 1, 3)).toBeNull();
  });
});
