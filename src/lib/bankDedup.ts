import type { DailyTransaction, DeletedBankTombstone } from '../context/FinanceContext';
import type { TransactionSegment } from './segments';
import { normalizeAccountNumber } from './transfers';

// Remove duplicate bank rows created when the Enable-Banking id format changed.
// A transaction has historically been keyed two ways:
//   eb-<ref>            (legacy — the original single connection, no prefix)
//   eb-<conn8>-<ref>    (current — connection-prefixed for multi-bank support)
// When a connection went from bare to prefixed (e.g. a re-link minted a new
// connection id), every row re-imported under the new id and duplicated the bare
// legacy one. We drop the *bare* row when a prefixed row with the same
// entry_reference exists — but never merge two different prefixed connections,
// since separate banks may reuse an entry_reference (the prefix is what keeps
// those distinct). Manual (non-eb) rows are untouched.
// The two rows must also agree on amount and direction: another bank can
// reuse the reference for a payment of its own.
//
// TWIN: `dropStaleBareTwins` in server/bank.js (CJS) is a byte-equivalent copy of
// this logic, including the regexes below. The server can't import from src/,
// so the two are hand-maintained and MUST stay identical — change both or neither.
//
// A legacy bare ref can itself start with 8 hex chars + '-', so the id text alone
// can't tell `eb-<conn8>-<ref>` from `eb-<ref>`. The 8-hex segment counts as a
// connection prefix only when a known connection has it: one named in
// `connectionPrefixes` (the server passes its live and removed connections'
// idPrefix values), or one seen in a row's account key (`<conn8>:<uid>`, stamped
// on every row a prefixed connection imports). Otherwise the id is bare.
const PREFIXED = /^eb-([0-9a-f]{8})-(.+)$/i;
const BARE = /^eb-(.+)$/i;
const CONNECTION_PREFIX = /^eb-([0-9a-f]{8})-$/i;
const ACCOUNT_CONNECTION = /^([0-9a-f]{8}):/i;

function knownPrefixes(txs: DailyTransaction[], connectionPrefixes: string[]): Set<string> {
  const known = new Set<string>();
  for (const p of connectionPrefixes) {
    const m = typeof p === 'string' ? CONNECTION_PREFIX.exec(p) : null;
    if (m) known.add(m[1].toLowerCase());
  }
  for (const t of txs) {
    const m = typeof t.account === 'string' ? ACCOUNT_CONNECTION.exec(t.account) : null;
    if (m) known.add(m[1].toLowerCase());
  }
  return known;
}

function prefixedRef(id: string, known: Set<string>): string | null {
  const m = typeof id === 'string' ? PREFIXED.exec(id) : null;
  return m && known.has(m[1].toLowerCase()) ? m[2] : null;
}

function bareRef(id: string, known: Set<string>): string | null {
  const m = typeof id === 'string' ? BARE.exec(id) : null;
  return m && prefixedRef(id, known) == null ? m[1] : null;
}

// A dropped twin's segment, its refunded mark when it is an outlay, its outlay
// opt-out (the user set it back from outlay), and which pending row it replaced.
interface SegmentMark {
  segment?: TransactionSegment;
  outlayRefund?: DailyTransaction['outlayRefund'];
  outlayOptOut?: true;
  replacedPending?: string;
}

// The survivor keeps a segment of its own; it takes the dropped twin's segment
// when it has none, and the twin's refunded mark when both are open outlays.
// The twin's opt-out wins over an open outlay a rule set on the survivor.
// TWIN: `withSegmentMark` in server/bank.js.
function withSegmentMark(row: DailyTransaction, mark: SegmentMark): DailyTransaction {
  let out = row;
  if (mark.outlayOptOut && !out.outlayOptOut) {
    if (out.segment === 'outlay' && !out.outlayRefund) {
      const { segment: _s, ...rest } = out;
      out = rest;
    }
    out = { ...out, outlayOptOut: true };
  }
  if (mark.segment && !out.segment) out = { ...out, segment: mark.segment };
  if (mark.outlayRefund && !out.outlayRefund && out.segment === 'outlay' && mark.segment === 'outlay') {
    out = { ...out, outlayRefund: mark.outlayRefund };
  }
  if (mark.replacedPending !== undefined && !out.replacedPending) out = { ...out, replacedPending: mark.replacedPending };
  return out;
}

