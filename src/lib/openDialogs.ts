// How many dialogs are open (every ModalShell counts itself, except the catch-up
// question), so work that would change figures under an open dialog can wait until
// the last one closes.

let open = 0;
const listeners = new Set<() => void>();

export const isDialogOpen = () => open > 0;

/** Count a dialog as open; returns the release to call when it closes. */
export function dialogOpened(): () => void {
  open++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    open--;
    // One dialog swapped for the next in the same commit is not a close.
    queueMicrotask(() => { if (open === 0) listeners.forEach(l => l()); });
  };
}

/** Calls back each time the last open dialog has closed; returns the unsubscribe. */
export function onDialogsClosed(callback: () => void): () => void {
  listeners.add(callback);
  return () => { listeners.delete(callback); };
}
