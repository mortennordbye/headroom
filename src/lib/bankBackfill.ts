// What a re-fetch of older bank rows (server/bank.js backfillRows, POST
// /api/bank/backfill) can do and did, for the bank card and the MCP server.
import type { DailyTransaction } from '../context/FinanceContext';
import { excludedTransferIds, type TransferRule } from './transferRules';

/** Which stored bank rows miss their account or its number, and which banks can be asked (server `backfillPlan`). */
export interface OlderRows {
  missing: number;
  /** One for each bank that can have such rows. */
  banks: {
    id: string;
    bank: string | null;
    /** 'waiting' = asked a short time ago (`retryAt`); 'tooOld' = all its rows are older than what it sends now. */
    state: 'ready' | 'relink' | 'waiting' | 'tooOld';
    /** The oldest day it sent the last time, and how many of its rows are older. */
    from: string | null;
    older: number;
    retryAt: string | null;
  }[];
}

export interface BackfillResult {
  /** Each row that got one or more of its missing fields. */
  filled: { id: string; fields: ('account' | 'bank' | 'accountNumber' | 'counterpartyAccountNumber')[] }[];
  /** Rows left alone: the bank sent a row that can be theirs, but it is not certain. */
  uncertain: number;
  /** Rows left alone: they are on a linked credit card, or would change what it owes. */
  cards: number;
  /** How each bank answered, the day of the oldest row it sent, and how many rows that still miss fields are older. */
  banks: {
    bank: string | null;
    status: 'ok' | 'rateLimited' | 'failed' | OlderRows['banks'][number]['state'];
    from: string | null;
    older: number;
    retryAt: string | null;
  }[];
  /** What is left after the run. */
  olderRows: OlderRows;
  dailyTransactions: DailyTransaction[];
  rev: number;
  prevRev: number;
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
