// Formue: every balance with its id, the growth projection and the imported
// holdings; today's balances and the balance history (the history manager).
// Thin wrappers over mcp/derive.ts, mcp/deriveExtra.ts, mcp/holdings.ts and
// mcp/mutations.ts.

import { z } from 'zod';
import { osloMonthKey } from '../../src/lib/date';
import { PORTFOLIO_ACCOUNT_TYPES } from '../../src/lib/holdings/askRoom';
import { getData } from '../client';
import { assetsAndDebts, balanceAgesOf } from '../derive';
import { assetProjection } from '../deriveExtra';
import { fillHistoryMonths, fillsFromToday } from '../historyFill';
import { holdingsView, osloDay } from '../holdings';
import { assertPostingsSettled, MORTGAGE_POSTING_FIELDS } from '../monthlyWork';
import { updateAsset, setPortfolioAccount, setHistoryMonth, deleteHistoryMonth, clearHistory } from '../mutations';
import { confirmBalances } from '../restMutations';
import { runReport } from '../tools/write';
import { jsonResult } from '../util';
import { action, confirmKey, deleteKind, recordMonth, view, type Area } from './types';

const kr = z.number().min(0);
const month12 = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const historyBalance = z.number().describe('kr');

/** A balance row of a past month, as get_assets view summary history lists it (the name is the read's, not stored). */
const historyRow = (what: string) => z.strictObject({
  id: z.string().min(1).describe(`The ${what}'s id that month.`),
  name: z.string().optional().describe('From the read (get_assets view summary history); ignored.'),
  balance: z.number().describe('kr'),
});
const withoutName = (rows: { id: string; balance: number; name?: string }[] | undefined) => rows?.map(({ name: _name, ...r }) => r);

