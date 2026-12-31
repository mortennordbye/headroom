// Imported investment holdings: the shape kept in the persisted blob, the
// sanitizer for it, and the pure step that turns an import into new figures.
// Provider parsers (nordnetCsv, nordnetLink) produce a `HoldingsImport`; the
// import modal shows it, and `planHoldingsImport` computes what changes.
import { isIsoDay } from './dates';
import { accountTotals, depositsUnknown, mergeAccountFlows, unknownMoves, sanitizeFlows, type AccountFlows, type FlowsByAccount, type TransactionsSummary } from './flows';

export type HoldingKind = 'fund' | 'stock' | 'cash' | 'other';

/** Where an account's value goes in Headroom. `skip` leaves it out. */
export type HoldingTarget = 'portfolio' | 'pkb' | 'ips' | 'otp' | 'skip';

export const HOLDING_TARGETS: HoldingTarget[] = ['portfolio', 'pkb', 'ips', 'otp', 'skip'];
const KINDS: HoldingKind[] = ['fund', 'stock', 'cash', 'other'];

/** Display name of an import provider id; an unknown id shows as is. */
export const PROVIDER_NAME: Record<string, string> = { nordnet: 'Nordnet' };

export interface Holding {
  /** Instrument name as the provider shows it. Empty for cash (the UI labels it). */
  name: string;
  kind: HoldingKind;
  isin?: string;
  currency?: string;
  quantity?: number;
  /** Average cost per unit (GAV / kostpris), instrument currency. */
  avgPrice?: number;
  /** Last price per unit, instrument currency. */
  lastPrice?: number;
  /** Market value in kr. */
  value: number;
  /** Cost in kr (what was paid). Equals `value` for cash. */
  cost: number;
  /** Yearly fund fee in percent (0.2 = 0.2 %). */
  feePct?: number;
  /** Market or exchange, for stocks. */
  market?: string;
}

export interface HoldingsAccount {
  /** The provider's account number (or a file name when the number is unknown). */
  id: string;
  /** Account type as the provider names it, e.g. "Aksjesparekonto". Empty when unknown. */
  type: string;
  /** The name the user gave the account at the provider, e.g. "EPK Aktiv". */
  name?: string;
  /** Net deposits (deposits minus withdrawals) in kr, as the provider reported
   *  them with these holdings. Only the bookmark sends it, for an aksjesparekonto. */
  netDeposits?: number;
  /** YYYY-MM-DD of the import that brought `netDeposits`. A later import that
   *  does not carry this account leaves it. Absent in blobs saved before it existed. */
  netDepositsAt?: string;
  target: HoldingTarget;
  holdings: Holding[];
}

export interface HoldingsHistoryPoint {
  /** YYYY-MM-DD of the import. */
  date: string;
  /** Portfolio value and cost in kr at that import. */
  value: number;
  cost: number;
}

export interface HoldingsState {
  /** Provider id, e.g. 'nordnet'. Absent = never imported. */
  provider?: string;
  /** YYYY-MM-DD of the last import. */
  importedAt?: string;
  accounts: HoldingsAccount[];
  /** One point per import day, oldest first. */
  history: HoldingsHistoryPoint[];
  /** The figures the last import wrote, so the UI can tell if they still hold.
   *  `gainByAccount`: the part of `unrealizedGain` per portfolio account (see
   *  GainPart), so a later import whose aksjesparekonto deposits are unknown
   *  can still update every part. Absent in blobs saved before it existed. */
  applied?: Partial<Record<Exclude<HoldingTarget, 'skip'>, number>> & { unrealizedGain?: number; gainByAccount?: Record<string, GainPart> };
  /** YYYY-MM-DD of the import that wrote each `applied` figure. Absent in
   *  blobs saved before it existed; readers then fall back to `importedAt`. */
  appliedAt?: Partial<Record<AppliedKey, string>>;
  /** Cash-flow summary per account id, from a transactions import. */
  flows?: FlowsByAccount;
}

/** One portfolio account's part of the gain an import wrote, in whole kr. */
export interface GainPart {
  gain: number;
  /** YYYY-MM-DD the part was worked out (carried forward while it is kept). */
  at: string;
}

export type AppliedKey = Exclude<keyof NonNullable<HoldingsState['applied']>, 'gainByAccount'>;
const APPLIED_KEYS: AppliedKey[] = ['portfolio', 'pkb', 'ips', 'otp', 'unrealizedGain'];

export const EMPTY_HOLDINGS: HoldingsState = { accounts: [], history: [] };

