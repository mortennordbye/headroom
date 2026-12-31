import type { BalanceSnapshot, CoOwner, Debt } from '../context/FinanceContext';
import { addMonthsKey } from './date';
import { clearPaymentUnknown, paymentDeferred, paymentUnknown, serialPayment, serialPrincipal, withLinkedPayments } from './debt';
import { currentMortgage } from './existingMortgage';
import { netWorthFromSnapshot } from './netWorth';
import { ownershipShares } from './ownership';
import { monthsAhead } from './projectBalances';
import { balanceBeforePayment, rateAt } from './rateHistory';

// History months that cannot be compared with the others, and the one way to
// fill them in. Two kinds:
// - a balance snapshot from before the app stored debts (no `debts`): its net
//   worth has no debt in it,
// - a month with only a total (`netWorthHistory`): nobody knows whether debt was
//   taken out of it, nor whether a co-owned home was counted whole.
// A gap is only reported when it can matter: the recorded month next to it has
// debt, or the home had a co-owner that month. Nothing here writes; `fillHistory`
// returns what to store, and only from figures the user confirmed.

/** What a month's net worth may lack: 'debt' (not in the figure, or not known),
 *  'share' (a total that may hold the co-owner's part of the home). */
export type HistoryGap = 'debt' | 'share';
export type HistoryGaps = Record<string, HistoryGap[]>;

/** What the user said must come out of a month's recorded total, kr. 0 = it was
 *  already right. A key that is absent was never answered. */
export interface TotalDeductions {
  debt?: number;
  coOwners?: number;
  /** The user's share of the home and of its loan that `coOwners` was given for, %.
   *  With another share now, the answer no longer holds. */
  ownPct?: number;
  debtPct?: number;
}

export interface HistoryStores {
  snapshots: Record<string, BalanceSnapshot>;
  /** The totals as recorded (`netWorthHistory`). */
  totals: Record<string, number>;
  deductions: Record<string, TotalDeductions>;
  /** Today's state in snapshot shape. */
  live: BalanceSnapshot;
  /** Today's co-owner list, with since/until. */
  coOwners: CoOwner[] | undefined;
}

const finite = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
const owed = (d: Debt): number => Math.max(0, finite(d.balance));

type Shares = Pick<HistoryStores, 'coOwners'>;
const sharePct = (s: Shares, month: string) => {
  const { own, debt } = ownershipShares({ coOwners: s.coOwners }, month);
  return { ownPct: own * 100, debtPct: debt * 100 };
};
const isShared = (s: Shares, month: string): boolean => {
  const { ownPct, debtPct } = sharePct(s, month);
  return ownPct < 100 || debtPct < 100;
};

/** What the user said about the month's total, as far as it holds: the co-owner's
 *  part only while the home is shared as it was when they answered. */
function answersFor(s: Pick<HistoryStores, 'deductions' | 'coOwners'>, month: string): Pick<TotalDeductions, 'debt' | 'coOwners'> {
  const d = s.deductions[month];
  if (!d) return {};
  const now = sharePct(s, month);
  const same = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 0.001;
  const holds = d.coOwners !== undefined && isShared(s, month) && same(d.ownPct, now.ownPct) && same(d.debtPct, now.debtPct);
  return { ...(d.debt !== undefined ? { debt: d.debt } : {}), ...(holds ? { coOwners: d.coOwners } : {}) };
}

const takenOut = (d: Pick<TotalDeductions, 'debt' | 'coOwners'>): number => finite(d.debt) + finite(d.coOwners);

/** The recorded totals with what the user said to take out of them. */
export function totalsAfterDeductions(s: Pick<HistoryStores, 'totals' | 'deductions' | 'coOwners'>): Record<string, number> {
  const months = Object.keys(s.deductions).filter(m => m in s.totals);
  if (months.length === 0) return s.totals;
  const out = { ...s.totals };
  for (const m of months) out[m] = Math.round(s.totals[m] - takenOut(answersFor(s, m)));
  return out;
}

/** A month whose debts the app or the user recorded, not a filled-in estimate. */
const recordedDebts = (s: BalanceSnapshot | undefined): Debt[] | undefined => (s?.debtsEstimated ? undefined : s?.debts);

