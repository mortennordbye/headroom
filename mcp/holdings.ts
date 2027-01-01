// Holdings import (the Assets page's «Importer beholdning», CSV path) and the
// holdings read view. The import reads the files with the app's own Nordnet
// parsers and merges with the app's own model functions, in the order
// HoldingsImportModal and FinanceContext.applyHoldingsImport use them:
// parse → withKnownAccounts → the user's targets → planHoldingsMerge and
// nextHoldingsAfterImport.
//
// importHoldings mutates the blob it is given (the caller passes a clone) and
// returns the diff. Like applyHoldingsImport it writes three slices: `holdings`,
// `assets` (portfolio and unrealizedGain) and `pension` (pkbBalance,
// ipsBalance, otpBalance), each only when the import carries that figure.

import type { ExportPayload, Pension } from '../src/context/FinanceContext';
import { DEFAULT_PENSION } from '../src/lib/appDefaults';
import { importAnswersGainReview } from '../src/lib/gainReview';
import {
  accountLabel, changeSinceLastImport, isAksjesparekonto, isEmptyAccount, nextHoldingsAfterImport, planHoldingsMerge, returnPct,
  returnSinceStart, sanitizeHoldings, sumHoldings, withKnownAccounts,
  type HoldingTarget, type HoldingsAccount, type HoldingsImport, type HoldingsPlan, type HoldingsState,
} from '../src/lib/holdings/model';
import { depositsAfterImport } from '../src/lib/holdings/askRoom';
import { accountTotals, avgMonthlySaving, depositsUnknown, dividendsInYear, knownReturn, unknownMoves, type FlowsByAccount } from '../src/lib/holdings/flows';
import { accountIdFromFileName, NordnetCsvError, parseNordnetCsvFiles } from '../src/lib/holdings/nordnetCsv';
import { isNordnetTransactionsCsv, parseNordnetExportFiles, parseNordnetTransactionsCsv } from '../src/lib/holdings/nordnetTransactions';
import type { Wall } from '../src/lib/reminders';
import { stableStringify } from '../src/lib/stableStringify';
import { confirmPaths } from './mutations';
import { diff, type FieldChange } from './util';

/** All files of one import together, in UTF-8 bytes. */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_FILES = 20;

export interface CsvFile {
  /** The export's file name. A holdings file must carry its account number ("…konto-12345678…"). */
  fileName: string;
  text: string;
}

export interface HoldingsImportArgs {
  files: CsvFile[];
  /** Account id → where its value goes, as the review's select. Unlisted accounts keep the stored or default target. */
  targets?: Record<string, HoldingTarget>;
}

const ERRORS: Record<NordnetCsvError['code'], string> = {
  'not-nordnet': 'is not a Nordnet holdings or transactions CSV export (the header needs Navn and Verdi NOK, or Transaksjonstype, Beløp and a date column)',
  empty: 'is empty',
  'bad-number': 'has an amount that does not read as a number; nothing was imported',
  'no-account': 'has no account number: name it as Nordnet does ("…konto-<number>…"), or for a transactions file give the Portefølje column',
};

/**
 * The files read as the modal's readFiles does: each file on its own first (so
 * an error names the file), then all together with parseNordnetExportFiles.
 */
function readFiles(files: CsvFile[]): HoldingsImport {
  if (files.length === 0) throw new Error('give at least one CSV file');
  if (files.length > MAX_IMPORT_FILES) throw new Error(`at most ${MAX_IMPORT_FILES} files in one import`);
  const bytes = files.reduce((s, f) => s + Buffer.byteLength(f.text, 'utf8'), 0);
  if (bytes > MAX_IMPORT_BYTES) throw new Error(`the files are ${bytes} bytes together; the limit is ${MAX_IMPORT_BYTES}`);
  const read: { name: string; text: string }[] = [];
  for (const f of files) {
    // decodeCsvBytes strips the BOM on the app side; text from a chat may still carry one.
    const text = f.text.replace(/^\uFEFF/, '');
    try {
      if (isNordnetTransactionsCsv(text)) parseNordnetTransactionsCsv(text, accountIdFromFileName(f.fileName));
      else parseNordnetCsvFiles([{ name: f.fileName, text }]);
    } catch (e) {
      if (e instanceof NordnetCsvError) throw new Error(`${f.fileName} ${ERRORS[e.code]}`, { cause: e });
      throw e;
    }
    read.push({ name: f.fileName, text });
  }
  return parseNordnetExportFiles(read);
}

/** Today in Oslo as YYYY-MM-DD: the app takes the browser's day, and the MCP host may run on UTC. */
export function osloDay(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Now as Oslo wall-clock time, which the reminder rules read. */
export function osloWall(d: Date = new Date()): Wall {
  const [h, mi] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).split(':').map(Number);
  const [y, m, day] = osloDay(d).split('-').map(Number);
  return { y, m, d: day, h, mi };
}