// The amount as the bank sent it. The kroner amount of a row in another currency
// depends on the rate it got, so rows are always matched on this one.
// TWIN: `bankAmount` and `sameMoney` in server/bank.js, keep them equal.
function bankAmount(t: DailyTransaction): number {
  return t.originalCurrency ? t.originalAmount as number : t.amount;
}

// Whether `next` can be a later version of the row `prev`. A `prev` with no
// currency can be in kroner, or from before the currency was stored.
function sameMoney(prev: DailyTransaction, next: DailyTransaction): boolean {
  return Math.abs(bankAmount(prev) - bankAmount(next)) < 0.005
    && (!prev.originalCurrency || prev.originalCurrency === next.originalCurrency);
}

// An id can end in the digits of its account (separateAccountIds in server/bank.js).
const twinKey = (ref: string, t: DailyTransaction) =>
  JSON.stringify([ref.replace(/--\d{10}$/, ''), t.kind || 'expense', Math.round(bankAmount(t) * 100)]);

// Idempotent: with no legacy twins it returns the list unchanged.
export function dedupeBankTransactions(txs: DailyTransaction[], connectionPrefixes: string[] = []): DailyTransaction[] {
  const known = knownPrefixes(txs, connectionPrefixes);
  const prefixed = new Map<string, DailyTransaction[]>();
  for (const t of txs) {
    const ref = prefixedRef(t.id, known);
    if (ref != null) prefixed.set(twinKey(ref, t), [...(prefixed.get(twinKey(ref, t)) || []), t]);
  }
  // A manual category or segment on a dropped bare twin is rescued onto its prefixed
  // survivor so cleanup never loses a hand-set category.
  const taken = new Set<string>();
  const rescue = new Map<string, Pick<DailyTransaction, 'category' | 'categorySource'>>();
  const segmentRescue = new Map<string, SegmentMark>();
  const out: DailyTransaction[] = [];
  for (const t of txs) {
    const ref = bareRef(t.id, known);
    const n = normalizeAccountNumber(t.accountNumber);
    const numberOf = (p: DailyTransaction) => normalizeAccountNumber(p.accountNumber);
    // The prefixed row with its account number, else one where a number is
    // missing. One that has replaced no bare row yet comes first, for the marks.
    const fits = ref == null ? [] : (prefixed.get(twinKey(ref, t)) || []).filter((p) => !n || !numberOf(p) || numberOf(p) === n);
    const open = fits.filter((p) => !taken.has(p.id));
    const twin = open.find((p) => n && numberOf(p) === n) || open[0] || fits[0];
    if (twin) {
      taken.add(twin.id);
      if (t.categorySource === 'manual' && t.category != null) {
        rescue.set(twin.id, { category: t.category, categorySource: t.categorySource });
      }
      if (t.segment || t.outlayOptOut || t.replacedPending !== undefined) segmentRescue.set(twin.id, { segment: t.segment, outlayRefund: t.outlayRefund, outlayOptOut: t.outlayOptOut, replacedPending: t.replacedPending });
      continue; // stale legacy twin — its prefixed row survives
    }
    out.push(t);
  }
  if (rescue.size === 0 && segmentRescue.size === 0) return out;
  return out.map((t) => {
    const resc = rescue.get(t.id);
    const seg = segmentRescue.get(t.id);
    let row = resc && t.categorySource !== 'manual' ? { ...t, ...resc } : t;
    if (seg) row = withSegmentMark(row, seg);
    return row;
  });
}