/** The nearest months on each side of `month` with recorded debts; after the last one, today. */
function neighbours(s: HistoryStores, month: string, nowKey: string) {
  const known = Object.keys(s.snapshots).filter(m => m < nowKey && recordedDebts(s.snapshots[m]) !== undefined).sort();
  const earlier = known.filter(m => m < month).pop() ?? null;
  const later = known.find(m => m > month) ?? nowKey;
  return { earlier, later };
}

const debtsAt = (s: HistoryStores, month: string | null, nowKey: string): Debt[] =>
  (month === null ? [] : month === nowKey ? s.live.debts : s.snapshots[month].debts) ?? [];

/** The recorded months before this one, oldest first. */
const pastMonths = (s: HistoryStores, nowKey: string): string[] =>
  [...new Set([...Object.keys(s.snapshots), ...Object.keys(s.totals)])].filter(m => m < nowKey).sort();

/** Whether the nearest recorded month before or after (or today) has a home, so the total can hold one. */
function homeNear(s: HistoryStores, month: string, nowKey: string): boolean {
  const known = Object.keys(s.snapshots).filter(m => m < nowKey).sort();
  const before = known.filter(m => m < month).pop();
  const after = known.find(m => m > month);
  return [before && s.snapshots[before], after ? s.snapshots[after] : s.live]
    .some(snap => snap && finite(snap.assets?.houseValue) > 0);
}

/** What the month's figure can lack before any answer; empty = it is like the others.
 *  A total the user answered for stays in, so the answer can always be changed. */
function openQuestions(s: HistoryStores, month: string, nowKey: string): HistoryGap[] {
  const snap = s.snapshots[month];
  if (recordedDebts(snap) !== undefined) return [];
  const { earlier, later } = neighbours(s, month, nowKey);
  const debt = [...debtsAt(s, earlier, nowKey), ...debtsAt(s, later, nowKey)].some(d => owed(d) > 0);
  const answer = snap ? undefined : s.deductions[month];
  const share = !snap && isShared(s, month) && (answer?.coOwners !== undefined || homeNear(s, month, nowKey));
  return [...(debt || answer?.debt !== undefined ? ['debt' as const] : []), ...(share ? ['share' as const] : [])];
}

/** Every past month whose net worth cannot be compared with the others, with what it lacks. */
export function historyGaps(s: HistoryStores, nowKey: string): HistoryGaps {
  const out: HistoryGaps = {};
  for (const month of pastMonths(s, nowKey)) {
    if (s.snapshots[month]?.debts !== undefined) continue;
    const answered = s.snapshots[month] ? {} : answersFor(s, month);
    const open = openQuestions(s, month, nowKey)
      .filter(g => answered[g === 'debt' ? 'debt' : 'coOwners'] === undefined);
    if (open.length) out[month] = open;
  }
  return out;
}

/** Which of the three texts says what these months lack. */
export function gapText(gaps: HistoryGap[][]): 'debt' | 'share' | 'both' {
  const debt = gaps.some(g => g.includes('debt'));
  const share = gaps.some(g => g.includes('share'));
  return debt && share ? 'both' : share ? 'share' : 'debt';
}

/** Whether the month's figure rests on an amount the user filled in here. */
export function isFilledMonth(s: Pick<HistoryStores, 'snapshots' | 'deductions' | 'coOwners'>, month: string): boolean {
  const snap = s.snapshots[month];
  if (snap) return snap.debtsEstimated === true;
  const { debt, coOwners } = answersFor(s, month);
  return finite(debt) !== 0 || finite(coOwners) !== 0;
}

/** Months in a row that are filled in together, from the same recorded month after them. */
export interface HistoryRun {
  /** The months that lack something or were filled in before, oldest first. */
  months: string[];
  /** Those of them that still lack something. */
  open: string[];
  /** Whether a month in it lacks debt, or lacked it before it was filled in. */
  debt: boolean;
  /** The recorded month the proposal is worked out back from (this month = today's debts). */
  anchor: string;
}

