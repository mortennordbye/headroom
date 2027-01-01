// A single headline spending insight for the Dashboard banner, e.g. "You spent
// 14% less on groceries this month than in an average month." Pure and
// unit-tested; returns a structured result the UI formats via the translations
// table (never a pre-baked sentence, so it stays i18n-clean). Income never
// counts as spend — all totals come from categoryStats.
import type { DailyTransaction } from '../context/FinanceContext';
import { spendByCategory, totalSpend } from './categoryStats';
import { isCategoryKey, type CategoryKey } from './categories';

export interface SpendInsight {
  /** category-delta: a category deviates from its trailing average. total-delta:
   *  overall spend deviates. top-category: neutral fallback (no notable swing). */
  kind: 'category-delta' | 'total-delta' | 'top-category';
  category?: CategoryKey;
  /** Deviation magnitude in %, rounded, always ≥ 0 (direction carries the sign). */
  pct: number;
  direction: 'more' | 'less';
  /** Current-month spend for the subject (a category, or the month total). */
  amount: number;
  /** Prior months with spending the average is over; 0 for top-category. */
  months: number;
}

// Below these a swing is noise, not a story: ignore tiny categories and tiny
// absolute moves so we never surface "300% more on a 15 kr category".
const MIN_AVG = 300;   // kr — trailing average must clear this to be worth noting
const MIN_DELTA = 200; // kr — absolute change must clear this too

// An average over fewer months than this says little about what is usual.
const MIN_MONTHS = 3;

const avg = (nums: number[]) => (nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : 0);

/**
 * Pick the single most salient spending insight for `monthKey` against the
 * trailing months in `priorMonths` (typically the 6 months before it). A month
 * with no spending at all has no data (the user started later, or the bank was
 * not connected), so it is not a month of 0 kr: it stays out of the average. Returns
 * null when there's no spend to talk about. `throughDay` (see
 * `comparableThroughDay`) cuts the trailing months' amounts at that day, so a
 * month in progress is compared with the same days of the months before it. A
 * month whose spending all comes later than that day is a real 0 so far, except
 * the month tracking started in: nobody knows what was spent before the first row.
 */
export function topSpendInsight(
  txs: DailyTransaction[],
  monthKey: string,
  priorMonths: string[],
  throughDay?: number,
): SpendInsight | null {
  const currentTotal = totalSpend(txs, monthKey);
  if (currentTotal <= 0 && priorMonths.every((m) => totalSpend(txs, m, throughDay) <= 0)) return null;

  const firstDate = txs.reduce((min, t) => (t.date < min ? t.date : min), '9999');
  const startedAfterDay = (m: string) =>
    throughDay !== undefined && firstDate.slice(0, 7) === m && Number(firstDate.slice(8, 10)) > throughDay;
  const months = priorMonths.filter((m) => totalSpend(txs, m) > 0 && !startedAfterDay(m));
  const comparable = months.length >= MIN_MONTHS ? months : [];

  // Per-category: current spend vs the trailing average.
  const currentByCat = new Map(spendByCategory(txs, monthKey).map((r) => [r.category, r.amount]));
  const priorByCat = comparable.map((m) => new Map(spendByCategory(txs, m, throughDay).map((r) => [r.category, r.amount])));
  const categories = new Set<string>([
    ...currentByCat.keys(),
    ...priorByCat.flatMap((m) => [...m.keys()]),
  ]);

  let best: SpendInsight | null = null;
  for (const cat of categories) {
    if (!isCategoryKey(cat)) continue; // only canonical categories get a headline
    const current = currentByCat.get(cat) ?? 0;
    const average = avg(comparable.map((_, i) => priorByCat[i].get(cat) ?? 0));
    if (average < MIN_AVG) continue;
    const delta = current - average;
    if (Math.abs(delta) < MIN_DELTA) continue;
    const pct = Math.round((Math.abs(delta) / average) * 100);
    if (!best || pct > best.pct) {
      best = { kind: 'category-delta', category: cat, pct, direction: delta >= 0 ? 'more' : 'less', amount: current, months: comparable.length };
    }
  }
  if (best) return best;

  // No single category stands out → talk about the overall total instead.
  const avgTotal = avg(comparable.map((m) => totalSpend(txs, m, throughDay)));
  if (avgTotal >= MIN_AVG && Math.abs(currentTotal - avgTotal) >= MIN_DELTA) {
    const delta = currentTotal - avgTotal;
    return {
      kind: 'total-delta',
      pct: Math.round((Math.abs(delta) / avgTotal) * 100),
      direction: delta >= 0 ? 'more' : 'less',
      amount: currentTotal,
      months: comparable.length,
    };
  }

  // Nothing notable moved → neutral "biggest category this month" fallback.
  const top = spendByCategory(txs, monthKey).find((r) => isCategoryKey(r.category));
  if (top && top.amount > 0) {
    return { kind: 'top-category', category: top.category as CategoryKey, pct: 0, direction: 'more', amount: top.amount, months: 0 };
  }
  return null;
}
