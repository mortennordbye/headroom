// Three-way merge of the saved data blob, for a save the server refused (409)
// because another client wrote first. `base` is the server copy this tab last
// saw, `mine` the tab's copy now, `server` the newer server copy. Per value:
// unchanged here → take the server's; unchanged on the server → take mine; both
// changed to the same value → that value; both changed differently → the
// server's value wins and the top-level key is reported as a conflict.
// Plain objects merge per key. Lists of records with a unique `id` merge per
// record; a record both sides changed is one whole value (its fields can depend
// on each other, like a category and its source). The persisted lists that are sets
// (SET_KEYS) merge as sets, the rule lists (MATCH_KEYS) per match. Any other
// value is one whole value. Keys that link to each other (LINKED_KEYS) are not
// merged when both sides changed the group: the server's group wins.
import { stableStringify } from './stableStringify';

/**
 * Persisted lists of ids or keys whose order means nothing: each side's adds
 * and removes apply. A tab's bank-row tombstone (deletedBankIds) must survive a
 * merge, or the next sync brings the deleted row back. The other persisted
 * lists of strings or numbers: none (the four below are all the top-level ones).
 */
export const SET_KEYS: readonly string[] = ['deletedBankIds', 'hiddenNavItems', 'dismissedLinkSuggestions', 'dismissedRecurringSuggestions'];

// A key or record that is not there (deleted, or never added).
const ABSENT = Symbol('absent');

const same = (a: unknown, b: unknown) => (a === ABSENT || b === ABSENT ? a === b : stableStringify(a) === stableStringify(b));

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const read = (obj: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined ? obj[key] : ABSENT;

type Id = string | number;
/** The records by id, or null when the list is not a list of records with unique ids. */
function byId(v: unknown): Map<Id, Record<string, unknown>> | null {
  if (!Array.isArray(v)) return null;
  const map = new Map<Id, Record<string, unknown>>();
  for (const item of v) {
    if (!isPlainObject(item)) return null;
    const id = item.id;
    if ((typeof id !== 'string' && typeof id !== 'number') || map.has(id)) return null;
    map.set(id, item);
  }
  return map;
}

function mergeObject(base: Record<string, unknown>, mine: Record<string, unknown>, server: Record<string, unknown>, conflict: () => void) {
  const out: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(server), ...Object.keys(mine)])) {
    const v = mergeValue(read(base, key), read(mine, key), read(server, key), conflict);
    if (v !== ABSENT) out[key] = v;
  }
  return out;
}

function mergeRecords(base: Map<Id, Record<string, unknown>>, mine: Map<Id, Record<string, unknown>>, server: Map<Id, Record<string, unknown>>, conflict: () => void) {
  const out: unknown[] = [];
  const merge = (id: Id) => {
    const [b, m, s] = [base.get(id) ?? ABSENT, mine.get(id) ?? ABSENT, server.get(id) ?? ABSENT];
    // Changed on both sides, differently: the server's record wins whole.
    let v: unknown = s;
    if (same(m, b)) v = s;
    else if (same(s, b)) v = m;
    else if (!same(m, s)) conflict();
    if (v !== ABSENT) out.push(v);
  };
  // Server order, then the records only this tab has, in its order.
  for (const id of server.keys()) merge(id);
  for (const id of mine.keys()) if (!server.has(id)) merge(id);
  return out;
}

/**
 * Rule lists that hold one rule per match: the add*Rule setters replace a rule
 * with the same match (trimmed, lower case) and give the new one a new id. So
 * they merge per match, not per id, and the result never has two rules for one match.
 */
export const MATCH_KEYS: readonly string[] = ['categoryRules', 'labelRules', 'transferRules', 'outlayRules'];

/** The rules by normalized match, or null when a rule has no match or two share one. */
function byMatch(v: unknown): Map<string, Record<string, unknown>> | null {
  if (!Array.isArray(v)) return null;
  const map = new Map<string, Record<string, unknown>>();
  for (const item of v) {
    if (!isPlainObject(item) || typeof item.match !== 'string') return null;
    const key = item.match.trim().toLowerCase();
    if (map.has(key)) return null;
    map.set(key, item);
  }
  return map;
}