/** The figures a plan writes, by the name edit_assets action update_balances and edit_pension use. */
const PLAN_FIGURES = ['portfolio', 'pkb', 'ips', 'otp'] as const;

/**
 * The import as the review shows it before "Oppdater": the parsed files laid
 * over the stored accounts, with the given targets, and the plan of what
 * changes. Throws when there is nothing to apply (the modal's button is then off).
 */
export function prepareHoldingsImport(blob: ExportPayload, args: HoldingsImportArgs, date: string): {
  prev: HoldingsState; imp: HoldingsImport; plan: HoldingsPlan;
} {
  const prev = sanitizeHoldings(blob.holdings);
  const known = withKnownAccounts(readFiles(args.files), prev);
  const targets = args.targets ?? {};
  for (const id of Object.keys(targets)) {
    const a = known.accounts.find((x) => x.id === id);
    if (!a) throw new Error(`no account "${id}" in these files (accounts: ${known.accounts.map((x) => x.id).join(', ') || 'none'})`);
    if (isEmptyAccount(a)) throw new Error(`account "${id}" holds nothing, so it has no target to choose`);
  }
  const imp: HoldingsImport = {
    ...known,
    accounts: known.accounts.map((a) => (Object.prototype.hasOwnProperty.call(targets, a.id) ? { ...a, target: targets[a.id] } : a)),
  };
  const plan = planHoldingsMerge(prev, imp, date);
  if (PLAN_FIGURES.every((k) => plan[k] === undefined) && (imp.transactions ?? []).length === 0) {
    throw new Error('nothing to import: every account is skipped or empty, and there are no transactions');
  }
  return { prev, imp, plan };
}

/** The posting-guard fields a plan changes: the balances the monthly automation posts into. */
export function postedFigures(plan: HoldingsPlan): Record<string, number | undefined> {
  return { portfolio: plan.portfolio, ips: plan.ips, otp: plan.otp };
}

const label = (blob: ExportPayload) => (blob.lang === 'en' ? 'Account {id}' : 'Konto {id}');

/** "INNLEGG VP 2023-01-05, … and 2 more": the moves that leave deposits unknown. */
const movesText = (moves: { d: string; type: string }[], more: number) =>
  moves.map((r) => `${r.type} ${r.d}`).join(', ') + (more > 0 ? ` and ${more} more` : '');

/**
 * What the review step shows: each account read, each account's transactions,
 * and every figure with its value now and after (`to` null = stays as it is).
 */
export function holdingsImportPreview(blob: ExportPayload, prev: HoldingsState, imp: HoldingsImport, plan: HoldingsPlan, date: string) {
  const fallback = label(blob);
  const pension: Pension = { ...DEFAULT_PENSION, ...blob.pension };
  const changes: { figure: string; from: number; to: number | null; note?: string }[] = [];
  if (plan.portfolio !== undefined) {
    changes.push({ figure: 'assets.portfolio', from: blob.assets.portfolio, to: plan.portfolio });
    // Per aksjesparekonto with unknown deposits: how its part was taken, and why.
    const askNotes = (plan.unknownAsks ?? []).map((u) => {
      const account = accountLabel(imp.accounts.find((a) => a.id === u.id) ?? prev.accounts.find((a) => a.id === u.id) ?? { id: u.id, type: '' }, fallback);
      const part = u.part === 'held' ? `its part of the gain stays as it was on ${u.at}`
        : u.part === 'estimate' ? 'its part of the gain is an estimate, value minus cost'
          : u.moves.length > 0 ? 'neither its deposits nor its cost are known, so the whole gain stays as it is'
            : 'its deposits are unknown, so the whole gain stays as it is';
      const cause = u.moves.length > 0
        ? `Its deposits are unknown because of ${movesText(u.moves, u.moreMoves)}.`
        : 'Its deposits are unknown: import its transactions CSV, exported today and reaching back to when the account was opened, in the same call.';
      return `${account}: ${part}. ${cause}`;
    });
    const depositsNote = plan.askDeposits === undefined ? ''
      : plan.askPeriod
        ? `Aksjesparekonto gain is value minus net deposits of ${plan.askDeposits} kr, from transactions ${plan.askPeriod.from} to ${plan.askPeriod.to}.`
        : `Aksjesparekonto gain is value minus net deposits of ${plan.askDeposits} kr, as the provider reported them.`;
    const note = [...askNotes, depositsNote].filter(Boolean).join(' ');
    changes.push({
      figure: 'assets.unrealizedGain', from: blob.assets.unrealizedGain, to: plan.gainUnknown ? null : plan.unrealizedGain ?? 0,
      ...(note ? { note } : {}),
    });
  }
  if (plan.pkb !== undefined) changes.push({ figure: 'pension.pkbBalance', from: pension.pkbBalance ?? 0, to: plan.pkb });
  if (plan.ips !== undefined) changes.push({ figure: 'pension.ipsBalance', from: pension.ipsBalance, to: plan.ips });
  if (plan.otp !== undefined) changes.push({ figure: 'pension.otpBalance', from: pension.otpBalance, to: plan.otp });
  const txAccount = (id: string) => imp.accounts.find((a) => a.id === id) ?? prev.accounts.find((a) => a.id === id) ?? { id, type: '' };
  const txLabel = (id: string) => accountLabel(txAccount(id), fallback);
  const transactions = imp.transactions ?? [];
  return {
    date,
    accounts: imp.accounts.map((a) => ({
      id: a.id,
      label: accountLabel(a, fallback),
      type: a.type || null,
      empty: isEmptyAccount(a),
      target: a.target,
      positions: a.holdings.filter((h) => h.kind !== 'cash').length,
      value: Math.round(sumHoldings(a.holdings).value),
    })),
    transactions: transactions.map((tx) => {
      const t = accountTotals(tx.flows);
      const ask = isAksjesparekonto(txAccount(tx.id));
      // The securities moves that leave the deposits unknown: the first few, and how many more.
      const m = unknownMoves(tx.flows, ask);
      return {
        accountId: tx.id, label: txLabel(tx.id), rowsRead: tx.read, rowsIgnored: tx.ignored,
        from: tx.flows.from, to: tx.flows.to, netDeposits: depositsUnknown(tx.flows, ask) ? null : t.deposits - t.withdrawals, dividends: t.dividends,
        ...(m.rows.length > 0 ? { unknownRows: m.rows.map((r) => ({ date: r.d, type: r.type })), moreUnknownRows: m.more } : {}),
      };
    }),
    transactionsOnly: imp.accounts.length === 0 && transactions.length > 0,
    changes,
  };
}