/** What a provider parser hands the import modal. */
export interface HoldingsImport {
  provider: string;
  accounts: HoldingsAccount[];
  /** Per-account summaries from a transactions export, when one was given. */
  transactions?: TransactionsSummary[];
  /** Bookmark imports only: the version of the bookmark that sent it (0 when it sent none). Never stored. */
  bookmarkVersion?: number;
  /** CSV only: the kinds each account's files hold (a stock table, a fund
   *  table). `withKnownAccounts` uses it and drops it; it is never stored. */
  covers?: { id: string; kinds: HoldingKind[] }[];
}

export const MAX_ACCOUNTS = 200;
export const MAX_HOLDINGS = 2000;
const MAX_HISTORY = 240;
const MAX_TEXT = 200;

const finiteOr = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const optFinite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : '');
const optText = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v.slice(0, MAX_TEXT) : undefined);
// A crafted import link could carry 1e308; two of those sum to Infinity, which
// saves as null. No real holding is near these bounds.
const MAX_AMOUNT = 1e12;
const amount = (v: unknown): number | undefined => {
  const n = optFinite(v);
  return n !== undefined && Math.abs(n) <= MAX_AMOUNT ? n : undefined;
};

function sanitizeHolding(v: unknown): Holding | null {
  if (!v || typeof v !== 'object') return null;
  const h = v as Record<string, unknown>;
  const value = amount(h.value);
  if (value === undefined) return null;
  const kind = KINDS.includes(h.kind as HoldingKind) ? (h.kind as HoldingKind) : 'other';
  const out: Holding = { name: text(h.name), kind, value, cost: amount(h.cost) ?? value };
  const isin = optText(h.isin); if (isin) out.isin = isin;
  const currency = optText(h.currency); if (currency) out.currency = currency;
  const market = optText(h.market); if (market) out.market = market;
  for (const k of ['quantity', 'avgPrice', 'lastPrice'] as const) {
    const n = amount(h[k]); if (n !== undefined) out[k] = n;
  }
  const fee = optFinite(h.feePct);
  if (fee !== undefined && fee >= 0 && fee <= 100) out.feePct = fee;
  return out;
}

export function sanitizeHoldingsAccount(v: unknown): HoldingsAccount | null {
  if (!v || typeof v !== 'object') return null;
  const a = v as Record<string, unknown>;
  const id = text(a.id);
  if (!id) return null;
  const target = HOLDING_TARGETS.includes(a.target as HoldingTarget) ? (a.target as HoldingTarget) : 'portfolio';
  const holdings = (Array.isArray(a.holdings) ? a.holdings : [])
    .slice(0, MAX_HOLDINGS)
    .map(sanitizeHolding)
    .filter((h): h is Holding => h !== null);
  const out: HoldingsAccount = { id, type: text(a.type), target, holdings };
  const name = optText(a.name); if (name) out.name = name;
  const netDeposits = amount(a.netDeposits); if (netDeposits !== undefined) out.netDeposits = netDeposits;
  if (netDeposits !== undefined && isIsoDay(a.netDepositsAt)) out.netDepositsAt = a.netDepositsAt;
  return out;
}

