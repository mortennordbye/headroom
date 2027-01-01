// Envelope reconciliation — the single source of truth that connects the *plan*
// (fixed expenses linked to a tracked category) with the *actuals* (daily
// transactions). A linked fixed expense is an "envelope": its amount is reserved
// up front (via totalFixedExpenses → daily budget), and real spend in that
// category draws the envelope down instead of being counted against the daily
// budget a second time. Spend beyond the envelope "spills over" into discretionary
// spend; reserved-but-unspent money is "unused" and returns to the month's surplus,
// unless the envelope rolls over (see `envelopeCarryIn`): then it moves into next
// month's envelope instead.
//
// Pure and unit-tested. Every consumer (daily running balance, dashboard, charts,
// the envelope UI) reads from here so the numbers stay consistent everywhere.
import type { DailyTransaction, FixedExpense } from '../context/FinanceContext';
import { isSpend } from './spend';
import { isCategoryKey, type CategoryKey } from './categories';
import { spendByCategory } from './categoryStats';
import { buildMatchHaystack, foldNordic, keywordPattern, normalizeMatchText } from './text';
import { addMonthsKey } from './date';

export type EnvelopeStatus = 'under' | 'near' | 'over';

/** Spend has reached this fraction of the budget → 'near' (amber warning). */
export const NEAR_THRESHOLD = 0.85;

export interface Envelope {
  /** Unique key: `exp:<id>` for a pattern (match) envelope, else the category. */
  key: string;
  category?: CategoryKey;   // set for category-linked envelopes
  match?: string;           // set (lowercased) for pattern envelopes
  name?: string;            // fixed-expense name (for pattern envelopes / display)
  /** Fixed expenses feeding this envelope (usually one; summed when several). */
  expenseIds: string[];
  budgeted: number;       // sum of the linked fixed-expense amounts
  /** Unused room carried in from last month (rollover envelopes only, else 0). */
  carried: number;
  actual: number;         // month-to-date expense spend matched to this envelope
  remaining: number;      // budgeted + carried - actual (negative when overspent)
  overspent: number;      // max(0, actual - budgeted - carried) — spills into discretionary
  unused: number;         // max(0, budgeted + carried - actual) — returns to surplus (or rolls over)
  status: EnvelopeStatus;
}

export interface Reconciliation {
  /** All envelopes (pattern + category), biggest budget first. */
  envelopes: Envelope[];
  byCategory: Map<CategoryKey, Envelope>;    // category envelopes only
  byExpenseId: Map<string, Envelope>;        // fixed-expense id → its envelope
  envelopedCategories: Set<CategoryKey>;     // categories covered by a category envelope
  /** Pattern → envelope key, in priority order (used to resolve a tx's envelope). */
  matchers: { match: string; key: string }[];
  budgetByKey: Map<string, number>;          // envelope key → budgeted + carried (for the ledger)
  totals: {
    budgeted: number;
    actual: number;
    overspent: number;
    unused: number;
  };
}

function statusFor(budgeted: number, actual: number): EnvelopeStatus {
  if (actual > budgeted) return 'over';
  if (budgeted > 0 && actual >= budgeted * NEAR_THRESHOLD) return 'near';
  return 'under';
}

/**
 * The envelope a transaction belongs to, or undefined. A pattern (`match`)
 * envelope wins over a category envelope — that's what makes "Ruter → the Ruter
 * line" precise instead of drawing down every Transport transaction. Income
 * never draws an envelope.
 */
export function envelopeKeyForTx(tx: DailyTransaction, rec: Pick<Reconciliation, 'matchers' | 'envelopedCategories'>): string | undefined {
  if (!isSpend(tx)) return undefined;
  if (rec.matchers.length) {
    const hay = buildMatchHaystack(tx.merchant, tx.description);
    for (const m of rec.matchers) if (m.match && hay.includes(m.match)) return m.key;
  }
  if (isCategoryKey(tx.category) && rec.envelopedCategories.has(tx.category)) return tx.category;
  return undefined;
}