/** A compact view of accounts for a diff: id, target and value. */
const accountsView = (accounts: HoldingsAccount[]) =>
  accounts.map((a) => ({ id: a.id, type: a.type, target: a.target, positions: a.holdings.length, value: Math.round(sumHoldings(a.holdings).value) }));

/** A compact view of flows for a diff: the period and the sums per account. */
const flowsView = (flows: FlowsByAccount | undefined, accounts: HoldingsAccount[]) =>
  Object.fromEntries(Object.entries(flows ?? {}).map(([id, f]) => {
    const a = accounts.find((x) => x.id === id);
    return [id, { from: f.from, to: f.to, rows: f.rows.length, ...accountTotals(f), depositsUnknown: depositsUnknown(f, !!a && isAksjesparekonto(a)) }];
  }));

/** Apply a prepared import, as FinanceContext.applyHoldingsImport does. */
export function applyPreparedImport(blob: ExportPayload, prev: HoldingsState, imp: HoldingsImport, plan: HoldingsPlan, date: string): FieldChange[] {
  const changes: FieldChange[] = [];
  const next = nextHoldingsAfterImport(prev, imp, date);
  // Key order differs after a merge; a re-import of the same files leaves the stored slice as it was.
  const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
  if (!same(prev, next)) blob.holdings = next;
  if (!same(prev.importedAt, next.importedAt)) changes.push(diff('holdings.importedAt', prev.importedAt ?? null, next.importedAt ?? null));
  if (!same(prev.accounts, next.accounts)) changes.push(diff('holdings.accounts', accountsView(prev.accounts), accountsView(next.accounts)));
  if (!same(prev.history, next.history)) changes.push(diff('holdings.history', prev.history.at(-1) ?? null, next.history.at(-1) ?? null));
  if (!same(prev.flows, next.flows)) changes.push(diff('holdings.flows', flowsView(prev.flows, prev.accounts), flowsView(next.flows, next.accounts)));

  const afterImport = depositsAfterImport(blob.assets, next, date);
  if (afterImport !== blob.assets) {
    changes.push(diff('assets.portfolioDeposits', blob.assets.portfolioDeposits ?? null, null));
    blob.assets = afterImport;
  }
  if (plan.portfolio !== undefined) {
    const a = blob.assets;
    const gain = plan.unrealizedGain ?? a.unrealizedGain;
    if (a.portfolio !== plan.portfolio) changes.push(diff('assets.portfolio', a.portfolio, plan.portfolio));
    if (a.unrealizedGain !== gain) changes.push(diff('assets.unrealizedGain', a.unrealizedGain, gain));
    blob.assets = { ...a, portfolio: plan.portfolio, unrealizedGain: gain };
    if (a.gainReviewMonth && importAnswersGainReview(plan, imp, prev.accounts)) {
      changes.push(diff('assets.gainReviewMonth', a.gainReviewMonth, null));
      delete blob.assets.gainReviewMonth;
      delete blob.assets.gainReviewAmount;
    }
  }
  const pensionPatch: Partial<Pension> = {};
  if (plan.pkb !== undefined) pensionPatch.pkbBalance = plan.pkb;
  if (plan.ips !== undefined) pensionPatch.ipsBalance = plan.ips;
  if (plan.otp !== undefined) pensionPatch.otpBalance = plan.otp;
  if (Object.keys(pensionPatch).length > 0) {
    const cur: Pension = { ...DEFAULT_PENSION, ...blob.pension };
    for (const [k, v] of Object.entries(pensionPatch)) {
      const before = cur[k as keyof Pension];
      if (before !== v) changes.push(diff(`pension.${k}`, before ?? null, v));
    }
    blob.pension = { ...(blob.pension ?? DEFAULT_PENSION), ...pensionPatch };
  }
  // An import is a fresh reading, also when a figure is unchanged.
  changes.push(...confirmPaths(blob, [
    ...(plan.portfolio !== undefined ? ['assets.portfolio'] : []),
    ...Object.keys(pensionPatch).map((k) => `pension.${k}`),
  ], date.slice(0, 7)));
  return changes;
}