/** Repair a stored holdings blob: drop what is malformed, keep what is not. */
export function sanitizeHoldings(v: unknown): HoldingsState {
  if (!v || typeof v !== 'object') return { ...EMPTY_HOLDINGS };
  const s = v as Record<string, unknown>;
  const accounts = (Array.isArray(s.accounts) ? s.accounts : [])
    .slice(0, MAX_ACCOUNTS)
    .map(sanitizeHoldingsAccount)
    .filter((a): a is HoldingsAccount => a !== null);
  const history = (Array.isArray(s.history) ? s.history : [])
    .filter((p): p is { date: string; value: number; cost: number } =>
      !!p && typeof p === 'object' && isIsoDay((p as Record<string, unknown>).date)
      && optFinite((p as Record<string, unknown>).value) !== undefined)
    .map(p => ({ date: p.date, value: p.value, cost: finiteOr(p.cost, p.value) }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_HISTORY);
  const out: HoldingsState = { accounts, history };
  const provider = optText(s.provider); if (provider) out.provider = provider;
  if (isIsoDay(s.importedAt)) out.importedAt = s.importedAt;
  if (s.applied && typeof s.applied === 'object') {
    const applied: HoldingsState['applied'] = {};
    for (const k of APPLIED_KEYS) {
      const n = optFinite((s.applied as Record<string, unknown>)[k]); if (n !== undefined) applied[k] = n;
    }
    const byAccount = (s.applied as Record<string, unknown>).gainByAccount;
    if (byAccount && typeof byAccount === 'object' && !Array.isArray(byAccount)) {
      const parts: [string, GainPart][] = [];
      for (const [id, v] of Object.entries(byAccount)) {
        if (parts.length >= MAX_ACCOUNTS) break;
        const p = v && typeof v === 'object' ? v as Record<string, unknown> : {};
        const gain = amount(p.gain);
        if (!id || id.length > MAX_TEXT || gain === undefined || !isIsoDay(p.at)) continue;
        parts.push([id, { gain, at: p.at }]);
      }
      // fromEntries keeps an id like "__proto__" as plain data.
      applied.gainByAccount = Object.fromEntries(parts);
    }
    out.applied = applied;
  }
  if (s.appliedAt && typeof s.appliedAt === 'object') {
    const appliedAt: HoldingsState['appliedAt'] = {};
    for (const k of APPLIED_KEYS) {
      const d = (s.appliedAt as Record<string, unknown>)[k]; if (isIsoDay(d)) appliedAt[k] = d;
    }
    if (Object.keys(appliedAt).length > 0) out.appliedAt = appliedAt;
  }
  if (s.flows !== undefined) {
    const flows = sanitizeFlows(s.flows);
    if (Object.keys(flows).length > 0) out.flows = flows;
  }
  return out;
}

/**
 * Default target from the provider's account type and the account's own name.
 * Nordnet types every pension account "Pensjonskapitalbevis", also an EPK, so
 * an EPK is only known by its name.
 */
export function defaultTarget(type: string, name = ''): HoldingTarget {
  const n = name.toLowerCase();
  const t = type.toLowerCase();
  // Only a pension account: a share account named "… EPK" stays a portfolio.
  if (t.includes('pensjon') && (/\bepk\b/.test(n) || n.includes('egen pensjonskonto'))) return 'otp';
  if (t.includes('pensjonskapitalbevis') || t.includes('fripolise')) return 'pkb';
  if (t.includes('individuell pensjon') || /\bips\b/.test(t)) return 'ips';
  if (t.includes('egen pensjonskonto')) return 'otp';
  return 'portfolio';
}

export interface Totals { value: number; cost: number; gain: number }

export function sumHoldings(holdings: Holding[]): Totals {
  let value = 0;
  let cost = 0;
  for (const h of holdings) { value += finiteOr(h.value, 0); cost += finiteOr(h.cost, finiteOr(h.value, 0)); }
  return { value, cost, gain: value - cost };
}

/** An account with nothing in it: no holdings, or only cash at zero. */
export const isEmptyAccount = (a: HoldingsAccount): boolean =>
  a.holdings.every(h => Math.abs(finiteOr(h.value, 0)) < 0.5);

/** Totals per target over the accounts that carry something. */
export function totalsByTarget(accounts: HoldingsAccount[]): Partial<Record<Exclude<HoldingTarget, 'skip'>, Totals>> {
  const out: Partial<Record<Exclude<HoldingTarget, 'skip'>, Totals>> = {};
  for (const a of accounts) {
    if (a.target === 'skip' || isEmptyAccount(a)) continue;
    const t = sumHoldings(a.holdings);
    const cur = out[a.target] ?? { value: 0, cost: 0, gain: 0 };
    out[a.target] = { value: cur.value + t.value, cost: cur.cost + t.cost, gain: cur.gain + t.gain };
  }
  return out;
}

/** The figures an import writes. A target with no account in the import is
 *  absent, so importing one account never zeroes another figure. */
export interface HoldingsPlan {
  portfolio?: number;
  /** Absent with a portfolio only when no account's part is known: the gain is then left as it is. */
  unrealizedGain?: number;
  /** Net deposits of the aksjesparekontoer the gain was taken from, in kr, and
   *  (when any came from imported transactions) the first and last booking day
   *  of those transactions. Absent period: all from the provider. */
  askDeposits?: number;
  askPeriod?: { from: string; to: string };
  /** True when the gain is left as it is: an aksjesparekonto's part can be
   *  neither held nor estimated (see unknownAsks). */
  gainUnknown?: boolean;
  /** The oldest day of a held part (see unknownAsks). */
  gainKeptFrom?: string;
  /** The aksjesparekontoer whose net deposits are unknown in this import, and
   *  how each one's part of the gain was taken. The others are worked out as usual. */
  unknownAsks?: UnknownAsk[];
  pkb?: number;
  ips?: number;
  otp?: number;
}

/** An aksjesparekonto whose net deposits are unknown, and how its part of the gain was taken. */
export interface UnknownAsk {
  id: string;
  /** held: the stored part, as it was on `at`. estimate: value minus the
   *  holdings' cost, when a securities move (which no new import can fix)
   *  leaves the deposits unknown. unknown: neither, so the whole gain is left
   *  as it is. */
  part: 'held' | 'estimate' | 'unknown';
  at?: string;
  /** Securities moves that leave the deposits unknown (see unknownMoves); empty
   *  when the cause is missing or stale transactions. */
  moves: { d: string; type: string }[];
  moreMoves: number;
}

export const isAksjesparekonto = (a: Pick<HoldingsAccount, 'type'>): boolean => a.type.toLowerCase().includes('aksjesparekonto');

/**
 * Net deposits of an account, or null when its transactions can't be trusted
 * to hold every deposit up to `date`: they must be imported on `date` itself
 * (a deposit after an earlier import would count as gain), and that import's
 * file must reach back to the first stored booking (an older file that ended
 * before it leaves a gap). The review shows the period, so an export that
 * starts after the account was opened can be seen.
 * Floored at 0: the deposit basis of an aksjesparekonto can't go below 0.
 */
function currentNetDeposits(f: AccountFlows, date: string | undefined): number | null {
  if (!date || f.asOf !== date || !f.fileFrom || f.fileFrom > f.from || depositsUnknown(f, true)) return null;
  const t = accountTotals(f);
  return Math.max(0, t.deposits - t.withdrawals);
}

/**
 * An aksjesparekonto's net deposits as the imports know them: what the provider
 * sent with the holdings, or the imported transactions, whichever knows the
 * later day. `at` is the last day they cover: the day of that import, or the
 * last booking in the transactions (a file imported today can be an old one).
 * It is null for provider deposits stored before their day was kept.
 * `importedOn` is the day of the import. Null when they are not known.
 */
export function importedNetDeposits(a: HoldingsAccount, state: HoldingsState): { amount: number; at: string | null; importedOn: string | null } | null {
  const flows = state.flows ?? {};
  const f = Object.prototype.hasOwnProperty.call(flows, a.id) ? flows[a.id] : undefined;
  const booked = f ? currentNetDeposits(f, f.asOf) : null;
  const fromFile = f?.asOf && booked !== null ? { amount: booked, at: f.to < f.asOf ? f.to : f.asOf, importedOn: f.asOf } : null;
  if (a.netDeposits === undefined) return fromFile;
  const at = a.netDepositsAt ?? null;
  if (fromFile && (at === null || fromFile.at > at)) return fromFile;
  return { amount: Math.max(0, a.netDeposits), at, importedOn: at };
}

/** The day of the last import of any kind, holdings or transactions. '' when there is none. */
export const lastImportDay = (state: HoldingsState): string =>
  [state.importedAt ?? '', ...Object.values(state.flows ?? {}).map(f => f.asOf ?? '')].reduce((x, d) => (d > x ? d : x), '');

/**
 * The taxable unrealized gain of the portfolio accounts. On an aksjesparekonto
 * tax falls on what is taken out above the net deposits, so a fund switch
 * inside it (which resets the provider's cost) changes nothing: the gain is
 * value minus net deposits, from transactions that are current for `date`.
 * Other accounts use value minus cost. When an aksjesparekonto's net deposits
 * are unknown, its part `stored` by an earlier import is held as it was, with
 * its day: today's value minus old deposits would count every deposit since
 * as gain. Null when there is none. `parts` is the gain per account, rounded
 * to whole kr before the sum, so the gain is the sum of its parts, dated
 * `date` when worked out now.
 */
function portfolioGain(accounts: HoldingsAccount[], flows: FlowsByAccount, date: string | undefined, stored: Record<string, GainPart> = {}):
  { gain: number; parts: Record<string, GainPart>; known: boolean; unknownAsks: UnknownAsk[]; keptFrom?: string; askDeposits?: number; askPeriod?: { from: string; to: string } } {
  let gain = 0;
  let known = false;
  let blocked = false;
  const parts: [string, GainPart][] = [];
  const unknownAsks: UnknownAsk[] = [];
  let keptFrom: string | undefined;
  let askDeposits: number | undefined;
  let askPeriod: { from: string; to: string } | undefined;
  const at = date ?? '';
  // `store` false: an estimate, worked out again next time rather than held.
  const add = (id: string, g: number, partAt = at, store = true) => {
    const part = Math.round(g);
    gain += part;
    known = true;
    if (store) parts.push([id, { gain: part, at: partAt }]);
  };
  for (const a of accounts) {
    if (a.target !== 'portfolio' || isEmptyAccount(a)) continue;
    const t = sumHoldings(a.holdings);
    if (!isAksjesparekonto(a)) { add(a.id, t.gain); continue; }
    // Reported with these same holdings, so value and deposits are of one day.
    if (a.netDeposits !== undefined) {
      const net = Math.max(0, a.netDeposits);
      add(a.id, t.value - net);
      askDeposits = (askDeposits ?? 0) + net;
      continue;
    }
    const f = Object.prototype.hasOwnProperty.call(flows, a.id) ? flows[a.id] : undefined;
    const net = f ? currentNetDeposits(f, date) : null;
    if (f === undefined || net === null) {
      const m = f ? unknownMoves(f, true) : { rows: [], more: 0 };
      const why = { id: a.id, moves: m.rows, moreMoves: m.more };
      const s = Object.prototype.hasOwnProperty.call(stored, a.id) ? stored[a.id] : undefined;
      if (s) {
        add(a.id, s.gain, s.at);
        if (!keptFrom || s.at < keptFrom) keptFrom = s.at;
        unknownAsks.push({ ...why, part: 'held', at: s.at });
      } else if (m.rows.length > 0 && hasCostBasis(a)) {
        // A securities move without its deposit: a new import cannot fix it, so estimate.
        add(a.id, t.gain, at, false);
        unknownAsks.push({ ...why, part: 'estimate' });
      } else {
        // Missing or stale transactions (an import of the full export fixes
        // it), or no cost to estimate from: never write a total without this part.
        unknownAsks.push({ ...why, part: 'unknown' });
        blocked = true;
      }
      continue;
    }
    add(a.id, t.value - net);
    askDeposits = (askDeposits ?? 0) + net;
    // The weakest coverage: the latest start and the earliest end.
    askPeriod = askPeriod
      ? { from: f.from > askPeriod.from ? f.from : askPeriod.from, to: f.to < askPeriod.to ? f.to : askPeriod.to }
      : { from: f.from, to: f.to };
  }
  return { gain, parts: Object.fromEntries(parts), known: known && !blocked, unknownAsks, keptFrom, askDeposits, askPeriod };
}

/** Every non-cash holding has a cost of its own (an average price, or a cost
 *  apart from its value), so value minus cost is a gain and not 0 by default. */
function hasCostBasis(a: HoldingsAccount): boolean {
  const held = a.holdings.filter(h => h.kind !== 'cash');
  return held.length > 0 && held.every(h => h.avgPrice !== undefined || h.cost !== h.value);
}

function importPlan(accounts: HoldingsAccount[], flows: FlowsByAccount, date: string | undefined, stored?: Record<string, GainPart>):
  { plan: HoldingsPlan; parts?: Record<string, GainPart> } {
  const t = totalsByTarget(accounts);
  const plan: HoldingsPlan = {};
  let parts: Record<string, GainPart> | undefined;
  if (t.portfolio) {
    plan.portfolio = Math.round(t.portfolio.value);
    const g = portfolioGain(accounts, flows, date, stored);
    if (g.unknownAsks.length > 0) plan.unknownAsks = g.unknownAsks;
    if (!g.known) plan.gainUnknown = true;
    else {
      plan.unrealizedGain = g.gain;
      parts = g.parts;
      if (g.keptFrom) plan.gainKeptFrom = g.keptFrom;
      if (g.askDeposits !== undefined) plan.askDeposits = Math.round(g.askDeposits);
      if (g.askPeriod) plan.askPeriod = g.askPeriod;
    }
  }
  if (t.pkb) plan.pkb = Math.round(t.pkb.value);
  if (t.ips) plan.ips = Math.round(t.ips.value);
  if (t.otp) plan.otp = Math.round(t.otp.value);
  return { plan, parts };
}

export function planHoldingsImport(accounts: HoldingsAccount[], flows: FlowsByAccount = {}, date?: string): HoldingsPlan {
  return importPlan(accounts, flows, date).plan;
}

/**
 * Fill what an import cannot know from the accounts already stored: the target
 * the user chose last time, and (for a CSV, which has no type) the account type.
 * A bookmark import carries the type, which it keeps, but its target is only a
 * default from that type, so a known account keeps its stored target.
 *
 * A CSV holds one table (stocks or funds) and never cash, so for a known
 * account the import replaces only the kinds its files cover and keeps the
 * stored holdings of the other kinds. Bookmark imports carry everything and
 * replace the whole account. `covers` is dropped from the result.
 */
export function withKnownAccounts(imp: HoldingsImport, prev: HoldingsState): HoldingsImport {
  const { covers, ...rest } = imp;
  if (prev.provider && prev.provider !== imp.provider) return rest;
  const known = new Map(prev.accounts.map(a => [a.id, a]));
  const covered = new Map((covers ?? []).map(c => [c.id, c.kinds]));
  return {
    ...rest,
    accounts: rest.accounts.map(a => {
      const k = known.get(a.id);
      if (!k) return a;
      const kinds = covered.get(a.id);
      const holdings = kinds
        ? [...k.holdings.filter(h => !kinds.includes(h.kind)), ...a.holdings].slice(0, MAX_HOLDINGS)
        : a.holdings;
      const name = a.name ?? k.name;
      return { ...a, type: a.type || k.type, ...(name ? { name } : {}), target: k.target, holdings };
    }),
  };
}

interface Merged { accounts: HoldingsAccount[]; touched: Set<Exclude<HoldingTarget, 'skip'>> }

/**
 * The stored accounts with the import laid over them by account id. An account
 * the import carries replaces the stored one (or removes it, when skipped or
 * empty); accounts the import does not carry stay. `touched` is every target
 * whose total the import can change, so one account's CSV never rewrites the
 * pension figures, and a pension-only import never rewrites the portfolio.
 */
function mergeImport(prev: HoldingsState, imp: HoldingsImport): Merged {
  const sameProvider = !prev.provider || prev.provider === imp.provider;
  const kept = sameProvider ? prev.accounts : [];
  const incoming = new Set(imp.accounts.map(a => a.id));
  const touched = new Set<Exclude<HoldingTarget, 'skip'>>();
  for (const a of imp.accounts) if (a.target !== 'skip') touched.add(a.target);
  for (const a of kept) if (incoming.has(a.id) && a.target !== 'skip') touched.add(a.target);
  const accounts = [
    ...kept.filter(a => !incoming.has(a.id)),
    ...imp.accounts.filter(a => a.target !== 'skip' && !isEmptyAccount(a)),
  ].slice(0, MAX_ACCOUNTS);
  return { accounts, touched };
}

/**
 * What an import on `date` (YYYY-MM-DD) would set, given the accounts already
 * stored. Untouched targets are left out. The import's own transactions count
 * with the stored ones for an aksjesparekonto's net deposits.
 */
export function planHoldingsMerge(prev: HoldingsState, imp: HoldingsImport, date?: string): HoldingsPlan {
  return mergePlan(prev, imp, date).plan;
}

/**
 * planHoldingsMerge with the gain per portfolio account it used (absent when
 * the gain is unknown or untouched). An aksjesparekonto whose deposits are
 * unknown holds its part from an earlier import of the same provider.
 */
function mergePlan(prev: HoldingsState, imp: HoldingsImport, date?: string): { plan: HoldingsPlan; parts?: Record<string, GainPart> } {
  const { accounts, touched } = mergeImport(prev, imp);
  const flows = nextHoldingsFlows(prev, imp, date).flows ?? {};
  const sameProvider = !prev.provider || prev.provider === imp.provider;
  const { plan, parts } = importPlan(accounts, flows, date, sameProvider ? prev.applied?.gainByAccount : undefined);
  // A touched target with no account left (moved to another target, skipped or
  // sold out) goes to 0, so the money is not counted in two places.
  const out: HoldingsPlan = {};
  if (touched.has('portfolio')) {
    out.portfolio = plan.portfolio ?? 0;
    if (plan.gainUnknown) out.gainUnknown = true;
    else out.unrealizedGain = plan.unrealizedGain ?? 0;
    if (plan.gainKeptFrom) out.gainKeptFrom = plan.gainKeptFrom;
    if (plan.unknownAsks) out.unknownAsks = plan.unknownAsks;
    if (plan.askDeposits !== undefined) out.askDeposits = plan.askDeposits;
    if (plan.askPeriod) out.askPeriod = plan.askPeriod;
  }
  if (touched.has('pkb')) out.pkb = plan.pkb ?? 0;
  if (touched.has('ips')) out.ips = plan.ips ?? 0;
  if (touched.has('otp')) out.otp = plan.otp ?? 0;
  return { plan: out, parts: out.unrealizedGain !== undefined ? parts ?? {} : undefined };
}

/**
 * The holdings state after an import on `date` (YYYY-MM-DD), merged by account
 * id with what is stored. When the import changes the portfolio, a history
 * point for the day is written over the merged portfolio, replacing an earlier
 * one from the same day. `applied` and `appliedAt` keep the markers and dates
 * of figures the import did not touch.
 */
export function nextHoldingsState(prev: HoldingsState, imp: HoldingsImport, date: string): HoldingsState {
  const merged = mergeImport(prev, imp).accounts;
  const incoming = new Set(imp.accounts.map(a => a.id));
  const accounts = merged.map(a => (incoming.has(a.id) && a.netDeposits !== undefined ? { ...a, netDepositsAt: date } : a));
  const { plan, parts } = mergePlan(prev, imp, date);
  const totals = totalsByTarget(accounts);
  let history = prev.history;
  // A portfolio sold out or moved away still writes a point, at 0, so the
  // change since the last import shows the drop instead of an older change.
  if (plan.portfolio !== undefined) {
    const value = totals.portfolio ? Math.round(totals.portfolio.value) : 0;
    const cost = totals.portfolio ? Math.round(totals.portfolio.cost) : 0;
    history = [...history.filter(p => p.date !== date), { date, value, cost }]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-MAX_HISTORY);
  }
  const { portfolio, unrealizedGain, pkb, ips, otp } = plan;
  const applied: HoldingsState['applied'] = { ...prev.applied };
  if (portfolio !== undefined) applied.portfolio = portfolio;
  if (unrealizedGain !== undefined) applied.unrealizedGain = unrealizedGain;
  if (parts) applied.gainByAccount = parts;
  // Parts from another provider's accounts never match this one's.
  else if (prev.provider && prev.provider !== imp.provider) delete applied.gainByAccount;
  if (pkb !== undefined) applied.pkb = pkb;
  if (ips !== undefined) applied.ips = ips;
  if (otp !== undefined) applied.otp = otp;
  // A blob from before appliedAt existed: its old figures carry the last import date.
  const appliedAt: HoldingsState['appliedAt'] = { ...prev.appliedAt };
  if (prev.importedAt) for (const k of APPLIED_KEYS) if (prev.applied?.[k] !== undefined && !appliedAt[k]) appliedAt[k] = prev.importedAt;
  for (const k of APPLIED_KEYS) if (plan[k] !== undefined) appliedAt[k] = date;
  return { ...prev, provider: imp.provider, importedAt: date, accounts, history, applied, appliedAt };
}