/** The runs, those with something missing first, then the ones filled in before; newest first. */
export function historyRuns(s: HistoryStores, nowKey: string): HistoryRun[] {
  const gaps = historyGaps(s, nowKey);
  const byAnchor = new Map<string, HistoryRun>();
  for (const month of pastMonths(s, nowKey)) {
    const asks = openQuestions(s, month, nowKey);
    if (asks.length === 0) continue;
    const { later } = neighbours(s, month, nowKey);
    const run = byAnchor.get(later) ?? { months: [], open: [], debt: false, anchor: later };
    run.months.push(month);
    if (gaps[month]) run.open.push(month);
    if (asks.includes('debt')) run.debt = true;
    byAnchor.set(later, run);
  }
  return [...byAnchor.values()].reverse()
    .sort((a, b) => Number(b.open.length > 0) - Number(a.open.length > 0));
}

/** One debt in the fill: the first month it existed and its balance that month.
 *  Left out = as proposed; a balance without a month is the one at the start of
 *  the range. A `from` after the range = it did not exist in the range. */
export interface FillDebt {
  id: string;
  from?: string;
  balance?: number;
}

export interface HistoryFill {
  from: string;
  to: string;
  debts?: FillDebt[];
  /** For the months with only a total: whether debt was taken out of it already. */
  totalHasDebt?: boolean;
  /** For the months with only a total: whether it held only the user's own part of the home. */
  totalIsMine?: boolean;
  /** When it was not: the co-owner's part of the first such month's total, kr. Left out = worked out. */
  coOwnerPart?: number;
}

/** The balance one month before `balance`, given the payment made in between. */
const balanceBefore = (balance: number, annualRatePct: number, payment: number): number =>
  (balance + payment) / (1 + Math.max(0, annualRatePct) / 1200);

/** Why a debt is held level instead of worked out back: a card, or its rate or payment is not known. */
const heldLevel = (d: Debt): boolean => d.revolving === true || d.type === 'credit_card' || paymentUnknown(d) || d.rateUnknown === true;

/** The debt's balance in each month from `from` to `anchor`, worked out back from the balance in `anchor`. */
function backFrom(d: Debt, anchor: string, from: string): Map<string, number> {
  const out = new Map([[anchor, owed(d)]]);
  let balance = owed(d);
  // A serial loan pays the same principal every month, the interest on top.
  const principal = serialPrincipal(d, anchor);
  for (let m = anchor; m > from; m = addMonthsKey(m, -1)) {
    // A deferred student loan has no payment and no interest; any other
    // interest-free debt is paid as normal.
    if (balance > 0 && !heldLevel(d) && !paymentDeferred(d, m)) {
      const free = d.interestFreeUntil !== undefined && m < d.interestFreeUntil;
      balance = principal !== undefined ? balance + principal
        : balanceBefore(balance, free ? 0 : finite(rateAt(d.rateHistory, d.rate, m)), Math.max(0, finite(d.minPayment)));
    }
    out.set(addMonthsKey(m, -1), balance);
  }
  return out;
}

/** The debt as it stood in `month`: its balance, the rate that applied, and a serial loan's payment then. */
function debtIn(d: Debt, anchor: string, month: string, balance: number): Debt {
  const { rateHistory, ...rest } = d;
  const past = rateHistory?.filter(r => r.until < month) ?? [];
  const then: Debt = { ...rest, balance, rate: rateAt(rateHistory, d.rate, month), ...(past.length ? { rateHistory: past } : {}) };
  const principal = serialPrincipal(d, anchor);
  return principal === undefined ? then : { ...then, minPayment: serialPayment(then, principal, month) };
}

/** The path moved to `value` in month `at`, less and less until it meets the recorded `anchor`. */
function pinned(path: Map<string, number>, at: string, value: number, anchor: string): Map<string, number> {
  const off = value - (path.get(at) ?? 0);
  const span = monthsAhead(at, anchor);
  return new Map([...path].map(([m, v]) => [m, Math.max(0, v + (off * monthsAhead(m, anchor)) / span)]));
}

export interface FillDebtRow {
  id: string;
  name: string;
  /** First month it existed in the range; after the range = not in it. */
  from: string;
  /** The balance in `from`, whole kr. */
  balance: number;
  /** Held level, as its rate or payment is not known (or it is a card). */
  level: boolean;
}

export interface FillMonth {
  month: string;
  /** Net worth as it is shown now, and with the fill. */
  before: number;
  after: number;
  debts: Debt[];
  /** Only for a month with a total: what comes out of it. */
  deductions?: TotalDeductions;
}

