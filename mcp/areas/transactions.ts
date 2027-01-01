// Transaksjoner: search transactions, and the transaction log's bulk category,
// refunded outlays, rules and the add-transaction dialog's templates. Thin
// wrappers over mcp/derive.ts, mcp/mutations.ts and mcp/restMutations.ts.

import { z } from 'zod';
import {
  RULE_TYPES, type CategoryKey, type RuleType,
  addTransaction, updateTransaction, deleteTransaction, addRule, deleteRule, markOutlaysRefunded,
} from '../mutations';
import {
  addTransactionTemplate, updateTransactionTemplate, deleteTransactionTemplate, setTransactionsCategory, deleteTransactions,
  recategorizeTransactions,
} from '../restMutations';
import { CATEGORY_KEYS } from '../../src/lib/categories';
import { TRANSACTION_SEGMENTS, type TransactionSegment } from '../../src/lib/segments';
import { outlayRefundMonth } from '../../src/lib/outlays';
import { getData } from '../client';
import { queryTransactions } from '../derive';
import { runReport } from '../tools/write';
import { jsonResult } from '../util';
import { categoryEnum } from './budget';
import { action, confirmKey, deleteKind, fieldsOf, recordId, recordKind, view, type Area } from './types';

const kindEnum = z.enum(['expense', 'income']);
const segmentEnum = z.enum(TRANSACTION_SEGMENTS as unknown as [TransactionSegment, ...TransactionSegment[]]);
const ruleTypeEnum = z.enum(RULE_TYPES as unknown as [RuleType, ...RuleType[]]);
/** The categories the transaction log offers: income is set by the kind, not chosen. */
const spendCategoryEnum = z.enum(CATEGORY_KEYS.filter((k) => k !== 'income') as unknown as [CategoryKey, ...CategoryKey[]]);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const kr = z.number().min(0);
const ids = z.array(z.string().min(1)).min(1).max(1000);
/** More rows than this need confirm: true on a delete. */
const BULK_DELETE_CONFIRM_OVER = 20;

const segmentHelp =
  'How the row counts: "transfer" = a move between your own accounts (not spending, not income), "oneOff" = spending outside the normal month (expenses only), "outlay" = paid for the employer and paid back (on an expense: an outlay, open until edit_transactions action mark_refunded; on income: the refund of one). Outlays count as neither spending nor income. "notTransfer" = ordinary spending or income that the transfer matcher or a transfer rule would net out; the other leg of a matched pair counts again too, unless it is marked "transfer". Absent = ordinary.';

const counterpartyHelp =
  'The other account of a manual transaction: a Norwegian account number (11 digits) or an IBAN. An expense to the account number of a savings transfer (get_savings) counts as that saving, whatever its amount. Not on a bank row: there it comes from the bank.';

const templateDescription = z.string().min(1).max(200);
const monthOrDay = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/);

