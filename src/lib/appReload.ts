// A reload the app starts itself (after login or logout, a restore point, an
// app update, a crash) must not show the browser's "Leave site?" prompt: the
// unsaved-edit flush still runs on the way out, the prompt only asks the user
// about a reload they just asked for. FinanceContext's beforeunload reads this.
let reloading = false;

export function isAppReload(): boolean {
  return reloading;
}

export function reloadApp(): void {
  reloading = true;
  window.location.reload();
}

/** For a reload the app does not call itself (the service-worker update). */
export function markAppReload(): void {
  reloading = true;
}