export interface FillProposal {
  /** The recorded month it is worked out back from (this month = today's debts). */
  anchor: string;
  months: FillMonth[];
  debts: FillDebtRow[];
  /** The co-owner's part of the first total, kr; null = not worked out (another
   *  home or loan then, or no home recorded), so the user must give it. */
  coOwnerPart: number | null;
  /** A loan in it is a serial loan. Taken as one all the way back, as an earlier type is not stored. */
  serial: boolean;
  /** What only the user can answer for the months with only a total. */
  asks: ('totalHasDebt' | 'totalIsMine')[];
}

/** The co-owners' part of the home's value less the loan in `month`, as whole kr:
 *  the nearest recorded home, its loan worked out back from the month its balance is from.
 *  A month after that has the same balance: nothing changed it since, so the total held it. */
function coOwnerPartOf(s: HistoryStores, month: string, nowKey: string): number | null {
  const near = Object.keys(s.snapshots).filter(m => m > month && m < nowKey).sort()[0] ?? nowKey;
  const snap = near === nowKey ? s.live : s.snapshots[near];
  const { loanSince, startDate } = snap.homeowner ?? {};
  const houseValue = finite(snap.assets?.houseValue);
  if (!(houseValue > 0) || (loanSince && month < loanSince) || (startDate && month < startDate.slice(0, 7))) return null;
  const loan = currentMortgage(snap.housingMode, snap.assets, snap.homeowner, snap.transition, near);
  let balance = loan.fullBalance;
  if (balance > 0 && loan.amortises && loan.paymentTermMonths > 0) {
    let left = loan.paymentTermMonths;
    for (let m = loan.balanceAsOf ?? near; m > month; m = addMonthsKey(m, -1)) {
      left += 1;
      balance = balanceBeforePayment(balance, rateAt(loan.rateHistory, loan.ratePct, m), left, loan.loanType);
    }
  }
  const { own, debt } = ownershipShares({ coOwners: s.coOwners }, month);
  return Math.round(houseValue * (1 - own) - balance * (1 - debt));
}

/**
 * What a fill would store, month by month, with the balances the user gave or the
 * ones worked out for them. The debts come from the recorded month after the
 * range, each worked out back with its own rate and payment. When a month before
 * the range is recorded too: a debt both have meets both balances, one only the
 * month before has is held level through the range, and one it does not have
 * starts after it (so a refinanced loan is never counted twice). Throws on a
 * range that is not one run.
 */
