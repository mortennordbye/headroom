// User-defined "this destination is one of my own accounts" rules. A rule maps a
// merchant/description match to the meaning: money to this payee is a move
// between the user's own accounts (a card payment, a savings transfer, a debt
// paydown) — NOT new spending.
//
// The app already nets internal transfers when BOTH legs are imported
// (transfers.ts), but a payment to an account the user hasn't connected has no
// counterpart leg to match. These rules cover that gap: any expense row whose
// text matches a rule is added to the internal-transfer set so it drops out of
// spend, the savings rate, and the category charts. Purely additive — an
// unmatched row keeps its current "counts as spend" default. Pure + unit-tested.
import type { DailyTransaction } from '../context/FinanceContext';
import { buildMatchHaystack, normalizeMatchText } from './text';
import { findInternalTransfers, normalizeAccountNumber } from './transfers';
import { isSpend } from './monthlyCashflow';

export interface TransferRule {
  id: string;
  match: string;
}

/** Whether any rule's match is a (case-insensitive) substring of the tx text. */
export function matchesTransferRule(
  tx: Pick<DailyTransaction, 'merchant' | 'description'>,
  rules: TransferRule[],
): boolean {
  if (!rules || !rules.length) return false;
  const hay = buildMatchHaystack(tx.merchant, tx.description);
  for (const r of rules) {
    const m = normalizeMatchText(r.match);
    if (m && hay.includes(m)) return true;
  }
  return false;
}

/**
 * Whether a rule names the row's other account: a rule that is a Norwegian
 * account number (11 digits, dots and spaces allowed, or its IBAN) matches the row's
 * `counterpartyAccountNumber`. The bank often leaves the number out of the text
 * of money coming in ("Fra: <name>"), so a text match alone misses those rows.
 */
export function matchesTransferAccount(
  tx: Pick<DailyTransaction, 'counterpartyAccountNumber'>,
  rules: TransferRule[],
): boolean {
  const other = normalizeAccountNumber(tx.counterpartyAccountNumber);
  if (!/^\d{11}$/.test(other) || !rules?.length) return false;
  return rules.some((r) => normalizeAccountNumber(r.match) === other);
}

/**
 * All transaction ids that are internal (own-account) transfers rather than
 * spending: the two-legged pairs the matcher proves automatically
 * (`findInternalTransferIds`), rows the user marked `segment: 'transfer'`, plus
 * one-legged spends to a destination the user marked as their own account via a
 * `TransferRule`, and rows either way whose other account is an account-number
 * rule (`matchesTransferAccount`): money in from your own account is not income. A row marked `segment: 'notTransfer'` is never in the set: the
 * user's "not a transfer" beats the matcher and the rules. Its matched partner
 * leg leaves the set too (a pair is one move: half of it can't be a transfer),
 * unless the user marked that leg `'transfer'` by hand, a transfer rule matches
 * it, or it pairs with another row once the marked row is out of the match.
 *
 * This is the single source of the app's `internalTransferIds` derivation
 * (FinanceContext) so callers outside React — the MCP server — net transfers out
 * of the spend analysis exactly as the UI does.
 */
export function excludedTransferIds(
  txs: DailyTransaction[],
  rules: TransferRule[],
): Set<string> {
  // Marked rows take no part in the final match, so they can't block or take
  // the leg of a real pair.
  const marked = new Set(txs.filter((tx) => tx.segment === 'notTransfer').map((tx) => tx.id));
  const { ids, partner: pairedAfter } = findInternalTransfers(txs, marked);
  // A row the user marked as a transfer by hand, either direction.
  for (const tx of txs) if (tx.segment === 'transfer') ids.add(tx.id);
  const byRule = new Set<string>();
  if (rules && rules.length) {
    for (const tx of txs) {
      // A row the user marked as an outlay (or as not a transfer) keeps that
      // meaning: a rule is a default per merchant, the row's own segment is the
      // user's choice for it.
      if (tx.segment === 'outlay' || tx.segment === 'notTransfer') continue;
      if ((isSpend(tx) && matchesTransferRule(tx, rules)) || matchesTransferAccount(tx, rules)) {
        ids.add(tx.id);
        byRule.add(tx.id);
      }
    }
  }
  if (marked.size) {
    // The pairs as they were with the marked rows in: a marked row's partner
    // leg is half of the same move, so it counts again too, unless the user or
    // a rule says it is a transfer, or it pairs with another row on its own.
    const { partner: pairedBefore } = findInternalTransfers(txs);
    const segmentOf = new Map(txs.map((tx) => [tx.id, tx.segment]));
    for (const id of marked) {
      const other = pairedBefore.get(id);
      if (other === undefined || marked.has(other)) continue;
      if (segmentOf.get(other) === 'transfer' || byRule.has(other) || pairedAfter.has(other)) continue;
      ids.delete(other);
    }
  }
  return ids;
}
