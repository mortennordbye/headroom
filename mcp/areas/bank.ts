// Bank: the bank sync (Enable Banking) status, a sync now, the daily sync
// switch, the user's own account names, «Koble fra» and «Slett kontoens data».
// All but the names and the old account's rows go through the app's own
// /api/bank/* routes, not the finance data.

import { z } from 'zod';
import { applyMutation, backfillBank, disconnectBank, getBankStatus, getData, RevConflictError, setBankAutoSync, syncBank, type BankStatus } from '../client';
import { newTransferCount } from '../../src/lib/bankBackfill';
import { categorizeRows } from '../monthlyWork';
import { renameBankAccount } from '../mutations';
import { removeAccountData } from '../restMutations';
import { run } from '../tools/write';
import { errorResult, jsonResult } from '../util';
import { action, confirmKey, deleteKind, singleTool, view, type Area } from './types';

/**
 * The parts of the status a chat needs: no callback URL, app id or key details.
 * `labels` are the user's own account names (accountLabels in the data).
 */
function bankSummary(s: BankStatus, labels: Record<string, string>, includeItems = false) {
  return {
    linked: s.linked,
    autoSyncDaily: s.autoSyncDaily,
    connections: s.connections.map((c) => ({
      id: c.id,
      bank: c.aspsp,
      accounts: c.accounts.map((a) => ({ key: a.key, label: labels[a.key] ?? null, name: a.name ?? a.product ?? null, currency: a.currency ?? null })),
      lastSync: c.lastSync,
      consentDaysLeft: c.daysLeft,
      needsRelink: c.needsRelink,
    })),
    ...(s.olderRows ? { olderRows: { missing: s.olderRows.missing, banks: s.olderRows.banks.map(({ id: _id, ...b }) => b) } } : {}),
    // The whole log the server keeps (its newest 20), newest first. The Settings
    // card shows the first five and opens an entry's rows on a click.
    syncLog: s.syncLog.map((e) => ({
      at: e.at,
      ok: e.ok,
      added: e.added ?? null,
      fetched: e.fetched ?? null,
      total: e.total ?? null,
      ...(e.held ? { held: e.held } : {}),
      error: e.error ?? null,
      ...(includeItems ? { items: e.items ?? [] } : {}),
    })),
  };
}

/** The user's own account names; no finance data yet just means none were set. */
const accountLabels = () => getData().then((d) => d.blob.accountLabels ?? {}, () => ({}));

/** The keys of the accounts in a bank connection. */
const connectedKeys = async () => (await getBankStatus()).connections.flatMap((c) => c.accounts.map((a) => a.key));

/**
 * What undo can take back after a sync. The server keeps its rev and writes
 * nothing when a sync brings nothing new, so `rev` names the sync's bank rows
 * only when it is higher than the rev read just before the sync.
 */
function syncUndo(rowsRev: number | null, categorizeRev: number | null, rev: number): string {
  const rows = rowsRev === null ? `the sync stored no bank rows (rev ${rev} is not a change of this sync)` : null;
  if (categorizeRev !== null && rowsRev !== null) return `undo action undo with rev ${categorizeRev} reverts the categories, then with rev ${rowsRev} the bank rows`;
  if (categorizeRev !== null) return `${rows}; undo action undo with rev ${categorizeRev} reverts the categories`;
  if (rowsRev !== null) return `the categorizer changed nothing; undo action undo with rev ${rowsRev} reverts the bank rows`;
  return `${rows} and the categorizer changed nothing: nothing to undo`;
}

async function sync() {
  // The rev before the sync; null when it cannot be read (then the sync itself fails on no data).
  const revBefore = await getData().then((d) => d.rev, () => null);
  let r: Awaited<ReturnType<typeof syncBank>>;
  try {
    r = await syncBank();
  } catch (e) {
    return errorResult(String((e as Error).message));
  }
  const rowsRev = revBefore !== null && r.rev > revBefore ? r.rev : null;
  const bankRowsStored = rowsRev !== null;
  // The server stores new rows without a category; categorize them as the app does on load.
  try {
    let rowsCategorized = 0;
    const { rev, unchanged } = await applyMutation((blob) => {
      rowsCategorized = categorizeRows(blob).rowsCategorized;
      return blob;
    }, () => 'dailyTransactions');
    const categorizeRev = unchanged ? null : rev;
    return jsonResult({
      ok: true, ...r, bankRowsStored, rowsCategorized, categorizeRev,
      undo: syncUndo(rowsRev, categorizeRev, r.rev),
    });
  } catch (e) {
    const reason = e instanceof RevConflictError ? 'the data changed during the write' : String((e as Error).message);
    return jsonResult({
      ok: true, ...r, bankRowsStored, rowsCategorized: 0, categorizeRev: null,
      categorizeError: `${reason}; run monthly_work action run to categorize the new rows`,
      undo: syncUndo(rowsRev, null, r.rev),
    });
  }
}