/**
 * Reconcile linked fixed expenses against a month's transactions. A fixed
 * expense with a `match` pattern gets its own envelope drawn down only by
 * matching transactions; otherwise a `category` link folds fixed expenses of the
 * same category into one shared envelope. Pattern-matched transactions are
 * removed from their category envelope's actuals so nothing is counted twice.
 *
 * `carry` (from `envelopeCarryIn`) adds last month's unused room to an
 * envelope: it covers spend before anything spills over. Without it every
 * envelope works on its own month's budget alone.
 */
export function reconcile(
  fixedExpenses: FixedExpense[],
  transactions: DailyTransaction[],
  monthKey: string,
  carry?: ReadonlyMap<string, number>,
): Reconciliation {
  const budgetByKey = new Map<string, number>();
  const byExpenseId = new Map<string, Envelope>();
  const matchers: { match: string; key: string }[] = [];

  // 1. Pattern envelopes (fixed expenses with a `match`).
  const patternEnvelopes: Envelope[] = [];
  for (const e of fixedExpenses) {
    const m = normalizeMatchText(e.match);
    if (!m) continue;
    const key = `exp:${e.id}`;
    const env: Envelope = {
      key, match: m, name: e.name, expenseIds: [e.id],
      budgeted: e.amount, carried: 0, actual: 0, remaining: e.amount, overspent: 0, unused: e.amount, status: 'under',
    };
    patternEnvelopes.push(env);
    byExpenseId.set(e.id, env);
    matchers.push({ match: m, key });
  }

  // 2. Category envelopes (fixed expenses with a category and no `match`).
  const budgetByCat = new Map<CategoryKey, { budgeted: number; expenseIds: string[] }>();
  for (const e of fixedExpenses) {
    if (normalizeMatchText(e.match)) continue; // a pattern already claims this expense
    if (!isCategoryKey(e.category)) continue;
    const entry = budgetByCat.get(e.category) ?? { budgeted: 0, expenseIds: [] };
    entry.budgeted += e.amount;
    entry.expenseIds.push(e.id);
    budgetByCat.set(e.category, entry);
  }
  const envelopedCategories = new Set(budgetByCat.keys());

  // 3. Sum each envelope's actual by resolving every month expense to its key.
  const rec = { matchers, envelopedCategories };
  const actualByKey = new Map<string, number>();
  for (const tx of transactions) {
    if (!isSpend(tx) || !tx.date.startsWith(monthKey)) continue;
    const key = envelopeKeyForTx(tx, rec);
    if (key) actualByKey.set(key, (actualByKey.get(key) ?? 0) + tx.amount);
  }

  const finalize = (env: Envelope): Envelope => {
    const actual = actualByKey.get(env.key) ?? 0;
    const carriedIn = carry?.get(env.key) ?? 0;
    // Only a real, positive carry counts: a NaN or a negative never shrinks the room.
    const carried = Number.isFinite(carriedIn) && carriedIn > 0 ? carriedIn : 0;
    const room = env.budgeted + carried;
    budgetByKey.set(env.key, room);
    return {
      ...env, carried, actual,
      remaining: room - actual,
      overspent: Math.max(0, actual - room),
      unused: Math.max(0, room - actual),
      status: statusFor(room, actual),
    };
  };

  const envelopes: Envelope[] = [];
  const byCategory = new Map<CategoryKey, Envelope>();
  for (const env of patternEnvelopes) {
    const final = finalize(env);
    envelopes.push(final);
    byExpenseId.set(env.expenseIds[0], final);
  }
  for (const [category, { budgeted, expenseIds }] of budgetByCat) {
    const final = finalize({ key: category, category, expenseIds, budgeted, carried: 0, actual: 0, remaining: budgeted, overspent: 0, unused: budgeted, status: 'under' });
    envelopes.push(final);
    byCategory.set(category, final);
    for (const id of expenseIds) byExpenseId.set(id, final);
  }
  envelopes.sort((a, b) => b.budgeted - a.budgeted);

  const totals = envelopes.reduce(
    (t, e) => ({
      budgeted: t.budgeted + e.budgeted,
      actual: t.actual + e.actual,
      overspent: t.overspent + e.overspent,
      unused: t.unused + e.unused,
    }),
    { budgeted: 0, actual: 0, overspent: 0, unused: 0 },
  );

  return { envelopes, byCategory, byExpenseId, envelopedCategories, matchers, budgetByKey, totals };
}