// TWIN: `evictSupersededPending` in server/bank.js (CJS) is a byte-equivalent
// copy — change both or neither. Drops a provisional (pending) row once its
// BOOKED twin arrives, so the two ids for the same transaction don't double-count.
// Match is conservative (same account, |amount|, direction, within a few days);
// a manual category or segment on the dropped pending row is rescued onto the survivor.
//
// One booked row replaces one pending row, and says which in `replacedPending`, so
// a later equal payment (the same bus ticket the next day) stays visible:
//   1. a pending row a booked row already replaced, sent again, goes again;
//   2. a booked row with no `replacedPending` takes one: with the same text if
//      there is one, the oldest first. The empty string means that it was stored
//      with no pending row to replace; rows from before the field have none;
//   3. a pending row whose equal booked rows are all taken is kept for as long as
//      its own booking can still come, then dropped. It never booked, or it was a
//      second copy, and must not count for ever. Its marks go nowhere.
const PENDING_SUPERSEDE_DAYS = 6;

// Whether `b` can be the booking of `p`, the amount aside.
function canBook(p: DailyTransaction, b: DailyTransaction): boolean {
  return (b.account || '') === (p.account || '')
    && (b.kind || 'expense') === (p.kind || 'expense')
    && Math.abs((Date.parse(b.date) - Date.parse(p.date)) / 864e5) <= PENDING_SUPERSEDE_DAYS;
}

export function evictSupersededPending(txs: DailyTransaction[], now = Date.now()): DailyTransaction[] {
  const pendings = txs.filter((t) => t.pending);
  if (pendings.length === 0) return txs;
  const booked = txs.filter((t) => !t.pending);
  const byDate = (x: DailyTransaction, y: DailyTransaction) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0);
  const sameText = (p: DailyTransaction, b: DailyTransaction) => p.description === b.description || (!!p.merchant && p.merchant === b.merchant);
  const taken = new Set<string>(booked.filter((b) => b.replacedPending !== undefined).map((b) => b.id));
  const dropped = new Set<string>();
  const rescue = new Map<string, Pick<DailyTransaction, 'category' | 'categorySource'>>();
  const segmentRescue = new Map<string, SegmentMark>();
  const replace = (p: DailyTransaction, b: DailyTransaction) => {
    taken.add(b.id);
    dropped.add(p.id);
    if (p.categorySource === 'manual' && p.category != null) rescue.set(b.id, { category: p.category, categorySource: p.categorySource });
    segmentRescue.set(b.id, { segment: p.segment, outlayRefund: p.outlayRefund, outlayOptOut: p.outlayOptOut, replacedPending: p.id });
  };
  const waiting: [DailyTransaction, DailyTransaction[]][] = [];
  for (const p of [...pendings].sort(byDate)) {
    const near = booked.filter((b) => canBook(p, b));
    const equal = near.filter((b) => sameMoney(p, b)).sort(byDate);
    // A booking in another currency has another amount: there the id is enough.
    const again = near.find((b) => b.replacedPending === p.id
      && (sameMoney(p, b) || (p.originalCurrency || 'NOK') !== (b.originalCurrency || 'NOK')));
    if (again) replace(p, again);
    else if (equal.length) waiting.push([p, equal]);
  }
  for (const fits of [sameText, () => true]) {
    for (const [p, equal] of waiting) {
      if (dropped.has(p.id)) continue;
      const free = equal.filter((b) => !taken.has(b.id) && fits(p, b));
      const match = free.find((b) => b.date >= p.date) || free[free.length - 1];
      if (match) replace(p, match);
    }
  }
  // Its booking can be dated the last day of the window and come with a sync the day after.
  for (const [p] of waiting) if ((now - Date.parse(p.date)) / 864e5 >= PENDING_SUPERSEDE_DAYS + 2) dropped.add(p.id);
  if (dropped.size === 0) return txs;
  return txs
    .filter((t) => !dropped.has(t.id))
    .map((t) => {
      const r = rescue.get(t.id);
      const s = segmentRescue.get(t.id);
      let row = r && t.categorySource !== 'manual' ? { ...t, ...r } : t;
      if (s) row = withSegmentMark(row, s);
      return row;
    });
}

