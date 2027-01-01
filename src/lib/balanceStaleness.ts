// How old each balance the user types in is. The app has no feed for these
// figures (a savings balance, the fund portfolio, the OTP balance), so they
// drift from the truth until the user enters them again. The age of a balance
// is the time since it last changed in the monthly snapshots, or since the user
// last set or confirmed it (the touched set), whichever is later.
import { readForeignPensions } from './foreignPension';
import { isLinkedCard } from './cardBills';
import type { Assets, BalanceSnapshot, Debt, Pension } from '../context/FinanceContext';
import { lastChangedMonth } from './snapshots';
import { monthsAhead, growth } from './projectBalances';
import type { Touched } from './provenance';

/** What a balance is, which sets how often it needs a look. */
export type BalanceKind = 'cash' | 'market' | 'debt' | 'pension' | 'house';

/**
 * A balance is stale when it is more than this many months old. Bank and fund
 * balances move every month. Pension statements come once or twice a year, and a
 * home's value has no exact source, so asking each month would only be noise.
 */
export const STALE_AFTER_MONTHS: Record<BalanceKind, number> = {
  cash: 2,
  market: 2,
  debt: 2,
  pension: 6,
  house: 12,
};

/** Which field a balance is, for the label and the write. */
export type BalanceRef =
  | { type: 'asset'; key: 'portfolio' | 'crypto' | 'bsu' | 'bufferAccount' | 'houseValue' | 'houseDebt' }
  | { type: 'savingsAccount'; id: string; name: string }
  | { type: 'pension'; key: 'otpBalance' | 'ipsBalance' | 'pkbBalance' }
  | { type: 'foreignPension'; id: string; name: string }
  | { type: 'debt'; id: string; name: string };

export interface TrackedBalance {
  /** The touched-set path. */
  path: string;
  ref: BalanceRef;
  kind: BalanceKind;
  value: number;
  /** The expected annual return in %, for a balance that grows by itself. */
  growthPct?: number;
  read: (s: BalanceSnapshot) => number | undefined;
}

export interface GrowthRates {
  growthReturnRate: number;
  cashGrowthRate: number;
  cryptoGrowthRate: number;
  houseGrowthRate: number;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/**
 * The balances the user types in, live values. A zero balance has nothing to
 * check and is left out, so a used BSU or an empty crypto field never asks.
 */
export function trackedBalances(
  assets: Assets,
  pension: Pension,
  debts: Debt[],
  rates: GrowthRates,
): TrackedBalance[] {
  const out: TrackedBalance[] = [];
  const asset = (key: Extract<BalanceRef, { type: 'asset' }>['key'], kind: BalanceKind, growthPct?: number) => {
    out.push({ path: `assets.${key}`, ref: { type: 'asset', key }, kind, value: assets[key], growthPct, read: s => num(s.assets?.[key]) });
  };
  asset('portfolio', 'market', rates.growthReturnRate);
  asset('crypto', 'market', rates.cryptoGrowthRate);
  asset('bsu', 'cash', rates.cashGrowthRate);
  for (const acc of assets.savingsAccounts ?? []) {
    out.push({
      path: `assets.savingsAccounts.${acc.id}.balance`,
      ref: { type: 'savingsAccount', id: acc.id, name: acc.name },
      kind: 'cash',
      value: acc.balance,
      growthPct: rates.cashGrowthRate,
      read: s => num(s.assets?.savingsAccounts?.find(a => a.id === acc.id)?.balance),
    });
  }
  asset('bufferAccount', 'cash', rates.cashGrowthRate);
  asset('houseValue', 'house', rates.houseGrowthRate);
  asset('houseDebt', 'debt');
  const pensionBal = (key: Extract<BalanceRef, { type: 'pension' }>['key'], growthPct: number) => {
    out.push({
      path: `pension.${key}`, ref: { type: 'pension', key }, kind: 'pension',
      value: pension[key] ?? 0, growthPct, read: s => num(s.pension?.[key]),
    });
  };
  pensionBal('otpBalance', pension.otpGrowthRate);
  pensionBal('ipsBalance', pension.ipsGrowthRate);
  pensionBal('pkbBalance', pension.otpGrowthRate);
  for (const f of readForeignPensions(pension.foreignPensions)) {
    if (f.kind !== 'account') continue;
    out.push({
      path: `pension.foreignPensions.${f.id}.amount`,
      ref: { type: 'foreignPension', id: f.id, name: f.name },
      kind: 'pension',
      value: f.amount,
      growthPct: f.growthRate,
      read: s => num(s.pension?.foreignPensions?.find(x => x.id === f.id)?.amount),
    });
  }
  for (const d of debts) {
    // Worked out from the synced rows, so there is nothing to check by hand.
    if (isLinkedCard(d)) continue;
    out.push({
      path: `debts.${d.id}.balance`,
      ref: { type: 'debt', id: d.id, name: d.name },
      kind: 'debt',
      value: d.balance,
      // An estimate filled in for the history says nothing about when it last changed.
      read: s => (s.debtsEstimated ? undefined : num(s.debts?.find(x => x.id === d.id)?.balance)),
    });
  }
  return out.filter(b => Number.isFinite(b.value) && b.value > 0);
}

export interface BalanceAge extends TrackedBalance {
  /** 'yyyy-MM' month the balance last changed or was confirmed. */
  lastTouched: string;
  /** Whole months from `lastTouched` to now. */
  monthsOld: number;
  stale: boolean;
}

/** Whether a balance this many months old is stale for its kind. */
export function isStale(kind: BalanceKind, monthsOld: number): boolean {
  return monthsOld > STALE_AFTER_MONTHS[kind];
}

/** Each tracked balance with its age: the later of its last change in the snapshots and its touched month. */
export function balanceAges(
  balances: TrackedBalance[],
  snapshots: Record<string, BalanceSnapshot>,
  touched: Touched,
  nowKey: string,
): BalanceAge[] {
  return balances.map(b => {
    const changed = lastChangedMonth(snapshots, b.read, b.value, nowKey);
    const confirmed = touched[b.path];
    const lastTouched = confirmed && confirmed > changed ? confirmed : changed;
    const monthsOld = monthsAhead(lastTouched, nowKey);
    return { ...b, lastTouched, monthsOld, stale: isStale(b.kind, monthsOld) };
  });
}

/**
 * What a growing balance would be now at its expected return, rounded to 100 kr,
 * for the reconcile prompt to offer. Null when there is no growth to suggest:
 * no rate, no time passed, or a result that rounds to the same figure. Only a
 * suggestion: growth never posts by itself.
 */
export function growthSuggestion(value: number, annualPct: number | undefined, months: number): number | null {
  if (annualPct === undefined || !Number.isFinite(value) || value <= 0) return null;
  const grown = Math.round((value * growth(annualPct, months)) / 100) * 100;
  return Number.isFinite(grown) && grown !== Math.round(value / 100) * 100 ? grown : null;
}
