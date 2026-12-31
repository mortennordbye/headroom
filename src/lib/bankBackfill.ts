// What a re-fetch of older bank rows (server/bank.js backfillRows, POST
// /api/bank/backfill) did, for the bank card and the MCP server.
import type { DailyTransaction } from '../context/FinanceContext';
import { excludedTransferIds, type TransferRule } from './transferRules';

export interface BackfillResult {
  /** Each row that got one or more of its missing fields. */
  filled: { id: string; fields: ('account' | 'bank' | 'accountNumber' | 'counterpartyAccountNumber')[] }[];
  /** Rows left alone: the bank sent a row that can be theirs, but it is not certain. */
  uncertain: number;
  /** How each bank answered, and the day of the oldest row it sent. */
  banks: { bank: string | null; status: 'ok' | 'relink' | 'rateLimited' | 'failed'; from: string | null }[];
  dailyTransactions: DailyTransaction[];
  rev: number;
  prevRev: number;
}

/**
 * The stored bank rows that miss their account or its number. Loan accounts never
 * get a number (server `ownAccountNumber`), and neither does an account in
 * `numberless`: one whose bank gives none.
 */
export function rowsMissingAccount(txs: DailyTransaction[], numberless: ReadonlySet<string>): DailyTransaction[] {
  return txs.filter((t) => t.id.startsWith('eb-') && t.accountType !== 'LOAN'
    && (!t.account || (!t.accountNumber && !numberless.has(t.account))));
}

/** Connected accounts whose bank gives no account number, for `rowsMissingAccount`. */
export function numberlessAccounts(connections: { accounts?: { key?: string; iban?: string | null }[] }[]): Set<string> {
  return new Set(connections.flatMap((c) => c.accounts ?? []).flatMap((a) => (a.key && !a.iban ? [a.key] : [])));
}

/** How many rows count as own-account transfers now and did not before the fields were filled in. */
export function newTransferCount({ dailyTransactions: after, filled }: Pick<BackfillResult, 'dailyTransactions' | 'filled'>, rules: TransferRule[]): number {
  const fieldsOf = new Map(filled.map((f) => [f.id, f.fields]));
  const before = after.map((t) => {
    const row = { ...t };
    for (const f of fieldsOf.get(t.id) ?? []) delete row[f];
    return row;
  });
  const was = excludedTransferIds(before, rules);
  return [...excludedTransferIds(after, rules)].filter((id) => !was.has(id)).length;
}