/** The oldest day of a part of the stored gain that an earlier import worked
 *  out (an aksjesparekonto part held as it was), or undefined when none is. */
export function heldGainFrom(state: Pick<HoldingsState, 'applied' | 'appliedAt' | 'importedAt'>): string | undefined {
  const at = state.appliedAt?.unrealizedGain ?? state.importedAt;
  if (!at) return undefined;
  return Object.values(state.applied?.gainByAccount ?? {})
    .reduce<string | undefined>((o, p) => (p.at < at && (!o || p.at < o) ? p.at : o), undefined);
}

/** Holdings of the accounts that feed a target, for the cards. */
export const holdingsFor = (state: HoldingsState, target: HoldingTarget): { account: HoldingsAccount; holding: Holding }[] =>
  state.accounts.filter(a => a.target === target).flatMap(account => account.holdings.map(holding => ({ account, holding })));

/** A latest price from GET /api/prices: price in `currency`, `at` an ISO time. */
export interface PriceQuote { price: number; currency: string; at: string }

/** Accounts with today's prices applied, which holdings got one, and the newest price time. */
export interface HoldingsEstimate {
  accounts: HoldingsAccount[];
  priced: ReadonlySet<Holding>;
  at: string | null;
}

/**
 * Value each holding at its latest price: value × latest price / imported
 * price, so the import's currency rate carries over. A holding keeps its
 * imported value when it has no ISIN or imported price, the currency differs,
 * or the price is not newer than the import (older day, or the import day with
 * the same price). Cost, quantity and cash never change. Display only: never stored.
 */