/**
 * The stored holdings for get_assets view holdings: every account with its target and
 * positions, the ASK deposits the provider reported, the transaction flows per
 * account, and the Assets page's flow tiles over the portfolio accounts. Null
 * when nothing was ever imported.
 */
export function holdingsView(blob: ExportPayload, now: Date = new Date()) {
  const s = sanitizeHoldings(blob.holdings);
  if (!s.importedAt && !s.flows) return null;
  const fallback = label(blob);
  const flows = s.flows ?? {};
  // The tiles of the holdings card: portfolio accounts a transactions import covers.
  const covered = s.accounts.filter((a) => a.target === 'portfolio' && Object.prototype.hasOwnProperty.call(flows, a.id));
  const ids = covered.map((a) => a.id);
  const askIds = new Set(s.accounts.filter(isAksjesparekonto).map((a) => a.id));
  const net = knownReturn(flows, covered.map((a) => ({ id: a.id, value: sumHoldings(a.holdings).value, ask: askIds.has(a.id) })));
  const sinceStart = returnSinceStart(s.accounts);
  const change = changeSinceLastImport(s.history);
  const saving = net ? avgMonthlySaving(flows, ids, now) : null;
  return {
    provider: s.provider ?? null,
    importedAt: s.importedAt ?? null,
    accounts: s.accounts.map((a) => {
      const t = sumHoldings(a.holdings);
      return {
        id: a.id,
        label: accountLabel(a, fallback),
        type: a.type || null,
        name: a.name ?? null,
        target: a.target,
        isAksjesparekonto: isAksjesparekonto(a),
        // Reported by the provider with these holdings (bookmark import only).
        netDepositsFromProvider: a.netDeposits ?? null,
        value: Math.round(t.value),
        cost: Math.round(t.cost),
        unrealizedGain: Math.round(t.gain),
        returnPct: ((p) => (p === null ? null : Math.round(p * 10) / 10))(returnPct(a.holdings)),
        positions: a.holdings.map((h) => ({
          name: h.name, kind: h.kind, isin: h.isin ?? null, currency: h.currency ?? null, quantity: h.quantity ?? null,
          value: Math.round(h.value), cost: Math.round(h.cost), feePct: h.feePct ?? null,
        })),
      };
    }),
    flows: Object.entries(flows).map(([id, f]) => {
      const t = accountTotals(f);
      return {
        accountId: id, from: f.from, to: f.to, asOf: f.asOf ?? null, rows: f.rows.length,
        deposits: t.deposits, withdrawals: t.withdrawals, dividends: t.dividends,
        netDeposits: depositsUnknown(f, askIds.has(id)) ? null : t.deposits - t.withdrawals,
      };
    }),
    // The holdings card's tiles. Null without transactions for a portfolio account.
    // Net deposits and total return over the accounts whose deposits are known; the rest are listed.
    portfolioFlows: net ? {
      netDeposits: net.netDeposits,
      since: net.from,
      totalReturn: net.totalReturn,
      depositsUnknownAccounts: covered.filter((a) => net.unknown.includes(a.id)).map((a) => ({ id: a.id, label: accountLabel(a, fallback) })),
      dividendsThisYear: dividendsInYear(flows, ids, now.getFullYear()),
      avgMonthlySaving: saving === null ? null : Math.round(saving),
    } : null,
    // Value minus the provider's net deposits, when it sent them for every portfolio account.
    returnSinceStart: sinceStart === null ? null : Math.round(sinceStart),
    history: s.history,
    changeSinceLastImport: change ? { delta: Math.round(change.delta), from: change.from, to: change.to } : null,
    applied: s.applied ?? null,
    appliedAt: s.appliedAt ?? null,
  };
}