export const assetsArea: Area = {
  name: 'Formue',
  tools: [
    {
      kind: 'read',
      name: 'get_assets',
      title: 'Assets and debts with ids, projection and holdings',
      about: 'Assets (Formue): every balance and record with its id, the recorded history per month, the growth projection, and the imported broker holdings. '
        + 'Net worth at a glance is get_overview.',
      purpose: 'balances with ids, history, projection, holdings',
      views: [
        view({
          name: 'summary',
          line: 'every balance with its id: assets (savings accounts included), equity breakdown, debts, mortgage and loan settings, savingsTransfers, savingsAllocations (the plan that splits the savings target), fixedExpenses (with any match pattern and loan link: destinationKind, debtId, mortgagePaymentScope, automationPaused, lastPostedMonth), '
            + 'BSU room against the annual and lifetime caps (lifetimeBasis: entered deposits or the balance; null once the BSU is used), the wealth-tax estimate (wealthTax.tax is the user\'s part; `couple` when married: the joint figures; assumed: true = the spouse\'s net wealth is not entered and taken as equal) and the last 12 snapshots. '
            + 'history, newest first: recordedNetWorth, correctedNetWorth (a total less what was taken out), snapshot (source, net worth, and the balances and ids edit_assets action set_history_month edits; null = only a total); missing, estimated: see get_history view history_gaps. '
            + '`holdings` (null without a broker import) has the imported positions (value, cost, gain, return %, fund fee %), the allocation by kind, the yearly fund fee and the change since the previous import, as of `importedAt`, not live prices. '
            + 'portfolioAccount: account type, deposits left (depositsSource "import" or "manual", up to depositsAsOf, null = an earlier import: say so, and that later withdrawals are not counted) and taxFreeRoom, what an ASK gives out with no tax (unused shieldingDeduction on top). '
            + 'changedSinceImport: the portfolio is not what the import wrote; taxFreeRoomIsMax: it is lower, so say "up to" and ask if money was taken out. roomUnknown (null is unknown, not 0): "deposits": ask, then edit_assets action set_portfolio_account; "severalAsks", "accountType" (one is unknown) and "askValue" (mixed accounts, changed) need a new import. '
            + 'balanceCheck: the age of each typed-in balance; stale: true = the app asks if it is still right (edit_assets action confirm_balances). '
            + 'Each debt has rateStatus ("known", "unknown" or "interestFree"); minPaymentUnknown: true = no payment entered or linked, so minPayment is a placeholder (edit_debts action update with a minPayment clears it).',
          args: {},
          run: async () => jsonResult(assetsAndDebts((await getData()).blob)),
          example: {},
        }),
        view({
          name: 'projection',
          line: 'the Assets page\'s growth projection, one row a year from this year: stocks (net of latent tax, plus the planned yearly saving), crypto, cash (savings accounts, BSU, buffer), homeEquity (the user\'s share), non-mortgage debt, wealthTax and total (assets less all debt), '
            + 'with bandLow / bandHigh (the stock and crypto return 3 points lower and higher). ratesPct are the growth rates used, annualSavings the yearly saving added to stocks; wealthTaxSpouse (when married): netWealth null = taken as equal to the user\'s. get_forecast is the separate salary-driven forecast.',
          args: { years: z.number().int().min(1).max(40).optional().describe('Years ahead; defaults to 15, as the page.') },
          run: async ({ years }) => jsonResult(assetProjection((await getData()).blob, years)),
          example: { years: 10 },
        }),
        view({
          name: 'holdings',
          line: 'the broker holdings from the last import (Assets page «Beholdning»): every account with id, type (e.g. Aksjesparekonto), target (portfolio, pkb, ips, otp), positions and totals; netDepositsFromProvider (an aksjesparekonto\'s net deposits as the provider sent them, or null); '
            + '`flows` per account from imported transactions (period, deposits, withdrawals, net deposits, dividends); `portfolioFlows`, the holdings card\'s tiles over the portfolio accounts with transactions; returnSinceStart, the import history and the figures the last import wrote (`applied`, `appliedAt`). '
            + 'Every value is as of the import, not a live price. Null when nothing was imported.',
          args: {},
          run: async () => jsonResult(holdingsView((await getData()).blob)),
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      kind: 'write',
      name: 'edit_assets',
      title: 'Change balances and past months of the balance history',
      about: 'Change assets (Formue): today\'s balances (funds and shares, unrealized gain, BSU, home value, mortgage balance, crypto, buffer account), the portfolio\'s account type and deposits, the balance check, and past months of the balance history.',
      purpose: 'today\'s balances, portfolio account, balance check, past months',
      actions: [
        action({
          name: 'update_balances',
          object: 'balances',
          line: 'set today\'s balances. Each given field is set alone and nothing else follows: a new portfolio value leaves unrealizedGain as it is (give it only when the user gives it). '
            + 'houseDebt is the one stored mortgage balance and dates it to this month; houseValue is also mirrored into the sale inputs, as the app does. houseDebt is refused only while a monthly posting is due or a catch-up question waits (the refusal says so). '
            + 'Savings accounts are edit_savings savings_account; the BSU used mark is edit_mortgage action set_bsu_used.',
          shape: {
            portfolio: kr.optional().describe('Funds/shares market value in kr.'),
            unrealizedGain: z.number().optional().describe('Unrealized gain on the portfolio in kr (may be negative).'),
            shieldingDeduction: kr.optional().describe('Unused skjermingsfradrag on shares/funds in kr.'),
            taxRate: z.number().min(0).max(100).optional().describe('Tax rate % on portfolio gains.'),
            bsu: kr.optional(),
            bsuAnnualContribution: kr.optional().describe('Planned BSU deposit this year in kr.'),
            bsuTotalDeposited: kr.optional().describe('Total deposited into BSU so far in kr, excluding interest. The 300 000 kr lifetime cap counts deposits.'),
            houseValue: kr.optional(),
            houseDebt: kr.optional().describe('Mortgage balance in kr.'),
            crypto: kr.optional(),
            cryptoUnrealizedGain: z.number().optional(),
            cryptoTaxRate: z.number().min(0).max(100).optional(),
            restoreTaxRateDefaults: z.literal(true).optional().describe('The market card\'s "restore defaults" button: taxRate and cryptoTaxRate go back to the defaults and are no longer marked as set by the user. Not together with them.'),
            bufferAccount: kr.optional().describe('Buffer/emergency account balance in kr.'),
          },
          build: (blob, input) => {
            const month = osloMonthKey();
            assertPostingsSettled(blob, input, MORTGAGE_POSTING_FIELDS, 'any', month);
            return updateAsset(blob, input, month);
          },
          example: { crypto: 18000 },
        }),
        action({
          name: 'set_portfolio_account',
          object: 'portfolio_account',
          line: 'what kind of account the portfolio is in and the deposits left on it, as typed in by the user; get_assets view summary portfolioAccount reads them. The newer of the deposits and an import is used, and the last import, if it knows them, while the portfolio is still what it wrote. '
            + 'The result\'s portfolioAccount says which source is used (typeSource, depositsSource) and the tax-free room. Balances do not change. null clears a field (not known).',
          shape: {
            type: z.enum(PORTFOLIO_ACCOUNT_TYPES).nullable().optional().describe('"aksjesparekonto" (ASK) or "ordinary" (any other share or fund account). "ordinary" and null also clear deposits.'),
            deposits: kr.nullable().optional().describe('Deposits less withdrawals on the aksjesparekonto so far, kr. The aksjesparekonto only, when there is another account too; with several and no import the room can be too high. Dated today. Automatic transfers into the portfolio add to it (not with another account beside it); while a catch-up waits, give the figure without the waiting months, or answer it first: answering "all" adds them. Give it only when the user knows it.'),
          },
          call: (input) => runReport((blob) => setPortfolioAccount(blob, input, osloDay())),
          example: { type: 'aksjesparekonto', deposits: 320000 },
        }),
        action({
          name: 'confirm_balances',
          object: 'balance_check',
          line: 'the balance check\'s «Stemmer»: the user says these balances are still right (paths from get_assets view summary balanceCheck). No value changes; each is dated to this month, so the app stops asking. Only after the user has confirmed them. '
            + 'A balance that is wrong is changed with the action or tool that owns it. assets.houseDebt is refused while a monthly posting is due.',
          shape: { paths: z.array(z.string().min(1)).min(1).max(100).describe('The balances\' paths, e.g. "assets.crypto".') },
          build: (blob, input) => {
            const month = osloMonthKey();
            assertPostingsSettled(blob, input.paths.includes('assets.houseDebt') ? { houseDebt: true } : {}, MORTGAGE_POSTING_FIELDS, 'any', month);
            return confirmBalances(blob, input, balanceAgesOf(blob, month), month);
          },
          example: { paths: ['assets.crypto'] },
        }),
        action({
          name: 'set_history_month',
          object: 'history_month',
          line: 'store the balances of one past month, as the history manager\'s month editor ("add" on a missing month, "edit" on a recorded one). It starts from the month\'s own record, else the nearest recorded month (older first), else today\'s balances; the given fields replace those values. '
            + 'Give only month to backfill a missing month with those values. The month is stored as entered by hand (source "manual"); only months before this month (this month is recorded from today\'s balances). Every month, with its account and debt ids: get_assets view summary history.',
          shape: {
            month: month12.describe("The month 'YYYY-MM', before this month."),
            portfolio: historyBalance.optional(),
            houseValue: historyBalance.optional(),
            houseDebt: historyBalance.optional().describe('Mortgage balance that month, kr.'),
            crypto: historyBalance.optional(),
            bsu: historyBalance.optional(),
            bufferAccount: historyBalance.optional(),
            otpBalance: historyBalance.optional(),
            ipsBalance: historyBalance.optional(),
            pkbBalance: historyBalance.optional().describe('Pensjonskapitalbevis, kr.'),
            savingsAccounts: z.array(historyRow('savings account')).optional()
              .describe('Balances of that month\'s savings accounts by id (the ids that month has; see get_assets view summary history).'),
            debts: z.array(historyRow('debt')).optional()
              .describe('Balances of that month\'s debts by id (the ids that month has). [] = the month had no debt; it only counts where no debts were recorded.'),
            assumptions: z.strictObject({
              savingsTargetPercent: z.number().optional(),
              growthReturnRate: z.number().optional(),
              houseGrowthRate: z.number().optional(),
            }).optional().describe('The forward assumptions in force that month (the editor\'s advanced section). Stored only when the month recorded them or one is changed.'),
          },
          // A row copied from the read keeps its name: the month's own name is kept, so it is not stored.
          build: (blob, input) => setHistoryMonth(blob, { ...input, savingsAccounts: withoutName(input.savingsAccounts), debts: withoutName(input.debts) }),
          example: { month: '2026-03', bufferAccount: 95000 },
        }),
        action({
          name: 'fill_history',
          object: 'history_fill',
          line: 'fill in one group of past months from get_history view history_gaps, as the history manager\'s «Fyll inn gjeld»: months without debts get them as an estimate, months with only a total get the amounts taken out of it. Show the user the proposal and store it only after a yes; the ask questions are the user\'s to answer. Refused while a posting is due, when it works back from today.',
          shape: {
            from: month12.describe('First month, inside one group.'),
            to: month12.describe('Last month, inside the same group.'),
            debts: z.array(z.strictObject({
              id: z.string().min(1).describe('From get_history view history_gaps debts.'),
              name: z.string().optional().describe('From the read; ignored.'),
              level: z.boolean().optional().describe('From the read; ignored.'),
              from: month12.optional().describe('First month the debt existed; after the range = it did not exist in it.'),
              balance: kr.optional().describe('Its balance in that month, kr. Left out = worked out. Without from it is the one in the first month. The months after go evenly to the recorded balance.'),
            })).optional().describe('Only the debts to change; the others are as proposed.'),
            totalHasDebt: z.boolean().optional().describe('For months with only a total: true = debt was already taken out of it. Needed when ask has it.'),
            totalIsMine: z.boolean().optional().describe('For months with only a total: true = it held only the user\'s own part of the home. Needed when ask has it.'),
            coOwnerPart: z.number().optional().describe('With totalIsMine false: the co-owner\'s part of the first total, kr. Left out = as proposed.'),
          },
          build: (blob, { debts, ...input }) => {
            const fill = { ...input, debts: debts?.map(({ name: _name, level: _level, ...d }) => d) };
            if (fillsFromToday(blob, fill)) assertPostingsSettled(blob, { history_fill: fill }, ['history_fill'], 'any', osloMonthKey());
            return fillHistoryMonths(blob, fill);
          },
          example: { from: '2026-06', to: '2026-06' },
        }),
      ],
      notes: 'delete_record kind all_history (with confirm: true) clears every recorded month but this one; use it only when the user asks to start the history over.',
      hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
  ],
  deletes: [
    deleteKind({
      name: 'history_month',
      line: 'one past month entered by hand (source "manual"); a month the app recorded is corrected with edit_assets action set_history_month instead.',
      keys: { month: recordMonth },
      build: (blob, keys) => deleteHistoryMonth(blob, keys),
      example: { month: '2026-05' },
    }),
    deleteKind({
      name: 'all_history',
      line: 'every recorded month (balances and net-worth figures, auto and by hand) except this month; only when the user asks to start the history over.',
      keys: { confirm: confirmKey },
      build: (blob) => clearHistory(blob),
      example: { confirm: true },
    }),
  ],
};
