export type Provenance = 'default' | 'custom' | 'estimate';

/**
 * The fields the user has set or confirmed, by path ('savingsTargetPercent',
 * 'pension.otpGrowthRate', 'fixedExpenses.<id>.amount',
 * 'assets.savingsAccounts.<id>.balance'), each with the 'yyyy-MM' month it was
 * last set or confirmed. Persisted. A path stays in the set when the user sets
 * it to a value equal to its default; "restore defaults" takes it out.
 */
export type Touched = Record<string, string>;

/**
 * Whether a value is a default or the user's own. A touched path is the user's
 * even when its value equals the default. A value that differs from its default
 * is the user's too, touched or not: data saved before the touched set existed,
 * and edits made outside the app (the MCP), carry no entry, and they must read
 * as they did before.
 */
export function provenanceOf(value: number, defaultValue: number, touched = false): Provenance {
  return touched || value !== defaultValue ? 'custom' : 'default';
}

/** `prev` with each path stamped `month`; `prev` itself when nothing changes. */
export function touchPaths(prev: Touched, paths: readonly string[], month: string): Touched {
  if (paths.every(p => prev[p] === month)) return prev;
  const next = { ...prev };
  for (const p of paths) next[p] = month;
  return next;
}

/** `prev` without the paths; `prev` itself when none of them is in it. */
export function untouchPaths(prev: Touched, paths: readonly string[]): Touched {
  if (!paths.some(p => p in prev)) return prev;
  const next = { ...prev };
  for (const p of paths) delete next[p];
  return next;
}

/**
 * `prev` without the paths of list items that no longer exist. `lists` maps a
 * list's path prefix ('debts') to the ids it holds now; a path
 * '<prefix>.<id>.<field>' whose id is gone is dropped. `prev` itself when
 * nothing is dropped.
 */
export function pruneTouched(prev: Touched, lists: Record<string, readonly string[]>): Touched {
  const live = Object.entries(lists).map(([prefix, ids]) => [`${prefix}.`, new Set(ids)] as const);
  const gone = Object.keys(prev).filter(path => live.some(([prefix, ids]) => {
    if (!path.startsWith(prefix)) return false;
    const id = path.slice(prefix.length).split('.')[0];
    return !ids.has(id);
  }));
  return untouchPaths(prev, gone);
}

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A stored touched set with only string paths mapped to 'yyyy-MM' months kept. */
export function sanitizeTouched(v: unknown): Touched | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const out: Touched = {};
  for (const [path, month] of Object.entries(v)) {
    if (path && typeof month === 'string' && MONTH_KEY.test(month)) out[path] = month;
  }
  return out;
}