export function estimateHoldings(accounts: HoldingsAccount[], quotes: Record<string, PriceQuote>, importedAt: string | undefined): HoldingsEstimate {
  const priced = new Set<Holding>();
  let at: string | null = null;
  const out = accounts.map(a => ({
    ...a,
    holdings: a.holdings.map(h => {
      const q = h.isin ? quotes[h.isin] : undefined;
      const last = h.lastPrice;
      if (!q || h.kind === 'cash' || !importedAt || !h.currency || q.currency !== h.currency) return h;
      if (!(last !== undefined && last > 0) || !(q.price > 0) || !Number.isFinite(q.price)) return h;
      const day = q.at.slice(0, 10);
      if (day < importedAt || (day === importedAt && q.price === last)) return h;
      const value = h.value * q.price / last;
      if (!Number.isFinite(value)) return h;
      const next: Holding = { ...h, value, lastPrice: q.price };
      priced.add(next);
      if (!at || q.at > at) at = q.at;
      return next;
    }),
  }));
  return { accounts: out, priced, at };
}

/** Value-weighted yearly fund fee in kr and the average percent over funds with a known fee. */
export function yearlyFundFee(holdings: Holding[]): { kr: number; avgPct: number } | null {
  let kr = 0;
  let base = 0;
  for (const h of holdings) {
    if (h.kind !== 'fund' || h.feePct === undefined || !(h.value > 0)) continue;
    kr += h.value * h.feePct / 100;
    base += h.value;
  }
  return base > 0 ? { kr, avgPct: (kr / base) * 100 } : null;
}

