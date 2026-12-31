import type { DailyTransaction, Saving, SavingsAccount } from '../context/FinanceContext';
import { parseAccountNumber } from './transfers';

/**
 * The label a transaction's account is shown and grouped under: the user's
 * custom name if set, else the bank-provided account name, else the bank name.
 * Returns null for manual rows (no connected account). Two accounts given the
 * same custom name resolve to the same label — that's how "merging" works.
 */
export function accountGroupLabel(tx: DailyTransaction, accountLabels: Record<string, string>): string | null {
  if (!tx.account) return null;
  return accountLabels[tx.account] || tx.accountName || tx.bank || null;
}

/**
 * The key a transaction groups/filters under. A custom label groups every account
 * that shares it (opt-in "merge"); otherwise each account is its own group keyed
 * by its account id — so filtering scopes to the *specific* account, not to
 * everything that happens to share a bank-provided holder name.
 */
export function accountGroupKey(tx: DailyTransaction, accountLabels: Record<string, string>): string | null {
  if (!tx.account) return null;
  return accountLabels[tx.account] || tx.account;
}

/**
 * The connected bank account shown as `name` (its custom or bank name, case and
 * spacing ignored) and its account number (`parseAccountNumber`), from the
 * synced rows; null when no such account carries a valid number, or the name
 * fits more than one.
 * Lets a saving to a savings account offer that account's number.
 */
export function connectedAccountNamed(
  txs: DailyTransaction[],
  accountLabels: Record<string, string>,
  name: string,
): { label: string; accountNumber: string } | null {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const want = norm(name);
  if (!want) return null;
  const found = new Map<string, string>();
  for (const tx of txs) {
    const label = accountGroupLabel(tx, accountLabels);
    if (!label || norm(label) !== want) continue;
    const n = parseAccountNumber(tx.accountNumber);
    if (n) found.set(n, label);
  }
  if (found.size !== 1) return null;
  const [[accountNumber, label]] = found;
  return { label, accountNumber };
}

/**
 * The user's own savings accounts with a known number, to pick from on a manual
 * transaction: the account of each saving that has a number, and each savings
 * account that is also a connected bank account. One row a number, the saving's
 * first, since that is the number a saving is matched on (`savingsMatch.ts`).
 */
export function savingsAccountNumbers(
  savings: Saving[],
  accounts: SavingsAccount[],
  txs: DailyTransaction[],
  accountLabels: Record<string, string>,
): { accountNumber: string; label: string }[] {
  const found = new Map<string, string>();
  for (const s of savings) {
    const n = parseAccountNumber(s.accountNumber);
    const account = s.destinationKind === 'savingsAccount' ? accounts.find((a) => a.id === s.savingsAccountId) : undefined;
    if (n && !found.has(n)) found.set(n, account?.name ?? s.name);
  }
  for (const a of accounts) {
    const n = connectedAccountNamed(txs, accountLabels, a.name)?.accountNumber;
    if (n && !found.has(n)) found.set(n, a.name);
  }
  return [...found].map(([accountNumber, label]) => ({ accountNumber, label }));
}