/** The envelope keys in a month's fixed expenses that roll over (any linked expense has `rollover`). */
function rolloverKeys(fixedExpenses: FixedExpense[]): Set<string> {
  const keys = new Set<string>();
  for (const e of fixedExpenses) {
    if (!e.rollover) continue;
    if (normalizeMatchText(e.match)) keys.add(`exp:${e.id}`);
    else if (isCategoryKey(e.category)) keys.add(e.category);
  }
  return keys;
}

/** A safety stop for the walk back through the recorded months (50 years). */
const MAX_CARRY_MONTHS = 600;

/** What each rolling envelope has left in `rec` (positive and finite only). */
function leftovers(rec: Reconciliation, keys: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const env of rec.envelopes) {
    if (keys.has(env.key) && Number.isFinite(env.remaining) && env.remaining > 0) out.set(env.key, env.remaining);
  }
  return out;
}

export interface EnvelopeCarry {
  /** Envelope key → kr carried into the month asked for. */
  carry: Map<string, number>;
  /** The same for the month before (its own chain), for "vs last month". */
  prevCarry: Map<string, number>;
  /** The month before, reconciled with `prevCarry`; undefined when it is not recorded. */
  prevRec?: Reconciliation;
}

/**
 * The unused room each rollover envelope carries into `monthKey` (YNAB-style,
 * opt-in per fixed expense with `rollover`). Envelope key → kr, positive only.
 *
 * - The receiving month's own fixed expenses decide which envelopes roll over,
 *   so a switch turned on today already brings last month's leftover in.
 * - Carry into month M = what was left in the same envelope in M−1, where M−1's
 *   room was its own budget plus what it carried in, and so on back.
 * - Overspending does NOT carry as a negative. The overspent part already
 *   spilled into that month's discretionary spend (it lowered that month's
 *   "can spend" balance), so taking it off the envelope again next month would
 *   count it twice. An overspent envelope starts the next month at its budget.
 * - Only recorded months feed the chain: `recordedFixed(month)` returns a
 *   finished month's fixed expenses, or undefined when the month has no record
 *   (`recordedFixedExpenses`: the current month, a future month or a past month
 *   without a snapshot). The chain stops there, so a gap or the first month
 *   carries nothing, and nothing carries into a month after the current one.
 *
 * `fixedExpenses` is the list that applies in `monthKey` (as given to `reconcile`).
 * Pass the same transaction set the month's reconciliation uses. The
 * transactions are grouped by month once and the chain is walked once; the
 * month before comes back reconciled (`prevRec`) so a caller can reuse it.
 */
export function envelopeCarryIn(
  transactions: DailyTransaction[],
  fixedExpenses: FixedExpense[],
  monthKey: string,
  recordedFixed: (month: string) => FixedExpense[] | undefined,
): EnvelopeCarry {
  const prevMonth = addMonthsKey(monthKey, -1);
  const prevFixed = recordedFixed(prevMonth);
  if (!prevFixed) return { carry: new Map(), prevCarry: new Map() };

  const byMonth = new Map<string, DailyTransaction[]>();
  for (const tx of transactions) {
    const m = tx.date.slice(0, 7);
    const list = byMonth.get(m);
    if (list) list.push(tx);
    else byMonth.set(m, [tx]);
  }
  const monthTx = (m: string) => byMonth.get(m) ?? [];

  // Walk back from the month before while the month rolls something over and
  // the month before it is recorded; `chain` holds those receiving months.
  const chain: { keys: Set<string>; from: string; fromFixed: FixedExpense[] }[] = [];
  let month = prevMonth;
  let fixed = prevFixed;
  for (let i = 0; i < MAX_CARRY_MONTHS; i++) {
    const keys = rolloverKeys(fixed);
    if (keys.size === 0) break;
    const from = addMonthsKey(month, -1);
    const fromFixed = recordedFixed(from);
    if (!fromFixed) break;
    chain.push({ keys, from, fromFixed });
    month = from;
    fixed = fromFixed;
  }
  // Then forward: the oldest month in the chain carried nothing in.
  let prevCarry = new Map<string, number>();
  for (let i = chain.length - 1; i >= 0; i--) {
    const { keys, from, fromFixed } = chain[i];
    prevCarry = leftovers(reconcile(fromFixed, monthTx(from), from, prevCarry), keys);
  }
  const prevRec = reconcile(prevFixed, monthTx(prevMonth), prevMonth, prevCarry);
  return { carry: leftovers(prevRec, rolloverKeys(fixedExpenses)), prevCarry, prevRec };
}

