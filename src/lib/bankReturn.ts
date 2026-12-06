import { callbackQuery } from './bankCallback';

// Enable Banking only sends the browser back to an https address, and it does
// not accept a custom scheme such as headroom://. The desktop app serves plain
// http on a loopback port that can change between launches, so it registers this
// https page instead. The page passes the bank's answer on to the desktop app
// through the headroom:// scheme, which reaches the app whatever its port is.
// Every Headroom build serves the page at /bank-return.html; this one is the
// public instance, so a desktop user does not need an https server of their own.
export const PUBLIC_RELAY_URL = 'https://headroom.nordbye.it/bank-return.html';

/** The headroom:// address that hands the bank's answer to the desktop app, or null if there is none. */
export function desktopReturnUrl(search: string): string | null {
  const query = callbackQuery(search);
  return query ? `headroom://bank-callback?${query}` : null;
}
