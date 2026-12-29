// Credit cards that are paid in full each month: what is used of the limit, and
// the monthly bills, worked out from the card's synced rows.
//
// A bill is the purchases minus the refunds of one period (a calendar month
// unless the card closes on another day). It is paid by money the user moves in
// from an own account. Rows older than the first whole period are left out: the
// bank's history starts somewhere inside a period, and the first payment pays
// for purchases that were never synced.
//
// Amounts are added in øre, so a sum of many rows compares exactly to a payment.
import type { DailyTransaction, Debt } from '../context/FinanceContext';
import { excludedTransferIds, type TransferRule } from './transferRules';
import { findInternalTransfers, normalizeAccountNumber } from './transfers';

/** Days from the closing day to the earliest payment day. An issuer gives about two weeks. */
const MIN_DAYS_TO_PAY = 10;
/** A payment is booked a day or two late, so a bill counts as late only after this. */
const LATE_AFTER_DAYS = 2;

export type CardBillState = 'paid' | 'part' | 'waiting' | 'late' | 'none';

export interface CardBill {
  /** First and last day of the period, 'YYYY-MM-DD'. */
  start: string;
  close: string;
  /** Purchases minus refunds, kr. */
  amount: number;
  /** What is not paid yet, kr. */
  remaining: number;
  /** The payment day, moved to Monday from a weekend. Null when the card has none. */
  due: string | null;
  /** The day of the last payment on it. */
  paidOn: string | null;
  /** 'none' = nothing to pay (no purchases, or more refunds than purchases). */
  state: CardBillState;
}