/**
 * Give every fixed expense that shares a category envelope with `id` the same
 * rollover switch as `id`. The switch belongs to the envelope, so the expenses
 * that feed it must agree. A pattern (`match`) envelope has one expense and is
 * left alone. Returns the same list when nothing changes.
 */
export function shareEnvelopeRollover(fixedExpenses: FixedExpense[], id: string): FixedExpense[] {
  const src = fixedExpenses.find((e) => e.id === id);
  if (!src || normalizeMatchText(src.match) || !isCategoryKey(src.category)) return fixedExpenses;
  const on = !!src.rollover;
  let changed = false;
  const out = fixedExpenses.map((e) => {
    if (e.id === id || e.category !== src.category || normalizeMatchText(e.match) || !!e.rollover === on) return e;
    changed = true;
    const next = { ...e };
    if (on) next.rollover = true;
    else delete next.rollover;
    return next;
  });
  return changed ? out : fixedExpenses;
}

// Expense-name keywords → the category they most likely collide with. Tuned to
// how people *name a fixed-expense line* (e.g. "Mat", "Strøm", "Trening"), which
// is different from how the transaction categorizer keys off merchant names
// (rema/kiwi/…). Deliberately conservative — used only to *suggest* a link the
// user confirms, and only when that category already has real spend. The category
// is the one the categorizer gives the real payments, or the envelope would never
// see them. A gym has no hint: it shares its category with the cinema and
// Vinmonopolet, which its envelope must not take. Keywords as in `keywordPattern`; the first
// row with a hit wins, so "Reiseforsikring" is insurance and "Strømming" no power.
const NAME_HINTS = ([
  ['insurance', ['*forsikring*', '*insurance']],
  ['dining', ['servering', 'restaurant*', 'dining', 'lunsj*', 'lunch*', 'kantine*', 'kaffe*', 'takeaway', 'take away', 'mat ute', 'spise ute']],
  ['groceries', ['mat', 'matbudsjett*', 'matvare*', 'mathandel', 'matkasse*', 'matinnkjop*', 'dagligvare*', 'food', 'grocer*', 'handel', 'storhandel', 'ukehandel']],
  ['transport', ['transport*', 'buss*', 'tog', 'kollektiv*', 'reisekort', 'drivstoff*', 'bensin*', 'diesel', 'fuel', '*parkering*', 'bompenge*', 'lading', 'billading', 'elbillading']],
  ['travel', ['reise', 'reiser', 'ferie', 'ferietur*', 'travel']],
  ['health', ['helse*', 'health', 'lege*', 'tannlege*', 'medisin*', 'apotek*', 'fysio*', 'psykolog*']],
  ['personalcare', ['frisor*', 'hudpleie*', 'personlig pleie']],
  ['entertainment', ['underholdning', 'entertainment', 'kino', 'gaming']],
  ['utilities', ['strom', 'strommen', 'stromregning*', 'nettleie*', 'electric*', 'power', 'mobil', 'mobilen', 'mobilabonnement*', 'mobiltelefon*', 'telefon*', 'phone', 'internett*', 'internet', 'bredband*']],
  ['subscriptions', ['stromming*', 'strommetjeneste*', 'streaming*', 'netflix', 'spotify', 'avis', 'aviser', 'abonnement*', 'subscription*']],
  ['housing', ['husleie*', 'leie', 'felleskostnad*', 'fellesutgift*', 'kommunale avgift*', 'rent']],
  ['shopping', ['shopping', 'klesshopping', 'klaer', 'clothes']],
] as [CategoryKey, string[]][]).map(([category, keywords]) => [category, keywordPattern(keywords)] as const);