/** Value per kind, largest first, with the share of the total (0–1). */
export function allocationByKind(holdings: Holding[]): { kind: HoldingKind; value: number; share: number }[] {
  const by = new Map<HoldingKind, number>();
  for (const h of holdings) by.set(h.kind, (by.get(h.kind) ?? 0) + Math.max(0, finiteOr(h.value, 0)));
  const total = [...by.values()].reduce((s, v) => s + v, 0);
  return [...by.entries()]
    .filter(([, v]) => v > 0)
    .map(([kind, value]) => ({ kind, value, share: total > 0 ? value / total : 0 }))
    .sort((a, b) => b.value - a.value);
}

/** `value` as a share (0–1) of `total`; 0 when the total is not positive. */
export const shareOfTotal = (value: number, total: number): number =>
  total > 0 && Number.isFinite(value) ? value / total : 0;

/** The largest stock and its share (0–1) of the whole list's value, or null with no stock. */
export function largestStock(holdings: Holding[]): { name: string; share: number } | null {
  const total = holdings.reduce((s, h) => s + Math.max(0, finiteOr(h.value, 0)), 0);
  let top: Holding | null = null;
  for (const h of holdings) if (h.kind === 'stock' && (!top || finiteOr(h.value, 0) > finiteOr(top.value, 0))) top = h;
  return top && total > 0 ? { name: top.name, share: shareOfTotal(Math.max(0, finiteOr(top.value, 0)), total) } : null;
}

