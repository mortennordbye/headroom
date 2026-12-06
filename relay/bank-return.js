// The https page Enable Banking sends the browser to when the desktop app links
// a bank (Enable Banking redirects only to https, and the app serves plain http
// on a port that can move). It hands the bank's answer to the app over the
// headroom:// scheme. Static: GitHub Pages serves it, no server sees the answer.
// desktop/deepLink.js checks the same rules again on the app side.

const KEYS = ['code', 'state', 'error'];
const MAX_VALUE = 2048;

/** The headroom:// address for the bank's answer in `search`, or null if there is none. */
export function desktopReturnUrl(search) {
  const params = new URLSearchParams(search);
  const out = new URLSearchParams();
  for (const key of KEYS) {
    const value = params.get(key);
    if (!value) continue;
    if (value.length > MAX_VALUE) return null;
    out.set(key, value);
  }
  if (!out.has('state') || (!out.has('code') && !out.has('error'))) return null;
  return `headroom://bank-callback?${out}`;
}

if (typeof document !== 'undefined') {
  const target = desktopReturnUrl(window.location.search);
  document.getElementById(target ? 'found' : 'missing').hidden = false;
  if (target) {
    document.getElementById('open').href = target;
    window.location.href = target;
  }
}