/**
 * Best-guess spending category for a *fixed-expense name*, or undefined when
 * nothing matches confidently. Used by the collision detector to propose linking
 * a fixed expense (e.g. "Mat") to the category its real transactions land in.
 */
export function suggestCategoryForExpenseName(name: string): CategoryKey | undefined {
  const text = foldNordic(name.toLowerCase());
  for (const [category, pattern] of NAME_HINTS) {
    if (pattern.test(text)) return category;
  }
  return undefined;
}

export interface EnvelopeSuggestion {
  expenseId: string;
  expenseName: string;
  category: CategoryKey;
  /** Real spend this month in the suggested category (why it's worth linking). */
  spent: number;
}

/**
 * Fixed expenses that look like they double-count with tracked spending: an
 * unlinked expense whose name points at a category that (a) has real spend this
 * month and (b) isn't already covered by another envelope. Empty for non-syncers
 * (no spend) and once everything relevant is linked.
 */
export function suggestEnvelopeLinks(
  fixedExpenses: FixedExpense[],
  transactions: DailyTransaction[],
  monthKey: string,
): EnvelopeSuggestion[] {
  const alreadyLinked = new Set<CategoryKey>();
  for (const e of fixedExpenses) if (isCategoryKey(e.category)) alreadyLinked.add(e.category);

  const spent = new Map(spendByCategory(transactions, monthKey).map((r) => [r.category, r.amount]));
  const suggestions: EnvelopeSuggestion[] = [];
  const claimed = new Set<CategoryKey>();
  for (const e of fixedExpenses) {
    if (isCategoryKey(e.category) || normalizeMatchText(e.match)) continue; // already an envelope
    const category = suggestCategoryForExpenseName(e.name);
    if (!category || alreadyLinked.has(category) || claimed.has(category)) continue;
    const amount = spent.get(category) ?? 0;
    if (amount <= 0) continue; // no real spend → no double-count to fix
    suggestions.push({ expenseId: e.id, expenseName: e.name, category, spent: amount });
    claimed.add(category); // one suggestion per category
  }
  return suggestions;
}

export interface EnvelopeDraw {
  /** Portion drawn from the envelope — already reserved, so NOT discretionary. */
  covered: number;
  /** Portion beyond the envelope — real discretionary spend that reduces balance. */
  spillover: number;
}

/**
 * Day-ordered draw-down cursor for the running-balance loop. Feed it expense
 * transactions in chronological order; each `draw` reports how much of that
 * transaction the envelope covers vs how much spills over into discretionary
 * spend, and advances the envelope's cumulative use. This makes spillover
 * day-accurate — it hits on the exact day the envelope is exhausted.
 *
 * Non-enveloped expenses spill over in full (they were never reserved). Income
 * draws nothing (handled separately by the loop).
 */
export function createEnvelopeLedger(reconciliation: Reconciliation) {
  const used = new Map<string, number>();
  return {
    draw(tx: DailyTransaction): EnvelopeDraw {
      if (!isSpend(tx)) return { covered: 0, spillover: 0 };
      const key = envelopeKeyForTx(tx, reconciliation);
      if (!key || !reconciliation.budgetByKey.has(key)) {
        return { covered: 0, spillover: tx.amount };
      }
      const budget = reconciliation.budgetByKey.get(key)!;
      const before = used.get(key) ?? 0;
      const covered = Math.max(0, Math.min(tx.amount, budget - before));
      used.set(key, before + tx.amount);
      return { covered, spillover: tx.amount - covered };
    },
  };
}

