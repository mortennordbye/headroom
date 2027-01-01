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
// The rule is per account (skatteloven § 10-21): deposits left on one
// aksjesparekonto do not cover a withdrawal from another. The room is therefore
// worked out for each account and added up, and it is unknown when the split is.
//
// The facts come from the holdings import when it has them, else from what the
// user typed in (assets.portfolioAccountType, assets.portfolioDeposits).

import type { Assets } from '../../context/FinanceContext';
import { bsuDepositedAfterPosting } from '../bsu';
import { isIsoDay } from './dates';
import { importedNetDeposits, isAksjesparekonto, isEmptyAccount, lastImportDay, sumHoldings, type HoldingsAccount, type HoldingsState } from './model';

/** What the user can enter. An ASK is named so that isAksjesparekonto reads it as it reads an import's type. */
export const PORTFOLIO_ACCOUNT_TYPES = ['aksjesparekonto', 'ordinary'] as const;
export type PortfolioAccountType = typeof PORTFOLIO_ACCOUNT_TYPES[number];

export type AccountFactSource = 'import' | 'manual';

/**
 * Why there is no room to show for an aksjesparekonto: the deposits are not
 * known; there are several and the deposits on each are not known; the import has
 * an account of unknown type, which may hold some of the deposits; or it stands
 * beside another account and the portfolio changed after the import, so its own
 * value is not known.
 */
export type RoomUnknown = 'deposits' | 'severalAsks' | 'accountType' | 'askValue';

export interface PortfolioAccount {
  /** 'both': an aksjesparekonto and another account. Null = not known. */
  type: PortfolioAccountType | 'both' | null;
  typeSource: AccountFactSource | null;
  /** Deposits left on the aksjesparekontoer, kr. Null = not known, or no aksjesparekonto. */
  deposits: number | null;
  depositsSource: AccountFactSource | null;
  /** YYYY-MM-DD the deposits are known up to: the import or its last booking, or the
   *  day they were typed in. Null for deposits stored without a day. */
  depositsAsOf: string | null;
  /** What can be taken out with no tax: per account the deposits left, at most its value. Null = not known. */
  taxFreeRoom: number | null;
  /** The portfolio is below the figure the import wrote and the deposits are older
   *  than the drop can be: a withdrawal may have used them, so the room is at most this. */
  taxFreeRoomIsMax: boolean;
  /** Set when there is an aksjesparekonto but no room to show. */
  roomUnknown: RoomUnknown | null;
  /** The portfolio is no longer the figure the import wrote. */
  changedSinceImport: boolean;
  /** The last import gives everything, so there is nothing to type in. */
  importDecides: boolean;
}

export const isPortfolioAccountType = (v: unknown): v is PortfolioAccountType =>
  PORTFOLIO_ACCOUNT_TYPES.includes(v as PortfolioAccountType);

const known = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : null);

type AccountFields = 'portfolio' | 'portfolioAccountType' | 'portfolioDeposits' | 'portfolioDepositsAsOf';

const portfolioAccounts = (holdings: HoldingsState): HoldingsAccount[] =>
  holdings.accounts.filter(a => a.target === 'portfolio' && !isEmptyAccount(a));

const valueOf = (list: HoldingsAccount[]): number => list.reduce((s, a) => s + sumHoldings(a.holdings).value, 0);

/** The earlier of two days; null (not known) when either is. */
const earliest = (a: string | null, b: string | null): string | null => (a === null || b === null ? null : a < b ? a : b);

/**
 * The portfolio's account type, deposits left and tax-free room. For the type an
 * import wins. For the deposits the last import wins while the portfolio is still
 * the figure it wrote; else the source that knows the later day is used. An
 * import that did not carry the aksjesparekonto says nothing about its deposits,
 * so they keep the day of the import that brought them.
 */
