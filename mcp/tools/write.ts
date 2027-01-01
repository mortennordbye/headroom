// How every write tool writes: a rev-guarded read-modify-write via
// applyMutation (409-retry) of a pure builder in mcp/mutations.ts, returning a
// before/after diff. The whole rest of the blob is preserved; the server's
// isValidFinancePayload / preserveUserFields / reconcile guards still run. The
// data-safety invariants are tested against mutations.ts.

import type { ExportPayload } from '../../src/context/FinanceContext';
import { applyMutation, RevConflictError } from '../client';
import { assertSettingsSettled, assertWaitingLoansKept } from '../monthlyWork';
import { osloMonthKey } from '../../src/lib/date';
import { jsonResult, errorResult, type FieldChange } from '../util';

/** Run the builder, and refuse what it made when it changes a loan whose catch-up question waits. */
function guarded<R>(blob: ExportPayload, build: (blob: ExportPayload) => R): R {
  const before = structuredClone(blob);
  const out = build(blob);
  assertWaitingLoansKept(before, blob, osloMonthKey());
  return out;
}

/** `warn` reads the data after the write and the changes: something the user must still do, or should know. */
export async function run(build: (blob: ExportPayload) => FieldChange[], warn?: (blob: ExportPayload, changes: FieldChange[]) => string | undefined) {
  try {
    let changes: FieldChange[] = [];
    let warning: string | undefined;
    const { rev, unchanged } = await applyMutation(
      (blob) => {
        changes = guarded(blob, build);
        warning = warn?.(blob, changes);
        return blob;
      },
      // The changed fields without row ids (debts[<uuid>].balance → debts.balance):
      // the history label is for people scanning the list, and ids are noise there.
      () => [...new Set(changes.map((c) => c.field.replace(/\[[^\]]*\]/g, '')))].join(', '),
    );
    if (unchanged) return jsonResult({ ok: true, rev, unchanged: true, note: 'already set; nothing was saved', ...(warning ? { warning } : {}) });
    return jsonResult({ ok: true, rev, changed: changes, ...(warning ? { warning } : {}), undo: `undo action undo with rev ${rev}` });
  } catch (e) {
    if (e instanceof RevConflictError) {
      return errorResult('the data changed on the server during the write; nothing was saved, try again');
    }
    return errorResult(String((e as Error).message));
  }
}

/**
 * Like run(), for a write that reports more than the diff (the monthly work, a
 * plan button). One rev-checked write, so undo action undo reverts all of it. The
 * result lists the changed top-level fields and the builder's own report
 * instead of every before/after value (a categorized month of bank rows would
 * be thousands of lines). `postsLoans`: the monthly work and the answers to its
 * questions, which may change a loan whose question waits.
 */
export async function runReport<R extends object>(
  build: (blob: ExportPayload) => { changes: FieldChange[]; report: R },
  { postsLoans = false }: { postsLoans?: boolean } = {},
) {
  try {
    let out: { changes: FieldChange[]; report: R } = { changes: [], report: {} as R };
    const fields = () => [...new Set(out.changes.map((c) => c.field.replace(/\[[^\]]*\]/g, '').split('.')[0]))];
    const { rev, unchanged } = await applyMutation(
      (blob) => {
        out = postsLoans ? build(blob) : guarded(blob, build);
        return blob;
      },
      () => fields().join(', '),
    );
    if (unchanged) return jsonResult({ ok: true, rev, unchanged: true, ...out.report });
    return jsonResult({ ok: true, rev, changedFields: fields(), ...out.report, undo: `undo action undo with rev ${rev}` });
  } catch (e) {
    if (e instanceof RevConflictError) {
      return errorResult('the data changed on the server during the write; nothing was saved, try again');
    }
    return errorResult(String((e as Error).message));
  }
}

/**
 * Wrap a settings builder: refuse it (nothing saved) when it changes a setting
 * that decides what posts this month while a posting or catch-up waits.
 */
export const settled = (build: (blob: ExportPayload) => FieldChange[]) => (blob: ExportPayload): FieldChange[] => {
  const before = structuredClone(blob);
  const changes = build(blob);
  assertSettingsSettled(before, changes, osloMonthKey());
  return changes;
};
