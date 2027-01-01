import type { HomeownerData, Residence } from '../context/FinanceContext';
import { currentResidence } from './property';
import { priorLoanInterestOf } from './rateHistory';

/** What the year of `month` means for the interest on the current loan. */
export interface LoanYear {
  /** The loan is new this year (or a figure is stored): the interest on a loan
   *  before it, in another home or refinanced, can be given. */
  asksPrior: boolean;
  /** There can have been such a loan and its interest is not given. Not for a first home. */
  priorMissing: boolean;
  /** The month the loan was paid out, when it is in this year: a part of the year counts. */
  startsIn?: string;
  /** The home was bought this year and the loan has no start month, so the whole year counts. */
  startMissing: boolean;
}

export function loanYear(
  h: Partial<Pick<HomeownerData, 'startDate' | 'loanSince' | 'priorLoanInterest'>> | null | undefined,
  residences: Residence[] | undefined,
  month: string,
): LoanYear {
  const year = month.slice(0, 4);
  const inYear = (d: string | null | undefined) => typeof d === 'string' && d.startsWith(year);
  const stored = priorLoanInterestOf(h, Number(year)) !== undefined;
  const home = currentResidence(residences ?? []);
  const boughtThisYear = inYear(home?.moveInDate);
  const start = h?.startDate || h?.loanSince;
  const asksPrior = stored || inYear(h?.startDate) || inYear(h?.loanSince);
  // No other home was lived in this year, so there was no loan on one.
  const firstHome = boughtThisYear && !inYear(h?.loanSince)
    && (residences ?? []).every(r => r === home || (!!r.moveOutDate && r.moveOutDate < year));
  return {
    asksPrior,
    priorMissing: asksPrior && !stored && !firstHome,
    ...(inYear(start) ? { startsIn: start!.slice(0, 7) } : {}),
    startMissing: boughtThisYear && !start,
  };
}
