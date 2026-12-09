'use strict';

// The bank link comes back to the desktop app as headroom://bank-callback?code=…&state=…
// (sent by the static https relay page, relay/bank-return.html). Any web page can open a
// headroom:// address, so the input is hostile: only the bank's three answer
// fields pass, each with a length cap, and only to the app's own callback route.
// The server then checks `state` against the link it started.

const SCHEME = 'headroom';
const CALLBACK_HOST = 'bank-callback';
const KEYS = ['code', 'state', 'error'];
const MAX_VALUE = 2048;

/** The path on the local server that finishes the link, or null if `raw` is not a valid bank return. */
function callbackPath(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    return null;
  }
  if (url.protocol !== `${SCHEME}:` || url.hostname !== CALLBACK_HOST) return null;
  if (url.pathname !== '' && url.pathname !== '/') return null;
  const out = new URLSearchParams();
  for (const key of KEYS) {
    const value = url.searchParams.get(key);
    if (!value) continue;
    if (value.length > MAX_VALUE) return null;
    out.set(key, value);
  }
  // Without a state the server could not tie the answer to the link it started.
  if (!out.has('state') || (!out.has('code') && !out.has('error'))) return null;
  return `/api/bank/callback?${out}`;
}

/** On Windows and Linux the OS passes the address as a command-line argument. */
function findDeepLink(argv) {
  return (argv || []).find((arg) => typeof arg === 'string' && arg.startsWith(`${SCHEME}://`)) || null;
}

module.exports = { SCHEME, callbackPath, findDeepLink };
