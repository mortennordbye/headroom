'use strict';

// Closing the window (or quitting) unloads the page and, on quit, kills the
// server child at once. A save the page sends on its way out (keepalive) would
// then die with the server. So the first close of a window is held back until
// the page has sent what is pending and heard back (window.headroomSettleSaves,
// see src/lib/appReload.ts), bounded by a timeout, and then goes through.
// Anything still unsaved after that makes the page ask to stay (beforeunload),
// which main.js turns into a Leave/Stay dialog.

const SETTLE_TIMEOUT_MS = 10_000;
const SETTLE_JS = "typeof window.headroomSettleSaves === 'function' ? window.headroomSettleSaves().then(() => true) : true";
const ASK_JS = "!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))";

/** Let the page save what is pending; resolves after it did, failed, or the timeout. */
function settlePage(webContents, timeoutMs = SETTLE_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); });
  const settle = Promise.resolve()
    .then(() => webContents.executeJavaScript(SETTLE_JS, true))
    .catch(() => null);
  return Promise.race([settle, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Whether the page would ask to stay if it closed now: its newest edit is not
 * saved. Runs the page's own beforeunload check without closing anything. A page
 * that does not answer counts as unsaved.
 */
function pageWouldAskToStay(webContents, timeoutMs = SETTLE_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(true), timeoutMs); });
  const ask = Promise.resolve()
    .then(() => webContents.executeJavaScript(ASK_JS, true))
    .catch(() => true);
  return Promise.race([ask, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Close and quit state for one app. `settle()` saves the page, `closeWindow()`
 * and `quitApp()` finish what the user asked for once it has.
 */
function createCloseGuard({ settle, closeWindow, quitApp }) {
  let settled = false;
  let settling = false;
  let quitting = false;
  return {
    get quitting() { return quitting; },
    /** app 'before-quit'. */
    beforeQuit() { quitting = true; },
    /** BrowserWindow 'close': hold the first one back until the page has saved. */
    onClose(event) {
      if (settled) return;
      event.preventDefault();
      if (settling) return;
      settling = true;
      settle().finally(() => {
        settling = false;
        settled = true;
        if (quitting) quitApp();
        else closeWindow();
      });
    },
    /** The user chose to stay: the close or quit is off, and a later one saves again. */
    stay() {
      quitting = false;
      settled = false;
    },
    /** A new window: its first close saves again. */
    reset() { settled = false; },
  };
}

module.exports = { SETTLE_TIMEOUT_MS, settlePage, pageWouldAskToStay, createCloseGuard };
