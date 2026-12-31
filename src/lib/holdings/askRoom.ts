// What kind of account the fund and share portfolio is in, and how much can be
// taken out of an aksjesparekonto (ASK) with no tax.
//
// The rule (Skatteetaten, «Aksjesparekonto (ASK)»): a withdrawal is taken from
// the deposits first, so it is tax-free until it passes the deposits left on the
// account. What is taken out above them is taxed, after unused
// skjermingsfradrag. The room here is the deposits only; the skjermingsfradrag
// comes on top and has its own figure (assets.shieldingDeduction).
// https://www.skatteetaten.no/person/skatt/hjelp-til-riktig-skatt/aksjer-og-verdipapirer/om/aksjesparekonto-ask/
//
// The facts come from the holdings import when it has them, else from what the
// user typed in (assets.portfolioAccountType, assets.portfolioDeposits).

import type { Assets } from '../../context/FinanceContext';
import { bsuDepositedAfterPosting } from '../bsu';
import { importedNetDeposits, isAksjesparekonto, isEmptyAccount, sumHoldings, type HoldingsState } from './model';

/** What the user can enter. An ASK is named so that isAksjesparekonto reads it as it reads an import's type. */
export const PORTFOLIO_ACCOUNT_TYPES = ['aksjesparekonto', 'ordinary'] as const;
export type PortfolioAccountType = typeof PORTFOLIO_ACCOUNT_TYPES[number];

export type AccountFactSource = 'import' | 'manual';

export interface PortfolioAccount {
  /** 'both': the import has an aksjesparekonto and another account. Null = not known. */
  type: PortfolioAccountType | 'both' | null;
  typeSource: AccountFactSource | null;
  /** Deposits left on the aksjesparekonto, kr. Null = not known, or no aksjesparekonto. */
  deposits: number | null;
  depositsSource: AccountFactSource | null;
  /** YYYY-MM-DD the imported deposits are from; null when typed in or not known. */
  depositsAsOf: string | null;
  /** What can be taken out with no tax: the deposits left, at most the account's value. Null = not known. */
  taxFreeRoom: number | null;
  /** The import gives everything, so what the user typed in is not used. */
  importDecides: boolean;
}

export const isPortfolioAccountType = (v: unknown): v is PortfolioAccountType =>
  PORTFOLIO_ACCOUNT_TYPES.includes(v as PortfolioAccountType);

const known = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : null);

/**
 * The portfolio's account type, deposits left and tax-free room. An import wins
 * over what was typed in, for each fact it knows. Deposits from transactions
 * older than the last holdings import miss what happened since, so a typed-in
 * figure is used before them.
 */
export function portfolioAccount(
  assets: Pick<Assets, 'portfolio' | 'portfolioAccountType' | 'portfolioDeposits'>,
  holdings: HoldingsState,
): PortfolioAccount {
  const typed = isPortfolioAccountType(assets.portfolioAccountType) ? assets.portfolioAccountType : null;
  const typedDeposits = known(assets.portfolioDeposits);
  const held = holdings.accounts.filter(a => a.target === 'portfolio' && !isEmptyAccount(a));
  const asks = held.filter(isAksjesparekonto);
  // A CSV has no account type, so an account can be there with an unknown one.
  const untyped = held.filter(a => a.type === '');
  const sum = (list: typeof held) => list.reduce((s, a) => s + sumHoldings(a.holdings).value, 0);

  if (asks.length === 0 && (held.length === 0 || untyped.length > 0)) {
    const deposits = typed === 'aksjesparekonto' ? typedDeposits : null;
    return {
      type: typed, typeSource: typed && 'manual',
      deposits, depositsSource: deposits === null ? null : 'manual', depositsAsOf: null,
      taxFreeRoom: roomFor(deposits, held.length === 0 ? assets.portfolio : sum(untyped)),
      importDecides: false,
    };
  }
  if (asks.length === 0) {
    return { type: 'ordinary', typeSource: 'import', deposits: null, depositsSource: null, depositsAsOf: null, taxFreeRoom: null, importDecides: true };
  }

  const type = asks.length + untyped.length < held.length ? 'both' : 'aksjesparekonto';
  const parts = asks.map(a => importedNetDeposits(a, holdings));
  // An account of unknown type may be an aksjesparekonto too, so the sum would miss it.
  const imported = untyped.length === 0 && parts.every(p => p !== null)
    ? { amount: parts.reduce((s, p) => s + p.amount, 0), at: parts.map(p => p.at).sort()[0], current: parts.every(p => p.current) }
    : null;
  const useImport = imported !== null && (imported.current || typedDeposits === null);
  const deposits = useImport ? Math.round(imported.amount) : typedDeposits;
  return {
    type, typeSource: 'import',
    deposits,
    depositsSource: deposits === null ? null : useImport ? 'import' : 'manual',
    depositsAsOf: useImport ? imported.at : null,
    taxFreeRoom: roomFor(deposits, sum([...asks, ...untyped])),
    importDecides: useImport && imported.current,
  };
}

/** The deposits left, but no more than the account holds. */
function roomFor(deposits: number | null, value: number): number | null {
  const v = known(value);
  return deposits === null || v === null ? null : Math.round(Math.min(deposits, v));
}

/** The two typed-in fields as they are stored: an ordinary account has no deposits to track, and not entered is absent. */
export function portfolioAccountFields(
  type: PortfolioAccountType | undefined, deposits: number | undefined,
): Pick<Assets, 'portfolioAccountType' | 'portfolioDeposits'> {
  const kr = type === 'ordinary' ? null : known(deposits);
  return { ...(type ? { portfolioAccountType: type } : {}), ...(kr === null ? {} : { portfolioDeposits: kr }) };
}

/**
 * The typed-in deposits after an automatic transfer into the portfolio: the
 * transfer is a deposit, so they follow it, as the BSU total does. No patch when
 * no deposits are entered.
 */
export function depositsAfterTransfer(a: Assets, newPortfolio: number): Pick<Assets, 'portfolioDeposits'> {
  const deposits = bsuDepositedAfterPosting(a.portfolioDeposits, a.portfolio, newPortfolio);
  return deposits === undefined ? {} : { portfolioDeposits: deposits };
}
