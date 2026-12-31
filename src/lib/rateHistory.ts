// Past rates on the current mortgage and on the debts. `rente` / `rate` is always today's rate;
// a past rate says until which month (that month included) it applied. The rate
// a month is charged at is the rate of the payment made in that month, as the
// monthly postings charge it.
import { addMonthsKey } from './date';
import { calcLoanPayment, type LoanType } from './calculations';

export interface PastRate {
  /** Nominal rate a year, %. */
  ratePct: number;
  /** Last month 'YYYY-MM' it applied. */
  until: string;
}

const isMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

/** The well-formed rows, oldest first, one per month (the last given wins). */
export function sanitizeRateHistory(v: unknown): PastRate[] {
  if (!Array.isArray(v)) return [];
  const byMonth = new Map<string, PastRate>();
  for (const row of v) {
    const { ratePct, until } = (row ?? {}) as Partial<PastRate>;
    if (typeof ratePct === 'number' && Number.isFinite(ratePct) && ratePct >= 0 && isMonth(until)) byMonth.set(until, { ratePct, until });
  }
  return [...byMonth.values()].sort((a, b) => a.until.localeCompare(b.until));
}

/** The interest the user can deduct on the loan of the home they moved from, in
 *  the year of the move. That loan's own data is gone after the move (move.ts). */
export interface PriorLoanInterest {
  year: number;
  /** kr: the user's own part, or their chosen part of both's for spouses. */
  amount: number;
}

const isPriorLoanInterest = (v: unknown): v is PriorLoanInterest => {
  const p = v as PriorLoanInterest | null | undefined;
  return Number.isInteger(p?.year) && Number.isFinite(p?.amount) && p!.amount >= 0;
};

/** The stored interest on the loan before a move (`homeowner.priorLoanInterest`)
 *  when it is for `year`; undefined = none, or not known. */
export function priorLoanInterestOf(h: { priorLoanInterest?: unknown } | null | undefined, year: number): number | undefined {
  const p = h?.priorLoanInterest;
  return isPriorLoanInterest(p) && p.year === year ? p.amount : undefined;
}

/** A loan slice or debt with a malformed `loanType`, `rateHistory` or
 *  `priorLoanInterest` repaired (the server refuses to save one), and without a past
 *  rate that says it still applies in `month`, today's month: that would replace
 *  today's rate. Returns its input when all are fine. */
export function repairLoanFields<T>(loan: T, month?: string): T {
  if (!loan || typeof loan !== 'object' || Array.isArray(loan)) return loan;
  const { loanType, rateHistory, priorLoanInterest, ...rest } = loan as Record<string, unknown>;
  const typeOk = loanType === undefined || loanType === 'annuity' || loanType === 'serial';
  const history = sanitizeRateHistory(rateHistory).filter(r => month === undefined || r.until < month);
  const historyOk = rateHistory === undefined || JSON.stringify(history) === JSON.stringify(rateHistory);
  const priorOk = priorLoanInterest === undefined || isPriorLoanInterest(priorLoanInterest);
  if (typeOk && historyOk && priorOk) return loan;
  return {
    ...rest, ...(typeOk && loanType ? { loanType } : {}), ...(history.length ? { rateHistory: history } : {}),
    ...(priorOk && priorLoanInterest ? { priorLoanInterest } : {}),
  } as T;
}

/** The rate a payment in `month` was charged at: the past rate that still
 *  applied then, else today's (`currentRate`). */
export function rateAt(history: readonly PastRate[] | undefined, currentRate: number, month: string): number {
  return history?.find(r => month <= r.until)?.ratePct ?? currentRate;
}

/**
 * The loan with `ratePct` as today's rate, new from `from`: the rate before it
 * is kept as a past rate until the month before. What was recorded for `from`
 * and later goes, since the new rate covers those months.
 */
