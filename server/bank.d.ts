// Type surface for the CommonJS Enable Banking engine (server/bank.js), so the
// Vitest mapping tests and any TS consumer get types. Runtime is plain JS.
export interface MappedTransaction {
  id: string;
  date: string;
  description: string;
  // In kroner. For a row in another currency, `originalAmount` and
  // `originalCurrency` are what the bank sent.
  amount: number;
  originalAmount?: number;
  originalCurrency?: string;
  // Sync-only: the bank's own kroner figure (mapEBTransaction), then the kroner
  // amount to store (withNokAmounts). Stripped before the row is stored.
  fx?: { bank?: number; inverse?: number; certain?: boolean; nok?: number };
  // Sync-only: the amount the payment was made in, when that is another currency.
  instructed?: { amount: number; currency: string };
  kind: 'income' | 'expense';
  merchant?: string;
  mcc?: string;
  // Which account/bank the row came from (display only, for the per-account badge).
  account?: string;
  bank?: string;
  accountName?: string;
  // This account's number and the counterparty's, when known: an IBAN, a BBAN,
  // or another identifier the bank uses, whitespace removed.
  accountNumber?: string;
  counterpartyAccountNumber?: string;
  // The account's ISO 20022 cash account type (CACC, SVGS, LOAN, CARD, ...), when known.
  accountType?: string;
  // Categories are assigned client-side; the server only carries them forward
  // across a re-sync (see mergeTransactions).
  category?: string;
  categorySource?: 'auto' | 'manual';
  // Set client-side too (src/lib/segments.ts); carried forward the same way.
  segment?: 'transfer' | 'oneOff' | 'outlay' | 'notTransfer';
  // On an outlay: refunded month and source (src/lib/outlays.ts); carried forward the same way.
  outlayRefund?: {
    month: string; source: 'manual' | 'payslip'; ref?: string; amount?: number; settled?: string;
    earlier?: { month: string; source: 'manual' | 'payslip'; ref?: string; amount: number }[];
  };
  // The user set this row back from outlay; rules never mark it again.
  outlayOptOut?: true;
  // Provisional (not yet booked). Present only when pending import is enabled;
  // a booked twin later evicts it (see evictSupersededPending).
  pending?: boolean;
  // On a booked row: the id of the pending row it replaced, '' for none (see
  // evictSupersededPending). Absent on rows from before it was stored.
  replacedPending?: string;
  // Sync-only: a cancelled or rejected payment. Never stored (mergeTransactions).
  cancelled?: true;
  // Sync-only: the connection's id prefix, on rows from the first sync after a
  // re-link (see dropRelinkFormatTwins). Stripped before the row is stored.
  relinkPrefix?: string;
}

export interface MapOptions {
  includePending?: boolean;
  idPrefix?: string;
  account?: string;
  bank?: string;
  accountName?: string;
  accountNumber?: string;
  accountType?: string;
  currency?: string;
}

export const EB_ID_PREFIX: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mapEBTransaction(tx: any, opts?: MapOptions): MappedTransaction;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mapEBTransactions(txs: any[], opts?: MapOptions): MappedTransaction[];
// The days asked for, by account key, for each account whose rows were all fetched
// (see mergeTransactions).
export type AccountWindows = Record<string, { from: string; overlapFrom: string }>;
export function withNokAmounts(rows: MappedTransaction[], rates: Map<string, number>): MappedTransaction[];
// A deleted row's fingerprint (DeletedBankTombstone in src/context/FinanceContext.tsx).
export type DeletedRowFingerprint = Pick<MappedTransaction, 'id' | 'date' | 'amount' | 'description'>
  & Partial<Pick<MappedTransaction, 'account' | 'accountNumber' | 'kind' | 'pending' | 'originalAmount' | 'originalCurrency'>>;
export function mergeTransactions(a: MappedTransaction[], b: MappedTransaction[], deletedIds?: string[], tombstones?: DeletedRowFingerprint[], knownConnectionPrefixes?: string[], linkedAccounts?: string[], held?: MappedTransaction[], windows?: AccountWindows): MappedTransaction[];
export type BackfillField = 'account' | 'bank' | 'accountNumber' | 'counterpartyAccountNumber';
export interface BackfilledRow { id: string; fields: BackfillField[] }
export function backfillRows(existing: MappedTransaction[], incoming: MappedTransaction[], opts?: {
  deletedIds?: string[]; tombstones?: DeletedRowFingerprint[]; prefixes?: string[]; linkedAccounts?: string[]; unanswered?: string[];
  cardAccounts?: Set<string>; cardState?: (txs: MappedTransaction[]) => string;
}): { rows: MappedTransaction[]; filled: BackfilledRow[]; uncertain: number; held: string[] };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function linkedCardAccounts(blob: Record<string, any>): Set<string>;
export function holdForCards(ids: string[], cardAccounts: Set<string>): void;
export type BackfillState = 'ready' | 'relink' | 'waiting' | 'tooOld';
export function backfillStatus(txs: MappedTransaction[], cardAccounts: Set<string>): {
  missing: number; banks: { id: string; bank: string | null; state: BackfillState; from: string | null; older: number; retryAt: string | null }[];
};
export function applyOutlayRules(txs: MappedTransaction[], newIds: Set<string>, outlayRules?: { match: string }[], transferRules?: { match: string }[]): MappedTransaction[];
export function dropRelinkFormatTwins(existing: MappedTransaction[], incoming: MappedTransaction[]): MappedTransaction[];
export function dropMixedFormatTwins(txs: MappedTransaction[]): MappedTransaction[];
export function evictSupersededPending(txs: MappedTransaction[], now?: number): MappedTransaction[];
export function dropStaleBareTwins(txs: MappedTransaction[], connectionPrefixes?: string[]): MappedTransaction[];
export function connectionPrefixes(): string[];
export function lastSyncAgeMs(nowMs?: number): number;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeAccount(a: any): { uid?: string; name?: string; product?: string; currency?: string; iban?: string; cash_account_type?: string };
export function stampAccountTypes(txs: MappedTransaction[], types: Record<string, string>): MappedTransaction[];
export function carryAccountKeys<T extends { uid?: string; iban?: string; key_uid?: string }>(prevAccounts: T[] | undefined, nextAccounts: T[]): T[];

export function getAspsps(): Promise<{ name: string; country?: string; logo: string | null }[]>;
export function startLink(bankName?: string, connectionId?: string): Promise<{ url: string }>;
export function finishLink(code: string, state: string): Promise<{ accounts: number }>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getStatus(): Record<string, any>;
export function isFreshPending(mtimeMs: number, now?: number): boolean;
export interface SyncedConnection { connectionId: string; sessionId: string; complete: boolean }
export function fetchMappedTransactions(): Promise<{ rows: MappedTransaction[]; synced: SyncedConnection[]; accountTypes: Record<string, string>; linkedAccounts: string[]; windows: AccountWindows }>;
export function fetchHistory(txs: MappedTransaction[], cardAccounts: Set<string>): Promise<{
  rows: MappedTransaction[]; asked: { id: string; bank: string | null; status: 'ok' | 'rateLimited' | 'failed' | BackfillState; from: string | null }[];
  unanswered: string[]; linkedAccounts: string[]; accountTypes: Record<string, string>;
}>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function recordSync(outcome?: { ok?: boolean; synced?: SyncedConnection[]; [k: string]: any }): void;
export function removeConnection(id: string): { removed: number };
export function getAutoSyncDaily(): boolean | null;
export function setAutoSyncDaily(on: boolean): void;
export function hasSyncableConnection(): boolean;