export function proposeHistoryFill(
  s: HistoryStores, fill: HistoryFill, nowKey: string,
): FillProposal {
  const run = historyRuns(s, nowKey).find(r => r.months.some(m => m >= fill.from && m <= fill.to));
  const months = run?.months.filter(m => m >= fill.from && m <= fill.to) ?? [];
  if (!run || months.length === 0) throw new Error(`no month from ${fill.from} to ${fill.to} lacks debt or an own share`);
  if (fill.to > run.months[run.months.length - 1] || fill.from < run.months[0]) {
    throw new Error(`fill one group of months at a time: ${run.months[0]} to ${run.months[run.months.length - 1]}`);
  }
  const { anchor } = run;
  const start = months[0];
  const { earlier } = neighbours(s, start, nowKey);
  const source = anchor === nowKey ? s.live : s.snapshots[anchor];
  const later = withLinkedPayments(debtsAt(s, anchor, nowKey), source.fixedExpenses ?? []);
  const before = debtsAt(s, earlier, nowKey);
  const isGone = (d: Debt) => !later.some(x => x.id === d.id);
  const sources = !run.debt ? [] : [
    ...later.filter(d => owed(d) > 0 || before.some(x => x.id === d.id && owed(x) > 0)),
    ...before.filter(d => owed(d) > 0 && isGone(d)),
  ];
  for (const g of fill.debts ?? []) {
    if (!sources.some(d => d.id === g.id)) throw new Error(`no debt with id "${g.id}" to fill in`);
    if (g.balance !== undefined && !(Number.isFinite(g.balance) && g.balance >= 0)) throw new Error('a debt balance must be 0 or more');
  }

  const paths = sources.map((d) => {
    const given = fill.debts?.find(x => x.id === d.id);
    const known = before.find(x => x.id === d.id);
    const from = given?.from !== undefined ? (given.from > start ? given.from : start) : earlier && !known && given?.balance === undefined ? anchor : start;
    let path: Map<string, number>;
    if (isGone(d)) {
      path = new Map(months.map(m => [m, given?.balance ?? owed(d)]));
    } else {
      path = backFrom(d, anchor, earlier ?? start);
      if (earlier && known) path = pinned(path, earlier, owed(known), anchor);
      if (given?.balance !== undefined && from < anchor) path = pinned(path, from, given.balance, anchor);
    }
    const row: FillDebtRow = { id: d.id, name: d.name, from, balance: Math.round(path.get(from) ?? 0), level: isGone(d) || heldLevel(d) };
    // The stored row is the debt as recorded, not with the linked payment in it.
    const stored = clearPaymentUnknown([...debtsAt(s, anchor, nowKey), ...before].find(x => x.id === d.id)!);
    return { row, path, stored };
  });

  const sharedTotal = (m: string) => !s.snapshots[m] && openQuestions(s, m, nowKey).includes('share');
  const firstShared = months.find(sharedTotal);
  const worked = firstShared === undefined ? null : coOwnerPartOf(s, firstShared, nowKey);
  const coOwnerPart = fill.coOwnerPart ?? worked;
  const totals = totalsAfterDeductions(s);

  const rows = months.map((month): FillMonth => {
    const debts = paths.filter(p => month >= p.row.from).map(p => debtIn(p.stored, anchor, month, Math.round(p.path.get(month) ?? 0)));
    const snap = s.snapshots[month];
    if (snap) return { month, before: netWorthFromSnapshot(snap), after: netWorthFromSnapshot({ ...snap, debts }), debts };
    const deductions: TotalDeductions = {
      ...(run.debt && fill.totalHasDebt !== undefined
        // With every debt gone since, an amount filled in before is all that is known.
        ? { debt: fill.totalHasDebt ? 0 : paths.length ? debts.reduce((sum, d) => sum + d.balance, 0) : finite(s.deductions[month]?.debt) } : {}),
      ...(sharedTotal(month) && fill.totalIsMine !== undefined
        ? { coOwners: fill.totalIsMine ? 0 : partIn(month), ...sharePct(s, month) } : {}),
    };
    const raw = s.totals[month];
    return {
      month, before: totals[month], debts, deductions,
      after: Math.round(raw - takenOut(deductions)),
    };
  });
  const asks: FillProposal['asks'] = [
    ...(run.debt && rows.some(m => m.deductions) ? ['totalHasDebt' as const] : []),
    ...(firstShared !== undefined ? ['totalIsMine' as const] : []),
  ];
  const serial = paths.some(p => p.stored.loanType === 'serial')
    || (fill.totalIsMine === false && worked !== null && s.live.homeowner?.loanType === 'serial');
  return { anchor, months: rows, debts: paths.map(p => p.row), coOwnerPart, serial, asks };

  /** The co-owner's part in a month: worked out, moved by what the user changed in the first; the
   *  amount they gave only where it cannot be worked out. */
  function partIn(month: string): number {
    const own = coOwnerPartOf(s, month, nowKey);
    if (own === null) return finite(coOwnerPart);
    return worked === null ? own : own + finite(coOwnerPart) - worked;
  }
}

/** The history with a confirmed fill in it. Throws while a question for a month with only a total is not answered. */
export function fillHistory(
  s: HistoryStores, fill: HistoryFill, nowKey: string,
): Pick<HistoryStores, 'snapshots' | 'deductions'> {
  const { months, coOwnerPart, asks } = proposeHistoryFill(s, fill, nowKey);
  if (asks.includes('totalHasDebt') && fill.totalHasDebt === undefined) {
    throw new Error('say whether debt was already taken out of the totals (totalHasDebt)');
  }
  if (asks.includes('totalIsMine')) {
    if (fill.totalIsMine === undefined) throw new Error('say whether the totals held only your own part of the home (totalIsMine)');
    if (!fill.totalIsMine && coOwnerPart === null) throw new Error("give the co-owner's part of the total (coOwnerPart); it cannot be worked out");
  }
  const snapshots = { ...s.snapshots };
  const deductions = { ...s.deductions };
  for (const m of months) {
    if (m.deductions) deductions[m.month] = m.deductions;
    else snapshots[m.month] = { ...snapshots[m.month], debts: m.debts, debtsEstimated: true };
  }
  return { snapshots, deductions };
}