// TWIN: `dropMixedFormatTwins` in server/bank.js (CJS) is a byte-equivalent
// copy, including the regexes below — change both or neither. A bank can send
// one booked transaction under a numeric ref (short text) on one sync and under
// a tagged `enc!!` ref (full text, other party's account) on the next. Rows of a
// connection-prefixed id are grouped by account, date, direction and amount in
// øre; a group of exactly one numeric-ref row and one tagged-ref row with
// different texts, where the numeric row has no counterparty account other than
// the tagged row's, keeps only the tagged row. The tagged row's text can also
// name the day it was paid ("Betalt: 04.03.26"), one to five days before it
// booked, with the numeric row of the same payment on that day: when each is
// the only row of its group and no other tagged row names that day, they are
// a pair too. A group with as many numeric as tagged rows (several payments of
// one amount on one day) drops its numeric rows as well, unless one of them has
// an account or a mark set by hand. Any other group is left alone (a same-text pair is the re-link
// case, see dropRelinkFormatTwins). A manual category or segment on the
// dropped row is rescued.
export function dropMixedFormatTwins(txs: DailyTransaction[]): DailyTransaction[] {
  const ACCOUNT_CONNECTION = /^([0-9a-f]{8}):/i;
  const NUMERIC_REF = /^[\d-]+$/;
  const TAGGED_REF = /^[A-Za-z]+!!/;
  const PAID_ON = /Betalt: (\d\d)\.(\d\d)\.(\d\d)\b/;
  const MAX_PAID_LAG_DAYS = 5;
  const keyOf = (t: DailyTransaction, date: string) => JSON.stringify([t.account, date, t.kind || 'expense', Math.round(bankAmount(t) * 100)]);
  const groups = new Map<string, { t: DailyTransaction; numeric: boolean; tagged: boolean }[]>();
  for (const t of txs) {
    if (t.pending || typeof t.id !== 'string' || !Number.isFinite(t.amount)) continue;
    const m = typeof t.account === 'string' ? ACCOUNT_CONNECTION.exec(t.account) : null;
    const head = m ? `eb-${m[1]}-`.toLowerCase() : null;
    if (!head || t.id.slice(0, head.length).toLowerCase() !== head) continue;
    const ref = t.id.slice(head.length);
    const key = keyOf(t, t.date);
    const group = groups.get(key) || [];
    group.push({ t, numeric: NUMERIC_REF.test(ref), tagged: TAGGED_REF.test(ref) });
    groups.set(key, group);
  }
  const pairs: [DailyTransaction, DailyTransaction][] = [];
  // A numeric row alone on the day a lone tagged row says it was paid: the
  // tagged rows that name it, so a day two of them name is left alone.
  const paidOnClaims = new Map<DailyTransaction, DailyTransaction[]>();
  for (const group of groups.values()) {
    if (group.length === 2) {
      const n = group.find((g) => g.numeric);
      const e = group.find((g) => g.tagged);
      if (n && e) pairs.push([n.t, e.t]);
      continue;
    }
    // Several payments of one amount on one day: as many numeric rows as tagged
    // ones, and no other row. Which belongs to which is not known, so a numeric
    // row with an account or a mark set by hand leaves the group alone.
    const ns = group.filter((g) => g.numeric).map((g) => g.t);
    const es = group.filter((g) => g.tagged).map((g) => g.t);
    if (ns.length > 1 && ns.length === es.length && ns.length + es.length === group.length
      && ns.every((n) => !n.counterpartyAccountNumber && n.categorySource !== 'manual' && !n.segment && !n.outlayOptOut
        && !es.some((e) => e.description === n.description))) {
      ns.forEach((n, i) => pairs.push([n, es[i]]));
      continue;
    }
    if (group.length !== 1 || !group[0].tagged) continue;
    const e = group[0].t;
    const p = PAID_ON.exec(e.description || '');
    if (!p) continue;
    const paid = `20${p[3]}-${p[2]}-${p[1]}`;
    const lag = (Date.parse(e.date) - Date.parse(paid)) / 864e5;
    if (!(lag >= 1 && lag <= MAX_PAID_LAG_DAYS)) continue;
    const other = groups.get(keyOf(e, paid));
    if (!other || other.length !== 1 || !other[0].numeric) continue;
    paidOnClaims.set(other[0].t, [...(paidOnClaims.get(other[0].t) || []), e]);
  }
  for (const [n, claims] of paidOnClaims) if (claims.length === 1) pairs.push([n, claims[0]]);
  const dropped = new Set<string>();
  const rescue = new Map<string, Pick<DailyTransaction, 'category' | 'categorySource'>>();
  const segmentRescue = new Map<string, SegmentMark>();
  for (const [n, e] of pairs) {
    if (n.description === e.description || !sameMoney(n, e)) continue;
    const a = n.counterpartyAccountNumber;
    if (a && a !== e.counterpartyAccountNumber) continue;
    dropped.add(n.id);
    if (n.categorySource === 'manual' && n.category != null) rescue.set(e.id, { category: n.category, categorySource: n.categorySource });
    if (n.segment || n.outlayOptOut || n.replacedPending !== undefined) segmentRescue.set(e.id, { segment: n.segment, outlayRefund: n.outlayRefund, outlayOptOut: n.outlayOptOut, replacedPending: n.replacedPending });
  }
  if (dropped.size === 0) return txs;
  return txs
    .filter((t) => !dropped.has(t.id))
    .map((t) => {
      const r = rescue.get(t.id);
      const s = segmentRescue.get(t.id);
      let row = r && t.categorySource !== 'manual' ? { ...t, ...r } : t;
      if (s) row = withSegmentMark(row, s);
      return row;
    });
}

