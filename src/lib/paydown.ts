import type { BalanceSnapshot } from '../context/FinanceContext';
import { calcLoanPayment, calcMonthlyPayment, type LoanType } from './calculations';
import { addMonthsKey } from './date';
import { currentMortgage } from './existingMortgage';
import { settlesOnLegacyPlaceholder } from './mortgageSlices';
import { balanceAfterPayment, rateAt } from './rateHistory';

// Mortgage plan-vs-actual (HISTORY_PLAN §6.3). The plan curve is anchored at the
// earliest recorded owner-mode mortgage balance using that month's rate/term; the actual
// curve is each recorded month's mortgage balance. When past rates are recorded
// (rateHistory.ts), each month is charged at its own rate and the plan reprices
// the payment when the rate changes, as the bank does. All computed from snapshots so
// nothing is stored twice.

export interface PaydownPoint {
  monthKey: string;
  /** Recorded mortgage balance that month. */
  actual: number;
  /** Where the original amortization plan says the balance should be. */
  plan: number;
}

export interface PaydownVsPlan {
  points: PaydownPoint[];
  anchorMonth: string | null;
  /** plan − actual at the latest recorded month. >0 = ahead (balance lower than plan). */
  aheadBy: number;
  /** aheadBy expressed in months of scheduled payment (sign matches aheadBy). */
  monthsAhead: number;
  /** Anchor balance − latest actual balance: principal actually repaid to date. */
  principalPaid: number;
  /** Estimated interest paid along the actual path to date (trapezoidal over
   *  recorded months; approximate when months are missing). */
  interestPaid: number;
  /** The scheduled monthly payment of the anchored plan. With past rates or a
   *  serial loan, where it changes: the one due after the latest recorded month. */
  monthlyPayment: number;
}

const EMPTY: PaydownVsPlan = {
  points: [], anchorMonth: null, aheadBy: 0, monthsAhead: 0,
  principalPaid: 0, interestPaid: 0, monthlyPayment: 0,
};

const monthIndex = (key: string): number => {
  const [y, m] = key.split('-').map(Number);
  return y * 12 + (m - 1);
};

/** The month's mortgage as recorded, read like today's (`currentMortgage`):
 *  the whole loan, with the current loan's rate and term in the owner modes. A
 *  first buyer's Assets debt has neither, so its plan holds flat. */
function snapshotMortgage(snap: BalanceSnapshot, month: string) {
  return currentMortgage(snap.housingMode, snap.assets, snap.homeowner, snap.transition, month);
}
const mortgageBalance = (snap: BalanceSnapshot, month: string): number => snapshotMortgage(snap, month).fullBalance;

/** Plan balance after `k` monthly payments of `payment` at `monthlyRate`. With
 *  no payment (a term of 0, or no rate and term) the plan holds flat. */
function planBalanceAfter(principal: number, monthlyRate: number, payment: number, k: number): number {
  if (!(payment > 0)) return principal;
  let b = principal;
  for (let i = 0; i < k; i++) {
    const interest = b * monthlyRate;
    b -= payment - interest;
    if (b <= 0) return 0;
  }
  return Math.max(0, b);
}

/** The plan stepped month by month at each month's rate and the loan's type:
 *  the balance after 0..`steps` payments, and the payment due after the last. */
function steppedPlan(
  principal: number, anchorMonth: string, termMonths: number, steps: number,
  rateIn: (month: string) => number, loanType: LoanType | undefined,
): { balances: number[]; payment: number } {
  const balances = [principal];
  for (let k = 1; k <= steps; k++) {
    balances.push(balanceAfterPayment(balances[k - 1], rateIn(addMonthsKey(anchorMonth, k)), termMonths - k + 1, loanType));
  }
  // A plan already paid off has no next payment: use its first one.
  const left = termMonths - steps;
  const payment = left > 0
    ? calcLoanPayment(balances[steps], rateIn(addMonthsKey(anchorMonth, steps + 1)), left / 12, loanType)
    : calcLoanPayment(principal, rateIn(addMonthsKey(anchorMonth, 1)), termMonths / 12, loanType);
  return { balances, payment };
}