export function portfolioAccount(assets: Pick<Assets, AccountFields>, holdings: HoldingsState): PortfolioAccount {
  const typed = isPortfolioAccountType(assets.portfolioAccountType) ? assets.portfolioAccountType : null;
  const typedDeposits = known(assets.portfolioDeposits);
  const typedAsOf = assets.portfolioDepositsAsOf ?? null;
  const today = known(assets.portfolio);
  const held = portfolioAccounts(holdings);
  const knownAsks = held.filter(isAksjesparekonto);
  // A CSV has no account type, so an account can be there with an unknown one.
  const untyped = held.filter(a => a.type === '');
  const importedValue = Math.round(holdings.applied?.portfolio ?? valueOf(held));
  const changedSinceImport = held.length > 0 && (today === null || Math.round(today) !== importedValue);
  const none = { deposits: null, depositsSource: null, depositsAsOf: null, taxFreeRoom: null, taxFreeRoomIsMax: false, roomUnknown: null, changedSinceImport };

  if (knownAsks.length === 0 && held.length > 0 && untyped.length === 0) {
    return { ...none, type: 'ordinary', typeSource: 'import', importDecides: true };
  }
  if (knownAsks.length === 0 && typed !== 'aksjesparekonto') {
    return { ...none, type: typed, typeSource: typed && 'manual', importDecides: false };
  }

  // An account of unknown type may be an aksjesparekonto too.
  const asks = [...knownAsks, ...untyped];
  const mixed = asks.length < held.length;
  const parts = asks.map(a => importedNetDeposits(a, holdings));
  const imported = asks.length > 0 && untyped.length === 0 && parts.every(p => p !== null)
    ? parts.reduce((s, p) => ({ amount: s.amount + p.amount, at: earliest(s.at, p.at) }), { amount: 0, at: parts[0].at })
    : null;
  const lastImport = lastImportDay(holdings);
  const upToDate = imported !== null && imported.at !== null && imported.at >= lastImport && !changedSinceImport;
  // Same day: a file that came in later knows that day too, and one from earlier that day was typed over.
  const typedIsNewer = typedDeposits !== null && parts.every(p =>
    p === null || p.at === null || (typedAsOf !== null && (typedAsOf > p.at || (typedAsOf === p.at && p.importedOn === p.at))));
  const useImport = imported !== null && (upToDate || !typedIsNewer);
  const deposits = useImport ? Math.round(imported.amount) : typedDeposits;

  const room = (): number | RoomUnknown => {
    if (asks.length > 1 && !useImport) return untyped.length > 0 ? 'accountType' : 'severalAsks';
    if (deposits === null || today === null) return 'deposits';
    if (mixed && changedSinceImport) return 'askValue';
    // One aksjesparekonto and nothing beside it is the whole portfolio, today's value included.
    if (asks.length <= 1 && !mixed) return Math.min(deposits, today);
    const perAccount = asks.map((a, i) => Math.min(useImport ? parts[i]?.amount ?? 0 : deposits, Math.max(0, sumHoldings(a.holdings).value)));
    return Math.min(perAccount.reduce((sum, v) => sum + v, 0), today);
  };
  const r = room();
  const beforeDrop = useImport || typedAsOf === null || typedAsOf < (holdings.appliedAt?.portfolio ?? holdings.importedAt ?? '');
  return {
    type: mixed ? 'both' : 'aksjesparekonto',
    typeSource: knownAsks.length > 0 ? 'import' : 'manual',
    deposits,
    depositsSource: deposits === null ? null : useImport ? 'import' : 'manual',
    depositsAsOf: deposits === null ? null : useImport ? imported.at : typedAsOf,
    taxFreeRoom: typeof r === 'number' ? Math.round(r) : null,
    taxFreeRoomIsMax: held.length > 0 && typeof r === 'number' && r > 0 && today !== null && Math.round(today) < importedValue && beforeDrop,
    roomUnknown: typeof r === 'number' ? null : r,
    changedSinceImport,
    importDecides: upToDate,
  };
}

/** The typed-in fields as they are stored: an ordinary account has no deposits to track, and not entered is absent. */
export function portfolioAccountFields(
  type: PortfolioAccountType | undefined, deposits: number | undefined, asOf: string | undefined,
): Pick<Assets, 'portfolioAccountType' | 'portfolioDeposits' | 'portfolioDepositsAsOf'> {
  const kr = type === 'ordinary' ? null : known(deposits);
  return {
    ...(type ? { portfolioAccountType: type } : {}),
    ...(kr === null ? {} : { portfolioDeposits: kr, ...(isIsoDay(asOf) ? { portfolioDepositsAsOf: asOf } : {}) }),
  };
}

/**
 * The typed-in deposits after an automatic transfer into the portfolio: the
 * transfer is a deposit, so they follow it, as the BSU total does. No patch when
 * no deposits are entered, or when another account stands beside the
 * aksjesparekonto: the transfer may have gone there.
 */
export function depositsAfterTransfer(a: Assets, newPortfolio: number, holdings: HoldingsState): Pick<Assets, 'portfolioDeposits'> {
  if (portfolioAccount(a, holdings).type === 'both') return {};
  const deposits = bsuDepositedAfterPosting(a.portfolioDeposits, a.portfolio, newPortfolio);
  return deposits === undefined ? {} : { portfolioDeposits: deposits };
}

/**
 * The assets after a holdings import on `day`: typed-in deposits are dropped when
 * the imports know every aksjesparekonto's deposits up to the same day or later.
 * Kept, they would come back when a later file without deposits (a holdings CSV)
 * takes the import's figure away. A figure typed over an import that same day
 * stays when another import follows on a later day.
 */
export function depositsAfterImport(a: Assets, next: HoldingsState, day: string): Assets {
  if (a.portfolioDeposits === undefined) return a;
  const typedAsOf = a.portfolioDepositsAsOf ?? '';
  const asks = portfolioAccounts(next).filter(isAksjesparekonto);
  const knowsBetter = (x: HoldingsAccount): boolean => {
    const p = importedNetDeposits(x, next);
    if (!p || p.at === null || p.importedOn === null) return false;
    return p.at > typedAsOf || (p.at === typedAsOf && (p.importedOn > typedAsOf || p.importedOn === day));
  };
  if (asks.length === 0 || !asks.every(knowsBetter)) return a;
  const { portfolioDeposits: _deposits, portfolioDepositsAsOf: _asOf, ...rest } = a;
  return rest;
}

/**
 * The sentences under a known tax-free room, in order: the portfolio changed
 * after the imported deposits (was money taken out?), the figures were typed in,
 * the day withdrawals are counted up to, and the rule. With the first two the
 * rule gives way, so the note stays short on a phone.
 */
export type TaxFreeRoomNote = 'changed' | 'manual' | 'asOf' | 'noDay' | 'rule';

export function taxFreeRoomNotes(account: PortfolioAccount): TaxFreeRoomNote[] {
  const manual = account.depositsSource === 'manual';
  const changed = account.taxFreeRoomIsMax || (!manual && account.changedSinceImport);
  const notes: TaxFreeRoomNote[] = [];
  if (changed) notes.push('changed');
  if (manual) notes.push('manual');
  if (account.depositsAsOf) notes.push('asOf');
  else if (!manual) notes.push('noDay');
  if (!(changed && manual)) notes.push('rule');
  return notes;
}