/** Shares of a list of labelled values, largest first. Non-positive values are dropped. */
export function shareOf<T extends { value: number }>(items: T[]): (T & { share: number })[] {
  const kept = items.filter(i => Number.isFinite(i.value) && i.value > 0);
  const total = kept.reduce((s, i) => s + i.value, 0);
  return kept
    .map(i => ({ ...i, share: total > 0 ? i.value / total : 0 }))
    .sort((a, b) => b.value - a.value);
}

/** The change in portfolio value between the last two imports, or null with fewer than two. */
export function changeSinceLastImport(history: HoldingsHistoryPoint[]): { delta: number; from: string; to: string } | null {
  if (history.length < 2) return null;
  const a = history[history.length - 2];
  const b = history[history.length - 1];
  return { delta: b.value - a.value, from: a.date, to: b.date };
}

/**
 * Short account label. A pension account (or one of unknown type) shows its
 * own name, since Nordnet types every one "Pensjonskapitalbevis" and the name
 * tells them apart (PKB, EPK Aktiv). Other accounts show the type, since their
 * default name is the owner's. Else the fallback ("Konto {id}") with the last four digits.
 */
export function accountLabel(a: Pick<HoldingsAccount, 'id' | 'type' | 'name'>, fallback: string): string {
  const preferName = a.type === '' || a.type.toLowerCase().includes('pensjon');
  return (preferName ? a.name || a.type : a.type || a.name) || fallback.replace('{id}', a.id.length > 4 ? `…${a.id.slice(-4)}` : a.id);
}