/**
 * A month's total discretionary spend — the same envelope-aware figure the
 * daily running balance produces (spillover past a full envelope plus all
 * non-enveloped spend). Income rows never count. Pass transactions with
 * internal transfers already netted out (the context's nonTransferTransactions)
 * so an own-account move doesn't read as spending. Lets "vs last month"
 * comparisons measure the previous month exactly like the current one. Pass
 * the month's `envelopeCarryIn` as `carry` so rolled-over room covers spend
 * exactly as it does in the month's reconciliation. `throughDay` counts only
 * the rows up to that day of the month (see `comparableThroughDay`), so a
 * month in progress is compared with the same days of the month before.
 */
export function discretionarySpendForMonth(
  transactions: DailyTransaction[],
  fixedExpenses: FixedExpense[],
  monthKey: string,
  carry?: ReadonlyMap<string, number>,
  throughDay?: number,
): number {
  return discretionarySpendFromReconciliation(reconcile(fixedExpenses, transactions, monthKey, carry), transactions, monthKey, throughDay);
}

/** `discretionarySpendForMonth` for a month already reconciled (e.g. `EnvelopeCarry.prevRec`). */
export function discretionarySpendFromReconciliation(
  rec: Reconciliation,
  transactions: DailyTransaction[],
  monthKey: string,
  throughDay?: number,
): number {
  const ledger = createEnvelopeLedger(rec);
  let total = 0;
  for (const t of transactions) {
    if (!isSpend(t) || !t.date.startsWith(monthKey)) continue;
    if (throughDay !== undefined && Number(t.date.slice(8, 10)) > throughDay) continue;
    total += ledger.draw(t).spillover;
  }
  return total;
}

export interface DailyEnvelopePoint {
  date: string;          // 'yyyy-MM-dd'
  spent: number;         // raw expense total that day (what actually left the account)
  discretionary: number; // portion that reduces the running balance (spillover + non-enveloped)
  income: number;
  balance: number;       // running discretionary balance
}

/**
 * The budget daily tracker's running balance, envelope-aware. Days must be in
 * chronological order; transactions are matched to a day by exact date. Envelope-
 * covered spend is excluded from the balance (it was reserved up front via fixed
 * expenses); only the discretionary portion — spillover past a full envelope plus
 * all non-enveloped spend — draws the balance down. Pure so it can be tested apart
 * from the React context that adapts it into DailyDataEntry.
 */
export function runningEnvelopeBalance(
  orderedDays: string[],
  monthTransactions: DailyTransaction[],
  dailyBudget: number,
  reconciliation: Reconciliation,
): DailyEnvelopePoint[] {
  const ledger = createEnvelopeLedger(reconciliation);
  const byDay = new Map<string, DailyTransaction[]>();
  for (const t of monthTransactions) {
    const arr = byDay.get(t.date);
    if (arr) arr.push(t);
    else byDay.set(t.date, [t]);
  }
  const result: DailyEnvelopePoint[] = [];
  let balance = 0;
  for (const date of orderedDays) {
    let spent = 0;
    let discretionary = 0;
    let income = 0;
    for (const t of byDay.get(date) ?? []) {
      if (!isSpend(t)) {
        // Real income still reported per day for display; an ambiguous row
        // (kind:'expense' but categorised income) is simply skipped.
        if (t.kind === 'income') income += t.amount;
        continue;
      }
      spent += t.amount;
      discretionary += ledger.draw(t).spillover;
    }
    // Income is NOT added. `dailyBudget` already derives from the month's income
    // (recommendedSpending = (income − fixed) × (1 − investRatio)), so adding the
    // salary row on top counted the same money twice — invisible while the app was
    // manual-only (no income rows existed), a large distortion once bank sync began
    // importing the actual paycheck. `income` stays on the point for display.
    balance += dailyBudget - discretionary;
    result.push({ date, spent, discretionary, income, balance });
  }
  return result;
}