export interface CardStatus {
  /** Owed on the card now, kr: bills not paid plus this period's purchases. Never negative. */
  used: number;
  /** The limit minus `used`, or null when the card has no limit. */
  left: number | null;
  usedPct: number | null;
  /** The period that is still open. */
  open: { start: string; close: string; amount: number; due: string | null };
  /** Closed periods, newest first. */
  bills: CardBill[];
  /** The oldest bill that is not paid, or null. */
  unpaid: CardBill | null;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}/;
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
};
const parts = (day: string): [number, number, number] => [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
const lastOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function addDays(day: string, n: number): string {
  const [y, m, d] = parts(day);
  return iso(y, m, d + n);
}

/** Whether a stored closing or payment day is one a month can have. */
export const isCardDay = (n: unknown, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max;

/** The last day of the period `day` falls in. No closing day = the end of the month. */
export function periodClose(day: string, closingDay?: number): string {
  const [y, m, d] = parts(day);
  if (!isCardDay(closingDay, 28)) return iso(y, m, lastOfMonth(y, m));
  return d <= closingDay ? iso(y, m, closingDay) : iso(y, m + 1, closingDay);
}

/** The payment day of the bill that closed on `close`, or null without a payment day. */
export function billDue(close: string, paymentDay?: number): string | null {
  if (!isCardDay(paymentDay, 31)) return null;
  const earliest = addDays(close, MIN_DAYS_TO_PAY);
  const [y, m] = parts(earliest);
  let due = iso(y, m, Math.min(paymentDay, lastOfMonth(y, m)));
  if (due < earliest) {
    const [ny, nm] = parts(iso(y, m + 1, 1));
    due = iso(ny, nm, Math.min(paymentDay, lastOfMonth(ny, nm)));
  }
  const weekday = new Date(`${due}T00:00:00Z`).getUTCDay();
  return weekday === 6 ? addDays(due, 2) : weekday === 0 ? addDays(due, 1) : due;
}

/** A card whose bills can be worked out: paid in full, and linked to a bank account. */
export const isLinkedCard = (d: Pick<Debt, 'revolving' | 'bankAccount'>): boolean => d.revolving === true && !!d.bankAccount;

/**
 * The rows of the linked account. The bank can give an account a new key when
 * its consent is renewed, so an account with the same name set by the user, or
 * the same account number, is the same card.
 */
export function cardRows(
  bankAccount: string,
  txs: readonly DailyTransaction[],
  accountLabels: Record<string, string> = {},
): DailyTransaction[] {
  const label = accountLabels[bankAccount];
  const numbers = new Set<string>();
  for (const t of txs) {
    const n = t.account === bankAccount ? normalizeAccountNumber(t.accountNumber) : '';
    if (n) numbers.add(n);
  }
  return txs.filter((t) => !!t.account && (
    t.account === bankAccount
    || (!!label && accountLabels[t.account] === label)
    || numbers.has(normalizeAccountNumber(t.accountNumber))
  ));
}

interface Working { start: string; close: string; amount: number; remaining: number; paidOn: string | null }

/** The state of one linked card on `today` ('YYYY-MM-DD'), or null when it is not linked or has no rows. */
export function cardStatus(
  card: Pick<Debt, 'revolving' | 'bankAccount' | 'creditLimit' | 'closingDay' | 'paymentDay'>,
  txs: readonly DailyTransaction[],
  transferIds: ReadonlySet<string>,
  accountLabels: Record<string, string>,
  today: string,
): CardStatus | null {
  if (!isLinkedCard(card)) return null;
  const rows = cardRows(card.bankAccount!, txs, accountLabels)
    .filter((t) => DAY_RE.test(t.date) && Number.isFinite(t.amount))
    .map((t) => ({ id: t.id, day: t.date.slice(0, 10), ore: Math.round(t.amount * 100), income: t.kind === 'income' }))
    .filter((r) => r.day <= today)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  if (!rows.length) return null;

  // The first whole period; a history shorter than one starts where it starts.
  // Measured to the last row, not to today, so `used` and the stored balance agree.
  const lastClose = periodClose(rows[rows.length - 1].day, card.closingDay);
  const firstRow = rows[0].day;
  const nextStart = addDays(periodClose(firstRow, card.closingDay), 1);
  const startsWhole = periodClose(addDays(firstRow, -1), card.closingDay) < firstRow;
  const from = startsWhole || nextStart > lastClose ? firstRow : nextStart;

  const closed: Working[] = [];
  let start = from;
  let close = periodClose(from, card.closingDay);
  let amount = 0;
  /** Paid in ahead: taken off the next bills. */
  let credit = 0;
  let lastPaid: string | null = null;

  const closePeriod = () => {
    const owed = amount - credit;
    credit = Math.max(0, -owed);
    closed.push({ start, close, amount, remaining: Math.max(0, owed), paidOn: amount > 0 && owed <= 0 ? lastPaid : null });
    start = addDays(close, 1);
    close = periodClose(start, card.closingDay);
    amount = 0;
  };
  const pay = (ore: number, day: string) => {
    lastPaid = day;
    const open = closed.filter((b) => b.remaining > 0);
    // The exact amount of one bill pays that bill. An older rest is then a row
    // the bank never sent, not money owed: drop it, so it can't follow every bill.
    const exact = open.find((b) => b.remaining === ore) ?? open.find((b) => b.amount === ore);
    if (exact) {
      for (const b of open) if (b.close < exact.close && b.remaining < b.amount) b.remaining = 0;
      exact.remaining = 0;
      exact.paidOn = day;
      return;
    }
    let left = ore;
    for (const b of open) {
      if (left <= 0) break;
      const part = Math.min(left, b.remaining);
      b.remaining -= part;
      b.paidOn = day;
      left -= part;
    }
    credit += left;
  };

  for (const r of rows) {
    if (r.day < from) continue;
    while (r.day > close) closePeriod();
    if (!r.income) { amount += r.ore; continue; }
    if (transferIds.has(r.id)) {
      // Before the first bill closes, a payment is for purchases before `from`.
      if (closed.length) pay(r.ore, r.day);
      continue;
    }
    // Money in that nobody proved to be a transfer (the paying account is not
    // synced) is a payment when it is exactly an unpaid bill, else a refund.
    if (closed.some((b) => b.remaining > 0 && b.remaining === r.ore)) pay(r.ore, r.day);
    else amount -= r.ore;
  }
  while (today > close) closePeriod();

  const bills = closed.map((b): CardBill => {
    const due = billDue(b.close, card.paymentDay);
    const state: CardBillState = b.amount <= 0 ? 'none'
      : b.remaining === 0 ? 'paid'
      : due && today > addDays(due, LATE_AFTER_DAYS) ? 'late'
      : b.remaining < b.amount ? 'part'
      : 'waiting';
    return { start: b.start, close: b.close, amount: b.amount / 100, remaining: b.remaining / 100, due, paidOn: b.paidOn, state };
  });
  const used = Math.max(0, closed.reduce((s, b) => s + b.remaining, 0) + amount - credit) / 100;
  const limit = typeof card.creditLimit === 'number' && card.creditLimit > 0 ? card.creditLimit : null;
  return {
    used,
    left: limit === null ? null : Math.max(0, limit - used),
    usedPct: limit === null ? null : (used / limit) * 100,
    open: { start, close, amount: (amount - credit) / 100, due: billDue(close, card.paymentDay) },
    unpaid: bills.find((b) => b.remaining > 0) ?? null,
    bills: bills.reverse(),
  };
}

/**
 * The debts with each linked card's balance set to what its rows say. Returns
 * `debts` itself when nothing changes. It takes no "today": what is owed after
 * the last row is the same on any day, so the browser and the server agree.
 */
export function syncCardBalances(
  debts: Debt[],
  txs: readonly DailyTransaction[],
  transferIds: ReadonlySet<string> | (() => ReadonlySet<string>),
  accountLabels: Record<string, string>,
): Debt[] {
  if (!debts.some(isLinkedCard)) return debts;
  const ids = typeof transferIds === 'function' ? transferIds() : transferIds;
  let changed = false;
  const next = debts.map((d) => {
    if (!isLinkedCard(d)) return d;
    const last = cardRows(d.bankAccount!, txs, accountLabels).reduce((m, t) => (DAY_RE.test(t.date) && t.date.slice(0, 10) > m ? t.date.slice(0, 10) : m), '');
    const status = last ? cardStatus(d, txs, ids, accountLabels, last) : null;
    if (!status || status.used === d.balance) return d;
    changed = true;
    return { ...d, balance: status.used };
  });
  return changed ? next : debts;
}

/** One bill as the reminder reads it. */
export interface CardDue {
  name: string;
  due: string;
  /** The period is still open, so there is nothing to pay yet. */
  open: boolean;
}

/** The payment days ahead and behind for every linked card: unpaid bills and the open period. */
export function cardDues(
  debts: readonly Debt[],
  txs: readonly DailyTransaction[],
  rules: TransferRule[],
  accountLabels: Record<string, string>,
  today: string,
): CardDue[] {
  const cards = debts.filter((d) => isLinkedCard(d) && isCardDay(d.paymentDay, 31));
  if (!cards.length) return [];
  const ids = excludedTransferIds([...txs], rules);
  return cards.flatMap((d) => {
    const s = cardStatus(d, txs, ids, accountLabels, today);
    if (!s) return [];
    return [
      ...s.bills.filter((b) => b.remaining > 0 && b.due).map((b) => ({ name: d.name, due: b.due!, open: false })),
      ...(s.open.due ? [{ name: d.name, due: s.open.due, open: true }] : []),
    ];
  });
}

/**
 * The card bills in the ledger: the id of each payment out, with the row on the
 * card it paid. Only pairs that count as transfers now (`transferIds`), so a
 * row marked "not a transfer" is not in it.
 */
export function cardPayments(txs: DailyTransaction[], transferIds: ReadonlySet<string>): Map<string, DailyTransaction> {
  const out = new Map<string, DailyTransaction>();
  const skip = new Set(txs.filter((t) => t.segment === 'notTransfer').map((t) => t.id));
  const { partner } = findInternalTransfers(txs, skip);
  if (!partner.size) return out;
  const cards = new Set(txs.filter((t) => t.accountType === 'CARD' && t.account).map((t) => t.account));
  const byId = new Map(txs.map((t) => [t.id, t]));
  for (const t of txs) {
    const inn = t.kind === 'income' ? undefined : byId.get(partner.get(t.id) ?? '');
    if (inn && cards.has(inn.account) && transferIds.has(t.id) && transferIds.has(inn.id)) out.set(t.id, inn);
  }
  return out;
}