export function paydownVsPlan(snapshots: Record<string, BalanceSnapshot>): PaydownVsPlan {
  const recorded = Object.keys(snapshots).sort();
  // A completed move replaced the loan (homeowner.loanSince): the months before
  // it are another loan, so neither the plan nor the actual curve spans them.
  const since = snapshots[recorded[recorded.length - 1]]?.homeowner?.loanSince;
  const months = typeof since === 'string' ? recorded.filter(m => m >= since) : recorded;
  // Sold: the latest month has no mortgage and no home it could be paid off on
  // (a first-buyer month, or no house value). There is no loan left to compare.
  const lastMonth = months[months.length - 1];
  if (lastMonth) {
    const last = snapshotMortgage(snapshots[lastMonth], lastMonth);
    const houseValue = snapshots[lastMonth].assets?.houseValue;
    if (last.fullBalance <= 0 && (!last.amortises || !(typeof houseValue === 'number' && houseValue > 0))) return EMPTY;
  }
  // A month whose only balance is an old copy of the 3 000 000 placeholder is
  // not a loan anyone entered, so it never anchors the plan.
  const candidates = months.filter(m => !settlesOnLegacyPlaceholder(snapshots[m], m));
  // Anchor at the first owner-mode month: a first-buyer month before it has no
  // rate or term, so a plan from there would hold flat and make every later
  // month look ahead. Only when no month is owner-mode is the flat debt used.
  const anchorMonth = candidates.find(m => { const o = snapshotMortgage(snapshots[m], m); return o.fullBalance > 0 && o.amortises; })
    ?? candidates.find(m => mortgageBalance(snapshots[m], m) > 0) ?? null;
  if (!anchorMonth) return EMPTY;

  const anchor = snapshotMortgage(snapshots[anchorMonth], anchorMonth);
  const anchorBalance = anchor.fullBalance;
  const rate = anchor.ratePct;
  const term = anchor.paymentTermMonths / 12;
  const monthlyRate = rate / 100 / 12;
  const anchorIdx = monthIndex(anchorMonth);
  // The loan's type and past rates as last recorded: the months before they
  // were entered are the same loan.
  const { loanType, rateHistory, ratePct: latestRate } = snapshotMortgage(snapshots[lastMonth], lastMonth);
  const stepped = anchor.amortises && anchor.paymentTermMonths > 0 && (loanType || rateHistory)
    ? steppedPlan(anchorBalance, anchorMonth, anchor.paymentTermMonths, monthIndex(lastMonth) - anchorIdx,
      m => (rateHistory ? rateAt(rateHistory, latestRate, m) : rate), loanType)
    : null;
  const monthlyPayment = stepped ? stepped.payment : calcMonthlyPayment(anchorBalance, rate, term);

  const points: PaydownPoint[] = months
    .filter(m => monthIndex(m) >= anchorIdx)
    .map(m => ({
      monthKey: m,
      actual: mortgageBalance(snapshots[m], m),
      plan: stepped
        ? stepped.balances[monthIndex(m) - anchorIdx]
        : planBalanceAfter(anchorBalance, monthlyRate, monthlyPayment, monthIndex(m) - anchorIdx),
    }));

  // Trapezoidal interest estimate along the actual balances between recorded months.
  let interestPaid = 0;
  for (let i = 1; i < points.length; i++) {
    const gap = monthIndex(points[i].monthKey) - monthIndex(points[i - 1].monthKey);
    const [from, to] = [points[i - 1].actual, points[i].actual];
    if (!rateHistory) {
      interestPaid += (from + to) / 2 * monthlyRate * gap;
      continue;
    }
    for (let j = 1; j <= gap; j++) {
      const avg = from + (to - from) * (j - 0.5) / gap;
      interestPaid += avg * rateAt(rateHistory, latestRate, addMonthsKey(points[i - 1].monthKey, j)) / 1200;
    }
  }

  const latest = points[points.length - 1];
  const aheadBy = latest.plan - latest.actual;
  return {
    points,
    anchorMonth,
    aheadBy,
    monthsAhead: monthlyPayment > 0 ? aheadBy / monthlyPayment : 0,
    principalPaid: anchorBalance - latest.actual,
    interestPaid,
    monthlyPayment,
  };
}