/** Per match: the plain-value rule on each rule (id and the match's spelling left out), server order, then my new ones. */
function mergeByMatch(base: unknown, mine: unknown, server: unknown, conflict: () => void): unknown[] | null {
  const b = base === ABSENT ? new Map<string, Record<string, unknown>>() : byMatch(base);
  const m = byMatch(mine);
  const s = byMatch(server);
  if (!b || !m || !s) return null;
  const out: unknown[] = [];
  const merge = (key: string) => {
    const [rb, rm, rs] = [b.get(key) ?? ABSENT, m.get(key) ?? ABSENT, s.get(key) ?? ABSENT];
    const content = (r: unknown) => (r === ABSENT ? r : { ...(r as Record<string, unknown>), id: undefined, match: key });
    let v: unknown = rs;
    if (same(content(rm), content(rb))) v = rs;
    else if (same(content(rs), content(rb))) v = rm;
    else if (!same(content(rm), content(rs))) conflict();
    if (v !== ABSENT) out.push(v);
  };
  for (const key of s.keys()) merge(key);
  for (const key of m.keys()) if (!s.has(key)) merge(key);
  return out;
}

/**
 * Keys written together by one action, joined into groups (connected
 * components). Merged apart they could leave an orphan (a bonus row for a job
 * deleted here) or a posting stamped without its balances. When both sides
 * changed a group, the server's version of the whole group wins and my changed
 * keys in it are conflicts. The writers that join them (app and MCP):
 * - removeJob / deleteJob: jobs, salaries, bonuses, overtime, hoursSnapshots, billedHours, pension (otpJobId); addJob: jobs, salaries.
 * - automation posting (applyPostingBalances, stampPosted, MCP monthly work): assets, debts, homeowner, pension,
 *   fixedExpenses and savings (lastPostedMonth), balanceSnapshots, netWorthHistory.
 * - setSavingsMonthOverride: savings, savingsMonthOverrides, assets. createPlanTransfers / syncPlanAmounts: the plan
 *   (savingsAllocations) makes and sizes fixedExpenses and savings.
 * - fixed-expense edits and deletes: fixedExpenses, assets (departedPaydowns). updateAsset / updateTransition /
 *   updateCurrentMortgage: assets, homeowner, transition. changeHousingMode: homeowner, housingMode.
 *   setCoOwners: assets, balanceSnapshots. clearHistory / fillHistory: balanceSnapshots, netWorthHistory, netWorthHistoryDeductions.
 * - holdings import: holdings, assets, pension. updateProfile / setProfile: profile, pension.
 * - Skatteetaten import and setPayslip: payslips, monthlyIncomes, skatteetaten, taxCard.
 * - employer cost edits and their reset: employerCostConfig, billingConfig, employerSalaryOverride.
 * - companies and companyModel: links inside one value.
 * Not grouped: the bank rows with their tombstones (per row and as sets, kept
 * consistent after the merge), a rule with the rows it marks, account labels
 * with the rows they name, the refund marks setPayslip puts on rows, and
 * `touched` (one month stamp per path): each part stands on its own.
 */
export const LINKED_KEYS: readonly (readonly string[])[] = [
  [
    'jobs', 'salaries', 'bonuses', 'overtime', 'hoursSnapshots', 'billedHours', 'pension', 'profile', 'holdings',
    'assets', 'debts', 'homeowner', 'transition', 'housingMode', 'fixedExpenses',
    'savings', 'savingsAllocations', 'savingsMonthOverrides', 'balanceSnapshots', 'netWorthHistory', 'netWorthHistoryDeductions',
  ],
  ['payslips', 'monthlyIncomes', 'skatteetaten', 'taxCard'],
  ['employerCostConfig', 'billingConfig', 'employerSalaryOverride'],
  ['companies'],
  ['companyModel'],
];