export function withRateChange<T extends { rente?: number; rateHistory?: PastRate[] }>(h: T, ratePct: number, from: string): T {
  const history = sanitizeRateHistory(h.rateHistory);
  const until = addMonthsKey(from.slice(0, 7), -1);
  const before = rateAt(history, h.rente ?? NaN, until);
  const rateHistory = [
    ...history.filter(r => r.until < until),
    ...(Number.isFinite(before) && before !== ratePct ? [{ ratePct: before, until }] : []),
  ];
  const { rateHistory: _old, ...rest } = h;
  return { ...rest, rente: ratePct, ...(rateHistory.length ? { rateHistory } : {}) } as T;
}

/** `withRateChange` for a debt, whose rate is `rate`. */
export function withDebtRateChange<T extends { rate: number; rateHistory?: PastRate[] }>(d: T, ratePct: number, from: string): T {
  const { rente, rateHistory } = withRateChange({ rente: d.rate, rateHistory: d.rateHistory }, ratePct, from);
  const { rateHistory: _old, ...rest } = d;
  return { ...rest, rate: rente, ...(rateHistory ? { rateHistory } : {}) } as T;
}

export interface YearInterestLoan {
  /** The balance after the payment in `balanceAsOf`. */
  balance: number;
  balanceAsOf: string;
  /** Payments left after `balanceAsOf`. */
  monthsLeft: number;
  /** Today's rate, %. */
  ratePct: number;
  rateHistory: readonly PastRate[] | undefined;
  loanType?: LoanType;
  /** Month the loan was paid out; the first payment is the month after. */
  startDate?: string;
  /** The last month it was paid, when it ended. */
  until?: string;
  /** The balance recorded after the payment of an earlier month, when there is one. */
  recorded?: (month: string) => number | undefined;
}

/** The part of a balance of 1 that the next payment takes, with `monthsLeft` payments left. */
const principalShare = (ratePct: number, monthsLeft: number, loanType?: LoanType) =>
  calcLoanPayment(1, ratePct, monthsLeft / 12, loanType) - ratePct / 1200;

/** The balance after one payment: the bank prices the loan over the months left at the month's rate. */
export function balanceAfterPayment(balance: number, ratePct: number, monthsLeft: number, loanType?: LoanType): number {
  return monthsLeft > 1 ? Math.max(0, balance * (1 - principalShare(ratePct, monthsLeft, loanType))) : 0;
}

/** The balance before a payment that left `balance`, with `monthsLeft` payments left when it was made. */
export function balanceBeforePayment(balance: number, ratePct: number, monthsLeft: number, loanType?: LoanType): number {
  return balance / (1 - principalShare(ratePct, monthsLeft, loanType));
}

/**
 * The interest paid January to December of `year`, the year it is deducted in,
 * each month at the rate that applied then. The balance is followed from
 * `balanceAsOf` both ways, one payment a month; a recorded balance of an
 * earlier month is used as it is, so an extra paydown counts from when it was
 * made. Null when nothing is owed or the balance date is not known.
 */
export function yearInterest(loan: YearInterestLoan, year: number): number | null {
  const { balance, balanceAsOf, monthsLeft, ratePct, rateHistory, loanType, startDate, until, recorded } = loan;
  const jan = `${year}-01`;
  const dec = `${year}-12`;
  const rate = (m: string) => rateAt(rateHistory, ratePct, m);
  if (!(balance > 0) || !(monthsLeft > 0) || !isMonth(balanceAsOf)) return null;
  let total = 0;
  const add = (m: string, before: number) => {
    if (m >= jan && m <= dec && !(startDate && m <= startDate.slice(0, 7)) && !(until && m > until)) total += before * rate(m) / 1200;
  };
  let after = balance;
  let left = monthsLeft;
  for (let m = balanceAsOf; m >= jan; m = addMonthsKey(m, -1)) {
    left += 1;
    const before = recorded?.(addMonthsKey(m, -1)) ?? balanceBeforePayment(after, rate(m), left, loanType);
    add(m, before);
    after = before;
  }
  let bal = balance;
  left = monthsLeft;
  for (let m = addMonthsKey(balanceAsOf, 1); m <= dec && left > 0; m = addMonthsKey(m, 1)) {
    add(m, bal);
    bal = balanceAfterPayment(bal, rate(m), left, loanType);
    left -= 1;
  }
  return Number.isFinite(total) ? total : null;
}
