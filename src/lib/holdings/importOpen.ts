import { HOLDINGS_IMPORT_HASH } from './nordnetLink';

// Whether a holdings import is on the screen, so the gain question does not
// cover it: the bookmark opens the import in a new tab, where the question waits too.

let open = 0;
// A tab the bookmark opened: the import comes as soon as its page has loaded.
let coming = typeof window !== 'undefined' && window.location.hash.startsWith(`#${HOLDINGS_IMPORT_HASH}`);
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());

export const isHoldingsImportOpen = () => coming || open > 0;

/** Count an import as open; returns the release to call when it closes. */
export function holdingsImportOpened(): () => void {
  open++;
  coming = false;
  notify();
  return () => { open--; notify(); };
}

export function onHoldingsImportChange(callback: () => void): () => void {
  listeners.add(callback);
  return () => { listeners.delete(callback); };
}
