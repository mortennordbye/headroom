// Bank sync (Enable Banking) tools: read the status, turn the daily sync on or
// off, run a sync now, and name an account. All go through the app's own
// /api/bank/* routes; only the account name is a write to the finance data.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { applyMutation, disconnectBank, getBankStatus, getData, RevConflictError, setBankAutoSync, syncBank, type BankStatus } from '../client';
import { categorizeRows } from '../monthlyWork';
import { renameBankAccount } from '../mutations';
import { jsonResult, errorResult } from '../util';
import { run } from './write';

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
    // The whole log the server keeps (its newest 20), newest first. The Settings
    // card shows the first five and opens an entry's rows on a click.
    syncLog: s.syncLog.map((e) => ({
      at: e.at,
      ok: e.ok,
      added: e.added ?? null,
      fetched: e.fetched ?? null,
      total: e.total ?? null,
      error: e.error ?? null,
      ...(includeItems ? { items: e.items ?? [] } : {}),
    })),
  };
}

export function registerBankTools(server: McpServer) {
  server.registerTool(
    'get_bank_status',
    {
      title: 'Bank sync status',
      description:
        "The connected banks (id, for disconnect_bank) and their accounts, when each last synced, days left on the consent, whether a re-link is needed, the sync log (syncLog: every sync the server keeps, newest first, up to 20: at, ok, added = new rows, fetched = rows the banks sent, total = rows stored after, error), and autoSyncDaily (whether the app syncs by itself once a day). Pass includeItems for the rows each sync added (date, description, amount; at most 50 an entry). Each account has key, label (the user's own name, set with rename_bank_account; null when none) and name (the bank's own name). The app shows label when set, else name.",
      inputSchema: { includeItems: z.boolean().optional().describe('Add the rows each sync added; default false.') },
      annotations: { title: 'Bank sync status', readOnlyHint: true, openWorldHint: false },
    },
    async ({ includeItems }) => {
      try {
        // No finance data yet just means no names were set.
        const [status, labels] = await Promise.all([
          getBankStatus(),
          getData().then((d) => d.blob.accountLabels ?? {}, () => ({})),
        ]);
        return jsonResult(bankSummary(status, labels, includeItems));
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'set_bank_auto_sync',
    {
      title: 'Turn daily bank sync on or off',
      description:
        'Turn the daily bank sync on or off (Settings: «Synkroniser automatisk hver dag»). When on, the app fetches new transactions once a day, also when no one has it open. Takes effect at once.',
      inputSchema: { enabled: z.boolean() },
      annotations: { title: 'Turn daily bank sync on or off', readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ enabled }) => {
      try {
        const status = await setBankAutoSync(enabled);
        return jsonResult({ ok: true, autoSyncDaily: status.autoSyncDaily });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );

  server.registerTool(
    'sync_bank',
    {
      title: 'Sync the banks now',
      description:
        'Fetch new transactions from every connected bank now, as «Synkroniser nå» does, then categorize bank rows with the app\'s own categorizer across all history: rows without a category, rows auto-labelled «other», auto labels an older ruleset got wrong, and any row a category rule matches get relabelled; rows the user labelled by hand never change. ' +
        'Returns how many rows were new and how many got a category (rowsCategorized; the categorizing is its own undoable write, categorizeRev). Fails with a message when a bank needs a re-link with BankID.',
      inputSchema: {},
      annotations: { title: 'Sync the banks now', readOnlyHint: false, openWorldHint: true, destructiveHint: false, idempotentHint: false },
    },
    async () => {
      let r: Awaited<ReturnType<typeof syncBank>>;
      try {
        r = await syncBank();
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
      // The server stores new rows without a category; categorize them as the app does on load.
      try {
        let rowsCategorized = 0;
        const { rev, unchanged } = await applyMutation((blob) => {
          rowsCategorized = categorizeRows(blob).rowsCategorized;
          return blob;
        }, () => 'dailyTransactions');
        return jsonResult({ ok: true, ...r, rowsCategorized, ...(unchanged ? {} : { categorizeRev: rev }) });
      } catch (e) {
        const reason = e instanceof RevConflictError ? 'the data changed during the write' : String((e as Error).message);
        return jsonResult({ ok: true, ...r, rowsCategorized: 0, categorizeError: `${reason}; run monthly_work action run to categorize the new rows` });
      }
    },
  );

  server.registerTool(
    'rename_bank_account',
    {
      title: 'Name a bank account',
      description:
        'Give a bank account your own name (key from get_bank_status or a transaction\'s account). The name shows everywhere the account does. An empty name removes it, so the bank\'s own name shows again.',
      inputSchema: { key: z.string().min(1), name: z.string().max(200) },
      annotations: { title: 'Name a bank account', readOnlyHint: false, openWorldHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ key, name }) => {
      // Accounts of a connected bank count too, even before their first transaction.
      let knownKeys: string[] = [];
      try {
        knownKeys = (await getBankStatus()).connections.flatMap((c) => c.accounts.map((a) => a.key));
      } catch {
        /* status unavailable: the stored data still names the known accounts */
      }
      return run((blob) => renameBankAccount(blob, { key, name, knownKeys }));
    },
  );

  server.registerTool(
    'disconnect_bank',
    {
      title: 'Disconnect a bank',
      description:
        'Settings › bank, «Koble fra»: the app forgets one bank connection (id from get_bank_status), so it no longer syncs; the transactions already stored stay. ' +
        'This is a server action, not a change to the finance data: it is not in the revision history and undo_change cannot revert it. Linking the bank again needs the user to sign in with BankID in the app. ' +
        'Set confirm to true only after the user has agreed.',
      inputSchema: { id: z.string().min(1), confirm: z.literal(true).describe('Must be true: the user has agreed to disconnect the bank.') },
      annotations: { title: 'Disconnect a bank', readOnlyHint: false, openWorldHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ id }) => {
      try {
        const known = (await getBankStatus()).connections.map((c) => c.id);
        if (!known.includes(id)) return errorResult(`no bank connection with id "${id}" (see get_bank_status)`);
        const { removed, status } = await disconnectBank(id);
        const labels = await getData().then((d) => d.blob.accountLabels ?? {}, () => ({}));
        return jsonResult({ ok: true, removed, ...bankSummary(status, labels) });
      } catch (e) {
        return errorResult(String((e as Error).message));
      }
    },
  );
}