async function fillOlderRows() {
  let r: Awaited<ReturnType<typeof backfillBank>>;
  try {
    r = await backfillBank();
  } catch (e) {
    return errorResult(String((e as Error).message));
  }
  const { blob } = await getData();
  const filled = r.filled.length;
  return jsonResult({
    ok: true,
    filled,
    nowTransfers: newTransferCount(r, blob.transferRules ?? []),
    uncertain: r.uncertain,
    leftForCard: r.cards,
    stillMissing: r.olderRows.missing,
    banks: r.banks,
    rev: r.rev,
    undo: filled > 0 ? `undo action undo with rev ${r.rev} takes all of it back` : 'no row changed: nothing to undo',
  });
}

export const bankArea: Area = {
  name: 'Bank',
  tools: [
    {
      kind: 'read',
      name: 'get_bank',
      title: 'Bank sync status',
      about: 'Bank sync status: the connected banks (id, for disconnect_bank) and their accounts (key), when each last synced, days left on the consent, whether a re-link is needed, the sync log, and whether the daily sync is on.',
      purpose: 'banks, accounts, sync log',
      views: [
        view({
          name: 'status',
          line: 'syncLog: every sync the server keeps, newest first, up to 20: at, ok, added = new rows, fetched = rows the banks sent, total = rows stored after, held = rows in another currency held back because no exchange rate was found (only when there are any; the next sync tries again), error. autoSyncDaily: whether the app syncs by itself once a day. '
            + 'Each account has key, label (the user\'s own name, set with bank action rename_account; null when none) and name (the bank\'s own); the app shows label when set, else name. '
            + 'olderRows (only when there are any): missing = stored bank rows with no account or number, and per bank whether bank action fill_older_rows can ask it: state ready, relink, waiting (until retryAt) or tooOld (only a re-link helps).',
          args: { includeItems: z.boolean().optional().describe('Add the rows each sync added (date, description, amount; at most 50 an entry); default false.') },
          run: async ({ includeItems }) => {
            const [status, labels] = await Promise.all([getBankStatus(), accountLabels()]);
            return jsonResult(bankSummary(status, labels, includeItems));
          },
          example: { includeItems: true },
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'bank',
      title: 'Sync the banks, older rows, the daily sync and account names',
      about: 'Bank sync: fetch new transactions from every connected bank now, fill in account numbers on older rows, turn the daily sync on or off, or give a bank account the user\'s own name.',
      purpose: 'sync now, account numbers on older rows, daily sync, account names',
      actions: [
        action({
          name: 'sync',
          line: 'fetch new transactions from every connected bank now, as «Synkroniser nå», then categorize bank rows with the app\'s categorizer across all history (rows without a category, auto «other», auto labels an older ruleset got wrong, rows a category rule matches; rows labelled by hand never change). '
            + 'Up to two revisions. rev is a new revision (the bank rows) only when bankRowsStored is true; when the sync brought nothing new, rev is an older revision that is not this sync\'s. categorizeRev is the categories\' revision, or null when the categorizer changed nothing. undo in the result says which revs to undo. Fails with a message when a bank needs a re-link with BankID.',
          shape: {},
          call: sync,
        }),
        action({
          name: 'fill_older_rows',
          line: 'ask the banks once for as old rows as they give, as «Fyll inn fra banken», and fill in what stored bank rows miss of account, bank, accountNumber and counterpartyAccountNumber. Nothing else changes and no row is added. '
            + 'Rows can then count as own-account transfers (out of spending and income) or as saving, in past months too. Run it only when the user asks. Most banks give more than 90 days only in the first hour after a re-link with BankID. '
            + 'Returns filled, nowTransfers, uncertain (left alone: more than one payment fits), leftForCard (left alone: they would change what a linked credit card owes), stillMissing (rows with no account or number), and per bank: status, from (the oldest day it sent), older (rows still missing that are older than that; a move to that bank can still count on one side) and retryAt. '
            + 'status: ok, relink, rateLimited, failed, waiting (asked less than a day ago: not asked again before retryAt), tooOld (all its rows are older than what it sends: only a re-link helps). A re-link ends the wait. One revision.',
          shape: {},
          call: fillOlderRows,
        }),
        action({
          name: 'set_auto_sync',
          object: 'auto_sync',
          line: 'turn the daily bank sync on or off (Settings: «Synkroniser automatisk hver dag»). When on, the app fetches new transactions once a day, also when no one has it open. It is a server setting and takes effect at once; undo cannot reverse it.',
          shape: { enabled: z.boolean().describe('true = sync once a day.') },
          call: async ({ enabled }) => {
            const status = await setBankAutoSync(enabled);
            return jsonResult({ ok: true, autoSyncDaily: status.autoSyncDaily });
          },
          example: { enabled: false },
        }),
        action({
          name: 'rename_account',
          object: 'bank_account',
          line: 'give a bank account the user\'s own name (key from get_bank or a transaction\'s account). The name shows everywhere the account does; an empty name removes it, so the bank\'s own name shows again.',
          shape: { key: z.string().min(1).describe('The account\'s key.'), name: z.string().max(200).describe('The new name; "" removes it.') },
          call: async ({ key, name }) => {
            // Accounts of a connected bank count too, even before their first transaction.
            let knownKeys: string[] = [];
            try {
              knownKeys = await connectedKeys();
            } catch {
              /* status unavailable: the stored data still names the known accounts */
            }
            return run((blob) => renameBankAccount(blob, { key, name, knownKeys }));
          },
          example: { key: 'a1b2c3d4:acc-1', name: 'Daily account' },
        }),
      ],
      notes: 'Undo reverts a sync or fill_older_rows (the revs the result names in undo) and a name; it cannot reverse the daily sync switch.',
      undoLine: '',
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    singleTool({
      kind: 'single',
      name: 'disconnect_bank',
      title: 'Disconnect a bank',
      about: 'Disconnect a bank (Settings › bank, «Koble fra»): the app forgets one bank connection (id from get_bank), so it no longer syncs; the transactions already stored stay.',
      purpose: 'forget a bank connection',
      notes: `A server action, not a change to the finance data: it is not in the revision history, and undo cannot reverse it. Linking the bank again needs the user to sign in with BankID in the app. Set confirm to true only after the user has agreed.`,
      undoLine: '',
      shape: {
        id: z.string().min(1).describe('The connection\'s id, from get_bank.'),
        confirm: z.literal(true).describe('Must be true: the user has agreed to disconnect the bank.'),
      },
      call: async ({ id }) => {
        const known = (await getBankStatus()).connections.map((c) => c.id);
        if (!known.includes(id)) return errorResult(`no bank connection with id "${id}" (see get_bank)`);
        const { removed, status } = await disconnectBank(id);
        return jsonResult({ ok: true, removed, ...bankSummary(status, await accountLabels()) });
      },
      example: { id: 'a1b2c3d4-demo', confirm: true },
      requiresUserInteraction: true,
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }),
  ],
  deletes: [
    deleteKind({
      name: 'bank_account_data',
      line: 'Settings › bank, «Slett kontoens data»: every transaction of an account no longer in a bank connection (key = the rows\' account; get_bank lists the connected ones, which are refused), and the account\'s name. '
        + 'Bank rows are remembered as deleted, so a sync does not bring them back. Needs confirm: true after the user agreed.',
      keys: { key: z.string().min(1).describe('Kind bank_account_data: the account\'s key, as in a transaction\'s account.'), confirm: confirmKey },
      prepare: async () => {
        try {
          return await connectedKeys();
        } catch (e) {
          throw new Error(`could not read the bank status to check that the account is not connected: ${(e as Error).message}`, { cause: e });
        }
      },
      build: (blob, { key }, connected) => removeAccountData(blob, { key, connectedKeys: connected as string[] }),
      example: { key: 'old00000:acc-9', confirm: true },
    }),
  ],
};