type Item = string | number;
const isItemList = (v: unknown): v is Item[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number');

/** Three-way set merge: the server's items in its order, less those I removed, then the ones I added. */
function mergeSet(base: unknown, mine: unknown, server: unknown): Item[] | null {
  const [b, m, s] = [base, mine, server].map((v) => (v === ABSENT ? [] : v));
  if (!isItemList(b) || !isItemList(m) || !isItemList(s)) return null;
  const inBase = new Set(b);
  const inMine = new Set(m);
  return [...new Set([...s.filter((x) => !inBase.has(x) || inMine.has(x)), ...m.filter((x) => !inBase.has(x))])];
}

function mergeValue(base: unknown, mine: unknown, server: unknown, conflict: () => void): unknown {
  if (same(mine, base)) return server;
  if (same(server, base)) return mine;
  if (same(mine, server)) return server;
  // Both sides changed it, differently: merge inside when both are containers of
  // the same kind (a missing base counts as empty), else the server's value wins.
  if (isPlainObject(mine) && isPlainObject(server) && (base === ABSENT || isPlainObject(base))) {
    return mergeObject(base === ABSENT ? {} : base, mine, server, conflict);
  }
  const m = byId(mine);
  const s = byId(server);
  const b = base === ABSENT ? new Map<Id, Record<string, unknown>>() : byId(base);
  if (m && s && b) return mergeRecords(b, m, s, conflict);
  conflict();
  return server;
}

/**
 * Parts an effect in the app derives from other state and rewrites on almost
 * any edit: this month's balance snapshot (from the balances, the plan, the
 * budgets and the assumptions), this month's net worth (from assets and debts)
 * and the companies' summary on assets. The merge takes the server's value and
 * the app computes them again from the merged state, so they never count as a
 * change of a group. Past months are real history and still count.
 */
function derivedParts(month: string | undefined): [string, string][] {
  return [...(month ? [['balanceSnapshots', month], ['netWorthHistory', month]] as [string, string][] : []), ['assets', 'companies']];
}

/** `obj` with each derived part set to `from`'s value, or left out when `from` has none. */
function withDerived(obj: Record<string, unknown>, from: Record<string, unknown>, parts: [string, string][]) {
  let out = obj;
  for (const [key, sub] of parts) {
    const inner = obj[key];
    if (!isPlainObject(inner)) continue;
    const src = isPlainObject(from[key]) ? read(from[key], sub) : ABSENT;
    if (same(read(inner, sub), src)) continue;
    const next = { ...inner };
    if (src === ABSENT) delete next[sub];
    else next[sub] = src;
    out = { ...out, [key]: next };
  }
  return out;
}

/**
 * Merge `mine` and `server` against their common `base`. `month` is the
 * current month ('YYYY-MM'), whose derived records are left to the app. `conflicts` lists the
 * top-level keys where both sides changed a value differently (the server's
 * value was kept), once each. The inputs are not changed.
 */
export function mergeBlob<T extends object>(base: T, mine: T, server: T, month?: string): { merged: T; conflicts: (keyof T & string)[] } {
  const parts = derivedParts(month);
  const b = base as Record<string, unknown>;
  const s = server as Record<string, unknown>;
  // My derived parts give way to the server's: they are computed again after the merge.
  const m = withDerived(mine as Record<string, unknown>, s, parts);
  const conflicts: (keyof T & string)[] = [];
  const merged: Record<string, unknown> = {};
  const done = new Set<string>();
  // Whether a side changed a group is judged without the derived parts.
  const [bv, mv, sv] = [b, m, s].map((o) => withDerived(o, {}, parts));
  for (const group of LINKED_KEYS) {
    const changed = (side: Record<string, unknown>) => group.filter((k) => !same(read(side, k), read(bv, k)));
    const mineChanged = changed(mv);
    if (!mineChanged.length || !changed(sv).length) continue;
    for (const key of group) {
      done.add(key);
      const v = read(s, key);
      if (v !== ABSENT) merged[key] = v;
    }
    for (const key of mineChanged) if (!same(read(m, key), read(s, key))) conflicts.push(key as keyof T & string);
  }
  for (const key of new Set([...Object.keys(s), ...Object.keys(m)])) {
    if (done.has(key)) continue;
    const [vb, vm, vs] = [read(b, key), read(m, key), read(s, key)];
    const conflict = () => {
      if (!conflicts.includes(key as keyof T & string)) conflicts.push(key as keyof T & string);
    };
    const bothChanged = !same(vm, vb) && !same(vs, vb);
    const v = (bothChanged && SET_KEYS.includes(key) ? mergeSet(vb, vm, vs) : null)
      ?? (bothChanged && MATCH_KEYS.includes(key) ? mergeByMatch(vb, vm, vs, conflict) : null)
      ?? mergeValue(vb, vm, vs, conflict);
    if (v !== ABSENT) merged[key] = v;
  }
  dropKeptRowTombstones(merged, s);
  return { merged: merged as T, conflicts };
}

/**
 * A bank row deleted here and changed on the server is kept (the server wins),
 * so my tombstone for it must go too: a row and its tombstone together would
 * hide it or drop it at the next sync. Tombstones the server has stay.
 */
function dropKeptRowTombstones(merged: Record<string, unknown>, server: Record<string, unknown>) {
  const rows = byId(merged.dailyTransactions);
  if (!rows) return;
  const serverIds = new Set(Array.isArray(server.deletedBankIds) ? server.deletedBankIds : []);
  const serverTombs = byId(server.deletedBankTombstones) ?? new Map();
  const mineOnly = (id: unknown) => rows.has(id as Id) && !serverIds.has(id) && !serverTombs.has(id);
  if (Array.isArray(merged.deletedBankIds) && merged.deletedBankIds.some(mineOnly)) {
    merged.deletedBankIds = merged.deletedBankIds.filter((id) => !mineOnly(id));
  }
  if (Array.isArray(merged.deletedBankTombstones) && merged.deletedBankTombstones.some((t) => mineOnly((t as { id?: unknown })?.id))) {
    merged.deletedBankTombstones = merged.deletedBankTombstones.filter((t) => !mineOnly((t as { id?: unknown })?.id));
  }
}