// Remember what a deleted bank (eb-) row looked like, next to its id in
// `deletedBankIds`. After a re-link the bank may resend that row under a new
// reference format, which the id alone can't catch; the server matches these
// fingerprints the way it matches stored rows (`dropRelinkFormatTwins` in
// server/bank.js). Returns `prev` unchanged when nothing new was removed.
export function addDeletedBankTombstones(prev: DeletedBankTombstone[], removed: DailyTransaction[]): DeletedBankTombstone[] {
  const have = new Set(prev.map((t) => t.id));
  const added: DeletedBankTombstone[] = [];
  for (const t of removed) {
    if (typeof t.id !== 'string' || !t.id.startsWith('eb-') || have.has(t.id)) continue;
    have.add(t.id);
    added.push({
      id: t.id, date: t.date, amount: t.amount, account: t.account, description: t.description, kind: t.kind,
      ...(t.accountNumber ? { accountNumber: t.accountNumber } : {}),
      ...(t.pending ? { pending: true } : {}),
      ...(t.originalCurrency ? { originalAmount: t.originalAmount, originalCurrency: t.originalCurrency } : {}),
    });
  }
  return added.length ? [...prev, ...added] : prev;
}

// A deleted bank row that is back in the ledger (the delete was undone) is no
// longer deleted: drop its id from `deletedBankIds` and its tombstone, or the
// next sync filters the restored row out again. Works on either list; returns
// `list` unchanged when nothing was restored.
export function forgetRestoredBankRows<T extends string | { id: string }>(list: T[], present: Set<string>): T[] {
  const next = list.filter((x) => !present.has(typeof x === 'string' ? x : x.id));
  return next.length === list.length ? list : next;
}
