// A reload the app starts itself (after login or logout, a restore point, an
// app update, a crash) first saves what is pending and waits for it, so the
// reload neither drops an edit nor asks "Leave site?" for one that would have
// landed. If a save fails, the usual unsaved-changes prompt still shows.
// FinanceProvider registers its save queue here; without it there is nothing to wait for.
let settle: () => Promise<void> = () => Promise.resolve();

/** Called by FinanceProvider. Returns the unregister function. */
export function registerSaveSettle(fn: () => Promise<void>): () => void {
  settle = fn;
  return () => { if (settle === fn) settle = () => Promise.resolve(); };
}

export function settleSaves(): Promise<void> {
  return settle();
}

// The desktop app calls this before it closes the window and stops the server
// (desktop/closeGuard.js), so a save on its way out is not cut off.
declare global {
  interface Window { headroomSettleSaves?: () => Promise<void> }
}
if (typeof window !== 'undefined') window.headroomSettleSaves = () => settle();

// A restore or undo replaces the data on the server and then reloads. From the
// moment it starts, a save of this tab the server refuses (409) must take the
// server copy, not merge this tab's edits back on top of the restored data.
// Cleared again when the restore fails; a successful one reloads the page.
let serverReplacing = false;
export function setServerReplacing(on: boolean): void { serverReplacing = on; }
export function isServerReplacing(): boolean { return serverReplacing; }

export async function reloadApp(): Promise<void> {
  await settle();
  window.location.reload();
}
