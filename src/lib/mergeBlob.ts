// Three-way merge of the saved data blob, for a save the server refused (409)
// because another client wrote first. `base` is the server copy this tab last
// saw, `mine` the tab's copy now, `server` the newer server copy. Per value:
// unchanged here → take the server's; unchanged on the server → take mine; both
// changed to the same value → that value; both changed differently → the
// server's value wins and the top-level key is reported as a conflict.
// Plain objects merge per key. Lists of records with a unique `id` merge per
// record, and inside a record per field. The persisted lists that are sets
// (SET_KEYS) merge as sets. Any other value is one whole value.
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
    const v = mergeValue(base.get(id) ?? ABSENT, mine.get(id) ?? ABSENT, server.get(id) ?? ABSENT, conflict);
    if (v !== ABSENT) out.push(v);
  };
  // Server order, then the records only this tab has, in its order.
  for (const id of server.keys()) merge(id);
  for (const id of mine.keys()) if (!server.has(id)) merge(id);
  return out;
}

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
 * Merge `mine` and `server` against their common `base`. `conflicts` lists the
 * top-level keys where both sides changed a value differently (the server's
 * value was kept), once each. The inputs are not changed.
 */
export function mergeBlob<T extends object>(base: T, mine: T, server: T): { merged: T; conflicts: (keyof T & string)[] } {
  const b = base as Record<string, unknown>;
  const m = mine as Record<string, unknown>;
  const s = server as Record<string, unknown>;
  const conflicts: (keyof T & string)[] = [];
  const merged: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(s), ...Object.keys(m)])) {
    const [vb, vm, vs] = [read(b, key), read(m, key), read(s, key)];
    const set = SET_KEYS.includes(key) && !same(vm, vb) && !same(vs, vb) ? mergeSet(vb, vm, vs) : null;
    const v = set ?? mergeValue(vb, vm, vs, () => {
      if (!conflicts.includes(key as keyof T & string)) conflicts.push(key as keyof T & string);
    });
    if (v !== ABSENT) merged[key] = v;
  }
  return { merged: merged as T, conflicts };
}