export const transactionsArea: Area = {
  name: 'Transaksjoner',
  tools: [
    {
      kind: 'read',
      name: 'query_transactions',
      title: 'Search transactions, templates and rules',
      about: 'Search transactions (Transaksjoner), newest first, with totals; the add-transaction dialog\'s saved templates; and the category, label, transfer and outlay rules, with their ids.',
      purpose: 'search transactions, templates, rules',
      defaultView: 'transactions',
      views: [
        view({
          name: 'transactions',
          line: 'the transactions that match every filter given (all optional). Amounts are positive; direction is `kind` (rows categorised income count as income). Totals and per-category sums cover every match, not only the returned rows. '
            + 'Own-account transfers, outlays for the employer and their refunds are left out unless excludeTransfers=false. An outlay settled after a part refund is then an ordinary row with only the part not refunded as amount; excludeTransfers=false shows its full amount. '
            + 'A bank row in another currency has originalAmount and originalCurrency, what the bank sent; its amount is converted to kr.',
          args: {
            from: monthOrDay.optional().describe("Inclusive start, 'YYYY-MM' or 'YYYY-MM-DD'."),
            to: monthOrDay.optional().describe("Inclusive end, 'YYYY-MM' or 'YYYY-MM-DD'."),
            category: z.enum(CATEGORY_KEYS as [string, ...string[]]).optional(),
            text: z.string().optional().describe('Case-insensitive match on description or merchant.'),
            minAmount: z.number().optional(),
            maxAmount: z.number().optional(),
            kind: kindEnum.optional(),
            excludeTransfers: z.boolean().optional().describe('Default true: hides own-account transfers, and outlays for the employer and their refunds. false shows every row.'),
            limit: z.number().int().min(1).max(1000).optional().describe('Rows to return (default 100).'),
          },
          run: async (q) => jsonResult(queryTransactions((await getData()).blob, q)),
          example: { from: '2026-11', category: 'transport' },
        }),
        view({
          name: 'templates',
          line: 'the add-transaction dialog\'s saved templates («Lagrede maler»): id, description, amount and category.',
          args: {},
          run: async () => jsonResult({ templates: (await getData()).blob.recurringTemplates ?? [] }),
          example: {},
        }),
        view({
          name: 'rules',
          line: 'every rule on transaction text, one row each: type ("category", "label", "transfer" or "outlay"), id, match, and category or label. delete_record kind rule takes its type and id.',
          args: {},
          run: async () => {
            const { blob } = await getData();
            return jsonResult({
              rules: [
                ...(blob.categoryRules ?? []).map((r) => ({ type: 'category', ...r })),
                ...(blob.labelRules ?? []).map((r) => ({ type: 'label', ...r })),
                ...(blob.transferRules ?? []).map((r) => ({ type: 'transfer', ...r })),
                ...(blob.outlayRules ?? []).map((r) => ({ type: 'outlay', ...r })),
              ],
            });
          },
          example: {},
        }),
      ],
      alwaysLoad: true,
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_transactions',
      title: 'Change transactions, rules and templates',
      about: 'Change transactions (Transaksjoner): add or change a transaction, set the category of many, mark outlays refunded, add a category, label, transfer or outlay rule, and the add-transaction dialog\'s templates.',
      purpose: 'transactions, categories, refunds, rules, templates',
      kinds: [
        recordKind({
          name: 'transaction',
          line: 'one transaction (ids from query_transactions). amount is always positive; kind says money out or in. On create: date, description, amount. '
            + 'A category set by hand is a manual choice that bank sync and rules leave alone; null makes it uncategorized. A row changed to income loses a "oneOff" segment; an "outlay" whose kind flips loses it too, and a row that stops being an outlay expense loses its refunded mark.',
          create: {
            date: isoDate.describe("'YYYY-MM-DD'. Required on create."),
            description: z.string().min(1).describe('Required on create.'),
            amount: z.number().positive().describe('Amount in kr, positive. Required on create.'),
            category: categoryEnum.optional().describe('On update null makes the row uncategorized.'),
            kind: kindEnum.optional().describe('"expense" (default on create) or "income".'),
            segment: segmentEnum.optional().describe(segmentHelp),
            counterpartyAccountNumber: z.string().min(1).max(40).optional().describe(counterpartyHelp),
          },
          update: {
            id: z.string().min(1).describe('For update only: the transaction\'s id (from query_transactions).'),
            date: isoDate.optional().describe("'YYYY-MM-DD'. Required on create."),
            description: z.string().min(1).optional().describe('Required on create.'),
            amount: z.number().positive().optional().describe('Amount in kr, positive. Required on create.'),
            category: categoryEnum.nullable().optional().describe('On update null makes the row uncategorized.'),
            kind: kindEnum.optional().describe('"expense" (default on create) or "income".'),
            segment: segmentEnum.nullable().optional().describe(`${segmentHelp} On update null makes it ordinary again.`),
            counterpartyAccountNumber: z.string().min(1).max(40).nullable().optional().describe(`${counterpartyHelp} On update null removes it.`),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => (input.create ? addTransaction(blob, fieldsOf(input)) : updateTransaction(blob, fieldsOf(input))),
          example: { create: { date: '2026-12-10', description: 'Bookshop', amount: 299, category: 'shopping' }, update: { id: 't3', category: 'shopping' } },
        }),
        recordKind({
          name: 'transaction_template',
          line: 'a saved template of the add-transaction dialog («Lagre som mal»; ids from query_transactions view templates). On create: description and amount. Category is not "income"; on update null removes it.',
          create: {
            description: templateDescription.describe('Required on create.'),
            amount: kr.describe('kr. Required on create.'),
            category: spendCategoryEnum.optional().describe('Not "income". On update null removes it.'),
          },
          update: {
            id: z.string().min(1).describe('For update only: the template\'s id (from query_transactions view templates).'),
            description: templateDescription.optional().describe('Required on create.'),
            amount: kr.optional().describe('kr. Required on create.'),
            category: spendCategoryEnum.nullable().optional().describe('Not "income". On update null removes it.'),
          },
          newId: () => crypto.randomUUID(),
          build: (blob, input) => (input.create ? addTransactionTemplate(blob, fieldsOf(input)) : updateTransactionTemplate(blob, fieldsOf(input))),
          example: { create: { description: 'Lunch', amount: 120, category: 'dining' }, update: { id: 'rt1', amount: 50 } },
        }),
      ],
      actions: [
        action({
          name: 'set_category',
          object: 'categorize',
          line: 'the transaction log\'s bulk «Sett kategori»: give every listed transaction (ids from query_transactions) the category, as a manual choice that bank sync and rules leave alone; null makes them uncategorized. Every id must exist, or nothing changes.',
          shape: {
            ids: ids.describe('The transactions\' ids (at most 1000).'),
            category: spendCategoryEnum.nullable().describe('The category (not "income"); null = uncategorized.'),
          },
          build: (blob, input) => setTransactionsCategory(blob, input),
          example: { ids: ['t1', 't3'], category: 'dining' },
        }),
        action({
          name: 'recategorize',
          line: 'the rules card\'s «Kategoriser automatiske på nytt»: run the category rules again over every transaction with an automatic category, also one a deleted rule gave. Categories the user set never change. No fields. Returns recategorized (how many) and the first rows (shown of them) with from and to.',
          shape: {},
          call: () => runReport(recategorizeTransactions),
        }),
        action({
          name: 'mark_refunded',
          object: 'refund',
          line: 'mark outlays (segment "outlay", money out) refunded by the employer, in full or one in part (amount; the rest stays open), settle what the employer will not pay (settle: true), or with clear: true open again. ids from get_budget view spending openOutlays, or query_transactions with excludeTransfers=false. '
            + 'The refund counts in month (default: the month of the last payday, since the refund came with that salary); when that month\'s income is an imported payslip\'s net, the refunded total is taken out of it.',
          shape: {
            ids: z.array(z.string().min(1)).min(1).describe('The outlays\' ids.'),
            month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe("'YYYY-MM' the refund came in. Default: the month of the last payday (payday setting), else the current month."),
            amount: z.number().min(0.01).optional().describe('Kr paid back, for one outlay refunded in part; at most what is open on it. Leave out for all that is open. Check refunded on the row first, so the same money is not recorded twice, and send ref when the refund is a payslip line.'),
            ref: z.string().min(1).max(100).optional().describe('The payslip line the refund came on, e.g. «318-2026», so that line counts as matched. A refund with the same ref and month on the outlay is replaced. Without ref, a refund that equals a free line of the month\'s stored payslip is that line.'),
            settle: z.boolean().optional().describe('true = the employer pays no more: what is still open becomes ordinary spending in the month of the purchase. With amount, that refund is recorded first; without it no refund is recorded and month is not used. An outlay with no refund becomes an ordinary expense.'),
            clear: z.boolean().optional().describe('true = the outlays are open again, without any refund.'),
          },
          build: (blob, input) => markOutlaysRefunded(blob, {
            ids: input.ids, month: input.month ?? outlayRefundMonth(blob.payday ?? 0, new Date()),
            amount: input.amount, ref: input.ref, settle: input.settle, clear: input.clear,
          }),
          example: { ids: ['t6'] },
        }),
        action({
          name: 'add_rule',
          object: 'rule',
          line: 'add a rule on transaction text (case-insensitive part of merchant or description): type "category" sets category, "label" sets a display name (label), "transfer" marks own-account transfers (not spending; a match that is an 11-digit account number also catches money in from that account), '
            + '"outlay" marks outlays for the employer: new bank rows at sync, and stored unmarked expense rows after the last payday (a transfer rule wins; a row the user set back from outlay is never marked). A rule of the same type and match is replaced.',
          shape: {
            type: ruleTypeEnum.describe('"category", "label", "transfer" or "outlay".'),
            match: z.string().min(1).describe('Text to match, e.g. a merchant name.'),
            category: categoryEnum.optional().describe('Required when type is "category".'),
            label: z.string().min(1).optional().describe('Required when type is "label".'),
          },
          build: (blob, input) => addRule(blob, { id: crypto.randomUUID(), ...input }),
          example: { type: 'label', match: 'VIPPS', label: 'Vipps' },
        }),
      ],
      notes: 'Rule ids are in query_transactions view rules.',
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'transaction',
      line: `one transaction by id, or many by ids (at most 1000; every id must exist, or nothing changes; more than ${BULK_DELETE_CONFIRM_OVER} need confirm: true after the user agreed). A bank-imported row is remembered as deleted, so a sync does not bring it back.`,
      keys: {
        id: recordId.optional(),
        ids: ids.optional().describe('Kind transaction: many ids at once, in place of id.'),
        confirm: confirmKey.optional(),
      },
      build: (blob, keys) => {
        if ((keys.id === undefined) === (keys.ids === undefined)) throw new Error('kind transaction takes id or ids, not both or neither');
        if (keys.ids === undefined) return deleteTransaction(blob, { id: keys.id! });
        if (keys.ids.length > BULK_DELETE_CONFIRM_OVER && keys.confirm !== true) {
          throw new Error(`deleting ${keys.ids.length} transactions needs confirm: true, after the user has agreed`);
        }
        return deleteTransactions(blob, { ids: keys.ids });
      },
      example: { id: 't3' },
    }),
    deleteKind({
      name: 'rule',
      line: 'a category, label, transfer or outlay rule: type and id (from query_transactions view rules).',
      keys: { type: ruleTypeEnum.describe('Kind rule: "category", "label", "transfer" or "outlay".'), id: recordId },
      build: (blob, keys) => deleteRule(blob, keys),
      example: { type: 'label', id: 'lr1' },
    }),
    deleteKind({
      name: 'transaction_template',
      line: 'a saved template of the add-transaction dialog.',
      keys: { id: recordId },
      build: (blob, keys) => deleteTransactionTemplate(blob, keys),
      example: { id: 'rt1' },
    }),
  ],
};