/**
 * Value minus net deposits (floored at 0) over the portfolio accounts, when the
 * provider sent the deposits for every one that holds something. Null otherwise.
 */
export function returnSinceStart(accounts: HoldingsAccount[]): number | null {
  const held = accounts.filter(a => a.target === 'portfolio' && !isEmptyAccount(a));
  if (held.length === 0 || held.some(a => a.netDeposits === undefined)) return null;
  return held.reduce((s, a) => s + sumHoldings(a.holdings).value - Math.max(0, a.netDeposits ?? 0), 0);
}

/** Unrealized return in percent of what was paid, cash left out. Null when nothing was paid. */
export function returnPct(holdings: Holding[]): number | null {
  const invested = holdings.filter(h => h.kind !== 'cash');
  const { cost, gain } = sumHoldings(invested);
  return cost > 0 ? (gain / cost) * 100 : null;
}

/**
 * The holdings state with an import's transaction summaries stored. A later
 * summary for an account is merged into the stored one row by row (see
 * mergeAccountFlows): rows both have count once, rows only one has stay, and a
 * row cancelled in either is removed. Other accounts keep theirs.
 * Nothing else changes, so a transactions-only import leaves the holdings and
 * figures as they were.
 */
export function nextHoldingsFlows(prev: HoldingsState, imp: Pick<HoldingsImport, 'transactions'>, date?: string): HoldingsState {
  if (!imp.transactions || imp.transactions.length === 0) return prev;
  // fromEntries keeps an id like "__proto__" as plain data.
  const byId = new Map(Object.entries(prev.flows ?? {}));
  for (const tx of imp.transactions) {
    const flows = date ? { ...tx.flows, asOf: date, fileFrom: tx.flows.from } : tx.flows;
    const stored = byId.get(tx.id);
    byId.set(tx.id, stored ? mergeAccountFlows(stored, flows) : flows);
  }
  return { ...prev, flows: Object.fromEntries(byId) };
}

/**
 * The full step for a confirmed import: holdings (when the import has accounts)
 * and then the transaction summaries. Stored flows survive a holdings-only import.
 */
export function nextHoldingsAfterImport(prev: HoldingsState, imp: HoldingsImport, date: string): HoldingsState {
  const base = imp.accounts.length > 0 ? nextHoldingsState(prev, imp, date) : prev;
  return nextHoldingsFlows(base, imp, date);
}
